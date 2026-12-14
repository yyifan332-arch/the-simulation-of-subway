#include "../include/Simulation.h"
#include <iostream>
Simulation* g_Simulation = nullptr;
int main(){
    Simulation sim(10, 1000);
    g_Simulation = &sim;
    std::cout << "before init trains=" << sim.Trains.size() << " conds=" << sim.ConditionValues.size() << "\n";
    sim.Initialize();
    std::cout << "after init trains=" << sim.Trains.size() << " conds=" << sim.ConditionValues.size() << "\n";
    if (sim.Trains.empty()) { GenerateTrainTimetable(sim); std::cout << "after gen trains=" << sim.Trains.size() << "\n"; }
    if (!sim.Trains.empty()) {
        int tid = sim.Trains.begin()->first; int sum = 0;
        std::cout << "train=" << tid;
        for (int car = 0; car < COND_TRAIN_CAR_COUNT; ++car) { int v = sim.ConditionValues[GetCarCapacityCond(tid, car)]; sum += v; std::cout << " car" << car << "=" << v; }
        std::cout << " sum=" << sum << "\n";
    }
    return 0;
}
