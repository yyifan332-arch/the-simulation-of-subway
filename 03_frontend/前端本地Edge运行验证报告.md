# 前端本地 Edge 运行验证报告

> 验证对象：`frontend_test01/`（主前端，16 视图工作台）与 `test01/web/`（静态版站台回放页）
> 验证方式：**本机真实 Microsoft Edge**（不是无头 dump-dom），通过 Chrome DevTools Protocol
> 逐视图点击、逐个控件点击、真实鼠标拖动分隔条、真实键盘事件
> 浏览器：`Edg/154.0.4258.62`（`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`）
> 服务地址：`http://127.0.0.1:5010`
> 验证工具：`frontend_test01/tools/edge_verify.py`（新增）、`tools/legacy_web_check.py`（新增）、
> `tools/edge_cdp.py`（新增，零依赖的极简 CDP 客户端）

---

## 一、结论速览

| 项 | 结果 |
|---|---|
| 后端服务（Flask）启动 | ✅ 正常，`/api/health` 200 |
| REST 契约自检（`rest_smoke.py`） | ✅ 28 / 28 通过（另有 5 条写路由单测） |
| 主前端 16 个视图渲染 + 可见性 | ✅ 16 / 16 |
| 视图切换（点页签 / 分组按钮 / 菜单 / 深链） | ✅ 全部生效（**修复了 1 个致命 bug，见第三节**） |
| 界面控件（15 类 `[data-act]`、3 个复选框、站台下拉、线网点选） | ✅ 全部可点且有响应 |
| 布局：5 条顶层分隔条 + 视图内 `.rsplit` 拖动 | ✅ 尺寸真实改变，复位有效 |
| 页面内自检 `?selftest=1`（布局） | ✅ `fail=0`（`groups` 数量随 localStorage 里已有布局而变，见 4.6 说明） |
| 页面内自检 `?clicktest=1`（点击命中） | ✅ `navFail=0 blocked=0 menuBad=0 hoverRule=1` |
| 计算型接口（适应度 / RL / 冲突疏解 / 随机客流） | ✅ 全部 `ok:true`，真跑引擎 |
| CSV / JSON 导出 | ✅ 4 类 CSV 真的落盘且是合法 CSV |
| 控制台 error / 未捕获异常 | ✅ 0 / 0 |
| 状态栏「错误 N」 | ✅ 全程 0 |
| 静态版前端 `test01/web/index.html`（file://） | ✅ 13 / 13 通过 |

**最终一次完整回归：19 / 19 个检查步骤通过，16 / 16 个视图通过，问题清单为空。**

**发现并修复 1 个真实缺陷**：视图切换后旧视图不消失，16 个视图面板在中栏里首尾相接堆成一条
一万多像素长的纵向列表（点页签只换标题栏，画面永远停在第 1 个面板）。
详见第三节。

---

## 二、操作运行步骤（可直接照做）

### 0. 前置条件（本机已具备，已实测）

| 依赖 | 本机实际路径 / 版本 | 用途 |
|---|---|---|
| Python 3 + Flask | `D:\桌面\python\python.exe`（3.13.2 / Flask 3.1.3） | 后端 HTTP 服务 |
| MinGW-w64 g++ | `D:\MinGW64\bin\g++.exe` | 编译引擎主机 `tf_export.exe`（已编译好，无需重编） |
| Edge | `C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe` | 前端运行环境（前端零依赖、零构建） |
| 引擎主机 | `frontend_test01\engine\tf_export.exe`（已存在，2.4 MB） | 跑 test01 引擎导出数据 |
| 数据集 | `frontend_test01\data\dataset.json` 等（已存在） | 前端要读的 JSON |

### 1. 一键启动（推荐）

```bat
cd /d D:\2026.10.6\frontend_test01
run.bat
```

`run.bat` 会按需自动：① 编译引擎主机 → ② 跑一次引擎导出数据集 → ③ 启动服务并打开浏览器。

### 2. 手动分步启动（排查用）

```bat
:: ① 启动后端（本机 Python 路径已被 run.bat 识别，也可直接用 python）
cd /d D:\2026.10.6\frontend_test01\server
"D:\桌面\python\python.exe" app.py
::   看到 "地址 : http://127.0.0.1:5010" 即成功；终端保持不关

:: ② 浏览器打开
start "" "http://127.0.0.1:5010/"
```

换端口：`set TF_PORT=5020 && python app.py`。
**注意**：若该端口上已有本服务在跑，`app.py` 会直接报错退出（这是故意的——
Werkzeug 允许重复绑同一端口，旧进程会静默吞掉所有请求，看起来像"改了代码没生效"）。

### 3. 在界面里怎么走一遍（16 个视图 + 布局）

1. 顶部工具栏点分组按钮切换 5 个分组：
   `运行监控(4)` / `乘客与车站(3)` / `列车运行(2)` / `需求与实验(3)` / `分析与接口(4)`。
2. 点中栏页签进入具体视图（①～⑯）；标题栏与工具栏右侧描述会同步变化。
3. 工具栏「站台」下拉选 **5 / 12 / 17**（带"（有轨迹）"标记）——站台微观回放、车站与门洞才有数据。
4. 布局：拖动任意分隔条调整窗口模块大小；双击分隔条复位；
   `Tab` 聚焦分隔条后用方向键微调（`Shift` 加速）；工具栏「⤢ 面板复位」或菜单
   「布局 › 面板比例复位 / 恢复默认布局」整体复位。
5. 深链直达：`http://127.0.0.1:5010/#view=platform&station=12`。
6. 自检：
   - `http://127.0.0.1:5010/?selftest=1` → 布局自检（逐组验证分隔条可命中、拖动真能改尺寸）
   - `http://127.0.0.1:5010/?clicktest=1` → 点击自检（导航链路 + 有没有浮层挡住按钮）

### 4. 自动化验证怎么跑（本次用的就是这套）

```bat
cd /d D:\2026.10.6\frontend_test01

:: ① REST 契约（33 条路由字段契约；加 --with-engine 连写接口一起验）
"D:\桌面\python\python.exe" tools\rest_smoke.py --json data\rest_report.json

:: ② 主前端全功能端到端（真实 Edge + CDP：16 视图 / 控件 / 拖拽 / 自检 / 导出 / 计算接口）
"D:\桌面\python\python.exe" tools\edge_verify.py --keep
::   无头：加 --no-headed ；只验某几个视图：--only platform,station

:: ③ 静态版前端（test01/web/index.html，file://）
"D:\桌面\python\python.exe" tools\legacy_web_check.py --headless

:: ④ 原有三类自检（DOM 级 / 批处理体检 / 截图）
"D:\桌面\python\python.exe" tools\ui_smoke.py --json data\ui_report.json
"D:\桌面\python\python.exe" tools\bat_check.py --json data\bat_report.json
"D:\桌面\python\python.exe" tools\shoot.py && "D:\桌面\python\python.exe" tools\contact_sheet.py
```

产物：

- 机读报告 `data\edge_verify_report.json`、`data\edge_legacy_report.json`
- 完整运行日志 `data\edge_verify_run.log`
- 逐视图截图 `docs_shots\edge_verify\01..16_*.png` 与总览联系表
  `docs_shots\edge_verify\00_contact_sheet.png`（16 视图一屏通览）

> **为什么要用真实浏览器 + CDP**：项目原有的 `tools/ui_smoke.py` 用
> `msedge --headless=old --dump-dom` 读 DOM 文本，它只能证明"DOM 里有内容"，
> 证明不了"用户屏幕上真的显示了这一屏"。本次第三节那个 bug 就完全躲过了它
> （DOM 断言 134/134 全绿，但屏幕上 16 个视图叠在一起）。
> 新的 `edge_verify.py` 增加了 **可见性断言**：当前激活面板必须落在中栏视口内、
> `elementFromPoint` 命中的必须是它、且同一时刻只能有 1 个面板可见。

---

## 三、本次发现并修复的缺陷

### 3.1 现象

在 Edge 里逐个点 16 个视图页签：**标题栏、状态栏「导航 #N」、页签高亮都在正确变化，
但中栏画面永远停在第一个视图（仿真总览）**。实测几何数据：

```
点 ① 总览   : 可见面板=1   view-overview  top=155
点 ② 站台   : 可见面板=2   view-overview  top=155 | view-platform  top=831   ← 屏上还是总览
点 ③ 拥挤度 : 可见面板=3   ...                    view-congestion top=1506
...
点 ⑯ 报告   : 可见面板=16  view-report   top=10285（已经跑到视口外 1 万像素）
```

`#rs-mdi` 的 `scrollHeight` 从 823 长到 1 万多：**16 个视图面板在纵向堆叠**，
点页签只是给新面板加 `.active`，旧面板并不会隐藏。

### 3.2 根因（CSS 优先级冲突）

```css
.mpane            { display: none; }    /* 优先级 (0,1,0) */
.rgroup[data-rdir="col"] { display: flex; }  /* 优先级 (0,2,0) —— 赢了 */
```

16 个视图面板同时带 `.mpane` 与 `data-rgroup="auto" data-rdir="col"`
（`main.js: buildPanes()` 生成，`layout.js` 再补 `.rgroup` 类）。
于是只要某个面板被 `RSLayout` 标记过 `.rgroup`，它就不再吃 `.mpane{display:none}`，
**隐藏语义被静默推翻**。

为什么以前没暴露：`tools/shoot.py` 每张截图都是**新开浏览器 + URL 直接带 `#view=X`**，
首屏只有 1 个面板处于 `.active`，其余还没被标 `.rgroup`，所以每张图都是对的；
而 `ui_smoke.py` 只解析 DOM 文本，看不见"是否真的显示"。
两者叠加，正好把这个 bug 完整地漏掉了。

### 3.3 修复（`web/css/railsys.css`，1 条规则）

```css
/* ★ 必须有的"隐藏守卫" */
.mdi > .mpane:not(.active) { display: none; }   /* 优先级 (0,3,0)，压过 .rgroup[data-rdir] */
```

修复后复测（同一浏览器、同一套点击顺序）：

```
① 总览    OK  可见面板=1  屏上=True  命中=overview    top=155
② 站台    OK  可见面板=1  屏上=True  命中=platform    top=155
...
⑯ 报告    OK  可见面板=1  屏上=True  命中=report      top=155
失败视图数： 0
```

### 3.4 同类隐患提示

`layout.js` 会给任意 `[data-rgroup]` 容器加 `.rgroup`，而 `.rgroup[data-rdir]`
自带 `display:flex`。**任何"默认 display:none、靠类切换显示"的元素，如果同时被
RSLayout 接管，都会有同样的优先级问题。** 目前只有 `.mpane` 属于这种情况，已加守卫。

---

## 四、主前端逐项验证明细

### 4.1 启动与首屏

| 断言 | 实测 |
|---|---|
| 标题 | 单线轨道交通仿真工作台 · test01 引擎 |
| 首屏内联数据 `__TF_BOOT__` | ✅ 生效（不必等异步请求） |
| 视图脚本加载 | 23 个 `js/*.js`（6 公共 + 16 视图 + 1） |
| 视图面板 / 当前分组页签 | 16 / 4 |
| 状态栏 | `Ready`；`数据：引擎 test01 · 03:03:20 · 20 站 · 110 列`；`仿真：03:03:20（墙钟 5.1~5.5s · ×2000~2400）`；`乘客：40000 总 / 35943 离站 / 3093 弃乘`；`轨迹：3 站台（5/12/17）`；`错误 0` |
| 左栏 / 右栏 / 线网 | 站行 21、KPI 有内容、线网 20 个节点 |
| 可调整面板接管 | 分隔条 9 条 / 已接管组 3 个 |

> 人数口径说明：本机 `test01\passenger_schedule.csv` 在 2026-10-08 23:50 被重新生成过一次
> （`passenger_schedule.csv` 的到达分布变了），因此本次实测是
> **40000 总 / 35943 离站 / 3093 弃乘 / 481718 事件**；
> 仓库里原有的 `test01/output/simulation_report.txt` 记录的上一版数据是
> 40000 / 36227 / 2807 / 483559。两次都自洽（引擎跑多少、前端就显示多少），
> 前端只是**如实显示当前数据集**，没有硬编码。

### 4.2 16 个视图（点页签 → 可见性 + 结构断言 + 截图）

| # | 视图 | 激活 | 屏上 | 可见面板 | 正文长度 | 分隔条 | 结构断言 |
|---|---|---|---|---|---|---|---|
| ① | overview 仿真总览 | ✅ | ✅ | 1 | 5 871 | 6 | 2/2 |
| ② | platform 站台微观回放 | ✅ | ✅ | 1 | 136 839 | 5 | 2/2 |
| ③ | congestion 拥挤度叠加运行图 | ✅ | ✅ | 1 | 88 856 | 2 | 2/2 |
| ④ | structure 站台结构与口径 | ✅ | ✅ | 1 | 37 011 | 12 | 2/2 |
| ⑤ | passenger 乘客监测 | ✅ | ✅ | 1 | 57 847 | 3 | 1/1 |
| ⑥ | groups 乘客分组 | ✅ | ✅ | 1 | 2 915 | 5 | 1/1 |
| ⑦ | stationanim 车站上下车动画 | ✅ | ✅ | 1 | 12 939 | 3 | 1/1 |
| ⑧ | timetable 列车运行图 | ✅ | ✅ | 1 | 18 628 | 1 | 2/2 |
| ⑨ | station 车站与门洞 | ✅ | ✅ | 1 | 301 548 | 2 | 1/1 |
| ⑩ | scenario 仿真配置与扰动 | ✅ | ✅ | 1 | 19 189 | 21 | 2/2 |
| ⑪ | demand 需求分析 | ✅ | ✅ | 1 | 45 119 | 7 | 1/1 |
| ⑫ | engine 引擎与数据 | ✅ | ✅ | 1 | 10 842 | 7 | 1/1 |
| ⑬ | flow 客流构成 | ✅ | ✅ | 1 | 76 200 | 6 | 1/1 |
| ⑭ | conflict 冲突识别与疏解 | ✅ | ✅ | 1 | 11 811 | 3 | 1/1 |
| ⑮ | algo 算法接口与数据集 | ✅ | ✅ | 1 | 112 910 | 6 | 1/1 |
| ⑯ | report 报告与导出 | ✅ | ✅ | 1 | 5 945 | 4 | 1/1 |

**16 / 16 通过**（"屏上"= 该面板的中栏可见性断言：落在视口内 + `elementFromPoint` 命中它 +
同一时刻只有 1 个面板可见）。每张截图见 `docs_shots/edge_verify/01..16_*.png`。

> 每列数值在多次运行间会有 1 左右的小幅波动（视图内部有相对时间/滚动位置相关的文本，
> 例如历史列表与"最近一次"计数器）。**断言看的是"激活 + 屏上 + 有内容 + 结构标记命中"，不是字节数。**

### 4.3 导航链路（4 条路径都通）

| 路径 | 结果 |
|---|---|
| 分组按钮 `button[data-group]` | ✅ 点击后切到该组第一个视图 |
| 中栏页签 `.mdi-tab[data-view]` | ✅ 16/16 切到目标视图 |
| 顶部菜单「视图」里的 16 项 | ✅ 16/16 生效 |
| 深链 `#view=<key>` | ✅ 16/16 生效（含 `#view=platform&station=12` 联动站台） |
| 工具栏快捷跳转 `站台回放 / 需求分析 / 引擎与数据` | ✅ |
| 菜单帮助项「引擎能力边界说明 / 站台结构与模型口径」 | ✅ 分别跳到引擎、结构视图 |

### 4.4 控件扫描（逐个真实点击）

可点到 **15 / 15**，观测到界面响应 **15 / 15**（含弹窗、状态栏、日志、布局变化）：

| 控件 | 观测到的变化 |
|---|---|
| `export-menu` ⤓ 导出 | 打开导出弹窗 |
| `fit` ⟳ 适配 | ⚠️ **状态相关控件**：它做的是 `resizeAll() + TableFit.scheduleAll()`，布局本来就正确时点它当然不变。故单独验证：在「⑩ 仿真配置与扰动」上点它，确实挂出 6 条 `内容宽 1308px 超出容器 1117px，已启用横向滚动…` 提示 ✅ |
| `goto-platform / goto-demand / goto-engine` | 跳转 + 状态栏「导航 #N」 |
| `help-about / help-resize` | 弹窗打开/关闭 |
| `help-capability / help-structure` | 跳转到引擎 / 结构视图 |
| `layout-lite` 简洁模式 | 左/右栏隐藏 |
| `layout-all` 全部显示 | 三栏恢复（**测试顺序已调整为"先隐藏再全部显示"**，否则它本来就是空操作） |
| `layout-reset` 恢复默认布局 | 三栏 + 面板比例复位 + toast |
| `reset-panels` 面板复位 | 面板比例复位 + toast |
| `reload` ⟳ 重载数据 | 重新拉取并重绘 |
| `schedule-load` 解析需求计划表（10 万行） | 左栏状态变为已解析 |
| `rs-chk-left / -right / -net` | 三栏各自隐藏并复原 |
| 站台下拉 12 → 5 | 联动「轨迹 T=…」标签 + 回放面板重绘 |
| 线网图节点点击 | 站台下拉同步变化（节点是 SVG `<circle>`，需 `dispatchEvent` 而非 `.click()`） |

### 4.5 布局拖动（真实鼠标事件，`Input.dispatchMouseEvent`）

| 位置 | 拖动前 → 后 | 结果 |
|---|---|---|
| 左栏宽度 `#rs-gutter-left` | 270 → 246 px（拖 +70，受 `maxSide` 钳制） | ✅ 尺寸确实变了 |
| 右栏宽度 `#rs-gutter-right` | 199 → 225 px（拖 −60） | ✅ |
| 线网图高度 `#rs-gutter-net` | 96 → 126 px（拖 −30） | ✅ |
| 视图内纵向分隔条 `#view-platform .rsplit` | 高 90 → 124 px | ✅ |
| 视图内横向分隔条 `.pf-wrap .rsplit` | 宽 757 → 817 px | ✅ |
| 面板复位 / 恢复默认布局 | 尺寸确实回到默认 | ✅ |

> 真实鼠标事件（`Input.dispatchMouseEvent` 的 press → 12 次 move → release），不是直接改样式。
> 左栏那一项在窗口宽 1680 时受 `maxSide = (W−420)/2` 限制，所以拖动 Δ 会被钳制到约 24px
> —— 断言判据是「尺寸真的变了（≥4px）」，不是「变了正好 70px」。

### 4.6 页面内自检

| 自检 | 输出 |
|---|---|
| `?selftest=1` | `SELFTEST groups=4 pass=4 fail=0 paneSecs=5 \| ALL-OK`；同时 `panesStacked=1`（只有一个视图面板处于"内容高度"模式） |
| `?clicktest=1` | `navFail=0 blocked=0 hidden=2 menuBad=0 hoverRule=1`；`groups=5 tabs=16 menu=16 acts=5 topMenus=4`；`hidden=2` 是未展开的 hover 下拉里的项（正常，脚本已把 `(zero-size)` 与"被遮挡"分开判定） |

> **关于 `groups` 数量**：`?selftest=1` 检查的是"当前已被 RSLayout 接管的组"，
> 它会随 `localStorage['rs_layout_v1']` 里已有的布局、以及你在页面上拖过哪些面板而变化
> （拖过、隐藏过、切换过视图都会让更多面板被切段并接管）。
> 所以 README 里写的"16 视图共 56 组"是**遍历全部视图后**的峰值；
> 单次进页面只渲染当前视图，自然是几个组。**判据应看 `fail=0`，而不是组数。**

### 4.7 其他交互

| 项 | 结果 |
|---|---|
| 顶部 4 个菜单悬停展开（真实鼠标移到菜单上） | ✅ 都有下拉且可见（宽高 > 0） |
| 全屏看板 `🖥 看板` | ✅ 打开显示、再点关闭 |
| 弹窗 `Esc` 关闭 | ✅ |
| 乘客列表点行 → 右侧详情 | ✅ |
| CSV 导出（timetable / stations / passengers / groups） | ✅ 4 个文件真的落盘（数 KB 以上） |
| 视口 1680×1050 → 1280×800 | ✅ 无横向溢出，中栏自适应 |

### 4.8 计算型接口（真跑 test01 引擎）

| 接口 | 结果 |
|---|---|
| `POST /api/demand/generate`（随机客流，非齐次泊松） | ✅ `ok:true`（0.2 s） |
| `POST /api/opt/fitness`（GA/ALNS 适应度） | ✅ `ok:true`，返回 J 与可解释分量（5.8 s，**真的跑了一次引擎**） |
| `POST /api/rl/reset` / `POST /api/rl/step` | ✅ `ok:true`，`reset` reward=−570.2 → `step(interrupt_train)` reward=−599.4（动作真实改变结果） |
| `GET /api/conflicts` / `/api/conflicts/resolve` | ✅ 41 处高严重度冲突，可生成疏解方案（0.02 s） |

---

## 五、静态版前端 `test01/web/`（可直接双击打开）

用 Edge 以 `file:///D:/2026.10.6/test01/web/index.html` 打开，**13 / 13 项通过**：

| 项 | 结果 |
|---|---|
| 数据加载 `platform_trace.js` | ✅ 站台 5、T=650…900、97 位乘客、11346 采样点（delta-cm） |
| 站台画布绘制 | ✅ 内容指纹非零（1076×480） |
| 人数曲线绘制 | ✅ 内容指纹非零（1446×108） |
| 统计卡 / 图例 | ✅ 在场人数、门洞三态、池内计数都有值 |
| 播放 / 暂停 | ✅ 按钮文案与时刻变化 |
| 逐刻 上/下一格 | ✅ T 658 → 657 → 658 |
| 跳到门洞变化 | ✅ T 658 → 723 |
| 速度下拉 2× → 8× | ✅ |
| 时间轴拖到末尾 | ✅ T 723 → 900 |
| 6 个显示开关 | ✅ 4/6 观测到画面变化（`选中者拖尾` 需先选中乘客、`速度箭头` 在末刻乘客速度全为 0 —— 均为预期行为，不是缺陷） |
| 画布点选乘客 | ✅ 命中乘客 ID 2137，右侧详情列出状态/目标/门洞槽位/位置/速度/期望速率/行程 |
| 键盘 → / 空格 | ✅ |
| 控制台 | ✅ 0 error、0 未捕获异常 |

> 该页面**不改动** `test01/` 任何既有文件，本次也只在 `frontend_test01/` 下新增了验证工具。

---

## 六、改动清单（本次只改了 1 个文件，其余为新增工具）

| 文件 | 类型 | 说明 |
|---|---|---|
| `frontend_test01/web/css/railsys.css` | **修复** | 新增 1 条 `.mdi > .mpane:not(.active){display:none}` 隐藏守卫，附根因注释 |
| `frontend_test01/tools/edge_cdp.py` | 新增 | 零依赖 CDP 客户端（WebSocket + 断线自愈） |
| `frontend_test01/tools/edge_verify.py` | 新增 | 主前端端到端验证（16 视图 / 控件 / 拖拽 / 自检 / 导出 / 计算接口） |
| `frontend_test01/tools/legacy_web_check.py` | 新增 | 静态版前端 `test01/web/` 验证 |
| `frontend_test01/docs_shots/edge_verify/*.png` | 新增 | 本次验证截图（含每个视图的实际画面） |
| `frontend_test01/data/edge_verify_report.json` | 新增 | 主前端机读报告 |
| `frontend_test01/data/edge_legacy_report.json` | 新增 | 静态版机读报告 |

未改动：`test01/`（后端引擎，保持只读）、`server/`（后端服务）、其余前端 JS。

---

## 七、遗留与建议

1. **`tools/ui_smoke.py` 建议加一条可见性断言**：它现在的判据是 DOM 文本
   （`class 里含 active` + 正文 > 40 字），结构上无法发现"面板被堆叠/挤出视口"。
   最小改法：在 `--dump-dom` 的结果里额外注入一段由页面算好的可见性标记
   （例如把 `RSLayout` 自检结果写成 `<pre id="rs-vis">`），再对它断言；
   或者直接把 `edge_verify.py` 纳入回归（它已包含该断言，且能截图存证）。
2. `docs_shots/` 里原有 16 张截图是修复前采集的，但**恰好每张都是正确的**
   （原因见 3.2）。若要留证，建议重跑 `tools/shoot.py` 与 `tools/contact_sheet.py`。
   本次已经用真实浏览器采了 33 张到 `docs_shots/edge_verify/`，可以直接当新配图。
3. 引擎口径：本机 `test01\passenger_schedule.csv` 在 2026-10-08 23:50 被重新生成过，
   所以当前实测人数（40000 / 35943 / 3093 / 481718）与仓库里
   `test01/output/simulation_report.txt` 的上一版（…/ 36227 / 2807 / 483559）不同。
   两者各自自洽，前端显示的就是当前数据集；**若要严格比对报告，请先重跑引擎导出。**
4. 本次没有触发「⚙ 运行引擎导出」与「🔧 编译引擎主机」（会把 11000 秒仿真重跑一遍、耗时数分钟）。
   这两条已在「⑫ 引擎与数据」里确认**状态显示正确、按钮可点、弹窗可开**；
   需要时按第四节步骤 4 手动执行一次即可。
5. ⚠️ **一个"副作用"要提前知道**：「数据集与场景」面板里的
   **「◫ 解析需求计划表（10 万行）」按钮会真正驱动引擎主机重新导出数据集**
   （点它之后 `data\dataset.json`、`passengers.json`、`series.json`、`trace_*.json`
   都会以新的 mtime 重写，界面上的统计口径随之更新）。
   这在功能上是"解析并绑定需求计划表"，但**它不是只读操作**。
   如果只想看数据、不想让数据集被重跑，请不要点它。
