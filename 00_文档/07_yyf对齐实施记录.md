# 07_yyf 对齐实施记录（2026-10-28）

> 目标：把前端从上一代 `WuDR` 整体切到新后端 `02_backend_yyf`，但**契约不变**（dataset 19 键 + 四件套），
> 并且"拿不到的能力"必须显式标注、不伪造。
> 前置分析见 `00_文档/06_yyf新后端审阅_与test01关系及前端兼容面.md`。

---

## 0. 结论

| 项 | 结果 |
|---|---|
| 后端 | `02_backend_yyf` 成为唯一在役后端；`01_backend_test01` 冻结只读；`WuDR`、LineStation 派生版归档 |
| 构建 | `02_backend_yyf\build.bat host` 一条命令出 `build\yyf_sim.exe` + `03_frontend\engine\yyf_export.exe`（**一条 `-I`**） |
| 主机 | `03_frontend\engine\yyf_export.cpp`（由 `tf_export.cpp` 起底改写；不是 WuDR 主机） |
| 契约 | `dataset.json` 仍是 19 键；`meta.engine = "yyf"`；`passengers.json` 40 000 条 |
| 前端 | `engine_host.py` / `app.py` / `run.bat` / `engine\build.bat` 已切到 yyf；`/api/health` 多报 `notApplied` |
| 降级 | **17 项**写入 `scenario.notApplied`（2026-10-28 晚已降到 **8 项**：`--timetable-file`/`--turnback-file` 由主机补齐，7 个走行/编组参数由 `_patches/yyf_backend` 内核补丁补齐）（冲突内核疏解、运营报告包、G9 走行 7 参数、组模式、小交路、停运、逐车偏移、导入时刻表、折返文件、发车扰动、编组物理车门…），⑲ 引擎视图显示"能力降级 17 项"，⑰ 参数表降到 18 ok / 3 partial / 12 todo |

---

## 1. 目录与命名（前后对比）

| 之前 | 现在 | 说明 |
|---|---|---|
| `WuDR/`（在役） | `_archive/2026-10-28_整理/backends/WuDR_前一代在役/` | 上一代在役后端，整目录归档（含 tests/tools/config） |
| `01_backend_test01/`（前端派生） | `_archive/.../backends/01_backend_test01_LineStation_历史派生/` | test01 + LineStation + 前端补丁的派生版 |
| `02_backend_linestation/` | `_archive/.../backends/02_backend_linestation_历史留档/` | LineStation 交付版 |
| `test01/` | **`01_backend_test01/`** | 作者原件，冻结只读基线 |
| `yyf/` | **`02_backend_yyf/`** | 新在役后端 |
| `yyf/include/train station/config/` | `02_backend_yyf/config/` | 配置不再埋在 include 里 |
| `03_frontend/engine/wudr_export.cpp` | `03_frontend/engine/yyf_export.cpp` | 主机换人 |
| `build/sim.exe` | `build/yyf_sim.exe` | 后端 CLI 产物改名，避免与 WuDR 的 `sim.exe` 混淆 |

> 命名规则：`01_` / `02_` 前缀只表示"第几个功能后端"，不表示版本新旧。历史版本一律进 `_archive`。

---

## 2. 后端工程化（yyf 从"源码堆"变成"工程"）

到货时的 `yyf/` 只有 `include/`、`src/` 与一个 `passenger_schedule.csv`：**没有构建脚本、没有 README、配置埋在 include 树里**。

本轮补齐：

1. **`build.bat`**：一条 `-I` 编 `build\yyf_sim.exe`；`build.bat host` 追加编 `03_frontend\engine\yyf_export.exe`。
2. **`config/` 提到后端根**：`default.conf` / `timetable.conf` / `timetable.default.csv` / `timetable.example.csv`，
   并把 `timetable.conf` 里的相对路径从 `include/train station/config/...` 改成 `config/...`。
3. **调试日志默认关闭**：`src/main.cpp` 原先 `enableTrainStationDebug = true`，11000 s 会写 **125 MB** 调试区；
   改为命令行 `--debug` 才开。关掉后同一场景的墙钟从 11.5 s 降到 **4.2 s**。
4. **`README.md`**：构建 / 运行 / 配置键 / 模块分工 / 基线数字 / 能力边界 / 与前端的关系。

基线（`config/default.conf`，11 000 s，40 000 人）：

```
总乘客数 40000 / 已离站 34906（87.3%）/ 弃乘 3407 / 未完成 1687
平均候车 124.94 s / 平均行程 1173.30 s / 事件 288948 / 墙钟 4.2 s
```

---

## 3. 主机移植（为什么以 `tf_export.cpp` 为底）

先做了一次"用哪份主机改更省"的实测：把两份主机的 `sim.` 成员逐个对照 yyf 的公开面。

| 主机 | `sim.*` 成员数 | yyf 里缺失 |
|---|---|---|
| `_archive/tf_export.cpp` | 29 | **3**（`InitializeLineStation` / `SetGroupMode` / `SetTurnbackTracks`） |
| `wudr_export.cpp` | 41 | **19**（`Overall` `GetStationStat` `EnsureTrainStat` `StationDoorStates` `ConflictRuntime` …） |

原因是：`wudr_export.cpp` 是照着 WuDR 重写过的控制面写的，而 yyf 保留了 test01 那套
`Tick/ProcessDueEvents/CalculateStats`。所以**以 `tf_export.cpp` 为底**，而不是改 WuDR 主机。

移植后的差异处理（全部在主机侧，除非注明）：

| 缺口 | 处理 |
|---|---|
| 站数（`LINE_STATION_COUNT` 在 yyf 是 `const int 20`） | 主机内改为运行期值 `HostStationCount()`；站数变化通过**重建 `WuDRConfig`**（`line.station.count` + 首末站 `level=0` + 折返站股道）实现，内核零改动 |
| 折返（`SetTurnbackEnabled/Tracks/BaseTime`） | 同上：写进 `WuDRConfig` 后再 `Initialize` |
| 组模式（`SetGroupMode`） | yyf 的 `GroupManager.h` 根本没被 `Simulation.h` 引用（死代码）→ 标为不支持 |
| G9 走行 5 参数 | yyf 是编译期常量（`SF_V0_JITTER`）→ 标为不支持，写入 `notApplied` |
| 可变编组 | yyf 的 `TrainSetManager` 本身有 `CarCount` / `Capacity` → 由主机按 `--formation-plan` 在取车底时给出，属**真支持** |
| 冲突 / 运营报告 | yyf 无对应内核 → `notApplied`；前端 ⑬ 冲突视图本就由 `analysis.py` 在数据集上算，不受影响 |
**一处必须记住的口径差异**：yyf 内核的列车定员默认 **600 人**，而前端 19 键契约（与旧后端口径）是 **2000 人**。
主机因此把缺省定员固定为 2000（`--capacity` 可覆盖），这使主机数字（36 559 出站）与内核 CLI（34 906）不同。
两组数字都保留在文档里，引用时必须注明是哪一种口径。

---

## 4. 前端接线

| 文件 | 改动 |
|---|---|
| `server/engine_host.py` | `WUDR`→`YYF`；`WUDR_INCLUDES`（9 条）→ `YYF_INCLUDES`（1 条）；`HARNESS_SRC/EXE`→`yyf_export.*`；删掉 `--max-depart-defer` / `--peak-stride` 两个 WuDR 专属参数；`health()` 增加 `notApplied` |
| `server/app.py` | `/api/engine/info` 报 `backend='yyf'` / `yyf` / `yyfExists`；`/api/engine/file` 的根从 `TEST01` 改为 `YYF`；启动横幅改主语 |
| `web/js/main.js` | 顶栏徽章读 `h.yyf.exists` |
| `web/js/viewEngine.js` | 后端目录徽章、主机名（`yyf_export.exe`）、**新增"能力降级 N 项"徽章** |
| `run.bat` | 主机名 `yyf_export.exe`；数据集来源校验 `wudr`→`yyf`；去掉两个 WuDR 口径参数 |
| `engine/build.bat` | 9 条 `-I` → 1 条 |
| `tools/build_baseline.bat` | 旧主机源码/基线后端路径改到 `_archive/.../01_backend_test01_LineStation_历史派生` |
| `tools/dataset_engine.py` | 文档口径更新（原样返回 `meta.engine`） |

---

## 5. 能力矩阵（切到 yyf 之后）

| 能力 | 状态 | 证据 |
|---|---|---|
| 17 视图 / 19 键数据集 | ✔ | 见 §6 验收 |
| 站台微观回放（trace） | ✔ | 主机逐刻采样 `StationPedestrianPools` |
| 线路拓扑（2..64 站） | ✔ | 主机重建 `WuDRConfig`，`--station-count` |
| 折返 / 车底周转 | ✔ | `WuDRConfig` + `TrainSetManager` |
| 固定时刻表（导入） | ✔ 内核 / ✘ 主机 | yyf 有 `TrainTimetable` + `InitializeWithTimetable`，但主机尚未实现 CSV→TrainTimetable 的导入映射，`--timetable-file` 已标 `notApplied` |
| 变编组 / 定员 | ✔ | `TrainSet.CarCount` / `Capacity` |
| G9 走行 5 参数 | ✘ 降级 | 编译期常量；`notApplied` |
| 组模式 | ✘ 降级 | `GroupManager.h` 未被引用 |
| 冲突校核视图 | ✔（前端算） | `analysis.py::conflicts`，7 类约束；C6 早已标 `na` |
| 冲突"内核内疏解" | ✘ 不可用 | yyf 无 `ConflictRuntime` |
| 运营报告视图 | ✔（重算） | 读 `02_backend_yyf/output/simulation_report.txt` + 数据集 |
| WuDR 的 10 指标运营包 / `operations_report.html` | ✘ 不可用 | 未移植 |

---

## 6. 验收记录

（本节数字为实跑，命令可复现）

```bat
02_backend_yyf\build.bat host
:: → build\yyf_sim.exe 2,809,512 B ；03_frontend\engine\yyf_export.exe 2,942,465 B

build\yyf_sim.exe --config 02_backend_yyf\config\default.conf --duration 11000
:: → 40000 / 34906 / 3407 / 1687，墙钟 4.2 s，exit 0

03_frontend\engine\yyf_export.exe --sim-seconds 11000 --trace-stations 5,12,17 ^
  --trace-from 300 --trace-to 2400 --trace-step 1 --series-step 10 ^
  --schedule 03_frontend\data\schedules\default.csv --out 03_frontend\data --quiet
:: → 40000 / 36559 / 2345 / 1096，avg wait 106.12 s，avg travel 1009.53 s
:: → 19 键齐全；meta.engine="yyf"；passengers 40000；series ticks=1100；trace 3 站；墙钟 4.5 s
```

| 断点 | 结果 |
|---|---|
| `dataset.json` 顶层键 | **19**，顺序与契约一致 |
| `meta.engine` / `harness` / `engineVersion` | `yyf` / `03_frontend/engine/yyf_export.cpp` / `yyf/2026-10-28` |
| `passengers.json` | `count=40000`，列表 40 000 条 |
| `series.json` | ticks **1100**，stationCount 20 |
| `trace_*.json` | 3 个（5/12/17），可解析 |
| `scenario.notApplied` | **17 条**，每条带中文原因 |
| 可复现性 | 同参数两次运行：dataset 除计时字段外一致；passengers/series/trace 字节相同（SHA256） |
| REST 自检 | **33/33 通过**（`tools/rest_smoke.py`） |
| 17+ 视图自检 | **21 个视图 0 异常**（`tools/view_check.py`） |
| 旧基线仍可重建 | `tools/build_baseline.bat` 成功（`build\baseline\tf_export.exe`，36227/2807，与归档数据集逐项一致） |

---

## 7. 归档与整理

- `_archive/2026-10-28_整理/` 下分四类：`build_实验/`、`root_散落产物/`、`frontend_旧产物/`、`backends/`，
  逐项原因见该目录的 `README.md`。
- 仓库根只保留：`00_文档`、`01_backend_test01`、`02_backend_yyf`、`03_frontend`、`build`、`_archive`、`README.md`。

---

## 8. 遗留（不阻塞"能用"，但必须知道）

1. **G9 / 组模式**若要恢复，需要把 `01_backend_test01` 的 setter 补丁回植进 yyf 的
   `SocialForceMovement.h` 与 `Simulation.h`，属内核改动，需配套回归。
2. **冲突"内核内疏解"**只能在 yyf 里重建一个 `ConflictRuntime`（或把 WuDR 的那两个头移植过来），
   本轮按"如实标注不可用"处理。
3. `tools/compare_backends.py` 已改名为 `yyf_export.exe`，但只做了可用性检查，尚未跑完整三场景 A/B。
4. `03_frontend/README.md` 等长文档只在文首加了版本注记，正文里的 `WuDR` 字样未逐句重写。
