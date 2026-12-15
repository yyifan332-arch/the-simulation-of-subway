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
        { id: 'overview', label: '总览', target: ['run', 'wall'], kicker: 'SYSTEM PULSE', title: '全线运行态势',
          business: '全线运行态势监控', dataBasis: '运行服务 / 列车 / 车站 / 站台压力', prov: ['raw', 'derived', 'schematic'] },
        { id: 'network', label: '线网', target: ['run', 'network'], kicker: 'NETWORK', title: '线网压力与列车状态',
          business: '线网瓶颈与列车状态诊断', dataBasis: '运行图 / 线路拓扑 / 载客偏差', prov: ['raw', 'derived'] }
      ]
    },
    explain: {
      id: 'explain', label: '客流', en: 'EXPLAIN', icon: 'demand', idx: '02',
      lenses: [
        { id: 'demand', label: '需求', target: ['run', 'demand'], kicker: 'DEMAND', title: '客流来源与节律',
          business: '客流需求来源与时间节律分析', dataBasis: '需求表 OD / 阶段聚合 / 等待与行程分布', prov: ['raw', 'derived'] },
        { id: 'platform', label: '站台', target: ['run', 'platform'], kicker: 'MICRO', title: '站台微观过程',
          business: '站台微观过程回放与压力解释', dataBasis: '社会力连续坐标 / 门洞状态 / 站型与设施', prov: ['raw', 'schematic', 'derived'] }
      ]
    },
    simulate: {
      id: 'simulate', label: '推演', en: 'SIMULATE', icon: 'params', idx: '03',
      lenses: [
        { id: 'scenario', label: '场景', target: ['sim', 'builder'], kicker: 'SCENARIO', title: '场景编辑',
          business: '场景构造、影响评估与推演提交', dataBasis: '参数目录 / 场景草稿 / 影响摘要', prov: ['raw', 'derived'] },
        { id: 'runs', label: '方案对比', target: ['sim', 'compare'], kicker: 'COMPARE', title: '方案结果对比',
          business: '方案结果与基线对比', dataBasis: '命名基线 / 指标差异 / 字段来源', prov: ['raw', 'derived'] },
        { id: 'diagnostics', label: '诊断', target: ['sim', 'diagnose'], kicker: 'DIAGNOSE', title: '约束与诊断证据',
          business: '约束校核与处置证据', dataBasis: 'C1–C7 约束 / 冲突清单 / 报告摘要', prov: ['derived', 'not_modelled', 'not_collected'] }
      ]
    },
    system: {
      id: 'system', label: '数据', en: 'SYSTEM', icon: 'pipeline', idx: '04',
      lenses: [
        { id: 'pipeline', label: '管道', target: ['data', 'pipeline'], kicker: 'PIPELINE', title: '推演数据管道',
          business: '数据生产链路与健康状态', dataBasis: '文件 / 引擎 / 管道节点', prov: ['raw'] },
        { id: 'assets', label: '资产', target: ['data', 'assets'], kicker: 'ARTIFACTS', title: '数据资产与轨迹',
          business: '数据资产与轨迹索引', dataBasis: '文件清单 / 体积构成 / 轨迹索引', prov: ['raw', 'not_collected'] },
        { id: 'algo', label: '算法实验', target: ['data', 'algo'], kicker: 'ALGORITHMS', title: '算法接口与数据集生成',
          business: '算法评估与强化学习实验', dataBasis: '适应度接口 / Gym 环境 / 结构化数据集', prov: ['raw', 'derived', 'not_collected'] },
        { id: 'api', label: '接口', target: ['data', 'api'], kicker: 'API', title: '接口与数据字典',
          business: '接口目录与数据字典', dataBasis: 'GET/POST 接口 / 数据结构 / 导出', prov: ['raw'] }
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
        if (p[0] === 'ptype') out.ptype = decodeURIComponent(p[1] || '');
        if (p[0] === 'layer') out.layer = decodeURIComponent(p[1] || '');
        if (p[0] === 'linekind') out.linekind = decodeURIComponent(p[1] || '');
        if (p[0] === 't') out.t = +decodeURIComponent(p[1] || '');
        if (p[0] === 'pause') out.pause = p[1] === '1' || p[1] === 'true';
        if (p[0] === 'moment') out.moment = p[1] || '';
        if (p[0] === 'intervene') out.intervene = p[1] === '1' || p[1] === 'true';
        if (p[0] === 'mode') out.mode = p[1] === 'job' ? 'job' : 'replay';
        if (p[0] === 'source') out.source = p[1] === 'projection' ? 'projection' : 'actual';
        if (p[0] === 'train') out.train = +decodeURIComponent(p[1] || '') || null;
      });
    }
    return out;
  }

  function routeHash() {
    var r = resolve(S.board, S.lens);
    var q = [];
    if (r.board === 'explain' && r.lens === 'platform' && S.traceStation) q.push('station=' + S.traceStation);
    if (r.board === 'explain' && r.lens === 'platform' && S.platTypeOverride) q.push('ptype=' + encodeURIComponent(S.platTypeOverride));
    if (r.board === 'explain' && r.lens === 'platform' && S.platLayer && S.platLayer !== 'passenger') q.push('layer=' + encodeURIComponent(S.platLayer));
    if (S.lineKindOverride) q.push('linekind=' + encodeURIComponent(S.lineKindOverride));
    if (S.ready && S.maxT) q.push('t=' + Math.round(S.t || 0));
    if (!S.playing) q.push('pause=1');
    if (S.resultSource === 'projection') q.push('source=projection');
    if (r.board === 'simulate' && r.lens === 'scenario' && S.trainActionOpen && S.scenarioTrainFocus != null) {
      q.push('train=' + S.scenarioTrainFocus);
    }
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
