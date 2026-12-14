# yyf 新后端审阅：与 test01 的关系、对前端的兼容面、以及对齐方案

> 审阅日期：2026-10-28　　对象：`yyf/`（新）、`test01/`（另一个后端）、对照 `WuDR/`（现役）与 `01_backend_test01/`（前端派生基线）
> 本文所有结论均以本机实测为准，证据列在每节末尾。

---

## 0. 一句话结论

**yyf 是 `test01` 的直接后继，不是 `WuDR` 那条模块化路线的延续。**

- 它与 `test01` 同源：`Common/` 与 `Implementation/` 的扁平头文件结构原样保留，`Simulation` 类仍是
  "`Construction(秒,步)` + `Tick/ProcessDueEvents/CalculateStats/CurrentStep/IsRunning/IsPaused`" 的老控制面。
- 它比 `test01` 新在一整套 **「列车 / 站台」模块 + 固定时刻表**（14 个新增头，约 300 KB）。
- 它比前端依赖的 `01_backend_test01` **少了前端那批补丁**（G9 走行异质性 5 个 setter、可变编组、组模式、
  运行期改站数、内存注入需求表）；比 `WuDR` **少了冲突管理与运营报告**。

所以"前端对齐 yyf"不是改路径，而是：**写一个 yyf 版引擎主机 + 重新移植前端补丁 + 对拿不到的能力如实降级**。

---

## 1. 四条线的血缘

```
                老马原始内核（test01/include, 21 头）
                          │
        ┌─────────────────┼──────────────────────────┐
        │                 │                          │
   test01（原始交付）  01_backend_test01          WuDR（模块化重构）
   = 作者快照           = test01                    = Vendor 只读 +
     + 8 篇设计文档       + LineStation 折返 7 文件     Compat 适配层 +
     + web 回放页         + 站数运行期可配             6 个 WuDR_* 模块 +
     + 编译产物           + 可变编组/G9 5 setter        config + tests
                          + tf_export 主机              （重写了控制面 API）
        │
        │   （作者后续版本：把"列车/站台"模块并回同一棵 include 树）
        ▼
      yyf  ← 本次更新
      = test01 核心 21 头全部改写（13 个）
      + train station/ 14 个新头（Line/Station/TrainSet/Timetable/StopInfo/…）
      + 新增固定时刻表模式
      + 单一 include 根（-I include 一条即可编译）
```

**判据**：yyf 的 `Simulation.h` 里 `Tick()` / `ProcessDueEvents()` / `CalculateStats()` / `CurrentStep` /
`IsRunning` / `IsPaused` 全部存在（WuDR 已把这些换成 `Run()/StepOnce()`），说明它接的是 test01 的控制面，
而不是 WuDR 的重构面。

---

## 2. 文件级对照（实测 MD5 / 字节数）

`yyf/include` 共 **32 个头、729.1 KB**：

| 类别 | 数量 | 明细 |
|---|---|---|
| 与 test01 同路径、内容不同 | **13** | `Common.h` `EventNode.h` `Passenger.h` `AbnormalEvents.h` `BoardingAlightingEvents.h` `EventQueue.h` `LeaveStationEvents.h` `PassengerGenerationEvents.h` `PedestrianPool.h` `SocialForceMovement.h` `StateTransitionEvents.h` `WaitTimeoutManager.h` `Simulation.h` |
| 与 test01 逐字节相同 | **5** | `PassengerGroup.h` `BoidsMovement.h` `EcsPool.h` `GroupManager.h` `DebugLogger.h` |
| test01 有、yyf 迁移并重写 | **3** | `Common/PlatformGrid.h` `Common/PlatformMap.h` → `train station/station/`；`Implementation/TrainModel.h` → `train station/train/TrainModel.h`（17 KB → 50 KB） |
| yyf 新增 | **14** | `train station/shared/`：`CommonExt` `Field` `FieldModel` `Line` `LineCompat` `WuDRConfig`(55 KB)；`station/`：`PlatformGrid` `PlatformMap` `Station`(44 KB) `StationTransfer`；`train/`：`StopInfo` `TrainModel` `TrainSet` `TrainTimetable` |

**入口差异**：`yyf/src/main.cpp` 只有 5,404 B，只认 `--config/--timetable/--duration/--steps`，
固定读 `passenger_schedule.csv`、固定写 `output/simulation_report.txt`。
**它没有任何 JSON 产物、没有事故注入、没有场景参数** —— 前端不能直接用它，必须写主机。

---

## 3. yyf 相对 test01 的能力增量（真实存在，可被前端利用）

| 能力 | 落点 | 对前端的意义 |
|---|---|---|
| **固定时刻表** `line.schedule.mode=timetable` | `TrainTimetable.h` + `Simulation::InitializeWithTimetable` | ⑰视图"导入时刻表"终于有内核级支持（以前只能在主机里自建） |
| **车底/套跑** | `TrainSetManager`（空闲/运用/折返三态） | 运营报告可给"运用车底数" |
| **车站/股道/折返线/屏蔽门** | `Station.h`（44 KB）+ `stabling.tracks` | 折返能力、到发线占用可视化 |
| **停站事实 + 事件 49–54** | `StopInfo.h` | 每列每站到发/停站时分可精确导出 |
| **同站反向换乘** | `StationTransfer.h` | 换乘视图有真实数据 |
| **跳站** | `SkippedTrainStops` | 跳站影响可统计 |
| **配置外置 + 校验** | `WuDRConfig.h`（55 KB，`ValidateWuDRConfig`） | 站数/拓扑/停站时分可配 |
| **站台连续坐标地图** | `PlatformMap.h`（44 KB） | 站台微观回放（trace）几何更准 |

> 注：yyf **没有** `ConflictRuntime`、`OperationsReport`、`ScenarioValidation`、`RuntimeRecord`，
> 也没有 `--incident` 之类的 CLI。冲突管理/运营报告是 WuDR 独有的增量，不在 yyf 里。

---

## 4. 能力回退 —— 前端现在依赖、yyf 没有的部分

（来源：`01_backend_test01` 与 `wudr_export.cpp` 实际调用）

| 前端能力 | 依赖的内核接口 | yyf 现状 | 影响 |
|---|---|---|---|
| G9 走行异质性（5 个参数） | `SetWalkSpeedJitter` `SetWalkTimeJitter` `SetWalkSlowRatio` `SetEntranceWalkSec` `SetWalkDistanceJitter` | **无** | ⑤/⑰ 的走行参数点了没反应 |
| 可变编组 | `TrainCarCountTable()`（按列车 ID 查表） | **无**（固定 4 车厢） | ⑰"编组"失效 |
| 组模式 | `SetGroupMode` / `sim.GroupMode` | 只有 `CurrentGroupMode`（`GroupManager.h` 内部用），**无公开 setter** | ⑥ 分组视图只能全关 |
| 运行期改站数 | `SetLineStationCount()` | **无**（只能靠 `line.station.count` 配置） | ⑰"应用并重跑"需改走配置 |
| 内存注入需求表 | `SetPassengerSchedule(vector)` / `GeneratePassengerSchedule` | 只有 `SetPassengerSchedulePath(CSV)` | 4 万行需求表必须落盘再读 |
| 冲突管理 | `ConflictRuntime.h`、`Overall.ConflictCount` | **无** | ⑯冲突视图无数据 |
| 运营报告 | `OperationsReport.h`、`operations_summary.json` | **无** | ⑳报告视图降级为"数据集自带统计" |

---

## 5. 前端契约 × yyf 兼容矩阵

### 5.1 控制面（好消息：基本没破）

| 主机需要 | yyf | 说明 |
|---|---|---|
| 构造指定时长/步数 | ✅ | `Simulation(int seconds, int maxSteps)` |
| 初始化 | 🟡 | 签名不同：yyf `Initialize(config, errorMsg, clearDebugLog)`；WuDR `Initialize(cfg, seconds, err)` —— 时长在构造函数里给 |
| 单步推进 | ✅ | `Tick(CurrentTime)` + `ProcessDueEvents()` + `Step()` |
| 运行态 | ✅ | `IsRunning` `IsPaused` `CurrentTime` `CurrentStep` |
| 统计 | 🟡 | `Stats` 结构在，但 `Overall` / `GetStationStat` / `FinalizeStatistics` 等 **18 个成员名不同** |

### 5.2 数据面（主机 `wudr_export.cpp` 里 `sim.*` 的 20 个成员）

**存在（14）**：`TheLine` `Trains` `Passengers` `TrainSets` `Queue` `ConditionValues` `StationWaitingQueues`
`StationEntranceQueues` `StationAlightingQueues` `StationLeavingQueues` `StationPedestrianPools` `StopInfos`
`CheckInvariants` `MaxSteps` `SimulationTime` `CurrentTime` `NextTrainID` `GetTrainCapacity` `GetConditionValue`

**缺失（18）**：`Overall` `StationDoorStates` `GetStationStat` `EnsureTrainStat` `TrainStats` `RuntimeRecords`
`ManualTurnbackStations` `ManualSkipStations` `TrainSkipStations` `PassengerGroups` `GroupMode` `StepCount`
`ProcessNextEvent` `ProcessWaitTimeouts` `SetPassengerSchedule` `GeneratePassengerSchedule`
`FinalizeStatistics` `CountPendingTransitions` `UpdateWaitingPeakStatistics`

→ **主机不能原样编过**：实测 `g++ -fsyntax-only` 第一屏就停在 `TurnbackEvents.h` 不存在
（yyf 把折返并进 `TrainModel.h`/`Station.h`，`ConflictRuntime.h` 整份没有）。

### 5.3 产物面

yyf 只有 `output/simulation_report.txt`（纯文本总报告）。
数据集 19 键（`meta`/`stats`/`series`/`traceMeta`/`passengers.json`/`trace_<站>.json` …）**必须由主机逐刻采样重写**。

---

## 6. 编译与运行实测（本机，2026-10-28）

```text
编译器：D:\MinGW64\bin\g++.exe (tdm64 4.9.2)
编译：g++ -std=c++11 -w -I yyf\include yyf\src\main.cpp  → exit 0（单条 -I，无需 9 条有序 -I）
运行：main.exe --duration 600 --steps 100000               → exit 0，墙钟 1.31 s
产物：yyf\output\simulation_report.txt（3.6 MB，含调试日志）
```

对照：WuDR 需要 9 条**顺序不可换**的 `-I`，且两份 `DebugLogger.h` 必须同步；yyf 用一棵 include 树把这个坑消掉了。
这正是"更新"最实在的收益。

---

## 7. 补充：那两个"不足"能不能靠改前端补上？

用户问的两处缺口是**冲突管理**与**运营报告**。实测结论：**两处都能在前端补，但补回来的东西与"内核能力"不是一回事**。

| 缺口 | 前端现状（实测） | 能否前端补 | 补回来的是什么 |
|---|---|---|---|
| ⑬ 冲突识别与疏解 | `web/js/viewConflict.js` → `GET /api/conflicts` → `server/analysis.py::conflicts()`，**在 `dataset.json` 上做 7 类约束校核**（C1 到站间隔、C2 断面满载、C3 站台容量、C4 服务中断、C5 折返接续、C6 区间通过能力、C7 计划偏差），`resolve()` 再生成规则式疏解方案 | **本来就是前端算的**，无需内核 | 校核清单、严重度、疏解建议表。**拿不到**的是 WuDR 的"运行期自动疏解"（列车在仿真中就避让/调整） |
| ⑳ 运营报告 | `web/js/viewReport.js` → `GET /api/engine/file?name=output/simulation_report.txt` 读**引擎自己写的报告** + `dataset.stats/flow/stations` | **可以**：把读取根从 test01 改到 `02_backend_yyf`，其余指标由数据集算 | 到发/停站/正点率/候车与行程分布。**拿不到**的是 WuDR 的 10 项运营指标包与 `operations_report.html` |

两条的边界要写清楚：

- 冲突校核是**事后**的（跑完再看），不是**事中**的（跑的时候就避让）。把"内核内疏解"说成"支持"就是骗人；
  `analysis.py` 已经用 `severity='na'` 对 C6 做了正确示范，照这个口径标注即可。
- 报告是**重算**，不是**内核原生口径**。数字可能因统计窗口/归因规则略有差异，界面上要注明"由数据集重算"。

因此本轮采用"主机 + 前端"路线：**视图不退化、口径如实标注**，代价是丢掉 WuDR 独有的一条能力（运行期自动疏解）。



## 8. 三条对齐路线

| | **A：新主机 + 补丁回植（推荐）** | B：在 yyf 里造 WuDR 兼容层 | C：只切数据面 |
|---|---|---|---|
| 做法 | 以 `wudr_export.cpp` 为底改写 `yyf_export.cpp`；把 G9/编组/组模式/站数 4 组补丁回植进 yyf | 在 yyf 头里复刻 WuDR 的 `Overall/GetStationStat/ConflictRuntime` 等 18 个成员 | 只做 19 键映射，界面参数不动 |
| 工期 | 2–3 天 | 3–4 天（兼容层比改主机更难维护） | 1 天 |
| 数据完整度 | 19/19（冲突/运营两项如实标注"该后端无此能力"） | 19/19 假象（空数据） | 11/19，7 视图退化 |
| 风险 | 主机与内核要同步演进 | 兼容层逐渐变成第二套内核 | 微观回放永久丢失 |

**建议 A**，并把"冲突管理、运营报告"写成 yyf 的能力边界（`dataset.scenario.notApplied` + 视图提示），
而不是伪造空数据 —— 这与本项目既有的红线（不假装支持）一致。

---

## 9. 附录：本次审阅用到的命令

```powershell
# 单条 -I 编译
g++ -std=c++11 -w -I yyf\include yyf\src\main.cpp -o build\_yyf_probe\yyf_main.exe
# 600 s 冒烟
yyf_main.exe --duration 600 --steps 100000
# 头文件级对照（MD5）
Get-ChildItem yyf\include -Recurse -Include *.h | % { Get-FileHash $_.FullName -Algorithm MD5 }
# 主机对 yyf 的语法检查（第一条错误）
g++ -fsyntax-only -std=c++11 -w -I yyf\include <子目录...> 03_frontend\engine\wudr_export.cpp
```
