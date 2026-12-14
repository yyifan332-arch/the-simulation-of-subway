/* ============================================================================
   charts/canvas.js —— Canvas 底座：DPR、尺寸监听、多层叠放、离屏缓存
   ========================================================================== */
(function () {
  'use strict';
  var OR = window.OR, U = OR.U;
  var CC = OR.charts2 = OR.charts2 || {};

  /**
   * CC.stack(host, layerCount, onResize)
   * @return {ctx(i), width(), height(), resize(), destroy(), offscreen(i)}
   */
  CC.stack = function (host, count, onResize) {
    count = count || 1;
    host.innerHTML = '';
    // 只在静态定位时补 relative：宿主若用 absolute;inset:0 撑满，不能被改成 relative（会塌成 0 高）
    if (getComputedStyle(host).position === 'static') host.style.position = 'relative';
    var wrap = document.createElement('div');
    wrap.className = 'canvas-host';
    host.appendChild(wrap);
    var list = [];
    for (var i = 0; i < count; i++) {
      var cv = document.createElement('canvas');
      cv.style.position = 'absolute';
      cv.style.inset = '0';
      cv.style.width = '100%';
      cv.style.height = '100%';
      wrap.appendChild(cv);
      list.push({ cv: cv, ctx: cv.getContext('2d') });
    }
    var W = 1, H = 1, dpr = 1;

    function resize() {
      var w = Math.max(1, host.clientWidth), h = Math.max(1, host.clientHeight);
      dpr = Math.min(2, window.devicePixelRatio || 1);
      W = w; H = h;
      list.forEach(function (l) {
        l.cv.width = Math.round(w * dpr);
        l.cv.height = Math.round(h * dpr);
        l.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      });
      if (onResize) onResize(w, h);
    }

    var ro = null;
    if (window.ResizeObserver) {
      ro = new ResizeObserver(U.debounce(resize, 50));
      ro.observe(host);
    }
    resize();

    return {
      ctx: function (i) { return list[i || 0].ctx; },
      cv: function (i) { return list[i || 0].cv; },
      width: function () { return W; },
      height: function () { return H; },
      resize: resize,
      destroy: function () { if (ro) ro.disconnect(); host.innerHTML = ''; }
    };
  };

  /** 离屏画布（静态层缓存用） */
  CC.offscreen = function (w, h) {
    var cv = document.createElement('canvas');
    cv.width = Math.max(1, Math.round(w));
    cv.height = Math.max(1, Math.round(h));
    return { cv: cv, ctx: cv.getContext('2d') };
  };

  /* 拥挤度 5 级（与 CSS --crowd-* 对齐） */
  CC.CROWD = [
    { fill: 'rgba(31,111,139,.55)', line: '#1f6f8b', name: '畅通' },
    { fill: 'rgba(63,167,160,.55)', line: '#3fa7a0', name: '较忙' },
    { fill: 'rgba(224,163,62,.60)', line: '#e0a33e', name: '拥挤' },
    { fill: 'rgba(217,98,43,.66)', line: '#d9622b', name: '超饱和' },
    { fill: 'rgba(192,43,69,.72)', line: '#c02b45', name: '限流' }
  ];
  CC.crowdLevel = function (r) {
    if (r < 0.3) return 0;
    if (r < 0.6) return 1;
    if (r < 0.8) return 2;
    if (r < 1) return 3;
    return 4;
  };
  CC.crowdName = function (r) { return CC.CROWD[CC.crowdLevel(r)].name; };

  /* 偏差 3 档 */
  CC.devColor = function (d) {
    var a = Math.abs(d);
    if (a <= 30) return '#3fd6a2';
    if (a <= 120) return '#f5b65f';
    return '#ff7185';
  };
})();
