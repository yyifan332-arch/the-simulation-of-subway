/* ============================================================================
   viewConflict.js —— ⑬ 冲突识别与疏解（课题的"内置冲突识别 + 自动疏解"）

   边界（界面上必须写清）：
     · 冲突识别 = 在 **test01 引擎的真实产出**上做约束校核（安全间隔 / 列车容量 /
       候车区安全容量 / 服务中断），并如实列出**后端未建模**的两类约束（折返·车底周转、区间通过能力）。
     · 疏解 = 规则式方案生成；其中「停运受影响列车」可通过引擎的事件43 **真正执行并重跑**，
       其余方案是建议（需引擎提供指令通道）。
   ============================================================================ */
/* ----------------------------------------------------------------------------
   【文件定位】
     视图层第 ⑭ 号文档（main.js 注册键 conflict → 由 main.js 生成的容器
     <div class="mpane" id="view-conflict">，该容器同时也是 RSApp 的 MDI 文档之一）。
     由 main.js 的 resolveViewImpl() 按全局名 ViewConflict 取用，生命周期钩子
     与其他 15 个视图一致（onConfig / onShow / onHide / setSize / render）。
     本文件是**唯一**消费冲突类接口的地方，且全部取数都经 window.API（视图禁止自己 fetch）：
       · API.conflicts(over)  GET  /api/conflicts          —— 7 类约束校核（analysis.py::conflicts）
       · API.resolve(over)    GET  /api/conflicts/resolve   —— 规则式疏解方案（analysis.py::resolve）
       · API.records()        GET  /api/records             —— 仅"动态预案"里找目标列车时用
       · API.engineRun(p)     POST /api/engine/run          —— "执行并重跑"，唯一有副作用的调用
     依赖的全局对象：RSUtil（esc/num/选择器）、RSChart.kpis（KPI 卡组）、
     TableFit.scheduleAll（表格列宽自适应）、RSApp（toast / modal / closeModal / loadAll）、
     以及跨视图的 ViewScenario.applyRunParams（把疏解参数回填到 ⑩ 仿真配置表单）。
     被谁调用：main.js 切视图时调 onShow；viewScenario.js 在引擎重跑成功后调
     ViewConflict.invalidate() 丢弃本视图缓存（数据集换了，旧校核结论即作废）。
     注：本文件头部标题沿用了早期视图编号（⑬），当前注册表口径见 main.js::RS_VIEW_META
     中的 conflict（n = '⑭'）。

   【要解决的问题】
     "冲突识别 + 自动疏解"是课题的硬指标，但它必须建立在**真实仿真产出**上。
     所以本视图只做三件事，并把能力边界直接写在界面上：
       ① 校核：如实呈现后端 analysis.py 的 7 类约束结论（其中 C5/C6 是"后端未建模"，
          按课题要求照样列出来并标注需要扩展引擎，而不是编一个数糊过去）；
       ② 疏解：把后端给出的规则式方案翻译成**引擎主机参数**；
       ③ 闭环：把参数真的投给引擎重跑一次，再回来重新校核，形成
          "识别 → 疏解 → 重跑 → 再识别"的闭环。
     单独成文件（而不是塞进 ⑩ 或 ⑯）的原因：它是前端里唯一会**反向驱动引擎**的视图，
     取数、渲染、写回三件事耦合紧密，且必须让用户看清"到底改了什么参数"。

   【对外契约 / 数据结构】
     全局名：window.ViewConflict（对象字面量 view，见文件末尾 return view）。
     · GET /api/conflicts（analysis.py::conflicts）返回：
         ok            true；false 表示尚未导出数据集（此时 error 给中文原因）
         constraints   本次生效的阈值：minHeadwaySec / minTurnaroundSec /
                       trainRefCapacity / platformSafetyCapacity / maxLoadFactor / stageSec
         items[]       逐条冲突：code（C1..C7）/ severity（high|medium|low|ok|nodata|na）/
                       category / where / detail / advice / at（仿真秒，信息项可能没有）/
                       value / threshold / actionable
         counts        { high, medium, ok, nodata, na } —— KPI 卡直接读这几个数
                       注意 nodata ≠ na：nodata 是"引擎/主机能算、本次窗口测不出"
                       （C5 折返未形成接续），na 是"引擎根本没建模"（C6 区间通过能力）
         compare       { previous, current, delta } —— 上一次运行与本次的服务指标对比
                       （数据源是引擎主机的 _PREV_SNAPSHOT；没跑过第二次则为 null）
         note          后端写的口径说明（"阈值是分析参数，不是引擎输出"），原样展示
     · GET /api/conflicts/resolve（analysis.py::resolve）返回：
         ok / plans[] / constraints / conflictSummary / note
         plans[]       name / for / action / delta / effect / feasible / why /
                       runParams（可直接投给引擎主机；null 表示不可执行）/
                       dynamic（'offline' 表示参数要由前端按当前断面现场生成）
     本视图自有状态：cf（校核结果缓存）、rs（疏解方案缓存）、over（表单里的 4 个阈值）。
     严重度 → 中文名/配色的映射只有一处（SEV），改配色只改那里。

   【注意事项】
     · 本视图**不做任何本地计算**：条数、严重度、依据、建议全部来自后端，
       前端只负责分组、着色、拼表。要改判定口径必须改 server/analysis.py。
     · 阈值是**分析参数**（前端可调），不是引擎输出；调阈值只会改变"算不算冲突"，
       不会改变引擎已经跑出来的数据 —— 所以表单标题里必须写清这一点。
     · "执行并重跑"会覆盖引擎产物 dataset.json（属于破坏性操作），因此必须经
       RSApp.modal 二次确认，并在成功后让全局快照与其它视图一起刷新。
     · 所有拼进 innerHTML 的后端文本（错误信息、方案名、冲突描述、note）都必须过
       RSUtil.esc()：它们属于外部数据，未净化会破坏 DOM 结构。
     · 全文件保持 ES5 语法风格（var + function，不引入箭头函数 / 模板字符串 / const），
       与工作台其余前端文件一致：index.html 用普通 script 标签直接加载，不经过编译。
   ---------------------------------------------------------------------------- */
var ViewConflict = (function () {
  // 两份接口结果的会话级缓存（本视图是单例，切视图不会丢）：
  //   cf = /api/conflicts 的原文（校核清单 + KPI 计数 + 疏解前后对比）
  //   rs = /api/conflicts/resolve 的方案表
  // 之所以要缓存：后端校核要现场重算（接口超时上限 120s），而切视图是很频繁的操作。
  // 失效时机只有两处 —— 上层调 invalidate()（引擎重跑后），或用户点「重新校核」。
  var cf = null, rs = null;
  // 冲突校核的 4 个可调阈值（**分析参数**，不是引擎输出）。
  // 键名必须与后端 analysis.py::DEFAULT_CONSTRAINTS 对齐，否则 _constraints() 会静默忽略该项：
  //   minHeadwaySec          同站同向相邻列车「到站」最小间隔（C1 安全行车），单位 s
  //   trainRefCapacity       列车参考定员（C2 满载率的分母），单位 人/列
  //   platformSafetyCapacity 候车区安全容量（C3），默认 270 人 = 0.5 人/m² × 540 m²
  //   maxLoadFactor          满载率告警阈值（C2），> 1.0 才算超员
  // 后端还支持 minTurnaroundSec（折返作业时间下限，默认 180 s），它现在真的被 C5 用上了
  // （读 dataset.scenario.constraints 的 turnaroundMin / turnaroundMatched）。
  // 但本表单不暴露它：C5 的口径是"主机事后解算"，不是"引擎调度时的硬约束"，
  // 放在这里会让人以为改它能让引擎避让折返 —— 那是 ⑩ 的参数面该管的事。
  var over = { minHeadwaySec: 120, trainRefCapacity: 2000, platformSafetyCapacity: 270, maxLoadFactor: 1.0 };

  // 严重度 → [中文名, 前景色, 背景色]。取值域与后端 analysis.py 的 order 表一致：
  //   high 高 / medium 中 / low 低 / ok 正常 / nodata 本次窗口测不出 / na 后端未建模。
  // na 与 nodata 必须分开：na = "引擎根本没建模"（如区间通过能力 C6）；
  // nodata = "引擎/主机能算，但本次仿真窗口内的数据不足以测定"（如 C5 折返未形成接续）。
  // 此前 C5 被后端写死成 na，又被这里渲染成"后端未建模"，等于把"能校核"说成"不支持"。
  // 实务上只会出现 high / medium / ok / nodata / na（low 目前没有产生点）；
  // 查不到时统一退化为 SEV.ok，避免渲染出 undefined 配色。
  var SEV = {
    high: ['高', '#a00', '#fdeeee'],
    medium: ['中', '#a86400', '#fdf6e3'],
    ok: ['正常', '#16720f', '#eaf7ea'],
    nodata: ['本次窗口未测定', '#7a5c00', '#fbf3dd'],
    na: ['后端未建模', '#666', '#eeeeee']
  };

  /**
   * 视图实现对象（RSApp/RSLayout 约定的五钩子）。
   * 本视图不是工厂而是单例写法：模块内的 cf / rs / over 在整个会话中持续存在，
   * 因此切走再切回来时用户调的阈值、上次的校核结论都还在。
   */
  var view = {
    /**
     * 首次装配：幂等写入视图外壳（用 data-built 属性防重复），并绑定两个动作按钮。
     * @param {Object} app 主控状态对象；本视图不读它的字段，仅为保持钩子签名统一
     * @returns {void}
     * 副作用：写 #view-conflict 的 innerHTML；给 #rs-cf-go / #rs-cf-rs 挂 onclick。
     * 表单初值就取后端 DEFAULT_CONSTRAINTS 的默认值，改这里等于同时改前后端默认口径，
     * 因此**只装配一次**（后续 onShow 走 onConfig 也不会覆盖用户已经调过的值）。
     */
    onConfig: function (app) {
      var host = document.querySelector('#view-conflict');
      if (host && !host.getAttribute('data-built')) {
        host.setAttribute('data-built', '1');
        // 参考定员默认取当前数据集的**列车定员**（yyf 2000 人），不再写死 200：
        // 200 当分母会把 473/2000 的断面算成 2.37 倍满载，制造整页假 high。
        var capDefault = (app && app.data && app.data.overview &&
                          app.data.overview.trainCapacity) || 2000;
        over.trainRefCapacity = capDefault;
        host.innerHTML =
          '<div class="ana-title">冲突识别与自动疏解<span class="ana-note">阈值可调</span></div>' +
          '<div class="frm">' +
          '<div class="fld"><label>最小追踪间隔（s）</label><input type="number" id="rs-cf-hw" value="120" min="30" step="10"></div>' +
          '<div class="fld"><label>列车参考定员（人）</label><input type="number" id="rs-cf-cap" value="' + capDefault + '" min="20" step="20"></div>' +
          '<div class="fld"><label>满载率告警阈值</label><input type="number" id="rs-cf-lf" value="1.0" min="0.2" step="0.1"></div>' +
          '<div class="fld"><label>候车区安全容量（人）</label><input type="number" id="rs-cf-safe" value="270" min="20" step="10"></div>' +
          '<button class="tlb" id="rs-cf-go">重新校核</button>' +
          '<button class="tlb" id="rs-cf-rs">生成疏解方案</button>' +
          '</div>' +
          '<div id="rs-cf-kpi"></div>' +
          '<div class="ana-title">冲突清单</div>' +
          '<div id="rs-cf-list"><div class="empty">正在校核…</div></div>' +
          '<div class="ana-title">自动疏解方案</div>' +
          '<div id="rs-cf-plans"><div class="empty">点击「生成疏解方案」</div></div>';
        // 两个按钮语义不同：重新校核只重算约束；生成疏解方案会连带再算一遍校核
        // （后端 resolve() 内部先调 conflicts()），所以两者的耗时与超时上限相同（120s）。
        RSUtil.$('#rs-cf-go').onclick = function () { load(true); };
        RSUtil.$('#rs-cf-rs').onclick = function () { loadResolve(); };
      }
    },
    /**
     * 每次切到本视图：确保外壳已建，再决定"用缓存直接画"还是"重新校核"。
     * @param {Object} app 主控状态对象
     * @returns {void}
     * 为什么缓存命中就只 paint()：后端校核要重跑聚合（最慢 120s），而切视图极其频繁；
     * 数据真的变了的场景由 ViewScenario 主动调用 invalidate() 来通知，不需要这里猜。
     */
    onShow: function (app) {
      this.onConfig(app);
      if (cf) { paint(); return; }
      load(false);
    },
    /** 离开视图：本视图没有定时器也没有 rAF，无需收尾（与 ② 站台回放的差别） */
    onHide: function () { },
    /** 面板尺寸变化：清单/明细都是普通 HTML 表格，由 TableFit 自适应，这里无需重绘 */
    setSize: function () { },
    /** 本视图不属于"随主状态刷新"的类型（结论要显式点按钮才重算），render 有意留空 */
    render: function () { },
    /**
     * 丢弃两份接口缓存，使下一次 onShow 重新校核。
     * @returns {void}
     * 调用方：viewScenario.js 在引擎重跑成功后（数据集被覆盖 → 旧结论作废）。
     * 这里**不**主动重新拉取：调用发生时本视图可能正处于隐藏状态，白跑一次 120s 的聚合。
     */
    invalidate: function () { cf = null; rs = null; }
  };

  /* ------------------------------------------------- 取数（校核 / 疏解） */
  /**
   * 把表单里的 4 个阈值读进模块级 over。
   * @returns {void}
   * 副作用：改写 over；随后 API.conflicts/resolve 会把它编码进查询串（见 api.js::q()）。
   * 每次请求前都要重新读一次，保证"界面上显示的值"就是"本次校核用的值"。
   * 用 `|| 默认值` 兜底：`<input type="number">` 被清空时 value 是空串，Number('') = 0，
   * 而 0 在后端会被真的当成阈值（_constraints 只跳过 None/''，不跳过 0），
   * 于是"最小追踪间隔 0 s"会让 C1 永远通过 —— 这是必须避免的静默错误。
   */
  function readOver() {
    over.minHeadwaySec = Number(RSUtil.$('#rs-cf-hw').value) || 120;
    over.trainRefCapacity = Number(RSUtil.$('#rs-cf-cap').value) || 2000;
    over.maxLoadFactor = Number(RSUtil.$('#rs-cf-lf').value) || 1.0;
    over.platformSafetyCapacity = Number(RSUtil.$('#rs-cf-safe').value) || 270;
  }

  /**
   * 拉取 7 类约束的校核结果并渲染清单（KPI + 疏解前后对比 + 分组汇总 + 明细）。
   * @param {boolean} force 历史遗留的"强制刷新"开关；当前函数体**没有使用它**
   *        （要不要重算由 onShow 的 `if (cf)` 缓存判断决定），保留只是为了不改调用点。
   * @returns {void}（异步，结果直接写 DOM）
   * 副作用：GET /api/conflicts（120s 超时，后端要现场重算）；先写占位文案，
   *        成功则覆盖 cf 并 paint()。
   * 边界：
   *   · 网络/超时失败 → catch 分支把原因写进清单区，KPI 与方案表保持原样；
   *   · 后端软失败 ok:false（多为"尚未导出数据集"）**不抛异常**，会走到 paint()
   *     并因 `cf.ok === false` 提前返回 —— 此时清单区停留在占位文案上。
   */
  function load(force) {
    readOver();
    // 占位只写在 #rs-cf-list，不动 KPI 与方案表：等待期间用户仍能看到上一次的结论，
    // 正好便于做"重跑前后"的对照。
    var host = document.getElementById('rs-cf-list');
    if (host) host.innerHTML = '<div class="empty">正在校核…</div>';
    API.conflicts(over).then(function (c) {
      cf = c;
      paint();
    }, function (e) {
      // e.message 可能带着后端返回的原文，拼 HTML 前必须净化
      if (host) host.innerHTML = '<div class="empty err">校核失败：' + RSUtil.esc(e.message) + '</div>';
    });
  }

  /**
   * 拉取规则式疏解方案并渲染方案表。
   * @returns {void}（异步，结果直接写 DOM）
   * 副作用：GET /api/conflicts/resolve（120s 超时；后端内部会先重算一遍冲突校核）。
   * 注意：它**只**刷方案表，不动冲突清单 —— 清单要等下一次 load()；
   *       闭环路径（applyPlan 成功后）会同时调 load(true) 与 loadResolve()。
   * 边界：与 load() 相同，软失败 ok:false 时 paintPlans() 提前返回，占位文案留在界面上。
   */
  function loadResolve() {
    readOver();
    var host = document.getElementById('rs-cf-plans');
    if (host) host.innerHTML = '<div class="empty">正在生成…</div>';
    API.resolve(over).then(function (r) {
      rs = r;
      paintPlans();
    }, function (e) {
      if (host) host.innerHTML = '<div class="empty err">生成失败：' + RSUtil.esc(e.message) + '</div>';
    });
  }

  /* ------------------------------------------------------------ 渲染 */
  /**
   * 渲染冲突清单区：KPI 卡 → 疏解前后对比 → 按约束类型汇总 → 每类若干条明细。
   * @returns {void}
   * 副作用：写 #rs-cf-kpi 与 #rs-cf-list 的 innerHTML；对内层表格调 TableFit.scheduleAll
   *        重新测量列宽；若已有方案缓存则顺带重画方案表（让两块内容保持同代）。
   *
   * 为什么要"先汇总、再明细"两层：单类容量冲突后端就有 40 条上限，平铺成一张表读不出信息；
   * 所以先给"每类几条、最严重的是哪条、该往哪个方向疏解"，再给每类前若干条原始记录备查。
   *
   * 边界：cf 为空或后端软失败（ok === false，通常是"尚未导出数据集"）时直接返回，
   *       不覆盖屏幕上已有内容 —— 这属于"数据未就绪"，不是错误路径。
   */
  function paint() {
    // 软失败（通常是"尚未导出数据集"）直接退出：保留屏幕上的旧内容比清空更有信息量
    if (!cf || cf.ok === false) return;
    // KPI 卡：四个计数卡用 cls 表达状态（bad 红 / warn 黄 / good 绿）；
    // 冲突数为 0 时主动变绿 —— 这是"校核通过"最直观的信号。
    // 后三张卡回显 constraints，让使用者确认"本次是按哪套阈值校核的"。
    var k = document.getElementById('rs-cf-kpi');
    if (k) {
      var c = cf.counts || {};
      k.innerHTML = RSChart.kpis([
        { label: '高严重度冲突', value: c.high, cls: c.high ? 'bad' : 'good' },
        { label: '中严重度', value: c.medium, cls: c.medium ? 'warn' : 'good' },
        { label: '校核通过项', value: c.ok, cls: 'good' },
        { label: '本次窗口未测定', value: c.nodata, cls: c.nodata ? 'warn' : 'good' },
        { label: '后端未建模约束', value: c.na, cls: c.na ? 'warn' : 'good' },
        { label: '最小追踪间隔阈值', value: cf.constraints.minHeadwaySec + ' s' },
        { label: '参考定员', value: cf.constraints.trainRefCapacity + ' 人' },
        { label: '候车区安全容量', value: cf.constraints.platformSafetyCapacity + ' 人' }
      ]);
    }
    var list = document.getElementById('rs-cf-list');
    if (!list) return;
    // 逐条冲突；后端即使"全部通过"也会塞入 ok 信息项，所以极少为空
    var items = cf.items || [];

    // ---- 疏解前后服务指标对比（冲突条数只反映约束校核，疏解效果要看服务指标）----
    // 数据来源：引擎主机同时保留"上一次运行快照"（engine_host._PREV_SNAPSHOT）与本次快照。
    // 因此只要没跑过第二次，cf.compare 就是 null，整块不渲染（不显示空表）。
    var cmp = '';
    if (cf.compare && cf.compare.delta) {
      // delta 的每个字段都可能是 null（上一次快照缺该项），下面所有渲染都必须显式判空。
      var d = cf.compare.delta, pv = cf.compare.previous, cu = cf.compare.current;
      // fm 与 fdv 是"if 块内的函数声明"：本工程全部脚本都是非严格模式的经典脚本
      // （没有 use strict），按 Annex B 语义它们会提升到外层函数作用域，
      // 因此下面同块内可直接调用。若将来给文件加上 'use strict'，这两个声明会变成
      // 块级作用域，下面所有引用都会立刻报 ReferenceError —— 届时应改成 var 赋值形式。
      // fm：只做"空值 → 破折号 + 固定两位小数 + 单位"，不着色（用于"上一次 / 本次"两列）。
      function fm(v, unit) { return v === null || v === undefined ? '—' : (RSUtil.num(v, 2) + (unit || '')); }
      /**
       * fdv：把变化量渲染成带方向着色的单元格。
       * @param {number|null} v 变化量（本次 − 上一次）
       * @param {string} [unit] 单位后缀（如 ' s'）
       * @param {boolean} lowerBetter true = 越小越好（等待/弃乘/行程/断面峰值），
       *        false = 越大越好（已离站人数）
       * @returns {string} 带内联颜色的 HTML 片段
       * 1e-9 是"视为无变化"的容差：浮点相减常留下 1e-15 级噪声，
       * 无变化一律用灰色，避免把数值噪声渲染成红/绿。
       */
      function fdv(v, unit, lowerBetter) {
        if (v === null || v === undefined) return '—';
        var good = lowerBetter ? (v < 0) : (v > 0);
        var col = Math.abs(v) < 1e-9 ? '#555' : (good ? '#16720f' : '#a00');
        return '<span style="color:' + col + ';font-weight:bold">' + (v > 0 ? '+' : '') + RSUtil.num(v, 2) + (unit || '') + '</span>';
      }
      cmp = '<div class="ana-title">疏解前后对比<span class="ana-note">上一次运行 ' + RSUtil.esc(pv.at || '') +
            ' → 本次 ' + RSUtil.esc(cu.at || '') + '</span></div>' +
        '<div class="ana-scroll"><table class="tbl"><thead><tr><th class="l">指标</th><th>上一次</th><th>本次</th><th>变化</th><th class="l">方向</th></tr></thead><tbody>' +
        '<tr><td class="l">已离站（人）</td><td>' + RSUtil.num(pv.stats.totalDeparted) + '</td><td>' + RSUtil.num(cu.stats.totalDeparted) + '</td><td>' + fdv(d.totalDeparted, '', false) + '</td><td class="l">越多越好</td></tr>' +
        '<tr><td class="l">弃乘（人）</td><td>' + RSUtil.num(pv.stats.totalAbandoned) + '</td><td>' + RSUtil.num(cu.stats.totalAbandoned) + '</td><td>' + fdv(d.totalAbandoned, '', true) + '</td><td class="l">越少越好</td></tr>' +
        '<tr><td class="l">平均等待（s）</td><td>' + fm(pv.stats.averageWaitTime) + '</td><td>' + fm(cu.stats.averageWaitTime) + '</td><td>' + fdv(d.averageWaitTime, ' s', true) + '</td><td class="l">越少越好</td></tr>' +
        '<tr><td class="l">平均行程（s）</td><td>' + fm(pv.stats.averageTravelTime) + '</td><td>' + fm(cu.stats.averageTravelTime) + '</td><td>' + fdv(d.averageTravelTime, ' s', true) + '</td><td class="l">越少越好</td></tr>' +
        '<tr><td class="l">断面载客峰值（人）</td><td>' + RSUtil.num(pv.peakOnboard) + '</td><td>' + RSUtil.num(cu.peakOnboard) + '</td><td>' + fdv(d.peakOnboard, '', true) + '</td><td class="l">越少越好</td></tr>' +
        '<tr><td class="l">列车数</td><td>' + RSUtil.num(pv.trainsMade) + '</td><td>' + RSUtil.num(cu.trainsMade) + '</td><td>—</td><td class="l">运力规模</td></tr>' +
        '</tbody></table></div>' +
        '<div class="ana-note">上一次场景：' + RSUtil.esc(JSON.stringify(pv.scenario || {}) === '{}' ? '（默认）' : JSON.stringify(pv.scenario)) +
        '<br>本次场景：' + RSUtil.esc(JSON.stringify(cu.scenario || {}) === '{}' ? '（默认）' : JSON.stringify(cu.scenario)) + '</div>';
    }

    // 先按约束类型汇总（40 条容量冲突平铺没有信息量），再给出每组最严重的若干条明细
    // 分组的键就是后端给的 code（C1..C7），因此"一类约束一张小表"是稳定结构，
    // 未来后端新增约束类型时前端无需改动，会自动多出一组。
    var groups = {};
    items.forEach(function (it) { (groups[it.code] = groups[it.code] || []).push(it); });
    // 每类明细最多展示多少条（后端本身已把每类截到 40 条）
    var DETAIL_PER_GROUP = 8;

    var h = cmp;
    /* ---- 校核矩阵（7 类约束 × 5 档严重度）----
       原来只有"一张汇总表 + 7 组明细"，读者要一行行读才知道"问题集中在哪一类、有多严重"。
       这里加一张热力图：行 = 约束代码（C1..C7，带类别名），列 = 严重度档（high→na），
       格子 = 该档条数、颜色深浅 = 条数。一眼能看出"哪几类是真问题、哪几类是未建模/无数据"。
       数据只来自后端 items（不做任何推断），空档显示 0 并用最浅色。 */
    var SEV_ORDER = ['high', 'medium', 'low', 'ok', 'nodata', 'na'];
    var SEV_LABEL = { high: '高', medium: '中', low: '低', ok: '正常', nodata: '缺数据', na: '未建模' };
    var codeList = Object.keys(groups).sort();
    var matrix = [];       // [[x, y, count], ...]  x=严重度档下标, y=约束下标
    var maxCnt = 1;
    codeList.forEach(function (code, yi) {
      SEV_ORDER.forEach(function (sv, xi) {
        var c = 0;
        groups[code].forEach(function (it) { if (it.severity === sv) c++; });
        if (c > maxCnt) maxCnt = c;
        matrix.push([xi, yi, c]);
      });
    });
    if (codeList.length) {
      // 用 HTML 表格而不是 canvas 热力图：7×6 的格子太密，canvas 轴标签会被裁；
      // 表格的标签天然跟单元格对齐，还能直接写 title 悬停说明（图库反而做不到"标签不丢"）。
      var cellColor = function (c) {
        if (!c) return '#f7f9fd';
        var t = Math.min(1, c / maxCnt);
        // 浅蓝 → 深红，条数越多越深；文字颜色按深浅切换，保证对比度
        var r = Math.round(219 * t + 245 * (1 - t));
        var g = Math.round(38 * t + 248 * (1 - t));
        var b = Math.round(38 * t + 253 * (1 - t));
        return 'rgb(' + r + ',' + g + ',' + b + ')';
      };
      h += '<div class="chart-card" style="margin-bottom:12px">' +
        '<div class="cc-head"><span class="cc-t">校核矩阵</span>' +
        '<span class="cc-n">行=约束类型 · 列=严重度 · 数字=该类该档的冲突条数</span></div>' +
        '<div class="cc-body" style="padding:10px 12px">' +
        '<table class="tbl cfm"><thead><tr><th class="l">约束</th>' +
        SEV_ORDER.map(function (sv) { return '<th class="c">' + SEV_LABEL[sv] + '</th>'; }).join('') +
        '<th class="c">合计</th></tr></thead><tbody>';
      codeList.forEach(function (code, yi) {
        var rowTotal = 0;
        h += '<tr><td class="l"><b class="mono">' + RSUtil.esc(code) + '</b> ' +
             RSUtil.esc((groups[code][0] || {}).category || '') + '</td>';
        SEV_ORDER.forEach(function (sv, xi) {
          var c = 0;
          groups[code].forEach(function (it) { if (it.severity === sv) c++; });
          rowTotal += c;
          h += '<td class="c cfm-cell" style="background:' + cellColor(c) + ';color:' +
               (c / maxCnt > 0.55 ? '#fff' : '#101828') + '" title="' +
               RSUtil.esc(code + ' · ' + SEV_LABEL[sv] + '：' + c + ' 条') + '">' +
               (c || '·') + '</td>';
        });
        h += '<td class="c"><b>' + rowTotal + '</b></td></tr>';
      });
      h += '</tbody></table></div>' +
        '<div class="cc-foot">颜色越深=条数越多；"未建模 / 缺数据"两列表示该约束后端没有数据，' +
        '不是"通过"——与下方明细表口径一致。悬停单元格可看该格说明。</div></div>';
    }

    h += '<div class="ana-scroll"><table class="tbl"><thead><tr>' +
            '<th class="c">约束</th><th class="l">类别</th><th class="c">条数</th><th class="c">最高严重度</th>' +
            '<th class="l">最严重情形</th><th class="l">疏解方向</th></tr></thead><tbody>';
    Object.keys(groups).sort().forEach(function (code) {
        var g = groups[code];
        // 该类里"最严重的一条"：优先找 high；若该类没有 high（例如 C5/C6 只有 na 信息项），
        // 退化为第一条 —— 后端已按严重度整体排序，所以 g[0] 通常就是最严重的那个。
        var worst = g.find(function (x) { return x.severity === 'high'; }) || g[0];
        // SEV 兜底：后端 severity 若将来新增取值，这里退化成"正常"而不是渲染出 undefined 配色
        var s = SEV[worst.severity] || SEV.ok;
        h += '<tr><td class="c mono">' + RSUtil.esc(code) + '</td>' +
             '<td class="l">' + RSUtil.esc(worst.category) + '</td>' +
             '<td class="c"><b>' + g.length + '</b></td>' +
             '<td class="c" style="background:' + s[2] + ';color:' + s[1] + ';font-weight:bold">' + s[0] + '</td>' +
             '<td class="l">' + RSUtil.esc(worst.where) + ' — ' + RSUtil.esc(worst.detail) + '</td>' +
             '<td class="l">' + RSUtil.esc(worst.advice || '—') + '</td></tr>';
    });
    h += '</tbody></table></div>';

    // 明细区对同一份 groups 再遍历一次：这里每行要额外给"依据"与"建议"两列，
    // 与汇总表的列结构不同，因此不与上一段合并（可读性优先于少写一次循环）。
    h += '<div class="ana-title">冲突明细<span class="ana-note">每类最多显示 ' + DETAIL_PER_GROUP + ' 条</span></div>';
    Object.keys(groups).sort().forEach(function (code) {
        var g = groups[code];
        var shown = g.slice(0, DETAIL_PER_GROUP);
        h += '<div class="ana-title" style="font-size:12px">' + RSUtil.esc(code) + ' · ' + RSUtil.esc(g[0].category) +
             '<span class="ana-note">共 ' + g.length + ' 条，显示 ' + shown.length + ' 条</span></div>';
        h += '<div class="ana-scroll"><table class="tbl"><thead><tr>' +
             '<th class="c">严重度</th><th class="l">位置</th><th class="c">时刻</th><th class="l">依据</th>' +
             '<th class="l">疏解建议</th></tr></thead><tbody>';
        shown.forEach(function (it) {
            var s = SEV[it.severity] || SEV.ok;
            // at 是仿真秒；C5/C6 这类"后端未建模"的信息项没有时刻。只能用
            // null/undefined 判断而不能用真值判断 —— 因为 0 秒是合法时刻。
            h += '<tr><td class="c" style="background:' + s[2] + ';color:' + s[1] + ';font-weight:bold">' + s[0] + '</td>' +
                 '<td class="l">' + RSUtil.esc(it.where) + '</td>' +
                 '<td class="c">' + (it.at !== undefined && it.at !== null ? (it.at + ' s') : '—') + '</td>' +
                 '<td class="l">' + RSUtil.esc(it.detail) + '</td>' +
                 '<td class="l">' + RSUtil.esc(it.advice || '—') + '</td></tr>';
        });
        h += '</tbody></table></div>';
    });
    list.innerHTML = h;
    // 表格是字符串一次性重建的，必须重新测量列宽（TableFit 会给每个 .ana-scroll 分配 <col>）
    TableFit.scheduleAll(list);
    // 方案缓存还在时（例如用户点过「生成疏解方案」后又只点了「重新校核」）一并重画，
    // 避免出现"清单已更新、方案表却停在旧数据"的错代现象。
    if (rs) paintPlans();
  }

  /**
   * 渲染自动疏解方案表：每行一个规则式方案 + 一个可否执行的标注/按钮。
   * @returns {void}
   * 副作用：写 #rs-cf-plans 的 innerHTML；对 [data-apply] 按钮重新绑定点击。
   * feasible 的判据来自后端：该方案能否翻译成引擎主机参数（runParams 是否为 null）。
   * feasible=false 的方案**照常展示**并标注"需引擎扩展"——这是课题要求如实呈现能力边界，
   * 不能因为"做不了"就把它从界面上删掉。
   * 边界：rs 为空或后端软失败（ok === false）时直接返回，不覆盖已有内容。
   */
  function paintPlans() {
    var host = document.getElementById('rs-cf-plans');
    if (!host || !rs || rs.ok === false) return;
    var plans = rs.plans || [];
    var h = '<div class="ana-scroll"><table class="tbl"><thead><tr>' +
            '<th class="l">方案</th><th class="l">针对冲突</th><th class="l">动作</th><th class="l">量</th>' +
            '<th class="l">预期效果</th><th class="c">可执行</th></tr></thead><tbody>';
    // 按钮上只带下标 i，点击时再回查 rs.plans[i]（而不是把 p 闭包进回调）：
    // 这样"界面上的第 i 行"永远等于"rs.plans[i]"，重跑后重新渲染也不会错位。
    plans.forEach(function (p, i) {
      h += '<tr><td class="l"><b>' + RSUtil.esc(p.name) + '</b></td><td class="l">' + RSUtil.esc(p['for']) + '</td>' +
           '<td class="l">' + RSUtil.esc(p.action) + '</td><td class="l mono">' + RSUtil.esc(p.delta) + '</td>' +
           '<td class="l">' + RSUtil.esc(p.effect) + '<div class="ana-note">' + RSUtil.esc(p.why) + '</div></td>' +
           '<td class="c">' + (p.feasible
             ? '<button class="tlb small" data-apply="' + i + '">执行并重跑</button>'
             : '<span style="color:#a00">需引擎扩展</span>') + '</td></tr>';
    });
    h += '</tbody></table></div>';
    h += '<div class="ana-note">「执行并重跑」会把方案参数投给引擎重跑一次，随后自动重新校核。</div>';
    host.innerHTML = h;
    // innerHTML 重写会丢掉所有监听，必须重新绑定；用 $$ 是为了拿到真数组好 forEach。
    RSUtil.$$('[data-apply]', host).forEach(function (b) {
      b.onclick = function () { applyPlan(Number(b.getAttribute('data-apply'))); };
    });
  }

  /* ------------------------------------------- 闭环：执行疏解并重跑引擎 */
  /**
   * 执行第 i 个疏解方案：翻译成引擎主机参数 → 弹窗二次确认 → 真正重跑 → 回来重新校核。
   * @param {number} i rs.plans 中的下标（来自按钮的 data-apply 属性）
   * @returns {void}（异步链，结果直接写弹窗与 toast）
   * 副作用：可能 GET /api/records（动态预案找目标列车）；POST /api/engine/run
   *        （**会覆盖引擎产物 dataset.json**）；回填 ⑩ 仿真配置表单；关闭弹窗；
   *        RSApp.loadAll(true)；最后重新请求冲突校核与疏解方案。
   * 边界：rs 缺失、下标越界、方案无法翻译成参数时都以 toast 结束，不发起重跑。
   *
   * 这是整个前端**唯一**反向驱动引擎的入口，也是课题"闭环优化"通路的落点；
   * 其余按钮都只读数据，因此这里的每一步都刻意让用户看得见（弹窗里直接显示具体参数）。
   */
  function applyPlan(i) {
    if (!rs || !rs.plans || !rs.plans[i]) return;
    var p = rs.plans[i];

    // 动态方案（服务中断）：按当前最严重断面找目标列车，翻译成事件43 掉线清退
    /**
     * 把方案翻译成 POST /api/engine/run 的请求体。
     * @param {function(Object|null, Object)} cb 回调 (runParams, info)；
     *        runParams 为 null 表示该方案无法翻译成可执行参数，info 仅供弹窗展示。
     * @returns {void}（异步；dynamic 分支要先取 /api/records）
     * 两条通道：
     *   ① p.dynamic === 'offline'（后端的 C4 应急预案，runParams 故意留空）：
     *      前端按"当前最严重断面"自己找一列目标车，生成扰动描述串
     *      `offline:<开始秒>:<车次>`，对应引擎事件 43 TriggerTrainOfflineClear
     *      （掉线清退：清空车上乘客并就近疏散）。
     *   ② 其余可行方案：直接用后端给好的 p.runParams
     *      （trainOffsets 时刻调整 / headwayPlan 高峰加密 / trainCapacity 定员调整）。
     * 副作用：dynamic 分支会 GET /api/records（120s 超时）。
     * 边界：records 里没有任何 stops 记录时 cb(null, null)，上层提示"无法翻译"。
     */
    function buildSpec(cb) {
      if (p.dynamic === 'offline') {
        API.records().then(function (r) {
          // /api/records 把数据集的 trainRecords / stationFlow / perturbLog 合成一个响应；
          // trainRecords.list 是"每列车 → 逐站到发与上下车"的扁平结构。
          var list = (r.trainRecords || {}).list || [];
          var worst = null;
          list.forEach(function (t) {
            (t.stops || []).forEach(function (s) {
              // 满载率用**分析参考定员** over.trainRefCapacity 做分母（与 C2 约束同口径），
              // 不是引擎的真实定员。它只用来挑"最挤的那一站"，不参与下发的引擎参数。
              var lf = (s.onboard || 0) / over.trainRefCapacity;
              if (!worst || lf > worst.lf) worst = { lf: lf, train: t.trainID, at: s.depart || s.arrive };
            });
          });
          if (!worst) { cb(null, null); return; }
          // 触发时刻取该站发车时刻提前 5 s：掉线要发生在乘客已经挤上来、列车还没开走时，
          // 才是一次有意义的"服务中断"；Math.max(0, ...) 防止算出负的仿真时刻。
          var spec = 'offline:' + Math.max(0, (worst.at || 0) - 5) + ':' + worst.train;
          cb({ perturb: [spec] }, { spec: spec, train: worst.train, lf: worst.lf });
        });
      } else {
        // 非动态方案：runParams 已由后端 _merge_base() 把**当前场景**合并进去
        // （否则重跑会退回默认场景，闭环就没有意义）；info 回传只是为了弹窗能显示原文。
        cb(p.runParams || null, { params: p.runParams });
      }
    }

    RSApp.toast('正在准备疏解方案…');
    buildSpec(function (runParams, info) {
      // 第二个实参 true = 错误样式（见 main.js::toast(msg, isErr)）
      if (!runParams) { RSApp.toast('该方案无法翻译成可执行参数', true); return; }
      // 弹窗里把"人话"（方案/动作/调整量）与"机器话"（引擎参数原文）并列显示：
      // 用户必须能看出这次重跑到底改了什么，否则"自动疏解"就成了黑盒。
      var lines = '';
      if (info && info.spec) {
        lines = '<div>目标列车：<b>#' + info.train + '</b>（满载率 ' + Number(info.lf).toFixed(2) + '）</div>' +
                '<div>引擎参数：<span class="mono">--perturb ' + RSUtil.esc(info.spec) + '</span></div>';
      } else {
        lines = '<div>引擎参数：<span class="mono">' + RSUtil.esc(JSON.stringify(runParams)) + '</span></div>';
      }
      // 660 px 宽度：够放下 JSON 形式的引擎参数而不折行
      var m = RSApp.modal('执行疏解：' + p.name,
        '<div><b>' + RSUtil.esc(p['for']) + '</b> — ' + RSUtil.esc(p.action) + '</div>' +
        '<div>调整量：' + RSUtil.esc(p.delta) + '</div>' + lines +
        '<div class="ana-note">执行后会真正重跑一次引擎推演，并自动回到本视图重新校核冲突。</div>' +
        '<div id="rs-cf-apply-out" class="mono" style="margin-top:6px;max-height:130px;overflow:auto"></div>',
        '<button class="tlb primary" data-act="do">确认执行</button><button class="tlb" data-close="1">取消</button>', 660);
      // 属性选择器里没写引号也合法（CSS 允许标识符形式的属性值），且与上面的 data-act="do" 等价；
      // 弹窗底部那个 data-close="1" 按钮由 RSApp.modal 自己绑定关闭，这里不用管。
      m.querySelector('[data-act=do]').onclick = function () {
        var o = m.querySelector('#rs-cf-apply-out');
        o.textContent = '正在重跑引擎…';
        // 把场景参数同步到「⑩ 仿真配置」表单，保持界面与运行一致
        // 用 window.ViewScenario 前缀 + 存在性判断：视图脚本的加载顺序由 index.html 决定，
        // 这里不能假设 viewScenario.js 一定已经执行过（否则整条点击链路会抛异常中断）。
        if (window.ViewScenario && ViewScenario.applyRunParams) ViewScenario.applyRunParams(runParams);
        API.engineRun(runParams).then(function (rr) {
          // 把引擎主机 stdout 尾部原样贴进弹窗：失败时这是唯一可用的排查线索
          o.textContent = (rr.ok ? '✔ 完成' : '✘ 失败') + ' · ' + rr.elapsed + 's\n' + (rr.output || '');
          if (rr.ok) {
            RSApp.closeModal();
            RSApp.toast('疏解方案已执行，正在重新校核…');
            // 数据集已换，先丢掉本视图的旧结论
            view.invalidate();
            // 再让主控强制刷新全局快照（其它视图跟着一起更新）
            RSApp.loadAll(true);
            // 延迟 1600 ms 再重新校核：一是等 loadAll 那几个并发请求先落地，
            // 二是给"刚被引擎覆盖的 dataset.json"一个稳定的读取窗口，
            // 否则容易读到覆盖前的产物，出现"重跑了但清单没变"的假象。
            setTimeout(function () { load(true); loadResolve(); }, 1600);
          }
        }, function (e) { o.textContent = '✘ ' + e.message; });
      };
    });
  }

  // 视图注册表按全局名 ViewConflict 取用本对象（见 main.js::resolveViewImpl）
  return view;
})();
