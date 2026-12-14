#ifndef STATIONTRANSFER_H
#define STATIONTRANSFER_H

// ============================================================================
// 【WuDR 新增】StationTransfer.h —— 站内换乘
// ----------------------------------------------------------------------------
// 当前单线系统支持“同站反向换乘”：
//   - 折返清客时，目的地不是折返站的乘客，可以进入换乘通道；
//   - 经过 TransferTime 后重新进入候车队列，等待反方向列车；
//   - 占用个人 TransferCount，超过 MaxTransferCount 的不再换乘。
//
// TransferLink 预留 FromStationID/ToStationID，未来多线换乘可直接扩展为
// “A 站 → B 站”的换乘通道；当前 ToStationID 等于 FromStationID。
// ============================================================================

#include <map>
#include <string>
#include <vector>

#include "../../Common/Common.h"

struct TransferLink {
    int LinkID;                 // 换乘通道ID
    int FromStationID;          // 起点站
    int ToStationID;            // 终点站（同站换乘时与起点相同）
    int FromDirection;          // 来源方向
    int ToDirection;            // 目标方向
    int TransferTime;           // 换乘走行 + 等待时间（秒）
    int MaxQueue;               // 最大排队人数
    bool bAvailable;            // 通道是否可用
    std::string Name;           // 通道名称

    TransferLink()
        : LinkID(-1), FromStationID(-1), ToStationID(-1)
        , FromDirection(1), ToDirection(-1)
        , TransferTime(60), MaxQueue(500), bAvailable(true)
    {
    }
};

class StationTransferManager {
public:
    std::map<int, TransferLink> Links;              // 通道ID -> 通道
    std::map<int, std::vector<int> > Queues;        // 通道ID -> 乘客ID
    int NextLinkID;

    StationTransferManager() : NextLinkID(1) {}

    void Clear()
    {
        Links.clear();
        Queues.clear();
        NextLinkID = 1;
        DebugLog("折返换乘", "清空站内换乘通道与排队状态");
    }

    int AddLink(int fromStationID, int toStationID, int fromDirection, int toDirection,
                int transferTime, int maxQueue, const std::string& name)
    {
        TransferLink link;
        link.LinkID = NextLinkID++;
        link.FromStationID = fromStationID;
        link.ToStationID = toStationID;
        link.FromDirection = fromDirection;
        link.ToDirection = toDirection;
        link.TransferTime = (transferTime > 0) ? transferTime : 60;
        link.MaxQueue = (maxQueue > 0) ? maxQueue : 500;
        link.Name = name;
        Links[link.LinkID] = link;
        DebugLog("折返换乘", "登记换乘通道：通道ID=" + std::to_string(link.LinkID)
                 + "，站ID=" + std::to_string(fromStationID) + "->"
                 + std::to_string(toStationID)
                 + "，方向=" + std::to_string(fromDirection) + "->"
                 + std::to_string(toDirection)
                 + "，耗时=" + std::to_string(link.TransferTime)
                 + "s，容量=" + std::to_string(link.MaxQueue));
        return link.LinkID;
    }

    const TransferLink* FindLink(int linkID) const
    {
        std::map<int, TransferLink>::const_iterator it = Links.find(linkID);
        return (it == Links.end()) ? nullptr : &it->second;
    }

    // 查找同站、指定来源方向的反向换乘通道
    int FindOppositeLink(int stationID, int fromDirection, int currentTime) const
    {
        (void)currentTime;
        for (std::map<int, TransferLink>::const_iterator it = Links.begin(); it != Links.end(); ++it)
        {
            const TransferLink& link = it->second;
            if (!link.bAvailable) continue;
            if (link.FromStationID != stationID || link.ToStationID != stationID) continue;
            if (link.FromDirection != fromDirection) continue;
            if (link.ToDirection != -fromDirection) continue;
            return link.LinkID;
        }
        return -1;
    }

    bool Enqueue(int linkID, int passengerID)
    {
        std::map<int, TransferLink>::iterator linkIt = Links.find(linkID);
        if (linkIt == Links.end() || !linkIt->second.bAvailable)
        {
            DebugLog("折返换乘", "换乘入队失败：通道不可用，通道ID="
                     + std::to_string(linkID) + "，乘客ID="
                     + std::to_string(passengerID));
            return false;
        }
        std::vector<int>& queue = Queues[linkID];
        if (static_cast<int>(queue.size()) >= linkIt->second.MaxQueue)
        {
            DebugLog("折返换乘", "换乘入队失败：通道满载，通道ID="
                     + std::to_string(linkID) + "，乘客ID="
                     + std::to_string(passengerID) + "，排队="
                     + std::to_string(queue.size()) + "/"
                     + std::to_string(linkIt->second.MaxQueue));
            return false;
        }
        for (size_t i = 0; i < queue.size(); ++i)
            if (queue[i] == passengerID) return true;
        queue.push_back(passengerID);
        DebugLog("折返换乘", "换乘入队：通道ID=" + std::to_string(linkID)
                 + "，乘客ID=" + std::to_string(passengerID)
                 + "，排队=" + std::to_string(queue.size()));
        return true;
    }

    bool Dequeue(int linkID, int passengerID)
    {
        std::map<int, std::vector<int> >::iterator it = Queues.find(linkID);
        if (it == Queues.end())
        {
            DebugLog("折返换乘", "换乘出队失败：无通道排队记录，通道ID="
                     + std::to_string(linkID) + "，乘客ID="
                     + std::to_string(passengerID));
            return false;
        }
        std::vector<int>& queue = it->second;
        for (size_t i = 0; i < queue.size(); ++i)
        {
            if (queue[i] == passengerID)
            {
                queue.erase(queue.begin() + i);
                DebugLog("折返换乘", "换乘出队：通道ID=" + std::to_string(linkID)
                         + "，乘客ID=" + std::to_string(passengerID)
                         + "，剩余排队=" + std::to_string(queue.size()));
                return true;
            }
        }
        DebugLog("折返换乘", "换乘出队失败：乘客不在队列，通道ID="
                 + std::to_string(linkID) + "，乘客ID="
                 + std::to_string(passengerID));
        return false;
    }

    int GetQueueSize(int linkID) const
    {
        std::map<int, std::vector<int> >::const_iterator it = Queues.find(linkID);
        return (it == Queues.end()) ? 0 : static_cast<int>(it->second.size());
    }

    int GetTotalQueueSize() const
    {
        int total = 0;
        for (std::map<int, std::vector<int> >::const_iterator it = Queues.begin();
             it != Queues.end(); ++it)
            total += static_cast<int>(it->second.size());
        return total;
    }

    int GetLinkCount() const { return static_cast<int>(Links.size()); }
};

#endif // STATIONTRANSFER_H
