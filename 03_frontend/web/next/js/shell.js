/* ============================================================================
   shell.js —— 外壳：左栏 / 顶栏（运行上下文）/ 板头 / 主区 / 底栏 / 检视器 / 聚焦 / 命令面板
   口径（见方案 5.3）：顶栏 56 · 板头 40 · 底栏 64；监控类不滚动，表单类主区内部滚动。
   ========================================================================== */
(function () {
  'use strict';
  var OR = window.OR, U = OR.U, S = OR.S;

  function boardList() { return OR.Router.list(); }
  function icon(n, c) { return OR.icon(n, c); }

  /* ------------------------------------------------------------------ 构建外壳 */
  OR.buildShell = function () {
    U.$('#rail').innerHTML =
      '<div class="rail-logo" title="ORBIT · 城轨客流-车流仿真推演">' +
        '<svg viewBox="0 0 48 48" fill="none"><circle cx="24" cy="24" r="17" stroke="currentColor" stroke-width="1.1" opacity=".45"/><circle cx="24" cy="24" r="8.5" stroke="currentColor" stroke-width="1.4"/><circle cx="24" cy="24" r="2" fill="currentColor"/><path d="M7 24h11M30 24h11" stroke="currentColor" stroke-width="1.1" opacity=".7"/></svg>' +
      '</div>' +
      '<div class="rail-mode">MODE</div>' +
      '<nav class="rail-nav" id="railNav">' + boardList().map(function (b) {
        return '<button class="nav" data-board="' + b.id + '" data-tip="' + b.idx + ' · ' + b.label + ' / ' + b.en + '">' +
          '<i class="nav-index">' + b.idx + '</i>' + icon(b.icon) + '<span>' + b.label + '</span></button>';
      }).join('') + '</nav>' +
      '<div class="rail-foot">' +
        '<button class="nav" data-act="palette" data-tip="命令面板 · ⌘K">' + icon('search') + '<span>命令</span></button>' +
        '<button class="nav" data-act="export" data-tip="导出中心">' + icon('download') + '<span>导出</span></button>' +
        '<button class="nav" data-act="refresh" data-tip="重新载入数据集">' + icon('refresh') + '<span>重载</span></button>' +
        '<button class="nav" data-act="about" data-tip="关于 ORBIT">' + icon('help') + '<span>关于</span></button>' +
      '</div>';

    U.$('#topbar').innerHTML =
      '<div class="brand">' +
        '<span class="brand-mark"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/></svg></span>' +
        '<div><b>ORBIT</b><small>URBAN RAIL SIMULATION</small></div>' +
      '</div>' +
      '<div class="crumb" id="crumb"></div>' +
      '<div class="tb-spacer"></div>' +
      '<div class="tb-right" id="tbRight">' +
        '<span id="runChipHost"></span>' +
        '<span class="chip" id="chipEngine"><span class="dot"></span>引擎</span>' +
        '<button class="searchbtn" data-act="demo" data-tip="9 步演示">' + icon('play') + '<span>演示</span></button>' +
        '<button class="searchbtn" data-act="export" data-tip="导出中心">' + icon('download') + '<span>导出</span></button>' +
        '<button class="searchbtn" data-act="palette" data-tip="命令面板 ⌘K">' + icon('search') + '<kbd>⌘K</kbd></button>' +
        '<button class="searchbtn" data-act="about" data-tip="关于与帮助">' + icon('help') + '</button>' +
      '</div>';

    U.$('#boardhead').innerHTML =
      '<span class="bh-idx" id="bhIdx">01</span>' +
      '<span class="bh-name"><b id="bhName">运行</b><em id="bhEn">OBSERVE</em></span>' +
      '<div class="lenses" id="lenses"></div>' +
      '<div class="bh-spacer"></div>' +
      '<div class="bh-right"><span class="bh-context" id="bhContext">—</span>' +
        '<button class="icon-btn" data-act="basis" data-tip="本屏口径">' + icon('info') + '</button>' +
      '</div>';

    var tr = U.$('#transport');
    tr.innerHTML =
      '<div class="transport-controls">' +
        '<button class="event-step prev" data-act="prev-event" data-tip="上一事件（Shift+←）">' + icon('chevron') + '</button>' +
        '<button class="play" data-act="play" data-tip="播放/暂停（空格）">' + icon('play') + '</button>' +
        '<button class="event-step next" data-act="next-event" data-tip="下一事件（Shift+→）">' + icon('chevron') + '</button>' +
      '</div>' +
      '<button class="tcode" id="tcode" data-act="time-jump" data-tip="时间指挥台（J）"><span>T+</span><b>00:00:00</b><em>/ 00:00:00</em></button>' +
      '<div class="scrub" id="scrub"><div class="track"></div><div class="fill" id="scrubFill"></div>' +
        '<div class="events" id="scrubEvents"></div><div class="thumb" id="scrubThumb"></div></div>' +
      '<span class="tlabel">时间轨迹</span>' +
      '<div class="seg tspeed" id="speed">' + (OR.SPEED_OPTIONS || []).map(function (sp) {
        var on = sp.value === 'max' ? S.speedMode === 'max' : +sp.value === S.speed;
        return '<button data-speed="' + sp.value + '" data-label="' + sp.label + '"' + (on ? ' class="on"' : '') + '>' + sp.label + '</button>';
      }).join('') + '</div>' +
      '<div class="tright">' +
        '<button class="deck-action" data-act="moment" data-tip="冻结时刻看全部细节">' + icon('layers') + '<span>时刻</span></button>' +
        '<button class="deck-action accent" data-act="intervene" data-tip="在冻结时刻设置参数干预">' + icon('params') + '<span>干预</span></button>' +
        '<span class="chip mute" id="chipSpeed">回放暂停</span>' +
      '</div>';

    // 时间刻度（按总时长自适应）
    rebuildTicks();
    bindShell();
    updateChips();
    OR.Time.start();
    if (OR.Time.restoreSpeed) OR.Time.restoreSpeed();
    try {
      var savedMotion = localStorage.getItem('orbit:motion-mode');
      if (savedMotion) { S.motionMode = savedMotion; applyMotion(); }
    } catch (e) {}
    if (window.MutationObserver) {
      var mo = new MutationObserver(U.debounce(function () { U.attachTips(document); }, 120));
      mo.observe(document.body, { childList: true, subtree: true });
    }
    OR.Router.sync();
  };

  function rebuildTicks() {
    var scrub = U.$('#scrub');
    if (!scrub) return;
    U.$$('.tick', scrub).forEach(function (t) { t.remove(); });
    var maxT = S.maxT || 14500;
    var steps = [300, 600, 900, 1200, 1800, 3600, 7200];
    var step = steps[steps.length - 1];
    for (var i = 0; i < steps.length; i++) if (maxT / steps[i] <= 26) { step = steps[i]; break; }
    for (var t = step; t < maxT; t += step) {
      var tick = document.createElement('i');
      tick.className = 'tick';
      tick.style.left = (t / maxT * 100) + '%';
      scrub.appendChild(tick);
    }
    var track = U.$('.track', scrub);
    if (track) track.setAttribute('data-step', step);
  }

  function applyMotion() {
    var labels = { system: '跟随系统', reduced: '减少动画', full: '完整动画' };
    document.documentElement.setAttribute('data-motion', S.motionMode);
    var btn = U.$('[data-act="motion"]');
    if (btn) {
      btn.setAttribute('data-motion-mode', S.motionMode);
      btn.title = '动画：' + (labels[S.motionMode] || '跟随系统');
      var l = U.$('.motion-label', btn);
      if (l) l.textContent = labels[S.motionMode] || '跟随系统';
    }
  }
  OR.cycleMotion = function () {
    var order = ['system', 'reduced', 'full'];
    S.motionMode = order[(order.indexOf(S.motionMode) + 1) % order.length];
    try { localStorage.setItem('orbit:motion-mode', S.motionMode); } catch (e) {}
    applyMotion();
    OR.toast('动画模式：' + (S.motionMode === 'system' ? '跟随系统' : S.motionMode === 'reduced' ? '减少动画' : '完整动画'), 'ok');
  };

  /* ------------------------------------------------------------------ 事件 */
  function bindShell() {
    U.on(document, 'click', '[data-board]', function (e, el) { OR.go(el.getAttribute('data-board')); });
    U.on(document, 'click', '[data-lens]', function (e, el) { OR.go(S.board, el.getAttribute('data-lens')); });
    U.on(document, 'click', '[data-act]', function (e, el) {
      var act = el.getAttribute('data-act');
      if (act === 'palette') OR.palette();
      else if (act === 'export') OR.ui.exportCenter.open();
      else if (act === 'demo') OR.demoStart();
      else if (act === 'motion') OR.cycleMotion();
      else if (act === 'refresh') OR.reload();
      else if (act === 'play') OR.Time.toggle();
      else if (act === 'time-jump') OR.Time.openJump();
      else if (act === 'prev-event') OR.Time.previousEvent();
      else if (act === 'next-event') OR.Time.nextEvent();
      else if (act === 'moment') OR.Moment.open('overview');
      else if (act === 'intervene') OR.Interventions.open();
      else if (act === 'basis') OR.openBasis();
      else if (act === 'about') OR.about();
      else if (act === 'run-info') OR.Run.info();
    });
    U.on(document, 'click', '[data-speed]', function (e, el) { OR.Time.setSpeed(el.getAttribute('data-speed')); });

    var scrub = U.$('#scrub');
    var dragging = false;
    function seek(e) {
      var r = scrub.getBoundingClientRect();
      OR.Time.seek(U.clamp((e.clientX - r.left) / r.width, 0, 1) * S.maxT, { pause: true, sync: false, source: 'scrub' });
    }
    scrub.addEventListener('pointerdown', function (e) {
      dragging = true;
      OR.Time.pause({ silent: true, sync: false });
      try { scrub.setPointerCapture(e.pointerId); } catch (err) {}
      seek(e);
    });
    scrub.addEventListener('pointermove', function (e) { if (dragging) seek(e); });
    scrub.addEventListener('pointerup', function () { dragging = false; OR.Router.sync(); });
    scrub.addEventListener('pointercancel', function () { dragging = false; });

    document.addEventListener('keydown', function (e) {
      var tag = (e.target && e.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
        if (e.key === 'Escape') e.target.blur();
        return;
      }
      if (S.demo && (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Escape')) { if (e.key === 'Escape') OR.demoExit(); return; }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); OR.palette(); return; }
      if (e.key === 'Escape') { OR.closeFocus(); OR.closePalette(); OR.closeInspector(); OR.ui.drawer.close(); return; }
      if (e.code === 'Space') { e.preventDefault(); OR.Time.toggle(); return; }
      if (e.key === 'j' || e.key === 'J') { e.preventDefault(); OR.Time.openJump(); return; }
      if (e.key === 'ArrowLeft') { e.preventDefault(); OR.Time.step(e.shiftKey ? -60 : -10); return; }
      if (e.key === 'ArrowRight') { e.preventDefault(); OR.Time.step(e.shiftKey ? 60 : 10); return; }
      if (e.key === 'Home') { e.preventDefault(); OR.Time.seek(0, { pause: true, sync: true }); return; }
      if (e.key === 'End') { e.preventDefault(); OR.Time.seek(S.maxT, { pause: true, sync: true }); return; }
      if (e.key === '1') OR.go('observe');
      if (e.key === '2') OR.go('flow');
      if (e.key === '3') OR.go('simulate');
      if (e.key === '4') OR.go('algo');
      if (e.key === '5') OR.go('data');
    });

    window.addEventListener('resize', U.debounce(function () { checkNoScroll(); }, 200));
    window.addEventListener('hashchange', function () {
      var r = OR.parseHash();
      if (!r) return;
      S.board = r.board; S.lens = r.lens; S.lastLens[r.board] = r.lens;
      if (r.t0 != null && r.t1 != null) S.view = { t0: r.t0, t1: r.t1 };
      if (r.station) S.traceStation = r.station;
      if (r.sel) S.selTrain = r.sel;
      if (r.t != null) OR.Time.seek(r.t, { pause: r.pause !== false, sync: false });
      OR.render();
    });

    U.on(document, 'click', '[data-i-close]', function () { OR.closeInspector(); });
  }

  /* ------------------------------------------------------------------ 路由跳转 */
  OR.go = function (board, lens, params) {
    OR.closeFocus();
    OR.closePalette();
    board = board || S.board;
    lens = lens || S.lastLens[board] || 'overview';
    var r = OR.Router.resolve(board, lens);
    if (params) {
      if (params.station) S.traceStation = params.station;
      if (params.sel) S.selTrain = params.sel;
      if (params.t != null) OR.Time.seek(params.t, { pause: true, sync: false });
    }
    S.board = r.board; S.lens = r.lens; S.lastLens[r.board] = r.lens;
    OR.render();
    OR.Router.sync();
  };

  /* ------------------------------------------------------------------ 渲染 */
  OR.render = function () {
    if (!S.ready) return;
    if (S.error) { renderError(); return; }
    var route = OR.Router.resolve(S.board, S.lens);
    S.board = route.board; S.lens = route.lens;
    var def = route.def, view = route.view;
    var target = OR.Router.target(S.board, S.lens);
    document.body.setAttribute('data-view', S.board + '-' + S.lens);

    U.$$('#railNav .nav').forEach(function (b) { b.classList.toggle('on', b.getAttribute('data-board') === S.board); });
    U.$('#bhIdx').textContent = def.idx;
    U.$('#bhName').textContent = def.label;
    U.$('#bhEn').textContent = def.en;
    U.$('#crumb').innerHTML = '<span>' + def.label + '</span><i>/</i><b class="here">' + view.label + '</b>';
    U.$('#lenses').innerHTML = def.lenses.map(function (l) {
      return '<button class="lens ' + (l.id === S.lens ? 'on' : '') + '" data-lens="' + l.id + '" data-tip="' + U.esc(l.title) + '">' + l.label + '</button>';
    }).join('');
    U.$('#runChipHost').innerHTML = OR.Run.chipHTML();
    updateChips();

    var canvas = U.$('#canvas');
    if (S.current && S.current.destroy) { try { S.current.destroy(); } catch (e) {} }
    S.current = null;
    OR.clearResize();
    OR.charts.stopAll();
    canvas.innerHTML = '';

    var defs = OR.boardDefs[target.board];
    if (!defs || !defs[target.lens]) {
      canvas.innerHTML = '<div class="empty" style="height:100%"><b>视图未装配</b><span>' + U.esc(target.board + '/' + target.lens) + '</span></div>';
      return;
    }

    canvas.innerHTML =
      '<section class="page-intro">' +
        '<div class="page-intro-main"><h1>' + U.esc(view.title || view.label) + '</h1></div>' +
        '<div class="page-intro-side">' +
          '<button class="basis-btn" data-act="basis">' + icon('info') + '<span>口径</span></button>' +
          '<span>当前时间</span><b id="pageTime">T+' + OR.Time.clock(S.t) + '</b>' +
          '<em id="pageMode">' + (S.playing ? OR.speedLabel() + ' 回放' : '已暂停') + '</em>' +
        '</div>' +
      '</section>' +
      '<p class="sr-only" id="viewSummary" aria-live="polite"></p>' +
      '<div class="view-content" id="viewContent"></div>';

    var content = U.$('#viewContent');
    try {
      S.current = defs[target.lens].render(content) || null;
    } catch (e) {
      console.error(e);
      content.innerHTML = '<div class="empty" style="height:100%"><b>渲染失败</b><span>' + U.esc(e.message) + '</span></div>';
    }
    requestAnimationFrame(function () {
      U.attachTips(canvas);
      OR.updateAccessibleSummary();
      checkNoScroll();
    });
    OR.Time.update();
  };

  function renderError() {
    U.$('#canvas').innerHTML = '<div class="empty" style="height:100%"><b>数据集不可用</b><span>' + U.esc(S.error) +
      '</span><span>请先运行 <code>03_frontend\\run.bat</code> 生成 dataset.json</span></div>';
  }

  OR.setBoardActions = function (html) {
    var el = U.$('#bhSlot') || U.$('#bhContext');
    if (el && html) el.innerHTML = html;
  };

  OR.updateAccessibleSummary = function () {
    var el = U.$('#viewSummary');
    if (!el) return;
    var r = OR.Router.resolve(S.board, S.lens);
    el.textContent = (r.view.title || '') + '。业务：' + (r.view.business || '') + '。口径：' + (r.view.dataBasis || '') +
      '。当前 ' + S.n + ' 站，T+' + OR.Time.clock(S.t) + '。';
  };

  OR.ensureReadableText = function () {};

  /* ------------------------------------------------------------------ 状态条 */
  OR.updateChips = updateChips;
  function updateChips() {
    if (!S.ready) return;
    var eng = U.$('#chipEngine');
    if (eng) {
      var okEngine = !!(S.engine && (S.engine.compiler || S.engine.exeExists !== false));
      eng.innerHTML = '<span class="dot ' + (okEngine ? '' : 'warn') + '"></span>' + (okEngine ? '引擎就绪' : '引擎未编译');
      eng.setAttribute('data-tip', okEngine ? ('编译器：' + ((S.engine && S.engine.compiler) || '—')) : '未找到编译器，无法重跑引擎');
    }
    var sp = U.$('#chipSpeed');
    if (sp) sp.textContent = S.playing ? OR.speedLabel() + ' 播放' : '回放暂停';
    var bc = U.$('#bhContext');
    if (bc) bc.textContent = 'T+' + OR.Time.clock(S.t) + ' · ' + (S.playing ? OR.speedLabel() + ' 播放' : '已暂停') +
      (S.view ? ' · 视窗 ' + OR.Time.clock(S.view.t0) + '–' + OR.Time.clock(S.view.t1) : '');
  }
  OR.updateTransport = function () {
    OR.Time.update();
    var pt = U.$('#pageTime'), pm = U.$('#pageMode');
    if (pt) pt.textContent = 'T+' + OR.Time.clock(S.t);
    if (pm) pm.textContent = S.playing ? OR.speedLabel() + ' 回放' : '已暂停';
    updateChips();
  };

  OR.reload = function () {
    OR.toast('正在重新加载数据集…', 'warn');
    OR.Run.refresh().then(function () {
      if (S.error) { OR.toast(S.error, 'err'); return; }
      OR.Time.rebuildEvents();
      OR.render();
      OR.toast('数据集已重载', 'ok');
    }).catch(function (e) { OR.toast('重载失败：' + e.message, 'err'); });
  };

  /* ------------------------------------------------------------------ 检视器 */
  OR.inspect = function (type, payload) {
    var el = U.$('#inspector');
    if (!el) return;
    el.classList.remove('moment-open', 'intervention-open');
    el.classList.add('open');
    el.setAttribute('aria-hidden', 'false');
    S.inspectorMode = type;
    var html = '';
    if (type === 'station') {
      var st = (S.stationStats || []).filter(function (x) { return x.id === +payload; })[0];
      if (!st) return;
      html = '<div class="insp-h"><span class="t">车站 · ' + String(st.id).padStart(2, '0') + '</span><span class="s">STATION</span>' +
          '<button class="icon-btn x" data-i-close>' + icon('close') + '</button></div>' +
        '<div class="insp-b"><div class="insp-hero"><b>' + st.peak + '</b><span>在场峰值 / 人</span></div>' +
          '<div class="kv"><span class="k">累计到达</span><span class="v">' + U.int(st.arrivals) + '</span>' +
          '<span class="k">累计上车</span><span class="v">' + U.int(st.boardings) + '</span>' +
          '<span class="k">平均候车</span><span class="v">' + U.dec(st.avgWait, 1) + ' s</span></div>' +
          '<div style="margin-top:10px"><button class="btn sm" data-i-act="to-station">打开车站视图</button></div></div>';
    } else if (type === 'train') {
      var tr = null;
      (S.trains || []).forEach(function (t) { if (+t.trainID === +payload) tr = t; });
      if (!tr) return;
      var act = S.actualById[tr.trainID] || { stops: [] };
      var plan = S.planById[tr.trainID];
      var devs = (act.stops || []).map(function (s, i) { return plan && plan.stops[i] ? s.arrive - plan.stops[i].arrive : 0; });
      var maxDev = devs.reduce(function (m, d) { return Math.max(m, Math.abs(d)); }, 0);
      html = '<div class="insp-h"><span class="t">列车 #' + tr.trainID + '</span><span class="s">TRAIN</span>' +
          '<button class="icon-btn x" data-i-close>' + icon('close') + '</button></div>' +
        '<div class="insp-b"><div class="insp-hero"><b>' + (tr.peak || 0) + '</b><span>峰值载客 / 人</span></div>' +
          '<div class="kv"><span class="k">方向</span><span class="v">' + (tr.direction === 1 ? '上行' : '下行') + '</span>' +
          '<span class="k">定员</span><span class="v">' + (tr.capacity || 600) + '</span>' +
          '<span class="k">最大偏差</span><span class="v">' + Math.round(maxDev) + ' s</span>' +
          '<span class="k">停站</span><span class="v">' + (act.stops || []).length + '</span></div>' +
          '<div style="margin-top:10px"><button class="btn sm" data-i-act="to-timetable">在运行图上看</button></div></div>';
    } else if (type === 'constraint') {
      html = '<div class="insp-h"><span class="t">' + U.esc(payload.code || '约束') + '</span><span class="s">CONSTRAINT</span>' +
          '<button class="icon-btn x" data-i-close>' + icon('close') + '</button></div>' +
        '<div class="insp-b"><div class="kv"><span class="k">类别</span><span class="v">' + U.esc(payload.category || '—') + '</span>' +
          '<span class="k">严重度</span><span class="v">' + U.esc(payload.severity || '—') + '</span></div>' +
          '<div class="hint" style="margin-top:10px">' + U.esc(payload.detail || '') + '</div></div>';
    } else if (type === 'od') {
      html = '<div class="insp-h"><span class="t">OD ' + payload.from + ' → ' + payload.to + '</span><span class="s">OD</span>' +
          '<button class="icon-btn x" data-i-close>' + icon('close') + '</button></div>' +
        '<div class="insp-b"><div class="insp-hero"><b>' + U.int(payload.value) + '</b><span>需求人数</span></div>' +
          '<div class="hint">需求表口径的起点→终点人数，不是引擎实际完成的路径。</div></div>';
    }
    el.innerHTML = html;
    el.onclick = function (e) {
      var b = e.target.closest ? e.target.closest('[data-i-act]') : null;
      if (!b) return;
      var a = b.getAttribute('data-i-act');
      if (a === 'to-station') OR.go('flow', 'station', { station: +payload });
      if (a === 'to-timetable') { S.selTrain = +payload; OR.go('observe', 'timetable'); }
    };
    U.attachTips(el);
  };
  OR.closeInspector = function () {
    var el = U.$('#inspector');
    if (!el) return;
    el.innerHTML = '';
    el.classList.remove('open', 'moment-open', 'intervention-open');
    el.setAttribute('aria-hidden', 'true');
    S.inspectorMode = null;
  };

  /* ------------------------------------------------------------------ 聚焦层 */
  OR.focus = function (id) {
    var fn = OR.focusMap[id];
    if (!fn) return;
    var mask = U.$('#focusMask'), panel = U.$('#focusPanel');
    if (!mask || !panel) return;
    var def = fn();
    panel.innerHTML = '<div class="focus-h"><span class="t">' + U.esc(def.title || '') + '</span><span class="s">' + U.esc(def.sub || '') + '</span>' +
        '<div class="x"><button class="icon-btn" data-close-focus>' + icon('close') + '</button></div></div>' +
      '<div class="focus-b' + (def.flush ? ' flush' : '') + '"></div>' +
      (def.foot ? '<div class="focus-foot">' + def.foot + '</div>' : '');
    var body = U.$('.focus-b', panel);
    try { def.render(body); } catch (e) { body.innerHTML = '<div class="empty"><b>渲染失败</b></div>'; }
    mask.classList.add('open');
    mask.setAttribute('aria-hidden', 'false');
    panel.querySelector('[data-close-focus]').addEventListener('click', OR.closeFocus);
    U.attachTips(panel);
    if (def.onMount) def.onMount(body);
  };
  OR.closeFocus = function () {
    var mask = U.$('#focusMask');
    if (!mask) return;
    mask.classList.remove('open');
    mask.setAttribute('aria-hidden', 'true');
    var panel = U.$('#focusPanel');
    if (panel) panel.innerHTML = '';
  };

  /* ------------------------------------------------------------------ 命令面板 */
  OR.palette = function () {
    var mask = U.$('#paletteMask'), panel = U.$('#palette');
    if (!mask || !panel) return;
    var items = [];
    OR.Router.list().forEach(function (b) {
      b.lenses.forEach(function (l) {
        items.push({ label: b.label + ' / ' + l.label, hint: l.title, act: function () { OR.go(b.id, l.id); } });
      });
    });
    items.push({ label: '导出中心', hint: '运行包 / 报告 / 图表', act: function () { OR.ui.exportCenter.open(); } });
    items.push({ label: '重新载入数据集', hint: '刷新运行上下文', act: function () { OR.reload(); } });
    items.push({ label: '时间指挥台', hint: '精确跳转 J', act: function () { OR.Time.openJump(); } });
    items.push({ label: '关于 ORBIT', hint: '键盘与口径', act: function () { OR.about(); } });
    panel.innerHTML = '<div class="palette-input"><input id="paletteInput" placeholder="搜索视图或动作…" autocomplete="off"></div>' +
      '<div class="palette-list" id="paletteList"></div>';
    mask.classList.add('open');
    mask.setAttribute('aria-hidden', 'false');
    var input = U.$('#paletteInput');
    var list = U.$('#paletteList');
    var sel = 0, filtered = items;
    function paint() {
      list.innerHTML = filtered.slice(0, 12).map(function (it, i) {
        return '<button class="palette-i' + (i === sel ? ' on' : '') + '" data-pi="' + i + '"><b>' + U.esc(it.label) + '</b><span>' + U.esc(it.hint || '') + '</span></button>';
      }).join('') || '<div class="hint" style="padding:10px">没有匹配项</div>';
    }
    function filter() {
      var q = (input.value || '').trim().toLowerCase();
      filtered = items.filter(function (it) { return !q || (it.label + ' ' + (it.hint || '')).toLowerCase().indexOf(q) >= 0; });
      sel = 0; paint();
    }
    input.addEventListener('input', filter);
    input.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') { sel = Math.min(filtered.length - 1, sel + 1); paint(); e.preventDefault(); }
      else if (e.key === 'ArrowUp') { sel = Math.max(0, sel - 1); paint(); e.preventDefault(); }
      else if (e.key === 'Enter') { var it = filtered[sel]; OR.closePalette(); if (it) it.act(); }
      else if (e.key === 'Escape') OR.closePalette();
    });
    U.on(list, 'click', '[data-pi]', function (e, el) {
      var it = filtered[+el.getAttribute('data-pi')];
      OR.closePalette();
      if (it) it.act();
    });
    paint();
    setTimeout(function () { input.focus(); }, 30);
  };
  OR.closePalette = function () {
    var mask = U.$('#paletteMask');
    if (mask) { mask.classList.remove('open'); mask.setAttribute('aria-hidden', 'true'); }
  };

  /* ------------------------------------------------------------------ 口径 / 关于 */
  OR.openBasis = function () {
    var r = OR.Router.resolve(S.board, S.lens);
    var view = r.view || {};
    var prov = (view.prov || []).map(function (k) {
      var s = OR.DATA_STATE[k] || OR.DATA_STATE.derived;
      return '<div class="list-i"><span class="t">' + OR.prov(k) + '</span><span class="r">' + U.esc(s.tip) + '</span></div>';
    }).join('');
    OR.ui.drawer.open({
      title: '本屏口径', sub: (r.def.label + ' / ' + view.label),
      body: '<div class="kv"><span class="k">业务能力</span><span class="v">' + U.esc(view.business || '—') + '</span>' +
          '<span class="k">数据口径</span><span class="v">' + U.esc(view.dataBasis || '—') + '</span>' +
          '<span class="k">运行</span><span class="v">' + U.esc((S.run && S.run.runId) || '—') + '</span></div>' +
        '<div class="sec-title" style="margin-top:12px">可信度</div><div class="list">' + (prov || '<div class="hint">未配置</div>') + '</div>' +
        '<div class="sec-title" style="margin-top:12px">七态说明</div>' +
        '<div style="display:flex;gap:6px;flex-wrap:wrap">' + Object.keys(OR.DATA_STATE).map(function (k) { return OR.prov(k); }).join('') + '</div>' +
        '<div class="banner warn" style="margin-top:12px"><span class="ic">⚠</span><div class="body">未建模、未采集与机制示意不会被隐藏；字段字典在“数据 / 口径”。</div></div>',
      foot: '<button class="btn ghost" id="basisApi">字段字典与接口</button>',
      onMount: function (b, f) {
        U.$('#basisApi').addEventListener('click', function () { OR.ui.drawer.close(); OR.go('data', 'spec'); });
      }
    });
  };

  OR.about = function () {
    OR.ui.drawer.open({
      title: 'ORBIT · 城轨客流-车流仿真推演', sub: 'ABOUT',
      body: '<div style="font-size:12.5px;line-height:1.9;color:var(--tx2)">' +
        '<p style="color:var(--tx1);font-size:14px">五个工作区 · 十三个视图 · 一屏一个答案</p>' +
        '<p>运行＝现在怎么样；客流＝为什么这样；推演＝改一下会怎样；算法＝给算法用；数据＝凭什么信。</p>' +
        '<p style="margin-top:8px">键盘：1–5 切工作区 · 空格播放 · ←→ ±10s · Shift+←→ ±60s · J 时间指挥台 · ⌘K 命令面板 · Esc 关闭浮层。</p>' +
        '<p style="margin-top:8px">数据源：' + U.esc(OR.currentEngineText ? OR.currentEngineText() : '') + ' · 版本 ' + U.esc(S.version || '—') + '</p>' +
        '</div>'
    });
  };

  /* ------------------------------------------------------------------ 运行确认与作业 */
  OR.confirmRun = function (params, opts) {
    params = params || { simSeconds: S.maxT };
    var dur = +params.simSeconds || S.maxT;
    var n = Object.keys(params).length;
    OR.ui.drawer.open({
      title: '运行推演', sub: 'JOB',
      body: '<div class="kv"><span class="k">仿真时长</span><span class="v">' + U.clock(dur) + '</span>' +
          '<span class="k">线路</span><span class="v">' + S.n + ' 站 · 单线</span>' +
          '<span class="k">列车</span><span class="v">' + (S.stats.trainCount || (S.trains || []).length) + ' 列</span>' +
          '<span class="k">下发参数</span><span class="v">' + n + ' 项</span></div>' +
        '<div class="banner warn" style="margin-top:12px"><span class="ic">⚠</span><div class="body"><b>引擎为批处理内核</b><br>' +
          '支持启动 / 进度 / 中止 / 重跑，<b>不支持运行中暂停或单步</b>；回放单步请在底栏使用事件步进。</div></div>' +
        '<pre style="white-space:pre-wrap;font-size:11.5px;line-height:1.6;color:#b9cbd6;margin-top:10px;max-height:200px;overflow:auto">' +
          U.esc(JSON.stringify(params, null, 2)) + '</pre>',
      foot: '<button class="btn ghost" id="runCancel">取消</button><button class="btn primary" id="runGo">确认运行</button>',
      onMount: function (b, f) {
        U.$('#runCancel').addEventListener('click', function () { OR.ui.drawer.close(); });
        U.$('#runGo').addEventListener('click', function () { OR.ui.drawer.close(); doRun(params); });
      }
    });
  };

  function doRun(params) {
    OR.toast('正在启动作业…', 'warn');
    OR.startJob(params).then(function (r) {
      if (!r || !r.ok) { OR.toast('启动失败：' + ((r && r.error) || '未知错误'), 'err'); return; }
      S.jobId = r.jobId;
      try { sessionStorage.setItem('orbit:job-id', String(r.jobId)); } catch (e) {}
      OR.toast('作业 ' + r.jobId + ' 已启动', 'ok');
      OR.jobPollStart(r.jobId);
      if (S.board !== 'simulate' || S.lens !== 'jobs') OR.go('simulate', 'jobs');
    }).catch(function (e) { OR.toast('启动失败：' + e.message, 'err'); });
  }
  OR.doRun = doRun;

  var jobTimer = null;
  OR.jobPollStart = function (jobId) {
    OR.jobPollStop();
    if (!jobId) return;
    S.jobId = jobId;
    var tick = function () {
      OR.jobStatus(jobId, 120).then(function (st) {
        if (S.jobId !== jobId) return;
        var el = U.$('#chipEngine');
        var pct = st && st.progress ? st.progress.percent : 0;
        var done = st && st.done;
        var failed = done && st.returncode !== 0;
        if (el) {
          el.innerHTML = '<span class="dot ' + (failed ? 'warn' : '') + '"></span>' +
            (done ? (failed ? '作业失败' : '作业完成') : '作业 ' + (pct || 0) + '%');
        }
        if (done) {
          OR.jobPollStop();
          if (!failed) {
            OR.toast('作业完成，正在载入结果…', 'ok');
            OR.Run.refresh().then(function () { OR.render(); });
          } else {
            OR.toast('作业失败：returncode=' + st.returncode, 'err');
          }
        }
      }).catch(function () { OR.jobPollStop(); });
    };
    tick();
    jobTimer = setInterval(tick, 1500);
  };
  OR.jobPollStop = function () { if (jobTimer) clearInterval(jobTimer); jobTimer = null; };
  OR.setConsoleMode = function () {};

  /* ------------------------------------------------------------------ 演示 */
  var DEMO = [
    { b: 'observe', l: 'overview', t: '全线态势', s: '五个 KPI＋运营舞台：先看现在发生了什么。' },
    { b: 'observe', l: 'timetable', t: '运行图', s: '滚轮缩放，Shift+拖动框选 01:00–01:30，右侧看偏差。' },
    { b: 'observe', l: 'congestion', t: '拥挤度', s: '阈值 80%，榜单第一名点一下跳到该时刻。' },
    { b: 'flow', l: 'station', t: '车站', s: '节点与微观双模；没有轨迹的站会明确标注。' },
    { b: 'simulate', l: 'scenario', t: '场景', s: '33 项参数分级；预检后一次下发。' },
    { b: 'simulate', l: 'jobs', t: '作业', s: '进度、日志、产物；引擎不支持暂停/单步。' },
    { b: 'simulate', l: 'compare', t: '对比', s: '本次 vs 基线，自动给结论。' },
    { b: 'algo', l: 'experiment', t: '算法', s: '适应度评估会真实重跑引擎。' },
    { b: 'data', l: 'spec', t: '口径', s: '接口目录、能力矩阵、字段可用性。' }
  ];
  OR.demoStart = function () { S.demo = { i: 0 }; demoGo(0); };
  OR.demoExit = function () { S.demo = null; U.$$('#demoBar').forEach(function (e) { e.remove(); }); };
  function demoGo(i) {
    if (!S.demo) return;
    S.demo.i = U.clamp(i, 0, DEMO.length - 1);
    var step = DEMO[S.demo.i];
    OR.go(step.b, step.l);
    var bar = U.$('#demoBar');
    if (!bar) {
      bar = document.createElement('div');
      bar.id = 'demoBar';
      bar.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);bottom:calc(var(--h-bar) + 14px);z-index:90;' +
        'display:flex;align-items:center;gap:10px;padding:8px 12px;border-radius:10px;border:1px solid rgba(83,215,242,.35);' +
        'background:rgba(6,14,22,.96);box-shadow:var(--shadow-pop);max-width:min(760px,92vw)';
      document.body.appendChild(bar);
    }
    bar.innerHTML = '<span class="badge accent">' + (S.demo.i + 1) + '/' + DEMO.length + '</span>' +
      '<b style="font-size:13px;color:var(--tx1)">' + U.esc(step.t) + '</b>' +
      '<span class="hint" style="flex:1">' + U.esc(step.s) + '</span>' +
      '<button class="btn sm" data-demo="prev">上一步</button>' +
      '<button class="btn sm primary" data-demo="next">下一步</button>' +
      '<button class="btn sm ghost" data-demo="exit">退出</button>';
    bar.onclick = function (e) {
      var b = e.target.closest ? e.target.closest('[data-demo]') : null;
      if (!b) return;
      var a = b.getAttribute('data-demo');
      if (a === 'exit') OR.demoExit();
      else if (a === 'prev') demoGo(S.demo.i - 1);
      else if (a === 'next') { if (S.demo.i >= DEMO.length - 1) OR.demoExit(); else demoGo(S.demo.i + 1); }
    };
  }

  /* ------------------------------------------------------------------ 度量 */
  OR.checkNoScroll = checkNoScroll;
  function checkNoScroll() {
    var m = OR.metrics();
    if (!m.noScroll && window.innerWidth >= 1000) {
      console.warn('[ORBIT] 页面出现纵向滚动：scrollH=' + m.scrollH + ' innerH=' + m.innerH);
    }
  }

  OR.parseHash = function () { return OR.Router.parseHash(); };
})();
