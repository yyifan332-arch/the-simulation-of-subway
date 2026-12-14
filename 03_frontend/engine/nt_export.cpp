// ============================================================================
//  test01_export.cpp —— 「乘客侧」引擎主机（test01 后端专用，独立于 yyf）
// ----------------------------------------------------------------------------
//  设计前提（2026-10-28 双后端拆分）：
//    · test01 与 yyf 是两个人的两棵**互不引用**的 include 树；
//    · 本主机只编 test01 那一棵（-I 01_backend_test01/include），
//      **绝不**把 yyf 的头文件混进同一个翻译单元（同名 guard 会静默跳过第二个）；
//    · 本主机只导出 test01 负责的那一半：乘客生成/进站/候车/上车/下车/离站/
//      社会力站台轨迹/候车与行程统计；
//    · 列车时刻表、停站事实、车底周转等「运营侧」字段由 yyf 主机导出，
//      两边在 `server/composite.py` 里按字段来源合并，**不是**同一场耦合仿真。
//
//  产物（--out 目录）：
//    dataset.json      —— 乘客侧字段 + meta.side="passenger"
//    passengers.json   —— 全量乘客明细（与 19 键契约同形状）
//    series.json       —— 逐刻站台序列（同形状）
//    trace_<站>.json   —— 站台微观轨迹（同形状）
//
//  能力边界：test01 原件没有运行期站数/时刻表导入/G9 参数/折返股道；
//  这里一律登记进 scenario.notApplied，不假装生效（见 DeclareKnownCapabilityGaps）。
// ============================================================================
#include "Simulation.h"
#include "Implementation/PassengerGenerationEvents.h"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <fstream>
#include <iostream>
#include <map>
#include <set>
#include <sstream>
#include <string>
#include <vector>

#ifdef _WIN32
#include <windows.h>
#endif

// ============================================================================
//  换代适配层（nt）：旧 test01 的 LINE_STATION_COUNT 是编译期常量 20；
//  新 test01 的站数由线路 CSV 在 Initialize() 里决定，所以这里改成运行期变量。
//  保持同名，是为了让下面几千行导出代码一行都不用动。
// ============================================================================
static int g_stationCount = 20;   // Initialize() 之后被 sim.LineStationCount() 覆盖
#define LINE_STATION_COUNT g_stationCount

// 新后端的候车队列按 (站台, 槽位) 分键（门旁垂直队列按槽位排队）；
// 这里按站台聚合，保持与旧版「每站一个队列」同口径，前端字段语义不变。
static int NtWaitingCount(const std::map<std::pair<int,int>, std::vector<QueueEntry> >& q,
                          int station)
{
    int n = 0;
    for (std::map<std::pair<int,int>, std::vector<QueueEntry> >::const_iterator it = q.begin();
         it != q.end(); ++it)
        if (it->first.first == station) n += (int)it->second.size();
    return n;
}

Simulation* g_Simulation = nullptr;

// ============================================================================
//  小工具（与 yyf 主机同口径，避免两边 JSON 格式漂移）
// ============================================================================
inline std::string F(double v, int decimals = 3)
{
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

inline std::string J(const std::string& s)
{
    std::string o = "\"";
    for (size_t i = 0; i < s.size(); ++i) {
        const unsigned char c = (unsigned char)s[i];
        switch (c) {
            case '"': o += "\\\""; break;
            case '\\': o += "\\\\"; break;
            case '\b': o += "\\b"; break;
            case '\f': o += "\\f"; break;
            case '\n': o += "\\n"; break;
            case '\r': o += "\\r"; break;
            case '\t': o += "\\t"; break;
            default:
                if (c < 0x20) {
                    char b[8];
                    std::snprintf(b, sizeof(b), "\\u%04x", (int)c);
                    o += b;
                } else {
                    o += (char)c;
                }
        }
    }
    o += "\"";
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

inline std::string trim(const std::string& s)
{
    size_t a = 0, b = s.size();
    while (a < b && (s[a] == ' ' || s[a] == '\t' || s[a] == '\r' || s[a] == '\n')) ++a;
    while (b > a && (s[b - 1] == ' ' || s[b - 1] == '\t' || s[b - 1] == '\r' || s[b - 1] == '\n')) --b;
    return s.substr(a, b - a);
}

inline std::vector<std::string> splitCSV(const std::string& line)
{
    std::vector<std::string> out;
    std::string cur;
    bool inQuote = false;
    for (size_t i = 0; i < line.size(); ++i) {
        const char c = line[i];
        if (c == '"') { inQuote = !inQuote; continue; }
        if (c == ',' && !inQuote) { out.push_back(trim(cur)); cur.clear(); continue; }
        cur += c;
    }
    out.push_back(trim(cur));
    return out;
}

inline int toIntOr(const std::string& s, int fallback)
{
    try { return std::atoi(trim(s).c_str()); } catch (...) { return fallback; }
}

// ============================================================================
//  能力边界（诚实上报）
// ============================================================================
static std::map<std::string, std::string> g_NotApplied;

static void MarkNotApplied(const std::string& cap, const std::string& reason)
{
    g_NotApplied[cap] = reason;
    std::fprintf(stderr, "[capability] 未支持：%s —— %s\n", cap.c_str(), reason.c_str());
}

static void DeclareKnownCapabilityGaps()
{
    // 单后端方案下这张表必须诚实：只列**本后端真的没有**的能力。
    MarkNotApplied("group-mode",
        "本后端已移除 PassengerGroup/GroupManager（可嵌套乘客组整块删除），"
        "groups.list 恒空、Passenger::GroupID 恒 -1");
    MarkNotApplied("perturb-injection",
        "本后端没有外部扰动注入入口：掉线/疏散/跳站函数已实现但全树无调用点；"
        "人工干预只支持 HOLD（延长停站）与 FAULT（清客退出服务）");
    MarkNotApplied("skip-stop",
        "跳站执行（TriggerSkipStation）已实现但无调用点；时刻表的「通过」列只决定是否办客");
    MarkNotApplied("door-switch-timeline",
        "不导出 doorSwitch 事件序列：门洞三态时序在 series.doorOpen 与 trace_*.doorRuns 里，"
        "events.doorSwitch 固定 0");
    MarkNotApplied("late-propagation",
        "HOLD 只改离站时刻、不传播晚点：各站到站事件在 Initialize 时已按计划时刻定死，"
        "「方案对比」的晚点传播口径不成立");
    MarkNotApplied("walk-heterogeneity",
        "走行异质性（SF_V0_BASE / SF_V0_JITTER）是编译期常量，无运行期 setter");
    MarkNotApplied("conflict-simulation",
        "本后端没有冲突识别/疏解模块；区间占用只告警不阻断，冲突视图由前端在数据集上做约束校核");
}

// ============================================================================
//  选项
// ============================================================================
struct Options {
    int simSeconds;
    int maxSteps;
    int groupMode;
    int seriesStep;
    int stageSeconds;
    int traceFrom;
    int traceTo;
    int traceStep;
    bool quiet;
    std::string schedule;
    std::string outDir;
    std::string line;        // nt：线路/站台 CSV（新后端新增）
    std::string timetable;   // nt：时刻表 CSV（新后端新增）
    std::vector<int> traceStations;

    Options()
        : simSeconds(11000), maxSteps(1000000), groupMode(1), seriesStep(10),
          stageSeconds(900), traceFrom(300), traceTo(2400), traceStep(1), quiet(false)
    {
        traceStations.push_back(5);
        traceStations.push_back(12);
        traceStations.push_back(17);
    }
};

static std::vector<int> parseInts(const std::string& s)
{
    std::vector<int> out;
    std::string cur;
    for (size_t i = 0; i <= s.size(); ++i) {
        const char c = (i < s.size()) ? s[i] : ',';
        if (c == ',' || c == ';' || c == ' ') {
            if (!cur.empty()) { out.push_back(std::atoi(cur.c_str())); cur.clear(); }
        } else {
            cur += c;
        }
    }
    return out;
}

static void usage()
{
    std::printf(
        "test01_export —— test01 后端乘客侧导出器（独立构建，不引用 yyf 头文件）\n"
        "  --sim-seconds N       仿真时长（默认 11000）\n"
        "  --steps N             最大步数（默认 1000000）\n"
        "  --schedule PATH       需求计划表 CSV（默认自动找 data/schedules/default.csv）\n"
        "  --out DIR             输出目录（默认当前目录）\n"
        "  --trace-stations A,B  站台轨迹站号（默认 5,12,17）\n"
        "  --trace-from N        轨迹窗口起点（默认 300）\n"
        "  --trace-to N          轨迹窗口终点（默认 2400）\n"
        "  --trace-step N        轨迹采样步长（秒，默认 1）\n"
        "  --line FILE           线路/站台 CSV（新后端；与 --timetable 同时给才生效）\n"
        "  --timetable FILE      时刻表 CSV（新后端；不给则用内置默认模型）\n"
        "  --series-step N       时间序列采样步长（秒，默认 10）\n"
        "  --stage-seconds N     车站客流阶段长度（秒，默认 900）\n"
        "  --group-mode 0|1      分组模式（默认 1，test01 原生支持）\n"
        "  --quiet               只输出一行 PASSENGERS=... 汇总\n");
}

static bool parseArgs(int argc, char** argv, Options& opt)
{
    for (int i = 1; i < argc; ++i) {
        const std::string a = argv[i];
        const bool hasNext = (i + 1 < argc);
        if (a == "--help" || a == "-h") { usage(); return false; }
        else if (a == "--sim-seconds" && hasNext) opt.simSeconds = std::atoi(argv[++i]);
        else if (a == "--steps" && hasNext) opt.maxSteps = std::atoi(argv[++i]);
        else if (a == "--schedule" && hasNext) opt.schedule = argv[++i];
        else if (a == "--out" && hasNext) opt.outDir = argv[++i];
        else if (a == "--trace-stations" && hasNext) opt.traceStations = parseInts(argv[++i]);
        else if (a == "--trace-from" && hasNext) opt.traceFrom = std::atoi(argv[++i]);
        else if (a == "--trace-to" && hasNext) opt.traceTo = std::atoi(argv[++i]);
        else if (a == "--trace-step" && hasNext) opt.traceStep = std::atoi(argv[++i]);
        // ---- nt：新后端的线路/时刻表导入（两者都给才生效）----
        else if (a == "--line" && hasNext) opt.line = argv[++i];
        else if (a == "--timetable" && hasNext) opt.timetable = argv[++i];
        else if (a == "--series-step" && hasNext) opt.seriesStep = std::atoi(argv[++i]);
        else if (a == "--stage-seconds" && hasNext) opt.stageSeconds = std::atoi(argv[++i]);
        else if (a == "--group-mode" && hasNext) opt.groupMode = std::atoi(argv[++i]);
        else if (a == "--quiet") opt.quiet = true;
        else {
            std::fprintf(stderr, "[err] 未知参数：%s\n", a.c_str());
            return false;
        }
    }
    if (opt.simSeconds <= 0 || opt.maxSteps <= 0) {
        std::fprintf(stderr, "[err] --sim-seconds / --steps 必须为正\n");
        return false;
    }
    return true;
}

// ============================================================================
//  轨迹容器
// ============================================================================
struct PassengerTrace {
    int id;
    int targetType;
    int slot;
    int startStation;
    int destStation;
    int maxWait;
    int radiusCm;
    int v0Cm;
    int t0;
    int t1;
    int s0;
    bool hasSample;
    int runX, runY;
    int lastSampledTick;
    std::vector<int> stTicks;
    std::vector<int> stCodes;
    std::vector<int> pos;
    PassengerTrace()
        : id(0), targetType(0), slot(-1), startStation(0), destStation(0), maxWait(0),
          radiusCm(0), v0Cm(0), t0(0), t1(0), s0(-1), hasSample(false),
          runX(0), runY(0), lastSampledTick(-1) {}
};

struct StationTrace {
    int station;
    int startTick;
    int endTick;
    int step;
    std::vector<int> doorTick, doorLeft, doorRight;
    std::vector<int> countPool, countWalking, countQueued, countLeaving;
    std::vector<PassengerTrace> pax;
    std::map<int, int> index;
    int poolPeak;
    StationTrace() : station(0), startTick(0), endTick(0), step(1), poolPeak(0) {}
};

// ============================================================================
//  主程序
// ============================================================================
#include "nt_ops_export.h"

int main(int argc, char** argv)
{
#ifdef _WIN32
    SetConsoleOutputCP(CP_UTF8);
#endif
    Options opt;
    if (!parseArgs(argc, argv, opt)) { usage(); return 1; }

    DeclareKnownCapabilityGaps();

    // ---- 默认需求表：从 exe 所在目录向上找仓库根，避免依赖当前工作目录 ----
    if (opt.schedule.empty()) {
        std::string exeDir = ".";
        if (argc > 0 && argv[0] != nullptr) {
            const std::string p = argv[0];
            const size_t s = p.find_last_of("\\/");
            if (s != std::string::npos) exeDir = p.substr(0, s);
        }
        std::string anc = exeDir;
        for (int up = 0; up < 6 && opt.schedule.empty(); ++up) {
            const std::string c1 = anc + "\\03_frontend\\data\\schedules\\default.csv";
            const std::string c2 = anc + "\\data\\schedules\\default.csv";
            if (std::ifstream(c1.c_str()).good()) { opt.schedule = c1; break; }
            if (std::ifstream(c2.c_str()).good()) { opt.schedule = c2; break; }
            anc += "\\..";
        }
        if (opt.schedule.empty()) opt.schedule = "03_frontend/data/schedules/default.csv";
    }
    if (!std::ifstream(opt.schedule.c_str()).good()) {
        std::fprintf(stderr, "[err] 需求计划表不存在：%s\n", opt.schedule.c_str());
        return 2;
    }

    // ---- 轨迹站号裁剪：Initialize 前先用默认 20 站粗裁，真正的站数要等 Initialize ----
    const std::vector<int> traceReqRaw = opt.traceStations;
    {
        std::vector<int> traced;
        for (size_t i = 0; i < opt.traceStations.size(); ++i) {
            const int st = opt.traceStations[i];
            if (st < 1 || st > LINE_STATION_COUNT) continue;
            if (std::find(traced.begin(), traced.end(), st) == traced.end()) traced.push_back(st);
        }
        if (traced.empty()) traced.push_back(LINE_STATION_COUNT);
        opt.traceStations = traced;
    }

    // ---- 引擎静默：test01 的日志默认关闭，这里再显式关一次 ----
    SetDebugLogEnabled(false);
    SetPassengerLogEnabled(false);
    ClearDebugLog();

    Simulation sim(opt.simSeconds, opt.maxSteps);
    g_Simulation = &sim;
    // ---- nt：线路/时刻表；两者都没给就走后端内置默认模型（20 站/200s/30s/100s）----
    if (!opt.line.empty() && !opt.timetable.empty())
        sim.SetTrainDataPaths(opt.line, opt.timetable);
    sim.Initialize();

    // 站数以线路 CSV 为准（没有 CSV 时后端回默认 20）
    g_stationCount = sim.LineStationCount();
    {
        std::vector<int> traced;
        for (size_t i = 0; i < traceReqRaw.size(); ++i) {
            const int st = traceReqRaw[i];
            if (st < 1 || st > g_stationCount) continue;
            if (std::find(traced.begin(), traced.end(), st) == traced.end()) traced.push_back(st);
        }
        if (traced.empty()) traced.push_back(g_stationCount);
        opt.traceStations = traced;
    }

    // ---- nt：新后端没有分组实体（PassengerGroup / GroupManager 整块移除）----
    //   原先的 sim.SetGroupMode(...) 删除；opt.groupMode 仅作为「本次不具备」记录进 scenario。

    // ---- 需求表：test01 原生加载器（全局函数）----
    SetPassengerSchedulePath(opt.schedule.c_str());
    if (!LoadPassengerSchedule(opt.schedule)) {
        std::fprintf(stderr, "[err] 需求计划表加载失败（0 条有效记录）：%s\n", opt.schedule.c_str());
        return 2;
    }

    const int traceEnd = (opt.traceTo < 0) ? opt.simSeconds : opt.traceTo;
    std::map<int, StationTrace> traces;
    for (size_t i = 0; i < opt.traceStations.size(); ++i) {
        StationTrace st;
        st.station = opt.traceStations[i];
        st.startTick = opt.traceFrom;
        st.endTick = traceEnd;
        st.step = (opt.traceStep < 1) ? 1 : opt.traceStep;
        traces[st.station] = st;
    }

    std::vector<int> seriesTicks;
    std::vector<std::vector<int> > seriesPool, seriesWaiting, seriesEntrance;
    std::vector<std::vector<int> > seriesLeaving, seriesAlighting, seriesDoorOpen;

    // ---- 主循环（与 Simulation::Run() 等价，但逐刻采样）----
    // 后端按「车次」记运行记录，而乘客只记「列车实体 ID」；逐刻采样建立映射
    std::map<int, int> svcOfTrain;
    // 上下车归属：只能在乘客还在车上时归因（下车后 TrainID 被复位为 -1）
    std::map<std::pair<int,int>, int> ntBoarded, ntAlighted;
    std::set<int> ntAttributed;
    const std::chrono::steady_clock::time_point real0 = std::chrono::steady_clock::now();
    for (int t = 0; t < sim.SimulationTime && sim.CurrentStep < sim.MaxSteps; ++t) {
        if (!opt.quiet) {
            static int lastPct = -1;
            int pct = (int)((long long)t * 100 / (sim.SimulationTime > 0 ? sim.SimulationTime : 1));
            if (pct / 5 != lastPct / 5) {
                lastPct = pct;
                std::printf("PROGRESS=%d\n", pct);
                std::fflush(stdout);
            }
        }

        sim.Tick(sim.CurrentTime);
        sim.ProcessDueEvents();
        CheckWaitTimeout(sim, sim.CurrentTime);
        for (std::map<int, Train>::const_iterator ntTi = sim.Trains.begin();
             ntTi != sim.Trains.end(); ++ntTi)
            svcOfTrain[ntTi->second.TrainID] = ntTi->second.ServiceID;
        // 每 30 仿真秒归因一次上下车（最短单程 200 s 以上，30 s 不会漏）
        if (sim.CurrentTime % 30 == 0)
            NtAttributeOnce(sim, svcOfTrain, ntAttributed, ntBoarded, ntAlighted);

        const int now = sim.CurrentTime;

        // --- 站台轨迹采样 ---
        for (std::map<int, StationTrace>::iterator it = traces.begin(); it != traces.end(); ++it) {
            StationTrace& tr = it->second;
            if (now < tr.startTick || now > tr.endTick) continue;

            PlatformMap& map = EnsureStationMap(sim.StationMaps, tr.station);
            int dL = map.DoorState[0], dR = map.DoorState[1];
            if (tr.doorTick.empty() || tr.doorLeft.back() != dL || tr.doorRight.back() != dR) {
                tr.doorTick.push_back(now);
                tr.doorLeft.push_back(dL);
                tr.doorRight.push_back(dR);
            }

            PedestrianPool& pool = sim.StationPedestrianPools[tr.station];
            int nWalking = 0, nQueued = 0, nLeaving = 0;
            for (int i = 0; i < pool.Count; ++i) {
                if (pool.TargetType[i] == 1) { ++nLeaving; continue; }
                if (pool.Queued[i] != 0 || (pool.P[i] && pool.P[i]->Status == PS_WAITING_BOARDING)) ++nQueued;
                else ++nWalking;
            }
            tr.countPool.push_back(pool.Count);
            tr.countWalking.push_back(nWalking);
            tr.countQueued.push_back(nQueued);
            tr.countLeaving.push_back(nLeaving);
            if (pool.Count > tr.poolPeak) tr.poolPeak = pool.Count;

            const bool sample = ((now - tr.startTick) % tr.step == 0);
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
                if (pt.stTicks.empty() || pt.stTicks.back() != now) {
                    const int code = (int)p->Status;
                    if (pt.stCodes.empty() || pt.stCodes.back() != code) {
                        pt.stTicks.push_back(now);
                        pt.stCodes.push_back(code);
                    }
                }
                if (sample) {
                    const int x = (int)(pool.X[i] * 100.0f + (pool.X[i] >= 0 ? 0.5f : -0.5f));
                    const int y = (int)(pool.Y[i] * 100.0f + (pool.Y[i] >= 0 ? 0.5f : -0.5f));
                    if (!pt.hasSample) {
                        pt.s0 = now;
                        pt.pos.push_back(x);
                        pt.pos.push_back(y);
                        pt.runX = x;
                        pt.runY = y;
                        pt.hasSample = true;
                    } else {
                        pt.pos.push_back(x - pt.runX);
                        pt.pos.push_back(y - pt.runY);
                        pt.runX = x;
                        pt.runY = y;
                    }
                    pt.lastSampledTick = now;
                }
            }
            if (sample) {
                for (size_t k = 0; k < tr.pax.size(); ++k) {
                    PassengerTrace& pt = tr.pax[k];
                    if (pt.lastSampledTick == now || !pt.hasSample) continue;
                    pt.pos.push_back(0);
                    pt.pos.push_back(0);
                    pt.lastSampledTick = now;
                }
            }
        }

        // --- 时间序列 ---
        if (opt.seriesStep > 0 && (now % opt.seriesStep == 0)) {
            seriesTicks.push_back(now);
            std::vector<int> vPool, vWait, vEnt, vLeav, vAlight, vDoor;
            for (int s = 1; s <= LINE_STATION_COUNT; ++s) {
                std::map<int, PedestrianPool>::iterator pi = sim.StationPedestrianPools.find(s);
                vPool.push_back(pi == sim.StationPedestrianPools.end() ? 0 : pi->second.Count);
                vWait.push_back(NtWaitingCount(sim.StationWaitingQueues, s));   // nt：(站,槽)聚合
                std::map<int, std::vector<QueueEntry> >::const_iterator ei = sim.StationEntranceQueues.find(s);
                vEnt.push_back(ei == sim.StationEntranceQueues.end() ? 0 : (int)ei->second.size());
                std::map<int, std::vector<QueueEntry> >::const_iterator li = sim.StationLeavingQueues.find(s);
                vLeav.push_back(li == sim.StationLeavingQueues.end() ? 0 : (int)li->second.size());
                std::map<int, std::vector<QueueEntry> >::const_iterator ai = sim.StationAlightingQueues.find(s);
                vAlight.push_back(ai == sim.StationAlightingQueues.end() ? 0 : (int)ai->second.size());
                std::map<int, PlatformMap>::iterator mi = sim.StationMaps.find(s);
                vDoor.push_back(mi == sim.StationMaps.end() ? 0
                    : ((mi->second.DoorState[0] != DOOR_CORRIDOR_BLOCKED ? 1 : 0)
                     | (mi->second.DoorState[1] != DOOR_CORRIDOR_BLOCKED ? 2 : 0)));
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

    const double wallSec = std::chrono::duration<double>(
        std::chrono::steady_clock::now() - real0).count();

    std::string dir = opt.outDir;
    if (!dir.empty() && dir[dir.size() - 1] != '/' && dir[dir.size() - 1] != '\\') dir += "/";

    // ---- nt：后端自带的文本报告（基本参数 / 乘客 / 时间 / 事件 / 列车统计）----
    //   ⑯ 报告视图的「引擎原文」读的就是这一份，不走数据集。
    sim.OutputToFile(dir + "simulation_report.txt", false);

    // ========================================================================
    //  导出 1：dataset.json（单后端：19 键全由本主机写出）
    // ========================================================================
    {
        std::ofstream ds((dir + "dataset.json").c_str());
        ds << "{\n";

        ds << "\"meta\":{"
           << "\"engine\":" << J("nt") << ","
           << "\"side\":" << J("passenger") << ","
           << "\"engineVersion\":" << J("test01-v2/coupled") << ","
           << "\"harness\":" << J("03_frontend/engine/test01_export.cpp") << ","
           << "\"simSeconds\":" << opt.simSeconds << ","
           << "\"maxSteps\":" << opt.maxSteps << ","
           << "\"executedSteps\":" << sim.CurrentStep << ","
           << "\"endTime\":" << sim.CurrentTime << ","
           << "\"tickSeconds\":" << TIME_STEP << ","
           << "\"schedule\":" << J(opt.schedule) << ","
           << "\"groupMode\":" << opt.groupMode << ","
           << "\"stationCount\":" << LINE_STATION_COUNT << ","
           << "\"trainCount\":" << sim.NextTrainID - 1 << ","
           << "\"wallTimeSec\":" << F(wallSec, 3) << ","
           << "\"generatedAt\":" << J(nowStr()) << "},\n";

        // scenario：只回显 test01 真正有的口径；缺的能力逐条 notApplied
        ds << "\"scenario\":{\"groupMode\":" << opt.groupMode
           << ",\"notApplied\":{";
        {
            bool first = true;
            for (std::map<std::string, std::string>::iterator it = g_NotApplied.begin();
                 it != g_NotApplied.end(); ++it) {
                if (!first) ds << ",";
                first = false;
                ds << J(it->first) << ":" << J(it->second);
            }
        }
        ds << "}},\n";

        ds << "\"statusNames\":{";
        for (int s = 0; s <= 15; ++s) { if (s) ds << ","; ds << J(I(s)) << ":" << J(GetStatusName(0, s)); }
        ds << "},\n";
        ds << "\"trainStatusNames\":{\"0\":" << J("区间行驶中") << ",\"1\":" << J("站内停留")
           << ",\"2\":" << J("已销毁") << "},\n";
        ds << "\"doorStateNames\":{\"0\":" << J("无列车停靠（封堵）") << ",\"1\":" << J("列车处理下车中")
           << ",\"2\":" << J("列车处理上车中") << "},\n";
        ds << "\"groupStatusNames\":{";
        for (int s = 0; s <= 13; ++s) { if (s) ds << ","; ds << J(I(s)) << ":" << J(GetStatusName(1, s)); }
        ds << "},\n";

        // config：只写乘客侧权威的 platform / socialForce / group / global / conditions
        ds << "\"config\":{\n";
        ds << "  \"platform\":{\"width\":" << F(PLATFORM_WIDTH) << ",\"length\":" << F(PLATFORM_LENGTH)
           << ",\"coreX0\":" << F(PLATFORM_CORE_X0) << ",\"coreX1\":" << F(PLATFORM_CORE_X1)
           << ",\"doorCount\":" << PLATFORM_DOOR_COUNT
           << ",\"doorsPerCar\":" << (PLATFORM_DOOR_COUNT / COND_TRAIN_CAR_COUNT)
           << ",\"doorWidth\":" << F(PLATFORM_DOOR_WIDTH) << ",\"doorSpacing\":" << F(PLATFORM_DOOR_SPACING)
           << ",\"doorFirstCenter\":" << F(PLATFORM_DOOR_FIRST_CENTER)
           << ",\"concourseDepth\":" << F(PLATFORM_CONCOURSE_DEPTH)
           << ",\"doorEndGap\":" << F(PLATFORM_DOOR_END_GAP)
           << ",\"upDoorTrainX\":" << F(PLATFORM_UP_DOOR_TRAIN_X)
           << ",\"downDoorTrainX\":" << F(PLATFORM_DOWN_DOOR_TRAIN_X)
           << ",\"doorTrainMargin\":" << F(0.0f)   // nt：新几何无到达余量
           << ",\"doorTrainArriveX\":" << F(PLATFORM_UP_DOOR_TRAIN_X)   // nt：与 doorTrainX 同值
           << ",\"waypointOut\":" << F(PLATFORM_DOOR_WAYPOINT_OUT)
           << ",\"waypointIn\":" << F(PLATFORM_DOOR_WAYPOINT_IN)
           << ",\"coreBandCount\":" << PLATFORM_CORE_BAND_COUNT
           << ",\"zoneCount\":22"
           << ",\"cell\":" << F(PLATFORM_CELL) << ",\"cellCols\":" << PLATFORM_CELL_COLS
           << ",\"cellRows\":" << PLATFORM_CELL_ROWS << "},\n";
        ds << "  \"group\":{\"modes\":{\"0\":" << J("关闭分组") << ",\"1\":" << J("按段分组")
           << "},\"timeWindow\":10,\"maxSize\":50},\n";
        ds << "  \"global\":{\"defaultMaxWaitTime\":" << DEFAULT_MAX_WAIT_TIME
           << ",\"defaultMaxTransferCount\":" << DEFAULT_MAX_TRANSFER_COUNT
           << ",\"enterPlatformTime\":" << DEFAULT_ENTER_PLATFORM_TIME
           << ",\"boardTime\":" << DEFAULT_BOARD_TIME
           << ",\"alightTime\":" << DEFAULT_ALIGHT_TIME
           << ",\"entranceGates\":" << COND_ENTRANCE_GATE_SUM
           << ",\"exitGates\":" << COND_EXIT_GATE_SUM
           << ",\"doorClearSum\":" << COND_DOOR_CLEAR_SUM << "},\n";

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
                {"SF_DT", SF_DT, "s", "子步长 Δt"},
                {"SF_SUBSTEPS", (double)SF_SUBSTEPS, "个/tick", "每 tick 子步数"},
                {"SF_MAX_SPEED", SF_MAX_SPEED, "m/s", "速度限幅上限"},
                {"SF_MAX_ACCEL", SF_MAX_ACCEL, "m/s²", "加速度限幅上限"},
                {"SF_QUEUED_MOVE_SCALE", SF_QUEUED_MOVE_SCALE, "-", "候车/排队乘客期望速率比例"},
                {"SF_QUEUE_SPACING", SF_QUEUE_SPACING, "m", "排队：队内前后间距"}
            };
            const int np = (int)(sizeof(ps) / sizeof(ps[0]));
            ds << "  \"socialForce\":[";
            for (int i = 0; i < np; ++i) {
                if (i) ds << ",";
                ds << "{\"name\":" << J(ps[i].n) << ",\"value\":" << F(ps[i].v, 4)
                   << ",\"unit\":" << J(ps[i].u) << ",\"desc\":" << J(ps[i].d) << "}";
            }
            ds << "],\n";
        }

        ds << "  \"conditions\":["
           << "{\"id\":" << COND_PLATFORM_CAPACITY << ",\"name\":" << J("站台空余容量") << ",\"value\":" << sim.ConditionValues[COND_PLATFORM_CAPACITY] << "},"
           << "{\"id\":" << COND_TRANSFER_CHANNEL << ",\"name\":" << J("换乘通道可用") << ",\"value\":" << sim.ConditionValues[COND_TRANSFER_CHANNEL] << "},"
           << "{\"id\":" << COND_TRAIN_OPERATIONAL << ",\"name\":" << J("列车运行正常") << ",\"value\":" << sim.ConditionValues[COND_TRAIN_OPERATIONAL] << "},"
           << "{\"id\":" << COND_PLATFORM_OPERATIONAL << ",\"name\":" << J("站台运行正常") << ",\"value\":" << sim.ConditionValues[COND_PLATFORM_OPERATIONAL] << "},"
           << "{\"id\":" << COND_ENTRANCE_GATE_SUM << ",\"name\":" << J("车站进站闸机数量") << ",\"value\":" << COND_ENTRANCE_GATE_SUM << "},"
           << "{\"id\":" << COND_EXIT_GATE_SUM << ",\"name\":" << J("车站出站闸机数量") << ",\"value\":" << COND_EXIT_GATE_SUM << "},"
           << "{\"id\":" << COND_DOOR_CLEAR_SUM << ",\"name\":" << J("每车厢车门可通过人数") << ",\"value\":" << COND_DOOR_CLEAR_SUM << "}"
           << "],\n";
        // ---- nt：config.line / config.train 由内核的线路导入结果给出（必须在 config 闭合之前）----
        NtWriteLineTrainConfig(ds, sim, LINE_STATION_COUNT);
        ds << "},\n";

        // 收尾再归因一次，捞住最后 30 s 内上车的乘客
        NtAttributeOnce(sim, svcOfTrain, ntAttributed, ntBoarded, ntAlighted);
        // 运营侧聚合只算一遍：stats 的 peakOnboard/trainCount 与后面三个运营键共用
        const NtOpsData ntOps = NtComputeOps(sim, ntBoarded, ntAlighted);

        // stats
        ds << "\"stats\":{"
           << "\"totalPassengers\":" << sim.Stats.TotalPassengers << ","
           << "\"totalDeparted\":" << sim.Stats.TotalDeparted << ","
           << "\"totalAbandoned\":" << sim.Stats.TotalAbandoned << ","
           << "\"totalEvacuated\":" << sim.Stats.TotalEvacuated << ","
           << "\"totalTransfers\":" << sim.Stats.TotalTransfers << ","
           << "\"unfinished\":" << (sim.Stats.TotalPassengers - sim.Stats.TotalDeparted
                                    - sim.Stats.TotalAbandoned - sim.Stats.TotalEvacuated) << ","
           << "\"averageWaitTime\":" << F(sim.Stats.AverageWaitTime, 2) << ","
           << "\"averageTravelTime\":" << F(sim.Stats.AverageTravelTime, 2) << ","
           << "\"totalEventsProcessed\":" << sim.Stats.TotalEventsProcessed << ","
           << "\"totalRescheduleCount\":" << sim.Stats.TotalRescheduleCount << ","
           << "\"peakOnboard\":" << ntOps.peakOnboard << ","
           << "\"trainCount\":" << ntOps.serviceCount << "},\n";

        // flow
        {
            std::map<int, int> byStatus, byStart, byDest, waitHist, travelHist;
            std::map<std::string, int> abandonReasons;
            for (std::map<int, Passenger>::iterator it = sim.Passengers.begin(); it != sim.Passengers.end(); ++it) {
                const Passenger& p = it->second;
                byStatus[(int)p.Status]++;
                byStart[p.StartStationID]++;
                byDest[p.DestinationStationID]++;
                waitHist[(p.GetTotalWaitTime(sim.CurrentTime) / 60) * 60]++;
                travelHist[(p.GetTotalTravelTime(sim.CurrentTime) / 120) * 120]++;
                if (!p.AbandonReason.empty()) abandonReasons[p.AbandonReason]++;
            }
            ds << "\"flow\":{\"byStatus\":{";
            { bool f = true; for (std::map<int, int>::iterator i = byStatus.begin(); i != byStatus.end(); ++i) { if (!f) ds << ","; f = false; ds << J(I(i->first)) << ":" << i->second; } }
            ds << "},\"byStartStation\":{";
            { bool f = true; for (std::map<int, int>::iterator i = byStart.begin(); i != byStart.end(); ++i) { if (!f) ds << ","; f = false; ds << J(I(i->first)) << ":" << i->second; } }
            ds << "},\"byDestStation\":{";
            { bool f = true; for (std::map<int, int>::iterator i = byDest.begin(); i != byDest.end(); ++i) { if (!f) ds << ","; f = false; ds << J(I(i->first)) << ":" << i->second; } }
            ds << "},\"waitHistogram\":{";
            { bool f = true; for (std::map<int, int>::iterator i = waitHist.begin(); i != waitHist.end(); ++i) { if (!f) ds << ","; f = false; ds << J(I(i->first)) << ":" << i->second; } }
            ds << "},\"travelHistogram\":{";
            { bool f = true; for (std::map<int, int>::iterator i = travelHist.begin(); i != travelHist.end(); ++i) { if (!f) ds << ","; f = false; ds << J(I(i->first)) << ":" << i->second; } }
            ds << "},\"abandonReasons\":{";
            { bool f = true; for (std::map<std::string, int>::iterator i = abandonReasons.begin(); i != abandonReasons.end(); ++i) { if (!f) ds << ","; f = false; ds << J(i->first) << ":" << i->second; } }
            ds << "}},\n";
        }

        // events：乘客侧只报"上/下车记录数"与事件总数；列车到发由运营侧（yyf）填
        {
            int boardRec = 0, alightRec = 0;
            for (std::map<int, Passenger>::iterator it = sim.Passengers.begin(); it != sim.Passengers.end(); ++it) {
                if (it->second.BoardEndTime > 0) ++boardRec;
                if (it->second.AlightEndTime > 0) ++alightRec;
            }
            ds << "\"events\":{\"byEventID\":{\"19\":" << boardRec << ",\"26\":" << alightRec
               << ",\"50\":" << ntOps.trainArrive << ",\"51\":" << ntOps.trainDepart
               << ",\"51x\":" << ntOps.trainDestroy << "},"
               << "\"trainArrive\":" << ntOps.trainArrive
               << ",\"trainDepart\":" << ntOps.trainDepart
               << ",\"trainDestroy\":" << ntOps.trainDestroy
               << ",\"doorSwitch\":0,\"skipStop\":0,"
               << "\"boardRecords\":" << boardRec << ",\"alightRecords\":" << alightRec << ","
               << "\"abnormalLogs\":0,\"perturbInjected\":0,\"perturbRequested\":0,\"debugLogLines\":0},\n";
        }

        // stationFlow：到达/上下车/候车峰值（全部由 test01 乘客时间戳与序列算）
        {
            const int stage = (opt.stageSeconds > 0) ? opt.stageSeconds : opt.simSeconds;
            const int stageCount = (opt.simSeconds + stage - 1) / stage;
            const int nSt = LINE_STATION_COUNT;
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

            for (std::map<int, Passenger>::iterator p = sim.Passengers.begin(); p != sim.Passengers.end(); ++p) {
                const Passenger& pp = p->second;
                const int st = pp.StartStationID;
                if (st < 1 || st > nSt) continue;
                const int bi = pp.ArrivalTime / stage;
                if (bi >= 0 && bi < stageCount) sArr[st][bi]++;
                if (pp.BoardEndTime > 0) {
                    const int bb = pp.BoardEndTime / stage;
                    if (bb >= 0 && bb < stageCount) sBd[st][bb]++;
                }
                const int ast = pp.CurrentStationID;
                if (pp.AlightEndTime > 0 && ast >= 1 && ast <= nSt) {
                    const int ab = pp.AlightEndTime / stage;
                    if (ab >= 0 && ab < stageCount) sAl[ast][ab]++;
                }
                if (bi >= 0 && bi < stageCount) {
                    sWaitSum[st][bi] += pp.GetTotalWaitTime(sim.CurrentTime);
                    sWaitCnt[st][bi] += 1;
                }
            }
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

            ds << "\"stationFlow\":{\"stageSeconds\":" << stage << ",\"stageCount\":" << stageCount
               << ",\"stations\":[";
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
                       << ",\"poolAvg\":" << F(sPoolCnt[st][b] ? sPoolSum[st][b] / sPoolCnt[st][b] : 0.0, 1)
                       << ",\"avgWait\":" << F(sWaitCnt[st][b] ? sWaitSum[st][b] / sWaitCnt[st][b] : 0.0, 1)
                       << ",\"sampleCount\":" << sWaitCnt[st][b] << "}";
                }
                ds << "]}";
            }
            ds << "]},\n";
        }

        // series（内嵌一份，与 series.json 一致）
        ds << "\"series\":{\"step\":" << opt.seriesStep << ",\"ticks\":[";
        for (size_t i = 0; i < seriesTicks.size(); ++i) { if (i) ds << ","; ds << seriesTicks[i]; }
        ds << "],\"stationCount\":" << LINE_STATION_COUNT << ",\"data\":{";
        {
            const char* names[6] = { "pool", "waiting", "entrance", "leaving", "alighting", "doorOpen" };
            const std::vector<std::vector<int> >* data[6] = {
                &seriesPool, &seriesWaiting, &seriesEntrance,
                &seriesLeaving, &seriesAlighting, &seriesDoorOpen
            };
            for (int m = 0; m < 6; ++m) {
                if (m) ds << ",";
                ds << J(names[m]) << ":[";
                for (int s = 0; s < LINE_STATION_COUNT; ++s) {
                    if (s) ds << ",";
                    ds << "[";
                    for (size_t r = 0; r < data[m]->size(); ++r) { if (r) ds << ","; ds << (*data[m])[r][s]; }
                    ds << "]";
                }
                ds << "]";
            }
        }
        ds << "}},\n";

        // traceMeta
        ds << "\"traceMeta\":{";
        {
            bool first = true;
            for (std::map<int, StationTrace>::iterator it = traces.begin(); it != traces.end(); ++it) {
                StationTrace& tr = it->second;
                if (!first) ds << ",";
                first = false;
                ds << J(I(tr.station)) << ":{\"station\":" << tr.station
                   << ",\"startTick\":" << tr.startTick << ",\"endTick\":" << tr.endTick
                   << ",\"step\":" << tr.step
                   << ",\"passengerCount\":" << (int)tr.pax.size()
                   << ",\"poolPeak\":" << tr.poolPeak
                   << ",\"file\":" << J("trace_" + I(tr.station) + ".json") << "}";
            }
        }
        ds << "},\n";

        // stations（末刻快照）
        ds << "\"stations\":[";
        for (int s = 1; s <= LINE_STATION_COUNT; ++s) {
            if (s > 1) ds << ",";
            std::map<int, PedestrianPool>::iterator pi = sim.StationPedestrianPools.find(s);
            std::map<int, PlatformMap>::iterator mi = sim.StationMaps.find(s);
            int dL = 0, dR = 0;
            if (mi != sim.StationMaps.end()) { dL = mi->second.DoorState[0]; dR = mi->second.DoorState[1]; }
            std::map<int, std::vector<QueueEntry> >::const_iterator eIt = sim.StationEntranceQueues.find(s);
            const int ntWaitCnt = NtWaitingCount(sim.StationWaitingQueues, s);   // nt：(站,槽)聚合
            std::map<int, std::vector<QueueEntry> >::const_iterator aIt = sim.StationAlightingQueues.find(s);
            std::map<int, std::vector<QueueEntry> >::const_iterator lIt = sim.StationLeavingQueues.find(s);
            ds << "{\"id\":" << s
               << ",\"entranceQueue\":" << (eIt == sim.StationEntranceQueues.end() ? 0 : (int)eIt->second.size())
               << ",\"waitingQueue\":" << ntWaitCnt
               << ",\"alightingQueue\":" << (aIt == sim.StationAlightingQueues.end() ? 0 : (int)aIt->second.size())
               << ",\"leavingQueue\":" << (lIt == sim.StationLeavingQueues.end() ? 0 : (int)lIt->second.size());
            if (pi != sim.StationPedestrianPools.end()) {
                ds << ",\"poolCount\":" << pi->second.Count << ",\"doorLoad\":[";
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

        ds << "\"groups\":{\"total\":" << 0   // nt：无分组实体
           << ",\"list\":[],\"count\":0,\"totalMembers\":0,\"maxSize\":0,\"sizeHistogram\":{}},\n";
        // ---- nt：运营侧三键由 TrainRunRecords / Trains 直接导出 ----
        ds << "\"perturbLog\":[],\n";
        NtWriteOps(ds, sim, ntOps);
        ds << "}\n";
        ds.close();
    }

    // ========================================================================
    //  导出 2：passengers.json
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
               << ",\"gid\":" << -1   // nt：无分组实体，恒 -1（前端显示「未分组」）
               << ",\"tid\":" << p.TrainID
               << ",\"slot\":" << p.PlatformDoorIdx
               << ",\"px\":" << F(p.PlatformX, 3)
               << ",\"py\":" << F(p.PlatformY, 3)
               << ",\"ep\":" << p.EnterPlatformEndTime
               << ",\"bs\":" << p.BoardStartTime
               << ",\"be\":" << p.BoardEndTime
               << ",\"as\":" << p.AlightStartTime
               << ",\"ae\":" << p.AlightEndTime
               << ",\"lv\":" << p.LeaveTime;
            if (!p.AbandonReason.empty()) pf << ",\"ar\":" << J(p.AbandonReason);
            if (!p.OfflineReason.empty()) pf << ",\"or\":" << J(p.OfflineReason);
            pf << "}";
        }
        pf << "\n]}\n";
        pf.close();
    }

    // ========================================================================
    //  导出 3：series.json
    // ========================================================================
    {
        std::ofstream sf((dir + "series.json").c_str());
        sf << "{\"step\":" << opt.seriesStep << ",\"stationCount\":" << LINE_STATION_COUNT << ",\"ticks\":[";
        for (size_t i = 0; i < seriesTicks.size(); ++i) { if (i) sf << ","; sf << seriesTicks[i]; }
        sf << "],\"data\":{";
        const char* names[6] = { "pool", "waiting", "entrance", "leaving", "alighting", "doorOpen" };
        const std::vector<std::vector<int> >* data[6] = {
            &seriesPool, &seriesWaiting, &seriesEntrance,
            &seriesLeaving, &seriesAlighting, &seriesDoorOpen
        };
        for (int m = 0; m < 6; ++m) {
            if (m) sf << ",";
            sf << J(names[m]) << ":[";
            for (int s = 0; s < LINE_STATION_COUNT; ++s) {
                if (s) sf << ",";
                sf << "[";
                for (size_t r = 0; r < data[m]->size(); ++r) { if (r) sf << ","; sf << (*data[m])[r][s]; }
                sf << "]";
            }
            sf << "]";
        }
        sf << "}}\n";
        sf.close();
    }

    // ========================================================================
    //  导出 4：trace_<站>.json
    // ========================================================================
    for (std::map<int, StationTrace>::iterator it = traces.begin(); it != traces.end(); ++it) {
        StationTrace& tr = it->second;
        std::ofstream tf2((dir + "trace_" + I(tr.station) + ".json").c_str());
        tf2 << "{\n";

        int totalSamples = 0;
        for (size_t i = 0; i < tr.pax.size(); ++i) totalSamples += (int)tr.pax[i].pos.size() / 2;
        tf2 << "\"meta\":{\"stationID\":" << tr.station
            << ",\"startTick\":" << tr.startTick
            << ",\"endTick\":" << tr.endTick
            << ",\"tickSeconds\":1,\"step\":" << tr.step
            << ",\"posEnc\":" << J("delta-cm")
            << ",\"simSeconds\":" << opt.simSeconds
            << ",\"totalPassengers\":" << sim.Stats.TotalPassengers
            << ",\"departed\":" << sim.Stats.TotalDeparted
            << ",\"abandoned\":" << sim.Stats.TotalAbandoned
            << ",\"generatedBy\":" << J("03_frontend/engine/test01_export.cpp（test01 后端 · 乘客侧社会力站台）")
            << ",\"units\":" << J("坐标均为厘米整数（前端 /100 得米）；tick=1s；pos 为增量编码（首点绝对，其后相对上一采样点，前端前缀和还原）")
            << ",\"poolPeak\":" << tr.poolPeak
            << ",\"samples\":" << totalSamples
            << ",\"passengerCount\":" << (int)tr.pax.size()
            << ",\"ticks\":" << (int)tr.countPool.size() << "},\n";

        tf2 << "\"statusNames\":{";
        for (int s = 0; s <= 15; ++s) { if (s) tf2 << ","; tf2 << J(I(s)) << ":" << J(GetStatusName(0, s)); }
        tf2 << "},\n";
        tf2 << "\"statusCodes\":{\"generated\":0,\"entering\":1,\"waiting\":2,\"waitingBoarding\":3,"
            << "\"boarding\":4,\"inTransit\":5,\"alighting\":6,\"waitingLeaving\":7,\"leaving\":8,"
            << "\"toLeaving\":13,\"departed\":9,\"abandoned\":10},\n";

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
            << ",\"doorTrainArriveX\":" << (int)(PLATFORM_UP_DOOR_TRAIN_X * 100)   // nt：与 doorTrainX 同值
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
        for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k) {
            if (k) tf2 << ",";
            tf2 << "[" << (int)(PLATFORM_UP_DOOR_TRAIN_X * 100) << "," << (int)(DoorCenterY(k) * 100) << "]";
        }
        tf2 << "],\"boardTargetsDown\":[";
        for (int k = 0; k < PLATFORM_DOOR_COUNT; ++k) {
            if (k) tf2 << ",";
            tf2 << "[" << (int)(PLATFORM_DOWN_DOOR_TRAIN_X * 100) << "," << (int)(DoorCenterY(k) * 100) << "]";
        }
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
        tf2 << "\"ends\":[[0,0,1200,0],[0," << (int)(PLATFORM_LENGTH * 100) << ",1200," << (int)(PLATFORM_LENGTH * 100) << "],"
            << "[0,0,0," << (int)(PLATFORM_LENGTH * 100) << "],[1200,0,1200," << (int)(PLATFORM_LENGTH * 100) << "]],";
        for (int side = 0; side < 2; ++side) {
            if (side) tf2 << ",";
            tf2 << J(side == 0 ? "side0" : "side1") << ":{";
            for (int mode = 0; mode < 2; ++mode) {
                if (mode) tf2 << ",";
                PlatformMap m2;
                m2.Initialize();
                m2.SetAllDoorCorridors(mode == 0 ? DOOR_CORRIDOR_BLOCKED : DOOR_CORRIDOR_BOARDING);
                tf2 << J(mode == 0 ? "closed" : "open") << ":[";
                bool f = true;
                for (size_t w = 0; w < m2.Walls.size(); ++w) {
                    const WallSegment& ws = m2.Walls[w];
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

        tf2 << "\"doorRuns\":{\"tick\":[";
        for (size_t i = 0; i < tr.doorTick.size(); ++i) { if (i) tf2 << ","; tf2 << tr.doorTick[i]; }
        tf2 << "],\"left\":[";
        for (size_t i = 0; i < tr.doorLeft.size(); ++i) { if (i) tf2 << ","; tf2 << tr.doorLeft[i]; }
        tf2 << "],\"right\":[";
        for (size_t i = 0; i < tr.doorRight.size(); ++i) { if (i) tf2 << ","; tf2 << tr.doorRight[i]; }
        tf2 << "]},\n";

        tf2 << "\"counts\":{\"pool\":[";
        for (size_t i = 0; i < tr.countPool.size(); ++i) { if (i) tf2 << ","; tf2 << tr.countPool[i]; }
        tf2 << "],\"walking\":[";
        for (size_t i = 0; i < tr.countWalking.size(); ++i) { if (i) tf2 << ","; tf2 << tr.countWalking[i]; }
        tf2 << "],\"queued\":[";
        for (size_t i = 0; i < tr.countQueued.size(); ++i) { if (i) tf2 << ","; tf2 << tr.countQueued[i]; }
        tf2 << "],\"leaving\":[";
        for (size_t i = 0; i < tr.countLeaving.size(); ++i) { if (i) tf2 << ","; tf2 << tr.countLeaving[i]; }
        tf2 << "]},\n";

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
