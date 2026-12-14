/* ============================================================================
   charts/station.js —— 车站双模：节点（环形聚合，全站）/ 微观（社会力逐人，有轨迹的站）
   节点数据：series.data.{pool,waiting,entrance,alighting,leaving,doorOpen}（10 s 采样）
   ========================================================================== */
(function () {
  'use strict';
  var OR = window.OR, U = OR.U;
  var C2 = OR.charts2;

  function seriesValue(rows, idx, t, step) {
    if (!rows || !rows[idx]) return null;
    var i = U.clamp(Math.round(t / step), 0, Math.max(0, rows[idx].length - 1));
    var v = rows[idx][i];
    return v == null ? null : v;
  }

  C2.stationRing = function (host, opts) {
    opts = opts || {};
    var S = OR.S;
    var station = opts.station || 1;
    var cap = opts.capacity || 270;
    var stack = C2.stack(host, 1, function () { draw(); });
    var last = -1;

    function draw() {
      if (!stack) return;
      var ctx = stack.ctx(0), W = stack.width(), H = stack.height();
      ctx.clearRect(0, 0, W, H);
      var series = (S.ds && S.ds.series && S.ds.series.data) || {};
      var step = (S.ds && S.ds.series && S.ds.series.step) || 10;
      var t = S.t || 0;
      var idx = station - 1;
      var pool = seriesValue(series.pool, idx, t, step);
      var waiting = seriesValue(series.waiting, idx, t, step);
      var entrance = seriesValue(series.entrance, idx, t, step);
      var alighting = seriesValue(series.alighting, idx, t, step);
      var leaving = seriesValue(series.leaving, idx, t, step);
      var door = seriesValue(series.doorOpen, idx, t, step);
      var peak = ((S.stationStats || [])[idx] || {}).peak || 1;
      var shownPool = pool == null ? 0 : pool;

      var cx = W * 0.5, cy = H * 0.54;
      var R = Math.max(30, Math.min(W, H) * 0.3);
      var ratio = U.clamp(shownPool / Math.max(1, cap), 0, 1);
      var over = Math.max(0, shownPool - cap);

      // 底盘
      ctx.strokeStyle = 'rgba(152,190,210,.14)';
      ctx.lineWidth = 10;
      ctx.beginPath(); ctx.arc(cx, cy, R, 0, Math.PI * 2); ctx.stroke();

      // 在场 / 安全容量
      var col = over > 0 ? '#ff7185' : ratio > 0.75 ? '#f5b65f' : '#3fd6a2';
      ctx.strokeStyle = col;
      ctx.lineWidth = 10;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.arc(cx, cy, R, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * ratio);
      ctx.stroke();
      ctx.lineCap = 'butt';

      // 内环：候车 / 峰值 的相对比例
      var r2 = Math.max(10, R - 22);
      var wr = U.clamp((waiting || 0) / Math.max(1, peak), 0, 1);
      ctx.strokeStyle = 'rgba(83,215,242,.65)';
      ctx.lineWidth = 5;
      ctx.beginPath(); ctx.arc(cx, cy, r2, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * wr); ctx.stroke();

      // 中心数字
      ctx.fillStyle = '#eef6fb';
      ctx.font = '600 34px "Segoe UI",system-ui';
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(String(Math.round(shownPool)), cx, cy - 4);
      ctx.fillStyle = 'rgba(154,175,189,.8)';
      ctx.font = '11px "Segoe UI",system-ui';
      ctx.fillText('在场 / 安全容量 ' + cap, cx, cy + 24);
      if (over > 0) {
        ctx.fillStyle = '#ff7185';
        ctx.fillText('超容 ' + over + '（推导）', cx, cy + 42);
      }

      // 四角读数
      var items = [
        ['候车', waiting, 'rgba(83,215,242,.9)'],
        ['进站', entrance, 'rgba(63,214,162,.9)'],
        ['下车', alighting, 'rgba(245,182,95,.9)'],
        ['离站', leaving, 'rgba(143,134,255,.9)']
      ];
      ctx.textAlign = 'left';
      ctx.textBaseline = 'alphabetic';
      items.forEach(function (it, i) {
        var x = 14, y = 22 + i * 20;
        ctx.fillStyle = 'rgba(97,119,135,.9)';
        ctx.font = '11px "Segoe UI",system-ui';
        ctx.fillText(it[0], x, y);
        ctx.fillStyle = it[1];
        ctx.font = '600 14px "Segoe UI",system-ui';
        ctx.fillText(it[1] == null ? '未采集' : String(Math.round(it[1])), x + 34, y);
      });

      // 门洞
      ctx.font = '11px "Segoe UI",system-ui';
      ctx.fillStyle = door == null ? 'rgba(97,119,135,.9)' : door ? '#3fd6a2' : 'rgba(154,175,189,.8)';
      ctx.fillText('车门 ' + (door == null ? '未采集' : door ? '开启' : '关闭') + ' · 10 s 采样', 14, H - 14);
      last = t;
    }

    draw();

    return {
      destroy: function () { stack.destroy(); },
      tick: function (t) { if (Math.abs(t - last) >= 1) draw(); },
      setStation: function (s) { station = s; draw(); },
      setCapacity: function (c) { cap = c; draw(); },
      redraw: draw
    };
  };

  /** 微观模式：复用 charts.js 的逐人社会力回放（自带轨迹加载与动画） */
  C2.stationMicro = function (host, opts) {
    opts = opts || {};
    return OR.charts.platform(host, { station: opts.station, layer: opts.layer || 'passenger' });
  };

  /** 某站是否有轨迹 */
  C2.hasTrace = function (station) {
    var meta = (OR.S.ds && OR.S.ds.traceMeta) || {};
    return !!meta[station];
  };
})();
