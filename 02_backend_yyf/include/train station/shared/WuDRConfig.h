#ifndef WUDRCONFIG_H
#define WUDRCONFIG_H

#include <string>
#include <vector>
#include <map>
#include <sstream>
#include <fstream>
#include <cstdlib>
#include <cctype>
#include <cmath>

#include "../../Common/Common.h"
#include "CommonExt.h"
#include "Line.h"
#include "LineCompat.h"
#include "../station/Station.h"

// ==================== 线路/车站配置（外部参数文件加载 + 校验 + 默认兜底）====================
// 文件格式：key=value 纯文本（# 起始为注释），UTF-8。
// 支持键（缺省项使用内置默认值，允许"部分配置"）：
//   line.id / line.name / line.remark / line.turnback.enabled
//   line.speed.max / line.speed.design / line.headway.peak / line.headway.offpeak / line.headway.min
//   line.turnback.time / line.stop.time
//   line.first.up / line.last.up / line.first.down / line.last.down
//   line.station.count / line.station.order / line.platform.capacity
//   station.<ID>.name / .level / .longitude / .latitude
//   station.<ID>.turnback / .turnback.time / .overtake / .stabling.tracks
//   station.<ID>.platform.count / .stair.count / .exit.count
//   station.<ID>.stop.min.up / .stop.max.up / .stop.time.up
//   station.<ID>.stop.min.down / .stop.max.down / .stop.time.down
//   station.<ID>.flow.base5min / .flow.unit / .flow.factor
//   station.<ID>.platform.<idx>.type / .track / .length / .psd.open / .psd.close / .maxwaiting

// ---------------- 站台配置 ----------------
struct StationPlatformConfig {
    int PlatformID;             // 站台编号（1 起）
    int TrackID;                // 占用轨道股道编号
    int Type;                   // 站台类型（PlatformType）
    int EffectiveLength;        // 有效长度（米）
    int PSDOpenTime;            // 屏蔽门开启耗时（秒）
    int PSDCloseTime;           // 屏蔽门关闭耗时（秒）
    int MaxWaitingPassengers;   // 站台最大候车人数（安全容量）

    StationPlatformConfig()
        : PlatformID(0), TrackID(1), Type(PLATFORM_ISLAND), EffectiveLength(120)
        , PSDOpenTime(3), PSDCloseTime(3), MaxWaitingPassengers(800)
    {
    }
};

// ---------------- 车站配置 ----------------
struct StationConfig {
    int StationID;                              // 车站ID（1 起，必须连续）
    std::string Name;                           // 标准站名
    int Level;                                  // 车站等级（StationLevel）
    double Longitude;                           // 站中心经度
    double Latitude;                            // 站中心纬度

    // 折返越行条件
    bool bHasTurnback;                          // 是否具备折返条件
    int BaseTurnbackTime;                       // 基准折返耗时（秒）
    bool bTurnbackTimeDetail;                   // true=使用分项折返时间
    int TurnbackClearTime;                      // 清客（秒）
    int TurnbackEnterTime;                      // 入折返线（秒）
    int TurnbackChangeEndTime;                  // 换端（秒）
    int TurnbackBrakeTestTime;                  // 制动试验（秒）
    int TurnbackExitTime;                       // 出折返线（秒）
    int MinTurnbackHeadway;                     // 最小折返间隔（秒；0=不约束）
    bool bOppositeTransfer;                     // 是否启用同站反向换乘
    int TransferTime;                           // 换乘走行+等待时间（秒）
    int TransferMaxQueue;                       // 换乘通道最大排队人数
    bool bTurnbackTimeExplicitBase;              // 配置中显式给出 turnback.time
    bool bTurnbackDetailExplicit;                // 配置中显式给出分项时间
    bool bHasOvertaking;                        // 是否具备越行条件
    int StablingTracks;                         // 站内存车线数量

    // 站台精细化属性
    int PlatformCount;                          // 站台总数
    std::vector<StationPlatformConfig> Platforms;
    int StairEscalatorCount;                    // 楼梯扶梯数量
    int ExitCount;                              // 出入口数量

    // 停靠计划静态模板（上行/下行）
    int MinStopTimeUp, MaxStopTimeUp, StopTimeUp;
    int MinStopTimeDown, MaxStopTimeDown, StopTimeDown;

    // 客流统计与客流仿真
    int BaseFlow5Min;                           // 5min 粒度基准客流（人）
    int UnitBoardAlightCount;                   // 单位上下车人数基准
    double HeavyFlowStopDelayFactor;            // 大客流停站延误系数

    StationConfig()
        : StationID(0), Name(), Level(STATION_NORMAL), Longitude(0.0), Latitude(0.0)
        , bHasTurnback(false), BaseTurnbackTime(180)
        , bTurnbackTimeDetail(false)
        , TurnbackClearTime(0), TurnbackEnterTime(0), TurnbackChangeEndTime(0)
        , TurnbackBrakeTestTime(0), TurnbackExitTime(0), MinTurnbackHeadway(0)
        , bOppositeTransfer(false), TransferTime(60), TransferMaxQueue(500)
        , bTurnbackTimeExplicitBase(false), bTurnbackDetailExplicit(false)
        , bHasOvertaking(false), StablingTracks(0)
        , PlatformCount(2), StairEscalatorCount(2), ExitCount(2)
        , MinStopTimeUp(20), MaxStopTimeUp(60), StopTimeUp(30)
        , MinStopTimeDown(20), MaxStopTimeDown(60), StopTimeDown(30)
        , BaseFlow5Min(0), UnitBoardAlightCount(1), HeavyFlowStopDelayFactor(1.0)
    {
    }
};

// ---------------- 线路 + 车站整体配置 ----------------
enum TrainScheduleMode
{
    TRAIN_SCHEDULE_DYNAMIC = 0,
    TRAIN_SCHEDULE_TIMETABLE = 1
};

struct WuDRConfig {
    int LineID;                                 // 线路编号
    std::string LineName;                       // 线路名称
    std::string Remark;                         // 备注说明
    bool TurnbackEnabled;                       // 折返功能总开关（默认 false）
    TrainScheduleMode ScheduleMode;             // 动态排班/固定时刻表
    std::string ScheduleFilePath;               // 固定时刻表 CSV
    int OnTimeTolerance;                        // 正点阈值（秒）

    int MaxOperatingSpeed;                      // 线路最高运营速度（km/h）
    int DesignSpeed;                            // 设计速度（km/h）
    int PeakHeadway;                            // 高峰发车间隔（秒）
    int OffPeakHeadway;                         // 平峰发车间隔（秒）
    int OffPeakStartTime;                       // 平峰开始时刻（秒；0=不切换）
    int MinTrackingHeadway;                     // 最小追踪间隔（秒）
    int DefaultTurnbackTime;                    // 默认折返时间（秒）
    int DefaultStopTime;                        // 默认停站时间（秒）
    int UpFirstTrainTime, UpLastTrainTime;      // 上行首末班时间（秒）
    int DownFirstTrainTime, DownLastTrainTime;  // 下行首末班时间（秒）

    int StationCount;                           // 车站数
    int PlatformCapacityCondition;              // 站台空余容量条件(0)初值；0=按各站站台安全容量之和
    std::vector<StationConfig> Stations;        // 车站配置（下标 = StationID - 1）

    WuDRConfig()
        : LineID(1), LineName("单线1号示范线"), Remark("单线20站双向按计划行车")
        , TurnbackEnabled(false)
        , ScheduleMode(TRAIN_SCHEDULE_DYNAMIC), ScheduleFilePath(""), OnTimeTolerance(60)
        , MaxOperatingSpeed(80), DesignSpeed(100)
        , PeakHeadway(200), OffPeakHeadway(300), OffPeakStartTime(7200), MinTrackingHeadway(120)
        , DefaultTurnbackTime(180), DefaultStopTime(30)
        , UpFirstTrainTime(0), UpLastTrainTime(0)
        , DownFirstTrainTime(0), DownLastTrainTime(0)
        , StationCount(LINE_DEFAULT_STATION_COUNT), PlatformCapacityCondition(0)
    {
    }
};

// ==================== 内部工具（LS 前缀，避免与其它模块重名）====================
inline std::string LSTrim(const std::string& text)
{
    size_t begin = text.find_first_not_of(" \t\r\n");
    if (begin == std::string::npos) return "";
    size_t end = text.find_last_not_of(" \t\r\n");
    return text.substr(begin, end - begin + 1);
}

inline std::vector<std::string> LSSplit(const std::string& text, char delimiter)
{
    std::vector<std::string> parts;
    std::string current;
    for (size_t i = 0; i < text.size(); ++i)
    {
        if (text[i] == delimiter) { parts.push_back(current); current.clear(); }
        else current.push_back(text[i]);
    }
    parts.push_back(current);
    return parts;
}

inline bool LSParseInt(const std::string& text, int& out)
{
    std::string s = LSTrim(text);
    if (s.empty()) return false;
    size_t i = 0;
    int sign = 1;
    if (s[0] == '+' || s[0] == '-') { sign = (s[0] == '-') ? -1 : 1; i = 1; }
    if (i >= s.size()) return false;
    long long value = 0;
    for (; i < s.size(); ++i)
    {
        if (s[i] < '0' || s[i] > '9') return false;
        value = value * 10 + (s[i] - '0');
        if (value > 2000000000LL) return false;
    }
    out = static_cast<int>(sign * value);
    return true;
}

inline bool LSParseDouble(const std::string& text, double& out)
{
    std::string s = LSTrim(text);
    if (s.empty()) return false;
    const char* begin = s.c_str();
    char* end = nullptr;
    double value = std::strtod(begin, &end);
    if (end == begin || *end != '\0' || !std::isfinite(value)) return false;
    out = value;
    return true;
}

inline bool LSParseBool(const std::string& text, bool& out)
{
    std::string s = LSTrim(text);
    for (size_t i = 0; i < s.size(); ++i)
        s[i] = static_cast<char>(std::tolower(static_cast<unsigned char>(s[i])));
    if (s == "1" || s == "true" || s == "yes" || s == "on") { out = true; return true; }
    if (s == "0" || s == "false" || s == "no" || s == "off") { out = false; return true; }
    return false;
}

inline bool LSParseStationLevel(const std::string& text, int& out)
{
    std::string s = LSTrim(text);
    std::string lower = s;
    for (size_t i = 0; i < lower.size(); ++i)
        lower[i] = static_cast<char>(std::tolower(static_cast<unsigned char>(lower[i])));
    if (lower == "terminal" || lower == "端头站") { out = STATION_TERMINAL; return true; }
    if (lower == "normal" || lower == "普通中间站" || lower == "中间站") { out = STATION_NORMAL; return true; }
    if (lower == "hub" || lower == "枢纽站") { out = STATION_HUB; return true; }
    return LSParseInt(s, out);
}

// ==================== 内置默认配置（20 站兜底）====================
inline void BuildDefaultWuDRConfig(WuDRConfig& cfg)
{
    cfg.LineID = 1;
    cfg.LineName = "单线1号示范线";
    cfg.Remark = "单线20站双向按计划行车（内置默认值）";
    cfg.TurnbackEnabled = false;    // 折返默认关闭：保持"终点站离站销毁"基线行为
    cfg.MaxOperatingSpeed = 80;
    cfg.DesignSpeed = 100;
    cfg.PeakHeadway = 200;
    cfg.OffPeakHeadway = 300;
    cfg.OffPeakStartTime = 7200;
    cfg.MinTrackingHeadway = 120;
    cfg.DefaultTurnbackTime = 180;
    cfg.DefaultStopTime = 30;
    cfg.UpFirstTrainTime = 0;
    cfg.UpLastTrainTime = 0;
    cfg.DownFirstTrainTime = 0;
    cfg.DownLastTrainTime = 0;
    cfg.StationCount = LINE_DEFAULT_STATION_COUNT;
    cfg.PlatformCapacityCondition = 0;
    cfg.Stations.clear();

    for (int id = 1; id <= cfg.StationCount; ++id)
    {
        StationConfig sc;
        sc.StationID = id;
        sc.Name = "站" + Station::IntToString(id);
        sc.Level = STATION_NORMAL;

        // 端头站：具备折返条件（站内存车线 2 条），折返作业基准耗时取线路默认折返时间
        if (id == 1 || id == cfg.StationCount)
        {
            sc.Level = STATION_TERMINAL;
            sc.bHasTurnback = true;
            sc.BaseTurnbackTime = cfg.DefaultTurnbackTime;
            sc.bTurnbackTimeDetail = true;
            sc.TurnbackClearTime = cfg.DefaultTurnbackTime * 25 / 100;
            sc.TurnbackEnterTime = cfg.DefaultTurnbackTime * 17 / 100;
            sc.TurnbackChangeEndTime = cfg.DefaultTurnbackTime * 25 / 100;
            sc.TurnbackBrakeTestTime = cfg.DefaultTurnbackTime * 17 / 100;
            sc.TurnbackExitTime = cfg.DefaultTurnbackTime - sc.TurnbackClearTime
                                - sc.TurnbackEnterTime - sc.TurnbackChangeEndTime
                                - sc.TurnbackBrakeTestTime;
            sc.StablingTracks = 2;
            sc.PlatformCount = 2;
            sc.ExitCount = 4;
        }
        // 中部枢纽站（站10）：具备越行条件（站内存车线 1 条）
        if (id == 10)
        {
            sc.Level = STATION_HUB;
            sc.bHasOvertaking = true;
            sc.StablingTracks = 1;
            sc.PlatformCount = 3;
            sc.StairEscalatorCount = 4;
            sc.ExitCount = 6;
        }

        sc.Platforms.clear();
        for (int p = 1; p <= sc.PlatformCount; ++p)
        {
            StationPlatformConfig pc;
            pc.PlatformID = p;
            pc.TrackID = p;
            sc.Platforms.push_back(pc);
        }
        cfg.Stations.push_back(sc);
    }
}

// 查/建车站配置（下标 = StationID - 1）
inline StationConfig& WuDREnsureStationConfig(WuDRConfig& cfg, int stationID)
{
    if (static_cast<int>(cfg.Stations.size()) < stationID)
        cfg.Stations.resize(stationID);
    StationConfig& sc = cfg.Stations[stationID - 1];
    if (sc.StationID == 0)
    {
        sc.StationID = stationID;
        sc.Name = "站" + Station::IntToString(stationID);
        sc.PlatformCount = 2;
        sc.Platforms.clear();
        for (int p = 1; p <= sc.PlatformCount; ++p)
        {
            StationPlatformConfig pc;
            pc.PlatformID = p;
            pc.TrackID = p;
            sc.Platforms.push_back(pc);
        }
    }
    return sc;
}

// ==================== 文件读取（key=value）====================
inline bool LoadKeyValueFile(const std::string& filePath, std::map<std::string, std::string>& kv, std::string& errorMsg)
{
    std::ifstream input(filePath.c_str());
    if (!input.is_open())
    {
        errorMsg = "无法打开配置文件：" + filePath;
        DebugLog("错误", "加载线路配置失败：" + errorMsg);
        return false;
    }

    std::string line;
    int lineNo = 0;
    while (std::getline(input, line))
    {
        lineNo++;
        if (lineNo == 1 && line.size() >= 3 && static_cast<unsigned char>(line[0]) == 0xEF
            && static_cast<unsigned char>(line[1]) == 0xBB && static_cast<unsigned char>(line[2]) == 0xBF)
            line = line.substr(3);      // 去除 UTF-8 BOM

        std::string trimmed = LSTrim(line);
        if (trimmed.empty() || trimmed[0] == '#') continue;

        size_t eq = trimmed.find('=');
        if (eq == std::string::npos)
        {
            errorMsg = "第 " + Station::IntToString(lineNo) + " 行不是 key=value 格式：" + trimmed;
            DebugLog("错误", "解析线路配置失败：" + errorMsg);
            return false;
        }
        std::string key = LSTrim(trimmed.substr(0, eq));
        std::string value = LSTrim(trimmed.substr(eq + 1));
        size_t comment = value.find(" #");
        if (comment != std::string::npos) value = LSTrim(value.substr(0, comment));
        if (key.empty())
        {
            errorMsg = "第 " + Station::IntToString(lineNo) + " 行缺少键名";
            DebugLog("错误", "解析线路配置失败：" + errorMsg);
            return false;
        }
        kv[key] = value;
    }
    input.close();
    DebugLog("列车初始化", "读取线路配置完成：文件=" + filePath
             + "，配置项=" + Station::IntToString(static_cast<int>(kv.size())));
    return true;
}

// ==================== 配置解析（在已有配置上覆盖）====================
inline bool ParseWuDRConfig(const std::map<std::string, std::string>& kv,
                                   WuDRConfig& cfg, std::string& errorMsg)
{
    for (std::map<std::string, std::string>::const_iterator it = kv.begin(); it != kv.end(); ++it)
    {
        const std::string& key = it->first;
        const std::string& value = it->second;
        std::vector<std::string> t = LSSplit(key, '.');
        int tmpInt = 0;
        double tmpDouble = 0.0;
        bool tmpBool = false;

        if (t[0] == "line")
        {
            if (key == "line.id") { if (!LSParseInt(value, tmpInt)) { errorMsg = key + " 必须为整数"; return false; } cfg.LineID = tmpInt; }
            else if (key == "line.name") cfg.LineName = value;
            else if (key == "line.remark") cfg.Remark = value;
            else if (key == "line.turnback.enabled") { if (!LSParseBool(value, tmpBool)) { errorMsg = key + " 必须为 0/1"; return false; } cfg.TurnbackEnabled = tmpBool; }
            else if (key == "line.schedule.mode")
            {
                if (value == "dynamic") cfg.ScheduleMode = TRAIN_SCHEDULE_DYNAMIC;
                else if (value == "timetable") cfg.ScheduleMode = TRAIN_SCHEDULE_TIMETABLE;
                else { errorMsg = key + " 必须为 dynamic 或 timetable"; return false; }
            }
            else if (key == "line.schedule.file") cfg.ScheduleFilePath = value;
            else if (key == "line.schedule.on_time_tolerance")
            {
                if (!LSParseInt(value, tmpInt) || tmpInt < 0)
                {
                    errorMsg = key + " 必须为非负整数";
                    return false;
                }
                cfg.OnTimeTolerance = tmpInt;
            }
            else if (key == "line.speed.max") { if (!LSParseInt(value, tmpInt)) { errorMsg = key + " 必须为整数"; return false; } cfg.MaxOperatingSpeed = tmpInt; }
            else if (key == "line.speed.design") { if (!LSParseInt(value, tmpInt)) { errorMsg = key + " 必须为整数"; return false; } cfg.DesignSpeed = tmpInt; }
            else if (key == "line.headway.peak") { if (!LSParseInt(value, tmpInt)) { errorMsg = key + " 必须为整数"; return false; } cfg.PeakHeadway = tmpInt; }
            else if (key == "line.headway.offpeak") { if (!LSParseInt(value, tmpInt)) { errorMsg = key + " 必须为整数"; return false; } cfg.OffPeakHeadway = tmpInt; }
            else if (key == "line.headway.offpeak.start") { if (!LSParseInt(value, tmpInt)) { errorMsg = key + " 必须为整数"; return false; } cfg.OffPeakStartTime = tmpInt; }
            else if (key == "line.headway.min") { if (!LSParseInt(value, tmpInt)) { errorMsg = key + " 必须为整数"; return false; } cfg.MinTrackingHeadway = tmpInt; }
            else if (key == "line.turnback.time") { if (!LSParseInt(value, tmpInt)) { errorMsg = key + " 必须为整数"; return false; } cfg.DefaultTurnbackTime = tmpInt; }
            else if (key == "line.stop.time") { if (!LSParseInt(value, tmpInt)) { errorMsg = key + " 必须为整数"; return false; } cfg.DefaultStopTime = tmpInt; }
            else if (key == "line.first.up") { if (!LSParseInt(value, tmpInt)) { errorMsg = key + " 必须为整数"; return false; } cfg.UpFirstTrainTime = tmpInt; }
            else if (key == "line.last.up") { if (!LSParseInt(value, tmpInt)) { errorMsg = key + " 必须为整数"; return false; } cfg.UpLastTrainTime = tmpInt; }
            else if (key == "line.first.down") { if (!LSParseInt(value, tmpInt)) { errorMsg = key + " 必须为整数"; return false; } cfg.DownFirstTrainTime = tmpInt; }
            else if (key == "line.last.down") { if (!LSParseInt(value, tmpInt)) { errorMsg = key + " 必须为整数"; return false; } cfg.DownLastTrainTime = tmpInt; }
            else if (key == "line.station.count") { if (!LSParseInt(value, tmpInt)) { errorMsg = key + " 必须为整数"; return false; } cfg.StationCount = tmpInt; }
            else if (key == "line.platform.capacity") { if (!LSParseInt(value, tmpInt)) { errorMsg = key + " 必须为整数"; return false; } cfg.PlatformCapacityCondition = tmpInt; }
            else if (key == "line.station.order")
            {
                // 车站顺序表：与 StationID 连续顺序一致（仅作一致性校验）
                std::vector<std::string> ids = LSSplit(value, ',');
                for (size_t i = 0; i < ids.size(); ++i)
                {
                    int id = 0;
                    if (!LSParseInt(ids[i], id) || id != static_cast<int>(i) + 1)
                    {
                        errorMsg = "line.station.order 必须为 1..车站数 的连续顺序";
                        return false;
                    }
                }
                if (static_cast<int>(ids.size()) != cfg.StationCount)
                {
                    errorMsg = "line.station.order 的长度必须等于 line.station.count";
                    return false;
                }
            }
            else { errorMsg = "未知配置项：" + key; return false; }
        }
        else if (t[0] == "station")
        {
            if (t.size() < 3) { errorMsg = "车站配置项格式错误（应为 station.<站ID>.<字段>）：" + key; return false; }
            int stationID = 0;
            if (!LSParseInt(t[1], stationID) || stationID < 1 || stationID > cfg.StationCount)
            {
                errorMsg = "车站ID非法：" + key;
                return false;
            }
            StationConfig& sc = WuDREnsureStationConfig(cfg, stationID);

            if (t[2] == "platform" && t.size() >= 5)
            {
                int platformIndex = 0;
                if (!LSParseInt(t[3], platformIndex) || platformIndex < 0)
                {
                    errorMsg = "站台下标非法：" + key;
                    return false;
                }
                if (static_cast<int>(sc.Platforms.size()) <= platformIndex)
                {
                    sc.Platforms.resize(platformIndex + 1);
                    for (size_t i = 0; i < sc.Platforms.size(); ++i)
                        if (sc.Platforms[i].PlatformID == 0)
                            sc.Platforms[i].PlatformID = static_cast<int>(i) + 1;
                }
                StationPlatformConfig& pc = sc.Platforms[platformIndex];
                std::string platformField;
                for (size_t k = 4; k < t.size(); ++k)
                {
                    if (!platformField.empty()) platformField += ".";
                    platformField += t[k];
                }
                if (platformField == "type") { if (!LSParseInt(value, tmpInt)) { errorMsg = key + " 必须为整数"; return false; } pc.Type = tmpInt; }
                else if (platformField == "track") { if (!LSParseInt(value, tmpInt)) { errorMsg = key + " 必须为整数"; return false; } pc.TrackID = tmpInt; }
                else if (platformField == "length") { if (!LSParseInt(value, tmpInt)) { errorMsg = key + " 必须为整数"; return false; } pc.EffectiveLength = tmpInt; }
                else if (platformField == "psd.open") { if (!LSParseInt(value, tmpInt)) { errorMsg = key + " 必须为整数"; return false; } pc.PSDOpenTime = tmpInt; }
                else if (platformField == "psd.close") { if (!LSParseInt(value, tmpInt)) { errorMsg = key + " 必须为整数"; return false; } pc.PSDCloseTime = tmpInt; }
                else if (platformField == "maxwaiting") { if (!LSParseInt(value, tmpInt)) { errorMsg = key + " 必须为整数"; return false; } pc.MaxWaitingPassengers = tmpInt; }
                else { errorMsg = "未知配置项：" + key; return false; }
                continue;
            }

            if (t[2] == "stop" && t.size() == 5)
            {
                bool bUp = (t[4] == "up");
                if (t[4] != "up" && t[4] != "down") { errorMsg = "停站计划方向非法（应为 up/down）：" + key; return false; }
                if (!LSParseInt(value, tmpInt)) { errorMsg = key + " 必须为整数"; return false; }
                if (t[3] == "min") { if (bUp) sc.MinStopTimeUp = tmpInt; else sc.MinStopTimeDown = tmpInt; }
                else if (t[3] == "max") { if (bUp) sc.MaxStopTimeUp = tmpInt; else sc.MaxStopTimeDown = tmpInt; }
                else if (t[3] == "time") { if (bUp) sc.StopTimeUp = tmpInt; else sc.StopTimeDown = tmpInt; }
                else { errorMsg = "未知配置项：" + key; return false; }
                continue;
            }

            if (t[2] == "flow" && t.size() == 4)
            {
                if (t[3] == "base5min") { if (!LSParseInt(value, tmpInt)) { errorMsg = key + " 必须为整数"; return false; } sc.BaseFlow5Min = tmpInt; }
                else if (t[3] == "unit") { if (!LSParseInt(value, tmpInt)) { errorMsg = key + " 必须为整数"; return false; } sc.UnitBoardAlightCount = tmpInt; }
                else if (t[3] == "factor") { if (!LSParseDouble(value, tmpDouble)) { errorMsg = key + " 必须为数值"; return false; } sc.HeavyFlowStopDelayFactor = tmpDouble; }
                else { errorMsg = "未知配置项：" + key; return false; }
                continue;
            }

            // 其余字段：支持复合字段名（如 turnback.time / stabling.tracks / platform.count / exit.count）
            std::string field;
            for (size_t k = 2; k < t.size(); ++k)
            {
                if (!field.empty()) field += ".";
                field += t[k];
            }
            if (field == "name") sc.Name = value;
            else if (field == "level") { if (!LSParseStationLevel(value, tmpInt)) { errorMsg = key + " 非法（terminal/normal/hub 或 0/1/2）"; return false; } sc.Level = tmpInt; }
            else if (field == "longitude") { if (!LSParseDouble(value, tmpDouble)) { errorMsg = key + " 必须为数值"; return false; } sc.Longitude = tmpDouble; }
            else if (field == "latitude") { if (!LSParseDouble(value, tmpDouble)) { errorMsg = key + " 必须为数值"; return false; } sc.Latitude = tmpDouble; }
            else if (field == "turnback") { if (!LSParseBool(value, tmpBool)) { errorMsg = key + " 必须为 0/1"; return false; } sc.bHasTurnback = tmpBool; }
            else if (field == "turnback.time") { if (!LSParseInt(value, tmpInt)) { errorMsg = key + " 必须为整数"; return false; } sc.BaseTurnbackTime = tmpInt; sc.bTurnbackTimeExplicitBase = true; }
            else if (field == "turnback.clear") { if (!LSParseInt(value, tmpInt)) { errorMsg = key + " 必须为整数"; return false; } sc.TurnbackClearTime = tmpInt; sc.bTurnbackTimeDetail = true; sc.bTurnbackDetailExplicit = true; }
            else if (field == "turnback.entry") { if (!LSParseInt(value, tmpInt)) { errorMsg = key + " 必须为整数"; return false; } sc.TurnbackEnterTime = tmpInt; sc.bTurnbackTimeDetail = true; sc.bTurnbackDetailExplicit = true; }
            else if (field == "turnback.change") { if (!LSParseInt(value, tmpInt)) { errorMsg = key + " 必须为整数"; return false; } sc.TurnbackChangeEndTime = tmpInt; sc.bTurnbackTimeDetail = true; sc.bTurnbackDetailExplicit = true; }
            else if (field == "turnback.brake") { if (!LSParseInt(value, tmpInt)) { errorMsg = key + " 必须为整数"; return false; } sc.TurnbackBrakeTestTime = tmpInt; sc.bTurnbackTimeDetail = true; sc.bTurnbackDetailExplicit = true; }
            else if (field == "turnback.exit") { if (!LSParseInt(value, tmpInt)) { errorMsg = key + " 必须为整数"; return false; } sc.TurnbackExitTime = tmpInt; sc.bTurnbackTimeDetail = true; sc.bTurnbackDetailExplicit = true; }
            else if (field == "turnback.min.headway") { if (!LSParseInt(value, tmpInt)) { errorMsg = key + " 必须为整数"; return false; } sc.MinTurnbackHeadway = tmpInt; }
            else if (field == "transfer.opposite") { if (!LSParseBool(value, tmpBool)) { errorMsg = key + " 必须为 0/1"; return false; } sc.bOppositeTransfer = tmpBool; }
            else if (field == "transfer.time") { if (!LSParseInt(value, tmpInt)) { errorMsg = key + " 必须为整数"; return false; } sc.TransferTime = tmpInt; }
            else if (field == "transfer.maxqueue") { if (!LSParseInt(value, tmpInt)) { errorMsg = key + " 必须为整数"; return false; } sc.TransferMaxQueue = tmpInt; }
            else if (field == "overtake") { if (!LSParseBool(value, tmpBool)) { errorMsg = key + " 必须为 0/1"; return false; } sc.bHasOvertaking = tmpBool; }
            else if (field == "stabling.tracks") { if (!LSParseInt(value, tmpInt)) { errorMsg = key + " 必须为整数"; return false; } sc.StablingTracks = tmpInt; }
            else if (field == "platform.count") { if (!LSParseInt(value, tmpInt)) { errorMsg = key + " 必须为整数"; return false; } sc.PlatformCount = tmpInt; }
            else if (field == "stair.count") { if (!LSParseInt(value, tmpInt)) { errorMsg = key + " 必须为整数"; return false; } sc.StairEscalatorCount = tmpInt; }
            else if (field == "exit.count") { if (!LSParseInt(value, tmpInt)) { errorMsg = key + " 必须为整数"; return false; } sc.ExitCount = tmpInt; }
            else { errorMsg = "未知配置项：" + key; return false; }
        }
        else
        {
            errorMsg = "未知配置项前缀（应为 line./station.）：" + key;
            return false;
        }
    }

    // 站数补齐：以 StationCount 为准，不足部分补默认值
    if (cfg.StationCount <= 0) cfg.StationCount = static_cast<int>(cfg.Stations.size());
    if (cfg.StationCount < static_cast<int>(cfg.Stations.size()))
        cfg.Stations.resize(cfg.StationCount);
    for (int id = 1; id <= cfg.StationCount; ++id)
    {
        StationConfig& sc = WuDREnsureStationConfig(cfg, id);
        if (sc.bTurnbackTimeExplicitBase && !sc.bTurnbackDetailExplicit)
            sc.bTurnbackTimeDetail = false;
        if (sc.PlatformCount < 1) sc.PlatformCount = 1;
        if (static_cast<int>(sc.Platforms.size()) < sc.PlatformCount) sc.Platforms.resize(sc.PlatformCount);
        for (size_t i = 0; i < sc.Platforms.size(); ++i)
            if (sc.Platforms[i].PlatformID == 0) sc.Platforms[i].PlatformID = static_cast<int>(i) + 1;
    }
    return true;
}

// ==================== 配置校验 ====================
inline bool ValidateWuDRConfig(const WuDRConfig& cfg, std::string& errorMsg)
{
    if (cfg.LineID <= 0) { errorMsg = "线路编号必须为正整数"; return false; }
    if (cfg.LineName.empty()) { errorMsg = "线路名称不能为空"; return false; }
    if (cfg.StationCount < 2) { errorMsg = "车站数必须 >= 2"; return false; }
    if (static_cast<int>(cfg.Stations.size()) != cfg.StationCount)
    {
        errorMsg = "车站配置条数与 station.count 不一致";
        return false;
    }

    if (cfg.MaxOperatingSpeed <= 0 || cfg.DesignSpeed <= 0) { errorMsg = "线路速度必须为正数"; return false; }
    if (cfg.MaxOperatingSpeed > cfg.DesignSpeed) { errorMsg = "最高运营速度不应大于设计速度"; return false; }
    if (cfg.PeakHeadway <= 0 || cfg.OffPeakHeadway <= 0) { errorMsg = "发车间隔必须为正数"; return false; }
    if (cfg.OffPeakStartTime < 0) { errorMsg = "平峰开始时刻不能为负"; return false; }
    if (cfg.MinTrackingHeadway <= 0) { errorMsg = "最小追踪间隔必须为正数"; return false; }
    if (cfg.MinTrackingHeadway > cfg.PeakHeadway || cfg.MinTrackingHeadway > cfg.OffPeakHeadway)
    {
        errorMsg = "最小追踪间隔不应大于发车间隔";
        return false;
    }
    if (cfg.DefaultStopTime < 0) { errorMsg = "默认停站时间不能为负"; return false; }
    if (cfg.DefaultTurnbackTime < 0) { errorMsg = "默认折返时间不能为负"; return false; }
    if (cfg.OnTimeTolerance < 0) { errorMsg = "正点阈值不能为负"; return false; }
    if (cfg.ScheduleMode == TRAIN_SCHEDULE_TIMETABLE)
    {
        if (cfg.ScheduleFilePath.empty())
        {
            errorMsg = "固定时刻表模式必须配置 line.schedule.file";
            return false;
        }
        if (cfg.TurnbackEnabled)
        {
            errorMsg = "第一版固定时刻表模式暂不支持动态折返，请设置 line.turnback.enabled=0";
            return false;
        }
    }

    int turnbackStationCount = 0;
    for (int i = 0; i < cfg.StationCount; ++i)
    {
        const StationConfig& sc = cfg.Stations[i];
        std::string tag = "站" + Station::IntToString(sc.StationID) + "：";

        if (sc.StationID != i + 1) { errorMsg = "车站ID必须按 1..车站数 连续且升序排列"; return false; }
        if (sc.Level < STATION_TERMINAL || sc.Level > STATION_HUB) { errorMsg = tag + "车站等级非法（0/1/2）"; return false; }
        if (sc.PlatformCount < 1) { errorMsg = tag + "站台总数必须 >= 1"; return false; }
        if (static_cast<int>(sc.Platforms.size()) != sc.PlatformCount)
        {
            errorMsg = tag + "站台配置条数与 platform.count 不一致";
            return false;
        }
        for (int p = 0; p < sc.PlatformCount; ++p)
        {
            const StationPlatformConfig& pc = sc.Platforms[p];
            if (pc.MaxWaitingPassengers <= 0)
            {
                errorMsg = tag + "站台" + Station::IntToString(p + 1) + " 最大候车人数必须为正数";
                return false;
            }
            if (pc.EffectiveLength <= 0) { errorMsg = tag + "站台有效长度必须为正数"; return false; }
            if (pc.PSDOpenTime < 0 || pc.PSDCloseTime < 0) { errorMsg = tag + "屏蔽门开关耗时不能为负"; return false; }
            if (pc.Type < PLATFORM_SIDE || pc.Type > PLATFORM_MIXED) { errorMsg = tag + "站台类型非法（0/1/2）"; return false; }
        }
        if (sc.MinStopTimeUp > sc.StopTimeUp || sc.StopTimeUp > sc.MaxStopTimeUp)
        {
            errorMsg = tag + "上行停站时分必须满足 最小 <= 标准 <= 最大";
            return false;
        }
        if (sc.MinStopTimeDown > sc.StopTimeDown || sc.StopTimeDown > sc.MaxStopTimeDown)
        {
            errorMsg = tag + "下行停站时分必须满足 最小 <= 标准 <= 最大";
            return false;
        }
        if (sc.StablingTracks < 0) { errorMsg = tag + "存车线数量不能为负"; return false; }
        if (sc.bHasTurnback && sc.StablingTracks < 1)
        {
            errorMsg = tag + "具备折返条件时必须至少有 1 条折返线/存车线";
            return false;
        }
        if (sc.bHasOvertaking && sc.StablingTracks < 1)
        {
            errorMsg = tag + "具备越行条件时必须至少有 1 条越行线/存车线";
            return false;
        }
        if (sc.bHasTurnback && sc.BaseTurnbackTime <= 0)
        {
            errorMsg = tag + "基准折返耗时必须为正数";
            return false;
        }
        if (sc.MinTurnbackHeadway < 0) { errorMsg = tag + "最小折返间隔不能为负"; return false; }
        if (sc.TransferTime <= 0) { errorMsg = tag + "换乘时间必须为正数"; return false; }
        if (sc.TransferMaxQueue <= 0) { errorMsg = tag + "换乘排队上限必须为正数"; return false; }
        if (sc.bTurnbackTimeDetail
            && sc.TurnbackClearTime + sc.TurnbackEnterTime + sc.TurnbackChangeEndTime
             + sc.TurnbackBrakeTestTime + sc.TurnbackExitTime <= 0)
        {
            errorMsg = tag + "折返时间分项之和必须为正数";
            return false;
        }
        if (sc.TurnbackClearTime < 0 || sc.TurnbackEnterTime < 0
            || sc.TurnbackChangeEndTime < 0 || sc.TurnbackBrakeTestTime < 0
            || sc.TurnbackExitTime < 0)
        {
            errorMsg = tag + "折返时间分项不能为负数";
            return false;
        }
        if (sc.HeavyFlowStopDelayFactor < 1.0)
        {
            errorMsg = tag + "大客流停站延误系数必须 >= 1.0";
            return false;
        }
        if (sc.UnitBoardAlightCount < 1) { errorMsg = tag + "单位上下车人数基准必须 >= 1"; return false; }
        if (sc.ExitCount < 0) { errorMsg = tag + "出入口数量不能为负"; return false; }
        if (sc.bHasTurnback && sc.StablingTracks >= 1) turnbackStationCount++;
    }

    // 端头站必须是端头等级
    if (cfg.Stations.front().Level != STATION_TERMINAL || cfg.Stations.back().Level != STATION_TERMINAL)
    {
        errorMsg = "线路首站与末站必须为端头站（terminal）";
        return false;
    }
    if (cfg.TurnbackEnabled && turnbackStationCount == 0)
    {
        errorMsg = "开启折返功能时至少需要 1 个具备折返条件的车站";
        return false;
    }
    return true;
}

// ==================== 应用到 Line / Station / 条件值 ====================
inline bool ApplyWuDRConfig(const WuDRConfig& cfg, Line& line,
                                   std::map<int, Station>& stations,
                                   std::map<int, int>& conditionValues,
                                   std::string& errorMsg)
{
    if (!ValidateWuDRConfig(cfg, errorMsg))
    {
        DebugLog("错误", "线路配置校验失败：" + errorMsg);
        return false;
    }
    conditionValues.clear();

    // ---------- 线路属性 ----------
    line.SetBasicInfo(cfg.LineID, cfg.LineName, cfg.Remark);
    line.SetOperationParams(cfg.MaxOperatingSpeed, cfg.DesignSpeed, cfg.PeakHeadway,
                            cfg.OffPeakHeadway, cfg.MinTrackingHeadway,
                            cfg.DefaultTurnbackTime, cfg.DefaultStopTime);
    line.SetServiceTimeRange(cfg.UpFirstTrainTime, cfg.UpLastTrainTime,
                             cfg.DownFirstTrainTime, cfg.DownLastTrainTime);
    line.OffPeakStartTime = cfg.OffPeakStartTime;
    line.SetTurnbackEnabled(cfg.TurnbackEnabled);
    line.SetStatus(LINE_NORMAL);
    line.UpdateCurrentSimTime(0);
    line.CurrentOnlineTrainIDs.clear();
    line.SpeedLimitList.clear();
    line.DisturbanceList.clear();
    line.ResetStatistics();

    // ---------- 拓扑构建与校验 ----------
    std::vector<int> stationOrder;
    for (int i = 0; i < cfg.StationCount; ++i) stationOrder.push_back(cfg.Stations[i].StationID);
    if (!line.BuildTopology(stationOrder))
    {
        errorMsg = "线路拓扑构建失败（车站数不足 2）";
        DebugLog("错误", "应用线路配置失败：" + errorMsg);
        return false;
    }
    if (!line.ValidateTopology(errorMsg))
    {
        DebugLog("错误", "线路拓扑校验失败：" + errorMsg);
        return false;
    }

    // ---------- 车站初始化 ----------
    stations.clear();
    int platformCapacitySum = 0;
    for (int i = 0; i < cfg.StationCount; ++i)
    {
        const StationConfig& sc = cfg.Stations[i];
        Station st;
        st.InitializeDefault(sc.StationID, sc.Name, static_cast<StationLevel>(sc.Level),
                             sc.PlatformCount, cfg.DefaultStopTime);
        st.SetCenterCoordinate(sc.Longitude, sc.Latitude);

        // 折返越行条件
        st.SetHasTurnbackCondition(sc.bHasTurnback);
        st.SetBaseTurnbackTime(sc.BaseTurnbackTime);
        if (sc.bTurnbackTimeDetail)
            st.SetTurnbackTimeDetail(sc.TurnbackClearTime, sc.TurnbackEnterTime,
                                     sc.TurnbackChangeEndTime, sc.TurnbackBrakeTestTime,
                                     sc.TurnbackExitTime);
        st.MinTurnbackHeadway = sc.MinTurnbackHeadway;
        st.SetOppositeTransfer(sc.bOppositeTransfer, sc.TransferTime, sc.TransferMaxQueue);
        st.SetHasOvertakingCondition(sc.bHasOvertaking);
        st.SetStablingTrackCount(sc.StablingTracks);

        // 站台精细化属性
        st.Platforms.clear();
        for (int p = 0; p < sc.PlatformCount; ++p)
        {
            const StationPlatformConfig& pc = sc.Platforms[p];
            Platform platform;
            platform.PlatformID = pc.PlatformID;
            platform.TrackID = pc.TrackID;
            platform.Type = pc.Type;
            platform.EffectiveLength = pc.EffectiveLength;
            platform.PSDOpenTime = pc.PSDOpenTime;
            platform.PSDCloseTime = pc.PSDCloseTime;
            platform.MaxWaitingPassengers = pc.MaxWaitingPassengers;
            st.AddPlatform(platform);
        }
        st.SetStairEscalatorCount(sc.StairEscalatorCount);
        st.ExitCoordinates.clear();
        for (int e = 0; e < sc.ExitCount; ++e) st.AddExitCoordinate(0.0, 0.0);   // 坐标待标定后回写

        // 停靠计划静态模板（列车类型 0 = 普通车；越行站额外允许列车类型 1 = 快车越站）
        StopPlanTemplate upPlan(DIRECTION_UP, true, sc.MinStopTimeUp, sc.MaxStopTimeUp);
        upPlan.StandardStopTimeByTrainType.push_back(sc.StopTimeUp);
        upPlan.StopFlagByTrainType.push_back(1);
        StopPlanTemplate downPlan(DIRECTION_DOWN, true, sc.MinStopTimeDown, sc.MaxStopTimeDown);
        downPlan.StandardStopTimeByTrainType.push_back(sc.StopTimeDown);
        downPlan.StopFlagByTrainType.push_back(1);
        if (st.CanOvertake())
        {
            upPlan.AllowedSkipTrainTypes.push_back(1);
            downPlan.AllowedSkipTrainTypes.push_back(1);
        }
        st.SetStopPlan(DIRECTION_UP, upPlan);
        st.SetStopPlan(DIRECTION_DOWN, downPlan);

        // 四向区间关联（按 Line 的区间ID约定分配，仅存 ID 引用）
        st.SetAllFieldIDs(line.GetStationFieldID(sc.StationID, DIRECTION_UP, false),
                          line.GetStationFieldID(sc.StationID, DIRECTION_UP, true),
                          line.GetStationFieldID(sc.StationID, DIRECTION_DOWN, false),
                          line.GetStationFieldID(sc.StationID, DIRECTION_DOWN, true));

        // 折返线/存车线占用条件初值 = 站内存车线数量
        conditionValues[GetTurnbackCond(sc.StationID)] = st.GetStablingTrackCount();

        platformCapacitySum += st.GetPlatformCapacity();
        stations[sc.StationID] = st;
    }

    // ---------- 全局条件初值 ----------
    // 站台空余容量（条件0）：全局单一条件，取配置值，缺省为全线各站站台安全容量之和
    if (cfg.PlatformCapacityCondition > 0)
        conditionValues[COND_PLATFORM_CAPACITY] = cfg.PlatformCapacityCondition;
    else if (conditionValues.find(COND_PLATFORM_CAPACITY) == conditionValues.end())
        conditionValues[COND_PLATFORM_CAPACITY] = platformCapacitySum;

    // 站台运行正常（条件9）：默认置 1（正常），由异常模块按需置 0
    if (conditionValues.find(COND_PLATFORM_OPERATIONAL) == conditionValues.end())
        conditionValues[COND_PLATFORM_OPERATIONAL] = 1;

    // 进/出站闸机条件（4000+站ID / 7000+站ID）由事件2/事件33 首次使用时惰性初始化，
    // 此处不写入，避免与"惰性初始化"口径冲突。

    // ---------- 兼容层：登记全局线路对象（供 TrainModel 的线路自由函数迁移使用）----------
    SetGlobalLine(&line);
    DebugLog("列车初始化", "线路配置应用完成：线路ID=" + Station::IntToString(cfg.LineID)
             + "，车站数=" + Station::IntToString(static_cast<int>(stations.size()))
             + "，区间引用=" + Station::IntToString(line.GetRegisteredFieldCount())
             + "，站台容量条件=" + Station::IntToString(
                   conditionValues[COND_PLATFORM_CAPACITY]));
    return true;
}

// ==================== 一站式加载（失败时回退内置默认配置）====================
// 只加载为配置结构（在调用方预置的默认值上覆盖；不直接改 Line/Station）
inline bool LoadWuDRConfigFile(const std::string& filePath, WuDRConfig& cfg, std::string& errorMsg)
{
    std::map<std::string, std::string> kv;
    std::string localError;
    if (!LoadKeyValueFile(filePath, kv, localError)) { errorMsg = localError; return false; }
    if (!ParseWuDRConfig(kv, cfg, localError)) { errorMsg = localError; return false; }
    if (!ValidateWuDRConfig(cfg, localError)) { errorMsg = localError; return false; }
    errorMsg.clear();
    DebugLog("列车初始化", "线路配置文件加载并校验完成：文件=" + filePath
             + "，线路=" + cfg.LineName
             + "，车站数=" + Station::IntToString(cfg.StationCount));
    return true;
}

inline bool LoadWuDRConfigFromFile(const std::string& filePath, Line& line,
                                          std::map<int, Station>& stations,
                                          std::map<int, int>& conditionValues,
                                          std::string& errorMsg)
{
    WuDRConfig cfg;
    BuildDefaultWuDRConfig(cfg);

    std::map<std::string, std::string> kv;
    std::string localError;
    bool bLoaded = false;

    if (!LoadKeyValueFile(filePath, kv, localError))
    {
        bLoaded = false;
    }
    else if (!ParseWuDRConfig(kv, cfg, localError))
    {
        bLoaded = false;
    }
    else if (!ValidateWuDRConfig(cfg, localError))
    {
        bLoaded = false;
    }
    else
    {
        bLoaded = true;
    }

    if (bLoaded)
    {
        if (!ApplyWuDRConfig(cfg, line, stations, conditionValues, errorMsg)) return false;
        errorMsg.clear();
        return true;
    }

    // 兜底：使用内置 20 站默认配置，保证仿真仍可启动
    BuildDefaultWuDRConfig(cfg);
    std::string applyError;
    if (!ApplyWuDRConfig(cfg, line, stations, conditionValues, applyError))
    {
        errorMsg = localError + "；内置默认配置应用失败：" + applyError;
        return false;
    }
    errorMsg = localError + "；已回退到内置默认配置（20 站，折返开关关闭）";
    return false;
}

// ==================== 配置回写 ====================
inline bool SaveWuDRConfigToFile(const std::string& filePath,
                                        const WuDRConfig& cfg,
                                        std::string& errorMsg)
{
    std::ofstream output(filePath.c_str());
    if (!output.is_open())
    {
        errorMsg = "无法写入配置文件：" + filePath;
        return false;
    }

    output << "# 单线轨道交通仿真 —— 线路/车站配置（WuDR 分工）\n";
    output << "# 折返开关默认关闭：保持\"终点站离站销毁\"基线行为\n";
    output << "# 键名速查：line.* 线路级；station.<ID>.turnback.* 折返；\n";
    output << "#           station.<ID>.platform.<idx>.* 站台；stop.* 停站模板；flow.* 客流。\n";
    output << "# 解析规则：允许部分覆盖，未出现的键沿用内置默认值；未知键会报错。\n";
    output << "line.id=" << cfg.LineID << "\n";
    output << "line.name=" << cfg.LineName << "\n";
    output << "line.remark=" << cfg.Remark << "\n";
    output << "line.turnback.enabled=" << (cfg.TurnbackEnabled ? 1 : 0) << "\n";
    output << "line.schedule.mode="
           << (cfg.ScheduleMode == TRAIN_SCHEDULE_TIMETABLE ? "timetable" : "dynamic") << "\n";
    if (!cfg.ScheduleFilePath.empty())
        output << "line.schedule.file=" << cfg.ScheduleFilePath << "\n";
    output << "line.schedule.on_time_tolerance=" << cfg.OnTimeTolerance << "\n";
    output << "line.speed.max=" << cfg.MaxOperatingSpeed << "\n";
    output << "line.speed.design=" << cfg.DesignSpeed << "\n";
    output << "line.headway.peak=" << cfg.PeakHeadway << "\n";
    output << "line.headway.offpeak=" << cfg.OffPeakHeadway << "\n";
    output << "line.headway.offpeak.start=" << cfg.OffPeakStartTime << "\n";
    output << "line.headway.min=" << cfg.MinTrackingHeadway << "\n";
    output << "line.turnback.time=" << cfg.DefaultTurnbackTime << "\n";
    output << "line.stop.time=" << cfg.DefaultStopTime << "\n";
    output << "line.first.up=" << cfg.UpFirstTrainTime << "\n";
    output << "line.last.up=" << cfg.UpLastTrainTime << "\n";
    output << "line.first.down=" << cfg.DownFirstTrainTime << "\n";
    output << "line.last.down=" << cfg.DownLastTrainTime << "\n";
    output << "line.station.count=" << cfg.StationCount << "\n";
    output << "line.platform.capacity=" << cfg.PlatformCapacityCondition << "\n";

    for (int i = 0; i < static_cast<int>(cfg.Stations.size()); ++i)
    {
        const StationConfig& sc = cfg.Stations[i];
        std::string p = "station." + Station::IntToString(sc.StationID) + ".";
        output << "\n" << p << "name=" << sc.Name << "\n";
        output << p << "level=" << sc.Level << "\n";
        output << p << "longitude=" << sc.Longitude << "\n";
        output << p << "latitude=" << sc.Latitude << "\n";
        output << p << "turnback=" << (sc.bHasTurnback ? 1 : 0) << "\n";
        output << p << "turnback.time=" << sc.BaseTurnbackTime << "\n";
        if (sc.bTurnbackTimeDetail)
        {
            output << p << "turnback.clear=" << sc.TurnbackClearTime << "\n";
            output << p << "turnback.entry=" << sc.TurnbackEnterTime << "\n";
            output << p << "turnback.change=" << sc.TurnbackChangeEndTime << "\n";
            output << p << "turnback.brake=" << sc.TurnbackBrakeTestTime << "\n";
            output << p << "turnback.exit=" << sc.TurnbackExitTime << "\n";
        }
        output << p << "turnback.min.headway=" << sc.MinTurnbackHeadway << "\n";
        output << p << "transfer.opposite=" << (sc.bOppositeTransfer ? 1 : 0) << "\n";
        output << p << "transfer.time=" << sc.TransferTime << "\n";
        output << p << "transfer.maxqueue=" << sc.TransferMaxQueue << "\n";
        output << p << "overtake=" << (sc.bHasOvertaking ? 1 : 0) << "\n";
        output << p << "stabling.tracks=" << sc.StablingTracks << "\n";
        output << p << "platform.count=" << sc.PlatformCount << "\n";
        output << p << "stair.count=" << sc.StairEscalatorCount << "\n";
        output << p << "exit.count=" << sc.ExitCount << "\n";
        output << p << "stop.min.up=" << sc.MinStopTimeUp << "\n";
        output << p << "stop.max.up=" << sc.MaxStopTimeUp << "\n";
        output << p << "stop.time.up=" << sc.StopTimeUp << "\n";
        output << p << "stop.min.down=" << sc.MinStopTimeDown << "\n";
        output << p << "stop.max.down=" << sc.MaxStopTimeDown << "\n";
        output << p << "stop.time.down=" << sc.StopTimeDown << "\n";
        output << p << "flow.base5min=" << sc.BaseFlow5Min << "\n";
        output << p << "flow.unit=" << sc.UnitBoardAlightCount << "\n";
        output << p << "flow.factor=" << sc.HeavyFlowStopDelayFactor << "\n";
        for (int k = 0; k < static_cast<int>(sc.Platforms.size()); ++k)
        {
            const StationPlatformConfig& pc = sc.Platforms[k];
            std::string pp = p + "platform." + Station::IntToString(k) + ".";
            output << pp << "type=" << pc.Type << "\n";
            output << pp << "track=" << pc.TrackID << "\n";
            output << pp << "length=" << pc.EffectiveLength << "\n";
            output << pp << "psd.open=" << pc.PSDOpenTime << "\n";
            output << pp << "psd.close=" << pc.PSDCloseTime << "\n";
            output << pp << "maxwaiting=" << pc.MaxWaitingPassengers << "\n";
        }
    }
    output.close();
    errorMsg.clear();
    return true;
}

// ==================== 从 Line/Station 反构配置（用于参数下发/回放）====================
inline WuDRConfig BuildConfigFromLine(const Line& line, const std::map<int, Station>& stations)
{
    WuDRConfig cfg;
    cfg.LineID = line.LineID;
    cfg.LineName = line.LineName;
    cfg.Remark = line.Remark;
    cfg.TurnbackEnabled = line.GetTurnbackEnabled();
    cfg.MaxOperatingSpeed = line.MaxOperatingSpeed;
    cfg.DesignSpeed = line.DesignSpeed;
    cfg.PeakHeadway = line.PeakHeadway;
    cfg.OffPeakHeadway = line.OffPeakHeadway;
    cfg.OffPeakStartTime = line.OffPeakStartTime;
    cfg.MinTrackingHeadway = line.MinTrackingHeadway;
    cfg.DefaultTurnbackTime = line.DefaultTurnbackTime;
    cfg.DefaultStopTime = line.DefaultStopTime;
    cfg.UpFirstTrainTime = line.UpFirstTrainTime;
    cfg.UpLastTrainTime = line.UpLastTrainTime;
    cfg.DownFirstTrainTime = line.DownFirstTrainTime;
    cfg.DownLastTrainTime = line.DownLastTrainTime;
    cfg.StationCount = line.GetStationCount();
    cfg.PlatformCapacityCondition = 0;
    cfg.Stations.clear();

    for (int i = 0; i < cfg.StationCount; ++i)
    {
        int stationID = line.GetStationIDByIndex(i);
        std::map<int, Station>::const_iterator it = stations.find(stationID);
        if (it == stations.end()) continue;
        const Station& st = it->second;
        StationConfig sc;
        sc.StationID = st.StationID;
        sc.Name = st.StationName;
        sc.Level = static_cast<int>(st.GetStationLevel());
        sc.Longitude = st.GetLongitude();
        sc.Latitude = st.GetLatitude();
        sc.bHasTurnback = st.GetHasTurnbackCondition();
        sc.BaseTurnbackTime = st.GetBaseTurnbackTime();
        sc.bTurnbackTimeDetail = st.bTurnbackTimeDetail;
        sc.TurnbackClearTime = st.TurnbackClearTime;
        sc.TurnbackEnterTime = st.TurnbackEnterTime;
        sc.TurnbackChangeEndTime = st.TurnbackChangeEndTime;
        sc.TurnbackBrakeTestTime = st.TurnbackBrakeTestTime;
        sc.TurnbackExitTime = st.TurnbackExitTime;
        sc.MinTurnbackHeadway = st.MinTurnbackHeadway;
        sc.bOppositeTransfer = st.HasOppositeTransfer();
        sc.TransferTime = st.GetOppositeTransferTime();
        sc.TransferMaxQueue = st.GetOppositeTransferMaxQueue();
        sc.bHasOvertaking = st.GetHasOvertakingCondition();
        sc.StablingTracks = st.GetStablingTrackCount();
        sc.PlatformCount = st.GetPlatformCount();
        sc.StairEscalatorCount = st.GetStairEscalatorCount();
        sc.ExitCount = st.GetExitCoordinateCount();
        sc.MinStopTimeUp = st.UpStopPlan.MinStopTime;
        sc.MaxStopTimeUp = st.UpStopPlan.MaxStopTime;
        sc.StopTimeUp = st.UpStopPlan.GetStandardStopTime(0);
        sc.MinStopTimeDown = st.DownStopPlan.MinStopTime;
        sc.MaxStopTimeDown = st.DownStopPlan.MaxStopTime;
        sc.StopTimeDown = st.DownStopPlan.GetStandardStopTime(0);
        sc.BaseFlow5Min = st.GetBaseFlow5Min();
        sc.UnitBoardAlightCount = st.GetUnitBoardAlightCount();
        sc.HeavyFlowStopDelayFactor = st.GetHeavyFlowStopDelayFactor();
        sc.Platforms.clear();
        for (int p = 0; p < st.GetPlatformCount(); ++p)
        {
            const Platform* platform = st.GetPlatform(p);
            if (platform == nullptr) continue;
            StationPlatformConfig pc;
            pc.PlatformID = platform->PlatformID;
            pc.TrackID = platform->TrackID;
            pc.Type = platform->Type;
            pc.EffectiveLength = platform->EffectiveLength;
            pc.PSDOpenTime = platform->PSDOpenTime;
            pc.PSDCloseTime = platform->PSDCloseTime;
            pc.MaxWaitingPassengers = platform->MaxWaitingPassengers;
            sc.Platforms.push_back(pc);
        }
        cfg.Stations.push_back(sc);
    }
    return cfg;
}

// ==================== 区间对象挂接（区间模块实现 IField 后调用）====================
// 只登记指针，不接管所有权；未挂接时 Line::GetField() 返回 nullptr，各函数自动退化为 ID 引用。
inline void BindFieldObjects(Line& line, const std::map<int, IField*>& fields)
{
    for (std::map<int, IField*>::const_iterator it = fields.begin(); it != fields.end(); ++it)
        line.RegisterField(it->first, it->second);
    DebugLog("列车初始化", "批量挂接区间对象完成：请求="
             + Station::IntToString(static_cast<int>(fields.size()))
             + "，已登记=" + Station::IntToString(line.GetRegisteredFieldCount()));
}

#endif // WUDRCONFIG_H
