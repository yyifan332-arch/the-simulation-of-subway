// ==================== 站台乘客行为轨迹导出（社会力模型 → 网页前端数据） ====================
// 用法：sf_trace_export.exe <站台ID> <起始tick> <结束tick> [输出路径] [--step N]
// 说明：只驱动仿真主循环并**只读**仿真状态，不修改任何仿真逻辑。
// 输出：window.PLATFORM_TRACE = { meta, statusNames, statusCodes, map, doorRuns, counts, passengers }
#include "../include/Simulation.h"
#include <cstdio>
#include <cstdlib>
#include <cmath>
#include <fstream>
#include <sstream>
#include <string>
#include <vector>
#include <map>

Simulation* g_Simulation = nullptr;

static int Cm(float m) { return (int)std::lround(m * 100.0); }

struct PedRec
{
    int id, tt, slot, ss, ds, mw, r, v0, seq, t0, t1, lastSt, lxCm, lyCm, qside;
    std::vector<int> xs, ys;
    std::vector<std::pair<int, int> > st;
    PedRec() : id(0), tt(0), slot(-1), ss(-1), ds(-1), mw(0), r(22), v0(150),
               seq(-1), t0(0), t1(-1), lastSt(-1), lxCm(0), lyCm(0), qside(-1) {}
};

static void PushRect(std::ostringstream& o, const Rect& r)
{
    o << "[" << Cm(r.X0) << "," << Cm(r.Y0) << "," << Cm(r.X1) << "," << Cm(r.Y1) << "]";
}
static void PushVec(std::ostringstream& o, const Vec2& v)
{
    o << "[" << Cm(v.x) << "," << Cm(v.y) << "]";
}
static bool InLeftCorridor(const WallSegment& s)
{
    return !(s.X0 > PLATFORM_CORE_X0 + 1e-4f && s.X1 > PLATFORM_CORE_X0 + 1e-4f);
}
static bool InRightCorridor(const WallSegment& s)
{
    return !(s.X1 < PLATFORM_CORE_X1 - 1e-4f && s.X0 < PLATFORM_CORE_X1 - 1e-4f);
}

int main(int argc, char** argv)
{
    int posArgs[3] = { 5, 600, 1000 };
    int nPos = 0;
    std::string outPath = "web/data/platform_trace.js";
    int step = 1;
    for (int a = 1; a < argc; ++a)
    {
        const std::string arg = argv[a];
        if (arg == "--step" && a + 1 < argc) { step = std::atoi(argv[++a]); continue; }
        if (nPos < 3) { posArgs[nPos++] = std::atoi(argv[a]); continue; }
        outPath = arg;
    }
    const int stationID = posArgs[0], startTick = posArgs[1], endTick = posArgs[2];
    if (step < 1) step = 1;
    if (endTick <= startTick) { std::fprintf(stderr, "参数错误：endTick 必须大于 startTick\n"); return 2; }

    Simulation sim(endTick + 1, 1000000);
    g_Simulation = &sim;
    SetDebugLogEnabled(false);
    SetPassengerLogEnabled(false);
    sim.Initialize();
    SetPassengerSchedulePath("C://Users/31149/Desktop/project/test01/passenger_schedule.csv");

    std::vector<PedRec> recs;
    std::map<int, int> recIndex;
    std::vector<int> cntPool, cntWalking, cntQueued, cntBoarding, cntLeaving;
    std::vector<int> runTick, runL, runR, runHadL, runHadR;
    std::vector<std::pair<int, int> > congrAbandons;
    std::vector<std::pair<int, int> > leftBehind;
    int lastL = -2, lastR = -2, lastHadL = -2, lastHadR = -2, lastCong = 0, lastLeft = 0;
    int poolPeak = 0;
    long long sampleCount = 0;

    for (int t = 0; t <= endTick; ++t)
    {
        sim.CurrentTime = t;
        sim.Tick(t);
        sim.ProcessDueEvents();
        CheckWaitTimeout(sim, t);
        sim.CurrentStep++;

        {
            const int nowCong = (sim.AbandonCongestionByStation.count(stationID) != 0)
                              ? sim.AbandonCongestionByStation[stationID] : 0;
            if (nowCong > lastCong) { congrAbandons.push_back(std::make_pair(t, nowCong - lastCong)); lastCong = nowCong; }
        }
        if (t < startTick) continue;

        {
            const int nowLeft = (sim.LeftBehindByStation.count(stationID) != 0)
                              ? sim.LeftBehindByStation[stationID] : 0;
            if (t == startTick) { lastLeft = nowLeft; }   // 窗口起点作基线
            if (nowLeft > lastLeft) { leftBehind.push_back(std::make_pair(t, nowLeft - lastLeft)); lastLeft = nowLeft; }
        }
        PlatformMap& map = EnsureStationMap(sim.StationMaps, stationID);
        const int l = map.GetDoorCorridorState(0), r = map.GetDoorCorridorState(1);
        int hadL = 0, hadR = 0;
        std::map<int, PedestrianPool>::iterator pit = sim.StationPedestrianPools.find(stationID);
        if (pit != sim.StationPedestrianPools.end())
        {
            for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k)
            {
                if (pit->second.StopHadAlighting[0][k] > 0) hadL = 1;
                if (pit->second.StopHadAlighting[1][k] > 0) hadR = 1;
            }
        }
        const bool needNewRun = (runTick.empty() || l != lastL || r != lastR || hadL != lastHadL || hadR != lastHadR);
        if (needNewRun)
        {
            runTick.push_back(t); runL.push_back(l); runR.push_back(r);
            runHadL.push_back(hadL); runHadR.push_back(hadR);
            lastL = l; lastR = r; lastHadL = hadL; lastHadR = hadR;
        }

        int walking = 0, queued = 0, boarding = 0, leaving = 0, cnt = 0;
        if (pit != sim.StationPedestrianPools.end())
        {
            PedestrianPool& pool = pit->second;
            cnt = pool.Count;
            if (cnt > poolPeak) poolPeak = cnt;
            const bool samplePed = (((t - startTick) % step) == 0);
            for (int i = 0; i < pool.Count; ++i)
            {
                const int st = pool.P[i]->Status;
                if (st == PS_WAITING) ++walking;
                else if (st == PS_WAITING_BOARDING) ++queued;
                else if (st == PS_BOARDING) ++boarding;
                else if (st == PS_WAITING_LEAVING) ++leaving;
                if (!samplePed) continue;
                const int id = pool.PID[i];
                int ri;
                std::map<int, int>::iterator it = recIndex.find(id);
                if (it == recIndex.end())
                {
                    PedRec rec;
                    rec.id = id;
                    rec.tt = pool.TargetType[i];
                    rec.slot = pool.P[i]->PlatformDoorIdx;
                    rec.ss = pool.P[i]->StartStationID;
                    rec.ds = pool.P[i]->DestinationStationID;
                    rec.mw = pool.P[i]->MaxWaitTime;
                    rec.r = Cm(pool.Radius[i]);
                    rec.v0 = Cm(pool.V0[i]);
                    rec.t0 = t;
                    rec.t1 = t;
                    ri = (int)recs.size();          // 新记录下标（缺这行会用到未初始化的 ri → 越界崩溃）
                    recs.push_back(rec);
                    recIndex[id] = ri;
                }
                else ri = it->second;
                PedRec& rec = recs[ri];
                for (int gt = rec.t1 + step; gt < t; gt += step) { rec.xs.push_back(rec.lxCm); rec.ys.push_back(rec.lyCm); }
                const int xc = Cm(pool.X[i]), yc = Cm(pool.Y[i]);
                rec.xs.push_back(xc); rec.ys.push_back(yc);
                rec.lxCm = xc; rec.lyCm = yc; rec.t1 = t;
                if (st != rec.lastSt) { rec.st.push_back(std::make_pair(t, st)); rec.lastSt = st; }
                if (pool.QueueSeq[i] >= 0) rec.seq = pool.QueueSeq[i];
                if (pool.QueueSide[i] >= 0) rec.qside = pool.QueueSide[i];
                ++sampleCount;
            }
        }
        cntPool.push_back(cnt);
        cntWalking.push_back(walking);
        cntQueued.push_back(queued);
        cntBoarding.push_back(boarding);
        cntLeaving.push_back(leaving);
    }

    PlatformMap gm;
    gm.Initialize();

    std::ostringstream o;
    o << "window.PLATFORM_TRACE = {\n";
    o << "\"meta\":{"
      << "\"stationID\":" << stationID
      << ",\"startTick\":" << startTick << ",\"endTick\":" << endTick
      << ",\"tickSeconds\":1,\"step\":" << step
      << ",\"posEnc\":\"delta-cm\""
      << ",\"simSeconds\":" << sim.SimulationTime
      << ",\"totalPassengers\":" << sim.Stats.TotalPassengers
      << ",\"departed\":" << sim.Stats.TotalDeparted
      << ",\"abandoned\":" << sim.Stats.TotalAbandoned
      << ",\"nonSF\":" << (sim.UsesStationMovement(stationID) ? 0 : 1)
      << ",\"walkToDoor\":" << NON_SF_WALK_TO_DOOR_TIME
      << ",\"walkToExit\":" << NON_SF_WALK_TO_EXIT_TIME
      << ",\"boardTime\":" << DEFAULT_BOARD_TIME
      << ",\"alightTime\":" << DEFAULT_ALIGHT_TIME
      << ",\"generatedBy\":\"web/tools/sf_trace_export.cpp（社会力模型 + 连续坐标地图）\""
      << ",\"units\":\"坐标均为厘米整数（前端 /100 得米）；tick=1s；pos 为增量编码\""
      << ",\"poolPeak\":" << poolPeak << ",\"samples\":" << sampleCount
      << ",\"passengerCount\":" << (int)recs.size()
      << ",\"congestionAbandon\":[";
    for (size_t ci = 0; ci < congrAbandons.size(); ++ci)
    {
        if (ci) o << ",";
        o << "[" << congrAbandons[ci].first << "," << congrAbandons[ci].second << "]";
    }
    o << "],\"leftBehind\":[";
    for (size_t ci = 0; ci < leftBehind.size(); ++ci)
    {
        if (ci) o << ",";
        o << "[" << leftBehind[ci].first << "," << leftBehind[ci].second << "]";
    }
    o << "]},\n";

    o << "\"statusNames\":{";
    for (int s = 0; s < 16; ++s) { if (s) o << ","; o << "\"" << s << "\":\"" << GetStatusName(0, s) << "\""; }
    o << "},\n\"statusCodes\":{"
      << "\"generated\":" << PS_GENERATED << ",\"entering\":" << PS_ENTERING
      << ",\"waiting\":" << PS_WAITING << ",\"waitingBoarding\":" << PS_WAITING_BOARDING
      << ",\"boarding\":" << PS_BOARDING << ",\"inTransit\":" << PS_IN_TRANSIT
      << ",\"alighting\":" << PS_ALIGHTING << ",\"waitingLeaving\":" << PS_WAITING_LEAVING
      << ",\"leaving\":" << PS_LEAVING << ",\"toLeaving\":" << PS_TO_LEAVING
      << ",\"departed\":" << PS_DEPARTED << ",\"abandoned\":" << PS_ABANDONED << "},\n";

    o << "\"map\":{"
      << "\"width\":" << Cm(PLATFORM_WIDTH) << ",\"length\":" << Cm(PLATFORM_LENGTH)
      << ",\"cell\":" << Cm(PLATFORM_CELL) << ",\"doorCount\":" << PLATFORM_DOOR_COUNT
      << ",\"doorWidth\":" << Cm(PLATFORM_DOOR_WIDTH) << ",\"doorSpacing\":" << Cm(PLATFORM_DOOR_SPACING)
      << ",\"doorFirstCenter\":" << Cm(PLATFORM_DOOR_FIRST_CENTER)
      << ",\"concourseDepth\":" << Cm(PLATFORM_CONCOURSE_DEPTH)
      << ",\"doorTrainX\":" << Cm(PLATFORM_UP_DOOR_TRAIN_X)
      << ",\"boardDoneX\":" << Cm(PLATFORM_CORE_X0 - SF_BOARD_DONE_GAP)
      << ",\"boardBandTol\":" << Cm(SF_BOARD_BAND_TOL)
      << ",\"boardArriveRadius\":" << Cm(SF_BOARD_TRAIN_ARRIVE_R)
      << ",\"queueLaneX\":" << Cm(SF_QUEUE_LANE_X) << ",\"queueHeadGap\":" << Cm(SF_QUEUE_HEAD_GAP)
      << ",\"queueSpacing\":" << Cm(SF_QUEUE_SPACING) << ",\"queueColHalf\":" << Cm(SF_QUEUE_COL_HALF)
      << ",\"queueColHeadGap\":" << Cm(SF_QUEUE_COL_HEAD_GAP) << ",\"queueMaxLen\":" << SF_QUEUE_MAX_LEN
      << ",\"queueOrderRadius\":" << Cm(SF_QUEUE_ORDER_RADIUS)
      << ",\"queueEnterHalf\":" << Cm(SF_QUEUE_ENTER_HALF)
      << ",\"queueRowSplit\":" << SF_QUEUE_ROW_SPLIT << ",\"queueRowGap\":" << Cm(SF_QUEUE_ROW_GAP)
      << ",\"waypointOut\":" << Cm(PLATFORM_DOOR_WAYPOINT_OUT)
      << ",\"waypointIn\":" << Cm(PLATFORM_DOOR_WAYPOINT_IN)
      << ",\"core\":[" << Cm(gm.Core.X0) << "," << Cm(gm.Core.Y0) << "," << Cm(gm.Core.X1) << "," << Cm(gm.Core.Y1) << "]"
      << ",\"upStrip\":[" << Cm(PLATFORM_UP_DOOR_X0) << ",0," << Cm(PLATFORM_UP_DOOR_X1) << "," << Cm(PLATFORM_LENGTH) << "]"
      << ",\"downStrip\":[" << Cm(PLATFORM_DOWN_DOOR_X0) << ",0," << Cm(PLATFORM_DOWN_DOOR_X1) << "," << Cm(PLATFORM_LENGTH) << "]"
      << ",\"upSlots\":[";
    for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k) { if (k) o << ","; PushRect(o, gm.UpSlot[k]); }
    o << "],\"downSlots\":[";
    for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k) { if (k) o << ","; PushRect(o, gm.DownSlot[k]); }
    o << "],\"doorCentersY\":[";
    for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k) { if (k) o << ","; o << Cm(DoorCenterY(k)); }
    o << "],\"boardTargetsUp\":[";
    for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k) { if (k) o << ","; PushVec(o, gm.BoardTargetUp[k]); }
    o << "],\"boardTargetsDown\":[";
    for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k) { if (k) o << ","; PushVec(o, gm.BoardTargetDown[k]); }
    o << "],\"exitTop\":";
    o << "[" << Cm(gm.ZoneExitTop.XMin) << "," << Cm(gm.ZoneExitTop.YMin) << "," << Cm(gm.ZoneExitTop.XMax) << "," << Cm(gm.ZoneExitTop.YMax) << "]";
    o << ",\"exitBottom\":";
    o << "[" << Cm(gm.ZoneExitBottom.XMin) << "," << Cm(gm.ZoneExitBottom.YMin) << "," << Cm(gm.ZoneExitBottom.XMax) << "," << Cm(gm.ZoneExitBottom.YMax) << "]";
    o << ",\"exitTargetsTop\":[";
    for (int i = 0; i < 6; ++i) { if (i) o << ","; PushVec(o, gm.ExitTargetTop[i]); }
    o << "],\"exitTargetsBottom\":[";
    for (int i = 0; i < 6; ++i) { if (i) o << ","; PushVec(o, gm.ExitTargetBottom[i]); }
    o << "],\"entrancesTop\":[";
    for (int i = 0; i < 8; ++i) { if (i) o << ","; PushVec(o, gm.EntranceTop[i]); }
    o << "],\"entrancesBottom\":[";
    for (int i = 0; i < 8; ++i) { if (i) o << ","; PushVec(o, gm.EntranceBottom[i]); }
    o << "],\"zones\":[";
    for (size_t zi = 0; zi < gm.Zones.size(); ++zi)
    {
        if (zi) o << ",";
        o << "{\"kind\":" << gm.Zones[zi].Kind << ",\"side\":" << gm.Zones[zi].Side
          << ",\"door\":" << gm.Zones[zi].DoorIndex << ",\"area\":";
        PushRect(o, gm.Zones[zi].Area);
        o << "}";
    }
    o << "],\"walls\":{\"ends\":[";
    {
        PlatformMap w;
        w.Initialize();
        w.SetAllDoorCorridors(DOOR_CORRIDOR_BLOCKED);
        w.RebuildWalls();
        bool first = true;
        for (size_t i = 0; i < w.Walls.size(); ++i)
        {
            const WallSegment& s = w.Walls[i];
            if (std::fabs(s.Y0 - s.Y1) > 1e-4f) continue;
            if (!first) o << ","; first = false;
            o << "[" << Cm(s.X0) << "," << Cm(s.Y0) << "," << Cm(s.X1) << "," << Cm(s.Y1) << "]";
        }
        o << "],\"side0\":{\"closed\":[";
        first = true;
        for (size_t i = 0; i < w.Walls.size(); ++i)
        {
            const WallSegment& s = w.Walls[i];
            if (!InLeftCorridor(s)) continue;
            if (!first) o << ","; first = false;
            o << "[" << Cm(s.X0) << "," << Cm(s.Y0) << "," << Cm(s.X1) << "," << Cm(s.Y1) << "]";
        }
        o << "],\"open\":[";
        w.SetAllDoorCorridors(DOOR_CORRIDOR_BOARDING);
        w.RebuildWalls();
        first = true;
        for (size_t i = 0; i < w.Walls.size(); ++i)
        {
            const WallSegment& s = w.Walls[i];
            if (!InLeftCorridor(s)) continue;
            if (!first) o << ","; first = false;
            o << "[" << Cm(s.X0) << "," << Cm(s.Y0) << "," << Cm(s.X1) << "," << Cm(s.Y1) << "]";
        }
        o << "]},\"side1\":{\"closed\":[";
        w.SetAllDoorCorridors(DOOR_CORRIDOR_BLOCKED);
        w.RebuildWalls();
        first = true;
        for (size_t i = 0; i < w.Walls.size(); ++i)
        {
            const WallSegment& s = w.Walls[i];
            if (!InRightCorridor(s)) continue;
            if (!first) o << ","; first = false;
            o << "[" << Cm(s.X0) << "," << Cm(s.Y0) << "," << Cm(s.X1) << "," << Cm(s.Y1) << "]";
        }
        o << "],\"open\":[";
        w.SetAllDoorCorridors(DOOR_CORRIDOR_BOARDING);
        w.RebuildWalls();
        first = true;
        for (size_t i = 0; i < w.Walls.size(); ++i)
        {
            const WallSegment& s = w.Walls[i];
            if (!InRightCorridor(s)) continue;
            if (!first) o << ","; first = false;
            o << "[" << Cm(s.X0) << "," << Cm(s.Y0) << "," << Cm(s.X1) << "," << Cm(s.Y1) << "]";
        }
        o << "]}}},\n";
    }

    o << "\"doorRuns\":{\"tick\":[";
    for (size_t i = 0; i < runTick.size(); ++i) { if (i) o << ","; o << runTick[i]; }
    o << "],\"left\":[";
    for (size_t i = 0; i < runL.size(); ++i) { if (i) o << ","; o << runL[i]; }
    o << "],\"right\":[";
    for (size_t i = 0; i < runR.size(); ++i) { if (i) o << ","; o << runR[i]; }
    o << "],\"hadL\":[";
    for (size_t i = 0; i < runHadL.size(); ++i) { if (i) o << ","; o << runHadL[i]; }
    o << "],\"hadR\":[";
    for (size_t i = 0; i < runHadR.size(); ++i) { if (i) o << ","; o << runHadR[i]; }
    o << "]},\n";

    {
        const char* cnames[5] = { "pool", "walking", "queued", "boarding", "leaving" };
        const std::vector<int>* carr[5] = { &cntPool, &cntWalking, &cntQueued, &cntBoarding, &cntLeaving };
        o << "\"counts\":{";
        for (int ci = 0; ci < 5; ++ci)
        {
            if (ci) o << ",";
            o << "\"" << cnames[ci] << "\":[";
            const std::vector<int>& v = *carr[ci];
            for (size_t i = 0; i < v.size(); ++i) { if (i) o << ","; o << v[i]; }
            o << "]";
        }
        o << "},\n";
    }

    o << "\"passengers\":[\n";
    for (size_t ri = 0; ri < recs.size(); ++ri)
    {
        PedRec& r = recs[ri];
        if (ri) o << ",\n";
        o << "{\"id\":" << r.id << ",\"tt\":" << r.tt << ",\"slot\":" << r.slot
          << ",\"ss\":" << r.ss << ",\"ds\":" << r.ds << ",\"mw\":" << r.mw
          << ",\"r\":" << r.r << ",\"v0\":" << r.v0 << ",\"seq\":" << r.seq << ",\"qside\":" << r.qside
          << ",\"t0\":" << r.t0 << ",\"t1\":" << r.t1 << ",\"st\":[";
        for (size_t k = 0; k < r.st.size(); ++k) { if (k) o << ","; o << "[" << r.st[k].first << "," << r.st[k].second << "]"; }
        o << "],\"pos\":[";
        for (size_t k = 0; k < r.xs.size(); ++k)
        {
            if (k == 0) o << r.xs[0] << "," << r.ys[0];
            else o << "," << (r.xs[k] - r.xs[k - 1]) << "," << (r.ys[k] - r.ys[k - 1]);
            if (k > 0 && k % 12 == 0) o << "\n";
        }
        o << "]}";
    }
    o << "\n]};\n";

    std::ofstream out(outPath.c_str(), std::ios::binary);
    if (!out) { std::fprintf(stderr, "无法写出 %s\n", outPath.c_str()); return 3; }
    out << o.str();
    out.close();
    std::fprintf(stderr, "[ok] 已写出 %s（%.1f KB）：站台 %d，tick %d..%d，乘客 %d 人，采样 %lld 点，池峰值 %d\n",
                 outPath.c_str(), o.str().size() / 1024.0, stationID, startTick, endTick,
                 (int)recs.size(), sampleCount, poolPeak);
    return 0;
}
