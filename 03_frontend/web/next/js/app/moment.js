/* ============================================================================
   moment.js - 单一时刻的全景检视器
   ========================================================================== */
(function () {
  'use strict';
  var OR = window.OR, U = OR.U, S = OR.S;
  var activeTab = 'overview';
  var bound = false;

  function stationName(id) {
    var rows = (((S.ds || {}).config || {}).line || {}).stations || [];
    var row = rows.filter(function (s) { return +s.id === +id; })[0];
    return row && row.name ? row.name : '站台 ' + String(id).padStart(2, '0');
  }

  function trainState(tr, t) {
    var p = S.actualById && S.actualById[tr.trainID];
    if (!p || !p.stops || !p.stops.length) return null;
    var stops = p.stops;
    var rec = {};
    (tr.stops || []).forEach(function (x) { rec[x.station] = x; });
    if (t < stops[0].arrive || t > stops[stops.length - 1].depart) return null;
    for (var i = 0; i < stops.length; i++) {
      var st = stops[i];
      if (t >= st.arrive && t <= st.depart) {
        var local = rec[st.station] || {};
        return {
          train: tr, status: '停站', station: st.station, next: i + 1 < stops.length ? stops[i + 1].station : null,
          load: local.onboard || st.onboard || 0, capacity: tr.capacity || 1,
          delay: (st.arrive || 0) - ((st.planArrive != null) ? st.planArrive : st.arrive)
        };
      }
      if (i + 1 < stops.length && t > st.depart && t < stops[i + 1].arrive) {
        var a = rec[st.station] || {};
        var b = rec[stops[i + 1].station] || {};
        return {
          train: tr, status: '区间运行', station: st.station, next: stops[i + 1].station,
          load: Math.round((a.onboard || 0) + ((b.onboard || 0) - (a.onboard || 0)) *
            U.clamp((t - st.depart) / Math.max(1, stops[i + 1].arrive - st.depart), 0, 1)),
          capacity: tr.capacity || 1, delay: 0
        };
      }
    }
    return null;
  }

  function activeTrains(t) {
    var rows = [];
    (S.trains || []).forEach(function (tr) {
      var st = trainState(tr, t);
      if (st) rows.push(st);
    });
    return rows.sort(function (a, b) { return b.load / Math.max(1, b.capacity) - a.load / Math.max(1, a.capacity); });
  }

  function poolAt(t) {
    var series = (S.ds && S.ds.series) || {};
    var values = (series.data && series.data.pool) || [];
    var step = series.step || 10;
    var idx = U.clamp(Math.round(t / step), 0, Math.max(0, (values[0] || []).length - 1));
    return (S.stations || []).map(function (id, i) {
      return { id: id, name: stationName(id), value: values[i] ? (values[i][idx] || 0) : 0 };
    }).sort(function (a, b) { return b.value - a.value; });
  }

  function windowStats() {
    if (!S.reviewWindow) return null;
    var from = Math.max(0, Math.min(S.reviewWindow.from, S.reviewWindow.to));
    var to = Math.min(S.maxT, Math.max(S.reviewWindow.from, S.reviewWindow.to));
    var series = (S.ds && S.ds.series) || {};
    var rows = (series.data && series.data.pool) || [];
    var step = series.step || 10;
    var i0 = U.clamp(Math.floor(from / step), 0, Math.max(0, ((rows[0] || []).length - 1)));
    var i1 = U.clamp(Math.ceil(to / step), i0, Math.max(0, ((rows[0] || []).length - 1)));
    var peak = 0, peakIndex = i0, peakStation = 0;
    rows.forEach(function (row, stationIndex) {
      for (var i = i0; i <= i1; i++) {
        if ((row[i] || 0) > peak) {
          peak = row[i] || 0;
          peakIndex = i;
          peakStation = (S.stations || [])[stationIndex] || stationIndex + 1;
        }
      }
    });
    var eventCount = OR.Time.events().filter(function (e) { return e.t >= from && e.t <= to; }).length;
    return { from: from, to: to, peak: peak, peakStation: peakStation, peakT: peakIndex * step, eventCount: eventCount };
  }

  function windowBlock() {
    var w = windowStats();
    if (!w) return '';
    return '<div class="moment-window">' +
      '<div><span>分析窗口</span><b>T+' + OR.Time.clock(w.from) + ' – T+' + OR.Time.clock(w.to) + '</b></div>' +
      '<div><span>窗口峰值</span><b>' + U.int(w.peak) + ' 人</b><em>' + U.esc(stationName(w.peakStation)) + '</em></div>' +
      '<div><span>事件</span><b>' + w.eventCount + ' 个</b><em>窗口内</em></div>' +
      '<button class="moment-window-export" data-export-window title="导出分析窗口">' + OR.icon('download') + '</button>' +
      '</div>';
  }

  function stageMetricAt(t, metric) {
    var ci = U.clamp(Math.floor(t / (S.stageSec || 900)), 0, Math.max(0, S.stageCount - 1));
    return (S.stationStats || []).reduce(function (sum, st) {
      return sum + (((st.stages || [])[ci] || {})[metric] || 0);
    }, 0);
  }

  function nearEvents(t) {
    var events = OR.Time.events();
    return events.filter(function (e) { return Math.abs(e.t - t) <= 300; }).slice(0, 40);
  }

  function kpi(label, value, sub) {
    return '<div class="moment-kpi"><span>' + U.esc(label) + '</span><b>' + U.esc(String(value)) +
      '</b><em>' + U.esc(sub || '') + '</em></div>';
  }

  function overview(t) {
    var trains = activeTrains(t);
    var pool = poolAt(t);
    var totalPool = pool.reduce(function (s, x) { return s + x.value; }, 0);
    var drafts = OR.Interventions.list().filter(function (d) {
      return d.enabled !== false && d.effectiveAt <= t && (d.endAt == null || d.endAt > t);
    });
    return '<div class="moment-overview">' +
      '<div class="moment-kpis">' +
        kpi('活动列车', trains.length, '列') +
        kpi('站台在场', U.int(totalPool), '人') +
        kpi('当前阶段上车', U.int(stageMetricAt(t, 'boardings')), '人') +
        kpi('启用干预', drafts.length, '条草稿') +
      '</div>' +
      '<div class="moment-sec"><span>压力站点</span><em>TOP 6</em></div>' +
      '<div class="moment-rank">' + pool.slice(0, 6).map(function (s) {
        var max = Math.max(1, pool[0].value);
        return '<div><span>' + U.esc(s.name) + '</span><i><b style="width:' + (s.value / max * 100) + '%"></b></i><em>' + s.value + '</em></div>';
      }).join('') + '</div>' +
      '<div class="moment-sec"><span>活动列车</span><em>按负载</em></div>' +
      '<div class="moment-trains compact">' + trains.slice(0, 6).map(function (x) {
        var pct = x.load / Math.max(1, x.capacity) * 100;
        return '<div><b>#' + x.train.trainID + '</b><span>' + x.status + ' · ' + stationName(x.station) +
          (x.next ? ' → ' + stationName(x.next) : '') + '</span><em class="' + (pct > 85 ? 'hot' : '') + '">' +
          U.int(x.load) + ' / ' + U.int(x.capacity) + '</em></div>';
      }).join('') + '</div></div>';
  }

  function trainsView(t) {
    var rows = activeTrains(t);
    return '<div class="moment-table-h"><span>当前活动列车</span><b>' + rows.length + '</b></div>' +
      '<div class="moment-train-list">' + rows.slice(0, 60).map(function (x) {
        var pct = x.load / Math.max(1, x.capacity) * 100;
        return '<button class="moment-train-row" data-moment-train="' + x.train.trainID + '">' +
          '<b>#' + x.train.trainID + '</b><span>' + x.status + ' · ' + stationName(x.station) + '</span>' +
          '<i><em style="width:' + Math.min(100, pct) + '%"></em></i><strong>' + Math.round(pct) + '%</strong></button>';
      }).join('') + '</div>';
  }

  function stationsView(t) {
    var rows = poolAt(t);
    return '<div class="moment-table-h"><span>站台在场人数</span><b>' + rows.reduce(function (s, x) { return s + x.value; }, 0) + '</b></div>' +
      '<div class="moment-station-list">' + rows.slice(0, 40).map(function (s) {
        return '<button class="moment-station-row" data-moment-station="' + s.id + '">' +
          '<b>' + String(s.id).padStart(2, '0') + '</b><span>' + U.esc(s.name) + '</span><strong>' + s.value + '</strong></button>';
      }).join('') + '</div>';
  }

  function eventsView(t) {
    var rows = nearEvents(t);
    var drafts = OR.Interventions.list();
    return '<div class="moment-table-h"><span>附近事件</span><em>前后 5 分钟</em></div>' +
      '<div class="moment-event-list">' + (rows.length ? rows.map(function (e) {
        return '<button data-moment-time="' + e.t + '"><i class="' + e.kind + '"></i><span>' + U.esc(e.title) +
          '</span><b>T+' + OR.Time.clock(e.t).slice(0, 5) + '</b></button>';
      }).join('') : '<div class="muted-box">当前时段没有事件</div>') + '</div>' +
      '<div class="moment-table-h"><span>全部参数草稿</span><b>' + drafts.length + '</b></div>' +
      '<div class="moment-draft-list">' + drafts.slice(0, 20).map(function (d) {
        return '<div><span>T+' + OR.Time.clock(d.effectiveAt) + '</span><b>' + U.esc(d.label) + '</b><em>' +
          U.esc(String(d.oldValue)) + ' → ' + U.esc(String(d.newValue)) + '</em></div>';
      }).join('') + '</div>';
  }

  function analysisView(t) {
    var pool = poolAt(t);
    var w = windowStats();
    var rows = (S.compare && S.compare.rows) || [];
    if (!rows.length && S.compare && S.compare.baseline && S.compare.baseline.metrics && OR.ResultSource) {
      rows = OR.ResultSource.diffRows(S.compare.baseline.metrics);
    }
    var events = nearEvents(t).slice(0, 6);
    return '<div class="moment-explain">' +
      '<div class="moment-sec"><span>当前解释</span><em>观测 → 推导 → 结论</em></div>' +
      '<div class="moment-kpis">' +
        kpi('压力最高站', pool[0] ? U.int(pool[0].value) : '—', pool[0] ? pool[0].name : '暂无') +
        kpi('活动列车', activeTrains(t).length, '列') +
        kpi('窗口事件', w ? w.eventCount : 0, w ? '分析窗口内' : '点击趋势图拖选') +
        kpi('基线差异', rows.length, rows.length ? '项可比较' : '未选择基线') +
      '</div>' +
      '<div class="moment-sec"><span>基线差异</span><em>本次 vs 选定基线</em></div>' +
      (rows.length ? '<div class="moment-delta-list">' + rows.slice(0, 8).map(function (r) {
        var delta = r.delta == null ? '—' : U.signed(r.delta, 1);
        return '<div><span>' + U.esc(r.label || r.key) + '</span><b>' + delta +
          '</b><em>' + (r.deltaPct == null ? '' : U.signed(r.deltaPct, 1) + '%') + '</em></div>';
      }).join('') + '</div>' :
        '<div class="moment-note">尚未选择命名基线。请先在“推演 / 方案对比”中选择快照，随后这里会显示差异项。</div>') +
      '<div class="moment-sec"><span>事件与原因</span><em>当前窗口</em></div>' +
      (events.length ? '<div class="moment-event-list">' + events.map(function (e) {
        return '<button data-moment-time="' + e.t + '"><i class="' + e.kind + '"></i><span>' + U.esc(e.title) +
          '</span><b>T+' + OR.Time.clock(e.t).slice(0, 5) + '</b></button>';
      }).join('') + '</div>' :
        '<div class="moment-note">当前时刻附近没有事件。</div>') +
      '<div class="moment-sec"><span>数据与时序</span><em>同一时刻快照</em></div>' +
      '<div class="moment-note">展示当前时刻的事件与可推导指标，所有数值来自同一帧数据集。</div>' +
      '</div>';
  }

  function dataView(t) {
    var target = OR.Router.target(S.board, S.lens);
    return '<div class="moment-data">' +
      '<div><span>冻结时刻</span><b>T+' + OR.Time.clock(t) + '</b></div>' +
      '<div><span>当前视图</span><b>' + U.esc(OR.Router.lensLabel(S.board, S.lens)) + '</b></div>' +
      '<div><span>渲染目标</span><b>' + U.esc(target.board + ' / ' + target.lens) + '</b></div>' +
      '<div><span>全局时间粒度</span><b>1 s</b></div>' +
      '<div><span>统计序列粒度</span><b>' + ((S.ds.series && S.ds.series.step) || 10) + ' s</b></div>' +
      '<div><span>阶段汇总粒度</span><b>' + (S.stageSec || 900) + ' s</b></div>' +
      '<div><span>轨迹窗口</span><b>' + (S.traceStations.length ? S.traceStations.join(' / ') : '—') + '</b></div>' +
      (S.reviewWindow ? '<div><span>分析窗口</span><b>T+' + OR.Time.clock(S.reviewWindow.from) + ' – T+' + OR.Time.clock(S.reviewWindow.to) + '</b></div>' : '') +
      '</div><div class="moment-note">当前时刻的数据快照与视图时间同步。</div>';
  }

  function render() {
    var el = U.$('#inspector');
    if (!el) return;
    var t = S.t;
    var tabs = [
      ['overview', '总览'], ['trains', '列车'], ['stations', '站台'],
      ['events', '事件与参数'], ['analysis', '解释'], ['data', '数据']
    ];
    var body = overview(t);
    if (activeTab === 'trains') body = trainsView(t);
    else if (activeTab === 'stations') body = stationsView(t);
    else if (activeTab === 'events') body = eventsView(t);
    else if (activeTab === 'analysis') body = analysisView(t);
    else if (activeTab === 'data') body = dataView(t);
    el.innerHTML =
      '<div class="moment-shell">' +
        '<div class="insp-h"><div><span class="t">时刻检视器</span><em>FROZEN MOMENT</em></div>' +
          '<button class="icon-btn" data-i-close>' + OR.icon('close') + '</button></div>' +
        '<div class="moment-hero"><span>冻结时刻</span><b>T+' + OR.Time.clock(t) + '</b><em>回放已暂停</em></div>' +
        windowBlock() +
        '<div class="moment-tabs">' + tabs.map(function (tab) {
          return '<button data-moment-tab="' + tab[0] + '" class="' + (activeTab === tab[0] ? 'on' : '') + '">' + tab[1] + '</button>';
        }).join('') + '</div>' +
        '<div class="moment-body">' + body + '</div>' +
      '</div>';
    el.classList.add('open', 'moment-open');
    el.classList.remove('intervention-open');
    el.setAttribute('aria-hidden', 'false');
    if (!bound) {
      bound = true;
      U.on(el, 'click', '[data-moment-tab]', function (e, btn) {
        activeTab = btn.getAttribute('data-moment-tab');
        render();
      });
      U.on(el, 'click', '[data-moment-time]', function (e, btn) {
        OR.Time.seek(+btn.getAttribute('data-moment-time'), { pause: true, sync: true });
        activeTab = 'overview';
        render();
      });
      U.on(el, 'click', '[data-moment-train]', function (e, btn) {
        OR.inspect('train', +btn.getAttribute('data-moment-train'));
      });
      U.on(el, 'click', '[data-moment-station]', function (e, btn) {
        OR.inspect('station', +btn.getAttribute('data-moment-station'));
      });
      U.on(el, 'click', '[data-export-window]', function () {
        var w = windowStats();
        if (!w) return;
        var events = OR.Time.events().filter(function (e) { return e.t >= w.from && e.t <= w.to; });
        OR.exportJSON('orbit-window-' + Math.round(w.from) + '-' + Math.round(w.to) + '.json', {
          range: { from: w.from, to: w.to },
          summary: { peak: w.peak, peakStation: w.peakStation, eventCount: w.eventCount },
          events: events
        });
        OR.toast('分析窗口已导出', 'ok');
      });
    }
  }

  OR.Moment = {
    open: function (tab) {
      activeTab = tab || 'overview';
      OR.Time.pause({ silent: true });
      S.inspectorMode = 'moment';
      S.selectedMoment = { t: S.t, tab: activeTab };
      render();
    },
    close: function () {
      OR.closeInspector();
      var el = U.$('#inspector');
      if (el) el.classList.remove('moment-open');
    },
    refresh: render
  };

  OR.on('review-window', function () {
    if (S.inspectorMode === 'moment') render();
  });
})();
