/* ============================================================================
   frame.js - 单一动画调度器
   ========================================================================== */
(function () {
  'use strict';
  var OR = window.OR;
  var jobs = {};
  var nextId = 1;
  var running = false;
  var last = 0;

  function loop(now) {
    var dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    Object.keys(jobs).forEach(function (id) {
      var job = jobs[id];
      if (!job) return;
      var keep = true;
      try { keep = job.fn(now, dt) !== false; } catch (e) { keep = false; console.error(e); }
      if (!keep) delete jobs[id];
    });
    if (Object.keys(jobs).length) requestAnimationFrame(loop);
    else running = false;
  }

  OR.Frame = {
    add: function (fn) {
      var id = nextId++;
      jobs[id] = { fn: fn };
      if (!running) {
        running = true;
        last = performance.now();
        requestAnimationFrame(loop);
      }
      return id;
    },
    remove: function (id) {
      delete jobs[id];
    },
    clear: function (prefix) {
      Object.keys(jobs).forEach(function (id) {
        if (!prefix || String(id).indexOf(String(prefix)) === 0) delete jobs[id];
      });
    }
  };
})();
