/* ============================================================================
   viewOverview.js —— ① 推演总览（第二代：数字瘦身 + 大图优先）
   ----------------------------------------------------------------------------
   【改版依据】（10-18 与指导老师沟通，00:02:26 / 00:24:41）
     "主界面上的数值应该尽量少，有一些东西可以让他用侧边的、或者弹窗的形式，
      或者配一些图的形式。"
     旧版这里是 4 个板块 × 31 张数字卡 + 1 张柱图，一眼全是数字、还要往下拉很久。
     新版只保留 4 个 Hero 指标 + 4 张主图，其余 20 多项读数收进页尾的 .drawer 抽屉
     （默认收起），要核对口径时再展开 —— 数字没丢，只是不再抢主画布。

   【数据来源】
     app.data.overview —— 引擎总报告（GET /api/overview，即 dataset.json 的切片）
     RSMacroData      —— 各站逐刻序列（算"峰值拥挤度""最挤车站"，与 ⑱ 宏观推演同源）

   【口径纪律】
     · 所有数值都过 RSUtil.num / pct / hms，禁止自行 toFixed；
     · "最大站台容量比"是派生量（峰值 ÷ 安全容量），角标必须写明来源（引擎设置 or 界面口径）；
     · 空数据走"去 ⑫ 跑引擎"的引导，不显示 0（0 会被误读成"仿真结果就是 0"）。
   ============================================================================ */
var ViewOverview = (function () {
  var view = {
    /** 首次进入：写占位（幂等，data-built 跟元素走） */
    onConfig: function () {
      var host = document.querySelector('#view-overview');
      if (host && !host.getAttribute('data-built')) {
        host.setAttribute('data-built', '1');
        host.innerHTML = '<div class="empty">正在加载…</div>';
      }
    },

    /** 每次切到本视图：装配 + 重绘 */
    onShow: function (app) {
      this.onConfig(app);
      var self = this;
      // 站台峰值、全站曲线都来自宏观数据层（与 ⑱ 同源）。这里 ensure 只是复用缓存，
      // 不会重复发请求；首次进 overview 时才会去取 dataset。
      if (window.RSMacroData) {
        RSMacroData.ensure(app).then(function () { self.render(app); }, function () { self.render(app); });
      }
      this.render(app);
    },

    /** 无定时器 / 无订阅，无需清理 */
    onHide: function () { },

    /** 尺寸变化：ECharts 由 ResizeObserver 自适应，这里只需兜一次（不整段重绘，避免重建 DOM） */
    setSize: function () {
      if (window.RSChart2) RSChart2.resizeAll();
    },

    /**
     * 重绘整页。
     * @param {Object} app 主控对象
     * @returns {void}
     * 边界：overview 缺失 → 引导文案；RSMacroData 未就绪 → 站台类图表显示空态，其余照常。
     */
    render: function (app) {
      var host = document.querySelector('#view-overview');
      if (!host) return;
      var o = app.data && app.data.overview;
      if (!o) {
        host.innerHTML = '<div class="empty err">尚未加载数据集。请到「⑫ 引擎与数据」运行一次引擎，' +
          '或在工具栏点「运行引擎」。</div>';
        return;
      }
      var m = o.meta || {}, st = o.stats || {}, ev = o.events || {}, cfg = o.config || {};
      var flow = o.flow || {};
      var names = o.statusNames || {};

      /* ---------------- 先把需要的派生量算出来 ---------------- */
      var tot = st.totalPassengers || 0;
      var abRate = tot ? (st.totalAbandoned || 0) / tot : 0;
      // 站台峰值（来自序列层；未就绪时返回 null，图上显示空态）
      var capInfo = (window.RSMacroData && RSMacroData.ready()) ? RSMacroData.capacity() : null;
      var peaks = stationPeaks();          // [{i, peak, ratio}] 或 null
      var worst = peaks ? peaks.slice().sort(function (a, b) { return b.peak - a.peak; })[0] : null;

      var h = '';

      /* ---------------- Hero：只留 4 个"答辩要讲"的数 ---------------- */
      h += '<div class="hero-row">';
      // ① 等效加速比：导师点名要的"硬指标"（00:27:50）
      h += hero('等效加速比', '×' + RSUtil.num(m.speedup), 'ok',
        '仿真 ' + RSUtil.hms(m.simSeconds) + ' / 墙钟 ' + RSUtil.num(m.wallTimeSec) + ' s');
      // ② 最大站台容量比
      h += hero('最大站台容量比',
        worst ? (Math.round(worst.ratio * 100) + '%') : '—',
        worst ? (worst.ratio >= 1 ? 'bad' : worst.ratio >= 0.85 ? 'warn' : 'ok') : '',
        worst ? ((worst.i + 1) + ' 站峰值 ' + worst.peak + ' 人 / 容量 ' + (capInfo ? capInfo.cap : '—') + ' 人') : '站台序列尚未就绪');
      // ③ 未完成乘客（= 总数 − 离站 − 弃乘 − 疏散，口径见引擎 CalculateStats）
      h += hero('未完成乘客', RSUtil.num(st.unfinished), (st.unfinished ? 'warn' : 'ok'),
        '弃乘 ' + RSUtil.num(st.totalAbandoned) + ' 人（' + RSUtil.pct(abRate) + '）· 离站率 ' +
        RSUtil.pct(tot ? (st.totalDeparted || 0) / tot : 0));
      // ④ 平均等待
      h += hero('平均等待', RSUtil.num(st.averageWaitTime, 1) + '<small>s</small>',
        (st.averageWaitTime > 180 ? 'warn' : ''),
        '平均行程 ' + RSUtil.num(st.averageTravelTime, 1) + ' s · 总乘客 ' + RSUtil.num(tot));
      h += '</div>';

      /* ---------------- 紧凑读数条：4 个，只做"扫一眼"用 ---------------- */
      h += '<div class="metric-strip">' +
        '<span class="ms">车站 <b>' + RSUtil.num(m.stationCount) + '</b></span>' +
        '<span class="ms">列车 <b>' + RSUtil.num(m.trainCount) + '</b></span>' +
        '<span class="ms">已离站 <b>' + RSUtil.num(st.totalDeparted) + '</b></span>' +
        '<span class="ms">换乘 <b>' + RSUtil.num(st.totalTransfers) + '</b></span>' +
        '<span class="ms">事件 <b>' + RSUtil.num(st.totalEventsProcessed) + '</b></span>' +
        '<span class="ms">生成于 <b>' + RSUtil.esc(m.generatedAt || '—') + '</b></span>' +
        '</div>';

      /* ---------------- 趋势带：给上面 4 个数字"配一条轮廓" ----------------
         4 个 Hero 只是孤零零的数字，"2259.2×"好看但读者不知道整轮怎么走的。
         这里放一条 64px 高的全站在站人数轮廓（同一份 series.pool），
         峰值/谷值用点标出来 —— 数字 + 形状一起读，才不会只看结论不看过程。 */
      h += '<div class="chart-card" style="margin-top:12px">' +
        '<div class="cc-head"><span class="cc-t">本轮客流轮廓</span>' +
        '<span class="cc-n">在站人数 · 逐 10 秒采样 · 红点＝峰值时刻 · 整条带子不占主图位置</span></div>' +
        '<div class="cc-body"><div class="chart-box h64" id="rs-ov-spark"></div></div></div>';

      /* ---------------- 两张主图：时间维 + 构成维 ---------------- */
      h += '<div class="grid-2">';
      h += '<div class="chart-card">' +
        '<div class="cc-head"><span class="cc-t">全站在站人数</span>' +
        '<span class="cc-n">引擎逐 10 秒采样 · 峰谷即"该不该限流"的依据</span></div>' +
        '<div class="cc-body"><div class="chart-box h300" id="rs-ov-line"></div></div>' +
        '<div class="cc-foot">数据源：引擎逐刻采样的在站人数（前端不做平滑）</div></div>';
      h += '<div class="chart-card">' +
        '<div class="cc-head"><span class="cc-t">末态乘客构成</span>' +
        '<span class="cc-n">状态码 → 中文名由引擎给出</span></div>' +
        '<div class="cc-body"><div class="chart-box h220" id="rs-ov-donut"></div></div>' +
        '<div class="cc-foot">"在车 / 候车 / 离站 / 弃乘"四类的比例决定这一轮的服务水平</div></div>';
      h += '</div>';

      /* ---------------- 第二排：站台负荷 Top10 + 服务结论 ---------------- */
      h += '<div class="grid-2" style="margin-top:12px">';
      h += '<div class="chart-card">' +
        '<div class="cc-head"><span class="cc-t">站台峰值负荷 Top 10</span>' +
        '<span class="cc-n">峰值（人）· 颜色 = 与安全容量之比</span></div>' +
        '<div class="cc-body"><div class="chart-box h200" id="rs-ov-top"></div></div></div>';
      h += '<div class="chart-card">' +
        '<div class="cc-head"><span class="cc-t">关键结论</span>' +
        '<span class="cc-n">指标 · 取值 · 判据（逐条对应上方图表）</span></div>' +
        '<div class="cc-body" style="padding:10px 12px">' + conclusionHtml(st, abRate, worst, capInfo, flow) + '</div>' +
        '<div class="cc-foot"><button class="tlb" data-act="goto-macro">看全线宏观推演 →</button> ' +
        '<button class="tlb" data-act="goto-case">看服务水平案例 →</button></div></div>';
      h += '</div>';

      /* ---------------- 抽屉：其余 20 多项读数（默认收起） ---------------- */
      h += drawerHtml(m, st, ev, cfg, names, flow);

      host.innerHTML = h;
      TableFit.scheduleAll(host);

      /* ---------------- 图表 ---------------- */
      paintSpark(host);      // 轮廓带先画：它只占 64px，不参与下面的 resize 争抢
      paintLine(host);
      paintDonut(flow, names);
      paintTop(peaks, capInfo);
      paintStatus(flow, names);
      if (window.RSChart2) setTimeout(function () { RSChart2.resizeAll(); }, 60);
    }
  };

  /* ------------------------------------------------------------ 片段构造 */

  /**
   * Hero 指标卡。
   * @param {string} label 标签
   * @param {string} value 已格式化好的值（可含 <small> 单位）
   * @param {string} cls '' | ok | warn | bad
   * @param {string} sub 副标题（一句解释，必须能独立读懂）
   * @returns {string} HTML
   */
  function hero(label, value, cls, sub) {
    return '<div class="hero ' + (cls || '') + '">' +
      '<div class="h-label">' + RSUtil.esc(label) + '</div>' +
      '<div class="h-value">' + value + '</div>' +
      '<div class="h-sub">' + sub + '</div></div>';
  }

  /**
   * 结论区的 HTML（现象 → 依据 → 结论三段式）。
   * 只写能从数据里直接读出来的话，不做任何预测。
   */
  /**
   * 关键结论卡：**只陈述指标、取值、判据**，不写口语化解说、不做因果归因。
   *
   * 【文案纪律】这一块曾经写成"这一轮说明什么 / 答辩时直接照着讲 / 说明运力不足"，
   * 三个问题：① 面向"讲解者"而不是"使用者"；② 把推断当结论（数据只支持"弃乘率 7.7%"，
   * 不支持"运力不足"这个原因）；③ 用「」强调状态名，像宣传语而不像系统读数。
   * 成熟产品的写法是：**数值 + 参考线 + 状态**，原因留给使用者去查。
   */
  function conclusionHtml(st, abRate, worst, capInfo, flow) {
    var tot = st.totalPassengers || 0;
    var items = [];
    if (worst && capInfo) {
      var lv = worst.ratio >= 1 ? '超饱和' : worst.ratio >= 0.85 ? '拥挤' : worst.ratio >= 0.6 ? '较忙' : '畅通';
      items.push({
        h: '站台负荷',
        b: '<b>站 ' + (worst.i + 1) + '</b> 峰值 <b>' + worst.peak + ' 人</b>，安全容量 ' +
           capInfo.cap + ' 人，占用率 <b>' + Math.round(worst.ratio * 100) + '%</b>' +
           '（分级阈值 60% / 85% / 100%），当前分级：<b>' + lv + '</b>。'
      });
    }
    if (tot) {
      items.push({
        h: '服务完成度',
        b: '离站率 <b>' + RSUtil.pct((st.totalDeparted || 0) / tot) + '</b>；弃乘 <b>' +
           RSUtil.num(st.totalAbandoned) + '</b> 人，占比 <b>' + RSUtil.pct(abRate) + '</b>' +
           (abRate > 0.05 ? '，高于 5% 参考线。' : '，低于 5% 参考线。')
      });
    }
    items.push({
      h: '时间代价',
      b: '平均等待 <b>' + RSUtil.num(st.averageWaitTime, 0) + ' s</b>，平均行程 <b>' +
         RSUtil.num(st.averageTravelTime, 0) + ' s</b>（口径：全体乘客的累计等待 / 行程 ÷ 乘客数）。'
    });
    var h = '<div class="concl" style="grid-template-columns:1fr">';
    items.forEach(function (it, i) {
      h += '<div class="c-item"><div class="c-i">' + (i + 1) + '</div>' +
        '<div class="c-h">' + it.h + '</div><div class="c-b">' + it.b + '</div></div>';
    });
    h += '</div>';
    return h;
  }

  /**
   * 「全部指标」抽屉：把旧版的 31 张卡原样收进来（分组不变、数值口径不变）。
   * 之所以保留：中期检查/答辩问答时老师会点名要某个数，抽屉一展开就能给。
   */
  function drawerHtml(m, st, ev, cfg, names, flow) {
    var h = '<details class="drawer"><summary>全部指标（引擎规模 / 时间 / 事件 / 末态构成）' +
      '<span class="d-note">共 4 组 · 点开查看，默认收起</span></summary><div class="d-body">';

    h += '<div class="ana-title" style="margin-top:0">引擎与仿真规模</div>';
    h += RSChart.kpis([
      { label: '后端引擎', value: m.engine, small: true },
      { label: '仿真总时长', value: RSUtil.hms(m.simSeconds) },
      { label: '实际执行步数', value: RSUtil.num(m.executedSteps) },
      { label: 'tick 粒度', value: m.tickSeconds + ' s' },
      { label: '线路车站数', value: m.stationCount },
      { label: '列车总数', value: m.trainCount },
      { label: '分组模式', value: (cfg.group && cfg.group.modes) ? cfg.group.modes[String(m.groupMode)] : '—', small: true },
      { label: '墙钟运行耗时', value: RSUtil.num(m.wallTimeSec) + ' s' },
      { label: '等效加速比', value: '×' + RSUtil.num(m.speedup), cls: 'good' },
      { label: '需求计划表', value: String(m.schedule || '—').split(/[\\/]/).pop(), small: true },
      { label: '数据集生成于', value: m.generatedAt, small: true }
    ]);

    h += '<div class="ana-title">乘客统计</div>';
    var tot = st.totalPassengers || 1;
    h += RSChart.kpis([
      { label: '总乘客数', value: RSUtil.num(st.totalPassengers) },
      { label: '已离站', value: RSUtil.num(st.totalDeparted), cls: 'good' },
      { label: '弃乘', value: RSUtil.num(st.totalAbandoned), cls: st.totalAbandoned ? 'warn' : '' },
      { label: '已疏散', value: RSUtil.num(st.totalEvacuated) },
      { label: '换乘人数', value: RSUtil.num(st.totalTransfers) },
      { label: '未完成', value: RSUtil.num(st.unfinished) },
      { label: '离站率', value: RSUtil.pct(st.totalDeparted / tot), cls: 'good' },
      { label: '弃乘率', value: RSUtil.pct(st.totalAbandoned / tot), cls: st.totalAbandoned / tot > 0.05 ? 'bad' : 'warn' }
    ]);

    h += '<div class="ana-title">事件统计</div>';
    h += RSChart.kpis([
      { label: '已处理事件总数', value: RSUtil.num(st.totalEventsProcessed) },
      { label: '总重调度次数', value: RSUtil.num(st.totalRescheduleCount) },
      { label: '列车到站(事件50)', value: RSUtil.num(ev.trainArrive) },
      { label: '列车离站(事件51)', value: RSUtil.num(ev.trainDepart) },
      { label: '终点站销毁', value: RSUtil.num(ev.trainDestroy) },
      { label: '门洞状态切换', value: RSUtil.num(ev.doorSwitch) },
      { label: '坐过站重试', value: RSUtil.num(ev.skipStop) },
      { label: '引擎日志行数', value: RSUtil.num(ev.debugLogLines) }
    ]);

    h += '<div class="ana-title">末态乘客状态</div>';
    h += '<div class="ana-scroll"><div class="chart-box h200" id="rs-ov-status"></div></div>';
    h += '<div class="ana-hint">状态配色与 ② 站台微观回放同源，同一状态全域同色。</div>';
    h += '</div></details>';
    return h;
  }

  /* ------------------------------------------------------------ 图表实现 */

  /**
   * 各站峰值（需要 RSMacroData；未就绪返回 null）。
   * @returns {Array|null} [{i, peak, ratio}]
   */
  function stationPeaks() {
    if (!window.RSMacroData || !RSMacroData.ready()) return null;
    var n = RSMacroData.stationCount();
    var cap = RSMacroData.capacity().cap || 1;
    var out = [];
    for (var i = 0; i < n; i++) {
      var a = RSMacroData.series('pool', i), peak = 0;
      for (var k = 0; k < a.length; k++) if ((a[k] || 0) > peak) peak = a[k];
      out.push({ i: i, peak: peak, ratio: peak / cap });
    }
    return out;
  }

  /**
   * 客流轮廓带（64px 迷你线）：给 4 个 Hero 数字配一条趋势。
   * 与主图同源（series.pool 求和），但**不画坐标轴、不画网格** —— 它的职责是"给个形状"，
   * 精确读数看下面那张 220px 的主图，避免两张图重复争夺注意力。
   */
  function paintSpark(host) {
    var el = host.querySelector('#rs-ov-spark');
    if (!el) return;
    if (!window.RSChart2 || !window.RSMacroData || !RSMacroData.ready()) { el.innerHTML = ''; return; }
    var n = RSMacroData.stationCount(), ticks = RSMacroData.ticks();
    var tot = [], k, s, i;
    for (k = 0; k < ticks.length; k++) tot.push(0);
    for (s = 0; s < n; s++) {
      var a = RSMacroData.series('pool', s);
      for (i = 0; i < ticks.length; i++) tot[i] += (a[i] || 0);
    }
    var mx = 0, at = 0;
    for (i = 0; i < tot.length; i++) if (tot[i] > mx) { mx = tot[i]; at = i; }
    RSChart2.mount(el, {
      animation: false,
      grid: { left: 0, right: 0, top: 6, bottom: 0, containLabel: false },
      tooltip: {
        trigger: 'axis', backgroundColor: '#101828', borderWidth: 0,
        textStyle: { color: '#f8fafc', fontSize: 11.5 },
        formatter: function (ps) {
          var p = ps[0] || {};
          return RSUtil.hms(p.axisValue || 0) + '<br/>在站 ' + RSUtil.num(p.value || 0) + ' 人';
        }
      },
      xAxis: { type: 'value', min: 0, max: ticks.length ? ticks[ticks.length - 1] : 1, show: false },
      yAxis: { type: 'value', min: 0, show: false },
      series: [{
        type: 'line', showSymbol: false, smooth: true, animation: false,
        data: ticks.map(function (t, idx) { return [t, tot[idx]]; }),
        lineStyle: { width: 1.4, color: '#2563eb' },
        areaStyle: { color: 'rgba(37,99,235,.16)' },
        markPoint: {
          symbol: 'circle', symbolSize: 5,
          itemStyle: { color: '#ef4444' },
          label: { show: false },
          data: [{ coord: [ticks[at], mx] }]
        }
      }]
    });
  }

  /** 全站在站人数曲线 */
  function paintLine(host) {
    var el = host.querySelector('#rs-ov-line');
    if (!el) return;
    if (!window.RSMacroData || !RSMacroData.ready()) { el.innerHTML = '<div class="empty">序列数据尚未就绪</div>'; return; }
    var n = RSMacroData.stationCount(), ticks = RSMacroData.ticks();
    var tot = new Array(ticks.length);
    for (var k = 0; k < ticks.length; k++) tot[k] = 0;
    for (var s = 0; s < n; s++) {
      var a = RSMacroData.series('pool', s);
      for (var i = 0; i < ticks.length; i++) tot[i] += (a[i] || 0);
    }
    RSChart2.mount(el, RSChart2.optLine({
      x: ticks, xType: 'value', xMin: 0, xMax: ticks.length ? ticks[ticks.length - 1] : 0,
      series: [{ name: '在站人数', data: tot, color: '#2563eb', area: true }],
      yName: '人', legend: false
    }));
  }

  /** 末态乘客构成（环形图） */
  function paintDonut(flow, names) {
    var el = document.getElementById('rs-ov-donut');
    if (!el) return;
    var by = (flow || {}).byStatus || {};
    var items = Object.keys(by).sort(function (a, b) { return by[b] - by[a]; }).map(function (k) {
      return { name: names[k] || ('状态' + k), value: by[k], color: RSChart.paxColor(k) };
    });
    if (!items.length) { el.innerHTML = '<div class="empty">暂无状态构成</div>'; return; }
    RSChart2.mount(el, RSChart2.optDonut({ items: items }));
  }

  /**
   * 抽屉里的"末态乘客状态"条形图（水平，按人数降序）。
   * 用 ECharts 而不是旧版的 SVG bars：状态可能有 14 类，横向条更好读、也不会挤成一条缝。
   */
  function paintStatus(flow, names) {
    var el = document.getElementById('rs-ov-status');
    if (!el) return;
    var by = (flow || {}).byStatus || {};
    var keys = Object.keys(by).sort(function (a, b) { return by[b] - by[a]; });
    if (!keys.length) { el.innerHTML = '<div class="empty">暂无状态构成</div>'; return; }
    RSChart2.mount(el, RSChart2.optBars({
      cats: keys.map(function (k) { return names[k] || ('状态' + k); }),
      data: keys.map(function (k) { return { value: by[k], color: RSChart.paxColor(k) }; }),
      horizontal: true, name: '人数', label: true, labelFmt: '{c}'
    }));
  }

  /** 站台峰值 Top10（横向条，颜色随容量比） */
  function paintTop(peaks, capInfo) {
    var el = document.getElementById('rs-ov-top');
    if (!el) return;
    if (!peaks) { el.innerHTML = '<div class="empty">序列数据尚未就绪</div>'; return; }
    var top = peaks.slice().sort(function (a, b) { return b.peak - a.peak; }).slice(0, 10);
    RSChart2.mount(el, RSChart2.optBars({
      cats: top.map(function (x) { return (x.i + 1) + ' 站'; }),
      data: top.map(function (x) {
        return { value: Math.round(x.ratio * 100), color: x.ratio >= 1 ? '#ef4444' : x.ratio >= 0.85 ? '#f59e0b' : '#2563eb' };
      }),
      horizontal: true, name: '峰值 / 容量（%）', label: true, labelFmt: '{c}%'
    }));
  }

  return view;
})();
