/* ============================================================================
   ops-stage.js - reusable full-line operating stage
   Used by both the overview page and the focused presentation layer.
   ========================================================================== */
(function () {
  'use strict';
  var OR = window.OR, U = OR.U, S = OR.S;
  var Stage = OR.OpsStage = {};

  function stationName(id) {
    var line = S.ds && S.ds.config && S.ds.config.line;
    var arr = (line && line.stations) || [];
    for (var i = 0; i < arr.length; i++) {
      if (+arr[i].id === +id) return arr[i].name || ('站 ' + id);
    }
    return '站 ' + String(id).padStart(2, '0');
  }
  function opsStatus(detail) {
    if (!detail || !detail.pos) return '未在运行';
    if (detail.track && detail.track.behavior) return detail.track.behavior;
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
  function pickHot(snapshot) {
    return (snapshot.active || []).slice().sort(function (a, b) {
      return (b.train.lf || 0) - (a.train.lf || 0);
    })[0] || null;
  }

  function summaryHTML() {
    var cc = (S.conflicts && S.conflicts.counts) || {};
    var busiest = S.busiest || { id: 1, peak: 0 };
    var snap = OR.charts.ops.snapshot(S.t);
    var infra = OR.charts.ops.infrastructure();
    return '<div class="ops-detail-head">' +
        '<span class="ops-kicker">LINE SUMMARY</span>' +
        '<div><b>全线</b><em>实时摘要</em></div>' +
      '</div>' +
      '<div class="ops-summary-grid">' +
        '<div><span>完成出站</span><b>' + U.int(S.stats.totalDeparted || 0) + '</b><em>' + U.pct(S.completion || 0) + '</em></div>' +
        '<div><span>平均候车</span><b>' + (S.stats.averageWaitTime || 0).toFixed(1) + '</b><em>s</em></div>' +
        '<div><span>峰值载客</span><b>' + U.int(S.stats.peakOnboard || 0) + '</b><em>人</em></div>' +
        '<div><span>弃乘</span><b>' + U.int(S.stats.totalAbandoned || 0) + '</b><em>' + U.pct(S.abandonRate || 0) + '</em></div>' +
      '</div>' +
      '<div class="ops-summary-cons"><span>约束状态</span><b>' +
        (cc.ok || 0) + ' 正常<em> / </em>' + (cc.medium || 0) + ' 中等</b></div>' +
      '<div class="ops-summary-behavior">' +
        '<div><i class="behavior-run"></i><span>区间运行</span><b>' + snap.running + '</b></div>' +
        '<div><i class="behavior-dwell"></i><span>停站</span><b>' + snap.dwell + '</b></div>' +
        '<div><i class="behavior-hold"></i><span>待避</span><b>' + snap.holding + '</b></div>' +
        '<div class="' + (snap.conflicts ? 'risk' : '') + '"><i class="behavior-risk"></i><span>间隔冲突</span><b>' + snap.conflicts + '</b></div>' +
      '</div>' +
      '<div class="ops-infra-strip">' +
        '<div><span>折返线</span><b>' + (OR.charts.ops.lineMeta().kind === 'loop' ? 0 : 2) + '</b></div>' +
        '<div><span>停车线</span><b>' + infra.parking.length + '</b></div>' +
        '<div><span>越行线</span><b>' + infra.passing.length + '</b></div>' +
        '<em>' + (infra.supplied ? '站场数据' : '机制示意') + '</em>' +
      '</div>' +
      '<div class="ops-summary-entry">' +
        '<button data-focus="wall-heat" data-tip="查看全线站台压力热区">' +
          '<span>站台压力</span><b>' + String(busiest.id).padStart(2, '0') + ' · ' + U.esc(stationName(busiest.id)) + '</b><em>' + busiest.peak + ' 人</em></button>' +
        '<button data-focus="wall-wait" data-tip="查看等待时长分布">' +
          '<span>等待分布</span><b>' + S.waitHist.length + ' 个区间</b><em>' + (S.stats.averageWaitTime || 0).toFixed(1) + ' s</em></button>' +
      '</div>' +
      '<div class="ops-summary-note"><span>当前时刻</span><b>' + opsClock(S.t) + '</b></div>';
  }

  function detailHTML(detail) {
    if (!detail) return summaryHTML();
    var tr = detail.train, route = detail.route, pos = detail.pos, next = detail.next;
    var station = pos ? Math.round(pos.station) : (detail.stop && detail.stop.station);
    var loadPct = U.clamp(detail.lf * 100, 0, 100);
    var currentLabel = pos && pos.state === 'run' ? '上一站' : '当前站';
    var traceable = station && S.traceStations && S.traceStations.indexOf(station) >= 0;
    return '<button class="ops-side-back" data-ops-summary>全线摘要</button>' +
      '<div class="ops-detail-head">' +
        '<span class="ops-kicker">TRAIN SERVICE</span>' +
        '<div><b>#' + tr.trainID + '</b><em class="st-' + (pos ? pos.state : 'off') + '">' + opsStatus(detail) + '</em></div>' +
      '</div>' +
      '<div class="ops-route-card">' +
        '<div class="ops-route-line"><span>' + String(route.start).padStart(2, '0') + '</span><i></i><span>' +
          String(route.end).padStart(2, '0') + '</span></div>' +
        '<div class="ops-route-meta"><span>' + (route.direction === 1 ? '上行' : '下行') + '</span>' +
          '<em class="' + (route.short ? 'warn' : '') + '">' + (route.short ? '短交路' : '全程') + '</em></div>' +
      '</div>' +
      '<div class="ops-track-state">' +
        '<span>线路占用</span><b>' + U.esc((detail.track && detail.track.track) || '正线') + '</b>' +
        '<em>' + U.esc((detail.track && detail.track.behavior) || opsStatus(detail)) + '</em>' +
      '</div>' +
      '<div class="ops-load"><div><span>当前负载</span><b>' + U.pct(loadPct, 0) + '</b></div>' +
        '<i><b style="width:' + loadPct + '%;background:' + U.loadColor(detail.lf) + '"></b></i>' +
        '<p>' + U.int(detail.load) + ' / ' + U.int(tr.capacity) + ' 人</p></div>' +
      '<div class="ops-kv">' +
        '<span>' + currentLabel + '</span><b>' + (station ? String(station).padStart(2, '0') + ' · ' + U.esc(stationName(station)) : '—') + '</b>' +
        '<span>下一站</span><b>' + (next ? String(next.station).padStart(2, '0') + ' · ' + (next.arrive ? opsClock(next.arrive) : '—') : '终到') + '</b>' +
      '</div>' +
      '<button class="ops-platform-link" data-ops-platform="' + (traceable ? station : '') + '"' +
        (traceable ? '' : ' disabled') + '>' + OR.icon('platform') + '<span>查看站台微观</span><em>' +
        (traceable ? '可回放' : '该站无轨迹') + '</em></button>' +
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

  function shellHTML(mode) {
    var overview = mode === 'overview';
    return '<div class="ops-focus ops-stage-root ops-stage-root--' + mode + '">' +
      '<div class="ops-toolbar">' +
        '<div class="ops-counters">' +
          '<div><span>运行</span><b data-count="running">—</b></div>' +
          '<div><span>停站</span><b data-count="dwell">—</b></div>' +
          '<div><span>折返</span><b data-count="turnback">—</b></div>' +
          '<div><span>短交路</span><b data-count="short">—</b></div>' +
          '<div><span>冲突</span><b data-count="conflicts">—</b></div>' +
        '</div>' +
        '<div class="ops-tools">' +
          '<span class="ops-scenario-tag" data-scenario-tag hidden>机制示意</span>' +
          '<span class="ops-frame-chip" data-frame-chip data-tip="动画只表达空间关系；高倍速时以计数和状态带为准">快照 T+—</span>' +
          '<button class="ops-tool" data-ops-act="demo" data-tip="自动演示运行链、短交路、折返、避让和扰动">' + OR.icon('play') + '<span>自动演示</span></button>' +
          '<button class="ops-tool" data-ops-act="chain" data-tip="定位当前负载最高的运行链">' + OR.icon('network') + '<span>运行链</span></button>' +
          '<button class="ops-tool" data-ops-act="short" data-tip="定位短交路列车">' + OR.icon('compare') + '<span>短交路</span></button>' +
          '<button class="ops-tool" data-ops-act="turnback" data-tip="跳转到最近的折返">' + OR.icon('refresh') + '<span>折返镜头</span></button>' +
          '<button class="ops-tool" data-ops-act="hold" data-tip="切换待避线与正线越行机制示意">' + OR.icon('platform') + '<span>待避 / 越行</span></button>' +
          '<button class="ops-tool" data-ops-act="conflict" data-tip="校核同方向列车间隔和折返喉区占用">' + OR.icon('alert') + '<span>冲突校核</span></button>' +
          '<button class="ops-tool" data-ops-act="disturb" data-tip="切换扰动传播示意">' + OR.icon('diagnose') + '<span>扰动传播</span></button>' +
          '<button class="ops-tool ops-side-toggle" data-ops-act="side" data-tip="打开或关闭摘要侧栏">' + OR.icon('info') + '<span>详情</span></button>' +
          (overview ? '<button class="ops-tool" data-focus="wall-ribbon" data-tip="全屏演示运营舞台">' + OR.icon('expand') + '<span>全屏</span></button>' : '') +
        '</div>' +
      '</div>' +
      '<div class="ops-main">' +
        '<div class="ops-stage" data-stage></div>' +
        '<aside class="ops-side" data-side></aside>' +
      '</div>' +
      '<div class="ops-legend">' +
        '<div class="ops-legend-group"><b>线别</b><span><i class="up"></i>上行</span><span><i class="down"></i>下行</span></div>' +
        '<div class="ops-legend-group"><b>列车行为</b><span><i class="behavior-run"></i>运行</span>' +
          '<span><i class="behavior-dwell"></i>停站</span><span><i class="behavior-turn"></i>折返</span>' +
          '<span><i class="behavior-hold"></i>待避</span><span><i class="behavior-pass"></i>越行</span></div>' +
        '<div class="ops-legend-group"><b>站场配线</b><span><i class="infra-turn"></i>折返线</span>' +
          '<span><i class="infra-park"></i>停车线</span><span><i class="infra-pass"></i>越行线</span></div>' +
        '<div class="ops-legend-group"><b>事件</b><span><i class="short"></i>短交路</span>' +
          '<span><i class="conflict"></i>间隔冲突</span><span><i class="disturb"></i>扰动</span></div>' +
        '<div class="ops-legend-group"><b>口径</b><span><i class="origin raw"></i>原始</span>' +
          '<span><i class="origin derived"></i>推导</span><span data-tip="当前数据集未提供预测结果"><i class="origin forecast"></i>预测</span>' +
          '<span><i class="origin mechanism"></i>机制示意</span></div>' +
      '</div>' +
    '</div>';
  }

  Stage.mount = function (container, opts) {
    if (!container) return null;
    opts = opts || {};
    var mode = opts.mode || 'overview';
    var snapshot = OR.charts.ops.snapshot(S.t);
    var selectedId = opts.selectedId || null;
    if (!selectedId && opts.autoSelectHot !== false) {
      var initial = pickHot(snapshot);
      selectedId = initial ? initial.train.trainID : null;
    }
    var sideMode = opts.defaultSide || (selectedId ? 'train' : 'summary');
    var scenarioName = null;
    var demoTimer = null;
    var demoOn = false;

    container.innerHTML = shellHTML(mode);
    var root = container.querySelector('.ops-stage-root');
    var stageHost = container.querySelector('[data-stage]');
    var side = container.querySelector('[data-side]');
    var scenarioTag = container.querySelector('[data-scenario-tag]');
    var chart = null;

    function pick(selector) { return root ? root.querySelector(selector) : null; }
    function paintFrameChip() {
      var chip = pick('[data-frame-chip]');
      if (!chip) return;
      var speed = S.speedMode === 'max' ? S.speed : S.speed;
      var perFrame = Math.max(1, Math.round(speed * (S.lastFrameDt || 0.016)));
      var label = OR.speedLabel();
      chip.textContent = '快照 T+' + U.clock(S.t) + ' · ' + label +
        (speed > 1 ? ' · 每帧约 ' + perFrame + ' s' : ' · 原始 1 s');
      chip.classList.toggle('fast', speed > 1);
    }
    function paintCounts(snap) {
      if (!snap) return;
      ['running', 'dwell', 'turnback', 'short', 'conflicts'].forEach(function (key) {
        var el = pick('[data-count="' + key + '"]');
        if (el) el.textContent = snap[key];
      });
      paintFrameChip();
    }
    function paintSide(detail) {
      if (!side) return;
      if (detail && scenarioName === 'hold') {
        detail.track = { behavior: '待避', track: '待避线', short: !!(detail.route && detail.route.short) };
      }
      side.innerHTML = sideMode === 'summary' ? summaryHTML() : detailHTML(detail);
      U.attachTips(side);
    }
    function setScenario(name, force) {
      scenarioName = !force && scenarioName === name ? null : name;
      if (chart) chart.setScenario(scenarioName);
      if (scenarioTag) {
        scenarioTag.hidden = !scenarioName;
        scenarioTag.textContent = scenarioName === 'hold' ? '机制示意 · 待避 / 越行' :
          (scenarioName === 'conflict' ? '推导 · 间隔校核' :
            (scenarioName === 'disturb' ? '机制示意 · 扰动' : '机制示意'));
      }
      Array.prototype.forEach.call(root.querySelectorAll('[data-ops-act="hold"],[data-ops-act="conflict"],[data-ops-act="disturb"]'), function (btn) {
        var act = btn.getAttribute('data-ops-act');
        btn.classList.toggle('on', (scenarioName === 'hold' && act === 'hold') ||
          (scenarioName === 'conflict' && act === 'conflict') ||
          (scenarioName === 'disturb' && act === 'disturb'));
      });
    }
    function selectTrain(id) {
      if (!id) return;
      selectedId = +id;
      sideMode = 'train';
      if (chart) chart.select(selectedId);
      paintSide(OR.charts.ops.detail(selectedId, S.t));
    }
    function showSummary() {
      selectedId = null;
      sideMode = 'summary';
      if (chart) chart.select(null);
      paintSide(null);
    }
    function selectHotTrain() {
      var hot = pickHot(OR.charts.ops.snapshot(S.t));
      if (hot) selectTrain(hot.train.trainID);
    }
    function pickMovementPair(kind) {
      var active = OR.charts.ops.snapshot(S.t).active || [];
      var best = null, bestGap = Infinity;
      active.forEach(function (item) {
        if (!item.route || item.pos.state === 'turnback') return;
        active.forEach(function (other) {
          if (other.train.trainID === item.train.trainID || !other.route) return;
          if (other.route.direction !== item.route.direction) return;
          var ahead = item.route.direction === 1 ?
            other.pos.station > item.pos.station :
            other.pos.station < item.pos.station;
          if (!ahead) return;
          var gap = Math.abs(other.pos.station - item.pos.station);
          if (gap < bestGap) {
            bestGap = gap;
            best = item;
          }
        });
      });
      if (best) selectTrain(best.train.trainID);
      return !!best;
    }
    function showHoldScenario() {
      var picked = pickMovementPair('hold');
      setScenario('hold', true);
      if (picked && sideMode === 'train') paintSide(OR.charts.ops.detail(selectedId, S.t));
    }
    function showConflictScenario() {
      var picked = pickMovementPair('conflict');
      setScenario('conflict', true);
      if (picked && sideMode === 'train') paintSide(OR.charts.ops.detail(selectedId, S.t));
    }
    function pickShortTrain() {
      var snap = OR.charts.ops.snapshot(S.t);
      var rows = snap.active.filter(function (x) { return x.route && x.route.short; })
        .sort(function (a, b) { return (b.train.lf || 0) - (a.train.lf || 0); });
      var row = rows[0];
      if (rows.length > 1 && row.train.trainID === selectedId) row = rows[1];
      if (!row) {
        var candidates = [];
        S.trains.forEach(function (tr) {
          var plan = S.actualById[tr.trainID] || S.planById[tr.trainID];
          var route = OR.charts.ops.route(tr);
          if (!plan || !route || !route.short || plan.stops[0].arrive < S.t) return;
          candidates.push({ tr: tr, t: plan.stops[0].arrive });
        });
        candidates.sort(function (a, b) { return a.t - b.t; });
        if (candidates[0]) {
          OR.Time.seek(candidates[0].t, { pause: true, sync: false });
          row = { train: candidates[0].tr };
        }
      }
      if (row) selectTrain(row.train.trainID);
    }
    function nearestTurnback() {
      var best = null, bestT = Infinity;
      S.trains.forEach(function (tr) {
        var plan = S.actualById[tr.trainID] || S.planById[tr.trainID];
        if (!plan || !plan.stops || !plan.stops.length) return;
        var last = plan.stops[plan.stops.length - 1];
        if (last.arrive < S.t - 20 || last.arrive >= bestT) return;
        best = {
          id: tr.trainID,
          t: last.arrive + Math.max(2, (last.depart - last.arrive) * .55)
        };
        bestT = last.arrive;
      });
      if (!best) return;
      OR.Time.seek(Math.max(0, best.t), { pause: true, sync: false });
      selectTrain(best.id);
    }
    function stopDemo() {
      demoOn = false;
      if (demoTimer) clearTimeout(demoTimer);
      demoTimer = null;
      var btn = pick('[data-ops-act="demo"]');
      if (btn) btn.classList.remove('on');
      if (scenarioTag) {
        scenarioTag.hidden = !scenarioName;
        if (scenarioName) scenarioTag.textContent = scenarioName === 'hold' ? '机制示意 · 待避 / 越行' :
          (scenarioName === 'conflict' ? '推导 · 间隔校核' : '机制示意 · 扰动');
      }
    }
    function startDemo() {
      if (demoOn) { stopDemo(); return; }
      demoOn = true;
      var btn = pick('[data-ops-act="demo"]');
      if (btn) btn.classList.add('on');
      var steps = [
        { label: '运行链', run: selectHotTrain },
        { label: '短交路', run: pickShortTrain },
        { label: '折返', run: nearestTurnback },
        { label: '待避 / 越行', run: showHoldScenario },
        { label: '冲突校核', run: showConflictScenario },
        { label: '扰动传播', run: function () { setScenario('disturb', true); } },
        { label: '全线摘要', run: function () { setScenario(null, true); showSummary(); } }
      ];
      var index = 0;
      function next() {
        if (!demoOn || !root || !root.isConnected) { stopDemo(); return; }
        if (index >= steps.length) { stopDemo(); return; }
        var step = steps[index++];
        step.run();
        if (scenarioTag) {
          scenarioTag.hidden = false;
          scenarioTag.textContent = '演示 ' + index + '/' + steps.length + ' · ' + step.label;
        }
        demoTimer = setTimeout(next, 2300);
      }
      next();
    }

    function wire(act, fn) {
      var el = pick('[data-ops-act="' + act + '"]');
      if (el) el.addEventListener('click', fn);
    }
    wire('demo', startDemo);
    wire('chain', function () { setScenario(null); selectHotTrain(); });
    wire('short', pickShortTrain);
    wire('turnback', nearestTurnback);
    wire('hold', function () {
      if (scenarioName === 'hold') setScenario(null, true);
      else showHoldScenario();
    });
    wire('conflict', function () {
      if (scenarioName === 'conflict') setScenario(null, true);
      else showConflictScenario();
    });
    wire('disturb', function () { setScenario('disturb'); });
    wire('side', function () { root.classList.toggle('show-side'); });
    side.addEventListener('click', function (e) {
      var summary = e.target.closest ? e.target.closest('[data-ops-summary]') : null;
      if (summary) { showSummary(); return; }
      var platformLink = e.target.closest ? e.target.closest('[data-ops-platform]') : null;
      if (platformLink && platformLink.getAttribute('data-ops-platform')) {
        OR.go('run', 'platform', { station: +platformLink.getAttribute('data-ops-platform') });
        return;
      }
      var eventBtn = e.target.closest ? e.target.closest('[data-ops-event]') : null;
      if (eventBtn) selectTrain(+eventBtn.getAttribute('data-ops-event'));
    });

    chart = OR.charts.ribbon(stageHost, {
      mode: 'focus',
      routeBands: mode !== 'overview',
      showLoopLabels: mode === 'focus',
      selected: selectedId,
      onSelect: selectTrain,
      onScene: function (scene) {
        paintCounts(scene.snapshot);
        if (sideMode === 'train' && scene.detail) paintSide(scene.detail);
      }
    });
    paintCounts(snapshot);
    paintFrameChip();
    paintSide(selectedId ? OR.charts.ops.detail(selectedId, S.t) : null);

    return {
      selectTrain: selectTrain,
      showSummary: showSummary,
      setScenario: setScenario,
      startDemo: startDemo,
      destroy: function () {
        stopDemo();
        if (chart) chart.destroy();
        chart = null;
      }
    };
  };
})();
