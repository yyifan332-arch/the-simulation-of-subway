// ==================== 站台乘客行为轨迹导出（社会力模型 → 网页前端数据） ====================
// 【为什么放在 web/tools/ 下】本次"网页前端展示"改造**不修改任何既有代码**：
//   只新增 web/ 目录（前端页面 + 本导出工具 + 生成的数据 + 说明），既有 include/、src/ 一律不动。
//   因此本文件用相对路径直接包含工程头文件（无需 -I），单条命令即可编译。
//
// 【用途】跑一次仿真，把**指定站台**在指定 tick 窗口内的乘客行为导出为网页前端可加载的数据：
//   · 地图几何（连续坐标，米）：核心区/两侧车门走廊/门洞槽位/边界墙段/两端进出站厅/目标点/入池点
//     + **本轮新口径的判据参数**（门洞开口面 3m 圆半径、垂直队列列几何、先到先排序号范围）
//   · 每 tick 的两侧门洞三态（压缩为变化点）
//   · 每 tick 的池内人数、走向车门、**上车等待（状态 PS_WAITING_BOARDING）**、
//     **已入队（已在 StationWaitingQueues = 可上车）**、离站等待人数
//   · 逐乘客轨迹：连续坐标（按 cm 取整以压缩体积）、状态变化点、**是否已入队变化点**、**队内序号 QueueSeq**、
//     目标类型、车门槽位、半径/期望速率
//
// 【为什么输出 .js 而不是 .json】浏览器以 file:// 直接打开页面时 fetch(json) 会被 CORS 拦截；
//   用 <script> 加载"给 window.PLATFORM_TRACE 赋值"的数据文件，双击 index.html 即可查看，
//   无需启动本地服务器。需要 JSON 时用第 5 个参数 `json` 同时输出一份。
//
// 【用法】
//   g++ -std=c++11 -O2 web/tools/sf_trace_export.cpp -o web/tools/sf_trace_export.exe
//   web/tools/sf_trace_export.exe [站台ID] [起始tick] [结束tick] [输出路径] [--json] [--step N]
//   默认：站台 5、tick 600..1000、输出 web/data/platform_trace.js、step=1（逐 tick 采样）
//   --step N：乘客位置每 N 刻采一次；**前端不做任何插值/平滑，按采样点原样画**，故 step=1（每仿真秒一点）
//             观感最忠实；step>1 体积约降为 1/N、但画面会按 N 秒一跳
//   --json  ：同时输出同名 .json（便于其他工具消费）
//   例：  web/tools/sf_trace_export.exe 10 1000 1600 web/data/platform_trace.js --step 2 --json
//
// 【数据体积与编码】主要由"乘客数 × 采样刻数"决定：
//   · 位置用**增量编码**（首点绝对 + 后续相对上一采样点，单位 cm），静止候车时每点仅 "0,0"，
//     体积约为绝对编码的 40%~50%；前端按前缀和还原（meta.posEnc = "delta-cm"）。
//   · 默认窗口（400 刻 × 单站台 × 逐刻）约 160KB；`--step 2` 约 80KB；窗口放大到全时段可达数 MB，
//     前端仍可播放，但建议按需导出。
//
// 【依赖】仅 include/ 下的工程头文件与公开接口；不修改、不写回任何仿真状态。
#include "../../include/Simulation.h"

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <cmath>
#include <string>
#include <vector>
#include <map>
#include <sstream>
#include <fstream>

// 工程约定：各事件类通过全局指针回访仿真对象（extern 声明随 Simulation.h 可见）。
// 本工具自己驱动主循环（等价于 Simulation::Run，但不启线程），故同样需要给出定义。
Simulation* g_Simulation = nullptr;

// ==================== 小工具 ====================
// 米 → 厘米整数（统一取整：位置体积减半，且前端按 /100 还原，精度 1cm 足够显示）
static int Cm(float meters)
{
    return (int)std::floor(meters * 100.0f + 0.5f);
}

// 追加一个 [x0,y0,x1,y1]（cm）矩形/线段到 JSON 数组
static void PushRect(std::ostringstream& o, const Rect& r)
{
    o << "[" << Cm(r.X0) << "," << Cm(r.Y0) << "," << Cm(r.X1) << "," << Cm(r.Y1) << "]";
}

static void PushSeg(std::ostringstream& o, const WallSegment& w)
{
    o << "[" << Cm(w.X0) << "," << Cm(w.Y0) << "," << Cm(w.X1) << "," << Cm(w.Y1) << "]";
}

// 判定区（ArrivalZone）→ [x0,y0,x1,y1]（cm），与 PushRect 的字段顺序一致，便于前端统一解析
static void PushZone(std::ostringstream& o, const ArrivalZone& z)
{
    o << "[" << Cm(z.XMin) << "," << Cm(z.YMin) << "," << Cm(z.XMax) << "," << Cm(z.YMax) << "]";
}

static void PushVec2(std::ostringstream& o, const Vec2& p)
{
    o << "[" << Cm(p.x) << "," << Cm(p.y) << "]";
}

// 收集"某一侧门洞处于某状态时"的墙段（墙段集合按侧拆分：side 0 只取决于左侧状态，side 1 同理）。
// 做法：在**临时地图**上固定另一侧为封堵，只取属于本侧的墙段（按 x 范围过滤；两端边界墙单独导出）。
static void CollectSideWalls(int side, int state, std::vector<WallSegment>& out)
{
    PlatformMap tmp;
    tmp.Initialize();
    tmp.SetDoorCorridorState(0, (side == 0) ? state : DOOR_CORRIDOR_BLOCKED);
    tmp.SetDoorCorridorState(1, (side == 1) ? state : DOOR_CORRIDOR_BLOCKED);
    out.clear();
    for (size_t i = 0; i < tmp.Walls.size(); ++i)
    {
        const WallSegment& w = tmp.Walls[i];
        if (side == 0)
        {
            if (w.XMax <= PLATFORM_CORE_X0 + 1e-3f) out.push_back(w);   // 左半（x ≤ 1.0）
        }
        else
        {
            if (w.XMin >= PLATFORM_CORE_X1 - 1e-3f) out.push_back(w);   // 右半（x ≥ 11.0）
        }
    }
}

// 两端边界墙（横跨 x 全宽 y=0 / y=L，与门洞状态无关）
static void CollectEndWalls(std::vector<WallSegment>& out)
{
    PlatformMap tmp;
    tmp.Initialize();
    out.clear();
    for (size_t i = 0; i < tmp.Walls.size(); ++i)
    {
        const WallSegment& w = tmp.Walls[i];
        if (w.XMin <= PLATFORM_UP_DOOR_X0 + 1e-3f && w.XMax >= PLATFORM_DOWN_DOOR_X1 - 1e-3f)
            out.push_back(w);
    }
}

// ==================== 逐乘客轨迹记录 ====================
struct PedRec
{
    int id;
    int targetType;         // 0=候车区/上车 1=出站口/离站
    int doorSlot;           // 车门槽位（侧别*8+门序），-1=未分配
    int startStation;       // 起始站
    int destStation;        // 目的站
    int maxWaitTime;        // 最大等待时间（秒）
    int radiusCm;           // 个体半径（cm）
    int v0Cm;               // 期望速率（cm/s）
    int t0;                 // 首次出现在本站台池内的 tick
    int t1;                 // 最后一次出现的 tick
    int lastStatus;         // 上一刻状态（用于压缩状态变化点）
    int lastXCm, lastYCm;   // 上一刻位置（用于补齐空档）
    int seq;                // 队内序号 QueueSeq（-1=未进入目的点范围；先到先排）
    int lastArrived;        // 上一采样刻的"是否已在 StationWaitingQueues"（0/1/-1=未采样）
    std::vector<int> xs;    // 位置序列（cm），索引 = tick - t0
    std::vector<int> ys;
    std::vector<std::pair<int, int> > statusRuns;   // (tick, status) 变化点
    std::vector<std::pair<int, int> > arrRuns;      // (tick, 是否已入队) 变化点

    PedRec()
        : id(0), targetType(0), doorSlot(-1), startStation(-1), destStation(-1), maxWaitTime(0),
          radiusCm(22), v0Cm(150), t0(0), t1(-1), lastStatus(-1), lastXCm(0), lastYCm(0),
          seq(-1), lastArrived(-1) {}
};

int main(int argc, char** argv)
{
    // ---- 参数解析：4 个位置参数（站台 / 起始 tick / 结束 tick / 输出路径）+ 可选开关 ----
    int posArgs[3] = { 5, 600, 1000 };
    int nPos = 0;
    std::string outPath = "web/data/platform_trace.js";
    bool alsoJson = false;
    int step = 1;
    for (int a = 1; a < argc; ++a)
    {
        const std::string arg = argv[a];
        if (arg == "--json") { alsoJson = true; continue; }
        if (arg == "--step" && a + 1 < argc) { step = std::atoi(argv[++a]); continue; }
        if (nPos < 3) { posArgs[nPos++] = std::atoi(argv[a]); continue; }
        if (outPath == "web/data/platform_trace.js") { outPath = arg; continue; }
    }
    const int stationID = posArgs[0];
    const int startTick = posArgs[1];
    const int endTick   = posArgs[2];
    if (step < 1) step = 1;

    if (endTick <= startTick)
    {
        std::fprintf(stderr, "参数错误：结束 tick(%d) 必须大于起始 tick(%d)\n", endTick, startTick);
        return 2;
    }

    // ---- 仿真（手动驱动主循环，逐 tick 采样；与 Simulation::Run 等价）----
    Simulation sim(endTick + 1, 1000000);
    g_Simulation = &sim;
    SetDebugLogEnabled(false);        // 关闭日志（只取数据，不要文本）
    SetPassengerLogEnabled(false);
    sim.Initialize();
    SetPassengerSchedulePath("C://Users/31149/Desktop/project/test01/passenger_schedule.csv");

    std::vector<PedRec> recs;
    std::map<int, int> recIndex;            // 乘客ID → recs 下标
    std::vector<int> cntPool, cntWalking, cntQueued, cntArrived, cntLeaving;
    std::vector<int> doorRunsTick;
    std::vector<int> doorRunsL, doorRunsR;
    // 【本轮】每个门洞三态变化点处，该侧"本次停站是否有下车乘客"（PedestrianPool::StopHadAlighting）：
    // 用于前端解释"为什么这门可进后还要等 2s"（冻结期只对有下客的门生效）。
    std::vector<int> doorRunsHadL, doorRunsHadR;

    int poolPeak = 0;
    long long sampleCount = 0;

    for (int t = 0; t <= endTick; ++t)
    {
        sim.CurrentTime = t;
        sim.Tick(t);
        sim.ProcessDueEvents();
        CheckWaitTimeout(sim, t);
        sim.CurrentStep++;

        if (t < startTick) continue;        // 窗口之前只推进仿真，不采样
        // 门洞状态与人数统计**逐刻**记录（体积很小）；乘客位置按 step 采样（前端按采样点原样显示，不插值）
        const bool samplePed = (((t - startTick) % step) == 0);

        PedestrianPool& pool = sim.StationPedestrianPools[stationID];
        const PlatformMap& map = EnsureStationMap(sim.StationMaps, stationID);

        // 门洞三态变化点（左右独立）
        if (doorRunsTick.empty() || doorRunsL.back() != map.DoorState[0] || doorRunsR.back() != map.DoorState[1])
        {
            doorRunsTick.push_back(t);
            doorRunsL.push_back(map.DoorState[0]);
            doorRunsR.push_back(map.DoorState[1]);
            // 该侧"本次停站有下客的门数"（0..8）：站台运动层按**门**独立判定冻结期，这里导出每侧的计数供 UI 说明
            int hadCnt[2] = { 0, 0 };
            for (int dk = 0; dk < PLATFORM_DOOR_COUNT; ++dk)
            {
                if (pool.StopHadAlighting[0][dk]) hadCnt[0]++;
                if (pool.StopHadAlighting[1][dk]) hadCnt[1]++;
            }
            doorRunsHadL.push_back(hadCnt[0]);
            doorRunsHadR.push_back(hadCnt[1]);
        }

        int walking = 0, queued = 0, arrivedCnt = 0, leaving = 0;
        for (int i = 0; i < pool.Count; ++i)
        {
            const int id = pool.PID[i];
            const int st = pool.P[i]->Status;
            if (st == PS_WAITING) ++walking;
            else if (st == PS_WAITING_BOARDING) ++queued;
            else if (st == PS_WAITING_LEAVING) ++leaving;
            // 已入队 = 已在 StationWaitingQueues（= 可上车资格）；与"PS_WAITING_BOARDING"不等价（转移已提前）
            if (pool.TargetType[i] == 0 && pool.Arrived[i]) ++arrivedCnt;

            if (!samplePed) continue;       // 本刻不是位置采样刻：仅统计人数与状态

            int ri;
            std::map<int, int>::iterator it = recIndex.find(id);
            if (it == recIndex.end())
            {
                PedRec r;
                r.id = id;
                r.targetType = pool.TargetType[i];
                r.doorSlot = pool.P[i]->PlatformDoorIdx;
                r.startStation = pool.P[i]->StartStationID;
                r.destStation = pool.P[i]->DestinationStationID;
                r.maxWaitTime = pool.P[i]->MaxWaitTime;
                r.radiusCm = Cm(pool.Radius[i]);
                r.v0Cm = Cm(pool.V0[i]);
                r.t0 = t;
                r.t1 = t - step;                    // 下面统一走"补空档 + 追加"逻辑
                r.lastStatus = -1;
                ri = (int)recs.size();
                recs.push_back(r);
                recIndex[id] = ri;
            }
            else
            {
                ri = it->second;
            }

            PedRec& r = recs[ri];
            // 若中间有缺采样（同一乘客暂时不在池内），用上一采样点位置补齐，保证位置序列与采样格一一对应
            for (int gt = r.t1 + step; gt < t; gt += step)
            {
                r.xs.push_back(r.lastXCm);
                r.ys.push_back(r.lastYCm);
            }
            const int xc = Cm(pool.X[i]);
            const int yc = Cm(pool.Y[i]);
            r.xs.push_back(xc);
            r.ys.push_back(yc);
            r.lastXCm = xc;
            r.lastYCm = yc;
            r.t1 = t;
            if (st != r.lastStatus)
            {
                r.statusRuns.push_back(std::make_pair(t, st));
                r.lastStatus = st;
            }
            // 是否已入队（StationWaitingQueues）与队内序号（先到先排）
            const int arv = (pool.TargetType[i] == 0 && pool.Arrived[i]) ? 1 : 0;
            if (r.lastArrived < 0 || arv != r.lastArrived)
            {
                r.arrRuns.push_back(std::make_pair(t, arv));
                r.lastArrived = arv;
            }
            if (pool.QueueSeq[i] >= 0) r.seq = pool.QueueSeq[i];
            ++sampleCount;
        }

        cntPool.push_back(pool.Count);
        cntWalking.push_back(walking);
        cntQueued.push_back(queued);
        cntArrived.push_back(arrivedCnt);
        cntLeaving.push_back(leaving);
        if (pool.Count > poolPeak) poolPeak = pool.Count;
    }

    // ---- 统计（供 meta 展示；手动驱动主循环时不会自动调用）----
    sim.CalculateStats();

    // ---- 地图几何（静态部分：用一张新初始化的地图即可；米 → cm）----
    // 注：门洞槽位矩形、核心区、目标点、判定区都是**静态**的，与门洞开关状态无关；
    //     墙段集合随状态变化，故下面按侧分别导出"封堵 / 开放"两套（ALIGHTING 与 BOARDING 几何相同）。
    PlatformMap mapNow;
    mapNow.Initialize();

    std::vector<WallSegment> endWalls;
    CollectEndWalls(endWalls);
    std::vector<WallSegment> side0Closed, side0Open, side1Closed, side1Open;
    CollectSideWalls(0, DOOR_CORRIDOR_BLOCKED, side0Closed);
    CollectSideWalls(0, DOOR_CORRIDOR_BOARDING, side0Open);
    CollectSideWalls(1, DOOR_CORRIDOR_BLOCKED, side1Closed);
    CollectSideWalls(1, DOOR_CORRIDOR_BOARDING, side1Open);

    // ---- 组装 JSON ----
    // 输出格式：**多行**（每个顶层字段一行、每位乘客一行）。
    // 原因：① 便于人工抽查与版本管理（单行 44KB 既不可读也不可 diff）；
    //       ② 数据文件常需要放入仓库/由脚本分块写入，行式内容可按行追加。
    std::ostringstream o;
    o << "{\n";
    // meta
    o << "\"meta\":{"
      << "\"stationID\":" << stationID
      << ",\"startTick\":" << startTick
      << ",\"endTick\":" << endTick
      << ",\"tickSeconds\":1"
      << ",\"step\":" << step
      << ",\"posEnc\":\"delta-cm\""
      << ",\"simSeconds\":" << sim.SimulationTime
      << ",\"totalPassengers\":" << sim.Stats.TotalPassengers
      << ",\"departed\":" << sim.Stats.TotalDeparted
      << ",\"abandoned\":" << sim.Stats.TotalAbandoned
      << ",\"generatedBy\":\"web/tools/sf_trace_export.cpp（社会力模型 + 连续坐标地图）\""
      << ",\"units\":\"坐标均为厘米整数（前端 /100 得米）；tick=1s；pos 为增量编码（首点绝对，其后相对上一采样点，前端前缀和还原）\""
      << ",\"poolPeak\":" << poolPeak
      << ",\"samples\":" << sampleCount
      << ",\"passengerCount\":" << (int)recs.size()
      << "},\n";
    // 状态名（直接取工程内的 GetStatusName，前端图例据此显示）
    o << "\"statusNames\":{";
    for (int s = 0; s < 16; ++s)
    {
        if (s) o << ",";
        o << "\"" << s << "\":\"" << GetStatusName(0, s) << "\"";
    }
    o << "},\n";
    // 关键状态码（前端按**数值**着色，避免依赖枚举顺序；与 include/Common/Common.h 的 PassengerStatus 一致）
    o << "\"statusCodes\":{"
      << "\"generated\":" << PS_GENERATED
      << ",\"entering\":" << PS_ENTERING
      << ",\"waiting\":" << PS_WAITING
      << ",\"waitingBoarding\":" << PS_WAITING_BOARDING
      << ",\"boarding\":" << PS_BOARDING
      << ",\"inTransit\":" << PS_IN_TRANSIT
      << ",\"alighting\":" << PS_ALIGHTING
      << ",\"waitingLeaving\":" << PS_WAITING_LEAVING
      << ",\"leaving\":" << PS_LEAVING
      << ",\"toLeaving\":" << PS_TO_LEAVING
      << ",\"departed\":" << PS_DEPARTED
      << ",\"abandoned\":" << PS_ABANDONED
      << "},\n";
    // map
    o << "\"map\":{"
      << "\"width\":" << Cm(PLATFORM_WIDTH)
      << ",\"length\":" << Cm(PLATFORM_LENGTH)
      << ",\"cell\":" << Cm(PLATFORM_CELL)
      << ",\"doorCount\":" << PLATFORM_DOOR_COUNT
      << ",\"doorWidth\":" << Cm(PLATFORM_DOOR_WIDTH)
      << ",\"doorSpacing\":" << Cm(PLATFORM_DOOR_SPACING)
      << ",\"doorFirstCenter\":" << Cm(PLATFORM_DOOR_FIRST_CENTER)
      << ",\"concourseDepth\":" << Cm(PLATFORM_CONCOURSE_DEPTH)
      << ",\"doorTrainX\":" << Cm(PLATFORM_UP_DOOR_TRAIN_X)
      << ",\"doorTrainArriveX\":" << Cm(DoorTrainArriveX(0))
      // ---- 本轮新口径的可视化参数（全部 cm）：状态转移判据与队列几何 ----
      << ",\"boardArriveRadius\":" << Cm(SF_BOARD_TRAIN_ARRIVE_R)   // 判据B：以门洞开口面为圆心的转移半径
      << ",\"queueLaneX\":" << Cm(SF_QUEUE_LANE_X)                  // 队列列中心线距核心区边界
      << ",\"queueHeadGap\":" << Cm(SF_QUEUE_HEAD_GAP)              // 列中心线距门洞中心（纵向）= 1.35m 的一部分
      << ",\"queueSpacing\":" << Cm(SF_QUEUE_SPACING)               // 队内前后间距
      << ",\"queueColHalf\":" << Cm(SF_QUEUE_COL_HALF)              // 判据A：列半宽
      << ",\"queueColHeadGap\":" << Cm(SF_QUEUE_COL_HEAD_GAP)       // 判据A：队首前方容差（纵深下限）
      << ",\"queueMaxLen\":" << SF_QUEUE_MAX_LEN
      << ",\"queueOrderRadius\":" << Cm(SF_QUEUE_ORDER_RADIUS)      // 先到先排：分配 QueueSeq 的范围半径
      << ",\"waypointOut\":" << Cm(PLATFORM_DOOR_WAYPOINT_OUT)
      << ",\"waypointIn\":" << Cm(PLATFORM_DOOR_WAYPOINT_IN)
      << ",\"core\":";
    PushRect(o, mapNow.Core);
    o << ",\"upStrip\":";   PushRect(o, mapNow.UpStrip);
    o << ",\"downStrip\":"; PushRect(o, mapNow.DownStrip);
    o << ",\"upSlots\":[";
    for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k) { if (k) o << ","; PushRect(o, mapNow.UpSlot[k]); }
    o << "],\"downSlots\":[";
    for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k) { if (k) o << ","; PushRect(o, mapNow.DownSlot[k]); }
    o << "],\"doorCentersY\":[";
    for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k) { if (k) o << ","; o << Cm(DoorCenterY(k)); }
    o << "],\"boardTargetsUp\":[";
    for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k) { if (k) o << ","; PushVec2(o, mapNow.BoardTargetUp[k]); }
    o << "],\"boardTargetsDown\":[";
    for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k) { if (k) o << ","; PushVec2(o, mapNow.BoardTargetDown[k]); }
    o << "],\"exitTop\":";    PushZone(o, mapNow.ZoneExitTop);
    o << ",\"exitBottom\":";  PushZone(o, mapNow.ZoneExitBottom);
    o << ",\"exitTargetsTop\":[";
    for (int i = 0; i < 6; ++i) { if (i) o << ","; PushVec2(o, mapNow.ExitTargetTop[i]); }
    o << "],\"exitTargetsBottom\":[";
    for (int i = 0; i < 6; ++i) { if (i) o << ","; PushVec2(o, mapNow.ExitTargetBottom[i]); }
    o << "],\"entrancesTop\":[";
    for (int i = 0; i < 8; ++i) { if (i) o << ","; PushVec2(o, mapNow.EntranceTop[i]); }
    o << "],\"entrancesBottom\":[";
    for (int i = 0; i < 8; ++i) { if (i) o << ","; PushVec2(o, mapNow.EntranceBottom[i]); }
    o << "],\"zones\":[";
    for (size_t z = 0; z < mapNow.Zones.size(); ++z)
    {
        if (z) { o << ","; if (z % 4 == 0) o << "\n"; }   // 换行：保持每行足够短（便于逐行核对/搬运）
        const Zone& zn = mapNow.Zones[z];
        o << "{\"kind\":" << zn.Kind << ",\"side\":" << zn.Side << ",\"door\":" << zn.DoorIndex << ",\"area\":";
        PushRect(o, zn.Area);
        o << "}";
    }
    o << "],\"walls\":{\"ends\":[";
    for (size_t i = 0; i < endWalls.size(); ++i) { if (i) { o << ","; if (i % 6 == 0) o << "\n"; } PushSeg(o, endWalls[i]); }
    o << "],\"side0\":{\"closed\":[";
    for (size_t i = 0; i < side0Closed.size(); ++i) { if (i) { o << ","; if (i % 6 == 0) o << "\n"; } PushSeg(o, side0Closed[i]); }
    o << "],\"open\":[";
    for (size_t i = 0; i < side0Open.size(); ++i) { if (i) { o << ","; if (i % 6 == 0) o << "\n"; } PushSeg(o, side0Open[i]); }
    o << "]},\"side1\":{\"closed\":[";
    for (size_t i = 0; i < side1Closed.size(); ++i) { if (i) { o << ","; if (i % 6 == 0) o << "\n"; } PushSeg(o, side1Closed[i]); }
    o << "],\"open\":[";
    for (size_t i = 0; i < side1Open.size(); ++i) { if (i) { o << ","; if (i % 6 == 0) o << "\n"; } PushSeg(o, side1Open[i]); }
    o << "]}}},\n";   // 关 side1 对象 / walls 对象 / map 对象
    // 门洞三态变化点
    o << "\"doorRuns\":{\"tick\":[";
    for (size_t i = 0; i < doorRunsTick.size(); ++i) { if (i) { o << ","; if (i % 24 == 0) o << "\n"; } o << doorRunsTick[i]; }
    o << "],\"left\":[";
    for (size_t i = 0; i < doorRunsL.size(); ++i) { if (i) { o << ","; if (i % 24 == 0) o << "\n"; } o << doorRunsL[i]; }
    o << "],\"right\":[";
    for (size_t i = 0; i < doorRunsR.size(); ++i) { if (i) { o << ","; if (i % 24 == 0) o << "\n"; } o << doorRunsR[i]; }
    o << "],\"hadL\":[";
    for (size_t i = 0; i < doorRunsHadL.size(); ++i) { if (i) { o << ","; if (i % 24 == 0) o << "\n"; } o << doorRunsHadL[i]; }
    o << "],\"hadR\":[";
    for (size_t i = 0; i < doorRunsHadR.size(); ++i) { if (i) { o << ","; if (i % 24 == 0) o << "\n"; } o << doorRunsHadR[i]; }
    o << "]},\n";
    // 每 tick 计数（**每 24 个值换一行**：避免出现成百上千个连续 `0` 的"长 run"——这类长 run 在
    // 通过文件工具搬运/复述时容易被折叠或数错，换行后每行都很短、可逐行核对；JSON 空白不影响解析）
    o << "\"counts\":{\"pool\":[";
    for (size_t i = 0; i < cntPool.size(); ++i) { if (i) { o << ","; if (i % 24 == 0) o << "\n"; } o << cntPool[i]; }
    o << "],\"walking\":[";
    for (size_t i = 0; i < cntWalking.size(); ++i) { if (i) { o << ","; if (i % 24 == 0) o << "\n"; } o << cntWalking[i]; }
    o << "],\"queued\":[";
    for (size_t i = 0; i < cntQueued.size(); ++i) { if (i) { o << ","; if (i % 24 == 0) o << "\n"; } o << cntQueued[i]; }
    o << "],\"arrived\":[";
    for (size_t i = 0; i < cntArrived.size(); ++i) { if (i) { o << ","; if (i % 24 == 0) o << "\n"; } o << cntArrived[i]; }
    o << "],\"leaving\":[";
    for (size_t i = 0; i < cntLeaving.size(); ++i) { if (i) { o << ","; if (i % 24 == 0) o << "\n"; } o << cntLeaving[i]; }
    o << "]},\n";
    // 逐乘客轨迹（每位乘客一行，便于抽查与分块写入）
    o << "\"passengers\":[\n";
    for (size_t i = 0; i < recs.size(); ++i)
    {
        const PedRec& r = recs[i];
        if (i) o << ",\n";
        o << "{\"id\":" << r.id
          << ",\"tt\":" << r.targetType
          << ",\"slot\":" << r.doorSlot
          << ",\"ss\":" << r.startStation
          << ",\"ds\":" << r.destStation
          << ",\"mw\":" << r.maxWaitTime
          << ",\"r\":" << r.radiusCm
          << ",\"v0\":" << r.v0Cm
          << ",\"seq\":" << r.seq                      // 队内序号（先到先排；-1=窗口内尚未进入目的点范围）
          << ",\"t0\":" << r.t0
          << ",\"t1\":" << r.t1
          << ",\"st\":[";
        for (size_t k = 0; k < r.statusRuns.size(); ++k)
        {
            if (k) o << ",";
            o << "[" << r.statusRuns[k].first << "," << r.statusRuns[k].second << "]";
        }
        o << "],\"ar\":[";                                 // 是否已入队（写入 StationWaitingQueues）的变化点
        for (size_t k = 0; k < r.arrRuns.size(); ++k)
        {
            if (k) o << ",";
            o << "[" << r.arrRuns[k].first << "," << r.arrRuns[k].second << "]";
        }
        o << "],\"pos\":[";
        // 位置增量编码：首点绝对，其后各点存"相对上一采样点"的增量（cm）。
        // **每 12 个采样点（= 24 个数）换一行**：候车乘客的增量里有成片的 `0,0`，换行后每行很短，
        // 便于逐行核对与分块搬运（长 run 在文件工具搬运时容易折叠/数错）；JSON 空白不影响解析。
        int prevX = 0, prevY = 0;
        for (size_t k = 0; k < r.xs.size(); ++k)
        {
            if (k) { o << ","; if (k % 12 == 0) o << "\n"; }
            if (k == 0)
            {
                o << r.xs[k] << "," << r.ys[k];
            }
            else
            {
                o << (r.xs[k] - prevX) << "," << (r.ys[k] - prevY);
            }
            prevX = r.xs[k];
            prevY = r.ys[k];
        }
        o << "]}";
    }
    o << "\n]}\n";

    const std::string body = o.str();
    const std::string js = "// 由 web/tools/sf_trace_export.cpp 生成：站台乘客行为轨迹（社会力模型 + 连续坐标地图）\n"
                           "// 站台 " + std::to_string(stationID) + "，tick " + std::to_string(startTick) +
                           ".." + std::to_string(endTick) + "；坐标单位：厘米整数（/100 = 米）\n"
                           "window.PLATFORM_TRACE = " + body + ";\n";

    // ---- 写文件 ----
    std::ofstream f(outPath.c_str(), std::ios::binary);
    if (!f.is_open())
    {
        std::fprintf(stderr, "无法写入 %s（目录是否存在？可在工程根目录先建 web/data/）\n", outPath.c_str());
        return 3;
    }
    f << js;
    f.close();
    std::fprintf(stderr, "[ok] 已写出 %s（%.1f KB）：站台 %d，tick %d..%d，乘客 %d 人，采样 %lld 点，池峰值 %d\n",
                 outPath.c_str(), js.size() / 1024.0, stationID, startTick, endTick,
                 (int)recs.size(), sampleCount, poolPeak);

    if (alsoJson)
    {
        std::string jsonPath = outPath;
        const size_t dot = jsonPath.find_last_of('.');
        if (dot != std::string::npos) jsonPath = jsonPath.substr(0, dot);
        jsonPath += ".json";
        std::ofstream jf(jsonPath.c_str(), std::ios::binary);
        if (jf.is_open())
        {
            jf << body << "\n";
            jf.close();
            std::fprintf(stderr, "[ok] 同时写出 %s\n", jsonPath.c_str());
        }
        else
        {
            std::fprintf(stderr, "[warn] 无法写出 %s\n", jsonPath.c_str());
        }
    }
    return 0;
}
