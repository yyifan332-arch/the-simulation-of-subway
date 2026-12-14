/* ============================================================================
   router.js —— 5 个工作区 / 13 个视图 + 兼容路由
   信息架构（见《前端成熟度设计与改造方案》5.2）：
     运行 OBSERVE：总览 / 运行图 / 拥挤度
     客流 FLOW   ：需求 / 车站
     推演 SIMULATE：场景 / 作业 / 对比 / 诊断
     算法 ALGO   ：实验 / 数据集
     数据 DATA   ：管道 / 口径
   ========================================================================== */
(function () {
  'use strict';
  var OR = window.OR, S = OR.S;

  var BOARDS = {
    observe: {
      id: 'observe', label: '运行', en: 'OBSERVE', icon: 'run', idx: '01',
      lenses: [
        { id: 'overview', label: '总览', target: ['observe', 'overview'], kicker: 'PULSE', title: '全线此刻在发生什么',
          business: '全线运行态势监控', dataBasis: '运行服务 / 列车 / 车站 / 站台压力', prov: ['raw', 'derived', 'schematic'] },
        { id: 'timetable', label: '运行图', target: ['observe', 'timetable'], kicker: 'TIMETABLE', title: '计划与实际差多少',
          business: '运行图执行与偏差诊断', dataBasis: '时刻表 plan/actual + 逐站载客', prov: ['raw', 'derived'] },
        { id: 'congestion', label: '拥挤度', target: ['observe', 'congestion'], kicker: 'CONGESTION', title: '哪里挤、挤到什么等级',
          business: '区间与时段拥挤度分级', dataBasis: '逐站 onboard / 定员（300 s 桶）', prov: ['raw', 'derived'] }
      ]
    },
    flow: {
      id: 'flow', label: '客流', en: 'FLOW', icon: 'demand', idx: '02',
      lenses: [
        { id: 'demand', label: '需求', target: ['flow', 'demand'], kicker: 'DEMAND', title: '人从哪来、到哪去',
          business: '客流需求来源与时间节律', dataBasis: '需求表 OD / 阶段聚合 / 等待与行程分布', prov: ['raw', 'derived'] },
        { id: 'station', label: '车站', target: ['flow', 'station'], kicker: 'STATION', title: '这个站此刻怎么了',
          business: '车站候车、上下车、滞留与微观过程', dataBasis: 'series 10 s 采样 / 逐人轨迹 / 站台设施', prov: ['raw', 'derived', 'schematic'] }
      ]
    },
    simulate: {
      id: 'simulate', label: '推演', en: 'SIMULATE', icon: 'params', idx: '03',
      lenses: [
        { id: 'scenario', label: '场景', target: ['simulate', 'scenario'], kicker: 'SCENARIO', title: '这次要跑什么条件',
          business: '场景配置、参数预检与下发', dataBasis: '参数面 33 项 / 支持度 / 风险', prov: ['raw', 'not_modelled'] },
        { id: 'jobs', label: '作业', target: ['simulate', 'jobs'], kicker: 'JOBS', title: '跑到哪了、产出什么',
          business: '仿真作业进度、日志与产物', dataBasis: 'job start/status/abort + artifacts', prov: ['raw'] },
        { id: 'compare', label: '对比', target: ['simulate', 'compare'], kicker: 'COMPARE', title: '哪个方案更好',
          business: '当前运行与基线的指标差异', dataBasis: '命名快照 metrics / 指标差异', prov: ['raw', 'derived'] },
        { id: 'diagnostics', label: '诊断', target: ['simulate', 'diagnostics'], kicker: 'DIAGNOSE', title: '约束有没有被违反',
          business: 'C1–C7 约束校核与报告', dataBasis: '冲突清单 / 统一报告 / 疏解建议', prov: ['derived', 'not_modelled', 'not_collected'] }
      ]
    },
    algo: {
      id: 'algo', label: '算法', en: 'ALGO', icon: 'compare', idx: '04',
      lenses: [
        { id: 'experiment', label: '实验', target: ['algo', 'experiment'], kicker: 'EXPERIMENT', title: '这个策略好不好、能复现吗',
          business: '适应度评估与强化学习环境', dataBasis: 'opt/fitness + rl/gym/*', prov: ['raw', 'derived'] },
        { id: 'dataset', label: '数据集', target: ['algo', 'dataset'], kicker: 'DATASET', title: '能导出什么数据',
          business: '数据资产、轨迹索引与导出', dataBasis: 'trainRecords / stationFlow / traceMeta', prov: ['raw'] }
      ]
    },
    data: {
      id: 'data', label: '数据', en: 'DATA', icon: 'pipeline', idx: '05',
      lenses: [
        { id: 'pipeline', label: '管道', target: ['data', 'pipeline'], kicker: 'PIPELINE', title: '数据从哪来',
          business: '数据生产链路、文件与轨迹', dataBasis: 'engine/info + artifacts + traceMeta', prov: ['raw'] },
        { id: 'spec', label: '口径', target: ['data', 'spec'], kicker: 'SPEC', title: '这个数字凭什么信',
          business: '接口目录、能力矩阵与字段可用性', dataBasis: 'capability / data-state / 七态标签', prov: ['raw', 'derived'] }
      ]
    }
  };

  var OLD_TO_NEW = {
    'run/wall': ['observe', 'overview'],
    'run/overview': ['observe', 'overview'],
    'run/network': ['observe', 'timetable'],
    'run/demand': ['flow', 'demand'],
    'run/platform': ['flow', 'station'],
    'run/timetable': ['observe', 'timetable'],
    'run/congestion': ['observe', 'congestion'],
    'explain/demand': ['flow', 'demand'],
    'explain/platform': ['flow', 'station'],
    'sim/params': ['simulate', 'scenario'],
    'sim/scenario': ['simulate', 'scenario'],
    'sim/compare': ['simulate', 'compare'],
    'sim/diagnose': ['simulate', 'diagnostics'],
    'sim/runs': ['simulate', 'compare'],
    'sim/diagnostics': ['simulate', 'diagnostics'],
    'data/pipeline': ['data', 'pipeline'],
    'data/assets': ['data', 'pipeline'],
    'data/algo': ['algo', 'experiment'],
    'data/api': ['data', 'spec'],
    'observe/network': ['observe', 'timetable'],
    'explain/station': ['flow', 'station']
  };

  function validLens(board, lens) {
    var def = BOARDS[board];
    if (!def) return null;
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
        var k = p[0], v = decodeURIComponent(p[1] || '');
        if (k === 'station') out.station = +v;
        if (k === 'sel') out.sel = +v || null;
        if (k === 't') out.t = +v;
        if (k === 't0') out.t0 = +v;
        if (k === 't1') out.t1 = +v;
        if (k === 'pause') out.pause = v === '1' || v === 'true';
        if (k === 'mode') out.mode = v;
        if (k === 'run') out.run = v;
      });
    }
    return out;
  }

  function routeHash() {
    var r = resolve(S.board, S.lens);
    var q = [];
    if (S.ready && S.maxT) q.push('t=' + Math.round(S.t || 0));
    if (S.view && S.view.t1 > S.view.t0 && (S.view.t0 > 0 || S.view.t1 < S.maxT - 1)) {
      q.push('t0=' + Math.round(S.view.t0));
      q.push('t1=' + Math.round(S.view.t1));
    }
    if (S.selTrain) q.push('sel=' + S.selTrain);
    if (r.board === 'flow' && r.lens === 'station' && S.traceStation) q.push('station=' + S.traceStation);
    if (!S.playing) q.push('pause=1');
    return '#/' + r.board + '/' + r.lens + (q.length ? '?' + q.join('&') : '');
  }

  function sync() {
    try { history.replaceState(null, '', routeHash()); } catch (e) {}
  }

  function list() { return [BOARDS.observe, BOARDS.flow, BOARDS.simulate, BOARDS.algo, BOARDS.data]; }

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
