/* ============================================================================
   main.js —— 启动序列
   ========================================================================== */
(function () {
  'use strict';
  var OR = window.OR, U = OR.U, S = OR.S;

  function boot() {
    OR.buildShell();

    // 先按 URL 预设路由，避免数据到达后闪一下默认页
    var r = OR.parseHash();
    if (r) {
      S.board = r.board; S.lens = r.lens; S.lastLens[r.board] = r.lens;
      if (r.station) S.traceStation = r.station;
      if (r.sel) S.selTrain = r.sel;
      if (r.t0 != null && r.t1 != null) S.view = { t0: r.t0, t1: r.t1 };
      if (r.t != null) { S.t = r.t; S.tF = r.t; }
      if (r.pause === false) S.playing = true;
    }

    OR.load().then(function () {
      var bootEl = U.$('#boot');
      if (S.error) {
        if (bootEl) bootEl.classList.add('gone');
        OR.render();
        OR.toast('数据集不可用：' + S.error, 'err');
        return;
      }
      if (!S.traceStation) S.traceStation = (S.traceStations && S.traceStations[0]) || 1;
      OR.Interventions.init();
      OR.Time.init();
      if (r && r.t != null) OR.Time.seek(r.t, { pause: r.pause !== false, sync: false });
      OR.updateChips();
      OR.go(S.board, S.lens);
      setTimeout(function () { if (bootEl) bootEl.classList.add('gone'); }, 200);
      setTimeout(function () {
        var m = OR.metrics();
        console.info('[ORBIT] viewport ' + m.innerW + '×' + m.innerH +
          ' · scrollH=' + m.scrollH + ' · noScroll=' + m.noScroll +
          ' · dataset ' + (S.loadedMs || 0) + 'ms · run ' + (S.run && S.run.runId));
      }, 500);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
