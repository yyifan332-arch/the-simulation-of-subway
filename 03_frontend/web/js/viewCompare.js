/* ============================================================================
   viewCompare.js —— ⑲ 方案对比（无调度 vs 提前折返 / 小交路 · 晚点传播）
   ----------------------------------------------------------------------------
   【这一页回答导师的哪句话】
     10-18 沟通 00:23:05：
       "让某一辆车提前折返、中间折返…做一个对比就好了"
       "给外部一个接口，可以指定哪辆车以什么比例去折返"
       "堵到中间就意味着乘客在车上等，对乘客来说是最不能接受的"
     所以本页不写调度算法，只做两件事：
       ① 方案编辑器：把"折返位置 / 折返比例 / 折返作业时间"这些**外部可控参数**暴露出来，
          一键真跑一次引擎（test01 是批处理内核，一次 11000s 的仿真墙钟约 5s，跑得起）；
       ② 方案库 + A/B 对比：每次运行自动落一条快照，随时挑两条并排看差异。

   【真实数据 vs 派生量】
     · 晚点甘特：直接来自 dataset.timetable 的 plan / actual 逐站到发（真实偏差）；
     · 方案快照的各指标：来自 /api/overview 的引擎统计（真实）；
     · "最大站台峰值/容量"：序列层派生（与 ⑱ 宏观推演同源）；
     · 车内滞留时长：**引擎未导出**，因此这里不编造，改用"平均行程时间"作为代理指标，
       并在页脚明确写出口径差异（宁可少一个数，不要一个假数）。

   【存储】
     方案库在 localStorage['rs_scenarios_v1']，最多 12 条（含参数摘要与指标），
     不依赖后端，也不需要用户登录。
   ============================================================================ */
var ViewCompare = (function () {

  var KEY = 'rs_scenarios_v1';
  var M = { built: false, lib: [], a: null, b: null };

  /** 秒 → HH:MM:SS */
  function hms(s) { return (window.RSMacroData ? RSMacroData.hms(s) : String(s)); }

  /* ------------------------------------------------------------ 方案库 */

  /** 读方案库（容错：解析失败当成空库） */
  function readLib() {
    try {
      var raw = localStorage.getItem(KEY);
      var arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr : [];
    } catch (e) { return []; }
  }

  /** 写方案库（超出 12 条截断；写失败只提示，不影响页面） */
  function writeLib(arr) {
    try { localStorage.setItem(KEY, JSON.stringify(arr.slice(0, 12))); }
    catch (e) { /* 隐私模式 / 配额满：忽略 */ }
    M.lib = arr.slice(0, 12);
  }

  /**
   * 从当前数据集生成一条方案快照。
   * @param {Object} app 主控对象
   * @param {string} [note] 备注（例如"提前折返 50%"）
   * @returns {Object|null} 快照对象；无数据集时返回 null
   */
  function snapshot(app, note) {
    var o = app && app.data && app.data.overview;
    if (!o || !o.meta) return null;
    var st = o.stats || {}, m = o.meta;
    var peak = { pax: 0, st: 0, ratio: 0 };
    if (window.RSMacroData && RSMacroData.ready && RSMacroData.ready()) {
      var cap = RSMacroData.capacity().cap || 1;
      var hi = RSMacroData.hottest();
      var pk = RSMacroData.peakOf(hi);
      peak = { pax: pk.peak, st: hi + 1, ratio: pk.peak / cap };
    }
    var sc = (window.RSMacroData && RSMacroData.ready && RSMacroData.ready()) ? RSMacroData.scenario() : {};
    return {
      at: m.generatedAt || new Date().toISOString(),
      note: note || (sc.turnbackEnabled ? '开启折返作业' : '基线（无额外调度）'),
      params: {
        shortTurn: (sc.shortTurnFrom && sc.shortTurnTo) ? (sc.shortTurnFrom + '→' + sc.shortTurnTo) : '',
        shortTurnRatio: sc.shortTurnRatio || 0,
        turnback: !!sc.turnbackEnabled,
        turnbackTime: sc.turnbackTime || 0
      },
      metrics: {
        speedup: m.speedup || 0,
        wallTimeSec: m.wallTimeSec || 0,
        pax: st.totalPassengers || 0,
        departed: st.totalDeparted || 0,
        abandoned: st.totalAbandoned || 0,
        wait: st.averageWaitTime || 0,
        travel: st.averageTravelTime || 0,
        peakPax: peak.pax, peakStation: peak.st, peakRatio: peak.ratio
      }
    };
  }

  /**
   * 把当前数据集记一条快照（同一生成时间不重复记）。
   * @returns {Object|null} 新记的快照
   */
  function remember(app, note) {
    var s = snapshot(app, note);
    if (!s) return null;
    var lib = readLib();
    for (var i = 0; i < lib.length; i++) if (lib[i].at === s.at) return lib[i];
    lib.unshift(s);
    writeLib(lib);
    return s;
  }

  /* ------------------------------------------------------------ 页面 */

  function buildShell() {
    return '' +
      // ① 两个方案并排 + 差值
      '<div class="hero-row" id="rs-cmp-hero"></div>' +
      // ② 方案编辑器（外部可控的调度参数）
      '<div class="chart-card" style="margin-bottom:12px">' +
        '<div class="cc-head"><span class="cc-t">方案编辑器</span>' +
          '<span class="cc-n">只暴露"外部可指定"的参数；引擎侧不做自动调度</span></div>' +
        '<div class="cc-body" style="padding:10px 12px">' +
          '<div class="frm" id="rs-cmp-form">' +
            '<div class="fld"><label>小交路起点站</label><input type="number" id="rs-cmp-from" min="1" max="64" placeholder="如 5"></div>' +
            '<div class="fld"><label>小交路终点站</label><input type="number" id="rs-cmp-to" min="2" max="64" placeholder="如 15"></div>' +
            '<div class="fld"><label>折返列车比例（0–1）</label><input type="number" id="rs-cmp-ratio" min="0" max="1" step="0.05" value="0.5"></div>' +
            '<div class="fld"><label>折返作业耗时（s）</label><input type="number" id="rs-cmp-tbt" min="30" max="3600" step="30" value="180"></div>' +
            '<div class="fld"><label>方案备注</label><input type="text" id="rs-cmp-note" placeholder="如：5→15 折返 50%"></div>' +
            '<div class="fld"><label>&nbsp;</label>' +
              '<div style="display:flex;gap:6px">' +
                '<button class="tlb primary" id="rs-cmp-run">运行这个方案</button>' +
                '<button class="tlb" id="rs-cmp-snap">把当前结果存入方案库</button>' +
              '</div></div>' +
          '</div>' +
          '<div class="ana-hint" style="margin-top:6px">说明：' +
            '<span class="src-tag engine">引擎参数</span> 折返由 shortTurnFrom/To/Ratio 与 turnback* 控制；' +
            '运行会重跑一次引擎（约数秒），完成后自动加载新数据集并记入方案库。</div>' +
        '</div>' +
      '</div>' +
      // ③ 并排指标表
      '<div class="grid-2">' +
        '<div class="chart-card"><div class="cc-head"><span class="cc-t">方案指标并排</span>' +
          '<span class="cc-n">A / B 两列 + 差值；绿色=改善，红色=变差</span></div>' +
          '<div class="cc-body" id="rs-cmp-table"></div></div>' +
        '<div class="chart-card"><div class="cc-head"><span class="cc-t">受影响车站 Top 10</span>' +
          '<span class="cc-n">按"实际到达晚于计划"的累计秒数排序（真实偏差）</span></div>' +
          '<div class="cc-body"><div class="chart-box h300" id="rs-cmp-affect"></div></div></div>' +
      '</div>' +
      // ④ 晚点传播甘特
      '<div class="chart-card" style="margin-top:12px">' +
        '<div class="cc-head"><span class="cc-t">晚点传播（计划 vs 实际）</span>' +
          '<span class="cc-n">每行一列车；灰=准点，黄/橙/红=相对计划晚点 60/180/300s 以上</span></div>' +
        '<div class="cc-body"><div class="chart-box h360" id="rs-cmp-gantt"></div></div>' +
        '<div class="cc-foot">数据源：计划与实际时刻表的逐站到发时刻（前端只做差，不做外推）。</div>' +
      '</div>' +
      // ⑤ 方案库（抽屉）
      '<details class="drawer" id="rs-cmp-lib"><summary>方案库<span class="d-note" id="rs-cmp-libn">—</span></summary>' +
        '<div class="d-body" id="rs-cmp-libbody"></div></details>';
  }

  /** 渲染顶部两张方案卡 + 差值 */
  function paintHero() {
    var el = document.getElementById('rs-cmp-hero');
    if (!el) return;
    var a = M.a, b = M.b;
    if (!a || !b) {
      el.innerHTML = '<div class="hero"><div class="h-label">方案库为空</div>' +
        '<div class="h-value">—</div><div class="h-sub">先点"把当前结果存入方案库"，或运行一个新方案</div></div>';
      return;
    }
    function card(s, tag) {
      var m = s.metrics;
      return '<div class="hero ' + (tag === 'B' ? 'warn' : '') + '">' +
        '<div class="h-label">方案 ' + tag + '　' + RSUtil.esc(s.note || '') + '</div>' +
        '<div class="h-value">' + RSUtil.num(m.speedup) + '<small>× 加速比</small></div>' +
        '<div class="h-sub">' + RSUtil.esc(s.at) + '　弃乘 <b>' + RSUtil.num(m.abandoned) + '</b> 人 · ' +
        '平均等待 <b>' + RSUtil.num(m.wait, 0) + ' s</b></div></div>';
    }
    var dWait = b.metrics.wait - a.metrics.wait;
    var dAb = b.metrics.abandoned - a.metrics.abandoned;
    var dTravel = b.metrics.travel - a.metrics.travel;
    el.innerHTML = card(a, 'A') + card(b, 'B') +
      '<div class="hero ' + (dWait > 0 ? 'bad' : 'ok') + '">' +
        '<div class="h-label">B 相对 A 的变化</div>' +
        '<div class="h-value">' + (dWait >= 0 ? '+' : '') + RSUtil.num(dWait, 1) + '<small>s 平均等待</small></div>' +
        '<div class="h-sub">' + (a.at === b.at
          ? '方案库目前只有这一条记录：先在下面"运行这个方案"跑一次对照，A/B 才有意义。'
          : ('弃乘 ' + (dAb >= 0 ? '+' : '') + RSUtil.num(dAb) + ' 人 · 平均行程 ' +
             (dTravel >= 0 ? '+' : '') + RSUtil.num(dTravel, 1) + ' s')) +
        '</div></div>';
  }

  /** 并排指标表 */
  function paintTable() {
    var el = document.getElementById('rs-cmp-table');
    if (!el) return;
    var a = M.a, b = M.b;
    if (!a || !b) { el.innerHTML = '<div class="empty">方案不足 2 条：先存入或运行一次方案</div>'; return; }
    /**
     * 指标定义行。lowerBetter=true 表示"越小越好"，用于决定差值的颜色。
     */
    var rows = [
      ['总乘客', 'pax', false, 0],
      ['已离站', 'departed', false, 0],
      ['弃乘人数', 'abandoned', true, 0],
      ['平均等待（s）', 'wait', true, 1],
      ['平均行程（s）', 'travel', true, 1],
      ['最大站台峰值（人）', 'peakPax', true, 0],
      ['峰值/容量', 'peakRatio', true, 3],
      ['墙钟耗时（s）', 'wallTimeSec', true, 2]
    ];
    // 【图表优先】A/B 差异先画成图（相对变化 %），精确数字退到抽屉里。
    // 相对变化 = (B−A)/|A| ×100：单位不同（人/秒/比值）的指标才能放在同一把尺上比。
    var chartRows = rows.map(function (r) {
      var va = a.metrics[r[1]], vb = b.metrics[r[1]];
      var base = Math.abs(va || 0) > 1e-9 ? Math.abs(va) : 0;
      var pct = base ? ((vb || 0) - (va || 0)) / base * 100 : 0;
      var better = Math.abs(pct) < 1e-9 ? null : (r[2] ? pct < 0 : pct > 0);
      return { name: r[0], pct: pct, better: better, va: va, vb: vb, dec: r[3] };
    });
    var h = '<div class="chart-box h300" id="rs-cmp-delta"></div>';
    h += '<details class="drawer" style="margin-top:10px"><summary>精确数值（表格）' +
         '<span class="d-note">柱图看方向，表格看读数</span></summary><div class="d-body">' +
         '<table class="tbl" style="width:100%"><thead><tr><th class="l">指标</th><th>方案 A</th><th>方案 B</th><th>差值 B−A</th></tr></thead><tbody>';
    rows.forEach(function (r) {
      var va = a.metrics[r[1]], vb = b.metrics[r[1]];
      var d = (vb || 0) - (va || 0);
      var cls = Math.abs(d) < Math.pow(10, -r[3]) ? '' : (r[2] ? (d < 0 ? 'good' : 'bad') : (d > 0 ? 'good' : 'bad'));
      var color = cls === 'good' ? 'var(--ok)' : cls === 'bad' ? 'var(--bad)' : 'var(--ink-3)';
      h += '<tr><td class="l">' + r[0] + '</td><td>' + RSUtil.num(va, r[3]) + '</td><td>' + RSUtil.num(vb, r[3]) +
        '</td><td style="color:' + color + ';font-weight:600">' + (d >= 0 ? '+' : '') + RSUtil.num(d, r[3]) + '</td></tr>';
    });
    h += '</tbody></table>' +
         '<div class="ana-hint" style="margin-top:6px">"车内滞留时长"引擎未导出，故不在此表；' +
         '用"平均行程时间"作为乘客在车时间的代理指标。</div></div></details>';
    el.innerHTML = h;
    // 差异柱：正值（B 比 A 大）向右、负值向左，颜色仍按"变好/变差"而不是按正负
    var box = document.getElementById('rs-cmp-delta');
    if (box && window.RSChart2) {
      RSChart2.mount(box, RSChart2.optBars({
        cats: chartRows.map(function (x) { return x.name; }),
        data: chartRows.map(function (x) {
          return {
            value: Math.round(x.pct * 10) / 10,
            color: x.better === null ? '#94a3b8' : (x.better ? '#16a34a' : '#dc2626')
          };
        }),
        horizontal: true, name: 'B 相对 A 的变化（%）',
        valueFmt: '{value}%', label: true, labelFmt: '{c}%'
      }));
      // A、B 是同一次运行时（方案库只有 1 条），差异柱会全是 0 —— 这时补一句解释，
      // 否则读者会以为"图没画出来"。
      var allZero = chartRows.every(function (x) { return Math.abs(x.pct) < 1e-9; });
      if (allZero) {
        var tip = document.createElement('div');
        tip.className = 'ana-hint';
        tip.textContent = 'A、B 为同一次运行（方案库仅 1 条），各项差值为 0；' +
          '执行一次对照方案后显示差异。';
        box.parentNode.insertBefore(tip, box.nextSibling);
      }
    }
  }

  /** 受影响车站 Top10（累计晚点秒数） */
  function paintAffect() {
    var el = document.getElementById('rs-cmp-affect');
    if (!el) return;
    if (!window.RSMacroData || !RSMacroData.ready()) { el.innerHTML = '<div class="empty">数据集尚未装配</div>'; return; }
    var d = RSMacroData.buildDelay();
    var top = d.byStation.slice(0, 10);
    if (!top.length || !top[0].delay) {
      /* 全部准点时不要用一段文字把整块占满（原来那块 600×400 全是说明文字，很浪费）。
         改画"到站偏差分布"直方图：所有记录都落在 0 s 档 —— 一眼看到"单峰贴 0"，
         比一句"全部准点"更可信，也仍然是图。真出现晚点时这里会自动换成下面的 Top10。 */
      var bins = [0, 0, 0, 0, 0], recTotal = 0;
      d.byTrain.forEach(function (t) {
        (t.segs || []).forEach(function (s) {
          var a = Math.abs(s.delay || 0);
          recTotal++;
          if (a < 1) bins[0]++;
          else if (a <= 30) bins[1]++;
          else if (a <= 60) bins[2]++;
          else if (a <= 180) bins[3]++;
          else bins[4]++;
        });
      });
      var head = el.parentNode && el.parentNode.parentNode &&
                 el.parentNode.parentNode.querySelector('.cc-t');
      if (head) head.textContent = '到站偏差分布（本次全部准点）';
      el.innerHTML = '<div class="chart-box h260" id="rs-cmp-dev"></div>' +
        '<div class="ana-hint">共 ' + recTotal + ' 个"列车×到站"记录，偏差 = 实际到站 − 计划到站；' +
        '全部落在 0 s 档，所以上方的 A/B 差异只能来自运力与需求，而不是晚点。</div>';
      var dev = document.getElementById('rs-cmp-dev');
      if (dev && window.RSChart2) {
        RSChart2.mount(dev, RSChart2.optBars({
          cats: ['0 s（准点）', '1–30 s', '30–60 s', '60–180 s', '>180 s'],
          data: bins.map(function (v, i) {
            return { value: v, color: i === 0 ? '#16a34a' : (i < 3 ? '#f59e0b' : '#dc2626') };
          }),
          horizontal: false, name: '到站记录数', barWidth: 34, label: true, labelFmt: '{c}'
        }));
      }
      return;
    }
    RSChart2.mount(el, RSChart2.optBars({
      cats: top.map(function (x) { return x.station + ' 站'; }),
      data: top.map(function (x) {
        return { value: Math.round(x.delay), color: x.delay > 300 ? '#ef4444' : x.delay > 60 ? '#f59e0b' : '#2563eb' };
      }),
      horizontal: true, name: '累计晚点（s）', label: true, labelFmt: '{c}s'
    }));
  }

  /** 晚点传播甘特（取晚点最多的 N 列车，避免 110 行看不清） */
  function paintGantt() {
    var el = document.getElementById('rs-cmp-gantt');
    if (!el) return;
    if (!window.RSMacroData || !RSMacroData.ready()) { el.innerHTML = '<div class="empty">数据集尚未装配</div>'; return; }
    var d = RSMacroData.buildDelay();
    var rows = d.byTrain.map(function (t) {
      var mx = 0;
      t.segs.forEach(function (s) { if (s.delay > mx) mx = s.delay; });
      return { id: t.id, dir: t.dir, segs: t.segs, max: mx };
    }).sort(function (x, y) { return y.max - x.max; }).slice(0, 22);
    if (!rows.length) { el.innerHTML = '<div class="empty">无列车到发数据</div>'; return; }
    var maxT = 0;
    rows.forEach(function (r) { r.segs.forEach(function (s) { if (s.t1 > maxT) maxT = s.t1; }); });
    RSChart2.mount(el, RSChart2.optGantt({
      trains: rows, maxTime: maxT, maxDelay: d.maxDelay
    }));
  }

  /** 方案库表 */
  function paintLib() {
    var body = document.getElementById('rs-cmp-libbody');
    var n = document.getElementById('rs-cmp-libn');
    if (n) n.textContent = '共 ' + M.lib.length + ' 条（最多 12 条，存本地）';
    if (!body) return;
    if (!M.lib.length) { body.innerHTML = '<div class="empty">还没有方案记录</div>'; return; }
    var h = '<table class="tbl" style="width:100%"><thead><tr><th class="l">生成时间</th><th class="l">备注</th>' +
      '<th>加速比</th><th>弃乘</th><th>等待(s)</th><th>行程(s)</th><th></th></tr></thead><tbody>';
    M.lib.forEach(function (s, i) {
      h += '<tr><td class="l mono">' + RSUtil.esc(s.at) + '</td><td class="l">' + RSUtil.esc(s.note || '') + '</td>' +
        '<td>' + RSUtil.num(s.metrics.speedup) + '</td><td>' + RSUtil.num(s.metrics.abandoned) + '</td>' +
        '<td>' + RSUtil.num(s.metrics.wait, 0) + '</td><td>' + RSUtil.num(s.metrics.travel, 0) + '</td>' +
        '<td><button class="tlb small" data-act="cmp-a" data-i="' + i + '">设为 A</button> ' +
        '<button class="tlb small" data-act="cmp-b" data-i="' + i + '">设为 B</button></td></tr>';
    });
    h += '</tbody></table>';
    body.innerHTML = h;
  }

  /** 选 A/B 后统一重绘（不重排 DOM，只重画受影响的三块） */
  function repaint() { paintHero(); paintTable(); }

  /* ------------------------------------------------------------ 运行方案 */

  /**
   * 按当前表单参数真跑一次引擎，成功后自动加载数据并记入方案库。
   * @param {Object} app 主控对象
   * @returns {void}
   * 边界：参数非法（只填一端的小交路）时提示并不发请求；
   *       运行失败只 toast，不动已有数据。
   */
  function runPlan(app) {
    var from = Number((document.getElementById('rs-cmp-from') || {}).value);
    var to = Number((document.getElementById('rs-cmp-to') || {}).value);
    var ratio = Number((document.getElementById('rs-cmp-ratio') || {}).value);
    var tbt = Number((document.getElementById('rs-cmp-tbt') || {}).value);
    var note = String((document.getElementById('rs-cmp-note') || {}).value || '').trim();
    if ((from && !to) || (!from && to)) { app.toast('小交路需要同时填起点站与终点站', true); return; }
    if (from && to && !(from > 0 && to > from)) { app.toast('小交路区段非法：要求 0 < 起点 < 终点', true); return; }

    var body = {};
    if (from && to) { body.shortTurnFrom = from; body.shortTurnTo = to; body.shortTurnRatio = isFinite(ratio) ? ratio : 0.5; }
    if (tbt > 0) { body.turnback = 1; body.turnbackTime = Math.round(tbt); }

    var label = note || ((from && to) ? (from + '→' + to + ' 折返 ' + Math.round((body.shortTurnRatio || 0) * 100) + '%') : '基线（无额外调度）');
    app.modal('运行方案并对比',
      '<div class="kv"><div class="k">方案</div><div class="v">' + RSUtil.esc(label) + '</div>' +
      '<div class="k">参数</div><div class="v mono">' + RSUtil.esc(JSON.stringify(body)) + '</div></div>' +
      '<div class="ana-note" style="margin-top:8px">将重跑一次引擎（当前数据集约 5 s 墙钟），' +
      '完成后自动重新加载数据并记入方案库。期间界面上的曲线会刷新。</div>',
      '<button class="tlb" data-close="1">取消</button>' +
      '<button class="tlb primary" id="rs-cmp-go">开始运行</button>', 620);

    var go = document.getElementById('rs-cmp-go');
    if (go) go.onclick = function () {
      app.closeModal();
      app.toast('正在运行方案：' + label + '…');
      API.engineRun(body).then(function (r) {
        if (r && r.ok === false) { app.toast(r.error || '运行失败', true); return; }
        return app.loadAll(true).then(function () {
          if (window.RSMacroData) RSMacroData.invalidate();
          remember(app, label);
          M.a = M.lib[M.lib.length - 1] || M.lib[0];
          M.b = M.lib[0];
          paintLib(); repaint(); paintAffect(); paintGantt();
          app.toast('方案已运行完成并记入方案库：' + label);
        });
      }, function (e) {
        app.toast('运行失败：' + e.message, true);
      });
    };
  }

  /* ------------------------------------------------------------ 视图对象 */

  var view = {
    onConfig: function () {
      var host = document.querySelector('#view-compare');
      if (host && !host.getAttribute('data-built')) {
        host.innerHTML = buildShell();
        host.setAttribute('data-built', '1');
        host.addEventListener('click', function (e) {
          var t = e.target.closest ? e.target.closest('[data-act]') : null;
          if (!t) return;
          var act = t.getAttribute('data-act');
          var i = Number(t.getAttribute('data-i'));
          if (act === 'cmp-a') { M.a = M.lib[i]; repaint(); }
          else if (act === 'cmp-b') { M.b = M.lib[i]; repaint(); }
        });
        var run = document.getElementById('rs-cmp-run');
        if (run) run.onclick = function () { runPlan(RSApp.app); };
        var snap = document.getElementById('rs-cmp-snap');
        if (snap) snap.onclick = function () {
          var s = remember(RSApp.app, '手动存档');
          paintLib();
          if (s) RSApp.toast('已存入方案库：' + s.at);
        };
      }
    },

    onShow: function (app) {
      this.onConfig(app);
      var self = this;
      var finish = function () {
        M.lib = readLib();
        // 自动为当前数据集留档（同一生成时间只留一次）
        remember(app, null);
        M.lib = readLib();
        if (!M.a) M.a = M.lib[M.lib.length - 1] || M.lib[0] || null;
        if (!M.b) M.b = M.lib[0] || null;
        paintHero(); paintTable(); paintLib(); paintAffect(); paintGantt();
        RSChart2.resizeAll();
      };
      if (window.RSMacroData) RSMacroData.ensure(app).then(finish, finish); else finish();
    },

    onHide: function () { },

    /** 工具栏「本页」动作：只留"存档"这一个（运行方案在页面表单里，不重复） */
    toolbar: [{ act: 'snap', label: '存入方案库', hint: '把当前数据集的结果记一条方案快照，供 A/B 对比' }],

    /**
     * 执行工具栏动作。
     * @param {string} act 'snap'
     * @param {Object} app 主控对象
     * @returns {void}
     */
    onToolbar: function (act, app) {
      if (act !== 'snap') return;
      var s = remember(app, '手动存档');
      paintLib();
      if (app && app.toast) app.toast(s ? ('已存入方案库：' + s.at) : '当前没有可存档的数据集');
    },

    setSize: function () { if (window.RSChart2) RSChart2.resizeAll(); },

    render: function () { /* 数据变化由 onShow / 运行完成后显式重绘 */ }
  };

  return view;
})();
