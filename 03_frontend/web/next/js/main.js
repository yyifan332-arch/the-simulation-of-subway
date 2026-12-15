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
      if (r.ptype) S.platTypeOverride = r.ptype;
      if (r.layer) S.platLayer = r.layer;
      if (r.linekind) S.lineKindOverride = r.linekind;
      if (r.t != null) { S.t = r.t; S.tF = r.t; }
      if (r.pause === false) S.playing = true;
      if (r.train != null && S.board === 'simulate' && S.lens === 'scenario') {
        S.scenarioTrainFocus = +r.train;
        S.trainActionOpen = true;
      }
      if (r.source) {
        S.resultSource = r.source;
        try { localStorage.setItem('orbit:result-source', r.source); } catch (e) {}
      }
    }
    if (OR.ResultSource) OR.ResultSource.syncBody();

    OR.load().then(function () {
      var bootEl = U.$('#boot');
      if (S.error) {
        if (bootEl) bootEl.classList.add('gone');
        OR.render();
        OR.toast('数据集不可用：' + S.error, 'err');
        return;
      }
      if (!S.traceStation) S.traceStation = S.traceStations[0] || 12;
      OR.Interventions.init();
      OR.Time.init();
      if (OR.refreshTimeScale) OR.refreshTimeScale();
      if (r && r.t != null) OR.Time.seek(r.t, { pause: r.pause !== false, sync: false });
      OR.updateChips();
      OR.go(S.board, S.lens);
      if (r && r.mode === 'job' && OR.openTaskDrawer) OR.openTaskDrawer();
      setTimeout(function () { if (bootEl) bootEl.classList.add('gone'); }, 220);
      // 首屏之后打印一次“不滚动”自检，方便验收时在控制台看到
      setTimeout(function () {
        var m = OR.metrics();
        console.info('[ORBIT] viewport ' + m.innerW + '×' + m.innerH +
          ' · scrollH=' + m.scrollH + ' · noScroll=' + m.noScroll +
          ' · dataset ' + (S.loadedMs || 0) + 'ms');
      }, 600);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
