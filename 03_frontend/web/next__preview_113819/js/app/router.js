/* ============================================================================
   router.js - ORBIT 4 工作区信息架构与兼容路由
   ========================================================================== */
(function () {
  'use strict';
  var OR = window.OR, S = OR.S;

  var BOARDS = {
    observe: {
      id: 'observe', label: '态势', en: 'OBSERVE', icon: 'run', idx: '01',
      lenses: [
        { id: 'overview', label: '总览', target: ['run', 'wall'], kicker: 'SYSTEM PULSE', title: '全线运行态势' },
        { id: 'network', label: '线网', target: ['run', 'network'], kicker: 'NETWORK', title: '线网压力与列车状态' }
      ]
    },
    explain: {
      id: 'explain', label: '客流', en: 'EXPLAIN', icon: 'demand', idx: '02',
      lenses: [
        { id: 'demand', label: '需求', target: ['run', 'demand'], kicker: 'DEMAND', title: '客流来源与节律' },
        { id: 'platform', label: '站台', target: ['run', 'platform'], kicker: 'MICRO', title: '站台微观过程' }
      ]
    },
    simulate: {
      id: 'simulate', label: '推演', en: 'SIMULATE', icon: 'params', idx: '03',
      lenses: [
        { id: 'scenario', label: '场景', target: ['sim', 'params'], kicker: 'SCENARIO', title: '场景参数与时间干预' },
        { id: 'runs', label: '方案对比', target: ['sim', 'compare'], kicker: 'COMPARE', title: '方案结果对比' },
        { id: 'diagnostics', label: '诊断', target: ['sim', 'diagnose'], kicker: 'DIAGNOSE', title: '约束与诊断证据' }
      ]
    },
    system: {
      id: 'system', label: '数据', en: 'SYSTEM', icon: 'pipeline', idx: '04',
      lenses: [
        { id: 'pipeline', label: '管道', target: ['data', 'pipeline'], kicker: 'PIPELINE', title: '推演数据管道' },
        { id: 'assets', label: '资产', target: ['data', 'assets'], kicker: 'ARTIFACTS', title: '数据资产与轨迹' },
        { id: 'api', label: '接口', target: ['data', 'api'], kicker: 'API', title: '接口与能力边界' }
      ]
    }
  };

  var OLD_TO_NEW = {
    'run/wall': ['observe', 'overview'],
    'run/network': ['observe', 'network'],
    'run/demand': ['explain', 'demand'],
    'run/platform': ['explain', 'platform'],
    'sim/params': ['simulate', 'scenario'],
    'sim/compare': ['simulate', 'runs'],
    'sim/diagnose': ['simulate', 'diagnostics'],
    'data/pipeline': ['system', 'pipeline'],
    'data/assets': ['system', 'assets'],
    'data/api': ['system', 'api']
  };

  function validLens(board, lens) {
    var def = BOARDS[board];
    if (!def) return def;
    return def.lenses.filter(function (x) { return x.id === lens; })[0] || def.lenses[0];
  }

  function resolve(board, lens) {
    board = board || S.board || 'observe';
    lens = lens || S.lens || 'overview';
    if (BOARDS[board]) {
      var d = validLens(board, lens);
      return { board: board, lens: d.id, def: BOARDS[board], view: d };
    }
    var mapped = OLD_TO_NEW[board + '/' + lens];
    if (mapped) return resolve(mapped[0], mapped[1]);
    if (board === 'run') return resolve('observe', 'overview');
    if (board === 'sim') return resolve('simulate', 'scenario');
    if (board === 'data') return resolve('system', 'pipeline');
    return resolve('observe', 'overview');
  }

  function target(board, lens) {
    var v = resolve(board, lens).view;
    return { board: v.target[0], lens: v.target[1] };
  }

  function parseHash() {
    var h = location.hash.replace(/^#\/?/, '');
    if (!h) return null;
    var parts = h.split('?');
    var seg = parts[0].split('/').filter(Boolean);
    if (!seg[0]) return null;
    var r = resolve(seg[0], seg[1]);
    var out = { board: r.board, lens: r.lens };
    if (parts[1]) {
      parts[1].split('&').forEach(function (kv) {
        var p = kv.split('=');
        if (p[0] === 'station') out.station = +decodeURIComponent(p[1] || '');
        if (p[0] === 't') out.t = +decodeURIComponent(p[1] || '');
        if (p[0] === 'pause') out.pause = p[1] === '1' || p[1] === 'true';
        if (p[0] === 'moment') out.moment = p[1] || '';
        if (p[0] === 'intervene') out.intervene = p[1] === '1' || p[1] === 'true';
      });
    }
    return out;
  }

  function routeHash() {
    var r = resolve(S.board, S.lens);
    var q = [];
    if (r.board === 'explain' && r.lens === 'platform' && S.traceStation) q.push('station=' + S.traceStation);
    if (S.ready && S.maxT) q.push('t=' + Math.round(S.t || 0));
    if (!S.playing) q.push('pause=1');
    return '#/' + r.board + '/' + r.lens + (q.length ? '?' + q.join('&') : '');
  }

  function sync() {
    try { history.replaceState(null, '', routeHash()); } catch (e) {}
  }

  function list() {
    return [BOARDS.observe, BOARDS.explain, BOARDS.simulate, BOARDS.system];
  }

  OR.BOARDS = BOARDS;
  OR.Router = {
    list: list,
    resolve: resolve,
    target: target,
    parseHash: parseHash,
    routeHash: routeHash,
    sync: sync,
    lensLabel: function (board, lens) {
      var r = resolve(board, lens);
      return r.view ? r.view.label : '';
    }
  };
})();
