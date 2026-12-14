#ifndef BOARDINGALIGHTINGEVENTS_H
#define BOARDINGALIGHTINGEVENTS_H

#include "../Common/Common.h"
#include "../Common/EventNode.h"
#include "../Common/Passenger.h"
#include "StateTransitionEvents.h"

// 声明全局仿真指针（需在 main.cpp 中定义）
extern Simulation* g_Simulation;

// 事件19：上车处理事件 (BoardingProcessing) [-1-瞬时事件]
// 仿照事件2（EnterPlatform）的进站流程实现：
// 从站台候车队列（StationWaitingQueues）中按FIFO依次处理独立乘客，
// 为每位乘客创建状态转移开始事件（事件44，PS_WAITING_BOARDING -> PS_BOARDING）完成上车。
// TODO(自调度)：本事件末尾的"new 自身 + 1s 重排"应移交 EventQueue 统一处理（见 EventQueue.h 的待办说明）。
class BoardingProcessing : public EventNode {
public:
    BoardingProcessing() : EventNode(), TrainID(0), StationID(0) {}
    BoardingProcessing(int eventID, int trainID, int stationID)
        : EventNode(eventID, 0, EVENT_ATOMIC, PRIORITY_LOWEST), TrainID(trainID), StationID(stationID) {
            SetEventID(19);
        }

    int TrainID;                // 列车ID
    int StationID;              // 车站ID

    void Execute() override
    {
        if (g_Simulation == nullptr) {
            SetStatus(EVENT_CANCELLED);
            return;
        }
        Simulation& sim = *g_Simulation;
        int currentTime = sim.CurrentTime;

        // 移除当前正在执行的事件19的时间戳记录，允许后续重新调度
        auto& scheduledTimestamps = sim.BoardingScheduleMap[StationID];
        scheduledTimestamps.erase(currentTime);

        // 列车检查：列车须在站停靠（列车到站驱动；离站后不再处理上车）
        std::map<int, Train>::iterator tIt = sim.Trains.find(TrainID);
        if (tIt == sim.Trains.end() || tIt->second.Status != TRAIN_AT_STATION ||
            tIt->second.CurrentStationID != StationID)
        {
            DebugLog("上车处理", "站台" + std::to_string(StationID) + " 列车" + std::to_string(TrainID) +
                     "不在站/已离站，停止上车", currentTime);
            SetStatus(EVENT_COMPLETED);
            return;
        }
        Train& train = tIt->second;

        // 自调度：delay 秒后再执行一次本事件（同站台同时间戳去重）
        //   非 SF 站台由下车处理（事件26）一次性触发，之后靠本链在"列车在站且窗口未尽"期间
        //   每 1s 唤醒一次，捡走"触发时刻之后才走到车门候车队列"的乘客（方案 v2 选项 A）。
        auto reschedule = [&](int delay) -> void
        {
            if (delay < 1) delay = 1;
            const int nextT = currentTime + delay;
            if (sim.BoardingScheduleMap[StationID].count(nextT) > 0) return;
            BoardingProcessing* nextEvent = new BoardingProcessing(sim.NextEventUID++, TrainID, StationID);
            nextEvent->EventCategory = CATEGORY_NORMAL;
            nextEvent->Status = EVENT_PENDING;
            nextEvent->Constraint.EarliestTime = nextT;
            nextEvent->Constraint.LatestTime = nextT;
            nextEvent->Constraint.TimeArrangementReq = nextT;
            nextEvent->Timestamp = nextT;
            nextEvent->PreconditionID = this->PreconditionID;
            nextEvent->Priority = PRIORITY_LOWEST;   // 上下车处理须在状态转移（事件44/45）之后执行
            sim.EnqueueEventLogged(nextEvent, "事件19 上车处理重调度");
            scheduledTimestamps.insert(nextT);
        };

        // 先下后上：下车队列非空则本刻不上车，**1s 后自动重试**（不再"停止"）
        //   注：非 SF 站台正常路径下不会走到这里（事件26 已按"下车列表空 + 下车耗时"计算触发时刻），
        //   保留为重试兜底：若因故早触发，1s 后会自行重新判断。
        {
            std::map<int, std::vector<QueueEntry> >::iterator aqIt = sim.StationAlightingQueues.find(StationID);
            if (aqIt != sim.StationAlightingQueues.end() && !aqIt->second.empty())
            {
                DebugLog("上车处理", "站台" + std::to_string(StationID) + " 列车" + std::to_string(TrainID) +
                         " 下车处理未完成，1s 后重试", currentTime);
                reschedule(1);
                SetStatus(EVENT_COMPLETED);
                return;
            }
        }

        // 窗口检查：当前时刻 + 上车耗时 > 列车离站时刻 → 不再处理上车（结束调度）
        if (currentTime + DEFAULT_BOARD_TIME >= train.DepartTime)
        {
            DebugLog("上车处理", "站台" + std::to_string(StationID) + " 上车窗口已尽 (T=" +
                    std::to_string(currentTime) + " 离站=" + std::to_string(train.DepartTime) + ")，停止上车", currentTime);
            SetStatus(EVENT_COMPLETED);
            return;
        }

        // C02：候车队列已按"站台 + 侧别 + 车门"拆分，本批只处理与本列车同侧的车门队列
        const int side = (train.Direction > 0) ? 0 : 1;

        // 本列车余位（各车厢余位之和，本批上限；最终能否入队由事件44 的条件判定，见 C04）
        int trainCap = 0;
        // [patch yyf_backend] P3：车厢数改读运行期编组（默认 4 → 与上游 COND_TRAIN_CAR_COUNT 一致）
        for (int car = 0; car < yyf_patch::TrainCars(); ++car)
        {
            int cid = GetCarCapacityCond(TrainID, car);
            if (sim.ConditionValues.find(cid) == sim.ConditionValues.end())
                sim.ConditionValues[cid] = CAR_CAPACITY_DEFAULT;   // 惰性初始化兜底
            trainCap += sim.ConditionValues[cid];
        }
        if (trainCap <= 0)
        {
            DebugLog("上车处理", "站台" + std::to_string(StationID) + " 本列车已满，停止重试", currentTime);
            SetStatus(EVENT_COMPLETED);
            return;
        }

        int boarded = 0;                              // 本批已上车人数
        // [patch yyf_backend] P3：计数数组按车厢上限开、循环按运行期车厢数走（默认 4 车厢行为不变）
        int doorUsed[yyf_patch::MAX_TRAIN_CARS] = {0};     // 本批各车厢已用门容量
        int seatUsed[yyf_patch::MAX_TRAIN_CARS] = {0};     // 本批各车厢已占用座位
        bool windowExhausted = false;

        // C03：外层按车门循环；门条件不满足只跳过该门，不拖累其它门
        for (int door = 0; door < PLATFORM_DOOR_COUNT && boarded < trainCap && !windowExhausted; ++door)
        {
            std::vector<QueueEntry>& lane = sim.WaitingQueue(StationID, MakeDoorSlot(side, door));
            if (lane.empty()) continue;

            const int carIdx = CarIndexOfDoor(door);
            const int doorID = GetDoorClearCond(TrainID, carIdx);
            if (sim.ConditionValues.find(doorID) == sim.ConditionValues.end())
                sim.ConditionValues[doorID] = COND_DOOR_CLEAR_SUM;   // 惰性初始化兜底

            for (size_t i = 0; i < lane.size() && boarded < trainCap; )
            {
                if (sim.ConditionValues[doorID] - doorUsed[carIdx] <= 0)
                    break;                                  // 本门已满 → 下一扇门

                if (currentTime + DEFAULT_BOARD_TIME >= train.DepartTime)
                {
                    windowExhausted = true;                 // 窗口是列车级 → 整批停
                    break;
                }

                const int passengerID = lane[i].ID;
                auto pIt = sim.Passengers.find(passengerID);
                if (pIt == sim.Passengers.end())
                {
                    DebugLog("错误", "上车处理查找失败: 站台" + std::to_string(StationID) +
                             " 候车队列乘客ID=" + std::to_string(passengerID) +
                             " 在乘客表中不存在，移除该条目", currentTime);
                    lane.erase(lane.begin() + i);
                    continue;
                }
                Passenger& passenger = pIt->second;
                if (passenger.Status != PS_WAITING_BOARDING)
                {
                    DebugLog("错误", "上车处理状态不符: 站台" + std::to_string(StationID) +
                             " 乘客ID=" + std::to_string(passengerID) + " 状态=" +
                             std::to_string((int)passenger.Status) +
                             " (期望上车等待队列中)，移除该条目", currentTime);
                    lane.erase(lane.begin() + i);
                    continue;
                }

                // 方向兜底：同侧队列理论上不应出现反向乘客
                const bool directionOk = (train.Direction > 0)
                    ? (passenger.DestinationStationID > StationID)
                    : (passenger.DestinationStationID < StationID);
                if (!directionOk) { ++i; continue; }

                // 该乘客实际车门/车厢（与入队槽位一致；若不一致则以乘客实际槽位为准）
                const int pCar = CarIndexOfPassengerSlot(passenger.PlatformDoorIdx, passengerID);
                const int pDoorID = GetDoorClearCond(TrainID, pCar);
                const int pCarCapID = GetCarCapacityCond(TrainID, pCar);
                if (sim.ConditionValues[pDoorID] - doorUsed[pCar] <= 0) { ++i; continue; }
                if (sim.ConditionValues[pCarCapID] - seatUsed[pCar] <= 0) { ++i; continue; }

                // 绑定所乘列车（事件44 构造时按它计算容量/车门占用）
                passenger.TrainID = TrainID;

                // C04：条件只声明在事件44 上（当前刻窗口），不再做批级/逐人预检
                StateTransitionBegin* beginEvent = new StateTransitionBegin(
                    sim.NextEventUID++, passengerID, 0, PS_WAITING_BOARDING, PS_BOARDING,
                    DEFAULT_BOARD_TIME);
                beginEvent->Status = EVENT_PENDING;
                beginEvent->Constraint.EarliestTime = currentTime;
                beginEvent->Constraint.LatestTime = currentTime;
                beginEvent->Constraint.TimeArrangementReq = -1;
                beginEvent->PreconditionID.push_back(
                    ConditionRequirement(pCarCapID, COND_GT, 0));
                beginEvent->PreconditionID.push_back(
                    ConditionRequirement(pDoorID, COND_GT, 0));
                beginEvent->PreconditionID.push_back(
                    ConditionRequirement(COND_TRAIN_OPERATIONAL, COND_EQ, 1));

                if (sim.EnqueueEventLogged(beginEvent, "事件44 上车状态转移开始"))
                {
                    lane.erase(lane.begin() + i);            // 成功才出队
                    ++boarded;
                    ++doorUsed[pCar];
                    ++seatUsed[pCar];
                    DebugLog("上车处理", "站台" + std::to_string(StationID) + " 列车" + std::to_string(TrainID) +
                             " 处理乘客 ID=" + std::to_string(passengerID) + "，上车耗时 " +
                             std::to_string(DEFAULT_BOARD_TIME) + "秒", currentTime);
                }
                else
                {
                    // 条件不满足：保留该乘客，继续看同门的下一位（下一批/下一班再试）
                    ++i;
                }
            }
        }
        // 处理完当前批：只要列车仍在站且窗口未尽，就继续自调度（方案 v2 选项 A）——
        //   不再要求"本侧队列非空"：触发时刻之后才走到候车队列的乘客会在后续 1s 唤醒中被捡走。
        //   列车离站 / 窗口将尽 / 已无余位时停止。
        int remaining = 0;
        for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k)
        {
            std::map<std::pair<int,int>, std::vector<QueueEntry> >::iterator qIt =
                sim.StationWaitingQueues.find(std::make_pair(StationID, MakeDoorSlot(side, k)));
            if (qIt != sim.StationWaitingQueues.end())
                remaining += static_cast<int>(qIt->second.size());
        }
        {
            std::map<int, Train>::iterator tIt2 = sim.Trains.find(TrainID);
            const bool trainHere = (tIt2 != sim.Trains.end() &&
                                    tIt2->second.Status == TRAIN_AT_STATION &&
                                    tIt2->second.CurrentStationID == StationID);
            const bool windowLeft = trainHere &&
                                    (currentTime + 1 + DEFAULT_BOARD_TIME < tIt2->second.DepartTime);
            if (!windowLeft)
            {
                DebugLog("上车处理", "站台" + std::to_string(StationID) + " 列车" + std::to_string(TrainID) +
                        " 已离站/窗口将尽，停止上车链", currentTime);
            }
            else
            {
                DebugLog("上车处理", "站台" + std::to_string(StationID) + " 列车" + std::to_string(TrainID) +
                        " 候车队列剩余 " + std::to_string(remaining) + " 人，1 秒后继续 (T=" +
                        std::to_string(currentTime + (DEFAULT_BOARD_TIME >= 1 ? DEFAULT_BOARD_TIME : 1)) + ")",
                        currentTime);
                reschedule(DEFAULT_BOARD_TIME >= 1 ? DEFAULT_BOARD_TIME : 1);
            }
        }

        SetStatus(EVENT_COMPLETED);
    }
};

/*非SF站台的上车触发口径（方案 v2 点5）：
  只由下车处理（事件26）调用；atTime = 该车门下车列表空 + 下车耗时（该门无下客则=当前时刻）。
  SF 站台不创建事件19（上车由运动层驱动）。*/
// 上车处理触发函数：为指定站台触发事件19（BoardingProcessing）
// trainID：在站列车ID（-1=自动查找在站的列车）；atTime：事件19 计划时刻（-1=currentTime）
inline void TriggerBoardingForStation(int currentTime, Simulation& sim, int stationID, int trainID, int atTime)
{
    // 启用 SF 的站台：上车全程由运动层驱动（判达→3→4→4→5），不创建事件19
    if (sim.UsesStationMovement(stationID))
        return;

    if (atTime < 0) atTime = currentTime;

    // 确定在站列车（列车到站驱动：无列车在站则不触发上车）
    if (trainID == -1)
    {
        for (std::map<int, Train>::iterator tit = sim.Trains.begin(); tit != sim.Trains.end(); ++tit)
        {
            if (tit->second.Status == TRAIN_AT_STATION && tit->second.CurrentStationID == stationID)
            {
                trainID = tit->first;
                break;
            }
        }
        if (trainID == -1)
            return;   // 无列车在站，候车乘客等待列车到站（由下车处理再次触发）
    }
    std::map<int, Train>::iterator tIt = sim.Trains.find(trainID);
    if (tIt == sim.Trains.end() || tIt->second.Status != TRAIN_AT_STATION ||
        tIt->second.CurrentStationID != stationID)
        return;

    // 本列车各车厢余位之和为 0 时不触发（等待下一列车到站重新触发）
    int totalSeats = 0;
    // [patch yyf_backend] P3：车厢数改读运行期编组（默认 4 → 与上游一致）
    for (int car = 0; car < yyf_patch::TrainCars(); ++car)
        totalSeats += sim.ConditionValues[GetCarCapacityCond(trainID, car)];
    if (totalSeats <= 0)
        return;

    // 注：这里**不再要求候车队列非空**——非 SF 站台的一次触发要启动事件19 的 1s 自调度链，
    //     让"触发时刻之后才走到车门候车队列"的乘客也能在停站窗口内被捡走（方案 v2 选项 A）。
    int waitingCount = 0;
    for (int s = 0; s < 2; ++s)
        for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k)
        {
            std::map<std::pair<int,int>, std::vector<QueueEntry> >::iterator wqIt =
                sim.StationWaitingQueues.find(std::make_pair(stationID, MakeDoorSlot(s, k)));
            if (wqIt != sim.StationWaitingQueues.end())
                waitingCount += static_cast<int>(wqIt->second.size());
        }

    // 检查是否已有相同站台相同计划时刻的事件19在队列中等待，避免重复调度
    if (sim.BoardingScheduleMap[stationID].count(atTime) > 0) {
        DebugLog("上车处理", "站台" + std::to_string(stationID) + " 已有事件19在时间戳 " +
                  std::to_string(atTime) + " 调度，跳过", currentTime);
        return;
    }

    BoardingProcessing* boardEvent = new BoardingProcessing(sim.NextEventUID++, trainID, stationID);
    boardEvent->EventCategory = CATEGORY_NORMAL;
    boardEvent->Status = EVENT_PENDING;
    boardEvent->Constraint.EarliestTime = atTime;
    boardEvent->Constraint.LatestTime = atTime + 1;
    boardEvent->Constraint.TimeArrangementReq = -1;
    boardEvent->Timestamp = atTime;
    boardEvent->Priority = PRIORITY_LOWEST;   // 上下车处理须在状态转移（事件44/45）之后执行
    // 车厢容量不在此处声明（各车厢独立，无法用单一条件表达"任一车厢有余位"）：
    // 由事件19 执行时按车厢判断，最终由事件44 的逐人条件裁决
    boardEvent->PreconditionID.push_back(
        ConditionRequirement(COND_TRAIN_OPERATIONAL, COND_EQ, 1));
    sim.EnqueueEventLogged(boardEvent, "事件19 上车处理触发");
    // 记录该站台该时间戳的事件19已调度
    sim.BoardingScheduleMap[stationID].insert(atTime);
    DebugLog("上车处理", "触发事件19: 站台" + std::to_string(stationID) +
              " 列车" + std::to_string(trainID) + " (候车 " + std::to_string(waitingCount) +
              " 人, 计划时刻=" + std::to_string(atTime) + ")", currentTime);
}

// 事件20：乘客上车事件 (PassengerBoard) [0-开始事件]
// ⚠️ 已由状态转移开始事件（事件44，StateTransitionBegin）替代：
//    上车状态转移 PS_WAITING_BOARDING -> PS_BOARDING，列车容量占用在事件44中处理
//    （参见事件19 BoardingProcessing::Execute() 的调用方式）
class PassengerBoard : public EventNode {
public:
    PassengerBoard();
    PassengerBoard(int eventID, int passengerID, int trainID, int stationID);

    int PassengerID;            // 乘客ID
    int TrainID;                // 列车ID
    int StationID;              // 车站ID

    void Execute() override
    {
        // 已由事件44（StateTransitionBegin）替代，当前上车流程不再直接使用本事件
        SetStatus(EVENT_COMPLETED);
    }
};

// 事件21：乘客上车结束事件 (PassengerBoardEnd) [1-结束事件]
// ⚠️ 已由状态转移结束事件（事件45，StateTransitionEnd）替代：
//    上车完成状态转移 PS_BOARDING -> PS_IN_TRANSIT，记录上车完成时间在事件45中处理
class PassengerBoardEnd : public EventNode {
public:
    PassengerBoardEnd();
    PassengerBoardEnd(int eventID, int passengerID, int trainID, int stationID);

    int PassengerID;            // 乘客ID
    int TrainID;                // 列车ID
    int StationID;              // 车站ID

    void Execute() override
    {
        // 已由事件45（StateTransitionEnd）替代，当前上车流程不再直接使用本事件
        SetStatus(EVENT_COMPLETED);
    }
};

// 事件26：下车处理事件 (AlightingProcessing) [-1-瞬时事件]
// 仿照事件19（BoardingProcessing）的上车流程实现：
// 从站台下车队列（StationAlightingQueues）中按FIFO依次处理独立乘客，
// 为每位乘客创建状态转移开始事件（事件44，PS_IN_TRANSIT -> PS_ALIGHTING）完成下车。
// TODO(自调度)：本事件末尾的"new 自身 + 1s 重排"应移交 EventQueue 统一处理（见 EventQueue.h 的待办说明）。
class AlightingProcessing : public EventNode {
public:
    AlightingProcessing() : EventNode(), TrainID(0), StationID(0) {}
    AlightingProcessing(int eventID, int trainID, int stationID)
        : EventNode(eventID, 0, EVENT_ATOMIC, PRIORITY_LOWEST), TrainID(trainID), StationID(stationID) {
            SetEventID(26);
        }

    int TrainID;                // 列车ID
    int StationID;              // 车站ID

    void Execute() override
    {
        if (g_Simulation == nullptr) {
            SetStatus(EVENT_CANCELLED);
            return;
        }
        Simulation& sim = *g_Simulation;
        int currentTime = sim.CurrentTime;

        // 移除当前正在执行的事件26的时间戳记录，允许后续重新调度
        auto& scheduledTimestamps = sim.AlightingScheduleMap[StationID];
        scheduledTimestamps.erase(currentTime);

        // 列车检查：列车须在站停靠（列车到站驱动；离站后不再处理下车，未下车者坐过站）
        std::map<int, Train>::iterator tIt = sim.Trains.find(TrainID);
        if (tIt == sim.Trains.end() || tIt->second.Status != TRAIN_AT_STATION ||
            tIt->second.CurrentStationID != StationID)
        {
            DebugLog("下车处理", "站台" + std::to_string(StationID) + " 列车" + std::to_string(TrainID) +
                     "不在站/已离站，停止下车", currentTime);
            SetStatus(EVENT_COMPLETED);
            return;
        }
        Train& train = tIt->second;

        // 窗口检查：当前时刻 + 下车耗时 > 列车离站时刻 → 不再处理下车（未下车者坐过站，随车到下一站）
        if (currentTime + DEFAULT_ALIGHT_TIME > train.DepartTime)
        {
            DebugLog("下车处理", "站台" + std::to_string(StationID) + " 下车窗口已尽 (T=" +
                    std::to_string(currentTime) + " 离站=" + std::to_string(train.DepartTime) + ")，停止下车", currentTime);
            SetStatus(EVENT_COMPLETED);
            return;
        }

        auto it = sim.StationAlightingQueues.find(StationID);
        if (it == sim.StationAlightingQueues.end() || it->second.empty()) {
            // 下车队列为空：本方向门洞由"相对障碍"切为"普通空间"（可上车；另一方向门洞状态不变）
            DebugLog("下车处理", "站台" + std::to_string(StationID) + " 下车队列为空，不再调度", currentTime);
            EnsureStationMap(sim.StationMaps, StationID).SetDoorCorridorState(
                (train.Direction > 0) ? 0 : 1, DOOR_CORRIDOR_BOARDING);
            DebugLog("下车处理", "站台" + std::to_string(StationID) + " 下车完成，门洞切为普通空间（可上车，方向=" +
                     std::to_string(train.Direction) + "）", currentTime);
            // 【非 SF 站台·点5】该门本次停站无下客（列表为空）→ 触发时刻 = 现在：
            //   非 SF 站台的上车只由下车处理调用；这是"无下客停站"的唯一触发入口。
            if (!sim.UsesStationMovement(StationID))
                TriggerBoardingForStation(currentTime, sim, StationID, TrainID, currentTime);
            SetStatus(EVENT_COMPLETED);
            return;
        }

        std::vector<QueueEntry>& queue = it->second;
        // 检查基本资源（站台空余容量、本列车车门通畅、站台运行正常）
        int platCap = sim.ConditionValues[COND_PLATFORM_CAPACITY];
        int platOk = sim.ConditionValues[COND_PLATFORM_OPERATIONAL];
        // 车门容量：本列车每车厢独立（仿闸机，惰性初始化兜底）；总车门容量 = 各车厢之和
        int doorClear = 0;
        // [patch yyf_backend] P3：车厢数改读运行期编组（默认 4 → 与上游一致）
        for (int car = 0; car < yyf_patch::TrainCars(); ++car) {
            int did = GetDoorClearCond(TrainID, car);
            if (sim.ConditionValues.find(did) == sim.ConditionValues.end())
                sim.ConditionValues[did] = COND_DOOR_CLEAR_SUM;
            doorClear += sim.ConditionValues[did];
        }

        DebugLog("下车处理", "站台" + std::to_string(StationID) + " 列车" + std::to_string(TrainID) +
                " 站台容量=" + std::to_string(platCap) + ", 车门=" + std::to_string(doorClear) +
                ", 站台状态=" + std::to_string(platOk), currentTime);

        if (platOk != 1) {
            // 站台运行异常：停止自调度（未下车者由 TrainDepart 坐过站处理）
            DebugLog("下车处理", "站台" + std::to_string(StationID) + " 站台异常 (容量=" +
                    std::to_string(platCap) + ", 车门=" + std::to_string(doorClear) +
                    ", 状态=" + std::to_string(platOk) + ")，停止重试", currentTime);
            SetStatus(EVENT_COMPLETED);
            return;
        }
        // 注：站台容量/车门暂缺（当前下车批次仍占用车门、容量未腾出）时**不停止**——
        //     下方循环因车门容量检查保留全部条目（processedCount=0），由末尾"1秒后重试"
        //     继续：等已有下车状态全部处理结束后再处理下一批（原逻辑此处停止导致只处理一批）。

        int processedCount = 0; // 成功处理的人数（本次下车乘客数）
        std::vector<QueueEntry> kept;   // 保留条目（非本列车/窗口不足/车门已满，等后续处理或坐过站）
        // 车门容量限制（按车厢独立）：本批各车厢已用门容量计数；超出对应车厢门容量的乘客
        // 本次不处理（保留等下一批；若窗口已尽则由 TrainDepart 坐过站处理），避免一次处理
        // 超过车门容量的乘客（此前循环仅按站台容量限制，导致"处理乘客"数超过车门容量）。
        int doorUsed[yyf_patch::MAX_TRAIN_CARS] = {0};   // [patch yyf_backend] P3：按车厢上限开（默认 4 车厢不变）
        int alightUsed[PLATFORM_DOOR_COUNT] = {0};   // 本批已分配的下车车门计数（选门负载均衡用）
        while (processedCount < platCap && !queue.empty())
        {
            QueueEntry entry = queue.front();
            queue.erase(queue.begin());

            int passengerID = entry.ID;
            auto pIt = sim.Passengers.find(passengerID);
            if (pIt == sim.Passengers.end()) {
                // 查找失败：下车队列条目的乘客不存在，移除（不属于本列车下车流程）
                DebugLog("错误", "下车处理查找失败: 站台" + std::to_string(StationID) +
                         " 下车队列乘客ID=" + std::to_string(passengerID) +
                         " 在乘客表中不存在，移除该条目", currentTime);
                continue;
            }
            if (pIt->second.Status != PS_IN_TRANSIT || pIt->second.TrainID != TrainID) {
                // 状态不符：已不在列车中状态或非本列车乘客，移除（不属于本列车下车流程）
                DebugLog("错误", "下车处理状态不符: 站台" + std::to_string(StationID) +
                         " 乘客ID=" + std::to_string(passengerID) + " 状态=" +
                         std::to_string((int)pIt->second.Status) + " 所乘列车=" +
                         std::to_string(pIt->second.TrainID) + " (期望列车中且为列车" +
                         std::to_string(TrainID) + ")，移除该条目", currentTime);
                continue;
            }
            Passenger& passenger = pIt->second;
            // 记录实际下车站（下车开始）：供下车完成（事件45）判断是否换乘。
            // 不能等到下车完成时查列车——坐过站乘客在下一站下车时，下车完成与列车离站
            // 可能同刻（列车离站事件先执行），届时列车已不在站，无法取到真实下车站。
            passenger.CurrentStationID = StationID;

            // 窗口检查：该乘客能否在列车离站前完成下车
            if (currentTime + DEFAULT_ALIGHT_TIME > train.DepartTime)
            {
                kept.push_back(entry);
                break;   // 窗口已尽，停止处理本批（剩余乘客坐过站）
            }

            // ---- 选择下车车门（**允许与上车车门/车厢不同**）----
            // 侧别按**列车运行方向**；以"上车记录的槽位"为基准，代价 = |门序差| × SHIFT
            // + 该门下车负载 × QUEUE（负载 = 本批已分配 + 池中已在下车的），取最小者。
            // 结果写入 PlatformDoorIdx：事件44/45 的车门容量计账与 Boids 下车起点因此一致。
            const int doorSide = (train.Direction > 0) ? 0 : 1;
            const int doorBase = IsValidDoorSlot(passenger.PlatformDoorIdx)
                               ? DoorOfDoorSlot(passenger.PlatformDoorIdx)
                               : DoorIndexOfPassenger(passengerID);
            int doorK = doorBase;
            {
                const PedestrianPool* poolPtr = 0;
                std::map<int, PedestrianPool>::iterator bp = sim.StationPedestrianPools.find(StationID);
                if (bp != sim.StationPedestrianPools.end()) poolPtr = &bp->second;
                float bestCost = 1e30f;
                for (int d = 0; d < PLATFORM_DOOR_COUNT; ++d)
                {
                    const int diff = (d > doorBase) ? (d - doorBase) : (doorBase - d);
                    float load = (float)alightUsed[d];
                    if (poolPtr != 0) load += (float)poolPtr->AlightLoad[doorSide][d];
                    const float cost = (float)diff * PLATFORM_ALIGHT_SHIFT_PENALTY
                                     + PLATFORM_ALIGHT_QUEUE_PENALTY * load;
                    if (cost < bestCost) { bestCost = cost; doorK = d; }
                }
            }
            passenger.PlatformDoorIdx = MakeDoorSlot(doorSide, doorK);
            const int carIdx = CarIndexOfDoor(doorK);

            // 车门容量检查：**实际下车车门**所属车厢的门是否已满（超出则保留，等下一批；其余车厢仍可继续）
            {
                int doorID = GetDoorClearCond(TrainID, carIdx);
                if (sim.ConditionValues[doorID] - doorUsed[carIdx] <= 0)
                {
                    kept.push_back(entry);
                    continue;
                }
                doorUsed[carIdx]++;
                alightUsed[doorK]++;
                // 记录本次下车占用的车门容量条件ID：容量**不随固定 1s 释放**，
                // 而是由 Boids 层在"该乘客走出上下车通道"时释放（见 BoidsMovement.h）
                passenger.AlightDoorCondID = GetDoorClearCond(TrainID, carIdx);

                // 【本轮·按门计算】本门本次停站"确有下客" → 站台运动层据此让**该门**在可进后再冻结 2s
                // （其他没下客的门不冻结）。事件50 到站时已把本侧 8 个门清零，这里逐门置 1。
                std::map<int, PedestrianPool>::iterator bpAl = sim.StationPedestrianPools.find(StationID);
                if (bpAl != sim.StationPedestrianPools.end())
                    bpAl->second.StopHadAlighting[doorSide][doorK] = 1;
            }

            // 使用 StateTransitionBegin（事件44）替代事件27：乘客下车开始
            // 状态转移：PS_IN_TRANSIT -> PS_ALIGHTING
            // 本车厢容量释放/车门占用在 StateTransitionBegin 构造时按 GetCarCapacityCond/GetDoorClearCond 声明
            int duration = DEFAULT_ALIGHT_TIME; // 默认下车耗时 1 秒
            StateTransitionBegin* beginEvent = new StateTransitionBegin(
                sim.NextEventUID++, passengerID, 0, PS_IN_TRANSIT, PS_ALIGHTING, duration);
            beginEvent->Status = EVENT_PENDING;
            beginEvent->Constraint.EarliestTime = currentTime;
            beginEvent->Constraint.LatestTime = currentTime + duration;
            beginEvent->Constraint.TimeArrangementReq = -1;
            beginEvent->PreconditionID.push_back(
                ConditionRequirement(COND_PLATFORM_CAPACITY, COND_GT, 0));
            beginEvent->PreconditionID.push_back(
                ConditionRequirement(GetDoorClearCond(TrainID, carIdx), COND_GT, 0));
            beginEvent->PreconditionID.push_back(
                ConditionRequirement(COND_PLATFORM_OPERATIONAL, COND_EQ, 1));
            sim.EnqueueEventLogged(beginEvent, "事件44 下车状态转移开始");

            DebugLog("下车处理", "站台" + std::to_string(StationID) + " 列车" + std::to_string(TrainID) +
                    " 处理乘客 ID=" + std::to_string(passengerID) + "，下车耗时 " + std::to_string(duration) + "秒",
                    currentTime);

            // 该乘客已开始下车（已出队）
            processedCount += 1;
        }
        // 未处理条目放回队首（窗口不足的乘客保留，离站时由 TrainDepart 坐过站处理）
        if (!kept.empty())
            queue.insert(queue.begin(), kept.begin(), kept.end());

        // 上车触发（非 SF 站台·点5）：下车队列已空 → 触发时刻 = 现在 + 下车耗时
        //   （最后一位下车乘客此刻才开始 44(5→6)，要再过 DEFAULT_ALIGHT_TIME 才走完车门）
        if (sim.StationAlightingQueues[StationID].empty())
        {
            const int atTime = currentTime + (sim.UsesStationMovement(StationID) ? 0 : DEFAULT_ALIGHT_TIME);
            TriggerBoardingForStation(currentTime, sim, StationID, TrainID, atTime);
        }

        // 处理完当前批，如果下车队列还有条目且列车仍在站（窗口未尽），调度自身继续
        if (!queue.empty()) {
            // 复查列车是否仍在站（可能已离站）
            std::map<int, Train>::iterator tIt2 = sim.Trains.find(TrainID);
            if (tIt2 == sim.Trains.end() || tIt2->second.Status != TRAIN_AT_STATION ||
                currentTime + 1 + DEFAULT_ALIGHT_TIME > tIt2->second.DepartTime)
            {
                DebugLog("下车处理", "站台" + std::to_string(StationID) + " 列车" + std::to_string(TrainID) +
                        " 已离站/窗口将尽，不再调度（剩余乘客坐过站）", currentTime);
                SetStatus(EVENT_COMPLETED);
                return;
            }
            // 车门占用仅 1s（DEFAULT_ALIGHT_TIME）：本批下车完成后车门即释放，
            // 重调度应在 1s 后继续处理下一批（原 processedCount*2 会远超下车窗口，导致剩余乘客全部坐过站）
            int delay = DEFAULT_ALIGHT_TIME;
            if (delay < 1) delay = 1;   // 无资源处理时1秒后重试，避免同时间戳死循环
            int nextT = currentTime + delay;
            if (sim.AlightingScheduleMap[StationID].count(nextT) > 0) {
                DebugLog("下车处理", "站台" + std::to_string(StationID) + " 已有事件26在时间戳 " +
                        std::to_string(nextT) + " 调度，跳过重调度", currentTime);
            }
            else {
                DebugLog("下车处理", "站台" + std::to_string(StationID) + " 列车" + std::to_string(TrainID) +
                        " 站台剩余容量 " + std::to_string(platCap) + "，下车队列剩余 " +
                        std::to_string(queue.size()) + " 条目，调度自身在 " +
                        std::to_string(delay) + " 秒后 (T=" +
                        std::to_string(nextT) + ")", currentTime);
                AlightingProcessing* nextEvent = new AlightingProcessing(sim.NextEventUID++, TrainID, StationID);
                nextEvent->EventCategory = CATEGORY_NORMAL;
                nextEvent->Status = EVENT_PENDING;
                nextEvent->Constraint.EarliestTime = nextT;
                nextEvent->Constraint.LatestTime = nextT;
                nextEvent->Constraint.TimeArrangementReq = nextT;
                nextEvent->Timestamp = nextT;
                nextEvent->PreconditionID = this->PreconditionID;
                    nextEvent->Priority = PRIORITY_LOWEST;   // 上下车处理须在状态转移（事件44/45）之后执行
                sim.EnqueueEventLogged(nextEvent, "事件26 下车处理重调度");
                // 记录新调度的事件26时间戳
                scheduledTimestamps.insert(nextT);
            }
        }
        else {
            DebugLog("下车处理", "站台" + std::to_string(StationID) + " 下车队列已空，不再调度", currentTime);
            // 下车处理全部完成：本方向门洞由"相对障碍"切为"普通空间"（可上车；另一方向门洞状态不变）
            EnsureStationMap(sim.StationMaps, StationID).SetDoorCorridorState(
                (train.Direction > 0) ? 0 : 1, DOOR_CORRIDOR_BOARDING);
            DebugLog("下车处理", "站台" + std::to_string(StationID) + " 下车完成，门洞切为普通空间（可上车，方向=" +
                     std::to_string(train.Direction) + "）", currentTime);
        }

        SetStatus(EVENT_COMPLETED);
    }
};

// 下车处理触发函数：为指定站台触发事件26（AlightingProcessing）
// 由列车到站事件（TrainArrive）从本列车下车站记录提取乘客后调用；
// trainID：在站列车ID（-1=自动查找当前在站的列车，无则返回）。
inline void TriggerAlightingForStation(int currentTime, Simulation& sim, int stationID, int trainID)
{
    // 确定在站列车（列车到站驱动：无列车在站则不触发下车）
    if (trainID == -1)
    {
        for (std::map<int, Train>::iterator tit = sim.Trains.begin(); tit != sim.Trains.end(); ++tit)
        {
            if (tit->second.Status == TRAIN_AT_STATION && tit->second.CurrentStationID == stationID)
            {
                trainID = tit->first;
                break;
            }
        }
        if (trainID == -1)
            return;
    }
    std::map<int, Train>::iterator tIt = sim.Trains.find(trainID);
    if (tIt == sim.Trains.end() || tIt->second.Status != TRAIN_AT_STATION ||
        tIt->second.CurrentStationID != stationID)
        return;

    // 下车队列是否为空（决定是否需要走"下车批次"）
    auto it = sim.StationAlightingQueues.find(stationID);
    const bool alightEmpty = (it == sim.StationAlightingQueues.end() || it->second.empty());

    // 【非 SF 站台】即使没有下车乘客也必须触发事件26：
    //   其"空队列分支"负责 ① 把本方向门洞切为可上车；② 按 T = 现在 触发上车（点5：
    //   非 SF 站台的上车只由下车处理调用，见 AlightingProcessing::Execute 的空队列分支）。
    if (alightEmpty && sim.UsesStationMovement(stationID))
        return;

    // 站台容量耗尽时不触发事件26（未下车者由 TrainDepart 坐过站处理）；
    // 无下车乘客时不需要站台容量，照常触发（非 SF 只用来触发上车）
    if (!alightEmpty && sim.ConditionValues[COND_PLATFORM_CAPACITY] <= 0)
        return;

    if (sim.AlightingScheduleMap[stationID].count(currentTime) > 0) {
        DebugLog("下车处理", "站台" + std::to_string(stationID) + " 已有事件26在时间戳 " +
                  std::to_string(currentTime) + " 调度，跳过", currentTime);
        return;
    }

    AlightingProcessing* alightEvent = new AlightingProcessing(sim.NextEventUID++, trainID, stationID);
    alightEvent->EventCategory = CATEGORY_NORMAL;
    alightEvent->Status = EVENT_PENDING;
    alightEvent->Constraint.EarliestTime = currentTime;
    alightEvent->Constraint.LatestTime = currentTime + 1;
    alightEvent->Constraint.TimeArrangementReq = -1;
    alightEvent->Timestamp = currentTime;
    alightEvent->Priority = PRIORITY_LOWEST;   // 上下车处理须在状态转移（事件44/45）之后执行
    alightEvent->PreconditionID.push_back(
        ConditionRequirement(COND_PLATFORM_CAPACITY, COND_GT, 0));
    // 车门不在此处声明（与事件19 一致）：逐人实际车门/车厢由事件26 循环内按门判断，
    // 最终由该乘客的事件44 条件裁决；车厢容量在下车时是**释放**，无需前置判断。
    alightEvent->PreconditionID.push_back(
        ConditionRequirement(COND_PLATFORM_OPERATIONAL, COND_EQ, 1));
    sim.EnqueueEventLogged(alightEvent, "事件26 下车处理触发");
    // 记录该站台该时间戳的事件26已调度
    sim.AlightingScheduleMap[stationID].insert(currentTime);
    DebugLog("下车处理", "触发事件26: 站台" + std::to_string(stationID) +
              " 列车" + std::to_string(trainID) + " (待下车 " +
              std::to_string(alightEmpty ? 0 : (int)it->second.size()) + " 人)", currentTime);
}

// 事件27：乘客下车事件 (PassengerAlight) [0-开始事件]
// ⚠️ 已由状态转移开始事件（事件44，StateTransitionBegin）替代：
//    下车状态转移 PS_IN_TRANSIT -> PS_ALIGHTING，列车容量释放在事件44中处理
//    （参见事件26 AlightingProcessing::Execute() 的调用方式）
class PassengerAlight : public EventNode {
public:
    PassengerAlight();
    PassengerAlight(int eventID, int passengerID, int trainID, int stationID);

    int PassengerID;            // 乘客ID
    int TrainID;                // 列车ID
    int StationID;              // 车站ID

    void Execute() override
    {
        // 已由事件44（StateTransitionBegin）替代，当前下车流程不再直接使用本事件
        SetStatus(EVENT_COMPLETED);
    }
};

// 事件28：乘客下车结束事件 (PassengerAlightEnd) [1-结束事件]
// ⚠️ 已由状态转移结束事件（事件45，StateTransitionEnd）替代：
//    下车完成状态转移 PS_ALIGHTING -> PS_TO_LEAVING（前往离站中），加入离站队列并转为
//    PS_WAITING_LEAVING（离站队列中），再经离站中（PS_LEAVING）到达已离站（PS_DEPARTED），均在事件45中处理
class PassengerAlightEnd : public EventNode {
public:
    PassengerAlightEnd();
    PassengerAlightEnd(int eventID, int passengerID, int trainID, int stationID);

    int PassengerID;            // 乘客ID
    int TrainID;                // 列车ID
    int StationID;              // 车站ID

    void Execute() override
    {
        // 已由事件45（StateTransitionEnd）替代，当前下车流程不再直接使用本事件
        SetStatus(EVENT_COMPLETED);
    }
};

// 事件31：乘客下车失败事件 (PassengerAlightFail)
class PassengerAlightFail : public EventNode {
public:
    PassengerAlightFail();
    PassengerAlightFail(int eventID, int passengerID, int trainID, int stationID);

    int PassengerID;            // 乘客ID
    int TrainID;                // 列车ID
    int StationID;              // 车站ID

    void Execute() override;
};

#endif // BOARDINGALIGHTINGEVENTS_H
