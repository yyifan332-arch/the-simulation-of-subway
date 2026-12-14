#ifndef TRAIN_DATA_H
#define TRAIN_DATA_H

// ==================== 列车线路/站台/时刻表数据 ====================
// 从 CSV 读取线路/站台文件与时刻表文件，供 TrainModel.h 生成列车到发事件。
// 时钟口径：仿真秒（t=0 = 仿真开始）；不做绝对时钟/跨日换算。
// 当前约定：站台号连续为 1..N（N = 站台数），与乘客计划表的车站 ID 一致。

#include "../Common/Common.h"

#include <string>
#include <vector>
#include <map>
#include <set>
#include <fstream>
#include <sstream>
#include <algorithm>
#include <cstdlib>
#include <cctype>

// 终端折返停留默认值（时刻表终到站没有出发时刻时，用于销毁事件）
const int TRAIN_TERMINAL_DWELL_DEFAULT = 30;
// 始发站默认停站（时刻表始发站没有到达时刻时，用于让乘客有上车窗口）
const int TRAIN_ORIGIN_DWELL_DEFAULT = 60;
// 停站超时告警阈值（实际出发 > 计划离站 + 该值即告警；不改变停站）
const int TRAIN_DWELL_ALERT_THRESHOLD = 30;
// 缺省线路/站台/时刻表参数（无文件时回退到原模型）
const int TRAIN_DEFAULT_STATION_COUNT = 20;
const int TRAIN_DEFAULT_HEADWAY = 200;
const int TRAIN_DEFAULT_STOP_TIME = 30;
const int TRAIN_DEFAULT_SECTION_TIME = 100;
const int TRAIN_DEFAULT_CAR_COUNT = 4;
const int TRAIN_DEFAULT_CAPACITY = 600;
const int TRAIN_DEFAULT_PLATFORM_CAPACITY = 10000;       // 内置默认模型的站台容量（保持旧基线）
const int TRAIN_IMPORTED_PLATFORM_CAPACITY_DEFAULT = 800; // 导入数据的站台容量默认值

// 站台/线路基础信息（line_test_20.csv 一行）
struct TrainPlatformInfo {
    int PlatformID;         // 站台号（与时刻表/乘客计划表关联）
    int StationSeq;         // 物理站序 1..N
    std::string Name;       // 站台名称
    int Capacity;           // 站台容纳量（人）
    std::string SectionID;  // 上一站到本站的区间 ID（首站为空）
    int DistanceM;          // 上一站到本站的距离（米；首站 0）
    int RunTimeS;           // 上一站到本站的纯运行时分（秒；首站 0）
    int TrackID;            // 股道/站台编号（可选列“股道”；缺省=站台号）
    int TurnbackTrack;      // 折返线/存车线编号（可选列“折返线”；缺省=股道）
    bool IsTerminal;        // 是否折返站
    bool IsStop;            // 是否办客

    TrainPlatformInfo()
        : PlatformID(0), StationSeq(0), Capacity(TRAIN_IMPORTED_PLATFORM_CAPACITY_DEFAULT)
        , DistanceM(0), RunTimeS(0), TrackID(0), TurnbackTrack(-1), IsTerminal(false), IsStop(true) {}
};

// 时刻表中的一个停站（一行 = 车次×车站）
struct TrainServiceStop {
    int StationID;          // 站台号
    int Seq;                // 沿运行方向的站序 1..M
    int Arrive;             // 到达时刻（仿真秒；始发站可等于出发）
    int Depart;             // 出发时刻（仿真秒；终到站 = 到达 + 折返停留）
    bool Pass;              // 1 = 通过不停车

    TrainServiceStop()
        : StationID(0), Seq(0), Arrive(-1), Depart(-1), Pass(false) {}
};

// 一个车次（= 一列实体列车）
struct TrainServiceInfo {
    int ServiceID;          // 车次号
    int Direction;          // 1=上行，-1=下行
    std::string TrainSet;   // 车底号
    std::string TrainType;  // 车型（可选列“车型”，缺省“默认车型”）
    int CarCount;           // 编组辆数
    int Capacity;           // 定员
    double MaxSpeedKmh;     // 最高速度（可选列“最高速度”，缺省 80）
    double Accel;           // 加速度 m/s²（可选列“加速度”，缺省 1.0）
    double Decel;           // 制动率 m/s²（可选列“制动率”，缺省 1.0）
    int TerminusStationID;  // 终到站
    std::vector<TrainServiceStop> Stops;

    TrainServiceInfo()
        : ServiceID(0), Direction(1), TrainType("默认车型")
        , CarCount(TRAIN_DEFAULT_CAR_COUNT), Capacity(TRAIN_DEFAULT_CAPACITY)
        , MaxSpeedKmh(80.0), Accel(1.0), Decel(1.0), TerminusStationID(0) {}
};

// 线路 + 时刻表数据
struct TrainDataConfig {
    bool Attempted;         // 是否已尝试加载（避免每次 Initialize 重复读文件）
    bool Loaded;            // 是否成功加载线路 + 时刻表
    int StationCount;       // 站台数（站台号 1..N）
    std::vector<TrainPlatformInfo> Platforms;                 // 按站序
    std::map<int, TrainPlatformInfo> PlatformByID;            // 站台号 -> 信息
    std::vector<TrainServiceInfo> Services;                   // 全部车次
    std::vector<std::string> Errors;                          // 导入错误（任一即回退）
    std::vector<std::string> Warnings;                        // 导入警告

    TrainDataConfig() : Attempted(false), Loaded(false), StationCount(0) {}

    void Clear()
    {
        Attempted = false;
        Loaded = false;
        StationCount = 0;
        Platforms.clear();
        PlatformByID.clear();
        Services.clear();
        Errors.clear();
        Warnings.clear();
    }
};

// ==================== CSV 工具 ====================
inline std::string TrainDataTrim(const std::string& s)
{
    size_t b = 0, e = s.size();
    while (b < e && std::isspace((unsigned char)s[b])) ++b;
    while (e > b && std::isspace((unsigned char)s[e - 1])) --e;
    return s.substr(b, e - b);
}

inline void TrainDataStripBom(std::string& s)
{
    if (s.size() >= 3 &&
        (unsigned char)s[0] == 0xEF && (unsigned char)s[1] == 0xBB && (unsigned char)s[2] == 0xBF)
        s.erase(0, 3);
}

inline std::vector<std::string> TrainDataSplitCsv(const std::string& line)
{
    std::vector<std::string> out;
    std::string cur;
    bool inQuote = false;
    for (size_t i = 0; i < line.size(); ++i)
    {
        char c = line[i];
        if (inQuote)
        {
            if (c == '"')
            {
                if (i + 1 < line.size() && line[i + 1] == '"') { cur += '"'; ++i; }
                else inQuote = false;
            }
            else cur += c;
        }
        else
        {
            if (c == '"') inQuote = true;
            else if (c == ',') { out.push_back(TrainDataTrim(cur)); cur.clear(); }
            else cur += c;
        }
    }
    out.push_back(TrainDataTrim(cur));
    return out;
}

inline int TrainDataFindColumn(const std::vector<std::string>& header, const std::string& name)
{
    for (size_t i = 0; i < header.size(); ++i)
        if (header[i] == name) return (int)i;
    return -1;
}

inline bool TrainDataParseInt(const std::string& s, int& value)
{
    if (s.empty()) return false;
    char* endPtr = nullptr;
    long v = std::strtol(s.c_str(), &endPtr, 10);
    if (endPtr == s.c_str()) return false;
    while (*endPtr != '\0' && std::isspace((unsigned char)*endPtr)) ++endPtr;
    if (*endPtr != '\0') return false;
    value = (int)v;
    return true;
}

inline bool TrainDataParseDouble(const std::string& s, double& value)
{
    if (s.empty()) return false;
    char* endPtr = nullptr;
    double v = std::strtod(s.c_str(), &endPtr);
    if (endPtr == s.c_str()) return false;
    while (*endPtr != '\0' && std::isspace((unsigned char)*endPtr)) ++endPtr;
    if (*endPtr != '\0') return false;
    value = v;
    return true;
}

inline std::string TrainDataField(const std::vector<std::string>& row, int idx)
{
    if (idx < 0 || idx >= (int)row.size()) return "";
    return row[idx];
}

// ==================== 线路/站台文件 ====================
// 字段：格式版本,站序,站台号,站台名称,站台容量,区间ID,站间距离m,区间运行时分s,是否折返站,是否办客,备注
inline bool LoadTrainLineFile(const std::string& path, TrainDataConfig& data)
{
    std::string resolved = ResolveFilePath(path);
    std::ifstream file(resolved.c_str());
    if (!file.is_open())
    {
        data.Errors.push_back("无法打开线路/站台文件: " + path);
        return false;
    }

    std::string line;
    std::vector<std::string> header;
    int lineNo = 0;
    bool hasHeader = false;

    data.Platforms.clear();
    data.PlatformByID.clear();

    while (std::getline(file, line))
    {
        ++lineNo;
        TrainDataStripBom(line);
        if (lineNo == 1 && TrainDataTrim(line).empty()) continue;
        if (!hasHeader)
        {
            header = TrainDataSplitCsv(line);
            hasHeader = true;
            continue;
        }
        if (TrainDataTrim(line).empty()) continue;

        std::vector<std::string> row = TrainDataSplitCsv(line);
        int cSeq = TrainDataFindColumn(header, "站序");
        int cId = TrainDataFindColumn(header, "站台号");
        int cName = TrainDataFindColumn(header, "站台名称");
        int cCap = TrainDataFindColumn(header, "站台容量");
        int cSec = TrainDataFindColumn(header, "区间ID");
        int cDist = TrainDataFindColumn(header, "站间距离m");
        int cRun = TrainDataFindColumn(header, "区间运行时分s");
        int cTrack = TrainDataFindColumn(header, "股道");
        int cTurnback = TrainDataFindColumn(header, "折返线");
        int cTerm = TrainDataFindColumn(header, "是否折返站");
        int cStop = TrainDataFindColumn(header, "是否办客");

        if (cSeq < 0 || cId < 0 || cCap < 0 || cDist < 0 || cRun < 0)
        {
            data.Errors.push_back("线路文件表头缺少必需列（站序/站台号/站台容量/站间距离m/区间运行时分s）");
            return false;
        }

        TrainPlatformInfo p;
        if (!TrainDataParseInt(TrainDataField(row, cSeq), p.StationSeq) ||
            !TrainDataParseInt(TrainDataField(row, cId), p.PlatformID) ||
            !TrainDataParseInt(TrainDataField(row, cCap), p.Capacity) ||
            !TrainDataParseInt(TrainDataField(row, cDist), p.DistanceM) ||
            !TrainDataParseInt(TrainDataField(row, cRun), p.RunTimeS))
        {
            data.Errors.push_back("线路文件第" + std::to_string(lineNo) + "行：数字字段解析失败");
            continue;
        }
        p.Name = TrainDataField(row, cName);
        p.SectionID = TrainDataField(row, cSec);
        p.TrackID = p.PlatformID;
        int v = 0;
        if (cTrack >= 0 && TrainDataParseInt(TrainDataField(row, cTrack), v)) p.TrackID = v;
        p.TurnbackTrack = p.TrackID;
        if (cTurnback >= 0 && TrainDataParseInt(TrainDataField(row, cTurnback), v)) p.TurnbackTrack = v;
        p.IsTerminal = (TrainDataParseInt(TrainDataField(row, cTerm), v) && v != 0);
        p.IsStop = true;
        if (TrainDataParseInt(TrainDataField(row, cStop), v)) p.IsStop = (v != 0);

        data.Platforms.push_back(p);
    }
    file.close();

    if (!hasHeader || data.Platforms.empty())
    {
        data.Errors.push_back("线路/站台文件为空或没有有效数据: " + path);
        return false;
    }

    std::sort(data.Platforms.begin(), data.Platforms.end(),
              [](const TrainPlatformInfo& a, const TrainPlatformInfo& b) { return a.StationSeq < b.StationSeq; });

    for (size_t i = 0; i < data.Platforms.size(); ++i)
    {
        const TrainPlatformInfo& p = data.Platforms[i];
        if (p.StationSeq != (int)i + 1)
            data.Errors.push_back("线路文件站序不连续：期望 " + std::to_string(i + 1) +
                                  "，实际 " + std::to_string(p.StationSeq));
        if (p.PlatformID <= 0)
            data.Errors.push_back("线路文件站台号必须为正整数（站序 " + std::to_string(p.StationSeq) + "）");
        if (p.Capacity <= 0)
            data.Errors.push_back("站台 " + std::to_string(p.PlatformID) + " 容量必须大于 0");
        if (p.PlatformID != p.StationSeq)
            data.Errors.push_back("当前实现要求站台号与站序一致（站序 " + std::to_string(p.StationSeq) +
                                  "，站台号 " + std::to_string(p.PlatformID) + "）");
        if (p.DistanceM < 0 || p.RunTimeS < 0)
            data.Errors.push_back("站台 " + std::to_string(p.PlatformID) + " 站间距/区间时分不能为负");
        if (data.PlatformByID.find(p.PlatformID) != data.PlatformByID.end())
            data.Errors.push_back("线路文件站台号重复: " + std::to_string(p.PlatformID));
        data.PlatformByID[p.PlatformID] = p;
    }

    data.StationCount = (int)data.Platforms.size();
    return data.Errors.empty();
}

// ==================== 时刻表文件 ====================
// 字段：格式版本,车次,方向,站序,站台号,到达s,出发s,通过,车底,编组辆数,定员,备注
inline bool LoadTrainTimetableFile(const std::string& path, TrainDataConfig& data)
{
    std::string resolved = ResolveFilePath(path);
    std::ifstream file(resolved.c_str());
    if (!file.is_open())
    {
        data.Errors.push_back("无法打开时刻表文件: " + path);
        return false;
    }

    std::string line;
    std::vector<std::string> header;
    int lineNo = 0;
    bool hasHeader = false;
    std::map<int, TrainServiceInfo> byService;

    while (std::getline(file, line))
    {
        ++lineNo;
        TrainDataStripBom(line);
        if (!hasHeader)
        {
            if (TrainDataTrim(line).empty()) continue;
            header = TrainDataSplitCsv(line);
            hasHeader = true;
            continue;
        }
        if (TrainDataTrim(line).empty()) continue;

        std::vector<std::string> row = TrainDataSplitCsv(line);
        int cService = TrainDataFindColumn(header, "车次");
        int cDir = TrainDataFindColumn(header, "方向");
        int cSeq = TrainDataFindColumn(header, "站序");
        int cStation = TrainDataFindColumn(header, "站台号");
        int cArr = TrainDataFindColumn(header, "到达s");
        int cDep = TrainDataFindColumn(header, "出发s");
        int cPass = TrainDataFindColumn(header, "通过");
        int cSet = TrainDataFindColumn(header, "车底");
        int cType = TrainDataFindColumn(header, "车型");
        int cCars = TrainDataFindColumn(header, "编组辆数");
        int cCap = TrainDataFindColumn(header, "定员");
        int cSpeed = TrainDataFindColumn(header, "最高速度");
        int cAccel = TrainDataFindColumn(header, "加速度");
        int cDecel = TrainDataFindColumn(header, "制动率");

        if (cService < 0 || cDir < 0 || cSeq < 0 || cStation < 0 || cArr < 0 || cDep < 0)
        {
            data.Errors.push_back("时刻表表头缺少必需列（车次/方向/站序/站台号/到达s/出发s）");
            return false;
        }

        int serviceID = 0, seq = 0, stationID = 0;
        if (!TrainDataParseInt(TrainDataField(row, cService), serviceID) ||
            !TrainDataParseInt(TrainDataField(row, cSeq), seq) ||
            !TrainDataParseInt(TrainDataField(row, cStation), stationID))
        {
            data.Errors.push_back("时刻表第" + std::to_string(lineNo) + "行：车次/站序/站台号解析失败");
            continue;
        }

        int direction = 0;
        std::string dirText = TrainDataField(row, cDir);
        if (dirText == "上行" || dirText == "1" || dirText == "UP" || dirText == "up") direction = 1;
        else if (dirText == "下行" || dirText == "-1" || dirText == "DOWN" || dirText == "down") direction = -1;
        else
        {
            data.Errors.push_back("时刻表第" + std::to_string(lineNo) + "行：方向必须为 上行/下行");
            continue;
        }

        TrainServiceInfo& svc = byService[serviceID];
        svc.ServiceID = serviceID;
        if (svc.Direction == 1 && svc.Stops.empty()) svc.Direction = direction;
        else if (svc.Direction != direction)
        {
            data.Errors.push_back("车次 " + std::to_string(serviceID) + " 的方向前后不一致");
            continue;
        }

        TrainServiceStop stop;
        stop.Seq = seq;
        stop.StationID = stationID;
        stop.Arrive = -1;
        stop.Depart = -1;
        int v = 0;
        if (TrainDataParseInt(TrainDataField(row, cArr), v)) stop.Arrive = v;
        if (TrainDataParseInt(TrainDataField(row, cDep), v)) stop.Depart = v;
        stop.Pass = (TrainDataParseInt(TrainDataField(row, cPass), v) && v != 0);
        svc.Stops.push_back(stop);

        if (svc.TrainSet.empty()) svc.TrainSet = TrainDataField(row, cSet);
        if (svc.TrainType == "默认车型" && cType >= 0) svc.TrainType = TrainDataField(row, cType);
        if (svc.CarCount == TRAIN_DEFAULT_CAR_COUNT && TrainDataParseInt(TrainDataField(row, cCars), v) && v > 0)
            svc.CarCount = v;
        if (svc.Capacity == TRAIN_DEFAULT_CAPACITY && TrainDataParseInt(TrainDataField(row, cCap), v) && v > 0)
            svc.Capacity = v;
        double dv = 0.0;
        if (cSpeed >= 0 && svc.MaxSpeedKmh == 80.0 && TrainDataParseDouble(TrainDataField(row, cSpeed), dv) && dv > 0)
            svc.MaxSpeedKmh = dv;
        if (cAccel >= 0 && svc.Accel == 1.0 && TrainDataParseDouble(TrainDataField(row, cAccel), dv) && dv > 0)
            svc.Accel = dv;
        if (cDecel >= 0 && svc.Decel == 1.0 && TrainDataParseDouble(TrainDataField(row, cDecel), dv) && dv > 0)
            svc.Decel = dv;
    }
    file.close();

    if (!hasHeader || byService.empty())
    {
        data.Errors.push_back("时刻表文件为空或没有有效车次: " + path);
        return false;
    }

    for (std::map<int, TrainServiceInfo>::iterator it = byService.begin(); it != byService.end(); ++it)
    {
        TrainServiceInfo& svc = it->second;
        std::sort(svc.Stops.begin(), svc.Stops.end(),
                  [](const TrainServiceStop& a, const TrainServiceStop& b) { return a.Seq < b.Seq; });

        if (svc.Stops.size() < 2)
        {
            data.Errors.push_back("车次 " + std::to_string(svc.ServiceID) + " 停站数少于 2");
            continue;
        }
        if (svc.CarCount < 1 || svc.CarCount > COND_TRAIN_CAR_COUNT)
            data.Errors.push_back("车次 " + std::to_string(svc.ServiceID) + " 编组辆数必须在 1.." +
                                  std::to_string(COND_TRAIN_CAR_COUNT));
        if (svc.Capacity <= 0)
            data.Errors.push_back("车次 " + std::to_string(svc.ServiceID) + " 定员必须大于 0");

        int prevDepart = -1;
        for (size_t i = 0; i < svc.Stops.size(); ++i)
        {
            TrainServiceStop& stop = svc.Stops[i];
            if (stop.Seq != (int)i + 1)
                data.Errors.push_back("车次 " + std::to_string(svc.ServiceID) + " 站序不连续");
            if (data.PlatformByID.find(stop.StationID) == data.PlatformByID.end())
                data.Errors.push_back("车次 " + std::to_string(svc.ServiceID) + " 站台号 " +
                                      std::to_string(stop.StationID) + " 在线路文件中不存在");

            if (i == 0)
            {
                if (stop.Depart < 0) stop.Depart = stop.Arrive;
                if (stop.Arrive < 0) stop.Arrive = stop.Depart - TRAIN_ORIGIN_DWELL_DEFAULT;
                if (stop.Arrive < 0) stop.Arrive = 0;
                if (stop.Arrive < 0) data.Errors.push_back("车次 " + std::to_string(svc.ServiceID) + " 始发站缺少时刻");
            }
            else if (i == svc.Stops.size() - 1)
            {
                if (stop.Arrive < 0) stop.Arrive = stop.Depart;
                if (stop.Arrive < 0) data.Errors.push_back("车次 " + std::to_string(svc.ServiceID) + " 终到站缺少到达时刻");
                else if (stop.Depart < 0) stop.Depart = stop.Arrive + TRAIN_TERMINAL_DWELL_DEFAULT;
            }
            else
            {
                if (stop.Arrive < 0 || stop.Depart < 0)
                    data.Errors.push_back("车次 " + std::to_string(svc.ServiceID) + " 第" +
                                          std::to_string(stop.Seq) + "站缺少到发时刻");
            }

            if (stop.Arrive >= 0 && stop.Depart >= 0 && stop.Depart < stop.Arrive)
                data.Errors.push_back("车次 " + std::to_string(svc.ServiceID) + " 第" +
                                      std::to_string(stop.Seq) + "站出发早于到达");
            if (prevDepart >= 0 && stop.Arrive >= 0 && stop.Arrive < prevDepart)
                data.Errors.push_back("车次 " + std::to_string(svc.ServiceID) + " 第" +
                                      std::to_string(stop.Seq) + "站到达早于上一站出发");
            if (stop.Depart >= 0) prevDepart = stop.Depart;
        }

        // 方向与站序一致性
        if (svc.Stops.size() >= 2)
        {
            bool asc = true, desc = true;
            for (size_t i = 1; i < svc.Stops.size(); ++i)
            {
                if (svc.Stops[i].StationID <= svc.Stops[i - 1].StationID) asc = false;
                if (svc.Stops[i].StationID >= svc.Stops[i - 1].StationID) desc = false;
            }
            if (svc.Direction > 0 && !asc)
                data.Errors.push_back("车次 " + std::to_string(svc.ServiceID) + " 为上行但站台号不是递增");
            if (svc.Direction < 0 && !desc)
                data.Errors.push_back("车次 " + std::to_string(svc.ServiceID) + " 为下行但站台号不是递减");
        }

        svc.TerminusStationID = svc.Stops.back().StationID;
        if (svc.TrainSet.empty()) svc.TrainSet = "DEFAULT";
        data.Services.push_back(svc);
    }

    std::sort(data.Services.begin(), data.Services.end(),
              [](const TrainServiceInfo& a, const TrainServiceInfo& b) {
                  int ta = a.Stops.empty() ? 0 : a.Stops.front().Depart;
                  int tb = b.Stops.empty() ? 0 : b.Stops.front().Depart;
                  if (ta != tb) return ta < tb;
                  return a.ServiceID < b.ServiceID;
              });

    // 同方向区间占用检查（双线制式：上下行独立，只查同方向追踪）
    {
        struct SectionUse { int dir; int a; int b; int t0; int t1; int serviceID; };
        std::vector<SectionUse> uses;
        for (size_t s = 0; s < data.Services.size(); ++s)
        {
            const TrainServiceInfo& svc = data.Services[s];
            for (size_t i = 1; i < svc.Stops.size(); ++i)
            {
                const TrainServiceStop& prev = svc.Stops[i - 1];
                const TrainServiceStop& cur = svc.Stops[i];
                if (prev.Depart < 0 || cur.Arrive < 0) continue;
                SectionUse u;
                u.dir = svc.Direction;
                u.a = std::min(prev.StationID, cur.StationID);
                u.b = std::max(prev.StationID, cur.StationID);
                u.t0 = prev.Depart;
                u.t1 = cur.Arrive;
                u.serviceID = svc.ServiceID;
                uses.push_back(u);
            }
        }
        for (size_t i = 0; i < uses.size(); ++i)
        {
            for (size_t j = i + 1; j < uses.size(); ++j)
            {
                if (uses[i].dir != uses[j].dir || uses[i].a != uses[j].a || uses[i].b != uses[j].b) continue;
                if (uses[i].t0 < uses[j].t1 && uses[j].t0 < uses[i].t1)
                {
                    data.Warnings.push_back("同方向区间占用重叠: 车次 " + std::to_string(uses[i].serviceID) +
                                            " 与 " + std::to_string(uses[j].serviceID) +
                                            " 在区间 " + std::to_string(uses[i].a) + "->" +
                                            std::to_string(uses[i].b));
                }
            }
        }
    }

    // 车底交路检查（同一车底的到发站连续、折返不少于 180s）
    {
        std::map<std::string, std::vector<const TrainServiceInfo*> > bySet;
        for (size_t s = 0; s < data.Services.size(); ++s)
        {
            if (!data.Services[s].Stops.empty())
                bySet[data.Services[s].TrainSet].push_back(&data.Services[s]);
        }
        for (std::map<std::string, std::vector<const TrainServiceInfo*> >::iterator it = bySet.begin();
             it != bySet.end(); ++it)
        {
            std::vector<const TrainServiceInfo*>& list = it->second;
            std::sort(list.begin(), list.end(),
                      [](const TrainServiceInfo* a, const TrainServiceInfo* b) {
                          return a->Stops.front().Depart < b->Stops.front().Depart;
                      });
            for (size_t i = 1; i < list.size(); ++i)
            {
                const TrainServiceInfo& prev = *list[i - 1];
                const TrainServiceInfo& cur = *list[i];
                if (prev.Stops.back().StationID != cur.Stops.front().StationID)
                    data.Warnings.push_back("车底 " + it->first + " 交路不连续: 车次 " +
                                            std::to_string(prev.ServiceID) + " 终到站 " +
                                            std::to_string(prev.Stops.back().StationID) + "，下一车次 " +
                                            std::to_string(cur.ServiceID) + " 始发站 " +
                                            std::to_string(cur.Stops.front().StationID));
                if (cur.Stops.front().Depart < prev.Stops.back().Depart + 180)
                    data.Warnings.push_back("车底 " + it->first + " 折返不足 180s: 车次 " +
                                            std::to_string(prev.ServiceID) + " -> " +
                                            std::to_string(cur.ServiceID));
            }
        }
    }

    return data.Errors.empty();
}

// 一次性加载两个文件；任一失败则 Loaded=false（调用方回退到内置默认时刻表）
inline bool LoadTrainDataFiles(const std::string& linePath, const std::string& timetablePath,
                               TrainDataConfig& data, std::string& summary)
{
    data.Clear();
    data.Attempted = true;
    bool ok = LoadTrainLineFile(linePath, data);
    if (ok) ok = LoadTrainTimetableFile(timetablePath, data);
    data.Loaded = ok;
    if (ok)
    {
        summary = "线路/站台 " + std::to_string(data.StationCount) + " 站，" +
                  std::to_string(data.Services.size()) + " 个车次";
    }
    else
    {
        summary = "导入失败（" + std::to_string(data.Errors.size()) + " 个错误）";
    }
    return ok;
}

#endif // TRAIN_DATA_H
