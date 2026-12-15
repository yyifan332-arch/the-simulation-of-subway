/* ============================================================================
   boards/run.js —— 运行板：总览墙 / 线网 / 客流 / 站台
   ========================================================================== */
(function () {
  'use strict';
  var OR = window.OR, U = OR.U, S = OR.S;
  var R = OR.boardDefs.run = {};

  function T(o, body) {
    var id = o.id || '';
    return '<section class="tile ' + (o.cls || '') + '" style="--i:' + (o.i || 0) + '">' +
      '<header class="tile-h"><div class="tile-hl">' +
        '<h3>' + U.esc(o.title) + '</h3></div>' +
      '<div class="tile-ha">' +
        (o.prov ? OR.prov(o.prov) : '') +
        (o.src ? '<button class="tile-help" data-tip="' + U.esc(OR.sourceTip(o.src)) + '" aria-label="数据来源说明">?</button>' : '') +
        (id ? '<button class="icon-btn" data-focus="' + id + '" title="放大">' + OR.icon('expand') + '</button>' : '') +
      '</div></header>' +
      '<div class="tile-b ' + (o.pad ? 'pad' : '') + '" id="' + (o.body || '') + '">' + (body || '') + '</div>' +
    '</section>';
  }
  function kpi(o) {
    return '<section class="tile kpi" style="--i:' + o.i + '" data-focus="' + o.id + '" title="点击放大">' +
      '<div class="kpi-top"><span class="kpi-lab">' + U.esc(o.label) + '</span>' +
        '<span class="src ' + o.src.toLowerCase() + '" data-tip="' + U.esc(OR.sourceTip(o.src)) + '">' + OR.sourceText(o.src) + '</span></div>' +
      '<div class="kpi-num"><b id="' + o.id + '-n">0</b><span class="u">' + o.unit + '</span></div>' +
      '<div class="kpi-sub">' + o.sub + '</div>' +
      '<div class="kpi-viz" id="' + o.id + '-v"></div>' +
    '</section>';
  }
  function fz(id, title, sub, fn, foot) {
    OR.registerFocus(id, function () {
      return {
        title: title, sub: sub, foot: foot,
        render: function (body) {
          body.innerHTML = '<div id="fz-' + id + '" style="position:absolute;inset:12px"></div>';
          fn(U.$('#fz-' + id));
        }
      };
    });
  }
  function st2(id) { return String(id).padStart(2, '0'); }
  function stationName(id) {
    var line = S.ds && S.ds.config && S.ds.config.line;
    var arr = (line && line.stations) || [];
    for (var i = 0; i < arr.length; i++) {
      if (+arr[i].id === +id) return arr[i].name || ('站 ' + id);
    }
    return '站 ' + st2(id);
  }
  function traceWindow(station) {
    var m = (S.ds && S.ds.traceMeta && S.ds.traceMeta[station]) || {};
    var has = m.startTick != null && m.endTick != null;
    return {
      has: has,
      start: has ? m.startTick : 0,
      end: has ? m.endTick : 0,
      rawStep: m.step || m.tickSeconds || 1,
      tickSeconds: m.tickSeconds || m.step || 1
    };
  }
  function platformDomainState(t, win) {
    if (!win || !win.has) return 'unknown';
    if (t < win.start) return 'before';
    if (t > win.end) return 'after';
    return 'inside';
  }
  function pickActiveTrain(t) {
    var best = null, bestLoad = -1;
    S.trains.forEach(function (tr) {
      var p = S.actualById[tr.trainID];
      if (!p || !p.stops) return;
      var st = p.stops;
      if (t < st[0].arrive || t > st[st.length - 1].depart) return;
      var load = 0;
      for (var k = 0; k < st.length; k++) {
        if (t >= st[k].arrive && t <= st[k].depart) { load = st[k].onboard || 0; break; }
        if (k < st.length - 1 && t > st[k].depart && t < st[k + 1].arrive) { load = st[k].onboard || 0; break; }
      }
      if (load > bestLoad) { bestLoad = load; best = tr; }
    });
    return best;
  }
  function opsStatsText(snap) {
    if (!snap) return S.n + ' 站 · 实时运营';
    return S.n + ' 站 · ' + snap.active.length + ' 列 · ' +
      snap.running + ' 运行 / ' + snap.dwell + ' 停 / ' + snap.turnback + ' 折';
  }
  function opsStatus(detail) {
    if (!detail || !detail.pos) return '未在运行';
    if (detail.pos.state === 'turnback') return '折返';
    if (detail.pos.state === 'dwell') return '停站';
    return '区间运行';
  }
  function opsClock(t) {
    return 'T+' + U.clock(Math.max(0, t || 0)).slice(0, 8);
  }
  function opsDelta(t) {
    var d = Math.round((t || 0) - S.t);
    var a = Math.abs(d);
    var m = Math.floor(a / 60), s = a % 60;
    return (d < 0 ? '-' : '+') + String(m).padStart(2, '0') + ':' + String(s).padStart(2, '0');
  }
  function opsDetailHTML(detail) {
    if (!detail) {
      return '<div class="ops-side-empty"><span>TRAIN CHAIN</span><b>选择一列车</b></div>';
    }
    var tr = detail.train, route = detail.route, pos = detail.pos, next = detail.next;
    var station = pos ? Math.round(pos.station) : (detail.stop && detail.stop.station);
    var loadPct = U.clamp(detail.lf * 100, 0, 100);
    var currentLabel = pos && pos.state === 'run' ? '上一站' : '当前站';
    return '<div class="ops-detail-head">' +
        '<span class="ops-kicker">TRAIN SERVICE</span>' +
        '<div><b>#' + tr.trainID + '</b><em class="st-' + (pos ? pos.state : 'off') + '">' + opsStatus(detail) + '</em></div>' +
      '</div>' +
      '<div class="ops-route-card">' +
        '<div class="ops-route-line"><span>' + String(route.start).padStart(2, '0') + '</span><i></i><span>' +
          String(route.end).padStart(2, '0') + '</span></div>' +
        '<div class="ops-route-meta"><span>' + (route.direction === 1 ? '上行' : '下行') + '</span>' +
          '<em class="' + (route.short ? 'warn' : '') + '">' + (route.short ? '短交路' : '全程') + '</em></div>' +
      '</div>' +
      '<div class="ops-load"><div><span>当前负载</span><b>' + U.pct(loadPct, 0) + '</b></div>' +
        '<i><b style="width:' + loadPct + '%;background:' + U.loadColor(detail.lf) + '"></b></i>' +
        '<p>' + U.int(detail.load) + ' / ' + U.int(tr.capacity) + ' 人</p></div>' +
      '<div class="ops-kv">' +
        '<span>' + currentLabel + '</span><b>' + (station ? String(station).padStart(2, '0') + ' · ' + U.esc(stationName(station)) : '—') + '</b>' +
        '<span>下一站</span><b>' + (next ? String(next.station).padStart(2, '0') + ' · ' + (next.arrive ? opsClock(next.arrive) : '—') : '终到') + '</b>' +
      '</div>' +
      '<div class="ops-events"><div class="ops-sec"><span>临近事件</span><em>自动筛选</em></div>' +
        (detail.eventRows.length ? detail.eventRows.slice(0, 3).map(function (e) {
          return '<button data-ops-event="' + e.trainID + '"><i class="' + e.type + '"></i>' +
            '<span>' + U.esc(e.label) + '</span><b>' + opsDelta(e.t) + '</b></button>';
        }).join('') : '<div class="ops-side-empty small"><b>当前窗口无事件</b></div>') +
      '</div>' +
      '<div class="ops-chain"><div class="ops-sec"><span>运行链</span><em>车次服务</em></div>' +
        '<div class="ops-chain-row on"><i></i><b>#' + tr.trainID + '</b><span>' + route.start + '→' + route.end + '</span>' +
          '<em>' + (route.short ? '短' : '全程') + '</em></div>' +
        (detail.link ? '<div class="ops-chain-row"><i></i><b>#' + detail.link.trainID + '</b><span>折返接续</span><em>下一车次</em></div>' : '') +
      '</div>';
  }
  function stageSeries(metric, data) {
    var list = data || S.stationStats;
    var n = data ? list.reduce(function (m, s) { return Math.max(m, (s.stages || []).length); }, 0) : S.stageCount;
    var out = [];
    for (var i = 0; i < n; i++) {
      var sum = 0;
      list.forEach(function (s) { sum += (s.stages[i] && s.stages[i][metric]) || 0; });
      out.push(sum);
    }
    return out;
  }
  function stageTimes(count) {
    var n = count || S.stageCount;
    var out = [];
    for (var i = 0; i < n; i++) out.push(U.clock(i * S.stageSec).slice(0, 5));
    return out;
  }
  function topAbandon(n) {
    var ar = (S.ds.flow && S.ds.flow.abandonReasons) || {};
    return Object.keys(ar).map(function (k) {
      var label = k.replace(/^等待超时（最大等待时间(\d+)秒）$/, '等待上限 $1s');
      return { name: label, value: ar[k] };
    }).sort(function (a, b) { return b.value - a.value; }).slice(0, n || 6);
  }

  function odMatrix(host) {
    var mat = S.od;
    var totalNow = (OR.ResultSource ? OR.ResultSource.stats().totalPassengers : S.stats.totalPassengers) || 0;
    if (!host || !mat || !mat.length || !window.d3) {
      if (host) host.innerHTML = '<div class="empty"><b>OD 矩阵不可用</b></div>';
      return null;
    }
    var n = mat.length;
    var max = 0;
    mat.forEach(function (r) { r.forEach(function (v) { if (v > max) max = v; }); });
    var top = [];
    mat.forEach(function (row, y) {
      row.forEach(function (v, x) { if (v) top.push({ from: x + 1, to: y + 1, v: v }); });
    });
    top.sort(function (a, b) { return b.v - a.v; });
    host.innerHTML = '<div class="od-layout"><div class="od-canvas"></div><div class="od-side">' +
      '<div class="insp-sec">最大 OD 通道</div>' +
      top.slice(0, 8).map(function (d, i) {
        return '<button class="od-channel" data-from="' + d.from + '" data-to="' + d.to +
          '" data-value="' + d.v + '"><span>' + String(i + 1).padStart(2, '0') +
          '</span><b>' + d.from + ' → ' + d.to + '</b><em>' + U.int(d.v) + '</em></button>';
      }).join('') +
      '</div></div>';
    var canvas = U.$('.od-canvas', host);
    var w = canvas.clientWidth || 620, h = canvas.clientHeight || 390;
    var pad = 32;
    var side = Math.max(40, Math.min(w - 150, h - 42));
    var cell = side / n;
    var svg = d3.select(canvas).append('svg')
      .attr('viewBox', '0 0 ' + (side + 48) + ' ' + (side + 44))
      .attr('class', 'matrix-svg')
      .attr('preserveAspectRatio', 'xMidYMid meet');
    var g = svg.append('g').attr('transform', 'translate(28,6)');
    g.selectAll('rect').data(function () {
      var out = [];
      mat.forEach(function (row, y) { row.forEach(function (v, x) { if (v) out.push({ x: x, y: y, v: v }); }); });
      return out;
    }).enter().append('rect')
      .attr('class', 'matrix-cell')
      .attr('x', function (d) { return d.x * cell; })
      .attr('y', function (d) { return d.y * cell; })
      .attr('width', Math.max(1, cell - .6))
      .attr('height', Math.max(1, cell - .6))
      .attr('fill', function (d) { return U.heat(d.v, max); })
      .on('click', function (event, d) {
        OR.inspect('od', { from: d.x + 1, to: d.y + 1, value: d.v, total: totalNow });
      })
      .append('title').text(function (d) {
        return '站 ' + (d.x + 1) + ' → 站 ' + (d.y + 1) + ' · ' + U.int(d.v) + ' 人';
      });
    for (var i = 0; i < n; i += Math.max(1, Math.ceil(n / 12))) {
      g.append('text').attr('class', 'matrix-lab').attr('x', i * cell + cell / 2)
        .attr('y', side + 14).attr('text-anchor', 'middle').text(i + 1);
      g.append('text').attr('class', 'matrix-lab').attr('x', -5)
        .attr('y', i * cell + cell * .7).attr('text-anchor', 'end').text(i + 1);
    }
    svg.append('text').attr('class', 'matrix-axis').attr('x', 28 + side / 2)
      .attr('y', side + 34).attr('text-anchor', 'middle').text('终点站 →');
    svg.append('text').attr('class', 'matrix-axis').attr('transform', 'translate(8,10)')
      .text('起点站 ↓');
    U.on(host, 'click', '.od-channel', function (e, el) {
      OR.inspect('od', { from: +el.getAttribute('data-from'), to: +el.getAttribute('data-to'),
        value: +el.getAttribute('data-value'), total: totalNow });
    });
    return null;
  }

  /* ========================================================================
     总览墙
     ===================================================================== */
  R.wallLegacy = {
    render: function (root) {
      var stats = S.stats;
      var board = stageSeries('boardings');
      var arr = stageSeries('arrivals');
      var cum = [], acc = 0;
      board.forEach(function (v) { acc += v; cum.push(acc); });

      var waitMeanIdx = 0, best = 1e9;
      S.waitHist.forEach(function (r, i) { var d = Math.abs(r.k - (stats.averageWaitTime || 0)); if (d < best) { best = d; waitMeanIdx = i; } });
      var trainPeaks = S.trains.map(function (t) { return t.peak; }).sort(function (a, b) { return a - b; });
      var cons = OR.conflictGroups((S.conflicts && S.conflicts.items) || []);
      var cc = (S.conflicts && S.conflicts.counts) || {};
      var heatLabels = [1, Math.round(S.n * 0.25), Math.round(S.n * 0.5), Math.round(S.n * 0.75), S.n].map(function (v) {
        return 'S' + String(v).padStart(2, '0');
      });

      function kpiCell(o) {
        return '<div class="wk-cell" data-focus="' + o.id + '" title="点击放大">' +
          '<div class="wk-top"><span class="wk-label">' + o.label + '</span>' +
          '<span class="src ' + o.src.toLowerCase() + '" data-tip="' + U.esc(OR.sourceTip(o.src)) + '">' + OR.sourceText(o.src) + '</span></div>' +
          '<div class="wk-num"><b id="' + o.id + '-n">0</b><span class="u">' + o.unit + '</span>' +
          (o.em ? '<em>' + o.em + '</em>' : '') + '</div>' +
          '<div class="wk-spark" id="' + o.id + '-v"></div>' +
        '</div>';
      }

      root.innerHTML = '<div class="wall">' +
        '<section class="tile wall-kpi" style="--i:0">' +
          kpiCell({ id: 'kpi-completion', label: '完成出站', src: 'P', unit: '人', em: U.pct(S.completion) }) +
          kpiCell({ id: 'kpi-abandon', label: '弃乘', src: 'P', unit: '人', em: U.pct(S.abandonRate) }) +
          kpiCell({ id: 'kpi-wait', label: '平均候车', src: 'P', unit: 's', em: '0–15 min' }) +
          kpiCell({ id: 'kpi-peak', label: '峰值载客', src: 'O', unit: '人', em: U.pct(((S.peakTrain && S.peakTrain.lf) || 0) * 100, 0) + ' 负载' }) +
          '<div class="wk-cons">' +
            '<div class="wk-cons-h"><span>约束</span><b>' + (cc.ok || 0) + ' 正常 · ' + (cc.medium || 0) + ' 中等</b></div>' +
            '<div class="wk-lamps">' + cons.map(function (c) {
              return '<div class="wk-lamp ' + c.severity + '" data-code="' + c.code + '" data-tip="' + U.esc(c.code + ' · ' + c.category + '<br/>' + c.detail) + '">' +
                '<i></i><span>' + c.code + '</span></div>';
            }).join('') + '</div>' +
            '<div class="wk-cons-f">点击灯看证据 →</div>' +
          '</div>' +
        '</section>' +
        '<section class="tile wall-hero" style="--i:1">' +
          '<div class="wall-cap"><span class="k">LIVE</span><b>全线态势</b><span id="wallOpsStats">' +
            opsStatsText(OR.charts.ops && OR.charts.ops.snapshot(S.t)) + '</span>' +
            '<span class="src c" data-tip="' + U.esc(OR.sourceTip('C')) + '">' + OR.sourceText('C') + '</span></div>' +
          '<button class="icon-btn wall-focus" data-focus="wall-ribbon" title="放大">' + OR.icon('expand') + '</button>' +
          '<div class="tile-b" id="wallRibbon"></div>' +
        '</section>' +
        '<section class="tile wall-chart wall-heat" style="--i:2">' +
          '<header class="wall-ch"><span class="k">PRESSURE</span><b>站台压力热区</b><span class="sub">' + S.stageCount + ' × ' + S.n + '</span>' +
            '<span class="src p" data-tip="' + U.esc(OR.sourceTip('P')) + '">' + OR.sourceText('P') + '</span>' +
            '<button class="icon-btn" data-focus="wall-heat" title="放大">' + OR.icon('expand') + '</button></header>' +
          '<div class="tile-b" id="wallHeat"></div>' +
        '</section>' +
        '<section class="tile wall-chart wall-wait" style="--i:3">' +
          '<header class="wall-ch"><span class="k">WAIT</span><b>等待时长分布</b><span class="sub">' + S.waitHist.length + ' bins</span>' +
            '<span class="src p" data-tip="' + U.esc(OR.sourceTip('P')) + '">' + OR.sourceText('P') + '</span>' +
            '<button class="icon-btn" data-focus="wall-wait" title="放大">' + OR.icon('expand') + '</button></header>' +
          '<div class="tile-b" id="wallWait"></div>' +
        '</section>' +
      '</div>';

      OR.count(U.$('#kpi-completion-n'), stats.totalDeparted, { int: true });
      OR.count(U.$('#kpi-abandon-n'), stats.totalAbandoned, { int: true });
      OR.count(U.$('#kpi-wait-n'), stats.averageWaitTime, { dec: 2 });
      OR.count(U.$('#kpi-peak-n'), stats.peakOnboard, { int: true });

      OR.charts.spark(U.$('#kpi-completion-v'), cum, { color: '#3ddc97' });
      OR.charts.spark(U.$('#kpi-abandon-v'), S.waitHist.map(function (r) { return r.v; }), { color: '#ff6b81' });
      OR.charts.spark(U.$('#kpi-wait-v'), S.waitHist.map(function (r) { return r.v; }), { color: '#5ce1ff' });
      OR.charts.spark(U.$('#kpi-peak-v'), trainPeaks, { color: '#8b7cff' });

      var ribbon = OR.charts.ribbon(U.$('#wallRibbon'), {
        noCaption: true,
        onScene: function (scene) {
          var stat = U.$('#wallOpsStats');
          if (stat) stat.textContent = opsStatsText(scene.snapshot);
        },
        onSelect: function (id) { OR.inspect('train', id); }
      });
      var heatRows = S.stationStats[0].stages.map(function (x, ci) {
        return {
          label: U.clock(ci * S.stageSec).slice(0, 5),
          values: S.stationStats.map(function (s) { return (s.stages[ci] && s.stages[ci].poolPeak) || 0; })
        };
      });
      OR.charts.heat(U.$('#wallHeat'), heatRows, {
        max: S.maxPool,
        xLabels: heatLabels,
        tip: function (r, ci, v) {
          return r.label + ' · 站 ' + String(ci + 1).padStart(2, '0') + ' · 峰值 ' + v + ' 人';
        }
      });
      U.on(U.$('#wallHeat'), 'click', '.heat-c', function (e, el) {
        if (OR.StationAnim) OR.StationAnim.open(+el.getAttribute('data-heat-ci') + 1);
      });
      OR.charts.hist(U.$('#wallWait'), S.waitHist, {
        interval: 3, color: '#5ce1ff', unit: '人', meanIndex: waitMeanIdx,
        label: function (k) { return Math.round(k / 60) + 'm'; },
        tipTitle: function (k) { return '等待 ' + Math.round(k / 60) + ' 分钟'; }
      });

      U.on(U.$('.wk-cons'), 'click', '.wk-lamp', function (e, el) {
        var code = el.getAttribute('data-code');
        var item = cons.filter(function (x) { return x.code === code; })[0];
        if (item) OR.inspect('constraint', item);
      });
      U.on(U.$('.wk-cons'), 'click', '.wk-cons-f', function () { OR.go('sim', 'diagnose'); });

      /* 聚焦 */
      OR.registerFocus('wall-ribbon', function () {
        var mountedStage = null;
        return {
          title: '全线运营舞台',
          sub: 'OPERATING STAGE · ' + S.n + ' STATIONS',
          foot: '当前场景 · ' + S.n + ' 站 / ' + (S.stats.trainCount || S.trains.length) +
            ' 车次 · 列车与站台共用同次回放时刻',
          render: function (body) {
            body.classList.add('flush');
            var initial = pickActiveTrain(S.t) || S.peakTrain;
            var selectedId = initial ? initial.trainID : (S.trains[0] && S.trains[0].trainID);
            mountedStage = OR.OpsStage.mount(body, {
              mode: 'focus',
              selectedId: selectedId,
              defaultSide: 'train',
              autoSelectHot: false
            });
          },
          cleanup: function () {
            if (mountedStage) mountedStage.destroy();
            mountedStage = null;
          }
        };
      });

      fz('wall-heat', '站台压力热区', 'STATION PRESSURE · ' + S.n + ' × ' + S.stageCount, function (el) {
        el.innerHTML = '';
        var box = document.createElement('div');
        box.style.cssText = 'position:absolute;inset:0;display:flex;flex-direction:column';
        var heat = document.createElement('div');
        heat.style.cssText = 'flex:1;position:relative';
        var leg = document.createElement('div');
        leg.className = 'heat-legend';
        leg.style.cssText = 'flex:0 0 auto;padding:6px 12px 2px';
        leg.innerHTML = '<span>低</span><span class="ramp"></span><span>高</span><span style="margin-left:auto">在场峰值 / 人</span>';
        box.appendChild(heat); box.appendChild(leg);
        el.appendChild(box);
        var fRows = S.stationStats[0].stages.map(function (x, ci) {
          return {
            label: U.clock(ci * S.stageSec).slice(0, 5),
            values: S.stationStats.map(function (s) { return (s.stages[ci] && s.stages[ci].poolPeak) || 0; })
          };
        });
        OR.charts.heat(heat, fRows, {
          max: S.maxPool,
          xLabels: heatLabels,
          tip: function (r, ci, v) { return r.label + ' · 站 ' + String(ci + 1).padStart(2, '0') + ' · ' + v + ' 人'; }
        });
      });

      fz('wall-wait', '等待时长分布', 'WAIT HISTOGRAM · 60s BINS', function (el) {
        OR.charts.hist(el, S.waitHist, {
          interval: 0, color: '#5ce1ff', unit: '人', meanIndex: waitMeanIdx,
          label: function (k) { return Math.round(k / 60) + 'm'; },
          tipTitle: function (k) { return '等待 ' + Math.round(k / 60) + ' 分钟'; }
        });
      });

      fz('kpi-completion', '完成出站', 'COMPLETION · PASSENGER SIDE', function (el) {
        el.innerHTML = '<div style="display:flex;height:100%;gap:16px">' +
          '<div style="flex:0 0 40%;position:relative"><div id="fz-completion-ring" style="position:absolute;inset:0"></div></div>' +
          '<div style="flex:1;position:relative"><div id="fz-completion-area" style="position:absolute;inset:0"></div></div></div>';
        OR.charts.ring(U.$('#fz-completion-ring'), S.completion, { color: '#3ddc97', text: U.pct(S.completion) });
        OR.charts.area(U.$('#fz-completion-area'), stageTimes(), [{ name: '累计上车', data: cum, color: '#3ddc97' }], { interval: 1 });
      });

      fz('kpi-abandon', '弃乘构成', 'ABANDON · REASONS', function (el) {
        if (!S.stats.totalAbandoned) {
          el.innerHTML = '<div class="empty" style="height:100%"><b>弃乘 0 人</b><span>当前运行没有弃乘记录。</span></div>';
          return;
        }
        el.innerHTML = '<div style="display:flex;height:100%;gap:16px">' +
          '<div style="flex:0 0 38%;position:relative"><div id="fz-ab-ring" style="position:absolute;inset:0"></div></div>' +
          '<div style="flex:1;position:relative"><div id="fz-ab-bars" style="position:absolute;inset:0"></div></div></div>';
        OR.charts.ring(U.$('#fz-ab-ring'), S.abandonRate, { color: '#ff6b81', text: U.pct(S.abandonRate) });
        OR.charts.barsH(U.$('#fz-ab-bars'), topAbandon(8), {});
      });

      fz('kpi-wait', '平均候车', 'WAIT · DISTRIBUTION', function (el) {
        OR.charts.hist(el, S.waitHist, {
          interval: 0, color: '#5ce1ff', unit: '人', meanIndex: waitMeanIdx,
          label: function (k) { return Math.round(k / 60) + 'm'; }
        });
      });

      fz('kpi-peak', '峰值载客', 'PEAK LOAD · TOP TRAINS', function (el) {
        el.innerHTML = '<div style="display:flex;height:100%;gap:16px">' +
          '<div style="flex:0 0 40%;position:relative"><div id="fz-peak-g" style="position:absolute;inset:0"></div></div>' +
          '<div style="flex:1;position:relative"><div id="fz-peak-b" style="position:absolute;inset:0"></div></div></div>';
        OR.charts.gauge(U.$('#fz-peak-g'), S.peakTrain ? S.peakTrain.peak : 0, (S.peakTrain && S.peakTrain.capacity) || 2000, { color: '#8b7cff' });
        OR.charts.barsH(U.$('#fz-peak-b'), S.trains.slice().sort(function (a, b) { return b.peak - a.peak; }).slice(0, 8).map(function (t) {
          return { name: '#' + t.trainID, value: t.peak };
        }), {});
      });

      return {
        destroy: function () {
          if (ribbon) ribbon.destroy();
        }
      };
    }
  };

  R.network = {
    render: function (root) {
      if (OR.ResultSource && !OR.ResultSource.supports('L2')) return projectionCapabilityView(root, 'network');
      if (!S.selTrainManual) {
        var autoTr = pickActiveTrain(S.t);
        if (autoTr) S.selTrain = autoTr.trainID;
      }
      if (!S.selTrain) S.selTrain = S.peakTrain ? S.peakTrain.trainID : S.trains[0] && S.trains[0].trainID;
      var sel = S.trains.filter(function (t) { return t.trainID === S.selTrain; })[0] || S.peakTrain;
      S.selTrain = sel.trainID;

      OR.setBoardActions('<button class="btn" id="netPlanBtn" title="切换计划线显示范围">' + (S.planAll === false ? '计划 · 仅选中' : '计划 · 全部') + '</button>' +
        '<select class="sel" id="netTrainSel" title="选择列车">' +
        '<option value="auto" ' + (!S.selTrainManual ? 'selected' : '') + '>自动 · 当前最高负载</option>' +
        S.trains.slice().sort(function (a, b) { return a.trainID - b.trainID; }).map(function (t) {
          return '<option value="' + t.trainID + '" ' + (S.selTrainManual && t.trainID === sel.trainID ? 'selected' : '') + '>列车 #' + t.trainID + ' · ' + (t.direction === 1 ? '上行' : '下行') + '</option>';
        }).join('') + '</select>');
      var pb = U.$('#netPlanBtn');
      if (pb) pb.addEventListener('click', function () { S.planAll = !S.planAll; OR.render(); });
      var s = U.$('#netTrainSel');
      if (s) s.addEventListener('change', function () {
        if (this.value === 'auto') S.selTrainManual = false;
        else { S.selTrainManual = true; S.selTrain = +this.value; }
        OR.render();
      });

      var devByStation = S.stations.map(function (id) {
        var arr = S.deviations.filter(function (d) { return d.station === id; });
        return { name: st2(id), value: arr.length ? arr.reduce(function (a, d) { return a + Math.abs(d.d); }, 0) / arr.length : 0 };
      });
      var netDevStats = (function () {
        var vals = S.deviations.map(function (d) { return Math.abs(d.d); });
        var early = S.deviations.filter(function (d) { return d.d < -2; }).length;
        var late = S.deviations.filter(function (d) { return d.d > 10; }).length;
        var ontime = S.deviations.length - early - late;
        vals.sort(function (a, b) { return a - b; });
        return {
          total: vals.length,
          avg: vals.length ? vals.reduce(function (s, v) { return s + v; }, 0) / vals.length : 0,
          p90: vals.length ? vals[Math.min(vals.length - 1, Math.floor(vals.length * .9))] : 0,
          max: vals.length ? vals[vals.length - 1] : 0,
          early: early, ontime: ontime, late: late
        };
      })();
      function devPanelHTML(stats, small) {
        var zero = stats.total && stats.max === 0;
        var pct = function (v) { return stats.total ? (v / stats.total * 100).toFixed(1) + '%' : '—'; };
        return '<div class="net-dev-panel">' +
          '<div class="net-dev-stats">' +
            '<span>平均 |偏差| <b>' + stats.avg.toFixed(1) + ' s</b></span>' +
            '<span>P90 <b>' + stats.p90.toFixed(1) + ' s</b></span>' +
            '<span>最大 <b>' + stats.max.toFixed(1) + ' s</b></span>' +
            '<span>样本 <b>' + stats.total + '</b></span>' +
          '</div>' +
          '<div class="net-dev-counts">早 ' + stats.early + ' (' + pct(stats.early) + ') · 准 ' + stats.ontime + ' (' + pct(stats.ontime) + ') · 晚 ' + stats.late + ' (' + pct(stats.late) + ')</div>' +
          '<div class="net-dev-legend"><i class="early"></i>早 &lt;-2 s <i class="on"></i>准 -2..10 s <i class="late"></i>晚 &gt;10 s</div>' +
          '<div class="net-dev-zero' + (zero ? ' show' : '') + '">' + (zero ? '0.0 s · ' + stats.total + ' 个到站全部正点，到发扰动为 0。' : '') + '</div>' +
          (zero ? '<div class="net-dev-empty">全部到站正点，无额外偏差记录。</div>' :
            '<div id="netDevBars" style="' + (small ? 'min-height:70px' : 'flex:1') + '"></div>') + '</div>';
      }

      root.innerHTML = '<div class="grid">' +
        T({ id: 'net-string', cls: 's8', k: 'TIMETABLE', title: '列车运行图 · PLAN × ACTUAL', src: 'O', body: 'netString' }) +
        T({ id: 'net-train', cls: 's4', k: 'TRAIN', title: '列车 #' + sel.trainID + ' · 载客', src: 'O', body: 'netTrain' }) +
        T({ id: 'net-load', cls: 's4', k: 'PROFILE', title: '载客剖面', src: 'O', body: 'netLoad' }) +
        T({ id: 'net-dev', cls: 's4', k: 'PUNCTUALITY', title: '到站偏差 · 统计', src: 'O', body: 'netDev' }) +
        T({ id: 'net-topo', cls: 's4', k: 'TOPOLOGY', title: '线路拓扑 · 上下行', src: 'O', body: 'netTopo' }) +
      '</div>';

      var sl = OR.charts.stringline(U.$('#netString'), {
        selected: sel.trainID,
        onSelect: function (id) { S.selTrainManual = true; S.selTrain = id; OR.render(); }, planAll: S.planAll !== false
      });

      // 列车读数 + 仪表
      var selChain = (OR.charts.ops && OR.charts.ops.chain) ? OR.charts.ops.chain(sel.trainID) : null;
      var chainPrev = selChain ? (selChain.prevService != null ? selChain.prevService : (selChain.prev && selChain.prev.service)) : null;
      var chainNext = selChain ? (selChain.nextService != null ? selChain.nextService : (selChain.next && selChain.next.service)) : null;
      var selRoute = (selChain && selChain.route) || null;
      var chainSrc = selChain && selChain.source === 'backend' ? '后端车底链' : '按图定接续推断';
      U.$('#netTrain').innerHTML = '<div style="display:flex;height:100%;flex-direction:column;gap:5px;padding:8px 10px">' +
        '<div style="display:flex;flex:1;min-height:0;gap:10px">' +
        '<div style="flex:0 0 44%;position:relative"><div id="netGauge" style="position:absolute;inset:0"></div></div>' +
        '<div style="flex:1;display:flex;flex-direction:column;justify-content:center;gap:6px">' +
          '<div class="kpi-num" style="margin:0"><b style="font-size:24px">' + U.int(sel.peak) + '</b><span class="u">峰值</span></div>' +
          '<div class="insp-kv" style="gap:4px 8px;font-size:9px">' +
            '<span>方向</span><b>' + (sel.direction === 1 ? '上行' : '下行') + '</b>' +
            '<span>定员</span><b>' + U.int(sel.capacity) + '</b>' +
            '<span>编组</span><b>' + (sel.cars || 4) + ' 辆</b>' +
            '<span>上车</span><b>' + U.int(sel.loaded) + '</b>' +
          '</div>' +
        '</div></div>' +
        '<div class="net-chain-row">' +
          '<button type="button" class="net-chain-btn" data-net-chain="' + sel.trainID + '" title="查看折返作业链详情">' +
            '<span class="ta-src-tag ' + (selChain && selChain.source === 'backend' ? 'ok' : 'infer') + '">' + chainSrc + '</span>' +
            '<b>' + (chainPrev != null ? '#' + chainPrev : '—') + ' → #' + sel.trainID + ' → ' + (chainNext != null ? '#' + chainNext : '—') + '</b>' +
            '<em>' + (selRoute ? String(selRoute.start).padStart(2, '0') + '→' + String(selRoute.end).padStart(2, '0') + ' · ' + (selRoute.short ? '短交路' : '全程') : '') + '</em>' +
          '</button>' +
          '<button type="button" class="net-ta-btn" data-net-ta-open="' + sel.trainID + '" title="在场景中调整这列车">调整列车</button>' +
        '</div>' +
      '</div>';
      var chainBtn = U.$('#netTrain [data-net-chain]');
      if (chainBtn) chainBtn.addEventListener('click', function () {
        var ch = OR.charts.ops && OR.charts.ops.chain ? OR.charts.ops.chain(sel.trainID) : null;
        if (ch) OR.inspect('chain', ch);
      });
      var taBtn = U.$('#netTrain [data-net-ta-open]');
      if (taBtn) taBtn.addEventListener('click', function () {
        if (OR.TrainActions) OR.TrainActions.open(sel.trainID);
      });
      OR.charts.gauge(U.$('#netGauge'), sel.lf * 100, 100, { color: U.loadColor(sel.lf), foot: 'LOAD %', detail: U.pct(sel.lf * 100, 0), detailSub: '负载率' });

      // 载客剖面
      var xs = (sel.stops || []).map(function (x) { return st2(x.station); });
      var onboard = (sel.stops || []).map(function (x) { return x.onboard; });
      var boarded = (sel.stops || []).map(function (x) { return x.boarded; });
      var option = {
        animationDuration: 800,
        grid: { left: 30, right: 8, top: 14, bottom: 18 },
        tooltip: { trigger: 'axis' },
        xAxis: { type: 'category', data: xs, axisLabel: { interval: 2, fontSize: 8 } },
        yAxis: { type: 'value', splitNumber: 3, axisLabel: { fontSize: 8 } },
        series: [
          { name: '上车', type: 'bar', data: boarded, barWidth: '46%', itemStyle: { color: 'rgba(139,124,255,.35)', borderRadius: [2, 2, 0, 0] } },
          {
            name: '在车', type: 'line', data: onboard, smooth: .3, showSymbol: false,
            lineStyle: { width: 1.6, color: '#5ce1ff', shadowColor: 'rgba(92,225,255,.4)', shadowBlur: 8 },
            areaStyle: { color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: 'rgba(92,225,255,.22)' }, { offset: 1, color: 'rgba(92,225,255,0)' }]) }
          }
        ]
      };
      OR.charts.init(U.$('#netLoad'), option);

      U.$('#netDev').innerHTML = devPanelHTML(netDevStats, true);
      if (U.$('#netDevBars')) OR.charts.barsH(U.$('#netDevBars'), devByStation, {});

      // 拓扑
      var topo = OR.charts.topology(U.$('#netTopo'), {});

      fz('net-string', '列车运行图', 'STRINGLINE · ' + (S.stats.trainCount || S.trains.length) + ' RUNS · ' + S.n + ' STATIONS', function (el) {
        OR.charts.stringline(el, { selected: sel.trainID, onSelect: function (id) { S.selTrainManual = true; S.selTrain = id; OR.render(); }, planAll: S.planAll !== false });
      });
      fz('net-train', '列车 #' + sel.trainID, 'TRAIN DETAIL', function (el) {
        el.innerHTML = '<div style="display:flex;height:100%;gap:20px">' +
          '<div style="flex:0 0 36%;position:relative"><div id="fz-net-g" style="position:absolute;inset:0"></div></div>' +
          '<div style="flex:1;position:relative"><div id="fz-net-p" style="position:absolute;inset:0"></div></div></div>';
        OR.charts.gauge(U.$('#fz-net-g'), sel.lf * 100, 100, { color: U.loadColor(sel.lf), foot: 'LOAD %', detail: U.pct(sel.lf * 100, 0), detailSub: '负载率' });
        OR.charts.area(U.$('#fz-net-p'), xs, [{ name: '在车', data: onboard, color: '#5ce1ff' }], { interval: 1 });
      });
      fz('net-load', '载客剖面', 'ONBOARD PROFILE · TRAIN #' + sel.trainID, function (el) {
        OR.charts.init(el, option);
      });
      fz('net-dev', '到站偏差', 'ARRIVAL DEVIATION · ACTUAL − PLAN', function (el) {
        el.innerHTML = devPanelHTML(netDevStats, false);
        if (U.$('#netDevBars', el)) OR.charts.barsH(U.$('#netDevBars', el), devByStation, {});
      });
      fz('net-topo', '线路拓扑', 'LINE TOPOLOGY · ' + S.n + ' STATIONS', function (el) {
        OR.charts.topology(el, { station: sel.stops && sel.stops[0] ? sel.stops[0].station : 0 });
      });

      return { destroy: function () { if (sl) sl.destroy(); if (topo) topo.destroy(); } };
    }
  };

  function topoHTML(sel, big) {
    var n = S.n, w = 1000, h = big ? 300 : 160, y = h / 2;
    var pad = 30;
    var svg = '<svg viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="xMidYMid meet" style="width:100%;height:100%">';
    svg += '<defs><linearGradient id="topoG" x1="0" x2="1"><stop offset="0" stop-color="#5ce1ff" stop-opacity=".15"/><stop offset=".5" stop-color="#e8edf7" stop-opacity=".8"/><stop offset="1" stop-color="#8b7cff" stop-opacity=".2"/></linearGradient></defs>';
    // 上下行轨道
    [y - 9, y + 9].forEach(function (yy) {
      svg += '<path d="M' + pad + ' ' + yy + 'H' + (w - pad) + '" stroke="url(#topoG)" stroke-width="1.4" fill="none"/>';
      svg += '<path d="M' + pad + ' ' + yy + 'H' + (w - pad) + '" stroke="#5ce1ff" stroke-width="1.2" fill="none" stroke-dasharray="3 10" opacity=".55">' +
        '<animate attributeName="stroke-dashoffset" from="0" to="-26" dur="2.6s" repeatCount="indefinite"/></path>';
    });
    for (var i = 0; i < n; i++) {
      var x = pad + (i + .5) * (w - pad * 2) / n;
      var active = sel && sel.stops && sel.stops.some(function (s) { return s.station === i + 1; });
      svg += '<line x1="' + x + '" y1="' + (y - 14) + '" x2="' + x + '" y2="' + (y + 14) + '" stroke="rgba(255,255,255,' + (active ? '.32' : '.12') + ')" stroke-width="1"/>';
      svg += '<circle cx="' + x + '" cy="' + y + '" r="' + (active ? 3.2 : 2) + '" fill="' + (active ? '#5ce1ff' : 'rgba(232,237,247,.55)') + '"/>';
      if (i % 2 === 0) svg += '<text x="' + x + '" y="' + (y + (big ? 34 : 28)) + '" fill="rgba(120,133,156,.8)" font-size="' + (big ? 11 : 8) + '" text-anchor="middle" font-family="Segoe UI,sans-serif">' + st2(i + 1) + '</text>';
      if (big && (i === 0 || i === n - 1)) {
        svg += '<text x="' + x + '" y="' + (y - 28) + '" fill="rgba(92,225,255,.7)" font-size="9" text-anchor="middle" font-family="Segoe UI,sans-serif">' + (i === 0 ? '端站' : '折返') + '</text>';
      }
    }
    if (big) {
      svg += '<text x="' + pad + '" y="' + 24 + '" fill="rgba(138,148,171,.8)" font-size="10" font-family="Segoe UI,sans-serif">上行 →</text>';
      svg += '<text x="' + (w - pad) + '" y="' + (h - 14) + '" fill="rgba(138,148,171,.8)" font-size="10" text-anchor="end" font-family="Segoe UI,sans-serif">← 下行</text>';
    }
    svg += '</svg>';
    return svg;
  }

  /* ========================================================================
     客流
     ===================================================================== */
  function journeyStages() {
    var isProj = !!(OR.ResultSource && OR.ResultSource.isProjection());
    var stats = isProj ? OR.ResultSource.stats() : S.stats;
    var byStatus = isProj ? OR.ResultSource.byStatus() : S.byStatus;
    var total = stats.totalPassengers || 1;
    var rows = [
      { name: '已离站', value: byStatus['9'] || stats.totalDeparted || 0, color: '#42d49b' },
      { name: '列车中', value: byStatus['5'] || Math.max(0, total - (stats.totalDeparted || 0) - (stats.totalAbandoned || 0)), color: '#53d8f5' },
      { name: '弃乘', value: byStatus['10'] || stats.totalAbandoned || 0, color: '#ff7187' }
    ];
    var max = Math.max.apply(null, rows.map(function (r) { return r.value; }).concat([1]));
    var completion = stats.totalPassengers ? (stats.totalDeparted || 0) / stats.totalPassengers * 100 : 0;
    var abandonRate = stats.totalPassengers ? (stats.totalAbandoned || 0) / stats.totalPassengers * 100 : 0;
    return '<div class="journey">' + rows.map(function (r) {
      return '<div class="journey-row"><div class="journey-h"><span>' + r.name +
        '</span><b>' + U.int(r.value) + ' <em>人</em></b></div>' +
        '<div class="journey-track"><i style="width:' + (r.value / max * 100) +
        '%;background:' + r.color + '"></i></div><span class="journey-pct">' +
        U.pct(r.value / total * 100, 1) + ' 总乘客</span></div>';
    }).join('') + '<div class="journey-foot"><span>总乘客</span><b>' +
      U.int(stats.totalPassengers) + '</b><span>完成率</span><b>' +
      U.pct(completion, 1) + '</b><span>弃乘率</span><b>' +
      U.pct(abandonRate, 1) + '</b></div></div>';
  }

  R.demand = {
    render: function (root) {
      var isProj = !!(OR.ResultSource && OR.ResultSource.isProjection());
      var stationStats = isProj ? OR.ResultSource.stationStats() : S.stationStats;
      var byStatus = isProj ? OR.ResultSource.byStatus() : S.byStatus;
      var waitHist = isProj ? OR.ResultSource.waitHist() : S.waitHist;
      var travelHist = isProj ? OR.ResultSource.travelHist() : S.travelHist;
      var stats = isProj ? OR.ResultSource.stats() : S.stats;
      var stageCount = isProj ? Math.max.apply(null, stationStats.map(function (s) {
        return (s.stages || []).length;
      }).concat([1])) : S.stageCount;

      var arr = stageSeries('arrivals', stationStats);
      var board = stageSeries('boardings', stationStats);
      var alight = stageSeries('alightings', stationStats);

      var rank = stationStats.slice().sort(function (a, b) { return b.peak - a.peak; }).slice(0, 8)
        .map(function (s) { return { name: '站 ' + st2(s.id), value: s.peak }; });

      root.innerHTML = '<div class="grid">' +
        T({ id: 'dem-od', cls: 's7', k: 'FLOW', title: 'OD 弧流 · 起点 → 终点', src: 'P', body: 'demOd' }) +
        T({ id: 'dem-donut', cls: 's5', k: 'COMPOSITION', title: '出站构成', src: 'P', body: 'demDonut' }) +
        T({ id: 'dem-time', cls: 's4', k: 'RHYTHM', title: '到站与上车节律', src: 'P', body: 'demTime' }) +
        T({ id: 'dem-dist', cls: 's4', k: 'DISTRIBUTION', title: '等待 / 行程双分布', src: 'P', body: 'demDist' }) +
        T({ id: 'dem-rank', cls: 's4', k: 'RANK', title: '站点峰值在场 · TOP 8', src: 'P', body: 'demRank' }) +
      '</div>';

      var od = odMatrix(U.$('#demOd'));
      U.$('#demDonut').innerHTML = journeyStages();
      OR.charts.area(U.$('#demTime'), stageTimes(stageCount), [
        { name: '到达', data: arr, color: '#8b7cff' },
        { name: '上车', data: board, color: '#5ce1ff' }
      ], { legend: true, interval: 1 });
      OR.charts.barsH(U.$('#demRank'), rank, {});

      U.$('#demDist').innerHTML = '<div style="display:flex;flex-direction:column;height:100%">' +
        '<div style="flex:1;position:relative;min-height:0"><div id="demDistW" style="position:absolute;inset:0"></div></div>' +
        '<div style="flex:1;position:relative;min-height:0;border-top:1px solid rgba(255,255,255,.04)"><div id="demDistT" style="position:absolute;inset:0"></div></div></div>';
      OR.charts.hist(U.$('#demDistW'), waitHist, { interval: 4, color: '#5ce1ff', label: function (k) { return Math.round(k / 60) + 'm'; } });
      OR.charts.hist(U.$('#demDistT'), travelHist, { interval: 4, color: '#8b7cff', label: function (k) { return Math.round(k / 60) + 'm'; } });

        fz('dem-od', 'OD 需求', 'ORIGIN–DESTINATION · ' + S.n + ' × ' + S.n + ' · 需求表', function (el) { odMatrix(el); });
      fz('dem-donut', '出站构成', 'STATUS COMPOSITION', function (el) {
        el.innerHTML = journeyStages();
      });
      fz('dem-time', '到站与上车节律', 'ARRIVALS × BOARDINGS · 15 MIN', function (el) {
        OR.charts.area(el, stageTimes(stageCount), [
          { name: '到达', data: arr, color: '#8b7cff' },
          { name: '上车', data: board, color: '#5ce1ff' },
          { name: '下车', data: alight, color: '#ffb86b' }
        ], { legend: true, interval: 0 });
      });
      fz('dem-dist', '等待 / 行程双分布', 'WAIT × TRAVEL', function (el) {
        el.innerHTML = '<div style="display:flex;height:100%;gap:14px">' +
          '<div style="flex:1;position:relative"><div id="fz-dw" style="position:absolute;inset:0"></div></div>' +
          '<div style="flex:1;position:relative"><div id="fz-dt" style="position:absolute;inset:0"></div></div></div>';
        OR.charts.hist(U.$('#fz-dw'), waitHist, { interval: 1, color: '#5ce1ff', label: function (k) { return Math.round(k / 60) + 'm'; } });
        OR.charts.hist(U.$('#fz-dt'), travelHist, { interval: 1, color: '#8b7cff', label: function (k) { return Math.round(k / 60) + 'm'; } });
      });
      fz('dem-rank', '站点上车量', 'BOARDINGS BY STATION', function (el) { OR.charts.barsH(el, rank, {}); });

      return { destroy: function () { if (od) od.destroy(); } };
    }
  };

  /* ========================================================================
     站台
     ===================================================================== */
  function facilityLegendHTML(info) {
    info = info || { real: false, source: '示意几何', count: 0 };
    return '<span class="fac-src ' + (info.real ? 'real' : 'syn') + '">' +
      '设施 · ' + U.esc(info.source) + (info.real ? ' · ' + info.count + ' 项' : '') + '</span>' +
      '<span><i class="fac-col"></i>立柱</span><span><i class="fac-esc"></i>扶梯</span><span><i class="fac-stair"></i>楼梯</span>';
  }

  R.platform = {
    render: function (root) {
      if (OR.ResultSource && !OR.ResultSource.supports('L3')) return projectionCapabilityView(root, 'platform');
      var stations = (S.traceStations.length ? S.traceStations : [5, 12, 17]);
      var station = S.traceStation && stations.indexOf(S.traceStation) >= 0 ? S.traceStation : stations[0];
      S.traceStation = station;
      var layer = S.platLayer || 'passenger';
      var meta = (S.ds.traceMeta && S.ds.traceMeta[station]) || {};
      var win = traceWindow(station);
      S.platformWindow = win;

      OR.setBoardActions('<select class="sel" id="platStation" title="选择站台">' +
        stations.map(function (s) {
          return '<option value="' + s + '" ' + (s === station ? 'selected' : '') + '>站台 ' + st2(s) + ' · 轨迹</option>';
        }).join('') + '</select>');
      var selEl = U.$('#platStation');
      if (selEl) selEl.addEventListener('change', function () {
        S.traceStation = +this.value;
        OR.go('run', 'platform');
      });

      root.innerHTML = '<div class="grid plat-grid">' +
        T({ id: 'plat-canvas', cls: 's9 plat-main', k: 'MICRO',
          title: '站台微观回放 · 社会力连续坐标', src: 'P', body: 'platCanvas' },
          '<div class="plat-hudbar">' +
            '<span>全局 <b id="platHudGlobal">—</b></span>' +
            '<span>局部 <b id="platHudLocal">—</b></span>' +
            '<span>可见乘客 <b id="platHudVisible">—</b></span>' +
            '<span>轨迹窗口 <b id="platHudWindow">—</b></span>' +
            '<span>采样 <b id="platHudSample">—</b></span>' +
            '<span class="plat-train-state" id="platHudTrain">门洞状态 —</span>' +
            '<span class="plat-layout-badge" id="platHudType">站型 —</span>' +
            '<span class="plat-layer-wrap"><i></i><select id="platLayer" title="选择站台分析层">' +
              '<option value="passenger"' + (layer === 'passenger' ? ' selected' : '') + '>轨迹 · 原始</option>' +
              '<option value="density"' + (layer === 'density' ? ' selected' : '') + '>密度 · 推导</option>' +
              '<option value="diagnosis"' + (layer === 'diagnosis' ? ' selected' : '') + '>诊断 · 推导</option>' +
            '</select></span>' +
            '<button class="plat-moment-btn" id="platMoment" type="button" title="在当前时刻打开时刻检视器">' +
              OR.icon('clock') + '<span>时刻</span></button>' +
            '<span class="plat-dot-legend"><i class="train"></i>列车 <i class="wait"></i>候车 <i class="walk"></i>行走 ' +
              '<i class="board"></i>上车 <i class="leave"></i>离站</span>' +
          '</div>' +
          '<div class="plat-canvas-host" id="platCanvasHost"></div>' +
          '<div class="plat-eventstrip" id="platEventStrip"></div>') +
        T({ id: 'plat-live', cls: 'plat-live-tile', k: 'LIVE', title: '实时读数', src: 'P', body: 'platLive' }) +
        T({ id: 'plat-pool', cls: 'plat-pool-tile', k: 'POOL', title: '在场人数趋势', src: 'P', body: 'platPool' }) +
        T({ id: 'plat-doors', cls: 'plat-doors-tile', k: 'DOORS', title: '门洞时序 · 8 门', src: 'P', body: 'platDoors' }) +
        T({ id: 'plat-mix', cls: 'plat-mix-tile', k: 'MIX', title: '当前候车时长构成', src: 'P', body: 'platMix' }) +
      '</div>';

      U.$('#platLive').innerHTML =
        '<div style="display:grid;grid-template-columns:1fr 1fr;gap:6px 10px;padding:10px 12px;height:100%;align-content:center">' +
        ['在场', '候车', '上车中', '下车中', '离站中', '车门状态'].map(function (k, i) {
          return '<div style="display:flex;flex-direction:column;gap:1px"><span style="font-size:9px;color:#5b6479">' + k + '</span>' +
            '<b id="platL' + i + '" style="font-size:19px;font-weight:300;font-variant-numeric:tabular-nums">—</b></div>';
        }).join('') +
        '</div>';

      var plat = OR.charts.platform(U.$('#platCanvasHost'), { station: station, layer: layer });
      var facLegend = document.createElement('div');
      facLegend.className = 'plat-fac-legend';
      facLegend.id = 'platFacLegend';
      facLegend.innerHTML = '<span class="fac-src">设施 · 读取中</span>' +
        '<span><i class="fac-col"></i>立柱</span><span><i class="fac-esc"></i>扶梯</span><span><i class="fac-stair"></i>楼梯</span>';
      U.$('#platCanvasHost').appendChild(facLegend);
      function renderFacilityMeta(trace) {
        var host = U.$('#platCanvasHost');
        var info = (OR.charts.platformFacilityInfo && trace) ? OR.charts.platformFacilityInfo(trace) : { real: false, source: '示意几何', count: 0 };
        if (host) host.setAttribute('data-fac-source', info.real ? 'backend' : 'schematic');
        if (host) host.setAttribute('data-fac-avoid', (plat && plat.fixtureAvoidance && plat.fixtureAvoidance()) ? 'schematic' : 'none');
        if (!facLegend) return;
        facLegend.innerHTML = facilityLegendHTML(info);
      }
      if (S.traces[station]) renderFacilityMeta(S.traces[station]);
      var domainOverlay = document.createElement('div');
      domainOverlay.className = 'plat-domain-overlay';
      domainOverlay.id = 'platDomainOverlay';
      domainOverlay.setAttribute('aria-live', 'polite');
      U.$('#platCanvasHost').appendChild(domainOverlay);
      U.on(U.$('#platCanvasHost'), 'click', '[data-plat-jump]', function (e, btn) {
        OR.Time.seek(+btn.getAttribute('data-plat-jump'), { pause: true, sync: true, toast: true });
      });
      var layerEl = U.$('#platLayer');
      if (layerEl) layerEl.addEventListener('change', function () {
        S.platLayer = this.value;
        plat.setLayer(this.value);
        OR.Router.sync();
      });
      var momentBtn = U.$('#platMoment');
      if (momentBtn) momentBtn.addEventListener('click', function () {
        OR.Moment.open('stations');
      });
      var pulse = stationPulse(U.$('#platEventStrip'));

      // 池量曲线
      var pool = ((S.ds.series && S.ds.series.data && S.ds.series.data.pool) || [])[station - 1] || [];
      var poolStep = (S.ds.series && S.ds.series.step) || 10;
      var poolCanvas = poolCurve(U.$('#platPool'), pool, poolStep);

      // 门洞时序
      var doorsCanvas = doorLanes(U.$('#platDoors'));

      // 状态构成
      var mixChart = null;
      var lastMix = 0;
      var alive = true;
      function renderMix(trace) {
        if (!trace) return;
        var t = U.clamp(S.t, trace.start, trace.end);
        var domainState = platformDomainState(S.t, S.platformWindow || traceWindow(station));
        if (domainState !== 'inside') {
          if (mixChart) mixChart.setOption({ series: [{ data: [] }], graphic: [] });
          return;
        }
        var bins = [
          { name: '< 1 min', value: 0, color: '#3ddc97' },
          { name: '1–3 min', value: 0, color: '#5ce1ff' },
          { name: '> 3 min', value: 0, color: '#ffb86b' }
        ];
        var pool = 0;
        trace.passengers.forEach(function (p) {
          if (t < p.t0 || t > (p.t1 || p.t0)) return;
          var st = OR.traceStatus(p, t);
          if (st !== 2 && st !== 3) return;
          pool++;
          var age = t - p.t0;
          if (age < 60) bins[0].value++;
          else if (age < 180) bins[1].value++;
          else bins[2].value++;
        });
        var parts = bins.filter(function (b) { return b.value > 0; });
        if (!parts.length) return;
        var data = parts.map(function (p) { return { name: p.name, value: p.value, itemStyle: { color: p.color } }; });
        if (mixChart) {
          mixChart.setOption({
            series: [{ data: data }],
            graphic: [
              { type: 'text', left: 'center', top: '37%', style: { text: U.int(pool), fill: '#e8edf7', font: '300 20px "Segoe UI",system-ui', textAlign: 'center' } },
              { type: 'text', left: 'center', top: '48%', style: { text: '候车 / 人', fill: '#5b6479', font: '8.5px "Segoe UI",system-ui', textAlign: 'center' } }
            ]
          });
          return;
        }
        mixChart = OR.charts.donut(U.$('#platMix'), parts, { centerLabel: U.int(pool), centerSub: '候车 / 人' });
      }
      OR.loadTrace(station).then(function (trace) {
        if (!alive) return;
        renderFacilityMeta(trace);
        updateLive();
        renderMix(trace);
        plat.draw();
        poolCanvas.draw();
        doorsCanvas.draw();
      }).catch(function () {});

      var lastLive = 0;
      function tick(t, dt) {
        plat.draw();
        pulse.draw();
        poolCanvas.draw();
        doorsCanvas.draw();
        if (performance.now() - lastLive > 500) {
          lastLive = performance.now();
          updateLive();
          renderMix(S.traces[station]);
        }
      }
      function updateLive() {
        var trace = S.traces[station];
        var win = S.platformWindow || traceWindow(station);
        var state = platformDomainState(S.t, win);
        var localT = state === 'before' ? win.start : (state === 'after' ? win.end : S.t);
        var effectiveT = state === 'inside' ? localT : null;
        var t = effectiveT == null ? localT : effectiveT;
        if (!trace) return;
        var poolV = 0, st = {};
        if (state === 'inside') {
          trace.passengers.forEach(function (p) {
            if (t < p.t0 || t > (p.t1 || p.t0)) return;
            poolV++;
            var s = OR.traceStatus(p, t);
            st[s] = (st[s] || 0) + 1;
          });
          var idx = Math.round(t - trace.start);
          var counts = trace.counts && trace.counts.pool;
          if (counts && counts[idx] != null) poolV = counts[idx];
        }
        var names = trace.statusNames || {};
        var map = { 2: 'w', 3: 'w', 4: 'b', 6: 'a', 7: 'l', 8: 'l' };
        var vals = [
          poolV,
          (st[2] || 0) + (st[3] || 0),
          st[4] || 0,
          st[6] || 0,
          (st[7] || 0) + (st[8] || 0),
          '—'
        ];
        // 门态
        if (state === 'inside' && trace.doorRuns && trace.doorRuns.tick) {
          var dv = 0;
          for (var i = 0; i < trace.doorRuns.tick.length; i++) if (trace.doorRuns.tick[i] <= t) dv = Math.max(trace.doorRuns.left[i], trace.doorRuns.right[i]);
          vals[5] = dv === 0 ? '关闭' : (dv === 1 ? '下车' : '上车');
        }
        vals.forEach(function (v, i) { var el = U.$('#platL' + i); if (el) el.textContent = v; });
        var hg = U.$('#platHudGlobal'), hl = U.$('#platHudLocal'), hv = U.$('#platHudVisible');
        var hw = U.$('#platHudWindow'), hs = U.$('#platHudTrain');
        var hsam = U.$('#platHudSample'), htype = U.$('#platHudType');
        if (hg) hg.textContent = 'T+' + U.clock(S.t);
        if (hl) hl.textContent = state === 'before' ? '未进入' : (state === 'after' ? '已越过' : 'T+' + U.clock(localT));
        if (hv) hv.textContent = state === 'inside' ? drawnCount(trace, t) : 0;
        if (hw) {
          hw.textContent = U.clock(trace.start).slice(0, 5) + '–' + U.clock(trace.end).slice(0, 5);
          hw.title = '轨迹窗口 ' + hw.textContent;
        }
        if (hsam) {
          var rawStep = Math.max(1, win.rawStep || 1);
          var speedVal = S.speedMode === 'max' ? S.speed : S.speed;
          var perFrame = Math.max(rawStep, Math.round(speedVal * (S.lastFrameDt || 0.016)));
          var downsampled = state === 'inside' && speedVal > 1 && perFrame > rawStep;
          hsam.textContent = state === 'inside'
            ? (downsampled ? '高倍速 · 每帧约 ' + perFrame + ' s' : '原始 ' + rawStep + ' s')
            : '窗口外 · 不绘制轨迹';
          hsam.classList.toggle('downsampled', downsampled);
          hsam.title = state === 'inside'
            ? '原始步长 ' + rawStep + ' s；播放时每帧推进约 ' + perFrame + ' s'
            : '当前全局时刻不在该站轨迹窗口内';
        }
        if (htype) {
          var rawType = String((trace.map && (trace.map.stationType || trace.map.platformType || trace.map.type)) || '').toLowerCase();
          var typeText = /混合|mixed|side-island/.test(rawType) ? '岛侧混合式' :
            (/侧|side/.test(rawType) ? '侧式' : '岛式');
          try {
            var queryType = S.platTypeOverride || (window.URLSearchParams &&
              (new URLSearchParams(window.location.search).get('ptype') ||
                new URLSearchParams(window.location.hash.split('?')[1] || '').get('ptype')));
            if (queryType) typeText = /混合|mixed/.test(queryType) ? '岛侧混合式' : (/侧|side/.test(queryType) ? '侧式' : '岛式');
          } catch (e) {}
          htype.textContent = '站型 ' + typeText;
          htype.classList.toggle('inferred', !rawType);
        htype.title = rawType ? '站台类型来自站台配置' : '站型：岛式';
        }
        if (hs) {
          var dtxt = state === 'inside' ? doorText(dvState(trace, t)) : '—';
          hs.textContent = '门洞状态 ' + dtxt;
          hs.classList.toggle('active', state === 'inside' && dtxt !== '关闭');
        }
        updateDomainOverlay(state, win);
      }

      function updateDomainOverlay(state, win) {
        var overlay = U.$('#platDomainOverlay');
        if (!overlay) return;
        if (state === 'before') {
          overlay.innerHTML = '<div class="plat-domain-msg"><b>全局时刻早于轨迹窗口</b>' +
            '<span>T+' + U.clock(S.t) + ' 早于窗口起点 T+' + U.clock(win.start) + '</span></div>' +
            '<button type="button" data-plat-jump="' + win.start + '">跳到轨迹起点</button>';
          overlay.classList.add('show');
        } else if (state === 'after') {
          overlay.innerHTML = '<div class="plat-domain-msg"><b>全局时刻已越过轨迹终点</b>' +
            '<span>T+' + U.clock(S.t) + ' 晚于窗口终点 T+' + U.clock(win.end) + '</span></div>' +
            '<button type="button" data-plat-jump="' + win.end + '">跳到轨迹终点</button>';
          overlay.classList.add('show');
        } else {
          overlay.innerHTML = '';
          overlay.classList.remove('show');
        }
      }

      function drawnCount(trace, t) {
        var n = 0;
        trace.passengers.forEach(function (p) {
          if (t >= p.t0 && t <= (p.t1 || p.t0)) n++;
        });
        return n;
      }

      function dvState(trace, t) {
        var dv = 0;
        if (trace.doorRuns && trace.doorRuns.tick) {
          for (var i = 0; i < trace.doorRuns.tick.length; i++) {
            if (trace.doorRuns.tick[i] <= t) {
              dv = Math.max(trace.doorRuns.left[i], trace.doorRuns.right[i]);
            }
          }
        }
        return dv;
      }

      function doorText(v) { return v === 0 ? '关闭' : (v === 1 ? '下车' : '上车'); }
      updateLive();

      fz('plat-canvas', '站台微观回放', 'PLATFORM ' + st2(station) + ' · SOCIAL FORCE', function (el) {
        el.innerHTML = '<div class="plat-canvas-host" style="position:absolute;inset:0"></div>';
        var fhost = U.$('.plat-canvas-host', el);
        var p = OR.charts.platform(fhost, { station: station });
        var fleg = document.createElement('div');
        fleg.className = 'plat-fac-legend';
        fleg.id = 'platFacLegendFocus';
        var curTrace = S.traces[station];
        fleg.innerHTML = facilityLegendHTML(curTrace && OR.charts.platformFacilityInfo ? OR.charts.platformFacilityInfo(curTrace) : { real: false, source: '示意几何', count: 0 });
        fhost.appendChild(fleg);
        OR.loadTrace(station).then(function (tr) {
          if (tr && OR.charts.platformFacilityInfo) fleg.innerHTML = facilityLegendHTML(OR.charts.platformFacilityInfo(tr));
        }).catch(function () {});
        var raf = OR.charts.anim(function () { p.draw(); });
      });
      fz('plat-live', '实时读数', 'LIVE COUNTERS', function (el) {
        el.innerHTML = '<div class="empty"><b>数据在站台页实时更新</b><span>拖动底部时间轴观察各状态人数变化</span></div>';
      });
      fz('plat-pool', '在场人数曲线', 'POOL · ' + st2(station) + ' STATION', function (el) {
        var c = poolCurve(el, pool, poolStep);
        var a = OR.charts.anim(function () { c.draw(); });
      });
      fz('plat-doors', '门洞时序', 'DOOR STATE · LEFT / RIGHT', function (el) {
        var c = doorLanes(el);
        var a = OR.charts.anim(function () { c.draw(); });
      });
      fz('plat-mix', '当前候车时长构成', 'WAIT AGE', function (el) {
        el.innerHTML = '<div class="empty"><b>实时构成</b><span>见站台页的环图；随全局时钟更新</span></div>';
      });

      return {
        tick: tick,
        destroy: function () { alive = false; if (plat) plat.destroy(); if (mixChart) { try { mixChart.dispose(); } catch (e) {} } }
      };
    }
  };

  /* ---------- 站台人数与列车活动带（canvas） ---------- */
  function stationPulse(el) {
    var cv = document.createElement('canvas');
    cv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%';
    el.innerHTML = ''; el.appendChild(cv);
    var ctx = cv.getContext('2d');
    var W = 1, H = 1;
    function resize() {
      var dpr = Math.min(2, devicePixelRatio || 1);
      W = Math.max(10, el.clientWidth); H = Math.max(8, el.clientHeight);
      cv.width = W * dpr; cv.height = H * dpr;
      cv.style.width = W + 'px'; cv.style.height = H + 'px';
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      draw();
    }
    U.onResize(el, resize); resize();
    function draw() {
      ctx.clearRect(0, 0, W, H);
      var trace = S.traces[S.traceStation];
      if (!trace || !trace.counts || !trace.counts.pool) return;
      var vals = trace.counts.pool;
      var max = Math.max.apply(null, vals) || 1;
      var pad = 7, top = 3, bottom = H - 5;
      var x = function (i) { return pad + i * (W - pad * 2) / Math.max(1, vals.length - 1); };
      var y = function (v) { return bottom - (v / max) * (bottom - top - 1); };
      ctx.fillStyle = 'rgba(83,216,245,.035)';
      ctx.fillRect(pad, top, W - pad * 2, bottom - top);
      ctx.beginPath();
      vals.forEach(function (v, i) {
        if (i === 0) ctx.moveTo(x(i), y(v)); else ctx.lineTo(x(i), y(v));
      });
      ctx.strokeStyle = 'rgba(83,216,245,.7)'; ctx.lineWidth = 1; ctx.stroke();
      var dr = trace.doorRuns;
      if (dr && dr.tick) {
        for (var i = 0; i < dr.tick.length; i++) {
          var t0 = Math.max(trace.start, dr.tick[i]);
          var t1 = Math.min(trace.end, dr.tick[i + 1] != null ? dr.tick[i + 1] : trace.end);
          var v = Math.max(dr.left[i], dr.right[i]);
          if (!v || t1 <= t0) continue;
          ctx.fillStyle = v === 1 ? 'rgba(242,177,92,.55)' : 'rgba(66,212,155,.55)';
          var x0 = x((t0 - trace.start) / Math.max(1, trace.end - trace.start) * (vals.length - 1));
          var x1 = x((t1 - trace.start) / Math.max(1, trace.end - trace.start) * (vals.length - 1));
          ctx.fillRect(x0, bottom - 2, Math.max(1, x1 - x0), 2);
        }
      }
      var cx = x((U.clamp(S.t, trace.start, trace.end) - trace.start) /
        Math.max(1, trace.end - trace.start) * (vals.length - 1));
      ctx.strokeStyle = 'rgba(255,255,255,.7)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(cx, 1); ctx.lineTo(cx, bottom); ctx.stroke();
      ctx.fillStyle = 'rgba(104,120,141,.85)'; ctx.font = '7px Segoe UI'; ctx.textAlign = 'left';
      ctx.fillText('人数活动带', pad + 2, 8);
      ctx.textAlign = 'right';
      ctx.fillText('绿=上车 · 橙=下车', W - pad, 8);
    }
    return { draw: draw };
  }

  /* ---------- 池量曲线（canvas） ---------- */
  function poolCurve(el, values, step) {
    step = step || 10;
    var mode = 'trend';
    var cache = null;
    var dragStart = null;
    var dragNow = null;
    var cv = document.createElement('canvas');
    cv.className = 'pool-canvas';
    var controls = document.createElement('div');
    controls.className = 'pool-toggle';
    controls.innerHTML = '<button type="button" data-pool-mode="trend" class="on">趋势</button>' +
      '<button type="button" data-pool-mode="raw">原始</button>';
    el.innerHTML = '';
    el.appendChild(cv);
    el.appendChild(controls);
    var ctx = cv.getContext('2d');
    var W = 1, H = 1;

    function smoothSeries(input) {
      var radius = Math.max(4, Math.round((step ? 45 / step : 4) * 1.4));
      var out = [];
      for (var i = 0; i < input.length; i++) {
        var from = Math.max(0, i - radius), to = Math.min(input.length - 1, i + radius);
        var sum = 0, n = 0;
        for (var j = from; j <= to; j++) { sum += input[j] || 0; n++; }
        out.push(sum / Math.max(1, n));
      }
      return out;
    }

    function decimate(input, maxPoints) {
      if (input.length <= maxPoints) return input.slice();
      var stride = Math.ceil(input.length / maxPoints);
      var out = [];
      for (var i = 0; i < input.length; i += stride) {
        var max = input[i];
        for (var j = i + 1; j < Math.min(input.length, i + stride); j++) max = Math.max(max, input[j]);
        out.push(max);
      }
      return out;
    }

    function drawSmoothLine(points, y, xFn) {
      if (points.length < 2) return;
      ctx.moveTo(xFn(0), y(points[0]));
      for (var i = 0; i < points.length - 1; i++) {
        var x0 = xFn(i), x1 = xFn(i + 1);
        var y0 = y(points[i]), y1 = y(points[i + 1]);
        var slope0 = i === 0 ? (points[1] - points[0]) : (points[i + 1] - points[i - 1]) / 2;
        var slope1 = i + 1 === points.length - 1 ? (points[i + 1] - points[i]) :
          (points[i + 2] - points[i]) / 2;
        if (slope0 * slope1 < 0) slope0 = slope1 = 0;
        ctx.bezierCurveTo(x0 + (x1 - x0) / 3, y0 + slope0 * (x1 - x0) / 3,
          x1 - (x1 - x0) / 3, y1 - slope1 * (x1 - x0) / 3, x1, y1);
      }
    }

    function peakIndexes(input, limit) {
      var peaks = [];
      for (var i = 1; i < input.length - 1; i++) {
        if (input[i] >= input[i - 1] && input[i] >= input[i + 1] && input[i] > 0) {
          peaks.push({ i: i, v: input[i] });
        }
      }
      peaks.sort(function (a, b) { return b.v - a.v; });
      return peaks.slice(0, limit || 3).sort(function (a, b) { return a.i - b.i; });
    }

    function resize() {
      var dpr = Math.min(2, devicePixelRatio || 1);
      W = Math.max(10, el.clientWidth); H = Math.max(10, el.clientHeight);
      cv.width = W * dpr; cv.height = H * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cache = null;
      draw();
    }
    U.onResize(el, resize); resize();
    controls.addEventListener('click', function (e) {
      var btn = e.target.closest ? e.target.closest('[data-pool-mode]') : null;
      if (!btn) return;
      mode = btn.getAttribute('data-pool-mode');
      controls.querySelectorAll('button').forEach(function (b) { b.classList.toggle('on', b === btn); });
      draw();
    });

    function prepareCache() {
      var traceNow = S.traces[S.traceStation];
      var traceKey = traceNow && traceNow.doorRuns && traceNow.doorRuns.tick ? traceNow.doorRuns.tick.length : 0;
      if (cache && cache.w === W && cache.h === H && cache.traceKey === traceKey) return cache;
      var max = Math.max.apply(null, values) || 1;
      var stride = Math.max(1, Math.ceil(values.length / Math.max(100, W * 1.4)));
      var viewValues = decimate(values, Math.max(100, W * 1.4));
      var smoothFull = smoothSeries(values);
      var smooth = [];
      for (var si = 0; si < smoothFull.length; si += stride) smooth.push(smoothFull[si]);
      var doorMarks = [];
      var trace = traceNow;
      if (trace && trace.doorRuns && trace.doorRuns.tick) {
        for (var di = 0; di < trace.doorRuns.tick.length; di++) {
          var dstate = Math.max(trace.doorRuns.left[di] || 0, trace.doorRuns.right[di] || 0);
          if (dstate) doorMarks.push({ t: trace.doorRuns.tick[di], state: dstate });
        }
      }
      cache = {
        w: W, h: H, traceKey: traceKey, max: max, stride: stride, viewValues: viewValues,
        smooth: smooth, peaks: peakIndexes(viewValues, 4), doorMarks: doorMarks
      };
      return cache;
    }

    function timeAt(mx) {
      var pad = 8;
      var k = U.clamp((mx - pad) / Math.max(1, W - pad * 2), 0, 1);
      return k * Math.max(0, values.length - 1) * step;
    }

    function drawSelection(data, x, pad, bottom) {
      var range = S.reviewWindow;
      if (dragStart != null && dragNow != null) {
        range = { from: Math.min(dragStart, dragNow), to: Math.max(dragStart, dragNow) };
      }
      if (!range) return;
      var total = Math.max(1, (values.length - 1) * step);
      var x0 = pad + U.clamp(range.from / total, 0, 1) * (W - pad * 2);
      var x1 = pad + U.clamp(range.to / total, 0, 1) * (W - pad * 2);
      ctx.save();
      ctx.fillStyle = 'rgba(83,215,242,.075)';
      ctx.fillRect(Math.min(x0, x1), 1, Math.abs(x1 - x0), bottom - 2);
      ctx.strokeStyle = 'rgba(83,215,242,.38)';
      ctx.setLineDash([3, 3]);
      ctx.beginPath(); ctx.moveTo(x0, 1); ctx.lineTo(x0, bottom); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(x1, 1); ctx.lineTo(x1, bottom); ctx.stroke();
      ctx.restore();
    }

    function draw() {
      ctx.clearRect(0, 0, W, H);
      if (!values.length) return;
      var pad = 8, bottom = H - 19;
      var data = prepareCache();
      var max = data.max, stride = data.stride, viewValues = data.viewValues, smooth = data.smooth;
      var n = Math.max(1, viewValues.length - 1);
      var x = function (i) { return pad + i * (W - pad * 2) / n; };
      var y = function (v) { return bottom - (v / max) * (H - 20); };
      drawSelection(data, x, pad, bottom);
      var grd = ctx.createLinearGradient(0, 0, 0, H);
      grd.addColorStop(0, 'rgba(92,225,255,.17)');
      grd.addColorStop(1, 'rgba(92,225,255,0)');
      ctx.beginPath();
      viewValues.forEach(function (v, i) { var xx = x(i), yy = y(v); if (i === 0) ctx.moveTo(xx, yy); else ctx.lineTo(xx, yy); });
      ctx.lineTo(W - pad, bottom); ctx.lineTo(pad, bottom); ctx.closePath();
      ctx.fillStyle = grd; ctx.fill();
      if (mode === 'trend') {
        // Raw samples stay visible as evidence; the stronger line is a
        // monotone trend so peaks are not invented by an overshooting spline.
        ctx.beginPath();
        viewValues.forEach(function (v, i) { var xx = x(i), yy = y(v); if (i === 0) ctx.moveTo(xx, yy); else ctx.lineTo(xx, yy); });
        ctx.strokeStyle = 'rgba(92,225,255,.18)'; ctx.lineWidth = .8; ctx.stroke();
        ctx.beginPath(); drawSmoothLine(smooth, y, x);
        ctx.strokeStyle = 'rgba(92,225,255,.88)'; ctx.lineWidth = 1.35; ctx.stroke();
      } else {
        ctx.beginPath();
        viewValues.forEach(function (v, i) { var xx = x(i), yy = y(v); if (i === 0) ctx.moveTo(xx, yy); else ctx.lineTo(xx, yy); });
        ctx.strokeStyle = 'rgba(92,225,255,.84)'; ctx.lineWidth = 1.1; ctx.stroke();
      }
      data.peaks.forEach(function (p) {
        var xx = x(p.i), yy = y(p.v);
        ctx.fillStyle = 'rgba(242,177,92,.95)';
        ctx.beginPath(); ctx.arc(xx, yy, 2.1, 0, Math.PI * 2); ctx.fill();
      });
      // Door openings are the visible trace of train arrival / departure.
      // Keep them on a thin baseline so they do not compete with the trend.
      var trace = S.traces[S.traceStation];
      if (trace && data.doorMarks.length) {
        data.doorMarks.forEach(function (mark) {
          var dx = pad + ((mark.t - trace.start) / Math.max(1, trace.end - trace.start)) * (W - pad * 2);
          ctx.fillStyle = mark.state === 1 ? 'rgba(255,184,107,.6)' : 'rgba(61,220,151,.6)';
          ctx.fillRect(dx - .5, bottom - 3, 1, 3);
        });
      }
      // 当前时刻
      var ti = (S.t / step) / stride;
      if (ti >= 0 && ti < viewValues.length) {
        var cx = x(ti);
        ctx.strokeStyle = 'rgba(255,255,255,.28)'; ctx.setLineDash([2, 2]); ctx.beginPath(); ctx.moveTo(cx, 2); ctx.lineTo(cx, bottom); ctx.stroke(); ctx.setLineDash([]);
        ctx.fillStyle = 'rgba(92,225,255,.95)'; ctx.beginPath(); ctx.arc(cx, y(viewValues[Math.round(ti)]), 2.4, 0, 7); ctx.fill();
      }
      ctx.fillStyle = 'rgba(120,133,156,.8)'; ctx.font = '8px Segoe UI'; ctx.textAlign = 'left';
      ctx.fillText('峰值 ' + max, pad + 2, 12);
      ctx.fillStyle = 'rgba(120,133,156,.56)'; ctx.font = '7px Segoe UI';
      ctx.fillText(mode === 'trend' ? '趋势 + 原始采样' : '原始采样', pad + 2, H - 4);
      ctx.textAlign = 'right'; ctx.fillText('点击定位 · 拖选时间', W - pad, H - 4);
    }

    cv.style.touchAction = 'none';
    cv.tabIndex = 0;
    cv.setAttribute('role', 'img');
    cv.setAttribute('aria-label', '在场人数趋势，支持点击定位和拖选时间范围');
    cv.addEventListener('pointerdown', function (e) {
      if (!values.length) return;
      var r = cv.getBoundingClientRect();
      dragStart = dragNow = timeAt(e.clientX - r.left);
      try { if (cv.setPointerCapture) cv.setPointerCapture(e.pointerId); } catch (err) {}
      draw();
    });
    cv.addEventListener('pointermove', function (e) {
      if (dragStart == null) return;
      var r = cv.getBoundingClientRect();
      dragNow = timeAt(e.clientX - r.left);
      draw();
    });
    cv.addEventListener('pointerup', function (e) {
      if (dragStart == null) return;
      var r = cv.getBoundingClientRect();
      dragNow = timeAt(e.clientX - r.left);
      var from = Math.min(dragStart, dragNow), to = Math.max(dragStart, dragNow);
      if (to - from < step * 1.5) {
        S.reviewWindow = null;
        OR.Time.seek(from, { pause: true, sync: true });
      } else {
        S.reviewWindow = { from: from, to: to };
        OR.emit('review-window', S.reviewWindow);
        OR.Time.seek(from, { pause: true, sync: true });
      }
      dragStart = dragNow = null;
      draw();
    });
    cv.addEventListener('pointercancel', function () { dragStart = dragNow = null; draw(); });
    cv.addEventListener('keydown', function (e) {
      if (!values.length) return;
      var delta = e.key === 'ArrowLeft' ? -step : (e.key === 'ArrowRight' ? step : 0);
      if (!delta) return;
      e.preventDefault();
      OR.Time.seek(Math.max(0, Math.min(S.maxT, S.t + delta)), { pause: true, sync: true });
    });
    return { draw: draw };
  }

  /* ---------- 门洞时序（canvas） ---------- */
  function doorLanes(el) {
    var cv = document.createElement('canvas');
    cv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%';
    el.innerHTML = ''; el.appendChild(cv);
    var ctx = cv.getContext('2d');
    var W = 1, H = 1;
    function resize() {
      var dpr = Math.min(2, devicePixelRatio || 1);
      W = Math.max(10, el.clientWidth); H = Math.max(10, el.clientHeight);
      cv.width = W * dpr; cv.height = H * dpr;
      cv.style.width = W + 'px'; cv.style.height = H + 'px';
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      draw();
    }
    U.onResize(el, resize); resize();
    function draw() {
      ctx.clearRect(0, 0, W, H);
      var trace = S.trace || S.traces[S.traceStation];
      if (!trace || !trace.doorRuns) {
        ctx.fillStyle = 'rgba(138,148,171,.7)'; ctx.font = '9px Segoe UI'; ctx.textAlign = 'center';
        ctx.fillText('轨迹加载中…', W / 2, H / 2);
        return;
      }
      var dr = trace.doorRuns, start = trace.start, end = trace.end;
      var L = 34, R = 12, T = 12, B = 16;
      var X = function (t) { return L + (t - start) / (end - start) * (W - L - R); };
      var rows = [{ k: 'left', label: '上行侧' }, { k: 'right', label: '下行侧' }];
      var rowH = (H - T - B) / rows.length;
      rows.forEach(function (r, ri) {
        var yy = T + ri * rowH;
        ctx.fillStyle = 'rgba(120,133,156,.8)'; ctx.font = '8px Segoe UI'; ctx.textAlign = 'right';
        ctx.fillText(r.label, L - 6, yy + rowH / 2 + 3);
        for (var i = 0; i < dr.tick.length; i++) {
          var t0 = dr.tick[i];
          if (t0 < start) continue;
          var t1 = dr.tick[i + 1] != null ? dr.tick[i + 1] : end;
          var state = dr[r.k][i];
          if (state === 0) continue;
          ctx.fillStyle = state === 1 ? 'rgba(255,184,107,.55)' : 'rgba(61,220,151,.55)';
          var x0 = X(t0), x1 = X(Math.min(t1, end));
          ctx.fillRect(x0, yy + 2, Math.max(1, x1 - x0), rowH - 6);
        }
      });
      var cx = X(U.clamp(S.t, start, end));
      ctx.strokeStyle = 'rgba(92,225,255,.8)'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(cx, 2); ctx.lineTo(cx, H - B); ctx.stroke();
      ctx.fillStyle = 'rgba(120,133,156,.7)'; ctx.font = '7px Segoe UI'; ctx.textAlign = 'left';
      ctx.fillText(U.clock(start).slice(0, 5), L, H - 3);
      ctx.textAlign = 'center';
      ctx.fillText(U.clock((start + end) / 2).slice(0, 5), (L + W - R) / 2, H - 3);
      ctx.textAlign = 'right';
      ctx.fillText(U.clock(end).slice(0, 5), W - R, H - 3);
      ctx.fillStyle = 'rgba(120,133,156,.62)';
      ctx.fillText('橙=下车 · 绿=上车', W - R, 10);
    }
    return { draw: draw };
  }

  /* ========================================================================
     Runtime overview: one operating-stage component, two mount sizes
     ===================================================================== */
  function registerOverviewFocuses() {
    OR.registerFocus('wall-ribbon', function () {
      return {
        title: '全线运营舞台',
        sub: 'OPERATING STAGE · ' + S.n + ' STATIONS',
        foot: '当前场景 · ' + S.n + ' 站 / ' + (S.stats.trainCount || S.trains.length) +
          ' 车次 · 列车与站台共用同次回放时刻',
        render: function (body) {
          body.classList.add('flush');
          var stage = OR.OpsStage.mount(body, {
            mode: 'focus',
            defaultSide: 'train',
            autoSelectHot: true
          });
          return stage ? stage.destroy : null;
        }
      };
    });

    OR.registerFocus('wall-heat', function () {
      return {
        title: '站台压力热区',
        sub: 'STATION PRESSURE · ' + S.n + ' × ' + S.stageCount,
        render: function (body) {
          body.innerHTML = '<div id="ops-focus-heat" style="position:absolute;inset:12px"></div>';
          var host = U.$('#ops-focus-heat', body);
          var rows = S.stationStats[0].stages.map(function (x, ci) {
            return {
              label: U.clock(ci * S.stageSec).slice(0, 5),
              values: S.stationStats.map(function (s) { return (s.stages[ci] && s.stages[ci].poolPeak) || 0; })
            };
          });
          OR.charts.heat(host, rows, {
            max: S.maxPool,
            xLabels: [1, Math.round(S.n * .25), Math.round(S.n * .5), Math.round(S.n * .75), S.n].map(function (v) {
              return 'S' + String(v).padStart(2, '0');
            }),
            tip: function (r, ci, v) {
              return r.label + ' · 站 ' + String(ci + 1).padStart(2, '0') + ' · 峰值 ' + v + ' 人';
            }
          });
        }
      };
    });

    OR.registerFocus('wall-wait', function () {
      return {
        title: '等待时长分布',
        sub: 'WAIT HISTOGRAM · 60s BINS',
        render: function (body) {
          body.innerHTML = '<div id="ops-focus-wait" style="position:absolute;inset:12px"></div>';
          var meanIdx = 0, best = 1e9;
          S.waitHist.forEach(function (r, i) {
            var d = Math.abs(r.k - (S.stats.averageWaitTime || 0));
            if (d < best) { best = d; meanIdx = i; }
          });
          OR.charts.hist(U.$('#ops-focus-wait', body), S.waitHist, {
            interval: 0, color: '#5ce1ff', unit: '人', meanIndex: meanIdx,
            label: function (k) { return Math.round(k / 60) + 'm'; },
            tipTitle: function (k) { return '等待 ' + Math.round(k / 60) + ' 分钟'; }
          });
        }
      };
    });
  }

  /* ========================================================================
     结果源：场景投影（聚合层）
     ===================================================================== */
  var PROJ_METRIC = {
    totalDeparted: { label: '完成出站', unit: '人', better: 'high', fmt: function (v) { return U.int(v); } },
    totalAbandoned: { label: '弃乘', unit: '人', better: 'low', fmt: function (v) { return U.int(v); } },
    averageWaitTime: { label: '平均候车', unit: 's', better: 'low', fmt: function (v) { return U.dec(v, 1); } },
    averageTravelTime: { label: '平均行程', unit: 's', better: 'low', fmt: function (v) { return U.int(v); } },
    peakOnboard: { label: '峰值载客', unit: '人', better: 'low', fmt: function (v) { return U.int(v); } },
    trainCount: { label: '列车数', unit: '列', better: 'high', fmt: function (v) { return U.int(v); } }
  };

  function projMetricDelta(key, base, cur) {
    if (!base) return null;
    var d = (cur - base) / Math.abs(base) * 100;
    return Math.abs(d) < 0.05 ? 0 : d;
  }

  function projMetricCardsHTML(view, keys) {
    var base = S.stats || {};
    var metrics = (view && view.metrics) || {};
    return keys.map(function (key) {
      var m = PROJ_METRIC[key];
      if (!m) return '';
      var cur = +metrics[key] || 0, b = +base[key] || 0;
      var delta = projMetricDelta(key, b, cur);
      var good = delta == null ? null : (m.better === 'high' ? delta >= 0 : delta <= 0);
      var cls = delta == null || delta === 0 ? 'flat' : (good ? 'good' : 'bad');
      var arrow = delta == null || delta === 0 ? '' : (delta > 0 ? '▲ ' : '▼ ');
      return '<div class="proj-kpi">' +
        '<div class="proj-kpi-top"><span>' + U.esc(m.label) + '</span>' +
          '<em class="proj-delta ' + cls + '">' + arrow + (delta == null ? '—' : U.signed(delta, 1) + '%') + '</em></div>' +
        '<div class="proj-kpi-val"><b>' + U.esc(m.fmt(cur)) + '</b><span>' + U.esc(m.unit) + '</span></div>' +
        '<div class="proj-kpi-base">基线 ' + U.esc(m.fmt(b)) + ' ' + U.esc(m.unit) + '</div>' +
      '</div>';
    }).join('');
  }

  function projDiffRowsHTML(view) {
    var rows = OR.ResultSource.diffRows(S.stats || {});
    return rows.map(function (r) {
      var m = PROJ_METRIC[r.key] || { fmt: function (v) { return U.int(v); }, unit: '', better: 'low' };
      var good = r.deltaPct == null ? null : (m.better === 'high' ? r.deltaPct >= 0 : r.deltaPct <= 0);
      var cls = r.deltaPct == null || r.deltaPct === 0 ? 'flat' : (good ? 'good' : 'bad');
      return '<div class="proj-compare-row">' +
        '<span class="proj-lbl">' + U.esc(r.label) + '</span>' +
        '<span class="proj-base">' + U.esc(m.fmt(r.baseline)) + '</span>' +
        '<i>→</i>' +
        '<span class="proj-cur">' + U.esc(m.fmt(r.current)) + '</span>' +
        '<span class="proj-delta ' + cls + '">' + (r.deltaPct == null ? '—' : U.signed(r.deltaPct, 1) + '%') + '</span>' +
      '</div>';
    }).join('');
  }

  function projStationBarsHTML(view, limit) {
    var list = ((view && view.stationStats) || []).slice().sort(function (a, b) { return (b.peak || 0) - (a.peak || 0); });
    if (limit) list = list.slice(0, limit);
    var max = Math.max(1, Math.max.apply(null, list.map(function (s) { return s.peak || 0; }).concat([1])));
    return list.map(function (s) {
      return '<div class="proj-st-row"><span>' + String(s.id).padStart(2, '0') + '</span>' +
        '<b class="proj-st-name">' + U.esc(stationName(s.id)) + '</b>' +
        '<i class="proj-st-bar"><em style="width:' + Math.min(100, (s.peak || 0) / max * 100).toFixed(1) + '%"></em></i>' +
        '<strong>' + U.int(s.peak || 0) + '</strong></div>';
    }).join('');
  }

  function projChangesHTML() {
    var ch = (OR.ResultSource && OR.ResultSource.changes) ? OR.ResultSource.changes() : [];
    if (!ch.length) return '<div class="proj-empty-line">当前场景与基线一致</div>';
    return ch.slice(0, 6).map(function (c) {
      return '<div class="proj-change-row"><span>' + U.esc(c.label) + '</span>' +
        '<b>' + U.esc(c.defaultDisplay) + ' → ' + U.esc(c.display) + '</b></div>';
    }).join('') + (ch.length > 6 ? '<div class="proj-empty-line">另有 ' + (ch.length - 6) + ' 项变更</div>' : '');
  }

  function bindProjActions(root) {
    U.$$('[data-proj-act]', root).forEach(function (btn) {
      btn.addEventListener('click', function () {
        var act = btn.getAttribute('data-proj-act');
        if (act === 'actual') { if (OR.ResultSource) OR.ResultSource.set('actual'); }
        else if (act === 'edit') OR.go('simulate', 'scenario');
        else if (act === 'overview') OR.go('observe', 'overview');
        else if (act === 'diagnose') OR.go('simulate', 'diagnostics');
        else if (act === 'compare') OR.go('simulate', 'runs');
        else if (act === 'submit' && OR.ScenarioDeck && OR.ScenarioDeck.submitRun) OR.ScenarioDeck.submitRun();
        else if (act === 'submit' && OR.ScenarioDeck && OR.ScenarioDeck.runParams) OR.confirmRun(OR.ScenarioDeck.runParams());
      });
    });
  }

  function projectionOverview(root) {
    var view = OR.ResultSource && OR.ResultSource.view();
    if (!view) {
      root.innerHTML = '<div class="empty" style="height:100%"><b>场景投影暂不可用</b><span>请先在“推演 / 场景”中编辑参数。</span></div>';
      return {};
    }
    root.innerHTML = '<div class="proj-view">' +
      '<div class="proj-kpis">' + projMetricCardsHTML(view, ['totalDeparted', 'averageWaitTime', 'peakOnboard', 'trainCount', 'totalAbandoned']) + '</div>' +
      '<div class="proj-grid">' +
        '<section class="proj-panel proj-span7">' +
          '<div class="proj-panel-h"><h3>指标对比 · 基线 → 场景投影</h3><span>BASELINE → PROJECTION</span></div>' +
          '<div class="proj-compare">' + projDiffRowsHTML(view) + '</div>' +
        '</section>' +
        '<section class="proj-panel proj-span5">' +
          '<div class="proj-panel-h"><h3>场景变更</h3><span>SCENARIO DIFF</span></div>' +
          '<div class="proj-changes">' + projChangesHTML() + '</div>' +
          '<div class="proj-actions">' +
            '<button type="button" class="btn primary" data-proj-act="edit">编辑场景</button>' +
            '<button type="button" class="btn" data-proj-act="actual">切换实测回放</button>' +
            '<button type="button" class="btn ghost" data-proj-act="compare">查看方案对比</button>' +
          '</div>' +
        '</section>' +
        '<section class="proj-panel proj-span7">' +
          '<div class="proj-panel-h"><h3>站台压力 · 场景投影</h3><span>STATION PEAK · PROJECTION</span></div>' +
          '<div class="proj-stations">' + projStationBarsHTML(view, 10) + '</div>' +
        '</section>' +
        '<section class="proj-panel proj-span5">' +
          '<div class="proj-panel-h"><h3>下一步</h3><span>NEXT</span></div>' +
          '<div class="proj-next">' +
            '<p>当前为场景投影的聚合结果。</p>' +
            '<p>查看车次级运行图或站台微观轨迹，可切换到实测回放，或在场景中提交推演生成完整运行。</p>' +
            '<div class="proj-actions">' +
              '<button type="button" class="btn" data-proj-act="diagnose">查看约束诊断</button>' +
              '<button type="button" class="btn ghost" data-proj-act="submit">提交推演</button>' +
            '</div>' +
          '</div>' +
        '</section>' +
      '</div>' +
    '</div>';
    bindProjActions(root);
    return {};
  }

  function projectionCapabilityView(root, kind) {
    var view = OR.ResultSource && OR.ResultSource.view();
    var platform = kind === 'platform';
    var title = platform ? '站台微观轨迹' : '线网运行图';
    var body = platform
      ? '场景投影展示站台聚合压力；逐乘客轨迹由完整运行结果提供。可以切换到实测回放，或提交推演生成完整运行后查看。'
      : '场景投影展示聚合指标；逐车运行图由车次级结果提供。可以切换到实测回放，或提交推演生成完整运行后查看。';
    root.innerHTML = '<div class="proj-cap-view">' +
      '<section class="proj-panel proj-cap-card">' +
        '<div class="proj-panel-h"><h3>' + title + '</h3><span>SCENARIO PROJECTION</span></div>' +
        '<p>' + body + '</p>' +
        '<div class="proj-actions">' +
          '<button type="button" class="btn primary" data-proj-act="actual">切换实测回放</button>' +
          '<button type="button" class="btn" data-proj-act="edit">编辑场景</button>' +
          '<button type="button" class="btn ghost" data-proj-act="overview">回到投影概览</button>' +
        '</div>' +
      '</section>' +
      (view ? '<div class="proj-kpis">' + projMetricCardsHTML(view, ['totalDeparted', 'averageWaitTime', 'peakOnboard', 'trainCount']) + '</div>' +
        '<section class="proj-panel"><div class="proj-panel-h"><h3>' + (platform ? '站台压力 · 场景投影' : '关键指标 · 场景投影') + '</h3>' +
          '<span>AGGREGATE</span></div><div class="proj-stations">' + projStationBarsHTML(view, 8) + '</div></section>' : '') +
    '</div>';
    bindProjActions(root);
    return {};
  }

  R.wall = {
    render: function (root) {
      if (OR.ResultSource && OR.ResultSource.isProjection()) return projectionOverview(root);
      registerOverviewFocuses();
      return OR.OpsStage.mount(root, {
        mode: 'overview',
        defaultSide: 'summary',
        autoSelectHot: false
      });
    }
  };
})();
