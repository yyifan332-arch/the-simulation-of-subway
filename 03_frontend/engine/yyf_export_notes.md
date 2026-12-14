# yyf_export.cpp 移植笔记（test01 主机 → yyf 后端）

最后更新：2026-10-28
范围：`D:\2026.10.6\03_frontend\engine\yyf_export.cpp`（本次唯一改动的源文件；未改 02_backend_yyf、server、web）

---

## 0. 结论速览

- 构建：`D:\MinGW64\bin\g++.exe -O2 -std=c++11 -w -I D:\2026.10.6\02_backend_yyf\include yyf_export.cpp -o yyf_export.exe` → 0 error。
- 官方入口 `02_backend_yyf\build.bat host` 也已实测通过（同时重编 yyf_sim.exe 与本主机）。
- 验收运行（11000 s / 4 万人需求表）：
  `PASSENGERS=40000 DEPARTED=36559 ABANDONED=2345 EVENTS=293507 TRACES=3`
  平均等待 106.12 s，平均行程 1009.53 s，未完成 1096。
  墙钟约 12.1 s（含 271 MB 落盘；CPU 口径 4.9~5.5 s）。
- 19 键契约：**19 个顶层键、顺序与既有契约完全一致**；`meta.engine="yyf"`、
  `meta.harness="03_frontend/engine/yyf_export.cpp"`、`meta.engineVersion="yyf/2026-10-28"`。
- `scenario.notApplied`：17 项，全部中文原因（见 §3），并且每项都在 stderr 打了一行。
- 确定性：同参数跑两次，去除计时字段后 dataset 完全一致；passengers/series/trace_* 逐字节相同。

---

## 1. 为什么不是"改个 include 就完事"

旧主机（`_archive/tf_export.cpp`）是给 test01 写的，它做了一件在 yyf 上不成立的事：
**不调用 `Simulation::Initialize()`，自己 Reset + 复刻条件初值 + 手工铺 50/51 事件**。
yyf 把线路/车站/时刻表/站台股道/折返线/车底（TrainSet）/停站事实（StopInfo）全部收进
`WuDRConfig` 与内核，手工铺事件会与内核记账脱节（列车实体、股道、车底、StopInfo 对不上），
推演会在第一个区间就卡死。因此本主机改为：

1. `BuildConfigForRun()`：把命令行参数映射成 `WuDRConfig`；
2. `Simulation::Initialize(cfg, err)`：由内核建线、建站、铺动态时刻表；
3. 1 秒主循环：`Tick` → `ProcessDueEvents` → `CheckWaitTimeout` → `++CurrentTime/++CurrentStep`；
4. 运行后从 `sim.StopInfos`（列车-站次事实表）还原 `trainRecords` / `timetable` / `events`。

另外，旧主机依赖 test01 的下列符号，yyf 里**不存在**，已全部改掉：

| 旧符号/字段 | yyf 的替代 |
|---|---|
| `LINE_STATION_COUNT`（编译期 20） | `HostStationCount()`（由 `cfg.StationCount` 赋值；yyf 常量仅作默认值） |
| `SetLineStationCount` / `GetLineStationCount` | `WuDRConfig::StationCount` + `BuildDefaultWuDRConfig` 后补/裁 `cfg.Stations` |
| `TrainCarCountTable()` / `GetTrainCarCount()` / `Train::Cars` | `TrainSet::CarCount`（`sim.TrainSets.FindByTrain`），未做任何内核改动 |
| `Train::TerminalStation` | yyf 无此字段；动态时刻表固定跑到端站（小交路 → notApplied） |
| `sim.StationWaitingQueues[站]` | 键是 `(站, 车门槽位)` → `HostWaitingTotal(sim, 站)` 按站求和 |
| `PedestrianPool::Arrived[]` | `PedestrianPool::Queued[]` + `Passenger::Status` |
| `sim.Groups` / `SetGroupMode` | yyf 无分组实体（notApplied + 契约键保留空结构） |
| G9 走行 setter（`SetWalkSpeedJitter` 等） | yyf 无运行期入口（notApplied；回显编译期 `SF_V0_JITTER=0.30`） |
| `sim.SetTurnbackTracks/SetBaseTurnbackTime/SetTurnbackEnabled` | `cfg.TurnbackEnabled` + 每站 `StablingTracks/BaseTurnbackTime` |
| 调试日志解析（列车运行/上车/下车） | `sim.StopInfos` 事实表（与推演同源，不受日志开关影响） |
| `PLATFORM_DOOR_TRAIN_MARGIN/ARRIVE_X` | yyf 无同名常量；契约键按旧基线冻结值 0.25/0.55 导出（仅前端动画参考） |

---

## 2. 支持的参数与真实落点

| 参数 | 落点（真生效） |
|---|---|
| `--station-count` | `cfg.StationCount`，`BuildDefaultWuDRConfig` 之后补/裁 `cfg.Stations`，首末站强制 `STATION_TERMINAL`；`Initialize` 建站 |
| `--headway-plan` | `cfg.PeakHeadway` / `OffPeakHeadway` / `OffPeakStartTime`（yyf 只有峰/平两档，多档会 warn） |
| `--min-headway` | `cfg.MinTrackingHeadway`（**真约束**：发车间隔下限 + 区间进入门控） |
| `--min-turnaround` | 开启折返时写每站 `MinTurnbackHeadway`；关闭时清 0（并在 constraints 里事后校核） |
| `--max-fleet` | 仅事后校核，写入 `scenario.constraints.fleet*` |
| `--capacity` | `TrainSet::Capacity` + `GetTrainCapacityCond` + 每车厢容量条件（默认 2000，前端口径） |
| `--formation-plan` | `TrainSet::CarCount/Capacity`，整车定员 = 车厢数 × 500，均分到 4 个车厢条件槽；导出 `cars` |
| `--express` / `--express-ratio` | 逐车登记 `sim.SkippedTrainStops`（yyf 原生越站机制），首站/端站必停 |
| `--platform-capacity` | `cfg.PlatformCapacityCondition`（注意：与旧内核一样是**全线一个**条件） |
| `--turnback` / `--turnback-time` / `--turnback-tracks` | `cfg.TurnbackEnabled` + 端站 `StablingTracks`/`BaseTurnbackTime`，走内核 TurnbackBegin/End 事件 |
| `--perturb offline/skip/evacuate` | `TriggerTrainOfflineClear` / `TriggerSkipStation` / `TriggerEmergencyEvacuation`（yyf AbnormalEvents） |
| `--seed` | 快车抽样种子（其余场景无随机源） |

---

## 3. 不支持的能力（`scenario.notApplied`，17 项，逐条打 stderr）

| key | 原因（与 dataset 内一致） |
|---|---|
| group-mode | yyf 的 Simulation 没有运行期分组实体（无 Groups 成员、无 SetGroupMode） |
| walk-jitter | 走行异质性为编译期常量 `SF_V0_JITTER=0.30`，无运行期幅度开关 |
| walk-seed | 走行抽样由乘客ID 决定，没有随机种子入口 |
| walk-time-jitter | 无走行耗时异质性开关 |
| walk-slow-ratio / walk-slow-factor | 无慢速乘客子群建模 |
| entrance-walk / entrance-walk-spread | 进站走行耗时固定为事件时长，无出入口参数 |
| jitter | 时刻表由 TheLine 解析式生成，铺表后无逐事件到发扰动入口 |
| short-turn | `Train` 无终到站字段，动态时刻表固定跑到端站 |
| skip-services | 无停运班次接口（列车一次性铺好，删除会留下连锁事件） |
| train-offset | 无逐车时刻改写入口 |
| timetable-file | yyf 有固定时刻表能力，但本主机未实现 CSV→`TrainTimetable` 映射 |
| turnback-file | 本主机按参数构造 cfg，未接 key=value 覆盖 |
| conflict-simulation | 只有区间单占用 + 最小追踪间隔硬门控，无冲突识别/疏解模块 |
| operations-report | 主机不产出运营报告（车底运用/交路报表） |
| formation-physical-doors | 站台物理车门固定 8（4 车厢 × 2 门）；formation 只改定员/导出值 |

> 说明：`--timetable-file` 被忽略时会**继续用动态时刻表**跑，这一点只靠 notApplied + stderr
> 明示（按本轮规则"不支持要如实上报，不做静默 no-op"）；如需硬失败可在 main 里改成 `return 2`。

---

## 4. 与 wudr_export.cpp 的行为差异

| 维度 | wudr_export | 本主机（yyf） |
|---|---|---|
| 初始化 | `sim.Initialize(cfg, seconds, err)` | `sim.Initialize(cfg, err)` + `LoadPassengerSchedule(path)` |
| 需求表 | 主机自己 CSV 解析后 `SetPassengerSchedule` | 直接用内核 `SetPassengerSchedulePath` + `LoadPassengerSchedule`（内核口径过滤） |
| 时刻表 | 主机自建/导入/快车跳站 | 内核动态排班；仅快车走 `SkippedTrainStops` |
| 列车记录来源 | 调试日志 + StopInfo | 纯 `StopInfos`（日志默认关闭，4 万人规模下省 CPU） |
| 站台容量 | 按站 | **全线一个** `COND_PLATFORM_CAPACITY`（与内核一致，usage 已警告） |
| 定员默认 | 2000（内核默认 600） | 同样 2000（`g_TrainCapacity`，`config.train.capacity`） |
| 分组 | WuDR 有 GroupMode | 无（notApplied） |
| `scenario.notApplied` | 单个字符串 | **对象 map**（key=参数名, value=中文原因）；engine_host.health() 两种都兼容 |
| 事件计数 | 含日志行统计 | 事实表统计；`doorSwitch` 恒 0（门洞三态不落日志，见 §6） |

---

## 5. 源文件改动清单（yyf_export.cpp，行号为最终文件）

- 1-32：文件头改写为 yyf 主机说明（差异/主循环/产物/编译命令）。
- 143-186：新增宿主适配层：`g_HostStationCount`/`HostStationCount()`、`HostWaitingTotal()`、`HostTrainCarCount()`、`HostTrainCapacity()`。
- 188-245：新增能力边界：`g_NotApplied`、`MarkNotApplied()`、`DeclareKnownCapabilityGaps()`（17 项）。
- 258-275：Options 站数注释改写；默认轨迹站台改为 5,12,17。
- 538-651：`ComputeConstraints` 增加"真实计划到站时刻"入参；站数走 `HostStationCount()`；间隔校核不再用解析式。
- 654-908：删除旧 `GenerateScenarioTimetable` / `ImportedTimetable` / `LoadTimetableFile` / `GenerateImportedTimetable`（约 470 行），新增 `BuildConfigForRun()`、`ApplyHostOverrides()`。
- 909-975：新增 `CollectRunSummary()`（StopInfos → plan/actual/服务概要/约束结论）。
- 1117-1177：`usage()` 全面改写（标注每个参数是否真正支持）。
- 1224-1300：main 启动序列改为 cfg→`Initialize`→`LoadPassengerSchedule`→`ApplyHostOverrides`；默认需求表按 exe 向上查找；轨迹站裁剪；引擎日志默认关闭。
- 1382-1405：扰动注入增加 `perturbLog` 记录。
- 1534-1538：主循环后 `CalculateStats` + `CollectRunSummary`。
- 1557-1730：meta/scenario/statusNames/config 导出改写（engine=yyf、notApplied、真实线路参数、走行回显实际口径、group 字段说明）。
- 1861-2136：events/perturbLog/trainRecords/stationFlow/timetable 全部改为 StopInfos + Passengers 事实导出（删除日志解析约 300 行）。
- 2138-2200：stations 导出（等待队列按站求和、队列 find 读、`corridorBusy` 逐门忙计数）。
- 2199-2228：groups 导出改为空结构 + 说明。
- 2229-2266：series/traceMeta 站数走 `HostStationCount()`。
- 2270-2300：passengers.json `gid` 恒 0（无分组）。
- 2336-2380：trace map 的 `doorTrainArriveX` 用契约冻结值。

未改动：`wudr_export.cpp`、`_archive/`、`03_frontend/server`、`03_frontend/web`、`02_backend_yyf`（**零内核改动**，连允许的 `GetTrainCarCount` 都没加 —— 用 `TrainSet::CarCount` 足够）。

---

## 6. 已知限制 / 需要如实说明的点

1. `events.doorSwitch` 恒 0：yyf 的门洞三态由社会力层直接写 `PlatformMap`，不经过调试日志，
   事实表里没有"门洞切换次数"这个量。**没有拿别的量冒名顶替**。
2. 区间运行时分 105 s（旧主机 100 s）：yyf 的 `FieldModel::FullRunTime = TRAIN_SECTION_TIME + 5`，
   `GetRunTimeAt` 在"运营速度=设计速度=100"时返回 105。停站 30 s（主机把停站模板显式设为 [30,30]，
   yyf 默认模板标准值是 37 s）。单程 20 站 = 2595 s。
3. 定员默认 2000（yyf 内核默认 600）：保持前端 19 键契约的历史口径；`--capacity` 可覆盖。
4. `--formation-plan` 只改车底定员与导出值，不改变站台物理车门（固定 8 门）——
   已在 notApplied.formation-physical-doors 明示。
5. `scenario.platformCapacity` 在未显式给参数时导出 0（=未启用硬门控），不再像旧主机那样写 10000；
   `config.conditions` 里的值取 `sim.ConditionValues` 实际值（未设时为各站容量之和）。
6. 默认轨迹窗口仍是"整段仿真"（与旧 tf_export 默认一致），所以不带 `--trace-to` 时 3 份 trace
   合计约 260 MB；前端 `engine_host` 默认传 `--trace-from 300 --trace-to 2400`（实测 3 份合计 ~9 MB）。
7. `--timetable-file` 未接（见 §3）；被忽略时仍会产出数据集，且 notApplied 明示。
8. `trains` 导出的是末刻存活列车（默认折返关闭时到端站会销毁），所以数量远小于 `scenario.trainsMade`。

---

## 7. 验收证据（实际执行）

命令（两次，输出到 `D:\2026.10.6\build\_yyf_final1` 与 `_yyf_final2`）：

```
yyf_export.exe --sim-seconds 11000 --steps 1000000 ^
  --schedule D:\2026.10.6\03_frontend\data\schedules\default.csv --out <dir> --quiet
```

- 退出码 0；stdout 末行 `PASSENGERS=40000 DEPARTED=36559 ABANDONED=2345 EVENTS=293507 TRACES=3`
- dataset.json：19 键且顺序一致；`meta.engine=="yyf"`；`scenario.notApplied` 17 项
- passengers.json：`count=40000`，`list` 40000 条
- series.json：`ticks=1100`（>1000），`stationCount=20`
- trace_5/12/17.json：3 份，均非空且 JSON 可解析
- 确定性：dataset（去计时字段）逐字段一致；passengers/series/3 份 trace SHA256 完全相同

其它实测组合（2400 s）：`--station-count 2/16/24`（配对应需求表）均 RC=0；
`--capacity 1200 --formation-plan 1:8,2:2`、`--express`、`--turnback 1`、`--perturb`、
`--headway-plan`、`--platform-capacity`、以及全部"未支持参数"组合均 RC=0 且字段符合预期。
`--station-count 16` 配 20 站需求表 → RC=2，报"需求计划表第 8 行站号越界…"（按设计硬失败）。

补充：
- `--steps` 已按 `Simulation::Run()` 口径生效（`t < SimulationTime && CurrentStep < MaxSteps`）；
  实测 `--steps 100` 只跑 100 刻（398 人）。此前旧主机的循环只看仿真时长，`--steps` 实际是死参数。
- §5 的行号为写作时的最终文件行号（±5 行内浮动是正常的）：`main` 在 1215 行，
  `BuildConfigForRun` 672、`ApplyHostOverrides` 809、`CollectRunSummary` 911、
  `DeclareKnownCapabilityGaps` 209、`usage` 1117、事实导出大段从 1859 行开始。

