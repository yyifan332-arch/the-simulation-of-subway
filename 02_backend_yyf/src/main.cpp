#include "../include/Simulation.h"
#include "../include/Implementation/PassengerGenerationEvents.h"
#include <cstdlib>
#include <iostream>
#include <string>
#include <thread>
#include <chrono>
#ifdef _WIN32
#include <windows.h>
#endif

Simulation* g_Simulation = nullptr;

int main(int argc, char* argv[])
{
#ifdef _WIN32
    SetConsoleOutputCP(CP_UTF8);
#endif

    std::string configPath;
    std::string timetablePath;
    int duration = 11000;
    int maxSteps = 1000000;
    bool debugRequested = false;
    for (int i = 1; i < argc; ++i)
    {
        const std::string arg = argv[i];
        if (arg == "--config" && i + 1 < argc) configPath = argv[++i];
        else if (arg == "--timetable" && i + 1 < argc) timetablePath = argv[++i];
        else if (arg == "--duration" && i + 1 < argc) duration = std::atoi(argv[++i]);
        else if (arg == "--steps" && i + 1 < argc) maxSteps = std::atoi(argv[++i]);
        else if (arg == "--debug") debugRequested = true;
    }
    if (duration <= 0 || maxSteps <= 0)
    {
        std::cerr << "duration and steps must be positive" << std::endl;
        return 1;
    }

    WuDRConfig config;
    BuildDefaultWuDRConfig(config);
    std::string configError;
    if (!configPath.empty()
        && !LoadWuDRConfigFile(configPath, config, configError))
    {
        std::cerr << configError << std::endl;
        return 1;
    }
    if (!timetablePath.empty())
    {
        config.ScheduleMode = TRAIN_SCHEDULE_TIMETABLE;
        config.ScheduleFilePath = timetablePath;
    }

    Simulation sim(duration, maxSteps);   // 仿真秒，步
    g_Simulation = &sim;

    // ==================== 输出控制 ====================

    SetDebugLogEnabled(true);       // 调试日志总开关
    SetPassengerLogEnabled(false);   // 乘客日志开关

     //SetDebugLogCategoryEnabled("错误", true);          // 错误（各环节查找失败：实体/列车不存在等，受总开关控制）
     //SetDebugLogCategoryEnabled("乘客生成", true);      // 乘客生成
     //SetDebugLogCategoryEnabled("事件2", true);          // 进站处理（事件2）
     //SetDebugLogCategoryEnabled("状态转移开始", true); // 乘客状态转移开始
     //SetDebugLogCategoryEnabled("状态转移结束", true); // 乘客状态转移结束
     //SetDebugLogCategoryEnabled("上车处理", true);    // 上车（事件19）
     //SetDebugLogCategoryEnabled("下车处理", true);    // 下车（事件26）
     //SetDebugLogCategoryEnabled("离站处理", true);    // 离站（事件33）
     //SetDebugLogCategoryEnabled("站台社会力", true);   // 站台运动（社会力模型 + 连续坐标地图）
     //SetDebugLogCategoryEnabled("站台绘制", true);     // 站台平面图（每个仿真刻末）
     //sim.SetDebugDrawStations(std::vector<int>{5});    // 指定绘制的站台（Initialize 后调用）
     //SetDebugLogCategoryEnabled("事件日志", true);     // 事件日志

    // ==================== 新增功能固定开关 ====================
    // 默认关闭：开启后 11000 s 会写出 100 MB+ 的调试区（实测 125 MB），
    // 只适合定点排查。命令行加 --debug 打开。
    const bool enableTrainStationDebug = debugRequested;
    SetDebugLogEnabled(enableTrainStationDebug);
    if (enableTrainStationDebug)
    {
        SetDebugLogCategoryEnabled("列车初始化", true);
        SetDebugLogCategoryEnabled("列车到发", true);
        SetDebugLogCategoryEnabled("列车资源", true);
        SetDebugLogCategoryEnabled("折返换乘", true);
        SetDebugLogCategoryEnabled("跳站影响", true);
        SetDebugLogCategoryEnabled("列车停站", true);
        SetDebugLogCategoryEnabled("等待超时", true);
        SetDebugLogCategoryEnabled("列车异常", true);
        SetDebugLogCategoryEnabled("站台社会力", true);
        SetDebugLogCategoryEnabled("状态转移开始", true);
        SetDebugLogCategoryEnabled("状态转移结束", true);
        SetDebugLogCategoryEnabled("上车处理", true);
        SetDebugLogCategoryEnabled("下车处理", true);
        SetDebugLogCategoryEnabled("离站处理", true);
        SetDebugLogCategoryEnabled("异常事件", true);
        SetDebugLogCategoryEnabled("事件队列", true);
        SetDebugLogCategoryEnabled("错误", true);
    }

    if (!sim.Initialize(config, configError))
    {
        std::cerr << configError << std::endl;
        return 1;
    }

    // 设置乘客出行计划表文件路径（在仿真启动前调用）
    // 可指向任意 CSV 文件，格式：ArrivalTime,StartStationID,DestinationStationID,MaxWaitTime
    SetPassengerSchedulePath("C://Users/31149/Desktop/project/test01/passenger_schedule.csv");
    SetPassengerSchedulePath("passenger_schedule.csv");

    // 启动仿真（在后台线程中运行）
    sim.Start();

    // 等待仿真完成
    sim.WaitForCompletion();

    // ==================== 只输出总报告到文件（终端不输出报告）====================
    // 第二个参数 false = 只写总报告（基本参数/乘客统计/时间统计/事件统计），
    // 不写乘客日志、事件日志、调试日志等各小项报告；终端不打印报告。
    const bool legacyOutputPathUsable = false;
    if (legacyOutputPathUsable)
    sim.OutputToFile("C://Users/31149/Desktop/project/test01/output/simulation_report.txt", false);
    sim.OutputToFile("output/simulation_report.txt", false);
    if (enableTrainStationDebug)
        sim.OutputToFile("output/simulation_report.txt", true);

    return 0;
}
