/* ============================================================================
   chart.js —— SVG 图表工具（基于 d3 v7，经 rsd3.js 适配层调用）
   ----------------------------------------------------------------------------
   【为什么是 d3（本轮改造）】
     本工作台是离线单页应用，不能引 CDN；d3 v7.9.0 以**本地 vendor 副本**的形式随
     前端一起发布（web/vendor/d3.v7.min.js），由 rsd3.js 做统一适配。
     上一版的做法是「手写比例尺 + 模板字符串拼 SVG path」，本轮把这三件事换成了 d3：
       · 比例尺   RSUtil.lin(…)                → RSD3.scaleLinear([dom],[rng])
       · 折线     for 循环拼 'M/L' 字符串       → RSD3.line()（.defined() 表达断点）
       · 颜色插值 Math.round 手算线性插值       → RSD3.interpolateRgb()
       · 建节点   字符串拼接                    → d3 selection（append/attr/text）
     选 d3 的收益：断点、分段线性插值、刻度与坐标轴这些"容易写错且难自测"的部分
     交给成熟库；比例尺的除零/反向值域语义有统一实现，不再每个视图各写一遍。

   【为什么对外仍然是字符串】
     16 个视图的调用点一律是 `host.innerHTML = RSChart.xxx(opts)`，本轮**不允许**改动
     任何调用方。因此本模块内部虽然用 d3 建的是真实 DOM 节点，最后仍通过
     RSD3.serialize() 序列化成字符串返回；返回类型与改造前完全一致（HTML 片段）。
     代价是一次序列化，收益是 16 个视图一行都不用改。

   【降级】
     本模块不直接使用 window.d3，只用 window.RSD3。若 vendor/d3.v7.min.js 没加载成功，
     RSD3.available 为 false，但 RSD3 仍提供等价的比例尺/生成器/颜色插值与选择集实现，
     本模块的行为（返回值形状、坐标、颜色）保持不变 —— 不会白屏。

   【覆盖本项目全部图型】
     RSChart.line()     折线/多曲线时间序列（含底纹区间、竖向标记、当前游标）
     RSChart.bars()     柱状直方图（离散分箱）
     RSChart.hbars()    横向条形图（双色对比，如 A/B 方案）
     RSChart.heat()     矩阵热力表（返回 <table> 的 HTML 片段，不是 SVG）
     RSChart.kpis()     KPI 卡片组（所有视图顶部的指标行统一走它）

   【统一语义色板 PALETTE】
     上一版把颜色散落在各视图里（view*.js 共 177 处硬编码，同一个"绿"有 3 个值），
     本版收口成 PALETTE + 一组取值函数（congestionColor/paxColor/doorColor/seriesColor），
     视图一律引用，不再写死颜色。若需换肤只改这一处。

   【安全约定】
     所有来自引擎 JSON 的文本（站名、乘客状态名、序列 name）都必须净化后再进 DOM。
     本模块有两条输出通道，净化方式不同：
       · 走 RSD3/d3 的 .text()  → 写入 textContent，**不需要也不能**再 esc()，
                                  否则 "&" 会被显示成字面量 "&amp;"（双重转义）；
       · 走字符串拼 HTML        → 必须先 esc()（图例、KPI 卡片、热力表的 <table>）。
     下面每个输出点都标明了它走的是哪条通道。
   ============================================================================ */
window.RSChart = (function () {

  /* ------------------------------------------------------------------ 内部小工具 */

  /* 坐标取 1 位小数：与改造前手写实现（toFixed(1)）保持同样的视觉与字符串体积，
     避免序列化出的 path 里出现 15 位浮点噪声（d3 的 line 生成器默认不取整）。 */
  var r1 = RSD3.r1;

  /** 本模块统一的转义入口（转发到 RSUtil.esc，便于将来替换实现）。
   *  只用于"拼 HTML 字符串"的输出点；写 .text() 的地方不要调用它。 */
  function esc(v) { return RSUtil.esc(v); }

  /* 本模块的图表内部文字（刻度/标注）沿用改造前的 10px 内联字号，
     以保持 16 个视图已有的视觉基线不变；RSD3 轴的**默认**字号是项目桌面风格的
     12px（css/railsys.css:40 的 body 字号），需要时按视图指定即可。 */
  var CHART_FONT = 11;

  /* ================================================================ ① 折线图 */

  /* ---------------------------------------------------------------- 折线图
     opts = {
       ticks: [t...],                       // 横轴刻度值（仿真秒）
       series: [{name, color, values:[...]}],
       width, height,
       yLabel, xLabel,
       bands: [[t0,t1], ...],               // 底纹区间（如门洞开放窗口）
       markers: [t...],                     // 竖向标记（门洞状态变化点）
       cursor: t,                           // 当前游标
       yMin, yMax,                          // 可选，强制纵轴范围
       integerY: true
     }
     values[i] 与 ticks[i] 一一对应；值为 null/undefined/非有限数时曲线在该点「断开」
     （而不是画到 0），这样缺测数据不会被误读成「客流为 0」。
  ---------------------------------------------------------------- */
  /**
   * 折线/多曲线时间序列图。
   * @param {Object} opts 见上方注释块
   * @returns {string} 形如 '<div class="chart-wrap"><svg .../>...<div class="chart-legend">...</div></div>'
   *
   * 坐标系：X = 仿真秒（ticks[0] → ticks[n-1]），Y = 指标值（自动取全序列极值 + 8% 留白）。
   * 布局常量：左内边距 46px 放纵轴数字，下内边距 24px 放 HH:MM:SS 刻度，
   *           上/右 10/12px 仅留描边空间（图内不画标题，标题由视图的 .ana-title 提供）。
   */
  function line(opts) {
    // 尺寸与内边距：内边距写死是为了让不同视图里的折线图视觉基线一致
    var W = opts.width || 800, H = opts.height || 220;
    var PAD_L = 46, PAD_R = 12, PAD_T = 16, PAD_B = 26;
    var ticks = opts.ticks || [];
    var n = ticks.length;
    // 过滤掉没有 values 的空序列，避免后续取值时判空
    var series = (opts.series || []).filter(function (s) { return s && s.values && s.values.length; });
    if (!n || !series.length) {
      return '<div class="empty">无可绘制的数据</div>';      // 空态：与其它视图统一用 .empty
    }
    var t0 = ticks[0], t1 = ticks[n - 1];
    if (t1 === t0) t1 = t0 + 1;        // 只有一个刻度时人为撑开定义域，避免比例尺除零

    // ---- 求值域：只看有限数值；全是无效值时用 [0,1] 占位，保证坐标轴仍可绘制
    var vmax = -Infinity, vmin = Infinity;
    series.forEach(function (s) {
      for (var i = 0; i < s.values.length; i++) {
        var v = s.values[i];
        if (typeof v === 'number' && isFinite(v)) { if (v > vmax) vmax = v; if (v < vmin) vmin = v; }
      }
    });
    if (vmax === -Infinity) vmax = 1;
    if (vmin === Infinity) vmin = 0;
    if (opts.yMin !== undefined) vmin = opts.yMin;        // 调用方强制范围（如固定 0~1 的比率轴）
    if (opts.yMax !== undefined) vmax = opts.yMax;
    if (vmax === vmin) vmax = vmin + 1;                   // 常数序列：撑开 1 个单位避免除零
    var pad = (vmax - vmin) * 0.08;                       // 上下各留 8% 留白，曲线不贴边
    vmin = Math.max(0, vmin - pad);                       // 本项目指标均为非负，下界不低于 0
    vmax = vmax + pad;

    // ---- 两个比例尺：注意 Y 是反向的（像素 y 向下增长，而数值向上增长）
    // 用 d3.scaleLinear 替代手写的 RSUtil.lin：定义域/值域两端互换即得反向轴，
    // 与 d3 的坐标轴、line 生成器共用同一套"数据 → 像素"语义，不需要再手算分母。
    var X = RSD3.scaleLinear([t0, t1], [PAD_L, W - PAD_R]);
    var Y = RSD3.scaleLinear([vmin, vmax], [H - PAD_B, PAD_T]);

    // ---- 建 SVG 根：d3 的 selection/append 构造真实节点，最后再序列化成字符串
    var svg = RSD3.svgRoot(W, H, 'chart-svg');

    // ---- ① 最先画底纹区间（列车停站窗口 / 门洞开放窗口）：必须画在网格与曲线之下
    (opts.bands || []).forEach(function (b) {
      var x0 = X(b[0]), x1 = X(b[1]);
      svg.append('rect')
         .attr('x', r1(x0)).attr('y', PAD_T)
         // Math.max(1, ...) 保证极窄区间仍可见（1px 竖条）
         .attr('width', r1(Math.max(1, x1 - x0))).attr('height', H - PAD_T - PAD_B)
         .attr('fill', '#dff0d8').attr('opacity', 0.55);
    });

    // ---- ② 横向网格 + 纵轴刻度（5 条：0/25/50/75/100%）
    // 用 d3 的 axisLeft 生成刻度：tickSize 取负值 = 刻度线向绘图区内画，正好就是网格线；
    // 刻度值显式给出（0/25/50/75/100% 五个等分点），保持改造前"5 条网格"的密度与位置。
    var yTicks = 4;
    var yValues = [];
    for (var i = 0; i <= yTicks; i++) yValues.push(vmin + (vmax - vmin) * i / yTicks);
    svg.append('g').attr('class', 'axis axis-y').attr('transform', 'translate(' + PAD_L + ',0)')
       .call(RSD3.axisLeft(Y, {
         tickValues: yValues,
         tickSize: -(W - PAD_L - PAD_R),
         tickPadding: 4,
         fontSize: CHART_FONT,
         // 轴文字走 textContent（安全），无需 esc()；这里只做数值格式化
         tickFormat: function (v) { return opts.integerY === false ? Number(v).toFixed(1) : String(Math.round(v)); }
       }));

    // ---- ③ 横轴刻度（最多 8 个：按 ceil(n/8) 抽样，避免标签重叠成一团）
    // 同样是 axisBottom + 负 tickSize：竖网格线与 HH:MM:SS 标签一次生成。
    var xStep = Math.max(1, Math.ceil(n / 8));
    var xValues = [];
    for (var j = 0; j < n; j += xStep) xValues.push(ticks[j]);
    svg.append('g').attr('class', 'axis axis-x').attr('transform', 'translate(0,' + (H - PAD_B) + ')')
       .call(RSD3.axisBottom(X, {
         tickValues: xValues,
         tickSize: -(H - PAD_T - PAD_B),
         tickPadding: 12,          // 标签与轴线的距离，等价于改造前的 "+12px"
         fontSize: CHART_FONT,
         tickFormat: function (v) { return RSUtil.hms(v); }   // 横轴统一显示为 HH:MM:SS
       }));

    // ---- ④ 竖向标记（门洞状态变化点）：金色虚线，与底纹区间语义区分开
    (opts.markers || []).forEach(function (t) {
      var x = X(t);
      svg.append('line')
         .attr('x1', r1(x)).attr('y1', PAD_T).attr('x2', r1(x)).attr('y2', H - PAD_B)
         .attr('stroke', '#c8a24a').attr('stroke-width', 1).attr('stroke-dasharray', '2,2');
    });

    // ---- ⑤ 曲线本体：用 d3.line() 生成 path
    // 关键差异（为什么要换成它）：d3.line() 的 .defined() 就是"断点"的语义化写法 ——
    // 无效值处自动收笔、下一个有效值处重新用 M 起笔，不需要自己维护 started 状态位。
    // 数据先铺成 [t, v] 点对数组，x/y 访问器同时完成"取整到 1 位小数"的格式化。
    series.forEach(function (se) {
      var pts = [];
      for (var k = 0; k < ticks.length; k++) pts.push([ticks[k], se.values[k]]);
      var gen = RSD3.line()
        .x(function (p) { return r1(X(p[0])); })
        .y(function (p) { return r1(Y(p[1])); })
        .defined(function (p) { return typeof p[1] === 'number' && isFinite(p[1]); });
      var d = gen(pts);
      if (d) {
        // se.dash 传 SVG 虚线段长，如 '4,3'；se.width 可单独加粗
        svg.append('path').attr('d', d).attr('fill', 'none')
           .attr('stroke', se.color || '#0a246a').attr('stroke-width', se.width || 1.4)
           .attr('stroke-dasharray', se.dash || null);   // 与 d3 一致：null 表示移除该属性
      }
    });

    // ---- ⑥ 当前游标（回放时间点）：绿色实线 + 左上角时间文字，画在曲线之上
    if (opts.cursor !== undefined && opts.cursor !== null) {
      var cx = X(opts.cursor);
      svg.append('line')
         .attr('x1', r1(cx)).attr('y1', PAD_T).attr('x2', r1(cx)).attr('y2', H - PAD_B)
         .attr('stroke', '#0a8f2a').attr('stroke-width', 1.6);
      svg.append('text')
         .attr('x', r1(cx + 3)).attr('y', PAD_T + 11)
         .attr('font-size', CHART_FONT).attr('fill', '#0a8f2a')
         .text(RSUtil.hms(opts.cursor));      // .text() 走 textContent，无需 esc()
    }

    // ---- ⑦ 轴框：最后画，保证四条边压住曲线端点的毛刺
    svg.append('rect')
       .attr('x', PAD_L).attr('y', PAD_T).attr('width', W - PAD_L - PAD_R).attr('height', H - PAD_T - PAD_B)
       .attr('fill', 'none').attr('stroke', '#aca899');
    if (opts.yLabel) {
      svg.append('text').attr('x', 4).attr('y', PAD_T + 10)
         .attr('font-size', CHART_FONT).attr('fill', '#555')
         .text(opts.yLabel);
    }

    // ---- ⑧ 图例：SVG 内不放图例（避免与绘图区抢位置），放在 SVG 下方用 HTML 排版。
    // 这一段是**字符串拼 HTML** 通道，序列 name 来自调用方（可能含引擎文本），必须 esc()。
    var legend = '<div class="chart-legend">';
    series.forEach(function (se) {
      legend += '<span><i style="background:' + (se.color || '#0a246a') + '"></i>' + esc(se.name) + '</span>';
    });
    legend += '</div>';

    return '<div class="chart-wrap">' + RSD3.serialize(svg) + legend + '</div>';
  }

  /* ============================================================== ② 柱状图 */

  /* ------------------------------------------------------------- 柱状图 */
  /**
   * 柱状直方图（离散分箱，如「站台各门洞候车人数」）。
   * @param {Object} opts
   * @param {Array<{label:string,value:number,color?:string}>} opts.items 数据项
   * @param {number} [opts.width=520] 画布宽
   * @param {number} [opts.height=190] 画布高
   * @param {string} [opts.color='#3a6ea5'] 统一柱色（item.color 优先）
   * @returns {string} chart-wrap 片段；无数据时返回空态 div
   *
   * 特点：柱子按 items.length 均分宽度（bw），柱体占槽宽 70%、左侧留 15% 间隙，
   *       柱顶标注数值，柱底标注 label。
   */
  function bars(opts) {
    var W = opts.width || 520, H = opts.height || 190;
    // 这里 PAD_B = 34 比折线图更大：横轴是两行文字标签（如站名 + 方向）
    var PAD_L = 40, PAD_R = 10, PAD_T = 12, PAD_B = 34;
    var items = opts.items || [];
    if (!items.length) return '<div class="empty">无数据</div>';
    var vmax = 0;
    items.forEach(function (it) { if (it.value > vmax) vmax = it.value; });
    if (vmax <= 0) vmax = 1;                 // 全零或负值（异常数据）时避免除零
    var bw = (W - PAD_L - PAD_R) / items.length;   // 每个柱子的槽宽

    // 值 → 像素：d3.scaleLinear（负值域实现"0 在底部、值越大越靠上"）
    var Y = RSD3.scaleLinear([0, vmax], [H - PAD_B, PAD_T]);
    var svg = RSD3.svgRoot(W, H, 'chart-svg');

    // 横向网格 + 纵轴刻度（5 档：0/25/50/75/100%）
    // 刻度值显式给出，保证与改造前一样正好 5 条、且最上面一条落在 vmax 上。
    var gv = [];
    for (var gi = 0; gi <= 4; gi++) gv.push(vmax * gi / 4);
    svg.append('g').attr('class', 'axis axis-y').attr('transform', 'translate(' + PAD_L + ',0)')
       .call(RSD3.axisLeft(Y, {
         // 这里用 RSD3 轴的**默认**字号（12px 桌面风格）：柱状图纵轴只有 5 个数字标签，
         // PAD_L = 40 足够容纳，读起来比 10px 更清楚。
         tickValues: gv,
         tickSize: -(W - PAD_L - PAD_R),
         tickFormat: function (v) { return String(Math.round(v)); }
       }));

    // 柱子：高度按 value/vmax 归一后乘绘图区高度
    items.forEach(function (it, i) {
      var y = Y(it.value);
      var x = PAD_L + bw * i + bw * 0.15;     // 左侧留 15% 槽宽做间隙
      var w = bw * 0.7;                       // 柱体占 70% 槽宽
      svg.append('rect')
         .attr('x', r1(x)).attr('y', r1(y)).attr('width', r1(w)).attr('height', r1(H - PAD_B - y))
         .attr('fill', it.color || opts.color || '#3a6ea5').attr('stroke', '#0a246a').attr('stroke-width', 0.5);
      // 数值标注：0 值时跳过，避免柱顶出现一堆 "0" 挤在一起
      if (it.value > 0) {
        svg.append('text').attr('x', r1(x + w / 2)).attr('y', r1(y - 2))
           .attr('text-anchor', 'middle').attr('font-size', 9).attr('fill', '#333')
           .text(String(it.value));       // 数值走 textContent
      }
      // 横轴标签（站名/分箱文案）：可能来自引擎文本，但走 .text() → 无需 esc()
      svg.append('text').attr('x', r1(x + w / 2)).attr('y', H - PAD_B + 12)
         .attr('text-anchor', 'middle').attr('font-size', 9).attr('fill', '#555')
         .text(it.label);
    });
    // 轴框
    svg.append('rect')
       .attr('x', PAD_L).attr('y', PAD_T).attr('width', W - PAD_L - PAD_R).attr('height', H - PAD_T - PAD_B)
       .attr('fill', 'none').attr('stroke', '#aca899');
    return '<div class="chart-wrap">' + RSD3.serialize(svg) + '</div>';
  }

  /* ================================================== ③ 横向条形图（双色） */

  /* --------------------------------------------------- 横向条形图（双色） */
  /**
   * 横向双色条形图，用于「同一组对象的两个指标对比」（如 计划/实际、上行/下行）。
   * @param {Object} opts
   * @param {Array<{label:string,a:number,b:number}>} opts.rows 每行一个对象
   * @param {number} [opts.width=560] 画布宽
   * @param {number} [opts.labelWidth=62] 左侧标签列宽（按最长站名调整）
   * @param {string} [opts.nameA='A'] 系列 A 名称（图例）
   * @param {string} [opts.nameB='B'] 系列 B 名称（图例）
   * @param {string} [opts.colorA='#3a6ea5'] / opts.colorB='#d97b1f'
   * @returns {string} chart-wrap 片段
   *
   * 高度自适应：H = 顶部图例 16px + 行数×16px + 底部 6px，行数多时图自然变高，
   * 由外层 .ana-scroll 容器负责滚动，而不是压缩行高。
   */
  function hbars(opts) {
    var rows = opts.rows || [];
    if (!rows.length) return '<div class="empty">无数据</div>';
    var W = opts.width || 560, rowH = 16, PAD_L = opts.labelWidth || 62, PAD_R = 44, PAD_T = 16;
    var H = PAD_T + rows.length * rowH + 6;
    var vmax = 1;
    rows.forEach(function (r) {
      vmax = Math.max(vmax, r.a || 0, r.b || 0);      // 两个系列共用一个值域，保证视觉可比
    });
    var plotW = W - PAD_L - PAD_R;
    // 横向比例尺：值 → 条长（d3.scaleLinear，定义域从 0 起，条长与数值成正比）
    var X = RSD3.scaleLinear([0, vmax], [0, plotW]);
    var svg = RSD3.svgRoot(W, H, 'chart-svg');

    // 图例（画在 SVG 顶部，与折线图的 HTML 图例不同，这里为了紧贴条形区）
    // 图例文案是调用方给的系列名，走 .text() 安全通道
    svg.append('rect').attr('x', PAD_L).attr('y', 2).attr('width', 9).attr('height', 9)
       .attr('fill', opts.colorA || '#3a6ea5');
    svg.append('text').attr('x', PAD_L + 13).attr('y', 10).attr('font-size', CHART_FONT).attr('fill', '#333')
       .text(opts.nameA || 'A');
    svg.append('rect').attr('x', PAD_L + 76).attr('y', 2).attr('width', 9).attr('height', 9)
       .attr('fill', opts.colorB || '#d97b1f');
    svg.append('text').attr('x', PAD_L + 89).attr('y', 10).attr('font-size', CHART_FONT).attr('fill', '#333')
       .text(opts.nameB || 'B');

    // 每行两条 5px 高的细条（A 在上、B 在下），右侧标注 "a/b" 原文
    rows.forEach(function (r, i) {
      var y = PAD_T + i * rowH;
      // 行标签（站名等）走 .text()；右侧数值走 RSUtil.num() 以免出现 NaN/undefined
      svg.append('text').attr('x', PAD_L - 4).attr('y', y + 11)
         .attr('text-anchor', 'end').attr('font-size', CHART_FONT).attr('fill', '#333')
         .text(r.label);
      svg.append('rect').attr('x', PAD_L).attr('y', y + 2).attr('width', r1(X(r.a || 0))).attr('height', 5)
         .attr('fill', opts.colorA || '#3a6ea5');
      svg.append('rect').attr('x', PAD_L).attr('y', y + 8).attr('width', r1(X(r.b || 0))).attr('height', 5)
         .attr('fill', opts.colorB || '#d97b1f');
      svg.append('text').attr('x', PAD_L + plotW + 2).attr('y', y + 11)
         .attr('font-size', 9).attr('fill', '#555')
         .text(RSUtil.num(r.a) + '/' + RSUtil.num(r.b));
    });
    return '<div class="chart-wrap">' + RSD3.serialize(svg) + '</div>';
  }

  /* ================================================== ④ 矩阵热力表 */

  /* ------------------------------------------------------ 矩阵热力表 */
  /**
   * OD / 换乘等二维矩阵热力表。
   * @param {Object} opts
   * @param {number[][]} opts.matrix 矩阵数据，matrix[i][j]
   * @param {string[]} opts.labels 行列共用的标签（站名/时段名）
   * @param {number[]} [opts.rgb=[10,36,106]] 热力深色端
   * @param {string} [opts.corner='起点\\终点'] 左上角表头文案
   * @returns {string} <table class="tbl mat"> 片段；无数据时空态 div
   *
   * 注意：返回的是 HTML 表格而不是 SVG——因为热力表需要「固定首列 + 单元格文本可选可复制」，
   *       用 <table> 才能复用 .mat 的 CSS 固定列行为。
   * 细节：单元格字号/前景色按 t 是否 > 0.55 在黑白之间切换，保证深底上文字可读；
   *       值为 0 的格子留空（而不是显示 0），让「有流量」的格子自然凸显。
   */
  function heat(opts) {
    var mat = opts.matrix || [];
    var labels = opts.labels || [];
    if (!mat.length) return '<div class="empty">无数据</div>';
    var vmax = 1;
    // 取矩阵最大值作为着色上界（不依赖 labels 长度，矩阵可以不方）
    mat.forEach(function (row) { row.forEach(function (v) { if (v > vmax) vmax = v; }); });
    var rgb = opts.rgb || [10, 36, 106];
    // 热力渐变改用 d3.interpolateRgb：白 → 深色端 sRGB 线性插值。
    // 插值器建一次即可（每格都新建会把 O(n²) 的表格渲染拖慢），所以放在循环外。
    var ramp = RSD3.interpolateRgb('#ffffff', 'rgb(' + rgb[0] + ',' + rgb[1] + ',' + rgb[2] + ')');
    // 这一段整体是"字符串拼 HTML"通道（<table> 不是 SVG），所有引擎文本必须 esc()
    var html = '<table class="tbl mat"><thead><tr><th class="l">' + esc(opts.corner || '起点\\终点') + '</th>';
    for (var j = 0; j < labels.length; j++) html += '<th>' + esc(labels[j]) + '</th>';
    html += '<th>合计</th></tr></thead><tbody>';
    // 行：首列标签 + 各单元格 + 行合计
    for (var i = 0; i < mat.length; i++) {
      html += '<tr><td class="l">' + esc(labels[i] !== undefined ? labels[i] : String(i)) + '</td>';
      var sum = 0;
      for (var k = 0; k < mat[i].length; k++) {
        var v = mat[i][k];
        sum += v;
        var t = vmax > 0 ? v / vmax : 0;
        // 深色底（t>0.55）用白字，浅色底用黑字
        var fg = t > 0.55 ? '#fff' : '#000';
        html += '<td style="background:' + ramp(t) + ';color:' + fg + '">' + (v === 0 ? '' : esc(String(v))) + '</td>';
      }
      html += '<td><b>' + esc(String(sum)) + '</b></td></tr>';
    }
    // 列合计（单独再扫一遍矩阵，因为行优先时拿不到列和）
    html += '<tr><td class="l"><b>合计</b></td>';
    for (var c = 0; c < labels.length; c++) {
      var cs = 0;
      for (var r = 0; r < mat.length; r++) cs += (mat[r][c] || 0);   // 允许短行：缺失按 0
      html += '<td><b>' + esc(String(cs)) + '</b></td>';
    }
    html += '<td></td></tr>';       // 右下角交叉格留空
    html += '</tbody></table>';
    return html;
  }

  /* ================================================== ⑤ 语义色板与取值函数 */

  /* ==========================================================================
     ★ 统一语义色板（Single Source of Truth）
     来源：上一版前端文档 §3.6「视觉设计语言」明确定义了三组语义色，本版此前把颜色
     散落在各视图里（view*.js 共 177 处硬编码，其中同一个"绿"有 3 个值、同一个"橙"有 3 个值），
     乘客状态配色表甚至在 viewPlatform.js 与 viewPassenger.js 各写了一份完全相同的副本。
     这里收口成一处，视图一律引用 RSChart.PALETTE / 相应取值函数，不再写死颜色。

       拥挤度四级   畅通 → 较忙 → 拥挤 → 超饱和   （对标 §3.6）
       列车线       计划(灰) / 上行(蓝) / 下行(紫) / 晚点(红) / 终到(绿)
       乘客状态     14 态统一取色（原两处副本合并）
       门洞三态     封堵 / 下车中 / 上车中
       中性系列     需要多序列时的固定顺序，避免各处随手取色
     ========================================================================== */
  var PALETTE = {
    // 拥挤度四级：t 为「断面载客 ÷ 参考定员」的阈值上界（最后一档为兜底）
    congestion: [
      { t: 0.30, name: '畅通', color: '#2f9e44' },
      { t: 0.60, name: '较忙', color: '#e8b923' },
      { t: 1.00, name: '拥挤', color: '#e08a1e' },
      { t: 99, name: '超饱和', color: '#c02a2a' }
    ],
    // 列车运行线
    train: { plan: '#b9b4a6', up: '#1f6fd0', down: '#6a1b9a', late: '#c02a2a', done: '#16720f' },
    // 门洞三态（与引擎 DoorCorridorState 0/1/2 对齐）
    door: ['#3a3a3a', '#e08a1e', '#2f9e44'],
    doorName: ['封堵（无列车停靠）', '列车处理下车中', '列车处理上车中'],
    // 乘客状态 0..13（与引擎 PassengerStatus 对齐）
    // 5 = 在车：原来是灰色（与"已离站"的浅灰、未入池的深灰糊在一起），
    // 改为绿色 —— 语义上"人在车上正常行驶"本就该是正向色，也在环图/散布图里和灰色系拉开。
    // 注意：12（特殊/其他）用的是 #0a8f2a，与这里的 #16a34a 特意错开，避免两个绿分不清。
    pax: {
      0: '#9a9a9a', 1: '#7f7f7f', 2: '#1f6fd0', 3: '#1f6fd0', 4: '#12a5a5',
      5: '#16a34a', 6: '#d97b1f', 7: '#d97b1f', 8: '#d97b1f', 9: '#c9c9c9',
      10: '#c02a2a', 11: '#8a2be2', 12: '#0a8f2a', 13: '#d97b1f'
    },
    // 中性序列（多曲线/多分类时的固定顺序）
    series: ['#1f6fd0', '#d97b1f', '#12a5a5', '#6a1b9a', '#2f9e44', '#c02a2a',
             '#8a6d1a', '#8a8a8a', '#8a2be2', '#a86400'],
    // 语义状态色
    ok: '#16720f', good: '#2f9e44', warn: '#e8b923', bad: '#c02a2a', muted: '#8a8a8a',
    // 界面主色（与 css 变量一致）
    accent: '#1f6fd0', chrome: '#0a246a', chrome2: '#3a6ea5', border: '#aca899'
  };

  /** 拥挤度分级：传入 断面载客÷参考定员，返回 {name,color,t} */
  /**
   * 拥挤度分级。
   * @param {number} v 归一化载客率（断面载客 ÷ 参考定员），可以 >1
   * @returns {{t:number,name:string,color:string}} 命中的档位对象（引用 PALETTE 内部对象，勿改写）
   * 边界处理：非数字/负数按 0 处理（归入「畅通」）；超出所有阈值时返回最后一档「超饱和」。
   */
  function congestionLevel(v) {
    var x = Number(v);
    if (!isFinite(x) || x < 0) x = 0;
    for (var i = 0; i < PALETTE.congestion.length; i++)
      if (x < PALETTE.congestion[i].t) return PALETTE.congestion[i];     // 严格小于阈值上界
    return PALETTE.congestion[PALETTE.congestion.length - 1];
  }
  /** 只要颜色：拥挤度 → 颜色字符串（②③⑨⑯ 等图例/着色统一调用） */
  function congestionColor(v) { return congestionLevel(v).color; }

  /* 连续热力着色（拥挤度叠加视图专用）：**新增**的取值函数，不影响上面四个既有函数的语义。
     口径：阈值语义仍然是四级（畅通<0.30≤较忙<0.60≤拥挤<1.00≤超饱和），
     但阈值之间不再"硬切"，而是用 d3.interpolateRgb 在相邻两档颜色之间连续过渡 ——
     这样同一段运行线内部浓淡是渐变的，"哪一段更挤"可以直接从颜色深浅读出来。
     实现要点：把色板的四个阈值点作为插值节点（阈值点上仍然严格命中该档颜色），
     4 次 interpolateRgb 建一次并缓存，避免每条线段都新建插值器。 */
  var rampCache = null;
  function congestionRamp(v) {
    var L = PALETTE.congestion;
    if (!rampCache) {
      // 节点：0 → 0.30 → 0.60 → 1.00 → 1.62（末档给一段外推空间，>1 的越饱和值仍能变深）
      var dom = [0, L[0].t, L[1].t, L[2].t, 1.62];
      var col = [L[0].color, L[0].color, L[1].color, L[2].color, L[3].color];
      var segs = [];
      for (var i = 0; i + 1 < dom.length; i++) segs.push(RSD3.interpolateRgb(col[i], col[i + 1]));
      rampCache = { dom: dom, segs: segs };
    }
    var x = Number(v);
    if (!isFinite(x) || x < 0) x = 0;
    var dom2 = rampCache.dom, idx = 0;
    for (var k = 1; k < dom2.length; k++) if (x >= dom2[k]) idx = k;
    if (idx > rampCache.segs.length - 1) idx = rampCache.segs.length - 1;
    var a = dom2[idx], b = dom2[idx + 1];
    var f = (b - a) ? (x - a) / (b - a) : 0;
    return rampCache.segs[idx](f < 0 ? 0 : (f > 1 ? 1 : f));
  }

  /** 乘客状态码 → 颜色；未知码返回中性灰，便于发现「引擎新增状态但前端未登记」 */
  function paxColor(k) { return PALETTE.pax[Number(k)] || PALETTE.muted; }
  /** 门洞状态码（0 封堵/1 下车中/2 上车中）→ 颜色 */
  function doorColor(k) { return PALETTE.door[Number(k)] || PALETTE.muted; }
  /** 中性序列取色（循环） */
  /**
   * 中性序列取色（循环使用）。
   * @param {number} i 序列下标（可为任意整数）
   * @returns {string} 颜色；下标先取整，负数也能正确回绕
   */
  function seriesColor(i) { return PALETTE.series[((i | 0) % PALETTE.series.length + PALETTE.series.length) % PALETTE.series.length]; }
  /** 拥挤度图例 HTML（各视图统一，避免各写一套） */
  /**
   * 拥挤度四级图例 HTML（②③⑨⑯ 视图头部统一使用）。
   * @returns {string} 形如 '<div class="lgd"><span><i style="background:#2f9e44"></i>畅通（&lt;0.30）</span>...</div>'
   * 最后一档阈值 99 不显示具体数字，改显示 (≥1.00)，因为它是「兜底档」。
   */
  function congestionLegend() {
    return '<div class="lgd">' + PALETTE.congestion.map(function (c) {
      return '<span><i style="background:' + c.color + '"></i>' + esc(c.name) +
             (c.t < 90 ? '（&lt;' + c.t.toFixed(2) + '）' : '（≥1.00）') + '</span>';
    }).join('') + '</div>';
  }

  /* --------------------------------------------- KPI 卡组（.ana-row 内容） */
  /**
   * KPI 卡片组。
   * @param {Array<{label:string,value:*,cls?:string,small?:boolean}>} items 指标项
   * @returns {string} '<div class="ana-row"><div class="kpi">...</div>...</div>'
   * 说明：label/value 都过 esc()；small=true 用于长数值（如大整数乘客数）自动缩小字号。
   */
  function kpis(items) {
    var h = '<div class="ana-row kpis">';
    items.forEach(function (it) {
      // flag 是可选的语义标记（如「达标」「未达标」），渲染成卡片底部的一枚小胶囊，
      // 用它替代「指标 X：已达成（…）」这类整句说明，信息量不变但不占正文。
      var flag = it.flag
        ? '<em class="kpi-flag' + (it.flag.tone ? ' ' + it.flag.tone : '') + '">' + esc(it.flag.text) + '</em>'
        : '';
      h += '<div class="kpi ' + (it.cls || '') + '"><span>' + esc(it.label) + '</span><b' +
           (it.small ? ' class="sm"' : '') + '>' + esc(it.value) + '</b>' + flag + '</div>';
    });
    return h + '</div>';
  }

  /* 对外导出：4 种图型 + KPI + 色板 + 取色函数。
     注意：这里的成员名与签名都与改造前**完全一致**（16 个视图的调用点一行未改），
     congestionRamp 是本轮为"连续热力着色"新增的成员，属于向后兼容的扩展。 */
  return {
    line: line, bars: bars, hbars: hbars, heat: heat, kpis: kpis,
    PALETTE: PALETTE,
    congestionLevel: congestionLevel, congestionColor: congestionColor,
    congestionRamp: congestionRamp,
    congestionLegend: congestionLegend,
    paxColor: paxColor, doorColor: doorColor, seriesColor: seriesColor
  };
})();
