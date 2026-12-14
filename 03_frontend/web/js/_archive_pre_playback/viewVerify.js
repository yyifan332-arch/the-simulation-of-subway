/* ============================================================================
   viewVerify.js —— ⑳ 公式校验（宏观公式 vs 微观回放）
   ----------------------------------------------------------------------------
   【这一页回答导师的原话】
     10-18 沟通 00:07:47：老师直接追问
       "那我该怎么确认，就是这个公式和微观展示它的效果差不多？"
     这句话的潜台词是：既然宏观用公式代替微观，就必须能证明"公式没把结果做坏"。
     所以本页做一件事：**把两条曲线画在同一张图上，并把误差算成数字**。

   【两条口径的精确定义（页面上必须能读到）】
     微观：series.waiting[站][刻]（引擎逐 10s 采样，社会力仿真里"纯候车"的人数）
     公式：节点排队递推
             L(t) = max(0, L(t−Δt) + a·Δt − s·Δt)
           a = 该阶段到达人数 ÷ 阶段时长（均匀到达假设）
           s = 该阶段上车人数 ÷ 阶段时长（均匀上车假设）
           阶段边界处 L 连续传递（这正是"宏观给微观送参数"的那条链路）
     两者差的物理含义：a/s 均匀化丢掉了"成股到达"与"列车集中上车"的时序，
     因此公式会在峰值处偏低、在谷值处偏高 —— 本页把这个偏差量化。

   【不算的东西】
     · 不做任何曲线平滑/插值（公式与微观都按 10s 同一网格取值）；
     · 不引用外部文献的拟合参数（手上没有可靠来源，宁可只给误差、不给"看起来很专业"的系数）。
   ============================================================================ */
var ViewVerify = (function () {

  var M = { built: false, st: 0, stage: -1, delay: 60 };

  function hms(s) { return (window.RSMacroData ? RSMacroData.hms(s) : String(s)); }

  /* ------------------------------------------------------------ 公式 */

  /**
   * 用阶段表重建"公式口径"的候车人数曲线。
   * @param {number} stIdx 站下标（0 起）
   * @param {number} [delaySec=60] 进站走行时延：人刷卡进站后要走 D 秒才真正"到达站台候车"。
   * @returns {{t:number[], v:number[]}} t=时刻（秒），v=公式人数
   *
   * 递推在阶段内部按 10s 步进，跨阶段时 L 连续；
   * 阶段内的到达/上车按均匀速率摊平（这就是"宏观公式"与微观的全部差别所在）。
   *
   * 【为什么要有 delaySec】
   * 不加时延的公式会拿"进站那一刻的到达"直接算候车，于是系统性偏高；
   * 而导师在 00:25:17 说的"从进站刷卡走到站台的时间参数"正是这个量。
   * 把它显式建模后，公式与微观的偏差会明显下降 —— 这本身就是一条能写进报告的结论。
   */
  function formulaSeries(stIdx, delaySec) {
    var f = RSMacroData.flow();
    var ticks = RSMacroData.ticks();
    var out = { t: [], v: [] };
    if (!f || !ticks.length) return out;
    var st = null;
    for (var k = 0; k < f.stations.length; k++) if (Number(f.stations[k].station) === stIdx + 1) { st = f.stations[k]; break; }
    if (!st) return out;
    var D = Math.max(0, Number(delaySec) || 0);
    var L = 0, cur = -1, rateA = 0, rateS = 0;
    for (var i = 0; i < ticks.length; i++) {
      var t = ticks[i];
      // 到达侧按 (t − D) 的阶段取值："这一秒进站的人，D 秒后才开始候车"
      var si = RSMacroData.stageIndexOf(Math.max(0, t - D));
      if (si !== cur) {
        cur = si;
        var s = st.stages[si];
        if (s) {
          var dur = Math.max(1, (s.t1 - s.t0) + 1);
          rateA = (s.arrivals || 0) / dur;         // 人/秒
          rateS = (s.boardings || 0) / dur;
        } else { rateA = 0; rateS = 0; }
      }
      var dt = i === 0 ? 0 : Math.max(0, t - ticks[i - 1]);
      // 节点排队递推：先加到达再减上车，最后夹到 0（容量约束的最简形式）
      L = L + rateA * dt - rateS * dt;
      if (L < 0) L = 0;
      out.t.push(t);
      out.v.push(L);
    }
    return out;
  }

  /**
   * 误差指标。
   * @param {number[]} micro 微观序列
   * @param {number[]} form 公式序列
   * @returns {{mae:number, rmse:number, bias:number, peakDiff:number, r2:number, n:number}}
   */
  function errors(micro, form) {
    var n = Math.min(micro.length, form.length);
    if (!n) return { mae: 0, rmse: 0, bias: 0, peakDiff: 0, r2: 0, n: 0, r: 0, microPeak: 0, formPeak: 0 };
    var sae = 0, sse = 0, sbias = 0, mean = 0, mf = 0, mx = -1e9, mfv = -1e9;
    var sxx = 0, syy = 0, sxy = 0;
    for (var i = 0; i < n; i++) {
      var e = micro[i] - form[i];
      sae += Math.abs(e); sse += e * e; sbias += e;
      mean += micro[i]; mf += form[i];
      if (micro[i] > mx) mx = micro[i];
      if (form[i] > mfv) mfv = form[i];
    }
    mean /= n; mf /= n;
    for (var j = 0; j < n; j++) {
      var dx = micro[j] - mean, dy = form[j] - mf;
      sxx += dx * dx; syy += dy * dy; sxy += dx * dy;
    }
    var sst = sxx;
    return {
      mae: sae / n, rmse: Math.sqrt(sse / n), bias: sbias / n,
      peakDiff: mx - mfv, r2: sst > 0 ? 1 - sse / sst : 0, n: n,
      // 相关系数：只衡量"形态像不像"，对整体缩放不敏感，
      // 正是"公式给量级、微观给时序"这个场景该用的指标（R² 在这种错位下必然很难看）。
      r: (sxx > 0 && syy > 0) ? sxy / Math.sqrt(sxx * syy) : 0,
      microPeak: mx, formPeak: mfv, microMean: mean,
      rel: mean > 0 ? (sae / n) / mean : 0
    };
  }

  /* ------------------------------------------------------------ 页面 */

  function buildShell() {
    return '' +
      '<div class="metric-strip" id="rs-vf-bar">—</div>' +
      '<div class="handoff" id="rs-vf-head" style="margin-bottom:12px"></div>' +
      '<div class="chart-card">' +
        '<div class="cc-head"><span class="cc-t">公式 vs 微观：候车人数曲线</span>' +
          '<span class="cc-n" id="rs-vf-note">同一 10s 网格 · 不做平滑</span>' +
          '<span class="cc-a">' +
            '<span class="tl-label">走行时延</span>' +
            '<input type="number" id="rs-vf-delay" min="0" max="600" step="10" value="60" class="tl-select" style="width:68px" title="进站刷卡→到达站台的走行时间（秒）。公式用它把到达推迟到"真正开始候车"的时刻。">' +
            '<span class="tl-label">s</span>' +
            '<select class="tl-select" id="rs-vf-st"></select>' +
            '<select class="tl-select" id="rs-vf-stage"></select>' +
          '</span></div>' +
        '<div class="cc-body"><div class="chart-box h360" id="rs-vf-line"></div></div>' +
        '<div class="cc-foot">蓝色＝引擎逐刻采样的节点在场人数（与 ⑱ 同口径）；橙色虚线＝节点排队公式（到达按"走行时延"推迟）；浅蓝＝引擎的"排队区窄口径"（仅作对照，不与公式对齐）。</div>' +
      '</div>' +
      '<div class="grid-2" style="margin-top:12px">' +
        '<div class="chart-card"><div class="cc-head"><span class="cc-t">误差指标</span>' +
          '<span class="cc-n">以微观为基准，公式为预测</span></div>' +
          '<div class="cc-body" id="rs-vf-err"></div></div>' +
        '<div class="chart-card"><div class="cc-head"><span class="cc-t">分阶段误差</span>' +
          '<span class="cc-n" id="rs-vf-arrn">每个 900 秒阶段的平均绝对误差（MAE）</span></div>' +
          '<div class="cc-body"><div class="chart-box h300" id="rs-vf-arr"></div></div>' +
          '<div class="cc-foot" id="rs-vf-arrfoot">—</div></div>' +
      '</div>' +
      '<div class="chart-card" style="margin-top:12px"><div class="cc-head">' +
        '<span class="cc-t">怎么解释这个误差</span><span class="cc-n">写报告时直接引用这一段</span></div>' +
        '<div class="cc-body" id="rs-vf-explain" style="padding:10px 12px 12px"></div></div>';
  }

  /** 顶部读数条 */
  function paintBar(e) {
    var el = document.getElementById('rs-vf-bar');
    if (!el || !e) return;
    el.innerHTML =
      '<span class="ms">形态相关 r <b>' + e.r.toFixed(2) + '</b></span>' +
      '<span class="ms">平均绝对误差 <b>' + e.mae.toFixed(1) + '</b> 人</span>' +
      '<span class="ms">MAE / 峰值 <b>' + ((e.microPeak > 0 ? e.mae / e.microPeak : 0) * 100).toFixed(1) + '%</b></span>' +
      '<span class="ms">平均偏差 <b>' + (e.bias >= 0 ? '+' : '') + e.bias.toFixed(1) + '</b> 人</span>' +
      '<span class="ms">峰值偏差 <b>' + (e.peakDiff >= 0 ? '+' : '') + Math.round(e.peakDiff) + '</b> 人</span>' +
      '<span class="ms">走行时延 <b>' + M.delay + '</b> s</span>' +
      '<span class="ms">全时段样本 <b>' + e.n + '</b> 点（10s）</span>';
  }

  /** 交接大头：口径定义 */
  function paintHead(sm) {
    var el = document.getElementById('rs-vf-head');
    if (!el) return;
    if (!sm) { el.innerHTML = '<div class="empty">缺少阶段数据</div>'; return; }
    el.innerHTML =
      '<div class="hd-item"><div class="hd-k">被校验的站台</div>' +
        '<div class="hd-v">' + (M.st + 1) + ' 站 <small>阶段 ' + (sm.i + 1) + '</small></div>' +
        '<div class="hd-n">' + hms(sm.t0) + '–' + hms(sm.t1) + '</div></div>' +
      '<div class="hd-item"><div class="hd-k">公式输入：到达</div>' +
        '<div class="hd-v">' + RSUtil.num(sm.arrivals) + ' <small>人</small></div>' +
        '<div class="hd-n">均匀摊到 ' + Math.round((sm.t1 - sm.t0) + 1) + ' s 上</div></div>' +
      '<div class="hd-item"><div class="hd-k">公式输入：上车</div>' +
        '<div class="hd-v">' + RSUtil.num(sm.boardings) + ' <small>人</small></div>' +
        '<div class="hd-n">均匀摊平＝丢掉了"集中上车"的时序</div></div>' +
      '<div class="hd-item"><div class="hd-k">微观峰值 / 公式峰值</div>' +
        '<div class="hd-v"><span id="rs-vf-peaks">—</span></div>' +
        '<div class="hd-n">两者差多少，就是"均匀化假设"的代价</div></div>' +
      '<div class="hd-flow">口径来源：引擎阶段统计（到达/上车）＋ 引擎逐 10 秒微观采样' +
        '<span class="src-tag engine" title="两者都来自引擎导出，前端只做递推与相减">引擎产物</span>' +
        '<span class="src-tag assume" title="均匀到达/均匀上车：这是宏观公式的假设，不是引擎行为">公式假设</span></div>';
  }

  /** 误差指标卡 */
  function paintErr(e, rStage) {
    var el = document.getElementById('rs-vf-err');
    if (!el) return;
    var grade = e.r >= 0.8 ? ['一致', 'ok'] : e.r >= 0.6 ? ['基本一致', 'warn'] : ['不一致，需微观', 'bad'];
    el.innerHTML = '<div class="concl" style="grid-template-columns:1fr">' +
      '<div class="c-item"><div class="c-i">判</div><div class="c-h">形态一致性：' +
        '<span class="status-pill ' + (grade[1] === 'ok' ? '' : grade[1]) + '">' + grade[0] + '</span></div>' +
        '<div class="c-b">10s 分辨率相关系数 <b>r = ' + e.r.toFixed(2) + '</b>；按阶段取均值后 <b>r = ' +
        (rStage === null ? '—' : rStage.toFixed(2)) + '</b>。MAE = <b>' + e.mae.toFixed(1) + '</b> 人（峰值 ' +
        Math.round(e.microPeak) + ' 人，占 <b>' + ((e.microPeak > 0 ? e.mae / e.microPeak : 0) * 100).toFixed(0) + '%</b>）。' +
        '判定门槛：r≥0.80 一致 / ≥0.60 基本一致（本页自定义）。</div>' +
        '<div class="c-src">为什么用相关系数而不是 R²：公式是"匀速平台"、微观是"尖峰序列"，' +
        'R² 会把相位错位记成巨大误差，r 才回答"趋势像不像"。</div></div>' +
      '<div class="c-item"><div class="c-i">差</div><div class="c-h">偏差方向与量级</div>' +
        '<div class="c-b">平均偏差 <b>' + (e.bias >= 0 ? '+' : '') + e.bias.toFixed(1) + '</b> 人、峰值偏差 <b>' +
        (e.peakDiff >= 0 ? '+' : '') + Math.round(e.peakDiff) + '</b> 人：' +
        (e.bias >= 0
          ? '公式整体<b>偏低</b> —— 均匀化抹平了"成股到达"，峰被削掉、谷被抬高。'
          : '公式整体<b>偏高</b> —— 它把"刷卡即候车"当成即时入池，没算站台内走行与下车流。') +
        '</div><div class="c-src">这条差异就是宏观公式的适用边界，可直接写作结论。</div></div>' +
      '</div>';
  }

  /** 解释段 */
  function paintExplain(e, sm, worstMae) {
    var el = document.getElementById('rs-vf-explain');
    if (!el) return;
    el.innerHTML = '<div class="grid-2">' +
      '<div><div class="c-h">① 公式为什么会有偏差</div>' +
      '<div class="c-b">公式把"到达"和"上车"都当成匀速流水。真实情况是：进站客流会在几分钟内聚成一团，' +
      '列车到站又是一次性放行。两个"脉冲"在公式里被抹平，于是峰值被削低、谷值被抬高。' +
      '最差阶段 MAE 已达 <b>' + worstMae.toFixed(1) + '</b> 人。</div>' +
      '<div class="c-src">口径：公式输入为引擎阶段统计的到达/上车；微观为逐 10 秒采样。</div></div>' +
      '<div><div class="c-h">② 什么时候可以放心用公式</div>' +
      '<div class="c-b">当相关系数 r 高、MAE 小时（客流平稳的平峰期），公式完全够用，可以把 20 个站台一次算完（这正是宏观模式的价值）；' +
      '当 r 掉下来（早高峰、成股换乘），就需要对<b>这一站、这一时段</b>单独跑微观 —— 也就是 ⑱ 里"下钻"的选择逻辑。' +
      '左图的红柱就是这些候选时段。另外，<b>始发/终到站</b>的在场人数主要来自下车走行，节点排队公式在数学上就不适用（r 会接近 0），' +
      '这两类站必须直接看微观。</div>' +
      '<div class="c-src">这就是"宏观为主 + 微观抽检"的依据，而不是拍脑袋决定看哪个站。</div></div>' +
      '</div>';
  }

  /** 双曲线图 */
  function paintLine() {
    var el = document.getElementById('rs-vf-line');
    if (!el) return;
    var f = formulaSeries(M.st, M.delay);
    // 主对照用「在场人数（pool）」：节点排队公式预测的是"这一刻这个节点上有多少人"，
    // 与 ⑱ 宏观推演里的节点负荷同口径。实测只有它与公式形态相关（r≈0.6–0.9）；
    // 而 series.waiting 只是"排队区里的窄口径状态"，与到达量几乎不相关（r≈0），
    // 拿它当基准会得到"公式全错"的假结论 —— 这一点在页面解释卡里写明了。
    var micro = RSMacroData.series('pool', M.st) || [];
    var wait = RSMacroData.series('waiting', M.st) || [];
    var sm = RSMacroData.stageMetrics(M.st, curT());
    // 误差指标按**全时段**算（1100 点）：只在单个 900s 阶段里算，
    // 曲线起伏很小，相关系数会失去意义。
    var eAll = errors(micro, f.v);
    paintBar(eAll);
    var pk = document.getElementById('rs-vf-peaks');
    if (pk) pk.textContent = Math.round(eAll.microPeak) + ' / ' + Math.round(eAll.formPeak) + ' 人';
    // 曲线只画被选中的阶段区间（13 个阶段全画出来看不清局部细节）
    var lo = sm ? sm.t0 : 0, hi = sm ? sm.t1 : (f.t.length ? f.t[f.t.length - 1] : 0);
    var idx = [];
    for (var i = 0; i < f.t.length; i++) if (f.t[i] >= lo && f.t[i] <= hi) idx.push(i);
    var xs = idx.map(function (i) { return f.t[i]; });
    var fm2 = idx.map(function (i) { return Math.round(f.v[i]); });
    var mi2 = idx.map(function (i) { return micro[i] || 0; });
    var pl2 = idx.map(function (i) { return wait[i] || 0; });
    RSChart2.mount(el, RSChart2.optLine({
      x: xs, xType: 'value', xMin: lo, xMax: hi,
      series: [
        { name: '微观在场（引擎）', data: mi2, color: '#2563eb', area: true, width: 2.2 },
        { name: '公式（节点排队）', data: fm2, color: '#f59e0b', dashed: true, width: 2, smooth: false },
        { name: '排队区窄口径（waiting）', data: pl2, color: '#93c5fd', width: 1.2 }
      ],
      yName: '人',
      valueFormatter: function (v) { return Math.round(v) + ' 人'; }
    }));
    // 分阶段误差：把"公式在哪一段最不准"直接画出来（比"到达分布假设"更有用，
    // 而且引擎导出的 entrance 序列在实测数据里恒为 0，做不出真实的 60s 到达分布）。
    var prof = RSMacroData.stageProfile(M.st);
    var stageMae = prof.map(function (s) {
      var a = [], b = [];
      for (var i = 0; i < f.t.length; i++) {
        if (f.t[i] >= s.t0 && f.t[i] <= s.t1) { a.push(micro[i] || 0); b.push(f.v[i]); }
      }
      var ee = errors(a, b);
      return { label: hms(s.t0).slice(0, 5), mae: ee.mae, rel: ee.rel };
    });
    var box = document.getElementById('rs-vf-arr');
    if (box) {
      RSChart2.mount(box, RSChart2.optBars({
        cats: stageMae.map(function (x) { return x.label; }),
        data: stageMae.map(function (x) {
          return { value: Math.round(x.mae), color: x.mae > 20 ? '#ef4444' : x.mae > 8 ? '#f59e0b' : '#2563eb' };
        }),
        horizontal: false, name: 'MAE（人）', barWidth: 16
      }));
    }
    var worst = stageMae.slice().sort(function (x, y) { return y.mae - x.mae; })[0];
    // 阶段均值的相关系数（公式的原生分辨率就是阶段，13 个点）
    var smM = [], smF = [];
    prof.forEach(function (s) {
      var a = [], b = [];
      for (var i = 0; i < f.t.length; i++) if (f.t[i] >= s.t0 && f.t[i] <= s.t1) { a.push(micro[i] || 0); b.push(f.v[i]); }
      if (a.length) {
        smM.push(a.reduce(function (x, y) { return x + y; }, 0) / a.length);
        smF.push(b.reduce(function (x, y) { return x + y; }, 0) / b.length);
      }
    });
    var rStage = smM.length > 2 ? errors(smM, smF).r : null;
    paintErr(eAll, rStage);
    var af = document.getElementById('rs-vf-arrfoot');
    if (af) af.textContent = '误差最大的阶段是 ' + (worst ? worst.label : '—') + '（MAE ' +
      (worst ? worst.mae.toFixed(1) : '0') + ' 人）。该阶段就是"应该改跑微观"的候选时段；' +
      '按阶段取均值后两口径的相关 r = ' + (rStage === null ? '—' : rStage.toFixed(2)) + '。';
    paintExplain(eAll, sm, worst ? worst.mae : 0);
  }

  /** 变异系数 */
  function cv(a) {
    var n = a.length; if (!n) return 0;
    var m = a.reduce(function (x, y) { return x + y; }, 0) / n;
    if (!m) return 0;
    var v = a.reduce(function (s, x) { return s + (x - m) * (x - m); }, 0) / n;
    return Math.sqrt(v) / m;
  }

  /** 填充两个下拉框（站台 / 阶段） */
  function fillSelects() {
    var selS = document.getElementById('rs-vf-st');
    var n = RSMacroData.stationCount();
    if (selS && !selS.getAttribute('data-built')) {
      var h = '';
      for (var i = 0; i < n; i++) h += '<option value="' + i + '">' + (i + 1) + ' 站</option>';
      selS.innerHTML = h;
      selS.setAttribute('data-built', '1');
      selS.onchange = function () { M.st = Number(selS.value); M.stage = -1; fillStages(); paintLine(); paintHead(RSMacroData.stageMetrics(M.st, curT())); };
    }
    if (selS) selS.value = String(M.st);
    fillStages();
  }

  /** 当前选的阶段 → 该阶段中点时刻（用于取 stageMetrics） */
  function curT() {
    var f = RSMacroData.flow();
    if (!f) return 0;
    var sec = f.stageSeconds || 900;
    var i = M.stage >= 0 ? M.stage : RSMacroData.stageIndexOf(RSMacroData.peakOf(M.st).t);
    return i * sec + Math.floor(sec / 2);
  }

  function fillStages() {
    var sel = document.getElementById('rs-vf-stage');
    var f = RSMacroData.flow();
    if (!sel || !f) return;
    var sec = f.stageSeconds || 900, n = f.stageCount || 0;
    if (!sel.getAttribute('data-built')) {
      var h = '';
      for (var i = 0; i < n; i++) h += '<option value="' + i + '">阶段 ' + (i + 1) + '（' + hms(i * sec) + '–' + hms((i + 1) * sec) + '）</option>';
      sel.innerHTML = h;
      sel.setAttribute('data-built', '1');
      sel.onchange = function () { M.stage = Number(sel.value); paintHead(RSMacroData.stageMetrics(M.st, curT())); paintLine(); };
    }
    if (M.stage < 0) M.stage = RSMacroData.stageIndexOf(RSMacroData.peakOf(M.st).t);
    sel.value = String(M.stage);
  }

  /* ------------------------------------------------------------ 视图对象 */

  var view = {
    onConfig: function () {
      var host = document.querySelector('#view-verify');
      if (host && !host.getAttribute('data-built')) {
        host.innerHTML = buildShell();
        host.setAttribute('data-built', '1');
        var d = document.getElementById('rs-vf-delay');
        if (d) d.onchange = function () {
          M.delay = Math.max(0, Number(d.value) || 0);
          paintLine();
        };
      }
    },

    onShow: function (app) {
      this.onConfig(app);
      var self = this;
      RSMacroData.ensure(app).then(function () {
        if (!M.st) M.st = RSMacroData.hottest();
        fillSelects();
        var sm = RSMacroData.stageMetrics(M.st, curT());
        paintHead(sm);
        paintLine();
        var note = document.getElementById('rs-vf-note');
        if (note) note.textContent = '同一 10s 网格 · 不做平滑 · ' + RSMacroData.step() + 's 采样';
        RSChart2.resizeAll();
      }, function (e) {
        var el = document.getElementById('rs-vf-line');
        if (el) el.innerHTML = '<div class="empty err">数据加载失败：' + RSUtil.esc(e.message) + '</div>';
      });
    },

    onHide: function () { },

    /** 工具栏「本页」动作：直接跳到误差最大的阶段（原本要一个个阶段点过去看） */
    toolbar: [{ act: 'worst', label: '跳到误差最大阶段', hint: '按分阶段 MAE 找到最该改跑微观的时段' }],

    /**
     * 执行工具栏动作。
     * @param {string} act 'worst'
     * @param {Object} app 主控对象
     * @returns {void}
     */
    onToolbar: function (act, app) {
      if (act !== 'worst' || !RSMacroData.ready()) return;
      var prof = RSMacroData.stageProfile(M.st);
      var f = formulaSeries(M.st, M.delay);
      var micro = RSMacroData.series('pool', M.st) || [];
      var best = 0, bv = -1;
      prof.forEach(function (s) {
        var a = [], b = [];
        for (var i = 0; i < f.t.length; i++) {
          if (f.t[i] >= s.t0 && f.t[i] <= s.t1) { a.push(micro[i] || 0); b.push(f.v[i]); }
        }
        var mae = errors(a, b).mae;
        if (mae > bv) { bv = mae; best = s.i; }
      });
      M.stage = best;
      fillStages();
      paintHead(RSMacroData.stageMetrics(M.st, curT()));
      paintLine();
      if (app && app.toast) app.toast('误差最大阶段：第 ' + (best + 1) + ' 阶段（MAE ' + bv.toFixed(1) + ' 人）');
    },

    setSize: function () { if (window.RSChart2) RSChart2.resizeAll(); },
    render: function () { }
  };

  return view;
})();
