// ============================================================================
//  tf_export.cpp —— test01 仿真引擎「主机 / 导出器」（新前端的唯一引擎适配层）
// ----------------------------------------------------------------------------
//  定位：**不改动 test01 任何文件**（test01 只作只读后端引擎）。本文件位于新前端
//        目录内，用 #include 方式复用 test01 的引擎头文件，自己驱动主循环并把
//        引擎内部状态导出为前端可消费的 JSON。
//        这与 test01 自带的 web/tools/sf_trace_export.cpp 是同一手法
//        （同一份引擎、不同的导出用途）。
//
//  主循环与 Simulation::Run() 完全等价（只是不开线程）：
//        Tick(CurrentTime) → ProcessDueEvents() → CheckWaitTimeout() → ++CurrentTime/Step
//
//  产物（--out 目录下）：
//        dataset.json        引擎元信息/配置常量/统计/事件/车站/列车/客流/分组/计划时刻表
//        passengers.json     全量乘客明细（大文件，前端按需分页加载）
//        series.json         逐采样刻的各站人数/队列时间序列（画曲线用）
//        trace_<站台>.json   站台微观轨迹（社会力连续坐标，delta-cm 编码；动画回放用）
//
//  编译： g++ -O2 -std=c++11 -I <test01>/include tf_export.cpp -o tf_export.exe
// ============================================================================

#include "Simulation.h"   // 由 -I 指定基线 include（2026-10-28：基线后端已归档，相对路径失效）

#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>
#include <map>
#include <fstream>
#include <sstream>
#include <ctime>
#include <chrono>          // 真墙钟计时（steady_clock）：与 CPU 口径区分开
#include <cmath>
#include <algorithm>
#ifdef _WIN32
#include <windows.h>
#endif

// 引擎要求：外部定义全局仿真指针（test01/src/main.cpp 同样定义）
Simulation* g_Simulation = nullptr;

// ============================================================================
//  小工具：JSON 输出与数值格式化
// ============================================================================
namespace tf {

// 浮点转字符串（固定小数位，去掉多余的 0；避免 ostringstream 的性能开销）
inline std::string F(double v, int decimals = 3)
{
    if (v != v) return "null";                 // NaN
    char buf[64];
    std::snprintf(buf, sizeof(buf), "%.*f", decimals, v);
    // 去掉尾部多余的 0 与小数点（保留至少一位整数）
    std::string s(buf);
    if (s.find('.') != std::string::npos) {
        size_t last = s.find_last_not_of('0');
        if (last != std::string::npos && s[last] == '.') --last;
        s.erase(last + 1);
    }
    if (s == "-0") s = "0";
    return s;
}

inline std::string I(long long v)
{
    char buf[32];
    std::snprintf(buf, sizeof(buf), "%lld", v);
    return std::string(buf);
}

// JSON 字符串转义（含中文安全：UTF-8 原样透传）
inline std::string J(const std::string& s)
{
    std::string o;
    o.reserve(s.size() + 8);
    o += '"';
    for (size_t i = 0; i < s.size(); ++i) {
        unsigned char c = (unsigned char)s[i];
        switch (c) {
            case '"':  o += "\\\""; break;
            case '\\': o += "\\\\"; break;
            case '\n': o += "\\n";  break;
            case '\r': o += "\\r";  break;
            case '\t': o += "\\t";  break;
            default:
                if (c < 0x20) { char b[8]; std::snprintf(b, sizeof(b), "\\u%04x", c); o += b; }
                else o += (char)c;
        }
    }
    o += '"';
    return o;
}

inline std::string nowStr()
{
    std::time_t t = std::time(nullptr);
    std::tm* tm = std::localtime(&t);
    char buf[32];
    std::strftime(buf, sizeof(buf), "%Y-%m-%d %H:%M:%S", tm);
    return std::string(buf);
}

// ---------------------------------------------------------------------------
//  CSV 小工具（供 --timetable-file 读取导入时刻表使用）
// ---------------------------------------------------------------------------
// 为什么不用现成的 CSV 库：本导出器要保持"零第三方依赖、一条 g++ 命令即可编译"，
// 而导入格式是我们自己生成的**单层、无引号、无嵌套**的逗号分隔文件，
// 因此按行切分 + 去空白就够了。若将来导入格式变复杂，应改的是生成侧而不是这里。
inline std::string trim(const std::string& s)
{
    size_t a = s.find_first_not_of(" \t\r\n");
    if (a == std::string::npos) return std::string();
    size_t b = s.find_last_not_of(" \t\r\n");
    return s.substr(a, b - a + 1);
}

inline std::vector<std::string> splitCSV(const std::string& line)
{
    std::vector<std::string> out;
    std::string cur;
    for (size_t i = 0; i < line.size(); ++i) {
        if (line[i] == ',') { out.push_back(trim(cur)); cur.clear(); }
        else cur += line[i];
    }
    out.push_back(trim(cur));
    return out;
}

// 只接受十进制整数；空串/非法一律返回 fallback（**不把非法值静默当 0**）
inline int toIntOr(const std::string& s, int fallback)
{
    std::string t = trim(s);
    if (t.empty()) return fallback;
    char* end = nullptr;
    long v = std::strtol(t.c_str(), &end, 10);
    if (end == t.c_str() || (end && *end != '\0')) return fallback;
    return (int)v;
}

} // namespace tf

// ============================================================================
//  命令行参数
// ============================================================================
struct Options {
    std::string schedule;        // 乘客出行计划表 CSV
    std::string outDir;          // 输出目录
    int    simSeconds;           // 仿真总时长（秒）
    int    maxSteps;             // 最大步数
    int    groupMode;            // 0=关闭分组 1=按段分组
    std::vector<int> traceStations;  // 需要导出平台轨迹的站台
    int    traceFrom;            // 轨迹窗口起
    int    traceTo;              // 轨迹窗口止（-1 = 仿真结束）
    int    traceStep;            // 轨迹位置采样间隔（刻）
    int    seriesStep;           // 时间序列采样间隔（刻）
    int    stageSeconds;         // 阶段时长（秒，用于分阶段统计；0=不分阶段）
    bool   quiet;

    // ==================== 线路拓扑（运行期站数，新增）====================
    // 【为什么需要】站数原先是内核的**编译期常量**（TrainModel.h 的 LINE_STATION_COUNT = 20），
    //   线路拓扑因此不可变：增删车站必须改 C++ 再重编译，"换一条不同站数的线路"无法表达。
    //   现在内核把它改成运行期可配（LineStation/Line.h::SetLineStationCount），
    //   本参数就是它在引擎主机上的入口。
    // 【为什么不指定时逐位一致】stationCount = 0 表示"不动"，内核保持默认 20，
    //   时刻表/条件表/事件序列与改动前完全相同（已实测 40000/36227/2807/483559）。
    // 【约束】必须在铺时刻表（InitializeLineStation / BuildScenarioTimetable）之前生效。
    int    stationCount;         // 线路车站数（2..64）；0 = 用内核默认 20

    // ==================== 运营场景（时刻表由本主机自建，不改 test01） ====================
    // 说明：test01 的 Simulation::Initialize() 会调用 GenerateTrainTimetable 铺满一套
    //       固定时刻表。本主机改为**不调用 Initialize()**，自己 Reset + 复刻条件初始化 +
    //       自建时刻表，从而在不修改 test01 的前提下支持下列运营场景参数。
    //       全部取默认值时，生成的时刻表与引擎的 GenerateTrainTimetable **逐项一致**。
    std::string headwayPlan;     // 发车间隔计划 "0:200,3600:150,7200:250"（秒:间隔）；空 = 恒定 200
    int    jitterSec;            // 到发时间扰动幅度（±秒）；0=无扰动
    unsigned int seed;           // 扰动随机种子（保证可复现）
    int    shortTurnFrom;        // 小交路区段起点站（0=不启用）
    int    shortTurnTo;          // 小交路区段终点站
    double shortTurnRatio;       // 折返列车比例（0~1）
    std::string expressStations; // 快车停站方案 "1,5,9,13,17,20"；空 = 无快车
    double expressRatio;         // 快车比例（0~1）
    std::string skipServices;    // 停运班次（方向内序号，从 0 起）"3,7"
    std::string trainOffsets;    // 单车时刻调整 "trainID:±秒" 逗号分隔
    int    trainCapacity;        // 列车定员（0=用引擎默认 TRAIN_CAPACITY_DEFAULT）
    int    platformCapacity;     // 候车区安全容量（0=用引擎默认 10000，即"不限制"）
    std::string formationPlan;   // 多编组："列车ID:车厢数" 逗号分隔，如 "1:4,2:6"；空=统一编组
    // ---- 约束模型参数（本轮新增：把课题要求的"折返/车底周转约束"与"安全行车约束"真正建模）----
    int    minTurnaroundSec;     // 折返作业时间下限（秒）：列车到达终到站后至少需这么久才能折返
    int    minHeadwaySec;        // 最小追踪间隔（秒）：同方向同站相邻到站的最小允许间隔
    double maxFleetSize;         // 可用车底数上限（0=不限）；不足时给出"需要多少列"的结论

    // ==================== 导入时刻表（线路/列车导入） ====================
    // 非空时**完全取代** GenerateScenarioTimetable 的解析式铺表：
    // 逐车逐站按文件给出的到发时刻铺 50/51 事件。
    // 文件格式由前端 server/trainline.py 生成（逐站一行的 CSV，见 LoadTimetableFile）。
    // 为什么这条通道必须存在：上列运营场景参数表达的是"**按规则生成**时刻表"，
    // 而"我手上已经有一条自己排好的时刻表"无法用任何参数组合表达 —— 只能直接给数据。
    std::string timetableFile;
    int    importedTrainCount;
    int    importedStopCount;

    // ==================== 折返作业（第二批：LineStation 模块移植后新增）====================
    // 【为什么必须显式开关，且默认关闭】
    //   折返接管会改变列车在终点站的生死路径（不再销毁，而是进折返线→换端→反方向续跑），
    //   因此开启后服务指标**必然**与基线不同。默认 0 保证既有全部结论与回归口径不受影响。
    // 【与 --min-turnaround 的区别（重要）】
    //   --min-turnaround 只是**事后校核**（ComputeConstraints 报数），不改变推演；
    //   --turnback 才真正让折返进入事件调度。两者不可混为一谈。
    int turnback;                 // 0=关闭（默认，基线口径）/ 1=开启折返并用折返续跑
    int turnbackTime;             // 折返作业耗时（秒），作用于两端终点站；默认 180
    int turnbackTracks;           // 每端折返线/存车线条数；默认 2
    std::string turnbackFile;     // 可选：LineStation 配置文件（key=value），空=内置默认

    // ==================== 走行速度分布（G9：不确定性建模）====================
    // 期望速率的个体差异此前是编译期常量 SF_V0_JITTER=0.30，且抽样顺序不受 --seed 影响，
    // 因此"走行分布"既不能关闭也不能换一组抽样 —— 参数面上的 walkDist 是死参数。
    // 这两项把它变成运行期可控：jitter 控制**幅度**、walkSeed 控制**抽样顺序**。
    double walkJitter;            // 期望速率个体差异幅度 J（<0 = 用编译期默认 0.30）
    unsigned int walkSeed;        // 0 = 兼容旧口径（与改动前逐位一致）
    // 进出站/换乘**走行时间**分布幅度（G9 续）。默认 0 = 关闭（走行耗时恒为基础值，
    // 与改动前逐位一致）；> 0 时每位乘客的走行耗时 = 基础值 × (1 + J·(u−0.5))。
    double walkTimeJitter;
    // ---- 走行分布：慢速乘客子群 + 出入口位置差异（口径来自上一版前端文档）----
    // 全关（ratio=0, entranceWalkSec<=0）时逐位兼容旧口径。
    double walkSlowRatio;         // 慢速乘客（老人/带行李）比例 0~1；0 = 无慢速子群
    double walkSlowFactor;        // 慢速乘客的走行/上车速度系数（<1 更慢）；默认 1.0
    int    entranceWalkSec;       // 出入口→闸机基准走行时间（秒）；<=0 = 不启用（沿用旧 2 s）
    int    entranceWalkSpreadSec; // 每个出入口递增秒数（位置差异）

    // 扰动/异常场景（调用 test01 的异常事件 40/41/43 —— 这些事件在引擎里**无内部触发源**，
    // 必须由外部在指定时刻调用触发函数；本导出器即充当该外部系统）
    struct Perturb {
        std::string kind;        // offline | skip | evacuate
        int at;                  // 触发时刻（秒）
        int a;                   // offline: trainID；skip: trainID；evacuate: locationID
        int b;                   // skip: stationID；evacuate: locationType
        std::string note;
    };
    std::vector<Perturb> perturbs;

    Options()
        : simSeconds(11000), maxSteps(1000000), groupMode(1)
        , stationCount(0)
        , traceFrom(0), traceTo(-1), traceStep(1), seriesStep(10), stageSeconds(900), quiet(false)
        , jitterSec(0), seed(20261006u), shortTurnFrom(0), shortTurnTo(0), shortTurnRatio(0.5)
        , expressRatio(0.0), trainCapacity(0), platformCapacity(0)
        , minTurnaroundSec(0), minHeadwaySec(0), maxFleetSize(0.0)
        , importedTrainCount(0), importedStopCount(0)
        , turnback(0), turnbackTime(180), turnbackTracks(2)
        , walkJitter(-1.0), walkSeed(0u), walkTimeJitter(0.0)
        , walkSlowRatio(0.0), walkSlowFactor(1.0), entranceWalkSec(0), entranceWalkSpreadSec(0)
    {
        traceStations.push_back(5);
    }
};

// 每节车厢的定员（用于把"编组车厢数"折算成整车定员）。
// 引擎的默认整车定员是 TRAIN_CAPACITY_DEFAULT = 2000，而 COND_TRAIN_CAR_COUNT = 4，
// 因此"每车厢定员"的等价口径就是 2000/4 = 500 人/车厢 —— 用它折算可保证默认编组下
// 与引擎原口径完全一致（4 车厢 → 2000 人），不引入任何隐含的口径漂移。
static const int CAPACITY_PER_CAR = 500;
// 编组车厢数的允许范围：下限 1（单节），上限 12（超过 12 节在 45m 站台上已不现实）
static const int FORMATION_CAR_MIN = 1;
static const int FORMATION_CAR_MAX = 12;

// ===========================================================================
// 约束模型的数据结构（定义必须早于 TimetableResult —— 后者持有它们的实例）
// ===========================================================================
// 一个"列车服务"的概要：约束求解（车底周转 / 安全间隔）只需要这几个量，
// 因此单独建这个轻量结构，而不必去翻整张逐站时刻表。
struct ServiceSpec {
    int trainID;
    int dir;              // 1 上行 / -1 下行
    int origin;           // 起点站
    int terminal;         // 终到站（线路端站或小交路的区段终点）
    int depart;           // 起点站发车时刻
    int arriveTerminal;   // 终到站到达时刻
};

struct ConstraintReport {
    // ---- 车底周转 ----
    int    fleetRequired;         // 满足全部班次所需的最少车底数
    double turnaroundMin;         // 实际出现的最小折返作业时间（秒；无折返时 = -1）
    int    turnaroundViolations;  // 违反 minTurnaround 的接续次数
    bool   fleetFeasible;         // maxFleetSize 是否够用（未设上限时恒 true）
    int    fleetUsed;             // 在 maxFleetSize 限制下实际能开行的班次数
    // ---- 安全间隔 ----
    int    headwayViolations;     // 违反 minHeadway 的相邻到站对数
    int    headwayWorst;          // 实际出现的最小到站间隔（秒）
    int    turnaroundMatched;     // 实际找到的"可折返接续"对数（0 表示本题没有形成折返接续）
    ConstraintReport()
        : fleetRequired(0), turnaroundMin(-1), turnaroundViolations(0)
        , fleetFeasible(true), fleetUsed(0), headwayViolations(0), headwayWorst(0), turnaroundMatched(0) {}
};

// ---------------------------------------------------------------------------
// 编组解析（**编组车队的唯一口径**）
// ---------------------------------------------------------------------------
// 入参 formationPlan 的形式是 "列车ID:车厢数"，如 "1:8,3:2"。
// 这里把它解析成 trainID → 车厢数，并做范围夹取。
// 说明：该字符串来自界面上的"多编组计划"输入框；**它表达的就是车厢数**，
// 由本函数换算成整车定员与车门条件（调用方负责把车厢数登记进
// test01 的可变编组表 TrainCarCountTable()）。
// 注意：本函数必须放在 parseKV 之后定义（它依赖 parseKV）。
static std::map<int, int> ParseFormationPlan(const std::string& plan);

// ---- 场景参数的小工具 ----
static std::vector<std::string> splitStr(const std::string& s, char sep)
{
    std::vector<std::string> out;
    size_t i = 0;
    while (i <= s.size()) {
        size_t j = s.find(sep, i);
        if (j == std::string::npos) j = s.size();
        std::string tok = s.substr(i, j - i);
        // 去空白
        size_t a = tok.find_first_not_of(" \t");
        size_t b = tok.find_last_not_of(" \t");
        if (a != std::string::npos) out.push_back(tok.substr(a, b - a + 1));
        i = j + 1;
    }
    return out;
}

static int trainDirLookup(int tid, const std::map<int, int>& dirs, int serviceCount)
{
    std::map<int, int>::const_iterator it = dirs.find(tid);
    if (it != dirs.end()) return it->second;
    return (tid <= serviceCount) ? 1 : -1;   // 兜底：沿用引擎的发车顺序
}

// 解析 "key:value,key:value" → 有序表
static std::vector<std::pair<int, int> > parseKV(const std::string& s)
{
    std::vector<std::pair<int, int> > out;
    std::vector<std::string> toks = splitStr(s, ',');
    for (size_t i = 0; i < toks.size(); ++i) {
        size_t c = toks[i].find(':');
        if (c == std::string::npos) continue;
        int k = std::atoi(toks[i].substr(0, c).c_str());
        int v = std::atoi(toks[i].substr(c + 1).c_str());
        out.push_back(std::make_pair(k, v));
    }
    return out;
}

static std::vector<int> parseInts(const std::string& s)
{
    std::vector<int> out;
    std::vector<std::string> toks = splitStr(s, ',');
    for (size_t i = 0; i < toks.size(); ++i)
        if (!toks[i].empty()) out.push_back(std::atoi(toks[i].c_str()));
    return out;
}

// 编组解析：定义（前置声明见文件上方；它依赖 parseKV，故实现放在这里）
static std::map<int, int> ParseFormationPlan(const std::string& plan)
{
    std::map<int, int> out;
    std::vector<std::pair<int, int> > fp = parseKV(plan);
    for (size_t i = 0; i < fp.size(); ++i) {
        int cars = fp[i].second;
        if (cars < FORMATION_CAR_MIN) cars = FORMATION_CAR_MIN;
        if (cars > FORMATION_CAR_MAX) cars = FORMATION_CAR_MAX;
        out[fp[i].first] = cars;
    }
    return out;
}

// 确定性伪随机（可复现；不依赖平台 rand）
struct Rng {
    unsigned int s;
    explicit Rng(unsigned int seed) : s(seed ? seed : 1u) {}
    double next01() { s = s * 1103515245u + 12345u; return ((s >> 16) & 0x7fff) / 32767.0; }
    int jitter(int base, int amp) {
        if (amp <= 0) return base;
        int v = base + (int)((next01() * 2.0 - 1.0) * amp);
        return v < 0 ? 0 : v;
    }
};

// ============================================================================
//  场景时刻表生成（与 test01 的 GenerateTrainTimetable 同构；默认参数下逐项一致）
// ============================================================================
struct TimetableResult {
    std::map<int, int> trainDir;          // trainID -> 方向（供导出使用）
    // 计划时刻表（**未加扰动**的基准值）：trainID -> station -> {计划到, 计划发}
    // 引擎日志给出的是"实际执行时刻"（= 基准 + 扰动），两者相减即为真实到发偏差。
    std::map<int, std::map<int, std::pair<int, int> > > plan;
    std::vector<std::pair<int, int> > expressPattern;  // 快车停站方案（升序）
    // trainID -> 该列车**实际生效**的定员（含多编组折算）。
    // 导出 trainRecords 的 capacity / loadFactor 必须用它，而不是常量 TRAIN_CAPACITY_DEFAULT，
    // 否则一旦用了 --capacity 或多编组，满载率就会与引擎实际容量脱钩（这是原有的一个实现瑕疵）。
    std::map<int, int> trainCapacity;
    // trainID -> 该列车实际编组车厢数（可变编组；未指定时为 COND_TRAIN_CAR_COUNT）
    std::map<int, int> trainCars;
    // 本题时刻表的"列车服务"清单 + 约束求解结论（车底周转 / 安全间隔）
    // 注意字段名不能叫 services —— TimetableResult 里已有同名 int 字段（班次计数），会冲突。
    std::vector<ServiceSpec> trainServices;
    ConstraintReport constraints;
    int trainsMade, eventsMade, shortTurns, expressTrains, skippedServices;
    TimetableResult() : trainsMade(0), eventsMade(0), shortTurns(0), expressTrains(0), skippedServices(0) {}
};

static int HeadwayAt(const std::vector<std::pair<int, int> >& plan, int t, int dflt)
{
    int hw = dflt;
    for (size_t i = 0; i < plan.size(); ++i) {
        if (plan[i].first <= t) hw = plan[i].second; else break;
    }
    return hw > 0 ? hw : dflt;
}

// ===========================================================================
// 约束模型：车底周转约束 + 安全行车间隔约束（课题要求，本轮新增）
// ===========================================================================
// 【为什么放在主机而不是内核】
//   这两类约束都是**关于时刻表本身**的性质：
//     · 折返/车底周转：一列车到达终到站、经折返作业后能否接续下一班；
//     · 安全行车间隔：同方向同站相邻列车的到站间隔是否满足最小值。
//   它们不依赖乘客/站台的状态，因此可以在"自建时刻表"之后立刻求解，
//   而不必改动事件调度内核（内核里做硬约束需要引入资源求解，属另一量级改造）。
//   本结构把结论**明确导出**给前端与冲突校核，避免"只在分析层事后拍脑袋"。
// （ServiceSpec / ConstraintReport 的定义在文件上方 —— TimetableResult 需要它们，
//   因此必须早于该结构定义。）
// 计算车底周转与安全间隔约束。入参是本题时刻表构建出来的"列车服务"列表。
static void ComputeConstraints(const std::vector<ServiceSpec>& svc,
                               int minTurnaround, int minHeadway, double maxFleet,
                               ConstraintReport& R)
{
    if (svc.empty()) return;

    // ---------- 1) 车底周转：所需最少车底 ----------
    // 【口径】单线双向模型下，一列"车底"完成一趟后要在终到站折返、再跑反方向回到起点，
    // 才算走完一个**往返周期** cycleTime = 单程时间 × 2 + 折返作业时间。
    // 因此维持发车间隔 h 所需车底数 = 一个周期内发出的班次数 = ceil(cycleTime / h)（双向合计）。
    //
    // 为什么不用"贪心复用已终到列车"来算：
    //   本主机的语义是"每一班次 = 一个新 TrainID 的单程任务"，一列车的服务期就是一趟；
    //   只有当某班次的出发时刻晚于某趟早先任务的"终到+折返"时刻时，才谈得上复用同一车底。
    //   那套贪心在"周期还没走完的列车"上没有可复用的对象，会把所需车底数**严重低估**
    //   （实测：2400 s 场景算成 7 列，而实际要维持 200 s 间隔需 20+ 列）。
    //   这里改用周期口径给出**正确的下界**，并把实际观测到的最小折返时间另外导出。
    {
        int oneWayMax = 0;
        for (size_t i = 0; i < svc.size(); ++i) {
            int t = svc[i].arriveTerminal - svc[i].depart;
            if (t > oneWayMax) oneWayMax = t;
        }
        // 双向合计发车频率：用工位数统计一个周期内的班次最稳（对不规则间隔也成立）
        int turn = (minTurnaround > 0) ? minTurnaround : 0;
        int cycle = oneWayMax * 2 + turn;
        if (cycle <= 0) cycle = oneWayMax * 2;
        int inWindow = 0;
        for (size_t i = 0; i < svc.size(); ++i)
            if (svc[i].depart >= 0 && svc[i].depart < cycle) ++inWindow;
        // 下限保护：一个往返周期内发出的班次数 = 维持该间隔所需的在运车底数。
        // 但总数不可能超过实际铺出的班次数（仿真窗口短于一个周期时尤其要注意）。
        if (inWindow > (int)svc.size()) inWindow = (int)svc.size();
        R.fleetRequired = inWindow;
        // 可用车底上限：不足时实际只能开行这么多班（后面的班次没有车）
        if (maxFleet > 0 && (int)maxFleet < inWindow) {
            R.fleetFeasible = false;
            R.fleetUsed = (int)maxFleet;
        } else {
            R.fleetFeasible = true;
            R.fleetUsed = (int)svc.size();
        }
    }

    // 折返作业时间：判定"到终点后能否在 minTurnaround 之前接上反方向下一班"。
    //
    // 【定义】一列车到达**线路端站**后，同一车底接着跑反方向的下一班，其间隔即折返作业时间。
    // 端站从数据里取（上行班次的终到站最大值 / 下行班次的终到站最小值），
    // 这样即使某次运行的班次没有跑到线路端（仿真窗口短），判据依然自洽。
    //
    // 为什么不用"起点站 == 本班终到站"来配对：那是更严格的同站配对，
    // 在班次未跑满全线时根本配不上，会把"没有折返"与"没有接续"混为一谈。
    // 这里额外导出 turnaroundMatched（配上的接续对数），便于区分这两种情况。
    if (minTurnaround > 0) {
        int upEnd = 0, dnEnd = LINE_STATION_COUNT + 1;
        for (size_t i = 0; i < svc.size(); ++i) {
            if (svc[i].dir > 0) { if (svc[i].terminal > upEnd) upEnd = svc[i].terminal; }
            else { if (svc[i].terminal < dnEnd) dnEnd = svc[i].terminal; }
        }
        // 允许 ±1 站的容差：班次的最后一个"停站"与端站可能差一站（快车/小交路场景）
        const int TOL = 1;
        int best = -1, viol = 0, matched = 0;
        for (size_t i = 0; i < svc.size(); ++i) {
            bool atUpEnd = (svc[i].dir > 0) && (upEnd - svc[i].terminal <= TOL);
            bool atDnEnd = (svc[i].dir < 0) && (svc[i].terminal - dnEnd <= TOL);
            if (!atUpEnd && !atDnEnd) continue;
            // 找反方向、发车晚于本次到达的最近一班（即同一车底最可能接上的那一班）
            int bestDep = -1;
            for (size_t j = 0; j < svc.size(); ++j) {
                if (svc[j].dir == svc[i].dir) continue;
                if (svc[j].depart < svc[i].arriveTerminal) continue;
                if (bestDep < 0 || svc[j].depart < bestDep) bestDep = svc[j].depart;
            }
            if (bestDep < 0) continue;
            int t = bestDep - svc[i].arriveTerminal;
            ++matched;
            if (best < 0 || t < best) best = t;
            if (t < minTurnaround) ++viol;
        }
        R.turnaroundMin = (best < 0) ? -1.0 : (double)best;
        R.turnaroundViolations = viol;
        R.turnaroundMatched = matched;
    }

    // ---------- 2) 安全行车间隔：同方向、同站的相邻到站间隔 ----------
    if (minHeadway > 0) {
        int viol = 0, worst = 0;
        // 按 站号×方向 分桶，逐桶排序后检查相邻间隔
        for (int dir = 1; dir >= -1; dir -= 2) {
            for (int st = 1; st <= LINE_STATION_COUNT; ++st) {
                std::vector<int> arr;
                for (size_t i = 0; i < svc.size(); ++i) {
                    if (svc[i].dir != dir) continue;
                    // svc 只记了起终点，用逐站到站时刻表更准确 —— 这里用解析式：
                    // 第 k 站到站 = depart + k*(SEC+STOP)（与主机自建时刻表的算法一致）
                    int k = st - svc[i].origin;
                    if (svc[i].dir < 0) k = svc[i].origin - st;
                    if (k < 0) continue;
                    if (svc[i].terminal > 0 && svc[i].dir > 0 && st > svc[i].terminal) continue;
                    if (svc[i].terminal > 0 && svc[i].dir < 0 && st < svc[i].terminal) continue;
                    arr.push_back(svc[i].depart + k * (TRAIN_SECTION_TIME + TRAIN_STOP_TIME));
                }
                if (arr.size() < 2) continue;
                std::sort(arr.begin(), arr.end());
                for (size_t i = 1; i < arr.size(); ++i) {
                    int gap = arr[i] - arr[i - 1];
                    if (worst == 0 || gap < worst) worst = gap;
                    if (gap < minHeadway) ++viol;
                }
            }
        }
        R.headwayWorst = worst;
        R.headwayViolations = viol;
    }
}

static void GenerateScenarioTimetable(Simulation& sim, const Options& opt, TimetableResult& R)
{
    const int STOP = TRAIN_STOP_TIME, SEC = TRAIN_SECTION_TIME;
    const int cap = (opt.trainCapacity > 0) ? opt.trainCapacity : TRAIN_CAPACITY_DEFAULT;

    // ---- 多编组车队：列车ID → 车厢数 ----
    // 解析 "--formation-plan 1:4,2:6"。引擎的每列车定员条件
    // (COND_TRAIN_CAPACITY_BASE + trainID) 本来就支持逐车独立，因此"不同编组"在这里
    // 体现为"逐车不同定员" = 车厢数 × CAPACITY_PER_CAR。
    // 注意（如实标注，不夸大）：车厢数/车门数在引擎里是编译期常量 COND_TRAIN_CAR_COUNT = 4，
    // 且车门条件 ID 依赖它；因此本选项改变的是**运力**，不是"站台上真的有 6 节车厢"。
    // 真正的"不同车厢数"需要改内核（见交付说明的"仍需内核支持"一节）。
    // parseKV 返回的是 vector<pair>（它同时被发车间隔计划与时刻调整复用）；
    // ParseFormationPlan 顺带完成范围夹取。这里的键值语义是 **列车ID → 车厢数**。
    std::map<int, int> formation = ParseFormationPlan(opt.formationPlan);

    std::vector<std::pair<int, int> > hwPlan = parseKV(opt.headwayPlan);
    // 保证按时刻升序（parseKV 保持输入顺序；这里排序以防用户乱序输入）
    for (size_t i = 0; i + 1 < hwPlan.size(); ++i)
        for (size_t j = 0; j + 1 < hwPlan.size() - i; ++j)
            if (hwPlan[j].first > hwPlan[j + 1].first) {
                std::pair<int, int> tmp = hwPlan[j]; hwPlan[j] = hwPlan[j + 1]; hwPlan[j + 1] = tmp;
            }

    std::vector<int> skipIdx = parseInts(opt.skipServices);
    std::vector<std::pair<int, int> > offsets = parseKV(opt.trainOffsets);   // trainID -> delta

    // 快车停站方案
    std::vector<int> exp = parseInts(opt.expressStations);
    std::sort(exp.begin(), exp.end());
    for (size_t i = 0; i < exp.size(); ++i) R.expressPattern.push_back(std::make_pair(exp[i], 0));

    Rng rng(opt.seed);

    for (int dir = 1; dir >= -1; dir -= 2) {
        int origin = GetFirstStation(dir);

        // ---- 该方向的发车时刻序列（由发车间隔计划推出）----
        std::vector<int> departures;
        {
            int t = 0;
            while (t < sim.SimulationTime) {
                departures.push_back(t);
                int hw = HeadwayAt(hwPlan, t, TRAIN_SERVICE_INTERVAL);
                t += hw;
            }
        }

        for (size_t i = 0; i < departures.size(); ++i) {
            // 停运班次
            bool skipThis = false;
            for (size_t k = 0; k < skipIdx.size(); ++k) if (skipIdx[k] == (int)i) skipThis = true;
            if (skipThis) { ++R.skippedServices; continue; }

            // 是否本班为快车
            bool isExpress = (!exp.empty()) && (opt.expressRatio > 0.0) &&
                             (rng.next01() < opt.expressRatio);

            // 大小交路：一部分列车只在 [a,b] 区段内运行（上行 a→b，下行 b→a）
            bool isShort = false;
            int  originS = origin, termS = -1;
            if (opt.shortTurnFrom > 0 && opt.shortTurnTo > opt.shortTurnFrom &&
                rng.next01() < opt.shortTurnRatio) {
                isShort = true;
                originS = (dir > 0) ? opt.shortTurnFrom : opt.shortTurnTo;
                termS   = (dir > 0) ? opt.shortTurnTo   : opt.shortTurnFrom;
                ++R.shortTurns;
            }

            int trainID = sim.NextTrainID++;
            R.trainDir[trainID] = dir;

            // 本列车的编组车厢数：0 = 未指定（用引擎默认 4 节）
            int carsThis = 0;
            std::map<int, int>::iterator fIt = formation.find(trainID);
            if (fIt != formation.end()) carsThis = fIt->second;
            // 登记进 test01 的**可变编组表**：内核的门车条件循环会按它取车厢数，
            // 从而让"不同列车不同车厢数"在引擎内部真正成立（未登记的车回退默认 4）。
            if (carsThis > 0) TrainCarCountTable()[trainID] = carsThis;

            Train train;
            train.TrainID = trainID;
            train.Direction = dir;
            train.CurrentStationID = -1;
            train.NextStationID = originS;
            train.PrevStationID = -1;
            train.Status = TRAIN_RUNNING;
            train.ArriveTime = -1;
            train.DepartTime = -1;
            // 终到站：小交路列车止于区段终点 termS（全线车为 -1 → 内核按方向取线路端站）。
            // 这个字段是"短交路幽灵车"的修复关键：内核据此在 termS 走终点流程（强制下车+释放资源）。
            train.TerminalStation = (termS > 0) ? termS : 0;
            // 编组车厢数：0 = 用默认（COND_TRAIN_CAR_COUNT）；非 0 时逐车可变编组生效
            train.Cars = carsThis;
            sim.Trains[trainID] = train;
            // 该列车的定员：填了编组按"车厢数 × 每车厢定员"算，否则用全局 --capacity / 引擎默认
            int trainCap = cap;
            if (carsThis > 0) trainCap = carsThis * CAPACITY_PER_CAR;
            sim.ConditionValues[GetTrainCapacityCond(trainID)] = trainCap;
            // 逐车车门条件：按**该车实际车厢数**建立（可变编组）
            for (int car = 0; car < GetTrainCarCount(trainID); ++car)
                sim.ConditionValues[GetDoorClearCond(trainID, car)] = COND_DOOR_CLEAR_SUM;
            // 记录逐车实际定员与编组，供导出段算满载率与前端展示
            R.trainCapacity[trainID] = trainCap;
            R.trainCars[trainID] = GetTrainCarCount(trainID);

            // 记录本班次的"服务概要"，供时刻表生成完毕后求解车底周转/安全间隔约束。
            // 到站时刻用主机自建时刻表的同一算法（区间 SEC + 停站 STOP），保证与铺下的事件一致。
            int ssIndex = -1;
            {
                ServiceSpec ss;
                ss.trainID = trainID;
                ss.dir = dir;
                ss.origin = originS;
                // 终到站：小交路取区段终点，否则取方向端站
                ss.terminal = (termS > 0) ? termS : GetFirstStation(-dir);
                ss.depart = 0;              // 在下面铺事件时回填（首站到达/发车时刻）
                ss.arriveTerminal = 0;
                R.trainServices.push_back(ss);
                ssIndex = (int)R.trainServices.size() - 1;
            }

            // 单车时刻调整
            int offset = 0;
            for (size_t k = 0; k < offsets.size(); ++k)
                if (offsets[k].first == trainID) offset = offsets[k].second;

            // ---- 逐站铺 50/51 事件 ----
            // 行程时间按"区间数 × SEC + 停站数 × STOP"累计：
            //   站站停时 区间数 = 停站数 = k → 退化为 (SEC+STOP)*k，与引擎解析式逐项一致。
            int station = originS, hops = 0, stops = 0, k = 0;
            while (station != -1) {
                bool stopHere = true;
                if (isExpress) {
                    stopHere = false;
                    for (size_t e = 0; e < exp.size(); ++e) if (exp[e] == station) { stopHere = true; break; }
                    if (k == 0) stopHere = true;               // 始发站必停
                }
                if (station == termS) stopHere = true;          // 折返站必停

                if (stopHere) {
                    int base = departures[i] + SEC * hops + STOP * stops + offset;
                    int baseDep = base + STOP;
                    // 到发扰动：先扰动到达，再由「扰动后的到达 + 停站时间（含少量停站波动）」得到发车，
                    // 保证 dep >= arr（否则会生成到发倒挂的非法时刻表）。
                    int arr = rng.jitter(base, opt.jitterSec);
                    int dwellJit = (opt.jitterSec > 0) ? rng.jitter(0, opt.jitterSec / 2) : 0;
                    int dep = arr + STOP + dwellJit;
                    if (dep < arr) dep = arr;
                    // 计划只记录**会在仿真窗口内执行**的停站（事件时间戳 > SimulationTime 的停站
                    // 永远不会被执行，若照记会被误算成巨大偏差）。
                    // 注意：事件仍然照常入队 —— 必须与引擎 GenerateTrainTimetable 的事件数/UID
                    // 序列完全一致，否则同时间戳事件的排序tie-break 会改变，仿真结果漂移。
                    if (arr < sim.SimulationTime)
                        R.plan[trainID][station] = std::make_pair(base, baseDep);

                    // 回填服务概要的起发/终到时刻（供车底周转与安全间隔约束求解）。
                    // 用**未加扰动**的基准时刻：约束校核针对"计划"（扰动属执行层不确定性）。
                    // 两个坑（都实测踩过）：
                    //   ① 终到时刻不能用 `station == termS` 判断 —— 全线车的 termS = -1，
                    //      那样写会让它们的终到时刻恒为 0，车底复用会在 t=0 处"凭空可复用"；
                    //   ② 也不能在"第一次遇到 terminal 站"时回填 —— 小交路列车的 originS 本身
                    //      就可能等于 terminal（下行 b→a 时 originS = b = terminal），
                    //      于是终到时刻被写成**始发站**的到达时刻。
                    // 这里改为：每站都推进 terminal/arriveTerminal，循环结束时它们自然就是
                    // 「本班次最后一个停站」的站号与到达时刻。
                    if (ssIndex >= 0) {
                        if (station == originS) R.trainServices[ssIndex].depart = baseDep;
                        R.trainServices[ssIndex].terminal = station;
                        R.trainServices[ssIndex].arriveTerminal = base;
                    }

                    TrainArrive* a = new TrainArrive(sim.NextEventUID++, trainID, station);
                    a->EventCategory = CATEGORY_NORMAL;
                    a->Status = EVENT_PENDING;
                    a->Constraint.EarliestTime = arr;
                    a->Constraint.LatestTime = arr;
                    a->Constraint.TimeArrangementReq = arr;
                    a->Timestamp = arr;
                    a->Priority = PRIORITY_HIGH;
                    sim.EnqueueEvent(a); ++R.eventsMade;

                    TrainDepart* d = new TrainDepart(sim.NextEventUID++, trainID, station);
                    d->EventCategory = CATEGORY_NORMAL;
                    d->Status = EVENT_PENDING;
                    d->Constraint.EarliestTime = dep;
                    d->Constraint.LatestTime = dep;
                    d->Constraint.TimeArrangementReq = dep;
                    d->Timestamp = dep;
                    d->Priority = PRIORITY_HIGH;
                    sim.EnqueueEvent(d); ++R.eventsMade;

                    ++stops;
                }

                if (station == termS) break;                    // 折返：本班到此为止
                int nxt = GetNextStationID(dir, station);
                if (nxt == -1) break;
                ++hops;
                station = nxt;
                ++k;
            }
            if (isExpress) ++R.expressTrains;
            ++R.trainsMade;
        }
    }

    // 全部班次铺完后，求解车底周转与安全间隔约束（结论随 dataset.json 一起导出）
    ComputeConstraints(R.trainServices, opt.minTurnaroundSec, opt.minHeadwaySec,
                       opt.maxFleetSize, R.constraints);
}


// ============================================================================
//  导入时刻表：把外部线路/列车数据的时刻表**直接铺成引擎事件**
// ============================================================================
// 【与 GenerateScenarioTimetable 的关系】
//   · GenerateScenarioTimetable：**按规则生成**时刻表（发车间隔/快慢车/小交路/扰动）；
//   · 本函数：**按数据铺**时刻表（逐车逐站照抄导入的到发时刻）。
//   二者互斥：给了 --timetable-file 就不再生成。**站台铺事件的那一段代码是同一套写法**
//   （同样的 TrainArrive/TrainDepart、同样的优先级与约束字段），因此不会出现
//   "导入路径少设了某个字段"这类只在某个分支才发作的隐性缺陷。
//
// 【为什么放在引擎主机而不是内核】
//   与 GenerateScenarioTimetable 同理：时刻表本身是"给定计划"，
//   内核只认事件；把"计划从哪来"留在主机，test01 依然一行不改。
struct ImportStopRec {
    int station;
    int arrive;
    int depart;
};

struct ImportedTimetable {
    std::map<int, std::vector<ImportStopRec> > stops;   // trainID -> 停站（按文件出现顺序）
    std::map<int, int> direction;                       // trainID -> ±1
    std::map<int, int> capacity;                        // trainID -> 定员（0=未给）
    std::map<int, int> cars;                            // trainID -> 车厢数（0=未给）
    int stopCount;
    ImportedTimetable() : stopCount(0) {}
};

// 读取前端生成的中间 CSV。列（表头必须存在，顺序无关）：
//   trainID, direction, station, arrive, depart, capacity, cars, service
// 返回 false 时 msg 给出**可读的中文原因**（含行号），而不是让引擎静默跑空表 ——
// 静默是这类导入功能最危险的失败方式：界面会显示"运行成功"，但一条运行线都没有。
static bool LoadTimetableFile(const std::string& path, ImportedTimetable& out, std::string& msg)
{
    std::ifstream f(path.c_str());
    if (!f.is_open()) {
        msg = "无法打开导入时刻表文件：" + path;
        return false;
    }
    std::string line;
    if (!std::getline(f, line)) {
        msg = "导入时刻表文件为空：" + path;
        return false;
    }
    // ---- 表头 ----
    std::vector<std::string> head = tf::splitCSV(line);
    std::map<std::string, int> idx;
    for (size_t i = 0; i < head.size(); ++i) idx[head[i]] = (int)i;
    const char* need[] = { "trainID", "station", "arrive", "depart" };
    for (int i = 0; i < 4; ++i) {
        if (idx.find(need[i]) == idx.end()) {
            msg = std::string("导入时刻表缺少必需列：") + need[i]
                + "（需要表头 trainID,direction,station,arrive,depart[,capacity,cars,service]）";
            return false;
        }
    }
    std::map<std::string, int>::iterator it;
    const int iTrain = idx["trainID"], iSt = idx["station"];
    const int iArr = idx["arrive"], iDep = idx["depart"];
    it = idx.find("direction"); const int iDir = (it != idx.end()) ? it->second : -1;
    it = idx.find("capacity");  const int iCap = (it != idx.end()) ? it->second : -1;
    it = idx.find("cars");      const int iCars = (it != idx.end()) ? it->second : -1;

    int ln = 1;
    while (std::getline(f, line)) {
        ++ln;
        if (tf::trim(line).empty()) continue;
        std::vector<std::string> c = tf::splitCSV(line);
        if ((int)c.size() <= iDep) {
            msg = "导入时刻表第 " + tf::I(ln) + " 行字段不足（需要至少 "
                + tf::I(iDep + 1) + " 列）";
            return false;
        }
        int tid = tf::toIntOr(c[iTrain], -1);
        int st  = tf::toIntOr(c[iSt], -1);
        if (tid <= 0) {
            msg = "导入时刻表第 " + tf::I(ln) + " 行的列车号非法：" + c[iTrain];
            return false;
        }
        // 站号越界必须**硬失败**：引擎线路是 1..LINE_STATION_COUNT，
        // 越界站号会被内核当成不存在的站，静默丢弃停站但不报错。
        if (st < 1 || st > LINE_STATION_COUNT) {
            msg = "导入时刻表第 " + tf::I(ln) + " 行的站号 " + tf::I(st)
                + " 越界：当前线路为 1.." + tf::I(LINE_STATION_COUNT)
                + "（站数可用 --station-count 调整；导入表必须落在该范围内）";
            return false;
        }
        ImportStopRec r;
        r.station = st;
        r.arrive = tf::toIntOr(c[iArr], -1);
        r.depart = tf::toIntOr(c[iDep], -1);
        if (r.arrive < 0) {
            msg = "导入时刻表第 " + tf::I(ln) + " 行的到达时刻非法：" + c[iArr];
            return false;
        }
        if (r.depart < 0) r.depart = r.arrive;
        if (r.depart < r.arrive) {
            msg = "导入时刻表第 " + tf::I(ln) + " 行到发倒挂：到达 " + tf::I(r.arrive)
                + " > 发车 " + tf::I(r.depart);
            return false;
        }
        if (out.stops.find(tid) == out.stops.end() && iDir >= 0 && (int)c.size() > iDir)
            out.direction[tid] = tf::toIntOr(c[iDir], 0);
        if (out.capacity.find(tid) == out.capacity.end() && iCap >= 0 && (int)c.size() > iCap)
            out.capacity[tid] = tf::toIntOr(c[iCap], 0);
        if (out.cars.find(tid) == out.cars.end() && iCars >= 0 && (int)c.size() > iCars)
            out.cars[tid] = tf::toIntOr(c[iCars], 0);
        out.stops[tid].push_back(r);
        ++out.stopCount;
    }
    if (out.stops.empty()) {
        msg = "导入时刻表里没有任何停站记录：" + path;
        return false;
    }
    return true;
}

// 按导入的时刻表铺事件。**返回值通过 msg 报告失败原因**（调用方负责退出码）。
static void GenerateImportedTimetable(Simulation& sim, const Options& opt,
                                      TimetableResult& R, std::string& msg)
{
    ImportedTimetable imp;
    if (!LoadTimetableFile(opt.timetableFile, imp, msg)) return;

    const int capDflt = (opt.trainCapacity > 0) ? opt.trainCapacity : TRAIN_CAPACITY_DEFAULT;
    // 编组计划仍然生效（导入数据没给车厢数时兜底用）—— 这样"导入时刻表 + 多编组"
    // 可以叠加使用，而不是互斥。
    std::map<int, int> formation = ParseFormationPlan(opt.formationPlan);

    // 按列车号升序铺设：与解析式路径"上行先、下行后"的顺序无关，
    // 但**必须确定**，否则同时间戳事件在队列里的 tie-break 会随 map 迭代顺序漂移。
    for (std::map<int, std::vector<ImportStopRec> >::iterator it = imp.stops.begin();
         it != imp.stops.end(); ++it) {
        const int trainID = it->first;
        std::vector<ImportStopRec>& recs = it->second;
        // 同一列车在文件里重复出现的站：**后出现的覆盖先出现的**
        // （Python 侧已拦，这里是纵深防御；不静默产生两个同站事件）
        std::map<int, ImportStopRec> byStation;
        for (size_t i = 0; i < recs.size(); ++i) byStation[recs[i].station] = recs[i];

        // 方向：文件给了就用；没给则按首末站推断（与 Python 侧同口径）
        int dir = 0;
        std::map<int, int>::iterator dIt = imp.direction.find(trainID);
        if (dIt != imp.direction.end() && (dIt->second == 1 || dIt->second == -1)) dir = dIt->second;
        if (dir == 0) {
            int firstSt = byStation.begin()->first;
            int lastSt = byStation.rbegin()->first;
            dir = (lastSt >= firstSt) ? 1 : -1;
        }

        // 定员：优先导入值，其次多编组计划，最后全局默认
        int carsThis = 0;
        std::map<int, int>::iterator cIt = imp.cars.find(trainID);
        if (cIt != imp.cars.end() && cIt->second > 0) carsThis = cIt->second;
        if (carsThis <= 0) {
            std::map<int, int>::iterator fIt = formation.find(trainID);
            if (fIt != formation.end()) carsThis = fIt->second;
        }
        if (carsThis > 0) {
            if (carsThis < FORMATION_CAR_MIN) carsThis = FORMATION_CAR_MIN;
            if (carsThis > FORMATION_CAR_MAX) carsThis = FORMATION_CAR_MAX;
            TrainCarCountTable()[trainID] = carsThis;
        }
        // 定员优先级：**导入的显式定员 > 编组折算 > 全局默认**。
        // 顺序不能反 —— 实测踩过：导入表里给了 capacity=1600 且 cars=4，
        // 若先按"车厢数 × 每车厢定员"折算，就会把显式定员覆盖成 2000，
        // 于是"我在表里改了定员"完全不生效，而界面上看不出任何异常。
        // 口径：同时给了 capacity 与 cars 时，**以用户明确写的 capacity 为准**；
        //      只给 cars 时才按车厢数折算（与 --formation-plan 同口径）。
        int trainCap = capDflt;
        std::map<int, int>::iterator pIt = imp.capacity.find(trainID);
        bool hasCap = (pIt != imp.capacity.end() && pIt->second > 0);
        if (hasCap) trainCap = pIt->second;
        else if (carsThis > 0) trainCap = carsThis * CAPACITY_PER_CAR;

        // ---- 建列车实体 ----
        Train train;
        train.TrainID = trainID;
        train.Direction = dir;
        train.CurrentStationID = -1;
        train.NextStationID = byStation.begin()->first;   // 首个停站即始发站
        train.PrevStationID = -1;
        train.Status = TRAIN_RUNNING;
        train.ArriveTime = -1;
        train.DepartTime = -1;
        // 终到站：导入数据里"最后一个停站"就是终到站。
        // 这个字段是终点清理流程的开关（内核据此强制下车并释放资源），
        // 给小交路/区间车用；全线车给它也无害（内核本来就按方向找端站）。
        train.TerminalStation = byStation.rbegin()->first;
        train.Cars = carsThis;
        sim.Trains[trainID] = train;
        if (trainID >= sim.NextTrainID) sim.NextTrainID = trainID + 1;

        sim.ConditionValues[GetTrainCapacityCond(trainID)] = trainCap;
        for (int car = 0; car < GetTrainCarCount(trainID); ++car)
            sim.ConditionValues[GetDoorClearCond(trainID, car)] = COND_DOOR_CLEAR_SUM;
        R.trainDir[trainID] = dir;
        R.trainCapacity[trainID] = trainCap;
        R.trainCars[trainID] = GetTrainCarCount(trainID);

        // ---- 逐站铺 50/51 事件 ----
        // 只铺"还会在仿真窗口内执行"的停站吗？**不**。这与 GenerateScenarioTimetable
        // 的处理保持一致：事件照常入队（时间戳超出窗口的事件永远不会被 Pop，
        // 不会影响推演结果），但**计划时刻表**只记录窗口内的停站 ——
        // 否则前端会把它们算成巨大偏差。
        ServiceSpec ss;
        ss.trainID = trainID;
        ss.dir = dir;
        ss.origin = byStation.begin()->first;
        ss.terminal = byStation.rbegin()->first;
        ss.depart = 0;
        ss.arriveTerminal = 0;
        R.trainServices.push_back(ss);
        int ssIndex = (int)R.trainServices.size() - 1;

        for (std::map<int, ImportStopRec>::iterator s = byStation.begin();
             s != byStation.end(); ++s) {
            const ImportStopRec& r = s->second;
            TrainArrive* a = new TrainArrive(sim.NextEventUID++, trainID, r.station);
            a->EventCategory = CATEGORY_NORMAL;
            a->Status = EVENT_PENDING;
            a->Constraint.EarliestTime = r.arrive;
            a->Constraint.LatestTime = r.arrive;
            a->Constraint.TimeArrangementReq = r.arrive;
            a->Timestamp = r.arrive;
            a->Priority = PRIORITY_HIGH;
            sim.EnqueueEvent(a); ++R.eventsMade;

            TrainDepart* d = new TrainDepart(sim.NextEventUID++, trainID, r.station);
            d->EventCategory = CATEGORY_NORMAL;
            d->Status = EVENT_PENDING;
            d->Constraint.EarliestTime = r.depart;
            d->Constraint.LatestTime = r.depart;
            d->Constraint.TimeArrangementReq = r.depart;
            d->Timestamp = r.depart;
            d->Priority = PRIORITY_HIGH;
            sim.EnqueueEvent(d); ++R.eventsMade;

            if (r.arrive < sim.SimulationTime)
                R.plan[trainID][r.station] = std::make_pair(r.arrive, r.depart);
            if (r.station == ss.origin) R.trainServices[ssIndex].depart = r.depart;
            R.trainServices[ssIndex].terminal = r.station;
            R.trainServices[ssIndex].arriveTerminal = r.arrive;
        }
        // 停站在仿真窗口开始前就已全部结束的列车：事件入队也无法执行，
        // 把它从 sim.Trains 里删掉，避免导出出现"永远在区间里"的幽灵车。
        if (R.plan.find(trainID) == R.plan.end()) {
            sim.Trains.erase(trainID);
            if (!R.trainServices.empty()) R.trainServices.pop_back();
        }
        ++R.trainsMade;
    }

    // 全部班次铺完后，与解析式路径一样求解车底周转与安全间隔约束
    ComputeConstraints(R.trainServices, opt.minTurnaroundSec, opt.minHeadwaySec,
                       opt.maxFleetSize, R.constraints);
}

// 解析 "kind:at:a:b" —— 例：offline:3600:12（T=3600 时列车 12 掉线清退）
//                        skip:-1:12:7（列车 12 跳过站 7）
//                        evacuate:5400:5:0（T=5400 时车站 5 紧急疏散）
static bool parsePerturb(const std::string& s, Options::Perturb& p)
{
    std::vector<std::string> tok;
    size_t i = 0;
    while (i <= s.size()) {
        size_t j = s.find(':', i);
        if (j == std::string::npos) j = s.size();
        tok.push_back(s.substr(i, j - i));
        i = j + 1;
    }
    if (tok.size() < 3) return false;
    p.kind = tok[0];
    p.at = std::atoi(tok[1].c_str());
    p.a = std::atoi(tok[2].c_str());
    p.b = (tok.size() > 3) ? std::atoi(tok[3].c_str()) : 0;
    if (p.kind != "offline" && p.kind != "skip" && p.kind != "evacuate") return false;
    return true;
}

static bool parseArgs(int argc, char** argv, Options& opt)
{
    for (int i = 1; i < argc; ++i) {
        std::string a = argv[i];
        const char* v = (i + 1 < argc) ? argv[i + 1] : nullptr;
        if (a == "--schedule"    && v) { opt.schedule = v; ++i; }
        else if (a == "--out"    && v) { opt.outDir = v; ++i; }
        else if (a == "--sim-seconds" && v) { opt.simSeconds = std::atoi(v); ++i; }
        else if (a == "--steps"  && v) { opt.maxSteps = std::atoi(v); ++i; }
        else if (a == "--group-mode" && v) { opt.groupMode = std::atoi(v); ++i; }
        else if (a == "--trace-stations" && v) {
            opt.traceStations.clear();
            std::string s = v;
            size_t p = 0;
            while (p < s.size()) {
                size_t q = s.find(',', p);
                if (q == std::string::npos) q = s.size();
                std::string tok = s.substr(p, q - p);
                if (!tok.empty()) opt.traceStations.push_back(std::atoi(tok.c_str()));
                p = q + 1;
            }
            ++i;
        }
        else if (a == "--trace-from" && v) { opt.traceFrom = std::atoi(v); ++i; }
        else if (a == "--trace-to"   && v) { opt.traceTo   = std::atoi(v); ++i; }
        else if (a == "--trace-step" && v) { opt.traceStep = std::atoi(v); ++i; }
        else if (a == "--series-step" && v) { opt.seriesStep = std::atoi(v); ++i; }
        else if (a == "--stage-seconds" && v) { opt.stageSeconds = std::atoi(v); ++i; }
        // ---- 线路拓扑（运行期站数）----
        else if (a == "--station-count" && v) { opt.stationCount = std::atoi(v); ++i; }
        // ---- 运营场景（时刻表由本主机自建）----
        else if (a == "--headway-plan" && v) { opt.headwayPlan = v; ++i; }
        else if (a == "--jitter" && v) { opt.jitterSec = std::atoi(v); ++i; }
        else if (a == "--seed" && v) { opt.seed = (unsigned int)std::strtoul(v, nullptr, 10); ++i; }
        else if (a == "--short-turn" && v) {
            std::vector<int> ab = parseInts(v);
            if (ab.size() >= 2) { opt.shortTurnFrom = ab[0]; opt.shortTurnTo = ab[1]; }
            // 只给起点时，终点先记 0（= "到线路末端"），等站数确定后再解析
            else if (ab.size() == 1) { opt.shortTurnFrom = ab[0]; opt.shortTurnTo = 0; }
            ++i;
        }
        else if (a == "--short-turn-ratio" && v) { opt.shortTurnRatio = std::atof(v); ++i; }
        else if (a == "--express" && v) { opt.expressStations = v; ++i; }
        else if (a == "--express-ratio" && v) { opt.expressRatio = std::atof(v); ++i; }
        else if (a == "--skip-services" && v) { opt.skipServices = v; ++i; }
        else if (a == "--train-offset" && v) { opt.trainOffsets = v; ++i; }
        else if (a == "--capacity" && v) { opt.trainCapacity = std::atoi(v); ++i; }
        // 候车区安全容量：把内核里**已存在但被初始化成 10000（等于关闭）**的站台容量硬门控
        // (COND_PLATFORM_CAPACITY) 真正打开。语义见 PassengerGenerationEvents.h：进站事件在
        // platCap < 1 时会等待 1 s 重试，即"站台满了就不让再进站"。
        else if (a == "--platform-capacity" && v) { opt.platformCapacity = std::atoi(v); ++i; }
        // 多编组："列车ID:车厢数" 逗号分隔。整车定员 = 车厢数 × CAPACITY_PER_CAR。
        else if (a == "--formation-plan" && v) { opt.formationPlan = v; ++i; }
        // ---- 导入时刻表（线路/列车导入；与上面"按规则生成"互斥）----
        else if (a == "--timetable-file" && v) { opt.timetableFile = v; ++i; }
        else if (a == "--imported-trains" && v) { opt.importedTrainCount = std::atoi(v); ++i; }
        else if (a == "--imported-stops" && v) { opt.importedStopCount = std::atoi(v); ++i; }
        // ---- 约束模型（课题：折返约束 / 车底周转约束 / 安全行车约束）----
        else if (a == "--min-turnaround" && v) { opt.minTurnaroundSec = std::atoi(v); ++i; }
        else if (a == "--min-headway" && v) { opt.minHeadwaySec = std::atoi(v); ++i; }
        else if (a == "--max-fleet" && v) { opt.maxFleetSize = std::atof(v); ++i; }
        // ---- 折返作业（真正进事件调度；与 --min-turnaround 的"事后校核"不同）----
        else if (a == "--turnback" && v) { opt.turnback = std::atoi(v); ++i; }
        else if (a == "--turnback-time" && v) { opt.turnbackTime = std::atoi(v); ++i; }
        else if (a == "--turnback-tracks" && v) { opt.turnbackTracks = std::atoi(v); ++i; }
        else if (a == "--turnback-file" && v) { opt.turnbackFile = v; ++i; }
        // ---- 走行速度分布（G9；默认与改动前逐位一致）----
        else if (a == "--walk-jitter" && v) { opt.walkJitter = std::atof(v); ++i; }
        else if (a == "--walk-seed" && v) { opt.walkSeed = (unsigned int)std::strtoul(v, nullptr, 10); ++i; }
        else if (a == "--walk-time-jitter" && v) { opt.walkTimeJitter = std::atof(v); ++i; }
        else if (a == "--walk-slow-ratio" && v) { opt.walkSlowRatio = std::atof(v); ++i; }
        else if (a == "--walk-slow-factor" && v) { opt.walkSlowFactor = std::atof(v); ++i; }
        else if (a == "--entrance-walk" && v) { opt.entranceWalkSec = std::atoi(v); ++i; }
        else if (a == "--entrance-walk-spread" && v) { opt.entranceWalkSpreadSec = std::atoi(v); ++i; }
        else if (a == "--perturb" && v) {
            Options::Perturb p;
            if (parsePerturb(v, p)) opt.perturbs.push_back(p);
            else std::fprintf(stderr, "[warn] 无法解析扰动参数: %s\n", v);
            ++i;
        }
        else if (a == "--quiet") { opt.quiet = true; }
        else if (a == "--help" || a == "-h") { return false; }
    }
    if (opt.outDir.empty()) opt.outDir = ".";
    return true;
}

// ============================================================================
//  线路拓扑：需求表站号越界校验
// ----------------------------------------------------------------------------
//  为什么必须**硬失败**：内核的 LoadPassengerSchedule 不做站号范围校验。
//  站号超出 1..N 时乘客照常被生成、事件2 照常触发、进站闸机照常扣减，
//  但该站永远等不到列车 —— 最后以"等待超时弃乘"收场。
//  指标看着有数，实际上是一批乘客被静默丢弃。这类"看着对、其实错"的失败必须拦住。
//
//  只校验**高侧越界**（站号 > N）：这正是改变拓扑后会出现的形态；
//  低侧（0 / 负数）属于既有数据质量问题，与拓扑无关，不在本函数职责内。
// ============================================================================
static bool ValidateScheduleStations(const std::string& path, int stationCount, std::string& msg)
{
    if (stationCount <= 0) return true;
    std::ifstream f(path.c_str());
    if (!f.is_open()) { msg = "无法打开需求计划表：" + path; return false; }

    std::string line;
    long ln = 0;
    bool header = true;
    int maxSeen = 0;
    int badLine = 0, badStart = 0, badDest = 0;

    while (std::getline(f, line)) {
        ++ln;
        if (tf::trim(line).empty()) continue;
        if (header) { header = false; continue; }   // 与内核同口径：首行视为表头

        std::vector<std::string> c = tf::splitCSV(line);
        if (c.size() < 3) continue;
        int st = tf::toIntOr(c[1], 0);
        int ds = tf::toIntOr(c[2], 0);
        if (st > maxSeen) maxSeen = st;
        if (ds > maxSeen) maxSeen = ds;

        if (st > stationCount) { badLine = (int)ln; badStart = st; badDest = ds; break; }
        if (ds > stationCount) { badLine = (int)ln; badStart = st; badDest = ds; break; }
    }

    if (badLine > 0) {
        msg = "需求计划表第 " + tf::I(badLine) + " 行站号越界（起点 " + tf::I(badStart)
            + " / 终点 " + tf::I(badDest) + "），当前线路拓扑只有 1.." + tf::I(stationCount)
            + " 站（全表最大站号 " + tf::I(maxSeen) + "）。"
              "请按新拓扑重新生成需求表，或把 --station-count 改到 >= " + tf::I(maxSeen) + "。";
        return false;
    }
    return true;
}

static void usage()
{
    std::printf(
        "tf_export —— test01 引擎主机/导出器（新前端唯一引擎适配层）\n"
        "用法: tf_export [选项]\n"
        "  --schedule <csv>        乘客出行计划表（默认 <test01>/passenger_schedule.csv）\n"
        "  --out <dir>             JSON 输出目录（默认当前目录）\n"
        "  --sim-seconds <n>       仿真总时长（秒，默认 11000）\n"
        "  --steps <n>             最大步数（默认 1000000）\n"
        "  --group-mode <0|1>      0=关闭分组 1=按段分组（默认 1）\n"
        "  --trace-stations <a,b>  导出平台轨迹的站台（默认 5）\n"
        "  --trace-from <t>        轨迹窗口起点（默认 0）\n"
        "  --trace-to <t>          轨迹窗口终点（默认仿真结束）\n"
        "  --trace-step <n>        轨迹位置采样间隔（刻，默认 1）\n"
        "  --series-step <n>       时间序列采样间隔（刻，默认 10）\n"
        "  --stage-seconds <n>     阶段时长（秒，默认 900；0=不分阶段）\n"
        "  ---- 线路拓扑（运行期改站数；不指定时与改动前逐位一致）----\n"
        "  --station-count <n>     线路车站数（2..64，默认 20）：改的是**运行期拓扑**，\n"
        "                          站号 1..n、单程 = 100×(n-1)+30×n 秒，端站自动具备折返条件；\n"
        "                          需求表里出现 > n 的站号会**硬失败**（避免乘客被静默丢弃）\n"
        "  ---- 运营场景（时刻表由本主机自建，不修改 test01）----\n"
        "  --headway-plan <p>      发车间隔计划 \"0:200,3600:150,7200:250\"（秒:间隔）\n"
        "                          默认 200 s 恒定；加密=加开、抽疏=停运\n"
        "  --jitter <s>            到发时间扰动幅度（±秒，默认 0）\n"
        "  --seed <n>              扰动随机种子（默认 20261006，保证可复现）\n"
        "  --short-turn <a,b>      小交路区段 [a,b]（上行 a→b，下行 b→a）\n"
        "  --short-turn-ratio <r>  折返列车比例 0~1（默认 0.5）\n"
        "  --express <1,5,9,...>   快车停站方案（站号列表）\n"
        "  --express-ratio <r>     快车比例 0~1（默认 0）\n"
        "  --skip-services <i,j>   停运班次（方向内序号，从 0 起）\n"
        "  --train-offset <id:±s>  单车时刻调整 \"5:+60,9:-30\"\n"
        "  --capacity <n>          列车定员（默认 2000；用于编组规模/容量约束试验）\n"
        "  --platform-capacity <n> 候车区安全容量（人；0=不限制，即引擎默认 10000）\n"
        "  --formation-plan <p>    多编组 \"列车ID:车厢数\"，如 \"1:8,3:2\"/不填=统一 4 车厢\n"
        "  --min-turnaround <s>    折返作业时间下限（秒，0=不校核）—— **仅事后校核，不改变推演**\n"
        "  --min-headway <s>       最小追踪间隔（秒，0=不校核）—— 仅事后校核\n"
        "  --max-fleet <n>         可用车底数上限（0=不限）—— 仅事后校核\n"
        "  ---- 折返作业（真正进入事件调度；默认关闭）----\n"
        "  --turnback <0|1>        1=开启折返：列车到端站不再销毁，而是占用折返线→等待\n"
        "                          折返作业→换端→按反方向续跑（默认 0=基线口径）\n"
        "  --turnback-time <s>     折返作业耗时（秒，默认 180），作用于两端终点站\n"
        "  --turnback-tracks <n>   每端折返线/存车线条数（默认 2）；不足时列车站台等待并重试\n"
        "  --turnback-file <conf>  LineStation 配置（key=value，可含 line.turnback.enabled 等）\n"
        "     注意：--turnback 与 --min-turnaround 是两件事 —— 前者改推演，后者只报数。\n"
        "  ---- 走行速度分布（不确定性建模；默认与改动前逐位一致）----\n"
        "  --walk-jitter <j>       期望速率个体差异幅度 J（默认 0.30 = ±15%）；\n"
        "                          j=0 表示人人同速（关闭走行异质性）\n"
        "  --walk-seed <n>         走行抽样的随机种子（默认 0 = 与改动前逐位一致）；\n"
        "                          换 seed 即换一组「谁走得快」的排序，同 seed 完全可复现\n"
        "  --walk-time-jitter <j>  连续异质性幅度（默认 0 = 关闭，逐位兼容）；\n"
        "  --walk-slow-ratio <r>   慢速乘客（老人/带行李）比例 0~1（默认 0 = 无慢速子群）\n"
        "  --walk-slow-factor <f>  慢速乘客走行/上车速度系数（<1 更慢，默认 1.0）\n"
        "  --entrance-walk <s>     出入口→闸机基准走行时间（秒；<=0 = 不启用，沿用旧 2 s）\n"
        "  --entrance-walk-spread <s> 每个出入口递增秒数（位置差异，默认 0）\n"
        "                          >0 时走行耗时 = 基础值 × (1 + j·(u−0.5))，u 为带种子的哈希\n"
        "  ---- 导入时刻表（与上面\"按规则生成\"互斥；线路/列车导入）----\n"
        "  --timetable-file <csv>  逐站逐车的时刻表，表头：\n"
        "                          trainID,direction,station,arrive,depart[,capacity,cars,service]\n"
        "                          给了它就**完全取代**发车间隔/快慢车等生成规则\n"
        "                          （站号必须落在 1..LINE_STATION_COUNT，否则直接报错退出）\n"
        "  --imported-trains <n>   导入班次数（仅写入 dataset.json 供溯源）\n"
        "                          注意：线路名等**非 ASCII 文本不要走命令行** ——\n"
        "                          Windows 子进程 argv 按 ANSI 代码页解码，会把 UTF-8 的\n"
        "                          dataset.json 写坏（整个数据集将无法解析）。由 Python 侧给出。\n"
        "  --imported-stops <n>    导入停站记录数（仅写入 dataset.json 供溯源）\n"
        "  --perturb <spec>        扰动/异常场景（可重复），spec = kind:at:a:b\n"
        "                            offline:at:trainID          列车掉线清退（事件43）\n"
        "                            skip:at:trainID:stationID   列车跳站（事件41）\n"
        "                            evacuate:at:locID:locType   紧急疏散（事件40；locType 0=车站 1=列车 2=区间）\n"
        "  --quiet                 只输出一行结果\n");
}

// ============================================================================
//  平台轨迹记录（站台微观回放数据）
// ============================================================================
struct PassengerTrace {
    int id;
    int targetType;       // 0=候车/上车 1=出站/离站
    int slot;             // 侧别*8+门序
    int startStation;
    int destStation;
    int maxWait;
    int radiusCm;
    int v0Cm;             // 期望速率 cm/s
    int t0, t1;           // 窗口内出现区间
    int s0;               // 首个位置采样刻（pos 数组的起点；保证前端可确定性解码）
    std::vector<int> stTicks, stCodes;         // 状态变化点
    std::vector<int> pos;                      // 增量编码 cm: x0,y0,dx,dy,...
    int runX, runY;                            // 上一采样点的绝对坐标（cm），用于生成增量
    bool hasSample;
    int lastSampledTick;
    PassengerTrace()
        : id(0), targetType(0), slot(-1), startStation(0), destStation(0)
        , maxWait(0), radiusCm(22), v0Cm(150), t0(-1), t1(-1), s0(-1)
        , runX(0), runY(0), hasSample(false), lastSampledTick(-9999) {}
};

struct StationTrace {
    int station;
    int startTick, endTick, step;
    std::vector<int> doorTick, doorLeft, doorRight;     // 门洞三态变化点
    std::vector<int> countPool, countWalking, countQueued, countLeaving;
    std::vector<int> poolPeakTrack;
    std::map<int, int> index;                            // passengerID -> 索引
    std::vector<PassengerTrace> pax;
    int poolPeak;
    StationTrace() : station(0), startTick(0), endTick(0), step(1), poolPeak(0) {}
};

// ============================================================================
//  主程序
// ============================================================================
int main(int argc, char** argv)
{
#ifdef _WIN32
    // 引擎的 DebugLog 缓冲区与报告是 UTF-8 输出
    SetConsoleOutputCP(CP_UTF8);
#endif
    Options opt;
    if (!parseArgs(argc, argv, opt)) { usage(); return 1; }

    // ==================== 线路拓扑（运行期站数）====================
    // 必须早于**任何**铺表/建站动作：InitializeLineStation 会按当时站数建 1..N 个 Station，
    // 时刻表也会按当时站数铺 50/51 事件。之后再改站数只会造成"车不去新站"的半成品。
    if (opt.stationCount > 0) {
        int applied = SetLineStationCount(opt.stationCount);
        if (applied != opt.stationCount && !opt.quiet) {
            std::printf("[拓扑] 请求 %d 站，超出 2..%d 的范围，已夹取为 %d 站\n",
                        opt.stationCount, LINE_STATION_COUNT_MAX, applied);
        }
        opt.stationCount = applied;
        if (!opt.quiet) {
            std::printf("[拓扑] 线路车站数 = %d（站号 1..%d，单程 %d s / %d 站）\n",
                        applied, applied,
                        TRAIN_SECTION_TIME * (applied - 1) + TRAIN_STOP_TIME * applied, applied);
        }
    }
    // 只给 --short-turn 起点时，终点取线路末端（此刻站数已定）
    if (opt.shortTurnFrom > 0 && opt.shortTurnTo <= 0) opt.shortTurnTo = GetLineStationCount();

    // ---- 默认计划表路径：相对本导出器定位到 test01 ----
    if (opt.schedule.empty()) {
        opt.schedule = "../../01_backend_test01/passenger_schedule.csv";
    }

    // ---- 需求表站号越界校验（改拓扑后最容易踩的静默失败）----
    {
        std::string schedErr;
        if (!ValidateScheduleStations(opt.schedule, GetLineStationCount(), schedErr)) {
            std::fprintf(stderr, "[err] %s\n", schedErr.c_str());
            return 2;
        }
    }

    // ---- 轨迹站号越界校验：站号超范围只会导出一个空轨迹，同样是静默失败 ----
    for (size_t i = 0; i < opt.traceStations.size(); ++i) {
        int st = opt.traceStations[i];
        if (st < 1 || st > GetLineStationCount()) {
            std::fprintf(stderr, "[err] --trace-stations 中的站号 %d 越界：当前线路为 1..%d\n",
                         st, GetLineStationCount());
            return 2;
        }
    }

    // ---- 引擎：开启需要的调试日志类别 ----
    //  「列车运行」= 还原实际时刻表（事件50/51）
    //  「上车处理」= 逐乘客上车记录（站台/列车/乘客ID）→ 各站上车人数
    //  「下车处理」= 逐乘客下车记录（站台/列车/乘客ID）→ 各站下车人数
    //  「异常事件」= 扰动注入后的异常事件轨迹
    //  其它类别一律关闭：站台社会力/状态转移等类别在 11000s 下会产生上百万行日志。
    SetDebugLogEnabled(true);
    SetPassengerLogEnabled(false);
    SetDebugLogCategoryEnabled("列车运行", true);
    SetDebugLogCategoryEnabled("上车处理", true);
    SetDebugLogCategoryEnabled("下车处理", true);
    SetDebugLogCategoryEnabled("异常事件", true);
    // 「折返作业」仅在开启折返时打开：默认（--turnback 0）不打开，
    // 以免改变基线运行的日志集合（日志本身不影响状态，但会让 diff 变噪）。
    SetDebugLogCategoryEnabled("折返作业", opt.turnback != 0);
    SetDebugLogCategoryEnabled("线路车站", opt.turnback != 0);

    Simulation sim(opt.simSeconds, opt.maxSteps);
    g_Simulation = &sim;

    // ==================== 初始化：**不调用 Initialize()** ====================
    // test01 的 Simulation::Initialize() 内部会调用 GenerateTrainTimetable() 铺满一套固定时刻表。
    // 为了在**不修改 test01** 的前提下支持运营场景（可变发车间隔 / 到发扰动 / 大小交路 /
    // 快慢车 / 单车时刻调整 / 可变定员），这里改为：
    //   ① 复刻 Initialize() 的初始化步骤（Reset + 条件初值）
    //   ② 由本主机自建时刻表（默认参数下与引擎的 GenerateTrainTimetable 逐项一致）
    ClearDebugLog();
    sim.Reset();
    // 候车区/站台安全容量（COND_PLATFORM_CAPACITY）：
    //   · 引擎默认（Simulation::Initialize）把它设成 10000，等于**关闭**该硬约束；
    //   · 该条件在进站事件里是硬门控（platCap < 1 → 等待 1 s 重试），并随上下车/进出站增减，
    //     所以把它设成一个真实容量即可让"站台安全容量约束"在推演中真正生效；
    //   · --platform-capacity 未给时保持 10000，与既有行为完全一致（不影响默认回归）。
    sim.ConditionValues[COND_PLATFORM_CAPACITY] = (opt.platformCapacity > 0)
        ? opt.platformCapacity : 10000;
    sim.ConditionValues[COND_TRANSFER_CHANNEL] = 1;
    sim.ConditionValues[COND_TRAIN_OPERATIONAL] = 1;
    COND_ENTRANCE_GATE_SUM = 5;
    COND_EXIT_GATE_SUM = 5;
    COND_DOOR_CLEAR_SUM = 10;
    sim.ConditionValues[COND_PLATFORM_OPERATIONAL] = 1;
    sim.CurrentStep = 0;
    sim.CurrentTime = 0;
    sim.IsRunning = false;
    sim.IsPaused = false;

    // ==================== 走行速度分布（G9）====================
    // 必须在铺事件/放乘客之前设好：v0 在乘客入行人池时一次性算出，之后不再变。
    // 默认（walkJitter<0 且 walkSeed=0）与改动前逐位一致。
    SetWalkSpeedJitter((opt.walkJitter < 0.0) ? -1.0f : (float)opt.walkJitter);
    SetWalkSpeedSeed(opt.walkSeed);
    // 进出站/换乘走行**时间**分布：默认 0 = 关闭（走行耗时恒为基础值，与改动前逐位一致）
    SetWalkTimeJitter((float)opt.walkTimeJitter);
    // 走行分布：慢速乘客子群 + 出入口位置差异（默认全关 → 逐位兼容）
    SetWalkSlowRatio((float)opt.walkSlowRatio);
    SetWalkSlowFactor((float)opt.walkSlowFactor);
    SetEntranceWalkSec(opt.entranceWalkSec);
    SetEntranceWalkSpreadSec(opt.entranceWalkSpreadSec);
    if (!opt.quiet) {
        if (opt.walkJitter >= 0.0 || opt.walkSeed != 0u) {
            std::printf("[走行] 速度异质性幅度 J=%.3f，抽样种子=%u（J=0 即人人同速）\n",
                        (double)GetWalkSpeedJitter(), GetWalkSpeedSeed());
        }
        if (opt.walkTimeJitter > 0.0) {
            std::printf("[走行] 连续异质性已开启：幅度=%.3f（耗时 = 基础值 × (1 + J·(u−0.5))）\n",
                        opt.walkTimeJitter);
        }
        if (opt.walkSlowRatio > 0.0 && opt.walkSlowFactor < 1.0) {
            std::printf("[走行] 慢速乘客子群：比例=%.2f，速度系数=%.2f（老人/带行李）\n",
                        opt.walkSlowRatio, opt.walkSlowFactor);
        }
        if (opt.entranceWalkSec > 0) {
            std::printf("[走行] 出入口走行：基准 %d s + 每口递增 %d s（闸机数=%d）\n",
                        opt.entranceWalkSec, opt.entranceWalkSpreadSec, COND_ENTRANCE_GATE_SUM);
        }
    }

    // ==================== 折返模块装载（第二批：LineStation 移植）====================
    // 【为什么放在这里而不是 Simulation::Initialize()】
    //   主机**有意不调用 Initialize()**（见上方说明：它自己复刻条件初值 + 自建时刻表），
    //   因此折返的装载也必须并入本主机的启动序列，否则调用不到。
    // 【为什么 PlatformCapacityCondition 必须回填】（最危险的静默破坏点）
    //   ApplyLineStationConfig 在 cfg.PlatformCapacityCondition > 0 时会把
    //   COND_PLATFORM_CAPACITY 写成该值；InitializeLineStation 内部已用
    //   "当前引擎口径"回填它（Simulation.h），所以这里的 10000/--platform-capacity
    //   口径不会被各站安全容量之和覆盖。
    // 【关闭时的成本】--turnback 0 时仍然装载 Line/Station 实体（只写 12000+站ID
    //   这 20 个新键与折返线条件），折返开关保持 false，两个契约点恒返回 false，
    //   因此推演路径与基线逐位一致（已实测 40000/36227/2807/483559）。
    if (!sim.InitializeLineStation(opt.turnbackFile)) {
        std::fprintf(stderr, "[warn] 线路/车站实体装载失败，折返功能不可用（不影响其它推演）\n");
    }
    {
        const int nStation = sim.TheLine.GetStationCount();
        const int upEnd = 1;                 // 上行终点（线路端站）
        const int dnEnd = (nStation > 0) ? nStation : LINE_STATION_COUNT;   // 下行终点
        // 折返线容量与基准折返耗时：两端终点站按 --turnback-tracks / --turnback-time 设定
        sim.SetTurnbackTracks(upEnd, opt.turnbackTracks);
        sim.SetTurnbackTracks(dnEnd, opt.turnbackTracks);
        sim.SetBaseTurnbackTime(upEnd, opt.turnbackTime);
        sim.SetBaseTurnbackTime(dnEnd, opt.turnbackTime);
        // 开关放在最后：确保容量/耗时都已就绪，避免"开着但没有折返线"的中间态
        sim.SetTurnbackEnabled(opt.turnback != 0);
        if (opt.turnback != 0 && !opt.quiet) {
            std::printf("[折返] 已开启：端站 %d/%d，折返耗时 %ds，每端折返线 %d 条\n",
                        upEnd, dnEnd, opt.turnbackTime, opt.turnbackTracks);
        }
    }

    TimetableResult TT;
    // ---- 时刻表来源二选一（**互斥**，不是叠加）----
    //   --timetable-file 给了 → 按导入数据铺（"我有一条自己排好的时刻表"）
    //   否则                  → 按规则生成（发车间隔/快慢车/小交路/扰动）
    // 导入失败**必须硬失败**：静默退化会生成一份"看起来成功、实际是自动时刻表"的结果，
    // 界面上无法分辨 —— 这是这类导入功能最危险的失败方式，宁可直接报错退出。
    if (!opt.timetableFile.empty()) {
        std::string impErr;
        GenerateImportedTimetable(sim, opt, TT, impErr);
        if (!impErr.empty()) {
            std::fprintf(stderr, "导入时刻表失败：%s\n", impErr.c_str());
            return 2;
        }
        if (TT.trainsMade <= 0) {
            std::fprintf(stderr, "导入时刻表失败：文件里没有可用的班次：%s\n",
                         opt.timetableFile.c_str());
            return 2;
        }
    } else {
        GenerateScenarioTimetable(sim, opt, TT);
    }
    const std::map<int, int>& trainDirMap = TT.trainDir;

    // 分组模式
    if (opt.groupMode == 0) sim.SetGroupMode(GROUP_MODE_NONE);
    else                    sim.SetGroupMode(GROUP_MODE_BY_SEGMENT);

    SetPassengerSchedulePath(opt.schedule.c_str());

    // ---- 扰动注入计划：按时刻排序，主循环里到点调用引擎的异常事件触发函数 ----
    std::vector<Options::Perturb> pending = opt.perturbs;
    for (size_t i = 0; i + 1 < pending.size(); ++i)
        for (size_t j = 0; j + 1 < pending.size() - i; ++j)
            if (pending[j].at > pending[j + 1].at) {
                Options::Perturb tmp = pending[j]; pending[j] = pending[j + 1]; pending[j + 1] = tmp;
            }
    int perturbFired = 0;

    int traceEnd = (opt.traceTo < 0) ? opt.simSeconds : opt.traceTo;

    // ---- 轨迹容器 ----
    std::map<int, StationTrace> traces;
    for (size_t i = 0; i < opt.traceStations.size(); ++i) {
        int s = opt.traceStations[i];
        StationTrace st;
        st.station = s;
        st.startTick = opt.traceFrom;
        st.endTick = traceEnd;
        st.step = (opt.traceStep < 1) ? 1 : opt.traceStep;
        traces[s] = st;
    }

    // ---- 时间序列容器（所有站台，按 seriesStep 采样） ----
    std::vector<int> seriesTicks;
    std::vector<std::vector<int> > seriesPool, seriesWaiting, seriesEntrance, seriesLeaving, seriesAlighting, seriesDoorOpen;

    // ---- 主循环（与 Simulation::Run() 等价） ----
    std::clock_t cpu0 = std::clock();
    // 真墙钟起点：与 cpu0 同时取，便于导出两个口径的耗时（见文件末尾 wallSecReal 的计算）
    std::chrono::steady_clock::time_point real0 = std::chrono::steady_clock::now();
    // 进度心跳：每跨过 5% 仿真时长就往 stdout 打一行 "PROGRESS=<百分比>"，
    // 供 Flask 侧的异步作业（job_status）解析出**真实进度**，而不是按时间瞎估。
    // 只在非 --quiet 时输出（阻塞式运行不需要进度，也避免几千行日志拖慢解析）。
    int lastPct = -1;
    for (int t = 0; t < sim.SimulationTime; ++t) {
        if (!opt.quiet) {
            int pct = (int)((long long)t * 100 / (sim.SimulationTime > 0 ? sim.SimulationTime : 1));
            if (pct / 5 != lastPct / 5) {
                lastPct = pct;
                std::printf("PROGRESS=%d\n", pct);
                std::fflush(stdout);
            }
        }
        // ---- 扰动注入：到点触发引擎的异常事件（事件 40/41/43）----
        //      这些事件在 test01 内部**没有触发源**，必须由外部系统按时刻调用；
        //      本导出器即充当该"外部调度系统"。
        for (size_t pi = 0; pi < pending.size(); ++pi) {
            if (pending[pi].at < 0 || pending[pi].at != sim.CurrentTime) continue;
            if (pending[pi].kind == "offline") {
                TriggerTrainOfflineClear(sim, pending[pi].a,
                    pending[pi].note.empty() ? std::string("外部扰动注入：行车中断/列车掉线") : pending[pi].note);
            } else if (pending[pi].kind == "skip") {
                TriggerSkipStation(sim, pending[pi].a, pending[pi].b);
            } else if (pending[pi].kind == "evacuate") {
                TriggerEmergencyEvacuation(sim, pending[pi].a, pending[pi].b,
                    pending[pi].note.empty() ? std::string("外部扰动注入：紧急疏散") : pending[pi].note);
            }
            ++perturbFired;
        }

        sim.Tick(sim.CurrentTime);
        sim.ProcessDueEvents();
        CheckWaitTimeout(sim, sim.CurrentTime);

        const int now = sim.CurrentTime;

        // --- 站台轨迹采样 ---
        for (std::map<int, StationTrace>::iterator it = traces.begin(); it != traces.end(); ++it) {
            StationTrace& tr = it->second;
            if (now < tr.startTick || now > tr.endTick) continue;

            PlatformMap& map = EnsureStationMap(sim.StationMaps, tr.station);

            // 门洞三态变化点
            int dL = map.DoorState[0], dR = map.DoorState[1];
            if (tr.doorTick.empty() || tr.doorLeft.back() != dL || tr.doorRight.back() != dR) {
                tr.doorTick.push_back(now);
                tr.doorLeft.push_back(dL);
                tr.doorRight.push_back(dR);
            }

            // 计数
            PedestrianPool& pool = sim.StationPedestrianPools[tr.station];
            int nWalking = 0, nQueued = 0, nLeaving = 0;
            for (int i = 0; i < pool.Count; ++i) {
                if (pool.TargetType[i] == 1) { ++nLeaving; continue; }
                if (pool.Arrived[i] || (pool.P[i] && pool.P[i]->Status == PS_WAITING_BOARDING)) ++nQueued;
                else ++nWalking;
            }
            tr.countPool.push_back(pool.Count);
            tr.countWalking.push_back(nWalking);
            tr.countQueued.push_back(nQueued);
            tr.countLeaving.push_back(nLeaving);
            if (pool.Count > tr.poolPeak) tr.poolPeak = pool.Count;

            // 乘客位置（按 step 采样）
            bool sample = ((now - tr.startTick) % tr.step == 0);
            for (int i = 0; i < pool.Count; ++i) {
                Passenger* p = pool.P[i];
                if (!p) continue;
                std::map<int, int>::iterator fi = tr.index.find(p->PassengerID);
                int idx;
                if (fi == tr.index.end()) {
                    PassengerTrace pt;
                    pt.id = p->PassengerID;
                    pt.targetType = pool.TargetType[i];
                    pt.slot = p->PlatformDoorIdx;
                    pt.startStation = p->StartStationID;
                    pt.destStation = p->DestinationStationID;
                    pt.maxWait = p->MaxWaitTime;
                    pt.s0 = -1;
                    pt.radiusCm = (int)(pool.Radius[i] * 100.0f + 0.5f);
                    pt.v0Cm = (int)(pool.V0[i] * 100.0f + 0.5f);
                    pt.t0 = now;
                    idx = (int)tr.pax.size();
                    tr.index[p->PassengerID] = idx;
                    tr.pax.push_back(pt);
                } else {
                    idx = fi->second;
                }
                PassengerTrace& pt = tr.pax[idx];
                pt.t1 = now;
                // 状态变化点
                if (pt.stTicks.empty() || pt.stTicks.back() != now) {
                    int code = (int)p->Status;
                    if (pt.stCodes.empty() || pt.stCodes.back() != code) {
                        pt.stTicks.push_back(now);
                        pt.stCodes.push_back(code);
                    }
                }
                if (sample) {
                    int x = (int)(pool.X[i] * 100.0f + (pool.X[i] >= 0 ? 0.5f : -0.5f));
                    int y = (int)(pool.Y[i] * 100.0f + (pool.Y[i] >= 0 ? 0.5f : -0.5f));
                    if (!pt.hasSample) {
                        pt.s0 = now;   // 记录首个采样刻
                        // 首点绝对坐标
                        pt.pos.push_back(x);
                        pt.pos.push_back(y);
                        pt.runX = x;
                        pt.runY = y;
                        pt.hasSample = true;
                    } else {
                        // 其后为相对【上一采样点】的增量
                        pt.pos.push_back(x - pt.runX);
                        pt.pos.push_back(y - pt.runY);
                        pt.runX = x;
                        pt.runY = y;
                    }
                    pt.lastSampledTick = now;
                }
            }
            // 乘客离开池后补齐位置，保证序列与采样格一一对应（原地不动 → 增量 0,0）
            if (sample) {
                for (size_t k = 0; k < tr.pax.size(); ++k) {
                    PassengerTrace& pt = tr.pax[k];
                    if (pt.lastSampledTick == now) continue;
                    if (!pt.hasSample) continue;      // 该采样格尚未出现过，不补
                    pt.pos.push_back(0);
                    pt.pos.push_back(0);
                    pt.lastSampledTick = now;
                }
            }
        }

        // --- 时间序列采样（全部站台） ---
        if (opt.seriesStep > 0 && (now % opt.seriesStep == 0)) {
            seriesTicks.push_back(now);
            std::vector<int> vPool, vWait, vEnt, vLeav, vAlight, vDoor;
            for (int s = 1; s <= LINE_STATION_COUNT; ++s) {
                std::map<int, PedestrianPool>::iterator pi = sim.StationPedestrianPools.find(s);
                vPool.push_back(pi == sim.StationPedestrianPools.end() ? 0 : pi->second.Count);
                vWait.push_back((int)sim.StationWaitingQueues[s].size());
                vEnt.push_back((int)sim.StationEntranceQueues[s].size());
                vLeav.push_back((int)sim.StationLeavingQueues[s].size());
                vAlight.push_back((int)sim.StationAlightingQueues[s].size());
                std::map<int, PlatformMap>::iterator mi = sim.StationMaps.find(s);
                if (mi == sim.StationMaps.end()) vDoor.push_back(0);
                else vDoor.push_back((mi->second.DoorState[0] != DOOR_CORRIDOR_BLOCKED ? 1 : 0)
                                   | (mi->second.DoorState[1] != DOOR_CORRIDOR_BLOCKED ? 2 : 0));
            }
            seriesPool.push_back(vPool);
            seriesWaiting.push_back(vWait);
            seriesEntrance.push_back(vEnt);
            seriesLeaving.push_back(vLeav);
            seriesAlighting.push_back(vAlight);
            seriesDoorOpen.push_back(vDoor);
        }

        sim.CurrentTime++;
        sim.CurrentStep++;
    }
    sim.CalculateStats();
    // 同时给出两个口径的耗时（口径必须写明，否则"速度比"会被高估或低估）：
    //   · wallSec  = CPU 时间（std::clock），只含本进程实际占用 CPU 的时段，
    //                不含等待与写盘，是"引擎内部推演速率"的公平口径；
    //   · wallSecReal = 真墙钟（std::chrono::steady_clock），含进程启动到此刻的全部经过时间。
    // 旧版只导出 CPU 口径却命名为 wallTimeSec，容易被误读成墙钟，故这里补上真实墙钟字段。
    double wallSec = (double)(std::clock() - cpu0) / CLOCKS_PER_SEC;
    double wallSecReal = std::chrono::duration<double>(
        std::chrono::steady_clock::now() - real0).count();

    // ========================================================================
    //  导出 1：dataset.json
    // ========================================================================
    std::string dir = opt.outDir;
    if (!dir.empty() && dir[dir.size() - 1] != '/' && dir[dir.size() - 1] != '\\') dir += "/";

    std::ofstream ds((dir + "dataset.json").c_str());

    ds << "{\n";

    // ---- meta ----
    ds << "\"meta\":{"
       << "\"engine\":" << tf::J("test01") << ","
       << "\"harness\":" << tf::J("03_frontend/engine/tf_export.cpp") << ","
       << "\"simSeconds\":" << opt.simSeconds << ","
       << "\"maxSteps\":" << opt.maxSteps << ","
       << "\"executedSteps\":" << sim.CurrentStep << ","
       << "\"endTime\":" << sim.CurrentTime << ","
       << "\"tickSeconds\":" << TIME_STEP << ","
       << "\"schedule\":" << tf::J(opt.schedule) << ","
       << "\"groupMode\":" << opt.groupMode << ","
       << "\"stationCount\":" << LINE_STATION_COUNT << ","
       << "\"trainCount\":" << sim.NextTrainID - 1 << ","
       << "\"wallTimeSec\":" << tf::F(wallSec, 3) << ","
       // 两个口径都导出（避免"speedup 到底算的是 CPU 还是墙钟"这种歧义）：
       //   wallTimeSec      = CPU 时间（历史字段名，保持兼容）
       //   cpuTimeSec       = 同上，语义明确的别名
       //   wallClockSec     = 真墙钟（含进程启动与写盘）
       //   speedup          = simSeconds / CPU 时间（历史口径，保持兼容）
       //   speedupWallClock = simSeconds / 真墙钟（更保守、更经得起追问的口径）
       << "\"cpuTimeSec\":" << tf::F(wallSec, 3) << ","
       << "\"wallClockSec\":" << tf::F(wallSecReal, 3) << ","
       << "\"speedup\":" << tf::F(opt.simSeconds / (wallSec > 0 ? wallSec : 1), 1) << ","
       << "\"speedupWallClock\":" << tf::F(opt.simSeconds / (wallSecReal > 0 ? wallSecReal : 1), 1) << ","
       << "\"generatedAt\":" << tf::J(tf::nowStr())
       << ",\"timetableSource\":" << tf::J(opt.timetableFile.empty() ? "host-generated" : "imported-file") << "},\n";

    // ---- scenario：本次运行的运营场景（主机自建时刻表的输入） ----
    ds << "\"scenario\":{"
       << "\"headwayPlan\":" << tf::J(opt.headwayPlan.empty() ? std::string("(默认 200 s 恒定)") : opt.headwayPlan)
       << ",\"jitterSec\":" << opt.jitterSec
       << ",\"seed\":" << opt.seed
       << ",\"shortTurnFrom\":" << opt.shortTurnFrom
       << ",\"shortTurnTo\":" << opt.shortTurnTo
       << ",\"shortTurnRatio\":" << tf::F(opt.shortTurnRatio, 3)
       << ",\"expressStations\":" << tf::J(opt.expressStations)
       << ",\"expressRatio\":" << tf::F(opt.expressRatio, 3)
       << ",\"skipServices\":" << tf::J(opt.skipServices)
       << ",\"trainOffsets\":" << tf::J(opt.trainOffsets)
       << ",\"trainCapacity\":" << (opt.trainCapacity > 0 ? opt.trainCapacity : TRAIN_CAPACITY_DEFAULT)
       << ",\"capacityOverridden\":" << (opt.trainCapacity > 0 ? "true" : "false")
       // 候车区安全容量：本次运行真正生效的值 + 是否显式覆盖（10000 即"未限制"）
       << ",\"platformCapacity\":" << (opt.platformCapacity > 0 ? opt.platformCapacity : 10000)
       << ",\"platformCapacityOverridden\":" << (opt.platformCapacity > 0 ? "true" : "false")
       // 多编组计划原文 + 逐车实际定员（trainID:capacity 对）
       << ",\"formationPlan\":" << tf::J(opt.formationPlan)
       << ",\"formationTrainCount\":" << (int)TT.trainCapacity.size()
       // ---- 约束模型参数与求解结论（课题：折返约束/车底周转约束/安全行车约束）----
       << ",\"minTurnaroundSec\":" << opt.minTurnaroundSec
       << ",\"minHeadwaySec\":" << opt.minHeadwaySec
       << ",\"maxFleetSize\":" << tf::F(opt.maxFleetSize, 1)
       // ---- 折返作业（真正进事件调度；与上面三项"仅事后校核"的参数分开标注）----
       << ",\"turnbackEnabled\":" << (opt.turnback != 0 ? "true" : "false")
       << ",\"turnbackTime\":" << opt.turnbackTime
       << ",\"turnbackTracks\":" << opt.turnbackTracks
       << ",\"turnbackFile\":" << tf::J(opt.turnbackFile)
       // ---- 走行速度分布（G9）：本次真正生效的幅度与抽样种子 ----
       << ",\"walkJitter\":" << tf::F((double)GetWalkSpeedJitter(), 4)
       << ",\"walkSeed\":" << GetWalkSpeedSeed()
       << ",\"walkTimeJitter\":" << tf::F((double)GetWalkTimeJitter(), 4)
       // ---- 走行分布：慢速乘客子群 + 出入口位置差异 ----
       << ",\"walkSlowRatio\":" << tf::F((double)GetWalkSlowRatio(), 4)
       << ",\"walkSlowFactor\":" << tf::F((double)GetWalkSlowFactor(), 4)
       << ",\"entranceWalkSec\":" << GetEntranceWalkSec()
       << ",\"entranceWalkSpreadSec\":" << GetEntranceWalkSpreadSec()
       // 结论：所需最少车底数 / 实际最小折返时间 / 折返违例数 / 间隔违例数与最小间隔
       << ",\"constraints\":{"
       <<   "\"fleetRequired\":" << TT.constraints.fleetRequired
       <<   ",\"fleetUsed\":" << TT.constraints.fleetUsed
       <<   ",\"fleetFeasible\":" << (TT.constraints.fleetFeasible ? "true" : "false")
       <<   ",\"turnaroundMin\":" << tf::F(TT.constraints.turnaroundMin, 1)
       <<   ",\"turnaroundViolations\":" << TT.constraints.turnaroundViolations
       <<   ",\"headwayViolations\":" << TT.constraints.headwayViolations
       <<   ",\"headwayWorst\":" << TT.constraints.headwayWorst
       <<   ",\"turnaroundMatched\":" << TT.constraints.turnaroundMatched
       <<   ",\"services\":" << (int)TT.trainServices.size()
       << "}"
       << ",\"trainsMade\":" << TT.trainsMade
       << ",\"eventsMade\":" << TT.eventsMade
       << ",\"shortTurnTrains\":" << TT.shortTurns
       << ",\"expressTrains\":" << TT.expressTrains
       << ",\"skippedServices\":" << TT.skippedServices
       // ---- 导入时刻表溯源（线路/列车导入）----
       // 记录"用的是哪个文件"与规模，使"这次跑的到底是哪份导入"在 dataset.json 里可查，
       // 而不是只能靠界面记忆 —— 导入类功能最怕的就是"我到底跑没跑我导入的那份"。
       << ",\"timetableFile\":" << tf::J(opt.timetableFile)
       << ",\"timetableMode\":" << tf::J(opt.timetableFile.empty() ? "generated" : "imported")
       << ",\"importedTrainCount\":" << opt.importedTrainCount
       << ",\"importedStopCount\":" << opt.importedStopCount
       << "},\n";

    // ---- statusNames（直接取自引擎的 GetStatusName，保证口径一致） ----
    ds << "\"statusNames\":{";
    for (int s = 0; s <= 15; ++s) {
        if (s) ds << ",";
        ds << tf::J(tf::I(s)) << ":" << tf::J(GetStatusName(0, s));
    }
    ds << "},\n";

    ds << "\"trainStatusNames\":{" << tf::J("0") << ":" << tf::J("区间行驶中") << ","
       << tf::J("1") << ":" << tf::J("站内停留") << ","
       << tf::J("2") << ":" << tf::J("已销毁") << "},\n";

    ds << "\"doorStateNames\":{" << tf::J("0") << ":" << tf::J("无列车停靠（封堵）") << ","
       << tf::J("1") << ":" << tf::J("列车处理下车中") << ","
       << tf::J("2") << ":" << tf::J("列车处理上车中") << "},\n";

    ds << "\"groupStatusNames\":{";
    for (int s = 0; s <= 13; ++s) { if (s) ds << ","; ds << tf::J(tf::I(s)) << ":" << tf::J(GetStatusName(1, s)); }
    ds << "},\n";

    // ---- config：线路 / 列车 / 站台 / 社会力 / 分组 / 条件 ----
    ds << "\"config\":{\n";
    ds << "  \"line\":{\"stationCount\":" << LINE_STATION_COUNT
       << ",\"firstUp\":1,\"lastUp\":" << LINE_STATION_COUNT
       << ",\"directionNames\":{\"1\":" << tf::J("上行") << ",\"-1\":" << tf::J("下行") << "}},\n";
    ds << "  \"train\":{\"serviceInterval\":" << TRAIN_SERVICE_INTERVAL
       << ",\"stopTime\":" << TRAIN_STOP_TIME
       << ",\"sectionTime\":" << TRAIN_SECTION_TIME
       << ",\"capacity\":" << TRAIN_CAPACITY_DEFAULT
       << ",\"carCount\":" << COND_TRAIN_CAR_COUNT
       << ",\"doorsPerCar\":" << PLATFORM_DOORS_PER_CAR
       << ",\"arrivalFormula\":" << tf::J("200*i + 130*k")
       << ",\"oneWayTime\":" << (TRAIN_SECTION_TIME * (LINE_STATION_COUNT - 1) + TRAIN_STOP_TIME * LINE_STATION_COUNT)
       << "},\n";
    ds << "  \"platform\":{\"width\":" << tf::F(PLATFORM_WIDTH) << ",\"length\":" << tf::F(PLATFORM_LENGTH)
       << ",\"coreX0\":" << tf::F(PLATFORM_CORE_X0) << ",\"coreX1\":" << tf::F(PLATFORM_CORE_X1)
       << ",\"doorCount\":" << PLATFORM_DOOR_COUNT << ",\"doorsPerCar\":" << PLATFORM_DOORS_PER_CAR
       << ",\"doorWidth\":" << tf::F(PLATFORM_DOOR_WIDTH) << ",\"doorSpacing\":" << tf::F(PLATFORM_DOOR_SPACING)
       << ",\"doorFirstCenter\":" << tf::F(PLATFORM_DOOR_FIRST_CENTER)
       << ",\"concourseDepth\":" << tf::F(PLATFORM_CONCOURSE_DEPTH)
       << ",\"doorEndGap\":" << tf::F(PLATFORM_DOOR_END_GAP)
       << ",\"upDoorTrainX\":" << tf::F(PLATFORM_UP_DOOR_TRAIN_X)
       << ",\"downDoorTrainX\":" << tf::F(PLATFORM_DOWN_DOOR_TRAIN_X)
       << ",\"doorTrainMargin\":" << tf::F(PLATFORM_DOOR_TRAIN_MARGIN)
       << ",\"doorTrainArriveX\":" << tf::F(PLATFORM_DOOR_TRAIN_ARRIVE_X)
       << ",\"waypointOut\":" << tf::F(PLATFORM_DOOR_WAYPOINT_OUT)
       << ",\"waypointIn\":" << tf::F(PLATFORM_DOOR_WAYPOINT_IN)
       << ",\"coreBandCount\":" << PLATFORM_CORE_BAND_COUNT
       << ",\"zoneCount\":22"
       << ",\"cell\":" << tf::F(PLATFORM_CELL) << ",\"cellCols\":" << PLATFORM_CELL_COLS
       << ",\"cellRows\":" << PLATFORM_CELL_ROWS << "},\n";
    ds << "  \"group\":{\"modes\":{\"0\":" << tf::J("关闭分组") << ",\"1\":" << tf::J("按段分组") << "}"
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

    // 社会力参数表（名称/值/单位/说明）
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
        const int np = (int)(sizeof(ps) / sizeof(ps[0]));
        ds << "  \"socialForce\":[";
        for (int i = 0; i < np; ++i) {
            if (i) ds << ",";
            ds << "{\"name\":" << tf::J(ps[i].n) << ",\"value\":" << tf::F(ps[i].v, 4)
               << ",\"unit\":" << tf::J(ps[i].u) << ",\"desc\":" << tf::J(ps[i].d) << "}";
        }
        ds << "],\n";
    }

    // 条件（资源）初值
    ds << "  \"conditions\":["
       << "{\"id\":" << COND_PLATFORM_CAPACITY << ",\"name\":" << tf::J("站台空余容量") << ",\"value\":" << sim.ConditionValues[COND_PLATFORM_CAPACITY] << "},"
       << "{\"id\":" << COND_TRANSFER_CHANNEL << ",\"name\":" << tf::J("换乘通道可用") << ",\"value\":" << sim.ConditionValues[COND_TRANSFER_CHANNEL] << "},"
       << "{\"id\":" << COND_TRAIN_OPERATIONAL << ",\"name\":" << tf::J("列车运行正常") << ",\"value\":" << sim.ConditionValues[COND_TRAIN_OPERATIONAL] << "},"
       << "{\"id\":" << COND_PLATFORM_OPERATIONAL << ",\"name\":" << tf::J("站台运行正常") << ",\"value\":" << sim.ConditionValues[COND_PLATFORM_OPERATIONAL] << "},"
       << "{\"id\":" << COND_ENTRANCE_GATE_SUM << ",\"name\":" << tf::J("车站进站闸机数量") << ",\"value\":" << COND_ENTRANCE_GATE_SUM << "},"
       << "{\"id\":" << COND_EXIT_GATE_SUM << ",\"name\":" << tf::J("车站出站闸机数量") << ",\"value\":" << COND_EXIT_GATE_SUM << "},"
       << "{\"id\":" << COND_DOOR_CLEAR_SUM << ",\"name\":" << tf::J("每车厢车门可通过人数") << ",\"value\":" << COND_DOOR_CLEAR_SUM << "}"
       << "]\n";
    ds << "},\n";

    // ---- stats（引擎 CalculateStats 的原样口径） ----
    ds << "\"stats\":{"
       << "\"totalPassengers\":" << sim.Stats.TotalPassengers << ","
       << "\"totalDeparted\":" << sim.Stats.TotalDeparted << ","
       << "\"totalAbandoned\":" << sim.Stats.TotalAbandoned << ","
       << "\"totalEvacuated\":" << sim.Stats.TotalEvacuated << ","
       << "\"totalTransfers\":" << sim.Stats.TotalTransfers << ","
       << "\"unfinished\":" << (sim.Stats.TotalPassengers - sim.Stats.TotalDeparted - sim.Stats.TotalAbandoned - sim.Stats.TotalEvacuated) << ","
       << "\"averageWaitTime\":" << tf::F(sim.Stats.AverageWaitTime, 2) << ","
       << "\"averageTravelTime\":" << tf::F(sim.Stats.AverageTravelTime, 2) << ","
       << "\"totalEventsProcessed\":" << sim.Stats.TotalEventsProcessed << ","
       << "\"totalRescheduleCount\":" << sim.Stats.TotalRescheduleCount << "},\n";

    // ---- 客流聚合（按状态/按起终站/等待与行程直方图） ----
    {
        std::map<int, int> byStatus;
        std::map<int, int> byStart, byDest;
        std::map<int, int> waitHist, travelHist;
        std::map<std::string, int> abandonReasons;
        for (std::map<int, Passenger>::iterator it = sim.Passengers.begin(); it != sim.Passengers.end(); ++it) {
            const Passenger& p = it->second;
            byStatus[(int)p.Status]++;
            byStart[p.StartStationID]++;
            byDest[p.DestinationStationID]++;
            int w = p.GetTotalWaitTime(sim.CurrentTime);
            int tv = p.GetTotalTravelTime(sim.CurrentTime);
            waitHist[(w / 60) * 60]++;
            travelHist[(tv / 120) * 120]++;
            if (!p.AbandonReason.empty()) abandonReasons[p.AbandonReason]++;
        }
        ds << "\"flow\":{";
        ds << "\"byStatus\":{";
        { bool f = true; for (std::map<int, int>::iterator i = byStatus.begin(); i != byStatus.end(); ++i) { if (!f) ds << ","; f = false; ds << tf::J(tf::I(i->first)) << ":" << i->second; } }
        ds << "},\"byStartStation\":{";
        { bool f = true; for (std::map<int, int>::iterator i = byStart.begin(); i != byStart.end(); ++i) { if (!f) ds << ","; f = false; ds << tf::J(tf::I(i->first)) << ":" << i->second; } }
        ds << "},\"byDestStation\":{";
        { bool f = true; for (std::map<int, int>::iterator i = byDest.begin(); i != byDest.end(); ++i) { if (!f) ds << ","; f = false; ds << tf::J(tf::I(i->first)) << ":" << i->second; } }
        ds << "},\"waitHistogram\":{";
        { bool f = true; for (std::map<int, int>::iterator i = waitHist.begin(); i != waitHist.end(); ++i) { if (!f) ds << ","; f = false; ds << tf::J(tf::I(i->first)) << ":" << i->second; } }
        ds << "},\"travelHistogram\":{";
        { bool f = true; for (std::map<int, int>::iterator i = travelHist.begin(); i != travelHist.end(); ++i) { if (!f) ds << ","; f = false; ds << tf::J(tf::I(i->first)) << ":" << i->second; } }
        ds << "},\"abandonReasons\":{";
        { bool f = true; for (std::map<std::string, int>::iterator i = abandonReasons.begin(); i != abandonReasons.end(); ++i) { if (!f) ds << ","; f = false; ds << tf::J(i->first) << ":" << i->second; } }
        ds << "}},\n";
    }

    // ---- events：从引擎调试日志还原「实际时刻表 + 逐站上下车人数」 ----
    //      日志行格式：[HH:MM:SS.mmm] [T=<simTime>] [<tag>] <message>
    //      用到的 tag：列车运行（事件50/51）· 上车处理（事件19）· 下车处理（事件26）· 异常事件（40-43）
    {
        std::map<int, std::map<int, std::pair<int, int> > > actual;   // trainID -> station -> {arrive, depart}
        std::map<int, int> actualDir;
        std::map<int, std::map<int, int> > boarded;                   // trainID -> station -> 上车人数
        std::map<int, std::map<int, int> > alighted;                  // trainID -> station -> 下车人数
        int nArrive = 0, nDepart = 0, nDestroy = 0, nDoorSwitch = 0, nSkipStop = 0;
        int nBoard = 0, nAlight = 0, nAbnormal = 0;
        std::vector<std::pair<int, std::string> > abnormalLines;   // (tick, 异常事件原文)
        const int serviceCount = opt.simSeconds / TRAIN_SERVICE_INTERVAL;

        const std::vector<std::string>& logs = GetDebugLog();
        for (size_t i = 0; i < logs.size(); ++i) {
            const std::string& L = logs[i];
            size_t pT = L.find("[T=");
            if (pT == std::string::npos) continue;
            pT += 3;
            int T = std::atoi(L.c_str() + pT);

            // 取标签：日志形如 [HH:MM:SS.mmm] [T=123] [<tag>] <message>
            // 前两个 ']' 分别结束时间戳与 [T=…]，第三个 '[' 开始标签。
            size_t p1 = L.find(']');
            if (p1 == std::string::npos) continue;
            size_t p2 = L.find(']', p1 + 1);
            if (p2 == std::string::npos) continue;
            size_t pTagB = L.find('[', p2);
            if (pTagB == std::string::npos) continue;
            size_t pTagE = L.find(']', pTagB + 1);
            if (pTagE == std::string::npos) continue;
            std::string tag = L.substr(pTagB + 1, pTagE - pTagB - 1);
            std::string msg = L.substr(pTagE + 1);
            if (!msg.empty() && msg[0] == ' ') msg.erase(0, 1);

            static const char* kTrainTag = "列车ID=";
            static const char* kArriveTag = " 到站";
            static const char* kTermTag = " 终点站";
            static const char* kDepartTag = " 离站";
            static const char* kDirTag = "方向=";
            static const char* kPlatTag = "站台";
            static const char* kTrainRef = " 列车";

            if (tag == "列车运行") {
                if (msg.compare(0, std::strlen(kTrainTag), kTrainTag) == 0) {
                    int trainID = std::atoi(msg.c_str() + std::strlen(kTrainTag));
                    size_t pArr = msg.find(kArriveTag);
                    size_t pTerm = msg.find(kTermTag);
                    size_t pDep = msg.find(kDepartTag);
                    if (pArr != std::string::npos) {
                        int st = std::atoi(msg.c_str() + pArr + std::strlen(kArriveTag));
                        size_t pDir = msg.find(kDirTag);
                        int d = (pDir != std::string::npos)
                              ? std::atoi(msg.c_str() + pDir + std::strlen(kDirTag)) : 0;
                        actualDir[trainID] = d;
                        actual[trainID][st].first = T;
                        ++nArrive;
                    } else if (pTerm != std::string::npos) {
                        int st = std::atoi(msg.c_str() + pTerm + std::strlen(kTermTag));
                        actual[trainID][st].second = T;
                        ++nDestroy;
                    } else if (pDep != std::string::npos) {
                        int st = std::atoi(msg.c_str() + pDep + std::strlen(kDepartTag));
                        actual[trainID][st].second = T;
                        ++nDepart;
                    }
                } else if (msg.find("门洞切为") != std::string::npos) {
                    ++nDoorSwitch;
                } else if (msg.find("坐过站") != std::string::npos) {
                    ++nSkipStop;
                }
            } else if (tag == "上车处理" || tag == "下车处理") {
                // 「站台S 列车T 处理乘客 ID=P，…耗时 D秒」
                size_t pS = msg.find(kPlatTag);
                size_t pT2 = msg.find(kTrainRef);
                if (pS != std::string::npos && pT2 != std::string::npos && pT2 > pS) {
                    int st = std::atoi(msg.c_str() + pS + std::strlen(kPlatTag));
                    int trainID = std::atoi(msg.c_str() + pT2 + std::strlen(kTrainRef));
                    if (tag == "上车处理") { boarded[trainID][st]++; ++nBoard; }
                    else { alighted[trainID][st]++; ++nAlight; }
                }
            } else if (tag == "异常事件") {
                ++nAbnormal;
                // 保留异常事件原文（时间 + 消息），供前端「冲突识别与疏解」展示扰动轨迹
                if (abnormalLines.size() < 400) {
                    abnormalLines.push_back(std::make_pair(T, msg));
                }
            }
        }

        ds << "\"events\":{\"byEventID\":{"
           << "\"50\":" << nArrive << ",\"51\":" << nDepart << ","
           << "\"51x\":" << nDestroy << "},\n";
        ds << "\"trainArrive\":" << nArrive << ",\"trainDepart\":" << nDepart
           << ",\"trainDestroy\":" << nDestroy << ",\"doorSwitch\":" << nDoorSwitch
           << ",\"skipStop\":" << nSkipStop
           << ",\"boardRecords\":" << nBoard << ",\"alightRecords\":" << nAlight
           << ",\"abnormalLogs\":" << nAbnormal
           << ",\"perturbInjected\":" << perturbFired
           << ",\"perturbRequested\":" << (int)opt.perturbs.size()
           << ",\"debugLogLines\":" << (int)logs.size() << "},\n";

        // ---- perturbLog：扰动/异常事件原文（引擎 AbnormalEvents 的调试输出）----
        ds << "\"perturbLog\":[";
        for (size_t i = 0; i < abnormalLines.size(); ++i) {
            if (i) ds << ",";
            ds << "{\"t\":" << abnormalLines[i].first << ",\"msg\":" << tf::J(abnormalLines[i].second) << "}";
        }
        ds << "],\n";

        // ---- trainRecords：逐列逐站运行记录（到发时刻 / 上下车人数 / 断面载客 / 满载率）----
        //      这是课题要求的「时间序列化列车运行记录」，全部由引擎日志与事件还原。
        //      capacity 字段给出**本次运行的统一基准定员**（默认 2000，--capacity 可覆盖）；
        //      逐车的实际定员见每列的 capacity 字段（多编组下各列不同），
        //      满载率一律用**该列自己的定员**作分母 —— 否则改了定员/编组后满载率会失真。
        const int capBase = (opt.trainCapacity > 0) ? opt.trainCapacity : TRAIN_CAPACITY_DEFAULT;
        ds << "\"trainRecords\":{\"capacity\":" << capBase << ",\"oneWayTime\":"
           << (TRAIN_SECTION_TIME * (LINE_STATION_COUNT - 1) + TRAIN_STOP_TIME * LINE_STATION_COUNT)
           << ",\"stopsPerTrip\":" << LINE_STATION_COUNT << ",\"list\":[";
        bool firstR = true;
        int peakOnboard = 0;
        for (std::map<int, std::map<int, std::pair<int, int> > >::iterator it = actual.begin(); it != actual.end(); ++it) {
            int tid = it->first;
            int dir = actualDir.count(tid) ? actualDir[tid]
                    : (trainDirLookup(tid, trainDirMap, serviceCount));
            // 该列车的实际定员：优先取逐车表（含多编组），否则用统一基准
            int trainCapForLoad = TT.trainCapacity.count(tid) ? TT.trainCapacity[tid] : capBase;
            if (trainCapForLoad <= 0) trainCapForLoad = TRAIN_CAPACITY_DEFAULT;
            // 该列车的编组车厢数（可变编组；未指定时为引擎默认 COND_TRAIN_CAR_COUNT）
            int carsForExport = TT.trainCars.count(tid) ? TT.trainCars[tid] : COND_TRAIN_CAR_COUNT;
            // 按运行方向排列车站
            std::vector<int> seq;
            for (std::map<int, std::pair<int, int> >::iterator s = it->second.begin(); s != it->second.end(); ++s)
                seq.push_back(s->first);
            if (dir < 0) std::reverse(seq.begin(), seq.end());

            if (!firstR) ds << ",";
            firstR = false;
            ds << "{\"trainID\":" << tid << ",\"direction\":" << dir
               << ",\"capacity\":" << trainCapForLoad << ",\"cars\":" << carsForExport << ",\"stops\":[";
            int onboard = 0;
            for (size_t k = 0; k < seq.size(); ++k) {
                int st = seq[k];
                int arr = it->second[st].first;
                int dep = it->second[st].second;
                int bd = boarded.count(tid) ? boarded[tid][st] : 0;
                int al = alighted.count(tid) ? alighted[tid][st] : 0;
                onboard += bd - al;
                if (onboard < 0) onboard = 0;
                if (onboard > peakOnboard) peakOnboard = onboard;
                if (k) ds << ",";
                ds << "{\"station\":" << st << ",\"arrive\":" << arr << ",\"depart\":" << dep
                   << ",\"boarded\":" << bd << ",\"alighted\":" << al
                   << ",\"onboard\":" << onboard
                   << ",\"loadFactor\":" << tf::F((double)onboard / (double)trainCapForLoad, 4) << "}";
            }
            ds << "]}";
        }
        ds << "],\"peakOnboard\":" << peakOnboard << "},\n";

        // ---- stationFlow：分阶段「车站客流演化日志」----
        //      阶段内：到达人数（乘客生成）· 上车/下车人数（引擎事件19/26 记录）·
        //              候车峰值（逐刻序列）· 平均等候时间（引擎 Passenger 时间戳）
        {
            int stage = (opt.stageSeconds > 0) ? opt.stageSeconds : 0;
            int stageCount = stage > 0 ? ((opt.simSeconds + stage - 1) / stage) : 1;
            if (stage <= 0) stage = opt.simSeconds;

            // 逐站逐阶段累加
            std::vector<std::vector<int> > sArr, sBd, sAl, sWaitPeak, sPoolPeak;
            std::vector<std::vector<double> > sWaitSum, sPoolSum;
            std::vector<std::vector<int> > sWaitCnt, sPoolCnt;
            sArr.assign(LINE_STATION_COUNT + 1, std::vector<int>(stageCount, 0));
            sBd.assign(LINE_STATION_COUNT + 1, std::vector<int>(stageCount, 0));
            sAl.assign(LINE_STATION_COUNT + 1, std::vector<int>(stageCount, 0));
            sWaitPeak.assign(LINE_STATION_COUNT + 1, std::vector<int>(stageCount, 0));
            sPoolPeak.assign(LINE_STATION_COUNT + 1, std::vector<int>(stageCount, 0));
            sWaitSum.assign(LINE_STATION_COUNT + 1, std::vector<double>(stageCount, 0.0));
            sPoolSum.assign(LINE_STATION_COUNT + 1, std::vector<double>(stageCount, 0.0));
            sWaitCnt.assign(LINE_STATION_COUNT + 1, std::vector<int>(stageCount, 0));
            sPoolCnt.assign(LINE_STATION_COUNT + 1, std::vector<int>(stageCount, 0));

            // 到达（生成）
            for (std::map<int, Passenger>::iterator p = sim.Passengers.begin(); p != sim.Passengers.end(); ++p) {
                const Passenger& pp = p->second;
                int st = pp.StartStationID;
                if (st < 1 || st > LINE_STATION_COUNT) continue;
                int bi = pp.ArrivalTime / stage;
                if (bi >= 0 && bi < stageCount) sArr[st][bi]++;
            }
            // 上车 / 下车（按该列车在该站的到站时刻归入阶段）
            for (std::map<int, std::map<int, int> >::iterator t = boarded.begin(); t != boarded.end(); ++t) {
                for (std::map<int, int>::iterator s = t->second.begin(); s != t->second.end(); ++s) {
                    int st = s->first;
                    if (st < 1 || st > LINE_STATION_COUNT) continue;
                    int at = actual.count(t->first) && actual[t->first].count(st) ? actual[t->first][st].first : 0;
                    int bi = at / stage;
                    if (bi >= 0 && bi < stageCount) sBd[st][bi] += s->second;
                }
            }
            for (std::map<int, std::map<int, int> >::iterator t = alighted.begin(); t != alighted.end(); ++t) {
                for (std::map<int, int>::iterator s = t->second.begin(); s != t->second.end(); ++s) {
                    int st = s->first;
                    if (st < 1 || st > LINE_STATION_COUNT) continue;
                    int at = actual.count(t->first) && actual[t->first].count(st) ? actual[t->first][st].first : 0;
                    int bi = at / stage;
                    if (bi >= 0 && bi < stageCount) sAl[st][bi] += s->second;
                }
            }
            // 候车峰值与站台在场峰值（逐刻序列 → 阶段内取最大 / 均值）
            for (int st = 1; st <= LINE_STATION_COUNT; ++st) {
                for (size_t r = 0; r < seriesWaiting.size(); ++r) {
                    int tk = seriesTicks[r];
                    int bi = tk / stage;
                    if (bi < 0 || bi >= stageCount) continue;
                    int v = seriesWaiting[r][st - 1];
                    if (v > sWaitPeak[st][bi]) sWaitPeak[st][bi] = v;
                    int vp = seriesPool[r][st - 1];
                    if (vp > sPoolPeak[st][bi]) sPoolPeak[st][bi] = vp;
                    sPoolSum[st][bi] += vp;
                    sPoolCnt[st][bi] += 1;
                }
            }
            // 平均等候（按起始站与到达时刻归入阶段）
            for (std::map<int, Passenger>::iterator p = sim.Passengers.begin(); p != sim.Passengers.end(); ++p) {
                const Passenger& pp = p->second;
                int st = pp.StartStationID;
                if (st < 1 || st > LINE_STATION_COUNT) continue;
                int bi = pp.ArrivalTime / stage;
                if (bi < 0 || bi >= stageCount) continue;
                int w = pp.GetTotalWaitTime(sim.CurrentTime);
                sWaitSum[st][bi] += w;
                sWaitCnt[st][bi] += 1;
            }

            ds << "\"stationFlow\":{\"stageSeconds\":" << stage << ",\"stageCount\":" << stageCount << ",\"stations\":[";
            for (int st = 1; st <= LINE_STATION_COUNT; ++st) {
                if (st > 1) ds << ",";
                ds << "{\"station\":" << st << ",\"stages\":[";
                for (int b = 0; b < stageCount; ++b) {
                    if (b) ds << ",";
                    ds << "{\"t0\":" << (b * stage) << ",\"t1\":" << ((b + 1) * stage - 1)
                       << ",\"arrivals\":" << sArr[st][b]
                       << ",\"boardings\":" << sBd[st][b]
                       << ",\"alightings\":" << sAl[st][b]
                       << ",\"waitPeak\":" << sWaitPeak[st][b]
                       << ",\"poolPeak\":" << sPoolPeak[st][b]
                       << ",\"poolAvg\":" << tf::F(sPoolCnt[st][b] ? sPoolSum[st][b] / sPoolCnt[st][b] : 0.0, 1)
                       << ",\"avgWait\":" << tf::F(sWaitCnt[st][b] ? sWaitSum[st][b] / sWaitCnt[st][b] : 0.0, 1)
                       << ",\"sampleCount\":" << sWaitCnt[st][b] << "}";
                }
                ds << "]}";
            }
            ds << "]},\n";
        }

        // ---- timetable：计划（主机自建，未加扰动） + 实际（引擎日志还原） ----
        //      注意：计划**不再**是解析式，而是主机按运营场景（发车间隔计划 / 交路 / 快慢车 /
        //      单车时刻调整）真正下发的时刻；实际 = 计划 + 到发扰动。两者之差就是真实偏差。
        ds << "\"timetable\":{\n";
        ds << "  \"serviceCount\":" << serviceCount << ",\n";
        ds << "  \"plannedTrains\":" << (int)TT.plan.size() << ",\n";
        ds << "  \"plan\":[";
        bool firstT = true;
        for (std::map<int, std::map<int, std::pair<int, int> > >::iterator it = TT.plan.begin();
             it != TT.plan.end(); ++it) {
            if (!firstT) ds << ",";
            firstT = false;
            int dir = trainDirLookup(it->first, trainDirMap, serviceCount);
            ds << "{\"trainID\":" << it->first << ",\"direction\":" << dir << ",\"stops\":[";
            bool firstS = true;
            for (std::map<int, std::pair<int, int> >::iterator s = it->second.begin();
                 s != it->second.end(); ++s) {
                if (!firstS) ds << ",";
                firstS = false;
                ds << "{\"station\":" << s->first << ",\"arrive\":" << s->second.first
                   << ",\"depart\":" << s->second.second << "}";
            }
            ds << "]}";
        }
        ds << "],\n";

        ds << "  \"actual\":[";
        bool firstA = true;
        for (std::map<int, std::map<int, std::pair<int, int> > >::iterator it = actual.begin(); it != actual.end(); ++it) {
            if (!firstA) ds << ",";
            firstA = false;
            // 方向：优先取日志还原值；缺失时按引擎的发车顺序回退（前 serviceCount 列为上行）
            int dir = 0;
            if (actualDir.count(it->first)) dir = actualDir[it->first];
            else dir = (it->first <= serviceCount) ? 1 : -1;
            ds << "{\"trainID\":" << it->first << ",\"direction\":" << dir << ",\"stops\":[";
            bool firstS = true;
            for (std::map<int, std::pair<int, int> >::iterator s = it->second.begin(); s != it->second.end(); ++s) {
                if (!firstS) ds << ",";
                firstS = false;
                ds << "{\"station\":" << s->first << ",\"arrive\":" << s->second.first
                   << ",\"depart\":" << s->second.second << "}";
            }
            ds << "]}";
        }
        ds << "]\n},\n";
    }

    // ---- stations：每站队列 / 行人池 / 门洞状态 / 门负载 ----
    ds << "\"stations\":[";
    for (int s = 1; s <= LINE_STATION_COUNT; ++s) {
        if (s > 1) ds << ",";
        std::map<int, PedestrianPool>::iterator pi = sim.StationPedestrianPools.find(s);
        std::map<int, PlatformMap>::iterator mi = sim.StationMaps.find(s);
        int dL = 0, dR = 0;
        if (mi != sim.StationMaps.end()) { dL = mi->second.DoorState[0]; dR = mi->second.DoorState[1]; }
        ds << "{\"id\":" << s
           << ",\"entranceQueue\":" << (int)sim.StationEntranceQueues[s].size()
           << ",\"waitingQueue\":" << (int)sim.StationWaitingQueues[s].size()
           << ",\"alightingQueue\":" << (int)sim.StationAlightingQueues[s].size()
           << ",\"leavingQueue\":" << (int)sim.StationLeavingQueues[s].size();
        if (pi != sim.StationPedestrianPools.end()) {
            ds << ",\"poolCount\":" << pi->second.Count;
            ds << ",\"doorLoad\":[";
            for (int side = 0; side < 2; ++side) {
                if (side) ds << ",";
                ds << "[";
                for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k) { if (k) ds << ","; ds << pi->second.DoorLoad[side][k]; }
                ds << "]";
            }
            ds << "],\"alightLoad\":[";
            for (int side = 0; side < 2; ++side) {
                if (side) ds << ",";
                ds << "[";
                for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k) { if (k) ds << ","; ds << pi->second.AlightLoad[side][k]; }
                ds << "]";
            }
            ds << "],\"corridorBusy\":[" << (int)pi->second.CorridorBusy[0] << "," << (int)pi->second.CorridorBusy[1] << "]";
        } else {
            ds << ",\"poolCount\":0,\"doorLoad\":[[0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0]]"
               << ",\"alightLoad\":[[0,0,0,0,0,0,0,0],[0,0,0,0,0,0,0,0]],\"corridorBusy\":[0,0]";
        }
        ds << ",\"doorState\":[" << dL << "," << dR << "]}";
    }
    ds << "],\n";

    // ---- trains：当前存活列车 ----
    ds << "\"trains\":[";
    {
        bool first = true;
        for (std::map<int, Train>::iterator it = sim.Trains.begin(); it != sim.Trains.end(); ++it) {
            const Train& t = it->second;
            if (!first) ds << ",";
            first = false;
            int onboard = 0;
            for (std::map<int, Passenger>::iterator p = sim.Passengers.begin(); p != sim.Passengers.end(); ++p)
                if (p->second.TrainID == t.TrainID) ++onboard;   // 仅用于末刻快照
            ds << "{\"id\":" << t.TrainID << ",\"direction\":" << t.Direction
               << ",\"status\":" << (int)t.Status
               << ",\"currentStation\":" << t.CurrentStationID
               << ",\"nextStation\":" << t.NextStationID
               << ",\"prevStation\":" << t.PrevStationID
               << ",\"arriveTime\":" << t.ArriveTime
               << ",\"departTime\":" << t.DepartTime
               << ",\"onboard\":" << onboard << "}";
        }
    }
    ds << "],\n";

    // ---- groups：乘客组 ----
    {
        int active = 0, totalMembers = 0, maxSize = 0;
        std::map<int, int> bySize;
        ds << "\"groups\":{";
        ds << "\"total\":" << (int)sim.Groups.size() << ",";
        ds << "\"list\":[";
        bool first = true;
        for (std::map<int, PassengerGroup>::iterator it = sim.Groups.begin(); it != sim.Groups.end(); ++it) {
            const PassengerGroup& g = it->second;
            int sz = g.GetGroupSize();
            ++active;
            totalMembers += sz;
            if (sz > maxSize) maxSize = sz;
            int bucket = (sz / 5) * 5;
            bySize[bucket]++;
            if (!first) ds << ",";
            first = false;
            ds << "{\"id\":" << g.GroupID << ",\"locationType\":" << g.LocationType
               << ",\"locationID\":" << g.LocationID << ",\"segmentEnd\":" << g.SegmentEndID
               << ",\"status\":" << (int)g.Status << ",\"sceneTime\":" << g.SceneTime
               << ",\"carIndex\":" << g.CarIndex << ",\"size\":" << sz << "}";
        }
        ds << "],";
        ds << "\"count\":" << active << ",\"totalMembers\":" << totalMembers
           << ",\"maxSize\":" << maxSize << ",\"sizeHistogram\":{";
        { bool f = true; for (std::map<int, int>::iterator i = bySize.begin(); i != bySize.end(); ++i) { if (!f) ds << ","; f = false; ds << tf::J(tf::I(i->first)) << ":" << i->second; } }
        ds << "}},\n";
    }

    // ---- series：时间序列 ----
    ds << "\"series\":{\"step\":" << opt.seriesStep << ",\"ticks\":[";
    for (size_t i = 0; i < seriesTicks.size(); ++i) { if (i) ds << ","; ds << seriesTicks[i]; }
    ds << "],\n\"stationCount\":" << LINE_STATION_COUNT << ",\n";
    const char* sNames[6] = { "pool", "waiting", "entrance", "leaving", "alighting", "doorOpen" };
    const std::vector<std::vector<int> >* sData[6] = { &seriesPool, &seriesWaiting, &seriesEntrance, &seriesLeaving, &seriesAlighting, &seriesDoorOpen };
    ds << "\"data\":{";
    for (int m = 0; m < 6; ++m) {
        if (m) ds << ",";
        ds << tf::J(sNames[m]) << ":[";
        const std::vector<std::vector<int> >& mat = *sData[m];
        for (int s = 0; s < LINE_STATION_COUNT; ++s) {
            if (s) ds << ",";
            ds << "[";
            for (size_t r = 0; r < mat.size(); ++r) { if (r) ds << ","; ds << mat[r][s]; }
            ds << "]";
        }
        ds << "]";
    }
    ds << "}},\n";

    // ---- traceMeta ----
    ds << "\"traceMeta\":{";
    {
        bool first = true;
        for (std::map<int, StationTrace>::iterator it = traces.begin(); it != traces.end(); ++it) {
            StationTrace& tr = it->second;
            if (!first) ds << ",";
            first = false;
            ds << tf::J(tf::I(tr.station)) << ":{\"station\":" << tr.station
               << ",\"startTick\":" << tr.startTick << ",\"endTick\":" << tr.endTick
               << ",\"step\":" << tr.step
               << ",\"passengerCount\":" << (int)tr.pax.size()
               << ",\"poolPeak\":" << tr.poolPeak
               << ",\"file\":" << tf::J("trace_" + tf::I(tr.station) + ".json") << "}";
        }
    }
    ds << "}\n";
    ds << "}\n";
    ds.close();

    // ========================================================================
    //  导出 2：passengers.json（全量乘客明细）
    // ========================================================================
    {
        std::ofstream pf((dir + "passengers.json").c_str());
        pf << "{\"count\":" << (int)sim.Passengers.size() << ",\"list\":[\n";
        bool first = true;
        for (std::map<int, Passenger>::iterator it = sim.Passengers.begin(); it != sim.Passengers.end(); ++it) {
            const Passenger& p = it->second;
            if (!first) pf << ",\n";
            first = false;
            pf << "{\"id\":" << p.PassengerID
               << ",\"ss\":" << p.StartStationID
               << ",\"cs\":" << p.CurrentStationID
               << ",\"ds\":" << p.DestinationStationID
               << ",\"at\":" << p.ArrivalTime
               << ",\"st\":" << (int)p.Status
               << ",\"mw\":" << p.MaxWaitTime
               << ",\"mtc\":" << p.MaxTransferCount
               << ",\"tc\":" << p.TransferCount
               << ",\"wt\":" << p.GetTotalWaitTime(sim.CurrentTime)
               << ",\"tt\":" << p.GetTotalTravelTime(sim.CurrentTime)
               << ",\"gid\":" << p.GroupID
               << ",\"tid\":" << p.TrainID
               << ",\"slot\":" << p.PlatformDoorIdx
               << ",\"px\":" << tf::F(p.PlatformX, 3)
               << ",\"py\":" << tf::F(p.PlatformY, 3)
               << ",\"ep\":" << p.EnterPlatformEndTime
               << ",\"bs\":" << p.BoardStartTime
               << ",\"be\":" << p.BoardEndTime
               << ",\"as\":" << p.AlightStartTime
               << ",\"ae\":" << p.AlightEndTime
               << ",\"lv\":" << p.LeaveTime;
            if (!p.AbandonReason.empty()) pf << ",\"ar\":" << tf::J(p.AbandonReason);
            if (!p.OfflineReason.empty()) pf << ",\"or\":" << tf::J(p.OfflineReason);
            pf << "}";
        }
        pf << "\n]}\n";
        pf.close();
    }

    // ========================================================================
    //  导出 3：series.json（独立文件，便于前端单独按需加载）
    // ========================================================================
    {
        std::ofstream sf((dir + "series.json").c_str());
        sf << "{\"step\":" << opt.seriesStep << ",\"stationCount\":" << LINE_STATION_COUNT << ",\"ticks\":[";
        for (size_t i = 0; i < seriesTicks.size(); ++i) { if (i) sf << ","; sf << seriesTicks[i]; }
        sf << "],\"data\":{";
        for (int m = 0; m < 6; ++m) {
            if (m) sf << ",";
            sf << tf::J(sNames[m]) << ":[";
            const std::vector<std::vector<int> >& mat = *sData[m];
            for (int s = 0; s < LINE_STATION_COUNT; ++s) {
                if (s) sf << ",";
                sf << "[";
                for (size_t r = 0; r < mat.size(); ++r) { if (r) sf << ","; sf << mat[r][s]; }
                sf << "]";
            }
            sf << "]";
        }
        sf << "}}\n";
        sf.close();
    }

    // ========================================================================
    //  导出 4：trace_<站台>.json（站台微观轨迹）
    // ========================================================================
    for (std::map<int, StationTrace>::iterator it = traces.begin(); it != traces.end(); ++it) {
        StationTrace& tr = it->second;
        std::ofstream tf2((dir + "trace_" + tf::I(tr.station) + ".json").c_str());
        tf2 << "{\n";

        // meta
        int samples = (int)tr.countPool.size();
        int totalSamples = 0;
        for (size_t i = 0; i < tr.pax.size(); ++i) totalSamples += (int)tr.pax[i].pos.size() / 2;
        tf2 << "\"meta\":{\"stationID\":" << tr.station
            << ",\"startTick\":" << tr.startTick
            << ",\"endTick\":" << tr.endTick
            << ",\"tickSeconds\":1,\"step\":" << tr.step
            << ",\"posEnc\":" << tf::J("delta-cm")
            << ",\"simSeconds\":" << opt.simSeconds
            << ",\"totalPassengers\":" << sim.Stats.TotalPassengers
            << ",\"departed\":" << sim.Stats.TotalDeparted
            << ",\"abandoned\":" << sim.Stats.TotalAbandoned
            << ",\"generatedBy\":" << tf::J("03_frontend/engine/tf_export.cpp（test01 引擎 · 社会力模型 + 连续坐标地图）")
            << ",\"units\":" << tf::J("坐标均为厘米整数（前端 /100 得米）；tick=1s；pos 为增量编码（首点绝对，其后相对上一采样点，前端前缀和还原）")
            << ",\"poolPeak\":" << tr.poolPeak
            << ",\"samples\":" << totalSamples
            << ",\"passengerCount\":" << (int)tr.pax.size()
            << ",\"ticks\":" << samples << "},\n";

        // statusNames / statusCodes
        tf2 << "\"statusNames\":{";
        for (int s = 0; s <= 15; ++s) { if (s) tf2 << ","; tf2 << tf::J(tf::I(s)) << ":" << tf::J(GetStatusName(0, s)); }
        tf2 << "},\n";
        tf2 << "\"statusCodes\":{\"generated\":0,\"entering\":1,\"waiting\":2,\"waitingBoarding\":3,"
            << "\"boarding\":4,\"inTransit\":5,\"alighting\":6,\"waitingLeaving\":7,\"leaving\":8,"
            << "\"toLeaving\":13,\"departed\":9,\"abandoned\":10},\n";

        // map（站台几何，cm）
        PlatformMap pm;
        pm.Initialize();
        tf2 << "\"map\":{";
        tf2 << "\"width\":" << (int)(PLATFORM_WIDTH * 100)
            << ",\"length\":" << (int)(PLATFORM_LENGTH * 100)
            << ",\"cell\":" << (int)(PLATFORM_CELL * 100)
            << ",\"doorCount\":" << PLATFORM_DOOR_COUNT
            << ",\"doorWidth\":" << (int)(PLATFORM_DOOR_WIDTH * 100)
            << ",\"doorSpacing\":" << (int)(PLATFORM_DOOR_SPACING * 100)
            << ",\"doorFirstCenter\":" << (int)(PLATFORM_DOOR_FIRST_CENTER * 100)
            << ",\"concourseDepth\":" << (int)(PLATFORM_CONCOURSE_DEPTH * 100)
            << ",\"doorTrainX\":" << (int)(PLATFORM_UP_DOOR_TRAIN_X * 100)
            << ",\"doorTrainArriveX\":" << (int)(PLATFORM_DOOR_TRAIN_ARRIVE_X * 100)
            << ",\"waypointOut\":" << (int)(PLATFORM_DOOR_WAYPOINT_OUT * 100)
            << ",\"waypointIn\":" << (int)(PLATFORM_DOOR_WAYPOINT_IN * 100);
        tf2 << ",\"core\":[100,0,1100," << (int)(PLATFORM_LENGTH * 100) << "]"
            << ",\"upStrip\":[0,0,100," << (int)(PLATFORM_LENGTH * 100) << "]"
            << ",\"downStrip\":[1100,0,1200," << (int)(PLATFORM_LENGTH * 100) << "]";
        tf2 << ",\"upSlots\":[";
        for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k) {
            if (k) tf2 << ",";
            tf2 << "[0," << (int)(DoorYMin(k) * 100) << ",100," << (int)(DoorYMax(k) * 100) << "]";
        }
        tf2 << "],\"downSlots\":[";
        for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k) {
            if (k) tf2 << ",";
            tf2 << "[1100," << (int)(DoorYMin(k) * 100) << ",1200," << (int)(DoorYMax(k) * 100) << "]";
        }
        tf2 << "],\"doorCentersY\":[";
        for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k) { if (k) tf2 << ","; tf2 << (int)(DoorCenterY(k) * 100); }
        tf2 << "],\"boardTargetsUp\":[";
        for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k) { if (k) tf2 << ","; tf2 << "[" << (int)(PLATFORM_UP_DOOR_TRAIN_X * 100) << "," << (int)(DoorCenterY(k) * 100) << "]"; }
        tf2 << "],\"boardTargetsDown\":[";
        for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k) { if (k) tf2 << ","; tf2 << "[" << (int)(PLATFORM_DOWN_DOOR_TRAIN_X * 100) << "," << (int)(DoorCenterY(k) * 100) << "]"; }
        tf2 << "],\"exitTop\":[100,0,1100," << (int)(PLATFORM_CONCOURSE_DEPTH * 100) << "]"
            << ",\"exitBottom\":[100," << (int)((PLATFORM_LENGTH - PLATFORM_CONCOURSE_DEPTH) * 100)
            << ",1100," << (int)(PLATFORM_LENGTH * 100) << "]";
        tf2 << ",\"exitTargetsTop\":[";
        { const float cols[6] = { 1.7f, 3.3f, 4.9f, 6.5f, 8.1f, 9.7f };
          for (int k = 0; k < 6; ++k) { if (k) tf2 << ","; tf2 << "[" << (int)(cols[k] * 100) << "," << (int)(PLATFORM_CONCOURSE_DEPTH * 50) << "]"; } }
        tf2 << "],\"exitTargetsBottom\":[";
        { const float cols[6] = { 1.7f, 3.3f, 4.9f, 6.5f, 8.1f, 9.7f };
          for (int k = 0; k < 6; ++k) { if (k) tf2 << ","; tf2 << "[" << (int)(cols[k] * 100) << "," << (int)((PLATFORM_LENGTH - PLATFORM_CONCOURSE_DEPTH * 0.5f) * 100) << "]"; } }
        tf2 << "],\"entrancesTop\":[";
        { const float cols[4] = { 4.5f, 5.3f, 6.1f, 6.9f }; const float rowOff[2] = { 0.3f, 0.7f };
          bool f = true;
          for (int ci = 0; ci < 4; ++ci) for (int ri = 0; ri < 2; ++ri) { if (!f) tf2 << ","; f = false; tf2 << "[" << (int)(cols[ci] * 100) << "," << (int)(rowOff[ri] * 100) << "]"; } }
        tf2 << "],\"entrancesBottom\":[";
        { const float cols[4] = { 4.5f, 5.3f, 6.1f, 6.9f }; const float rowOff[2] = { 0.3f, 0.7f };
          bool f = true;
          for (int ci = 0; ci < 4; ++ci) for (int ri = 0; ri < 2; ++ri) { if (!f) tf2 << ","; f = false;
            tf2 << "[" << (int)(cols[ci] * 100) << "," << (int)((PLATFORM_LENGTH - PLATFORM_CONCOURSE_DEPTH + rowOff[ri]) * 100) << "]"; } }
        tf2 << "],\"zones\":[";
        for (size_t z = 0; z < pm.Zones.size(); ++z) {
            if (z) tf2 << ",";
            tf2 << "{\"kind\":" << pm.Zones[z].Kind << ",\"side\":" << pm.Zones[z].Side
               << ",\"door\":" << pm.Zones[z].DoorIndex
               << ",\"area\":[" << (int)(pm.Zones[z].Area.X0 * 100) << "," << (int)(pm.Zones[z].Area.Y0 * 100)
               << "," << (int)(pm.Zones[z].Area.X1 * 100) << "," << (int)(pm.Zones[z].Area.Y1 * 100) << "]}";
        }
        tf2 << "],\"walls\":{";
        // 两端边界墙
        tf2 << "\"ends\":[[0,0,1200,0],[0," << (int)(PLATFORM_LENGTH * 100) << ",1200," << (int)(PLATFORM_LENGTH * 100) << "],"
            << "[0,0,0," << (int)(PLATFORM_LENGTH * 100) << "],[1200,0,1200," << (int)(PLATFORM_LENGTH * 100) << "]],";
        // 两侧门洞：closed / open 两套（用一份新地图分别构造两种态，保证与引擎 RebuildWalls 一致）
        for (int side = 0; side < 2; ++side) {
            if (side) tf2 << ",";
            tf2 << tf::J(side == 0 ? "side0" : "side1") << ":{";
            for (int mode = 0; mode < 2; ++mode) {
                if (mode) tf2 << ",";
                PlatformMap m2;
                m2.Initialize();
                m2.SetAllDoorCorridors(mode == 0 ? DOOR_CORRIDOR_BLOCKED : DOOR_CORRIDOR_BOARDING);
                tf2 << tf::J(mode == 0 ? "closed" : "open") << ":[";
                bool f = true;
                for (size_t w = 0; w < m2.Walls.size(); ++w) {
                    const WallSegment& ws = m2.Walls[w];
                    // 只导出该侧的墙段（核心区侧墙 x=1 或 x=11，以及该侧槽位侧壁）
                    bool isSide = false;
                    if (side == 0 && (fabs(ws.X0 - PLATFORM_CORE_X0) < 1e-4f) && (fabs(ws.X1 - PLATFORM_CORE_X0) < 1e-4f)) isSide = true;
                    if (side == 1 && (fabs(ws.X0 - PLATFORM_CORE_X1) < 1e-4f) && (fabs(ws.X1 - PLATFORM_CORE_X1) < 1e-4f)) isSide = true;
                    if (side == 0 && fabs(ws.Y1 - ws.Y0) < 1e-4f && ws.X0 >= 0.0f && ws.X1 <= PLATFORM_UP_DOOR_X1 + 1e-4f) isSide = true;
                    if (side == 1 && fabs(ws.Y1 - ws.Y0) < 1e-4f && ws.X0 >= PLATFORM_DOWN_DOOR_X0 - 1e-4f) isSide = true;
                    if (!isSide) continue;
                    if (!f) tf2 << ",";
                    f = false;
                    tf2 << "[" << (int)(ws.X0 * 100) << "," << (int)(ws.Y0 * 100)
                       << "," << (int)(ws.X1 * 100) << "," << (int)(ws.Y1 * 100) << "]";
                }
                tf2 << "]";
            }
            tf2 << "}";
        }
        tf2 << "}},\n";

        // doorRuns
        tf2 << "\"doorRuns\":{\"tick\":[";
        for (size_t i = 0; i < tr.doorTick.size(); ++i) { if (i) tf2 << ","; tf2 << tr.doorTick[i]; }
        tf2 << "],\"left\":[";
        for (size_t i = 0; i < tr.doorLeft.size(); ++i) { if (i) tf2 << ","; tf2 << tr.doorLeft[i]; }
        tf2 << "],\"right\":[";
        for (size_t i = 0; i < tr.doorRight.size(); ++i) { if (i) tf2 << ","; tf2 << tr.doorRight[i]; }
        tf2 << "]},\n";

        // counts
        tf2 << "\"counts\":{\"pool\":[";
        for (size_t i = 0; i < tr.countPool.size(); ++i) { if (i) tf2 << ","; tf2 << tr.countPool[i]; }
        tf2 << "],\"walking\":[";
        for (size_t i = 0; i < tr.countWalking.size(); ++i) { if (i) tf2 << ","; tf2 << tr.countWalking[i]; }
        tf2 << "],\"queued\":[";
        for (size_t i = 0; i < tr.countQueued.size(); ++i) { if (i) tf2 << ","; tf2 << tr.countQueued[i]; }
        tf2 << "],\"leaving\":[";
        for (size_t i = 0; i < tr.countLeaving.size(); ++i) { if (i) tf2 << ","; tf2 << tr.countLeaving[i]; }
        tf2 << "]},\n";

        // passengers
        tf2 << "\"passengers\":[\n";
        for (size_t i = 0; i < tr.pax.size(); ++i) {
            PassengerTrace& pt = tr.pax[i];
            if (i) tf2 << ",\n";
            tf2 << "{\"id\":" << pt.id << ",\"tt\":" << pt.targetType << ",\"slot\":" << pt.slot
                << ",\"ss\":" << pt.startStation << ",\"ds\":" << pt.destStation
                << ",\"mw\":" << pt.maxWait << ",\"r\":" << pt.radiusCm << ",\"v0\":" << pt.v0Cm
                << ",\"t0\":" << pt.t0 << ",\"t1\":" << pt.t1 << ",\"s0\":" << pt.s0 << ",\"st\":[";
            for (size_t k = 0; k < pt.stTicks.size(); ++k) {
                if (k) tf2 << ",";
                tf2 << "[" << pt.stTicks[k] << "," << pt.stCodes[k] << "]";
            }
            tf2 << "],\"pos\":[";
            for (size_t k = 0; k < pt.pos.size(); ++k) { if (k) tf2 << ","; tf2 << pt.pos[k]; }
            tf2 << "]}";
        }
        tf2 << "\n]}\n";
        tf2.close();
    }

    if (!opt.quiet) {
        std::printf("导出完成 -> %s\n", dir.c_str());
        std::printf("  dataset.json / passengers.json / series.json");
        for (std::map<int, StationTrace>::iterator it = traces.begin(); it != traces.end(); ++it)
            std::printf(" / trace_%d.json", it->first);
        std::printf("\n");
    }
    std::printf("PASSENGERS=%d DEPARTED=%d ABANDONED=%d EVENTS=%d TRACES=%d WALL_SEC=%.3f\n",
                sim.Stats.TotalPassengers, sim.Stats.TotalDeparted, sim.Stats.TotalAbandoned,
                sim.Stats.TotalEventsProcessed, (int)traces.size(), wallSec);
    return 0;
}
