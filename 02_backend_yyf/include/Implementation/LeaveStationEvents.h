#ifndef LEAVESTATIONEVENTS_H
#define LEAVESTATIONEVENTS_H

#include "../Common/Common.h"
#include "../Common/EventNode.h"
#include "../Common/Passenger.h"
#include "StateTransitionEvents.h"

// 声明全局仿真指针（需在 main.cpp 中定义）
extern Simulation* g_Simulation;

// 事件33：离站处理事件 (LeaveStationProcessing) [-1-瞬时事件]
// 仿照事件26（AlightingProcessing）的下车流程实现：
// 从站台离站队列（StationLeavingQueues）中按FIFO依次处理独立乘客，
// 检查出站闸机（GetExitGateCond，站台独立，仿照进站闸机）资源，
// 为每位乘客创建状态转移开始事件（事件44，PS_WAITING_LEAVING -> PS_LEAVING），
// 按 DEFAULT_LEAVE_STATION_TIME（默认1秒）模拟通过出站闸机耗时后完成离站。
// TODO(自调度)：本事件末尾的"new 自身 + 1s 重排"应移交 EventQueue 统一处理（见 EventQueue.h 的待办说明）。
class LeaveStationProcessing : public EventNode {
public:
    LeaveStationProcessing() : EventNode(), StationID(0) {}
    LeaveStationProcessing(int eventID, int stationID)
        : EventNode(eventID, 0, EVENT_ATOMIC, PRIORITY_LOWEST), StationID(stationID) {
            SetEventID(33);
        }

    int StationID;              // 车站ID

    void Execute() override
    {
        if (g_Simulation == nullptr) {
            SetStatus(EVENT_CANCELLED);
            return;
        }
        Simulation& sim = *g_Simulation;
        int currentTime = sim.CurrentTime;

        // 移除当前正在执行的事件33的时间戳记录，允许后续重新调度
        auto& scheduledTimestamps = sim.LeaveScheduleMap[StationID];
        scheduledTimestamps.erase(currentTime);

        auto it = sim.StationLeavingQueues.find(StationID);
        if (it == sim.StationLeavingQueues.end() || it->second.empty()) {
            // 离站队列为空，不调度自身
            DebugLog("离站处理", "站台" + std::to_string(StationID) + " 离站队列为空，不再调度", currentTime);
            SetStatus(EVENT_COMPLETED);
            return;
        }

        std::vector<QueueEntry>& queue = it->second;

        // 检查出站闸机资源（每个站台的出站闸机独立，惰性初始化，仿照进站闸机）
        int exitGateCondID = GetExitGateCond(StationID);
        if (sim.ConditionValues.find(exitGateCondID) == sim.ConditionValues.end()) {
            sim.ConditionValues[exitGateCondID] = COND_EXIT_GATE_SUM;
        }
        int exitGateAvail = sim.ConditionValues[exitGateCondID];

        if (exitGateAvail <= 0) {
            // 资源不足，调度自身下一秒重试

            //  检查是否已有相同站台相同时间戳的事件33在队列中等待，避免重复调度
            DebugLog("离站处理", "站台" + std::to_string(StationID) + " 资源不足 (出站闸机=" +
                    std::to_string(exitGateAvail) + ")，1秒后重试", currentTime);
            if (sim.LeaveScheduleMap[StationID].count(currentTime + 1) > 0) {
                DebugLog("离站处理", "站台" + std::to_string(StationID) + " 已有事件33在时间戳 " +
                        std::to_string(currentTime + 1) + " 调度，跳过重调度", currentTime);
            }
            else
            {
                LeaveStationProcessing* nextEvent = new LeaveStationProcessing(sim.NextEventUID++, StationID);
                nextEvent->EventCategory = CATEGORY_NORMAL;
                nextEvent->Status = EVENT_PENDING;
                nextEvent->Constraint.EarliestTime = currentTime + 1;
                nextEvent->Constraint.LatestTime = currentTime + 1;
                nextEvent->Constraint.TimeArrangementReq = currentTime + 1;
                nextEvent->Timestamp = currentTime + 1;
                nextEvent->PreconditionID = this->PreconditionID;
                nextEvent->Priority = PRIORITY_LOWEST;   // 离站处理须在状态转移（事件44/45）之后执行
                sim.EnqueueEventLogged(nextEvent, "事件33 离站处理重调度");
                // 记录新调度的事件33时间戳
                scheduledTimestamps.insert(currentTime + 1);
                SetStatus(EVENT_COMPLETED);
            }
            return;
        }

        int processedCount = 0; // 成功处理的人数（本次离站乘客数）

        while (processedCount < exitGateAvail && !queue.empty())
        {
            QueueEntry entry = queue.front();
            queue.erase(queue.begin());

            int passengerID = entry.ID;
            auto pIt = sim.Passengers.find(passengerID);
            if (pIt == sim.Passengers.end()) {
                // 查找失败：离站队列条目的乘客不存在，移除并继续处理下一个
                DebugLog("错误", "离站处理查找失败: 站台" + std::to_string(StationID) +
                         " 离站队列乘客ID=" + std::to_string(passengerID) +
                         " 在乘客表中不存在，移除该条目", currentTime);
                continue;
            }
            if (pIt->second.Status != PS_WAITING_LEAVING) {
                // 状态不符：已不在离站队列中状态，移除并继续处理下一个
                DebugLog("错误", "离站处理状态不符: 站台" + std::to_string(StationID) +
                         " 乘客ID=" + std::to_string(passengerID) + " 状态=" +
                         std::to_string((int)pIt->second.Status) +
                         " (期望离站队列中)，移除该条目", currentTime);
                continue;
            }

            // 使用 StateTransitionBegin（事件44）替代事件34：乘客离站开始
            // 状态转移：PS_WAITING_LEAVING -> PS_LEAVING（进入离站中，通过出站闸机离站）
            // 通过出站闸机耗时 = DEFAULT_LEAVE_STATION_TIME（仿事件2 进站耗时写法）
            // 离站完成（PS_LEAVING -> PS_DEPARTED）：duration>0 时由事件45（StateTransitionEnd）自动调度
            // 出站闸机在 StateTransitionBegin/StateTransitionEnd 中按 GetExitGateCond 占用/释放
            int duration = DEFAULT_LEAVE_STATION_TIME;   // 通过出站闸机耗时（秒）
            StateTransitionBegin* beginEvent = new StateTransitionBegin(
                sim.NextEventUID++, passengerID, 0, PS_WAITING_LEAVING, PS_LEAVING, duration);
            beginEvent->Status = EVENT_PENDING;
            beginEvent->Constraint.EarliestTime = currentTime;
            beginEvent->Constraint.LatestTime = currentTime + duration;
            beginEvent->Constraint.TimeArrangementReq = -1;
            beginEvent->PreconditionID.push_back(
                ConditionRequirement(GetExitGateCond(StationID), COND_GT, 0));
            sim.EnqueueEventLogged(beginEvent, "事件44 离站状态转移开始");

            DebugLog("离站处理", "站台" + std::to_string(StationID) + " 处理乘客 ID=" +
                    std::to_string(passengerID) + "，通过出站闸机离站", currentTime);

            // 该乘客已开始离站（已出队）
            processedCount += 1;
        }

        // 处理完当前批，如果离站队列还有乘客，调度自身继续（仿照入站：无资源处理时固定1秒后重试，并防重复）
        if (!queue.empty()) {
            /*待修改*/
            int delay = processedCount * DEFAULT_LEAVE_STATION_TIME / COND_EXIT_GATE_SUM; // 按已处理人数计算延迟，避免过快调度
            if (delay < 1) delay = 1;   // 仿照入站：无资源处理时1秒后重试，避免同时间戳死循环
            int nextT = currentTime + delay;
            if (sim.LeaveScheduleMap[StationID].count(nextT) > 0) {
                DebugLog("离站处理", "站台" + std::to_string(StationID) + " 已有事件33在时间戳 " +
                        std::to_string(nextT) + " 调度，跳过重调度", currentTime);
            }
            else {
                DebugLog("离站处理", "站台" + std::to_string(StationID) + " 出站闸机剩余 " +
                        std::to_string(exitGateAvail) + "，离站队列剩余 " +
                        std::to_string(queue.size()) + " 人，调度自身在 " +
                        std::to_string(delay) + " 秒后 (T=" +
                        std::to_string(nextT) + ")", currentTime);
                LeaveStationProcessing* nextEvent = new LeaveStationProcessing(sim.NextEventUID++, StationID);
                nextEvent->EventCategory = CATEGORY_NORMAL;
                nextEvent->Status = EVENT_PENDING;
                nextEvent->Constraint.EarliestTime = nextT;
                nextEvent->Constraint.LatestTime = nextT;
                nextEvent->Constraint.TimeArrangementReq = nextT;
                nextEvent->Timestamp = nextT;
                nextEvent->PreconditionID = this->PreconditionID;
                nextEvent->Priority = PRIORITY_LOWEST;   // 离站处理须在状态转移（事件44/45）之后执行
                sim.EnqueueEventLogged(nextEvent, "事件33 离站处理重调度(逐人)");
                // 记录新调度的事件33时间戳
                scheduledTimestamps.insert(nextT);
            }
        }
        else {
            DebugLog("离站处理", "站台" + std::to_string(StationID) + " 离站队列已空，不再调度", currentTime);
        }

        SetStatus(EVENT_COMPLETED);
    }
};

// 离站处理触发函数：为指定站台触发事件33（LeaveStationProcessing）
// 由 StateTransitionEnd 在乘客下车完成加入离站队列时调用，
// 仿照下车流程中 TriggerAlightingForStation() 触发事件26 的方式
inline void TriggerLeaveStationForStation(int currentTime, Simulation& sim, int stationID)
{
    // 出站闸机不足时不触发事件33（性能优化）
    int exitGateCondID = GetExitGateCond(stationID);
    if (sim.ConditionValues.find(exitGateCondID) == sim.ConditionValues.end()) {
        sim.ConditionValues[exitGateCondID] = COND_EXIT_GATE_SUM;
    }
    if (sim.ConditionValues[exitGateCondID] <= 0)
        return;

    // 离站队列为空则不触发
    auto it = sim.StationLeavingQueues.find(stationID);
    if (it == sim.StationLeavingQueues.end() || it->second.empty())
        return;

    // 检查是否已有相同站台相同时间戳的事件33在队列中等待，避免重复调度
    if (sim.LeaveScheduleMap[stationID].count(currentTime) > 0) {
        DebugLog("离站处理", "站台" + std::to_string(stationID) + " 已有事件33在时间戳 " +
                  std::to_string(currentTime) + " 调度，跳过", currentTime);
        return;
    }

    LeaveStationProcessing* leaveEvent = new LeaveStationProcessing(sim.NextEventUID++, stationID);
    leaveEvent->EventCategory = CATEGORY_NORMAL;
    leaveEvent->Status = EVENT_PENDING;
    leaveEvent->Constraint.EarliestTime = currentTime;
    leaveEvent->Constraint.LatestTime = currentTime + 1;
    leaveEvent->Constraint.TimeArrangementReq = -1;
    leaveEvent->Timestamp = currentTime;
    leaveEvent->Priority = PRIORITY_LOWEST;   // 离站处理须在状态转移（事件44/45）之后执行
    leaveEvent->PreconditionID.push_back(
        ConditionRequirement(GetExitGateCond(stationID), COND_GT, 0));
    sim.EnqueueEventLogged(leaveEvent, "事件33 离站处理触发");
    // 记录该站台该时间戳的事件33已调度
    sim.LeaveScheduleMap[stationID].insert(currentTime);
    DebugLog("离站处理", "触发事件33: 站台" + std::to_string(stationID) +
              " (待离站 " + std::to_string(it->second.size()) + " 人)", currentTime);
}

// 事件34：乘客离站事件 (PassengerLeaveStation) [0-开始事件]
// ⚠️ 已由状态转移开始事件（事件44，StateTransitionBegin）替代：
//    离站状态转移 PS_WAITING_LEAVING -> PS_LEAVING（通过出站闸机耗时 DEFAULT_LEAVE_STATION_TIME 秒），
//    出站闸机占用在事件44中处理（参见事件33 LeaveStationProcessing::Execute() 的调用方式）
class PassengerLeaveStation : public EventNode {
public:
    PassengerLeaveStation();
    PassengerLeaveStation(int eventID, int passengerID, int stationID);

    int PassengerID;            // 乘客ID
    int StationID;              // 车站ID

    void Execute() override
    {
        // 已由事件44（StateTransitionBegin）替代，当前离站流程不再直接使用本事件
        SetStatus(EVENT_COMPLETED);
    }
};

// 事件35：乘客离站结束事件 (PassengerLeaveStationEnd) [1-结束事件]
// ⚠️ 已由状态转移结束事件（事件45，StateTransitionEnd）替代：
//    离站完成状态转移 PS_DEPARTED，出站闸机释放在事件45中处理，记录离站时间在事件45中处理
class PassengerLeaveStationEnd : public EventNode {
public:
    PassengerLeaveStationEnd();
    PassengerLeaveStationEnd(int eventID, int passengerID, int stationID);

    int PassengerID;            // 乘客ID
    int StationID;              // 车站ID

    void Execute() override
    {
        // 已由事件45（StateTransitionEnd）替代，当前离站流程不再直接使用本事件
        SetStatus(EVENT_COMPLETED);
    }
};

#endif // LEAVESTATIONEVENTS_H
