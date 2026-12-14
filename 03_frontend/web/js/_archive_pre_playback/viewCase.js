/* ============================================================================
   viewCase.js —— ㉑ 服务水平案例（指标 → 现象 → 结论）
   ----------------------------------------------------------------------------
   【这一页解决"有什么 use case"这个问题】
     10-18 沟通 00:20:18，导师说：
       "你们最好有一个应用的例子，比如说你们有了这个东西没有什么用。
        比如说对于他的这个服务水平的一个分析…再有就是说宏观上的，比如说有一些调整之类的。
        那么有些例子，有些例子会好看一点。"
     于是这一页把"能算出来的指标"直接翻译成"运营上要做的判断"：
       · 哪个站台什么时候超容（需要限流）；
       · 弃乘集中在什么原因上（运力不足 or 等待容忍度用尽）；
       · 这一轮的服务水平整体处在什么档位（A–E，自定义口径，页面里写清楚）。

   【口径纪律（答辩最容易被追问的三处）】
     1. 服务水平分级是**本页自定义**的工程口径（阈值写死在 GRADE 里，页面显示），
        不是国标、不是论文结论，不能说成"依据规范评定"。
     2. 站台负荷比 = 该站全时段候车峰值 ÷ 安全容量（与 ⑱ 宏观推演同一分母）。
     3. 弃乘原因取自引擎导出的 abandonReasons 原文（写的是"等待超时（等待时间 N 秒）"），
        这里只做**前缀聚类**，不改写引擎文案。
   ============================================================================ */
var ViewCase = (function () {

  var M = { built: false };

  /** 分级阈值（本页自定义；改这里等于改分级口径，页面会自动同步文案） */
  var GRADE = {
    A: { r: 0.6, w: 120, name: '良好', color: '#0f9d63' },
    B: { r: 0.85, w: 180, name: '尚可', color: '#84cc16' },
    C: { r: 1.0, w: 240, name: '紧张', color: '#f59e0b' },
    D: { r: 1.2, w: 300, name: '拥挤', color: '#f97316' },
    E: { r: 99, w: 1e9, name: '超饱和', color: '#ef4444' }
  };

  function hms(s) { return (window.RSMacroData ? RSMacroData.hms(s) : String(s)); }

  /**
   * 给一个站台打分档。
   * @param {number} ratio 峰值 ÷ 安全容量
   * @param {number} wait 该站最忙阶段的平均等待（秒）
   * @returns {{k:string, name:string, color:string}}
   */
  function gradeOf(ratio, wait) {
    var keys = ['A', 'B', 'C', 'D', 'E'];
    for (var i = 0; i < keys.length; i++) {
      var g = GRADE[keys[i]];
      if (ratio < g.r && wait < g.w) return { k: keys[i], name: g.name, color: g.color };
    }
    return { k: 'E', name: GRADE.E.name, color: GRADE.E.color };
  }

  /**
   * 汇总每个站台的服务水平画像。
   * @returns {Array} [{i, name, peak, ratio, wait, boardings, stage, t0, t1, grade}]
   */
  function stationStats() {
    var f = RSMacroData.flow();
    var cap = RSMacroData.capacity().cap || 1;
    var out = [];
    if (!f) return out;
    f.stations.forEach(function (st) {
      var peak = 0, worstStage = 0, boardSum = 0, waitAtPeak = 0;
      (st.stages || []).forEach(function (s, k) {
        boardSum += (s.boardings || 0);
        if ((s.poolPeak || 0) > peak) { peak = s.poolPeak; worstStage = k; }
      });
      var ws = (st.stages || [])[worstStage] || {};
      waitAtPeak = ws.avgWait || 0;
      var ratio = peak / cap;
      out.push({
        i: Number(st.station) - 1,
        name: (Number(st.station)) + ' 站',
        peak: peak, ratio: ratio, wait: waitAtPeak, boardings: boardSum,
        stage: worstStage, t0: ws.t0 || 0, t1: ws.t1 || 0,
        grade: gradeOf(ratio, waitAtPeak)
      });
    });
    return out;
  }

  /** 等待时长分布（读引擎 waitHistogram） */
  function waitBins(app) {
    var o = app && app.data && app.data.overview;
    var h = (o && o.flow && o.flow.waitHistogram) || null;
    if (!h) return [];
    return Object.keys(h).map(function (k) { return Number(k); })
      .sort(function (a, b) { return a - b; })
      .map(function (k) { return { from: k, n: h[String(k)] }; });
  }

  /** 弃乘原因聚类（只按前缀切，不改写文案） */
  function abandonTop(app, n) {
    var o = app && app.data && app.data.overview;
    var rs = (o && o.flow && o.flow.abandonReasons) || {};
    var agg = {};
    Object.keys(rs).forEach(function (k) {
      // 引擎文案形如 "等待超时（等待时间 137 秒）"，去掉括号里的具体数值后再聚合
      var key = k.replace(/[（(].*?[）)]/g, '').trim() || '其他';
      agg[key] = (agg[key] || 0) + rs[k];
    });
    return Object.keys(agg).map(function (k) { return { k: k, n: agg[k] }; })
      .sort(function (a, b) { return b.n - a.n; }).slice(0, n || 5);
  }

  /* ------------------------------------------------------------ 页面 */

  function buildShell() {
    return '' +
      '<div class="hero-row" id="rs-cs-hero">—</div>' +
      '<div class="grid-2">' +
        '<div class="chart-card">' +
          '<div class="cc-head"><span class="cc-t">服务水平矩阵</span>' +
            '<span class="cc-n">横=候车峰值/安全容量　纵=平均等待　气泡=该站上车量</span></div>' +
          '<div class="cc-body"><div class="chart-box h300" id="rs-cs-matrix"></div></div>' +
          '<div class="cc-foot">虚线：x=100%（达到安全容量）、y=180s（等待 3 分钟）—— 越靠右上越该干预。</div></div>' +
        '<div class="chart-card">' +
          '<div class="cc-head"><span class="cc-t">分站服务水平</span>' +
            '<span class="cc-n">按峰值负荷比排序（颜色=等级）</span></div>' +
          '<div class="cc-body"><div class="chart-box h300" id="rs-cs-rank"></div></div>' +
          '<div class="cc-foot">分级门限：A <60%&120s · B <85%&180s · C <100%&240s · D <120%&300s · E 其余。</div></div>' +
      '</div>' +
      '<div class="grid-2" style="margin-top:12px">' +
        '<div class="chart-card">' +
          '<div class="cc-head"><span class="cc-t">等待时长分布</span>' +
            '<span class="cc-n">引擎原始分箱（每 60 秒一档）</span></div>' +
          '<div class="cc-body"><div class="chart-box h300" id="rs-cs-wait"></div></div>' +
          '<div class="cc-foot">右侧长尾即为"等不到车"的人群，与弃乘直接相关。</div></div>' +
        '<div class="chart-card">' +
          '<div class="cc-head"><span class="cc-t">结论</span>' +
            '<span class="cc-n">现象 → 依据 → 建议，可直接抄进中期报告</span></div>' +
          '<div class="cc-body" id="rs-cs-concl" style="padding:10px 12px"></div>' +
          '<div class="cc-foot"><button class="tlb" data-act="goto-macro">看宏观推演 →</button> ' +
          '<button class="tlb" data-act="goto-compare">去做方案对比 →</button></div></div>' +
      '</div>' +
      '<div class="chart-card" style="margin-top:12px">' +
        '<div class="cc-head"><span class="cc-t">这页怎么用（口径与边界）</span></div>' +
        '<div class="cc-body" style="padding:10px 12px 12px" id="rs-cs-notes"></div></div>';
  }

  /** 顶部四个 Hero */
  function paintHero(app, stats) {
    var el = document.getElementById('rs-cs-hero');
    if (!el) return;
    var o = app.data.overview || {};
    var st = o.stats || {};
    var tot = st.totalPassengers || 0;
    var abRate = tot ? (st.totalAbandoned || 0) / tot : 0;
    // 总评：按上车量加权平均 ratio / wait，再套分级
    var wSum = 0, rSum = 0, wWait = 0;
    stats.forEach(function (s) {
      var w = Math.max(1, s.boardings);
      wSum += w; rSum += s.ratio * w; wWait += s.wait * w;
    });
    var avgR = wSum ? rSum / wSum : 0, avgW = wSum ? wWait / wSum : 0;
    var g = gradeOf(avgR, avgW);
    var worst = stats.slice().sort(function (a, b) { return b.ratio - a.ratio; })[0];
    el.innerHTML =
      '<div class="hero ' + (g.k === 'A' ? 'ok' : g.k === 'B' ? '' : g.k === 'C' ? 'warn' : 'bad') + '">' +
        '<div class="h-label">服务水平总评（按上车量加权）</div>' +
        '<div class="h-value">' + g.k + '<small>' + g.name + '</small></div>' +
        '<div class="h-sub">平均负荷比 <b>' + Math.round(avgR * 100) + '%</b> · 加权平均等待 <b>' + Math.round(avgW) + ' s</b></div></div>' +
      '<div class="hero ' + (worst && worst.ratio >= 1 ? 'bad' : 'warn') + '">' +
        '<div class="h-label">最该干预的站台</div>' +
        '<div class="h-value">' + (worst ? worst.name : '—') + '</div>' +
        '<div class="h-sub">峰值 <b>' + (worst ? worst.peak : 0) + '</b> 人 = 容量 <b>' +
        Math.round((worst ? worst.ratio : 0) * 100) + '%</b> · ' +
        (worst ? hms(worst.t0).slice(0, 5) + '–' + hms(worst.t1).slice(0, 5) : '—') + '</div></div>' +
      '<div class="hero ' + (abRate > 0.05 ? 'bad' : 'ok') + '">' +
        '<div class="h-label">弃乘率</div>' +
        '<div class="h-value">' + RSUtil.pct(abRate) + '</div>' +
        '<div class="h-sub">弃乘 <b>' + RSUtil.num(st.totalAbandoned) + '</b> 人 / 总 ' + RSUtil.num(tot) + ' 人</div></div>' +
      '<div class="hero ' + (st.averageWaitTime > 180 ? 'warn' : 'ok') + '">' +
        '<div class="h-label">平均等待 / 行程</div>' +
        '<div class="h-value">' + RSUtil.num(st.averageWaitTime, 0) + '<small>s / ' + RSUtil.num(st.averageTravelTime, 0) + 's</small></div>' +
        '<div class="h-sub">等待占比 <b>' + RSUtil.pct(st.averageTravelTime ? st.averageWaitTime / (st.averageTravelTime + st.averageWaitTime) : 0) + '</b>' +
        '（占全程时间）</div></div>';
  }

  /** 服务水平矩阵（气泡） */
  function paintMatrix(stats) {
    var el = document.getElementById('rs-cs-matrix');
    if (!el) return;
    if (!stats.length) { el.innerHTML = '<div class="empty">暂无阶段数据</div>'; return; }
    RSChart2.mount(el, RSChart2.optScatter({
      points: stats.map(function (s) {
        return {
          name: s.name.replace(' 站', ''), x: Math.round(s.ratio * 100), y: Math.round(s.wait),
          size: s.boardings, color: s.grade.color
        };
      }),
      xName: '峰值 / 容量（%）', yName: '平均等待（s）',
      marks: [
        { xAxis: 100, label: { formatter: '容量 100%' } },
        { yAxis: 180, label: { formatter: '180s' } }
      ]
    }));
  }

  /** 分站等级条 */
  function paintRank(stats) {
    var el = document.getElementById('rs-cs-rank');
    if (!el) return;
    var top = stats.slice().sort(function (a, b) { return b.ratio - a.ratio; }).slice(0, 12);
    RSChart2.mount(el, RSChart2.optBars({
      cats: top.map(function (s) { return s.name; }),
      data: top.map(function (s) { return { value: Math.round(s.ratio * 100), color: s.grade.color }; }),
      horizontal: true, name: '峰值 / 容量（%）', label: true, labelFmt: '{c}%'
    }));
  }

  /** 等待分布 */
  function paintWait(app) {
    var el = document.getElementById('rs-cs-wait');
    if (!el) return;
    var bins = waitBins(app);
    if (!bins.length) { el.innerHTML = '<div class="empty">暂无等待直方图</div>'; return; }
    RSChart2.mount(el, RSChart2.optBars({
      cats: bins.map(function (b) { return b.from + 's+'; }),
      data: bins.map(function (b) {
        return { value: b.n, color: b.from >= 600 ? '#ef4444' : b.from >= 300 ? '#f59e0b' : '#2563eb' };
      }),
      horizontal: false, name: '乘客数', barWidth: 20
    }));
  }

  /** 结论卡（现象 / 依据 / 建议） */
  function paintConcl(app, stats) {
    var el = document.getElementById('rs-cs-concl');
    if (!el) return;
    var o = app.data.overview || {};
    var st = o.stats || {};
    var worst = stats.slice().sort(function (a, b) { return b.ratio - a.ratio; })[0];
    var busy = stats.filter(function (s) { return s.ratio >= 1; });
    var reasons = abandonTop(app, 3);
    var tot = st.totalPassengers || 0, abRate = tot ? (st.totalAbandoned || 0) / tot : 0;

    var items = [];
    items.push({
      h: '现象：' + (worst ? worst.name : '—') + ' 在 ' + (worst ? hms(worst.t0).slice(0, 5) : '—') + ' 达到 ' +
         (worst ? Math.round(worst.ratio * 100) : 0) + '% 安全容量',
      b: '该站该阶段候车峰值 <b>' + (worst ? worst.peak : 0) + ' 人</b>，平均等待 <b>' + (worst ? Math.round(worst.wait) : 0) +
         ' s</b>，等级 <b>' + (worst ? worst.grade.k : '—') + '</b>。' +
         (busy.length ? '全时段共有 <b>' + busy.length + '</b> 个站台出现过超容。' : '全时段没有站台超过安全容量。'),
      src: '依据：stationFlow.poolPeak ÷ 安全容量（与 ⑱ 宏观推演同源）'
    });
    items.push({
      h: '依据：弃乘集中在"等待超时"',
      b: reasons.length
        ? ('弃乘原因前 ' + reasons.length + ' 类：' + reasons.map(function (x) {
            return '<b>' + RSUtil.esc(x.k) + '</b> ' + RSUtil.num(x.n) + ' 人';
          }).join('、') + '。弃乘率 <b>' + RSUtil.pct(abRate) + '</b>。')
        : '本次数据未导出弃乘原因明细。',
      src: '依据：flow.abandonReasons（引擎原文前缀聚类，未改写文案）'
    });
    items.push({
      h: '建议：先限流、再加密，最后比方案',
      b: '对超容站台先按"站外限流 + 安全容量"做约束（⑩ 参数里的候车区安全容量），' +
         '再考虑加密发车或小交路折返；两种调整的效果用 <b>⑲ 方案对比</b> 跑一次实测，' +
         '用"平均等待 / 弃乘人数 / 峰值负荷比"三项决策。',
      src: '注：分级门限是本页自定义的工程口径（见下表），不是国标结论'
    });

    var h = '<div class="concl" style="grid-template-columns:1fr">';
    items.forEach(function (it, i) {
      h += '<div class="c-item"><div class="c-i">' + (i + 1) + '</div>' +
        '<div class="c-h">' + it.h + '</div><div class="c-b">' + it.b + '</div>' +
        '<div class="c-src">' + it.src + '</div></div>';
    });
    h += '</div>';
    el.innerHTML = h;
  }

  /** 口径与边界说明 */
  function paintNotes() {
    var el = document.getElementById('rs-cs-notes');
    if (!el) return;
    el.innerHTML = '<div class="grid-2">' +
      '<div><div class="c-h">分级口径</div><div class="c-b">' +
      'A：负荷比 &lt;60% 且等待 &lt;120s　B：&lt;85% 且 &lt;180s　C：&lt;100% 且 &lt;240s　D：&lt;120% 且 &lt;300s　E：其余。' +
      '总评按各站上车量加权。这套门限是为"横向比较 20 个站台"服务的工程口径，<b>不是</b>规范/论文里的服务水平标准，' +
      '报告里应写成"本文自定义的服务水平分级"。</div></div>' +
      '<div><div class="c-h">不能从这页得出的结论</div><div class="c-b">' +
      '① 不能给出"改善后能提升多少"的预测 —— 那需要真跑一次方案（⑲）；' +
      '② 车厢内部拥挤不在这页 —— 引擎只到"断面载客/整列载荷"，⑩ 里有按车厢的编组参数；' +
      '③ 弃乘原因里的等待阈值来自需求计划表，不是本页假设。</div></div></div>';
  }

  /* ------------------------------------------------------------ 视图对象 */

  var view = {
    onConfig: function () {
      var host = document.querySelector('#view-case');
      if (host && !host.getAttribute('data-built')) {
        host.innerHTML = buildShell();
        host.setAttribute('data-built', '1');
      }
    },

    onShow: function (app) {
      this.onConfig(app);
      RSMacroData.ensure(app).then(function () {
        var stats = stationStats();
        paintHero(app, stats);
        paintMatrix(stats);
        paintRank(stats);
        paintWait(app);
        paintConcl(app, stats);
        paintNotes();
        RSChart2.resizeAll();
      }, function (e) {
        var el = document.getElementById('rs-cs-hero');
        if (el) el.innerHTML = '<div class="empty err">数据加载失败：' + RSUtil.esc(e.message) + '</div>';
      });
    },

    onHide: function () { },

    /** 工具栏「本页」动作：把"建议"一键变成可验证的 A/B（跳到 ⑲） */
    toolbar: [{ act: 'compare', label: '去做方案对比', hint: '把本页的建议落到 ⑲，用真实运行结果验证' }],

    /**
     * 执行工具栏动作。
     * @param {string} act 'compare'
     * @param {Object} app 主控对象
     * @returns {void}
     */
    onToolbar: function (act, app) {
      if (act === 'compare' && app && app.navigate) app.navigate('compare');
    },

    setSize: function () { if (window.RSChart2) RSChart2.resizeAll(); },
    render: function () { }
  };

  return view;
})();
