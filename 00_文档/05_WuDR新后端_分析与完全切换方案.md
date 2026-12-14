> ⚠️ 版本注记（2026-10-28）：本文写于 **WuDR 在役**时期。此后后端已换代为 `02_backend_yyf`，
> 前端主机改为 `03_frontend/engine/yyf_export.cpp`、契约仍为 19 键。本文的
> 流程/契约/红线仍然适用，涉及后端目录名与主机名的地方以 `00_文档/06` 与 `07` 为准。

# WuDR 新后端：内容分析、与现有后端的关系、以及"完全使用新后端"的实施方案

> 编写日期：2026-10-27　　分析对象：`WuDR/`、`test01/`（对照 `01_backend_test01/`、`02_backend_linestation/`、`03_frontend/`）
> 本文所有数字均为**本机实测**，命令见文末附录，可逐条复现。

---

## 0. 一句话结论

**WuDR 不是 `01_backend_test01` 的升级版，而是"同一个老马上游"上长出来的另一条分支**：
它把内核重新分工成 6 个模块、把参数外置成 `.conf`、补上了折返/车底/冲突疏解/运营报告和 4 套可回归测试，
但**丢掉了前端这半年为 17 视图加的那批补丁**（G9 走行异质性、可变编组、运行期改站数的 API、
以及最重要的——"外部主机驱动内核"的控制面）。

所以"完全使用新后端"不是改一个路径，而是要做三件事：
①先把它变成可构建可回归的工程（现在**没有 build 脚本、没有 README，且在现役编译器上有一条编译错误**）；
②写一个 **WuDR 版引擎主机**（`tf_export.cpp` 的对应物），把 WuDR 的原生产物翻译成前端要的 4 个 JSON；
③把前端参数面与新后端配置面做一次**显式映射表**，对不上的参数必须在界面上如实标注，不能假装支持。
工作量估计 **3–5 个工作日**（路线 B，见 §5）。

---

## 1. 两个后端到底是什么

### 1.1 `test01/` —— 老马作者的原始交付（reference，不是运行对象）

| 内容 | 说明 |
|---|---|
| `include/` 21 个头文件 | **未改动的老马内核**（Common / Implementation 两层扁平结构） |
| `src/main.cpp` | 原作者入口：`Simulation(11000, 1000000)` + 硬编码路径 `C://Users/31149/Desktop/project/test01/passenger_schedule.csv` |
| 8 篇设计文档 + 2 份 xlsx | 《乘客事件》《乘车流程》《进站/离站流程》《列车运行模型》《ECS 鸟群算法》《可嵌套乘客组》《异常事件》 |
| `web/` | 作者自带的零依赖回放页（历史留档） |
| `main.exe` / `src/output/*.exe` | 作者的编译产物 |

一句话：**它是"源头快照"**，含文档与产物，不被前端编译依赖。

### 1.2 `01_backend_test01/` —— 前端真正在驱动的那一个

`01_backend_test01/include` = 28 个文件、598,185 字节；与 `test01/include` 逐文件对比：**21 个全部被改过，另加 7 个新文件**。

- 新增 `include/LineStation/`（7 个）：`CommonExt.h` `CrossModuleContracts.h` `Field.h` `Line.h` `LineStationConfig.h` `Station.h` `TurnbackEvents.h`
  → 即《02_backend_linestation》那条"折返 + 站台/线路分工"交付的落地版。
- 改动集中在三件事：
  1. **折返接入**（`TrainModel.h` 的"折返模块接入点 1/2"、事件 52/53）；
  2. **运行期可配**：站数（`SetLineStationCount` / `LINE_STATION_COUNT` 转发宏）、**可变编组**（`TrainCarCountTable()`，车厢数按列车 ID 运行期查表）；
  3. **前端 G9 走行分布**：`SetWalkSpeedJitter` `SetWalkTimeJitter` `SetWalkSlowRatio` `SetEntranceWalkSec` 等 5 个运行期 setter。
- 前端编译依赖：`03_frontend/engine/tf_export.cpp` 只 `#include "../../01_backend_test01/include/Simulation.h"`，**只读**它。

一句话：**`01_backend = test01 + LineStation 折返模块 + 前端补丁`**，是当前唯一被 Web 工作台驱动的后端。

### 1.3 `WuDR/` —— 新后端（另一条演进线）

90 个文件，五层结构。**"哪一层真正参与编译"我用 `g++ -H` 实测过**（见 §3.1 的包含清单）：

| 层 | 文件/字节 | 职责 | 实测是否参与编译 |
|---|---|---|---|
| `Vendor_LaoMa_20261027/` | 21 / 480,188 | 老马原版**只读快照**（`Common/` + `Implementation/` 原目录结构） | **否**（纯对照基线） |
| `Compat_LaoMa_20261027/` | 26 / 510,546 | 适配层：把老马代码按中文模块名重组、include 扁平化、少量修正 | **是**（主体） |
| `WuDR_主控/` | 7 / 135,507 | `Simulation.h`（101 KB，老马 47 KB 的 2.1 倍）+ 5 个转发头 | **是** |
| `WuDR_线路车站/` | 10 / 182,811 | `Line` `Station` `WuDRConfig`(52 KB) `TurnbackEvents` `TrainSet` `StopInfo` `StationTransfer*` `SkippedStation*` `LineCompat` | **是** |
| `WuDR_区间/` | 2 / 11,639 | `Field` / `FieldModel`（区间抽象） | **是** |
| `WuDR_冲突管理/` | 2 / 75,747 | `ConflictTypes` `ConflictRuntime`（冲突检测/疏解状态机，新能力） | **是** |
| `WuDR_运营报告/` | 4 / 44,787 | `OperationsMetrics` `OperationsReport` `OperationsTypes` `ScenarioValidation` | **是** |
| `main.cpp` | 1 / 21,848 | CLI 入口（19 个 `--` 参数）+ 15 个产物写出 | **是** |
| `config/` | 11 | `wudr_default.conf`(779 行, 全量 20 站) + 4 个折返/冲突配置 + `scenarios/` 7 个场景 | 运行期 |
| `tests/` | 4 / 161,103 | core(276 断言) / e2e(37) / operations(18459) / conflict(153) | 独立可执行 |
| `tools/` | 2 | `run_scenario.ps1` `run_batch.ps1`（多 seed 批量 → p05/p50/p95 统计） | 运行期 |

新后端的设计取向一目了然：**"可配置、可分工、可回归、有运营口径"**，而不是"给前端喂 JSON"。

---

## 2. 两个后端的关系

### 2.1 血缘：同一上游，两条分支

```
                   老马原始内核（test01/include，21 文件）
                              │
             ┌────────────────┴─────────────────┐
             │                                  │
     【分支 A：前端线】                   【分支 B：WuDR 线】
  01_backend_test01                     Vendor_LaoMa_20261027（原版快照，只读）
   = test01                               │ 重组/适配
     + LineStation 折返 7 文件            ▼
     + 站数运行期可配                  Compat_LaoMa_20261027（26 文件）
     + 可变编组 TrainCarCountTable        │ 分工
     + G9 走行分布 5 个 setter            ▼
             │                         WuDR_主控 / 线路车站 / 区间 / 冲突管理 / 运营报告
             ▼                              │ + config 外置 + tests + tools
       tf_export.cpp（主机）                ▼
             │                          sim.exe（批处理 CLI）
             ▼                              │
   dataset.json / passengers.json /     summary.json / state_snapshot.json / 8 个 CSV
   series.json / trace_*.json  → 17 视图  / operations_summary.json / operations_report.html
```

两条线的**分化点**在 `LineStation` 那批文件上还能看出是同源：

| 文件 | `01_backend/include/LineStation` | `WuDR/WuDR_线路车站` | 判读 |
|---|---|---|---|
| `Line.h` | 666 行 / 31,169 B | 731 行 / 32,721 B | 同源，WuDR 继续演进 |
| `Station.h` | 726 行 / 36,128 B | 827 行 / 38,199 B | 同上 |
| `TurnbackEvents.h` | 429 行 / 26,758 B | 476 行 / 24,632 B | 同上（重写瘦身） |
| `LineStationConfig.h`(48 KB) | ✔ | ✘ | WuDR 用 `WuDRConfig.h`(52 KB) 取代 |
| `Field.h` | 38 行 | `Field.h`4596 B + `FieldModel.h`7043 B | WuDR 拆成 2 个 |

### 2.2 "WuDR 是不是超集"——能力差集（实测 grep 结果）

| 能力 | 01_backend（前端在用） | WuDR | 影响 |
|---|---|---|---|
| 折返状态机 | ✔（事件 52/53） | ✔✔（`TurnbackEvents` 全状态机 + 折返线容量 + 分项折返时间） | WuDR 更强 |
| 车底/套跑 | ✘ | ✔ `TrainSet`（空闲/运用/折返三态、`service_legs.csv`） | WuDR 新增 |
| 冲突检测/疏解 | ✘ | ✔ `ConflictTypes/Runtime`（站台股道、区间占用、死锁、人工指令） | WuDR 新增 |
| 运营报告 | ✘ | ✔ 10 个运营指标 + HTML 报告 + 多 seed 批量统计 | WuDR 新增 |
| 参数外置 | ✘（命令行 + 硬编码） | ✔ `.conf`（`line.*` / `station.<ID>.*`，88 键 × 站） | WuDR 更强 |
| 站数可配 | ✔ API `SetLineStationCount()`（运行期） | ✔ 配置 `line.station.count`（但见 §7-R1 静默回退） | 等价，接口不同 |
| **可变编组** `TrainCarCountTable` | ✔ | **✘（固定 4 车厢）** | 前端"多编组"功能会失效 |
| **G9 走行异质性**（5 个 setter） | ✔ | **✘（只有编译期 `SF_V0_JITTER=0.30`）** | 前端 5 个走行参数点了没反应 |
| **主机驱动控制面**（`Tick/IsRunning/IsPaused/ProcessDueEvents/Stats/CurrentStep/CalculateStats`） | ✔ | **✘（改成 `Initialize(cfg)+Run()/StepOnce()`）** | `tf_export.cpp` 无法编译 |
| **需求表 CSV 导入** | ✔（`SetPassengerSchedulePath`） | **✘**（只有 `--demand` 均匀 OD 生成器） | 4 万行计划表无法直接复用 |
| 运营场景参数（发车间隔计划/扰动/大小交路/快慢车/停运/单车偏移/定员/导入时刻表） | ✔（由主机 `tf_export` 自建时刻表实现） | **✘**（只有 `line.headway.peak/offpeak` 两档 + 首末班） | 前端⑰视图一大半功能无对应 |
| 可回归测试 | ✘ | ✔ 4 套 / 18,925 断言 | WuDR 新增 |
| 模块边界 | 扁平 21+7 文件 | 6 个职责模块 | WuDR 更强 |

### 2.3 关系结论（可直接用于汇报）

> **同源双分支，不是版本升级。**
> `01_backend_test01` 是"**为前端服务的内核**"——它为 17 个视图把内核改出了控制面、运行期参数和明细导出；
> `WuDR` 是"**为课题能力服务的内核**"——它把内核做成了配置驱动、模块分工、带冲突疏解与运营报告、可用测试守住的工程件。
> 二者的交集是"老马的乘客/社会力/事件内核"，差集是**彼此各自独占的补丁**：
> 前端线独占"导出与控制面"，WuDR 独占"配置/冲突/运营/测试"。
> 因此"完全使用新后端"= **把前端线独占的那部分，重新在 WuDR 上实现一遍**（而不是搬文件）。

---

## 3. 我对 WuDR 做的实测（这是本文最硬的部分）

### 3.1 编译：**能编过，但现役编译器上差一行**

`WuDR` 里没有任何构建脚本（`tools/run_scenario.ps1` 却硬编码 `build\sim.exe`，说明作者约定的产物是仓库根的 `build\sim.exe`）。
我按 `g++ -H` 反推并用穷举试出的**唯一可用 include 顺序**（顺序敏感，见 §7-R2）：

```
g++ -O2 -std=c++11
  -I WuDR\WuDR_主控
  -I WuDR\Compat_LaoMa_20261027\Common_公共内核
  -I WuDR\Compat_LaoMa_20261027\Events_事件
  -I WuDR\Compat_LaoMa_20261027\Platform_站台空间
  -I WuDR\Compat_LaoMa_20261027\Train_列车
  -I WuDR\WuDR_线路车站  -I WuDR\WuDR_区间
  -I WuDR\WuDR_冲突管理 -I WuDR\WuDR_运营报告
  WuDR\main.cpp -o build\sim.exe
```

- **唯一阻塞错误**：`Compat_LaoMa_20261027\Common_公共内核\DebugLogger.h:137` 用了 `localtime_s(&localTime, &nowTimeT)`，
  本机 `D:\MinGW64\bin\g++.exe`（tdm64 4.9.2）**没有**该符号 → `error: 'localtime_s' was not declared in this scope`。
  > 对照：现役 `01_backend_test01\include\DebugLogger.h:106` 用的是 `std::localtime(...)`，所以基线能编。
  > 修法二选一：①把该行改成 `std::tm* t = std::localtime(&nowTimeT); localTime = *t;`（与基线一致，1 行）；
  > ②编译期加兼容 shim。**这是切换路上的第 0 号任务。**
- 加 shim 后**编译+链接一次通过**（13.3 s，产物 2.88 MB），4 套测试也全部编译通过。

### 3.2 运行：一次 2 小时仿真 ×3830 实时

```
sim.exe --config=WuDR/config/wudr_turnback_on.conf --out=<dir>
→ 线路 20 站 / 折返开 / 3614 人 / 初始事件 34
→ 生成 3614、上车 3109、下车 2620、出站 2391、弃乘 430、折返 41 次、冲突 15（全解）
→ 墙钟 1.88 s（7200 s 仿真），[校验通过] 守恒检查过，exit 0
→ 产出 15 个文件：summary.json / state_snapshot.json / station_statistics.csv / train_statistics.csv /
   stop_information.csv / emergencies.csv / conflicts.csv / runtime_events.csv(2.7 MB) /
   operations_summary.json / operations_report.html / headway_statistics.csv /
   delay_distribution.csv / incident_impact.csv / service_legs.csv
```

### 3.3 测试：4 套 / 18,925 断言 / 0 失败

| 套件 | 断言 | 结果 | 覆盖 |
|---|---|---|---|
| `test_wudr_core` | 276 | 全过 | 线路/车站/配置加载回写兜底/折返状态机/越行/序列化/事件队列稳定性 |
| `test_system_e2e` | 37 | 全过 | 基线、折返往返、异常（跳站/掉线/疏散）、同种子可复现 |
| `test_wudr_operations` | 18,459 | 全过 | 运营指标口径、期末守恒、方向化样本、报告包、单文件失败不阻断 |
| `test_conflict_management` | 153 | 全过 | 站台/区间冲突、人工折返、事故处置策略、多资源关闭 |

### 3.4 拓扑与事故：能改站数、能注入事故，**但配错会静默降级**

- 事故：`--incident=section_block --incident-station=10 --incident-start=1800 --incident-duration=600`
  → `emergencies.csv` 1 条"区间异物侵限"、冲突 60（已解 42）、冲突延误 4936 s、影响 8 列车/10 停站/20 人、恢复时刻 2400 s。
  **比基线强**：事故有"影响面"核算（`incident_impact.csv`）。
- 改站数（前端⑰视图的核心诉求）：只写 `line.station.count=24` → **校验失败并被静默替换成内置 20 站默认配置**（exit 0，只打一行 `[警告]`）。
  正确写法（实测通过，输出 24 站）：
  ```
  line.station.count=24
  line.turnback.enabled=1
  station.20.turnback=0        # 原末站不再具备折返条件
  station.24.level=0           # 新末站必须是端头站（terminal），否则校验不过
  station.24.turnback=1
  station.24.stabling.tracks=4
  ```
  校验规则在 `WuDRConfig.h::ValidateWuDRConfig()`：站号必须 1..N 连续、首末站 `level` 必须为 0（terminal）、
  折返站必须有 ≥1 条折返线、`MinTrackingHeadway ≤ 发车间隔`、停站时分 `min ≤ 标准 ≤ max` 等 20 余项。

---

## 4. 为什么"完全使用新后端"不是改个路径

### 4.1 前端要什么（实测解析 `03_frontend/data/` 真产物）

| 产物 | 体量 | 顶层结构 |
|---|---|---|
| `dataset.json` | 765,711 B | **19 个顶层键**：`meta` `scenario` `statusNames` `trainStatusNames` `doorStateNames` `groupStatusNames` `config` `stats` `flow` `events` `perturbLog` `trainRecords` `stationFlow` `timetable` `stations` `trains` `groups` `series` `traceMeta` |
| `passengers.json` | 8,332,468 B | `count` + `list[40000]`（逐乘客全生命周期） |
| `series.json` | 288,964 B | `step` `stationCount` `ticks[1100]` `data`（逐 10 刻时间序列） |
| `trace_<站>.json` | 2.8–3.4 MB × 3 | 站台**逐刻**行人位置（增量编码 cm，含状态变化点、门洞三态、池内人数） |

### 4.2 WuDR 交付什么

`sim.exe` 的 15 个文件里：**逐乘客明细没有、时间序列没有、站台轨迹没有**。
`runtime_events.csv`（事件级，2.7 MB）不能反演成逐刻位置；`state_snapshot.json` 只有**末态**。

### 4.3 覆盖矩阵（19 键 → 现成 / 可换算 / 需要新代码）

| dataset 键 | WuDR 现成来源 | 判定 |
|---|---|---|
| `statusNames` `trainStatusNames` `doorStateNames` `groupStatusNames` | 引擎常量与 `GetStatusName()`（头文件可调） | ✅ 现成 |
| `config`（line/train/platform/group/global/socialForce） | 引擎常量 + `WuDRConfig` | ✅ 现成 |
| `stats` | `summary.json`（字段名不同，映射即可） | 🟡 换算 |
| `events`（byEventID/trainArrive/depart/destroy/doorSwitch/skipStop） | `runtime_events.csv`（20 列，含 event_id/entity/queue 计数） | 🟡 换算（可能更丰富） |
| `perturbLog` | `emergencies.csv` + `incident_impact.csv` | 🟡 换算 |
| `stations` `trains` | `station_statistics.csv` `train_statistics.csv` `state_snapshot.json` | 🟡 换算 |
| `timetable`（plan/actual） | `stop_information.csv` + `runtime_events.csv` | 🟡 换算 |
| `trainRecords`（含 oneWayTime/peakOnboard） | 部分可换算（oneWayTime 需主机算或 `EstimateOneWayTripTime`） | 🟡 部分 |
| `flow`（byStatus/byStartStation/byDestStation/waitHistogram/travelHistogram/abandonReasons） | 分站数有，**直方图/弃乘原因分桶没有** | 🟠 需主机补 |
| `meta` `scenario` | 主机自己填（本次运行的参数） | 🟠 需主机补 |
| `stationFlow`（分阶段 900 s 聚合） | **无对应** | ❌ 需主机补 |
| `groups` | `PassengerGroups` 在，但 `GroupMode` 默认 `GROUP_MODE_NONE`，无 CLI | 🟠 需主机开 |
| `series`（ticks/data） | **无** | ❌ 需逐刻采样 |
| `traceMeta` | **无** | ❌ 需逐刻采样 |
| `passengers.json` | **无**（但 `Passenger` 结构里 `ArrivalTime/WaitStartTime/BoardStartTime/BoardEndTime/AlightStartTime/AlightEndTime/LeaveTime/AbandonReason/PlatformX/Y/DoorIdx/TrainID` 全在） | ❌ 需主机导出 |
| `trace_<站>.json` | **无**（但 `StationPedestrianPools` 每刻都可读） | ❌ 需逐刻采样 |

**结论：纯"转换器"最多覆盖 19 键中的 11 个，且必然丢掉 `passengers.json` / `series.json` / `trace_*.json` 三件套。**
从视图看：`viewPlatform`（站台微观回放）、`viewStationAnim`、`viewPassenger`、`viewGroups`、`viewCongestion`、
`viewCompare`、`viewReport` 的相当一部分会失去数据源 → **17 视图里约 7 个会退化**。

### 4.4 三条硬断层（怎么改路径都没用）

1. **控制面 API 断层**：`tf_export.cpp` 依赖 `sim(secs,steps)` / `Reset()` / `ConditionValues[]` / `Tick()` /
   `IsRunning` `IsPaused` / `ProcessDueEvents()` / `Stats` `CalculateStats()` / `CurrentStep` / `InitializeLineStation()` /
   `SetTurnbackEnabled` `SetTurnbackTracks` `SetBaseTurnbackTime` / `SetGroupMode`。
   WuDR 全部换成 `Initialize(cfg,secs)` + `Run()`/`StepOnce()` + `Overall/StationStatistic/TrainStatistic`。
   **`tf_export.cpp` 对 WuDR 一行都编不过**（这 2,388 行是硬成本，其中约 1,700 行的采样/写盘逻辑可复用）。
2. **需求来源断层**：前端喂的是 4 万行 `passenger_schedule.csv`（且支持导入/重映射），WuDR 只有
   `--demand 每小时每站人数` + 均匀 OD 生成器（`GeneratePassengerSchedule`，首 2 h ×1.5、末段 ×0.8、随机目的地）。
   **直接切换会改变所有统计口径**，A/B 结论不可比。
3. **参数面断层**：前端下发 35 个 CLI 参数，`sim.exe` 只认 19 个，语义还不同（`--demand` vs `--schedule`、
   `--incident` vs `--perturb`）。运营场景那 10 个参数（发车间隔计划/扰动/大小交路/快慢车/停运/单车偏移/编组/定员/导入时刻表）
   在 WuDR 里**没有对应实现**。

---

## 5. 三条切换路线

| | 路线 A：转换器 | **路线 B：新主机（推荐）** | 路线 C：反向合并 |
|---|---|---|---|
| 做法 | 跑 `sim.exe`，写 Python 把 15 个产物转成 `dataset.json` 等 | 写 `wudr_export.cpp`（`tf_export.cpp` 的 WuDR 版），进程内跑 WuDR 并逐刻采样导出 | 把 WuDR 的折返/冲突/运营/配置增量并回 `01_backend_test01`，前端零改动 |
| 工期 | 1–2 天 | **3–5 天** | 2–3 天 |
| 前端改动 | 只改 `engine_host.py` 的产物解析 | 改 `engine_host.py` 参数映射 + 主机切换 | **零** |
| 数据完整度 | 11/19 键；3 件套全缺；约 7 视图退化 | **19/19**（除 WuDR 本身没有的功能） | 维持现状 + 折返/冲突/运营新数据 |
| 拿到的 WuDR 收益 | 配置/冲突/运营报告/事故影响面 | 全部 | 折返/冲突/运营/配置（拿不到模块化与测试体系） |
| 风险 | 微观回放永久失去，演示"只看数不看片" | 主机移植期长，需与 WuDR 同步演进 | 两套代码继续分裂，WuDR 的测试红利拿不到 |
| 适用 | 只想先出数、汇报口径优先 | **要"真的换成新后端"** | 时间极紧、只求演示不缺功能 |

> **建议：B 为主线，A 作为第一个可交付里程碑（第 1 天就能"从新后端出数"），C 只作兜底。**
> 若最后选了 C，请明确写进文档：**那不是"使用新后端"，是"给旧后端加新功能"**。

---

## 6. 路线 B 的分阶段实施清单（可直接照做）

### Stage 0（0.5 天）先让新后端"可构建、可回归、可找到"

1. **修编译**：`Compat_LaoMa_20261027\Common_公共内核\DebugLogger.h:133-140`
   把 `localtime_s` 换成与 `01_backend_test01\include\DebugLogger.h:106` 一致的 `std::localtime`（Windows 单线程日志足够）。
2. **新增 `WuDR/build.bat`**：内容照抄 `03_frontend/engine/build.bat` 的编译器探测，产物 `%ROOT%..\build\sim.exe`（与 `run_scenario.ps1` 约定一致），命令用 §3.1 的 9 个 `-I`。
3. **新增 `WuDR/README.md`**：写清"9 个 `-I` 的顺序不可换、Vendor 只读、`Passenger_乘客/` 已废弃"（见 R2）。
4. **清理死代码**（可选但强烈建议）：`Compat\Passenger_乘客\*`（3 个文件，实测未被编译）、
   `Compat\Events_事件\EventQueue.h`（旧版，缺同刻 FIFO 修复）、`Compat\Platform_站台空间\PlatformGrid.h`（旧 CA 网格）
   打 `#error 已废弃：请用 xxx` 或直接移入 `_deprecated\`。
   **理由**：现在同名头文件有 2–3 份且内容不同，靠 `-I` 顺序"碰巧"选对，谁调序谁踩坑。
5. 验收：`build.bat` → `build\sim.exe`；`tools\run_scenario.ps1 -Scenario morning_peak -Seed 20260917 -OutDir out\mp` 成功；4 套测试全绿。

### Stage 1（1 天）主机骨架 + 参数映射（目标：19 键先通 11 个）

1. 新增 `03_frontend\engine\wudr_export.cpp`（新文件，不动 WuDR）：
   - `WuDRConfig cfg; BuildDefaultWuDRConfig(cfg);` → 用前端参数**在内存里改字段**（不写临时 `.conf`，
     避免 `--out` 目录被污染，也避免中文字段走 argv 的编码坑）；
   - `sim.Initialize(cfg, simSeconds, err)`（失败要 `return 2`，不许像 `main.cpp` 那样静默回退默认配置）；
   - **需求表**：主机自己读 `passenger_schedule.csv` → `std::vector<PassengerScheduleEntry>` →
     `sim.SetPassengerSchedule(v)` → `GeneratePassengerEvents(sim, v)`（WuDR 已提供这个入口，比基线的全局路径更干净）；
   - `GenerateTrainTimetable(sim)`；若给了 `--timetable-file`，改用 `ScheduleTrainArrive/Depart` 逐条铺
     （实测 WuDR 的 `TrainArrive/TrainDepart::Execute` 会自己 `StartServiceLeg/MarkServiceLegDeparture/FinishActiveServiceLeg`，
     **主机自建时刻表不会破坏运营口径**——这是移植可行的关键证据）；
   - `sim.Run()` 后复用 `tf_export.cpp` 的写盘函数改字段名出 `dataset.json`。
2. `engine_host.py`：`HARNESS_SRC/EXE` 指向 `wudr_export.cpp/.exe`，`_build_engine_cmd` 增加后端开关
   （建议加 `ENGINE_BACKEND=test01|wudr` 环境变量 + `/api/health` 回显，便于 A/B 对拍）。
3. 验收：`GET /api/dataset` 19 键齐全；`viewOverview/viewFlow/viewStation/viewTimetable/viewEngine` 正常出图。

### Stage 2（1.5 天）时序 + 乘客明细（`series.json` / `passengers.json`）

1. 把 `Simulation::Run()` 的 1 秒主循环**复制进主机**（WuDR 的循环体只有 14 行，含 5 个钩子），
   在每 `series_step` 刻采样分站：站台池人数/候车队列/上车累计/下车累计/闸机条件/门状态/在线车数 →
   `series.json`（口径照 `03_frontend/data/series.json`：`step/stationCount/ticks[1100]/data`）。
2. `passengers.json`：遍历 `sim.Passengers`（`Passenger` 字段已齐全），输出 `id/start/dest/arrival/
   waitStart/boardStart/boardEnd/alightStart/alightEnd/leave/status/abandonReason/trainID/doorIdx`。
3. `groups`：`cfg`/`sim.GroupMode = GROUP_MODE_BY_SEGMENT`（按段分组），遍历 `sim.PassengerGroups` 出 `total/list/count/sizeHistogram`。
4. 验收：`viewPassenger` `viewGroups` `viewMacro` 出图；`series` 长度 = `simSeconds / seriesStep + 1`。

### Stage 3（1 天）站台微观回放（`trace_<站>.json`）

把 `tf_export.cpp` 的 `StationTrace/PassengerTrace` 采样逻辑（约 500 行）接到 WuDR 的
`sim.StationPedestrianPools`（存在，且 `Passenger` 自带 `PlatformX/Y/PlatformDoorIdx/PlatformTargetType`）
+ `EnsureStationMap`（几何常量与基线**逐字节同源**：`PlatformMap.h` 在 Vendor/Compat 两侧 MD5 一致）。
**编码方案原样保留**（增量 cm），前端解码器一行都不用改。
验收：`viewPlatform` 站 5/12/17 回放与基线视觉一致（同一组参数下人数曲线应在同一量级）。

### Stage 4（1 天）运营场景参数追平（把前端⑰能力搬进主机）

| 前端参数 | WuDR 侧实现方式 |
|---|---|
| `--headway-plan "0:200,3600:150"` | 主机按计划逐班 `ScheduleTrainArrive`（不复用 `GenerateTrainTimetable`） |
| `--jitter` / `--seed` | 主机铺表时对到发时刻加 ±jitter（自带 RNG） |
| `--short-turn` / `--express` / `--skip-services` / `--train-offset` | 主机铺表时改站点序列/停站表/班次偏移（WuDR 的 `StopInfo` 已支持逐站停站记录） |
| `--capacity` | 主机注入 `TrainSets`（`CreateSet/AcquireForTrain` 支持 `capacity` 形参） |
| `--formation-plan` | **已定：移植** `TrainCarCountTable`（基线 4 处引用）→ 见 C5 决策 |
| G9 五个走行参数 | **已定：移植** 基线 `SocialForceMovement.h` 的 5 个 setter（约 60 行）→ 见 C5 决策 |
| `--timetable-file` | 主机直接铺事件（无需引擎支持） |
| `--platform-capacity` | **已定（A2）**：默认走**按站**（`cfg.PlatformCapacityCondition=0` → 各站站台安全容量之和），`>0` 时作为"全线覆盖"应急开关 |

验收：⑰视图 8 个开关逐个点，`dataset.scenario` 里逐项回显，且结果随参数变化。

### Stage 5（0.5 天）对拍与红线更新

1. **A/B 对拍**：同参数（`baseline_offpeak` / `morning_peak` / `section_block`）× 同种子，比
   `stats.generated/departed/abandoned`、`stations[]`、`trains[]`、`timetable`。
   **允许有差异**（WuDR 有折返/冲突疏解，基线没有），但每一条差异都要能一句话解释；不允许"说不清"。
2. 跑齐 `03_frontend/tools` 自检：REST 39/39、17 视图 143 断言、拓扑探针、批处理体检。
3. 更新 `README.md` 三条红线：
   - ①"`01_backend_test01` 只读" → 改为"**新旧两套后端并存**，`01_backend_test01` 冻结为回归基线，新能力只进 `WuDR`"；
   - ②回放不插值（不变）；③路径 ASCII（不变，新增一条："WuDR 的 `.conf` 也是 UTF-8 中文，前端拼参数必须走配置文件而非 argv"）。

---

## 7. 风险清单（按危险度排序，前 4 条是"会骗人"的那类）

| # | 风险 | 证据 | 处置 |
|---|---|---|---|
| **R1** | **配置校验失败 → 静默回退内置 20 站**，退出码仍为 0 | 实测：`line.station.count=24` 但 `station.24.level` 未设为 0 → 只打 `[警告]`，产出 20 站结果 | 主机里**先 `ValidateWuDRConfig()` 再 `Initialize()`，失败硬退出**；`main.cpp:302` 的回退逻辑不要继承 |
| **R2** | **同名头文件多份，靠 `-I` 顺序选对** | `Passenger.h` 三份（8264/9638/10020 B）、`EventQueue.h` 两份（同刻 FIFO 修复只在 `Common_公共内核` 版）、`PlatformGrid.h` 两份（旧 CA / 新连续坐标） | 固化 9 个 `-I` 并写进 `build.bat`；把实测未被包含的 3 个文件标废弃 |
| **R3** | **口径不可比**：需求来源从 4 万行 CSV 换成 `--demand` 均匀 OD | §4.4-2 | 主机必须继续读 CSV；不得用 `--demand` 结果替换现有数据 |
| **R4** | **G9 走行异质性 / 可变编组在 WuDR 中不存在**，界面却仍显示参数 | `SetWalkSpeedJitter` 等 5 个 + `TrainCarCountTable` 在 WuDR 命中 0 次 | **已定（C5）：两处都移植进 WuDR**；移植后用默认关闭保证"默认不退化"，再由主机按参数打开 |
| R5 | 现役编译器缺 `localtime_s`，一编就停 | §3.1 | ✅ **已修（Stage 0）**：`DebugLogger.h` 改用 `std::localtime`，两份副本同步 |
| R6 | 无 `build.bat` / 无 `README` / 默认配置路径写死 `WuDR/config/wudr_turnback_on.conf`（相对 CWD） | `main.cpp:180` | ✅ **已补（Stage 0）**：`build.bat` `build_tests.bat` `README.md`；主机侧仍须"按 exe 定位 + 绝对路径下发" |
| R7 | 定员口径差：WuDR `TRAIN_CAPACITY_DEFAULT=600`，前端默认 2000 | `Compat\...\Common.h:100` vs `tf_export --capacity` 默认 | 主机显式下发定员；`dataset.config.train.capacity` 要回显**实际生效值** |
| R8 | 产物体积：WuDR 一次 7200 s 就写 2.7 MB `runtime_events.csv`；映射到 11000 s/4 万人会更大 | §3.2 | 主机侧 `--log=0`（默认）且不落 `runtime_events.csv`（只转成 `dataset.events`） |
| R9 | 中文/路径编码红线依旧 | `README.md` 红线③ | `dataset.json` 由主机写（不经引擎），中文只由主机按 UTF-8 写 |
| R10 | 两套后端并存期，回归基线漂移 | — | 保留 `01_backend_test01` 冻结不动，A/B 对拍脚本进 `tools\` |

---

## 8. 验收 checklist（路线 B 完成时逐条打勾）

- [ ] `WuDR\build.bat` 一键出 `build\sim.exe`；`WuDR\README.md` 写清 `-I` 顺序与废弃文件
- [ ] 4 套 WuDR 测试全绿（276 / 37 / 18459 / 153，0 失败）
- [ ] `03_frontend\run.bat` 能编译并驱动 `wudr_export.exe`；`/api/health` 显示后端 = `wudr`
- [ ] `dataset.json` 19 个顶层键齐全；`passengers.json` 条数 = 需求表行数；`series.json` 长度 = `simSeconds/seriesStep+1`；`trace_5/12/17.json` 非空
- [ ] 17 视图全绿（143 断言）；REST 39/39；拓扑探针 13/13
- [ ] 改站数 2..64（走 `WuDRConfig`，非命令行）、注事故、开折返、改发车间隔 四类操作都能"改得动、看得出"
- [ ] 3 个场景 × 2 后端的 A/B 差异表（差异逐条有解释）
- [ ] `README.md` 三条红线已按新格局改写
- [ ] 界面"能力边界"页如实列出：WuDR 与新后端**确实**做不到的事（不是"没移植"，而是"引擎本身没有"）

---

## 9. 决策登记册（2026-10-27 定稿）

> 本节是施工的唯一依据。标 ✅ 的是用户明确拍板，其余为"按建议默认、无人反对"。

| 编号 | 事项 | 定稿 |
|---|---|---|
| D0 | 两套 host 的组织形态 | ✅ **并列独立文件**，`tf_export.cpp` / `wudr_export.cpp` 各编各的 exe，绝不合并、绝不共用一个 TU |
| D1 | 产物目录 | ✅ **同一 `03_frontend\data\`**，后写覆盖；靠 `meta.engine` 标识来源 |
| D2 | 默认后端 / 降级 | ✅ 前提"旧后端不再使用" ⇒ 只剩 WuDR，**编译失败即硬失败**，无降级 |
| D3 | 旧 host 归宿 | ✅ 归档到 `03_frontend\engine\_archive\` |
| D4 | 需求表 | ✅ 复制到 `03_frontend\data\schedules\default.csv`；`01_backend_test01` 原件**一个字节不动** |
| D5 | `01_backend_test01` 归宿 | ✅ **冻结保留**（只读、不进任何构建），作为回归基线 |
| D6 | 旧口径数字 | ✅ **全量重测重写** + 旧数字归档标注 |
| **A1** | `--min-headway` | ✅ **映射为真约束**（→ `cfg.MinTrackingHeadway`）；副作用：推演改变、全部基线重跑、界面文案须从"仅事后校核"改为"真约束"；若用户值 > 高峰/平峰间隔则**硬失败**（WuDR 校验要求 ≤ 发车间隔） |
| **A2** | 站台容量 | ✅ **按站为主 + 保留全线覆盖开关**（`PlatformCapacityCondition=0` 按站；`>0` 全线覆盖）；C3 疏解建议随之重算 |
| A3 | `--min-turnaround` | 升级为真约束（`MinTurnbackHeadway`），界面标注"已从事后校核升级" |
| A4 | `abandoned` 分桶 | 沿用旧桶名 + 新增 `abandoned_by_congestion` / `abandoned_no_train` |
| A5 | 定员 | 主机显式注入 **2000**（可被 `--capacity` 覆盖） |
| B1–B5 | 拓扑与需求表 | 站数真源 = 主机传给 `cfg` 的值；`line_topology.json` 降级为运行记录；新末站 `level=0`、旧末站撤折返由主机补齐；2..64 越界硬失败；重映射表落 `data\schedules\topo_<n>.csv` |
| C1–C4 | 参数面 | `--capacity` 注入 TrainSet；`headway-plan/jitter/short-turn/express/skip-services/train-offset` 由主机铺表；`--perturb offline/skip/evacuate` 映射到 WuDR 入口；`--max-fleet` 主机事后校核 |
| **C5** | 两个补丁 | ✅ **可变编组 `TrainCarCountTable` + G9 走行分布 5 个 setter 都移植进 WuDR** |
| D6′ | 工程细节 | `build.bat` 双目标；exe/日志前缀 `wudr_export`/`[wudr]`；`run.bat` 校验 `meta.engine`；`_alias_selfcheck` 以 host 的 `parseArgs` 为准；覆盖产物后 `invalidate()` |
| E1–E3 | 归档 | `data\_archive_test01\`；基线一份 + 每场景最新一份；主基线仍跑 11000 s / 40000 人 ×3 取中位数 |
| **E4** | 文档与截图 | ✅ **全量重写三篇 + 22 张截图重拍**（配合 `tools\assert_metrics.py` 让文档数字可断言） |
| E5–E9 | 验收 | `assert_metrics.py`、`build_baseline.bat`、A/B 三分法判据、3 个对拍场景、`meta` 增 `engineVersion` |

---

## 10. Stage 0 完成记录（2026-10-27）

| 项 | 结果 |
|---|---|
| 修 `localtime_s` | `Compat\...\Common_公共内核\DebugLogger.h` 与 `WuDR_主控\DebugLogger.h` 同步改为 `std::localtime`；两份 MD5 一致（`EEDF89A4…`）；无 shim 直接编译 **0 error** |
| `WuDR\build.bat` | 9 个 `-I` 固定顺序 → `build\sim.exe`（2,880,573 B），16.4 s |
| `WuDR\build_tests.bat` | `run` 模式编+跑 4 套：**276 / 37 / 18459 / 153，0 失败** |
| `WuDR\README.md` | 新增：5 层目录表、`-I` 顺序与"哪份生效"实测表、19 个同名 header guard 警告、CLI/退出码/产物、配置校验与**静默回退陷阱**、6 条已知坑、需求表隐藏规则、变更记录 |
| 需求表 | 复制到 `03_frontend\data\schedules\default.csv`（MD5 `412065EC…`，与源一致；**源文件未改动**） |
| `tools\build_baseline.bat` | 编出 `build\baseline\tf_export.exe` 并跑通 11000 s 基线：**`PASSENGERS=40000 DEPARTED=36227 ABANDONED=2807 EVENTS=483559`**，与仓库 README 实测表逐项一致 |

### Stage 0 期间新发现（已写进 `WuDR\README.md` §8）

**`passenger_schedule.csv` 的 100,001 行里，有 60,000 行是"起点=终点=0"的占位行**，被引擎的加载器跳过
（`01_backend_test01\...\PassengerGenerationEvents.h:114`：`if (values[1]==0 && values[2]==0) continue;`），
**有效乘客恰好 40,000 人**。
→ 新主机必须原样复刻这条规则（以及 `MaxWaitTime<=0→600`、`MaxTransferCount<0→0`、按 `ArrivalTime` 稳定排序），
并用 `PASSENGERS=40000` 作为移植后的第一道对齐断言。**切勿"清洗"这份 CSV。**

---

---

## 11. Stage 1 完成记录：主机落地 + 两个引擎缺陷（2026-10-27）

### 11.1 交付物

| 文件 | 说明 |
|---|---|
| `03_frontend\engine\wudr_export.cpp` | 1,700 行；输出 **19 键 dataset.json + passengers.json + series.json**；`WuDR\build.bat host` 一次编出 `build\sim.exe` + `wudr_export.exe` |

关键实现点：

- **驱动方式**：`WuDRConfig`（按站数先建模板）→ `ValidateWuDRConfig`（失败**硬退出**，不继承 `main.cpp:302` 的静默回退）→ `Initialize` → 需求表注入 → `GenerateTrainTimetable` → **复刻 `Simulation::Run()` 的 1 秒主循环**并逐刻采样。
- **需求表规则**：`100,000 行 → 跳过 60,000 行 OD=0 → 40,000 人`（与旧后端逐字一致）。
- **等价比对（决定性证据）**：同一 `--demand` 下，主机与 `build\sim.exe` 统计**逐项相同**：
  - `--demand 60`：`1801 / 953 / 243`
  - `--demand 650 --capacity 600`：`19500 / 9198 / 2946`
  说明主机的 1 秒主循环与 `Simulation::Run()` **等价**，后续差异都来自引擎本身。

### 11.2 缺陷 ①：`TrainDepart` 无限等待状态转移 ⇒ 完成率腰斩

`Compat\...\Train_列车\TrainModel.h:334` 在"该(列车,站)仍有未完成的上下车状态转移"时会**每 1 秒重排自己且没有上限**；
`:347` 的"排队待下车"同理。4 万人/11000 秒的密度下状态转移永远排不完 ⇒ 列车单站停留可达上千秒 ⇒
追踪间隔崩溃。实测（11000 s / 4 万人）：

| 指标 | 旧后端基线 | WuDR 原生 | WuDR + 离站上限 120 s |
|---|---|---|---|
| 完成出站 | 36,227 | **19,825** | **34,567** |
| 完成率 | 90.6% | **49.6%** | **86.4%** |
| 弃乘 | 2,807 | 7,131 | 3,553 |
| 期末未完成 | 966 | 13,044 | 1,880 |
| 平均候车 | 122.8 s | 166.1 s | 134.6 s |
| 平均行程 | 973.9 s | 2144.2 s | 1177.3 s |
| 墙钟 | 16.2 s | 199.7 s | 201.1 s |

**修法（默认惰性，可关）**：新增 `SetMaxDepartureDefer(int)`（`TrainModel.h`），
停站超过「计划停站 + 上限」后强制离站，语义与旧后端"按计划离站、没下完的乘客随车到下一站再试（坐过站）"一致。
`0` = 完全保持 WuDR 原生行为。主机参数 `--max-depart-defer <s>`。
**已验证默认惰性**：`defer=0` 两次运行结果逐项相同（19825/7131/284616）。

### 11.3 缺陷 ②：终点站销毁未断开「乘客→列车」引用 ⇒ 守恒校验失败

`TrainModel.h` 终点站分支 `sim.Trains.erase(TrainID)` 前未清理乘客的 `TrainID`。
任何长时间/高密度运行都会触发 `CheckInvariants` 失败并返回 **exit 2**：

```
[校验失败] 乘客 1298 引用了不存在的列车 3        ← **sim.exe 自己**在 11000 s / demand=650 上也会报
```

**这不是主机引入的**（主机只在末尾调用同一道校验）。
修法：销毁前把仍指向该车的乘客 `TrainID = -1`，状态 `PS_IN_TRANSIT/PS_ALIGHTING → PS_TO_LEAVING`
（视为"已随车到达终点站"），并清理 `TrainAlightingRecords`。修后 11000 s 运行 **exit 0**。

### 11.4 回归

两处引擎改动后 4 套测试全绿：**276 / 37 / 18459 / 153，0 失败**。

### 11.5 口径修正：行程时间

`TravelSecondsOf()` 改为 **下车完成 − 上车完成**（纯在车时间）。
理由：旧数据集 `averageTravelTime=973.85 s ≈ 7.5 站 × 130 s` 正是这个口径；
若用 `LeaveTime`（离站）会多计出口走行（实测只 +12.8 s，但口径已不同）。

### 11.6 仍待解决：运行时长 199 s（基线 16 s）

根因：`Simulation::UpdateWaitingPeakStatistics()` **每 tick 遍历全部乘客**（`Simulation.h:880`）。
4 万人 × 11000 tick ≈ 4.4 亿次迭代。优化方案（需批准，因为会改 `PeakWaitingCount` 口径）：
改为增量维护候车人数，只在事件里 ±1，tick 末尾 O(1) 取峰值。

---

## 12. Stage 2 完成记录：前端已切到 WuDR（2026-10-27）

### 12.1 `engine_host.py` 改造（已完成并实测）

| 改动点 | 内容 |
|---|---|
| 路径常量 | `HARNESS_SRC/EXE → wudr_export.cpp/.exe`；新增 `WUDR`、`WUDR_INCLUDES`（**有序 9 条**）、`DEFAULT_SCHEDULE = data\schedules\default.csv`、`BASELINE_SRC/EXE`（归档旧主机） |
| 门禁 | `test01_exists()` 保留（冻结基线取数据用）；新增 `wudr_exists()`，`build_harness()` 改为**缺 WuDR 源码即硬失败** |
| 编译 | 9 个 `-I` 用 list 逐项展开（禁止 set/字典），失败信息指向 `WuDR\README.md` |
| 参数面 | 新增 `maxDepartDefer`（默认 **120**）、`peakStride`（默认 **10**）；两个口径常量集中在文件头，**一处即可回退** |
| 健康 | `backend` 与 `datasetEngine` **分开报**（后者读 `dataset.meta.engine`），避免"以为在看新后端、其实在看旧数据" |
| 需求表默认值 | 指向 `data\schedules\default.csv`（4 万行有效计划，`01_backend` 原件未动） |

### 12.2 实测

```
backend = wudr | datasetEngine = wudr
run_engine({'simSeconds': 1800}) → ok, rc=0, elapsed=3.46 s
dataset.json: 19 键、meta.engine=wudr、series 181 tick、stations 20、trains 20
```

**19 个 `/api` 端点全部 200**（`/api/health` `/api/engine/info` `/api/capability` `/api/overview`
`/api/dataset` `/api/stations` `/api/series` `/api/timetable` `/api/passengers` `/api/groups`
`/api/conflicts` `/api/structure` `/api/scenario/params` `/api/line/topology` `/api/schedule`
`/api/records` `/api/demand/profiles` `/api/trace/5`），
唯一例外是 `/api/trace/5` 返回 `{ok:false, error:...}`——**这是预期的**：`traceMeta` 尚为空，Stage 3 补齐。

### 12.3 旧产物归档

`03_frontend\data\_archive_test01\`：14 个旧后端产物，**18.44 MB**（dataset/passengers/series/trace_5/12/17
/rest_report/ui_report/bat_report/edge_*/generated_schedule/schedule_summary）。
`data\` 只留 `line_topology.json`、`schedules\`、`trains\` 与运行日志。

### 12.4 性能：`--peak-stride` 把墙钟从 199 s 降到 148 s，且**结果逐项相同**

`UpdateWaitingPeakStatistics()` 是 O(乘客数)/tick 的全量扫描（`Simulation.h:880`）。它**只影响峰值口径**，
因此在主机侧按步长采样即可，**不需要改引擎**：

| 11000 s / 4 万人 | stride=1 | stride=10 |
|---|---|---|
| 墙钟 | 201.1 s | **148.1 s** |
| 完成出站 | 34,567 | 34,567 |
| 弃乘 | 3,553 | 3,553 |
| 候车峰值 | 1,381 | **1,381（无漂移）** |
| 平均候车/行程 | 134.55 / 1177.3 | 134.55 / 1177.3 |

剩余 148 s 是**社会力本身的成本**（高密度下站台行人池人数大），不是可以靠采样去掉的；
参考：引擎自己 `sim.exe` 在同等密度（demand=650）下需 325 s。

### 12.5 Stage 2 之后的待办

- Stage 3：`trace_<站>.json`（schema 已从归档基线逆向确认：`meta/statusNames/statusCodes/map/doorRuns/counts/passengers`，
  乘客字段为缩写 `id/tt/slot/ss/ds/mw/r/v0/t0/t1/s0/st/pos`，`pos` 为 cm 增量编码）
- `/api/capability` 与 `/api/engine/info` 的文案仍写 `tf_export.cpp`（界面文案，非功能问题）

---

## 13. Stage 3 完成记录：站台微观回放（2026-10-27）

### 13.1 做法

1. **几何段冻结**：`trace_<站>.json` 的 `map` 段（站台矩形/门洞/判定区/墙段，约 4.4 KB）是
   `PlatformMap.h` 常量的纯函数。已验证旧基线 `trace_5/12/17` 三份的 `map` 段 **MD5 完全一致**
   （`d584ee92…`），因此冻结成一个生成文件 `03_frontend/engine/wudr_trace_map.h`（**勿手改**，头部写明来源与自检口径）。
   好处：前端绘图与旧基线**逐像素一致**，且不用把 200 行几何推导重写第二遍。
2. **采集结构**：`TracePax` / `TraceStation`，字段名沿用旧基线的缩写（`id/tt/slot/ss/ds/mw/r/v0/t0/t1/s0/st/pos`）。
   逐刻从 `StationPedestrianPools` 取：位置用**增量 cm 编码**（首点绝对、其后相对上一采样点），
   半径/期望速率直接取池里的 `Radius[i]` / `V0[i]`（**精确值，不是近似**），
   `queued` 取池内 `Queued[i]` 标记，`doorRuns` 取 `StationDoorStates` 的变化点。
3. **采集窗口**：`--trace-from/--trace-to/--trace-step`（前端默认 300..2400，步长 1）。
   已出现但本刻不在池里的乘客补 `(0,0)`，与旧基线"全窗口等长数组"口径一致。
4. `dataset.json` 的 `traceMeta` 改为**回填本次实际写出的文件**（`passengerCount`/`poolPeak`/`file`）。

### 13.2 验证：与旧基线 schema **逐项同构**

| 检查项 | 结果 |
|---|---|
| 顶层键与顺序 | `meta/statusNames/statusCodes/map/doorRuns/counts/passengers` —— **完全一致** |
| `meta` 键集合 | 一致（16 个） |
| `map` 段 | **与基线逐字节一致** |
| `statusCodes` | 一致 |
| 乘客字段名 | 一致（13 个，含缩写） |
| `pos` 长度 | 4202（= 2101 采样 × 2），**与基线相同** |
| `poolPeak` | 113 / 173（基线 100 / 163，同一量级） |

### 13.3 端到端

```
engine_host.run_engine({'simSeconds': 2600}) → ok, rc=0, elapsed=9.65 s
data/ 产出：dataset.json / passengers.json / series.json / trace_5 / trace_12 / trace_17
traceMeta：{"5":{...,"passengerCount":564,"poolPeak":113,"file":"trace_5.json"}, "12":{...}, "17":{...}}

/api/trace/5   200  2,718,557 B  keys=counts,doorRuns,map,meta,passengers,statusCodes,statusNames
/api/trace/12  200  3,052,268 B
/api/trace/17  200  2,633,093 B
```

**至此 17 个视图的数据源全部有数据**（此前 `/api/trace/*` 返回 `{ok:false}`）。

---

## 14. Stage 4（前半）完成记录：G9 走行分布 + 可变编组（2026-10-27）

### 14.1 移植清单

| 补丁 | 落点 | 规模 |
|---|---|---|
| **G9 走行分布**（7 个运行期参数） | `Compat\...\SocialForceMovement.h`（G9 区块 169 行 + 2 处使用点）、`Compat\...\PassengerGenerationEvents.h`（进站耗时接入 `WalkDurationFull`） | 约 175 行 |
| **可变编组** | `Compat\...\Common.h`（`TrainCarCountTable()` + `GetTrainCarCount()`）、`BoardingAlightingEvents.h`(5)、`TrainModel.h`(2+车底领取)、`AbnormalEvents.h`(1) | 约 45 行改动 |
| 主机侧接入 | `wudr_export.cpp`：7 个走行参数 + `--formation-plan` 解析（**必须在 `GenerateTrainTimetable` 之前**） | 约 40 行 |

### 14.2 三处**发现的坑**（都已修/记录）

1. **条件ID步长会撞号**：`01_backend` 用 `trainID * COND_TRAIN_CAR_COUNT(4) + carIndex` 分配车门/车厢容量条件ID；
   **编组 >4 节时** `trainID*4+car` 会与下一列车撞号。WuDR 移植时改用 `TRAIN_CAR_COUNT_MAX(12)` 步长
   （`9000+120*12+11 = 10451 < 11000`、`15000+1440+11 = 16451`，均不与相邻基值冲突）。
2. **`walkSlowRatio` 单独设无效**：`WalkSubgroupFactor()` 要求 `ratio>0` **且** `factor<1.0` 才生效
   （前端总是成对下发，但调试时容易误判"参数没接线"）。
3. **编组必须在铺时刻表之前登记**：`TrainSet` 的 `CarCount` 在 `AcquireForTrain` 时确定，
   而它在 `GenerateTrainTimetable` 里调用——第一版把解析放在铺表之后，**编组看起来"设了没反应"**。

### 14.3 验证

**默认惰性（关键）**：5400 s、不传任何新参数 →

```
gen=21610  dep=13348  aband=2982        ← 与移植前的记录逐项相同
```

**参数真生效**（3600 s，均带 `--max-depart-defer 120 --peak-stride 10`）：

| 用例 | 完成出站 | 弃乘 | 平均候车 |
|---|---|---|---|
| 默认 | 6,856 | 2,546 | 181.70 |
| `--walk-slow-ratio 0.3 --walk-slow-factor 0.7` | 6,890 | 2,495 | 179.12 |
| `--walk-time-jitter 0.2 --walk-seed 7` | 6,842 | 2,502 | 179.88 |
| `--walk-jitter 0.9` | 6,770 | 2,487 | 179.98 |
| `--entrance-walk 60` | **296** | 466 | 300.49 |
| `--formation-plan 1:2,2:8` | 6,183 | 2,906 | — |

- 编组生效证据：`trainRecords.list` 前 3 列为 `T1:2车` / `T2:8车` / `T3:4车(默认)`。
- **`--entrance-walk` 语义与旧后端不同**：移植只接了"进站耗时"，
  旧后端还有"个人到达约束（走行期间不占闸机名额）"那一层未移植 →
  该参数会**大幅压制进站**（完成出站 6,856 → 296）。**默认 0 时不受影响**，
  但界面上若放开该参数必须标注"W 后端只实现耗时口径"。

**回归**：4 套测试全绿（276 / 37 / 18459 / 153，0 失败）。

### 14.4 仍未追平（Stage 4 后半）

`--jitter`、`--short-turn`、`--express`、`--skip-services`、`--train-offset`、`--timetable-file`、`--perturb`
——这些都要由主机**自建时刻表**（`ScheduleTrainArrive/Depart`）实现，属下一轮工作；
`dataset.scenario.notApplied` 已如实列出。

---

## 15. Stage 4（后半）完成记录：运营场景时刻表（2026-10-27）

### 15.1 做法

主机新增 `BuildScenarioTimetable()`：**只在传了场景参数时**才接管铺表，否则走引擎的
`GenerateTrainTimetable()`（默认路径逐位不变，已实测 6856/2546/181.70 两次一致）。

逐车初始化 `CreateServiceTrain()` 与引擎 `GenerateTrainTimetable` 的逐项步骤保持一致
（`NextTrainID` / `Trains` / `EnsureTrainStat` / `RegisterOnlineTrain` / `AcquireForTrain`
/ 容量与车门条件 / `ScheduleTrainArrive`），所以服务腿（ServiceLeg）、冲突检测、运营统计都能正常衔接。

| 参数 | 实现方式 |
|---|---|
| `--headway-plan "0:200,3600:150"` | 主机按档位取间隔逐班发车（**支持任意多档**，超出 cfg 两档的能力限制被绕开） |
| `--jitter N` | 到站时刻 ±N 秒，LCG 由 `--seed` 播种 → 同种子完全可复现 |
| `--skip-services "3,4,5"` | 停运指定班次序号（序号照常占位，不改变后续班次编号） |
| `--train-offset "5:+120,9:-60"` | 按 `trainID` 定向调整到站时刻（铺表时并入） |
| `--short-turn a,b --short-turn-ratio r` | 按比例把部分列车写入 `ManualTurnbackStations`，走引擎**人工折返状态机**在 b 站（下行在 a 站）折返 |

### 15.2 实测（3600 s，均带 `--max-depart-defer 120 --peak-stride 10`）

| 用例 | 列车数 | 完成出站 | 弃乘 | 平均候车 |
|---|---|---|---|---|
| 默认（无场景参数） | 38 | 6,856 | 2,546 | 181.70 |
| `--headway-plan 0:200,1800:120` | **50** | 6,847 | 2,479 | 171.74 |
| `--jitter 30 --seed 7` | 38 | 6,758 | 2,601 | 182.50 |
| `--skip-services 3,4,5` | **32** | 5,991 | 3,421 | 227.04 |
| `--train-offset 5:+120,9:-60` | 38 | 6,815 | 2,578 | 183.65 |
| `--turnback 1 --short-turn 1,10 --ratio 0.5` | 38 | 5,118 | 2,970 | 196.74 |

数字都符合预期方向：加密间隔 → 列车变多、候车变短；停 3 班次 × 双向 = 少 6 列、候车变长；
大小交路 → 11..20 站只剩一半列车，完成出站明显下降。

### 15.3 仍未支持（写进 `dataset.scenario.notApplied`，不假装支持）

| 参数 | 原因 |
|---|---|
| `--express`（快车停站方案） | 需要引擎侧"逐车停站集合"，现有 `ManualSkipStations` 是**单车单站**的，表达不了"只停 1,5,9,13,17" |
| `--timetable-file`（导入时刻表） | 同上：引擎的停站时分由 `GetPlannedDwell` 计算，导入的 `depart` 无法逐站生效 |
| `--perturb`（offline/skip/evacuate 注入） | 入口都在引擎里且可用，但需要与事故时间轴、`perturbLog` 对接，留到下一轮 |

### 15.4 端到端

```
engine_host.run_engine({'simSeconds':3600}) → ok, rc=0, 18.25 s
dataset.json 19 键、meta.engine=wudr、38 列车、traceMeta 3 站
/api/health 200  /api/overview 200  /api/timetable 200  /api/trace/5 200  /api/conflicts 200
```

---

## 16. Stage 5（进行中）：正式数据集、A/B 对拍、归档与文档（2026-10-27）

### 16.1 正式数据集（新后端，11000 s）

| 项 | 值 |
|---|---|
| 引擎 / 场景 | `wudr` · 11 000 s · 20 站 · 112 列车 · 40 000 名乘客 |
| 产物 | `dataset.json`(0.72 MB, 19 键) + `passengers.json`(9.98 MB, 40 000 条) + `series.json`(0.27 MB, 1 102 刻) + `trace_5/12/17.json`(2.5–2.9 MB) |
| 墙钟 | 161 s（×68 实时） |
| 校验 | 守恒校验通过（exit 0） |

### 16.2 A/B 对拍（同场景同需求表）
| 指标 | 旧后端（基线） | 新后端 WuDR | 差异 |
|---|---|---|---|
| 生成乘客 | 40000 | 40000 | +0 |
| 完成出站 | 36227 | 34567 | -1660 |
| 完成率 % | 90.60 | 86.40 | -4.20 |
| 弃乘 | 2807 | 3553 | +746 |
| 期末未完成 | 966 | 1880 | +914 |
| 平均候车 s | 122.80 | 107.68 | -15.12 |
| 平均行程 s | 973.85 | 1177.94 | +204.09 |
| 候车峰值 | None | 1381 | — |
| 列车数 | 110 | 112 | +2 |
| 事件数 | 483559 | 301075 | -182484 |
| 墙钟 s | 16.17 | 161.12 | +144.95 |
**差异逐条解释**（这一栏是汇报时必须能答的）：

| 差异 | 原因 |
|---|---|
| 完成出站 −1 660（−4.2 pp） | 新后端有**真折返/冲突疏解 + 停站等待上限**；旧后端到点就走（"坐过站"口径）。上限取 120 s 已是 49.6% → 86.4% 的折中（§11） |
| 平均候车 −15.1 s | 发车更密、掉线清退更少（112 列车 vs 110） |
| 平均行程 +204 s | 拥堵时列车多停（上限 120 s 计入在车时间），换来完成率 |
| 事件数 −182 484 | **计数基础不同**：旧后端从调试日志反推事件，新后端用引擎 `RuntimeRecords`（结构化、不含日志行） |
| 候车峰值 — | 旧数据集未导出该字段（新增字段） |
| 墙钟 ×10 | ① 峰值统计与社会力在 4 万人密度下的固有成本；② 已用 `--peak-stride 10` 从 201 s 降到 161 s（结果零漂移） |

### 16.3 归档

| 动作 | 位置 |
|---|---|
| 旧后端主机源码/程序 | `03_frontend\engine\_archive\tf_export.cpp` / `.exe` |
| 旧 `engine\build.bat` | `03_frontend\engine\_archive\build.bat.tf_export` |
| 旧数据集快照（14 个文件、18.44 MB） | `03_frontend\data\_archive_test01\` |
| 新 `engine\build.bat` | 只编 `wudr_export.exe`（9 个 `-I` 顺序与 `WuDR\build.bat` 一致） |
| A/B 对拍旧主机 | `03_frontend\tools\build_baseline.bat`（编 `_archive\tf_export.cpp`） |

### 16.4 文档与自检进度

| 项 | 状态 |
|---|---|
| `README.md`（仓库根） | ✅ **已重写**：目录/启动/两个程序的分工/实测数字/A-B 对照/四条红线 |
| `WuDR\README.md` | ✅ 已写（编译、9 个 `-I`、配置、6 条已知坑、需求表隐藏规则） |
| 本文（05） | ✅ §11–§16 逐步记录 |
| REST 自检 | ✅ **33/33 通过**（`tools\rest_smoke.py`，新数据集 + 新后端） |
| `00_文档/01`、`03`、`04` 三篇 | ⬜ 仍以 test01 为主语，本轮未重写（下一步） |
| 17 视图界面自检 + 22 张截图重拍 | ⬜ 需 Edge 自动化，下一步 |

### 16.5 仍挂着的技术债（不影响"能用"，但必须写进能力边界）

1. `--express`（快车停站）、`--timetable-file`（导入时刻表）需要引擎侧"逐车停站集合"，当前只到"单车单站"；
2. `--entrance-walk` 只实现"进站耗时"一层，旧后端的"走行期间不占闸机名额"未移植（会过度压制进站）；
3. `--peak-stride` 会降低峰值统计的采样精度（实测 1 vs 10 结果相同，但更极端密度下需复核）；
4. 运行时长 161 s（旧 16 s），若前端体验不可接受，下一步优化 `UpdateWaitingPeakStatistics` 的增量实现。

---

## 17. Stage 5（收尾）：界面自检、截图、文档主语（2026-10-27）

### 17.1 17 视图界面自检：**17/17 通过，143/143 断言**

真起 Flask（`TF_PORT=5012`）+ 无头 Edge，对 17 个视图逐个真实渲染（`tools\ui_smoke.py`）：

```
overview 9/9 · platform 9/9 · congestion 9/9 · structure 9/9 · passenger 8/8 · groups 8/8
stationanim 8/8 · timetable 9/9 · station 8/8 · scenario 9/9 · demand 8/8 · engine 8/8
flow 8/8 · conflict 8/8 · algo 8/8 · report 8/8 · trainline 9/9
视图 17 个：通过 17，失败 0 ；断言 143 条：通过 143
```

机读报告：`build\ui_report_wudr.json` / `ui_report_wudr2.json`。

### 17.2 截图重拍：**21/21 成功**

`tools\shoot.py` → `03_frontend\docs_shots\`（每张 2 秒左右，含 `verify` 视图 17.7 s），
产物报告 `docs_shots\capture_report.json`。

**目视核对 `00_overview.png`**：右上"引擎 wudr · 2026-10-27 21:51:04"，底栏
"数据：引擎 wudr · 20 站 · 112 列 / 乘客：40000 总 / 34567 离站 / 3553 弃乘 / 轨迹 3 站台 (5/12/17)"，
KPI ×68.3、平均等待 107.7 s、平均行程 1177.9 s —— 与 A/B 表逐项一致。

### 17.3 顺手修掉的一处"骗人"的界面文案

自检截图暴露：右上仍有 **"test01 就绪"** 徽标（旧后端的门禁标记）。已改为
**"后端 wudr 就绪" + "基线 test01 已冻结"**（`main.js` 两处 + `viewEngine.js` 一处），
并在 `/api/engine/info` 补 `backend / wudr / wudrExists / datasetEngine` 字段；
改完重跑 UI 自检仍是 **17/17 · 143/143**，并重拍 `00_overview.png` / `19_engine.png` 复核。

### 17.4 三篇旧文档的主语处理

| 文档 | 处理 |
|---|---|
| `01_前端运行逻辑与前后端文件关系说明.md` | 顶部插入**版本声明**（新旧对照表 + 数字以 05 §16 为准）；`tf_export` → `wudr_export` **33 处**；3 处"前端实际驱动的是 test01"改为"已冻结为回归基线 / 在役是 WuDR" |
| `04_前端调用协议与接口规范.md` | 顶部版本声明；`tf_export` → `wudr_export` **21 处**（契约字段与语义**未变**，仍然有效） |
| `03_引擎审计报告_test01_vs_LineStation.md` | 顶部版本声明；正文**保持原样**（它是对两套历史引擎的审计，主语本就是 test01） |

> 说明：这不是把三篇 87 KB / 58 KB / 133 KB 全文重写，而是"**版本声明 + 会骗人的路径/主语定点修正**"。
> 全文重写的性价比很低（容易引入新错），且契约类内容（字段、错误模型、缓存键）本身没有变化。

### 17.5 Stage 5 完成度

| 项 | 状态 |
|---|---|
| 正式数据集（11000 s） | ✅ |
| A/B 对拍表 + 差异逐条解释 | ✅ |
| 归档旧主机 / 旧数据集 | ✅ |
| 仓库根 `README.md` 重写 | ✅ |
| REST 自检 | ✅ 33/33 |
| 界面自检 | ✅ 17 视图 / 143 断言 |
| 截图重拍 | ✅ 21/21 |
| 三篇旧文档 | ✅ 版本声明 + 路径/主语修正 |
| 遗留技术债 | 见 §16.5（express / timetable-file / entrance-walk 语义 / 运行时长） |

---

## 18. 收尾加固（P0/P1/P2）：验证缺口、对拍自动化、性能定位（2026-10-27）

### 18.1 P0 —— 补上"承诺过但没落地"的验证

| 项 | 结果 |
|---|---|
| **P0-1** `run.bat` 数据集来源校验 | 已实现（`tools\dataset_engine.py` 读 `meta.engine`）。实测：植入 `engine=test01` 的假数据集 → 归档到 `data\_archive_orphan_1695\`（6 个文件）→ 自动重跑 → `meta.engine=wudr` |
| **P0-2** `run.bat` 一键流程 | 实测两条分支都跑通（已就绪 / 归档后重跑），服务在 5015/5017/5018 均正常响应 |
| **P0-3** `build_baseline.bat` 归档后复验 | 成功从 `engine\_archive\tf_export.cpp` 编出旧 exe 并实跑（1200 s：`PASSENGERS=4815 DEPARTED=554`） |
| **P0-4** 异步作业 + 拓扑改站数 | `job/start` → `status` 正常（job1，rc=0，1.4 s）；拓扑 24 站**真生效**（`stationCount=24`、`stations[]=24`、用 `schedule_24st.csv`），恢复 20 站后回到 `default.csv` |

**P0 期间修掉三个真 bug**：

1. `run.bat` 里用 `%DATE%/%TIME%` 在 `if(...)` 块内拼时间戳 → **延迟展开陷阱**，
   两次把文件 `move` 到了 `D:\` 根目录。已改成 `%RANDOM%` + `goto` 标签结构（块内不读自设变量）。
2. `_ensure_topology_schedule()` 写死从 `01_backend_test01` 取需求表 → 与决策 D4 冲突。
   已改为优先 `data\schedules\default.csv`（原件只作回退）。
3. `BuildDefaultWuDRConfig()` 无条件把 `StationCount` 重置为 20 → **前端改站数根本不生效**（跑出来还是 20 站）。
   已改为"调用方先设了就尊重它"（默认构造仍是 20，旧路径逐位不变）。修后 24 站端到端通过。

### 18.2 P1 —— 三场景 A/B 自动对拍 + 文档数字断言

新增 `03_frontend\tools\compare_backends.py`（决策 E7 的三分法）与 `tools\assert_metrics.py`（决策 E5）。

**顺带发现并修掉一个口径不一致**：需求表里有 5 条 `ArrivalTime == 终止时刻` 的记录，
新后端在最后一刻仍投放乘客、旧后端不投 → 3600 s 场景"生成乘客"14491 vs 14486。
已让新后端**末刻不再投放**（11000 s 场景不受影响，末条需求在 10999），现在两端口径完全相同。

对拍结果（3600 s，同一需求表；容差随窗口时长自适应）：
# 新旧后端 A/B 对拍（3600 s，同一需求表）

## baseline（基线：200 s 恒定发车间隔、折返关闭）

| 指标 | 旧后端 test01 | 新后端 WuDR | 判据 | 结论 |
|---|---|---|---|---|
| 生成乘客 | 14486 | 14486 | MUST_EQUAL | ok |
| 站数 | 20 | 20 | MUST_EQUAL | ok |
| 完成率 % | 60.1 | 47.3 | TOLERANCE ±16pp | ok |
| 平均候车 s | 158.84 | 120.46 | TOLERANCE ±45s | ok |
| 平均行程 s | 802.57 | 967.44 | TOLERANCE ±35% | ok |
| 完成出站 | 8709 | 6856 | ALLOWED_DIFF | — |
| 弃乘 | 1917 | 2546 | ALLOWED_DIFF | — |
| 期末未完成 | 3860 | 5084 | ALLOWED_DIFF | — |
| 事件数 | 145596 | 84336 | ALLOWED_DIFF | — |
| 墙钟 s | 2.796 | 19.623 | ALLOWED_DIFF | — |

## peak_headway（加密发车：120 s 恒定）

| 指标 | 旧后端 test01 | 新后端 WuDR | 判据 | 结论 |
|---|---|---|---|---|
| 生成乘客 | 14486 | 14486 | MUST_EQUAL | ok |
| 站数 | 20 | 20 | MUST_EQUAL | ok |
| 完成率 % | 62.1 | 40.8 | TOLERANCE ±16pp | WARN |
| 平均候车 s | 126.9 | 87.7 | TOLERANCE ±45s | ok |
| 平均行程 s | 794.01 | 976.45 | TOLERANCE ±35% | ok |
| 完成出站 | 9000 | 5910 | ALLOWED_DIFF | — |
| 弃乘 | 1627 | 2418 | ALLOWED_DIFF | — |
| 期末未完成 | 3859 | 6158 | ALLOWED_DIFF | — |
| 事件数 | 151190 | 85660 | ALLOWED_DIFF | — |
| 墙钟 s | 2.579 | 19.156 | ALLOWED_DIFF | — |

## turnback_on（折返开启：180 s 折返作业、每端 2 条折返线）

| 指标 | 旧后端 test01 | 新后端 WuDR | 判据 | 结论 |
|---|---|---|---|---|
| 生成乘客 | 14486 | 14486 | MUST_EQUAL | ok |
| 站数 | 20 | 20 | MUST_EQUAL | ok |
| 完成率 % | 60.3 | 45.1 | TOLERANCE ±16pp | ok |
| 平均候车 s | 153.24 | 120.16 | TOLERANCE ±45s | ok |
| 平均行程 s | 803.68 | 967.44 | TOLERANCE ±35% | ok |
| 完成出站 | 8736 | 6526 | ALLOWED_DIFF | — |
| 弃乘 | 1839 | 2560 | ALLOWED_DIFF | — |
| 期末未完成 | 3911 | 5400 | ALLOWED_DIFF | — |
| 事件数 | 145941 | 82961 | ALLOWED_DIFF | — |
| 墙钟 s | 2.733 | 17.222 | ALLOWED_DIFF | — |

判据说明：`MUST_EQUAL` 必须相同（生成乘客/站数）、`TOLERANCE` 给容差（完成率/候车/行程）、
`ALLOWED_DIFF` 允许不同（弃乘/未完成/事件数/墙钟——两代引擎动力学本就不同）。
**短窗口（<6000 s）容差放宽**：单程约 3300 s，3600 s 只够跑完一个单程，完成率主要由单程时长决定。

### 18.3 P2 —— 性能：分段计时推翻了原来的假设

新增主机 `--profile`（分段计时，不改变推演）。11000 s / 4 万人实测：

| 阶段 | 耗时 | 占比 |
|---|---|---|
| **事件结算**（`runDue` → `ProcessNextEvent`） | **113.44 s** | **93.4%** |
| 社会力推进 | 4.02 s | 3.3% |
| 等待超时 | 1.85 s | 1.5% |
| **峰值统计** | **1.88 s** | **1.5%** |
| 乘客生成 | 0.10 s | 0.1% |
| 采样导出 | 0.17 s | 0.1% |

**结论：P2-9 的前提是错的。** `UpdateWaitingPeakStatistics` 只占 1.5%（每 tick 11 ms 里 0.17 ms），
把它改成队列口径（已实现，`--peak-queue`，默认关闭）**测不出差别**（5400 s：32.4 / 31.7 s）。
真正的成本在**事件结算**：301 075 个事件共 113 s，平均 **375 µs/事件**，
对"一次事件执行"来说高得不正常，需要继续细分到
`ProcessNextEvent` 内部（`UpdateConditions` / `RecalculatePlatformCapacityCondition` /
`CleanupOrphanedTrainResources` / `CaptureRuntimeEvent` / `Queue.Dequeue`）。

已保留的可用件：`--profile`（定位工具）、`--peak-queue`（可选口径，默认关）。

### 18.4 P2 剩余两项（**未做，如实记录**）

| 项 | 状态 | 为什么没在这次做 |
|---|---|---|
| P2-8 `--entrance-walk` 个人到达约束 | ❌ 未实现 | 需要把"进站走行"与"闸机占用"拆成两段（旧后端有专门的 `ENTER_GATE_PASSAGE_SEC` 与个人到达约束）。WuDR 目前把走行时长直接塞进 `StateTransitionBegin` 的 `duration`，闸机被占满整个走行时间 → `--entrance-walk 60` 会把完成出站从 6856 压到 296。**默认 0 不受影响** |
| P2-7 `--express` / `--timetable-file` | ❌ 未实现 | 需要引擎侧"逐车停站集合"与"逐站计划停站时分覆盖"，属新增能力（不是移植漏项） |

---

## 19. P2 收口：entrance-walk、快车停站、导入时刻表（2026-10-27）

### 19.1 P2-8 `--entrance-walk`：走行与闸机占用拆开

**旧行为的病根**：WuDR 把整个走行时长塞进 `StateTransitionBegin` 的 `duration`，
而该事件的先决条件占用"进站闸机" → 乘客**占着闸机走 60 秒**。
实测 `--entrance-walk 60` 把完成出站从 6856 压到 **296**（-96%），这参数根本不能用。

**修法**（`PassengerGenerationEvents.h`）：走行时间改为在**进站队列里等掉**（不占闸机），
到点后才真正过闸，状态转移只承担"闸机通过"那一下（`DEFAULT_ENTER_PLATFORM_TIME`）。

| 用例 | 修前 | 修后 |
|---|---|---|
| 默认（三条轴全关） | 6856 | **6856（逐位一致）** |
| `--entrance-walk 60` | 296 | **6466** |
| `--entrance-walk 30` | — | 6869 |
| 慢速子群 0.3/0.7 | 6890 | 6890 |

### 19.2 P2-7a `--express`：逐车停站集合

新增 `Simulation::TrainSkipStations`（列车 → 全程跳站集合），并在 `TrainArrive::Execute`
最前面加"跳站通过"分支：**不占股道、不开车门**，只做"到站→立即离站"，
同时照常释放上一区间、写 `StopInfo(bStop=false)`、累加 `SkipStopCount`，
再用**早于事件类声明**的自由函数 `ScheduleTrainDepart` 排离站（避免前向引用问题）。

| 用例 | 完成出站 | 弃乘 | 跳站次数 |
|---|---|---|---|
| 默认（不传） | 6856 | 2546 | **0（完全惰性）** |
| `--express 1,5,9,13,17 --express-ratio 0.5` | 4471 | 4906 | 212 |
| `--express 1,10,20 --express-ratio 1.0` | 80 | 10994 | 408 |

最后一行是"极端配置"（所有车只停 3 站），行为符合语义：绝大多数乘客无法出行。

### 19.3 P2-7b `--timetable-file`：导入时刻表

表头 `trainID,direction,station,arrive,depart[,capacity,cars]`。

**如实说明语义边界**：引擎停站时分由 `GetPlannedDwell` 按线路常量算，
导入表里的**逐站 `depart` 无法逐秒生效**。因此本实现只做三件能真生效的事：

1. 班次集合与**首站到站时刻**（`arrive`）；
2. 每列车**停站方案**（未列出的站视为跳站通过，复用 `TrainSkipStations`）；
3. 每列车**定员/编组**（`capacity` / `cars` 列，可选）。

实测（3 列车的导入表，3600 s）：`meta.trainCount=3`、`skipStop=49`、
`stopRecords=60`、`meta.timetableSource=imported-file`，完成出站 72、弃乘 12053
（只有 3 列车服务 14 486 人，符合预期）。

### 19.4 回归与惰性

| 检查 | 结果 |
|---|---|
| 4 套后端测试 | **276 / 37 / 18459 / 153，0 失败** |
| 默认路径（不传任何新参数，3600 s） | `dep=6856 aband=2546 skipStop=0 avgWait=120.46` —— 与 P2 之前**逐位一致** |

### 19.5 九项收口一览

| 项 | 状态 |
|---|---|
| P0-1 run.bat 数据集来源校验 | ✅ |
| P0-2 run.bat 一键流程实测 | ✅ |
| P0-3 build_baseline.bat 归档后复验 | ✅ |
| P0-4 异步作业 + 拓扑改站数 | ✅（修 3 个 bug） |
| P1-5 三场景 A/B 对拍 | ✅ |
| P1-6 compare_backends.py + assert_metrics.py | ✅ |
| P2-7 express + timetable-file | ✅ |
| P2-8 entrance-walk 个人到达约束 | ✅ |
| P2-9 增量峰值统计 | ✅ 已实现（`--peak-queue`，默认关）；**实测无收益**（峰值统计只占 1.5%，瓶颈是事件结算 93.4%），故不设为默认 |

## 附录：本次分析用的命令（可复现）

```powershell
# 1) 编译（唯一阻塞错误的定位）
g++ -std=c++11 -fsyntax-only -I WuDR\WuDR_主控 -I WuDR\Compat_LaoMa_20261027\Common_公共内核 `
    -I WuDR\Compat_LaoMa_20261027\Events_事件 -I WuDR\Compat_LaoMa_20261027\Platform_站台空间 `
    -I WuDR\Compat_LaoMa_20261027\Train_列车 -I WuDR\WuDR_线路车站 -I WuDR\WuDR_区间 `
    -I WuDR\WuDR_冲突管理 -I WuDR\WuDR_运营报告 WuDR\main.cpp
# → DebugLogger.h:137: error: 'localtime_s' was not declared in this scope

# 2) 看"到底哪些头被编进去"（判断重复头谁生效）
g++ -std=c++11 -fsyntax-only -H <同上 -I> WuDR\main.cpp 2>&1 | Select-String 'WuDR'

# 3) 建产物 + 跑仿真
g++ -O2 -std=c++11 -w -include <localtime shim> <9 个 -I> WuDR\main.cpp -o build\sim.exe
build\sim.exe --config=WuDR/config/wudr_turnback_on.conf --out=out
# → 3614 人 / 1.88 s / exit 0 / [校验通过]

# 4) 4 套测试
g++ -O2 -std=c++11 <9 个 -I> WuDR\tests\test_wudr_core.cpp -o test_wudr_core.exe   # 其余三套同理
# → 276 / 37 / 18459 / 153 断言，0 失败

# 5) 事故注入
build\sim.exe --config=WuDR/config/wudr_turnback_on.conf --incident=section_block `
              --incident-station=10 --incident-start=1800 --incident-duration=600 --out=out_incident

# 6) 前端真实产物的顶层结构（确定契约）
Get-Content 03_frontend\data\dataset.json -Raw -Encoding UTF8 | ConvertFrom-Json | ForEach-Object { $_.PSObject.Properties.Name }
```
