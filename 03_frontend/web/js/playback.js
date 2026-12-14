/* ============================================================================
   playback.js —— RSPlay：四视图共用的**唯一**时钟总线 + 右下「实时调控」面板 + 快捷键
   ----------------------------------------------------------------------------
   【文件定位】
     加载顺序：util.js … pager.js → **playback.js** → main.js（见 index.html）。
     依赖 window.RSUtil（clamp / hms / esc）；不依赖 RSApp（运行期按需惰性取用，
     因为 main.js 在本文件之后才定义 RSApp，本文件只允许在**调用时**访问它）。

   【2026-10-28 改版：从「回放控制台」到「实时调控」】
     原 HUD（播放/暂停/单步/倍速/时间轴滑块）解决的是"看哪一刻"，是观察层；
     "控"是零 —— 没有任何一条指令能改变推演结果。按
     《10_实时调控_设计与补救.md》的语义 B 改为：
       · 删除播放器外观与全部 data-act="play-*" 按钮；
       · **时间总线整体保留**（RSPlay 状态 / attach/detach/sync/seek/__advance /
         唯一 rAF / 键盘），它现在的角色是**调控时钟**：T = 指令生效时刻；
       · 新增右下「实时调控」面板：T + 动作库 + 下发并重跑 + 基线对比 + 历史；
       · 四个视图自己的页内播放条**原样保留**（它们本来就是视图自己的控件）。
     口径（界面文案必须与后端一致，不得含糊）：
       「调控」= 把"T 起改为 X"写进引擎参数后**从 0 全量重跑**，不是断点续算；
       「实时」只剩页内回放的 1× 语义，面板不再宣称"实时调控 1×=真实时间"。

   【不变量】
     I1 全前端**回放**只有一个 requestAnimationFrame（本文件 frame()）。
        （threeBg.js 的环境粒子层另有自己的 rAF，那是氛围背景、与回放时钟无关。）
     I2 必须保留小数累加器 S.tF：t = 视图取整后用于渲染，推进永远从 S.tF 起算。
        否则 dt×speed < 0.5 的慢速档会被每帧取整抹平 —— 这是 ②/⑦ 实测踩过的真缺陷。
     I3 一次 seek 只调**一个** adapter（只驱动当前可见视图）。
     I4 换视图不清零时刻：attach 时把 state.t 交给新 adapter，由它自己夹取，夹取提示一次。

   【两条硬约束（§19.3，实现上真的容易写错，故在此显式标注）】
     约束 1：advance() 里 dt 上限 250 ms，且 seekTo(nt, keepAcc=true) **不回写 S.tF**。
             前者防"切后台回来一帧跳到末尾"，后者防"慢速档卡死"（累加器被取整吃掉）。
     约束 2：sync() 必须受 S.silent 保护。
             seekTo → adapter.seek → 视图 setter → RSPlay.sync 是一条环路，
             不用 S.silent 挡住会无限递归（栈溢出）。
   ============================================================================ */
window.RSPlay = (function () {
  'use strict';

  var RSU = window.RSUtil;

  /* ---------------------------------------------------------------- 状态 */
  /**
   * 视图注册表：key → adapter。同 key 重复 attach = 覆盖，不叠加（§5.1 契约）。
   * @type {Object<string, Object>}
   */
  var MAP = {};

  /**
   * 总线状态。**唯一权威时钟**是 S.tF（小数），S.t 只是"当前时刻"缓存。
   * 为什么 t 降级为缓存：四个视图内部仍有 11 处直接改时间（拖滑块、点曲线、
   * 跳峰值、load 定位…），总线另存一份"权威整数 t"必然变脏（§19.2 修正 1）。
   * 视图的每个时间 setter 末尾调 RSPlay.sync()，总线据此把缓存追平（§19.2 修正 2）。
   */
  var S = {
    key: null,        // 当前 adapter 的 key（null = 没有可用视图）
    playing: false,
    t: 0,             // 当前时刻缓存（仿真秒，浮点 = 视图自己的小数累加器）
    tF: 0,            // 小数累加器（推进只认它，见 I2）
    rate: 'sample',   // 'sample' 采样步 | 'sec' 1 仿真秒 | 'event' 事件点
    speed: 1,         // 仿真秒 / 真实秒（1 = 实时）
    silent: false,    // 硬约束 2：seek 环路开关
    hasT: false,      // S.t 是否"有意义"（曾经有过 adapter / 用户定位）。detach 不清它，见 attach 的 I4
    lastFrame: 0,     // 上一帧时间戳；0 = 下一帧只记基准（§10.2）
    raf: 0,           // 唯一 rAF 句柄
    lastClockSec: -1, // 读数限频：整数秒变化才写 DOM（§8.3）
    // ---- 调控面板状态 ----
    ctlFollow: true,  // 指令时刻输入框是否跟随时钟（用户手改后置 false，点「取当前时刻」恢复）
    busy: false       // 一次重跑进行中（禁止重复下发）
  };

  /* 页内"播放"按钮文案：视图自己的控件与总线必须同源（决策 11 / 探针"单源双向"断言）。
     每个视图的原始文案不同（⑧ 是「播放执行过程」、⑱ 是「▶ 播放」），所以按 key 查表。 */
  var PAGE_PLAY = {
    platform: { id: 'rs-pf-play', play: '播放', pause: '暂停' },
    stationanim: { id: 'rs-sa-play', play: '播放', pause: '暂停' },
    timetable: { id: 'rs-tt-play', play: '播放执行过程', pause: '暂停' },
    macro: { id: 'rs-mk-play', play: '▶ 播放', pause: '❚❚ 暂停' }
  };

  /* 面板展开状态（默认折叠；用户展开/折叠后记住选择） */
  var open = false;
  var mounted = false;

  /* 调控面板的运行时数据（不放进总线状态：它们只在面板内部用） */
  var lastControl = null;     // 最近一次 apply/restore 的响应（测试缝 __lastControl）
  var ctlState = null;        // /api/control/state 的快照（当前班距 / 折返开关 / 基线 / 历史）
  var ctlStep = 60;           // 时间步（秒）：T 的加减粒度，持久化到 RSLayout('ctlStep')
  var stateAt = 0;            // 上次拉 state 的时刻（节流）
  var statePending = false;   // 正在拉 state（避免并发重复请求）

  /* 对比表的 6 个指标（顺序与后端 CONTROL_KPI_KEYS 一致） */
  var CONTROL_KEYS = ['totalDeparted', 'totalAbandoned', 'averageWaitTime',
                      'averageTravelTime', 'peakOnboard', 'totalEventsProcessed'];
  var KPI_LABEL = {
    totalDeparted: '完成出站', totalAbandoned: '弃乘',
    averageWaitTime: '平均候车 (s)', averageTravelTime: '平均行程 (s)',
    peakOnboard: '峰值在车', totalEventsProcessed: '处理事件'
  };

  /* ------------------------------------------------------------ 小工具 */
  /** 当前 adapter（没有则 null） */
  function active() { return S.key ? (MAP[S.key] || null) : null; }

  /** 安全取 adapter.range()：数据未就绪/异常一律当"没有时间轴"（§5.4） */
  function rangeOf(ad) {
    if (!ad || typeof ad.range !== 'function') return null;
    var r = null;
    try { r = ad.range(); } catch (e) { r = null; }
    if (!r || !isFinite(r.t0) || !isFinite(r.t1) || r.t1 <= r.t0) return null;
    return r;
  }

  /** 安全取 adapter.get() */
  function safeGet(ad) {
    if (!ad || typeof ad.get !== 'function') return NaN;
    try { return Number(ad.get()); } catch (e) { return NaN; }
  }

  /** adapter 的采样步（HUD 显示真实步长，§7："步长 30 s" 不让用户猜） */
  function stepNum(ad) {
    if (!ad || typeof ad.steps !== 'function') return 1;
    var st = null;
    try { st = ad.steps(); } catch (e) { st = null; }
    var n = st && Number(st.sample);
    return (isFinite(n) && n > 0) ? n : 1;
  }

  function ready() {
    return !!(active() && rangeOf(active()));
  }

  /** 统一提示出口：运行期从 RSApp 取（本文件先于 main.js 加载，故不能直接引用） */
  function toast(msg) {
    try {
      if (window.RSApp && RSApp.app && typeof RSApp.app.toast === 'function') {
        RSApp.app.toast(msg);
        return;
      }
    } catch (e) { /* 启动早期没有 RSApp，静默降级 */ }
    try { if (window.console) console.log('[RSPlay] ' + msg); } catch (e2) { }
  }

  /* ------------------------------------------------- 面板：状态 / 渲染 / 下发 */
  /**
   * 拉取面板现状（当前班距 / 折返开关 / 基线 / 历史）。
   * @param {boolean} force true = 忽略节流（挂载、展开、下发之后）
   * 节流的原因：refresh() 会在每次切视图/暂停时被调用，不能每次都打一次 HTTP。
   */
  function loadControlState(force) {
    if (!window.API || typeof window.API.controlState !== 'function') return;
    var now = Date.now();
    if (!force && (statePending || now - stateAt < 4000)) return;
    stateAt = now;
    statePending = true;
    window.API.controlState().then(function (s) {
      statePending = false;
      if (!s || s.ok === false) return;
      ctlState = s;
      applyStateToDom(s);
    }, function () { statePending = false; });
  }

  /** 把 state 写进控件：只在首次填充输入框，避免每 4 s 把用户手改的值冲掉。 */
  function applyStateToDom(s) {
    var head = document.getElementById('rs-hud-head');
    if (head && !head.getAttribute('data-init')) {
      head.value = String(s.headwaySec || 200);
      head.setAttribute('data-init', '1');
      head.title = '当前发车间隔 ' + (s.headwaySec || 200) + ' s；下发时拼成 --headway-plan "0:' +
        (s.headwaySec || 200) + ',<T>:<新值>"';
    }
    var cap = document.getElementById('rs-hud-cap');
    if (cap && !cap.getAttribute('data-init')) {
      cap.value = String(s.platformCapacity || 0);
      cap.setAttribute('data-init', '1');
    }
    var cb = document.getElementById('rs-hud-act-tb');
    var tbt = document.getElementById('rs-hud-tbt');
    var row = document.getElementById('rs-hud-row-tb');
    var on = !!s.turnbackOn;
    if (cb) { cb.disabled = !on; if (!on) cb.checked = false; }
    if (tbt) {
      tbt.disabled = !on;
      if (!tbt.getAttribute('data-init')) {
        tbt.value = String(s.turnbackTime || 180);
        tbt.setAttribute('data-init', '1');
      }
      tbt.title = on ? '--turnback-time（折返作业耗时，秒）' : '折返作业未开启（--turnback 未下发），本项置灰';
    }
    if (row) row.title = on ? '' : '折返作业未开启：先开启折返，--turnback-time 才会生效';
    renderHistory(s.history || []);
    var base = s.baseline || {};
    if (!lastControl) {
      if (base.exists && base.kpis) {
        setStatus('基线（' + (base.at || '—') + '）：完成出站 ' +
          fmtKpi(base.kpis.totalDeparted) + ' / 弃乘 ' + fmtKpi(base.kpis.totalAbandoned) +
          '。勾选动作后点「下发并重跑」。', false);
      } else {
        setStatus('尚未建立基线：第一次下发时会把当前 dataset.json 快照为基线。', false);
      }
    }
  }

  /** 取当前时钟 T 写入指令输入框 */
  function takeCurrentTime() {
    var tin = document.getElementById('rs-hud-tin');
    var t = Math.max(0, Math.round(Number(S.t) || 0));
    if (tin) tin.value = String(t);
    setStatus('已取当前时刻 T = ' + RSU.hms(t) + '（' + t + ' s）', false);
  }

  /** 本次仿真的时长上限（用于夹取 T；拿不到就退 11000 s） */
  function simMaxSec() {
    if (ctlState && ctlState.simSeconds) return Number(ctlState.simSeconds);
    try {
      var m = window.RSApp && RSApp.app && RSApp.app.data && RSApp.app.data.overview &&
              RSApp.app.data.overview.meta;
      if (m && m.simSeconds) return Number(m.simSeconds);
    } catch (e) { }
    return 11000;
  }

  /** 设置时间步（秒）：同步 input 的 step 属性 + 持久化 + 状态提示 */
  function setCtlStep(v, silent) {
    var n = Number(v);
    if (!isFinite(n) || n <= 0) n = 60;
    ctlStep = n;
    var tin = document.getElementById('rs-hud-tin');
    if (tin) tin.step = String(n);
    try { if (window.RSLayout) RSLayout.set('ctlStep', n); } catch (e) { }
    if (!silent) {
      setStatus('时间步 = ' + (n < 60 ? (n + ' s') : (n / 60) + ' min') +
                '；用 − / + 按此粒度移动 T', false);
    }
  }

  /** 按当前时间步前后移动 T（对齐到步长整数倍，再夹到 [0, 仿真时长]） */
  function nudgeT(dir) {
    var tin = document.getElementById('rs-hud-tin');
    if (!tin) return;
    var cur = Number(tin.value);
    if (!isFinite(cur)) cur = 0;
    var step = ctlStep > 0 ? ctlStep : 60;
    var base = Math.round(cur / step) * step;
    var nt = Math.max(0, Math.min(simMaxSec(), base + (dir < 0 ? -step : step)));
    tin.value = String(nt);
    S.ctlFollow = false;               // 手改后不再被时钟覆盖
    setStatus('指令 T = ' + RSU.hms(nt) + '（' + nt + ' s，步长 ' + step + ' s）', false);
  }

  /** 勾选了某个动作吗 */
  function checked(id) {
    var e = document.getElementById(id);
    return !!(e && e.checked && !e.disabled);
  }
  /** 读数字输入框 */
  function numVal(id, fallback) {
    var e = document.getElementById(id);
    var v = Number(e ? e.value : NaN);
    return isFinite(v) ? v : fallback;
  }

  function setStatus(msg, isErr) {
    var el = document.getElementById('rs-hud-status');
    if (!el) return;
    el.textContent = msg || '';
    el.classList.toggle('err', !!isErr);
  }

  /** 一次重跑进行中：按钮置灰（返回时恢复），避免连点导致两次引擎并发 */
  function setBusy(b) {
    ['rs-hud-apply', 'rs-hud-restore'].forEach(function (id) {
      var e = document.getElementById(id);
      if (e) e.disabled = !!b;
    });
    var host = document.getElementById('rs-hud');
    if (host) host.classList.toggle('busy', !!b);
  }

  function fmtKpi(v) {
    if (v === null || v === undefined) return '—';
    var n = Number(v);
    if (!isFinite(n)) return '—';
    return (Math.abs(n - Math.round(n)) < 1e-9) ? String(Math.round(n)) : n.toFixed(2);
  }

  function fmtDelta(v) {
    if (v === null || v === undefined) return '—';
    var n = Number(v);
    if (!isFinite(n)) return '—';
    if (Math.abs(n) < 1e-9) return '0';
    var s = (Math.abs(n - Math.round(n)) < 1e-9) ? String(Math.abs(Math.round(n))) : Math.abs(n).toFixed(2);
    return (n > 0 ? '+' : '−') + s;
  }

  /** 动作的可读摘要（历史列表与状态行共用） */
  function actText(a) {
    if (!a) return '—';
    if (a.restore) return '还原基线';
    var out = [];
    if (a.headwaySec !== undefined && a.headwaySec !== null) out.push('间隔→' + a.headwaySec + ' s');
    if (a.platformCapacity !== undefined && a.platformCapacity !== null) out.push('容量→' + a.platformCapacity);
    if (a.turnbackTime !== undefined && a.turnbackTime !== null) out.push('折返→' + a.turnbackTime + ' s');
    return out.length ? out.join(' / ') : '无动作（基线重跑）';
  }

  /**
   * 渲染基线 vs 调控后的 6 行对比表。
   * 数据来自 /api/control/apply 的 {baselineKpis, kpis, delta}；
   * delta 缺失时在前端逐项相减（同一个口径，便于还原基线时也能出表）。
   */
  function renderCompare(res) {
    var host = document.getElementById('rs-hud-cmp');
    if (!host) return;
    var b = (res && res.baselineKpis) || null;
    var n = (res && res.kpis) || null;
    if (!b || !n) { host.innerHTML = ''; return; }
    var d = (res && res.delta) || {};
    var h = '<table class="ctl-table"><thead><tr><th>指标</th><th>基线</th><th>调控后</th><th>Δ</th></tr></thead><tbody>';
    CONTROL_KEYS.forEach(function (k) {
      var dv = d[k];
      if (dv === undefined || dv === null) {
        dv = (b[k] === null || b[k] === undefined || n[k] === null || n[k] === undefined)
          ? null : (Number(n[k]) - Number(b[k]));
      }
      var cls = '';
      if (dv !== null && Number(dv) !== 0) {
        // 指标方向：出站/峰值/处理事件越大越好；弃乘/候车/行程越小越好
        var goodUp = (k === 'totalDeparted' || k === 'peakOnboard' || k === 'totalEventsProcessed');
        cls = (Number(dv) > 0) === goodUp ? 'good' : 'bad';
      }
      h += '<tr><td>' + KPI_LABEL[k] + '</td><td>' + fmtKpi(b[k]) + '</td><td>' + fmtKpi(n[k]) +
        '</td><td class="' + cls + '">' + fmtDelta(dv) + '</td></tr>';
    });
    h += '</tbody></table>';
    h += '<div class="ctl-note">已重跑（非续算）' +
      (res && res.t !== null && res.t !== undefined ? (' · 指令 T=' + res.t + ' s') : '') + '</div>';
    host.innerHTML = h;
  }

  /** 最近几条方案历史（后端只留 10 条，这里显示最新 4 条，避免面板过高） */
  function renderHistory(hist) {
    var host = document.getElementById('rs-hud-hist');
    if (!host) return;
    if (!hist || !hist.length) { host.innerHTML = '<div class="ctl-note">暂无方案历史</div>'; return; }
    var h = '<div class="ctl-note">方案历史（共 ' + hist.length + ' 条，显示最新 4 条）</div>';
    for (var i = hist.length - 1; i >= 0 && i >= hist.length - 4; i--) {
      var it = hist[i] || {};
      var act = actText(it.applied || it.actions || {});
      var tTxt = (it.t === null || it.t === undefined) ? 'T=—' : ('T=' + it.t + ' s');
      h += '<div class="ctl-hitem"><span class="mono">' +
        RSU.esc(String(it.at || '—').slice(11)) + '</span> · ' + RSU.esc(tTxt) + ' · ' +
        RSU.esc(act) + ' · 出站Δ ' + fmtDelta((it.delta || {}).totalDeparted) + '</div>';
    }
    host.innerHTML = h;
  }

  /**
   * 下发并重跑：把面板上的动作收成 {t, actions} 交给后端。
   * 口径：T 之后生效 = 后端拼 --headway-plan "0:<当前>,<T>:<新>"，然后从 0 重跑全程。
   * 未勾选任何动作也会重跑（等价于按基线参数再跑一次，用于验证"零动作 → ±0"）。
   */
  function applyControl() {
    if (S.busy) return;
    var t = Math.max(0, Math.round(numVal('rs-hud-tin', 0)));
    var acts = {};
    if (checked('rs-hud-act-head')) {
      var h = numVal('rs-hud-head', 0);
      if (h > 0) acts.headwaySec = Math.round(h);
    }
    if (checked('rs-hud-act-cap')) {
      var c = numVal('rs-hud-cap', 0);
      if (c >= 0) acts.platformCapacity = Math.round(c);
    }
    if (ctlState && ctlState.turnbackOn && checked('rs-hud-act-tb')) {
      var tt = numVal('rs-hud-tbt', 0);
      if (tt > 0) acts.turnbackTime = Math.round(tt);
    }
    if (!Object.keys(acts).length) {
      setStatus('未勾选任何动作：将按基线参数重跑一次（结果应与基线 ±0）。', false);
    }
    S.busy = true;
    setBusy(true);
    setStatus('正在从 0 重跑全程（约 5 s）… 指令 T = ' + t + ' s', false);
    window.API.controlApply({ t: t, actions: acts }).then(function (r) {
      S.busy = false;
      setBusy(false);
      lastControl = r || null;
      if (!r || r.ok === false) {
        setStatus('✘ ' + ((r && r.error) || '下发失败'), true);
        return;
      }
      renderCompare(r);
      renderHistory(r.history || []);
      setStatus('✔ ' + r.note + ' · 用时 ' + r.elapsed + ' s' +
        (r.ignored && r.ignored.length ? (' · 忽略：' + r.ignored.join('；')) : ''), false);
      if (window.RSApp && typeof RSApp.toast === 'function') {
        RSApp.toast('调控已生效：T=' + r.t + ' s，已重跑全程（' + r.elapsed + ' s）');
      }
      // 数据集被整体替换：保留刚下发的 T，便于连续下发；等 loadAll 完成后时钟会归零
      S.ctlFollow = false;
      var tin = document.getElementById('rs-hud-tin');
      if (tin) tin.value = String(t);
      if (window.RSApp && typeof RSApp.loadAll === 'function') RSApp.loadAll(true);
    }, function (e) {
      S.busy = false;
      setBusy(false);
      setStatus('✘ ' + (e && e.message ? e.message : e), true);
    });
  }

  /** 还原基线：用基线启动参数再全量重跑（不复制文件，避免混合数据集） */
  function restoreControl() {
    if (S.busy) return;
    S.busy = true;
    setBusy(true);
    setStatus('正在按基线参数全量重跑…', false);
    window.API.controlRestore().then(function (r) {
      S.busy = false;
      setBusy(false);
      lastControl = r || null;
      if (!r || r.ok === false) {
        setStatus('✘ ' + ((r && r.error) || '还原失败'), true);
        return;
      }
      renderCompare(r);
      renderHistory(r.history || []);
      setStatus('✔ ' + r.note + ' · 用时 ' + r.elapsed + ' s', false);
      if (window.RSApp && typeof RSApp.toast === 'function') {
        RSApp.toast('已还原基线（按基线参数重跑，' + r.elapsed + ' s）');
      }
      if (window.RSApp && typeof RSApp.loadAll === 'function') RSApp.loadAll(true);
    }, function (e) {
      S.busy = false;
      setBusy(false);
      setStatus('✘ ' + (e && e.message ? e.message : e), true);
    });
  }

  /* ------------------------------------------------- 实时调控面板 DOM */

  /* ------------------------------------------------- 实时调控面板 DOM */
  /**
   * 面板 HTML。折叠态只露胶囊（显示当前 T），展开态才是调控台。
   *
   * 【为什么不再有播放/暂停/单步/倍速/时间轴滑块】
   *   它们解决的是"看哪一刻"（观察层），"控"需要的是"在 T 下发什么"。
   *   回放能力并未消失：四个视图自己的页内播放条 + 快捷键 + RSPlay 总线全部保留，
   *   总线的角色从"回放控制器"变成**调控时钟**（T = 指令生效时刻）。
   *
   * 【只有后端起作用的动作才可勾选】
   *   发车间隔 / 站台安全容量 / 折返作业耗时是 yyf 主机真有的参数；
   *   停运 / 跳站 / 组模式仍是 dataset.scenario.notApplied 里点名的未支持项，
   *   因此置灰并给出 title，不做"看起来能下发"的假控件。
   */
  function hudHtml() {
    var naTip = 'yyf 主机未支持（见 dataset.scenario.notApplied）';
    return '' +
      '<button class="hud-fold" id="rs-hud-fold" type="button" ' +
      'title="展开实时调控面板（T 生效 · 全量重跑，不是断点续算）">' +
      '<span id="rs-hud-fold-text">⚙ 调控 · 00:00:00</span></button>' +
      '<div class="hud-panel" role="region" aria-label="实时调控">' +
      '<div class="hud-head">' +
      '<span class="hud-title">实时调控</span>' +
      '<span class="hud-sub2">T 生效 · 全量重跑（非续算）</span>' +
      '<button class="hud-x" id="rs-hud-fold-x" type="button" title="折叠为胶囊">✕</button>' +
      '</div>' +
      '<div class="hud-sub" id="rs-hud-sub">调控 = 从 0 重跑、在 T 生效；不是断点续算</div>' +
      // 当前 T 与"指令时刻"输入：滚动时钟不直接当输入（用户可能要选一个固定时刻反复下指令）
      '<div class="hud-row ctl-trow">' +
      '<span class="hud-lab">当前</span><span class="ctl-now" id="rs-hud-t">T = —</span>' +
      '</div>' +
      '<div class="hud-row ctl-trow">' +
      '<span class="hud-lab">指令 T</span>' +
      '<input class="ctl-in" id="rs-hud-tin" type="number" min="0" step="60" value="0" ' +
      'title="指令生效时刻（仿真秒）；可手改，也可点「取当前时刻」">' +
      '<button class="hud-btn" id="rs-hud-take" type="button" ' +
      'title="把当前时钟 T 写入指令时刻">取当前时刻</button>' +
      '</div>' +
      // 时间步：T 的加减粒度。此前只有 input 的 step=60（滚轮/方向键固定 1 分钟），
      // 无法按 1/5/10/30 s 或 5/10/15/30 min 调整；这里把粒度做成显式选项并持久化。
      '<div class="hud-row ctl-trow">' +
      '<span class="hud-lab">时间步</span>' +
      '<select class="ctl-in" id="rs-hud-tstep" title="时间步：T 的加减粒度">' +
      '<option value="1">1 s</option><option value="2">2 s</option>' +
      '<option value="5">5 s</option><option value="10">10 s</option>' +
      '<option value="15">15 s</option><option value="30">30 s</option>' +
      '<option value="60" selected>1 min</option><option value="120">2 min</option>' +
      '<option value="180">3 min</option><option value="300">5 min</option>' +
      '<option value="600">10 min</option><option value="900">15 min</option>' +
      '<option value="1800">30 min</option>' +
      '</select>' +
      '<button class="hud-btn" id="rs-hud-tminus" type="button" title="按当前时间步前移 T">−</button>' +
      '<button class="hud-btn" id="rs-hud-tplus" type="button" title="按当前时间步后移 T">+</button>' +
      '</div>' +
      // 动作库（3 个受支持 + 1 行置灰）
      '<div class="ctl-act" id="rs-hud-row-head">' +
      '<input type="checkbox" id="rs-hud-act-head">' +
      '<label for="rs-hud-act-head">发车间隔：T 后改为</label>' +
      '<input class="ctl-in" id="rs-hud-head" type="number" min="10" step="10" value="200" ' +
      'title="新的发车间隔（秒）。下发时拼成 --headway-plan &quot;0:当前,&lt;T&gt;:新值&quot;">' +
      '<span class="hud-lab">秒</span></div>' +
      '<div class="ctl-act" id="rs-hud-row-cap">' +
      '<input type="checkbox" id="rs-hud-act-cap">' +
      '<label for="rs-hud-act-cap">站台安全容量</label>' +
      '<input class="ctl-in" id="rs-hud-cap" type="number" min="0" step="10" value="0" ' +
      'title="--platform-capacity；0 = 不限制。内核口径是全线唯一条件，设小会让乘客整体进不了站">' +
      '<span class="hud-lab">人</span></div>' +
      '<div class="ctl-act" id="rs-hud-row-tb">' +
      '<input type="checkbox" id="rs-hud-act-tb" disabled>' +
      '<label for="rs-hud-act-tb">折返作业时间</label>' +
      '<input class="ctl-in" id="rs-hud-tbt" type="number" min="30" step="30" value="180" disabled>' +
      '<span class="hud-lab">秒</span></div>' +
      '<div class="ctl-act off" title="' + naTip + '">停运 / 跳站 / 组模式' +
      '<span class="ctl-tag">未支持</span></div>' +
      '<div class="hud-row ctl-btns">' +
      '<button class="hud-btn hud-play" id="rs-hud-apply" type="button">下发并重跑</button>' +
      '<button class="hud-btn" id="rs-hud-restore" type="button" ' +
      'title="按基线启动参数再全量重跑一次（不是把旧文件复制回来）">还原基线</button>' +
      '</div>' +
      '<div class="ctl-status" id="rs-hud-status">正在读取基线…</div>' +
      '<div id="rs-hud-cmp"></div>' +
      '<div class="ctl-hist" id="rs-hud-hist"></div>' +
      '</div>';
  }

  /**
   * 挂载面板（由 main.js 的 init 调用一次；重复调用幂等）。
   * 位置与层级见 railsys.css 的 .rs-hud：right/bottom 与 toast 相同，
   * 所以展开时用 body.hud-open 把 toast 让到左侧（§8.2）。
   */
  function mountHud() {
    if (mounted && document.getElementById('rs-hud')) return;
    var host = document.getElementById('rs-hud');
    if (!host) {
      host = document.createElement('div');
      host.id = 'rs-hud';
      host.className = 'rs-hud';
      host.innerHTML = hudHtml();
      document.body.appendChild(host);
    }
    mounted = true;

    // 折叠/展开（状态持久化，RSLayout 与主题同一套存储）
    var fold = document.getElementById('rs-hud-fold');
    if (fold) fold.onclick = function () { setOpen(!open); };
    var x = document.getElementById('rs-hud-fold-x');
    if (x) x.onclick = function () { setOpen(false); };

    // 「取当前时刻」：把总线上的 T 写进指令输入框，并恢复"跟随时钟"
    var take = document.getElementById('rs-hud-take');
    if (take) take.onclick = function () {
      S.ctlFollow = true;
      takeCurrentTime();
    };
    var tin = document.getElementById('rs-hud-tin');
    if (tin) tin.oninput = function () { S.ctlFollow = false; };   // 手改后不再被时钟覆盖

    // 时间步：恢复上次选择（默认 1 min），并接到 − / + 与 input.step
    var tstep = document.getElementById('rs-hud-tstep');
    var savedStep = null;
    try { savedStep = window.RSLayout ? RSLayout.get('ctlStep') : null; } catch (e) { savedStep = null; }
    if (tstep && savedStep && tstep.querySelector('option[value="' + savedStep + '"]')) {
      tstep.value = String(savedStep);
    }
    setCtlStep(tstep ? tstep.value : 60, true);
    if (tstep) tstep.onchange = function () { setCtlStep(tstep.value, false); };
    var tminus = document.getElementById('rs-hud-tminus');
    if (tminus) tminus.onclick = function () { nudgeT(-1); };
    var tplus = document.getElementById('rs-hud-tplus');
    if (tplus) tplus.onclick = function () { nudgeT(1); };

    // 下发 / 还原：直接绑 onclick（不经 data-act，避免与全局委托双触发）
    var apply = document.getElementById('rs-hud-apply');
    if (apply) apply.onclick = applyControl;
    var restore = document.getElementById('rs-hud-restore');
    if (restore) restore.onclick = restoreControl;

    var saved = null;
    try { saved = window.RSLayout ? RSLayout.get('hudOpen') : null; } catch (e) { saved = null; }
    setOpen(saved === undefined || saved === null ? false : !!saved, true);

    // 快捷键（document 级，规则见 keyHandler）：对页内回放仍然有效
    document.addEventListener('keydown', keyHandler);

    refresh();
    loadControlState(true);
  }

  /** 展开/折叠。silent=true 时只改 DOM 与存储，不再递归 refresh */
  function setOpen(v, silent) {
    open = !!v;
    var host = document.getElementById('rs-hud');
    if (host) host.classList.toggle('open', open);
    if (document.body) document.body.classList.toggle('hud-open', open);
    try { if (window.RSLayout) RSLayout.set('hudOpen', open); } catch (e) { }
    if (open) loadControlState(true);      // 展开时刷新基线/折返/历史
    if (!silent) refresh();
  }

  /* --------------------------------------------------------------- 读数刷新 */
  /**
   * 只刷新"每帧可能变"的读数：折叠胶囊上的 T、面板里的当前 T、指令输入框。
   * §8.3 限频：整数秒变化才写 textContent；输入框获得焦点或用户手改后不回写。
   * @param {boolean} [force] 忽略限频（切换视图、暂停、跳转时用）
   */
  function updateReadout(force) {
    var it = Math.round(S.t);
    var write = !!force || it !== S.lastClockSec;
    if (!write) return;
    S.lastClockSec = it;
    var r = rangeOf(active());
    var fold = document.getElementById('rs-hud-fold-text');
    if (fold) fold.textContent = '⚙ 调控 · ' + (S.hasT ? RSU.hms(S.t) : '00:00:00');
    var now = document.getElementById('rs-hud-t');
    if (now) {
      now.textContent = 'T = ' + (S.hasT ? RSU.hms(S.t) : '—') +
        (r ? (' / ' + RSU.hms(r.t1)) : '');
    }
    var tin = document.getElementById('rs-hud-tin');
    if (tin && S.ctlFollow && document.activeElement !== tin) tin.value = String(it);
  }

  /**
   * 全量刷新：面板可用性文案 + 页内播放按钮同步（单源双入口）。
   * 只在"状态变了"时调用（attach/detach/play/pause/step/切档/切速/切视图），
   * **不能**每帧调用 —— 每帧只允许 updateReadout()。
   */
  function refresh() {
    var host = document.getElementById('rs-hud');
    if (!host) return;
    var ok = !!(active() && rangeOf(active()));
    var sub = document.getElementById('rs-hud-sub');
    if (sub) {
      // 面板不依赖时间轴：没有回放窗口时 T 仍可作为指令时刻（取缓存值）
      sub.textContent = ok
        ? '调控 = 从 0 重跑、在 T 生效；不是断点续算'
        : '当前视图没有时间轴；指令 T 取时钟缓存，可在 ②⑦⑧⑱ 定位后再取';
    }
    syncPageButton();
    updateReadout(true);
    loadControlState(false);      // 节流：数据集重载后基线/折返状态可能变
  }

  /** 把播放状态写回"页内播放按钮"（页内按钮与总线是同一份状态，避免双份状态） */
  function syncPageButton() {
    var m = PAGE_PLAY[S.key];
    if (!m) return;
    var b = document.getElementById(m.id);
    if (!b) return;
    b.textContent = S.playing ? m.pause : m.play;
  }

  /* --------------------------------------------------------------- 时钟 */
  /**
   * 唯一的时间推进入口（rAF 与 __advance 共用，§19.2 修正 8）。
   *
   * 硬约束 1（§19.3）：单步 dt 上限 250 ms —— 切后台回来时 rAF 的第一帧 dt 可能几分钟，
   * 不夹取就会"一帧跳到末尾"。长间隔由本循环**分段**消化（每段 ≤250 ms），
   * 因此 __advance(1000) 仍是确定性的"推进 1 s"，而不是被夹成 0.25 s。
   * @param {number} ms 要推进的真实毫秒
   * @returns {boolean} 是否仍在播放（false = 已到末尾并自动暂停）
   */
  function advance(ms) {
    var ad = active(), r = rangeOf(ad);
    if (!ad || !r) return false;
    var left = Math.max(0, Number(ms) || 0);
    var guard = 0;
    while (left > 0 && guard++ < 600) {
      var dt = Math.min(left, 250);        // ← 硬约束 1：dt ≤ 250 ms
      left -= dt;
      if (!tickClock(dt)) return false;
    }
    return S.playing;
  }

  /** 推进一小段（≤250 ms）并落盘到视图 */
  function tickClock(dtMs) {
    var ad = active(), r = rangeOf(ad);
    if (!ad || !r) return false;
    S.tF += (dtMs / 1000) * S.speed;        // ← I2：从累加器起算，不用取整值
    if (S.tF >= r.t1) {                     // 到末尾：停末尾并暂停（决策 6）
      S.tF = r.t1;
      seekTo(r.t1, false);
      pause();
      return false;
    }
    seekTo(S.tF, true);                     // ← 不回写 S.tF（硬约束 1 后半句）
    return S.playing;
  }

  /** rAF 帧（全前端回放唯一的 requestAnimationFrame，I1） */
  function frame(ts) {
    S.raf = 0;
    if (!S.playing) return;
    if (!S.lastFrame) {
      // 首帧只记基准（§10.2）：否则 dt 会是"从页面打开到现在"的整段
      S.lastFrame = ts;
      S.raf = requestAnimationFrame(frame);
      return;
    }
    var dt = ts - S.lastFrame;
    S.lastFrame = ts;
    advance(dt);
    if (S.playing) S.raf = requestAnimationFrame(frame);
  }

  function ensureRaf() {
    if (S.raf) return;
    S.raf = requestAnimationFrame(frame);
  }

  /**
   * 把时刻交给当前 adapter（唯一写时间入口）。
   *
   * 硬约束 2（§19.3）：S.silent 必须在 adapter.seek 期间为 true。
   * 因为视图的 setter 末尾会调 RSPlay.sync()，而 sync() 又会回写 S.t/S.tF ——
   * 不挡就是 seekTo → seek → setTick → sync → … 的无限递归。
   *
   * @param {number} t 目标时刻（仿真秒）
   * @param {boolean} keepAcc true = 播放推进（保留小数累加器）；false = 用户定位
   */
  function seekTo(t, keepAcc) {
    var ad = active(), r = rangeOf(ad);
    if (!ad || !r) return;
    var nt = RSU.clamp(Number(t) || 0, r.t0, r.t1);
    if (!keepAcc) S.tF = nt;
    S.silent = true;                        // ← 硬约束 2
    try { ad.seek(nt); } finally { S.silent = false; }
    var g = safeGet(ad);
    if (isFinite(g)) { S.t = g; if (!keepAcc) S.tF = g; }
    S.hasT = true;
    updateReadout();
  }

  /* --------------------------------------------------------- 状态机动作 */
  function play() {
    var ad = active(), r = rangeOf(ad);
    if (!ad || !r) return;
    if (S.playing) return;
    if (S.tF >= r.t1 - 1e-9) seekTo(r.t0, false);   // 末尾再点播放 → 回起点重播（决策 6）
    S.playing = true;
    S.lastFrame = 0;                                // §10.2：重置时间基准
    ensureRaf();
    refresh();
  }

  function pause() {
    var was = S.playing;
    S.playing = false;
    if (S.raf) { cancelAnimationFrame(S.raf); S.raf = 0; }
    S.lastFrame = 0;                                // §10.2：暂停也要清零
    var ad = active(), r = rangeOf(ad);
    // §10.3：对齐只发生在"暂停/停止播放"这一个动作里；到末尾时不回退。
    if (was && ad && r && typeof ad.align === 'function' && S.tF < r.t1 - 1e-9) {
      S.silent = true;                              // 同上：align 会走视图 setter
      try { ad.align(); } finally { S.silent = false; }
      var g = safeGet(ad);
      if (isFinite(g)) { S.t = g; S.tF = g; }
    }
    refresh();
  }

  function toggle() { if (S.playing) pause(); else play(); }

  function seek(t) {
    if (!ready()) return;
    seekTo(t, false);
    refresh();
  }

  function home() {
    var r = rangeOf(active());
    if (!r) return;
    pause();
    seekTo(r.t0, false);
    refresh();
  }

  function end() {
    var r = rangeOf(active());
    if (!r) return;
    pause();
    seekTo(r.t1, false);
    refresh();
  }

  /**
   * 单步（§7）：先暂停，再让 adapter 自己算"下一步"（§19.2 修正 3）。
   * 总线不自己算的原因：② 的门洞三态点、⑦ 的到发时刻、⑧ 的各车到发、⑱ 的阶段边界
   * 都是各视图自己的数据，总线只提供 gridNext() 这个纯函数供 adapter 复用。
   * @param {number} d -1 / +1
   */
  function step(d) {
    var ad = active(), r = rangeOf(ad);
    if (!ad || !r) return;
    if (S.playing) pause();                          // §7：步进前必须先暂停
    if (S.rate === 'sec' && ad.ticks === false) S.rate = 'sample';
    if (typeof ad.step === 'function') ad.step(d < 0 ? -1 : 1);
    var g = safeGet(ad);
    if (isFinite(g)) { S.t = g; S.tF = g; }
    refresh();
  }

  /** 跳到下一个/上一个事件点（"事件点"档的显式入口） */
  function nextEvent(d) {
    var ad = active(), r = rangeOf(ad);
    if (!ad || !r) return;
    if (S.playing) pause();
    seekTo(gridNext(ad, S.t, d || 1, 'event'), false);
    refresh();
  }

  function setRate(kind) {
    if (kind !== 'sample' && kind !== 'sec' && kind !== 'event') return;
    var ad = active();
    if (kind === 'sec' && ad && ad.ticks === false) {
      toast('本视图数据只有 ' + stepNum(ad) + ' s 采样，不支持 1 仿真秒步进');
      return;
    }
    S.rate = kind;
    refresh();
  }

  function setSpeed(x) {
    var v = Number(x);
    if (!isFinite(v) || v <= 0) return;
    S.speed = v;
    refresh();
  }

  /**
   * 采样格吸附的"下一步"（§7）：next = round(t/sample)*sample + d*sample。
   * 不能写 t + d*sample：总线 float 化后误差会随播放位置累积。
   * 事件点档用二分查找（⑧ 有几千个点，顺序扫描每步都卡）。
   *
   * @param {Object} ad adapter
   * @param {number} t 当前时刻
   * @param {number} d -1 / +1
   * @param {string} [mode] 'sample' | 'sec' | 'event'；缺省取 S.rate
   * @returns {number} 目标时刻（已夹取到窗口内）
   */
  function gridNext(ad, t, d, mode) {
    var r = rangeOf(ad);
    if (!r) return t;
    var m = mode || S.rate;
    var st = null;
    try { st = ad.steps ? ad.steps() : null; } catch (e) { st = null; }
    var dir = d < 0 ? -1 : 1;
    var t0 = r.t0, t1 = r.t1, nt;
    if (m === 'event') {
      var ev = (st && st.event) || [];
      var eps = 1e-6;
      if (!ev.length) return RSU.clamp(t, t0, t1);
      if (dir > 0) {
        var lo = 0, hi = ev.length - 1, hit = -1;
        while (lo <= hi) {
          var mid = (lo + hi) >> 1;
          if (ev[mid] > t + eps) { hit = mid; hi = mid - 1; } else { lo = mid + 1; }
        }
        nt = (hit >= 0) ? ev[hit] : t1;
      } else {
        var lo2 = 0, hi2 = ev.length - 1, hit2 = -1;
        while (lo2 <= hi2) {
          var mid2 = (lo2 + hi2) >> 1;
          if (ev[mid2] < t - eps) { hit2 = mid2; lo2 = mid2 + 1; } else { hi2 = mid2 - 1; }
        }
        nt = (hit2 >= 0) ? ev[hit2] : t0;
      }
    } else {
      var step = (m === 'sec') ? 1 : ((st && Number(st.sample)) || 1);
      if (!(step > 0)) step = 1;
      nt = Math.round(t / step) * step + dir * step;
      // 取整误差兜底：若 round 越过了窗口边界就夹回去
      if (nt > t1 || nt < t0) nt = RSU.clamp(nt, t0, t1);
    }
    return RSU.clamp(nt, t0, t1);
  }

  /* ----------------------------------------------------- 注册 / 注销 / 重置 */
  /**
   * 注册当前视图的 adapter。
   * @param {string} key 视图 key（platform / stationanim / timetable / macro）
   * @param {Object} adapter 见 §19.1 的 8 个成员
   */
  function attach(key, adapter) {
    if (!key || !adapter) return;
    MAP[key] = adapter;                       // 同 key 重复注册 = 覆盖，不叠加
    if (S.key === key) { refresh(); return; }  // 数据加载完成后的再次注册：只刷新 HUD

    // I4：换视图不清零时刻。这里**不能用 !!S.key 判断"有没有上一站"** ——
    // 视图 onHide 会 detach（S.key 置 null），而 attach 发生在其后，
    // 若只看 S.key 就永远判成"第一次"，跨视图的时刻连续性会丢。
    // 所以用 hasT 记录"S.t 是否有意义"（detach 不清它）。
    var prevT = S.t, had = S.hasT;
    if (S.playing) {                           // 兜底：切视图必须先停
      S.playing = false;
      if (S.raf) { cancelAnimationFrame(S.raf); S.raf = 0; }
    }
    S.lastFrame = 0;
    S.key = key;

    var r = rangeOf(adapter);
    if (r) {
      if (had) {
        // I4：换视图不清零时刻 —— 把上一次的位置交给新 adapter，由它自己夹取
        var nt = RSU.clamp(prevT, r.t0, r.t1);
        if (Math.abs(nt - prevT) > 0.5) {
          // 夹取必须提示（否则"画面没变"会被当成 bug，R3）
          toast('已夹取到本视图窗口 ' + Math.round(r.t0) + ' – ' + Math.round(r.t1) + ' s');
        }
        seekTo(nt, false);
      } else {
        var g = safeGet(adapter);
        S.t = isFinite(g) ? g : r.t0;
        S.tF = S.t;
      }
    }
    // 先置 hasT 再 refresh：updateReadout 用它决定折叠胶囊显示 T 还是 00:00:00
    // （否则首次 attach 时明明已有 S.t，面板却先闪一下 00:00:00）
    S.hasT = true;                             // 从此以后 S.t 可以作为"上一站的位置"交给下一个视图
    refresh();
  }

  /** 注销（视图 onHide 调用）。保留 S.t，供下一次 attach 继承（I4）。 */
  function detach(key) {
    if (!key) return;
    delete MAP[key];
    if (S.key !== key) { refresh(); return; }
    if (S.playing) {
      S.playing = false;
      if (S.raf) { cancelAnimationFrame(S.raf); S.raf = 0; }
    }
    S.lastFrame = 0;
    S.key = null;
    S.lastClockSec = -1;
    refresh();
  }

  /**
   * 重置（重载数据集 / 跑完引擎 / 中止作业后调用）：暂停 + 全部 detach + 时钟归零。
   * 之后必须能重新 attach，否则用户跑完引擎回到 ② 会发现控制台永远是灰的（§9）。
   * 做法：置空注册表后立刻请"当前视图"重新注册一次（视图暴露 attachPlay 钩子）。
   */
  function reset() {
    S.playing = false;
    if (S.raf) { cancelAnimationFrame(S.raf); S.raf = 0; }
    S.lastFrame = 0;
    S.key = null;
    S.t = 0;
    S.tF = 0;
    S.hasT = false;          // 数据整体替换：旧的时刻没有意义了
    S.lastClockSec = -1;
    MAP = {};
    try {
      var app = window.RSApp && RSApp.app;
      var v = app && app.view ? app.views[app.view] : null;
      if (v && typeof v.attachPlay === 'function') v.attachPlay();
    } catch (e) { /* 启动早期忽略 */ }
    refresh();
  }

  /**
   * 视图内任何时间 setter 的末尾都要调它（§19.2 修正 2：把 11 处调用点降成 4 处）。
   * 受 S.silent 保护（硬约束 2）。
   */
  function sync() {
    if (S.silent) return;                     // ← 硬约束 2：挡住 seek → setter → sync 环路
    var ad = active();
    if (!ad) return;
    var g = safeGet(ad);
    if (!isFinite(g)) return;
    S.t = g;
    S.tF = g;                                 // 视图自己改了时间（拖滑块/点曲线/跳峰值）
    S.hasT = true;
    updateReadout();
  }

  /* ------------------------------------------------------------- 快捷键 */
  /**
   * 键盘（§8.4）。命中下列任一条件直接放行，绝不拦截：
   *   带 ctrl/meta/alt；焦点在 input/select/textarea/contenteditable；
   *   弹窗打开中；当前无可用 adapter。
   * 另外 Space 在焦点位于 button/a 上时也放行（否则空格既点按钮又触发播放，会双动作）。
   */
  function keyHandler(e) {
    if (!e || e.ctrlKey || e.metaKey || e.altKey) return;
    var t = e.target;
    if (t && t.tagName) {
      var tag = String(t.tagName).toUpperCase();
      if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || t.isContentEditable) return;
    }
    var mask = document.getElementById('rs-modal-mask');
    if (mask && mask.classList.contains('show')) return;
    if (!ready()) return;

    var k = e.key;
    if (k === ' ' || k === 'Spacebar') {
      var tag2 = t && t.tagName ? String(t.tagName).toUpperCase() : '';
      if (tag2 === 'BUTTON' || tag2 === 'A') return;        // 放行：让空格去"点按钮"
      if (t && t.closest && t.closest('button,a')) return;
      e.preventDefault();                                   // 防页面滚动
      toggle();
      return;
    }
    if (k === 'ArrowLeft') { e.preventDefault(); step(-1); return; }
    if (k === 'ArrowRight') { e.preventDefault(); step(1); return; }
    if (k === 'Home') { e.preventDefault(); home(); return; }
    if (k === 'End') { e.preventDefault(); end(); return; }
    if (k === 'l' || k === 'L') {
      var ad = active();
      if (ad && ad.ticks === false) {
        // ⑱ 只有 10 s 采样：1× 仍可用（那是**速度**），但 1 仿真秒**步长**不可用
        setSpeed(2);
        toast('本视图采样步为 ' + stepNum(ad) + ' s，已切到 2× 播放（1 仿真秒步进不可用）');
        return;
      }
      setRate('sec');
      setSpeed(1);
    }
  }

  /* --------------------------------------------------- 兼容指令入口 */
  /**
   * 旧 HUD 的 data-act="play-*" 入口。**DOM 已不再产生这些按钮**（改版要点 1），
   * 保留 cmd 只为兼容外部脚本/探针的一次性调用；面板自身全部走 onclick。
   * @param {string} act 'play-home' | 'play-prev' | 'play-toggle' | 'play-next' | 'play-end' | 'play-fold'
   */
  function cmd(act) {
    if (act === 'play-toggle') { toggle(); return; }
    if (act === 'play-home') { home(); return; }
    if (act === 'play-prev') { step(-1); return; }
    if (act === 'play-next') { step(1); return; }
    if (act === 'play-end') { end(); return; }
    if (act === 'play-fold') { setOpen(!open); return; }
  }

  /** 测试缝（§19.2 修正 8 / 决策 10）：手动推进时钟，不走 rAF */
  function __advance(ms) {
    if (!S.playing) play();
    if (!S.playing) return S.t;
    advance(ms);
    return S.t;
  }

  function stateSnapshot() {
    return {
      key: S.key, playing: S.playing, t: S.t, tF: S.tF,
      rate: S.rate, speed: S.speed, ready: ready()
    };
  }

  /* --------------------------------------------------------------- 导出 */
  var API = {
    // 注册 / 销毁 / 重置 / 同步
    attach: attach, detach: detach, reset: reset, sync: sync,
    // 状态机
    play: play, pause: pause, toggle: toggle, step: step,
    home: home, end: end, seek: seek, nextEvent: nextEvent,
    // 档位 / 界面
    setRate: setRate, setSpeed: setSpeed, refresh: refresh,
    cmd: cmd, mountHud: mountHud,
    // 实时调控（面板按钮也走这两个函数；导出便于探针直接驱动）
    applyControl: applyControl, restoreControl: restoreControl,
    // 供 adapter.step() 复用的纯函数（不属于状态机：不改任何状态）
    gridNext: gridNext,
    // 测试缝
    __advance: __advance,
    __lastControl: function () { return lastControl; },
    __ctlState: function () { return ctlState; }
  };
  // state 用 getter 暴露"快照"：外部只能读，改了也不会污染总线
  try {
    Object.defineProperty(API, 'state', { get: stateSnapshot, enumerable: true });
  } catch (e) {
    API.state = stateSnapshot();
  }
  return API;
})();
