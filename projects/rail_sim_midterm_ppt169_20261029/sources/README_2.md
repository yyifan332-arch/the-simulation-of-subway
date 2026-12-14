# 02_backend_yyf —— 在役后端（yyf）

单线城轨的**批处理仿真内核**：一次进程内从 0 推到设定时长，写出 `output/simulation_report.txt` 后退出。
没有 socket、没有 IPC、没有流式状态 —— 这一点与 `01_backend_test01` 完全一致。

> 来源：这是作者在 `test01` 之后的新版。与 `test01` 同源（同一套 `Common/` + `Implementation/` 扁平内核、
> 同一套 `Simulation` 控制面），但把**列车 / 站台 / 折返 / 时刻表**并进了同一棵 include 树，
> 并新增了固定时刻表模式。判断依据与逐文件对照见 `00_文档/06_yyf新后端审阅_与test01关系及前端兼容面.md`。

---

## 目录

```
02_backend_yyf/
├── include/                    ← 唯一的 -I 根（自洽的树，没有同名 header guard 冲突）
│   ├── Simulation.h            74 KB，主控
│   ├── Common/                 Common / EventNode / Passenger / PassengerGroup
│   ├── Implementation/         EventQueue / 各事件 / 社会力 / 行人池 / 超时管理 / 组管理
│   └── train station/          ← 本次新增的"列车/站台"模块
│       ├── shared/             Line / LineCompat / Field / FieldModel / WuDRConfig / CommonExt
│       ├── station/            Station / PlatformMap / PlatformGrid / StationTransfer
│       ├── train/              TrainModel / TrainSet / StopInfo / TrainTimetable
│       └── README.md           模块说明（时刻表 CSV 格式、调试分类、事件 49–54）
├── src/
│   ├── main.cpp                CLI 入口：--config / --timetable / --duration / --steps / --debug
│   ├── cap_check.cpp           容量校核小工具（非主链路）
│   └── station_viewer.cpp      站台平面图查看器（非主链路）
├── config/
│   ├── default.conf            20 站默认配置（可只覆盖需要改的键）
│   ├── timetable.conf          固定时刻表模式示例
│   ├── timetable.default.csv   11000 s 完整时刻表（69 KB）
│   └── timetable.example.csv   最小时刻表示例
├── output/simulation_report.txt
├── passenger_schedule.csv      需求表（100,001 行，其中 40,000 行有效）
└── build.bat                   ★ 唯一权威构建入口
```

---

## 构建

```bat
cd /d D:\2026.10.6
02_backend_yyf\build.bat            :: -O2 → build\yyf_sim.exe
02_backend_yyf\build.bat debug      :: -O0 -g
02_backend_yyf\build.bat host       :: 额外构建前端主机 03_frontend\engine\yyf_export.exe
```

**只有一条 `-I`**：`-I 02_backend_yyf\include`。这一点与 WuDR 的 9 条"顺序不可调换"的 `-I` 是本质差别，
也是本次换代最实在的工程收益（不再有"改一份忘另一份"的双副本头文件）。

本机实测：`-O2` 编译约 12 s，`build\yyf_sim.exe` = 2,809,512 字节。

---

## 运行

```bat
cd /d D:\2026.10.6\02_backend_yyf
..\build\yyf_sim.exe --config config\default.conf --duration 11000
..\build\yyf_sim.exe --config config\timetable.conf --duration 11000     :: 固定时刻表
..\build\yyf_sim.exe --config config\default.conf --duration 600 --debug :: 带调试日志
```

| 参数 | 说明 |
|---|---|
| `--config` | 线路/车站配置；**必须给**，否则用内置 20 站默认值（且相对路径依赖 CWD） |
| `--timetable` | 指定时刻表 CSV，并自动切到 `timetable` 模式 |
| `--duration` | 仿真秒数，默认 11000 |
| `--steps` | 最大迭代步数，默认 1000000 |
| `--debug` | 打开列车/站台调试分类；**11000 s 会写出 100 MB+ 日志**，只适合定点排查 |

产物只有一个：`output/simulation_report.txt`（基本参数 / 乘客统计 / 时间统计 / 时刻表执行 / 事件统计）。
**没有 JSON、没有逐乘客明细、没有站台轨迹** —— 前端要的那些由主机 `03_frontend\engine\yyf_export.cpp`
进程内驱动内核后逐刻采样导出。

需求表固定读工作目录下的 `passenger_schedule.csv`（100,001 行 → 40,000 名有效乘客，
规则见 `01_backend_test01\README` 与 `WuDR\README.md` §8：`StartStationID=0 且 DestinationStationID=0` 的行跳过）。

---

## 基线数字（2026-10-28 实测，可复核）

| 项 | 值 |
|---|---|
| 场景 | 11 000 s / 40 000 乘客 / 98 列车 / 20 站 / 折返关 |
| 已离站 | **34 906（87.3%）** |
| 弃乘 / 未完成 | 3 407 / 1 687 |
| 平均候车 / 行程 | **124.9 s / 1 173.3 s** |
| 事件总数 | 288 948 |
| 墙钟 | **4.2 s**（×2619 实时） |
| 报告 | 1,461 B |

对照旧后端（同场景同需求表）：出站 36 227（90.6%）、平均候车 122.8 s、平均行程 973.9 s、墙钟 16.2 s。
差异集中在"行程时间"：yyf 有真实折返/车底周转与停站等待，列车在站内拥挤时会多停，行程随之变长。

---

## 配置（`.conf`）

格式：`key=value` 纯文本，`#` 注释，UTF-8，支持**部分覆盖**（未出现的键沿用内置默认），未知键报错。

```
line.*                                    线路级（站数/速度/发车间隔/折返/首末班/时刻表模式）
station.<ID>.name|level|longitude|latitude
station.<ID>.turnback|turnback.time|stabling.tracks|overtake|turnback.min.headway
station.<ID>.transfer.opposite|transfer.time|transfer.maxqueue
station.<ID>.platform.<idx>.type|track|length|psd.open|psd.close|maxwaiting
station.<ID>.stop.min/max/time.up|down      停站时分模板
station.<ID>.flow.base5min|unit|factor      客流
```

校验在 `WuDRConfig.h::ValidateWuDRConfig`：站号连续、首末站 `level=0`（端头站）、折返站 `stabling.tracks>=1`、
`line.headway.min <= 发车间隔` 等。**与 WuDR 不同：校验失败会直接 `exit 1`，不会静默回退默认配置**
（见 `src/main.cpp` 的 `LoadWuDRConfigFile` 分支）。

---

## 与前端的关系

- `build\yyf_sim.exe` 是后端自己的批处理入口（回归 / 批跑），**不是前端用的那个程序**。
- 前端唯一桥是 `03_frontend\engine\yyf_export.cpp`：进程内驱动 `Simulation`，逐刻采样后写出
  `dataset.json` / `passengers.json` / `series.json` / `trace_<站>.json`，`meta.engine` 固定写 `"yyf"`。
- 两者编**同一份源码、同一条 `-I`**，`build.bat host` 一次出两个产物，避免"只更新了一个"。

---

## 能力边界（yyf 本身没有的）

| 能力 | 状态 | 说明 |
|---|---|---|
| 冲突检测 / 自动疏解 | ✘ | 没有 `ConflictRuntime`；前端的 ⑬ 冲突视图是 `server/analysis.py` 在**数据集上事后校核**，不依赖内核 |
| 运营报告包 | ✘ | 没有 `OperationsReport`；⑳ 报告视图读本后端的 `output/simulation_report.txt` + 数据集指标 |
| 运行期走行参数（G9） | ✘ | 社会力走行差异是编译期常量（`SF_V0_JITTER=0.30`），无运行期 setter |
| 组模式 | ✘ | `GroupManager.h` 在 yyf 里未被 `Simulation.h` 引用，分组仿真是死代码 |
| 固定时刻表 | ✔ | 本次**新增**能力：`line.schedule.mode=timetable` + `--timetable` |
| 车底 / 套跑 | ✔ | `TrainSetManager`：`CarCount` / `Capacity` / 三态（空闲/运用/折返） |
| 停站事实 / 事件 49–54 | ✔ | `StopInfo` + `TrainModel.h` |
| 同站反向换乘 | ✔ | `StationTransfer` |

> 前端主机对拿不到的能力**不伪造数据**：写进 `dataset.scenario.notApplied` 并在界面上如实标注。
