#include "Simulation.h"
#include "Implementation/PassengerGenerationEvents.h"
#include <iostream>
#include <string>
#include <windows.h>

// 探针：不改后端任何头文件，仅替换入口里的路径与调试开关，
// 目的是拿到"新 test01 在 11000s / 40000 人 / 20 站"下的乘客侧与运营侧指标，
// 与现役合并数据集（乘客侧 36345 出站 / 118.99s 候车）对照。
Simulation* g_Simulation = nullptr;

namespace {
const int kSimulationTime = 11000;
const int kMaxSteps = 1000000;
const char* kBase = "D:/2026.10.30/_incoming/test01_v2/test01/";
const char* kLineFile      = "D:/2026.10.30/_incoming/test01_v2/test01/test_data/line_test_20.csv";
const char* kTimetableFile = "D:/2026.10.30/_incoming/test01_v2/test01/test_data/timetable_test_20.csv";
const char* kPassengerFile = "D:/2026.10.30/_incoming/test01_v2/test01/test_data/passenger_schedule.csv";
const char* kOutputFile    = "D:/2026.10.30/_incoming/_probe/out/simulation_report.txt";
const char* kRunGraphFile  = "D:/2026.10.30/_incoming/_probe/out/train_run_graph.csv";
const char* kTrainSetFile  = "D:/2026.10.30/_incoming/_probe/out/train_set_usage.csv";
const char* kTrainPosFile  = "D:/2026.10.30/_incoming/_probe/out/train_positions.csv";
const char* kTrainLiveFile = "D:/2026.10.30/_incoming/_probe/out/train_positions_live.csv";
const char* kManualFile    = "D:/2026.10.30/_incoming/test01_v2/test01/test_data/manual_commands.csv";
const int  kSfStations[]   = {5, 12, 17};
const int  kSfStationCount = 3;
}

int main()
{
    SetConsoleOutputCP(CP_UTF8);
    Simulation sim(kSimulationTime, kMaxSteps);
    g_Simulation = &sim;

    SetDebugLogEnabled(false);
    SetPassengerLogEnabled(false);

    sim.SetTrainDataPaths(kLineFile, kTimetableFile);
    SetPassengerSchedulePath(kPassengerFile);
    sim.Initialize();
    std::cout << "manual=" << sim.LoadManualCommands(kManualFile) << "\n";
    sim.SetTrainPositionLivePath(kTrainLiveFile);

    for (int st = 1; st <= sim.LineStationCount(); ++st) sim.SetStationMovementEnabled(st, false);
    for (int i = 0; i < kSfStationCount; ++i) sim.SetStationMovementEnabled(kSfStations[i], true);

    std::cout << "stations=" << sim.LineStationCount()
              << " trainsets=" << sim.TrainSets.size()
              << " services=" << sim.TrainData.Services.size()
              << " loaded=" << (sim.TrainData.Loaded ? 1 : 0) << "\n";
    for (size_t i = 0; i < sim.TrainData.Errors.size(); ++i)
        std::cout << "ERR: " << sim.TrainData.Errors[i] << "\n";
    for (size_t i = 0; i < sim.TrainData.Warnings.size() && i < 5; ++i)
        std::cout << "WARN: " << sim.TrainData.Warnings[i] << "\n";

    sim.Start();
    sim.WaitForCompletion();

    sim.OutputToFile(kOutputFile, false);
    sim.OutputTrainRunGraph(kRunGraphFile);
    sim.OutputTrainSetUsage(kTrainSetFile);
    sim.OutputTrainPositions(kTrainPosFile);

    std::cout << "--- key stats ---\n";
    std::cout << "totalPassengers=" << sim.Stats.TotalPassengers << "\n";
    std::cout << "departed="        << sim.Stats.TotalDeparted << "\n";
    std::cout << "abandoned="       << sim.Stats.TotalAbandoned << "\n";
    std::cout << "unfinished="      << (sim.Stats.TotalPassengers - sim.Stats.TotalDeparted
                                        - sim.Stats.TotalAbandoned - sim.Stats.TotalEvacuated) << "\n";
    std::cout << "avgWait="         << (long long)sim.Stats.AverageWaitTime << "\n";
    std::cout << "avgTravel="       << (long long)sim.Stats.AverageTravelTime << "\n";
    std::cout << "events="          << sim.Stats.TotalEventsProcessed << "\n";
    std::cout << "abandonCongestion=" << sim.Stats.AbandonedByCongestion
              << " abandonNoTrain=" << sim.Stats.AbandonedNoTrain << "\n";
    std::cout << "trainArr=" << sim.Stats.TrainArrivals
              << " trainDep=" << sim.Stats.TrainDepartures
              << " onTimeDep=" << sim.Stats.OnTimeDepartures << "\n";
    std::cout << "sectionAlerts=" << sim.Stats.SectionAlerts
              << " dwellAlerts=" << sim.Stats.DwellAlerts
              << " turnbacks=" << sim.Stats.Turnbacks
              << " faults=" << sim.Stats.Faults << "\n";
    std::cout << "leftBehind="      << sim.LeftBehindTotal << "\n";
    std::cout << "trainsAlive="     << sim.Trains.size() << "\n";
    std::cout << "runRecords="      << sim.TrainRunRecords.size() << "\n";
    std::cout << "wall="            << sim.ElapsedWallTime << "\n";
    return 0;
}
