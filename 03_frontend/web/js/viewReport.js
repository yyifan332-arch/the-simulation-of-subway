/* ============================================================================
   viewReport.js —— ⑯ 报告与导出
   ----------------------------------------------------------------------------
   数据源（2026-10-28 第二次改版）：
     · 报告不再读 `02_backend_yyf/output/simulation_report.txt`（前端主机不写它，
       文件会停留在某次手工 CLI 运行的旧结果）；
     · 改为读服务端由**合并后的 dataset.json** 生成的统一报告 `/api/report`；
     · 导出走 `/api/report/export?format=txt|md|csv`，服务端带 Content-Disposition；
     · 基线对照用「上一次合并的数据集」，没有就显示空态，不再请求不存在的 txt（旧版这里必 400）；
     · 后端原生报告只作为“附录”，明确标注不是本次报告主数据。
   本文件只做展示与下载，不生成任何仿真数字。
   ============================================================================ */
window.ViewReport = (function () {
  'use strict';

  var RSU = window.RSUtil;
  var lastReport = null;
  var appendixLoaded = false;

  var MIME = { txt: 'text/plain;charset=utf-8', md: 'text/markdown;charset=utf-8', csv: 'text/csv;charset=utf-8' };

  function badge(txt, cls) {
    return '<span class="badge ' + (cls || '') + '" style="margin:1px 3px">' + RSU.esc(txt) + '</span>';
  }

  function shell() {
    return '' +
      '<div class="ana-title">报告与导出' +
      '<span class="ana-note" id="rs-rp-badges"></span></div>' +
      '<div class="ana-row" id="rs-rp-actions"></div>' +
      '<div id="rs-rp-kpi"></div>' +
      '<div id="rs-rp-sections"></div>' +
      '<div class="ana-title">基线对照<span class="ana-note">上一次合并 vs 本次</span></div>' +
      '<div id="rs-rp-base"></div>' +
      '<div class="ana-title">后端原文（附录）' +
      '<span class="ana-note">后端 CLI 生成，前端主机不会刷新它；仅对照，不是报告主数据</span></div>' +
      '<div id="rs-rp-src"></div>';
  }

  function sec(rows, title, note) {
    return '<div class="chart-card" style="margin-top:10px">' +
      '<div class="cc-head"><span class="cc-t">' + RSU.esc(title) + '</span>' +
      (note ? '<span class="cc-n">' + RSU.esc(note) + '</span>' : '') + '</div>' +
      '<div class="cc-body">' + rows + '</div></div>';
  }

  function kvTable(rows) {
    if (!rows || !rows.length) return '<div class="empty">无数据</div>';
    var h = '<div class="ana-scroll"><table class="tbl"><thead><tr><th class="l">项目</th><th class="l">值</th></tr></thead><tbody>';
    rows.forEach(function (r) {
      h += '<tr><td class="l">' + RSU.esc(r.label) + '</td><td class="l">' + RSU.esc(r.value == null ? '—' : r.value) + '</td></tr>';
    });
    return h + '</tbody></table></div>';
  }

  function compareTable(rows) {
    if (!rows || !rows.length) return '<div class="empty">本次是单侧运行，没有两侧对拍</div>';
    var h = '<div class="ana-scroll"><table class="tbl"><thead><tr>' +
      '<th class="l">项目</th><th>运营侧 yyf</th><th>乘客侧 test01</th><th>差值</th><th>相对差</th>' +
      '</tr></thead><tbody>';
    rows.forEach(function (r) {
      var pct = (r.deltaPct == null) ? '—' : (r.deltaPct + '%');
      h += '<tr><td class="l">' + RSU.esc(r.label) + '</td><td>' + RSU.esc(r.ops == null ? '—' : r.ops) +
           '</td><td>' + RSU.esc(r.passenger == null ? '—' : r.passenger) +
           '</td><td>' + RSU.esc(r.delta == null ? '—' : r.delta) + '</td><td>' + pct + '</td></tr>';
    });
    return h + '</tbody></table></div>';
  }

  function baselineTable(b) {
    if (!b || !b.exists) {
      return '<div class="empty">尚无上一版合并结果（首次生成报告）。下一次合并后会自动建立基线。</div>';
    }
    if (b.sameRun) {
      return '<div class="empty">当前没有更早的合并结果；本次报告已作为下一版的基线。</div>';
    }
    var h = '<div class="tl-text">基线：' + RSU.esc(b.generatedAt || '—') +
            ' · 仿真 ' + RSU.esc(b.simSeconds || '—') + ' s</div>';
    h += '<div class="ana-scroll"><table class="tbl"><thead><tr>' +
         '<th class="l">项目</th><th>基线</th><th>本次</th><th>差值</th><th>相对差</th></tr></thead><tbody>';
    (b.rows || []).forEach(function (r) {
      var pct = (r.deltaPct == null) ? '—' : (r.deltaPct + '%');
      h += '<tr><td class="l">' + RSU.esc(r.label) + '</td><td>' + RSU.esc(r.baseline == null ? '—' : r.baseline) +
           '</td><td>' + RSU.esc(r.current == null ? '—' : r.current) +
           '</td><td>' + RSU.esc(r.delta == null ? '—' : r.delta) + '</td><td>' + pct + '</td></tr>';
    });
    return h + '</tbody></table></div>';
  }

  function paint(report) {
    var host = document.querySelector('#view-report');
    if (!host) return;
    lastReport = report;
    var bd = document.getElementById('rs-rp-badges');
    if (bd) {
      if (!report || report.ok === false) {
        bd.innerHTML = badge('报告不可用', 'err');
      } else {
        var d = report.dataset || {};
        var c = report.composition || {};
        bd.innerHTML = badge('数据 ' + (d.engine || '—'), d.engine === 'nt' || d.engine === 'composite' ? 'ok' : '') +
          badge('数据状态 ' + (c.status || '—'), c.status === 'ok' ? 'ok' : '') +
          badge('数据集 ' + (d.generatedAt || '—'), '') +
          badge('报告 ' + (report.reportGeneratedAt || '—'), '');
      }
    }
    var secEl = document.getElementById('rs-rp-sections');
    if (secEl) {
      if (!report || report.ok === false) {
        secEl.innerHTML = '<div class="empty err">' + RSU.esc((report && report.error) || '报告生成失败') + '</div>';
        return;
      }
      var h = '';
      (report.sections || []).forEach(function (s) {
        var body = (s.type === 'compare') ? compareTable(s.rows) : kvTable(s.rows);
        h += sec(body, s.title);
      });
      secEl.innerHTML = h;
    }
    var base = document.getElementById('rs-rp-base');
    if (base) base.innerHTML = baselineTable(report.baseline);
    // 附录只加载一次；失败也只显示空态，不阻断主报告
    if (!appendixLoaded) loadAppendix();
  }

  function loadAppendix() {
    var el = document.getElementById('rs-rp-src');
    if (!el || appendixLoaded) return;
    appendixLoaded = true;
    el.innerHTML = '<div class="empty">正在读取后端原文…</div>';
    var got = {};
    function done() {
      if (!document.getElementById('rs-rp-src')) return;
      var h = '';
      ['yyf', 'test01'].forEach(function (b) {
        var r = got[b];
        if (!r) { h += '<div class="empty">' + b + '：读取失败</div>'; return; }
        if (r.ok === false) {
          h += '<div class="empty">' + RSU.esc(b) + '：' + RSU.esc(r.reason || '后端原文不存在') + '</div>';
        } else {
          h += '<details class="drawer" style="margin-top:6px"><summary>' +
               RSU.esc(b) + ' · ' + RSU.esc(r.path || '') + ' · ' +
               RSU.bytes(r.size || 0) + ' · ' + RSU.esc(new Date((r.mtime || 0) * 1000).toLocaleString('zh-CN')) +
               '</summary><pre class="code-box mono" style="max-height:300px">' + RSU.esc(r.text || '') + '</pre></details>';
        }
      });
      if (h) el.innerHTML = h;
    }
    ['yyf', 'test01'].forEach(function (b) {
      API.reportSource(b).then(function (r) { got[b] = r; }, function () { got[b] = { ok: false, reason: '请求失败' }; })
        .then(function () { if (got.yyf && got.test01) done(); });
    });
  }

  function renderKpi(app) {
    var o = app.data.overview;
    var k = document.getElementById('rs-rp-kpi');
    if (!k) return;
    if (!o) { k.innerHTML = '<div class="empty err">尚未加载数据集</div>'; return; }
    var st = o.stats || {};
    var cmeta = (o.meta && o.meta.composition) || {};
    var engine = o.meta && o.meta.engine;
    k.innerHTML = '<div class="ana-title">指标看板' +
      '<span class="ana-note">' + (engine === 'nt' ? 'nt 同次推演口径' : '当前数据集口径') + '</span></div>' +
      RSChart.kpis([
        { label: '总乘客', value: RSUtil.num(st.totalPassengers) },
        { label: '已离站', value: RSUtil.num(st.totalDeparted), cls: 'good' },
        { label: '弃乘', value: RSUtil.num(st.totalAbandoned), cls: st.totalAbandoned > 0 ? 'warn' : '' },
        { label: '未完成', value: RSUtil.num(st.unfinished) },
        { label: '换乘', value: RSUtil.num(st.totalTransfers) },
        { label: '平均等待', value: RSUtil.dur(st.averageWaitTime) },
        { label: '平均行程', value: RSUtil.dur(st.averageTravelTime) },
        { label: '已处理事件', value: RSUtil.num(st.totalEventsProcessed) }
      ]);
  }

  function bindActions() {
    var acts = document.getElementById('rs-rp-actions');
    if (!acts) return;
    acts.innerHTML = [
      ['report-txt', '报告 TXT'],
      ['report-md', '报告 Markdown'],
      ['report-csv', '指标 CSV'],
      ['stations', '车站队列 CSV'],
      ['passengers', '乘客明细 CSV'],
      ['groups', '乘客分组 CSV'],
      ['timetable', '计划/实际时刻表 CSV'],
      ['series_wide', '客流演化宽表 CSV'],
      ['series', '客流演化长表 CSV']
    ].map(function (x) {
      return '<button class="tlb" data-' + (x[0].indexOf('report-') === 0 ? 'report' : 'csv') + '="' +
             x[0].replace('report-', '') + '">' + x[1] + '</button>';
    }).join('') +
      '<button class="tlb" data-dsr="train_records">列车运行记录 CSV</button>' +
      '<button class="tlb" data-dsr="station_flow">车站客流演化 CSV（阶段）</button>' +
      '<button class="tlb" data-json="dataset">dataset.json</button>' +
      '<button class="tlb" data-json="series">series.json</button>' +
      '<button class="tlb" data-print="1">打印本页</button>';

    RSUtil.$$('[data-report]', acts).forEach(function (b) {
      b.onclick = function () { window.location.href = API.reportExportUrl(b.getAttribute('data-report')); };
    });
    RSUtil.$$('[data-dsr]', acts).forEach(function (b) {
      b.onclick = function () { window.location.href = API.datasetRecordsUrl(b.getAttribute('data-dsr')); };
    });
    RSUtil.$$('[data-csv]', acts).forEach(function (b) {
      b.onclick = function () { window.location.href = API.exportUrl(b.getAttribute('data-csv')); };
    });
    RSUtil.$$('[data-json]', acts).forEach(function (b) {
      var kind = b.getAttribute('data-json');
      b.onclick = function () {
        if (kind === 'dataset') API.dataset().then(function (d) { RSUtil.download('dataset.json', JSON.stringify(d, null, 1), 'application/json'); });
        else API.series('pool').then(function (d) { RSUtil.download('series.json', JSON.stringify(d, null, 1), 'application/json'); });
      };
    });
    var p = RSUtil.$('[data-print]', acts);
    if (p) p.onclick = function () { window.print(); };
  }

  function render(app) {
    var host = document.querySelector('#view-report');
    if (!host) return;
    if (!host.getAttribute('data-built')) {
      host.setAttribute('data-built', '1');
      host.innerHTML = shell();
    }
    renderKpi(app);
    bindActions();
    API.report().then(function (r) {
      if (!document.querySelector('#view-report')) return;
      paint(r);
    }, function (e) {
      paint({ ok: false, error: '报告接口失败：' + e.message });
    });
  }

  return {
    onConfig: function (app) { render(app); },
    onShow: function (app) { render(app); },
    onHide: function () { },
    setSize: function () { },
    render: function (app) { render(app); }
  };
})();
