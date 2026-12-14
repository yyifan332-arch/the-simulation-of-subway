#ifndef TRAINSET_H
#define TRAINSET_H

// ============================================================================
// 【WuDR 新增】TrainSet.h —— 车底（车辆编组）管理
// ----------------------------------------------------------------------------
// TrainSet 表示一列可重复投入运营的车底，而不是一次性的 Train 事件对象：
//   - SetID、车型、编组辆数、定员；
//   - 所属车辆段/起点站；
//   - 当前绑定的 TrainID 与运行方向；
//   - 空闲/运用/折返/检修/退役状态；
//   - 累计里程、折返次数、最近可用时刻。
//
// 当前系统没有独立车辆段实体，因此 HomeDepotStationID 用线路端头站代替。
// 车底复用是折返模式的基础：Train 可以销毁，但 TrainSet 可以被下一次乘务复用。
// ============================================================================

#include <map>
#include <string>
#include "../../Common/Common.h"

enum TrainSetState {
    TSS_IDLE = 0,           // 空闲可用
    TSS_IN_SERVICE = 1,     // 运用中
    TSS_TURNBACK = 2,       // 折返作业中
    TSS_MAINTENANCE = 3,    // 检修/不可用
    TSS_RETIRED = 4         // 退役
};

struct TrainSet {
    int SetID;                  // 车底ID
    int TrainType;              // 车型：0=普通车，1=快车（预留）
    int CarCount;               // 编组辆数
    int Capacity;               // 定员（人）
    int HomeDepotStationID;     // 所属车辆段/端头站（-1=未指定）

    int CurrentTrainID;         // 当前绑定的 TrainID（-1=空闲）
    int CurrentServiceID;       // 当前乘务/班次ID（-1=无）
    int CurrentDirection;       // 当前运行方向
    TrainSetState State;        // 车底状态
    int AvailableTime;          // 最早可用时刻
    int LastTurnbackTime;       // 上次折返完成时刻
    int TurnbackCount;          // 折返次数
    long long MileageMeters;    // 累计里程（米）
    std::string Note;           // 备注/检修原因

    TrainSet()
        : SetID(-1), TrainType(0), CarCount(COND_TRAIN_CAR_COUNT)
        , Capacity(TRAIN_CAPACITY_DEFAULT)
        , HomeDepotStationID(-1)
        , CurrentTrainID(-1), CurrentServiceID(-1), CurrentDirection(1)
        , State(TSS_IDLE), AvailableTime(0), LastTurnbackTime(-1)
        , TurnbackCount(0), MileageMeters(0)
    {
    }

    bool IsAvailable(int time) const
    {
        return (State == TSS_IDLE) && (AvailableTime <= time);
    }

    std::string GetStateName() const
    {
        switch (State)
        {
        case TSS_IDLE: return "空闲";
        case TSS_IN_SERVICE: return "运用中";
        case TSS_TURNBACK: return "折返中";
        case TSS_MAINTENANCE: return "检修";
        case TSS_RETIRED: return "退役";
        default: return "未知";
        }
    }
};

class TrainSetManager {
public:
    std::map<int, TrainSet> Sets;
    int NextSetID;

    TrainSetManager() : NextSetID(1) {}

    void Clear()
    {
        Sets.clear();
        NextSetID = 1;
    }

    int CreateSet(int trainType = 0, int carCount = COND_TRAIN_CAR_COUNT,
                  int capacity = TRAIN_CAPACITY_DEFAULT,
                  int homeDepotStationID = -1, int currentTime = 0)
    {
        TrainSet set;
        set.SetID = NextSetID++;
        set.TrainType = trainType;
        set.CarCount = (carCount > 0) ? carCount : COND_TRAIN_CAR_COUNT;
        set.Capacity = (capacity > 0) ? capacity : TRAIN_CAPACITY_DEFAULT;
        set.HomeDepotStationID = homeDepotStationID;
        set.AvailableTime = currentTime;
        Sets[set.SetID] = set;
        DebugLog("列车初始化", "创建车底：车底ID=" + std::to_string(set.SetID)
                 + "，车型=" + std::to_string(trainType)
                 + "，车厢数=" + std::to_string(set.CarCount)
                 + "，定员=" + std::to_string(set.Capacity)
                 + "，车辆段站ID=" + std::to_string(homeDepotStationID), currentTime);
        return set.SetID;
    }

    TrainSet* Find(int setID)
    {
        std::map<int, TrainSet>::iterator it = Sets.find(setID);
        return (it == Sets.end()) ? nullptr : &it->second;
    }

    const TrainSet* Find(int setID) const
    {
        std::map<int, TrainSet>::const_iterator it = Sets.find(setID);
        return (it == Sets.end()) ? nullptr : &it->second;
    }

    TrainSet* FindByTrain(int trainID)
    {
        if (trainID < 0) return nullptr;
        for (std::map<int, TrainSet>::iterator it = Sets.begin(); it != Sets.end(); ++it)
            if (it->second.CurrentTrainID == trainID) return &it->second;
        return nullptr;
    }

    const TrainSet* FindByTrain(int trainID) const
    {
        if (trainID < 0) return nullptr;
        for (std::map<int, TrainSet>::const_iterator it = Sets.begin(); it != Sets.end(); ++it)
            if (it->second.CurrentTrainID == trainID) return &it->second;
        return nullptr;
    }

    // 优先复用空闲车底；没有可用车底时新建一列。
    int AcquireForTrain(int trainID, int trainType, int homeDepotStationID,
                        int currentTime, int capacity = TRAIN_CAPACITY_DEFAULT,
                        int carCount = COND_TRAIN_CAR_COUNT)
    {
        TrainSet* alreadyBound = FindByTrain(trainID);
        if (alreadyBound != nullptr)
        {
            DebugLog("列车初始化", "复用已绑定车底：列车ID=" + std::to_string(trainID)
                     + "，车底ID=" + std::to_string(alreadyBound->SetID), currentTime);
            return alreadyBound->SetID;
        }

        for (std::map<int, TrainSet>::iterator it = Sets.begin(); it != Sets.end(); ++it)
        {
            TrainSet& set = it->second;
            if (set.State != TSS_IDLE || set.AvailableTime > currentTime) continue;
            if (set.TrainType != trainType) continue;
            if (homeDepotStationID >= 0 && set.HomeDepotStationID >= 0
                && set.HomeDepotStationID != homeDepotStationID) continue;
            set.CurrentTrainID = trainID;
            set.CurrentServiceID = trainID;
            set.State = TSS_IN_SERVICE;
            set.AvailableTime = currentTime;
            DebugLog("列车初始化", "分配空闲车底：列车ID=" + std::to_string(trainID)
                     + "，车底ID=" + std::to_string(set.SetID)
                     + "，车型=" + std::to_string(set.TrainType), currentTime);
            return set.SetID;
        }

        const int setID = CreateSet(trainType, carCount, capacity, homeDepotStationID, currentTime);
        TrainSet* set = Find(setID);
        if (set != nullptr)
        {
            set->CurrentTrainID = trainID;
            set->CurrentServiceID = trainID;
            set->State = TSS_IN_SERVICE;
        }
        DebugLog("列车初始化", "绑定新造车底：列车ID=" + std::to_string(trainID)
                 + "，车底ID=" + std::to_string(setID), currentTime);
        return setID;
    }

    bool MarkInService(int trainID, int currentTime, int direction = 1)
    {
        TrainSet* set = FindByTrain(trainID);
        if (set == nullptr)
        {
            DebugLog("列车异常", "车底投入运用失败：未找到列车ID="
                     + std::to_string(trainID), currentTime);
            return false;
        }
        set->State = TSS_IN_SERVICE;
        set->CurrentDirection = direction;
        set->AvailableTime = currentTime;
        DebugLog("列车资源", "车底投入运用：车底ID=" + std::to_string(set->SetID)
                 + "，列车ID=" + std::to_string(trainID)
                 + "，方向=" + std::to_string(direction), currentTime);
        return true;
    }

    bool MarkTurnback(int trainID, int currentTime)
    {
        TrainSet* set = FindByTrain(trainID);
        if (set == nullptr)
        {
            DebugLog("列车异常", "车底进入折返失败：未找到列车ID="
                     + std::to_string(trainID), currentTime);
            return false;
        }
        set->State = TSS_TURNBACK;
        set->LastTurnbackTime = currentTime;
        set->AvailableTime = currentTime;
        DebugLog("折返换乘", "车底进入折返：车底ID=" + std::to_string(set->SetID)
                 + "，列车ID=" + std::to_string(trainID), currentTime);
        return true;
    }

    bool FinishTurnback(int trainID, int currentTime, int direction)
    {
        TrainSet* set = FindByTrain(trainID);
        if (set == nullptr)
        {
            DebugLog("列车异常", "车底结束折返失败：未找到列车ID="
                     + std::to_string(trainID), currentTime);
            return false;
        }
        set->State = TSS_IN_SERVICE;
        set->CurrentDirection = direction;
        set->LastTurnbackTime = currentTime;
        set->TurnbackCount++;
        set->AvailableTime = currentTime;
        DebugLog("折返换乘", "车底结束折返：车底ID=" + std::to_string(set->SetID)
                 + "，列车ID=" + std::to_string(trainID)
                 + "，新方向=" + std::to_string(direction)
                 + "，累计折返=" + std::to_string(set->TurnbackCount), currentTime);
        return true;
    }

    bool ReleaseByTrain(int trainID, int currentTime)
    {
        TrainSet* set = FindByTrain(trainID);
        if (set == nullptr)
        {
            DebugLog("列车资源", "释放车底跳过：未找到列车ID="
                     + std::to_string(trainID), currentTime);
            return false;
        }
        const int setID = set->SetID;
        set->State = TSS_IDLE;
        set->CurrentTrainID = -1;
        set->CurrentServiceID = -1;
        set->AvailableTime = currentTime;
        DebugLog("列车资源", "释放车底：车底ID=" + std::to_string(setID)
                 + "，列车ID=" + std::to_string(trainID)
                 + "，可用时刻=" + std::to_string(currentTime), currentTime);
        return true;
    }

    bool SetMaintenance(int setID, int availableTime, const std::string& reason)
    {
        TrainSet* set = Find(setID);
        if (set == nullptr)
        {
            DebugLog("列车异常", "设置车底检修失败：未找到车底ID="
                     + std::to_string(setID));
            return false;
        }
        set->State = TSS_MAINTENANCE;
        set->AvailableTime = availableTime;
        set->Note = reason;
        DebugLog("列车资源", "设置车底检修：车底ID=" + std::to_string(setID)
                 + "，恢复时刻=" + std::to_string(availableTime)
                 + "，原因=" + reason);
        return true;
    }

    void AddMileage(int trainID, int meters)
    {
        TrainSet* set = FindByTrain(trainID);
        if (set != nullptr && meters > 0)
        {
            set->MileageMeters += meters;
            DebugLog("列车资源", "累计车底里程：车底ID=" + std::to_string(set->SetID)
                     + "，列车ID=" + std::to_string(trainID)
                     + "，本次=" + std::to_string(meters)
                     + "m，累计=" + std::to_string(set->MileageMeters) + "m");
        }
    }

    int CountByState(TrainSetState state) const
    {
        int count = 0;
        for (std::map<int, TrainSet>::const_iterator it = Sets.begin(); it != Sets.end(); ++it)
            if (it->second.State == state) count++;
        return count;
    }

    int GetSetCount() const { return static_cast<int>(Sets.size()); }

    int GetTrainSetID(int trainID) const
    {
        const TrainSet* set = FindByTrain(trainID);
        return (set == nullptr) ? -1 : set->SetID;
    }

    int GetTrainType(int trainID) const
    {
        const TrainSet* set = FindByTrain(trainID);
        return (set == nullptr) ? 0 : set->TrainType;
    }

    int GetTrainCapacity(int trainID) const
    {
        const TrainSet* set = FindByTrain(trainID);
        return (set == nullptr) ? TRAIN_CAPACITY_DEFAULT : set->Capacity;
    }
};

#endif // TRAINSET_H
