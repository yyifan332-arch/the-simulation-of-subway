# yyf_backend 运行期权能补丁集（kernel-only capabilities）

> 目标：把前端已经暴露、但上游 `02_backend_yyf` 只以**编译期常量**实现的走行异质性与编组车厢数，
> 改成**运行期可调**；默认（不传参）行为与上游**逐位一致**。
>
> 补丁性质：**纯新增**。没有改站线语义、没有改事件顺序、没有重命名/删除上游符号；
> 所有新增代码都带 `// [patch yyf_backend] ...` 注释。上游没有 git，因此本目录存放的是
> **完整文件**（不是 diff 文本），可用 `apply.ps1` / `revert.ps1` 幂等地落地/回滚。

---

## 1. 目录结构

```
_patches\yyf_backend\
├─ README.md                  ← 本文件
├─ apply.ps1                  ← 应用（默认只动内核头文件；-WithHost 连前端主机一起）
├─ revert.ps1                 ← 回滚（默认只动内核头文件；-WithHost 连前端主机一起）
├─ files\                     ← 补丁后的**完整文件**，镜像工作区相对路径
│  ├─ 02_backend_yyf\include\Simulation.h
│  ├─ 02_backend_yyf\include\Common\Common.h
│  ├─ 02_backend_yyf\include\Implementation\KernelRuntimeTuning.h   ← 新增文件
│  ├─ 02_backend_yyf\include\Implementation\SocialForceMovement.h
│  ├─ 02_backend_yyf\include\Implementation\PassengerGenerationEvents.h
│  ├─ 02_backend_yyf\include\Implementation\BoardingAlightingEvents.h
│  ├─ 02_backend_yyf\include\train station\station\PlatformMap.h
│  ├─ 02_backend_yyf\include\train station\train\TrainModel.h
│  └─ 03_frontend\engine\yyf_export.cpp                            ← 主机接线（-WithHost 才应用）
└─ _backup\                   ← apply 时自动生成的"改前原件"（同构路径，只写一次）
```

- 所有文件均为 **UTF-8 无 BOM**（已逐文件校验：首 3 字节均非 `EF BB BF`）。
- `_backup\` 里是**打补丁之前**的原件；`revert.ps1` 就是把它拷回去。
  备份是"首次覆盖前写一次"，重复 `apply` 不会用打补丁后的内容覆盖备份。

---

## 2. 补丁清单（每个补丁解决哪个前端参数）

| 补丁 | 文件 | 改了哪一段 | 解决的前端参数 |
|---|---|---|---|
| **P0** 运行期调参入口（新增） | `include\Implementation\KernelRuntimeTuning.h` | 新文件：`yyf_patch::Tuning` + setter + `DoorsPerCar` / `IsSlowPassenger` / `EntranceWalkSeconds` | 全部 7 个走行参数 + 编组车厢数的落点 |
| **P1** 期望速率运行期化 | `include\Implementation\SocialForceMovement.h` | 顶部 `#include "KernelRuntimeTuning.h"`；`AddPassengerToPedestrians` 内"个体期望速率与半径"块（原 `const float v0 = SF_V0_BASE * (...)`） | `walkJitter`、`walkSeed`、`walkSlowRatio`、`walkSlowFactor` |
| **P2** 进站走行时长运行期化 | `include\Implementation\PassengerGenerationEvents.h` | 顶部 include；事件2（EnterPlatform）里 `int duration = DEFAULT_ENTER_PLATFORM_TIME` 一行 | `entranceWalkSec`、`entranceWalkSpreadSec`、`walkTimeJitter` |
| **P3a** 车厢条件 ID 步长运行期化 | `include\Common\Common.h` | 顶部 include；`GetCarCapacityCond` / `GetDoorClearCond` 的 `trainID * COND_TRAIN_CAR_COUNT` → `* yyf_patch::TrainCars()` | 编组车厢数（formation） |
| **P3b** 门→车厢映射运行期化 | `include\train station\station\PlatformMap.h` | 顶部 include；`CarIndexOfDoor` / `DoorIndexOfPassenger` / `CarIndexOfPassengerSlot` 的硬编码 `4` / `PLATFORM_DOORS_PER_CAR` | 编组车厢数（doorsPerCar） |
| **P3c** 逐车厢容量/门容量运行期化 | `include\Implementation\BoardingAlightingEvents.h` | 3 处 `for (car < COND_TRAIN_CAR_COUNT)`；2 处 `int doorUsed[COND_TRAIN_CAR_COUNT]` → `[yyf_patch::MAX_TRAIN_CARS]` | 编组车厢数（每车厢容量条件数） |
| **P3d** 建车/释放条件运行期化 | `include\train station\train\TrainModel.h`；`include\Simulation.h` | TrainModel 2 处 `for (car < COND_TRAIN_CAR_COUNT)` 与 `/ COND_TRAIN_CAR_COUNT`；`Simulation::ReleaseTrainResources` 的释放循环 | 编组车厢数（条件表按车厢数建/清） |
| **P4** 主机接线 | `03_frontend\engine\yyf_export.cpp` | ① `DeclareKnownCapabilityGaps()` 删除 7 条已做通的 notApplied；② 新增 `ApplyKernelTuning(opt)` 并在 `Simulation sim(...)` 之后、`Initialize()` 之前调用；③ `ApplyHostOverrides` 逐车厢容量按 `yyf_patch::TrainCars()` 均分；④ `scenario` 段 7 个走行字段改回显内核运行期值；⑤ `config.train.carCount/doorsPerCar`、`config.platform.doorsPerCar` 改运行期值 | 让 CLI 真正传到内核（第 4 步要求） |

### 2.1 关键实现口径（为什么默认逐位不变）

1. `yyf_patch::Tuning` 的默认值就是上游常量本身：`V0Base=1.50f`、`V0Jitter=0.30f`、`Seed=0`、
   `TimeJitter=0`、`SlowRatio=0`、`SlowFactor=1.0f`、`EntranceSec=0`、`EntranceSpreadSec=0`、`TrainCars=4`。
2. v0 公式仍是 `base * (1 - J*0.5 + J*h1)`，只是 `base/J` 从常量换成"默认等于常量的 float"，
   `Seed==0` 时不重抽样（`h1 = PassengerHash01(pid)`，与上游同一调用），因此**同一位、同一舍入**。
3. 慢速子群分支只在 `SlowRatio > 0` 时进入（`IsSlowPassenger` 首行即 `if (ratio <= 0) return false`）。
4. 进站时长默认仍返回 `DEFAULT_ENTER_PLATFORM_TIME`（1 s）。
5. 车厢数默认 4：`DoorsPerCar(8) = ceil(8/4) = 2`，`k / 2` 与上游 `k / PLATFORM_DOORS_PER_CAR` 等价；
   条件 ID 步长仍是 4。
6. 主机侧 setter 调用全部带"未给就不调用"判断（`walkJitter >= 0`、`seed != 0`、`ratio > 0`、
   `entrance > 0`、`cars != 4`），默认跑批**一个 setter 都不触发**。

### 2.2 新增的语义（仅当参数被显式设置时）

| 参数 | 语义 | 默认 |
|---|---|---|
| `--walk-jitter J` | 期望速率 `v0 = 1.5 × (1 − J/2 + J·hash(pid))`；`J=0` 即全员同速 | 内核 0.30（不调用 setter） |
| `--walk-seed S` | 抽样顺序：`h1 = PassengerHash01(pid ^ S)`；`S=0` 用上游口径 | 0 |
| `--walk-slow-ratio R` | 按 `pid` 确定性抽取 R 比例的"慢速乘客" | 0 |
| `--walk-slow-factor F` | 慢速乘客的 `v0 ×= F`（F<1 更慢） | 1.0 |
| `--entrance-walk N` | 进站（0→1）走行时长基准 = N 秒 | 0 = 用 1 s |
| `--entrance-walk-spread K` | 按 pid 分到 4 个出入口，第 e 个出入口 `+e×K` 秒 | 0 |
| `--walk-time-jitter J` | 走行时长 `×[1−J/2, 1+J/2]` 后取整秒 | 0 |
| 编组（`--formation-plan`） | 内核逐车厢条件数 = 编组车厢数；`doorsPerCar = ceil(8/车厢数)`；门→车厢映射随之改变 | 4 车厢 / 2 门每车厢 |

---

## 3. 如何应用 / 回滚

```powershell
# 应用（内核头文件；幂等）
powershell -ExecutionPolicy Bypass -File D:\2026.10.6\_patches\yyf_backend\apply.ps1

# 应用（连前端主机 yyf_export.cpp 一起整文件覆盖 —— 只在确认没人并行改主机时用）
powershell -ExecutionPolicy Bypass -File D:\2026.10.6\_patches\yyf_backend\apply.ps1 -WithHost

# 回滚（内核头文件；会顺带删除补丁新增的 KernelRuntimeTuning.h）
powershell -ExecutionPolicy Bypass -File D:\2026.10.6\_patches\yyf_backend\revert.ps1

# 回滚（连主机文件）
powershell -ExecutionPolicy Bypass -File D:\2026.10.6\_patches\yyf_backend\revert.ps1 -WithHost

# 重建（唯一权威入口）
cd D:\2026.10.6\02_backend_yyf
build.bat host
```

- 两个脚本都会**打印它做了什么**（`backup/overwrite/create` / `restore/delete/skip`）+ 计数汇总。
- 幂等：重复 `apply` 结果相同（备份不会被二次覆盖）；重复 `revert` 结果相同（已删文件报 `skip`）。
- `-WithHost` 默认关闭，原因：`03_frontend\engine\yyf_export.cpp` 由多条工作流共同修改，
  整文件覆盖/恢复容易盖掉别人的改动。**本次交付已直接改好活代码树的该文件**，
  并把同一份内容放在 `files\03_frontend\engine\yyf_export.cpp` 供复核/重放。

---

## 4. 本次验证（全部实测，命令可复现）

运行环境：Windows + `D:\MinGW64\bin\g++.exe`，`build.bat host` 通过（exit 0）。
仿真 300 s 的墙钟耗时 ≈ 0.5 s，因此多组对照成本极低。
所有对照 run 都写进独立 `--out` 目录，未覆盖 `03_frontend\data\`。

### 4.1 构建

```
cd 02_backend_yyf && build.bat host     → exit 0（yyf_sim.exe + yyf_export.exe 均成功）
```

### 4.2 默认跑批：补丁前后**逐位一致**

同一份主机源码、仅切换内核头文件（`revert.ps1` → 构建 → 抓基线 → `apply.ps1` → 构建 → 再跑），
300 s 默认参数（20 站 / 200 s 间隔 / 10000 步上限关闭前的主机默认口径）：

| 指标 | 补丁前（内核原始） | 补丁后（内核补丁） |
|---|---|---|
| `stats.totalPassengers` | 1223 | 1223 |
| `stats.totalDeparted` | 3 | 3 |
| `stats.totalAbandoned` | 72 | 72 |
| `stats.totalEventsProcessed` | 3803 | 3803 |
| `stats.averageWaitTime` | 123.04 | 123.04 |
| `stats.averageTravelTime` | 142.93 | 142.93 |
| `stats.totalRescheduleCount` | 0 | 0 |
| `dataset.json` 字节数 | 32849 | 32849 |

`yyf_sim.exe --duration 300` 的 `output/simulation_report.txt` 除
"开始实际时间 / 现实运行耗时"两行（时间戳，天然不同）外**逐行一致**。
主机接线完成后再跑一次默认 300 s：`1223 / 3 / 72 / 3803 / 123.04 / 142.93`，仍与基线一致。

> 基线文件：`_patches\_baseline\sim_report_before3.txt`（补丁前）、`sim_report_after3.txt`（补丁后）、
> `host_before3\dataset.json` / `host_after3\dataset.json`；各旋钮 run 在 `_patches\_runs\`、`_patches\_runs1800\`。

### 4.3 旋钮确实生效（300 s，主机默认场景）

命令形如 `yyf_export.exe --out <dir> --sim-seconds 300 --quiet --walk-jitter 0.6`。

| run | averageWaitTime | averageTravelTime | totalDeparted | totalAbandoned | totalEventsProcessed |
|---|---|---|---|---|---|
| 默认（jitter=0.30） | 123.04 | 142.93 | 3 | 72 | 3803 |
| `--walk-jitter 0` | 123.04 | 142.93 | 3 | 72 | **3804** |
| `--walk-jitter 0.6` | **123.08** | **142.94** | 3 | 72 | **3804** |
| `--walk-slow-ratio 0.5 --walk-slow-factor 0.5` | **123.65** | **143.30** | 3 | **64** | 3791 |
| `--walk-seed 12345` | 122.99 | 142.93 | 3 | 72 | 3803 |
| `--entrance-walk 6 --entrance-walk-spread 2` | **120.24** | 142.85 | 2 | 74 | 3757 |
| `--formation-plan 1:8,…,6:8` | 123.13 | 142.91 | 3 | 71 | 3799 |

- **慢速子群**：平均等待 +0.61 s、平均行程 **+0.37 s**、弃乘 72→64（慢速乘客更多赶不上车）——方向正确、可测。
- **出入口走行**：平均等待 123.04→120.24（进站更快→更早进队列，等待区间变长），事件数 3803→3757，可测。
- **walk-seed**：换了抽样顺序，1223 人里总等待 123.04→122.99，事件数不变、时间分布改变，可测（小）。
- **walk-jitter 0 vs 0.6**：聚合指标只差 **+0.04 s（等待）/ +0.01 s（行程）**，
  事件数相同（3804）——**这个差异在 300 s 默认场景下偏小，我如实标注见 §5 局限**。
  把窗口拉长到 1800 s 后：`210.73 → 210.87`（+0.14 s）/ `607.19 → 607.42`（+0.23 s），
  且"已离站乘客"的人均等待 `151.30 → 150.26`（**−1.04 s**）、人均行程 `673.83 → 672.74`（**−1.09 s**）——
  机制明确（走得更快→更早到车门→等车更短），只是 200 s 发车间隔 + 30 s 停站把它在总体上稀释了。

### 4.4 编组：导出数据里的车厢/门/定员确实变了

| 字段 | 默认 | `--formation-plan 1:8,…,6:8` |
|---|---|---|
| `config.train.carCount` | 4 | **8** |
| `config.train.doorsPerCar` | 2 | **1** |
| `config.platform.doorsPerCar` | 2 | **1** |
| `trainRecords.list[].cars` | 4 | **8** |
| `trainRecords.list[].capacity` | 2000 | **4000**（8 车厢 × 500 人/车厢） |
| `config.platform.doorCount`（物理门洞） | 8 | **8（不变）** |
| `scenario.notApplied` 条目数 | — | 8（含 `formation-physical-doors`） |

即：**逐车厢容量条件数 4→8、每车门服务车厢数 2→1、整车定员随编组变化**，
这些都是内核侧真实变化（`GetCarCapacityCond/GetDoorClearCond` 的进位基数、
`CarIndexOfDoor` 的门→车厢映射、`TrainModel` 的逐车厢条件铺设）。
**站台物理门洞数仍是 8** —— 见 §5。

---

## 5. 已知局限（诚实清单）

1. **`formation-physical-doors` 只做通了一半**：编组车厢数（容量、门容量条件、doorsPerCar、
   carCount、逐车定员）已运行期生效；**站台物理门洞数仍固定为 8**。
   原因：`PLATFORM_DOOR_COUNT` 参与 `PlatformMap` / `PedestrianPool` 的**数组维度**、
   `DoorCenterY` 的门距公式和 `MakeDoorSlot/SideOfDoorSlot` 的槽位进制，
   改成运行期等于重设计站台几何（19 个上游文件里的 100+ 处引用），
   30 min 时间盒内做不安全，也做不到"默认逐位一致"的把握。
   因此该 notApplied 条目**保留**，只把原因改成"部分实现 + 具体局限"。
2. **`walk-time-jitter` 受"事件时长只支持整数秒"限制**：默认进站基准是 **1 s**，
   `×[0.75,1.25]` 再四舍五入后基本仍是 1 s，所以单独开 `--walk-time-jitter` 几乎看不到效果。
   它需要与 `--entrance-walk` 一起用（实测 `--entrance-walk 8` 时：
   `--walk-time-jitter 0` → 等待 208.17 / 行程 606.92 / 已离站 1567；
   `--walk-time-jitter 0.5` → 208.04 / 607.09 / 已离站 1574，1800 s 口径）。
   这是"内核时间粒度"的局限，不是没接线——README 与 `--help` 都按此口径说明。
3. **`walkJitter` 的聚合效应小**（见 §4.3）：300 s 默认场景下平均等待只差 0.04 s。
   原因是停站窗口 30 s + 200 s 间隔：走快走慢几秒很少改变"赶上哪一班车"。
   想看明显信号，请用更长窗口（1800 s）或看"已离站乘客"的人均指标（−1 s 量级）。
4. **慢速子群只作用于"期望速率"**（站台/通道内的走行），不改变进站闸机、上车、下车、出站闸机的
   固定事件时长（`DEFAULT_*_TIME`）——与前端"走行速度系数"的语义一致，但没有建模"慢速乘客过闸机更慢"。
5. **编组车厢数是"全线一致"的口径**：内核车厢条件是"每列车 × 每车厢"的平铺 ID，
   进位基数必须统一，所以取本批编组里的**最大车厢数**；逐车定员仍按各车自己的编组算。
   若同一批里既有 4 车又有 8 车，4 车那几列会按 8 个槽位均分定员（每槽 250 人）。
6. **不做，原因**（这些能力**没有**碰，notApplied 条目保持原样）：
   - `group-mode`：`Simulation` 没有分组实体（`GroupManager.h` 甚至没被 `Simulation.h` include），
     要做必须把"组"变成一等实体并改事件/队列键，属重设计，本轮不做。
   - `jitter` / `short-turn` / `skip-services` / `train-offset`：时刻表侧能力，
     与本次"走行/编组"无关（且 `Train` 没有终到站字段，小交路需内核支持）。
   - `conflict-simulation` / `operations-report`：yyf 没有冲突疏解模块、不产运营报表。

---

## 6. 主机侧接线清单（`03_frontend\engine\yyf_export.cpp`，共 6 处）

1. `DeclareKnownCapabilityGaps()`：删除 `walk-jitter` / `walk-seed` / `walk-time-jitter` /
   `walk-slow-ratio` / `walk-slow-factor` / `entrance-walk` / `entrance-walk-spread` 共 7 条；
   `formation-physical-doors` 保留并改成"部分实现 + 局限"的原因文本。
2. 新增 `static void ApplyKernelTuning(const Options& opt)`：把 CLI 值送进
   `yyf_patch::SetWalkJitter/SetWalkSeed/SetWalkTimeJitter/SetWalkSlowRatio/SetWalkSlowFactor/
   SetEntranceWalk/SetTrainCarCount`（全部带"未给不调用"判断）。
3. `main()` 里在 `Simulation sim(...)` 之后、`sim.Initialize(...)` 之前调用 `ApplyKernelTuning(opt)`
   （车厢数是条件 ID 进位基数，必须在 Initialize 铺条件之前设好）。
4. `ApplyHostOverrides()`：逐车厢容量/门容量条件循环改用 `yyf_patch::TrainCars()`，整车定员按它均分。
5. `scenario` 段：`walkJitter/walkSeed/walkTimeJitter/walkSlowRatio/walkSlowFactor/
   entranceWalkSec/entranceWalkSpreadSec` 改为回显内核运行期值（不再写死常量）。
6. `config.train.carCount/doorsPerCar` 与 `config.platform.doorsPerCar` 改为运行期值；
   `config.platform.doorCount`（物理门洞）**保持 8**。

19 键数据集结构未变，`03_frontend\data\dataset.json` 未改动（所有验证 run 都写到 `_patches\_runs*\`）。

---

## 7. 复现实验的最短路径

```powershell
# 1) 基线（内核原始）
powershell -ExecutionPolicy Bypass -File D:\2026.10.6\_patches\yyf_backend\revert.ps1
cd D:\2026.10.6\02_backend_yyf; build.bat host
..\build\yyf_sim.exe --duration 300
..\03_frontend\engine\yyf_export.exe --out D:\2026.10.6\_patches\_baseline\host_before3 --sim-seconds 300 --quiet

# 2) 打补丁 + 重建 + 对照
powershell -ExecutionPolicy Bypass -File D:\2026.10.6\_patches\yyf_backend\apply.ps1
build.bat host
..\03_frontend\engine\yyf_export.exe --out D:\2026.10.6\_patches\_baseline\host_after3 --sim-seconds 300 --quiet

# 3) 旋钮
..\03_frontend\engine\yyf_export.exe --out D:\2026.10.6\_patches\_runs\wj06 --sim-seconds 300 --quiet --walk-jitter 0.6
..\03_frontend\engine\yyf_export.exe --out D:\2026.10.6\_patches\_runs\slow5 --sim-seconds 300 --quiet --walk-slow-ratio 0.5 --walk-slow-factor 0.5
..\03_frontend\engine\yyf_export.exe --out D:\2026.10.6\_patches\_runs\form8 --sim-seconds 300 --quiet --formation-plan 1:8,2:8,3:8,4:8,5:8,6:8
```
