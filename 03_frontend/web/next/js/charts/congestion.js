/* ============================================================================
   charts/congestion.js —— 拥挤度矩阵（区间 × 时段，5 级色带 + 阈值 + 悬停/点击）
   数据：trainRecords 的逐站 onboard / 定员，按 300 s 桶取峰值或均值。
   ========================================================================== */
(function () {
  'use strict';
  var OR = window.OR, U = OR.U;
  var C2 = OR.charts2;

  C2.congestion = function (host, opts) {
    opts = opts || {};
    var S = OR.S;
    var n = S.n || 20;
    var segCount = Math.max(1, n - 1);
    var maxT = S.maxT || 1;
    var bucket = opts.bucket || 300;
    var buckets = Math.max(1, Math.ceil(maxT / bucket));
    var threshold = opts.threshold != null ? opts.threshold : 0.8;
    var metric = opts.metric || 'peak';

    var acc = new Float32Array(segCount * buckets);
    var cnt = new Uint16Array(segCount * buckets);
    var peak = new Float32Array(segCount * buckets);

    (S.trains || []).forEach(function (tr) {
      var st = tr.stops || (S.actualById && S.actualById[tr.trainID] && S.actualById[tr.trainID].stops);
      if (!st || !st.length) return;
      var cap = tr.capacity || 600;
      for (var i = 0; i < st.length - 1; i++) {
        var a = st[i], b = st[i + 1];
        var from = a.depart != null ? a.depart : a.arrive;
        var to = b.arrive;
        if (!(from < to)) continue;
        var seg = Math.min(a.station, b.station) - 1;
        if (seg < 0 || seg >= segCount) continue;
        var rate = a.loadFactor != null ? a.loadFactor : (a.onboard || 0) / cap;
        var b0 = Math.max(0, Math.floor(from / bucket)), b1 = Math.min(buckets - 1, Math.floor(to / bucket));
        for (var k = b0; k <= b1; k++) {
          var idx = seg * buckets + k;
          acc[idx] += rate; cnt[idx] += 1;
          if (rate > peak[idx]) peak[idx] = rate;
        }
      }
    });

    function value(seg, b) {
      var i = seg * buckets + b;
      if (!cnt[i]) return null;
      return metric === 'mean' ? acc[i] / cnt[i] : peak[i];
    }

    var M = { l: 62, r: 12, t: 8, b: 24 };
    var hover = null;
    var stack = C2.stack(host, 1, function () { draw(); });
    var tip = document.createElement('div');
    tip.className = 'overlay-tip';
    host.appendChild(tip);

    function cw() { return (stack.width() - M.l - M.r) / buckets; }
    function rh() { return (stack.height() - M.t - M.b) / segCount; }

    function draw() {
      if (!stack) return;
      var ctx = stack.ctx(0), W = stack.width(), H = stack.height();
      ctx.clearRect(0, 0, W, H);
      var w = cw(), h = rh();

      for (var s = 0; s < segCount; s++) {
        for (var b = 0; b < buckets; b++) {
          var v = value(s, b);
          var x = M.l + b * w, y = M.t + s * h;
          if (v == null) {
            ctx.fillStyle = 'rgba(255,255,255,.015)';
            ctx.fillRect(x, y, Math.max(1, w - 0.6), Math.max(1, h - 0.6));
            continue;
          }
          var lv = C2.crowdLevel(v);
          ctx.fillStyle = C2.CROWD[lv].fill;
          ctx.globalAlpha = lv >= 3 ? 0.95 : 0.8;
          ctx.fillRect(x, y, Math.max(1, w - 0.6), Math.max(1, h - 0.6));
          ctx.globalAlpha = 1;
          if (v >= threshold) {
            ctx.strokeStyle = 'rgba(255,255,255,.55)';
            ctx.lineWidth = 1;
            ctx.strokeRect(x + 0.5, y + 0.5, Math.max(1, w - 1.6), Math.max(1, h - 1.6));
          }
        }
      }

      // 行标签（区间）
      ctx.fillStyle = 'rgba(154,175,189,.8)';
      ctx.font = '10px ui-monospace,Menlo,monospace';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      var stepS = segCount > 16 ? 2 : 1;
      for (var s2 = 0; s2 < segCount; s2 += stepS) {
        ctx.fillText(String(s2 + 1).padStart(2, '0') + '–' + String(s2 + 2).padStart(2, '0'),
          M.l - 8, M.t + s2 * h + h / 2);
      }

      // 时间刻度
      var every = Math.max(1, Math.round(3600 / bucket));
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      for (var b2 = 0; b2 < buckets; b2 += every) {
        var x2 = M.l + b2 * w;
        ctx.fillStyle = 'rgba(97,119,135,.95)';
        ctx.fillText(U.clock(b2 * bucket).slice(0, 5), x2 + 2, H - M.b + 5);
      }

      // 阈值线说明
      ctx.textAlign = 'left';
      ctx.fillStyle = 'rgba(255,255,255,.5)';
      ctx.fillText('白框 = ≥ ' + Math.round(threshold * 100) + '%', M.l + 2, 2);
    }

    function local(e) {
      var r = host.getBoundingClientRect();
      return { x: e.clientX - r.left, y: e.clientY - r.top };
    }

    function cell(p) {
      var b = Math.floor((p.x - M.l) / cw()), s = Math.floor((p.y - M.t) / rh());
      if (s < 0 || s >= segCount || b < 0 || b >= buckets) return null;
      return { seg: s, bucket: b, value: value(s, b) };
    }

    host.addEventListener('pointermove', function (e) {
      var p = local(e), c = cell(p);
      if (!c || c.value == null) { tip.classList.remove('show'); hover = null; return; }
      hover = c;
      var v = c.value;
      tip.innerHTML = '<b>区间 ' + String(c.seg + 1).padStart(2, '0') + '–' + String(c.seg + 2).padStart(2, '0') + '</b><br>' +
        U.clock(c.bucket * bucket) + ' – ' + U.clock((c.bucket + 1) * bucket) + '<br>' +
        '载客率 <b style="color:' + C2.CROWD[C2.crowdLevel(v)].line + '">' + Math.round(v * 100) + '%</b> · ' + C2.crowdName(v);
      tip.style.left = Math.min(stack.width() - 200, p.x + 12) + 'px';
      tip.style.top = Math.max(4, p.y - 46) + 'px';
      tip.classList.add('show');
    });
    host.addEventListener('pointerleave', function () { tip.classList.remove('show'); });
    host.addEventListener('click', function (e) {
      var p = local(e), c = cell(p);
      if (c && c.value != null && opts.onPick) opts.onPick({ seg: c.seg, t: c.bucket * bucket, value: c.value });
    });

    draw();

    return {
      destroy: function () { stack.destroy(); if (tip.parentNode) tip.parentNode.removeChild(tip); },
      setThreshold: function (v) { threshold = v; draw(); },
      setMetric: function (m) { metric = m; draw(); },
      redraw: draw,
      ranking: function (limit) {
        var out = [];
        for (var s = 0; s < segCount; s++) {
          var best = null, bestB = 0;
          for (var b = 0; b < buckets; b++) {
            var v = value(s, b);
            if (v != null && (!best || v > best)) { best = v; bestB = b; }
          }
          if (best != null) out.push({ seg: s, t: bestB * bucket, value: best });
        }
        out.sort(function (a, b) { return b.value - a.value; });
        return out.slice(0, limit || 10);
      }
    };
  };
})();
