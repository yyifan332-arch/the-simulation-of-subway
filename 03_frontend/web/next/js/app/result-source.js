/* ============================================================================
   app/result-source.js —— 全局结果源（实测回放 / 场景投影）
   ----------------------------------------------------------------------------
   全局上下文的唯一所有者：
     · 当前结果源（actual / projection）
     · 结果源的聚合层数据适配（指标 / 站台聚合 / 需求结果 / 向量）
     · 结果源切换时同步 body 标记、全局控件和 URL
   页面只读这里的上下文，不各自维护“是否推演模式”。
   ========================================================================== */
(function () {
  'use strict';

  var OR = window.OR, U = OR.U, S = OR.S;
  var KEY = 'orbit:result-source';
  var LABELS = { actual: '实测回放', projection: '场景投影' };
  var CAPS = {
    actual: { level: 3, label: '完整结果', L1: true, L2: true, L3: true },
    projection: { level: 1, label: '聚合结果', L1: true, L2: false, L3: false }
  };
  var VIEW_CACHE = null, VIEW_KEY = '';

  function norm(v) { return v === 'projection' ? 'projection' : 'actual'; }

  function init() {
    var saved = null;
    try { saved = localStorage.getItem(KEY); } catch (e) {}
    if (saved === 'projection' || saved === 'actual') S.resultSource = saved;
    if (S.resultSource !== 'projection' && S.resultSource !== 'actual') S.resultSource = 'actual';
    syncBody();
  }

  function get() { return norm(S.resultSource); }
  function isProjection() { return get() === 'projection'; }
  function label(src) { return LABELS[norm(src || get())]; }

  function applies(board, lens) {
    board = board || S.board;
    lens = lens || S.lens;
    if (board === 'system') return false;
    if (board === 'simulate' && lens === 'scenario') return false;
    return true;
  }

  function capabilities() { return CAPS[get()]; }
  function supports(level) { return !!capabilities()[level]; }

  function syncBody() {
    if (document.body) document.body.setAttribute('data-source', get());
  }

  function syncUI() {
    var box = U.$('#resultSourceSwitch');
    if (box) {
      var show = applies();
      box.classList.toggle('off', !show);
      U.$$('[data-result-source]', box).forEach(function (b) {
        b.classList.toggle('on', b.getAttribute('data-result-source') === get());
      });
      box.setAttribute('data-tip', '结果源：' + label() + '<br/>版本：' + (S.version || '—') +
        '<br/>数据集生成于：' + (S.generatedAt || '—'));
      if (U.attachTips) U.attachTips(box);
    }
    syncBody();
  }

  function set(src, opts) {
    opts = opts || {};
    src = norm(src);
    var changed = get() !== src;
    S.resultSource = src;
    if (changed) {
      try { localStorage.setItem(KEY, src); } catch (e) {}
    }
    syncBody();
    if (OR.onResultSource) {
      try { OR.onResultSource(src); } catch (e) {}
    }
    if (opts.sync !== false && S.ready && OR.Router && OR.Router.sync) OR.Router.sync();
    if (opts.render !== false && S.ready && OR.render) OR.render();
    else syncUI();
    if (changed && opts.toast !== false) OR.toast('结果源：' + label(src), 'ok');
  }

  /* ------------------------------------------------------------------ 投影数据 */
  function deck() { return OR.ScenarioDeck; }

  function rawProjection() {
    var D = deck();
    if (!D || !D.projection || !S.ready) return null;
    try { return D.projection(); } catch (e) { return null; }
  }

  function projectionKey() {
    var D = deck();
    if (!D || !D.values) return '';
    try { return JSON.stringify(D.values()); } catch (e) { return ''; }
  }

  function round1(v) { return Math.round(v * 10) / 10; }

  function buildProjectionView() {
    var p = rawProjection();
    if (!p) return null;
    var key = projectionKey() + '|' + (S.generatedAt || '');
    if (VIEW_CACHE && VIEW_KEY === key) return VIEW_CACHE;

    var base = p.base;
    var horizon = p.horizon || 1;
    var flowRatio = horizon * Math.min(1.15, Math.max(0.5, p.completion / Math.max(0.01, base.completion || 0.99)));
    var pressure = p.pressureFactor || 1;
    var waitRatio = p.waitRatio || 1;
    var maxPoolBase = S.maxPool || 1;
    var stageSec = S.stageSec || 900;
    var simSeconds = (p.base.simSeconds || 0) * horizon;
    var stageLimit = Math.max(1, Math.ceil(simSeconds / stageSec));

    var stations = (S.stationStats || []).map(function (st) {
      var out = {};
      Object.keys(st).forEach(function (k) { if (k !== 'stages') out[k] = st[k]; });
      out.stages = (st.stages || []).slice(0, stageLimit).map(function (sg) {
        var cs = {};
        Object.keys(sg).forEach(function (k) { cs[k] = sg[k]; });
        cs.arrivals = Math.round((sg.arrivals || 0) * horizon);
        cs.boardings = Math.round((sg.boardings || 0) * flowRatio);
        cs.alightings = Math.round((sg.alightings || 0) * flowRatio);
        cs.poolPeak = Math.round((sg.poolPeak || 0) * pressure);
        cs.poolAvg = round1((sg.poolAvg || 0) * pressure);
        cs.waitPeak = Math.round((sg.waitPeak || 0) * pressure);
        cs.avgWait = round1((sg.avgWait || 0) * waitRatio);
        cs.sampleCount = Math.round((sg.sampleCount || 0) * horizon);
        return cs;
      });
      var arr = 0, brd = 0, ali = 0, peak = 0, waitSum = 0, waitN = 0;
      out.stages.forEach(function (sg) {
        arr += sg.arrivals || 0;
        brd += sg.boardings || 0;
        ali += sg.alightings || 0;
        peak = Math.max(peak, sg.poolPeak || 0);
        if (sg.sampleCount) { waitSum += (sg.avgWait || 0) * sg.sampleCount; waitN += sg.sampleCount; }
      });
      out.arrivals = arr;
      out.boardings = brd;
      out.alightings = ali;
      out.peak = peak;
      out.avgWait = waitN ? round1(waitSum / waitN) : round1((st.avgWait || 0) * waitRatio);
      return out;
    });

    var waitHist = (S.waitHist || []).map(function (x) {
      return { k: x.k, v: Math.max(0, Math.round((x.v || 0) * horizon)) };
    });
    var travelHist = (S.travelHist || []).map(function (x) {
      return { k: x.k, v: Math.max(0, Math.round((x.v || 0) * horizon)) };
    });

    function scaleMap(obj, factor) {
      var out = {};
      Object.keys(obj || {}).forEach(function (k) { out[k] = Math.max(0, Math.round((obj[k] || 0) * factor)); });
      return out;
    }

    var byStatus = {};
    if (p.departed > 0) byStatus['9'] = p.departed;
    if (p.unfinished > 0) byStatus['5'] = p.unfinished;
    if (p.abandoned > 0) byStatus['10'] = p.abandoned;

    var stats = {};
    Object.keys(S.stats || {}).forEach(function (k) { stats[k] = S.stats[k]; });
    stats.totalPassengers = Math.round(p.demand);
    stats.totalDeparted = p.departed;
    stats.totalAbandoned = p.abandoned;
    stats.averageWaitTime = p.wait;
    stats.averageTravelTime = p.travel;
    stats.peakOnboard = p.peakPeople;
    stats.trainCount = p.trains;
    stats.unfinished = p.unfinished;
    stats.totalEventsProcessed = Math.round((S.stats && S.stats.totalEventsProcessed || 0) * horizon);

    var metrics = {
      totalDeparted: stats.totalDeparted,
      totalAbandoned: stats.totalAbandoned,
      averageWaitTime: stats.averageWaitTime,
      averageTravelTime: stats.averageTravelTime,
      peakOnboard: stats.peakOnboard,
      trainCount: stats.trainCount,
      totalPassengers: stats.totalPassengers,
      unfinished: stats.unfinished,
      boardRecords: stats.totalDeparted,
      alightRecords: stats.totalDeparted
    };

    var maxPool = 1;
    stations.forEach(function (st) { maxPool = Math.max(maxPool, st.peak || 0); });

    VIEW_CACHE = {
      projection: p,
      stats: stats,
      metrics: metrics,
      stationStats: stations,
      waitHist: waitHist,
      travelHist: travelHist,
      byStatus: byStatus,
      byStart: scaleMap(S.byStart, horizon),
      byDest: scaleMap(S.byDest, horizon),
      byStartSource: scaleMap(S.byStart, horizon),
      byDestSource: scaleMap(S.byDest, horizon),
      maxPool: maxPool,
      baseMaxPool: maxPoolBase,
      horizon: horizon,
      flowRatio: flowRatio,
      pressureFactor: pressure,
      waitRatio: waitRatio,
      stageCount: stageLimit,
      stageSec: stageSec,
      simSeconds: simSeconds
    };
    VIEW_KEY = key;
    return VIEW_CACHE;
  }

  function actualMetrics() {
    var s = S.stats || {};
    return {
      totalDeparted: s.totalDeparted,
      totalAbandoned: s.totalAbandoned,
      averageWaitTime: s.averageWaitTime,
      averageTravelTime: s.averageTravelTime,
      peakOnboard: s.peakOnboard,
      trainCount: s.trainCount,
      totalPassengers: s.totalPassengers,
      unfinished: s.unfinished,
      boardRecords: s.totalDeparted,
      alightRecords: s.totalDeparted
    };
  }

  function metrics() {
    if (isProjection()) {
      var v = buildProjectionView();
      if (v) return v.metrics;
    }
    return actualMetrics();
  }

  function stats() {
    if (isProjection()) {
      var v = buildProjectionView();
      if (v) return v.stats;
    }
    return S.stats || {};
  }

  function stationStats() {
    if (isProjection()) {
      var v = buildProjectionView();
      if (v) return v.stationStats;
    }
    return S.stationStats || [];
  }

  function waitHist() {
    if (isProjection()) {
      var v = buildProjectionView();
      if (v) return v.waitHist;
    }
    return S.waitHist || [];
  }

  function travelHist() {
    if (isProjection()) {
      var v = buildProjectionView();
      if (v) return v.travelHist;
    }
    return S.travelHist || [];
  }

  function byStatus() {
    if (isProjection()) {
      var v = buildProjectionView();
      if (v) return v.byStatus;
    }
    return S.byStatus || {};
  }

  function byStart() {
    if (isProjection()) {
      var v = buildProjectionView();
      if (v) return v.byStart;
    }
    return S.byStart || {};
  }

  function byDest() {
    if (isProjection()) {
      var v = buildProjectionView();
      if (v) return v.byDest;
    }
    return S.byDest || {};
  }

  function maxPool() {
    if (isProjection()) {
      var v = buildProjectionView();
      if (v) return v.maxPool;
    }
    return S.maxPool || 1;
  }

  /* ------------------------------------------------------------------ 指标差异 */
  var DIFF_DEFS = [
    ['totalDeparted', '完成出站'],
    ['totalAbandoned', '弃乘'],
    ['averageWaitTime', '平均候车'],
    ['averageTravelTime', '平均行程'],
    ['peakOnboard', '峰值载客'],
    ['trainCount', '列车数']
  ];

  function diffRows(baseMetrics) {
    baseMetrics = baseMetrics || {};
    var cur = metrics();
    return DIFF_DEFS.map(function (def) {
      var key = def[0], label = def[1];
      var b = +baseMetrics[key] || 0, c = +cur[key] || 0;
      var delta = c - b;
      var pct = b === 0 ? null : (delta / Math.abs(b) * 100);
      return {
        key: key, label: label, baseline: b, current: c,
        delta: Math.round(delta * 100) / 100,
        deltaPct: pct == null ? null : Math.round(pct * 100) / 100
      };
    });
  }

  /* ------------------------------------------------------------------ 投影约束诊断 */
  function projectionConflicts() {
    var p = rawProjection();
    if (!p) return { items: [], counts: { ok: 0, medium: 0, high: 0, na: 0, nodata: 0 }, constraints: {} };
    var D = deck();
    var d = D && D.values ? D.values() : {};
    var baseC = (S.conflicts && S.conflicts.constraints) || {};
    var constraints = {
      maxLoadFactor: baseC.maxLoadFactor || 1.0,
      minHeadwaySec: baseC.minHeadwaySec || 120,
      minTurnaroundSec: baseC.minTurnaroundSec || 180,
      platformSafetyCapacity: baseC.platformSafetyCapacity || 270,
      stageSec: baseC.stageSec || S.stageSec || 900,
      trainRefCapacity: p.base.capacity || 600
    };
    var items = [];
    var headway = Math.max(30, +d.headwayS || p.base.headway);
    items.push({
      code: 'C1', category: '安全行车约束',
      severity: headway >= constraints.minHeadwaySec ? 'ok' : 'high',
      detail: headway >= constraints.minHeadwaySec
        ? '发车间隔 ' + Math.round(headway) + ' s，满足 ≥ ' + constraints.minHeadwaySec + ' s 安全间隔'
        : '发车间隔 ' + Math.round(headway) + ' s 低于安全间隔 ' + constraints.minHeadwaySec + ' s',
      advice: headway >= constraints.minHeadwaySec ? '—' : '将发车间隔调整至 ' + constraints.minHeadwaySec + ' s 以上',
      where: '全线'
    });
    var capacity = Math.max(100, +d.formation || p.base.capacity);
    var peak = p.peakPeople || 0;
    var lf = capacity ? peak / capacity : 0;
    items.push({
      code: 'C2', category: '列车容量约束',
      severity: lf <= constraints.maxLoadFactor ? 'ok' : 'high',
      detail: '峰值载客 ' + Math.round(peak) + ' 人 · 定员 ' + Math.round(capacity) + ' 人 · 满载率 ' + Math.round(lf * 100) + '%',
      advice: lf <= constraints.maxLoadFactor ? '—' : '增加编组定员或加密发车间隔',
      where: '全线'
    });
    var view = buildProjectionView();
    var over = (view ? view.stationStats.slice() : []).filter(function (s) {
      return (s.peak || 0) > constraints.platformSafetyCapacity;
    }).sort(function (a, b) { return b.peak - a.peak; }).slice(0, 3);
    if (over.length) {
      over.forEach(function (s) {
        items.push({
          code: 'C3', category: '候车区安全容量约束', severity: 'high',
          detail: '站台在场峰值 ' + Math.round(s.peak) + ' 人 > 安全容量 ' + constraints.platformSafetyCapacity + ' 人',
          advice: '在高峰阶段加密运力或在站台实施进站限流',
          where: '站 ' + String(s.id).padStart(2, '0'), value: s.peak, threshold: constraints.platformSafetyCapacity
        });
      });
    } else {
      items.push({
        code: 'C3', category: '候车区安全容量约束', severity: 'ok',
        detail: '各站台在场峰值均低于安全容量 ' + constraints.platformSafetyCapacity + ' 人',
        advice: '—', where: '全线'
      });
    }
    var events = (d.interruption ? 1 : 0) + (d.skipAndEvacuate ? 1 : 0);
    items.push({
      code: 'C4', category: '服务中断/异常事件', severity: events ? 'medium' : 'ok',
      detail: events ? '已配置 ' + events + ' 起异常事件' : '本次场景未注入异常事件',
      advice: events ? '确认中断/跳站/疏散车次与时刻，并检查替代运力' : '—',
      where: '全线'
    });
    var turnBack = !!d.turnback;
    var turnTime = Math.max(0, +d.turnbackTime || 180);
    items.push({
      code: 'C5', category: '折返约束 / 车底周转约束',
      severity: turnBack && turnTime < constraints.minTurnaroundSec ? 'high' : 'ok',
      detail: turnBack
        ? '折返作业 ' + Math.round(turnTime) + ' s · 最小折返 ' + constraints.minTurnaroundSec + ' s'
        : '列车按端站直接折返，折返耗时 ' + constraints.minTurnaroundSec + ' s 以上',
      advice: turnBack && turnTime < constraints.minTurnaroundSec ? '延长折返耗时或增加折返线' : '—',
      where: turnBack ? '两端折返站' : '全线'
    });
    var drop = Math.max(0, +d.sectionCapacityDrop || 0);
    items.push({
      code: 'C6', category: '区间通过能力约束', severity: drop ? (drop >= 30 ? 'high' : 'medium') : 'ok',
      detail: drop ? '区间通过能力削减 ' + Math.round(drop) + '%' : '区间通过能力未削减',
      advice: drop ? '评估瓶颈区间并降低削减幅度或增加运力' : '—',
      where: drop ? '受削减区间' : '全线'
    });
    var dev = Math.max(0, +d.deviation || 0);
    items.push({
      code: 'C7', category: '计划-实际偏差', severity: dev ? (dev >= 30 ? 'high' : 'medium') : 'ok',
      detail: dev ? '到发扰动幅度 ±' + Math.round(dev) + ' s' : '未注入到发扰动',
      advice: dev ? '关注受影响车次的后续接续与间隔' : '—',
      where: dev ? '受影响车次' : '全线'
    });
    var counts = { ok: 0, medium: 0, high: 0, na: 0, nodata: 0 };
    items.forEach(function (it) { counts[it.severity] = (counts[it.severity] || 0) + 1; });
    return { items: items, counts: counts, constraints: constraints, ok: true, projection: true };
  }

  function timeMax() {
    if (isProjection()) {
      var p = rawProjection();
      if (p) return Math.max(60, Math.round(p.base.simSeconds * p.horizon));
    }
    return S.maxT || 0;
  }

  function changes() {
    var D = deck();
    if (!D || !D.changes) return [];
    try { return D.changes(); } catch (e) { return []; }
  }

  OR.ResultSource = {
    init: init,
    get: get,
    set: set,
    label: label,
    isProjection: isProjection,
    capabilities: capabilities,
    supports: supports,
    applies: applies,
    syncUI: syncUI,
    syncBody: syncBody,
    projection: rawProjection,
    view: buildProjectionView,
    metrics: metrics,
    stats: stats,
    stationStats: stationStats,
    waitHist: waitHist,
    travelHist: travelHist,
    byStatus: byStatus,
    byStart: byStart,
    byDest: byDest,
    maxPool: maxPool,
    diffRows: diffRows,
    conflicts: projectionConflicts,
    changes: changes,
    timeMax: timeMax
  };

  init();
})();
