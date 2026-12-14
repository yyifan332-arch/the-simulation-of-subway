/* ============================================================================
   app/run-context.js —— 运行上下文：一次加载 8 个只读接口、对账、广播
   口径：
     · 所有视图只读同一个 S.run，不允许各自请求 /api/dataset
     · /api/dataset 与 /api/report.dataset 的 站数/时长/生成时间 必须一致，
       不一致则置 S.run.mismatch，并在顶栏显示黄条（见 shell.js）
   ========================================================================== */
(function () {
  'use strict';
  var OR = window.OR, U = OR.U, S = OR.S;
  var RC = OR.Run = {};

  S.run = S.run || { runId: 'dataset', mismatch: null, loaded: false };
  S.capability = null;

  function hash(str) {
    var h = 5381, i = 0;
    for (; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
    return (h >>> 0).toString(36);
  }

  RC.load = function () {
    var t0 = Date.now();
    var req = function (p) {
      return OR.getJSON(p).then(function (j) { OR.emit('net:ok'); return j; })
        .catch(function (e) { OR.emit('net:fail'); return { __error: e.message }; });
    };
    return Promise.all([
      req('/api/dataset'),
      req('/api/report'),
      req('/api/conflicts'),
      req('/api/scenario/params'),
      req('/api/engine/info'),
      req('/api/snapshots'),
      req('/api/capability'),
      req('/api/data-state')
    ]).then(function (r) {
      var ds = r[0];
      if (!ds || ds.__error) {
        S.error = (ds && ds.__error) || '数据集未导出';
        S.ready = true;
        OR.emit('ready');
        return;
      }
      S.ds = ds;
      S.report = r[1] && !r[1].__error ? r[1] : null;
      S.conflicts = r[2] && !r[2].__error ? r[2] : null;
      S.scenario = r[3] && !r[3].__error ? r[3] : null;
      S.engine = r[4] && !r[4].__error ? r[4] : null;
      S.snapshots = (r[5] && r[5].snapshots) || [];
      S.capability = (r[6] && r[6].capability) || null;
      S.dataState = r[7] && !r[7].__error ? r[7] : null;

      OR.derive();
      buildRun();
      S.loadedMs = Date.now() - t0;
      S.ready = true;
      OR.emit('run');
      OR.emit('ready');
    }).catch(function (e) {
      S.error = e.message || String(e);
      S.ready = true;
      OR.emit('ready');
    });
  };

  function buildRun() {
    var meta = (S.ds && S.ds.meta) || {};
    var st = S.stats || {};
    var run = {
      runId: (S.jobId ? 'job' + String(S.jobId).replace(/^job/, '') : 'dataset') + ':' + (meta.generatedAt || '?'),
      engine: meta.engine || '—',
      engineVersion: meta.engineVersion || '—',
      generatedAt: meta.generatedAt || '—',
      simSeconds: meta.simSeconds || S.maxT,
      stationCount: meta.stationCount || S.n,
      trainCount: st.trainCount || (S.trains || []).length,
      passengerCount: st.totalPassengers || 0,
      paramsHash: hash(JSON.stringify((S.scenario && S.scenario.params || []).map(function (p) { return p.key + '=' + p.default; }))),
      mismatch: null,
      loaded: true
    };
    var rep = S.report && S.report.dataset;
    if (rep && (rep.stationCount !== run.stationCount || rep.simSeconds !== run.simSeconds ||
        (rep.generatedAt && rep.generatedAt !== run.generatedAt))) {
      run.mismatch = '报告 ' + rep.stationCount + ' 站/' + rep.simSeconds + ' s，数据集 ' +
        run.stationCount + ' 站/' + run.simSeconds + ' s';
    }
    S.run = run;
  }

  RC.chipHTML = function () {
    var run = S.run || {};
    var dot = S.error ? 'dot-warn' : 'dot-ok';
    return '<span class="run-chip" data-act="run-info" title="当前运行上下文（点击查看）">' +
      '<span class="' + dot + '">●</span>' +
      '<b>' + U.esc(run.engine || '—') + '</b><span class="sep">|</span>' +
      U.esc(String(run.stationCount || '—')) + ' 站 · ' + U.esc(String(run.trainCount || '—')) + ' 列 · ' +
      U.esc(U.clock(run.simSeconds || 0)) + '<span class="sep">|</span>' +
      U.esc(run.generatedAt || '—') +
    '</span>' + (run.mismatch ? '<span class="ctx-warn" data-act="run-info">⚠ 口径不一致</span>' : '');
  };

  RC.info = function () {
    var run = S.run || {};
    var rows = [
      ['运行 ID', run.runId || '—'],
      ['引擎', (run.engine || '—') + ' · ' + (run.engineVersion || '—')],
      ['生成时间', run.generatedAt || '—'],
      ['规模', (run.stationCount || '—') + ' 站 / ' + (run.trainCount || '—') + ' 列车 / ' + (run.passengerCount || '—') + ' 乘客'],
      ['仿真时长', U.clock(run.simSeconds || 0)],
      ['参数哈希', run.paramsHash || '—'],
      ['加载耗时', (S.loadedMs || 0) + ' ms']
    ];
    OR.ui.drawer.open({
      title: '运行上下文', sub: 'RUN CONTEXT',
      body: (run.mismatch ? '<div class="banner warn"><span class="ic">⚠</span><div class="body"><b>数据口径不一致</b><br>' + U.esc(run.mismatch) + '</div></div>' : '') +
        '<div class="kv" style="margin-top:10px">' + rows.map(function (r) {
          return '<span class="k">' + r[0] + '</span><span class="v">' + U.esc(r[1]) + '</span>';
        }).join('') + '</div>' +
        '<div class="hint" style="margin-top:12px">数据集文件：' + U.esc((S.ds && S.ds.meta && S.ds.meta.harness) || '—') + '</div>',
      foot: '<button class="btn ghost" onclick="OR.ui.drawer.close()">关闭</button>'
    });
  };

  /** 懒加载：需求表与线路拓扑（只有客流/需求视图需要） */
  RC.loadSchedule = function () {
    if (S.schedule) return Promise.resolve(S.schedule);
    return Promise.all([
      OR.getJSON('/api/schedule').catch(function () { return null; }),
      OR.getJSON('/api/line/topology').catch(function () { return null; })
    ]).then(function (r) {
      S.schedule = r[0];
      S.topology = r[1];
      OR.derive();
      OR.emit('schedule');
      return S.schedule;
    });
  };

  RC.refresh = function () {
    S.loadedMs = 0;
    return RC.load().then(function () {
      OR.emit('run');
    });
  };
})();
