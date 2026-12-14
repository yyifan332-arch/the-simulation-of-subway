#include "Simulation.h"
#include "Implementation/PassengerGenerationEvents.h"
#include <iostream>
#include <string>
#include <windows.h>

// Probe B: built-in default timetable (ForceDefaultTrainTimetable) to A/B
// against the current passenger-side baseline (36345 departed / 118.99 s wait / 974.92 s travel).
Simulation* g_Simulation = nullptr;

namespace {
const int kSimulationTime = 11000;
const int kMaxSteps = 1000000;
const char* kPassengerFile = "D:/2026.10.30/_incoming/test01_v2/test01/test_data/passenger_schedule.csv";
const char* kOutputFile    = "D:/2026.10.30/_incoming/_probe/run_default/simulation_report.txt";
const char* kRunGraphFile  = "D:/2026.10.30/_incoming/_probe/run_default/train_run_graph.csv";
const char* kTrainSetFile  = "D:/2026.10.30/_incoming/_probe/run_default/train_set_usage.csv";
const char* kTrainPosFile  = "D:/2026.10.30/_incoming/_probe/run_default/train_positions.csv";
const char* kTrainLiveFile = "D:/2026.10.30/_incoming/_probe/run_default/train_positions_live.csv";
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

    sim.ForceDefaultTrainTimetable();
    SetPassengerSchedulePath(kPassengerFile);
    sim.Initialize();
    sim.SetTrainPositionLivePath(kTrainLiveFile);

    for (int st = 1; st <= sim.LineStationCount(); ++st) sim.SetStationMovementEnabled(st, false);
    for (int i = 0; i < kSfStationCount; ++i) sim.SetStationMovementEnabled(kSfStations[i], true);

    std::cout << "stations=" << sim.LineStationCount()
              << " trainsets=" << sim.TrainSets.size()
              << " services=" << sim.TrainData.Services.size()
              << " loaded=" << (sim.TrainData.Loaded ? 1 : 0) << "\n";

    sim.Start();
    sim.WaitForCompletion();

    sim.OutputToFile(kOutputFile, false);
    sim.OutputTrainRunGraph(kRunGraphFile);
    sim.OutputTrainSetUsage(kTrainSetFile);
    sim.OutputTrainPositions(kTrainPosFile);

    std::cout << "totalPassengers=" << sim.Stats.TotalPassengers << "\n";
    std::cout << "departed="        << sim.Stats.TotalDeparted << "\n";
    std::cout << "abandoned="       << sim.Stats.TotalAbandoned << "\n";
    std::cout << "unfinished="      << (sim.Stats.TotalPassengers - sim.Stats.TotalDeparted
                                        - sim.Stats.TotalAbandoned - sim.Stats.TotalEvacuated) << "\n";
    std::cout << "avgWait="         << sim.Stats.AverageWaitTime << "\n";
    std::cout << "avgTravel="       << sim.Stats.AverageTravelTime << "\n";
    std::cout << "events="          << sim.Stats.TotalEventsProcessed << "\n";
    std::cout << "trainsAlive="     << sim.Trains.size() << "\n";
    std::cout << "wall="            << sim.ElapsedWallTime << "\n";
    return 0;
}
