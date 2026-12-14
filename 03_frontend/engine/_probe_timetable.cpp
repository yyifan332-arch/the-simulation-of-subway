// 探针：验证「把时刻表生成从 Simulation::Initialize() 搬到引擎主机」是否可行。
// 思路：不调用 sim.Initialize()（它内部会调用 GenerateTrainTimetable 铺满默认时刻表），
//       改为自己做 Reset + 条件初始化 + 自己 enqueue TrainArrive/TrainDepart（带抖动的时刻）。
// 若本探针编译并跑通，则 P0-1a / P1(离线) / P2(交路·快慢车) 都可在**不改 test01** 的前提下落地。
#include "../../01_backend_test01/include/Simulation.h"
#include <cstdio>
#include <cstdlib>

Simulation* g_Simulation = nullptr;

// 确定性伪随机（可复现）
static unsigned int g_seed = 12345u;
static double rnd01() { g_seed = g_seed * 1103515245u + 12345u; return ((g_seed >> 16) & 0x7fff) / 32767.0; }
static int jitter(int base, int amp) {
    if (amp <= 0) return base;
    return base + (int)((rnd01() * 2.0 - 1.0) * amp);
}

int main(int argc, char** argv)
{
    const int simSeconds   = (argc > 1) ? std::atoi(argv[1]) : 1200;
    const int headway      = (argc > 2) ? std::atoi(argv[2]) : 200;   // 发车间隔（可调 = 快慢比/交路的雏形）
    const int jitterAmp    = (argc > 3) ? std::atoi(argv[3]) : 25;    // 到发扰动幅度（秒）
    const int shortTurnAt  = (argc > 4) ? std::atoi(argv[4]) : 0;     // >0 时：部分列车在站 shortTurnAt 折返（小交路）

    SetDebugLogEnabled(false);
    SetPassengerLogEnabled(false);

    Simulation sim(simSeconds, 1000000);
    g_Simulation = &sim;

    // ---- 复刻 Initialize() 的初始化，但**不**生成默认时刻表 ----
    ClearDebugLog();
    sim.Reset();
    sim.ConditionValues[COND_PLATFORM_CAPACITY] = 10000;
    sim.ConditionValues[COND_TRANSFER_CHANNEL] = 1;
    sim.ConditionValues[COND_TRAIN_OPERATIONAL] = 1;
    COND_ENTRANCE_GATE_SUM = 5;
    COND_EXIT_GATE_SUM = 5;
    COND_DOOR_CLEAR_SUM = 10;
    sim.ConditionValues[COND_PLATFORM_OPERATIONAL] = 1;
    sim.CurrentStep = 0; sim.CurrentTime = 0; sim.IsRunning = false; sim.IsPaused = false;

    // ---- 主机自建时刻表：与 GenerateTrainTimetable 同构，但带扰动 / 可变交路 ----
    const int STOP = TRAIN_STOP_TIME, SEC = TRAIN_SECTION_TIME;
    int serviceCount = simSeconds / headway;
    int trainsMade = 0, eventsMade = 0, shortTurns = 0;

    for (int dir = 1; dir >= -1; dir -= 2) {
        int origin = GetFirstStation(dir);
        for (int i = 0; i < serviceCount; ++i) {
            int trainID = sim.NextTrainID++;
            Train train;
            train.TrainID = trainID;
            train.Direction = dir;
            train.CurrentStationID = -1;
            train.NextStationID = origin;
            train.PrevStationID = -1;
            train.Status = TRAIN_RUNNING;
            train.ArriveTime = -1;
            train.DepartTime = -1;
            sim.Trains[trainID] = train;
            sim.ConditionValues[GetTrainCapacityCond(trainID)] = TRAIN_CAPACITY_DEFAULT;
            for (int car = 0; car < COND_TRAIN_CAR_COUNT; ++car)
                sim.ConditionValues[GetDoorClearCond(trainID, car)] = COND_DOOR_CLEAR_SUM;

            // 小交路：半数列车在指定站折返（终点不再是线路端点）
            int lastStation = -1;
            if (shortTurnAt > 0 && (i % 2 == 1)) {
                lastStation = (dir > 0) ? shortTurnAt : (LINE_STATION_COUNT - shortTurnAt + 1);
                ++shortTurns;
            }

            int station = origin, k = 0;
            while (station != -1) {
                int arr = headway * i + (SEC + STOP) * k;
                if (jitterAmp > 0) arr = jitter(arr, jitterAmp);
                if (arr < 0) arr = 0;

                TrainArrive* a = new TrainArrive(sim.NextEventUID++, trainID, station);
                a->EventCategory = CATEGORY_NORMAL;
                a->Status = EVENT_PENDING;
                a->Constraint.EarliestTime = arr;
                a->Constraint.LatestTime = arr;
                a->Constraint.TimeArrangementReq = arr;
                a->Timestamp = arr;
                a->Priority = PRIORITY_HIGH;
                sim.EnqueueEvent(a); ++eventsMade;

                TrainDepart* d = new TrainDepart(sim.NextEventUID++, trainID, station);
                d->EventCategory = CATEGORY_NORMAL;
                d->Status = EVENT_PENDING;
                d->Constraint.EarliestTime = arr + STOP;
                d->Constraint.LatestTime = arr + STOP;
                d->Constraint.TimeArrangementReq = arr + STOP;
                d->Timestamp = arr + STOP;
                d->Priority = PRIORITY_HIGH;
                sim.EnqueueEvent(d); ++eventsMade;

                if (lastStation > 0 && station == lastStation) break;   // 折返
                station = GetNextStationID(dir, station);
                ++k;
                if (station == -1 && lastStation > 0) break;
            }
            ++trainsMade;
        }
    }

    SetPassengerSchedulePath("D:/2026.10.6/01_backend_test01/passenger_schedule.csv");

    // ---- 主循环（与 Simulation::Run() 等价）----
    for (int t = 0; t < sim.SimulationTime; ++t) {
        sim.Tick(sim.CurrentTime);
        sim.ProcessDueEvents();
        CheckWaitTimeout(sim, sim.CurrentTime);
        sim.CurrentTime++;
        sim.CurrentStep++;
    }
    sim.CalculateStats();

    std::printf("OK trains=%d events=%d shortTurn=%d | passengers=%d departed=%d abandoned=%d resched=%d\n",
                trainsMade, eventsMade, shortTurns,
                sim.Stats.TotalPassengers, sim.Stats.TotalDeparted,
                sim.Stats.TotalAbandoned, sim.Stats.TotalRescheduleCount);

    // 抽查一列车的实际到站时刻（看扰动是否生效）
    int shown = 0;
    for (std::map<int, Train>::iterator it = sim.Trains.begin(); it != sim.Trains.end() && shown < 3; ++it) {
        std::printf("  train %d dir=%d cur=%d next=%d status=%d arrive=%d depart=%d\n",
                    it->second.TrainID, it->second.Direction, it->second.CurrentStationID,
                    it->second.NextStationID, (int)it->second.Status,
                    it->second.ArriveTime, it->second.DepartTime);
        ++shown;
    }
    return 0;
}
