/* ============================================================================
   ui/table.js —— 表格（粘性表头 / 行上限 / 点击回调 / 导出 CSV）
   ========================================================================== */
(function () {
  'use strict';
  var OR = window.OR, U = OR.U;
  var TB = OR.ui.table = {};

  /**
   * host.innerHTML = table
   * cols: [{key,label,cls,fmt(row,val)}]
   * opts: {rows, onRow, limit=300, emptyTitle}
   */
  TB.html = function (cols, rows, opts) {
    opts = opts || {};
    var limit = opts.limit || 300;
    var show = rows.slice(0, limit);
    var head = '<tr>' + cols.map(function (c) {
      return '<th' + (c.cls ? ' class="' + c.cls + '"' : '') + '>' + U.esc(c.label) + '</th>';
    }).join('') + '</tr>';
    var body = show.map(function (r, i) {
      return '<tr data-row="' + i + '">' + cols.map(function (c) {
        var v = c.fmt ? c.fmt(r, r[c.key]) : r[c.key];
        return '<td' + (c.cls ? ' class="' + c.cls + '"' : '') + '>' + (v == null ? '—' : v) + '</td>';
      }).join('') + '</tr>';
    }).join('');
    var more = rows.length > limit ? '<div class="hint" style="padding:6px 8px">仅显示前 ' + limit + ' 行，共 ' + rows.length + ' 行；可用导出获取全量。</div>' : '';
    return '<div class="tbl-wrap"><table class="tbl"><thead>' + head + '</thead><tbody>' + body + '</tbody></table>' + more + '</div>';
  };

  TB.mount = function (host, cols, rows, opts) {
    opts = opts || {};
    if (!host) return;
    if (!rows || !rows.length) {
      OR.ui.state.render(host, { kind: 'empty', title: opts.emptyTitle || '没有数据', sub: opts.emptySub || '' });
      return;
    }
    host.innerHTML = TB.html(cols, rows, opts);
    if (opts.onRow) {
      U.$$('tbody tr', host).forEach(function (tr) {
        tr.addEventListener('click', function () {
          var r = rows[+tr.getAttribute('data-row')];
          U.$$('tbody tr', host).forEach(function (x) { x.classList.remove('on'); });
          tr.classList.add('on');
          opts.onRow(r);
        });
      });
    }
  };

  TB.csv = function (cols, rows) {
    var esc = function (v) {
      var s = v == null ? '' : String(v);
      return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    var lines = [cols.map(function (c) { return esc(c.label); }).join(',')];
    rows.forEach(function (r) {
      lines.push(cols.map(function (c) {
        var v = c.csv ? c.csv(r) : (c.fmt ? c.fmt(r, r[c.key]) : r[c.key]);
        return esc(typeof v === 'string' ? v.replace(/<[^>]+>/g, '') : v);
      }).join(','));
    });
    return '\ufeff' + lines.join('\n');
  };
})();
