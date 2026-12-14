#ifndef DEBUGLOGGER_H
#define DEBUGLOGGER_H

#include <string>
#include <set>
#include <vector>
#include <sstream>
#include <fstream>
#include <chrono>
#include <ctime>
#include <iomanip>

// ==================== 调试日志系统 ====================

// 获取调试日志缓冲区引用（函数内静态局部变量，避免 C++11 不支持 inline 变量的限制）
inline std::vector<std::string>& GetDebugLogInternal()
{
    static std::vector<std::string> g_DebugLogMessages;
    return g_DebugLogMessages;
}

// 获取调试日志全局开关（函数内静态局部变量，避免 C++11 不支持 inline 变量的限制）
inline bool& GetDebugLogEnabledInternal()
{
    static bool g_DebugLogEnabled = true;
    return g_DebugLogEnabled;
}

// "类别白名单是否已启用"标志（函数内静态局部变量，同上）。
//   **默认 true（默认静默）**：只输出集合内登记的类别；集合为空 = 一条都不输出。
//   只有在 SetAllDebugCategoriesEnabled(...) 之后才回到 false（= 不过滤，按总开关全开）。
// 为什么需要这个标志：只看"集合是否为空"无法区分"根本没配置过"和"把所有分类都关掉了"，
//   后者会被误判成"未指定类别 → 全部输出"（这正是"总开关开 + 所有分类设为 false 仍然巨慢"的原因）。
// 为什么默认静默：总开关的静态默认值是 true，若"未配置类别 ⇒ 全开"，那么**任何没有显式关日志的
//   程序都会全量打日志**（实测 2000 秒 1,967,058 条、耗时 ×6.2）。默认静默后，要日志必须显式登记类别。
inline bool& GetDebugLogFilterConfiguredInternal()
{
    static bool g_DebugLogFilterConfigured = true;
    return g_DebugLogFilterConfigured;
}

// 设置调试日志开关（true=启用，false=禁用）
// 注意：**启用总开关并不会开始输出日志** —— 当前处于"类别白名单"模式（默认），
//       只有用 SetDebugLogCategoryEnabled(类别, true) 登记过的标签才会输出；一个都没登记 = 一条都不输出。
//       需要"全部输出"时用 SetAllDebugCategoriesEnabled(true)（它会退出白名单模式）。
inline void SetDebugLogEnabled(bool enabled)
{
    GetDebugLogEnabledInternal() = enabled;
    if (enabled)
        GetDebugLogFilterConfiguredInternal() = true;
}

// 获取调试日志开关状态
inline bool IsDebugLogEnabled()
{
    return GetDebugLogEnabledInternal();
}

// ==================== 乘客日志开关 ====================

// 获取乘客日志开关（控制报告中的"乘客日志"与"详细乘客日志"部分）
inline bool& GetPassengerLogEnabledInternal()
{
    static bool g_PassengerLogEnabled = true;
    return g_PassengerLogEnabled;
}

// 设置乘客日志开关（true=输出，false=不输出）
inline void SetPassengerLogEnabled(bool enabled)
{
    GetPassengerLogEnabledInternal() = enabled;
}

// 获取乘客日志开关状态
inline bool IsPassengerLogEnabled()
{
    return GetPassengerLogEnabledInternal();
}

// 获取按类别启用的调试日志集合（配合 GetDebugLogFilterConfiguredInternal 使用：
// **白名单已启用时**，集合为空 = 一个都不输出；集合非空 = 只输出集合内的类别）
inline std::set<std::string>& GetEnabledDebugCategoriesInternal()
{
    static std::set<std::string> g_EnabledDebugCategories;
    return g_EnabledDebugCategories;
}

// 启用/禁用某个类别（tag）的调试日志
// 类别即 DebugLog 的第一个参数标签（如"乘客生成"、"分组"、"组状态转移"、"上车处理"等）
// 说明：白名单模式**默认就是开启的**，因此这里只是登记/取消一个类别；未登记的类别一律不输出。
//       "总开关开 + 把所有分类逐个设 false" ⇒ 集合为空 ⇒ 一条都不输出（这正是期望语义）。
inline void SetDebugLogCategoryEnabled(const std::string& category, bool enabled)
{
    GetDebugLogFilterConfiguredInternal() = true;
    auto& cats = GetEnabledDebugCategoriesInternal();
    if (enabled)
        cats.insert(category);
    else
        cats.erase(category);
}

// 启用/禁用全部类别：清空类别集合 + **退出白名单模式**（恢复"按总开关全开/全关"）
inline void SetAllDebugCategoriesEnabled(bool enabled)
{
    GetEnabledDebugCategoriesInternal().clear();
    GetDebugLogFilterConfiguredInternal() = false;
    GetDebugLogEnabledInternal() = enabled;
}

// 判断某个类别是否应输出日志
// 规则（优先级从高到低）：
//   ① 总开关关闭（SetDebugLogEnabled(false)）              -> 全部不输出；
//   ② 白名单模式（默认开启，且未调用过 SetAllDebugCategoriesEnabled）：
//        只输出集合内登记的类别；**集合为空 = 全部不输出**（默认静默，"把所有分类都关掉"也真正生效）；
//   ③ 白名单已退出（调用过 SetAllDebugCategoriesEnabled(...)）-> 不过滤，按总开关全开/全关。
inline bool IsDebugLogCategoryEnabled(const std::string& category)
{
    if (!IsDebugLogEnabled())
        return false; // 总开关关闭：所有调试日志均不输出
    if (!GetDebugLogFilterConfiguredInternal())
        return true;  // 白名单已退出（SetAllDebugCategoriesEnabled）：不过滤（全部输出）
    return GetEnabledDebugCategoriesInternal().find(category) != GetEnabledDebugCategoriesInternal().end();
}

// 获取当前实际时间的格式化字符串 [HH:MM:SS.mmm]（精确至毫秒）
inline std::string GetCurrentRealTimeStr()
{
    auto now = std::chrono::system_clock::now();
    std::time_t nowTimeT = std::chrono::system_clock::to_time_t(now);
    std::tm* nowTM = std::localtime(&nowTimeT);
    auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(now.time_since_epoch()) % 1000;
    char timeStr[16];
    std::strftime(timeStr, sizeof(timeStr), "%H:%M:%S", nowTM);
    std::stringstream ss;
    ss << "[" << timeStr << "." << std::setfill('0') << std::setw(3) << ms.count() << "] ";
    return ss.str();
}

// 统一调试日志输出函数（内部实现，通过 DebugLog 宏调用）
// tag: 日志标签（如 "DEBUG"、"乘客生成"、"仿真" 等）
// message: 日志消息内容
// simTime: 仿真时间（-1 表示未知）
inline void DebugLogInternal(const std::string& tag, const std::string& message, int simTime = -1)
{
    // 按类别过滤（与 DebugLog 宏一致），类别关闭时不输出
    if (!IsDebugLogCategoryEnabled(tag))
    {
        return;
    }

    std::stringstream ss;
    ss << GetCurrentRealTimeStr();
    if (simTime >= 0)
    {
        ss << "[T=" << simTime << "] ";
    }
    else
    {
        ss << "[T=--] ";
    }
    ss << "[" << tag << "] " << message;
    GetDebugLogInternal().push_back(ss.str());
}

// 调试日志宏：类别关闭时不求值参数（性能优化，避免字符串拼接开销）
// 第一个参数为类别标签（如"乘客生成"、"分组"、"组状态转移"等），在 main 中可分别控制
// 参数在类别关闭时惰性求值；类别开启时转发给 DebugLogInternal
#define DebugLog(tag, ...) \
    do { if (IsDebugLogCategoryEnabled(tag)) DebugLogInternal(tag, __VA_ARGS__); } while (0)

// 清空调试日志缓冲区
inline void ClearDebugLog()
{
    GetDebugLogInternal().clear();
}

// 获取调试日志缓冲区引用
inline const std::vector<std::string>& GetDebugLog()
{
    return GetDebugLogInternal();
}

// 输出调试日志到文件流
// 以"调试日志"标题区域格式写入，包含头部分隔线和所有日志条目
// 修复：总开关关闭（SetDebugLogEnabled(false)）或**没有任何日志条目**时不再输出该小节。
//   原来无条件写标题+空内容 → 报告里总会出现一个空的"调试日志"小节（"各小项报告"其中一项）。
//   这里用的是本文件既有函数（IsDebugLogEnabled / GetDebugLog），不新增开关。
inline void OutputDebugLogToFile(std::ofstream& outFile)
{
    const std::vector<std::string>& logs = GetDebugLog();
    if (!IsDebugLogEnabled() || logs.empty())
    {
        return;   // 总开关关闭或无日志：不输出"调试日志"小节
    }
    outFile << "\n\n";
    outFile << "========================================\n";
    outFile << "        调试日志\n";
    outFile << "========================================\n";
    for (size_t i = 0; i < logs.size(); ++i)
    {
        outFile << logs[i] << "\n";
    }
    outFile << "========================================\n";
}

#endif // DEBUGLOGGER_H
