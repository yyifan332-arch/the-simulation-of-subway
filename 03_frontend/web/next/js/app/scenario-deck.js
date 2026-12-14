/* ============================================================================
   app/scenario-deck.js —— 场景编辑（输入 + 影响摘要）
   ----------------------------------------------------------------------------
   推演 / 场景的唯一输入面：
     · 六个场景模块（仿真控制 / 线路与交路 / 快慢车 / 编组与折返 /
       扰动与异常 / 冲突疏解）合成到一张控制图内，全部在首屏可见；
     · 数值参数以“滑杆 + 数字输入”成对出现，布尔量与档位用开关/分段；
     · 每个模块的完整参数放在可拖动的“参数橱窗”中；
     · 右侧显示相对基线的紧凑影响摘要与变更清单；
     · 主操作「查看投影」切换到全局场景投影并进入总览，「提交推演」提交后台运行；
     · 结果源、时间轴、任务由全局上下文统一提供，本页不持有结果视图与播放控制。
   无构建；依赖 core.js / result-source.js / shell.js 的公共能力。
   ========================================================================== */
(function () {
  'use strict';

  var OR = window.OR, U = OR.U, S = OR.S;
  var STORAGE = 'orbit:scenario-v2';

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

  function displayName(n, index) {
    if (n === S.n) return stationNameOf(index);
    if (n < S.n) {
      var baseId = Math.round(1 + (index - 1) * (S.n - 1) / Math.max(1, n - 1));
      return stationNameOf(baseId);
    }
    return index <= S.n ? stationNameOf(index) : ('新站 ' + String(index - S.n).padStart(2, '0'));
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
    peakPeople *= 1 + events * 0.02 + Math.max(0, +d.sectionCapacityDrop || 0) / 200;
    peakPeople = Math.round(peakPeople);
    var peakLoad = capacity ? peakPeople / capacity * 100 : 0;
    peakLoad = Math.max(0, Math.min(200, peakLoad));
    var demandInt = Math.round(demand);
    var shortfall = Math.max(0, demandInt - departed);
    var serviceGap = Math.max(0, 1 - serviceRatio);
    var abandoned = Math.min(shortfall, Math.round(Math.max(0, base.abandoned * horizon) + shortfall * serviceGap * 0.35));
    var unfinished = Math.max(0, shortfall - abandoned);
    var pressureFactor = 1 / Math.max(0.35, serviceRatio) *
      (1 + Math.max(0, +d.deviation || 0) / 300 + Math.max(0, +d.sectionCapacityDrop || 0) / 200 + events * 0.04);
    pressureFactor = Math.max(0.35, Math.min(2.5, pressureFactor));
    return {
      horizon: horizon, trains: trains, capacityOffered: capacityOffered,
      completion: completion, departed: departed, wait: wait, travel: travel,
      peakLoad: peakLoad, demand: demand, demandInt: demandInt, base: base,
      abandoned: abandoned, unfinished: unfinished, peakPeople: peakPeople,
      capacity: capacity, headway: headway, serviceRatio: serviceRatio,
      waitRatio: base.wait ? wait / base.wait : 1,
      travelRatio: base.travel ? travel / base.travel : 1,
      pressureFactor: pressureFactor
    };
  }

  function deltaPct(value, base) {
    if (!isFinite(value) || !isFinite(base)) return null;
    if (base === 0) return value === 0 ? 0 : null;
    var d = (value - base) / Math.abs(base) * 100;
    return Math.abs(d) < 0.05 ? 0 : d;
  }

  /* ------------------------------------------------------------------ 页面骨架 */
  function shellHTML() {
    return '' +
      '<div class="sd-deck sd-authoring" id="sdDeck">' +
        '<header class="sd-head sd-authoring-head">' +
          '<div class="sd-head-main">' +
            '<span class="sd-kicker">SCENARIO WORKBENCH</span>' +
            '<div class="sd-title-row"><h1>场景</h1><span class="sd-route" id="sdRouteLabel">—</span></div>' +
          '</div>' +
          '<div class="sd-head-mid">' +
            '<span class="sd-authoring-state"><i></i><span>草稿自动保存</span></span>' +
          '</div>' +
          '<div class="sd-head-actions">' +
            '<button type="button" class="sd-btn ghost" id="sdReset" title="恢复全部参数到当前数据集基线">恢复基线</button>' +
            '<button type="button" class="sd-btn ghost" id="sdDiffBtn" title="查看与基线的参数差异">差异 <em id="sdDiffCount">0</em></button>' +
            '<button type="button" class="sd-btn ghost" id="sdImportBtn" title="从 JSON 导入场景">导入</button>' +
            '<button type="button" class="sd-btn ghost" id="sdExportBtn" title="导出当前场景 JSON">导出</button>' +
            '<button type="button" class="sd-btn primary solid" id="sdViewProjection" title="切换到场景投影并在总览中查看">' + OR.icon('network') + '<span>查看投影</span></button>' +
            '<button type="button" class="sd-btn" id="sdSubmitRun" title="提交场景运行">' + OR.icon('bolt') + '<span>提交推演</span></button>' +
          '</div>' +
        '</header>' +
        '<div class="sd-authoring-body">' +
          '<section class="sd-board sd-board-wide">' +
            '<div class="sd-board-head">' +
              '<div><h2>场景合成</h2><span class="sd-sub">6 个控制面 · 33 项参数</span></div>' +
              '<span class="sd-board-stat" id="sdBoardStat">0 项变更</span>' +
            '</div>' +
            '<div class="sd-mods sd-mods-wide" id="sdMods"></div>' +
            '<div class="sd-board-foot">' +
              '<span>拖动滑杆实时更新 · 数字可精确输入</span>' +
              '<button type="button" class="sd-link" data-sd-open="diff">查看变更</button>' +
            '</div>' +
          '</section>' +
          '<aside class="sd-impact-panel">' +
            '<div class="sd-impact-head">' +
              '<div><h2>影响摘要</h2><span class="sd-sub">相对当前基线</span></div>' +
              '<span class="sd-impact-base">实测回放</span>' +
            '</div>' +
            '<div class="sd-impact-list" id="sdImpactList"></div>' +
            '<div class="sd-impact-changes">' +
              '<div class="sd-impact-changes-h"><span>场景变更</span><button type="button" class="sd-link" data-sd-open="diff">全部变更</button></div>' +
              '<div id="sdImpactChanges"></div>' +
            '</div>' +
            '<div class="sd-impact-note">参数修改会即时更新影响摘要；点击“查看投影”可在总览中查看完整结果。</div>' +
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

  function renderImpact(root) {
    var host = U.$('#sdImpactList', root);
    if (!host) return;
    var p = projection();
    var base = p.base;
    var defs = [
      { label: '平均候车', unit: 's', now: p.wait, base: base.wait, better: 'low', fmt: function (v) { return U.dec(v, 1); } },
      { label: '运输能力', unit: '万客位', now: p.capacityOffered / 10000, base: base.trainCount * base.capacity / 10000, better: 'high', fmt: function (v) { return U.dec(v, 2); } },
      { label: '峰值满载率', unit: '%', now: p.peakLoad, base: base.peak / base.capacity * 100, better: 'low', fmt: function (v) { return U.dec(v, 0); } },
      { label: '平均行程', unit: 'min', now: p.travel / 60, base: base.travel / 60, better: 'low', fmt: function (v) { return U.dec(v, 1); } },
      { label: '完成出站', unit: '人', now: p.departed, base: base.departed, better: 'high', fmt: function (v) { return U.int(v); } }
    ];
    host.innerHTML = defs.map(function (d) {
      var delta = deltaPct(d.now, d.base);
      var good = delta == null ? null : (d.better === 'high' ? delta >= 0 : delta <= 0);
      var cls = delta == null || delta === 0 ? 'flat' : (good ? 'good' : 'bad');
      var arrow = delta == null || delta === 0 ? '' : (delta > 0 ? '▲ ' : '▼ ');
      var max = Math.max(Math.abs(d.base) || 0, Math.abs(d.now) || 0, 1);
      return '<div class="sd-impact-row">' +
        '<div class="sd-impact-row-h"><span>' + U.esc(d.label) + '</span>' +
          '<b>' + U.esc(d.fmt(d.now)) + ' <em>' + U.esc(d.unit) + '</em></b></div>' +
        '<div class="sd-impact-bars"><i style="width:' + Math.min(100, Math.abs(d.base) / max * 100).toFixed(1) + '%"></i>' +
          '<b class="' + cls + '" style="width:' + Math.min(100, Math.abs(d.now) / max * 100).toFixed(1) + '%"></b></div>' +
        '<div class="sd-impact-row-f"><span>基线 ' + U.esc(d.fmt(d.base)) + ' ' + U.esc(d.unit) + '</span>' +
          '<em class="sd-delta ' + cls + '">' + arrow + (delta == null ? '—' : U.signed(delta, 1) + '%') + '</em></div>' +
      '</div>';
    }).join('');

    var changesHost = U.$('#sdImpactChanges', root);
    if (changesHost) {
      var ch = changedKeys();
      changesHost.innerHTML = ch.length ? ch.slice(0, 6).map(function (k) {
        var m = META[k];
        if (!m) return '';
        return '<div class="sd-change-line"><span>' + U.esc(m.label) + '</span><b>' + U.esc(fmtValue(m, value(k))) + '</b></div>';
      }).join('') + (ch.length > 6 ? '<div class="sd-change-more">另有 ' + (ch.length - 6) + ' 项变更</div>' : '') :
        '<div class="sd-change-empty">当前场景与基线一致。</div>';
    }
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

  /* ------------------------------------------------------------------ 页面状态 */
  var UI = {
    root: null, version: 0, dead: false, scheduled: false, pendingEl: null,
    drag: null, keydown: null, windowBuiltFor: null
  };

  /* ------------------------------------------------------------------ 事件处理 */
  function refresh(exceptEl, rebuildWindow) {
    var root = UI.root;
    if (!root || UI.dead) return;
    UI.version++;
    syncAllControls(exceptEl);
    syncBoard(root);
    renderImpact(root);
    if (rebuildWindow && S.scenarioWindow) {
      renderWindow(root, S.scenarioWindow);
    } else if (S.scenarioWindow) {
      updateWindowCount(root);
    }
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
    renderImpact(UI.root);
    if (S.scenarioWindow) renderWindow(UI.root, S.scenarioWindow);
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
      resultSource: S.resultSource || 'actual',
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

  function viewProjection() {
    if (OR.ResultSource) OR.ResultSource.set('projection', { render: false, sync: false, toast: false });
    OR.toast('已切换到场景投影', 'ok');
    OR.go('observe', 'overview');
  }

  function apiKeySet() {
    var out = {};
    var arr = (S.scenario && S.scenario.params) || [];
    arr.forEach(function (p) { out[p.key] = true; });
    return out;
  }

  function runParams() {
    var d = values(), def = defaultValues(), api = apiKeySet();
    var out = { simSeconds: +d.simSeconds || S.maxT };
    Object.keys(META).forEach(function (k) {
      if (k === 'simSeconds' || k === 'routing' || k === 'formation' || !api[k]) return;
      if (sameValue(d[k], def[k])) return;
      out[k] = d[k];
    });
    if (!sameValue(d.formation, def.formation)) out.trainCapacity = +d.formation;
    if (!sameValue(d.headwayS, def.headwayS) && out.headwayPlan == null) out.headwayPlan = d.headwayPlan;
    if (d.interruption) out.interruption = 'offline:' + Math.round(+d.interruptionTime || 0) + ':' + (+d.interruptionTrainId || 0);
    if (d.skipAndEvacuate) {
      out.skipAndEvacuate = (d.skipKind === 'evacuate' ? 'evacuate' : 'skip') + ':' +
        Math.round(+d.skipTime || 0) + ':' + (+d.skipTrainId || 0) +
        (d.skipKind === 'evacuate' ? '' : ':' + (+d.skipStation || 0));
    }
    if (d.routing === 'short') {
      out.shortTurnFrom = +d.shortTurnFrom;
      out.shortTurnTo = +d.shortTurnTo;
    }
    return out;
  }

  function submitRun() {
    if (OR.confirmRun) OR.confirmRun(runParams());
  }

  function changes() {
    var d = values(), def = defaultValues();
    return changedKeys().map(function (k) {
      var m = META[k];
      return {
        key: k,
        label: m ? m.label : k,
        value: d[k],
        defaultValue: def[k],
        display: m ? fmtValue(m, d[k]) : String(d[k]),
        defaultDisplay: m ? fmtValue(m, def[k]) : String(def[k])
      };
    });
  }

  function onRootClick(e) {
    var root = UI.root;
    if (!root) return;
    var target = e.target;
    if (!target || !target.closest) return;
    if (target.id === 'sdWindowMask') { closeWindow(); return; }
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
    var btn = target.closest('#sdReset, #sdDiffBtn, #sdImportBtn, #sdExportBtn, #sdViewProjection, #sdSubmitRun');
    if (!btn) return;
    if (btn.id === 'sdReset') resetAll();
    else if (btn.id === 'sdDiffBtn') openWindow('diff');
    else if (btn.id === 'sdImportBtn') { var file = U.$('#sdFile', root); if (file) file.click(); }
    else if (btn.id === 'sdExportBtn') exportScenario();
    else if (btn.id === 'sdViewProjection') viewProjection();
    else if (btn.id === 'sdSubmitRun') submitRun();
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
      values();
      UI.root = root;
      UI.dead = false;
      UI.version++;
      UI.scheduled = false;
      UI.pendingEl = null;
      UI.drag = null;

      root.innerHTML = shellHTML();
      renderBoard(root);
      renderImpact(root);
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

      if (S.scenarioWindow) {
        requestAnimationFrame(function () {
          if (!UI.dead && UI.root === root) openWindow(S.scenarioWindow);
        });
      }

      return {
        destroy: function () {
          UI.dead = true;
          UI.version++;
          if (UI.keydown) {
            document.removeEventListener('keydown', UI.keydown);
            UI.keydown = null;
          }
          OR.tipHide();
          S.scenarioWindow = null;
          UI.root = null;
          UI.drag = null;
        }
      };
    },
    projection: projection,
    values: values,
    defaults: defaultValues,
    changes: changes,
    runParams: runParams,
    reset: resetAll
  };
})();
