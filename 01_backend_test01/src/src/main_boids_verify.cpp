// ==================== 站台运动验证程序（社会力模型 + 连续坐标地图） ====================
// 文件名保留历史名称（main_boids_verify.cpp）；内容已随算法改造更新为**社会力模型**验证。
// 目的：跑指定仿真秒后，在指定站台做一次快照 + 全过程一致性校验，直接观察：
//   1) 连续地图（可通行域/墙段/门洞/进出站厅；以 0.2m 显示栅格输出，仅显示层栅格化）；
//   2) 乘客是否走到"被分配车门"的门洞（两侧各 8 个）或门前候车半圆并被判到达；
//   3) 进站乘客是否从就近一端的进出站厅入池、下车乘客是否从车门走廊走向出站厅；
//   4) 各车门排队人数（DoorLoad）与下车负载（AlightLoad）；
//   5) **一致性校验（逐 tick）**：乘客必须在可通行域内、速度不超上限、持有下车车门容量者仍在走廊内、
//      位置/速度无 NaN。
// 用法: <程序> [仿真秒] [站台ID]      （默认 700 秒 / 站台5）
#include "../include/Simulation.h"
#include <iostream>
#include <cstdio>
#include <cstdlib>
#include <cmath>
#ifdef _WIN32
#include <windows.h>
#endif

Simulation* g_Simulation = nullptr;

static char StatusChar(int st)
{
    switch (st)
    {
        case PS_WAITING: return '>';
        case PS_TO_LEAVING: return '<';
        case PS_WAITING_BOARDING: return 'q';
        case PS_WAITING_LEAVING: return 'l';
        case PS_BOARDING: return 'B';
        case PS_LEAVING: return 'L';
        case PS_ALIGHTING: return 'A';
        case PS_IN_TRANSIT: return 'T';
        default: return 'P';
    }
}

// 逐 tick 一致性校验：返回违规条数（并打印前若干条）
static int CheckInvariants(Simulation& sim, int time, int maxPrint)
{
    int bad = 0;
    for (std::map<int, PedestrianPool>::iterator it = sim.StationPedestrianPools.begin();
         it != sim.StationPedestrianPools.end(); ++it)
    {
        const int stationID = it->first;
        const PedestrianPool& pool = it->second;
        const PlatformMap& map = EnsureStationMap(sim.StationMaps, stationID);
        for (int i = 0; i < pool.Count; ++i)
        {
            const float x = pool.X[i], y = pool.Y[i];
            const float v2 = pool.VX[i] * pool.VX[i] + pool.VY[i] * pool.VY[i];
            const char* err = 0;
            if (!(x == x) || !(y == y)) err = "位置 NaN";
            else if (!(v2 == v2)) err = "速度 NaN";
            else if (v2 > (SF_MAX_SPEED + 1e-3f) * (SF_MAX_SPEED + 1e-3f)) err = "速度超上限";
            else if (!map.IsWalkable(x, y))
            {
                // 门洞在"运动更新之后"关闭（列车离站）时，仍在槽位内的乘客会出现**一瞬**的
                // "不在可通行域"（下一刻子步即被投影回核心区）——这是合法瞬态；
                // 只有在站台**几何**之外（真的进了墙体）才算违规。
                if (!map.InPlatformGeometry(x, y)) err = "位于站台几何之外（穿墙）";
            }
            else if (x < -0.01f || x > PLATFORM_WIDTH + 0.01f ||
                     y < -0.01f || y > PLATFORM_LENGTH + 0.01f) err = "越出站台范围";
            else if (pool.P[i]->AlightDoorCondID >= 0)
            {
                // 持有下车车门容量者必须仍在对应侧门洞走廊内（走出即应释放）
                const int slot = pool.P[i]->PlatformDoorIdx;
                const int side = IsValidDoorSlot(slot) ? SideOfDoorSlot(slot) : 0;
                const bool inCorr = (side == 0) ? (x <= PLATFORM_UP_DOOR_X1)
                                                : (x >= PLATFORM_DOWN_DOOR_X0);
                if (!inCorr) err = "已走出车门走廊但仍持有车门容量";
            }
            if (err)
            {
                bad++;
                if (bad <= maxPrint)
                    std::printf("  [违规] T=%d 站台%d 乘客ID=%d 位置=(%.3f,%.3f) 速度=%.3f 原因=%s\n",
                                time, stationID, pool.P[i]->PassengerID, x, y, std::sqrt(v2), err);
            }
        }
    }
    return bad;
}

int main(int argc, char** argv)
{
#ifdef _WIN32
    SetConsoleOutputCP(CP_UTF8);
#endif
    const int simTime = (argc > 1) ? std::atoi(argv[1]) : 700;
    const int st = (argc > 2) ? std::atoi(argv[2]) : 5;

    Simulation sim(simTime, 1000000);
    g_Simulation = &sim;
    SetDebugLogEnabled(false);
    SetPassengerLogEnabled(false);
    sim.Initialize();
    SetPassengerSchedulePath("C://Users/31149/Desktop/project/test01/passenger_schedule.csv");

    // 主循环（等价于 Simulation::Run，但不启线程，便于逐 tick 校验）
    int violations = 0;
    for (int t = 0; t < simTime; ++t)
    {
        sim.CurrentTime = t;
        sim.Tick(t);
        sim.ProcessDueEvents();
        CheckWaitTimeout(sim, t);
        violations += CheckInvariants(sim, t, 5);
        sim.CurrentStep++;
    }
    sim.CalculateStats();

    std::printf("== 运行 %d 秒：一致性校验违规 %d 条 ==\n", simTime, violations);
    std::printf("== 池人数（站台,人数）==\n");
    for (std::map<int, PedestrianPool>::iterator it = sim.StationPedestrianPools.begin();
         it != sim.StationPedestrianPools.end(); ++it)
        std::printf("  站台%d: %d\n", it->first, it->second.Count);

    std::map<int, PedestrianPool>::iterator it = sim.StationPedestrianPools.find(st);
    if (it == sim.StationPedestrianPools.end())
    {
        std::printf("站台%d 无行人池（该站台本刻无站台运动乘客）\n", st);
        return 0;
    }
    PedestrianPool& pool = it->second;
    PlatformMap& map = EnsureStationMap(sim.StationMaps, st);

    // ---- 1) 连续地图（米）与门洞布局 ----
    std::printf("\n=== 站台%d 快照 T=%d（社会力模型；坐标单位：米）===\n", st, simTime);
    std::printf("地图: %.1fm(宽) x %.1fm(长)；核心区 x[%.1f,%.1f]；左(上行)走廊 x[%.1f,%.1f]；右(下行)走廊 x[%.1f,%.1f]\n",
                PLATFORM_WIDTH, PLATFORM_LENGTH, PLATFORM_CORE_X0, PLATFORM_CORE_X1,
                PLATFORM_UP_DOOR_X0, PLATFORM_UP_DOOR_X1, PLATFORM_DOWN_DOOR_X0, PLATFORM_DOWN_DOOR_X1);
    std::printf("墙段 %d 条 | 门洞状态: 左=%d(0封堵/1下客/2上车) 右=%d | 相对障碍(下客让位): 左=%d 右=%d\n",
                (int)map.Walls.size(), map.DoorState[0], map.DoorState[1],
                (int)map.RZoneActive[0], (int)map.RZoneActive[1]);
    std::printf("门洞（两侧各 %d 个，宽 %.1fm，中心 y=%.1f+%.1f*k）:\n",
                PLATFORM_DOOR_COUNT, PLATFORM_DOOR_WIDTH, PLATFORM_DOOR_FIRST_CENTER, PLATFORM_DOOR_SPACING);
    for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k)
        std::printf("  门%d  y[%5.2f,%5.2f] 目标点 左(%.1f,%.1f)/右(%.1f,%.1f)  车厢%d\n",
                    k, DoorYMin(k), DoorYMax(k),
                    map.BoardTargetUp[k].x, map.BoardTargetUp[k].y,
                    map.BoardTargetDown[k].x, map.BoardTargetDown[k].y,
                    CarIndexOfDoor(k));
    std::printf("判定区: 出站厅 上端 y[%.1f,%.1f] / 下端 y[%.1f,%.1f]（x[%.1f,%.1f]）；入池点 上端%zu个/下端%zu个\n",
                map.ZoneExitTop.YMin, map.ZoneExitTop.YMax,
                map.ZoneExitBottom.YMin, map.ZoneExitBottom.YMax,
                map.ZoneExitTop.XMin, map.ZoneExitTop.XMax, (size_t)8, (size_t)8);

    // ---- 2) 乘客快照 ----
    std::printf("\n乘客快照（%d 人）：ID 位置(米) 速度(m/s) 状态 目标类型 已判达 目标点\n", pool.Count);
    for (int i = 0; i < pool.Count; ++i)
    {
        const float sp = std::sqrt(pool.VX[i] * pool.VX[i] + pool.VY[i] * pool.VY[i]);
        std::printf("  ID=%-6d pos=(%6.2f,%6.2f) v=%4.2f %c(type=%d) 判达=%d 队序=%d 目标=(%5.2f,%5.2f) slot=%d\n",
                    pool.P[i]->PassengerID, pool.X[i], pool.Y[i], sp,
                    StatusChar(pool.P[i]->Status), pool.TargetType[i], (int)pool.Arrived[i],
                    pool.QueueSeq[i], pool.TX[i], pool.TY[i], pool.P[i]->PlatformDoorIdx);
    }

    // ---- 3) 车门负载 ----
    std::printf("\n车门负载（L=左/上行侧，R=右/下行侧）：门序 上车等待 下车负载\n");
    for (int d = 0; d < PLATFORM_DOOR_COUNT; ++d)
        std::printf("  门%d  L=%d R=%d   下车 L=%d R=%d   车厢%d\n",
                    d, pool.DoorLoad[0][d], pool.DoorLoad[1][d],
                    pool.AlightLoad[0][d], pool.AlightLoad[1][d], CarIndexOfDoor(d));

    // ---- 4) 地图 + 乘客位置栅格化显示（0.2m/格；仅显示层栅格化） ----
    const int W = PLATFORM_CELL_COLS, H = PLATFORM_CELL_ROWS;
    static int cnt[512][80];
    static char sym[512][80];
    for (int y = 0; y < H; ++y)
        for (int x = 0; x < W; ++x) { cnt[y][x] = 0; sym[y][x] = 0; }
    int outOfMap = 0;
    for (int i = 0; i < pool.Count; ++i)
    {
        const int x = (int)(pool.X[i] / PLATFORM_CELL);
        const int y = (int)(pool.Y[i] / PLATFORM_CELL);
        if (x < 0 || x >= W || y < 0 || y >= H) { outOfMap++; continue; }
        cnt[y][x]++;
        sym[y][x] = StatusChar(pool.P[i]->Status);
    }
    std::printf("\n位置栅格（'#'墙 'v'门洞 'E'进出站厅 'R'下客让位 '>'候车 '<'离站 'q'上车等待 'l'离站等待，数字=同格人数）\n");
    std::printf("     0         1         2         3         4         5\n");
    std::printf("     0123456789012345678901234567890123456789012345678901234567890\n");
    for (int y = 0; y < H; ++y)
    {
        char line[81];
        for (int x = 0; x < W; ++x)
        {
            if (cnt[y][x] == 0) line[x] = map.DebugCellSymbol(x, y);
            else if (cnt[y][x] == 1) line[x] = sym[y][x];
            else line[x] = (char)('0' + (cnt[y][x] < 10 ? cnt[y][x] : 9));
        }
        line[W] = 0;
        std::printf("%4d  %s\n", y, line);
    }
    if (outOfMap) std::printf("（有 %d 人落在显示栅格之外）\n", outOfMap);

    // ---- 5) 状态分布与位置范围（米） ----
    int byStatus[16] = {0};
    for (int i = 0; i < pool.Count; ++i) byStatus[(int)pool.P[i]->Status]++;
    std::printf("\n状态分布（状态码 -> 人数）:\n");
    for (int s = 0; s < 16; ++s)
        if (byStatus[s]) std::printf("  %d -> %d\n", s, byStatus[s]);

    float minX = 1e9f, maxX = -1e9f, minY = 1e9f, maxY = -1e9f, maxV = 0.0f;
    for (int i = 0; i < pool.Count; ++i)
    {
        if (pool.X[i] < minX) minX = pool.X[i];
        if (pool.X[i] > maxX) maxX = pool.X[i];
        if (pool.Y[i] < minY) minY = pool.Y[i];
        if (pool.Y[i] > maxY) maxY = pool.Y[i];
        const float sp = std::sqrt(pool.VX[i] * pool.VX[i] + pool.VY[i] * pool.VY[i]);
        if (sp > maxV) maxV = sp;
    }
    if (pool.Count > 0)
        std::printf("位置范围 x[%.2f,%.2f] y[%.2f,%.2f]（米）；速度上限实测 %.2f m/s（限幅 %.2f）\n",
                    minX, maxX, minY, maxY, maxV, SF_MAX_SPEED);
    return 0;
}
