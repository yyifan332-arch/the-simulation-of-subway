/* ============================================================================
   viewReport.js —— ⑪ 报告与导出（C 原型）
   数据源：test01 引擎报告原文（output/simulation_report.txt 与 _baseline 对照）
          + 前端的 CSV/JSON 导出（纯前端 Blob 或 REST 下载）

   【本次补注：视图编号订正】上面这行"⑪"是上一版布局的编号。当前 main.js 的视图
   注册表里本视图编号为 ⑯（key = 'report'，script = viewReport.js），而 ⑪ 现在是
   "需求分析"（viewDemand.js）。阅读代码时请以 main.js 的 RS_VIEWS 为准。

   【文件定位】
      MDI 中央工作区的一个"整页分析型"文档视图（不是 RSViewFactory 的列表+详情原型），
      由 RSBoot 按需加载并交给 RSLayout 调用其生命周期：
      onConfig(首次装配) → onShow(每次切入) → onHide / setSize / render。
      本视图自己不取"业务明细"，只做三件事：读引擎产物原文、画指标卡、触发下载。

   【要解决的问题】
      课题要求"结果可复核"，所以本视图刻意把**引擎自己写出的报告原文**原样摆出来，
      再与 test01 附带的另一份基线报告逐指标做差：
        · 差值为 0  → 当前数据集与基线是同口径的另一次运行；
        · 差值非 0  → 通常是仿真时长/计划表/分组模式等运行参数不同，而不是模型差异。
      这样评审者不必信任前端的二次计算，可以直接读引擎原文。

   【依赖的全局对象】
      RSUtil   —— esc(净化拼 HTML) / num(数值格式化) / hms(秒→HH:MM:SS) / bytes(体积) /
                  download(纯前端 Blob 下载) / $ 与 $$(选择器简写)
      RSChart  —— kpis() 渲染顶部指标卡（"全部为引擎口径"那一行）
      API      —— engineFile(读产物文本) / dataset(数据集 JSON) / series(指标序列) / exportUrl(CSV 直链)
      RSApp    —— RSApp.app.data.overview 全局数据快照（只读；由 main.js 加载后共享给所有视图）
      TableFit —— 宽表自适应（本文件未直接调用；本视图的输出都套在 .ana-scroll 里）

   【关键数据结构】
      app.data.overview = { meta, stats, config, events, flow, ... }（来源 /api/overview → engine_host.overview()）
        stats（引擎 dataset.json 的 stats 段，字段名与 tf_export.cpp 完全一致）：
          totalPassengers / totalDeparted(已离站) / totalAbandoned(弃乘) / totalEvacuated(已疏散) /
          totalTransfers(换乘) / unfinished(未完成) / averageWaitTime(秒) / averageTravelTime(秒) /
          totalEventsProcessed / totalRescheduleCount
        meta：engine / simSeconds / endTime / wallTimeSec / speedup / generatedAt / stationCount / trainCount
      API.engineFile(name, limit) 返回：{ ok, name, size, truncated, text }
        · name 是相对 test01/ 的路径（后端做了 normpath 前缀校验，越界直接 400）；
        · text 是最多 limit 字节的 UTF-8 原文（非 UTF-8 字节用替换符兜底）。
      报告原文的行格式为「  标签:  数值 秒」，diffTable() 的正则按此解析。

   【注意事项】
      · 报告原文与基线文件只在首次进入时读一次（靠 DOM 上的 data-loaded 标记守住），
        之后切回本视图只重画 KPI 卡。理由是引擎是**批处理**：产物不会自己变化，
        重新拉两份各几 KB 的文本只会浪费一次往返。
      · 4 个 CSV 按钮用 window.location.href 触发**浏览器直链下载**，不走 fetch，
        因此不会计入 API.errStat；下载失败表现为浏览器侧的失败提示。
      · 只有 dataset.json / series.json 两个按钮走 API + Blob 的纯前端下载
        （它们需要先拿到 JSON 对象再序列化，无法直链）。
      · 本视图不轮询、不下发任何指令：仿真只能由 ⑩ 场景配置 / ⑫ 引擎与数据 视图驱动。
   ============================================================================ */
var ViewReport = (function () {
  /* ------------------------------------------------------------------ 视图本体
     整个文件只导出一个全局名 ViewReport（main.js 的视图注册表按 key='report' 找到它）。
     外层 IIFE 不持有任何可变状态：本视图的数据源是全局的 app.data.overview，
     所以不需要缓存/失效逻辑，也就不存在"缓存过期"这类状态 bug。 */

  var view = {
    /**
     * 首次装配：把本视图的静态骨架一次性写进 #view-report。
     * @param {Object} app 主控对象（main.js 的 RSApp 内部 app；本函数只用到它的存在性）
     * @returns {void}
     * 副作用：给宿主元素打上 data-built="1" 并 innerHTML 整块骨架。
     * 幂等：已带 data-built 时直接跳过 —— 否则每次切入都会重建 DOM，
     *       会丢掉用户已展开/滚动的位置，也会让下面"只读一次报告"的标记失效。
     * 边界：宿主元素不存在（视图未注册进布局）时静默返回，不抛异常。
     */
    onConfig: function (app) {
      var host = document.querySelector('#view-report');
      if (host && !host.getAttribute('data-built')) {
        host.setAttribute('data-built', '1');
        host.innerHTML =
          '<div class="ana-title">导出</div>' +
          '<div class="ana-row" id="rs-rp-actions"></div>' +
          '<div id="rs-rp-kpi"></div>' +
          '<div class="ana-title">引擎报告</div>' +
          '<div id="rs-rp-docs"></div>' +
          '<div class="ana-title">与基线报告对照</div>' +
          '<div id="rs-rp-diff"></div>';
      }
    },
    /**
     * 每次切到本视图时调用：装配骨架 + 全量重画。
     * @param {Object} app 主控对象，render() 会读 app.data.overview
     * @returns {void}
     * 副作用：可能发起 2 次 engineFile 请求（仅首次）、重建操作区/KPI 两块 DOM。
     * 设计取舍：这里**不做**"数据没变就跳过"的优化 —— 本视图的渲染成本是拼字符串，
     *           远低于一次网络往返；而切回来时用户期望看到的是最新快照（可能刚跑过引擎）。
     */
    onShow: function (app) { this.onConfig(app); render(app); },

    /* 离开视图：本视图没有定时器/订阅/图表实例，无需清理（保留钩子以符合统一生命周期） */
    onHide: function () { },

    /* 面板尺寸变化：本视图的内容是"文档流 + 横向滚动容器"，由 CSS 自适应，无需重算坐标。
       保留空实现是因为 RSLayout 会对每个视图无条件调用它。 */
    setSize: function () { },

    /* 布局统一重绘入口：直接转发到模块内的 render()，语义与 onShow 的重绘一致 */
    render: function (app) { render(app); }
  };

  /**
   * 本视图的渲染主体：操作区按钮 → KPI 看板 → 引擎报告原文 → 与基线对照。
   * @param {Object} app 主控对象；实际只读 app.data.overview（可能为 null：尚未加载数据集）
   * @returns {void}
   * 副作用：
   *   · 重写 #rs-rp-actions / #rs-rp-kpi 的 innerHTML，并重新绑定按钮事件（幂等：整体替换）；
   *   · 首次执行时向 #rs-rp-docs 写"正在读取…"，随后异步替换为报告原文与对照表；
   *   · 报告区用 data-loaded 标记做"只读一次"，重复调用不会重复请求。
   * 边界：宿主 #view-report 不存在时直接返回；o 为空时只把 KPI 区显示为错误空态，
   *       其余区块照常渲染（报告原文与基线对照与数据集无关，仍可查看）。
   */
  function render(app) {
    var host = document.querySelector('#view-report');
    if (!host) return;
    var o = app.data.overview;

    /* ---------------------------------------------------------- ① 操作区（导出） */
    // 4 个 CSV 按钮 + 2 个 JSON 按钮 + 1 个打印按钮。
    // 之所以用 data-* 属性 + 统一委托而不是逐个 getElementById：按钮是动态拼出来的，
    // 用属性选择器可以在"重建之后"重新绑定，且新增导出类型只改上面那个数组。
    var acts = document.getElementById('rs-rp-actions');
    if (acts) {
      acts.innerHTML = [
        ['stations', '车站队列 CSV'],
        ['passengers', '乘客明细 CSV'],
        ['groups', '乘客分组 CSV'],
        ['timetable', '计划/实际时刻表 CSV'],
        // 细粒度客流演化（G13）：逐 seriesStep（默认 10 s）采样；与阶段粒度的课题数据集②区分。
        ['series_wide', '客流演化宽表 CSV（逐采样刻）'],
        ['series', '客流演化长表 CSV（逐采样刻）']
      ].map(function (x) {
        return '<button class="tlb" data-csv="' + x[0] + '">' + x[1] + '</button>';
      }).join('') +
      '<button class="tlb" data-dsr="train_records">列车运行记录 CSV</button>' +
      '<button class="tlb" data-dsr="station_flow">车站客流演化 CSV（阶段）</button>' +
      '<button class="tlb" data-json="dataset">dataset.json</button>' +
      '<button class="tlb" data-json="series">series.json</button>' +
      '<button class="tlb" data-print="1">打印本页</button>';
      // 课题两类数据集：同样走浏览器直链（后端流式生成 CSV，含 UTF-8 BOM）
      RSUtil.$$('[data-dsr]', acts).forEach(function (b) {
        b.onclick = function () { window.location.href = API.datasetRecordsUrl(b.getAttribute('data-dsr')); };
      });
      // CSV：直接跳后端直链（/api/export/<kind>.csv），由浏览器下载。
      // 这样服务端可以流式生成，前端不必把几千行 CSV 先读进内存。
      RSUtil.$$('[data-csv]', acts).forEach(function (b) {
        b.onclick = function () { window.location.href = API.exportUrl(b.getAttribute('data-csv')); };
      });
      // JSON：必须走 API（要的是解析后的对象）+ Blob 下载，故不能用直链。
      // 缩进 1 空格是刻意的：dataset.json 本体是压缩单行，格式化后仍有几百 KB，不宜再放大。
      RSUtil.$$('[data-json]', acts).forEach(function (b) {
        var kind = b.getAttribute('data-json');
        b.onclick = function () {
          if (kind === 'dataset') API.dataset().then(function (d) { RSUtil.download('test01_dataset.json', JSON.stringify(d, null, 1), 'application/json'); });
          else API.series('pool').then(function (d) { RSUtil.download('test01_series.json', JSON.stringify(d, null, 1), 'application/json'); });
        };
      });
      // 打印：交给浏览器原生打印（配 CSS 的 @media print），前端不生成 PDF
      RSUtil.$('[data-print]', acts).onclick = function () { window.print(); };
    }

    /* ---------------------------------------------------------- ② KPI 看板 */
    // 全部字段取自 app.data.overview.stats / .meta，也就是 dataset.json 里引擎写出的原始统计，
    // 前端不做任何再计算（唯一例外是把秒格式化成 HH:MM:SS，那只是显示）。
    var k = document.getElementById('rs-rp-kpi');
    if (k) {
      if (!o) k.innerHTML = '<div class="empty err">尚未加载数据集</div>';
      else {
        var st = o.stats;
        k.innerHTML = '<div class="ana-title">指标看板</div>' + RSChart.kpis([
          { label: '总乘客', value: RSUtil.num(st.totalPassengers) },
          { label: '已离站', value: RSUtil.num(st.totalDeparted) },
          { label: '弃乘', value: RSUtil.num(st.totalAbandoned) },
          { label: '未完成', value: RSUtil.num(st.unfinished) },
          { label: '平均等待', value: RSUtil.num(st.averageWaitTime, 2) + ' s' },
          { label: '平均行程', value: RSUtil.num(st.averageTravelTime, 2) + ' s' },
          { label: '已处理事件', value: RSUtil.num(st.totalEventsProcessed) },
          { label: '重调度', value: RSUtil.num(st.totalRescheduleCount) }
        ]);
      }
    }

    /* ---------------------------------------------------------- ③ 引擎报告原文
       API.engineFile 的 name 是相对 test01/ 的路径：
         output/simulation_report.txt          当前这次引擎运行的报告（test01/src/main.cpp 里
                                               OutputToFile 写出，文件名就是引擎里的硬编码常量）
         output/simulation_report_baseline.txt test01 仓库自带的另一次运行结果，用作对照基准
       limit=60000 字节：报告本体只有 1~2 KB，留这么大余量是为了兜住引擎将来追加更多章节
       （尤其含"事件日志/调试日志"的基线文件，实测 1.3 KB，但历史上被追加到过几十 KB）。 */
    var docs = document.getElementById('rs-rp-docs');
    if (docs && !docs.getAttribute('data-loaded')) {
      // 先立标记再发请求：万一请求失败也不重试，避免每次切视图都闪一次加载态。
      // 想强制刷新请刷新整个页面（或去 ⑫ 引擎与数据 视图重跑引擎后再刷新）。
      docs.setAttribute('data-loaded', '1');
      docs.innerHTML = '<div class="empty">正在读取引擎报告…</div>';
      API.engineFile('output/simulation_report.txt', 60000).then(function (r) {
        // 原文用 esc() + <pre> 呈现：<pre> 保留引擎报告里的空格对齐（列对齐是报告可读性的关键），
        // esc() 则是必需的净化（报告里含中文与路径，直接拼 HTML 会破坏结构）。
        var h = r.ok === false ? '<div class="empty err">' + RSUtil.esc(r.error) + '</div>'
          : '<div class="ana-note">' + RSUtil.esc(r.name) + ' · ' + RSUtil.bytes(r.size) + '</div>' +
            '<pre class="code-box mono" style="max-height:360px">' + RSUtil.esc(r.text) + '</pre>';
        docs.innerHTML = h;
        // 对照：链式接第二份请求。之所以串行而不是 Promise.all：
        // 报告原文是主内容、基线是次要内容，先出主内容能让用户尽早看到东西。
        return API.engineFile('output/simulation_report_baseline.txt', 60000);
      }).then(function (r) {
        var d = document.getElementById('rs-rp-diff');
        // r 为 falsy（理论上不会发生，防御性判断）时保持"正在读取"占位不动
        if (!d || !r) return;
        // 左右分栏：左=基线原文（限高 320px 内部滚动，避免长报告把 KPI 顶出屏幕），
        //          右=逐指标差值表。
        // data-rgroup/rdir/rmin 是布局层的响应式约定：宽度足够时并排，不够时自动换行。
        var html = '<div class="ana-flex" data-rgroup="auto" data-rdir="row" data-rmin="240,240"><div class="ana-col">' +
          '<div class="ana-note">' + RSUtil.esc(r.name) + ' · ' + RSUtil.bytes(r.size) + '</div>' +
          '<pre class="code-box mono" style="max-height:320px">' +
          RSUtil.esc(r.text) + '</pre></div><div class="ana-col">' + diffTable(r.text) + '</div></div>';
        d.innerHTML = html;
      }).catch(function (e) {
        // 只有"硬失败"（HTTP 非 2xx / 超时）会走到这里；业务软失败 {ok:false} 在 then 里处理
        var d = document.getElementById('rs-rp-diff');
        if (d) d.innerHTML = '<div class="empty err">' + RSUtil.esc(e.message) + '</div>';
      });
    }
  }

  /* 从报告文本里抽出「标签: 数值」，与当前数据集对照 */
  /**
   * 把"基线报告原文"解析成 {标签 → 数值}，再与当前数据集（app.data.overview.stats）逐项做差。
   * @param {string} text 基线报告原文（simulation_report_baseline.txt 的完整文本）
   * @returns {string} <table class="tbl"> 片段；数据集缺失时返回空态 div
   *
   * 为什么用"扫描原文"而不是读后端字段：基线报告是 test01 仓库里的一个**文件**，
   * 后端没有为它建结构化接口；而报告的格式极其规整（「标签: 数值 [秒]」），
   * 用一条正则即可可靠抽取，比在服务端再写一套解析器更划算。
   *
   * 副作用：无（纯函数）。注意它读的是全局 RSApp.app.data.overview（而不是入参 app），
   *         因为调用点位于异步回调里，没有 app 变量在作用域内。
   * 边界：① 某指标在基线文本里找不到 → 基线列显示 "—"、差值列显示 "—"（而不是当成 0 算差）；
   *       ② 当前值不是数字（引擎字段缺失）→ 同样不做差；
   *       ③ 差值为 0 时用绿色、非 0 用红色，但都只表示"与基线是否一致"。
   */
  function diffTable(text) {
    var st = (RSApp.app.data.overview || {}).stats;
    var m = (RSApp.app.data.overview || {}).meta;
    // m 在这里只用于"有没有数据集"的判断；字段级判空交由下面的 cur[k] 完成
    if (!st || !m) return '<div class="empty">无当前数据集可对照</div>';
    // 键名必须与引擎报告里的中文标签**逐字一致**（含"人数/时间"后缀），否则匹配不到
    var cur = {
      '总乘客数': st.totalPassengers, '已离站人数': st.totalDeparted, '弃乘人数': st.totalAbandoned,
      '换乘人数': st.totalTransfers, '已疏散人数': st.totalEvacuated,
      '平均等待时间': st.averageWaitTime, '平均行程时间': st.averageTravelTime,
      '已处理事件总数': st.totalEventsProcessed, '总重调度次数': st.totalRescheduleCount
    };
    // 扫描报告：一行一个"标签: 数值"，末尾可能带单位"秒"（如「平均等待时间: 122.80 秒」）。
    // 正则要点：
    //   (.+?)      标签用懒惰匹配，遇到第一个冒号就停（标签里不含冒号）；
    //   ([-\d.]+)  数值允许负号与小数点（报告里的数字都是十进制；不含科学计数法）；
    //   (秒)?      单位是可选的，不捕获进 found 的值；
    //   ^...$      整行匹配，避免把正文里含冒号的说明句误当成指标。
    var found = {};
    text.split(/\r?\n/).forEach(function (line) {
      var mm = line.match(/^\s*(.+?):\s+([-\d.]+)\s*(秒)?\s*$/);
      if (mm) found[mm[1].trim()] = parseFloat(mm[2]);
    });
    var h = '<table class="tbl" style="width:100%"><thead><tr><th class="l">指标</th><th>基线报告</th><th>当前数据集</th><th>差值</th></tr></thead><tbody>';
    Object.keys(cur).forEach(function (k) {
      // a=基线值（可能为 null：报告里没有这一项），b=当前值
      var a = (found[k] !== undefined) ? found[k] : null;
      var b = cur[k];
      // 两边都必须是数字才能做差：只用 a !== null 判空是不够的（b 可能是 undefined/文本）
      var dv = (a !== null && typeof b === 'number') ? (b - a) : null;
      // 颜色语义：#16720f(绿)=一致 · #a00(红)=不一致 · #777(灰)=无法比较。
      // 容差 1e-9 用于吸收浮点噪声（报告里是 2 位小数，理论上可直接相等）。
      h += '<tr><td class="l">' + RSUtil.esc(k) + '</td><td>' + RSUtil.num(a, 2) + '</td><td>' + RSUtil.num(b, 2) + '</td>' +
           '<td style="color:' + (dv === null ? '#777' : (Math.abs(dv) < 1e-9 ? '#16720f' : '#a00')) + '">' +
           (dv === null ? '—' : (dv > 0 ? '+' : '') + RSUtil.num(dv, 2)) + '</td></tr>';
    });
    h += '</tbody></table>';
    return h;
  }

  return view;
})();
