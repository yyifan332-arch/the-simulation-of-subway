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
        html += '<span class="heat-c" data-heat-ci="' + ci + '" style="background:' + U.heat(v, max) + '" data-tip="' +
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
    cv.setAttribute('role', 'img');
    cv.setAttribute('aria-label', el.getAttribute('aria-label') || el.getAttribute('title') || '数据可视化');
    el.appendChild(cv);
    var ctx = cv.getContext('2d');
    var api = { cv: cv, ctx: ctx, w: 1, h: 1, dpr: 1, resize: resize };
    function resize() {
      var offset = +(el.getAttribute('data-canvas-offset') || 0);
      var w = Math.max(10, el.clientWidth), h = Math.max(10, el.clientHeight - offset);
      var dpr = Math.min(2, window.devicePixelRatio || 1);
      cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr);
      cv.style.width = w + 'px'; cv.style.height = h + 'px';
      if (offset) {
        cv.style.position = 'relative';
        cv.style.inset = 'auto';
        cv.style.top = 'auto';
        cv.style.bottom = 'auto';
        cv.style.display = 'block';
      } else {
        cv.style.top = '0px';
        cv.style.bottom = 'auto';
      }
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

    function setView(nextFrom, nextTo) {
      var minSpan = Math.min(3, Math.max(2, n - 1));
      var span = U.clamp(nextTo - nextFrom, minSpan, Math.max(minSpan, n - 1));
      var center = (nextFrom + nextTo) / 2;
      var a = center - span / 2;
      if (a < 1) a = 1;
      if (a + span > n) a = n - span;
      viewFrom = a;
      viewTo = a + span;
      staticKey = '';
      draw(performance.now());
    }

    api.cv.addEventListener('wheel', function (e) {
      if (n < 3) return;
      e.preventDefault();
      var r = api.cv.getBoundingClientRect();
      var mx = e.clientX - r.left;
      var g = geom();
      var anchor = viewFrom + U.clamp((mx - g.l) / Math.max(1, W - g.l - g.r), 0, 1) * (viewTo - viewFrom);
      var factor = e.deltaY > 0 ? 1.22 : .82;
      setView(anchor - (anchor - viewFrom) * factor, anchor + (viewTo - anchor) * factor);
    }, { passive: false });

    api.cv.addEventListener('pointerdown', function (e) {
      if (e.button !== 1 && !e.shiftKey) return;
      panning = true;
      panLastX = e.clientX;
      if (api.cv.setPointerCapture) {
        try { api.cv.setPointerCapture(e.pointerId); } catch (err) {}
      }
      api.cv.style.cursor = 'grabbing';
      e.preventDefault();
    });

    api.cv.addEventListener('pointerup', function () {
      panning = false;
      api.cv.style.cursor = 'default';
    });

    api.cv.addEventListener('dblclick', function () {
      viewFrom = 1; viewTo = n; staticKey = ''; draw(performance.now());
    });

    api.cv.addEventListener('mousemove', function (e) {
      if (panning) {
        var gPan = geom();
        var delta = (e.clientX - panLastX) / Math.max(1, W - gPan.l - gPan.r) * (viewTo - viewFrom);
        panLastX = e.clientX;
        setView(viewFrom - delta, viewTo - delta);
        return;
      }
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
  var opsStationArrivalIndex = {};
  var opsStationArrivalReady = false;
  var opsBackendCache = null;
  var opsMotionCache = null;
  var opsMotionReady = false;
  OR.on('ready', function () {
    opsLinkCache = {};
    opsEventCache = {};
    opsEventCacheSize = 0;
    opsStationArrivalIndex = {};
    opsStationArrivalReady = false;
    opsBackendCache = null;
    opsMotionCache = null;
    opsMotionReady = false;
  });

  function opsPlan(tr) {
    return S.actualById[tr.trainID] || S.planById[tr.trainID];
  }

  function opsBackend() {
    if (opsBackendCache) return opsBackendCache;
    var ds = S.ds || {};
    var tRaw = ds.turnbacks != null ? ds.turnbacks : (ds.turnback != null ? ds.turnback : ds.rollingStockTurnbacks);
    var rRaw = ds.routes != null ? ds.routes : (ds.serviceRoutes != null ? ds.serviceRoutes : ds.routeMeta);
    var routes = null;
    if (Array.isArray(rRaw)) routes = rRaw.slice();
    else if (rRaw && typeof rRaw === 'object') {
      routes = Object.keys(rRaw).map(function (k) {
        var row = rRaw[k] || {};
        return Object.assign({ service: +k }, row);
      });
    }
    opsBackendCache = {
      turnbacks: Array.isArray(tRaw) ? tRaw : null,
      routes: routes,
      source: Array.isArray(tRaw) ? 'backend' : 'inferred'
    };
    return opsBackendCache;
  }

  function opsBackendTurnback(service, side) {
    var b = opsBackend();
    if (!b.turnbacks) return null;
    for (var i = 0; i < b.turnbacks.length; i++) {
      var t = b.turnbacks[i] || {};
      if (side === 'to' && +t.toService === +service) return t;
      if (side !== 'to' && +t.fromService === +service) return t;
    }
    return null;
  }

  function opsBackendRoute(service) {
    var b = opsBackend();
    if (!b.routes) return null;
    for (var i = 0; i < b.routes.length; i++) {
      if (+b.routes[i].service === +service || +b.routes[i].trainID === +service) return b.routes[i];
    }
    return null;
  }

  function opsRoute(tr) {
    var br = opsBackendRoute(tr.trainID);
    if (br) {
      var bStart = br.origin != null ? br.origin : (br.start != null ? br.start : br.from);
      var bEnd = br.destination != null ? br.destination : (br.end != null ? br.end : br.to);
      if (bStart != null && bEnd != null) {
        var bShort = br.short != null ? !!br.short : (String(br.route || br.kind || '').toLowerCase().indexOf('short') >= 0);
        return { start: +bStart, end: +bEnd, direction: br.direction || (+bEnd >= +bStart ? 1 : -1), short: bShort, source: 'backend', raw: br };
      }
    }
    var plan = opsPlan(tr);
    if (!plan || !plan.stops || !plan.stops.length) return null;
    var first = plan.stops[0], last = plan.stops[plan.stops.length - 1];
    var start = first.station, end = last.station;
    return {
      start: start,
      end: end,
      direction: plan.direction || (end >= start ? 1 : -1),
      short: !((start === 1 && end === S.n) || (start === S.n && end === 1)),
      source: 'inferred'
    };
  }

  function opsLineMeta() {
    var line = (S.ds && S.ds.config && S.ds.config.line) || {};
    var topo = S.topology || {};
    var raw = String(S.lineKindOverride || topo.kind || topo.mode || topo.type || line.kind || line.mode || line.type || 'linear').toLowerCase();
    var kind = raw.indexOf('loop') >= 0 || raw.indexOf('ring') >= 0 || raw.indexOf('环') >= 0 ? 'loop' :
      (raw.indexOf('branch') >= 0 || raw.indexOf('支') >= 0 ? 'branch' : 'linear');
    var stations = topo.stations || line.stations || [];
    var branchStation = 0;
    stations.some(function (s) {
      if (s && (s.branch || s.branchOf || s.junction || s.kind === 'branch')) {
        branchStation = +s.id || +s.station || 0;
        return true;
      }
      return false;
    });
    return {
      kind: kind,
      label: kind === 'loop' ? '环线' : (kind === 'branch' ? '支线' : '单线双轨'),
      stations: stations.slice(),
      branchStation: branchStation
    };
  }

  function opsInfrastructure() {
    var line = (S.ds && S.ds.config && S.ds.config.line) || {};
    var topo = S.topology || {};
    var supplied = topo.infrastructure || line.infrastructure || {};
    var parking = supplied.parking || supplied.sidings || [];
    var passing = supplied.passing || supplied.overtaking || [];
    if (!parking.length) {
      parking = [
        { station: Math.max(3, Math.round(S.n * .24)), side: 1, label: '停车线' },
        { station: Math.min(S.n - 2, Math.round(S.n * .76)), side: -1, label: '停车线' }
      ];
    }
    if (!passing.length) {
      var passStations = [
        Math.max(3, Math.round(S.n * .36)),
        Math.min(S.n - 2, Math.round(S.n * .64))
      ];
      passing = [
        { from: Math.max(2, passStations[0] - 1), to: Math.min(S.n - 1, passStations[0] + 1), side: 1, label: '越行线' },
        { from: Math.max(2, passStations[1] - 1), to: Math.min(S.n - 1, passStations[1] + 1), side: -1, label: '越行线' }
      ];
    }
    return {
      supplied: !!((topo.infrastructure || line.infrastructure)),
      parking: parking.slice(0, 4),
      passing: passing.slice(0, 4),
      turnback: opsLineMeta().kind === 'loop' ? [] : [{ station: 1, side: -1 }, { station: S.n, side: 1 }]
    };
  }

  function opsBehaviorModel(active, t) {
    var groups = { up: [], down: [] };
    (active || []).forEach(function (item) {
      if (!item || !item.route || !item.pos) return;
      groups[item.route.direction === 1 ? 'up' : 'down'].push(item);
    });
    var holding = {};
    var overtaking = {};
    var conflicts = [];
    Object.keys(groups).forEach(function (key) {
      var rows = groups[key].slice().sort(function (a, b) {
        return a.pos.station - b.pos.station;
      });
      for (var i = 1; i < rows.length; i++) {
        var rear = rows[i - 1], front = rows[i];
        var gap = Math.abs(front.pos.station - rear.pos.station);
        var follower = front.route.direction === 1 ? rear : front;
        if (gap < 1.05 && (rear.pos.state === 'dwell' || front.pos.state === 'dwell')) {
          holding[follower.train.trainID] = true;
        }
        if (gap < .62 && rear.pos.state !== 'turnback' && front.pos.state !== 'turnback') {
          conflicts.push({
            kind: 'headway',
            severity: gap < .38 ? 'danger' : 'warn',
            direction: front.route.direction,
            station: (front.pos.station + rear.pos.station) / 2,
            from: rear.pos.station,
            to: front.pos.station,
            trainA: rear.train.trainID,
            trainB: front.train.trainID,
            gap: gap,
            label: '静态间隔校核',
            source: 'frontend-check'
          });
        }
      }
      for (var pi = 0; pi < rows.length; pi++) {
        for (var pj = pi + 1; pj < rows.length; pj++) {
          var pa = rows[pi], pb = rows[pj];
          if (Math.abs(pa.pos.station - pb.pos.station) > .08) continue;
          if (pa.pos.state !== 'dwell' || pb.pos.state !== 'dwell') continue;
          conflicts.push({
            kind: 'platform',
            severity: 'danger',
            direction: pa.route.direction,
            station: pa.pos.station,
            from: pa.pos.station,
            to: pb.pos.station,
            trainA: pa.train.trainID,
            trainB: pb.train.trainID,
            gap: 0,
            label: '站台占用静态校核',
            source: 'frontend-check'
          });
        }
      }
      for (var j = 0; j < rows.length; j++) {
        var row = rows[j];
        if (row.pos.state !== 'turnback') continue;
        for (var k = 0; k < active.length; k++) {
          var other = active[k];
          if (!other.route || other.train.trainID === row.train.trainID) continue;
          if (other.route.direction !== row.route.direction) continue;
          if (Math.abs(other.pos.station - row.pos.station) > .8) continue;
          overtaking[other.train.trainID] = true;
          conflicts.push({
            kind: 'throat',
            severity: 'warn',
            direction: row.route.direction,
            station: row.pos.station,
            from: row.pos.station,
            to: other.pos.station,
            trainA: row.train.trainID,
            trainB: other.train.trainID,
            gap: Math.abs(other.pos.station - row.pos.station),
            label: '折返喉区静态校核',
            source: 'frontend-check'
          });
          break;
        }
      }
    });
    return {
      holding: holding,
      overtaking: overtaking,
      conflicts: conflicts.slice(0, 3)
    };
  }

  function opsTrackContext(item, active, t) {
    if (!item || !item.pos) {
      return { behavior: '未运行', track: '区间', short: false, source: 'timetable' };
    }
    var model = opsBehaviorModel(active, t);
    if (item.pos.state === 'turnback') return { behavior: '折返', track: '折返线', short: false, source: item.pos.source || 'inferred' };
    if (item.pos.state === 'turnback-hold') return { behavior: '待折返', track: '折返线', short: false, source: item.pos.source || 'inferred' };
    if (item.pos.state === 'dwell') {
      return {
        behavior: model.holding[item.train.trainID] ? '待避停站' : '停站',
        track: model.holding[item.train.trainID] ? '待避线' : '站台正线',
        short: !!(item.route && item.route.short),
        source: model.holding[item.train.trainID] ? 'inferred' : 'timetable'
      };
    }
    return {
      behavior: model.overtaking[item.train.trainID] ? '越行' : (model.holding[item.train.trainID] ? '减速待避' : '区间运行'),
      track: model.overtaking[item.train.trainID] ? '越行线' : (model.holding[item.train.trainID] ? '正线跟随' : '正线'),
      short: !!(item.route && item.route.short),
      source: (model.overtaking[item.train.trainID] || model.holding[item.train.trainID]) ? 'inferred' : 'timetable'
    };
  }

  function opsLinkedRun(tr) {
    if (opsLinkCache[tr.trainID] !== undefined) return opsLinkCache[tr.trainID];
    var b = opsBackend();
    if (b.turnbacks) {
      var bt = opsBackendTurnback(tr.trainID, 'from');
      if (!bt || bt.toService == null) {
        opsLinkCache[tr.trainID] = null;
        return null;
      }
      var nextTr = null;
      S.trains.forEach(function (x) { if (+x.trainID === +bt.toService) nextTr = x; });
      opsLinkCache[tr.trainID] = nextTr;
      return nextTr;
    }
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

  function opsChain(id) {
    id = +id;
    var tr = null;
    S.trains.forEach(function (x) { if (+x.trainID === id) tr = x; });
    if (!tr) return null;
    var b = opsBackend();
    var route = opsRoute(tr);
    var tbOut = opsBackendTurnback(id, 'from');
    var tbIn = opsBackendTurnback(id, 'to');
    var nextTrain = null, prevTrain = null;
    if (b.turnbacks) {
      if (tbOut && tbOut.toService != null) S.trains.forEach(function (x) { if (+x.trainID === +tbOut.toService) nextTrain = x; });
      if (tbIn && tbIn.fromService != null) S.trains.forEach(function (x) { if (+x.trainID === +tbIn.fromService) prevTrain = x; });
    } else {
      nextTrain = opsLinkedRun(tr);
      S.trains.forEach(function (x) {
        if (+x.trainID === id || prevTrain) return;
        var l = opsLinkedRun(x);
        if (l && +l.trainID === id) prevTrain = x;
      });
    }
    var tb = tbOut || tbIn || null;
    var inferred = null;
    if (!b.turnbacks && route) {
      var plan = opsPlan(tr);
      var finalStop = plan && plan.stops && plan.stops.length ? plan.stops[plan.stops.length - 1] : null;
      inferred = {
        station: route.end,
        arriveAt: finalStop ? finalStop.arrive : null,
        departAt: finalStop ? finalStop.depart : null,
        track: '折返线',
        state: 'inferred'
      };
    }
    var physicalTrainId = tb ? (tb.physicalTrainId || tb.physicalTrain || tb.trainsetId || tb.trainSetId || null) : null;
    return {
      service: id,
      route: route,
      routeSource: route ? route.source : 'inferred',
      physicalTrainId: physicalTrainId,
      prev: prevTrain,
      next: nextTrain,
      prevService: prevTrain ? +prevTrain.trainID : (tbIn && tbIn.fromService != null ? +tbIn.fromService : null),
      nextService: nextTrain ? +nextTrain.trainID : (tbOut && tbOut.toService != null ? +tbOut.toService : null),
      turnback: tb,
      turnbackInferred: inferred,
      source: b.turnbacks ? 'backend' : 'inferred'
    };
  }

  function opsSourceState() {
    var b = opsBackend();
    return {
      turnbacks: b.turnbacks ? 'backend' : 'inferred',
      routes: b.routes ? 'backend' : 'inferred',
      behavior: 'inferred',
      checks: 'static'
    };
  }

  function opsInvalidate() {
    opsLinkCache = {};
    opsEventCache = {};
    opsEventCacheSize = 0;
    opsStationArrivalIndex = {};
    opsStationArrivalReady = false;
    opsBackendCache = null;
    opsMotionCache = null;
    opsMotionReady = false;
  }

  function opsState(tr, t) {
    var plan = opsPlan(tr);
    if (!plan || !plan.stops || !plan.stops.length) return null;
    var st = plan.stops;
    var lineKind = opsLineMeta().kind;
    if (t < st[0].arrive) return null;
    var finalStop = st[st.length - 1];
    if (t > finalStop.depart) {
      var route = opsRoute(tr);
      if (!route) return null;
      var tbOut = opsBackendTurnback(tr.trainID, 'from');
      var backendMode = !!opsBackend().turnbacks;
      if (backendMode && !tbOut) return null;
      var link = opsLinkedRun(tr);
      var holdEnd = finalStop.depart + 180;
      if (link) {
        var linkPlan = opsPlan(link);
        if (linkPlan && linkPlan.stops && linkPlan.stops.length) {
          holdEnd = Math.max(finalStop.depart + 30, linkPlan.stops[0].arrive);
        }
      } else if (tbOut && tbOut.departAt != null) {
        holdEnd = Math.max(finalStop.depart + 30, +tbOut.departAt);
      }
      if (t < holdEnd) {
        return {
          state: 'turnback-hold',
          station: finalStop.station,
          stopIndex: st.length - 1,
          stop: finalStop,
          next: null,
          ratio: 0,
          load: 0,
          linkedTrainID: link ? link.trainID : (tbOut && tbOut.toService != null ? +tbOut.toService : null),
          turnback: tbOut,
          source: backendMode ? 'backend' : 'inferred',
          cleared: true
        };
      }
      return null;
    }
    for (var i = 0; i < st.length; i++) {
      var a = st[i];
      if (t >= a.arrive && t <= a.depart) {
        var rec = tr.stops && tr.stops[i] ? tr.stops[i] : {};
        var isLastStop = i === st.length - 1 && lineKind !== 'loop';
        var tbStop = isLastStop ? opsBackendTurnback(tr.trainID, 'from') : null;
        var showTurnback = isLastStop && (!opsBackend().turnbacks || tbStop);
        return {
          state: showTurnback ? 'turnback' : 'dwell',
          station: a.station,
          stopIndex: i,
          stop: a,
          next: st[i + 1] || null,
          ratio: U.clamp((t - a.arrive) / Math.max(1, a.depart - a.arrive), 0, 1),
          load: (tbStop && tbStop.cleared) ? 0 : (rec.onboard || 0),
          cleared: !!(tbStop && tbStop.cleared),
          turnback: tbStop || null,
          source: showTurnback ? (opsBackend().turnbacks ? 'backend' : 'inferred') : 'timetable'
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
    var turnbackSource = opsBackend().turnbacks ? 'backend' : 'inferred';
    S.trains.forEach(function (tr) {
      var pos = opsState(tr, t);
      if (!pos) return;
      var route = opsRoute(tr);
      out.push({ train: tr, pos: pos, route: route, link: opsLinkedRun(tr), turnbackSource: turnbackSource });
    });
    return out;
  }

  function opsEventRows(t, selected, limit) {
    var cacheKey = Math.round(t) + '|' + (selected || 0) + '|' + (limit || 3);
    if (opsEventCache[cacheKey]) return opsEventCache[cacheKey];
    var rows = [];
    var from = t - 75, to = t + 105;
    var backendMode = !!opsBackend().turnbacks;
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
            label: '#' + tr.trainID + ' 到站', priority: priority, source: 'timetable'
          });
        }
        if (selectedTrain || isLast) {
          var tbLabel = isLast ? (backendMode ? '#' + tr.trainID + ' 终到' : '#' + tr.trainID + ' 折返（按图定）') : '#' + tr.trainID + ' 发车';
          add({
            t: stop.depart, type: (isLast && !backendMode) ? 'turnback' : 'depart', trainID: tr.trainID, station: stop.station,
            label: tbLabel, priority: selectedTrain ? 0 : 1,
            source: isLast ? (backendMode ? 'timetable' : 'inferred') : 'timetable'
          });
        }
      });
    });
    if (backendMode) {
      opsBackend().turnbacks.forEach(function (tb) {
        if (!tb || tb.fromService == null) return;
        var title = '#' + tb.fromService + (tb.toService != null ? '→#' + tb.toService : '') + ' 折返作业';
        if (tb.arriveAt != null) {
          add({ t: +tb.arriveAt, type: 'turnback', trainID: +tb.fromService, station: +(tb.station || 0),
            label: title, priority: (+tb.fromService === +selected ? 0 : 1), source: 'backend' });
        }
        if (tb.departAt != null) {
          add({ t: +tb.departAt, type: 'turnback', trainID: +tb.fromService, station: +(tb.station || 0),
            label: title + '完成', priority: (+tb.fromService === +selected ? 0 : 2), source: 'backend' });
        }
      });
    }
    var drafts = OR.Interventions && OR.Interventions.list ? OR.Interventions.list() : [];
    drafts.forEach(function (d) {
      add({
        t: d.effectiveAt, type: 'intervention', trainID: 0, station: 0,
        label: '参数干预 · ' + d.label, priority: 2, source: 'draft'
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

  function opsStationKey(station, direction) {
    return station + '|' + direction;
  }

  function buildOpsStationArrivalIndex() {
    if (opsStationArrivalReady) return;
    opsStationArrivalIndex = {};
    S.trains.forEach(function (tr) {
      var plan = opsPlan(tr), route = opsRoute(tr);
      if (!plan || !route || !plan.stops) return;
      plan.stops.forEach(function (stop, index) {
        var key = opsStationKey(stop.station, route.direction);
        if (!opsStationArrivalIndex[key]) opsStationArrivalIndex[key] = [];
        opsStationArrivalIndex[key].push({
          t: stop.arrive,
          depart: stop.depart,
          trainID: tr.trainID,
          station: stop.station,
          direction: route.direction,
          short: route.short,
          stopIndex: index,
          stopCount: plan.stops.length
        });
      });
    });
    Object.keys(opsStationArrivalIndex).forEach(function (key) {
      opsStationArrivalIndex[key].sort(function (a, b) { return a.t - b.t; });
    });
    opsStationArrivalReady = true;
  }

  function nextStationArrival(station, direction, t) {
    buildOpsStationArrivalIndex();
    var arr = opsStationArrivalIndex[opsStationKey(station, direction)];
    if (!arr || !arr.length) return null;
    var lo = 0, hi = arr.length;
    while (lo < hi) {
      var mid = (lo + hi) >> 1;
      if (arr[mid].t <= t) lo = mid + 1;
      else hi = mid;
    }
    return arr[lo] || null;
  }

  function stationDirectionStates(t, active, scenario, selected) {
    var currentByKey = {};
    var alertItem = null;
    (active || []).forEach(function (item) {
      if (!item.route || !item.pos) return;
      if (selected && item.train.trainID === selected) alertItem = item;
      if (item.pos.state !== 'dwell' && item.pos.state !== 'turnback') return;
      if (Math.abs(item.pos.station - Math.round(item.pos.station)) > .02) return;
      var key = opsStationKey(Math.round(item.pos.station), item.route.direction);
      var existing = currentByKey[key];
      if (!existing || (item.pos.stop && existing.pos.stop && item.pos.stop.arrive > existing.pos.stop.arrive)) {
        currentByKey[key] = item;
      }
    });
    var rows = [];
    for (var station = 1; station <= S.n; station++) {
      var row = { station: station, up: null, down: null };
      [1, -1].forEach(function (direction) {
        var key = opsStationKey(station, direction);
        var current = currentByKey[key];
        var next = nextStationArrival(station, direction, t);
        var state;
        if (current) {
          var isTurning = current.pos.state === 'turnback' && current.pos.ratio >= .34 && current.pos.ratio <= .86;
          state = {
            state: isTurning ? 'turnback' : 'dwell',
            station: station,
            direction: direction,
            trainID: current.train.trainID,
            nextTrainID: next ? next.trainID : null,
            etaSec: next ? Math.max(0, Math.ceil(next.t - t)) : null,
            remainingSec: current.pos.stop ? Math.max(0, Math.ceil(current.pos.stop.depart - t)) : null,
            short: current.route.short,
            stopIndex: current.pos.stopIndex
          };
        } else if (next) {
          var eta = Math.max(0, Math.ceil(next.t - t));
          state = {
            state: eta <= 60 ? 'approach' : 'gap',
            station: station,
            direction: direction,
            trainID: null,
            nextTrainID: next.trainID,
            etaSec: eta,
            remainingSec: null,
            short: next.short,
            stopIndex: next.stopIndex,
            stopCount: next.stopCount
          };
        } else {
          state = {
            state: S.trains.length ? 'noService' : 'unknown',
            station: station,
            direction: direction,
            trainID: null,
            nextTrainID: null,
            etaSec: null,
            remainingSec: null,
            short: false
          };
        }
        if (scenario && alertItem && station === Math.round(alertItem.pos.station) &&
          direction === alertItem.route.direction) {
          state.state = 'alert';
          state.alertKind = scenario;
          state.trainID = alertItem.train.trainID;
          state.remainingSec = null;
        }
        if (direction === 1) row.up = state;
        else row.down = state;
      });
      rows.push(row);
    }
    return rows;
  }

  function opsMotion() {
    if (opsMotionReady) return opsMotionCache;
    opsMotionReady = true;
    var ds = S.ds || {};
    var m = ds.trainMotion != null ? ds.trainMotion : ds.motion;
    if (!m) { opsMotionCache = null; return null; }
    var rows = [];
    if (Array.isArray(m)) rows = m;
    else if (Array.isArray(m.trains)) rows = m.trains;
    else if (Array.isArray(m.services)) rows = m.services;
    else if (Array.isArray(m.segments)) rows = m.segments;
    else if (m.byService && typeof m.byService === 'object') {
      rows = Object.keys(m.byService).map(function (k) {
        var row = m.byService[k] || {};
        return Object.assign({ service: +k }, row);
      });
    }
    opsMotionCache = rows.length ? rows : null;
    return opsMotionCache;
  }

  function opsMotionFor(service, t) {
    var rows = opsMotion();
    if (!rows) return null;
    for (var i = 0; i < rows.length; i++) {
      var row = rows[i] || {};
      var sid = row.service != null ? row.service : (row.trainID != null ? row.trainID : row.id);
      if (+sid !== +service) continue;
      var segs = Array.isArray(row.segments) ? row.segments : (Array.isArray(row.frames) ? row.frames : (Array.isArray(row.samples) ? row.samples : null));
      if (segs && segs.length) {
        for (var j = 0; j < segs.length; j++) {
          var s = segs[j] || {};
          var a = s.t0 != null ? +s.t0 : (s.start != null ? +s.start : (s.t != null ? +s.t : null));
          var b = s.t1 != null ? +s.t1 : (s.end != null ? +s.end : (s.t != null ? +s.t : null));
          if (a == null || b == null) continue;
          if (t >= a && t <= b) return Object.assign({ source: 'backend', service: +service }, s);
        }
        return null;
      }
      return Object.assign({ source: 'backend', service: +service }, row);
    }
    return null;
  }

  CH.ops = {
    route: opsRoute,
    chain: opsChain,
    lineMeta: opsLineMeta,
    state: opsState,
    linkedRun: opsLinkedRun,
    sourceState: opsSourceState,
    turnbackSource: function () { return opsBackend().turnbacks ? 'backend' : 'inferred'; },
    motion: opsMotionFor,
    hasMotion: function () { return !!(opsMotion() && opsMotion().length); },
    invalidate: opsInvalidate,
    snapshot: function (t) {
      var active = opsTrainSnapshot(t);
      var behavior = opsBehaviorModel(active, t);
      var running = 0, dwell = 0, turnback = 0, short = 0;
      active.forEach(function (x) {
        if (x.pos.state === 'turnback' || x.pos.state === 'turnback-hold') turnback++;
        else if (x.pos.state === 'dwell') dwell++;
        else running++;
        if (x.route && x.route.short) short++;
      });
      return {
        active: active, running: running, dwell: dwell, turnback: turnback,
        short: short, holding: Object.keys(behavior.holding).length,
        overtaking: Object.keys(behavior.overtaking).length,
        conflicts: behavior.conflicts.length,
        conflictRows: behavior.conflicts,
        sourceState: opsSourceState(),
        motion: !!(opsMotion() && opsMotion().length)
      };
    },
    detail: function (id, t) {
      var train = S.trains.filter(function (x) { return x.trainID === +id; })[0];
      if (!train) return null;
      var plan = opsPlan(train), route = opsRoute(train), pos = opsState(train, t), link = opsLinkedRun(train);
      if (!plan || !route) return null;
      var stopIndex = pos ? pos.stopIndex : 0;
      var rec = train.stops && train.stops[stopIndex] ? train.stops[stopIndex] : {};
      var active = pos ? opsTrainSnapshot(t) : [];
      var item = active.filter(function (x) { return x.train.trainID === train.trainID; })[0];
      var track = item ? opsTrackContext(item, active, t) : { behavior: '未在运行', track: '区间', short: false };
      var chain = opsChain(train.trainID);
      var empty = !!(pos && (pos.state === 'turnback-hold' || (pos.state === 'turnback' && pos.cleared)));
      return {
        train: train,
        plan: plan,
        route: route,
        pos: pos,
        stop: plan.stops[stopIndex],
        stopIndex: stopIndex,
        next: plan.stops[stopIndex + 1] || null,
        link: link,
        chain: chain,
        turnback: pos ? pos.turnback : null,
        turnbackSource: chain ? chain.source : 'inferred',
        routeSource: route ? route.source : 'inferred',
        load: empty ? 0 : (rec.onboard || 0),
        lf: train.capacity ? (empty ? 0 : (rec.onboard || 0)) / train.capacity : 0,
        track: track,
        motion: opsMotionFor(train.trainID, t),
        eventRows: opsEventRows(t, +id, 4).rows
      };
    },
    events: opsEventRows,
    stationStates: stationDirectionStates,
    nextArrival: nextStationArrival,
    infrastructure: opsInfrastructure,
    behavior: opsBehaviorModel,
    trackContext: opsTrackContext
  };

  /* ------------------------------------------------------------------ 运营态势演出带 */
  CH.ribbon = function (el, opts) {
    opts = opts || {};
    var api = setupCanvas(el);
    var ctx = api.ctx, W = 1, H = 1;
    api.cv.title = '滚轮缩放，Shift 拖动平移，双击复位全线';
    api.cv.setAttribute('aria-label', '全线运营舞台，支持滚轮缩放、Shift拖动和平移复位');
    var focusMode = opts.mode === 'focus';
    var routeBands = opts.routeBands !== false;
    var showLoopLabels = opts.showLoopLabels !== false;
    var hover = null, selected = opts.selected || null;
    var scenarioName = opts.scenario || null;
    var stationHover = -1;
    var statusHover = null;
    var conflictHover = null;
    var lastStationStates = [];
    var trainHit = [];
    var conflictHit = [];
    var holdMixCache = {};
    var sceneAt = 0;
    var lineMeta = opsLineMeta();
    var infrastructure = opsInfrastructure();
    var statusBandBox = { top: 0, bottom: 0, mid: 0 };
    var staticCanvas = null;
    var staticKey = '';
    var viewFrom = 1, viewTo = 0;
    var panning = false, panLastX = 0;
    var stations = S.stationStats;
    var n = stations.length;
    if (!viewTo) viewTo = n;
    var series = (S.ds.series && S.ds.series.data) || {};
    var poolRows = series.pool || [];
    var waitRows = series.waiting || [];
    var seriesStep = (S.ds.series && S.ds.series.step) || 10;
    var upColor = '#53d7f2', downColor = '#9a8eff', warnColor = '#f5b65f', dangerColor = '#ff7185';
    var stateLabels = {
      gap: '间隔',
      approach: '进站中',
      dwell: '停站中',
      turnback: '折返中',
      alert: '异常',
      noService: '无服务',
      unknown: '数据未知'
    };

    function geom() {
      W = api.w; H = api.h;
      return focusMode ?
        { l: 50, r: 50, t: 58, b: 64 } :
        { l: 18, r: 18, t: 32, b: 22 };
    }
    function xAt(station) {
      var g = geom();
      return g.l + ((station - viewFrom) / Math.max(.001, viewTo - viewFrom)) * (W - g.l - g.r);
    }
    function visibleStation(station) {
      return station >= viewFrom - .001 && station <= viewTo + .001;
    }
    function laneY(dir) {
      var g = geom();
      var top = g.t + (H - g.t - g.b) * .40;
      var gap = Math.max(24, Math.min(38, (H - g.t - g.b) * .12));
      return dir === 1 ? top : top + gap;
    }
    function passLaneY(dir) {
      return laneY(dir) - dir * 13;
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
      var bend = Math.min(g.l * .55, 28);
      var side = dir > 0 ? -1 : 1;
      var yIn = dir > 0 ? y1 : y2;
      var yOut = dir > 0 ? y2 : y1;
      var outX = x + side * bend;
      var p0 = { x: x, y: yIn };
      var p1 = { x: outX, y: yIn };
      var p2 = { x: outX, y: yOut };
      var p3 = { x: x, y: yOut };
      ctx.save();
      [0, 2.4].forEach(function (offset) {
        ctx.strokeStyle = selectedLoop ? color : 'rgba(170,199,215,.2)';
        ctx.globalAlpha = offset ? .38 : 1;
        ctx.lineWidth = selectedLoop ? 1.45 : .95;
        ctx.beginPath();
        ctx.moveTo(p0.x, p0.y + offset);
        ctx.bezierCurveTo(p1.x, p1.y + offset, p2.x, p2.y + offset, p3.x, p3.y + offset);
        ctx.stroke();
      });
      ctx.globalAlpha = 1;
      ctx.fillStyle = selectedLoop ? color : 'rgba(196,226,235,.48)';
      ctx.beginPath();
      var arrow = cubicPoint(p0, p1, p2, p3, .5);
      var arrowAhead = cubicPoint(p0, p1, p2, p3, .54);
      var ang = Math.atan2(arrowAhead.y - arrow.y, arrowAhead.x - arrow.x);
      ctx.translate(arrow.x, arrow.y);
      ctx.rotate(ang);
      ctx.moveTo(4, 0);
      ctx.lineTo(-3, -3);
      ctx.lineTo(-3, 3);
      ctx.closePath();
      ctx.fill();
      if (active && (showLoopLabels || selected)) {
        ctx.fillStyle = color;
        ctx.beginPath(); ctx.arc(outX, (yIn + yOut) / 2, 1.8, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = 'rgba(239,252,255,.9)';
        ctx.font = font(6.5, 500);
        ctx.textAlign = side < 0 ? 'right' : 'left';
        var label = lineMeta.kind === 'loop' ? '环线续行' : (dir > 0 ? '折返 · 上→下' : '折返 · 下→上');
        var labelW = ctx.measureText(label).width;
        var labelX = side < 0 ? x - bend - 4 : x + bend + 4;
        labelX = U.clamp(labelX, g.l + (side < 0 ? labelW : 0), W - g.r - (side < 0 ? 0 : labelW));
        ctx.fillText(label, labelX, (yIn + yOut) / 2 + 2);
      }
      ctx.restore();
    }
    function drawBranchHint() {
      if (lineMeta.kind !== 'branch') return;
      var station = lineMeta.branchStation || Math.round(n / 2);
      if (!visibleStation(station)) return;
      var x = xAt(station), y = laneY(1) - 18;
      ctx.save();
      ctx.strokeStyle = 'rgba(154,142,255,.55)';
      ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(x, y + 13); ctx.lineTo(x + 19, y - 3); ctx.stroke();
      ctx.fillStyle = '#b9b0ff';
      ctx.beginPath(); ctx.arc(x + 19, y - 3, 2.6, 0, Math.PI * 2); ctx.fill();
      ctx.font = font(6.5, 500);
      ctx.textAlign = 'left';
      ctx.fillStyle = 'rgba(185,176,255,.9)';
      ctx.fillText('支线接入', x + 23, y);
      ctx.restore();
    }
    function smooth01(v) {
      v = U.clamp(v, 0, 1);
      // Smootherstep keeps velocity and acceleration continuous at both ends.
      return v * v * v * (v * (v * 6 - 15) + 10);
    }
    function turnGeometry(item, g, yUp, yDown) {
      if (!item || !item.route) return null;
      if (lineMeta.kind === 'loop') return null;
      var station = item.route.end;
      var terminal = station === 1 || station === n;
      if (!terminal && !item.route.short) return null;
      var side = terminal ? (station === 1 ? -1 : 1) : (station > n / 2 ? 1 : -1);
      var incoming = item.route.direction === 1 ? yUp : yDown;
      var outgoing = item.route.direction === 1 ? yDown : yUp;
      return {
        x: xAt(station),
        yIn: incoming,
        yOut: outgoing,
        mid: (incoming + outgoing) / 2,
        side: side,
        bulge: terminal ? Math.min(g.l * .6, 24) : 11,
        terminal: terminal,
        direction: item.route.direction,
        station: station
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
      var p0 = { x: x, y: geo.yIn };
      var p1 = { x: out, y: geo.yIn };
      var p2 = { x: out, y: geo.yOut };
      var p3 = { x: x, y: geo.yOut };
      var pt = cubicPoint(p0, p1, p2, p3, progress);
      var ahead = cubicPoint(p0, p1, p2, p3, Math.min(1, progress + .008));
      var behind = cubicPoint(p0, p1, p2, p3, Math.max(0, progress - .008));
      return { x: pt.x, y: pt.y, angle: Math.atan2(ahead.y - behind.y, ahead.x - behind.x) };
    }
    function turnPose(item, pos, geo) {
      if (!geo || !pos || pos.state !== 'turnback') return null;
      // Keep the first part of the terminal dwell visually stationary, then
      // move along the physical turnback path with a continuous velocity.
      var raw = U.clamp((pos.ratio - .2) / .64, 0, 1);
      var p = U.reduced() ? raw : smooth01(raw);
      var pt = turnPoint(geo, p);
      return { x: pt.x, y: pt.y, angle: pt.angle, progress: p };
    }
    function drawTurnLoop(geo, active, selectedLoop) {
      if (!geo) return;
      ctx.save();
      ctx.strokeStyle = selectedLoop ? warnColor : 'rgba(245,182,95,.24)';
      ctx.lineWidth = selectedLoop ? 1.35 : 1;
      ctx.beginPath();
      ctx.moveTo(geo.x, geo.yIn);
      ctx.bezierCurveTo(geo.x + geo.side * geo.bulge, geo.yIn,
        geo.x + geo.side * geo.bulge, geo.yOut,
        geo.x, geo.yOut);
      ctx.stroke();
      if (active && (showLoopLabels || selected)) {
        ctx.fillStyle = warnColor;
        ctx.beginPath(); ctx.arc(geo.x + geo.side * geo.bulge, geo.mid, 1.8, 0, Math.PI * 2); ctx.fill();
        ctx.font = font(6.5, 500);
        ctx.fillStyle = 'rgba(255,209,141,.9)';
        ctx.textAlign = geo.side > 0 ? 'left' : 'right';
        var label = '短交路折返 · ' + (geo.direction === 1 ? '上→下' : '下→上');
        var labelW = ctx.measureText(label).width;
        var labelX = geo.x + geo.side * (geo.bulge + 4);
        labelX = U.clamp(labelX, 2 + (geo.side > 0 ? 0 : labelW), W - 2 - (geo.side > 0 ? labelW : 0));
        ctx.fillText(label, labelX, geo.mid + 2);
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
      ctx.shadowBlur = selectedTrain ? 7 : (focusMode ? 1.6 : 1);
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
      if (shortRoute) {
        ctx.globalAlpha = .92;
        ctx.fillStyle = warnColor;
        ctx.fillRect(x - w / 2, y - h / 2 - 2.2, Math.max(focusMode ? 7 : 4, w * .36), 1.2);
      }
      ctx.restore();
    }
    function drawStationLabels(g, activeStations, overlayOnly) {
      stations.forEach(function (s, i) {
        if (!visibleStation(s.id)) return;
        var x = xAt(s.id);
        var selectedStation = stationHover === i;
        var active = activeStations[s.id];
        if (overlayOnly && !selectedStation && !active) return;
        if (focusMode) {
          ctx.textAlign = 'center';
          ctx.fillStyle = selectedStation || active ? 'rgba(227,247,252,.94)' : 'rgba(129,153,166,.68)';
          ctx.font = font(7.5, selectedStation ? 500 : 400);
          ctx.fillText(String(s.id).padStart(2, '0'), x, 30);
          ctx.fillStyle = selectedStation || active ? 'rgba(208,234,243,.92)' : 'rgba(105,130,144,.78)';
          ctx.font = font(8.3, selectedStation || active ? 500 : 400);
          var label = stationName(s.id);
          if (label.length > 8) label = label.slice(0, 8);
          ctx.fillText(label, x, i % 2 ? 52 : 43);
        } else if (i % 2 === 0 || i === n - 1 || active) {
          ctx.textAlign = 'center';
          ctx.fillStyle = active ? 'rgba(111,218,238,.9)' : 'rgba(104,126,140,.62)';
          ctx.font = font(7);
          ctx.fillText(String(s.id).padStart(2, '0'), x, H - 7);
        }
      });
    }

    function buildStaticBase(g) {
      if (!staticCanvas) staticCanvas = document.createElement('canvas');
      staticCanvas.width = api.cv.width;
      staticCanvas.height = api.cv.height;
      var c = staticCanvas.getContext('2d');
      c.setTransform(api.dpr, 0, 0, api.dpr, 0, 0);
      c.clearRect(0, 0, W, H);

      // Fixed station grid, rails and station names live in an offscreen
      // layer. Dynamic trains, status and event overlays are drawn on top.
      c.strokeStyle = 'rgba(152,190,210,.035)';
      c.lineWidth = 1;
      stations.forEach(function (s) {
        if (!visibleStation(s.id)) return;
        var x = xAt(s.id);
        c.beginPath(); c.moveTo(x + .5, g.t + 40); c.lineTo(x + .5, H - 7); c.stroke();
      });

      var yUp = laneY(1), yDown = laneY(-1);
      c.save();
      c.lineCap = 'round';
      function rail(y, color, width) {
        c.strokeStyle = 'rgba(152,190,210,.12)';
        c.lineWidth = .65;
        c.beginPath(); c.moveTo(g.l, y - 1.25); c.lineTo(W - g.r, y - 1.25); c.stroke();
        c.globalAlpha = .78;
        c.strokeStyle = color;
        c.lineWidth = width;
        c.beginPath(); c.moveTo(g.l, y); c.lineTo(W - g.r, y); c.stroke();
        c.globalAlpha = .28;
        c.strokeStyle = 'rgba(239,252,255,.34)';
        c.lineWidth = .6;
        c.beginPath(); c.moveTo(g.l, y + 1.3); c.lineTo(W - g.r, y + 1.3); c.stroke();
        c.globalAlpha = 1;
      }
      rail(yUp, 'rgba(83,215,242,.34)', focusMode ? 1.35 : 1);
      rail(yDown, 'rgba(154,142,255,.32)', focusMode ? 1.35 : 1);
      c.globalAlpha = .72;
      c.fillStyle = 'rgba(7,17,26,.92)';
      c.strokeStyle = 'rgba(171,207,220,.22)';
      c.lineWidth = .8;
      stations.forEach(function (s) {
        if (!visibleStation(s.id)) return;
        var x = xAt(s.id);
        [yUp, yDown].forEach(function (y) {
          roundRect(c, x - (focusMode ? 8 : 5), y - (focusMode ? 3.2 : 2.2), focusMode ? 16 : 10, focusMode ? 6.4 : 4.4, 3);
          c.fill();
          c.stroke();
        });
      });
      c.globalAlpha = 1;
      c.restore();

      var labelEvery = W > 1120 ? 2 : (W > 720 ? 3 : 4);
      stations.forEach(function (s, i) {
        if (!visibleStation(s.id)) return;
        var x = xAt(s.id);
        c.textAlign = 'center';
        c.fillStyle = 'rgba(129,153,166,.58)';
        c.font = font(7.5);
        if (focusMode) {
          c.fillStyle = 'rgba(139,170,183,.62)';
          c.font = font(7);
          c.fillText(String(s.id).padStart(2, '0'), x, 30);
          if (i % labelEvery === 0 || i === 0 || i === n - 1) {
            c.fillStyle = 'rgba(151,177,188,.7)';
            c.font = font(8.3);
            var topLabel = stationName(s.id);
            if (topLabel.length > 8) topLabel = topLabel.slice(0, 8);
            c.fillText(topLabel, x, i % 2 ? 52 : 43);
          }
        } else if (i % 2 === 0 || i === n - 1) {
          c.fillStyle = 'rgba(104,126,140,.52)';
          c.font = font(7);
          c.fillText(String(s.id).padStart(2, '0'), x, H - 7);
        }
      });
      staticKey = W + 'x' + H + ':' + n + ':' + (focusMode ? 1 : 0) + ':' + lineMeta.kind +
        ':' + infrastructure.parking.length + ':' + infrastructure.passing.length +
        ':' + viewFrom.toFixed(2) + ':' + viewTo.toFixed(2);
    }

    function drawSwitch(x, y, dir, color, strength) {
      ctx.save();
      ctx.globalAlpha = strength == null ? .58 : strength;
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(x, y - 2.8);
      ctx.lineTo(x + dir * 5.5, y);
      ctx.lineTo(x, y + 2.8);
      ctx.lineTo(x - dir * 2.5, y);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    function drawPassingInfrastructure(item) {
      if (!visibleStation(item.from) && !visibleStation(item.to)) return;
      var x1 = xAt(item.from), x2 = xAt(item.to);
      var dir = item.side || 1;
      var y = laneY(dir), py = passLaneY(dir);
      var fwd = dir === 1 ? 1 : -1;
      ctx.save();
      ctx.lineCap = 'round';
      ctx.strokeStyle = item.supplied ? 'rgba(87,197,220,.38)' : 'rgba(158,190,202,.24)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x1 - 10 * fwd, y);
      ctx.bezierCurveTo(x1 - 4 * fwd, y, x1 - 3 * fwd, py, x1 + 3 * fwd, py);
      ctx.lineTo(x2 - 3 * fwd, py);
      ctx.bezierCurveTo(x2 + 3 * fwd, py, x2 + 4 * fwd, y, x2 + 10 * fwd, y);
      ctx.stroke();
      ctx.globalAlpha = .35;
      ctx.beginPath();
      ctx.moveTo(x1 - 10 * fwd, y + dir * 2.2);
      ctx.bezierCurveTo(x1 - 4 * fwd, y + dir * 2.2, x1 - 3 * fwd, py + dir * 2.2, x1 + 3 * fwd, py + dir * 2.2);
      ctx.lineTo(x2 - 3 * fwd, py + dir * 2.2);
      ctx.bezierCurveTo(x2 + 3 * fwd, py + dir * 2.2, x2 + 4 * fwd, y + dir * 2.2, x2 + 10 * fwd, y + dir * 2.2);
      ctx.stroke();
      ctx.restore();
      drawSwitch(x1, y, fwd, 'rgba(195,235,243,.86)', .72);
      drawSwitch(x2, y, -fwd, 'rgba(195,235,243,.86)', .72);
      if (focusMode && W > 620 && x2 - x1 > 34) {
        ctx.save();
        ctx.fillStyle = 'rgba(126,166,178,.7)';
        ctx.font = font(6.4, 500);
        ctx.textAlign = 'center';
        ctx.fillText(item.label || '越行线', (x1 + x2) / 2, py - dir * 5);
        ctx.restore();
      }
    }

    function drawParkingInfrastructure(item) {
      if (!visibleStation(item.station)) return;
      var dir = item.side || 1;
      var x = xAt(item.station), y = laneY(dir), sy = y - dir * 28;
      ctx.save();
      ctx.lineCap = 'round';
      ctx.strokeStyle = item.supplied ? 'rgba(245,182,95,.36)' : 'rgba(189,172,126,.24)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(x - 13, y);
      ctx.bezierCurveTo(x - 8, y, x - 2, sy, x + 5, sy);
      ctx.lineTo(x + 35, sy);
      ctx.stroke();
      ctx.globalAlpha = .34;
      ctx.beginPath();
      ctx.moveTo(x - 13, y - dir * 2.2);
      ctx.bezierCurveTo(x - 8, y - dir * 2.2, x - 2, sy - dir * 2.2, x + 5, sy - dir * 2.2);
      ctx.lineTo(x + 35, sy - dir * 2.2);
      ctx.stroke();
      ctx.globalAlpha = .7;
      ctx.strokeStyle = 'rgba(245,182,95,.6)';
      ctx.beginPath();
      ctx.moveTo(x + 35, sy - 5);
      ctx.lineTo(x + 35, sy + 5);
      ctx.stroke();
      ctx.restore();
      drawSwitch(x - 13, y, 1, 'rgba(245,197,125,.92)', .64);
      if (focusMode && W > 620) {
        ctx.save();
        ctx.fillStyle = 'rgba(202,179,127,.72)';
        ctx.font = font(6.4, 500);
        ctx.textAlign = 'left';
        ctx.fillText(item.label || '停车线', x + 10, sy - dir * 6);
        ctx.restore();
      }
    }

    function drawInfrastructure(g) {
      if (!focusMode) return;
      ctx.save();
      ctx.fillStyle = 'rgba(110,141,153,.58)';
      ctx.font = font(6.6, 500);
      ctx.textAlign = 'left';
    ctx.fillText(infrastructure.supplied ? '站场配线 · 数据' : '站场配线 · 线路拓扑', g.l, laneY(1) - 42);
      ctx.restore();
      infrastructure.parking.forEach(function (item) {
        item.supplied = infrastructure.supplied;
        drawParkingInfrastructure(item);
      });
      infrastructure.passing.forEach(function (item) {
        item.supplied = infrastructure.supplied;
        drawPassingInfrastructure(item);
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

    function displayConflictRows(active, model) {
      var rows = (model && model.conflicts ? model.conflicts.slice() : []);
      if (scenarioName !== 'conflict' || rows.length) return rows.slice(0, 3);
      var candidates = [];
      for (var a = 0; a < active.length; a++) {
        for (var b = a + 1; b < active.length; b++) {
          if (!active[a].route || !active[b].route || active[a].route.direction !== active[b].route.direction) continue;
          candidates.push({
            kind: 'headway',
            severity: 'warn',
            direction: active[a].route.direction,
            station: (active[a].pos.station + active[b].pos.station) / 2,
            from: active[a].pos.station,
            to: active[b].pos.station,
            trainA: active[a].train.trainID,
            trainB: active[b].train.trainID,
            gap: Math.abs(active[a].pos.station - active[b].pos.station),
            label: '静态间隔校核',
            mechanism: true
          });
        }
      }
      candidates.sort(function (x, y) { return x.gap - y.gap; });
      return candidates.slice(0, 1);
    }

    function drawConflictOverlay(g, active, model) {
      if (!focusMode) return;
      conflictHit = [];
      var rows = displayConflictRows(active, model);
      if (!rows.length) {
        var y = laneY(1) - 30;
        ctx.save();
        ctx.fillStyle = 'rgba(61,220,151,.68)';
        ctx.beginPath(); ctx.arc(g.l + 3, y - 2, 2.2, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = 'rgba(108,166,151,.72)';
        ctx.font = font(6.8, 500);
        ctx.textAlign = 'left';
        ctx.fillText('静态间隔校核通过', g.l + 9, y);
        ctx.restore();
        return;
      }
      rows.forEach(function (row, index) {
        var dir = row.direction || 1;
        var baseY = laneY(dir) - dir * 11;
        if (row.kind === 'platform') {
          var px = xAt(row.station), py = laneY(dir);
          var pColor = row.severity === 'danger' ? dangerColor : warnColor;
          ctx.save();
          ctx.strokeStyle = pColor;
          ctx.fillStyle = pColor;
          ctx.globalAlpha = .88;
          ctx.lineWidth = 1.2;
          ctx.beginPath(); ctx.arc(px, py, 8, 0, Math.PI * 2); ctx.stroke();
          ctx.globalAlpha = .24;
          ctx.beginPath(); ctx.arc(px, py, 13, 0, Math.PI * 2); ctx.stroke();
          ctx.globalAlpha = .9;
          ctx.beginPath();
          ctx.moveTo(px, py - 13);
          ctx.lineTo(px + 4, py - 7);
          ctx.lineTo(px, py - 1);
          ctx.lineTo(px - 4, py - 7);
          ctx.closePath();
          ctx.fill();
          var pLabel = '站台占用 · #' + row.trainA + ' / #' + row.trainB;
          ctx.font = font(7, 500);
          var pw = ctx.measureText(pLabel).width;
          var plx = U.clamp(px - pw / 2 - 5, g.l, W - g.r - pw - 10);
          var ply = scenarioName === 'conflict' ? 78 : baseY - 28;
          ctx.fillStyle = 'rgba(8,20,30,.94)';
          roundRect(ctx, plx, ply - 10, pw + 10, 13, 3);
          ctx.fill();
          ctx.strokeStyle = pColor;
          ctx.globalAlpha = .4;
          ctx.stroke();
          ctx.globalAlpha = .94;
          ctx.fillStyle = pColor;
          ctx.textAlign = 'left';
          ctx.fillText(pLabel, plx + 5, ply - 1);
          ctx.restore();
          conflictHit.push({ x: px, y: py, w: 26, h: 26, row: row, index: index });
          return;
        }
        var x1 = xAt(row.from), x2 = xAt(row.to);
        var left = Math.min(x1, x2), right = Math.max(x1, x2);
        if (right - left < 14) {
          var mid = (x1 + x2) / 2;
          left = mid - 7;
          right = mid + 7;
        }
        var color = row.severity === 'danger' ? dangerColor : warnColor;
        ctx.save();
        ctx.strokeStyle = color;
        ctx.fillStyle = color;
        ctx.globalAlpha = .86;
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(x1, laneY(dir));
        ctx.lineTo(x1 + (x2 >= x1 ? 5 : -5), baseY);
        ctx.lineTo(x2 + (x2 >= x1 ? -5 : 5), baseY);
        ctx.lineTo(x2, laneY(dir));
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.beginPath();
        ctx.moveTo(left - 4, baseY - 3);
        ctx.lineTo(left - 4, baseY + 3);
        ctx.moveTo(right + 4, baseY - 3);
        ctx.lineTo(right + 4, baseY + 3);
        ctx.stroke();
        var cx = (left + right) / 2;
        ctx.beginPath();
        ctx.moveTo(cx, baseY - 5);
        ctx.lineTo(cx + 5, baseY);
        ctx.lineTo(cx, baseY + 5);
        ctx.lineTo(cx - 5, baseY);
        ctx.closePath();
        ctx.fillStyle = 'rgba(9,22,33,.96)';
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = color;
        ctx.font = font(7, 700);
        ctx.textAlign = 'center';
        ctx.fillText('!', cx, baseY + 2.4);
        var showLabel = scenarioName === 'conflict' || row.trainA === selected || row.trainB === selected || rows.length === 1;
        if (showLabel) {
          var label = '静态间隔校核 · #' + row.trainA + ' / #' + row.trainB;
          ctx.font = font(7, 500);
          var tw = ctx.measureText(label).width;
          var lx = U.clamp(cx - tw / 2 - 5, g.l, W - g.r - tw - 10);
          var ly = scenarioName === 'conflict' ? 78 : baseY - (dir === 1 ? 27 : -6);
          ctx.save();
          ctx.globalAlpha = .22;
          ctx.setLineDash([2, 4]);
          ctx.beginPath();
          ctx.moveTo(cx, baseY - 6);
          ctx.lineTo(cx, ly + 3);
          ctx.stroke();
          ctx.restore();
          ctx.fillStyle = 'rgba(8,20,30,.94)';
          roundRect(ctx, lx, ly - 10, tw + 10, 13, 3);
          ctx.fill();
          ctx.strokeStyle = color;
          ctx.globalAlpha = .35;
          ctx.stroke();
          ctx.globalAlpha = .94;
          ctx.fillStyle = color;
          ctx.textAlign = 'left';
          ctx.fillText(label, lx + 5, ly - 1);
        }
        ctx.restore();
        conflictHit.push({
          x: cx, y: baseY, w: Math.max(30, right - left), h: 22,
          row: row, index: index
        });
      });
    }

    function statusGlyph(x, y, state, direction, alpha) {
      var color = state === 'alert' ? warnColor :
        (state === 'noService' || state === 'unknown' ? 'rgba(155,177,188,.66)' :
          (direction === 1 ? upColor : downColor));
      ctx.save();
      ctx.globalAlpha = alpha == null ? 1 : alpha;
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = 1;
      if (state === 'gap') {
        ctx.globalAlpha *= .48;
        ctx.beginPath(); ctx.arc(x, y, 1.8, 0, Math.PI * 2); ctx.stroke();
      } else if (state === 'approach') {
        ctx.beginPath(); ctx.arc(x, y, 2.8, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.arc(x, y, 1.25, 0, Math.PI * 2); ctx.fill();
      } else if (state === 'dwell') {
        roundRect(ctx, x - 3.6, y - 2, 7.2, 4, 1.2);
        ctx.fill();
        ctx.strokeStyle = 'rgba(5,17,27,.94)';
        ctx.lineWidth = .8;
        ctx.beginPath(); ctx.moveTo(x - 1.3, y - 1.4); ctx.lineTo(x - 1.3, y + 1.4); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(x + 1.3, y - 1.4); ctx.lineTo(x + 1.3, y + 1.4); ctx.stroke();
      } else if (state === 'turnback') {
        ctx.beginPath(); ctx.arc(x, y, 2.8, -Math.PI * .2, Math.PI * 1.15); ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(x + 2.7, y - 1.4);
        ctx.lineTo(x + 3.4, y + .2);
        ctx.lineTo(x + 1.8, y + .5);
        ctx.closePath(); ctx.fill();
      } else if (state === 'alert') {
        ctx.beginPath();
        ctx.moveTo(x, y - 3.4);
        ctx.lineTo(x + 3.5, y + 2.8);
        ctx.lineTo(x - 3.5, y + 2.8);
        ctx.closePath();
        ctx.globalAlpha *= .24; ctx.fill();
        ctx.globalAlpha = alpha == null ? 1 : alpha;
        ctx.stroke();
        ctx.beginPath(); ctx.moveTo(x, y - 1.2); ctx.lineTo(x, y + .8); ctx.stroke();
        ctx.beginPath(); ctx.arc(x, y + 2, .55, 0, Math.PI * 2); ctx.fill();
      } else if (state === 'noService') {
        ctx.beginPath(); ctx.arc(x, y, 2.8, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(x - 2, y + 2); ctx.lineTo(x + 2, y - 2); ctx.stroke();
      } else {
        ctx.font = font(7, 600);
        ctx.textAlign = 'center';
        ctx.fillText('?', x, y + 2.4);
      }
      ctx.restore();
    }

    var statusTransitions = {};
    function drawStationStateBand(g, rows, now) {
      if (!focusMode || !rows || !rows.length) return;
      var upY = Math.min(H - 33, laneY(-1) + 31);
      var downY = upY + 13;
      var bandTop = upY - 10;
      var bandBottom = downY + 7;
      statusBandBox = { top: bandTop, bottom: bandBottom, mid: (upY + downY) / 2 };
      var directionMid = (upY + downY) / 2;
      var selectedStation = 0;
      if (selected) {
        var selectedItem = opsTrainSnapshot(S.t).filter(function (item) { return item.train.trainID === selected; })[0];
        if (selectedItem && selectedItem.pos) selectedStation = Math.round(selectedItem.pos.station);
      }
      ctx.save();
      ctx.strokeStyle = 'rgba(152,190,210,.11)';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(g.l, bandTop - .5); ctx.lineTo(W - g.r, bandTop - .5); ctx.stroke();
      ctx.fillStyle = 'rgba(113,136,149,.62)';
      ctx.font = font(7, 500);
      ctx.textAlign = 'left';
      ctx.fillText('车站方向状态', g.l, bandTop - 5);
      ctx.fillStyle = upColor;
      ctx.fillText('上行', 3, upY + 2.3);
      ctx.fillStyle = downColor;
      ctx.fillText('下行', 3, downY + 2.3);
      rows.forEach(function (row, index) {
        if (!visibleStation(row.station)) return;
        var x = xAt(row.station);
        var columnOn = stationHover === index || selectedStation === row.station;
        if (columnOn) {
          ctx.fillStyle = 'rgba(83,215,242,.045)';
          ctx.fillRect(x - 5, bandTop + 2, 10, bandBottom - bandTop - 2);
          ctx.strokeStyle = 'rgba(83,215,242,.22)';
          ctx.beginPath(); ctx.moveTo(x + .5, bandTop + 2); ctx.lineTo(x + .5, bandBottom); ctx.stroke();
        }
        [1, -1].forEach(function (direction) {
          var state = direction === 1 ? row.up : row.down;
          var y = direction === 1 ? upY : downY;
          var key = row.station + '|' + direction;
          var visual = statusTransitions[key];
          var nextState = state.state;
          if (!visual) {
            visual = statusTransitions[key] = { from: nextState, to: nextState, startedAt: now - 200 };
          } else if (visual.to !== nextState) {
            visual.from = S.playing ? visual.to : nextState;
            visual.to = nextState;
            visual.startedAt = S.playing ? now : now - 200;
          }
          var progress = S.playing ? U.clamp((now - visual.startedAt) / 180, 0, 1) : 1;
          if (progress < 1 && visual.from !== visual.to) statusGlyph(x, y, visual.from, direction, .55 * (1 - progress));
          var alpha = 1;
          if (state.state === 'gap') alpha = .75;
          if (state.state === 'noService' || state.state === 'unknown') alpha = .65;
          if (statusHover && statusHover.index === index && statusHover.direction === direction) alpha = 1;
          statusGlyph(x, y, visual.to, direction, alpha * (.55 + .45 * progress));
          var alertAge = now - visual.startedAt;
          if (visual.to === 'alert' && alertAge >= 0 && alertAge < 700) {
            ctx.save();
            ctx.globalAlpha = .45 * (1 - alertAge / 700);
            ctx.strokeStyle = warnColor;
            ctx.lineWidth = 1;
            ctx.beginPath(); ctx.arc(x, y, 4 + alertAge / 120, 0, Math.PI * 2); ctx.stroke();
            ctx.restore();
          }
        });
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
      var behaviorModel = opsBehaviorModel(active, animT);
      var crowded = active.length > Math.max(14, n * .72);
      var events = opsEventRows(t, selected, 3);
      var stationStates = stationDirectionStates(t, active, scenarioName, selected);
      var pool = currentPool();
      var activeStations = {};
      active.forEach(function (item) {
        if (item.pos && item.pos.station != null) activeStations[Math.round(item.pos.station)] = true;
      });
      trainHit = [];

      var key = W + 'x' + H + ':' + n + ':' + (focusMode ? 1 : 0) + ':' + lineMeta.kind +
        ':' + infrastructure.parking.length + ':' + infrastructure.passing.length +
        ':' + viewFrom.toFixed(2) + ':' + viewTo.toFixed(2);
      if (!staticCanvas || staticKey !== key) buildStaticBase(g);
      ctx.drawImage(staticCanvas, 0, 0, W, H);
      drawStationLabels(g, activeStations, true);
      drawBranchHint();

      if (visibleStation(1)) drawLoop(xAt(1), 1, upColor, focusMode || lineMeta.kind === 'loop' || activeStations[1], selected);
      if (visibleStation(n)) drawLoop(xAt(n), -1, downColor, focusMode || lineMeta.kind === 'loop' || activeStations[n], selected);
      active.forEach(function (item) {
        if (!item.route || !item.route.short || item.route.end === 1 || item.route.end === n) return;
        if (item.train.trainID !== selected && item.pos.state !== 'turnback') return;
        drawTurnLoop(turnGeometry(item, g, yUp, yDown), item.pos.state === 'turnback', item.train.trainID === selected);
      });
      drawInfrastructure(g);

      // A short-turn route is a service pattern, not a second train. Group
      // equal patterns so the overview communicates 大小交路 without adding
      // one label per train.
      var shortRoutes = {};
      active.forEach(function (item) {
        if (!item.route || !item.route.short) return;
        if (!routeBands && !selected) return;
        if (!routeBands && selected && item.train.trainID !== selected) return;
        if (!focusMode && selected && item.train.trainID !== selected) return;
        if (!focusMode && !selected) return;
        var key = item.route.start + '|' + item.route.end + '|' + item.route.direction;
        shortRoutes[key] = shortRoutes[key] || {
          start: item.route.start, end: item.route.end,
          direction: item.route.direction, count: 0
        };
        shortRoutes[key].count++;
      });
      Object.keys(shortRoutes).forEach(function (key) {
        var route = shortRoutes[key];
        var syRoute = route.direction === 1 ? yUp - (focusMode ? 12 : 8) : yDown + (focusMode ? 12 : 8);
        var x0 = xAt(route.start), x1 = xAt(route.end);
        ctx.save();
        ctx.setLineDash([4, 5]);
        ctx.strokeStyle = 'rgba(245,182,95,.3)';
        ctx.lineWidth = 1;
        ctx.beginPath(); ctx.moveTo(x0, syRoute); ctx.lineTo(x1, syRoute); ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = 'rgba(245,182,95,.74)';
        ctx.beginPath(); ctx.arc(x0, syRoute, 1.6, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(x1, syRoute, 1.6, 0, Math.PI * 2); ctx.fill();
        if (Object.keys(shortRoutes).length <= 2) {
          ctx.font = font(focusMode ? 7 : 6.2, 500);
          ctx.textAlign = 'center';
          ctx.fillText('短交路 ' + String(route.start).padStart(2, '0') + '→' +
            String(route.end).padStart(2, '0') + (focusMode ? ' · ' + route.count + '列' : ''),
            (x0 + x1) / 2, syRoute - 3);
        }
        ctx.restore();
      });

      var maxP = S.maxPool || 1;
      stations.forEach(function (s, i) {
        if (!visibleStation(s.id)) return;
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

      drawConflictOverlay(g, active, behaviorModel);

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

      var holdFrontId = null;
      if (scenarioName === 'hold' && selected) {
        var selectedActive = active.filter(function (item) { return item.train.trainID === selected; })[0];
        if (selectedActive && selectedActive.route) {
          var closestFront = null;
          active.forEach(function (other) {
            if (other.train.trainID === selected || !other.route || other.route.direction !== selectedActive.route.direction) return;
            var ahead = selectedActive.route.direction === 1 ?
              other.pos.station > selectedActive.pos.station :
              other.pos.station < selectedActive.pos.station;
            if (!ahead) return;
            if (!closestFront || Math.abs(other.pos.station - selectedActive.pos.station) < Math.abs(closestFront.pos.station - selectedActive.pos.station)) {
              closestFront = other;
            }
          });
          holdFrontId = closestFront ? closestFront.train.trainID : null;
        }
      }

      active.forEach(function (item) {
        var tr = item.train, pos = item.pos, dir = item.route ? item.route.direction : 1;
        var holdState = pos.state === 'turnback-hold';
        var drawDir = holdState ? -dir : dir;
        var x = xAt(pos.station);
        var isSel = tr.trainID === selected;
        var dim = selected && !isSel;
        var compact = focusMode && W < 760;
        var width = focusMode ?
          (isSel ? (compact ? 23 : 28) : (crowded ? (compact ? 12 : 15) : (compact ? 16 : 20))) :
          (isSel ? 16 : 10);
        var geo = turnGeometry(item, g, yUp, yDown);
        var pose = turnPose(item, pos, geo);
        var turning = pose && pose.progress > .005;
        var holding = behaviorModel.holding[tr.trainID] || (scenarioName === 'hold' && isSel);
        var passing = scenarioName === 'hold' && holdFrontId === tr.trainID;
        var targetHoldMix = holding && !turning ? 1 : 0;
        var holdMix = holdMixCache[tr.trainID] == null ? targetHoldMix : holdMixCache[tr.trainID];
        holdMix += (targetHoldMix - holdMix) * (U.reduced() ? 1 : .16);
        if (Math.abs(holdMix - targetHoldMix) < .004) holdMix = targetHoldMix;
        holdMixCache[tr.trainID] = holdMix;
        var y = laneY(drawDir) - drawDir * 13 * holdMix;
        var bodyX = turning ? pose.x : x;
        var bodyY = turning ? pose.y : y;
        if (turning) drawRotatedTrain(pose, tr.lf || 0, width, isSel, dim, item.route && item.route.short);
        else drawTrainBody(x, y, drawDir, tr.lf || 0, width, isSel, dim, item.route && item.route.short);
        trainHit.push({ id: tr.trainID, x: bodyX, y: bodyY, w: width + 7, h: focusMode ? 14 : 10 });

        if (holding && !turning) {
          ctx.save();
          ctx.globalAlpha = dim ? .18 : .88;
          ctx.strokeStyle = warnColor;
          ctx.lineWidth = isSel ? 1.4 : .9;
          ctx.setLineDash([2, 3]);
          ctx.beginPath();
          ctx.arc(bodyX, bodyY, focusMode ? 10 : 6.5, 0, Math.PI * 2);
          ctx.stroke();
          ctx.setLineDash([]);
          ctx.fillStyle = warnColor;
          ctx.fillRect(bodyX + width / 2 + 6, bodyY - 3, 1.5, 6);
          ctx.fillRect(bodyX + width / 2 + 9, bodyY - 3, 1.5, 6);
          ctx.restore();
        }
        if (passing) {
          ctx.save();
          ctx.globalAlpha = dim ? .28 : .9;
          ctx.strokeStyle = upColor;
          ctx.lineWidth = 1.1;
          var passX = bodyX + dir * (width / 2 + 7);
          for (var pi = 0; pi < 2; pi++) {
            ctx.beginPath();
            ctx.moveTo(passX + dir * pi * 4, bodyY - 4);
            ctx.lineTo(passX + dir * (pi * 4 + 3), bodyY);
            ctx.lineTo(passX + dir * pi * 4, bodyY + 4);
            ctx.stroke();
          }
          if (focusMode && bodyX > 48 && bodyX < W - 48) {
            ctx.fillStyle = 'rgba(83,215,242,.94)';
            ctx.font = font(6.8, 500);
            ctx.textAlign = dir === 1 ? 'left' : 'right';
            ctx.fillText('越行', passX + dir * 9, bodyY + 2.4);
          }
          ctx.restore();
        }
        if (pos.state === 'turnback' || holdState || (pos.state === 'dwell' && isSel)) {
          var ringCol = (pos.state === 'turnback' || holdState) ? warnColor : (dir === 1 ? upColor : downColor);
          ctx.save();
          ctx.globalAlpha = dim ? .2 : ((pos.state === 'turnback' || holdState) ? .72 : .48);
          ctx.strokeStyle = ringCol;
          ctx.lineWidth = isSel ? 1.6 : 1;
          if (holdState) ctx.setLineDash([2, 3]);
          ctx.beginPath(); ctx.arc(bodyX, bodyY, focusMode ? 10 : 6.5, 0, Math.PI * 2); ctx.stroke();
          if (holdState) ctx.setLineDash([]);
          if (pos.state === 'turnback') {
            ctx.beginPath();
            ctx.arc(bodyX, bodyY, focusMode ? 13 : 8.5, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * pos.ratio);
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
          var trackContext = opsTrackContext(item, active, animT);
          var behaviorLabel = turning ? '折返' :
            (holdState ? '待折返' :
            (holding || scenarioName === 'hold' ? '待避·解释' :
              (pos.state === 'dwell' ? '停站' : (passing ? '越行·解释' : '运行'))));
          ctx.save();
          ctx.strokeStyle = 'rgba(239,252,255,.9)';
          ctx.lineWidth = 1.2;
          ctx.beginPath(); ctx.arc(bodyX, bodyY, focusMode ? 13 : 8.5, 0, Math.PI * 2); ctx.stroke();
          var inferMark = (pos.source === 'backend') ? '' : '·推算';
          var tagText = turning ? ('折返' + inferMark + ' #' + tr.trainID) :
            (holdState ? ('待折返' + inferMark + ' #' + tr.trainID + (pos.linkedTrainID ? ' → #' + pos.linkedTrainID : '')) :
              '#' + tr.trainID + ' · ' + behaviorLabel);
          var tagX = turning ? U.clamp(bodyX - geo.side * 43, 58, W - 58) : U.clamp(bodyX, 58, W - 58);
          var tagY = bodyY + (turning ? -14 : (drawDir === 1 ? -10 : 14));
          ctx.font = font(focusMode ? 8.5 : 7.5, 500);
          var tagW = ctx.measureText(tagText).width;
          if (turning || focusMode) {
            ctx.fillStyle = 'rgba(8,21,32,.9)';
            roundRect(ctx, tagX - tagW / 2 - 4, tagY - 8, tagW + 8, 11, 3);
            ctx.fill();
            ctx.strokeStyle = turning ? 'rgba(245,182,95,.35)' : 'rgba(171,215,227,.18)';
            ctx.stroke();
          }
          ctx.fillStyle = turning || holding || holdState ? warnColor : 'rgba(239,252,255,.96)';
          ctx.textAlign = 'center';
          ctx.fillText(tagText, tagX, tagY);
          if (focusMode && item.route.short && !scenarioName && !turning) {
            ctx.fillStyle = warnColor;
            ctx.font = font(7.4, 500);
            ctx.fillText('短交路 ' + item.route.start + '→' + item.route.end, tagX, bodyY + (turning ? -23 : (dir === 1 ? -20 : 24)));
          }
          if (focusMode && !turning && trackContext && trackContext.track !== '正线') {
            ctx.fillStyle = 'rgba(155,184,195,.86)';
            ctx.font = font(6.8, 500);
            ctx.fillText(trackContext.track, tagX, bodyY + (dir === 1 ? 20 : -17));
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
      lastStationStates = stationStates;
      drawStationStateBand(g, stationStates, now);
      if (focusMode && H > 300 && W > 620) drawEvents(g, events);
      ctx.textAlign = 'left';
      ctx.fillStyle = 'rgba(118,147,160,.76)';
      ctx.font = font(focusMode ? 8.2 : 7.6, 500);
      ctx.fillText((focusMode ? 'TWO-TRACK OPS · 上行 / 下行' : 'UP / DOWN') +
        '  ·  ' + lineMeta.label +
        (focusMode ? '  ·  正线 2 · 折返线 ' + (lineMeta.kind === 'loop' ? 0 : 2) +
          ' · 停车线 ' + infrastructure.parking.length + ' · 越行线 ' + infrastructure.passing.length : ''),
      g.l, focusMode ? 14 : g.t + 4);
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
        y = passLaneY(dir);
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
        var hw = 122, hx = U.clamp(x - hw / 2, g.l, W - g.r - hw);
        var hy = dir === 1 ? y - 45 : y + 24;
        roundRect(ctx, hx, hy, hw, 14, 3); ctx.fill();
        ctx.fillStyle = warnColor;
        ctx.font = font(7.5, 500);
        ctx.textAlign = 'center';
        ctx.fillText('待避 / 越行 · 运行解释', hx + hw / 2, hy + 10);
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
      statusHover = null;
      conflictHover = null;
      if (focusMode && my >= statusBandBox.top && my <= statusBandBox.bottom) {
        var spacing = (W - geom().l - geom().r) / Math.max(1, viewTo - viewFrom);
        var bestIndex = -1, bestDistance = spacing * .5;
        for (var si = 0; si < stations.length; si++) {
          var sd = Math.abs(mx - xAt(stations[si].id));
          if (sd < bestDistance) { bestDistance = sd; bestIndex = si; }
        }
        if (bestIndex >= 0 && lastStationStates[bestIndex]) {
          var direction = my < statusBandBox.mid ? 1 : -1;
          var row = lastStationStates[bestIndex];
          var state = direction === 1 ? row.up : row.down;
          statusHover = { index: bestIndex, direction: direction, state: state };
          stationHover = bestIndex;
          hover = null;
          var dirText = direction === 1 ? '上行' : '下行';
          var tip = '<b>站 ' + String(row.station).padStart(2, '0') + ' · ' + stationName(row.station) + '</b> · ' + dirText +
            '<br/>状态 ' + stateLabels[state.state];
          if (state.trainID) tip += '<br/>当前 #' + state.trainID +
            (state.remainingSec != null ? ' · 剩余 ' + state.remainingSec + 's' : '');
          if (state.nextTrainID) tip += '<br/>下一 #' + state.nextTrainID +
            (state.etaSec != null ? ' · ' + state.etaSec + 's 后' : '');
          if (state.short) tip += '<br/>短交路';
      if (state.alertKind) tip += '<br/>运行解释 · ' + (state.alertKind === 'hold' ? '待避' : '扰动传播');
          OR.tip(tip, xAt(row.station), statusBandBox.top - 6);
          api.cv.style.cursor = 'pointer';
          return;
        }
      }
      var bestConflict = null, bestConflictDistance = 18;
      conflictHit.forEach(function (hit) {
        var dx = Math.abs(mx - hit.x), dy = Math.abs(my - hit.y);
        if (dx > hit.w / 2 + 14 || dy > 16) return;
        var d = dx + dy * 1.5;
        if (d < bestConflictDistance) {
          bestConflictDistance = d;
          bestConflict = hit;
        }
      });
      if (bestConflict) {
        conflictHover = bestConflict;
        hover = null;
        stationHover = -1;
        var cr = bestConflict.row;
        OR.tip('<b>' + cr.label + '</b><br/>#' + cr.trainA + ' / #' + cr.trainB +
          '<br/>间隔 ' + Math.max(0.1, cr.gap).toFixed(2) + ' 站间' +
        '<br/>前端静态校核' + (cr.mechanism ? ' · 运行解释' : ''), bestConflict.x, bestConflict.y - 10);
        api.cv.style.cursor = 'pointer';
        return;
      }
      var bestTrain = null, bestD = 18;
      trainHit.forEach(function (hit) {
        var d = Math.sqrt((mx - hit.x) * (mx - hit.x) + (my - hit.y) * (my - hit.y));
        if (d < bestD) { bestD = d; bestTrain = hit; }
      });
      hover = bestTrain ? bestTrain.id : null;
      stationHover = -1;
      for (var i = 0; i < stations.length; i++) {
        if (!visibleStation(stations[i].id)) continue;
        if (Math.abs(mx - xAt(stations[i].id)) < Math.max(10, (W - 80) / Math.max(1, viewTo - viewFrom) * .25)) {
          stationHover = i;
          break;
        }
      }
      if (hover) {
        var detail = CH.ops.detail(hover, S.t);
        var status = detail && detail.track && detail.track.behavior ? detail.track.behavior :
          (detail && detail.pos ? (detail.pos.state === 'turnback' ? '折返' : (detail.pos.state === 'dwell' ? '停站' : '区间运行')) : '未在运行');
        var inferredStatus = detail && detail.track && detail.track.source === 'inferred';
        OR.tip('<b>列车 #' + hover + '</b> · ' + status +
          (inferredStatus ? '（运行解释）' : '') +
          (detail && detail.route ? '<br/>' + detail.route.start + '→' + detail.route.end + (detail.route.short ? ' · 短交路' : ' · 全程') + (detail.route.source === 'backend' ? ' · 后端路线' : ' · 按图定') : '') +
          (detail && detail.chain ? '<br/>车底链 #' + (detail.chain.prevService != null ? detail.chain.prevService : '—') + ' → #' + hover + ' → #' + (detail.chain.nextService != null ? detail.chain.nextService : '—') + ' · ' + (detail.chain.source === 'backend' ? '后端车底链' : '按图定推断') : '') +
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
      hover = null; stationHover = -1; statusHover = null; conflictHover = null; OR.tipHide();
      api.cv.style.cursor = 'default';
    });
    api.cv.addEventListener('click', function () {
      if (conflictHover) {
        selected = conflictHover.row.trainB || conflictHover.row.trainA;
        if (typeof opts.onSelect === 'function') opts.onSelect(selected);
        return;
      }
      if (statusHover) {
        var statusState = statusHover.state;
        var targetId = statusState.trainID || statusState.nextTrainID;
        if (targetId) {
          selected = targetId;
          if (typeof opts.onSelect === 'function') opts.onSelect(targetId);
        } else {
          OR.inspect && OR.inspect('station', lastStationStates[statusHover.index].station);
        }
        return;
      }
      if (hover) {
        selected = hover;
        if (typeof opts.onSelect === 'function') opts.onSelect(hover);
      } else if (stationHover >= 0) {
        if (OR.StationAnim) OR.StationAnim.open(stations[stationHover].id);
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
    el.style.position = 'relative';
    var toolbar = document.createElement('div');
    toolbar.className = 'net-toolbar';
    el.appendChild(toolbar);
    el.setAttribute('data-canvas-offset', '0');
    var api = setupCanvas(el);
    var ctx = api.ctx, W = 1, H = 1;
    var hover = null, sel = opts.selected || null;
    var revealStart = performance.now();
    var allTrains = S.trains.filter(function (t) { return S.actualById[t.trainID]; });
    var n = S.n;
    var showHeat = opts.showHeat !== false;
    var showDev = opts.showDev !== false;
    var heatMode = 'peak';
    var refCapacity = opts.refCapacity || medianReferenceCapacity();
    var heatBins = buildHeatBins();
    var devPoints = buildDevPoints();
    var devStats = buildDevStats();
    var zeroDev = devStats.total > 0 && devStats.max === 0;
    var showTable = false;

    function medianReferenceCapacity() {
      var values = [];
      S.trains.forEach(function (tr) {
        if (tr.capacity > 0) values.push(tr.capacity);
      });
      if (!values.length) return 600;
      values.sort(function (a, b) { return a - b; });
      return values[Math.floor(values.length / 2)] || 600;
    }
    function congestionColor(v) {
      v = U.clamp(v, 0, 1.4);
      var a = .12 + Math.min(.30, v * .28);
      if (v < .3) return 'rgba(61,220,151,' + a + ')';
      if (v < .6) return 'rgba(83,215,242,' + (a + .02) + ')';
      if (v < 1) return 'rgba(245,182,95,' + (a + .04) + ')';
      return 'rgba(255,113,133,' + (a + .06) + ')';
    }
    function congestionBand(v) {
      if (v < .3) return '畅通';
      if (v < .6) return '较忙';
      if (v < 1) return '拥挤';
      return '超饱和';
    }
    function buildHeatBins() {
      var bucket = 60;
      var buckets = Math.max(1, Math.ceil(S.maxT / bucket));
      var segCount = Math.max(0, n - 1);
      var acc = new Float32Array(segCount * buckets);
      var cnt = new Uint16Array(segCount * buckets);
      var peak = new Float32Array(segCount * buckets);
      S.trains.forEach(function (tr) {
        var st = tr.stops || [];
        for (var k = 0; k < st.length - 1; k++) {
          var a = st[k], b = st[k + 1];
          var from = a.depart || a.arrive || 0;
          var to = b.arrive || from;
          if (!(from < to) || !(a.station >= 1) || !(b.station >= 1)) continue;
          var seg = Math.min(a.station, b.station) - 1;
          if (seg < 0 || seg >= segCount) continue;
          var onboard = a.onboard || 0;
          var b0 = Math.max(0, Math.floor(from / bucket));
          var b1 = Math.min(buckets - 1, Math.floor(to / bucket));
          for (var bi = b0; bi <= b1; bi++) {
            var idx = seg * buckets + bi;
            acc[idx] += onboard;
            cnt[idx] += 1;
            peak[idx] = Math.max(peak[idx], onboard);
          }
        }
      });
      return { bucket: bucket, buckets: buckets, segCount: segCount, acc: acc, cnt: cnt, peak: peak };
    }
    function buildDevPoints() {
      var out = [];
      allTrains.forEach(function (tr) {
        var act = S.actualById[tr.trainID], plan = S.planById[tr.trainID];
        if (!act || !plan || !act.stops || !plan.stops) return;
        act.stops.forEach(function (st, i) {
          var p = plan.stops[i];
          if (!p) return;
          var d = (st.arrive || 0) - (p.arrive || 0);
          out.push({ trainID: tr.trainID, station: st.station, t: st.arrive, d: d });
        });
      });
      return out;
    }
    function buildDevStats() {
      var vals = devPoints.map(function (p) { return Math.abs(p.d); });
      var total = vals.length;
      var zeros = vals.filter(function (v) { return v === 0; }).length;
      var early = devPoints.filter(function (p) { return p.d < -2; }).length;
      var ontime = devPoints.filter(function (p) { return p.d >= -2 && p.d <= 10; }).length;
      var late = devPoints.filter(function (p) { return p.d > 10; }).length;
      vals.sort(function (a, b) { return a - b; });
      var max = vals.length ? vals[vals.length - 1] : 0;
      var avg = vals.length ? vals.reduce(function (s, v) { return s + v; }, 0) / vals.length : 0;
      var p90 = vals.length ? vals[Math.min(vals.length - 1, Math.floor(vals.length * .9))] : 0;
      return { total: total, zeros: zeros, early: early, ontime: ontime, late: late, max: max, avg: avg, p90: p90 };
    }

    function geo() { return { l: 36, r: 12, t: 72, b: 24 }; }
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

    try {
      var savedHeat = localStorage.getItem('orbit:net-heat');
      var savedDev = localStorage.getItem('orbit:net-dev');
      var savedCap = localStorage.getItem('orbit:net-ref-capacity');
      var savedMode = localStorage.getItem('orbit:net-heat-mode');
      if (savedHeat === '0') showHeat = false;
      if (savedDev === '0') showDev = false;
      if (savedCap) refCapacity = Math.max(1, +savedCap || 600);
      if (savedMode === 'mean' || savedMode === 'peak') heatMode = savedMode;
    } catch (e) {}

    var controls = document.createElement('div');
    controls.className = 'net-string-controls';
    controls.innerHTML =
      '<button type="button" class="net-ctl ' + (showHeat ? 'on' : '') + '" data-net-heat>拥挤度</button>' +
      '<span class="net-mode"><button type="button" data-net-mode="peak" class="' + (heatMode === 'peak' ? 'on' : '') + '">峰值</button>' +
      '<button type="button" data-net-mode="mean" class="' + (heatMode === 'mean' ? 'on' : '') + '">均值</button></span>' +
      '<button type="button" class="net-ctl ' + (showDev ? 'on' : '') + '" data-net-dev>偏差</button>' +
      '<label class="net-cap">参考定员 <input type="number" value="' + refCapacity + '" min="1" step="10"/></label>' +
      '<button type="button" class="net-ctl" data-net-table>数据表</button>' +
      '<span class="net-hotspot">最挤 —</span>' +
      '<span class="net-legend"><i class="c0"></i>畅通 &lt;30% <i class="c1"></i>较忙 &lt;60% <i class="c2"></i>拥挤 &lt;100% <i class="c3"></i>超饱和 ≥100% · 参考定员=分析参数 · 上下行合并</span>';
    toolbar.appendChild(controls);
    var legendEl = controls.querySelector('.net-legend');
    if (legendEl) legendEl.style.display = showHeat ? 'inline-flex' : 'none';
    updateHotspot();
    controls.addEventListener('click', function (e) {
      var hot = e.target.closest ? e.target.closest('.net-hotspot') : null;
      if (hot && hot.getAttribute('data-hot-t')) {
        OR.Time.seek(+hot.getAttribute('data-hot-t'), { pause: true, sync: true });
        return;
      }
      var b = e.target.closest ? e.target.closest('[data-net-heat],[data-net-dev],[data-net-table]') : null;
      var modeBtn = e.target.closest ? e.target.closest('[data-net-mode]') : null;
      if (modeBtn) {
        heatMode = modeBtn.getAttribute('data-net-mode') === 'mean' ? 'mean' : 'peak';
        U.$$('[data-net-mode]', controls).forEach(function (x) {
          x.classList.toggle('on', x.getAttribute('data-net-mode') === heatMode);
        });
        try { localStorage.setItem('orbit:net-heat-mode', heatMode); } catch (e) {}
        if (showTable) renderNetTable();
        updateHotspot();
        draw(performance.now());
        return;
      }
      if (!b) return;
      if (b.hasAttribute('data-net-heat')) {
        showHeat = !showHeat;
        b.classList.toggle('on', showHeat);
        if (legendEl) legendEl.style.display = showHeat ? 'inline-flex' : 'none';
        try { localStorage.setItem('orbit:net-heat', showHeat ? '1' : '0'); } catch (e) {}
      } else if (b.hasAttribute('data-net-dev')) {
        showDev = !showDev;
        b.classList.toggle('on', showDev);
        try { localStorage.setItem('orbit:net-dev', showDev ? '1' : '0'); } catch (e) {}
      } else {
        showTable = !showTable;
        b.classList.toggle('on', showTable);
        if (showTable) renderNetTable(); else removeNetTable();
      }
      draw(performance.now());
    });
    controls.addEventListener('input', function (e) {
      if (e.target.tagName !== 'INPUT') return;
      var v = Math.max(1, +e.target.value || 600);
      refCapacity = v;
      try { localStorage.setItem('orbit:net-ref-capacity', String(v)); } catch (e) {}
      updateHotspot();
      draw(performance.now());
    });
    function renderNetTable() {
      var old = U.$('.net-string-table', el);
      if (old) old.remove();
      var table = document.createElement('div');
      table.className = 'net-string-table';
      table.setAttribute('data-mode', heatMode);
      var bucket = 300;
      var cols = Math.ceil(S.maxT / bucket);
      var html = '<table><thead><tr><th>区间</th>';
      for (var ci = 0; ci < cols; ci++) html += '<th>' + U.clock(ci * bucket).slice(0, 5) + '</th>';
      html += '</tr></thead><tbody>';
      for (var seg = 0; seg < heatBins.segCount; seg++) {
        html += '<tr><th>' + (seg + 1) + '→' + (seg + 2) + '</th>';
        for (var cj = 0; cj < cols; cj++) {
          var b0 = Math.max(0, Math.floor(cj * bucket / heatBins.bucket));
          var b1 = Math.min(heatBins.buckets - 1, Math.floor(((cj + 1) * bucket - 1) / heatBins.bucket));
          var sum = 0, cnt = 0, peakVal = 0;
          for (var bi = b0; bi <= b1; bi++) {
            var idx = seg * heatBins.buckets + bi;
            if (heatBins.cnt[idx]) {
              sum += heatBins.acc[idx];
              cnt += heatBins.cnt[idx];
              peakVal = Math.max(peakVal, heatBins.peak[idx]);
            }
          }
          var load = heatMode === 'peak' ? peakVal : (cnt ? sum / cnt : 0);
          var ratio = cnt ? load / Math.max(1, refCapacity) : 0;
          html += '<td' + (cnt ? ' style="background:' + congestionColor(ratio) + '" title="' +
            (heatMode === 'peak' ? '峰值 ' : '均值 ') + Math.round(load) + ' 人 / ' + congestionBand(ratio) + '"' : '') + '>' +
            (cnt ? Math.round(load) : '') + '</td>';
        }
        html += '</tr>';
      }
      html += '</tbody></table>';
      table.innerHTML = html;
      el.appendChild(table);
    }
    function removeNetTable() {
      var old = U.$('.net-string-table', el);
      if (old) old.remove();
    }

    function updateHotspot() {
      var hot = null;
      for (var seg = 0; seg < heatBins.segCount; seg++) {
        for (var bi = 0; bi < heatBins.buckets; bi++) {
          var idx = seg * heatBins.buckets + bi;
          if (!heatBins.cnt[idx]) continue;
          var load = heatMode === 'peak' ? heatBins.peak[idx] : heatBins.acc[idx] / heatBins.cnt[idx];
          var ratio = load / Math.max(1, refCapacity);
          if (!hot || ratio > hot.ratio) hot = { seg: seg, bi: bi, ratio: ratio };
        }
      }
      var chip = controls.querySelector('.net-hotspot');
      if (!chip) return;
      if (!hot) {
        chip.textContent = '无拥挤样本';
        chip.removeAttribute('data-hot-t');
        return;
      }
      chip.textContent = '最挤 ' + String(hot.seg + 1).padStart(2, '0') + '→' + String(hot.seg + 2).padStart(2, '0') +
        ' · ' + U.clock(hot.bi * heatBins.bucket).slice(0, 5) + ' · ' + Math.round(hot.ratio * 100) + '% ' + congestionBand(hot.ratio);
      chip.setAttribute('data-hot-t', String(Math.round(hot.bi * heatBins.bucket + heatBins.bucket / 2)));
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

      if (showHeat && heatBins.buckets) {
        var bucketW = (heatBins.bucket / S.maxT) * (W - g.l - g.r);
        for (var seg = 0; seg < heatBins.segCount; seg++) {
          var y0 = Y(seg + 1), y1 = Y(seg + 2);
          var top = Math.min(y0, y1), bottom = Math.max(y0, y1);
          var cellH = Math.max(1, (bottom - top) - 2);
          for (var bi = 0; bi < heatBins.buckets; bi++) {
            var idx = seg * heatBins.buckets + bi;
            var count = heatBins.cnt[idx];
            if (!count) continue;
            var load = heatMode === 'peak' ? heatBins.peak[idx] : heatBins.acc[idx] / count;
            var ratio = load / Math.max(1, refCapacity);
            ctx.fillStyle = congestionColor(ratio);
            ctx.fillRect(X(bi * heatBins.bucket), top + 1, Math.max(1, bucketW), cellH);
          }
        }
      }

      if (S.reviewWindow) {
        var rx0 = X(U.clamp(S.reviewWindow.from, 0, S.maxT));
        var rx1 = X(U.clamp(S.reviewWindow.to, 0, S.maxT));
        ctx.fillStyle = 'rgba(83,215,242,.055)';
        ctx.fillRect(Math.min(rx0, rx1), g.t, Math.abs(rx1 - rx0), H - g.t - g.b);
        ctx.strokeStyle = 'rgba(83,215,242,.26)';
        ctx.setLineDash([3, 4]);
        ctx.beginPath(); ctx.moveTo(rx0, g.t); ctx.lineTo(rx0, H - g.b); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(rx1, g.t); ctx.lineTo(rx1, H - g.b); ctx.stroke();
        ctx.setLineDash([]);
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

      if (showDev && !zeroDev) {
        devPoints.forEach(function (p) {
          ctx.fillStyle = devColor(p.d);
          ctx.globalAlpha = Math.abs(p.d) === 0 ? .25 : .72;
          ctx.beginPath(); ctx.arc(X(p.t), Y(p.station), 1.15, 0, Math.PI * 2); ctx.fill();
        });
        ctx.globalAlpha = 1;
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
      ctx.fillText(allTrains.length + ' RUNS · 当前 ' + activeCount + ' 列在跑 · ' +
        (showHeat ? '热力 ' + refCapacity + ' 人 · ' : '') +
        (showDev ? '偏差已叠加' : ''), g.l, g.t - 5);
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
      if (!best && showHeat && heatBins.buckets) {
        var g = geo();
        var tHeat = U.clamp((mx - g.l) / Math.max(1, W - g.l - g.r) * S.maxT, 0, S.maxT);
        var bi = U.clamp(Math.floor(tHeat / heatBins.bucket), 0, heatBins.buckets - 1);
        var stFloat = 1 + ((my - g.t) / Math.max(1, H - g.t - g.b)) * (n - 1);
        var seg = U.clamp(Math.floor(stFloat) - 1, 0, heatBins.segCount - 1);
        var hidx = seg * heatBins.buckets + bi;
        if (heatBins.cnt[hidx]) {
          var avg = heatBins.acc[hidx] / heatBins.cnt[hidx];
          var peak = heatBins.peak[hidx];
          var chosen = heatMode === 'peak' ? peak : avg;
          var ratio = chosen / Math.max(1, refCapacity);
          OR.tip('<b>区间 ' + (seg + 1) + '→' + (seg + 2) + '</b> · ' + U.clock(bi * heatBins.bucket).slice(0, 5) +
            '<br/>峰值载客 ' + Math.round(peak) + ' / ' + refCapacity +
            '<br/>均值载客 ' + Math.round(avg) +
            '<br/>拥挤度 ' + (ratio * 100).toFixed(0) + '% · ' + congestionBand(ratio) +
        '<br/>样本列车 ' + heatBins.cnt[hidx] + ' 列 · 统计：' + (heatMode === 'peak' ? '峰值' : '均值'), mx, my - 12);
          hover = null;
          api.cv.style.cursor = 'crosshair';
          return;
        }
      }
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
    api.cv.addEventListener('click', function () {
      if (hover >= 0 && OR.StationAnim) OR.StationAnim.open(hover + 1);
    });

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
    if (!n) { el.innerHTML = '<div class="empty"><b>暂无 OD 矩阵</b><span>载入需求数据后显示弧流</span></div>'; return { destroy: function () {} }; }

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
  CH.platformFacilityInfo = function (traceOrMap) {
    var map = (traceOrMap && traceOrMap.map) || traceOrMap || {};
    var raw = map.facilities || map.props || map.obstacles || [];
    var real = Array.isArray(raw) && raw.length > 0;
    var srcRaw = map.facilitySource || map.facilitiesSource || map.facilityOrigin || map.propsSource || map.facilityLabel || '';
    var source = real ? (String(srcRaw || '').trim() || '后端设施') : '示意几何';
    return {
      real: real,
      count: real ? raw.length : 0,
      source: source,
      items: real ? raw.map(function (f, i) {
        return Object.assign({ id: (f && (f.id || f.name)) || ('fac-' + (i + 1)) }, f || {});
      }) : []
    };
  };

  CH.platform = function (el, opts) {
    opts = opts || {};
    var api = setupCanvas(el);
    var ctx = api.ctx, W = 1, H = 1;
    var trace = null, hover = null, selected = null, hoverFacility = null;
    var map = null;
    var destroyed = false;
    var scale = 1, ox = 0, oy = 0;
    var trainAlpha = 0;
    var sideCache = {};
    var fixtureCache = null;
    var fixtureCanvas = null;
    var fixtureDirty = true;
    var lastScale = 0, lastOx = 0, lastOy = 0;
    var layerMode = opts.layer || 'passenger';
    var empty = document.createElement('div');
    empty.className = 'empty';
    empty.innerHTML = '<b>轨迹加载中…</b><span>正在还原逐乘客坐标</span>';
    el.appendChild(empty);

    function setTrace(tr) {
      if (destroyed) return;
      trace = tr; map = tr.map || {};
      sideCache = {};
      fixtureCache = null;
      if (empty.parentNode) empty.remove();
      draw(performance.now());
    }
    OR.loadTrace(opts.station).then(setTrace).catch(function (e) {
      empty.innerHTML = '<b>该站没有轨迹</b><span>' + U.esc(e.message) + '</span>';
    });

    function layoutOverride() {
      var raw = opts.layoutType || (S.platTypeOverride || '');
      if (!raw && window.URLSearchParams) {
        try {
          raw = new URLSearchParams(window.location.search).get('ptype') || '';
          if (!raw) raw = new URLSearchParams(window.location.hash.split('?')[1] || '').get('ptype') || '';
        } catch (e) {}
      }
      return String(raw || '').toLowerCase();
    }
    function layoutInfo() {
      var raw = String((map && (map.stationType || map.platformType || map.type)) || layoutOverride() || '').toLowerCase();
      var override = /岛|island|side|侧|mixed|混合|side-island/.test(raw);
      var type = /混合|mixed|side-island/.test(raw) ? 'mixed' :
        (/侧|side/.test(raw) ? 'side' : 'island');
      return {
        type: type,
        override: override,
        label: type === 'mixed' ? '岛侧混合式' : (type === 'side' ? '侧式' : '岛式'),
        unknown: !raw
      };
    }
    function platformBands() {
      var L = (map && map.length) || 4500;
      var Wd = (map && map.width) || 1200;
      var type = layoutInfo().type;
      if (type === 'side') {
        return [
          { x0: 0, x1: L, y0: 0, y1: 360, side: 0 },
          { x0: 0, x1: L, y0: Wd - 360, y1: Wd, side: 1 }
        ];
      }
      if (type === 'mixed') {
        return [
          { x0: 0, x1: L * .54, y0: Wd * .08, y1: Wd * .92, side: 2 },
          { x0: L * .54, x1: L, y0: 0, y1: Wd * .3, side: 0 },
          { x0: L * .54, x1: L, y0: Wd * .7, y1: Wd, side: 1 }
        ];
      }
      return [{ x0: 0, x1: L, y0: Wd * .08, y1: Wd * .92, side: 2 }];
    }
    function trackBands() {
      var L = (map && map.length) || 4500;
      var Wd = (map && map.width) || 1200;
      var type = layoutInfo().type;
      if (type === 'side') {
        return [{ x0: 0, x1: L, y0: Wd * .3, y1: Wd * .7 }];
      }
      return [
        { x0: 0, x1: L, y0: 0, y1: Wd * .08 },
        { x0: 0, x1: L, y0: Wd * .92, y1: Wd }
      ];
    }
    function sideBand(side) {
      var bands = platformBands();
      if (!bands.length) return { y0: 150, y1: 470 };
      if (bands.length === 1) {
        return side === 0 ? { y0: 150, y1: 470 } : { y0: 730, y1: 1050 };
      }
      if (layoutInfo().type === 'mixed') {
        return side === 0 ? bands[1] : bands[2];
      }
      return side === 0 ? bands[0] : bands[1];
    }
    function mapDepth(depth, side) {
      if (layoutInfo().type === 'island') return depth;
      var band = sideBand(side);
      var local = U.clamp((depth - 100) / 1000, 0, 1);
      return band.y0 + 38 + local * Math.max(24, (band.y1 - band.y0) - 76);
    }

    function layout() {
      W = api.w; H = api.h;
      var mw = (map && map.length) || 4500, mh = (map && map.width) || 1200;
      scale = Math.min((W - 18) / mw, (H - 24) / mh);
      ox = (W - mw * scale) / 2; oy = (H - mh * scale) / 2 + 2;
      if (scale !== lastScale || ox !== lastOx || oy !== lastOy) {
        lastScale = scale; lastOx = ox; lastOy = oy;
        fixtureDirty = true;
      }
    }
    function sx(cm) { return ox + cm * scale; }
    function sy(cm) { return oy + cm * scale; }

    function doorCenters() {
      return (map && map.doorCentersY) || [500, 1000, 1500, 2000, 2500, 3000, 3500, 4000];
    }

    function facilityReality() {
      return CH.platformFacilityInfo(trace);
    }

    function fixtures() {
      if (fixtureCache) return fixtureCache;
      var raw = (map && (map.facilities || map.props || map.obstacles)) || [];
      if (raw && raw.length) {
        var srcLabel = facilityReality().source;
        fixtureCache = raw.map(function (f, fi) {
          var kind = String(f.kind || f.type || 'column').toLowerCase();
          return {
            id: f.id || f.name || ('fac-' + String(fi + 1).padStart(2, '0')),
            kind: kind,
            x: +(f.x != null ? f.x : (f.cx || 0)),
            y: +(f.y != null ? f.y : (f.cy || 0)),
            x1: f.x1 != null ? +f.x1 : null,
            y1: f.y1 != null ? +f.y1 : null,
            w: +(f.w || f.width || 0),
            h: +(f.h || f.height || 0),
            synthetic: false,
            real: true,
            source: srcLabel
          };
        });
        return fixtureCache;
      }
      var info = layoutInfo();
      var out = [];
      if (info.type === 'side') {
        [130, 990].forEach(function (y) {
          [1050, 2250, 3450].forEach(function (x) {
            out.push({ id: 'syn-col-' + x + '-' + y, kind: 'column', x: x, y: y, synthetic: true, real: false, source: '示意几何' });
          });
          out.push({ id: 'syn-esc-' + y, kind: 'escalator', x: 4120, y: y, w: 250, h: 150, synthetic: true, real: false, source: '示意几何' });
        });
      } else if (info.type === 'mixed') {
        [1100, 2250, 3300].forEach(function (x) {
          out.push({ id: 'syn-col-' + x, kind: 'column', x: x, y: 540, synthetic: true, real: false, source: '示意几何' });
        });
        out.push({ id: 'syn-esc-top', kind: 'escalator', x: 3880, y: 150, w: 260, h: 150, synthetic: true, real: false, source: '示意几何' });
        out.push({ id: 'syn-esc-bottom', kind: 'escalator', x: 3880, y: 910, w: 260, h: 150, synthetic: true, real: false, source: '示意几何' });
      } else {
        [1050, 2250, 3450].forEach(function (x) {
          out.push({ id: 'syn-col-' + x, kind: 'column', x: x, y: 540, synthetic: true, real: false, source: '示意几何' });
        });
        out.push({ id: 'syn-esc-left', kind: 'escalator', x: 160, y: 510, w: 260, h: 180, synthetic: true, real: false, source: '示意几何' });
        out.push({ id: 'syn-esc-right', kind: 'escalator', x: 4080, y: 510, w: 260, h: 180, synthetic: true, real: false, source: '示意几何' });
      }
      fixtureCache = out;
      return fixtureCache;
    }

    function avoidFixtures(q) {
      var x = q.length, y = q.depth;
      fixtures().forEach(function (f) {
        if (f.kind === 'escalator' || f.kind === 'stairs') {
          var halfW = (f.w || 260) / 2 + 34;
          var halfH = (f.h || 150) / 2 + 34;
          if (Math.abs(x - f.x) < halfW && Math.abs(y - f.y) < halfH) {
            var dx = x - f.x, dy = y - f.y;
            if (Math.abs(dx) > Math.abs(dy)) x = f.x + (dx >= 0 ? halfW : -halfW);
            else y = f.y + (dy >= 0 ? halfH : -halfH);
          }
        } else {
          var dx2 = x - f.x, dy2 = y - f.y;
          var min = 76;
          var d = Math.sqrt(dx2 * dx2 + dy2 * dy2);
          if (d < min) {
            var ux = d > .01 ? dx2 / d : 1, uy = d > .01 ? dy2 / d : 0;
            x = f.x + ux * min;
            y = f.y + uy * min;
          }
        }
      });
      q.length = x;
      q.depth = y;
      return q;
    }

    function maybeAvoid(q) {
      return facilityReality().real ? q : avoidFixtures(q);
    }

    function facilityAt(px, py) {
      var list = fixtures();
      for (var i = 0; i < list.length; i++) {
        var f = list[i];
        var fx = sx(f.x), fy = sy(f.y);
        if (f.kind === 'escalator' || f.kind === 'stairs') {
          var w = Math.max(12, (f.w || 260) * scale) + 10;
          var h = Math.max(10, (f.h || 150) * scale) + 10;
          if (Math.abs(px - fx) <= w / 2 && Math.abs(py - fy) <= h / 2) return f;
        } else {
          var r = Math.max(8, 82 * scale);
          if (Math.hypot(px - fx, py - fy) <= r) return f;
        }
      }
      return null;
    }

    function drawFacilityHighlight() {
      if (!hoverFacility) return;
      var f = hoverFacility;
      var x = sx(f.x), y = sy(f.y);
      ctx.save();
      ctx.strokeStyle = f.real ? 'rgba(92,225,255,.9)' : 'rgba(245,182,95,.9)';
      ctx.fillStyle = f.real ? 'rgba(92,225,255,.08)' : 'rgba(245,182,95,.08)';
      ctx.lineWidth = 1.2;
      ctx.setLineDash([3, 3]);
      if (f.kind === 'escalator' || f.kind === 'stairs') {
        var w = Math.max(12, (f.w || 260) * scale) + 8;
        var h = Math.max(10, (f.h || 150) * scale) + 8;
        roundRect(ctx, x - w / 2, y - h / 2, w, h, 4);
        ctx.fill(); ctx.stroke();
      } else {
        var r = Math.max(8, 82 * scale);
        ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      }
      ctx.restore();
    }

    function drawFixtures(c) {
      var list = fixtures();
      list.forEach(function (f) {
        var x = sx(f.x), y = sy(f.y);
        if (f.kind === 'escalator' || f.kind === 'stairs') {
          var w = (f.w || 260) * scale, h = (f.h || 150) * scale;
          c.save();
          c.fillStyle = 'rgba(154,142,255,.045)';
          c.strokeStyle = 'rgba(154,142,255,.24)';
          c.lineWidth = .9;
          roundRect(c, x - w / 2, y - h / 2, w, h, 4);
          c.fill(); c.stroke();
          c.strokeStyle = 'rgba(201,195,255,.2)';
          for (var i = 1; i < 5; i++) {
            var yy = y - h / 2 + h * i / 5;
            c.beginPath(); c.moveTo(x - w * .42, yy); c.lineTo(x + w * .42, yy); c.stroke();
          }
          c.fillStyle = 'rgba(201,195,255,.62)';
          c.font = font(6.5, 500);
          c.textAlign = 'center';
          c.fillText(f.kind === 'stairs' ? '楼梯' : '扶梯', x, y + 2.5);
          c.restore();
        } else {
          var r = Math.max(2.2, 75 * scale);
          c.save();
          c.fillStyle = 'rgba(188,205,218,.08)';
          c.strokeStyle = 'rgba(188,205,218,.28)';
          c.lineWidth = .8;
          c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); c.fill(); c.stroke();
          c.fillStyle = 'rgba(139,165,181,.38)';
          c.beginPath(); c.arc(x, y, Math.max(1.2, r * .34), 0, Math.PI * 2); c.fill();
          c.restore();
        }
      });
    }

    function drawFixtureLayer() {
      if (!fixtureCanvas) fixtureCanvas = document.createElement('canvas');
      fixtureCanvas.width = api.cv.width;
      fixtureCanvas.height = api.cv.height;
      var c = fixtureCanvas.getContext('2d');
      c.setTransform(api.dpr, 0, 0, api.dpr, 0, 0);
      drawFixtures(c);
      fixtureDirty = false;
    }

    function drawDensityLayer(t) {
      if (layerMode === 'passenger') return;
      var L = (map && map.length) || 4500, Wd = (map && map.width) || 1200;
      var cols = 20, rows = 6;
      var x0 = sx(0), x1 = sx(L), y0 = sy(0), y1 = sy(Wd);
      var cells = [];
      for (var i = 0; i < cols * rows; i++) cells[i] = 0;
      var visibleCount = 0;
      trace.passengers.forEach(function (p) {
        if (t < p.t0 || t > (p.t1 || p.t0)) return;
        var st = OR.traceStatus(p, t);
        if (!st) return;
        visibleCount++;
        var q = pointFor(p, t, st);
        var gx = Math.floor((sx(q.length) - x0) / Math.max(1, x1 - x0) * cols);
        var gy = Math.floor((sy(q.depth) - y0) / Math.max(1, y1 - y0) * rows);
        if (gx < 0 || gx >= cols || gy < 0 || gy >= rows) return;
        cells[gy * cols + gx]++;
      });
      var max = Math.max.apply(null, cells) || 1;
      var cw = (x1 - x0) / cols, ch = (y1 - y0) / rows;
      ctx.save();
      ctx.globalCompositeOperation = 'screen';
      cells.forEach(function (value, index) {
        if (!value) return;
        var gx = index % cols, gy = Math.floor(index / cols);
        var ratio = value / max;
        ctx.fillStyle = U.heat(value, max);
        ctx.globalAlpha = .1 + ratio * .24;
        ctx.fillRect(x0 + gx * cw, y0 + gy * ch, Math.max(1, cw - 1), Math.max(1, ch - 1));
        if (layerMode === 'diagnosis' && visibleCount >= 12 && ratio > .64) {
          ctx.globalAlpha = .62;
          ctx.strokeStyle = ratio > .84 ? '#ff7185' : '#f5b65f';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.arc(x0 + (gx + .5) * cw, y0 + (gy + .5) * ch, Math.max(2, Math.min(cw, ch) * .25), 0, Math.PI * 2);
          ctx.stroke();
        }
      });
      ctx.restore();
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
      var band = sideBand(side);
      var upper = Math.min(band.y0, band.y1);
      var lower = Math.max(band.y0, band.y1);
      var span = Math.max(30, lower - upper - 56);
      var depth = state === 3 ?
        upper + 30 + (row / 2) * span :
        upper + 44 + (row / 2) * span;
      return {
        depth: depth,
        length: nearestDoorLength(p, p.t1 || p.t0) + spread,
        synthetic: true
      };
    }

    function pointFor(p, t, state) {
      var xy = OR.traceXY(p, Math.min(t, p.t1 || t), trace.start);
      if (state === 2 || state === 3) return maybeAvoid(waitingPlace(p, state));
      if (state === 4) {
        var start = stateStart(p, 4, t);
        var finish = p.t1 || start + 10;
        var duration = U.clamp(finish - start, 1.5, 12);
        var k = U.clamp((t - start) / duration, 0, 1);
        k = k * k * (3 - 2 * k);
        var from = waitingPlace(p, 3);
        var side = passengerSide(p);
        var to = {
          depth: layoutInfo().type === 'side' ?
            (side === 0 ? platformBands()[1].y0 : platformBands()[0].y1) :
            (side === 0 ? 108 : 1092),
          length: nearestDoorLength(p, t)
        };
        var curve = Math.sin(k * Math.PI) * ((p.id % 2) ? 18 : -18);
        return maybeAvoid({
          depth: from.depth + (to.depth - from.depth) * k,
          length: from.length + (to.length - from.length) * k + curve,
          synthetic: true,
          boarding: true,
          progress: k
        });
      }
      return maybeAvoid({ depth: mapDepth(xy[0], passengerSide(p)), length: xy[1], synthetic: false });
    }

    function draw() {
      W = api.w; H = api.h; layout();
      ctx.clearRect(0, 0, W, H);
      if (!trace) return;
      var tRaw = S.t;
      var domainState = tRaw < trace.start ? 'before' : (tRaw > trace.end ? 'after' : 'inside');
      var t = domainState === 'before' ? trace.start : (domainState === 'after' ? trace.end : tRaw);
      var mg = map || {};
      var L = mg.length || 4500, Wd = mg.width || 1200;
      var bands = platformBands(), tracks = trackBands();
      // 轨道带先画，站台主体后画，避免侧式站台被轨道覆盖。
      ctx.fillStyle = 'rgba(255,255,255,.028)';
      tracks.forEach(function (tb, ti) {
        var ty = sy(tb.y0), th = Math.max(2, sy(tb.y1) - ty);
        ctx.fillRect(sx(tb.x0), ty, sx(tb.x1) - sx(tb.x0), th);
        ctx.strokeStyle = 'rgba(255,255,255,.045)';
        ctx.lineWidth = .8;
        for (var cm = 0; cm <= L; cm += 120) {
          ctx.beginPath(); ctx.moveTo(sx(cm), ty + 4); ctx.lineTo(sx(cm), ty + th - 4); ctx.stroke();
        }
        ctx.fillStyle = 'rgba(120,133,156,.66)';
        ctx.font = font(7.2);
        ctx.textAlign = 'left';
        ctx.fillText(layoutInfo().type === 'side' ? '上下行轨道' : (ti ? '下行轨道' : '上行轨道'),
          sx(4) + 5, ty + th / 2 + 3);
        ctx.fillStyle = 'rgba(255,255,255,.028)';
      });

      // 站台主体：岛式、侧式、岛侧混合式共用同一套绘制入口。
      bands.forEach(function (band, bi) {
        var x = sx(band.x0), y = sy(Math.min(band.y0, band.y1));
        var w = Math.max(2, sx(band.x1) - sx(band.x0));
        var h = Math.max(2, sy(Math.max(band.y0, band.y1)) - y);
        var grd = ctx.createLinearGradient(0, y, 0, y + h);
        grd.addColorStop(0, 'rgba(92,225,255,.07)');
        grd.addColorStop(.52, 'rgba(92,225,255,.035)');
        grd.addColorStop(1, 'rgba(92,225,255,.012)');
        ctx.fillStyle = grd;
        roundRect(ctx, x, y, w, h, 7); ctx.fill();
        ctx.strokeStyle = 'rgba(92,225,255,.18)'; ctx.lineWidth = 1; ctx.stroke();
        // 站台铺装线，帮助识别站台长度方向。
        ctx.strokeStyle = 'rgba(83,216,245,.075)';
        for (var gx = band.x0 + 180; gx < band.x1; gx += 360) {
          ctx.beginPath(); ctx.moveTo(sx(gx), y + 6); ctx.lineTo(sx(gx), y + h - 6); ctx.stroke();
        }
      });
      ctx.fillStyle = 'rgba(120,133,156,.58)'; ctx.font = font(7); ctx.textAlign = 'right';
      ctx.fillText(L / 100 + ' m × ' + Wd / 100 + ' m', sx(L) - 5, sy(Wd) + 11);

      var doors = doorCenters();
      var waitTop = 0, waitBottom = 0;
      trace.passengers.forEach(function (p) {
        if (t < p.t0 || t > (p.t1 || p.t0)) return;
        var st = OR.traceStatus(p, t);
        if (st !== 2 && st !== 3) return;
        if (passengerSide(p) === 0) waitTop++; else waitBottom++;
      });

      // 候车区（虚线带）
      var topBand = sideBand(0), bottomBand = sideBand(1);
      var waitX0 = 220, waitX1 = Math.max(2400, L - 220);
      var topY0 = Math.min(topBand.y0, topBand.y1) + 18;
      var topY1 = Math.max(topBand.y0, topBand.y1) - 18;
      var bottomY0 = Math.min(bottomBand.y0, bottomBand.y1) + 18;
      var bottomY1 = Math.max(bottomBand.y0, bottomBand.y1) - 18;
      ctx.save();
      ctx.setLineDash([5, 7]);
      ctx.strokeStyle = 'rgba(242,177,92,.16)';
      ctx.lineWidth = 1;
      roundRect(ctx, sx(waitX0), sy(topY0), sx(waitX1) - sx(waitX0), sy(topY1) - sy(topY0), 8); ctx.stroke();
      roundRect(ctx, sx(waitX0), sy(bottomY0), sx(waitX1) - sx(waitX0), sy(bottomY1) - sy(bottomY0), 8); ctx.stroke();
      var topFill = ctx.createLinearGradient(0, sy(topY0), 0, sy(topY1));
      topFill.addColorStop(0, 'rgba(242,177,92,' + (0.028 + Math.min(10, waitTop) * 0.003) + ')');
      topFill.addColorStop(1, 'rgba(242,177,92,.018)');
      ctx.fillStyle = topFill;
      roundRect(ctx, sx(waitX0), sy(topY0), sx(waitX1) - sx(waitX0), sy(topY1) - sy(topY0), 8); ctx.fill();
      var bottomFill = ctx.createLinearGradient(0, sy(bottomY0), 0, sy(bottomY1));
      bottomFill.addColorStop(0, 'rgba(242,177,92,.018)');
      bottomFill.addColorStop(1, 'rgba(242,177,92,' + (0.028 + Math.min(10, waitBottom) * 0.003) + ')');
      ctx.fillStyle = bottomFill;
      roundRect(ctx, sx(waitX0), sy(bottomY0), sx(waitX1) - sx(waitX0), sy(bottomY1) - sy(bottomY0), 8); ctx.fill();
      ctx.restore();
      ctx.fillStyle = 'rgba(146,158,177,.65)'; ctx.font = font(7); ctx.textAlign = 'left';
      ctx.fillText('候车区 A', sx(waitX0 + 18), sy(topY0 + 24));
      ctx.fillText('候车区 B', sx(waitX0 + 18), sy(bottomY0 + 24));
      ctx.fillStyle = 'rgba(242,177,92,.82)'; ctx.font = font(7, 500);
      ctx.fillText('候车 ' + waitTop, sx(waitX0 + 75), sy(topY0 + 24));
      ctx.fillText('候车 ' + waitBottom, sx(waitX0 + 75), sy(bottomY0 + 24));
      if (fixtureDirty) drawFixtureLayer();
      ctx.drawImage(fixtureCanvas, 0, 0, W, H);
      drawFacilityHighlight();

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
      var track = trackBands()[0];
      var isSideLayout = layoutInfo().type === 'side';
      if (trainAlpha > 0.015) {
        ctx.save();
        ctx.globalAlpha = trainAlpha;
        [0, 1].forEach(function (side) {
          if (!(side ? ds.right : ds.left)) return;
          var py, phTrain;
          if (isSideLayout) {
            py = side ? sy(track.y1 - 125) : sy(track.y0 + 45);
            phTrain = sy(track.y1) - sy(track.y1 - 125) - 12;
          } else {
            py = side ? sy(Wd - 88) : sy(8);
            phTrain = side ? sy(Wd - 10) - py : sy(92) - py;
          }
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
      var doorTopY = isSideLayout ? sy(track.y0 + 8) : sy(96);
      var doorBottomY = isSideLayout ? sy(track.y1 - 8) : sy(1098);
      var doorTopLabelY = isSideLayout ? sy(track.y0 - 8) : sy(116);
      var doorBottomLabelY = isSideLayout ? sy(track.y1 + 16) : sy(1084);
      doors.forEach(function (cy, k) {
        var cx = sx(cy);
        var openTop = ds.left > 0, openBottom = ds.right > 0;
        ctx.fillStyle = openTop ? 'rgba(61,220,151,.85)' : 'rgba(255,255,255,.18)';
        ctx.fillRect(cx - dw / 2, doorTopY, Math.max(2, dw), Math.max(2, 5 * scale));
        ctx.fillStyle = openBottom ? 'rgba(61,220,151,.85)' : 'rgba(255,255,255,.15)';
        ctx.fillRect(cx - dw / 2, doorBottomY, Math.max(2, dw), Math.max(2, 5 * scale));
        ctx.fillStyle = 'rgba(120,133,156,.75)'; ctx.font = font(7); ctx.textAlign = 'center';
        ctx.fillText((k + 1), cx, doorTopLabelY);
        ctx.fillText((k + 1), cx, doorBottomLabelY);
      });
      drawDensityLayer(t);

      // 乘客
      var drawn = 0;
      var hovered = null;
      var reducedMotion = U.reduced();
      var pulse = reducedMotion ? 0 : .5 + .5 * Math.sin(performance.now() / 260);
      var now = performance.now();
      trace.passengers.forEach(function (p) {
        if (t < p.t0 - 1 || t > (p.t1 || p.t0) + 1) return;
        var st = OR.traceStatus(p, t);
        var pt = pointFor(p, t, st);
        var px = sx(pt.length), py = sy(pt.depth);
        if (px < -10 || px > W + 10 || py < -10 || py > H + 10) return;
        var col = OR.statusColor[st] || '#5b6479';
        var isSel = selected === p.id;
        var bob = (!reducedMotion && (st === 2 || st === 3)) ? Math.sin(now / 780 + p.id) * .35 : 0;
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
        ctx.globalAlpha = isSel ? 1 : (layerMode === 'passenger' ? .86 : .34);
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

      if (domainState !== 'inside') {
        ctx.save();
        ctx.fillStyle = 'rgba(4,10,16,.58)';
        ctx.fillRect(0, 0, W, H);
        ctx.textAlign = 'center';
        ctx.fillStyle = 'rgba(238,246,251,.9)';
        ctx.font = font(10, 500);
        ctx.fillText(domainState === 'before' ? '全局时刻早于轨迹窗口' : '全局时刻已越过轨迹终点', W / 2, H / 2 - 8);
        ctx.fillStyle = 'rgba(154,175,189,.75)';
        ctx.font = font(7.5);
        ctx.fillText('保留全局时间，画面不夹取到轨迹起止', W / 2, H / 2 + 8);
        ctx.restore();
      }

    }

    api.cv.addEventListener('mousemove', function (e) {
      if (!trace) return;
      var r = api.cv.getBoundingClientRect();
      var mx = e.clientX - r.left, my = e.clientY - r.top;
      var best = null, bd = 7;
      hoverFacility = null;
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
      } else {
        var hitFac = facilityAt(mx, my);
        if (hitFac) {
          hoverFacility = hitFac;
          var kindNames = { column: '立柱', escalator: '扶梯', stairs: '楼梯', stair: '楼梯', wall: '墙段', gate: '闸机', bench: '座椅', barrier: '护栏' };
          var klabel = kindNames[String(hitFac.kind || '').toLowerCase()] || hitFac.kind || '设施';
          OR.tip('<b>' + klabel + ' · ' + U.esc(hitFac.id || '') + '</b><br/>' + U.esc(hitFac.source || (hitFac.real ? '后端设施' : '示意几何')) +
            '<br/>坐标 x ' + Math.round(hitFac.x) + ' · y ' + Math.round(hitFac.y) + ' cm', mx, my - 10);
          api.cv.style.cursor = 'pointer';
        } else { OR.tipHide(); api.cv.style.cursor = 'default'; }
      }
    });
    api.cv.addEventListener('mouseleave', function () { hover = null; hoverFacility = null; OR.tipHide(); api.cv.style.cursor = 'default'; });
    api.cv.addEventListener('click', function () {
      if (hoverFacility && !hover) {
        var f = hoverFacility;
        OR.inspect && OR.inspect('facility', {
          id: f.id, kind: f.kind, x: f.x, y: f.y, w: f.w, h: f.h,
          synthetic: !!f.synthetic, real: !f.synthetic, source: f.source
        });
        return;
      }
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
      setLayer: function (mode) {
        layerMode = mode || 'passenger';
        draw(performance.now());
      },
      destroy: function () { destroyed = true; },
      trace: function () { return trace; },
      facilityInfo: function () { return facilityReality(); },
      facilities: function () {
        return fixtures().map(function (f) {
          return { id: f.id, kind: f.kind, x: f.x, y: f.y, w: f.w, h: f.h, synthetic: !!f.synthetic, real: !f.synthetic, source: f.source };
        });
      },
      fixtureAvoidance: function () { return !facilityReality().real; }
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
