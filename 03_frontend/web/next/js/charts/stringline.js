/* ============================================================================
   charts/stringline.js —— 运行图（计划/实际/偏差/拥挤底色 + 缩放/框选/悬停/选中）
   设计口径（见方案 5.5 F3）：
     · 只把 zoom 的 (k,tx) 换算成时间域后重绘 Canvas，不对整张 SVG 做缩放
     · 计划线（虚线）与实际线（实线，按偏差着色）同图叠加，偏差用颜色带表达
     · 框选（Shift+拖）→ 通知外部联动并缩放；双击复位
   ========================================================================== */
(function () {
  'use strict';
  var OR = window.OR, U = OR.U;
  var C2 = OR.charts2;

  var TICK_STEPS = [30, 60, 120, 300, 600, 900, 1200, 1800, 3600, 7200];

  C2.stringline = function (host, opts) {
    opts = opts || {};
    var M = { l: 46, r: 14, t: 14, b: 26 };
    var trains = (OR.S.trains || []).filter(function (t) { return OR.S.actualById[t.trainID]; });
    var n = OR.S.n || 20;
    var maxT = OR.S.maxT || 1;
    var planById = OR.S.planById || {};
    var actualById = OR.S.actualById || {};

    var view = { t0: 0, t1: maxT };
    if (opts.view && opts.view.t1 > opts.view.t0) { view.t0 = opts.view.t0; view.t1 = opts.view.t1; }
    var layers = { plan: true, actual: true, dev: true, heat: true };
    var refCap = opts.refCapacity || 0;
    var selected = opts.selected || null;
    var hover = null;
    var drag = null;           // {mode:'pan'|'brush', x0,y0,x1,y1, moved}
    var cursorT = OR.S.t || 0;

    var stack = C2.stack(host, 3, function () { rebuild(); });
    var tip = document.createElement('div');
    tip.className = 'overlay-tip';
    host.appendChild(tip);

    function X(t) { return M.l + (t - view.t0) / Math.max(1, view.t1 - view.t0) * (stack.width() - M.l - M.r); }
    function tAt(x) { return view.t0 + (x - M.l) / Math.max(1, stack.width() - M.l - M.r) * (view.t1 - view.t0); }
    function Y(st) { return M.t + ((st - 1) / Math.max(1, n - 1)) * (stack.height() - M.t - M.b); }

    /* ---------------- 预聚合：拥挤底色 ---------------- */
    var heat = null;
    function buildHeat() {
      var bucket = view.t1 - view.t0 > 3600 ? 300 : 60;
      var segCount = Math.max(1, n - 1);
      var buckets = Math.max(1, Math.ceil(maxT / bucket));
      var peak = new Float32Array(segCount * buckets);
      var cap = 600;
      trains.forEach(function (tr) {
        var st = tr.stops || (actualById[tr.trainID] && actualById[tr.trainID].stops);
        if (!st || !st.length) return;
        for (var i = 0; i < st.length - 1; i++) {
          var a = st[i], b = st[i + 1];
          var from = a.depart != null ? a.depart : a.arrive;
          var to = b.arrive;
          if (!(from < to)) continue;
          var seg = Math.min(a.station, b.station) - 1;
          if (seg < 0 || seg >= segCount) continue;
          var load = a.loadFactor != null ? a.loadFactor : (a.onboard || 0) / (refCap || tr.capacity || 600);
          var b0 = Math.max(0, Math.floor(from / bucket)), b1 = Math.min(buckets - 1, Math.floor(to / bucket));
          for (var k = b0; k <= b1; k++) {
            var idx = seg * buckets + k;
            if (load > peak[idx]) peak[idx] = load;
          }
        }
      });
      heat = { bucket: bucket, buckets: buckets, segCount: segCount, peak: peak, capacity: cap };
    }

    /* ---------------- 背景层：热力 + 网格 + 轴 ---------------- */
    function drawBg() {
      var ctx = stack.ctx(0), W = stack.width(), H = stack.height();
      ctx.clearRect(0, 0, W, H);

      if (layers.heat && heat) {
        var plotW = W - M.l - M.r;
        var rowH = (H - M.t - M.b) / Math.max(1, n - 1);
        for (var seg = 0; seg < heat.segCount; seg++) {
          var y = Y(seg + 1);
          for (var b = 0; b < heat.buckets; b++) {
            var v = heat.peak[seg * heat.buckets + b];
            if (v < 0.3) continue;
            var t0 = b * heat.bucket, t1 = t0 + heat.bucket;
            if (t1 < view.t0 || t0 > view.t1) continue;
            var x0 = Math.max(M.l, X(t0)), x1 = Math.min(W - M.r, X(t1));
            if (x1 <= x0) continue;
            ctx.fillStyle = C2.CROWD[C2.crowdLevel(v)].fill;
            ctx.globalAlpha = 0.5;
            ctx.fillRect(x0, y, x1 - x0, rowH);
            ctx.globalAlpha = 1;
          }
        }
      }

      // 横向站线
      ctx.strokeStyle = 'rgba(152,190,210,.08)';
      ctx.lineWidth = 1;
      var stepY = n > 16 ? 2 : 1;
      for (var s = 1; s <= n; s += stepY) {
        var yy = Math.round(Y(s)) + 0.5;
        ctx.beginPath(); ctx.moveTo(M.l, yy); ctx.lineTo(W - M.r, yy); ctx.stroke();
      }
      // 站名（左侧）
      ctx.fillStyle = 'rgba(154,175,189,.75)';
      ctx.font = '10px ui-monospace,Menlo,monospace';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      for (var s2 = 1; s2 <= n; s2 += stepY) {
        ctx.fillText(String(s2).padStart(2, '0'), M.l - 6, Y(s2));
      }

      // 时间轴
      var span = view.t1 - view.t0;
      var step = TICK_STEPS[TICK_STEPS.length - 1];
      for (var i = 0; i < TICK_STEPS.length; i++) {
        if (TICK_STEPS[i] / span * (W - M.l - M.r) >= 78) { step = TICK_STEPS[i]; break; }
      }
      ctx.strokeStyle = 'rgba(152,190,210,.10)';
      ctx.fillStyle = 'rgba(97,119,135,.95)';
      ctx.font = '10px ui-monospace,Menlo,monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      var start = Math.ceil(view.t0 / step) * step;
      for (var t = start; t <= view.t1; t += step) {
        var x = Math.round(X(t)) + 0.5;
        ctx.beginPath(); ctx.moveTo(x, M.t); ctx.lineTo(x, H - M.b); ctx.stroke();
        ctx.fillText(U.clock(t).slice(0, 5), x, H - M.b + 5);
      }
      ctx.strokeStyle = 'rgba(152,190,210,.18)';
      ctx.beginPath(); ctx.moveTo(M.l, H - M.b + 0.5); ctx.lineTo(W - M.r, H - M.b + 0.5); ctx.stroke();
    }

    /* ---------------- 运行线层 ---------------- */
    function linePath(ctx, stops, key) {
      ctx.beginPath();
      for (var i = 0; i < stops.length; i++) {
        var st = stops[i];
        var xa = X(st.arrive), xd = X(st.depart != null ? st.depart : st.arrive), y = Y(st.station);
        if (i === 0) ctx.moveTo(xa, y); else ctx.lineTo(xa, y);
        ctx.lineTo(xd, y);
      }
    }

    function drawFg() {
      var ctx = stack.ctx(1), W = stack.width(), H = stack.height();
      ctx.clearRect(0, 0, W, H);
      ctx.save();
      ctx.beginPath();
      ctx.rect(M.l, M.t - 2, W - M.l - M.r, H - M.t - M.b + 4);
      ctx.clip();

      var visible = [];
      for (var i = 0; i < trains.length; i++) {
        var tr = trains[i];
        var act = actualById[tr.trainID];
        if (!act || !act.stops || !act.stops.length) continue;
        if (act.stops[act.stops.length - 1].arrive < view.t0 || act.stops[0].arrive > view.t1) continue;
        visible.push(tr);
      }

      // 计划线
      if (layers.plan) {
        ctx.strokeStyle = 'rgba(83,215,242,.16)';
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        visible.forEach(function (tr) {
          var p = planById[tr.trainID];
          if (!p) return;
          linePath(ctx, p.stops, 'plan');
          ctx.stroke();
        });
        ctx.setLineDash([]);
      }

      // 实际线（按偏差着色）
      if (layers.actual) {
        visible.forEach(function (tr) {
          var act = actualById[tr.trainID], plan = planById[tr.trainID];
          var isSel = selected != null && +selected === +tr.trainID;
          var dim = selected != null && !isSel;
          var st = act.stops;
          for (var k = 0; k < st.length - 1; k++) {
            var a = st[k], b = st[k + 1];
            var d = 0;
            if (plan && plan.stops[k] && a.arrive != null && plan.stops[k].arrive != null) {
              d = a.arrive - plan.stops[k].arrive;
            }
            ctx.strokeStyle = layers.dev ? C2.devColor(d) : (isSel ? '#d9f6ff' : 'rgba(125,211,252,.55)');
            ctx.globalAlpha = dim ? 0.16 : (isSel ? 0.98 : 0.62);
            ctx.lineWidth = isSel ? 1.8 : 1;
            ctx.beginPath();
            ctx.moveTo(X(a.arrive), Y(a.station));
            ctx.lineTo(X(a.depart != null ? a.depart : a.arrive), Y(a.station));
            ctx.lineTo(X(b.arrive), Y(b.station));
            ctx.stroke();
          }
          ctx.globalAlpha = 1;
        });
      }

      // 选中列车的到站点
      if (selected != null) {
        var sel = actualById[selected];
        if (sel && sel.stops) {
          ctx.fillStyle = '#d9f6ff';
          sel.stops.forEach(function (st) {
            if (st.arrive < view.t0 || st.arrive > view.t1) return;
            ctx.beginPath(); ctx.arc(X(st.arrive), Y(st.station), 2.2, 0, Math.PI * 2); ctx.fill();
          });
        }
      }

      // 悬浮高亮
      if (hover && hover.stops) {
        ctx.strokeStyle = 'rgba(255,255,255,.85)';
        ctx.lineWidth = 1.4;
        linePath(ctx, hover.stops, 'hover');
        ctx.stroke();
      }

      ctx.restore();

      // 框选遮罩
      if (drag && drag.mode === 'brush' && drag.moved) {
        var x0 = Math.min(drag.x0, drag.x1), x1 = Math.max(drag.x0, drag.x1);
        ctx.fillStyle = 'rgba(83,215,242,.10)';
        ctx.fillRect(x0, M.t, x1 - x0, H - M.t - M.b);
        ctx.strokeStyle = 'rgba(83,215,242,.55)';
        ctx.strokeRect(x0 + 0.5, M.t + 0.5, x1 - x0 - 1, H - M.t - M.b - 1);
      }
    }

    /* ---------------- 游标层 ---------------- */
    function drawCursor() {
      var ctx = stack.ctx(2), W = stack.width(), H = stack.height();
      ctx.clearRect(0, 0, W, H);
      var x = X(cursorT);
      if (x < M.l || x > W - M.r) return;
      ctx.strokeStyle = 'rgba(255,255,255,.42)';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(x + 0.5, M.t); ctx.lineTo(x + 0.5, H - M.b); ctx.stroke();
      ctx.fillStyle = 'rgba(255,255,255,.75)';
      ctx.beginPath(); ctx.arc(x, M.t + 3, 2.4, 0, Math.PI * 2); ctx.fill();
    }

    function rebuild() { if (!stack) return; buildHeat(); drawBg(); drawFg(); drawCursor(); }

    /* ---------------- 命中测试 ---------------- */
    function pick(mx, my) {
      var best = null, bestD = 6;
      for (var i = 0; i < trains.length; i++) {
        var tr = trains[i], act = actualById[tr.trainID];
        if (!act || !act.stops) continue;
        var st = act.stops;
        for (var k = 0; k < st.length - 1; k++) {
          var a = st[k], b = st[k + 1];
          // 停站横段
          var xa = X(a.arrive), xd = X(a.depart != null ? a.depart : a.arrive), ya = Y(a.station);
          if (my > ya - 4 && my < ya + 4 && mx > Math.min(xa, xd) && mx < Math.max(xa, xd)) {
            var d0 = Math.abs(my - ya);
            if (d0 < bestD) { bestD = d0; best = { train: tr, stop: a, stops: st }; }
          }
          // 区间斜段
          var x2 = X(b.arrive), y2 = Y(b.station);
          var d = distToSeg(mx, my, xd, ya, x2, y2);
          if (d < bestD) { bestD = d; best = { train: tr, stop: a, stops: st }; }
        }
      }
      return best;
    }

    function distToSeg(px, py, x1, y1, x2, y2) {
      var dx = x2 - x1, dy = y2 - y1;
      var len2 = dx * dx + dy * dy;
      if (!len2) return Math.hypot(px - x1, py - y1);
      var t = U.clamp(((px - x1) * dx + (py - y1) * dy) / len2, 0, 1);
      return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
    }

    function showTip(hit, mx, my) {
      var act = actualById[hit.train.trainID];
      var plan = planById[hit.train.trainID];
      var idx = act.stops.indexOf(hit.stop);
      var dev = (plan && plan.stops[idx]) ? (hit.stop.arrive - plan.stops[idx].arrive) : 0;
      tip.innerHTML = '<b>#' + hit.train.trainID + '</b> · ' +
        (hit.train.direction === 1 ? '上行' : '下行') + '<br>' +
        '到 ' + U.clock(hit.stop.arrive) + ' · 站 ' + String(hit.stop.station).padStart(2, '0') + '<br>' +
        '偏差 <b style="color:' + C2.devColor(dev) + '">' + (dev > 0 ? '+' : '') + Math.round(dev) + ' s</b>' +
        '<br><span style="opacity:.7">载客 ' + (hit.stop.onboard || 0) + ' / ' + (hit.train.capacity || 600) + '</span>';
      tip.style.left = Math.min(stack.width() - 200, mx + 12) + 'px';
      tip.style.top = Math.max(4, my - 52) + 'px';
      tip.classList.add('show');
    }

    /* ---------------- 交互 ---------------- */
    var cvWrap = host.querySelector('.canvas-host');
    function local(e) {
      var r = cvWrap.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    }

    function onWheel(e) {
      if (!e.ctrlKey && Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
      e.preventDefault();
      var p = local(e);
      if (p.x < M.l) return;
      var anchor = tAt(p.x);
      var span = view.t1 - view.t0;
      var factor = e.deltaY > 0 ? 1.22 : 0.82;
      var next = U.clamp(span * factor, 60, maxT);
      var ratio = (anchor - view.t0) / span;
      var t0 = anchor - next * ratio;
      t0 = U.clamp(t0, 0, maxT - next);
      view.t0 = Math.round(t0); view.t1 = Math.round(t0 + next);
      rebuild();
      notifyWindow();
    }

    function onDown(e) {
      if (e.button !== 0) return;
      var p = local(e);
      if (p.x < M.l) return;
      drag = { mode: e.shiftKey ? 'brush' : 'pan', x0: p.x, y0: p.y, x1: p.x, y1: p.y, moved: false, t0: view.t0, t1: view.t1 };
      cvWrap.setPointerCapture && cvWrap.setPointerCapture(e.pointerId);
    }

    function onMove(e) {
      var p = local(e);
      if (drag) {
        if (Math.abs(p.x - drag.x0) > 3) drag.moved = true;
        drag.x1 = p.x; drag.y1 = p.y;
        if (drag.mode === 'pan' && drag.moved) {
          var span = drag.t1 - drag.t0;
          var dt = (drag.x0 - p.x) / Math.max(1, stack.width() - M.l - M.r) * span;
          var t0 = U.clamp(drag.t0 + dt, 0, maxT - span);
          view.t0 = Math.round(t0); view.t1 = Math.round(t0 + span);
        }
        drawFg();
        return;
      }
      var hit = pick(p.x, p.y);
      if (hit) {
        hover = hit.stops;
        showTip(hit, p.x, p.y);
        host.style.cursor = 'pointer';
      } else {
        hover = null;
        tip.classList.remove('show');
        host.style.cursor = 'crosshair';
      }
      drawFg();
    }

    function onUp(e) {
      if (!drag) return;
      var p = local(e);
      if (drag.mode === 'brush' && drag.moved) {
        var a = tAt(Math.min(drag.x0, p.x)), b = tAt(Math.max(drag.x0, p.x));
        if (b - a > 5) {
          var t0 = U.clamp(Math.round(a), 0, maxT), t1 = U.clamp(Math.round(b), 0, maxT);
          view.t0 = t0; view.t1 = t1;
          notifyWindow();
          if (opts.onWindow) opts.onWindow(t0, t1);
        }
      } else if (!drag.moved) {
        var hit = pick(p.x, p.y);
        selected = hit ? hit.train.trainID : null;
        if (opts.onSelect) opts.onSelect(selected);
      }
      drag = null;
      rebuild();
    }

    function notifyWindow() {
      if (opts.onView) opts.onView(view.t0, view.t1);
    }

    function dbl() {
      view.t0 = 0; view.t1 = maxT;
      rebuild(); notifyWindow();
    }

    cvWrap.addEventListener('wheel', onWheel, { passive: false });
    cvWrap.addEventListener('pointerdown', onDown);
    cvWrap.addEventListener('pointermove', onMove);
    cvWrap.addEventListener('pointerup', onUp);
    cvWrap.addEventListener('pointerleave', function () { tip.classList.remove('show'); hover = null; drawFg(); });
    cvWrap.addEventListener('dblclick', dbl);

    var offTime = OR.on('time:seek', function () { cursorT = OR.S.t; drawCursor(); });

    buildHeat(); drawBg(); drawFg(); drawCursor();

    var api = {
      destroy: function () {
        if (offTime) OR.off && OR.off('time:seek', offTime);
        cvWrap.removeEventListener('wheel', onWheel);
        cvWrap.removeEventListener('pointerdown', onDown);
        cvWrap.removeEventListener('pointermove', onMove);
        cvWrap.removeEventListener('pointerup', onUp);
        stack.destroy();
        if (tip.parentNode) tip.parentNode.removeChild(tip);
      },
      tick: function (t) { cursorT = t; drawCursor(); },
      redraw: rebuild,
      setSelected: function (id) { selected = id; drawFg(); },
      setRefCap: function (v) { refCap = +v || 0; rebuild(); },
      setLayers: function (o) { Object.keys(o).forEach(function (k) { layers[k] = o[k]; }); rebuild(); },
      setView: function (t0, t1) { view.t0 = t0; view.t1 = t1; rebuild(); },
      getView: function () { return { t0: view.t0, t1: view.t1 }; },
      resize: function () { stack.resize(); }
    };
    return api;
  };
})();
