#ifndef EVENTNODE_H
#define EVENTNODE_H

#include "Common.h"
#include <string>
#include <vector>
#include <map>

// 时间约束结构
struct TimeConstraint {
    int EarliestTime;       // 最早执行时间
    int LatestTime;         // 最晚执行时间
    int Duration;           // 事件持续时间
    int TimeArrangementReq; // 事件时间安排要求，-1为尽可能早，INF为尽可能晚，0~INF为尽可能靠近该时间

    TimeConstraint() : EarliestTime(0), LatestTime(0), Duration(-1), TimeArrangementReq(0) {}
    TimeConstraint(int earliest, int latest, int duration)
        : EarliestTime(earliest), LatestTime(latest), Duration(duration), TimeArrangementReq(0) {}
};

// 条件比较操作符
enum ConditionCompareOp {
    COND_EQ = 0,    // 等于 (==)
    COND_NE = 1,    // 不等于 (!=)
    COND_LT = 2,    // 小于 (<)
    COND_LE = 3,    // 小于等于 (<=)
    COND_GT = 4,    // 大于 (>)
    COND_GE = 5     // 大于等于 (>=)
};

// 条件要求：用于查询条件占用时刻表
struct ConditionRequirement {
    int ConditionID;            // 条件ID
    ConditionCompareOp Op;      // 比较操作符
    int Value;                  // 比较值

    ConditionRequirement()
        : ConditionID(0), Op(COND_EQ), Value(0) {}
    ConditionRequirement(int condID, ConditionCompareOp op, int val)
        : ConditionID(condID), Op(op), Value(val) {}
};

// 事件基类
class EventNode {
public:
    // 虚析构：EventQueue 在"无法分配时间戳"等失败路径上会 delete 事件对象，
    // 必须通过基类指针正确调用派生类析构（C07）
    virtual ~EventNode() {}

    // 构造函数
    EventNode()
        : EventCategory(0)
        , EventStage(0)
        , EventTime(0)
        , EventID(0)
        , EventUID(0)
        , Priority(0)
        , EntityType(0)
        , Status(EVENT_PENDING)
        , AssociatedEndEventUID(-1)
        , AssociatedEndEvent(nullptr)
        , Reschedulable(false)
        , RescheduleCount(0)
        , Timestamp(0)
    {
    }

    EventNode(int eventID, int eventType, int eventStage, int priority)
        : EventCategory(0)
        , EventStage(eventStage)
        , EventTime(0)
        , EventID(0)
        , EventUID(eventID)
        , Priority(priority)
        , EntityType(eventType)
        , Status(EVENT_PENDING)
        , AssociatedEndEventUID(-1)
        , AssociatedEndEvent(nullptr)
        , Reschedulable(false)
        , RescheduleCount(0)
        , Timestamp(0)
    {
    }

    EventNode(int eventIDValue, int eventUIDValue, int eventType, int eventStage, int priority)
        : EventCategory(0)
        , EventStage(eventStage)
        , EventTime(0)
        , EventID(eventIDValue)
        , EventUID(eventUIDValue)
        , Priority(priority)
        , EntityType(eventType)
        , Status(EVENT_PENDING)
        , AssociatedEndEventUID(-1)
        , AssociatedEndEvent(nullptr)
        , Reschedulable(false)
        , RescheduleCount(0)
        , Timestamp(0)
    {
    }

    // 基础信息字段
    int EventCategory;                      // 事件类别：0 正常，1 异常
    std::string EventCategoryStr;           // 事件类别字符串（如"脱轨"、"到站"）
    int EventStage;                         // 事件阶段：0 开始，1 结束，-1 瞬时
    int EventTime;                          // 事件时间（硬性时间约束）

    // 标识与排序字段
    int EventID;                             // 事件ID
    int EventUID;                            // 全局唯一事件ID
    int Priority;                           // 事件优先级

    // 关联与状态字段
    std::string EntityRef;                  // 关联实体指针
    int EntityType;                         // 关联实体类型
    EventStatus Status;                     // 事件状态
    int AssociatedEndEventUID;               // 关联结束事件ID（开始事件专用）
    EventNode* AssociatedEndEvent;          // 关联结束事件指针（开始事件专用，由Execute()设置）

    // 触发与依赖字段
    std::vector<ConditionRequirement> PreconditionID;  // 事件触发前置条件列表（条件要求形式）
    bool Reschedulable;                     // 事件可重调度标识
    int RescheduleCount;                    // 已重调度次数

    // 时间相关
    int Timestamp;                          // 事件计划执行时间
    TimeConstraint Constraint;              // 时间约束

    // 条件更新（由事件Execute()填充，Simulation UpdateConditions()应用）
    std::map<int, int> ConditionUpdates;    // 条件ID -> 数值变化量（delta）

    // 释放侧"延迟预登记"（事件44 使用）：
    //   事件44 入队时除登记自身的占用（Timestamp）外，还按 Timestamp+DelayedConditionOffset
    //   预登记其配对的释放侧变化，使后续事件在入队时能"看见"未来的释放（如 T+1 的闸机 +1）。
    //   配对的 45 入队时不再重复登记（SkipConditionTimelineEntry=true）。
    std::map<int, int> DelayedConditionUpdates;
    int DelayedConditionOffset = -1;         // >0：按 Timestamp+offset 预登记；-1 表示无
    bool SkipConditionTimelineEntry = false; // true：自身 ConditionUpdates 不登记时刻表（45 用）

    // 影响与日志字段
    int ImpactScope;                        // 事件影响范围

    // 函数声明
    void Reset()                           // 重置事件属性
    {
        EventCategory = 0;
        EventCategoryStr.clear();
        EventStage = 0;
        EventTime = 0;
        EventID = 0;
        Priority = 0;
        EntityRef.clear();
        EntityType = 0;
        Status = EVENT_PENDING;
        AssociatedEndEventUID = -1;
        AssociatedEndEvent = nullptr;
        PreconditionID.clear();
        Reschedulable = false;
        RescheduleCount = 0;
        Timestamp = 0;
        Constraint = TimeConstraint();
        ConditionUpdates.clear();
    }

    void SetEventID(int eventID) { EventID = eventID; }                // 设置事件ID
    void SetStatus(EventStatus newStatus) { Status = newStatus; }  // 设置状态
    void SetTimestamp(int timestamp) { Timestamp = timestamp; }       // 设置时间戳
    void AddPrecondition(const ConditionRequirement& req) { PreconditionID.push_back(req); }  // 添加前置条件要求
    bool IsBeginEvent() const { return (EventStage == EVENT_BEGIN); }  // 是否为开始事件
    bool IsEndEvent() const { return (EventStage == EVENT_END); }      // 是否为结束事件
    bool IsAtomicEvent() const { return (EventStage == EVENT_ATOMIC); }  // 是否为瞬时事件
    bool IsAbnormalEvent() const { return (EventCategory == CATEGORY_ABNORMAL); }  // 是否为异常事件
    void SetAssociatedEndEvent(EventNode* endEvent) { AssociatedEndEvent = endEvent; }  // 设置关联结束事件指针
    virtual void Execute() = 0;             // 纯虚函数：执行事件

    // 条件判断接口
    // 判断指定前置条件ID是否满足，返回 true=满足，false=不满足
    // 子类应重写此方法实现与具体事件类型相关的条件判断逻辑
    virtual bool CheckCondition(int conditionID, const std::map<int, int>& conditionValues) const
    {
        // 默认实现：检查指定条件ID在 conditionValues 中是否存在且值不为0
        // 若不存在，返回 false（条件不满足）
        std::map<int, int>::const_iterator it = conditionValues.find(conditionID);
        if (it == conditionValues.end())
        {
            return false;
        }
        // 条件值 > 0 表示条件满足
        return (it->second > 0);
    }
};

#endif // EVENTNODE_H
