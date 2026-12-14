/* ============================================================================
   ui/state.js —— 六种界面状态：空 / 加载 / 错误 / 部分 / 离线 / 示意
   与七态数据标签（原始/推导/…）正交：前者说"界面此刻怎么了"，后者说"数字是什么"。
   ========================================================================== */
(function () {
  'use strict';
  var OR = window.OR, U = OR.U;
  var ST = OR.ui.state = {};

  var ICON = { empty: '◌', loading: '◍', error: '!', partial: '◐', offline: '⌀', sketch: '◇' };

  ST.html = function (spec) {
    spec = spec || {};
    var kind = spec.kind || 'empty';
    var acts = (spec.actions || []).map(function (a, i) {
      return '<button class="btn ' + (a.primary ? 'primary' : 'ghost') + ' sm" data-state-act="' + i + '">' + U.esc(a.label) + '</button>';
    }).join('');
    return '<div class="state ' + kind + '">' +
      '<span class="ic">' + (ICON[kind] || '◌') + '</span>' +
      '<span class="t">' + U.esc(spec.title || '') + '</span>' +
      '<span class="s">' + (spec.sub || '') + '</span>' +
      (acts ? '<span class="acts">' + acts + '</span>' : '') +
    '</div>';
  };

  /** 把状态渲染进容器；actions 支持 {label, act:fn, primary} */
  ST.render = function (el, spec) {
    if (!el) return;
    el.innerHTML = ST.html(spec);
    var btns = U.$$('[data-state-act]', el);
    btns.forEach(function (b) {
      b.addEventListener('click', function () {
        var a = (spec.actions || [])[+b.getAttribute('data-state-act')];
        if (a && a.act) a.act();
      });
    });
  };

  ST.loading = function (el, text) {
    ST.render(el, { kind: 'loading', title: '正在读取…', sub: text || '' });
  };

  ST.error = function (el, err, retry) {
    ST.render(el, {
      kind: 'error', title: '读取失败',
      sub: U.esc(err && err.message ? err.message : String(err || '未知错误')),
      actions: retry ? [{ label: '重试', primary: true, act: retry }, { label: '查看接口', act: function () { OR.go('data', 'spec'); } }] : []
    });
  };

  ST.empty = function (el, title, sub, actions) {
    ST.render(el, { kind: 'empty', title: title, sub: sub, actions: actions });
  };

  ST.partial = function (el, title, sub) {
    ST.render(el, { kind: 'partial', title: title, sub: sub });
  };

  ST.sketch = function (el, title, sub) {
    ST.render(el, { kind: 'sketch', title: title, sub: sub });
  };

  ST.skeleton = function (el, h) {
    if (!el) return;
    el.innerHTML = '<div class="skeleton" style="height:' + (h || '100%') + '"></div>';
  };

  /* 离线检测：连续 3 次请求失败或 navigator.onLine=false 时置位 */
  OR.S.offline = false;
  var fails = 0;
  OR.on('net:fail', function () {
    fails++;
    if (fails >= 3) { OR.S.offline = true; document.body.setAttribute('data-offline', '1'); }
  });
  OR.on('net:ok', function () {
    fails = 0;
    if (OR.S.offline) { OR.S.offline = false; document.body.removeAttribute('data-offline'); }
  });
  window.addEventListener('online', function () { OR.S.offline = false; document.body.removeAttribute('data-offline'); });
  window.addEventListener('offline', function () { OR.S.offline = true; document.body.setAttribute('data-offline', '1'); });
})();
