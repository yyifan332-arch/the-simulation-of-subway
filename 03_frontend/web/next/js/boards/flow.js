/* ============================================================================
   boards/flow.js —— 客流：需求 / 车站（节点 + 微观双模）
   ========================================================================== */
(function () {
  'use strict';
  var OR = window.OR, U = OR.U, S, K;
  var B = OR.boardDefs.flow = {};

  function init() { S = OR.S; K = OR.ui; }
  function st2(id) { return String(id).padStart(2, '0'); }
  function stationName(id) {
    var arr = (S.ds && S.ds.config && S.ds.config.line && S.ds.config.line.stations) || [];
    for (var i = 0; i < arr.length; i++) if (+arr[i].id === +id) return arr[i].name || ('站 ' + st2(id));
    return '站 ' + st2(id);
  }
  function stageSeries(metric) {
    var out = [];
    for (var i = 0; i < (S.stageCount || 0); i++) {
      var sum = 0;
      (S.stationStats || []).forEach(function (s) { sum += (s.stages[i] && s.stages[i][metric]) || 0; });
      out.push(sum);
    }
    return out;
  }
  function stageTimes() {
    var out = [];
    for (var i = 0; i < (S.stageCount || 0); i++) out.push(U.clock(i * (S.stageSec || 900)).slice(0, 5));
    return out;
  }

  /* ====================================================================== 需求 */
  B.demand = {
    render: function (root) {
      init();
      if (!S.schedule) {
        root.innerHTML = '<div class="page"><div class="pane" style="flex:1"><div class="pane-b" id="demLoading"></div></div></div>';
        OR.ui.state.loading(U.$('#demLoading'), '正在读取需求表与 OD 聚合…');
        OR.Run.loadSchedule().then(function () { if (OR.S.board === 'flow' && OR.S.lens === 'demand') OR.render(); });
        return;
      }
      var total = (S.stats && S.stats.totalPassengers) || 1;
      var parts = [
        { name: '已离站', value: (S.byStatus && S.byStatus['9']) || S.stats.totalDeparted || 0, color: '#3fd6a2' },
        { name: '列车中', value: (S.byStatus && S.byStatus['5']) || Math.max(0, total - (S.stats.totalDeparted || 0) - (S.stats.totalAbandoned || 0)), color: '#53d7f2' },
        { name: '弃乘', value: (S.byStatus && S.byStatus['10']) || S.stats.totalAbandoned || 0, color: '#ff7185' }
      ];
      var rank = (S.stationStats || []).slice().sort(function (a, b) { return b.arrivals - a.arrivals; }).slice(0, 8);

      root.innerHTML =
        '<div class="page">' +
          '<div class="row grow">' +
            '<section class="pane" style="flex:1 1 auto">' +
              '<header class="pane-h"><span class="k">ORIGIN–DESTINATION</span><h3>OD 弧流 · 起点 → 终点</h3>' +
                '<div class="tools"><span class="hint">需求表口径，不是实际走行路径</span></div></header>' +
              '<div class="pane-b flush" style="position:relative"><div id="demOd" style="position:absolute;inset:0;display:flex"></div></div>' +
            '</section>' +
            '<section class="pane" style="flex:0 0 320px">' +
              '<header class="pane-h"><span class="k">COMPOSITION</span><h3>出行阶段构成</h3></header>' +
              '<div class="pane-b" id="demComp"></div>' +
            '</section>' +
          '</div>' +
          '<div class="row" style="flex:0 0 210px">' +
            '<section class="pane" style="flex:1 1 0"><header class="pane-h"><span class="k">RHYTHM</span><h3>到站与上车节律</h3></header><div class="pane-b flush" style="position:relative"><div id="demTime" style="position:absolute;inset:0"></div></div></section>' +
            '<section class="pane" style="flex:1 1 0"><header class="pane-h"><span class="k">DISTRIBUTION</span><h3>等待 / 行程分布</h3></header><div class="pane-b flush" style="position:relative"><div id="demDist" style="position:absolute;inset:0"></div></div></section>' +
            '<section class="pane" style="flex:0 0 300px"><header class="pane-h"><span class="k">RANK</span><h3>站点到达量 TOP8</h3></header><div class="pane-b" id="demRank"></div></section>' +
          '</div>' +
        '</div>';

      odMatrix(U.$('#demOd'));

      // 构成
      var maxV = Math.max.apply(null, parts.map(function (p) { return p.value; }).concat([1]));
      U.$('#demComp').innerHTML =
        '<div class="hint">总乘客 ' + U.int(total) + ' 人 · 完成率 ' + U.pct(S.completion, 1) + ' · 弃乘率 ' + U.pct(S.abandonRate, 1) + '</div>' +
        '<div class="sec-title">阶段</div>' +
        parts.map(function (p) {
          return '<div style="margin-bottom:10px">' +
            '<div style="display:flex;justify-content:space-between;font-size:12px;color:var(--tx2)"><span>' + p.name +
              '</span><b style="color:var(--tx1)">' + U.int(p.value) + ' 人 <em style="font-style:normal;color:var(--tx3)">' + U.pct(p.value / total * 100, 1) + '</em></b></div>' +
            '<div style="height:6px;border-radius:3px;background:rgba(255,255,255,.05);margin-top:4px"><i style="display:block;height:100%;border-radius:3px;width:' +
              Math.round(p.value / maxV * 100) + '%;background:' + p.color + '"></i></div></div>';
        }).join('') +
        '<div class="hint" style="margin-top:10px">"列车中"由总乘客减出站与弃乘推导，属于前端推导值。</div>';

      // 节律
      OR.charts.area(U.$('#demTime'), stageTimes(), [
        { name: '到达', data: stageSeries('arrivals'), color: '#8f86ff' },
        { name: '上车', data: stageSeries('boardings'), color: '#53d7f2' },
        { name: '下车', data: stageSeries('alightings'), color: '#f5b65f' }
      ], { legend: true, interval: 1 });

      // 双分布
      var dh = U.$('#demDist');
      dh.innerHTML = '<div style="position:absolute;inset:0;display:flex;flex-direction:column">' +
        '<div style="flex:1;position:relative"><div id="demW" style="position:absolute;inset:0"></div></div>' +
        '<div style="flex:1;position:relative;border-top:1px solid var(--line-3)"><div id="demT" style="position:absolute;inset:0"></div></div></div>';
      OR.charts.hist(U.$('#demW'), S.waitHist || [], { interval: 4, color: '#53d7f2', label: function (k) { return Math.round(k / 60) + 'm'; } });
      OR.charts.hist(U.$('#demT'), S.travelHist || [], { interval: 4, color: '#8f86ff', label: function (k) { return Math.round(k / 60) + 'm'; } });

      // 排行
      var host = U.$('#demRank');
      host.innerHTML = '<div class="rank">' + rank.map(function (s, i) {
        return '<div class="list-i" data-station="' + s.id + '"><span class="t">' + st2(s.id) + ' ' + U.esc(stationName(s.id)) +
          '</span><span class="r">' + U.int(s.arrivals) + ' 到达</span></div>';
      }).join('') + '</div>';
      U.on(host, 'click', '[data-station]', function (e, el) { OR.go('flow', 'station', { station: +el.getAttribute('data-station') }); });

      OR.ui.exportCenter.register('需求表摘要', [
        { key: 'station', label: '站' }, { key: 'arrivals', label: '累计到达' },
        { key: 'boardings', label: '上车' }, { key: 'peak', label: '在场峰值' }
      ], (S.stationStats || []).map(function (s) { return { station: st2(s.id), arrivals: s.arrivals, boardings: s.boardings, peak: s.peak }; }));

      return {};
    }
  };

  function odMatrix(host) {
    var mat = S.od;
    if (!host) return;
    if (!mat || !mat.length || !window.d3) {
      OR.ui.state.render(host, { kind: 'empty', title: 'OD 矩阵不可用', sub: '需求表没有 odMatrix 聚合，或 d3 未加载。' });
      return;
    }
    var n = mat.length, max = 0;
    var cells = [];
    mat.forEach(function (row, y) {
      row.forEach(function (v, x) { if (v) { cells.push({ x: x, y: y, v: v }); if (v > max) max = v; } });
    });
    var top = cells.slice().sort(function (a, b) { return b.v - a.v; }).slice(0, 8);
    host.innerHTML = '<div style="flex:1 1 auto;min-width:0;position:relative" id="odCanvas"></div>' +
      '<div style="flex:0 0 230px;border-left:1px solid var(--line-3);padding:8px 10px;overflow:auto">' +
        '<div class="sec-title">最大通道</div>' +
        top.map(function (d, i) {
          return '<div class="list-i" data-from="' + (d.x + 1) + '" data-to="' + (d.y + 1) + '" data-value="' + d.v + '">' +
            '<span class="t">' + String(i + 1).padStart(2, '0') + ' · ' + (d.x + 1) + ' → ' + (d.y + 1) + '</span>' +
            '<span class="r">' + U.int(d.v) + '</span></div>';
        }).join('') +
      '</div>';

    var canvas = U.$('#odCanvas', host);
    var w = canvas.clientWidth || 560, h = canvas.clientHeight || 380;
    var side = Math.max(40, Math.min(w - 24, h - 30));
    var cell = side / n;
    var svg = d3.select(canvas).append('svg')
      .attr('viewBox', '0 0 ' + (side + 34) + ' ' + (side + 28))
      .attr('preserveAspectRatio', 'xMidYMid meet')
      .attr('style', 'width:100%;height:100%');
    var g = svg.append('g').attr('transform', 'translate(26,4)');
    g.selectAll('rect').data(cells).enter().append('rect')
      .attr('x', function (d) { return d.x * cell; })
      .attr('y', function (d) { return d.y * cell; })
      .attr('width', Math.max(1, cell - 0.6))
      .attr('height', Math.max(1, cell - 0.6))
      .attr('fill', function (d) { return U.heat(d.v, max); })
      .on('click', function (event, d) {
        OR.toast('站 ' + (d.x + 1) + ' → 站 ' + (d.y + 1) + ' · ' + U.int(d.v) + ' 人（需求表口径）', 'ok');
      })
      .append('title').text(function (d) { return '站 ' + (d.x + 1) + ' → 站 ' + (d.y + 1) + ' · ' + U.int(d.v) + ' 人'; });
    var step = Math.max(1, Math.ceil(n / 12));
    for (var i = 0; i < n; i += step) {
      g.append('text').attr('x', i * cell + cell / 2).attr('y', side + 13).attr('text-anchor', 'middle')
        .attr('fill', 'rgba(154,175,189,.7)').attr('font-size', 9).text(i + 1);
      g.append('text').attr('x', -5).attr('y', i * cell + cell * 0.7).attr('text-anchor', 'end')
        .attr('fill', 'rgba(154,175,189,.7)').attr('font-size', 9).text(i + 1);
    }
    svg.append('text').attr('x', 26 + side / 2).attr('y', side + 25).attr('text-anchor', 'middle')
      .attr('fill', 'rgba(97,119,135,.9)').attr('font-size', 10).text('终点站 →');
  }

  /* 兼容旧图表的站点点选回调（原 StationAnim.open）：跳到车站视图并定位 */
  OR.StationAnim = { open: function (id) { OR.go('flow', 'station', { station: +id }); } };

  /* ====================================================================== 车站 */
  B.station = {
    render: function (root) {
      init();
      var station = +S.traceStation || +(S.ds && S.ds.traceMeta ? Object.keys(S.ds.traceMeta)[0] : 1) || 1;
      var mode = localStorage.getItem('orbit:station-mode') || 'node';
      var cap = +(localStorage.getItem('orbit:station-safe-capacity') || 270);
      var chart = null;

      var chips = [];
      for (var i = 1; i <= S.n; i++) {
        chips.push({ id: i, label: st2(i), has: OR.charts2.hasTrace(i), title: st2(i) + ' ' + stationName(i) + (OR.charts2.hasTrace(i) ? ' · 有轨迹' : ' · 仅聚合') });
      }

      root.innerHTML =
        '<div class="page">' +
          '<div class="bar">' +
            '<span class="lbl">站点</span><div id="stChips" style="flex:1;min-width:0">' + K.chips(chips, station, 'station') + '</div>' +
          '</div>' +
          '<div class="bar">' +
            '<span class="lbl">模式</span><div class="seg" id="stMode">' +
              '<button data-mode="node"' + (mode === 'node' ? ' class="on"' : '') + '>节点 · 聚合</button>' +
              '<button data-mode="micro"' + (mode === 'micro' ? ' class="on"' : '') + '>微观 · 逐人</button></div>' +
            '<span class="lbl">安全容量</span><input class="inp" id="stCap" type="number" min="1" step="10" value="' + cap + '" style="width:80px">' +
            '<span class="hint" id="stCover"></span>' +
            '<span class="spacer"></span>' +
            '<button class="btn sm" id="stToTimetable">在运行图上看</button>' +
            '<button class="btn sm" id="stToMoment">时刻检视</button>' +
          '</div>' +
          '<div class="row grow">' +
            '<section class="pane" style="flex:1 1 auto">' +
              '<header class="pane-h"><span class="k">STATION</span><h3 id="stTitle">车站</h3><div class="tools" id="stBadges"></div></header>' +
              '<div class="pane-b flush" style="position:relative"><div id="stHost" style="position:absolute;inset:0"></div></div>' +
            '</section>' +
            '<section class="pane" style="flex:0 0 310px">' +
              '<header class="pane-h"><span class="k">LIVE</span><h3>实时读数</h3></header>' +
              '<div class="pane-b" id="stLive"></div>' +
            '</section>' +
          '</div>' +
          '<div class="row" style="flex:0 0 180px">' +
            '<section class="pane" style="flex:1.4 1 0"><header class="pane-h"><span class="k">POOL</span><h3>在场 / 候车曲线</h3></header><div class="pane-b flush" style="position:relative"><div id="stPool" style="position:absolute;inset:0"></div></div></section>' +
            '<section class="pane" style="flex:1 1 0"><header class="pane-h"><span class="k">DOOR</span><h3>门洞时序</h3></header><div class="pane-b flush" style="position:relative"><div id="stDoor" style="position:absolute;inset:0"></div></div></section>' +
          '</div>' +
        '</div>';

      function seriesRows(key) {
        var d = (S.ds && S.ds.series && S.ds.series.data) || {};
        return d[key] || [];
      }
      function valAt(key, t) {
        var rows = seriesRows(key), step = (S.ds && S.ds.series && S.ds.series.step) || 10;
        var row = rows[station - 1];
        if (!row) return null;
        var i = U.clamp(Math.round(t / step), 0, row.length - 1);
        var v = row[i];
        return v == null ? null : v;
      }

      function paintLive() {
        var host = U.$('#stLive');
        var pool = valAt('pool', S.t), wait = valAt('waiting', S.t), door = valAt('doorOpen', S.t);
        var waitRow = seriesRows('waiting')[station - 1] || [];
        var missing = !waitRow.some(function (v) { return v != null && v !== 0; });
        var stat = (S.stationStats || [])[station - 1] || {};
        var peakStage = (stat.stages || []).reduce(function (m, x) { return Math.max(m, x.poolPeak || 0); }, 0);
        host.innerHTML =
          '<div class="kv">' +
            '<span class="k">在场</span><span class="v">' + (pool == null ? '—' : pool) + '</span>' +
            '<span class="k">候车</span><span class="v">' + (missing ? '未采集' : (wait == null ? '—' : wait)) + '</span>' +
            '<span class="k">车门</span><span class="v">' + (door == null ? '未采集' : door ? '开启' : '关闭') + '</span>' +
            '<span class="k">阶段峰值</span><span class="v">' + (peakStage || stat.peak || 0) + ' 人</span>' +
            '<span class="k">累计到达</span><span class="v">' + U.int(stat.arrivals || 0) + '</span>' +
            '<span class="k">累计上车</span><span class="v">' + U.int(stat.boardings || 0) + '</span>' +
            '<span class="k">平均候车</span><span class="v">' + U.dec(stat.avgWait || 0, 1) + ' s</span>' +
            '<span class="k">轨迹窗口</span><span class="v">' + (OR.charts2.hasTrace(station) ? (function () {
              var m = S.ds.traceMeta[station] || {};
              return U.clock(m.startTick || 0) + '–' + U.clock(m.endTick || 0);
            })() : '无') + '</span>' +
          '</div>' +
          '<div class="sec-title">口径</div>' +
          '<div class="hint">在场/候车来自 series 的 10 s 采样（' + (S.ds.series && S.ds.series.step || 10) + ' s）；峰值阶段由 stationFlow 聚合。' +
          '逐人轨迹只覆盖有轨迹的站，节点模式覆盖全部 ' + S.n + ' 站。</div>' +
          (missing ? '<div class="banner warn" style="margin-top:8px"><span class="ic">⚠</span><div class="body">waiting 字段全为 0，按"未采集"显示，不当作真实零。</div></div>' : '');
      }

      function paintPoolCurve() {
        var rows = seriesRows('pool'), wait = seriesRows('waiting');
        var step = (S.ds && S.ds.series && S.ds.series.step) || 10;
        var poolRow = rows[station - 1] || [];
        var waitRow = wait[station - 1] || [];
        if (!poolRow.length) {
          OR.ui.state.render(U.$('#stPool'), { kind: 'empty', title: '该站没有时序数据', sub: '' });
          return;
        }
        var sample = Math.max(1, Math.round(poolRow.length / 240));
        var x = [], a = [], b = [];
        for (var i = 0; i < poolRow.length; i += sample) {
          x.push(U.clock(i * step).slice(0, 5));
          a.push(poolRow[i] || 0);
          b.push(waitRow[i] || 0);
        }
        OR.charts.area(U.$('#stPool'), x, [
          { name: '在场', data: a, color: '#53d7f2' },
          { name: '候车', data: b, color: '#8f86ff' }
        ], { legend: true, interval: Math.max(1, Math.round(x.length / 8)) });
      }

      function paintDoor() {
        var rows = seriesRows('doorOpen'), step = (S.ds && S.ds.series && S.ds.series.step) || 10;
        var row = rows[station - 1] || [];
        var host = U.$('#stDoor');
        if (!row.length) { OR.ui.state.render(host, { kind: 'empty', title: '门洞未采集', sub: '' }); return; }
        host.innerHTML = '';
        var stack = OR.charts2.stack(host, 1, function () {
          if (!stack) return;
          var ctx = stack.ctx(0), W = stack.width(), H = stack.height();
          ctx.clearRect(0, 0, W, H);
          var n = row.length, bw = W / n;
          var maxv = 1;
          for (var k = 0; k < n; k++) if ((row[k] || 0) > maxv) maxv = row[k];
          var baseY = H - 22;
          ctx.fillStyle = 'rgba(152,190,210,.12)';
          ctx.fillRect(0, baseY, W, 1);
          for (var i = 0; i < n; i++) {
            var v = row[i] || 0;
            if (!v) continue;
            var h = Math.max(2, (v / maxv) * (baseY - 14));
            ctx.fillStyle = 'rgba(63,214,162,.78)';
            ctx.fillRect(i * bw, baseY - h, Math.max(1, bw - 0.4), h);
          }
          ctx.fillStyle = 'rgba(97,119,135,.9)';
          ctx.font = '10px ui-monospace,Menlo,monospace';
          ctx.fillText('开门 ' + step + ' s 采样 · 绿=开', 8, 12);
        });
      }

      function mountChart() {
        if (chart && chart.destroy) { try { chart.destroy(); } catch (e) {} }
        var host = U.$('#stHost');
        host.innerHTML = '';
        if (mode === 'micro') {
          if (!OR.charts2.hasTrace(station)) {
            OR.ui.state.render(host, {
              kind: 'partial', title: '该站没有逐人轨迹',
              sub: '轨迹只导出了部分车站。当前可看节点聚合动画；如需微观回放，需要在导出时把该站加入 traceStations。',
              actions: [{ label: '切到节点模式', primary: true, act: function () { setMode('node'); } }]
            });
            chart = null;
            return;
          }
          var layerSel = '<select class="sel" id="stLayer" style="width:110px">' +
            ['passenger:轨迹', 'density:密度', 'diagnosis:诊断'].map(function (s) {
              var p = s.split(':');
              return '<option value="' + p[0] + '"' + ((S.platLayer || 'passenger') === p[0] ? ' selected' : '') + '>' + p[1] + '</option>';
            }).join('') + '</select>';
          U.$('#stBadges').innerHTML = '<span class="badge accent">微观 · 社会力</span>' + layerSel;
          chart = OR.charts2.stationMicro(host, { station: station, layer: S.platLayer || 'passenger' });
          var tm = (S.ds.traceMeta || {})[station] || {};
          if (tm.startTick != null && (S.t < tm.startTick || S.t > tm.endTick)) {
            var ov = document.createElement('div');
            ov.className = 'banner warn';
            ov.style.cssText = 'position:absolute;left:10px;right:10px;bottom:10px;z-index:6';
            ov.innerHTML = '<span class="ic">⚠</span><div class="body">当前时刻 T+' + OR.Time.clock(S.t) +
              ' 不在该站轨迹窗口 ' + OR.Time.clock(tm.startTick) + '–' + OR.Time.clock(tm.endTick) +
              ' 内，画布空白不是故障。<button class="btn sm" data-jump-win style="margin-left:8px">跳到窗口起点</button></div>';
            host.appendChild(ov);
            U.on(ov, 'click', '[data-jump-win]', function () { OR.Time.seek(tm.startTick, { pause: true, sync: true }); });
          }
          var le = U.$('#stLayer');
          if (le) le.addEventListener('change', function () { S.platLayer = this.value; if (chart && chart.setLayer) chart.setLayer(this.value); });
        } else {
          U.$('#stBadges').innerHTML = '<span class="badge accent">节点 · 全站</span><span class="hint">10 s 采样</span>';
          chart = OR.charts2.stationRing(host, { station: station, capacity: cap });
        }
      }

      function setMode(m) {
        mode = m;
        try { localStorage.setItem('orbit:station-mode', m); } catch (e) {}
        U.$$('#stMode button').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-mode') === m); });
        mountChart();
      }

      function paintHeader() {
        U.$('#stTitle').textContent = st2(station) + ' · ' + stationName(station) + ' · 这个站此刻怎么了';
        var covered = Object.keys((S.ds && S.ds.traceMeta) || {}).length;
        U.$('#stCover').textContent = '逐人轨迹覆盖 ' + covered + '/' + S.n + ' 站';
      }

      U.on(root, 'click', '#stChips [data-station]', function (e, el) {
        station = +el.getAttribute('data-station');
        S.traceStation = station;
        U.$$('#stChips .chip-s').forEach(function (b) { b.classList.toggle('on', +b.getAttribute('data-station') === station); });
        paintHeader(); paintLive(); paintPoolCurve(); paintDoor(); mountChart();
        OR.Router.sync();
      });
      U.on(root, 'click', '#stMode [data-mode]', function (e, el) { setMode(el.getAttribute('data-mode')); });
      U.on(root, 'change', '#stCap', function (e, el) {
        cap = +el.value || 270;
        try { localStorage.setItem('orbit:station-safe-capacity', String(cap)); } catch (er) {}
        if (chart && chart.setCapacity) chart.setCapacity(cap);
      });
      U.on(root, 'click', '#stToTimetable', function () {
        OR.go('observe', 'timetable');
      });
      U.on(root, 'click', '#stToMoment', function () { OR.Moment.open('stations'); });

      paintHeader(); paintLive(); paintPoolCurve(); paintDoor(); mountChart();

      var off = OR.on('time:seek', function () {
        paintLive();
        if (chart && chart.tick) chart.tick(S.t);
      });

      return {
        destroy: function () { if (chart && chart.destroy) chart.destroy(); if (off) OR.off('time:seek', off); },
        tick: function (t) { if (chart && chart.tick) chart.tick(t); }
      };
    }
  };
})();
