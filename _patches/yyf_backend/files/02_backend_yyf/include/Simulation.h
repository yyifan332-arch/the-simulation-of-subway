#ifndef SIMULATION_H
#define SIMULATION_H

// ==================== 无优化构建（-O0 / 调试构建）下的性能 ====================
// 本工程是"头文件内联实现 + 单一 TU"，热路径（站台社会力、邻居空间哈希、区域/墙体查询、
// 事件循环）在 -O0 下完全是"函数调用 + 零内联 + 无标量替换"，实测 11000 秒仿真耗时 14.45 秒
// （同代码 -O2 为 4.08 秒），其中绝大部分是调用开销而非算法量。
// 这里对**本头文件之后解析的全部实现**启用 GCC 的 O2 管线：命令行不带 -O2（甚至 -O0）时依然生效，
// 使调试构建同样更快（实测 11000 秒仿真由 14.45 秒降到 7.7 秒）；正式构建请直接用 -O2 命令行
// （项目根目录 build.bat 已固定使用 -O2，实测整条命令 ~4.4 秒）。
// 只有确实要逐行调试这些内联函数时才需要关掉（定义 DSH_NO_PRAGMA_OPTIMIZE）。
// 说明：pragma 只影响代码生成，不改变任何模型口径与结果。
#if defined(__GNUC__) && !defined(__clang__) && !defined(DSH_NO_PRAGMA_OPTIMIZE)
#pragma GCC optimize("O2")
#endif

#include "Common/Common.h"
#include "train station/station/PlatformMap.h"
#include "Common/EventNode.h"
#include "Implementation/EventQueue.h"            // 含 ConditionTimelineManager（原 ConditionTimelineManager.h 已并入）
#include "Common/Passenger.h"
#include "Implementation/PedestrianPool.h"
#include "train station/shared/Field.h"
#include "train station/shared/FieldModel.h"
#include "train station/shared/Line.h"
#include "train station/shared/LineCompat.h"
#include "train station/station/Station.h"
#include "train station/train/TrainSet.h"
#include "train station/train/StopInfo.h"
#include "train station/station/StationTransfer.h"
#include "train station/shared/WuDRConfig.h"
#include "train station/train/TrainTimetable.h"
#include <vector>
#include <map>
#include <list>
#include <string>
#include <iostream>
#include <iomanip>
#include <atomic>
#include <chrono>
#include <ctime>
#include <thread>
#include <fstream>
#include <utility>
#include <cstdlib>
#include <set>

// 前置声明：列车时刻表预生成（定义于 TrainModel.h，在 Simulation 类完整定义之后包含）
// 供 Simulation::Initialize() 调用；实现位于本头文件末尾的 TrainModel.h
class Simulation;
inline void GenerateTrainTimetable(Simulation& sim);

// 前置声明：乘客等待超时弃乘管理（定义于 WaitTimeoutManager.h，在 Simulation 类完整定义之后包含）
// 供 Simulation::Run()（每 tick 检测）与 生成/换乘/上车/下车 处调用
inline void AddToWaitTimeout(Simulation& sim, Passenger& p, int currentTime);
inline void RemoveFromWaitTimeout(Simulation& sim, Passenger& p);
inline void CheckWaitTimeout(Simulation& sim, int currentTime);


// 仿真统计信息
struct SimulationStats {
    int TotalPassengers;            // 总乘客数
    int TotalDeparted;              // 已离站人数
    int TotalAbandoned;             // 弃乘人数
    int TotalEvacuated;             // 已疏散人数
    int TotalTransfers;             // 换乘人数（下车站≠目的地，套用上车逻辑继续乘车）
    double AverageWaitTime;         // 平均等待时间
    double AverageTravelTime;       // 平均行程时间
    int TotalEventsProcessed;       // 已处理事件总数
    int TotalRescheduleCount;       // 总重调度次数
    int AbandonedByCongestion;     // 弃乘归因：等待期间有可乘列车到站（拥挤/满员没上去）
    int AbandonedNoTrain;          // 弃乘归因：等待期间没有可乘列车（进站晚/末班已过，用户要求不计入拥挤弃乘）

    SimulationStats()
        : TotalPassengers(0), TotalDeparted(0), TotalAbandoned(0),
          TotalEvacuated(0), TotalTransfers(0), AverageWaitTime(0.0), AverageTravelTime(0.0),
          TotalEventsProcessed(0), TotalRescheduleCount(0), AbandonedByCongestion(0), AbandonedNoTrain(0) {}
};

class Simulation {
public:
    // 构造函数
    Simulation()
        : SimulationTime(0)
        , MaxSteps(0)
        , CurrentStep(0)
        , CurrentTime(0)
        , IsRunning(false)
        , IsPaused(false)
        , ScheduleMode(TRAIN_SCHEDULE_DYNAMIC)
        , StartedServiceCount(0), CompletedServiceCount(0)
        , NextPassengerID(1)
        , NextEventUID(1)
        , NextTrainID(1)
        , IsThreadRunning(false)
    {
    }

    Simulation(int simulationTime, int maxSteps)
        : SimulationTime(simulationTime)
        , MaxSteps(maxSteps)
        , CurrentStep(0)
        , CurrentTime(0)
        , IsRunning(false)
        , IsPaused(false)
        , ScheduleMode(TRAIN_SCHEDULE_DYNAMIC)
        , StartedServiceCount(0), CompletedServiceCount(0)
        , NextPassengerID(1)
        , NextEventUID(1)
        , NextTrainID(1)
        , IsThreadRunning(false)
    {
    }

    // 析构函数：确保仿真线程安全退出
    ~Simulation()
    {
        Stop();
        WaitForCompletion();
        for (size_t i = 0; i < OwnedFields.size(); ++i) delete OwnedFields[i];
        OwnedFields.clear();
    }

    // 核心属性
    EventQueue EventQueue;                      // 事件队列
    int SimulationTime;                         // 仿真最大总时长（秒）
    int MaxSteps;                               // 最大迭代步数
    int CurrentStep;                            // 当前步数
    int CurrentTime;                            // 当前仿真时间
    std::atomic<bool> IsRunning;                // 仿真是否运行中
    std::atomic<bool> IsPaused;                 // 仿真是否暂停中
    SimulationStats Stats;                      // 仿真统计信息

    // ==================== 线路、车站与列车领域状态 ====================
    Line TheLine;                                      // 线路拓扑及运行参数（唯一）
    std::map<int, Station> Stations;                   // 车站ID -> 车站
    std::vector<IField*> OwnedFields;                  // 区间对象（由 Simulation 唯一持有）
    StopInfoManager StopInfos;                         // 列车-站次事实
    TrainSetManager TrainSets;                         // 可复用列车车底
    StationTransferManager StationTransfers;           // 同站反向换乘通道
    TrainTimetable Timetable;                          // 固定列车时刻表
    TrainScheduleMode ScheduleMode;                    // 动态排班/固定时刻表
    int StartedServiceCount;                           // 已启动固定乘务数
    int CompletedServiceCount;                         // 已完成固定乘务数
    std::map<int, int> NextOriginDispatchTime;         // 方向 -> 下一首站发车时隙
    std::set<std::pair<int, int> > SkippedTrainStops;   // (列车ID, 车站ID) -> 本趟越站

    // 数据存储
    std::map<int, Passenger> Passengers;        // 所有乘客（PassengerID -> Passenger）
    // 站外排队队列（StationID -> 队列条目列表；仅独立乘客）
    std::map<int, std::vector<QueueEntry>> StationEntranceQueues;

    // 站台是否启用社会力（SF）模拟：缺省 true。
    // false = 未启用 SF 的站台：乘客不做空间运动，全部状态转移由事件44/45 + 固定时间完成
    // （见 StateTransitionEvents.h 的 Duration_* 函数族与 ScheduleNonSFTransition）
    std::map<int, bool> StationMovementEnabled;

    bool UsesStationMovement(int stationID) const
    {
        std::map<int, bool>::const_iterator it = StationMovementEnabled.find(stationID);
        return it == StationMovementEnabled.end() ? true : it->second;
    }

    // 开关：设置某站台是否启用 SF 模拟（false = 非 SF 站台，走事件44/45 的定时生命周期）
    void SetStationMovementEnabled(int stationID, bool enabled)
    {
        StationMovementEnabled[stationID] = enabled;
    }

    // 站台候车队列：键 = (站台ID, 车门槽位 slot)，slot = SideOfDoorSlot*PLATFORM_DOOR_COUNT + 门序
    // **入队 = 可上车资格**：由站台运动层在乘客**真实走到门洞/走廊车辆侧**（判达带 + AtDoor + 先下后上）时
    // 写入对应车门的队列，并当刻调用 TriggerBoardingForStation 触发事件19；状态转为 PS_WAITING_BOARDING
    // 本身**不再入队**（状态转移已提前）。被挤出门洞者会被运动层对称出队（下一班车须重新走进门洞）。
    // 上车处理时按"车门"逐条 FIFO 处理并移除（见事件19）。
    std::map<std::pair<int,int>, std::vector<QueueEntry>> StationWaitingQueues;
    // 弃乘归因：因拥挤/满员未上车的弃乘人数（按站台统计，供前端选站与报告）
    std::map<int, int> AbandonCongestionByStation;
    // "列车开出时还有人没上去"（= 挤不上车）的累计：总量 + 按站台累计（前端/报告用）
    int LeftBehindTotal;
    std::map<int, int> LeftBehindByStation;

    // 取某站台某车门槽位的候车队列（不存在则创建空队列）
    std::vector<QueueEntry>& WaitingQueue(int stationID, int slot)
    {
        return StationWaitingQueues[std::make_pair(stationID, slot)];
    }

    // 站台下车队列（StationID -> 队列条目列表；仅独立乘客）
    // 乘客上车完成（PS_IN_TRANSIT）后按目的站加入（独立乘客ID，普通数组），下车处理时按FIFO依次处理并移除
    std::map<int, std::vector<QueueEntry>> StationAlightingQueues;

    // 站台离站队列（StationID -> 队列条目列表；仅独立乘客）
    // 乘客下车完成（PS_TO_LEAVING 前往离站中）后按目的站加入并转为离站队列中（PS_WAITING_LEAVING），离站处理时按FIFO依次通过出站闸机并移除
    std::map<int, std::vector<QueueEntry>> StationLeavingQueues;

    // 全局等待超时队列（时刻 -> 该时刻等待超时的乘客ID链表，同一时刻链式存储）
    // 乘客生成时/换乘时按（当前仿真时刻+最大等待时间）入队；每 tick 检测当前时刻，有则使其在当前站出站并记录弃乘；
    // 上车完成/下车进入目标站台时移除（见 WaitTimeoutManager.h 的 AddToWaitTimeout/RemoveFromWaitTimeout/CheckWaitTimeout）
    std::map<int, std::list<int>> WaitTimeoutQueue;

    // 站台连续坐标地图（StationID -> 站台地图）：可通行域矩形并集 + 边界墙段 + 判定区/目标点（米），
    // 供社会力模型（SocialForceMovement.h）使用
    std::map<int, PlatformMap> StationMaps;

    // 站台事件2（EnterPlatform）调度记录表：StationID -> 已调度的时间戳集合
    // 用于防止同一站台在同一时间戳重复调度事件2（由事件1生成和事件2自调度引起）
    std::map<int, std::set<int>> Event2ScheduleMap;

    // 站台事件19（BoardingProcessing）调度记录表：StationID -> 已调度的时间戳集合
    // 用于防止同一站台在同一时间戳重复调度事件19（由Tick触发和事件19自调度引起）
    std::map<int, std::set<int>> BoardingScheduleMap;

    // 站台事件26（AlightingProcessing）调度记录表：StationID -> 已调度的时间戳集合
    // 用于防止同一站台在同一时间戳重复调度事件26（由上车完成触发和事件26自调度引起）
    std::map<int, std::set<int>> AlightingScheduleMap;

    // 站台事件33（LeaveStationProcessing）调度记录表：StationID -> 已调度的时间戳集合
    // 用于防止同一站台在同一时间戳重复调度事件33（由下车完成触发和事件33自调度引起）
    std::map<int, std::set<int>> LeaveScheduleMap;

    int NextPassengerID;                        // 下一个乘客ID（自增）
    int NextEventUID;                            // 下一个事件ID（自增）

    // 条件值表：条件ID -> 当前条件数值（如站台空余容量、列车空余容量等）
    // 由 UpdateConditions 在事件执行后更新
    std::map<int, int> ConditionValues;

    // ==================== 列车运行模型（TrainModel） ====================
    std::map<int, Train> Trains;                // 所有列车（TrainID -> Train）
    int NextTrainID;                            // 下一个列车ID（自增）
    // 下车站记录（每列车独立、按车站分列）：TrainID -> (车站ID -> 乘客ID数组)
    // 上车完成时按目的站加入对应数组；列车到站时直接提取该站数组触发事件26（无需遍历匹配）
    std::map<int, std::map<int, std::vector<int> > > TrainAlightingRecords;

    Station* GetStation(int stationID)
    {
        std::map<int, Station>::iterator it = Stations.find(stationID);
        return (it == Stations.end()) ? nullptr : &it->second;
    }

    const Station* GetStation(int stationID) const
    {
        std::map<int, Station>::const_iterator it = Stations.find(stationID);
        return (it == Stations.end()) ? nullptr : &it->second;
    }

    Train* GetTrain(int trainID)
    {
        std::map<int, Train>::iterator it = Trains.find(trainID);
        return (it == Trains.end()) ? nullptr : &it->second;
    }

    int GetTrainPlatformIndex(int trainID) const
    {
        std::map<int, Train>::const_iterator it = Trains.find(trainID);
        if (it == Trains.end() || it->second.CurrentStationID <= 0) return -1;
        const Station* station = GetStation(it->second.CurrentStationID);
        return (station == nullptr) ? -1 : station->GetPlatformIndexOfTrain(trainID);
    }

    int GetTrainSetID(int trainID) const { return TrainSets.GetTrainSetID(trainID); }
    int GetTrainType(int trainID) const { return TrainSets.GetTrainType(trainID); }
    int GetTrainCapacity(int trainID) const { return TrainSets.GetTrainCapacity(trainID); }

    int GetConditionValue(int conditionID) const
    {
        std::map<int, int>::const_iterator it = ConditionValues.find(conditionID);
        return (it == ConditionValues.end()) ? 0 : it->second;
    }

    void ReleaseTrainResources(int trainID)
    {
        DebugLog("列车资源", "开始释放列车资源：列车ID=" + std::to_string(trainID), CurrentTime);
        for (size_t i = 0; i < OwnedFields.size(); ++i)
            if (OwnedFields[i] != nullptr && OwnedFields[i]->IsOccupiedBy(trainID))
                OwnedFields[i]->EndOccupation(trainID, CurrentTime);

        for (std::map<int, Station>::iterator it = Stations.begin(); it != Stations.end(); ++it)
        {
            it->second.ReleasePlatform(trainID);
            it->second.ReleaseStablingTrack(trainID);
            it->second.UnregisterTurnbackTrain(trainID);
            ConditionValues[GetTurnbackCond(it->first)] =
                it->second.RecomputeAvailableStablingTracks();
        }

        TheLine.UnregisterOnlineTrain(trainID);
        TrainSets.ReleaseByTrain(trainID, CurrentTime);
        ConditionValues.erase(GetTrainCapacityCond(trainID));
        // [patch yyf_backend] P3：按运行期编组车厢数释放逐车厢条件（默认 4 → 与上游一致）
        for (int car = 0; car < yyf_patch::TrainCars(); ++car)
        {
            ConditionValues.erase(GetDoorClearCond(trainID, car));
            ConditionValues.erase(GetCarCapacityCond(trainID, car));
        }
        TrainAlightingRecords.erase(trainID);
        DebugLog("列车资源", "列车资源释放完成：列车ID=" + std::to_string(trainID), CurrentTime);
    }

    void CleanupOrphanedTrainResources()
    {
        int releasedFields = 0;
        int releasedSets = 0;
        std::set<int> liveTrainIDs;
        for (std::map<int, Train>::const_iterator it = Trains.begin(); it != Trains.end(); ++it)
            liveTrainIDs.insert(it->first);

        for (size_t i = 0; i < OwnedFields.size(); ++i)
        {
            if (OwnedFields[i] == nullptr) continue;
            const std::vector<int> occupied = OwnedFields[i]->GetOccupyingTrainIDs();
            for (size_t k = 0; k < occupied.size(); ++k)
                if (liveTrainIDs.find(occupied[k]) == liveTrainIDs.end())
                {
                    OwnedFields[i]->EndOccupation(occupied[k], CurrentTime);
                    ++releasedFields;
                }
        }
        for (std::map<int, Station>::iterator it = Stations.begin(); it != Stations.end(); ++it)
        {
            it->second.CleanupOrphanedTrains(liveTrainIDs);
            ConditionValues[GetTurnbackCond(it->first)] =
                it->second.RecomputeAvailableStablingTracks();
        }
        for (std::map<int, TrainSet>::iterator it = TrainSets.Sets.begin();
             it != TrainSets.Sets.end(); ++it)
        {
            if (it->second.CurrentTrainID >= 0
                && liveTrainIDs.find(it->second.CurrentTrainID) == liveTrainIDs.end())
            {
                TrainSets.ReleaseByTrain(it->second.CurrentTrainID, CurrentTime);
                ++releasedSets;
            }
        }
        std::vector<int> online = TheLine.CurrentOnlineTrainIDs;
        for (size_t i = 0; i < online.size(); ++i)
            if (liveTrainIDs.find(online[i]) == liveTrainIDs.end())
                TheLine.UnregisterOnlineTrain(online[i]);
        if (releasedFields > 0 || releasedSets > 0)
            DebugLog("列车资源", "清理孤儿资源：区间占用=" + std::to_string(releasedFields)
                     + "，车底=" + std::to_string(releasedSets), CurrentTime);
    }

    int AllocateEventUID() { return NextEventUID++; }
    int CountOnlineTrainsWithID(int trainID) const { return TheLine.IsTrainOnline(trainID) ? 1 : 0; }

    void RemovePassengerFromQueues(int passengerID)
    {
        for (std::map<int, std::vector<QueueEntry> >::iterator it =
                 StationEntranceQueues.begin(); it != StationEntranceQueues.end(); ++it)
        {
            std::vector<QueueEntry>& queue = it->second;
            for (size_t i = 0; i < queue.size();)
                if (queue[i].ID == passengerID) queue.erase(queue.begin() + i);
                else ++i;
        }
        for (std::map<std::pair<int, int>, std::vector<QueueEntry> >::iterator it =
                 StationWaitingQueues.begin(); it != StationWaitingQueues.end(); ++it)
        {
            std::vector<QueueEntry>& queue = it->second;
            for (size_t i = 0; i < queue.size();)
                if (queue[i].ID == passengerID) queue.erase(queue.begin() + i);
                else ++i;
        }
        for (std::map<int, std::vector<QueueEntry> >::iterator it =
                 StationAlightingQueues.begin(); it != StationAlightingQueues.end(); ++it)
        {
            std::vector<QueueEntry>& queue = it->second;
            for (size_t i = 0; i < queue.size();)
                if (queue[i].ID == passengerID) queue.erase(queue.begin() + i);
                else ++i;
        }
        for (std::map<int, std::vector<QueueEntry> >::iterator it =
                 StationLeavingQueues.begin(); it != StationLeavingQueues.end(); ++it)
        {
            std::vector<QueueEntry>& queue = it->second;
            for (size_t i = 0; i < queue.size();)
                if (queue[i].ID == passengerID) queue.erase(queue.begin() + i);
                else ++i;
        }
    }

    bool CheckInvariants(std::string& errorMsg) const
    {
        for (std::map<int, int>::const_iterator it = ConditionValues.begin();
             it != ConditionValues.end(); ++it)
            if (it->second < 0)
            {
                errorMsg = "资源条件为负：condition=" + std::to_string(it->first)
                    + " value=" + std::to_string(it->second);
                return false;
            }

        if (ScheduleMode == TRAIN_SCHEDULE_TIMETABLE)
        {
            for (std::map<int, Train>::const_iterator it = Trains.begin();
                 it != Trains.end(); ++it)
            {
                const Train& train = it->second;
                const TimetableService* service =
                    Timetable.FindService(train.ServiceID);
                if (service == nullptr)
                {
                    errorMsg = "固定时刻表列车引用不存在的乘务：train="
                        + std::to_string(train.TrainID)
                        + " service=" + std::to_string(train.ServiceID);
                    return false;
                }
                if (train.StopIndex < 0
                    || train.StopIndex >= static_cast<int>(service->Stops.size()))
                {
                    errorMsg = "固定时刻表列车站序越界：train="
                        + std::to_string(train.TrainID)
                        + " service=" + std::to_string(train.ServiceID)
                        + " stop_index=" + std::to_string(train.StopIndex);
                    return false;
                }
                const TimetableStop& stop = service->Stops[train.StopIndex];
                if (train.CurrentStationID >= 0
                    && train.CurrentStationID != stop.StationID)
                {
                    errorMsg = "固定时刻表列车当前站与计划站不符：train="
                        + std::to_string(train.TrainID)
                        + " current=" + std::to_string(train.CurrentStationID)
                        + " planned=" + std::to_string(stop.StationID);
                    return false;
                }
                if (train.Direction != service->Direction)
                {
                    errorMsg = "固定时刻表列车方向与乘务不符：train="
                        + std::to_string(train.TrainID)
                        + " service=" + std::to_string(train.ServiceID);
                    return false;
                }
            }
        }

        std::set<int> assignedTrains;
        for (std::map<int, Station>::const_iterator it = Stations.begin();
             it != Stations.end(); ++it)
        {
            const Station& station = it->second;
            for (std::map<int, int>::const_iterator p = station.PlatformTrainMap.begin();
                 p != station.PlatformTrainMap.end(); ++p)
            {
                if (Trains.find(p->second) == Trains.end())
                {
                    errorMsg = "站台股道引用不存在的列车：station=" +
                        std::to_string(it->first) + " train=" + std::to_string(p->second);
                    return false;
                }
                if (!assignedTrains.insert(p->second).second)
                {
                    errorMsg = "列车同时占用多个站台股道：train=" + std::to_string(p->second);
                    return false;
                }
            }
            if (station.GetOccupiedStablingTrackCount() > station.GetStablingTrackCount())
            {
                errorMsg = "折返线占用超过物理数量：station=" + std::to_string(it->first);
                return false;
            }
        }

        for (size_t i = 0; i < OwnedFields.size(); ++i)
        {
            const std::vector<int> occupied = OwnedFields[i]->GetOccupyingTrainIDs();
            if (occupied.size() > 1)
            {
                errorMsg = "单线区间被多列车占用：field=" +
                    std::to_string(OwnedFields[i]->GetFieldID());
                return false;
            }
            for (size_t k = 0; k < occupied.size(); ++k)
                if (Trains.find(occupied[k]) == Trains.end())
                {
                    errorMsg = "区间引用不存在的列车：field=" +
                        std::to_string(OwnedFields[i]->GetFieldID());
                    return false;
                }
        }

        for (std::map<std::pair<int, int>, std::vector<QueueEntry> >::const_iterator q =
                 StationWaitingQueues.begin(); q != StationWaitingQueues.end(); ++q)
            for (size_t i = 0; i < q->second.size(); ++i)
                if (Passengers.find(q->second[i].ID) == Passengers.end())
                {
                    errorMsg = "候车队列引用不存在的乘客：passenger=" +
                        std::to_string(q->second[i].ID);
                    return false;
                }
        errorMsg.clear();
        return true;
    }

    // ==================== 站台移动（社会力模型 + 连续坐标地图；鸟群算法 Boids 已删除） ====================
    std::map<int, PedestrianPool> StationPedestrianPools;      // 站台 -> 社会力行人 SoA 实体池（ECS）

    // ==================== 站台平面图调试绘制 ====================
    std::vector<int> DebugDrawStations;                        // 每个仿真刻末绘制平面图的站台ID列表（空 = 不绘制）

    // 仿真线程相关
    std::thread SimulationThread;               // 后台仿真线程
    bool IsThreadRunning;                       // 线程是否正在运行

    // 现实时间计时
    std::chrono::steady_clock::time_point SimulationStartTime;  // 仿真开始时的现实时间
    std::string SimulationStartTimeStr;          // 仿真开始时的实际时间（格式化字符串）
    double ElapsedWallTime;                     // 仿真运行现实耗时（秒）

    // 函数声明
    void Reset()                               // 重置仿真
    {
        for (size_t i = 0; i < OwnedFields.size(); ++i) delete OwnedFields[i];
        OwnedFields.clear();
        // 重置仿真控制变量
        CurrentStep = 0;
        CurrentTime = 0;
        IsRunning = false;
        IsPaused = false;

        // 重置自增ID
        NextPassengerID = 1;
        NextEventUID = 1;

        // 清空数据容器
        Passengers.clear();
        StationEntranceQueues.clear();
        StationWaitingQueues.clear();
        StationAlightingQueues.clear();
        StationLeavingQueues.clear();
        StationMaps.clear();
        StationPedestrianPools.clear();     // 清空社会力行人池
        ConditionValues.clear();

        // 重置列车运行模型
        Trains.clear();
        TrainAlightingRecords.clear();
        Stations.clear();
        TheLine = Line();
        StopInfos.Clear();
        TrainSets.Clear();
        StationTransfers.Clear();
        Timetable.Clear();
        ScheduleMode = TRAIN_SCHEDULE_DYNAMIC;
        StartedServiceCount = 0;
        CompletedServiceCount = 0;
        NextOriginDispatchTime.clear();
        SkippedTrainStops.clear();
        NextTrainID = 1;
        LeftBehindTotal = 0;
        LeftBehindByStation.clear();

        // 重置事件队列（含条件占用时刻表）
        EventQueue.Reset();

        // 重置站台事件2/事件19/事件26/事件33调度记录表
        Event2ScheduleMap.clear();
        BoardingScheduleMap.clear();
        AlightingScheduleMap.clear();
        LeaveScheduleMap.clear();

        // 重置统计信息
        Stats = SimulationStats();

        // 重置现实时间计时
        ElapsedWallTime = 0.0;
    }

    void Initialize()
    {
        WuDRConfig config;
        BuildDefaultWuDRConfig(config);
        std::string errorMsg;
        if (!Initialize(config, errorMsg))
            DebugLog("错误", "仿真初始化失败：" + errorMsg, 0);
    }

    bool Initialize(const WuDRConfig& config, std::string& errorMsg,
                    bool clearDebugLog = true)
    {
        return InitializeInternal(config, nullptr, errorMsg, clearDebugLog);
    }

    bool InitializeWithTimetable(const WuDRConfig& config,
                                 const TrainTimetable& timetable,
                                 std::string& errorMsg,
                                 bool clearDebugLog = true)
    {
        return InitializeInternal(config, &timetable, errorMsg, clearDebugLog);
    }

private:
    bool InitializeInternal(const WuDRConfig& config,
                            const TrainTimetable* suppliedTimetable,
                            std::string& errorMsg,
                            bool clearDebugLog)
    {
        if (clearDebugLog)
            ClearDebugLog();
        DebugLog("列车初始化", "开始初始化线路、车站与列车调度状态", 0);

        // 重置仿真状态，确保从干净状态开始
        Reset();

        // 初始化条件值表，设置默认条件值
        // 站台容量：全局软约束（列车模型下候车乘客在站台等待列车可长达 200s，
        // 1000 全局容量易被占满并阻塞上下车，放宽至 10000 保持"不硬性限制密度"的定位）
        if (!ApplyWuDRConfig(config, TheLine, Stations, ConditionValues, errorMsg))
        {
            DebugLog("错误", "应用默认线路/车站配置失败：" + errorMsg, 0);
            return false;
        }
        DebugLog("列车初始化", "配置应用完成：线路=" + TheLine.LineName
                 + "，车站数=" + std::to_string(TheLine.GetStationCount())
                 + "，折返=" + std::string(TheLine.GetTurnbackEnabled() ? "开" : "关")
                 + "，仿真时长=" + std::to_string(SimulationTime) + "s", 0);

        ConditionValues[COND_TRANSFER_CHANNEL] = 1;          // 换乘通道可用
        ConditionValues[COND_TRAIN_OPERATIONAL] = 1;         // 列车运行正常
        COND_ENTRANCE_GATE_SUM = 5;                          // 车站进站闸机数量
        COND_EXIT_GATE_SUM = 5;                              // 车站出站闸机数量
        // COND_ENTRANCE_GATE / COND_EXIT_GATE 已改为站台独立（每个站台独立ID），
        // 分别在 EnterPlatform / LeaveStationProcessing 事件中惰性初始化
        COND_DOOR_CLEAR_SUM = 10;                            // 每车厢车门可通过人数（仿闸机：每列车每车厢独立）
        ConditionValues[COND_PLATFORM_OPERATIONAL] = 1;      // 站台运行正常

        for (int stationID = 1; stationID <= TheLine.GetStationCount(); ++stationID)
        {
            Station* station = GetStation(stationID);
            if (station == nullptr) continue;
            DebugLog("列车初始化", "初始化车站：站ID=" + std::to_string(stationID)
                     + "，站名=" + station->StationName
                     + "，站台数=" + std::to_string(station->GetPlatformCount())
                     + "，折返线=" + std::to_string(station->GetStablingTrackCount())
                     + "，反向换乘=" + std::string(station->HasOppositeTransfer() ? "开" : "关"),
                     0);
            EnsureStationMap(StationMaps, stationID);
            StationEntranceQueues[stationID].clear();
            StationAlightingQueues[stationID].clear();
            StationLeavingQueues[stationID].clear();
            if (station->HasOppositeTransfer())
            {
                StationTransfers.AddLink(stationID, stationID, DIRECTION_UP, DIRECTION_DOWN,
                                         station->GetOppositeTransferTime(),
                                         station->GetOppositeTransferMaxQueue(), "同站反向换乘");
                StationTransfers.AddLink(stationID, stationID, DIRECTION_DOWN, DIRECTION_UP,
                                         station->GetOppositeTransferTime(),
                                         station->GetOppositeTransferMaxQueue(), "同站反向换乘");
            }
        }

        const std::vector<int>& fieldIDs = TheLine.GetFieldIDs();
        for (size_t i = 0; i < fieldIDs.size(); ++i)
        {
            const int fieldID = fieldIDs[i];
            const int direction = (fieldID >= MakeDownFieldID(0)) ? DIRECTION_DOWN : DIRECTION_UP;
            const int fromStationID = (direction == DIRECTION_UP)
                ? fieldID - MakeUpFieldID(0) : fieldID - MakeDownFieldID(0);
            const int toStationID = TheLine.GetNextStationID(direction, fromStationID);
            if (toStationID < 0) continue;
            FieldModel* field = new FieldModel(fieldID, TheLine.LineID, fromStationID, toStationID,
                                               direction, 1200, TRAIN_SECTION_TIME);
            field->FullRunTime = TRAIN_SECTION_TIME + 5;
            field->DesignSpeedLimit = TheLine.DesignSpeed;
            field->MinTrackingHeadway = TheLine.MinTrackingHeadway;
            OwnedFields.push_back(field);
            TheLine.RegisterField(fieldID, field);
            DebugLog("列车初始化", "建立区间：ID=" + std::to_string(fieldID)
                     + "，" + std::to_string(fromStationID) + "->" + std::to_string(toStationID)
                     + "，运行时分=" + std::to_string(field->GetFullRunTime()) + "s", 0);
        }

        // 车厢容量/车门条件：由 GenerateTrainTimetable 按"列车×车厢"独立初始化
    // （COND_CAR_CAPACITY_BASE / COND_DOOR_CLEAR_BASE + TrainID*车厢数 + 车厢ID）

        ScheduleMode = config.ScheduleMode;
        if (ScheduleMode == TRAIN_SCHEDULE_TIMETABLE)
        {
            if (suppliedTimetable != nullptr)
                Timetable = *suppliedTimetable;
            else if (!Timetable.LoadFromFile(config.ScheduleFilePath, TheLine, errorMsg))
            {
                DebugLog("错误", "时刻表初始化失败：" + errorMsg, 0);
                return false;
            }
            if (!ValidateTimetableForSimulation(errorMsg))
            {
                DebugLog("错误", "时刻表运行可行性校验失败：" + errorMsg, 0);
                return false;
            }
        }

        // 只生成首轮首站到站事件，后续站次由事件50/51继续派生。
        GenerateTrainTimetable(*this);

        // 设置仿真初始状态
        CurrentStep = 0;
        CurrentTime = 0;
        IsRunning = false;
        IsPaused = false;
        errorMsg.clear();
        DebugLog("列车初始化", "初始化完成：列车数=" + std::to_string(Trains.size())
                 + "，区间数=" + std::to_string(OwnedFields.size())
                 + "，时刻表事件=" + std::to_string(EventQueue.GetEventCount()), 0);
        return true;
    }

public:
    bool ValidateTimetableForSimulation(std::string& errorMsg) const
    {
        if (ScheduleMode != TRAIN_SCHEDULE_TIMETABLE)
        {
            errorMsg.clear();
            return true;
        }

        const std::vector<TimetableService>& services = Timetable.GetServices();
        if (services.empty())
        {
            errorMsg = "固定时刻表模式没有有效乘务";
            return false;
        }

        for (size_t i = 0; i < services.size(); ++i)
        {
            const TimetableService& service = services[i];
            for (size_t stopIndex = 0; stopIndex < service.Stops.size(); ++stopIndex)
            {
                const TimetableStop& stop = service.Stops[stopIndex];
                if (stop.bStop)
                {
                    const Station* station = GetStation(stop.StationID);
                    if (station == nullptr)
                    {
                        errorMsg = "时刻表引用不存在的车站：service_id="
                            + std::to_string(service.ServiceID)
                            + "，station_id=" + std::to_string(stop.StationID);
                        return false;
                    }
                    const int minStop = station->GetMinStopTime(service.Direction);
                    if (stop.MinDwell < minStop)
                    {
                        errorMsg = "min_dwell 小于车站最小停站时分：service_id="
                            + std::to_string(service.ServiceID)
                            + "，train_no=" + service.TrainNo
                            + "，stop_index=" + std::to_string(stopIndex)
                            + "，min_dwell=" + std::to_string(stop.MinDwell)
                            + "，station_min=" + std::to_string(minStop);
                        return false;
                    }
                }

                if (stopIndex + 1 >= service.Stops.size()) continue;
                const TimetableStop& next = service.Stops[stopIndex + 1];
                const int fieldID =
                    TheLine.GetFieldBetweenStations(stop.StationID, next.StationID);
                if (fieldID < 0 || TheLine.GetField(fieldID) == nullptr)
                {
                    errorMsg = "时刻表相邻站之间缺少区间：service_id="
                        + std::to_string(service.ServiceID)
                        + "，from=" + std::to_string(stop.StationID)
                        + "，to=" + std::to_string(next.StationID);
                    return false;
                }
                const int minRun =
                    TheLine.GetRunTimeAt(fieldID, stop.PlannedDepartureTime);
                const int earliestArrival =
                    stop.PlannedDepartureTime + minRun;
                if (next.PlannedArrivalTime < earliestArrival)
                {
                    errorMsg = "时刻表计划不可行：service_id="
                        + std::to_string(service.ServiceID)
                        + "，train_no=" + service.TrainNo
                        + "，stop_index=" + std::to_string(stopIndex)
                        + "，planned_departure="
                        + std::to_string(stop.PlannedDepartureTime)
                        + "，next_planned_arrival="
                        + std::to_string(next.PlannedArrivalTime)
                        + "，minimum_run=" + std::to_string(minRun);
                    return false;
                }
            }
        }
        errorMsg.clear();
        return true;
    }

    // 指定站台平面图调试绘制：每个仿真刻末输出指定站台（可多个）的网格平面图。
    // 输出经 DebugLog("站台绘制", ...)，需 SetDebugLogCategoryEnabled("站台绘制", true)
    // 且总开关 SetDebugLogEnabled(true) 时才会输出（符号说明见文件末尾 DrawStationDebug 实现）。
    // 在 Initialize() 之后、Start() 之前调用。
    void SetDebugDrawStations(const std::vector<int>& stationIDs) { DebugDrawStations = stationIDs; }
    void DrawStationDebug();                                   // 声明（实现在文件末尾）

    void Start()                               // 启动仿真（后台线程）
    {
        // 记录现实时间起点
        SimulationStartTime = std::chrono::steady_clock::now();
        {
            auto now = std::chrono::system_clock::now();
            std::time_t nowTimeT = std::chrono::system_clock::to_time_t(now);
            std::tm* nowTM = std::localtime(&nowTimeT);
            char timeStr[64];
            std::strftime(timeStr, sizeof(timeStr), "%Y-%m-%d %H:%M:%S", nowTM);
            SimulationStartTimeStr = timeStr;
        }
        ElapsedWallTime = 0.0;

        DebugLog("仿真", "启动仿真...", 0);
        if (IsThreadRunning)
        {
            return; // 线程已在运行中，避免重复启动
        }

        IsRunning = true;
        IsPaused = false;
        IsThreadRunning = true;
        SimulationThread = std::thread(&Simulation::Run, this);
    }

    void WaitForCompletion()                   // 等待仿真线程结束并计算统计
    {
        if (SimulationThread.joinable())
        {
            SimulationThread.join();
        }
        IsThreadRunning = false;

        // 计算现实时间耗时
        auto endTime = std::chrono::steady_clock::now();
        ElapsedWallTime = std::chrono::duration<double>(endTime - SimulationStartTime).count();

        // 记录到调试日志
        DebugLog("仿真", "仿真运行现实耗时: " + std::to_string(ElapsedWallTime) + " 秒", CurrentTime);

        // 线程已结束，安全地计算统计信息
        CalculateStats();
    }

    void Run()                                 // 运行仿真
    {
        DebugLog("调试", "Run() 线程已启动！", CurrentTime);
        DebugLog("调试", "MaxSteps=" + std::to_string(MaxSteps) + ", SimulationTime=" + std::to_string(SimulationTime), CurrentTime);
        // 设置为运行状态
        IsRunning = true;

        // 主仿真循环：按仿真时间步进（每秒一个迭代周期）
        // 每次迭代代表 1 秒仿真时间，调用 Tick 生成当前时间事件并处理到期事件
        while (IsRunning && CurrentStep < MaxSteps && CurrentTime < SimulationTime)
        {
            // 检查暂停状态，如果暂停则等待一小段时间再检查
            while (IsPaused && IsRunning)
            {
                std::this_thread::sleep_for(std::chrono::milliseconds(10));
            }

            // 如果在暂停等待期间被停止，则退出循环
            if (!IsRunning)
            {
                break;
            }

            // 每秒调用 Tick 函数，根据当前仿真时间生成事件并入队
            Tick(CurrentTime);

            // 处理当前时间点所有已到期的事件（时间戳 <= 当前仿真时间）
            ProcessDueEvents();

            // 等待超时检测：当前时刻是否有等待超时的乘客（有则使其在当前站出站并记录弃乘）
            CheckWaitTimeout(*this, CurrentTime);

            // 调试：每个仿真刻最后绘制指定站台平面图（类别"站台绘制"开启时输出）
            DrawStationDebug();

            // 推进仿真时间（1秒）
            CurrentTime++;

            // 增加步数计数
            CurrentStep++;
        }

        // 仿真结束，停止运行
        IsRunning = false;
    }

    void Step()                                // 执行一步仿真（处理单个事件）
    {
        // 检查队列是否为空
        if (EventQueue.IsEmpty())
        {
            return;
        }

        // 从事件队列中取出下一个事件
        EventNode* event = EventQueue.Dequeue();
        if (event == nullptr)
        {
            return;
        }

        // 处理事件
        bool success = ProcessEvent(event);
        if (success)
        {
            // 事件处理成功，更新条件值
            UpdateConditions(event);

            // 记录事件日志
            RecordEventLog(event);

            // 统计已处理事件数
            Stats.TotalEventsProcessed++;
        }
    }

    void ProcessDueEvents()                    // 处理当前时间点所有到期事件
    {
        // C07：每 tick 先裁掉时刻表中 Timestamp < 当前时刻 的过期条目
        // （这些事件已在之前的 tick 执行并结算，正常情况下其条目已被 RemoveConditionTimelineEntry 移除，
        //   此处为兜底，避免遗漏导致查询变慢/占用误判）
        EventQueue.TrimTimelineBefore(CurrentTime);

        // 循环处理所有时间戳 <= 当前仿真时间的到期事件
        while (!EventQueue.IsEmpty())
        {
            EventNode* nextEvent = EventQueue.Peek();
            if (nextEvent == nullptr || nextEvent->Timestamp > CurrentTime)
            {
                break;  // 无更多到期事件，退出循环
            }
            Step();
        }
        CleanupOrphanedTrainResources();
    }

    void Tick(int currentTime);                // 每秒调用的时间事件处理函数（声明，实现在文件末尾）


    void Stop()                                // 停止仿真
    {
        // 停止仿真
        IsRunning = false;
        IsPaused = false;
    }

    void Pause()                               // 暂停仿真
    {
        // 暂停仿真，保持当前状态以便后续恢复
        IsPaused = true;
    }

    void Resume()                              // 恢复仿真
    {
        // 从暂停状态恢复仿真运行
        if (CurrentStep < MaxSteps && CurrentTime < SimulationTime)
        {
            IsPaused = false;
        }
    }

    // 事件处理
    bool EnqueueEvent(EventNode* event)        // 将事件入队（含时间戳分配）
    {
        // 委托给 EventQueue 处理时间戳分配、条件时刻表更新和入队操作
        return EventQueue.Enqueue(event, SimulationTime, ConditionValues);
    }

    // 入队并留痕（P0-1）：
    //   EventQueue 在 Priority <= 0 时走 AssignTimeStamp，若前置条件在 [Earliest, Latest] 内排不上
    //   就直接返回 false —— 调用方若忽略返回值，整批事件（事件2 进站 / 19 上车 / 26 下车 / 33 离站 /
    //   44 状态转移开始）会被**静默丢弃**，现象是"某站台整批不再处理、人数卡住"且没有任何日志。
    //   本函数统一把这种情况记到"错误"类别（默认静默，需 SetDebugLogCategoryEnabled("错误", true)）。
    //   what：调用点说明（如"事件26 下车处理重调度"），用于定位是哪条链路丢的。
    bool EnqueueEventLogged(EventNode* event, const char* what)
    {
        if (event == nullptr)
        {
            DebugLog("错误", std::string("事件入队失败：事件指针为空（") +
                     (what ? what : "未命名调用点") + "）", CurrentTime);
            return false;
        }
        const int eventID = event->EventID;
        const int eventUID = event->EventUID;
        const int earliest = event->Constraint.EarliestTime;
        const int latest = event->Constraint.LatestTime;
        const std::vector<ConditionRequirement> preconditions =
            event->PreconditionID;
        if (EnqueueEvent(event)) return true;

        // 类别关闭时不构造细节字符串（与 DebugLog 宏的惰性求值口径一致）
        if (IsDebugLogCategoryEnabled("错误"))
        {
            std::string desc = std::string("事件入队失败（前置条件在时间窗内无法满足，事件被丢弃）：") +
                               (what ? what : "未命名调用点") +
                               " 事件ID=" + std::to_string(eventID) +
                               " UID=" + std::to_string(eventUID) +
                               " 期望时刻=" + std::to_string(earliest) +
                               " 最晚时刻=" + std::to_string(latest) +
                               " 前置条件数=" + std::to_string((int)preconditions.size());
            for (size_t i = 0; i < preconditions.size(); ++i)
            {
                const ConditionRequirement& req = preconditions[i];
                std::map<int, int>::const_iterator cv = ConditionValues.find(req.ConditionID);
                desc += " [cond" + std::to_string(req.ConditionID) + " 当前=" +
                        (cv == ConditionValues.end() ? std::string("未初始化") : std::to_string(cv->second)) +
                        " 要求op" + std::to_string((int)req.Op) + "=" + std::to_string(req.Value) + "]";
            }
            DebugLogInternal("错误", desc, CurrentTime);
        }
        return false;
    }

    bool ProcessEvent(EventNode* event)        // 处理单个事件
    {
        if (event == nullptr)
        {
            return false;
        }
        // std::cout << "T: " << CurrentTime << " | 事件ID: " << event->EventID << std::endl;
        // std::cout << "处理事件: " << event->EventID << std::endl;
        // 设置事件状态为执行中
        event->SetStatus(EVENT_EXECUTING);

        // 执行事件逻辑（调用子类的Execute实现）
        event->Execute();

        // 设置事件状态为已完成
        event->SetStatus(EVENT_COMPLETED);
        // std::cout << "处理事件结束: " << event->EventID << std::endl;

        return true;
    }

    void UpdateConditions(EventNode* event)    // 更新条件值
    {
        if (event == nullptr)
        {
            return;
        }

        // 应用事件的条件更新：将事件产生的条件变化量累加到当前条件值表中
        for (const auto& update : event->ConditionUpdates)
        {
            ConditionValues[update.first] += update.second;
        }

        // 条件占用时刻表：事件已执行，其占用/释放已并入 ConditionValues，
        // 从时刻表移除该事件条目（时刻表仅保留未执行事件的计划变化量，
        // 供 AssignTimeStamp 分配后续事件时间戳时做条件冲突检查）
        EventQueue.TimelineManager.RemoveConditionTimelineEntry(event->Timestamp, event->ConditionUpdates);
    }

    void RecordEventLog(EventNode* event)      // 记录事件日志
    {
        if (event == nullptr)
        {
            return;
        }

        // 构建事件日志信息
        std::stringstream ss;
        ss << "事件ID: " << event->EventID
           << " | 事件UID: " << event->EventUID
           << " | 类别: " << event->EventCategoryStr
           << " | 阶段: " << (event->EventStage == EVENT_BEGIN ? "开始" :
                              event->EventStage == EVENT_END ? "结束" : "瞬时")
           << " | 状态: " << (event->Status == EVENT_COMPLETED ? "已完成" :
                              event->Status == EVENT_EXECUTING ? "执行中" :
                              event->Status == EVENT_CANCELLED ? "已取消" : "待执行")
           << " | 关联实体: " << event->EntityRef;

        DebugLog("事件日志", ss.str(), CurrentTime);
    }

    // 统计与输出
    void CalculateStats()                      // 计算统计信息
    {
        // 统计各类乘客数量
        int totalPassengers = 0;
        int totalDeparted = 0;
        int totalAbandoned = 0;
        int totalEvacuated = 0;
        int totalWaitTime = 0;
        int totalTravelTime = 0;
        int waitTimeCount = 0;
        int travelTimeCount = 0;

        for (const auto& pair : Passengers)
        {
            const Passenger& passenger = pair.second;
            totalPassengers++;

            // 按状态统计
            if (passenger.Status == PS_DEPARTED)
            {
                totalDeparted++;
            }
            else if (passenger.Status == PS_ABANDONED)
            {
                totalAbandoned++;
            }
            else if (passenger.Status == PS_EVACUATED)
            {
                totalEvacuated++;
            }

            // 统计等待时间（使用仿真结束时的当前时间）
            int waitTime = passenger.GetTotalWaitTime(CurrentTime);
            if (waitTime > 0)
            {
                totalWaitTime += waitTime;
                waitTimeCount++;
            }

            // 统计行程时间
            int travelTime = passenger.GetTotalTravelTime(CurrentTime);
            if (travelTime > 0)
            {
                totalTravelTime += travelTime;
                travelTimeCount++;
            }
        }

        // 填充统计信息
        Stats.TotalPassengers = totalPassengers;
        Stats.TotalDeparted = totalDeparted;
        Stats.TotalAbandoned = totalAbandoned;
        Stats.TotalEvacuated = totalEvacuated;
        Stats.AverageWaitTime = (waitTimeCount > 0) ? 
            static_cast<double>(totalWaitTime) / waitTimeCount : 0.0;
        Stats.AverageTravelTime = (travelTimeCount > 0) ? 
            static_cast<double>(totalTravelTime) / travelTimeCount : 0.0;
        Stats.TotalRescheduleCount = EventQueue.GetRescheduleCount();
    }

    void OutputResults() const                 // 输出仿真结果
    {
        std::cout << "========================================\n";
        std::cout << "        仿真结果统计\n";
        std::cout << "========================================\n";
        std::cout << "【基本参数】\n";
        std::cout << "  仿真总时长:        " << SimulationTime << " 秒\n";
        std::cout << "  最大迭代步数:      " << MaxSteps << "\n";
        std::cout << "  实际执行步数:      " << CurrentStep << "\n";
        std::cout << "  仿真结束时间:      " << CurrentTime << " 秒\n";
        std::cout << "  开始实际时间:      " << SimulationStartTimeStr << "\n";
        std::cout << "  现实运行耗时:      " << std::fixed << std::setprecision(3)
                  << ElapsedWallTime << " 秒\n";
        std::cout << "----------------------------------------\n";
        std::cout << "【乘客统计】\n";
        std::cout << "  总乘客数:          " << Stats.TotalPassengers << "\n";
        std::cout << "  已离站人数:        " << Stats.TotalDeparted << "\n";
        std::cout << "  弃乘人数:          " << Stats.TotalAbandoned << "\n";
        std::cout << "  已疏散人数:        " << Stats.TotalEvacuated << "\n";
        std::cout << "  其中因拥挤未上车:  " << Stats.AbandonedByCongestion << "（含满员/排队上不去）" << "\n";
        std::cout << "  列车开出时没上去:   " << LeftBehindTotal << " 人次（挤不上车，含之后继续等车的）" << "\n";
        std::cout << "  进站晚/无车可乘:   " << Stats.AbandonedNoTrain << "（等待期间无可乘列车到站，不计入拥挤弃乘）" << "\n";
        std::cout << "  换乘人数:          " << Stats.TotalTransfers << "\n";
        std::cout << "  未完成人数:        " << (Stats.TotalPassengers - Stats.TotalDeparted 
                    - Stats.TotalAbandoned - Stats.TotalEvacuated) << "\n";
        std::cout << "----------------------------------------\n";
        std::cout << "【时间统计】\n";
        std::cout << "  平均等待时间:      " << std::fixed << std::setprecision(2)
                  << Stats.AverageWaitTime << " 秒\n";
        std::cout << "  平均行程时间:      " << std::fixed << std::setprecision(2)
                  << Stats.AverageTravelTime << " 秒\n";
        std::cout << "----------------------------------------\n";
        std::cout << "【时刻表执行】\n";
        std::cout << "  调度模式:          "
                  << (ScheduleMode == TRAIN_SCHEDULE_TIMETABLE ? "timetable" : "dynamic") << "\n";
        std::cout << "  计划服务数:        " << Timetable.GetServices().size() << "\n";
        std::cout << "  已启动服务数:      " << StartedServiceCount << "\n";
        std::cout << "  已完成服务数:      " << CompletedServiceCount << "\n";
        std::cout << "  离站样本数:        " << TheLine.DepartureDelaySampleCount << "\n";
        std::cout << "  离站正点率:        " << std::fixed << std::setprecision(2)
                  << TheLine.GetDepartureOnTimeRate() * 100.0 << "%\n";
        std::cout << "  平均离站晚点:      " << TheLine.GetAverageDepartureDelay() << " 秒\n";
        std::cout << "  最大离站晚点:      " << TheLine.GetMaxDepartureDelay() << " 秒\n";
        std::cout << "  平均到站晚点:      " << TheLine.GetAverageArrivalDelay() << " 秒\n";
        std::cout << "  最大到站晚点:      " << TheLine.GetMaxArrivalDelay() << " 秒\n";
        std::cout << "  提前离站数:        " << TheLine.EarlyDepartureCount << "\n";
        std::cout << "----------------------------------------\n";
        std::cout << "【事件统计】\n";
        std::cout << "  已处理事件总数:    " << Stats.TotalEventsProcessed << "\n";
        std::cout << "  总重调度次数:      " << Stats.TotalRescheduleCount << "\n";
        std::cout << "========================================\n";
    }

    // 输出仿真结果到文件（默认保存到当前目录）
    // includeDetails = false 时**只写"总报告"**（基本参数/乘客统计/时间统计/事件统计），
    // 不写乘客日志、事件日志、调试日志等各小项报告（main.cpp 用该模式）。
    void OutputToFile(const std::string& filePath = "simulation_report.txt", bool includeDetails = true) const
    {
        // 使用 Common.h 中的 ResolveFilePath 解析路径
        std::string finalPath = ResolveFilePath(filePath);

        // 打开指定路径文件
        std::ofstream outFile(finalPath.c_str());
        if (!outFile.is_open())
        {
            DebugLog("仿真", "错误: 无法创建输出文件 '" + finalPath + "'", CurrentTime);
            return;
        }
        

        outFile << "========================================\n";
        outFile << "        轨道交通仿真报告\n";
        outFile << "========================================\n";
        outFile << "【基本参数】\n";
        outFile << "  仿真总时长:        " << SimulationTime << " 秒\n";
        outFile << "  最大迭代步数:      " << MaxSteps << "\n";
        outFile << "  实际执行步数:      " << CurrentStep << "\n";
        outFile << "  仿真结束时间:      " << CurrentTime << " 秒\n";
        outFile << "  开始实际时间:      " << SimulationStartTimeStr << "\n";
        outFile << "  现实运行耗时:      " << std::fixed << std::setprecision(3)
                << ElapsedWallTime << " 秒\n";
        outFile << "----------------------------------------\n";
        outFile << "【乘客统计】\n";
        outFile << "  总乘客数:          " << Stats.TotalPassengers << "\n";
        outFile << "  已离站人数:        " << Stats.TotalDeparted << "\n";
        outFile << "  弃乘人数:          " << Stats.TotalAbandoned << "\n";
        outFile << "  已疏散人数:        " << Stats.TotalEvacuated << "\n";
        outFile << "  其中因拥挤未上车:  " << Stats.AbandonedByCongestion << "\n";
    outFile << "  列车开出时没上去:   " << LeftBehindTotal << " 人次\n";
        outFile << "  进站晚/无车可乘:   " << Stats.AbandonedNoTrain << "\n";
        outFile << "  换乘人数:          " << Stats.TotalTransfers << "\n";
        outFile << "  未完成人数:        " << (Stats.TotalPassengers - Stats.TotalDeparted
                    - Stats.TotalAbandoned - Stats.TotalEvacuated) << "\n";
        outFile << "----------------------------------------\n";
        outFile << "【时间统计】\n";
        outFile << "  平均等待时间:      " << std::fixed << std::setprecision(2)
                << Stats.AverageWaitTime << " 秒\n";
        outFile << "  平均行程时间:      " << std::fixed << std::setprecision(2)
                << Stats.AverageTravelTime << " 秒\n";
        outFile << "----------------------------------------\n";
        outFile << "【时刻表执行】\n";
        outFile << "  调度模式:          "
                << (ScheduleMode == TRAIN_SCHEDULE_TIMETABLE ? "timetable" : "dynamic") << "\n";
        outFile << "  计划服务数:        " << Timetable.GetServices().size() << "\n";
        outFile << "  已启动服务数:      " << StartedServiceCount << "\n";
        outFile << "  已完成服务数:      " << CompletedServiceCount << "\n";
        outFile << "  离站样本数:        " << TheLine.DepartureDelaySampleCount << "\n";
        outFile << "  离站正点率:        " << std::fixed << std::setprecision(2)
                << TheLine.GetDepartureOnTimeRate() * 100.0 << "%\n";
        outFile << "  平均离站晚点:      " << TheLine.GetAverageDepartureDelay() << " 秒\n";
        outFile << "  最大离站晚点:      " << TheLine.GetMaxDepartureDelay() << " 秒\n";
        outFile << "  平均到站晚点:      " << TheLine.GetAverageArrivalDelay() << " 秒\n";
        outFile << "  最大到站晚点:      " << TheLine.GetMaxArrivalDelay() << " 秒\n";
        outFile << "  提前离站数:        " << TheLine.EarlyDepartureCount << "\n";
        outFile << "----------------------------------------\n";
        outFile << "【事件统计】\n";
        outFile << "  已处理事件总数:    " << Stats.TotalEventsProcessed << "\n";
        outFile << "  总重调度次数:      " << Stats.TotalRescheduleCount << "\n";
        outFile << "========================================\n";

        // 输出乘客日志（开关：SetPassengerLogEnabled）
        if (IsPassengerLogEnabled())
        {
            outFile << "\n\n";
            outFile << "========================================\n";
            outFile << "        乘客日志\n";
            outFile << "========================================\n";
            outFile << std::left << std::setw(10) << "乘客ID"
                    << std::setw(10) << "起始站"
                    << std::setw(10) << "目标站"
                    << std::setw(12) << "到达时间"
                    << std::setw(10) << "状态"
                    << std::setw(10) << "等待时间"
                    << std::setw(10) << "行程时间"
                    << "\n";
            outFile << "----------------------------------------\n";

            for (const auto& pair : Passengers)
            {
                const Passenger& passenger = pair.second;
                outFile << std::left << std::setw(10) << passenger.PassengerID
                        << std::setw(10) << passenger.StartStationID
                        << std::setw(10) << passenger.DestinationStationID
                        << std::setw(12) << passenger.ArrivalTime
                        << std::setw(10) << static_cast<int>(passenger.Status)
                        << std::setw(10) << passenger.GetTotalWaitTime(CurrentTime)
                        << std::setw(10) << passenger.GetTotalTravelTime(CurrentTime)
                        << "\n";
            }
            outFile << "========================================\n";
        }

        // 输出详细乘客日志（开关：SetPassengerLogEnabled）
        if (IsPassengerLogEnabled())
        {
            outFile << "\n\n";
            outFile << "========================================\n";
            outFile << "        详细乘客日志\n";
            outFile << "========================================\n";
            outFile << std::left << std::setw(10) << "乘客ID"
                    << std::setw(10) << "起始站"
                    << std::setw(10) << "目标站"
                    << std::setw(12) << "到达时间"
                    << std::setw(10) << "状态"
                    << std::setw(10) << "等待时间"
                    << std::setw(10) << "行程时间"
                    << "\n";
            outFile << "----------------------------------------\n";
            for (const auto& pair : Passengers)
            {
                const Passenger& passenger = pair.second;
                outFile << std::left << std::setw(10) << passenger.PassengerID
                        << std::setw(10) << passenger.StartStationID
                        << std::setw(10) << passenger.DestinationStationID
                        << std::setw(12) << passenger.ArrivalTime
                        << std::setw(10) << static_cast<int>(passenger.Status)
                        << std::setw(10) << passenger.GetTotalWaitTime(CurrentTime)
                        << std::setw(10) << passenger.GetTotalTravelTime(CurrentTime)
                        << "\n";
            }
            outFile << "========================================\n";
        }

        // 输出事件日志（仅 includeDetails=true；main.cpp 只要总报告）
        if (includeDetails)
        {
            outFile << "\n\n";
            outFile << "========================================\n";
            outFile << "        事件日志\n";
            outFile << "========================================\n";
            outFile << "仿真时间: " << CurrentTime << " 秒\n";
            outFile << "当前步数: " << CurrentStep << " / " << MaxSteps << "\n";
            outFile << "队列中事件数: " << EventQueue.GetEventCount() << "\n";
            outFile << "========================================\n";

            // 输出调试日志（由 DebugLogger.h 封装）
            OutputDebugLogToFile(outFile);
        }

        outFile.close();
    }

    void OutputPassengerLog() const            // 输出乘客日志（已移至报告文件）
    {
        // 内容已移至 OutputToFile() 中
    }

    void OutputEventLog() const                // 输出事件日志（已移至报告文件）
    {
        // 内容已移至 OutputToFile() 中
    }
};

// 在 Simulation 类完整定义之后包含乘客生成事件头文件
// 此头文件定义了 GeneratePassengersAtTime 等函数，供 Tick() 调用
#include "Implementation/PassengerGenerationEvents.h"

// 在 Simulation 类完整定义之后包含上下车事件头文件
// 此头文件定义了 BoardingProcessing（事件19）等上车流程事件，供 Tick() 调用
#include "Implementation/BoardingAlightingEvents.h"

// 在 Simulation 类完整定义之后包含离站事件头文件
// 此头文件定义了 LeaveStationProcessing（事件33）等离站流程事件
#include "Implementation/LeaveStationEvents.h"

// 在 Simulation 类完整定义之后包含站台运动（社会力模型 + 连续坐标地图）头文件
// 此头文件定义了 AddPassengerToPedestrians / UpdateSocialForceMovement（站台移动唯一实现），
// 以及 AddPassengerToPlatform / FinishPlatformMovement / GetPlatformDebugTag
// （原 CellularAutomaton.h、BoidsMovement.h 的内容均已并入本文件，两者已改名为兼容占位）
#include "Implementation/SocialForceMovement.h"

// 在 Simulation 类完整定义之后包含列车运行模型头文件
// 此头文件定义了 TrainArrive（事件50）/TrainDepart（事件51）与 GenerateTrainTimetable（预置时刻表）
#include "train station/train/TrainModel.h"

// 在 Simulation 类完整定义之后包含乘客等待超时弃乘管理头文件
// 此头文件定义 AddToWaitTimeout / RemoveFromWaitTimeout / CheckWaitTimeout（生成/换乘入队、上车/下车移除、每tick检测弃乘）
#include "Implementation/WaitTimeoutManager.h"

// 在 Simulation 类完整定义之后包含异常事件头文件（事件40-43：紧急疏散/跳站影响/跳站决策更新/掉线清退）
// 异常事件无内部触发源，由 TriggerEmergencyEvacuation / TriggerSkipStation / TriggerTrainOfflineClear 触发
#include "Implementation/AbnormalEvents.h"

// Tick 函数实现：每秒调用，根据当前仿真时间生成应触发的事件
inline void Simulation::Tick(int currentTime)
{
    // 1. 生成列车：固定时刻表按计划时间游标消费当前已到期的乘务
    TrainGeneration(currentTime, *this);

    // 2. 生成乘客：根据出行计划表，将到达时间的乘客生成在对应站台外
    PassengerGeneration(currentTime, *this);

    // 3. 更新站台乘客移动（社会力模型 + 连续坐标地图）
    //    乘客进站完成后进入站台（PS_WAITING 前往候车中）/下车完成后进入站台（PS_TO_LEAVING 前往离站中），
    //    由社会力模型（驱动力 + 行人排斥 + 墙壁力 + 相对障碍力，连续坐标、子步积分）逐步移动到
    //    候车区/出站口。**状态转移**：上车在"站进站台门旁垂直队列列 / 进入门洞开口面 3m 圆"时转为
    //    PS_WAITING_BOARDING；离站在到达出站口时转为 PS_WAITING_LEAVING。**入队**：上车侧的
    //    StationWaitingQueues 由运动层在乘客到达门洞/走廊车辆侧时写入（= 可上车资格），并触发事件19。
    UpdateSocialForceMovement(currentTime, *this);

    // 4. 后续可在此添加其他事件生成函数，例如：
    //    GenerateAbnormalEvents(currentTime, *this);
}

// ==================== 站台平面图调试绘制（每个仿真刻末） ====================
// 在每个仿真刻最后输出指定站台（sim.DebugDrawStations 列表）的平面图，便于观察乘客在站台的
// 空间分布与移动。**地图与乘客位置都是连续坐标（米）**；本函数只是把它们**栅格化为 0.2m 字符图**
// 以便文本查看（栅格化仅属于显示层，不参与仿真，仿真中不存在任何元胞/取整）：
//   地图符号：PlatformMap::DebugCellSymbol（'#'=墙/不可通行、'v'=门洞走廊、'E'=进出站厅、
//             'R'=正在下客的门洞（相对障碍）、' '=可通行）
//   乘客位置：x_m/0.2 向下取整得显示列，y_m/0.2 向下取整得显示行（格心 ↔ 米：x_m=(col+0.5)×0.2）
// 符号约定（乘客覆盖地图符号；同一格多人时显示人数）：
//   '>' 前往候车中（PS_WAITING）     '<' 前往离站中（PS_TO_LEAVING）
//   'q' 上车等待队列中（PS_WAITING_BOARDING）
//   'l' 离站队列中（PS_WAITING_LEAVING）
//   'B' 上车中（PS_BOARDING，过渡态） 'L' 离站中（PS_LEAVING，过渡态）
//   'A' 下车中（PS_ALIGHTING）       'T' 列车中（PS_IN_TRANSIT）
//   'P' 其他状态（兜底，如已生成/已离站等不应在站台出现的状态）
//   '2'~'9' 同格 2~9 人；'+' 10 人及以上（人数覆盖状态符号）
inline void Simulation::DrawStationDebug()
{
    // 类别未开启或未指定站台时直接返回（避免不必要的构建开销）
    if (!IsDebugLogCategoryEnabled("站台绘制")) return;
    if (DebugDrawStations.empty()) return;

    // 乘客状态 -> 符号（池/网格中可能出现的一切状态均有符号，避免无解释的 '?'）
    struct StatusChar { int status; char ch; };
    static const StatusChar kStatusChars[] = {
        { PS_WAITING, '>' }, { PS_TO_LEAVING, '<' },
        { PS_WAITING_BOARDING, 'q' }, { PS_WAITING_LEAVING, 'l' },
        { PS_BOARDING, 'B' }, { PS_LEAVING, 'L' },
        { PS_ALIGHTING, 'A' }, { PS_IN_TRANSIT, 'T' },
        { PS_GENERATED, 'P' }, { PS_ENTERING, 'P' },
        { PS_DEPARTED, 'P' }, { PS_ABANDONED, 'P' },
        { PS_OFFLINE_CLEARED, 'P' }, { PS_EVACUATED, 'P' }
    };
    // 取乘客状态符号（未知状态兜底 'P'）
    struct SymbolOf {
        char operator()(int st) const {
            for (size_t k = 0; k < sizeof(kStatusChars)/sizeof(kStatusChars[0]); ++k)
                if (kStatusChars[k].status == st) return kStatusChars[k].ch;
            return 'P';
        }
    } symOf;

    int currentTime = CurrentTime;
    for (size_t s = 0; s < DebugDrawStations.size(); ++s)
    {
        int stationID = DebugDrawStations[s];
        std::map<int, PlatformMap>::iterator gIt = StationMaps.find(stationID);
        if (gIt == StationMaps.end())
        {
            // 查找失败：该站台无地图（未初始化），跳过本站在绘制
            DebugLog("错误", "站台绘制失败: 站台" + std::to_string(stationID) +
                     " 在站台地图表中不存在，跳过该站台绘制", currentTime);
            continue;
        }
        PlatformMap& map = gIt->second;
        const int W = PLATFORM_CELL_COLS, H = PLATFORM_CELL_ROWS;

        // 1) 基础符号：连续地图 → 0.2m 显示栅格（仅显示层栅格化）
        std::vector<std::string> rows(H, std::string(W, ' '));
        for (int y = 0; y < H; ++y)
            for (int x = 0; x < W; ++x)
                rows[y][x] = map.DebugCellSymbol(x, y);

        // 2) 乘客叠加（连续坐标（米）→ 显示格：列 = ⌊x/0.2⌋，行 = ⌊y/0.2⌋）
        std::vector<std::vector<int> > count(H, std::vector<int>(W, 0));
        std::vector<std::vector<char> > sym(H, std::vector<char>(W, 0));
        int poolCount = 0;
        std::map<int, PedestrianPool>::iterator pIt = StationPedestrianPools.find(stationID);
        if (pIt != StationPedestrianPools.end())
        {
            PedestrianPool& pool = pIt->second;
            poolCount = pool.Count;
            for (int i = 0; i < pool.Count; ++i)
            {
                int x = (int)(pool.X[i] / PLATFORM_CELL);
                int y = (int)(pool.Y[i] / PLATFORM_CELL);
                if (x < 0 || x >= W || y < 0 || y >= H) continue;
                char c = symOf(pool.P[i]->Status);
                count[y][x]++;
                sym[y][x] = c;
            }
        }
        for (int y = 0; y < H; ++y)
            for (int x = 0; x < W; ++x)
            {
                if (count[y][x] <= 0) continue;
                if (count[y][x] == 1) rows[y][x] = sym[y][x];
                else if (count[y][x] < 10) rows[y][x] = (char)('0' + count[y][x]);
                else rows[y][x] = '+';
            }

        // 3) 输出（每行一条日志）
        DebugLog("站台绘制", "==== 站台" + std::to_string(stationID) +
                 " 仿真T=" + std::to_string(currentTime) + "（社会力） 池=" +
                 std::to_string(poolCount) + " ====", currentTime);
        for (int y = 0; y < H; ++y)
        {
            std::string line = std::to_string(y);
            if (line.size() < 3) line.insert(line.begin(), 3 - line.size(), ' ');
            line += " " + rows[y];
            DebugLog("站台绘制", line, currentTime);
        }
    }
}

#endif // SIMULATION_H
