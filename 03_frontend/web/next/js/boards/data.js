/* ============================================================================
   boards/data.js - data verifiability board
   ========================================================================== */
(function () {
  'use strict';
  var OR = window.OR, U = OR.U, S = OR.S;
  var R = OR.boardDefs.data = {};

  function T(o, body) {
    var id = o.id || '';
    return '<section class="tile ' + (o.cls || '') + '" style="--i:' + (o.i || 0) + '">' +
      '<header class="tile-h"><div class="tile-hl">' +
        '<h3>' + U.esc(o.title) + '</h3></div>' +
      '<div class="tile-ha">' +
        (o.prov ? OR.prov(o.prov) : '') +
        (o.src ? '<button class="tile-help" data-tip="' +
          U.esc(OR.sourceTip(o.src)) + '" aria-label="数据来源说明">?</button>' : '') +
        (id ? '<button class="icon-btn" data-focus="' + id + '" title="放大">' +
          OR.icon('expand') + '</button>' : '') +
      '</div></header>' +
      '<div class="tile-b ' + (o.pad ? 'pad' : '') + '" id="' + (o.body || '') + '">' +
      (body || '') + '</div></section>';
  }
  function fz(id, title, sub, fn, foot) {
    OR.registerFocus(id, function () {
      return { title: title, sub: sub, foot: foot,
        render: function (body) {
          body.innerHTML = '<div id="fz-' + id + '" style="position:absolute;inset:12px"></div>';
          fn(U.$('#fz-' + id));
        } };
    });
  }
  function ok(v) { return v ? 'ok' : 'warn'; }
  function files() { return (S.engine && S.engine.files) || []; }

  function healthItems() {
    var e = S.engine || {};
    var hs = e.harnesses || {};
    var single = hs.single || e.harness || {};
    var src = single.src || e.harnessSource;
    var exe = single.exe || e.harnessExe;
    return [
      { label: '数据集', s: ok(S.ds && S.ds.meta), d: (S.generatedAt || '—') + ' · ' +
        U.bytes(e.dataset && e.dataset.size) },
      { label: '数据引擎', s: S.ds && S.ds.meta && S.ds.meta.engine === 'nt' ? 'ok' : 'warn',
        d: (S.ds && S.ds.meta && S.ds.meta.engine) || '—' },
      { label: '乘客明细', s: ok(S.stats.totalPassengers), d: U.int(S.stats.totalPassengers) + ' 人' },
      { label: '时序序列', s: ok(S.ds.series), d: (((S.ds.series || {}).ticks) || []).length + ' 刻' },
      { label: '站台轨迹', s: ok(S.traceStations.length), d: S.traceStations.join(' / ') || '—' },
      { label: '编译器', s: ok(e.compiler), d: e.compiler || '未找到' },
      { label: 'nt 主机源码', s: ok(src), d: src ? src.path.split(/[\\/]/).pop() : '缺失' },
      { label: 'nt 可执行文件', s: ok(exe), d: exe ? exe.path.split(/[\\/]/).pop() : '未编译' },
      { label: '需求表', s: ok(S.schedule), d: S.schedule ? U.int(S.schedule.rows) + ' 行 · ' +
        ((S.schedule.stationCount || S.n) + ' 站') : '—' }
    ];
  }

  function pipelineNodes() {
    var e = S.engine || {};
    var single = ((e.harnesses || {}).single) || e.harness || {};
    var cfg = (S.ds && S.ds.config) || {};
    var line = (cfg.line || {}).source || ((e.profile || {}).line) || '线路 CSV';
    var timetable = (cfg.train || {}).source || ((e.profile || {}).timetable) || '时刻表 CSV';
    var schedule = (S.schedule && S.schedule.file) || ((e.profile || {}).schedule) || '需求 CSV';
    var exe = single.exe || e.harnessExe;
    return [
      { x: 8, y: 28, name: '线路', sub: shortFile(line), state: 'ok', icon: 'network' },
      { x: 8, y: 73, name: '时刻表 + 需求', sub: shortFile(timetable) + ' · ' + shortFile(schedule),
        state: 'ok', icon: 'database' },
      { x: 34, y: 50, name: 'nt 内核', sub: '乘客 + 列车 · 同次推演', state: 'ok', icon: 'pipeline' },
      { x: 57, y: 50, name: 'nt_export', sub: exe ? '主机已就绪' : '主机未编译',
        state: exe ? 'ok' : 'warn', icon: 'layers' },
      { x: 78, y: 50, name: '19 键数据集', sub: U.bytes(e.dataset && e.dataset.size),
        state: 'ok', icon: 'database' },
    { x: 94, y: 50, name: 'ORBIT', sub: '数据终端', state: 'ok', icon: 'run' }
    ];
  }
  function shortFile(p) {
    p = String(p || '');
    return p.split(/[\\/]/).pop() || '—';
  }

  R.pipeline = {
    render: function (root) {
      root.innerHTML = '<div class="grid">' +
        T({ id: 'dat-pipe', cls: 's8', k: 'PIPELINE', title: '单后端推演管道', src: 'C', body: 'datPipe' }) +
        T({ id: 'dat-health', cls: 's4', k: 'HEALTH', title: '健康矩阵', src: 'C', body: 'datHealth' }) +
        T({ id: 'dat-assets', cls: 's6', k: 'ARTIFACTS', title: '关键产物', src: 'C', body: 'datAssets' }) +
        T({ id: 'dat-log', cls: 's6', k: 'TRACE', title: '运行与来源日志', src: 'C', body: 'datLog' }) +
      '</div>';
      var nodes = pipelineNodes();
      var links = [{ a: 0, b: 2 }, { a: 1, b: 2 }, { a: 2, b: 3 },
        { a: 3, b: 4 }, { a: 4, b: 5 }];
      OR.charts.pipeline(U.$('#datPipe'), nodes, links);
      U.$('#datHealth').innerHTML = '<div class="health">' + healthItems().map(function (h) {
        return '<div class="health-row"><span class="dot ' + h.s + '"></span>' +
          '<span class="h-label">' + h.label + '</span><span class="h-detail">' +
          U.esc(h.d) + '</span></div>';
      }).join('') + '</div>';
      U.$('#datAssets').innerHTML = compactFiles();
      U.$('#datLog').innerHTML = sourceLog();
      fz('dat-pipe', '单后端推演管道', 'CSV → NT → DATASET → ORBIT', function (el) {
        OR.charts.pipeline(el, nodes, links);
      });
      fz('dat-health', '健康矩阵', 'HEALTH', function (el) {
        el.innerHTML = '<div class="health" style="padding:20px;font-size:11px">' +
          healthItems().map(function (h) {
            return '<div class="health-row" style="padding:9px 0"><span class="dot ' +
              h.s + '"></span><span class="h-label">' + h.label +
              '</span><span class="h-detail">' + U.esc(h.d) + '</span></div>';
          }).join('') + '</div>';
      });
      fz('dat-assets', '关键产物', 'ARTIFACTS', function (el) { el.innerHTML = compactFiles(true); });
      fz('dat-log', '运行与来源日志', 'SOURCE LOG', function (el) { el.innerHTML = sourceLog(); });
      return {};
    }
  };

  function compactFiles() {
    var fs = files();
    if (!fs.length) return '<div class="empty"><b>没有数据文件</b></div>';
    var max = Math.max.apply(null, fs.map(function (x) { return x.size || 0; }).concat([1]));
    return '<div class="file-list">' + fs.slice(0, 8).map(function (f) {
      return '<div class="file-row"><b title="' + U.esc(f.name) + '">' + U.esc(f.name) +
        '</b><span class="size-bar"><i style="width:' + ((f.size || 0) / max * 100) +
        '%"></i></span><span class="file-meta">' + U.bytes(f.size) +
        '</span><span class="file-meta">' + U.esc(f.purpose || '') + '</span></div>';
    }).join('') + '</div>';
  }

  function sourceLog() {
    var ds = S.ds || {};
    var cfg = ds.config || {};
    var profile = (S.engine && S.engine.profile) || {};
    return '<div class="loglines">' +
      '<div><span class="t">[' + U.esc(S.generatedAt) + ']</span> engine=' +
        U.esc((ds.meta || {}).engine || '—') + ' · ' + OR.currentEngineText() + '</div>' +
      '<div><span class="t">[line]</span> ' + U.esc((cfg.line || {}).source || profile.line || '—') +
        ' · ' + S.n + ' 站</div>' +
      '<div><span class="t">[train]</span> ' + U.esc((cfg.train || {}).source || profile.timetable || '—') +
        ' · ' + U.int(S.stats.trainCount) + ' 列</div>' +
      '<div><span class="t">[passenger]</span> ' + U.int(S.stats.totalPassengers) + ' 人 · ' +
        U.int(S.stats.totalEventsProcessed) + ' 事件</div>' +
      '<div><span class="t">[scope]</span> 乘客、列车和站台来自同一次 nt 推演</div>' +
      '<div><span class="t">[traces]</span> ' + U.esc(S.traceStations.join(' / ') || '—') +
        ' · 已导出窗口</div>' +
      '<div><span class="t">[done]</span> dataset ' +
        U.bytes(S.engine && S.engine.dataset && S.engine.dataset.size) + '</div></div>';
  }

  R.assets = {
    render: function (root) {
      root.innerHTML = '<div class="grid">' +
        T({ id: 'ast-grid', cls: 's8', k: 'FILES', title: '数据文件树', src: 'C', body: 'astGrid' }) +
        T({ id: 'ast-storage', cls: 's4', k: 'STORAGE', title: '体积构成', src: 'C', body: 'astStorage' }) +
        T({ id: 'ast-trace', cls: 's6', k: 'TRACES', title: '全部轨迹索引', src: 'P', body: 'astTrace' }) +
        T({ id: 'ast-sched', cls: 's6', k: 'SCHEDULE', title: '需求表摘要', src: 'P', body: 'astSched' }) +
      '</div>';
      U.$('#astGrid').innerHTML = compactFiles(true);
      U.$('#astStorage').innerHTML = storageBars();
      U.$('#astTrace').innerHTML = traceTable();
      U.$('#astSched').innerHTML = '<div class="sched">' +
        schedRow('有效需求行数', U.int(S.schedule && S.schedule.rows)) +
        schedRow('线路站数', S.n + ' 站') +
        schedRow('峰值时段', S.schedule ? U.clock(S.schedule.peakBin).slice(0, 5) : '—') +
        schedRow('平均等待上限', S.schedule ? U.sec(S.schedule.avgMaxWaitTime) : '—') +
        schedRow('平均换乘上限', S.schedule ? U.dec(S.schedule.avgMaxTransferCount, 2) : '—') +
        schedRow('OD 矩阵', S.schedule && S.schedule.odMatrix ?
          (S.schedule.odMatrix.matrix.length + ' × ' + S.schedule.odMatrix.matrix.length) : '—') +
        schedRow('非法站号', S.schedule ? U.int(S.schedule.badStation) : '—') + '</div>';
      U.on(U.$('#astTrace'), 'click', '[data-trace]', function (e, el) {
        OR.go('run', 'platform', { station: +el.getAttribute('data-trace') });
      });
      fz('ast-grid', '数据文件', 'DATA FILES', function (el) { el.innerHTML = compactFiles(true); });
      fz('ast-storage', '体积构成', 'STORAGE', function (el) { el.innerHTML = storageBars(true); });
      fz('ast-trace', '全部轨迹索引', 'TRACE INDEX', function (el) { el.innerHTML = traceTable(true); });
      fz('ast-sched', '需求表摘要', 'SCHEDULE', function (el) { el.innerHTML = U.$('#astSched').innerHTML; });
      return {};
    }
  };

  function storageBars() {
    var fs = files().slice().sort(function (a, b) { return (b.size || 0) - (a.size || 0); });
    var max = fs.length ? fs[0].size || 1 : 1;
    var total = fs.reduce(function (s, f) { return s + (f.size || 0); }, 0);
    return '<div class="file-list" style="justify-content:center">' +
      '<div class="data-note" style="margin-bottom:8px">真实文件总量 ' + U.bytes(total) + '</div>' +
      fs.slice(0, 8).map(function (f) {
        return '<div class="db-row" style="grid-template-columns:112px minmax(0,1fr) 62px">' +
          '<span class="db-label" title="' + U.esc(f.name) + '">' + U.esc(f.name) + '</span>' +
          '<span class="size-bar"><i style="width:' + ((f.size || 0) / max * 100) + '%"></i></span>' +
          '<span class="db-value">' + U.bytes(f.size) + '</span></div>';
      }).join('') + '</div>';
  }

  function traceTable() {
    var ts = (S.engine && S.engine.traces) || [];
    if (!ts.length) return '<div class="empty"><b>没有轨迹文件</b></div>';
    return '<div class="file-list">' + ts.map(function (t) {
      return '<button class="file-row" data-trace="' + t.station +
        '" style="border-left:0;border-right:0;text-align:left">' +
        '<b>站台 ' + String(t.station).padStart(2, '0') + '</b>' +
        '<span>' + U.int(t.passengerCount) + ' 乘客</span>' +
        '<span class="file-meta">' + U.bytes(t.size) + '</span>' +
        '<span class="file-meta">T+' + U.mmss(t.startTick) + '–' + U.mmss(t.endTick) +
        '</span></button>';
    }).join('') + '</div>';
  }
  function schedRow(k, v) {
    return '<div class="sched-row"><span>' + k + '</span><b>' + U.esc(v) + '</b></div>';
  }

  var API_LIST = [
    { g: '元信息', m: 'GET', p: '/api/health', n: '健康状态' },
    { g: '元信息', m: 'GET', p: '/api/capability', n: '能力矩阵' },
    { g: '场景', m: 'GET', p: '/api/scenario/params', n: '场景参数与执行状态' },
    { g: '数据', m: 'GET', p: '/api/overview', n: '总览切片' },
    { g: '数据', m: 'GET', p: '/api/dataset', n: '数据集 · 列车/交路/折返' },
    { g: '数据', m: 'GET', p: '/api/schedule', n: '需求聚合' },
    { g: '数据', m: 'GET', p: '/api/trace', n: '轨迹索引' },
    { g: '运营', m: 'GET', p: '/api/records', n: '列车运行记录' },
    { g: '运营', m: 'GET', p: '/api/line/topology', n: '线路拓扑' },
    { g: '分析', m: 'GET', p: '/api/conflicts', n: '约束校核' },
    { g: '分析', m: 'GET', p: '/api/report', n: '统一报告' },
    { g: '分析', m: 'GET', p: '/api/composition', n: '数据来源' },
    { g: '分析', m: 'GET', p: '/api/snapshots', n: '命名快照' },
    { g: '分析', m: 'POST', p: '/api/snapshots', n: '创建快照' },
    { g: '分析', m: 'POST', p: '/api/opt/fitness', n: '适应度评估' },
    { g: '引擎', m: 'GET', p: '/api/engine/info', n: '引擎信息' },
    { g: '引擎', m: 'POST', p: '/api/engine/job/start', n: '启动作业 · 含列车动作' },
    { g: '引擎', m: 'GET', p: '/api/engine/job/status', n: '作业进度' },
    { g: '引擎', m: 'POST', p: '/api/engine/job/abort', n: '中止作业' }
    ,{ g: '扩展契约', m: 'POST', p: 'trainActions', n: '列车动作 · 作业请求体', demo: true,
      example: '{\n  "simSeconds": 14500,\n  "trainActions": [\n    {"id":"act-001","type":"stop","service":2012,"at":1200},\n    {"id":"act-002","type":"reroute","service":2012,"origin":23,"destination":12,"at":1200},\n    {"id":"act-003","type":"add","referenceService":2012,"position":"after","newService":2104,"origin":23,"destination":1,"at":944}\n  ]\n}' }
    ,{ g: '扩展契约', m: 'GET', p: 'turnbacks / routes', n: '折返与交路 · dataset 字段', demo: true,
      example: '{\n  "turnbacks": [\n    {"physicalTrainId":"T-04","fromService":1005,"toService":1012,"station":23,"track":1,\n     "arriveAt":8400,"departAt":8660,"state":"turnback","cleared":true}\n  ],\n  "routes": [\n    {"service":1005,"origin":1,"destination":23,"direction":1,"short":false}\n  ]\n}' }
    ,{ g: '扩展契约', m: 'GET', p: 'facilities', n: '站台设施 · trace.map 字段', demo: true,
      example: '{\n  "map": {\n    "facilitySource": "现场调研",\n    "facilities": [\n      {"id":"col-03","kind":"column","x":2250,"y":540},\n      {"id":"esc-left","kind":"escalator","x":160,"y":510,"w":260,"h":180}\n    ]\n  }\n}' }
    ,{ g: '扩展契约', m: 'GET', p: 'trainMotion', n: '追踪/制动曲线 · dataset 字段', demo: true,
      example: '{\n  "trainMotion": [\n    {"service":1005,"segments":[\n      {"t0":7200,"t1":7260,"v":14.2,"a":0.8,"mode":"traction","atpLimit":16.0},\n      {"t0":7260,"t1":7320,"v":15.8,"a":0.0,"mode":"cruise","atpLimit":16.0}\n    ]}\n  ]\n}' }
  ];

  R.algo = {
    render: function (root) {
      root.innerHTML =
        '<div class="algo-shell">' +
          '<div class="algo-tabs" id="algoTabs">' +
            '<button data-algo-tab="fitness" class="on">适应度</button>' +
            '<button data-algo-tab="rl">强化学习</button>' +
            '<button data-algo-tab="dataset">数据集</button>' +
          '</div>' +
          '<main class="algo-main" id="algoMain"></main>' +
        '</div>';
      var tab = S.algoTab || 'fitness';
      S.algoTab = tab;
      U.$$('#algoTabs button').forEach(function (b) {
        b.classList.toggle('on', b.getAttribute('data-algo-tab') === tab);
      });
      U.on(root, 'click', '[data-algo-tab]', function (e, btn) {
        S.algoTab = btn.getAttribute('data-algo-tab');
        OR.render();
      });
      renderAlgoTab(tab);
      return {};
    }
  };

  function renderAlgoTab(tab) {
    var host = U.$('#algoMain');
    if (!host) return;
    if (tab === 'fitness') renderFitness(host);
    else if (tab === 'rl') renderRL(host);
    else renderDataset(host);
  }
  function renderFitness(host) {
    host.innerHTML =
      '<div class="algo-grid">' +
        '<section class="algo-panel"><h3>适应度评估</h3><p>每次评估会真实重跑一次引擎，预计需要数秒。</p>' +
          '<label>simSeconds<input id="fitnessSeconds" type="number" value="' + S.maxT + '"/></label>' +
          '<div class="algo-weights">' +
            '<label>wait<input id="fitnessWait" type="number" value="1" step=".1"/></label>' +
            '<label>travel<input id="fitnessTravel" type="number" value=".2" step=".1"/></label>' +
            '<label>abandon<input id="fitnessAbandon" type="number" value="1" step=".1"/></label>' +
            '<label>overcrowd<input id="fitnessOvercrowd" type="number" value="0" step=".1"/></label>' +
          '</div>' +
          '<button class="btn primary" id="fitnessRun">运行评估</button>' +
          '<button class="btn" id="fitnessCancel" disabled>取消</button></section>' +
        '<section class="algo-panel algo-response"><h3>请求 / 响应</h3><pre id="fitnessResponse">尚未评估</pre></section>' +
        '<section class="algo-panel"><h3>历史</h3><div id="fitnessHistory"><div class="empty">暂无历史</div></div></section>' +
      '</div>';
    var controller = null;
    U.$('#fitnessRun').addEventListener('click', function () {
      var body = {
        simSeconds: +U.$('#fitnessSeconds').value || S.maxT,
        weights: {
          wait: +U.$('#fitnessWait').value || 0,
          travel: +U.$('#fitnessTravel').value || 0,
          abandon: +U.$('#fitnessAbandon').value || 0,
          overcrowd: +U.$('#fitnessOvercrowd').value || 0
        }
      };
      controller = new AbortController();
      var t0 = performance.now();
      U.$('#fitnessCancel').disabled = false;
      U.$('#fitnessResponse').textContent = '请求中…';
      fetch('/api/opt/fitness', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: controller.signal })
        .then(function (r) { return r.json().then(function (j) { return { status: r.status, json: j }; }); })
        .then(function (r) {
          var ms = Math.round(performance.now() - t0);
          U.$('#fitnessResponse').textContent = JSON.stringify(r.json, null, 2);
          U.$('#fitnessCancel').disabled = true;
          OR.toast('评估完成 · ' + ms + ' ms', r.json && r.json.ok ? 'ok' : 'err');
        })
        .catch(function (e) {
          U.$('#fitnessResponse').textContent = e.name === 'AbortError' ? '已取消' : e.message;
          U.$('#fitnessCancel').disabled = true;
        });
    });
    U.$('#fitnessCancel').addEventListener('click', function () { if (controller) controller.abort(); });
  }
  function renderRL(host) {
    host.innerHTML =
      '<div class="algo-grid">' +
        '<section class="algo-panel"><h3>Gym 环境</h3><div id="rlSpec"><span>加载环境定义中…</span></div></section>' +
        '<section class="algo-panel"><h3>控制</h3><div class="algo-weights">' +
          '<label>action<input id="rlAction" type="text" value="0"/></label>' +
          '<label>seed<input id="rlSeed" type="number" value="0"/></label></div>' +
          '<div class="algo-actions"><button class="btn" id="rlReset">reset</button>' +
          '<button class="btn" id="rlStep">step</button>' +
          '<button class="btn" id="rlRender">render</button>' +
          '<button class="btn" id="rlHistory">history</button></div></section>' +
        '<section class="algo-panel algo-response"><h3>结果</h3><pre id="rlResponse">未执行</pre></section>' +
      '</div>';
    OR.getJSON('/api/rl/gym/spec').then(function (j) {
      U.$('#rlSpec').innerHTML = '<b>' + U.esc(j.envId || 'RL environment') + '</b><pre>' + U.esc(JSON.stringify(j, null, 1).slice(0, 1600)) + '</pre>';
    }).catch(function (e) { U.$('#rlSpec').textContent = '环境定义加载失败：' + e.message; });
    function doReq(url, body) {
      U.$('#rlResponse').textContent = '请求中…';
      var opts = { method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json' } };
      if (body) opts.body = JSON.stringify(body);
      fetch(url, opts).then(function (r) { return r.json(); }).then(function (j) {
        U.$('#rlResponse').textContent = JSON.stringify(j, null, 2);
      }).catch(function (e) { U.$('#rlResponse').textContent = e.message; });
    }
    U.$('#rlReset').addEventListener('click', function () { doReq('/api/rl/gym/reset', { seed: +U.$('#rlSeed').value || 0 }); });
    U.$('#rlStep').addEventListener('click', function () { doReq('/api/rl/gym/step', { action: U.$('#rlAction').value }); });
    U.$('#rlRender').addEventListener('click', function () { doReq('/api/rl/gym/render'); });
    U.$('#rlHistory').addEventListener('click', function () { doReq('/api/rl/gym/history'); });
  }
  function renderDataset(host) {
    host.innerHTML =
      '<div class="algo-grid">' +
        '<section class="algo-panel"><h3>结构化数据集导出</h3>' +
          '<div class="export-grid">' +
            '<a class="export-btn" href="/api/dataset/records.csv?kind=train_records" download>列车运行记录 CSV</a>' +
            '<a class="export-btn" href="/api/dataset/records.csv?kind=station_flow" download>车站客流日志 CSV</a>' +
          '</div></section>' +
        '<section class="algo-panel"><h3>需求生成</h3><p>调用 POST /api/demand/generate 生成随机客流。</p>' +
          '<button class="btn primary" id="demandGenerate">生成需求</button><pre id="demandResponse">未生成</pre></section>' +
      '</div>';
    U.$('#demandGenerate').addEventListener('click', function () {
      U.$('#demandResponse').textContent = '生成中…';
      OR.postJSON('/api/demand/generate', {}).then(function (j) {
        U.$('#demandResponse').textContent = JSON.stringify(j, null, 2);
      }).catch(function (e) { U.$('#demandResponse').textContent = e.message; });
    });
  }

  R.api = {
    render: function (root) {
      root.innerHTML = '<div class="grid">' +
        T({ id: 'api-list', cls: 's8', k: 'ENDPOINTS', title: '接口目录 · GET / POST 分离', src: 'C', body: 'apiList' }) +
        T({ id: 'api-sample', cls: 's4', k: 'INSPECTOR', title: '实时响应', src: 'C', body: 'apiSample' }) +
        T({ id: 'api-cap', cls: 's6', k: 'CAPABILITY', title: '完整能力矩阵', src: 'C', body: 'apiCap' }) +
        T({ id: 'api-exp', cls: 's6', k: 'EXPORT', title: '数据导出', src: 'C', body: 'apiExp' }) +
      '</div>';
      var groups = {};
      API_LIST.forEach(function (a) { (groups[a.g] = groups[a.g] || []).push(a); });
      U.$('#apiList').innerHTML = '<div class="api-list">' + Object.keys(groups).map(function (g) {
        return '<div class="api-group"><div class="api-g">' + g + '</div>' +
          groups[g].map(function (a) {
            return '<button class="api-row" data-api="' + U.esc(a.p) +
              '" data-method="' + a.m + '"><span class="method ' + a.m.toLowerCase() + '">' +
              a.m + '</span><code>' + U.esc(a.p) + '</code><span>' + U.esc(a.n) +
              '</span></button>';
          }).join('') + '</div>';
      }).join('') + '</div>';
      U.$('#apiSample').innerHTML = '<div class="empty" style="align-items:flex-start;text-align:left;padding:14px">' +
        '<b>选择 GET 接口查看真实响应</b><span>POST 接口展示请求体说明。</span></div>';
      U.on(U.$('#apiList'), 'click', '.api-row', function (e, el) {
        var p = el.getAttribute('data-api'), method = el.getAttribute('data-method');
        var entry = API_LIST.filter(function (a) { return a.p === p && a.m === method; })[0];
        if (entry && entry.demo) {
          U.$('#apiSample').innerHTML = '<div class="code"><div class="code-h">' + method + ' ' +
            U.esc(p) + ' · 契约示例</div><pre>' + U.esc(entry.example || '{}') + '</pre></div>';
          return;
        }
        if (method !== 'GET') {
          U.$('#apiSample').innerHTML = '<div class="code"><div class="code-h">' + method + ' ' +
            U.esc(p) + '</div><pre>' + U.esc(postTemplate(p)) + '</pre></div>';
          return;
        }
        U.$('#apiSample').innerHTML = '<div class="empty"><b>请求中…</b><span>' + U.esc(p) + '</span></div>';
        OR.getJSON(p).then(function (j) {
          var text = JSON.stringify(j, null, 1);
          U.$('#apiSample').innerHTML = '<div class="code"><div class="code-h">GET ' +
            U.esc(p) + '</div><pre>' + U.esc(text.slice(0, 2600)) + '</pre></div>';
        }).catch(function (err) {
          U.$('#apiSample').innerHTML = '<div class="empty"><b>请求失败</b><span>' +
            U.esc(err.message) + '</span></div>';
        });
      });
      OR.getJSON('/api/capability').then(function (j) {
        var items = (j && j.capability) || [];
        U.$('#apiCap').innerHTML = '<div class="cap-list">' + items.map(function (c) {
          var s = c.support === 'full' ? 'ok' : (c.support === 'partial' ? 'warn' : 'na');
          return '<div class="cap-row"><span class="dot ' + (s === 'ok' ? 'ok' :
            (s === 'warn' ? 'warn' : '')) + '"></span><span>' + U.esc(String(c.feature || '').replace('（引擎口径）', '').replace('（口径）', '')) +
            '</span><span class="cap-tag ' + s + '">' + U.esc(c.support) + '</span></div>';
        }).join('') + '</div>';
      }).catch(function () {
        U.$('#apiCap').innerHTML = '<div class="empty"><b>能力矩阵不可用</b></div>';
      });
      U.$('#apiExp').innerHTML = '<div class="export-grid">' + [
        ['stations.csv', '/api/export/stations.csv', S.n + ' 站'],
        ['passengers.csv', '/api/export/passengers.csv', U.int(S.stats.totalPassengers) + ' 乘客'],
        ['timetable.csv', '/api/export/timetable.csv', U.int(S.stats.trainCount) + ' 车次'],
        ['series.csv', '/api/export/series.csv', (((S.ds.series || {}).ticks) || []).length + ' 刻'],
        ['train_records.csv', '/api/dataset/records.csv?kind=train_records', '列车运行记录'],
        ['station_flow.csv', '/api/dataset/records.csv?kind=station_flow', '车站客流']
      ].map(function (x) {
        return '<a class="export-btn" href="' + x[1] + '" download="' + x[0] + '">' +
          OR.icon('download') + '<span>' + U.esc(x[2]) + '</span><b>' + x[0] + '</b></a>';
      }).join('') + '</div>';
      fz('api-list', '接口目录', 'ENDPOINTS', function (el) { el.innerHTML = U.$('#apiList').innerHTML; });
      fz('api-sample', '实时响应', 'RESPONSE', function (el) { el.innerHTML = U.$('#apiSample').innerHTML; });
      fz('api-cap', '完整能力矩阵', 'CAPABILITY', function (el) { el.innerHTML = U.$('#apiCap').innerHTML; });
      fz('api-exp', '数据导出', 'EXPORT', function (el) { el.innerHTML = U.$('#apiExp').innerHTML; });
      return {};
    }
  };
  function postTemplate(p) {
    if (p === '/api/snapshots') return '{\n  "name": "方案 A · 基线",\n  "note": "上午高峰参数"\n}';
    if (p.indexOf('/api/engine/job') === 0) return '{\n  "simSeconds": 14500,\n  "headwayPlan": 200,\n  "trainActions": [\n    {"type":"stop","service":2012,"at":1200},\n    {"type":"add","referenceService":2012,"position":"after","newService":2104,"origin":23,"destination":1,"at":944}\n  ]\n}';
    if (p === '/api/opt/fitness') return '{\n  "simSeconds": 14500,\n  "weights": {"wait":1,"travel":0.2,"abandon":1}\n}';
    return '{}';
  }
})();
