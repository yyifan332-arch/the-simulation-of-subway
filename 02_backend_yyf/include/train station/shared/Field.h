#ifndef FIELD_H
#define FIELD_H

#include <vector>

// ==================== 区间（Field）接口契约 ====================
// 分工边界：
//   - 区间实体（Field）由**区间模块**实现与持有，本分工（Line/Station）**不内嵌区间对象**，
//     只保存区间 ID 引用，并通过本文件的抽象接口读取区间静态参数与实时状态。
//   - 区间模块实现方式：class Field : public IField { ... }，然后调用
//     Line::RegisterField(fieldID, fieldPtr) / FieldRegistry 完成挂接（只登记指针，不接管所有权）。
//   - 本文件只定义"我方需要区间提供什么"，不定义区间内部实现，因此不会与区间模块的类冲突。
//
// 单位约定（与全系统一致）：
//   长度 = 米(int)、速度 = km/h(int)、时间/间隔 = 秒(int)、客流 = 人(int)
class IField {
public:
    virtual ~IField() {}

    // ---------- 基础标识与拓扑主键 ----------
    virtual int GetFieldID() const = 0;              // 区间全局ID（由 Line 的 ID 约定分配）
    virtual int GetMainLineID() const = 0;           // 所属主线路ID
    virtual int GetPrevStationID() const = 0;        // 关联前序车站ID
    virtual int GetNextStationID() const = 0;        // 关联后序车站ID
    virtual int GetRunDirection() const = 0;         // 运行方向：1=上行, -1=下行
    virtual int GetSectionType() const = 0;          // 区段类型：0=正线, 1=隧道, 2=高架
    virtual int GetOppositeFieldID() const = 0;      // 平行对向区间ID（无则 -1）

    // ---------- 静态参数：几何 / 牵引 / 运行时分 ----------
    virtual int GetTrackLength() const = 0;          // 区间轨道总长度（米）
    virtual int GetDesignSpeedLimit() const = 0;     // 区间设计最高限速（km/h）
    virtual int GetEmptyRunTime() const = 0;         // 空载标准运行时分（秒）
    virtual int GetFullRunTime() const = 0;          // 满载标准运行时分（秒）
    virtual int GetMinTrackingHeadway() const = 0;   // 区间最小追踪安全间隔（秒）
    virtual bool IsDownhillGrade() const = 0;        // 是否含下坡坡段（坡度数组的简化读接口）
    virtual int GetGradeCount() const = 0;           // 坡度数组长度
    virtual int GetGradeByIndex(int index) const = 0;// 坡度数组逐项读取（千分数）

    // ---------- 实时状态：占用 / 封锁 / 待避 ----------
    virtual bool IsBlocked() const = 0;                        // 区间封锁状态
    virtual int GetOccupyingTrainCount() const = 0;            // 当前占用列车数
    virtual std::vector<int> GetOccupyingTrainIDs() const = 0; // 占用列车ID数组
    virtual bool IsOccupiedBy(int trainID) const = 0;          // 指定列车是否占用本区间
    virtual int GetTrainPositionOf(int trainID) const = 0;     // 列车区间位置（米；无则 -1）
    virtual std::vector<int> GetWaitingTrainIDs() const = 0;   // 待避等待列车ID数组

    // ---------- 断面客流统计 ----------
    virtual int GetCurrentSectionFlow() const = 0;                 // 当前实时单向断面客流量（人）
    virtual int GetSectionFlowAt(int timeIndex) const = 0;         // 分时段断面客流时序数组读取

    // ---------- 写入接口（由列车/信号/调度模块调用） ----------
    virtual void Occupy(int trainID) = 0;                  // 列车驶入：登记占用
    virtual void Release(int trainID) = 0;                 // 列车驶出：解除占用
    virtual void UpdateTrainPosition(int trainID, int pos) = 0;  // 更新列车区间位置
    virtual void SetBlocked(bool blocked) = 0;             // 设置区间封锁状态
    virtual void AddWaitingTrain(int trainID) = 0;          // 登记待避等待列车
    virtual void RemoveWaitingTrain(int trainID) = 0;       // 解除待避等待登记
    virtual void SetCurrentSectionFlow(int flow) = 0;       // 写入当前断面客流量

    // ---------- 运行能力判定（供列车/信号/调度模块调用） ----------
    // 默认实现保持接口向后兼容；FieldModel 覆盖为"封锁 + 占用 + 追踪间隔"的完整判定。
    virtual bool CanEnterAt(int time) const
    {
        (void)time;
        return !IsBlocked() && GetOccupyingTrainCount() == 0;
    }
    virtual void BeginOccupation(int trainID, int time)
    {
        (void)time;
        Occupy(trainID);
    }
    virtual void EndOccupation(int trainID, int time)
    {
        (void)time;
        Release(trainID);
    }
};

#endif // FIELD_H
