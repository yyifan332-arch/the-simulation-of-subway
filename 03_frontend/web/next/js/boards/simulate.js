/* ============================================================================
   boards/simulate.js —— 推演：场景 / 作业 / 对比 / 诊断
   ========================================================================== */
(function () {
  'use strict';
  var OR = window.OR, U = OR.U, S, K;
  var B = OR.boardDefs.simulate = {};

  function init() { S = OR.S; K = OR.ui; }
  function st2(id) { return String(id).padStart(2, '0'); }

  var SECTIONS = [
    { id: 'control', label: '仿真控制' },
    { id: 'line', label: '线路与交路' },
    { id: 'express', label: '快慢车' },
    { id: 'formation', label: '编组与折返' },
    { id: 'disturb', label: '扰动与异常' },
    { id: 'resolve', label: '冲突识别与疏解' }
  ];

  function sectionOf(p) {
    var key = p.key || '';
    if (/^(simSeconds|stageSeconds|traceFrom|traceTo|granularity)$/.test(key)) return 'control';
    if (/^(lineId|stationCount|routing|crossLine|headwayPlan)$/.test(key)) return 'line';
    if (key === 'expressRatio' || key.indexOf('express') >= 0) return 'express';
    if (/^(formation|turnback|turnbackTime|turnbackTracks|turnbackFile)$/.test(key)) return 'formation';
    if (/^(deviation|sectionCapacityDrop|interruption|skipAndEvacuate|demandMode|arrivalDist|walk|entrance|boardingChoice|walkTimeJitter)/.test(key)) return 'disturb';
    return 'resolve';
  }

  function draftOf() {
    if (!S.scenarioDraft) S.scenarioDraft = { values: {}, allowPartial: false, name: '' };
    return S.scenarioDraft;
  }
  function valueOf(p) {
    var d = draftOf();
    if (d.values[p.key] !== undefined) return d.values[p.key];
    return p.default;
  }
  function changedList() {
    var ps = (S.scenario && S.scenario.params) || [];
    return ps.filter(function (p) {
      var d = draftOf();
      if (d.values[p.key] === undefined) return false;
      return String(d.values[p.key]) !== String(p.default);
    });
  }

  function runParams(allowPartial) {
    var out = { simSeconds: +valueOf({ key: 'simSeconds', default: S.maxT }) || S.maxT };
    var ps = (S.scenario && S.scenario.params) || [];
    ps.forEach(function (p) {
      var d = draftOf();
      if (d.values[p.key] === undefined) return;
      if (String(d.values[p.key]) === String(p.default)) return;
      if (p.level === 'todo') return;
      if (p.level === 'partial' && !allowPartial) return;
      var v = d.values[p.key];
      if (p.type === 'int' || p.type === 'number') v = Number(v);
      if (p.type === 'bool') v = v === true || v === 'true';
      out[p.key] = v;
    });
    return out;
  }

  /* ====================================================================== 场景 */
  B.scenario = {
    render: function (root) {
      init();
      var params = (S.scenario && S.scenario.params) || [];
      if (!params.length) {
        OR.ui.state.render(root, { kind: 'error', title: '参数面不可用', sub: 'GET /api/scenario/params 没有返回参数。' });
        return;
      }
      var current = 'control';
      var warnings = (S.scenario.warnings || []).slice();
      var danger = warnings.filter(function (w) { return w.level === 'danger'; });
      var draft = draftOf();

      root.innerHTML =
        '<div class="page">' +
          '<div class="bar">' +
            '<span class="lbl">场景</span><input class="inp" id="scName" style="width:180px" placeholder="未命名草稿" value="' + U.esc(draft.name || '') + '">' +
            '<button class="btn sm" id="scSave">另存为</button>' +
            '<select class="sel" id="scLoad"><option value="">载入已存场景…</option></select>' +
            '<span class="spacer"></span>' +
            '<span class="hint" id="scCount"></span>' +
          '</div>' +
          '<div class="split left-main grow">' +
            '<section class="pane"><div class="pane-b" id="scNav"></div></section>' +
            '<section class="pane"><div class="pane-b page-scroll" id="scForm"></div></section>' +
            '<section class="col" style="min-width:0">' +
              '<section class="pane" style="flex:1 1 auto"><div class="pane-b" id="scSide"></div></section>' +
            '</section>' +
          '</div>' +
        '</div>';

      function counts() {
        var c = { ok: 0, partial: 0, todo: 0 };
        params.forEach(function (p) { c[p.level] = (c[p.level] || 0) + 1; });
        return c;
      }

      function paintNav() {
        var ch = changedList();
        U.$('#scNav').innerHTML = '<div class="list">' + SECTIONS.map(function (s) {
          var ps = params.filter(function (p) { return sectionOf(p) === s.id; });
          var n = ps.filter(function (p) { return ch.indexOf(p) >= 0; }).length;
          var todo = ps.filter(function (p) { return p.level === 'todo'; }).length;
          return '<div class="list-i' + (current === s.id ? ' on' : '') + '" data-sec="' + s.id + '" style="' + (current === s.id ? 'background:rgba(83,215,242,.1);color:var(--tx1)' : '') + '">' +
            '<span class="t">' + s.label + '</span><span class="r">' + ps.length + (todo ? ' · 未建模 ' + todo : '') + (n ? ' · 改 ' + n : '') + '</span></div>';
        }).join('') + '</div>' +
        '<div class="sec-title" style="margin-top:14px">能力</div>' +
        (function () {
          var c = counts();
          return '<div class="kv"><span class="k">可直接下发</span><span class="v">' + c.ok + ' 项</span>' +
            '<span class="k">部分生效</span><span class="v">' + c.partial + ' 项</span>' +
            '<span class="k">未建模</span><span class="v">' + c.todo + ' 项</span></div>';
        })() +
        '<div class="hint" style="margin-top:8px">未建模参数可查看、不可编辑，也不会下发。</div>';
      }

      function curNote(p) {
        var m = { simSeconds: S.maxT, stationCount: S.n, stageSeconds: S.stageSec };
        if (m[p.key] == null) return '';
        return '当前运行：' + (p.key === 'stageSeconds' ? U.clock(m[p.key]) : m[p.key]);
      }

      function controlFor(p) {
        var v = valueOf(p), dis = p.level === 'todo';
        if (p.type === 'enum') {
          var opts = (p.options || [v]);
          return '<select class="sel" data-key="' + p.key + '" ' + (dis ? 'disabled' : '') + '>' +
            opts.map(function (o) { return '<option value="' + U.esc(o) + '"' + (String(o) === String(v) ? ' selected' : '') + '>' + U.esc(o) + '</option>'; }).join('') + '</select>';
        }
        if (p.type === 'bool') {
          return '<button class="btn sm ' + ((v === true || v === 'true') ? 'on' : '') + '" data-bool="' + p.key + '" ' + (dis ? 'disabled' : '') + '>' +
            ((v === true || v === 'true') ? '已开启' : '已关闭') + '</button>';
        }
        if (p.type === 'int' || p.type === 'number') {
          return '<input class="inp" type="number" data-key="' + p.key + '" value="' + U.esc(v) + '"' +
            (p.min != null ? ' min="' + p.min + '"' : '') + (p.max != null ? ' max="' + p.max + '"' : '') +
            (p.type === 'number' ? ' step="0.05"' : ' step="1"') + (dis ? ' disabled' : '') + ' style="width:150px">';
        }
        return '<input class="inp" type="text" data-key="' + p.key + '" value="' + U.esc(v == null ? '' : v) + '"' +
          (dis ? ' disabled' : '') + ' placeholder="' + U.esc(p.default == null ? '' : p.default) + '" style="width:100%">';
      }

      function paintForm() {
        var ps = params.filter(function (p) { return sectionOf(p) === current; });
        U.$('#scForm').innerHTML = '<div class="field" style="grid-template-columns:1fr;border-bottom:1px solid var(--line-2);padding-bottom:6px">' +
            '<div><b style="font-size:13px">' + (SECTIONS.filter(function (s) { return s.id === current; })[0] || {}).label + '</b>' +
            '<span class="mini" style="margin-left:8px">' + ps.length + ' 项</span></div></div>' +
          ps.map(function (p) {
            var dis = p.level === 'todo';
            var changed = draftOf().values[p.key] !== undefined && String(draftOf().values[p.key]) !== String(p.default);
            return '<div class="field' + (dis ? ' disabled' : '') + '">' +
              '<div class="field-l"><span>' + U.esc(p.label || p.key) + '</span>' +
                '<span class="q" title="' + U.esc(p.why || p.wiredNote || '') + '">?</span></div>' +
              '<div class="field-c">' + controlFor(p) + '</div>' +
              '<div class="field-r">' + K.badge(p.level, p.level === 'ok' ? '已支持' : p.level === 'partial' ? '部分支持' : '未建模') +
                (changed ? K.badge('accent', '已改') : '') + '</div>' +
              (p.why || p.wiredNote || curNote(p) ? '<div class="note">' + U.esc(p.why || '') + (p.wiredNote ? ' · ' + U.esc(p.wiredNote) : '') + (curNote(p) ? ' · ' + U.esc(curNote(p)) : '') + '</div>' : '') +
            '</div>';
          }).join('');
      }

      function paintSide() {
        var ch = changedList();
        var rp = runParams(draft.allowPartial);
        var allowed = Object.keys(rp).length - 1;
        var ignored = ch.filter(function (p) { return p.level === 'todo'; }).length;
        var partial = ch.filter(function (p) { return p.level === 'partial'; });
        var host = U.$('#scSide');
        host.innerHTML =
          (danger.length ? danger.map(function (w) {
            return '<div class="banner danger" style="margin-bottom:8px"><span class="ic">⚠</span><div class="body">' +
              '<b>' + U.esc(w.title || w.key) + '</b><br>' + U.esc(w.detail || '') +
              (w.advice ? '<br><span style="opacity:.85">建议：' + U.esc(w.advice) + '</span>' : '') +
            '</div></div>';
          }).join('') : '') +
          '<div class="kv">' +
            '<span class="k">变更</span><span class="v">' + ch.length + ' 项</span>' +
            '<span class="k">将下发</span><span class="v">' + allowed + ' 项</span>' +
            '<span class="k">被忽略</span><span class="v">' + ignored + ' 项（未建模）</span>' +
            '<span class="k">仿真时长</span><span class="v">' + U.clock(rp.simSeconds || S.maxT) + '</span>' +
          '</div>' +
          (partial.length ? '<label style="display:flex;align-items:center;gap:6px;font-size:12px;margin-top:8px;color:var(--tx2)">' +
            '<input type="checkbox" id="scAllow"' + (draft.allowPartial ? ' checked' : '') + '>允许下发部分生效参数（' + partial.length + ' 项）</label>' : '') +
          '<div class="sec-title" style="margin-top:12px">预检</div>' +
          '<div id="scCheck" class="hint">尚未预检。</div>' +
          '<div style="margin-top:10px;display:flex;gap:8px">' +
            '<button class="btn" id="scPre">预检</button>' +
            '<button class="btn primary" id="scRun">运行</button>' +
          '</div>' +
          '<div class="sec-title" style="margin-top:14px">上次运行</div>' +
          '<div class="hint">' + (S.jobId ? '作业 ' + U.esc(String(S.jobId)) + ' · <a href="#" data-act="goto-jobs" style="color:var(--accent)">去作业视图</a>' : '本次会话尚未运行。') + '</div>';
      }

      function precheck() {
        var errs = [];
        var rp = runParams(draft.allowPartial);
        var ps = (S.scenario && S.scenario.params) || [];
        ps.forEach(function (p) {
          var v = rp[p.key];
          if (v === undefined) return;
          if (p.type === 'int' || p.type === 'number') {
            if (p.min != null && +v < p.min) errs.push(p.label + ' 小于最小值 ' + p.min);
            if (p.max != null && +v > p.max) errs.push(p.label + ' 大于最大值 ' + p.max);
          }
        });
        var from = rp.traceFrom != null ? +rp.traceFrom : +valueOf({ key: 'traceFrom', default: 0 });
        var to = rp.traceTo != null ? +rp.traceTo : +valueOf({ key: 'traceTo', default: 0 });
        if (from && to && from >= to) errs.push('分析起始时间必须早于终止时间');
        var ch = changedList();
        var todo = ch.filter(function (p) { return p.level === 'todo'; });
        var html = '';
        if (errs.length) {
          html += '<div class="banner danger" style="margin-bottom:6px"><span class="ic">!</span><div class="body"><b>阻塞 ' + errs.length + ' 项</b><br>' + errs.map(U.esc).join('<br>') + '</div></div>';
        }
        html += '<div>将下发 <b>' + (Object.keys(rp).length - 1) + '</b> 项参数；忽略 <b>' + todo.length + '</b> 项未建模参数' +
          (draft.allowPartial ? '；含部分生效参数 <b>' + ch.filter(function (p) { return p.level === 'partial'; }).length + '</b> 项' : '；部分生效参数默认不下发') + '。</div>';
        if (!ch.length) html += '<div class="banner warn" style="margin-top:6px"><span class="ic">⚠</span><div class="body">本次没有改动任何参数，将按当前数据集参数重跑。</div></div>';
        U.$('#scCheck').innerHTML = html;
        return errs;
      }

      function paintAll() { paintNav(); paintForm(); paintSide(); U.$('#scCount').textContent = params.length + ' 项参数 · 改 ' + changedList().length; }

      U.on(root, 'click', '#scNav [data-sec]', function (e, el) { current = el.getAttribute('data-sec'); paintAll(); });
      U.on(root, 'input', '#scForm [data-key]', function (e, el) {
        var key = el.getAttribute('data-key');
        draftOf().values[key] = el.type === 'number' ? +el.value : el.value;
        paintNav(); paintSide(); U.$('#scCount').textContent = params.length + ' 项参数 · 改 ' + changedList().length;
      });
      U.on(root, 'change', '#scForm select[data-key]', function (e, el) { draftOf().values[el.getAttribute('data-key')] = el.value; paintNav(); paintSide(); });
      U.on(root, 'click', '#scForm [data-bool]', function (e, el) {
        var key = el.getAttribute('data-bool');
        var cur = valueOf({ key: key, default: false });
        var next = !(cur === true || cur === 'true');
        draftOf().values[key] = next;
        el.classList.toggle('on', next);
        el.textContent = next ? '已开启' : '已关闭';
        paintNav(); paintSide();
      });
      U.on(root, 'change', '#scAllow', function (e, el) { draftOf().allowPartial = el.checked; paintSide(); });
      U.on(root, 'click', '#scPre', function () { precheck(); });
      U.on(root, 'click', '#scRun', function () {
        var errs = precheck();
        if (errs.length) { OR.toast('预检未通过：' + errs[0], 'err'); return; }
        var rp = runParams(draftOf().allowPartial);
        OR.confirmRun(rp, { source: 'scenario' });
      });
      U.on(root, 'input', '#scName', function (e, el) { draftOf().name = el.value; });
      U.on(root, 'click', '#scSave', function () {
        var name = (U.$('#scName').value || '').trim();
        if (!name) { OR.toast('请先填写场景名', 'warn'); return; }
        var all = {};
        try { all = JSON.parse(localStorage.getItem('orbit:scenarios') || '{}'); } catch (e) {}
        all[name] = { name: name, at: new Date().toISOString(), values: draftOf().values };
        try { localStorage.setItem('orbit:scenarios', JSON.stringify(all)); } catch (e) {}
        OR.toast('场景已另存：' + name, 'ok');
        loadList();
      });
      function loadList() {
        var all = {};
        try { all = JSON.parse(localStorage.getItem('orbit:scenarios') || '{}'); } catch (e) {}
        var sel = U.$('#scLoad');
        if (!sel) return;
        sel.innerHTML = '<option value="">载入已存场景…</option>' + Object.keys(all).map(function (k) {
          return '<option value="' + U.esc(k) + '">' + U.esc(k) + '</option>';
        }).join('');
      }
      U.on(root, 'change', '#scLoad', function (e, el) {
        var name = el.value;
        if (!name) return;
        var all = {};
        try { all = JSON.parse(localStorage.getItem('orbit:scenarios') || '{}'); } catch (er) {}
        if (!all[name]) return;
        draftOf().values = all[name].values || {};
        draftOf().name = name;
        U.$('#scName').value = name;
        paintAll();
        OR.toast('已载入场景：' + name, 'ok');
      });
      loadList();
      paintAll();
      if (danger.length) OR.toast('场景存在 ' + danger.length + ' 条危险级口径风险，已在上方标出', 'warn');

      return {};
    }
  };

  /* ====================================================================== 作业 */
  B.jobs = {
    render: function (root) {
      init();
      var timer = null;
      root.innerHTML =
        '<div class="page">' +
          '<div class="bar">' +
            '<span class="lbl">当前作业</span><b id="jbId" class="mono">' + (S.jobId || '无') + '</b>' +
            '<div class="seg" id="jbActions">' +
              '<button data-jb="new">新建作业</button>' +
              '<button data-jb="abort">中止</button>' +
              '<button data-jb="load">载入结果</button>' +
              '<button data-jb="refresh">刷新</button>' +
            '</div>' +
            '<span class="spacer"></span><span class="hint" id="jbHint">引擎为批处理内核：支持启动/进度/中止/重跑，不支持运行中暂停或单步。</span>' +
          '</div>' +
          '<div class="row grow">' +
            '<section class="pane" style="flex:1 1 auto">' +
              '<header class="pane-h"><span class="k">LOG</span><h3>运行日志</h3><div class="tools"><span class="hint" id="jbState">—</span></div></header>' +
              '<div class="pane-b flush" style="position:relative"><pre id="jbLog" style="position:absolute;inset:0;margin:0;padding:10px;overflow:auto;font-size:11.5px;line-height:1.6;color:#b9cbd6;white-space:pre-wrap"></pre></div>' +
            '</section>' +
            '<section class="pane" style="flex:0 0 340px">' +
              '<header class="pane-h"><span class="k">ARTIFACTS</span><h3>产物</h3></header>' +
              '<div class="pane-b" id="jbFiles"></div>' +
            '</section>' +
          '</div>' +
        '</div>';

      function setState(txt, cls) {
        var el = U.$('#jbState');
        if (!el) return;
        el.textContent = txt;
        el.style.color = cls === 'ok' ? 'var(--ok)' : cls === 'err' ? 'var(--danger)' : cls === 'warn' ? 'var(--warn)' : '';
      }

      function poll() {
        if (!S.jobId) {
          setState('无运行作业');
          var pre0 = U.$('#jbLog');
          if (pre0) pre0.textContent = '（暂无作业）\n当前没有运行中的作业。\n去“推演 / 场景”配置参数并点击“预检并运行”，作业进度会显示在这里。';
          loadFiles();
          return;
        }
        OR.jobStatus(S.jobId, 300).then(function (st) {
          var state = '未知';
          if (st && st.ok === false) state = '作业已失效';
          else if (!st) state = '状态未知';
          else if (st.aborted) state = '已中止';
          else if (st.done && st.returncode === 0) state = '完成';
          else if (st.done) state = '失败 rc=' + st.returncode;
          else if (st.progress && st.progress.percent > 0) state = '运行 ' + st.progress.percent + '%';
          else state = '排队';
          setState(state + (st && st.elapsed ? ' · ' + Math.round(st.elapsed) + ' s' : ''),
            /完成/.test(state) ? 'ok' : /失败|失效/.test(state) ? 'err' : /中止/.test(state) ? 'warn' : '');
          var pre = U.$('#jbLog');
          if (pre) {
            pre.textContent = (st && st.lines && st.lines.length ? st.lines.slice(-160).join('\n') : '（暂无输出）') +
              '\n\nreturncode=' + (st && st.returncode != null ? st.returncode : '—') +
              '\nelapsed=' + (st && st.elapsed != null ? Math.round(st.elapsed) : '—');
            pre.scrollTop = pre.scrollHeight;
          }
          if (st && st.done) { if (timer) { clearInterval(timer); timer = null; } loadFiles(); }
        }).catch(function (e) { setState('作业已失效', 'err'); if (timer) { clearInterval(timer); timer = null; } });
      }

      function loadFiles() {
        OR.getJSON('/api/engine/artifacts').then(function (j) {
          var host = U.$('#jbFiles');
          var files = (j && j.files) || [];
          if (!files.length) { OR.ui.state.render(host, { kind: 'empty', title: '暂无产物', sub: '运行一次作业后会写出 dataset.json 等文件。' }); return; }
          host.innerHTML = '<div class="list">' + files.slice(0, 40).map(function (f) {
            var name = f.name || f.path || String(f);
            var size = f.size || f.bytes || 0;
            return '<div class="list-i" data-file="' + U.esc(name) + '"><span class="t">' + U.esc(name) + '</span><span class="r">' + U.bytes(size) + '</span></div>';
          }).join('') + '</div>';
        }).catch(function () {
          OR.ui.state.render(U.$('#jbFiles'), { kind: 'partial', title: '产物接口不可用', sub: 'GET /api/engine/artifacts 未返回数据。' });
        });
      }

      U.on(root, 'click', '#jbFiles [data-file]', function (e, el) {
        var name = el.getAttribute('data-file');
        OR.getJSON('/api/engine/file?name=' + encodeURIComponent(name)).then(function (j) {
          OR.ui.drawer.open({
            title: name, sub: '文件预览',
            body: '<pre style="font-size:11.5px;line-height:1.6;white-space:pre-wrap;color:#b9cbd6">' +
              U.esc((j && j.text) || '（空）') + '</pre>'
          });
        }).catch(function (err) { OR.toast('读取失败：' + err.message, 'err'); });
      });

      U.on(root, 'click', '#jbActions [data-jb]', function (e, el) {
        var act = el.getAttribute('data-jb');
        if (act === 'new') { OR.go('simulate', 'scenario'); return; }
        if (act === 'refresh') { poll(); loadFiles(); return; }
        if (act === 'abort') {
          if (!S.jobId) { OR.toast('没有可中止的作业', 'warn'); return; }
          OR.abortJob(S.jobId).then(function (r) {
            OR.toast(r && r.ok ? '已请求中止' : ('中止失败：' + ((r && r.error) || '未知')), r && r.ok ? 'warn' : 'err');
            poll();
          });
          return;
        }
        if (act === 'load') {
          if (!S.jobId) { OR.toast('没有可载入的作业', 'warn'); return; }
          OR.toast('正在重新载入数据集…', 'warn');
          OR.Run.refresh().then(function () { OR.toast('数据集已更新', 'ok'); OR.render(); });
        }
      });

      poll(); loadFiles();
      timer = setInterval(poll, 1500);
      return { destroy: function () { if (timer) clearInterval(timer); } };
    }
  };

  /* ====================================================================== 对比 */
  var METRICS = [
    { key: 'totalDeparted', label: '完成出站', unit: '人', better: 1, dec: 0 },
    { key: 'totalAbandoned', label: '弃乘', unit: '人', better: -1, dec: 0 },
    { key: 'averageWaitTime', label: '平均候车', unit: 's', better: -1, dec: 1 },
    { key: 'averageTravelTime', label: '平均行程', unit: 's', better: -1, dec: 1 },
    { key: 'peakOnboard', label: '峰值载客', unit: '人', better: 0, dec: 0 },
    { key: 'trainCount', label: '列车数', unit: '列', better: 0, dec: 0 }
  ];

  B.compare = {
    render: function (root) {
      init();
      var snaps = S.snapshots || [];
      var cur = S.stats || {};
      var bId = S.compareB || (snaps[0] && snaps[0].id) || '';
      var bSnap = snaps.filter(function (s) { return s.id === bId; })[0] || snaps[0] || null;

      if (!snaps.length) {
        OR.ui.state.render(root, {
          kind: 'empty', title: '还没有可对比的基线',
          sub: '先运行一次，然后把本次运行设为基线；再改参数跑第二次，就能看到差异。',
          actions: [
            { label: '将本次运行设为基线', primary: true, act: makeBaseline },
            { label: '去场景改参数', act: function () { OR.go('simulate', 'scenario'); } }
          ]
        });
        return;
      }

      var rows = METRICS.map(function (m) {
        var a = +cur[m.key] || 0;
        var b = bSnap && bSnap.metrics ? (+bSnap.metrics[m.key] || 0) : 0;
        var delta = a - b;
        var verdict = !m.better ? 'neutral' : (delta * m.better > 0 ? 'better' : delta === 0 ? 'same' : 'worse');
        return { m: m, a: a, b: b, delta: delta, verdict: verdict };
      });
      var anyDiff = rows.some(function (r) { return r.delta !== 0; });
      var betterCount = rows.filter(function (r) { return r.verdict === 'better'; }).length;
      var worseCount = rows.filter(function (r) { return r.verdict === 'worse'; }).length;
      var concl = !anyDiff
        ? '两个运行的指标完全一致：要么是同一份数据，要么参数改动没有影响结果。'
        : (betterCount + ' 项更好、' + worseCount + ' 项更差；' + (betterCount >= worseCount ? '建议保留当前方案。' : '建议回到基线方案。'));

      root.innerHTML =
        '<div class="page">' +
          '<div class="bar">' +
            '<span class="lbl">A 当前</span><b class="mono">' + U.esc((S.run && S.run.runId) || 'dataset') + '</b>' +
            '<span class="lbl">B 基线</span><select class="sel" id="cmpB" style="max-width:320px">' +
              snaps.map(function (s) { return '<option value="' + U.esc(s.id) + '"' + (s.id === bId ? ' selected' : '') + '>' + U.esc(s.name || s.id) + ' · ' + U.esc(s.createdAt || '') + '</option>'; }).join('') +
            '</select>' +
            '<button class="btn sm" id="cmpBase">设为基线</button>' +
            '<span class="spacer"></span>' +
            '<button class="btn sm" id="cmpExport">导出对比 CSV</button>' +
          '</div>' +
          '<div class="concl ' + (anyDiff ? '' : 'neutral') + '">' + U.esc(concl) + '</div>' +
          '<div class="row grow">' +
            '<section class="pane" style="flex:1 1 auto">' +
              '<header class="pane-h"><span class="k">A/B</span><h3>指标对比</h3><div class="tools">' +
                '<span class="lg-i"><i class="lg-sw" style="background:var(--accent);border-radius:50%"></i>A 当前</span>' +
                '<span class="lg-i"><i class="lg-sw" style="background:var(--accent-2);border-radius:50%"></i>B 基线</span>' +
              '</div></header>' +
              '<div class="pane-b" id="cmpDumb"></div>' +
            '</section>' +
            '<section class="pane" style="flex:0 0 380px">' +
              '<header class="pane-h"><span class="k">TABLE</span><h3>差异明细</h3></header>' +
              '<div class="pane-b flush" id="cmpTable"></div>' +
            '</section>' +
          '</div>' +
        '</div>';

      // 哑铃图
      var host = U.$('#cmpDumb');
      host.innerHTML = rows.map(function (r) {
        var lo = Math.min(r.a, r.b), hi = Math.max(r.a, r.b);
        var span = hi - lo || 1;
        var pa = lo === hi ? 50 : (r.a - lo) / span * 100;
        var pb = lo === hi ? 50 : (r.b - lo) / span * 100;
        if (pa > pb) { var t = pa; pa = pb; pb = t; }
        var eq = r.a === r.b;
        var pa2 = eq ? pa - 2 : (r.a === lo ? pa : pb);
        var pb2 = eq ? pb + 2 : (r.b === lo ? pa : pb);
        return '<div class="dumb">' +
          '<div class="nm">' + r.m.label + '</div>' +
          '<div class="tr"><i class="ln" style="left:' + pa + '%;width:' + Math.max(0, pb - pa) + '%"></i>' +
            '<i class="pt a" style="left:' + pa2 + '%"></i>' +
            '<i class="pt b" style="left:' + pb2 + '%"></i></div>' +
          '<div class="vs">' + fmt(r.a, r.m) + ' <em>' + (r.delta === 0 ? '持平' : (r.delta > 0 ? '+' : '') + fmtNum(r.delta, r.m)) + '</em></div>' +
        '</div>';
      }).join('') +
      '<div class="hint" style="margin-top:10px">A=当前运行（蓝点），B=选定基线（紫点）。判定方向：出站 ↑ 更好、弃乘/候车/行程 ↓ 更好、峰值与列车数持平。' +
      '基线只保存指标快照，不含逐时序序列，因此分时对比暂不提供（需要两次运行的 series）。</div>';

      // 差异表
      var cols = [
        { key: 'label', label: '指标' },
        { key: 'a', label: 'A', cls: 'num' },
        { key: 'b', label: 'B', cls: 'num' },
        { key: 'd', label: 'Δ', cls: 'num' },
        { key: 'v', label: '判定' }
      ];
      var tableRows = rows.map(function (r) {
        return {
          label: r.m.label, a: fmt(r.a, r.m), b: fmt(r.b, r.m),
          d: (r.delta > 0 ? '+' : '') + fmtNum(r.delta, r.m),
          v: r.verdict === 'better' ? '更好' : r.verdict === 'worse' ? '更差' : r.verdict === 'same' ? '持平' : '中性'
        };
      });
      OR.ui.table.mount(U.$('#cmpTable'), cols, tableRows, { limit: 50 });
      OR.ui.exportCenter.register('方案对比', METRICS.map(function (m) { return { key: m.key, label: m.label }; }),
        rows.map(function (r) { return { metric: r.m.key, a: r.a, b: r.b, delta: r.delta }; }));

      U.on(root, 'change', '#cmpB', function (e, el) { S.compareB = el.value; OR.render(); });
      U.on(root, 'click', '#cmpBase', makeBaseline);
      U.on(root, 'click', '#cmpExport', function () {
        OR.download('orbit-compare.csv', OR.ui.table.csv(cols, tableRows), 'text/csv;charset=utf-8');
      });

      function fmt(v, m) { return m.dec ? U.dec(v, m.dec) : U.int(v); }
      function fmtNum(v, m) { return m.dec ? U.dec(Math.abs(v), m.dec) : U.int(Math.abs(v)); }
      return {};
    }
  };

  function makeBaseline() {
    var name = '基线 ' + new Date().toLocaleString('zh-CN', { hour12: false });
    OR.postJSON('/api/snapshots', { name: name, note: '从对比页创建' }).then(function (r) {
      if (r && r.ok) {
        OR.toast('已创建基线：' + name, 'ok');
        OR.getJSON('/api/snapshots').then(function (j) { OR.S.snapshots = (j && j.snapshots) || []; OR.render(); });
      } else {
        OR.toast('创建失败：' + ((r && r.error) || '未知'), 'err');
      }
    }).catch(function (e) { OR.toast('创建失败：' + e.message, 'err'); });
  }

  /* ====================================================================== 诊断 */
  B.diagnostics = {
    render: function (root) {
      init();
      var items = (S.conflicts && S.conflicts.items) || [];
      var groups = OR.conflictGroups(items);
      var report = S.report || {};
      var secs = report.sections || [];

      root.innerHTML =
        '<div class="page">' +
          '<div class="bar">' +
            '<span class="lbl">约束</span><b>' + groups.filter(function (g) { return g.severity === 'ok'; }).length + ' 正常</b>' +
            '<span class="lbl">冲突</span><b style="color:var(--warn)">' + (groups.filter(function (g) { return g.severity === 'high' || g.severity === 'medium'; }).length) + ' 类</b>' +
            '<span class="spacer"></span>' +
            '<button class="btn sm" id="dgResolve">生成疏解方案</button>' +
            '<button class="btn sm" id="dgExport">导出报告</button>' +
          '</div>' +
          '<div class="row grow">' +
            '<section class="pane" style="flex:1 1 auto">' +
              '<header class="pane-h"><span class="k">C1–C7</span><h3>约束信号矩阵</h3><div class="tools"><span class="hint">点击一行看证据</span></div></header>' +
              '<div class="pane-b flush" id="dgMatrix"></div>' +
            '</section>' +
            '<section class="pane" style="flex:0 0 400px">' +
              '<header class="pane-h"><span class="k">FINDINGS</span><h3>冲突与处置</h3></header>' +
              '<div class="pane-b page-scroll" id="dgList"></div>' +
            '</section>' +
          '</div>' +
          '<div class="row" style="flex:0 0 215px">' +
            '<section class="pane" style="flex:1 1 0"><header class="pane-h"><span class="k">SERVICE</span><h3>服务指标差异</h3></header><div class="pane-b" id="dgDelta"></div></section>' +
            '<section class="pane" style="flex:1.4 1 0"><header class="pane-h"><span class="k">REPORT</span><h3>报告摘要</h3></header><div class="pane-b page-scroll" id="dgReport"></div></section>' +
          '</div>' +
        '</div>';

      // 矩阵
      var maxCount = Math.max.apply(null, groups.map(function (g) { return g.count || 0; }).concat([1]));
      U.$('#dgMatrix').innerHTML = '<div class="rank" style="padding:8px 10px">' + groups.map(function (g) {
        var sev = g.severity === 'high' ? 'todo' : g.severity === 'medium' ? 'partial' : g.severity === 'ok' ? 'ok' : 'na';
        var label = g.severity === 'high' ? '冲突' : g.severity === 'medium' ? '中等' : g.severity === 'ok' ? '正常' : '无数据';
        var pct = Math.round((g.count || 0) / maxCount * 100);
        return '<div class="rank-i" data-code="' + g.code + '" style="grid-template-columns:52px minmax(0,1fr) 46px 70px">' +
          '<span class="no">' + g.code + '</span>' +
          '<span class="nm"><i style="display:inline-block;height:4px;border-radius:2px;vertical-align:middle;margin-right:8px;width:' + Math.max(6, pct) + '%;background:' +
            (g.severity === 'high' ? 'var(--danger)' : g.severity === 'medium' ? 'var(--warn)' : g.severity === 'ok' ? 'var(--ok)' : 'rgba(152,190,210,.25)') + '"></i>' + U.esc(g.category || '') + '</span>' +
          '<span class="val">' + (g.count || 0) + '</span>' +
          '<span class="lv">' + K.badge(sev, label) + '</span></div>';
      }).join('') + '</div>' +
      '<div class="hint" style="padding:0 10px 8px">无数据（na）表示该类约束没有校核记录，不等同于正常。</div>';

      // 清单
      var listHost = U.$('#dgList');
      if (!items.length) {
        OR.ui.state.render(listHost, { kind: 'empty', title: '没有冲突记录', sub: '当前数据集未产生约束校核项。' });
      } else {
        listHost.innerHTML = items.slice(0, 30).map(function (it) {
          var sev = (it.severity === 'high' || it.severity === 'medium') ? 'todo' : it.severity === 'ok' ? 'ok' : 'na';
          return '<div class="pane" style="margin-bottom:8px"><div class="pane-b" style="padding:8px 10px">' +
            '<div style="display:flex;align-items:center;gap:8px"><b style="font-size:12.5px">' + U.esc(it.code || '') + ' · ' + U.esc(it.category || '') + '</b>' +
            '<span style="margin-left:auto">' + K.badge(sev, it.severity === 'high' ? '高' : it.severity === 'medium' ? '中' : it.severity === 'ok' ? '正常' : '无数据') + '</span></div>' +
            '<div class="hint" style="margin-top:4px">' + U.esc(it.detail || '') + '</div>' +
            (it.advice || it.suggestion ? '<div class="hint" style="margin-top:4px;color:var(--accent)">建议：' + U.esc(it.advice || it.suggestion) + '</div>' : '') +
          '</div></div>';
        }).join('');
      }

      // 服务差异：优先用快照对比
      var deltaHost = U.$('#dgDelta');
      if (S.snapshots && S.snapshots.length) {
        var b = S.snapshots[0];
        var cur = S.stats || {};
        deltaHost.innerHTML = '<div class="hint">对比基线：' + U.esc(b.name || b.id) + '</div><div class="kv" style="margin-top:6px">' +
          [['完成出站', 'totalDeparted', 0], ['弃乘', 'totalAbandoned', 0], ['平均候车', 'averageWaitTime', 1], ['平均行程', 'averageTravelTime', 1]]
            .map(function (r) {
              var a = +cur[r[1]] || 0, bb = +((b.metrics || {})[r[1]]) || 0, d = a - bb;
              return '<span class="k">' + r[0] + '</span><span class="v" style="color:' + (d === 0 ? '' : d > 0 ? 'var(--warn)' : 'var(--ok)') + '">' +
                (r[2] ? U.dec(d, 1) : U.int(d)) + (d > 0 ? ' ↑' : d < 0 ? ' ↓' : ' =') + '</span>';
            }).join('') + '</div>';
      } else {
        OR.ui.state.render(deltaHost, {
          kind: 'empty', title: '需要基线才能算差异',
          sub: '先创建一次基线，再跑第二次；或到对比页把本次运行设为基线。',
          actions: [{ label: '去对比页', act: function () { OR.go('simulate', 'compare'); } }]
        });
      }

      // 报告摘要
      var repHost = U.$('#dgReport');
      if (!secs.length) {
        OR.ui.state.render(repHost, { kind: 'partial', title: '报告不可用', sub: 'GET /api/report 没有返回 sections。' });
      } else {
        repHost.innerHTML = '<div class="list">' + secs.map(function (s, i) {
          return '<div class="list-i" data-sec="' + i + '"><span class="t">' + U.esc(s.title || ('第 ' + (i + 1) + ' 节')) + '</span><span class="r">' + (s.rows || []).length + ' 行</span></div>';
        }).join('') + '</div>' +
        '<div class="hint" style="margin-top:8px">报告生成于 ' + U.esc(report.reportGeneratedAt || '—') + (report.stale ? ' · <b style="color:var(--warn)">已过期</b>' : '') + '</div>';
        U.on(repHost, 'click', '[data-sec]', function (e, el) {
          var s = secs[+el.getAttribute('data-sec')];
          OR.ui.drawer.open({
            title: s.title || '报告', sub: 'REPORT',
            body: '<div class="kv">' + (s.rows || []).map(function (r) {
              return '<span class="k">' + U.esc(r.label) + '</span><span class="v">' + U.esc(r.value == null ? '—' : String(r.value)) + '</span>';
            }).join('') + '</div>'
          });
        });
      }

      U.on(root, 'click', '#dgMatrix [data-code]', function (e, el) {
        var code = el.getAttribute('data-code');
        var rows = items.filter(function (it) { return it.code === code; });
        OR.ui.drawer.open({
          title: code + ' 证据', sub: 'CONSTRAINT',
          body: rows.length ? '<div class="list">' + rows.map(function (r) {
            return '<div class="list-i"><span class="t">' + U.esc(r.detail || '') + '</span><span class="r">' + U.esc(r.severity || '') + '</span></div>';
          }).join('') + '</div>' : '<div class="hint">该类约束没有校核记录（无数据）。</div>'
        });
      });

      U.on(root, 'click', '#dgResolve', function () {
        OR.getJSON('/api/conflicts/resolve').then(function (j) {
          OR.ui.drawer.open({
            title: '规则式疏解方案', sub: 'RESOLVE',
            body: '<pre style="white-space:pre-wrap;font-size:11.5px;line-height:1.6;color:#b9cbd6">' + U.esc(JSON.stringify(j, null, 2)) + '</pre>' +
              '<div class="banner warn" style="margin-top:10px"><span class="ic">⚠</span><div class="body">疏解方案需人工确认后回填场景再重跑；前端不会自动下发。</div></div>'
          });
        }).catch(function (e) {
          OR.ui.drawer.open({ title: '疏解接口不可用', sub: 'RESOLVE', body: '<div class="hint">' + U.esc(e.message) + '</div>' });
        });
      });

      U.on(root, 'click', '#dgExport', function () {
        var body = '<div class="export-i"><div><div class="t">报告 md / txt / csv</div><div class="s">后端统一报告</div></div>' +
          '<span class="go"><a class="btn sm" href="/api/report/export?format=md" download>md</a> ' +
          '<a class="btn sm" href="/api/report/export?format=txt" download>txt</a> ' +
          '<a class="btn sm" href="/api/report/export?format=csv" download>csv</a></span></div>';
        OR.ui.drawer.open({ title: '导出报告', sub: 'EXPORT', body: body });
      });

      return {};
    }
  };
})();
