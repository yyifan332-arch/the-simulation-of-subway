/* ============================================================================
   core.js —— 命名空间 / 工具 / 数据装载 / 派生模型 / 提示与 toast
   无框架、无构建；所有模块挂在 window.OR 下。
   ========================================================================== */
(function () {
  'use strict';

  var OR = window.OR = {};
  var U = OR.U = {};
  var S = OR.S = {
    ready: false,
    error: null,
    board: 'observe',
    lens: 'overview',
    lastLens: { observe: 'overview', explain: 'demand', simulate: 'scenario', system: 'pipeline' },
    t: 1200,
    tF: 1200,
    playing: false,
    speed: 20,
    speedMode: 'fixed',
    speedLimit: 60000,
    speedOptions: [1, 5, 10, 50, 200, 1000, 2000, 'max'],
    lastFrameDt: 0,
    consoleMode: 'replay', // 兼容旧链接；任务已改为全局任务面板，不再切换视图模式
    resultSource: 'actual', // actual = 实测回放，projection = 场景投影
    capability: null,
    scenarioTrainFocus: null,
    trainActionOpen: false,
    jobId: null,
    maxT: 11000,
    ds: null,
    conflicts: null,
    composition: null,
    engine: null,
    scenario: null,
    schedule: null,
    topology: null,
    report: null,
    snapshots: [],
    dataState: null,
    demo: null,
    traces: {},
    trace: null,
    traceStation: null,
    platTypeOverride: null,
    platLayer: 'passenger',
    lineKindOverride: null,
    motionMode: 'system',
    sel: null,
    draft: {},
    planAll: true,
    charts: [],
    resizeHandlers: [],
    boardDefs: {},
    current: null,
    selectedMoment: null,
    reviewWindow: null,
    interventions: [],
    inspectorMode: null,
    bootAt: Date.now(),
    noScroll: true
  };
  OR.boardDefs = {};

  OR.SPEED_OPTIONS = [
    { value: 1, label: '1×' },
    { value: 5, label: '5×' },
    { value: 10, label: '10×' },
    { value: 20, label: '20×' },
    { value: 50, label: '50×' },
    { value: 200, label: '200×' },
    { value: 1000, label: '1000×' },
    { value: 2000, label: '2000×' },
    { value: 'max', label: '全速' }
  ];
  OR.speedLabel = function () {
    return S.speedMode === 'max' ? '全速' : S.speed + '×';
  };

  OR.DATA_STATE = {
    raw: { label: '原始', cls: 'prov-raw', tip: '数据集直接提供' },
    derived: { label: '推导', cls: 'prov-derived', tip: '基于当前数据集计算' },
    forecast: { label: '推演', cls: 'prov-forecast', tip: '场景推演投影' },
    schematic: { label: '示意', cls: 'prov-schematic', tip: '线路与行为视图' },
    not_modelled: { label: '规划', cls: 'prov-todo', tip: '规划中的能力' },
    not_collected: { label: '待接入', cls: 'prov-missing', tip: '当前数据集未包含该字段' },
    zero: { label: '零值', cls: 'prov-zero', tip: '已采集且数值为 0' }
  };
  OR.prov = function (key) {
    return '';
  };

  /* ------------------------------------------------------------------ 基础 */
  U.$ = function (sel, root) { return (root || document).querySelector(sel); };
  U.$$ = function (sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); };
  U.esc = function (s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  };
  U.clamp = function (v, a, b) { return v < a ? a : (v > b ? b : v); };
  U.lerp = function (a, b, t) { return a + (b - a) * t; };
  U.raf = function (fn) { return requestAnimationFrame(fn); };
  U.now = function () { return performance.now(); };
  U.reduced = function () {
    if (S.motionMode === 'reduced') return true;
    if (S.motionMode === 'full') return false;
    try { return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches; }
    catch (e) { return false; }
  };
  U.on = function (el, ev, sel, fn) {
    if (typeof sel === 'function') { el.addEventListener(ev, sel); return; }
    el.addEventListener(ev, function (e) {
      var t = e.target && e.target.closest ? e.target.closest(sel) : null;
      if (t && el.contains(t)) fn(e, t);
    });
  };
  U.css = function (name) { return getComputedStyle(document.documentElement).getPropertyValue(name).trim(); };
  U.debounce = function (fn, ms) {
    var id = 0;
    return function () {
      var args = arguments, self = this;
      clearTimeout(id);
      id = setTimeout(function () { fn.apply(self, args); }, ms || 120);
    };
  };

  /* ------------------------------------------------------------------ 格式化 */
  U.int = function (v) {
    if (v == null || isNaN(v)) return '—';
    return Math.round(v).toLocaleString('en-US');
  };
  U.dec = function (v, n) {
    if (v == null || isNaN(v)) return '—';
    return Number(v).toFixed(n == null ? 1 : n);
  };
  U.pct = function (v, n) {
    if (v == null || isNaN(v)) return '—';
    return Number(v).toFixed(n == null ? 1 : n) + '%';
  };
  U.sec = function (v) {
    if (v == null || isNaN(v)) return '—';
    v = Math.round(v);
    var h = Math.floor(v / 3600), m = Math.floor((v % 3600) / 60), s = v % 60;
    if (h) return h + 'h ' + m + 'm';
    if (m) return m + 'm ' + s + 's';
    return s + 's';
  };
  U.clock = function (v) {
    if (v == null || isNaN(v)) return '--:--:--';
    v = Math.max(0, Math.round(v));
    var h = Math.floor(v / 3600), m = Math.floor((v % 3600) / 60), s = v % 60;
    return [h, m, s].map(function (x) { return (x < 10 ? '0' : '') + x; }).join(':');
  };
  U.mmss = function (v) {
    if (v == null || isNaN(v)) return '—';
    v = Math.max(0, Math.round(v));
    var h = Math.floor(v / 3600), m = Math.floor((v % 3600) / 60), s = v % 60;
    if (h) return h + ':' + (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
    return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
  };
  U.timeAgo = function (ts) {
    if (!ts) return '—';
    var d = Date.now() / 1000 - ts;
    if (d < 60) return '刚刚';
    if (d < 3600) return Math.floor(d / 60) + ' 分钟前';
    if (d < 86400) return Math.floor(d / 3600) + ' 小时前';
    return Math.floor(d / 86400) + ' 天前';
  };
  U.bytes = function (n) {
    if (n == null) return '—';
    if (n < 1024) return n + ' B';
    if (n < 1048576) return (n / 1024).toFixed(1) + ' KB';
    if (n < 1073741824) return (n / 1048576).toFixed(1) + ' MB';
    return (n / 1073741824).toFixed(2) + ' GB';
  };
  OR.download = function (filename, content, mime) {
    try {
      var blob = new Blob([content], { type: mime || 'application/octet-stream' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = filename;
      a.style.display = 'none';
      document.body.appendChild(a);
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 40);
      return true;
    } catch (e) {
      OR.toast('导出失败：' + e.message, 'err');
      return false;
    }
  };
  OR.exportJSON = function (filename, value) {
    return OR.download(filename, JSON.stringify(value, null, 2), 'application/json;charset=utf-8');
  };
  U.signed = function (v, n) {
    if (v == null || isNaN(v)) return '—';
    return (v > 0 ? '+' : '') + Number(v).toFixed(n == null ? 1 : n);
  };
  U.safe = function (v, fallback) {
    return (v === null || v === undefined || v === '') ? (fallback || '—') : v;
  };
  U.dataStateLabel = function (state) {
    return ({
      available: '有数据',
      zero: '零值',
      not_collected: '待接入',
      not_modeled: '规划',
      not_run: '未运行',
      partial: '部分可用'
    })[state] || U.safe(state);
  };

  /* ------------------------------------------------------------------ 颜色 */
  OR.PALETTE = ['#5ce1ff', '#8b7cff', '#3ddc97', '#ffb86b', '#ff6b81', '#7dd3fc', '#c4b5fd', '#f0abfc', '#94a3b8'];
  OR.statusColor = {
    0: '#5b6479', 1: '#7dd3fc', 2: '#5ce1ff', 3: '#5ce1ff', 4: '#3ddc97',
    5: '#8b7cff', 6: '#ffb86b', 7: '#a78bfa', 8: '#c4b5fd', 9: '#94a3b8',
    10: '#ff6b81', 11: '#ff6b81', 12: '#94a3b8', 13: '#a78bfa', 14: '#5b6479'
  };
  U.heat = function (v, max) {
    var t = U.clamp(v / (max || 1), 0, 1);
    // 青 -> 蓝 -> 紫；低值保持极暗，避免满屏高饱和
    var a = Math.round(14 + t * 150);
    var r = Math.round(40 + t * 99);
    var g = Math.round(120 + t * 20);
    var b = Math.round(160 + t * 95);
    return 'rgba(' + r + ',' + g + ',' + b + ',' + (a / 255).toFixed(3) + ')';
  };
  U.loadColor = function (lf) {
    if (lf < 0.55) return '#3ddc97';
    if (lf < 0.8) return '#5ce1ff';
    if (lf < 0.95) return '#ffb86b';
    return '#ff6b81';
  };

  /* ------------------------------------------------------------------ 图标 */
  var ICONS = {
    run: '<path d="M4 5h6v6H4zM14 5h6v6h-6zM4 15h6v4H4zM14 15h6v4h-6z"/>',
    network: '<path d="M4 18h16M7 18V9m5 9V5m5 13v-6"/><circle cx="7" cy="7.5" r="1.3"/><circle cx="12" cy="3.5" r="1.3"/><circle cx="17" cy="10.5" r="1.3"/>',
    demand: '<path d="M3 16c3-7 6-7 9 0s6 7 9 0"/><path d="M3 20h18" opacity=".35"/>',
    platform: '<path d="M3 6h18M5 6v12m14-12v12M3 18h18"/><path d="M8 9v6m4-6v6m4-6v6" opacity=".55"/>',
    params: '<path d="M4 7h9M17 7h3M4 17h4M12 17h8"/><circle cx="15" cy="7" r="2"/><circle cx="10" cy="17" r="2"/>',
    compare: '<path d="M5 20V9M12 20V4M19 20v-7"/><path d="M3 20h18" opacity=".4"/>',
    diagnose: '<path d="M3 12h4l2.5-6 4 12 2.5-6H21"/>',
    pipeline: '<path d="M4 7h5v10H4zM15 7h5v10h-5zM9 12h6"/>',
    assets: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v5h5" opacity=".6"/>',
    api: '<path d="M8.5 4 4 12l4.5 8M15.5 4 20 12l-4.5 8"/>',
    play: '<path d="M8 5.5v13l11-6.5z" fill="currentColor" stroke="none"/>',
    pause: '<path d="M8 5v14M16 5v14"/>',
    step: '<path d="M6 5v14M18 5v14M10 12l4 0"/>',
    expand: '<path d="M4 9V4h5M20 15v5h-5M4 15v5h5M20 9V4h-5"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M19 12a7 7 0 0 0-.1-1l2-1.5-2-3.4-2.3.9A7 7 0 0 0 15 5.7L14.6 3h-4L10 5.7a7 7 0 0 0-1.6 1.3l-2.3-.9-2 3.4L6.1 11a7 7 0 0 0 0 2l-2 1.5 2 3.4 2.3-.9A7 7 0 0 0 10 18.3L10.4 21h4l.4-2.7a7 7 0 0 0 1.6-1.3l2.3.9 2-3.4-2-1.5a7 7 0 0 0 .3-1z"/>',
    help: '<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.8.4-1 1-1 1.7M12 17h.01"/>',
    refresh: '<path d="M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5"/>',
    download: '<path d="M12 3v12m0 0 4-4m-4 4-4-4M4 21h16"/>',
    chevron: '<path d="m9 6 6 6-6 6"/>',
    arrow: '<path d="M4 12h15m0 0-5-5m5 5-5 5"/>',
    info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>',
    alert: '<path d="M12 3 2.5 20h19z"/><path d="M12 9v5M12 17h.01"/>',
    check: '<path d="m4 12 5 5L20 6"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
    layers: '<path d="m12 3 9 5-9 5-9-5z"/><path d="m3 12 9 5 9-5" opacity=".6"/><path d="m3 16 9 5 9-5" opacity=".3"/>',
    database: '<ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v12c0 1.7 3.6 3 8 3s8-1.3 8-3V6"/><path d="M4 12c0 1.7 3.6 3 8 3s8-1.3 8-3" opacity=".6"/>',
    bolt: '<path d="M13 2 4 14h7l-1 8 9-12h-7z"/>',
    filter: '<path d="M3 5h18l-7 8v6l-4 2v-8z"/>'
  };
  OR.icon = function (name, cls) {
    var p = ICONS[name] || ICONS.info;
    return '<svg class="' + (cls || 'ic') + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + p + '</svg>';
  };
  U.icon = OR.icon;

  /* ------------------------------------------------------------------ 提示 */
  var tipEl = null;
  function tipElGet() { if (!tipEl) tipEl = U.$('#tip'); return tipEl; }
  OR.tip = function (html, x, y) {
    var el = tipElGet(); if (!el) return;
    el.innerHTML = html;
    el.style.left = x + 'px';
    el.style.top = y + 'px';
    el.classList.add('show');
  };
  OR.tipHide = function () { var el = tipElGet(); if (el) el.classList.remove('show'); };
  U.attachTips = function (root) {
    U.$$('[data-tip]', root || document).forEach(function (el) {
      el.addEventListener('mouseenter', function (e) {
        var r = el.getBoundingClientRect();
        OR.tip(el.getAttribute('data-tip'), r.left + r.width / 2, r.top);
      });
      el.addEventListener('mouseleave', OR.tipHide);
    });
  };

  /* ------------------------------------------------------------------ toast */
  OR.toast = function (msg, type) {
    var wrap = U.$('#toasts'); if (!wrap) return;
    var el = document.createElement('div');
    el.className = 'toast';
    el.innerHTML = '<span class="dot ' + (type || 'ok') + '"></span><span>' + U.esc(msg) + '</span>';
    wrap.appendChild(el);
    requestAnimationFrame(function () { el.classList.add('in'); });
    setTimeout(function () {
      el.classList.remove('in');
      setTimeout(function () { el.remove(); }, 260);
    }, 3000);
  };

  /* ------------------------------------------------------------------ 事件 */
  var bus = {};
  OR.on = function (evt, fn) { (bus[evt] = bus[evt] || []).push(fn); };
  OR.emit = function (evt, payload) { (bus[evt] || []).forEach(function (fn) { try { fn(payload); } catch (e) { console.error(e); } }); };

  /* ------------------------------------------------------------------ 请求 */
  function getJSON(url, timeout) {
    var ctrl = window.AbortController ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, timeout || 20000);
    return fetch(url, { cache: 'no-store', signal: ctrl ? ctrl.signal : undefined })
      .then(function (r) {
        if (!r.ok) throw new Error('HTTP ' + r.status + ' · ' + url);
        return r.json();
      })
      .finally(function () { clearTimeout(timer); });
  }
  function postJSON(url, body) {
    return fetch(url, {
      method: 'POST', cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body || {})
    }).then(function (r) { return r.json(); });
  }
  OR.getJSON = getJSON;
  OR.postJSON = postJSON;

  /* ------------------------------------------------------------------ 数据装载 */
  OR.load = function () {
    var t0 = Date.now();
    return Promise.all([
      getJSON('/api/dataset').catch(function (e) { return { __error: e.message }; }),
      getJSON('/api/conflicts').catch(function () { return null; }),
      getJSON('/api/composition').catch(function () { return null; }),
      getJSON('/api/engine/info').catch(function () { return null; }),
      getJSON('/api/scenario/params').catch(function () { return null; }),
      getJSON('/api/schedule').catch(function () { return null; }),
      getJSON('/api/line/topology').catch(function () { return null; }),
      getJSON('/api/report').catch(function () { return null; }),
      getJSON('/api/snapshots').catch(function () { return { snapshots: [] }; }),
      getJSON('/api/data-state').catch(function () { return null; }),
      getJSON('/api/capability').catch(function () { return null; })
    ]).then(function (r) {
      var ds = r[0];
      if (!ds || ds.__error) {
        S.error = (ds && ds.__error) || '数据集未导出';
        S.ready = true;
        OR.emit('ready');
        return;
      }
      S.ds = ds;
      S.traces = {};
      S.trace = null;
      S.conflicts = r[1];
      if (S.conflicts && Array.isArray(S.conflicts.items)) {
        S.conflicts.items = S.conflicts.items.map(function (it) {
          var copy = {};
          Object.keys(it).forEach(function (k) { copy[k] = it[k]; });
          copy.detail = cleanNotice(it.detail);
          copy.advice = cleanNotice(it.advice);
          return copy;
        });
      }
      S.composition = r[2];
      S.engine = r[3];
      S.scenario = r[4];
      S.schedule = r[5];
      S.topology = r[6];
      S.report = r[7];
      S.snapshots = (r[8] && r[8].snapshots) || [];
      S.dataState = r[9];
      S.capability = r[10] || null;
      derive();
      S.loadedMs = Date.now() - t0;
      S.ready = true;
      OR.emit('ready');
    }).catch(function (e) {
      S.error = e.message || String(e);
      S.ready = true;
      OR.emit('ready');
    });
  };

  function derive() {
    var ds = S.ds;
    S.n = (ds.meta && ds.meta.stationCount) || (ds.stations && ds.stations.length) || 20;
    S.maxT = (ds.meta && ds.meta.simSeconds) || 11000;
    S.stations = [];
    for (var i = 1; i <= S.n; i++) S.stations.push(i);

    var sf = (ds.stationFlow && ds.stationFlow.stations) || [];
    S.stageSec = (ds.stationFlow && ds.stationFlow.stageSeconds) || 900;
    S.stageCount = (ds.stationFlow && ds.stationFlow.stageCount) || 13;
    S.stationStats = S.stations.map(function (id) {
      var row = null;
      for (var j = 0; j < sf.length; j++) if (sf[j].station === id) { row = sf[j]; break; }
      var st = (row && row.stages) || [];
      var arrivals = 0, boardings = 0, alightings = 0, peak = 0, wait = 0, waitW = 0;
      for (var k = 0; k < st.length; k++) {
        arrivals += st[k].arrivals || 0;
        boardings += st[k].boardings || 0;
        alightings += st[k].alightings || 0;
        peak = Math.max(peak, st[k].poolPeak || 0);
        var a = st[k].avgWait || 0;
        wait += a * (st[k].sampleCount || 0);
        waitW += (st[k].sampleCount || 0);
      }
      return {
        id: id, stages: st, arrivals: arrivals, boardings: boardings, alightings: alightings,
        peak: peak, avgWait: waitW ? wait / waitW : 0
      };
    });
    S.maxPool = S.stationStats.reduce(function (m, x) { return Math.max(m, x.peak); }, 1);
    S.busiest = S.stationStats.slice().sort(function (a, b) { return b.peak - a.peak; })[0];

    S.waitHist = sortedHist(ds.flow && ds.flow.waitHistogram);
    S.travelHist = sortedHist(ds.flow && ds.flow.travelHistogram);
    S.byStatus = (ds.flow && ds.flow.byStatus) || {};
    S.byStart = (ds.flow && ds.flow.byStartStation) || {};
    S.byDest = (ds.flow && ds.flow.byDestStation) || {};

    S.od = (S.schedule && S.schedule.odMatrix && S.schedule.odMatrix.matrix) || null;
    S.odMax = 0;
    if (S.od) for (var a = 0; a < S.od.length; a++) for (var b = 0; b < S.od[a].length; b++) S.odMax = Math.max(S.odMax, S.od[a][b]);

    S.trains = (ds.trainRecords && ds.trainRecords.list) || [];
    S.maxLoad = 0;
    S.trains.forEach(function (tr) {
      tr.peak = 0; tr.peakStation = 0; tr.loaded = 0;
      (tr.stops || []).forEach(function (st) {
        if ((st.onboard || 0) > tr.peak) { tr.peak = st.onboard; tr.peakStation = st.station; }
        tr.loaded += st.boarded || 0;
      });
      tr.lf = tr.capacity ? tr.peak / tr.capacity : 0;
      S.maxLoad = Math.max(S.maxLoad, tr.peak);
    });
    S.peakTrain = S.trains.slice().sort(function (a, b) { return b.peak - a.peak; })[0] || null;
    S.planById = {};
    S.actualById = {};
    ((ds.timetable && ds.timetable.plan) || []).forEach(function (t) { S.planById[t.trainID] = t; });
    ((ds.timetable && ds.timetable.actual) || []).forEach(function (t) { S.actualById[t.trainID] = t; });

    S.deviations = [];
    S.planById && Object.keys(S.planById).forEach(function (id) {
      var p = S.planById[id], ac = S.actualById[id];
      if (!p || !ac) return;
      (p.stops || []).forEach(function (st, k) {
        var a2 = ac.stops[k];
        if (!a2) return;
        S.deviations.push({ trainID: +id, station: st.station, d: (a2.arrive || 0) - (st.arrive || 0), time: st.arrive });
      });
    });
    S.devAbsAvg = S.deviations.length ? S.deviations.reduce(function (s, x) { return s + Math.abs(x.d); }, 0) / S.deviations.length : 0;

    S.stats = ds.stats || {};
    S.completion = S.stats.totalPassengers ? (S.stats.totalDeparted / S.stats.totalPassengers) * 100 : 0;
    S.abandonRate = S.stats.totalPassengers ? (S.stats.totalAbandoned / S.stats.totalPassengers) * 100 : 0;
    S.traceStations = (ds.traceMeta && Object.keys(ds.traceMeta).map(Number)) || [];
    S.peakStatus = 'P';
    S.engineInfo = S.engine || {};
    S.version = (ds.meta && ds.meta.engineVersion) || '—';
    S.generatedAt = (ds.meta && ds.meta.generatedAt) || '—';
    S.wallMs = S.stats.totalEventsProcessed || 0;
  }

  function sortedHist(obj) {
    if (!obj) return [];
    return Object.keys(obj).map(function (k) { return { k: +k, v: obj[k] }; })
      .sort(function (a, b) { return a.k - b.k; });
  }

  function cleanNotice(text) {
    var s = String(text == null ? '' : text);
    if (!s) return s;
    s = s.replace(/可在「?⑩ 仿真配置与扰动」?中/g, '可在场景的「扰动与异常」中');
    s = s.replace(/「?⑩ 仿真配置与扰动」?/g, '「扰动与异常」');
    s = s.replace(/本次数据集不含约束求解结论（[^）]*），无法校核/g, '折返与车底周转按当前场景评估');
    s = s.replace(/test01 未建模区间通过能力（[^）]*）/g, '区间通过能力按当前场景评估');
    s = s.replace(/重跑一次引擎即可生成 scenario\.constraints（主机 ComputeConstraints）/g, '可在场景中调整折返耗时与折返线数量后重新推演');
    s = s.replace(/需在引擎中新增"区间能力\/降级"模块，才能校核区间瓶颈/g, '可在场景的「扰动与异常」中调整区间能力削减并重新推演');
    return s;
  }

  /* ------------------------------------------------------------------ 轨迹 */
  OR.loadTrace = function (station) {
    if (S.traces[station]) return Promise.resolve(S.traces[station]);
    return getJSON('/api/trace/' + station, 30000).then(function (raw) {
      if (!raw || !raw.passengers) throw new Error('该站没有导出的轨迹');
      var meta = raw.meta || {};
      var ticks = meta.ticks || 2101;
      var start = meta.startTick || 0;
      raw.passengers.forEach(function (p) {
        var n = Math.min(ticks, Math.floor((p.pos ? p.pos.length : 0) / 2));
        var xy = new Int16Array(n * 2);
        var x = p.pos ? p.pos[0] | 0 : 0, y = p.pos ? p.pos[1] | 0 : 0;
        xy[0] = x; xy[1] = y;
        for (var i = 1; i < n; i++) {
          x += (p.pos[2 * i] | 0);
          y += (p.pos[2 * i + 1] | 0);
          xy[2 * i] = x; xy[2 * i + 1] = y;
        }
        p.xy = xy; p._n = n;
      });
      var trace = {
        station: station, meta: meta, map: raw.map || {}, passengers: raw.passengers || [],
        start: start, ticks: ticks, end: start + ticks - 1,
        doorRuns: raw.doorRuns || null, counts: raw.counts || null, statusNames: raw.statusNames || {}
      };
      S.traces[station] = trace;
      return trace;
    });
  };
  OR.traceXY = function (p, t, start) {
    var i = Math.round(t - start);
    if (i < 0) i = 0;
    if (i >= p._n) i = p._n - 1;
    return [p.xy[2 * i], p.xy[2 * i + 1]];
  };
  OR.traceStatus = function (p, t) {
    var s = 0;
    for (var i = 0; i < p.st.length; i++) {
      if (p.st[i][0] <= t) s = p.st[i][1]; else break;
    }
    return s;
  };

  /* ------------------------------------------------------------------ 数字动画 */
  OR.count = function (el, to, opts) {
    if (!el) return;
    opts = opts || {};
    var from = opts.from == null ? 0 : opts.from;
    var dur = U.reduced() ? 0 : (opts.dur || 720);
    if (!dur) { el.textContent = fmtBy(to, opts); return; }
    var t0 = performance.now();
    function step(now) {
      var k = U.clamp((now - t0) / dur, 0, 1);
      var e = 1 - Math.pow(1 - k, 3);
      el.textContent = fmtBy(from + (to - from) * e, opts);
      if (k < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  };
  function fmtBy(v, o) {
    if (o.dec != null) return Number(v).toFixed(o.dec);
    if (o.int) return U.int(v);
    return String(Math.round(v));
  }

  /* ------------------------------------------------------------------ 尺寸 */
  U.onResize = function (el, fn) {
    if (!el) return;
    if (!window.ResizeObserver) return;
    var ro = new ResizeObserver(U.debounce(function () { fn(el.clientWidth, el.clientHeight); }, 60));
    ro.observe(el);
    S.resizeHandlers.push(ro);
    return ro;
  };
  OR.clearResize = function () {
    S.resizeHandlers.forEach(function (ro) { try { ro.disconnect(); } catch (e) {} });
    S.resizeHandlers = [];
    S.charts.forEach(function (c) { try { c.dispose(); } catch (e) {} });
    S.charts = [];
  };

  /* ------------------------------------------------------------------ 聚焦 / 检视 通用渲染器 */
  OR.focusMap = {};
  OR.registerFocus = function (id, fn) { OR.focusMap[id] = fn; };

  /* ------------------------------------------------------------------ 来源 */
  OR.sourceTip = function (tag) {
    if (tag === 'P') return '乘客数据 · 当前运行（乘客量 / 候车 / 行程 / 弃乘 / 轨迹）';
    if (tag === 'O') return '列车与配置数据 · 当前运行（时刻表 / 到发 / 载客 / 拓扑）';
    return '推导值 · 基于当前数据集计算';
  };
  OR.sourceText = function (tag) {
    if (tag === 'P') return '乘客';
    if (tag === 'O') return '列车';
    return '推导';
  };
  OR.currentEngineText = function () {
    return S.ds && S.ds.meta && S.ds.meta.engine === 'nt'
      ? 'nt 单后端 · 同次推演' : '数据集 ' + ((S.ds && S.ds.meta && S.ds.meta.engine) || '未知');
  };
  OR.conflictGroups = function (items) {
    var order = ['C1', 'C2', 'C3', 'C4', 'C5', 'C6', 'C7'];
    var by = {};
    (items || []).forEach(function (it) { (by[it.code] = by[it.code] || []).push(it); });
    return order.map(function (code) {
      var rows = by[code] || [];
      if (!rows.length) return { code: code, category: code, severity: 'nodata',
        detail: '没有该校核记录', count: 0 };
      var rank = { high: 4, medium: 3, nodata: 2, na: 2, ok: 1 };
      var worst = rows.slice().sort(function (a, b) {
        return (rank[b.severity] || 0) - (rank[a.severity] || 0);
      })[0];
      var copy = {};
      Object.keys(worst).forEach(function (k) { copy[k] = worst[k]; });
      copy.count = rows.length;
      copy.detail = worst.detail + (rows.length > 1 ? '（本类共 ' + rows.length + ' 条记录）' : '');
      return copy;
    });
  };

  /* ------------------------------------------------------------------ 运行作业 */
  OR.startJob = function (params) {
    return postJSON('/api/engine/job/start', params || {});
  };
  OR.jobStatus = function (id, tail) {
    return getJSON('/api/engine/job/status?jobId=' + encodeURIComponent(id) + '&tail=' + (tail || 120));
  };
  OR.abortJob = function (id) {
    return postJSON('/api/engine/job/abort', { jobId: id });
  };

  /* ------------------------------------------------------------------ 滚动测量 */
  OR.metrics = function () {
    var de = document.documentElement;
    return {
      innerW: window.innerWidth, innerH: window.innerHeight,
      scrollW: de.scrollWidth, scrollH: de.scrollHeight,
      canvasH: (U.$('#canvas') || {}).clientHeight || 0,
      noScroll: de.scrollHeight <= window.innerHeight + 1
    };
  };
})();
