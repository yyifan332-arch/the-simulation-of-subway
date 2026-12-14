# 站台乘客行为网页前端展示（web/）

一个**零依赖、零构建**的静态网页，用于回放本工程**社会力模型（Social Force Model）**仿真中
**某一个站台**里的乘客行为：连续坐标地图、门洞三态、逐乘客轨迹与状态、人数曲线。

> 本目录是**新增目录**：不改动 `include/`、`src/` 下任何既有代码，也不改动既有文档。
> 前端回放的是**仿真导出的真实轨迹**（不是前端重算的模型）。

---

## 一、快速开始

### 1. 生成数据（一次性）

```bat
:: 在工程根目录执行
g++ -std=c++11 -O2 web/tools/sf_trace_export.cpp -o web/tools/sf_trace_export.exe
web\tools\sf_trace_export.exe 7 1550 1950 web/data/platform_trace.js
```

第 3 步的默认输出就是 `web/data/platform_trace.js`（本仓库已附带一份**站台 7、T=1550…1950s** 的示例数据（步长 1 tick；该窗口含两班车、可见拥挤排队与因挤不上车而弃乘的过程））。

### 2. 打开页面

**直接双击 `web/index.html`** 即可（数据以 `<script>` 形式加载，`file://` 下不会被 CORS 拦截）。

> 也可以起本地服务器：`python -m http.server 8000` 后访问 `http://localhost:8000/web/`。
> 若页面提示"未找到数据文件"，说明 `web/data/platform_trace.js` 不存在，按上面第 1 步生成后刷新即可。

---

## 二、导出工具参数（`web/tools/sf_trace_export.cpp`）

```
sf_trace_export.exe [站台ID] [起始tick] [结束tick] [输出路径] [--step N] [--json]
```

| 参数 | 默认 | 说明 |
|---|---|---|
| 站台ID | 10 | 要导出的站台（1…20） |
| 起始tick / 结束tick | 1100 / 1400 | 导出窗口（tick = 1 秒）。窗口越长数据越大 |
| 输出路径 | `web/data/platform_trace.js` | 目录需已存在 |
| `--step N` | 1 | 乘客位置每 N 刻采一次。**前端不做任何插值/平滑，按采样点原样画**，故 `--step 1`（每仿真秒一个采样点）观感最忠实；`--step 2` 体积约减半、但画面会按 2 秒一跳 |
| `--json` | 关 | 同时输出同名 `.json`（便于其他工具消费；体积约为 `.js` 减去两行注释） |

示例：

```bat
:: 导出 10 号站台 1000~1600 秒、每 2 刻采样，并同时输出 JSON
web\tools\sf_trace_export.exe 10 1000 1600 web/data/platform_trace.js --step 2 --json

:: 导出全时段（数据量大，播放仍流畅，但文件可达数 MB）
web\tools\sf_trace_export.exe 5 0 11000 web/data/platform_trace.js --step 4
```

工具只读取工程头文件与公开接口，**不修改仿真状态**；它自己驱动主循环
（`Tick` → `ProcessDueEvents` → `CheckWaitTimeout`），与 `Simulation::Run` 等价，只是不启线程。

### 数据体积参考（站台 10，278 位乘客）

| 窗口 | 采样间隔 | 文件大小 |
|---|---|---|
| 1100…1400（301 刻） | 逐刻 | **138.3 KB（本仓库附带）** |
| 650…900（251 刻） | 逐刻 | 约 68 KB |
| 650…900（251 刻） | `--step 2` | 43.9 KB |

压缩手段：坐标用**厘米整数**、位置用**增量编码**（首点绝对 + 其后相对上一采样点；
静止候车时每点仅 `0,0`），前端按前缀和还原（`meta.posEnc = "delta-cm"`）。

---

## 三、数据文件格式

数据文件是**多行**的 JS 字面量（每个顶层字段一行、每位乘客一行，便于人工抽查与版本管理／分块写入）：

```js
// 由 web/tools/sf_trace_export.cpp 生成：站台乘客行为轨迹（社会力模型 + 连续坐标地图）
window.PLATFORM_TRACE = {
"meta":{ ... },
"statusNames":{ ... },
"statusCodes":{ ... },
"map":{ ... },
"doorRuns":{ ... },
"counts":{ ... },
"passengers":[
{ 乘客1 },
{ 乘客2 },
...
]};
```

字段含义（示意；实际文件即上面那种多行 JS 字面量，键名带引号）：

```js
  meta: {
    simSeconds, totalPassengers, departed, abandoned, poolPeak, samples, passengerCount,
    units, generatedBy,
    // 站台模式与固定时间（本轮新增）：nonSF=1 表示该站台未启用社会力
    nonSF, walkToDoor, walkToExit, boardTime, alightTime
},
  statusCodes: { waiting: 2, waitingBoarding: 3, toLeaving: 13, ... },  // 关键状态码
  map: {                                         // 全部为厘米整数
    width, length, cell, doorCount, doorWidth, doorSpacing, doorFirstCenter,
    concourseDepth, doorTrainX, doorTrainArriveX, waypointOut, waypointIn,
    // **本轮新口径的判据/队列几何**：
    boardArriveRadius,        // 判据B：以门洞开口面为圆心的状态转移半径（300cm）
    queueLaneX, queueHeadGap, queueSpacing,   // 门旁垂直队列：首列距边界 0.55m、距门中心 1.35m、队内间距 0.65m
    queueColHalf, queueColHeadGap, queueMaxLen, // 判据A：列半宽 0.40m、队首前方容差 0.35m、最大槽位序号 15
    queueRowSplit, queueRowGap, // 单列最多 4 人；第 5 人起在 y 方向外移 0.80m 另起一列（最多 4 列，仍沿 x 垂直墙面后退）
    queueOrderRadius,         // 先到先排：分配 QueueSeq 的范围半径（350cm）
    core:[x0,y0,x1,y1], upStrip, downStrip,
    upSlots:[rect×8], downSlots:[rect×8], doorCentersY:[×8],
    boardTargetsUp:[[x,y]×8], boardTargetsDown:[×8],
    exitTop:[rect], exitBottom:[rect], exitTargetsUp:[[x,y]×6], exitTargetsBottom:[×6],
    entrancesTop:[[x,y]×8], entrancesBottom:[×8],
    zones:[{kind,side,door,area}×22],             // 区域（2 端厅 + 4 核心段 + 16 门洞槽位）
    walls: { ends:[seg], side0:{closed:[seg],open:[seg]}, side1:{...} }   // seg = [x0,y0,x1,y1]
  },
  doorRuns: { tick:[...], left:[...], right:[...], hadL:[...], hadR:[...] },
  //        门洞三态变化点（0=封堵 1=下客 2=上车）；hadL/hadR = 该变化点处"本次停站**该侧有下客的门数**"（0..8）。
  //        冻结期按**门**独立判定：某门本次停站确有下客 → 该门可进后还要冻结 SF_TARGET_UPDATE_DELAY=2s；无下客的门不冻结。
  counts: { pool:[...], walking:[...], queued:[...], boarding:[...], leaving:[...] },  // 逐刻人数
  //        queued   = 状态 PS_WAITING_BOARDING（**候车**：门旁队列列内 / 门洞 3m 圆内）
  //        boarding = 状态 PS_BOARDING（**上车中·已预约**：已扣该车厢容量、正走进门洞到车厢侧）
  //        walking = PS_WAITING；leaving = PS_WAITING_LEAVING
    { id, tt /*0=上车 1=离站*/, slot /*侧别*8+门序*/, ss, ds, mw, r /*半径cm*/, v0 /*期望速率cm/s*/,
      seq /*队内序号 QueueSeq：先到先排，-1=未进入目的点范围*/,
      qside /*排队侧：0=y 较小侧，1=y 较大侧，-1=未分配（两侧按当前人数均衡）*/,
      t0, t1 /*窗口内出现区间*/, st:[[tick,status],...], pos:[x,y,dx,dy,...] }
}
```

**坐标约定**：平台 x = 横向（0 = 左侧/上行侧 → 12m = 右侧/下行侧），
平台 y = 纵向（0 = 上端 → 45m = 下端，即站台长度方向）。
页面把 **屏幕 X ← 平台 y、屏幕 Y ← 平台 x**（把 45m 长的站台横过来画），因此：
顶部 = 上行侧车门走廊，底部 = 下行侧车门走廊，左端 = 站台上端进出站厅。

---

## 四、页面功能

| 区域 | 内容 |
|---|---|
| 主画布 | 连续坐标地图（核心区/两端进出站厅/16 个门洞槽位，**门洞开口宽 2.0m**）+ 墙段 + 目标点 + 乘客圆点（颜色=状态；**半透明绿 = 候车（门旁队列/3m 圆内）**，**土黄+白心点 = 上车中·已预约**） |
| 门洞着色 | 深灰=无车封堵、**橙=列车处理下车**（相对障碍，排斥上车乘客）、**绿=列车处理上车**（普通空间）。注：着色只反映门洞三态；门洞已切"上车"态但该侧走廊内仍有下车乘客时（`PedestrianPool::CorridorBusy`），运动学上**仍**按相对障碍排斥上车乘客，且**入队（可上车）不成立**（先下后上：须走进门洞到列车侧，并被 `SF_YIELD_STANDOFF=0.6m` 挡在开口外） |
| 交互 | 点击乘客看详情（状态/**是否上车中(已预约)**/**队内序号**/目标/车门槽位/位置/速度/期望速率/状态轨迹）；悬停高亮；选中者带 60s 拖尾 |
| 控制 | 播放/暂停、速度 0.25×~8×、逐刻、时间轴拖拽、**跳到门洞变化**（快速定位列车到发） |
| 开关 | 选中者拖尾、墙段、目标点、**区域 / 判据(3m圆·队列列)**（绘制 **22 个区域** + 门洞内外路径点 + **完成上车判定区（绿色虚线框：x≤1.20、y=门中心±1.25m）** + **门旁垂直队列列条带与中心线** + **门洞开口面 3m 圆**）、速度箭头、只看上车等待 |
| 右上卡片 | 当前时刻、在场人数、各状态人数、**上车中(已预约) 人数**、两侧门洞三态、**各车门负载**（上车/下车） |
| 底部曲线 | 在场 / **上车中(已预约)** / **候车(门旁队列)** / 走向车门 / 离站等待 人数曲线；绿色底纹 = 门洞开放（列车停站窗口）；点击可跳转 |
| 快捷键 | 空格 播放/暂停、←/→ 逐刻、Home/End 首尾、+/− 速度 |
| URL 参数 | `?t=1698&select=6057`：打开页面即跳到 T=1698 并选中乘客 6057（用于展示/排查某乘客轨迹）|

**可以观察到的行为**（示例数据 T=1550…1950，站台 7：上行列车 T≈1170 到站（T≈1200 离站），T≈1370 又来一班；窗口内含 **3 次"列车开出仍有人没上去"**（T=1610 3 人、T=1810 1 人、T=1920 1 人），前端顶部会闪红色横幅"因拥挤未上车 → 弃乘"，并可见这些乘客转为**走向出站口**（紫色））：

- `T<1170`：门洞封堵（深灰），乘客在各自车门旁按**垂直队列**排队（绿点＝`PS_WAITING_BOARDING`，**半透明**表示"候车中、尚未预约上车"）。
  **状态转移**在"站进队列列内"（判据A）即完成，但**预约上车（→ 状态4）仍要求门洞可进**，封堵时不可能；
  队列按**门前候车区**（门口 3.5m 内）低速站定，队内序号为**先到先排**（`QueueSeq`：首次进入门洞开口面 3.5m 圆的顺序）。
- `T≈1170`：门洞转绿（列车到站、开始上车），**先下后上**——下车乘客先从列车侧一层出现、穿过门洞走向站台，
  上车乘客被挡在开口外 0.6m；走廊清空（+冻结期）后队列内乘客**转为"上车中(已预约)"**（土黄点 + 白心点，已扣该车厢容量），
  逐个走进门洞；**到达列车侧即完成上车**（从池中移除，在场人数台阶式下降）。
打开"区域 / 判据(3m圆·队列列)"可看到 22 个区域、门洞内外路径点、**完成上车判定区（绿色虚线框：x≤1.20、y=门中心±1.25m）**、
  **门旁垂直队列列条带（浅蓝，含虚线中心线）**与**门洞开口面 3m 圆**。
- `T≈1200`：门洞转回深灰（列车离站），新的候车群重新在门前形成。


---

## 五、目录结构与自测

```
web/
├── index.html              页面骨架（无内联脚本外的依赖）
├── css/app.css             样式（深色主题）
├── js/viewer.js            纯逻辑：数据解码 / 布局 / 渲染（renderFrame、renderChart）+ 交互所需的查询函数
├── js/app.js               DOM 绑定：播放循环、面板、命中检测、事件绑定
├── data/platform_trace.js  数据（由导出工具生成；仓库附带一份示例）
├── tools/sf_trace_export.cpp  导出工具（C++11，单命令编译，不依赖工程外的东西）
├── tools/preview_png.js    无浏览器渲染冒烟测试 + 生成 PNG 预览图（node）
├── tools/dom_smoke.js      无浏览器 DOM 冒烟测试（node；校验 index.html 与 app.js 一致、交互无异常）
├── tools/queue_metrics.js  队列几何体检（node；横向偏差 / 同列 x 间距 / 单列人数 / 两侧均衡）
└── README.md               本文件
```

自测命令（需要 node）：

```bat
:: 语法检查
node --check web/js/viewer.js
node --check web/js/app.js

:: 用真实数据驱动真实渲染代码，输出多时刻预览图 + 一致性断言（在场人数 vs 导出计数、坐标越界）
node web/tools/preview_png.js web/data/platform_trace.js web/tools/preview.png

:: 模拟浏览器 DOM 跑完整启动流程与交互（播放/跳转/点选/开关/键盘/resize）
node web/tools/dom_smoke.js web/data/platform_trace.js web/index.html

:: 队列几何体检：横向偏差 |y−列心|、同列沿 x 间距、单列人数、两侧均衡（本轮"垂直墙面"验收）
node web/tools/queue_metrics.js web/data/platform_trace.js

:: 另：验证"数据还没生成就打开页面"的提示路径（随时可跑，不需要数据文件）
node web/tools/dom_smoke.js X web/index.html --nodata
```

`dom_smoke.js` 会从 `index.html` 里抓取全部 `id="..."` 构造 mock DOM，因此
**app.js 若访问了页面上不存在的元素会立即报错**（可抓出 id 拼写不一致）。

---

## 六、与仿真工程的关系

- 模型口径见 `单线轨道交通仿真_ECS鸟群算法规划.md` §13（社会力方程、门洞三态、**区域与门洞路径点（§13.1.1）**、**上车到达判定（走进门洞到列车侧，§13.3）**、
  连续坐标几何、全部 `SF_*` 参数与常量）。
- 页面读到的门洞三态、乘客状态、车门槽位、半径与期望速率**全部来自仿真导出**，
  前端**不做任何模型近似，也不做位置插值/平滑/缓动**：每个画面帧都先把播放时间**吸附到导出采样格**
  （`snapTick`），再直接取该采样点的位置、门洞状态、池内计数与曲线值 —— 画面即数据本身。
- 导出工具与验证工具同口径驱动主循环，因此**导出的窗口与直接跑仿真的结果一致**。
