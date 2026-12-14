<!-- ppt-master-schema: design-spec/v1 -->
# Rail Simulation Midterm - Design Spec

## I. Project Information

| Item | Value |
| --- | --- |
| Project Name | 城轨客流—车流超实时推演与冲突疏解平台 |
| Canvas Format | PPT 16:9 (1280×720) |
| Page Count | 13 |
| Primary Language | zh-CN |
| Target Audience | 大创中期评审专家，了解轨道交通、离散事件仿真和智能调度，重点关注真实完成度、技术指标与后续路线 |
| Communication Intent | 先报告当前可运行成果与实测指标，再说明复杂运营和不确定性能力边界，最后论证下一阶段继续投入的技术路线 |
| Desired Audience Outcome | 评审专家能够确认项目已形成可运行闭环原型，理解其核心创新与真实边界，并认可下一阶段的强耦合和复杂交路计划 |
| Core Message / Ask / Action | 中期已交付一个能跑、能看、能调的轨道交通仿真平台原型，下一阶段将从双源并行原型升级为统一耦合、可优化的运营实验平台 |
| Delivery Context | 现场讲述 5 分钟，使用 3 段真实前端操作录屏作为动态证据，并预留答辩切换余量 |
| Artifact Afterlife | 用于中期评审、项目归档和后续答辩复用；备用页保留性能口径、能力矩阵、接口和团队分工 |
| Reading Mode | presentation |
| Content Strategy | Balanced: preserve all sourced facts and limitations, but restructure the original proposal into a conclusion-first five-minute evidence chain |
| Design Style | 论文式浅色学术版式，以深色 ORBIT 系统截图作为证据面板；吸收参考模板的页面层级、宽松留白与章节式信息安排 |
| AI Image Acquisition Path | Not applicable — all visual evidence comes from the working system |
| Generation Mode | continuous |
| Spec Refinement | disabled |
| Speaker Notes | enabled — final Stage-2 recommendation for presenter-led delivery |
| Custom Animations | disabled — dynamic evidence is carried by embedded videos; no slide-object animation requested |
| Narration Audio | disabled — live presenter |
| Created Date | 2026-10-29 |

## II. Canvas Specification

| Property | Value |
| --- | --- |
| Format | PPT 16:9 |
| Dimensions | 1280 × 720 |
| viewBox | `0 0 1280 720` |
| Margins | 64 px left/right, 48 px top, 40 px bottom |
| Content Area | `64, 48` to `1216, 656`; footer and page index occupy `y=668..704` |

## III. Visual Theme

### Theme Style

- **Mode**: custom
- **Mode References**: pyramid
- **Mode Behavior**: State the page conclusion in the title, support it immediately with one dominant proof, then place limitations or next actions in a subordinate band; the sequence moves from delivered result to technical evidence, demonstrated use, maturity boundary, and next-stage action.
- **Visual style**: custom
- **Visual style references**: data-journalism, dark-tech
- **Visual style behavior**: Use a light publication field with a rigorous grid, dark navy typography, hairline rules, and generous top and side margins; insert the working system as high-contrast dark evidence plates, with muted blue and teal accents reserved for findings and state changes, avoiding ornamental cards, decorative glows, and generic dashboard wallpaper.
- **Theme**: Academic evidence dossier — light pages carry the argument, while the live system appears as dark evidence plates
- **Tone**: Calm, academic, technical, evidence-first, candid about unfinished scope

### Color Scheme

| Role | HEX | Purpose |
| --- | --- | --- |
| Background | #F5F7FA | Main presentation paper field |
| Secondary background | #E7EDF4 | Evidence bands, table headers, and quiet panels |
| Primary | #1E3453 | Headlines and key labels |
| Accent | #2E6697 | Current path, focus, and primary metric |
| Secondary accent | #2B8779 | Verified, implemented, and healthy states |
| Body text | #1E3453 | Body copy on light fields |
| Secondary text | #64758A | Captions, methodology, and footnotes |
| Divider | #C9D3DF | Hairlines and frame boundaries |
| Warning | #B8781B | Partial implementation and cautions |
| Danger | #B44854 | Conflicts and unresolved risks |

## IV. Typography System

### Font Plan

| Role | Character (Reference) | Primary | English if non-English | Fallback tail |
| --- | --- | --- | --- | --- |
| Title | Clean geometric sans with technical authority | Microsoft YaHei | Segoe UI | sans-serif |
| Body | Neutral readable sans for projected detail | Microsoft YaHei | Segoe UI | sans-serif |
| Data | Tabular, instrument-like numerals and codes | Consolas | Consolas | monospace |

- **Title stack**: Microsoft YaHei, Segoe UI
- **Body stack**: Microsoft YaHei, Segoe UI
- **Data stack**: Consolas, Microsoft YaHei

### Font Size Hierarchy

| Purpose | Anchor Size (px) |
| --- | ---: |
| Body | 24 |
| Title | 40 |
| Subtitle | 28 |
| Display | 52 |
| Annotation | 20 |
| Footnote | 16 |
| Data | 96 |

## V. Layout Principles

### Deck-wide Direction

- **Hierarchy direction**: Large assertion title, one dominant metric or product view, then a narrow evidence band for caveats and method notes
- **Composition tendency**: Publication-like top alignment and generous margins, with full-width evidence planes and asymmetric splits; avoid a repeated grid of equal cards
- **Cross-page continuity**: Thin navy rules, a compact page-code system, and dark evidence plates recur; page composition changes by argument role
- **Spacing posture**: Variable, with dense evidence pages alternating with one breathing demonstration page
- **Spacing anchors**: 64 px page margin, 24 px block gap, 28 px column gutter, 8 px corner radius, 38 px body leading

## VI. Icon Usage Specification

- **Primary bundled library**: tabler-outline
- **Stroke Width**: 2
- **Brand-logo library**: none

| Icon Path | Suitable Scenarios |
| --- | --- |
| tabler-outline/activity | runtime, event processing, live status |
| tabler-outline/route | line topology and operating paths |
| tabler-outline/player-play | playback and demonstration clips |
| tabler-outline/chart-line | performance and time-series evidence |
| tabler-outline/alert-triangle | conflict, partial support, and risk |
| tabler-outline/adjustments-horizontal | parameter adjustment and conflict response |
| tabler-outline/database | datasets and merged records |
| tabler-outline/network | architecture and backend topology |
| tabler-outline/clock | simulation time and replay time |
| tabler-outline/target | benchmark and >1000:1 target |
| tabler-outline/bolt | speed and event-driven execution |
| tabler-outline/layout-dashboard | ORBIT views and dashboards |
| tabler-outline/train | operations and train records |
| tabler-outline/binary-tree | event scheduling and hierarchy |
| tabler-outline/arrows-split | parallel engines and branches |
| tabler-outline/circle-check | implemented and verified states |
| tabler-outline/report-analytics | reports, API, and evaluation |

## VII. Visualization Reference List

| Page | Family | Template | Usage |
| --- | --- | --- | --- |
| P04 | chart | chart/bullet_chart | Compare measured single-side speedup against the >1000:1 target |
| P05 | table | table/feature_matrix | Expose operating-mode support across implemented, partial, and pending states |
| P09 | table | table/metric_table | Reproduce performance measurement inputs, methods, and outputs |
| P10 | table | table/feature_matrix | Provide a detailed capability-support matrix for Q&A |

## VIII. Image Resource List

| Filename | Dimensions | Ratio | Purpose | Type | Image pattern | Crop Policy | Acquire Via | Status | Reference | text_policy | page_role |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| images/15_network_focus.png | 1600×900 | 1.78 | Cover evidence showing real train stringline geometry | Screenshot | Full-bleed right-side stringline evidence with dark text field on the left | no-crop | user | Existing | Real ORBIT network focus view from the working system | none | hero_page |
| images/00_overview.png | 1600×900 | 1.78 | Prove the running dashboard and headline KPIs | Screenshot | Right-hand full-height application view with callouts anchored to real KPI areas | no-crop | user | Existing | Real ORBIT overview wall | none | local |
| images/03_platform.png | 1600×900 | 1.78 | Poster frame and fallback for the front-end tour video | Screenshot | Wide product evidence plane with one short caption rail | no-crop | user | Existing | Real ORBIT station micro replay | none | local |
| images/06_diagnose.png | 1600×900 | 1.78 | Poster frame and fallback for the conflict loop video | Screenshot | Wide diagnostic evidence plane paired with a concise closed-loop explanation | no-crop | user | Existing | Real ORBIT diagnose lens | none | local |
| images/bjtu_logo.png | 1592×348 | 4.57 | Establish university identity on the cover and content headers | Brand mark | High-resolution university lockup on light fields | no-crop | user | Existing | Re-exported at 4× resolution from the user-provided BJTU reference deck | none | local |

## IX. Content Outline

### Part 1: 中期主报告

#### Slide 01 - 城轨客流—车流超实时推演与冲突疏解平台

- **Audience move**: 仅知道题目 → 立即记住项目是一套可运行的仿真平台，并看到最强性能证据
- **Relationships**: Platform title leads into the performance hook, then the midterm context qualifies the occasion
- **Composition**: Left 42% title field, right 58% full-bleed stringline screenshot; one oversized time-conversion metric anchors the lower-left
- **Cover impact**: Hook on “11 000 秒仿真 → 5.1 秒完成” and “2 146:1”, with the real stringline view behind it
- **Title**: 城轨客流—车流超实时推演与冲突疏解平台
- **Core message**: 中期阶段已交付一个可运行、可复现、可演示的超实时仿真平台原型
- **Content**: 大创中期答辩 · 2026；项目组；11 000 秒仿真场景约 5.1 秒完成；单侧实测约 2 146:1
- **Images**: images/15_network_focus.png as the dark cover evidence panel; images/bjtu_logo.png establishes university identity above the title

#### Slide 02 - 中期阶段已形成“能跑、能看、能调”的闭环原型

- **Audience move**: 对完成度存疑 → 通过三类证据确认系统已从功能设想进入可演示阶段
- **Relationships**: Three capability pillars are parallel evidence; the shared caveat qualifies all three without dismissing them
- **Composition**: Three horizontal evidence strips on the left, large live product view on the right, caveat as a thin full-width rail
- **Title**: 中期阶段已形成“能跑、能看、能调”的闭环原型
- **Core message**: 运行规模、可视化能力和参数重跑闭环已经同时成立
- **Content**: 能跑 · 20 站 / 40 000 乘客 / 112 列车 / 427 691 事件；能看 · 3 块板 / 10 个透镜 / 3 个站台轨迹 / 33 项 REST 自检通过；能调 · 发车间隔 / 快车跳站 / 折返 / 扰动 / 冲突校核 / 重跑；边界 · 当前为双后端独立推演后按字段权威合并
- **Images**: images/00_overview.png as the live product evidence on the right

#### Slide 03 - 双引擎分侧推演与字段权威合并，构成当前可验证的一体化工作台

- **Audience move**: 认为只是两个独立程序 → 理解双引擎共享场景契约、合并规则和统一前端，并清楚当前不是强耦合
- **Relationships**: Input feeds two parallel backends, their outputs merge into a 19-key dataset, analysis and frontend consume that dataset
- **Composition**: Horizontal pipeline with two parallel engine lanes converging into a merge plane; consistency figures sit under the merge
- **Title**: 双引擎分侧推演与字段权威合并，构成当前可验证的一体化工作台
- **Core message**: 乘客侧与运营侧独立构建和推演，但通过统一契约、字段权威和差异对拍形成可解释的一体化数据面
- **Content**: 随机客流 / CSV → test01 乘客侧；线路 / 列车 / 时刻表 → yyf 运营侧；合并层输出 19 键数据集；分析层提供冲突、适应度与 RL；ORBIT 负责可视化；两侧总乘客均为 40 000，完成出站差 -0.59%，上车记录差 -0.89%

#### Slide 04 - 最小堆事件队列与条件占用时刻表，把 11 000 秒压缩到约 5 秒

- **Audience move**: 只看到加速比 → 理解性能来自事件调度和数据结构，而非缩短场景或伪造指标
- **Relationships**: Event queue feeds condition-aware timestamp allocation, then same-tick batching and state update; the measured time conversion proves the pipeline
- **Composition**: Left event pipeline as a technical line diagram; right oversized time conversion and a compact target-vs-actual bullet chart
- **Title**: 最小堆事件队列与条件占用时刻表，把 11 000 秒压缩到约 5 秒
- **Core message**: 1 秒粒度、完整客流和运营输出下，单侧墙钟速度比仍达到约 2 146:1
- **Content**: 最小堆优先队列按时间升序、同刻优先级降序；条件占用时刻表用二分定位资源变化点；同刻事件批量排空；11 000 秒仿真，5.125 秒墙钟，427 691 个事件；目标 >1 000:1；双后端完整合并约 10 秒
- **Visualization**: chart/bullet_chart; key `speedup-bullet`; actual 2 146.3×; target 1 000×; Native-ready `speedup-bullet=no`

#### Slide 05 - 运营模式与不确定性已有可运行骨架，复杂交路仍是下一阶段主战场

- **Audience move**: 把前期目标全部当作已完成 → 清楚区分当前真实支持、部分支持和待补能力
- **Relationships**: Capability rows are grouped by maturity; partial and pending items contrast with the working operational and demand features
- **Composition**: Three maturity columns carried by one feature matrix, with implemented functions on the left and gaps on the right
- **Title**: 运营模式与不确定性已有可运行骨架，复杂交路仍是下一阶段主战场
- **Core message**: 发车间隔、快车跳站、折返、随机客流和异常注入已可运行，但小交路、跨线、到发扰动与区间能力仍未完成
- **Content**: 已生效 · 2..64 站、发车间隔计划、快车 / 跳站、折返事件、非齐次泊松客流、跳站 / 疏散 / 掉线、冲突校核；部分实现 · 多编组只到定员与容量条件，站台物理门洞固定；待补 · 小交路、跨线、轻微到发扰动、区间通过能力下降、亚秒级调度
- **Visualization**: table/feature_matrix; key `capability-matrix`; Native-ready `capability-matrix=yes`

#### Slide 06 - 同一时钟驱动多视图回放：从全线态势下钻到逐乘客站台

- **Audience move**: 把前端理解为静态大屏 → 看到同一时间轴如何联动宏观态势、列车运行图和站台微观轨迹
- **Relationships**: One shared simulation clock drives a scale sequence from fleet overview to line network to station platform
- **Composition**: Large 16:9 video plane occupying 70% with a narrow scale legend and three short callouts on the right
- **Title**: 同一时钟驱动多视图回放：从全线态势下钻到逐乘客站台
- **Core message**: 前端不是静态报表，而是可播放、可下钻、可对照真实引擎产物的回放工作台
- **Content**: 全景墙 · 20 站压力与等待分布；线网 · 112 列车运行图与计划 / 实际；站台 · 12 号站 777 名乘客的连续坐标回放与门洞状态；回放可暂停、单步和倍速，但引擎本身不支持运行时暂停
- **Images**: images/03_platform.png as the poster and fallback; media/p06_frontend_tour.mp4 is a 12-second muted loop showing overview → network → platform; autoplay and loop while the slide is active

#### Slide 07 - 冲突识别不是静态报表：规则方案下发后全量重跑并复核

- **Audience move**: 认为冲突页只是阈值报警 → 理解系统能识别、生成可执行参数、真实重跑并重新校核
- **Relationships**: Conflict detection leads to rule-based scheme generation, parameter translation, full rerun, comparison, and recheck in a loop
- **Composition**: Video evidence on the left, four-node feedback loop on the right, one prominent honesty note below
- **Title**: 冲突识别不是静态报表：规则方案下发后全量重跑并复核
- **Core message**: C1–C7 约束校核与规则式疏解已经形成可执行闭环，但仍需人工确认且不是全局自动优化
- **Content**: 演示场景把发车间隔设为 100 秒，低于 120 秒最小安全间隔，触发 C1；系统建议调整为 130 秒并翻译成引擎参数；全量重跑后自动重新校核；C6 区间通过能力目前无模型，标识为未建模
- **Images**: images/06_diagnose.png as the poster and fallback; media/p07_conflict_loop.mp4 is a 12-second muted loop showing conflict → action → rerun → green status

#### Slide 08 - 中期交付已从功能清单走到闭环原型，下一阶段聚焦强耦合与复杂运营

- **Audience move**: 只记住当前成果 → 同时理解下一阶段的四个关键任务并认可项目路线
- **Relationships**: Completed capabilities lead into four next-stage gaps, then resolve into one closing target
- **Composition**: Upper half completed-versus-next-stage split; lower third carries a single closing statement and team ownership line
- **Title**: 中期交付已从功能清单走到闭环原型，下一阶段聚焦强耦合与复杂运营
- **Core message**: 下一阶段将把双源并行原型升级为统一耦合、可优化的运营实验平台
- **Content**: 已完成 · 高速内核、双源数据面、ORBIT、规则式冲突闭环；下一阶段 · 客流—车流强耦合、小交路 / 跨线 / 多编组物理布局、到发扰动 / 区间能力、GA / RL / 微调数据基准；分工 · A 列车运行内核，B 乘客行为与客流，C 接口、前端与自动化测试
- **Closing impact**: End on “从双源并行原型，走向统一耦合、可优化的运营实验平台”

### Part 2: 答辩备用页（导出后隐藏）

#### Slide 09 - 性能口径可复现：单侧墙钟约 2 146:1，双后端合并仍超过 1 000:1

- **Audience move**: 对高加速比存疑 → 能按参数、计时口径和输出量复现实测结果
- **Relationships**: Inputs and measurement method feed CPU and wall-clock outputs, which then feed the composite conclusion
- **Composition**: Compact metric table with a right-side method note and a repeatability checklist
- **Title**: 性能口径可复现：单侧墙钟约 2 146:1，双后端合并仍超过 1 000:1
- **Core message**: 速度比是实测值，分子与分母、硬件与导出负载均已明确
- **Content**: 场景 · 11 000 秒 / 20 站 / 40 000 乘客 / 112 列车；单侧墙钟 5.125 秒；单侧速度比 2 146.3×；双后端约 10 秒；输出 · 19 键数据集、乘客明细、序列、3 个站台轨迹；轨迹导出量是主要影响因素
- **Visualization**: table/metric_table; key `performance-metrics`; Native-ready `performance-metrics=yes`

#### Slide 10 - 能力支持矩阵：已生效、部分实现、待补与未建模

- **Audience move**: 需要核对具体能力 → 能快速定位每项能力的真实支持状态
- **Relationships**: Capability domains form rows while support states form a repeated status column; comments distinguish partial semantics from missing modules
- **Composition**: Full-width dense feature matrix with a compact legend and source footer
- **Title**: 能力支持矩阵：已生效、部分实现、待补与未建模
- **Core message**: 每项能力都有明确证据级别，界面与答辩口径不使用模糊的“支持”描述
- **Content**: 覆盖仿真控制、站数与拓扑、时刻表、发车间隔、快车跳站、折返、多编组、随机客流、走行异质、扰动、冲突 C1–C7、RL / Gym、数据导出；逐项标出完全支持、部分支持、待补或无模型
- **Visualization**: table/feature_matrix; key `full-capability-matrix`; Native-ready `full-capability-matrix=yes`

#### Slide 11 - 统一接口为启发式、强化学习与结构化数据生成提供入口

- **Audience move**: 担心系统只可人工操作 → 看到算法和外部工具可复用同一数据集与引擎
- **Relationships**: API families are parallel routes into the same dataset, engine, analysis, and export layer
- **Composition**: Six API groups arranged around one shared data plane, with the verified request count as a side metric
- **Title**: 统一接口为启发式、强化学习与结构化数据生成提供入口
- **Core message**: 系统已提供可调用的数据、适应度和回合式 RL 接口，但逐 tick 在线训练尚未实现
- **Content**: 数据集 · dataset / passengers / series / trace；需求 · demand generate；分析 · conflicts / resolve；优化 · fitness；RL · reset / step 与 Gym 兼容层；导出 · report / CSV / JSON；REST 自检 33/33；RL step 表示动作后重跑整场

#### Slide 12 - 团队分工与下一阶段工作包

- **Audience move**: 对项目可持续性存疑 → 看到清晰的责任边界、依赖关系和下一阶段工作包
- **Relationships**: A/B/C ownership runs in parallel while four work packages sequence from coupling foundation to evaluation
- **Composition**: Upper role strip, lower four-work-package track, one dependency rail connecting them
- **Title**: 团队分工与下一阶段工作包
- **Core message**: 中期后的重点是把引擎能力、复杂运营和算法评估收敛到同一个可验证版本
- **Content**: A · 列车运行与事件内核；B · 乘客行为、随机客流与扰动；C · 接口、前端、自动化测试与数据导出；工作包 · 强耦合事件层、复杂交路与编组、扰动与安全约束、算法基准与微调数据；协同 · 统一场景契约、统一指标口径、每次迭代保留可复现实验

#### Slide 13 - 感谢您的聆听

- **Audience move**: 完成技术与成果判断 → 以明确的结束语收束答辩，并留下项目与学校身份记忆
- **Relationships**: University identity at the top, a central acknowledgment statement, and a single subtitle form one closing composition
- **Composition**: Light field, university lockup at the top-left, and one full-width navy acknowledgment band through the center
- **Title**: 感谢您的聆听
- **Core message**: 感谢评审专家聆听，敬请批评指正
- **Closing impact**: End with “感谢您的聆听 · 敬请指正” and the project name beneath it; no page number or decorative icons
- **Content**: 感谢您的聆听 · 敬请指正；城轨客流—车流超实时推演与冲突疏解平台
- **Images**: images/bjtu_logo.png anchors university identity at the top-left

## X. Speaker Notes Requirements

- **Generation**: enabled
- **Filename**: match each SVG filename under `notes/`
- **Content**: Use the working system, current dataset, and verified capability boundary only; open each main page with its conclusion, then state one or two supporting facts; appendix notes provide Q&A-ready technical detail
- **Total duration**: 4 minutes 55 seconds including Slides 01–08 and Slide 13; Slides 09–12 are hidden appendix and excluded
- **Notes style**: Formal, concise, evidence-first Chinese presentation
- **Presentation purpose**: Secure midterm acceptance by demonstrating a working closed-loop prototype, measured performance, and a credible next-stage plan
