// ============================================================================
//  yyf_export.cpp —— yyf 后端仿真引擎「主机 / 导出器」（新前端的唯一引擎适配层）
// ----------------------------------------------------------------------------
//  定位：**不改 02_backend_yyf 的任何文件**（后端只作只读引擎）。本文件位于前端目录内，
//        用 #include 复用 yyf 的 Simulation.h，自己驱动 1 秒主循环，并把引擎状态导出为
//        前端可消费的 19 键 JSON 契约。
//
//  与旧 test01 主机（_archive/tf_export.cpp）的关键差异 —— 为什么不是"改个 include 就完事"：
//    · 旧主机**自建时刻表**：Reset() + 手工铺 50/51 事件。yyf 把线路/车站/时刻表/车底
//      全部收进 WuDRConfig，由 Simulation::Initialize() 一次性建好；手工铺事件会与内核的
//      StopInfo/站台股道/车底（TrainSet）分配脱节。→ 改为 BuildConfigForRun + Initialize。
//    · 站数是**运行期**的：yyf 的 LINE_STATION_COUNT 仍是常量 20，真正生效的是
//      TheLine.GetStationCount()。→ 本文件一律走 HostStationCount()，不再直接引用该常量。
//    · 编组车厢数在 TrainSet.CarCount（yyf 没有 Train::Cars / TrainCarCountTable）。
//    · 候车队列的键是 (站台, 车门槽位) 对，不是站号。→ HostWaitingTotal()。
//    · 没有 Groups / SetGroupMode / G9 走行 setter / Train::TerminalStation / 冲突求解。
//      → 这些能力**不支持**：逐项写进 scenario.notApplied 并在 stderr 打一行（绝不静默）。
//
//  主循环与 Simulation::Run() 等价（只是不开线程）：
//        Tick(CurrentTime) → ProcessDueEvents() → CheckWaitTimeout() → ++CurrentTime/Step
//
//  产物（--out 目录下）：
//        dataset.json        19 键契约：元信息/配置/统计/事件/车站/列车/客流/计划时刻表
//        passengers.json     全量乘客明细（大文件，前端按需分页加载）
//        series.json         逐采样刻的各站人数/队列时间序列（画曲线用）
//        trace_<站台>.json   站台微观轨迹（社会力连续坐标，delta-cm 编码；动画回放用）
//
//  编译： g++ -O2 -std=c++11 -w -I 02_backend_yyf/include yyf_export.cpp -o yyf_export.exe
// ============================================================================

#include "Simulation.h"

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
//  宿主侧适配层（yyf 后端）
// ----------------------------------------------------------------------------
//  站数：yyf 的 `LINE_STATION_COUNT` 仍是编译期常量 20（Common/Common.h），真正生效的
//  拓扑是 Line::StationIDOrder。**本文件不得直接引用该常量**，统一走 HostStationCount()；
//  它的值在 main() 里由 WuDRConfig::StationCount 赋入（BuildDefaultWuDRConfig 之前设定）。
// ============================================================================
static int g_HostStationCount = LINE_DEFAULT_STATION_COUNT;
static const int HOST_STATION_COUNT_MIN = 2;
static const int HOST_STATION_COUNT_MAX = 64;

static int HostStationCount() { return g_HostStationCount; }

// 某站台的候车队列人数。yyf 的键是 (站台ID, 车门槽位 slot)，必须按站求和 ——
// 直接写 StationWaitingQueues[s] 在 C++ 里会**隐式构造**一个 (s,0) 的空队列，
// 既统计错人数、又往引擎状态里塞脏键。
static int HostWaitingTotal(const Simulation& sim, int stationID)
{
    int n = 0;
    for (std::map<std::pair<int, int>, std::vector<QueueEntry> >::const_iterator it =
             sim.StationWaitingQueues.begin(); it != sim.StationWaitingQueues.end(); ++it)
        if (it->first.first == stationID) n += (int)it->second.size();
    return n;
}

// 某列车的编组车厢数：yyf 记在 TrainSet.CarCount（Train 本身没有 Cars 字段）。
static int HostTrainCarCount(const Simulation& sim, int trainID)
{
    const TrainSet* set = sim.TrainSets.FindByTrain(trainID);
    return (set == nullptr || set->CarCount <= 0) ? COND_TRAIN_CAR_COUNT : set->CarCount;
}

// 某列车的实际定员：同样来自车底（未绑定车底时退回内核默认）。
static int HostTrainCapacity(const Simulation& sim, int trainID)
{
    const TrainSet* set = sim.TrainSets.FindByTrain(trainID);
    return (set == nullptr || set->Capacity <= 0) ? TRAIN_CAPACITY_DEFAULT : set->Capacity;
}

// ============================================================================
//  能力边界（诚实上报）
// ----------------------------------------------------------------------------
//  规则：**不支持 ≠ 静默忽略**。凡本主机收下参数、却无法在 yyf 后端真正生效的能力，
//  一律登记进 g_NotApplied（随 dataset.json 的 scenario.notApplied 下发），并在 stderr
//  打一行 `[capability] ...`。登记是**无条件**的：即使用户没传该参数，也要如实说明
//  "本引擎没有这个能力"，避免前端把它当成"支持但本次未启用"。
// ============================================================================
static std::map<std::string, std::string> g_NotApplied;

static void MarkNotApplied(const std::string& cap, const std::string& reason)
{
    g_NotApplied[cap] = reason;
    std::fprintf(stderr, "[capability] 未支持：%s —— %s\n", cap.c_str(), reason.c_str());
}

// 登记 yyf 后端不存在 / 本主机未接的能力。理由必须指向**具体缺失的符号或模块**，
// 不许写"暂不支持"这种无法追责的话。
static void DeclareKnownCapabilityGaps()
{
    MarkNotApplied("group-mode",
        "yyf 的 Simulation 没有运行期分组实体（无 Groups 成员、无 SetGroupMode），分组口径恒为关闭");
    // [patch yyf_backend · P4] 以下 7 条走行能力已由内核补丁真正接通
    //   （include/Implementation/KernelRuntimeTuning.h + 内核 5 处改动），
    //   因此从 notApplied 中移除；取值口径见 scenario 段的 walkJitter/walkSeed/... 字段。
    MarkNotApplied("jitter",
        "yyf 的时刻表由 TheLine 的间隔/运行时分解析式生成，铺表后没有逐事件到发扰动入口");
    MarkNotApplied("short-turn",
        "yyf 的 Train 没有终到站字段（无 Train::TerminalStation），动态时刻表固定跑到线路端站；小交路需内核支持");
    MarkNotApplied("skip-services",
        "yyf 无停运班次接口（列车在 Initialize 内一次性铺好，删除会留下连锁的到发事件）");
    MarkNotApplied("train-offset",
        "yyf 无逐车时刻改写入口（TrainDepart 的时间由线路运行时分与停站时分算出）");
    MarkNotApplied("conflict-simulation",
        "yyf 只有区间单占用 + 最小追踪间隔硬门控（区间被占则列车重试），没有冲突识别/疏解模块");
    MarkNotApplied("operations-report",
        "yyf 主机不产出运营报告（车底运用/交路报表）；dataset 只含 19 键契约内的内容");
    // [patch yyf_backend] formation-physical-doors：**部分实现**，条目保留。
    //   已做通：编组车厢数运行期生效 —— 逐车厢容量条件数 = 车厢数（8 车厢 → 8 个槽位）、
    //           门→车厢映射随之改变（doorsPerCar 2→1）、carCount 与逐车定员写进导出。
    //   未做通：站台**物理门洞数**仍是几何常量 PLATFORM_DOOR_COUNT = 8
    //           （它参与 PlatformMap/PedestrianPool 的数组维度与门中心间距公式，
    //            改成运行期需要重设计站台地图；本轮不做，也不假装做了）。
    MarkNotApplied("formation-physical-doors",
        "部分实现：编组车厢数（逐车厢容量/门容量条件、doorsPerCar、carCount）已运行期生效；"
        "站台物理门洞数仍固定为 8（PLATFORM_DOOR_COUNT 参与站台地图数组维度与门距公式，需重设计站台地图）");
}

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

    // ==================== 线路拓扑（运行期站数）====================
    // 【为什么需要】旧内核把站数写成编译期常量（LINE_STATION_COUNT = 20），换一条不同
    //   站数的线路必须改 C++ 再编译。yyf 把拓扑收进 WuDRConfig（StationCount +
    //   cfg.Stations），本参数就是它在引擎主机上的入口。
    // 【约束】必须在 BuildDefaultWuDRConfig 之前设 cfg.StationCount（后者按站数建站）；
    //   之后由 ValidateWuDRConfig 校验，再由 Simulation::Initialize 建线建站。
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
        // 默认轨迹站台与前端 engine_host._default_trace_stations 保持一致（5,12,17），
        // 这样"不带 --trace-stations"时也会产出多份 trace_*.json（契约要求 >= 3 份）。
        traceStations.push_back(5);
        traceStations.push_back(12);
        traceStations.push_back(17);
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
// 计算车底周转与安全间隔约束。入参是本题时刻表构建出来的"列车服务"列表，
// 以及**逐车逐站的实际计划到站时刻**（plannedArrive[trainID][station] = 秒）。
// 用真实到站时刻而不是"起发 + k×(区间+停站)"的解析式：yyf 的区间运行时分来自
// TheLine.GetRunTimeAt（受限速/能力下降影响），停站时分来自车站停站模板，
// 解析式会与真实时刻表产生偏差，进而把间隔校核算错。
static void ComputeConstraints(const std::vector<ServiceSpec>& svc,
                               const std::map<int, std::map<int, int> >& plannedArrive,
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
        int upEnd = 0, dnEnd = HostStationCount() + 1;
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
            for (int st = 1; st <= HostStationCount(); ++st) {
                std::vector<int> arr;
                for (size_t i = 0; i < svc.size(); ++i) {
                    if (svc[i].dir != dir) continue;
                    // 用真实计划到站时刻（见函数头说明），缺失则跳过该班次
                    std::map<int, std::map<int, int> >::const_iterator tIt =
                        plannedArrive.find(svc[i].trainID);
                    if (tIt == plannedArrive.end()) continue;
                    std::map<int, int>::const_iterator sIt = tIt->second.find(st);
                    if (sIt == tIt->second.end()) continue;
                    arr.push_back(sIt->second);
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

// ============================================================================
//  场景配置：把命令行参数映射到 yyf 的 WuDRConfig（唯一真源）
// ----------------------------------------------------------------------------
//  yyf 把"线路拓扑 / 发车间隔 / 停站时分 / 折返 / 站台容量 / 调度模式"全部收在
//  WuDRConfig 里，由 Simulation::Initialize() 一次性建线、建站、铺时刻表。旧 test01
//  主机那套"Reset() + 手工铺 50/51 事件"在 yyf 里不再成立：
//    · 列车是 Initialize 内**解析式铺好**的（GenerateTrainTimetable），手工再铺一遍
//      会与内核的 TrainID / StopInfo / 站台股道 / 车底分配打架；
//    · 站台股道、折返线、车底（TrainSet）、停站事实（StopInfo）都由内核维护，
//      主机侧另建一套列车实体拿不到这些资源，推演会在第一个区间就卡死。
//  因此主机只做三件事：① 构造 cfg；② 调 Initialize；③ 运行后从 StopInfos 导出。
// ============================================================================

// 本次运行实际生效的基准发车间隔（供 timetable.serviceCount 等口径使用）
static int g_CfgPeakHeadway = TRAIN_SERVICE_INTERVAL;
// 本次运行实际的基准定员（前端口径 2000；yyf 内核默认 600，见 ApplyHostOverrides）
static int g_TrainCapacity = 2000;

// ============================================================================
//  --turnback-file：极简 key=value 覆盖（白名单 4 类键，绝不重建站表）
// ----------------------------------------------------------------------------
//  为什么不直接调后端的 LoadWuDRConfigFile：那个函数会按文件**重建** StationCount 与
//  全部站点模板（缺省 20 站），把本主机 --station-count / --turnback-* 算好的配置整盘
//  覆盖 —— 站数一变，站台、区间、已导入时刻表全部错位。所以这里只把与折返有关的键
//  写回**已经构建好的** cfg：
//      line.turnback.enabled=0|1
//      line.turnback.time=<秒>
//      station.<id>.turnback=0|1
//      station.<id>.stabling.tracks=<n>
//  白名单外的键**硬失败**（不静默忽略）：既然收了文件，就必须让用户知道哪一行没生效。
// ============================================================================
static bool ParseBoolStrict(const std::string& v, bool& out)
{
    if (v == "0") { out = false; return true; }
    if (v == "1") { out = true; return true; }
    return false;
}

static StationConfig* FindStationCfg(WuDRConfig& cfg, int stationID)
{
    for (size_t i = 0; i < cfg.Stations.size(); ++i)
        if (cfg.Stations[i].StationID == stationID) return &cfg.Stations[i];
    return nullptr;
}

static bool ApplyTurnbackFile(const std::string& path, WuDRConfig& cfg, std::string& err)
{
    std::ifstream in(path.c_str());
    if (!in.is_open()) { err = "无法打开折返配置文件：" + path; return false; }

    const std::string suffixTurnback = ".turnback";
    const std::string suffixTracks = ".stabling.tracks";
    std::string line;
    int lineNo = 0;
    while (std::getline(in, line))
    {
        ++lineNo;
        const std::string text = tf::trim(line);
        if (text.empty() || text[0] == '#') continue;   // 空行 / 注释

        const size_t eq = text.find('=');
        if (eq == std::string::npos)
        {
            err = "折返配置文件第" + tf::I(lineNo) + "行缺少 '='：" + text;
            return false;
        }
        const std::string key = tf::trim(text.substr(0, eq));
        const std::string val = tf::trim(text.substr(eq + 1));

        if (key == "line.turnback.enabled")
        {
            bool b = false;
            if (!ParseBoolStrict(val, b))
            {
                err = "折返配置文件第" + tf::I(lineNo)
                    + "行 line.turnback.enabled 必须为 0/1：" + val;
                return false;
            }
            cfg.TurnbackEnabled = b;
        }
        else if (key == "line.turnback.time")
        {
            const int v = tf::toIntOr(val, -1);
            if (v < 0)
            {
                err = "折返配置文件第" + tf::I(lineNo)
                    + "行 line.turnback.time 必须为非负整数（秒）：" + val;
                return false;
            }
            cfg.DefaultTurnbackTime = v;
        }
        else if (key.size() > 8 && key.compare(0, 8, "station.") == 0)
        {
            // station.<id>.turnback / station.<id>.stabling.tracks
            // 注意 "stabling.tracks" 自身带点，不能按"最后一个点"切字段，必须按后缀判定。
            bool isTurnback = false, isTracks = false;
            std::string idText;
            if (key.size() > suffixTracks.size()
                && key.compare(key.size() - suffixTracks.size(), suffixTracks.size(), suffixTracks) == 0)
            {
                isTracks = true;
                idText = key.substr(8, key.size() - 8 - suffixTracks.size());
            }
            else if (key.size() > suffixTurnback.size()
                     && key.compare(key.size() - suffixTurnback.size(), suffixTurnback.size(), suffixTurnback) == 0)
            {
                isTurnback = true;
                idText = key.substr(8, key.size() - 8 - suffixTurnback.size());
            }
            else
            {
                err = "折返配置文件第" + tf::I(lineNo) + "行站级键不受支持（只认 "
                      "station.<id>.turnback / station.<id>.stabling.tracks）：" + key;
                return false;
            }
            if (!idText.empty() && idText[idText.size() - 1] == '.')
                idText.erase(idText.size() - 1);
            const int sid = tf::toIntOr(idText, -1);
            if (sid <= 0)
            {
                err = "折返配置文件第" + tf::I(lineNo) + "行站号非法：" + key;
                return false;
            }
            StationConfig* sc = FindStationCfg(cfg, sid);
            if (sc == nullptr)
            {
                err = "折返配置文件第" + tf::I(lineNo) + "行引用了不存在的车站 " + tf::I(sid)
                    + "（本次站数=" + tf::I(cfg.StationCount) + "）";
                return false;
            }
            if (isTurnback)
            {
                bool b = false;
                if (!ParseBoolStrict(val, b))
                {
                    err = "折返配置文件第" + tf::I(lineNo) + "行 " + key + " 必须为 0/1：" + val;
                    return false;
                }
                sc->bHasTurnback = b;
            }
            else if (isTracks)
            {
                const int v = tf::toIntOr(val, -1);
                if (v < 0)
                {
                    err = "折返配置文件第" + tf::I(lineNo) + "行 " + key + " 必须为非负整数：" + val;
                    return false;
                }
                sc->StablingTracks = v;
            }
        }
        else
        {
            err = "折返配置文件第" + tf::I(lineNo) + "行键不受支持（只认 line.turnback.* / "
                  "station.<id>.turnback / station.<id>.stabling.tracks）：" + key;
            return false;
        }
    }
    return true;
}

static bool BuildConfigForRun(const Options& opt, WuDRConfig& cfg, std::string& err)
{
    // ---- 1) 站数：yyf 的 BuildDefaultWuDRConfig 会**把 StationCount 重置成 20**
    // （它自己写 cfg.StationCount = LINE_DEFAULT_STATION_COUNT），所以"先设站数再
    // BuildDefault"在 yyf 上不成立（那是 WuDR 的写法）。正确做法是：
    //   BuildDefault（拿 20 站模板）→ 再改 StationCount → 逐站补/裁 cfg.Stations。
    // 这就是"运行期站数"在本后端上的真实落点。
    int sc = (opt.stationCount > 0) ? opt.stationCount : LINE_DEFAULT_STATION_COUNT;
    if (sc < HOST_STATION_COUNT_MIN) sc = HOST_STATION_COUNT_MIN;
    if (sc > HOST_STATION_COUNT_MAX) sc = HOST_STATION_COUNT_MAX;
    if (opt.stationCount > 0 && sc != opt.stationCount)
        std::fprintf(stderr, "[warn] --station-count %d 超出 %d..%d，已夹取为 %d\n",
                     opt.stationCount, HOST_STATION_COUNT_MIN, HOST_STATION_COUNT_MAX, sc);
    BuildDefaultWuDRConfig(cfg);          // 20 站模板：首末站 TERMINAL、10 号站 HUB

    cfg.StationCount = sc;
    for (int id = 1; id <= sc; ++id)
        WuDREnsureStationConfig(cfg, id); // 站数 > 20 时按模板补站（含站台配置）
    if ((int)cfg.Stations.size() > sc)
        cfg.Stations.resize(sc);          // 站数 < 20 时裁掉多余站
    g_HostStationCount = sc;

    // ---- 2) 首末站显式钉成端站（不依赖 BuildDefault 的隐含规则）----
    // ValidateWuDRConfig 要求首末站 Level == STATION_TERMINAL，否则直接拒配置。
    // 显式设置一遍，保证"换任意站数"时都成立，而不是只在默认 20 站时成立。
    if ((int)cfg.Stations.size() >= 2)
    {
        StationConfig& first = cfg.Stations.front();
        StationConfig& last = cfg.Stations.back();
        first.Level = STATION_TERMINAL;
        first.bHasTurnback = true;
        first.bHasOvertaking = false;       // 端站不做出站越行（避免与折返线占用混淆）
        if (first.StablingTracks <= 0) first.StablingTracks = 2;
        last.Level = STATION_TERMINAL;
        last.bHasTurnback = true;
        last.bHasOvertaking = false;
        if (last.StablingTracks <= 0) last.StablingTracks = 2;
    }

    // ---- 3) 线路/列车口径 ----
    // 站间运行时分：yyf 的区间 FullRunTime = TRAIN_SECTION_TIME + 5，
    // GetRunTimeAt 再按 min(设计速度, 最高运营速度, 限速) 折算。把最高运营速度设成
    // 与设计速度相同（100），折算比 = 1，区间运行时分 = 105 s（旧主机口径 100 s；
    // 差 5 s 来自 FieldModel 的"满载 +5 s"约定，属如实记录的行为差异）。
    cfg.LineName = "单线1号示范线";
    cfg.DesignSpeed = 100;
    cfg.MaxOperatingSpeed = 100;
    cfg.DefaultStopTime = TRAIN_STOP_TIME;      // 30 s
    cfg.DefaultTurnbackTime = (opt.turnbackTime > 0) ? opt.turnbackTime : 180;

    // ---- 4) 发车间隔：默认恒定 200 s；--headway-plan 映射成峰/平两档 ----
    // 为什么只支持两档：yyf 的 Line 只有 PeakHeadway / OffPeakHeadway / OffPeakStartTime
    // 三个字段（GetHeadwayAt(time) 只有两级），多档需要改内核 —— 属未支持能力，
    // 主机会在 stderr 如实告知"只取前两档"，而不是静默丢掉后面的档位。
    cfg.PeakHeadway = TRAIN_SERVICE_INTERVAL;
    cfg.OffPeakHeadway = TRAIN_SERVICE_INTERVAL;   // 与旧主机一致：默认恒定 200 s
    cfg.OffPeakStartTime = 0;                      // 0 = 不切换
    if (!opt.headwayPlan.empty())
    {
        std::vector<std::pair<int, int> > plan = parseKV(opt.headwayPlan);
        for (size_t i = 0; i + 1 < plan.size(); ++i)
            for (size_t j = 0; j + 1 < plan.size() - i; ++j)
                if (plan[j].first > plan[j + 1].first)
                {
                    std::pair<int, int> tmp = plan[j]; plan[j] = plan[j + 1]; plan[j + 1] = tmp;
                }
        if (!plan.empty() && plan[0].second > 0)
        {
            cfg.PeakHeadway = plan[0].second;
            cfg.OffPeakHeadway = plan[0].second;
            cfg.OffPeakStartTime = 0;
            if (plan.size() >= 2 && plan[1].second > 0)
            {
                cfg.OffPeakStartTime = (plan[1].first > 0) ? plan[1].first : 0;
                cfg.OffPeakHeadway = plan[1].second;
            }
            if (plan.size() > 2)
                std::fprintf(stderr, "[warn] --headway-plan 有 %d 档，yyf 只支持峰/平两档，"
                                     "已取前两档（其余档位未生效）\n", (int)plan.size());
        }
    }
    g_CfgPeakHeadway = cfg.PeakHeadway;

    // ---- 5) 最小追踪间隔：映射成线路真约束（发车间隔下限 + 区间进入门控）----
    // yyf 的 MinTrackingHeadway 既参与"发车间隔不得小于它"的校验，也参与
    // FieldModel::CanEnterAt 的追踪间隔门控，是**真约束**而不是报表数字。
    cfg.MinTrackingHeadway = 120;
    if (opt.minHeadwaySec > 0)
    {
        const int cap = (cfg.PeakHeadway < cfg.OffPeakHeadway) ? cfg.PeakHeadway : cfg.OffPeakHeadway;
        if (opt.minHeadwaySec > cap)
        {
            err = "最小追踪间隔 " + tf::I(opt.minHeadwaySec) + " s 大于发车间隔 " + tf::I(cap)
                + " s；yyf 把它实现为发车间隔下限（真约束），因此要求 <= 发车间隔。"
                  "请调小该值或调大发车间隔。";
            return false;
        }
        cfg.MinTrackingHeadway = opt.minHeadwaySec;
    }

    // ---- 6) 折返：默认关闭（= 与既有基线一致的"终点站离站销毁"）----
    cfg.TurnbackEnabled = (opt.turnback != 0);
    // --turnback-file：在**已构好的** cfg 上做白名单 key=value 覆盖（见 ApplyTurnbackFile）。
    // 必须插在这里：文件可能改 enabled/time，而下面这段"按最终启用状态归一化站级折返
    // 参数"的循环必须看到覆盖后的值，否则会出现"开关已开、股道/耗时还是旧口径"的错位。
    if (!opt.turnbackFile.empty() && !ApplyTurnbackFile(opt.turnbackFile, cfg, err))
        return false;
    for (size_t i = 0; i < cfg.Stations.size(); ++i)
    {
        StationConfig& st = cfg.Stations[i];
        if (cfg.TurnbackEnabled && st.Level == STATION_TERMINAL && st.bHasTurnback)
        {
            st.StablingTracks = (opt.turnbackTracks > 0) ? opt.turnbackTracks : 2;
            st.BaseTurnbackTime = cfg.DefaultTurnbackTime;
            st.bTurnbackTimeDetail = false;      // 用基准耗时，不用分项
        }
        // 最小折返间隔：只在开启折返时有意义（关闭时清 0，避免校验误判）
        st.MinTurnbackHeadway = (cfg.TurnbackEnabled && opt.minTurnaroundSec > 0)
                              ? opt.minTurnaroundSec : 0;
    }

    // ---- 7) 站台容量：>0 时作为**全线唯一**的 COND_PLATFORM_CAPACITY 初值 ----
    // 如实说明：yyf 与旧内核一样，COND_PLATFORM_CAPACITY 是**全线一个**条件，
    // 不是按站独立；0 = 保持内核默认（不启用硬门控）。
    cfg.PlatformCapacityCondition = (opt.platformCapacity > 0) ? opt.platformCapacity : 0;

    // ---- 8) 排班模式：默认动态排班；给了 --timetable-file 就切到固定时刻表 ----
    // 表体不在 cfg 里传：main 用后端自带的 TrainTimetable::LoadFromFile 解析并校验，
    // 再经 Simulation::InitializeWithTimetable 传入（见 main 的"导入时刻表"段）。
    // 这里仍要写 ScheduleFilePath —— ValidateWuDRConfig 要求固定时刻表模式必须配置
    // line.schedule.file，它同时也是 dataset 的溯源字段。
    cfg.ScheduleMode = TRAIN_SCHEDULE_DYNAMIC;
    cfg.ScheduleFilePath = "";
    if (!opt.timetableFile.empty())
    {
        cfg.ScheduleMode = TRAIN_SCHEDULE_TIMETABLE;
        cfg.ScheduleFilePath = opt.timetableFile;
    }

    // ---- 9) 校验：失败必须硬退出（不静默回退到默认配置）----
    if (!ValidateWuDRConfig(cfg, err)) return false;
    return true;
}

// ============================================================================
//  宿主侧运行期覆盖：定员 / 多编组 / 快车跳站 / 停站时分
// ----------------------------------------------------------------------------
//  为什么放在 Initialize 之后：yyf 在 Initialize 内按"当前线路配置"建好全部列车与
//  车底（TrainSet），并给每列车写死条件值。要改定员/编组，只能在这之后**同步**改
//  车底与条件值 —— 早于 Initialize 会被 Initialize 内部重新覆盖。
// ============================================================================
// ============================================================================
//  [patch yyf_backend · P4] 走行/编组参数 → 内核运行期 setter
// ----------------------------------------------------------------------------
//  内核原本把这些量写成编译期常量（SF_V0_BASE/SF_V0_JITTER/COND_TRAIN_CAR_COUNT），
//  补丁集 _patches\yyf_backend\ 把它们改成"默认等于常量、可运行期覆盖"。
//  本函数是主机侧的**唯一接线点**：
//    · 参数未给（walkJitter<0、seed=0、ratio=0、entrance<=0、编组=默认 4）→ 一个 setter
//      都不调用，内核保持上游口径，默认跑批逐位不变；
//    · 必须在 Simulation::Initialize 之前调用 —— 编组车厢数是条件ID 的进位基数
//      （GetCarCapacityCond/GetDoorClearCond），Initialize 内就会按它铺逐车厢条件。
// ============================================================================
static void ApplyKernelTuning(const Options& opt)
{
    // ---- 走行速度异质性（G9）----
    if (opt.walkJitter >= 0.0) yyf_patch::SetWalkJitter((float)opt.walkJitter);
    if (opt.walkSeed != 0u)    yyf_patch::SetWalkSeed(opt.walkSeed);
    if (opt.walkTimeJitter > 0.0) yyf_patch::SetWalkTimeJitter((float)opt.walkTimeJitter);
    if (opt.walkSlowRatio > 0.0)
    {
        yyf_patch::SetWalkSlowRatio((float)opt.walkSlowRatio);
        yyf_patch::SetWalkSlowFactor((float)opt.walkSlowFactor);
    }
    // ---- 出入口走行（位置差异）----
    if (opt.entranceWalkSec > 0 || opt.entranceWalkSpreadSec > 0)
        yyf_patch::SetEntranceWalk(opt.entranceWalkSec, opt.entranceWalkSpreadSec);

    // ---- 编组车厢数（formation-physical-doors 的"已做通"那一半）----
    // 内核的车厢条件是"每列车 × 每车厢"的平铺 ID，进位基数必须全线一致，
    // 因此取本批编组里的**最大车厢数**作为内核口径；逐车定员仍由 ApplyHostOverrides 按各自编组给。
    const std::map<int, int> formation = ParseFormationPlan(opt.formationPlan);
    int cars = COND_TRAIN_CAR_COUNT;
    for (std::map<int, int>::const_iterator it = formation.begin(); it != formation.end(); ++it)
        if (it->second > cars) cars = it->second;
    if (cars != COND_TRAIN_CAR_COUNT) yyf_patch::SetTrainCarCount(cars);
}

static void ApplyHostOverrides(Simulation& sim, const Options& opt, TimetableResult& R)
{
    const int baseCap = (opt.trainCapacity > 0) ? opt.trainCapacity : 2000;
    g_TrainCapacity = baseCap;

    std::map<int, int> formation = ParseFormationPlan(opt.formationPlan);

    // ---- 1) 停站时分统一为 30 s（与 19 键契约的历史口径一致）----
    // yyf 的默认停站模板是 [15 s, 60 s]（标准值 37 s），与旧主机的 30 s 不同。
    // 这里显式把每站上下行的停站模板设为 [30, 30]，让停站时分恒为 30 s。
    for (int st = 1; st <= HostStationCount(); ++st)
    {
        Station* station = sim.GetStation(st);
        if (station == nullptr) continue;
        station->SetStopPlan(DIRECTION_UP,
            StopPlanTemplate(DIRECTION_UP, true, TRAIN_STOP_TIME, TRAIN_STOP_TIME));
        station->SetStopPlan(DIRECTION_DOWN,
            StopPlanTemplate(DIRECTION_DOWN, true, TRAIN_STOP_TIME, TRAIN_STOP_TIME));
    }

    // ---- 2) 定员 / 多编组 ----
    // 口径：--capacity 给整车定员；--formation-plan 给逐车车厢数（每节 CAPACITY_PER_CAR 人）。
    // 两者同时给时**以编组折算为准**（与旧主机一致：填了编组就按车厢数算整车定员）。
    // [patch yyf_backend · P4] 内核的逐车厢槽位数已改为运行期编组车厢数
    //   （yyf_patch::TrainCars()，默认 4 = 上游 COND_TRAIN_CAR_COUNT），因此这里按运行期车厢数
    //   均分整车定员、并铺同样多的门容量条件；默认编组下与改动前逐位一致。
    //   站台**物理门洞数**仍是 8（见 notApplied.formation-physical-doors）。
    const int kernelCars = yyf_patch::TrainCars();
    int formationTrains = 0;
    for (std::map<int, Train>::iterator it = sim.Trains.begin(); it != sim.Trains.end(); ++it)
    {
        const int trainID = it->first;
        int cars = COND_TRAIN_CAR_COUNT;
        std::map<int, int>::iterator fIt = formation.find(trainID);
        if (fIt != formation.end()) { cars = fIt->second; ++formationTrains; }
        const int cap = (fIt != formation.end()) ? (cars * CAPACITY_PER_CAR) : baseCap;

        TrainSet* set = sim.TrainSets.FindByTrain(trainID);
        if (set != nullptr)
        {
            set->CarCount = cars;
            set->Capacity = cap;
        }
        sim.ConditionValues[GetTrainCapacityCond(trainID)] = cap;
        for (int car = 0; car < kernelCars; ++car)
        {
            sim.ConditionValues[GetCarCapacityCond(trainID, car)] = cap / kernelCars;
            if (sim.ConditionValues.find(GetDoorClearCond(trainID, car)) == sim.ConditionValues.end())
                sim.ConditionValues[GetDoorClearCond(trainID, car)] = COND_DOOR_CLEAR_SUM;
        }
        R.trainCapacity[trainID] = cap;
        R.trainCars[trainID] = cars;
        R.trainDir[trainID] = it->second.Direction;
    }
    R.trainsMade = (int)sim.Trains.size();
    R.eventsMade = sim.EventQueue.GetEventCount();

    if (!opt.formationPlan.empty() && formationTrains == 0 && !opt.quiet)
        std::fprintf(stderr, "[warn] --formation-plan 没有匹配到任何列车号"
                             "（列车号从 1 起，按发车顺序分配）\n");

    // ---- 3) 快车 / 跳站：登记 SkippedTrainStops（yyf 的原生越站机制）----
    // 语义与旧主机一致：--express 列出快车**停靠**的站，其余站越站通过。
    // 首站与方向端站**必须停**：首站不停连车都发不出去；端站不停会让列车越过终点
    // 继续找下一站（nextStation < 0 时内核既不销毁列车也无处可去）。
    if (!opt.expressStations.empty())
    {
        std::vector<int> stops = parseInts(opt.expressStations);
        std::sort(stops.begin(), stops.end());
        std::set<int> stopSet(stops.begin(), stops.end());
        Rng rng(opt.seed ^ 0x5F3759DFu);
        int expressTrains = 0;
        for (std::map<int, Train>::iterator it = sim.Trains.begin(); it != sim.Trains.end(); ++it)
        {
            const int trainID = it->first;
            if (opt.expressRatio > 0.0 && rng.next01() >= opt.expressRatio) continue;
            const int dir = it->second.Direction;
            const int origin = sim.TheLine.GetFirstStationID(dir);
            const int terminal = sim.TheLine.GetLastStationID(dir);
            std::vector<int> skips;
            for (int st = 1; st <= HostStationCount(); ++st)
            {
                if (stopSet.count(st) != 0) continue;
                if (st == origin || st == terminal) continue;
                skips.push_back(st);
            }
            if (!skips.empty()) TriggerSkipStation(sim, trainID, skips);
            ++expressTrains;
        }
        R.expressTrains = expressTrains;
        if (!opt.quiet)
            std::printf("[快车] %d 列按停站方案越站（停 %d 站，跳 %d 站）\n",
                        expressTrains, (int)stopSet.size(),
                        (int)(HostStationCount() - stopSet.size()));
    }
}

// ============================================================================
//  运行后汇总：从 StopInfos（列车-站次事实）还原时刻表 / 服务概要 / 约束结论
// ----------------------------------------------------------------------------
//  为什么不用调试日志解析：旧 test01 主机靠正则扫"列车运行/上车处理/下车处理"日志，
//  但 yyf 只有在显式开启日志类别时才写，且 4 万人规模下日志本身就是主要开销。
//  StopInfos 是内核**为每一站次维护的事实表**（计划/实际到发、上下车人数、状态），
//  正是 trainRecords / timetable 需要的口径，且与推演同源、不会漂移。
// ============================================================================
static void CollectRunSummary(const Simulation& sim, const Options& opt, TimetableResult& R)
{
    R.trainServices.clear();
    R.plan.clear();
    std::map<int, std::map<int, int> > plannedArrive;

    for (std::map<int, std::vector<StopInfo> >::const_iterator it =
             sim.StopInfos.StopsByTrain.begin(); it != sim.StopInfos.StopsByTrain.end(); ++it)
    {
        const int trainID = it->first;
        const std::vector<StopInfo>& stops = it->second;
        if (stops.empty()) continue;

        // 方向：取该车任一有效站次的记录
        R.trainDir[trainID] = stops.front().Direction;

        // 计划时刻（只记仿真窗口内会执行的停站，与旧主机口径一致：
        // 时间戳 > 仿真时长的停站永远不会被执行，照记会被误算成巨大偏差）
        for (size_t i = 0; i < stops.size(); ++i)
        {
            const StopInfo& s = stops[i];
            if (s.PlannedArrivalTime < 0) continue;
            if (s.PlannedArrivalTime >= sim.SimulationTime) continue;
            R.plan[trainID][s.StationID] =
                std::make_pair(s.PlannedArrivalTime, s.PlannedDepartureTime);
            plannedArrive[trainID][s.StationID] = s.PlannedArrivalTime;
        }

        // 服务概要：首站发车 → 末站到达（供车底周转 / 安全间隔约束求解）
        ServiceSpec ss;
        ss.trainID = trainID;
        ss.dir = stops.front().Direction;
        ss.origin = stops.front().StationID;
        ss.depart = stops.front().PlannedDepartureTime;
        ss.terminal = stops.back().StationID;
        ss.arriveTerminal = stops.back().PlannedArrivalTime;
        if (ss.depart < 0 || ss.arriveTerminal < 0) continue;
        R.trainServices.push_back(ss);
    }

    // 注意：不要在运行结束后用 sim.Trains.size() 覆盖 trainsMade —— 到端站的列车
    // 在离站时会被内核销毁（默认折返关闭），末刻存活列车数远小于实际开行的班次数。
    ComputeConstraints(R.trainServices, plannedArrive,
                       opt.minTurnaroundSec, opt.minHeadwaySec,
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
        "yyf_export —— yyf 后端引擎主机/导出器（新前端唯一引擎适配层）\n"
        "用法: yyf_export [选项]\n"
        "  --schedule <csv>        乘客出行计划表（默认自动向上查找 data/schedules/default.csv）\n"
        "  --out <dir>             JSON 输出目录（默认当前目录）\n"
        "  --sim-seconds <n>       仿真总时长（秒，默认 11000）\n"
        "  --steps <n>             最大步数（默认 1000000）\n"
        "  --group-mode <0|1>      **未支持**（yyf 无运行期分组实体；见 scenario.notApplied）\n"
        "  --trace-stations <a,b>  导出平台轨迹的站台（默认 5,12,17）\n"
        "  --trace-from <t>        轨迹窗口起点（默认 0）\n"
        "  --trace-to <t>          轨迹窗口终点（默认仿真结束）\n"
        "  --trace-step <n>        轨迹位置采样间隔（刻，默认 1）\n"
        "  --series-step <n>       时间序列采样间隔（刻，默认 10）\n"
        "  --stage-seconds <n>     阶段时长（秒，默认 900；0=不分阶段）\n"
        "  ---- 线路拓扑（运行期改站数；映射到 WuDRConfig.StationCount）----\n"
        "  --station-count <n>     线路车站数（2..64，默认 20）：站在 Initialize 时一次建好，\n"
        "                          首末站自动为端站并具备折返条件；需求表里出现 > n 的站号\n"
        "                          会**硬失败**（避免乘客被静默丢弃）\n"
        "  ---- 运营场景（映射到 yyf 的线路配置；不支持的项见 stderr / scenario.notApplied）----\n"
        "  --headway-plan <p>      发车间隔计划 \"0:200,3600:150\"（秒:间隔）；yyf 只有峰/平两档，\n"
        "                          多档会被告知只取前两档\n"
        "  --jitter <s>            **未支持**（铺表后无逐事件到发扰动入口）\n"
        "  --seed <n>              快车抽样种子（默认 20261006）\n"
        "  --short-turn <a,b>      **未支持**（yyf 的 Train 无终到站字段）\n"
        "  --express <1,5,9,...>   快车停站方案（站号列表）：其余站登记为越站（SkippedTrainStops）\n"
        "  --express-ratio <r>     快车比例 0~1（默认 0）\n"
        "  --skip-services <i,j>   **未支持**（无停运班次接口）\n"
        "  --train-offset <id:±s>  **未支持**（无逐车时刻改写入口）\n"
        "  --capacity <n>          列车定员（默认 2000；改车底 Capacity 与逐车条件值）\n"
        "  --platform-capacity <n> 站台安全容量（人；0=不启用；注意 yyf 与旧内核一样是**全线一个**条件）\n"
        "  --formation-plan <p>    多编组 \"列车ID:车厢数\"，如 \"1:8,3:2\"：改车底 CarCount/定员并导出；\n"
        "                          **不改变站台物理车门数**（固定 8，见 notApplied）\n"
        "  --min-turnaround <s>    折返作业时间下限（秒；开启折返时映射为车站 MinTurnbackHeadway）\n"
        "  --min-headway <s>       最小追踪间隔（秒）：映射为线路 MinTrackingHeadway（**真约束**）\n"
        "  --max-fleet <n>         可用车底数上限（0=不限）—— 仅事后校核并导出结论\n"
        "  ---- 折返作业（真正进入事件调度；默认关闭）----\n"
        "  --turnback <0|1>        1=开启折返；0=终点站离站销毁（默认）\n"
        "  --turnback-time <s>     折返作业耗时（秒，默认 180）\n"
        "  --turnback-tracks <n>   每端折返线/存车线条数（默认 2）\n"
        "  --turnback-file <conf>  key=value 覆盖（只认 line.turnback.enabled / line.turnback.time /\n"
        "                          station.<id>.turnback / station.<id>.stabling.tracks；\n"
        "                          在白名单内改**已构好的** cfg，不重建站数/站表）\n"
        "  ---- 走行分布（G9；yyf 全部**未支持**，见 scenario.notApplied）----\n"
        "  --walk-jitter / --walk-seed / --walk-time-jitter / --walk-slow-ratio /\n"
        "  --walk-slow-factor / --entrance-walk / --entrance-walk-spread   请求会被记录但不生效\n"
        "  ---- 导入时刻表 ----\n"
        "  --timetable-file <csv>  固定时刻表（service_id,train_no,direction,stop_index,station_id,\n"
        "                          arrival_time,departure_time,min_dwell,stop_flag；时间支持 s / MM:SS /\n"
        "                          HH:MM:SS）：后端 TrainTimetable::LoadFromFile 解析校验，\n"
        "                          InitializeWithTimetable 驱动发车；非法表**硬失败 rc=2**\n"
        "  --imported-trains <n>   导入班次数（未给 --timetable-file 时仅回显；给了则由表体覆盖）\n"
        "  --imported-stops <n>    导入停站记录数（同上）\n"
        "  --perturb <spec>        扰动/异常场景（可重复），spec = kind:at:a:b\n"
        "                            offline:at:trainID          列车掉线清退（事件43）\n"
        "                            skip:at:trainID:stationID   列车跳站（事件41）\n"
        "                            evacuate:at:locID:locType   紧急疏散（事件40；locType 0=车站 1=列车 2=区间）\n"
        "  --quiet                 只输出一行结果\n"
        "  说明：凡标注**未支持**的参数，本主机都会在 stderr 打一行并在 dataset 的\n"
        "        scenario.notApplied 里如实列出原因，绝不会静默当成已生效。\n");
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

    // ---- 能力边界：无条件登记 yyf 不支持的能力（scenario.notApplied + stderr 各一行）----
    DeclareKnownCapabilityGaps();

    // ---- 默认需求表路径：从 exe 所在目录向上找仓库根（不依赖当前工作目录）----
    if (opt.schedule.empty())
    {
        std::string exeDir = ".";
        if (argc > 0 && argv[0] != nullptr)
        {
            const std::string p = argv[0];
            const size_t s = p.find_last_of("\\/");
            if (s != std::string::npos) exeDir = p.substr(0, s);
        }
        std::string anc = exeDir;
        for (int up = 0; up < 5 && opt.schedule.empty(); ++up)
        {
            const std::string c1 = anc + "\\03_frontend\\data\\schedules\\default.csv";
            const std::string c2 = anc + "\\data\\schedules\\default.csv";
            if (std::ifstream(c1.c_str()).good()) { opt.schedule = c1; break; }
            if (std::ifstream(c2.c_str()).good()) { opt.schedule = c2; break; }
            anc += "\\..";
        }
        if (opt.schedule.empty()) opt.schedule = "../../01_backend_test01/passenger_schedule.csv";
    }

    // ---- 配置（yyf 的唯一真源）：站数/间隔/折返/容量全部进 WuDRConfig ----
    // 注意顺序：BuildConfigForRun 内部先设 cfg.StationCount 再 BuildDefaultWuDRConfig，
    // 这是"换站数"能成立的前提（见 BuildConfigForRun 头注释）。
    WuDRConfig cfg;
    std::string cfgErr;
    if (!BuildConfigForRun(opt, cfg, cfgErr))
    {
        std::fprintf(stderr, "[err] 配置校验失败：%s\n", cfgErr.c_str());
        return 2;
    }
    // 只给 --short-turn 起点时补终点（该能力本身不支持，仅让 scenario 回显完整；
    // 真正的"不支持"由 notApplied + stderr 明示，绝不假装生效）
    if (opt.shortTurnFrom > 0 && opt.shortTurnTo <= 0) opt.shortTurnTo = HostStationCount();

    // ---- 需求表站号越界校验（改拓扑后最容易踩的静默失败）----
    {
        std::string schedErr;
        if (!ValidateScheduleStations(opt.schedule, HostStationCount(), schedErr))
        {
            std::fprintf(stderr, "[err] %s\n", schedErr.c_str());
            return 2;
        }
    }

    // ---- 轨迹站号校验 + 越界站裁剪 ----
    // 站数变小（如 --station-count 6）时，默认的 12/17 会越界。旧主机对越界站是**硬失败**，
    // 但那条规则适用于"用户显式点名要某个站"；默认站是主机自己给的，越界时应当裁剪
    // （engine_host._default_trace_stations 也是同样口径）。用户显式给的越界站仍然报错。
    {
        std::vector<int> traced;
        for (size_t i = 0; i < opt.traceStations.size(); ++i)
        {
            const int st = opt.traceStations[i];
            if (st < 1 || st > HostStationCount()) continue;
            if (std::find(traced.begin(), traced.end(), st) == traced.end()) traced.push_back(st);
        }
        if (traced.empty() && HostStationCount() >= 1) traced.push_back(HostStationCount());
        opt.traceStations = traced;
    }

    // ---- 引擎静默 ----
    // yyf 的 DebugLog 是"类别白名单 + 默认静默"，但总开关默认 true；这里显式关掉，
    // 并把类别集合留空 —— 4 万人 × 11000 刻下日志本身就是主要开销。
    SetDebugLogEnabled(false);
    SetPassengerLogEnabled(false);
    ClearDebugLog();

    Simulation sim(opt.simSeconds, opt.maxSteps);
    g_Simulation = &sim;

    // [patch yyf_backend · P4] 走行/编组参数接到内核运行期 setter（默认路径不调用任何 setter）
    ApplyKernelTuning(opt);

    // ==================== 导入时刻表：后端加载器解析 + 校验 ====================
    // 三条硬规则：
    //  ① 解析/校验一律走后端自己的 TrainTimetable::LoadFromFile（含表头、站序、时序、
    //     停站可行性校验），主机**不重复实现**一套 CSV 解析，避免两边口径漂移；
    //  ② 校验用的 Line 由**同一份 cfg** 经 ApplyWuDRConfig 构建 —— 保证"校验的线路就是
    //     真正要跑的线路"（站数/停站模板/运行时分完全一致）；
    //  ③ 任何一步失败都 rc=2 硬退并给出中文原因，**绝不回退成动态排班**（静默回退会让
    //     前端把"导入失败"显示成"已应用"，正是本轮要修的病）。
    TrainTimetable importedTimetable;
    if (!opt.timetableFile.empty())
    {
        Line probeLine;
        std::map<int, Station> probeStations;
        std::map<int, int> probeConditions;
        std::string ttErr;
        if (!ApplyWuDRConfig(cfg, probeLine, probeStations, probeConditions, ttErr))
        {
            std::fprintf(stderr, "[err] 时刻表校验用线路构建失败：%s\n", ttErr.c_str());
            return 2;
        }
        if (!importedTimetable.LoadFromFile(opt.timetableFile, probeLine, ttErr))
        {
            std::fprintf(stderr, "[err] 时刻表导入失败（%s）：%s\n",
                         opt.timetableFile.c_str(), ttErr.c_str());
            return 2;
        }
        const std::vector<TimetableService>& importedServices = importedTimetable.GetServices();
        int importedStops = 0;
        for (size_t i = 0; i < importedServices.size(); ++i)
            importedStops += (int)importedServices[i].Stops.size();
        opt.importedTrainCount = (int)importedServices.size();
        opt.importedStopCount = importedStops;
        if (!opt.quiet)
            std::fprintf(stderr, "[timetable] 已导入固定时刻表：%d 个乘务 / %d 条站次（%s）\n",
                         opt.importedTrainCount, opt.importedStopCount, opt.timetableFile.c_str());
    }

    // ==================== 初始化：交给 Simulation::Initialize() ====================
    // 动态排班：Reset → ApplyWuDRConfig（按 cfg 建站/建区间/条件初值）→
    //           GenerateTrainTimetable（按线路间隔/运行时分一次性铺好首站事件）。
    // 固定时刻表：同一套建线建站流程，但铺表改由导入的 TrainTimetable 驱动
    //           （列车在 Tick 中按计划时刻由 TrainGeneration 逐个启动）。
    // 主机**不再**手工铺 50/51 事件：那会绕过内核的股道/车底/StopInfo 记账。
    const bool importedMode = !opt.timetableFile.empty();
    const bool initOk = importedMode
        ? sim.InitializeWithTimetable(cfg, importedTimetable, cfgErr)
        : sim.Initialize(cfg, cfgErr);
    if (!initOk)
    {
        std::fprintf(stderr, "[err] 仿真初始化失败：%s\n", cfgErr.c_str());
        // 固定时刻表模式下"初始化失败"通常就是时刻表不可行（站序/停站/区间运行时分），
        // 与"CSV 非法"同属导入侧问题，统一按 rc=2 报给调用方。
        return importedMode ? 2 : 1;
    }
    if (sim.TheLine.GetStationCount() != HostStationCount())
    {
        std::fprintf(stderr, "[err] 拓扑不一致：cfg=%d 站，TheLine=%d 站\n",
                     HostStationCount(), sim.TheLine.GetStationCount());
        return 1;
    }

    // ---- 需求表：yyf 在读表时按内核口径过滤（负值 / OD 全 0 跳过），必须先加载成功 ----
    SetPassengerSchedulePath(opt.schedule.c_str());
    if (!LoadPassengerSchedule(opt.schedule))
    {
        std::fprintf(stderr, "[err] 需求计划表加载失败（0 条有效记录）：%s\n", opt.schedule.c_str());
        return 2;
    }

    // ---- 宿主侧覆盖：定员 / 多编组 / 快车跳站 / 停站时分（必须在 Initialize 之后）----
    TimetableResult TT;
    ApplyHostOverrides(sim, opt, TT);
    const std::map<int, int>& trainDirMap = TT.trainDir;

    // ---- 扰动注入计划：按时刻排序，主循环里到点调用引擎的异常事件触发函数 ----
    std::vector<Options::Perturb> pending = opt.perturbs;
    for (size_t i = 0; i + 1 < pending.size(); ++i)
        for (size_t j = 0; j + 1 < pending.size() - i; ++j)
            if (pending[j].at > pending[j + 1].at) {
                Options::Perturb tmp = pending[j]; pending[j] = pending[j + 1]; pending[j + 1] = tmp;
            }
    int perturbFired = 0;
    // 本次**真正注入**的扰动轨迹（供 dataset.perturbLog 展示；yyf 的异常事件本身
    // 不落日志，主机侧如实记录"我注入了什么、在什么时刻"）
    std::vector<std::pair<int, std::string> > perturbLog;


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
    // 循环条件与 Simulation::Run() 一致：时间到 **或** 步数到上限都停（--steps 不是纯装饰）。
    for (int t = 0; t < sim.SimulationTime && sim.CurrentStep < sim.MaxSteps; ++t) {
        if (!opt.quiet) {
            int pct = (int)((long long)t * 100 / (sim.SimulationTime > 0 ? sim.SimulationTime : 1));
            if (pct / 5 != lastPct / 5) {
                lastPct = pct;
                std::printf("PROGRESS=%d\n", pct);
                std::fflush(stdout);
            }
        }
        // ---- 扰动注入：到点触发引擎的异常事件（事件 40/41/43）----
        //      yyf 的 AbnormalEvents 也**没有内部触发源**，必须由外部系统按时刻调用；
        //      本导出器即充当该"外部调度系统"。同时把"我注入了什么"记入 perturbLog，
        //      因为 yyf 的异常事件默认不落日志（日志关闭时不能靠日志还原扰动轨迹）。
        for (size_t pi = 0; pi < pending.size(); ++pi) {
            if (pending[pi].at < 0 || pending[pi].at != sim.CurrentTime) continue;
            std::string desc;
            if (pending[pi].kind == "offline") {
                TriggerTrainOfflineClear(sim, pending[pi].a,
                    pending[pi].note.empty() ? std::string("外部扰动注入：行车中断/列车掉线") : pending[pi].note);
                desc = "offline 列车=" + tf::I(pending[pi].a) + "（掉线清退）";
            } else if (pending[pi].kind == "skip") {
                TriggerSkipStation(sim, pending[pi].a, pending[pi].b);
                desc = "skip 列车=" + tf::I(pending[pi].a) + " 跳站=" + tf::I(pending[pi].b);
            } else if (pending[pi].kind == "evacuate") {
                TriggerEmergencyEvacuation(sim, pending[pi].a, pending[pi].b,
                    pending[pi].note.empty() ? std::string("外部扰动注入：紧急疏散") : pending[pi].note);
                desc = "evacuate 位置=" + tf::I(pending[pi].a) + " 类型=" + tf::I(pending[pi].b);
            }
            perturbLog.push_back(std::make_pair(sim.CurrentTime, desc));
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
                // yyf 的行人池用 Queued（候车/排队）标记 + 乘客状态，没有 Arrived 数组
                if (pool.Queued[i] != 0 || (pool.P[i] && pool.P[i]->Status == PS_WAITING_BOARDING)) ++nQueued;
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
            for (int s = 1; s <= HostStationCount(); ++s) {
                std::map<int, PedestrianPool>::iterator pi = sim.StationPedestrianPools.find(s);
                vPool.push_back(pi == sim.StationPedestrianPools.end() ? 0 : pi->second.Count);
                vWait.push_back(HostWaitingTotal(sim, s));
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
    // ---- 运行后汇总：从 StopInfos 还原计划/实际时刻表、服务概要，并求解约束结论 ----
    // 必须在 CalculateStats 之后、导出之前做：此时的 StopInfos 才是**最终**事实表。
    CollectRunSummary(sim, opt, TT);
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
       << "\"engine\":" << tf::J("yyf") << ","
       << "\"engineVersion\":" << tf::J("yyf/2026-10-28") << ","
       << "\"harness\":" << tf::J("03_frontend/engine/yyf_export.cpp") << ","
       << "\"simSeconds\":" << opt.simSeconds << ","
       << "\"maxSteps\":" << opt.maxSteps << ","
       << "\"executedSteps\":" << sim.CurrentStep << ","
       << "\"endTime\":" << sim.CurrentTime << ","
       << "\"tickSeconds\":" << TIME_STEP << ","
       << "\"schedule\":" << tf::J(opt.schedule) << ","
       << "\"groupMode\":" << opt.groupMode << ","
       << "\"stationCount\":" << HostStationCount() << ","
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
       // 时刻表来源：yyf 只有"内核动态排班"这一条路（--timetable-file 未接，见 notApplied）
       << ",\"timetableSource\":" << tf::J(opt.timetableFile.empty() ? std::string("kernel-dynamic") : std::string("imported")) << "},\n";

    // ---- scenario：本次运行的运营场景 ----
    // 注意：这里回显的是**请求值**（用户想做什么），是否真正生效看 notApplied。
    // 走行分布的 4 个字段回显的是**引擎实际口径**（yyf 没有这些开关，恒为编译期值），
    // 而不是请求值 —— 否则前端会把它当成"已按我的参数跑了"。
    ds << "\"scenario\":{"
       << "\"headwayPlan\":" << tf::J(opt.headwayPlan.empty() ? std::string("(默认 200 s 恒定)") : opt.headwayPlan)
       << ",\"peakHeadway\":" << g_CfgPeakHeadway
       << ",\"jitterSec\":" << opt.jitterSec
       << ",\"seed\":" << opt.seed
       << ",\"shortTurnFrom\":" << opt.shortTurnFrom
       << ",\"shortTurnTo\":" << opt.shortTurnTo
       << ",\"shortTurnRatio\":" << tf::F(opt.shortTurnRatio, 3)
       << ",\"expressStations\":" << tf::J(opt.expressStations)
       << ",\"expressRatio\":" << tf::F(opt.expressRatio, 3)
       << ",\"skipServices\":" << tf::J(opt.skipServices)
       << ",\"trainOffsets\":" << tf::J(opt.trainOffsets)
       << ",\"trainCapacity\":" << g_TrainCapacity
       << ",\"capacityOverridden\":" << (opt.trainCapacity > 0 ? "true" : "false")
       // 候车区安全容量：本次真正生效的值 + 是否显式覆盖（0 = 内核未设硬门控）
       << ",\"platformCapacity\":" << (opt.platformCapacity > 0 ? opt.platformCapacity : 0)
       << ",\"platformCapacityOverridden\":" << (opt.platformCapacity > 0 ? "true" : "false")
       // 多编组计划原文 + 逐车实际定员（trainID:capacity 对）
       << ",\"formationPlan\":" << tf::J(opt.formationPlan)
       << ",\"formationTrainCount\":" << (int)TT.trainCapacity.size()
       // ---- 约束模型参数与求解结论（课题：折返约束/车底周转约束/安全行车约束）----
       << ",\"minTurnaroundSec\":" << opt.minTurnaroundSec
       << ",\"minHeadwaySec\":" << opt.minHeadwaySec
       << ",\"maxFleetSize\":" << tf::F(opt.maxFleetSize, 1)
       // ---- 折返作业（真正进事件调度；与上面三项"仅事后校核"的参数分开标注）----
       << ",\"turnbackEnabled\":" << (cfg.TurnbackEnabled ? "true" : "false")
       << ",\"turnbackTime\":" << cfg.DefaultTurnbackTime
       << ",\"turnbackTracks\":" << opt.turnbackTracks
       << ",\"turnbackFile\":" << tf::J(opt.turnbackFile)
       // ---- 走行速度分布（G9）：回显**引擎实际生效**的口径 ----
       // [patch yyf_backend · P4] 这些量已由内核运行期 setter 真正生效（默认 = 上游口径），
       // 因此按内核当前值回显，而不是写死常量。
       << ",\"walkJitter\":" << tf::F((double)yyf_patch::T().V0Jitter, 4)
       << ",\"walkSeed\":" << (unsigned int)yyf_patch::T().Seed
       << ",\"walkTimeJitter\":" << tf::F((double)yyf_patch::T().TimeJitter, 4)
       << ",\"walkSlowRatio\":" << tf::F((double)yyf_patch::T().SlowRatio, 4)
       << ",\"walkSlowFactor\":" << tf::F((double)yyf_patch::T().SlowFactor, 4)
       << ",\"entranceWalkSec\":" << yyf_patch::T().EntranceSec
       << ",\"entranceWalkSpreadSec\":" << yyf_patch::T().EntranceSpreadSec
       // ---- 结论：所需最少车底数 / 实际最小折返时间 / 折返违例数 / 间隔违例数与最小间隔 ----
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
       // ---- 导入时刻表溯源（未接，见 notApplied.timetable-file）----
       << ",\"timetableFile\":" << tf::J(opt.timetableFile)
       << ",\"timetableMode\":" << tf::J(opt.timetableFile.empty() ? std::string("generated") : std::string("imported"))
       << ",\"importedTrainCount\":" << opt.importedTrainCount
       << ",\"importedStopCount\":" << opt.importedStopCount;
    // ---- notApplied：yyf 后端不存在 / 本主机未接的能力（键=参数名，值=中文原因）----
    // 这是**契约的一部分**：前端 health() 会把它列出来，绝不允许当作"支持但没启用"。
    ds << ",\"notApplied\":{";
    {
        bool firstNA = true;
        for (std::map<std::string, std::string>::iterator it = g_NotApplied.begin();
             it != g_NotApplied.end(); ++it) {
            if (!firstNA) ds << ",";
            firstNA = false;
            ds << tf::J(it->first) << ":" << tf::J(it->second);
        }
    }
    ds << "}},\n";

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
    // 区间运行时分与单程时间都按**本次真实生效的线路参数**算（不是常量）：
    // yyf 的 GetRunTimeAt 会受设计速度/最高运营速度/限速影响。
    int cfgSectionRun = TRAIN_SECTION_TIME;
    {
        const int fid = sim.TheLine.GetFieldBetweenStations(1, 2);
        if (fid >= 0) cfgSectionRun = sim.TheLine.GetRunTimeAt(fid, 0);
    }
    const int cfgOneWay = cfgSectionRun * (HostStationCount() - 1) + TRAIN_STOP_TIME * HostStationCount();
    ds << "\"config\":{\n";
    ds << "  \"line\":{\"stationCount\":" << HostStationCount()
       << ",\"firstUp\":1,\"lastUp\":" << HostStationCount()
       << ",\"directionNames\":{\"1\":" << tf::J("上行") << ",\"-1\":" << tf::J("下行") << "}},\n";
    ds << "  \"train\":{\"serviceInterval\":" << g_CfgPeakHeadway
       << ",\"stopTime\":" << TRAIN_STOP_TIME
       << ",\"sectionTime\":" << cfgSectionRun
       << ",\"capacity\":" << g_TrainCapacity
       << ",\"carCount\":" << yyf_patch::TrainCars()
       << ",\"doorsPerCar\":" << yyf_patch::DoorsPerCar(PLATFORM_DOOR_COUNT)
       // 动态排班的解析式：首站发车 = 高峰间隔 × i；沿方向第 k 站到站 = 发车 + k×(区间 + 停站)。
       // yyf 实际按 TheLine.GetRunTimeAt 与车站停站模板铺时刻表，二者口径一致（已对齐）。
       << ",\"arrivalFormula\":" << tf::J(tf::I(g_CfgPeakHeadway) + "*i + " + tf::I(cfgSectionRun + TRAIN_STOP_TIME) + "*k")
       << ",\"oneWayTime\":" << cfgOneWay
       << "},\n";
    ds << "  \"platform\":{\"width\":" << tf::F(PLATFORM_WIDTH) << ",\"length\":" << tf::F(PLATFORM_LENGTH)
       << ",\"coreX0\":" << tf::F(PLATFORM_CORE_X0) << ",\"coreX1\":" << tf::F(PLATFORM_CORE_X1)
       << ",\"doorCount\":" << PLATFORM_DOOR_COUNT << ",\"doorsPerCar\":" << yyf_patch::DoorsPerCar(PLATFORM_DOOR_COUNT)
       << ",\"doorWidth\":" << tf::F(PLATFORM_DOOR_WIDTH) << ",\"doorSpacing\":" << tf::F(PLATFORM_DOOR_SPACING)
       << ",\"doorFirstCenter\":" << tf::F(PLATFORM_DOOR_FIRST_CENTER)
       << ",\"concourseDepth\":" << tf::F(PLATFORM_CONCOURSE_DEPTH)
       << ",\"doorEndGap\":" << tf::F(PLATFORM_DOOR_END_GAP)
       << ",\"upDoorTrainX\":" << tf::F(PLATFORM_UP_DOOR_TRAIN_X)
       << ",\"downDoorTrainX\":" << tf::F(PLATFORM_DOWN_DOOR_TRAIN_X)
       // yyf 没有"车体边距/到站停靠位"这两个常量（地图用 BoardTarget* 表达），
       // 这两个键是**19 键契约的冻结字段**，值取旧基线的 0.25/0.55，仅供前端动画参考。
       << ",\"doorTrainMargin\":0.25"
       << ",\"doorTrainArriveX\":0.55"
       << ",\"waypointOut\":" << tf::F(PLATFORM_DOOR_WAYPOINT_OUT)
       << ",\"waypointIn\":" << tf::F(PLATFORM_DOOR_WAYPOINT_IN)
       << ",\"coreBandCount\":" << PLATFORM_CORE_BAND_COUNT
       << ",\"zoneCount\":22"
       << ",\"cell\":" << tf::F(PLATFORM_CELL) << ",\"cellCols\":" << PLATFORM_CELL_COLS
       << ",\"cellRows\":" << PLATFORM_CELL_ROWS << "},\n";
    ds << "  \"group\":{\"modes\":{\"0\":" << tf::J("关闭分组") << ",\"1\":" << tf::J("按段分组") << "}"
       // yyf 没有分组实体（见 notApplied.group-mode）；这两个值是 PassengerGroup.h 的
       // 历史口径（时间窗 10 s / 组上限 50 人），仅作契约字段回显。
       << ",\"timeWindow\":10"
       << ",\"maxSize\":50},\n";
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

    // ---- events / perturbLog / trainRecords / stationFlow / timetable ----
    // 全部改由**引擎事实**还原，不再解析调试日志：
    //   ① sim.StopInfos —— 列车-站次事实（计划/实际到发、上下车人数、越站状态）
    //   ② sim.Passengers —— 乘客时间戳（到达/上车/下车/离站）
    // 这样日志开关不影响数据集内容，也不会因为"4 万人规模下必须关日志"而丢失列车记录。
    {
        // 固定时刻表模式：服务数 = 导入文件里的乘务数（计划口径）；
        // 动态排班：服务数 = 仿真时长 / 基准发车间隔（解析式铺表口径）
        const int serviceCount = (opt.importedTrainCount > 0)
            ? opt.importedTrainCount
            : ((g_CfgPeakHeadway > 0) ? (opt.simSeconds / g_CfgPeakHeadway) : 0);

        struct TrainAgg {
            int dir;
            std::map<int, std::pair<int, int> > actual;   // station -> {actual arrive, actual depart}
            std::map<int, int> boarded, alighted;
            int cap, cars;
            bool finished;
            TrainAgg() : dir(0), cap(0), cars(0), finished(false) {}
        };
        std::map<int, TrainAgg> aggs;
        int nArrive = 0, nDepart = 0, nDestroy = 0, nSkipStop = 0, nBoard = 0, nAlight = 0;

        const std::map<int, std::vector<StopInfo> >& byTrain = sim.StopInfos.StopsByTrain;
        for (std::map<int, std::vector<StopInfo> >::const_iterator it = byTrain.begin();
             it != byTrain.end(); ++it)
        {
            const int tid = it->first;
            const std::vector<StopInfo>& stops = it->second;
            TrainAgg& a = aggs[tid];
            a.dir = stops.empty() ? 0 : stops.front().Direction;
            a.cap = TT.trainCapacity.count(tid) ? TT.trainCapacity[tid] : g_TrainCapacity;
            if (a.cap <= 0) a.cap = g_TrainCapacity;
            a.cars = TT.trainCars.count(tid) ? TT.trainCars[tid] : COND_TRAIN_CAR_COUNT;

            for (size_t i = 0; i < stops.size(); ++i)
            {
                const StopInfo& s = stops[i];
                if (!s.bStop)
                {
                    ++nSkipStop;
                    continue;
                }
                if (s.ActualArrivalTime >= 0)
                {
                    a.actual[s.StationID].first = s.ActualArrivalTime;
                    ++nArrive;
                }
                if (s.Status == STOP_DEPARTED)
                {
                    a.actual[s.StationID].second = s.ActualDepartureTime;
                    ++nDepart;
                }
                a.boarded[s.StationID] += s.BoardCount;
                a.alighted[s.StationID] += s.AlightCount;
                nBoard += s.BoardCount;
                nAlight += s.AlightCount;
            }
            // 跑完全程（最后一个站次已离站）视作"本班次完成/列车在终点站销毁"
            if (!stops.empty() && stops.back().Status == STOP_DEPARTED)
                a.finished = true;
            if (a.finished) ++nDestroy;
        }

        ds << "\"events\":{\"byEventID\":{"
           << "\"50\":" << nArrive << ",\"51\":" << nDepart << ","
           << "\"51x\":" << nDestroy << "},\n";
        ds << "\"trainArrive\":" << nArrive << ",\"trainDepart\":" << nDepart
           << ",\"trainDestroy\":" << nDestroy
           // yyf 的门洞三态由社会力层直接写 PlatformMap，不经过事件日志，故无法从事实表
           // 计数"门洞切换次数"；这里如实给 0，而不是拿别的量冒名顶替。
           << ",\"doorSwitch\":0"
           << ",\"skipStop\":" << nSkipStop
           << ",\"boardRecords\":" << nBoard << ",\"alightRecords\":" << nAlight
           << ",\"abnormalLogs\":" << (int)perturbLog.size()
           << ",\"perturbInjected\":" << perturbFired
           << ",\"perturbRequested\":" << (int)opt.perturbs.size()
           << ",\"debugLogLines\":" << (int)GetDebugLog().size() << "},\n";

        // ---- perturbLog：本次真正注入的扰动（主机侧如实记录）----
        // yyf 的异常事件（40/41/43）本身不落调试日志，因此这里记录的是"注入了什么、
        // 在什么时刻"，而不是引擎内部的处置细节 —— 后者可从 passenger.or / events 反查。
        ds << "\"perturbLog\":[";
        for (size_t i = 0; i < perturbLog.size(); ++i) {
            if (i) ds << ",";
            ds << "{\"t\":" << perturbLog[i].first << ",\"msg\":" << tf::J(perturbLog[i].second) << "}";
        }
        ds << "],\n";

        // ---- trainRecords：逐列逐站运行记录（到发时刻 / 上下车人数 / 断面载客 / 满载率）----
        // capacity 字段给出**本次运行的统一基准定员**；逐车实际定员见每列的 capacity
        // （多编组下各列不同）。满载率一律用**该列自己的定员**作分母。
        ds << "\"trainRecords\":{\"capacity\":" << g_TrainCapacity << ",\"oneWayTime\":"
           << cfgOneWay
           << ",\"stopsPerTrip\":" << HostStationCount() << ",\"list\":[";
        bool firstR = true;
        int peakOnboard = 0;
        for (std::map<int, TrainAgg>::iterator it = aggs.begin(); it != aggs.end(); ++it)
        {
            const int tid = it->first;
            TrainAgg& a = it->second;
            if (a.actual.empty()) continue;      // 还没跑到任何站（窗口内未开始）
            int dir = a.dir;
            if (dir == 0) dir = trainDirLookup(tid, trainDirMap, serviceCount);
            int trainCapForLoad = (a.cap > 0) ? a.cap : g_TrainCapacity;
            int carsForExport = (a.cars > 0) ? a.cars : COND_TRAIN_CAR_COUNT;

            std::vector<int> seq;
            for (std::map<int, std::pair<int, int> >::iterator s = a.actual.begin();
                 s != a.actual.end(); ++s)
                seq.push_back(s->first);
            if (dir < 0) std::reverse(seq.begin(), seq.end());

            if (!firstR) ds << ",";
            firstR = false;
            ds << "{\"trainID\":" << tid << ",\"direction\":" << dir
               << ",\"capacity\":" << trainCapForLoad << ",\"cars\":" << carsForExport << ",\"stops\":[";
            int onboard = 0;
            for (size_t k = 0; k < seq.size(); ++k)
            {
                const int st = seq[k];
                const int arr = a.actual[st].first;
                const int dep = a.actual[st].second;
                const int bd = a.boarded.count(st) ? a.boarded[st] : 0;
                const int al = a.alighted.count(st) ? a.alighted[st] : 0;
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
        //      阶段内：到达人数（乘客生成）· 上车/下车人数（StopInfos 事实）·
        //              候车/站台峰值（逐刻序列）· 平均等候（乘客时间戳）
        {
            int stage = (opt.stageSeconds > 0) ? opt.stageSeconds : 0;
            int stageCount = stage > 0 ? ((opt.simSeconds + stage - 1) / stage) : 1;
            if (stage <= 0) stage = opt.simSeconds;

            const int nSt = HostStationCount();
            std::vector<std::vector<int> > sArr, sBd, sAl, sWaitPeak, sPoolPeak;
            std::vector<std::vector<double> > sWaitSum, sPoolSum;
            std::vector<std::vector<int> > sWaitCnt, sPoolCnt;
            sArr.assign(nSt + 1, std::vector<int>(stageCount, 0));
            sBd.assign(nSt + 1, std::vector<int>(stageCount, 0));
            sAl.assign(nSt + 1, std::vector<int>(stageCount, 0));
            sWaitPeak.assign(nSt + 1, std::vector<int>(stageCount, 0));
            sPoolPeak.assign(nSt + 1, std::vector<int>(stageCount, 0));
            sWaitSum.assign(nSt + 1, std::vector<double>(stageCount, 0.0));
            sPoolSum.assign(nSt + 1, std::vector<double>(stageCount, 0.0));
            sWaitCnt.assign(nSt + 1, std::vector<int>(stageCount, 0));
            sPoolCnt.assign(nSt + 1, std::vector<int>(stageCount, 0));

            // 到达（生成）
            for (std::map<int, Passenger>::iterator p = sim.Passengers.begin(); p != sim.Passengers.end(); ++p) {
                const Passenger& pp = p->second;
                const int st = pp.StartStationID;
                if (st < 1 || st > nSt) continue;
                const int bi = pp.ArrivalTime / stage;
                if (bi >= 0 && bi < stageCount) sArr[st][bi]++;
            }
            // 上车 / 下车（按该列车在该站的实际到站时刻归入阶段）
            for (std::map<int, TrainAgg>::iterator t = aggs.begin(); t != aggs.end(); ++t) {
                const TrainAgg& a = t->second;
                for (std::map<int, int>::const_iterator s = a.boarded.begin(); s != a.boarded.end(); ++s) {
                    const int st = s->first;
                    if (st < 1 || st > nSt) continue;
                    std::map<int, std::pair<int, int> >::const_iterator ai = a.actual.find(st);
                    const int at = (ai == a.actual.end() || ai->second.first < 0) ? 0 : ai->second.first;
                    const int bi = at / stage;
                    if (bi >= 0 && bi < stageCount) sBd[st][bi] += s->second;
                }
                for (std::map<int, int>::const_iterator s = a.alighted.begin(); s != a.alighted.end(); ++s) {
                    const int st = s->first;
                    if (st < 1 || st > nSt) continue;
                    std::map<int, std::pair<int, int> >::const_iterator ai = a.actual.find(st);
                    const int at = (ai == a.actual.end() || ai->second.first < 0) ? 0 : ai->second.first;
                    const int bi = at / stage;
                    if (bi >= 0 && bi < stageCount) sAl[st][bi] += s->second;
                }
            }
            // 候车峰值与站台在场峰值（逐刻序列 → 阶段内取最大 / 均值）
            for (int st = 1; st <= nSt; ++st) {
                for (size_t r = 0; r < seriesWaiting.size(); ++r) {
                    const int tk = seriesTicks[r];
                    const int bi = tk / stage;
                    if (bi < 0 || bi >= stageCount) continue;
                    const int v = seriesWaiting[r][st - 1];
                    if (v > sWaitPeak[st][bi]) sWaitPeak[st][bi] = v;
                    const int vp = seriesPool[r][st - 1];
                    if (vp > sPoolPeak[st][bi]) sPoolPeak[st][bi] = vp;
                    sPoolSum[st][bi] += vp;
                    sPoolCnt[st][bi] += 1;
                }
            }
            // 平均等候（按起始站与到达时刻归入阶段）
            for (std::map<int, Passenger>::iterator p = sim.Passengers.begin(); p != sim.Passengers.end(); ++p) {
                const Passenger& pp = p->second;
                const int st = pp.StartStationID;
                if (st < 1 || st > nSt) continue;
                const int bi = pp.ArrivalTime / stage;
                if (bi < 0 || bi >= stageCount) continue;
                sWaitSum[st][bi] += pp.GetTotalWaitTime(sim.CurrentTime);
                sWaitCnt[st][bi] += 1;
            }

            ds << "\"stationFlow\":{\"stageSeconds\":" << stage << ",\"stageCount\":" << stageCount << ",\"stations\":[";
            for (int st = 1; st <= nSt; ++st) {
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

        // ---- timetable：计划（内核动态排班的计划时刻） + 实际（StopInfos 事实） ----
        // 计划与实际的差就是真实到发偏差（含站台/区间等待造成的晚点）。
        ds << "\"timetable\":{\n";
        ds << "  \"serviceCount\":" << serviceCount << ",\n";
        ds << "  \"plannedTrains\":" << (int)TT.plan.size() << ",\n";
        ds << "  \"plan\":[";
        bool firstT = true;
        for (std::map<int, std::map<int, std::pair<int, int> > >::iterator it = TT.plan.begin();
             it != TT.plan.end(); ++it) {
            if (!firstT) ds << ",";
            firstT = false;
            const int dir = trainDirLookup(it->first, trainDirMap, serviceCount);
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
        for (std::map<int, TrainAgg>::iterator it = aggs.begin(); it != aggs.end(); ++it) {
            if (it->second.actual.empty()) continue;
            if (!firstA) ds << ",";
            firstA = false;
            int dir = it->second.dir;
            if (dir == 0) dir = trainDirLookup(it->first, trainDirMap, serviceCount);
            ds << "{\"trainID\":" << it->first << ",\"direction\":" << dir << ",\"stops\":[";
            bool firstS = true;
            for (std::map<int, std::pair<int, int> >::iterator s = it->second.actual.begin();
                 s != it->second.actual.end(); ++s) {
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
    for (int s = 1; s <= HostStationCount(); ++s) {
        if (s > 1) ds << ",";
        std::map<int, PedestrianPool>::iterator pi = sim.StationPedestrianPools.find(s);
        std::map<int, PlatformMap>::iterator mi = sim.StationMaps.find(s);
        int dL = 0, dR = 0;
        if (mi != sim.StationMaps.end()) { dL = mi->second.DoorState[0]; dR = mi->second.DoorState[1]; }
        // 队列长度一律用 find 读，不用 operator[]：后者会**往引擎状态里插入空键**
        std::map<int, std::vector<QueueEntry> >::const_iterator eIt = sim.StationEntranceQueues.find(s);
        std::map<int, std::vector<QueueEntry> >::const_iterator aIt = sim.StationAlightingQueues.find(s);
        std::map<int, std::vector<QueueEntry> >::const_iterator lIt = sim.StationLeavingQueues.find(s);
        ds << "{\"id\":" << s
           << ",\"entranceQueue\":" << (eIt == sim.StationEntranceQueues.end() ? 0 : (int)eIt->second.size())
           << ",\"waitingQueue\":" << HostWaitingTotal(sim, s)
           << ",\"alightingQueue\":" << (aIt == sim.StationAlightingQueues.end() ? 0 : (int)aIt->second.size())
           << ",\"leavingQueue\":" << (lIt == sim.StationLeavingQueues.end() ? 0 : (int)lIt->second.size());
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
            // yyf 的 CorridorBusy 是 [侧别][门序] 的逐门忙标志（不是每侧一个汇总值），
            // 契约要的是"每侧走廊是否忙"→ 取该侧忙门数（0 = 空闲）。
            int busy0 = 0, busy1 = 0;
            for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k) {
                if (pi->second.CorridorBusy[0][k] != 0) ++busy0;
                if (pi->second.CorridorBusy[1][k] != 0) ++busy1;
            }
            ds << "],\"corridorBusy\":[" << busy0 << "," << busy1 << "]";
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
    // yyf 没有分组实体（Simulation 无 Groups 成员、无 SetGroupMode；GroupManager.h 是
    // 依赖 sim.Groups 的遗留模块，未被 Simulation 纳入）。契约键必须保留，形状照旧，
    // 但内容恒为空 —— 并在 scenario.notApplied.group-mode 里明示"不支持"，不伪装成"0 组"。
    {
        ds << "\"groups\":{";
        ds << "\"total\":0,";
        ds << "\"list\":[],";
        ds << "\"count\":0,\"totalMembers\":0,\"maxSize\":0,\"sizeHistogram\":{";
        ds << "}},\n";
    }

    // ---- series：时间序列 ----
    ds << "\"series\":{\"step\":" << opt.seriesStep << ",\"ticks\":[";
    for (size_t i = 0; i < seriesTicks.size(); ++i) { if (i) ds << ","; ds << seriesTicks[i]; }
    ds << "],\n\"stationCount\":" << HostStationCount() << ",\n";
    const char* sNames[6] = { "pool", "waiting", "entrance", "leaving", "alighting", "doorOpen" };
    const std::vector<std::vector<int> >* sData[6] = { &seriesPool, &seriesWaiting, &seriesEntrance, &seriesLeaving, &seriesAlighting, &seriesDoorOpen };
    ds << "\"data\":{";
    for (int m = 0; m < 6; ++m) {
        if (m) ds << ",";
        ds << tf::J(sNames[m]) << ":[";
        const std::vector<std::vector<int> >& mat = *sData[m];
        for (int s = 0; s < HostStationCount(); ++s) {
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
               // yyf 没有分组实体，GroupID 恒为 0（契约字段保留形状；见 notApplied.group-mode）
               << ",\"gid\":0"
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
        sf << "{\"step\":" << opt.seriesStep << ",\"stationCount\":" << HostStationCount() << ",\"ticks\":[";
        for (size_t i = 0; i < seriesTicks.size(); ++i) { if (i) sf << ","; sf << seriesTicks[i]; }
        sf << "],\"data\":{";
        for (int m = 0; m < 6; ++m) {
            if (m) sf << ",";
            sf << tf::J(sNames[m]) << ":[";
            const std::vector<std::vector<int> >& mat = *sData[m];
            for (int s = 0; s < HostStationCount(); ++s) {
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
            // yyf 无 PLATFORM_DOOR_TRAIN_ARRIVE_X；旧基线冻结值 0.55 m，仅供前端动画参考
            << ",\"doorTrainArriveX\":55"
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
