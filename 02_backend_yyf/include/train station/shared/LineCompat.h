#ifndef LINECOMPAT_H
#define LINECOMPAT_H

#include "Line.h"

// ==================== TrainModel.h 线路常量/自由函数迁移兼容层 ====================
// 背景：现有 TrainModel(2).h 里定义了 LINE_STATION_COUNT / GetFirstStation / GetNextStationID /
//       GetTrainArrivalTime 等"线路级"符号（见该文件第 18~46 行）。按分工，这些符号归 **Line**；
//       迁移步骤（对应《单线轨道交通系统运行逻辑》§8"对接清单"）：
//         1) 删除 TrainModel(2).h 中上述线路级常量与自由函数（保留 TRAIN_CAPACITY_DEFAULT 等列车侧常量）；
//         2) TrainModel.h 顶部 #include "LineCompat.h"；
//         3) 仿真初始化时调用 SetGlobalLine(&sim.TheLine)（或 WuDRConfig 的加载函数，
//            其内部已调用 SetGlobalLine）；
//         4) 迁移完成后可删除 TrainModel.h 中的同名定义，避免重复定义。
//       ⚠️ 未完成第 1 步前，**不要同时包含本文件与 TrainModel.h**（同名符号会重复定义）。

// 线路对象登记（头文件内联函数静态量，多翻译单元共享同一实例，避免全局变量 ODR 问题）
inline Line*& GlobalLineRef()
{
    static Line* line = nullptr;
    return line;
}

inline void SetGlobalLine(Line* line) { GlobalLineRef() = line; }
inline Line* GetGlobalLine() { return GlobalLineRef(); }

// ==================== 兼容常量（仅独立编译时提供）====================
// 说明：为避免与 TrainModel.h 的同名常量冲突，常量默认**不定义**；
//       需要在未迁移 TrainModel.h 的情况下单独编译本文件时，定义宏 LINE_COMPAT_STANDALONE 即可。
#ifdef LINE_COMPAT_STANDALONE
const int LINE_STATION_COUNT = LINE_DEFAULT_STATION_COUNT;  // 线路车站数
const int TRAIN_SERVICE_INTERVAL = 200;                     // 发车间隔（秒）
const int TRAIN_STOP_TIME = 30;                             // 到站停留（秒）
const int TRAIN_SECTION_TIME = 100;                         // 站间行程（秒）
#endif

const int LINE_COMPAT_SECTION_TIME = 100;   // 兼容层默认站间行程（秒），线路未登记区间时可覆盖

// ==================== 兼容自由函数 ====================
// 方向首站：上行=站1，下行=站N
inline int GetFirstStation(int direction)
{
    Line* line = GetGlobalLine();
    if (line != nullptr && line->GetStationCount() > 0) return line->GetFirstStationID(direction);
    return (direction > 0) ? 1 : LINE_DEFAULT_STATION_COUNT;
}

// 下一站（超出终点返回 -1）：优先走 Line 拓扑，未登记线路时退化为"按站号加减"
inline int GetNextStationID(int direction, int stationID)
{
    Line* line = GetGlobalLine();
    if (line != nullptr && line->GetStationCount() > 0)
        return line->GetNextStationID(direction, stationID);

    int next = stationID + ((direction > 0) ? 1 : -1);
    if (next < 1 || next > LINE_DEFAULT_STATION_COUNT) return -1;
    return next;
}

// 到站时刻：班次 i（i=0,1,2,...）在方向首站到站 = interval*i；
// 沿方向第 k 站（k=0 为首站）到站 = interval*i + (站间行程 + 前站停留)*k
inline int GetTrainArrivalTime(int direction, int serviceIndex, int stationIndex)
{
    (void)direction;
    Line* line = GetGlobalLine();
    int interval = (line != nullptr) ? line->PeakHeadway : 200;
    int stopTime = (line != nullptr) ? line->DefaultStopTime : 30;
    return interval * serviceIndex + (LINE_COMPAT_SECTION_TIME + stopTime) * stationIndex;
}

// 线路区间标准运行时分（优先读区间对象的满载标准运行时分，缺省用兼容常量）
inline int GetSectionRunTime(int fieldID)
{
    Line* line = GetGlobalLine();
    if (line == nullptr) return LINE_COMPAT_SECTION_TIME;
    IField* field = line->GetField(fieldID);
    if (field == nullptr) return LINE_COMPAT_SECTION_TIME;
    return field->GetFullRunTime();
}

#endif // LINECOMPAT_H
