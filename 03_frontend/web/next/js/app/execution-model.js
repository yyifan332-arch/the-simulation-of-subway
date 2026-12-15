/* ============================================================================
   app/execution-model.js —— 参数执行能力（实跑 / 估算 / 输入 / 预留）
   ----------------------------------------------------------------------------
   目标：
     · 统一读取 /api/scenario/params 的 execution 字段；后端尚未补充时，按当前
       wired / level 与本项目投影模型给出稳定回退，保证界面与提交链路先正确。
     · 只有 mode=simulation 的参数允许进入 runParams()。
     · mode=estimate 仅用于「查看投影」；
       mode=none 按 subtype 标为「输入项」或「预留」，首屏不出现主控件。
   后端补充 execution 后无需改页面，标签与提交门槛会自动跟随。
   ========================================================================== */
(function () {
  'use strict';
  var OR = window.OR, S = OR.S;

  var SIMULATION = ['simSeconds', 'stationCount', 'stageSeconds', 'traceFrom', 'traceTo',
    'expressRatio', 'headwayPlan', 'interruption', 'skipAndEvacuate',
    'turnback', 'turnbackTime', 'turnbackTracks'];
  var ESTIMATE = ['formation', 'deviation', 'sectionCapacityDrop', 'autoResolve', 'conflictCheck'];
  var INPUT = ['demandMode', 'arrivalDist', 'walkDist'];
  var RESERVED = ['granularity', 'lineId', 'routing', 'crossLine', 'turnbackFile',
    'walkJitter', 'walkSeed', 'walkSlowRatio', 'walkSlowFactor',
    'entranceWalkSec', 'entranceWalkSpreadSec', 'walkTimeJitter', 'boardingChoice'];

  var UI_TO_BASE = {
    headwayS: 'headwayPlan',
    interruptionTime: 'interruption',
    interruptionTrainId: 'interruption',
    skipKind: 'skipAndEvacuate',
    skipTime: 'skipAndEvacuate',
    skipTrainId: 'skipAndEvacuate',
    skipStation: 'skipAndEvacuate',
    shortTurnFrom: 'routing',
    shortTurnTo: 'routing'
  };

  var LABELS = { simulation: '实跑', estimate: '估算', input: '输入项', frontend: '前端校核', reserved: '预留' };
  var REASONS = {
    simulation: '已接入当前引擎，可随作业提交',
    estimate: '用于场景投影估算',
    input: '外部输入项，由需求 / 走行数据提供',
    frontend: '前端校核项，不随作业提交',
    reserved: '接口预留，待引擎执行能力接入'
  };

  function params() { return (S.scenario && S.scenario.params) || []; }
  function paramByKey(key) {
    var arr = params();
    for (var i = 0; i < arr.length; i++) if (arr[i].key === key) return arr[i];
    return null;
  }

  function inList(list, key) { return list.indexOf(key) >= 0; }

  function fallback(key) {
    if (inList(SIMULATION, key)) return { mode: 'simulation', subtype: 'simulation', backend: 'scenario-api', reason: REASONS.simulation };
    if (inList(ESTIMATE, key)) return { mode: 'estimate', subtype: 'estimate', backend: 'frontend', reason: REASONS.estimate };
    if (inList(INPUT, key)) return { mode: 'none', subtype: 'input', backend: 'demand-input', reason: REASONS.input };
    return { mode: 'none', subtype: 'reserved', backend: 'none', reason: REASONS.reserved };
  }

  function normalizeExecution(raw, key) {
    if (!raw) return null;
    if (typeof raw === 'string') {
      var map = { simulation: 'simulation', estimate: 'estimate', none: 'none' };
      if (map[raw]) return { mode: map[raw], subtype: map[raw], reason: '', backend: 'scenario-api' };
      return null;
    }
    var mode = raw.mode;
    if (mode === 'simulation' || mode === 'estimate' || mode === 'none') {
      var sub = raw.subtype || (mode === 'none' ? (raw.input ? 'input' : (raw.frontend ? 'frontend' : 'reserved')) : mode);
      return {
        mode: mode,
        subtype: sub,
        supported: raw.supported !== false && mode === 'simulation',
        reason: raw.reason || '',
        backend: raw.backend || '',
        label: raw.label || ''
      };
    }
    if (typeof raw.supported === 'boolean') {
      return raw.supported
        ? { mode: 'simulation', subtype: 'simulation', supported: true, reason: raw.reason || '', backend: raw.backend || '', label: raw.label || '' }
        : { mode: 'estimate', subtype: 'estimate', supported: false, reason: raw.reason || '', backend: raw.backend || '', label: raw.label || '' };
    }
    return null;
  }

  var cacheKey = '';
  var cache = {};
  function ensureCache() {
    var key = '';
    try { key = JSON.stringify(params()).length + '|' + (S.generatedAt || '') + '|' + params().map(function (p) { return p.key + ':' + (p.execution ? JSON.stringify(p.execution) : (p.wired || '') + '/' + (p.level || '')); }).join(','); } catch (e) { key = String(params().length); }
    if (cacheKey === key) return;
    cacheKey = key;
    cache = {};
  }

  function rawExec(key) {
    var base = UI_TO_BASE[key] || key;
    var p = paramByKey(base);
    if (key === 'expressStops') {
      return { mode: 'estimate', subtype: 'estimate', supported: false, backend: 'frontend', reason: REASONS.estimate };
    }
    if (p) {
      var ex = normalizeExecution(p.execution, base);
      if (ex) return ex;
      if (key === 'conflictCheck' || base === 'conflictCheck') {
        return { mode: 'estimate', subtype: 'frontend', supported: false, backend: 'frontend', reason: '前端校核设置，用于约束诊断与投影估算' };
      }
      return fallback(base);
    }
    if (inList(ESTIMATE, key)) return fallback(key);
    return fallback(key);
  }

  function resolve(key) {
    ensureCache();
    if (cache[key]) return cache[key];
    var ex = rawExec(key);
    var mode = ex.mode;
    var subtype = ex.subtype || mode;
    var label = ex.label || LABELS[subtype] || LABELS[mode] || '预留';
    var out = {
      key: key,
      baseKey: UI_TO_BASE[key] || key,
      supported: !!ex.supported && mode === 'simulation',
      mode: mode,
      subtype: subtype,
      label: label,
      reason: ex.reason || REASONS[subtype] || REASONS[mode] || '',
      backend: ex.backend || '',
      canSubmit: mode === 'simulation',
      affectsProjection: mode === 'estimate' || mode === 'simulation' || subtype === 'frontend'
    };
    cache[key] = out;
    return out;
  }

  function summary(keys) {
    ensureCache();
    if (keys) {
      var c = { simulation: 0, estimate: 0, none: 0, input: 0, reserved: 0, frontend: 0, total: 0 };
      keys.forEach(function (k) {
        var r = resolve(k);
        c.total++;
        if (r.mode === 'simulation') c.simulation++;
        else if (r.mode === 'estimate') c.estimate++;
        else {
          c.none++;
          if (r.subtype === 'input') c.input++;
          else if (r.subtype === 'frontend') c.frontend++;
          else c.reserved++;
        }
      });
      return c;
    }
    var arr = params();
    var counts = { simulation: 0, estimate: 0, none: 0, input: 0, reserved: 0, frontend: 0, total: arr.length };
    arr.forEach(function (p) {
      var r = resolve(p.key);
      if (r.mode === 'simulation') counts.simulation++;
      else if (r.mode === 'estimate') counts.estimate++;
      else {
        counts.none++;
        if (r.subtype === 'input') counts.input++;
        else if (r.subtype === 'frontend') counts.frontend++;
        else counts.reserved++;
      }
    });
    return counts;
  }

  function summaryText() {
    var s = summary();
    var reserved = s.reserved + s.input + s.frontend;
    return s.simulation + ' 实跑 · ' + s.estimate + ' 估算 · ' + reserved + ' 输入/预留';
  }

  function canSubmit(key) { return resolve(key).mode === 'simulation'; }

  OR.Execution = {
    resolve: resolve,
    executionOf: resolve,
    canSubmit: canSubmit,
    label: function (key) { return resolve(key).label; },
    mode: function (key) { return resolve(key).mode; },
    summary: summary,
    summaryText: summaryText,
    params: params,
    isSimulation: function (key) { return resolve(key).mode === 'simulation'; },
    isEstimate: function (key) { return resolve(key).mode === 'estimate'; },
    keysByMode: function (mode) {
      return params().filter(function (p) { return resolve(p.key).mode === mode; }).map(function (p) { return p.key; });
    }
  };
})();
