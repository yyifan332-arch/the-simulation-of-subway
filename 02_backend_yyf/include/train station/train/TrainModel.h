#ifndef TRAINMODEL_H
#define TRAINMODEL_H

#include "../../Common/Common.h"
#include "../../Common/Passenger.h"
#include "../../Simulation.h"
#include "../station/Station.h"
#include "TrainSet.h"
#include "StopInfo.h"
#include "../../Implementation/StateTransitionEvents.h"
#include "../../Implementation/BoardingAlightingEvents.h"
#include "../../Implementation/LeaveStationEvents.h"

#include <algorithm>
#include <map>
#include <string>
#include <vector>

extern Simulation* g_Simulation;

const int TRAIN_PLATFORM_RETRY_SECONDS = 5;
const int TRAIN_FIELD_RETRY_SECONDS = 5;
const int TRAIN_MAX_SERVICES = 10000;

inline void SetEventExactTime(EventNode& event, int timestamp)
{
    event.Timestamp = timestamp;
    event.Constraint.EarliestTime = timestamp;
    event.Constraint.LatestTime = timestamp;
    event.Constraint.TimeArrangementReq = timestamp;
    event.Constraint.Duration = 0;
}

inline int GetPlannedDwell(Simulation& sim, int stationID, int direction, int trainID = -1)
{
    Station* station = sim.GetStation(stationID);
    if (station == nullptr)
    {
        DebugLog("列车停站", "计算停站时分失败：站ID=" + std::to_string(stationID)
                 + " 不存在，使用默认停站=" + std::to_string(TRAIN_STOP_TIME),
                 sim.CurrentTime);
        return TRAIN_STOP_TIME;
    }
    int waiting = 0;
    for (std::map<std::pair<int, int>, std::vector<QueueEntry> >::const_iterator it =
             sim.StationWaitingQueues.begin(); it != sim.StationWaitingQueues.end(); ++it)
        if (it->first.first == stationID) waiting += static_cast<int>(it->second.size());
    const int alighting = static_cast<int>(sim.StationAlightingQueues[stationID].size());
    const int trainType = sim.GetTrainType(trainID);
    return station->GetPlannedStopTime(direction, waiting, alighting, trainType);
}

inline const TimetableStop* GetTrainStop(const Simulation& sim,
                                         int serviceID, int stopIndex)
{
    const TimetableService* service = sim.Timetable.FindService(serviceID);
    if (service == nullptr) return nullptr;
    if (stopIndex < 0 || stopIndex >= static_cast<int>(service->Stops.size()))
        return nullptr;
    return &service->Stops[stopIndex];
}

inline int GetControlledArrivalTime(int plannedArrival,
                                    int actualDeparture,
                                    int minimumRunTime)
{
    const int earliestArrival = actualDeparture + minimumRunTime;
    return std::max(plannedArrival, earliestArrival);
}

class TrainArrive;
class TrainDepart;
class TrainStartEvent;
inline void ScheduleTrainArrive(Simulation& sim, int trainID, int stationID,
                                int arriveTime, int plannedArrivalTime,
                                int serviceID = -1, int stopIndex = -1);
inline void ScheduleTrainDepart(Simulation& sim, int trainID, int stationID,
                                int departTime, int plannedDepartureTime,
                                int serviceID = -1, int stopIndex = -1);
inline void ScheduleReverseTripEvents(Simulation& sim, int trainID, int stationID);

inline bool HasQueuedAlightingForTrain(Simulation& sim, int stationID, int trainID)
{
    std::map<int, std::vector<QueueEntry> >::const_iterator q =
        sim.StationAlightingQueues.find(stationID);
    if (q == sim.StationAlightingQueues.end()) return false;
    for (size_t i = 0; i < q->second.size(); ++i)
    {
        std::map<int, Passenger>::const_iterator p = sim.Passengers.find(q->second[i].ID);
        if (p != sim.Passengers.end() && p->second.TrainID == trainID
            && p->second.Status == PS_IN_TRANSIT)
            return true;
    }
    return false;
}

inline int ApplySkippedStopImpact(Simulation& sim, int trainID, int stationID,
                                  int plannedArrivalTime)
{
    Train* train = sim.GetTrain(trainID);
    if (train == nullptr)
    {
        DebugLog("列车异常", "应用跳站影响失败：列车ID=" + std::to_string(trainID)
                 + " 不存在", sim.CurrentTime);
        return 0;
    }
    const int nextStation = sim.TheLine.GetNextStationID(train->Direction, stationID);
    int moved = 0;
    std::map<int, std::map<int, std::vector<int> > >::iterator recordIt =
        sim.TrainAlightingRecords.find(trainID);
    if (recordIt != sim.TrainAlightingRecords.end() && nextStation >= 0)
    {
        std::map<int, std::vector<int> >::iterator atStation =
            recordIt->second.find(stationID);
        if (atStation != recordIt->second.end())
        {
            for (size_t i = 0; i < atStation->second.size(); ++i)
            {
                recordIt->second[nextStation].push_back(atStation->second[i]);
                std::map<int, Passenger>::iterator p =
                    sim.Passengers.find(atStation->second[i]);
                if (p != sim.Passengers.end()) p->second.AlightFailCount++;
            }
            moved = static_cast<int>(atStation->second.size());
            recordIt->second.erase(atStation);
        }
    }

    for (std::map<std::pair<int, int>, std::vector<QueueEntry> >::iterator q =
             sim.StationWaitingQueues.begin(); q != sim.StationWaitingQueues.end(); ++q)
    {
        if (q->first.first != stationID) continue;
        for (size_t i = 0; i < q->second.size(); ++i)
        {
            std::map<int, Passenger>::iterator p = sim.Passengers.find(q->second[i].ID);
            if (p == sim.Passengers.end()) continue;
            const int direction = (p->second.DestinationStationID > stationID) ? 1 : -1;
            if (direction == train->Direction) p->second.WaitFailCount++;
        }
    }

    sim.StopInfos.CreateOrGet(trainID, stationID, train->Direction,
                              plannedArrivalTime, plannedArrivalTime,
                              sim.GetTrainType(trainID), sim.GetTrainSetID(trainID));
    sim.StopInfos.MarkSkipped(trainID, stationID, train->Direction,
                              sim.CurrentTime, "跳站决策");
    DebugLog("跳站影响", "列车ID=" + std::to_string(trainID)
             + " 跳过站" + std::to_string(stationID)
             + "，转移车内下车记录=" + std::to_string(moved) + "人", sim.CurrentTime);
    return moved;
}

class TrainArrive : public EventNode {
public:
    TrainArrive()
        : EventNode(), TrainID(-1), StationID(-1), PlannedArrivalTime(-1)
        , ServiceID(-1), StopIndex(-1) {}

    TrainArrive(int eventUID, int trainID, int stationID)
        : EventNode(0, eventUID, ENTITY_TRAIN, EVENT_ATOMIC, PRIORITY_HIGH)
        , TrainID(trainID), StationID(stationID), PlannedArrivalTime(-1)
        , ServiceID(-1), StopIndex(-1)
    {
        SetEventID(50);
        EventCategory = CATEGORY_NORMAL;
    }

    int TrainID;
    int StationID;
    int PlannedArrivalTime;
    int ServiceID;
    int StopIndex;

    void Execute() override;
};

class TrainDepart : public EventNode {
public:
    TrainDepart()
        : EventNode(), TrainID(-1), StationID(-1), PlannedDepartureTime(-1)
        , ServiceID(-1), StopIndex(-1) {}

    TrainDepart(int eventUID, int trainID, int stationID)
        : EventNode(0, eventUID, ENTITY_TRAIN, EVENT_ATOMIC, PRIORITY_HIGH)
        , TrainID(trainID), StationID(stationID), PlannedDepartureTime(-1)
        , ServiceID(-1), StopIndex(-1)
    {
        SetEventID(51);
        EventCategory = CATEGORY_NORMAL;
    }

    int TrainID;
    int StationID;
    int PlannedDepartureTime;
    int ServiceID;
    int StopIndex;

    void Execute() override;
};

class TrainStartEvent : public EventNode
{
public:
    TrainStartEvent(int eventUID, int serviceID)
        : EventNode(0, eventUID, ENTITY_TRAIN, EVENT_ATOMIC, PRIORITY_HIGH)
        , ServiceID(serviceID)
    {
        SetEventID(49);
        EventCategory = CATEGORY_NORMAL;
    }

    int ServiceID;

    void Execute() override;
};

class TransferCompleteEvent : public EventNode {
public:
    TransferCompleteEvent(int eventUID, int linkID, int passengerID, int stationID)
        : EventNode(0, eventUID, ENTITY_STATION, EVENT_ATOMIC, PRIORITY_HIGH)
        , LinkID(linkID), PassengerID(passengerID), StationID(stationID)
    {
        SetEventID(54);
        EventCategory = CATEGORY_NORMAL;
    }

    int LinkID;
    int PassengerID;
    int StationID;

    void Execute() override
    {
        if (g_Simulation == nullptr)
        {
            SetStatus(EVENT_CANCELLED);
            return;
        }
        Simulation& sim = *g_Simulation;
        std::map<int, Passenger>::iterator it = sim.Passengers.find(PassengerID);
        if (it == sim.Passengers.end()
            || (it->second.Status != PS_WAITING_LEAVING
                && it->second.Status != PS_TO_LEAVING))
        {
            DebugLog("折返换乘", "换乘完成事件取消：乘客状态不符，通道ID="
                     + std::to_string(LinkID) + "，乘客ID="
                     + std::to_string(PassengerID), sim.CurrentTime);
            sim.StationTransfers.Dequeue(LinkID, PassengerID);
            SetStatus(EVENT_CANCELLED);
            return;
        }
        if (!sim.StationTransfers.Dequeue(LinkID, PassengerID))
        {
            DebugLog("折返换乘", "换乘完成事件取消：出队失败，通道ID="
                     + std::to_string(LinkID) + "，乘客ID="
                     + std::to_string(PassengerID), sim.CurrentTime);
            SetStatus(EVENT_CANCELLED);
            return;
        }
        Passenger& passenger = it->second;
        passenger.SetStatus(PS_WAITING);
        passenger.CurrentStationID = StationID;
        passenger.SceneTime = sim.CurrentTime;
        passenger.WaitStartTime = sim.CurrentTime;
        passenger.TrainID = -1;
        AddToWaitTimeout(sim, passenger, sim.CurrentTime);
        AddPassengerToPlatform(sim.CurrentTime, sim, passenger, 0, true);
        sim.Stats.TotalTransfers++;
        DebugLog("折返换乘", "换乘完成：乘客ID=" + std::to_string(PassengerID)
                 + "，站ID=" + std::to_string(StationID)
                 + "，新状态=等待列车", sim.CurrentTime);
        SetStatus(EVENT_COMPLETED);
    }
};

class TurnbackBeginEvent : public EventNode {
public:
    TurnbackBeginEvent(int eventUID, int trainID, int stationID)
        : EventNode(0, eventUID, ENTITY_TRAIN, EVENT_ATOMIC, PRIORITY_HIGH)
        , TrainID(trainID), StationID(stationID), StartedAt(0)
    {
        SetEventID(52);
        EventCategory = CATEGORY_NORMAL;
    }
    int TrainID;
    int StationID;
    int StartedAt;
    void Execute() override;
};

class TurnbackEndEvent : public EventNode {
public:
    TurnbackEndEvent(int eventUID, int trainID, int stationID)
        : EventNode(0, eventUID, ENTITY_TRAIN, EVENT_ATOMIC, PRIORITY_HIGH)
        , TrainID(trainID), StationID(stationID)
    {
        SetEventID(53);
        EventCategory = CATEGORY_NORMAL;
    }
    int TrainID;
    int StationID;
    void Execute() override;
};

inline int ClearTrainPassengersForTurnback(Simulation& sim, int trainID, int stationID)
{
    Train* train = sim.GetTrain(trainID);
    if (train == nullptr)
    {
        DebugLog("列车异常", "折返清客失败：列车ID=" + std::to_string(trainID)
                 + " 不存在", sim.CurrentTime);
        return 0;
    }
    const int oldDirection = train->Direction;
    int cleared = 0;
    for (std::map<int, Passenger>::iterator it = sim.Passengers.begin();
         it != sim.Passengers.end(); ++it)
    {
        Passenger& passenger = it->second;
        if (passenger.TrainID != trainID || passenger.Status != PS_IN_TRANSIT) continue;

        passenger.RecordAlight(sim.CurrentTime);
        passenger.RecordAlightEnd(sim.CurrentTime);
        passenger.CurrentStationID = stationID;
        passenger.TrainID = -1;
        const int linkID = (passenger.DestinationStationID != stationID
                            && passenger.TransferCount < passenger.MaxTransferCount)
            ? sim.StationTransfers.FindOppositeLink(stationID, oldDirection, sim.CurrentTime)
            : -1;
        if (linkID >= 0 && sim.StationTransfers.Enqueue(linkID, passenger.PassengerID))
        {
            passenger.SetStatus(PS_WAITING_LEAVING);
            passenger.TransferCount++;
            const TransferLink* link = sim.StationTransfers.FindLink(linkID);
            const int transferTime = (link == nullptr) ? 60 : link->TransferTime;
            TransferCompleteEvent* event = new TransferCompleteEvent(
                sim.NextEventUID++, linkID, passenger.PassengerID, stationID);
            SetEventExactTime(*event, sim.CurrentTime + transferTime);
            sim.EnqueueEvent(event);
            DebugLog("折返换乘", "折返清客转入换乘：列车ID="
                     + std::to_string(trainID) + "，站ID="
                     + std::to_string(stationID) + "，乘客ID="
                     + std::to_string(passenger.PassengerID)
                     + "，通道ID=" + std::to_string(linkID)
                     + "，换乘耗时=" + std::to_string(transferTime) + "s",
                     sim.CurrentTime);
        }
        else
        {
            passenger.SetStatus(PS_WAITING_LEAVING);
            passenger.AbandonReason = "折返清客后无法换乘";
            sim.ConditionValues[COND_PLATFORM_CAPACITY] -= 1;
            sim.StationLeavingQueues[stationID].push_back(QueueEntry(passenger.PassengerID));
            DebugLog("折返换乘", "折返清客转入离站：列车ID="
                     + std::to_string(trainID) + "，站ID="
                     + std::to_string(stationID) + "，乘客ID="
                     + std::to_string(passenger.PassengerID)
                     + "，原因=" + passenger.AbandonReason, sim.CurrentTime);
        }
        ++cleared;
    }
    sim.TrainAlightingRecords.erase(trainID);
    if (!sim.StationLeavingQueues[stationID].empty())
        TriggerLeaveStationForStation(sim.CurrentTime, sim, stationID);
    DebugLog("折返换乘", "折返清客完成：列车ID=" + std::to_string(trainID)
             + "，站ID=" + std::to_string(stationID)
             + "，清客人数=" + std::to_string(cleared), sim.CurrentTime);
    return cleared;
}

inline void TrainArrive::Execute()
{
    if (g_Simulation == nullptr) { SetStatus(EVENT_CANCELLED); return; }
    Simulation& sim = *g_Simulation;
    const int currentTime = sim.CurrentTime;
    std::map<int, Train>::iterator it = sim.Trains.find(TrainID);
    if (it == sim.Trains.end())
    {
        DebugLog("列车异常", "到站事件取消：列车ID=" + std::to_string(TrainID)
                 + " 不存在，站ID=" + std::to_string(StationID), currentTime);
        SetStatus(EVENT_CANCELLED);
        return;
    }
    Train& train = it->second;
    Station* station = sim.GetStation(StationID);
    if (station == nullptr)
    {
        DebugLog("列车异常", "到站事件取消：站ID=" + std::to_string(StationID)
                 + " 不存在，列车ID=" + std::to_string(TrainID), currentTime);
        SetStatus(EVENT_CANCELLED);
        return;
    }
    DebugLog("列车到发", "列车到站事件开始：列车ID=" + std::to_string(TrainID)
             + "，站ID=" + std::to_string(StationID)
             + "，方向=" + std::to_string(train.Direction), currentTime);

    const TimetableStop* fixedStop = nullptr;
    if (sim.ScheduleMode == TRAIN_SCHEDULE_TIMETABLE)
    {
        fixedStop = GetTrainStop(sim, ServiceID, StopIndex);
        if (fixedStop == nullptr || fixedStop->StationID != StationID)
        {
            DebugLog("列车异常", "到站事件与时刻表不匹配：列车ID="
                     + std::to_string(TrainID)
                     + "，service_id=" + std::to_string(ServiceID)
                     + "，stop_index=" + std::to_string(StopIndex)
                     + "，station_id=" + std::to_string(StationID), currentTime);
            SetStatus(EVENT_CANCELLED);
            return;
        }
        train.ServiceID = ServiceID;
        train.StopIndex = StopIndex;
        PlannedArrivalTime = fixedStop->PlannedArrivalTime;
    }

    const std::pair<int, int> skipKey(TrainID, StationID);
    if ((fixedStop != nullptr && !fixedStop->bStop)
        || sim.SkippedTrainStops.find(skipKey) != sim.SkippedTrainStops.end())
    {
        const int nextStation = sim.TheLine.GetNextStationID(train.Direction, StationID);
        const int nextFieldID = nextStation >= 0
            ? sim.TheLine.GetFieldBetweenStations(StationID, nextStation) : -1;
        IField* nextField = sim.TheLine.GetField(nextFieldID);
        if (nextStation < 0 || nextField == nullptr || !nextField->CanEnterAt(currentTime))
        {
            DebugLog("列车资源", "跳站后区间不可用，延后到站事件：列车ID="
                     + std::to_string(TrainID) + "，当前站ID="
                     + std::to_string(StationID) + "，下一站ID="
                     + std::to_string(nextStation) + "，重试间隔="
                     + std::to_string(TRAIN_FIELD_RETRY_SECONDS) + "s",
                     currentTime);
            TrainArrive* retry = new TrainArrive(sim.NextEventUID++, TrainID, StationID);
            retry->PlannedArrivalTime = PlannedArrivalTime;
            retry->ServiceID = ServiceID;
            retry->StopIndex = StopIndex;
            SetEventExactTime(*retry, currentTime + TRAIN_FIELD_RETRY_SECONDS);
            sim.EnqueueEvent(retry);
            SetStatus(EVENT_COMPLETED);
            return;
        }
        if (train.PrevStationID > 0)
        {
            IField* incoming = sim.TheLine.GetField(
                sim.TheLine.GetFieldBetweenStations(train.PrevStationID, StationID));
            if (incoming != nullptr) incoming->EndOccupation(TrainID, currentTime);
        }
        ApplySkippedStopImpact(sim, TrainID, StationID,
                               PlannedArrivalTime >= 0 ? PlannedArrivalTime : currentTime);
        nextField->BeginOccupation(TrainID, currentTime);
        sim.TrainSets.AddMileage(TrainID, nextField->GetTrackLength());
        train.Status = TRAIN_RUNNING;
        train.PrevStationID = StationID;
        train.CurrentStationID = -1;
        train.NextStationID = nextStation;
        train.DepartTime = currentTime;
        train.ServiceID = ServiceID;
        train.StopIndex = StopIndex;
        EnsureStationMap(sim.StationMaps, StationID).SetDoorCorridorState(
            train.Direction > 0 ? 0 : 1, DOOR_CORRIDOR_BLOCKED);
        sim.SkippedTrainStops.erase(skipKey);
        const int runTime = sim.TheLine.GetRunTimeAt(nextFieldID, currentTime);
        int nextServiceID = -1;
        int nextStopIndex = -1;
        int plannedNextArrival = currentTime + runTime;
        int scheduledNextArrival = currentTime + runTime;
        if (fixedStop != nullptr)
        {
            const TimetableStop* nextFixedStop =
                GetTrainStop(sim, ServiceID, StopIndex + 1);
            if (nextFixedStop == nullptr || nextFixedStop->StationID != nextStation)
            {
                DebugLog("列车异常", "计划越站后下一站与时刻表不匹配：列车ID="
                         + std::to_string(TrainID)
                         + "，service_id=" + std::to_string(ServiceID)
                         + "，stop_index=" + std::to_string(StopIndex + 1), currentTime);
                SetStatus(EVENT_CANCELLED);
                return;
            }
            nextServiceID = ServiceID;
            nextStopIndex = StopIndex + 1;
            plannedNextArrival = nextFixedStop->PlannedArrivalTime;
            scheduledNextArrival = GetControlledArrivalTime(
                plannedNextArrival, currentTime, runTime);
        }
        ScheduleTrainArrive(sim, TrainID, nextStation, scheduledNextArrival,
                            plannedNextArrival, nextServiceID, nextStopIndex);
        DebugLog("列车到发", "列车ID=" + std::to_string(TrainID)
                 + " 完成跳站并进入区间，下一站=" + std::to_string(nextStation), currentTime);
        SetStatus(EVENT_COMPLETED);
        return;
    }

    int platformIndex = station->AcquirePlatform(TrainID, train.Direction);
    if (platformIndex < 0)
    {
        DebugLog("列车资源", "到站股道申请失败：列车ID=" + std::to_string(TrainID)
                 + "，站ID=" + std::to_string(StationID)
                 + "，重试间隔=" + std::to_string(TRAIN_PLATFORM_RETRY_SECONDS) + "s",
                 currentTime);
        TrainArrive* retry = new TrainArrive(sim.NextEventUID++, TrainID, StationID);
        retry->PlannedArrivalTime = PlannedArrivalTime;
        retry->ServiceID = ServiceID;
        retry->StopIndex = StopIndex;
        SetEventExactTime(*retry, currentTime + TRAIN_PLATFORM_RETRY_SECONDS);
        sim.EnqueueEvent(retry);
        SetStatus(EVENT_COMPLETED);
        return;
    }

    if (train.PrevStationID > 0)
    {
        const int fieldID = sim.TheLine.GetFieldBetweenStations(train.PrevStationID, StationID);
        IField* field = sim.TheLine.GetField(fieldID);
        if (field != nullptr) field->EndOccupation(TrainID, currentTime);
    }
    DebugLog("列车资源", "到站资源获取：列车ID=" + std::to_string(TrainID)
             + "，站ID=" + std::to_string(StationID)
             + "，股道=" + std::to_string(platformIndex)
             + "，释放上一区间=" + std::to_string(train.PrevStationID), currentTime);

    train.Status = TRAIN_AT_STATION;
    train.CurrentStationID = StationID;
    train.ArriveTime = currentTime;
    sim.TrainSets.MarkInService(TrainID, currentTime, train.Direction);
    const int dwell = (fixedStop != nullptr)
        ? fixedStop->MinDwell
        : GetPlannedDwell(sim, StationID, train.Direction, TrainID);
    const int plannedArrival = (fixedStop != nullptr)
        ? fixedStop->PlannedArrivalTime
        : ((PlannedArrivalTime >= 0) ? PlannedArrivalTime : currentTime);
    const int plannedDeparture = (fixedStop != nullptr)
        ? fixedStop->PlannedDepartureTime
        : (plannedArrival + dwell);
    const int scheduledDeparture = (fixedStop != nullptr)
        ? std::max(plannedDeparture, currentTime + fixedStop->MinDwell)
        : (currentTime + dwell);
    train.DepartTime = scheduledDeparture;
    sim.StopInfos.CreateOrGet(TrainID, StationID, train.Direction,
                              plannedArrival, plannedDeparture,
                              sim.GetTrainType(TrainID), sim.GetTrainSetID(TrainID));
    sim.StopInfos.MarkArrived(TrainID, StationID, train.Direction,
                              currentTime, platformIndex, dwell);
    if (fixedStop != nullptr)
        sim.TheLine.RecordTrainArrivalDelay(currentTime - plannedArrival);
    DebugLog("列车到发", "列车ID=" + std::to_string(TrainID)
             + " 停靠站" + std::to_string(StationID)
             + "，计划停站=" + std::to_string(plannedDeparture - plannedArrival)
             + "s，计划离站=" + std::to_string(plannedDeparture), currentTime);

    const int nextStation = sim.TheLine.GetNextStationID(train.Direction, StationID);
    std::map<int, std::map<int, std::vector<int> > >::iterator records =
        sim.TrainAlightingRecords.find(TrainID);
    if (records != sim.TrainAlightingRecords.end())
    {
        std::map<int, std::vector<int> >::iterator atStation = records->second.find(StationID);
        if (atStation != records->second.end() && !atStation->second.empty())
        {
            for (size_t i = 0; i < atStation->second.size(); ++i)
                sim.StationAlightingQueues[StationID].push_back(QueueEntry(atStation->second[i]));
            records->second.erase(atStation);
        }
        if (nextStation < 0 && !records->second.empty())
        {
            for (std::map<int, std::vector<int> >::iterator r = records->second.begin();
                 r != records->second.end(); ++r)
                for (size_t i = 0; i < r->second.size(); ++i)
                    sim.StationAlightingQueues[StationID].push_back(QueueEntry(r->second[i]));
            records->second.clear();
        }
    }

    const int side = (train.Direction > 0) ? 0 : 1;
    if (!sim.StationAlightingQueues[StationID].empty())
    {
        EnsureStationMap(sim.StationMaps, StationID).SetDoorCorridorState(
            side, DOOR_CORRIDOR_ALIGHTING);
        TriggerAlightingForStation(currentTime, sim, StationID, TrainID);
        DebugLog("列车到发", "列车ID=" + std::to_string(TrainID)
                 + " 在站" + std::to_string(StationID)
                 + " 启动下车处理，队列="
                 + std::to_string(sim.StationAlightingQueues[StationID].size()), currentTime);
    }
    else
    {
        EnsureStationMap(sim.StationMaps, StationID).SetDoorCorridorState(
            side, DOOR_CORRIDOR_BOARDING);
    }

    if (nextStation >= 0)
    {
        TriggerBoardingForStation(currentTime, sim, StationID, TrainID);
    }

    if (nextStation < 0 && sim.ScheduleMode != TRAIN_SCHEDULE_TIMETABLE
        && sim.TheLine.GetTurnbackEnabled() && station->CanTurnback())
    {
        station->BeginTurnback(TrainID, currentTime);
        station->RegisterTurnbackTrain(TrainID, TB_ARRIVED);
        TurnbackBeginEvent* event = new TurnbackBeginEvent(
            sim.NextEventUID++, TrainID, StationID);
        event->StartedAt = currentTime;
        SetEventExactTime(*event, currentTime);
        sim.EnqueueEvent(event);
        DebugLog("折返换乘", "终点站触发折返：列车ID=" + std::to_string(TrainID)
                 + "，站ID=" + std::to_string(StationID), currentTime);
    }

    ScheduleTrainDepart(sim, TrainID, StationID, scheduledDeparture,
                        plannedDeparture, ServiceID, StopIndex);
    DebugLog("列车到发", "已安排离站：列车ID=" + std::to_string(TrainID)
             + "，站ID=" + std::to_string(StationID)
             + "，计划=" + std::to_string(plannedDeparture)
             + "，实际排定=" + std::to_string(scheduledDeparture), currentTime);
    SetStatus(EVENT_COMPLETED);
}

inline void TurnbackBeginEvent::Execute()
{
    if (g_Simulation == nullptr) { SetStatus(EVENT_CANCELLED); return; }
    Simulation& sim = *g_Simulation;
    Station* station = sim.GetStation(StationID);
    Train* train = sim.GetTrain(TrainID);
    if (station == nullptr || train == nullptr)
    {
        if (station != nullptr) station->FailTurnback(TrainID, "列车或车站缺失", sim.CurrentTime);
        DebugLog("列车异常", "折返开始事件取消：列车ID=" + std::to_string(TrainID)
                 + "，站ID=" + std::to_string(StationID)
                 + "，列车是否存在=" + std::string(train != nullptr ? "是" : "否")
                 + "，车站是否存在=" + std::string(station != nullptr ? "是" : "否"),
                 sim.CurrentTime);
        SetStatus(EVENT_CANCELLED);
        return;
    }
    if (station->AcquireStablingTrack(TrainID) < 0)
    {
        DebugLog("折返换乘", "折返线申请失败：列车ID=" + std::to_string(TrainID)
                 + "，站ID=" + std::to_string(StationID)
                 + "，占用=" + std::to_string(station->GetOccupiedStablingTrackCount())
                 + "/" + std::to_string(station->GetStablingTrackCount()), sim.CurrentTime);
        if (sim.CurrentTime - StartedAt > std::max(60, station->GetTurnbackTime() * 3))
        {
            station->FailTurnback(TrainID, "折返线等待超时", sim.CurrentTime);
            DebugLog("列车异常", "折返线等待超时：列车ID=" + std::to_string(TrainID)
                     + "，站ID=" + std::to_string(StationID)
                     + "，等待=" + std::to_string(sim.CurrentTime - StartedAt)
                     + "s", sim.CurrentTime);
            SetStatus(EVENT_COMPLETED);
            return;
        }
        TurnbackBeginEvent* retry = new TurnbackBeginEvent(
            sim.NextEventUID++, TrainID, StationID);
        retry->StartedAt = StartedAt;
        SetEventExactTime(*retry, sim.CurrentTime + 5);
        sim.EnqueueEvent(retry);
        SetStatus(EVENT_COMPLETED);
        return;
    }

    sim.ConditionValues[GetTurnbackCond(StationID)] =
        station->RecomputeAvailableStablingTracks();
    station->SetTurnbackState(TB_CLEARING, sim.CurrentTime);
    station->UpdateTurnbackTrainState(TrainID, TB_CLEARING);
    sim.TrainSets.MarkTurnback(TrainID, sim.CurrentTime);
    const int cleared = ClearTrainPassengersForTurnback(sim, TrainID, StationID);
    station->ReleasePlatform(TrainID);
    station->SetTurnbackState(TB_ENTERING_LINE, sim.CurrentTime);
    station->UpdateTurnbackTrainState(TrainID, TB_ENTERING_LINE);
    train->DepartTime = sim.CurrentTime + station->GetTurnbackTime();

    TurnbackEndEvent* end = new TurnbackEndEvent(sim.NextEventUID++, TrainID, StationID);
    SetEventExactTime(*end, sim.CurrentTime + station->GetTurnbackTime());
    sim.EnqueueEvent(end);
    DebugLog("折返换乘", "折返开始：列车ID=" + std::to_string(TrainID)
             + "，站ID=" + std::to_string(StationID)
             + "，清客=" + std::to_string(cleared)
             + "，折返时分=" + std::to_string(station->GetTurnbackTime()) + "s",
             sim.CurrentTime);
    SetStatus(EVENT_COMPLETED);
}

inline void TurnbackEndEvent::Execute()
{
    if (g_Simulation == nullptr) { SetStatus(EVENT_CANCELLED); return; }
    Simulation& sim = *g_Simulation;
    Station* station = sim.GetStation(StationID);
    Train* train = sim.GetTrain(TrainID);
    if (station == nullptr || train == nullptr)
    {
        if (station != nullptr)
        {
            station->ReleaseStablingTrack(TrainID);
            station->UnregisterTurnbackTrain(TrainID);
            sim.ConditionValues[GetTurnbackCond(StationID)] =
                station->RecomputeAvailableStablingTracks();
        }
        DebugLog("列车异常", "折返结束事件取消：列车ID=" + std::to_string(TrainID)
                 + "，站ID=" + std::to_string(StationID)
                 + "，列车是否存在=" + std::string(train != nullptr ? "是" : "否")
                 + "，车站是否存在=" + std::string(station != nullptr ? "是" : "否"),
                 sim.CurrentTime);
        SetStatus(EVENT_CANCELLED);
        return;
    }

    station->SetTurnbackState(TB_CHANGING_END, sim.CurrentTime);
    station->UpdateTurnbackTrainState(TrainID, TB_CHANGING_END);
    const int newDirection = -train->Direction;
    if (station->AcquirePlatformForDirection(TrainID, newDirection) < 0)
    {
        DebugLog("折返换乘", "反向站台不可用：列车ID=" + std::to_string(TrainID)
                 + "，站ID=" + std::to_string(StationID)
                 + "，目标方向=" + std::to_string(newDirection), sim.CurrentTime);
        TurnbackEndEvent* retry = new TurnbackEndEvent(sim.NextEventUID++, TrainID, StationID);
        SetEventExactTime(*retry, sim.CurrentTime + 5);
        sim.EnqueueEvent(retry);
        SetStatus(EVENT_COMPLETED);
        return;
    }

    const int oldDirection = train->Direction;
    train->Direction = newDirection;
    train->CurrentStationID = StationID;
    train->NextStationID = sim.TheLine.GetNextStationID(newDirection, StationID);
    train->PrevStationID = -1;
    train->Status = TRAIN_AT_STATION;
    train->ArriveTime = sim.CurrentTime;
    train->DepartTime = sim.CurrentTime;

    station->ReleaseStablingTrack(TrainID);
    station->UnregisterTurnbackTrain(TrainID);
    station->ReleaseStoppingTrain(oldDirection);
    station->RegisterStoppingTrain(TrainID, newDirection);
    station->SetTurnbackState(TB_COMPLETED, sim.CurrentTime);
    sim.ConditionValues[GetTurnbackCond(StationID)] =
        station->RecomputeAvailableStablingTracks();
    sim.TrainSets.FinishTurnback(TrainID, sim.CurrentTime, newDirection);

    ScheduleReverseTripEvents(sim, TrainID, StationID);
    DebugLog("折返换乘", "折返完成：列车ID=" + std::to_string(TrainID)
             + "，站ID=" + std::to_string(StationID)
             + "，方向=" + std::to_string(oldDirection) + "->"
             + std::to_string(newDirection), sim.CurrentTime);
    SetStatus(EVENT_COMPLETED);
}

inline void TrainDepart::Execute()
{
    if (g_Simulation == nullptr) { SetStatus(EVENT_CANCELLED); return; }
    Simulation& sim = *g_Simulation;
    const int currentTime = sim.CurrentTime;
    std::map<int, Train>::iterator it = sim.Trains.find(TrainID);
    if (it == sim.Trains.end())
    {
        DebugLog("列车异常", "离站事件取消：列车ID=" + std::to_string(TrainID)
                 + " 不存在，站ID=" + std::to_string(StationID), currentTime);
        SetStatus(EVENT_CANCELLED);
        return;
    }
    Train& train = it->second;
    Station* station = sim.GetStation(StationID);
    if (station == nullptr)
    {
        DebugLog("列车异常", "离站事件取消：站ID=" + std::to_string(StationID)
                 + " 不存在，列车ID=" + std::to_string(TrainID), currentTime);
        SetStatus(EVENT_CANCELLED);
        return;
    }

    if (sim.ScheduleMode == TRAIN_SCHEDULE_TIMETABLE)
    {
        const TimetableStop* fixedStop = GetTrainStop(sim, ServiceID, StopIndex);
        if (fixedStop == nullptr || fixedStop->StationID != StationID)
        {
            DebugLog("列车异常", "离站事件与时刻表不匹配：列车ID="
                     + std::to_string(TrainID)
                     + "，service_id=" + std::to_string(ServiceID)
                     + "，stop_index=" + std::to_string(StopIndex)
                     + "，station_id=" + std::to_string(StationID), currentTime);
            SetStatus(EVENT_CANCELLED);
            return;
        }
        PlannedDepartureTime = fixedStop->PlannedDepartureTime;
        if (currentTime < PlannedDepartureTime)
        {
            TrainDepart* retry = new TrainDepart(
                sim.NextEventUID++, TrainID, StationID);
            retry->PlannedDepartureTime = PlannedDepartureTime;
            retry->ServiceID = ServiceID;
            retry->StopIndex = StopIndex;
            SetEventExactTime(*retry, PlannedDepartureTime);
            sim.EnqueueEvent(retry);
            train.DepartTime = PlannedDepartureTime;
            SetStatus(EVENT_COMPLETED);
            return;
        }
    }

    int pendingTransitions = 0;
    for (std::map<int, Passenger>::const_iterator p = sim.Passengers.begin();
         p != sim.Passengers.end(); ++p)
        if (p->second.TrainID == TrainID
            && (p->second.Status == PS_BOARDING || p->second.Status == PS_ALIGHTING))
            ++pendingTransitions;
    if (pendingTransitions > 0 || HasQueuedAlightingForTrain(sim, StationID, TrainID))
    {
        DebugLog("列车到发", "离站延后：列车ID=" + std::to_string(TrainID)
                 + "，站ID=" + std::to_string(StationID)
                 + "，未完成状态转移=" + std::to_string(pendingTransitions)
                 + "，下车队列=" + std::to_string(
                       sim.StationAlightingQueues[StationID].size()), currentTime);
        TrainDepart* retry = new TrainDepart(sim.NextEventUID++, TrainID, StationID);
        retry->PlannedDepartureTime = PlannedDepartureTime;
        retry->ServiceID = ServiceID;
        retry->StopIndex = StopIndex;
        SetEventExactTime(*retry, currentTime + 1);
        sim.EnqueueEvent(retry);
        train.DepartTime = currentTime + 1;
        SetStatus(EVENT_COMPLETED);
        return;
    }

    if (station->IsTurnbackInProgressFor(TrainID))
    {
        DebugLog("折返换乘", "列车处于折返作业，抑制终点站离站：列车ID="
                 + std::to_string(TrainID) + "，站ID=" + std::to_string(StationID),
                 currentTime);
        SetStatus(EVENT_COMPLETED);
        return;
    }

    const int nextStation = sim.TheLine.GetNextStationID(train.Direction, StationID);
    if (nextStation < 0)
    {
        const int doorSide = (train.Direction > 0) ? 0 : 1;
        sim.StopInfos.MarkDeparted(TrainID, StationID, train.Direction, currentTime);
        if (PlannedDepartureTime >= 0)
            sim.TheLine.RecordTrainDepartureDelay(currentTime - PlannedDepartureTime);
        sim.ReleaseTrainResources(TrainID);
        sim.Trains.erase(TrainID);
        if (sim.ScheduleMode == TRAIN_SCHEDULE_TIMETABLE)
            sim.CompletedServiceCount++;
        DebugLog("列车到发", "列车到达终点并销毁：列车ID=" + std::to_string(TrainID)
                 + "，站ID=" + std::to_string(StationID), currentTime);
        EnsureStationMap(sim.StationMaps, StationID).SetDoorCorridorState(
            doorSide, DOOR_CORRIDOR_BLOCKED);
        SetStatus(EVENT_COMPLETED);
        return;
    }

    const int fieldID = sim.TheLine.GetFieldBetweenStations(StationID, nextStation);
    IField* field = sim.TheLine.GetField(fieldID);
    if (field == nullptr || !field->CanEnterAt(currentTime))
    {
        DebugLog("列车资源", "区间不可用，列车保留站台股道：列车ID=" + std::to_string(TrainID)
                 + "，站ID=" + std::to_string(StationID)
                 + "，目标站ID=" + std::to_string(nextStation)
                 + "，区间ID=" + std::to_string(fieldID)
                 + "，重试间隔=" + std::to_string(TRAIN_FIELD_RETRY_SECONDS) + "s",
                 currentTime);
        TrainDepart* retry = new TrainDepart(sim.NextEventUID++, TrainID, StationID);
        retry->PlannedDepartureTime = PlannedDepartureTime;
        retry->ServiceID = ServiceID;
        retry->StopIndex = StopIndex;
        SetEventExactTime(*retry, currentTime + TRAIN_FIELD_RETRY_SECONDS);
        sim.EnqueueEvent(retry);
        train.DepartTime = currentTime + TRAIN_FIELD_RETRY_SECONDS;
        SetStatus(EVENT_COMPLETED);
        return;
    }

    field->BeginOccupation(TrainID, currentTime);
    sim.TrainSets.AddMileage(TrainID, field->GetTrackLength());
    station->ReleasePlatform(TrainID);
    train.Status = TRAIN_RUNNING;
    train.DepartTime = currentTime;
    train.CurrentStationID = -1;
    train.NextStationID = nextStation;
    train.PrevStationID = StationID;
    sim.StopInfos.MarkDeparted(TrainID, StationID, train.Direction, currentTime);
    if (PlannedDepartureTime >= 0)
        sim.TheLine.RecordTrainDepartureDelay(currentTime - PlannedDepartureTime);
    EnsureStationMap(sim.StationMaps, StationID).SetDoorCorridorState(
        train.Direction > 0 ? 0 : 1, DOOR_CORRIDOR_BLOCKED);
    DebugLog("列车资源", "离站资源交接：列车ID=" + std::to_string(TrainID)
             + "，释放站ID=" + std::to_string(StationID)
             + "，占用区间ID=" + std::to_string(fieldID), currentTime);

    const int runTime = sim.TheLine.GetRunTimeAt(fieldID, currentTime);
    int plannedArrival = (PlannedDepartureTime >= 0 ? PlannedDepartureTime : currentTime)
        + runTime;
    int scheduledArrival = currentTime + runTime;
    int nextServiceID = -1;
    int nextStopIndex = -1;
    if (sim.ScheduleMode == TRAIN_SCHEDULE_TIMETABLE)
    {
        const TimetableStop* nextFixedStop =
            GetTrainStop(sim, ServiceID, StopIndex + 1);
        if (nextFixedStop == nullptr || nextFixedStop->StationID != nextStation)
        {
            DebugLog("列车异常", "离站后下一站与时刻表不匹配：列车ID="
                     + std::to_string(TrainID)
                     + "，service_id=" + std::to_string(ServiceID)
                     + "，stop_index=" + std::to_string(StopIndex + 1), currentTime);
            SetStatus(EVENT_CANCELLED);
            return;
        }
        plannedArrival = nextFixedStop->PlannedArrivalTime;
        scheduledArrival = GetControlledArrivalTime(
            plannedArrival, currentTime, runTime);
        nextServiceID = ServiceID;
        nextStopIndex = StopIndex + 1;
    }
    ScheduleTrainArrive(sim, TrainID, nextStation, scheduledArrival,
                        plannedArrival, nextServiceID, nextStopIndex);
    DebugLog("列车到发", "列车ID=" + std::to_string(TrainID)
             + " 进入区间 " + std::to_string(fieldID)
             + "，预计到站=" + std::to_string(scheduledArrival)
             + "s，下一站=" + std::to_string(nextStation), currentTime);
    SetStatus(EVENT_COMPLETED);
}

inline void ScheduleTrainArrive(Simulation& sim, int trainID, int stationID,
                                int arriveTime, int plannedArrivalTime,
                                int serviceID, int stopIndex)
{
    TrainArrive* event = new TrainArrive(sim.NextEventUID++, trainID, stationID);
    event->PlannedArrivalTime = plannedArrivalTime;
    event->ServiceID = serviceID;
    event->StopIndex = stopIndex;
    SetEventExactTime(*event, arriveTime);
    sim.EnqueueEvent(event);
    DebugLog("列车到发", "调度到站事件：列车ID=" + std::to_string(trainID)
             + "，站ID=" + std::to_string(stationID)
             + "，计划到达=" + std::to_string(plannedArrivalTime)
             + "，实际入队=" + std::to_string(arriveTime), sim.CurrentTime);
}

inline void ScheduleTrainDepart(Simulation& sim, int trainID, int stationID,
                                int departTime, int plannedDepartureTime,
                                int serviceID, int stopIndex)
{
    TrainDepart* event = new TrainDepart(sim.NextEventUID++, trainID, stationID);
    event->PlannedDepartureTime = plannedDepartureTime;
    event->ServiceID = serviceID;
    event->StopIndex = stopIndex;
    SetEventExactTime(*event, departTime);
    sim.EnqueueEvent(event);
    DebugLog("列车到发", "调度离站事件：列车ID=" + std::to_string(trainID)
             + "，站ID=" + std::to_string(stationID)
             + "，计划离站=" + std::to_string(plannedDepartureTime)
             + "，实际入队=" + std::to_string(departTime), sim.CurrentTime);
}

inline void TrainStartEvent::Execute()
{
    if (g_Simulation == nullptr) { SetStatus(EVENT_CANCELLED); return; }
    Simulation& sim = *g_Simulation;
    const TimetableService* service = sim.Timetable.FindService(ServiceID);
    if (service == nullptr || service->Stops.empty())
    {
        DebugLog("列车异常", "列车开始事件取消：时刻表乘务不存在，service_id="
                 + std::to_string(ServiceID), sim.CurrentTime);
        SetStatus(EVENT_CANCELLED);
        return;
    }

    const TimetableStop& first = service->Stops[0];
    const int trainID = sim.NextTrainID++;
    Train train;
    train.TrainID = trainID;
    train.Direction = service->Direction;
    train.CurrentStationID = -1;
    train.NextStationID = first.StationID;
    train.PrevStationID = -1;
    train.Status = TRAIN_RUNNING;
    train.ArriveTime = -1;
    train.DepartTime = -1;
    train.ServiceID = ServiceID;
    train.StopIndex = 0;
    sim.Trains[trainID] = train;
    sim.StartedServiceCount++;
    sim.TheLine.RegisterOnlineTrain(trainID);
    sim.TrainSets.AcquireForTrain(trainID, 0, first.StationID, sim.CurrentTime);
    sim.ConditionValues[GetTrainCapacityCond(trainID)] = sim.GetTrainCapacity(trainID);
    // [patch yyf_backend] P3：逐车厢容量/门容量条件按运行期编组车厢数铺（默认 4 → 与上游一致）
    for (int car = 0; car < yyf_patch::TrainCars(); ++car)
    {
        sim.ConditionValues[GetCarCapacityCond(trainID, car)] =
            sim.GetTrainCapacity(trainID) / yyf_patch::TrainCars();
        sim.ConditionValues[GetDoorClearCond(trainID, car)] = COND_DOOR_CLEAR_SUM;
    }
    ScheduleTrainArrive(sim, trainID, first.StationID,
                        first.PlannedArrivalTime, first.PlannedArrivalTime,
                        ServiceID, 0);
    DebugLog("列车初始化", "固定时刻表乘务启动：service_id="
             + std::to_string(ServiceID)
             + "，train_no=" + service->TrainNo
             + "，列车ID=" + std::to_string(trainID)
             + "，首站=" + std::to_string(first.StationID)
             + "，计划到站=" + std::to_string(first.PlannedArrivalTime),
             sim.CurrentTime);
    SetStatus(EVENT_COMPLETED);
}

inline void ScheduleReverseTripEvents(Simulation& sim, int trainID, int stationID)
{
    Train* train = sim.GetTrain(trainID);
    if (train == nullptr) return;
    const int dwell = GetPlannedDwell(sim, stationID, train->Direction, trainID);
    sim.StopInfos.CreateOrGet(trainID, stationID, train->Direction,
                              sim.CurrentTime, sim.CurrentTime + dwell,
                              sim.GetTrainType(trainID), sim.GetTrainSetID(trainID));
    ScheduleTrainDepart(sim, trainID, stationID, sim.CurrentTime + dwell,
                        sim.CurrentTime + dwell);
    DebugLog("折返换乘", "反向排班完成：列车ID=" + std::to_string(trainID)
             + "，站ID=" + std::to_string(stationID)
             + "，方向=" + std::to_string(train->Direction)
             + "，离站时刻=" + std::to_string(sim.CurrentTime + dwell), sim.CurrentTime);
}

inline void GenerateTrainTimetable(Simulation& sim)
{
    DebugLog("列车初始化", "开始生成动态列车时刻表：折返开关="
             + std::string(sim.TheLine.GetTurnbackEnabled() ? "开" : "关"),
             sim.CurrentTime);
    for (int stationID = 1; stationID <= sim.TheLine.GetStationCount(); ++stationID)
    {
        sim.ConditionValues[GetEntranceGateCond(stationID)] = COND_ENTRANCE_GATE_SUM;
        sim.ConditionValues[GetExitGateCond(stationID)] = COND_EXIT_GATE_SUM;
    }
    if (sim.ScheduleMode == TRAIN_SCHEDULE_TIMETABLE)
    {
        const std::vector<TimetableService>& services = sim.Timetable.GetServices();
        DebugLog("列车初始化", "固定时刻表就绪：服务数="
                 + std::to_string(services.size())
                 + "，将在 Tick 中按计划时刻消费", 0);
        return;
    }
    for (int direction = DIRECTION_UP; direction >= DIRECTION_DOWN; direction -= 2)
    {
        const int origin = sim.TheLine.GetFirstStationID(direction);
        if (origin < 0)
        {
            DebugLog("列车初始化", "跳过方向排班：方向=" + std::to_string(direction)
                     + " 无首站", sim.CurrentTime);
            continue;
        }
        const int firstTime = std::max(0, sim.TheLine.GetFirstTrainTime(direction));
        if (firstTime > sim.SimulationTime)
        {
            DebugLog("列车初始化", "跳过方向排班：方向=" + std::to_string(direction)
                     + "，首班=" + std::to_string(firstTime)
                     + "s 晚于仿真结束=" + std::to_string(sim.SimulationTime) + "s",
                     sim.CurrentTime);
            continue;
        }
        const int lastTime = sim.TheLine.GetLastTrainTime(direction);
        int serviceLimit = TRAIN_MAX_SERVICES;
        if (sim.TheLine.GetTurnbackEnabled())
        {
            const int headway = std::max(1, sim.TheLine.GetHeadwayAt(firstTime));
            int tripTime = 0;
            int stationID = origin;
            while (stationID >= 0)
            {
                const int next = sim.TheLine.GetNextStationID(direction, stationID);
                if (next < 0) break;
                tripTime += sim.TheLine.GetRunTimeAt(
                    sim.TheLine.GetFieldBetweenStations(stationID, next), firstTime);
                tripTime += GetPlannedDwell(sim, next, direction);
                stationID = next;
            }
            int maxTurnback = sim.TheLine.DefaultTurnbackTime;
            for (std::map<int, Station>::const_iterator it = sim.Stations.begin();
                 it != sim.Stations.end(); ++it)
                maxTurnback = std::max(maxTurnback, it->second.GetTurnbackTime());
            serviceLimit = std::max(2, (tripTime + maxTurnback + headway - 1) / headway);
        }

        int serviceTime = firstTime;
        for (int service = 0; service < serviceLimit && serviceTime <= sim.SimulationTime;
             ++service)
        {
            if (lastTime > 0 && serviceTime > lastTime) break;
            const int trainID = sim.NextTrainID++;
            Train train;
            train.TrainID = trainID;
            train.Direction = direction;
            train.CurrentStationID = -1;
            train.NextStationID = origin;
            train.PrevStationID = -1;
            train.Status = TRAIN_RUNNING;
            train.ArriveTime = -1;
            train.DepartTime = -1;
            sim.Trains[trainID] = train;
            sim.TheLine.RegisterOnlineTrain(trainID);
            sim.TrainSets.AcquireForTrain(trainID, 0, origin, serviceTime);
            sim.ConditionValues[GetTrainCapacityCond(trainID)] = sim.GetTrainCapacity(trainID);
            // [patch yyf_backend] P3：逐车厢条件按运行期编组车厢数铺（默认 4 → 与上游一致）
            for (int car = 0; car < yyf_patch::TrainCars(); ++car)
            {
                sim.ConditionValues[GetCarCapacityCond(trainID, car)] =
                    sim.GetTrainCapacity(trainID) / yyf_patch::TrainCars();
                sim.ConditionValues[GetDoorClearCond(trainID, car)] = COND_DOOR_CLEAR_SUM;
            }
            ScheduleTrainArrive(sim, trainID, origin, serviceTime, serviceTime);
            DebugLog("列车初始化", "创建列车：ID=" + std::to_string(trainID)
                     + "，方向=" + std::to_string(direction)
                     + "，首站=" + std::to_string(origin)
                     + "，计划发车=" + std::to_string(serviceTime), 0);
            const int headway = std::max(1, sim.TheLine.GetHeadwayAt(serviceTime));
            serviceTime += headway;
        }
    }
    DebugLog("列车初始化", "动态时刻表生成完成：在线列车=" + std::to_string(sim.Trains.size())
             + "，首站事件=" + std::to_string(sim.EventQueue.GetEventCount()), 0);
}

inline void TrainGeneration(int currentTime, Simulation& sim)
{
    if (sim.ScheduleMode != TRAIN_SCHEDULE_TIMETABLE) return;

    std::vector<const TimetableService*> dueServices;
    sim.Timetable.ConsumeDueServices(currentTime, dueServices);
    for (size_t i = 0; i < dueServices.size(); ++i)
    {
        TrainStartEvent* event = new TrainStartEvent(
            sim.NextEventUID++, dueServices[i]->ServiceID);
        SetEventExactTime(*event, currentTime);
        sim.EnqueueEvent(event);
        DebugLog("列车初始化", "消费到期乘务：service_id="
                 + std::to_string(dueServices[i]->ServiceID)
                 + "，计划首站="
                 + std::to_string(dueServices[i]->Stops[0].PlannedArrivalTime)
                 + "，当前时刻=" + std::to_string(currentTime),
                 currentTime);
    }
}

#endif // TRAINMODEL_H
