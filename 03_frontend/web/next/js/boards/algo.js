/* ============================================================================
   boards/algo.js —— 算法：实验（适应度 + 强化学习）/ 数据集
   ========================================================================== */
(function () {
  'use strict';
  var OR = window.OR, U = OR.U, S, K;
  var B = OR.boardDefs.algo = {};

  function init() { S = OR.S; K = OR.ui; }
  function st2(id) { return String(id).padStart(2, '0'); }
  function stationName(id) {
    var arr = (S.ds && S.ds.config && S.ds.config.line && S.ds.config.line.stations) || [];
    for (var i = 0; i < arr.length; i++) if (+arr[i].id === +id) return arr[i].name || ('站 ' + st2(id));
    return '站 ' + st2(id);
  }
  function hist() {
    try { return JSON.parse(localStorage.getItem('orbit:fitness-history') || '[]'); } catch (e) { return []; }
  }
  function saveHist(list) {
    try { localStorage.setItem('orbit:fitness-history', JSON.stringify(list.slice(0, 20))); } catch (e) {}
  }

  /* ====================================================================== 实验 */
  B.experiment = {
    render: function (root) {
      init();
      var tab = localStorage.getItem('orbit:algo-tab') || 'fitness';
      var weights = { wait: 1, travel: 0.2, abandon: 1, overcrowd: 0 };
      var running = null;
      var rl = { spec: null, log: [], rewards: [], state: null };

      root.innerHTML =
        '<div class="page">' +
          '<div class="tabs" id="alTabs">' +
            '<button data-tab="fitness"' + (tab === 'fitness' ? ' class="on"' : '') + '>适应度评估</button>' +
            '<button data-tab="rl"' + (tab === 'rl' ? ' class="on"' : '') + '>强化学习环境</button>' +
          '</div>' +
          '<div class="row grow" id="alBody"></div>' +
        '</div>';

      function paint() {
        U.$('#alBody').innerHTML = tab === 'fitness' ? fitnessHTML() : rlHTML();
        if (tab === 'fitness') bindFitness(); else bindRl();
      }

      /* ---------- 适应度 ---------- */
      function fitnessHTML() {
        var h = hist();
        return '<section class="pane" style="flex:0 0 330px">' +
            '<header class="pane-h"><span class="k">FITNESS</span><h3>评估参数</h3></header>' +
            '<div class="pane-b page-scroll">' +
              '<div class="field" style="grid-template-columns:1fr 110px"><div class="field-l">候车权重 wait</div><input class="inp" type="number" step="0.1" id="alW1" value="' + weights.wait + '"></div>' +
              '<div class="field" style="grid-template-columns:1fr 110px"><div class="field-l">行程权重 travel</div><input class="inp" type="number" step="0.1" id="alW2" value="' + weights.travel + '"></div>' +
              '<div class="field" style="grid-template-columns:1fr 110px"><div class="field-l">弃乘权重 abandon</div><input class="inp" type="number" step="0.1" id="alW3" value="' + weights.abandon + '"></div>' +
              '<div class="field" style="grid-template-columns:1fr 110px"><div class="field-l">超载权重 overcrowd</div><input class="inp" type="number" step="0.1" id="alW4" value="' + weights.overcrowd + '"></div>' +
              '<div class="hint" style="margin-top:8px">适应度评估会真实重跑一次引擎（数秒），可随时取消。</div>' +
              '<div style="display:flex;gap:8px;margin-top:10px">' +
                '<button class="btn primary" id="alRun">运行评估</button>' +
                '<button class="btn ghost" id="alCancel" disabled>取消</button>' +
              '</div>' +
            '</div></section>' +
          '<section class="pane" style="flex:1 1 auto">' +
            '<header class="pane-h"><span class="k">RESULT</span><h3>结果</h3><div class="tools"><span class="hint" id="alMeta"></span></div></header>' +
            '<div class="pane-b page-scroll" id="alResult"></div>' +
          '</section>' +
          '<section class="pane" style="flex:0 0 300px">' +
            '<header class="pane-h"><span class="k">HISTORY</span><h3>历史（本次机器）</h3><div class="tools"><button class="btn sm" id="alClear">清空</button></div></header>' +
            '<div class="pane-b page-scroll" id="alHist"></div>' +
          '</section>';
      }

      function paintHist() {
        var h = hist(), host = U.$('#alHist');
        if (!host) return;
        if (!h.length) {
          OR.ui.state.render(host, { kind: 'empty', title: '暂无历史', sub: '每次评估会记在本机浏览器里（最多 20 条）。' });
          return;
        }
        host.innerHTML = '<div class="list">' + h.map(function (r, i) {
          return '<div class="list-i" data-hi="' + i + '"><span class="t">' + U.esc(r.atLabel || r.at) + ' · ' + U.esc(r.weightsLabel || '') + '</span>' +
            '<span class="r">' + (r.ok ? U.dec(r.fitness, 2) : '失败') + '</span></div>';
        }).join('') + '</div>';
      }

      function paintResult(j, meta) {
        var host = U.$('#alResult');
        var f = j && (j.fitness != null ? j.fitness : j.value != null ? j.value : (j.result && j.result.fitness));
        var parts = (j && (j.parts || j.breakdown || j.terms)) || null;
        host.innerHTML =
          '<div class="kpis" style="grid-template-columns:repeat(2,minmax(0,1fr));max-width:560px">' +
            K.kpi({ label: '适应度', prov: 'derived', value: f == null ? '—' : U.dec(f, 3), unit: '' }) +
            K.kpi({ label: '耗时', prov: 'raw', value: meta && meta.ms != null ? meta.ms : '—', unit: 'ms' }) +
          '</div>' +
          (parts ? '<div class="sec-title" style="margin-top:12px">分项</div><div class="kv">' + Object.keys(parts).map(function (k) {
            return '<span class="k">' + U.esc(k) + '</span><span class="v">' + U.dec(parts[k], 3) + '</span>';
          }).join('') + '</div>' : '') +
          '<div class="sec-title" style="margin-top:12px">原始响应</div>' +
          '<pre style="white-space:pre-wrap;font-size:11.5px;line-height:1.6;color:#b9cbd6;max-height:260px;overflow:auto">' + U.esc(JSON.stringify(j, null, 2)) + '</pre>';
      }

      function bindFitness() {
        paintHist();
        var btn = U.$('#alRun'), cancel = U.$('#alCancel');
        U.on(U.$('#alBody'), 'click', '#alRun', function () {
          var w = {
            wait: +U.$('#alW1').value || 0, travel: +U.$('#alW2').value || 0,
            abandon: +U.$('#alW3').value || 0, overcrowd: +U.$('#alW4').value || 0
          };
          weights = w;
          var t0 = Date.now();
          var ctl = window.AbortController ? new AbortController() : null;
          running = ctl;
          btn.disabled = true; cancel.disabled = !ctl;
          OR.ui.state.loading(U.$('#alResult'), '正在重跑引擎评估适应度…');
          fetch('/api/opt/fitness', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ simSeconds: S.maxT, weights: w }),
            signal: ctl ? ctl.signal : undefined
          }).then(function (r) { return r.json(); }).then(function (j) {
            var ms = Date.now() - t0;
            paintResult(j, { ms: ms });
            U.$('#alMeta').textContent = '引擎重跑完成 · ' + ms + ' ms';
            var f = j && (j.fitness != null ? j.fitness : j.value);
            var list = hist();
            list.unshift({
              at: new Date().toISOString(), atLabel: new Date().toLocaleTimeString('zh-CN', { hour12: false }),
              weightsLabel: 'w=' + [w.wait, w.travel, w.abandon, w.overcrowd].join('/'),
              weights: w, ok: j && j.ok !== false, fitness: f == null ? null : f
            });
            saveHist(list); paintHist();
          }).catch(function (e) {
            if (e && e.name === 'AbortError') {
              OR.ui.state.render(U.$('#alResult'), { kind: 'partial', title: '已取消', sub: '评估被中止，引擎进程可能仍在收尾。' });
            } else {
              OR.ui.state.render(U.$('#alResult'), { kind: 'error', title: '评估失败', sub: e.message });
            }
          }).finally(function () {
            running = null; btn.disabled = false; cancel.disabled = true;
          });
        });
        U.on(U.$('#alBody'), 'click', '#alCancel', function () { if (running) running.abort(); });
        U.on(U.$('#alBody'), 'click', '[data-hi]', function (e, el) {
          var r = hist()[+el.getAttribute('data-hi')];
          if (!r) return;
          if (r.weights) {
            U.$('#alW1').value = r.weights.wait; U.$('#alW2').value = r.weights.travel;
            U.$('#alW3').value = r.weights.abandon; U.$('#alW4').value = r.weights.overcrowd;
          }
          U.$('#alResult').innerHTML = '<div class="hint">历史记录：' + U.esc(r.atLabel || r.at) + ' · ' + U.esc(r.weightsLabel || '') + '</div>' +
            '<div class="kpis" style="grid-template-columns:repeat(2,minmax(0,1fr));max-width:560px;margin-top:10px">' +
            K.kpi({ label: '适应度', prov: 'derived', value: r.fitness == null ? '—' : U.dec(r.fitness, 3), unit: '' }) +
            K.kpi({ label: '状态', prov: 'raw', value: r.ok ? '成功' : '失败', unit: '' }) + '</div>' +
            '<div class="hint" style="margin-top:8px">已回填权重，可直接再次运行。</div>';
        });
        U.on(U.$('#alBody'), 'click', '#alClear', function () { saveHist([]); paintHist(); OR.toast('历史已清空', 'ok'); });
      }

      /* ---------- 强化学习 ---------- */
      function rlHTML() {
        return '<section class="pane" style="flex:0 0 340px">' +
            '<header class="pane-h"><span class="k">ENV</span><h3>Gym 环境</h3></header>' +
            '<div class="pane-b page-scroll">' +
              '<div class="hint" id="rlSpec">正在读取 /api/rl/gym/spec…</div>' +
              '<div class="field" style="grid-template-columns:1fr;margin-top:8px"><div class="field-l">动作</div>' +
                '<input class="inp" id="rlAction" placeholder="例如 {\"type\":\"hold\",\"trainID\":12}" style="width:100%"></div>' +
              '<div class="field" style="grid-template-columns:1fr;margin-top:4px"><div class="field-l">种子</div>' +
                '<input class="inp" id="rlSeed" type="number" value="0" style="width:100%"></div>' +
              '<div style="display:flex;gap:6px;flex-wrap:wrap;margin-top:10px">' +
                '<button class="btn sm" data-rl="reset">reset</button>' +
                '<button class="btn sm primary" data-rl="step">step</button>' +
                '<button class="btn sm" data-rl="render">render</button>' +
                '<button class="btn sm" data-rl="history">history</button>' +
              '</div>' +
              '<div class="hint" style="margin-top:8px">动作字段来自 spec；非法动作会被后端原样报错。</div>' +
            '</div></section>' +
          '<section class="pane" style="flex:1 1 auto">' +
            '<header class="pane-h"><span class="k">RUNTIME</span><h3>奖励与状态</h3></header>' +
            '<div class="pane-b page-scroll" id="rlOut"></div>' +
          '</section>';
      }

      function paintRl() {
        var out = U.$('#rlOut');
        if (!out) return;
        out.innerHTML = '<div class="sec-title">奖励曲线</div>' +
          (rl.rewards.length ? '<div style="height:120px;position:relative"><div id="rlChart" style="position:absolute;inset:0"></div></div>' : '<div class="hint">还没有 step 记录。</div>') +
          '<div class="sec-title" style="margin-top:10px">最近响应</div>' +
          '<pre style="white-space:pre-wrap;font-size:11.5px;line-height:1.6;color:#b9cbd6;max-height:300px;overflow:auto">' +
            U.esc(rl.log.length ? JSON.stringify(rl.log[rl.log.length - 1], null, 2) : '（未调用）') + '</pre>';
        if (rl.rewards.length && OR.charts.area) {
          OR.charts.area(U.$('#rlChart'), rl.rewards.map(function (_, i) { return String(i + 1); }),
            [{ name: 'reward', data: rl.rewards, color: '#3fd6a2' }], { interval: 0 });
        }
      }

      function bindRl() {
        OR.getJSON('/api/rl/gym/spec').then(function (j) {
          rl.spec = j;
          var el = U.$('#rlSpec');
          var acts = j && (j.action_space || j.actions || j.action);
          if (el) el.innerHTML = '<b>已连接 Gym 环境</b><br>' +
            'observation: ' + U.esc(JSON.stringify(j.observation_space || j.observation || '—')).slice(0, 120) + '<br>' +
            'action: ' + U.esc(JSON.stringify(acts || '—')).slice(0, 160);
          if (acts && acts.space && acts.space.length) {
            U.$('#rlAction').placeholder = '例如 ' + JSON.stringify(acts.space[0]);
          }
        }).catch(function (e) {
          var el = U.$('#rlSpec');
          if (el) el.innerHTML = '<span style="color:var(--warn)">spec 读取失败：' + U.esc(e.message) + '</span>';
        });
        paintRl();
        U.on(U.$('#alBody'), 'click', '[data-rl]', function (e, el) {
          var act = el.getAttribute('data-rl');
          var body = {};
          if (act === 'reset') body = { seed: +U.$('#rlSeed').value || 0 };
          if (act === 'step') {
            var raw = (U.$('#rlAction').value || '').trim();
            var a = null;
            if (raw) { try { a = JSON.parse(raw); } catch (err) { OR.toast('动作不是合法 JSON', 'err'); return; } }
            body = { action: a };
          }
          OR.postJSON('/api/rl/gym/' + act, body).then(function (j) {
            rl.log.push({ act: act, at: new Date().toISOString(), response: j });
            if (rl.log.length > 20) rl.log.shift();
            if (act === 'step' && j) {
              var r = j.reward != null ? j.reward : (j.r != null ? j.r : (j.rewards && j.rewards[j.rewards.length - 1]));
              if (r != null) rl.rewards.push(+r);
            }
            paintRl();
            OR.toast(act + ' 完成', 'ok');
          }).catch(function (err) {
            rl.log.push({ act: act, error: err.message });
            paintRl();
            OR.toast(act + ' 失败：' + err.message, 'err');
          });
        });
      }

      U.on(root, 'click', '#alTabs [data-tab]', function (e, el) {
        tab = el.getAttribute('data-tab');
        try { localStorage.setItem('orbit:algo-tab', tab); } catch (er) {}
        U.$$('#alTabs button').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-tab') === tab); });
        paint();
      });

      paint();
      return {};
    }
  };

  /* ====================================================================== 数据集 */
  B.dataset = {
    render: function (root) {
      init();
      var meta = (S.ds && S.ds.meta) || {};
      var stats = S.stats || {};
      var traces = (S.ds && S.ds.traceMeta) || {};
      var kinds = [
        { key: 'train_records', label: '列车运行记录', desc: '各站到发时刻、上下车人数、满载率', rows: stats.trainCount ? stats.trainCount + ' 列车' : '—' },
        { key: 'station_flow', label: '车站客流演化日志', desc: '分阶段到达率、候车人数、平均等待、滞留', rows: (S.stageCount || 0) + ' 阶段 × ' + S.n + ' 站' },
        { key: 'passengers', label: '乘客明细', desc: '逐乘客出发/到达/等待/行程', rows: U.int(stats.totalPassengers) + ' 人' },
        { key: 'timetable', label: '计划与实际时刻表', desc: 'plan / actual 逐站到发', rows: U.int(stats.trainCount) + ' 车次 × ' + S.n + ' 站' }
      ];

      root.innerHTML =
        '<div class="page">' +
          '<div class="kpis" style="grid-template-columns:repeat(4,minmax(0,1fr))">' +
            K.kpi({ label: '站点', prov: 'raw', value: meta.stationCount || S.n, unit: '站', sub: '要求 ≥20' }) +
            K.kpi({ label: '列车', prov: 'raw', value: meta.trainCount || stats.trainCount || 0, unit: '列', sub: '车次 ' + U.int(stats.trainCount || 0) }) +
            K.kpi({ label: '仿真时长', prov: 'raw', value: U.clock(meta.simSeconds || S.maxT), unit: '', sub: '粒度 ' + (meta.tickSeconds || 1) + ' s' }) +
            K.kpi({ label: '速度比', prov: 'derived', value: meta.wallTimeSec ? Math.round((meta.simSeconds || 0) / meta.wallTimeSec) : '—', unit: ':1', sub: '墙钟 ' + U.dec(meta.wallTimeSec || 0, 2) + ' s' }) +
          '</div>' +
          '<div class="row grow">' +
            '<section class="pane" style="flex:1 1 auto">' +
              '<header class="pane-h"><span class="k">DATASET</span><h3>可导出的数据</h3><div class="tools"><span class="hint">CSV 由后端直出</span></div></header>' +
              '<div class="pane-b page-scroll" id="dsKinds"></div>' +
            '</section>' +
            '<section class="pane" style="flex:0 0 420px">' +
              '<header class="pane-h"><span class="k">TRACE</span><h3>轨迹索引</h3></header>' +
              '<div class="pane-b flush" id="dsTrace"></div>' +
            '</section>' +
          '</div>' +
        '</div>';

      U.$('#dsKinds').innerHTML = '<div class="list">' + kinds.map(function (k) {
        return '<div class="pane" style="margin-bottom:8px"><div class="pane-b" style="padding:10px 12px;display:flex;align-items:center;gap:12px">' +
          '<div style="min-width:0"><div style="font-size:12.5px;color:var(--tx1)">' + U.esc(k.label) + '</div>' +
          '<div class="hint">' + U.esc(k.desc) + '</div><div class="mini">' + U.esc(k.rows) + '</div></div>' +
          '<div style="margin-left:auto;display:flex;gap:6px">' +
            '<a class="btn sm" href="/api/dataset/records.csv?kind=' + k.key + '" download>CSV</a>' +
            (k.key === 'passengers' ? '<a class="btn sm" href="/api/export/passengers.csv" download>全量</a>' : '') +
          '</div></div></div>';
      }).join('') + '</div>' +
      '<div class="banner warn" style="margin-top:6px"><span class="ic">⚠</span><div class="body">大模型微调所需的“结构化数据集”当前由上述 CSV 拼装；' +
      '尚未提供一次性打包接口（见方案 P2 依赖 D4）。</div></div>';

      var rows = Object.keys(traces).map(function (k) {
        var m = traces[k] || {};
        return {
          station: +k, name: stationName(k), start: m.startTick, end: m.endTick,
          passengers: m.passengerCount, peak: m.poolPeak, file: m.file
        };
      }).sort(function (a, b) { return a.station - b.station; });

      OR.ui.table.mount(U.$('#dsTrace'), [
        { key: 'station', label: '站', cls: 'num', fmt: function (r) { return st2(r.station); } },
        { key: 'name', label: '站名' },
        { key: 'window', label: '窗口', fmt: function (r) { return U.clock(r.start) + '–' + U.clock(r.end); } },
        { key: 'passengers', label: '乘客', cls: 'num' },
        { key: 'peak', label: '峰值', cls: 'num' }
      ], rows, {
        limit: 50,
        emptyTitle: '没有轨迹文件',
        emptySub: 'dataset.traceMeta 为空；需要在导出时指定 traceStations。',
        onRow: function (r) { OR.go('flow', 'station', { station: r.station }); }
      });

      OR.ui.exportCenter.register('轨迹索引', [
        { key: 'station', label: '站' }, { key: 'start', label: '起点' },
        { key: 'end', label: '终点' }, { key: 'passengers', label: '乘客' }, { key: 'peak', label: '峰值' }
      ], rows);

      return {};
    }
  };
})();
