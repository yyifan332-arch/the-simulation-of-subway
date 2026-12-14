#ifndef PASSENGERGROUP_H
#define PASSENGERGROUP_H

#include "Common.h"
#include <vector>

// ==================== 分组模式 ====================
// GROUP_MODE_NONE      : 关闭分组（所有乘客按独立个体处理，等同原逻辑）
// GROUP_MODE_BY_SEGMENT: 按段分组（两个分组点归组：进站完成→候车组、下车完成→离站/换乘组；
//                        组批量处理已停用，上车/下车/离站均按独立乘客逐个处理）
enum GroupMode {
    GROUP_MODE_NONE = 0,
    GROUP_MODE_BY_SEGMENT = 1
};

// ==================== 分组常量 ====================
const int TIME_WINDOW_THRESHOLD = 10;   // 分组时间窗口（秒）：乘客并入组需满足 |当前时刻 - 组SceneTime| <= 阈值
const int MAX_GROUP_SIZE = 50;          // 组最大人数：达到后新乘客另起新组
// 列车行程时间占位（秒）：当前无列车运行模型（TrainModel.h 未实现），
// 以常量近似"上车完成后列车驶往目的站"的时间（预留）。
const int TRAIN_TRAVEL_TIME = 30;

// ==================== 位置类型 ====================
const int GLOC_PLATFORM = 1;        // 站台（候车组：分组点1，进站完成归组）
const int GLOC_LEAVING_SIDE = 4;    // 离站侧（离站/换乘组：分组点3，下车完成归组）

// 默认方向（单线单方向模型，暂无上下行区分）
const int DIRECTION_DEFAULT = 0;

// ==================== 组状态（与乘客状态一一对应） ====================
enum GroupStatus {
    GS_GENERATED = 0,           // 已生成
    GS_ENTERING = 1,            // 进站中
    GS_WAITING = 2,             // 前往候车中（进站完成后走向候车区）
    GS_WAITING_BOARDING = 3,    // 上车等待队列中
    GS_BOARDING = 4,            // 上车中
    GS_IN_TRANSIT = 5,          // 列车中
    GS_ALIGHTING = 6,           // 下车中
    GS_WAITING_LEAVING = 7,     // 离站队列中
    GS_LEAVING = 8,             // 离站中
    GS_DEPARTED = 9,            // 已离站
    GS_ABANDONED = 10,          // 弃乘
    GS_OFFLINE_CLEARED = 11,    // 掉线清退
    GS_EVACUATED = 12,          // 已疏散
    GS_TO_LEAVING = 13          // 前往离站中（下车完成后走向出站区）
};

// 根据位置类型返回组的基础（可接受新成员）状态
inline GroupStatus GetGroupBaseStatus(int locationType)
{
    switch (locationType)
    {
        case GLOC_PLATFORM:     return GS_WAITING;        // 候车组（站台）：成员前往候车中
        case GLOC_LEAVING_SIDE: return GS_TO_LEAVING;     // 离站/换乘组（离站侧）：成员前往离站中
        default:                return GS_WAITING;
    }
}

// 组键：位置类型 + 位置ID + 段结束点（用于定位/索引分组）
struct GroupKey {
    int LocationType;
    int LocationID;
    int SegmentEndID;

    GroupKey() : LocationType(0), LocationID(0), SegmentEndID(0) {}
    GroupKey(int lt, int li, int se) : LocationType(lt), LocationID(li), SegmentEndID(se) {}

    bool operator<(const GroupKey& o) const
    {
        if (LocationType != o.LocationType) return LocationType < o.LocationType;
        if (LocationID != o.LocationID) return LocationID < o.LocationID;
        return SegmentEndID < o.SegmentEndID;
    }
};

// ==================== 乘客组 ====================
// 当前为**扁平分组**：组按需创建（AddPassengerToGroup）、空组回收（RemovePassengerFromGroup），
// 无嵌套/骨架等结构（原有 ParentGroupID/Level/ChildGroupIDs/DestIndex/IsSkeleton/SkeletonReady
// 等树与骨架字段、组批量就绪计数 ReadyCount 均已废除移除）。
class PassengerGroup {
public:
    int GroupID;                     // 组唯一标识
    int LocationType;                // 位置类型（1=站台/4=离站侧）
    int LocationID;                  // 位置ID（站台号/离站号）
    int SegmentEndID;                // 段结束点（方向/目标站；组键组成部分）
    GroupStatus Status;              // 组状态（与乘客状态一一对应）
    int SceneTime;                   // 场景时间（时间窗口基准）
    int CarIndex;                    // 车厢ID（每列车每车厢独立车门容量；创建时 = GroupID % COND_TRAIN_CAR_COUNT）
    std::vector<int> PassengerIDs;   // 组内乘客ID

    PassengerGroup()
        : GroupID(0)
        , LocationType(0)
        , LocationID(0)
        , SegmentEndID(0)
        , Status(GS_WAITING)
        , SceneTime(0)
        , CarIndex(0)
    {
    }

    int GetGroupSize() const { return static_cast<int>(PassengerIDs.size()); }

    // 组是否可接受新成员：状态为位置对应的基础状态，且未达容量上限
    bool AcceptingMembers() const
    {
        /*待确认*/
        return Status == GetGroupBaseStatus(LocationType)
            && GetGroupSize() < MAX_GROUP_SIZE;
    }
};

#endif // PASSENGERGROUP_H
