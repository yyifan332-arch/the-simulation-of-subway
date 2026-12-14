/* ============================================================================
   boards/data.js —— 数据：管道（数据从哪来）/ 口径（凭什么信）
   ========================================================================== */
(function () {
  'use strict';
  var OR = window.OR, U = OR.U, S, K;
  var B = OR.boardDefs.data = {};

  function init() { S = OR.S; K = OR.ui; }
  function st2(id) { return String(id).padStart(2, '0'); }
  function stationName(id) {
    var arr = (S.ds && S.ds.config && S.ds.config.line && S.ds.config.line.stations) || [];
    for (var i = 0; i < arr.length; i++) if (+arr[i].id === +id) return arr[i].name || ('站 ' + st2(id));
    return '站 ' + st2(id);
  }

  /* ====================================================================== 管道 */
  B.pipeline = {
    render: function (root) {
      init();
      var meta = (S.ds && S.ds.meta) || {};
      var eng = S.engine || {};
      var files = [];
      var traceMeta = (S.ds && S.ds.traceMeta) || {};
      var nodes = [
        { id: 'demand', name: '需求表 CSV', sub: (S.run && S.run.passengerCount ? U.int(S.run.passengerCount) + ' 乘客请求' : '—'), ok: !!(meta.schedule || eng.profile) },
        { id: 'engine', name: '引擎 · ' + (meta.engine || '—'), sub: (meta.wallTimeSec ? '墙钟 ' + U.dec(meta.wallTimeSec, 2) + ' s · ' + Math.round((meta.simSeconds || 0) / (meta.wallTimeSec || 1)) + ':1' : '—'), ok: !!(meta.engineVersion) },
        { id: 'dataset', name: 'dataset.json', sub: (S.ds ? '1.3 MB 级 · ' + Object.keys(S.ds).length + ' 个键' : '—'), ok: !!S.ds },
        { id: 'analysis', name: '报告 / 冲突 / 轨迹', sub: (S.report ? '报告 ' + (S.report.sections || []).length + ' 节' : '无报告') + ' · 轨迹 ' + Object.keys(traceMeta).length + ' 站', ok: !!S.report },
        { id: 'front', name: '前端 · ORBIT', sub: (S.run && S.run.generatedAt) || '—', ok: !S.error }
      ];

      root.innerHTML =
        '<div class="page">' +
          '<div class="bar">' +
            '<span class="lbl">引擎</span><b>' + U.esc(meta.engineVersion || '—') + '</b>' +
            '<span class="lbl">数据集</span><b>' + U.esc(meta.generatedAt || '—') + '</b>' +
            '<span class="spacer"></span>' +
            '<button class="btn sm" id="plBuild">编译引擎</button>' +
            '<button class="btn sm" id="plRefresh">重新载入</button>' +
          '</div>' +
          '<div class="row" style="flex:0 0 128px">' +
            '<section class="pane" style="flex:1 1 auto"><div class="pane-b flush" style="position:relative"><div id="plChain" style="position:absolute;inset:0"></div></div></section>' +
          '</div>' +
          '<div class="row grow">' +
            '<section class="pane" style="flex:1 1 auto">' +
              '<header class="pane-h"><span class="k">FILES</span><h3>产物文件</h3>' +
                '<div class="tools"><input class="inp" id="plSearch" placeholder="搜索文件名" style="width:160px"><span class="hint" id="plCount"></span></div></header>' +
              '<div class="pane-b flush" id="plFiles"></div>' +
            '</section>' +
            '<section class="pane" style="flex:0 0 380px">' +
              '<header class="pane-h"><span class="k">TRACE</span><h3>轨迹索引</h3></header>' +
              '<div class="pane-b flush" id="plTrace"></div>' +
            '</section>' +
          '</div>' +
        '</div>';

      // 管线图
      var chain = U.$('#plChain');
      chain.innerHTML = '<div style="display:flex;align-items:center;height:100%;padding:0 12px;gap:0">' +
        nodes.map(function (n, i) {
          return '<div style="display:flex;align-items:center;gap:6px;min-width:0">' +
            '<div style="display:flex;flex-direction:column;gap:2px;min-width:0">' +
              '<div style="display:flex;align-items:center;gap:6px"><i style="width:7px;height:7px;border-radius:50%;background:' +
                (n.ok ? 'var(--ok)' : 'var(--warn)') + '"></i><b style="font-size:12.5px;color:var(--tx1);white-space:nowrap">' + U.esc(n.name) + '</b></div>' +
              '<span class="mini" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + U.esc(n.sub) + '</span>' +
            '</div>' +
            (i < nodes.length - 1 ? '<span style="color:var(--tx3);margin:0 10px">→</span>' : '') +
          '</div>';
        }).join('') + '</div>';

      // 文件
      function loadFiles() {
        OR.getJSON('/api/engine/artifacts').then(function (j) {
          files = (j && j.files) || [];
          paintFiles();
        }).catch(function () {
          OR.ui.state.render(U.$('#plFiles'), { kind: 'partial', title: '产物接口不可用', sub: 'GET /api/engine/artifacts 未返回数据。' });
        });
      }
      function paintFiles() {
        var q = (U.$('#plSearch') && U.$('#plSearch').value || '').trim().toLowerCase();
        var list = files.filter(function (f) { return !q || String(f.name || f.path || '').toLowerCase().indexOf(q) >= 0; });
        var host = U.$('#plFiles');
        U.$('#plCount').textContent = list.length + ' / ' + files.length + ' 个';
        if (!list.length) {
          OR.ui.state.render(host, { kind: 'empty', title: files.length ? '没有匹配的文件' : '暂无产物文件', sub: files.length ? '换个关键字试试。' : '运行一次作业后会写出 dataset.json 等文件。' });
          return;
        }
        OR.ui.table.mount(host, [
          { key: 'name', label: '文件', fmt: function (r) { return U.esc(r.name || r.path || ''); } },
          { key: 'size', label: '大小', cls: 'num', fmt: function (r) { return U.bytes(r.size || r.bytes || 0); } },
          { key: 'mtime', label: '修改时间', fmt: function (r) { return r.mtime ? new Date(r.mtime * 1000).toLocaleString('zh-CN', { hour12: false }) : '—'; } }
        ], list.map(function (f) {
          return { name: f.name || f.path || String(f), size: f.size || f.bytes || 0, mtime: f.mtime, raw: f };
        }), {
          limit: 30, onRow: function (r) {
            OR.getJSON('/api/engine/file?name=' + encodeURIComponent(r.name)).then(function (j) {
              OR.ui.drawer.open({
                title: r.name, sub: '文件预览',
                body: '<pre style="white-space:pre-wrap;font-size:11.5px;line-height:1.6;color:#b9cbd6">' + U.esc((j && j.text) || '（空）') + '</pre>'
              });
            }).catch(function (e) { OR.toast('读取失败：' + e.message, 'err'); });
          }
        });
      }
      loadFiles();

      // 轨迹
      var rows = Object.keys(traceMeta).map(function (k) {
        var m = traceMeta[k] || {};
        return { station: +k, name: stationName(k), start: m.startTick, end: m.endTick, passengers: m.passengerCount, peak: m.poolPeak, file: m.file };
      }).sort(function (a, b) { return a.station - b.station; });
      OR.ui.table.mount(U.$('#plTrace'), [
        { key: 'station', label: '站', cls: 'num', fmt: function (r) { return st2(r.station); } },
        { key: 'name', label: '站名' },
        { key: 'window', label: '窗口', fmt: function (r) { return U.clock(r.start) + '–' + U.clock(r.end); } },
        { key: 'passengers', label: '乘客', cls: 'num' }
      ], rows, {
        limit: 30,
        emptyTitle: '没有轨迹',
        onRow: function (r) { OR.go('flow', 'station', { station: r.station }); }
      });

      U.on(root, 'input', '#plSearch', function () { paintFiles(); });
      U.on(root, 'click', '#plRefresh', function () {
        OR.toast('正在重新载入…', 'warn');
        OR.Run.refresh().then(function () { OR.toast('已更新', 'ok'); OR.render(); });
      });
      U.on(root, 'click', '#plBuild', function () {
        if (!window.confirm('重新编译引擎约需数秒，期间不能启动新作业。继续？')) return;
        OR.postJSON('/api/engine/build', {}).then(function (j) {
          OR.toast(j && j.ok ? '引擎编译完成' : '编译失败：' + ((j && j.error) || '未知'), j && j.ok ? 'ok' : 'err');
        }).catch(function (e) { OR.toast('编译失败：' + e.message, 'err'); });
      });

      return {};
    }
  };

  /* ====================================================================== 口径 */
  var ENDPOINTS = [
    ['元信息', 'GET', '/api/health', '健康状态'],
    ['元信息', 'GET', '/api/capability', '能力矩阵'],
    ['元信息', 'GET', '/api/version', '资源版本'],
    ['数据', 'GET', '/api/dataset', '19 键数据集'],
    ['数据', 'GET', '/api/overview', '总览切片'],
    ['数据', 'GET', '/api/schedule', '需求表聚合'],
    ['数据', 'GET', '/api/stations', '车站列表'],
    ['数据', 'GET', '/api/trains', '列车列表'],
    ['数据', 'GET', '/api/timetable', '计划/实际时刻表'],
    ['数据', 'GET', '/api/records', '列车运行记录'],
    ['数据', 'GET', '/api/series', '时序序列'],
    ['数据', 'GET', '/api/trace', '轨迹索引'],
    ['数据', 'GET', '/api/trace/5', '单站轨迹'],
    ['分析', 'GET', '/api/conflicts', '约束校核'],
    ['分析', 'GET', '/api/conflicts/resolve', '疏解方案'],
    ['分析', 'GET', '/api/report', '统一报告'],
    ['分析', 'GET', '/api/report/export', '报告导出'],
    ['分析', 'GET', '/api/report/diff', '基线对比'],
    ['分析', 'GET', '/api/composition', '数据来源'],
    ['分析', 'GET', '/api/data-state', '字段可用性'],
    ['分析', 'GET', '/api/snapshots', '命名快照'],
    ['分析', 'POST', '/api/snapshots', '创建快照'],
    ['分析', 'POST', '/api/opt/fitness', '适应度评估'],
    ['引擎', 'GET', '/api/engine/info', '引擎信息'],
    ['引擎', 'GET', '/api/engine/artifacts', '产物清单'],
    ['引擎', 'GET', '/api/engine/file', '产物预览'],
    ['引擎', 'POST', '/api/engine/build', '编译引擎'],
    ['引擎', 'POST', '/api/engine/job/start', '启动作业'],
    ['引擎', 'GET', '/api/engine/job/status', '作业进度'],
    ['引擎', 'POST', '/api/engine/job/abort', '中止作业'],
    ['引擎', 'GET', '/api/engine/job/history', '作业历史'],
    ['调度', 'GET', '/api/control/state', '调控状态'],
    ['调度', 'POST', '/api/control/apply', '下发调控'],
    ['调度', 'GET', '/api/line/topology', '线路拓扑'],
    ['调度', 'POST', '/api/trainline/apply', '应用线路/时刻表'],
    ['算法', 'GET', '/api/rl/gym/spec', 'Gym 环境说明'],
    ['算法', 'POST', '/api/rl/gym/reset', '环境重置'],
    ['算法', 'POST', '/api/rl/gym/step', '环境步进'],
    ['算法', 'GET', '/api/rl/gym/history', '环境历史'],
    ['算法', 'POST', '/api/demand/generate', '生成客流'],
    ['导出', 'GET', '/api/export/stations.csv', '车站 CSV'],
    ['导出', 'GET', '/api/export/passengers.csv', '乘客 CSV'],
    ['导出', 'GET', '/api/export/timetable.csv', '时刻表 CSV'],
    ['导出', 'GET', '/api/export/series.csv', '时序 CSV'],
    ['导出', 'GET', '/api/dataset/records.csv', '运行记录 CSV']
  ];

  B.spec = {
    render: function (root) {
      init();
      var caps = S.capability || [];
      var states = (S.dataState && S.dataState.states) || {};

      root.innerHTML =
        '<div class="page">' +
          '<div class="row grow">' +
            '<section class="pane" style="flex:1 1 auto">' +
              '<header class="pane-h"><span class="k">API</span><h3>接口目录</h3><div class="tools"><span class="hint">点一行看真实响应</span></div></header>' +
              '<div class="pane-b flush page-scroll" id="spList"></div>' +
            '</section>' +
            '<section class="pane" style="flex:0 0 460px">' +
              '<header class="pane-h"><span class="k">RESPONSE</span><h3>实时响应</h3><div class="tools"><span class="hint" id="spPath">—</span></div></header>' +
              '<div class="pane-b page-scroll" id="spResp"><div class="hint">选择一个 GET 接口查看真实响应；POST 接口只给请求体模板，不会真的提交。</div></div>' +
            '</section>' +
          '</div>' +
          '<div class="row" style="flex:0 0 200px">' +
            '<section class="pane" style="flex:1.1 1 0"><header class="pane-h"><span class="k">CAPABILITY</span><h3>能力矩阵</h3></header><div class="pane-b page-scroll" id="spCaps"></div></section>' +
            '<section class="pane" style="flex:1 1 0"><header class="pane-h"><span class="k">FIELDS</span><h3>字段可用性</h3></header><div class="pane-b page-scroll" id="spStates"></div></section>' +
            '<section class="pane" style="flex:0 0 300px"><header class="pane-h"><span class="k">PROVENANCE</span><h3>七态口径</h3></header><div class="pane-b" id="spProv"></div></section>' +
          '</div>' +
        '</div>';

      // 目录
      var groups = {};
      ENDPOINTS.forEach(function (e) { (groups[e[0]] = groups[e[0]] || []).push(e); });
      U.$('#spList').innerHTML = Object.keys(groups).map(function (g) {
        return '<div style="padding:8px 12px 2px"><div class="sec-title">' + U.esc(g) + '</div>' +
          groups[g].map(function (e) {
            return '<div class="list-i" data-m="' + e[1] + '" data-p="' + e[2] + '">' +
              '<span class="badge ' + (e[1] === 'GET' ? 'accent' : 'partial') + '" style="margin-right:8px">' + e[1] + '</span>' +
              '<span class="t mono">' + U.esc(e[2]) + '</span><span class="r">' + U.esc(e[3]) + '</span></div>';
          }).join('') + '</div>';
      }).join('');

      U.on(root, 'click', '#spList [data-p]', function (e, el) {
        var m = el.getAttribute('data-m'), p = el.getAttribute('data-p');
        U.$('#spPath').textContent = m + ' ' + p;
        if (m !== 'GET') {
          U.$('#spResp').innerHTML = '<div class="hint">POST 接口不在这里直接提交，避免误改数据。请求体示例：</div>' +
            '<pre style="white-space:pre-wrap;font-size:11.5px;line-height:1.6;color:#b9cbd6;margin-top:8px">' +
            U.esc(JSON.stringify(m === 'POST' && p.indexOf('jobs') >= 0 ? { simSeconds: S.maxT } : p === '/api/opt/fitness' ? { simSeconds: S.maxT, weights: { wait: 1, travel: 0.2, abandon: 1 } } : p === '/api/snapshots' ? { name: '方案 A', note: '备注' } : {}, null, 2)) +
            '</pre>';
          return;
        }
        OR.ui.state.loading(U.$('#spResp'), 'GET ' + p);
        OR.getJSON(p).then(function (j) {
          var txt = JSON.stringify(j, null, 2);
          U.$('#spResp').innerHTML = '<div class="hint">HTTP 200 · ' + txt.length + ' 字节</div>' +
            '<pre style="white-space:pre-wrap;font-size:11.5px;line-height:1.6;color:#b9cbd6;margin-top:8px">' +
            U.esc(txt.length > 20000 ? txt.slice(0, 20000) + '\n…（截断）' : txt) + '</pre>';
        }).catch(function (err) {
          OR.ui.state.render(U.$('#spResp'), { kind: 'error', title: '请求失败', sub: err.message });
        });
      });

      // 能力矩阵
      var capHost = U.$('#spCaps');
      if (!caps.length) {
        OR.ui.state.render(capHost, { kind: 'partial', title: '能力矩阵不可用', sub: 'GET /api/capability 没有返回 capability 数组。' });
      } else {
        capHost.innerHTML = '<div class="list">' + caps.map(function (c) {
          var sup = String(c.support || '').toLowerCase();
          var lv = sup === 'full' ? 'ok' : sup === 'partial' ? 'partial' : 'na';
          var label = sup === 'full' ? '完整' : sup === 'partial' ? '部分' : '无';
          return '<div class="list-i" data-cap="' + U.esc(c.feature) + '"><span class="t">' + U.esc(c.feature) + '</span>' +
            '<span class="r">' + K.badge(lv, label) + '</span></div>';
        }).join('') + '</div>';
        U.on(capHost, 'click', '[data-cap]', function (e, el) {
          var f = el.getAttribute('data-cap');
          var c = caps.filter(function (x) { return x.feature === f; })[0] || {};
          OR.ui.drawer.open({
            title: f, sub: 'CAPABILITY',
            body: '<div class="kv"><span class="k">支持度</span><span class="v">' + U.esc(c.support || '—') + '</span>' +
              '<span class="k">证据</span><span class="v">' + U.esc(c.evidence || '—') + '</span></div>'
          });
        });
      }

      // 字段可用性
      var stHost = U.$('#spStates');
      var keys = Object.keys(states);
      if (!keys.length) {
        OR.ui.state.render(stHost, { kind: 'partial', title: '字段可用性不可用', sub: '' });
      } else {
        stHost.innerHTML = '<div class="kv">' + keys.map(function (k) {
          var v = states[k];
          var label = v === 'available' ? '有数据' : v === 'zero' ? '真实为零' : v === 'not_collected' ? '未采集' : v;
          return '<span class="k">' + U.esc(k) + '</span><span class="v">' + K.badge(v === 'available' ? 'ok' : v === 'zero' ? 'accent' : 'todo', label) + '</span>';
        }).join('') + '</div>';
      }

      // 七态
      U.$('#spProv').innerHTML = '<div class="list">' + Object.keys(OR.DATA_STATE).map(function (k) {
        var s = OR.DATA_STATE[k];
        return '<div class="list-i" title="' + U.esc(s.tip) + '"><span class="t">' + OR.prov(k) + '</span><span class="r">' + U.esc(s.tip) + '</span></div>';
      }).join('') + '</div>' +
      '<div class="hint" style="margin-top:8px">七态描述“数字是什么”；界面状态（空/加载/错/部分/离线/示意）描述“界面此刻怎么了”，两者正交。</div>';

      OR.ui.exportCenter.register('接口目录', [
        { key: 'g', label: '分组' }, { key: 'm', label: '方法' }, { key: 'p', label: '路径' }, { key: 'n', label: '说明' }
      ], ENDPOINTS.map(function (e) { return { g: e[0], m: e[1], p: e[2], n: e[3] }; }));

      return {};
    }
  };
})();
