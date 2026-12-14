#ifndef ABNORMALEVENTS_H
#define ABNORMALEVENTS_H

#include "../Common/Common.h"
#include "../Common/EventNode.h"
#include "../Common/Passenger.h"

#include <vector>

// ==================== 异常事件（事件40-43）====================
// 设计原则：异常事件（EventCategory = CATEGORY_ABNORMAL）优先级 PRIORITY_ABNORMAL（4），高于正常事件，
// 时间安排要求 TimeArrangementReq = -1（尽可能早），确保突发事件及时处理。
// 事件 40-43 在仿真中**无内部触发源**（由外部系统/测试通过触发辅助函数创建），见文件末尾的
// TriggerEmergencyEvacuation / TriggerSkipStation / TriggerTrainOfflineClear。
// 本头文件在 Simulation 类完整定义之后包含（见 Simulation.h 末尾 include 块），可访问全部仿真机制。
//
// 紧急疏散至站台时间：EMERGENCY_EVACUATE_TO_PLATFORM_TIME（Common.h，默认 30 秒）——
// 列车在区间运行时发生紧急事件/掉线，乘客无法在车站下车，须沿线路紧急疏散至**最近站台**，
// 疏散耗时记为 EMERGENCY_EVACUATE_TO_PLATFORM_TIME，乘客到达站台的时刻 = 当前仿真时刻 + 该耗时
// （记录于 Passenger::OfflineTime）。

// 前向声明：事件42（跳站决策更新）由事件41（跳站影响）触发创建
class PassengerSkipDecisionUpdate;

// ==================== 事件40：紧急疏散事件 (PassengerEmergency) ====================
// 触发：系统故障/火灾等突发事件（LocationType: 0=车站, 1=列车, 2=区间）
// 处理：受影响乘客疏散至站台（状态=已疏散 PS_EVACUATED，记录原因/时间/位置）：
//   - 列车内（LocationType=1）：乘客下车疏散至站台（列车在站=本站；列车在区间=最近站，耗时 EMERGENCY_EVACUATE_TO_PLATFORM_TIME）
//   - 站台（LocationType=0）：站台等待乘客直接疏散（出站，无需疏散耗时）
//   - 区间（LocationType=2）：按列车处理（LocationID=列车ID），强制使用紧急疏散至站台时间
class PassengerEmergency : public EventNode {
public:
    PassengerEmergency()
        : EventNode(), LocationID(0), LocationType(0), TargetStationID(-1)
    {
        SetEventID(40);
        EventCategory = CATEGORY_ABNORMAL;
    }
    PassengerEmergency(int eventID, int locationID, int locationType, const std::string& reason)
        : EventNode(eventID, ENTITY_STATION, EVENT_ATOMIC, PRIORITY_ABNORMAL)
        , LocationID(locationID), LocationType(locationType), Reason(reason), TargetStationID(-1)
    {
        SetEventID(40);
        EventCategory = CATEGORY_ABNORMAL;
    }

    int LocationID;             // 位置ID（车站ID/列车ID/区间ID）
    int LocationType;           // 位置类型（0=车站, 1=列车, 2=区间）
    std::string Reason;         // 紧急事件原因
    int TargetStationID;        // 疏散目标车站ID（-1=自动确定：列车在站=本站，在区间=最近站；车站=本站）

    void Execute() override
    {
        if (g_Simulation == nullptr) { SetStatus(EVENT_CANCELLED); return; }
        Simulation& sim = *g_Simulation;
        int currentTime = sim.CurrentTime;

        int evacCount = 0;

        if (LocationType == 0)
        {
            // ---- 车站：站台等待乘客直接疏散（出站） ----
            int stationID = LocationID;
            int targetStation = (TargetStationID >= 0) ? TargetStationID : stationID;

            // 候车队列中的乘客（按车门槽位分队列，逐门处理）
            for (int qs = 0; qs < 2; ++qs)
                for (int qk = 0; qk < PLATFORM_DOOR_COUNT; ++qk)
                {
                    std::vector<QueueEntry>& q = sim.WaitingQueue(stationID, MakeDoorSlot(qs, qk));
                    if (q.empty()) continue;
                    std::vector<QueueEntry> kept;
                    for (size_t i = 0; i < q.size(); ++i)
                    {
                        std::map<int, Passenger>::iterator pIt = sim.Passengers.find(q[i].ID);
                        if (pIt == sim.Passengers.end())
                        {
                            // 查找失败：候车队列条目的乘客不存在，丢弃该条目
                            DebugLog("错误", "紧急疏散(站台)查找失败: 乘客ID=" + std::to_string(q[i].ID) +
                                     " 在乘客表中不存在，丢弃该候车队列条目", currentTime);
                            continue;
                        }
                        Passenger& p = pIt->second;
                        if (p.Status != PS_WAITING_BOARDING && p.Status != PS_WAITING) { kept.push_back(q[i]); continue; }
                        // 疏散至站台（本站出站）：已疏散 + 记录原因/时间/位置
                        p.OfflineReason = "紧急疏散(站台): " + Reason;
                        p.OfflineTime = currentTime;                     // 站台疏散无需额外耗时
                        p.OfflineLocationStationID = targetStation;
                        p.OfflineLocationSectionID = -1;
                        p.Status = PS_EVACUATED;
                        p.TrainID = -1;
                        RemoveFromWaitTimeout(sim, p);
                        evacCount++;
                    }
                    q = kept;
                }

            // 社会力行人池中站台移动状态的乘客（前往候车中/上车等待队列中）
            std::map<int, PedestrianPool>::iterator bp = sim.StationPedestrianPools.find(stationID);
            if (bp != sim.StationPedestrianPools.end())
            {
                PedestrianPool& pool = bp->second;
                for (int i = 0; i < pool.Count; ++i)
                {
                    Passenger* pp = pool.P[i];
                    if (pp == nullptr) continue;
                    if (pp->Status != PS_WAITING && pp->Status != PS_WAITING_BOARDING &&
                        pp->Status != PS_TO_LEAVING && pp->Status != PS_WAITING_LEAVING &&
                        pp->Status != PS_BOARDING)
                        continue;
                    // 已预约上车者：先退还车厢容量（列车仍在时）
                    if (pp->Status == PS_BOARDING && pp->TrainID >= 0 &&
                        sim.Trains.find(pp->TrainID) != sim.Trains.end())
                    {
                        const int car = CarIndexOfPassengerSlot(pp->PlatformDoorIdx, pp->PassengerID);
                        const int capID = GetCarCapacityCond(pp->TrainID, car);
                        if (sim.ConditionValues.find(capID) != sim.ConditionValues.end())
                            sim.ConditionValues[capID] += 1;
                    }
                    pp->OfflineReason = "紧急疏散(站台): " + Reason;
                    pp->OfflineTime = currentTime;
                    pp->OfflineLocationStationID = targetStation;
                    pp->OfflineLocationSectionID = -1;
                    pp->Status = PS_EVACUATED;
                    pp->TrainID = -1;
                    RemoveFromWaitTimeout(sim, *pp);
                    evacCount++;
                }
            }

            DebugLog("异常事件", "紧急疏散(车站" + std::to_string(stationID) + "): 疏散站台乘客 " +
                     std::to_string(evacCount) + " 人（" + Reason + "）", currentTime);
        }
        else
        {
            // ---- 列车（LocationType=1）/ 区间（LocationType=2，LocationID=列车ID） ----
            int trainID = LocationID;
            std::map<int, Train>::iterator tIt = sim.Trains.find(trainID);
            if (tIt == sim.Trains.end()) { SetStatus(EVENT_CANCELLED); return; }
            Train& train = tIt->second;

            bool inSection = (train.Status != TRAIN_AT_STATION);
            int targetStation = TargetStationID;
            if (targetStation < 0)
            {
                if (!inSection && train.CurrentStationID >= 1)
                    targetStation = train.CurrentStationID;   // 列车在站：本站
                else
                    targetStation = train.NextStationID;      // 列车在区间：最近站（下一站）
            }
            // 紧急疏散至站台耗时：列车在区间时按 EMERGENCY_EVACUATE_TO_PLATFORM_TIME；在站时 0
            int evacTime = (inSection || LocationType == 2) ? EMERGENCY_EVACUATE_TO_PLATFORM_TIME : 0;

            // 疏散列车内所有乘客（下车站记录 = 车上乘客，按目的站分组）
            std::map<int, std::map<int, std::vector<int> > >::iterator recIt =
                sim.TrainAlightingRecords.find(trainID);
            if (recIt != sim.TrainAlightingRecords.end())
            {
                std::map<int, std::vector<int> >& recs = recIt->second;
                for (std::map<int, std::vector<int> >::iterator stIt = recs.begin(); stIt != recs.end(); ++stIt)
                {
                    for (size_t i = 0; i < stIt->second.size(); ++i)
                    {
                        std::map<int, Passenger>::iterator pIt = sim.Passengers.find(stIt->second[i]);
                        if (pIt == sim.Passengers.end())
                        {
                            // 查找失败：下车站记录中的乘客不存在，跳过疏散
                            DebugLog("错误", "紧急疏散(列车)查找失败: 乘客ID=" + std::to_string(stIt->second[i]) +
                                     " 在乘客表中不存在，跳过该乘客", currentTime);
                            continue;
                        }
                        Passenger& p = pIt->second;
                        if (p.Status != PS_IN_TRANSIT || p.TrainID != trainID) continue;
                        p.OfflineReason = "紧急疏散(列车" + std::to_string(trainID) + "): " + Reason;
                        p.OfflineTime = currentTime + evacTime;      // 到达站台时刻（区间含疏散耗时）
                        p.OfflineLocationStationID = targetStation;
                        p.OfflineLocationSectionID = inSection ? train.PrevStationID : -1;
                        p.Status = PS_EVACUATED;
                        p.TrainID = -1;
                        RemoveFromWaitTimeout(sim, p);
                        evacCount++;
                    }
                }
                recs.clear();
            }

            DebugLog("异常事件", "紧急疏散(列车" + std::to_string(trainID) +
                     (inSection ? "，区间" : "，站台" + std::to_string(targetStation)) +
                     "): 疏散车上乘客 " + std::to_string(evacCount) +
                     " 人，疏散至站台耗时 " + std::to_string(evacTime) + "秒（" + Reason + "）", currentTime);
        }

        SetStatus(EVENT_COMPLETED);
    }
};

// ==================== 事件41：跳站影响事件 (SkipStationPassenger) ====================
// 触发：列车跳站（计划停靠某站但不停；**一次跳站可能包含多个车站**，列表记录）
// 处理：各被跳站车站站台等待乘客无法上本趟列车（继续等待后续列车）；
//       列车内乘客不受跳站影响（继续随列车前往下一停靠站）；随后逐站触发事件42（跳站决策更新）
class SkipStationPassenger : public EventNode {
public:
    SkipStationPassenger()
        : EventNode(), TrainID(-1)
    {
        SetEventID(41);
        EventCategory = CATEGORY_ABNORMAL;
    }
    SkipStationPassenger(int eventID, int trainID, int skippedStationID)
        : EventNode(eventID, ENTITY_TRAIN, EVENT_ATOMIC, PRIORITY_ABNORMAL)
        , TrainID(trainID)
    {
        SetEventID(41);
        EventCategory = CATEGORY_ABNORMAL;
        SkippedStations.push_back(skippedStationID);
    }
    SkipStationPassenger(int eventID, int trainID, const std::vector<int>& skippedStations)
        : EventNode(eventID, ENTITY_TRAIN, EVENT_ATOMIC, PRIORITY_ABNORMAL)
        , TrainID(trainID), SkippedStations(skippedStations)
    {
        SetEventID(41);
        EventCategory = CATEGORY_ABNORMAL;
    }

    int TrainID;                        // 跳站列车ID
    std::vector<int> SkippedStations;   // 被跳过的车站ID列表（一次跳站可能包含多个车站）

    // Execute 实现在事件42（PassengerSkipDecisionUpdate）定义之后（见下方），因需要其完整类型
    void Execute() override;
};

// ==================== 事件42：乘客跳站决策更新事件 (PassengerSkipDecisionUpdate) ====================
// 触发：事件41 执行完毕
// 处理：跳站后乘客根据当前位置更新出行选择：
//   - 站台等待乘客：选择等待下一班正常列车（默认；若等待已超时由全局等待超时队列 CheckWaitTimeout 弃乘）
//   - 列车内乘客：已过站，继续随列车前往下一停靠站，到站后下车（坐过站/换乘机制覆盖）
class PassengerSkipDecisionUpdate : public EventNode {
public:
    PassengerSkipDecisionUpdate()
        : EventNode(), TrainID(-1), StationID(-1)
    {
        SetEventID(42);
        EventCategory = CATEGORY_ABNORMAL;
    }
    PassengerSkipDecisionUpdate(int eventID, int trainID, int stationID)
        : EventNode(eventID, ENTITY_TRAIN, EVENT_ATOMIC, PRIORITY_ABNORMAL)
        , TrainID(trainID), StationID(stationID)
    {
        SetEventID(42);
        EventCategory = CATEGORY_ABNORMAL;
    }

    int TrainID;                // 跳站列车ID
    int StationID;              // 被跳站车站ID

    void Execute() override
    {
        if (g_Simulation == nullptr) { SetStatus(EVENT_CANCELLED); return; }
        Simulation& sim = *g_Simulation;
        int currentTime = sim.CurrentTime;

        // 1) 站台等待乘客决策：继续等待下一班正常列车（状态不变，等待超时由超时队列弃乘）
        // 2) 列车内乘客决策：继续随列车前往下一停靠站（TrainAlightingRecords 不变，
        //    到站后正常下车/坐过站换乘机制覆盖）
        DebugLog("异常事件", "乘客跳站决策更新: 列车" + std::to_string(TrainID) +
                 " 跳过站" + std::to_string(StationID) +
                 "（站台乘客继续等待；列车内乘客随车至下一停靠站）", currentTime);

        SetStatus(EVENT_COMPLETED);
    }
};

// ==================== 事件41：跳站影响事件 (SkipStationPassenger) 实现 ====================
// 各被跳站车站站台等待乘客：本趟列车不停靠，无法上车——继续等待后续列车（状态不变）；
// 列车内乘客不受跳站影响（继续随列车前往下一停靠站）；随后**逐站**触发事件42（跳站决策更新）
void SkipStationPassenger::Execute()
{
    if (g_Simulation == nullptr) { SetStatus(EVENT_CANCELLED); return; }
    Simulation& sim = *g_Simulation;
    int currentTime = sim.CurrentTime;

    std::string detail;
    for (size_t s = 0; s < SkippedStations.size(); ++s)
    {
        int st = SkippedStations[s];
        int waitingCount = 0;
        for (int qs = 0; qs < 2; ++qs)
            for (int qk = 0; qk < PLATFORM_DOOR_COUNT; ++qk)
            {
                std::map<std::pair<int,int>, std::vector<QueueEntry> >::iterator it =
                    sim.StationWaitingQueues.find(std::make_pair(st, MakeDoorSlot(qs, qk)));
                if (it != sim.StationWaitingQueues.end())
                    waitingCount += static_cast<int>(it->second.size());
            }
        if (!detail.empty()) detail += "，";
        detail += "站" + std::to_string(st) + "候车" + std::to_string(waitingCount) + "人";

        // 逐站触发事件42：乘客跳站决策更新（同刻，异常优先级）
        PassengerSkipDecisionUpdate* next = new PassengerSkipDecisionUpdate(
            sim.NextEventUID++, TrainID, st);
        next->Status = EVENT_PENDING;
        next->Constraint.EarliestTime = currentTime;
        next->Constraint.LatestTime = currentTime;
        next->Constraint.TimeArrangementReq = -1;
        next->Timestamp = currentTime;
        sim.EnqueueEvent(next);
    }

    DebugLog("异常事件", "列车" + std::to_string(TrainID) + " 跳站（跳过" +
             std::to_string(SkippedStations.size()) + "个站: " + detail +
             "），候车乘客继续等待后续列车", currentTime);

    SetStatus(EVENT_COMPLETED);
}

// ==================== 事件43：乘客掉线清退事件 (PassengerOfflineClear) ====================
// 触发：列车因故障/脱轨/紧急事件退出运营（掉线），列车运行系统下发掉线清人指令
// 处理：清空列车内所有乘客（状态=掉线清退 PS_OFFLINE_CLEARED，记录掉线时间/原因/位置）；
//       列车在区间运行时，乘客须紧急疏散至最近站台，疏散耗时 = EMERGENCY_EVACUATE_TO_PLATFORM_TIME
//       （OfflineTime = 当前时刻 + 该耗时，即到达站台的时刻）；列车退出运营（销毁，后续时刻表事件自动取消）
class PassengerOfflineClear : public EventNode {
public:
    PassengerOfflineClear()
        : EventNode(), TrainID(-1), ClearTime(0), StationID(-1), SectionID(-1)
    {
        SetEventID(43);
        EventCategory = CATEGORY_ABNORMAL;
    }
    PassengerOfflineClear(int eventID, int trainID, const std::string& reason)
        : EventNode(eventID, ENTITY_TRAIN, EVENT_ATOMIC, PRIORITY_ABNORMAL)
        , TrainID(trainID), Reason(reason), ClearTime(0), StationID(-1), SectionID(-1)
    {
        SetEventID(43);
        EventCategory = CATEGORY_ABNORMAL;
    }

    int TrainID;                // 掉线列车ID
    std::string Reason;         // 掉线原因
    int ClearTime;              // 清退时间
    int StationID;              // 所在车站ID（列车在站台时）
    int SectionID;              // 所在区间ID（列车在区间时，用上一站标识）

    void Execute() override
    {
        if (g_Simulation == nullptr) { SetStatus(EVENT_CANCELLED); return; }
        Simulation& sim = *g_Simulation;
        int currentTime = sim.CurrentTime;

        std::map<int, Train>::iterator tIt = sim.Trains.find(TrainID);
        if (tIt == sim.Trains.end()) { SetStatus(EVENT_CANCELLED); return; }
        Train& train = tIt->second;
        const int trainDirection = train.Direction;

        ClearTime = currentTime;
        bool inSection = (train.Status != TRAIN_AT_STATION);
        // 位置记录：在站=本站；区间=最近站（下一站）+ 上一站标识区间
        int posStation = (inSection) ? train.NextStationID : train.CurrentStationID;
        int posSection = (inSection) ? train.PrevStationID : -1;
        StationID = posStation;
        SectionID = posSection;
        DebugLog("列车异常", "开始掉线清退：列车ID=" + std::to_string(TrainID)
                 + "，位置站=" + std::to_string(posStation)
                 + "，位置区间标识=" + std::to_string(posSection)
                 + "，原因=" + Reason, currentTime);
        // 紧急疏散至站台耗时：列车在区间掉线时按 EMERGENCY_EVACUATE_TO_PLATFORM_TIME
        int evacTime = inSection ? EMERGENCY_EVACUATE_TO_PLATFORM_TIME : 0;

        // 清退列车内所有乘客（下车站记录 = 车上乘客，按目的站分组）
        int clearCount = 0;
        std::map<int, std::map<int, std::vector<int> > >::iterator recIt =
            sim.TrainAlightingRecords.find(TrainID);
        if (recIt != sim.TrainAlightingRecords.end())
        {
            std::map<int, std::vector<int> >& recs = recIt->second;
            for (std::map<int, std::vector<int> >::iterator stIt = recs.begin(); stIt != recs.end(); ++stIt)
            {
                for (size_t i = 0; i < stIt->second.size(); ++i)
                {
                    std::map<int, Passenger>::iterator pIt = sim.Passengers.find(stIt->second[i]);
                    if (pIt == sim.Passengers.end())
                    {
                        // 查找失败：下车站记录中的乘客不存在，跳过清退
                        DebugLog("错误", "掉线清退查找失败: 乘客ID=" + std::to_string(stIt->second[i]) +
                                 " 在乘客表中不存在，跳过该乘客", currentTime);
                        continue;
                    }
                    Passenger& p = pIt->second;
                    if (p.Status != PS_IN_TRANSIT || p.TrainID != TrainID) continue;
                    // 掉线清退：状态=PS_OFFLINE_CLEARED，记录时间/原因/位置
                    p.RecordOfflineClear(Reason, currentTime, posStation, posSection);
                    // 区间掉线：紧急疏散至站台（到达站台时刻 = 当前时刻 + 疏散耗时）
                    if (inSection)
                        p.OfflineTime = currentTime + EMERGENCY_EVACUATE_TO_PLATFORM_TIME;
                    p.TrainID = -1;
                    sim.RemovePassengerFromQueues(p.PassengerID);
                    RemoveFromWaitTimeout(sim, p);
                    clearCount++;
                }
            }
            recs.clear();
        }

        // 仍在登乘/下车状态或队列中的本列车乘客一并终止，避免远端事件复活状态。
        for (std::map<int, Passenger>::iterator it = sim.Passengers.begin();
             it != sim.Passengers.end(); ++it)
        {
            Passenger& passenger = it->second;
            if (passenger.TrainID != TrainID) continue;
            if (passenger.Status == PS_IN_TRANSIT
                || passenger.Status == PS_BOARDING
                || passenger.Status == PS_ALIGHTING)
            {
                passenger.RecordOfflineClear(Reason, currentTime, posStation, posSection);
                passenger.TrainID = -1;
                sim.RemovePassengerFromQueues(passenger.PassengerID);
                RemoveFromWaitTimeout(sim, passenger);
            }
        }
        for (std::map<std::pair<int, int>, std::vector<QueueEntry> >::iterator q =
                 sim.StationWaitingQueues.begin(); q != sim.StationWaitingQueues.end(); ++q)
        {
            std::vector<QueueEntry>& entries = q->second;
            std::vector<QueueEntry> kept;
            for (size_t i = 0; i < entries.size(); ++i)
            {
                std::map<int, Passenger>::const_iterator p =
                    sim.Passengers.find(entries[i].ID);
                if (p == sim.Passengers.end() || p->second.Status != PS_OFFLINE_CLEARED)
                    kept.push_back(entries[i]);
            }
            entries.swap(kept);
        }
        sim.ReleaseTrainResources(TrainID);
        sim.Trains.erase(TrainID);
        if (posStation > 0)
            EnsureStationMap(sim.StationMaps, posStation).SetDoorCorridorState(
                trainDirection > 0 ? 0 : 1, DOOR_CORRIDOR_BLOCKED);

        DebugLog("异常事件", "列车" + std::to_string(TrainID) +
                 " 掉线清退: 清退车上乘客 " + std::to_string(clearCount) + " 人" +
                 (inSection ? "（区间，紧急疏散至站台耗时 " + std::to_string(evacTime) + "秒）"
                            : "（站台" + std::to_string(posStation) + "）") +
                 "，原因: " + Reason, currentTime);
        DebugLog("列车异常", "掉线清退完成：列车ID=" + std::to_string(TrainID)
                 + "，清退乘客=" + std::to_string(clearCount), currentTime);

        SetStatus(EVENT_COMPLETED);
    }
};

// ==================== 异常事件触发辅助函数 ====================
// 由外部系统/测试调用（仿真内部无自动触发源），按当前仿真时刻立即创建异常事件入队。

// 触发紧急疏散（事件40）：locationType 0=车站 1=列车 2=区间（区间时 locationID=列车ID）
inline void TriggerEmergencyEvacuation(Simulation& sim, int locationID, int locationType,
                                       const std::string& reason, int targetStationID = -1)
{
    int currentTime = sim.CurrentTime;
    PassengerEmergency* ev = new PassengerEmergency(sim.NextEventUID++, locationID, locationType, reason);
    ev->TargetStationID = targetStationID;
    ev->Status = EVENT_PENDING;
    ev->Constraint.EarliestTime = currentTime;
    ev->Constraint.LatestTime = currentTime;
    ev->Constraint.TimeArrangementReq = -1;
    ev->Timestamp = currentTime;
    sim.EnqueueEvent(ev);
}

// 触发列车跳站（事件41）：列车计划停靠 skippedStationID 但跳过（单站）
inline void TriggerSkipStation(Simulation& sim, int trainID, int skippedStationID)
{
    sim.SkippedTrainStops.insert(std::make_pair(trainID, skippedStationID));
    DebugLog("跳站影响", "登记跳站决策：列车ID=" + std::to_string(trainID)
             + "，站ID=" + std::to_string(skippedStationID), sim.CurrentTime);
    int currentTime = sim.CurrentTime;
    SkipStationPassenger* ev = new SkipStationPassenger(sim.NextEventUID++, trainID, skippedStationID);
    ev->Status = EVENT_PENDING;
    ev->Constraint.EarliestTime = currentTime;
    ev->Constraint.LatestTime = currentTime;
    ev->Constraint.TimeArrangementReq = -1;
    ev->Timestamp = currentTime;
    sim.EnqueueEvent(ev);
}

// 触发列车跳站（事件41）：列车一次跳站跳过多个车站（列表）
inline void TriggerSkipStation(Simulation& sim, int trainID, const std::vector<int>& skippedStations)
{
    for (size_t i = 0; i < skippedStations.size(); ++i)
    {
        sim.SkippedTrainStops.insert(std::make_pair(trainID, skippedStations[i]));
        DebugLog("跳站影响", "登记跳站决策：列车ID=" + std::to_string(trainID)
                 + "，站ID=" + std::to_string(skippedStations[i]), sim.CurrentTime);
    }
    int currentTime = sim.CurrentTime;
    SkipStationPassenger* ev = new SkipStationPassenger(sim.NextEventUID++, trainID, skippedStations);
    ev->Status = EVENT_PENDING;
    ev->Constraint.EarliestTime = currentTime;
    ev->Constraint.LatestTime = currentTime;
    ev->Constraint.TimeArrangementReq = -1;
    ev->Timestamp = currentTime;
    sim.EnqueueEvent(ev);
}

// 触发列车掉线清退（事件43）：列车退出运营，清空车上乘客
inline void TriggerTrainOfflineClear(Simulation& sim, int trainID, const std::string& reason)
{
    int currentTime = sim.CurrentTime;
    PassengerOfflineClear* ev = new PassengerOfflineClear(sim.NextEventUID++, trainID, reason);
    ev->Status = EVENT_PENDING;
    ev->Constraint.EarliestTime = currentTime;
    ev->Constraint.LatestTime = currentTime;
    ev->Constraint.TimeArrangementReq = -1;
    ev->Timestamp = currentTime;
    sim.EnqueueEvent(ev);
}

#endif // ABNORMALEVENTS_H
