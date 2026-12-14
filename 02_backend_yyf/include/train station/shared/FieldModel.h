#ifndef FIELDMODEL_H
#define FIELDMODEL_H

#include <vector>
#include <map>
#include <algorithm>

#include "Field.h"
#include "../../Common/Common.h"

// ==================== 区间实体（区间模块的默认实现）====================
// 说明：Field.h 中定义的是 WuDR 分工所需的**接口契约**（IField）；
//       本文件给出区间模块可直接使用的默认实现 FieldModel（静态参数 + 实时状态 + 断面客流）。
//       区间对象由区间模块/主控创建，登记到 Line：BindFieldObjects(line, fields)。
class FieldModel : public IField {
public:
    // 基础标识与拓扑主键
    int FieldID;
    int MainLineID;
    int PrevStationID;
    int NextStationID;
    int RunDirection;       // 1=上行, -1=下行
    int SectionType;        // 0=正线, 1=隧道, 2=高架
    int OppositeFieldID;    // 平行对向区间ID

    // 静态参数
    int TrackLength;        // 轨道总长度（米）
    int DesignSpeedLimit;   // 设计最高限速（km/h）
    int EmptyRunTime;       // 空载标准运行时分（秒）
    int FullRunTime;        // 满载标准运行时分（秒）
    int MinTrackingHeadway; // 最小追踪安全间隔（秒）
    std::vector<int> Grades; // 坡度数组（千分数）

    // 实时状态
    bool bBlocked;                          // 区间封锁
    std::vector<int> OccupyingTrainIDs;     // 占用列车
    std::map<int, int> TrainPositionMap;    // 列车 → 区间内位置（米）
    std::vector<int> WaitingTrainIDs;       // 待避等待列车
    int LastEntryTime;                      // 上一列车驶入时刻（-1=从未占用）
    int LastExitTime;                       // 上一列车驶出时刻（-1=从未占用）

    // 断面客流
    int CurrentSectionFlow;                 // 当前实时单向断面客流量
    std::vector<int> SectionFlowSeries;     // 分时段断面客流时序数组

    FieldModel()
        : FieldID(-1), MainLineID(1), PrevStationID(-1), NextStationID(-1)
        , RunDirection(1), SectionType(0), OppositeFieldID(-1)
        , TrackLength(1200), DesignSpeedLimit(80), EmptyRunTime(100), FullRunTime(105)
        , MinTrackingHeadway(120)
        , bBlocked(false), LastEntryTime(-1), LastExitTime(-1), CurrentSectionFlow(0)
    {
    }

    FieldModel(int fieldID, int mainLineID, int prevStationID, int nextStationID,
               int runDirection, int trackLength, int emptyRunTime)
        : FieldID(fieldID), MainLineID(mainLineID), PrevStationID(prevStationID), NextStationID(nextStationID)
        , RunDirection(runDirection), SectionType(0), OppositeFieldID(-1)
        , TrackLength(trackLength), DesignSpeedLimit(80), EmptyRunTime(emptyRunTime)
        , FullRunTime(emptyRunTime + 5), MinTrackingHeadway(120)
        , bBlocked(false), LastEntryTime(-1), LastExitTime(-1), CurrentSectionFlow(0)
    {
    }

    // ---------------- IField 接口实现 ----------------
    int GetFieldID() const { return FieldID; }
    int GetMainLineID() const { return MainLineID; }
    int GetPrevStationID() const { return PrevStationID; }
    int GetNextStationID() const { return NextStationID; }
    int GetRunDirection() const { return RunDirection; }
    int GetSectionType() const { return SectionType; }
    int GetOppositeFieldID() const { return OppositeFieldID; }
    int GetTrackLength() const { return TrackLength; }
    int GetDesignSpeedLimit() const { return DesignSpeedLimit; }
    int GetEmptyRunTime() const { return EmptyRunTime; }
    int GetFullRunTime() const { return FullRunTime; }
    int GetMinTrackingHeadway() const { return MinTrackingHeadway; }
    bool IsDownhillGrade() const
    {
        for (size_t i = 0; i < Grades.size(); ++i)
            if (Grades[i] < 0) return true;
        return false;
    }
    int GetGradeCount() const { return static_cast<int>(Grades.size()); }
    int GetGradeByIndex(int index) const
    {
        if (index < 0 || index >= static_cast<int>(Grades.size())) return 0;
        return Grades[index];
    }

    bool IsBlocked() const { return bBlocked; }
    int GetOccupyingTrainCount() const { return static_cast<int>(OccupyingTrainIDs.size()); }
    std::vector<int> GetOccupyingTrainIDs() const { return OccupyingTrainIDs; }
    bool IsOccupiedBy(int trainID) const
    {
        return std::find(OccupyingTrainIDs.begin(), OccupyingTrainIDs.end(), trainID) != OccupyingTrainIDs.end();
    }
    int GetTrainPositionOf(int trainID) const
    {
        std::map<int, int>::const_iterator it = TrainPositionMap.find(trainID);
        return (it == TrainPositionMap.end()) ? -1 : it->second;
    }
    std::vector<int> GetWaitingTrainIDs() const { return WaitingTrainIDs; }
    int GetCurrentSectionFlow() const { return CurrentSectionFlow; }
    int GetSectionFlowAt(int timeIndex) const
    {
        if (timeIndex < 0 || timeIndex >= static_cast<int>(SectionFlowSeries.size())) return 0;
        return SectionFlowSeries[timeIndex];
    }

    void Occupy(int trainID)
    {
        if (!IsOccupiedBy(trainID))
        {
            OccupyingTrainIDs.push_back(trainID);
            DebugLog("列车资源", "区间登记占用：区间ID=" + std::to_string(FieldID)
                     + "，列车ID=" + std::to_string(trainID)
                     + "，占用数=" + std::to_string(GetOccupyingTrainCount()));
        }
    }
    void Release(int trainID)
    {
        const size_t before = OccupyingTrainIDs.size();
        OccupyingTrainIDs.erase(std::remove(OccupyingTrainIDs.begin(), OccupyingTrainIDs.end(), trainID),
                                OccupyingTrainIDs.end());
        TrainPositionMap.erase(trainID);
        DebugLog("列车资源", "区间解除占用：区间ID=" + std::to_string(FieldID)
                 + "，列车ID=" + std::to_string(trainID)
                 + "，结果=" + (before == OccupyingTrainIDs.size() ? "未占用" : "已释放")
                 + "，剩余占用=" + std::to_string(GetOccupyingTrainCount()));
    }
    void UpdateTrainPosition(int trainID, int position)
    {
        TrainPositionMap[trainID] = position;
    }
    void SetBlocked(bool blocked)
    {
        bBlocked = blocked;
        DebugLog("列车资源", "区间封锁状态更新：区间ID=" + std::to_string(FieldID)
                 + "，封锁=" + (blocked ? "是" : "否")
                 + "，占用数=" + std::to_string(GetOccupyingTrainCount()));
    }
    void AddWaitingTrain(int trainID)
    {
        if (std::find(WaitingTrainIDs.begin(), WaitingTrainIDs.end(), trainID) == WaitingTrainIDs.end())
        {
            WaitingTrainIDs.push_back(trainID);
            DebugLog("列车资源", "区间登记待避列车：区间ID=" + std::to_string(FieldID)
                     + "，列车ID=" + std::to_string(trainID)
                     + "，待避数=" + std::to_string(WaitingTrainIDs.size()));
        }
    }
    void RemoveWaitingTrain(int trainID)
    {
        const size_t before = WaitingTrainIDs.size();
        WaitingTrainIDs.erase(std::remove(WaitingTrainIDs.begin(), WaitingTrainIDs.end(), trainID),
                              WaitingTrainIDs.end());
        DebugLog("列车资源", "区间解除待避登记：区间ID=" + std::to_string(FieldID)
                 + "，列车ID=" + std::to_string(trainID)
                 + "，结果=" + (before == WaitingTrainIDs.size() ? "未登记" : "已移除")
                 + "，待避数=" + std::to_string(WaitingTrainIDs.size()));
    }
    void SetCurrentSectionFlow(int flow)
    {
        CurrentSectionFlow = flow;
        SectionFlowSeries.push_back(flow);
    }

    // 辅助：记录一次分时段断面客流（去重连续同值；供统计模块按阶段调用）
    // 见《WuDR分工功能与函数清单》表 7.1（FieldModel::RecordSectionFlow）
    void RecordSectionFlow(int flow)
    {
        CurrentSectionFlow = flow;
        if (SectionFlowSeries.empty() || SectionFlowSeries.back() != flow) SectionFlowSeries.push_back(flow);
    }

    // 运行能力：封锁、占用、最小追踪间隔三者同时满足才允许驶入
    bool CanEnterAt(int time) const
    {
        if (bBlocked || !OccupyingTrainIDs.empty()) return false;
        if (LastEntryTime >= 0 && time - LastEntryTime < MinTrackingHeadway) return false;
        return true;
    }

    void BeginOccupation(int trainID, int time)
    {
        Occupy(trainID);
        if (LastEntryTime < 0 || time > LastEntryTime) LastEntryTime = time;
        DebugLog("列车资源", "列车进入区间：区间ID=" + std::to_string(FieldID)
                 + "，列车ID=" + std::to_string(trainID)
                 + "，进入时刻=" + std::to_string(time)
                 + "，占用数=" + std::to_string(GetOccupyingTrainCount()), time);
    }

    void EndOccupation(int trainID, int time)
    {
        Release(trainID);
        LastExitTime = time;
        DebugLog("列车资源", "列车离开区间：区间ID=" + std::to_string(FieldID)
                 + "，列车ID=" + std::to_string(trainID)
                 + "，离开时刻=" + std::to_string(time)
                 + "，剩余占用=" + std::to_string(GetOccupyingTrainCount()), time);
    }

};

#endif // FIELDMODEL_H
