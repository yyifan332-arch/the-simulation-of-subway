/* ============================================================================
   app/scenario-deck.js —— 单屏场景推演台
   ----------------------------------------------------------------------------
   推演 / 场景 的唯一实现：
     · 六个场景模块（仿真控制 / 线路与交路 / 快慢车 / 编组与折返 /
       扰动与异常 / 冲突疏解）合成到一张控制图内，全部在首屏可见；
     · 数值参数以“滑杆 + 数字输入”成对出现，布尔量与档位用开关/分段；
     · 每个模块的完整参数放在可拖动的“参数橱窗”中；
     · 中央线路图用 D3 绘制站点、列车与发车节拍，随全局时间实时移动；
     · “推演 / 回放”双模式：推演模式展示场景投影，回放模式展示当前数据集实测。
   无构建；依赖 core.js / charts.js / d3.v7 / shell.js 的公共能力。
   ========================================================================== */
(function () {
  'use strict';

  var OR = window.OR, U = OR.U, S = OR.S;
  var d3 = window.d3;
  var STORAGE = 'orbit:scenario-v2';
  var MODE_STORAGE = 'orbit:sim-mode';

  /* ------------------------------------------------------------------ 模块定义 */
  var SECTIONS = [
    { id: 'control', label: '仿真控制', icon: 'clock', color: '#6fe5ff', desc: '时长、阶段与轨迹窗口' },
    { id: 'line', label: '线路与交路', icon: 'network', color: '#9290ff', desc: '线路拓扑、交路与发车节拍' },
    { id: 'express', label: '快慢车', icon: 'bolt', color: '#4fe0a8', desc: '快车比例与停站模式' },
    { id: 'formation', label: '编组与折返', icon: 'layers', color: '#ffc57a', desc: '编组定员、折返作业与折返线' },
    { id: 'disturb', label: '扰动与异常', icon: 'alert', color: '#ff8098', desc: '到发扰动、到达分布与事件注入' },
    { id: 'resolve', label: '冲突疏解', icon: 'check', color: '#79d6ff', desc: '约束识别与自动疏解' }
  ];

  /* ------------------------------------------------------------------ 参数元数据 */
  var META = {
    /* 仿真控制 */
    simSeconds: { sec: 'control', label: '推演时长', type: 'range', min: 1800, max: 'maxT', step: 300, unit: 's', fmt: 'clock', desc: '本次推演覆盖的时间跨度。拖动滑杆或直接输入秒数。' },
    stageSeconds: { sec: 'control', label: '阶段时长', type: 'range', min: 300, max: 1800, step: 60, unit: 's', fmt: 'mmss', desc: '分阶段统计与阶段 KPI 的时间粒度。' },
    traceFrom: { sec: 'control', label: '轨迹窗口起点', type: 'range', min: 0, max: 'maxT', step: 60, unit: 's', fmt: 'mmss', desc: '站台微观轨迹分析的开始时刻。' },
    traceTo: { sec: 'control', label: '轨迹窗口终点', type: 'range', min: 60, max: 'maxT', step: 60, unit: 's', fmt: 'mmss', desc: '站台微观轨迹分析的结束时刻。' },
    granularity: { sec: 'control', label: '时间粒度', type: 'select', options: ['1'], unit: 's', desc: '推演时间步长。' },

    /* 线路与交路 */
    stationCount: { sec: 'line', label: '车站数量', type: 'range', min: 2, max: 64, step: 1, unit: '站', desc: '线路车站数，改动后线路图与站序即时重排。' },
    headwayS: { sec: 'line', label: '发车间隔', type: 'range', min: 60, max: 600, step: 10, unit: 's', fmt: 'mmss', desc: '平峰发车间隔；间隔越短发车越密。' },
    routing: { sec: 'line', label: '交路模式', type: 'select', options: ['全程', '小交路'], values: ['full', 'short'], desc: '选择全程运营或小交路运营。' },
    shortTurnFrom: { sec: 'line', label: '小交路起点', type: 'range', min: 1, max: 'n-1', step: 1, unit: '站', desc: '小交路折返站。' },
    shortTurnTo: { sec: 'line', label: '小交路终点', type: 'range', min: 2, max: 'n', step: 1, unit: '站', desc: '小交路另一端折返站。' },
    crossLine: { sec: 'line', label: '跨线运行', type: 'bool', desc: '开启后列车可跨线衔接运营。' },
    headwayPlan: { sec: 'line', label: '分时发车计划', type: 'text', desc: '例如 0:200,3600:150，表示 0 秒起 200 秒间隔、3600 秒起 150 秒间隔。' },
    lineId: { sec: 'line', label: '线路', type: 'select', options: ['单线（站数可配 2..64）'], desc: '当前运营线路。' },

    /* 快慢车 */
    expressRatio: { sec: 'express', label: '快车比例', type: 'range', min: 0, max: 50, step: 5, unit: '%', desc: '快车在全部班次中的占比。' },
    expressStops: { sec: 'express', label: '停站模式', type: 'select', options: ['大站快车', '交错停站', '站站停'], desc: '快车的停站组织方式。' },

    /* 编组与折返 */
    formation: { sec: 'formation', label: '列车定员', type: 'range', min: 300, max: 3000, step: 150, unit: '人', desc: '一列车的额定载客人数，按 150 人/辆换算编组。' },
    turnback: { sec: 'formation', label: '折返作业', type: 'bool', desc: '开启后列车在端站进入折返线换端续跑。' },
    turnbackTime: { sec: 'formation', label: '折返耗时', type: 'range', min: 60, max: 600, step: 30, unit: 's', fmt: 'mmss', desc: '端站折返作业占用时长。' },
    turnbackTracks: { sec: 'formation', label: '每端折返线', type: 'range', min: 1, max: 6, step: 1, unit: '条', desc: '线路两端的折返线数量。' },
    turnbackFile: { sec: 'formation', label: '折返配置', type: 'text', desc: '可选：折返配置文件名或说明。' },

    /* 扰动与异常 */
    deviation: { sec: 'disturb', label: '到发扰动', type: 'range', min: 0, max: 120, step: 5, unit: 's', desc: '到发时刻的随机偏移幅度。' },
    sectionCapacityDrop: { sec: 'disturb', label: '区间能力削减', type: 'range', min: 0, max: 50, step: 5, unit: '%', desc: '区间通过能力的下降比例。' },
    interruption: { sec: 'disturb', label: '行车中断', type: 'bool', desc: '在指定时刻让指定车次退出运营。' },
    interruptionTime: { sec: 'disturb', label: '中断时刻', type: 'range', min: 0, max: 'maxT', step: 60, unit: 's', fmt: 'mmss', desc: '行车中断注入时刻。' },
    interruptionTrainId: { sec: 'disturb', label: '中断车次', type: 'train', desc: '被中断运营的车次。' },
    skipAndEvacuate: { sec: 'disturb', label: '跳站 / 疏散', type: 'bool', desc: '注入一次跳站或紧急疏散事件。' },
    skipKind: { sec: 'disturb', label: '事件类型', type: 'select', options: ['跳站', '紧急疏散'], values: ['skip', 'evacuate'], desc: '扰动事件的类型。' },
    skipTime: { sec: 'disturb', label: '事件时刻', type: 'range', min: 0, max: 'maxT', step: 60, unit: 's', fmt: 'mmss', desc: '跳站或疏散事件的注入时刻。' },
    skipTrainId: { sec: 'disturb', label: '事件车次', type: 'train', desc: '执行跳站或疏散的车次。' },
    skipStation: { sec: 'disturb', label: '跳站车站', type: 'station', desc: '被跳过的车站。' },
    arrivalDist: { sec: 'disturb', label: '到达分布', type: 'select', options: ['平峰', '早高峰', '晚高峰', '双峰', '线性增长'], desc: '客流到达的时间分布形态。' },
    demandMode: { sec: 'disturb', label: '客流来源', type: 'select', options: ['读取计划表 CSV（现有）', '随机生成（非齐次泊松）'], desc: '客流的生成方式。' },
    walkJitter: { sec: 'disturb', label: '走行差异幅度 J', type: 'range', min: 0, max: 0.6, step: 0.05, decimals: 2, desc: '个体期望速率的差异幅度，0 表示人人同速。' },
    walkSeed: { sec: 'disturb', label: '走行抽样种子', type: 'range', min: 0, max: 20, step: 1, unit: '', desc: '改变个体速度排序的随机种子。' },
    walkSlowRatio: { sec: 'disturb', label: '慢速乘客比例', type: 'range', min: 0, max: 1, step: 0.05, decimals: 2, desc: '慢速乘客在客流中的比例。' },
    walkSlowFactor: { sec: 'disturb', label: '慢速速度系数', type: 'range', min: 0.3, max: 1, step: 0.05, decimals: 2, desc: '慢速乘客的速度折减系数。' },
    entranceWalkSec: { sec: 'disturb', label: '出入口走行时间', type: 'range', min: 0, max: 300, step: 10, unit: 's', desc: '从出入口到站台的基准走行时间。' },
    entranceWalkSpreadSec: { sec: 'disturb', label: '出入口递增', type: 'range', min: 0, max: 60, step: 5, unit: 's', desc: '每个出入口的递增走行时间。' },
    walkTimeJitter: { sec: 'disturb', label: '走行时长扰动', type: 'range', min: 0, max: 0.5, step: 0.05, decimals: 2, desc: '走行时长的连续异质性幅度。' },
    boardingChoice: { sec: 'disturb', label: '上车选择', type: 'select', options: ['距离+排队代价择优（引擎内建）'], desc: '乘客选择车门的规则。' },
    walkDist: { sec: 'disturb', label: '走行速度分布', type: 'info', info: '由走行差异幅度 J、抽样种子与慢速比例共同决定。', desc: '走行速度分布说明。' },

    /* 冲突疏解 */
    conflictCheck: { sec: 'resolve', label: '冲突识别', type: 'bool', desc: '在推演结果上执行约束校核。' },
    autoResolve: { sec: 'resolve', label: '自动疏解', type: 'bool', desc: '出现约束冲突时自动生成疏解方案。' }
  };

  /* 各模块在参数橱窗中的完整参数序列（含界面专用控制键） */
  var SECTION_PARAMS = {
    control: ['simSeconds', 'stageSeconds', 'traceFrom', 'traceTo', 'granularity'],
    line: ['stationCount', 'headwayS', 'routing', 'shortTurnFrom', 'shortTurnTo', 'crossLine', 'headwayPlan', 'lineId'],
    express: ['expressRatio', 'expressStops'],
    formation: ['formation', 'turnback', 'turnbackTime', 'turnbackTracks', 'turnbackFile'],
    disturb: ['deviation', 'sectionCapacityDrop', 'arrivalDist', 'demandMode',
      'interruption', 'interruptionTime', 'interruptionTrainId',
      'skipAndEvacuate', 'skipKind', 'skipTime', 'skipTrainId', 'skipStation',
      'walkJitter', 'walkSeed', 'walkSlowRatio', 'walkSlowFactor',
      'entranceWalkSec', 'entranceWalkSpreadSec', 'walkTimeJitter', 'boardingChoice', 'walkDist'],
    resolve: ['conflictCheck', 'autoResolve']
  };

  /* 控制图卡片上直接露出的主控制项 */
  var PRIMARY = {
    control: ['simSeconds', 'stageSeconds'],
    line: ['stationCount', 'headwayS'],
    express: ['expressRatio'],
    formation: ['formation', 'turnback'],
    disturb: ['deviation', 'sectionCapacityDrop'],
    resolve: ['conflictCheck', 'autoResolve']
  };

  var BASE_CACHE = null, BASE_CACHE_KEY = '';

  function baseMetrics() {
    var key = S.generatedAt + '|' + S.maxT + '|' + (S.ds && S.ds.config && S.ds.config.train ? JSON.stringify(S.ds.config.train) : '');
    if (BASE_CACHE && BASE_CACHE_KEY === key) return BASE_CACHE;
    var trainCfg = (S.ds && S.ds.config && S.ds.config.train) || {};
    var stats = S.stats || {};
    var passengers = +stats.totalPassengers || 0;
    var departed = +stats.totalDeparted || 0;
    var capacity = +trainCfg.capacity || 600;
    var base = {
      simSeconds: +S.maxT || 14500,
      headway: +trainCfg.headwayS || 200,
      capacity: capacity,
      trainCount: +stats.trainCount || (S.trains ? S.trains.length : 0),
      passengers: passengers,
      departed: departed,
      abandoned: +stats.totalAbandoned || 0,
      wait: +stats.averageWaitTime || 0,
      travel: +stats.averageTravelTime || 0,
      peak: +stats.peakOnboard || 0,
      completion: passengers ? departed / passengers : 0
    };
    base.peakLoad = capacity ? base.peak / capacity * 100 : 0;
    BASE_CACHE = base;
    BASE_CACHE_KEY = key;
    return base;
  }

  function firstTrainId() {
    var list = (S.trains || []).slice().sort(function (a, b) { return a.trainID - b.trainID; });
    return list.length ? list[0].trainID : 1001;
  }

  function trainIds() {
    var ids = (S.trains || []).map(function (tr) { return tr.trainID; })
      .filter(function (id) { return id != null; });
    ids.sort(function (a, b) { return a - b; });
    return ids;
  }

  function stationNameOf(baseId) {
    var arr = (S.ds && S.ds.config && S.ds.config.line && S.ds.config.line.stations) || [];
    for (var i = 0; i < arr.length; i++) {
      if (+arr[i].id === +baseId) return arr[i].name || ('站 ' + baseId);
    }
    return '站 ' + String(baseId).padStart(2, '0');
  }

  function simMode() {
    if (S.simMode !== 'live' && S.simMode !== 'replay') {
      try { S.simMode = localStorage.getItem(MODE_STORAGE) === 'replay' ? 'replay' : 'live'; }
      catch (e) { S.simMode = 'live'; }
    }
    return S.simMode;
  }

  function defaultValues() {
    var base = baseMetrics();
    var profile = (S.engine && S.engine.profile) || {};
    var n = S.n || 20;
    return {
      simSeconds: base.simSeconds,
      stageSeconds: S.stageSec || 900,
      traceFrom: profile.traceFrom != null ? +profile.traceFrom : Math.min(300, Math.max(0, base.simSeconds - 60)),
      traceTo: profile.traceTo != null ? +profile.traceTo : Math.min(2400, base.simSeconds),
      granularity: '1',
      stationCount: n,
      lineId: '单线（站数可配 2..64）',
      routing: 'full',
      shortTurnFrom: 1,
      shortTurnTo: Math.min(8, n),
      crossLine: false,
      headwayS: base.headway,
      headwayPlan: '0:' + base.headway,
      expressRatio: 0,
      expressStops: '大站快车',
      formation: base.capacity,
      turnback: false,
      turnbackTime: 180,
      turnbackTracks: 2,
      turnbackFile: '',
      deviation: 0,
      sectionCapacityDrop: 0,
      interruption: false,
      interruptionTime: Math.round(base.simSeconds * 0.5),
      interruptionTrainId: firstTrainId(),
      skipAndEvacuate: false,
      skipKind: 'skip',
      skipTime: Math.round(base.simSeconds * 0.35),
      skipTrainId: firstTrainId(),
      skipStation: Math.min(12, n),
      arrivalDist: '平峰',
      demandMode: '读取计划表 CSV（现有）',
      walkDist: '标准',
      walkJitter: 0.3,
      walkSeed: 0,
      walkSlowRatio: 0,
      walkSlowFactor: 1,
      entranceWalkSec: 0,
      entranceWalkSpreadSec: 0,
      walkTimeJitter: 0,
      boardingChoice: '距离+排队代价择优（引擎内建）',
      conflictCheck: true,
      autoResolve: false
    };
  }

  function limitOf(m, which) {
    var v = m[which];
    if (v === 'maxT') return Math.max(60, +S.maxT || 14500);
    if (v === 'n') return Math.max(2, S.n || 20);
    if (v === 'n-1') return Math.max(2, (S.n || 20) - 1);
    return v;
  }

  function sanitize(key, value) {
    var m = META[key];
    if (!m) return value;
    if (m.type === 'bool') return value === true || value === 'true' || value === 1;
    if (m.type === 'range') {
      var n = Number(value);
      var min = limitOf(m, 'min'), max = limitOf(m, 'max');
      if (!isFinite(n)) n = min;
      if (n < min) n = min;
      if (n > max) n = max;
      if (m.decimals != null) {
        var f = Math.pow(10, m.decimals);
        n = Math.round(n * f) / f;
      }
      return n;
    }
    if (m.type === 'select') {
      if (m.values) return m.values.indexOf(value) >= 0 ? value : m.values[0];
      return m.options.indexOf(value) >= 0 ? value : m.options[0];
    }
    if (m.type === 'train' || m.type === 'station') {
      var num = Number(value);
      if (!isFinite(num)) return (defaultValues())[key];
      if (m.type === 'station') {
        num = Math.round(num);
        num = Math.max(1, Math.min(S.n || 20, num));
      }
      return num;
    }
    if (m.type === 'text') return String(value == null ? '' : value);
    return value;
  }

  function values() {
    if (!S.scenarioDraft || S.scenarioDraft.__v !== 2) {
      var base = defaultValues();
      try {
        var raw = JSON.parse(localStorage.getItem(STORAGE) || 'null');
        if (raw && raw.values) {
          Object.keys(base).forEach(function (k) {
            if (raw.values[k] !== undefined) base[k] = sanitize(k, raw.values[k]);
          });
        }
      } catch (e) {}
      S.scenarioDraft = { __v: 2, values: base };
    }
    return S.scenarioDraft.values;
  }

  function value(key) { return values()[key]; }

  var saveTimer = 0;
  function saveDraft() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(function () {
      try { localStorage.setItem(STORAGE, JSON.stringify(S.scenarioDraft)); } catch (e) {}
    }, 260);
  }

  function normalizeDependents(key) {
    var d = values();
    if (key === 'stationCount') {
      var n = Math.max(2, Math.round(+d.stationCount || 2));
      if (+d.shortTurnTo > n) d.shortTurnTo = n;
      if (+d.shortTurnFrom > n - 1) d.shortTurnFrom = Math.max(1, n - 1);
      if (+d.shortTurnFrom < 1) d.shortTurnFrom = 1;
      if (+d.shortTurnTo <= +d.shortTurnFrom) d.shortTurnTo = Math.min(n, +d.shortTurnFrom + 1);
      if (+d.skipStation > n) d.skipStation = n;
    }
    if (key === 'traceFrom' && +d.traceFrom > +d.traceTo - 60) d.traceTo = Math.min(limitOf(META.traceTo, 'max'), +d.traceFrom + 60);
    if (key === 'traceTo' && +d.traceTo < +d.traceFrom + 60) d.traceFrom = Math.max(0, +d.traceTo - 60);
    if (key === 'headwayS') {
      var def = defaultValues();
      if (String(d.headwayPlan) === String(def.headwayPlan)) d.headwayPlan = '0:' + Math.round(+d.headwayS);
    }
  }

  function setValue(key, val) {
    values()[key] = sanitize(key, val);
    normalizeDependents(key);
    saveDraft();
  }

  function sameValue(a, b) {
    if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) < 1e-9;
    if (typeof a === 'boolean' || typeof b === 'boolean') return !!a === !!b;
    return String(a) === String(b);
  }

  function changedKeys() {
    var d = values(), def = defaultValues(), out = [];
    Object.keys(def).forEach(function (k) {
      if (!sameValue(d[k], def[k])) out.push(k);
    });
    return out;
  }

  function fmtValue(m, v) {
    if (v === undefined || v === null || v === '') return '—';
    if (m.type === 'bool') return v ? '开启' : '关闭';
    if (m.type === 'select') {
      var idx = m.values ? m.values.indexOf(v) : m.options.indexOf(v);
      return (idx >= 0 ? m.options[idx] : String(v)) + (m.unit ? ' ' + m.unit : '');
    }
    if (m.type === 'info') return '';
    if (m.fmt === 'clock') return U.clock(+v);
    if (m.fmt === 'mmss') return U.mmss(+v);
    if (m.fmt === 'sec') return U.sec(+v);
    var out = m.decimals != null ? U.dec(+v, m.decimals) : String(v);
    return out + (m.unit ? ' ' + m.unit : '');
  }

  function routeLabel() {
    var base = baseMetrics();
    return (S.n || 20) + ' 站 · ' + U.int(base.trainCount) + ' 列 · ' + U.clock(base.simSeconds);
  }

  function visibilityKeys(section) {
    return (SECTION_PARAMS[section] || []).filter(function (k) {
      if (section === 'disturb') {
        if (k === 'interruptionTime' || k === 'interruptionTrainId') return !!value('interruption');
        if (k === 'skipKind' || k === 'skipTime' || k === 'skipTrainId' || k === 'skipStation') return !!value('skipAndEvacuate');
      }
      if (section === 'line') {
        if (k === 'shortTurnFrom' || k === 'shortTurnTo') return value('routing') === 'short';
      }
      return META[k] != null;
    });
  }

  /* ------------------------------------------------------------------ 投影模型 */
  function projection() {
    var base = baseMetrics();
    var d = values();
    var simSeconds = Math.max(60, +d.simSeconds || base.simSeconds);
    var horizon = simSeconds / Math.max(1, base.simSeconds);
    var headway = Math.max(30, +d.headwayS || base.headway);
    var freq = base.headway / headway;
    var capacity = Math.max(100, +d.formation || base.capacity);
    var cap = capacity / Math.max(1, base.capacity);
    var drop = 1 - Math.max(0, Math.min(90, +d.sectionCapacityDrop || 0)) / 100;
    var events = (d.interruption ? 1 : 0) + (d.skipAndEvacuate ? 1 : 0);
    var turnBoost = d.turnback ? 1.01 : 1;
    var effective = freq * drop * turnBoost * (1 - 0.008 * events);
    var trains = Math.max(0, Math.round(base.trainCount * horizon * effective));
    var capacityOffered = trains * capacity;
    var serviceRatio = effective * cap;
    var completion = base.completion + (serviceRatio - 1) * 0.045;
    completion -= Math.max(0, +d.deviation || 0) * 0.00015;
    completion -= events * 0.0015;
    if (d.autoResolve) completion += 0.002;
    completion = Math.max(0.7, Math.min(0.999, completion));
    var demand = base.passengers * horizon;
    var departed = Math.round(demand * completion);
    var wait = base.wait * (headway / base.headway);
    wait += Math.max(0, +d.deviation || 0) * 0.25;
    wait += Math.max(0, +d.sectionCapacityDrop || 0) * 0.4;
    wait += events * (d.turnback ? 6 : 12);
    if (d.autoResolve) wait *= 0.95;
    wait = Math.max(2, wait);
    var express = Math.max(0, Math.min(1, (+d.expressRatio || 0) / 100));
    var travel = base.travel * (1 - (d.expressStops === '站站停' ? 0 : express * 0.42));
    travel += Math.max(0, +d.deviation || 0) * 0.5;
    travel += Math.max(0, +d.sectionCapacityDrop || 0) * 2;
    travel += events * 20;
    if (d.autoResolve) travel *= 0.985;
    travel = Math.max(60, travel);
    var peakPeople = base.peak * Math.min(1, base.headway / headway);
    var peakLoad = capacity ? peakPeople / capacity * 100 : 0;
    peakLoad *= 1 + events * 0.02 + Math.max(0, +d.sectionCapacityDrop || 0) / 200;
    peakLoad = Math.max(0, Math.min(200, peakLoad));
    return {
      horizon: horizon, trains: trains, capacityOffered: capacityOffered,
      completion: completion, departed: departed, wait: wait, travel: travel,
      peakLoad: peakLoad, demand: demand, base: base
    };
  }

  function deltaPct(value, base) {
    if (!isFinite(value) || !isFinite(base)) return null;
    if (base === 0) return value === 0 ? 0 : null;
    var d = (value - base) / Math.abs(base) * 100;
    return Math.abs(d) < 0.05 ? 0 : d;
  }

  function kpiRows(mode) {
    var p = projection();
    var base = p.base;
    var rows = [
      { id: 'wait', label: '平均候车', unit: 's', value: p.wait, base: base.wait, better: 'low', fmt: function (v) { return U.dec(v, 1); } },
      { id: 'capacity', label: '运输能力', unit: '万客位', value: p.capacityOffered / 10000, base: base.trainCount * base.capacity / 10000, better: 'high', fmt: function (v) { return U.dec(v, 2); } },
      { id: 'peak', label: '峰值满载率', unit: '%', value: p.peakLoad, base: base.peakLoad, better: 'low', fmt: function (v) { return U.dec(v, 0); } },
      { id: 'travel', label: '平均行程', unit: 'min', value: p.travel / 60, base: base.travel / 60, better: 'low', fmt: function (v) { return U.dec(v, 1); } },
      { id: 'departed', label: '完成出站', unit: '人', value: p.departed, base: base.departed, better: 'high', fmt: function (v) { return U.int(v); } }
    ];
    return rows.map(function (r) {
      var live = mode === 'live';
      var shown = live ? r.value : r.base;
      var delta = live ? deltaPct(r.value, r.base) : null;
      var good = delta == null ? null : (r.better === 'high' ? delta >= 0 : delta <= 0);
      var ratio = r.base ? Math.min(120, Math.max(0, shown / r.base * 100)) : (shown ? 100 : 0);
      return {
        label: r.label, unit: r.unit, shown: r.fmt(shown), base: r.fmt(r.base),
        delta: delta, good: good, ratio: ratio, live: live
      };
    });
  }

  /* ------------------------------------------------------------------ 页面骨架 */
  function shellHTML(mode) {
    return '' +
      '<div class="sd-deck" id="sdDeck">' +
        '<header class="sd-head">' +
          '<div class="sd-head-main">' +
            '<span class="sd-kicker">SCENARIO DECK</span>' +
            '<div class="sd-title-row"><h1>场景推演台</h1><span class="sd-route" id="sdRouteLabel">—</span></div>' +
          '</div>' +
          '<div class="sd-head-mid">' +
            '<div class="sd-mode" role="tablist" aria-label="推演模式">' +
              '<button type="button" data-sd-mode="live" class="' + (mode === 'live' ? 'on' : '') + '">推演</button>' +
              '<button type="button" data-sd-mode="replay" class="' + (mode === 'replay' ? 'on' : '') + '">回放</button>' +
            '</div>' +
            '<span class="sd-live" id="sdLive"><i></i><span>推演就绪</span></span>' +
          '</div>' +
          '<div class="sd-head-actions">' +
            '<button type="button" class="sd-btn ghost" id="sdReset" title="恢复全部参数到当前数据集基线">恢复基线</button>' +
            '<button type="button" class="sd-btn ghost" id="sdDiffBtn" title="查看与基线的参数差异">差异 <em id="sdDiffCount">0</em></button>' +
            '<button type="button" class="sd-btn ghost" id="sdImportBtn" title="从 JSON 导入场景">导入</button>' +
            '<button type="button" class="sd-btn ghost" id="sdExportBtn" title="导出当前场景 JSON">导出</button>' +
            '<button type="button" class="sd-btn primary solid" id="sdRun" title="开始或暂停推演">' + OR.icon('play') + '<span>开始推演</span></button>' +
          '</div>' +
        '</header>' +
        '<div class="sd-body">' +
          '<section class="sd-main">' +
            '<div class="sd-stage-card">' +
              '<div class="sd-panel-head">' +
                '<div class="sd-panel-title"><h2>线路推演图</h2><span class="sd-sub">LINE &amp; SERVICE</span></div>' +
                '<div class="sd-stage-meta">' +
                  '<span class="sd-legend"><i class="u"></i>上行 <i class="d"></i>下行 <i class="e"></i>快车</span>' +
                  '<span class="sd-stage-time" id="sdStageTime">—</span>' +
                '</div>' +
              '</div>' +
              '<div class="sd-stage" id="sdStage"><div class="sd-empty">载入线路…</div></div>' +
              '<div class="sd-stage-foot">' +
                '<span class="sd-caption" id="sdStageCaption">—</span>' +
                '<span class="sd-pills"><i class="sd-pill" id="sdCadenceLabel">—</i><i class="sd-pill" id="sdHorizonLabel">—</i></span>' +
              '</div>' +
              '<div class="sd-selchip" id="sdSelChip" hidden></div>' +
            '</div>' +
            '<div class="sd-kpis" id="sdKpis"></div>' +
          '</section>' +
          '<aside class="sd-board">' +
            '<div class="sd-board-head">' +
              '<div><h2>场景合成</h2><span class="sd-sub">6 个控制面 · 33 项参数</span></div>' +
              '<span class="sd-board-stat" id="sdBoardStat">0 项变更</span>' +
            '</div>' +
            '<div class="sd-mods" id="sdMods"></div>' +
            '<div class="sd-board-foot">' +
              '<span>拖动滑杆实时预览 · 数字可精确输入</span>' +
              '<button type="button" class="sd-link" data-sd-open="diff">查看变更</button>' +
            '</div>' +
          '</aside>' +
        '</div>' +
        '<div class="sd-window-mask" id="sdWindowMask">' +
          '<section class="sd-window" id="sdWindow" role="dialog" aria-modal="true" aria-label="参数橱窗"></section>' +
        '</div>' +
        '<input type="file" id="sdFile" accept="application/json" hidden>' +
      '</div>';
  }

  function switchHTML(key, checked) {
    return '<label class="sd-switch"><input type="checkbox" data-sd-key="' + U.esc(key) + '" data-sd-ctl="bool"' +
      (checked ? ' checked' : '') + ' aria-label="' + U.esc((META[key] || {}).label || key) + '"><span></span></label>';
  }

  function rangeField(key, compact) {
    var m = META[key], v = value(key);
    var min = limitOf(m, 'min'), max = limitOf(m, 'max'), step = m.step == null ? 1 : m.step;
    var pct = max > min ? ((+v - min) / (max - min) * 100) : 0;
    pct = Math.max(0, Math.min(100, pct));
    return '<div class="sd-ctrl' + (compact ? ' compact' : '') + '">' +
      '<input type="range" class="sd-range" min="' + min + '" max="' + max + '" step="' + step +
        '" value="' + U.esc(String(v)) + '" data-sd-key="' + U.esc(key) + '" data-sd-ctl="range" style="--p:' + pct.toFixed(1) + '%" aria-label="' + U.esc(m.label) + '">' +
      '<input type="number" class="sd-num" min="' + min + '" max="' + max + '" step="' + step +
        '" value="' + U.esc(String(v)) + '" data-sd-key="' + U.esc(key) + '" data-sd-ctl="num" aria-label="' + U.esc(m.label) + ' 数值">' +
      (m.unit ? '<span class="sd-unit">' + U.esc(m.unit) + '</span>' : '') +
    '</div>';
  }

  function selectHTML(key) {
    var m = META[key], v = value(key), opts = [];
    if (m.type === 'train') {
      trainIds().forEach(function (id) { opts.push({ v: id, label: '#' + id }); });
    } else if (m.type === 'station') {
      var nNow = Math.max(2, Math.min(64, Math.round(+value('stationCount') || S.n || 20)));
      for (var i = 1; i <= nNow; i++) opts.push({ v: i, label: String(i).padStart(2, '0') + ' · ' + displayName(nNow, i) });
    } else {
      (m.options || []).forEach(function (o, idx) { opts.push({ v: m.values ? m.values[idx] : o, label: o }); });
    }
    return '<select class="sd-select" data-sd-key="' + U.esc(key) + '" data-sd-ctl="select" aria-label="' + U.esc(m.label) + '">' +
      opts.map(function (o) {
        return '<option value="' + U.esc(String(o.v)) + '"' + (String(o.v) === String(v) ? ' selected' : '') + '>' + U.esc(o.label) + '</option>';
      }).join('') + '</select>';
  }

  function enumHTML(key) {
    var m = META[key], v = value(key);
    return '<div class="sd-enum" role="group" aria-label="' + U.esc(m.label) + '">' +
      m.options.map(function (o, idx) {
        var ov = m.values ? m.values[idx] : o;
        return '<button type="button" class="' + (String(ov) === String(v) ? 'on' : '') + '" data-sd-set="' + U.esc(key) + '" data-sd-value="' + U.esc(String(ov)) + '">' + U.esc(o) + '</button>';
      }).join('') + '</div>';
  }

  function miniRow(key) {
    var m = META[key];
    if (!m) return '';
    var v = value(key);
    if (m.type === 'bool') {
      return '<div class="sd-mini sd-mini-bool" data-sd-row="' + U.esc(key) + '">' +
        '<span class="sd-mini-label">' + U.esc(m.label) + '</span>' + switchHTML(key, v) + '</div>';
    }
    return '<div class="sd-mini" data-sd-row="' + U.esc(key) + '">' +
      '<div class="sd-mini-top"><span class="sd-mini-label">' + U.esc(m.label) + '</span>' +
        '<span class="sd-val" data-sd-display="' + U.esc(key) + '">' + U.esc(fmtValue(m, v)) + '</span></div>' +
      rangeField(key, true) + '</div>';
  }

  function paramRow(key) {
    var m = META[key];
    if (!m) return '';
    var v = value(key);
    var top = '<div class="sd-param-top">' +
      '<span class="sd-label" data-tip="' + U.esc(m.desc || '') + '">' + U.esc(m.label) + '</span>' +
      '<span class="sd-val" data-sd-display="' + U.esc(key) + '">' + U.esc(fmtValue(m, v)) + '</span></div>';
    if (m.type === 'bool') {
      return '<div class="sd-param sd-param-bool" data-sd-row="' + U.esc(key) + '">' +
        '<div class="sd-param-top"><span class="sd-label" data-tip="' + U.esc(m.desc || '') + '">' + U.esc(m.label) + '</span>' +
        '<span class="sd-inline-right"><span class="sd-val" data-sd-display="' + U.esc(key) + '">' + U.esc(fmtValue(m, v)) + '</span>' + switchHTML(key, v) + '</span></div></div>';
    }
    if (m.type === 'range') {
      return '<div class="sd-param" data-sd-row="' + U.esc(key) + '">' + top + rangeField(key, false) + '</div>';
    }
    if (m.type === 'select') {
      if (m.options && m.options.length === 1) {
        return '<div class="sd-param sd-param-single" data-sd-row="' + U.esc(key) + '">' + top + '</div>';
      }
      var body = m.options && m.options.length > 3 ? selectHTML(key) : enumHTML(key);
      return '<div class="sd-param" data-sd-row="' + U.esc(key) + '">' + top + '<div class="sd-ctrl">' + body + '</div></div>';
    }
    if (m.type === 'text') {
      return '<div class="sd-param sd-param-wide" data-sd-row="' + U.esc(key) + '">' + top +
        '<div class="sd-ctrl"><input class="sd-text" type="text" value="' + U.esc(String(v == null ? '' : v)) +
        '" data-sd-key="' + U.esc(key) + '" data-sd-ctl="text" aria-label="' + U.esc(m.label) + '"></div></div>';
    }
    if (m.type === 'train' || m.type === 'station') {
      return '<div class="sd-param" data-sd-row="' + U.esc(key) + '">' + top + '<div class="sd-ctrl">' + selectHTML(key) + '</div></div>';
    }
    if (m.type === 'info') {
      return '<div class="sd-param sd-param-info" data-sd-row="' + U.esc(key) + '">' + top +
        '<p class="sd-info">' + U.esc(m.info || m.desc || '') + '</p></div>';
    }
    return '';
  }

  /* ------------------------------------------------------------------ 控制图 / 指标 / 摘要 */
  function sectionSummary(section) {
    var d = values();
    if (section === 'control') {
      return U.mmss(+d.stageSeconds || 0) + ' 阶段 · 轨迹 ' + U.mmss(Math.min(+d.traceFrom, +d.traceTo)) + '–' + U.mmss(Math.max(+d.traceFrom, +d.traceTo));
    }
    if (section === 'line') {
      var routing = d.routing === 'short' ? ('小交路 ' + d.shortTurnFrom + '→' + d.shortTurnTo) : '全程';
      return routing + ' · 跨线 ' + (d.crossLine ? '开' : '关');
    }
    if (section === 'express') {
      return (d.expressRatio ? '快车 ' + d.expressRatio + '%' : '无快车') + ' · ' + d.expressStops;
    }
    if (section === 'formation') {
      return Math.round((+d.formation || 0) / 150) + ' 辆 · 折返 ' + (d.turnback ? (d.turnbackTime + ' s') : '关');
    }
    if (section === 'disturb') {
      var events = (d.interruption ? 1 : 0) + (d.skipAndEvacuate ? 1 : 0);
      return '扰动 ' + events + ' 起 · 到达 ' + d.arrivalDist;
    }
    if (section === 'resolve') {
      var items = (S.conflicts && S.conflicts.items) || [];
      return '约束 ' + items.length + ' 条 · 自动疏解 ' + (d.autoResolve ? '开' : '关');
    }
    return '';
  }

  function syncBoard(root) {
    if (!root) return;
    var changed = changedKeys();
    SECTIONS.forEach(function (sec) {
      var keys = SECTION_PARAMS[sec.id] || [];
      var cnt = keys.filter(function (k) { return changed.indexOf(k) >= 0; }).length;
      var badge = U.$('[data-sd-count="' + sec.id + '"]', root);
      if (badge) {
        badge.textContent = cnt ? String(cnt) : '0';
        badge.classList.toggle('has', cnt > 0);
      }
      var sum = U.$('[data-sd-summary="' + sec.id + '"]', root);
      if (sum) sum.textContent = sectionSummary(sec.id);
    });
    var stat = U.$('#sdBoardStat', root);
    if (stat) stat.textContent = changed.length + ' 项变更';
    var diff = U.$('#sdDiffCount', root);
    if (diff) diff.textContent = String(changed.length);
    var route = U.$('#sdRouteLabel', root);
    if (route) route.textContent = routeLabel();
    U.$$('[data-sd-row]', root).forEach(function (row) {
      var k = row.getAttribute('data-sd-row');
      row.classList.toggle('changed', changed.indexOf(k) >= 0);
    });
    U.$$('[data-sd-mod]', root).forEach(function (mod) {
      var id = mod.getAttribute('data-sd-mod');
      var keys = SECTION_PARAMS[id] || [];
      mod.classList.toggle('dirty', keys.some(function (k) { return changed.indexOf(k) >= 0; }));
    });
  }

  function renderBoard(root) {
    var host = U.$('#sdMods', root);
    if (!host) return;
    host.innerHTML = SECTIONS.map(function (sec) {
      var prim = PRIMARY[sec.id] || [];
      return '<section class="sd-mod" data-sd-mod="' + sec.id + '" style="--mc:' + sec.color + '">' +
        '<div class="sd-mod-head">' +
          '<span class="sd-mod-ico">' + OR.icon(sec.icon) + '</span>' +
          '<h3>' + U.esc(sec.label) + '</h3>' +
          '<span class="sd-mod-count" data-sd-count="' + sec.id + '">0</span>' +
          '<button type="button" class="sd-icon-btn" data-sd-open="' + sec.id + '" title="打开' + U.esc(sec.label) + '参数橱窗" aria-label="打开' + U.esc(sec.label) + '参数橱窗">' + OR.icon('expand') + '</button>' +
        '</div>' +
        '<div class="sd-mod-body">' + prim.map(miniRow).join('') + '</div>' +
        '<div class="sd-mod-foot"><span class="sd-mod-sum" data-sd-summary="' + sec.id + '"></span>' +
          '<button type="button" class="sd-link" data-sd-open="' + sec.id + '">全部参数</button></div>' +
      '</section>';
    }).join('');
    syncBoard(root);
  }

  function renderKpis(root) {
    var host = U.$('#sdKpis', root);
    if (!host) return;
    var mode = simMode();
    var rows = kpiRows(mode);
    host.innerHTML = rows.map(function (r) {
      var delta = '';
      if (r.delta != null) {
        if (r.delta === 0) {
          delta = '<i class="sd-delta flat">0.0%</i>';
        } else {
          var arrow = r.delta > 0 ? '▲' : '▼';
          delta = '<i class="sd-delta ' + (r.good ? 'good' : 'bad') + '">' + arrow + ' ' + U.signed(r.delta, 1) + '%</i>';
        }
      }
      return '<div class="sd-kpi">' +
        '<div class="sd-kpi-head"><span>' + U.esc(r.label) + '</span><em>' + (r.live ? '推演投影' : '回放实测') + '</em></div>' +
        '<div class="sd-kpi-main"><b>' + U.esc(r.shown) + '</b><span>' + U.esc(r.unit) + '</span>' + delta + '</div>' +
        '<div class="sd-kpi-foot"><span>基线 ' + U.esc(r.base) + ' ' + U.esc(r.unit) + '</span>' +
          '<i class="sd-kpi-bar"><b style="width:' + r.ratio.toFixed(1) + '%"></b></i></div>' +
      '</div>';
    }).join('');
  }

  /* ------------------------------------------------------------------ 参数橱窗 */
  function windowHeader(kind) {
    var sec = SECTIONS.filter(function (x) { return x.id === kind; })[0];
    if (kind === 'diff') {
      return '<div class="sd-window-h" data-sd-drag>' +
        '<span class="sd-mod-ico" style="--mc:#ffc57a">' + OR.icon('compare') + '</span>' +
        '<div class="sd-window-title"><h2>场景差异</h2><span>与当前数据集的默认场景逐项对比</span></div>' +
        '<button type="button" class="sd-icon-btn" data-sd-close aria-label="关闭橱窗">' + OR.icon('close') + '</button></div>';
    }
    return '<div class="sd-window-h" data-sd-drag>' +
      '<span class="sd-mod-ico" style="--mc:' + (sec ? sec.color : '#6fe5ff') + '">' + OR.icon(sec ? sec.icon : 'params') + '</span>' +
      '<div class="sd-window-title"><h2>' + U.esc(sec ? sec.label : kind) + ' · 参数橱窗</h2><span>' +
        U.esc(sec ? sec.desc : '') + ' · 拖动滑杆或输入精确数值</span></div>' +
      '<button type="button" class="sd-icon-btn" data-sd-close aria-label="关闭橱窗">' + OR.icon('close') + '</button></div>';
  }

  function renderWindow(root, kind) {
    var win = U.$('#sdWindow', root);
    if (!win) return;
    win.style.transform = '';
    var secDef = SECTIONS.filter(function (x) { return x.id === kind; })[0];
    win.style.setProperty('--mc', kind === 'diff' ? '#ffc57a' : (secDef ? secDef.color : '#69e6ff'));
    if (kind === 'diff') {
      var changed = changedKeys();
      var def = defaultValues();
      var rows = changed.map(function (key) {
        var m = META[key] || { label: key, type: 'info' };
        return '<div class="sd-diff-row">' +
          '<span class="sd-diff-label">' + U.esc(m.label || key) + '</span>' +
          '<em>' + U.esc(fmtValue(m, def[key])) + '</em><i>→</i>' +
          '<b>' + U.esc(fmtValue(m, values()[key])) + '</b>' +
          '<button type="button" class="sd-link" data-sd-reset-key="' + U.esc(key) + '">还原</button>' +
        '</div>';
      }).join('');
      win.innerHTML = windowHeader('diff') +
        '<div class="sd-window-b sd-diff-b">' + (rows || '<div class="sd-window-empty"><b>当前场景与基线一致</b><span>所有参数都保持默认值。</span></div>') + '</div>' +
        '<div class="sd-window-f"><span id="sdWindowCount">已修改 ' + changed.length + ' 项</span><div>' +
          (changed.length ? '<button type="button" class="sd-btn ghost" data-sd-reset-all>全部还原</button>' : '') +
          '<button type="button" class="sd-btn" data-sd-close>关闭</button></div></div>';
      U.attachTips(win);
      return;
    }
    var keys = visibilityKeys(kind);
    var changedForSec = changedKeys().filter(function (k) { return META[k] && META[k].sec === kind; }).length;
    win.innerHTML = windowHeader(kind) +
      '<div class="sd-window-b' + (keys.length > 12 ? ' dense' : '') + '">' + keys.map(paramRow).join('') + '</div>' +
      '<div class="sd-window-f"><span id="sdWindowCount">本组已修改 ' + changedForSec + ' 项</span><div>' +
        '<button type="button" class="sd-btn ghost" data-sd-reset-section="' + kind + '">恢复本组</button>' +
        '<button type="button" class="sd-btn" data-sd-close>完成</button></div></div>';
    U.attachTips(win);
  }

  function openWindow(kind) {
    var mask = U.$('#sdWindowMask'), win = U.$('#sdWindow');
    if (!mask || !win) return;
    S.scenarioWindow = kind;
    renderWindow(U.$('#sdDeck'), kind);
    mask.classList.add('open');
    mask.setAttribute('aria-hidden', 'false');
    UI.windowBuiltFor = kind;
  }

  function closeWindow() {
    var mask = U.$('#sdWindowMask'), win = U.$('#sdWindow');
    S.scenarioWindow = null;
    if (mask) {
      mask.classList.remove('open');
      mask.setAttribute('aria-hidden', 'true');
    }
    if (win) {
      win.innerHTML = '';
      win.style.transform = '';
    }
    UI.windowBuiltFor = null;
  }

  /* ------------------------------------------------------------------ 控件同步 / 刷新 */
  function paintRange(el) {
    var min = +el.min, max = +el.max, v = +el.value;
    var pct = max > min ? (v - min) / (max - min) * 100 : 0;
    el.style.setProperty('--p', Math.max(0, Math.min(100, pct)).toFixed(1) + '%');
  }

  function syncControls(key, exceptEl) {
    var root = UI.root;
    if (!root) return;
    var m = META[key];
    if (!m) return;
    var v = value(key);
    U.$$('[data-sd-key="' + key + '"]', root).forEach(function (el) {
      if (el === exceptEl) return;
      var ctl = el.getAttribute('data-sd-ctl');
      if (ctl === 'range' || ctl === 'num') {
        var iv = String(v);
        if (String(el.value) !== iv) el.value = iv;
        if (ctl === 'range') paintRange(el);
      } else if (ctl === 'bool') {
        el.checked = !!v;
      } else if (ctl === 'select') {
        if (String(el.value) !== String(v)) el.value = String(v);
      } else if (ctl === 'text') {
        if (String(el.value) !== String(v == null ? '' : v)) el.value = String(v == null ? '' : v);
      }
    });
    U.$$('[data-sd-set="' + key + '"]', root).forEach(function (btn) {
      btn.classList.toggle('on', String(btn.getAttribute('data-sd-value')) === String(v));
    });
    U.$$('[data-sd-display="' + key + '"]', root).forEach(function (node) {
      node.textContent = fmtValue(m, v);
    });
  }

  function syncAllControls(exceptEl) {
    Object.keys(META).forEach(function (key) { syncControls(key, exceptEl); });
  }

  function updateWindowCount(root) {
    var el = U.$('#sdWindowCount', root);
    if (!el) return;
    if (S.scenarioWindow === 'diff') {
      el.textContent = '已修改 ' + changedKeys().length + ' 项';
    } else if (S.scenarioWindow) {
      var cnt = changedKeys().filter(function (k) { return META[k] && META[k].sec === S.scenarioWindow; }).length;
      el.textContent = '本组已修改 ' + cnt + ' 项';
    }
  }

  function updateCaption() {
    var root = UI.root;
    if (!root) return;
    var cap = U.$('#sdStageCaption', root);
    if (cap) {
      cap.textContent = simMode() === 'live'
        ? '场景投影 · 调整滑杆实时重算指标与线路图'
        : '回放实测 · 修改参数后切换到推演查看投影';
    }
    var diff = U.$('#sdDiffCount', root);
    if (diff) diff.textContent = String(changedKeys().length);
  }

  /* ------------------------------------------------------------------ 线路推演图（D3） */
  var UI = {
    root: null, stage: null, svg: null, trainLayer: null, stationLayer: null,
    xScale: null, timeScale: null, n: 0, W: 0, H: 0, ml: 46, mr: 46,
    upY: 0, downY: 0, cadY: 0, builtSig: '', horizon: 0, headway: 0,
    trainList: [], selectedId: null, paintedT: null, paintedVersion: -1, paintedSel: null,
    version: 0, dead: false, scheduled: false, pendingEl: null, drag: null,
    resizeRo: null, keydown: null, lastChip: '', lastPlaying: null, lastMode: null,
    windowBuiltFor: null
  };

  function stageSig() {
    var d = values(), mode = simMode();
    var n = mode === 'live' ? Math.max(2, Math.min(64, Math.round(+d.stationCount || S.n || 20))) : (S.n || 20);
    var horizon = mode === 'live' ? Math.max(60, +d.simSeconds || S.maxT) : (S.maxT || 1);
    var tr = mode === 'live' ? [+d.traceFrom, +d.traceTo] : [0, 0];
    return [UI.W, UI.H, n, horizon, d.headwayS, tr.join(','), d.turnback ? 1 : 0, d.turnbackTime,
      d.interruption ? 1 : 0, d.interruptionTime, d.interruptionTrainId,
      d.skipAndEvacuate ? 1 : 0, d.skipKind, d.skipTime, d.skipTrainId, d.skipStation, mode].join('|');
  }

  function mappedStation(station, n, mode) {
    if (mode !== 'live' || n === S.n) return station;
    return 1 + (station - 1) * (n - 1) / Math.max(1, (S.n || 1) - 1);
  }

  function displayName(n, index) {
    if (n === S.n) return stationNameOf(index);
    if (n < S.n) {
      var baseId = Math.round(1 + (index - 1) * (S.n - 1) / Math.max(1, n - 1));
      return stationNameOf(baseId);
    }
    return index <= S.n ? stationNameOf(index) : ('新站 ' + String(index - S.n).padStart(2, '0'));
  }

  function baseStationFor(n, index) {
    if (n === S.n) return Math.min(S.n, index);
    return Math.max(1, Math.min(S.n, Math.round(1 + (index - 1) * (S.n - 1) / Math.max(1, n - 1))));
  }

  function stationStat(baseId) {
    return (S.stationStats || []).filter(function (x) { return +x.id === +baseId; })[0] || null;
  }

  function nearestCount(series, t) {
    if (!series || !series.length) return 0;
    var best = series[0];
    for (var i = 1; i < series.length; i++) {
      if (Math.abs(series[i].t - t) < Math.abs(best.t - t)) best = series[i];
    }
    return best.c;
  }

  var TREND_CACHE = null, TREND_KEY = '';
  function trendSeries() {
    var key = (S.generatedAt || '') + '|' + (S.maxT || 0) + '|' + ((S.trains || []).length);
    if (TREND_CACHE && TREND_KEY === key) return TREND_CACHE;
    var maxT = Math.max(60, S.maxT || 1);
    var step = Math.max(30, Math.ceil(maxT / 240));
    var times = [];
    for (var t = 0; t <= maxT; t += step) times.push(t);
    if (!times.length || times[times.length - 1] !== maxT) times.push(maxT);
    var intervals = [];
    (S.trains || []).forEach(function (tr) {
      var p = S.actualById && S.actualById[tr.trainID];
      if (!p || !p.stops || !p.stops.length) return;
      intervals.push([+p.stops[0].arrive || 0, +p.stops[p.stops.length - 1].depart || 0]);
    });
    var out = times.map(function (tt) {
      var c = 0;
      for (var i = 0; i < intervals.length; i++) {
        if (tt >= intervals[i][0] && tt <= intervals[i][1]) c++;
      }
      return { t: tt, c: c };
    });
    TREND_CACHE = out;
    TREND_KEY = key;
    return out;
  }

  function buildStage() {
    var host = UI.stage;
    if (!host || !d3) return;
    var W = host.clientWidth, H = host.clientHeight;
    if (W < 40 || H < 40) return;
    var mode = simMode(), d = values();
    var n = mode === 'live' ? Math.max(2, Math.min(64, Math.round(+d.stationCount || S.n || 20))) : (S.n || 20);
    var horizon = mode === 'live' ? Math.max(60, +d.simSeconds || S.maxT) : (S.maxT || 1);
    var traceFrom = mode === 'live' ? +d.traceFrom : 0;
    var traceTo = mode === 'live' ? +d.traceTo : 0;
    var headway = mode === 'live' ? Math.max(20, +d.headwayS || baseMetrics().headway) : baseMetrics().headway;
    var ml = W < 900 ? 38 : 48, mr = ml;
    var showTrend = H >= 340;
    var cadY = H - 30;
    var trendTop = showTrend ? H - 130 : 0;
    var trendBottom = showTrend ? H - 70 : 0;
    var trackTop = 30;
    var trackBottom = showTrend ? trendTop - 10 : H - 70;
    var upY = trackTop + Math.max(60, trackBottom - trackTop) * 0.56;
    var downY = upY + 18;
    var x = d3.scaleLinear().domain([1, n]).range([ml, W - mr]);
    var ts = d3.scaleLinear().domain([0, Math.max(60, S.maxT || 1)]).range([ml, W - mr]);
    UI.W = W; UI.H = H; UI.n = n; UI.ml = ml; UI.mr = mr; UI.upY = upY; UI.downY = downY;
    UI.cadY = cadY; UI.xScale = x; UI.timeScale = ts; UI.horizon = horizon; UI.headway = headway;
    UI.trendTop = trendTop; UI.trendBottom = trendBottom; UI.trendSeries = null; UI.trendYScale = null;

    host.innerHTML = '';
    var svg = d3.select(host).append('svg')
      .attr('class', 'sd-svg')
      .attr('width', W).attr('height', H)
      .attr('viewBox', '0 0 ' + W + ' ' + H)
      .attr('role', 'img')
      .attr('aria-label', '单线线路推演图，共 ' + n + ' 站');
    UI.svg = svg.node();

    /* 轨道 */
    var track = svg.append('g').attr('class', 'sd-tracks');
    track.append('line').attr('class', 'sd-track up').attr('x1', ml).attr('x2', W - mr).attr('y1', upY).attr('y2', upY);
    track.append('line').attr('class', 'sd-track down').attr('x1', ml).attr('x2', W - mr).attr('y1', downY).attr('y2', downY);
    track.append('line').attr('class', 'sd-track-glow up').attr('x1', ml).attr('x2', W - mr).attr('y1', upY).attr('y2', upY);
    track.append('line').attr('class', 'sd-track-glow down').attr('x1', ml).attr('x2', W - mr).attr('y1', downY).attr('y2', downY);

    /* 端站折返连接 */
    var turnback = mode === 'live' && !!d.turnback;
    var loopD = 'M ' + x(1) + ' ' + upY + ' C ' + (x(1) - 20) + ' ' + upY + ', ' + (x(1) - 20) + ' ' + downY + ', ' + x(1) + ' ' + downY +
      ' M ' + x(n) + ' ' + upY + ' C ' + (x(n) + 20) + ' ' + upY + ', ' + (x(n) + 20) + ' ' + downY + ', ' + x(n) + ' ' + downY;
    track.append('path').attr('class', 'sd-loop' + (turnback ? ' on' : '')).attr('d', loopD);
    track.append('text').attr('class', 'sd-track-label').attr('x', ml - 36).attr('y', upY + 3).text('上行');
    track.append('text').attr('class', 'sd-track-label').attr('x', ml - 36).attr('y', downY + 3).text('下行');

    /* 站点 */
    var stLayer = svg.append('g').attr('class', 'sd-stations');
    UI.stationLayer = stLayer.node();
    var stations = d3.range(1, n + 1).map(function (i) {
      var baseId = baseStationFor(n, i);
      var name = displayName(n, i);
      var st = stationStat(baseId);
      var peak = st ? +st.peak || 0 : 0;
      var pressure = S.maxPool ? Math.min(1, peak / S.maxPool) : 0;
      return { i: i, baseId: baseId, name: name, peak: peak, pressure: pressure, x: x(i) };
    });
    var st = stLayer.selectAll('g.sd-station').data(stations, function (d) { return d.i; }).enter()
      .append('g').attr('class', 'sd-station').attr('transform', function (d) { return 'translate(' + d.x + ',0)'; });
    st.append('line').attr('class', 'sd-stem').attr('x1', 0).attr('x2', 0).attr('y1', upY - 7).attr('y2', downY + 7);
    st.append('circle').attr('class', 'sd-st-dot up').attr('cx', 0).attr('cy', upY).attr('r', 3.4);
    st.append('circle').attr('class', 'sd-st-dot down').attr('cx', 0).attr('cy', downY).attr('r', 3.4);
    st.append('rect').attr('class', 'sd-pbar').attr('x', -1.6).attr('y', function (d2) { return upY - 16 - d2.pressure * 20; })
      .attr('width', 3.2).attr('height', function (d2) { return Math.max(2, d2.pressure * 20); }).attr('rx', 1.6);
    var showLabelEvery = n > 36 ? Math.ceil(n / 24) : 1;
    st.append('text').attr('class', 'sd-st-label')
      .attr('transform', 'translate(0,' + (downY + 26) + ') rotate(-52)')
      .attr('text-anchor', 'end')
      .attr('dy', '.35em')
      .text(function (d2) { return (d2.i === 1 || d2.i === n || (d2.i - 1) % showLabelEvery === 0) ? d2.name : ''; });
    var stationStep = n > 1 ? (W - ml - mr) / (n - 1) : 1;
    st.append('rect').attr('class', 'sd-st-hit').attr('x', function (d2) { return d2.i === 1 ? -10 : -stationStep / 2; })
      .attr('y', upY - 30).attr('width', function (d2) { return d2.i === 1 || d2.i === n ? 20 : stationStep; })
      .attr('height', downY - upY + 56);
    st.on('mousemove', function (event, d2) {
      var tr = d2;
      var line = stationStat(tr.baseId);
      OR.tip('<b>' + String(tr.baseId).padStart(2, '0') + ' · ' + U.esc(tr.name) + '</b>' +
        (line ? '<br/>在场峰值 ' + U.int(line.peak) + ' 人 · 累计到达 ' + U.int(line.arrivals) + ' 人' +
          '<br/>平均候车 ' + U.dec(line.avgWait, 1) + ' s' : '') +
        (tr.i < n ? '' : '<br/>端站 · 折返'), event.clientX, event.clientY);
    }).on('mouseleave', OR.tipHide)
      .on('click', function (event, d2) { OR.inspect('station', d2.baseId); });

    /* 在途列车趋势（时间轴背景带） */
    if (showTrend) {
      var series = trendSeries();
      var yMax = d3.max(series, function (v) { return v.c; }) || 1;
      var yScale = d3.scaleLinear().domain([0, yMax]).range([trendBottom, trendTop]);
      var tGroup = svg.append('g').attr('class', 'sd-trend');
      tGroup.append('text').attr('class', 'sd-trend-label').attr('x', ml).attr('y', trendTop - 6).text('在途列车');
      tGroup.append('text').attr('class', 'sd-trend-max').attr('x', W - mr).attr('y', trendTop - 6).attr('text-anchor', 'end').text('峰值 ' + yMax + ' 列');
      tGroup.append('line').attr('class', 'sd-trend-base').attr('x1', ml).attr('x2', W - mr).attr('y1', trendBottom).attr('y2', trendBottom);
      var area = d3.area().x(function (v) { return ts(v.t); }).y0(trendBottom).y1(function (v) { return yScale(v.c); }).curve(d3.curveMonotoneX);
      tGroup.append('path').datum(series).attr('class', 'sd-trend-area').attr('d', area);
      tGroup.append('rect').attr('class', 'sd-trend-hit')
        .attr('x', ml).attr('y', trendTop - 12).attr('width', W - ml - mr).attr('height', trendBottom - trendTop + 16)
        .on('mousemove', function (event) {
          var p = d3.pointer(event, svg.node());
          var tt = Math.max(0, Math.min(S.maxT || 1, ts.invert(p[0])));
          var c = nearestCount(series, tt);
          OR.tip('<b>T+' + U.clock(tt) + '</b><br/>在途列车 ' + c + ' 列', event.clientX, event.clientY);
        }).on('mouseleave', OR.tipHide)
        .on('click', function (event) {
          var p = d3.pointer(event, svg.node());
          OR.Time.seek(Math.max(0, Math.min(S.maxT || 1, ts.invert(p[0]))), { pause: true, sync: true });
        });
      UI.trendSeries = series;
      UI.trendYScale = yScale;
    }

    /* 时间节拍条 */
    var cad = svg.append('g').attr('class', 'sd-cadence');
    cad.append('line').attr('class', 'sd-cad-base').attr('x1', ml).attr('x2', W - mr).attr('y1', cadY).attr('y2', cadY);
    cad.append('text').attr('class', 'sd-cad-label').attr('x', ml).attr('y', cadY - 22).text('发车节拍');
    cad.append('text').attr('class', 'sd-cad-time').attr('x', ml).attr('y', cadY + 16).text('0:00');
    cad.append('text').attr('class', 'sd-cad-time').attr('x', W - mr).attr('y', cadY + 16).attr('text-anchor', 'end').text(U.clock(S.maxT || 0).slice(0, 5));

    if (mode === 'live' && traceTo > traceFrom) {
      var tx0 = ts(Math.max(0, Math.min(traceFrom, S.maxT))), tx1 = ts(Math.max(0, Math.min(traceTo, S.maxT)));
      cad.append('rect').attr('class', 'sd-trace-band')
        .attr('x', tx0).attr('y', cadY - 12).attr('width', Math.max(1, tx1 - tx0)).attr('height', 24).attr('rx', 3);
      if (tx1 - tx0 > 64) cad.append('text').attr('class', 'sd-band-label').attr('x', tx0 + 6).attr('y', cadY + 4).text('轨迹窗口');
    }
    if (mode === 'live' && horizon < (S.maxT || 1)) {
      var hx = ts(horizon);
      cad.append('line').attr('class', 'sd-horizon').attr('x1', hx).attr('x2', hx).attr('y1', cadY - 24).attr('y2', cadY + 10);
      cad.append('text').attr('class', 'sd-horizon-label').attr('x', hx - 4).attr('y', cadY - 28).attr('text-anchor', 'end').text('推演终点');
    }
    var tickCount = Math.ceil(horizon / headway);
    var stride = Math.max(1, Math.ceil(tickCount / 180));
    var ticks = [];
    for (var ti = 0; ti <= horizon; ti += headway * stride) ticks.push(ti);
    cad.selectAll('line.sd-cad-tick').data(ticks).enter().append('line').attr('class', 'sd-cad-tick')
      .attr('x1', function (d2) { return ts(d2); }).attr('x2', function (d2) { return ts(d2); })
      .attr('y1', cadY - 5).attr('y2', cadY + 5);

    var events = [];
    if (mode === 'live') {
      if (d.interruption) events.push({ t: +d.interruptionTime, label: '中断 #' + d.interruptionTrainId, color: '#ffc57a' });
      if (d.skipAndEvacuate) events.push({ t: +d.skipTime, label: (d.skipKind === 'evacuate' ? '疏散' : '跳站') + ' #' + d.skipTrainId, color: '#ff8098' });
    }
    cad.selectAll('line.sd-ev-pin').data(events).enter().append('line').attr('class', 'sd-ev-pin')
      .attr('x1', function (e2) { return ts(e2.t); }).attr('x2', function (e2) { return ts(e2.t); })
      .attr('y1', cadY - 18).attr('y2', cadY + 8)
      .attr('stroke', function (e2) { return e2.color; });
    cad.selectAll('circle.sd-ev-dot').data(events).enter().append('circle').attr('class', 'sd-ev-dot')
      .attr('cx', function (e2) { return ts(e2.t); }).attr('cy', cadY - 18).attr('r', 3.2)
      .attr('fill', function (e2) { return e2.color; });
    cad.selectAll('text.sd-ev-label').data(events).enter().append('text').attr('class', 'sd-ev-label')
      .attr('x', function (e2) { return ts(e2.t) + 5; }).attr('y', cadY - 24).attr('text-anchor', 'start')
      .text(function (e2) { return e2.label; });
    cad.selectAll('g.sd-ev').data(events).enter().append('rect').attr('class', 'sd-ev-hit')
      .attr('x', function (e2) { return ts(e2.t) - 16; }).attr('y', cadY - 34).attr('width', 32).attr('height', 46)
      .on('mousemove', function (event, e2) {
        OR.tip('<b>' + U.esc(e2.label) + '</b><br/>T+' + U.clock(e2.t), event.clientX, event.clientY);
      }).on('mouseleave', OR.tipHide);

    /* 时间光标 */
    var cursorY1 = showTrend ? trendTop - 8 : cadY - 28;
    UI.timeCursor = svg.append('line').attr('class', 'sd-time-cursor')
      .attr('x1', x(1)).attr('x2', x(1)).attr('y1', cursorY1).attr('y2', cadY + 8).attr('opacity', 0);
    UI.trendDot = showTrend ? svg.append('circle').attr('class', 'sd-trend-dot').attr('r', 3.2).attr('opacity', 0) : null;

    /* 列车层 */
    UI.trainLayer = svg.append('g').attr('class', 'sd-trains').node();
    UI.builtSig = stageSig();
    UI.paintedT = null;

    svg.on('click', function (event) {
      var target = event.target;
      if (!target || !target.closest || !target.closest('.sd-train, .sd-station, .sd-ev-hit, .sd-trend-hit')) {
        UI.selectedId = null;
        paintStage(S.t);
      }
    });
  }

  function buildStageIfNeeded() {
    if (!UI.stage) return;
    var host = UI.stage;
    var W = host.clientWidth, H = host.clientHeight;
    if (W < 40 || H < 40) return;
    if (UI.W !== W || UI.H !== H || UI.builtSig !== stageSig()) {
      buildStage();
    }
  }

  function selectTrain(id) {
    UI.selectedId = id == null ? null : +id;
    paintStage(S.t);
  }

  function selChipHTML(d, cap) {
    return '<span class="sd-selchip-k">TRAIN</span>' +
      '<b>#' + d.id + '</b>' +
      '<em>' + (d.dir === 1 ? '上行' : '下行') + '</em>' +
      '<span>' + U.esc(d.stateLabel) + ' · ' + U.esc(d.stationName) + '</span>' +
      '<span class="sd-selchip-load">' + U.int(d.load) + ' / ' + U.int(cap) + ' 人</span>' +
      '<button type="button" class="sd-link" data-sd-inspect="' + d.id + '">查看详情</button>';
  }

  function paintStage(t) {
    var svg = UI.svg, trainLayer = UI.trainLayer;
    if (!svg || !trainLayer || !UI.xScale) return;
    var mode = simMode(), d = values();
    var time = t == null ? S.t : +t;
    var base = baseMetrics();
    var n = UI.n;
    var cap = mode === 'live' ? Math.max(100, +d.formation || base.capacity) : base.capacity;
    var expressRatio = mode === 'live' ? Math.max(0, +d.expressRatio || 0) : 0;
    var expressStep = expressRatio > 0 ? Math.max(2, Math.round(100 / expressRatio)) : 0;
    var interruptionOn = mode === 'live' && !!d.interruption;
    var skipOn = mode === 'live' && !!d.skipAndEvacuate;
    var snap = OR.charts.ops.snapshot(time);
    var active = snap.active || [];
    var items = [];
    active.forEach(function (item) {
      var tr = item.train, pos = item.pos, route = item.route;
      if (!tr || !pos) return;
      var dir = route ? route.direction : (tr.direction || 1);
      var stPos = mappedStation(pos.station, n, mode);
      var interrupted = interruptionOn && +tr.trainID === +d.interruptionTrainId && time >= +d.interruptionTime;
      var skipped = skipOn && +tr.trainID === +d.skipTrainId && time >= +d.skipTime;
      var lf = cap ? (pos.load || 0) / cap : 0;
      var stateLabel = pos.state === 'run' ? '区间运行' : (pos.state === 'dwell' ? '停站' : (pos.state === 'turnback' ? '折返' : (pos.state === 'turnback-hold' ? '折返等待' : '运行')));
      var baseStation = Math.max(1, Math.min(S.n || 1, Math.round(pos.station)));
      items.push({
        id: tr.trainID, dir: dir, x: UI.xScale(stPos),
        y: dir === 1 ? UI.upY : UI.downY,
        state: pos.state, stateLabel: stateLabel,
        stationName: stationNameOf(baseStation),
        load: pos.load || 0, lf: lf,
        express: expressRatio > 0 && expressStep > 0 && (tr.trainID % expressStep === 0),
        skipped: skipped, interrupted: interrupted,
        cap: cap
      });
    });
    UI.trainList = items;

    var sel = d3.select(trainLayer).selectAll('g.sd-train').data(items, function (d2) { return d2.id; });
    var enter = sel.enter().append('g')
      .attr('class', 'sd-train')
      .attr('tabindex', '0')
      .attr('role', 'button');
    enter.append('circle').attr('class', 'sd-train-ring').attr('r', 10);
    enter.append('rect').attr('class', 'sd-train-body').attr('x', -15).attr('y', -5).attr('width', 30).attr('height', 10).attr('rx', 5);
    enter.append('rect').attr('class', 'sd-train-win').attr('x', -8).attr('y', -2).attr('width', 16).attr('height', 4).attr('rx', 2);
    enter.append('text').attr('class', 'sd-train-tag').attr('y', -10).attr('text-anchor', 'middle');
    enter.on('mousemove', function (event, d2) {
      OR.tip('<b>#' + d2.id + '</b> · ' + (d2.dir === 1 ? '上行' : '下行') +
        '<br/>' + U.esc(d2.stateLabel) + ' · ' + U.esc(d2.stationName) +
        '<br/>载客 ' + U.int(d2.load) + ' / ' + U.int(d2.cap) + '（' + U.dec((d2.lf || 0) * 100, 0) + '%）' +
        (d2.express ? '<br/><span class="r">快车</span>' : '') +
        (d2.interrupted ? '<br/><span class="r">中断</span>' : '') +
        (d2.skipped ? '<br/><span class="r">事件车次</span>' : ''), event.clientX, event.clientY);
    }).on('mouseleave', OR.tipHide)
      .on('click', function (event, d2) { event.stopPropagation(); selectTrain(d2.id); })
      .on('dblclick', function (event, d2) { event.stopPropagation(); OR.inspect('train', d2.id); })
      .on('keydown', function (event, d2) {
        if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); selectTrain(d2.id); }
      });
    var merged = enter.merge(sel);
    merged.attr('transform', function (d2) { return 'translate(' + d2.x.toFixed(2) + ',' + d2.y + ')'; })
      .classed('express', function (d2) { return !!d2.express; })
      .classed('interrupted', function (d2) { return !!d2.interrupted; })
      .classed('skipped', function (d2) { return !!d2.skipped; })
      .classed('dwell', function (d2) { return d2.state === 'dwell'; })
      .classed('turnback', function (d2) { return d2.state === 'turnback' || d2.state === 'turnback-hold'; })
      .classed('selected', function (d2) { return UI.selectedId != null && d2.id === UI.selectedId; });
    merged.select('.sd-train-body').attr('fill', function (d2) { return U.loadColor(d2.lf); });
    merged.select('.sd-train-tag').text(function (d2) { return d2.express ? '快' : ''; });
    sel.exit().remove();

    if (UI.timeCursor && UI.timeScale) {
      var cx = UI.timeScale(Math.max(0, Math.min(S.maxT || 1, time)));
      UI.timeCursor.attr('x1', cx).attr('x2', cx).attr('opacity', 0.7);
      if (UI.trendDot && UI.trendSeries && UI.trendYScale) {
        UI.trendDot.attr('cx', cx)
          .attr('cy', UI.trendYScale(nearestCount(UI.trendSeries, time)))
          .attr('opacity', 0.95);
      }
    }

    var timeEl = U.$('#sdStageTime', UI.root);
    if (timeEl) timeEl.textContent = 'T+' + U.clock(time) + ' · ' + active.length + ' 列在线 · ' + snap.dwell + ' 停站';
    var cadLabel = U.$('#sdCadenceLabel', UI.root);
    if (cadLabel) cadLabel.textContent = '发车间隔 ' + (mode === 'live' ? headwayText() : U.sec(base.headway));
    var horizonLabel = U.$('#sdHorizonLabel', UI.root);
    if (horizonLabel) horizonLabel.textContent = '推演至 ' + U.clock(mode === 'live' ? horizonValue() : (S.maxT || 0));

    /* 选中车次浮签 */
    var chip = U.$('#sdSelChip', UI.root);
    if (chip) {
      var chosen = items.filter(function (x) { return x.id === UI.selectedId; })[0];
      if (!chosen) {
        chip.hidden = true;
        UI.lastChip = '';
      } else {
        var html = selChipHTML(chosen, cap);
        if (html !== UI.lastChip) { chip.innerHTML = html; UI.lastChip = html; }
        chip.hidden = false;
      }
    }
    UI.paintedT = time;
    UI.paintedVersion = UI.version;
    UI.paintedSel = UI.selectedId;
  }

  function headwayText() {
    var d = values();
    return U.int(Math.max(20, +d.headwayS || baseMetrics().headway)) + ' s';
  }

  function horizonValue() {
    return Math.max(60, +values().simSeconds || S.maxT);
  }

  /* ------------------------------------------------------------------ 模式 / 播放 */
  function setMode(mode) {
    mode = mode === 'replay' ? 'replay' : 'live';
    if (simMode() === mode) return;
    S.simMode = mode;
    try { localStorage.setItem(MODE_STORAGE, mode); } catch (e) {}
    var root = UI.root;
    if (root) {
      U.$$('[data-sd-mode]', root).forEach(function (b) {
        b.classList.toggle('on', b.getAttribute('data-sd-mode') === mode);
      });
    }
    UI.version++;
    buildStageIfNeeded();
    paintStage(S.t);
    renderKpis(root);
    updateCaption();
    updateChrome();
    OR.toast(mode === 'live' ? '已切换到推演模式' : '已切换到回放模式', 'ok');
  }

  function updateRunButton() {
    var btn = U.$('#sdRun', UI.root);
    if (!btn) return;
    var mode = simMode();
    var label = S.playing ? (mode === 'live' ? '暂停推演' : '暂停回放') : (mode === 'live' ? '开始推演' : '开始回放');
    btn.innerHTML = OR.icon(S.playing ? 'pause' : 'play') + '<span>' + label + '</span>';
    btn.classList.toggle('playing', !!S.playing);
  }

  function updateChrome() {
    var root = UI.root;
    if (!root) return;
    var mode = simMode();
    var chip = U.$('#sdLive', root);
    if (chip) {
      var key = mode + '|' + (S.playing ? 1 : 0);
      if (UI.lastChipKey !== key) {
        UI.lastChipKey = key;
        chip.classList.toggle('on', !!S.playing);
        chip.classList.toggle('replay', mode === 'replay');
        chip.innerHTML = '<i></i><span>' + (mode === 'live' ? (S.playing ? '推演中' : '推演就绪') : (S.playing ? '回放中' : '回放就绪')) + '</span>';
      }
    }
    var btnKey = mode + '|' + (S.playing ? 1 : 0);
    if (UI.lastBtnKey !== btnKey) {
      UI.lastBtnKey = btnKey;
      updateRunButton();
    }
  }

  function togglePlay() {
    if (S.playing) {
      OR.Time.pause();
    } else {
      if (S.t >= (S.maxT || 0)) OR.Time.seek(0, { pause: true, sync: false });
      OR.Time.play();
    }
    updateChrome();
    paintStage(S.t);
  }

  /* ------------------------------------------------------------------ 事件处理 */
  function refresh(exceptEl, rebuildWindow) {
    var root = UI.root;
    if (!root || UI.dead) return;
    UI.version++;
    syncAllControls(exceptEl);
    syncBoard(root);
    renderKpis(root);
    updateCaption();
    updateChrome();
    if (rebuildWindow && S.scenarioWindow) {
      renderWindow(root, S.scenarioWindow);
    } else if (S.scenarioWindow) {
      updateWindowCount(root);
    }
    buildStageIfNeeded();
    paintStage(S.t);
  }

  function scheduleRefresh(exceptEl) {
    if (!UI.root || UI.dead) return;
    UI.pendingEl = exceptEl || null;
    if (UI.scheduled) return;
    UI.scheduled = true;
    requestAnimationFrame(function () {
      UI.scheduled = false;
      if (!UI.root || UI.dead) return;
      refresh(UI.pendingEl, false);
      UI.pendingEl = null;
    });
  }

  function needsWindowRebuild(key) {
    return key === 'interruption' || key === 'skipAndEvacuate' || key === 'routing' || key === 'stationCount';
  }

  function applyChange(key, exceptEl, valueOverride) {
    if (valueOverride !== undefined) setValue(key, valueOverride);
    refresh(exceptEl, needsWindowRebuild(key) && S.scenarioWindow === (META[key] || {}).sec);
  }

  function resetAll() {
    S.scenarioDraft = { __v: 2, values: defaultValues() };
    saveDraft();
    UI.version++;
    syncAllControls(null);
    syncBoard(UI.root);
    renderKpis(UI.root);
    updateCaption();
    if (S.scenarioWindow) renderWindow(UI.root, S.scenarioWindow);
    buildStageIfNeeded();
    paintStage(S.t);
    OR.toast('场景已恢复基线', 'ok');
  }

  function resetSection(section) {
    var def = defaultValues();
    (SECTION_PARAMS[section] || []).forEach(function (k) {
      if (def[k] !== undefined) S.scenarioDraft.values[k] = def[k];
    });
    saveDraft();
    UI.version++;
    refresh(null, true);
    OR.toast('本组参数已恢复基线', 'ok');
  }

  function resetKey(key) {
    var def = defaultValues();
    if (!META[key]) return;
    S.scenarioDraft.values[key] = def[key];
    normalizeDependents(key);
    saveDraft();
    UI.version++;
    refresh(null, true);
  }

  function exportScenario() {
    var d = values();
    var changed = changedKeys().map(function (k) {
      return { key: k, value: d[k], default: (defaultValues())[k] };
    });
    var payload = {
      version: 2,
      exportedAt: new Date().toISOString(),
      dataset: S.ds && S.ds.meta ? S.ds.meta.generatedAt : null,
      mode: simMode(),
      changed: changed,
      values: d
    };
    OR.download('orbit-scenario.json', JSON.stringify(payload, null, 2), 'application/json;charset=utf-8');
  }

  function importFile(file) {
    if (!file) return;
    var reader = new FileReader();
    reader.onload = function () {
      try {
        var data = JSON.parse(reader.result);
        var incoming = data && data.values ? data.values : null;
        if (!incoming && data && Array.isArray(data.params)) {
          incoming = {};
          data.params.forEach(function (p) { incoming[p.key] = p.value; });
        }
        if (!incoming) throw new Error('文件中没有可识别的场景参数');
        var base = defaultValues();
        Object.keys(base).forEach(function (k) {
          if (incoming[k] !== undefined) base[k] = sanitize(k, incoming[k]);
        });
        S.scenarioDraft = { __v: 2, values: base };
        saveDraft();
        UI.version++;
        refresh(null, true);
        OR.toast('场景已导入', 'ok');
      } catch (ex) {
        OR.toast('导入失败：' + ex.message, 'err');
      }
    };
    reader.readAsText(file, 'utf-8');
  }

  function onRootClick(e) {
    var root = UI.root;
    if (!root) return;
    var target = e.target;
    if (!target || !target.closest) return;
    if (target.id === 'sdWindowMask') { closeWindow(); return; }
    var modeBtn = target.closest('[data-sd-mode]');
    if (modeBtn) { setMode(modeBtn.getAttribute('data-sd-mode')); return; }
    var openBtn = target.closest('[data-sd-open]');
    if (openBtn) { openWindow(openBtn.getAttribute('data-sd-open')); return; }
    var closeBtn = target.closest('[data-sd-close]');
    if (closeBtn) { closeWindow(); return; }
    var setBtn = target.closest('[data-sd-set]');
    if (setBtn) {
      var k = setBtn.getAttribute('data-sd-set');
      var v = setBtn.getAttribute('data-sd-value');
      setValue(k, v);
      applyChange(k, null);
      return;
    }
    var resetKeyBtn = target.closest('[data-sd-reset-key]');
    if (resetKeyBtn) { resetKey(resetKeyBtn.getAttribute('data-sd-reset-key')); return; }
    var resetSectionBtn = target.closest('[data-sd-reset-section]');
    if (resetSectionBtn) { resetSection(resetSectionBtn.getAttribute('data-sd-reset-section')); return; }
    var resetAllBtn = target.closest('[data-sd-reset-all]');
    if (resetAllBtn) { resetAll(); return; }
    var inspectBtn = target.closest('[data-sd-inspect]');
    if (inspectBtn) { OR.inspect('train', +inspectBtn.getAttribute('data-sd-inspect')); return; }
    var btn = target.closest('#sdRun, #sdReset, #sdDiffBtn, #sdImportBtn, #sdExportBtn');
    if (!btn) return;
    if (btn.id === 'sdRun') togglePlay();
    else if (btn.id === 'sdReset') resetAll();
    else if (btn.id === 'sdDiffBtn') openWindow('diff');
    else if (btn.id === 'sdImportBtn') { var file = U.$('#sdFile', root); if (file) file.click(); }
    else if (btn.id === 'sdExportBtn') exportScenario();
  }

  function onRootInput(e) {
    var target = e.target;
    if (!target || !target.getAttribute) return;
    var ctl = target.getAttribute('data-sd-ctl');
    var key = target.getAttribute('data-sd-key');
    if (!ctl || !key) return;
    if (ctl === 'range') {
      paintRange(target);
      setValue(key, target.value);
      scheduleRefresh(target);
    } else if (ctl === 'num') {
      if (target.value === '' || !isFinite(Number(target.value))) return;
      setValue(key, target.value);
      scheduleRefresh(target);
    } else if (ctl === 'text') {
      setValue(key, target.value);
      scheduleRefresh(target);
    }
  }

  function onRootChange(e) {
    var target = e.target;
    if (!target || !target.getAttribute) return;
    var ctl = target.getAttribute('data-sd-ctl');
    var key = target.getAttribute('data-sd-key');
    if (!ctl || !key) return;
    if (ctl === 'bool') {
      setValue(key, target.checked);
      applyChange(key, target);
    } else if (ctl === 'select') {
      var m = META[key];
      var val = target.value;
      if (m && (m.type === 'train' || m.type === 'station')) val = +val;
      setValue(key, val);
      applyChange(key, target);
    } else if (ctl === 'num') {
      var m2 = META[key];
      if (!m2 || m2.type !== 'range') return;
      var min = limitOf(m2, 'min'), max = limitOf(m2, 'max');
      var n = Number(target.value);
      if (!isFinite(n)) n = value(key);
      n = Math.max(min, Math.min(max, n));
      if (m2.step && m2.step > 0 && (m2.step % 1 === 0)) n = Math.round(n / m2.step) * m2.step;
      target.value = String(n);
      paintRange(target);
      setValue(key, n);
      applyChange(key, target);
    } else if (ctl === 'text') {
      setValue(key, target.value);
      applyChange(key, target);
    }
  }

  function onKeydown(e) {
    if (e.key !== 'Escape') return;
    if (S.scenarioWindow) {
      closeWindow();
      e.preventDefault();
    }
  }

  // 拖动参数橱窗
  function onPointerDown(e) {
    var root = UI.root;
    if (!root || !e.target || !e.target.closest) return;
    var handle = e.target.closest('.sd-window-h');
    if (!handle || e.target.closest('button,input,select,textarea')) return;
    var win = U.$('#sdWindow', root);
    if (!win) return;
    var m = /translate\(([-\d.]+)px,\s*([-\d.]+)px\)/.exec(win.style.transform || '');
    UI.drag = {
      win: win, pointerId: e.pointerId,
      startX: e.clientX, startY: e.clientY,
      baseX: m ? parseFloat(m[1]) : 0, baseY: m ? parseFloat(m[2]) : 0
    };
    try { win.setPointerCapture(e.pointerId); } catch (ex) {}
    e.preventDefault();
  }

  function onPointerMove(e) {
    if (!UI.drag) return;
    var dx = e.clientX - UI.drag.startX, dy = e.clientY - UI.drag.startY;
    UI.drag.win.style.transform = 'translate(' + (UI.drag.baseX + dx) + 'px,' + (UI.drag.baseY + dy) + 'px)';
  }

  function onPointerUp() {
    if (UI.drag) {
      try { UI.drag.win.releasePointerCapture(UI.drag.pointerId); } catch (ex) {}
      UI.drag = null;
    }
  }

  /* ------------------------------------------------------------------ 渲染入口 */
  OR.ScenarioDeck = {
    render: function (root) {
      values(); // 初始化 / 迁移草稿
      simMode();
      UI.root = root;
      UI.dead = false;
      UI.version++;
      UI.selectedId = null;
      UI.paintedT = null;
      UI.paintedVersion = -1;
      UI.paintedSel = null;
      UI.builtSig = '';
      UI.lastChip = '';
      UI.lastChipKey = null;
      UI.lastBtnKey = null;
      UI.scheduled = false;
      UI.pendingEl = null;
      UI.drag = null;

      root.innerHTML = shellHTML(simMode());
      UI.stage = U.$('#sdStage', root);
      renderBoard(root);
      renderKpis(root);
      updateCaption();
      updateChrome();
      U.attachTips(root);

      root.addEventListener('click', onRootClick);
      root.addEventListener('input', onRootInput);
      root.addEventListener('change', onRootChange);
      root.addEventListener('pointerdown', onPointerDown);
      root.addEventListener('pointermove', onPointerMove);
      root.addEventListener('pointerup', onPointerUp);
      root.addEventListener('pointercancel', onPointerUp);
      UI.keydown = onKeydown;
      document.addEventListener('keydown', onKeydown);

      var file = U.$('#sdFile', root);
      if (file) file.addEventListener('change', function () {
        importFile(file.files && file.files[0]);
        file.value = '';
      });

      // 首帧：等布局完成后绘制线路图
      requestAnimationFrame(function () {
        if (UI.dead || UI.root !== root) return;
        buildStage();
        paintStage(S.t);
        if (S.scenarioWindow) openWindow(S.scenarioWindow);
      });

      UI.resizeRo = U.onResize(UI.stage, function () {
        if (UI.dead) return;
        buildStage();
        paintStage(S.t);
      });

      return {
        tick: function (t) {
          if (UI.dead || !UI.root) return;
          updateChrome();
          if (UI.svg && (t !== UI.paintedT || UI.version !== UI.paintedVersion || UI.selectedId !== UI.paintedSel)) {
            paintStage(t);
          }
        },
        destroy: function () {
          UI.dead = true;
          UI.version++;
          if (UI.keydown) {
            document.removeEventListener('keydown', UI.keydown);
            UI.keydown = null;
          }
          if (UI.resizeRo) { try { UI.resizeRo.disconnect(); } catch (ex) {} UI.resizeRo = null; }
          OR.tipHide();
          S.scenarioWindow = null;
          UI.root = null;
          UI.stage = null;
          UI.svg = null;
          UI.trainLayer = null;
          UI.stationLayer = null;
          UI.builtSig = '';
          UI.drag = null;
        }
      };
    },
    projection: projection,
    values: values,
    reset: resetAll
  };
})();
