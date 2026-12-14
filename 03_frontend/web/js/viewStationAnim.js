/* ============================================================================
   viewStationAnim.js —— ⑤ 车站节点上下车动画（课题要求的前端可视化 ③）

   数据：dataset.trainRecords（每列车在每个站的到发时刻 + 上/下车人数 + 发车载客）
   动画逻辑（**全部由引擎数据驱动，不做任何虚构**）：
     · 播放头按仿真时刻推进；
     · 列车到站 → 站台候车人数按该站该阶段的实际峰值"起跳"，上车/下车人数从队列中真实扣减；
     · 车站节点用环形进度显示"候车人数 / 安全容量"，超容变红；
     · 每列车到达时弹出上下车数字气泡。
   ============================================================================ */
/* ----------------------------------------------------------------------------
   【文件定位】
     视图层第 ⑦ 号文档（main.js 注册键 stationanim → 容器由 main.js 生成为
     <div class="mpane" id="view-stationanim">，同时是 RSApp 的一个 MDI 文档）。
     由 main.js::resolveViewImpl() 按全局名 ViewStationAnim 取用（注册表键是小写
     stationanim，解析时做大小写不敏感匹配），生命周期钩子与其他视图一致。
     本视图**只读**、不轮询、不下发指令：仿真内核 test01 是批处理式的，
     一次性跑完再导出 JSON，前端只消费产物（与 ② 站台回放的定位相同）。
     唯一的数据来源：API.records() → GET /api/records（engine_host.train_records），
     它把数据集的 trainRecords + stationFlow + perturbLog + events + meta 合成一个响应。
     依赖的全局对象：RSUtil（clamp / hms / num / esc / $ / $$）、API、RSChart（拥挤度语义色）。
     【本轮 d3 改造】绘图改用 RSD3 适配层：比例尺 = RSD3.scaleLinear（替代 RSUtil.lin）、
     SVG 节点 = d3 selection 构造、**车站人数环与列车气泡 = d3 数据绑定**
     （selectAll().data(key).join()：enter 建节点、update 改半径与颜色、exit 自动删除）。
     数据取用（API.records / stateAt）、播放器（M / rAF）、事件绑定、data-* 与 id 名一律未动。
     注：本文件头部标题沿用了早期视图编号（⑤），当前注册表口径见 main.js::RS_VIEW_META
     中的 stationanim（n = '⑦'，label「车站上下车动画」）。

   【要解决的问题】
     课题要求的前端可视化第 ③ 项："车站节点候车人数环 + 列车停站上下车气泡"。
     它要回答的问题是"某时刻各站台各挤了多少人、此刻哪几列车正在站内、每站上下车多少"，
     而这需要**分站 × 分阶段**的客流聚合（stationFlow）与**逐列车逐站**的到发记录
     （trainRecords）两类数据拼在一起才有意义。这两类数据在同一份数据集里，
     所以本视图只发一个 /api/records 请求，再用一个播放头把时间轴串起来。
     注意：不要把它改成 /api/series —— series 只给"逐刻的分站指标序列"，
     既没有分阶段聚合（arrivals / boardings / avgWait 等），也没有列车到发与上下车人数，
     拼不出"列车停站气泡"。

   【对外契约 / 数据结构】
     全局名：window.ViewStationAnim（见文件末尾 return view）。
     GET /api/records 返回（只列本视图用到的字段）：
       ok                    true；false 时 error 给中文原因（多为"尚未导出数据集"）
       meta.stationCount     车站数（本线网硬编码 20 站，缺失时按 20 兜底）
       trainRecords.peakOnboard  全线断面载客峰值（本视图未用，列此备查）
       trainRecords.list[]   每列车：trainID / direction（+1 上行、-1 下行）/
                             stops[]（逐站停站记录，按运行顺序）
       stops[]               station（1..20）/ arrive / depart（仿真秒，0 或 null 表示
                             该停站未落在仿真窗口内）/ boarded（该站上车人数）/
                             alighted（下车人数）/ onboard（发车时车上人数 = 断面载客）/
                             loadFactor（引擎口径的满载率）
       stationFlow.stageSeconds  阶段时长（默认 900 s，由引擎按 --stage-seconds 分箱）
       stationFlow.stations[]    station / stages[]（互不重叠、按时间升序的阶段）
       stages[]              t0 / t1（阶段起止仿真秒）/ arrivals（该阶段进站人数）/
                             boardings / alightings（该阶段上、下车人数）/
                             waitPeak（候车队列峰值）/ poolPeak（站台在场峰值）/
                             poolAvg（站台在场平均人数）/ avgWait（平均候车秒）/
                             sampleCount（采样点数）
     stateAt(T) 的内部契约（渲染唯一的数据入口）：
       stations[]  {station, poolAvg, poolPeak, avgWait, arrivals, boardings, alightings, stage}
       events[]    {trainID, direction, station, arrived, departs, boarded, alighted, onboard}
     模块级状态：cache（/api/records 原文）、M（播放器：时刻、窗口、播放中、速度、rAF 句柄）。

   【注意事项】
     · 分阶段聚合量在该阶段内是**常量**：所以"候车人数环"只会在阶段边界上跳变，
       不会逐秒增长（引擎按 stageSeconds 分箱，逐刻数据没有随 trainRecords 一起导出）。
       这不是渲染缺陷，是本视图的保真原则：宁可用真实的阶段均值，也不做插值虚构曲线。
     · 气泡里的上/下车人数是该停站**整段停站窗口的汇总值**（引擎只逐站汇总），
       因此在一次停站的若干秒里数字是恒定的，并不是"逐秒在涨"。
       "队列扣减"这件事是引擎在仿真里做的，前端只是把结果如实显示出来。
     · 播放时钟已收归 playback.js 的 RSPlay 总线（本文件不再有 rAF）：
       总线按 dt×speed 推进小数累加器，本视图只负责 setT→paint 与暂停时对齐采样格。
       离开视图（onHide）必须暂停并注销 adapter，否则总线会继续对隐藏面板做大重绘。
     · 车厢/门洞等微观量不在本视图口径内（那是 ② 站台回放的职责）；
       本视图是"线网级"的 20 个车站节点视图。
   ---------------------------------------------------------------------------- */
var ViewStationAnim = (function () {
  // /api/records 的响应原文（唯一的取数结果）。
  // 它同时承担"数据已加载"的标记作用：非空就说明外壳建好了、时间窗也初始化过了，
  // 所以 onShow 用它决定"直接重画"还是"重新请求"（切视图来回不重复拉 3MB 级响应）。
  var cache = null;
  // 播放器模型（单例，切视图不丢进度）。
  // 时间单位统一是**仿真秒**；speed 的单位是"仿真秒 / 真实秒"（即倍速）。
  // 注意 station / safeCap 两个字段的来源不同：
  //   · safeCap  由界面上的"候车区安全容量"输入框写入（默认 270 = 0.5 人/m² × 540 m²）；
  //   · station  是早期版本预留的"聚焦某站"字段，当前实现没有任何读写点，
  //              保留是为了避免改动对象形状（它在界面上没有对应控件）。
  var M = {
    t: 0, tF: 0, tMin: 0, tMax: 0, speed: 30,
    station: null, safeCap: 270
  };
  // 事件点档的缓存（各站到发时刻，去重升序）。cache 换掉时由 initRange() 置空。
  var EVENTS = null;

  /**
   * 视图实现对象（RSApp/RSLayout 约定的五钩子）。
   * 单例写法：cache / M 在整个会话中持续存在，因此切走再切回来时播放位置不丢。
   */
  var view = {
    /**
     * 首次装配：幂等写入视图外壳（用 data-built 属性防重复），并绑定播放器控件。
     * @param {Object} app 主控状态对象；本视图不读它的字段，仅为保持钩子签名统一
     * @returns {void}
     * 副作用：写 #view-stationanim 的 innerHTML；给 5 个控件挂事件。
     * 外壳里的 data-rgroup / data-rdir / data-rmin / data-rdefault 让
     * "画布 ↔ 侧栏"这一行成为可拖动面板组（与 ② 站台回放同一套布局机制）。
     * 边界：外壳只写一次；重复 onShow 时靠 data-built 直接跳过，不会重置用户已经
     *       调过的速度与安全容量。
     */
    onConfig: function (app) {
      var host = document.querySelector('#view-stationanim');
      if (host && !host.getAttribute('data-built')) {
        host.setAttribute('data-built', '1');
        host.innerHTML =
          '<div class="ana-title">车站节点上下车动画</div>' +
          '<div class="pf-ctrl">' +
          '<button class="tlb" id="rs-sa-home">首</button>' +
          // 本轮新增两键（§19.4 改动点 13）：改造前 ⑦ 只能"首/播放/末"，没法在暂停后挪一格
          '<button class="tlb" id="rs-sa-prev">上一步</button>' +
          '<button class="tlb primary" id="rs-sa-play">播放</button>' +
          '<button class="tlb" id="rs-sa-next">下一步</button>' +
          '<button class="tlb" id="rs-sa-end">末</button>' +
          '<label class="tl-label">速度</label>' +
          '<select id="rs-sa-speed" class="tl-select">' +
          // 补 1× / 2× / 4× 三档：改造前最低 10 刻/秒，根本没有"实时"可看
          '<option value="1">1 刻/秒（1×）</option>' +
          '<option value="2">2 刻/秒（2×）</option>' +
          '<option value="4">4 刻/秒（4×）</option>' +
          '<option value="10">10 刻/秒</option><option value="30" selected>30 刻/秒</option>' +
          '<option value="60">60 刻/秒</option><option value="120">120 刻/秒</option><option value="300">300 刻/秒</option>' +
          '</select>' +
          '<label class="tl-label">候车区安全容量</label>' +
          '<input type="number" id="rs-sa-cap" value="270" min="20" step="10" class="tl-select" style="width:76px">' +
          '<span class="ana-note" id="rs-sa-tick">T = 0</span>' +
          '</div>' +
          '<div class="pf-ctrl"><input type="range" id="rs-sa-range" min="0" max="100" value="0" step="1" style="flex:1 1 320px"></div>' +
          '<div class="pf-wrap" data-rgroup="stanim-main" data-rdir="row" data-rmin="280,220" data-rdefault="72,28">' +
          '<div class="pf-canvas" id="rs-sa-canvas"><div class="empty">正在加载…</div></div>' +
          '<div class="pf-side" id="rs-sa-side"></div>' +
          '</div>';
        // 播放/暂停/单步/首末全部交给回放总线（页内 id 保留，只留一行业务调用）。
        // 「首/末」走 RSPlay.home()/end()：内部先暂停再定位并刷新 HUD 读数。
        // 速度档：页内单位是"仿真秒/真实秒"（见 M.speed 注释），直接交给总线。
        var self = this;
        RSUtil.$('#rs-sa-play').onclick = function () { togglePlay(); };
        RSUtil.$('#rs-sa-prev').onclick = function () { if (window.RSPlay) RSPlay.step(-1); };
        RSUtil.$('#rs-sa-next').onclick = function () { if (window.RSPlay) RSPlay.step(1); };
        RSUtil.$('#rs-sa-home').onclick = function () { if (window.RSPlay) RSPlay.home(); };
        RSUtil.$('#rs-sa-end').onclick = function () { if (window.RSPlay) RSPlay.end(); };
        RSUtil.$('#rs-sa-speed').onchange = function () {
          M.speed = Number(this.value);
          if (window.RSPlay) RSPlay.setSpeed(M.speed);
        };
        // 安全容量影响环的着色与半径，改完必须立即重画（不是等下一帧）
        RSUtil.$('#rs-sa-cap').onchange = function () { M.safeCap = Number(this.value) || 270; paint(); };
        // 用 oninput 而不是 onchange：拖动过程中实时回放，手感才像时间轴；
        // 拖动必须先暂停，否则总线下一帧会把游标拉回（§9）
        RSUtil.$('#rs-sa-range').oninput = function () { if (window.RSPlay) RSPlay.pause(); setT(Number(this.value)); };
      }
    },
    /**
     * 每次切到本视图：确保外壳已建，再决定用缓存重画还是重新取数。
     * @param {Object} app 主控状态对象
     * @returns {void}
     * 副作用：首次进入时 GET /api/records（120s 超时，是最大的聚合响应之一）。
     * 边界：后端软失败 ok:false（未导出数据集）走 then 分支并把 r.error 写进画布；
     *       网络/超时失败走 reject 分支写 e.message —— 两条路径都给出中文提示，不留白屏。
     */
    onShow: function (app) {
      this.onConfig(app);
      // 先注册 adapter（数据未就绪时 range() 返回 null，HUD 置灰）；数据到了再注册一次。
      attachPlay();
      if (cache) { initRange(); paint(); attachPlay(); return; }
      API.records().then(function (r) {
        var el = document.getElementById('rs-sa-canvas');
        if (r.ok === false) { if (el) el.innerHTML = '<div class="empty err">' + RSUtil.esc(r.error) + '</div>'; return; }
        cache = r;
        initRange();
        paint();
        attachPlay();                     // 数据就绪 → HUD 由灰变可用
      }, function (e) {
        var el = document.getElementById('rs-sa-canvas');
        if (el) el.innerHTML = '<div class="empty err">加载失败：' + RSUtil.esc(e.message) + '</div>';
      });
    },
    /**
     * 离开视图：暂停并注销 adapter。
     * 视图被切走后 DOM 仍留在 MDI 里，不暂停的话总线会继续对隐藏面板做大重绘（I3）；
     * 注销时**不清零总线时刻**，切回来时由 attach() 把上次位置交还本视图（I4）。
     */
    onHide: function () {
      if (window.RSPlay) { RSPlay.pause(); RSPlay.detach('stationanim'); }
    },
    /**
     * 面板尺寸变化：重画一次。
     * 画布宽度是按容器宽度现算的（见 paint 里的 W），所以必须重绘才能跟上新的列宽。
     */
    setSize: function () { if (cache) paint(); },
    /**
     * 本视图由回放总线驱动，不随主状态刷新；这里只保证 adapter 仍挂在总线上
     * （重载数据集后 reset() 会清空注册表，靠这里重新接上，否则 HUD 会永久置灰）。
     */
    render: function () { attachPlay(); },

    /** 供 RSPlay.reset() 在数据整体替换后重新接上本视图（§9「必须能重新 attach」） */
    attachPlay: attachPlay
  };

  /**
   * 各站到发时刻（去重升序）——「事件点」档的事件点序列。
   * 只在 cache 换掉时重算一次（⑧ 有几千个点，每次 step 都扫一遍会卡）。
   * @returns {number[]}
   */
  function events() {
    if (EVENTS) return EVENTS;
    var out = [], seen = {};
    var list = ((cache && cache.trainRecords) || {}).list || [];
    list.forEach(function (t) {
      (t.stops || []).forEach(function (s) {
        if (!s.arrive) return;                       // 0 = 未落在仿真窗口内，与 initRange 同口径
        var a = s.arrive, b = s.depart || s.arrive;
        if (!seen[a]) { seen[a] = 1; out.push(a); }
        if (!seen[b]) { seen[b] = 1; out.push(b); }
      });
    });
    out.sort(function (x, y) { return x - y; });
    EVENTS = out;
    return out;
  }

  /**
   * 把本视图注册为回放总线当前 adapter（幂等：同 key 重复注册 = 覆盖）。
   * @returns {void}
   */
  function attachPlay() {
    if (!window.RSPlay) return;
    RSPlay.attach('stationanim', {
      label: '车站上下车动画',
      ticks: true,                                   // 支持「1 仿真秒」档
      range: function () { return cache ? { t0: M.tMin, t1: M.tMax } : null; },
      steps: function () { return { sample: 1, event: events() }; },
      get: function () { return M.tF; },             // 浮点：保留小数进度（I2）
      seek: function (t) { setT(t); },
      step: function (d) { setT(RSPlay.gridNext(this, this.get(), d)); },
      align: function () { setT(Math.round(M.tF)); } // 1 秒格
    });
    RSPlay.setSpeed(Number(M.speed) || 1);
  }

  /* ------------------------------------------------------ 时间轴（取窗口） */
  /**
   * 从列车记录里求出整个仿真时间窗 [tMin, tMax] 并写进滑动条。
   * @returns {void}
   * 副作用：改写 M.tMin / M.tMax / M.t 与 #rs-sa-range 的 min / max / value。
   * 细节：
   *   · 判据用 `if (s.arrive)` 的真值形式，因为 arrive 为 0 表示"该停站未落在仿真窗口内"
   *     （后端 analysis.py 的 C7 偏差比对用的是同一口径），这类记录必须跳过，
   *     否则会算出一个假的 0 秒起点；
   *   · 终点取 depart || arrive（缺 depart 时退化成到站时刻那一瞬间）；
   *   · 一条有效记录都没有时 isFinite(lo) 为假，兜底成 0..1 而不是 Infinity，
   *     避免滑动条的 min > max 导致浏览器把 value 归零、播放器立刻卡死在末尾。
   */
  function initRange() {
    var tr = (cache.trainRecords || {}).list || [];
    var lo = Infinity, hi = 0;
    tr.forEach(function (t) {
      (t.stops || []).forEach(function (s) {
        if (s.arrive) { lo = Math.min(lo, s.arrive); hi = Math.max(hi, s.depart || s.arrive); }
      });
    });
    if (!isFinite(lo)) { lo = 0; hi = 1; }
    EVENTS = null;                       // 窗口变了 → 事件点缓存作废（下次 steps() 重算）
    M.tMin = lo; M.tMax = hi; M.tF = lo; M.t = lo;
    var r = document.getElementById('rs-sa-range');
    if (r) { r.min = lo; r.max = hi; r.value = lo; }
  }

  /**
   * 设置当前播放时刻并重画。
   * @param {number} t 目标时刻（可为小数；内部四舍五入并夹到 [tMin, tMax]）
   * @returns {void}
   * 这是播放器的**唯一"写时间"入口**：首/末按钮、进度条、rAF 循环都调它。
   * 取整的原因：引擎导出的时刻是整秒粒度，保留小数只会让标签跳字。
   * 回写滑动条前判断 activeElement !== r，避免和用户的手指打架（同 ② 站台回放的处理）。
   */
  function setT(t) {
    // 【必须保留小数进度 M.tF —— 与 ② 站台回放同一个实测缺陷】
    // 播放循环每帧做 t += dt × speed。若这里先把结果 Math.round 写回 M.t，
    // 下一帧就从整数起算，dt×speed < 0.5 的慢速档每帧加 0 再取整回原值 → 画面永远不动。
    // ⑦ 的速度档是 10/30/60/120/300，其中 **10 刻/秒**（dt×speed≈0.17）正是这种情况。
    M.tF = RSUtil.clamp(t, M.tMin, M.tMax);
    var it = Math.round(M.tF);
    var r = document.getElementById('rs-sa-range');
    if (r && document.activeElement !== r) r.value = it;
    if (it === M.t) { if (window.RSPlay) RSPlay.sync(); return; }
    M.t = it;
    paint();
    // 视图内仍有直接改时间的地方（拖进度条 / 首末按钮 / 总线 seek），
    // 在唯一 setter 末尾把总线缓存追平（§19.2 修正 2）；sync 受 S.silent 保护，不会递归。
    if (window.RSPlay) RSPlay.sync();
  }

  /* ------------------------------------------------- 回放总线（RSPlay）适配
     【本轮改造】原来这里的 togglePlay/loop 是本视图自己的 rAF 时钟（四个时钟之一，I1）。
     现在播放/暂停/单步/首末全部由 playback.js 的总线驱动；页内按钮 id 全部保留，
     onclick 只留一行业务调用。好处：切视图时刻连续（I4）、慢速档不再被取整抹平（I2）、
     ⑦ 终于有了"暂停后挪一格"（新增 rs-sa-prev / rs-sa-next）。
     ------------------------------------------------------------------------ */
  /**
   * 播放 / 暂停（薄代理）。按钮文案由总线统一写回（HUD 与页内同源）。
   * @param {boolean} [force] 省略时切换；true 强制播、false 强制停
   */
  function togglePlay(force) {
    if (!window.RSPlay) return;
    if (force === undefined) RSPlay.toggle();
    else if (force) RSPlay.play();
    else RSPlay.pause();
  }

  // 当前时刻各站状态：候车人数（取所在阶段的 poolAvg 作基线 + 该站的到发事件修正）与刚刚到站的列车
  /**
   * 汇总时刻 T 的"全站状态快照"：各站的当阶段客流 +0 此刻正在站内停留的列车。
   * @param {number} T 仿真秒（当前播放时刻）
   * @returns {{stations: Object[], events: Object[]}}
   *   stations[i] = {station, poolAvg, poolPeak, avgWait, arrivals, boardings,
   *                  alightings, stage}（stage 是 "t0–t1" 文案，找不到阶段时为 '—'）
   *   events[j]   = {trainID, direction, station, arrived, departs, boarded,
   *                  alighted, onboard}（此刻停在站内的每一个"列车×车站"组合）
   * 这是渲染的唯一数据入口，paint() 只负责把它画出来。
   *
   * 实现要点（为什么这样写）：
   *   · 站台人数取"所在阶段的 poolAvg"而不是逐刻真实人数 —— 引擎只把**分阶段聚合**
   *     （stageSeconds 分箱）随数据集导出，逐刻的 pool 序列在 series.json 里、
   *     没有车站维度的阶段统计。所以同一个阶段内环的大小是恒定的，
   *     只在阶段边界跳变；宁可如实呈现阶段均值，也不插值虚构一条曲线。
   *   · 找阶段的循环里用闭区间 T >= t0 && T <= t1 并 break：阶段互不重叠且按时间升序，
   *     取第一个命中的即可（相邻阶段首尾相接时优先落在前一个阶段）。
   *   · 找"当前站内列车"用 T >= arrive && T <= (depart || arrive)：depart 缺失时
   *     退化成到站的那一瞬间，至少不会把该站整段丢掉。
   *   · 复杂度是 O(站数²)：每个站都线性扫一遍 flow.stations 找自己那条记录。
   *     站数硬编码为 20，代价可忽略，因此没有为它建索引 —— 但若要扩展到成百上千站，
   *     这里必须改成先建一次 station → stages 的 Map。
   */
  function stateAt(T) {
    var flow = cache.stationFlow || {};
    var n = (cache.meta || {}).stationCount || 20;
    var out = [];
    for (var s = 1; s <= n; s++) {
      var stg = null;
      var f = null;
      (flow.stations || []).forEach(function (x) { if (x.station === s) f = x; });
      if (f) {
        for (var i = 0; i < f.stages.length; i++) {
          if (T >= f.stages[i].t0 && T <= f.stages[i].t1) { stg = f.stages[i]; break; }
        }
      }
      out.push({
        station: s,
        poolAvg: stg ? (stg.poolAvg || 0) : 0,
        poolPeak: stg ? (stg.poolPeak || 0) : 0,
        avgWait: stg ? (stg.avgWait || 0) : 0,
        arrivals: stg ? (stg.arrivals || 0) : 0,
        boardings: stg ? (stg.boardings || 0) : 0,
        alightings: stg ? (stg.alightings || 0) : 0,
        stage: stg ? (stg.t0 + '–' + stg.t1) : '—'
      });
    }
    // 当前时刻正在站内停留的列车（arrive <= T <= depart）
    // 注意 boarded / alighted / onboard 是**该停站整段窗口的汇总值**（引擎按站汇总），
    // 不是"此刻已经上了多少人"；所以气泡在一次停站期间数字恒定，这是数据口径而不是卡顿。
    var events = [];
    ((cache.trainRecords || {}).list || []).forEach(function (t) {
      (t.stops || []).forEach(function (sp) {
        if (T >= sp.arrive && T <= (sp.depart || sp.arrive)) {
          events.push({ trainID: t.trainID, direction: t.direction, station: sp.station,
                        arrived: sp.arrive, departs: sp.depart, boarded: sp.boarded,
                        alighted: sp.alighted, onboard: sp.onboard });
        }
      });
    });
    return { stations: out, events: events };
  }

  /* ------------------------------------------------------ 数据 → 视觉的两个访问器 */
  /* 把"人数 → 环半径 / 环颜色"这两条映射集中成两个纯函数，供 paint() 里的 d3 数据绑定
     直接当访问器用（.attr('r', ringRadius)）。改造前这两条映射是内联在字符串拼接里的，
     既不好读，也没法被别的图层复用。 */
  /**
   * 候车人数环半径：按 sqrt 缩放（人对面积的感知），夹在 5..21 px。
   * 下限保证空站也看得见，上限防止大站把线路和邻近站点压住。
   * @param {{poolAvg:number}} d 某站当阶段状态
   * @returns {number} 像素半径
   */
  function ringRadius(d) { return 5 + Math.min(16, Math.sqrt(Math.max(0, d.poolAvg)) * 1.5); }
  /**
   * 环颜色：当阶段站台平均在场人数 ÷ 安全容量 → 语义色。
   * 分母用 max(1,..) 防除零；四级阈值（0.3 / 0.6 / 1.0）与 RSChart 的拥挤度色板**同源**
   * （改造前这里内联了 4 个十六进制色值，与其它视图各写一份 —— 现在一律走色板函数）。
   * @param {{poolAvg:number}} d 某站当阶段状态
   * @returns {string} 颜色字符串
   */
  function ringColor(d) { return RSChart.congestionColor(d.poolAvg / Math.max(1, M.safeCap)); }

  /* ------------------------------------------------------------------ 渲染 */
  /**
   * 把时刻 M.t 的"全站状态快照"画成一幅 SVG（20 个车站节点 + 候车人数环 + 列车气泡），
   * 同时重建右侧信息栏。
   * @returns {void}
   * 副作用：写 #rs-sa-canvas 的 innerHTML（整幅 SVG）、#rs-sa-tick 的时刻标签、
   *        #rs-sa-side 的三张信息卡。
   * 边界：未加载数据（cache 为空）或画布容器不存在时直接返回。
   *
   * 布局（为什么是"斜向梯级"而不是一条水平线）：
   *   车站编号同时驱动 X 与 Y —— X 从左到右排 1..n 站（线网走向），
   *   Y 同时按站号在垂直方向错开半个行距。若只按 X 排成一条直线，
   *   相邻站的"上下车气泡"（宽 96px）会互相压住，20 站根本读不出来。
   * 保真原则：每个画面都取"该时刻所在阶段"的引擎聚合量，不做任何插值或虚构队列长度。
   */
  /**
   * 渲染当前时刻的车站客流图，并刷新右侧信息栏。
   *
   * 【布局为什么从"斜向梯级"改成"水平线路 + 双向柱"】
   *   旧版把站号同时映射到 X 和 Y，画成一条斜向梯级：20 个站沿对角线排开，
   *   画布高度被拉到 120+26n（≈640px），既浪费纵向空间，又看不出"这是一条线"；
   *   环、列车条、气泡全挤在同一条斜线上，读起来像散点图而不是线路图。
   *   现在改成轨道交通惯用的示意图（等价于 ECharts 的"双轴柱 + 线路"，d3 的 band scale）：
   *     · 一条水平线路基线，20 站等距排列，一眼看出"单线 20 站"；
   *     · 环 = 该站当阶段在场人数（面积 ∝ 人数），颜色 = 占安全容量的比例；
   *       虚线圆 = "满容量时的环大小"，环超过它即为超容；
   *     · 上方蓝柱 = 上车人数，下方琥珀柱 = 下车人数（双向柱，供需一眼可比）；
   *     · 列车用带方向色的小方块贴在基线上（上行贴上、下行贴下）；
   *     · 顶部一行图注写清口径，底部只标 5 个刻度，避免 20 个标签互相压。
   *   d3 仍是 data-join（按站号/车次作 key）：每帧只更新属性，不重建节点。
   * @returns {void}
   */
  function paint() {
    var host = document.getElementById('rs-sa-canvas');
    if (!host || !cache) return;
    var n = (cache.meta || {}).stationCount || 20;
    var S = stateAt(M.t);
    var el = document.getElementById('rs-sa-tick');
    if (el) el.textContent = 'T = ' + RSUtil.hms(M.t) + ' / ' + RSUtil.hms(M.tMax);

    /* ---------------- 尺寸与比例尺 ---------------- */
    var W = Math.max(720, ((host.clientWidth || 900) - 16));
    // 高度跟随容器：下限 360 保证"图注 + 双向柱 + 刻度"三层不打架；
    // 容器在首帧可能还没定高，paint 末尾会补一次重绘（见 host.innerHTML 之后）。
    var H = Math.max(360, Math.min(560, (host.clientHeight || 380) - 6));
    var PAD_L = 46, PAD_R = 46;
    var midY = H * 0.5;
    var step = n > 1 ? (W - PAD_L - PAD_R) / (n - 1) : 0;
    var xOf = function (st) { return PAD_L + (st - 1) * step; };

    // 半径标尺：分母取"全站最大在场人数"，让站与站的差异看得出来。
    // 容量**不参与半径**（否则 270 人的容量会把几十人的环全压成小点），
    // 容量改用颜色（占容比例）+ 最热站下方一行"占容 X%"表达。
    var maxPool = 1, maxUp = 1, maxDown = 1;
    S.stations.forEach(function (s) {
      if (s.poolAvg > maxPool) maxPool = s.poolAvg;
      if (s.boardings > maxUp) maxUp = s.boardings;
      if (s.alightings > maxDown) maxDown = s.alightings;
    });
    var rOf = function (v) { return 4 + 20 * Math.sqrt(Math.max(0, v) / maxPool); };

    /* ---------------- SVG 根 ---------------- */
    var svg = RSD3.svgRoot(W, H, 'pf-svg');
    svg.append('rect').attr('x', 0).attr('y', 0).attr('width', W).attr('height', H).attr('fill', '#ffffff');

    /* ---------------- 线路基线 ---------------- */
    // 粗底 + 白色细虚线：与 ⑱ 宏观推演的轨道同一套画法，保持"同一条线"的视觉语言
    svg.append('line').attr('x1', PAD_L - 22).attr('x2', W - PAD_R + 22)
      .attr('y1', midY).attr('y2', midY)
      .attr('stroke', '#dbe6f7').attr('stroke-width', 10).attr('stroke-linecap', 'round');
    svg.append('line').attr('x1', PAD_L - 22).attr('x2', W - PAD_R + 22)
      .attr('y1', midY).attr('y2', midY)
      .attr('stroke', '#ffffff').attr('stroke-width', 1.4).attr('stroke-dasharray', '7 9').attr('opacity', .9);

    /* ---------------- 双向柱（上：上车 / 下：下车） ---------------- */
    // 柱底固定在中线上下各 30px（避让最大环半径 24）；柱高同时受"半个画布"和
    // "图注下方可用空间"约束，避免柱子顶到图注上（旧版这里就是糊在一起）
    var barBase = 30;
    var barMax = Math.max(36, Math.min(H * 0.34, midY - 72));
    var gBar = svg.append('g').attr('class', 'sa-bars');
    var upBars = gBar.selectAll('rect.sa-bar-up')
      .data(S.stations, function (d) { return d.station; })
      .join('rect').attr('class', 'sa-bar-up');
    // 0 值不画：保留 1.5px 的"短横"会在基线上排成一串噪声虚线（实测很难看）
    upBars
      .attr('x', function (d) { return RSD3.r1(xOf(d.station) - 7); })
      .attr('width', 14).attr('rx', 3)
      .attr('y', function (d) { return RSD3.r1(midY - barBase - barMax * (d.boardings / maxUp)); })
      .attr('height', function (d) { return RSD3.r1(d.boardings > 0 ? Math.max(3, barMax * (d.boardings / maxUp)) : 0); })
      .attr('fill', '#2563eb').attr('fill-opacity', .82);
    var downBars = gBar.selectAll('rect.sa-bar-down')
      .data(S.stations, function (d) { return d.station; })
      .join('rect').attr('class', 'sa-bar-down');
    downBars
      .attr('x', function (d) { return RSD3.r1(xOf(d.station) - 7); })
      .attr('width', 14).attr('rx', 3)
      .attr('y', function (d) { return RSD3.r1(midY + barBase); })
      .attr('height', function (d) { return RSD3.r1(d.alightings > 0 ? Math.max(3, barMax * (d.alightings / maxDown)) : 0); })
      .attr('fill', '#f59e0b').attr('fill-opacity', .82);

    /* ---------------- 最热站的占容标注 ---------------- */
    // 容量不画成"虚线圈"（半径标尺不同，画上去会被误读成同一把尺）；
    // 改成右下角一行汇总：最挤的站 + 占容比例，同时把"安全容量"口径写出来。
    var hottest = S.stations.slice().sort(function (a, b) { return b.poolAvg - a.poolAvg; })[0];
    if (hottest) {
      var hRatio = (hottest.poolAvg / Math.max(1, M.safeCap));
      var hColor = hRatio >= 1 ? '#b91c1c' : hRatio >= .85 ? '#b45309' : '#0f9d63';
      svg.append('text').attr('x', W - 8).attr('y', H - 24).attr('text-anchor', 'end')
        .attr('font-size', 10).attr('font-weight', 600).attr('fill', hColor)
        .text('最挤：' + hottest.station + ' 站 ' + hottest.poolAvg + ' 人 · 占安全容量 ' +
              Math.round(hRatio * 100) + '%（' + M.safeCap + ' 人）');
    }

    /* ---------------- 车站环 ---------------- */
    var gSta = svg.append('g').attr('class', 'sa-stations');
    var rings = gSta.selectAll('circle.sa-ring')
      .data(S.stations, function (d) { return d.station; })
      .join('circle').attr('class', 'sa-ring');
    rings
      .attr('cx', function (d) { return RSD3.r1(xOf(d.station)); })
      .attr('cy', midY)
      .attr('r', function (d) { return RSD3.r1(rOf(d.poolAvg)); })
      .attr('fill', function (d) { return ringColor(d); })
      .attr('fill-opacity', 0.18)
      .attr('stroke', function (d) { return ringColor(d); })
      .attr('stroke-width', 2.2);
    rings.each(function (d) {
      var tip = this.querySelector('title');
      if (!tip) {
        tip = document.createElementNS('http://www.w3.org/2000/svg', 'title');
        this.appendChild(tip);
      }
      tip.textContent = '站' + d.station + '｜阶段 ' + d.stage + '｜平均在场 ' + d.poolAvg + ' 人｜峰值 ' +
        d.poolPeak + ' 人｜平均候车 ' + d.avgWait + ' s｜到达 ' + d.arrivals +
        '｜上车 ' + d.boardings + '｜下车 ' + d.alightings;
    });
    // 站号写在环里（白字压在浅色填充上更好读；环很小时用深色小字）
    gSta.selectAll('text.sa-id')
      .data(S.stations, function (d) { return d.station; })
      .join('text').attr('class', 'sa-id')
      .attr('x', function (d) { return RSD3.r1(xOf(d.station)); })
      .attr('y', midY + 3.2)
      .attr('text-anchor', 'middle').attr('font-size', 9).attr('font-weight', 600)
      .attr('fill', function (d) { return rOf(d.poolAvg) > 11 ? '#ffffff' : '#101828'; })
      .text(function (d) { return d.station; });

    /* ---------------- 列车（贴在中线上，按方向上下错开） ---------------- */
    var gEvt = svg.append('g').attr('class', 'sa-events');
    var evs = gEvt.selectAll('g.sa-ev')
      .data(S.events, function (d) { return d.trainID + '-' + d.station; })
      .join(function (enter) {
        var g = enter.append('g').attr('class', 'sa-ev');
        g.append('rect').attr('class', 'sa-train').attr('width', 18).attr('height', 9)
          .attr('rx', 2.5).attr('stroke', '#fff').attr('stroke-width', 1);
        g.append('text').attr('class', 'sa-trainid').attr('text-anchor', 'middle')
          .attr('font-size', 7).attr('fill', '#fff');
        g.append('title');
        return g;
      });
    evs.attr('transform', function (d) {
      return 'translate(' + RSD3.r1(xOf(d.station) - 9) + ',' + RSD3.r1(midY + (d.direction > 0 ? -15 : 6)) + ')';
    });
    evs.select('rect.sa-train').attr('fill', function (d) { return d.direction > 0 ? '#1d4ed8' : '#7c3aed'; });
    evs.select('text.sa-trainid').attr('x', 9).attr('y', 7).text(function (d) { return d.trainID; });
    evs.select('title').text(function (d) {
      return '列车#' + d.trainID + '（' + (d.direction > 0 ? '上行' : '下行') + '）停站 ' +
        RSUtil.hms(d.arrived) + '–' + RSUtil.hms(d.departs) +
        '｜上车 ' + d.boarded + ' 下车 ' + d.alighted + ' 发车载客 ' + d.onboard;
    });

    /* ---------------- 图注与刻度 ---------------- */
    // 图注用短标签：4 条长句会撞上右上角的时间说明（旧版实测就是这样糊成一片）
    var g = [
      { c: '#2563eb', t: '上车' },
      { c: '#f59e0b', t: '下车' },
      { c: '#0f9d63', t: '在场（环面积）' },
      { c: '#ef4444', t: '占容 ≥ 85% 转橙红' }
    ];
    var lx = 8;
    g.forEach(function (it) {
      svg.append('rect').attr('x', lx).attr('y', 12).attr('width', 9).attr('height', 9).attr('rx', 2).attr('fill', it.c);
      svg.append('text').attr('x', lx + 13).attr('y', 20).attr('font-size', 9.5).attr('fill', '#75808f').text(it.t);
      lx += 22 + it.t.length * 9.6;
    });
    // 底部刻度：只标 1 / 5 / 10 / 15 / 20，20 个标签会互相压
    var ticks = [1, Math.round(n * 0.25), Math.round(n * 0.5), Math.round(n * 0.75), n];
    var uniq = ticks.filter(function (v, i) { return v >= 1 && ticks.indexOf(v) === i; });
    uniq.forEach(function (v) {
      svg.append('line').attr('x1', RSD3.r1(xOf(v))).attr('x2', RSD3.r1(xOf(v)))
        .attr('y1', midY + 10).attr('y2', midY + 16).attr('stroke', '#cbd5e1');
      svg.append('text').attr('x', RSD3.r1(xOf(v))).attr('y', H - 8)
        .attr('text-anchor', 'middle').attr('font-size', 9).attr('fill', '#94a3b8').text(v + ' 站');
    });
    // 阶段/时刻说明放回右上角（图注已缩短，不再冲突），提醒这是"阶段聚合"而不是瞬时值
    svg.append('text').attr('x', W - 8).attr('y', 20).attr('text-anchor', 'end')
      .attr('font-size', 9.5).attr('fill', '#94a3b8')
      .text('阶段聚合（900s）· T = ' + RSUtil.hms(M.t));

    host.innerHTML = RSD3.serialize(svg);
    // 首帧时容器可能还没定高（clientHeight 偏小），量到更大的高度就补画一次。
    // 用 data-fixh 记录已用高度，避免"越画越高"的抖动。
    var wantH = Math.max(360, Math.min(560, host.clientHeight - 6));
    if (Math.abs(wantH - H) > 16 && host.getAttribute('data-fixh') !== String(wantH)) {
      host.setAttribute('data-fixh', String(wantH));
      setTimeout(paint, 40);
    }

    /* ---------------- 右侧信息栏 ---------------- */
    var side = document.getElementById('rs-sa-side');
    if (side) {
      var h = '<div class="pf-doorcard"><b>当前时刻 T = ' + RSUtil.hms(M.t) + '</b>' +
              '<div>窗口 ' + RSUtil.hms(M.tMin) + ' … ' + RSUtil.hms(M.tMax) + '</div></div>';
      h += '<div class="pf-doorcard"><b>站内列车 ' + S.events.length + ' 列</b>';
      if (!S.events.length) h += '<div class="ana-note">本时刻无列车停站</div>';
      S.events.forEach(function (e) {
        h += '<div>列车 #' + e.trainID + '（' + (e.direction > 0 ? '上行' : '下行') + '）· 站' + e.station +
             '：上车 <b>' + e.boarded + '</b> · 下车 <b>' + e.alighted + '</b> · 发车载客 <b>' + e.onboard + '</b></div>';
      });
      h += '</div>';
      // 列名 → 引擎字段：在场 = poolAvg（阶段平均）、峰值 = poolPeak（C3 判据）、
      // 候车 = avgWait（秒，取 0 位小数）、上车 = boardings、下车 = alightings
      h += '<div class="pf-doorcard"><b>各站当阶段客流</b><div class="ana-scroll" style="max-height:420px">' +
           '<table class="tbl" style="width:100%"><thead><tr><th>站</th><th>在场</th><th>峰值</th><th>候车</th><th>上车</th><th>下车</th></tr></thead><tbody>';
      S.stations.forEach(function (s) {
        h += '<tr><td class="c">' + s.station + '</td><td>' + s.poolAvg + '</td><td>' + s.poolPeak + '</td>' +
             '<td>' + RSUtil.num(s.avgWait, 0) + '</td><td>' + s.boardings + '</td><td>' + s.alightings + '</td></tr>';
      });
      h += '</tbody></table></div></div>';
      side.innerHTML = h;
    }
  }

  // 视图注册表按全局名 ViewStationAnim 取用本对象（见 main.js::resolveViewImpl）
  return view;
})();
