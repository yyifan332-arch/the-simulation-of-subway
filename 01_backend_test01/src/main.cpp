#include "../include/Simulation.h"
#include "../include/Implementation/PassengerGenerationEvents.h"
#include <iostream>
#include <thread>
#include <chrono>
#ifdef _WIN32
#include <windows.h>
#endif

Simulation* g_Simulation = nullptr;

int main()
{
#ifdef _WIN32
    SetConsoleOutputCP(CP_UTF8);
#endif
    Simulation sim(11000, 1000000);   // 仿真秒，步
    g_Simulation = &sim;

    // ==================== 输出控制：只输出"总报告" ====================
    // 目标：控制台与报告文件里**只有总报告**（基本参数 / 乘客统计 / 时间统计 / 事件统计），
    //       不输出乘客日志、事件日志、调试日志等各小项报告。
    // DebugLogger.h 的开关语义（本轮已改，避免"忘了关日志"导致巨慢）：
    //   ① **默认静默**：白名单模式默认开启且集合为空 ⇒ 一条调试日志都不写（无需再显式关总开关）；
    //   ② 要看某一类：`SetDebugLogEnabled(true)` + `SetDebugLogCategoryEnabled("类别", true)`；
    //      总开关本身不开日志，必须登记类别；把类别逐个设 false ⇒ 集合空 ⇒ 仍然静默；
    //   ③ 要"全部输出"（调试用，慎用）：`SetAllDebugCategoriesEnabled(true)`（会退出白名单模式）；
    //   ④ 乘客日志关闭 → 报告里不写"乘客日志"小节；
    //   ⑤ 报告文件用 OutputToFile(path, false) → 不写"事件日志 / 调试日志"小节。
    //
    // 实测（2000 秒仿真）：默认静默 ≈ 1.1 s；误开全量日志 ≈ 7.1 s / 197 万条 —— 所以默认必须静默。

    // SetDebugLogEnabled(true);       // ① 调试日志总开关
    SetPassengerLogEnabled(false);   // ④ 乘客日志开关

    // SetDebugLogCategoryEnabled("错误", true);          // 错误（各环节查找失败：实体/组/列车不存在等，受总开关控制）
    // SetDebugLogCategoryEnabled("乘客生成", true);      // 乘客生成
    // SetDebugLogCategoryEnabled("事件2", true);          // 进站处理（事件2）
    // SetDebugLogCategoryEnabled("状态转移开始", true); // 乘客状态转移开始
    // SetDebugLogCategoryEnabled("状态转移结束", true); // 乘客状态转移结束
    // SetDebugLogCategoryEnabled("上车处理", true);    // 上车（事件19）
    // SetDebugLogCategoryEnabled("下车处理", true);    // 下车（事件26）
    // SetDebugLogCategoryEnabled("离站处理", true);    // 离站（事件33）
    // SetDebugLogCategoryEnabled("站台社会力", true);   // 站台运动（社会力模型 + 连续坐标地图）
    // SetDebugLogCategoryEnabled("站台绘制", true);     // 站台平面图（每个仿真刻末）
    // sim.SetDebugDrawStations(std::vector<int>{5});    // 指定绘制的站台（Initialize 后调用）
    // SetDebugLogCategoryEnabled("事件日志", true);     // 事件日志

    sim.Initialize();

    // ==================== 分组开关（快捷打开/关闭）====================
    // GROUP_MODE_BY_SEGMENT = 开启分组；GROUP_MODE_NONE = 关闭分组（等同原单乘客逻辑）
    // 在 Initialize 之后调用，覆盖构造默认值（构造默认 GROUP_MODE_BY_SEGMENT）
    // sim.SetGroupMode(GROUP_MODE_NONE);      // 关闭分组（等同单乘客逻辑）

    // 设置乘客出行计划表文件路径（在仿真启动前调用）
    // 可指向任意 CSV 文件，格式：ArrivalTime,StartStationID,DestinationStationID,MaxWaitTime
    SetPassengerSchedulePath("C://Users/31149/Desktop/project/test01/passenger_schedule.csv");

    // 启动仿真（在后台线程中运行）
    sim.Start();

    // 等待仿真完成
    sim.WaitForCompletion();

    // ==================== 只输出总报告到文件（终端不输出报告）====================
    // 第二个参数 false = 只写总报告（基本参数/乘客统计/时间统计/事件统计），
    // 不写乘客日志、事件日志、调试日志等各小项报告；终端不打印报告。
    sim.OutputToFile("C://Users/31149/Desktop/project/test01/output/simulation_report.txt", false);

    return 0;
}
