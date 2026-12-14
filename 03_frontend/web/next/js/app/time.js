/* ============================================================================
   time.js - 回放时间权威、事件索引、精确跳转与时间指挥台
   ========================================================================== */
(function () {
  'use strict';
  var OR = window.OR, U = OR.U, S = OR.S;
  var events = [];
  var eventTimes = [];
  var initialized = false;
  var frameJob = null;
  var lastUI = 0;

  function clock(v) {
    return U.clock(Math.max(0, Number(v) || 0));
  }

  // 时间范围跟随全局结果源：实测回放 = 数据集时长，场景投影 = 场景时长
  function timeMax() {
    if (OR.ResultSource && OR.ResultSource.timeMax) {
      var m = OR.ResultSource.timeMax();
      if (m > 0) return m;
    }
    return OR.timeMax() || 0;
  }

  function parsePart(text) {
    var raw = String(text == null ? '' : text).trim();
    if (!raw) throw new Error('请输入时间');
    var sign = 1;
    var relative = false;
    if (raw.charAt(0) === '+' || raw.charAt(0) === '-') {
      relative = true;
      sign = raw.charAt(0) === '-' ? -1 : 1;
      raw = raw.slice(1).trim();
    }
    var value;
    if (/^\d+(?:\.\d+)?s?$/i.test(raw)) {
      value = parseFloat(raw.replace(/s$/i, ''));
    } else if (/^\d+(?::\d{1,2}){1,2}$/.test(raw)) {
      var parts = raw.split(':').map(Number);
      if (parts.length === 2) value = parts[0] * 60 + parts[1];
      else value = parts[0] * 3600 + parts[1] * 60 + parts[2];
      if (parts.length === 3 && (parts[1] > 59 || parts[2] > 59)) throw new Error('分钟和秒必须小于 60');
      if (parts.length === 2 && parts[1] > 59) throw new Error('秒必须小于 60');
    } else {
      throw new Error('支持 01:30:00、90:00、5400s 或相对时间 +10:00');
    }
    if (!isFinite(value)) throw new Error('时间格式无效');
    return { value: value, relative: relative, sign: sign };
  }

  function parse(text, base) {
    var p = parsePart(text);
    var value = p.relative ? (base == null ? S.t : +base) + p.sign * p.value : p.value;
    return Math.round(U.clamp(value, 0, timeMax() || 0));
  }

  function eventTimeLabel(t) {
    return 'T+' + clock(t);
  }

  function rebuildEvents() {
    events = [];
    var seen = {};
    function add(t, kind, title, detail) {
      t = Math.round(+t);
      if (!isFinite(t) || t < 0 || t > timeMax()) return;
      var key = t + '|' + kind + '|' + title + '|' + (detail || '');
      if (seen[key]) return;
      seen[key] = true;
      events.push({ t: t, kind: kind, title: title, detail: detail || '' });
    }
    Object.keys(S.actualById || {}).forEach(function (id) {
      var tr = S.actualById[id];
      (tr.stops || []).forEach(function (st) {
        add(st.arrive, 'train', '列车 #' + id + ' 到站', '站台 ' + st.station);
        add(st.depart, 'train', '列车 #' + id + ' 发车', '站台 ' + st.station);
      });
    });
    for (var t = S.stageSec || 900; t < timeMax(); t += S.stageSec || 900) {
      add(t, 'stage', '阶段边界', '进入阶段 ' + (Math.floor(t / (S.stageSec || 900)) + 1));
    }
    var drafts = OR.Interventions && OR.Interventions.list ? OR.Interventions.list() : [];
    drafts.forEach(function (d) {
      add(d.effectiveAt, 'intervention', '参数干预', d.label + ' → ' + d.newValue);
      if (d.endAt) add(d.endAt, 'intervention', '参数恢复', d.label);
    });
    events.sort(function (a, b) { return a.t - b.t || a.title.localeCompare(b.title); });
    eventTimes = [];
    events.forEach(function (e) {
      if (eventTimes[eventTimes.length - 1] !== e.t) eventTimes.push(e.t);
    });
    renderTimeMarkers();
  }

  function renderTimeMarkers() {
    var host = U.$('#scrubEvents');
    if (!host) return;
    host.innerHTML = '';
    if (!events.length || !timeMax()) return;
    var buckets = 72;
    var bucketSec = Math.max(60, Math.ceil(timeMax() / buckets / 60) * 60);
    var bins = {};
    events.forEach(function (e) {
      var b = Math.floor(e.t / bucketSec);
      bins[b] = (bins[b] || 0) + 1;
    });
    Object.keys(bins).forEach(function (key) {
      var b = +key;
      var center = Math.min(timeMax(), b * bucketSec + bucketSec / 2);
      var marker = document.createElement('i');
      var count = bins[b];
      marker.className = 'evt-mark' + (count > 12 ? ' dense' : '');
      marker.style.left = (center / timeMax() * 100) + '%';
      marker.style.height = Math.min(16, 3 + Math.log2(count + 1) * 2) + 'px';
      marker.title = clock(center).slice(0, 5) + ' 附近 · ' + count + ' 个事件';
      marker.setAttribute('data-time-marker', '1');
      host.appendChild(marker);
    });
    if (OR.Interventions && OR.Interventions.list) {
      OR.Interventions.list().forEach(function (d) {
        var mark = document.createElement('i');
        mark.className = 'evt-mark intervention';
        mark.style.left = (U.clamp(d.effectiveAt / timeMax(), 0, 1) * 100) + '%';
        mark.style.height = '16px';
        mark.title = '参数干预 · ' + d.label;
        mark.setAttribute('data-time-marker', '1');
        host.appendChild(mark);
      });
    }
    if (S.reviewWindow) {
      var from = U.clamp(Math.min(S.reviewWindow.from, S.reviewWindow.to) / timeMax(), 0, 1);
      var to = U.clamp(Math.max(S.reviewWindow.from, S.reviewWindow.to) / timeMax(), 0, 1);
      var range = document.createElement('span');
      range.className = 'review-range';
      range.style.left = (from * 100) + '%';
      range.style.width = Math.max(.5, (to - from) * 100) + '%';
      range.title = '分析窗口 T+' + clock(S.reviewWindow.from) + ' – T+' + clock(S.reviewWindow.to);
      host.appendChild(range);
    }
  }

  function seek(t, opts) {
    opts = opts || {};
    var value = U.clamp(Number(t) || 0, 0, timeMax() || 0);
    S.tF = value;
    S.t = Math.round(value);
    if (opts.pause !== false) pause({ silent: true, sync: false });
    updateTransportUI();
    if (S.current && S.current.tick) {
      try { S.current.tick(S.t, 0); } catch (e) {}
    }
    OR.emit('time:seek', { t: S.t, source: opts.source || 'seek' });
    if (opts.sync !== false) OR.Router.sync();
    if (!opts.silent && opts.toast) OR.toast('已跳转并暂停 · ' + eventTimeLabel(S.t), 'ok');
    return S.t;
  }

  function play(opts) {
    opts = opts || {};
    if (S.inspectorMode === 'moment' && OR.closeInspector) OR.closeInspector();
    if (S.t >= timeMax()) S.tF = 0;
    S.playing = true;
    updatePlayButton();
    if (opts.sync !== false) OR.Router.sync();
    if (!opts.silent) OR.toast('播放中 · ' + OR.speedLabel(), 'ok');
  }

  function pause(opts) {
    opts = opts || {};
    S.playing = false;
    S.t = Math.round(S.tF == null ? S.t : S.tF);
    updatePlayButton();
    if (opts.sync !== false) OR.Router.sync();
    if (!opts.silent) OR.toast('已暂停 · ' + eventTimeLabel(S.t), 'warn');
  }

  function toggle() {
    if (S.playing) pause();
    else play();
  }

  function step(delta) {
    return seek(S.t + (+delta || 0), { pause: true, source: 'step', sync: true });
  }

  function nearestEvent(direction) {
    var epsilon = 0.25;
    var idx;
    if (direction > 0) {
      for (idx = 0; idx < eventTimes.length; idx++) if (eventTimes[idx] > S.t + epsilon) return eventTimes[idx];
      return timeMax();
    }
    for (idx = eventTimes.length - 1; idx >= 0; idx--) if (eventTimes[idx] < S.t - epsilon) return eventTimes[idx];
    return 0;
  }

  function eventNavigation(direction) {
    var target = nearestEvent(direction);
    seek(target, { pause: true, source: direction > 0 ? 'next-event' : 'prev-event' });
  }

  function updatePlayButton() {
    var b = U.$('[data-act="play"]');
    if (b) {
      b.innerHTML = OR.icon(S.playing ? 'pause' : 'play');
      b.classList.toggle('is-playing', S.playing);
      b.setAttribute('data-tip', S.playing ? '暂停播放（空格）' : '开始播放（空格）');
    }
    var chip = U.$('#chipSpeed');
    if (chip) chip.textContent = S.playing ? OR.speedLabel() + ' 播放' : '已暂停';
  }

  function updateTransportUI() {
    var tc = U.$('#tcode');
    if (!tc) return;
    tc.innerHTML = '<span>T+</span><b>' + clock(S.t) + '</b><em>/ ' + clock(timeMax()) + '</em>';
    tc.setAttribute('aria-label', '打开时间指挥台，当前 ' + clock(S.t));
    var p = U.clamp((S.tF == null ? S.t : S.tF) / Math.max(1, timeMax()), 0, 1) * 100;
    var fill = U.$('#scrubFill'), thumb = U.$('#scrubThumb');
    if (fill) fill.style.width = p + '%';
    if (thumb) thumb.style.left = p + '%';
    var prev = U.$('[data-act="prev-event"]');
    var next = U.$('[data-act="next-event"]');
    if (prev) prev.disabled = !eventTimes.length || S.t <= 0;
    if (next) next.disabled = !eventTimes.length || S.t >= timeMax();
    var pt = U.$('#pageTime');
    var pm = U.$('#pageMode');
    var bc = U.$('#bhContext');
    if (pt) pt.textContent = 'T+' + clock(S.t);
    if (pm) pm.textContent = S.playing ? OR.speedLabel() + ' 播放' : '已暂停';
    if (bc) bc.textContent = 'T+' + clock(S.t) + ' · ' + (S.playing ? OR.speedLabel() + ' 播放' : '已暂停');
    if (OR.updateAccessibleSummary) OR.updateAccessibleSummary();
    updatePlayButton();
  }

  function startClock() {
    if (frameJob != null) return;
    var api = OR.Frame || { add: function (fn) { function loop(n) { if (fn(n, 0.016) === false) return; requestAnimationFrame(loop); } requestAnimationFrame(loop); return 1; }, remove: function () {} };
    frameJob = api.add(function (now) {
      if (S.tF == null) S.tF = S.t;
      var dt = frameJob == null ? 0 : 0;
      if (!startClock.last) startClock.last = now;
      dt = Math.min(0.1, (now - startClock.last) / 1000);
      startClock.last = now;
      S.lastFrameDt = dt;
      if (S.playing) {
        S.tF += dt * S.speed;
        if (S.tF >= timeMax()) {
          S.tF = timeMax();
          S.t = timeMax();
          S.playing = false;
          updatePlayButton();
          OR.Router.sync();
        } else {
          S.t = Math.round(S.tF);
        }
      }
      if (S.current && S.current.tick) {
        try { S.current.tick(S.t, dt); } catch (e) {}
      }
      if (now - lastUI > 80) {
        lastUI = now;
        updateTransportUI();
      }
      return true;
    });
  }

  function presetButtons() {
    var target = OR.Router.target(S.board, S.lens);
    var trace = target.board === 'run' && target.lens === 'platform' ? S.traces[S.traceStation] : null;
    var out = [
      { label: '起点', value: 0 },
      { label: '当前', value: S.t },
      { label: '终点', value: timeMax() }
    ];
    if (trace) {
      out.splice(2, 0, { label: '轨迹起点', value: trace.start }, { label: '轨迹终点', value: trace.end });
    } else if (S.busiest && S.busiest.stages) {
      var peak = 0, peakT = 0;
      S.busiest.stages.forEach(function (st, i) {
        if ((st.poolPeak || 0) > peak) { peak = st.poolPeak || 0; peakT = (i + .5) * (S.stageSec || 900); }
      });
      out.splice(2, 0, { label: '高峰', value: Math.min(timeMax(), peakT) });
    }
    return out;
  }

  function nearbyEvents() {
    var start = Math.max(0, S.t - 120);
    var end = Math.min(timeMax(), S.t + 360);
    var rows = events.filter(function (e) { return e.t >= start && e.t <= end; }).slice(0, 14);
    return rows.length ? rows : events.slice(0, 8);
  }

  function openJump() {
    var el = U.$('#timePopover');
    if (!el) return;
    var presets = presetButtons().map(function (p) {
      return '<button class="time-preset" data-jump-to="' + Math.round(p.value) + '">' + U.esc(p.label) +
        '<span>' + clock(p.value).slice(0, 5) + '</span></button>';
    }).join('');
    var evs = nearbyEvents().map(function (e) {
      return '<button class="time-event" data-jump-to="' + e.t + '"><i class="' + e.kind + '"></i>' +
        '<span>' + U.esc(e.title) + '</span><b>' + clock(e.t).slice(0, 5) + '</b></button>';
    }).join('');
    el.innerHTML =
      '<div class="time-pop-h"><div><span>TIME COMMAND</span><b>时间指挥台</b></div>' +
        '<button class="icon-btn" data-time-close title="关闭">' + OR.icon('close') + '</button></div>' +
      '<div class="time-now"><span>当前冻结</span><b>T+' + clock(S.t) + '</b><em>' + OR.speedLabel() + '</em></div>' +
      '<form class="time-form" id="timeForm">' +
        '<label for="timeInput">跳转到</label><div class="time-input-wrap">' +
        '<input id="timeInput" autocomplete="off" spellcheck="false" value="' + clock(S.t) + '" placeholder="01:30:00"/>' +
        '<button class="btn primary" type="submit">跳转并暂停</button></div>' +
        '<p id="timeError"></p></form>' +
      '<div class="time-presets">' + presets + '</div>' +
      '<div class="time-event-h"><span>临近事件</span><em>点击即可定位</em></div>' +
      '<div class="time-events">' + (evs || '<div class="empty"><b>暂无事件</b></div>') + '</div>';
    el.classList.add('open');
    var input = U.$('#timeInput', el);
    setTimeout(function () { if (input) { input.focus(); input.select(); } }, 30);
  }

  function closeJump() {
    var el = U.$('#timePopover');
    if (el) el.classList.remove('open');
  }

  function bindJump() {
    var el = U.$('#timePopover');
    if (!el) return;
    U.on(el, 'click', '[data-time-close]', function () { closeJump(); });
    U.on(el, 'click', '[data-jump-to]', function (e, btn) {
      e.preventDefault();
      seek(+btn.getAttribute('data-jump-to'), { pause: true, sync: true, toast: true });
      closeJump();
    });
    el.addEventListener('submit', function (e) {
      e.preventDefault();
      var input = U.$('#timeInput', el);
      var err = U.$('#timeError', el);
      try {
        var target = parse(input.value, S.t);
        seek(target, { pause: true, sync: true, toast: true });
        closeJump();
      } catch (ex) {
        if (err) err.textContent = ex.message;
        input.classList.add('invalid');
      }
    });
    el.addEventListener('input', function () {
      var input = U.$('#timeInput', el);
      var err = U.$('#timeError', el);
      if (input) input.classList.remove('invalid');
      if (err) err.textContent = '';
    });
    document.addEventListener('pointerdown', function (e) {
      if (!el.classList.contains('open')) return;
      if (el.contains(e.target) || (e.target.closest && e.target.closest('[data-act="time-jump"]'))) return;
      closeJump();
    });
  }

  function init() {
    if (initialized) return;
    initialized = true;
    S.tF = S.t;
    rebuildEvents();
    bindJump();
    updateTransportUI();
  }

  OR.Time = {
    init: init,
    parse: parse,
    seek: seek,
    play: play,
    pause: pause,
    toggle: toggle,
    step: step,
    setSpeed: function (speed) {
      if (speed === 'max') {
        S.speedMode = 'max';
        S.speed = S.speedLimit || 60000;
      } else {
        S.speedMode = 'fixed';
        S.speed = +speed || 20;
      }
      try { localStorage.setItem('orbit:speed', String(speed)); } catch (e) {}
      var opts = OR.SPEED_OPTIONS || [];
      var idx = 0;
      for (var i = 0; i < opts.length; i++) {
        if (speed === 'max' ? opts[i].value === 'max' : +opts[i].value === +speed) { idx = i; break; }
      }
      var rng = U.$('#speedRange');
      if (rng) rng.value = idx;
      var out = U.$('#speedOut');
      if (out) out.textContent = opts[idx] ? opts[idx].label : OR.speedLabel();
      // 启动阶段从本地恢复倍速时，路由尚未从 URL 解析，不能在这里改写 hash
      if (S.ready) OR.Router.sync();
      updateTransportUI();
    },
    restoreSpeed: function () {
      try {
        var saved = localStorage.getItem('orbit:speed');
        if (saved) this.setSpeed(saved === 'max' ? 'max' : +saved);
      } catch (e) {}
    },
    start: startClock,
    update: updateTransportUI,
    openJump: openJump,
    closeJump: closeJump,
    previousEvent: function () { eventNavigation(-1); },
    nextEvent: function () { eventNavigation(1); },
    rebuildEvents: rebuildEvents,
    events: function () { return events.slice(); },
    eventTimes: function () { return eventTimes.slice(); },
    clock: clock
  };

  OR.on('review-window', renderTimeMarkers);
})();
