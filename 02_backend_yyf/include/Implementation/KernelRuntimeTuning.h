#ifndef KERNELRUNTIMETUNING_H
#define KERNELRUNTIMETUNING_H

// ============================================================================
//  [patch yyf_backend] P0 —— 运行期调参入口（纯新增，不改上游任何符号）
// ----------------------------------------------------------------------------
//  背景：上游 yyf 把走行异质性与编组车厢数写成**编译期常量**
//        （SF_V0_BASE / SF_V0_JITTER / COND_TRAIN_CAR_COUNT），前端 7 个
//        走行参数与"编组物理车门"因此无处可落。
//
//  本文件只提供：一个进程内全局调参结构 + 一组 setter + 两个纯函数小工具。
//  它**不 include 任何上游头**（避免循环依赖），也不定义任何与上游同名的符号。
//
//  默认值与上游常量逐位相同（1.50f / 0.30f / 0 / 0 / 1.0f / 0 / 0 / 4），
//  因此"没有任何调用者"时，所有使用本结构的表达式与上游写法**逐位等价**，
//  默认行为（含浮点舍入）不变。
//
//  使用方（见 README 的补丁清单）：
//    · SocialForceMovement.h   —— v0 抽样 + 慢速子群
//    · PassengerGenerationEvents.h —— 进站走行时长
//    · Common.h / PlatformMap.h / BoardingAlightingEvents.h / TrainModel.h
//      / Simulation.h —— 编组车厢数（条件 ID 步长、逐车厢容量、门→车厢映射）
// ============================================================================

namespace yyf_patch {

// 编组车厢数上限：与前端 yyf_export.cpp 的 FORMATION_CAR_MAX 一致。
// 固定数组（每车厢门容量/座位计数）按该上限开，循环按运行期实际值走。
const int MAX_TRAIN_CARS = 12;

// 运行期调参（全部以"未设置 = 上游口径"为默认）
struct Tuning
{
    float        V0Base;           // 期望速率基准（m/s）；上游 SF_V0_BASE = 1.50f
    float        V0Jitter;         // 个体差异幅度；上游 SF_V0_JITTER = 0.30f
    unsigned int Seed;             // 走行抽样顺序种子；0 = 上游口径（仅按乘客ID）
    float        TimeJitter;       // 走行耗时异质性幅度；0 = 关闭
    float        SlowRatio;        // 慢速乘客子群比例 [0,1]；0 = 关闭
    float        SlowFactor;       // 慢速乘客速率系数（<1 更慢）；1.0 = 不变
    int          EntranceSec;      // 出入口→站台基准走行时间（秒）；<=0 = 沿用上游默认
    int          EntranceSpreadSec;// 每个出入口递增秒数；0 = 关闭
    int          TrainCars;        // 编组车厢数；上游 COND_TRAIN_CAR_COUNT = 4
};

// 进程内唯一实例（函数内 static：头文件多处包含也只有一份）。
inline Tuning& T()
{
    static Tuning t = { 1.50f, 0.30f, 0u, 0.0f, 0.0f, 1.0f, 0, 0, 4 };
    return t;
}

// ---------------------------------------------------------------------------
//  确定性哈希（仅供新增开关抽样；与上游 PassengerHash01 的口径互不影响）
// ---------------------------------------------------------------------------
inline unsigned int Mix32(unsigned int x)
{
    x ^= x >> 16; x *= 0x7feb352du;
    x ^= x >> 15; x *= 0x846ca68bu;
    x ^= x >> 16;
    return x;
}

// [0,1) 均匀
inline float Mix01(unsigned int x)
{
    return (float)(Mix32(x) >> 8) * (1.0f / 16777216.0f);
}

// ---------------------------------------------------------------------------
//  setter（全部"未给/非法值 = 保持上游默认"）
// ---------------------------------------------------------------------------
inline void SetWalkJitter(float jitter)
{
    if (jitter >= 0.0f) T().V0Jitter = jitter;   // <0 视为"未设置"
}

inline void SetWalkSeed(unsigned int seed)
{
    T().Seed = seed;                             // 0 = 上游口径
}

inline void SetWalkTimeJitter(float jitter)
{
    if (jitter >= 0.0f) T().TimeJitter = jitter;
}

inline void SetWalkSlowRatio(float ratio)
{
    if (ratio < 0.0f) ratio = 0.0f;
    if (ratio > 1.0f) ratio = 1.0f;
    T().SlowRatio = ratio;
}

inline void SetWalkSlowFactor(float factor)
{
    if (factor > 0.0f) T().SlowFactor = factor;
}

// 出入口走行：基准秒数 + 每个出入口递增秒数（<=0 均表示不启用）
inline void SetEntranceWalk(int baseSeconds, int spreadSeconds)
{
    T().EntranceSec       = (baseSeconds > 0) ? baseSeconds : 0;
    T().EntranceSpreadSec = (spreadSeconds > 0) ? spreadSeconds : 0;
}

// 编组车厢数（1..MAX_TRAIN_CARS）
inline void SetTrainCarCount(int cars)
{
    if (cars < 1) cars = 1;
    if (cars > MAX_TRAIN_CARS) cars = MAX_TRAIN_CARS;
    T().TrainCars = cars;
}

// ---------------------------------------------------------------------------
//  查询/派生量
// ---------------------------------------------------------------------------
inline int TrainCars() { return T().TrainCars; }

// 每节车厢分到几个站台门洞：ceil(门洞数 / 车厢数)，至少 1 个。
// 默认 8 门洞 / 4 车厢 = 2，与上游 PLATFORM_DOORS_PER_CAR 相同。
// 为什么向上取整：车厢数不是门洞数的因数时（如 6），向下取整会让**最后一节车厢
// 拿不到任何门洞**；向上取整则让"最靠后的门洞"仍落在合法车厢号内（见 CarIndexOfDoor 的夹取）。
inline int DoorsPerCar(int platformDoorCount)
{
    const int cars = (T().TrainCars > 0) ? T().TrainCars : 1;
    if (platformDoorCount <= 0) return 1;
    int per = (platformDoorCount + cars - 1) / cars;
    return (per < 1) ? 1 : per;
}

// 慢速乘客子群判定（按乘客ID 确定性；ratio<=0 恒 false → 不改变任何人的速率）
inline bool IsSlowPassenger(int passengerID, float ratio)
{
    if (ratio <= 0.0f) return false;
    const unsigned int h = Mix32((unsigned int)passengerID * 2654435761u + 0x9E3779B9u);
    return Mix01(h) < ratio;
}

// 进站（0→1）走行时长：默认（EntranceSec<=0、Spread=0、TimeJitter=0）返回 baseSeconds，
// 与上游 `DEFAULT_ENTER_PLATFORM_TIME` 完全一致。
//   · EntranceSec>0    → 用该值取代上游默认基准；
//   · Spread>0          → 按乘客ID 分到 4 个出入口，第 e 个出入口 +e×Spread 秒；
//   · TimeJitter>0      → ×[1−J/2, 1+J/2] 后四舍五入到整秒（事件时长只支持整数秒，
//                        故默认 1 s 基值下 J≤0.5 时多数乘客仍为 1 s —— 见 README 已知局限）。
inline int EntranceWalkSeconds(int passengerID, int baseSeconds)
{
    const Tuning& t = T();
    int sec = (t.EntranceSec > 0) ? t.EntranceSec : baseSeconds;

    if (t.EntranceSpreadSec > 0)
    {
        const int entrance = (int)(Mix32((unsigned int)passengerID * 2246822519u + 7u) & 3u);
        sec += entrance * t.EntranceSpreadSec;
    }

    if (t.TimeJitter > 0.0f && sec > 0)
    {
        const float u = Mix01((unsigned int)passengerID * 3266489917u + 11u);
        const float f = 1.0f + t.TimeJitter * (u - 0.5f);   // ×[1−J/2, 1+J/2]
        int scaled = (int)((float)sec * f + 0.5f);
        if (scaled < 1) scaled = 1;
        sec = scaled;
    }

    return (sec < 1) ? 1 : sec;
}

} // namespace yyf_patch

#endif // KERNELRUNTIMETUNING_H
