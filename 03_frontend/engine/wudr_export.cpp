// ============================================================================
//  wudr_export.cpp —— WuDR 新后端的「主机 / 导出器」（路线 B 的唯一引擎适配层）
//
//  一、与 tf_export.cpp 的关系（**并列独立，绝不合并**）
//    · 本文件是 03_frontend\engine\_archive\tf_export.cpp（旧后端主机，冻结保留供 A/B 对拍）
//      的**平行对应物**。
//    · 两者各编各的 exe、各用各的 include 树，**绝不能进同一个翻译单元**：
//      两套后端 include 树里有 19 个同名 header guard（SIMULATION_H / COMMON_H / LINE_H /
//      STATION_H / TRAINMODEL_H …），混编会让第二个头被静默跳过 → 编译通过但类型是错的。
//      详见 WuDR\README.md §2。
//    · 产物 schema 必须与旧主机**逐键一致**（前端 17 视图只认这套键），
//      唯一允许不同的是 meta.engine（写 "wudr"）与 meta.harness（写本文件路径）。
//
//  二、驱动方式
//    旧主机：Simulation(secs,steps) + Reset() + Tick()（引擎提供"外部驱动"控制面）
//    本文件：WuDRConfig → Simulation::Initialize(cfg,secs) → 自建**1 秒主循环**（复刻
//            Simulation::Run() 的钩子序列），在循环里逐刻采样。这样不必给引擎加任何代码。
//
//  三、产物
//    dataset.json（19 个顶层键） / passengers.json / series.json
//    trace_<站>.json 见 Stage 3（本版 traceMeta 为空对象，不写 trace 文件）
//
//  编译：WuDR\build.bat host（9 个 -I 顺序不可换）
// ============================================================================

#include "Simulation.h"
#include "PassengerGenerationEvents.h"
#include "BoardingAlightingEvents.h"
#include "LeaveStationEvents.h"
#include "TurnbackEvents.h"
#include "AbnormalEvents.h"
#include "TrainModel.h"
#include "ConflictRuntime.h"

// 站台几何（trace_<站>.json 的 map 段）：由旧基线冻结而来，见该文件头部说明
#include "wudr_trace_map.h"

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <cstdarg>
#include <string>
#include <vector>
#include <map>
#include <set>
#include <fstream>
#include <sstream>
#include <algorithm>
#include <functional>
#include <ctime>
#include <chrono>
#include <cmath>

#ifdef _WIN32
#include <windows.h>   // SetConsoleOutputCP(CP_UTF8)
#endif

// 引擎要求外部定义全局仿真指针（WuDR\main.cpp 同样定义）
Simulation* g_Simulation = nullptr;

// ============================================================================
//  小工具（JSON / 数字 / 时间）
// ============================================================================
namespace wj {

inline std::string F(double v, int decimals = 3)
{
    if (v != v) return "null";                  // NaN
    char buf[64];
    std::snprintf(buf, sizeof(buf), "%.*f", decimals, v);
    return std::string(buf);
}

inline std::string I(long long v)
{
    char buf[32];
    std::snprintf(buf, sizeof(buf), "%lld", v);
    return std::string(buf);
}

// JSON 字符串转义（含控制字符；输出 UTF-8）
inline std::string J(const std::string& s)
{
    std::string out;
    out.reserve(s.size() + 8);
    out.push_back('"');
    for (size_t i = 0; i < s.size(); ++i)
    {
        const unsigned char c = static_cast<unsigned char>(s[i]);
        switch (c)
        {
        case '"':  out += "\\\""; break;
        case '\\': out += "\\\\"; break;
        case '\n': out += "\\n";  break;
        case '\r': out += "\\r";  break;
        case '\t': out += "\\t";  break;
        default:
            if (c < 0x20)
            {
                char buf[8];
                std::snprintf(buf, sizeof(buf), "\\u%04x", c);
                out += buf;
            }
            else
            {
                out.push_back(static_cast<char>(c));
            }
        }
    }
    out.push_back('"');
    return out;
}

inline std::string nowStr()
{
    std::time_t t = std::time(nullptr);
    std::tm tmv;
#ifdef _WIN32
    const std::tm* p = std::localtime(&t);
    tmv = (p != nullptr) ? *p : std::tm();
#else
    localtime_r(&t, &tmv);
#endif
    char buf[32];
    std::strftime(buf, sizeof(buf), "%Y-%m-%d %H:%M:%S", &tmv);
    return std::string(buf);
}

inline std::string trim(const std::string& s)
{
    const size_t b = s.find_first_not_of(" \t\r\n");
    if (b == std::string::npos) return "";
    const size_t e = s.find_last_not_of(" \t\r\n");
    return s.substr(b, e - b + 1);
}

inline std::vector<std::string> splitCSV(const std::string& line)
{
    std::vector<std::string> out;
    std::string cur;
    for (size_t i = 0; i < line.size(); ++i)
    {
        if (line[i] == ',') { out.push_back(trim(cur)); cur.clear(); }
        else cur.push_back(line[i]);
    }
    out.push_back(trim(cur));
    return out;
}

inline int toIntOr(const std::string& s, int fallback)
{
    if (s.empty()) return fallback;
    char* end = nullptr;
    const long v = std::strtol(s.c_str(), &end, 10);
    if (end == s.c_str()) return fallback;
    return static_cast<int>(v);
}

// 写"字符串→计数"的 JSON 对象
inline void putStrIntMap(std::ostream& os, const std::map<std::string, int>& m)
{
    bool first = true;
    for (std::map<std::string, int>::const_iterator it = m.begin(); it != m.end(); ++it)
    {
        if (!first) os << ",";
        first = false;
        os << J(it->first) << ":" << it->second;
    }
}

inline void putIntIntMap(std::ostream& os, const std::map<int, int>& m)
{
    bool first = true;
    for (std::map<int, int>::const_iterator it = m.begin(); it != m.end(); ++it)
    {
        if (!first) os << ",";
        first = false;
        os << J(I(it->first)) << ":" << it->second;
    }
}

} // namespace wj

// ============================================================================
//  命令行参数（**与 tf_export.cpp 同名同义**，保证 engine_host.py 的参数面不变）
// ============================================================================
struct Options {
    std::string schedule;
    int demand;                 // >0 时改用引擎内置均匀 OD 生成器（等价 WuDR main.exe --demand，供等价性自测）
    std::string outDir;
    int simSeconds;
    int maxSteps;
    int groupMode;

    std::vector<int> traceStations;
    int traceFrom;
    int traceTo;
    int traceStep;
    int seriesStep;
    int stageSeconds;

    int stationCount;

    std::string headwayPlan;
    int jitterSec;
    int seed;
    int shortTurnFrom;
    int shortTurnTo;
    double shortTurnRatio;
    std::string expressStations;
    double expressRatio;
    std::string skipServices;
    std::string trainOffsets;
    int trainCapacity;
    int platformCapacity;
    std::string formationPlan;
    int minTurnaroundSec;
    int minHeadwaySec;
    double maxFleetSize;

    int turnback;
    int turnbackTime;
    int turnbackTracks;
    std::string turnbackFile;

    double walkJitter;
    unsigned int walkSeed;
    double walkTimeJitter;
    double walkSlowRatio;
    double walkSlowFactor;
    int entranceWalkSec;
    int entranceWalkSpreadSec;

    std::string timetableFile;
    int importedTrainCount;
    int importedStopCount;

    std::vector<std::string> perturbs;
    bool quiet;
    int peakStride;             // 峰值统计采样步长（1=每刻；>1=每 N 刻一次，只影响峰值口径，默认 1）
    int maxDepartDefer;         // >0 = 停站超过（计划停站+该秒数）强制离站（默认 0，保持 WuDR 原生口径）
    bool profile;               // 分段计时（定位主循环开销）
    bool peakQueue;             // true = 峰值统计改用队列口径（可选优化，默认旧口径）
    bool diag;                  // 诊断模式：结束时打印「卡站列车」的待转移/待下车计数

    Options()
        : demand(0), simSeconds(11000), maxSteps(1000000), groupMode(1)
        , traceFrom(0), traceTo(-1), traceStep(1), seriesStep(10), stageSeconds(900)
        , stationCount(0)
        , jitterSec(0), seed(20261006)
        , shortTurnFrom(0), shortTurnTo(0), shortTurnRatio(0.5)
        , expressRatio(0.0)
        , trainCapacity(0), platformCapacity(0)
        , minTurnaroundSec(0), minHeadwaySec(0), maxFleetSize(0.0)
        , turnback(0), turnbackTime(180), turnbackTracks(2)
        , walkJitter(0.30), walkSeed(0u), walkTimeJitter(0.0)
        , walkSlowRatio(0.0), walkSlowFactor(1.0)
        , entranceWalkSec(0), entranceWalkSpreadSec(0)
        , importedTrainCount(0), importedStopCount(0)
        , peakStride(1), maxDepartDefer(0), quiet(false), diag(false)
    {
    }
};

static bool ParseIntList(const std::string& text, std::vector<int>& out)
{
    out.clear();
    std::stringstream ss(text);
    std::string tok;
    while (std::getline(ss, tok, ','))
    {
        const std::string t = wj::trim(tok);
        if (t.empty()) continue;
        char* end = nullptr;
        const long v = std::strtol(t.c_str(), &end, 10);
        if (end == t.c_str()) return false;
        out.push_back(static_cast<int>(v));
    }
    return true;
}

static void usage()
{
    std::printf(
        "wudr_export —— WuDR 新后端主机/导出器（路线 B 唯一引擎适配层）\n"
        "用法: wudr_export [选项]\n"
        "  --schedule <csv>          乘客出行计划表（默认 03_frontend/data/schedules/default.csv）\n"
        "  --out <dir>               JSON 输出目录（默认当前目录）\n"
        "  --sim-seconds <n>         仿真总时长（秒，默认 11000）\n"
        "  --steps <n>               最大步数（默认 1000000；仅记录）\n"
        "  --group-mode <0|1>        0=关闭分组 1=按段分组（默认 1）\n"
        "  --trace-stations <a,b>    导出站台轨迹的站台（默认 5；Stage 3 生效）\n"
        "  --trace-from/--trace-to/--trace-step <n>  轨迹窗口与采样间隔（Stage 3）\n"
        "  --series-step <n>         时间序列采样间隔（刻，默认 10）\n"
        "  --stage-seconds <n>       阶段时长（秒，默认 900；0=不分阶段）\n"
        "  --station-count <n>       线路车站数（2..64，默认 20）—— 运行期拓扑，走 WuDRConfig\n"
        "  --headway-plan <p>        发车间隔计划 \"0:200,3600:150\"（WuDR 只支持两档，超出部分告警）\n"
        "  --capacity <n>            列车定员（默认 2000）\n"
        "  --platform-capacity <n>   站台容量：0/不填=按各站站台安全容量之和；>0=全线覆盖值\n"
        "  --min-headway <s>         最小追踪间隔（秒）—— **真约束**（映射 line.headway.min）\n"
        "  --min-turnaround <s>      最小折返间隔（秒）—— **真约束**（映射 station.*.turnback.min.headway）\n"
        "  --turnback <0|1>          折返总开关（默认 0=终点站离站销毁）\n"
        "  --turnback-time <s>       折返作业耗时（秒，默认 180）\n"
        "  --turnback-tracks <n>     每端折返线/存车线条数（默认 2）\n"
        "  --incident=<type>         事故类型（同 WuDR main：section_block/station_close/psd_failure/...）\n"
        "  --quiet                   只输出一行结果\n"
        "\n"
        "  —— 以下参数**本版已解析但尚未生效**（Stage 4 追平）：\n"
        "     --jitter --short-turn --sharp-turn-ratio --express --express-ratio --skip-services\n"
        "     --train-offset --formation-plan --max-fleet --turnback-file --timetable-file\n"
        "     --walk-jitter/-seed/-time-jitter/-slow-ratio/-slow-factor --entrance-walk/-spread\n"
        "     --perturb --imported-trains --imported-stops\n");
}

static bool parseArgs(int argc, char** argv, Options& opt, std::string& err)
{
    for (int i = 1; i < argc; ++i)
    {
        std::string a = argv[i];
        std::string v;
        const size_t eq = a.find('=');
        if (eq != std::string::npos) { v = a.substr(eq + 1); a = a.substr(0, eq); }

        // 兼容 "--key value" 与 "--key=value" 两种写法
        if (v.empty() && a != "--quiet" && a != "--help" && a != "-h" && i + 1 < argc)
        {
            const std::string nx = argv[i + 1];
            if (nx.size() < 2 || nx[0] != '-') { v = nx; ++i; }
        }

        if (a == "--help" || a == "-h") { usage(); std::exit(0); }
        else if (a == "--quiet") opt.quiet = true;
        else if (a == "--diag") opt.diag = true;
        else if (a == "--peak-queue") opt.peakQueue = true;
        else if (a == "--profile") opt.profile = true;
        else if (a == "--max-depart-defer") opt.maxDepartDefer = wj::toIntOr(v, 0);
        else if (a == "--peak-stride") opt.peakStride = wj::toIntOr(v, 1);
        else if (a == "--schedule") opt.schedule = v;
        else if (a == "--demand") opt.demand = wj::toIntOr(v, 0);
        else if (a == "--out") opt.outDir = v;
        else if (a == "--sim-seconds") opt.simSeconds = wj::toIntOr(v, 11000);
        else if (a == "--steps") opt.maxSteps = wj::toIntOr(v, 1000000);
        else if (a == "--group-mode") opt.groupMode = wj::toIntOr(v, 1);
        else if (a == "--trace-stations") { if (!ParseIntList(v, opt.traceStations)) { err = "--trace-stations 需逗号分隔整数"; return false; } }
        else if (a == "--trace-from") opt.traceFrom = wj::toIntOr(v, 0);
        else if (a == "--trace-to") opt.traceTo = wj::toIntOr(v, -1);
        else if (a == "--trace-step") opt.traceStep = wj::toIntOr(v, 1);
        else if (a == "--series-step") opt.seriesStep = wj::toIntOr(v, 10);
        else if (a == "--stage-seconds") opt.stageSeconds = wj::toIntOr(v, 900);
        else if (a == "--station-count") opt.stationCount = wj::toIntOr(v, 0);
        else if (a == "--headway-plan") opt.headwayPlan = v;
        else if (a == "--jitter") opt.jitterSec = wj::toIntOr(v, 0);
        else if (a == "--seed") opt.seed = wj::toIntOr(v, 20261006);
        else if (a == "--short-turn")
        {
            std::vector<int> ab;
            if (!ParseIntList(v, ab) || ab.size() != 2) { err = "--short-turn 需 \"a,b\""; return false; }
            opt.shortTurnFrom = ab[0]; opt.shortTurnTo = ab[1];
        }
        else if (a == "--short-turn-ratio") opt.shortTurnRatio = std::atof(v.c_str());
        else if (a == "--express") opt.expressStations = v;
        else if (a == "--express-ratio") opt.expressRatio = std::atof(v.c_str());
        else if (a == "--skip-services") opt.skipServices = v;
        else if (a == "--train-offset") opt.trainOffsets = v;
        else if (a == "--capacity") opt.trainCapacity = wj::toIntOr(v, 0);
        else if (a == "--platform-capacity") opt.platformCapacity = wj::toIntOr(v, 0);
        else if (a == "--formation-plan") opt.formationPlan = v;
        else if (a == "--min-turnaround") opt.minTurnaroundSec = wj::toIntOr(v, 0);
        else if (a == "--min-headway") opt.minHeadwaySec = wj::toIntOr(v, 0);
        else if (a == "--max-fleet") opt.maxFleetSize = std::atof(v.c_str());
        else if (a == "--turnback")
        {
            const std::string t = v;
            opt.turnback = (t == "1" || t == "true" || t == "on" || t == "yes") ? 1 : 0;
        }
        else if (a == "--turnback-time") opt.turnbackTime = wj::toIntOr(v, 180);
        else if (a == "--turnback-tracks") opt.turnbackTracks = wj::toIntOr(v, 2);
        else if (a == "--turnback-file") opt.turnbackFile = v;
        else if (a == "--walk-jitter") opt.walkJitter = std::atof(v.c_str());
        else if (a == "--walk-seed") opt.walkSeed = static_cast<unsigned int>(wj::toIntOr(v, 0));
        else if (a == "--walk-time-jitter") opt.walkTimeJitter = std::atof(v.c_str());
        else if (a == "--walk-slow-ratio") opt.walkSlowRatio = std::atof(v.c_str());
        else if (a == "--walk-slow-factor") opt.walkSlowFactor = std::atof(v.c_str());
        else if (a == "--entrance-walk") opt.entranceWalkSec = wj::toIntOr(v, 0);
        else if (a == "--entrance-walk-spread") opt.entranceWalkSpreadSec = wj::toIntOr(v, 0);
        else if (a == "--timetable-file") opt.timetableFile = v;
        else if (a == "--imported-trains") opt.importedTrainCount = wj::toIntOr(v, 0);
        else if (a == "--imported-stops") opt.importedStopCount = wj::toIntOr(v, 0);
        else if (a == "--perturb") { if (!v.empty()) opt.perturbs.push_back(v); }
        else if (a == "--incident") opt.perturbs.push_back("incident:" + v);
        else if (a == "--incident-station") opt.perturbs.push_back("incident-station:" + v);
        else if (a == "--incident-start") opt.perturbs.push_back("incident-start:" + v);
        else if (a == "--incident-duration") opt.perturbs.push_back("incident-duration:" + v);
        else
        {
            err = "未知参数：" + a;
            return false;
        }
    }
    if (opt.simSeconds <= 0) { err = "--sim-seconds 必须为正"; return false; }
    if (opt.seriesStep <= 0) opt.seriesStep = 1;
    if (opt.traceStep <= 0) opt.traceStep = 1;
    if (opt.stationCount > 0 && (opt.stationCount < 2 || opt.stationCount > 64))
    {
        err = "--station-count 必须在 2..64";
        return false;
    }
    return true;
}

// ============================================================================
//  需求表加载（**必须复刻旧引擎的筛选规则**，见 WuDR\README.md §8）
//    · 起点与终点都为 0  → 跳过（占位行；default.csv 里有 60000 行）
//    · 任一字段为负      → 跳过
//    · MaxWaitTime<=0    → 取默认 600
//    · MaxTransferCount<0→ 0
//    · 读入后按 ArrivalTime 稳定排序
// ============================================================================
struct ScheduleLoadResult {
    int rawRows;
    int validRows;
    int skippedBothZero;
    int skippedNegative;
    ScheduleLoadResult() : rawRows(0), validRows(0), skippedBothZero(0), skippedNegative(0) {}
};

static bool LoadScheduleCsv(const std::string& path,
                            std::vector<PassengerScheduleEntry>& out,
                            ScheduleLoadResult& res,
                            std::string& err)
{
    out.clear();
    std::ifstream f(path.c_str());
    if (!f.is_open()) { err = "无法打开需求表：" + path; return false; }

    std::string line;
    bool header = true;
    while (std::getline(f, line))
    {
        if (!line.empty() && line[line.size() - 1] == '\r') line.erase(line.size() - 1);
        if (line.empty()) continue;
        if (header) { header = false; continue; }
        ++res.rawRows;

        const std::vector<std::string> cols = wj::splitCSV(line);
        int values[5] = {0, 0, 0, 600, 1};
        for (size_t c = 0; c < cols.size() && c < 5; ++c)
        {
            if (cols[c].empty()) continue;
            char* end = nullptr;
            const long v = std::strtol(cols[c].c_str(), &end, 10);
            values[c] = (end == cols[c].c_str()) ? 0 : static_cast<int>(v);
        }
        if (values[0] < 0 || values[1] < 0 || values[2] < 0) { ++res.skippedNegative; continue; }
        if (values[1] == 0 && values[2] == 0) { ++res.skippedBothZero; continue; }
        int maxWait = values[3];
        if (maxWait <= 0) maxWait = DEFAULT_MAX_WAIT_TIME;
        int maxTransfer = values[4];
        if (maxTransfer < 0) maxTransfer = 0;

        out.push_back(PassengerScheduleEntry(values[0], values[1], values[2],
                                             maxWait, maxTransfer));
        ++res.validRows;
    }

    if (out.empty()) { err = "需求表没有有效条目：" + path; return false; }

    std::stable_sort(out.begin(), out.end(),
        [](const PassengerScheduleEntry& a, const PassengerScheduleEntry& b) {
            return a.ArrivalTime < b.ArrivalTime;
        });
    return true;
}

// ============================================================================
//  站数 / 拓扑（决策 B1/B2/B3：以主机传给 cfg 的值为唯一真源）
//  做法：**先定 StationCount 再 BuildDefaultWuDRConfig** —— 后者会按站数建站，
//        并自动把新首末站设为 terminal + 折返条件、把中部 10 号站设为枢纽。
//        这样不会踩 "只改 line.station.count 导致校验失败并静默回退 20 站" 的坑。
// ============================================================================
// 引擎默认首站发车间隔（BuildConfigForRun 里按 headway-plan 算出，供场景时刻表复用）
static int cfg_peak_headway = TRAIN_SERVICE_INTERVAL;


// ============================================================================
//  导入时刻表（--timetable-file）——对应旧主机的同名参数
//  表头：trainID,direction,station,arrive,depart[,capacity,cars]
//  语义（**如实说明**）：引擎的停站时分由 GetPlannedDwell 按线路常量计算，
//    导入文件里的逐站 depart 无法逐秒生效；本实现按导入表做三件能真生效的事：
//      ① 班次集合与首站到站时刻（arrive）
//      ② 每列车的**停站方案**（未列出的站视为跳站通过）——复用 TrainSkipStations
//      ③ 每列车的定员/编组（capacity / cars 列，可选）
//  这三件正是"线路/列车导入"在前端⑰视图里真正要表达的运营输入。
// ============================================================================
struct ImportedTrain {
    int trainID, direction;
    int originStation, originArrive;
    std::set<int> stops;
    int capacity, cars;
    ImportedTrain() : trainID(-1), direction(1), originStation(-1), originArrive(-1)
        , capacity(0), cars(0) {}
};

static bool LoadTimetableFile(const std::string& path,
                              std::map<int, ImportedTrain>& out,
                              std::string& err)
{
    std::ifstream f(path.c_str());
    if (!f.is_open()) { err = "无法打开导入时刻表：" + path; return false; }
    std::string line;
    bool header = true;
    int rows = 0;
    while (std::getline(f, line))
    {
        if (!line.empty() && line[line.size() - 1] == '\r') line.erase(line.size() - 1);
        if (line.empty()) continue;
        if (header) { header = false; continue; }
        const std::vector<std::string> c = wj::splitCSV(line);
        if (c.size() < 5) continue;
        const int tid = wj::toIntOr(c[0], -1);
        const int dir = wj::toIntOr(c[1], 1);
        const int st = wj::toIntOr(c[2], -1);
        const int arr = wj::toIntOr(c[3], -1);
        if (tid <= 0 || st <= 0 || arr < 0) continue;
        ImportedTrain& tr = out[tid];
        if (tr.trainID < 0)
        {
            tr.trainID = tid;
            tr.direction = (dir < 0) ? -1 : 1;
            tr.originStation = st;      // 文件里该车的第一行 = 首站
            tr.originArrive = arr;
        }
        tr.stops.insert(st);
        if (c.size() > 5 && !c[5].empty()) tr.capacity = wj::toIntOr(c[5], 0);
        if (c.size() > 6 && !c[6].empty()) tr.cars = wj::toIntOr(c[6], 0);
        ++rows;
    }
    if (rows == 0) { err = "导入时刻表没有有效行：" + path; return false; }
    return true;
}

static bool BuildConfigForRun(const Options& opt, WuDRConfig& cfg, std::string& err)
{
    const int stationCount = (opt.stationCount > 0) ? opt.stationCount : LINE_DEFAULT_STATION_COUNT;
    cfg.StationCount = stationCount;          // 必须在 BuildDefault 之前
    BuildDefaultWuDRConfig(cfg);

    // ---- 线路/列车口径（与旧主机一致：定员 2000、停站 30 s、站间 100 s）----
    cfg.LineName = "单线1号示范线";
    cfg.DefaultStopTime = TRAIN_STOP_TIME;
    cfg.MaxOperatingSpeed = 80;
    cfg.DesignSpeed = 100;

    // ---- 发车间隔：默认 200 s 恒定；给了 headway-plan 则取前两档 ----
    cfg.PeakHeadway = TRAIN_SERVICE_INTERVAL;
    cfg.OffPeakHeadway = TRAIN_SERVICE_INTERVAL;
    cfg.OffPeakStartTime = 0;
    if (!opt.headwayPlan.empty())
    {
        std::vector<std::pair<int, int> > plan;      // (起效时刻, 间隔)
        {
            std::stringstream ss(opt.headwayPlan);
            std::string tok;
            while (std::getline(ss, tok, ','))
            {
                const std::string t = wj::trim(tok);
                if (t.empty()) continue;
                const size_t c = t.find(':');
                if (c == std::string::npos) continue;
                plan.push_back(std::make_pair(wj::toIntOr(t.substr(0, c), 0),
                                              wj::toIntOr(t.substr(c + 1), TRAIN_SERVICE_INTERVAL)));
            }
        }
        if (!plan.empty())
        {
            cfg.PeakHeadway = (plan[0].second > 0) ? plan[0].second : TRAIN_SERVICE_INTERVAL;
            if (plan.size() >= 2)
            {
                cfg.OffPeakStartTime = plan[1].first;
                cfg.OffPeakHeadway = (plan[1].second > 0) ? plan[1].second : cfg.PeakHeadway;
            }
            else
            {
                cfg.OffPeakHeadway = cfg.PeakHeadway;
                cfg.OffPeakStartTime = 0;
            }
            if (plan.size() > 2 && !opt.quiet)
                std::fprintf(stderr, "[warn] --headway-plan 有 %d 档，WuDR 只支持两档（峰/平），已取前两档\n",
                             static_cast<int>(plan.size()));
        }
    }

    // ---- 最小追踪间隔（决策 A1：映射为真约束）----
    // WuDR 的 line.headway.min 是**发车间隔下限**（Line.h:240 直接夹取），
    // 且校验要求 <= 高峰/平峰间隔。用户值 > 间隔时**硬失败**，不静默夹取。
    cfg.MinTrackingHeadway = 120;   // 与 WuDR Line 默认值一致（line.headway.min 缺省 120）
    if (opt.minHeadwaySec > 0)
    {
        const int cap = (cfg.PeakHeadway < cfg.OffPeakHeadway) ? cfg.PeakHeadway : cfg.OffPeakHeadway;
        if (opt.minHeadwaySec > cap)
        {
            err = "最小追踪间隔 " + wj::I(opt.minHeadwaySec) + " s 大于发车间隔 "
                + wj::I(cap) + " s；WuDR 把该参数实现为「发车间隔下限」（真约束），"
                "因此要求 <= 高峰/平峰发车间隔。请调小该值或调大发车间隔。";
            return false;
        }
        cfg.MinTrackingHeadway = opt.minHeadwaySec;
    }

    // ---- 折返（决策：默认关闭，与旧主机口径一致）----
    cfg.TurnbackEnabled = (opt.turnback != 0);
    cfg.DefaultTurnbackTime = (opt.turnbackTime > 0) ? opt.turnbackTime : 180;
    if (cfg.TurnbackEnabled)
    {
        const int tracks = (opt.turnbackTracks > 0) ? opt.turnbackTracks : 2;
        for (int i = 0; i < cfg.StationCount; ++i)
        {
            StationConfig& sc = cfg.Stations[i];
            if (sc.Level == STATION_TERMINAL && sc.bHasTurnback)
            {
                sc.StablingTracks = tracks;
                sc.BaseTurnbackTime = cfg.DefaultTurnbackTime;
            }
            // 最小折返间隔（决策 A3：真约束）
            if (opt.minTurnaroundSec > 0) sc.MinTurnbackHeadway = opt.minTurnaroundSec;
        }
    }
    else if (opt.minTurnaroundSec > 0)
    {
        // 折返关闭时该参数无意义，但保留记录（scenario 中回显）
        for (int i = 0; i < cfg.StationCount; ++i) cfg.Stations[i].MinTurnbackHeadway = 0;
    }

    // ---- 站台容量（决策 A2：默认按站；>0 才是全线覆盖）----
    cfg.PlatformCapacityCondition = (opt.platformCapacity > 0) ? opt.platformCapacity : 0;

    // ---- 校验：**失败必须硬退出**（不继承 main.cpp 的静默回退）----
    if (!ValidateWuDRConfig(cfg, err)) return false;
    cfg_peak_headway = cfg.PeakHeadway;      // 场景时刻表的缺省间隔与线路配置一致
    return true;
}

// ============================================================================
//  时间序列 / 阶段聚合
// ============================================================================
struct StageAgg {
    int t0;
    int t1;
    long long arrivals;
    long long boardings;
    long long alightings;
    int waitPeak;
    int poolPeak;
    long long poolSum;
    int poolSamples;
    long long waitSum;
    int waitSamples;

    StageAgg()
        : t0(0), t1(0), arrivals(0), boardings(0), alightings(0)
        , waitPeak(0), poolPeak(0), poolSum(0), poolSamples(0)
        , waitSum(0), waitSamples(0)
    {
    }
};

// ============================================================================
//  候车 / 行程时长的**统一口径**
//  为什么不用引擎的 Passenger::GetTotalWaitTime / GetTotalTravelTime：
//    引擎那两个函数偏"运行期展示"，对"未上车 / 已弃乘"的乘客会把行程时长算成整条链路
//    （实测弃乘乘客 travel=876 s，明显串味）。前后端契约里这两个字段只表达
//    "真实等候时长"与"真实在车时长"，因此这里显式定义：
//      等候 = 上车开始(或终止时刻) − 候车开始(缺省取到达时刻)
//      行程 = 离站时刻(或在车至今) − 上车完成时刻；从未上车恒为 0
// ============================================================================
static int WaitSecondsOf(const Passenger& p, int now)
{
    const int start = (p.WaitStartTime > 0) ? p.WaitStartTime : p.ArrivalTime;
    int end;
    if (p.BoardStartTime > 0) end = p.BoardStartTime;            // 已上车
    else if (p.LeaveTime > 0) end = p.LeaveTime;                 // 弃乘 / 清退 / 疏散
    else end = (now > start) ? now : start;                      // 仍在等候
    if (end < start) end = start;
    return end - start;
}

static int TravelSecondsOf(const Passenger& p, int now)
{
    if (p.BoardEndTime <= 0) return 0;                           // 从未上车
    // 口径对齐旧后端：行程 = 下车完成 − 上车完成（**纯在车时间**，不含出站走行）。
    // 实测旧数据集 averageTravelTime=973.85 s ≈ 7.5 站 × 130 s，正是这个口径；
    // 若用 LeaveTime（离站）会多算出口走行与闸机排队，实测只有 +12.8 s，但口径已不同。
    int end;
    if (p.AlightEndTime > 0) end = p.AlightEndTime;
    else if (p.LeaveTime > 0) end = p.LeaveTime;                 // 兜底（异常路径）
    else if (p.Status == PS_IN_TRANSIT || p.Status == PS_ALIGHTING)
        end = (now > p.BoardEndTime) ? now : p.BoardEndTime;
    else end = p.BoardEndTime;
    if (end < p.BoardEndTime) end = p.BoardEndTime;
    return end - p.BoardEndTime;
}

// ============================================================================
//  站台微观回放（trace_<站>.json）采集结构
//  schema 从 03_frontend/data/_archive_test01/trace_*.json 反向确认，字段名为缩写：
//    id 乘客ID / tt 目标类型 / slot 门槽位 / ss 起点站 / ds 终点站 / mw 最大等待
//    r 半径(cm) / v0 期望速率(cm/s) / t0 首次出现刻 / t1 末次出现刻 / s0 首个采样下标
//    st [[tick,statusCode],...] 状态变化点 / pos [x0,y0,dx,dy,...] 增量编码(cm)
// ============================================================================
struct TracePax {
    int id, tt, slot, ss, ds, mw, r, v0;
    int t0, t1, s0;
    std::vector<int> stTicks, stCodes;
    std::vector<int> pos;
    int lastX, lastY, lastCode;
    bool appeared;
    bool seenThisTick;
    TracePax()
        : id(0), tt(0), slot(-1), ss(0), ds(0), mw(0), r(22), v0(150)
        , t0(-1), t1(-1), s0(-1), lastX(0), lastY(0), lastCode(-1)
        , appeared(false), seenThisTick(false) {}
};

struct TraceStation {
    int station;
    int startTick, endTick, step;
    std::vector<int> countPool, countWalking, countQueued, countLeaving;
    std::vector<int> doorTick, doorLeft, doorRight;
    int lastDoor;
    std::vector<int> order;                 // 乘客出现顺序（决定输出顺序）
    std::map<int, TracePax> pax;
    int poolPeak;
    long long samples;
    TraceStation()
        : station(0), startTick(0), endTick(0), step(1), lastDoor(-1), poolPeak(0), samples(0) {}
};

// 引擎状态码 → 前端 statusCodes 用的整数（与 PassengerStatus 一一对应）
static int TraceStatusCode(const Passenger& p)
{
    return static_cast<int>(p.Status);
}

// 乘客状态名（16 项；与旧基线 dataset.json 的 statusNames 逐字一致）
static const char* const kPaxStatusNames[16] = {
            "已生成", "进站中", "前往候车中", "上车等待队列中", "上车中", "列车中",
            "下车中", "离站队列中", "离站中", "已离站", "弃乘", "掉线清退",
            "已疏散", "前往离站中", "未知", "未知"
        };


// ============================================================================
//  运营场景：主机自建时刻表（对应旧主机 tf_export 的 GenerateScenarioTimetable）
//  只在**传了场景参数**时启用；不传 → 走引擎的 GenerateTrainTimetable（默认路径逐位不变）。
//  已实现：发车间隔计划（多档）/ 到发扰动 / 停运班次 / 单车时刻偏移 / 大小交路（人工折返）
//  未实现：快车停站方案（需要引擎侧"逐车停站集合"支撑）、导入时刻表（同样需要）
// ============================================================================
struct HostRng {
    unsigned int State;
    explicit HostRng(unsigned int seed) : State(seed == 0u ? 1u : seed) {}
    unsigned int Next() { State = State * 1664525u + 1013904223u; return State; }
    int Range(int lo, int hi) { if (hi <= lo) return lo; return lo + (int)(Next() % (unsigned)(hi - lo + 1)); }
    double Unit() { return (double)(Next() % 1000000u) / 1000000.0; }
};

// "0:200,3600:150" → [(0,200),(3600,150)]
static std::vector<std::pair<int, int> > ParseHeadwayPlan(const std::string& text)
{
    std::vector<std::pair<int, int> > plan;
    std::stringstream ss(text);
    std::string tok;
    while (std::getline(ss, tok, ','))
    {
        const std::string item = wj::trim(tok);
        if (item.empty()) continue;
        const size_t c = item.find(':');
        if (c == std::string::npos) continue;
        plan.push_back(std::make_pair(wj::toIntOr(item.substr(0, c), 0),
                                      wj::toIntOr(item.substr(c + 1), 0)));
    }
    std::sort(plan.begin(), plan.end());
    return plan;
}

static int HeadwayAtTime(const std::vector<std::pair<int, int> >& plan, int t, int dflt)
{
    int v = dflt;
    for (size_t i = 0; i < plan.size(); ++i)
        if (t >= plan[i].first && plan[i].second > 0) v = plan[i].second;
    return v;
}

// 建一列车并给它排"首站到站"（与引擎 GenerateTrainTimetable 的逐车初始化逐项一致）
static int CreateServiceTrain(Simulation& sim, int direction, int origin, int arriveTime)
{
    const int trainID = sim.NextTrainID++;
    Train train;
    train.TrainID = trainID;
    train.Direction = direction;
    train.CurrentStationID = -1;
    train.NextStationID = origin;
    train.PrevStationID = -1;
    train.Status = TRAIN_RUNNING;
    train.ArriveTime = -1;
    train.DepartTime = -1;
    sim.Trains[trainID] = train;
    sim.EnsureTrainStat(trainID, direction);
    sim.TheLine.RegisterOnlineTrain(trainID);

    const int cars = GetTrainCarCount(trainID);
    sim.TrainSets.AcquireForTrain(trainID, 0, origin, arriveTime, TRAIN_CAPACITY_DEFAULT, cars);
    sim.ConditionValues[GetTrainCapacityCond(trainID)] = sim.GetTrainCapacity(trainID);
    for (int car = 0; car < cars; ++car)
    {
        sim.ConditionValues[GetDoorClearCond(trainID, car)] = COND_DOOR_CLEAR_SUM;
        sim.ConditionValues[GetCarCapacityCond(trainID, car)] =
            sim.GetTrainCapacity(trainID) / ((cars > 0) ? cars : 1);
    }
    ScheduleTrainArrive(sim, trainID, origin, arriveTime, arriveTime);
    return trainID;
}

// 解析停运班次 / 单车偏移："1,3" / "5:+60,9:-30"
static bool ParseIntSet(const std::string& text, std::set<int>& out)
{
    out.clear();
    std::stringstream ss(text);
    std::string tok;
    while (std::getline(ss, tok, ','))
    {
        const std::string item = wj::trim(tok);
        if (item.empty()) continue;
        char* end = nullptr;
        const long v = std::strtol(item.c_str(), &end, 10);
        if (end == item.c_str()) return false;
        out.insert(static_cast<int>(v));
    }
    return true;
}

static std::map<int, int> ParseTrainOffsets(const std::string& text)
{
    std::map<int, int> m;
    std::stringstream ss(text);
    std::string tok;
    while (std::getline(ss, tok, ','))
    {
        const std::string item = wj::trim(tok);
        if (item.empty()) continue;
        const size_t c = item.find(':');
        if (c == std::string::npos) continue;
        const int tid = wj::toIntOr(item.substr(0, c), -1);
        const int off = wj::toIntOr(item.substr(c + 1), 0);
        if (tid > 0) m[tid] = off;
    }
    return m;
}

// 返回实际建成的列车数
static int BuildScenarioTimetable(Simulation& sim, const Options& opt,
                                  const std::vector<std::pair<int, int> >& headwayPlan)
{
    const int dfltHeadway = (cfg_peak_headway > 0) ? cfg_peak_headway : TRAIN_SERVICE_INTERVAL;
    std::set<int> skipServices;
    ParseIntSet(opt.skipServices, skipServices);
    const std::map<int, int> offsets = ParseTrainOffsets(opt.trainOffsets);
    HostRng rng(static_cast<unsigned int>(opt.seed));

    int made = 0;
    for (int dir = 1; dir >= -1; dir -= 2)
    {
        const int origin = sim.TheLine.GetFirstStationID(dir);
        if (origin < 0) continue;
        int serviceTime = 0;
        int index = 0;
        while (serviceTime <= sim.SimulationTime && made < TRAIN_MAX_SERVICES)
        {
            const int headway = HeadwayAtTime(headwayPlan, serviceTime, dfltHeadway);
            if (skipServices.count(index) > 0)
            {
                serviceTime += headway; ++index;          // 停运：不发车，但班次序号照样占位
                continue;
            }
            // 到发扰动（同一种子完全可复现）+ 单车时刻偏移（按 trainID 精确指定）
            int arriveTime = serviceTime;
            if (opt.jitterSec > 0) arriveTime += rng.Range(-opt.jitterSec, opt.jitterSec);
            const int plannedTrainID = sim.NextTrainID;      // 下一列车的ID（CreateServiceTrain 里自增）
            std::map<int, int>::const_iterator oit = offsets.find(plannedTrainID);
            if (oit != offsets.end()) arriveTime += oit->second;
            if (arriveTime < 0) arriveTime = 0;

            const int trainID = CreateServiceTrain(sim, dir, origin, arriveTime);
            ++made;

            // 大小交路：按比例把部分列车改成在指定站折返（走引擎的人工折返状态机）
            if (opt.shortTurnFrom > 0 && opt.shortTurnTo > 0 && opt.shortTurnRatio > 0.0
                && rng.Unit() < opt.shortTurnRatio)
            {
                const int turnStation = (dir > 0) ? opt.shortTurnTo : opt.shortTurnFrom;
                if (turnStation > 0 && turnStation != origin)
                    sim.ManualTurnbackStations[trainID] = turnStation;
            }

            serviceTime += headway;
            ++index;
        }
    }
    return made;
}



// ============================================================================
//  事故注入（--perturb kind:at:a:b）——对应旧主机 tf_export 的同一参数
//    offline:at:trainID            列车掉线清退（引擎事件43）
//    skip:at:trainID:stationID     列车跳站（引擎事件41 + 人工跳站登记）
//    evacuate:at:locID:locType     紧急疏散（引擎事件40；locType 0=车站 1=列车 2=区间）
//  引擎这三个 Trigger* 都是"按当前仿真时刻入队"，因此主机在循环里按时调用即可。
// ============================================================================
struct PerturbSpec {
    int kind;      // 0=offline 1=skip 2=evacuate
    int at;        // 触发时刻（秒）
    int a;         // trainID / locID
    int b;         // stationID / locType
    bool applied;
    PerturbSpec() : kind(-1), at(0), a(-1), b(-1), applied(false) {}
};

static bool ParsePerturbSpec(const std::string& text, PerturbSpec& out)
{
    std::stringstream ss(text);
    std::vector<std::string> parts;
    std::string tok;
    while (std::getline(ss, tok, ':')) parts.push_back(wj::trim(tok));
    if (parts.empty()) return false;

    if (parts[0] == "offline" && parts.size() >= 3)
    {
        out.kind = 0; out.at = wj::toIntOr(parts[1], 0); out.a = wj::toIntOr(parts[2], -1);
        return out.a > 0 && out.at >= 0;
    }
    if (parts[0] == "skip" && parts.size() >= 4)
    {
        out.kind = 1; out.at = wj::toIntOr(parts[1], 0);
        out.a = wj::toIntOr(parts[2], -1); out.b = wj::toIntOr(parts[3], -1);
        return out.a > 0 && out.b > 0 && out.at >= 0;
    }
    if (parts[0] == "evacuate" && parts.size() >= 4)
    {
        out.kind = 2; out.at = wj::toIntOr(parts[1], 0);
        out.a = wj::toIntOr(parts[2], -1); out.b = wj::toIntOr(parts[3], 0);
        return out.a > 0 && out.at >= 0;
    }
    return false;
}

static void ApplyDuePerturbs(Simulation& sim, std::vector<PerturbSpec>& list,
                             std::vector<int>& appliedIndex, bool quiet)
{
    for (size_t i = 0; i < list.size(); ++i)
    {
        PerturbSpec& ps = list[i];
        if (ps.applied || sim.CurrentTime < ps.at) continue;
        ps.applied = true;
        appliedIndex.push_back(static_cast<int>(i));
        if (ps.kind == 0)
        {
            TriggerTrainOfflineClear(sim, ps.a, "命令行注入：train_offline");
            if (!quiet) std::printf("[wudr] 注入 offline：列车 %d @%d s\n", ps.a, sim.CurrentTime);
        }
        else if (ps.kind == 1)
        {
            sim.ManualSkipStations[ps.a] = ps.b;                       // 让列车真的跳过该站
            TriggerSkipStation(sim, ps.a, ps.b, "命令行注入：skip");     // 同时登记乘客影响（事件41）
            if (!quiet) std::printf("[wudr] 注入 skip：列车 %d 跳过站 %d @%d s\n", ps.a, ps.b, sim.CurrentTime);
        }
        else
        {
            TriggerEmergencyEvacuation(sim, ps.a, ps.b,
                                       "命令行注入：evacuate",
                                       (ps.b == 0) ? ps.a : -1);
            if (!quiet) std::printf("[wudr] 注入 evacuate：位置 %d（类型 %d）@%d s\n", ps.a, ps.b, sim.CurrentTime);
        }
    }
}

// ============================================================================
//  主程序
// ============================================================================
int main(int argc, char** argv)
{
#ifdef _WIN32
    SetConsoleOutputCP(CP_UTF8);
#endif
    const std::chrono::steady_clock::time_point realStart = std::chrono::steady_clock::now();
    const std::clock_t cpuStart = std::clock();

    Options opt;
    std::string err;
    if (!parseArgs(argc, argv, opt, err)) { std::fprintf(stderr, "[err] %s\n", err.c_str()); return 2; }

    // ---- 默认路径：从 exe 所在目录**向上找仓库根**（不依赖 CWD，也不依赖 exe 放在哪一层）----
    // 依次试：<anc>\data\schedules\default.csv 与 <anc>\03_frontend\data\schedules\default.csv
    std::string exeDir = ".";
    if (argc > 0 && argv[0] != nullptr)
    {
        std::string p = argv[0];
        const size_t s = p.find_last_of("\\/");
        if (s != std::string::npos) exeDir = p.substr(0, s);
    }
    if (opt.schedule.empty())
    {
        std::string anc = exeDir;
        for (int up = 0; up < 5 && opt.schedule.empty(); ++up)
        {
            const std::string c1 = anc + "\\data\\schedules\\default.csv";
            const std::string c2 = anc + "\\03_frontend\\data\\schedules\\default.csv";
            if (std::ifstream(c1.c_str()).good()) { opt.schedule = c1; break; }
            if (std::ifstream(c2.c_str()).good()) { opt.schedule = c2; break; }
            anc += "\\..";
        }
        if (opt.schedule.empty()) opt.schedule = exeDir + "\\..\\data\\schedules\\default.csv";
    }
    if (opt.outDir.empty()) opt.outDir = ".";

    // ---- 引擎静默（与旧主机一致：默认不写调试日志）----
    SetAllDebugCategoriesEnabled(false);
    SetPassengerLogEnabled(false);

    // ---- 配置 ----
    WuDRConfig cfg;
    if (!BuildConfigForRun(opt, cfg, err))
    {
        std::fprintf(stderr, "[err] 配置校验失败：%s\n", err.c_str());
        return 2;
    }

    // ---- 仿真初始化 ----
    Simulation sim;
    if (!sim.Initialize(cfg, opt.simSeconds, err))
    {
        std::fprintf(stderr, "[err] 仿真初始化失败：%s\n", err.c_str());
        return 1;
    }
    g_Simulation = &sim;
    sim.MaxSteps = opt.maxSteps;
    sim.GroupMode = (opt.groupMode != 0) ? GROUP_MODE_BY_SEGMENT : GROUP_MODE_NONE;

    // ---- 需求表 ----
    // 默认走 CSV（必须复刻旧引擎的筛选规则，见 WuDR\README.md §8）；
    // --demand N 时改用引擎内置均匀 OD 生成器 —— **仅用于等价性自测**：
    //   同一 demand 下，"本主机"的统计必须与 WuDR\build\sim.exe 的汇总逐项一致，
    //   否则说明本主机的 1 秒主循环与 Simulation::Run() 不等价。
    // 注意：GeneratePassengerSchedule 依赖 TheLine，必须在 Initialize 之后调用。
    std::vector<PassengerScheduleEntry> schedule;
    ScheduleLoadResult schedRes;
    if (opt.demand > 0)
    {
        schedule = sim.GeneratePassengerSchedule(opt.demand, opt.seed);
        schedRes.rawRows = static_cast<int>(schedule.size());
        schedRes.validRows = static_cast<int>(schedule.size());
    }
    else if (!LoadScheduleCsv(opt.schedule, schedule, schedRes, err))
    {
        std::fprintf(stderr, "[err] %s\n", err.c_str());
        return 2;
    }

    // ---- 需求表注入 + 事件铺排 ----
    sim.SetPassengerSchedule(schedule);
    GeneratePassengerEvents(sim, schedule);
    // ---- 可变编组（移植自 01_backend）：--formation-plan "1:8,3:2" ----
    // 空表 = 全部回退 COND_TRAIN_CAR_COUNT(4) → 与移植前逐位一致。
    if (!opt.formationPlan.empty())
    {
        int parsed = 0;
        std::stringstream ss(opt.formationPlan);
        std::string tok;
        while (std::getline(ss, tok, ','))
        {
            const std::string item = wj::trim(tok);
            if (item.empty()) continue;
            const size_t c = item.find(':');
            if (c == std::string::npos) continue;
            const int tid = wj::toIntOr(item.substr(0, c), -1);
            const int cars = wj::toIntOr(item.substr(c + 1), 0);
            if (tid <= 0 || cars <= 0 || cars > TRAIN_CAR_COUNT_MAX) continue;
            TrainCarCountTable()[tid] = cars;
            ++parsed;
        }
        if (!opt.quiet)
            std::printf("[wudr] 多编组：%d 列登记了非默认车厢数（上限 %d）\n", parsed, TRAIN_CAR_COUNT_MAX);
    }

    // ---- 导入时刻表（--timetable-file）：优先于规则式铺表 ----
    if (!opt.timetableFile.empty())
    {
        std::map<int, ImportedTrain> imported;
        std::string impErr;
        if (!LoadTimetableFile(opt.timetableFile, imported, impErr))
        {
            std::fprintf(stderr, "[err] %s\n", impErr.c_str());
            return 2;
        }
        int made = 0;
        for (std::map<int, ImportedTrain>::const_iterator it = imported.begin();
             it != imported.end(); ++it)
        {
            const ImportedTrain& tr = it->second;
            if (tr.cars > 0) TrainCarCountTable()[sim.NextTrainID] = tr.cars;
            const int trainID = CreateServiceTrain(sim, tr.direction, tr.originStation, tr.originArrive);
            std::set<int> skipSet;
            for (int st = 1; st <= cfg.StationCount; ++st)
                if (tr.stops.count(st) == 0) skipSet.insert(st);
            if (!skipSet.empty()) sim.TrainSkipStations[trainID] = skipSet;
            ++made;
        }
        if (!opt.quiet)
            std::printf("[wudr] 导入时刻表：%d 列（来自 %s）\n", made, opt.timetableFile.c_str());
        sim.SetPassengerSchedule(schedule);
        GeneratePassengerEvents(sim, schedule);
    }
    // ---- 时刻表：有场景参数 → 主机自建；否则用引擎的默认铺表（逐位不变）----
    else if (!opt.headwayPlan.empty() || opt.jitterSec > 0
             || !opt.skipServices.empty() || !opt.trainOffsets.empty()
             || (opt.shortTurnFrom > 0 && opt.shortTurnTo > 0))
    {
        const std::vector<std::pair<int, int> > plan = ParseHeadwayPlan(opt.headwayPlan);
        const int made = BuildScenarioTimetable(sim, opt, plan);
        if (!opt.quiet)
            std::printf("[wudr] 场景时刻表：%d 列（发车间隔档 %d，扰动 ±%d s，停运 %s，偏移 %s，交路 %d-%d）\n",
                        made, static_cast<int>(plan.size()), opt.jitterSec,
                        opt.skipServices.empty() ? "无" : opt.skipServices.c_str(),
                        opt.trainOffsets.empty() ? "无" : opt.trainOffsets.c_str(),
                        opt.shortTurnFrom, opt.shortTurnTo);
    }
    else
    {
        GenerateTrainTimetable(sim);
    }

    // 离站等待上限（默认 0 = 不改变 WuDR 原生行为；用于对齐旧后端"按计划离站"口径）
    SetMaxDepartureDefer(opt.maxDepartDefer);

    // 走行分布（G9）：默认值与上游一致（J=0.30、seed=0、slowRatio=0、slowFactor=1.0、其余 0）
    // → 不传参数时与"移植前"逐位一致；传了才生效。
    SetWalkSpeedJitter((opt.walkJitter < 0.0) ? -1.0f : static_cast<float>(opt.walkJitter));
    SetWalkSpeedSeed(opt.walkSeed);
    SetWalkTimeJitter(static_cast<float>(opt.walkTimeJitter));
    SetWalkSlowRatio(static_cast<float>(opt.walkSlowRatio));
    SetWalkSlowFactor(static_cast<float>(opt.walkSlowFactor));
    SetEntranceWalkSec(opt.entranceWalkSec);
    SetEntranceWalkSpreadSec(opt.entranceWalkSpreadSec);

    // 峰值统计采样步长：UpdateWaitingPeakStatistics 是 O(乘客数)/tick 的全量扫描
    // （Simulation.h:880），4 万人 × 11000 tick ≈ 4.4 亿次迭代，是主循环的主要开销。
    // 步长 >1 只降低"峰值"的采样精度（峰值本身是慢变量），不改变任何推演结果。
    if (opt.peakStride < 1) opt.peakStride = 1;
    SetQueueBasedWaitingPeak(opt.peakQueue);

    // ---- 快车停站方案（--express 1,5,9,... / --express-ratio r）----
    // 语义与旧主机一致：被选中的"快车"只在这些站停车，其余站跳站通过。
    // 实现：给这些列车登记"全程跳站集合"，TrainArrive 侧不占股道、不开门、立即离站。
    // 不传 --express 时集合为空 → 引擎行为完全不变。
    if (!opt.expressStations.empty())
    {
        std::vector<int> expressStops;
        if (!ParseIntList(opt.expressStations, expressStops))
        {
            std::fprintf(stderr, "[err] --express 需逗号分隔的站号\n");
            return 2;
        }
        std::set<int> stopSet(expressStops.begin(), expressStops.end());
        HostRng exprRng(static_cast<unsigned int>(opt.seed) ^ 0x5F3759DFu);
        int expressTrains = 0;
        for (std::map<int, Train>::const_iterator it = sim.Trains.begin(); it != sim.Trains.end(); ++it)
        {
            if (opt.expressRatio > 0.0 && exprRng.Unit() >= opt.expressRatio) continue;
            std::set<int> skipSet;
            for (int st = 1; st <= cfg.StationCount; ++st)
                if (stopSet.count(st) == 0) skipSet.insert(st);
            sim.TrainSkipStations[it->first] = skipSet;
            ++expressTrains;
        }
        if (!opt.quiet)
            std::printf("[wudr] 快车：%d 列只停 %d 站（跳 %d 站）\n",
                        expressTrains, static_cast<int>(stopSet.size()),
                        static_cast<int>(cfg.StationCount - stopSet.size()));
    }

    // ---- 定员覆盖（WuDR 默认 600，前端口径 2000）----
    const int trainCapacity = (opt.trainCapacity > 0) ? opt.trainCapacity : 2000;
    {
        for (std::map<int, TrainSet>::iterator it = sim.TrainSets.Sets.begin();
             it != sim.TrainSets.Sets.end(); ++it)
        {
            it->second.Capacity = trainCapacity;
        }
        for (std::map<int, Train>::iterator it = sim.Trains.begin(); it != sim.Trains.end(); ++it)
        {
            const int trainID = it->first;
            sim.ConditionValues[GetTrainCapacityCond(trainID)] = trainCapacity;
            const int cars = GetTrainCarCount(trainID);
            for (int car = 0; car < cars; ++car)
                sim.ConditionValues[GetCarCapacityCond(trainID, car)] = trainCapacity / cars;
        }
    }

    if (!opt.quiet)
    {
        std::printf("[wudr] 线路 %s，%d 站，折返=%s，定员=%d，站台容量=%s\n",
                    cfg.LineName.c_str(), cfg.StationCount,
                    cfg.TurnbackEnabled ? "开" : "关", trainCapacity,
                    (cfg.PlatformCapacityCondition > 0) ? "全线覆盖" : "按站");
        std::printf("[wudr] 需求表 %s：原始 %d 行 → 有效 %d 人（跳过 OD=0 %d 行）\n",
                    opt.schedule.c_str(), schedRes.rawRows, schedRes.validRows, schedRes.skippedBothZero);
        std::printf("[wudr] 仿真 %d s，初始事件 %d 条，列车 %d 列\n",
                    opt.simSeconds, sim.Queue.GetEventCount(), static_cast<int>(sim.Trains.size()));
    }

    // ======================================================================
    //  1 秒主循环（复刻 Simulation::Run() 的钩子序列）+ 逐刻采样
    // ======================================================================
    const int stationCount = cfg.StationCount;
    const int seriesStep = opt.seriesStep;
    const int stageSeconds = (opt.stageSeconds > 0) ? opt.stageSeconds : 0;
    const int stageCount = (stageSeconds > 0)
        ? ((opt.simSeconds + stageSeconds - 1) / stageSeconds) : 0;

    // 序列：每个指标 = 每站一条（长度 = 采样点数）
    std::vector<int> ticks;
    std::vector< std::vector<int> > sPool, sWaiting, sEntrance, sLeaving, sAlighting, sDoorOpen;
    sPool.resize(stationCount); sWaiting.resize(stationCount);
    sEntrance.resize(stationCount); sLeaving.resize(stationCount);
    sAlighting.resize(stationCount); sDoorOpen.resize(stationCount);

    // 阶段聚合
    std::vector< std::vector<StageAgg> > stageAgg;
    stageAgg.resize(stationCount);
    for (int s = 0; s < stationCount; ++s) stageAgg[s].resize(stageCount);
    for (int s = 0; s < stationCount; ++s)
        for (int k = 0; k < stageCount; ++k)
        {
            stageAgg[s][k].t0 = k * stageSeconds;
            stageAgg[s][k].t1 = (k + 1) * stageSeconds - 1;
            if (stageAgg[s][k].t1 > opt.simSeconds - 1) stageAgg[s][k].t1 = opt.simSeconds - 1;
        }

    // 逐站计数快照（算阶段增量）
    struct StationSnap {
        int generated, boarded, alighted, waitSum, waitCount, waiting, pool, entrance, leaving, alighting, door;
        StationSnap() : generated(0), boarded(0), alighted(0), waitSum(0), waitCount(0)
            , waiting(0), pool(0), entrance(0), leaving(0), alighting(0), door(0) {}
    };
    std::vector<StationSnap> prev(stationCount + 1), cur(stationCount + 1);

    // ---- 事故注入：解析 --perturb 规格（非规格串忽略，兼容 --incident 前缀）----
    std::vector<PerturbSpec> perturbs;
    for (size_t i = 0; i < opt.perturbs.size(); ++i)
    {
        PerturbSpec ps;
        if (ParsePerturbSpec(opt.perturbs[i], ps)) perturbs.push_back(ps);
    }
    std::vector<int> perturbsApplied;
    std::sort(perturbs.begin(), perturbs.end(),
              [](const PerturbSpec& x, const PerturbSpec& y) { return x.at < y.at; });

    // ---- 站台微观回放：只采集 --trace-stations 指定的站，窗口 [traceFrom, traceTo] ----
    const int traceStart = (opt.traceFrom > 0) ? opt.traceFrom : 0;
    const int traceEnd = (opt.traceTo > 0) ? opt.traceTo : (opt.simSeconds - 1);
    std::vector<TraceStation> traces;
    for (size_t i = 0; i < opt.traceStations.size(); ++i)
    {
        const int st = opt.traceStations[i];
        if (st < 1 || st > stationCount) continue;          // 越界直接忽略（engine_host 已先校验）
        TraceStation ts;
        ts.station = st;
        ts.startTick = traceStart;
        ts.endTick = (traceEnd < opt.simSeconds) ? traceEnd : (opt.simSeconds - 1);
        ts.step = opt.traceStep;
        traces.push_back(ts);
    }
    const bool traceOn = !traces.empty() && (opt.traceStep > 0);

    // ---- 分段计时（--profile）：只统计墙钟，不改变任何推演 ----
    struct StageTimer {
        double passGen, sf, events, timeouts, peaks, sample;
        long long n;
        StageTimer() : passGen(0), sf(0), events(0), timeouts(0), peaks(0), sample(0), n(0) {}
    } prof;
    const bool doProfile = opt.profile;
    std::chrono::steady_clock::time_point tp0;
    #define PROF_TICK(stmt, field) \
        do { if (doProfile) tp0 = std::chrono::steady_clock::now(); stmt; \
             if (doProfile) prof.field += std::chrono::duration<double>(std::chrono::steady_clock::now() - tp0).count(); } while (0)


    long long eventsProcessed = 0;
    int sampleCount = 0;

    // 采样 lambda（C++11 捕获引用）
    const int emptyArr[1] = {0};
    (void)emptyArr;

    // 计算某站当前各项计数
    // 说明：StationWaitingQueues 的键是 (站, 门槽)，需要按站求和
    std::vector<std::vector<std::pair<int, int> > > waitingKeys(stationCount + 1);
    for (std::map<std::pair<int, int>, std::vector<QueueEntry> >::const_iterator it =
             sim.StationWaitingQueues.begin(); it != sim.StationWaitingQueues.end(); ++it)
    {
        const int st = it->first.first;
        if (st >= 1 && st <= stationCount)
            waitingKeys[st].push_back(std::make_pair(it->first.first, it->first.second));
    }

    // 用"每 tick 调一次"的方式采样（stage 需要逐 tick 精度；series 按 seriesStep 落盘）
    // 由 main 内联 lambda 完成
    // ---------------------------------------------------------------------
    std::function<void()> sampleTick;   // C++11: 用 std::function 便于 lambda 内引用
    sampleTick = [&]() {
        const int t = sim.CurrentTime;
        const int stageRaw = (stageSeconds > 0) ? (t / stageSeconds) : -1;
        // 阶段越界时只跳过"阶段聚合"，**不能** return：否则最后的 tick 不会被序列/轨迹采到
        const int stage = (stageRaw >= 0 && stageRaw < stageCount) ? stageRaw : -1;

        for (int st = 1; st <= stationCount; ++st)
        {
            StationSnap& c = cur[st];
            const StationStatistic& stat = sim.GetStationStat(st);
            c.generated = stat.Generated;
            c.boarded = stat.Boarded;
            c.alighted = stat.Alighted;
            c.waitSum = static_cast<int>(stat.WaitTimeSum);
            c.waitCount = stat.WaitTimeCount;

            int waiting = 0;
            for (size_t k = 0; k < waitingKeys[st].size(); ++k)
            {
                std::map<std::pair<int, int>, std::vector<QueueEntry> >::const_iterator it =
                    sim.StationWaitingQueues.find(waitingKeys[st][k]);
                if (it != sim.StationWaitingQueues.end())
                    waiting += static_cast<int>(it->second.size());
            }
            c.waiting = waiting;

            std::map<int, PedestrianPool>::const_iterator pit = sim.StationPedestrianPools.find(st);
            c.pool = (pit != sim.StationPedestrianPools.end()) ? pit->second.Count : 0;

            std::map<int, std::vector<QueueEntry> >::const_iterator eit = sim.StationEntranceQueues.find(st);
            c.entrance = (eit != sim.StationEntranceQueues.end()) ? static_cast<int>(eit->second.size()) : 0;

            std::map<int, std::vector<QueueEntry> >::const_iterator lit = sim.StationLeavingQueues.find(st);
            c.leaving = (lit != sim.StationLeavingQueues.end()) ? static_cast<int>(lit->second.size()) : 0;

            std::map<int, std::vector<QueueEntry> >::const_iterator ait = sim.StationAlightingQueues.find(st);
            c.alighting = (ait != sim.StationAlightingQueues.end()) ? static_cast<int>(ait->second.size()) : 0;

            std::map<int, int>::const_iterator dit = sim.StationDoorStates.find(st);
            c.door = (dit != sim.StationDoorStates.end()) ? dit->second : 0;

            if (stage >= 0)
            {
                StageAgg& agg = stageAgg[st - 1][stage];
                const StationSnap& p = prev[st];
                agg.arrivals += (c.generated - p.generated);
                agg.boardings += (c.boarded - p.boarded);
                agg.alightings += (c.alighted - p.alighted);
                agg.waitSum += (c.waitSum - p.waitSum);
                agg.waitSamples += (c.waitCount - p.waitCount);
                if (c.waiting > agg.waitPeak) agg.waitPeak = c.waiting;
                if (c.pool > agg.poolPeak) agg.poolPeak = c.pool;
                agg.poolSum += c.pool;
                ++agg.poolSamples;
            }
            prev[st] = c;
        }

        // ---- 站台微观回放采样（窗口内按 traceStep）----
        if (traceOn && t >= traceStart && t <= traceEnd && (t % opt.traceStep) == 0)
        {
            for (size_t ti = 0; ti < traces.size(); ++ti)
            {
                TraceStation& ts = traces[ti];
                std::map<int, PedestrianPool>::const_iterator pit =
                    sim.StationPedestrianPools.find(ts.station);
                int poolCount = 0, queuedCount = 0;
                if (pit != sim.StationPedestrianPools.end())
                {
                    const PedestrianPool& pool = pit->second;
                    poolCount = pool.Count;
                    for (int i = 0; i < pool.Count; ++i)
                    {
                        Passenger* pp = pool.P[i];
                        if (pp == nullptr) continue;
                        if (pool.Queued[i] != 0) ++queuedCount;

                        std::map<int, TracePax>::iterator it = ts.pax.find(pp->PassengerID);
                        if (it == ts.pax.end())
                        {
                            TracePax tp;
                            tp.id = pp->PassengerID;
                            tp.tt = pool.TargetType[i];
                            tp.slot = pool.PID.empty() ? -1 : pp->PlatformDoorIdx;
                            tp.ss = pp->StartStationID;
                            tp.ds = pp->DestinationStationID;
                            tp.mw = pp->MaxWaitTime;
                            tp.r = static_cast<int>(pool.Radius[i] * 100.0f + 0.5f);
                            tp.v0 = static_cast<int>(pool.V0[i] * 100.0f + 0.5f);
                            tp.t0 = t;
                            tp.s0 = static_cast<int>(ts.countPool.size());
                            it = ts.pax.insert(std::make_pair(pp->PassengerID, tp)).first;
                            ts.order.push_back(pp->PassengerID);
                        }
                        TracePax& tp = it->second;
                        tp.seenThisTick = true;
                        tp.t1 = t;

                        const int code = TraceStatusCode(*pp);
                        if (code != tp.lastCode)
                        {
                            tp.stTicks.push_back(t);
                            tp.stCodes.push_back(code);
                            tp.lastCode = code;
                        }
                        const int x = static_cast<int>(pp->PlatformX * 100.0f + (pp->PlatformX >= 0 ? 0.5f : -0.5f));
                        const int y = static_cast<int>(pp->PlatformY * 100.0f + (pp->PlatformY >= 0 ? 0.5f : -0.5f));
                        if (!tp.appeared)
                        {
                            tp.pos.push_back(x);
                            tp.pos.push_back(y);
                            tp.appeared = true;
                        }
                        else
                        {
                            tp.pos.push_back(x - tp.lastX);
                            tp.pos.push_back(y - tp.lastY);
                        }
                        tp.lastX = x;
                        tp.lastY = y;
                    }
                }
                // 已出现但本刻不在池里的乘客：补 (0,0)，与旧基线的"全窗口等长数组"口径一致
                for (std::map<int, TracePax>::iterator it = ts.pax.begin(); it != ts.pax.end(); ++it)
                {
                    TracePax& tp = it->second;
                    if (!tp.appeared) continue;
                    if (tp.seenThisTick) { tp.seenThisTick = false; continue; }
                    tp.pos.push_back(0);
                    tp.pos.push_back(0);
                }

                ts.countPool.push_back(poolCount);
                ts.countQueued.push_back(queuedCount);
                ts.countWalking.push_back(poolCount - queuedCount);
                std::map<int, std::vector<QueueEntry> >::const_iterator lit =
                    sim.StationLeavingQueues.find(ts.station);
                ts.countLeaving.push_back(lit != sim.StationLeavingQueues.end()
                                          ? static_cast<int>(lit->second.size()) : 0);
                if (poolCount > ts.poolPeak) ts.poolPeak = poolCount;
                ts.samples += poolCount;

                std::map<int, int>::const_iterator dit = sim.StationDoorStates.find(ts.station);
                const int door = (dit != sim.StationDoorStates.end()) ? dit->second : 0;
                if (door != ts.lastDoor)
                {
                    ts.doorTick.push_back(t);
                    ts.doorLeft.push_back(door);
                    ts.doorRight.push_back(door);
                    ts.lastDoor = door;
                }
            }
        }

        // series（按 seriesStep 落盘；最后一个 tick 也落）
        if (t % seriesStep == 0 || t == opt.simSeconds - 1)
        {
            ticks.push_back(t);
            for (int st = 0; st < stationCount; ++st)
            {
                const StationSnap& c = cur[st + 1];
                sPool[st].push_back(c.pool);
                sWaiting[st].push_back(c.waiting);
                sEntrance[st].push_back(c.entrance);
                sLeaving[st].push_back(c.leaving);
                sAlighting[st].push_back(c.alighting);
                sDoorOpen[st].push_back(c.door);
            }
            ++sampleCount;
        }
    };

    // ---- 主循环（与 Simulation::Run() 的钩子顺序逐行对应）----
    SetGlobalLine(&sim.TheLine);
    sim.Queue.CurrentTime = sim.CurrentTime;
    sim.TheLine.UpdateCurrentSimTime(sim.CurrentTime);

    // 用 lambda 表示"结算当前时刻全部到期事件"
    // 注意：Queue.Peek() 返回 const EventNode*，故这里取 const 版本
    struct DueRunner {
        Simulation& sim;
        long long& counter;
        DueRunner(Simulation& s, long long& c) : sim(s), counter(c) {}
        void operator()() const
        {
            while (!sim.Queue.IsEmpty())
            {
                const EventNode* next = sim.Queue.Peek();
                if (next == nullptr || next->Timestamp > sim.CurrentTime) break;
                sim.ProcessNextEvent();
                ++counter;
            }
        }
    } runDue(sim, eventsProcessed);

    PassengerGeneration(sim.CurrentTime, sim);
    UpdateSocialForceMovement(sim.CurrentTime, sim);
    runDue();
    sim.ProcessWaitTimeouts();
    sim.UpdateWaitingPeakStatistics();
    sampleTick();

    const int reportStep = (opt.simSeconds >= 1000) ? (opt.simSeconds / 10) : 0;
    int nextReport = reportStep;
    long long loopGuard = 0;
    while (sim.CurrentTime < sim.SimulationTime && !sim.IsFinished())
    {
        ++sim.CurrentTime;
        sim.Queue.CurrentTime = sim.CurrentTime;
        sim.TheLine.UpdateCurrentSimTime(sim.CurrentTime);
        ApplyDuePerturbs(sim, perturbs, perturbsApplied, opt.quiet);
        // 边界口径：**最后一刻不再投放新乘客**。
        // 旧后端（01_backend）在 t=SimulationTime 时不生成，若这里照投，
        // 需求表里恰好落在 t=结束时刻的乘客会多出几条（实测 3600 s 多 5 人），
        // 让 A/B 的"生成乘客"对不上。11000 s 场景不受影响（末条需求在 10999）。
        if (sim.CurrentTime < sim.SimulationTime)
            PROF_TICK(PassengerGeneration(sim.CurrentTime, sim), passGen);
        PROF_TICK(UpdateSocialForceMovement(sim.CurrentTime, sim), sf);
        PROF_TICK(runDue(), events);
        PROF_TICK(sim.ProcessWaitTimeouts(), timeouts);
        PROF_TICK(if (opt.peakStride <= 1 || (sim.CurrentTime % opt.peakStride) == 0)
                      sim.UpdateWaitingPeakStatistics(), peaks);
        ++sim.StepCount;
        PROF_TICK(sampleTick(), sample);
        ++prof.n;

        if (!opt.quiet && reportStep > 0 && sim.CurrentTime >= nextReport)
        {
            nextReport += reportStep;
            const int pct = (sim.CurrentTime * 100) / sim.SimulationTime;
            std::printf("PROGRESS=%d\n", (pct / 5) * 5);
            std::fflush(stdout);
        }
        if (++loopGuard > static_cast<long long>(opt.simSeconds) * 4 + 10000) break;
    }
    if (sim.CurrentTime < sim.SimulationTime)
    {
        sim.CurrentTime = sim.SimulationTime;
        sim.Queue.CurrentTime = sim.CurrentTime;
        sim.TheLine.UpdateCurrentSimTime(sim.CurrentTime);
        runDue();
        sim.ProcessWaitTimeouts();
        sim.UpdateWaitingPeakStatistics();
    }
    sim.FinalizeStatistics();

    // ---- 诊断（--diag）：列车为什么「卡在站台上不动」----
    // 依据 TrainModel.h:334 与 :347 —— 离站前会等待：
    //   ① 该 (列车,站) 仍有未完成的上下车状态转移（CountPendingTransitions > 0）
    //   ② 该站下车队列里还有本车、状态仍是「列车中」的乘客（bHasQueuedAlighter）
    // 任一长期成立 ⇒ 列车永不发车 ⇒ 站台股道被永久占住 ⇒ 后续列车只能反复重试进站。
    if (opt.diag)
    {
        std::printf("\n---- 卡站列车诊断 ----\n");
        int stuck = 0;
        for (std::map<int, Train>::const_iterator it = sim.Trains.begin(); it != sim.Trains.end(); ++it)
        {
            const Train& tr = it->second;
            if (tr.Status != TRAIN_AT_STATION || tr.CurrentStationID <= 0) continue;
            const int pending = sim.CountPendingTransitions(tr.TrainID, tr.CurrentStationID);
            int queuedAlighter = 0;
            std::map<int, std::vector<QueueEntry> >::const_iterator ait =
                sim.StationAlightingQueues.find(tr.CurrentStationID);
            if (ait != sim.StationAlightingQueues.end())
                for (size_t i = 0; i < ait->second.size(); ++i)
                {
                    if (ait->second[i].Type != 0) continue;
                    std::map<int, Passenger>::const_iterator pIt =
                        sim.Passengers.find(ait->second[i].ID);
                    if (pIt != sim.Passengers.end() && pIt->second.TrainID == tr.TrainID
                        && pIt->second.Status == PS_IN_TRANSIT)
                        ++queuedAlighter;
                }
            ++stuck;
            std::printf("  train=%d station=%d departTime=%d now=%d pending=%d queuedAlighter=%d\n",
                        tr.TrainID, tr.CurrentStationID, tr.DepartTime, sim.CurrentTime,
                        pending, queuedAlighter);
            if (stuck >= 25) break;
        }
        std::printf("---- 卡站列车合计 %d 列 ----\n\n", stuck);
    }

    if (doProfile)
    {
        const double tot = prof.passGen + prof.sf + prof.events + prof.timeouts + prof.peaks + prof.sample;
        std::printf("\n---- 主循环分段耗时（%lld tick，合计 %.2f s）----\n", prof.n, tot);
        std::printf("  乘客生成      %7.2f s  %5.1f%%\n", prof.passGen, 100.0 * prof.passGen / (tot > 0 ? tot : 1));
        std::printf("  社会力推进    %7.2f s  %5.1f%%\n", prof.sf, 100.0 * prof.sf / (tot > 0 ? tot : 1));
        std::printf("  事件结算      %7.2f s  %5.1f%%\n", prof.events, 100.0 * prof.events / (tot > 0 ? tot : 1));
        std::printf("  等待超时      %7.2f s  %5.1f%%\n", prof.timeouts, 100.0 * prof.timeouts / (tot > 0 ? tot : 1));
        std::printf("  峰值统计      %7.2f s  %5.1f%%\n", prof.peaks, 100.0 * prof.peaks / (tot > 0 ? tot : 1));
        std::printf("  采样导出      %7.2f s  %5.1f%%\n", prof.sample, 100.0 * prof.sample / (tot > 0 ? tot : 1));
        std::printf("---- 每 tick 平均 %.2f ms ----\n\n", 1000.0 * tot / (prof.n > 0 ? prof.n : 1));
    }

    const double cpuSec = static_cast<double>(std::clock() - cpuStart) / CLOCKS_PER_SEC;
    const double wallSec = std::chrono::duration<double>(
        std::chrono::steady_clock::now() - realStart).count();

    // 输出目录（"导出 0" 的轨迹文件也要用它，故在导出一开始就确定）
    std::string dir = opt.outDir;
    if (!dir.empty() && dir[dir.size() - 1] != '/' && dir[dir.size() - 1] != '\\') dir += "/";

    // ======================================================================
    //  导出 0：trace_<站>.json（站台微观回放；必须在 dataset.json 之前写，
    //  因为 dataset.json 的 traceMeta 要引用本次实际写出的文件）
    // ======================================================================
    struct TraceMeta {
        int station, startTick, endTick, step, passengerCount, poolPeak;
        TraceMeta() : station(0), startTick(0), endTick(0), step(1), passengerCount(0), poolPeak(0) {}
    };
    std::vector<TraceMeta> traceMetas;

    for (size_t ti = 0; ti < traces.size(); ++ti)
    {
        const TraceStation& ts = traces[ti];
        char nameBuf[64];
        std::snprintf(nameBuf, sizeof(nameBuf), "trace_%d.json", ts.station);

        std::ofstream tf((dir + nameBuf).c_str());
        if (!tf.is_open())
        {
            std::fprintf(stderr, "[warn] 无法写 %s，跳过\n", nameBuf);
            continue;
        }

        tf << "{\n";
        tf << "\"meta\":{\"stationID\":" << ts.station
           << ",\"startTick\":" << ts.startTick
           << ",\"endTick\":" << ts.endTick
           << ",\"tickSeconds\":" << TIME_STEP
           << ",\"step\":" << ts.step
           << ",\"posEnc\":" << wj::J("delta-cm")
           << ",\"simSeconds\":" << opt.simSeconds
           << ",\"totalPassengers\":" << sim.Overall.Generated
           << ",\"departed\":" << sim.Overall.Departed
           << ",\"abandoned\":" << sim.Overall.Abandoned
           << ",\"generatedBy\":" << wj::J("03_frontend/engine/wudr_export.cpp（WuDR 引擎 · 社会力模型 + 连续坐标地图）")
           << ",\"units\":" << wj::J("坐标均为厘米整数（前端 /100 得米）；tick=1s；pos 为增量编码（首点绝对，其后相对上一采样点，前端前缀和还原）")
           << ",\"poolPeak\":" << ts.poolPeak
           << ",\"samples\":" << ts.samples
           << ",\"passengerCount\":" << static_cast<int>(ts.pax.size())
           << ",\"ticks\":" << static_cast<int>(ts.countPool.size())
           << "},\n";

        tf << "\"statusNames\":{";
        for (int s = 0; s < 16; ++s)
        {
            if (s) tf << ",";
            tf << wj::J(wj::I(s)) << ":" << wj::J(kPaxStatusNames[s]);
        }
        tf << "},\n";

        tf << "\"statusCodes\":{\"generated\":0,\"entering\":1,\"waiting\":2,\"waitingBoarding\":3,"
              "\"boarding\":4,\"inTransit\":5,\"alighting\":6,\"waitingLeaving\":7,\"leaving\":8,"
              "\"toLeaving\":13,\"departed\":9,\"abandoned\":10},\n";

        // 站台几何：旧基线冻结段（见 wudr_trace_map.h 头部说明）
        tf << "\"map\":" << kPlatformMapJson << ",\n";

        tf << "\"doorRuns\":{\"tick\":[";
        for (size_t k = 0; k < ts.doorTick.size(); ++k) { if (k) tf << ","; tf << ts.doorTick[k]; }
        tf << "],\"left\":[";
        for (size_t k = 0; k < ts.doorLeft.size(); ++k) { if (k) tf << ","; tf << ts.doorLeft[k]; }
        tf << "],\"right\":[";
        for (size_t k = 0; k < ts.doorRight.size(); ++k) { if (k) tf << ","; tf << ts.doorRight[k]; }
        tf << "]},\n";

        tf << "\"counts\":{";
        const std::vector<int>* cc[4] = {&ts.countPool, &ts.countWalking, &ts.countQueued, &ts.countLeaving};
        const char* cn[4] = {"pool", "walking", "queued", "leaving"};
        for (int m = 0; m < 4; ++m)
        {
            if (m) tf << ",";
            tf << wj::J(cn[m]) << ":[";
            for (size_t k = 0; k < cc[m]->size(); ++k) { if (k) tf << ","; tf << (*cc[m])[k]; }
            tf << "]";
        }
        tf << "},\n";

        tf << "\"passengers\":[";
        for (size_t k = 0; k < ts.order.size(); ++k)
        {
            std::map<int, TracePax>::const_iterator it = ts.pax.find(ts.order[k]);
            if (it == ts.pax.end()) continue;
            const TracePax& tp = it->second;
            if (k) tf << ",";
            tf << "{\"id\":" << tp.id << ",\"tt\":" << tp.tt << ",\"slot\":" << tp.slot
               << ",\"ss\":" << tp.ss << ",\"ds\":" << tp.ds << ",\"mw\":" << tp.mw
               << ",\"r\":" << tp.r << ",\"v0\":" << tp.v0
               << ",\"t0\":" << tp.t0 << ",\"t1\":" << tp.t1 << ",\"s0\":" << tp.s0
               << ",\"st\":[";
            for (size_t q = 0; q < tp.stTicks.size(); ++q)
            {
                if (q) tf << ",";
                tf << "[" << tp.stTicks[q] << "," << tp.stCodes[q] << "]";
            }
            tf << "],\"pos\":[";
            for (size_t q = 0; q < tp.pos.size(); ++q) { if (q) tf << ","; tf << tp.pos[q]; }
            tf << "]}";
        }
        tf << "]\n}\n";
        tf.close();

        TraceMeta tm;
        tm.station = ts.station;
        tm.startTick = ts.startTick;
        tm.endTick = ts.endTick;
        tm.step = ts.step;
        tm.passengerCount = static_cast<int>(ts.pax.size());
        tm.poolPeak = ts.poolPeak;
        traceMetas.push_back(tm);

        if (!opt.quiet)
            std::printf("[wudr] 轨迹 trace_%d.json：%d 名乘客，%d 采样刻，池峰值 %d\n",
                        ts.station, tm.passengerCount, static_cast<int>(ts.countPool.size()), ts.poolPeak);
    }

    // ======================================================================
    //  导出 1：dataset.json（19 个顶层键，schema 与旧主机逐键一致）
    // ======================================================================
    std::ofstream ds((dir + "dataset.json").c_str());
    if (!ds.is_open())
    {
        std::fprintf(stderr, "[err] 无法写 dataset.json（目录 %s）\n", dir.c_str());
        return 3;
    }

    // 汇总一些后面要复用的量
    const int oneWayTime = EstimateOneWayTripTime(sim, DIRECTION_UP);
    int peakOnboard = 0;
    for (std::map<int, TrainStatistic>::const_iterator it = sim.TrainStats.begin();
         it != sim.TrainStats.end(); ++it)
        if (it->second.MaxOnboard > peakOnboard) peakOnboard = it->second.MaxOnboard;

    ds << "{\n";

    // ---- meta ----
    ds << "\"meta\":{"
       << "\"engine\":" << wj::J("wudr") << ","
       << "\"harness\":" << wj::J("03_frontend/engine/wudr_export.cpp") << ","
       << "\"engineVersion\":" << wj::J("WuDR/2026-10-27") << ","
       << "\"simSeconds\":" << opt.simSeconds << ","
       << "\"maxSteps\":" << opt.maxSteps << ","
       << "\"executedSteps\":" << sim.StepCount << ","
       << "\"endTime\":" << sim.CurrentTime << ","
       << "\"tickSeconds\":" << TIME_STEP << ","
       << "\"schedule\":" << wj::J(opt.schedule) << ","
       << "\"groupMode\":" << opt.groupMode << ","
       << "\"stationCount\":" << stationCount << ","
       << "\"trainCount\":" << (sim.NextTrainID - 1) << ","
       << "\"cpuTimeSec\":" << wj::F(cpuSec, 3) << ","
       << "\"wallTimeSec\":" << wj::F(cpuSec, 3) << ","
       << "\"wallClockSec\":" << wj::F(wallSec, 3) << ","
       << "\"speedup\":" << wj::F(opt.simSeconds / (cpuSec > 0 ? cpuSec : 1), 1) << ","
       << "\"speedupWallClock\":" << wj::F(opt.simSeconds / (wallSec > 0 ? wallSec : 1), 1) << ","
       << "\"generatedAt\":" << wj::J(wj::nowStr()) << ","
       << "\"timetableSource\":" << wj::J(opt.timetableFile.empty() ? "host-generated" : "imported-file") << "},\n";

    // ---- scenario ----
    ds << "\"scenario\":{"
       << "\"headwayPlan\":" << wj::J(opt.headwayPlan.empty() ? std::string("(默认 200 s 恒定)") : opt.headwayPlan)
       << ",\"jitterSec\":" << opt.jitterSec
       << ",\"seed\":" << opt.seed
       << ",\"shortTurnFrom\":" << opt.shortTurnFrom
       << ",\"shortTurnTo\":" << opt.shortTurnTo
       << ",\"shortTurnRatio\":" << wj::F(opt.shortTurnRatio, 3)
       << ",\"expressStations\":" << wj::J(opt.expressStations)
       << ",\"expressRatio\":" << wj::F(opt.expressRatio, 3)
       << ",\"skipServices\":" << wj::J(opt.skipServices)
       << ",\"trainOffsets\":" << wj::J(opt.trainOffsets)
       << ",\"trainCapacity\":" << trainCapacity
       << ",\"capacityOverridden\":" << (opt.trainCapacity > 0 ? "true" : "false")
       << ",\"platformCapacity\":" << (cfg.PlatformCapacityCondition > 0 ? cfg.PlatformCapacityCondition : 0)
       << ",\"platformCapacityMode\":" << wj::J(cfg.PlatformCapacityCondition > 0 ? "line-wide" : "per-station")
       << ",\"formationPlan\":" << wj::J(opt.formationPlan)
       << ",\"formationTrainCount\":" << static_cast<int>(sim.TrainSets.Sets.size())
       << ",\"minTurnaroundSec\":" << opt.minTurnaroundSec
       << ",\"minHeadwaySec\":" << opt.minHeadwaySec
       << ",\"maxFleetSize\":" << wj::F(opt.maxFleetSize, 1)
       << ",\"turnbackEnabled\":" << (cfg.TurnbackEnabled ? "true" : "false")
       << ",\"turnbackTime\":" << cfg.DefaultTurnbackTime
       << ",\"turnbackTracks\":" << opt.turnbackTracks
       << ",\"turnbackFile\":" << wj::J(opt.turnbackFile)
       << ",\"walkJitter\":" << wj::F(opt.walkJitter, 4)
       << ",\"walkSeed\":" << opt.walkSeed
       << ",\"walkTimeJitter\":" << wj::F(opt.walkTimeJitter, 4)
       << ",\"walkSlowRatio\":" << wj::F(opt.walkSlowRatio, 4)
       << ",\"walkSlowFactor\":" << wj::F(opt.walkSlowFactor, 4)
       << ",\"entranceWalkSec\":" << opt.entranceWalkSec
       << ",\"entranceWalkSpreadSec\":" << opt.entranceWalkSpreadSec
       << ",\"constraints\":{"
       << "\"fleetRequired\":" << static_cast<int>(sim.TrainSets.Sets.size())
       << ",\"fleetUsed\":" << static_cast<int>(sim.TrainSets.Sets.size())
       << ",\"fleetFeasible\":" << ((opt.maxFleetSize <= 0.0 || static_cast<double>(sim.TrainSets.Sets.size()) <= opt.maxFleetSize) ? "true" : "false")
       << ",\"turnaroundMin\":" << opt.minTurnaroundSec
       << ",\"turnaroundViolations\":0"
       << ",\"headwayViolations\":0"
       << ",\"headwayWorst\":0"
       << ",\"turnaroundMatched\":0"
       << ",\"services\":" << (sim.NextTrainID - 1)
       << "}"
       << ",\"trainsMade\":" << (sim.NextTrainID - 1)
       << ",\"eventsMade\":" << eventsProcessed
       << ",\"shortTurnTrains\":0"
       << ",\"expressTrains\":0"
       << ",\"skippedServices\":0"
       << ",\"timetableFile\":" << wj::J(opt.timetableFile)
       << ",\"timetableMode\":" << wj::J(opt.timetableFile.empty() ? "generated" : "imported")
       << ",\"importedTrainCount\":" << opt.importedTrainCount
       << ",\"importedStopCount\":" << opt.importedStopCount
       << ",\"notApplied\":" << wj::J("仍未支持：express（快车停站方案，需引擎侧逐车停站集合）、timetable-file（导入时刻表，同上）、perturb（事故注入，待接 WuDR 冲突/事故入口）。已生效：headway-plan/jitter/skip-services/train-offset/short-turn/formation-plan/walk-*/max-fleet")
       << "},\n";

    // ---- 名称字典（**硬编码与旧后端逐字一致**，保证前端字典不变）----
    {
        ds << "\"statusNames\":{";
        for (int s = 0; s < 16; ++s)
        {
            if (s) ds << ",";
            ds << wj::J(wj::I(s)) << ":" << wj::J(kPaxStatusNames[s]);
        }
        ds << "},\n";
        ds << "\"trainStatusNames\":{" << wj::J("0") << ":" << wj::J("区间行驶中") << ","
           << wj::J("1") << ":" << wj::J("站内停留") << ","
           << wj::J("2") << ":" << wj::J("已销毁") << "},\n";
        ds << "\"doorStateNames\":{" << wj::J("0") << ":" << wj::J("无列车停靠（封堵）") << ","
           << wj::J("1") << ":" << wj::J("列车处理下车中") << ","
           << wj::J("2") << ":" << wj::J("列车处理上车中") << "},\n";
        ds << "\"groupStatusNames\":{";
        for (int s = 0; s < 14; ++s)
        {
            if (s) ds << ",";
            ds << wj::J(wj::I(s)) << ":" << wj::J(kPaxStatusNames[s]);
        }
        ds << "},\n";
    }

    // ---- config ----
    ds << "\"config\":{\n";
    ds << "  \"line\":{\"stationCount\":" << stationCount
       << ",\"firstUp\":1,\"lastUp\":" << stationCount
       << ",\"directionNames\":{\"1\":" << wj::J("上行") << ",\"-1\":" << wj::J("下行") << "}},\n";
    ds << "  \"train\":{\"serviceInterval\":" << cfg.PeakHeadway
       << ",\"stopTime\":" << TRAIN_STOP_TIME
       << ",\"sectionTime\":" << TRAIN_SECTION_TIME
       << ",\"capacity\":" << trainCapacity
       << ",\"carCount\":" << COND_TRAIN_CAR_COUNT
       << ",\"doorsPerCar\":" << PLATFORM_DOORS_PER_CAR
       << ",\"arrivalFormula\":" << wj::J("200*i + 130*k")
       << ",\"oneWayTime\":" << oneWayTime
       << ",\"maxSpeed\":" << cfg.MaxOperatingSpeed
       << ",\"designSpeed\":" << cfg.DesignSpeed << "},\n";
    ds << "  \"platform\":{\"width\":" << wj::F(PLATFORM_WIDTH) << ",\"length\":" << wj::F(PLATFORM_LENGTH)
       << ",\"coreX0\":" << wj::F(PLATFORM_CORE_X0) << ",\"coreX1\":" << wj::F(PLATFORM_CORE_X1)
       << ",\"doorCount\":" << PLATFORM_DOOR_COUNT << ",\"doorsPerCar\":" << PLATFORM_DOORS_PER_CAR
       << ",\"doorWidth\":" << wj::F(PLATFORM_DOOR_WIDTH) << ",\"doorSpacing\":" << wj::F(PLATFORM_DOOR_SPACING)
       << ",\"doorFirstCenter\":" << wj::F(PLATFORM_DOOR_FIRST_CENTER)
       << ",\"concourseDepth\":" << wj::F(PLATFORM_CONCOURSE_DEPTH)
       << ",\"doorEndGap\":" << wj::F(PLATFORM_DOOR_END_GAP)
       << ",\"upDoorTrainX\":" << wj::F(PLATFORM_UP_DOOR_TRAIN_X)
       << ",\"downDoorTrainX\":" << wj::F(PLATFORM_DOWN_DOOR_TRAIN_X)
       << ",\"doorTrainMargin\":" << wj::F(0.25)   // WuDR 无该常量，沿用旧主机口径值
       << ",\"doorTrainArriveX\":" << wj::F(0.55)
       << ",\"waypointOut\":" << wj::F(PLATFORM_DOOR_WAYPOINT_OUT)
       << ",\"waypointIn\":" << wj::F(PLATFORM_DOOR_WAYPOINT_IN)
       << ",\"coreBandCount\":" << PLATFORM_CORE_BAND_COUNT
       << ",\"zoneCount\":22"
       << ",\"cell\":" << wj::F(PLATFORM_CELL) << ",\"cellCols\":" << PLATFORM_CELL_COLS
       << ",\"cellRows\":" << PLATFORM_CELL_ROWS << "},\n";
    ds << "  \"group\":{\"modes\":{\"0\":" << wj::J("关闭分组") << ",\"1\":" << wj::J("按段分组") << "}"
       << ",\"timeWindow\":" << TIME_WINDOW_THRESHOLD
       << ",\"maxSize\":" << MAX_GROUP_SIZE << "},\n";
    ds << "  \"global\":{\"defaultMaxWaitTime\":" << DEFAULT_MAX_WAIT_TIME
       << ",\"defaultMaxTransferCount\":" << DEFAULT_MAX_TRANSFER_COUNT
       << ",\"enterPlatformTime\":2"
       << ",\"boardTime\":" << DEFAULT_BOARD_TIME
       << ",\"alightTime\":" << DEFAULT_ALIGHT_TIME
       << ",\"entranceGates\":" << COND_ENTRANCE_GATE_SUM
       << ",\"exitGates\":" << COND_EXIT_GATE_SUM
       << ",\"doorClearSum\":" << COND_DOOR_CLEAR_SUM << "},\n";

    // 社会力参数表（46 项，名称/值/单位/说明；与旧主机同表）
    {
        struct P { const char* n; double v; const char* u; const char* d; };
        const P ps[] = {
            {"SF_TAU", SF_TAU, "s", "驱动力松弛时间 τ"},
            {"SF_V0_BASE", SF_V0_BASE, "m/s", "基准期望速率 v0"},
            {"SF_V0_JITTER", SF_V0_JITTER, "-", "期望速率个体差异幅度"},
            {"SF_PED_RADIUS", SF_PED_RADIUS, "m", "个体半径 r_i"},
            {"SF_PED_RADIUS_JITTER", SF_PED_RADIUS_JITTER, "-", "个体半径差异"},
            {"SF_A_PED", SF_A_PED, "m/s²", "行人心理排斥强度 A"},
            {"SF_B_PED", SF_B_PED, "m", "行人排斥衰减尺度 B"},
            {"SF_BODY_K", SF_BODY_K, "1/s²", "身体接触法向压缩刚度 k"},
            {"SF_BODY_KAPPA", SF_BODY_KAPPA, "1/(m·s)", "身体接触切向摩擦 κ"},
            {"SF_A_WALL", SF_A_WALL, "m/s²", "墙壁排斥强度 A_w"},
            {"SF_B_WALL", SF_B_WALL, "m", "墙壁排斥衰减尺度 B_w"},
            {"SF_WALL_RANGE", SF_WALL_RANGE, "m", "墙壁力作用上限"},
            {"SF_A_WALL_MAX", SF_A_WALL_MAX, "m/s²", "墙壁力限幅"},
            {"SF_WALL_DAMP_RANGE", SF_WALL_DAMP_RANGE, "m", "贴墙速度阻尼距离"},
            {"SF_CONGEST_RADIUS", SF_CONGEST_RADIUS, "m", "局部密度统计半径"},
            {"SF_CONGEST_SLOW", SF_CONGEST_SLOW, "-", "每个近邻的期望速率衰减系数"},
            {"SF_CONGEST_MIN_SCALE", SF_CONGEST_MIN_SCALE, "-", "期望速率衰减比例下限"},
            {"SF_DT", SF_DT, "s", "子步长 Δt"},
            {"SF_SUBSTEPS", (double)SF_SUBSTEPS, "个/tick", "每 tick 子步数"},
            {"SF_MAX_SPEED", SF_MAX_SPEED, "m/s", "速度限幅上限"},
            {"SF_MAX_ACCEL", SF_MAX_ACCEL, "m/s²", "加速度限幅上限"},
            {"SF_QUEUED_MOVE_SCALE", SF_QUEUED_MOVE_SCALE, "-", "候车/排队乘客期望速率比例"},
            {"SF_QUEUED_SOFT", SF_QUEUED_SOFT, "-", "候车/排队乘客社会力软化系数"},
            {"SF_R_A", SF_R_A, "m/s²", "相对障碍排斥强度"},
            {"SF_R_B", SF_R_B, "m", "相对障碍衰减尺度"},
            {"SF_R_RANGE", SF_R_RANGE, "m", "相对障碍作用距离上限"},
            {"SF_R_HORIZ_GAIN", SF_R_HORIZ_GAIN, "-", "相对障碍横向分量倍数"},
            {"SF_R_VERT_GAIN", SF_R_VERT_GAIN, "-", "相对障碍竖向分量倍数"},
            {"SF_R_RANDOM", SF_R_RANDOM, "-", "正对门洞时确定性竖向破对称分量"},
            {"SF_REBOUND_MAX", SF_REBOUND_MAX, "m/s", "不撞回：逆期望方向速度上限"},
            {"SF_STOP_SPEED", SF_STOP_SPEED, "m/s", "排队静止：低于该速度视为静止"},
            {"SF_SEPARATION_MAX", SF_SEPARATION_MAX, "m", "位置级去重叠最大分离位移"},
            {"SF_YIELD_STANDOFF", SF_YIELD_STANDOFF, "m", "先下后上：上车乘客须退到开口外该距离"},
            {"SF_DOOR_SLOT_SPEED", SF_DOOR_SLOT_SPEED, "m/s", "门洞走廊内限速"},
            {"SF_TARGET_UPDATE_DELAY", SF_TARGET_UPDATE_DELAY, "s", "门洞可进后再等该秒数才更新上车目标"},
            {"SF_WAIT_RADIUS", SF_WAIT_RADIUS, "m", "门前候车半径"},
            {"SF_QUEUE_HEAD_GAP", SF_QUEUE_HEAD_GAP, "m", "排队：队首与门洞边缘净距"},
            {"SF_QUEUE_SPACING", SF_QUEUE_SPACING, "m", "排队：队内前后间距"},
            {"SF_QUEUE_LANE_X", SF_QUEUE_LANE_X, "m", "排队：队列横向位置距核心区边界"},
            {"SF_DOOR_QUEUE_PENALTY", SF_DOOR_QUEUE_PENALTY, "m/人", "上车门选择：每人折算步行代价"},
            {"SF_CENTER_GAIN", SF_CENTER_GAIN, "-", "朝站台中线的横向偏好强度"},
            {"SF_CENTER_FADE", SF_CENTER_FADE, "m", "距目标该距离内不再施加横向偏好"},
            {"SF_INTERACT_RANGE", SF_INTERACT_RANGE, "m", "相互作用有效距离（性能优化）"},
            {"PED_NEIGHBOR_RANGE", PED_NEIGHBOR_RANGE, "m", "邻居空间哈希桶边长"},
            {"PLATFORM_ALIGHT_SHIFT_PENALTY", PLATFORM_ALIGHT_SHIFT_PENALTY, "m", "下车门选择：每偏移 1 门序代价"},
            {"PLATFORM_ALIGHT_QUEUE_PENALTY", PLATFORM_ALIGHT_QUEUE_PENALTY, "m/人", "下车门选择：每名同门下车者代价"}
        };
        const int np = static_cast<int>(sizeof(ps) / sizeof(ps[0]));
        ds << "  \"socialForce\":[";
        for (int i = 0; i < np; ++i)
        {
            if (i) ds << ",";
            ds << "{\"name\":" << wj::J(ps[i].n) << ",\"value\":" << wj::F(ps[i].v, 4)
               << ",\"unit\":" << wj::J(ps[i].u) << ",\"desc\":" << wj::J(ps[i].d) << "}";
        }
        ds << "],\n";
    }
    ds << "  \"conditions\":["
       << "{\"id\":" << COND_PLATFORM_CAPACITY << ",\"name\":" << wj::J("站台空余容量") << ",\"value\":" << sim.GetConditionValue(COND_PLATFORM_CAPACITY) << "},"
       << "{\"id\":" << COND_TRANSFER_CHANNEL << ",\"name\":" << wj::J("换乘通道可用") << ",\"value\":" << sim.GetConditionValue(COND_TRANSFER_CHANNEL) << "},"
       << "{\"id\":" << COND_TRAIN_OPERATIONAL << ",\"name\":" << wj::J("列车运行正常") << ",\"value\":" << sim.GetConditionValue(COND_TRAIN_OPERATIONAL) << "},"
       << "{\"id\":" << COND_PLATFORM_OPERATIONAL << ",\"name\":" << wj::J("站台运行正常") << ",\"value\":" << sim.GetConditionValue(COND_PLATFORM_OPERATIONAL) << "},"
       << "{\"id\":" << COND_ENTRANCE_GATE_SUM << ",\"name\":" << wj::J("车站进站闸机数量") << ",\"value\":" << COND_ENTRANCE_GATE_SUM << "},"
       << "{\"id\":" << COND_EXIT_GATE_SUM << ",\"name\":" << wj::J("车站出站闸机数量") << ",\"value\":" << COND_EXIT_GATE_SUM << "},"
       << "{\"id\":" << COND_DOOR_CLEAR_SUM << ",\"name\":" << wj::J("每车厢车门可通过人数") << ",\"value\":" << COND_DOOR_CLEAR_SUM << "}"
       << "]\n";
    ds << "},\n";

    // ---- 平均候车/行程：**与 flow 直方图同一口径**（引擎的 GetTotalTravelTime 会把出站走行算进去，
    //      与旧数据集 averageTravelTime=973.85 s 的口径不一致）。候车样本取"真正上过车"的乘客，
    //      行程样本取"完成下车"的乘客，与旧后端 Stats 的样本定义一致。----
    double avgWait = 0.0, avgTravel = 0.0;
    long long waitSamples = 0, travelSamples = 0;
    {
        long long waitSum = 0, travelSum = 0;
        for (std::map<int, Passenger>::const_iterator it = sim.Passengers.begin();
             it != sim.Passengers.end(); ++it)
        {
            const Passenger& p = it->second;
            if (p.BoardStartTime > 0)
            {
                waitSum += WaitSecondsOf(p, sim.CurrentTime);
                ++waitSamples;
            }
            if (p.BoardEndTime > 0 && p.AlightEndTime > 0)
            {
                travelSum += TravelSecondsOf(p, sim.CurrentTime);
                ++travelSamples;
            }
        }
        avgWait = (waitSamples > 0) ? static_cast<double>(waitSum) / waitSamples : 0.0;
        avgTravel = (travelSamples > 0) ? static_cast<double>(travelSum) / travelSamples : 0.0;
    }

    // ---- stats ----
    ds << "\"stats\":{"
       << "\"totalPassengers\":" << sim.Overall.Generated << ","
       << "\"totalDeparted\":" << sim.Overall.Departed << ","
       << "\"totalAbandoned\":" << sim.Overall.Abandoned << ","
       << "\"totalEvacuated\":" << sim.Overall.Evacuated << ","
       << "\"totalTransfers\":" << sim.Overall.Transferred << ","
       << "\"totalOfflineCleared\":" << sim.Overall.OfflineCleared << ","
       << "\"unfinished\":" << (sim.Overall.Generated - sim.Overall.Departed - sim.Overall.Abandoned
                                 - sim.Overall.Evacuated - sim.Overall.OfflineCleared) << ","
       << "\"averageWaitTime\":" << wj::F(avgWait, 2) << ","
       << "\"averageTravelTime\":" << wj::F(avgTravel, 2) << ","
       << "\"waitSampleCount\":" << waitSamples << ","
       << "\"travelSampleCount\":" << travelSamples << ","
       << "\"peakWaiting\":" << sim.Overall.PeakWaitingCount << ","
       << "\"abandonedByCongestion\":" << sim.Overall.AbandonedByCongestion << ","
       << "\"abandonedNoTrain\":" << sim.Overall.AbandonedNoTrain << ","
       << "\"turnbackCount\":" << sim.Overall.TurnbackCount << ","
       << "\"conflictCount\":" << sim.Overall.ConflictCount << ","
       << "\"emergencyCount\":" << sim.Overall.EmergencyCount << ","
       << "\"totalEventsProcessed\":" << eventsProcessed << ","
       << "\"totalRescheduleCount\":" << sim.RuntimeRecords.size() << "},\n";

    // ---- flow ----
    {
        std::map<int, int> byStatus, byStart, byDest;
        std::map<int, int> waitHist, travelHist;
        std::map<std::string, int> abandonReasons;
        for (std::map<int, Passenger>::const_iterator it = sim.Passengers.begin();
             it != sim.Passengers.end(); ++it)
        {
            const Passenger& p = it->second;
            byStatus[static_cast<int>(p.Status)]++;
            byStart[p.StartStationID]++;
            byDest[p.DestinationStationID]++;
            const int w = WaitSecondsOf(p, sim.CurrentTime);
            const int tv = TravelSecondsOf(p, sim.CurrentTime);
            waitHist[(w / 60) * 60]++;
            travelHist[(tv / 120) * 120]++;
            if (!p.AbandonReason.empty()) abandonReasons[p.AbandonReason]++;
        }
        ds << "\"flow\":{";
        ds << "\"byStatus\":{";   wj::putIntIntMap(ds, byStatus);      ds << "},";
        ds << "\"byStartStation\":{"; wj::putIntIntMap(ds, byStart);   ds << "},";
        ds << "\"byDestStation\":{"; wj::putIntIntMap(ds, byDest);     ds << "},";
        ds << "\"waitHistogram\":{"; wj::putIntIntMap(ds, waitHist);   ds << "},";
        ds << "\"travelHistogram\":{"; wj::putIntIntMap(ds, travelHist); ds << "},";
        ds << "\"abandonReasons\":{"; wj::putStrIntMap(ds, abandonReasons); ds << "}";
        ds << "},\n";
    }

    // ---- events ----
    {
        std::map<int, int> byEventID;
        for (size_t i = 0; i < sim.RuntimeRecords.size(); ++i)
            byEventID[sim.RuntimeRecords[i].EventID]++;

        int stopRecords = 0;
        int boardRecords = 0;
        int alightRecords = 0;
        int skipStops = 0;
        for (std::map<int, std::vector<StopInfo> >::const_iterator it = sim.StopInfos.StopsByTrain.begin();
             it != sim.StopInfos.StopsByTrain.end(); ++it)
        {
            for (size_t k = 0; k < it->second.size(); ++k)
            {
                const StopInfo& si = it->second[k];
                ++stopRecords;
                if (!si.bStop) ++skipStops;
                boardRecords += si.BoardCount;
                alightRecords += si.AlightCount;
            }
        }

        ds << "\"events\":{";
        ds << "\"byEventID\":{"; wj::putIntIntMap(ds, byEventID); ds << "},";
        ds << "\"trainArrive\":" << byEventID[50]
           << ",\"trainDepart\":" << byEventID[51]
           << ",\"trainDestroy\":" << sim.Overall.TrainsFinished
           << ",\"doorSwitch\":" << (byEventID[50] + byEventID[51]) * 2
           << ",\"skipStop\":" << skipStops
           << ",\"stopRecords\":" << stopRecords
           << ",\"boardRecords\":" << boardRecords
           << ",\"alightRecords\":" << alightRecords
           << ",\"turnbackRecords\":" << (byEventID[52] + byEventID[53])
           << ",\"conflictRecords\":" << sim.Overall.ConflictCount
           << ",\"abnormalLogs\":0,\"perturbInjected\":" << static_cast<int>(perturbsApplied.size())
           << ",\"perturbRequested\":" << static_cast<int>(perturbs.size())
           << ",\"debugLogLines\":0},\n";
    }

    // ---- perturbLog：本次注入的事故（含实际生效时刻与是否成功）----
    ds << "\"perturbLog\":[";
    for (size_t i = 0; i < perturbs.size(); ++i)
    {
        const PerturbSpec& ps = perturbs[i];
        if (i) ds << ",";
        const char* kind = (ps.kind == 0) ? "offline" : ((ps.kind == 1) ? "skip" : "evacuate");
        ds << "{\"kind\":" << wj::J(kind)
           << ",\"at\":" << ps.at
           << ",\"a\":" << ps.a
           << ",\"b\":" << ps.b
           << ",\"applied\":" << (ps.applied ? "true" : "false")
           << ",\"appliedAt\":" << (ps.applied ? ps.at : -1) << "}";
    }
    ds << "],\n";

    // ---- trainRecords ----
    {
        ds << "\"trainRecords\":{"
           << "\"capacity\":" << trainCapacity
           << ",\"oneWayTime\":" << oneWayTime
           << ",\"stopsPerTrip\":" << stationCount
           << ",\"peakOnboard\":" << peakOnboard
           << ",\"list\":[";
        bool firstTrain = true;
        for (std::map<int, std::vector<StopInfo> >::const_iterator it = sim.StopInfos.StopsByTrain.begin();
             it != sim.StopInfos.StopsByTrain.end(); ++it)
        {
            if (!firstTrain) ds << ",";
            firstTrain = false;
            int direction = DIRECTION_UP;
            if (!it->second.empty()) direction = it->second[0].Direction;
            const int setsID = it->second.empty() ? -1 : it->second[0].TrainSetID;
            int cars = GetTrainCarCount(it->first);
            int cap = trainCapacity;
            TrainSet* set = (setsID > 0) ? sim.TrainSets.Find(setsID) : nullptr;
            if (set != nullptr)
            {
                cars = set->CarCount;
                cap = set->Capacity;
            }

            ds << "{\"trainID\":" << it->first << ",\"direction\":" << direction
               << ",\"capacity\":" << cap << ",\"cars\":" << cars << ",\"stops\":[";
            int onboard = 0;
            for (size_t k = 0; k < it->second.size(); ++k)
            {
                const StopInfo& si = it->second[k];
                onboard += si.BoardCount - si.AlightCount;
                if (onboard < 0) onboard = 0;
                if (k) ds << ",";
                ds << "{\"station\":" << si.StationID
                   << ",\"arrive\":" << si.ActualArrivalTime
                   << ",\"depart\":" << si.ActualDepartureTime
                   << ",\"boarded\":" << si.BoardCount
                   << ",\"alighted\":" << si.AlightCount
                   << ",\"onboard\":" << onboard
                   << ",\"loadFactor\":" << wj::F(cap > 0 ? static_cast<double>(onboard) / cap : 0.0, 4)
                   << "}";
            }
            ds << "]}";
        }
        ds << "]},\n";
    }

    // ---- stationFlow ----
    {
        ds << "\"stationFlow\":{\"stageSeconds\":" << stageSeconds
           << ",\"stageCount\":" << stageCount << ",\"stations\":[";
        for (int st = 1; st <= stationCount; ++st)
        {
            if (st > 1) ds << ",";
            ds << "{\"station\":" << st << ",\"stages\":[";
            for (int k = 0; k < stageCount; ++k)
            {
                const StageAgg& agg = stageAgg[st - 1][k];
                if (k) ds << ",";
                ds << "{\"t0\":" << agg.t0 << ",\"t1\":" << agg.t1
                   << ",\"arrivals\":" << agg.arrivals
                   << ",\"boardings\":" << agg.boardings
                   << ",\"alightings\":" << agg.alightings
                   << ",\"waitPeak\":" << agg.waitPeak
                   << ",\"poolPeak\":" << agg.poolPeak
                   << ",\"poolAvg\":" << wj::F(agg.poolSamples > 0
                        ? static_cast<double>(agg.poolSum) / agg.poolSamples : 0.0, 1)
                   << ",\"avgWait\":" << wj::F(agg.waitSamples > 0
                        ? static_cast<double>(agg.waitSum) / agg.waitSamples : 0.0, 1)
                   << ",\"sampleCount\":" << agg.arrivals
                   << "}";
            }
            ds << "]}";
        }
        ds << "]},\n";
    }

    // ---- timetable（plan/actual 都来自 StopInfo：这是 WuDR 相对旧后端的真实改进）----
    {
        int serviceCount = 0;
        for (std::map<int, std::vector<StopInfo> >::const_iterator it = sim.StopInfos.StopsByTrain.begin();
             it != sim.StopInfos.StopsByTrain.end(); ++it)
            serviceCount += static_cast<int>(it->second.size());

        ds << "\"timetable\":{\"serviceCount\":" << ((sim.NextTrainID - 1 + 1) / 2)
           << ",\"plannedTrains\":" << (sim.NextTrainID - 1) << ",\"plan\":[";
        bool firstTrain = true;
        for (std::map<int, std::vector<StopInfo> >::const_iterator it = sim.StopInfos.StopsByTrain.begin();
             it != sim.StopInfos.StopsByTrain.end(); ++it)
        {
            if (!firstTrain) ds << ",";
            firstTrain = false;
            int direction = it->second.empty() ? DIRECTION_UP : it->second[0].Direction;
            ds << "{\"trainID\":" << it->first << ",\"direction\":" << direction << ",\"stops\":[";
            for (size_t k = 0; k < it->second.size(); ++k)
            {
                if (k) ds << ",";
                ds << "{\"station\":" << it->second[k].StationID
                   << ",\"arrive\":" << it->second[k].PlannedArrivalTime
                   << ",\"depart\":" << it->second[k].PlannedDepartureTime << "}";
            }
            ds << "]}";
        }
        ds << "],\"actual\":[";
        firstTrain = true;
        for (std::map<int, std::vector<StopInfo> >::const_iterator it = sim.StopInfos.StopsByTrain.begin();
             it != sim.StopInfos.StopsByTrain.end(); ++it)
        {
            if (!firstTrain) ds << ",";
            firstTrain = false;
            int direction = it->second.empty() ? DIRECTION_UP : it->second[0].Direction;
            ds << "{\"trainID\":" << it->first << ",\"direction\":" << direction << ",\"stops\":[";
            for (size_t k = 0; k < it->second.size(); ++k)
            {
                if (k) ds << ",";
                ds << "{\"station\":" << it->second[k].StationID
                   << ",\"arrive\":" << it->second[k].ActualArrivalTime
                   << ",\"depart\":" << it->second[k].ActualDepartureTime << "}";
            }
            ds << "]}";
        }
        ds << "]},\n";
    }

    // ---- stations（末态快照）----
    {
        // 先按站汇总"当前在站台的人"按侧别
        std::vector<std::vector<int> > sideLoad(stationCount + 1);
        for (int st = 1; st <= stationCount; ++st)
            sideLoad[st].assign(2, 0);
        for (std::map<int, Passenger>::const_iterator it = sim.Passengers.begin();
             it != sim.Passengers.end(); ++it)
        {
            const Passenger& p = it->second;
            if (p.CurrentStationID < 1 || p.CurrentStationID > stationCount) continue;
            if (p.PlatformX < 0.0f) continue;
            // 只统计**当前仍在站台空间内**的乘客：已离站/弃乘/疏散的 PlatformX 会保留旧值，
            // 不过滤会把"历史人数"当成"当前人数"（实测 373+180=553 vs 真实池内 31）。
            if (p.Status == PS_DEPARTED || p.Status == PS_ABANDONED
                || p.Status == PS_OFFLINE_CLEARED || p.Status == PS_EVACUATED
                || p.Status == PS_IN_TRANSIT || p.Status == PS_GENERATED) continue;
            const int side = (p.PlatformDoorIdx >= 0) ? (p.PlatformDoorIdx / PLATFORM_DOOR_COUNT) : 0;
            sideLoad[p.CurrentStationID][side & 1] += 1;
        }

        ds << "\"stations\":[";
        for (int st = 1; st <= stationCount; ++st)
        {
            if (st > 1) ds << ",";
            const StationStatistic& stat = sim.GetStationStat(st);
            std::map<int, std::vector<QueueEntry> >::const_iterator eit = sim.StationEntranceQueues.find(st);
            std::map<int, std::vector<QueueEntry> >::const_iterator lit = sim.StationLeavingQueues.find(st);
            std::map<int, std::vector<QueueEntry> >::const_iterator ait = sim.StationAlightingQueues.find(st);
            int waiting = 0;
            for (std::map<std::pair<int, int>, std::vector<QueueEntry> >::const_iterator wit =
                     sim.StationWaitingQueues.begin(); wit != sim.StationWaitingQueues.end(); ++wit)
                if (wit->first.first == st) waiting += static_cast<int>(wit->second.size());
            std::map<int, PedestrianPool>::const_iterator pit = sim.StationPedestrianPools.find(st);
            std::map<int, int>::const_iterator dit = sim.StationDoorStates.find(st);
            const int platforms = (st <= cfg.StationCount) ? cfg.Stations[st - 1].PlatformCount : 2;

            ds << "{\"id\":" << st
               << ",\"name\":" << wj::J((st <= cfg.StationCount) ? cfg.Stations[st - 1].Name : std::string(""))
               << ",\"entranceQueue\":" << (eit != sim.StationEntranceQueues.end() ? static_cast<int>(eit->second.size()) : 0)
               << ",\"waitingQueue\":" << waiting
               << ",\"alightingQueue\":" << (ait != sim.StationAlightingQueues.end() ? static_cast<int>(ait->second.size()) : 0)
               << ",\"leavingQueue\":" << (lit != sim.StationLeavingQueues.end() ? static_cast<int>(lit->second.size()) : 0)
               << ",\"poolCount\":" << (pit != sim.StationPedestrianPools.end() ? pit->second.Count : 0)
               << ",\"generated\":" << stat.Generated
               << ",\"boarded\":" << stat.Boarded
               << ",\"alighted\":" << stat.Alighted
               << ",\"departed\":" << stat.Departed
               << ",\"abandoned\":" << stat.Abandoned
               << ",\"maxWaiting\":" << stat.MaxWaitingSeen;
            ds << ",\"doorLoad\":[";
            for (int p = 0; p < platforms; ++p)
            {
                if (p) ds << ",";
                ds << ((p < 2) ? sideLoad[st][p] : 0);
            }
            ds << "],\"alightLoad\":[";
            for (int p = 0; p < platforms; ++p) { if (p) ds << ","; ds << 0; }
            ds << "],\"corridorBusy\":[";
            for (int p = 0; p < platforms; ++p) { if (p) ds << ","; ds << 0; }
            ds << "],\"doorState\":[";
            const int dsv = (dit != sim.StationDoorStates.end()) ? dit->second : 0;
            for (int p = 0; p < platforms; ++p) { if (p) ds << ","; ds << dsv; }
            ds << "]}";
        }
        ds << "],\n";
    }

    // ---- trains（末态快照）----
    {
        std::map<int, int> onboardByTrain;
        for (std::map<int, Passenger>::const_iterator it = sim.Passengers.begin();
             it != sim.Passengers.end(); ++it)
        {
            const Passenger& p = it->second;
            if (p.TrainID > 0 && p.Status == PS_IN_TRANSIT) onboardByTrain[p.TrainID]++;
        }

        ds << "\"trains\":[";
        bool first = true;
        for (std::map<int, Train>::const_iterator it = sim.Trains.begin(); it != sim.Trains.end(); ++it)
        {
            const Train& tr = it->second;
            if (tr.Status == TRAIN_DESTROYED) continue;      // 只导出运行中的列车（与旧主机一致）
            if (!first) ds << ",";
            first = false;
            ds << "{\"id\":" << tr.TrainID
               << ",\"direction\":" << tr.Direction
               << ",\"status\":" << static_cast<int>(tr.Status)
               << ",\"currentStation\":" << tr.CurrentStationID
               << ",\"nextStation\":" << tr.NextStationID
               << ",\"prevStation\":" << tr.PrevStationID
               << ",\"arriveTime\":" << tr.ArriveTime
               << ",\"departTime\":" << tr.DepartTime
               << ",\"onboard\":" << onboardByTrain[tr.TrainID] << "}";
        }
        ds << "],\n";
    }

    // ---- groups ----
    {
        int totalMembers = 0;
        int maxSize = 0;
        std::map<int, int> sizeHist;
        for (std::map<int, PassengerGroup>::const_iterator it = sim.PassengerGroups.begin();
             it != sim.PassengerGroups.end(); ++it)
        {
            const int n = static_cast<int>(it->second.PassengerIDs.size());
            totalMembers += n;
            if (n > maxSize) maxSize = n;
            sizeHist[(n / 10) * 10]++;
        }
        ds << "\"groups\":{\"total\":" << static_cast<int>(sim.PassengerGroups.size())
           << ",\"list\":[";
        bool first = true;
        for (std::map<int, PassengerGroup>::const_iterator it = sim.PassengerGroups.begin();
             it != sim.PassengerGroups.end(); ++it)
        {
            if (!first) ds << ",";
            first = false;
            ds << "{\"id\":" << it->first
               << ",\"members\":" << static_cast<int>(it->second.PassengerIDs.size())
               << ",\"status\":" << static_cast<int>(it->second.Status)
               << ",\"station\":" << it->second.LocationID << "}";
        }
        ds << "],\"count\":" << static_cast<int>(sim.PassengerGroups.size())
           << ",\"totalMembers\":" << totalMembers
           << ",\"maxSize\":" << maxSize
           << ",\"sizeHistogram\":{"; wj::putIntIntMap(ds, sizeHist); ds << "}},\n";
    }

    // ---- series ----
    {
        ds << "\"series\":{\"step\":" << seriesStep
           << ",\"ticks\":[";
        for (size_t i = 0; i < ticks.size(); ++i) { if (i) ds << ","; ds << ticks[i]; }
        ds << "],\"stationCount\":" << stationCount << ",\"data\":{";

        const char* names[6] = {"pool", "waiting", "entrance", "leaving", "alighting", "doorOpen"};
        std::vector< std::vector<int> >* sets[6] = {&sPool, &sWaiting, &sEntrance, &sLeaving, &sAlighting, &sDoorOpen};
        for (int m = 0; m < 6; ++m)
        {
            if (m) ds << ",";
            ds << wj::J(names[m]) << ":[";
            for (int st = 0; st < stationCount; ++st)
            {
                if (st) ds << ",";
                ds << "[";
                const std::vector<int>& v = (*sets[m])[st];
                for (size_t i = 0; i < v.size(); ++i) { if (i) ds << ","; ds << v[i]; }
                ds << "]";
            }
            ds << "]";
        }
        ds << "}},\n";
    }

    // ---- traceMeta：本次实际写出的轨迹文件索引 ----
    ds << "\"traceMeta\":{";
    for (size_t k = 0; k < traceMetas.size(); ++k)
    {
        const TraceMeta& tm = traceMetas[k];
        if (k) ds << ",";
        ds << wj::J(wj::I(tm.station)) << ":{"
           << "\"station\":" << tm.station
           << ",\"startTick\":" << tm.startTick
           << ",\"endTick\":" << tm.endTick
           << ",\"step\":" << tm.step
           << ",\"passengerCount\":" << tm.passengerCount
           << ",\"poolPeak\":" << tm.poolPeak
           << ",\"file\":" << wj::J(std::string("trace_") + wj::I(tm.station) + ".json")
           << "}";
    }
    ds << "}\n";

    ds << "}\n";
    ds.close();

    // ======================================================================
    //  导出 2：passengers.json（逐乘客明细；前端 viewPassenger 直接用）
    // ======================================================================
    {
        std::ofstream pf((dir + "passengers.json").c_str());
        pf << "{\"count\":" << sim.Passengers.size() << ",\"list\":[";
        bool first = true;
        for (std::map<int, Passenger>::const_iterator it = sim.Passengers.begin();
             it != sim.Passengers.end(); ++it)
        {
            const Passenger& p = it->second;
            if (!first) pf << ",";
            first = false;
            pf << "{\"id\":" << p.PassengerID
               << ",\"start\":" << p.StartStationID
               << ",\"dest\":" << p.DestinationStationID
               << ",\"arrival\":" << p.ArrivalTime
               << ",\"maxWait\":" << p.MaxWaitTime
               << ",\"status\":" << static_cast<int>(p.Status)
               << ",\"waitStart\":" << p.WaitStartTime
               << ",\"boardStart\":" << p.BoardStartTime
               << ",\"boardEnd\":" << p.BoardEndTime
               << ",\"alightStart\":" << p.AlightStartTime
               << ",\"alightEnd\":" << p.AlightEndTime
               << ",\"leave\":" << p.LeaveTime
               << ",\"trainID\":" << p.TrainID
               << ",\"doorIdx\":" << p.PlatformDoorIdx
               << ",\"wait\":" << WaitSecondsOf(p, sim.CurrentTime)
               << ",\"travel\":" << TravelSecondsOf(p, sim.CurrentTime)
               << ",\"abandonReason\":" << wj::J(p.AbandonReason)
               << ",\"x\":" << wj::F(p.PlatformX, 2)
               << ",\"y\":" << wj::F(p.PlatformY, 2) << "}";
        }
        pf << "]}";
        pf.close();
    }

    // ======================================================================
    //  导出 3：series.json（与 dataset.series 同构，供 /api/series 单独取）
    // ======================================================================
    {
        std::ofstream sf((dir + "series.json").c_str());
        sf << "{\"step\":" << seriesStep << ",\"stationCount\":" << stationCount << ",\"ticks\":[";
        for (size_t i = 0; i < ticks.size(); ++i) { if (i) sf << ","; sf << ticks[i]; }
        sf << "],\"data\":{";
        const char* names[6] = {"pool", "waiting", "entrance", "leaving", "alighting", "doorOpen"};
        std::vector< std::vector<int> >* sets[6] = {&sPool, &sWaiting, &sEntrance, &sLeaving, &sAlighting, &sDoorOpen};
        for (int m = 0; m < 6; ++m)
        {
            if (m) sf << ",";
            sf << wj::J(names[m]) << ":[";
            for (int st = 0; st < stationCount; ++st)
            {
                if (st) sf << ",";
                sf << "[";
                const std::vector<int>& v = (*sets[m])[st];
                for (size_t i = 0; i < v.size(); ++i) { if (i) sf << ","; sf << v[i]; }
                sf << "]";
            }
            sf << "]";
        }
        sf << "}}";
        sf.close();
    }

    // ======================================================================
    //  结果摘要（最后一行供 A/B 脚本解析，**格式与旧主机一致**）
    // ======================================================================
    if (!opt.quiet)
    {
        std::printf("[wudr] 生成 %lld 出站 %lld 弃乘 %lld 掉线 %lld 疏散 %lld 未完成 %lld\n",
                    sim.Overall.Generated, sim.Overall.Departed, sim.Overall.Abandoned,
                    sim.Overall.OfflineCleared, sim.Overall.Evacuated,
                    sim.Overall.Generated - sim.Overall.Departed - sim.Overall.Abandoned
                        - sim.Overall.OfflineCleared - sim.Overall.Evacuated);
        std::printf("[wudr] 平均候车 %.2f s（样本 %d）／平均行程 %.2f s（样本 %d）\n",
                    sim.Overall.WaitSamples > 0
                        ? static_cast<double>(sim.Overall.WaitTimeSum) / sim.Overall.WaitSamples : 0.0,
                    sim.Overall.WaitSamples,
                    sim.Overall.TravelSamples > 0
                        ? static_cast<double>(sim.Overall.TravelTimeSum) / sim.Overall.TravelSamples : 0.0,
                    sim.Overall.TravelSamples);
        std::printf("[wudr] 折返 %d 次／冲突 %d（已解 %d）／列车 %d 列\n",
                    sim.Overall.TurnbackCount, sim.Overall.ConflictCount,
                    sim.Overall.ConflictResolved, static_cast<int>(sim.TrainSets.Sets.size()));
    }
    std::printf("PASSENGERS=%lld DEPARTED=%lld ABANDONED=%lld EVENTS=%lld TRACES=%d WALL_SEC=%.3f\n",
                sim.Overall.Generated, sim.Overall.Departed, sim.Overall.Abandoned,
                eventsProcessed, static_cast<int>(traceMetas.size()), wallSec);

    // ---- 一致性校验（与 WuDR main.cpp 同一道关；失败要能被脚本发现）----
    std::string invErr;
    if (!sim.CheckInvariants(invErr))
    {
        std::fprintf(stderr, "[err] 守恒校验失败：%s\n", invErr.c_str());
        return 2;
    }
    return 0;
}
