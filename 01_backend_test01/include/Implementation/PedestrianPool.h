#ifndef PEDESTRIANPOOL_H
#define PEDESTRIANPOOL_H

#include <vector>
#include <cmath>
#include "../Common/PlatformMap.h"   // PLATFORM_WIDTH / PLATFORM_LENGTH（邻居哈希桶数量推导）
#include "../Common/Passenger.h"     // 池内以 Passenger* 直接访问并缓存乘客ID（Passenger.h 只依赖 Common.h，无循环）

// 注：本头文件因此可**独立包含**（旧 EcsPool.h 只用前置声明，AddEntity 不触碰 Passenger 字段；
//     本实现需读取 passenger.PassengerID 缓存在池内 PID 组件，故直接包含 Passenger.h）。

// ==================== 邻居空间哈希（社会力模型的邻居查询） ====================
// 桶边长 = PED_NEIGHBOR_RANGE：任意距离 ≤ 该半径的点必然落在查询点所在桶的 3×3 邻域内
//（|Δ坐标| < 桶边长 ⇒ 桶坐标偏移 ∈ {-1,0,1}），故查询 3×3 邻域即可覆盖全部可能邻居。
// 站台 12m × 40m / 桶 2m → 6 列 × 20 行；定长数组直索引 O(1)，无 map 查找。
// 结构体作为 PedestrianPool 成员**长期存活**（每子步仅 Clear，保留各桶 capacity），
// 避免每子步重复构造/析构 120 个 std::vector 及其后的逐桶扩容分配。
const float PED_NEIGHBOR_RANGE = 2.0f;   // 邻居查询/相互作用半径（米）
const int PED_HASH_COLS = (int)(PLATFORM_WIDTH / PED_NEIGHBOR_RANGE);    // 6
const int PED_HASH_ROWS = (int)(PLATFORM_LENGTH / PED_NEIGHBOR_RANGE);   // 22（= 45m / 2m）

struct PedestrianHash {
    std::vector<int> Cells[PED_HASH_ROWS][PED_HASH_COLS];   // 桶(行,列) -> 实体下标列表
    // **代戳（generation stamp）**：每个桶记录"最后一次写入属于哪一代"，Clear() 只把代数 +1（O(1)），
    // 桶内容在被重新写入时才清空。相比"遍历 Used 逐桶 clear()"，省掉每子步一次 O(用到的桶数) 的循环
    // （3 子步 × 220k 站台刻 → 上千万次 clear 调用），且语义与"全清"完全等价（同代内空桶必然未曾写入）。
    int CellGen[PED_HASH_ROWS][PED_HASH_COLS];
    int Gen;

    PedestrianHash() : Gen(0)
    {
        for (int r = 0; r < PED_HASH_ROWS; ++r)
            for (int c = 0; c < PED_HASH_COLS; ++c)
                CellGen[r][c] = 0;
    }

    void Clear()
    {
        ++Gen;
        if (Gen == 0)   // 极端情况：代数回绕 → 全量重置（几乎不会发生）
        {
            for (int r = 0; r < PED_HASH_ROWS; ++r)
                for (int c = 0; c < PED_HASH_COLS; ++c)
                {
                    Cells[r][c].clear();
                    CellGen[r][c] = 0;
                }
            Gen = 1;
        }
    }

    // 实体所在桶坐标（边界约束）
    static void CellOf(float px, float py, int& cx, int& cy)
    {
        // 性能：站台坐标非负（x,y ≥ 0），(int) 截断等价于 floor，省掉每次插入/查询的 std::floor 库调用
        cx = (int)(px / PED_NEIGHBOR_RANGE);
        cy = (int)(py / PED_NEIGHBOR_RANGE);
        if (cx < 0) cx = 0; else if (cx >= PED_HASH_COLS) cx = PED_HASH_COLS - 1;
        if (cy < 0) cy = 0; else if (cy >= PED_HASH_ROWS) cy = PED_HASH_ROWS - 1;
    }

    void Insert(int idx, float x, float y)
    {
        int cx, cy;
        CellOf(x, y, cx, cy);
        std::vector<int>& bucket = Cells[cy][cx];
        if (CellGen[cy][cx] != Gen)     // 本代首次写入该桶 → 先丢弃上一代内容（capacity 保留）
        {
            bucket.clear();
            CellGen[cy][cx] = Gen;
        }
        bucket.push_back(idx);
    }

    // 遍历 3×3 邻域内的实体下标（调用方自行过滤 selfIdx 与距离）
    template <typename F>
    void ForEachInNeighborhood(float x, float y, F&& visit) const
    {
        int cx, cy;
        CellOf(x, y, cx, cy);
        for (int gy = cy - 1; gy <= cy + 1; ++gy)
        {
            if (gy < 0 || gy >= PED_HASH_ROWS) continue;
            for (int gx = cx - 1; gx <= cx + 1; ++gx)
            {
                if (gx < 0 || gx >= PED_HASH_COLS) continue;
                if (CellGen[gy][gx] != Gen) continue;   // 本代未使用的桶（上一代残留）→ 跳过
                const std::vector<int>& bucket = Cells[gy][gx];
                for (size_t b = 0; b < bucket.size(); ++b)
                    visit(bucket[b]);
            }
        }
    }
};

// ==================== 社会力模型行人池（SoA，Entity-Component-System） ====================
// 实体 = 池内下标 [0, Count)；组件为**并行数组**（Structure of Arrays）：
//   位置（米）/ 速度（m/s）/ 目标（米）/ 期望速率 / 个体半径 / 加速度（子步积分用）各自连续存储，
//   缓存友好、便于 SIMD 与逐站台并行。
// 实体删除采用 **swap-with-last 紧凑回收**（实体间顺序无关）：池始终紧凑，无失效代理滞留。
// 性能：以 Passenger* 代替 PassengerID——直接访问乘客状态，避免每 tick 的 std::map 查找
//      （sim.Passengers 为 std::map，节点地址稳定且仿真期间不删除单个乘客，指针安全）。
// 与旧 BoidsPool 的差异：删除 Boids 专属组件（PVX/PVY 上一刻速度快照、CorrX/CorrY 位置修正累加、
//      CellStamp/StampGen 同格占用时间戳、Staged 门前候车位），新增社会力模型组件（V0/Radius/AX/AY）；
//      运动学状态一律连续坐标（米、m/s），无元胞取整。
struct PedestrianPool {
    // ---- 组件（SoA）----
    std::vector<float> X;               // 位置 x（米，连续坐标）
    std::vector<float> Y;               // 位置 y（米）
    std::vector<float> VX;              // 速度 x（m/s）
    std::vector<float> VY;              // 速度 y（m/s）
    std::vector<float> AX;              // 本子步加速度 x（m/s²，Jacobi 式：先全体算力、再全体积分）
    std::vector<float> AY;              // 本子步加速度 y
    std::vector<float> TX;              // 目标 x（米：候车区/出站口）
    std::vector<float> TY;              // 目标 y（米）
    std::vector<float> V0;              // 个体**期望速率**（m/s，按乘客ID 确定性异质化）
    std::vector<float> Radius;          // 个体半径（米，社会力模型的 r_i）
    std::vector<Passenger*> P;          // 关联乘客指针（实体与乘客一一对应）
    std::vector<int>   TargetType;      // 目标类型（0=候车区/上车，1=出站区/离站）
    // 热路径缓存（每 tick 在"清理/统计"循环内刷新一次）：
    //   PID     = 乘客ID（个体异质化/确定性取值用）
    //   Queued  = 是否"候车/排队"（在离站队列中，或门前候车区内尚不能进洞）→ 期望速率按 SF_QUEUED_MOVE_SCALE 缩放
    // 目的：社会力子步内**不再解引用 Passenger***（Passenger 存于 std::map，节点分散，
    //       每子步每实体一次指针解引用会带来大量 cache miss；这里改为连续数组访问）。
    std::vector<int>   PID;
    std::vector<unsigned char> Queued;

    // ---- 区域路径点与期望方向（每 tick / 每子步刷新）----
    //   WPX/WPY/HasWP = **区域路径点**（由 PlatformMap 的区域图给出；每 tick 在"清理/统计"循环后算一次）。
    //     有路径点时，驱动力目标临时换成路径点（例：下车乘客在门洞槽位内 → 先朝门洞开口外侧走）；
    //     走到路径点/进入下一区域后 HasWP 归零，恢复为最终目标（车门列车侧一层 / 出站厅）。
    //     这样"绕门洞"这类非凸绕行由**区域划分**统一提供，将来加入障碍只需细化区域与区域图。
    //   EX/EY = 本子步的**期望运动方向**（单位向量，目标或路径点方向；零向量 = 无期望方向）。
    //     用途："不撞回"约束——把逆着期望方向的速度分量限幅（人被墙/别人挡住时应停住，而不是被弹回）。
    std::vector<float> WPX;
    std::vector<float> WPY;
    std::vector<unsigned char> HasWP;
    std::vector<float> EX;
    std::vector<float> EY;
    // QueueTarget = 本刻的目标点是否为**队列槽位**（1=是；0=最终目标/区域路径点）。
    //   只有队列槽位才启用"到位减速"（见 SocialForceMovement.h 的 SF_QUEUE_ARRIVE_R），
    //   避免把离站乘客走向出站厅的最后几米也压成 0.16m/s。每 tick 在 2.5 步开头清零、分配槽位时置 1。
    std::vector<unsigned char> QueueTarget;
    // QueueSide = 该乘客在**门洞哪一侧**排队（0 = y 较小侧，1 = y 较大侧；-1 = 尚未分配）。
    //   入池时按"该门两侧当前人数"选较少的一侧（均衡），进入门洞 3.5m 圆分配 QueueSeq 时保持该侧不变。
    //   取代旧的"按乘客ID 哈希定侧"——哈希只保证全局约一半，具体到每个门经常一侧 4 人、另一侧 0 人。
    std::vector<signed char> QueueSide;
    // AtDoor = 本次门洞开门期间**是否已经走到过车门列车侧**（在子步积分里一旦满足就置位）。
    //   为什么要"置位记忆"而不是每 tick 用瞬时位置判定：门洞只有 1m 深，拥挤时行人会被挤得
    //   来回移动，瞬时位置可能恰好落在阈值之外，导致"明明到过车门口却判不了达"。
    std::vector<unsigned char> AtDoor;
    // QueueSeq = **先到先排队内序号**（-1 = 还没进入"目的点一定范围"）：
    //   乘客首次进入"以门洞开口面（DoorAnchor）为圆心、SF_QUEUE_ORDER_RADIUS 为半径"的圆时分配一次
    //   （同刻多人按"距圆心、乘客ID"定序），此后不再变化 —— 车门两侧的队内序号按它排序，
    //   取代旧的"按乘客ID 升序"（PID 在生成/入站时即定，等价于"入站即定序"，与谁先到门口无关）。
    std::vector<int>   QueueSeq;
    int NextQueueSeq;                   // 队序号发号器（每个站台池独立，单调递增）
    // QueueBump = **回退插队优先级**（1 = 因列车离站回退、需插到队首；0 = 正常排队）
    //   排序时 Bump 大者优先，其次才比较 QueueSeq。
    std::vector<int>   QueueBump;

    PedestrianHash Hash;                // 邻居空间哈希（常驻复用，每子步 Clear 后重建）

    // 各上车门的等待人数（每 tick 在"清理 + 统计"循环中统计，O(实体数)，无额外遍历）：
    //   [0] = 左侧（上行侧）车门，[1] = 右侧（下行侧）车门；下标 = 门序 0..7。
    //   统计对象 = 目标为该车门的**上车乘客**（已判达排队中 + 仍在走向该门的），
    //   供新入池乘客按"距离 + 等待人数"选择车门。
    int DoorLoad[2][PLATFORM_DOOR_COUNT];

    // 各下车门的下车人数（同上循环统计）：供下车车门选择做负载均衡（允许与上车车门/车厢不同）
    int AlightLoad[2][PLATFORM_DOOR_COUNT];

    // 各门口走廊当前是否有**离站（下车）乘客仍滞留在走廊内**（每 tick 在清理循环里按"该乘客实际下车门"统计）。
    // 用途：门洞三态虽已切到 BOARDING（下车队列事件层已清空），但下车乘客可能还在走廊里往外走；
    //       此时该门仍要按"相对障碍"处理、阻止上车乘客涌入（先下后上），直到该门走廊清空。
    // **本轮：按【侧别】【门序】独立统计**（8 个门各算各的：3 号门下客不影响 5 号门上车）。
    unsigned char CorridorBusy[2][PLATFORM_DOOR_COUNT];

    // 各门"转为可进（BOARDING 且该门走廊清空）"的起始刻（-1 = 当前不可进）：
    // 目标点更新要在此基础上再等 SF_TARGET_UPDATE_DELAY 秒（见 SocialForceMovement.h）。
    // **本轮：按门独立**。
    int EnterableSince[2][PLATFORM_DOOR_COUNT];

    // 【本轮】本次停站该**门**是否有下车乘客（1=有 / 0=无）：
    //   事件50（列车到站）先把本侧全部门清零；事件26 给下车乘客分配车门成功后，把**该门**置 1。
    // 用途："可进后再等 2s"的冻结期只对**真正有下客的门**生效 —— 无下客的门走廊一清空就立刻可进，
    //       不必让上车乘客白等 2s（同时这段冻结期内的候车乘客保持 0.15 倍速，见步骤 1.6）。
    unsigned char StopHadAlighting[2][PLATFORM_DOOR_COUNT];

    int Count;                          // 有效实体数（实体占据 [0, Count)）

    PedestrianPool() : NextQueueSeq(0), Count(0)
    {
        for (int s = 0; s < 2; ++s)
            for (int d = 0; d < PLATFORM_DOOR_COUNT; ++d)
            {
                CorridorBusy[s][d] = 0;
                EnterableSince[s][d] = -1;
                StopHadAlighting[s][d] = 0;
                DoorLoad[s][d] = 0;
                AlightLoad[s][d] = 0;
            }
    }

    // 清空池
    void Clear()
    {
        X.clear(); Y.clear();
        VX.clear(); VY.clear();
        AX.clear(); AY.clear();
        TX.clear(); TY.clear();
        V0.clear(); Radius.clear();
        P.clear();
        TargetType.clear();
        PID.clear();
        Queued.clear();
        WPX.clear(); WPY.clear(); HasWP.clear();
        EX.clear(); EY.clear(); AtDoor.clear();
        QueueTarget.clear();
        QueueSide.clear();
        QueueSeq.clear(); QueueBump.clear(); NextQueueSeq = 0;
        Hash.Clear();
        for (int s = 0; s < 2; ++s)
            for (int d = 0; d < PLATFORM_DOOR_COUNT; ++d)
            {
                CorridorBusy[s][d] = 0;
                EnterableSince[s][d] = -1;
                StopHadAlighting[s][d] = 0;
                DoorLoad[s][d] = 0;
                AlightLoad[s][d] = 0;
            }
        Count = 0;
    }

    // 添加实体（进站/下车完成时由 AddPassengerToPedestrians 调用），返回实体下标
    int AddEntity(Passenger& passenger, int targetType,
                  float x, float y, float tx, float ty,
                  float v0, float radius)
    {
        X.push_back(x);      Y.push_back(y);
        VX.push_back(0.0f);  VY.push_back(0.0f);
        AX.push_back(0.0f);  AY.push_back(0.0f);
        TX.push_back(tx);    TY.push_back(ty);
        V0.push_back(v0);    Radius.push_back(radius);
        P.push_back(&passenger);
        TargetType.push_back(targetType);
        PID.push_back(passenger.PassengerID);
        Queued.push_back(0);
        WPX.push_back(tx);  WPY.push_back(ty);  HasWP.push_back(0);
        EX.push_back(0.0f); EY.push_back(0.0f);
        QueueTarget.push_back(0);
        QueueSide.push_back(-1);
        AtDoor.push_back(0);
        QueueSeq.push_back(-1);       // 先到先排队序号：尚未进入目的点范围
        QueueBump.push_back(0);       // 回退插队优先级：0 = 正常排队
        return Count++;
    }

    // 移除实体（swap-with-last 紧凑回收；调用方需注意被换到 index 的实体）
    void RemoveEntity(int index)
    {
        const int last = Count - 1;
        if (index != last)
        {
            X[index] = X[last];           Y[index] = Y[last];
            VX[index] = VX[last];         VY[index] = VY[last];
            AX[index] = AX[last];         AY[index] = AY[last];
            TX[index] = TX[last];         TY[index] = TY[last];
            V0[index] = V0[last];         Radius[index] = Radius[last];
            P[index] = P[last];
            TargetType[index] = TargetType[last];
            PID[index] = PID[last];
            Queued[index] = Queued[last];
            WPX[index] = WPX[last];       WPY[index] = WPY[last];
            HasWP[index] = HasWP[last];
            EX[index] = EX[last];         EY[index] = EY[last];
            QueueTarget[index] = QueueTarget[last];
            QueueSide[index] = QueueSide[last];
            AtDoor[index] = AtDoor[last];
            QueueSeq[index] = QueueSeq[last];
        QueueBump[index] = QueueBump[last];
        }
        X.pop_back();        Y.pop_back();
        VX.pop_back();       VY.pop_back();
        AX.pop_back();       AY.pop_back();
        TX.pop_back();       TY.pop_back();
        V0.pop_back();       Radius.pop_back();
        P.pop_back();
        TargetType.pop_back();
        PID.pop_back();
        Queued.pop_back();
        WPX.pop_back();      WPY.pop_back();      HasWP.pop_back();
        EX.pop_back();       EY.pop_back();       AtDoor.pop_back();
        QueueTarget.pop_back();
        QueueSide.pop_back();
        QueueSeq.pop_back();
        QueueBump.pop_back();
        Count--;
    }
};

#endif // PEDESTRIANPOOL_H
