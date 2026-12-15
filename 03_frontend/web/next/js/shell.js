/* ============================================================================
   shell.js —— 外壳：rail / 顶栏 / 板头 / 时间轴 / 路由 / 检视器 / 聚焦层 / 命令面板
   ========================================================================== */
(function () {
  'use strict';
  var OR = window.OR, U = OR.U, S = OR.S;

  var BOARDS = OR.BOARDS;

  function boardList() { return OR.Router.list(); }

  function timeMax() {
    if (OR.ResultSource && OR.ResultSource.timeMax) {
      var m = OR.ResultSource.timeMax();
      if (m > 0) return m;
    }
    return S.maxT || 0;
  }

  function rebuildScrubTicks() {
    var scrub = U.$('#scrub');
    if (!scrub) return;
    U.$$('.tick', scrub).forEach(function (t) { if (t.parentNode) t.parentNode.removeChild(t); });
    var max = timeMax() || 1;
    for (var t = 900; t < max; t += 900) {
      var tick = document.createElement('i');
      tick.className = 'tick';
      tick.style.left = (t / max * 100) + '%';
      scrub.appendChild(tick);
    }
  }

  OR.refreshTimeScale = function () {
    var tm = timeMax();
    if (S.t > tm) { S.t = tm; S.tF = tm; }
    rebuildScrubTicks();
    if (OR.Time && OR.Time.rebuildEvents) OR.Time.rebuildEvents();
    if (OR.Time && OR.Time.update) OR.Time.update();
  };

  OR.onResultSource = function () {
    OR.refreshTimeScale();
  };

  /* ------------------------------------------------------------------ 构建外壳 */
  OR.buildShell = function () {
    var rail = U.$('#rail');
    rail.innerHTML =
      '<div class="rail-logo" title="ORBIT · 单线轨道推演中枢">' +
        '<svg viewBox="0 0 48 48" fill="none"><circle cx="24" cy="24" r="17" stroke="currentColor" stroke-width="1.1" opacity=".45"/><circle cx="24" cy="24" r="8.5" stroke="currentColor" stroke-width="1.4"/><circle cx="24" cy="24" r="2" fill="currentColor"/><path d="M7 24h11M30 24h11" stroke="currentColor" stroke-width="1.1" opacity=".7"/></svg>' +
      '</div>' +
      '<div class="rail-mode">MODE</div>' +
      '<nav class="rail-nav" id="railNav">' + boardList().map(function (b) {
        return '<button class="nav" data-board="' + b.id + '" data-tip="' + b.idx + ' · ' + b.label + ' / ' + b.en + '">' +
          '<i class="nav-index">' + b.idx + '</i>' + OR.icon(b.icon) + '<span>' + b.label + '</span></button>';
      }).join('') + '</nav>' +
      '<div class="rail-foot">' +
        '<button class="nav" data-act="palette" data-tip="命令面板 · ⌘K">' + OR.icon('search') + '</button>' +
        '<button class="nav" data-act="refresh" data-tip="重新加载数据集">' + OR.icon('refresh') + '</button>' +
        '<button class="nav" data-act="about" data-tip="关于 ORBIT">' + OR.icon('help') + '</button>' +
      '</div>';

    U.$('#topbar').innerHTML =
      '<div class="brand">' +
        '<span class="brand-mark"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/><path d="M12 2v4M12 18v4M2 12h4M18 12h4"/></svg></span>' +
        '<div><b>ORBIT</b><small>RAIL SIMULATION COMMAND</small></div>' +
      '</div>' +
      '<div class="crumb" id="crumb"></div>' +
      '<div class="tb-spacer"></div>' +
      '<div class="tb-right" id="tbRight">' +
        '<span class="chip hide-xs" id="chipDataset">—</span>' +
        '<span class="chip" id="chipEngine"><span class="dot"></span>引擎</span>' +
        '<button class="searchbtn demo-entry" data-act="demo">' + OR.icon('play') + '<span>演示</span></button>' +
        '<button class="searchbtn motion-toggle" data-act="motion" data-motion-mode="system" title="动画：跟随系统">' +
          OR.icon('settings') + '<span class="motion-label">跟随系统</span></button>' +
        '<button class="searchbtn" data-act="palette">' + OR.icon('search') + '<kbd>⌘K</kbd></button>' +
        '<button class="btn-run" data-act="run">' + OR.icon('params') + '<span>新建场景</span></button>' +
      '</div>';

    U.$('#boardhead').innerHTML =
      '<span class="bh-idx" id="bhIdx">01</span>' +
      '<span class="bh-name"><b id="bhName">运行</b><em id="bhEn">OPERATIONS</em></span>' +
      '<div class="lenses" id="lenses"></div>' +
      '<div class="bh-spacer"></div>' +
      '<div class="bh-right">' +
        '<div class="result-source off" id="resultSourceSwitch" role="group" aria-label="结果源">' +
          '<span class="rs-cap">结果源</span>' +
          '<button type="button" data-result-source="actual">实测回放</button>' +
          '<button type="button" data-result-source="projection">场景投影</button>' +
        '</div>' +
        '<button type="button" class="task-chip" id="taskChip" data-act="tasks" title="后台任务">' +
          '<i class="task-dot"></i><span>任务</span><em id="taskBadge">—</em></button>' +
        '<span class="bh-context" id="bhContext">T+ 00:20:00 · 已暂停</span><span id="bhSlot"></span>' +
        '<button class="icon-btn" data-act="refresh" data-tip="重新加载数据集">' + OR.icon('refresh') + '</button>' +
      '</div>';

    var speedIdx = 0, speedMatched = false;
    (OR.SPEED_OPTIONS || []).forEach(function (s, i) {
      if (S.speedMode === 'max' ? s.value === 'max' : +s.value === +S.speed) {
        speedIdx = i;
        speedMatched = true;
      }
    });
    if (!speedMatched) speedIdx = 0;
    var tr = U.$('#transport');
    tr.innerHTML =
      '<div class="transport-controls">' +
        '<button class="event-step prev" data-act="prev-event" data-tip="上一事件（Shift+←）">' + OR.icon('chevron') + '</button>' +
        '<button class="play" data-act="play" data-tip="开始播放（空格）">' + OR.icon('play') + '</button>' +
        '<button class="event-step next" data-act="next-event" data-tip="下一事件（Shift+→）">' + OR.icon('chevron') + '</button>' +
      '</div>' +
      '<button class="tcode" id="tcode" data-act="time-jump" data-tip="打开时间指挥台（J）">' +
        '<span>T+</span><b>00:20:00</b><em>/ 03:03:20</em></button>' +
      '<div class="scrub" id="scrub"><div class="track"></div><div class="fill" id="scrubFill"></div>' +
        '<div class="events" id="scrubEvents"></div><div class="thumb" id="scrubThumb"></div>' +
        '<div class="scrub-tip" id="scrubTip">T+00:00:00</div></div>' +
      '<div class="speed-dial" id="speedDial">' +
        '<span class="speed-cap">倍速</span>' +
        '<input type="range" class="sd-range" id="speedRange" min="0" max="' + ((OR.SPEED_OPTIONS || []).length - 1) + '" step="1" value="' + speedIdx + '" aria-label="播放倍速">' +
        '<output id="speedOut" for="speedRange">' + ((OR.SPEED_OPTIONS[speedIdx] || {}).label || '') + '</output>' +
      '</div>' +
      '<div class="tright">' +
        '<button class="deck-action" data-act="moment" data-tip="查看当前时刻全部细节">' + OR.icon('layers') + '<span>时刻</span></button>' +
        '<button class="deck-action accent" data-act="intervene" data-tip="在冻结时刻设置参数干预">' + OR.icon('params') + '<span>干预</span></button>' +
        '<span class="chip mute" id="chipSpeed">已暂停</span>' +
      '</div>';

    // 刻度
    rebuildScrubTicks();

    // 全局任务抽屉：任务不是一种视图模式，不改变当前结果源与时间轴
    var oldDrawer = U.$('#jobDrawer');
    if (oldDrawer) oldDrawer.parentNode.removeChild(oldDrawer);
    var drawer = document.createElement('div');
    drawer.className = 'job-drawer';
    drawer.id = 'jobDrawer';
    drawer.innerHTML =
      '<div class="job-drawer-h"><span>任务</span>' +
        '<button type="button" class="icon-btn" id="jobDrawerClose" aria-label="关闭任务面板">' + OR.icon('close') + '</button></div>' +
      '<div class="job-console" id="jobConsole"></div>';
    document.body.appendChild(drawer);

    try {
      var savedMotion = localStorage.getItem('orbit:motion-mode');
      if (savedMotion === 'system' || savedMotion === 'reduced' || savedMotion === 'full') S.motionMode = savedMotion;
    } catch (e) {}
    applyMotionMode();
    bindShell();
    buildDemoBar();
    updateChips();
    OR.Time.start();
    if (OR.Time.restoreSpeed) OR.Time.restoreSpeed();
    try {
      var savedJob = sessionStorage.getItem('orbit:job-id');
      if (savedJob) S.jobId = savedJob;
    } catch (e) {}
    OR.renderJobConsole();
    OR.ensureReadableText(document);
    if (window.MutationObserver) {
      var readabilityObserver = new MutationObserver(U.debounce(function () {
        OR.ensureReadableText(document);
      }, 50));
      readabilityObserver.observe(document.body, { childList: true, subtree: true });
    }
  };

  /* ------------------------------------------------------------------ 事件 */
  function bindShell() {
    U.on(document, 'click', '[data-board]', function (e, el) {
      OR.go(el.getAttribute('data-board'));
    });
    U.on(document, 'click', '[data-lens]', function (e, el) {
      OR.go(S.board, el.getAttribute('data-lens'));
    });
    U.on(document, 'click', '[data-act]', function (e, el) {
      var act = el.getAttribute('data-act');
      if (act === 'palette') OR.palette();
      else if (act === 'demo') OR.demoStart();
      else if (act === 'motion') OR.cycleMotion();
      else if (act === 'refresh') OR.reload();
      else if (act === 'run') {
        if (S.board === 'simulate' && S.lens === 'scenario') OR.toast('当前已在场景编辑', 'ok');
        else OR.go('simulate', 'scenario');
      }
      else if (act === 'play') OR.Time.toggle();
      else if (act === 'time-jump') OR.Time.openJump();
      else if (act === 'prev-event') OR.Time.previousEvent();
      else if (act === 'next-event') OR.Time.nextEvent();
      else if (act === 'moment') OR.Moment.open('overview');
      else if (act === 'intervene') OR.Interventions.open();
      else if (act === 'about') OR.about();
      else if (act === 'tasks') OR.toggleTaskDrawer();
    });
    U.on(document, 'click', '[data-speed]', function (e, el) {
      OR.Time.setSpeed(el.getAttribute('data-speed'));
    });
    var speedRange = U.$('#speedRange');
    if (speedRange) {
      speedRange.addEventListener('input', function () {
        var opt = (OR.SPEED_OPTIONS || [])[+speedRange.value];
        if (opt) OR.Time.setSpeed(String(opt.value));
      });
    }
    U.on(document, 'click', '[data-result-source]', function (e, el) {
      if (OR.ResultSource) OR.ResultSource.set(el.getAttribute('data-result-source'));
    });
    var jobDrawerClose = U.$('#jobDrawerClose');
    if (jobDrawerClose) jobDrawerClose.addEventListener('click', function () { OR.closeTaskDrawer(); });

    // 时间轴
    var scrub = U.$('#scrub');
    var dragging = false;
    function seek(e) {
      var r = scrub.getBoundingClientRect();
      OR.Time.seek(U.clamp((e.clientX - r.left) / r.width, 0, 1) * timeMax(), { pause: true, sync: false, source: 'scrub' });
    }
    function updateScrubTip(e) {
      var tip = U.$('#scrubTip');
      if (!tip) return;
      var r = scrub.getBoundingClientRect();
      if (!r.width) return;
      var p = U.clamp((e.clientX - r.left) / r.width, 0, 1);
      tip.style.left = (p * 100) + '%';
      tip.textContent = 'T+' + U.clock(p * (timeMax() || 0));
    }
    scrub.addEventListener('pointerdown', function (e) {
      dragging = true;
      scrub.classList.add('dragging');
      OR.Time.pause({ silent: true, sync: false });
      scrub.setPointerCapture(e.pointerId);
      seek(e);
      updateScrubTip(e);
    });
    scrub.addEventListener('pointermove', function (e) {
      updateScrubTip(e);
      if (dragging) seek(e);
    });
    scrub.addEventListener('pointerup', function () { dragging = false; scrub.classList.remove('dragging'); OR.Router.sync(); });
    scrub.addEventListener('pointercancel', function () { dragging = false; scrub.classList.remove('dragging'); });
    scrub.addEventListener('pointerleave', function () { if (!dragging) scrub.classList.remove('dragging'); });

    // 键盘
    document.addEventListener('keydown', function (e) {
      var tag = (e.target && e.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA') {
        if (e.key === 'Escape') e.target.blur();
        return;
      }
      if (S.demo && (e.key === 'ArrowLeft' || e.key === 'ArrowRight' ||
        e.key === 'PageUp' || e.key === 'PageDown' || e.key === 'Escape')) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); OR.palette(); return; }
      if (e.key === 'Escape') { OR.closeFocus(); OR.closePalette(); OR.closeInspector(); return; }
      if (e.code === 'Space') { e.preventDefault(); OR.Time.toggle(); return; }
      if (e.key === 'j' || e.key === 'J') { e.preventDefault(); OR.Time.openJump(); return; }
      if (e.key === 'ArrowLeft') { e.preventDefault(); OR.Time.step(e.shiftKey ? -60 : -10); return; }
      if (e.key === 'ArrowRight') { e.preventDefault(); OR.Time.step(e.shiftKey ? 60 : 10); return; }
      if (e.key === 'Home') { e.preventDefault(); OR.Time.seek(0, { pause: true, sync: true }); return; }
      if (e.key === 'End') { e.preventDefault(); OR.Time.seek(timeMax(), { pause: true, sync: true }); return; }
      if (e.key === '1') OR.go('observe');
      if (e.key === '2') OR.go('explain');
      if (e.key === '3') OR.go('simulate');
      if (e.key === '4') OR.go('system');
      if (e.key === 'f' || e.key === 'F') { var f = U.$('[data-focus]'); if (f) f.click(); }
    });

    window.addEventListener('resize', U.debounce(function () { checkNoScroll(); }, 200));
    window.addEventListener('hashchange', function () {
      var r = parseHash();
      if (r) {
        if (r.board !== S.board || r.lens !== S.lens) {
          S.board = r.board; S.lens = r.lens; S.lastLens[r.board] = r.lens;
        }
        if (r.station) S.traceStation = r.station;
        if (r.ptype) S.platTypeOverride = r.ptype;
        if (r.layer) S.platLayer = r.layer;
        if (r.linekind) S.lineKindOverride = r.linekind;
        if (r.t != null) OR.Time.seek(r.t, { pause: r.pause !== false, sync: false });
        if (r.mode) OR.setConsoleMode(r.mode);
        if (r.source) {
          S.resultSource = r.source;
          try { localStorage.setItem('orbit:result-source', r.source); } catch (e) {}
        }
        if (r.train != null && r.board === 'simulate' && r.lens === 'scenario') {
          S.scenarioTrainFocus = +r.train;
          S.trainActionOpen = true;
        }
        if (OR.ResultSource) OR.ResultSource.syncBody();
        OR.render();
      }
    });

    U.on(document, 'click', '[data-focus]', function (e, el) {
      OR.focus(el.getAttribute('data-focus'));
    });
    U.on(document, 'click', '[data-i-close]', function () { OR.closeInspector(); });
    U.on(document, 'click', '[data-i-act]', function (e, el) {
      OR.inspectorAction(el.getAttribute('data-i-act'));
    });
  }

  /* ------------------------------------------------------------------ 路由 */
  function routeHash() {
    return OR.Router.routeHash();
  }
  function parseHash() {
    return OR.Router.parseHash();
  }

  OR.go = function (board, lens, params) {
    OR.closeFocus();
    OR.closePalette();
    board = board || S.board;
    lens = lens || S.lastLens[board] || 'overview';
    var resolved = OR.Router.resolve(board, lens);
    board = resolved.board;
    lens = resolved.lens;
    if (params) {
      if (params.station) S.traceStation = params.station;
      if (params.t != null) OR.Time.seek(params.t, { pause: params.pause !== false, sync: false });
      if (params.sel) S.sel = params.sel;
    }
    S.board = board; S.lens = lens; S.lastLens[board] = lens;
    OR.render();
    OR.Router.sync();
  };

  function applyMotionMode() {
    var labels = { system: '跟随系统', reduced: '减少动画', full: '完整动画' };
    document.documentElement.setAttribute('data-motion', S.motionMode);
    var btn = U.$('[data-act="motion"]');
    if (btn) {
      btn.setAttribute('data-motion-mode', S.motionMode);
      btn.title = '动画：' + (labels[S.motionMode] || '跟随系统');
      var label = U.$('.motion-label', btn);
      if (label) label.textContent = labels[S.motionMode] || '跟随系统';
    }
  }

  OR.cycleMotion = function () {
    var order = ['system', 'reduced', 'full'];
    S.motionMode = order[(order.indexOf(S.motionMode) + 1) % order.length];
    try { localStorage.setItem('orbit:motion-mode', S.motionMode); } catch (e) {}
    applyMotionMode();
    OR.toast('动画模式：' + (S.motionMode === 'system' ? '跟随系统' :
      (S.motionMode === 'reduced' ? '减少动画' : '完整动画')), 'ok');
  };

  /* ------------------------------------------------------------------ 演示路径 */
  var DEMO_STEPS = [
    { board: 'observe', lens: 'overview', title: '全线态势',
      body: '查看当前时段的运行状态、关键指标、列车位置与站台压力。',
      time: 1200, evidence: '数据集实测' },
    { board: 'observe', lens: 'network', title: '运行图与线网',
      body: '在运行图上定位高负载区间与列车，查看载客、到发与线路状态。',
      time: 2400, evidence: '数据集实测' },
    { board: 'observe', lens: 'overview', title: '车站节点动画',
      body: '点击运营舞台上的车站节点，进入节点级回放，观察在场、门洞和上下车。',
      time: 2400, evidence: '节点聚合' },
    { board: 'explain', lens: 'demand', title: '客流需求与节律',
      body: '从 OD 矩阵与到达节律看清客流从哪里来、到哪里去。',
      time: 4200, evidence: '需求表聚合' },
    { board: 'simulate', lens: 'scenario', title: '场景编辑',
      body: '六个场景模块合成在同一张控制图内；拖动滑杆或输入数值，影响摘要即时更新；查看投影进入结果视图，提交推演生成完整运行。',
      time: 4200, evidence: '场景投影' },
    { board: 'simulate', lens: 'runs', title: '方案对比',
      body: '选择基线，比较当前结果与基线在候车、运能与完成出站上的差异。',
      time: 4200, evidence: '基线差异' },
    { board: 'simulate', lens: 'diagnostics', title: '约束与诊断',
      body: '按约束检查推演结果，查看处置建议与证据。',
      time: 4200, evidence: '约束校核' },
    { board: 'system', lens: 'pipeline', title: '推演数据管道',
      body: '查看从输入、推演到数据集与报告的完整生产链路。',
      time: 4200, evidence: '管道状态' },
    { board: 'system', lens: 'algo', title: '算法实验',
      body: '评估策略适应度，管理实验参数并查看结果。',
      time: 4200, evidence: '实验接口' },
    { board: 'system', lens: 'api', title: '接口目录',
      body: '核对系统公开的接口、字段与数据结构。',
      time: 4200, evidence: '接口目录' }
  ];

  function buildDemoBar() {
    var old = U.$('#demoFloat');
    if (old) old.remove();
    var el = document.createElement('div');
    el.id = 'demoFloat';
    el.className = 'demo-float';
    el.setAttribute('aria-hidden', 'true');
    el.setAttribute('aria-live', 'polite');
    document.body.appendChild(el);
  }

  function renderDemo() {
    var el = U.$('#demoFloat');
    if (!el) return;
    if (!S.demo) {
      el.classList.remove('open');
      el.setAttribute('aria-hidden', 'true');
      return;
    }
    var step = DEMO_STEPS[S.demo.index];
    el.innerHTML = '<div class="demo-h"><span>演示路径</span><b>' + (S.demo.index + 1) + ' / ' + DEMO_STEPS.length + '</b>' +
      '<button class="icon-btn" data-demo-act="exit" title="退出演示">' + OR.icon('close') + '</button></div>' +
      '<div class="demo-progress">' + DEMO_STEPS.map(function (x, i) {
        return '<i class="' + (i <= S.demo.index ? 'on' : '') + '"></i>';
      }).join('') + '</div>' +
      '<h3>' + U.esc(step.title) + '</h3><p>' + U.esc(step.body) + '</p>' +
      '<div class="demo-evidence">' + OR.icon('info') + '<span>' + U.esc(step.evidence || '演示视图') + '</span></div>' +
      '<div class="demo-hint">← / → 切换步骤 · Esc 退出</div>' +
      '<div class="demo-f"><button class="btn" data-demo-act="prev"' + (S.demo.index ? '' : ' disabled') + '>上一步</button>' +
      '<button class="btn primary" data-demo-act="' + (S.demo.index === DEMO_STEPS.length - 1 ? 'exit' : 'next') + '">' +
      (S.demo.index === DEMO_STEPS.length - 1 ? '完成演示' : '下一步') + '</button></div>';
    el.classList.add('open');
    el.setAttribute('aria-hidden', 'false');
  }

  function demoGo(index) {
    if (!S.demo) return;
    var now = Date.now();
    if (S.demo.lastNav && now - S.demo.lastNav < 260) return;
    S.demo.lastNav = now;
    S.demo.index = U.clamp(index, 0, DEMO_STEPS.length - 1);
    var step = DEMO_STEPS[S.demo.index];
    if (step.time != null) OR.Time.seek(step.time, { pause: true, sync: false });
    if (step.station) S.traceStation = step.station;
    if (step.layer) S.platLayer = step.layer;
    OR.go(step.board, step.lens);
    renderDemo();
  }

  OR.demoStart = function () {
    S.demo = { index: 0, lastNav: 0 };
    demoGo(0);
  };
  OR.demoExit = function () {
    S.demo = null;
    renderDemo();
  };
  document.addEventListener('click', function (e) {
    var b = e.target && e.target.closest ? e.target.closest('[data-demo-act]') : null;
    if (!b || !S.demo) return;
    var act = b.getAttribute('data-demo-act');
    if (act === 'next') demoGo(S.demo.index + 1);
    else if (act === 'prev') demoGo(S.demo.index - 1);
    else OR.demoExit();
  });
  document.addEventListener('keydown', function (e) {
    if (!S.demo) return;
    var tag = (e.target && e.target.tagName) || '';
    if (/INPUT|TEXTAREA|SELECT/.test(tag)) return;
    if (e.key === 'ArrowRight' || e.key === 'PageDown') {
      e.preventDefault();
      demoGo(S.demo.index + 1);
    } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
      e.preventDefault();
      demoGo(S.demo.index - 1);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      OR.demoExit();
    }
  });

  OR.reload = function () {
    OR.toast('正在重新加载数据集…', 'warn');
    OR.load().then(function () {
      if (S.error) { OR.toast(S.error, 'err'); return; }
      updateChips();
      OR.Time.rebuildEvents();
      OR.render();
      OR.toast('数据集已重载', 'ok');
    });
  };

  /* ------------------------------------------------------------------ 渲染 */
  OR.render = function () {
    if (!S.ready) return;
    if (S.error) { renderError(); return; }
    var route = OR.Router.resolve(S.board, S.lens);
    S.board = route.board;
    S.lens = route.lens;
    var def = route.def;
    var view = route.view;
    var target = OR.Router.target(S.board, S.lens);
    document.body.setAttribute('data-view', S.board + '-' + S.lens);
    if (OR.ResultSource) {
      OR.ResultSource.syncBody();
      OR.ResultSource.syncUI();
    }

    U.$$('#railNav .nav').forEach(function (b) {
      b.classList.toggle('on', b.getAttribute('data-board') === S.board);
    });
    U.$('#bhIdx').textContent = def.idx;
    U.$('#bhName').textContent = def.label;
    U.$('#bhEn').textContent = def.en;
    U.$('#crumb').innerHTML = '<span>' + def.label + '</span><i>/</i><b class="here">' + lensLabel(def) + '</b>';
    U.$('#lenses').innerHTML = def.lenses.map(function (l) {
      return '<button class="lens ' + (l.id === S.lens ? 'on' : '') + '" data-lens="' + l.id + '">' + l.label + '</button>';
    }).join('');
    U.$('#bhSlot').innerHTML = '';

    var canvas = U.$('#canvas');
    // 清理上一屏
    if (S.current && S.current.destroy) { try { S.current.destroy(); } catch (e) {} }
    S.current = null;
    OR.clearResize();
    OR.charts.stopAll();
    canvas.innerHTML = '';

    var defs = OR.boardDefs[target.board];
    if (!defs) { canvas.innerHTML = '<div class="empty"><b>模块未装配</b></div>'; return; }
    var lens = defs[target.lens];
    if (!lens) { canvas.innerHTML = '<div class="empty"><b>透镜未装配</b></div>'; return; }

    var showSourceBadge = !!(OR.ResultSource && OR.ResultSource.applies(S.board, S.lens));
    var sourceBadge = showSourceBadge ? '<span class="page-source-badge" data-source="' + U.esc(OR.ResultSource.get()) + '"><i></i>' + U.esc(OR.ResultSource.label()) + '</span>' : '';
    canvas.innerHTML =
      '<section class="page-intro">' +
        '<div class="page-intro-main"><h1>' + U.esc(view.title || view.label) + sourceBadge + '</h1></div>' +
        '<div class="page-intro-side"><span>当前时间</span><b id="pageTime">T+' + OR.Time.clock(S.t) + '</b>' +
          '<em id="pageMode">' + (S.playing ? OR.speedLabel() + ' 播放' : '已暂停') + '</em></div>' +
      '</section><p class="sr-only" id="viewSummary" aria-live="polite"></p><div class="view-content" id="viewContent"></div>';
    var content = U.$('#viewContent');
    try {
      S.current = lens.render(content) || null;
    } catch (e) {
      console.error(e);
      content.innerHTML = '<div class="empty"><b>渲染失败</b><span>' + U.esc(e.message) + '</span></div>';
    }
    // 入场
    requestAnimationFrame(function () {
      U.$$('.tile', content).forEach(function (el, i) {
        el.style.setProperty('--i', i);
        el.classList.add('in');
      });
      U.attachTips(canvas);
      OR.updateAccessibleSummary();
      checkNoScroll();
      OR.ensureReadableText(canvas);
    });
    if (OR.refreshTimeScale) OR.refreshTimeScale();
    OR.Time.update();
  };

  function lensLabel(def) {
    var l = def.lenses.filter(function (x) { return x.id === S.lens; })[0];
    return l ? l.label : '';
  }

  OR.updateAccessibleSummary = function () {
    var el = U.$('#viewSummary');
    if (!el) return;
    var def = OR.Router.resolve(S.board, S.lens);
    var title = def && def.view ? def.view.title : '当前视图';
    var text = title + '。当前 ' + S.n + ' 站，' +
      (S.stats && S.stats.trainCount ? S.stats.trainCount : S.trains.length) + ' 个车次，时间 T+' +
      OR.Time.clock(S.t) + '。' + (OR.ResultSource ? '结果源：' + OR.ResultSource.label() + '。' : '');
    if (S.reviewWindow) {
      text += '分析窗口 T+' + OR.Time.clock(S.reviewWindow.from) + ' 至 T+' +
        OR.Time.clock(S.reviewWindow.to) + '。';
    }
    el.textContent = text;
  };

  function renderError() {
    U.$('#canvas').innerHTML = '<div class="empty" style="height:100%"><b>数据集不可用</b><span>' + U.esc(S.error) +
      '</span><span>请先运行 <code>03_frontend\\run.bat</code> 生成 dataset.json</span></div>';
  }

  OR.setBoardActions = function (html) { U.$('#bhSlot').innerHTML = html || ''; U.attachTips(U.$('#bhSlot')); };

  /* ------------------------------------------------------------------ 时钟 */
  function updateTransport() {
    OR.Time.update();
    var pt = U.$('#pageTime');
    var pm = U.$('#pageMode');
    if (pt) pt.textContent = 'T+' + OR.Time.clock(S.t);
    if (pm) pm.textContent = S.playing ? OR.speedLabel() + ' 播放' : '已暂停';
    var bc = U.$('#bhContext');
    if (bc) bc.textContent = 'T+' + OR.Time.clock(S.t) + ' · ' + (S.playing ? OR.speedLabel() + ' 播放' : '已暂停');
  }

  OR.togglePlay = function () { OR.Time.toggle(); };

  /* ------------------------------------------------------------------ 顶部状态 */
  OR.updateChips = updateChips;
  function updateChips() {
    if (!S.ready) return;
    var ds = U.$('#chipDataset');
    if (ds) {
      ds.innerHTML = '<span class="dot"></span>' + S.n + ' 站 · ' + (S.stats.trainCount || S.trains.length) + ' 列 · ' + U.clock(S.maxT).slice(0, 5);
      ds.setAttribute('data-tip', '数据集生成于 ' + (S.generatedAt || '—') + '<br/>版本 ' + (S.version || '—'));
    }
    var en = U.$('#chipEngine');
    if (en) {
      var ok = S.engine && S.engine.compiler;
      en.innerHTML = '<span class="dot ' + (ok ? '' : 'warn') + '"></span>' + (ok ? '引擎就绪' : '引擎未编译');
      en.setAttribute('data-tip', ok ? '编译器：' + S.engine.compiler + '<br/>数据集：' + S.generatedAt : '引擎：待接入');
    }
    U.attachTips(document);
    var sp = U.$('#chipSpeed');
    if (sp) sp.textContent = S.playing ? OR.speedLabel() + ' 播放' : '已暂停';
  }

  OR.setConsoleMode = function (mode, silent) {
    mode = mode === 'job' ? 'job' : 'replay';
    S.consoleMode = mode;
    try { sessionStorage.setItem('orbit:console-mode', mode); } catch (e) {}
    if (mode === 'job') OR.openTaskDrawer();
    if (!silent) OR.Router.sync();
  };

  OR.openTaskDrawer = function () {
    var d = U.$('#jobDrawer');
    if (!d) return;
    d.classList.add('open');
    d.setAttribute('aria-hidden', 'false');
    OR.renderJobConsole();
  };
  OR.closeTaskDrawer = function () {
    var d = U.$('#jobDrawer');
    if (!d) return;
    d.classList.remove('open');
    d.setAttribute('aria-hidden', 'true');
  };
  OR.toggleTaskDrawer = function () {
    var d = U.$('#jobDrawer');
    if (!d) return;
    if (d.classList.contains('open')) OR.closeTaskDrawer();
    else OR.openTaskDrawer();
  };

  OR.updateTaskChip = function (state) {
    var chip = U.$('#taskChip'), badge = U.$('#taskBadge');
    if (!chip || !badge) return;
    if (!S.jobId) {
      chip.classList.remove('running', 'done', 'failed');
      badge.textContent = '—';
      chip.setAttribute('title', '后台任务');
      return;
    }
    var key = state && state.key ? state.key : 'queued';
    var label = state && state.label ? state.label : '处理中';
    chip.classList.toggle('running', key === 'queued' || key === 'running');
    chip.classList.toggle('done', key === 'done');
    chip.classList.toggle('failed', key === 'failed' || key === 'aborted' || key === 'invalid');
    badge.textContent = label;
    chip.setAttribute('title', '任务 ' + S.jobId + ' · ' + label);
  };

  var jobPollTimer = null;
  OR.jobPollStart = function (jobId) {
    OR.jobPollStop();
    if (!jobId) return;
    S.jobId = jobId;
    try { sessionStorage.setItem('orbit:job-id', String(jobId)); } catch (e) {}
    jobPollTimer = setInterval(function () {
      pollJobOnce(jobId);
    }, 1200);
    pollJobOnce(jobId);
  };
  OR.jobPollStop = function () {
    if (jobPollTimer) clearInterval(jobPollTimer);
    jobPollTimer = null;
  };
  function jobState(st) {
    if (st && st.ok === false) return { key: 'invalid', label: '作业已失效' };
    if (!st) return { key: 'unknown', label: '状态未知' };
    if (st.aborted) return { key: 'aborted', label: '中止' };
    if (st.done && st.returncode === 0) return { key: 'done', label: '完成' };
    if (st.done) return { key: 'failed', label: '失败 · rc=' + st.returncode };
    if (!st.done && ((st.progress && st.progress.percent > 0) || st.lineCount > 0)) return { key: 'running', label: '运行' };
    return { key: 'queued', label: '排队' };
  }
  function pollJobOnce(id) {
    OR.jobStatus(id, 400).then(function (st) {
      if (S.jobId !== id) return;
      var state = jobState(st);
      OR.updateTaskChip(state);
      var statusEl = U.$('#jobStatus');
      if (!statusEl) return;
      var pct = st && st.progress ? st.progress.percent : 0;
      var elapsed = st && st.elapsed != null ? Math.round(st.elapsed) : 0;
      var estimated = st && st.progress && st.progress.estimated;
      statusEl.innerHTML = '<span>作业</span><b>' + U.esc(id) + '</b><em>' + U.esc(state.label) +
        ' · ' + pct + '%' + (estimated ? ' ≈估算' : '') + '</em>' +
        '<span>' + elapsed + ' s</span>';
      var abort = U.$('[data-job-abort]');
      if (abort) abort.disabled = !(state.key === 'running' || state.key === 'queued');
      var load = U.$('[data-job-load]');
      if (load) load.disabled = !(state.key === 'done');
      var log = U.$('[data-job-log]');
      if (log) log.disabled = state.key === 'invalid';
      updateChips();
      if (state.key === 'done' || state.key === 'failed' || state.key === 'aborted' || state.key === 'unknown' || state.key === 'invalid') {
        OR.jobPollStop();
        if (state.key === 'done') {
          OR.toast('内核完成，点击载入结果更新数据集', 'ok');
        }
      }
    }).catch(function (e) {
      if (S.jobId !== id) return;
      OR.updateTaskChip({ key: 'invalid', label: '失效' });
      var statusEl = U.$('#jobStatus');
      if (statusEl) statusEl.innerHTML = '<span>作业</span><b>' + U.esc(id) + '</b><em>作业已失效</em>';
      OR.jobPollStop();
    });
  }

  OR.renderJobConsole = function () {
    var el = U.$('#jobConsole');
    if (!el) return;
    el.hidden = false;
    el.innerHTML =
      '<div class="job-status" id="jobStatus"><span>作业</span><b>无运行作业</b><em>未发起</em></div>' +
      '<button class="job-btn" data-job-abort disabled>中止</button>' +
      '<button class="job-btn" data-job-load disabled>载入结果</button>' +
      '<button class="job-btn" data-job-log>日志</button>' +
      '<button class="job-btn" data-job-goto-scene>去场景提交</button>';
    el.onclick = function (e) {
      var btn = e.target.closest ? e.target.closest('[data-job-abort],[data-job-load],[data-job-log],[data-job-goto-scene]') : null;
      if (!btn) return;
      if (btn.hasAttribute('data-job-goto-scene')) {
        OR.closeTaskDrawer();
        OR.go('simulate', 'scenario');
      } else if (btn.hasAttribute('data-job-abort')) {
        if (!S.jobId || !confirm('确认中止作业 ' + S.jobId + '？')) return;
        OR.abortJob(S.jobId).then(function (r) {
          OR.toast(r && r.ok ? '已请求中止' : ('中止失败：' + ((r && r.error) || '未知')), r && r.ok ? 'warn' : 'err');
          pollJobOnce(S.jobId);
        }).catch(function (ex) { OR.toast(ex.message, 'err'); });
      } else if (btn.hasAttribute('data-job-load')) {
        if (S.jobId) OR.reload();
      } else if (btn.hasAttribute('data-job-log')) {
        if (!S.jobId) return;
        var mask = U.$('#focusMask'), panel = U.$('#focusPanel');
        if (!mask || !panel) return;
        panel.innerHTML = '<div class="focus-h"><span class="t">作业日志</span><span class="s">JOB LOG</span><div class="x"><button class="icon-btn" data-close-focus>' + OR.icon('close') + '</button></div></div>' +
          '<div class="focus-b"><pre id="jobLogPre" style="white-space:pre-wrap;font-size:9px;line-height:1.5;color:#aac0cb;overflow:auto;position:absolute;inset:12px">读取中…</pre></div>' +
          '<div class="focus-foot"><button class="btn" id="jobLogRefresh">刷新</button></div>';
        mask.classList.add('open');
        mask.setAttribute('aria-hidden', 'false');
        var load = function () {
          OR.jobStatus(S.jobId, 400).then(function (st) {
            var pre = U.$('#jobLogPre');
            if (pre) pre.textContent = (st && st.lines ? st.lines.slice(-120).join('\n') : '') +
              '\n\nreturncode=' + (st && st.returncode != null ? st.returncode : '—') +
              '\nelapsed=' + (st && st.elapsed != null ? st.elapsed : '—');
          }).catch(function (ex) { var pre = U.$('#jobLogPre'); if (pre) pre.textContent = ex.message; });
        };
        load();
        U.$('#jobLogRefresh').addEventListener('click', load);
      }
    };
    if (S.jobId) OR.jobPollStart(S.jobId);
    else OR.updateTaskChip(null);
  };

  OR.checkNoScroll = checkNoScroll;
  function checkNoScroll() {
    if (window.innerWidth < 1000) return;
    var m = OR.metrics();
    if (!m.noScroll) {
      // 只在开发时提示；不通过修改布局“掩盖”，而是让问题可见
      console.warn('[ORBIT] 检测到纵向滚动：scrollH=' + m.scrollH + ' innerH=' + m.innerH);
    }
  }

  /* ------------------------------------------------------------------ 检视器 */
  var inspectorData = null;
  OR.inspect = function (type, payload) {
    var el = U.$('#inspector');
    if (!el) return;
    el.classList.remove('moment-open', 'intervention-open');
    S.inspectorMode = type;
    var html = '';
    if (type === 'station') {
      var st = S.stationStats.filter(function (x) { return x.id === +payload; })[0];
      if (!st) return;
      html =
        '<div class="insp-h"><span class="t">车站 · ' + String(st.id).padStart(2, '0') + '</span><span class="s">STATION</span>' +
        '<button class="icon-btn x" data-i-close>' + OR.icon('close') + '</button></div>' +
        '<div class="insp-b">' +
          '<div class="insp-hero"><b>' + st.peak + '</b><span>在场峰值 / 人</span></div>' +
          '<div class="insp-bar"><i style="width:' + (st.peak / S.maxPool * 100) + '%"></i></div>' +
          '<div class="insp-kv">' +
            '<span>累计到达</span><b>' + U.int(st.arrivals) + '</b>' +
            '<span>累计上车</span><b>' + U.int(st.boardings) + '</b>' +
            '<span>累计下车</span><b>' + U.int(st.alightings) + '</b>' +
            '<span>平均候车</span><b>' + U.sec(st.avgWait) + '</b>' +
          '</div>' +
          '<div class="insp-sec">阶段在场峰值</div>' +
          '<div class="kpi-viz" id="inspSpark" style="height:64px;flex:0 0 64px"></div>' +
        '</div>' +
        '<div class="insp-f"><button class="btn" data-i-act="to-platform">在站台查看</button><button class="btn ghost" data-i-act="focus-station">聚焦车站</button></div>';
      inspectorData = { type: 'station', id: st.id };
    } else if (type === 'train') {
      var tr = S.trains.filter(function (x) { return x.trainID === +payload; })[0];
      if (!tr) return;
      var tChain = null;
      try {
        tChain = OR.charts && OR.charts.ops && OR.charts.ops.chain ? OR.charts.ops.chain(tr.trainID) : null;
      } catch (e) {}
      if (!tChain && OR.TrainActions && OR.TrainActions.chain) {
        try { tChain = OR.TrainActions.chain(tr.trainID); } catch (e2) {}
      }
      var tChainSrc = tChain && tChain.source === 'backend' ? '后端车底链' : '按图定接续推断';
      var tPrev = tChain ? (tChain.prevService != null ? tChain.prevService : (tChain.prev && tChain.prev.service)) : null;
      var tNext = tChain ? (tChain.nextService != null ? tChain.nextService : (tChain.next && tChain.next.service)) : null;
      html =
        '<div class="insp-h"><span class="t">列车 #' + tr.trainID + '</span><span class="s">TRAIN</span>' +
        '<button class="icon-btn x" data-i-close>' + OR.icon('close') + '</button></div>' +
        '<div class="insp-b">' +
          '<div class="insp-hero"><b>' + tr.peak + '</b><span>峰值载客 / ' + U.int(tr.capacity) + '</span></div>' +
          '<div class="insp-bar"><i style="width:' + (tr.lf * 100) + '%;background:' + U.loadColor(tr.lf) + '"></i></div>' +
          '<div class="insp-kv">' +
            '<span>方向</span><b>' + (tr.direction === 1 ? '上行' : '下行') + '</b>' +
            '<span>编组</span><b>' + (tr.cars || 4) + ' 辆</b>' +
            '<span>停站</span><b>' + (tr.stops || []).length + '</b>' +
            '<span>上车合计</span><b>' + U.int(tr.loaded) + '</b>' +
          '</div>' +
          '<div class="insp-sec">载客剖面</div>' +
          '<div class="kpi-viz" id="inspSpark" style="height:64px;flex:0 0 64px"></div>' +
          '<button type="button" class="ta-insp-chain" data-i-act="train-chain">' +
            '<span>运行链</span><b>#' + (tPrev != null ? tPrev : '—') + ' → #' + tr.trainID + ' → #' + (tNext != null ? tNext : '—') + '</b>' +
            '<em class="ta-src-tag ' + (tChain && tChain.source === 'backend' ? 'ok' : 'infer') + '">' + tChainSrc + '</em>' +
          '</button>' +
        '</div>' +
        '<div class="insp-f"><button class="btn" data-i-act="to-scenario">在场景中调整这列车</button><button class="btn ghost" data-i-act="to-network">在线网查看</button></div>';
      inspectorData = { type: 'train', id: tr.trainID };
    } else if (type === 'passenger') {
      var p = payload, trace = arguments[2];
      var names = (trace && trace.statusNames) || S.ds.statusNames || {};
      var stt = OR.traceStatus(p, S.t);
      html =
        '<div class="insp-h"><span class="t">乘客 #' + p.id + '</span><span class="s">PASSENGER</span>' +
        '<button class="icon-btn x" data-i-close>' + OR.icon('close') + '</button></div>' +
        '<div class="insp-b">' +
          '<div class="insp-hero"><b>' + U.sec(Math.max(0, (p.t1 || 0) - (p.t0 || 0))) +
            '</b><span>轨迹窗口内出现时长</span></div>' +
          '<div class="insp-kv">' +
            '<span>起点 → 终点</span><b>' + p.ss + ' → ' + p.ds + '</b>' +
            '<span>当前状态</span><b>' + U.esc(names[stt] || stt) + '</b>' +
            '<span>等待上限</span><b>' + U.sec(p.mw) + '</b>' +
            '<span>目标类型</span><b>' + (p.tt === 0 ? '站台目标' : '车门目标') + '</b>' +
            '<span>期望速率</span><b>' + (p.v0 / 100).toFixed(2) + ' m/s</b>' +
          '</div>' +
          '<div class="insp-sec">状态轨迹</div>' +
          '<div class="stack" style="padding:0;gap:4px">' + (p.st || []).map(function (x) {
            return '<div class="citem"><span class="sev ' + (x[1] === 4 ? 'ok' : (x[1] === 10 ? 'medium' : 'na')) + '"></span><b>T+' + U.clock(x[0]) + '</b><span>' + U.esc(names[x[1]] || x[1]) + '</span></div>';
          }).join('') + '</div>' +
        '</div>' +
        '<div class="insp-f"><button class="btn" data-i-act="to-platform">回到站台</button></div>';
      inspectorData = { type: 'passenger' };
    } else if (type === 'constraint') {
      var c = payload;
      html =
        '<div class="insp-h"><span class="t">' + U.esc(c.code) + ' · ' + U.esc(c.category) + '</span><span class="s">CONSTRAINT</span>' +
        '<button class="icon-btn x" data-i-close>' + OR.icon('close') + '</button></div>' +
        '<div class="insp-b">' +
          (c.sourceLabel ? '<div class="insp-sec">来源 <em class="dia-src ' + (c.sourceKind || 'static') + '">' + U.esc(c.sourceLabel) + '</em></div>' : '') +
          '<div class="insp-sec">结论</div><div style="font-size:11px;line-height:1.6;color:#b9c2d6">' + U.esc(c.detail) + '</div>' +
          '<div class="insp-sec">建议</div><div style="font-size:10px;line-height:1.6;color:#8a94ab">' + U.esc(c.advice || '—') + '</div>' +
          '<div class="insp-kv"><span>位置</span><b>' + U.esc(c.where || '—') + '</b><span>严重度</span><b>' + U.esc(c.severity) + '</b></div>' +
        '</div>' +
        '<div class="insp-f"><button class="btn" data-i-act="to-scenario">去场景调整</button><button class="btn ghost" data-i-act="close">关闭</button></div>';
      inspectorData = { type: 'constraint' };
    } else if (type === 'chain') {
      var ch = payload || {};
      var chSrc = ch.source === 'backend' ? '后端车底链' : '按图定接续推断';
      var chTb = ch.turnback || null;
      var chPrev = ch.prevService != null ? ch.prevService : (ch.prev && ch.prev.service);
      var chNext = ch.nextService != null ? ch.nextService : (ch.next && ch.next.service);
      var chRoute = ch.route || {};
      var tbLine = '';
      if (chTb) {
        tbLine = '<div class="insp-kv">' +
          (chTb.physicalTrainId ? '<span>物理车底</span><b>' + U.esc(chTb.physicalTrainId) + '</b>' : '') +
          '<span>折返站</span><b>' + U.esc(String(chTb.station != null ? chTb.station : (chRoute.end || '—')).padStart(2, '0')) + '</b>' +
          (chTb.track != null ? '<span>折返线</span><b>' + U.esc(chTb.track) + '</b>' : '') +
          (chTb.arriveAt != null ? '<span>到达</span><b>T+' + U.esc(OR.Time.clock(+chTb.arriveAt).slice(0, 8)) + '</b>' : '') +
          (chTb.departAt != null ? '<span>出发</span><b>T+' + U.esc(OR.Time.clock(+chTb.departAt).slice(0, 8)) + '</b>' : '') +
          (chTb.state != null ? '<span>状态</span><b>' + U.esc(chTb.state) + '</b>' : '') +
          (chTb.cleared ? '<span>清客</span><b>已清客</b>' : '') +
        '</div>';
      } else if (ch.turnbackInferred) {
        var ti = ch.turnbackInferred || {};
        tbLine = '<div class="insp-kv">' +
          '<span>折返站</span><b>' + U.esc(String(ti.station != null ? ti.station : (chRoute.end || '—')).padStart(2, '0')) + '</b>' +
          (ti.arriveAt != null ? '<span>图定到达</span><b>T+' + U.esc(OR.Time.clock(+ti.arriveAt).slice(0, 8)) + '</b>' : '') +
          (ti.departAt != null ? '<span>图定发车</span><b>T+' + U.esc(OR.Time.clock(+ti.departAt).slice(0, 8)) + '</b>' : '') +
          (chNext != null ? '<span>推算接续</span><b>#' + U.esc(chNext) + '</b>' : '') +
        '</div>';
      }
      html =
        '<div class="insp-h"><span class="t">折返作业链 · #' + U.esc(ch.service || '—') + '</span><span class="s">TURN CHAIN</span>' +
        '<button class="icon-btn x" data-i-close>' + OR.icon('close') + '</button></div>' +
        '<div class="insp-b">' +
          '<div class="insp-sec">来源 <em class="ta-src-tag ' + (ch.source === 'backend' ? 'ok' : 'infer') + '">' + chSrc + '</em></div>' +
          '<div class="ta-chain-row">' +
            '<span class="ta-chain-node' + (chPrev != null ? '' : ' empty') + '">' + (chPrev != null ? '#' + U.esc(chPrev) : '—') + '</span>' +
            '<i>→</i><span class="ta-chain-node on">#' + U.esc(ch.service || '—') + '</span><i>→</i>' +
            '<span class="ta-chain-node' + (chNext != null ? '' : ' empty') + '">' + (chNext != null ? '#' + U.esc(chNext) : '—') + '</span>' +
          '</div>' +
          (chRoute.start != null ? '<div class="insp-kv"><span>车次区间</span><b>' + String(chRoute.start).padStart(2, '0') + ' → ' + String(chRoute.end).padStart(2, '0') + ' · ' + (chRoute.short ? '短交路' : '全程') + '</b></div>' : '') +
          tbLine +
          (chTb ? '' : '<div class="ta-insp-note">车底接续按图定时刻表推断</div>') +
        '</div>' +
        '<div class="insp-f"><button class="btn" data-i-act="to-scenario">在场景中调整这列车</button><button class="btn ghost" data-i-act="close">关闭</button></div>';
      inspectorData = { type: 'chain', id: ch.service };
    } else if (type === 'facility') {
      var f = payload || {};
      var kindNames = { column: '立柱', escalator: '扶梯', stairs: '楼梯', stair: '楼梯', wall: '墙段', gate: '闸机', bench: '座椅', barrier: '护栏', kiosk: '服务设施' };
      var fKind = kindNames[String(f.kind || '').toLowerCase()] || f.kind || '设施';
      var fReal = !f.synthetic;
      var fSource = f.source || (fReal ? '后端设施' : '示意几何');
      var coordParts = [];
      if (f.x != null) coordParts.push('x ' + Math.round(f.x));
      if (f.y != null) coordParts.push('y ' + Math.round(f.y));
      if (f.w) coordParts.push('宽 ' + Math.round(f.w));
      if (f.h) coordParts.push('高 ' + Math.round(f.h));
      html =
        '<div class="insp-h"><span class="t">站台设施 · ' + U.esc(fKind) + '</span><span class="s">FACILITY</span>' +
        '<button class="icon-btn x" data-i-close>' + OR.icon('close') + '</button></div>' +
        '<div class="insp-b">' +
          '<div class="insp-sec">来源 <em class="ta-src-tag ' + (fReal ? 'ok' : 'infer') + '">' + U.esc(fSource) + '</em></div>' +
          '<div class="insp-kv">' +
            '<span>类型</span><b>' + U.esc(fKind) + '</b>' +
            '<span>坐标</span><b>' + U.esc(coordParts.join(' · ') || '—') + ' cm</b>' +
            '<span>标识</span><b>' + U.esc(f.id || '—') + '</b>' +
          '</div>' +
          '<div class="insp-sec">模型作用</div>' +
          '<div class="ta-insp-note">' + (fReal ? '站台障碍物 · 乘客轨迹按设施绕行' : '演示几何 · 画布层避让') + '</div>' +
        '</div>' +
        '<div class="insp-f"><button class="btn ghost" data-i-act="close">关闭</button></div>';
      inspectorData = { type: 'facility', id: f.id || '' };
    } else if (type === 'od') {
      var od = payload;
      html =
        '<div class="insp-h"><span class="t">OD · ' + od.from + ' → ' + od.to + '</span><span class="s">DEMAND MATRIX</span>' +
        '<button class="icon-btn x" data-i-close>' + OR.icon('close') + '</button></div>' +
        '<div class="insp-b">' +
          '<div class="insp-hero"><b>' + U.int(od.value) + '</b><span>需求人数</span></div>' +
          '<div class="insp-kv">' +
            '<span>起点</span><b>站 ' + od.from + '</b>' +
            '<span>终点</span><b>站 ' + od.to + '</b>' +
            '<span>占需求总量</span><b>' + U.pct(od.total ? od.value / od.total * 100 : 0, 2) + '</b>' +
          '</div>' +
        '</div>' +
        '<div class="insp-f"><button class="btn" data-i-act="to-demand">回到客流</button></div>';
      inspectorData = { type: 'od' };
    } else if (type === 'artifact') {
      var a = payload;
      html =
        '<div class="insp-h"><span class="t">' + U.esc(a.label || a.name) + '</span><span class="s">ARTIFACT</span>' +
        '<button class="icon-btn x" data-i-close>' + OR.icon('close') + '</button></div>' +
        '<div class="insp-b">' +
          '<div class="insp-kv">' +
            '<span>路径</span><b style="max-width:190px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + U.esc(a.name || a.path) + '</b>' +
            '<span>大小</span><b>' + U.bytes(a.size) + '</b>' +
            '<span>修改时间</span><b>' + (a.mtime ? new Date(a.mtime * 1000).toLocaleString('zh-CN') : '—') + '</b>' +
          '</div>' +
        '</div>' +
        '<div class="insp-f"><button class="btn" data-i-act="download-artifact">下载</button></div>';
      inspectorData = { type: 'artifact', data: a };
    }
    el.innerHTML = html;
    el.classList.add('open');
    el.setAttribute('aria-hidden', 'false');
    U.attachTips(el);
    if (type === 'station' && U.$('#inspSpark')) {
      CHSpark(U.$('#inspSpark'), st.stages.map(function (x) { return x.poolPeak; }));
    }
    if (type === 'train' && U.$('#inspSpark')) {
      CHSpark(U.$('#inspSpark'), (tr.stops || []).map(function (x) { return x.onboard; }));
    }
    function CHSpark(node, vals) {
      OR.charts.spark(node, vals, { color: '#5ce1ff' });
    }
  };

  OR.closeInspector = function () {
    var el = U.$('#inspector');
    if (el) {
      el.classList.remove('open', 'moment-open', 'intervention-open');
      el.setAttribute('aria-hidden', 'true');
    }
    S.inspectorMode = null;
  };

  OR.inspectorAction = function (act) {
    if (act === 'close') OR.closeInspector();
    if (act === 'to-platform') {
      var st = inspectorData && inspectorData.id ? inspectorData.id : 12;
      OR.closeInspector();
      OR.go('run', 'platform', { station: st });
    }
    if (act === 'to-network') { OR.closeInspector(); OR.go('run', 'network'); }
    if (act === 'to-demand') { OR.closeInspector(); OR.go('run', 'demand'); }
    if (act === 'train-chain') {
      var cid = inspectorData && inspectorData.id;
      if (cid != null && OR.charts && OR.charts.ops && OR.charts.ops.chain) {
        var ch = OR.charts.ops.chain(cid);
        if (ch) OR.inspect('chain', ch);
      }
    }
    if (act === 'to-scenario') {
      var tid = inspectorData && (inspectorData.type === 'train' || inspectorData.type === 'chain') ? inspectorData.id : null;
      OR.closeInspector();
      if (tid != null && OR.TrainActions) OR.TrainActions.open(tid);
      else OR.go('simulate', 'scenario');
    }
    if (act === 'focus-station') { OR.closeInspector(); OR.go('run', 'demand'); }
    if (act === 'download-artifact' && inspectorData && inspectorData.data) {
      var a = inspectorData.data;
      if (a.url) window.open(a.url, '_blank');
      else OR.toast('该文件没有下载接口，路径：' + (a.path || a.name), 'warn');
    }
  };

  /* ------------------------------------------------------------------ 聚焦层 */
  var focusStart = 0;
  var focusAnimMark = 0;
  var focusCleanup = null;
  OR.beginFocus = function () {
    focusStart = S.charts.length;
    focusAnimMark = OR.charts.markAnims();
  };
  OR.focus = function (id) {
    var fn = OR.focusMap[id];
    if (!fn) { OR.toast('该图暂无可放大的详情', 'warn'); return; }
    var mask = U.$('#focusMask'), panel = U.$('#focusPanel');
    var info = fn();
    if (!info) return;
    panel.innerHTML =
      '<div class="focus-h"><span class="t">' + U.esc(info.title) + '</span><span class="s">' + U.esc(info.sub || 'FOCUS') + '</span>' +
      '<div class="x"><button class="icon-btn" data-close-focus>' + OR.icon('close') + '</button></div></div>' +
      '<div class="focus-b" id="focusBody"></div>' +
      '<div class="focus-foot"><span>' + U.esc(info.foot || '点击 Esc 或右上角关闭 · 页面不滚动，表格在层内分页') + '</span></div>';
    mask.classList.add('open');
    mask.setAttribute('aria-hidden', 'false');
    OR.beginFocus();
    try {
      var cleanup = info.render(U.$('#focusBody'));
      focusCleanup = typeof cleanup === 'function' ? cleanup : (typeof info.cleanup === 'function' ? info.cleanup : null);
    } catch (e) {
      console.error(e);
      U.$('#focusBody').innerHTML = '<div class="empty"><b>放大失败</b></div>';
    }
    U.attachTips(panel);
  };

  OR.closeFocus = function () {
    var mask = U.$('#focusMask');
    if (!mask || !mask.classList.contains('open')) return;
    if (focusCleanup) {
      try { focusCleanup(); } catch (e) { console.error(e); }
      focusCleanup = null;
    }
    mask.classList.remove('open');
    mask.setAttribute('aria-hidden', 'true');
    // 销毁聚焦层内新建的图表
    var extra = S.charts.splice(focusStart);
    extra.forEach(function (c) { try { c.dispose(); } catch (e) {} });
    if (typeof focusAnimMark === 'number') OR.charts.stopAnimsSince(focusAnimMark);
    if (OR.StationAnim && U.$('#stationAnimHost')) OR.StationAnim.destroy();
    U.$('#focusPanel').innerHTML = '';
  };

  U.on(document, 'click', '[data-close-focus]', function () { OR.closeFocus(); });
  U.$('#focusMask').addEventListener('click', function (e) { if (e.target === this) OR.closeFocus(); });

  /* ------------------------------------------------------------------ 命令面板 */
  var palIndex = 0, palItems = [];
  OR.palette = function () {
    var mask = U.$('#paletteMask'), el = U.$('#palette');
    el.innerHTML =
      '<div class="palette-in">' + OR.icon('search') +
      '<input id="palInput" placeholder="跳转工作区 / 透镜，或执行动作…" autocomplete="off"/>' +
      '<kbd style="font-size:9px;color:#5b6479">ESC</kbd></div>' +
      '<div class="palette-list" id="palList"></div>';
    mask.classList.add('open');
    mask.setAttribute('aria-hidden', 'false');
    buildPalette('');
    var input = U.$('#palInput');
    input.addEventListener('input', function () { buildPalette(input.value); });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowDown') { e.preventDefault(); movePal(1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); movePal(-1); }
      else if (e.key === 'Enter') { e.preventDefault(); runPal(palItems[palIndex]); }
    });
    setTimeout(function () { input.focus(); }, 30);
  };

  function buildPalette(q) {
    q = (q || '').toLowerCase();
    var items = [];
    if (/^\d+$/.test(q) && +q >= 1 && +q <= S.n) {
      items.push({ label: '打开站台节点动画 · 站 ' + q, en: 'STATION ANIMATION', kind: 'GO',
        act: function () { OR.closePalette(); if (OR.StationAnim) OR.StationAnim.open(+q); } });
    }
    boardList().forEach(function (b) {
      b.lenses.forEach(function (l) {
        items.push({ label: b.label + ' / ' + l.label, en: b.en, kind: 'GO', act: function () { OR.closePalette(); OR.go(b.id, l.id); } });
      });
    });
    items.push({ label: '提交推演', en: 'RUN', kind: 'ACT', act: function () {
      OR.closePalette();
      if (OR.ScenarioDeck && OR.ScenarioDeck.submitRun) OR.ScenarioDeck.submitRun();
      else if (OR.ScenarioDeck && OR.ScenarioDeck.runParams) OR.confirmRun(OR.ScenarioDeck.runParams());
      else OR.confirmRun();
    } });
    items.push({ label: '重新加载数据集', en: 'RELOAD', kind: 'ACT', act: function () { OR.closePalette(); OR.reload(); } });
    items.push({ label: '播放 / 暂停', en: 'CLOCK', kind: 'ACT', act: function () { OR.closePalette(); OR.Time.toggle(); } });
    items.push({ label: '跳转到指定时间', en: 'TIME', kind: 'ACT', act: function () { OR.closePalette(); OR.Time.openJump(); } });
    items.push({ label: '查看当前时刻全部细节', en: 'MOMENT', kind: 'ACT', act: function () { OR.closePalette(); OR.Moment.open('overview'); } });
    items.push({ label: '在当前时刻设置参数干预', en: 'INTERVENE', kind: 'ACT', act: function () { OR.closePalette(); OR.Interventions.open(); } });
    items.push({ label: '打开站台节点动画', en: 'STATION ANIMATION', kind: 'ACT', act: function () { OR.closePalette(); if (OR.StationAnim && S.busiest) OR.StationAnim.open(S.busiest.id); } });
    items.push({ label: '打开算法实验', en: 'ALGORITHMS', kind: 'GO', act: function () { OR.closePalette(); OR.go('system', 'algo'); } });
    items.push({ label: '打开任务面板', en: 'TASKS', kind: 'ACT', act: function () { OR.closePalette(); OR.openTaskDrawer(); } });
    items.push({ label: '结果源：实测回放', en: 'SOURCE ACTUAL', kind: 'ACT', act: function () { OR.closePalette(); if (OR.ResultSource) OR.ResultSource.set('actual'); } });
    items.push({ label: '结果源：场景投影', en: 'SOURCE PROJECTION', kind: 'ACT', act: function () { OR.closePalette(); if (OR.ResultSource) OR.ResultSource.set('projection'); } });
    items.push({ label: '在总览中查看场景投影', en: 'VIEW PROJECTION', kind: 'ACT', act: function () { OR.closePalette(); if (OR.ResultSource) OR.ResultSource.set('projection', { render: false, sync: false }); OR.go('observe', 'overview'); } });
    items.push({ label: '回到态势总览', en: 'HOME', kind: 'GO', act: function () { OR.closePalette(); OR.go('observe', 'overview'); } });
    palItems = items.filter(function (it) {
      return !q || it.label.toLowerCase().indexOf(q) >= 0 || it.en.toLowerCase().indexOf(q) >= 0;
    }).slice(0, 12);
    palIndex = 0;
    U.$('#palList').innerHTML = palItems.map(function (it, i) {
      return '<div class="pal-item ' + (i === 0 ? 'on' : '') + '" data-pal="' + i + '">' +
        '<span class="k">' + it.kind + '</span><span>' + U.esc(it.label) + '</span><span class="en">' + U.esc(it.en) + '</span></div>';
    }).join('') || '<div class="empty"><b>没有匹配项</b></div>';
    U.$$('#palList [data-pal]').forEach(function (node) {
      node.addEventListener('click', function () { runPal(palItems[+node.getAttribute('data-pal')]); });
      node.addEventListener('mouseenter', function () { setPal(+node.getAttribute('data-pal')); });
    });
  }
  function setPal(i) {
    palIndex = i;
    U.$$('#palList [data-pal]').forEach(function (n) { n.classList.toggle('on', +n.getAttribute('data-pal') === i); });
  }
  function movePal(d) {
    if (!palItems.length) return;
    setPal((palIndex + d + palItems.length) % palItems.length);
  }
  function runPal(it) { if (it && it.act) it.act(); }
  OR.closePalette = function () {
    var mask = U.$('#paletteMask');
    if (mask) { mask.classList.remove('open'); mask.setAttribute('aria-hidden', 'true'); }
  };

  OR.ensureReadableText = function (root) {
    root = root || document;
    var nodes = root.querySelectorAll('body *'), i;
    if (root !== document) nodes = root.querySelectorAll('*');
    for (i = 0; i < nodes.length; i++) {
      var el = nodes[i];
      if (el.children.length || /^(SCRIPT|STYLE|CANVAS|SVG|PATH)$/.test(el.tagName)) continue;
      if (!(el.innerText || '').trim() || !el.offsetParent) continue;
      var fs = parseFloat(getComputedStyle(el).fontSize);
      if (fs && fs < 10) {
        el.style.fontSize = '10px';
        el.style.letterSpacing = '0';
      }
    }
  };
  U.$('#paletteMask').addEventListener('click', function (e) { if (e.target === this) OR.closePalette(); });

  /* ------------------------------------------------------------------ 运行确认 */
  OR.confirmRun = function (params, extra) {
    params = params || { simSeconds: S.maxT };
    extra = extra || {};
    var dur = +params.simSeconds || S.maxT;
    var actions = Array.isArray(extra.trainActions) ? extra.trainActions : [];
    var actionSupport = !!extra.actionSupport;
    var actionHTML = '';
    if (actions.length) {
      var TA = OR.TrainActions;
      actionHTML = '<div class="insp-sec">列车动作 · ' + actions.length + ' 项 <em class="ta-confirm-src ' + (actionSupport ? 'ok' : 'wait') + '">' +
        (actionSupport ? '后端执行' : '随作业下发 · 待实跑') + '</em></div>' +
        '<div class="ta-confirm-list">' + actions.slice(0, 5).map(function (a) {
          return '<div><span>' + U.esc(TA ? TA.actionLabel(a.type) : a.type) + '</span><b>' +
            U.esc(TA ? TA.describe(a) : (a.type + ' #' + (a.service || a.newService || ''))) + '</b></div>';
        }).join('') + (actions.length > 5 ? '<div class="ta-confirm-more">另有 ' + (actions.length - 5) + ' 项动作</div>' : '') + '</div>';
    }
    var body =
      '<div class="insp-b" style="gap:14px">' +
        '<div class="insp-hero"><b>' + U.clock(dur) + '</b><span>仿真时长</span></div>' +
        '<div class="insp-kv">' +
          '<span>线路</span><b>' + (+params.stationCount || S.n) + ' 站 · 单线</b>' +
          '<span>列车</span><b>' + (S.stats.trainCount || S.trains.length) + ' 列</b>' +
          '<span>需求</span><b>' + U.int(S.stats.totalPassengers) + ' 人</b>' +
          '<span>下发参数</span><b>' + Object.keys(params).length + ' 项</b>' +
        '</div>' +
        actionHTML +
        '<div class="empty" style="height:auto;padding:6px 0;align-items:flex-start;text-align:left">' +
          '<span>将提交一次完整推演并生成结果集；进度、日志与产物可在全局任务面板查看。' +
            (actions.length && !actionSupport ? ' 列车动作随作业请求下发，执行状态由后端作业返回。' : '') + '</span>' +
        '</div>' +
      '</div>';
    var mask = U.$('#focusMask'), panel = U.$('#focusPanel');
    panel.innerHTML =
      '<div class="focus-h"><span class="t">提交推演</span><span class="s">PIPELINE</span>' +
      '<div class="x"><button class="icon-btn" data-close-focus>' + OR.icon('close') + '</button></div></div>' +
      '<div class="focus-b" style="max-width:560px;margin:0 auto">' + body + '</div>' +
      '<div class="focus-foot"><button class="btn primary" data-run-go>提交并启动</button><button class="btn ghost" data-close-focus>取消</button></div>';
    mask.classList.add('open');
    mask.setAttribute('aria-hidden', 'false');
    OR.beginFocus();
    panel.onclick = function (e) {
      var b = e.target && e.target.closest ? e.target.closest('[data-run-go]') : null;
      if (b) { OR.closeFocus(); doRun(params, { trainActions: actions, actionSupport: actionSupport }); }
    };
  };

  function waitComposite(tries) {
    OR.getJSON('/api/dataset').then(function (ds) {
      if (ds && ds.meta && (ds.meta.engine === 'nt' || ds.meta.engine === 'composite')) {
        OR.toast(ds.meta.engine === 'nt' ? '推演完成，nt 数据集已写出' : '推演完成，数据集已合并', 'ok');
        updateChips();
        OR.reload();
        return;
      }
      if (tries > 0) setTimeout(function () { waitComposite(tries - 1); }, 1200);
      else { updateChips(); OR.toast('数据集尚未写出，请稍后点击「重载」', 'warn'); }
    }).catch(function () {
      if (tries > 0) setTimeout(function () { waitComposite(tries - 1); }, 1200);
      else { updateChips(); OR.toast('数据集状态未知，请稍后重载', 'warn'); }
    });
  }

  function doRun(params, extra) {
    var body = Object.assign({}, params || {});
    var actions = extra && Array.isArray(extra.trainActions) ? extra.trainActions : [];
    if (actions.length) body.trainActions = actions;
    OR.toast('正在启动作业…', 'warn');
    OR.startJob(body).then(function (r) {
      if (!r || !r.ok) { OR.toast('启动失败：' + ((r && r.error) || '未知错误'), 'err'); return; }
      S.jobId = r.jobId;
      try { sessionStorage.setItem('orbit:job-id', String(r.jobId)); } catch (e) {}
      OR.toast('作业 ' + r.jobId + ' 已启动' + (actions.length ? ' · 含 ' + actions.length + ' 项列车动作' : ''), 'ok');
      OR.jobPollStart(r.jobId);
      OR.openTaskDrawer();
    }).catch(function (e) { OR.toast('启动失败：' + e.message, 'err'); });
  }
  OR.doRun = doRun;

  /* ------------------------------------------------------------------ 关于 */
  OR.about = function () {
    var mask = U.$('#focusMask'), panel = U.$('#focusPanel');
    panel.innerHTML =
      '<div class="focus-h"><span class="t">ORBIT · 单线轨道推演中枢</span><span class="s">ABOUT</span>' +
      '<div class="x"><button class="icon-btn" data-close-focus>' + OR.icon('close') + '</button></div></div>' +
      '<div class="focus-b"><div style="max-width:560px;margin:0 auto;font-size:11px;line-height:1.9;color:#8a94ab">' +
        '<p style="color:#e8edf7;font-size:14px;margin-bottom:10px">四个工作区 · 十一个视图 · 一屏不滚动</p>' +
        '<p>态势 = 发生了什么；客流 = 为什么发生；推演 = 改一下会怎样；数据 = 凭什么信。</p>' +
        '<p style="margin-top:10px">结果源：顶部切换「实测回放 / 场景投影」。场景编辑只负责输入与影响摘要，结果视图统一读取全局结果源，后台任务在任务面板中查看。</p>' +
        '<p style="margin-top:10px">数据源：' + U.esc(OR.currentEngineText()) + '。乘客、列车、站台与轨迹共享同一次运行数据。</p>' +
        '<p style="margin-top:10px">版本：' + U.esc(S.version) + ' · 数据集生成于 ' + U.esc(S.generatedAt) + '</p>' +
      '</div></div>' +
      '<div class="focus-foot"><span>键盘：1/2/3/4 切工作区 · 空格播放 · F 聚焦 · Esc 关闭 · ⌘K 命令</span></div>';
    mask.classList.add('open');
    mask.setAttribute('aria-hidden', 'false');
    OR.beginFocus();
  };

  /* ------------------------------------------------------------------ 启动 */
  OR.parseHash = parseHash;
})();
