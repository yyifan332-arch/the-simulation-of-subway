#include "../include/Simulation.h"
#include "../include/Implementation/PassengerGenerationEvents.h"
#include <iostream>
#include <string>
#include <thread>
#include <chrono>
#ifdef _WIN32
#include <windows.h>
#endif

// ==================== 唯一启动入口 ====================
// 所有外部输入/时间/输出配置都在本文件调整；Simulation 内部不再提供默认文件路径。
// 文件路径使用绝对路径（与最初可用的写法一致），不依赖当前工作目录。
//
// 配置分区：
//   ---- 仿真时间 ----      仿真总时长、最大步数
//   ---- 文件导入 ----      线路/站台、时刻表、乘客计划、是否回退默认模型
//   ---- 输出与调试 ----    报告、运行图、车底运用表、列车位置、实时位置流、人工命令
//   ---- 站台运动 ----      仅 kSfStations 启用社会力，其余站台走非 SF 定时转移

Simulation* g_Simulation = nullptr;

namespace {

// ---- 仿真时间 ----
const int kSimulationTime = 11000;      // 仿真时长（秒）
const int kMaxSteps = 1000000;          // 最大迭代步数（防止异常死循环）

// ---- 文件导入（绝对路径） ----
// kUseDefaultTimetable=false：按下面两个 CSV 导入线路/站台与时刻表；
// true：忽略 CSV，使用内置 20 站/200s/30s/100s 默认模型（用于基线回归）。
// 文件缺失或格式错误时，Simulation 也会自动回退到内置默认模型。
const bool kUseDefaultTimetable = false; // true = 忽略 CSV，使用内置 20 站默认时刻表
const char* kLineFile = "C:/Users/31149/Desktop/project/test01/test_data/line_test_20.csv";
const char* kTimetableFile = "C:/Users/31149/Desktop/project/test01/test_data/timetable_test_20.csv";
const char* kPassengerFile = "C:/Users/31149/Desktop/project/test01/test_data/passenger_schedule.csv";

// ---- 输出与调试（绝对路径） ----
// 报告：乘客/列车/事件统计；运行图：计划/实际到发；车底运用表：车底-车次；
// 位置快照：结束时刻列车位置；实时位置流：每 10s 追加全部在线列车。
const char* kOutputFile = "C:/Users/31149/Desktop/project/test01/output/simulation_report.txt";
const char* kRunGraphFile = "C:/Users/31149/Desktop/project/test01/output/train_run_graph.csv";
const char* kTrainSetFile = "C:/Users/31149/Desktop/project/test01/output/train_set_usage.csv";
const char* kTrainPositionFile = "C:/Users/31149/Desktop/project/test01/output/train_positions.csv";
const char* kTrainLiveFile = "C:/Users/31149/Desktop/project/test01/output/train_positions_live.csv";
const char* kManualCommandsFile = "C:/Users/31149/Desktop/project/test01/test_data/manual_commands.csv";

// ---- 站台运动：仅这些站台启用社会力（SF），其余走非 SF 定时转移 ----
// 5、12 为客流量较大的两个站台；SF 站台做连续坐标社会力运动，非 SF 站台用固定时间转移。
const int kSfStations[] = {5, 12};   // 客流量较大的两个站台
const int kSfStationCount = (int)(sizeof(kSfStations) / sizeof(kSfStations[0]));

} // namespace

int main()
{
#ifdef _WIN32
    SetConsoleOutputCP(CP_UTF8);
#endif

    std::cout << "报告文件: " << kOutputFile << std::endl;

    Simulation sim(kSimulationTime, kMaxSteps);
    g_Simulation = &sim;


    // ==================== 输出控制 ====================
    bool kDebug = true;
    if(kDebug)
    {
        // ---- 手动调试开关 ----
        // 需要单项调试时取消对应注释
        SetDebugLogEnabled(true);       // 调试日志总开关
        //
        // ---- 列车/车底 ----
        SetDebugLogCategoryEnabled("列车导入", true);       // 时刻表/线路导入
        SetDebugLogCategoryEnabled("列车运行", true);       // 列车到站/离站
        SetDebugLogCategoryEnabled("列车停站", true);       // 计划/实际停站（固定）
        SetDebugLogCategoryEnabled("车底", true);           // 车底-车次绑定/状态
        SetDebugLogCategoryEnabled("折返", true);           // 终到清客/折返等待
        SetDebugLogCategoryEnabled("折返线", true);         // 折返线编号
        SetDebugLogCategoryEnabled("区间", true);           // 区间计划/实际时分
        SetDebugLogCategoryEnabled("告警", true);           // 区间占用/停站超时告警
        SetDebugLogCategoryEnabled("股道", true);           // 站台/股道
        SetDebugLogCategoryEnabled("车型", true);           // 车型/编组/定员/速度
        SetDebugLogCategoryEnabled("始发", true);           // 始发提前上客
        SetDebugLogCategoryEnabled("通过", true);           // 通过不停车
        SetDebugLogCategoryEnabled("出入段", true);         // 出段/回段状态
        SetDebugLogCategoryEnabled("故障", true);           // 人工故障清客
        SetDebugLogCategoryEnabled("列车位置", true);       // 实时位置/区间/进度/ETA
        //
        // ---- 站台/SF 乘客 ----
        SetDebugLogCategoryEnabled("状态转移", true);       // SF 乘客状态转移（2→3/3→4/4→5/13→7/4→3）
        // SetDebugLogCategoryEnabled("站台乘客", true);       // 入池/2→3/3→4/4→5/取消预约
        // SetDebugLogCategoryEnabled("站台社会力", true);     // 池人数/状态分布/门洞状态
        // SetDebugLogCategoryEnabled("站台绘制", true);       // 站台平面图（每仿真刻末）
        // sim.SetDebugDrawStations(std::vector<int>{5});      // 指定绘制的站台（Initialize 后调用）
        //
        // ---- 乘客/事件 ----
        SetDebugLogCategoryEnabled("乘客生成", true);       // 乘客生成
        SetDebugLogCategoryEnabled("事件2", true);          // 进站处理
        SetDebugLogCategoryEnabled("状态转移开始", true);   // 状态转移开始(无SF)
        SetDebugLogCategoryEnabled("状态转移结束", true);   // 状态转移结束(无SF)
        SetDebugLogCategoryEnabled("上车处理", true);       // 上车（事件19）
        SetDebugLogCategoryEnabled("下车处理", true);       // 下车（事件26）
        SetDebugLogCategoryEnabled("离站处理", true);       // 离站（事件33）
        // SetDebugLogCategoryEnabled("事件日志", true);       // 事件日志
        SetDebugLogCategoryEnabled("错误", true);           // 错误（查找失败等）
    }


    // ==================== 列车数据 ====================
    // 文件导入/时间设定只在此处决定；文件缺失或格式错误时 Simulation 回退内置默认时刻表。
    if (kUseDefaultTimetable)
        sim.ForceDefaultTrainTimetable();
    else
        sim.SetTrainDataPaths(kLineFile, kTimetableFile);

    // 乘客出行计划表：ArrivalTime,StartStationID,DestinationStationID,MaxWaitTime,MaxTransferCount
    SetPassengerSchedulePath(kPassengerFile);

    // 初始化：重置状态、加载线路/站台/时刻表、建立车底与车次、预置列车到发事件；
    // 导入失败时在此回退内置默认时刻表，保证后续运行不中断。
    sim.Initialize();

    // Step 6：人工命令（HOLD 等）；无文件时按无命令运行
    std::cout << "人工命令: " << sim.LoadManualCommands(kManualCommandsFile) << " 条" << std::endl;
    sim.SetTrainPositionLivePath(kTrainLiveFile);

    // 仅 kSfStations 启用社会力；其余站台使用非 SF 定时转移（固定时间，不做空间运动）
    for (int st = 1; st <= sim.LineStationCount(); ++st)
        sim.SetStationMovementEnabled(st, false);
    for (int i = 0; i < kSfStationCount; ++i)
        sim.SetStationMovementEnabled(kSfStations[i], true);

    std::cout << "SF 站台: ";
    for (int i = 0; i < kSfStationCount; ++i)
        std::cout << (i == 0 ? "" : ", ") << kSfStations[i];
    std::cout << "（其余站台非 SF）" << std::endl;

    std::cout << "列车数据: "
              << (sim.TrainData.Loaded
                    ? ("导入 " + std::to_string(sim.TrainData.Services.size()) + " 车次 / " +
                       std::to_string(sim.TrainData.StationCount) + " 站台 / " +
                       std::to_string(sim.TrainSets.size()) + " 车底")
                    : std::string("内置默认（20 站 / 200s / 30s / 100s）"))
              << std::endl;

    // 启动仿真（后台线程）；WaitForCompletion 等待线程结束并计算统计。
    // 实时位置流在 Start() 中写表头，运行中每 10s 追加。
    sim.Start();
    sim.WaitForCompletion();

    // 只写总报告（kDebug=true 时附调试日志）；以下 CSV 均为旁路输出，不影响仿真结果。
    sim.OutputToFile(kOutputFile, kDebug);
    // Step 4：计划/实际运行图 CSV
    sim.OutputTrainRunGraph(kRunGraphFile);
    // Step 7：车底运用表 + 列车位置快照
    sim.OutputTrainSetUsage(kTrainSetFile);
    sim.OutputTrainPositions(kTrainPositionFile);
    std::cout << "运行图文件: " << kRunGraphFile << std::endl;
    std::cout << "车底运用表: " << kTrainSetFile << std::endl;
    std::cout << "列车位置表: " << kTrainPositionFile << std::endl;
    std::cout << "实时位置流: " << kTrainLiveFile << std::endl;
    return 0;
}
