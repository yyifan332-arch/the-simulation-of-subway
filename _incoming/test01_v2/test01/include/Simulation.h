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
#include "Common/PlatformMap.h"
#include "Common/EventNode.h"
#include "Implementation/EventQueue.h"            // 含 ConditionTimelineManager（原 ConditionTimelineManager.h 已并入）
#include "Common/Passenger.h"
#include "train/TrainData.h"
#include "Implementation/PedestrianPool.h"
#include <vector>
#include <map>
#include <list>
#include <string>
#include <tuple>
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

// 前置声明：离站处理触发（定义于 LeaveStationEvents.h）
inline void TriggerLeaveStationForStation(int currentTime, Simulation& sim, int stationID);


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
    int TrainArrivals;             // 列车到站次数
    int TrainDepartures;           // 列车离站次数
    int OnTimeDepartures;          // 正点离站次数（|实际-计划|<=30s）
    int SectionAlerts;             // 区间占用告警次数
    int Turnbacks;                 // 终到折返接续次数
    int DwellAlerts;               // 停站超时告警次数
    int ManualAdjustments;         // 人工调整执行次数
    int Faults;                    // 人工故障/退出服务次数

    SimulationStats()
        : TotalPassengers(0), TotalDeparted(0), TotalAbandoned(0),
          TotalEvacuated(0), TotalTransfers(0), AverageWaitTime(0.0), AverageTravelTime(0.0),
          TotalEventsProcessed(0), TotalRescheduleCount(0), AbandonedByCongestion(0), AbandonedNoTrain(0),
          TrainArrivals(0), TrainDepartures(0), OnTimeDepartures(0), SectionAlerts(0), Turnbacks(0),
          DwellAlerts(0), ManualAdjustments(0), Faults(0) {}
};

// 列车运行图记录：车次×站台（计划/实际到发）
struct TrainRunRecord {
    int ServiceID;
    std::string TrainSet;
    int StationID;
    int ScheduledArrive;
    int ActualArrive;
    int ScheduledDepart;
    int ActualDepart;

    TrainRunRecord()
        : ServiceID(0), StationID(0), ScheduledArrive(-1), ActualArrive(-1)
        , ScheduledDepart(-1), ActualDepart(-1) {}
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

    // 线路/站台/时刻表数据（CSV 导入；未导入时回退到内置默认时刻表）
    std::string TrainLinePath;                  // 线路/站台文件路径
    std::string TrainTimetablePath;             // 时刻表文件路径
    TrainDataConfig TrainData;                  // 导入后的线路/站台/车次数据

    // 车底实体与运用计划（Step 1：先建立映射，行为仍为一车次一实体）
    std::map<std::string, TrainSet> TrainSets;  // 车底号 -> 车底
    std::map<int, std::string> ServiceTrainSet; // 车次 -> 车底号
    std::map<std::string, int> TrainSetTrainID; // 车底号 -> 当前列车实体 ID

    // 区间占用（Step 3，只用于告警）：(方向, 起点站, 终点站) -> 占用列车集合
    std::map<std::tuple<int, int, int>, std::set<int> > SectionOccupants;

    // 运行图记录（Step 4）：(车次, 站台) -> 计划/实际到发
    std::map<std::pair<int, int>, TrainRunRecord> TrainRunRecords;

    // 列车实时位置输出（每 10s 追加一次；流保持打开，避免频繁开关文件）
    std::string TrainPositionLivePath;
    std::ofstream TrainPositionLiveStream;
    void SetTrainPositionLivePath(const std::string& path)
    {
        if (TrainPositionLiveStream.is_open()) TrainPositionLiveStream.close();
        TrainPositionLivePath = path;
    }

    // 人工命令（Step 6）：(车次, 站台) -> 延长停站秒数（HOLD）
    std::map<std::pair<int, int>, int> ManualHolds;
    int ManualCommandCount;

    // 人工故障（Step 7）：车次 -> 生效时刻；已处理的故障车次
    std::map<int, int> ManualFaults;
    std::set<int> FaultedServices;

    // 每 tick 检查人工故障；列车在站时清客并退出服务（人工命令，不自动救援）
    void CheckManualFaults(int currentTime)
    {
        for (std::map<int, int>::iterator it = ManualFaults.begin(); it != ManualFaults.end(); )
        {
            if (it->second > currentTime || FaultedServices.count(it->first) > 0)
            {
                ++it;
                continue;
            }
            int serviceID = it->first;
            int trainID = -1;
            for (std::map<int, Train>::iterator tIt = Trains.begin(); tIt != Trains.end(); ++tIt)
            {
                if (tIt->second.ServiceID == serviceID) { trainID = tIt->first; break; }
            }
            if (trainID < 0)
            {
                FaultedServices.insert(serviceID);
                DebugLog("故障", "车次=" + std::to_string(serviceID) + " 已结束，故障命令忽略", currentTime);
                it = ManualFaults.erase(it);
                continue;
            }
            Train& train = Trains[trainID];
            if (train.Status != TRAIN_AT_STATION || train.CurrentStationID < 0)
            {
                ++it;   // 在区间：等下一站到站后再处置
                continue;
            }
            const int stationID = train.CurrentStationID;
            std::map<int, std::map<int, std::vector<int> > >::iterator recIt = TrainAlightingRecords.find(trainID);
            if (recIt != TrainAlightingRecords.end())
            {
                for (std::map<int, std::vector<int> >::iterator rIt = recIt->second.begin();
                     rIt != recIt->second.end(); ++rIt)
                {
                    for (size_t k = 0; k < rIt->second.size(); ++k)
                    {
                        int pid = rIt->second[k];
                        std::map<int, Passenger>::iterator pIt = Passengers.find(pid);
                        if (pIt == Passengers.end()) continue;
                        Passenger& p = pIt->second;
                        p.SetStatus(PS_WAITING_LEAVING);
                        p.RecordAlightEnd(currentTime);
                        p.TrainID = -1;
                        ConditionValues[GetPlatformCapacityCond(stationID)] -= 1;
                        StationLeavingQueues[stationID].push_back(QueueEntry(pid));
                    }
                }
                TrainAlightingRecords.erase(recIt);
            }
            TriggerLeaveStationForStation(currentTime, *this, stationID);

            std::map<std::string, TrainSet>::iterator setIt = TrainSets.find(train.TrainSet);
            if (setIt != TrainSets.end())
            {
                setIt->second.CurrentTrainID = -1;
                setIt->second.CurrentStationID = stationID;
                setIt->second.Status = TSET_OUT_OF_SERVICE;
            }
            DebugLog("故障", "车次=" + std::to_string(serviceID) + " 车底=" + train.TrainSet +
                     " 站台=" + std::to_string(stationID) + " 故障清客，退出服务（人工命令）", currentTime);
            Stats.Faults++;
            Stats.ManualAdjustments++;
            Trains.erase(trainID);
            FaultedServices.insert(serviceID);
            it = ManualFaults.erase(it);
        }
    }

    // 读取人工命令 CSV：时刻,命令,车次,站台,参数,备注
    // 目前支持 HOLD（延长停站）；其余命令记录为“暂不支持”，不自动执行。
    int LoadManualCommands(const std::string& filePath)
    {
        ManualCommandCount = 0;
        ManualHolds.clear();
        ManualFaults.clear();
        FaultedServices.clear();
        std::ifstream file(ResolveFilePath(filePath).c_str());
        if (!file.is_open())
        {
            DebugLog("人工调整", "未找到人工命令文件: " + filePath + "（按无命令运行）", 0);
            return 0;
        }
        std::string line;
        bool first = true;
        while (std::getline(file, line))
        {
            if (line.empty()) continue;
            std::vector<std::string> row = TrainDataSplitCsv(line);
            if (first)
            {
                first = false;
                if (!row.empty() && (row[0] == "时刻" || row[0] == "time")) continue;
            }
            if (row.size() < 4) continue;
            const std::string cmd = row[1];
            int serviceID = 0, stationID = 0, value = 0;
            if (!TrainDataParseInt(row[2], serviceID) || !TrainDataParseInt(row[3], stationID)) continue;
            if (row.size() >= 5) TrainDataParseInt(row[4], value);
            if (cmd == "HOLD")
            {
                if (value > 0)
                {
                    ManualHolds[std::make_pair(serviceID, stationID)] = value;
                    ++ManualCommandCount;
                    DebugLog("人工调整", "加载 HOLD: 车次=" + std::to_string(serviceID) +
                             " 站台=" + std::to_string(stationID) + " 延长=" +
                             std::to_string(value) + "s", 0);
                }
            }
            else if (cmd == "FAULT")
            {
                int faultTime = 0;
                TrainDataParseInt(row[0], faultTime);
                if (faultTime < 0) faultTime = 0;
                ManualFaults[serviceID] = faultTime;
                ++ManualCommandCount;
                DebugLog("人工调整", "加载 FAULT: 车次=" + std::to_string(serviceID) +
                         " 生效时刻=" + std::to_string(faultTime) + "s", 0);
            }
            else
            {
                DebugLog("人工调整", "暂不支持命令: " + cmd +
                         "（车次=" + std::to_string(serviceID) + "）", 0);
            }
        }
        file.close();
        return ManualCommandCount;
    }

    // 站台数（优先取导入数据，否则回退默认 20）
    int LineStationCount() const
    {
        return TrainData.Loaded ? TrainData.StationCount : TRAIN_DEFAULT_STATION_COUNT;
    }

    // 设置列车数据文件路径（须在 Initialize 之前调用；空串表示使用默认路径）
    void SetTrainDataPaths(const std::string& linePath, const std::string& timetablePath)
    {
        TrainLinePath = linePath;
        TrainTimetablePath = timetablePath;
        TrainData = TrainDataConfig();          // 强制重新加载
    }

    // 强制使用内置默认时刻表（忽略 CSV 导入；用于回归/基线对比）
    void ForceDefaultTrainTimetable()
    {
        TrainData = TrainDataConfig();
        TrainData.Attempted = true;
        TrainData.Loaded = false;
    }

    // 加载线路/站台 + 时刻表；失败时 TrainData.Loaded=false，GenerateTrainTimetable 回退默认模型
    void LoadTrainDataIfNeeded()
    {
        if (TrainData.Attempted) return;

        // 文件路径只由 main 提供；Simulation 不再内置默认 CSV 路径。
        // 未配置时直接回退内置默认时刻表，避免隐式读文件。
        if (TrainLinePath.empty() || TrainTimetablePath.empty())
        {
            TrainData.Attempted = true;
            DebugLog("列车导入", "main 未配置线路/时刻表文件，使用内置默认时刻表", 0);
            return;
        }

        std::string summary;
        bool ok = LoadTrainDataFiles(TrainLinePath, TrainTimetablePath, TrainData, summary);
        DebugLog("列车导入", std::string(ok ? "成功: " : "失败: ") + summary, 0);
        for (size_t i = 0; i < TrainData.Warnings.size() && i < 20; ++i)
            DebugLog("列车导入", "警告: " + TrainData.Warnings[i], 0);
        if (!ok)
        {
            for (size_t i = 0; i < TrainData.Errors.size() && i < 20; ++i)
                DebugLog("列车导入", "错误: " + TrainData.Errors[i], 0);
            DebugLog("列车导入", "回退到内置默认时刻表（20 站/200s/30s/100s）", 0);
        }
    }
    // 下车站记录（每列车独立、按车站分列）：TrainID -> (车站ID -> 乘客ID数组)
    // 上车完成时按目的站加入对应数组；列车到站时直接提取该站数组触发事件26（无需遍历匹配）
    std::map<int, std::map<int, std::vector<int> > > TrainAlightingRecords;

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
        if (TrainPositionLiveStream.is_open()) TrainPositionLiveStream.close();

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
        TrainSets.clear();
        ServiceTrainSet.clear();
        TrainSetTrainID.clear();
        SectionOccupants.clear();
        TrainRunRecords.clear();
        ManualHolds.clear();
        ManualFaults.clear();
        FaultedServices.clear();
        ManualCommandCount = 0;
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

    void Initialize()                          // 初始化仿真
    {
        // 清空调试日志缓冲区
        ClearDebugLog();

        // 重置仿真状态，确保从干净状态开始
        Reset();

        // 线路/站台/时刻表：Initialize 前由 main 设置路径；未设置时用 test_data 默认文件。
        // 导入失败会自动回退到内置默认时刻表，保证旧算例可运行。
        LoadTrainDataIfNeeded();

        // 初始化条件值表，设置默认条件值
        // 站台容量：每站台独立（线性资源；容量由线路/站台文件给出，缺省 10000）
        if (TrainData.Loaded)
        {
            for (size_t i = 0; i < TrainData.Platforms.size(); ++i)
            {
                const TrainPlatformInfo& p = TrainData.Platforms[i];
                ConditionValues[GetPlatformCapacityCond(p.PlatformID)] = p.Capacity;
            }
        }
        else
        {
            for (int st = 1; st <= TRAIN_DEFAULT_STATION_COUNT; ++st)
                ConditionValues[GetPlatformCapacityCond(st)] = TRAIN_DEFAULT_PLATFORM_CAPACITY;
        }
        ConditionValues[COND_TRANSFER_CHANNEL] = 1;          // 换乘通道可用
        ConditionValues[COND_TRAIN_OPERATIONAL] = 1;         // 列车运行正常
        COND_ENTRANCE_GATE_SUM = 5;                          // 车站进站闸机数量
        COND_EXIT_GATE_SUM = 5;                              // 车站出站闸机数量
        // COND_ENTRANCE_GATE / COND_EXIT_GATE 已改为站台独立（每个站台独立ID），
        // 分别在 EnterPlatform / LeaveStationProcessing 事件中惰性初始化
        COND_DOOR_CLEAR_SUM = 10;                            // 每车厢车门可通过人数（仿闸机：每列车每车厢独立）
        ConditionValues[COND_PLATFORM_OPERATIONAL] = 1;      // 站台运行正常

        // 车厢容量/车门条件：由 GenerateTrainTimetable 按"列车×车厢"独立初始化
    // （COND_CAR_CAPACITY_BASE / COND_DOOR_CLEAR_BASE + TrainID*车厢数 + 车厢ID）

        // 预置列车时刻表：一次性生成全部列车（上行/下行）到/离站事件与容量条件
        GenerateTrainTimetable(*this);

        // 设置仿真初始状态
        CurrentStep = 0;
        CurrentTime = 0;
        IsRunning = false;
        IsPaused = false;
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

        // 实时位置文件：启动时打开并写表头（覆盖旧文件；流保持到仿真结束）
        if (!TrainPositionLivePath.empty())
        {
            TrainPositionLiveStream.open(ResolveFilePath(TrainPositionLivePath).c_str(),
                                         std::ios::out | std::ios::trunc);
            if (TrainPositionLiveStream.is_open())
                TrainPositionLiveStream << "时刻,列车ID,车次,车底,状态,阶段,当前站,区间起点,区间终点,进度,里程m,ETA_s\n";
        }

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

            // 实时位置更新（站位/区间/进度/里程/ETA；每 10s 写实时 CSV）
            UpdateTrainPositions(CurrentTime);

            // 推进仿真时间（1秒）
            CurrentTime++;

            // 增加步数计数
            CurrentStep++;
        }

        // 仿真结束，停止运行
        IsRunning = false;
        if (TrainPositionLiveStream.is_open())
        {
            TrainPositionLiveStream.flush();
            TrainPositionLiveStream.close();
        }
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
        if (EnqueueEvent(event)) return true;

        // 类别关闭时不构造细节字符串（与 DebugLog 宏的惰性求值口径一致）
        if (IsDebugLogCategoryEnabled("错误"))
        {
            std::string desc = std::string("事件入队失败（前置条件在时间窗内无法满足，事件被丢弃）：") +
                               (what ? what : "未命名调用点") +
                               " 事件ID=" + std::to_string(event->EventID) +
                               " UID=" + std::to_string(event->EventUID) +
                               " 期望时刻=" + std::to_string(event->Constraint.EarliestTime) +
                               " 最晚时刻=" + std::to_string(event->Constraint.LatestTime) +
                               " 前置条件数=" + std::to_string((int)event->PreconditionID.size());
            for (size_t i = 0; i < event->PreconditionID.size(); ++i)
            {
                const ConditionRequirement& req = event->PreconditionID[i];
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
            std::cerr << "错误: 无法创建输出文件 '" << finalPath << "'" << std::endl;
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
        outFile << "  列车数据:          " << (TrainData.Loaded ? "导入 CSV" : "内置默认") << "\n";
        outFile << "  站台数:            " << LineStationCount() << "\n";
        outFile << "  车次数:            " << TrainData.Services.size() << "\n";
        outFile << "  车底数:            " << TrainSets.size() << "\n";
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
        outFile << "【事件统计】\n";
        outFile << "  已处理事件总数:    " << Stats.TotalEventsProcessed << "\n";
        outFile << "  总重调度次数:      " << Stats.TotalRescheduleCount << "\n";
        outFile << "----------------------------------------\n";
        outFile << "【列车统计】\n";
        outFile << "  列车到站次数:      " << Stats.TrainArrivals << "\n";
        outFile << "  列车离站次数:      " << Stats.TrainDepartures << "\n";
        outFile << "  正点离站次数:      " << Stats.OnTimeDepartures << "（|偏差|<=30s）\n";
        outFile << "  终到折返接续:      " << Stats.Turnbacks << "\n";
        outFile << "  区间占用告警:      " << Stats.SectionAlerts << "\n";
        outFile << "  停站超时告警:      " << Stats.DwellAlerts << "\n";
        outFile << "  人工调整执行:      " << Stats.ManualAdjustments << "\n";
        outFile << "  故障退出服务:      " << Stats.Faults << "（人工命令）\n";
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

    // 输出列车运行图 CSV（计划/实际到发）
    void OutputTrainRunGraph(const std::string& filePath = "output/train_run_graph.csv") const
    {
        std::string finalPath = ResolveFilePath(filePath);
        std::ofstream outFile(finalPath.c_str());
        if (!outFile.is_open())
        {
            std::cerr << "错误: 无法创建运行图文件 '" << finalPath << "'" << std::endl;
            return;
        }
        outFile << "车次,车底,站台,计划到达s,实际到达s,计划出发s,实际出发s,到达偏差s,出发偏差s\n";
        for (std::map<std::pair<int, int>, TrainRunRecord>::const_iterator it = TrainRunRecords.begin();
             it != TrainRunRecords.end(); ++it)
        {
            const TrainRunRecord& r = it->second;
            int arrDev = (r.ScheduledArrive >= 0 && r.ActualArrive >= 0)
                       ? (r.ActualArrive - r.ScheduledArrive) : 0;
            int depDev = (r.ScheduledDepart >= 0 && r.ActualDepart >= 0)
                       ? (r.ActualDepart - r.ScheduledDepart) : 0;
            outFile << r.ServiceID << "," << r.TrainSet << "," << r.StationID << ","
                    << r.ScheduledArrive << "," << r.ActualArrive << ","
                    << r.ScheduledDepart << "," << r.ActualDepart << ","
                    << arrDev << "," << depDev << "\n";
        }
        outFile.close();
    }

    // 输出车底运用表（Step 7/F3）
    void OutputTrainSetUsage(const std::string& filePath = "output/train_set_usage.csv") const
    {
        std::ofstream outFile(ResolveFilePath(filePath).c_str());
        if (!outFile.is_open()) { std::cerr << "错误: 无法创建车底运用表" << std::endl; return; }
        outFile << "车底,车型,编组,定员,车次数,首车次,末车次,状态,当前站,当前列车ID\n";
        for (std::map<std::string, TrainSet>::const_iterator it = TrainSets.begin();
             it != TrainSets.end(); ++it)
        {
            const TrainSet& s = it->second;
            outFile << s.SetID << "," << s.TrainType << "," << s.CarCount << "," << s.Capacity << ","
                    << s.ServiceIDs.size() << "," << s.FirstServiceID << "," << s.LastServiceID << ","
                    << (int)s.Status << "," << s.CurrentStationID << "," << s.CurrentTrainID << "\n";
        }
        outFile.close();
    }

    // 输出列车位置/状态快照（Step 7/F4）
    void OutputTrainPositions(const std::string& filePath = "output/train_positions.csv") const
    {
        std::ofstream outFile(ResolveFilePath(filePath).c_str());
        if (!outFile.is_open()) { std::cerr << "错误: 无法创建列车位置表" << std::endl; return; }
        outFile << "列车ID,车次,车底,方向,状态,当前站,下一站,到站s,离站s,股道\n";
        for (std::map<int, Train>::const_iterator it = Trains.begin(); it != Trains.end(); ++it)
        {
            const Train& t = it->second;
            outFile << t.TrainID << "," << t.ServiceID << "," << t.TrainSet << "," << t.Direction << ","
                    << (int)t.Status << "," << t.CurrentStationID << "," << t.NextStationID << ","
                    << t.ArriveTime << "," << t.DepartTime << "," << t.CurrentTrackID << "\n";
        }
        outFile.close();
    }

    // 每 tick 更新列车实时位置（站内/区间/进度/里程/ETA），并每 10s 追加实时位置 CSV
    void UpdateTrainPositions(int currentTime)
    {
        for (std::map<int, Train>::iterator it = Trains.begin(); it != Trains.end(); ++it)
        {
            Train& t = it->second;
            int eta = 0;
            if (t.Status == TRAIN_AT_STATION)
            {
                t.SectionProgress = 0.0;
                t.SectionDistanceM = 0;
            }
            else if (t.SectionToStationID > 0 && t.SectionEndTime > t.SectionStartTime)
            {
                double frac = (double)(currentTime - t.SectionStartTime) /
                              (double)(t.SectionEndTime - t.SectionStartTime);
                if (frac < 0.0) frac = 0.0;
                if (frac > 1.0) frac = 1.0;
                t.SectionProgress = frac;

                int dist = 0;
                std::map<int, TrainPlatformInfo>::const_iterator fromIt =
                    TrainData.PlatformByID.find(t.SectionFromStationID);
                std::map<int, TrainPlatformInfo>::const_iterator toIt =
                    TrainData.PlatformByID.find(t.SectionToStationID);
                if (toIt != TrainData.PlatformByID.end() &&
                    t.SectionToStationID == t.SectionFromStationID + 1)
                    dist = toIt->second.DistanceM;
                else if (fromIt != TrainData.PlatformByID.end() &&
                         t.SectionToStationID == t.SectionFromStationID - 1)
                    dist = fromIt->second.DistanceM;
                t.SectionDistanceM = (int)(dist * frac + 0.5);
                if (t.NextArriveTime > currentTime) eta = t.NextArriveTime - currentTime;
            }
            t.PositionUpdatedTime = currentTime;

            if (t.LastPosFrom != t.SectionFromStationID ||
                t.LastPosTo != t.SectionToStationID ||
                t.LastPosStatus != (int)t.Status)
            {
                t.LastPosFrom = t.SectionFromStationID;
                t.LastPosTo = t.SectionToStationID;
                t.LastPosStatus = (int)t.Status;
                DebugLog("列车位置", "车次=" + std::to_string(t.ServiceID) +
                         " 车底=" + t.TrainSet +
                         (t.Status == TRAIN_AT_STATION
                            ? (" 站内=" + std::to_string(t.CurrentStationID))
                            : (" 区间=" + std::to_string(t.SectionFromStationID) + "->" +
                               std::to_string(t.SectionToStationID) +
                               " 进度=" + std::to_string((int)(t.SectionProgress * 100)) + "%" +
                               " 里程=" + std::to_string(t.SectionDistanceM) + "m" +
                               " ETA=" + std::to_string(eta) + "s")), currentTime);
            }
        }

        // 先更新本 tick 位置，再写实时快照（避免写入上一 tick 的旧进度）
        if (TrainPositionLiveStream.is_open() && currentTime % 10 == 0)
        {
            for (std::map<int, Train>::iterator it = Trains.begin(); it != Trains.end(); ++it)
            {
                const Train& t = it->second;
                const int eta = (t.Status == TRAIN_RUNNING && t.NextArriveTime > currentTime)
                              ? (t.NextArriveTime - currentTime) : 0;
                const char* phase = (t.Status == TRAIN_AT_STATION) ? "站内"
                                  : (t.SectionToStationID > 0 ? "区间" : "待发");
                TrainPositionLiveStream << currentTime << "," << t.TrainID << "," << t.ServiceID << ","
                     << t.TrainSet << "," << (int)t.Status << "," << phase << ","
                     << t.CurrentStationID << ","
                     << t.SectionFromStationID << "," << t.SectionToStationID << ","
                     << t.SectionProgress << "," << t.SectionDistanceM << "," << eta << "\n";
            }
            TrainPositionLiveStream.flush();
        }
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
#include "train/TrainModel.h"

// 在 Simulation 类完整定义之后包含乘客等待超时弃乘管理头文件
// 此头文件定义 AddToWaitTimeout / RemoveFromWaitTimeout / CheckWaitTimeout（生成/换乘入队、上车/下车移除、每tick检测弃乘）
#include "Implementation/WaitTimeoutManager.h"

// 在 Simulation 类完整定义之后包含异常事件头文件（事件40-43：紧急疏散/跳站影响/跳站决策更新/掉线清退）
// 异常事件无内部触发源，由 TriggerEmergencyEvacuation / TriggerSkipStation / TriggerTrainOfflineClear 触发
#include "Implementation/AbnormalEvents.h"

// Tick 函数实现：每秒调用，根据当前仿真时间生成应触发的事件
inline void Simulation::Tick(int currentTime)
{
    // 0. 人工故障命令（只执行人工命令，不自动救援）
    CheckManualFaults(currentTime);

    // 1. 生成乘客：根据出行计划表，将到达时间的乘客生成在对应站台外
    PassengerGeneration(currentTime, *this);

    // 2. 更新站台乘客移动（社会力模型 + 连续坐标地图）
    //    乘客进站完成后进入站台（PS_WAITING 前往候车中）/下车完成后进入站台（PS_TO_LEAVING 前往离站中），
    //    由社会力模型（驱动力 + 行人排斥 + 墙壁力 + 相对障碍力，连续坐标、子步积分）逐步移动到
    //    候车区/出站口。**状态转移**：上车在"站进站台门旁垂直队列列 / 进入门洞开口面 3m 圆"时转为
    //    PS_WAITING_BOARDING；离站在到达出站口时转为 PS_WAITING_LEAVING。**入队**：上车侧的
    //    StationWaitingQueues 由运动层在乘客到达门洞/走廊车辆侧时写入（= 可上车资格），并触发事件19。
    UpdateSocialForceMovement(currentTime, *this);

    // 3. 后续可在此添加其他事件生成函数，例如：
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
