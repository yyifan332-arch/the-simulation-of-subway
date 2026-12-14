#ifndef TRAINMODEL_H
#define TRAINMODEL_H

#include "../Common/Common.h"



#include "../Common/Passenger.h"
#include "../Simulation.h"
#include "../Implementation/StateTransitionEvents.h"
#include "../Implementation/BoardingAlightingEvents.h"
#include "../Implementation/LeaveStationEvents.h"

#include <map>
#include <vector>
#include <string>
#include <algorithm>

// 声明全局仿真指针（需在 main.cpp 中定义）
extern Simulation* g_Simulation;

// ==================== 线路与时刻表常量（缺省回退值） ====================
// 无导入文件时沿用原模型：20 站、200s 发车间隔、30s 停站、100s 区间。
// 导入线路/时刻表后，站数、区间时分、停站时间、车次全部来自文件。
const int LINE_STATION_COUNT = TRAIN_DEFAULT_STATION_COUNT;
const int TRAIN_SERVICE_INTERVAL = TRAIN_DEFAULT_HEADWAY;
const int TRAIN_STOP_TIME = TRAIN_DEFAULT_STOP_TIME;
const int TRAIN_SECTION_TIME = TRAIN_DEFAULT_SECTION_TIME;

// 方向首站：上行=站1，下行=站N
inline int GetLineStationCount(const Simulation& sim)
{
    return sim.TrainData.Loaded ? sim.TrainData.StationCount : LINE_STATION_COUNT;
}

inline int GetFirstStation(const Simulation& sim, int direction)
{
    return (direction > 0) ? 1 : GetLineStationCount(sim);
}

// 下一站（超出终点返回 -1；仅用于内置默认时刻表）
inline int GetNextStationID(const Simulation& sim, int direction, int stationID)
{
    int next = stationID + direction;
    int count = GetLineStationCount(sim);
    if (next < 1 || next > count) return -1;
    return next;
}

// 内置默认时刻表的到站时刻（导入时刻表后不再使用）
inline int GetTrainArrivalTime(int direction, int serviceIndex, int stationIndex)
{
    (void)direction;
    return TRAIN_SERVICE_INTERVAL * serviceIndex + (TRAIN_SECTION_TIME + TRAIN_STOP_TIME) * stationIndex;
}

// 按车次号查找时刻表车次（用于车底连续运用时更新列车属性）
inline const TrainServiceInfo* FindTrainService(const Simulation& sim, int serviceID)
{
    for (size_t i = 0; i < sim.TrainData.Services.size(); ++i)
        if (sim.TrainData.Services[i].ServiceID == serviceID)
            return &sim.TrainData.Services[i];
    return 0;
}

// 按线路文件取区间计划运行时分（上行取到达站行，下行取出发站行）
inline int GetSectionRunTime(const Simulation& sim, int fromStation, int toStation)
{
    if (fromStation < 0 || toStation < 0 || fromStation == toStation) return -1;
    std::map<int, TrainPlatformInfo>::const_iterator fIt = sim.TrainData.PlatformByID.find(fromStation);
    std::map<int, TrainPlatformInfo>::const_iterator tIt = sim.TrainData.PlatformByID.find(toStation);
    if (fIt == sim.TrainData.PlatformByID.end() || tIt == sim.TrainData.PlatformByID.end()) return -1;
    if (toStation == fromStation + 1) return tIt->second.RunTimeS;   // 上行：from -> from+1
    if (toStation == fromStation - 1) return fIt->second.RunTimeS;   // 下行：from -> from-1
    return -1;
}

// 按编组/定员重设该列车各车厢容量；未使用的车厢置 0
inline void ResetTrainCarConditions(Simulation& sim, const Train& train)
{
    int cars = std::max(1, std::min(COND_TRAIN_CAR_COUNT, train.CarCount));
    int perCar = train.Capacity / cars;
    int remainder = train.Capacity % cars;
    for (int car = 0; car < COND_TRAIN_CAR_COUNT; ++car)
    {
        int cap = 0;
        if (car < cars) cap = perCar + (car < remainder ? 1 : 0);
        sim.ConditionValues[GetCarCapacityCond(train.TrainID, car)] = cap;
        sim.ConditionValues[GetDoorClearCond(train.TrainID, car)] = COND_DOOR_CLEAR_SUM;
    }
}

// ==================== 事件50：列车到站 ====================
// 职责：更新列车为站内停留；该站下车（从本列车下车站记录提取 → 下车队列 → 触发事件26）；
//       该站上车（触发事件19/运动层）；终点站强制全部剩余乘客下车（兜底）。
class TrainArrive : public EventNode {
public:
    TrainArrive() : EventNode(), TrainID(-1), ServiceID(0), StationID(-1), NextStationID(-1)
                  , NextArriveTime(-1), PlannedDepartTime(-1), IsTerminal(false) {}
    TrainArrive(int eventID, int trainID, int serviceID, int stationID,
                int nextStationID, int nextArriveTime, int plannedDepartTime, bool isTerminal)
        : EventNode(eventID, ENTITY_TRAIN, EVENT_ATOMIC, PRIORITY_HIGH)
        , TrainID(trainID), ServiceID(serviceID), StationID(stationID), NextStationID(nextStationID)
        , NextArriveTime(nextArriveTime), PlannedDepartTime(plannedDepartTime), IsTerminal(isTerminal)
    {
        SetEventID(50);
    }

    int TrainID;                // 列车ID（车底实体）
    int ServiceID;              // 本段任务的车次号
    int StationID;              // 到站站台ID
    int NextStationID;          // 下一办客站（终到=-1）
    int NextArriveTime;         // 下一站计划到达时刻（终到=-1）
    int PlannedDepartTime;      // 时刻表计划离站时刻
    bool IsTerminal;            // 是否终到站

    void Execute() override
    {
        if (g_Simulation == nullptr) { SetStatus(EVENT_CANCELLED); return; }
        Simulation& sim = *g_Simulation;
        int currentTime = sim.CurrentTime;

        std::map<int, Train>::iterator tIt = sim.Trains.find(TrainID);
        if (tIt == sim.Trains.end()) { SetStatus(EVENT_CANCELLED); return; }
        Train& train = tIt->second;

        // 车底连续运用：同一列车实体切换到下一车次时，更新车次属性并重置车厢容量
        if (train.ServiceID != ServiceID)
        {
            train.ServiceID = ServiceID;
            const TrainServiceInfo* svc = FindTrainService(sim, ServiceID);
            if (svc != 0)
            {
                train.Direction = svc->Direction;
                train.TerminusStationID = svc->TerminusStationID;
                train.CarCount = std::max(1, std::min(COND_TRAIN_CAR_COUNT, svc->CarCount));
                train.Capacity = svc->Capacity;
                train.TrainType = svc->TrainType;
                train.MaxSpeedKmh = svc->MaxSpeedKmh;
                train.Accel = svc->Accel;
                train.Decel = svc->Decel;
                train.ServedStations.clear();
                for (size_t k = 0; k < svc->Stops.size(); ++k)
                    if (!svc->Stops[k].Pass) train.ServedStations.insert(svc->Stops[k].StationID);
            }
            ResetTrainCarConditions(sim, train);
            sim.TrainAlightingRecords.erase(TrainID);   // 上一车次记录已清客，保险清空
        }

        // Step 5：股道/站台、车型、始发/出段日志
        {
            std::map<int, TrainPlatformInfo>::iterator pit = sim.TrainData.PlatformByID.find(StationID);
            if (pit != sim.TrainData.PlatformByID.end())
            {
                train.CurrentTrackID = pit->second.TrackID;
                DebugLog("股道", "车次=" + std::to_string(train.ServiceID) +
                         " 站台=" + std::to_string(StationID) +
                         " 股道=" + std::to_string(train.CurrentTrackID), currentTime);
            }
            DebugLog("车型", "车次=" + std::to_string(train.ServiceID) +
                     " 车底=" + train.TrainSet +
                     " 车型=" + train.TrainType +
                     " 编组=" + std::to_string(train.CarCount) +
                     " 定员=" + std::to_string(train.Capacity) +
                     " 最高速度=" + std::to_string(train.MaxSpeedKmh) + "km/h", currentTime);

            const TrainServiceInfo* curSvc = FindTrainService(sim, ServiceID);
            if (curSvc != 0 && !curSvc->Stops.empty() &&
                curSvc->Stops.front().StationID == StationID)
            {
                DebugLog("始发", "车次=" + std::to_string(train.ServiceID) +
                         " 车底=" + train.TrainSet +
                         " 始发站=" + std::to_string(StationID) +
                         " 提前上客（计划发车=" + std::to_string(PlannedDepartTime) + "s）", currentTime);
                std::map<std::string, TrainSet>::iterator setIt = sim.TrainSets.find(train.TrainSet);
                if (setIt != sim.TrainSets.end() && setIt->second.FirstServiceID == train.ServiceID)
                    DebugLog("出入段", "车底=" + train.TrainSet + " 车次=" + std::to_string(train.ServiceID) +
                             " 出段上线（状态标记）", currentTime);
            }
        }

        // Step 3：离开上一区间、对照计划区间时分
        {
            const int fromStation = train.PrevStationID;
            if (fromStation != -1 && fromStation != StationID)
            {
                std::tuple<int, int, int> key(train.Direction, fromStation, StationID);
                std::map<std::tuple<int, int, int>, std::set<int> >::iterator occIt =
                    sim.SectionOccupants.find(key);
                if (occIt != sim.SectionOccupants.end())
                {
                    occIt->second.erase(TrainID);
                    if (occIt->second.empty()) sim.SectionOccupants.erase(occIt);
                }

                const int expected = GetSectionRunTime(sim, fromStation, StationID);
                if (expected > 0 && train.DepartTime >= 0)
                {
                    const int actual = currentTime - train.DepartTime;
                    DebugLog("区间", "车次=" + std::to_string(train.ServiceID) +
                             " 区间=" + std::to_string(fromStation) + "->" + std::to_string(StationID) +
                             " 计划=" + std::to_string(expected) + "s 实际=" + std::to_string(actual) +
                             "s 偏差=" + std::to_string(actual - expected) + "s", currentTime);
                }
            }
        }

        {
            std::map<std::string, TrainSet>::iterator setIt = sim.TrainSets.find(train.TrainSet);
            if (setIt != sim.TrainSets.end())
            {
                setIt->second.CurrentTrainID = TrainID;
                setIt->second.CurrentStationID = StationID;
                setIt->second.Status = TSET_IN_SERVICE;
            }
        }

        // 更新列车状态：站内停留（上下车窗口 = [到站, 时刻表离站)）
        train.Status = TRAIN_AT_STATION;
        train.CurrentStationID = StationID;
        train.ArriveTime = currentTime;
        train.DepartTime = (PlannedDepartTime > currentTime)
                         ? PlannedDepartTime
                         : (currentTime + TRAIN_DEFAULT_STOP_TIME);
        train.NextStationID = NextStationID;
        train.NextArriveTime = NextArriveTime;
        train.SectionFromStationID = -1;
        train.SectionToStationID = -1;
        train.SectionProgress = 0.0;
        train.SectionDistanceM = 0;
        train.SectionStartTime = -1;
        train.SectionEndTime = -1;

        // Step 4：运行图记录（计划/实际到发）
        {
            TrainRunRecord& rec = sim.TrainRunRecords[std::make_pair(ServiceID, StationID)];
            rec.ServiceID = ServiceID;
            rec.TrainSet = train.TrainSet;
            rec.StationID = StationID;
            rec.ScheduledArrive = Timestamp;
            rec.ActualArrive = currentTime;
            rec.ScheduledDepart = PlannedDepartTime;
            sim.Stats.TrainArrivals++;
        }

        DebugLog("列车运行", "列车ID=" + std::to_string(TrainID) +
                 " 车次=" + std::to_string(train.ServiceID) +
                 " 到站" + std::to_string(StationID) +
                 " (方向=" + std::to_string(train.Direction) + ")", currentTime);
        DebugLog("列车停站", "车次=" + std::to_string(train.ServiceID) +
                 " 车底=" + train.TrainSet +
                 " 站台=" + std::to_string(StationID) +
                 " 计划停站=" + std::to_string(train.DepartTime - currentTime) +
                 "s（固定，不随客流调整）", currentTime);
        DebugLog("车底", "车底=" + train.TrainSet +
                 " 车次=" + std::to_string(train.ServiceID) +
                 " 状态=站内停站 站台=" + std::to_string(StationID), currentTime);

        int nextStation = NextStationID;

        // 1) 该站下车：本列车该站下车站记录 → 加入该站下车队列 → 触发事件26
        std::map<int, std::map<int, std::vector<int> > >::iterator recIt =
            sim.TrainAlightingRecords.find(TrainID);
        if (recIt != sim.TrainAlightingRecords.end())
        {
            std::map<int, std::vector<int> >& recs = recIt->second;
            std::map<int, std::vector<int> >::iterator stIt = recs.find(StationID);
            if (stIt != recs.end() && !stIt->second.empty())
            {
                std::vector<int>& ids = stIt->second;
                for (size_t i = 0; i < ids.size(); ++i)
                    sim.StationAlightingQueues[StationID].push_back(QueueEntry(ids[i]));
                recs.erase(stIt);
                TriggerAlightingForStation(currentTime, sim, StationID, TrainID);
            }

            // 终点站：车上所有剩余乘客（含多次坐过站者）强制在本站下车（兜底）
            if (nextStation == -1 && !recs.empty())
            {
                for (std::map<int, std::vector<int> >::iterator it = recs.begin(); it != recs.end(); ++it)
                {
                    for (size_t i = 0; i < it->second.size(); ++i)
                        sim.StationAlightingQueues[StationID].push_back(QueueEntry(it->second[i]));
                }
                recs.clear();
                TriggerAlightingForStation(currentTime, sim, StationID, TrainID);
            }
        }

        // 非 SF 站台：即使本站没有下车乘客，也必须触发事件26；
        // 其空队列分支负责把门洞切为可上车并触发事件19（否则无人下车时永远不上客）。
        if (nextStation != -1 && !sim.UsesStationMovement(StationID))
            TriggerAlightingForStation(currentTime, sim, StationID, TrainID);

        // 门洞三态切换：本站**有**下车乘客 → "处理下车"（门洞 = 相对障碍，
        //   把上车客流推离门洞给下客让位）；**无**下车乘客 → 直接进入"处理上车"
        //   （门洞 = 普通空间）。列车离站时由 TrainDepart 切回"无列车停靠"（绝对障碍）。
        const int doorSide = (train.Direction > 0) ? 0 : 1;
        // 【按门计算】到站先把本侧 8 个门的"本次停站有下客"清 0；随后事件26 给下车乘客分配车门成功时，
        // 再把**具体那个门**置 1。站台运动层据此决定"可进后再等 2s"的冻结期是否对该门生效
        // （无下客的门不必白等 2s），并在冻结期内保持该门候车乘客 0.15 倍速。
        {
            PedestrianPool& poolArrive = sim.StationPedestrianPools[StationID];
            for (int dk = 0; dk < PLATFORM_DOOR_COUNT; ++dk)
                poolArrive.StopHadAlighting[doorSide][dk] = 0;
        }
        if (sim.StationAlightingQueues[StationID].empty())
        {
            EnsureStationMap(sim.StationMaps, StationID).SetDoorCorridorState(doorSide, DOOR_CORRIDOR_BOARDING);
            DebugLog("列车运行", "站台" + std::to_string(StationID) + " 无下车乘客，门洞切为普通空间（可上车，方向=" +
                     std::to_string(train.Direction) + "）", currentTime);
        }
        else
        {
            EnsureStationMap(sim.StationMaps, StationID).SetDoorCorridorState(doorSide, DOOR_CORRIDOR_ALIGHTING);
            DebugLog("列车运行", "站台" + std::to_string(StationID) + " 有下车乘客，门洞切为相对障碍（为下客让位，方向=" +
                     std::to_string(train.Direction) + "）", currentTime);
        }

        // 2) 该站上车：SF 站台由运动层驱动；非 SF 站台由下车处理触发
        if (nextStation != -1 && sim.UsesStationMovement(StationID))
            TriggerBoardingForStation(currentTime, sim, StationID, TrainID);

        SetStatus(EVENT_COMPLETED);
    }
};

// ==================== 事件51：列车离站 ====================
// 职责：更新列车为区间行驶；坐过站处理；终点站销毁列车并释放容量/车门条件。
class TrainDepart : public EventNode {
public:
    TrainDepart() : EventNode(), TrainID(-1), StationID(-1), HasNextService(false) {}
    TrainDepart(int eventID, int trainID, int stationID, bool hasNextService)
        : EventNode(eventID, ENTITY_TRAIN, EVENT_ATOMIC, PRIORITY_HIGH)
        , TrainID(trainID), StationID(stationID), HasNextService(hasNextService)
    {
        SetEventID(51);
    }

    int TrainID;                // 列车ID（车底实体）
    int StationID;              // 离站站台ID
    bool HasNextService;        // 终到后是否还有下一车次（车底连续运用）

    void Execute() override
    {
        if (g_Simulation == nullptr) { SetStatus(EVENT_CANCELLED); return; }
        Simulation& sim = *g_Simulation;
        int currentTime = sim.CurrentTime;

        std::map<int, Train>::iterator tIt = sim.Trains.find(TrainID);
        if (tIt == sim.Trains.end()) { SetStatus(EVENT_CANCELLED); return; }
        Train& train = tIt->second;

        // Step 6：人工 HOLD 命令——延长停站并重排离站事件（只执行人工命令）
        {
            std::map<std::pair<int, int>, int>::iterator hit =
                sim.ManualHolds.find(std::make_pair(train.ServiceID, StationID));
            if (hit != sim.ManualHolds.end() && hit->second > 0)
            {
                const int delay = hit->second;
                hit->second = 0;
                const int newDepart = currentTime + delay;
                train.DepartTime = newDepart;
                sim.Stats.ManualAdjustments++;
                DebugLog("人工调整", "HOLD: 车次=" + std::to_string(train.ServiceID) +
                         " 车底=" + train.TrainSet + " 站台=" + std::to_string(StationID) +
                         " 延长=" + std::to_string(delay) + "s 新发车=" +
                         std::to_string(newDepart), currentTime);

                TrainDepart* next = new TrainDepart(sim.NextEventUID++, TrainID, StationID, HasNextService);
                next->EventCategory = CATEGORY_NORMAL;
                next->Status = EVENT_PENDING;
                next->Constraint.EarliestTime = newDepart;
                next->Constraint.LatestTime = newDepart;
                next->Constraint.TimeArrangementReq = newDepart;
                next->Timestamp = newDepart;
                next->Priority = PRIORITY_HIGH;
                sim.EnqueueEvent(next);
                SetStatus(EVENT_COMPLETED);
                return;
            }
        }

        // 挤不上车统计：本班车开出时，本站台同方向、仍在上车流程（状态2/3）的人数
        {
            int leftBehind = 0;
            std::map<int, PedestrianPool>::iterator pit = sim.StationPedestrianPools.find(StationID);
            if (pit != sim.StationPedestrianPools.end())
            {
                for (int i = 0; i < pit->second.Count; ++i)
                {
                    if (pit->second.TargetType[i] != 0) continue;
                    const Passenger* pp = pit->second.P[i];
                    if (pp == 0) continue;
                    if (pp->Status != PS_WAITING && pp->Status != PS_WAITING_BOARDING) continue;
                    const int pdir = (pp->DestinationStationID > pp->CurrentStationID) ? 1 : -1;
                    if (pdir == train.Direction) ++leftBehind;
                }
            }
            if (leftBehind > 0)
            {
                sim.LeftBehindTotal += leftBehind;
                sim.LeftBehindByStation[StationID] += leftBehind;
                DebugLog("列车运行", "列车ID=" + std::to_string(TrainID) + " 于站台" + std::to_string(StationID) +
                         " 开出时仍有 " + std::to_string(leftBehind) + " 人没上车（同方向、仍在候车/排队）", currentTime);
            }
        }

        const int plannedDepart = train.DepartTime;
        if (plannedDepart >= 0 && currentTime > plannedDepart + TRAIN_DWELL_ALERT_THRESHOLD)
        {
            sim.Stats.DwellAlerts++;
            DebugLog("告警", "停站超时告警: 车次=" + std::to_string(train.ServiceID) +
                     " 车底=" + train.TrainSet + " 站台=" + std::to_string(StationID) +
                     " 计划离站=" + std::to_string(plannedDepart) +
                     " 实际离站=" + std::to_string(currentTime) + "（人工处置）", currentTime);
        }
        train.Status = TRAIN_RUNNING;
        train.DepartTime = currentTime;

        // Step 4：运行图实际离站 + 正点统计
        {
            std::map<std::pair<int, int>, TrainRunRecord>::iterator recIt =
                sim.TrainRunRecords.find(std::make_pair(train.ServiceID, StationID));
            if (recIt != sim.TrainRunRecords.end())
                recIt->second.ActualDepart = currentTime;
            sim.Stats.TrainDepartures++;
            if (plannedDepart >= 0 && std::abs(currentTime - plannedDepart) <= 30)
                sim.Stats.OnTimeDepartures++;
        }

        // 列车离站：本方向门洞切回绝对障碍
        {
            const int doorSide = (train.Direction > 0) ? 0 : 1;
            EnsureStationMap(sim.StationMaps, StationID).SetDoorCorridorState(doorSide, DOOR_CORRIDOR_BLOCKED);
            PedestrianPool& poolDep = sim.StationPedestrianPools[StationID];
            for (int s = 0; s < 2; ++s)
                for (int dk = 0; dk < PLATFORM_DOOR_COUNT; ++dk)
                    poolDep.StopHadAlighting[s][dk] = 0;
            DebugLog("列车运行", "站台" + std::to_string(StationID) + " 列车离站，门洞切为绝对障碍（关闭，方向=" +
                     std::to_string(train.Direction) + "）", currentTime);
        }

        // 终到且无下一车次时，只保留下面的"终点站离站销毁"日志，避免同刻重复记一次普通离站。
        if (!(train.NextStationID == -1 && !HasNextService))
        {
            DebugLog("列车运行", "列车ID=" + std::to_string(TrainID) +
                     " 车次=" + std::to_string(train.ServiceID) +
                     " 离站" + std::to_string(StationID), currentTime);
        }
        DebugLog("列车停站", "车次=" + std::to_string(train.ServiceID) +
                 " 车底=" + train.TrainSet +
                 " 站台=" + std::to_string(StationID) +
                 " 实际停站=" + std::to_string(currentTime - train.ArriveTime) +
                 "s", currentTime);
        DebugLog("车底", "车底=" + train.TrainSet +
                 " 车次=" + std::to_string(train.ServiceID) +
                 " 状态=离站 站台=" + std::to_string(StationID) +
                 (train.NextStationID == -1 ? "（终到）" : ""), currentTime);

        // 注：这里**不再有**"离站时撤销未完成上车预约"的兜底——
        //   上车窗口已收缩 1s（事件19 要求 currentTime + DEFAULT_BOARD_TIME < DepartTime，
        //   即"上车结束必须严格早于离站"），上车结束事件不会与离站事件同刻，
        //   因此离站时不应存在仍处于"上车中(PS_BOARDING)"的乘客。

        int nextStation = train.NextStationID;

        // Step 3：进入下一区间；同方向区间已有列车时只告警，不自动调整
        if (nextStation != -1)
        {
            std::tuple<int, int, int> key(train.Direction, StationID, nextStation);
            std::set<int>& occupants = sim.SectionOccupants[key];
            if (!occupants.empty())
            {
                sim.Stats.SectionAlerts++;
                const int other = *occupants.begin();
                DebugLog("告警", "区间占用告警: 车次=" + std::to_string(train.ServiceID) +
                         " 车底=" + train.TrainSet +
                         " 区间=" + std::to_string(StationID) + "->" + std::to_string(nextStation) +
                         " 已被列车ID=" + std::to_string(other) + " 占用（人工调整，不自动疏解）", currentTime);
            }
            occupants.insert(TrainID);
            DebugLog("区间", "车次=" + std::to_string(train.ServiceID) +
                     " 进入区间=" + std::to_string(StationID) + "->" + std::to_string(nextStation), currentTime);
        }

        // 坐过站：离站时仍在本站下车队列、状态仍为列车中的乘客随车到下一站再试
        std::map<int, std::vector<QueueEntry> >::iterator aqIt = sim.StationAlightingQueues.find(StationID);
        if (aqIt != sim.StationAlightingQueues.end() && !aqIt->second.empty())
        {
            std::vector<QueueEntry>& queue = aqIt->second;
            std::vector<QueueEntry> kept;
            for (size_t i = 0; i < queue.size(); ++i)
            {
                std::map<int, Passenger>::iterator pIt = sim.Passengers.find(queue[i].ID);
                if (pIt == sim.Passengers.end())
                {
                    DebugLog("错误", "坐过站扫描失败: 乘客ID=" + std::to_string(queue[i].ID) +
                             " 在乘客表中不存在，丢弃该下车队列条目", currentTime);
                    continue;
                }
                Passenger& p = pIt->second;
                if (p.Status == PS_IN_TRANSIT && p.TrainID == TrainID)
                {
                    if (nextStation != -1)
                    {
                        sim.TrainAlightingRecords[TrainID][nextStation].push_back(p.PassengerID);
                        DebugLog("列车运行", "乘客ID=" + std::to_string(p.PassengerID) +
                                 " 坐过站（站" + std::to_string(StationID) +
                                 "），随车到站" + std::to_string(nextStation), currentTime);
                    }
                }
                else
                {
                    kept.push_back(queue[i]);
                }
            }
            queue = kept;
        }

        if (nextStation != -1)
        {
            // 非终点：继续运行（下一站到站事件已由时刻表预置）
            train.CurrentStationID = -1;
            train.PrevStationID = StationID;
            train.SectionFromStationID = StationID;
            train.SectionToStationID = nextStation;
            train.SectionStartTime = currentTime;
            train.SectionEndTime = train.NextArriveTime;
            train.SectionProgress = 0.0;
        }
        else
        {
            // 终点站：离站销毁
            // 兜底：仍在终点站下车队列、状态仍为列车中的乘客 → 强制下车进入离站流程
            std::map<int, std::vector<QueueEntry> >::iterator tqIt = sim.StationAlightingQueues.find(StationID);
            if (tqIt != sim.StationAlightingQueues.end() && !tqIt->second.empty())
            {
                std::vector<QueueEntry>& queue = tqIt->second;
                std::vector<QueueEntry> kept;
                bool triggered = false;
                for (size_t i = 0; i < queue.size(); ++i)
                {
                    std::map<int, Passenger>::iterator pIt = sim.Passengers.find(queue[i].ID);
                    if (pIt == sim.Passengers.end())
                    {
                        DebugLog("错误", "终点站强制下车失败: 乘客ID=" + std::to_string(queue[i].ID) +
                                 " 在乘客表中不存在，丢弃该下车队列条目", currentTime);
                        continue;
                    }
                    Passenger& p = pIt->second;
                    if (p.Status == PS_IN_TRANSIT && p.TrainID == TrainID)
                    {
                        if (IsDebugLogCategoryEnabled("状态转移"))
                            DebugLog("状态转移", "终点站强制清客 乘客ID=" + std::to_string(p.PassengerID) +
                                     " 列车中(5) -> 离站队列中(7) 站台=" + std::to_string(StationID), currentTime);
                        p.SetStatus(PS_WAITING_LEAVING);
                        p.RecordAlightEnd(currentTime);
                        p.TrainID = -1;
                        sim.ConditionValues[GetPlatformCapacityCond(StationID)] -= 1;
                        sim.StationLeavingQueues[StationID].push_back(QueueEntry(p.PassengerID));
                        DebugLog("列车运行", "乘客ID=" + std::to_string(p.PassengerID) +
                                 " 终点站强制下车", currentTime);
                        triggered = true;
                    }
                    else
                    {
                        kept.push_back(queue[i]);
                    }
                }
                queue = kept;
                (void)triggered;
            }

            // 注：终点站不再需要"强制下车扫尾"——非 SF 站台下车车门容量已在事件45 释放。
            // Step 2 起：HasNextService=true 时保留列车实体等待下一车次（折返）；false 时才销毁并释放容量。
            if (HasNextService)
            {
                // 车底连续运用：本车次终到清客后保留列车实体，等待下一车次
                ResetTrainCarConditions(sim, train);
                sim.TrainAlightingRecords.erase(TrainID);
                train.Status = TRAIN_AT_STATION;
                train.CurrentStationID = StationID;
                train.PrevStationID = StationID;
                train.NextStationID = -1;
                train.DepartTime = currentTime;

                std::map<std::string, TrainSet>::iterator setIt = sim.TrainSets.find(train.TrainSet);
                if (setIt != sim.TrainSets.end())
                {
                    setIt->second.CurrentTrainID = TrainID;
                    setIt->second.CurrentStationID = StationID;
                    setIt->second.Status = TSET_TURNBACK;
                }
                sim.Stats.Turnbacks++;
                {
                    int tbTrack = -1;
                    std::map<int, TrainPlatformInfo>::iterator tp =
                        sim.TrainData.PlatformByID.find(StationID);
                    if (tp != sim.TrainData.PlatformByID.end()) tbTrack = tp->second.TurnbackTrack;
                    if (setIt != sim.TrainSets.end()) setIt->second.TurnbackTrack = tbTrack;
                    DebugLog("折返线", "车底=" + train.TrainSet + " 车次=" + std::to_string(train.ServiceID) +
                             " 终到站=" + std::to_string(StationID) +
                             " 折返线=" + std::to_string(tbTrack) + "（缺省=股道）", currentTime);
                }
                DebugLog("折返", "车底=" + train.TrainSet + " 车次=" + std::to_string(train.ServiceID) +
                         " 终到站=" + std::to_string(StationID) +
                         " 清客完成，折返等待下一车次", currentTime);
            }
            else
            {
                // 释放该列车各车厢容量与车门条件
                for (int car = 0; car < COND_TRAIN_CAR_COUNT; ++car)
                {
                    sim.ConditionValues.erase(GetCarCapacityCond(TrainID, car));
                    sim.ConditionValues.erase(GetDoorClearCond(TrainID, car));
                }
                sim.TrainAlightingRecords.erase(TrainID);
                sim.Trains.erase(TrainID);

                std::map<std::string, TrainSet>::iterator setIt = sim.TrainSets.find(train.TrainSet);
                if (setIt != sim.TrainSets.end())
                {
                    setIt->second.CurrentTrainID = -1;
                    setIt->second.CurrentStationID = StationID;
                    setIt->second.Status = TSET_DEPOT;
                }

                DebugLog("列车运行", "列车ID=" + std::to_string(TrainID) +
                         " 终点站" + std::to_string(StationID) + " 离站销毁", currentTime);
                DebugLog("出入段", "车底=" + train.TrainSet + " 车次=" + std::to_string(train.ServiceID) +
                         " 回段退出（状态标记）", currentTime);
            }
        }

        SetStatus(EVENT_COMPLETED);
    }
};

// ==================== 预置时刻表（内置默认） ====================
// 无导入文件时：上行/下行各 55 班（200s 间隔），20 站、30s 停站、100s 区间。
inline void GenerateDefaultTrainTimetable(Simulation& sim)
{
    int serviceCount = sim.SimulationTime / TRAIN_DEFAULT_HEADWAY;   // 首站到站 <= SimulationTime 的班次数

    // 站台独立的进站/出站闸机条件：必须在这里（Initialize 期间、任何事件入队之前）一次性置满。
    // 否则事件2 的"进站闸机 > 0"前置条件会因条件值缺失（取 0）而永远不满足：
    // AssignTimeStamp 返回 -1 → 事件2 被丢弃 → 乘客进不了站（此前只在 EnterPlatform::Execute
    // 里惰性初始化，而 Execute 永远等不到，形成死锁）。
    for (int st = 1; st <= LINE_STATION_COUNT; ++st)
    {
        sim.ConditionValues[GetEntranceGateCond(st)] = COND_ENTRANCE_GATE_SUM;
        sim.ConditionValues[GetExitGateCond(st)] = COND_EXIT_GATE_SUM;
    }

    for (int dir = 1; dir >= -1; dir -= 2)
    {
        int origin = (dir > 0) ? 1 : LINE_STATION_COUNT;
        for (int i = 0; i < serviceCount; ++i)
        {
            int trainID = sim.NextTrainID++;

            Train train;
            train.TrainID = trainID;
            train.ServiceID = 10000 + trainID;
            train.Direction = dir;
            train.CurrentStationID = -1;
            train.NextStationID = origin;
            train.PrevStationID = -1;
            train.Status = TRAIN_RUNNING;
            train.ArriveTime = -1;
            train.DepartTime = -1;
            train.TerminusStationID = (dir > 0) ? LINE_STATION_COUNT : 1;
            train.CarCount = TRAIN_DEFAULT_CAR_COUNT;
            train.Capacity = TRAIN_DEFAULT_CAPACITY;
            train.TrainSet = "DEFAULT";
            for (int st = 1; st <= LINE_STATION_COUNT; ++st) train.ServedStations.insert(st);
            sim.Trains[trainID] = train;

            for (int car = 0; car < COND_TRAIN_CAR_COUNT; ++car)
            {
                sim.ConditionValues[GetCarCapacityCond(trainID, car)] =
                    TRAIN_DEFAULT_CAPACITY / COND_TRAIN_CAR_COUNT;
                sim.ConditionValues[GetDoorClearCond(trainID, car)] = COND_DOOR_CLEAR_SUM;
            }

            int station = origin;
            int stationIndex = 0;
            while (station != -1)
            {
                int arriveTime = GetTrainArrivalTime(dir, i, stationIndex);
                int departTime = arriveTime + TRAIN_DEFAULT_STOP_TIME;
                int nextStation = GetNextStationID(sim, dir, station);
                int nextArriveTime = (nextStation != -1)
                                   ? GetTrainArrivalTime(dir, i, stationIndex + 1) : -1;

                TrainArrive* arrive = new TrainArrive(sim.NextEventUID++, trainID, 10000 + trainID, station,
                                                      nextStation, nextArriveTime, departTime, nextStation == -1);
                arrive->EventCategory = CATEGORY_NORMAL;
                arrive->Status = EVENT_PENDING;
                arrive->Constraint.EarliestTime = arriveTime;
                arrive->Constraint.LatestTime = arriveTime;
                arrive->Constraint.TimeArrangementReq = arriveTime;
                arrive->Timestamp = arriveTime;
                arrive->Priority = PRIORITY_HIGH;
                sim.EnqueueEvent(arrive);

                TrainDepart* depart = new TrainDepart(sim.NextEventUID++, trainID, station, false);
                depart->EventCategory = CATEGORY_NORMAL;
                depart->Status = EVENT_PENDING;
                depart->Constraint.EarliestTime = departTime;
                depart->Constraint.LatestTime = departTime;
                depart->Constraint.TimeArrangementReq = departTime;
                depart->Timestamp = departTime;
                depart->Priority = PRIORITY_HIGH;
                sim.EnqueueEvent(depart);

                station = nextStation;
                stationIndex++;
            }
        }
    }
}

// ==================== 预置时刻表（导入数据） ====================
inline void GenerateImportedTrainTimetable(Simulation& sim)
{
    // 站台闸机条件：初始化期间、任何事件入队之前一次性置满
    for (size_t st = 0; st < sim.TrainData.Platforms.size(); ++st)
    {
        int stationID = sim.TrainData.Platforms[st].PlatformID;
        sim.ConditionValues[GetEntranceGateCond(stationID)] = COND_ENTRANCE_GATE_SUM;
        sim.ConditionValues[GetExitGateCond(stationID)] = COND_EXIT_GATE_SUM;
    }

    // Step 1：建立车底实体与车次映射（不改变一车次一实体的运行行为）
    sim.TrainSets.clear();
    sim.ServiceTrainSet.clear();
    sim.TrainSetTrainID.clear();
    for (size_t si = 0; si < sim.TrainData.Services.size(); ++si)
    {
        const TrainServiceInfo& svc = sim.TrainData.Services[si];
        if (svc.TrainSet.empty()) continue;
        TrainSet& ts = sim.TrainSets[svc.TrainSet];
        ts.SetID = svc.TrainSet;
        ts.CarCount = svc.CarCount;
        ts.Capacity = svc.Capacity;
        ts.TrainType = svc.TrainType;
        ts.MaxSpeedKmh = svc.MaxSpeedKmh;
        ts.Accel = svc.Accel;
        ts.Decel = svc.Decel;
        ts.Direction = svc.Direction;
        {
            std::map<int, TrainPlatformInfo>::iterator tp =
                sim.TrainData.PlatformByID.find(svc.TerminusStationID);
            if (tp != sim.TrainData.PlatformByID.end()) ts.TurnbackTrack = tp->second.TurnbackTrack;
        }
        if (ts.FirstServiceID == 0) ts.FirstServiceID = svc.ServiceID;
        ts.LastServiceID = svc.ServiceID;
        ts.ServiceIDs.push_back(svc.ServiceID);
        sim.ServiceTrainSet[svc.ServiceID] = svc.TrainSet;
    }
    for (std::map<std::string, TrainSet>::iterator it = sim.TrainSets.begin();
         it != sim.TrainSets.end(); ++it)
    {
        DebugLog("车底", "车底=" + it->first + " 计划车次=" +
                 std::to_string(it->second.ServiceIDs.size()) + " 编组=" +
                 std::to_string(it->second.CarCount) + " 定员=" +
                 std::to_string(it->second.Capacity), 0);
    }

    // 按车底分组：同一车底的所有车次共用一个列车实体（Step 2）
    std::map<std::string, std::vector<const TrainServiceInfo*> > bySet;
    for (size_t si = 0; si < sim.TrainData.Services.size(); ++si)
    {
        const TrainServiceInfo& svc = sim.TrainData.Services[si];
        if (svc.Stops.empty() || svc.TrainSet.empty()) continue;
        bySet[svc.TrainSet].push_back(&svc);
    }

    for (std::map<std::string, std::vector<const TrainServiceInfo*> >::iterator setIt = bySet.begin();
         setIt != bySet.end(); ++setIt)
    {
        std::vector<const TrainServiceInfo*>& services = setIt->second;
        std::sort(services.begin(), services.end(),
                  [](const TrainServiceInfo* a, const TrainServiceInfo* b) {
                      return a->Stops.front().Depart < b->Stops.front().Depart;
                  });
        if (services.empty() || services.front()->Stops.front().Arrive > sim.SimulationTime) continue;

        int trainID = sim.NextTrainID++;
        const TrainServiceInfo& first = *services.front();
        Train train;
        train.TrainID = trainID;
        train.ServiceID = first.ServiceID;
        train.Direction = first.Direction;
        train.CurrentStationID = -1;
        train.NextStationID = first.Stops.front().StationID;
        train.PrevStationID = -1;
        train.Status = TRAIN_RUNNING;
        train.ArriveTime = -1;
        train.DepartTime = -1;
        train.TerminusStationID = first.TerminusStationID;
        train.CarCount = std::max(1, std::min(COND_TRAIN_CAR_COUNT, first.CarCount));
        train.Capacity = first.Capacity;
        train.TrainSet = first.TrainSet;
        train.TrainType = first.TrainType;
        train.MaxSpeedKmh = first.MaxSpeedKmh;
        train.Accel = first.Accel;
        train.Decel = first.Decel;
        train.CurrentTrackID = -1;
        for (size_t k = 0; k < first.Stops.size(); ++k)
            if (!first.Stops[k].Pass) train.ServedStations.insert(first.Stops[k].StationID);
        sim.Trains[trainID] = train;
        ResetTrainCarConditions(sim, train);

        TrainSet& ts = sim.TrainSets[setIt->first];
        ts.CurrentTrainID = trainID;
        ts.CurrentStationID = first.Stops.front().StationID;
        ts.Status = TSET_IN_SERVICE;
        sim.TrainSetTrainID[setIt->first] = trainID;
        DebugLog("车底", "车底=" + setIt->first + " 绑定列车ID=" + std::to_string(trainID) +
                 " 车次数=" + std::to_string(services.size()), 0);

        for (size_t sidx = 0; sidx < services.size(); ++sidx)
        {
            const TrainServiceInfo& svc = *services[sidx];
            bool hasNextService = (sidx + 1 < services.size());

            for (size_t k = 0; k < svc.Stops.size(); ++k)
            {
                const TrainServiceStop& stop = svc.Stops[k];
                if (stop.Pass)
                {
                    DebugLog("通过", "车次=" + std::to_string(svc.ServiceID) +
                             " 车底=" + svc.TrainSet +
                             " 站台=" + std::to_string(stop.StationID) +
                             " 通过不停车", 0);
                    continue;
                }

                int nextStation = -1;
                int nextArriveTime = -1;
                for (size_t j = k + 1; j < svc.Stops.size(); ++j)
                {
                    if (!svc.Stops[j].Pass)
                    {
                        nextStation = svc.Stops[j].StationID;
                        nextArriveTime = svc.Stops[j].Arrive;
                        break;
                    }
                }
                bool terminal = (nextStation == -1);
                int plannedDepart = (stop.Depart >= stop.Arrive)
                                  ? stop.Depart
                                  : (stop.Arrive + TRAIN_TERMINAL_DWELL_DEFAULT);

                TrainArrive* arrive = new TrainArrive(sim.NextEventUID++, trainID, svc.ServiceID,
                                                      stop.StationID, nextStation, nextArriveTime,
                                                      plannedDepart, terminal);
                arrive->EventCategory = CATEGORY_NORMAL;
                arrive->Status = EVENT_PENDING;
                arrive->Constraint.EarliestTime = stop.Arrive;
                arrive->Constraint.LatestTime = stop.Arrive;
                arrive->Constraint.TimeArrangementReq = stop.Arrive;
                arrive->Timestamp = stop.Arrive;
                arrive->Priority = PRIORITY_HIGH;
                sim.EnqueueEvent(arrive);

                TrainDepart* depart = new TrainDepart(sim.NextEventUID++, trainID, stop.StationID,
                                                      hasNextService);
                depart->EventCategory = CATEGORY_NORMAL;
                depart->Status = EVENT_PENDING;
                depart->Constraint.EarliestTime = plannedDepart;
                depart->Constraint.LatestTime = plannedDepart;
                depart->Constraint.TimeArrangementReq = plannedDepart;
                depart->Timestamp = plannedDepart;
                depart->Priority = PRIORITY_HIGH;
                sim.EnqueueEvent(depart);
            }
        }
    }
}

// ==================== 预置时刻表入口 ====================
// 导入成功 → 按文件生成；否则回退内置默认模型。
inline void GenerateTrainTimetable(Simulation& sim)
{
    if (sim.TrainData.Loaded && !sim.TrainData.Services.empty())
    {
        GenerateImportedTrainTimetable(sim);
        DebugLog("列车运行", "按导入时刻表生成列车: " +
                 std::to_string(sim.TrainData.Services.size()) + " 个车次", 0);
        return;
    }
    GenerateDefaultTrainTimetable(sim);
}

#endif // TRAINMODEL_H
