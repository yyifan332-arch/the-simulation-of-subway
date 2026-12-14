#ifndef PASSENGER_H
#define PASSENGER_H

#include "Common.h"
#include <string>
#include <vector>

class Passenger {
public:
    // 构造函数
    Passenger()
        : PassengerID(0)
        , StartStationID(0)
        , CurrentStationID(0)
        , DestinationStationID(0)
        , ArrivalTime(0)
        , SceneTime(0)
        , MaxWaitTime(DEFAULT_MAX_WAIT_TIME)
        , MaxTransferCount(DEFAULT_MAX_TRANSFER_COUNT)
        , Status(PS_GENERATED)
        , WaitFailCount(0)
        , BoardFailCount(0)
        , AlightFailCount(0)
        , TransferCount(0)
        , EnterPlatformStartTime(0)
        , EnterPlatformEndTime(0)
        , WaitStartTime(0)
        , BoardStartTime(0)
        , BoardEndTime(0)
        , AlightStartTime(0)
        , AlightEndTime(0)
        , LeaveTime(0)
        , OfflineTime(0)
        , OfflineLocationStationID(-1)
        , OfflineLocationSectionID(-1)
        , PlatformX(-1)
        , PlatformY(-1)
        , TargetX(-1)
        , TargetY(-1)
        , PlatformTargetType(-1)
        , PlatformDoorIdx(-1)
        , AlightDoorCondID(-1)
        , TrainID(-1)
        , TimeoutAt(-1)
    {
    }

    Passenger(int passengerID, int startStationID, int destinationStationID,
              int arrivalTime, int maxWaitTime, int maxTransferCount = DEFAULT_MAX_TRANSFER_COUNT)
        : PassengerID(passengerID)
        , StartStationID(startStationID)
        , CurrentStationID(startStationID)
        , DestinationStationID(destinationStationID)
        , ArrivalTime(arrivalTime)
        , SceneTime(0)
        , MaxWaitTime(maxWaitTime)
        , MaxTransferCount(maxTransferCount)
        , Status(PS_GENERATED)
        , WaitFailCount(0)
        , BoardFailCount(0)
        , AlightFailCount(0)
        , TransferCount(0)
        , EnterPlatformStartTime(0)
        , EnterPlatformEndTime(0)
        , WaitStartTime(0)
        , BoardStartTime(0)
        , BoardEndTime(0)
        , AlightStartTime(0)
        , AlightEndTime(0)
        , LeaveTime(0)
        , OfflineTime(0)
        , OfflineLocationStationID(-1)
        , OfflineLocationSectionID(-1)
        , PlatformX(-1)
        , PlatformY(-1)
        , TargetX(-1)
        , TargetY(-1)
        , PlatformTargetType(-1)
        , PlatformDoorIdx(-1)
        , AlightDoorCondID(-1)
        , TrainID(-1)
        , TimeoutAt(-1)
    {
    }

    // 属性
    int PassengerID;                    // 全局唯一乘客ID
    int StartStationID;                 // 起始站ID
    int CurrentStationID;               // 当前所在站ID（进站=起始站；换乘时更新为换乘站；候车/上车/方向判定用）
    int DestinationStationID;           // 目标站ID
    int ArrivalTime;                    // 到达时间（仿真时间）
    int SceneTime;                      // 当前场景时间（进入当前场景的时间）
    int MaxWaitTime;                    // 个人最大容忍等待时间（秒）
    int MaxTransferCount;               // 个人最大换乘次数（达到后不再换乘，正常出站并记弃乘）
    PassengerStatus Status;             // 乘客状态

    // 失败计数
    int WaitFailCount;                  // 等待失败次数
    int BoardFailCount;                 // 上车失败次数
    int AlightFailCount;                // 下车失败次数
    int TransferCount;                  // 已换乘次数（每次实际换乘 +1；达到 MaxTransferCount 后弃乘）

    // 时间记录
    int EnterPlatformStartTime;         // 进入站台开始时间
    int EnterPlatformEndTime;           // 进入站台完成时间
    int WaitStartTime;                  // 等待开始时间
    int BoardStartTime;                 // 上车开始时间
    int BoardEndTime;                   // 上车完成时间
    int AlightStartTime;                // 下车开始时间
    int AlightEndTime;                  // 下车完成时间
    int LeaveTime;                      // 离站时间

    // 下一行为
    NextBehavior NextAction;            // 下一行为对象

    // 异常相关
    std::string AbandonReason;          // 弃乘原因
    int OfflineTime;                    // 掉线时间
    std::string OfflineReason;          // 掉线原因
    int OfflineLocationStationID;       // 掉线时所在车站ID
    int OfflineLocationSectionID;       // 掉线时所在区间ID

    // 站台运动（社会力模型 + 连续坐标；元胞网格与鸟群算法均已删除）
    float PlatformX;                    // 站台连续坐标 x（米；-1=不在站台）——由社会力系统逐刻同步
    float PlatformY;                    // 站台连续坐标 y（米；-1=不在站台）
    float TargetX;                      // 站台运动目标 x（米：候车区/出站口）
    float TargetY;                      // 站台运动目标 y（米）
    int PlatformTargetType;             // 站台运动目标类型（0=候车区/上车，1=出站口/离站）
    int PlatformDoorIdx;                // 站台车门槽位 = 侧别*PLATFORM_DOOR_COUNT + 门序（0..15，-1=未分配）；
                                        // 上车时择优写入、下车时按实际选择覆写；占用（车门容量）按其车厢计账
    int AlightDoorCondID;               // 下车时占用的**车门容量条件ID**（-1=未占用）；
                                        // 在"下车乘客走出车门走廊"时由社会力系统释放（不再固定 1s）
    int TrainID;                        // 所乘列车ID（-1=未乘车；上车时赋值，下车完成时复位）
    int TimeoutAt;                      // 等待超时时刻（-1=不在全局等待超时队列；入队=当前时刻+最大等待时间）

    // 函数声明
    void Reset()                        // 重置乘客属性
    {
        PassengerID = 0;
        StartStationID = 0;
        CurrentStationID = 0;
        DestinationStationID = 0;
        ArrivalTime = 0;
        SceneTime = 0;
        MaxWaitTime = DEFAULT_MAX_WAIT_TIME;
        MaxTransferCount = DEFAULT_MAX_TRANSFER_COUNT;
        Status = PS_GENERATED;
        WaitFailCount = 0;
        BoardFailCount = 0;
        AlightFailCount = 0;
        TransferCount = 0;
        EnterPlatformStartTime = 0;
        EnterPlatformEndTime = 0;
        WaitStartTime = 0;
        BoardStartTime = 0;
        BoardEndTime = 0;
        AlightStartTime = 0;
        AlightEndTime = 0;
        LeaveTime = 0;
        NextAction = NextBehavior();  // 重置下一行为
        AbandonReason.clear();
        OfflineTime = 0;
        OfflineReason.clear();
        OfflineLocationStationID = -1;
        OfflineLocationSectionID = -1;
        PlatformX = -1;
        PlatformY = -1;
        TargetX = -1;
        TargetY = -1;
        PlatformTargetType = -1;
        PlatformDoorIdx = -1;
        AlightDoorCondID = -1;
        TrainID = -1;
        TimeoutAt = -1;
    }

    void SetStatus(PassengerStatus newStatus) { Status = newStatus; }  // 设置状态
    void RecordEnterPlatform(int currentTime) { EnterPlatformStartTime = currentTime; }  // 记录进入站台开始
    void RecordEnterPlatformEnd(int currentTime) { EnterPlatformEndTime = currentTime; } // 记录进入站台完成
    void RecordBoard(int currentTime) { BoardStartTime = currentTime; }          // 记录上车开始
    void RecordBoardEnd(int currentTime) { BoardEndTime = currentTime; }       // 记录上车完成
    void RecordAlight(int currentTime) { AlightStartTime = currentTime; }         // 记录下车开始
    void RecordAlightEnd(int currentTime) { AlightEndTime = currentTime; }      // 记录下车完成
    void RecordLeave(int currentTime) { LeaveTime = currentTime; }          // 记录离站
    void RecordAbandon(const std::string& reason, int currentTime) { AbandonReason = reason; LeaveTime = currentTime; Status = PS_ABANDONED; } // 记录弃乘
    void RecordOfflineClear(const std::string& reason, int currentTime,
                            int stationID, int sectionID) // 记录掉线清退
    {
        OfflineReason = reason;
        OfflineTime = currentTime;
        OfflineLocationStationID = stationID;
        OfflineLocationSectionID = sectionID;
        Status = PS_OFFLINE_CLEARED;
    }

    int GetTotalWaitTime(int currentTime) const    // 获取总等待时间
    {
        
        // 如果还在等待中，计算从等待开始到当前时间的差值
        if (WaitStartTime > 0 && BoardStartTime > 0)
        {
            return BoardStartTime - WaitStartTime;
        }
        else if (WaitStartTime > 0 && LeaveTime > 0)
        {
            // 弃乘或掉线清退的情况：等待到离站时间
            return LeaveTime - WaitStartTime;
        }
        else if (WaitStartTime > 0)
        {
            // 还在等待中，使用当前时间估算
            return currentTime - WaitStartTime;
        }
        return 0;
    }
    
    int GetTotalTravelTime(int currentTime) const   // 获取总行程时间
    {
        // 行程时间从到达车站开始到离站结束
        if (ArrivalTime > 0 && LeaveTime > 0)
        {
            return LeaveTime - ArrivalTime;
        }
        else if (ArrivalTime > 0)
        {
            // 尚未离站，使用当前时间估算
            return currentTime - ArrivalTime;
        }
        return 0;
    }

};

#endif // PASSENGER_H
