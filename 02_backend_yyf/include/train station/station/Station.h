#ifndef STATION_H
#define STATION_H

#include <string>
#include <vector>
#include <map>
#include <set>
#include <sstream>

#include "../shared/Line.h"   // 方向常量、四向区间槽位与区间ID约定

// ==================== 车站等级 ====================
enum StationLevel {
    STATION_TERMINAL = 0,   // 端头站（线路首末端，承担折返）
    STATION_NORMAL = 1,     // 普通中间站
    STATION_HUB = 2         // 枢纽站（可换乘/可越行）
};

// ==================== 折返状态机状态 ====================
// 完整流转：到站(TB_ARRIVED) → 清客(TB_CLEARING) → 入折返线(TB_ENTERING_LINE)
//          → 换端(TB_CHANGING_END) → 反方向可发车(TB_READY) → 作业结束(TB_COMPLETED)
// 异常兜底：TB_FAILED（无折返条件/折返线被占用/列车缺失），调用方沿用"终点站离站销毁"
enum TurnbackState {
    TB_NONE = 0,            // 未折返
    TB_ARRIVED = 1,         // 折返列车已到站（等待清客）
    TB_CLEARING = 2,        // 清客中（强制车内乘客下车、清空离站）
    TB_ENTERING_LINE = 3,   // 入折返线中（已占用折返线条件）
    TB_CHANGING_END = 4,    // 换端作业中（驾驶端转换）
    TB_READY = 5,           // 反方向可发车
    TB_COMPLETED = 6,       // 折返作业完成（已释放折返线、列车按反方向排班）
    TB_FAILED = 7           // 折返失败（兜底：回退为终点站离站销毁）
};

// ==================== 站台类型 ====================
enum PlatformType {
    PLATFORM_SIDE = 0,      // 侧式站台
    PLATFORM_ISLAND = 1,    // 岛式站台
    PLATFORM_MIXED = 2      // 混合式站台
};

// ==================== 坐标（站中心经纬度 / 出入口坐标） ====================
struct GeoCoord {
    double X;   // 经度
    double Y;   // 纬度

    GeoCoord() : X(0.0), Y(0.0) {}
    GeoCoord(double x, double y) : X(x), Y(y) {}
};

// ==================== 站台子对象 ====================
struct Platform {
    int PlatformID;             // 站台编号
    int TrackID;                // 站台占用轨道股道编号
    int Type;                   // 站台类型（PlatformType）
    int EffectiveLength;        // 有效长度（米）
    int PSDOpenTime;            // 屏蔽门开启耗时（秒）
    int PSDCloseTime;           // 屏蔽门关闭耗时（秒）
    int MaxWaitingPassengers;   // 站台最大候车人数（安全容量）

    Platform()
        : PlatformID(0), TrackID(1), Type(PLATFORM_ISLAND), EffectiveLength(120)
        , PSDOpenTime(3), PSDCloseTime(3), MaxWaitingPassengers(800)
    {
    }
};

// ==================== 停靠计划静态模板 ====================
// 每个车站按方向各持一份：定义"本站对各类列车的标准停站作业"
// （大小交路/快慢车的静态基础；实际到发时刻由列车模块按模板生成）
struct StopPlanTemplate {
    int Direction;                                  // 1=上行, -1=下行
    bool bStopByDefault;                            // 标准作业是否停站
    int MinStopTime;                                // 最小停站时分（秒）
    int MaxStopTime;                                // 最大允许停站时分（秒）
    std::vector<int> AllowedSkipTrainTypes;         // 允许越站（跳停）的列车类型
    std::vector<int> StandardStopTimeByTrainType;   // 各列车类型标准停站时分（秒），下标=列车类型
    std::vector<int> StopFlagByTrainType;           // 各列车类型是否停站（1=停站, 0=越站），下标=列车类型

    StopPlanTemplate()
        : Direction(DIRECTION_UP), bStopByDefault(true)
        , MinStopTime(20), MaxStopTime(60)
    {
    }

    StopPlanTemplate(int direction, bool bStop, int minStopTime, int maxStopTime)
        : Direction(direction), bStopByDefault(bStop)
        , MinStopTime(minStopTime), MaxStopTime(maxStopTime)
    {
    }

    // 指定列车类型的标准停站时分（未登记时取最小/最大停站时分的均值）
    int GetStandardStopTime(int trainType) const
    {
        if (trainType >= 0 && trainType < static_cast<int>(StandardStopTimeByTrainType.size()))
            return StandardStopTimeByTrainType[trainType];
        return (MinStopTime + MaxStopTime) / 2;
    }

    // 指定列车类型在本站是否停站
    bool IsStop(int trainType) const
    {
        if (trainType >= 0 && trainType < static_cast<int>(StopFlagByTrainType.size()))
            return (StopFlagByTrainType[trainType] != 0);
        return bStopByDefault;
    }

    // 指定列车类型是否允许越站通过本站
    bool IsOvertakeAllowed(int trainType) const
    {
        for (size_t i = 0; i < AllowedSkipTrainTypes.size(); ++i)
            if (AllowedSkipTrainTypes[i] == trainType) return true;
        return false;
    }

    // 停站时分限幅（按本站最小/最大停站时分）
    int ClampStopTime(int stopTime) const
    {
        if (stopTime < MinStopTime) return MinStopTime;
        if (stopTime > MaxStopTime) return MaxStopTime;
        return stopTime;
    }
};

// ==================== 车站类 ====================
// 职责：车站静态属性（标识/折返越行条件/站台精细化属性/四向区间关联/停靠计划模板）、
//       实时仿真动态状态（停靠列车、折返列车、越行列车组、封锁与屏蔽门故障）、
//       客流统计（实时上下客、候车人数、5min 基准客流、大客流延误系数）。
class Station {
public:
    // ---------------- 基础标识 ----------------
    int StationID;                  // 全局ID
    std::string StationName;        // 标准站名
    StationLevel Level;             // 车站等级（端头站/普通中间站/枢纽站）
    GeoCoord CenterCoord;           // 站中心经纬度

    // ---------------- 折返越行条件（浅蓝子块） ----------------
    bool bHasTurnbackCondition;     // 是否具备折返条件
    int BaseTurnbackTime;           // 基准折返耗时（秒）
    bool bHasOvertakingCondition;   // 是否具备越行条件
    int StablingTrackCount;         // 站内存车线数量（折返线/越行线，兼作条件初值）

    // ---------------- 站台精细化属性 ----------------
    int PlatformCount;                      // 站台总数
    std::vector<Platform> Platforms;        // 站台子对象数组
    int StairEscalatorCount;                // 楼梯扶梯数量
    std::vector<GeoCoord> ExitCoordinates;  // 出入口坐标数组

    // ---------------- 拓扑关联区间信息（仅单线四向区间） ----------------
    // [0] 上行进站ID  [1] 上行出站ID  [2] 下行进站ID  [3] 下行出站ID
    int FieldIDs[4];

    // ---------------- 停靠计划静态模板 ----------------
    StopPlanTemplate UpStopPlan;    // 上行标准停站计划
    StopPlanTemplate DownStopPlan;  // 下行标准停站计划

    // ---------------- 实时仿真动态状态 ----------------
    int CurrentUpTrainID;                   // 当前上行停靠列车ID（-1=无）
    int CurrentDownTrainID;                 // 当前下行停靠列车ID（-1=无）
    int TurnbackTrainID;                    // 折返列车ID（-1=无）
    TurnbackState TurnbackStatus;           // 折返状态
    int TurnbackStartTime;                  // 折返开始时刻（秒）
    int TurnbackEndTime;                    // 折返完成时刻（秒）
    std::string TurnbackFailReason;         // 折返失败原因（兜底）
    // 站内正在折返的列车：列车ID → 折返状态。
    // 说明：TurnbackTrainID/TurnbackStatus 为"最近一列"的兼容字段；
    //       存车线数量 > 1 时同一站可同时折返多列车，故用本表登记全部在站折返列车。
    std::map<int, TurnbackState> TurnbackTrainStates;
    std::map<int, std::vector<int> > OvertakingTrainGroups;  // 越行列车组：组ID → 列车ID数组
    std::map<int, int> PlatformTrainMap;    // 站台下标 → 占用列车ID
    std::map<int, int> TrainPlatformMap;    // 列车ID → 站台下标
    std::map<int, int> StablingTrackTrainMap; // 存车线下标 → 折返列车ID
    bool bPlatformBlocked;                  // 站台封锁状态
    bool bPSDDelayFlag;                     // 屏蔽门故障延误标记
    bool bHasOppositeTransfer;              // 是否启用同站反向换乘
    int OppositeTransferTime;               // 同站反向换乘耗时（秒）
    int OppositeTransferMaxQueue;           // 换乘通道最大排队人数
    int LastTurnbackEndTime;                // 上一次折返完成时刻（最小折返间隔约束）
    int MinTurnbackHeadway;                 // 最小折返间隔（秒；0=不约束）

    // 折返时间分项（秒）：清客 + 入线 + 换端 + 制动试验 + 出线
    int TurnbackClearTime;
    int TurnbackEnterTime;
    int TurnbackChangeEndTime;
    int TurnbackBrakeTestTime;
    int TurnbackExitTime;
    bool bTurnbackTimeDetail;               // true=使用分项之和，false=使用基准折返耗时

    // ---------------- 客流统计与客流仿真 ----------------
    int RealTimeBoardCount;         // 实时上车人数
    int RealTimeAlightCount;        // 实时下车人数
    int WaitingPassengerCount;      // 站台候车人数
    int BaseFlow5Min;               // 5min 粒度基准客流（人）
    int UnitBoardAlightCount;       // 单位上下车人数基准
    double HeavyFlowStopDelayFactor;// 大客流停站延误系数（倍率）

    // ---------------- 构造与初始化 ----------------
    Station()
        : StationID(0), StationName(), Level(STATION_NORMAL), CenterCoord()
        , bHasTurnbackCondition(false), BaseTurnbackTime(180)
        , bHasOvertakingCondition(false), StablingTrackCount(0)
        , PlatformCount(0), StairEscalatorCount(0)
        , CurrentUpTrainID(-1), CurrentDownTrainID(-1)
        , TurnbackTrainID(-1), TurnbackStatus(TB_NONE)
        , TurnbackStartTime(-1), TurnbackEndTime(-1)
        , bPlatformBlocked(false), bPSDDelayFlag(false)
        , bHasOppositeTransfer(false), OppositeTransferTime(60), OppositeTransferMaxQueue(500)
        , LastTurnbackEndTime(-1), MinTurnbackHeadway(0)
        , TurnbackClearTime(0), TurnbackEnterTime(0), TurnbackChangeEndTime(0)
        , TurnbackBrakeTestTime(0), TurnbackExitTime(0), bTurnbackTimeDetail(false)
        , RealTimeBoardCount(0), RealTimeAlightCount(0), WaitingPassengerCount(0)
        , BaseFlow5Min(0), UnitBoardAlightCount(1), HeavyFlowStopDelayFactor(1.0)
    {
        for (int i = 0; i < 4; ++i) FieldIDs[i] = -1;
    }

    // 默认初始化：站名/等级/站台数 + 默认停站计划模板
    void InitializeDefault(int stationID, const std::string& name, StationLevel level,
                           int platformCount, int defaultStopTime = 30)
    {
        SetBasicInfo(stationID, name, level);
        SetPlatformCount(platformCount);
        UpStopPlan = StopPlanTemplate(DIRECTION_UP, true, defaultStopTime / 2, defaultStopTime * 2);
        DownStopPlan = StopPlanTemplate(DIRECTION_DOWN, true, defaultStopTime / 2, defaultStopTime * 2);
    }

    void SetBasicInfo(int stationID, const std::string& name, StationLevel level)
    {
        StationID = stationID;
        StationName = name;
        Level = level;
    }

    int GetStationID() const { return StationID; }
    const std::string& GetStationName() const { return StationName; }
    void SetStationName(const std::string& name) { StationName = name; }
    StationLevel GetStationLevel() const { return Level; }
    void SetStationLevel(StationLevel level) { Level = level; }

    std::string GetStationLevelName() const
    {
        switch (Level)
        {
        case STATION_TERMINAL: return "端头站";
        case STATION_NORMAL: return "普通中间站";
        case STATION_HUB: return "枢纽站";
        default: return "未知";
        }
    }

    void SetCenterCoordinate(double longitude, double latitude)
    {
        CenterCoord = GeoCoord(longitude, latitude);
    }
    const GeoCoord& GetCenterCoordinate() const { return CenterCoord; }
    double GetLongitude() const { return CenterCoord.X; }
    double GetLatitude() const { return CenterCoord.Y; }

    // ---------------- 折返越行条件 ----------------
    bool GetHasTurnbackCondition() const { return bHasTurnbackCondition; }
    void SetHasTurnbackCondition(bool value) { bHasTurnbackCondition = value; }
    int GetBaseTurnbackTime() const { return BaseTurnbackTime; }
    void SetBaseTurnbackTime(int seconds) { BaseTurnbackTime = seconds; }
    bool GetHasOvertakingCondition() const { return bHasOvertakingCondition; }
    void SetHasOvertakingCondition(bool value) { bHasOvertakingCondition = value; }
    int GetStablingTrackCount() const { return StablingTrackCount; }
    void SetStablingTrackCount(int count) { StablingTrackCount = count; }

    // 折返可行：具备折返条件且至少有一条折返/存车线
    bool CanTurnback() const { return bHasTurnbackCondition && StablingTrackCount >= 1; }
    // 越行可行：具备越行条件且至少有一条越行/存车线
    bool CanOvertake() const { return bHasOvertakingCondition && StablingTrackCount >= 1; }

    // ---------------- 站台精细化属性 ----------------
    int GetPlatformCount() const { return PlatformCount; }

    // 设置站台总数：同步调整站台子对象数组（编号自动补齐）
    void SetPlatformCount(int count)
    {
        if (count < 0) count = 0;
        PlatformTrainMap.clear();
        TrainPlatformMap.clear();
        PlatformCount = count;
        Platforms.resize(count);
        for (int i = 0; i < count; ++i)
        {
            if (Platforms[i].PlatformID == 0) Platforms[i].PlatformID = i + 1;
        }
    }

    // 追加一个站台（站台编号为空时自动分配）
    int AddPlatform(const Platform& platform)
    {
        Platform p = platform;
        if (p.PlatformID == 0) p.PlatformID = static_cast<int>(Platforms.size()) + 1;
        Platforms.push_back(p);
        PlatformCount = static_cast<int>(Platforms.size());
        return p.PlatformID;
    }

    Platform* GetPlatform(int index)
    {
        if (index < 0 || index >= static_cast<int>(Platforms.size())) return nullptr;
        return &Platforms[index];
    }
    const Platform* GetPlatform(int index) const
    {
        if (index < 0 || index >= static_cast<int>(Platforms.size())) return nullptr;
        return &Platforms[index];
    }

    // 站台安全容量：各站台最大候车人数之和（供 COND_PLATFORM_CAPACITY 初始化）
    int GetPlatformCapacity() const
    {
        int sum = 0;
        for (size_t i = 0; i < Platforms.size(); ++i) sum += Platforms[i].MaxWaitingPassengers;
        return sum;
    }

    // 屏蔽门开关总耗时（秒）：各站台取最大
    int GetPSDOperationTime() const
    {
        int maxTime = 0;
        for (size_t i = 0; i < Platforms.size(); ++i)
        {
            int t = Platforms[i].PSDOpenTime + Platforms[i].PSDCloseTime;
            if (t > maxTime) maxTime = t;
        }
        return maxTime;
    }

    // 计划停站时分：停站模板标准值、屏蔽门物理耗时取大，再叠加拥挤附加时间
    // 返回值已按本站最小/最大停站时分限幅（最大值为模板上限与屏蔽门耗时中的较大者）
    int GetPlannedStopTime(int direction, int waitingCount = 0, int alightingCount = 0,
                           int trainType = 0) const
    {
        const StopPlanTemplate& plan = GetStopPlan(direction);
        int stop = plan.GetStandardStopTime(trainType);
        if (stop <= 0) stop = 30;

        const int psd = GetPSDOperationTime();
        if (psd > stop) stop = psd;
        if (bPSDDelayFlag) stop += 30;      // 屏蔽门故障：附加开关门延误

        const int capacity = GetPlatformCapacity();
        const int occupancy = waitingCount + alightingCount;
        if (capacity > 0 && occupancy * 5 > capacity * 4)
            stop += GetHeavyFlowExtraStopTime();

        const int upper = ((plan.MaxStopTime > psd) ? plan.MaxStopTime : psd)
                        + (bPSDDelayFlag ? 30 : 0);
        if (stop < plan.MinStopTime) stop = plan.MinStopTime;
        if (stop > upper) stop = upper;
        return stop;
    }

    // ---------------- 站台股道占用 ----------------
    // 返回站台下标；-1=无可用股道。默认优先上行 0、下行 1，再扫描空闲股道。
    int AcquirePlatform(int trainID, int direction)
    {
        std::map<int, int>::const_iterator held = TrainPlatformMap.find(trainID);
        if (held != TrainPlatformMap.end())
        {
            DebugLog("列车资源", "复用站台股道：站ID=" + std::to_string(StationID)
                     + "，列车ID=" + std::to_string(trainID)
                     + "，股道=" + std::to_string(held->second));
            return held->second;
        }
        if (bPlatformBlocked)
        {
            DebugLog("列车资源", "站台封锁，拒绝分配股道：站ID="
                     + std::to_string(StationID) + "，列车ID="
                     + std::to_string(trainID));
            return -1;
        }
        if (Platforms.empty())
        {
            RegisterStoppingTrain(trainID, direction);
            DebugLog("列车资源", "站台无独立股道，使用逻辑0号股道：站ID="
                     + std::to_string(StationID) + "，列车ID="
                     + std::to_string(trainID));
            return 0;
        }

        int preferred = (direction > 0) ? 0 : 1;
        if (preferred >= static_cast<int>(Platforms.size())) preferred = 0;

        int chosen = -1;
        std::map<int, int>::const_iterator pIt = PlatformTrainMap.find(preferred);
        if (pIt == PlatformTrainMap.end()) chosen = preferred;
        if (chosen < 0)
        {
            for (int i = 0; i < static_cast<int>(Platforms.size()); ++i)
            {
                if (PlatformTrainMap.find(i) == PlatformTrainMap.end()) { chosen = i; break; }
            }
        }
        if (chosen < 0)
        {
            DebugLog("列车资源", "站台股道耗尽：站ID=" + std::to_string(StationID)
                     + "，列车ID=" + std::to_string(trainID)
                     + "，已占用=" + std::to_string(GetOccupiedPlatformCount())
                     + "/" + std::to_string(static_cast<int>(Platforms.size())));
            return -1;
        }

        PlatformTrainMap[chosen] = trainID;
        TrainPlatformMap[trainID] = chosen;
        RegisterStoppingTrain(trainID, direction);
        DebugLog("列车资源", "分配站台股道：站ID=" + std::to_string(StationID)
                 + "，列车ID=" + std::to_string(trainID)
                 + "，方向=" + std::to_string(direction)
                 + "，股道=" + std::to_string(chosen)
                 + "，已占用=" + std::to_string(GetOccupiedPlatformCount()));
        return chosen;
    }

    void ReleasePlatform(int trainID)
    {
        std::map<int, int>::iterator it = TrainPlatformMap.find(trainID);
        if (it == TrainPlatformMap.end())
        {
            DebugLog("列车资源", "释放站台股道跳过：站ID=" + std::to_string(StationID)
                     + "，列车ID=" + std::to_string(trainID) + " 未占用股道");
            return;
        }
        const int platformIndex = it->second;
        TrainPlatformMap.erase(it);
        std::map<int, int>::iterator pIt = PlatformTrainMap.find(platformIndex);
        if (pIt != PlatformTrainMap.end() && pIt->second == trainID) PlatformTrainMap.erase(pIt);

        if (CurrentUpTrainID == trainID) CurrentUpTrainID = -1;
        if (CurrentDownTrainID == trainID) CurrentDownTrainID = -1;
        DebugLog("列车资源", "释放站台股道：站ID=" + std::to_string(StationID)
                 + "，列车ID=" + std::to_string(trainID)
                 + "，股道=" + std::to_string(platformIndex)
                 + "，已占用=" + std::to_string(GetOccupiedPlatformCount()));
    }

    // 折返换端时优先切换到新方向股道；新方向股道被占用时保留本列车已有股道
    int AcquirePlatformForDirection(int trainID, int direction)
    {
        if (bPlatformBlocked)
        {
            DebugLog("折返换乘", "站台封锁，无法切换反向股道：站ID="
                     + std::to_string(StationID) + "，列车ID="
                     + std::to_string(trainID));
            return -1;
        }
        if (Platforms.empty())
        {
            RegisterStoppingTrain(trainID, direction);
            DebugLog("折返换乘", "站台无独立股道，反向使用逻辑0号股道：站ID="
                     + std::to_string(StationID) + "，列车ID="
                     + std::to_string(trainID));
            return 0;
        }

        const int current = GetPlatformIndexOfTrain(trainID);
        int preferred = (direction > 0) ? 0 : 1;
        if (preferred >= static_cast<int>(Platforms.size())) preferred = 0;
        if (current == preferred)
        {
            DebugLog("折返换乘", "反向股道已是目标股道：站ID="
                     + std::to_string(StationID) + "，列车ID="
                     + std::to_string(trainID) + "，股道="
                     + std::to_string(current));
            return current;
        }

        if (PlatformTrainMap.find(preferred) == PlatformTrainMap.end())
        {
            if (current >= 0)
            {
                std::map<int, int>::iterator old = PlatformTrainMap.find(current);
                if (old != PlatformTrainMap.end() && old->second == trainID) PlatformTrainMap.erase(old);
            }
            PlatformTrainMap[preferred] = trainID;
            TrainPlatformMap[trainID] = preferred;
            RegisterStoppingTrain(trainID, direction);
            DebugLog("折返换乘", "切换反向站台股道：站ID="
                     + std::to_string(StationID) + "，列车ID="
                     + std::to_string(trainID) + "，股道="
                     + std::to_string(current) + "->"
                     + std::to_string(preferred));
            return preferred;
        }
        if (current >= 0)
        {
            RegisterStoppingTrain(trainID, direction);
            DebugLog("折返换乘", "目标股道占用，保留现有股道：站ID="
                     + std::to_string(StationID) + "，列车ID="
                     + std::to_string(trainID) + "，股道="
                     + std::to_string(current));
            return current;
        }
        return AcquirePlatform(trainID, direction);
    }

    int GetPlatformIndexOfTrain(int trainID) const
    {
        std::map<int, int>::const_iterator it = TrainPlatformMap.find(trainID);
        return (it == TrainPlatformMap.end()) ? -1 : it->second;
    }

    int GetPlatformTrainID(int platformIndex) const
    {
        std::map<int, int>::const_iterator it = PlatformTrainMap.find(platformIndex);
        return (it == PlatformTrainMap.end()) ? -1 : it->second;
    }

    int GetOccupiedPlatformCount() const { return static_cast<int>(PlatformTrainMap.size()); }

    // ---------------- 折返线物理股道占用 ----------------
    int AcquireStablingTrack(int trainID)
    {
        for (std::map<int, int>::const_iterator it = StablingTrackTrainMap.begin();
             it != StablingTrackTrainMap.end(); ++it)
            if (it->second == trainID)
            {
                DebugLog("折返换乘", "复用折返线：站ID=" + std::to_string(StationID)
                         + "，列车ID=" + std::to_string(trainID)
                         + "，折返线=" + std::to_string(it->first));
                return it->first;
            }

        for (int i = 0; i < StablingTrackCount; ++i)
        {
            if (StablingTrackTrainMap.find(i) == StablingTrackTrainMap.end())
            {
                StablingTrackTrainMap[i] = trainID;
                DebugLog("折返换乘", "占用折返线：站ID=" + std::to_string(StationID)
                         + "，列车ID=" + std::to_string(trainID)
                         + "，折返线=" + std::to_string(i));
                return i;
            }
        }
        DebugLog("折返换乘", "折返线耗尽：站ID=" + std::to_string(StationID)
                 + "，列车ID=" + std::to_string(trainID)
                 + "，已占用=" + std::to_string(GetOccupiedStablingTrackCount())
                 + "/" + std::to_string(StablingTrackCount));
        return -1;
    }

    bool ReleaseStablingTrack(int trainID)
    {
        for (std::map<int, int>::iterator it = StablingTrackTrainMap.begin();
             it != StablingTrackTrainMap.end(); ++it)
        {
            if (it->second == trainID)
            {
                const int trackIndex = it->first;
                StablingTrackTrainMap.erase(it);
                DebugLog("折返换乘", "释放折返线：站ID=" + std::to_string(StationID)
                         + "，列车ID=" + std::to_string(trainID)
                         + "，折返线=" + std::to_string(trackIndex));
                return true;
            }
        }
        DebugLog("折返换乘", "释放折返线跳过：站ID=" + std::to_string(StationID)
                 + "，列车ID=" + std::to_string(trainID) + " 未占用折返线");
        return false;
    }

    int GetOccupiedStablingTrackCount() const { return static_cast<int>(StablingTrackTrainMap.size()); }
    int RecomputeAvailableStablingTracks() const
    {
        const int available = StablingTrackCount - GetOccupiedStablingTrackCount();
        return (available > 0) ? available : 0;
    }

    // 外部异常事件直接删除列车时，清理残留的站台/存车线占用
    void CleanupOrphanedTrains(const std::set<int>& liveTrainIDs)
    {
        int removedPlatformBindings = 0;
        int removedStablingBindings = 0;
        int removedTurnbackStates = 0;
        for (std::map<int, int>::iterator it = TrainPlatformMap.begin(); it != TrainPlatformMap.end();)
        {
            if (liveTrainIDs.find(it->first) == liveTrainIDs.end())
            {
                it = TrainPlatformMap.erase(it);
                ++removedPlatformBindings;
            }
            else ++it;
        }
        for (std::map<int, int>::iterator it = PlatformTrainMap.begin(); it != PlatformTrainMap.end();)
        {
            if (liveTrainIDs.find(it->second) == liveTrainIDs.end())
            {
                it = PlatformTrainMap.erase(it);
                ++removedPlatformBindings;
            }
            else ++it;
        }
        for (std::map<int, int>::iterator it = StablingTrackTrainMap.begin(); it != StablingTrackTrainMap.end();)
        {
            if (liveTrainIDs.find(it->second) == liveTrainIDs.end())
            {
                it = StablingTrackTrainMap.erase(it);
                ++removedStablingBindings;
            }
            else ++it;
        }
        if (liveTrainIDs.find(CurrentUpTrainID) == liveTrainIDs.end()) CurrentUpTrainID = -1;
        if (liveTrainIDs.find(CurrentDownTrainID) == liveTrainIDs.end()) CurrentDownTrainID = -1;
        if (liveTrainIDs.find(TurnbackTrainID) == liveTrainIDs.end()) TurnbackTrainID = -1;
        for (std::map<int, TurnbackState>::iterator it = TurnbackTrainStates.begin();
             it != TurnbackTrainStates.end();)
        {
            if (liveTrainIDs.find(it->first) == liveTrainIDs.end())
            {
                it = TurnbackTrainStates.erase(it);
                ++removedTurnbackStates;
            }
            else ++it;
        }
        if (TurnbackTrainStates.empty()
            && (TurnbackStatus == TB_ARRIVED || TurnbackStatus == TB_CLEARING
                || TurnbackStatus == TB_ENTERING_LINE || TurnbackStatus == TB_CHANGING_END
                || TurnbackStatus == TB_READY))
        {
            TurnbackStatus = TB_NONE;
            TurnbackFailReason.clear();
        }
        if (removedPlatformBindings > 0 || removedStablingBindings > 0
            || removedTurnbackStates > 0)
            DebugLog("列车资源", "清理车站孤儿占用：站ID=" + std::to_string(StationID)
                     + "，股道记录=" + std::to_string(removedPlatformBindings)
                     + "，折返线=" + std::to_string(removedStablingBindings)
                     + "，折返状态=" + std::to_string(removedTurnbackStates));
    }

    // ---------------- 折返时间分项 ----------------
    void SetTurnbackTimeDetail(int clearTime, int enterTime, int changeEndTime,
                               int brakeTestTime, int exitTime)
    {
        TurnbackClearTime = (clearTime > 0) ? clearTime : 0;
        TurnbackEnterTime = (enterTime > 0) ? enterTime : 0;
        TurnbackChangeEndTime = (changeEndTime > 0) ? changeEndTime : 0;
        TurnbackBrakeTestTime = (brakeTestTime > 0) ? brakeTestTime : 0;
        TurnbackExitTime = (exitTime > 0) ? exitTime : 0;
        bTurnbackTimeDetail = true;
    }

    int GetTurnbackTime() const
    {
        if (!bTurnbackTimeDetail) return BaseTurnbackTime;
        const int total = TurnbackClearTime + TurnbackEnterTime + TurnbackChangeEndTime
                        + TurnbackBrakeTestTime + TurnbackExitTime;
        return (total > 0) ? total : BaseTurnbackTime;
    }

    int GetStairEscalatorCount() const { return StairEscalatorCount; }
    void SetStairEscalatorCount(int count) { StairEscalatorCount = count; }

    int AddExitCoordinate(double longitude, double latitude)
    {
        ExitCoordinates.push_back(GeoCoord(longitude, latitude));
        return static_cast<int>(ExitCoordinates.size());
    }
    int GetExitCoordinateCount() const { return static_cast<int>(ExitCoordinates.size()); }
    const GeoCoord* GetExitCoordinate(int index) const
    {
        if (index < 0 || index >= static_cast<int>(ExitCoordinates.size())) return nullptr;
        return &ExitCoordinates[index];
    }

    // ---------------- 拓扑关联区间（定长 4 数组） ----------------
    void SetFieldID(int slot, int fieldID)
    {
        if (slot < 0 || slot > 3) return;
        FieldIDs[slot] = fieldID;
    }
    int GetFieldID(int slot) const
    {
        if (slot < 0 || slot > 3) return -1;
        return FieldIDs[slot];
    }
    // 按方向 + 进/出站取区间ID（direction=+1 上行，-1 下行）
    int GetFieldIDByDirection(int direction, bool bLeaving) const
    {
        return GetFieldID(GetFieldSlot(direction, bLeaving));
    }
    void SetAllFieldIDs(int upIn, int upOut, int downIn, int downOut)
    {
        FieldIDs[FIELD_UP_IN] = upIn;
        FieldIDs[FIELD_UP_OUT] = upOut;
        FieldIDs[FIELD_DOWN_IN] = downIn;
        FieldIDs[FIELD_DOWN_OUT] = downOut;
    }

    // ---------------- 停靠计划静态模板 ----------------
    const StopPlanTemplate& GetStopPlan(int direction) const
    {
        return (direction > 0) ? UpStopPlan : DownStopPlan;
    }
    void SetStopPlan(int direction, const StopPlanTemplate& plan)
    {
        if (direction > 0) UpStopPlan = plan; else DownStopPlan = plan;
    }
    int GetMinStopTime(int direction) const { return GetStopPlan(direction).MinStopTime; }
    int GetMaxStopTime(int direction) const { return GetStopPlan(direction).MaxStopTime; }
    int GetStandardStopTime(int direction, int trainType) const
    {
        return GetStopPlan(direction).GetStandardStopTime(trainType);
    }
    bool IsOvertakeAllowedForTrainType(int direction, int trainType) const
    {
        return GetStopPlan(direction).IsOvertakeAllowed(trainType);
    }

    // ---------------- 实时仿真动态状态：停靠列车 ----------------
    int GetStoppingTrainID(int direction) const
    {
        return (direction > 0) ? CurrentUpTrainID : CurrentDownTrainID;
    }
    void RegisterStoppingTrain(int trainID, int direction)
    {
        if (direction > 0) CurrentUpTrainID = trainID; else CurrentDownTrainID = trainID;
    }
    void ReleaseStoppingTrain(int direction)
    {
        if (direction > 0) CurrentUpTrainID = -1; else CurrentDownTrainID = -1;
    }
    bool IsStoppingTrain(int trainID) const
    {
        return (CurrentUpTrainID == trainID || CurrentDownTrainID == trainID);
    }
    void ClearStoppingTrains() { CurrentUpTrainID = -1; CurrentDownTrainID = -1; }

    // ---------------- 实时仿真动态状态：折返作业 ----------------
    int GetTurnbackTrainID() const { return TurnbackTrainID; }
    TurnbackState GetTurnbackState() const { return TurnbackStatus; }
    int GetTurnbackStartTime() const { return TurnbackStartTime; }
    int GetTurnbackEndTime() const { return TurnbackEndTime; }
    const std::string& GetTurnbackFailReason() const { return TurnbackFailReason; }

    // 折返作业是否占用本站（事件51 在终点站据此抑制"离站销毁"）
    bool IsTurnbackInProgress() const
    {
        return (TurnbackStatus == TB_ARRIVED || TurnbackStatus == TB_CLEARING
                || TurnbackStatus == TB_ENTERING_LINE || TurnbackStatus == TB_CHANGING_END
                || TurnbackStatus == TB_READY);
    }

    // 指定列车是否正在本站折返（多列车并发折返时必须按列车判定）
    bool IsTurnbackInProgressFor(int trainID) const
    {
        std::map<int, TurnbackState>::const_iterator it = TurnbackTrainStates.find(trainID);
        if (it == TurnbackTrainStates.end()) return false;
        TurnbackState s = it->second;
        return (s == TB_ARRIVED || s == TB_CLEARING || s == TB_ENTERING_LINE
                || s == TB_CHANGING_END || s == TB_READY);
    }
    void RegisterTurnbackTrain(int trainID, TurnbackState state)
    {
        TurnbackTrainStates[trainID] = state;
    }
    void UpdateTurnbackTrainState(int trainID, TurnbackState state)
    {
        TurnbackTrainStates[trainID] = state;
    }
    void UnregisterTurnbackTrain(int trainID)
    {
        TurnbackTrainStates.erase(trainID);
    }
    int GetTurnbackTrainCount() const { return static_cast<int>(TurnbackTrainStates.size()); }

    // 开始折返：到站 → 等待清客
    void BeginTurnback(int trainID, int currentTime)
    {
        TurnbackTrainID = trainID;
        TurnbackStatus = TB_ARRIVED;
        TurnbackStartTime = currentTime;
        TurnbackEndTime = -1;
        TurnbackFailReason.clear();
        DebugLog("折返换乘", "站台进入折返到站状态：站ID="
                 + std::to_string(StationID) + "，列车ID="
                 + std::to_string(trainID), currentTime);
    }

    void SetTurnbackState(TurnbackState state, int currentTime)
    {
        TurnbackStatus = state;
        if (state == TB_COMPLETED || state == TB_FAILED) TurnbackEndTime = currentTime;
        DebugLog("折返换乘", "折返状态更新：站ID=" + std::to_string(StationID)
                 + "，列车ID=" + std::to_string(TurnbackTrainID)
                 + "，状态=" + GetTurnbackStateName(state), currentTime);
    }

    // 折返作业完成：释放本站折返占用
    void FinishTurnback(int currentTime)
    {
        TurnbackStatus = TB_COMPLETED;
        TurnbackEndTime = currentTime;
        TurnbackTrainID = -1;
        DebugLog("折返换乘", "站台折返作业完成：站ID=" + std::to_string(StationID),
                 currentTime);
    }

    // 折返异常兜底：记录原因并标记失败（调用方沿用"终点站离站销毁"）
    void FailTurnback(int trainID, const std::string& reason, int currentTime)
    {
        TurnbackTrainID = trainID;
        TurnbackStatus = TB_FAILED;
        TurnbackFailReason = reason;
        TurnbackEndTime = currentTime;
        DebugLog("列车异常", "折返失败：站ID=" + std::to_string(StationID)
                 + "，列车ID=" + std::to_string(trainID)
                 + "，原因=" + reason, currentTime);
    }

    std::string GetTurnbackStateName() const { return GetTurnbackStateName(TurnbackStatus); }

    static std::string GetTurnbackStateName(TurnbackState state)
    {
        switch (state)
        {
        case TB_NONE: return "未折返";
        case TB_ARRIVED: return "折返到站";
        case TB_CLEARING: return "清客中";
        case TB_ENTERING_LINE: return "入折返线中";
        case TB_CHANGING_END: return "换端作业中";
        case TB_READY: return "反方向可发车";
        case TB_COMPLETED: return "折返完成";
        case TB_FAILED: return "折返失败";
        default: return "未知";
        }
    }

    // ---------------- 实时仿真动态状态：越行列车组 ----------------
    // 仅做登记与查询；越行决策与时刻重排由后续调度模块实现
    void RegisterOvertakingGroup(int groupID, const std::vector<int>& trainIDs)
    {
        OvertakingTrainGroups[groupID] = trainIDs;
    }
    void AddTrainToOvertakingGroup(int groupID, int trainID)
    {
        std::vector<int>& group = OvertakingTrainGroups[groupID];
        for (size_t i = 0; i < group.size(); ++i)
            if (group[i] == trainID) return;
        group.push_back(trainID);
    }
    std::vector<int> GetOvertakingGroupIDs() const
    {
        std::vector<int> ids;
        for (std::map<int, std::vector<int> >::const_iterator it = OvertakingTrainGroups.begin();
             it != OvertakingTrainGroups.end(); ++it)
            ids.push_back(it->first);
        return ids;
    }
    const std::vector<int>* GetOvertakingGroupTrains(int groupID) const
    {
        std::map<int, std::vector<int> >::const_iterator it = OvertakingTrainGroups.find(groupID);
        if (it == OvertakingTrainGroups.end()) return nullptr;
        return &it->second;
    }
    bool IsTrainInOvertakingGroup(int trainID) const
    {
        for (std::map<int, std::vector<int> >::const_iterator it = OvertakingTrainGroups.begin();
             it != OvertakingTrainGroups.end(); ++it)
        {
            for (size_t i = 0; i < it->second.size(); ++i)
                if (it->second[i] == trainID) return true;
        }
        return false;
    }
    bool ClearOvertakingGroup(int groupID) { return (OvertakingTrainGroups.erase(groupID) > 0); }
    int GetOvertakingGroupCount() const { return static_cast<int>(OvertakingTrainGroups.size()); }

    // ---------------- 站台封锁与屏蔽门故障 ----------------
    void SetPlatformBlocked(bool blocked) { bPlatformBlocked = blocked; }
    bool IsPlatformBlocked() const { return bPlatformBlocked; }
    void SetPSDDelayFlag(bool delayed) { bPSDDelayFlag = delayed; }
    bool IsPSDDelayFlag() const { return bPSDDelayFlag; }

    // ---------------- 同站反向换乘 ----------------
    bool HasOppositeTransfer() const { return bHasOppositeTransfer; }
    void SetOppositeTransfer(bool enabled, int transferTime = 60, int maxQueue = 500)
    {
        bHasOppositeTransfer = enabled;
        OppositeTransferTime = (transferTime > 0) ? transferTime : 60;
        OppositeTransferMaxQueue = (maxQueue > 0) ? maxQueue : 500;
    }
    int GetOppositeTransferTime() const { return OppositeTransferTime; }
    int GetOppositeTransferMaxQueue() const { return OppositeTransferMaxQueue; }

    // ---------------- 客流统计与客流仿真 ----------------
    void RecordBoard(int count) { RealTimeBoardCount += count; }
    void RecordAlight(int count) { RealTimeAlightCount += count; }
    int GetRealTimeBoardCount() const { return RealTimeBoardCount; }
    int GetRealTimeAlightCount() const { return RealTimeAlightCount; }

    void UpdateWaitingPassengerCount(int count) { WaitingPassengerCount = (count < 0) ? 0 : count; }
    int GetWaitingPassengerCount() const { return WaitingPassengerCount; }

    // 候车是否超限（站台安全容量）：供站台容量条件与拥挤度预警使用
    bool IsWaitingOverCapacity() const
    {
        int capacity = GetPlatformCapacity();
        return (capacity > 0 && WaitingPassengerCount > capacity);
    }

    // 清空本轮实时客流（按统计阶段/分时段调用）
    void ResetRealTimeFlow()
    {
        RealTimeBoardCount = 0;
        RealTimeAlightCount = 0;
    }

    int GetBaseFlow5Min() const { return BaseFlow5Min; }
    void SetBaseFlow5Min(int flow) { BaseFlow5Min = flow; }
    int GetUnitBoardAlightCount() const { return UnitBoardAlightCount; }
    void SetUnitBoardAlightCount(int count) { UnitBoardAlightCount = (count > 0) ? count : 1; }
    double GetHeavyFlowStopDelayFactor() const { return HeavyFlowStopDelayFactor; }
    void SetHeavyFlowStopDelayFactor(double factor)
    {
        HeavyFlowStopDelayFactor = (factor < 1.0) ? 1.0 : factor;
    }

    // 大客流附加停站时间（秒）= 延误系数 × 单位上下车人数基准
    int GetHeavyFlowExtraStopTime() const
    {
        return static_cast<int>(HeavyFlowStopDelayFactor * UnitBoardAlightCount);
    }

    // ---------------- 序列化 ----------------
    std::map<std::string, std::string> ToKeyValues() const
    {
        std::map<std::string, std::string> kv;
        std::string prefix = "station." + IntToString(StationID) + ".";
        kv[prefix + "id"] = IntToString(StationID);
        kv[prefix + "name"] = StationName;
        kv[prefix + "level"] = IntToString(static_cast<int>(Level));
        kv[prefix + "longitude"] = DoubleToString(CenterCoord.X);
        kv[prefix + "latitude"] = DoubleToString(CenterCoord.Y);
        kv[prefix + "turnback"] = bHasTurnbackCondition ? "1" : "0";
        kv[prefix + "turnback.time"] = IntToString(BaseTurnbackTime);
        kv[prefix + "overtake"] = bHasOvertakingCondition ? "1" : "0";
        kv[prefix + "stabling.tracks"] = IntToString(StablingTrackCount);
        kv[prefix + "platform.count"] = IntToString(PlatformCount);
        kv[prefix + "stair.count"] = IntToString(StairEscalatorCount);
        kv[prefix + "exit.count"] = IntToString(GetExitCoordinateCount());
        kv[prefix + "field.upin"] = IntToString(FieldIDs[FIELD_UP_IN]);
        kv[prefix + "field.upout"] = IntToString(FieldIDs[FIELD_UP_OUT]);
        kv[prefix + "field.downin"] = IntToString(FieldIDs[FIELD_DOWN_IN]);
        kv[prefix + "field.downout"] = IntToString(FieldIDs[FIELD_DOWN_OUT]);
        kv[prefix + "stop.min.up"] = IntToString(UpStopPlan.MinStopTime);
        kv[prefix + "stop.max.up"] = IntToString(UpStopPlan.MaxStopTime);
        kv[prefix + "stop.min.down"] = IntToString(DownStopPlan.MinStopTime);
        kv[prefix + "stop.max.down"] = IntToString(DownStopPlan.MaxStopTime);
        kv[prefix + "stop.time.up"] = IntToString(UpStopPlan.GetStandardStopTime(0));
        kv[prefix + "stop.time.down"] = IntToString(DownStopPlan.GetStandardStopTime(0));
        kv[prefix + "flow.base5min"] = IntToString(BaseFlow5Min);
        kv[prefix + "flow.unit"] = IntToString(UnitBoardAlightCount);
        kv[prefix + "flow.factor"] = DoubleToString(HeavyFlowStopDelayFactor);
        for (int i = 0; i < PlatformCount && i < static_cast<int>(Platforms.size()); ++i)
        {
            std::string p = prefix + "platform." + IntToString(i) + ".";
            const Platform& plat = Platforms[i];
            kv[p + "type"] = IntToString(plat.Type);
            kv[p + "track"] = IntToString(plat.TrackID);
            kv[p + "length"] = IntToString(plat.EffectiveLength);
            kv[p + "psd.open"] = IntToString(plat.PSDOpenTime);
            kv[p + "psd.close"] = IntToString(plat.PSDCloseTime);
            kv[p + "maxwaiting"] = IntToString(plat.MaxWaitingPassengers);
        }
        return kv;
    }

    std::string ToJson() const
    {
        std::map<std::string, std::string> kv = ToKeyValues();
        std::ostringstream oss;
        oss << "{";
        bool bFirst = true;
        for (std::map<std::string, std::string>::const_iterator it = kv.begin(); it != kv.end(); ++it)
        {
            if (!bFirst) oss << ",";
            bFirst = false;
            oss << "\"" << EscapeJsonString(it->first) << "\":\""
                << EscapeJsonString(it->second) << "\"";
        }
        oss << "}";
        return oss.str();
    }

    // 整型转字符串（统一复用公共内核的 IntToStr，避免各模块重复实现）
    static std::string IntToString(int value) { return IntToStr(value); }

    static std::string DoubleToString(double value)
    {
        std::ostringstream oss;
        oss << value;
        return oss.str();
    }
};

#endif // STATION_H
