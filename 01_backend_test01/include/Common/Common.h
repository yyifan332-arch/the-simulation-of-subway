#ifndef COMMON_H
#define COMMON_H

#include <string>
#include <vector>
#include <queue>
#include <set>
#include <cstdlib>
#include <iostream>
#include <sstream>
#include <ctime>

// ==================== 枚举定义 ====================

// 事件阶段
enum EventStage {
    EVENT_BEGIN = 0,    // 开始事件
    EVENT_END = 1,      // 结束事件
    EVENT_ATOMIC = -1   // 瞬时事件
};

// 事件状态
enum EventStatus {
    EVENT_PENDING = 0,      // 待执行
    EVENT_EXECUTING = 1,    // 执行中
    EVENT_COMPLETED = 2,    // 已完成
    EVENT_CANCELLED = 3     // 取消作废
};

// 事件优先级
enum EventPriority {
    PRIORITY_LOWEST = -1,   // 最低优先级（上下车/离站处理等批量处理事件：须在状态转移（事件44/45）之后执行，
                            // 保证检查车门/容量等资源时，状态转移已更新对应条件值）
    PRIORITY_LOW = 0,       // 低优先级（正常事件）
    PRIORITY_MEDIUM = 1,    // 中优先级（正常事件）
    PRIORITY_HIGH = 2,      // 高优先级（无需考虑条件冲突）
    PRIORITY_CRITICAL = 3,  // 高优先级（独立运行）
    PRIORITY_ABNORMAL= 4    // 异常事件（无需考虑条件冲突）
};

// 事件类别
enum EventCategory {
    CATEGORY_NORMAL = 0,    // 正常事件
    CATEGORY_ABNORMAL = 1   // 异常事件
};

// 事件时间安排要求（TimeConstraint.TimeArrangementReq 字段取值说明）
//  -1          : 尽可能早（EventQueue 中对应 forward search）
//  INF(1000000000) : 尽可能晚（EventQueue 中对应 backward search）
//  其他值(0,1,2,...) : 尽可能靠近该时间
// 注意：此字段为 int 类型，可自由编写任意整数值，不受枚举限制。

// 乘客状态
// 状态流转：已生成 -> 进站中 -> 前往候车中 -> 上车等待队列中 -> 上车中 -> 列车中 -> 下车中
//          -> 前往离站中 -> 离站队列中 -> 离站中 -> 已离站
enum PassengerStatus {
    PS_GENERATED = 0,           // 已生成
    PS_ENTERING = 1,            // 进站中
    PS_WAITING = 2,             // 前往候车中（进站完成后走向候车区）
    PS_WAITING_BOARDING = 3,    // 上车等待队列中（已进入候车队列，等待上车）
    PS_BOARDING = 4,            // 上车中
    PS_IN_TRANSIT = 5,          // 列车中
    PS_ALIGHTING = 6,           // 下车中
    PS_WAITING_LEAVING = 7,     // 离站队列中（已进入离站队列，等待通过出站闸机）
    PS_LEAVING = 8,             // 离站中
    PS_DEPARTED = 9,            // 已离站
    PS_ABANDONED = 10,          // 弃乘
    PS_OFFLINE_CLEARED = 11,    // 掉线清退
    PS_EVACUATED = 12,          // 已疏散
    PS_TO_LEAVING = 13          // 前往离站中（下车完成后走向出站区）
};

// 实体类型
enum EntityType {
    ENTITY_TRAIN = 0,
    ENTITY_STATION = 1,
    ENTITY_SECTION = 2,
    ENTITY_TRANSFER_CHANNEL = 3
};

// 条件ID（资源条件）
enum ConditionID {
    COND_PLATFORM_CAPACITY = 0,     // 站台空余容量
    COND_TRANSFER_CHANNEL = 4,      // 换乘通道可用
    COND_TRAIN_OPERATIONAL = 5,     // 列车运行正常
    COND_ENTRANCE_GATE_BASE = 4000, // 进站闸机基值（实际ID = BASE + StationID）
    COND_EXIT_GATE_BASE = 7000,     // 出站闸机基值（实际ID = BASE + StationID，仿照进站闸机）
    COND_DOOR_CLEAR_BASE = 9000,    // 车门基值（实际ID = BASE + TrainID*车厢数 + 车厢ID，每列车每车厢独立）
    COND_PLATFORM_OPERATIONAL = 9,  // 站台运行正常
    COND_CAR_CAPACITY_BASE = 15000, // 车厢容量基值（实际ID = BASE + TrainID*车厢数 + 车厢ID，每车厢独立）
    COND_PLATFORM_CAPACITY_BASE = 20000 // 站台容量基值（实际ID = BASE + 站台号，每站台独立）
};
int COND_ENTRANCE_GATE_SUM;// 车站进站闸机数量
int COND_EXIT_GATE_SUM;    // 车站出站闸机数量
int COND_DOOR_CLEAR_SUM;   // 每车厢车门可通过人数（仿闸机，每列车每车厢独立）

// 每列车车厢数（车门/容量按车厢独立，每节车厢一个车门容量条件与一个车厢容量条件）
const int COND_TRAIN_CAR_COUNT = 4;

// 容量默认值：每列车 600 人，均分到 4 节车厢（每车厢 150 人）
const int TRAIN_CAPACITY_DEFAULT = 600;
const int CAR_CAPACITY_DEFAULT = TRAIN_CAPACITY_DEFAULT / COND_TRAIN_CAR_COUNT;

// 根据站台ID获取进站闸机条件ID（每个站台独立）
// 使用 BASE + StationID 的方式确保每个站台有独立的条件ID
inline int GetEntranceGateCond(int stationID) {
    return COND_ENTRANCE_GATE_BASE + stationID;
}

// 根据站台ID获取出站闸机条件ID（每个站台独立，仿照进站闸机）
// 使用 BASE + StationID 的方式确保每个站台有独立的条件ID
inline int GetExitGateCond(int stationID) {
    return COND_EXIT_GATE_BASE + stationID;
}

// 根据列车ID+车厢ID获取车厢容量条件ID（每列车每车厢独立容量）
// 使用 COND_CAR_CAPACITY_BASE + TrainID*车厢数 + 车厢ID
inline int GetCarCapacityCond(int trainID, int carIndex) {
    return COND_CAR_CAPACITY_BASE + trainID * COND_TRAIN_CAR_COUNT + carIndex;
}

// 根据列车ID+车厢ID获取车门条件ID（每列车每车厢独立，仿照闸机设计）
// 使用 COND_DOOR_CLEAR_BASE + TrainID*车厢数 + 车厢ID 确保每列车每节车厢有独立的车门可通过人数条件
inline int GetDoorClearCond(int trainID, int carIndex) {
    return COND_DOOR_CLEAR_BASE + trainID * COND_TRAIN_CAR_COUNT + carIndex;
}

// 根据站台号获取站台容量条件ID（每站台独立）
// 实际ID = COND_PLATFORM_CAPACITY_BASE + 站台号
inline int GetPlatformCapacityCond(int stationID) {
    return COND_PLATFORM_CAPACITY_BASE + stationID;
}

// ==================== 列车实体 ====================
// 列车运行状态
enum TrainStatus {
    TRAIN_RUNNING = 0,      // 区间行驶中
    TRAIN_AT_STATION = 1,   // 站内停留（上下车窗口内）
    TRAIN_DESTROYED = 2     // 已销毁（到达终点离站后移除）
};

// 列车实体（单条线路、上下行独立；见 单线轨道交通仿真_列车运行模型规划.md）
struct Train {
    int TrainID;             // 列车ID（全局唯一，含上下行；一个车次对应一列实体列车）
    int ServiceID;           // 车次号（时刻表）
    int Direction;           // 1=上行(1→N)，-1=下行(N→1)
    int CurrentStationID;    // 当前所在站（-1=区间内）
    int NextStationID;       // 下一站（当前站+方向；终点=-1）
    int PrevStationID;       // 上一站（终点销毁标记）
    TrainStatus Status;      // 运行状态（TRAIN_RUNNING / TRAIN_AT_STATION / TRAIN_DESTROYED）
    int ArriveTime;          // 本次到站时刻
    int DepartTime;          // 本次离站时刻（来自时刻表）
    int TerminusStationID;   // 终到站（小交路时早于线路终点）
    int CarCount;            // 编组辆数
    int Capacity;            // 定员（全列车）
    std::string TrainSet;    // 车底号（时刻表字段，用于交路标识）
    std::string TrainType;   // 车型
    double MaxSpeedKmh;      // 最高速度
    double Accel;            // 加速度 m/s²
    double Decel;            // 制动率 m/s²
    int CurrentTrackID;      // 当前股道/站台编号（-1=未知）
    int NextArriveTime;      // 下一站计划到达时刻（-1=无）
    int SectionStartTime;    // 当前区间进入时刻
    int SectionEndTime;      // 当前区间计划到达时刻
    int SectionFromStationID;// 当前区间起点站
    int SectionToStationID;  // 当前区间终点站
    double SectionProgress;  // 当前区间进度 0.0~1.0
    int SectionDistanceM;    // 当前区间里程（米）
    int PositionUpdatedTime; // 最近一次位置更新时间
    int LastPosFrom;         // 上次记录位置：区间起点
    int LastPosTo;           // 上次记录位置：区间终点
    int LastPosStatus;       // 上次记录位置：列车状态
    std::set<int> ServedStations; // 本车次办客站集合（通过站/终到站之外）
    // 车上乘客由 Passenger.TrainID 反向关联；下车站记录见 Simulation::TrainAlightingRecords

    Train()
        : TrainID(-1), ServiceID(0), Direction(1), CurrentStationID(-1), NextStationID(-1)
        , PrevStationID(-1), Status(TRAIN_RUNNING), ArriveTime(-1), DepartTime(-1)
        , TerminusStationID(-1), CarCount(4), Capacity(600), TrainType("默认车型")
        , MaxSpeedKmh(80.0), Accel(1.0), Decel(1.0), CurrentTrackID(-1)
        , NextArriveTime(-1), SectionStartTime(-1), SectionEndTime(-1)
        , SectionFromStationID(-1), SectionToStationID(-1), SectionProgress(0.0)
        , SectionDistanceM(0), PositionUpdatedTime(-1), LastPosFrom(-1), LastPosTo(-1)
        , LastPosStatus(-1) {}
};

// ==================== 车底实体 ====================
// 车底是连续担当多个车次的物理单元；车次只是运用任务。
enum TrainSetStatus {
    TSET_OUT_OF_SERVICE = 0,    // 未上线/停用
    TSET_STANDBY = 1,           // 待命
    TSET_IN_SERVICE = 2,        // 运用中
    TSET_TURNBACK = 3,          // 折返中
    TSET_DEPOT = 4              // 在段/回段
};

struct TrainSet {
    std::string SetID;          // 车底号
    int CarCount;               // 编组辆数
    int Capacity;               // 定员
    std::string TrainType;      // 车型
    double MaxSpeedKmh;         // 最高速度
    double Accel;               // 加速度
    double Decel;               // 制动率
    int Direction;              // 当前服务方向（1/-1）
    int CurrentTrainID;         // 当前绑定的列车实体（-1=未绑定）
    int CurrentStationID;       // 当前所在站（-1=区间/未知）
    int TurnbackTrack;          // 当前折返线/存车线编号（-1=未知）
    int FirstServiceID;         // 首个车次（出段上线）
    int LastServiceID;          // 末个车次（回段退出）
    TrainSetStatus Status;      // 车底状态
    std::vector<int> ServiceIDs;// 运用计划中担当的车次（按计划顺序）

    TrainSet()
        : CarCount(4), Capacity(600), TrainType("默认车型")
        , MaxSpeedKmh(80.0), Accel(1.0), Decel(1.0)
        , Direction(1), CurrentTrainID(-1), CurrentStationID(-1), TurnbackTrack(-1)
        , FirstServiceID(0), LastServiceID(0), Status(TSET_STANDBY) {}
};

// ==================== 站台乘客移动算法 ====================
// 站台乘客移动统一使用**社会力模型（Social Force Model）** + 连续坐标地图（米）。
// 见 SocialForceMovement.h（UpdateSocialForceMovement / AddPassengerToPedestrians）、
//    PedestrianPool.h（PedestrianPool SoA 池）与 Common/PlatformMap.h（连续坐标站台地图）。
// （原鸟群算法 Boids 与元胞自动机 CA 均已删除。）


// 下一行为类型：定义乘客的下一步目标行为
enum NextBehaviorType {
    NB_NONE = 0,                    // 无下一行为
    NB_TO_PLATFORM_WAITING = 1,     // 前往站台内列车id车厢id等待区域
    NB_TO_TRAIN_DOOR = 2,           // 前往列车内车厢id车门区域
    NB_TO_EXIT_GATE = 3,            // 前往出口闸机
    NB_TO_TRANSFER_CHANNEL = 4      // 前往换乘通道
};

// 下一行为参数结构：定义乘客的下一步行为目标及参数
struct NextBehavior {
    NextBehaviorType Type;          // 行为类型
    int TrainID;                    // 列车ID（用于前往站台等待区域）
    int CarriageID;                 // 车厢ID（用于前往站台等待区域/前往列车车门区域）
    int WaitingAreaID;              // 等待区域ID（用于前往站台等待区域）
    int DoorAreaID;                 // 车门区域ID（用于前往列车车门区域）

    NextBehavior()
        : Type(NB_NONE)
        , TrainID(-1)
        , CarriageID(-1)
        , WaitingAreaID(-1)
        , DoorAreaID(-1)
    {
    }

    // 静态工厂方法：创建"前往站台内列车id车厢id等待区域"行为
    static NextBehavior ToPlatformWaiting(int trainID, int carriageID, int waitingAreaID)
    {
        NextBehavior nb;
        nb.Type = NB_TO_PLATFORM_WAITING;
        nb.TrainID = trainID;
        nb.CarriageID = carriageID;
        nb.WaitingAreaID = waitingAreaID;
        return nb;
    }

    // 静态工厂方法：创建"前往列车内车厢id车门区域"行为
    static NextBehavior ToTrainDoor(int carriageID, int doorAreaID)
    {
        NextBehavior nb;
        nb.Type = NB_TO_TRAIN_DOOR;
        nb.CarriageID = carriageID;
        nb.DoorAreaID = doorAreaID;
        return nb;
    }

    // 静态工厂方法：创建"前往出口闸机"行为
    static NextBehavior ToExitGate()
    {
        NextBehavior nb;
        nb.Type = NB_TO_EXIT_GATE;
        return nb;
    }

    // 静态工厂方法：创建"前往换乘通道"行为
    static NextBehavior ToTransferChannel()
    {
        NextBehavior nb;
        nb.Type = NB_TO_TRANSFER_CHANNEL;
        return nb;
    }
};

// ==================== 工具函数 ====================

// 解析文件路径：将相对路径转换为绝对路径，绝对路径直接返回
inline std::string ResolveFilePath(const std::string& filePath)
{
    std::string finalPath = filePath;

    // 判断是否为绝对路径
    bool isAbsolutePath = false;

#ifdef _WIN32
    // Windows绝对路径检测：盘符+冒号+反斜杠（如 C:\ 或 C:/）或 UNC路径（\\server\share）
    if ((filePath.length() >= 3 && filePath[1] == ':' && (filePath[2] == '\\' || filePath[2] == '/')) ||
        (filePath.length() >= 2 && filePath[0] == '\\' && filePath[1] == '\\'))
    {
        isAbsolutePath = true;
    }
#else
    // Unix/Linux绝对路径检测：以斜杠开头
    if (filePath.length() >= 1 && filePath[0] == '/')
    {
        isAbsolutePath = true;
    }
#endif

    // 如果是相对路径，解析为绝对路径
    if (!isAbsolutePath)
    {
        char* resolvedPath = nullptr;
#ifdef _WIN32
        resolvedPath = _fullpath(nullptr, filePath.c_str(), 0);
#else
        resolvedPath = realpath(filePath.c_str(), nullptr);
#endif
        if (resolvedPath != nullptr)
        {
            finalPath = resolvedPath;
            free(resolvedPath);
        }
    }

    return finalPath;
}

// ==================== 全局常量定义 ====================

const int INF = 1000000000;             // 无穷大（用于时间安排要求）
const int MAX_DELAY = 300;              // 最大允许延迟（秒）
const int MAX_ADVANCE = 60;             // 最大允许提前（秒）
const int TOLERANCE = 30;               // 时间容差（秒）
const int DEFAULT_DURATION = 60;        // 默认事件持续时间（秒）
const int RESCHEDULE_OFFSET = 30;       // 重调度偏移时间（秒）
const int MAX_RESCHEDULE_COUNT = 3;     // 最大重调度次数
const int TIME_STEP = 1;                // 仿真时间步进（秒）
const int DEFAULT_ENTER_PLATFORM_TIME = 1;  // 默认进入站台耗时（秒）
const int DEFAULT_BOARD_TIME = 1;       // 默认上车耗时（秒）
const int DEFAULT_ALIGHT_TIME = 1;      // 默认下车耗时（秒）
const int DEFAULT_LEAVE_STATION_TIME = 1; // 默认离站耗时（秒）：通过出站闸机的耗时（仿进站闸机）
// ---- 未启用社会力（非 SF）站台的固定转移时间（暂定值，见方案 v2）----
// 非 SF 站台没有空间运动，用"固定时间"替代行走过程，只由 StateTransitionEvents.h 的
// Duration_Waiting_WaitingBoarding（2→3）与 Duration_ToLeaving_WaitingLeaving（13→7）使用。
const int NON_SF_WALK_TO_DOOR_TIME = 10;  // 非 SF：进站完成 → 走到车门候车队列
const int NON_SF_WALK_TO_EXIT_TIME = 10;  // 非 SF：下车完成 → 走到出站口
const int DEFAULT_MAX_WAIT_TIME = 600;  // 默认最大容忍等待时间（秒）

// 弃乘归因：一次"完整停站窗口(30s) + 5s 余量"内到站，才算乘客"有机会上车"；
// 晚于该间隔才到站的列车不计（否则"恰好在到站那一刻超时"会被误判成"因拥挤没上去"）。
const int SF_ABANDON_LEAD = 35;   // 停站窗口 30s + 5s 余量
const int EMERGENCY_EVACUATE_TO_PLATFORM_TIME = 30; // 紧急疏散至站台时间（秒）：列车在区间运行时发生紧急事件/掉线，
                                                    // 乘客从区间紧急疏散至最近站台的耗时（见 异常事件流程说明.md）
const int DEFAULT_MAX_TRANSFER_COUNT = 1; // 默认最大换乘次数（0=不允许换乘，坐过站即弃乘）

// ==================== 乘客出行计划表结构 ====================

// 乘客出行计划条目：定义一名乘客计划到达车站的时间及目的地
struct PassengerScheduleEntry {
    int ArrivalTime;            // 计划到达时刻（仿真时间，秒）
    int StartStationID;         // 起始站ID
    int DestinationStationID;   // 目标站ID
    int MaxWaitTime;            // 最大容忍等待时间（秒），默认 DEFAULT_MAX_WAIT_TIME
    int MaxTransferCount;       // 最大换乘次数（达到后不再换乘，正常出站并记弃乘），默认 DEFAULT_MAX_TRANSFER_COUNT

    PassengerScheduleEntry()
        : ArrivalTime(0), StartStationID(0), DestinationStationID(0),
          MaxWaitTime(DEFAULT_MAX_WAIT_TIME), MaxTransferCount(DEFAULT_MAX_TRANSFER_COUNT) {}

    PassengerScheduleEntry(int arrivalTime, int startStationID, int destinationStationID,
                           int maxWaitTime = DEFAULT_MAX_WAIT_TIME,
                           int maxTransferCount = DEFAULT_MAX_TRANSFER_COUNT)
        : ArrivalTime(arrivalTime), StartStationID(startStationID), DestinationStationID(destinationStationID),
          MaxWaitTime(maxWaitTime), MaxTransferCount(maxTransferCount) {}
};

// ==================== 队列条目 ====================

// 队列条目：只承载乘客ID（乘客组已移除）
struct QueueEntry {
    int ID;             // 乘客ID

    QueueEntry() : ID(0) {}
    QueueEntry(int id) : ID(id) {}
};

// 站外排队队列条目（兼容旧引用）
typedef QueueEntry StationEntranceEntry;

// ==================== 调试日志系统 ====================
// 调试日志系统的输出、保存功能已封装至单独头文件 DebugLogger.h
#include "../DebugLogger.h"

#endif // COMMON_H
