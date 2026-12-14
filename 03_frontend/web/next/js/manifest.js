/* ============================================================================
   manifest.js —— 零构建下的“模块清单 + 启动断言”
   作用：替代打包器的依赖检查。缺模块时在控制台报错并在 <html> 上留下标记，
        供 tools/ 的探针脚本与验收脚本读取（data-manifest-missing）。
   ========================================================================== */
(function () {
  'use strict';
  var OR = window.OR || {};
  var need = ['U', 'S', 'icon', 'Router', 'Run', 'Time', 'Moment', 'Interventions',
    'charts', 'charts2', 'ui', 'OpsStage', 'buildShell', 'render', 'go', 'load'];
  var missing = need.filter(function (k) { return !OR[k]; });

  var boards = ['observe', 'flow', 'simulate', 'algo', 'data'];
  boards.forEach(function (b) {
    if (!OR.boardDefs || !OR.boardDefs[b]) { missing.push('board:' + b); return; }
    OR.Router.list().forEach(function (def) {
      if (def.id !== b) return;
      def.lenses.forEach(function (l) {
        var t = l.target;
        if (!OR.boardDefs[t[0]] || !OR.boardDefs[t[0]][t[1]]) missing.push('lens:' + t[0] + '/' + t[1]);
      });
    });
  });

  if (missing.length) {
    console.error('[ORBIT] 模块清单缺失：' + missing.join(', '));
    document.documentElement.setAttribute('data-manifest-missing', missing.join(','));
  } else {
    document.documentElement.setAttribute('data-manifest-ok', '1');
  }

  OR.MANIFEST = {
    version: 'orbit-maturity-2026-12-13',
    modules: need,
    boards: boards,
    check: function () { return missing.slice(); }
  };
})();
