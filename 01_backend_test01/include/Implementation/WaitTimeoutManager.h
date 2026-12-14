#ifndef WAITTIMEOUTMANAGER_H
#define WAITTIMEOUTMANAGER_H

#include <list>
#include <map>

// ==================== 乘客等待超时弃乘管理 ====================
// 规则：
//   1) 入队：乘客**生成时**与**下车且未到达目的地（换乘）时**，按（当前仿真时刻 + 最大等待时间）
//      加入全局等待超时队列（WaitTimeoutQueue[时刻] = 同刻乘客ID链表，同一时刻链式存储）。
//   2) 检测：每 tick（ProcessDueEvents 之后）检测当前时刻队列；有乘客则使其在**当前站**出站
//      （正常出站流程，走向出站口）并记录弃乘原因（离站完成时正式转为弃乘状态）。
//   3) 移除：乘客**上车完成**（进入列车）与**下车进入目标站台**（下车完成）时从该队列移除（幂等）；
//      换乘乘客在移除后立即按新超时重新入队。
// 依赖：Simulation 完整定义之后包含（见 Simulation.h 末尾），可使用 AddPassengerToPlatform 等函数。

// 加入等待超时队列：超时时刻 = 当前仿真时刻 + 乘客最大等待时间
inline void AddToWaitTimeout(Simulation& sim, Passenger& p, int currentTime)
{
    p.TimeoutAt = currentTime + p.MaxWaitTime;
    sim.WaitTimeoutQueue[p.TimeoutAt].push_back(p.PassengerID);
}

// 从等待超时队列移除（幂等；不在队列则无操作）
inline void RemoveFromWaitTimeout(Simulation& sim, Passenger& p)
{
    if (p.TimeoutAt < 0) return;
    std::map<int, std::list<int> >::iterator it = sim.WaitTimeoutQueue.find(p.TimeoutAt);
    if (it != sim.WaitTimeoutQueue.end())
    {
        it->second.remove(p.PassengerID);
        if (it->second.empty())
            sim.WaitTimeoutQueue.erase(it);   // 该时刻无乘客，移除空链表
    }
    p.TimeoutAt = -1;
}

// 每 tick 检测：当前时刻是否有等待超时的乘客；有则使其在当前站出站并记录弃乘
inline void CheckWaitTimeout(Simulation& sim, int currentTime)
{
    std::map<int, std::list<int> >::iterator it = sim.WaitTimeoutQueue.find(currentTime);
    if (it == sim.WaitTimeoutQueue.end()) return;
    std::list<int> ids = it->second;      // 拷贝：处理过程中会修改原链表
    sim.WaitTimeoutQueue.erase(it);       // 该时刻条目整体出队（未处理完的由各分支设置新超时重新入队）
    for (std::list<int>::iterator idIt = ids.begin(); idIt != ids.end(); ++idIt)
    {
        int pid = *idIt;
        std::map<int, Passenger>::iterator pIt = sim.Passengers.find(pid);
        if (pIt == sim.Passengers.end())
        {
            // 查找失败：等待超时队列中的乘客不存在
            DebugLog("错误", "等待超时处理失败: 乘客ID=" + std::to_string(pid) +
                     " 在乘客表中不存在，跳过该乘客(超时时刻=" + std::to_string(currentTime) + ")", currentTime);
            continue;
        }
        Passenger& p = pIt->second;
        if (p.TimeoutAt != currentTime) continue;   // 兜底：期间已被重新入队/移除
        p.TimeoutAt = -1;

        // 已进入列车/已在下车或离站流程中/已终止：跳过（上车完成与下车完成时已移除，此处仅兜底）
        // PS_BOARDING/PS_ALIGHTING 转移中：跳过（等待上车/下车完成事件处理并移除，避免中断转移导致容量/车门不释放）
        if (p.Status == PS_IN_TRANSIT || p.Status == PS_BOARDING || p.Status == PS_ALIGHTING ||
            p.Status == PS_TO_LEAVING || p.Status == PS_WAITING_LEAVING ||
            p.Status == PS_LEAVING || p.Status == PS_DEPARTED || p.Status == PS_ABANDONED)
            continue;

        p.AbandonReason = "等待超时（最大等待时间" + std::to_string(p.MaxWaitTime) + "秒）";

        // 【弃乘归因】本次等待期间是否有"可乘列车"到过本站、本方向：
        //   有 → 属于"拥挤/满员没上去"（用户要统计的"因拥挤未上车"）；
        //   无 → 属于"进站晚/末班车已过"（用户要求不计入）。
        {
            const int dir = (p.DestinationStationID > p.CurrentStationID) ? 1 : -1;
            const int lineCount = sim.TrainData.Loaded ? sim.TrainData.StationCount : LINE_STATION_COUNT;
            const int k = (dir > 0) ? (p.CurrentStationID - 1)
                                    : (lineCount - p.CurrentStationID);
            const int waitStart = (p.WaitStartTime > 0 && p.WaitStartTime <= currentTime)
                                ? p.WaitStartTime : (currentTime - p.MaxWaitTime);
            bool hadTrain = false;
            if (sim.TrainData.Loaded)
            {
                // 导入时刻表：扫描该方向、该站台的实际办客到站
                for (size_t si = 0; si < sim.TrainData.Services.size() && !hadTrain; ++si)
                {
                    const TrainServiceInfo& svc = sim.TrainData.Services[si];
                    if (svc.Direction != dir) continue;
                    if (dir > 0 && svc.TerminusStationID < p.DestinationStationID) continue;
                    if (dir < 0 && svc.TerminusStationID > p.DestinationStationID) continue;
                    for (size_t sk = 0; sk < svc.Stops.size(); ++sk)
                    {
                        const TrainServiceStop& stop = svc.Stops[sk];
                        if (stop.Pass || stop.StationID != p.CurrentStationID) continue;
                        if (stop.Arrive >= waitStart && stop.Arrive <= currentTime - SF_ABANDON_LEAD)
                        { hadTrain = true; break; }
                    }
                }
            }
            else
            {
                for (int si = 0; si < 1000; ++si)
                {
                    const int arr = GetTrainArrivalTime(dir, si, k);
                    if (arr > currentTime) break;
                    // 只算"真正有机会上车"的到站：到站时刻必须早于弃乘时刻至少 SF_ABANDON_LEAD 秒
                    if (arr >= waitStart && arr <= currentTime - SF_ABANDON_LEAD) { hadTrain = true; break; }
                }
            }
            if (hadTrain)
            {
                sim.Stats.AbandonedByCongestion++;
                sim.AbandonCongestionByStation[p.CurrentStationID]++;
            }
            else
            {
                sim.Stats.AbandonedNoTrain++;
            }
        }

        DebugLog("下车处理", "乘客ID=" + std::to_string(pid) +
                 " 等待超时（最大等待时间" + std::to_string(p.MaxWaitTime) +
                 "秒），当前站=" + std::to_string(p.CurrentStationID) +
                 "，出站弃乘（状态=" + std::to_string((int)p.Status) + "）", currentTime);

        if (p.Status == PS_WAITING || p.Status == PS_WAITING_BOARDING)
        {
            // 站台上等待（前往候车中/已转移 PS_WAITING_BOARDING）：在当前站出站（正常出站流程，走向出站口）
            // 注：PS_WAITING_BOARDING 已不再等于"在候车队列里"（转移提前，入队要到门洞车辆侧才有），
            //     所以下面的出队是"若在则删"；若尚未入队，直接把运动目标改成出站口即可。
            int stationID = p.CurrentStationID;

            // 从候车队列移除（若在：上车等待队列中）；按乘客实际车门槽位定位，槽位无效则扫全部车门
            int slot = p.PlatformDoorIdx;
            if (IsValidDoorSlot(slot))
            {
                std::vector<QueueEntry>& q = sim.WaitingQueue(stationID, slot);
                for (size_t i = 0; i < q.size(); ++i)
                    if (q[i].ID == pid) { q.erase(q.begin() + i); break; }
            }
            else
            {
                bool removed = false;
                for (int s = 0; s < 2 && !removed; ++s)
                    for (int k = 0; k < PLATFORM_DOOR_COUNT && !removed; ++k)
                    {
                        std::vector<QueueEntry>& q = sim.WaitingQueue(stationID, MakeDoorSlot(s, k));
                        for (size_t i = 0; i < q.size(); ++i)
                            if (q[i].ID == pid) { q.erase(q.begin() + i); removed = true; break; }
                    }
            }

            // 更新社会力行人池内实体目标为出站口（当前站），而非重新入池（乘客已在池中）
            // 注：出站目标取 ExitTargetTop/Bottom（位于两端进出站厅内，= 出站判定区内部），
            //     不可取站台中央的点——否则乘客会停在判定区之外永不判达，
            //     而 PS_TO_LEAVING 不参与等待超时，将永久滞留（未完成人数暴增）。
            const PlatformMap& map = EnsureStationMap(sim.StationMaps, stationID);
            std::map<int, PedestrianPool>::iterator bp = sim.StationPedestrianPools.find(stationID);
            if (bp != sim.StationPedestrianPools.end())
            {
                PedestrianPool& pool = bp->second;
                for (int i = 0; i < pool.Count; ++i)
                    if (pool.P[i] == &p)
                    {
                        pool.TargetType[i] = 1;      // 目标改为出站区
                        // 目标改为出站区（Arrived 字段已删除：SF 路径不再维护该标记）
                        // 出站目标 = **就近一端**的进出站厅（两端均可出站；到达判定时两端等效）
                        const Vec2 ex = (pool.Y[i] < PLATFORM_LENGTH * 0.5f) ? map.ExitTargetTop[0]
                                                                            : map.ExitTargetBottom[0];
                        pool.TX[i] = ex.x;
                        pool.TY[i] = ex.y;
                        break;
                    }
            }
            
            // 关键：同步乘客属性 PlatformTargetType=1（出站区）——
            // FinishPlatformMovement 依赖该属性决定到达后的转移（PS_TO_LEAVING -> PS_WAITING_LEAVING），
            // 否则乘客走到出站口会被误判为"到达候车区"（PS_WAITING -> PS_WAITING_BOARDING）复活回候车队列
            p.PlatformTargetType = 1;

            if (IsDebugLogCategoryEnabled("状态转移"))
                DebugLog("状态转移", "等待超时 乘客ID=" + std::to_string(p.PassengerID) +
                         " " + SfPassengerStatusName(p.Status) + "(" + std::to_string((int)p.Status) + ")" +
                         " -> 前往离站中(13) 站台=" + std::to_string(stationID) +
                         " 原因=" + p.AbandonReason, currentTime);
            p.SetStatus(PS_TO_LEAVING);   // 前往离站中：走向出站口（正常出站流程，离站完成时转为弃乘状态）

            // 【非 SF 站台】没有社会力运动：按固定时间走到出站口（44: 13→7），
            //   由事件45 的 (7,8) 分支写离站队列并触发事件33；离站完成时按 AbandonReason 记弃乘。
            if (!sim.UsesStationMovement(stationID))
                ScheduleNonSFTransition(sim, p, PS_TO_LEAVING, PS_WAITING_LEAVING);
        }
        else
        {
            // 未进入站台（生成未进站/进站中/其他等待态）：无站台可出，直接弃乘（不在站台上）
            if (IsDebugLogCategoryEnabled("状态转移"))
                DebugLog("状态转移", "等待超时直接弃乘 乘客ID=" + std::to_string(p.PassengerID) +
                         " " + SfPassengerStatusName(p.Status) + "(" + std::to_string((int)p.Status) + ")" +
                         " -> 弃乘(10) 站台=" + std::to_string(p.CurrentStationID) +
                         " 原因=" + p.AbandonReason, currentTime);
            p.RecordAbandon(p.AbandonReason, currentTime);
        }
    }
}

#endif // WAITTIMEOUTMANAGER_H
