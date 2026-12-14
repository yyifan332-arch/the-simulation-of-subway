/* ============================================================================
   charts.js —— 图表层
   · ECharts 只负责常规统计图（直方图 / 面积 / 环 / 仪表 / 排行 / 对比）
   · 签名图（态势带 / 运行图 / OD 弧流 / 站台 / 管道）全部手绘 canvas/SVG，
     避免默认皮肤带来的“模板感”
   ========================================================================== */
(function () {
  'use strict';
  var OR = window.OR, U = OR.U, S = OR.S;
  var CH = OR.charts = {};
  var themeReady = false;
  var anims = [];

  CH.stopAll = function () {
    anims.forEach(function (a) { try { a.stop = true; } catch (e) {} });
    anims = [];
  };
  CH.markAnims = function () { return anims.length; };
  CH.stopAnimsSince = function (n) {
    anims.slice(n).forEach(function (a) { try { a.stop = true; } catch (e) {} });
    anims = anims.slice(0, n);
  };
  function anim(fn) {
    var item = { stop: false };
    anims.push(item);
    if (OR.Frame) {
      OR.Frame.add(function (now) {
        if (item.stop) return false;
        fn(now);
        return true;
      });
    } else {
      function loop(now) {
        if (item.stop) return;
        fn(now);
        requestAnimationFrame(loop);
      }
      requestAnimationFrame(loop);
    }
    return item;
  }
  CH.anim = anim;

  /* ------------------------------------------------------------------ 主题 */
  function ensureTheme() {
    if (!window.echarts) return false;
    if (themeReady) return true;
    echarts.registerTheme('orbit', {
      color: OR.PALETTE,
      backgroundColor: 'transparent',
      textStyle: {
        fontFamily: '"Segoe UI","Microsoft YaHei UI",system-ui,sans-serif',
        fontSize: 9.5, color: '#8a94ab'
      },
      title: {
        textStyle: { color: '#e8edf7', fontSize: 11, fontWeight: 500 },
        subtextStyle: { color: '#5b6479', fontSize: 9 }
      },
      tooltip: {
        backgroundColor: 'rgba(9,13,20,.96)',
        borderColor: 'rgba(255,255,255,.10)',
        borderWidth: 1,
        padding: [6, 8],
        textStyle: { color: '#e8edf7', fontSize: 9.5 },
        extraCssText: 'box-shadow:0 12px 34px rgba(0,0,0,.55);border-radius:8px;'
      },
      legend: {
        textStyle: { color: '#8a94ab', fontSize: 9 },
        itemWidth: 8, itemHeight: 6, icon: 'roundRect'
      },
      categoryAxis: {
        axisLine: { lineStyle: { color: 'rgba(255,255,255,.08)' } },
        axisTick: { show: false },
        axisLabel: { color: '#5b6479', fontSize: 8.5, margin: 7 },
        splitLine: { show: false }
      },
      valueAxis: {
        axisLine: { show: false },
        axisTick: { show: false },
        axisLabel: { color: '#5b6479', fontSize: 8.5, margin: 6 },
        splitLine: { lineStyle: { color: 'rgba(255,255,255,.05)', type: 'dashed' } }
      }
    });
    themeReady = true;
    return true;
  }

  CH.init = function (el, option, opts) {
    if (!el || !ensureTheme()) return null;
    opts = opts || {};
    var c = echarts.init(el, 'orbit', { renderer: 'canvas' });
    c.setOption(option, true);
    S.charts.push(c);
    U.onResize(el, function () { try { c.resize(); } catch (e) {} });
    return c;
  };

  /* ------------------------------------------------------------------ 迷你趋势 */
  CH.spark = function (el, values, opts) {
    if (!el) return;
    opts = opts || {};
    var w = Math.max(20, el.clientWidth || 120), h = Math.max(16, el.clientHeight || 40);
    var vals = (values || []).filter(function (v) { return v != null; });
    if (vals.length < 2) { el.innerHTML = ''; return; }
    var min = Math.min.apply(null, vals), max = Math.max.apply(null, vals);
    var span = max - min || 1;
    var pad = 3;
    var pts = vals.map(function (v, i) {
      return [pad + i * (w - pad * 2) / (vals.length - 1), h - pad - ((v - min) / span) * (h - pad * 2)];
    });
    var line = 'M' + pts.map(function (p) { return p[0].toFixed(1) + ',' + p[1].toFixed(1); }).join('L');
    var area = line + 'L' + (w - pad) + ',' + (h - pad) + 'L' + pad + ',' + (h - pad) + 'Z';
    var color = opts.color || '#5ce1ff';
    var id = 'g' + Math.random().toString(36).slice(2, 7);
    el.innerHTML =
      '<svg width="100%" height="100%" viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none">' +
      '<defs><linearGradient id="' + id + '" x1="0" y1="0" x2="0" y2="1">' +
      '<stop offset="0" stop-color="' + color + '" stop-opacity=".28"/>' +
      '<stop offset="1" stop-color="' + color + '" stop-opacity="0"/></linearGradient></defs>' +
      '<path d="' + area + '" fill="url(#' + id + ')"/>' +
      '<path d="' + line + '" fill="none" stroke="' + color + '" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" opacity=".9"/>' +
      '<circle cx="' + pts[pts.length - 1][0].toFixed(1) + '" cy="' + pts[pts.length - 1][1].toFixed(1) + '" r="2" fill="' + color + '"/>' +
      '</svg>';
  };

  /* ------------------------------------------------------------------ 环形 KPI */
  CH.ring = function (el, pct, opts) {
    if (!el) return;
    opts = opts || {};
    var w = Math.max(40, Math.min(el.clientWidth || 80, el.clientHeight || 80));
    var r = w * 0.42, c = w / 2, circ = 2 * Math.PI * r;
    var color = opts.color || '#5ce1ff';
    var txt = opts.text == null ? '' :
      '<text x="' + c + '" y="' + (c + w * 0.055) + '" fill="#e8edf7" font-size="' + (w * 0.155) + '" font-weight="300" text-anchor="middle" font-family="Segoe UI,system-ui">' + opts.text + '</text>';
    el.innerHTML =
      '<svg width="100%" height="100%" viewBox="0 0 ' + w + ' ' + w + '">' +
      '<circle cx="' + c + '" cy="' + c + '" r="' + r + '" fill="none" stroke="rgba(255,255,255,.06)" stroke-width="3"/>' +
      '<circle cx="' + c + '" cy="' + c + '" r="' + r + '" fill="none" stroke="' + color + '" stroke-width="3" stroke-linecap="round" ' +
      'stroke-dasharray="' + circ + '" stroke-dashoffset="' + (circ * (1 - pct / 100)) + '" transform="rotate(-90 ' + c + ' ' + c + ')" ' +
      'style="filter:drop-shadow(0 0 5px ' + color + '88)"/>' + txt +
      '</svg>';
  };

  /* ------------------------------------------------------------------ 直方图 */
  CH.hist = function (el, rows, opts) {
    opts = opts || {};
    var labels = rows.map(function (r) { return opts.label ? opts.label(r.k) : r.k; });
    var data = rows.map(function (r) { return r.v; });
    var color = opts.color || '#5ce1ff';
    var option = {
      animationDuration: 760,
      animationEasing: 'cubicOut',
      grid: { left: 30, right: 8, top: 12, bottom: 18 },
      tooltip: {
        trigger: 'axis', axisPointer: { type: 'shadow', shadowStyle: { color: 'rgba(92,225,255,.05)' } },
        formatter: function (p) {
          var r = rows[p[0].dataIndex];
          return (opts.tipTitle ? opts.tipTitle(r.k) : r.k) + '<br/><b style="color:' + color + '">' + U.int(r.v) + '</b> ' + (opts.unit || '');
        }
      },
      xAxis: {
        type: 'category', data: labels,
        axisLabel: { interval: opts.interval == null ? 2 : opts.interval, fontSize: 8 },
        axisLine: { lineStyle: { color: 'rgba(255,255,255,.07)' } }
      },
      yAxis: { type: 'value', splitNumber: 3, axisLabel: { fontSize: 8 } },
      series: [{
        type: 'bar', data: data, barWidth: opts.barWidth || '58%',
        itemStyle: {
          borderRadius: [2, 2, 0, 0],
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: color + 'e6' },
            { offset: 1, color: color + '14' }
          ])
        },
        emphasis: { itemStyle: { color: color } },
        markLine: opts.mean != null ? {
          silent: true, symbol: 'none',
          lineStyle: { color: 'rgba(255,255,255,.28)', type: 'dashed', width: 1 },
          label: { show: false },
          data: [{ xAxis: opts.meanIndex }]
        } : undefined
      }]
    };
    return CH.init(el, option);
  };

  /* ------------------------------------------------------------------ 面积时序 */
  CH.area = function (el, x, series, opts) {
    opts = opts || {};
    var option = {
      animationDuration: 900,
      animationEasing: 'cubicOut',
      grid: { left: 30, right: 8, top: 12, bottom: 18 },
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'line', lineStyle: { color: 'rgba(92,225,255,.25)' } },
        formatter: function (ps) {
          var s = opts.tipTitle ? opts.tipTitle(ps[0].axisValue) : ps[0].axisValue;
          ps.forEach(function (p) {
            s += '<br/>' + p.marker + ' ' + p.seriesName + ' <b>' + U.int(p.value) + '</b>';
          });
          return s;
        }
      },
      legend: { show: !!opts.legend, top: 0, right: 0, itemGap: 8, textStyle: { fontSize: 8.5 } },
      xAxis: {
        type: 'category', data: x, boundaryGap: false,
        axisLabel: { interval: opts.interval == null ? 3 : opts.interval, fontSize: 8 }
      },
      yAxis: { type: 'value', splitNumber: 3, axisLabel: { fontSize: 8 } },
      series: series.map(function (s, i) {
        var color = s.color || OR.PALETTE[i % OR.PALETTE.length];
        return {
          name: s.name, type: 'line', data: s.data, smooth: 0.35, showSymbol: false,
          lineStyle: { width: 1.5, color: color, shadowColor: color + '55', shadowBlur: 8 },
          areaStyle: s.area === false ? undefined : {
            color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
              { offset: 0, color: color + '33' },
              { offset: 1, color: color + '00' }
            ])
          },
          emphasis: { focus: 'series' }
        };
      })
    };
    return CH.init(el, option);
  };

  /* ------------------------------------------------------------------ 环图 */
  CH.donut = function (el, parts, opts) {
    opts = opts || {};
    var total = parts.reduce(function (s, p) { return s + p.value; }, 0);
    var option = {
      animationDuration: 820,
      animationEasing: 'cubicOut',
      tooltip: { trigger: 'item', formatter: '{b}<br/><b>{c}</b>（{d}%）' },
      legend: {
        bottom: 2, left: 'center', itemGap: 10, icon: 'circle',
        itemWidth: 5, itemHeight: 5, textStyle: { fontSize: 8, color: '#8a94ab' }
      },
      series: [{
        type: 'pie', radius: ['56%', '78%'], center: ['50%', '43%'],
        avoidLabelOverlap: false, label: { show: false }, labelLine: { show: false },
        itemStyle: { borderColor: 'rgba(11,15,24,.95)', borderWidth: 2 },
        data: parts.map(function (p) { return { name: p.name, value: p.value, itemStyle: { color: p.color } }; }),
        emphasis: { scale: true, scaleSize: 4, itemStyle: { shadowBlur: 16, shadowColor: 'rgba(0,0,0,.45)' } }
      }],
      graphic: [{
        type: 'text', left: 'center', top: '37%',
        style: {
          text: opts.centerLabel || U.int(total), fill: '#e8edf7',
          font: '300 20px "Segoe UI",system-ui', textAlign: 'center'
        }
      }, {
        type: 'text', left: 'center', top: '48%',
        style: { text: opts.centerSub || '合计', fill: '#5b6479', font: '8.5px "Segoe UI",system-ui', textAlign: 'center' }
      }]
    };
    return CH.init(el, option);
  };

  /* ------------------------------------------------------------------ 仪表 */
  CH.gauge = function (el, value, max, opts) {
    opts = opts || {};
    var pct = Math.round(value / (max || 1) * 1000) / 10;
    var option = {
      animationDuration: 900,
      series: [{
        type: 'gauge', startAngle: 205, endAngle: -25, radius: '92%', center: ['50%', '58%'],
        min: 0, max: max, splitNumber: 4,
        progress: { show: true, width: 7, roundCap: true, itemStyle: { color: opts.color || '#5ce1ff' } },
        axisLine: { lineStyle: { width: 7, color: [[1, 'rgba(255,255,255,.06)']] } },
        axisTick: { show: false }, splitLine: { show: false }, axisLabel: { show: false },
        pointer: { show: false }, anchor: { show: false },
        detail: {
          valueAnimation: true, offsetCenter: [0, '2%'],
          formatter: function () {
            if (opts.detail != null) return '{v|' + opts.detail + '}\n{u|' + (opts.detailSub || '') + '}';
            return '{v|' + U.int(value) + '}\n{u|/ ' + U.int(max) + '}';
          },
          rich: {
            v: { fontSize: opts.detail != null ? 24 : 19, fontWeight: 300, color: '#e8edf7', lineHeight: 26 },
            u: { fontSize: 8, color: '#5b6479', lineHeight: 12 }
          }
        },
        title: { show: false },
        data: [{ value: value }]
      }]
    };
    var c = CH.init(el, option);
    if (opts.foot != null && el) {
      var f = document.createElement('div');
      f.style.cssText = 'position:absolute;left:0;right:0;bottom:4px;text-align:center;font-size:8.5px;color:#5b6479;letter-spacing:.05em';
      f.textContent = opts.foot;
      el.appendChild(f);
    }
    return c;
  };

  /* ------------------------------------------------------------------ 横向排行 */
  CH.barsH = function (el, rows, opts) {
    opts = opts || {};
    var labels = rows.map(function (r) { return r.name; }).reverse();
    var data = rows.map(function (r) { return r.value; }).reverse();
    var option = {
      animationDuration: 720,
      grid: { left: 34, right: 30, top: 8, bottom: 8 },
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' }, formatter: function (p) { return p[0].name + '<br/><b>' + U.int(p[0].value) + '</b>'; } },
      xAxis: { type: 'value', show: false },
      yAxis: { type: 'category', data: labels, axisLabel: { fontSize: 8, color: '#7b8499' }, axisLine: { show: false } },
      series: [{
        type: 'bar', data: data, barWidth: '46%',
        itemStyle: {
          borderRadius: [0, 2, 2, 0],
          color: new echarts.graphic.LinearGradient(0, 0, 1, 0, [
            { offset: 0, color: 'rgba(92,225,255,.18)' },
            { offset: 1, color: 'rgba(92,225,255,.92)' }
          ])
        },
        label: { show: true, position: 'right', fontSize: 8, color: '#8a94ab', formatter: function (p) { return U.int(p.value); } }
      }]
    };
    return CH.init(el, option);
  };

  /* ------------------------------------------------------------------ 双源对比 */
  CH.paired = function (el, cats, a, b, opts) {
    opts = opts || {};
    var option = {
      animationDuration: 820,
      grid: { left: 34, right: 8, top: 22, bottom: 20 },
      tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
      legend: { top: 0, right: 0, itemGap: 10, textStyle: { fontSize: 8.5 } },
      xAxis: { type: 'category', data: cats, axisLabel: { fontSize: 8, interval: 0 } },
      yAxis: { type: 'value', splitNumber: 3, axisLabel: { fontSize: 8 } },
      series: [
        { name: opts.aName || '运营侧', type: 'bar', data: a, barWidth: '32%', itemStyle: { borderRadius: [2, 2, 0, 0], color: 'rgba(139,124,255,.72)' } },
        { name: opts.bName || '乘客侧', type: 'bar', data: b, barWidth: '32%', itemStyle: { borderRadius: [2, 2, 0, 0], color: 'rgba(92,225,255,.82)' } }
      ]
    };
    return CH.init(el, option);
  };

  /* ------------------------------------------------------------------ 热区（DOM） */
  CH.heat = function (el, rows, opts) {
    opts = opts || {};
    var max = opts.max || 1;
    var cols = rows[0] ? rows[0].values.length : 12;
    var html = '<div class="heat-wrap"><div class="heat" style="--cols:' + cols + '">';
    rows.forEach(function (r, ri) {
      html += '<div class="heat-row">' +
        '<span class="heat-y">' + U.esc(r.label) + '</span>';
      r.values.forEach(function (v, ci) {
        html += '<span class="heat-c" style="background:' + U.heat(v, max) + '" data-tip="' +
          U.esc((opts.tip ? opts.tip(r, ci, v) : r.label + ' · ' + (opts.colFmt ? opts.colFmt(ci) : ci) + ' · ' + v)) + '"></span>';
      });
      html += '</div>';
    });
    html += '</div>';
    if (opts.xLabels) {
      html += '<div class="heat-x">' + opts.xLabels.map(function (x) { return '<span>' + x + '</span>'; }).join('') + '</div>';
    }
    html += '</div>';
    el.innerHTML = html;
    U.attachTips(el);
  };

  /* ------------------------------------------------------------------ 约束信号灯（DOM） */
  CH.signals = function (el, items) {
    var short = { C1: '安全', C2: '容量', C3: '候车', C4: '中断', C5: '折返', C6: '区间', C7: '偏差' };
    el.innerHTML = '<div class="signals">' + items.map(function (it) {
      var h = it.severity === 'ok' ? 100 : (it.severity === 'medium' ? 52 : (it.severity === 'nodata' ? 34 : 22));
      return '<div class="signal ' + it.severity + '" data-c="' + U.esc(it.code) + '" data-tip="' + U.esc(it.code + ' · ' + it.category + '<br/>' + it.detail) + '">' +
        '<span class="code">' + U.esc(it.code) + '</span>' +
        '<div class="lamp" style="height:' + h + '%"></div>' +
        '<span class="name">' + U.esc(short[it.code] || it.category.slice(0, 3)) + '</span>' +
        '</div>';
    }).join('') + '</div>';
    U.attachTips(el);
  };

  /* ------------------------------------------------------------------ 画布通用 */
  function setupCanvas(el) {
    var cv = document.createElement('canvas');
    cv.style.cssText = 'position:absolute;inset:0;width:100%;height:100%';
    el.appendChild(cv);
    var ctx = cv.getContext('2d');
    var api = { cv: cv, ctx: ctx, w: 1, h: 1, dpr: 1, resize: resize };
    function resize() {
      var w = Math.max(10, el.clientWidth), h = Math.max(10, el.clientHeight);
      var dpr = Math.min(2, window.devicePixelRatio || 1);
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
      cv.style.width = w + 'px'; cv.style.height = h + 'px';
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      api.w = w; api.h = h; api.dpr = dpr;
      if (api.onResize) api.onResize();
    }
    U.onResize(el, resize);
    resize();
    return api;
  }

  function font(size, weight) {
    return (weight || 400) + ' ' + size + 'px "Segoe UI","Microsoft YaHei UI",system-ui,sans-serif';
  }

  /* ------------------------------------------------------------------ 态势带 */
  CH.ribbonLegacy = function (el, opts) {
    opts = opts || {};
    var api = setupCanvas(el);
    var ctx = api.ctx, W = 1, H = 1;
    var hover = -1, selected = opts.selected || null;
    var stations = S.stationStats;
    var n = stations.length;
    var series = (S.ds.series && S.ds.series.data) || {};
    var poolRows = series.pool || [];
    var waitRows = series.waiting || [];
    var seriesStep = (S.ds.series && S.ds.series.step) || 10;

    function geom() {
      W = api.w; H = api.h;
      return { l: 22, r: 22, t: 14, b: 30 };
    }
    function xAt(i) {
      var g = geom();
      return g.l + (i + 0.5) * (W - g.l - g.r) / n;
    }
    function base() { return H * 0.60; }

    function trainPos(tr, t) {
      var plan = S.actualById[tr.trainID] || S.planById[tr.trainID];
      if (!plan || !plan.stops || plan.stops.length < 2) return null;
      var st = plan.stops;
      if (t < st[0].arrive || t > st[st.length - 1].depart) return null;
      for (var k = 0; k < st.length - 1; k++) {
        var a = st[k], b = st[k + 1];
        if (t >= a.depart && t <= b.arrive) {
          var f = (t - a.depart) / Math.max(1, b.arrive - a.depart);
          return { x: U.lerp(xAt(a.station - 1), xAt(b.station - 1), f), y: 0, dir: plan.direction || 1 };
        }
        if (t >= a.arrive && t < a.depart) return { x: xAt(a.station - 1), y: 0, dir: plan.direction || 1, dwell: true };
        if (t >= b.arrive && t <= b.depart) return { x: xAt(b.station - 1), y: 0, dir: plan.direction || 1, dwell: true };
      }
      return null;
    }

    function draw(now) {
      W = api.w; H = api.h;
      ctx.clearRect(0, 0, W, H);
      var g = geom(), b = base();
      var t = S.t;

      // 背景刻度
      ctx.strokeStyle = 'rgba(255,255,255,.035)';
      ctx.lineWidth = 1;
      for (var yy = g.t; yy < H - g.b; yy += 26) {
        ctx.beginPath(); ctx.moveTo(g.l, yy + .5); ctx.lineTo(W - g.r, yy + .5); ctx.stroke();
      }
      // 站点竖向参考线：把柱子和底部站号连起来，填掉下半部的空白
      ctx.strokeStyle = 'rgba(255,255,255,.022)';
      stations.forEach(function (s, i) {
        var x = xAt(i);
        ctx.beginPath(); ctx.moveTo(x + .5, g.t + 34); ctx.lineTo(x + .5, H - 22); ctx.stroke();
      });
      // 底部基线
      ctx.strokeStyle = 'rgba(255,255,255,.06)';
      ctx.beginPath(); ctx.moveTo(g.l, H - 22.5); ctx.lineTo(W - g.r, H - 22.5); ctx.stroke();

      // 站台压力柱（当前时刻，来自 10s 采样序列）
      var maxP = S.maxPool || 1;
      var idx = U.clamp(Math.round(t / seriesStep), 0, Math.max(0, (poolRows[0] || []).length - 1));
      var curVals = stations.map(function (s, i) { return poolRows[i] ? (poolRows[i][idx] || 0) : s.peak; });
      var stageIdx = U.clamp(Math.floor(t / (S.stageSec || 900)), 0, Math.max(0, S.stageCount - 1));
      var stageBoard = stations.map(function (s) { return (s.stages[stageIdx] && s.stages[stageIdx].boardings) || 0; });
      var maxStageB = Math.max.apply(null, stageBoard.concat([1]));
      var top6 = curVals.map(function (v, i) { return { v: v, i: i }; })
        .sort(function (a, b) { return b.v - a.v; }).slice(0, 6)
        .map(function (x) { return x.i; });
      stations.forEach(function (s, i) {
        var x = xAt(i);
        var cur = curVals[i];
        var h = (cur / maxP) * (H * 0.34);
        var grad = ctx.createLinearGradient(0, b - h, 0, b);
        grad.addColorStop(0, 'rgba(92,225,255,.42)');
        grad.addColorStop(1, 'rgba(92,225,255,.02)');
        ctx.fillStyle = grad;
        var bw = Math.max(3, Math.min(11, (W - 44) / n * 0.34));
        roundRect(ctx, x - bw / 2, b - h, bw, h, 2);
        ctx.fill();
        // 向下：本时段（15 min）上车量
        var h2 = (stageBoard[i] / maxStageB) * (H * 0.16);
        var grad3 = ctx.createLinearGradient(0, b + 18, 0, b + 18 + h2);
        grad3.addColorStop(0, 'rgba(139,124,255,.05)');
        grad3.addColorStop(1, 'rgba(139,124,255,.40)');
        ctx.fillStyle = grad3;
        roundRect(ctx, x - bw / 2, b + 18, bw, h2, 2);
        ctx.fill();
        // 当前值最高的 6 个站显示读数（随时间变化）
        if (top6.indexOf(i) >= 0) {
          ctx.fillStyle = 'rgba(190,240,255,.8)';
          ctx.font = font(7);
          ctx.textAlign = 'center';
          ctx.fillText(cur, x, b - h - 4);
        }
        // 站名
        if (i % 2 === 0 || i === n - 1) {
          ctx.fillStyle = 'rgba(120,133,156,.78)';
          ctx.font = font(8);
          ctx.textAlign = 'center';
          ctx.fillText(String(s.id).padStart(2, '0'), x, H - 8);
        }
      });

      // 轨道
      var grad2 = ctx.createLinearGradient(g.l, 0, W - g.r, 0);
      grad2.addColorStop(0, 'rgba(92,225,255,.10)');
      grad2.addColorStop(.5, 'rgba(255,255,255,.30)');
      grad2.addColorStop(1, 'rgba(139,124,255,.14)');
      ctx.strokeStyle = grad2;
      ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.moveTo(g.l, b); ctx.lineTo(W - g.r, b); ctx.stroke();

      // 车站节点
      stations.forEach(function (s, i) {
        var x = xAt(i), on = (hover === i) || (selected === s.id);
        if (on) {
          ctx.fillStyle = 'rgba(92,225,255,.16)';
          ctx.beginPath(); ctx.arc(x, b, 7, 0, Math.PI * 2); ctx.fill();
        }
        ctx.fillStyle = on ? '#5ce1ff' : 'rgba(232,237,247,.55)';
        ctx.beginPath(); ctx.arc(x, b, on ? 3.4 : 2.1, 0, Math.PI * 2); ctx.fill();
      });

      // 列车：发光小胶囊（恢复上一版；颜色按负载）
      var active = 0;
      S.trains.forEach(function (tr) {
        var p = trainPos(tr, t);
        if (!p) return;
        active++;
        var up = p.dir === 1;
        var y = b + (up ? -12 : 12);
        var col = tr.lf > .85 ? '#ff6b81' : (tr.lf > .6 ? '#ffb86b' : '#5ce1ff');
        ctx.save();
        ctx.shadowColor = col; ctx.shadowBlur = 8;
        ctx.fillStyle = col;
        roundRect(ctx, p.x - 5.5, y - 2.2, 11, 4.4, 2.2);
        ctx.fill();
        ctx.restore();
        if (p.dwell) {
          ctx.strokeStyle = col + '55'; ctx.lineWidth = 1;
          ctx.beginPath(); ctx.arc(p.x, y, 6.5, 0, Math.PI * 2); ctx.stroke();
        }
      });

      // 角标
      ctx.textAlign = 'left';
      ctx.fillStyle = 'rgba(138,148,171,.8)';
      ctx.font = font(8.5);
      if (!opts.noCaption) ctx.fillText('LIVE NETWORK · ' + n + ' STATIONS · ' + (S.stats.trainCount || S.trains.length) + ' TRAINS', g.l, 12);
      ctx.textAlign = 'right';
      ctx.fillStyle = 'rgba(232,237,247,.9)';
      ctx.font = font(10, 500);
      ctx.fillText('T+' + U.clock(t), W - g.r, 13);
      ctx.textAlign = 'left';
      ctx.fillStyle = 'rgba(92,225,255,.62)';
      ctx.font = font(8);
      ctx.fillText(active + ' ACTIVE', g.l, opts.noCaption ? 44 : 27);
    }

    function roundRect(c, x, y, w, h, r) {
      if (h < .5) h = .5;
      c.beginPath();
      c.moveTo(x + r, y);
      c.arcTo(x + w, y, x + w, y + h, r);
      c.arcTo(x + w, y + h, x, y + h, r);
      c.arcTo(x, y + h, x, y, r);
      c.arcTo(x, y, x + w, y, r);
      c.closePath();
    }

    api.cv.addEventListener('mousemove', function (e) {
      var r = api.cv.getBoundingClientRect();
      var mx = e.clientX - r.left, my = e.clientY - r.top;
      var best = -1, bd = 24;
      stations.forEach(function (s, i) {
        var d = Math.abs(xAt(i) - mx);
        if (d < bd) { bd = d; best = i; }
      });
      hover = best;
      if (best >= 0) {
        var s = stations[best];
        var x = xAt(best), b = base();
        var hi = U.clamp(Math.round(S.t / seriesStep), 0, Math.max(0, (poolRows[0] || []).length - 1));
        var cur = poolRows[best] ? (poolRows[best][hi] || 0) : 0;
        var wait = waitRows[best] ? (waitRows[best][hi] || 0) : 0;
        OR.tip('<b>站 ' + s.id + '</b> · 当前在场 <span class="r">' + cur + '</span><br/>当前候车 ' + wait + ' · 全程峰值 ' + s.peak, x, b - 18);
        api.cv.style.cursor = 'pointer';
      } else {
        OR.tipHide();
        api.cv.style.cursor = 'default';
      }
    });
    api.cv.addEventListener('mouseleave', function () {
      hover = -1; OR.tipHide();
      api.cv.style.cursor = 'default';
    });
    api.cv.addEventListener('click', function () {
      if (hover >= 0) { OR.inspect && OR.inspect('station', stations[hover].id); }
    });

    var a = anim(function (now) { draw(now); });
    return { destroy: function () { a.stop = true; } };
  };

  /* ------------------------------------------------------------------ 运营态势模型 */
  var opsLinkCache = {};
  var opsEventCache = {};
  var opsEventCacheSize = 0;
  OR.on('ready', function () {
    opsLinkCache = {};
    opsEventCache = {};
    opsEventCacheSize = 0;
  });

  function opsPlan(tr) {
    return S.actualById[tr.trainID] || S.planById[tr.trainID];
  }

  function opsRoute(tr) {
    var plan = opsPlan(tr);
    if (!plan || !plan.stops || !plan.stops.length) return null;
    var first = plan.stops[0], last = plan.stops[plan.stops.length - 1];
    var start = first.station, end = last.station;
    return {
      start: start,
      end: end,
      direction: plan.direction || (end >= start ? 1 : -1),
      short: !((start === 1 && end === S.n) || (start === S.n && end === 1))
    };
  }

  function opsLinkedRun(tr) {
    if (opsLinkCache[tr.trainID] !== undefined) return opsLinkCache[tr.trainID];
    var route = opsRoute(tr), plan = opsPlan(tr);
    if (!route || !plan || !plan.stops.length) {
      opsLinkCache[tr.trainID] = null;
      return null;
    }
    var finalStop = plan.stops[plan.stops.length - 1];
    var best = null, bestGap = 241;
    S.trains.forEach(function (other) {
      if (other.trainID === tr.trainID) return;
      var op = opsPlan(other), oroute = opsRoute(other);
      if (!op || !op.stops || !op.stops.length || !oroute) return;
      if (oroute.direction === route.direction) return;
      if (op.stops[0].station !== route.end) return;
      var gap = (op.stops[0].depart || 0) - (finalStop.depart || 0);
      if (gap < -15 || gap > 240 || Math.abs(gap) >= Math.abs(bestGap)) return;
      best = other;
      bestGap = gap;
    });
    opsLinkCache[tr.trainID] = best;
    return best;
  }

  function opsState(tr, t) {
    var plan = opsPlan(tr);
    if (!plan || !plan.stops || !plan.stops.length) return null;
    var st = plan.stops;
    if (t < st[0].arrive || t > st[st.length - 1].depart) return null;
    for (var i = 0; i < st.length; i++) {
      var a = st[i];
      if (t >= a.arrive && t <= a.depart) {
        var rec = tr.stops && tr.stops[i] ? tr.stops[i] : {};
        return {
          state: i === st.length - 1 ? 'turnback' : 'dwell',
          station: a.station,
          stopIndex: i,
          stop: a,
          next: st[i + 1] || null,
          ratio: U.clamp((t - a.arrive) / Math.max(1, a.depart - a.arrive), 0, 1),
          load: rec.onboard || 0
        };
      }
      if (i < st.length - 1) {
        var b = st[i + 1];
        if (t > a.depart && t < b.arrive) {
          var f = U.clamp((t - a.depart) / Math.max(1, b.arrive - a.depart), 0, 1);
          var rec2 = tr.stops && tr.stops[i] ? tr.stops[i] : {};
          return {
            state: 'run',
            station: a.station + (b.station - a.station) * f,
            stopIndex: i,
            stop: a,
            next: b,
            ratio: f,
            load: rec2.onboard || 0
          };
        }
      }
    }
    return null;
  }

  function opsTrainSnapshot(t) {
    var out = [];
    S.trains.forEach(function (tr) {
      var pos = opsState(tr, t);
      if (!pos) return;
      var route = opsRoute(tr);
      out.push({ train: tr, pos: pos, route: route, link: opsLinkedRun(tr) });
    });
    return out;
  }

  function opsEventRows(t, selected, limit) {
    var cacheKey = Math.round(t) + '|' + (selected || 0) + '|' + (limit || 3);
    if (opsEventCache[cacheKey]) return opsEventCache[cacheKey];
    var rows = [];
    var from = t - 75, to = t + 105;
    function add(row) {
      if (!row || row.t < from || row.t > to) return;
      var key = row.t + '|' + row.type + '|' + row.trainID;
      for (var i = 0; i < rows.length; i++) if (rows[i]._key === key) return;
      row._key = key;
      rows.push(row);
    }
    S.trains.forEach(function (tr) {
      var plan = opsPlan(tr), route = opsRoute(tr);
      if (!plan || !route) return;
      var st = plan.stops || [];
      var selectedTrain = +selected === tr.trainID;
      st.forEach(function (stop, i) {
        var isLast = i === st.length - 1;
        var priority = selectedTrain ? 0 : (isLast || route.short ? 1 : 4);
        if (selectedTrain || isLast || route.short) {
          add({
            t: stop.arrive, type: 'arrive', trainID: tr.trainID, station: stop.station,
            label: '#' + tr.trainID + ' 到站', priority: priority
          });
        }
        if (selectedTrain || isLast) {
          add({
            t: stop.depart, type: isLast ? 'turnback' : 'depart', trainID: tr.trainID, station: stop.station,
            label: isLast ? '#' + tr.trainID + ' 折返' : '#' + tr.trainID + ' 发车', priority: selectedTrain ? 0 : 1
          });
        }
      });
    });
    var drafts = OR.Interventions && OR.Interventions.list ? OR.Interventions.list() : [];
    drafts.forEach(function (d) {
      add({
        t: d.effectiveAt, type: 'intervention', trainID: 0, station: 0,
        label: '参数干预 · ' + d.label, priority: 2
      });
    });
    rows.sort(function (a, b) {
      return a.priority - b.priority || Math.abs(a.t - t) - Math.abs(b.t - t);
    });
    rows.forEach(function (r) { delete r._key; });
    var result = { rows: rows.slice(0, limit || 3), total: rows.length };
    opsEventCache[cacheKey] = result;
    opsEventCacheSize++;
    if (opsEventCacheSize > 1800) {
      opsEventCache = {};
      opsEventCacheSize = 0;
      opsEventCache[cacheKey] = result;
      opsEventCacheSize = 1;
    }
    return result;
  }

  CH.ops = {
    route: opsRoute,
    state: opsState,
    linkedRun: opsLinkedRun,
    snapshot: function (t) {
      var active = opsTrainSnapshot(t);
      var running = 0, dwell = 0, turnback = 0, short = 0;
      active.forEach(function (x) {
        if (x.pos.state === 'turnback') turnback++;
        else if (x.pos.state === 'dwell') dwell++;
        else running++;
        if (x.route && x.route.short) short++;
      });
      return {
        active: active, running: running, dwell: dwell, turnback: turnback,
        short: short, holding: 0
      };
    },
    detail: function (id, t) {
      var train = S.trains.filter(function (x) { return x.trainID === +id; })[0];
      if (!train) return null;
      var plan = opsPlan(train), route = opsRoute(train), pos = opsState(train, t), link = opsLinkedRun(train);
      if (!plan || !route) return null;
      var stopIndex = pos ? pos.stopIndex : 0;
      var rec = train.stops && train.stops[stopIndex] ? train.stops[stopIndex] : {};
      return {
        train: train,
        plan: plan,
        route: route,
        pos: pos,
        stop: plan.stops[stopIndex],
        stopIndex: stopIndex,
        next: plan.stops[stopIndex + 1] || null,
        link: link,
        load: rec.onboard || 0,
        lf: train.capacity ? (rec.onboard || 0) / train.capacity : 0,
        eventRows: opsEventRows(t, +id, 4).rows
      };
    },
    events: opsEventRows
  };

  /* ------------------------------------------------------------------ 运营态势演出带 */
  CH.ribbon = function (el, opts) {
    opts = opts || {};
    var api = setupCanvas(el);
    var ctx = api.ctx, W = 1, H = 1;
    var focusMode = opts.mode === 'focus';
    var hover = null, selected = opts.selected || null;
    var scenarioName = opts.scenario || null;
    var stationHover = -1;
    var trainHit = [];
    var sceneAt = 0;
    var stations = S.stationStats;
    var n = stations.length;
    var series = (S.ds.series && S.ds.series.data) || {};
    var poolRows = series.pool || [];
    var waitRows = series.waiting || [];
    var seriesStep = (S.ds.series && S.ds.series.step) || 10;
    var upColor = '#53d7f2', downColor = '#9a8eff', warnColor = '#f5b65f', dangerColor = '#ff7185';

    function geom() {
      W = api.w; H = api.h;
      return focusMode ?
        { l: 46, r: 46, t: 46, b: 58 } :
        { l: 18, r: 18, t: 32, b: 22 };
    }
    function xAt(station) {
      var g = geom();
      return g.l + ((station - 1) / Math.max(1, n - 1)) * (W - g.l - g.r);
    }
    function laneY(dir) {
      var g = geom();
      var top = g.t + (H - g.t - g.b) * .43;
      var gap = Math.max(17, Math.min(34, (H - g.t - g.b) * .13));
      return dir === 1 ? top : top + gap;
    }
    function currentPool() {
      var idx = U.clamp(Math.round(S.t / seriesStep), 0, Math.max(0, ((poolRows[0] || []).length - 1)));
      var out = {};
      stations.forEach(function (s, i) {
        out[s.id] = poolRows[i] ? (poolRows[i][idx] || 0) : 0;
      });
      return out;
    }
    function stationName(id) {
      var line = S.ds && S.ds.config && S.ds.config.line;
      var arr = (line && line.stations) || [];
      for (var i = 0; i < arr.length; i++) {
        if (+arr[i].id === +id) return arr[i].name || ('站 ' + id);
      }
      return '站 ' + String(id).padStart(2, '0');
    }
    function roundRect(c, x, y, w, h, r) {
      if (h < .5) h = .5;
      c.beginPath();
      c.moveTo(x + r, y);
      c.arcTo(x + w, y, x + w, y + h, r);
      c.arcTo(x + w, y + h, x, y + h, r);
      c.arcTo(x, y + h, x, y, r);
      c.arcTo(x, y, x + w, y, r);
      c.closePath();
    }
    function drawLoop(x, dir, color, active, selectedLoop) {
      var g = geom(), y1 = laneY(1), y2 = laneY(-1);
      var bend = Math.min(g.l * .62, 24);
      var outX = dir > 0 ? x - bend : x + bend;
      ctx.save();
      ctx.strokeStyle = selectedLoop ? color : 'rgba(170,199,215,.18)';
      ctx.lineWidth = selectedLoop ? 1.5 : 1;
      ctx.beginPath();
      ctx.moveTo(x, y1);
      ctx.bezierCurveTo(x + (dir > 0 ? -8 : 8), y1, outX, y1, outX, (y1 + y2) / 2);
      ctx.bezierCurveTo(outX, y2, x + (dir > 0 ? -8 : 8), y2, x, y2);
      ctx.stroke();
      if (active) {
        ctx.fillStyle = color;
        ctx.beginPath(); ctx.arc(outX, (y1 + y2) / 2, 1.8, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();
    }
    function smooth01(v) {
      v = U.clamp(v, 0, 1);
      // Smootherstep keeps velocity and acceleration continuous at both ends.
      return v * v * v * (v * (v * 6 - 15) + 10);
    }
    function turnGeometry(item, g, yUp, yDown) {
      if (!item || !item.route) return null;
      var station = item.route.end;
      var terminal = station === 1 || station === n;
      if (!terminal && !item.route.short) return null;
      var side = terminal ? (station === 1 ? -1 : 1) : (station > n / 2 ? 1 : -1);
      return {
        x: xAt(station),
        y1: yUp,
        y2: yDown,
        mid: (yUp + yDown) / 2,
        side: side,
        bulge: terminal ? Math.min(g.l * .6, 24) : 11,
        terminal: terminal
      };
    }
    function cubicPoint(p0, p1, p2, p3, t) {
      var u = 1 - t;
      return {
        x: u * u * u * p0.x + 3 * u * u * t * p1.x + 3 * u * t * t * p2.x + t * t * t * p3.x,
        y: u * u * u * p0.y + 3 * u * u * t * p1.y + 3 * u * t * t * p2.y + t * t * t * p3.y
      };
    }
    function turnPoint(geo, progress) {
      var x = geo.x, out = x + geo.side * geo.bulge;
      var top0 = { x: x, y: geo.y1 };
      var top1 = { x: out, y: geo.y1 };
      var top2 = { x: out, y: geo.mid };
      var top3 = { x: out, y: geo.mid };
      var bot0 = { x: out, y: geo.mid };
      var bot1 = { x: out, y: geo.y2 };
      var bot2 = { x: x + geo.side * geo.bulge * .35, y: geo.y2 };
      var bot3 = { x: x, y: geo.y2 };
      var t, p0, p1, p2, p3;
      if (progress < .5) {
        t = progress * 2;
        p0 = top0; p1 = top1; p2 = top2; p3 = top3;
      } else {
        t = (progress - .5) * 2;
        p0 = bot0; p1 = bot1; p2 = bot2; p3 = bot3;
      }
      var pt = cubicPoint(p0, p1, p2, p3, t);
      var ahead = cubicPoint(p0, p1, p2, p3, Math.min(1, t + .01));
      var behind = cubicPoint(p0, p1, p2, p3, Math.max(0, t - .01));
      return { x: pt.x, y: pt.y, angle: Math.atan2(ahead.y - behind.y, ahead.x - behind.x) };
    }
    function turnPose(item, pos, geo) {
      if (!geo || !pos || pos.state !== 'turnback') return null;
      var raw = U.clamp((pos.ratio - .34) / .52, 0, 1);
      var p = smooth01(raw);
      var pt = turnPoint(geo, p);
      var angleStart = geo.side > 0 ? 0 : Math.PI;
      var angleEnd = geo.side > 0 ? Math.PI : 0;
      return { x: pt.x, y: pt.y, angle: angleStart + (angleEnd - angleStart) * p, progress: p };
    }
    function drawTurnLoop(geo, active, selectedLoop) {
      if (!geo) return;
      ctx.save();
      ctx.strokeStyle = selectedLoop ? warnColor : 'rgba(245,182,95,.24)';
      ctx.lineWidth = selectedLoop ? 1.35 : 1;
      ctx.beginPath();
      ctx.moveTo(geo.x, geo.y1);
      ctx.bezierCurveTo(geo.x + geo.side * geo.bulge, geo.y1, geo.x + geo.side * geo.bulge, geo.mid, geo.x + geo.side * geo.bulge, geo.mid);
      ctx.bezierCurveTo(geo.x + geo.side * geo.bulge, geo.y2, geo.x + geo.side * geo.bulge * .35, geo.y2, geo.x, geo.y2);
      ctx.stroke();
      if (active) {
        ctx.fillStyle = warnColor;
        ctx.beginPath(); ctx.arc(geo.x + geo.side * geo.bulge, geo.mid, 1.8, 0, Math.PI * 2); ctx.fill();
      }
      ctx.restore();
    }
    function drawRotatedTrain(pose, load, width, selectedTrain, dim, shortRoute) {
      ctx.save();
      ctx.translate(pose.x, pose.y);
      ctx.rotate(pose.angle);
      drawTrainBody(0, 0, 1, load, width, selectedTrain, dim, shortRoute);
      ctx.restore();
    }
    function drawTrainBody(x, y, dir, load, width, selectedTrain, dim, shortRoute) {
      var w = width, h = focusMode ? 7 : 4.4;
      var body = selectedTrain ? '#effcff' : 'rgba(213,239,247,.82)';
      var lane = dir === 1 ? upColor : downColor;
      var fill = U.loadColor(load);
      ctx.save();
      ctx.globalAlpha = dim ? .25 : 1;
      ctx.shadowColor = lane;
      ctx.shadowBlur = selectedTrain ? 11 : (focusMode ? 5 : 3);
      ctx.fillStyle = 'rgba(7,20,31,.96)';
      roundRect(ctx, x - w / 2, y - h / 2, w, h, h / 2);
      ctx.fill();
      ctx.strokeStyle = body;
      ctx.lineWidth = selectedTrain ? 1.25 : .85;
      ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = 'rgba(4,15,24,.8)';
      ctx.lineWidth = .7;
      for (var i = 1; i < 4; i++) {
        var sx = x - w / 2 + (w / 4) * i;
        ctx.beginPath(); ctx.moveTo(sx, y - h / 2 + 1); ctx.lineTo(sx, y + h / 2 - 1); ctx.stroke();
      }
      ctx.globalAlpha = dim ? .2 : .72;
      ctx.fillStyle = fill;
      var fw = Math.max(1.5, w * U.clamp(load, .04, 1));
      roundRect(ctx, x - w / 2 + .8, y + h * .12, fw - 1.6, Math.max(.7, h * .22), .5);
      ctx.fill();
      ctx.globalAlpha = dim ? .3 : 1;
      ctx.fillStyle = lane;
      ctx.beginPath();
      if (dir === 1) {
        ctx.moveTo(x + w / 2 + 2.5, y);
        ctx.lineTo(x + w / 2 - .4, y - 1.7);
        ctx.lineTo(x + w / 2 - .4, y + 1.7);
      } else {
        ctx.moveTo(x - w / 2 - 2.5, y);
        ctx.lineTo(x - w / 2 + .4, y - 1.7);
        ctx.lineTo(x - w / 2 + .4, y + 1.7);
      }
      ctx.closePath(); ctx.fill();
      if (shortRoute && focusMode) {
        ctx.globalAlpha = .92;
        ctx.fillStyle = warnColor;
        ctx.fillRect(x - w / 2, y - h / 2 - 2.2, Math.max(7, w * .36), 1.2);
      }
      ctx.restore();
    }
    function drawStationLabels(g, activeStations) {
      var labelEvery = W > 1120 ? 2 : 3;
      stations.forEach(function (s, i) {
        var x = xAt(s.id);
        var selectedStation = stationHover === i;
        var active = activeStations[s.id];
        if (focusMode) {
          ctx.textAlign = 'center';
          ctx.fillStyle = selectedStation || active ? 'rgba(227,247,252,.94)' : 'rgba(129,153,166,.68)';
          ctx.font = font(7.5, selectedStation ? 500 : 400);
          ctx.fillText(String(s.id).padStart(2, '0'), x, g.t + 11);
          if (i % labelEvery === 0 || selectedStation) {
            ctx.fillStyle = selectedStation || active ? 'rgba(208,234,243,.92)' : 'rgba(105,130,144,.78)';
            ctx.font = font(8.3, selectedStation || active ? 500 : 400);
            var label = stationName(s.id);
            if (label.length > 7) label = label.slice(0, 7);
            ctx.fillText(label, x, i % 2 ? g.t + 36 : g.t + 24);
          }
        } else if (i % 2 === 0 || i === n - 1 || active) {
          ctx.textAlign = 'center';
          ctx.fillStyle = active ? 'rgba(111,218,238,.9)' : 'rgba(104,126,140,.62)';
          ctx.font = font(7);
          ctx.fillText(String(s.id).padStart(2, '0'), x, H - 7);
        }
      });
    }
    function drawEvents(g, events) {
      if (!focusMode || !events || !events.rows.length) return;
      var y = H - 18;
      var usable = W - g.l - g.r;
      var slot = usable / Math.max(3, events.rows.length);
      ctx.save();
      ctx.strokeStyle = 'rgba(152,190,210,.12)';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(g.l, y + .5); ctx.lineTo(W - g.r, y + .5); ctx.stroke();
      ctx.fillStyle = 'rgba(122,146,158,.64)';
      ctx.font = font(7, 500);
      ctx.textAlign = 'left';
      ctx.fillText('EVENT QUEUE', g.l, y - 26);
      events.rows.forEach(function (e, i) {
        var x = g.l + slot * (i + .5);
        var color = e.type === 'turnback' ? warnColor : (e.type === 'intervention' ? dangerColor : upColor);
        ctx.strokeStyle = 'rgba(152,190,210,.08)';
        ctx.beginPath(); ctx.moveTo(g.l + slot * i, y - 7); ctx.lineTo(g.l + slot * i, y + 5); ctx.stroke();
        ctx.fillStyle = color;
        ctx.beginPath(); ctx.arc(x, y, 2.4, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = color;
        ctx.globalAlpha = .45;
        ctx.beginPath(); ctx.arc(x, y, e.type === 'turnback' ? 5.5 : 4.2, 0, Math.PI * 2); ctx.stroke();
        ctx.globalAlpha = 1;
        var label = U.clock(e.t).slice(0, 5) + ' ' + e.label;
        ctx.font = font(7.2, 500);
        var lw = ctx.measureText(label).width;
        var lx = U.clamp(x - lw / 2, g.l + slot * i + 4, g.l + slot * (i + 1) - lw - 4);
        var ly = y - 17;
        ctx.fillStyle = 'rgba(9,22,33,.92)';
        roundRect(ctx, lx - 4, ly - 10, lw + 8, 12, 3);
        ctx.fill();
        ctx.fillStyle = color;
        ctx.textAlign = 'left';
        ctx.fillText(label, lx, ly - 1);
      });
      ctx.restore();
    }

    function draw(now) {
      W = api.w; H = api.h;
      ctx.clearRect(0, 0, W, H);
      var g = geom(), t = S.t;
      var animT = S.tF == null ? S.t : S.tF;
      var yUp = laneY(1), yDown = laneY(-1);
      var active = opsTrainSnapshot(animT);
      var events = opsEventRows(t, selected, 3);
      var pool = currentPool();
      var activeStations = {};
      active.forEach(function (item) {
        if (item.pos && item.pos.station != null) activeStations[Math.round(item.pos.station)] = true;
      });
      trainHit = [];

      ctx.strokeStyle = 'rgba(152,190,210,.035)';
      ctx.lineWidth = 1;
      stations.forEach(function (s) {
        var x = xAt(s.id);
        ctx.beginPath(); ctx.moveTo(x + .5, g.t + 40); ctx.lineTo(x + .5, H - g.b + 2); ctx.stroke();
      });
      drawStationLabels(g, activeStations);

      ctx.save();
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(83,215,242,.62)';
      ctx.lineWidth = focusMode ? 1.8 : 1.25;
      ctx.beginPath(); ctx.moveTo(g.l, yUp); ctx.lineTo(W - g.r, yUp); ctx.stroke();
      ctx.strokeStyle = 'rgba(154,142,255,.56)';
      ctx.beginPath(); ctx.moveTo(g.l, yDown); ctx.lineTo(W - g.r, yDown); ctx.stroke();
      ctx.globalAlpha = .16;
      ctx.strokeStyle = '#eefcff';
      ctx.lineWidth = .8;
      ctx.beginPath(); ctx.moveTo(g.l, yUp + 3); ctx.lineTo(W - g.r, yUp + 3); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(g.l, yDown - 3); ctx.lineTo(W - g.r, yDown - 3); ctx.stroke();
      ctx.restore();

      drawLoop(xAt(1), 1, upColor, activeStations[1], selected);
      drawLoop(xAt(n), -1, downColor, activeStations[n], selected);
      active.forEach(function (item) {
        if (!item.route || !item.route.short || item.route.end === 1 || item.route.end === n) return;
        if (item.train.trainID !== selected && item.pos.state !== 'turnback') return;
        drawTurnLoop(turnGeometry(item, g, yUp, yDown), item.pos.state === 'turnback', item.train.trainID === selected);
      });

      var maxP = S.maxPool || 1;
      stations.forEach(function (s, i) {
        var x = xAt(s.id), on = stationHover === i || activeStations[s.id];
        var pressure = pool[s.id] || 0;
        var ph = 2 + (pressure / maxP) * (focusMode ? 18 : 10);
        ctx.fillStyle = U.heat(pressure, maxP);
        ctx.fillRect(x - 1, yDown + 8, 2, ph);
        ctx.fillStyle = on ? '#c8f7ff' : 'rgba(204,225,234,.42)';
        ctx.beginPath(); ctx.arc(x, (yUp + yDown) / 2, on ? 2.8 : 1.9, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = on ? 'rgba(92,225,255,.46)' : 'rgba(152,190,210,.15)';
        ctx.beginPath(); ctx.moveTo(x + .5, yUp - 6); ctx.lineTo(x + .5, yDown + 6); ctx.stroke();
      });

      if (focusMode) {
        active.forEach(function (item) {
          if (!item.route || !item.route.short) return;
          var isSel = item.train.trainID === selected;
          ctx.save();
          ctx.globalAlpha = isSel ? .32 : .1;
          ctx.strokeStyle = warnColor;
          ctx.lineWidth = isSel ? 2 : 1;
          var y = item.route.direction === 1 ? yUp : yDown;
          ctx.beginPath();
          ctx.moveTo(xAt(item.route.start), y);
          ctx.lineTo(xAt(item.route.end), y);
          ctx.stroke();
          ctx.restore();
        });
      }

      active.forEach(function (item) {
        var tr = item.train, pos = item.pos, dir = item.route ? item.route.direction : 1;
        var y = laneY(dir);
        var x = xAt(pos.station);
        var isSel = tr.trainID === selected;
        var dim = selected && !isSel;
        var width = focusMode ? (isSel ? 28 : 22) : (isSel ? 16 : 11);
        var geo = turnGeometry(item, g, yUp, yDown);
        var pose = turnPose(item, pos, geo);
        var turning = pose && pose.progress > .005;
        var bodyX = turning ? pose.x : x;
        var bodyY = turning ? pose.y : y;
        if (turning) drawRotatedTrain(pose, tr.lf || 0, width, isSel, dim, item.route && item.route.short);
        else drawTrainBody(x, y, dir, tr.lf || 0, width, isSel, dim, item.route && item.route.short);
        trainHit.push({ id: tr.trainID, x: bodyX, y: bodyY, w: width + 7, h: focusMode ? 14 : 10 });

        if (pos.state === 'turnback' || (pos.state === 'dwell' && isSel)) {
          var ringCol = pos.state === 'turnback' ? warnColor : (dir === 1 ? upColor : downColor);
          ctx.save();
          ctx.globalAlpha = dim ? .2 : (pos.state === 'turnback' ? .94 : .48);
          ctx.strokeStyle = ringCol;
          ctx.lineWidth = isSel ? 1.6 : 1;
          ctx.beginPath(); ctx.arc(x, y, focusMode ? 10 : 6.5, 0, Math.PI * 2); ctx.stroke();
          if (pos.state === 'turnback') {
            ctx.beginPath();
            ctx.arc(x, y, focusMode ? 13 : 8.5, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * pos.ratio);
            ctx.stroke();
          }
          ctx.restore();
        } else if (pos.state === 'dwell') {
          ctx.save();
          ctx.globalAlpha = dim ? .12 : .36;
          ctx.fillStyle = dir === 1 ? upColor : downColor;
          ctx.fillRect(x - 4, y + (focusMode ? 5.5 : 3.5), 8, 1);
          ctx.restore();
        }
        if (isSel) {
          ctx.save();
          ctx.strokeStyle = 'rgba(239,252,255,.9)';
          ctx.lineWidth = 1.2;
          ctx.beginPath(); ctx.arc(bodyX, bodyY, focusMode ? 13 : 8.5, 0, Math.PI * 2); ctx.stroke();
          var tagText = turning ? '折返中 #' + tr.trainID : '#' + tr.trainID;
          var tagX = turning ? U.clamp(bodyX - geo.side * 43, 52, W - 52) : U.clamp(bodyX, 48, W - 48);
          var tagY = bodyY + (turning ? -14 : (dir === 1 ? -10 : 14));
          ctx.font = font(focusMode ? 8.5 : 7.5, 500);
          var tagW = ctx.measureText(tagText).width;
          if (turning) {
            ctx.fillStyle = 'rgba(8,21,32,.9)';
            roundRect(ctx, tagX - tagW / 2 - 4, tagY - 8, tagW + 8, 11, 3);
            ctx.fill();
            ctx.strokeStyle = 'rgba(245,182,95,.35)';
            ctx.stroke();
          }
          ctx.fillStyle = turning ? warnColor : 'rgba(239,252,255,.96)';
          ctx.textAlign = 'center';
          ctx.fillText(tagText, tagX, tagY);
          if (focusMode && item.route.short && !scenarioName && !turning) {
            ctx.fillStyle = warnColor;
            ctx.font = font(7.4, 500);
            ctx.fillText('短交路 ' + item.route.start + '→' + item.route.end, tagX, bodyY + (turning ? -23 : (dir === 1 ? -20 : 24)));
          }
          ctx.restore();
        }
      });

      if (selected) {
        var selItem = active.filter(function (x) { return x.train.trainID === selected; })[0];
        if (selItem && selItem.route) {
          var sy = selItem.route.direction === 1 ? yUp : yDown;
          ctx.save();
          ctx.setLineDash([3, 4]);
          ctx.strokeStyle = 'rgba(229,250,255,.32)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(xAt(selItem.route.start), sy);
          ctx.lineTo(xAt(selItem.route.end), sy);
          ctx.stroke();
          ctx.restore();
        }
      }

      drawScenario(g, active, yUp, yDown);
      drawEvents(g, events);
      ctx.textAlign = 'left';
      ctx.fillStyle = 'rgba(118,147,160,.76)';
      ctx.font = font(focusMode ? 8.2 : 7.6, 500);
      ctx.fillText((focusMode ? 'UPPER · 上行' : 'UP') + '  /  ' + (focusMode ? 'LOWER · 下行' : 'DOWN'), g.l, focusMode ? 14 : g.t + 4);
      ctx.textAlign = 'right';
      ctx.fillStyle = 'rgba(219,241,248,.78)';
      ctx.font = font(focusMode ? 9 : 8, 500);
      ctx.fillText('T+' + U.clock(t), W - g.r, focusMode ? 14 : g.t + 4);

      if (opts.onScene && now - sceneAt > 180) {
        sceneAt = now;
        opts.onScene({
          snapshot: CH.ops.snapshot(t),
          events: events,
          detail: selected ? CH.ops.detail(selected, t) : null
        });
      }
    }

    function drawScenario(g, active, yUp, yDown) {
      if (!scenarioName || !selected) return;
      var item = null;
      for (var i = 0; i < active.length; i++) {
        if (active[i].train.trainID === selected) { item = active[i]; break; }
      }
      if (!item) return;
      var x = xAt(item.pos.station);
      var dir = item.route ? item.route.direction : 1;
      var y = dir === 1 ? yUp : yDown;
      ctx.save();
      if (scenarioName === 'hold') {
        var front = null;
        active.forEach(function (other) {
          if (other.train.trainID === item.train.trainID || !other.route || other.route.direction !== dir) return;
          var ahead = dir === 1 ? other.pos.station > item.pos.station : other.pos.station < item.pos.station;
          if (!ahead) return;
          if (!front || Math.abs(other.pos.station - item.pos.station) < Math.abs(front.pos.station - item.pos.station)) front = other;
        });
        var holdX = x - dir * 9;
        ctx.strokeStyle = warnColor;
        ctx.lineWidth = 1.2;
        ctx.setLineDash([3, 3]);
        ctx.beginPath(); ctx.arc(x, y, focusMode ? 17 : 12, 0, Math.PI * 2); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = 'rgba(9,22,33,.94)';
        var hw = 76, hx = U.clamp(x - hw / 2, g.l, W - g.r - hw);
        var hy = dir === 1 ? y - 54 : y + 24;
        roundRect(ctx, hx, hy, hw, 14, 3); ctx.fill();
        ctx.fillStyle = warnColor;
        ctx.font = font(7.5, 500);
        ctx.textAlign = 'center';
        ctx.fillText('等待前车腾空', hx + hw / 2, hy + 10);
        ctx.fillStyle = warnColor;
        ctx.fillRect(holdX - 1, y - 7, 2, 14);
        if (front) {
          var fx = xAt(front.pos.station);
          ctx.strokeStyle = 'rgba(245,182,95,.52)';
          ctx.setLineDash([2, 4]);
          ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(fx, y); ctx.stroke();
        }
      } else if (scenarioName === 'disturb') {
        var endStation = U.clamp(item.pos.station + dir * 3, 1, n);
        var ex = xAt(endStation);
        var left = Math.min(x, ex), right = Math.max(x, ex);
        ctx.fillStyle = 'rgba(255,113,133,.055)';
        ctx.fillRect(left, y - 6, Math.max(2, right - left), 12);
        ctx.strokeStyle = 'rgba(255,113,133,.18)';
        ctx.lineWidth = 1;
        for (var sx = left; sx < right; sx += 7) {
          ctx.beginPath(); ctx.moveTo(sx, y + 5); ctx.lineTo(sx + 5, y - 5); ctx.stroke();
        }
        ctx.strokeStyle = dangerColor;
        ctx.lineWidth = 1.3;
        ctx.beginPath(); ctx.arc(x, y, focusMode ? 18 : 12, 0, Math.PI * 2); ctx.stroke();
        ctx.globalAlpha = .35;
        ctx.beginPath(); ctx.arc(x, y, focusMode ? 24 : 17, 0, Math.PI * 2); ctx.stroke();
        ctx.globalAlpha = 1;
        var dw = 92, dx = U.clamp(x - dw / 2, g.l, W - g.r - dw);
        var dy = dir === 1 ? y - 54 : y + 24;
        ctx.fillStyle = 'rgba(9,22,33,.94)';
        roundRect(ctx, dx, dy, dw, 14, 3); ctx.fill();
        ctx.fillStyle = dangerColor;
        ctx.font = font(7.5, 500);
        ctx.textAlign = 'center';
        ctx.fillText('扰动传播 · 区间限速', dx + dw / 2, dy + 10);
      }
      ctx.restore();
    }

    api.cv.addEventListener('mousemove', function (e) {
      var r = api.cv.getBoundingClientRect();
      var mx = e.clientX - r.left, my = e.clientY - r.top;
      var bestTrain = null, bestD = 18;
      trainHit.forEach(function (hit) {
        var d = Math.sqrt((mx - hit.x) * (mx - hit.x) + (my - hit.y) * (my - hit.y));
        if (d < bestD) { bestD = d; bestTrain = hit; }
      });
      hover = bestTrain ? bestTrain.id : null;
      stationHover = -1;
      for (var i = 0; i < stations.length; i++) {
        if (Math.abs(mx - xAt(stations[i].id)) < Math.max(10, (W - 80) / n * .25)) {
          stationHover = i;
          break;
        }
      }
      if (hover) {
        var detail = CH.ops.detail(hover, S.t);
        var status = detail && detail.pos ? (detail.pos.state === 'turnback' ? '折返' : (detail.pos.state === 'dwell' ? '停站' : '区间运行')) : '未在运行';
        OR.tip('<b>列车 #' + hover + '</b> · ' + status +
          (detail && detail.route ? '<br/>' + detail.route.start + '→' + detail.route.end + (detail.route.short ? ' · 短交路' : ' · 全程') : '') +
          (detail ? '<br/>负载 ' + U.pct(detail.lf * 100, 0) + ' · ' + U.int(detail.load) + ' 人' : ''), mx, my - 8);
        api.cv.style.cursor = 'pointer';
      } else if (stationHover >= 0) {
        var st = stations[stationHover];
        var idx = U.clamp(Math.round(S.t / seriesStep), 0, Math.max(0, ((poolRows[0] || []).length - 1)));
        var cur = poolRows[stationHover] ? (poolRows[stationHover][idx] || 0) : 0;
        var wait = waitRows[stationHover] ? (waitRows[stationHover][idx] || 0) : 0;
        OR.tip('<b>站 ' + String(st.id).padStart(2, '0') + ' · ' + stationName(st.id) + '</b>' +
          '<br/>当前在场 <span class="r">' + cur + '</span> · 候车 ' + wait, xAt(st.id), laneY(1) - 18);
        api.cv.style.cursor = 'pointer';
      } else {
        OR.tipHide();
        api.cv.style.cursor = 'default';
      }
    });
    api.cv.addEventListener('mouseleave', function () {
      hover = null; stationHover = -1; OR.tipHide();
      api.cv.style.cursor = 'default';
    });
    api.cv.addEventListener('click', function () {
      if (hover) {
        selected = hover;
        if (typeof opts.onSelect === 'function') opts.onSelect(hover);
      } else if (stationHover >= 0) {
        OR.inspect && OR.inspect('station', stations[stationHover].id);
      }
    });

    var a = anim(function (now) { draw(now); });
    return {
      destroy: function () { a.stop = true; },
      select: function (id) { selected = id; },
      setScenario: function (name) { scenarioName = name || null; }
    };
  };

  /* ------------------------------------------------------------------ 运行图 stringline */
  CH.stringline = function (el, opts) {
    opts = opts || {};
    var api = setupCanvas(el);
    var ctx = api.ctx, W = 1, H = 1;
    var hover = null, sel = opts.selected || null;
    var revealStart = performance.now();
    var allTrains = S.trains.filter(function (t) { return S.actualById[t.trainID]; });
    var n = S.n;

    function geo() { return { l: 36, r: 12, t: 16, b: 24 }; }
    function X(t) { var g = geo(); return g.l + (t / S.maxT) * (W - g.l - g.r); }
    function Y(st) { var g = geo(); return g.t + ((st - 1) / Math.max(1, n - 1)) * (H - g.t - g.b); }

    function stopsOf(tr, plan) {
      var p = plan ? S.planById[tr.trainID] : S.actualById[tr.trainID];
      return p ? p.stops : null;
    }
    function trace(stops) {
      ctx.beginPath();
      for (var i = 0; i < stops.length; i++) {
        var st = stops[i], y = Y(st.station);
        var xa = X(st.arrive), xd = X(st.depart);
        if (i === 0) ctx.moveTo(xa, y); else ctx.lineTo(xa, y);
        ctx.lineTo(xd, y);
      }
    }
    function posAt(tr, t) {
      var p = S.actualById[tr.trainID];
      if (!p || !p.stops) return null;
      var st = p.stops;
      if (t < st[0].arrive || t > st[st.length - 1].depart) return null;
      for (var k = 0; k < st.length; k++) {
        if (t >= st[k].arrive && t <= st[k].depart) return { y: st[k].station };
        if (k < st.length - 1 && t > st[k].depart && t < st[k + 1].arrive) {
          var f = (t - st[k].depart) / Math.max(1, st[k + 1].arrive - st[k].depart);
          return { y: st[k].station + (st[k + 1].station - st[k].station) * f };
        }
      }
      return null;
    }
    function devColor(d) {
      if (Math.abs(d) <= 2) return '#3ddc97';
      if (Math.abs(d) <= 10) return '#ffb86b';
      return '#ff6b81';
    }

    function draw(now) {
      W = api.w; H = api.h;
      ctx.clearRect(0, 0, W, H);
      var g = geo();
      var activeCount = 0;

      // 站点网格：20 站全标，主网格每 5 站加粗
      for (var s = 1; s <= n; s++) {
        var y = Y(s);
        var major = (s === 1 || s === n || s % 5 === 0);
        ctx.strokeStyle = major ? 'rgba(255,255,255,.075)' : 'rgba(255,255,255,.032)';
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(g.l, y + .5); ctx.lineTo(W - g.r, y + .5); ctx.stroke();
        ctx.fillStyle = major ? 'rgba(150,162,184,.9)' : 'rgba(91,100,121,.7)';
        ctx.font = font(8); ctx.textAlign = 'right';
        ctx.fillText(String(s).padStart(2, '0'), g.l - 6, y + 2.5);
      }
      // 时间刻度
      for (var t = 0; t <= S.maxT; t += 1800) {
        var x = X(t);
        ctx.strokeStyle = 'rgba(255,255,255,.035)';
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(x, g.t); ctx.lineTo(x, H - g.b); ctx.stroke();
        ctx.fillStyle = 'rgba(91,100,121,.8)';
        ctx.font = font(7.5); ctx.textAlign = 'center';
        ctx.fillText(U.clock(t).slice(0, 5), x, H - 8);
      }

      var prog = Math.min(1, (now - revealStart) / 900);
      prog = 1 - Math.pow(1 - prog, 3);
      var clipX = g.l + (W - g.l - g.r) * prog;

      ctx.save();
      ctx.beginPath(); ctx.rect(g.l, 0, Math.max(1, clipX - g.l), H); ctx.clip();

      // 计划线：110 班全画，虚线，极淡
      ctx.setLineDash([2, 3]);
      ctx.strokeStyle = 'rgba(255,255,255,.022)';
      ctx.lineWidth = .55;
      allTrains.forEach(function (tr) {
        if (opts.planAll === false && tr.trainID !== sel) return;
        var st = stopsOf(tr, true);
        if (!st) return;
        trace(st); ctx.stroke();
      });
      ctx.setLineDash([]);

      // 实际线：背景淡、当前时刻在跑的提亮
      allTrains.forEach(function (tr) {
        if (tr.trainID === sel) return;
        var st = stopsOf(tr, false);
        if (!st) return;
        var active = !!posAt(tr, S.t);
        var isHover = hover && hover.trainID === tr.trainID;
        var col = tr.direction === 1 ? '#5ce1ff' : '#8b7cff';
        ctx.strokeStyle = col;
        ctx.globalAlpha = isHover ? 1 : (active ? .92 : .12);
        ctx.lineWidth = isHover ? 1.5 : (active ? 1.35 : .55);
        if (active || isHover) { ctx.shadowColor = col; ctx.shadowBlur = 4; }
        trace(st); ctx.stroke();
        ctx.shadowBlur = 0;
      });
      ctx.globalAlpha = 1;

      // 选中车：白色实线 + 计划虚线
      var selTr = allTrains.filter(function (x) { return x.trainID === sel; })[0];
      if (selTr) {
        var selPlan = stopsOf(selTr, true);
        if (selPlan) {
          ctx.setLineDash([3, 4]); ctx.strokeStyle = 'rgba(92,225,255,.45)'; ctx.lineWidth = .9;
          trace(selPlan); ctx.stroke(); ctx.setLineDash([]);
        }
        var selAct = stopsOf(selTr, false);
        if (selAct) {
          ctx.save();
          ctx.strokeStyle = '#e8edf7'; ctx.lineWidth = 1.8;
          ctx.shadowColor = '#5ce1ff'; ctx.shadowBlur = 9;
          trace(selAct); ctx.stroke();
          ctx.restore();
        }
      }
      ctx.restore();

      // 当前时刻竖线 + 当前在跑列车的交点
      var cx = X(Math.min(S.t, S.maxT));
      allTrains.forEach(function (tr) {
        var p = posAt(tr, S.t);
        if (!p) return;
        activeCount++;
        var y = Y(p.y);
        var isSel = tr.trainID === sel;
        var col = tr.direction === 1 ? '#5ce1ff' : '#8b7cff';
        ctx.fillStyle = isSel ? '#ffffff' : col;
        ctx.beginPath(); ctx.arc(cx, y, isSel ? 3.8 : 2.8, 0, Math.PI * 2); ctx.fill();
        if (isSel) {
          ctx.strokeStyle = 'rgba(92,225,255,.55)'; ctx.lineWidth = 1;
          ctx.beginPath(); ctx.arc(cx, y, 7, 0, Math.PI * 2); ctx.stroke();
          ctx.fillStyle = 'rgba(232,237,247,.9)'; ctx.font = font(8, 500); ctx.textAlign = 'left';
          ctx.fillText('#' + tr.trainID, cx + 9, y - 5);
        }
      });

      // 选中车的停站点按偏差着色
      if (selTr) {
        var act = S.actualById[selTr.trainID], plan = S.planById[selTr.trainID];
        if (act && plan) {
          act.stops.forEach(function (st, i) {
            var p = plan.stops[i];
            if (!p) return;
            var d = (st.arrive || 0) - (p.arrive || 0);
            ctx.fillStyle = devColor(d);
            ctx.beginPath(); ctx.arc(X(st.arrive), Y(st.station), 2.2, 0, Math.PI * 2); ctx.fill();
          });
        }
      }

      // 当前时刻线
      ctx.save();
      ctx.strokeStyle = 'rgba(92,225,255,.85)'; ctx.lineWidth = 1;
      ctx.shadowColor = '#5ce1ff'; ctx.shadowBlur = 10;
      ctx.beginPath(); ctx.moveTo(cx, g.t); ctx.lineTo(cx, H - g.b); ctx.stroke();
      ctx.restore();
      ctx.fillStyle = 'rgba(92,225,255,.9)';
      ctx.font = font(8, 500); ctx.textAlign = 'left';
      ctx.fillText('T+' + U.clock(S.t), Math.min(cx + 4, W - 48), g.t + 8);

      // 角标
      ctx.textAlign = 'left';
      ctx.fillStyle = 'rgba(138,148,171,.75)';
      ctx.font = font(8);
      ctx.fillText(allTrains.length + ' RUNS · 全量 · 当前 ' + activeCount + ' 列在跑 · 白=选中 · 青上行 / 紫下行', g.l, 8);
      ctx.textAlign = 'right';
      ctx.fillStyle = 'rgba(138,148,171,.6)';
      ctx.font = font(7.5);
      ctx.fillText('偏差点：青≤2s · 琥珀≤10s · 红>10s', W - g.r, 8);
    }

    api.cv.addEventListener('mousemove', function (e) {
      var r = api.cv.getBoundingClientRect();
      var mx = e.clientX - r.left, my = e.clientY - r.top;
      var best = null, bd = 7;
      allTrains.forEach(function (tr) {
        var st = stopsOf(tr, false);
        if (!st) return;
        for (var i = 0; i < st.length; i++) {
          var a = st[i], y = Y(a.station);
          var d0 = distToSeg(mx, my, X(a.arrive), y, X(a.depart), y);
          if (d0 < bd) { bd = d0; best = tr; }
          if (i < st.length - 1) {
            var b = st[i + 1];
            var d1 = distToSeg(mx, my, X(a.depart), y, X(b.arrive), Y(b.station));
            if (d1 < bd) { bd = d1; best = tr; }
          }
        }
      });
      hover = best;
      if (best) {
        var pos = posAt(best, S.t);
        OR.tip('<b>列车 #' + best.trainID + '</b> · 方向 ' + (best.direction === 1 ? '上行' : '下行') +
          (pos ? '<br/>当前在跑 · 峰值 ' : '<br/>峰值 ') + '<span class="r">' + U.int(best.peak) + '</span> / ' + U.int(best.capacity) +
          '<br/>负载率 ' + U.pct(best.lf * 100, 0), mx, my - 6);
        api.cv.style.cursor = 'pointer';
      } else {
        OR.tipHide();
        api.cv.style.cursor = 'default';
      }
    });
    api.cv.addEventListener('mouseleave', function () { hover = null; OR.tipHide(); api.cv.style.cursor = 'default'; });
    api.cv.addEventListener('click', function () {
      if (hover) {
        if (typeof opts.onSelect === 'function') opts.onSelect(hover.trainID);
        else OR.inspect && OR.inspect('train', hover.trainID);
      }
    });

    var a = anim(function (now) { draw(now); });
    return { destroy: function () { a.stop = true; } };
  };

  function distToSeg(px, py, x1, y1, x2, y2) {
    var dx = x2 - x1, dy = y2 - y1;
    var len = dx * dx + dy * dy;
    var t = len ? U.clamp(((px - x1) * dx + (py - y1) * dy) / len, 0, 1) : 0;
    var x = x1 + t * dx, y = y1 + t * dy;
    return Math.hypot(px - x, py - y);
  }

  /* ------------------------------------------------------------------ 线路拓扑 */
  CH.topology = function (el, opts) {
    opts = opts || {};
    var api = setupCanvas(el);
    var ctx = api.ctx, W = 1, H = 1;
    var hover = -1;
    var n = S.n;

    function draw(now) {
      W = api.w; H = api.h;
      ctx.clearRect(0, 0, W, H);
      var L = 20, R = 20, base = H * 0.54;
      var x = function (i) { return L + (i + .5) * (W - L - R) / n; };
      // 方向带
      ctx.setLineDash([3, 7]); ctx.lineDashOffset = -(now / 45) % 10;
      [base - 9, base + 9].forEach(function (yy, k) {
        ctx.strokeStyle = k === 0 ? 'rgba(92,225,255,.30)' : 'rgba(139,124,255,.28)';
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(L, yy); ctx.lineTo(W - R, yy); ctx.stroke();
      });
      ctx.setLineDash([]);
      // 压力柱
      for (var i = 0; i < n; i++) {
        var s = S.stationStats[i];
        var h = (s.peak / (S.maxPool || 1)) * H * 0.26;
        var grd = ctx.createLinearGradient(0, base - h, 0, base);
        grd.addColorStop(0, 'rgba(92,225,255,.35)');
        grd.addColorStop(1, 'rgba(92,225,255,.02)');
        ctx.fillStyle = grd;
        ctx.fillRect(x(i) - 2, base - h, 4, h);
      }
      // 站点 + 标签
      for (var k = 0; k < n; k++) {
        var xx = x(k), on = hover === k || opts.station === k + 1;
        ctx.fillStyle = on ? '#5ce1ff' : 'rgba(232,237,247,.6)';
        ctx.beginPath(); ctx.arc(xx, base, on ? 3 : 1.8, 0, 7); ctx.fill();
        ctx.strokeStyle = 'rgba(255,255,255,.08)'; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(xx, base - 14); ctx.lineTo(xx, base + 14); ctx.stroke();
        if (k % 2 === 0 || k === n - 1) {
          ctx.fillStyle = 'rgba(120,133,156,.85)'; ctx.font = font(7.5); ctx.textAlign = 'center';
          ctx.fillText(String(k + 1).padStart(2, '0'), xx, H - 5);
        }
      }
      // 角标
      ctx.textAlign = 'left'; ctx.fillStyle = 'rgba(120,133,156,.75)'; ctx.font = font(8);
      ctx.fillText(n + ' STATIONS · 100s SECTION · 30s DWELL', L, 11);
      ctx.textAlign = 'right'; ctx.fillStyle = 'rgba(92,225,255,.6)';
      ctx.fillText('上行 ↑ / 下行 ↓', W - R, 11);
    }

    api.cv.addEventListener('mousemove', function (e) {
      var r = api.cv.getBoundingClientRect();
      var mx = e.clientX - r.left;
      var best = -1, bd = 12;
      for (var i = 0; i < n; i++) {
        var xx = 20 + (i + .5) * (api.w - 40) / n;
        var d = Math.abs(xx - mx);
        if (d < bd) { bd = d; best = i; }
      }
      hover = best;
      if (best >= 0) {
        var s = S.stationStats[best];
        OR.tip('<b>站 ' + (best + 1) + '</b> · 峰值 ' + s.peak + '<br/>到达 ' + U.int(s.arrivals) + ' · 上车 ' + U.int(s.boardings), mx, 30);
      } else OR.tipHide();
    });
    api.cv.addEventListener('mouseleave', function () { hover = -1; OR.tipHide(); });
    api.cv.addEventListener('click', function () { if (hover >= 0) OR.inspect && OR.inspect('station', hover + 1); });

    var a = anim(function (now) { draw(now); });
    return { destroy: function () { a.stop = true; } };
  };

  /* ------------------------------------------------------------------ OD 弧流 */
  CH.od = function (el, matrix, opts) {
    opts = opts || {};
    var api = setupCanvas(el);
    var ctx = api.ctx, W = 1, H = 1;
    var n = matrix ? matrix.length : 0;
    var nodes = [], arcs = [], parts = [];
    var hover = -1;
    if (!n) { el.innerHTML = '<div class="empty"><b>OD 矩阵未导出</b><span>需求表未提供时无法绘制弧流</span></div>'; return { destroy: function () {} }; }

    function build() {
      nodes = [];
      for (var i = 0; i < n; i++) nodes.push({ i: i, x: 0, y: 0 });
      arcs = [];
      for (var a = 0; a < n; a++) {
        for (var b = 0; b < n; b++) {
          if (a === b) continue;
          var v = matrix[a][b] || 0;
          if (v > 0) arcs.push({ a: a, b: b, v: v });
        }
      }
      arcs.sort(function (x, y) { return y.v - x.v; });
      arcs = arcs.slice(0, opts.limit || 80);
      parts = [];
      for (var k = 0; k < 46; k++) {
        var arc = arcs[k % arcs.length];
        parts.push({ arc: arc, t: Math.random(), sp: .0016 + Math.random() * .0026 });
      }
    }
    build();

    function layout() {
      W = api.w; H = api.h;
      var padL = 20, padR = 20, base = H - 34;
      nodes.forEach(function (nd, i) { nd.x = padL + (i + .5) * (W - padL - padR) / n; nd.y = base; });
    }
    function qPoint(a, b, t) {
      var na = nodes[a], nb = nodes[b];
      if (!na || !nb) return { x: 0, y: 0 };
      var x1 = na.x, y1 = na.y, x2 = nb.x, y2 = nb.y;
      var mx = (x1 + x2) / 2;
      var v = 0;
      for (var z = 0; z < arcs.length; z++) { if (arcs[z].a === a && arcs[z].b === b) { v = arcs[z].v; break; } }
      var lift = Math.min(H * .58, 26 + Math.sqrt(v / (S.odMax || 1)) * H * .55);
      var cy = Math.min(y1, y2) - lift;
      var u = 1 - t;
      return { x: u * u * x1 + 2 * u * t * mx + t * t * x2, y: u * u * y1 + 2 * u * t * cy + t * t * y2 };
    }

    function draw(now) {
      W = api.w; H = api.h; layout();
      ctx.clearRect(0, 0, W, H);
      // 底站线
      ctx.strokeStyle = 'rgba(255,255,255,.08)';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(nodes[0].x - 8, nodes[0].y); ctx.lineTo(nodes[n - 1].x + 8, nodes[n - 1].y); ctx.stroke();

      // 弧
      arcs.forEach(function (arc) {
        var on = hover === arc.a || hover === arc.b;
        var v = arc.v / (S.odMax || 1);
        var down = arc.a > arc.b;
        var base = down ? '139,124,255' : '92,225,255';
        ctx.strokeStyle = on ? 'rgba(255,255,255,.65)' : 'rgba(' + base + ',' + (.075 + v * .34).toFixed(3) + ')';
        ctx.lineWidth = on ? 1.4 : (.7 + v * 1.6);
        var steps = 18;
        ctx.beginPath();
        for (var k = 0; k <= steps; k++) {
          var p = qPoint(arc.a, arc.b, k / steps);
          if (k === 0) ctx.moveTo(p.x, p.y); else ctx.lineTo(p.x, p.y);
        }
        ctx.stroke();
      });

      // 流动粒子
      parts.forEach(function (pt) {
        pt.t += pt.sp * (now - (pt.last || now)) / 16; pt.last = now;
        if (pt.t > 1) {
          pt.t = 0;
          pt.arc = arcs[Math.floor(Math.random() * arcs.length)];
        }
        if (!pt.arc) return;
        var p = qPoint(pt.arc.a, pt.arc.b, pt.t);
        var on = hover === pt.arc.a || hover === pt.arc.b;
        ctx.fillStyle = on ? 'rgba(180,240,255,.95)' : 'rgba(120,220,255,.6)';
        ctx.beginPath(); ctx.arc(p.x, p.y, on ? 1.9 : 1.2, 0, Math.PI * 2); ctx.fill();
      });

      // 站点
      nodes.forEach(function (nd, i) {
        var on = hover === i;
        ctx.fillStyle = on ? '#5ce1ff' : 'rgba(232,237,247,.62)';
        ctx.beginPath(); ctx.arc(nd.x, nd.y, on ? 3 : 1.9, 0, Math.PI * 2); ctx.fill();
        if (i % 2 === 0) {
          ctx.fillStyle = 'rgba(120,133,156,.8)'; ctx.font = font(7.5); ctx.textAlign = 'center';
          ctx.fillText(String(i + 1).padStart(2, '0'), nd.x, nd.y + 14);
        }
      });

      // 角标
      ctx.textAlign = 'left'; ctx.fillStyle = 'rgba(138,148,171,.75)'; ctx.font = font(8);
      ctx.fillText('OD FLOW · TOP ' + arcs.length + ' CORRIDORS', 14, 12);
      ctx.textAlign = 'right'; ctx.fillStyle = 'rgba(92,225,255,.65)';
      ctx.fillText(opts.hint || '青=上行 · 紫=下行 · 粒子=起点→终点', W - 14, 12);
    }

    api.cv.addEventListener('mousemove', function (e) {
      var r = api.cv.getBoundingClientRect();
      var mx = e.clientX - r.left, my = e.clientY - r.top;
      var best = -1, bd = 14;
      nodes.forEach(function (nd, i) {
        var d = Math.hypot(nd.x - mx, nd.y - my);
        if (d < bd) { bd = d; best = i; }
      });
      hover = best;
      if (best >= 0) {
        var out = 0, inc = 0;
        for (var k = 0; k < n; k++) { out += matrix[best][k] || 0; inc += matrix[k][best] || 0; }
        OR.tip('<b>站 ' + (best + 1) + '</b><br/>发出 <span class="r">' + U.int(out) + '</span> · 到达 <span class="r">' + U.int(inc) + '</span>', mx, my - 10);
      } else OR.tipHide();
    });
    api.cv.addEventListener('mouseleave', function () { hover = -1; OR.tipHide(); });
    api.cv.addEventListener('click', function () { if (hover >= 0) OR.inspect && OR.inspect('station', hover + 1); });

    var a = anim(function (now) { draw(now); });
    return { destroy: function () { a.stop = true; } };
  };

  /* ------------------------------------------------------------------ 站台微观 */
  CH.platform = function (el, opts) {
    opts = opts || {};
    var api = setupCanvas(el);
    var ctx = api.ctx, W = 1, H = 1;
    var trace = null, hover = null, selected = null;
    var map = null;
    var destroyed = false;
    var scale = 1, ox = 0, oy = 0;
    var trainAlpha = 0;
    var sideCache = {};
    var empty = document.createElement('div');
    empty.className = 'empty';
    empty.innerHTML = '<b>轨迹加载中…</b><span>正在还原逐乘客坐标</span>';
    el.appendChild(empty);

    function setTrace(tr) {
      if (destroyed) return;
      trace = tr; map = tr.map || {};
      sideCache = {};
      if (empty.parentNode) empty.remove();
      draw(performance.now());
    }
    OR.loadTrace(opts.station).then(setTrace).catch(function (e) {
      empty.innerHTML = '<b>该站没有轨迹</b><span>' + U.esc(e.message) + '</span>';
    });

    function layout() {
      W = api.w; H = api.h;
      var mw = (map && map.length) || 4500, mh = (map && map.width) || 1200;
      scale = Math.min((W - 18) / mw, (H - 24) / mh);
      ox = (W - mw * scale) / 2; oy = (H - mh * scale) / 2 + 2;
    }
    function sx(cm) { return ox + cm * scale; }
    function sy(cm) { return oy + cm * scale; }

    function doorCenters() {
      return (map && map.doorCentersY) || [500, 1000, 1500, 2000, 2500, 3000, 3500, 4000];
    }

    function passengerSide(p) {
      if (sideCache[p.id] != null) return sideCache[p.id];
      var end = OR.traceXY(p, p.t1 || p.t0, trace.start);
      sideCache[p.id] = end[0] < 600 ? 0 : 1;
      return sideCache[p.id];
    }

    function nearestDoorLength(p, t) {
      var xy = OR.traceXY(p, Math.min(t, p.t1 || t), trace.start);
      var doors = doorCenters();
      var best = doors[0], bd = Infinity;
      doors.forEach(function (d) {
        var dist = Math.abs(d - xy[1]);
        if (dist < bd) { bd = dist; best = d; }
      });
      return best;
    }

    function stateStart(p, state, t) {
      var start = p.t0 || trace.start;
      for (var i = 0; i < p.st.length; i++) {
        if (p.st[i][0] > t) break;
        if (p.st[i][1] === state) start = p.st[i][0];
      }
      return start;
    }

    function waitingPlace(p, state) {
      var side = passengerSide(p);
      var hash = Math.abs(Math.sin(p.id * 12.9898 + (p.slot || 0) * 78.233) * 43758.5453) % 1;
      var row = Math.floor(hash * 3);
      var spread = (hash - .5) * 420;
      var depth;
      if (side === 0) {
        depth = state === 3 ? 220 + row * 42 : 352 + row * 34;
      } else {
        depth = state === 3 ? 980 - row * 42 : 848 - row * 34;
      }
      return {
        depth: depth,
        length: nearestDoorLength(p, p.t1 || p.t0) + spread,
        synthetic: true
      };
    }

    function pointFor(p, t, state) {
      var xy = OR.traceXY(p, Math.min(t, p.t1 || t), trace.start);
      if (state === 2 || state === 3) return waitingPlace(p, state);
      if (state === 4) {
        var start = stateStart(p, 4, t);
        var finish = p.t1 || start + 10;
        var duration = U.clamp(finish - start, 1.5, 12);
        var k = U.clamp((t - start) / duration, 0, 1);
        k = k * k * (3 - 2 * k);
        var from = waitingPlace(p, 3);
        var side = passengerSide(p);
        var to = {
          depth: side === 0 ? 108 : 1092,
          length: nearestDoorLength(p, t)
        };
        var curve = Math.sin(k * Math.PI) * ((p.id % 2) ? 18 : -18);
        return {
          depth: from.depth + (to.depth - from.depth) * k,
          length: from.length + (to.length - from.length) * k + curve,
          synthetic: true,
          boarding: true,
          progress: k
        };
      }
      return { depth: xy[0], length: xy[1], synthetic: false };
    }

    function draw() {
      W = api.w; H = api.h; layout();
      ctx.clearRect(0, 0, W, H);
      if (!trace) return;
      // 回放时钟可能越过轨迹末尾零点几秒；绘制时必须夹紧到真实窗口，
      // 否则实时读数显示有乘客，但 Canvas 会把这些乘客全部过滤掉。
      var tRaw = S.t;
      var t = U.clamp(tRaw, trace.start, trace.end);
      var mg = map || {};
      var L = mg.length || 4500, Wd = mg.width || 1200;
      var core = mg.core || [100, 0, 1100, 4500];
      // 站台主体：x = 长度方向（0..4500cm），y = 宽度方向（100..1100cm）
      var x0 = sx(core[1]), y0 = sy(core[0]);
      var pw = sx(core[3]) - sx(core[1]), ph = sy(core[2]) - sy(core[0]);
      var grd = ctx.createLinearGradient(0, y0, 0, y0 + ph);
      grd.addColorStop(0, 'rgba(92,225,255,.06)');
      grd.addColorStop(1, 'rgba(92,225,255,.015)');
      ctx.fillStyle = grd;
      roundRect(ctx, x0, y0, pw, ph, 6); ctx.fill();
      ctx.strokeStyle = 'rgba(92,225,255,.16)'; ctx.lineWidth = 1; ctx.stroke();
      ctx.strokeStyle = 'rgba(83,216,245,.08)';
      ctx.strokeRect(x0 + 4, y0 + 4, Math.max(1, pw - 8), Math.max(1, ph - 8));

      // 上下行轨道带（横向）
      ctx.fillStyle = 'rgba(255,255,255,.03)';
      ctx.fillRect(sx(0), sy(0), sx(L) - sx(0), sy(100) - sy(0));
      ctx.fillRect(sx(0), sy(1100), sx(L) - sx(0), sy(1200) - sy(1100));
      // 轨枕
      ctx.strokeStyle = 'rgba(255,255,255,.055)'; ctx.lineWidth = 1;
      for (var cm = 0; cm <= L; cm += 120) {
        ctx.beginPath(); ctx.moveTo(sx(cm), sy(0)); ctx.lineTo(sx(cm), sy(100)); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(sx(cm), sy(1100)); ctx.lineTo(sx(cm), sy(1200)); ctx.stroke();
      }
      // 轨道标签
      ctx.fillStyle = 'rgba(120,133,156,.7)'; ctx.font = font(7.5); ctx.textAlign = 'left';
      ctx.fillText('上行轨道', sx(0) + 5, sy(50) + 3);
      ctx.fillText('下行轨道', sx(0) + 5, sy(1150) + 3);
      ctx.textAlign = 'right';
      ctx.fillText(L / 100 + ' m × ' + Wd / 100 + ' m', sx(L) - 5, sy(1200) + 11);

      var doors = doorCenters();
      var waitTop = 0, waitBottom = 0;
      trace.passengers.forEach(function (p) {
        if (t < p.t0 || t > (p.t1 || p.t0)) return;
        var st = OR.traceStatus(p, t);
        if (st !== 2 && st !== 3) return;
        if (passengerSide(p) === 0) waitTop++; else waitBottom++;
      });

      // 候车区（虚线带）
      ctx.save();
      ctx.setLineDash([5, 7]);
      ctx.strokeStyle = 'rgba(242,177,92,.16)';
      ctx.lineWidth = 1;
      roundRect(ctx, sx(220), sy(150), sx(4280) - sx(220), sy(470) - sy(150), 8); ctx.stroke();
      roundRect(ctx, sx(220), sy(730), sx(4280) - sx(220), sy(1050) - sy(730), 8); ctx.stroke();
      var topFill = ctx.createLinearGradient(0, sy(150), 0, sy(470));
      topFill.addColorStop(0, 'rgba(242,177,92,' + (0.028 + Math.min(10, waitTop) * 0.003) + ')');
      topFill.addColorStop(1, 'rgba(242,177,92,.018)');
      ctx.fillStyle = topFill;
      roundRect(ctx, sx(220), sy(150), sx(4280) - sx(220), sy(470) - sy(150), 8); ctx.fill();
      var bottomFill = ctx.createLinearGradient(0, sy(730), 0, sy(1050));
      bottomFill.addColorStop(0, 'rgba(242,177,92,.018)');
      bottomFill.addColorStop(1, 'rgba(242,177,92,' + (0.028 + Math.min(10, waitBottom) * 0.003) + ')');
      ctx.fillStyle = bottomFill;
      roundRect(ctx, sx(220), sy(730), sx(4280) - sx(220), sy(1050) - sy(730), 8); ctx.fill();
      ctx.restore();
      ctx.fillStyle = 'rgba(146,158,177,.65)'; ctx.font = font(7); ctx.textAlign = 'left';
      ctx.fillText('候车区 A', sx(238), sy(174));
      ctx.fillText('候车区 B', sx(238), sy(754));
      ctx.fillStyle = 'rgba(242,177,92,.82)'; ctx.font = font(7, 500);
      ctx.fillText('候车 ' + waitTop, sx(295), sy(174));
      ctx.fillText('候车 ' + waitBottom, sx(295), sy(754));

      // 8 个门洞：沿长度方向排布，贴在站台边缘
      var dw = (mg.doorWidth || 200) * scale;
      var dr = trace.doorRuns;
      var ds = { left: 0, right: 0 };
      if (dr && dr.tick) {
        for (var i = 0; i < dr.tick.length; i++) {
          if (dr.tick[i] <= t) { ds.left = dr.left[i]; ds.right = dr.right[i]; }
        }
      }
      // 列车状态使用平滑淡入淡出；不伪造列车位置。
      var trainTarget = (ds.left || ds.right) ? 1 : 0;
      trainAlpha += (trainTarget - trainAlpha) * 0.09;
      if (trainAlpha > 0.015) {
        ctx.save();
        ctx.globalAlpha = trainAlpha;
        [0, 1].forEach(function (side) {
          if (!(side ? ds.right : ds.left)) return;
          var py = side ? sy(1112) : sy(8);
          var phTrain = side ? sy(1190) - py : sy(92) - py;
          if (phTrain < 2) return;
          // 列车用实体车身、分节车窗和门缝表示，与乘客圆点明确区分。
          ctx.fillStyle = 'rgba(18,54,67,.94)';
          ctx.strokeStyle = 'rgba(126,224,244,.72)';
          ctx.lineWidth = 1.15;
          ctx.shadowColor = 'rgba(83,216,245,.28)';
          ctx.shadowBlur = 7;
          roundRect(ctx, sx(170), py, sx(4330) - sx(170), phTrain, 5);
          ctx.fill(); ctx.stroke();
          ctx.shadowBlur = 0;
          ctx.fillStyle = 'rgba(83,216,245,.08)';
          ctx.fillRect(sx(170) + 2, py + 2, sx(4330) - sx(170) - 4, Math.max(1, phTrain * .18));
          for (var c = 0; c < 4; c++) {
            var carX = sx(210 + c * 1010);
            var carW = sx(950) - sx(210);
            ctx.fillStyle = 'rgba(83,216,245,.08)';
            ctx.fillRect(carX, py + phTrain * .18, Math.max(2, carW), Math.max(1, phTrain * .64));
            ctx.strokeStyle = 'rgba(158,233,248,.46)';
            ctx.strokeRect(carX, py + phTrain * .18, Math.max(2, carW), Math.max(1, phTrain * .64));
            for (var win = 0; win < 6; win++) {
              ctx.fillStyle = 'rgba(158,233,248,.36)';
              ctx.fillRect(carX + carW * (.08 + win * .14), py + phTrain * .31,
                Math.max(1, carW * .075), Math.max(1, phTrain * .16));
            }
          }
          doors.forEach(function (cy) {
            ctx.fillStyle = 'rgba(7,18,27,.9)';
            ctx.fillRect(sx(cy) - Math.max(2, dw * .22), py + phTrain * .12,
              Math.max(4, dw * .44), Math.max(2, phTrain * .76));
          });
          ctx.fillStyle = 'rgba(226,246,250,.72)';
          ctx.font = font(6.5, 500);
          ctx.textAlign = 'left';
          ctx.fillText('列车 · 4 节', sx(184), py + phTrain * .66);
        });
        ctx.restore();
      }
      doors.forEach(function (cy, k) {
        var cx = sx(cy);
        var openTop = ds.left > 0, openBottom = ds.right > 0;
        ctx.fillStyle = openTop ? 'rgba(61,220,151,.85)' : 'rgba(255,255,255,.18)';
        ctx.fillRect(cx - dw / 2, sy(96), Math.max(2, dw), Math.max(2, 5 * scale));
        ctx.fillStyle = openBottom ? 'rgba(61,220,151,.85)' : 'rgba(255,255,255,.15)';
        ctx.fillRect(cx - dw / 2, sy(1098), Math.max(2, dw), Math.max(2, 5 * scale));
        ctx.fillStyle = 'rgba(120,133,156,.75)'; ctx.font = font(7); ctx.textAlign = 'center';
        ctx.fillText((k + 1), cx, sy(116));
        ctx.fillText((k + 1), cx, sy(1084));
      });

      // 乘客
      var drawn = 0;
      var hovered = null;
      var pulse = .5 + .5 * Math.sin(performance.now() / 260);
      var now = performance.now();
      trace.passengers.forEach(function (p) {
        if (t < p.t0 - 1 || t > (p.t1 || p.t0) + 1) return;
        var st = OR.traceStatus(p, t);
        var pt = pointFor(p, t, st);
        var px = sx(pt.length), py = sy(pt.depth);
        if (px < -10 || px > W + 10 || py < -10 || py > H + 10) return;
        var col = OR.statusColor[st] || '#5b6479';
        var isSel = selected === p.id;
        var bob = (st === 2 || st === 3) ? Math.sin(now / 780 + p.id) * .35 : 0;
        py += bob;
        if (isSel) {
          ctx.strokeStyle = 'rgba(83,216,245,.32)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          var trailStart = Math.max(p.t0 || trace.start, t - 28);
          for (var tt = trailStart; tt <= t; tt += 2) {
            var qst = OR.traceStatus(p, tt);
            var q = pointFor(p, Math.min(tt, p.t1 || t), qst);
            var qx = sx(q.length), qy = sy(q.depth);
            if (tt === trailStart) ctx.moveTo(qx, qy); else ctx.lineTo(qx, qy);
          }
          ctx.stroke();
        }
        if (st === 4) {
          // 展示层把候车队列到车门的过渡画成连续曲线；圆点仍一一对应乘客。
          var from = Math.max(p.t0 || trace.start, t - 8);
          ctx.strokeStyle = 'rgba(66,212,155,.46)';
          ctx.lineWidth = 1.4;
          ctx.beginPath();
          for (var bt = from; bt <= t + .001; bt += 1) {
            var bst = OR.traceStatus(p, bt);
            var bq = pointFor(p, Math.min(bt, p.t1 || t), bst);
            var bx = sx(bq.length), by = sy(bq.depth);
            if (bt === from) ctx.moveTo(bx, by); else ctx.lineTo(bx, by);
          }
          ctx.stroke();
          ctx.fillStyle = 'rgba(132,241,198,.85)';
          ctx.beginPath();
          ctx.arc(px, py - 5.2, 1.2 + pulse * .5, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = isSel ? '#ffffff' : col;
        ctx.strokeStyle = isSel ? '#ffffff' : col;
        ctx.globalAlpha = isSel ? 1 : .86;
        if (st === 4) {
          // 上车中：绿色圆点 + 脉冲，沿候车区到车门的过渡曲线移动。
          ctx.beginPath(); ctx.arc(px, py, 3.6, 0, Math.PI * 2); ctx.fill();
          ctx.globalAlpha = (1 - pulse) * .38;
          ctx.strokeStyle = col;
          ctx.beginPath(); ctx.arc(px, py, 5 + pulse * 3, 0, Math.PI * 2); ctx.stroke();
          ctx.globalAlpha = 1;
        } else if (st === 7 || st === 8) {
          // 离站：空心圆点，表示正在离开站台视野。
          ctx.lineWidth = 1.15;
          ctx.beginPath(); ctx.arc(px, py, 2.4, 0, Math.PI * 2); ctx.stroke();
        } else if (st === 2 || st === 3) {
          // 候车：一个真实乘客对应一个琥珀圆点。
          ctx.fillStyle = '#f2b15c';
          ctx.beginPath(); ctx.arc(px, py, 3.0, 0, Math.PI * 2); ctx.fill();
        } else {
          // 行走和其余状态：青色圆点。
          ctx.beginPath(); ctx.arc(px, py, isSel ? 3.4 : 2.6, 0, Math.PI * 2); ctx.fill();
        }
        ctx.globalAlpha = 1;
        if (isSel) {
          ctx.strokeStyle = col; ctx.lineWidth = 1;
          ctx.beginPath(); ctx.arc(px, py, 7, 0, Math.PI * 2); ctx.stroke();
          ctx.fillStyle = 'rgba(238,244,252,.94)';
          ctx.font = font(7.5, 500);
          ctx.textAlign = 'left';
          ctx.fillText('#' + p.id, px + 9, py - 6);
        }
        drawn++;
        if (hover && hover.id === p.id) hovered = { p: p, x: px, y: py, st: st };
      });
      if (!drawn) {
        ctx.textAlign = 'center';
        ctx.fillStyle = 'rgba(150,165,185,.75)';
        ctx.font = font(9, 500);
        ctx.fillText('当前时刻无可见乘客', W / 2, H / 2 - 3);
        ctx.fillStyle = 'rgba(100,116,137,.7)';
        ctx.font = font(7.5);
        ctx.fillText('拖动底部时间轴或切换站台查看其他轨迹窗口', W / 2, H / 2 + 10);
      }

    }

    api.cv.addEventListener('mousemove', function (e) {
      if (!trace) return;
      var r = api.cv.getBoundingClientRect();
      var mx = e.clientX - r.left, my = e.clientY - r.top;
      var best = null, bd = 7;
      var t = U.clamp(S.t, trace.start, trace.end);
      trace.passengers.forEach(function (p) {
        if (t < p.t0 || t > (p.t1 || p.t0)) return;
        var st = OR.traceStatus(p, t);
        var pt = pointFor(p, t, st);
        var px = sx(pt.length), py = sy(pt.depth);
        var d = Math.hypot(px - mx, py - my);
        if (d < bd) { bd = d; best = p; }
      });
      hover = best;
      if (best) {
        var st = OR.traceStatus(best, t);
        OR.tip('<b>乘客 #' + best.id + '</b> · ' + (trace.statusNames[st] || st) +
          '<br/>站 ' + best.ss + ' → ' + best.ds +
          '<br/>窗口内已出现 ' + U.sec(Math.max(0, t - best.t0)) +
          '<br/>目标类型 ' + (best.tt === 0 ? '站台目标' : '车门目标'), mx, my - 10);
        api.cv.style.cursor = 'pointer';
      } else { OR.tipHide(); api.cv.style.cursor = 'default'; }
    });
    api.cv.addEventListener('mouseleave', function () { hover = null; OR.tipHide(); api.cv.style.cursor = 'default'; });
    api.cv.addEventListener('click', function () {
      if (!hover) return;
      selected = selected === hover.id ? null : hover.id;
      if (selected) OR.inspect && OR.inspect('passenger', hover, trace);
    });

    function roundRect(c, x, y, w, h, r) {
      c.beginPath();
      c.moveTo(x + r, y);
      c.arcTo(x + w, y, x + w, y + h, r);
      c.arcTo(x + w, y + h, x, y + h, r);
      c.arcTo(x, y + h, x, y, r);
      c.arcTo(x, y, x + w, y, r);
      c.closePath();
    }

    return {
      draw: draw,
      destroy: function () { destroyed = true; },
      trace: function () { return trace; }
    };
  };

  /* ------------------------------------------------------------------ 管道（SVG） */
  CH.pipeline = function (el, nodes, links, opts) {
    opts = opts || {};
    var W = 100, H = 100;
    var html = '<svg class="pipeline" viewBox="0 0 100 100" preserveAspectRatio="none" style="width:100%;height:100%">';
    links.forEach(function (l) {
      var a = nodes[l.a], b = nodes[l.b];
      var x1 = a.x, y1 = a.y, x2 = b.x, y2 = b.y;
      var mx = (x1 + x2) / 2;
      var d = 'M' + x1 + ' ' + y1 + ' C' + mx + ' ' + y1 + ' ' + mx + ' ' + y2 + ' ' + x2 + ' ' + y2;
      html += '<path d="' + d + '" fill="none" stroke="rgba(92,225,255,.18)" stroke-width=".35" stroke-dasharray="1 2">' +
        '<animate attributeName="stroke-dashoffset" from="0" to="-12" dur="3.2s" repeatCount="indefinite"/></path>';
      html += '<circle r=".55" fill="#5ce1ff" opacity=".85"><animateMotion dur="' + (3 + Math.random() * 2).toFixed(1) + 's" repeatCount="indefinite" path="' + d + '"/></circle>';
    });
    html += '</svg>';
    // 节点用绝对定位的 DOM 叠在 SVG 上
    var wrap = document.createElement('div');
    wrap.style.cssText = 'position:absolute;inset:0';
    wrap.innerHTML = html;
    el.appendChild(wrap);
    nodes.forEach(function (n, i) {
      var d = document.createElement('div');
      d.style.cssText = 'position:absolute;left:' + n.x + '%;top:' + n.y + '%;transform:translate(-50%,-50%);text-align:center;width:86px';
      d.innerHTML = '<div style="width:34px;height:34px;margin:0 auto;border-radius:10px;display:grid;place-items:center;border:1px solid ' +
        (n.state === 'ok' ? 'rgba(61,220,151,.35)' : 'rgba(255,184,107,.35)') + ';background:rgba(11,15,24,.9);color:' +
        (n.state === 'ok' ? '#3ddc97' : '#ffb86b') + ';box-shadow:0 0 18px rgba(92,225,255,.08)">' + OR.icon(n.icon || 'database') + '</div>' +
        '<div style="font-size:9px;color:#e8edf7;margin-top:5px;white-space:nowrap">' + U.esc(n.name) + '</div>' +
        '<div style="font-size:7.5px;color:#5b6479;margin-top:1px;white-space:nowrap">' + U.esc(n.sub || '') + '</div>';
      wrap.appendChild(d);
    });
    return { destroy: function () { el.innerHTML = ''; } };
  };

  /* ------------------------------------------------------------------ 工具 */
  CH.clear = function (el) { if (el) { el.innerHTML = ''; } };
})();
