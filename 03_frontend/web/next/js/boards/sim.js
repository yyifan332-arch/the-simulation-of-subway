/* ============================================================================
   boards/sim.js —— 推演板：参数 / 对比 / 诊断
   ========================================================================== */
(function () {
  'use strict';
  var OR = window.OR, U = OR.U, S = OR.S;
  var R = OR.boardDefs.sim = {};

  function T(o, body) {
    var id = o.id || '';
    return '<section class="tile ' + (o.cls || '') + '" style="--i:' + (o.i || 0) + '">' +
      '<header class="tile-h"><div class="tile-hl">' +
        '<h3>' + U.esc(o.title) + '</h3></div>' +
      '<div class="tile-ha">' +
        (o.prov ? OR.prov(o.prov) : '') +
        (o.src ? '<button class="tile-help" data-tip="' + U.esc(OR.sourceTip(o.src)) + '" aria-label="数据来源说明">?</button>' : '') +
        (id ? '<button class="icon-btn" data-focus="' + id + '" title="放大">' + OR.icon('expand') + '</button>' : '') +
      '</div></header>' +
      '<div class="tile-b ' + (o.pad ? 'pad' : '') + '" id="' + (o.body || '') + '">' + (body || '') + '</div>' +
    '</section>';
  }
  function fz(id, title, sub, fn, foot) {
    OR.registerFocus(id, function () {
      return {
        title: title, sub: sub, foot: foot,
        render: function (body) {
          body.innerHTML = '<div id="fz-' + id + '" style="position:absolute;inset:12px"></div>';
          fn(U.$('#fz-' + id));
        }
      };
    });
  }

  var LOCAL_SNAP_KEY = 'orbit:local-snapshots';

  function localSnapshots() {
    try {
      var raw = JSON.parse(localStorage.getItem(LOCAL_SNAP_KEY) || '[]');
      return Array.isArray(raw) ? raw : [];
    } catch (e) { return []; }
  }

  function allSnapshots() {
    return localSnapshots().concat(S.snapshots || []);
  }

  function baselineMetricsActual() {
    var s = S.stats || {};
    return {
      totalDeparted: s.totalDeparted,
      totalAbandoned: s.totalAbandoned,
      averageWaitTime: s.averageWaitTime,
      averageTravelTime: s.averageTravelTime,
      peakOnboard: s.peakOnboard,
      trainCount: s.trainCount,
      totalPassengers: s.totalPassengers,
      unfinished: s.unfinished
    };
  }

  function projectionBaseline() {
    return {
      id: 'projection-baseline',
      name: '场景基线 · 数据集零点',
      local: true,
      baseline: true,
      source: 'projection',
      createdAt: S.generatedAt || '—',
      datasetGeneratedAt: S.generatedAt || '',
      metrics: baselineMetricsActual(),
      note: '默认场景基线（与当前实测数据集同值）'
    };
  }

  function sourceKind() {
    return (OR.ResultSource && OR.ResultSource.isProjection()) ? 'projection' : 'actual';
  }

  function snapshotKind(s) {
    if (!s) return 'actual';
    if (s.source === 'projection' || s.local) return 'projection';
    return 'actual';
  }

  function compatibleSnapshots() {
    var kind = sourceKind();
    if (kind === 'projection') {
      return [projectionBaseline()].concat(localSnapshots().filter(function (s) { return !s.baseline; }));
    }
    return (S.snapshots || []).filter(function (s) { return snapshotKind(s) === 'actual'; });
  }

  function saveLocalSnapshot(name) {
    var metrics = OR.ResultSource ? OR.ResultSource.metrics() : {};
    var snap = {
      id: 'proj-' + Date.now(),
      name: name,
      local: true,
      source: 'projection',
      createdAt: new Date().toISOString().slice(0, 19).replace('T', ' '),
      datasetGeneratedAt: S.generatedAt || '',
      metrics: metrics,
      note: '从场景投影创建'
    };
    var all = localSnapshots();
    all.unshift(snap);
    try { localStorage.setItem(LOCAL_SNAP_KEY, JSON.stringify(all.slice(0, 30))); } catch (e) {}
    return snap;
  }

  function compareRows() {
    var b = S.compare && S.compare.baseline;
    if (b && b.metrics && OR.ResultSource && OR.ResultSource.diffRows) {
      return OR.ResultSource.diffRows(b.metrics);
    }
    return (S.compare && S.compare.rows) || [];
  }

  function ensureCompare() {
    var snaps = compatibleSnapshots();
    var kind = sourceKind();
    if (!S.compare || !S.compare.baseline || snapshotKind(S.compare.baseline) !== kind ||
        !snaps.some(function (s) { return s.id === (S.compare.baseline || {}).id; })) {
      S.compare = snaps.length ? { baseline: snaps[0], rows: [] } : null;
    } else if (S.compare && S.compare.baseline) {
      var s0 = snaps.filter(function (s) { return s.id === S.compare.baseline.id; })[0];
      if (s0) S.compare.baseline = s0;
    }
    if (S.compare) S.compare.rows = compareRows();
    return S.compare;
  }

  function reportSections() {
    if (OR.ResultSource && OR.ResultSource.isProjection()) {
      var ch = OR.ResultSource.changes ? OR.ResultSource.changes() : [];
      var metrics = OR.ResultSource.metrics();
      var conflicts = OR.ResultSource.conflicts ? OR.ResultSource.conflicts() : { items: [] };
      var labels = {
        totalDeparted: '完成出站', totalAbandoned: '弃乘', averageWaitTime: '平均候车',
        averageTravelTime: '平均行程', peakOnboard: '峰值载客', trainCount: '列车数'
      };
      return [
        { id: 'scenario', title: '场景参数', rows: ch.map(function (c) {
          return { label: c.label, value: c.defaultDisplay + ' → ' + c.display };
        }) },
        { id: 'projection', title: '场景投影指标', rows: Object.keys(labels).map(function (k) {
          return { label: labels[k], value: metrics[k] == null ? '—' : metrics[k] };
        }) },
        { id: 'constraints', title: '约束摘要', rows: (conflicts.items || []).map(function (it) {
          return { label: it.code + ' · ' + it.category, value: it.detail };
        }) }
      ];
    }
    return ((S.report && S.report.sections) || []).filter(function (s) { return s.id !== 'capability'; });
  }

  function conflictSource(c, isProj) {
    if (isProj) return { kind: 'estimate', label: '投影估算', tip: '基于场景参数与聚合结果的校核' };
    if (c.code === 'C1' || c.code === 'C2' || c.code === 'C3') {
      return { kind: 'static', label: '静态校核', tip: '基于同次运行数据的静态规则校核' };
    }
    if (c.code === 'C4' || c.code === 'C7') {
      return { kind: 'data', label: '运行记录', tip: '来自同次运行的扰动 / 到发记录' };
    }
    if (c.code === 'C5' || c.code === 'C6') {
      return { kind: 'pending', label: '待校核', tip: '该约束的结论由后端后续输出' };
    }
    return { kind: 'static', label: '静态校核', tip: '校核层结果' };
  }

  /* ========================================================================
     参数
     ===================================================================== */
  var PARAM_DEFS = [
    {
      group: '仿真控制', level: 'ok',
      rows: [
        { key: 'simSeconds', label: '仿真时长', min: 1800, max: 16000, step: 300, unit: 's', fmt: function (v) { return U.clock(v); } },
        { key: 'stageSeconds', label: '阶段时长', min: 300, max: 1800, step: 60, unit: 's' },
        { key: 'traceFrom', label: '轨迹起点', min: 0, max: 14000, step: 60, unit: 's' },
        { key: 'traceTo', label: '轨迹终点', min: 60, max: 16000, step: 60, unit: 's' }
      ]
    },
    {
      group: '当前数据输入', level: 'ok',
      rows: [
        { key: 'stationCount', label: '当前线路站数', type: 'readonly', unit: '站' },
        { key: 'lineSource', label: '线路 CSV', type: 'readonly' },
        { key: 'timetableSource', label: '时刻表 CSV', type: 'readonly' },
        { key: 'scheduleSource', label: '需求 CSV', type: 'readonly' }
      ]
    },
    {
      group: '后端无运行期入口', level: 'todo',
      rows: [
        { key: 'headwayPlan', label: '运行期发车间隔', type: 'readonly', note: '由时刻表 CSV 决定' },
        { key: 'formation', label: '运行期定员 / 编组', type: 'readonly', note: '由时刻表 CSV 决定' },
        { key: 'platformSafetyCapacity', label: '运行期站台容量', type: 'readonly', note: '由线路 CSV 决定' },
        { key: 'perturb', label: '扰动注入', type: 'readonly', note: '当前场景无入口' }
      ]
    }
  ];

  function initDraft() {
    if (S.draft && S.draft.__init) return;
    var trainCfg = (S.ds.config && S.ds.config.train) || {};
    var profile = (S.engine && S.engine.profile) || {};
    var interval = trainCfg.headwayS || trainCfg.serviceInterval || 200;
    S.draft = {
      __init: true,
      simSeconds: S.maxT,
      stationCount: S.n,
      stageSeconds: S.stageSec,
      traceFrom: profile.traceFrom != null ? profile.traceFrom : 300,
      traceTo: profile.traceTo != null ? profile.traceTo : 2400,
      stationCount: S.n,
      lineSource: shortSource((S.ds.config.line || {}).source || profile.line),
      timetableSource: shortSource((S.ds.config.train || {}).source || profile.timetable),
      scheduleSource: shortSource((S.engine && S.engine.profile || {}).schedule)
    };
  }
  function shortSource(v) {
    v = String(v || '—');
    return v.split(/[\\/]/).pop() || v;
  }
  function changedKeys() {
    var keys = ['simSeconds', 'stageSeconds', 'traceFrom', 'traceTo'];
    return keys.filter(function (k) {
      if (k === 'simSeconds') return +S.draft[k] !== S.maxT;
      if (k === 'stageSeconds') return +S.draft[k] !== S.stageSec;
      if (k === 'traceFrom') return +S.draft[k] !== (((S.engine || {}).profile || {}).traceFrom || 300);
      if (k === 'traceTo') return +S.draft[k] !== (((S.engine || {}).profile || {}).traceTo || 2400);
      return false;
    });
  }
  function runParams() {
    var p = { simSeconds: +S.draft.simSeconds || S.maxT };
    var ch = changedKeys();
    if (ch.indexOf('traceFrom') >= 0) p.traceFrom = +S.draft.traceFrom;
    if (ch.indexOf('traceTo') >= 0) p.traceTo = +S.draft.traceTo;
    if (ch.indexOf('stageSeconds') >= 0) p.stageSeconds = +S.draft.stageSeconds;
    return p;
  }

  var SCENARIO_SECTIONS = [
    { id: 'control', label: '仿真控制' },
    { id: 'line', label: '线路与交路' },
    { id: 'express', label: '快慢车' },
    { id: 'formation', label: '编组与折返' },
    { id: 'disturb', label: '扰动与异常' },
    { id: 'resolve', label: '冲突疏解' }
  ];

  function scenarioParams() {
    return (S.scenario && S.scenario.params) || [];
  }
  function scenarioParam(key) {
    return scenarioParams().filter(function (p) { return p.key === key; })[0] || null;
  }
  function scenarioSectionFor(p) {
    var key = p.key || '';
    if (key === 'simSeconds' || key === 'stageSeconds' || key === 'traceFrom' || key === 'traceTo') return 'control';
    if (key === 'lineId' || key === 'stationCount' || key === 'routing' || key === 'crossLine' || key === 'headwayPlan') return 'line';
    if (key === 'expressRatio' || key.indexOf('express') >= 0 || key === 'fastSlow') return 'express';
    if (key === 'formation' || key.indexOf('turnback') >= 0 || key === 'fleet') return 'formation';
    if (key === 'interruption' || key === 'skipAndEvacuate' || key === 'deviation' || key === 'sectionCapacityDrop' || key.indexOf('walk') >= 0) return 'disturb';
    if (key === 'conflictCheck' || key === 'autoResolve') return 'resolve';
    return 'control';
  }
  function scenarioDraft() {
    if (!S.scenarioDraft) {
      S.scenarioDraft = { values: {}, allowPartial: false };
      try {
        var saved = localStorage.getItem('orbit:scenario-draft');
        if (saved) S.scenarioDraft = JSON.parse(saved);
      } catch (e) {}
    }
    return S.scenarioDraft;
  }
  function scenarioValue(p) {
    var d = scenarioDraft();
    if (d.values && d.values[p.key] !== undefined) return d.values[p.key];
    return p.default;
  }
  function scenarioLevel(p) {
    if (p.level === 'ok') return '已支持';
    if (p.level === 'partial') return '部分支持';
    return '可配置';
  }
  function scenarioEditable(p) {
    return p.level === 'ok' || p.level === 'partial';
  }

  R.builder = {
    render: function (root) {
      // 场景编辑（app/scenario-deck.js）：六模块合图 + 参数橱窗 + 影响摘要 + 查看投影 / 提交推演
      if (OR.ScenarioDeck) return OR.ScenarioDeck.render(root);
      var draft = scenarioDraft();
      var sections = SCENARIO_SECTIONS.map(function (sec) {
        var params = scenarioParams().filter(function (p) { return scenarioSectionFor(p) === sec.id; });
        return { id: sec.id, label: sec.label, params: params };
      }).filter(function (sec) { return sec.params.length; });
      var currentSection = S.scenarioSection || sections[0].id;
      if (!sections.some(function (s) { return s.id === currentSection; })) currentSection = sections[0].id;
      S.scenarioSection = currentSection;

      function renderSummary() {
        var box = U.$('#scenSummary');
        if (!box) return;
        var changed = scenarioParams().filter(function (p) {
          var v = scenarioValue(p);
          return String(v) !== String(p.default);
        });
        var okChanged = changed.filter(function (p) { return p.level === 'ok'; });
        var partialChanged = changed.filter(function (p) { return p.level === 'partial'; });
        box.innerHTML =
          '<div class="scen-summary-hero"><b>' + changed.length + '</b><span>项变更</span></div>' +
          '<div class="scen-summary-line"><span>将下发</span><b>' + okChanged.length + ' ok</b></div>' +
          '<div class="scen-summary-line"><span>部分参数</span><b>' + partialChanged.length + ' partial</b></div>' +
          '<div class="scen-summary-line"><span>未保存草稿</span><b>' + (S.scenarioDirty ? '是' : '否') + '</b></div>' +
          '<div class="scen-summary-actions">' +
          '<button class="btn" id="scenExport">导出 JSON</button>' +
          '<button class="btn" id="scenImport">导入</button>' +
          '<button class="btn primary" id="scenApply">应用并新建作业</button></div>';
        U.on(box, 'click', '#scenExport', function () {
          OR.download('orbit-scenario.json', JSON.stringify({
            version: 1,
            generatedAt: new Date().toISOString(),
            dataset: S.ds && S.ds.meta ? S.ds.meta.generatedAt : null,
            params: scenarioParams().map(function (p) {
              return { key: p.key, value: scenarioValue(p), level: p.level };
            })
          }, null, 2), 'application/json');
        });
        U.on(box, 'click', '#scenImport', function () { U.$('#scenFile').click(); });
        U.on(box, 'click', '#scenApply', function () {
          var params = { simSeconds: +scenarioValue(scenarioParam('simSeconds') || { default: S.maxT }) || S.maxT };
          scenarioParams().forEach(function (p) {
            if (p.key === 'simSeconds') return;
            if (p.level === 'ok') params[p.key] = scenarioValue(p);
            else if (p.level === 'partial' && draft.allowPartial) params[p.key] = scenarioValue(p);
          });
          OR.confirmRun(params);
        });
        U.attachTips(box);
      }

      function renderSection() {
        var sec = sections.filter(function (s) { return s.id === currentSection; })[0];
        var host = U.$('#scenSection');
        if (!host) return;
        host.innerHTML = '<div class="scen-section-title"><span>' + U.esc(sec.label) + '</span>' +
          '<label class="scen-allow"><input type="checkbox" id="scenAllowPartial"' + (draft.allowPartial ? ' checked' : '') + '>允许下发部分生效参数</label></div>' +
          '<div class="scen-params">' + sec.params.map(function (p) {
            var level = scenarioLevel(p);
            var editable = scenarioEditable(p);
            var v = scenarioValue(p);
            var input;
            if (p.options && p.options.length) {
              input = '<select class="sel" data-scen-key="' + U.esc(p.key) + '"' + (editable ? '' : ' disabled') + '>' +
                p.options.map(function (o) { return '<option value="' + U.esc(o) + '"' + (String(o) === String(v) ? ' selected' : '') + '>' + U.esc(o) + '</option>'; }).join('') + '</select>';
            } else if (p.type === 'bool') {
              input = '<label class="switch-wrap"><input type="checkbox" data-scen-key="' + U.esc(p.key) + '"' + (v === true || v === 'true' ? ' checked' : '') + (editable ? '' : ' disabled') + '><span></span></label>';
            } else {
              input = '<input class="ptext" data-scen-key="' + U.esc(p.key) + '" type="' + (p.type === 'int' || p.type === 'number' ? 'number' : 'text') + '" value="' + U.esc(String(v == null ? '' : v)) + '"' + (editable ? '' : ' disabled') + '>';
            }
            return '<div class="scen-param ' + p.level + '"><div class="scen-param-h"><b>' + U.esc(p.label || p.key) + '</b>' +
              '<span class="scen-level ' + p.level + '">' + level + '</span></div>' +
              '<div class="scen-param-v">' + input + '</div>' +
              '<p>' + U.esc(p.why || p.wiredNote || '') + '</p></div>';
          }).join('') + '</div>';
        U.$$('[data-scen-key]', host).forEach(function (input) {
          input.addEventListener('change', function () {
            var key = input.getAttribute('data-scen-key');
            var val = input.type === 'checkbox' ? input.checked : input.value;
            draft.values[key] = val;
            S.scenarioDirty = true;
            saveScenarioDraft();
            renderSummary();
          });
        });
        U.$$('[data-scen-key]', host).forEach(function (input) {
          input.addEventListener('input', function () {
            var key = input.getAttribute('data-scen-key');
            draft.values[key] = input.value;
            S.scenarioDirty = true;
            saveScenarioDraft();
            renderSummary();
          });
        });
        var allow = U.$('#scenAllowPartial');
        if (allow) allow.addEventListener('change', function () {
          draft.allowPartial = allow.checked;
          S.scenarioDirty = true;
          saveScenarioDraft();
          renderSummary();
        });
      }

      function saveScenarioDraft() {
        try { localStorage.setItem('orbit:scenario-draft', JSON.stringify(draft)); } catch (e) {}
      }

      root.innerHTML = '<div class="scen-builder">' +
        '<nav class="scen-nav">' + sections.map(function (s) {
          return '<button data-scen-section="' + s.id + '" class="' + (s.id === currentSection ? 'on' : '') + '">' + s.label + '</button>';
        }).join('') + '</nav>' +
        '<main class="scen-main" id="scenSection"></main>' +
        '<aside class="scen-side" id="scenSummary"></aside>' +
        '<input type="file" id="scenFile" accept="application/json" hidden/>' +
        '</div>';
      renderSection();
      renderSummary();
      U.on(root, 'click', '[data-scen-section]', function (e, btn) {
        S.scenarioSection = btn.getAttribute('data-scen-section');
        OR.render();
      });
      U.$('#scenFile').addEventListener('change', function (e) {
        var file = e.target.files && e.target.files[0];
        if (!file) return;
        var reader = new FileReader();
        reader.onload = function () {
          try {
            var data = JSON.parse(reader.result);
            if (!data || !Array.isArray(data.params)) throw new Error('缺少 params 数组');
            draft.values = {};
            data.params.forEach(function (row) { draft.values[row.key] = row.value; });
            saveScenarioDraft();
            OR.toast('场景已导入', 'ok');
            OR.render();
          } catch (ex) { OR.toast('导入失败：' + ex.message, 'err'); }
        };
        reader.readAsText(file);
      });
      return {};
    }
  };

  R.params = {
    render: function (root) {
      initDraft();
      OR.setBoardActions('<button class="btn primary" id="draftIntervene">' + OR.icon('clock') +
        '在当前时刻设置干预</button><button class="btn" id="draftReset">重置基线草稿</button>');
      var intervene = U.$('#draftIntervene');
      if (intervene) intervene.addEventListener('click', function () { OR.Interventions.open(); });
      var reset = U.$('#draftReset');
      if (reset) reset.addEventListener('click', function () {
        S.draft = { __init: false };
        S.draft.__init = false;
        initDraft();
        OR.render();
      });

      var html = '<div class="params">';
      PARAM_DEFS.forEach(function (g) {
        html += '<div class="pgroup"><h4><span class="st ' + (g.level === 'ok' ? '' : g.level) + '"></span>' + g.group + '</h4>';
        g.rows.forEach(function (r) {
          var v = S.draft[r.key];
          if (r.type === 'readonly') {
            html += '<div class="prow readonly"><label>' + r.label + '</label><div class="val" title="' +
              U.esc(r.note || v) + '"><span>' + U.esc(v) + '</span>' +
              (r.unit ? '<span class="tag">' + r.unit + '</span>' : '') + '</div></div>';
          } else if (r.type === 'bool') {
            html += '<div class="prow"><label>' + r.label + '</label><div class="val"><span class="switch ' + (v ? 'on' : '') + '" data-bool="' + r.key + '"></span></div></div>';
          } else if (r.type === 'text') {
            html += '<div class="prow"><label>' + r.label + '</label><div class="val"><input class="ptext" data-text="' + r.key + '" value="' + U.esc(v || '') + '" placeholder="' + U.esc(r.placeholder || '') + '"/></div></div>';
          } else {
            var pct = (v - r.min) / (r.max - r.min) * 100;
            html += '<div class="prow"><label>' + r.label + '</label><div class="val"><span data-val="' + r.key + '">' + (r.fmt ? r.fmt(v) : v) + '</span><span class="tag">' + r.unit + '</span></div>' +
              '<input class="range" type="range" data-range="' + r.key + '" min="' + r.min + '" max="' + r.max + '" step="' + r.step + '" value="' + v + '" style="--p:' + pct + '%"/></div>';
          }
        });
        html += '</div>';
      });
      html += '</div>';

      root.innerHTML = '<div class="grid">' +
        T({ id: 'sim-params', cls: 's8', k: 'PARAMETERS', title: '参数矩阵 · 当前场景', src: 'O', body: 'simParams' }) +
        T({ id: 'sim-draft', cls: 's4', k: 'DRAFT', title: '草稿摘要', src: 'C', body: 'simDraft' }) +
        T({ id: 'sim-perturb', cls: 's7', k: 'PERTURB', title: '扰动时间轴', src: 'O', body: 'simPerturb' }) +
        T({ id: 'sim-pipeline', cls: 's5', k: 'PIPELINE', title: '运行管道', src: 'C', body: 'simPipeline' }) +
      '</div>';

      U.$('#simParams').innerHTML = html;

      // 绑定控件
      U.$$('[data-range]', U.$('#simParams')).forEach(function (input) {
        input.addEventListener('input', function () {
          var k = input.getAttribute('data-range');
          S.draft[k] = +input.value;
          input.style.setProperty('--p', ((input.value - input.min) / (input.max - input.min) * 100) + '%');
          var r = PARAM_DEFS.reduce(function (a, g) { return a.concat(g.rows); }, []).filter(function (x) { return x.key === k; })[0];
          var val = U.$('[data-val="' + k + '"]');
          if (val) val.textContent = r && r.fmt ? r.fmt(input.value) : input.value;
          renderDraftSummary();
        });
      });
      U.$$('[data-bool]', U.$('#simParams')).forEach(function (sw) {
        sw.addEventListener('click', function () {
          var k = sw.getAttribute('data-bool');
          S.draft[k] = !S.draft[k];
          sw.classList.toggle('on', !!S.draft[k]);
          renderDraftSummary();
        });
      });
      U.$$('[data-text]', U.$('#simParams')).forEach(function (inp) {
        inp.addEventListener('input', function () { S.draft[inp.getAttribute('data-text')] = inp.value; renderDraftSummary(); });
      });

      renderDraftSummary();
      renderPerturb();
      renderPipeline();

      fz('sim-params', '参数矩阵', 'SCENARIO PARAMETERS · 33 DECLARED', function (el) {
        var defs = (S.scenario && S.scenario.params) || [];
        el.style.overflow = 'auto';
        el.innerHTML = '<table class="mini-table"><thead><tr><th>参数</th><th>分组</th>' +
          '<th>接线状态</th><th>说明</th></tr></thead><tbody>' +
          defs.map(function (p) {
            return '<tr><td>' + U.esc(p.label || p.key) + '</td><td>' +
              U.esc(p.group || '—') + '</td><td>' + U.esc(p.wired || '—') +
              '</td><td>' + U.esc(p.wiredNote || p.warning || '—') + '</td></tr>';
          }).join('') + '</tbody></table>';
      });
      fz('sim-draft', '草稿摘要', 'DRAFT SUMMARY', function (el) {
        var ch = changedKeys();
        el.innerHTML = '<div style="padding:18px;display:flex;flex-direction:column;gap:12px">' +
          '<div class="insp-hero"><b>' + ch.length + '</b><span>项变更</span></div>' +
          (ch.length ? '<table class="mini-table"><thead><tr><th>参数</th><th>草稿值</th></tr></thead><tbody>' +
            ch.map(function (k) { return '<tr><td>' + k + '</td><td>' + U.esc(String(S.draft[k])) + '</td></tr>'; }).join('') +
            '</tbody></table>' : '<div class="empty"><b>未修改</b><span>关闭后用左侧滑杆调整</span></div>') +
          '</div>';
      });
      fz('sim-perturb', '扰动时间轴', 'PERTURBATION', function (el) { renderPerturb(el); });
      fz('sim-pipeline', '运行管道', 'PIPELINE', function (el) { renderPipeline(el); });

      return {};
    }
  };

  function renderDraftSummary() {
    var box = U.$('#simDraft');
    if (box) box.innerHTML = draftSummaryHTML(false);
    U.attachTips(box);
    var b = U.$('#draftRun');
    if (b) b.addEventListener('click', function () {
      OR.confirmRun(runParams());
    });
    var df = U.$('#draftFocus');
    if (df) df.addEventListener('click', function () { OR.focus('sim-draft'); });
  }
  function draftSummaryHTML(big) {
    var ch = changedKeys();
    var warn = +S.draft.stationCount !== S.n;
    return '<div style="display:flex;flex-direction:column;gap:10px;height:100%;padding:12px 13px">' +
      '<div class="insp-hero"><b>' + ch.length + '</b><span>项变更 / ' + (S.scenario ? S.scenario.params.length : 33) + ' 项声明</span></div>' +
      '<div class="insp-bar"><i style="width:' + Math.min(100, ch.length * 8) + '%"></i></div>' +
      '<div class="insp-sec">基准场景</div>' +
      '<div class="insp-kv">' +
        '<span>发车间隔</span><b>' + ((S.ds.config.train &&
          (S.ds.config.train.headwayS || S.ds.config.train.serviceInterval)) || 200) + ' s</b>' +
        '<span>列车定员</span><b>' + U.int((S.ds.config.train && S.ds.config.train.capacity) || 2000) + '</b>' +
        '<span>车底 需求 / 投入</span><b>' + ((S.ds.scenario.constraints && S.ds.scenario.constraints.fleetRequired) || '—') + ' / ' + ((S.ds.scenario.constraints && S.ds.scenario.constraints.fleetUsed) || '—') + '</b>' +
      '</div>' +
      '<div class="stack" style="padding:0;gap:5px;overflow:hidden">' +
        (ch.length ? ch.slice(0, big ? 12 : 5).map(function (k) {
          return '<div class="citem"><span class="sev medium"></span><b>' + k + '</b><span>' + U.esc(String(S.draft[k])) + '</span></div>';
        }).join('') : '<div class="empty" style="height:auto;padding:8px 0"><b>未修改</b><span>拖动左侧滑杆开始</span></div>') +
      '</div>' +
      (warn ? '<div style="font-size:8.5px;color:#ffb86b;line-height:1.5">草稿站数与当前数据集 ' +
        S.n + ' 站不同；应用后会按新拓扑重新运行。</div>' : '') +
      '<div style="margin-top:auto;display:flex;gap:6px">' +
        '<button class="btn primary" id="draftRun">' + OR.icon('bolt') + '应用并重跑</button>' +
        '<button class="btn" id="draftFocus">查看差异</button>' +
      '</div></div>';
  }

  function renderPerturb(target) {
    var host = target || U.$('#simPerturb');
    if (!host) return;
    var log = (S.ds && S.ds.perturbLog) || [];
    var injected = (S.ds.events && S.ds.events.perturbInjected) || 0;
    var slots = [
      { n: '行车中断', d: '--interrupt', on: false },
      { n: '跳站', d: '--skip', on: false },
      { n: '紧急疏散', d: '--evacuate', on: false }
    ];
    var ticks = '';
    [0, .25, .5, .75, 1].forEach(function (p) {
      ticks += '<div class="ptick" style="left:' + (p * 100) + '%"></div>' +
        '<div class="plabel" style="left:' + (p * 100) + '%">' + U.clock(S.maxT * p).slice(0, 5) + '</div>';
    });
    host.innerHTML = '<div class="perturb">' +
      '<div class="perturb-top"><div class="pcount"><b>' + injected + '</b><span>本次注入</span></div>' +
        '<div class="pmeta">perturbLog ' + log.length + ' 条 · 事件数 ' + U.int((S.ds.events && S.ds.events.perturbRequested) || 0) + '</div></div>' +
      '<div class="pline"><div class="ptrack"></div>' + ticks + '</div>' +
      '<div class="pslots">' + slots.map(function (s) {
        return '<div class="pslot"><span class="dot' + (s.on ? ' warn' : '') + '"></span><b>' + s.n + '</b><span>' + (s.on ? '已注入' : '未使用') + '</span></div>';
      }).join('') + '</div>' +
      '</div>';
  }

  function renderPipeline(target) {
    var host = target || U.$('#simPipeline');
    if (!host) return;
    var steps = [
      { n: '需求表', s: 'done', t: U.int(S.ds.flow ? S.ds.flow.byStartStation ? Object.keys(S.ds.flow.byStartStation).length : 0 : 0) + ' 站' },
      { n: 'nt 单后端', s: 'done', t: (S.composition && S.composition.elapsed ? S.composition.elapsed.toFixed(1) + 's' : '单次推演') },
      { n: '数据集', s: 'done', t: (S.ds.meta && S.ds.meta.composition && S.ds.meta.composition.status) || 'ok' },
      { n: '数据集', s: 'done', t: U.bytes((S.engine && S.engine.dataset && S.engine.dataset.size) || 0) }
    ];
    host.innerHTML = '<div style="display:flex;flex-direction:column;justify-content:center;height:100%;padding:10px 14px;gap:0">' +
      steps.map(function (st, i) {
        return '<div style="display:flex;gap:10px;align-items:flex-start">' +
          '<div style="display:flex;flex-direction:column;align-items:center;width:16px">' +
            '<span style="width:8px;height:8px;border-radius:50%;background:' + (st.s === 'done' ? '#3ddc97' : '#ffb86b') + ';box-shadow:0 0 8px ' + (st.s === 'done' ? 'rgba(61,220,151,.6)' : 'rgba(255,184,107,.6)') + '"></span>' +
            (i < steps.length - 1 ? '<span style="flex:1;width:1px;min-height:26px;background:linear-gradient(rgba(61,220,151,.35),rgba(255,255,255,.04))"></span>' : '') +
          '</div>' +
          '<div style="display:flex;justify-content:space-between;flex:1;padding-bottom:10px">' +
            '<span style="font-size:10px;color:#e8edf7">' + st.n + '</span>' +
            '<span style="font-size:8.5px;color:#5b6479">' + U.esc(String(st.t)) + '</span>' +
          '</div></div>';
      }).join('') +
      '<div style="margin-top:6px;font-size:8px;color:#5b6479">运行进度、日志与产物可在作业控制台查看</div>' +
      '</div>';
  }

  /* ========================================================================
     对比
     ===================================================================== */
  R.compare = {
    render: function (root) {
      ensureCompare();
      var rows = compareRows();
      root.innerHTML = '<div class="grid">' +
        T({ id: 'cmp-main', cls: 's8', k: 'BASELINE', title: '当前结果 vs 选定基线', src: 'C', body: 'cmpMain' }) +
        T({ id: 'cmp-side', cls: 's4', k: 'SELECT', title: '基线与差值', src: 'C', body: 'cmpSide' }) +
        T({ id: 'cmp-pair', cls: 's12', k: 'ABSOLUTE', title: '绝对指标', src: 'P', body: 'cmpPair' }) +
      '</div>';
      U.$('#cmpSide').innerHTML = snapshotPanel();
      bindSnapshotPanel();
      renderCompareMain(rows);
      U.$('#cmpPair').innerHTML = absolutePanel(rows);
      fz('cmp-main', '当前结果 vs 基线', 'BASELINE COMPARISON', function (el) {
        el.innerHTML = '<div class="dumbbell">' + dumbbells(rows) + '</div>';
      });
      fz('cmp-side', '命名快照', 'SNAPSHOTS', function (el) {
        el.innerHTML = snapshotPanel(true);
      });
      fz('cmp-pair', '绝对指标', 'CURRENT VALUES', function (el) { el.innerHTML = absolutePanel(rows); });
      return {};
    }
  };

  function snapshotPanel(big) {
    var snaps = compatibleSnapshots();
    var selected = S.compare && S.compare.baseline && S.compare.baseline.id;
    var isProj = !!(OR.ResultSource && OR.ResultSource.isProjection());
    var rows = compareRows();
    var st = OR.ResultSource ? OR.ResultSource.stats() : S.stats;
    return '<div style="padding:12px 13px;display:flex;flex-direction:column;gap:10px;height:100%">' +
      '<div class="insp-sec">选择基线快照 <em class="cmp-kind-tag ' + (isProj ? 'proj' : 'actual') + '">' + (isProj ? '投影 ↔ 投影' : '实测 ↔ 实测') + '</em></div>' +
      '<select class="sel" id="cmpBaselineSel" style="width:100%">' +
        '<option value="">' + (snaps.length ? '请选择…' : (isProj ? '暂无投影基线' : '还没有命名快照')) + '</option>' +
        snaps.map(function (s) {
          return '<option value="' + U.esc(s.id) + '"' + (selected === s.id ? ' selected' : '') + '>' +
            U.esc(s.name) + (s.baseline ? ' · 默认场景' : (s.local ? ' · 场景投影' : ' · 实测基线')) + ' · ' + U.esc(s.createdAt || '') + '</option>';
        }).join('') + '</select>' +
      '<button class="btn primary" id="cmpCreateSnap">' + OR.icon('database') +
        (isProj ? '将当前投影设为基线' : '将本次运行设为基线') + '</button>' +
      (rows.length ? '<div class="insp-sec" style="margin-top:4px">变化摘要</div>' +
        '<div class="insp-kv">' + rows.slice(0, 6).map(function (r) {
          var cls = better(r.key, r.delta) ? 'db-delta up' : 'db-delta down';
          return '<span>' + U.esc(r.label) + '</span><b class="' + cls + '">' +
            (r.delta == null ? '—' : U.signed(r.delta, 1)) + '</b>';
        }).join('') + '</div>' : '') +
      '<div style="margin-top:auto;font-size:10px;color:#7f98ac">当前：' + U.int(st.totalDeparted) +
        ' 出站 · ' + U.int(st.totalAbandoned) + ' 弃乘 · ' +
        U.dec(st.averageWaitTime, 1) + ' s 平均候车</div></div>';
  }

  function bindSnapshotPanel() {
    var sel = U.$('#cmpBaselineSel');
    if (sel) sel.addEventListener('change', function () {
      var id = this.value;
      if (!id) { S.compare = null; OR.render(); return; }
      var snap = compatibleSnapshots().filter(function (s) { return s.id === id; })[0];
      if (!snap) { OR.toast('未找到该基线', 'err'); return; }
      S.compare = { baseline: snap, rows: [] };
      OR.render();
    });
    var btn = U.$('#cmpCreateSnap');
    if (btn) btn.addEventListener('click', function () {
      var name = window.prompt('基线名称', '基线 · ' + String(S.generatedAt || '').slice(0, 16));
      if (!name) return;
      if (OR.ResultSource && OR.ResultSource.isProjection()) {
        var snap = saveLocalSnapshot(name);
        S.compare = { baseline: snap, rows: [] };
        OR.toast('已保存场景投影基线：' + name, 'ok');
        OR.render();
        return;
      }
      OR.postJSON('/api/snapshots', { name: name, note: '从 ORBIT 对比页创建' }).then(function (j) {
        if (!j || !j.ok) throw new Error((j && j.error) || '创建失败');
        S.snapshots = [j.snapshot].concat(S.snapshots || []);
        S.compare = { baseline: j.snapshot, rows: [] };
        OR.toast('已保存基线：' + name, 'ok');
        OR.render();
      }).catch(function (e) { OR.toast(e.message, 'err'); });
    });
  }

  function renderCompareMain(rows) {
    var host = U.$('#cmpMain');
    if (!host) return;
    if (!rows.length) {
      host.innerHTML = '<div class="empty" style="height:100%"><b>尚未选择有效基线</b>' +
        '<span>选择已有基线，或将当前运行保存为基线。</span></div>';
      return;
    }
    host.innerHTML = '<div class="dumbbell">' + dumbbells(rows) + '</div>';
  }

  function dumbbells(rows) {
    return rows.map(function (r) {
      var b = Number(r.baseline), c = Number(r.current);
      var min = Math.min(b, c), max = Math.max(b, c), span = Math.max(max - min, Math.abs(max) * .05, 1);
      var lo = Math.max(0, min - span * .2), hi = max + span * .2;
      var p1 = (b - lo) / Math.max(hi - lo, 1) * 100;
      var p2 = (c - lo) / Math.max(hi - lo, 1) * 100;
      var good = better(r.key, r.delta);
      return '<div class="db-row"><span class="db-label">' + U.esc(r.label) + '</span>' +
        '<span class="db-track"><i class="db-base" style="left:' + p1 + '%" title="基线 ' + b + '"></i>' +
        '<i class="db-now" style="left:' + p2 + '%" title="本次 ' + c + '"></i></span>' +
        '<span class="db-value"><b>' + U.int(c) + '</b>' +
          (r.delta == null ? '—' : '<span class="db-delta ' + (good ? 'up' : 'down') + '">' +
            U.signed(r.delta, 1) + '</span>') + '</span></div>';
    }).join('');
  }

  function better(key, delta) {
    if (delta == null) return true;
    if (key === 'totalDeparted' || key === 'trainCount') return delta >= 0;
    return delta <= 0;
  }

  function absolutePanel(rows) {
    var st = OR.ResultSource ? OR.ResultSource.stats() : S.stats;
    var metrics = [
      ['完成出站', st.totalDeparted, '人'],
      ['弃乘', st.totalAbandoned, '人'],
      ['平均候车', st.averageWaitTime, 's'],
      ['平均行程', st.averageTravelTime, 's'],
      ['峰值载客', st.peakOnboard, '人'],
      ['列车数', st.trainCount, '列']
    ];
    return '<div class="meters">' + metrics.map(function (x, i) {
      var r = rows[i] || {};
      return '<div class="meter"><span>' + x[0] + '</span><div class="bar"><i style="width:' +
        (r.current != null && Math.max(r.current, r.baseline || 0) ? Math.min(100,
          r.current / Math.max(r.current, r.baseline || 1) * 100) : 0) +
        '%"></i></div><b>' + U.int(x[1]) + ' ' + x[2] + '</b></div>';
    }).join('') + '</div>';
  }

  function sourceFields(big) {
    var groups = [
      { tag: 'P', title: '乘客字段 · nt 同次推演', items: ['stats', 'flow', 'stationFlow', 'series', 'traceMeta', 'groups'] },
      { tag: 'O', title: '列车字段 · nt 同次推演', items: ['trainRecords', 'timetable', 'events', 'config.line/train'] },
      { tag: 'C', title: '前端推导', items: ['完成率', '弃乘率', '满载率', '比较差值'] }
    ];
    return '<div class="srcmap" style="' + (big ? 'padding:20px' : '') + '">' + groups.map(function (g) {
      return '<div class="srcmap-col"><div class="srcmap-h">' + g.title + '</div>' +
        g.items.map(function (i) { return '<span class="srcmap-item">' + U.esc(i) + '</span>'; }).join('') +
        '</div>';
    }).join('') + '</div>';
  }

  /* ========================================================================
     诊断
     ===================================================================== */
  R.diagnose = {
    render: function (root) {
      ensureCompare();
      var isProj = !!(OR.ResultSource && OR.ResultSource.isProjection());
      var conflicts = isProj && OR.ResultSource.conflicts ? OR.ResultSource.conflicts() : (S.conflicts || {});
      var items = (conflicts.items || []).map(function (c) {
        var src = conflictSource(c, isProj);
        return Object.assign({}, c, { sourceLabel: src.label, sourceTip: src.tip, sourceKind: src.kind });
      });
      var counts = conflicts.counts || {};
      var rows = compareRows();

      root.innerHTML = '<div class="grid">' +
        T({ id: 'dia-signals', cls: 's7', k: 'CONSTRAINTS', title: '约束信号矩阵 · 7 类', src: 'C', body: 'diaSignals' }) +
        T({ id: 'dia-list', cls: 's5', k: 'FINDINGS', title: '冲突与处置', src: 'C', body: 'diaList' }) +
        T({ id: 'dia-delta', cls: 's6', k: 'SERVICE', title: '服务指标差异', src: 'C', body: 'diaDelta' }) +
        T({ id: 'dia-report', cls: 's6', k: 'REPORT', title: '报告摘要', src: 'C', body: 'diaReport' }) +
      '</div>';

      var groups = OR.conflictGroups(items);
      OR.charts.signals(U.$('#diaSignals'), groups);
      U.on(U.$('#diaSignals'), 'click', '.signal', function (e, el) {
        var code = el.getAttribute('data-c');
        var item = items.filter(function (x) { return x.code === code; })[0];
        if (item) OR.inspect('constraint', item);
      });

      U.$('#diaList').innerHTML = '<div class="stack">' + items.map(function (c) {
        var sev = { ok: '正常', medium: '中等', high: '高', na: '规划', nodata: '无记录' }[c.severity] || c.severity;
        if ((c.code === 'C5' || c.code === 'C6') && c.severity === 'na') sev = '待校核';
        var srcCls = c.sourceKind === 'estimate' ? 'estimate' : (c.sourceKind === 'pending' ? 'pending' : (c.sourceKind === 'data' ? 'data' : 'static'));
        return '<div class="citem" data-c="' + c.code + '" style="cursor:pointer">' +
          '<span class="sev ' + c.severity + '"></span>' +
          '<div style="min-width:0"><b>' + c.code + ' · ' + U.esc(c.category) + ' <em class="dia-src ' + srcCls + '" title="' + U.esc(c.sourceTip) + '">' + U.esc(c.sourceLabel) + '</em></b>' +
          '<div style="font-size:8px;color:#5b6479;white-space:nowrap;overflow:hidden;text-overflow:ellipsis">' + U.esc(c.detail) + '</div></div>' +
          '<span>' + sev + '</span></div>';
      }).join('') + '</div>';
      U.on(U.$('#diaList'), 'click', '.citem', function (e, el) {
        var item = items.filter(function (x) { return x.code === el.getAttribute('data-c'); })[0];
        if (item) OR.inspect('constraint', item);
      });

      U.$('#diaDelta').innerHTML = rows.length ? '<div class="meters">' + rows.slice(0, 6).map(function (r) {
        var pct = Math.min(100, Math.abs(r.deltaPct || 0) / 20 * 100);
        return '<div class="meter"><span>' + U.esc(r.label.replace('（s）', '')) + '</span>' +
          '<div class="bar"><i class="' + ((r.deltaPct || 0) < 0 ? 'alt' : '') + '" style="width:' + pct + '%"></i></div>' +
          '<b>' + U.signed(r.deltaPct, 1) + '%</b></div>';
      }).join('') + '</div>' : '<div class="empty" style="height:100%"><b>选择基线查看差异</b><span>在方案对比中选择基线后，此处展示服务指标差异。</span></div>';

      var secs = reportSections();
      U.$('#diaReport').innerHTML = '<div class="report-grid">' + secs.slice(0, 6).map(function (s, i) {
        return '<div class="report-card" data-sec="' + i + '"><span class="rc-k">' + U.esc(s.id) + '</span>' +
          '<b>' + U.esc(s.title) + '</b><span class="rc-n">' + (s.rows ? s.rows.length : 0) + ' 行</span></div>';
      }).join('') + '</div>';
      U.on(U.$('#diaReport'), 'click', '.report-card', function (e, el) {
        var s = secs[+el.getAttribute('data-sec')];
        if (s) showReportSection(s);
      });

      fz('dia-signals', '约束信号矩阵', '7 CONSTRAINTS', function (el) {
        el.innerHTML = '<div style="position:absolute;inset:0;padding:10px"><div id="fz-dia-sig" style="position:relative;height:180px"></div>' +
          '<div class="stack" style="position:absolute;left:10px;right:10px;top:200px;bottom:10px">' + items.map(function (c) {
            return '<div class="citem"><span class="sev ' + c.severity + '"></span><b>' + c.code + ' · ' + U.esc(c.category) + '</b><span>' + c.severity + '</span></div>';
          }).join('') + '</div></div>';
        OR.charts.signals(U.$('#fz-dia-sig'), groups);
      });
      fz('dia-list', '冲突与处置', 'FINDINGS', function (el) {
        el.innerHTML = '<div class="stack" style="padding:0">' + items.map(function (c) {
          var srcCls = c.sourceKind === 'estimate' ? 'estimate' : (c.sourceKind === 'pending' ? 'pending' : (c.sourceKind === 'data' ? 'data' : 'static'));
          var sevLabel = { ok: '正常', medium: '中等', high: '高', na: ((c.code === 'C5' || c.code === 'C6') ? '待校核' : '规划'), nodata: '无记录' }[c.severity] || c.severity;
          return '<div class="citem" style="padding:10px"><span class="sev ' + c.severity + '"></span><div><b>' + c.code + ' · ' + U.esc(c.category) + ' <em class="dia-src ' + srcCls + '" title="' + U.esc(c.sourceTip) + '">' + U.esc(c.sourceLabel) + '</em></b>' +
            '<div style="font-size:9px;color:#8a94ab;margin-top:4px;line-height:1.5">' + U.esc(c.detail) + '</div>' +
            (c.advice && c.advice !== '—' ? '<div style="font-size:9px;color:#5ce1ff;margin-top:3px">建议：' + U.esc(c.advice) + '</div>' : '') +
            '</div><span>' + U.esc(sevLabel) + '</span></div>';
        }).join('') + '</div>';
      });
      fz('dia-delta', '服务指标差异', 'SERVICE DELTA', function (el) {
        el.innerHTML = '<div class="meters" style="padding:20px">' + rows.map(function (r) {
          var pct = Math.min(100, Math.abs(r.deltaPct || 0) / 20 * 100);
          return '<div class="meter"><span>' + U.esc(r.label) + '</span><div class="bar"><i style="width:' + pct + '%"></i></div><b>' + U.signed(r.deltaPct, 1) + '%</b></div>';
        }).join('') + '</div>';
      });
      fz('dia-report', '报告摘要', 'REPORT SECTIONS', function (el) { el.innerHTML = U.$('#diaReport').innerHTML; });
      U.attachTips(root);

      return {};
    }
  };

  function showReportSection(sec) {
    var mask = U.$('#focusMask'), panel = U.$('#focusPanel');
    panel.innerHTML = '<div class="focus-h"><span class="t">' + U.esc(sec.title) + '</span><span class="s">REPORT</span>' +
      '<div class="x"><button class="icon-btn" data-close-focus>' + OR.icon('close') + '</button></div></div>' +
      '<div class="focus-b"><div style="position:absolute;inset:14px;overflow:auto"><table class="mini-table">' +
      '<thead><tr><th style="width:38%">字段</th><th>值</th></tr></thead><tbody>' +
      (sec.rows || []).map(function (r) {
        return '<tr><td>' + U.esc(r.label) + '</td><td style="color:#d7dfef">' + U.esc(r.value != null ? r.value : (r.ops + ' / ' + r.passenger)) + '</td></tr>';
      }).join('') + '</tbody></table></div></div>' +
      '<div class="focus-foot"><span>' +
        (OR.ResultSource && OR.ResultSource.isProjection()
          ? '场景投影 · 即时计算'
          : '报告生成于 ' + U.esc((S.report && S.report.reportGeneratedAt) || '—')) +
      '</span></div>';
    mask.classList.add('open');
    mask.setAttribute('aria-hidden', 'false');
    if (OR.beginFocus) OR.beginFocus();
    U.attachTips(panel);
  }
})();
