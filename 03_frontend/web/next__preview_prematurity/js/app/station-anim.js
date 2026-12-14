(function () {
  'use strict';
  var OR = window.OR, U = OR.U, S = OR.S;
  var AN = OR.StationAnim = {};
  var frameJob = null;
  var hostEl = null;
  var canvas = null;
  var ctx = null;
  var station = 0;
  var safeCapacity = 270;
  var lastT = -1;
  var lastCap = -1;

  function stationName(id) {
    var line = S.ds && S.ds.config && S.ds.config.line;
    var arr = (line && line.stations) || [];
    for (var i = 0; i < arr.length; i++) if (+arr[i].id === +id) return arr[i].name || ('站 ' + id);
    return '站 ' + String(id).padStart(2, '0');
  }

  function seriesValue(rows, stationIdx, t) {
    if (!rows || !rows.length) return null;
    var step = (S.ds.series && S.ds.series.step) || 10;
    var idx = U.clamp(Math.round(t / step), 0, Math.max(0, (rows[0] || []).length - 1));
    return rows[stationIdx] ? rows[stationIdx][idx] : null;
  }

  function currentTrains(t) {
    var out = [];
    S.trains.forEach(function (tr) {
      var stops = tr.stops || [];
      for (var i = 0; i < stops.length; i++) {
        var st = stops[i];
        if (st.station === station && t >= (st.arrive || 0) && t <= (st.depart || 0)) {
          out.push({ train: tr, stop: st, index: i });
          break;
        }
      }
    });
    return out;
  }

  function draw() {
    if (!canvas || !ctx) return;
    var w = hostEl.clientWidth || 600;
    var h = hostEl.clientHeight || 320;
    var dpr = Math.min(2, window.devicePixelRatio || 1);
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      canvas.style.width = w + 'px';
      canvas.style.height = h + 'px';
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    var t = S.t;
    if (t === lastT && safeCapacity === lastCap) return;
    lastT = t; lastCap = safeCapacity;
    ctx.clearRect(0, 0, w, h);
    var stat = S.stationStats[station - 1] || { id: station, peak: 0 };
    var series = (S.ds && S.ds.series && S.ds.series.data) || {};
    var pool = seriesValue(series.pool, station - 1, t);
    var waiting = seriesValue(series.waiting, station - 1, t);
    var door = seriesValue(series.doorOpen, station - 1, t);
    var shownPool = pool == null ? 0 : pool;
    var shownWait = waiting == null ? 0 : waiting;
    var waitRow = series.waiting && series.waiting[station - 1];
    var waitingMissing = !waitRow || !waitRow.some(function (v) { return v != null && v !== 0; });
    var over = Math.max(0, shownPool - safeCapacity);
    var cx = w * .42, cy = h * .58;
    var maxR = Math.min(w, h) * .28;
    var ratio = safeCapacity > 0 ? U.clamp(shownPool / safeCapacity, 0, 1.15) : 0;
    ctx.fillStyle = 'rgba(83,215,242,.06)';
    ctx.beginPath(); ctx.arc(cx, cy, maxR, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = 'rgba(83,215,242,.28)'; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(cx, cy, maxR, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * ratio); ctx.stroke();
    ctx.fillStyle = '#dff9ff';
    ctx.font = '400 24px "Segoe UI",system-ui';
    ctx.textAlign = 'center';
    ctx.fillText(String(shownPool), cx, cy - 2);
    ctx.fillStyle = 'rgba(154,175,189,.7)';
    ctx.font = '8px "Segoe UI",system-ui';
    ctx.fillText('在场 / 安全容量 ' + safeCapacity + ' · 分析参数', cx, cy + 14);

    ctx.textAlign = 'left';
    ctx.fillStyle = 'rgba(180,207,218,.9)';
    ctx.font = '10px "Segoe UI",system-ui';
    ctx.fillText('在场 ' + shownPool, cx + maxR + 20, cy - 42);
    ctx.fillStyle = waitingMissing ? '#f2bd72' : 'rgba(180,207,218,.9)';
    ctx.fillText(waitingMissing ? '候车：未采集（waiting 字段全为 0）' : '候车 ' + shownWait, cx + maxR + 20, cy - 24);
    ctx.fillStyle = over > 0 ? '#ff7185' : 'rgba(154,175,189,.75)';
    ctx.fillText('超容在场 ' + over + (over > 0 ? ' · 推导' : ' · 无超容'), cx + maxR + 20, cy - 6);
    if (door == null) ctx.fillText('门洞：未采集', cx + maxR + 20, cy + 12);
    else ctx.fillText('门洞：' + (door ? '开 · 值 ' + door : '关 · 值 0') + ' · 10 s 采样', cx + maxR + 20, cy + 12);
    var stageIdx = U.clamp(Math.floor(t / (S.stageSec || 900)), 0, Math.max(0, (stat.stages || []).length - 1));
    var stage = (stat.stages || [])[stageIdx] || {};
    ctx.fillStyle = 'rgba(154,175,189,.75)';
    ctx.fillText('阶段 ' + stageIdx + ' · 峰 ' + (stage.poolPeak || 0) + ' · 均 ' + Math.round(stage.poolAvg || 0) +
      ' · 候车均 ' + Math.round(stage.avgWait || 0) + ' s', cx + maxR + 20, cy + 30);
    ctx.fillStyle = 'rgba(120,150,163,.75)';
    ctx.font = '7px "Segoe UI",system-ui';
    ctx.fillText('10 s 采样 · 停站汇总 · 阶段聚合 900 s', 14, h - 12);

    var trains = currentTrains(t);
    var y = 30;
    ctx.fillStyle = 'rgba(200,220,228,.85)';
    ctx.font = '9px "Segoe UI",system-ui';
    ctx.fillText('当前站内列车 ' + trains.length, 14, y);
    trains.slice(0, 5).forEach(function (item, i) {
      y = 48 + i * 16;
      ctx.fillStyle = item.train.direction === 1 ? '#5ce1ff' : '#8b7cff';
      ctx.fillText('#' + item.train.trainID + ' · ' + (item.train.direction === 1 ? '上行' : '下行') +
        ' · 到 ' + U.clock(item.stop.arrive).slice(0, 5) + ' / 发 ' + U.clock(item.stop.depart).slice(0, 5) +
        ' · 上 ' + (item.stop.boarded || 0) + ' / 下 ' + (item.stop.alighted || 0), 14, y);
    });
  }

  function mount(container) {
    lastT = -1;
    lastCap = -1;
    hostEl = container;
    canvas = document.createElement('canvas');
    canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%';
    container.appendChild(canvas);
    ctx = canvas.getContext('2d');
    if (frameJob) OR.Frame.remove(frameJob);
    frameJob = OR.Frame.add(function () { draw(); return true; });
    draw();
  }

  function destroy() {
    if (frameJob) OR.Frame.remove(frameJob);
    frameJob = null;
    if (canvas && canvas.parentNode) canvas.parentNode.removeChild(canvas);
    canvas = null; ctx = null; hostEl = null;
  }
  AN.destroy = destroy;

  AN.open = function (id) {
    station = +id || 5;
    try {
      var saved = localStorage.getItem('orbit:station-safe-capacity');
      if (saved) safeCapacity = Math.max(1, +saved || 270);
    } catch (e) {}
    var mask = U.$('#focusMask'), panel = U.$('#focusPanel');
    if (!mask || !panel) return;
    panel.innerHTML =
      '<div class="focus-h"><span class="t">站台节点动画 · ' + String(station).padStart(2, '0') + ' · ' + U.esc(stationName(station)) + '</span><span class="s">NODE ANIMATION</span>' +
      '<div class="x"><button class="icon-btn" data-close-focus>' + OR.icon('close') + '</button></div></div>' +
      '<div class="focus-b station-anim-focus"><div id="stationAnimHost" style="position:absolute;inset:0"></div></div>' +
      '<div class="focus-foot"><label>安全容量 <input id="stationSafeCapacity" type="number" value="' + safeCapacity + '" min="1" step="10"/></label>' +
      '<span>节点级聚合回放 · 不表示社会力逐秒仿真</span></div>';
    mask.classList.add('open');
    mask.setAttribute('aria-hidden', 'false');
    mount(U.$('#stationAnimHost'));
    var input = U.$('#stationSafeCapacity');
    if (input) input.addEventListener('input', function () {
      safeCapacity = Math.max(1, +this.value || 270);
      try { localStorage.setItem('orbit:station-safe-capacity', String(safeCapacity)); } catch (e) {}
      draw();
    });
    var close = panel.querySelector('[data-close-focus]');
    if (close) close.addEventListener('click', function () { OR.closeFocus(); });
  };

  OR.on('ready', function () { safeCapacity = 270; });
})();
