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
      '<div class="ops-summary-cons"><span>约束校核 <em class="ops-src-mini">静态/记录</em></span><b>' +
        (cc.ok || 0) + ' 正常<em> / </em>' + (cc.medium || 0) + ' 中等</b></div>' +
      '<div class="ops-summary-behavior">' +
        '<div><i class="behavior-run"></i><span>区间运行</span><b>' + snap.running + '</b></div>' +
        '<div><i class="behavior-dwell"></i><span>停站</span><b>' + snap.dwell + '</b></div>' +
        '<div><i class="behavior-hold"></i><span>待避·解释</span><b>' + snap.holding + '</b></div>' +
        '<div class="' + (snap.conflicts ? 'risk' : '') + '"><i class="behavior-risk"></i><span>静态间隔校核</span><b>' + snap.conflicts + '</b></div>' +
      '</div>' +
      '<div class="ops-infra-strip">' +
        '<div><span>折返线</span><b>' + (OR.charts.ops.lineMeta().kind === 'loop' ? 0 : 2) + '</b></div>' +
        '<div><span>停车线</span><b>' + infra.parking.length + '</b></div>' +
        '<div><span>越行线</span><b>' + infra.passing.length + '</b></div>' +
        '<em>' + (infra.supplied ? '站场数据' : '线路拓扑') + '</em>' +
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
    var empty = !!(pos && (pos.state === 'turnback-hold' || (pos.state === 'turnback' && pos.cleared)));
    var currentLabel = pos && pos.state === 'run' ? '上一站' : '当前站';
    var traceable = station && S.traceStations && S.traceStations.indexOf(station) >= 0;
    var chain = detail.chain;
    var chainSrc = chain && chain.source === 'backend' ? '后端车底链' : '按图定接续推断';
    var prevS = chain ? (chain.prevService != null ? chain.prevService : (chain.prev && chain.prev.service)) : null;
    var nextS = chain ? (chain.nextService != null ? chain.nextService : (chain.next && chain.next.service)) : null;
    var tb = chain ? chain.turnback : null;
    var tbInf = chain ? chain.turnbackInferred : null;
    var motion = detail.motion || null;
    var lastStop = detail.plan && detail.plan.stops && detail.plan.stops.length ? detail.plan.stops[detail.plan.stops.length - 1] : null;
    var endClock = lastStop ? (lastStop.depart != null ? lastStop.depart : lastStop.arrive) : null;
    var chainTB = '';
    if (tb) {
      chainTB = '<div class="ops-chain-tb">' +
        (chain.physicalTrainId || tb.physicalTrainId ? '物理车底 <b>' + U.esc(chain.physicalTrainId || tb.physicalTrainId) + '</b> · ' : '') +
        '折返站 <b>' + String(tb.station != null ? tb.station : route.end).padStart(2, '0') + '</b>' +
        (tb.track != null ? ' · 折返线 <b>' + U.esc(tb.track) + '</b>' : '') +
        (tb.arriveAt != null ? ' · 到达 ' + opsClock(tb.arriveAt) : '') +
        (tb.departAt != null ? ' → 出发 ' + opsClock(tb.departAt) : '') +
        (tb.state ? ' · ' + U.esc(tb.state) : '') +
        (tb.cleared ? ' · 已清客' : '') +
      '</div>';
    } else if (tbInf) {
      chainTB = '<div class="ops-chain-tb">折返站 <b>' + String(tbInf.station != null ? tbInf.station : route.end).padStart(2, '0') + '</b>' +
        (tbInf.arriveAt != null ? ' · 到达 ' + opsClock(tbInf.arriveAt) : '') +
        (tbInf.departAt != null ? ' → 发车 ' + opsClock(tbInf.departAt) : '') + '</div>';
    } else if (endClock != null) {
      chainTB = '<div class="ops-chain-tb">终到站 <b>' + String(route.end).padStart(2, '0') + '</b> · 终到 ' + opsClock(endClock) + '</div>';
    }
    return '<button class="ops-side-back" data-ops-summary>全线摘要</button>' +
      '<div class="ops-detail-head">' +
        '<span class="ops-kicker">TRAIN SERVICE</span>' +
        '<div><b>#' + tr.trainID + '</b><em class="st-' + (pos ? pos.state : 'off') + '">' + opsStatus(detail) + '</em></div>' +
      '</div>' +
      '<div class="ops-route-card">' +
        '<div class="ops-route-line"><span>' + String(route.start).padStart(2, '0') + '</span><i></i><span>' +
          String(route.end).padStart(2, '0') + '</span></div>' +
        '<div class="ops-route-meta"><span>' + (route.direction === 1 ? '上行' : '下行') + '</span>' +
          '<em class="' + (route.short ? 'warn' : '') + '">' + (route.short ? '短交路' : '全程') + '</em>' +
          '<small class="ops-src-mini">' + (route.source === 'backend' ? '后端路线' : '按图定') + '</small></div>' +
      '</div>' +
      '<div class="ops-track-state">' +
        '<span>线路占用</span><b>' + U.esc((detail.track && detail.track.track) || '正线') + '</b>' +
        '<em>' + U.esc((detail.track && detail.track.behavior) || opsStatus(detail)) +
          ' <small class="ops-src-mini">' + (detail.track && detail.track.source === 'inferred' ? '运行解释' : (detail.track && detail.track.source === 'backend' ? '后端' : '图定')) + '</small></em>' +
      '</div>' +
      '<div class="ops-load"><div><span>当前负载</span><b>' + U.pct(loadPct, 0) + '</b></div>' +
        '<i><b style="width:' + loadPct + '%;background:' + U.loadColor(detail.lf) + '"></b></i>' +
        '<p>' + U.int(detail.load) + ' / ' + U.int(tr.capacity) + ' 人' + (empty ? ' · 清客后空车' : '') + '</p></div>' +
      '<div class="ops-kv">' +
        '<span>' + currentLabel + '</span><b>' + (station ? String(station).padStart(2, '0') + ' · ' + U.esc(stationName(station)) : '—') + '</b>' +
        '<span>下一站</span><b>' + (next ? String(next.station).padStart(2, '0') + ' · ' + (next.arrive ? opsClock(next.arrive) : '—') : '终到') + '</b>' +
      '</div>' +
      '<button class="ops-platform-link" data-ops-platform="' + (traceable ? station : '') + '"' +
        (traceable ? '' : ' disabled') + '>' + OR.icon('platform') + '<span>查看站台微观</span><em>' +
          (traceable ? '可回放' : '聚合视图') + '</em></button>' +
      '<div class="ops-events"><div class="ops-sec"><span>临近事件</span><em>自动筛选</em></div>' +
        (detail.eventRows.length ? detail.eventRows.slice(0, 3).map(function (e) {
          return '<button data-ops-event="' + e.trainID + '"><i class="' + e.type + '"></i>' +
            '<span>' + U.esc(e.label) + '</span><b>' + opsDelta(e.t) + '</b></button>';
        }).join('') : '<div class="ops-side-empty small"><b>当前窗口无事件</b></div>') +
      '</div>' +
      '<button type="button" class="ops-adjust-btn" data-ops-adjust="' + tr.trainID + '" data-tip="打开列车调整抽屉：停运、改起终点、前后加开">' +
        OR.icon('params') + '<span>调整列车</span><em>停运 / 改起终点 / 前后加开</em></button>' +
      (motion ? '<div class="ops-motion"><div class="ops-sec"><span>运行曲线</span><em class="ta-src-tag ok">后端 trainMotion</em></div>' +
        '<div class="ops-kv">' +
          (motion.v != null ? '<span>速度</span><b>' + (+motion.v).toFixed(1) + ' m/s</b>' : '') +
          (motion.a != null ? '<span>加速度</span><b>' + (+motion.a).toFixed(2) + ' m/s²</b>' : '') +
          (motion.mode ? '<span>工况</span><b>' + U.esc(motion.mode) + '</b>' : '') +
          (motion.atpLimit != null ? '<span>ATP 限速</span><b>' + U.esc(motion.atpLimit) + ' m/s</b>' : '') +
        '</div></div>' : '') +
      '<div class="ops-chain"><div class="ops-sec"><span>运行链</span><em class="ta-src-tag ' + (chain && chain.source === 'backend' ? 'ok' : 'infer') + '">' + chainSrc + '</em></div>' +
        (prevS != null ? '<div class="ops-chain-row"><i></i><b>#' + prevS + '</b><span>上一车次</span><em>' + (chain && chain.source === 'backend' ? '车底链' : '图定接续') + '</em></div>' : '') +
        '<div class="ops-chain-row on"><i></i><b>#' + tr.trainID + '</b><span>' + route.start + '→' + route.end + '</span>' +
          '<em>' + (route.short ? '短' : '全程') + '</em></div>' +
        (nextS != null ? '<div class="ops-chain-row"><i></i><b>#' + nextS + '</b><span>折返接续</span><em>' + (chain && chain.source === 'backend' ? '下一车次' : '下一车次·推断') + '</em></div>' : '') +
        chainTB +
      '</div>';
  }

  function shellHTML(mode) {
    var overview = mode === 'overview';
    return '<div class="ops-focus ops-stage-root ops-stage-root--' + mode + '">' +
      '<div class="ops-toolbar">' +
        '<div class="ops-counters">' +
          '<div><span>运行</span><b data-count="running">—</b></div>' +
          '<div><span>停站</span><b data-count="dwell">—</b></div>' +
          '<div><span data-count-label="turnback">折返</span><b data-count="turnback">—</b></div>' +
          '<div><span>短交路</span><b data-count="short">—</b></div>' +
          '<div><span>静态校核</span><b data-count="conflicts">—</b></div>' +
        '</div>' +
        '<div class="ops-tools">' +
          '<span class="ops-scenario-tag" data-scenario-tag hidden>运行视图</span>' +
          '<span class="ops-frame-chip" data-frame-chip data-tip="当前快照与回放倍速">快照 T+—</span>' +
          '<button class="ops-tool" data-ops-act="demo" data-tip="自动演示运行链、短交路与运行解释">' + OR.icon('play') + '<span>自动演示</span></button>' +
          '<button class="ops-tool" data-ops-act="chain" data-tip="定位当前负载最高的运行链">' + OR.icon('network') + '<span>运行链</span></button>' +
          '<button class="ops-tool" data-ops-act="short" data-tip="定位短交路列车">' + OR.icon('compare') + '<span>短交路</span></button>' +
          '<button class="ops-tool" data-ops-act="turnback" data-tip="跳转到最近的折返">' + OR.icon('refresh') + '<span>折返镜头</span></button>' +
          '<button class="ops-tool" data-ops-act="hold" data-tip="按时刻表解释待避 / 越行">' + OR.icon('platform') + '<span>待避 / 越行</span></button>' +
          '<button class="ops-tool" data-ops-act="conflict" data-tip="静态校核同方向间隔、站台占用与折返喉区">' + OR.icon('alert') + '<span>静态校核</span></button>' +
          '<button class="ops-tool" data-ops-act="disturb" data-tip="切换扰动传播视图">' + OR.icon('diagnose') + '<span>扰动传播</span></button>' +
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
          '<span><i class="behavior-hold"></i>待避·解释</span><span><i class="behavior-pass"></i>越行·解释</span></div>' +
        '<div class="ops-legend-group"><b>站场配线</b><span><i class="infra-turn"></i>折返线</span>' +
          '<span><i class="infra-park"></i>停车线</span><span><i class="infra-pass"></i>越行线</span></div>' +
        '<div class="ops-legend-group"><b>事件</b><span><i class="short"></i>短交路</span>' +
          '<span><i class="conflict"></i>静态校核</span><span><i class="disturb"></i>扰动</span></div>' +
        '<div class="ops-legend-group ops-legend-source"><b>来源</b><span>接续/待避/越行：按图定推断</span><span>间隔/站台/喉区：静态校核</span></div>' +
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
      var tLabel = pick('[data-count-label="turnback"]');
      if (tLabel) {
        tLabel.textContent = snap.sourceState && snap.sourceState.turnbacks === 'backend' ? '折返' : '折返·推算';
      }
      paintFrameChip();
    }
    function baseScenarioTag() {
      return scenarioName === 'hold' ? '待避 / 越行 · 运行解释' :
        (scenarioName === 'conflict' ? '静态间隔校核' :
          (scenarioName === 'disturb' ? '扰动传播 · 运行解释' : '运行解释'));
    }
    function paintSide(detail) {
      if (!side) return;
      if (detail && scenarioName === 'hold') {
        detail.track = { behavior: '待避·解释', track: '待避线', short: !!(detail.route && detail.route.short), source: 'inferred' };
      }
      side.innerHTML = sideMode === 'summary' ? summaryHTML() : detailHTML(detail);
      U.attachTips(side);
    }
    function setScenario(name, force) {
      scenarioName = !force && scenarioName === name ? null : name;
      if (chart) chart.setScenario(scenarioName);
      if (scenarioTag) {
        scenarioTag.hidden = !scenarioName;
        scenarioTag.textContent = baseScenarioTag();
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
      var tbList = S.ds && Array.isArray(S.ds.turnbacks) ? S.ds.turnbacks : null;
      if (tbList) {
        var bestTb = null, bestD = Infinity;
        tbList.forEach(function (tb) {
          if (!tb) return;
          var at = tb.arriveAt != null ? +tb.arriveAt : (tb.departAt != null ? +tb.departAt : null);
          if (at == null || at < S.t - 20) return;
          var d = at - S.t;
          if (d < bestD) { bestD = d; bestTb = tb; }
        });
        if (bestTb) {
          var bt = bestTb.arriveAt != null ? +bestTb.arriveAt : +bestTb.departAt;
          OR.Time.seek(Math.max(0, bt), { pause: true, sync: false });
          var sid = bestTb.fromService != null ? +bestTb.fromService : (bestTb.service != null ? +bestTb.service : null);
          if (sid != null) selectTrain(sid);
        }
        return;
      }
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
        if (scenarioName) scenarioTag.textContent = baseScenarioTag();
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
        { label: '待避 / 越行·解释', run: showHoldScenario },
        { label: '静态校核', run: showConflictScenario },
        { label: '扰动传播·解释', run: function () { setScenario('disturb', true); } },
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
          scenarioTag.textContent = '自动演示 ' + index + '/' + steps.length + ' · ' + step.label;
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
      var adjustBtn = e.target.closest ? e.target.closest('[data-ops-adjust]') : null;
      if (adjustBtn && OR.TrainActions) {
        OR.TrainActions.open(+adjustBtn.getAttribute('data-ops-adjust'));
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
