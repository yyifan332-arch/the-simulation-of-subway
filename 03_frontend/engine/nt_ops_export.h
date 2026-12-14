#ifndef NT_OPS_EXPORT_H
#define NT_OPS_EXPORT_H
// ============================================================================
//  nt_ops_export.h —— 运营侧导出（单后端方案的"另一半"）
// ----------------------------------------------------------------------------
//  作用：把新 test01 内核里的列车/时刻表/运行记录，写成前端 19 键里的
//        trains / timetable / trainRecords，并补齐旧版由 yyf 提供的
//        config.line / config.train 两个子段。
//
//  数据来源（全部是后端公开成员，不读日志、不猜）：
//    sim.TrainRunRecords   (serviceID,station) → 计划/实际到发   Simulation.h:246
//    sim.Trains            trainID → Train 实体（末刻存活）      Simulation.h:229
//    sim.TrainData         线路/站台/车次                       Simulation.h:235
//    sim.Passengers        TrainID + Start/DestinationStation    Common/Passenger.h
//
//  口径说明（必须知道）：
//    · 单线、不换乘 ⇒ 乘客的上车站就是 StartStationID、下车站就是
//      DestinationStationID，所乘列车就是 TrainID。据此反推逐列车逐站
//      上下车人数，不依赖事件序列（因此与后端内部的事件计数无关）。
//    · TrainRunRecords 的键是 (ServiceID, 站台)，而 Passenger.TrainID 是列车
//      实体 ID，两者需要 svcOfTrain 映射（主机在主循环里逐刻采样得到）。
//    · 本后端不产出 doorSwitch（门洞三态时序）与 skipStop（跳站执行）：
//      门洞时序在 series.doorOpen / trace_*.doorRuns 里；跳站的内核函数虽已
//      实现但全树无调用点。两者写 0，并由主机记入 scenario.notApplied。
// ============================================================================

#include <algorithm>
#include <map>
#include <ostream>
#include <set>
#include <string>
#include <utility>
#include <vector>

// 一次停站记录（按计划到达时刻排序 = 实际行程顺序）
struct NtStopRec {
    int station;
    int sArr, aArr, sDep, aDep;
    NtStopRec() : station(0), sArr(-1), aArr(-1), sDep(-1), aDep(-1) {}
};

struct NtOpsData {
    // 结果标量
    int serviceCount;
    int trainArrive;
    int trainDepart;
    int trainDestroy;
    int peakOnboard;
    int oneWayTime;
    int capacity;
    int cars;
    // 明细
    std::map<int, std::vector<NtStopRec> > bySvc;                 // 车次 → 停站序列
    std::map<int, int> dirOf;                                     // 车次 → 方向（+1 上行 / -1 下行）
    std::map<std::pair<int, int>, int> boarded;                   // (车次,站台) → 上车人数
    std::map<std::pair<int, int>, int> alighted;                  // (车次,站台) → 下车人数

    NtOpsData()
        : serviceCount(0), trainArrive(0), trainDepart(0), trainDestroy(0)
        , peakOnboard(0), oneWayTime(0), capacity(600), cars(4) {}
};

// 归因一次：把「此刻在车上」的乘客记到 (车次, 上车站) / (车次, 目的站)
//
// ★ 为什么必须逐刻采样，不能等结束时再统计：
//   内核在乘客**下车离站**时会把 Passenger::TrainID 复位成 -1（实测：30 170 人里
//   只有 263 个在途乘客的 TrainID > 0）。所以"结束后按 TrainID 反推所乘列车"
//   只能捞到末刻还在车上的人，逐站上下车会严重少算。
//   办法：运行中每 30 仿真秒扫一遍，用 seen 记住已归因的乘客，只算第一次。
//   30 s 远小于最短乘距（最短单程 227 s），不会漏。
inline void NtAttributeOnce(Simulation& sim, const std::map<int, int>& svcOfTrain,
                            std::set<int>& seen,
                            std::map<std::pair<int, int>, int>& boarded,
                            std::map<std::pair<int, int>, int>& alighted)
{
    for (std::map<int, Passenger>::const_iterator it = sim.Passengers.begin();
         it != sim.Passengers.end(); ++it) {
        const Passenger& p = it->second;
        if (p.TrainID <= 0) continue;                       // 还没上车 / 已经下车
        if (seen.find(p.PassengerID) != seen.end()) continue;
        std::map<int, int>::const_iterator s = svcOfTrain.find(p.TrainID);
        if (s == svcOfTrain.end()) continue;                // 列车还没被采样到，下一轮再说
        seen.insert(p.PassengerID);
        boarded[std::make_pair(s->second, p.StartStationID)]++;
        alighted[std::make_pair(s->second, p.DestinationStationID)]++;
    }
}

// 一次性把运营侧要用的东西全部算出来（stats 与三个运营键都要用，只算一遍）
inline NtOpsData NtComputeOps(Simulation& sim,
                              const std::map<std::pair<int, int>, int>& boarded,
                              const std::map<std::pair<int, int>, int>& alighted)
{
    NtOpsData O;
    O.boarded = boarded;
    O.alighted = alighted;

    // 1) 运行记录分组 + 按计划到达时刻排序（冒泡足够：每车次 ≤ 64 站）
    for (std::map<std::pair<int, int>, TrainRunRecord>::const_iterator it = sim.TrainRunRecords.begin();
         it != sim.TrainRunRecords.end(); ++it) {
        NtStopRec r;
        r.station = it->second.StationID;
        r.sArr = it->second.ScheduledArrive;
        r.aArr = it->second.ActualArrive;
        r.sDep = it->second.ScheduledDepart;
        r.aDep = it->second.ActualDepart;
        O.bySvc[it->second.ServiceID].push_back(r);
    }
    for (std::map<int, std::vector<NtStopRec> >::iterator it = O.bySvc.begin(); it != O.bySvc.end(); ++it) {
        std::vector<NtStopRec>& v = it->second;
        const size_t n = v.size();
        for (size_t i = 0; i + 1 < n; ++i)
            for (size_t j = 0; j + 1 < n - i; ++j)
                if (v[j].sArr > v[j + 1].sArr) { NtStopRec t = v[j]; v[j] = v[j + 1]; v[j + 1] = t; }
    }

    // 2) 逐列车逐站上下车：已由主机在运行中逐刻归因（见 NtAttributeOnce），此处不再扫乘客

    // 3) 编组/定员：取末刻存活列车的真实值，没有存活列车时用内核默认
    for (std::map<int, Train>::const_iterator it = sim.Trains.begin(); it != sim.Trains.end(); ++it) {
        if (it->second.Capacity > O.capacity) O.capacity = it->second.Capacity;
        if (it->second.CarCount > O.cars) O.cars = it->second.CarCount;
    }

    // 4) 逐车次扫一遍：断面载客、峰值、完乘、到发次数、单程跨度
    O.serviceCount = (int)O.bySvc.size();
    for (std::map<int, std::vector<NtStopRec> >::const_iterator it = O.bySvc.begin();
         it != O.bySvc.end(); ++it) {
        const std::vector<NtStopRec>& v = it->second;
        int onboard = 0;
        for (size_t i = 0; i < v.size(); ++i) {
            const std::pair<int, int> k = std::make_pair(it->first, v[i].station);
            std::map<std::pair<int, int>, int>::const_iterator bi = O.boarded.find(k);
            std::map<std::pair<int, int>, int>::const_iterator ai = O.alighted.find(k);
            onboard += ((bi == O.boarded.end()) ? 0 : bi->second)
                     - ((ai == O.alighted.end()) ? 0 : ai->second);
            if (onboard < 0) onboard = 0;
            if (onboard > O.peakOnboard) O.peakOnboard = onboard;
            if (v[i].aArr >= 0) O.trainArrive++;
            if (v[i].aDep >= 0) O.trainDepart++;
        }
        if (!v.empty() && v.back().aDep >= 0) O.trainDestroy++;
        if (v.size() >= 2) {
            const int span = v.back().sArr - v.front().sDep;
            if (span > O.oneWayTime) O.oneWayTime = span;
        }
        // 方向：由停站顺序推出（前端 analysis / timetable 都要求每条记录带 direction）
        O.dirOf[it->first] = (v.size() >= 2 && v[1].station < v[0].station) ? -1 : 1;
    }
    return O;
}

// 写 trains / timetable / trainRecords（末键不带换行，由调用方补 "}\n"）
inline void NtWriteOps(std::ostream& ds, Simulation& sim, const NtOpsData& O)
{
    // ---------------- 1) trains：末刻存活列车 ----------------
    ds << "\"trains\":[";
    {
        bool first = true;
        for (std::map<int, Train>::const_iterator it = sim.Trains.begin(); it != sim.Trains.end(); ++it) {
            const Train& t = it->second;
            int onboard = 0;
            for (std::map<int, Passenger>::const_iterator pi = sim.Passengers.begin();
                 pi != sim.Passengers.end(); ++pi) {
                const Passenger& p = pi->second;
                if (p.TrainID != t.TrainID) continue;
                if (p.Status == PS_BOARDING || p.Status == PS_IN_TRANSIT || p.Status == PS_ALIGHTING)
                    onboard++;
            }
            if (!first) ds << ",";
            first = false;
            ds << "{\"id\":" << t.TrainID
               << ",\"service\":" << t.ServiceID
               << ",\"trainset\":" << J(t.TrainSet)
               << ",\"direction\":" << t.Direction
               << ",\"status\":" << (int)t.Status
               << ",\"currentStation\":" << t.CurrentStationID
               << ",\"nextStation\":" << t.NextStationID
               << ",\"prevStation\":" << t.PrevStationID
               << ",\"arriveTime\":" << t.ArriveTime
               << ",\"departTime\":" << t.DepartTime
               << ",\"terminus\":" << t.TerminusStationID
               << ",\"cars\":" << t.CarCount
               << ",\"capacity\":" << t.Capacity
               << ",\"track\":" << t.CurrentTrackID
               << ",\"onboard\":" << onboard << "}";
        }
    }
    ds << "],\n";

    // ---------------- 2) timetable：计划 / 实际 到发 ----------------
    ds << "\"timetable\":{\"serviceCount\":" << O.serviceCount
       << ",\"plannedTrains\":" << O.serviceCount << ",\"plan\":[";
    {
        bool first = true;
        for (std::map<int, std::vector<NtStopRec> >::const_iterator it = O.bySvc.begin();
             it != O.bySvc.end(); ++it) {
            if (!first) ds << ",";
            first = false;
            ds << "{\"trainID\":" << it->first << ",\"service\":" << it->first
               << ",\"direction\":" << (O.dirOf.count(it->first) ? O.dirOf.find(it->first)->second : 1)
               << ",\"stops\":[";
            for (size_t i = 0; i < it->second.size(); ++i) {
                if (i) ds << ",";
                ds << "{\"station\":" << it->second[i].station
                   << ",\"arrive\":" << it->second[i].sArr
                   << ",\"depart\":" << it->second[i].sDep << "}";
            }
            ds << "]}";
        }
    }
    ds << "],\"actual\":[";
    {
        bool first = true;
        for (std::map<int, std::vector<NtStopRec> >::const_iterator it = O.bySvc.begin();
             it != O.bySvc.end(); ++it) {
            if (!first) ds << ",";
            first = false;
            ds << "{\"trainID\":" << it->first << ",\"service\":" << it->first
               << ",\"direction\":" << (O.dirOf.count(it->first) ? O.dirOf.find(it->first)->second : 1)
               << ",\"stops\":[";
            for (size_t i = 0; i < it->second.size(); ++i) {
                if (i) ds << ",";
                ds << "{\"station\":" << it->second[i].station
                   << ",\"arrive\":" << it->second[i].aArr
                   << ",\"depart\":" << it->second[i].aDep << "}";
            }
            ds << "]}";
        }
    }
    ds << "]},\n";

    // ---------------- 3) trainRecords：逐列车逐站上下车 / 断面载客 ----------------
    ds << "\"trainRecords\":{\"capacity\":" << O.capacity
       << ",\"cars\":" << O.cars
       << ",\"oneWayTime\":" << O.oneWayTime
       << ",\"list\":[";
    {
        bool first = true;
        for (std::map<int, std::vector<NtStopRec> >::const_iterator it = O.bySvc.begin();
             it != O.bySvc.end(); ++it) {
            const int svc = it->first;
            const std::vector<NtStopRec>& v = it->second;
            int onboard = 0;
            if (!first) ds << ",";
            first = false;
            ds << "{\"trainID\":" << svc << ",\"service\":" << svc
               << ",\"direction\":" << (O.dirOf.count(svc) ? O.dirOf.find(svc)->second : 1)
               << ",\"capacity\":" << O.capacity << ",\"cars\":" << O.cars << ",\"stops\":[";
            for (size_t i = 0; i < v.size(); ++i) {
                const std::pair<int, int> k = std::make_pair(svc, v[i].station);
                std::map<std::pair<int, int>, int>::const_iterator bi = O.boarded.find(k);
                std::map<std::pair<int, int>, int>::const_iterator ai = O.alighted.find(k);
                const int b = (bi == O.boarded.end()) ? 0 : bi->second;
                const int a = (ai == O.alighted.end()) ? 0 : ai->second;
                onboard += b - a;
                if (onboard < 0) onboard = 0;
                if (i) ds << ",";
                ds << "{\"station\":" << v[i].station
                   << ",\"arrive\":" << v[i].aArr
                   << ",\"depart\":" << v[i].aDep
                   << ",\"boarded\":" << b
                   << ",\"alighted\":" << a
                   << ",\"onboard\":" << onboard
                   << ",\"loadFactor\":" << F(O.capacity > 0 ? (double)onboard / O.capacity : 0.0, 4)
                   << "}";
            }
            ds << "]}";
        }
    }
    ds << "],\"peakOnboard\":" << O.peakOnboard
       << ",\"stopsPerTrip\":" << (O.bySvc.empty() ? 0 : (int)O.bySvc.begin()->second.size())
       << ",\"trainArrive\":" << O.trainArrive
       << ",\"trainDepart\":" << O.trainDepart
       << ",\"trainDestroy\":" << O.trainDestroy
       << "}";
}

// 写 config.line / config.train（旧版由 yyf 提供，单后端必须自给）
inline void NtWriteLineTrainConfig(std::ostream& ds, Simulation& sim, int stationCount)
{
    ds << "  \"line\":{\n"
       << "    \"stationCount\":" << stationCount << ",\n"
       << "    \"source\":" << J(sim.TrainData.Loaded ? "csv" : "builtin-default") << ",\n"
       << "    \"stations\":[";
    for (int s = 1; s <= stationCount; ++s) {
        if (s > 1) ds << ",";
        std::map<int, TrainPlatformInfo>::const_iterator it = sim.TrainData.PlatformByID.find(s);
        if (it == sim.TrainData.PlatformByID.end()) { ds << "{\"id\":" << s << "}"; continue; }
        const TrainPlatformInfo& p = it->second;
        ds << "{\"id\":" << p.PlatformID
           << ",\"seq\":" << p.StationSeq
           << ",\"name\":" << J(p.Name)
           << ",\"capacity\":" << p.Capacity
           << ",\"sectionId\":" << J(p.SectionID)
           << ",\"distanceM\":" << p.DistanceM
           << ",\"runTimeS\":" << p.RunTimeS
           << ",\"track\":" << p.TrackID
           << ",\"turnbackTrack\":" << p.TurnbackTrack
           << ",\"terminal\":" << (p.IsTerminal ? 1 : 0)
           << ",\"stop\":" << (p.IsStop ? 1 : 0) << "}";
    }
    ds << "]\n  },\n";

    // 实际铺开的车次数以运行记录为准（内置默认模型下 TrainData.Services 为空，
    // 但内核照样铺了 110 列，这里必须报真实值，否则界面会显示 0 趟车）
    int svcCount = 0;
    {
        std::map<int, char> seen;
        for (std::map<std::pair<int, int>, TrainRunRecord>::const_iterator it = sim.TrainRunRecords.begin();
             it != sim.TrainRunRecords.end(); ++it)
            seen[it->second.ServiceID] = 1;
        svcCount = (int)seen.size();
    }

    ds << "  \"train\":{\n"
       << "    \"source\":" << J(sim.TrainData.Loaded ? "timetable-csv" : "builtin-default") << ",\n"
       << "    \"mode\":" << J(sim.TrainData.Loaded ? "timetable" : "rule") << ",\n"
       << "    \"serviceCount\":" << svcCount << ",\n"
       << "    \"importedServices\":" << (int)sim.TrainData.Services.size() << ",\n"
       << "    \"trainSetCount\":" << (int)sim.TrainSets.size() << ",\n"
       << "    \"carCount\":" << TRAIN_DEFAULT_CAR_COUNT << ",\n"
       << "    \"capacity\":" << TRAIN_DEFAULT_CAPACITY << ",\n"
       << "    \"headwayS\":" << TRAIN_DEFAULT_HEADWAY << ",\n"
       << "    \"dwellS\":" << TRAIN_DEFAULT_STOP_TIME << ",\n"
       << "    \"runTimeS\":" << TRAIN_DEFAULT_SECTION_TIME
       << "\n  }\n";
}

#endif // NT_OPS_EXPORT_H
