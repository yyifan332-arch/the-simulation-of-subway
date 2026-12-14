#ifndef PASSENGERGENERATIONEVENTS_H
#define PASSENGERGENERATIONEVENTS_H

#include "../Common/Common.h"
#include "../Common/EventNode.h"
#include "../Common/Passenger.h"
#include "../Simulation.h"
#include "KernelRuntimeTuning.h"   // [patch yyf_backend] P0：运行期走行调参（纯新增）
#include "StateTransitionEvents.h"
#include <vector>
#include <string>
#include <map>
#include <set>
#include <fstream>
#include <algorithm>
#include <sstream>
#include <algorithm>
#include <unordered_set>
#include <iostream>
#include <cstdlib>

// 声明全局仿真指针（需在 main.cpp 中定义）
extern Simulation* g_Simulation;

// 乘客出行计划表（全局静态数据）
static std::vector<PassengerScheduleEntry> g_ScheduleEntries;
static int g_CurrentProcessedIndex = 0;
static bool g_ScheduleLoaded = false;
static std::string g_ScheduleFilePath = "passenger_schedule.csv";

inline void SetPassengerSchedulePath(const std::string& filePath)
{
    g_ScheduleFilePath = filePath;
}

inline bool LoadPassengerSchedule(const std::string& filePath = "")
{
    std::string path = filePath;
    if (path.empty()) path = g_ScheduleFilePath;

    g_ScheduleEntries.clear();
    g_CurrentProcessedIndex = 0;
    g_ScheduleLoaded = false;

    std::string resolvedPath = ResolveFilePath(path);
    std::ifstream file(resolvedPath.c_str());
    if (!file.is_open())
    {
        DebugLog("乘客出行计划", "错误: 无法打开文件 '" + path + "'", 0);
        return false;
    }

    std::string line;
    bool isHeader = true;
    int validCount = 0;

    while (std::getline(file, line))
    {
        if (line.empty()) continue;
        if (isHeader) { isHeader = false; continue; }

        std::stringstream ss(line);
        std::string token;
        int fieldIndex = 0;
        int values[5] = {0};

        while (std::getline(ss, token, ','))
        {
            token.erase(0, token.find_first_not_of(" \t\r\n"));
            token.erase(token.find_last_not_of(" \t\r\n") + 1);

            if (token.empty())
            {
                switch (fieldIndex)
                {
                    case 0: values[0] = 0; break;
                    case 1: values[1] = 0; break;
                    case 2: values[2] = 0; break;
                    case 3: values[3] = DEFAULT_MAX_WAIT_TIME; break;
                    case 4: values[4] = DEFAULT_MAX_TRANSFER_COUNT; break;
                }
            }
            else
            {
                char* endPtr = nullptr;
                long val = std::strtol(token.c_str(), &endPtr, 10);
                if (*endPtr == '\0' || *endPtr == '\r' || *endPtr == '\n')
                    values[fieldIndex] = static_cast<int>(val);
                else
                    values[fieldIndex] = 0;
            }
            fieldIndex++;
            if (fieldIndex >= 5) break;
        }

        for (int i = fieldIndex; i < 5; i++)
        {
            switch (i)
            {
                case 0: values[0] = 0; break;
                case 1: values[1] = 0; break;
                case 2: values[2] = 0; break;
                case 3: values[3] = DEFAULT_MAX_WAIT_TIME; break;
                case 4: values[4] = DEFAULT_MAX_TRANSFER_COUNT; break;
            }
        }

        if (values[0] < 0 || values[1] < 0 || values[2] < 0) continue;
        // 取消起始站与目标站均为 0（OD 均为 0）的乘客创建：此类条目为无效/占位计划，不进入站外排队队列
        // （该条件同时覆盖 ",,," 等空条目解析出的"到达时间0、起始站0、目标站0"情况）
        if (values[1] == 0 && values[2] == 0) continue;
        if (values[3] <= 0) values[3] = DEFAULT_MAX_WAIT_TIME;
        if (values[4] < 0) values[4] = 0;   // 负值钳为 0（不允许换乘）

        g_ScheduleEntries.push_back(
            PassengerScheduleEntry(values[0], values[1], values[2], values[3], values[4]));
        validCount++;
    }

    file.close();

    if (validCount > 0)
    {
        std::sort(g_ScheduleEntries.begin(), g_ScheduleEntries.end(),
            [](const PassengerScheduleEntry& a, const PassengerScheduleEntry& b) {
                return a.ArrivalTime < b.ArrivalTime;
            });

        g_ScheduleLoaded = true;
        DebugLog("乘客出行计划", "成功加载: " + path + " (共 " + std::to_string(validCount) + " 条计划)", 0);
        return true;
    }

    DebugLog("乘客出行计划", "错误: 文件中没有有效条目", 0);
    return false;
}



// ==================== 事件4：乘客进入站台结束 ====================
// 已由 StateTransitionEnd 替代（参见 include/StateTransitionEvents.h）
// 使用方式：StateTransitionEnd(eventID, passengerID, 0, PS_ENTERING, PS_WAITING)

// ==================== 事件3：乘客进入站台开始 ====================
// 已由 StateTransitionBegin 替代（参见 include/StateTransitionEvents.h）
// 使用方式：StateTransitionBegin(eventID, passengerID, 0, PS_GENERATED, PS_ENTERING)


// ==================== 事件2：进入站台处理（单步处理） ====================
// TODO(自调度)：本事件末尾的"new 自身 + 1s 重排"应移交 EventQueue 统一处理（见 EventQueue.h 的待办说明）。
class EnterPlatform : public EventNode {
public:
    EnterPlatform() : EventNode(), StationID(0) {}
    EnterPlatform(int eventID, int stationID)
        : EventNode(eventID, 0, EVENT_ATOMIC, PRIORITY_LOWEST), StationID(stationID) {
            SetEventID(2);
        }

    int StationID;

    void Execute() override
    {
        if (g_Simulation == nullptr) {
            SetStatus(EVENT_CANCELLED);
            return;
        }
        Simulation& sim = *g_Simulation;
        int currentTime = sim.CurrentTime;

        // 移除当前正在执行的事件2的时间戳记录，允许后续重新调度
        auto& scheduledTimestamps = sim.Event2ScheduleMap[StationID];
        scheduledTimestamps.erase(currentTime);

        auto it = sim.StationEntranceQueues.find(StationID);
        if (it == sim.StationEntranceQueues.end() || it->second.empty()) {
            // 队列为空，不调度自身
            DebugLog("事件2", "站台" + std::to_string(StationID) + " 队列为空，不再调度", currentTime);
            SetStatus(EVENT_COMPLETED);
            return;
        }

        std::vector<StationEntranceEntry>& queue = it->second;

        // 检查基本资源（每个站台的闸机独立）
        int gateCondID = GetEntranceGateCond(StationID);
        // 惰性初始化：首次使用该站台闸机时设置默认值
        if (sim.ConditionValues.find(gateCondID) == sim.ConditionValues.end()) {
            sim.ConditionValues[gateCondID] = COND_ENTRANCE_GATE_SUM;
        }
        int gateAvail = sim.ConditionValues[gateCondID];
        int platCap = sim.ConditionValues[COND_PLATFORM_CAPACITY];
        int platOk = sim.ConditionValues[COND_PLATFORM_OPERATIONAL];

        // std::cout<<platCap<<" "<<gateAvail<<" "<<!queue.empty()<<std::endl; // 输出当前处理的成员人数
        DebugLog("事件2", "站台" + std::to_string(StationID) + " 闸机=" +
                std::to_string(gateAvail) + ", 站台容量=" + std::to_string(platCap) +
                ", 状态=" + std::to_string(platOk), currentTime);

        if (gateAvail <= 0 || platOk != 1 || platCap < 1) {
            // 资源不足，调度自身下一秒重试
            
            //  检查是否已有相同站台相同时间戳的事件2在队列中等待，避免重复调度
            DebugLog("事件2", "站台" + std::to_string(StationID) + " 资源不足 (闸机=" +
                    std::to_string(gateAvail) + ", 站台容量=" + std::to_string(platCap) +
                    ", 状态=" + std::to_string(platOk) + ")，1秒后重试", currentTime);
            if (sim.Event2ScheduleMap[StationID].count(currentTime + 1) > 0) {
                DebugLog("乘客生成", "站台" + std::to_string(StationID) + " 已有事件2在时间戳 " +
                        std::to_string(currentTime + 1) + " 调度，跳过重调度", currentTime);
            }       
            else
            {
                EnterPlatform* nextEvent = new EnterPlatform(sim.NextEventUID++, StationID);
                nextEvent->EventCategory = CATEGORY_NORMAL;
                nextEvent->Status = EVENT_PENDING;
                nextEvent->Constraint.EarliestTime = currentTime + 1;
                nextEvent->Constraint.LatestTime = currentTime + 1;
                nextEvent->Constraint.TimeArrangementReq = currentTime + 1;
                nextEvent->Timestamp = currentTime + 1;
                nextEvent->PreconditionID = this->PreconditionID;
                nextEvent->Priority = PRIORITY_LOWEST;   // 进站处理须在状态转移（事件44/45）之后执行
                sim.EnqueueEventLogged(nextEvent, "事件2 进站处理重调度");
                // 记录新调度的事件2时间戳
                scheduledTimestamps.insert(currentTime + 1);
                SetStatus(EVENT_COMPLETED);
            }
            return;
        }

        int processedCount = 0; // 成功处理的成员人数（独立乘客为1，组为组大小）
        while(processedCount < gateAvail && processedCount < platCap && !queue.empty())
        {
            // std::cout << "站台" << StationID << " 处理成员人数: " << processedCount << std::endl;
            { // 独立乘客
                int passengerID = queue.front().ID;
                auto pIt = sim.Passengers.find(passengerID);
                if (pIt == sim.Passengers.end()) {
                    // 查找失败：进站队列中的乘客不存在，移除该条目并调度下一秒继续
                    DebugLog("错误", "事件2查找失败: 乘客ID=" + std::to_string(passengerID) +
                             " 在乘客表中不存在，移除该进站队列条目", currentTime);
                    queue.erase(queue.begin());
                    if (!queue.empty()) {
                        EnterPlatform* nextEvent = new EnterPlatform(sim.NextEventUID++, StationID);
                        nextEvent->EventCategory = CATEGORY_NORMAL;
                        nextEvent->Status = EVENT_PENDING;
                        nextEvent->Constraint.EarliestTime = currentTime + 1;
                        nextEvent->Constraint.LatestTime = currentTime + 1;
                        nextEvent->Constraint.TimeArrangementReq = currentTime + 1;
                        nextEvent->Timestamp = currentTime + 1;
                        nextEvent->PreconditionID = this->PreconditionID;
                        sim.EnqueueEventLogged(nextEvent, "事件2 进站处理重调度(逐人)");
                        // 记录新调度的事件2时间戳
                        scheduledTimestamps.insert(currentTime + 1);
                    }
                    SetStatus(EVENT_COMPLETED);
                    return;
                }
                // 计算进站耗时：独立乘客耗时（可调整）
                // [patch yyf_backend] P2：出入口走行时长改由运行期调参给出。
                //   entranceWalkSec<=0 且 spread=0 且 timeJitter=0 时返回 DEFAULT_ENTER_PLATFORM_TIME，
                //   与上游写法完全一致（默认行为不变）。
                int duration = yyf_patch::EntranceWalkSeconds(passengerID, DEFAULT_ENTER_PLATFORM_TIME); // 可基于站台拥挤度等动态计算

                // ===== 单乘客进站（原逻辑）=====
                DebugLog("事件2", "站台" + std::to_string(StationID) + " 处理独立乘客 ID=" +
                        std::to_string(passengerID) + "，耗时 " + std::to_string(duration) + "秒",
                        currentTime);

            // 使用 StateTransitionBegin 替代事件3：乘客进入站台开始
            // 状态转移：PS_GENERATED -> PS_ENTERING
            // 进站闸机资源通过 passenger.StartStationID 在 StateTransitionBegin::Execute() 中按站台独立管理
            StateTransitionBegin* beginEvent = new StateTransitionBegin(
                sim.NextEventUID++, passengerID, 0, PS_GENERATED, PS_ENTERING, duration);
            beginEvent->Status = EVENT_PENDING;
            beginEvent->Constraint.EarliestTime = currentTime;
            beginEvent->Constraint.LatestTime = currentTime + duration;
            beginEvent->Constraint.TimeArrangementReq = -1;
            beginEvent->PreconditionID.push_back(
                ConditionRequirement(GetEntranceGateCond(StationID), COND_GT, 0));
            beginEvent->PreconditionID.push_back(
                ConditionRequirement(COND_PLATFORM_CAPACITY, COND_GT, 0));
            beginEvent->PreconditionID.push_back(
                ConditionRequirement(COND_PLATFORM_OPERATIONAL, COND_EQ, 1));
                sim.EnqueueEventLogged(beginEvent, "事件44 进站状态转移开始");

                queue.erase(queue.begin());
                processedCount += 1;
            }

        }
        // 处理完当前成员，如果队列还有成员，调度在 DEFAULT_ENTER_PLATFORM_TIME 秒后继续
        if (!queue.empty()) {
            int delay = DEFAULT_ENTER_PLATFORM_TIME; // 固定延迟，避免过快调度
            DebugLog("事件2", "站台" + std::to_string(StationID) + "闸机剩余" + std::to_string(gateAvail) + " 队列剩余 " +
                      std::to_string(queue.size()) + " 个成员，调度自身在 " +
                      std::to_string(delay) + " 秒后 (T=" +
                      std::to_string(currentTime + delay) + ")", currentTime);
            EnterPlatform* nextEvent = new EnterPlatform(sim.NextEventUID++, StationID);
            nextEvent->EventCategory = CATEGORY_NORMAL;
            nextEvent->Status = EVENT_PENDING;
            nextEvent->Constraint.EarliestTime = currentTime + delay;
            nextEvent->Constraint.LatestTime = currentTime + delay;
            nextEvent->Constraint.TimeArrangementReq = currentTime + delay;
            nextEvent->Timestamp = currentTime + delay;
            nextEvent->PreconditionID = this->PreconditionID;
            nextEvent->Priority = PRIORITY_LOWEST;   // 进站处理须在状态转移（事件44/45）之后执行
            sim.EnqueueEventLogged(nextEvent, "事件2 进站处理重调度");
            // 记录新调度的事件2时间戳
            scheduledTimestamps.insert(currentTime + delay);
        }
        else {
            DebugLog("事件2", "站台" + std::to_string(StationID) + " 队列已空，不再调度", currentTime);
        }

        SetStatus(EVENT_COMPLETED);
    }
};

// ==================== 事件1：乘客生成 ====================
inline void PassengerGeneration(int currentTime, Simulation& sim)
{
    if (!g_ScheduleLoaded)
    {
        if (!LoadPassengerSchedule(""))
            return;
    }

    std::set<int> modifiedStations;
    std::map<int, std::vector<StationEntranceEntry>> tempQueues;

    while (g_CurrentProcessedIndex < static_cast<int>(g_ScheduleEntries.size()))
    {
        const PassengerScheduleEntry& entry = g_ScheduleEntries[g_CurrentProcessedIndex];

        if (entry.ArrivalTime > currentTime)
            break;

        int passengerID = sim.NextPassengerID++;

        Passenger passenger(
            passengerID,
            entry.StartStationID,
            entry.DestinationStationID,
            entry.ArrivalTime,
            entry.MaxWaitTime,
            entry.MaxTransferCount
        );
        passenger.Status = PS_GENERATED;
        passenger.WaitFailCount = 0;
        passenger.BoardFailCount = 0;
        passenger.AlightFailCount = 0;
        passenger.SceneTime = currentTime;

        sim.Passengers[passengerID] = passenger;

        // 等待超时入队：生成时按（当前仿真时刻 + 最大等待时间）加入全局等待超时队列
        // （每 tick 检测；上车完成/下车进入站台时移除）
        AddToWaitTimeout(sim, sim.Passengers[passengerID], currentTime);

        DebugLog("乘客生成", "乘客ID: " + std::to_string(passengerID) +
                  " | 起始站: " + std::to_string(entry.StartStationID) +
                  " | 目标站: " + std::to_string(entry.DestinationStationID) +
                  " | 最大等待时间: " + std::to_string(entry.MaxWaitTime) +
                  " | 最大换乘次数: " + std::to_string(entry.MaxTransferCount), currentTime);

        int stationID = entry.StartStationID;
        tempQueues[stationID].push_back(
            StationEntranceEntry(passengerID));
        modifiedStations.insert(stationID);

        g_CurrentProcessedIndex++;
    }


    
    for (auto& pair : tempQueues) {
        int stationID = pair.first;
        auto& newEntries = pair.second;
        auto& targetQueue = sim.StationEntranceQueues[stationID];
        targetQueue.insert(targetQueue.end(), newEntries.begin(), newEntries.end());
    }
    
    // 为每个有新增的站台触发事件2（如果队列非空）
    for (int stationID : modifiedStations)
    {
        if (sim.StationEntranceQueues[stationID].empty())
            continue;

        // 检查是否已有相同站台相同时间戳的事件2在队列中等待，避免重复调度
        if (sim.Event2ScheduleMap[stationID].count(currentTime) > 0) {
            DebugLog("乘客生成", "站台" + std::to_string(stationID) + " 已有事件2在时间戳 " +
                      std::to_string(currentTime) + " 调度，跳过", currentTime);
            continue;
        }

        EnterPlatform* enterEvent = new EnterPlatform(sim.NextEventUID++, stationID);
        enterEvent->EventCategory = CATEGORY_NORMAL;
        enterEvent->Status = EVENT_PENDING;
        enterEvent->Constraint.EarliestTime = currentTime;
        enterEvent->Constraint.LatestTime = currentTime + 1;
        enterEvent->Constraint.TimeArrangementReq = -1;
        enterEvent->Timestamp = currentTime;
        enterEvent->Priority = PRIORITY_LOWEST;   // 进站处理须在状态转移（事件44/45）之后执行
        enterEvent->PreconditionID.push_back(
            ConditionRequirement(GetEntranceGateCond(stationID), COND_GT, 0));
        enterEvent->PreconditionID.push_back(
            ConditionRequirement(COND_PLATFORM_CAPACITY, COND_GT, 0));
        enterEvent->PreconditionID.push_back(
            ConditionRequirement(COND_PLATFORM_OPERATIONAL, COND_EQ, 1));
        sim.EnqueueEventLogged(enterEvent, "事件2 进站处理触发");
        // 记录该站台该时间戳的事件2已调度
        sim.Event2ScheduleMap[stationID].insert(currentTime);
        DebugLog("乘客生成", "触发事件2: 站台" + std::to_string(stationID), currentTime);
    }
}


#endif // PASSENGERGENERATIONEVENTS_H
