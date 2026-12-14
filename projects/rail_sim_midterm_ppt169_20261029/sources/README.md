# 单线轨道交通仿真系统

一个**离线批处理的 C++ 社会力行人仿真内核**，加一个 **17 视图的 Web 工作台**（结果浏览器 + 回放器 + 调参闭环）。
后端与前端分开存放；**两个功能后端并列在役**：`01_backend_test01`（**乘客侧**：乘客/进站/候车/上下车/社会力站台）
与 `02_backend_yyf`（**运营侧**：线路/车站/列车/车底/时刻表/到发/载客）。
两边各自构建、各自运行，前端只做**按字段权威的合并**，并在界面标注每个数字来自哪一侧。

> 2026-10-28（第二次结构调整）：test01 与 yyf 是**两个人的两个后端**，不再互相替代。
> 乘客侧主机 `03_frontend/engine/test01_export.cpp`、运营侧主机 `03_frontend/engine/yyf_export.cpp`，
> 合并层 `03_frontend/server/composite.py`。详见 `00_文档/09_双后端对齐与合并口径.md`。
> 上一轮"yyf 替代 WuDR"的记录见 `00_文档/07`，仅作历史。

---

## 目录

```
D:\2026.10.6\
├── README.md                       ← 本文件：从哪进、怎么跑
├── 00_文档\                        ← 汇报 / 说明文档中心
│   ├── 01_前端运行逻辑与前后端文件关系说明.md   ★ 主文档
│   ├── 02_系统文件整理清单.md
│   ├── 03_引擎审计报告_test01_vs_LineStation.md
│   ├── 04_前端调用协议与接口规范.md            ★ 前后端接口契约（19 键）
│   ├── 05_WuDR新后端_分析与完全切换方案.md     上一代换代的决策与实测（历史）
│   ├── 06_yyf新后端审阅_与test01关系及前端兼容面.md  ★★ 本次换代的分析
│   ├── 07_yyf对齐实施记录.md                   ★★ 本次换代的实施与验收
│   ├── 引擎设计\                  8 篇引擎设计文档
│   ├── 前端旧版说明\              3 篇上一代前端文档（历史留档）
│   └── 参考资料\                  2 份 xlsx
│
├── 02_backend_yyf\                 ★ 运营侧后端（负责人 B）：test01 内核 + 列车/站台模块 + 固定时刻表
│   ├── include\                    一棵自洽的 include 树（**只有一条 -I**）
│   │   ├── Simulation.h           主控（74 KB）
│   │   ├── Common\  Implementation\   乘客/事件/社会力内核
│   │   └── train station\          Line/Station/TrainModel/TrainSet/StopInfo/TrainTimetable
│   ├── src\main.cpp               CLI：--config/--timetable/--duration/--steps/--debug
│   ├── config\                    20 站默认配置 + 时刻表示例 + 11000 s 完整时刻表
│   ├── passenger_schedule.csv     需求表（100,001 行 / 40,000 名有效乘客）
│   ├── build.bat                  ★ 后端 + 运营侧主机构建入口
│   └── README.md
│
├── 01_backend_test01\              ★ 乘客侧后端（负责人 A，只读）：社会力内核 + 20 站 TrainModel
│   ├── include\                    21 个头的原始交付（无 LineStation/无固定时刻表）
│   ├── src\main.cpp                作者原始入口（硬编码路径，仅作对照）
│   └── web\                       作者自带的静态回放页（前端不复用）
│
├── 03_frontend\                   前端（浏览器 + Flask 服务 + **两个引擎主机**）
│   ├── run.bat                    ★ 一键启动（调 tools\compose_run.py）
│   ├── engine\test01_export.cpp   乘客侧主机（-I 01_backend_test01\include）
│   ├── engine\yyf_export.cpp      运营侧主机（-I 02_backend_yyf\include）
│   ├── engine\build.bat           一次编两个 exe（all / yyf / test01）
│   ├── server\composite.py        ★ 双后端合并层（快照/运行/合并/对拍/降级）
│   ├── server\engine_host.py      yyf 适配 + 合并调度
│   ├── server\app.py              Flask（58 个 /api 路由 + /api/composition + /api/backends）
│   ├── web\                       index.html + 21 个视图脚本 + d3/echarts 本地副本（零构建）
│   ├── data\                      合并后的 19 键数据集 + 自检报告
│   │   ├── backends\test01\       乘客侧独立产物（不参与其它后端）
│   │   ├── backends\yyf\          运营侧独立产物（快照）
│   │   ├── _archive_test01\       旧数据集快照（A/B 参照）
│   │   ├── _archive_wudr\         上一代（WuDR）数据集快照（A/B 参照）
│   │   └── schedules\             default.csv（4 万行有效需求计划）
│   ├── docs_shots\                22 张正式视图截图
│   ├── tools\                     自检/截图工具 + compose_run.py + build_baseline.bat
│   └── docs\                      界面口径与能力边界
│
└── _archive\2026-10-28_整理\      归档区（WuDR、LineStation 派生版、旧 exe、实验目录）
```

---

## 跑起来（3 步，全自动）

```bat
cd 03_frontend
run.bat
```

`run.bat` 会：① 编**两个**引擎主机（`test01_export.exe` + `yyf_export.exe`，缺就编） →
② 没有数据集（或不是 `composite`/`yyf` 产的）就跑一次 `tools\compose_run.py`
（两侧各跑 11000 秒 + 合并，约 10 秒） → ③ 启动服务并打开 `http://127.0.0.1:5010/`。

> 依赖：**MinGW-w64 g++**（本机 `D:\MinGW64\bin\g++.exe`，TDM64 4.9.2）、**Python 3 + Flask 3**、现代浏览器。
> 前端本身**零构建、无 CDN、不联网**（d3 / echarts / three 都是本地副本）。

**只改了后端代码**时：

```bat
02_backend_yyf\build.bat host      :: 出 build\yyf_sim.exe + 03_frontend\engine\yyf_export.exe（运营侧）
02_backend_yyf\build.bat           :: 只出 build\yyf_sim.exe
```

**只改了前端/主机**时：

```bat
03_frontend\engine\build.bat       :: 一次重编两个 exe（all）
03_frontend\engine\build.bat yyf   :: 只编运营侧
03_frontend\engine\build.bat test01:: 只编乘客侧
```

**只重跑数据集**：

```bat
python 03_frontend\tools\compose_run.py --sim-seconds 11000
python 03_frontend\tools\compose_run.py --sim-seconds 1800 --ops-only
```

---

## 系统一句话

> **后端是"批处理内核"**：进程启动后一口气把 11000 秒推演完、写出报告就退出 ——
> 没有 socket、没有命名管道、没有流式状态。
> **前端因此不是"驾驶舱"，而是"结果浏览器 + 回放器"**：只做 **跑一次引擎 → 读它写出的 JSON → 画出来**。

三个程序，两个后端：

| 程序 | 谁用 | 干什么 |
|---|---|---|
| `build\yyf_sim.exe` | 运营侧后端 / 批跑 | 写 `output/simulation_report.txt`（文本总报告） |
| `engine\yyf_export.exe` | 前端 · 运营侧 | 驱动 yyf 内核，导出线路/列车/时刻表/到发/载客 |
| `engine\test01_export.exe` | 前端 · 乘客侧 | 驱动 test01 内核，导出乘客/候车/上下车/站台轨迹 |

合并层把两者写成前端要的 19 键 `dataset.json` + `passengers.json` / `series.json` / `trace_<站>.json`。

---

## 实测数字（2026-10-28，同场景同需求表，11 000 s / 40 000 人 / 20 站）

| 指标 | 运营侧 `yyf` | 乘客侧 `test01` | 合并后前端显示 |
|---|---|---|---|
| 完成出站 | 36 559 | 36 345 | **36 345**（乘客侧） |
| 弃乘 / 未完成 | 2 345 / 1 096 | 2 682 / 973 | **2 682 / 973**（乘客侧） |
| 平均候车 | 106.12 s | 118.99 s | **118.99 s**（乘客侧） |
| 平均行程 | 1 009.53 s | 974.92 s | **974.92 s**（乘客侧） |
| 事件总数 | 293 507 | 427 691 | **427 691**（乘客侧） |
| 断面峰值载客 | 473 | — | **473**（运营侧补入） |
| 墙钟 | 4.2 s | 4.3 s | 两侧合计约 10 s（含合并） |

**口径必须一起看**：合并数据集的 `stats` 是**乘客侧（test01）**口径，`peakOnboard` / `trainCount` 补自 yyf；
运营侧完整统计在 `dataset.meta.composition.operationsSideStats`，界面「引擎」视图有并排对拍表。
yyf 内核 CLI 的默认定员是 **600 人**，主机固定 **2000 人**；两组数字分别记在 `02_backend_yyf/README.md` 与
`00_文档/07`，不要混用。

---

## 线路拓扑可改（增删车站）

站数**运行期可配**（2..64，默认 20），三条路都通：

- **界面**：⑰「列车与线路导入」→「线路拓扑」→ 填站数 →「应用并重跑」（主机据此重建 `WuDRConfig`）；
- **后端**：`02_backend_yyf\config\*.conf` 的 `line.station.count`；
- **A/B**：`03_frontend\tools\build_baseline.bat` 用旧主机跑同一需求表。

⚠️ 内核校验要求**首末站必须是端头站**（`level=0`）且折返站要有折返线，否则 `exit 1`（不会静默降级）。
仍然是**单线模型**：站间时分/站停是线路级常量。

⚠️ **双后端下的站数**：只有 yyf 支持运行期 2..64 站；test01 的 `LINE_STATION_COUNT` 是编译期常量 20。
所以站数 ≠20 时，本次运行会**只跑运营侧**，合并状态标 `ops-only` 并给出原因（见 `00_文档/09`）。

---

## 文档导航

| 我想… | 看这个 |
|---|---|
| **第一次上手：怎么跑、每个功能怎么用、运行逻辑** | [使用说明与运行逻辑.md](使用说明与运行逻辑.md) |
| **双后端怎么分工、怎么合并、哪些场景会降级** | [00_文档/09_双后端对齐与合并口径.md](00_文档/09_双后端对齐与合并口径.md) |
| **报告与导出为什么改、报告字段/API/基线怎么算** | [00_文档/11_报告与导出_实现说明.md](00_文档/11_报告与导出_实现说明.md) |
| **搞清楚整套系统怎么跑、前后端文件怎么对应** | [00_文档/01_前端运行逻辑与前后端文件关系说明.md](00_文档/01_前端运行逻辑与前后端文件关系说明.md) |
| **按契约改后端：前端发什么、期望收什么** | [00_文档/04_前端调用协议与接口规范.md](00_文档/04_前端调用协议与接口规范.md) |
| **yyf 和 test01 的历史关系、上一轮兼容面** | [00_文档/06_yyf新后端审阅_与test01关系及前端兼容面.md](00_文档/06_yyf新后端审阅_与test01关系及前端兼容面.md) |
| **上一轮"yyf 替代 WuDR"怎么落地（历史）** | [00_文档/07_yyf对齐实施记录.md](00_文档/07_yyf对齐实施记录.md) |
| yyf 怎么编、怎么跑、配置怎么写 | [02_backend_yyf/README.md](02_backend_yyf/README.md) |
| 前端每个视图看什么、怎么用 | [03_frontend/前端功能全览与使用方式.md](03_frontend/前端功能全览与使用方式.md) |
| 上一代（WuDR）是怎么换的（历史） | [00_文档/05_WuDR新后端_分析与完全切换方案.md](00_文档/05_WuDR新后端_分析与完全切换方案.md) |
| 界面口径、能力边界、速度比怎么算 | [03_frontend/docs/界面口径与能力边界.md](03_frontend/docs/界面口径与能力边界.md) |

---

## 四条红线

1. **两个后端并列在役，各管一半**：`01_backend_test01`（乘客侧，负责人 A，只读）与
   `02_backend_yyf`（运营侧，负责人 B）。任何一侧的新能力只进自己的树；
   `WuDR` 及 `01_backend_test01` 的 LineStation 派生版已在 `_archive\` 归档，**不要搬回来当在役用**。
2. **两个后端的 include 树绝不能进同一个翻译单元**：同名 header guard 会让第二个头被静默跳过。
   乘客侧主机只编 `-I 01_backend_test01\include`，运营侧主机只编 `-I 02_backend_yyf\include`。
3. **回放不做插值**：位置一律来自引擎导出的采样点；要更细就调小 `--trace-step` 重新导出。
4. **路径保持 ASCII**：中文路径会让引擎把 ASCII JSON 写成非法 UTF-8（GBK/UTF-8 混写），
   导致**前端所有视图一起空白**。中文只出现在文档名、界面文案与 `doc.meta.name` 里。

---

## 新版界面 ORBIT（2026-10-29）

- 入口：`http://127.0.0.1:5010/`（新版 ORBIT）；旧界面 `http://127.0.0.1:5010/legacy/` 保留，供 A/B 对照
- 架构：3 块板（运行 / 推演 / 数据）× 10 个透镜；每屏 100dvh、页面零纵向滚动；首页 KPI 带 + 通铺 hero + 2 张证据。
- 文件：`03_frontend/web/next/`（零构建、无 CDN）；路由在 `03_frontend/server/app.py` 的 `/`（新版）与 `/legacy/`（旧版）。
- 设计与决策记录：[03_frontend/前端新架构_ORBIT.md](03_frontend/前端新架构_ORBIT.md)
- 截图：`03_frontend/docs_shots_orbit/`（14 张 + 联系表）