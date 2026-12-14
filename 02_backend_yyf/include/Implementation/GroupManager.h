#ifndef GROUPMANAGER_H
#define GROUPMANAGER_H

#include "../Common/Common.h"
#include "../Common/Passenger.h"
#include "../Common/PassengerGroup.h"

// ==================== 分组管理函数 ====================
// 纯数据结构操作（不触发事件），基于 Simulation::Groups / GroupIndex 容器实现。
// 事件触发（如归入下车队列/离站队列等）由调用方完成。
// 注意：本头文件必须在事件头文件（PassengerGenerationEvents.h 等）之前引入，
//       以保证各事件内联函数能直接调用以下分组函数。

// 组接受新成员的时间窗口（秒）：统一按分组时间窗口（列车下车组已取消）
/*待添加:不同场景时间窗口不同*/
inline int GetGroupAcceptWindow(int locationType)
{
    (void)locationType;   // 参数保留（兼容调用方传位置类型）
    return TIME_WINDOW_THRESHOLD;
}

// 将乘客从当前组摘除；组空时回收（从索引与组表移除）
inline void RemovePassengerFromGroup(Simulation& sim, Passenger& passenger, int currentTime)
{
    if (passenger.GroupID == -1)
    {
        // 查找失败：乘客未分组（GroupID=-1），无组可摘除
        DebugLog("错误", "移除分组失败: 乘客ID=" + std::to_string(passenger.PassengerID) +
                 " 未分组(GroupID=-1)，忽略移除请求", currentTime);
        return;
    }
    int gid = passenger.GroupID;
    passenger.GroupID = -1;
    std::map<int, PassengerGroup>::iterator gIt = sim.Groups.find(gid);
    if (gIt == sim.Groups.end())
    {
        // 查找失败：组已不存在（组表无该组，索引可能悬挂）
        DebugLog("错误", "移除分组失败: 组ID=" + std::to_string(gid) +
                 " 在组表中不存在(乘客ID=" + std::to_string(passenger.PassengerID) +
                 ")，仅复位其组ID，组索引不再维护", currentTime);
        return;
    }
    PassengerGroup& g = gIt->second;
    for (std::vector<int>::iterator it = g.PassengerIDs.begin(); it != g.PassengerIDs.end(); ++it)
    {
        if (*it == passenger.PassengerID)
        {
            g.PassengerIDs.erase(it);
            break;
        }
    }
    if (g.PassengerIDs.empty())
    {
        // 回收空组
        GroupKey key(g.LocationType, g.LocationID, g.SegmentEndID);
        std::map<GroupKey, int>::iterator idxIt = sim.GroupIndex.find(key);
        if (idxIt != sim.GroupIndex.end() && idxIt->second == gid)
            sim.GroupIndex.erase(idxIt);
        sim.Groups.erase(gid);
        DebugLog("分组管理", "回收空组 " + std::to_string(gid), currentTime);
    }
}

// 分组点归组：定位/创建分组并将乘客并入；不满足窗口/容量/状态则另起新组。
// 位置迁移：若乘客已在其他组，先摘除旧组身份。
// 返回乘客最终所属 GroupID（-1=未分组）
inline int AddPassengerToGroup(Simulation& sim, Passenger& passenger,
                               int locationType, int locationID,
                               int segmentEndID, int currentTime)
{
    if (sim.CurrentGroupMode == GROUP_MODE_NONE)
        return -1;

    // 位置迁移：先摘除旧组身份
    if (passenger.GroupID != -1)
        RemovePassengerFromGroup(sim, passenger, currentTime);

    GroupKey key(locationType, locationID, segmentEndID);
    int gid = -1;

    // 定位现有分组
    std::map<GroupKey, int>::iterator it = sim.GroupIndex.find(key);
    if (it != sim.GroupIndex.end())
    {
        std::map<int, PassengerGroup>::iterator gIt = sim.Groups.find(it->second);
        if (gIt != sim.Groups.end())
        {
            PassengerGroup& g = gIt->second;
            int window = GetGroupAcceptWindow(g.LocationType);
            // 空组视为窗口内（允许重新聚簇）
            bool windowOk = (g.GetGroupSize() == 0)
                            || (std::abs(currentTime - g.SceneTime) <= window);
            if (g.AcceptingMembers() && windowOk)
                gid = g.GroupID;
        }
        else
        {
            sim.GroupIndex.erase(it);   // 清理悬挂索引
        }
    }

    // 未命中或不可接受：创建新分组（覆盖索引指向最新组；旧组成员收尾后回收）
    if (gid == -1)
    {
        gid = sim.NextGroupID++;
        PassengerGroup g;
        g.GroupID = gid;
        g.LocationType = locationType;
        g.LocationID = locationID;
        g.SegmentEndID = segmentEndID;
        g.Status = GetGroupBaseStatus(locationType);
        g.SceneTime = currentTime;      // 场景时间 = 创建时刻（时间窗口基准）
        /*待确认*/
        g.CarIndex = gid % COND_TRAIN_CAR_COUNT;   // 分配车厢（每列车每车厢独立车门容量）
        sim.Groups[gid] = g;
        sim.GroupIndex[key] = gid;
        DebugLog("分组管理", "创建组 " + std::to_string(gid) +
                 " (位置类型=" + std::to_string(locationType) +
                 " 位置=" + std::to_string(locationID) +
                 " 段结束=" + std::to_string(segmentEndID) + ")", currentTime);
    }

    // 并入组
    std::map<int, PassengerGroup>::iterator gIt2 = sim.Groups.find(gid);
    if (gIt2 == sim.Groups.end())
    {
        // 查找失败：新建组未写入组表（不应发生）
        DebugLog("错误", "并入组失败: 组ID=" + std::to_string(gid) +
                 " 在组表中不存在(乘客ID=" + std::to_string(passenger.PassengerID) +
                 ")，乘客未分组并入", currentTime);
        return -1;
    }
    PassengerGroup& g2 = gIt2->second;
    g2.PassengerIDs.push_back(passenger.PassengerID);
    passenger.GroupID = gid;
    return gid;
}

// 位置迁移重组：从旧组摘除并归入新组（进站完成/下车完成两个分组点调用）
inline int RegroupPassenger(Simulation& sim, Passenger& passenger,
                            int newLocationType, int newLocationID,
                            int newSegmentEndID, int currentTime)
{
    return AddPassengerToGroup(sim, passenger, newLocationType, newLocationID,
                               newSegmentEndID, currentTime);
}

#endif // GROUPMANAGER_H
