/* ============================================================================
   interventions.js - 时间锚点参数草稿
   ========================================================================== */
(function () {
  'use strict';
  var OR = window.OR, U = OR.U, S = OR.S;
  var KEY = 'orbit:interventions:v1';
  var drafts = [];
  var initialized = false;

  function draftStore() {
    if (OR.ScenarioDeck && OR.ScenarioDeck.ensureDraft) {
      try { return OR.ScenarioDeck.ensureDraft(); } catch (e) {}
    }
    if (!S.scenarioDraft) S.scenarioDraft = { __v: 3, values: {}, trainActions: [], paramActions: [] };
    if (!Array.isArray(S.scenarioDraft.paramActions)) S.scenarioDraft.paramActions = [];
    return S.scenarioDraft;
  }

  function persistDraft() {
    if (OR.ScenarioDeck && OR.ScenarioDeck.persistDraft) {
      try { return OR.ScenarioDeck.persistDraft(); } catch (e) {}
    }
    try { localStorage.setItem('orbit:scenario-v3', JSON.stringify(S.scenarioDraft)); return true; } catch (e) { return false; }
  }

  function notifyScenario() {
    if (OR.ScenarioDeck && OR.ScenarioDeck.draftChanged) {
      try { OR.ScenarioDeck.draftChanged(); } catch (e) {}
    }
  }

  function load() {
    var d = draftStore();
    if (d && Array.isArray(d.paramActions) && d.paramActions.length) {
      drafts = d.paramActions.map(function (x) { return Object.assign({}, x); });
      return;
    }
    // 旧独立草稿迁移：只在场景草稿中没有时间点参数时读取一次，随后移除旧 key。
    try {
      var raw = localStorage.getItem(KEY);
      var legacy = raw ? JSON.parse(raw) : null;
      if (raw) {
        if (Array.isArray(legacy) && legacy.length) {
          drafts = legacy;
          d.paramActions = legacy.slice();
          persistDraft();
        } else {
          drafts = [];
        }
        try { localStorage.removeItem(KEY); } catch (e2) {}
      } else {
        drafts = [];
      }
    } catch (e) {
      drafts = [];
    }
  }

  function save() {
    var d = draftStore();
    d.paramActions = drafts.map(function (x) { return Object.assign({}, x); });
    persistDraft();
    notifyScenario();
    return true;
  }

  function catalog() {
    return (S.scenario && S.scenario.params) || [];
  }

  function paramByKey(key) {
    return catalog().filter(function (p) { return p.key === key; })[0] || null;
  }

  function isSupported(p) {
    return !!p;
  }

  function scopeSupport(p) {
    return ['line', 'station', 'train'];
  }

  function timingSupport(p) {
    return true;
  }

  function scopeOptionsHTML(p) {
    var supported = scopeSupport(p);
    var map = [
      ['line', '全线路'],
      ['station', '车站'],
      ['train', '列车']
    ];
    return map.map(function (pair) {
      return '<option value="' + pair[0] + '"' +
        (supported.indexOf(pair[0]) < 0 ? ' disabled' : '') + '>' +
        pair[1] + '</option>';
    }).join('');
  }

  function renderScopeOptions() {
    var p = paramByKey((U.$('#ivParam') || {}).value) || catalog()[0] || null;
    var sel = U.$('#ivScopeType');
    if (!sel) return;
    var current = sel.value || (p ? scopeSupport(p)[0] : 'line');
    sel.innerHTML = scopeOptionsHTML(p);
    var allowed = scopeSupport(p);
    if (allowed.indexOf(current) < 0) current = allowed[0] || 'line';
    sel.value = current;
    var wrap = U.$('#ivScopeIdWrap');
    var sid = U.$('#ivScopeId');
    if (wrap) wrap.classList.toggle('muted-field', current === 'line');
    if (sid) {
      sid.disabled = current === 'line';
      sid.placeholder = current === 'station' ? '例如 5' : '例如 1004';
    }
    var endWrap = U.$('#ivEndWrap');
    if (endWrap) endWrap.classList.toggle('muted-field', !timingSupport(p));
  }

  function scopeLabel(d) {
    if (!d) return '-';
    if (d.scopeType === 'line') return '全线路';
    if (d.scopeType === 'station') return '站台 ' + String(d.scopeId || '').padStart(2, '0');
    if (d.scopeType === 'train') return '列车 #' + d.scopeId;
    return d.scopeType || '-';
  }

  function normalizeValue(p, value) {
    if (!p) return value;
    if (p.type === 'bool') return value === true || value === 'true';
    if (p.type === 'int' || p.type === 'number') {
      var n = Number(value);
      return isFinite(n) ? n : value;
    }
    return value;
  }

  function valueInput(p, value) {
    if (!p) return '<input class="ptext" id="ivValue" disabled/>';
    var v = value == null ? p.default : value;
    if (p.type === 'bool') {
      return '<select class="sel" id="ivValue"><option value="true"' + (v === true || v === 'true' ? ' selected' : '') +
        '>true</option><option value="false"' + (v === false || v === 'false' ? ' selected' : '') + '>false</option></select>';
    }
    if (p.options && p.options.length) {
      return '<select class="sel" id="ivValue">' + p.options.map(function (o) {
        return '<option value="' + U.esc(o) + '"' + (String(o) === String(v) ? ' selected' : '') + '>' + U.esc(o) + '</option>';
      }).join('') + '</select>';
    }
    var type = (p.type === 'int' || p.type === 'number') ? 'number' : 'text';
    return '<input class="ptext" id="ivValue" type="' + type + '" value="' + U.esc(String(v == null ? '' : v)) + '"/>';
  }

  function renderForm() {
    var host = U.$('#ivFormHost');
    if (!host) return;
    var p = paramByKey((U.$('#ivParam') || {}).value) || catalog()[0] || null;
    var current = p ? p.default : '';
    host.innerHTML =
      '<div class="iv-original"><span>默认值</span><b>' + U.esc(String(current)) + '</b><em>' + U.esc((p && p.unit) || '') + '</em></div>' +
      '<label class="iv-field"><span>新值</span>' + valueInput(p, current) + '</label>' +
      '<div class="iv-capability ' + (isSupported(p) ? 'ok' : 'warn') + '">' +
        '<b>可保存为时间锚点草稿</b><p>设定生效时间后，可在场景中调整对应参数并提交推演。</p></div>';
    var value = U.$('#ivValue');
    if (value) value.disabled = false;
  }

  function renderList() {
    var host = U.$('#ivList');
    if (!host) return;
    var count = U.$('#ivCount');
    if (count) count.textContent = String(drafts.length);
    if (!drafts.length) {
      host.innerHTML = '<div class="iv-empty"><span>NO DRAFTS</span><b>还没有时间锚点草稿</b><p>在上方选择范围内参数，设置生效时间后保存。</p></div>';
      return;
    }
    host.innerHTML = drafts.slice().sort(function (a, b) { return a.effectiveAt - b.effectiveAt; }).map(function (d) {
      return '<article class="iv-item ' + (d.enabled === false ? 'off' : '') + '" data-iv="' + U.esc(d.id) + '">' +
        '<div class="iv-item-h"><span class="iv-time">T+' + OR.Time.clock(d.effectiveAt) + '</span>' +
        '<em class="' + (isSupported(paramByKey(d.key)) ? 'ok' : 'warn') + '">' + U.esc(scopeLabel(d)) + '</em></div>' +
        '<h4>' + U.esc(d.label || d.key) + '</h4>' +
        '<div class="iv-change"><span>' + U.esc(String(d.oldValue)) + '</span><i>→</i><b>' + U.esc(String(d.newValue)) +
        '</b><em>' + U.esc(d.unit || '') + '</em></div>' +
      '<p>' + U.esc(d.note || '时间锚点草稿') + '</p>' +
        '<div class="iv-item-f"><span class="iv-state">未运行</span>' +
        '<button class="icon-btn" data-iv-toggle title="' + (d.enabled === false ? '启用' : '停用') + '">' +
        OR.icon(d.enabled === false ? 'play' : 'pause') + '</button>' +
        '<button class="icon-btn" data-iv-copy title="复制">' + OR.icon('layers') + '</button>' +
        '<button class="icon-btn danger" data-iv-delete title="删除">' + OR.icon('close') + '</button></div>' +
        '</article>';
    }).join('');
  }

  function formPayload() {
    var scopeType = (U.$('#ivScopeType') || {}).value || 'line';
    var scopeId = scopeType === 'line' ? 'line' : +(U.$('#ivScopeId') || {}).value;
    return {
      effectiveAt: OR.Time.parse((U.$('#ivEffective') || {}).value, S.t),
      endAt: (U.$('#ivEnd') || {}).value ? OR.Time.parse((U.$('#ivEnd') || {}).value, S.t) : null,
      scopeType: scopeType,
      scopeId: scopeId,
      key: (U.$('#ivParam') || {}).value,
      newValue: (U.$('#ivValue') || {}).value,
      note: (U.$('#ivNote') || {}).value
    };
  }

  function validate(input) {
    var errors = [], warnings = [];
    var p = paramByKey(input.key);
    if (!p) errors.push('请选择参数');
    if (input.effectiveAt > S.maxT) errors.push('生效时间超过仿真终点');
    if (input.endAt != null && input.endAt <= input.effectiveAt) errors.push('结束时间必须晚于生效时间');
    if (input.scopeType === 'station' && (!(input.scopeId >= 1) || input.scopeId > S.n)) errors.push('站台编号无效');
    if (input.scopeType === 'train' && !(input.scopeId > 0)) errors.push('请输入有效列车编号');
    if (p && (p.type === 'int' || p.type === 'number') && !isFinite(Number(input.newValue))) errors.push('新值必须是数字');
    var duplicate = drafts.some(function (d) {
      return d.enabled !== false && d.key === input.key && d.effectiveAt === input.effectiveAt &&
        d.scopeType === input.scopeType && String(d.scopeId) === String(input.scopeId);
    });
    if (duplicate) errors.push('同一时间、范围和参数已经存在草稿');
    return { ok: !errors.length, errors: errors, warnings: warnings, param: p };
  }

  function create(input) {
    var check = validate(input);
    if (!check.ok) return check;
    var p = check.param;
    var d = {
      id: 'iv-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 6),
      effectiveAt: Math.round(input.effectiveAt),
      endAt: input.endAt == null ? null : Math.round(input.endAt),
      scopeType: input.scopeType,
      scopeId: input.scopeId,
      key: input.key,
      label: p.label || p.key,
      oldValue: p.default,
      newValue: normalizeValue(p, input.newValue),
      unit: p.unit || '',
      note: input.note || '',
      enabled: true,
      status: 'draft',
      createdAt: new Date().toISOString()
    };
    drafts.push(d);
    save();
    OR.Time.rebuildEvents();
    renderList();
    return { ok: true, draft: d, warnings: check.warnings };
  }

  function open() {
    OR.Time.pause({ silent: true });
    S.inspectorMode = 'intervention';
    var el = U.$('#inspector');
    if (!el) return;
    var params = catalog();
    var paramOptions = params.map(function (p) {
      return '<option value="' + U.esc(p.key) + '"' + (!isSupported(p) ? ' disabled' : '') + '>' +
        U.esc(p.label || p.key) + '</option>';
    }).join('');
    var defaultKey = (params.filter(isSupported)[0] || params[0] || {}).key || '';
    el.innerHTML =
      '<div class="iv-shell">' +
        '<div class="insp-h"><div><span class="t">参数干预</span><em>TIME ANCHOR</em></div>' +
        '<button class="icon-btn" data-i-close>' + OR.icon('close') + '</button></div>' +
      '<div class="iv-hero"><span>冻结时刻</span><b>T+' + OR.Time.clock(S.t) + '</b><em>时间锚点</em></div>' +
        '<form id="ivForm" class="iv-form">' +
          '<div class="iv-time-grid">' +
            '<label class="iv-field"><span>生效时间</span><input class="ptext" id="ivEffective" value="' + OR.Time.clock(S.t) + '"/></label>' +
            '<label class="iv-field" id="ivEndWrap"><span>结束时间（可选）</span><input class="ptext" id="ivEnd" placeholder="持续至仿真结束"/></label>' +
          '</div>' +
          '<div class="iv-time-grid">' +
            '<label class="iv-field"><span>影响范围</span><select class="sel" id="ivScopeType">' +
              scopeOptionsHTML(params.filter(isSupported)[0] || params[0] || null) + '</select></label>' +
            '<label class="iv-field" id="ivScopeIdWrap"><span>目标编号</span><input class="ptext" id="ivScopeId" type="number" min="1" placeholder="例如 5"/></label>' +
          '</div>' +
          '<label class="iv-field"><span>参数</span><select class="sel" id="ivParam">' + paramOptions + '</select></label>' +
          '<div id="ivFormHost"></div>' +
          '<label class="iv-field"><span>说明</span><textarea class="ptext iv-note" id="ivNote" placeholder="记录本次干预的目的"></textarea></label>' +
          '<p class="iv-error" id="ivError"></p>' +
          '<button class="btn primary iv-submit" type="submit">' + OR.icon('bolt') + '保存为时间锚点草稿</button>' +
        '</form>' +
        '<div class="iv-list-h"><span>候选干预</span><b id="ivCount">' + drafts.length + '</b>' +
          '<div><button class="icon-btn" id="ivExport" title="导出草稿">' + OR.icon('download') + '</button>' +
          '<button class="icon-btn" id="ivImport" title="导入草稿">' + OR.icon('database') + '</button>' +
          '<input type="file" id="ivFile" accept="application/json" hidden/></div></div>' +
        '<div class="iv-list" id="ivList"></div>' +
      '</div>';
    el.classList.add('open', 'intervention-open');
    el.setAttribute('aria-hidden', 'false');
    U.$('#ivParam').value = defaultKey;
    renderScopeOptions();
    renderForm();
    renderList();
    bind();
  }

  function bind() {
    var el = U.$('#inspector');
    if (!el || el.getAttribute('data-iv-bound') === '1') {
      if (el) {
        renderForm();
        renderList();
      }
      return;
    }
    el.setAttribute('data-iv-bound', '1');
    U.on(el, 'change', '#ivParam', function () { renderScopeOptions(); renderForm(); });
    U.on(el, 'change', '#ivScopeType', function (e, input) {
      var wrap = U.$('#ivScopeIdWrap');
      if (wrap) wrap.classList.toggle('muted-field', input.value === 'line');
      var sid = U.$('#ivScopeId');
      if (sid) {
        sid.disabled = input.value === 'line';
        sid.placeholder = input.value === 'station' ? '例如 5' : '例如 1004';
      }
    });
    U.on(el, 'submit', '#ivForm', function (e) {
      e.preventDefault();
      var errEl = U.$('#ivError');
      try {
        var result = create(formPayload());
        if (!result.ok) {
          errEl.textContent = result.errors.join('；');
          return;
        }
        errEl.textContent = '';
    OR.toast('参数草稿已保存', 'ok');
        OR.Time.rebuildEvents();
        renderList();
      } catch (ex) {
        errEl.textContent = ex.message;
      }
    });
    U.on(el, 'click', '[data-iv-toggle]', function (e, btn) {
      var item = btn.closest('[data-iv]');
      var d = drafts.filter(function (x) { return x.id === item.getAttribute('data-iv'); })[0];
      if (!d) return;
      d.enabled = d.enabled === false;
      save(); OR.Time.rebuildEvents(); renderList();
    });
    U.on(el, 'click', '[data-iv-copy]', function (e, btn) {
      var item = btn.closest('[data-iv]');
      var d = drafts.filter(function (x) { return x.id === item.getAttribute('data-iv'); })[0];
      if (!d) return;
      var copy = JSON.parse(JSON.stringify(d));
      copy.id = 'iv-' + Date.now().toString(36);
      copy.effectiveAt += 1;
      drafts.push(copy); save(); OR.Time.rebuildEvents(); renderList();
    });
    U.on(el, 'click', '[data-iv-delete]', function (e, btn) {
      var item = btn.closest('[data-iv]');
      var id = item.getAttribute('data-iv');
      drafts = drafts.filter(function (x) { return x.id !== id; });
      save(); OR.Time.rebuildEvents(); renderList();
    });
    U.on(el, 'click', '#ivExport', function () {
      var blob = new Blob([JSON.stringify({ version: 1, interventions: drafts }, null, 2)], { type: 'application/json' });
      var a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'orbit-interventions.json';
      a.click();
      setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
    });
    U.on(el, 'click', '#ivImport', function () { var f = U.$('#ivFile'); if (f) f.click(); });
    U.on(el, 'change', '#ivFile', function (e, input) {
      var file = input.files && input.files[0];
      if (!file) return;
      var reader = new FileReader();
      reader.onload = function () {
        try {
          var data = JSON.parse(reader.result);
          var rows = Array.isArray(data) ? data : data.interventions;
          if (!Array.isArray(rows)) throw new Error('文件中没有 interventions 数组');
          drafts = rows;
          save(); OR.Time.rebuildEvents(); renderList();
          OR.toast('已导入 ' + rows.length + ' 条参数草稿', 'ok');
        } catch (ex) { OR.toast('导入失败：' + ex.message, 'err'); }
      };
      reader.readAsText(file);
    });
  }

  function init() {
    if (initialized) return;
    initialized = true;
    load();
  }

  function syncFromDraft() {
    var d = draftStore();
    drafts = (d && Array.isArray(d.paramActions)) ? d.paramActions.map(function (x) { return Object.assign({}, x); }) : [];
    if (S.inspectorMode === 'intervention' && U.$('#inspector') && U.$('#inspector').classList.contains('open')) {
      try { renderList(); } catch (e) {}
    }
  }

  function replaceAll(rows, opts) {
    drafts = Array.isArray(rows) ? rows.map(function (x) { return Object.assign({}, x); }) : [];
    var d = draftStore();
    d.paramActions = drafts.map(function (x) { return Object.assign({}, x); });
    if (!opts || opts.silent !== true) {
      save();
      if (OR.Time && OR.Time.rebuildEvents) OR.Time.rebuildEvents();
      try { renderList(); } catch (e) {}
    }
    return { ok: true, rows: drafts.slice(), errors: [] };
  }

  function remove(id) {
    var before = drafts.length;
    drafts = drafts.filter(function (x) { return x.id !== id; });
    if (drafts.length === before) return false;
    save();
    if (OR.Time && OR.Time.rebuildEvents) OR.Time.rebuildEvents();
    try { renderList(); } catch (e) {}
    return true;
  }

  function changeRows() {
    return drafts.map(function (d) {
      var clock = OR.Time ? 'T+' + OR.Time.clock(+d.effectiveAt || 0).slice(0, 8) : String(d.effectiveAt || 0);
      return {
        key: 'paramAction:' + d.id,
        label: '时间点参数 · ' + (d.label || d.key || '参数'),
        value: d,
        defaultValue: null,
        display: clock + ' · ' + (d.label || d.key || '参数') + ' → ' + (d.newValue == null ? '—' : d.newValue),
        defaultDisplay: '—',
        kind: 'paramAction'
      };
    });
  }

  function exportRows() {
    return drafts.map(function (d) { return Object.assign({}, d); });
  }

  OR.Interventions = {
    init: init,
    open: open,
    list: function () { return drafts.map(function (d) { return Object.assign({}, d); }); },
    create: create,
    validate: validate,
    paramByKey: paramByKey,
    isSupported: isSupported,
    scopeLabel: scopeLabel,
    syncFromDraft: syncFromDraft,
    replaceAll: replaceAll,
    remove: remove,
    changeRows: changeRows,
    exportRows: exportRows
  };
})();
