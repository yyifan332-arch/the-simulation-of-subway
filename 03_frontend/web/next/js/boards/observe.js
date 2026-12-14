/* ============================================================================
   boards/observe.js —— 运行：总览 / 运行图 / 拥挤度
   ========================================================================== */
(function () {
  'use strict';
  var OR = window.OR, U = OR.U, S, K;
  var B = OR.boardDefs.observe = {};

  function init() { S = OR.S; K = OR.ui; }

  function st2(id) { return String(id).padStart(2, '0'); }
  function stationName(id) {
    var arr = (S.ds && S.ds.config && S.ds.config.line && S.ds.config.line.stations) || [];
    for (var i = 0; i < arr.length; i++) if (+arr[i].id === +id) return arr[i].name || ('站 ' + st2(id));
    return '站 ' + st2(id);
  }

  function devStats() {
    var pts = S.deviations || [];
    var abs = pts.map(function (p) { return Math.abs(p.d); }).sort(function (a, b) { return a - b; });
    var n = abs.length;
    var avg = n ? abs.reduce(function (s, v) { return s + v; }, 0) / n : 0;
    var p90 = n ? abs[Math.min(n - 1, Math.floor(n * 0.9))] : 0;
    var max = n ? abs[n - 1] : 0;
    var early = pts.filter(function (p) { return p.d < -2; }).length;
    var late = pts.filter(function (p) { return p.d > 10; }).length;
    var ontime = n - early - late;
    return { n: n, avg: avg, p90: p90, max: max, early: early, late: late, ontime: ontime, zero: n > 0 && max === 0 };
  }

  /* ====================================================================== 总览 */
  B.overview = {
    render: function (root) {
      init();
      var st = S.stats || {};
      var ds = devStats();
      var cons = OR.conflictGroups((S.conflicts && S.conflicts.items) || []);
      var cc = (S.conflicts && S.conflicts.counts) || {};
      var run = S.run || {};
      var stage = null;

      root.innerHTML =
        '<div class="page">' +
          '<div class="kpis">' +
            K.kpi({ label: '完成出站', prov: 'raw', value: U.int(st.totalDeparted), unit: '人', sub: U.pct(S.completion) + ' 完成率', spark: 'ovK1' }) +
            K.kpi({ label: '弃乘', prov: 'raw', value: U.int(st.totalAbandoned), unit: '人', sub: U.pct(S.abandonRate) + ' 弃乘率', cls: st.totalAbandoned ? 'warn' : '', spark: 'ovK2' }) +
            K.kpi({ label: '平均候车', prov: 'raw', value: U.dec(st.averageWaitTime, 1), unit: 's', sub: '未完成 ' + U.int(st.unfinished) + ' 人', spark: 'ovK3' }) +
            K.kpi({ label: '峰值载客', prov: 'raw', value: U.int(st.peakOnboard), unit: '人', sub: '负载 ' + U.pct(((S.peakTrain && S.peakTrain.lf) || 0) * 100, 0), spark: 'ovK4' }) +
            K.kpi({ label: '到站偏差', prov: 'derived', value: ds.zero ? '0' : U.dec(ds.avg, 1), unit: 's', sub: ds.zero ? '真实零值 · ' + ds.n + ' 样本' : 'P90 ' + U.dec(ds.p90, 1) + 's · 最大 ' + U.dec(ds.max, 0) + 's', cls: ds.zero ? '' : 'warn' }) +
          '</div>' +
          '<div class="row grow">' +
            '<section class="pane" style="flex:1 1 auto">' +
              '<header class="pane-h"><span class="k">OPERATING STAGE</span><h3>全线运营舞台</h3>' +
                '<div class="tools"><span class="hint" id="ovStats">—</span></div></header>' +
              '<div class="pane-b flush" style="position:relative"><div id="ovStage" style="position:absolute;inset:0"></div></div>' +
            '</section>' +
          '</div>' +
          '<div class="row" style="flex:0 0 168px">' +
            '<section class="pane" style="flex:1.15 1 0">' +
              '<header class="pane-h"><span class="k">PRESSURE</span><h3>站台压力热区</h3><div class="tools"><span class="hint">' + (S.stageCount || 0) + ' 阶段 × ' + S.n + ' 站</span></div></header>' +
              '<div class="pane-b flush" style="position:relative"><div id="ovHeat" style="position:absolute;inset:0"></div></div>' +
            '</section>' +
            '<section class="pane" style="flex:1 1 0">' +
              '<header class="pane-h"><span class="k">WAIT</span><h3>等待时长分布</h3></header>' +
              '<div class="pane-b flush" style="position:relative"><div id="ovWait" style="position:absolute;inset:0"></div></div>' +
            '</section>' +
            '<section class="pane" style="flex:0 0 318px">' +
              '<header class="pane-h"><span class="k">NEXT</span><h3>去看什么</h3></header>' +
              '<div class="pane-b">' +
                '<div class="list">' +
                  '<div class="list-i" data-act="go-timetable"><span class="t">运行图 · 计划与实际差多少</span><span class="r">' + (ds.zero ? '偏差 0' : '偏差 ' + U.dec(ds.avg, 0) + 's') + '</span></div>' +
                  '<div class="list-i" data-act="go-congestion"><span class="t">拥挤度 · 哪里挤到什么等级</span><span class="r">阈值 80%</span></div>' +
                  '<div class="list-i" data-act="go-station"><span class="t">车站 · 这个站此刻怎么了</span><span class="r">覆盖 ' + Object.keys((S.ds && S.ds.traceMeta) || {}).length + '/' + S.n + ' 站</span></div>' +
                  '<div class="list-i" data-act="go-jobs"><span class="t">作业 · 跑到哪了、产出什么</span><span class="r">' + (S.jobId ? '运行中 ' + S.jobId : '无作业') + '</span></div>' +
                '</div>' +
                '<div class="hint" style="margin-top:8px">当前运行 ' + U.esc(run.engineVersion || '—') + ' · 生成于 ' + U.esc(run.generatedAt || '—') + '</div>' +
              '</div>' +
            '</section>' +
          '</div>' +
        '</div>';

      // KPI 迷你图
      var cum = [], acc = 0;
      (S.stationStats || []).forEach(function (s) { acc += s.arrivals; cum.push(acc); });
      OR.charts.spark(U.$('#ovK1'), cum, { color: '#3fd6a2' });
      OR.charts.spark(U.$('#ovK2'), (S.waitHist || []).map(function (r) { return r.v; }), { color: '#ff7185' });
      OR.charts.spark(U.$('#ovK3'), (S.waitHist || []).map(function (r) { return r.v; }), { color: '#53d7f2' });
      OR.charts.spark(U.$('#ovK4'), (S.trains || []).map(function (t) { return t.peak || 0; }), { color: '#8f86ff' });

      // 运营舞台
      try {
        stage = OR.OpsStage.mount(U.$('#ovStage'), { mode: 'overview', defaultSide: 'summary', autoSelectHot: false });
      } catch (e) { OR.ui.state.render(U.$('#ovStage'), { kind: 'error', title: '舞台渲染失败', sub: e.message }); }

      // 站台压力热区（阶段 × 站）
      var heatRows = [];
      var stageSec = S.stageSec || 900;
      for (var ci = 0; ci < (S.stageCount || 0); ci++) {
        heatRows.push({
          label: U.clock(ci * stageSec).slice(0, 5),
          values: (S.stationStats || []).map(function (s) { return (s.stages[ci] && s.stages[ci].poolPeak) || 0; })
        });
      }
      OR.charts.heat(U.$('#ovHeat'), heatRows, {
        max: S.maxPool, xLabels: [1, Math.round(S.n * .25), Math.round(S.n * .5), Math.round(S.n * .75), S.n].map(function (v) { return 'S' + st2(v); }),
        tip: function (r, i, v) { return r.label + ' · 站 ' + st2(i + 1) + ' · 峰值 ' + v + ' 人'; }
      });
      U.on(root, 'click', '#ovHeat .heat-c', function (e, el) {
        OR.go('flow', 'station', { station: +el.getAttribute('data-heat-ci') + 1 });
      });

      OR.charts.hist(U.$('#ovWait'), S.waitHist || [], {
        interval: 3, color: '#53d7f2', unit: '人',
        label: function (k) { return Math.round(k / 60) + 'm'; }
      });

      U.on(root, 'click', '[data-act="go-timetable"]', function () { OR.go('observe', 'timetable'); });
      U.on(root, 'click', '[data-act="go-congestion"]', function () { OR.go('observe', 'congestion'); });
      U.on(root, 'click', '[data-act="go-station"]', function () { OR.go('flow', 'station'); });
      U.on(root, 'click', '[data-act="go-jobs"]', function () { OR.go('simulate', 'jobs'); });

      var off = OR.on('time:seek', function () {
        var el = U.$('#ovStats');
        if (el && OR.charts.ops) {
          var snap = OR.charts.ops.snapshot(S.t);
          el.textContent = S.n + ' 站 · ' + (snap.active || []).length + ' 列 · ' + snap.running + ' 运行 / ' + snap.dwell + ' 停 / ' + snap.turnback + ' 折';
        }
      });
      var el0 = U.$('#ovStats');
      if (el0 && OR.charts.ops) {
        var sn = OR.charts.ops.snapshot(S.t);
        el0.textContent = S.n + ' 站 · ' + (sn.active || []).length + ' 列 · ' + sn.running + ' 运行 / ' + sn.dwell + ' 停 / ' + sn.turnback + ' 折';
      }

      return {
        destroy: function () { if (stage && stage.destroy) stage.destroy(); if (off) OR.off('time:seek', off); }
      };
    }
  };

  /* ====================================================================== 运行图 */
  B.timetable = {
    render: function (root) {
      init();
      if (!S.trains || !S.trains.length) {
        OR.ui.state.render(root, { kind: 'empty', title: '没有列车数据', sub: '数据集未导出 trainRecords；请先在推演/场景里运行一次。', actions: [{ label: '去场景', primary: true, act: function () { OR.go('simulate', 'scenario'); } }] });
        return;
      }
      var ds = devStats();
      var withActual = (S.trains || []).filter(function (t) { return S.actualById[t.trainID]; });
      var sel = S.selTrain && S.actualById[S.selTrain] ? S.selTrain : null;
      var view = S.view || { t0: 0, t1: S.maxT };

      root.innerHTML =
        '<div class="page">' +
          '<div class="bar">' +
            '<span class="lbl">视窗</span><b id="tlWin" class="mono">—</b>' +
            '<div class="seg" id="tlZoom"><button data-zoom="out" title="缩小">−</button><button data-zoom="in" title="放大">+</button><button data-zoom="reset">复位</button></div>' +
            '<span class="lbl">图层</span>' +
            '<div class="seg" id="tlLayers">' +
              '<button data-layer="plan" class="on">计划</button><button data-layer="actual" class="on">实际</button>' +
              '<button data-layer="dev" class="on">偏差</button><button data-layer="heat" class="on">拥挤</button>' +
            '</div>' +
            '<span class="lbl">参考定员</span><input class="inp" id="tlCap" type="number" min="1" step="10" value="' + ((S.peakTrain && S.peakTrain.capacity) || 600) + '" style="width:78px">' +
            '<span class="lbl">列车</span><select class="sel" id="tlSel"><option value="">全部</option>' +
              withActual.slice(0, 300).map(function (t) { return '<option value="' + t.trainID + '">#' + t.trainID + ' · ' + (t.direction === 1 ? '上行' : '下行') + '</option>'; }).join('') +
            '</select>' +
            '<button class="btn sm" id="tlTable">数据表</button>' +
            '<span class="spacer"></span>' +
            '<span class="hint">滚轮缩放 · Shift+拖动框选 · 双击复位</span>' +
          '</div>' +
          '<div class="row grow">' +
            '<section class="pane" style="flex:1 1 auto">' +
              '<header class="pane-h"><span class="k">STRING DIAGRAM</span><h3>列车运行图 · 计划 × 实际</h3>' +
                '<div class="tools">' + K.legend() + '</div></header>' +
              '<div class="pane-b flush" style="position:relative;min-height:0"><div id="tlHost" style="position:absolute;inset:0"></div></div>' +
            '</section>' +
            '<section class="pane" style="flex:0 0 300px">' +
              '<header class="pane-h"><span class="k">TRAIN</span><h3>列车详情</h3></header>' +
              '<div class="pane-b" id="tlDetail"></div>' +
            '</section>' +
          '</div>' +
        '</div>';

      var chart = OR.charts2.stringline(U.$('#tlHost'), {
        selected: sel,
        view: view,
        refCapacity: +U.$('#tlCap').value || 0,
        onSelect: function (id) {
          S.selTrain = id;
          paintDetail(id);
          OR.Router.sync();
        },
        onView: function (t0, t1) {
          S.view = { t0: t0, t1: t1 };
          paintWin(t0, t1);
          OR.Router.sync();
        }
      });

      function paintWin(t0, t1) {
        var el = U.$('#tlWin');
        if (el) el.textContent = U.clock(t0) + ' – ' + U.clock(t1) + '（' + Math.round((t1 - t0) / 60) + ' 分钟）';
      }
      paintWin(view.t0, view.t1);

      function paintDetail(id) {
        var host = U.$('#tlDetail');
        if (!host) return;
        if (!id) {
          host.innerHTML = '<div class="hint">点一条运行线查看列车详情；也可在上方下拉框选择。</div>' +
            '<div class="sec-title">全线偏差</div>' +
            '<div class="kv">' +
              '<span class="k">样本</span><span class="v">' + ds.n + '</span>' +
              '<span class="k">平均 |偏差|</span><span class="v">' + U.dec(ds.avg, 1) + ' s</span>' +
              '<span class="k">P90</span><span class="v">' + U.dec(ds.p90, 1) + ' s</span>' +
              '<span class="k">最大</span><span class="v">' + U.dec(ds.max, 0) + ' s</span>' +
              '<span class="k">准点率</span><span class="v">' + (ds.n ? U.pct(ds.ontime / ds.n * 100, 1) : '—') + '</span>' +
              '<span class="k">早到 / 晚点</span><span class="v">' + ds.early + ' / ' + ds.late + '</span>' +
            '</div>' +
            (ds.zero ? '<div class="banner warn" style="margin-top:10px"><span class="ic">⚠</span><div class="body"><b>偏差全为 0（真实零值）</b><br>本次数据集到发扰动为 0，不是缺数据。要看到偏差，请在场景里把“到发扰动”设为 ±10 s 后重跑。</div></div>' : '');
          return;
        }
        var act = S.actualById[id], plan = S.planById[id], tr = null;
        (S.trains || []).forEach(function (t) { if (+t.trainID === +id) tr = t; });
        if (!act) { host.innerHTML = '<div class="hint">该列车没有实际轨迹</div>'; return; }
        var rows = act.stops.map(function (st, i) {
          var p = plan && plan.stops[i];
          return {
            station: st.station,
            plan: p ? p.arrive : null,
            actual: st.arrive,
            dev: p ? st.arrive - p.arrive : 0,
            onboard: st.onboard
          };
        });
        var dsum = rows.reduce(function (s, r) { return s + Math.abs(r.dev); }, 0) / Math.max(1, rows.length);
        host.innerHTML =
          '<div class="kv">' +
            '<span class="k">列车</span><span class="v">#' + id + ' · ' + ((tr && tr.direction === 1) ? '上行' : '下行') + '</span>' +
            '<span class="k">交路</span><span class="v">' + (tr && tr.short ? '短交路' : '全程') + '</span>' +
            '<span class="k">定员</span><span class="v">' + ((tr && tr.capacity) || 600) + '</span>' +
            '<span class="k">平均 |偏差|</span><span class="v">' + U.dec(dsum, 1) + ' s</span>' +
          '</div>' +
          '<div class="sec-title">到站明细</div>' +
          '<div class="tbl-wrap" style="max-height:calc(100% - 120px)"><table class="tbl"><thead><tr>' +
            '<th>站</th><th class="num">计划</th><th class="num">实际</th><th class="num">偏差</th><th class="num">载客</th>' +
          '</tr></thead><tbody>' + rows.map(function (r) {
            return '<tr><td>' + st2(r.station) + ' ' + U.esc(stationName(r.station)) + '</td>' +
              '<td class="num">' + U.clock(r.plan || 0) + '</td><td class="num">' + U.clock(r.actual || 0) + '</td>' +
              '<td class="num" style="color:' + OR.charts2.devColor(r.dev) + '">' + (r.dev > 0 ? '+' : '') + Math.round(r.dev) + 's</td>' +
              '<td class="num">' + (r.onboard == null ? '—' : r.onboard) + '</td></tr>';
          }).join('') + '</tbody></table></div>';
      }
      paintDetail(sel);

      // 工具条
      U.on(root, 'click', '#tlZoom [data-zoom]', function (e, el) {
        var v = chart.getView(), span = v.t1 - v.t0, mid = (v.t0 + v.t1) / 2;
        var mode = el.getAttribute('data-zoom');
        if (mode === 'reset') { chart.setView(0, S.maxT); S.view = { t0: 0, t1: S.maxT }; OR.Router.sync(); return; }
        var next = U.clamp(mode === 'in' ? span * 0.62 : span * 1.6, 60, S.maxT);
        var t0 = U.clamp(mid - next / 2, 0, S.maxT - next);
        chart.setView(Math.round(t0), Math.round(t0 + next));
        S.view = { t0: Math.round(t0), t1: Math.round(t0 + next) };
        paintWin(S.view.t0, S.view.t1);
        OR.Router.sync();
      });
      U.on(root, 'click', '#tlLayers [data-layer]', function (e, el) {
        el.classList.toggle('on');
        var o = {};
        o[el.getAttribute('data-layer')] = el.classList.contains('on');
        chart.setLayers(o);
        if (el.getAttribute('data-layer') === 'dev' && el.classList.contains('on') && ds.zero) {
          OR.toast('偏差图层已开，但本次数据偏差全为 0（真实零值）', 'warn');
        }
      });
      U.on(root, 'change', '#tlSel', function (e, el) {
        var id = el.value ? +el.value : null;
        S.selTrain = id;
        chart.setSelected(id);
        paintDetail(id);
        OR.Router.sync();
      });
      U.on(root, 'change', '#tlCap', function (e, el) { chart.setRefCap(+el.value || 0); });

      U.on(root, 'click', '#tlTable', function () {
        var cols = [
          { key: 'trainID', label: '列车', cls: 'num' },
          { key: 'station', label: '站', fmt: function (r) { return st2(r.station) + ' ' + stationName(r.station); } },
          { key: 'plan', label: '计划到', fmt: function (r) { return U.clock(r.plan || 0); } },
          { key: 'actual', label: '实际到', fmt: function (r) { return U.clock(r.actual || 0); } },
          { key: 'dev', label: '偏差(s)', cls: 'num', fmt: function (r) { return Math.round(r.dev); } },
          { key: 'onboard', label: '载客', cls: 'num' }
        ];
        var rows = allRows();
        OR.ui.drawer.open({
          title: '运行图数据表', sub: '已登记到导出中心',
          body: '<div id="tlTableBody" style="height:100%"></div>'
        });
        OR.ui.table.mount(U.$('#tlTableBody'), cols, rows, { limit: 500 });
        OR.ui.exportCenter.register('运行图事件', cols, rows);
      });

      function allRows() {
        var out = [];
        var planById = S.planById || {}, actualById = S.actualById || {};
        (S.trains || []).forEach(function (tr) {
          var a = actualById[tr.trainID], p = planById[tr.trainID];
          if (!a || !a.stops) return;
          a.stops.forEach(function (st, i) {
            var pp = p && p.stops[i];
            out.push({ trainID: tr.trainID, station: st.station, plan: pp ? pp.arrive : null, actual: st.arrive, dev: pp ? st.arrive - pp.arrive : 0, onboard: st.onboard });
          });
        });
        return out;
      }
      OR.ui.exportCenter.register('运行图事件', [
        { key: 'trainID', label: '列车' }, { key: 'station', label: '站' },
        { key: 'plan', label: '计划到' }, { key: 'actual', label: '实际到' }, { key: 'dev', label: '偏差' }
      ], allRows());

      return { destroy: function () { chart.destroy(); } };
    }
  };

  /* ====================================================================== 拥挤度 */
  B.congestion = {
    render: function (root) {
      init();
      var threshold = +(localStorage.getItem('orbit:crowd-threshold') || 0.8);
      var metric = localStorage.getItem('orbit:crowd-metric') || 'peak';
      root.innerHTML =
        '<div class="page">' +
          '<div class="bar">' +
            '<span class="lbl">指标</span><div class="seg" id="cgMetric">' +
              '<button data-metric="peak"' + (metric === 'peak' ? ' class="on"' : '') + '>峰值载客率</button>' +
              '<button data-metric="mean"' + (metric === 'mean' ? ' class="on"' : '') + '>均值载客率</button></div>' +
            '<span class="lbl">阈值</span><input type="range" id="cgThr" min="30" max="110" step="5" value="' + Math.round(threshold * 100) + '" style="width:130px">' +
            '<b id="cgThrV" class="mono">' + Math.round(threshold * 100) + '%</b>' +
            '<span class="spacer"></span>' + K.legend() +
          '</div>' +
          '<div class="row grow">' +
            '<section class="pane" style="flex:1 1 auto">' +
              '<header class="pane-h"><span class="k">CONGESTION</span><h3>区间 × 时段拥挤度</h3><div class="tools"><span class="hint">点击格子跳到该时刻</span></div></header>' +
              '<div class="pane-b flush" style="position:relative"><div id="cgHost" style="position:absolute;inset:0"></div></div>' +
            '</section>' +
            '<section class="pane" style="flex:0 0 330px">' +
              '<header class="pane-h"><span class="k">TOP</span><h3>超阈值区间</h3></header>' +
              '<div class="pane-b" id="cgRank"></div>' +
            '</section>' +
          '</div>' +
          '<div class="row" style="flex:0 0 170px">' +
            '<section class="pane" style="flex:1 1 0"><header class="pane-h"><span class="k">TREND</span><h3>全线平均载客率</h3></header><div class="pane-b flush" style="position:relative"><div id="cgCurve" style="position:absolute;inset:0"></div></div></section>' +
            '<section class="pane" style="flex:1 1 0"><header class="pane-h"><span class="k">STATION</span><h3>站台候车峰值 TOP8</h3></header><div class="pane-b flush" style="position:relative"><div id="cgStation" style="position:absolute;inset:0"></div></div></section>' +
          '</div>' +
        '</div>';

      var chart = OR.charts2.congestion(U.$('#cgHost'), {
        threshold: threshold, metric: metric,
        onPick: function (p) {
          OR.Time.seek(Math.min(S.maxT, p.t + 60), { pause: true, sync: true });
          OR.toast('已定位到 T+' + U.clock(p.t) + ' · 区间 ' + st2(p.seg + 1) + '–' + st2(p.seg + 2) + '，载客率 ' + Math.round(p.value * 100) + '%', 'ok');
        }
      });

      function paintRank() {
        var host = U.$('#cgRank');
        var list = chart.ranking(12);
        if (!list.length) { OR.ui.state.render(host, { kind: 'empty', title: '没有拥挤数据', sub: '当前数据集没有可用的载客记录。' }); return; }
        host.innerHTML = '<div class="hint" style="margin-bottom:6px">按峰值排序；白框为 ≥ 阈值。点一行跳到该时刻。</div>' +
          '<div class="rank">' + list.map(function (r, i) {
            var lv = OR.charts2.crowdLevel(r.value);
            return K.rankRow({
              key: r.seg + ':' + r.t, no: i + 1,
              name: st2(r.seg + 1) + '–' + st2(r.seg + 2) + ' · ' + U.clock(r.t).slice(0, 5),
              value: Math.round(r.value * 100) + '%',
              level: lv + 1,
              badge: K.badge(r.value >= threshold ? (lv >= 3 ? 'todo' : 'partial') : 'na', OR.charts2.crowdName(r.value))
            });
          }).join('') + '</div>' +
          (list[0].value < threshold ? '<div class="hint" style="margin-top:8px">当前最高 ' + Math.round(list[0].value * 100) + '%，没有超阈值项。</div>' : '');
      }
      paintRank();

      U.on(root, 'click', '#cgRank .rank-i', function (e, el) {
        var key = el.getAttribute('data-rank').split(':');
        OR.Time.seek(Math.min(S.maxT, +key[1] + 60), { pause: true, sync: true });
      });

      U.on(root, 'input', '#cgThr', function (e, el) {
        threshold = (+el.value) / 100;
        U.$('#cgThrV').textContent = el.value + '%';
        chart.setThreshold(threshold);
        paintRank();
        try { localStorage.setItem('orbit:crowd-threshold', threshold); } catch (e2) {}
      });
      U.on(root, 'click', '#cgMetric [data-metric]', function (e, el) {
        metric = el.getAttribute('data-metric');
        U.$$('#cgMetric button').forEach(function (b) { b.classList.toggle('on', b === el); });
        chart.setMetric(metric);
        paintRank();
        try { localStorage.setItem('orbit:crowd-metric', metric); } catch (e2) {}
      });

      // 全线平均载客率曲线
      var series = (S.ds && S.ds.series && S.ds.series.data) || {};
      if (S.trains && S.trains.length) {
        var bucket = 300, buckets = Math.ceil(S.maxT / bucket), sums = new Array(buckets).fill(0), cnts = new Array(buckets).fill(0);
        (S.trains || []).forEach(function (tr) {
          var a = { stops: tr.stops };
          if (!a.stops || !a.stops.length) return;
          for (var i = 0; i < a.stops.length - 1; i++) {
            var s0 = a.stops[i], s1 = a.stops[i + 1];
            var from = s0.depart != null ? s0.depart : s0.arrive, to = s1.arrive;
            if (!(from < to)) continue;
            var rate = s0.loadFactor != null ? s0.loadFactor : (s0.onboard || 0) / (tr.capacity || 600);
            var b0 = Math.floor(from / bucket), b1 = Math.min(buckets - 1, Math.floor(to / bucket));
            for (var b = b0; b <= b1; b++) { sums[b] += rate; cnts[b]++; }
          }
        });
        var pts = [];
        for (var b = 0; b < buckets; b++) if (cnts[b]) pts.push({ x: b * bucket, y: sums[b] / cnts[b] });
        OR.charts.area(U.$('#cgCurve'), pts.map(function (p) { return U.clock(p.x).slice(0, 5); }),
          [{ name: '平均载客率(%)', data: pts.map(function (p) { return Math.round(p.y * 100); }), color: '#53d7f2' }],
          { interval: 2, tipTitle: function (v) { return 'T+' + v; } });
      } else {
        OR.ui.state.render(U.$('#cgCurve'), { kind: 'empty', title: '无载客数据', sub: '' });
      }

      // 站台候车峰值 TOP8
      var tops = (S.stationStats || []).slice().sort(function (a, b) { return b.peak - a.peak; }).slice(0, 8).map(function (s) {
        return { id: s.id, name: st2(s.id), value: s.peak, label: st2(s.id) + ' ' + stationName(s.id) };
      });
      var sHost = U.$('#cgStation');
      sHost.innerHTML = '<div class="rank" style="padding:4px 2px">' + tops.map(function (t) {
        return '<div class="list-i" data-station="' + t.id + '"><span class="t">' + U.esc(t.label) + '</span><span class="r">' + t.value + ' 人</span></div>';
      }).join('') + '</div>';
      U.on(sHost, 'click', '[data-station]', function (e, el) { OR.go('flow', 'station', { station: +el.getAttribute('data-station') }); });

      return { destroy: function () { chart.destroy(); } };
    }
  };
})();
