#ifndef STOPINFO_H
#define STOPINFO_H

// ============================================================================
// 【WuDR 新增】StopInfo.h —— 列车停站记录
// ----------------------------------------------------------------------------
// StopInfo 以“列车-站次”为单位记录：
//   - 计划到站/离站、实际到站/离站；
//   - 计划/实际停站时分；
//   - 站台股道、上车/下车人数；
//   - 停站状态、到站晚点、离站晚点。
//
// 它是后续冲突检测、运行图评估和交接报表的基础数据。
// 注意：StopInfo 只记录事实，不负责调度决策。
// ============================================================================

#include <map>
#include <string>
#include <vector>

#include "../../Common/Common.h"

enum StopStatus {
    STOP_PLANNED = 0,       // 已计划
    STOP_ARRIVED = 1,       // 已到站
    STOP_BOARDING = 2,      // 上下车中
    STOP_DEPARTED = 3,      // 已离站
    STOP_SKIPPED = 4,       // 越站
    STOP_CANCELLED = 5      // 取消
};

struct StopInfo {
    int TrainID;                // 列车ID
    int TrainSetID;             // 车底ID（-1=未登记）
    int TrainType;              // 列车类型（0=普通车）
    int StationID;              // 车站ID
    int Direction;              // 运行方向
    int StopIndex;              // 本次乘务中的站序（0 起）
    int PlatformIndex;          // 站台下标（-1=未分配）

    int PlannedArrivalTime;     // 计划到站（-1=无计划）
    int PlannedDepartureTime;   // 计划离站（-1=无计划）
    int ActualArrivalTime;      // 实际到站（-1=未到）
    int ActualDepartureTime;    // 实际离站（-1=未离）

    int PlannedDwell;           // 计划停站时分
    int ActualDwell;            // 实际停站时分
    int IncidentDwellExtension; // 已在当前停站中计入的事故延长秒数
    int BoardCount;             // 本站上车人数
    int AlightCount;            // 本站下车人数
    std::vector<int> BoardedPassengerIDs;  // 本站上车乘客（用于事故影响去重）
    std::vector<int> AlightedPassengerIDs; // 本站下车乘客（用于事故影响去重）

    StopStatus Status;          // 停站状态
    bool bStop;                 // true=停站，false=越站
    std::string Note;           // 备注/异常原因

    StopInfo()
        : TrainID(-1), TrainSetID(-1), TrainType(0), StationID(-1), Direction(1)
        , StopIndex(-1), PlatformIndex(-1)
        , PlannedArrivalTime(-1), PlannedDepartureTime(-1)
        , ActualArrivalTime(-1), ActualDepartureTime(-1)
        , PlannedDwell(0), ActualDwell(0), IncidentDwellExtension(0)
        , BoardCount(0), AlightCount(0)
        , Status(STOP_PLANNED), bStop(true)
    {
    }

    int GetArrivalDelay() const
    {
        if (PlannedArrivalTime < 0 || ActualArrivalTime < 0) return 0;
        return ActualArrivalTime - PlannedArrivalTime;
    }

    int GetDepartureDelay() const
    {
        if (PlannedDepartureTime < 0 || ActualDepartureTime < 0) return 0;
        return ActualDepartureTime - PlannedDepartureTime;
    }

    bool IsFinished() const
    {
        return Status == STOP_DEPARTED || Status == STOP_SKIPPED || Status == STOP_CANCELLED;
    }

    std::string GetStatusName() const
    {
        switch (Status)
        {
        case STOP_PLANNED: return "已计划";
        case STOP_ARRIVED: return "已到站";
        case STOP_BOARDING: return "上下车中";
        case STOP_DEPARTED: return "已离站";
        case STOP_SKIPPED: return "越站";
        case STOP_CANCELLED: return "取消";
        default: return "未知";
        }
    }
};

class StopInfoManager {
public:
    std::map<int, std::vector<StopInfo> > StopsByTrain;

    void Clear() { StopsByTrain.clear(); }

    // 取得当前站次；若列车已经离站，则新建下一站次
    StopInfo& CreateOrGet(int trainID, int stationID, int direction,
                          int plannedArrival, int plannedDeparture,
                          int trainType = 0, int trainSetID = -1)
    {
        std::vector<StopInfo>& stops = StopsByTrain[trainID];
        if (!stops.empty())
        {
            StopInfo& last = stops.back();
            if (last.StationID == stationID && last.Direction == direction && !last.IsFinished())
                return last;
        }

        StopInfo stop;
        stop.TrainID = trainID;
        stop.TrainSetID = trainSetID;
        stop.TrainType = trainType;
        stop.StationID = stationID;
        stop.Direction = direction;
        stop.StopIndex = static_cast<int>(stops.size());
        stop.PlannedArrivalTime = plannedArrival;
        stop.PlannedDepartureTime = plannedDeparture;
        if (plannedArrival >= 0 && plannedDeparture >= 0)
            stop.PlannedDwell = plannedDeparture - plannedArrival;
        stops.push_back(stop);
        DebugLog("列车停站", "新建停站记录：列车ID=" + std::to_string(trainID)
                 + "，站ID=" + std::to_string(stationID)
                 + "，方向=" + std::to_string(direction)
                 + "，站序=" + std::to_string(stop.StopIndex)
                 + "，计划到发=" + std::to_string(plannedArrival)
                 + "/" + std::to_string(plannedDeparture));
        return stops.back();
    }

    StopInfo* FindLatest(int trainID, int stationID, int direction)
    {
        std::map<int, std::vector<StopInfo> >::iterator it = StopsByTrain.find(trainID);
        if (it == StopsByTrain.end()) return nullptr;
        for (int i = static_cast<int>(it->second.size()) - 1; i >= 0; --i)
        {
            StopInfo& stop = it->second[i];
            if (stop.StationID == stationID && stop.Direction == direction) return &stop;
        }
        return nullptr;
    }

    StopInfo* FindLatestAtStation(int trainID, int stationID)
    {
        std::map<int, std::vector<StopInfo> >::iterator it = StopsByTrain.find(trainID);
        if (it == StopsByTrain.end()) return nullptr;
        for (int i = static_cast<int>(it->second.size()) - 1; i >= 0; --i)
            if (it->second[i].StationID == stationID) return &it->second[i];
        return nullptr;
    }

    StopInfo* FindCurrent(int trainID)
    {
        std::map<int, std::vector<StopInfo> >::iterator it = StopsByTrain.find(trainID);
        if (it == StopsByTrain.end()) return nullptr;
        for (int i = static_cast<int>(it->second.size()) - 1; i >= 0; --i)
            if (!it->second[i].IsFinished()) return &it->second[i];
        return nullptr;
    }

    void MarkArrived(int trainID, int stationID, int direction, int currentTime,
                     int platformIndex, int actualDwell)
    {
        StopInfo* stop = FindLatest(trainID, stationID, direction);
        if (stop == nullptr)
        {
            DebugLog("列车停站", "到站记录更新失败：未找到列车ID="
                     + std::to_string(trainID) + "，站ID="
                     + std::to_string(stationID), currentTime);
            return;
        }
        stop->ActualArrivalTime = currentTime;
        stop->PlatformIndex = platformIndex;
        stop->ActualDwell = actualDwell;
        stop->Status = STOP_BOARDING;
        DebugLog("列车停站", "记录到站：列车ID=" + std::to_string(trainID)
                 + "，站ID=" + std::to_string(stationID)
                 + "，股道=" + std::to_string(platformIndex)
                 + "，计划停站=" + std::to_string(actualDwell) + "s", currentTime);
    }

    void MarkDeparted(int trainID, int stationID, int direction, int currentTime)
    {
        StopInfo* stop = FindLatest(trainID, stationID, direction);
        if (stop == nullptr)
        {
            DebugLog("列车停站", "离站记录更新失败：未找到列车ID="
                     + std::to_string(trainID) + "，站ID="
                     + std::to_string(stationID), currentTime);
            return;
        }
        stop->ActualDepartureTime = currentTime;
        if (stop->ActualArrivalTime >= 0) stop->ActualDwell = currentTime - stop->ActualArrivalTime;
        stop->Status = STOP_DEPARTED;
        DebugLog("列车停站", "记录离站：列车ID=" + std::to_string(trainID)
                 + "，站ID=" + std::to_string(stationID)
                 + "，实际停站=" + std::to_string(stop->ActualDwell)
                 + "s，离站晚点=" + std::to_string(stop->GetDepartureDelay())
                 + "s", currentTime);
    }

    void MarkSkipped(int trainID, int stationID, int direction, int currentTime,
                     const std::string& reason)
    {
        StopInfo* stop = FindLatest(trainID, stationID, direction);
        if (stop == nullptr)
        {
            DebugLog("列车停站", "越站记录更新失败：未找到列车ID="
                     + std::to_string(trainID) + "，站ID="
                     + std::to_string(stationID), currentTime);
            return;
        }
        stop->bStop = false;
        stop->ActualArrivalTime = currentTime;
        stop->ActualDepartureTime = currentTime;
        stop->Note = reason;
        stop->Status = STOP_SKIPPED;
        DebugLog("跳站影响", "记录越站：列车ID=" + std::to_string(trainID)
                 + "，站ID=" + std::to_string(stationID)
                 + "，原因=" + reason, currentTime);
    }

    void AddBoard(int trainID, int stationID, int count, int passengerID = -1)
    {
        StopInfo* stop = FindLatestAtStation(trainID, stationID);
        if (stop == nullptr)
        {
            DebugLog("列车停站", "上车人数记录失败：未找到列车ID="
                     + std::to_string(trainID) + "，站ID="
                     + std::to_string(stationID));
            return;
        }
        stop->BoardCount += count;
        if (passengerID >= 0)
            stop->BoardedPassengerIDs.push_back(passengerID);
        DebugLog("列车停站", "记录上车：列车ID=" + std::to_string(trainID)
                 + "，站ID=" + std::to_string(stationID)
                 + "，乘客ID=" + std::to_string(passengerID)
                 + "，累计上车=" + std::to_string(stop->BoardCount));
    }

    void AddAlight(int trainID, int stationID, int count, int passengerID = -1)
    {
        StopInfo* stop = FindLatestAtStation(trainID, stationID);
        if (stop == nullptr)
        {
            DebugLog("列车停站", "下车人数记录失败：未找到列车ID="
                     + std::to_string(trainID) + "，站ID="
                     + std::to_string(stationID));
            return;
        }
        stop->AlightCount += count;
        if (passengerID >= 0)
            stop->AlightedPassengerIDs.push_back(passengerID);
        DebugLog("列车停站", "记录下车：列车ID=" + std::to_string(trainID)
                 + "，站ID=" + std::to_string(stationID)
                 + "，乘客ID=" + std::to_string(passengerID)
                 + "，累计下车=" + std::to_string(stop->AlightCount));
    }

    int GetStopCount() const
    {
        int count = 0;
        for (std::map<int, std::vector<StopInfo> >::const_iterator it = StopsByTrain.begin();
             it != StopsByTrain.end(); ++it)
            count += static_cast<int>(it->second.size());
        return count;
    }

    int CountDelayedStops(int threshold) const
    {
        int count = 0;
        for (std::map<int, std::vector<StopInfo> >::const_iterator it = StopsByTrain.begin();
             it != StopsByTrain.end(); ++it)
        {
            for (size_t i = 0; i < it->second.size(); ++i)
            {
                const StopInfo& stop = it->second[i];
                if (stop.GetDepartureDelay() > threshold || stop.GetArrivalDelay() > threshold)
                    count++;
            }
        }
        return count;
    }

    double GetAverageDepartureDelay() const
    {
        long long sum = 0;
        int count = 0;
        for (std::map<int, std::vector<StopInfo> >::const_iterator it = StopsByTrain.begin();
             it != StopsByTrain.end(); ++it)
        {
            for (size_t i = 0; i < it->second.size(); ++i)
            {
                if (it->second[i].Status != STOP_DEPARTED) continue;
                sum += it->second[i].GetDepartureDelay();
                count++;
            }
        }
        return (count > 0) ? static_cast<double>(sum) / count : 0.0;
    }
};

#endif // STOPINFO_H
