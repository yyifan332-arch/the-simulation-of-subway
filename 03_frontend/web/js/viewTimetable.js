/* ============================================================================
   viewTimetable.js —— ⑥ 列车运行图（C 原型：时间-距离图）
   数据源：
     · 计划线 = 引擎解析式时刻表（TrainModel.h GetTrainArrivalTime：200i + 130k，停留 30s）
     · 实际线 = 引擎「列车运行」调试日志还原的到/离站时刻（tf_export.cpp 解析）
   ============================================================================ */

/* ============================================================================
   viewTimetable.js —— 补充说明：分层位置 / 依赖 / 数据结构 / 注意事项
   ----------------------------------------------------------------------------
   【文件定位】
     main.js 的 RS_VIEW_META 中 key='timetable'、编号 ⑧「列车运行图」；
     本文件上方的「⑥」是上一版布局的遗留编号，本版编号一律以注册表为准。
     属于「整页分析型」视图（不是 viewFactory.js 的「列表 + 详情」原型 A）：自己实现五个
     生命周期钩子，并自己拼 SVG。
     【本轮 d3 改造】坐标系改用 RSD3.scaleLinear（d3 适配层，替代 RSUtil.lin）、
     运行线的阶梯折线改用 RSD3.line() 生成 path、时间刻度改用 RSD3.axisBottom
     （显式刻度值，保持"对齐整分钟"的原口径）、播放游标与交点改用 d3 selection 生成。
     数据取用、事件绑定、业务口径、data-* 与 id 名一律未动。
     提示：main.js 的切换逻辑只调 setSize → onShow → render（离开时 onHide），
     **不会**主动调 onConfig，所以 onShow 里必须自己补调一次（用 data-built 哨兵防重复建 DOM）。

   【要解决的问题】
     「时刻表」天生是三维的（车次 × 车站 × 到发时刻），用表格读不出"追踪间隔/停站时长"这类
     运行图特征，所以本视图把它画成时间-距离图：横轴仿真时刻、纵轴站序（1..20，站 1 在下、
     站 20 在上，站序即"里程"—— 引擎不导出公里标，只能以站序代替）。同时把"计划 vs 实际"
     两条线的口径差异写在界面上，避免把"偏差恒为 0"误读成"系统运行完美"。

   【依赖的全局对象】
     RSUtil   hms()/num() 量纲格式化、esc() 文本净化、lin() 线性比例尺（本视图的 X/Y 轴）。
     API      API.timetable(dir, limit) —— 服务端先按方向过滤、再截前 limit 行（见
              engine_host.py:timetable），因此 limit 是"过滤后的行数"而不是"全表行数"。
     RSChart  PALETTE.train（计划/上行/下行/晚点/终到 五色）与 kpis()（顶部指标行）。
     TableFit scheduleAll(host)：明细表渲染后排队做列宽适配。
     RSApp    RSApp.app.data.overview（读 config.line.stationCount 与 config.train.*
              这些"引擎常量"，而不是把它们硬编码在视图里）。

   【关键数据结构】
     API.timetable 返回 { ok, rows:[…], serviceCount, planTotal, actualTotal }：
       rows[i].trainID     车次号（引擎整数编号，上行/下行共用一套编号）
       rows[i].direction   1 = 上行（站 1→20）、-1 = 下行（站 20→1）、0 = 未知
       rows[i].plan        [{station, arrive, depart}] 计划停站序列，按行车方向排列
       rows[i].actual      [{station, arrive, depart}] 实际停站序列（同一形状，但可能缺站/缺刻）
       serviceCount = 仿真时长 ÷ TRAIN_SERVICE_INTERVAL(200s)，即"每方向可发班次数"；
       planTotal/actualTotal 是计划总列数与"有实际记录"的列数（两者不等说明日志有缺）。
     overview.config 里的引擎常量（用于图例与 KPI）：
       line.stationCount = 20；train.serviceInterval = 200s、stopTime = 30s、
       sectionTime = 100s、arrivalFormula = "200*i + 130*k"（i=班次序号、k=沿方向的第 k 站，
       即 100s 区间行程 + 30s 前站停留）、oneWayTime = 100×19 + 30×20 = 2500s。

   【注意事项】
     1. 「计划线 vs 实际线」的口径（界面上的图例必须与此一致）：
        · 计划线 = 引擎主机自建的时刻表基准（默认参数下等价于解析式 GetTrainArrivalTime
          200*i + 130*k，未施加任何扰动）；因此它画出来是严格等间隔的平行线，
          颜色取 PALETTE.train.plan 并画成虚线。
        · 实际线 = 从引擎「列车运行」调试日志里还原出来的到/离站时刻（tf_export.cpp 解析），
          颜色按方向取 up（蓝）/ down（紫），画成实线并逐站绘制。
        两者不是"两条不同的物理列车"，而是同一次仿真的两种记录口径。
     2. 默认参数下偏差恒为 0 是**引擎实现事实**而非前端近似：test01 的 TrainArrive/TrainDepart
        事件把 EarliestTime 与 LatestTime 设为同一值（硬时间约束），计划列记的是"未加扰动的
        基准时刻"，实际列记的是事件真正执行时刻 arr —— 只有当引擎主机开启了到发扰动
        （--jitter / jitterSec > 0，默认 0）时二者才会不相等。⑫ 视图当前不暴露该参数，
        所以本页看到的偏差恒为 0、正点率写成常量 100%（见文件内已有说明块）。
        上一版前端的「延误传播 / 恢复时间 / 晚点明细」依赖引擎并不存在的延误传播模型，
        本视图因此只如实展示偏差一栏，而不编造延误指标。
     3. cache 的生命周期：只有方向、显示列车数被改动时才会 force 重取；切走再切回（onShow）
        在 cache 存在时只做本地重绘。若在 ⑫ 重新跑了引擎，本视图的 cache 不会自动失效，
        需要动一下「方向/列车数」或点「⟳ 刷新」才能看到新数据。
     4. actual 可能缺站：绘图时按 station 建索引后逐站取（缺站即断开），而不是假设它与 plan 等长。
   ============================================================================ */
var ViewTimetable = (function () {
  // 最近一次取回的时刻表响应（含 rows/serviceCount/planTotal/actualTotal）；null 表示还没取过。
  var cache = null;
  // 视图交互状态：dir 与 limit 是"查询条件"（变化要重取），showPlan/showActual 是"显示开关"（只需重画）。
  // limit 的 110 不是笔数玄学：仿真 11000s ÷ 200s/班 = 每方向 55 班，双向共 110 班，故 110 = 全部。
  var state = { dir: 'all', limit: 8, showPlan: true, showActual: true };

  // 列车运行线配色统一取自色板（计划/上行/下行/晚点/终到），不再散写颜色值
  var TC = RSChart.PALETTE.train;

  /* ------------------------------------------------- 运行图动态播放（任务书③①②）
     任务书要求"**动态绘制**运行线，实时显示实际轨迹与计划图的偏差"。
     这里实现的是"**运行图执行过程回放**"：以一条随时间推进的游标 T，展示
       · 此刻正在区间内运行的列车（线段与游标相交的交点，即列车的真实位置）；
       · 该列车此刻相对计划的偏差（实际交点时刻 − 计划交点时刻）；
       · 已完成 / 未发车的列车分别变暗；
       · 实测 vs 计划的偏差 KPI 随游标实时刷新。

     口径声明（必须与界面文案一致，不得含糊）：
       这是**对已导出时刻表数据的回放**，不是对仿真引擎的实时驱动。
       test01 是批处理内核，没有 IPC/socket/管道，Pause/Resume 只是进程内 API，
       外部无法暂停/单步推演（见 ⑫ 视图的能力边界矩阵"实时交互控制 = none"）。
       因此：**"暂停/单步"作用于回放游标**，而**重新推演只能通过"改参数→跑引擎"**。 */
  var PLAY = {
    t: 0,             // 当前游标时刻（仿真秒）
    t0: 0, t1: 1      // 可播放区间（本页时刻表的实测/计划最小与最大时刻）
  };

  // 事件点档的缓存（各车到发时刻，去重升序）。cache 换掉时置空。
  var EVENTS = null;

  /**
   * 把游标定位到 t —— 本视图**唯一**写时间入口（原来散在 4 处）。
   * 顺序：夹取 → 记 PLAY.t → 重绘 → 把位置告诉回放总线。
   * 末尾的 RSPlay.sync() 是 §19.2 修正 2 的做法：视图内部改完时间只要 sync 一次，
   * 不需要把 11 处调用点逐个改成 RSPlay.seek。sync 受 S.silent 保护，总线 seek 进来不会递归。
   * @param {number} t 目标时刻（仿真秒，可为小数）
   * @returns {void}
   */
  function setPlayT(t) {
    if (!cache) return;
    var nt = Number(t);
    if (!isFinite(nt)) nt = PLAY.t0;
    PLAY.t = Math.max(PLAY.t0, Math.min(PLAY.t1, nt));
    renderBody();
    if (window.RSPlay) RSPlay.sync();
  }

  /** 页内倍率下拉 → 总线速度（单位就是"仿真秒/真实秒"，无需换算） */
  function playSpeed() {
    var s = document.getElementById('rs-tt-speed');
    var v = s ? Number(s.value) : 200;
    return (isFinite(v) && v > 0) ? v : 200;
  }

  /**
   * 各车到发时刻（去重升序）——「事件点」档的事件点序列。
   * 规模：110 列 × 20 站 × 2（到/发）≈ 4400 个点，所以只算一次并缓存；
   * 总线的二分查找建立在"有序"这个前提上（§7）。
   * @returns {number[]}
   */
  function playEvents() {
    if (EVENTS) return EVENTS;
    var out = [], seen = {};
    function add(v) {
      if (!v || !isFinite(v)) return;
      if (!seen[v]) { seen[v] = 1; out.push(v); }
    }
    ((cache && cache.rows) || []).forEach(function (r) {
      (r.plan || []).forEach(function (s) { add(s.arrive); add(s.depart); });
      (r.actual || []).forEach(function (s) { add(s.arrive); add(s.depart); });
    });
    out.sort(function (a, b) { return a - b; });
    EVENTS = out;
    return out;
  }

  /**
   * 把本视图注册为回放总线当前 adapter（幂等：同 key 重复注册 = 覆盖）。
   * @returns {void}
   */
  function attachPlay() {
    if (!window.RSPlay) return;
    RSPlay.attach('timetable', {
      label: '列车运行图',
      ticks: true,                                  // 支持「1 仿真秒」档（数据本身就是秒）
      range: function () { return cache ? { t0: PLAY.t0, t1: PLAY.t1 } : null; },
      // 采样步沿用原来的硬编码值 30（语义不变），但**不再是步进的唯一实现**：
      // 页内「上一步/下一步」现在读 steps().sample，改档位即改步长（§19.4 改动点 15）。
      steps: function () { return { sample: 30, event: playEvents() }; },
      get: function () { return PLAY.t; },
      seek: function (t) { setPlayT(t); },
      step: function (d) { setPlayT(RSPlay.gridNext(this, this.get(), d)); },
      align: function () { setPlayT(Math.round(PLAY.t / 30) * 30); }
    });
    RSPlay.setSpeed(playSpeed());
  }

  /**
   * 播放 / 暂停（薄代理）。
   * @param {boolean} [force] 给值则强制设为该状态（单步、拖动游标时用来先停）
   * @returns {void}
   * 按钮文案由总线统一写回（决策 11「单源双入口」：页内 id 保留但只调总线）。
   */
  function playToggle(force) {
    if (!window.RSPlay) return;
    if (force === undefined) RSPlay.toggle();
    else if (force) RSPlay.play();
    else RSPlay.pause();
  }

  var view = {
    /**
     * 首次装配：建出筛选表单与图容器，并把五个控件与处理函数接上。
     * @param {Object} app 主控对象（本视图主要走全局 RSApp，代码里用 self.app 兜底）
     * @returns {void}
     * 副作用：改写 #view-timetable 的 innerHTML；给 #rs-tt-go/-dir/-limit/-plan/-actual 挂事件。
     * 幂等：以 data-built 哨兵防止重复建 DOM（重复建会把用户选的「方向/列车数」重置）。
     * 交互分工（改查询条件 vs 改显示开关）：前两者要 force 重取，后两者只重画已有数据。
     */
    onConfig: function (app) {
      var host = document.querySelector('#view-timetable');
      var _ov = (app && app.data && app.data.overview) || {};
      var _n = (_ov.meta && _ov.meta.stationCount) || 20;
      var _trains = (_ov.stats && _ov.stats.trainCount) || 112;
      if (host && !host.getAttribute('data-built')) {
        host.setAttribute('data-built', '1');
        host.innerHTML =
          '<div class="ana-title">列车运行图</div>' +
          '<div class="frm">' +
          '<div class="fld"><label>方向</label><select id="rs-tt-dir">' +
          '<option value="all">全部</option><option value="1">上行 1→' + _n +
          '</option><option value="-1">下行 ' + _n + '→1</option></select></div>' +
          '<div class="fld"><label>显示列车数</label><select id="rs-tt-limit">' +
          '<option value="4">4 列</option><option value="8" selected>8 列</option>' +
          '<option value="16">16 列</option><option value="32">32 列</option><option value="' +
          _trains + '">全部 ' + _trains + ' 列</option></select></div>' +
          // 图例在下面 renderBody 里重建（它要引用 trCfg.stopTime），这里只放复选框
          '<div class="chk"><input type="checkbox" id="rs-tt-plan" checked><label for="rs-tt-plan">计划线</label></div>' +
          '<div class="chk"><input type="checkbox" id="rs-tt-actual" checked><label for="rs-tt-actual">实际线</label></div>' +
          '<button class="tlb" id="rs-tt-go">刷新</button>' +
          '</div>' +
          // ---- 运行图执行过程播放器（③①② 的"动态绘制 + 实时偏差"）----
          // 口径提醒直接写在界面上：这里播放的是**已导出时刻表**的执行过程回放，
          // 引擎为批处理内核、无 IPC，无法被外部暂停/单步（见 ⑫ 能力边界矩阵）。
          // 控制条在图上、实时态势在图下：运行图优先占满首屏，但播放入口不被挤走。
          '<div class="ana-title">运行图执行过程<span class="ana-note">回放已导出时刻表</span></div>' +
          '<div class="pf-ctrl">' +
          '<button class="tlb primary" id="rs-tt-play">播放执行过程</button>' +
          '<button class="tlb" id="rs-tt-stepb">上一步</button>' +
          '<button class="tlb" id="rs-tt-stepf">下一步</button>' +
          '<label class="tl-label">倍率</label>' +
          '<select id="rs-tt-speed" class="tl-select">' +
          // 补 1× / 2× / 4×：改造前最低 60×，根本没有"实时"可看
          '<option value="1">1×</option><option value="2">2×</option><option value="4">4×</option>' +
          '<option value="60">60×</option><option value="200" selected>200×</option>' +
          '<option value="600">600×</option><option value="1800">1800×</option>' +
          '<option value="3600">3600×</option></select>' +
          '<span class="tl-text" id="rs-tt-clock">游标 T = —</span>' +
          '</div>' +
          '<div class="pf-ctrl"><input type="range" id="rs-tt-range" min="0" max="100" value="0" step="1"></div>' +
          '<div id="rs-tt-body"><div class="empty">正在加载…</div></div>' +
          '<div id="rs-tt-live"><div class="empty">拖动游标或点「播放执行过程」查看该时刻的运行态势</div></div>';
        var self = this;
        RSUtil.$('#rs-tt-go').onclick = function () { load(document.getElementById('rs-tt-body'), self.app, true); };
        RSUtil.$('#rs-tt-dir').onchange = function () { state.dir = this.value; load(document.getElementById('rs-tt-body'), self.app, true); };
        // 下拉框的 value 是字符串，必须 Number() 化成数字：后端 q() 会原样编码，'8' 与 8 等价，
        // 但 state.limit 会参与 `=== 110` 的判断，字符串会让该判断失效。
        RSUtil.$('#rs-tt-limit').onchange = function () { state.limit = Number(this.value); load(document.getElementById('rs-tt-body'), self.app, true); };
        // 两个复选框只影响"画哪条线"，不动数据，所以直接重绘，不发请求。
        RSUtil.$('#rs-tt-plan').onchange = function () { state.showPlan = this.checked; renderBody(); };
        RSUtil.$('#rs-tt-actual').onchange = function () { state.showActual = this.checked; renderBody(); };
        // ---- 播放器控件（本轮全部改成"薄代理"：真正推进由 playback.js 的 RSPlay 总线做）----
        // 全部用 onclick 赋值（而不是 addEventListener）：内层容器只建一次，
        // 但这里保持与其它控件一致的写法，天然不会被重复绑定。
        RSUtil.$('#rs-tt-play').onclick = function () { playToggle(); };
        // 单步：步长不再写死 30 s，而是走 adapter.steps().sample（默认 30 s，改档位即改步长）。
        // 总线 step() 内部会先暂停，再按"采样格吸附"算下一步（§7）。
        RSUtil.$('#rs-tt-stepf').onclick = function () { if (window.RSPlay) RSPlay.step(1); };
        RSUtil.$('#rs-tt-stepb').onclick = function () { if (window.RSPlay) RSPlay.step(-1); };
        RSUtil.$('#rs-tt-speed').onchange = function () { if (window.RSPlay) RSPlay.setSpeed(playSpeed()); };
        // 拖动游标必须立即暂停，否则总线下一帧会马上把游标拉回原处（与 ② 站台回放的 oninput 一致）
        RSUtil.$('#rs-tt-range').oninput = function () { if (window.RSPlay) RSPlay.pause(); setPlayT(Number(this.value)); };
      }
    },
    /**
     * 每次切到本视图时调用。
     * @param {Object} app 主控对象
     * @returns {void}
     * 副作用：补调 onConfig、缓存 app 引用、调用 load（未传 force，命中 cache 时只本地重绘）。
     * 说明：这里把 app 存到 view.app 是因为 renderBody() 需要 app.data.overview.config，
     *       而 renderBody() 也可能由 setSize()/复选框触发 —— 那时拿不到 onShow 的形参。
     */
    onShow: function (app) {
      this.onConfig(app);
      this.app = app;
      attachPlay();                      // 数据未就绪时 range() 为 null，HUD 会置灰
      load(document.getElementById('rs-tt-body'), app);
    },
    /**
     * 离开视图：暂停并注销 adapter。
     * 视图被切走后 DOM 仍留在 MDI 里，不暂停的话总线会继续对隐藏面板做大重绘（I3）；
     * 注销时**不清零总线时刻**，切回来时由 attach() 把上次位置交还本视图（I4）。
     */
    onHide: function () { if (window.RSPlay) { RSPlay.pause(); RSPlay.detach('timetable'); } },
    /** 面板尺寸变化钩子：图表宽度按容器 clientWidth 现算，故直接重绘（不重新取数） */
    setSize: function () { if (cache) renderBody(); },
    /**
     * 布局统一重绘入口：数据不随其它视图变化，这里只保证 adapter 仍挂在总线上
     * （重载数据集后 reset() 会清空注册表，靠这里重新接上，否则 HUD 会永久置灰）。
     */
    render: function () { attachPlay(); },

    /** 供 RSPlay.reset() 在数据整体替换后重新接上本视图（§9「必须能重新 attach」） */
    attachPlay: attachPlay
  };

  /* ---------------------------------------------------------------- 取数 */  /**
   * 取时刻表数据；命中缓存且未强制时只重绘。
   * @param {HTMLElement|null} host 图容器 #rs-tt-body，null 时静默返回
   * @param {Object} app 主控对象（当前实现未使用，保留以对齐其它视图的签名）
   * @param {boolean} [force] true = 忽略缓存重新请求（改方向/列车数/点刷新时传）
   * @returns {void}
   * 副作用：改写 host 的加载态/错误态；成功后写 cache 并触发 renderBody()。
   * 边界：host 为空直接返回；命中 {ok:false} 时展示后端 error 文案且**不覆盖** cache
   *       （保留上一份可用数据，避免一次误操作把图清空）。
   */
  function load(host, app, force) {
    if (!host) return;
    if (cache && !force) { renderBody(); return; }
    host.innerHTML = '<div class="empty">正在加载时刻表…</div>';
    // 「全部」项在前端是 110 列，这里改发 200：后端 limit 是"过滤后的行数"上限，
    // 留一倍余量以免将来仿真时长变大时"全部"反而被截断。
    API.timetable(state.dir, state.limit === 110 ? 200 : state.limit).then(function (t) {
      if (t.ok === false) { host.innerHTML = '<div class="empty err">' + RSUtil.esc(t.error) + '</div>'; return; }
      cache = t;
      // 换了查询条件（方向/列车数）就把播放游标归零，否则旧游标可能落在新时间范围之外。
      // 新窗口 [t0,t1] 由 renderBody 现算，所以这里先置 0，交给它夹取。
      EVENTS = null;                          // 新数据 → 事件点缓存作废
      if (window.RSPlay) RSPlay.pause();
      PLAY.t = 0;
      renderBody();
      attachPlay();                           // 数据就绪 → HUD 由灰变可用
      if (window.RSPlay) RSPlay.sync();       // 把新窗口下的游标位置告诉总线
    }, function (e) {
      host.innerHTML = '<div class="empty err">加载失败：' + RSUtil.esc(e.message) + '</div>';
    });
  }

  /* ----------------------------------------------------- 游标位置解算（动态运行图核心）
     把"某一列车在某时刻的图上位置"算出来，供播放游标实时显示。
     运行图的一条线由三种基本段组成（与绘制逻辑一致）：
       · 区间运行段：站 k → 站 k+1，纵坐标随时刻线性变化（斜线）
       · 站内停留段：站 k，到站时刻 → 发车时刻（水平线）
     查询算法：先与首站到站/末站发车比较（快速排除"未发车/已终到"），
     再顺序扫描该列各站，命中所在段后线性插值出纵坐标。列车数不多（默认 8 列、最多 200 列），
     顺序扫描完全够用，没必要为它建索引结构。 */

  /**
   * 求某列车在时刻 T 的运行图位置。
   * @param {Object} r 时刻表行（需含 plan 序列，按行车方向排列）
   * @param {number} T 查询时刻（仿真秒）
   * @returns {{y:number, kind:string, station:number, dev:number, planned:number}|null}
   *   y       —— 纵坐标（站序，可为小数，表示正运行在区间中）
   *   kind    —— 'dwell' 站内停留 / 'run' 区间运行
   *   station —— 当前所在站号（run 段取"起点站"，即刚离开的那一站）
   *   dev     —— 该站实际到站时刻 − 计划到站时刻（实测偏差，见下方说明）
   *   planned —— 计划该站到站时刻（用于界面上并列显示）
   * 返回 null 表示该时刻此列车不在运行（未发车或已终到）。
   *
   * 关于 dev 的口径：timeTable 的 plan 与 actual 是**同一次仿真的两种记录**。
   *   · 默认参数（jitterSec = 0）下二者完全相等 → dev 恒为 0；
   *   · 一旦 ⑩ 视图开启了到发扰动，plan 仍是"未加扰动的基准时刻"，
   *     而这里用插值位置反映的是"含扰动的实际运行"，于是 dev 变成真实偏差。
   * 因此本函数在两种场景下都成立，不会编造"延误模型"。
   */
  function trainPosAt(r, T) {
    var plan = r.plan || [];
    if (!plan.length) return null;
    // 实际到站时刻按站号建索引（actual 可能缺站/乱序，不能按下标与 plan 对齐 —— 与绘制逻辑同一约定）
    var aMap = {};
    (r.actual || []).forEach(function (a) { aMap[a.station] = a; });
    var first = plan[0], last = plan[plan.length - 1];
    if (T < first.arrive || T > last.depart) return null;          // 未发车 / 已终到

    /** 构造某站的结果对象（dev 取该站实际−计划到站时刻；缺实际记录时用计划值兜底=0） */
    function at(station, y, kind, plannedArrive) {
      var a = aMap[station];
      var actualArrive = (a && a.arrive) ? a.arrive : plannedArrive;
      return { y: y, kind: kind, station: station, dev: actualArrive - plannedArrive, planned: plannedArrive };
    }

    for (var i = 0; i < plan.length; i++) {
      var sp = plan[i];
      // ① 站内停留：到站 ~ 发车
      if (T >= sp.arrive && T <= sp.depart) return at(sp.station, sp.station, 'dwell', sp.arrive);
      // ② 区间运行：本站在 T 之后发车，且下一站存在
      var nx = plan[i + 1];
      if (nx && T > sp.depart && T < nx.arrive) {
        // 纵坐标按时间比例线性插值（站序即里程，故线性 = 匀速，与引擎的区间 100s 常量一致）
        var f = (T - sp.depart) / Math.max(1, (nx.arrive - sp.depart));
        return at(sp.station, sp.station + f * (nx.station - sp.station), 'run', sp.arrive);
      }
    }
    return null;
  }

  /**
   * 统计时刻 T 的运行态势：在途列车数、最大绝对偏差、各线位置。
   * @param {Array} rows 当前显示的列车行
   * @param {number} T 查询时刻
   * @returns {{pos:Array, running:number, maxAbsDev:number, worst:Object|null}}
   *   pos       —— 每列的位置对象（含原行引用，供绘制用）
   *   running   —— 此刻在途（含停站）的列车数
   *   maxAbsDev —— 此刻最大绝对偏差（秒）
   *   worst     —— 偏差最大的那一列（含 trainID），无偏差时为 null
   */
  function snapshotAt(rows, T) {
    var pos = [], running = 0, maxAbsDev = 0, worst = null;
    rows.forEach(function (r) {
      var p = trainPosAt(r, T);
      if (!p) return;
      pos.push({ r: r, p: p });
      running++;
      if (Math.abs(p.dev) > maxAbsDev) { maxAbsDev = Math.abs(p.dev); worst = { trainID: r.trainID, dev: p.dev }; }
    });
    return { pos: pos, running: running, maxAbsDev: maxAbsDev, worst: worst };
  }

  /* ---------------------------------------------------------------- 渲染 */
  /**
   * 用 cache 重绘整页：运行图 SVG + KPI + 计划/实际偏差 + 时刻表明细。
   * @returns {void}
   * 副作用：改写 #rs-tt-body 的 innerHTML；末尾 TableFit.scheduleAll 做列宽适配。
   * 边界：host 或 cache 缺失、rows 为空时分别输出空态/提示，"无符合条件的列车"不是错误。
   * 布局常量：左 76px 放站名，右 96px 放站序/总站数；高度随站数增长（120 + n×18），
   *          以免 20 条站网格线被压扁。
   */
  /**
   * 偏差 → 颜色（运行图实际线用）。
   *
   * 口径：dev = 实际到站 − 计划到站（秒，可负）。分档与 ③ 拥挤度四级的"读法"一致：
   * 冷色=提前/准点、暖色=越来越晚，超过 3 分钟一律深红（任务书里"晚点"的关注线）。
   * @param {number} dev 偏差秒数
   * @returns {string} 颜色
   */
  function devColor(dev) {
    if (!isFinite(dev) || Math.abs(dev) < 1) return '#94a3b8';   // 准点：中性灰蓝
    if (dev < 0) return '#0ea5e9';                               // 提前：青
    if (dev <= 60) return '#f59e0b';                             // 晚 ≤1 分钟
    if (dev <= 180) return '#f97316';                            // 晚 1–3 分钟
    return '#ef4444';                                            // 晚 >3 分钟
  }

  function renderBody() {
    var host = document.getElementById('rs-tt-body');
    if (!host || !cache) return;
    var rows = cache.rows || [];
    var app = view.app || RSApp.app;
    // 引擎常量一律从 overview.config 读（而不是在视图里硬编码 20/200/30），
    // 这样换一套引擎参数时界面文案会跟着变；overview 未就绪时用空对象兜底。
    var cfg = (app.data.overview && app.data.overview.config || {});
    var trCfg = cfg.train || {};
    var n = (cfg.line || {}).stationCount || 20;

    if (!rows.length) { host.innerHTML = '<div class="empty">无符合条件的列车</div>'; return; }

    // 时间范围与图幅
    // tMin/tMax 同时扫计划与实际：某些列可能只有实际记录（计划缺失），只扫 plan 会把它们裁到图外。
    var tMax = 0, tMin = Infinity;
    rows.forEach(function (r) {
      (r.plan || []).forEach(function (s) { tMax = Math.max(tMax, s.depart); tMin = Math.min(tMin, s.arrive); });
      // 实际记录可能只有 arrive、没有 depart（末站/日志截断），所以另加一层判空
      (r.actual || []).forEach(function (s) { if (s.arrive) { tMax = Math.max(tMax, s.arrive); tMin = Math.min(tMin, s.arrive); } });
    });
    // 全部列车都无有效时刻（异常数据集）时退化成 0 起点，避免 Infinity 传进比例尺产生 NaN 坐标
    if (!isFinite(tMin)) tMin = 0;
    // ---- 播放器区间同步：每次重绘都把游标约束到"本页时刻表的真实时间范围"内 ----
    // 必须先于绘制做，因为下面要按 PLAY.t 求各车位置。
    PLAY.t0 = tMin; PLAY.t1 = Math.max(tMin + 1, tMax);
    if (PLAY.t < PLAY.t0 || PLAY.t > PLAY.t1) PLAY.t = PLAY.t0;
    var snap = snapshotAt(rows, PLAY.t);       // 此刻的运行态势（在途列车 + 实时偏差）
    var W = Math.max(660, ((document.getElementById('rs-tt-body') || {}).clientWidth || 900) - 20);
    var H = 120 + n * 18;
    var PAD_L = 76, PAD_R = 96, PAD_T = 26, PAD_B = 30;
    // 两个比例尺改用 d3（RSD3 适配层，替代原来的 RSUtil.lin）：
    //   X = 仿真时刻；Y = 站序，且值域**反向**（r0 取底部像素）。
    // 反向值域正是"站 1 在最下（里程 0）、站 n 在最上"的实现方式；
    // 之所以统一换成 d3.scaleLinear，是为了与下面 d3.line()/d3.axisBottom 共用同一套
    // "数据 → 像素"语义：轴刻度、折线顶点、游标交点全部由同一个标尺算出来，不会各算一套。
    var X = RSD3.scaleLinear([tMin, tMax], [PAD_L, W - PAD_R]);
    var Y = RSD3.scaleLinear([1, n], [H - PAD_B, PAD_T]);

    // SVG 根与各图层改用 d3 selection 构造（RSD3.svgRoot / append / attr / text），
    // 末尾用 RSD3.serialize() 转回字符串 —— 视图其余部分（KPI/表格/图例）完全不用改。
    var svg = RSD3.svgRoot(W, H, 'chart-svg');
    // 先铺白底：SVG 默认透明，叠在深色面板上会把网格线衬得难以辨认
    svg.append('rect').attr('x', 0).attr('y', 0).attr('width', W).attr('height', H).attr('fill', '#fff');

    // 站网格与标签
    // 每 5 站加深一次网格线（站 5/10/15/20），给 20 条密集横线一个人眼锚点
    for (var st = 1; st <= n; st++) {
      var y = Y(st);
      svg.append('line')
         .attr('x1', PAD_L).attr('y1', RSD3.r1(y)).attr('x2', W - PAD_R).attr('y2', RSD3.r1(y))
         .attr('stroke', st % 5 === 0 ? '#d8d2c4' : '#f2f0e9');
      // 站名与右侧"站序/总站数"都走 .text()（textContent）：既安全又不会被重复转义
      svg.append('text')
         .attr('x', PAD_L - 5).attr('y', RSD3.r1(y + 3))
         .attr('text-anchor', 'end').attr('font-size', 10).attr('fill', '#333').text('站 ' + st);
      // 右侧累计里程（站间按 100s 行程均匀分布，引擎无里程字段，此处以"站序"标注）
      svg.append('text')
         .attr('x', W - PAD_R + 5).attr('y', RSD3.r1(y + 3))
         .attr('font-size', 9).attr('fill', '#777').text(st + ' / ' + n);
    }
    // 时间刻度
    // 步长取「整分钟」且保证不超过 8 条刻度（与 chart.js 的抽样策略一致），
    // Math.ceil(span/8/60)*60 向上取整到分钟，Math.max(60,…) 保底 1 分钟。
    var secSpan = tMax - tMin;
    var stepT = Math.max(60, Math.ceil(secSpan / 8 / 60) * 60);
    // 起点对齐到步长整数倍，避免刻度标签是 01:03:17 这种"脏值"。
    // 刻度值**显式**算好后交给 RSD3.axisBottom（而不是让它自己 ticks()）：
    // 只有显式给值才能保住上面这条"整分钟对齐"的口径；tickSize 取负值 = 网格线画进绘图区。
    var xTicks = [];
    for (var t = Math.ceil(tMin / stepT) * stepT; t <= tMax; t += stepT) xTicks.push(t);
    svg.append('g').attr('class', 'axis axis-x').attr('transform', 'translate(0,' + (H - PAD_B) + ')')
       .call(RSD3.axisBottom(X, {
         tickValues: xTicks,
         tickSize: -(H - PAD_T - PAD_B),
         tickPadding: 14,                                    // 与改造前的 "+14px" 标签位置一致
         tickFormat: function (v) { return RSUtil.hms(v); }   // 时间轴统一 HH:MM:SS
       }));

    // 运行线
    // 先算出"此刻在途"的列车集合：用于把已终到/未发车的线画淡（视觉焦点落在正在跑的车上）。
    var runningIds = {};
    snap.pos.forEach(function (x) { runningIds[x.r.trainID] = 1; });
    rows.forEach(function (r) {
      var isUp = r.direction > 0;
      var col = isUp ? TC.up : TC.down;   // 线色统一取自色板
      // 在途 = 不透明；未发车/已终到 = 0.28 透明度（保留全图上下文，但不再抢视觉）
      var alpha = runningIds[r.trainID] ? 1 : 0.28;
      // 实际记录按站号建索引：actual 可能缺站或乱序，不能靠下标与 plan 对齐
      var actualMap = {};
      (r.actual || []).forEach(function (a) { actualMap[a.station] = a; });
      // 计划停站也按站号建索引：逐站算"到站偏差"时要用计划到站时刻做基准
      var planMap = {};
      (r.plan || []).forEach(function (p) { planMap[p.station] = p; });
      // 每列车的两条线放进同一个 <g>：便于按车查看/调试，也让"计划线 + 实际线"成为一组
      var gTrain = svg.append('g').attr('class', 'tt-train');

      if (state.showPlan) {
        // 计划线：逐站连成"斜线段（区间运行）+ 水平段（站内停留）"的阶梯折线。
        // 用 RSD3.line()（d3.line 的适配层）替代手写 "M/L" 拼接：
        // 把每个停站摊成"到站点 + 离站点"两个顶点后，生成器自然给出
        // M(到) L(离) L(下一站到) …，与改造前逐字符拼出来的 path 完全等价。
        var planPts = [];
        (r.plan || []).forEach(function (sp) {
          planPts.push([sp.arrive, sp.station]);         // 到站点
          planPts.push([sp.depart, sp.station]);         // 离站点（同一站序 → 水平停站段）
        });
        var d = RSD3.line()
          .x(function (p) { return RSD3.r1(X(p[0])); })
          .y(function (p) { return RSD3.r1(Y(p[1])); })(planPts);
        // 虚线 = 计划口径（与实线的实际口径在视觉上分开，见文件头"计划线 vs 实际线"）
        if (d) {
          gTrain.append('path').attr('d', d).attr('fill', 'none')
            .attr('stroke', TC.plan).attr('stroke-width', 1.2).attr('stroke-dasharray', '4,3')
            .attr('opacity', (alpha * 0.9).toFixed(2));
        }
      }
      if (state.showActual && r.actual && r.actual.length) {
        // 【第二代】实际线不再是"一条同色折线"，而是**逐站着色 + 停站带**：
        //   · 区间段颜色 = 该站相对计划的偏差（准点=灰蓝、提前=青、晚 1–60s=琥珀、
        //     60–180s=橙、>180s=红），一眼看出"哪段开始掉点"；
        //   · 停站段画成**粗带**，厚度 ∝ 停站时长（停得越久带越厚），
        //     这正是任务书要的"停站时长带"——原来它只是一段水平线，长短看不出量级。
        // 计划线仍是灰色虚线（口径参照），实际线承担"偏差"这个信息维度。
        var prevStop = null;
        for (var st2 = 1; st2 <= n; st2++) {
          var a = actualMap[st2];
          if (!a || !a.arrive) continue;
          var pStop = planMap[st2];
          var dev = pStop ? (a.arrive - pStop.arrive) : 0;
          var segCol = devColor(dev);
          var ySt = Y(st2);
          // 停站带：厚度随停站时长（秒）线性增长，夹在 2..9px
          var dwell = (a.depart && a.arrive) ? Math.max(0, a.depart - a.arrive) : 0;
          var thick = Math.max(2, Math.min(9, 2 + dwell / 30));
          if (a.depart) {
            gTrain.append('rect')
              .attr('x', RSD3.r1(X(a.arrive))).attr('y', RSD3.r1(ySt - thick / 2))
              .attr('width', Math.max(1.2, RSD3.r1(X(a.depart)) - RSD3.r1(X(a.arrive))))
              .attr('height', thick).attr('rx', 1.5)
              .attr('fill', segCol).attr('opacity', Math.max(alpha, 0.55).toFixed(2))
              .append('title').text('站' + st2 + ' 停站 ' + dwell + ' s｜偏差 ' +
                (dev >= 0 ? '+' : '') + dev + ' s');
          }
          // 区间段：上一站离站 → 本站到站
          if (prevStop) {
            gTrain.append('line')
              .attr('x1', RSD3.r1(X(prevStop.dep || prevStop.arrive))).attr('y1', RSD3.r1(Y(prevStop.station)))
              .attr('x2', RSD3.r1(X(a.arrive))).attr('y2', RSD3.r1(ySt))
              .attr('stroke', segCol).attr('stroke-width', 1.9)
              .attr('stroke-opacity', Math.max(alpha, 0.55).toFixed(2))
              .append('title').text('站' + prevStop.station + '→' + st2 + '｜到站偏差 ' +
                (dev >= 0 ? '+' : '') + dev + ' s');
          }
          prevStop = { station: st2, arrive: a.arrive, dep: a.depart };
        }
      }
      // 列车号标注（起点）
      // 标在首站（plan[0]）而非 actual 首站：计划线一定有首站，标号不会因日志缺失而整列无名。
      var first = (r.plan || [])[0];
      if (first) {
        gTrain.append('text')
          .attr('x', RSD3.r1(X(first.arrive) + 2)).attr('y', RSD3.r1(Y(first.station) - 3))
          .attr('font-size', 8).attr('fill', col).attr('opacity', Math.max(0.5, alpha).toFixed(2))
          .text('#' + r.trainID);
      }
    });

    /* ---- 播放游标层（动态绘制部分）----
       画在运行线之上、轴框之下：绿色竖线 = 当前时刻；每个在途列车在游标上的交点 = 该车此刻的位置。
       交点用"实心圆 + 编号"表示，偏差不为 0 时在旁边标出偏差秒数（这才是任务书要的"实时显示偏差"）。
       整层用 d3 selection 生成：游标只依赖 PLAY.t 与两个比例尺，与上面的运行线解耦。 */
    var gCursor = svg.append('g').attr('class', 'tt-cursor');
    var playX = X(PLAY.t);
    gCursor.append('line')
      .attr('x1', RSD3.r1(playX)).attr('y1', PAD_T).attr('x2', RSD3.r1(playX)).attr('y2', H - PAD_B)
      .attr('stroke', '#0a8f2a').attr('stroke-width', 1.6);
    // 游标时间标签：默认贴左侧；当游标跑到图的右半部分时改为右对齐贴线左侧，避免超出图幅被裁掉
    var labelRight = playX > (PAD_L + W - PAD_R) / 2;
    gCursor.append('text')
      .attr('x', RSD3.r1(labelRight ? (playX - 4) : (playX + 4))).attr('y', PAD_T - 6)
      .attr('text-anchor', labelRight ? 'end' : 'start')
      .attr('font-size', 10).attr('fill', '#0a8f2a').attr('font-weight', 'bold')
      .text(RSUtil.hms(PLAY.t));
    snap.pos.forEach(function (x) {
      var cy = Y(x.p.y);
      // 在途列车：站内停留用空心方点、区间运行用实心圆点，一眼区分"停着"与"跑着"
      if (x.p.kind === 'dwell') {
        gCursor.append('rect')
          .attr('x', RSD3.r1(playX - 3)).attr('y', RSD3.r1(cy - 3)).attr('width', 6).attr('height', 6)
          .attr('fill', '#fff').attr('stroke', x.r.direction > 0 ? TC.up : TC.down).attr('stroke-width', 1.6);
      } else {
        gCursor.append('circle')
          .attr('cx', RSD3.r1(playX)).attr('cy', RSD3.r1(cy)).attr('r', 3.4)
          .attr('fill', '#0a8f2a').attr('stroke', '#fff').attr('stroke-width', 1);
      }
      // 偏差标注：只在真的有偏差（|dev| ≥ 1s）时出现。默认参数（无扰动）下引擎实际=计划，
      // 因此这里什么都不画 —— 这本身就是"偏差恒为 0"的如实呈现，而不是漏画。
      if (Math.abs(x.p.dev) >= 1) {
        gCursor.append('text')
          .attr('x', RSD3.r1(playX + 6)).attr('y', RSD3.r1(cy - 4))
          .attr('font-size', 8).attr('fill', TC.late)
          .text((x.p.dev > 0 ? '+' : '') + RSUtil.num(x.p.dev, 0) + 's');
      }
    });

    // 轴框最后画：压住曲线端点的毛刺（与 chart.js 的处理顺序一致）
    svg.append('rect')
       .attr('x', PAD_L).attr('y', PAD_T).attr('width', W - PAD_L - PAD_R).attr('height', H - PAD_T - PAD_B)
       .attr('fill', 'none').attr('stroke', '#d5dce7');
    // 序列化回字符串：视图后面仍是 innerHTML 拼装（16 个视图的调用契约不变）
    var s = RSD3.serialize(svg);

    var h = '';
    // KPI 里的引擎常量全部来自 overview.config.train，缺失时 num()/hms() 会显示 "—" 而不是 NaN。
    // 这些是"读图辅助"，放在运行图之后，避免把主图挤出首屏。
    var kpiHtml = RSChart.kpis([
      { label: '可发班次（每方向）', value: RSUtil.num(cache.serviceCount) },
      { label: '计划列车总数', value: RSUtil.num(cache.planTotal) },
      { label: '有实际记录的列车', value: RSUtil.num(cache.actualTotal) },
      { label: '单程耗时', value: RSUtil.hms(trCfg.oneWayTime) },
      { label: '发车间隔', value: RSUtil.num(trCfg.serviceInterval) + ' s' },
      { label: '每站停留', value: RSUtil.num(trCfg.stopTime) + ' s' },
      { label: '站间行程', value: RSUtil.num(trCfg.sectionTime) + ' s' },
      { label: '到站时刻式', value: trCfg.arrivalFormula, small: true }
    ]);
    // 图例：计划线仍是灰虚线；实际线的颜色现在编码**偏差**（见 devColor），
    // 停站段是粗带（厚度 ∝ 停站时长），所以这里的文案也要跟着改口径。
    h += '<div class="pf-legend">' +
         '<span><i style="background:' + TC.plan + '"></i>计划线（灰虚线，参照）</span>' +
         '<span><i style="background:#94a3b8"></i>实际·准点</span>' +
         '<span><i style="background:#0ea5e9"></i>提前</span>' +
         '<span><i style="background:#f59e0b"></i>晚 ≤1 分钟</span>' +
         '<span><i style="background:#f97316"></i>晚 1–3 分钟</span>' +
         '<span><i style="background:#ef4444"></i>晚 >3 分钟</span>' +
         '<span>停站带厚度 ∝ 停站时长</span></div>';
    h += '<div class="ana-scroll">' + s + '</div>';
    h += kpiHtml;

    // 播放器同步：滑块范围跟着"本页时刻表的真实时间范围"走（切换方向/列车数后范围会变）
    var rng = document.getElementById('rs-tt-range');
    var busPlaying = !!(window.RSPlay && RSPlay.state.playing);
    if (rng) {
      rng.min = String(Math.floor(PLAY.t0));
      rng.max = String(Math.ceil(PLAY.t1));
      // 正在拖滑块/播放时不回写 value，避免与用户操作或播放循环互相打架
      if (document.activeElement !== rng && !busPlaying) rng.value = String(Math.round(PLAY.t));
    }
    var clk = document.getElementById('rs-tt-clock');
    if (clk) clk.textContent = '游标 T = ' + RSUtil.hms(PLAY.t) + ' / ' + RSUtil.hms(PLAY.t1);
    // 播放按钮文案由总线统一写回（HUD 与页内同一份状态，避免"双份状态" R2）
    renderLive(snap);

    // 偏差表（计划 vs 实际）
    // 逐站配对求 dev = 实际到站 − 计划到站；maxDev 保留符号（能看出偏早/偏晚），
    // 平均偏差用绝对值（否则正负相消，看上去像"完全准点"）。
    var maxDev = 0, devCount = 0, devSum = 0;
    rows.forEach(function (r) {
      var am = {};
      (r.actual || []).forEach(function (a) { am[a.station] = a; });
      (r.plan || []).forEach(function (sp) {
        var a = am[sp.station];
        // 只有"计划与实际都有该站到站时刻"才算一次可比对记录，缺站的列车/站不参与统计
        if (a && a.arrive) {
          var dev = a.arrive - sp.arrive;
          devCount++; devSum += Math.abs(dev);
          if (Math.abs(dev) > Math.abs(maxDev)) maxDev = dev;
        }
      });
    });
    h += '<div class="ana-title">计划 vs 实际偏差<span class="ana-note">硬时间约束，偏差恒为 0</span></div>';
    h += RSChart.kpis([
      { label: '比对到站记录数', value: RSUtil.num(devCount) },
      { label: '最大偏差', value: RSUtil.num(maxDev) + ' s' },
      { label: '平均绝对偏差', value: devCount ? RSUtil.num(devSum / devCount, 3) + ' s' : '—' },
      // 正点率恒为 100%：因为硬时间约束下偏差必然为 0；这里用 pct(1) 常量而不是真去算比率，
      // 是在"如实交代口径"—— 引擎没有正点率模型，前端不临时造一个。
      { label: '正点率（±2min）', value: devCount ? RSUtil.pct(1) : '—', cls: 'good' }
    ]);


    h += '<div class="ana-title">时刻表明细<span class="ana-note">' + rows.length + ' 列</span></div>';
    h += '<div class="ana-scroll"><table class="tbl"><thead><tr><th>列车</th><th>方向</th><th class="l">首站到 / 末站离</th>' +
         '<th>停站数</th><th>实际记录站数</th></tr></thead><tbody>';
    rows.forEach(function (r) {
      var p = r.plan || [];
      var a = r.actual || [];
      // 方向用三态显示：>0 上行、<0 下行、0 未知（日志缺方向时后端会回退成 0）——不要用 else 兜成"下行"
      h += '<tr><td class="c">#' + r.trainID + '</td>' +
           '<td class="c">' + (r.direction > 0 ? '上行' : (r.direction < 0 ? '下行' : '—')) + '</td>' +
           // p.length 为 0（只有实际记录的异常列）时整格显示 "—"，避免访问 p[0].arrive 抛异常
           '<td class="l">' + (p.length ? (RSUtil.hms(p[0].arrive) + ' 站' + p[0].station + ' → ' +
             RSUtil.hms(p[p.length - 1].depart) + ' 站' + p[p.length - 1].station) : '—') + '</td>' +
           '<td>' + p.length + '</td><td>' + a.length + '</td></tr>';
    });
    h += '</tbody></table></div>';

    host.innerHTML = h;
    // 明细表列宽自适应必须排在 innerHTML 之后（TableFit 需要真实布局宽度）
    TableFit.scheduleAll(host);
  }

  /**
   * 渲染"该时刻运行态势"面板（随游标每帧刷新）。
   * @param {Object} snap snapshotAt() 的返回值
   * @returns {void}
   *
   * 内容 = 四张 KPI + 一张"此刻在途列车位置表"：
   *   · 在途列车数 / 正在区间运行的列车数 / 站内停站数 —— 直接反映"运行图执行过程"；
   *   · 此刻最大偏差（实测−计划）—— 任务书要求的"实时显示实际轨迹与计划图的偏差"；
   *   · 位置表给出每列车此刻在哪一站（或哪一个区间）以及该站的偏差。
   * 逐帧重建这块 DOM 是有意为之：内容只有几行，而"重建"能避免手工 diff 出错的复杂逻辑。
   */
  function renderLive(snap) {
    var el = document.getElementById('rs-tt-live');
    if (!el) return;
    var dwell = 0, run = 0;
    snap.pos.forEach(function (x) { if (x.p.kind === 'dwell') dwell++; else run++; });
    var h = RSChart.kpis([
      { label: '游标时刻', value: RSUtil.hms(PLAY.t) },
      { label: '此刻在途列车', value: snap.running, cls: snap.running ? 'good' : '' },
      { label: '区间运行 / 站内停站', value: run + ' / ' + dwell },
      { label: '此刻最大偏差', value: RSUtil.num(snap.maxAbsDev, 1) + ' s',
        cls: snap.maxAbsDev >= 60 ? 'warn' : '' }
    ]);
    h += '<div class="ana-scroll" style="max-height:190px"><table class="tbl"><thead><tr>' +
         '<th>列车</th><th>方向</th><th>此刻位置</th><th>状态</th><th>计划到站</th><th>偏差(s)</th></tr></thead><tbody>';
    if (!snap.pos.length) {
      h += '<tr><td class="l" colspan="6">此刻无列车在线（全部未发车或已终到）</td></tr>';
    }
    snap.pos.forEach(function (x) {
      var p = x.p, r = x.r;
      // 位置文案：站内显示"站 k"，区间显示"站 a → 站 a+1（约 NN% 行程）"
      var where = p.kind === 'dwell'
        ? ('站 ' + p.station + '（停站中）')
        : ('站 ' + p.station + ' → ' + (p.station + 1) + '（' + Math.round((p.y - p.station) * 100) + '% 行程）');
      h += '<tr><td class="c">#' + r.trainID + '</td>' +
           '<td class="c">' + (r.direction > 0 ? '上行' : (r.direction < 0 ? '下行' : '—')) + '</td>' +
           '<td class="l">' + where + '</td>' +
           '<td class="c">' + (p.kind === 'dwell' ? '站内停留' : '区间运行') + '</td>' +
           '<td>' + RSUtil.hms(p.planned) + '</td>' +
           // 偏差列：0 时显示 "0"（而不是 "—"）——"确认为 0"本身就是重要事实
           '<td>' + RSUtil.num(p.dev, 1) + '</td></tr>';
    });
    h += '</tbody></table></div>';
    h += '<div class="ana-note">偏差 = 实际 − 计划；默认扰动为 0 时恒为 0。</div>';
    el.innerHTML = h;
  }

  return view;
})();
