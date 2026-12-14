#ifndef STATETRANSITIONEVENTS_H
#define STATETRANSITIONEVENTS_H

#include "../Common/Common.h"
#include "../Common/EventNode.h"
#include "../Common/Passenger.h"
#include "../Simulation.h"
#include <string>

// 声明全局仿真指针（需在 main.cpp 中定义）
extern Simulation* g_Simulation;

// 前置声明：为指定站台触发上车处理事件（事件19，BoardingProcessing）
// 实现在 BoardingAlightingEvents.h 中；**非 SF 站台只由下车处理（事件26）调用**，
// atTime = 该车门下车列表空 + 下车耗时（无下客则该门为当前时刻）。
// trainID：在站列车ID（-1=自动查找当前在站的列车，无则返回）；atTime：事件19 的计划时刻（-1=当前时刻）。
inline void TriggerBoardingForStation(int currentTime, Simulation& sim, int stationID,
                                      int trainID = -1, int atTime = -1);

// 前置声明：为指定站台触发下车处理事件（事件26，AlightingProcessing）
// 实现在 BoardingAlightingEvents.h 中；由列车到站事件（TrainArrive）提取本列车下车站记录后调用。
inline void TriggerAlightingForStation(int currentTime, Simulation& sim, int stationID, int trainID = -1);

// 前置声明：为指定站台触发离站处理事件（事件33，LeaveStationProcessing）
// 实现在 LeaveStationEvents.h 中，由 StateTransitionEnd 在乘客下车完成加入离站队列时调用，
// 仿照下车流程"上车完成加入下车队列后触发事件26"的方式。
inline void TriggerLeaveStationForStation(int currentTime, Simulation& sim, int stationID);

// 前置声明：调度离站完成转移（PS_LEAVING -> PS_DEPARTED）
// 实现在 StateTransitionEvents.h 末尾（StateTransitionBegin 定义之后），
// 由 StateTransitionEnd 在离站开始（PS_WAITING_LEAVING -> PS_LEAVING）时调用。
inline void ScheduleLeaveStationCompletion(int currentTime, Simulation& sim, int passengerID);
// 前置声明：为非 SF 站台调度一次持续型状态转移（实现在本文件末尾，StateTransitionBegin 定义之后）
inline void ScheduleNonSFTransition(Simulation& sim, Passenger& p, PassengerStatus from, PassengerStatus to);

// 前置声明：乘客进入站台，由 Boids 模拟向候车区/出站口运动
// 实现在 BoidsMovement.h 中（原 CellularAutomaton.h 已并入），由 StateTransitionEnd 在进站/下车完成时调用，
// 替代站台中 -> 上车等待队列中、站台中 -> 离站队列中的零耗时转移。
// targetType: 0=候车区（上车目标），1=出站口（离站目标）
inline void AddPassengerToPlatform(int currentTime, Simulation& sim, Passenger& passenger, int targetType,
                                   bool fromAlightZone = false);

// ==================== 辅助函数：根据状态转移计算持续时间 ====================

// 根据当前状态和下一状态计算状态转移的持续时间（秒）
// entityType: 实体类型（乘客组已移除，恒为 0）
// currentStatus: 当前状态值（PassengerStatus）
// nextStatus: 下一状态值
// 返回值：持续时间（秒），若无法识别则返回0
inline int CalculateTransitionDuration(int entityType, int currentStatus, int nextStatus)
{
    if (entityType == 0) // 乘客
    {
        PassengerStatus cur = static_cast<PassengerStatus>(currentStatus);
        PassengerStatus next = static_cast<PassengerStatus>(nextStatus);

        // 乘客状态转移持续时间
        if (cur == PS_GENERATED && next == PS_ENTERING)
            return DEFAULT_ENTER_PLATFORM_TIME; // 进入站台
        else if (cur == PS_ENTERING && next == PS_WAITING)
            return 0; // 瞬时（进站完成）
        else if (cur == PS_WAITING && next == PS_WAITING_BOARDING)
            return 0; // 瞬时（进入上车等待队列）
        /*待确认*/
        else if (cur == PS_WAITING_BOARDING && next == PS_BOARDING)
            return DEFAULT_BOARD_TIME; // 上车
        else if (cur == PS_BOARDING && next == PS_IN_TRANSIT)
            return 0; // 瞬时（上车完成）
        /*待确认*/
        else if (cur == PS_IN_TRANSIT && next == PS_ALIGHTING)
            return DEFAULT_ALIGHT_TIME; // 下车
        else if (cur == PS_ALIGHTING && next == PS_TO_LEAVING)
            return 0; // 瞬时（下车完成，前往离站中）
        else if (cur == PS_TO_LEAVING && next == PS_WAITING_LEAVING)
            return 0; // 瞬时（到达出站区，进入离站队列）
        else if (cur == PS_WAITING_LEAVING && next == PS_LEAVING)
            return DEFAULT_LEAVE_STATION_TIME; // 离站：通过出站闸机耗时（仿进站闸机）
        else if (cur == PS_LEAVING && next == PS_DEPARTED)
            return 0; // 瞬时（离站完成）
        else if (cur == PS_WAITING && next == PS_ABANDONED)
            return 0; // 瞬时（弃乘）
        else if (cur == PS_GENERATED && next == PS_OFFLINE_CLEARED)
            return 0; // 瞬时（掉线清退）
    }

    // 默认：无法识别的转移，返回0
    return 0;
}

// ==================== 每状态转移独立的时长函数（方案 v2） ====================
// 设计：**一个状态转移一个独立函数**，各自返回该转移的持续时间（秒），互相不影响、可单独改；
//   再由 FindDurationRule() 按 (from,to) 派发（事件44 未显式给 Duration 时使用）。
// stationID 用于区分离散模式：
//   SF 站台（UsesStationMovement=true）：空间移动由社会力层负责，站台内转移时长=0（运动层判达即迁移）；
//   非 SF 站台：没有空间运动，用固定时间代替行走过程（NON_SF_WALK_*_TIME）。
// 注：44 只接受 duration>0；返回 0 的转移都是"瞬时转移"，在调用处内联完成，不创建 44。

// 0→1 已生成 → 进站中（过进站闸机）
inline int Duration_Generated_Entering(const Simulation&, int)
{
    return DEFAULT_ENTER_PLATFORM_TIME;
}

// 1→2 进站中 → 前往候车中（进站完成，瞬时）
inline int Duration_Entering_Waiting(const Simulation&, int)
{
    return 0;
}

// 2→3 前往候车中 → 上车等待队列中（走到车门候车队列）
inline int Duration_Waiting_WaitingBoarding(const Simulation& sim, int stationID)
{
    if (stationID >= 0 && !sim.UsesStationMovement(stationID))
        return NON_SF_WALK_TO_DOOR_TIME;   // 非 SF：固定步行时间（暂定 20s）
    return 0;                               // SF：由运动层判达，瞬时迁移
}

// 3→4 上车等待队列中 → 上车中（在车门上车）
inline int Duration_WaitingBoarding_Boarding(const Simulation&, int)
{
    return DEFAULT_BOARD_TIME;
}

// 4→5 上车中 → 列车中（上车完成，瞬时）
inline int Duration_Boarding_InTransit(const Simulation&, int)
{
    return 0;
}

// 5→6 列车中 → 下车中（在车门下车）
inline int Duration_InTransit_Alighting(const Simulation&, int)
{
    return DEFAULT_ALIGHT_TIME;
}

// 6→7 下车中 → 前往离站中（下车完成，瞬时）
inline int Duration_Alighting_ToLeaving(const Simulation&, int)
{
    return 0;
}

// 13→7 前往离站中 → 离站队列中（走到出站口）
inline int Duration_ToLeaving_WaitingLeaving(const Simulation& sim, int stationID)
{
    if (stationID >= 0 && !sim.UsesStationMovement(stationID))
        return NON_SF_WALK_TO_EXIT_TIME;   // 非 SF：固定步行时间（暂定 20s）
    return 0;                               // SF：由运动层判达，瞬时迁移
}

// 7→8 离站队列中 → 离站中（过出站闸机）
inline int Duration_WaitingLeaving_Leaving(const Simulation&, int)
{
    return DEFAULT_LEAVE_STATION_TIME;
}

// 8→9 离站中 → 已离站（离站完成，瞬时）
inline int Duration_Leaving_Departed(const Simulation&, int)
{
    return 0;
}

// 转移 → 时长函数 派发表（保持"每转移独立函数"，同时供事件44 统一查表）
struct TransitionDurationRule
{
    int from;
    int to;
    int (*fn)(const Simulation&, int);
};

inline const TransitionDurationRule* FindDurationRule(int from, int to)
{
    static const TransitionDurationRule rules[] = {
        { PS_GENERATED,        PS_ENTERING,         &Duration_Generated_Entering },
        { PS_ENTERING,         PS_WAITING,          &Duration_Entering_Waiting },
        { PS_WAITING,          PS_WAITING_BOARDING, &Duration_Waiting_WaitingBoarding },
        { PS_WAITING_BOARDING, PS_BOARDING,         &Duration_WaitingBoarding_Boarding },
        { PS_BOARDING,         PS_IN_TRANSIT,       &Duration_Boarding_InTransit },
        { PS_IN_TRANSIT,       PS_ALIGHTING,        &Duration_InTransit_Alighting },
        { PS_ALIGHTING,        PS_TO_LEAVING,       &Duration_Alighting_ToLeaving },
        { PS_TO_LEAVING,       PS_WAITING_LEAVING,  &Duration_ToLeaving_WaitingLeaving },
        { PS_WAITING_LEAVING,  PS_LEAVING,          &Duration_WaitingLeaving_Leaving },
        { PS_LEAVING,          PS_DEPARTED,         &Duration_Leaving_Departed }
    };
    const int n = (int)(sizeof(rules) / sizeof(rules[0]));
    for (int i = 0; i < n; ++i)
        if (rules[i].from == from && rules[i].to == to) return &rules[i];
    return nullptr;
}

// 取某转移的时长：优先用派发表；无规则时退回旧的 CalculateTransitionDuration（保持兼容）
inline int GetTransitionDuration(const Simulation& sim, int entityType, int stationID,
                                 int from, int to)
{
    const TransitionDurationRule* rule = FindDurationRule(from, to);
    if (rule != nullptr) return rule->fn(sim, stationID);
    return CalculateTransitionDuration(entityType, from, to);
}

// ==================== 非 SF 站台辅助函数（方案 v2） ====================

// 非 SF 站台选车门：当前口径 = 该方向 8 个车门中**排队人数最少**的车门
//   side = (目的地 > 当前站) ? 0 : 1（与 SF 侧别口径一致）
//   队列长度取 sim.WaitingQueue(站台, 门槽).size()；并列时从乘客ID推定的门序开始
//   顺时针找第一个最少者（结果确定、可复现、不随负载抖动）
inline int ChooseDoorForNonSF(Simulation& sim, const Passenger& p)
{
    const int side = (p.DestinationStationID > p.CurrentStationID) ? 0 : 1;
    const int startK = DoorIndexOfPassenger(p.PassengerID) % PLATFORM_DOOR_COUNT;
    int bestK = startK;
    int bestLen = -1;
    for (int off = 0; off < PLATFORM_DOOR_COUNT; ++off)
    {
        const int k = (startK + off) % PLATFORM_DOOR_COUNT;
        const int len = (int)sim.WaitingQueue(p.CurrentStationID, MakeDoorSlot(side, k)).size();
        if (bestLen < 0 || len < bestLen) { bestLen = len; bestK = k; }
    }
    return MakeDoorSlot(side, bestK);
}

// 获取中间态对应的最终态（零耗时转移的目标状态）
// 状态转移分两步：先转移到中间态（如进站 PS_ENTERING），再零耗时推进到最终态：
//   进站完成：PS_ENTERING -> PS_WAITING（前往候车中）
//   上车完成：PS_BOARDING -> PS_IN_TRANSIT（列车中）
//   下车完成：PS_ALIGHTING -> PS_TO_LEAVING（前往离站中）
// 注：进站/下车完成后乘客会立即加入候车队列/离站队列，
//     状态随即推进为 PS_WAITING_BOARDING（上车等待队列中）/ PS_WAITING_LEAVING（离站队列中），
//     该推进在 StateTransitionEnd::Execute() 中直接完成，无需额外的状态转移事件。
inline PassengerStatus GetFinalPassengerStatus(PassengerStatus mid)
{
    switch (mid)
    {
        case PS_ENTERING: return PS_WAITING;      // 进站完成 -> 前往候车中
        case PS_BOARDING: return PS_IN_TRANSIT;   // 上车完成 -> 列车中
        case PS_ALIGHTING: return PS_TO_LEAVING;  // 下车完成 -> 前往离站中
        default: return mid;                      // 其余状态无需推进
    }
}

// 获取状态名称（用于日志输出）
inline std::string GetStatusName(int entityType, int status)
{
    if (entityType == 0) // 乘客
    {
        switch (static_cast<PassengerStatus>(status))
        {
            case PS_GENERATED: return "已生成";
            case PS_ENTERING: return "进站中";
            case PS_WAITING: return "前往候车中";
            case PS_WAITING_BOARDING: return "上车等待队列中";
            case PS_BOARDING: return "上车中";
            case PS_IN_TRANSIT: return "列车中";
            case PS_ALIGHTING: return "下车中";
            case PS_WAITING_LEAVING: return "离站队列中";
            case PS_LEAVING: return "离站中";
            case PS_DEPARTED: return "已离站";
            case PS_ABANDONED: return "弃乘";
            case PS_OFFLINE_CLEARED: return "掉线清退";
            case PS_EVACUATED: return "已疏散";
            case PS_TO_LEAVING: return "前往离站中";
            default: return "未知";
        }
    }
    return "未知";
}

// ==================== 状态转移条件更新声明 ====================

// 计算状态转移事件（事件44/45）的条件更新量，并在**入队前**填充到事件中，
// 供 ConditionTimelineManager 记录条件占用时刻表（AssignTimeStamp 的冲突检查依据）。
//
// 语义约定：
//   isBegin=true （StateTransitionBegin，执行于开始时间戳 T）：
//     - 占用侧（occupy）变化量必然发生在自己的时间戳；
//     - 若为瞬时转移（duration <= 0，结束逻辑在同一时间戳内联执行），
//       释放侧（release）变化量也与占用同时间戳，净变化合并到 BEGIN 事件；
//   isBegin=false（StateTransitionEnd，仅非瞬时转移创建，执行于 T + duration）：
//     - 释放侧（release）变化量发生在自己的时间戳。
//
// 站台容量（COND_PLATFORM_CAPACITY）变化：
//   进站完成（占用 +1 个站台位）/ 上车完成（释放）/ 下车完成（占用）/ 离站完成（释放）
inline void FillTransitionConditionUpdates(Simulation& sim, std::map<int, int>& updates,
                                           int entityType, int entityID, int currentStatus,
                                           int nextStatus, int duration, bool isBegin)
{
    (void)entityType;
    // 直接写入 updates（避免中间 map 分配，热路径性能优化）。
    // 写入规则：占用侧（occupy）仅在 BEGIN 事件写入；
    //          释放侧（release）在 END 事件写入，或在 BEGIN+瞬时转移（duration<=0，
    //          结束逻辑与占用同一时间戳内联执行）时一并写入（净变化）。
    // 语义等价于：若 isBegin：occupy；若 (!isBegin || duration<=0)：release。

    {
        std::map<int, Passenger>::iterator pIt = sim.Passengers.find(entityID);
        if (pIt == sim.Passengers.end())
        {
            // 查找失败：乘客不存在，本次状态转移的资源条件更新整段缺失
            DebugLog("错误", "状态转移条件更新失败: 乘客ID=" + std::to_string(entityID) +
                     " 在乘客表中不存在，跳过该乘客条件更新", sim.CurrentTime);
            return;
        }
        const Passenger& p = pIt->second;
        bool writeRelease = !isBegin || duration <= 0;

        if (currentStatus == PS_GENERATED && nextStatus == PS_ENTERING)
        {
            // 进站：占用进站闸机；进站完成释放闸机并占用站台容量
            int gateID = GetEntranceGateCond(p.StartStationID);
            if (isBegin) updates[gateID] -= 1;
            if (writeRelease)
            {
                updates[gateID] += 1;
                updates[COND_PLATFORM_CAPACITY] -= 1;
            }
        }
        else if (currentStatus == PS_WAITING_BOARDING && nextStatus == PS_BOARDING)
        {
            // 上车：占用该车厢的**车厢容量**与车门；上车完成释放车门并释放站台容量
            // 注：列车绑定（passenger.TrainID）由事件19 在创建 Begin 事件前赋值
            int trainID = p.TrainID;
            int carIdx = CarIndexOfPassengerSlot(p.PlatformDoorIdx, p.PassengerID);
            int doorID = GetDoorClearCond(trainID, carIdx);
            int carCapID = GetCarCapacityCond(trainID, carIdx);
            if (isBegin && trainID >= 0)
            {
                updates[carCapID] -= 1;
                updates[doorID] -= 1;
            }
            if (writeRelease && trainID >= 0)
            {
                updates[doorID] += 1;
                updates[COND_PLATFORM_CAPACITY] += 1;
            }
            if (trainID < 0)
            {
                // 查找失败：上车转移时乘客未绑定列车，车厢容量/车门/站台容量均无法记账
                DebugLog("错误", "上车条件更新失败: 乘客ID=" + std::to_string(p.PassengerID) +
                         " 未绑定列车(TrainID=-1)，跳过车厢容量/车门/站台容量记账", sim.CurrentTime);
            }
        }
        else if (currentStatus == PS_IN_TRANSIT && nextStatus == PS_ALIGHTING)
        {
            // 下车：释放该车厢的**车厢容量**并占用车门；下车完成释放车门并占用站台容量
            int trainID = p.TrainID;
            int carIdx = CarIndexOfPassengerSlot(p.PlatformDoorIdx, p.PassengerID);
            int doorID = GetDoorClearCond(trainID, carIdx);
            int carCapID = GetCarCapacityCond(trainID, carIdx);
            if (isBegin && trainID >= 0)
            {
                updates[carCapID] += 1;
                updates[doorID] -= 1;
            }
            if (writeRelease && trainID >= 0)
            {
                updates[doorID] += 1;
                updates[COND_PLATFORM_CAPACITY] -= 1;
            }
            if (trainID < 0)
            {
                // 查找失败：下车转移时乘客未绑定列车，车厢容量/车门/站台容量均无法记账
                DebugLog("错误", "下车条件更新失败: 乘客ID=" + std::to_string(p.PassengerID) +
                         " 未绑定列车(TrainID=-1)，跳过车厢容量/车门/站台容量记账", sim.CurrentTime);
            }
        }
        // 事件45（结束）完成侧——携带"完成元组"（中间态 -> 完成态）：
        //   进站完成（进站中 -> 前往候车中）：释放进站闸机 + 占用站台容量
        else if (currentStatus == PS_ENTERING && nextStatus == PS_WAITING)
        {
            int gateID = GetEntranceGateCond(p.StartStationID);
            updates[gateID] += 1;                   // 释放进站闸机
            updates[COND_PLATFORM_CAPACITY] -= 1;   // 占用站台容量
        }
        //   上车完成（上车中 -> 列车中）：释放该车厢车门 + 释放站台容量
        else if (currentStatus == PS_BOARDING && nextStatus == PS_IN_TRANSIT)
        {
            int trainID = p.TrainID;
            int doorID = GetDoorClearCond(trainID, CarIndexOfPassengerSlot(p.PlatformDoorIdx, p.PassengerID));
            if (trainID >= 0)
            {
                updates[doorID] += 1;                 // 释放车门
                updates[COND_PLATFORM_CAPACITY] += 1; // 释放站台容量
            }
            else
            {
                // 查找失败：上车完成时乘客未绑定列车，车门与站台容量均无法释放（容量泄漏）
                DebugLog("错误", "上车完成条件更新失败: 乘客ID=" + std::to_string(p.PassengerID) +
                         " 未绑定列车(TrainID=-1)，车门/站台容量未释放", sim.CurrentTime);
            }
        }
        //   下车完成（下车中 -> 前往离站中）：占用站台容量；
        //   **SF 站台的车门容量不在此释放** —— 改为"该乘客走出上下车通道（回到站台）"时由运动层释放
        //   （见 Passenger::AlightDoorCondID 与 SocialForceMovement.h 的走廊出口释放），比"固定 1s"更贴合实际；
        //   **非 SF 站台没有运动层**，必须在这里释放，否则每下客 1 人该车厢车门容量永久 −1，
        //   10 人后整列车门=0 → 事件26 只能把后续条目 kept（坐过站）→ 终点站仍下不了车（实测滞留根源）。
        else if (currentStatus == PS_ALIGHTING && nextStatus == PS_TO_LEAVING)
        {
            if (p.TrainID >= 0)
                updates[COND_PLATFORM_CAPACITY] -= 1; // 占用站台容量
            else
            {
                // 查找失败：下车完成时乘客未绑定列车，站台容量未记占用
                DebugLog("错误", "下车完成条件更新失败: 乘客ID=" + std::to_string(p.PassengerID) +
                         " 未绑定列车(TrainID=-1)，站台容量未记占用", sim.CurrentTime);
            }
            if (!sim.UsesStationMovement(p.CurrentStationID) && p.AlightDoorCondID >= 0)
                updates[p.AlightDoorCondID] += 1;     // 非 SF：释放该车门容量（补偿事件26 的占用）
        }
        else if (currentStatus == PS_WAITING_LEAVING && nextStatus == PS_LEAVING)
        {
            // 离站开始：占用出站闸机
            if (isBegin) updates[GetExitGateCond(p.DestinationStationID)] -= 1;
        }
        else if (currentStatus == PS_LEAVING && nextStatus == PS_DEPARTED)
        {
            // 离站完成：释放出站闸机并释放站台容量
            if (writeRelease)
            {
                updates[GetExitGateCond(p.DestinationStationID)] += 1;
                updates[COND_PLATFORM_CAPACITY] += 1;
            }
        }
        // 其余转移（前往候车中 -> 上车等待队列中 / 前往离站中 -> 离站队列中）无资源变化
    }
}

// 兼容旧签名：直接写入事件自身的 ConditionUpdates（44/45 构造函数使用）
inline void FillTransitionConditionUpdates(Simulation& sim, EventNode& ev, int entityType,
                                           int entityID, int currentStatus, int nextStatus,
                                           int duration, bool isBegin)
{
    FillTransitionConditionUpdates(sim, ev.ConditionUpdates, entityType, entityID,
                                   currentStatus, nextStatus, duration, isBegin);
}
// ==================== 状态转移"完成态"映射 ====================

// 状态转移完成态（事件45 完成转移的目标状态）：
//   事件44（StateTransitionBegin）携带"开始元组"（初始态 -> 中间态），执行后乘客处于中间态；
//   持续时间 > 0 的转移（进站/上车/下车/离站）完成后，由事件45（StateTransitionEnd）完成
//   "中间态 -> 完成态"的转移——事件45 携带"完成元组"（中间态 -> 完成态）：
//     进站：已生成 ->(进站中,1s)-> 完成时 进站中 -> 前往候车中
//     上车：上车等待队列中 ->(上车中,1s)-> 完成时 上车中 -> 列车中
//     下车：列车中 ->(下车中,1s)-> 完成时 下车中 -> 前往离站中
//     离站：离站队列中 ->(离站中,1s)-> 完成时 离站中 -> 已离站
//   其余转移（含瞬时转移，duration<=0）无中间态，完成态 = 下一状态（事件45 元组不变）。
inline int GetCompletionStatus(int currentStatus, int nextStatus)
{
    if (currentStatus == PS_GENERATED         && nextStatus == PS_ENTERING)         return PS_WAITING;      // 进站完成
    if (currentStatus == PS_WAITING_BOARDING  && nextStatus == PS_BOARDING)         return PS_IN_TRANSIT;   // 上车完成
    if (currentStatus == PS_IN_TRANSIT        && nextStatus == PS_ALIGHTING)        return PS_TO_LEAVING;   // 下车完成
    if (currentStatus == PS_WAITING_LEAVING   && nextStatus == PS_LEAVING)          return PS_DEPARTED;     // 离站完成
    return nextStatus;   // 其余（含瞬时转移）完成态 = 下一状态
}

// ==================== 状态转移结束事件 ====================

// 状态转移结束事件：执行状态转移的完成操作
// 用于乘客状态转移结束场景
class StateTransitionEnd : public EventNode {
public:
    StateTransitionEnd() : EventNode(), EntityID(0), EntityType(0), CurrentStatus(0), NextStatus(0) {}
    StateTransitionEnd(int eventID, int entityID, int entityType, int currentStatus, int nextStatus)
        : EventNode(eventID, entityType, EVENT_END, PRIORITY_MEDIUM)
        , EntityID(entityID)
        , EntityType(entityType)
        , CurrentStatus(currentStatus)
        , NextStatus(nextStatus)
    {
        SetEventID(45);
        // 入队前声明条件更新（释放侧变化量）；该变化已由配对的 44 在入队时"延迟预登记"，
        // 因此 45 自身不再重复登记时刻表（执行时仍会应用到 ConditionValues）
        SkipConditionTimelineEntry = true;
        if (g_Simulation != nullptr)
            FillTransitionConditionUpdates(*g_Simulation, *this, EntityType, EntityID,
                                           CurrentStatus, NextStatus, 0, false);
    }

    int EntityID;               // 乘客ID
    int EntityType;             // 实体类型（恒为 0）
    int CurrentStatus;          // 转移前状态
    int NextStatus;             // 转移后状态（完成后的状态）

    void Execute() override
    {
        if (g_Simulation == nullptr) {
            SetStatus(EVENT_CANCELLED);
            return;
        }
        Simulation& sim = *g_Simulation;
        int currentTime = sim.CurrentTime;

        if (EntityType == 0) // 乘客
        {
            auto pIt = sim.Passengers.find(EntityID);
            if (pIt == sim.Passengers.end()) {
                DebugLog("状态转移结束", "乘客ID=" + std::to_string(EntityID) + " 不存在，取消", currentTime);
                SetStatus(EVENT_CANCELLED);
                return;
            }
            Passenger& passenger = pIt->second;

            /*待验证*/
            // 终止状态防护：仅阻止"已终止乘客被转移到非终止状态"（残留转移事件复活状态）；
            // 允许终止态内部的收尾转移（如 PS_LEAVING->PS_DEPARTED 的 45：44 已置 PS_DEPARTED，45 仍需执行记录离站/弃乘）
            {
                PassengerStatus stNow = passenger.Status;
                PassengerStatus nxt = static_cast<PassengerStatus>(NextStatus);
                bool termNow = (stNow == PS_ABANDONED || stNow == PS_DEPARTED ||
                                stNow == PS_EVACUATED || stNow == PS_OFFLINE_CLEARED);
                bool termNxt = (nxt == PS_ABANDONED || nxt == PS_DEPARTED ||
                                nxt == PS_EVACUATED || nxt == PS_OFFLINE_CLEARED);
                if (termNow && !termNxt)
                {
                    SetStatus(EVENT_CANCELLED);
                    return;
                }
            }

            // 释放资源（根据转移类型，进站/出站闸机按站台独立）
            // 注：条件更新（释放侧）已由 StateTransitionEnd 构造函数在入队前声明，
            //     此处不再填充（避免与时刻表记录不一致）。

            // 更新乘客状态为下一状态（中间态）
            // 【重要】先记录转移前状态：某些分支需要据此判断"这次完成事件是否仍然有效"
            //   （例如上车完成时乘客可能已被离站兜底撤销预约、退回候车队列）。
            const PassengerStatus statusBefore = passenger.Status;
            passenger.SetStatus(static_cast<PassengerStatus>(NextStatus));
            // 注：上车/下车/离站均按独立乘客逐个处理。

            // 状态推进 + 队列/触发（事件45 携带"完成元组"：中间态 -> 完成态）：
            //   PS_ENTERING -> PS_WAITING        : 进站完成（进站中 -> 前往候车中），进入站台（站台中）-> 目标候车区
            //   PS_WAITING -> PS_WAITING_BOARDING : 站台运动层判达候车（站台门旁垂直队列 / 门洞 3m 圆），
            //                                       转为上车等待队列中；**入队另由运动层在到达门洞车辆侧时完成**
            //   PS_TO_LEAVING -> PS_WAITING_LEAVING : Boids 到达出站口，转为离站队列中 + 离站队列 + 触发事件33
            //   PS_BOARDING -> PS_IN_TRANSIT     : 上车完成（上车中 -> 列车中），按目的站加入该列车下车站记录
            //   PS_ALIGHTING -> PS_TO_LEAVING    : 下车完成（下车中 -> 前往离站中），进入站台（站台中）-> 目标出站口
            //   PS_WAITING_LEAVING -> PS_LEAVING : 离站开始，进入 PS_LEAVING（离站中）；瞬时转移在此调度离站完成，
            //                                          duration=DEFAULT_LEAVE_STATION_TIME（通过出站闸机）时由事件45 调度
            //   PS_LEAVING    -> PS_DEPARTED     : 离站完成，PS_DEPARTED（已离站）+ 记录离站时间
            PassengerStatus trCur = static_cast<PassengerStatus>(CurrentStatus);
            PassengerStatus trNxt = static_cast<PassengerStatus>(NextStatus);
            if (trCur == PS_ENTERING && trNxt == PS_WAITING)
            {
                // 进站完成（进站中 -> 前往候车中）
                passenger.SetStatus(PS_WAITING);
                passenger.RecordEnterPlatformEnd(currentTime);
                passenger.WaitStartTime = currentTime;   // 进站完成 = 开始等待列车（等待时间统计起点）
                if (sim.UsesStationMovement(passenger.CurrentStationID))
                {
                    // SF 站台：进入站台后由社会力层向候车区运动
                    AddPassengerToPlatform(currentTime, sim, passenger, 0); // 0=候车区（上车目标）
                }
                else
                {
                    // 【非 SF】没有空间运动：选车门（当前口径=排队最少的门）后按固定时间走向车门（44: 2→3）
                    passenger.PlatformDoorIdx = ChooseDoorForNonSF(sim, passenger);
                    ScheduleNonSFTransition(sim, passenger, PS_WAITING, PS_WAITING_BOARDING);
                }
            }
            else if ((trCur == PS_WAITING && trNxt == PS_WAITING_BOARDING) ||
                     (trCur == PS_WAITING_BOARDING && trNxt == PS_WAITING_BOARDING))
            {
                // 上车等待：到达车门候车队列。
                // 说明：SF 站台由运动层判达后直接迁移（无事件44），走不到本分支；
                //   非 SF 站台由 44(2→3, 固定行走时间) 完成，其 End 事件的元组是
                //   (NextStatus, GetCompletionStatus(2,3)) = (上车等待队列中, 上车等待队列中)，
                //   因此这里要同时接受 (2,3) 与 (3,3) 两种元组。
                passenger.SetStatus(PS_WAITING_BOARDING);
                if (!sim.UsesStationMovement(passenger.CurrentStationID))
                {
                    // 【非 SF】写入该车门的候车队列（= 进入候车队列）；**不触发事件19**——
                    //   按约定，非 SF 站台的上车只由下车处理（事件26）在"该门下车列表空 + 下车耗时"时触发。
                    const int slot = passenger.PlatformDoorIdx;
                    if (IsValidDoorSlot(slot))
                        sim.WaitingQueue(passenger.CurrentStationID, slot)
                            .push_back(QueueEntry(passenger.PassengerID));
                }
                else
                {
                    // SF 站台：状态转移 ≠ 入队。写入 StationWaitingQueues 由运动层在
                    //   **到达门洞/走廊车辆侧**后完成（见 SocialForceMovement.h 的 2.6 步），
                    //   因此这里既不写候车队列、也不触发事件19。
                }
            }
            else if ((trCur == PS_TO_LEAVING && trNxt == PS_WAITING_LEAVING) ||
                     (trCur == PS_WAITING_LEAVING && trNxt == PS_WAITING_LEAVING))
            {
                // 前往离站中 -> 离站队列中（到达出站口）
                //   同上：非 SF 的 44(13→7) 其 End 元组是 (7,7)，故两种元组都接受。
                passenger.SetStatus(PS_WAITING_LEAVING);
                sim.StationLeavingQueues[passenger.DestinationStationID].push_back(QueueEntry(passenger.PassengerID));
                TriggerLeaveStationForStation(currentTime, sim, passenger.DestinationStationID);
            }
            else if ((trCur == PS_BOARDING && trNxt == PS_IN_TRANSIT) ||
                     (trCur == PS_WAITING_BOARDING && trNxt == PS_BOARDING))
            {
                // 上车完成（上车中 -> 列车中 或 等待上车中 -> 上车中）：进入列车（列车中），绑定所乘列车，按目的站加入该列车的下车站记录
                // （列车到站时直接从 TrainAlightingRecords[TrainID][本站] 提取触发事件26）
                // 【防重复/已撤销】若乘客在本次完成事件之前已不在"上车中"（例如离站兜底已撤销其预约、
                //   或事件重复到达），本次完成无效：**把状态回滚到转移前**并跳过（不能让它停在"列车中"）。
                if (statusBefore != PS_BOARDING)
                {
                    passenger.SetStatus(statusBefore);   // 回滚 line 518 的无条件赋值
                    // 本次完成无效：乘客仍在站台上，本事件声明的"释放侧"（车门 +1、站台容量 +1）
                    // 中只有车门应生效（它与 Begin 的"车门 −1"配平）；站台容量 +1 必须抵消，
                    // 否则每出现一次无效完成，站台容量就会永久多 1（实测 9650 刻守恒不符）。
                    sim.ConditionValues[COND_PLATFORM_CAPACITY] -= 1;
                    DebugLog("错误", "上车完成事件与乘客状态不符，已忽略并回滚状态: 乘客ID=" +
                             std::to_string(passenger.PassengerID) + " 转移前状态=" +
                             std::to_string((int)statusBefore) + "（期望上车中=4）", currentTime);
                }
                else
                {
                passenger.SetStatus(PS_IN_TRANSIT);
                passenger.RecordBoardEnd(currentTime);
                // 上车完成：从全局等待超时队列移除（等待结束，超时弃乘不再适用）
                RemoveFromWaitTimeout(sim, passenger);
                int tID = passenger.TrainID;
                if (tID >= 0)
                {
                    sim.TrainAlightingRecords[tID][passenger.DestinationStationID].push_back(passenger.PassengerID);
                    sim.StopInfos.AddBoard(tID, passenger.CurrentStationID, 1,
                                           passenger.PassengerID);
                    DebugLog("列车停站", "记录上车：列车ID=" + std::to_string(tID)
                             + "，站ID=" + std::to_string(passenger.CurrentStationID)
                             + "，乘客ID=" + std::to_string(passenger.PassengerID),
                             currentTime);
                }
                else
                {
                    // 查找失败：上车完成时未绑定列车，无法写入下车站记录（该乘客不会进入任何下车队列）
                    //   → 撤销这次"上车完成"：退回候车队列队首（否则会变成"列车中但无车"，永久滞留）
                    DebugLog("错误", "上车完成写入下车站记录失败: 乘客ID=" +
                             std::to_string(passenger.PassengerID) +
                             " 未绑定列车(TrainID=-1)，下车站=" +
                             std::to_string(passenger.DestinationStationID) +
                             "，撤销上车完成并退回候车队列", currentTime);
                    passenger.SetStatus(PS_WAITING_BOARDING);
                    const int slotRevert = passenger.PlatformDoorIdx;
                    if (IsValidDoorSlot(slotRevert))
                    {
                        std::vector<QueueEntry>& laneRevert =
                            sim.WaitingQueue(passenger.CurrentStationID, slotRevert);
                        laneRevert.insert(laneRevert.begin(), QueueEntry(passenger.PassengerID));
                    }
                }
                }
            }
            else if (trCur == PS_ALIGHTING && trNxt == PS_TO_LEAVING)
            {
                // 下车完成（下车中 -> 前往离站中）：先检测下车站是否为目的站：
                //   是 → 按原逻辑走向出站口离站，**不进行超时相关操作**（乘客上车完成时已从等待超时队列移除，此处无需处理）；
                //   否 → 行程中途站（换乘等）：**下车处理结束即加入等待超时队列**（按 当前时刻+最大等待时间 重新计时），
                //         乘客在本站重新候车，若再次等待超时则出站弃乘。
                // 下车站 = 下车开始时记录于 CurrentStationID（事件26），不查列车——
                // 坐过站乘客下车完成可能与列车离站同刻（列车已不在站，查不到真实下车站）
                int alightStation = passenger.CurrentStationID;
                const int alightTrainID = passenger.TrainID;
                if (alightTrainID >= 0)
                {
                    sim.StopInfos.AddAlight(alightTrainID, alightStation, 1,
                                            passenger.PassengerID);
                    DebugLog("列车停站", "记录下车：列车ID=" + std::to_string(alightTrainID)
                             + "，站ID=" + std::to_string(alightStation)
                             + "，乘客ID=" + std::to_string(passenger.PassengerID),
                             currentTime);
                }
                const bool useSF = sim.UsesStationMovement(alightStation);
                // 车门容量：非 SF 站台的释放已在事件45 的"释放侧"（FillTransitionConditionUpdates）声明，
                //   这里清空占用标记，避免之后再被任何路径重复释放（SF 由运动层在走出通道时释放并清零）。
                if (!useSF) passenger.AlightDoorCondID = -1;
                if (alightStation == passenger.DestinationStationID)
                {
                    // 下车站=目的地：进入站台（前往离站中）
                    passenger.SetStatus(PS_TO_LEAVING);
                    passenger.RecordAlightEnd(currentTime);
                    passenger.TrainID = -1;   // 下车完成：复位所乘列车
                    if (useSF)
                        AddPassengerToPlatform(currentTime, sim, passenger, 1); // 1=出站口（离站目标）
                    else
                        ScheduleNonSFTransition(sim, passenger, PS_TO_LEAVING, PS_WAITING_LEAVING); // 非SF：固定时间走到出站口
                }
                else
                {
                    // 下车站≠目的地（换乘等行程中途站）：下车处理结束即加入等待超时队列（重新计时）
                    AddToWaitTimeout(sim, passenger, currentTime);
                    if (passenger.TransferCount >= passenger.MaxTransferCount)
                    {
                        // 已达最大换乘次数：不再换乘——执行**正常出站流程**（走向出站口离站），
                        // 并记录弃乘及原因（离站完成时正式转为弃乘状态）
                        passenger.AbandonReason = "换乘次数达到上限(" +
                            std::to_string(passenger.MaxTransferCount) +
                            "次)，未到达目的地(" +
                            std::to_string(passenger.DestinationStationID) + ")";
                        DebugLog("下车处理", "乘客ID=" + std::to_string(passenger.PassengerID) +
                                 " 换乘次数已达上限(" + std::to_string(passenger.MaxTransferCount) +
                                 "次)，弃乘（正常出站）: 站台" + std::to_string(alightStation) +
                                 "（下车站≠目的地" + std::to_string(passenger.DestinationStationID) + "）", currentTime);
                        passenger.SetStatus(PS_TO_LEAVING);           // 正常出站流程：前往离站中（走向出站口）
                        passenger.RecordAlightEnd(currentTime);
                        passenger.TrainID = -1;                        // 下车完成：复位所乘列车
                        if (useSF)
                            AddPassengerToPlatform(currentTime, sim, passenger, 1); // 1=出站口（离站目标）
                        else
                            ScheduleNonSFTransition(sim, passenger, PS_TO_LEAVING, PS_WAITING_LEAVING);
                    }
                    else
                    {
                        // 下车站≠目的地：换乘——套用上车逻辑（起点=下车区），换乘站成为当前站
                        // （起始站 StartStationID 保持原始进站站不变，仅更新当前站 CurrentStationID）
                        ++passenger.TransferCount;                     // 已换乘次数 +1
                        DebugLog("下车处理", "乘客ID=" + std::to_string(passenger.PassengerID) +
                                 " 换乘: 站台" + std::to_string(alightStation) +
                                 "（下车站≠目的地" + std::to_string(passenger.DestinationStationID) +
                                 "），起点为下车区，已换乘" + std::to_string(passenger.TransferCount) +
                                 "/" + std::to_string(passenger.MaxTransferCount) + "次", currentTime);
                        passenger.CurrentStationID = alightStation;   // 换乘站成为当前站（候车队列/方向均按换乘站）
                        passenger.SetStatus(PS_WAITING);              // 换乘：回到前往候车中（套用上车逻辑）
                        passenger.RecordAlightEnd(currentTime);
                        passenger.WaitStartTime = currentTime;        // 第二段等待从换乘站重新起算
                        passenger.TrainID = -1;                       // 下车完成：复位所乘列车
                        ++sim.Stats.TotalTransfers;                   // 换乘计数（报告统计）
                        // 注：等待超时入队已在下车处理结束处统一执行（本分支之前 AddToWaitTimeout）
                        if (useSF)
                        {
                            AddPassengerToPlatform(currentTime, sim, passenger, 0, true); // 0=候车区，fromAlightZone=从下车区起步
                        }
                        else
                        {
                            // 非 SF：重新选车门，按固定时间走到新车门候车（44: 2→3）
                            passenger.PlatformDoorIdx = ChooseDoorForNonSF(sim, passenger);
                            ScheduleNonSFTransition(sim, passenger, PS_WAITING, PS_WAITING_BOARDING);
                        }
                    }
                }
            }
            /*待验证*/
            else if (trCur == PS_WAITING_LEAVING && trNxt == PS_LEAVING)
            {
                // 离站开始：进入离站中（PS_LEAVING），调度离站完成转移（PS_LEAVING -> PS_DEPARTED）
                passenger.SetStatus(PS_LEAVING);
                // 仅瞬时转移（duration<=0，事件44 内联执行本逻辑）在此调度完成转移；
                // 持续转移（duration>0，如通过出站闸机 1 秒）由事件45 触发本分支后再调度，避免重复调度。
                if (this->Constraint.Duration <= 0)
                    ScheduleLeaveStationCompletion(currentTime, sim, passenger.PassengerID);
            }
            else if (trCur == PS_LEAVING && trNxt == PS_DEPARTED)
            {
                // 离站完成：已通过出站闸机离开付费区
                if (!passenger.AbandonReason.empty())
                {
                    // 换乘超限弃乘：已走完**正常出站流程**，离站时正式记为弃乘（计入弃乘人数）
                    passenger.RecordAbandon(passenger.AbandonReason, currentTime);
                }
                else
                {
                    passenger.RecordLeave(currentTime);
                }
            }
            else
            {
                DebugLog("错误", "结束事件状态匹配失败, 状态转移" + std::to_string(trCur) +
                         " -> " + std::to_string(trNxt) + " 不存在", sim.CurrentTime);
            }

            DebugLog("状态转移结束", "乘客ID=" + std::to_string(EntityID) +
                      " 状态: " + GetStatusName(EntityType, CurrentStatus) +
                      " -> " + GetStatusName(EntityType, NextStatus), currentTime);

        }

        SetStatus(EVENT_COMPLETED);
    }
};

// ==================== 状态转移开始事件 ====================

// 状态转移开始事件：执行状态转移的启动操作
// 根据当前状态和下一状态自动计算持续时间，并调度对应的结束事件
// 参数：
//   entityID: 乘客ID
//   entityType: 实体类型（恒为 0）
//   currentStatus: 当前状态
//   nextStatus: 下一状态（转移目标状态）
class StateTransitionBegin : public EventNode {
public:
    StateTransitionBegin() : EventNode(), EntityID(0), EntityType(0), CurrentStatus(0), NextStatus(0) {}
    // 构造函数：duration = 状态转移持续时间（秒），必须 > 0（瞬时转移已改为调用处直接处理）
    // 入队前声明条件更新（占用侧），供时刻表记录
    StateTransitionBegin(int eventID, int entityID, int entityType, int currentStatus, int nextStatus, int duration)
        : EventNode(eventID, entityType, EVENT_BEGIN, PRIORITY_LOW)
        , EntityID(entityID)
        , EntityType(entityType)
        , CurrentStatus(currentStatus)
        , NextStatus(nextStatus)
    {
        SetEventID(44);
        Constraint.Duration = duration;
        if (g_Simulation != nullptr)
        {
            FillTransitionConditionUpdates(*g_Simulation, *this, EntityType, EntityID,
                                           CurrentStatus, NextStatus, duration, true);
            // duration>0：把配对 45 的释放侧变化按 Timestamp+duration 预登记，
            // 使后续事件入队时即可看到"未来的释放"（如 T+1 的闸机 +1）
            if (duration > 0)
            {
                DelayedConditionOffset = duration;
                const int completionStatus = GetCompletionStatus(CurrentStatus, NextStatus);
                FillTransitionConditionUpdates(*g_Simulation, DelayedConditionUpdates,
                                               EntityType, EntityID, NextStatus, completionStatus, 0, false);
            }
        }
    }

    int EntityID;               // 乘客ID
    int EntityType;             // 实体类型（恒为 0）
    int CurrentStatus;          // 当前状态
    int NextStatus;             // 下一状态

    // 取消时清掉已预登记的释放侧时刻表条目（否则会残留"未来的释放"）
    void DropDelayedRegistration(Simulation& sim)
    {
        if (DelayedConditionOffset > 0 && !DelayedConditionUpdates.empty())
            sim.EventQueue.TimelineManager.RemoveConditionTimelineEntry(
                this->Timestamp + DelayedConditionOffset, DelayedConditionUpdates);
    }

    void Execute() override
    {
        if (g_Simulation == nullptr) {
            SetStatus(EVENT_CANCELLED);
            return;
        }
        Simulation& sim = *g_Simulation;
        int currentTime = sim.CurrentTime;

        // 验证实体存在
        if (EntityType == 0) // 乘客
        {
            auto pIt = sim.Passengers.find(EntityID);
            if (pIt == sim.Passengers.end()) {
                DebugLog("状态转移开始", "乘客ID=" + std::to_string(EntityID) + " 不存在，取消", currentTime);
                DropDelayedRegistration(sim);
                SetStatus(EVENT_CANCELLED);
                return;
            }
            Passenger& passenger = pIt->second;

            // 终止状态防护：仅阻止"已终止乘客被转移到非终止状态"（残留转移事件复活状态）；
            // 允许终止态内部的收尾转移（如 PS_LEAVING->PS_DEPARTED 的 45：44 已置 PS_DEPARTED，45 仍需执行记录离站/弃乘）
            {
                PassengerStatus stNow = passenger.Status;
                PassengerStatus nxt = static_cast<PassengerStatus>(NextStatus);
                bool termNow = (stNow == PS_ABANDONED || stNow == PS_DEPARTED ||
                                stNow == PS_EVACUATED || stNow == PS_OFFLINE_CLEARED);
                bool termNxt = (nxt == PS_ABANDONED || nxt == PS_DEPARTED ||
                                nxt == PS_EVACUATED || nxt == PS_OFFLINE_CLEARED);
                if (termNow && !termNxt)
                {
                    DropDelayedRegistration(sim);
                    SetStatus(EVENT_CANCELLED);
                    return;
                }
            }

            // 记录时间
            PassengerStatus next = static_cast<PassengerStatus>(NextStatus);
            if (next == PS_ENTERING)
                passenger.RecordEnterPlatform(currentTime);
            else if (next == PS_BOARDING)
                passenger.RecordBoard(currentTime);
            else if (next == PS_ALIGHTING)
                passenger.RecordAlight(currentTime);

            // 占用/释放资源（根据转移类型，进站/出站闸机按站台独立）
            // 注：条件更新（占用侧）已由 StateTransitionBegin 构造函数在入队前声明，
            //     此处不再填充（避免与时刻表记录不一致）。

            // 更新乘客状态为下一状态
            passenger.SetStatus(static_cast<PassengerStatus>(NextStatus));
            // 注：上车/下车/离站均按独立乘客逐个处理。

        }

        // 计算状态转移持续时间
        // 优先使用外部设置的 Duration 约束；否则按"每状态转移独立的时长函数"查表（方案 v2）
        int duration = this->Constraint.Duration;
        if (duration == -1)
        {
            // 站台模式（SF / 非 SF）会影响 2→3、13→7 的时长：取乘客当前站
            int stationID = -1;
            std::map<int, Passenger>::const_iterator pDurIt = sim.Passengers.find(EntityID);
            if (pDurIt != sim.Passengers.end()) stationID = pDurIt->second.CurrentStationID;
            duration = GetTransitionDuration(sim, EntityType, stationID, CurrentStatus, NextStatus);
        }

        DebugLog("状态转移开始", "实体ID=" + std::to_string(EntityID) +
                  " 状态: " + GetStatusName(EntityType, CurrentStatus) +
                  " -> " + GetStatusName(EntityType, NextStatus) +
                  " 预计耗时=" + std::to_string(duration) + "秒", currentTime);

        // 事件44 仅支持 duration > 0：瞬时（duration<=0）转移已改为在调用处直接处理，
        // 不再经过本事件；若仍收到 <=0 的调用，记录错误并取消该事件。
        if (duration <= 0)
        {
            DebugLog("错误", "事件44(状态转移开始)收到 duration=" + std::to_string(duration) +
                     " 的调用（仅支持 duration>0）：实体ID=" + std::to_string(EntityID) +
                     " 状态 " + GetStatusName(EntityType, CurrentStatus) + " -> " +
                     GetStatusName(EntityType, NextStatus) + "，已取消该事件", currentTime);
            SetStatus(EVENT_CANCELLED);
            return;
        }

        // 结束事件携带"完成元组"（中间态 -> 完成态），由 GetCompletionStatus 映射：
        //   进站：进站中 -> 前往候车中；上车：上车中 -> 列车中；下车：下车中 -> 前往离站中
        int completionStatus = GetCompletionStatus(CurrentStatus, NextStatus);
        StateTransitionEnd* endEvent = new StateTransitionEnd(
            sim.NextEventUID++, EntityID, EntityType, NextStatus, completionStatus);
        endEvent->EventCategory = CATEGORY_NORMAL;
        endEvent->Status = EVENT_PENDING;
        endEvent->Constraint.EarliestTime = currentTime + duration;
        endEvent->Constraint.LatestTime = currentTime + duration;
        endEvent->Constraint.TimeArrangementReq = currentTime + duration;
        endEvent->Timestamp = currentTime + duration;
        endEvent->AssociatedEndEventUID = this->EventUID;
        sim.EnqueueEvent(endEvent);

        SetStatus(EVENT_COMPLETED);
    }
};

// 调度离站完成转移：为指定乘客创建状态转移开始事件（PS_LEAVING -> PS_DEPARTED）
// 由 StateTransitionEnd 在离站开始（PS_WAITING_LEAVING -> PS_LEAVING）时调用，完成从离站中到已离站的推进
inline void ScheduleLeaveStationCompletion(int currentTime, Simulation& sim, int passengerID)
{
    // 直接完成（不再创建 duration=0 的事件44）：由事件45 的"离站开始"分支在 duration<=0 时调用
    std::map<int, Passenger>::iterator pIt = sim.Passengers.find(passengerID);
    if (pIt == sim.Passengers.end())
    {
        DebugLog("错误", "离站完成调度失败: 乘客ID=" + std::to_string(passengerID) + " 不存在", currentTime);
        return;
    }
    Passenger& p = pIt->second;
    if (p.Status != PS_LEAVING)
    {
        DebugLog("错误", "离站完成调度初态不符: 乘客ID=" + std::to_string(passengerID) +
                 " 期望=" + std::to_string((int)PS_LEAVING) + " 实际=" + std::to_string((int)p.Status),
                 currentTime);
        return;
    }
    p.SetStatus(PS_DEPARTED);
    if (!p.AbandonReason.empty())
        p.RecordAbandon(p.AbandonReason, currentTime);
    else
        p.RecordLeave(currentTime);
}


// ==================== 非 SF 站台：调度"持续型"状态转移（方案 v2） ====================
// 为非 SF 站台创建事件44（duration>0 的转移：2→3 走到车门、13→7 走到出站口）。
// 放在 StateTransitionBegin 定义之后（需要完整类型）；前置声明见文件开头。
inline void ScheduleNonSFTransition(Simulation& sim, Passenger& p, PassengerStatus from, PassengerStatus to)
{
    const int stationID = p.CurrentStationID;
    const int duration = GetTransitionDuration(sim, 0, stationID, from, to);
    if (duration <= 0)
    {
        DebugLog("错误", "非SF站台调度持续转移失败: 乘客ID=" + std::to_string(p.PassengerID) +
                 " 转移 " + std::to_string((int)from) + "->" + std::to_string((int)to) +
                 " 时长=" + std::to_string(duration) + "（应为>0）", sim.CurrentTime);
        return;
    }
    StateTransitionBegin* beginEvent = new StateTransitionBegin(
        sim.NextEventUID++, p.PassengerID, 0, from, to, duration);
    beginEvent->Status = EVENT_PENDING;
    beginEvent->Constraint.EarliestTime = sim.CurrentTime;
    beginEvent->Constraint.LatestTime = sim.CurrentTime;
    beginEvent->Constraint.TimeArrangementReq = -1;
    // 只声明"站台运行正常"这一条硬条件；容量/闸机占用由事件44 的构造/45 的释放统一记账
    beginEvent->PreconditionID.push_back(
        ConditionRequirement(COND_PLATFORM_OPERATIONAL, COND_EQ, 1));
    sim.EnqueueEventLogged(beginEvent, "事件44 非SF站台状态转移开始");
    DebugLog("状态转移开始", "非SF站台: 乘客ID=" + std::to_string(p.PassengerID) +
             " 站台" + std::to_string(stationID) + " 转移 " + std::to_string((int)from) +
             "->" + std::to_string((int)to) + " 耗时=" + std::to_string(duration) + "秒", sim.CurrentTime);
}
#endif // STATETRANSITIONEVENTS_H
