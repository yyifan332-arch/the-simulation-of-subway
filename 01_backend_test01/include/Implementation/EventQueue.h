#ifndef EVENTQUEUE_H
#define EVENTQUEUE_H

#include "../Common/Common.h"
#include "../Common/EventNode.h"
#include <queue>
#include <vector>
#include <functional>
#include <algorithm>
#include <map>

// ==================== 条件占用时刻表管理器（原 ConditionTimelineManager.h，已并入本文件） ====================
// 设计说明（2026-08-21 重构）：
//   - 时刻表仅保留**未执行**事件的计划变化量（ConditionUpdates 已在事件入队前声明，
//     见 StateTransitionEvents.h 的 FillTransitionConditionUpdates）；
//     事件执行（Simulation::UpdateConditions）时通过 RemoveConditionTimelineEntry 移除对应条目，
//     其变化量已并入 ConditionValues。因此"当前条件值 + 时刻表累积变化量"即为某时刻的真实条件值。
//   - 累积变化量**不预计算**（避免每次插入/合并 O(未来条目) 的重算与 map 拷贝），
//     改为查询时按需从时刻表头部累加（见 AccumulateRange）。
//   - 兜底清理：ProcessDueEvents 每 Tick 排空所有 Timestamp <= 当前时间的事件，
//     故时间戳 < 当前分配时刻的条目必然已执行；AssignTimeStamp 前批量裁剪此类过期条目，
//     即使个别事件的按事件移除发生遗漏，也能保证时刻表前端只保留当前时间戳的未执行事件。
//   - 插入/合并/删除均为二分定位 + 向量操作，无累积量维护开销。
class ConditionTimelineManager {
public:
    // 条件时刻表搜索模式
    enum SearchMode {
        SEARCH_FORWARD = 0,         // 从前往后查找最早满足条件的时间戳
        SEARCH_BACKWARD = 1,        // 从后往前查找最晚满足条件的时间戳
        SEARCH_NEAREST_AFTER = 2    // 查找最靠近给定时间的时间戳（两侧查找最接近的）
    };

    // 条件占用时刻表条目（仅存储该时间戳的计划变化量；累积量查询时按需计算）
    struct ConditionTimelineEntry {
        int Timestamp;                              // 时间戳
        std::map<int, int> Updates;                 // 条件ID -> 数值变化量（delta）

        ConditionTimelineEntry() : Timestamp(0) {}
        ConditionTimelineEntry(int ts, const std::map<int, int>& updates)
            : Timestamp(ts), Updates(updates) {}
    };

    ConditionTimelineManager() {}

    // 重置时刻表
    void Reset() { ConditionTimeline.clear(); }

    // 当前未执行事件的条目数（诊断用）
    int Size() const { return (int)ConditionTimeline.size(); }

    // 裁剪掉 Timestamp < t 的过期条目（t 之前的事件应已在之前的 tick 执行并移除）
    // 由 EventQueue::TrimTimelineBefore 在每 tick 排空事件后调用（C07）
    void TrimBefore(int t)
    {
        int n = FindFirstIndexWithTimestampGE(t);
        if (n > 0)
            ConditionTimeline.erase(ConditionTimeline.begin(), ConditionTimeline.begin() + n);
    }

    // 添加时刻表条目（事件入队时调用，记录该事件在其时间戳的计划条件变化量）
    void AddConditionTimelineEntry(int timestamp, const std::map<int, int>& updates)
    {
        if (updates.empty()) return;

        if (ConditionTimeline.empty())
        {
            ConditionTimeline.push_back(ConditionTimelineEntry(timestamp, updates));
            return;
        }

        // 二分定位：ConditionTimeline中最后一个 Timestamp <= timestamp 的下标
        int insertPos = FindLastIndexWithTimestampLE(timestamp);

        // 同时间戳则合并（同批/同时刻多个事件）
        if (insertPos >= 0 && ConditionTimeline[insertPos].Timestamp == timestamp)
        {
            for (const auto& update : updates)
            {
                ConditionTimeline[insertPos].Updates[update.first] += update.second;
            }
            return;
        }

        // 插入到 insertPos 之后（保持时间戳升序）
        ConditionTimeline.insert(ConditionTimeline.begin() + insertPos + 1,
                                 ConditionTimelineEntry(timestamp, updates));
    }

    // 移除已执行事件在时刻表中的条目（事件执行时调用，其变化量已并入 ConditionValues）
    // 参数与 AddConditionTimelineEntry 相同：事件时间戳 + 该事件的条件变化量
    void RemoveConditionTimelineEntry(int timestamp, const std::map<int, int>& updates)
    {
        if (updates.empty() || ConditionTimeline.empty()) return;

        int idx = FindFirstIndexWithTimestampEQ(timestamp);
        if (idx < 0) return;

        // 从该条目的 Updates 中扣除本事件的变化量（同时间戳多个事件已合并）
        for (const auto& u : updates)
        {
            std::map<int, int>::iterator it = ConditionTimeline[idx].Updates.find(u.first);
            if (it != ConditionTimeline[idx].Updates.end())
            {
                it->second -= u.second;
                if (it->second == 0) ConditionTimeline[idx].Updates.erase(it);
            }
        }

        // 条目为空则移除
        if (ConditionTimeline[idx].Updates.empty())
            ConditionTimeline.erase(ConditionTimeline.begin() + idx);
    }

    // 根据条件要求（支持多个条件）查找符合条件的时间戳
    // constraint: 时间约束，限定搜索范围在 [EarliestTime, LatestTime] 内
    int AssignTimeStamp(int preferredTime, const std::vector<ConditionRequirement>& reqs,
                        const std::map<int, int>& conditionValues,
                        const TimeConstraint& constraint,
                        SearchMode mode = SEARCH_FORWARD)
    {
        // 快速路径：无前置条件的事件（如步行完成类转移）不涉及资源冲突，直接返回最早时间
        // 兜底用
        if (reqs.empty())
            return preferredTime;

        // 过期条目统一由 EventQueue::TrimTimelineBefore（每 tick 排空后）裁剪，这里只读不写（C07）

        // 边界情况：时刻表为空（无未执行事件占用条件）
        if (ConditionTimeline.empty())
        {
            // 直接检查所有条件要求的初始值
            for (const auto& req : reqs)
            {
                int initValue = 0;
                auto it = conditionValues.find(req.ConditionID);
                if (it != conditionValues.end())
                {
                    initValue = it->second;
                }
                if (!CheckCondition(initValue, req))
                {
                    return -1;
                }
            }
            return preferredTime;
        }

        switch (mode)
        {
        case SEARCH_FORWARD:
            return SearchForward(preferredTime, reqs, conditionValues, constraint);
        case SEARCH_BACKWARD:
            return SearchBackward(preferredTime, reqs, conditionValues, constraint);
        case SEARCH_NEAREST_AFTER:
            return SearchNearestAfter(preferredTime, reqs, conditionValues, constraint);
        default:
            return -1;
        }
    }

private:
    // 时刻表数据：按时间戳升序排列
    std::vector<ConditionTimelineEntry> ConditionTimeline;

    // ==================== 时刻表二分查找辅助 ====================

    // 最后一个 Timestamp <= t 的条目下标；无则 -1
    int FindLastIndexWithTimestampLE(int t) const
    {
        int lo = 0, hi = static_cast<int>(ConditionTimeline.size()) - 1, ans = -1;
        while (lo <= hi)
        {
            int mid = lo + (hi - lo) / 2;
            if (ConditionTimeline[mid].Timestamp <= t) { ans = mid; lo = mid + 1; }
            else hi = mid - 1;
        }
        return ans;
    }

    // 第一个 Timestamp >= t 的条目下标；无则 size
    int FindFirstIndexWithTimestampGE(int t) const
    {
        int lo = 0, hi = static_cast<int>(ConditionTimeline.size()) - 1;
        int ans = static_cast<int>(ConditionTimeline.size());
        while (lo <= hi)
        {
            int mid = lo + (hi - lo) / 2;
            if (ConditionTimeline[mid].Timestamp >= t) { ans = mid; hi = mid - 1; }
            else lo = mid + 1;
        }
        return ans;
    }

    // 第一个 Timestamp == t 的条目下标；无则 -1
    int FindFirstIndexWithTimestampEQ(int t) const
    {
        int lo = 0, hi = static_cast<int>(ConditionTimeline.size()) - 1, ans = -1;
        while (lo <= hi)
        {
            int mid = lo + (hi - lo) / 2;
            if (ConditionTimeline[mid].Timestamp < t) lo = mid + 1;
            else if (ConditionTimeline[mid].Timestamp > t) hi = mid - 1;
            else { ans = mid; hi = mid - 1; }   // 继续向左找第一个相等
        }
        return ans;
    }

    // 将 [0, index] 条目（含）的 Updates 累加到 out（按需计算累积变化量）
    void AccumulateRange(int index, std::map<int, int>& out) const
    {
        for (int i = 0; i <= index; ++i)
        {
            for (const auto& update : ConditionTimeline[i].Updates)
            {
                out[update.first] += update.second;
            }
        }
    }

    // 将条目的 Updates 从 out 中扣除（用于反向搜索的增量维护）
    void SubtractUpdates(const std::map<int, int>& updates, std::map<int, int>& out) const
    {
        for (const auto& u : updates)
        {
            std::map<int, int>::iterator it = out.find(u.first);
            if (it != out.end())
            {
                it->second -= u.second;
                if (it->second == 0) out.erase(it);
            }
        }
    }

    // 基于指定累积变化量检查所有条件要求是否满足
    bool CheckAllConditionsWithValues(const std::map<int, int>& cumulative,
                                      const std::vector<ConditionRequirement>& reqs,
                                      const std::map<int, int>& conditionValues) const
    {
        for (const auto& req : reqs)
        {
            int condValue = 0;
            std::map<int, int>::const_iterator it = conditionValues.find(req.ConditionID);
            if (it != conditionValues.end()) condValue = it->second;
            std::map<int, int>::const_iterator dit = cumulative.find(req.ConditionID);
            if (dit != cumulative.end()) condValue += dit->second;
            if (!CheckCondition(condValue, req)) return false;
        }
        return true;
    }

    // 从前往后搜索最早满足条件的时间戳，限定在 [EarliestTime, LatestTime] 范围内
    // 条件在时刻表条目之间恒定，故候选时间点为 actualStart 与各条目时间戳；
    // 累积变化量沿条目增量维护，避免重复扫描
    int SearchForward(int preferredTime, const std::vector<ConditionRequirement>& reqs,
                      const std::map<int, int>& conditionValues,
                      const TimeConstraint& constraint) const
    {
        // 实际搜索起始时间 = max(preferredTime, constraint.EarliestTime)
        int actualStart = (preferredTime > constraint.EarliestTime) ? preferredTime : constraint.EarliestTime;
        int latestTime = constraint.LatestTime;
        if (actualStart > latestTime) return -1;

        // 1) 检查 actualStart 本身：累积所有 Timestamp <= actualStart 的未执行事件变化量
        std::map<int, int> cumulative;
        int i = FindLastIndexWithTimestampLE(actualStart);
        AccumulateRange(i, cumulative);
        if (CheckAllConditionsWithValues(cumulative, reqs, conditionValues))
            return actualStart;

        // 2) 向后扫描条目 (actualStart, latestTime]：条目时间戳即条件变化点，增量累加
        for (++i; i < static_cast<int>(ConditionTimeline.size()) && ConditionTimeline[i].Timestamp <= latestTime; ++i)
        {
            for (const auto& update : ConditionTimeline[i].Updates)
            {
                cumulative[update.first] += update.second;
            }
            if (CheckAllConditionsWithValues(cumulative, reqs, conditionValues))
                return ConditionTimeline[i].Timestamp;
        }

        // 未找到满足条件的时间戳
        return -1;
    }

    // 从后往前搜索最晚满足条件的时间戳，限定在 [EarliestTime, LatestTime] 范围内
    // 条件在时刻表条目之间恒定，故候选时间点为 actualEnd 与各条目时间戳；
    // 累积变化量沿条目递减维护，避免重复扫描
    int SearchBackward(int preferredTime, const std::vector<ConditionRequirement>& reqs,
                       const std::map<int, int>& conditionValues,
                       const TimeConstraint& constraint) const
    {
        // 实际搜索结束时间 = min(preferredTime, constraint.LatestTime)
        int actualEnd = (preferredTime < constraint.LatestTime) ? preferredTime : constraint.LatestTime;
        int earliestTime = constraint.EarliestTime;
        if (actualEnd < earliestTime) return -1;

        // 1) 检查 actualEnd 本身
        std::map<int, int> cumulative;
        int i = FindLastIndexWithTimestampLE(actualEnd);
        AccumulateRange(i, cumulative);
        if (CheckAllConditionsWithValues(cumulative, reqs, conditionValues))
            return actualEnd;

        // 2) 向前扫描条目 [earliestTime, actualEnd)：条目时间戳即条件变化点，增量递减
        for (; i >= 0 && ConditionTimeline[i].Timestamp >= earliestTime; --i)
        {
            // 当前 cumulative 已含条目 i 的变化量（含 i 自身，同一时间戳冲突语义）
            if (CheckAllConditionsWithValues(cumulative, reqs, conditionValues))
                return ConditionTimeline[i].Timestamp;
            SubtractUpdates(ConditionTimeline[i].Updates, cumulative);
        }

        // 未找到满足条件的时间戳
        return -1;
    }

    // 搜索最靠近给定时间的时间戳，限定在 [EarliestTime, LatestTime] 范围内
    int SearchNearestAfter(int preferredTime, const std::vector<ConditionRequirement>& reqs,
                           const std::map<int, int>& conditionValues,
                           const TimeConstraint& constraint) const
    {
        // 使用 SearchForward 查找最早 >= preferredTime 的满足条件的条目
        int forwardTS = SearchForward(preferredTime, reqs, conditionValues, constraint);

        // 使用 SearchBackward 查找最晚 <= preferredTime 的满足条件的条目
        int backwardTS = SearchBackward(preferredTime, reqs, conditionValues, constraint);

        // 比较两者与 preferredTime 的距离，返回更接近的
        if (forwardTS == -1 && backwardTS == -1)
        {
            return -1;
        }
        else if (forwardTS == -1)
        {
            return backwardTS;
        }
        else if (backwardTS == -1)
        {
            return forwardTS;
        }
        else
        {
            int forwardDist = (forwardTS > preferredTime) ? (forwardTS - preferredTime) : (preferredTime - forwardTS);
            int backwardDist = (backwardTS > preferredTime) ? (backwardTS - preferredTime) : (preferredTime - backwardTS);
            return (forwardDist < backwardDist) ? forwardTS : backwardTS;
        }
    }

    // 检查条件值是否满足要求
    bool CheckCondition(int condValue, const ConditionRequirement& req) const
    {
        switch (req.Op)
        {
        case COND_EQ:
            return (condValue == req.Value);
        case COND_NE:
            return (condValue != req.Value);
        case COND_LT:
            return (condValue < req.Value);
        case COND_LE:
            return (condValue <= req.Value);
        case COND_GT:
            return (condValue > req.Value);
        case COND_GE:
            return (condValue >= req.Value);
        default:
            return false;
        }
    }
};

// ==================== 待办：把"批次事件的自调度"收口到 EventQueue ====================
// 现状（事件2/19/26/33 各自实现一遍）：
//   EnterPlatform(2)          -> PassengerGenerationEvents.h:218、:302 重排自己
//   BoardingProcessing(19)    -> BoardingAlightingEvents.h:257 重排自己
//   AlightingProcessing(26)   -> BoardingAlightingEvents.h:624 重排自己
//   LeaveStationProcessing(33)-> LeaveStationEvents.h:78、:165 重排自己
// 每处都在重复同一套动作：new 同类型事件 + 拷 Timestamp/EarliestTime/LatestTime/
//   TimeArrangementReq + 重新赋 PRIORITY_LOWEST + 复制 PreconditionID + 更新各自的
//   *ScheduleMap 去重。四处重复，改一处极易漏改另外三处；delay 语义散落；而且自调度事件
//   继承了前置条件，条件不满足时"当前事件 + 1 秒后的重试"会被一起丢弃。
// 目标：由 EventQueue 统一提供"下一拍重排"接口（例如 EnqueueRetry(cur, delay)），
//   事件类只声明"要不要重排、间隔多久"；去重键（事件类型 + 站台 + 时间戳）也由队列统一维护，
//   从而可以删掉 Event2/Boarding/Alighting/LeaveScheduleMap 四张表。
// 约束：保持 PRIORITY_LOWEST(-1) 与 PreconditionID 的复制语义；默认 delay = 1s；
//   不改变"Timestamp 升序、同刻 Priority 降序"的执行顺序；重构完成后报告应与当前逐行一致。

// 优先队列比较器（按Timestamp升序，Timestamp相同时Priority降序）
struct EventCompare {
    bool operator()(const EventNode* a, const EventNode* b) const {
        if (a->Timestamp == b->Timestamp) {
            return a->Priority < b->Priority;  // Priority越高越优先
        }
        return a->Timestamp > b->Timestamp;     // Timestamp越小越优先
    }
};

class EventQueue {
public:
    // 构造函数
    EventQueue()
        : QueueLock(false)
        , CurrentTime(0)
        , EventCount(0)
        , RescheduleCount(0)
    {
    }

    // 属性
    std::priority_queue<EventNode*, std::vector<EventNode*>, EventCompare> Queue;  // 最小堆优先队列
    bool QueueLock;                         // 队列锁，防止并发操作冲突
    int CurrentTime;                        // 当前仿真时间
    int EventCount;                         // 队列中事件总数
    int RescheduleCount;                    // 重调度次数统计

    // 条件占用时刻表管理器
    ConditionTimelineManager TimelineManager;

    // 函数声明
    void Reset()                           // 重置队列
    {
        // 清空优先队列
        while (!Queue.empty())
        {
            Queue.pop();
        }
        QueueLock = false;
        CurrentTime = 0;
        EventCount = 0;
        RescheduleCount = 0;

        // 重置条件占用时刻表
        TimelineManager.Reset();
    }

    // 裁剪条件占用时刻表中的过期条目（C07：由 Simulation::ProcessDueEvents 每 tick 调用）
    void TrimTimelineBefore(int t)
    {
        TimelineManager.TrimBefore(t);
    }

    bool Enqueue(EventNode* event)         // 入队（普通入队，直接使用事件已有时间戳）
    {
        if (event == nullptr)
        {
            return false;
        }

        // 将事件加入优先队列
        Queue.push(event);
        EventCount++;

        // 更新当前仿真时间
        if (event->Timestamp > CurrentTime)
        {
            CurrentTime = event->Timestamp;
        }

        return true;
    }

    bool Enqueue(EventNode* event, int simulationTime, const std::map<int, int>& conditionValues)  // 入队（含时间戳分配）
    {
        if (event == nullptr)
        {
            return false;
        }

        int preferredTime;
        int timestamp;

        // 条件分配口径：Priority <= 0 的事件都参与条件分配（含 LOWEST(-1) 的批次事件 2/19/26/33）。
        // 前提是"释放侧在入队时可见"：事件44 入队时会把配对 45 的释放变化按 Timestamp+duration
        // 预登记进时刻表（DelayedConditionUpdates），因此 -1 事件检查 [T+1,T+1] 时能看到 T+1 的释放，
        // 不会因"只看到占用、看不到释放"被误丢。
        // 相关待办（自调度收口到 EventQueue）见本文件 class EventQueue 上方的说明。
        if (event->Priority <= 0)
        {
            // 优先级为 0，通过 AssignTimeStamp 分配时间戳
            ConditionTimelineManager::SearchMode mode;

            if (event->Constraint.TimeArrangementReq == -1)
            {
                mode = ConditionTimelineManager::SEARCH_FORWARD;
                preferredTime = std::max(0, event->Constraint.EarliestTime);
            }
            else if (event->Constraint.TimeArrangementReq == INF)
            {
                mode = ConditionTimelineManager::SEARCH_BACKWARD;
                preferredTime = std::min(simulationTime, event->Constraint.LatestTime);
            }
            else
            {
                mode = ConditionTimelineManager::SEARCH_NEAREST_AFTER;
                preferredTime = event->Constraint.TimeArrangementReq;
            }

            // 通过条件时刻表管理器分配时间戳
            timestamp = TimelineManager.AssignTimeStamp(
                preferredTime,
                event->PreconditionID,
                conditionValues,
                event->Constraint,
                mode
            );
            if (timestamp == -1)
            {
                // 无法在约束窗口内分配满足条件的时间戳：显式丢弃并记录（C07）
                DebugLog("事件队列", "无法在约束窗口内分配时间戳，丢弃事件 ID=" +
                         std::to_string(event->EventID) + " UID=" + std::to_string(event->EventUID) +
                         " 窗口=[" + std::to_string(event->Constraint.EarliestTime) + "," +
                         std::to_string(event->Constraint.LatestTime) + "]", CurrentTime);
                delete event;
                return false;
            }
        }
        else
        {
            if (event->Constraint.TimeArrangementReq == -1)
            {
                preferredTime = std::max(0, event->Constraint.EarliestTime);
            }
            else if (event->Constraint.TimeArrangementReq == INF)
            {
                preferredTime = std::min(simulationTime, event->Constraint.LatestTime);
            }
            else
            {
                preferredTime = event->Constraint.TimeArrangementReq;
            }
            // 优先级不为0，直接使用preferredTime
            timestamp = preferredTime;
        }

        // 更新条件占用时刻表：记录事件的时间戳及其对条件的影响
        // 本事件的占用侧变化（45 由 44 预登记，跳过自身登记）
        if (!event->SkipConditionTimelineEntry && !event->ConditionUpdates.empty())
        {
            TimelineManager.AddConditionTimelineEntry(timestamp, event->ConditionUpdates);
        }
        // 释放侧延迟预登记（44 入队时即把 Timestamp+offset 的释放变化写入时刻表，
        // 使后续事件在入队时能看见"未来释放"）
        if (event->DelayedConditionOffset > 0 && !event->DelayedConditionUpdates.empty())
        {
            TimelineManager.AddConditionTimelineEntry(timestamp + event->DelayedConditionOffset,
                                                      event->DelayedConditionUpdates);
        }

        // 设置事件时间戳
        event->Timestamp = timestamp;

        // 将事件加入优先队列
        Queue.push(event);
        EventCount++;

        // 更新当前仿真时间
        if (timestamp > CurrentTime)
        {
            CurrentTime = timestamp;
        }

        return true;
    }

    EventNode* Dequeue()                   // 出队（含条件校验）
    {
        if (Queue.empty())
        {
            return nullptr;
        }

        EventNode* event = Queue.top();
        Queue.pop();
        EventCount--;

        // 更新当前仿真时间
        if (event->Timestamp > CurrentTime)
        {
            CurrentTime = event->Timestamp;
        }

        return event;
    }

    EventNode* Peek() const                // 查看队首事件
    {
        if (Queue.empty())
        {
            return nullptr;
        }
        return Queue.top();
    }

    bool IsEmpty() const                   // 检查队列是否为空
    {
        return Queue.empty();
    }

    int GetEventCount() const              // 获取事件总数
    {
        return EventCount;
    }

    void Lock()                            // 加锁
    {
        QueueLock = true;
    }

    void Unlock()                          // 解锁
    {
        QueueLock = false;
    }


    int GetRescheduleCount() const         // 获取重调度次数
    {
        return RescheduleCount;
    }

    bool RescheduleEvent(EventNode* event) // 重调度事件
    {
        if (event == nullptr)
        {
            return false;
        }

        // 重新入队（当前时间戳不变，通过优先级重新排序）
        Queue.push(event);
        EventCount++;
        RescheduleCount++;
        return true;
    }

    void AdvanceTime(int timeStep)         // 推进仿真时间
    {
        CurrentTime += timeStep;
    }

    void Clear()                           // 清空队列
    {
        while (!Queue.empty())
        {
            Queue.pop();
        }
        EventCount = 0;
    }
};

#endif // EVENTQUEUE_H
