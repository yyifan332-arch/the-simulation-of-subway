#ifndef LINE_H
#define LINE_H

#include <string>
#include <vector>
#include <map>
#include <sstream>
#include <algorithm>

#include "../../Common/Common.h"   // 复用全局常量（INF 等）与实体类型定义
#include "CommonExt.h" // 复用公共内核工具 IntToStr
#include "Field.h"

// ==================== 方向与线路级常量（单线双向模型）====================
// 与 TrainModel(2).h 既有口径保持一致：上行 1→20，下行 20→1
const int DIRECTION_UP = 1;                        // 上行
const int DIRECTION_DOWN = -1;                     // 下行
const int LINE_DEFAULT_STATION_COUNT = 20;         // 默认车站数（单线 20 站）

// ==================== 区间ID分配约定 ====================
// Line/Station 只保存区间 **ID 引用**（不内嵌区间对象），区间实体由区间模块持有。
//   - 上行区间（站 k → 站 k+1）：1000 + k
//   - 下行区间（站 k+1 → 站 k）：2000 + k
inline int MakeUpFieldID(int fromStationID) { return 1000 + fromStationID; }
inline int MakeDownFieldID(int fromStationID) { return 2000 + fromStationID; }

// 四向区间槽位（Station 的定长 4 数组）
//   [0] 上行进站区间  [1] 上行出站区间  [2] 下行进站区间  [3] 下行出站区间
const int FIELD_UP_IN = 0;
const int FIELD_UP_OUT = 1;
const int FIELD_DOWN_IN = 2;
const int FIELD_DOWN_OUT = 3;

// 四向区间的存在性判定（越界/端头站方向返回 -1）
inline int GetUpInFieldID(int stationID, int stationCount)
{
    (void)stationCount;
    return (stationID >= 2) ? MakeUpFieldID(stationID - 1) : -1;
}
inline int GetUpOutFieldID(int stationID, int stationCount)
{
    return (stationID <= stationCount - 1) ? MakeUpFieldID(stationID) : -1;
}
inline int GetDownInFieldID(int stationID, int stationCount)
{
    return (stationID <= stationCount - 1) ? MakeDownFieldID(stationID + 1) : -1;
}
inline int GetDownOutFieldID(int stationID, int stationCount)
{
    (void)stationCount;
    return (stationID >= 2) ? MakeDownFieldID(stationID) : -1;
}

// 由 方向 + 是否出站 映射到四向区间槽位
//   direction = +1：进站→上行进站槽位，出站→上行出站槽位
//   direction = -1：进站→下行进站槽位，出站→下行出站槽位
inline int GetFieldSlot(int direction, bool bLeaving)
{
    if (direction > 0) return bLeaving ? FIELD_UP_OUT : FIELD_UP_IN;
    return bLeaving ? FIELD_DOWN_OUT : FIELD_DOWN_IN;
}

// ==================== 线路状态 ====================
enum LineStatus {
    LINE_NORMAL = 0,        // 正常
    LINE_SPEED_LIMITED = 1, // 限速
    LINE_FAULT = 2          // 故障
};

// ==================== 临时限速命令 ====================
// 由外部（调度/异常模块/前端参数下发）写入，Line 只做登记与查询，不改动列车行为
struct SpeedLimitCommand {
    int CommandID;          // 限速命令唯一ID
    int FieldID;            // 受限区间ID（-1 = 不限区间，按站点范围生效）
    int StartStationID;     // 起始车站ID（-1 = 不限）
    int EndStationID;       // 结束车站ID（-1 = 不限）
    int LimitSpeed;         // 限速值（km/h）
    int StartTime;          // 生效时刻（秒）
    int EndTime;            // 结束时刻（秒；INF = 永久）
    std::string Reason;     // 限速原因
    std::string Source;     // 命令来源（调度/测试/前端）

    SpeedLimitCommand()
        : CommandID(0), FieldID(-1), StartStationID(-1), EndStationID(-1)
        , LimitSpeed(0), StartTime(0), EndTime(INF), Reason(), Source()
    {
    }

    // 指定时刻是否处于生效期
    bool IsActiveAt(int time) const
    {
        return (time >= StartTime && time < EndTime);
    }
};

// ==================== 线路扰动事件记录 ====================
// 依据《研究概况》：不确定的行车扰动（到发轻微扰动）、异常行车条件（通过能力下降/中断）等
enum DisturbanceType {
    DIST_DEPARTURE_DELAY = 0,   // 到发轻微扰动
    DIST_CAPACITY_REDUCE = 1,   // 区间通过能力下降
    DIST_INTERRUPTION = 2,      // 行车中断
    DIST_SPEED_LIMIT = 3,       // 临时限速
    DIST_OTHER = 4              // 其它
};

struct LineDisturbance {
    int DisturbanceID;      // 扰动记录ID
    int Type;               // 扰动类型（DisturbanceType）
    int TrainID;            // 涉及列车ID（-1 = 不涉及）
    int StationID;          // 涉及车站ID（-1 = 不涉及）
    int FieldID;            // 涉及区间ID（-1 = 不涉及）
    int StartTime;          // 起止时刻（秒）
    int Duration;           // 持续时长（秒；INF = 未知/长期）
    int Magnitude;          // 扰动强度（秒数或百分比，按类型解释）
    std::string Reason;     // 原因说明
    bool bResolved;         // 是否已恢复

    LineDisturbance()
        : DisturbanceID(0), Type(DIST_OTHER), TrainID(-1), StationID(-1), FieldID(-1)
        , StartTime(0), Duration(0), Magnitude(0), Reason(), bResolved(false)
    {
    }

    int GetEndTime() const { return (Duration >= INF) ? INF : (StartTime + Duration); }
    bool IsActiveAt(int time) const { return !bResolved && time >= StartTime && time < GetEndTime(); }
};

// ==================== 线路类 ====================
// 职责：线路静态属性与拓扑主键、运行参数、调度/仿真状态、线路统计指标。
// 边界：不持有 Station/Field 对象（Station 由 Simulation 以 std::map<int,Station> 持有，
//       Field 由区间模块持有）；本类只保存 ID 与只读指针引用，并提供查询/校验/序列化。
class Line {
public:
    // ---------------- 基本信息 ----------------
    int LineID;                     // 线路编号
    std::string LineName;           // 线路名称
    std::string Remark;             // 备注说明

    // ---------------- 拓扑结构 ----------------
    std::vector<int> StationIDOrder;                        // 车站ID顺序表（按运行方向 1→N 排列）
    std::vector<int> FieldIDs;                              // 区间ID列表（仅 ID 引用）
    std::map<int, IField*> FieldRefs;                       // 区间ID → 区间对象只读指针（不接管所有权）
    std::string UpDirectionName;                            // 上行方向名称
    std::string DownDirectionName;                          // 下行方向名称
    std::map<int, std::vector<int> > TopologyNodeEdges;     // 节点-边拓扑：车站ID → 四向区间ID数组

    // ---------------- 运行参数 ----------------
    int MaxOperatingSpeed;          // 线路最高运营速度（km/h）
    int DesignSpeed;                // 设计速度（km/h）
    int PeakHeadway;                // 高峰发车间隔（秒）
    int OffPeakHeadway;             // 平峰发车间隔（秒）
    int OffPeakStartTime;           // 平峰开始时刻（秒；0=不切换）
    int MinTrackingHeadway;         // 最小追踪间隔（秒）
    int DefaultTurnbackTime;        // 默认折返时间（秒）
    int DefaultStopTime;            // 默认停站时间（秒）
    int UpFirstTrainTime;           // 上行首班时间（秒，相对仿真起点）
    int UpLastTrainTime;            // 上行末班时间（秒）
    int DownFirstTrainTime;         // 下行首班时间（秒）
    int DownLastTrainTime;          // 下行末班时间（秒）

    // ---------------- 调度 / 仿真状态 ----------------
    std::vector<int> CurrentOnlineTrainIDs;         // 当前在线列车列表
    LineStatus Status;                              // 线路状态（正常/限速/故障）
    int CurrentSimTime;                             // 当前仿真时间（秒）
    std::vector<SpeedLimitCommand> SpeedLimitList;  // 临时限速命令列表
    std::vector<LineDisturbance> DisturbanceList;   // 线路扰动事件列表
    bool TurnbackEnabled;                           // 折返功能总开关（默认 false：保持"终点站离站销毁"基线行为）
    int NextSpeedLimitCommandID;                    // 限速命令ID分配
    int NextDisturbanceID;                          // 扰动记录ID分配

    // ---------------- 统计指标 ----------------
    long long TotalPassengerVolume;     // 累计客运量（人）
    long long TotalDepartureDelaySeconds; // 累计离站晚点（秒）
    long long TotalArrivalDelaySeconds;   // 累计到站晚点（秒）
    int DepartureDelaySampleCount;        // 离站晚点样本数
    int ArrivalDelaySampleCount;          // 到站晚点样本数
    int OnTimeSampleCount;              // 正点样本数（|晚点| <= 正点阈值）
    int OnTimeDepartureSampleCount;     // 正点离站样本数
    int OnTimeArrivalSampleCount;       // 正点到站样本数
    int MaxDepartureDelay;              // 最大离站晚点（秒）
    int MaxArrivalDelay;                // 最大到站晚点（秒）
    int EarlyDepartureCount;            // 提前离站次数
    int DelayTolerance;                 // 正点判定阈值（秒，默认 60）

    // ---------------- 构造与初始化 ----------------
    Line()
        : LineID(0), LineName(), Remark()
        , UpDirectionName("上行"), DownDirectionName("下行")
        , MaxOperatingSpeed(80), DesignSpeed(100)
        , PeakHeadway(200), OffPeakHeadway(300), OffPeakStartTime(7200), MinTrackingHeadway(120)
        , DefaultTurnbackTime(180), DefaultStopTime(30)
        , UpFirstTrainTime(0), UpLastTrainTime(0), DownFirstTrainTime(0), DownLastTrainTime(0)
        , Status(LINE_NORMAL), CurrentSimTime(0)
        , TurnbackEnabled(false)
        , NextSpeedLimitCommandID(1), NextDisturbanceID(1)
        , TotalPassengerVolume(0)
        , TotalDepartureDelaySeconds(0), TotalArrivalDelaySeconds(0)
        , DepartureDelaySampleCount(0), ArrivalDelaySampleCount(0)
        , OnTimeSampleCount(0), OnTimeDepartureSampleCount(0)
        , OnTimeArrivalSampleCount(0), MaxDepartureDelay(0), MaxArrivalDelay(0)
        , EarlyDepartureCount(0), DelayTolerance(60)
    {
    }

    // 设置基本信息
    void SetBasicInfo(int lineID, const std::string& name, const std::string& remark = "")
    {
        LineID = lineID;
        LineName = name;
        Remark = remark;
    }

    // 默认初始化：按站数生成 1..stationCount 的车站顺序表并构建拓扑
    void InitializeDefault(int lineID, const std::string& name, int stationCount)
    {
        SetBasicInfo(lineID, name, "");
        std::vector<int> order;
        for (int s = 1; s <= stationCount; ++s) order.push_back(s);
        BuildTopology(order);
    }

    // 运行参数批量设置
    void SetOperationParams(int maxOperatingSpeed, int designSpeed,
                            int peakHeadway, int offPeakHeadway, int minTrackingHeadway,
                            int defaultTurnbackTime, int defaultStopTime)
    {
        MaxOperatingSpeed = maxOperatingSpeed;
        DesignSpeed = designSpeed;
        PeakHeadway = peakHeadway;
        OffPeakHeadway = offPeakHeadway;
        MinTrackingHeadway = minTrackingHeadway;
        DefaultTurnbackTime = defaultTurnbackTime;
        DefaultStopTime = defaultStopTime;
    }

    // 首末班时间设置（上下行）
    void SetServiceTimeRange(int upFirst, int upLast, int downFirst, int downLast)
    {
        UpFirstTrainTime = upFirst;
        UpLastTrainTime = upLast;
        DownFirstTrainTime = downFirst;
        DownLastTrainTime = downLast;
    }

    // 指定时刻的发车间隔：高峰/平峰按 OffPeakStartTime 切换，且不小于最小追踪间隔
    int GetHeadwayAt(int time) const
    {
        int headway = (OffPeakStartTime > 0 && time >= OffPeakStartTime)
                    ? OffPeakHeadway : PeakHeadway;
        if (headway <= 0) headway = PeakHeadway;
        if (headway < MinTrackingHeadway) headway = MinTrackingHeadway;
        return headway;
    }

    int GetFirstTrainTime(int direction) const
    {
        return (direction > 0) ? UpFirstTrainTime : DownFirstTrainTime;
    }
    int GetLastTrainTime(int direction) const
    {
        return (direction > 0) ? UpLastTrainTime : DownLastTrainTime;
    }

    // ---------------- 拓扑构建与校验 ----------------
    // 由车站顺序表构建：车站顺序表 + 节点-边拓扑 + 区间ID列表
    bool BuildTopology(const std::vector<int>& stationOrder)
    {
        StationIDOrder = stationOrder;
        TopologyNodeEdges.clear();
        FieldIDs.clear();
        FieldRefs.clear();       // 只保留当前拓扑对象；旧运行对象由 Simulation 释放

        int stationCount = static_cast<int>(StationIDOrder.size());
        if (stationCount < 2)
        {
            DebugLog("列车初始化", "线路拓扑构建失败：线路=" + LineName
                     + "，车站数=" + IntToString(stationCount) + " < 2");
            return false;
        }

        for (int i = 0; i < stationCount; ++i)
        {
            int stationID = StationIDOrder[i];
            std::vector<int> edges;
            edges.push_back(GetUpInFieldID(stationID, stationCount));
            edges.push_back(GetUpOutFieldID(stationID, stationCount));
            edges.push_back(GetDownInFieldID(stationID, stationCount));
            edges.push_back(GetDownOutFieldID(stationID, stationCount));
            TopologyNodeEdges[stationID] = edges;

            // 区间列表：上行区间按起始站顺序入列，下行区间同理（每个区间只登记一次）
            if (edges[FIELD_UP_OUT] != -1) FieldIDs.push_back(edges[FIELD_UP_OUT]);
        }
        for (int i = 0; i < stationCount; ++i)
        {
            int stationID = StationIDOrder[i];
            int downOut = TopologyNodeEdges[stationID][FIELD_DOWN_OUT];
            if (downOut != -1) FieldIDs.push_back(downOut);
        }
        DebugLog("列车初始化", "线路拓扑构建完成：线路=" + LineName
                 + "，车站数=" + IntToString(stationCount)
                 + "，区间数=" + IntToString(static_cast<int>(FieldIDs.size())));
        return true;
    }

    // 拓扑与运行参数校验：返回 false 时 errorMsg 给出具体原因
    bool ValidateTopology(std::string& errorMsg) const
    {
        if (LineID <= 0) { errorMsg = "线路编号必须为正整数"; return false; }
        if (LineName.empty()) { errorMsg = "线路名称不能为空"; return false; }

        int stationCount = static_cast<int>(StationIDOrder.size());
        if (stationCount < 2) { errorMsg = "线路车站数必须 >= 2"; return false; }

        // 车站ID：唯一、连续（1..N）
        std::map<int, int> seen;
        for (int i = 0; i < stationCount; ++i)
        {
            int stationID = StationIDOrder[i];
            if (stationID < 1 || stationID > stationCount)
            {
                errorMsg = "车站ID必须落在 1..车站数 的连续区间内";
                return false;
            }
            if (seen.find(stationID) != seen.end())
            {
                errorMsg = "车站ID重复：站" + IntToString(stationID);
                return false;
            }
            seen[stationID] = i;
        }

        // 节点-边拓扑：每站 4 个槽位，且本方向出站区间必须是下一站的进站区间
        for (int i = 0; i < stationCount; ++i)
        {
            int stationID = StationIDOrder[i];
            std::map<int, std::vector<int> >::const_iterator it = TopologyNodeEdges.find(stationID);
            if (it == TopologyNodeEdges.end() || it->second.size() != 4)
            {
                errorMsg = "站" + IntToString(stationID) + " 缺少四向区间关联";
                return false;
            }
            if (i + 1 < stationCount)
            {
                int nextStationID = StationIDOrder[i + 1];
                if (it->second[FIELD_UP_OUT] != GetUpInFieldID(nextStationID, stationCount))
                {
                    errorMsg = "上行出站区间与下一站上行进站区间不一致（站" + IntToString(stationID) + "）";
                    return false;
                }
            }
            else if (it->second[FIELD_UP_OUT] != -1)
            {
                errorMsg = "末站不应有上行出站区间（站" + IntToString(stationID) + "）";
                return false;
            }
            if (i == 0 && it->second[FIELD_UP_IN] != -1)
            {
                errorMsg = "首站不应有上行进站区间（站" + IntToString(stationID) + "）";
                return false;
            }
        }

        // 运行参数合理性
        if (MaxOperatingSpeed <= 0 || DesignSpeed <= 0) { errorMsg = "线路速度必须为正数"; return false; }
        if (MaxOperatingSpeed > DesignSpeed) { errorMsg = "最高运营速度不应大于设计速度"; return false; }
        if (PeakHeadway <= 0 || OffPeakHeadway <= 0) { errorMsg = "发车间隔必须为正数"; return false; }
        if (MinTrackingHeadway <= 0) { errorMsg = "最小追踪间隔必须为正数"; return false; }
        if (MinTrackingHeadway > PeakHeadway || MinTrackingHeadway > OffPeakHeadway)
        {
            errorMsg = "最小追踪间隔不应大于发车间隔";
            return false;
        }
        if (DefaultStopTime < 0) { errorMsg = "默认停站时间不能为负"; return false; }
        if (DefaultTurnbackTime < 0) { errorMsg = "默认折返时间不能为负"; return false; }
        return true;
    }

    // ---------------- 车站查询 ----------------
    int GetStationCount() const { return static_cast<int>(StationIDOrder.size()); }
    const std::vector<int>& GetStationIDOrder() const { return StationIDOrder; }

    bool HasStation(int stationID) const
    {
        return (GetStationIndex(stationID) >= 0);
    }

    // 车站顺序表中的下标（0 起；不存在返回 -1）
    int GetStationIndex(int stationID) const
    {
        for (size_t i = 0; i < StationIDOrder.size(); ++i)
            if (StationIDOrder[i] == stationID) return static_cast<int>(i);
        return -1;
    }

    // 按下标取车站ID（越界返回 -1）
    int GetStationIDByIndex(int index) const
    {
        if (index < 0 || index >= static_cast<int>(StationIDOrder.size())) return -1;
        return StationIDOrder[index];
    }

    // 方向首站 / 末站（上行=站1..站N；下行=站N..站1）
    int GetFirstStationID(int direction) const
    {
        if (StationIDOrder.empty()) return -1;
        return (direction > 0) ? StationIDOrder.front() : StationIDOrder.back();
    }
    int GetLastStationID(int direction) const
    {
        if (StationIDOrder.empty()) return -1;
        return (direction > 0) ? StationIDOrder.back() : StationIDOrder.front();
    }

    // 下一站 / 上一站（沿 direction 越界返回 -1）
    // 与 TrainModel(2).h 的 GetNextStationID(direction, stationID) 语义一致，用于迁移兼容
    int GetNextStationID(int direction, int stationID) const
    {
        int index = GetStationIndex(stationID);
        if (index < 0) return -1;
        int next = index + ((direction > 0) ? 1 : -1);
        return GetStationIDByIndex(next);
    }
    int GetPrevStationID(int direction, int stationID) const
    {
        return GetNextStationID(-direction, stationID);
    }

    // 是否为该方向终点站
    bool IsTerminus(int direction, int stationID) const
    {
        return (stationID == GetLastStationID(direction));
    }

    // 站间距离（按站数计，含起终点差）
    int GetStationGap(int fromStationID, int toStationID) const
    {
        int a = GetStationIndex(fromStationID);
        int b = GetStationIndex(toStationID);
        if (a < 0 || b < 0) return -1;
        return (b > a) ? (b - a) : (a - b);
    }

    // ---------------- 区间查询（仅 ID 引用，不内嵌区间对象） ----------------
    const std::vector<int>& GetFieldIDs() const { return FieldIDs; }

    // 车站的四向区间ID数组（不存在返回空数组）
    std::vector<int> GetStationFieldIDs(int stationID) const
    {
        std::map<int, std::vector<int> >::const_iterator it = TopologyNodeEdges.find(stationID);
        if (it == TopologyNodeEdges.end()) return std::vector<int>();
        return it->second;
    }

    // 车站某方向进/出站区间ID（无则 -1）
    int GetStationFieldID(int stationID, int direction, bool bLeaving) const
    {
        std::map<int, std::vector<int> >::const_iterator it = TopologyNodeEdges.find(stationID);
        if (it == TopologyNodeEdges.end() || it->second.size() < 4) return -1;
        return it->second[GetFieldSlot(direction, bLeaving)];
    }

    // 两站之间的区间ID（相邻站才有值，否则 -1）
    int GetFieldBetweenStations(int fromStationID, int toStationID) const
    {
        int a = GetStationIndex(fromStationID);
        int b = GetStationIndex(toStationID);
        if (a < 0 || b < 0) return -1;
        if (b == a + 1) return GetUpOutFieldID(fromStationID, GetStationCount());
        if (b == a - 1) return GetDownOutFieldID(fromStationID, GetStationCount());
        return -1;
    }

    // 区间起终点（由区间ID约定反推，供限速站间范围判断）
    static int GetFieldFromStationID(int fieldID)
    {
        return (fieldID >= MakeDownFieldID(0)) ? (fieldID - MakeDownFieldID(0))
                                              : (fieldID - MakeUpFieldID(0));
    }
    static int GetFieldToStationID(int fieldID)
    {
        if (fieldID >= MakeDownFieldID(0)) return GetFieldFromStationID(fieldID) - 1;
        return GetFieldFromStationID(fieldID) + 1;
    }

    // 挂接区间对象（只登记指针，所有权仍归区间模块；重复登记同一ID时覆盖）
    void RegisterField(int fieldID, IField* field)
    {
        if (fieldID <= 0)
        {
            DebugLog("错误", "登记区间失败：非法区间ID=" + IntToString(fieldID));
            return;
        }
        FieldRefs[fieldID] = field;
        if (std::find(FieldIDs.begin(), FieldIDs.end(), fieldID) == FieldIDs.end())
            FieldIDs.push_back(fieldID);
        DebugLog("列车初始化", "登记区间对象：线路=" + LineName
                 + "，区间ID=" + IntToString(fieldID)
                 + "，状态=" + (field == nullptr ? std::string("空") : std::string("已绑定")));
    }

    IField* GetField(int fieldID) const
    {
        std::map<int, IField*>::const_iterator it = FieldRefs.find(fieldID);
        if (it == FieldRefs.end()) return nullptr;
        return it->second;
    }

    int GetRegisteredFieldCount() const { return static_cast<int>(FieldRefs.size()); }

    // ---------------- 线路状态与临时限速 ----------------
    LineStatus GetStatus() const { return Status; }
    void SetStatus(LineStatus status) { Status = status; }
    std::string GetStatusName() const
    {
        switch (Status)
        {
        case LINE_NORMAL: return "正常";
        case LINE_SPEED_LIMITED: return "限速";
        case LINE_FAULT: return "故障";
        default: return "未知";
        }
    }

    int GetCurrentSimTime() const { return CurrentSimTime; }
    void UpdateCurrentSimTime(int currentTime) { CurrentSimTime = currentTime; }

    // 新增临时限速命令，返回命令ID
    int AddSpeedLimitCommand(int fieldID, int limitSpeed, int startTime, int endTime,
                             const std::string& reason, const std::string& source = "")
    {
        SpeedLimitCommand cmd;
        cmd.CommandID = NextSpeedLimitCommandID++;
        cmd.FieldID = fieldID;
        cmd.LimitSpeed = limitSpeed;
        cmd.StartTime = startTime;
        cmd.EndTime = endTime;
        cmd.Reason = reason;
        cmd.Source = source;
        SpeedLimitList.push_back(cmd);
        if (limitSpeed > 0) SetStatus(LINE_SPEED_LIMITED);
        return cmd.CommandID;
    }

    bool RemoveSpeedLimitCommand(int commandID)
    {
        for (size_t i = 0; i < SpeedLimitList.size(); ++i)
        {
            if (SpeedLimitList[i].CommandID == commandID)
            {
                SpeedLimitList.erase(SpeedLimitList.begin() + i);
                return true;
            }
        }
        return false;
    }

    // 指定时刻生效的限速命令
    std::vector<SpeedLimitCommand> GetActiveSpeedLimits(int time) const
    {
        std::vector<SpeedLimitCommand> result;
        for (size_t i = 0; i < SpeedLimitList.size(); ++i)
            if (SpeedLimitList[i].IsActiveAt(time)) result.push_back(SpeedLimitList[i]);
        return result;
    }

    // 指定区间在指定时刻的限速值（km/h；无有效限速返回 -1）
    int GetSpeedLimitAt(int fieldID, int time) const
    {
        int limit = -1;
        for (size_t i = 0; i < SpeedLimitList.size(); ++i)
        {
            const SpeedLimitCommand& cmd = SpeedLimitList[i];
            if (!cmd.IsActiveAt(time)) continue;
            if (!SpeedLimitAppliesToField(cmd, fieldID)) continue;
            if (limit < 0 || cmd.LimitSpeed < limit) limit = cmd.LimitSpeed;
        }
        return limit;
    }

    bool SpeedLimitAppliesToField(const SpeedLimitCommand& cmd, int fieldID) const
    {
        if (cmd.FieldID != -1 && cmd.FieldID != fieldID) return false;
        if (cmd.StartStationID == -1 && cmd.EndStationID == -1) return cmd.FieldID == fieldID || cmd.FieldID == -1;

        const int from = GetFieldFromStationID(fieldID);
        const int to = GetFieldToStationID(fieldID);
        const int low = (cmd.StartStationID < 0) ? ((cmd.EndStationID < 0) ? from : cmd.EndStationID)
                                                 : cmd.StartStationID;
        const int high = (cmd.EndStationID < 0) ? ((cmd.StartStationID < 0) ? to : cmd.StartStationID)
                                                : cmd.EndStationID;
        const int lo = (low < high) ? low : high;
        const int hi = (low < high) ? high : low;
        return (from >= lo && from <= hi) || (to >= lo && to <= hi);
    }

    // 区间能力下降百分比（0~90）；行车中断由 IsFieldBlockedAt 处理
    int GetCapacityReductionPercent(int fieldID, int time) const
    {
        int percent = 0;
        for (size_t i = 0; i < DisturbanceList.size(); ++i)
        {
            const LineDisturbance& d = DisturbanceList[i];
            if (d.Type != DIST_CAPACITY_REDUCE || !d.IsActiveAt(time)) continue;
            if (d.FieldID != -1 && d.FieldID != fieldID) continue;
            if (d.Magnitude > 0) percent += d.Magnitude;
        }
        return (percent > 90) ? 90 : percent;
    }

    bool IsFieldBlockedAt(int fieldID, int time) const
    {
        if (Status == LINE_FAULT) return true;
        IField* field = GetField(fieldID);
        if (field != nullptr && field->IsBlocked()) return true;
        for (size_t i = 0; i < DisturbanceList.size(); ++i)
        {
            const LineDisturbance& d = DisturbanceList[i];
            if (d.Type != DIST_INTERRUPTION || !d.IsActiveAt(time)) continue;
            if (d.FieldID == -1 || d.FieldID == fieldID) return true;
        }
        return false;
    }

    // 区间运行时分：设计速度 → 实际可用速度（线路/临时限速取最小），再叠加能力下降
    int GetRunTimeAt(int fieldID, int time) const
    {
        IField* field = GetField(fieldID);
        if (field == nullptr) return 100;

        int base = field->GetFullRunTime();
        if (base <= 0) base = field->GetEmptyRunTime();
        if (base <= 0) base = 100;

        int designSpeed = field->GetDesignSpeedLimit();
        if (designSpeed <= 0) designSpeed = DesignSpeed;
        if (designSpeed <= 0) designSpeed = 80;

        int speed = designSpeed;
        if (MaxOperatingSpeed > 0 && MaxOperatingSpeed < speed) speed = MaxOperatingSpeed;
        const int limit = GetSpeedLimitAt(fieldID, time);
        if (limit > 0 && limit < speed) speed = limit;
        if (speed < 5) speed = 5;

        long long run = (static_cast<long long>(base) * designSpeed + speed - 1) / speed;
        const int reduction = GetCapacityReductionPercent(fieldID, time);
        if (reduction > 0) run = run * (100 + reduction) / 100;
        if (run < 1) run = 1;
        if (run > INF / 2) run = INF / 2;
        return static_cast<int>(run);
    }

    // ---------------- 扰动记录 ----------------
    int RecordDisturbance(int type, int trainID, int stationID, int fieldID,
                          int startTime, int duration, int magnitude, const std::string& reason)
    {
        LineDisturbance d;
        d.DisturbanceID = NextDisturbanceID++;
        d.Type = type;
        d.TrainID = trainID;
        d.StationID = stationID;
        d.FieldID = fieldID;
        d.StartTime = startTime;
        d.Duration = duration;
        d.Magnitude = magnitude;
        d.Reason = reason;
        DisturbanceList.push_back(d);
        return d.DisturbanceID;
    }

    bool ResolveDisturbance(int disturbanceID)
    {
        for (size_t i = 0; i < DisturbanceList.size(); ++i)
        {
            if (DisturbanceList[i].DisturbanceID == disturbanceID)
            {
                DisturbanceList[i].bResolved = true;
                return true;
            }
        }
        return false;
    }

    const std::vector<LineDisturbance>& GetDisturbanceList() const { return DisturbanceList; }

    int GetActiveDisturbanceCount(int time) const
    {
        int count = 0;
        for (size_t i = 0; i < DisturbanceList.size(); ++i)
            if (DisturbanceList[i].IsActiveAt(time)) count++;
        return count;
    }

    // ---------------- 在线列车登记 ----------------
    void RegisterOnlineTrain(int trainID)
    {
        if (!IsTrainOnline(trainID))
        {
            CurrentOnlineTrainIDs.push_back(trainID);
            DebugLog("列车资源", "登记在线列车：线路=" + LineName
                     + "，列车ID=" + IntToString(trainID)
                     + "，在线数=" + IntToString(GetOnlineTrainCount()),
                     CurrentSimTime);
        }
    }

    bool UnregisterOnlineTrain(int trainID)
    {
        for (size_t i = 0; i < CurrentOnlineTrainIDs.size(); ++i)
        {
            if (CurrentOnlineTrainIDs[i] == trainID)
            {
                CurrentOnlineTrainIDs.erase(CurrentOnlineTrainIDs.begin() + i);
                DebugLog("列车资源", "注销在线列车：线路=" + LineName
                         + "，列车ID=" + IntToString(trainID)
                         + "，在线数=" + IntToString(GetOnlineTrainCount()),
                         CurrentSimTime);
                return true;
            }
        }
        DebugLog("列车异常", "注销在线列车失败：线路=" + LineName
                 + "，列车ID=" + IntToString(trainID) + " 不在线",
                 CurrentSimTime);
        return false;
    }

    bool IsTrainOnline(int trainID) const
    {
        for (size_t i = 0; i < CurrentOnlineTrainIDs.size(); ++i)
            if (CurrentOnlineTrainIDs[i] == trainID) return true;
        return false;
    }

    const std::vector<int>& GetOnlineTrainIDs() const { return CurrentOnlineTrainIDs; }
    int GetOnlineTrainCount() const { return static_cast<int>(CurrentOnlineTrainIDs.size()); }

    // ---------------- 统计指标 ----------------
    void RecordPassengerVolume(int count) { TotalPassengerVolume += count; }
    long long GetTotalPassengerVolume() const { return TotalPassengerVolume; }

    void RecordTrainDepartureDelay(int delaySeconds)
    {
        TotalDepartureDelaySeconds += delaySeconds;
        DepartureDelaySampleCount++;
        if (delaySeconds <= DelayTolerance && delaySeconds >= -DelayTolerance)
        {
            OnTimeSampleCount++;
            OnTimeDepartureSampleCount++;
        }
        if (delaySeconds > MaxDepartureDelay) MaxDepartureDelay = delaySeconds;
        if (delaySeconds < 0) EarlyDepartureCount++;
        DebugLog("列车停站", "记录离站晚点：线路=" + LineName
             + "，本次=" + IntToString(delaySeconds)
             + "s，样本数=" + IntToString(DepartureDelaySampleCount)
                 + "，正点阈值=" + IntToString(DelayTolerance) + "s",
                 CurrentSimTime);
    }

    void RecordTrainArrivalDelay(int delaySeconds)
    {
        TotalArrivalDelaySeconds += delaySeconds;
        ArrivalDelaySampleCount++;
        if (delaySeconds <= DelayTolerance && delaySeconds >= -DelayTolerance)
        {
            OnTimeSampleCount++;
            OnTimeArrivalSampleCount++;
        }
        if (delaySeconds > MaxArrivalDelay) MaxArrivalDelay = delaySeconds;
    }

    // 兼容旧接口：默认表示离站晚点。
    void RecordTrainDelay(int delaySeconds) { RecordTrainDepartureDelay(delaySeconds); }

    double GetAverageDepartureDelay() const
    {
        if (DepartureDelaySampleCount == 0) return 0.0;
        return static_cast<double>(TotalDepartureDelaySeconds)
            / static_cast<double>(DepartureDelaySampleCount);
    }

    double GetAverageArrivalDelay() const
    {
        if (ArrivalDelaySampleCount == 0) return 0.0;
        return static_cast<double>(TotalArrivalDelaySeconds)
            / static_cast<double>(ArrivalDelaySampleCount);
    }

    double GetAverageDelay() const { return GetAverageDepartureDelay(); }
    int GetMaxDepartureDelay() const { return MaxDepartureDelay; }
    int GetMaxArrivalDelay() const { return MaxArrivalDelay; }

    double GetOnTimeRate() const
    {
        const int total = DepartureDelaySampleCount + ArrivalDelaySampleCount;
        if (total == 0) return 1.0;
        return static_cast<double>(OnTimeSampleCount) / static_cast<double>(total);
    }

    double GetDepartureOnTimeRate() const
    {
        if (DepartureDelaySampleCount == 0) return 1.0;
        return static_cast<double>(OnTimeDepartureSampleCount)
            / static_cast<double>(DepartureDelaySampleCount);
    }

    double GetArrivalOnTimeRate() const
    {
        if (ArrivalDelaySampleCount == 0) return 1.0;
        return static_cast<double>(OnTimeArrivalSampleCount)
            / static_cast<double>(ArrivalDelaySampleCount);
    }

    void ResetStatistics()
    {
        TotalPassengerVolume = 0;
        TotalDepartureDelaySeconds = 0;
        TotalArrivalDelaySeconds = 0;
        DepartureDelaySampleCount = 0;
        ArrivalDelaySampleCount = 0;
        OnTimeSampleCount = 0;
        OnTimeDepartureSampleCount = 0;
        OnTimeArrivalSampleCount = 0;
        MaxDepartureDelay = 0;
        MaxArrivalDelay = 0;
        EarlyDepartureCount = 0;
    }

    // ---------------- 折返功能开关（默认关闭） ----------------
    bool GetTurnbackEnabled() const { return TurnbackEnabled; }
    void SetTurnbackEnabled(bool enabled) { TurnbackEnabled = enabled; }

    // ---------------- 序列化 ----------------
    // 键值对序列化：用于配置回写/加载与前端参数下发（与 WuDRConfig 的 key=value 口径一致）
    std::map<std::string, std::string> ToKeyValues() const
    {
        std::map<std::string, std::string> kv;
        kv["line.id"] = IntToString(LineID);
        kv["line.name"] = LineName;
        kv["line.remark"] = Remark;
        kv["line.up.name"] = UpDirectionName;
        kv["line.down.name"] = DownDirectionName;
        kv["line.speed.max"] = IntToString(MaxOperatingSpeed);
        kv["line.speed.design"] = IntToString(DesignSpeed);
        kv["line.headway.peak"] = IntToString(PeakHeadway);
        kv["line.headway.offpeak"] = IntToString(OffPeakHeadway);
        kv["line.headway.min"] = IntToString(MinTrackingHeadway);
        kv["line.turnback.time"] = IntToString(DefaultTurnbackTime);
        kv["line.stop.time"] = IntToString(DefaultStopTime);
        kv["line.turnback.enabled"] = TurnbackEnabled ? "1" : "0";
        kv["line.first.up"] = IntToString(UpFirstTrainTime);
        kv["line.last.up"] = IntToString(UpLastTrainTime);
        kv["line.first.down"] = IntToString(DownFirstTrainTime);
        kv["line.last.down"] = IntToString(DownLastTrainTime);
        kv["line.station.count"] = IntToString(GetStationCount());

        std::ostringstream oss;
        for (size_t i = 0; i < StationIDOrder.size(); ++i)
        {
            if (i > 0) oss << ",";
            oss << StationIDOrder[i];
        }
        kv["line.station.order"] = oss.str();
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
};

#endif // LINE_H
