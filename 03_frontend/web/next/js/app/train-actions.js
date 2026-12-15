/* ============================================================================
   app/train-actions.js —— 列车对象化调整
   ----------------------------------------------------------------------------
   职责：
     · 列车动作的唯一模型 / 校验 / 序列化入口：stop / reroute / add /
       advance-turnback / clear；
     · 场景草稿 trainActions[] 的统一写入（与 ScenarioDeck 共用同一份草稿）；
     · 选中列车、相邻车次、运行链与动作时间点；
     · 右侧抽屉（选中车 → 动作 → 时间 → 校验 → 加入场景）；
     · 输出 runActions() 与后台作业请求契约。
   后端动作接口未接入时：动作保存为场景草稿、可导出、随作业请求下发，
   并明确显示“待实跑”；不把它标成已生效。
   ========================================================================== */
(function () {
  'use strict';
  var OR = window.OR, U = OR.U, S = OR.S;

  var TYPES = {
    stop: { label: '停运', short: '停运', requiresBackend: false, icon: 'close',
      desc: '在指定时刻停止这列车次运营' },
    reroute: { label: '改起终点', short: '改起终点', requiresBackend: false, icon: 'network',
      desc: '把车次的起点或终点调整到新的车站' },
    add: { label: '前后加开', short: '加开', requiresBackend: false, icon: 'plus',
      desc: '以当前车次为参照，在它之前或之后加开一列车' },
    'advance-turnback': { label: '提前折返', short: '提前折返', requiresBackend: true, icon: 'refresh',
      desc: '让车次在指定折返站提前折返' },
    clear: { label: '清客', short: '清客', requiresBackend: true, icon: 'users',
      desc: '在指定时刻清空车内乘客，折返后以空车再投入运行' }
  };

  var UI = {
    open: false, overlay: null, drawer: null, mask: null, bound: false,
    service: null, type: 'stop', form: null, errors: [], confirmId: null
  };

  function esc(v) { return U.esc(v == null ? '' : v); }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function round(v, d) { var f = Math.pow(10, d || 1); return Math.round(v * f) / f; }

  function ensureDraft() {
    if (OR.ScenarioDeck && OR.ScenarioDeck.ensureDraft) return OR.ScenarioDeck.ensureDraft();
    if (!S.scenarioDraft) S.scenarioDraft = { __v: 3, values: {}, trainActions: [], paramActions: [] };
    if (!Array.isArray(S.scenarioDraft.trainActions)) S.scenarioDraft.trainActions = [];
    return S.scenarioDraft;
  }
  function currentValues() {
    if (OR.ScenarioDeck && OR.ScenarioDeck.values) {
      try { return OR.ScenarioDeck.values(); } catch (e) {}
    }
    return ensureDraft().values || {};
  }
  function horizon() {
    var v = currentValues();
    return Math.max(60, Math.round(+v.simSeconds || S.maxT || 14500));
  }
  function persist() {
    if (OR.ScenarioDeck && OR.ScenarioDeck.persistDraft) {
      try { OR.ScenarioDeck.persistDraft(); return; } catch (e) {}
    }
    try { localStorage.setItem('orbit:scenario-v3', JSON.stringify(S.scenarioDraft)); } catch (e) {}
  }
  function notify() {
    if (OR.ScenarioDeck && OR.ScenarioDeck.draftChanged) {
      try { OR.ScenarioDeck.draftChanged(); } catch (e) {}
    }
  }
  function actions() {
    var d = ensureDraft();
    return Array.isArray(d.trainActions) ? d.trainActions : [];
  }

  /* ------------------------------------------------------------------ 数据 */
  function trains() { return (S.trains || []).slice(); }
  function trainById(id) {
    id = +id;
    var list = S.trains || [];
    for (var i = 0; i < list.length; i++) if (+list[i].trainID === id) return list[i];
    return null;
  }
  function planOf(id) {
    return (S.actualById && S.actualById[id]) || (S.planById && S.planById[id]) || null;
  }
  function stationName(id) {
    var line = S.ds && S.ds.config && S.ds.config.line;
    var arr = (line && line.stations) || [];
    for (var i = 0; i < arr.length; i++) {
      if (+arr[i].id === +id) return arr[i].name || ('站 ' + id);
    }
    return '站 ' + String(id).padStart(2, '0');
  }
  function stationText(id) { return String(id).padStart(2, '0') + ' · ' + stationName(id); }

  function serviceInfo(id) {
    var tr = trainById(id);
    if (!tr) return null;
    var plan = planOf(id);
    var stops = (plan && plan.stops && plan.stops.length ? plan.stops : (tr.stops || []));
    if (!stops.length) return null;
    var first = stops[0], last = stops[stops.length - 1];
    var origin = +first.station, destination = +last.station;
    var originDepart = first.depart != null ? +first.depart : (+first.arrive || 0);
    var endTime = last.depart != null ? +last.depart : (+last.arrive || 0);
    var firstTime = first.arrive != null ? +first.arrive : originDepart;
    var direction = plan.direction || (origin <= destination ? 1 : -1);
    var fullSet = (origin === 1 && destination === S.n) || (origin === S.n && destination === 1);
    var status = '待发车';
    var currentLoad = null;
    if (OR.charts && OR.charts.ops && OR.charts.ops.state) {
      try {
        var st = OR.charts.ops.state(tr, S.t);
        if (st) {
          status = st.state === 'turnback' ? '折返' : (st.state === 'turnback-hold' ? '待折返' : (st.state === 'dwell' ? '停站' : '区间运行'));
          currentLoad = st.load;
        } else if (S.t >= endTime) status = '已终到';
      } catch (e) {}
    } else if (S.t >= endTime) status = '已终到';
    return {
      service: +tr.trainID, train: tr, plan: plan, origin: origin, destination: destination,
      originDepart: originDepart, endTime: endTime, firstTime: firstTime,
      direction: direction, short: !fullSet, status: status, currentLoad: currentLoad,
      capacity: tr.capacity, cars: tr.cars || 4,
      line: String(origin).padStart(2, '0') + ' → ' + String(destination).padStart(2, '0')
    };
  }

  function sortedServices() {
    return trains().map(function (tr) { return serviceInfo(tr.trainID); })
      .filter(Boolean)
      .sort(function (a, b) { return (a.originDepart - b.originDepart) || (a.service - b.service); });
  }
  function adjacentOf(id) {
    var list = sortedServices();
    var idx = -1;
    for (var i = 0; i < list.length; i++) if (+list[i].service === +id) { idx = i; break; }
    if (idx < 0) return { prev: null, next: null, index: idx, total: list.length };
    return { prev: list[idx - 1] || null, next: list[idx + 1] || null, index: idx, total: list.length };
  }
  function seedServiceId() {
    if (S.scenarioTrainFocus != null && trainById(S.scenarioTrainFocus)) return +S.scenarioTrainFocus;
    if (S.selTrain != null && trainById(S.selTrain)) return +S.selTrain;
    var active = OR.charts && OR.charts.ops && OR.charts.ops.snapshot ? (OR.charts.ops.snapshot(S.t).active || []) : [];
    if (active.length) {
      active.sort(function (a, b) { return (b.train.lf || 0) - (a.train.lf || 0); });
      return +active[0].train.trainID;
    }
    var list = sortedServices();
    return list.length ? +list[0].service : null;
  }
  function candidateServices() {
    var seed = seedServiceId();
    if (seed == null) return [];
    var list = sortedServices();
    var idx = -1;
    for (var i = 0; i < list.length; i++) if (+list[i].service === +seed) { idx = i; break; }
    if (idx < 0) return list.slice(0, 3);
    var out = [];
    if (list[idx - 1]) out.push(list[idx - 1]);
    out.push(list[idx]);
    if (list[idx + 1]) out.push(list[idx + 1]);
    return out;
  }

  function chainOf(id) {
    if (OR.charts && OR.charts.ops && OR.charts.ops.chain) {
      try {
        var c = OR.charts.ops.chain(id);
        if (c) return c;
      } catch (e) {}
    }
    var info = serviceInfo(id);
    var prevId = null, nextId = null, source = 'inferred', tb = null, physicalTrainId = null;
    var turnbacks = (S.ds && Array.isArray(S.ds.turnbacks)) ? S.ds.turnbacks : null;
    if (turnbacks) {
      source = 'backend';
      turnbacks.forEach(function (t) {
        if (+t.fromService === +id) { tb = t; nextId = t.toService != null ? +t.toService : null; }
        if (+t.toService === +id) { tb = tb || t; prevId = t.fromService != null ? +t.fromService : null; }
      });
      if (tb) physicalTrainId = tb.physicalTrainId || null;
    } else if (info) {
      sortedServices().forEach(function (x) {
        if (+x.service === +id) return;
        if (x.origin === info.destination && x.direction !== info.direction && x.originDepart >= info.endTime - 15 && x.originDepart <= info.endTime + 240) {
          if (nextId == null || Math.abs(x.originDepart - info.endTime) < Math.abs((nextId ? serviceInfo(nextId).originDepart : 1e9) - info.endTime)) nextId = +x.service;
        }
      });
      sortedServices().forEach(function (x) {
        if (+x.service === +id) return;
        if (x.destination === info.origin && x.direction !== info.direction && x.endTime <= info.originDepart + 15 && x.endTime >= info.originDepart - 240) {
          if (prevId == null || Math.abs(info.originDepart - x.endTime) < Math.abs(info.originDepart - (prevId ? serviceInfo(prevId).endTime : -1e9))) prevId = +x.service;
        }
      });
    }
    return {
      service: +id, api: null, route: info ? { start: info.origin, end: info.destination, direction: info.direction, short: info.short, source: 'inferred' } : null,
      physicalTrainId: physicalTrainId,
      prevService: prevId, nextService: nextId,
      prev: prevId != null ? serviceInfo(prevId) : null,
      next: nextId != null ? serviceInfo(nextId) : null,
      turnback: tb, source: source, inferred: source !== 'backend'
    };
  }

  /* ------------------------------------------------------------------ 后端能力 */
  function capList() {
    var c = S.capability;
    if (!c) return [];
    if (Array.isArray(c)) return c;
    if (Array.isArray(c.capability)) return c.capability;
    return [];
  }
  var backendCache = null;
  function backendSupport() {
    if (backendCache != null) return backendCache;
    var supported = false;
    var arr = capList();
    for (var i = 0; i < arr.length; i++) {
      var f = String(arr[i].feature || arr[i].name || arr[i].key || '');
      var sup = String(arr[i].support || arr[i].state || '');
      if (/(trainActions|train_action|列车动作|列车调整|调度指令|运行调整|停运|加开|改起终点|提前折返|清客)/i.test(f) &&
          sup !== 'none' && sup !== 'na' && sup !== 'no') {
        supported = true; break;
      }
    }
    if (!supported && S.capability && !Array.isArray(S.capability)) {
      if (S.capability.trainActions === true || S.capability.trainActions === 'full') supported = true;
      if (S.capability.capabilities && S.capability.capabilities.trainActions) supported = true;
    }
    if (!supported && S.ds && S.ds.capabilities && (S.ds.capabilities.trainActions || S.ds.capabilities.train_action)) supported = true;
    if (!supported) {
      var ps = (S.scenario && S.scenario.params) || [];
      ps.forEach(function (p) {
        if ((p.key === 'trainActions' || p.key === 'trainActionsEnabled') &&
            (p.execution && p.execution.mode === 'simulation')) supported = true;
      });
    }
    backendCache = supported;
    return supported;
  }
  function typeEnabled(type) {
    var t = TYPES[type];
    if (!t) return false;
    if (t.requiresBackend) return backendSupport();
    return true;
  }
  function backendTag() {
    return backendSupport()
      ? '<span class="ta-src-tag ok" data-tip="后端已声明列车动作执行能力">后端执行</span>'
      : '<span class="ta-src-tag wait" data-tip="动作随作业请求下发；后端动作接口就绪后由引擎执行">待实跑</span>';
  }

  /* ------------------------------------------------------------------ 校验 / 序列化 */
  function nextActionId() {
    var max = 0;
    actions().forEach(function (a) {
      var m = /^act-(\d+)$/.exec(String(a.id || ''));
      if (m) max = Math.max(max, +m[1]);
    });
    return 'act-' + String(max + 1).padStart(3, '0');
  }
  function nextNewService() {
    var max = 0;
    trains().forEach(function (tr) { max = Math.max(max, +tr.trainID || 0); });
    actions().forEach(function (a) { if (a.newService) max = Math.max(max, +a.newService); });
    return max + 1;
  }
  function stationId(v) {
    var n = Math.round(+v);
    if (!isFinite(n) || n < 1 || n > S.n) return null;
    return n;
  }
  function cleanInput(input) {
    input = input || {};
    var type = String(input.type || 'stop');
    var out = { type: type };
    if (type === 'add') {
      out.referenceService = +input.referenceService;
      out.position = input.position === 'before' ? 'before' : 'after';
      out.newService = Math.round(+input.newService);
      out.origin = stationId(input.origin);
      out.destination = stationId(input.destination);
      out.at = Math.round(+input.at);
      out.note = String(input.note == null ? '' : input.note).trim().slice(0, 120);
    } else {
      out.service = +input.service;
      out.at = Math.round(+input.at);
      out.note = String(input.note == null ? '' : input.note).trim().slice(0, 120);
      if (type === 'reroute') {
        out.origin = stationId(input.origin);
        out.destination = stationId(input.destination);
      } else if (type === 'advance-turnback') {
        out.turnbackStation = stationId(input.turnbackStation);
      }
    }
    return out;
  }
  function validate(input) {
    var errors = [];
    var a = cleanInput(input);
    var t = TYPES[a.type];
    if (!t) return { ok: false, errors: ['动作类型无效'] };
    if (t.requiresBackend && !backendSupport()) {
      errors.push('该动作为预留指令，后端执行接口接入后可加入场景');
      return { ok: false, errors: errors };
    }
    var h = horizon();
    if (!isFinite(a.at) || a.at < 0 || a.at > h) errors.push('生效时刻需在 0–' + h + ' s 内');
    if (a.type === 'add') {
      var ref = serviceInfo(a.referenceService);
      if (!ref) errors.push('请选择有效的参照车次');
      if (!isFinite(a.newService) || a.newService <= 0) errors.push('请输入有效的新车次号');
      if (a.newService === a.referenceService) errors.push('新车次号不能与参照车次相同');
      if (a.newService && trainById(a.newService)) errors.push('车次 #' + a.newService + ' 已存在');
      if (actions().some(function (x) { return x.type === 'add' && +x.newService === a.newService; })) errors.push('新车次 #' + a.newService + ' 已在场景动作中');
      if (a.origin == null) errors.push('请选择起点站');
      if (a.destination == null) errors.push('请选择终点站');
      if (a.origin != null && a.destination != null && a.origin === a.destination) errors.push('起点站与终点站需不同');
      if (ref && isFinite(a.at)) {
        if (a.position === 'before' && a.at > ref.originDepart + 1e-6) errors.push('之前加开：时刻需不晚于参照车次出发时刻 T+' + OR.Time.clock(ref.originDepart));
        if (a.position === 'after' && a.at < ref.originDepart - 1e-6) errors.push('之后加开：时刻需不早于参照车次出发时刻 T+' + OR.Time.clock(ref.originDepart));
      }
    } else {
      var info = serviceInfo(a.service);
      if (!info) errors.push('请选择有效的车次');
      if (info && isFinite(a.at) && a.at > info.endTime + 1e-6) errors.push('生效时刻需不晚于该车次终到时刻 T+' + OR.Time.clock(info.endTime));
      if (a.type === 'reroute') {
        if (a.origin == null) errors.push('请选择新的起点站');
        if (a.destination == null) errors.push('请选择新的终点站');
        if (a.origin != null && a.destination != null && a.origin === a.destination) errors.push('起点站与终点站需不同');
        if (info && a.origin === info.origin && a.destination === info.destination) errors.push('起终点与原车次相同');
      }
      if (a.type === 'advance-turnback' && a.turnbackStation == null) errors.push('请选择折返站');
      var dup = actions().some(function (x) {
        return x.type === a.type && +x.service === a.service && +x.at === +a.at;
      });
      if (dup) errors.push('同一车次在相同时刻已存在相同动作');
    }
    if (a.note && a.note.length > 120) errors.push('备注需控制在 120 字以内');
    return { ok: !errors.length, errors: errors, data: a };
  }
  function stripAction(a) {
    var out = { id: a.id, type: a.type };
    ['service', 'referenceService', 'position', 'newService', 'origin', 'destination', 'turnbackStation', 'at'].forEach(function (k) {
      if (a[k] !== undefined && a[k] !== null && a[k] !== '') out[k] = a[k];
    });
    if (a.note) out.note = a.note;
    return out;
  }
  function replaceAll(rows) {
    var list = [], errors = [];
    var usedIds = {}, seq = 0;
    (Array.isArray(rows) ? rows : []).forEach(function (r) {
      if (r && r.id && /^act-\d+$/.test(String(r.id))) usedIds[String(r.id)] = true;
    });
    function localId() {
      var id;
      do { seq++; id = 'act-' + String(seq).padStart(3, '0'); } while (usedIds[id]);
      usedIds[id] = true;
      return id;
    }
    (Array.isArray(rows) ? rows : []).forEach(function (r, i) {
      if (!r || !TYPES[r.type]) { errors.push('动作 #' + (i + 1) + ' 类型无法识别'); return; }
      var check = validate(r);
      if (!check.ok) {
        if (TYPES[r.type].requiresBackend && !backendSupport()) {
          // 导入旧文件时仍保留其动作，避免数据丢失；界面标记待实跑
          var clean = cleanInput(r);
          clean.id = (r.id && /^act-\d+$/.test(String(r.id))) ? String(r.id) : localId();
          list.push(stripAction(clean));
        } else {
          errors.push('动作 #' + (i + 1) + '：' + check.errors[0]);
        }
        return;
      }
      var a = check.data;
      a.id = (r.id && /^act-\d+$/.test(String(r.id))) ? String(r.id) : localId();
      list.push(stripAction(a));
    });
    ensureDraft().trainActions = list;
    return { ok: !errors.length, errors: errors, list: list };
  }
  function add(input) {
    var check = validate(input);
    if (!check.ok) return { ok: false, errors: check.errors };
    var data = check.data;
    data.id = nextActionId();
    var out = stripAction(data);
    ensureDraft().trainActions.push(out);
    persist();
    notify();
    return { ok: true, action: out };
  }
  function remove(id) {
    var d = ensureDraft();
    var before = (d.trainActions || []).length;
    d.trainActions = (d.trainActions || []).filter(function (a) { return a.id !== id; });
    if (d.trainActions.length !== before) {
      persist();
      notify();
      return true;
    }
    return false;
  }
  function clear() {
    var d = ensureDraft();
    if ((d.trainActions || []).length) {
      d.trainActions = [];
      persist();
      notify();
    }
  }
  function runActions() {
    return actions().map(stripAction);
  }
  function actionLabel(type) { return (TYPES[type] || {}).label || type; }
  function describe(a) {
    if (!a) return '';
    var t = OR.Time ? OR.Time.clock(+a.at || 0).slice(0, 8) : String(a.at);
    if (a.type === 'stop') return '停运 #' + a.service + ' · T+' + t;
    if (a.type === 'reroute') return '#' + a.service + ' 改起终点 ' + String(a.origin).padStart(2, '0') + '→' + String(a.destination).padStart(2, '0') + ' · T+' + t;
    if (a.type === 'add') return (a.position === 'before' ? '在 #' + a.referenceService + ' 前加开 #' : '在 #' + a.referenceService + ' 后加开 #') + a.newService + ' · ' + String(a.origin).padStart(2, '0') + '→' + String(a.destination).padStart(2, '0') + ' · T+' + t;
    if (a.type === 'advance-turnback') return '#' + a.service + ' 提前折返（站 ' + String(a.turnbackStation).padStart(2, '0') + '） · T+' + t;
    if (a.type === 'clear') return '#' + a.service + ' 清客 · T+' + t;
    return a.type;
  }
  function changeRows() {
    return actions().map(function (a) {
      return {
        key: 'trainAction:' + a.id,
        label: '列车动作 · ' + actionLabel(a.type),
        value: a,
        defaultValue: null,
        display: describe(a),
        defaultDisplay: '—',
        kind: 'trainAction'
      };
    });
  }
  function timelineEvents() {
    var out = [];
    actions().forEach(function (a) {
      out.push({ t: +a.at || 0, kind: 'train', source: 'trainAction', label: describe(a), id: a.id, action: a });
    });
    try {
      var ivs = (OR.Interventions && OR.Interventions.list) ? OR.Interventions.list() : [];
      ivs.forEach(function (d) {
        out.push({ t: +d.effectiveAt || 0, kind: 'param', source: 'paramAction', label: '参数草稿 · ' + (d.label || d.key) + ' → ' + d.newValue, id: d.id, draft: d });
      });
    } catch (e) {}
    out.sort(function (a, b) { return a.t - b.t || String(a.id).localeCompare(String(b.id)); });
    return out;
  }

  /* ------------------------------------------------------------------ 抽屉 */
  function ensureOverlay() {
    if (UI.overlay && UI.overlay.isConnected) return;
    var mask = document.createElement('div');
    mask.className = 'ta-mask';
    mask.id = 'taMask';
    mask.setAttribute('aria-hidden', 'true');
    mask.innerHTML = '<aside class="ta-drawer" id="taDrawer" role="dialog" aria-modal="true" aria-label="列车调整"></aside>';
    document.body.appendChild(mask);
    UI.overlay = mask;
    UI.mask = mask;
    UI.drawer = mask.querySelector('#taDrawer');
    if (!UI.bound) {
      UI.bound = true;
      mask.addEventListener('click', function (e) {
        if (e.target === mask) close();
      });
      UI.drawer.addEventListener('click', onDrawerClick);
      UI.drawer.addEventListener('input', onDrawerInput);
      UI.drawer.addEventListener('change', onDrawerChange);
      document.addEventListener('keydown', function (e) {
        if (e.key === 'Escape' && UI.open) {
          e.preventDefault();
          e.stopPropagation();
          close();
        }
      }, true);
    }
  }
  function openState() {
    ensureOverlay();
    UI.open = true;
    UI.overlay.classList.add('open');
    UI.overlay.setAttribute('aria-hidden', 'false');
  }
  function close(opts) {
    opts = opts || {};
    if (UI.overlay) {
      UI.overlay.classList.remove('open');
      UI.overlay.setAttribute('aria-hidden', 'true');
    }
    UI.open = false;
    UI.errors = [];
    S.trainActionOpen = false;
    if (opts.clearFocus !== false) S.scenarioTrainFocus = null;
    if (OR.ScenarioDeck && OR.ScenarioDeck.clearTask) {
      try { OR.ScenarioDeck.clearTask('operation'); } catch (e) {}
    }
    if (opts.sync !== false && S.ready && OR.Router && OR.Router.sync) OR.Router.sync();
  }
  function targetService(id) {
    if (id != null && trainById(id)) return +id;
    if (S.scenarioTrainFocus != null && trainById(S.scenarioTrainFocus)) return +S.scenarioTrainFocus;
    if (S.selTrain != null && trainById(S.selTrain)) return +S.selTrain;
    return null;
  }
  function show(id) {
    ensureOverlay();
    var svc = targetService(id);
    UI.service = svc;
    if (svc != null) S.scenarioTrainFocus = svc;
    openState();
    if (UI.service != null) resetForm(UI.type || 'stop');
    else UI.form = null;
    UI.errors = [];
    render();
    if (S.ready && OR.Router && OR.Router.sync) OR.Router.sync();
  }
  function open(id) {
    S.trainActionOpen = true;
    if (id != null && trainById(id)) S.scenarioTrainFocus = +id;
    var onScenario = S.board === 'simulate' && S.lens === 'scenario';
    var mounted = OR.ScenarioDeck && OR.ScenarioDeck.isMounted && OR.ScenarioDeck.isMounted();
    if (onScenario && mounted) {
      show(id);
      return;
    }
    if (OR.go) OR.go('simulate', 'scenario');
    else show(id);
  }
  function showFromState() {
    if (!S.trainActionOpen) return;
    show(S.scenarioTrainFocus);
  }

  function selectService(id) {
    if (!trainById(id)) return;
    UI.service = +id;
    S.scenarioTrainFocus = +id;
    UI.errors = [];
    resetForm(UI.type || 'stop');
    render();
    if (S.ready && OR.Router && OR.Router.sync) OR.Router.sync();
  }
  function resetForm(type) {
    UI.type = TYPES[type] ? type : 'stop';
    if (!typeEnabled(UI.type)) UI.type = 'stop';
    var info = serviceInfo(UI.service);
    if (!info) { UI.form = null; return; }
    var h = horizon();
    var now = clamp(Math.round(S.t || 0), 0, h);
    var v = currentValues();
    var headway = Math.max(30, +v.headwayS || 200);
    var within = clamp(now, 0, Math.max(0, Math.min(h, info.endTime)));
    var base = { type: UI.type, note: '', at: within };
    if (UI.type === 'stop') {
      base.service = info.service;
    } else if (UI.type === 'reroute') {
      base.service = info.service; base.origin = info.origin; base.destination = info.destination;
    } else if (UI.type === 'add') {
      base.referenceService = info.service; base.position = 'after';
      base.newService = nextNewService();
      base.origin = info.origin; base.destination = info.destination;
      base.at = clamp(Math.round(info.originDepart + headway), 0, h);
    } else if (UI.type === 'advance-turnback') {
      base.service = info.service; base.turnbackStation = info.destination;
    } else if (UI.type === 'clear') {
      base.service = info.service;
    }
    UI.form = base;
  }

  function stationOptions(selected) {
    var opts = [];
    for (var i = 1; i <= S.n; i++) {
      opts.push('<option value="' + i + '"' + (+selected === i ? ' selected' : '') + '>' + esc(stationText(i)) + '</option>');
    }
    return opts.join('');
  }
  function timeField() {
    var f = UI.form || {};
    var h = horizon();
    var at = clamp(Math.round(+f.at || 0), 0, h);
    return '<div class="ta-field">' +
      '<div class="ta-field-h"><label>生效时刻</label><em data-ta-clock>' + (OR.Time ? OR.Time.clock(at).slice(0, 8) : at + ' s') + '</em></div>' +
      '<div class="ta-time-ctl">' +
        '<input type="range" min="0" max="' + h + '" step="1" value="' + at + '" data-ta-field="at" data-ta-ctl="range" aria-label="生效时刻滑杆">' +
        '<input type="number" min="0" max="' + h + '" step="10" value="' + at + '" data-ta-field="at" data-ta-ctl="num" aria-label="生效时刻数值">' +
        '<span>s</span>' +
      '</div></div>';
  }
  function noteField() {
    var f = UI.form || {};
    return '<div class="ta-field"><label>备注</label>' +
      '<input class="ta-input" type="text" maxlength="120" placeholder="选填，例如：高峰加开" value="' + esc(f.note || '') + '" data-ta-field="note"></div>';
  }
  function formHTML() {
    var f = UI.form;
    if (!f) return '';
    var info = serviceInfo(UI.service);
    var html = '';
    if (UI.type === 'stop') {
      html += '<div class="ta-form-hint">目标车次 <b>#' + info.service + '</b> · ' + esc(info.line) + ' · ' + esc(info.status) + '</div>';
      html += timeField() + noteField();
    } else if (UI.type === 'reroute') {
      html += '<div class="ta-form-hint">当前 ' + esc(info.line) + '（' + (info.short ? '短交路' : '全程') + '）</div>';
      html += '<div class="ta-field-row">' +
        '<div class="ta-field"><label>新起点</label><select class="ta-select" data-ta-field="origin">' + stationOptions(f.origin) + '</select></div>' +
        '<div class="ta-field"><label>新终点</label><select class="ta-select" data-ta-field="destination">' + stationOptions(f.destination) + '</select></div>' +
        '</div>' + timeField() + noteField();
    } else if (UI.type === 'add') {
      var refInfo = serviceInfo(f.referenceService);
      html += '<div class="ta-form-hint">参照 <b>#' + f.referenceService + '</b> · 出发 T+' + (OR.Time ? OR.Time.clock(refInfo ? refInfo.originDepart : 0).slice(0, 8) : '') + '</div>';
      html += '<div class="ta-field"><label>加开位置</label><div class="ta-seg" role="group" aria-label="加开位置">' +
        '<button type="button" data-ta-position="before" class="' + (f.position === 'before' ? 'on' : '') + '">之前加开</button>' +
        '<button type="button" data-ta-position="after" class="' + (f.position === 'after' ? 'on' : '') + '">之后加开</button>' +
        '</div></div>';
      html += '<div class="ta-field-row">' +
        '<div class="ta-field"><label>新车次号</label><input class="ta-input" type="number" min="1" step="1" value="' + esc(f.newService) + '" data-ta-field="newService"></div>' +
        '<div class="ta-field"><label>方向</label><div class="ta-readonly">' + (f.origin <= f.destination ? '上行' : '下行') + ' · ' +
          (((f.origin === 1 && f.destination === S.n) || (f.origin === S.n && f.destination === 1)) ? '全程' : '自定义') + '</div></div>' +
        '</div>';
      html += '<div class="ta-field-row">' +
        '<div class="ta-field"><label>起点站</label><select class="ta-select" data-ta-field="origin">' + stationOptions(f.origin) + '</select></div>' +
        '<div class="ta-field"><label>终点站</label><select class="ta-select" data-ta-field="destination">' + stationOptions(f.destination) + '</select></div>' +
        '</div>' + timeField() + noteField();
    } else if (UI.type === 'advance-turnback') {
      html += '<div class="ta-form-hint">目标车次 <b>#' + info.service + '</b> · 当前终到站 ' + String(info.destination).padStart(2, '0') + '</div>';
      html += '<div class="ta-field"><label>折返站</label><select class="ta-select" data-ta-field="turnbackStation">' + stationOptions(f.turnbackStation) + '</select></div>' + timeField() + noteField();
    } else if (UI.type === 'clear') {
      html += '<div class="ta-form-hint">目标车次 <b>#' + info.service + '</b> · 清客后空车折返</div>' + timeField() + noteField();
    }
    html += '<div class="ta-errors" id="taErrors"' + (UI.errors.length ? '' : ' hidden') + '>' + UI.errors.map(function (e) { return '<span>' + esc(e) + '</span>'; }).join('') + '</div>';
    html += '<div class="ta-form-actions"><button type="button" class="btn primary" data-ta-add>加入场景动作</button>' +
      '<button type="button" class="btn ghost" data-ta-close>取消</button></div>';
    return html;
  }

  function selectedCardHTML(info) {
    var adj = adjacentOf(info.service);
    var chain = chainOf(info.service);
    var prev = adj.prev, next = adj.next;
    var sourceLabel = chain.source === 'backend' ? '后端车底链' : '按图定接续推断';
    var sourceCls = chain.source === 'backend' ? 'ok' : 'infer';
    var turnback = chain.turnback;
    var tbMeta = '';
    if (turnback) {
      tbMeta = '<div class="ta-chain-meta">' +
        (turnback.physicalTrainId ? '物理车底 <b>' + esc(turnback.physicalTrainId) + '</b> · ' : '') +
        '折返站 <b>' + esc(String(turnback.station || info.destination).padStart(2, '0')) + '</b>' +
        (turnback.track ? ' · 折返线 <b>' + esc(turnback.track) + '</b>' : '') +
        (turnback.arriveAt != null ? ' · 到达 ' + esc(OR.Time.clock(+turnback.arriveAt).slice(0, 8)) : '') +
        (turnback.departAt != null ? ' → 出发 ' + esc(OR.Time.clock(+turnback.departAt).slice(0, 8)) : '') +
        (turnback.state ? ' · ' + esc(turnback.state) : '') +
        (turnback.cleared ? ' · 已清客' : '') +
        '</div>';
    } else if (chain.source !== 'backend') {
      tbMeta = '<div class="ta-chain-meta">终到站 <b>' + esc(String(info.destination).padStart(2, '0')) + '</b> · 终到 ' + esc(OR.Time.clock(info.endTime).slice(0, 8)) +
        (chain.nextService ? ' · 推算接续 #' + esc(chain.nextService) : ' · 推算折返') + '</div>';
    }
    return '<section class="ta-train-card">' +
      '<div class="ta-train-top">' +
        '<div><span class="ta-kicker">SELECTED SERVICE</span><h3>#' + esc(info.service) + ' · ' + (info.direction === 1 ? '上行' : '下行') + '</h3></div>' +
        '<span class="ta-status">' + esc(info.status) + '</span>' +
      '</div>' +
      '<div class="ta-route"><b>' + esc(info.line) + '</b><span class="ta-route-plane">' + esc(stationName(info.origin)) + ' → ' + esc(stationName(info.destination)) + '</span>' +
        '<em class="' + (info.short ? 'short' : '') + '">' + (info.short ? '短交路' : '全程') + '</em></div>' +
      '<div class="ta-meta">定员 ' + U.int(info.capacity || 0) + ' 人 · ' + (info.cars || 4) + ' 辆 · 起点发车 T+' +
        esc(OR.Time.clock(info.originDepart).slice(0, 8)) + ' · 终到 T+' + esc(OR.Time.clock(info.endTime).slice(0, 8)) + '</div>' +
      '<div class="ta-nav">' +
        '<button type="button" class="ta-nav-btn" data-ta-nav="prev"' + (prev ? '' : ' disabled') + '>' + (prev ? '◀ 上一列 #' + prev.service : '◀ 上一列') + '</button>' +
        '<button type="button" class="ta-nav-btn" data-ta-nav="next"' + (next ? '' : ' disabled') + '>' + (next ? '下一列 #' + next.service + ' ▶' : '下一列 ▶') + '</button>' +
      '</div>' +
      '<div class="ta-chain">' +
        '<div class="ta-sec-h"><span>运行链</span><em class="ta-src-tag ' + sourceCls + '">' + sourceLabel + '</em></div>' +
        '<div class="ta-chain-row">' +
          '<span class="ta-chain-node' + (chain.prevService ? '' : ' empty') + '">' + (chain.prevService ? '#' + chain.prevService : '—') + '</span>' +
          '<i>→</i><span class="ta-chain-node on">#' + info.service + '</span><i>→</i>' +
          '<span class="ta-chain-node' + (chain.nextService ? '' : ' empty') + '">' + (chain.nextService ? '#' + chain.nextService : '—') + '</span>' +
        '</div>' +
        tbMeta +
      '</div>' +
    '</section>';
  }

  function candidatesHTML() {
    var list = candidateServices();
    if (!list.length) return '<div class="ta-empty"><b>暂无可用车次</b><span>请先载入运行数据。</span></div>';
    return '<section class="ta-pick">' +
      '<div class="ta-sec-h"><span>选择一列车</span><em class="ta-src-tag">当前 / 相邻车次</em></div>' +
      '<p class="ta-pick-hint">从当前运行列车或相邻车次开始，选中后显示可用动作。</p>' +
      '<div class="ta-pick-list">' + list.map(function (x) {
        return '<button type="button" class="ta-pick-item" data-ta-pick="' + x.service + '">' +
          '<b>#' + esc(x.service) + '</b><span>' + esc(x.line) + ' · ' + (x.direction === 1 ? '上行' : '下行') + '</span>' +
          '<em>' + esc(x.status) + ' · 出发 T+' + esc(OR.Time.clock(x.originDepart).slice(0, 8)) + '</em>' +
          '<i>' + (x.short ? '短交路' : '全程') + '</i></button>';
      }).join('') + '</div></section>';
  }

  function actionsListHTML() {
    var list = actions().slice().sort(function (a, b) { return (+a.at || 0) - (+b.at || 0); });
    var tag = backendSupport() ? '后端执行' : '待实跑';
    return '<section class="ta-actions">' +
      '<div class="ta-sec-h"><span>本次场景动作</span><em>' + list.length + ' 项</em></div>' +
      (list.length ? list.map(function (a) {
        return '<div class="ta-action-row" data-ta-action="' + esc(a.id) + '">' +
          '<span class="ta-action-type">' + esc(actionLabel(a.type)) + '</span>' +
          '<div class="ta-action-main"><b>' + esc(describe(a)) + '</b>' +
            '<em>' + (TYPES[a.type] && TYPES[a.type].requiresBackend ? '预留指令 · ' : '') + tag + '</em></div>' +
          '<button type="button" class="ta-remove" data-ta-remove="' + esc(a.id) + '" title="移除动作" aria-label="移除动作">×</button>' +
        '</div>';
      }).join('') : '<div class="ta-empty-line">尚未加入动作。选择上方动作类型并填写时间。</div>') +
      '</section>';
  }

  function render() {
    if (!UI.drawer) return;
    var svc = UI.service != null ? serviceInfo(UI.service) : null;
    var support = backendSupport();
    var counts = actions().length;
    var header = '<header class="ta-head">' +
      '<div class="ta-head-main"><span class="ta-kicker">TRAIN ACTIONS</span><h2>调整列车</h2></div>' +
      '<div class="ta-head-tags">' +
        '<span class="ta-count-tag">动作 ' + counts + ' 项</span>' + backendTag() +
      '</div>' +
      '<button type="button" class="icon-btn ta-close" data-ta-close aria-label="关闭列车调整">' + OR.icon('close') + '</button>' +
    '</header>';
    var body = '';
    if (!svc) {
      body = candidatesHTML();
    } else {
      var typeButtons = Object.keys(TYPES).map(function (type) {
        var t = TYPES[type];
        var enabled = typeEnabled(type);
        return '<button type="button" class="ta-type-btn' + (UI.type === type ? ' on' : '') + (enabled ? '' : ' disabled') + '"' +
          ' data-ta-type="' + type + '"' + (enabled ? '' : ' disabled') + ' title="' + esc(t.desc) + '">' +
          '<span>' + esc(t.label) + '</span>' +
          (t.requiresBackend && !support ? '<em>待实跑</em>' : '') +
        '</button>';
      }).join('');
      body = selectedCardHTML(svc) +
        '<section class="ta-compose">' +
          '<div class="ta-sec-h"><span>动作</span><em>' + (support ? '后端可执行' : '草稿 · 随作业下发') + '</em></div>' +
          '<div class="ta-type-grid" role="group" aria-label="动作类型">' + typeButtons + '</div>' +
          formHTML() +
        '</section>' +
        actionsListHTML();
    }
    var footer = '<footer class="ta-foot">' +
      '<div class="ta-foot-links">' +
        '<button type="button" class="ta-link" data-ta-params="line">线路参数</button>' +
        '<button type="button" class="ta-link" data-ta-params="formation">折返参数</button>' +
      '</div>' +
      '<button type="button" class="btn" data-ta-close>完成</button>' +
    '</footer>';
    UI.drawer.innerHTML = header + '<div class="ta-body">' + body + '</div>' + footer;
    if (U.attachTips) U.attachTips(UI.drawer);
  }

  function closestAttr(target, attr) {
    if (!target || !target.closest) return null;
    var el = target.closest('[' + attr + ']');
    return el;
  }
  function onDrawerClick(e) {
    var closeBtn = closestAttr(e.target, 'data-ta-close');
    if (closeBtn) { close(); return; }
    var pick = closestAttr(e.target, 'data-ta-pick');
    if (pick) { selectService(+pick.getAttribute('data-ta-pick')); return; }
    var nav = closestAttr(e.target, 'data-ta-nav');
    if (nav) {
      var adj = adjacentOf(UI.service);
      var target = nav.getAttribute('data-ta-nav') === 'prev' ? adj.prev : adj.next;
      if (target) selectService(target.service);
      return;
    }
    var typeBtn = closestAttr(e.target, 'data-ta-type');
    if (typeBtn) {
      if (typeBtn.disabled) return;
      var type = typeBtn.getAttribute('data-ta-type');
      if (!typeEnabled(type)) return;
      UI.errors = [];
      resetForm(type);
      render();
      return;
    }
    var posBtn = closestAttr(e.target, 'data-ta-position');
    if (posBtn) {
      if (!UI.form) return;
      UI.form.position = posBtn.getAttribute('data-ta-position');
      var info = serviceInfo(UI.service);
      if (info && OR.Time) {
        var v = currentValues();
        var hw = Math.max(30, +v.headwayS || 200);
        UI.form.at = clamp(Math.round(info.originDepart + (UI.form.position === 'before' ? -hw : hw)), 0, horizon());
      }
      UI.errors = [];
      render();
      return;
    }
    var addBtn = closestAttr(e.target, 'data-ta-add');
    if (addBtn) {
      if (!UI.form) return;
      var res = add(UI.form);
      if (!res.ok) { UI.errors = res.errors; render(); return; }
      UI.errors = [];
      resetForm(UI.type);
      render();
      if (OR.toast) OR.toast('已加入场景动作：' + describe(res.action), 'ok');
      return;
    }
    var rm = closestAttr(e.target, 'data-ta-remove');
    if (rm) {
      var id = rm.getAttribute('data-ta-remove');
      if (remove(id)) {
        render();
        if (OR.toast) OR.toast('已移除动作', 'ok');
      }
      return;
    }
    var params = closestAttr(e.target, 'data-ta-params');
    if (params) {
      var kind = params.getAttribute('data-ta-params');
      close();
      if (OR.ScenarioDeck && OR.ScenarioDeck.openWindow) OR.ScenarioDeck.openWindow(kind);
    }
  }
  function onDrawerInput(e) {
    var t = e.target;
    if (!t || !t.getAttribute) return;
    var field = t.getAttribute('data-ta-field');
    if (!field || !UI.form) return;
    if (field === 'at') {
      if (t.value === '' || !isFinite(Number(t.value))) return;
      var h = horizon();
      var v = clamp(Math.round(+t.value), 0, h);
      UI.form.at = v;
      var host = t.closest('.ta-time-ctl');
      if (host) {
        var rng = host.querySelector('[data-ta-ctl="range"]');
        var num = host.querySelector('[data-ta-ctl="num"]');
        if (rng) rng.value = String(v);
        if (num && document.activeElement !== num) num.value = String(v);
        var clock = host.parentNode.querySelector('[data-ta-clock]');
        if (clock && OR.Time) clock.textContent = OR.Time.clock(v).slice(0, 8);
      }
    } else if (field === 'note') {
      UI.form.note = t.value;
    }
  }
  function onDrawerChange(e) {
    var t = e.target;
    if (!t || !t.getAttribute) return;
    var field = t.getAttribute('data-ta-field');
    if (!field || !UI.form) return;
    if (field === 'origin' || field === 'destination' || field === 'turnbackStation') {
      UI.form[field] = +t.value;
    } else if (field === 'newService') {
      UI.form.newService = Math.round(+t.value);
    } else if (field === 'at') {
      UI.form.at = clamp(Math.round(+t.value), 0, horizon());
    } else if (field === 'note') {
      UI.form.note = t.value;
    }
    UI.errors = [];
    var err = UI.drawer.querySelector('#taErrors');
    if (err) { err.hidden = true; err.innerHTML = ''; }
    // 起终点变化后，加开方向与位置提示保持同步
    if (field === 'origin' || field === 'destination') {
      var hint = UI.drawer.querySelector('.ta-form-hint');
      if (hint && UI.form) {
        // 仅刷新只读方向提示；完整重绘会丢失焦点，这里保持轻量
      }
    }
  }

  OR.TrainActions = {
    TYPES: TYPES,
    open: open,
    showFromState: showFromState,
    close: close,
    add: add,
    remove: remove,
    clear: clear,
    actions: actions,
    replaceAll: replaceAll,
    validate: validate,
    runActions: runActions,
    changeRows: changeRows,
    timelineEvents: timelineEvents,
    describe: describe,
    actionLabel: actionLabel,
    backendSupport: backendSupport,
    chain: chainOf,
    serviceInfo: serviceInfo,
    adjacent: adjacentOf,
    resetCache: function () { backendCache = null; }
  };
})();
