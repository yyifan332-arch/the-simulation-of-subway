/* ============================================================================
   ui/export.js —— 导出中心：运行包 / 报告 / 当前图表 PNG / 当前视图 CSV / 原始 CSV
   ========================================================================== */
(function () {
  'use strict';
  var OR = window.OR, U = OR.U;
  var EX = OR.ui.exportCenter = {};

  EX.current = null;           // {name, cols, rows} 由当前视图注册
  EX.register = function (name, cols, rows) { EX.current = name ? { name: name, cols: cols, rows: rows } : null; };

  var RAW = [
    ['stations.csv', '/api/export/stations.csv', '车站'],
    ['passengers.csv', '/api/export/passengers.csv', '乘客'],
    ['timetable.csv', '/api/export/timetable.csv', '时刻表'],
    ['series.csv', '/api/export/series.csv', '时序'],
    ['train_records.csv', '/api/dataset/records.csv?kind=train_records', '列车运行记录'],
    ['station_flow.csv', '/api/dataset/records.csv?kind=station_flow', '车站客流']
  ];

  function getJSON(url) { return OR.getJSON(url); }

  EX.open = function () {
    var run = OR.S.run || {};
    var body =
      '<div class="hint" style="margin-bottom:10px">导出内容跟随当前运行 <b>' + U.esc(run.runId || 'dataset') +
      '</b>（生成于 ' + U.esc(run.generatedAt || '—') + '，' + U.esc(String(run.stationCount || '—')) + ' 站）。</div>' +

      '<div class="export-i"><div><div class="t">运行包（JSON）</div>' +
      '<div class="s">运行上下文 + 指标 + 场景参数 + 约束摘要，一次带走</div></div>' +
      '<button class="btn primary sm go" id="expBundle">下载</button></div>' +

      '<div class="export-i"><div><div class="t">统计报告</div>' +
      '<div class="s">后端统一报告，md / txt / csv 三种格式</div></div>' +
      '<span class="go"><a class="btn sm" href="/api/report/export?format=md" download>md</a> ' +
      '<a class="btn sm" href="/api/report/export?format=txt" download>txt</a> ' +
      '<a class="btn sm" href="/api/report/export?format=csv" download>csv</a></span></div>' +

      '<div class="export-i"><div><div class="t">当前图表（PNG）</div>' +
      '<div class="s" id="expChartName">抓取当前视图最大的一块画布</div></div>' +
      '<button class="btn sm go" id="expPng">下载</button></div>' +

      '<div class="export-i"><div><div class="t">当前视图数据（CSV）</div>' +
      '<div class="s" id="expCurName">当前视图未注册可导出数据</div></div>' +
      '<button class="btn sm go" id="expCur" disabled>下载</button></div>' +

      '<div class="sec-title">原始数据</div><div class="list">' +
      RAW.map(function (r) {
        return '<a class="list-i" href="' + r[1] + '" download><span class="t">' + r[0] +
          '</span><span class="r">' + r[2] + '</span></a>';
      }).join('') + '</div>';

    OR.ui.drawer.open({
      title: '导出', sub: 'EXPORT', body: body,
      onMount: function (host) {
        var curBtn = host.querySelector('#expCur');
        var curName = host.querySelector('#expCurName');
        if (EX.current) {
          curBtn.disabled = false;
          curName.textContent = EX.current.name + ' · ' + EX.current.rows.length + ' 行';
          curBtn.addEventListener('click', function () {
            OR.download('orbit-' + EX.current.name + '.csv',
              OR.ui.table.csv(EX.current.cols, EX.current.rows), 'text/csv;charset=utf-8');
            OR.toast('已导出 CSV', 'ok');
          });
        }
        host.querySelector('#expBundle').addEventListener('click', function () {
          var bundle = {
            exportedAt: new Date().toISOString(),
            run: OR.S.run || null,
            metrics: OR.S.stats || null,
            scenario: (OR.S.scenario && OR.S.scenario.params || []).map(function (p) {
              return { key: p.key, label: p.label, level: p.level, value: p.value, wired: p.wired };
            }),
            conflicts: OR.S.conflicts ? OR.S.conflicts.counts : null,
            datasetMeta: OR.S.ds && OR.S.ds.meta || null
          };
          OR.exportJSON('orbit-run-' + (OR.S.run && OR.S.run.runId || 'dataset') + '.json', bundle);
          OR.toast('运行包已导出', 'ok');
        });
        host.querySelector('#expPng').addEventListener('click', function () { EX.png(); });
      }
    });
  };

  EX.png = function () {
    var best = null;
    U.$$('#canvas canvas').forEach(function (cv) {
      if (!cv.width || !cv.height) return;
      if (!best || cv.width * cv.height > best.width * best.height) best = cv;
    });
    if (!best) { OR.toast('当前视图没有可导出的画布', 'warn'); return; }
    try {
      var url = best.toDataURL('image/png');
      var a = document.createElement('a');
      a.href = url;
      a.download = 'orbit-' + (OR.S.board || 'view') + '-' + (OR.S.lens || '') + '.png';
      document.body.appendChild(a); a.click(); a.remove();
      OR.toast('图表已导出 PNG', 'ok');
    } catch (e) { OR.toast('导出失败：' + e.message, 'err'); }
  };

  // 供旧代码/快捷入口调用
  OR.exportOpen = EX.open;
})();
