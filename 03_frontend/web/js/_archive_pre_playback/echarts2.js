/* ============================================================================
   echarts2.js —— ECharts 图表层（与 chart.js 的 d3 手绘图并存）
   ----------------------------------------------------------------------------
   【为什么要引进 ECharts】
     原工作台的图全是 chart.js + rsd3.js 手绘 SVG：折线/柱/热力够用，
     但"热力矩阵、晚点甘特、流向河流、气泡矩阵、时间刷选"这类图手写成本高、
     观感也上不去（导师 10-18 沟通原话："界面得再好看一点，要有点视觉冲击感和整体感"；
     并要求参考现成可视化库的示例挑选效果）。
     于是：**结构性大图交给 ECharts，需要逐帧重绘的站台社会力画布仍然用 d3/SVG**。
     两套并存，互不干扰：
       · chart.js / rsd3.js  →  SVG，适合每帧刷新的站台回放与轻量小图；
       · echarts2.js         →  canvas，适合几百上千点的矩阵/甘特/河流，自带缩放与提示。

   【本文件的定位】
     只做三件事，不含任何业务数据：
       ① 统一主题与配色（与 railsys.css 的设计令牌同源，避免两套色板漂移）；
       ② 生命周期管理：init / setOption / resize / dispose，按容器元素复用实例；
       ③ 常用图型的 option 构造器（全是纯函数，返回 ECharts option 对象）。

   【使用约定（视图侧）】
       var el = document.getElementById('xxx');
       RSChart2.mount(el, RSChart2.optHeat({ rows: [...] }));   // 自动 init + 自适应尺寸
     视图不需要保存实例：RSChart2 按 DOM 元素维护实例表，重复 mount 同一元素会原地更新。
     面板被隐藏（display:none）时 init 会得到 0 尺寸，因此 mount 内部做了
     "延迟重试 + ResizeObserver 双保险"，切回视图后由 main.js 的 resizeAll 再兜一次。

   【离线约束】
     echarts.min.js 放在 web/vendor/（与 d3.v7.min.js 同目录），不引 CDN。
     ECharts 缺失时本模块退化为"空状态提示"，不影响其余视图。
   ============================================================================ */
window.RSChart2 = (function () {

  /** 是否存在 ECharts（离线包缺失时整层降级） */
  var HAS = (typeof echarts !== 'undefined');

  /**
   * 统一主题令牌。颜色与 css/railsys.css 的 :root 变量一一对应，
   * 只允许在这里写色值，图表构造器里不再出现裸 "#xxxxxx"。
   */
  var T = {
    font: '"Segoe UI","Microsoft YaHei","PingFang SC",system-ui,sans-serif',
    ink: '#141b2d', ink2: '#4d586b', ink3: '#6f7a8d',
    line: '#e4e9f1', lineSoft: '#eef2f7', surface: '#ffffff', plotBg: '#ffffff',
    brand: '#2563eb', brand2: '#1d4ed8', brandSoft: '#eef4ff',
    teal: '#0ea5e9', ok: '#10b981', warn: '#f59e0b', bad: '#ef4444',
    violet: '#7c3aed', pink: '#db2777',
    // 有序色阶（4 档语义：畅通→较忙→拥挤→超饱和），与 chart.js 的 congestion 色板同源
    ramp: ['#10b981', '#84cc16', '#f59e0b', '#f97316', '#ef4444'],
    seq: ['#eff6ff', '#bfdbfe', '#93c5fd', '#60a5fa', '#3b82f6', '#2563eb', '#1e40af']
  };

  /**
   * 从 CSS 变量重新采样主题色。
   *
   * 【为什么要"采样"而不是写死两套】
   *   深色/浅色主题的令牌都定义在 CSS 里（theme-dark.css），图表层不该再维护第二份色表 ——
   *   两处一旦漂移，就会出现"卡片是深色、图表文字还是浅色"的错配。
   *   这里只在挂载/切主题时读一次 `getComputedStyle(document.body)`，开销可忽略。
   * @returns {void}
   */
  function refreshTheme() {
    var cs = null;
    try { cs = getComputedStyle(document.body); } catch (e) { return; }
    function v(name, fb) {
      var s = (cs.getPropertyValue(name) || '').trim();
      return s || fb;
    }
    T.ink = v('--ink', T.ink);
    T.ink2 = v('--ink-2', T.ink2);
    T.ink3 = v('--ink-3', T.ink3);
    T.line = v('--line', T.line);
    T.lineSoft = v('--line-2', T.lineSoft);
    T.surface = v('--surface', T.surface);
    T.plotBg = v('--plot-bg', '#ffffff');
    T.brand = v('--brand', T.brand);
    T.brand2 = v('--brand-2', T.brand2);
    T.ok = v('--ok', T.ok);
    T.warn = v('--warn', T.warn);
    T.bad = v('--bad', T.bad);
    // 深色下"渐变网格"需要更亮一点的浅色起点，否则热力图低值会糊成一块深色
    T.heatLow = (document.body.classList.contains('theme-dark')) ? '#111c33' : '#eef6ff';
  }
  refreshTheme();

  /** 实例表：DOM 元素 → ECharts 实例（按元素复用，视图无需关心销毁） */
  var POOL = [];

  /* ------------------------------------------------------------ 生命周期 */

  /**
   * 找一个空容器元素（ECharts 要求容器有确定宽高；0 尺寸时 init 会画出空白画布）。
   * @param {Element} el 容器
   * @returns {boolean} 是否可用
   */
  function usable(el) {
    return !!(el && el.getBoundingClientRect && el.getBoundingClientRect().width > 8);
  }

  /**
   * 在容器上挂载/更新一张图。
   * @param {Element} el 容器（必须由 CSS 给定高度，例如 .chart-box{height:280px}）
   * @param {Object} option ECharts option（由下面的 optXxx 构造）
   * @returns {Object|null} ECharts 实例；无 ECharts / 无容器时返回 null
   *
   * 行为：
   *   · 元素已有实例 → setOption(notMerge)，旧数据不会残留；
   *   · 元素不可见（宽 0） → 记入重试队列，等布局稳定后再 init（避免空白图）；
   *   · 每次 mount 都会绑定 ResizeObserver，容器尺寸变化自动 resize（不用视图关心）。
   */
  function mount(el, option) {
    if (!el) return null;
    if (!HAS) {
      el.innerHTML = '<div class="empty">图表组件未加载，请刷新页面重试</div>';
      return null;
    }
    if (!option) { el.innerHTML = '<div class="empty">暂无数据</div>'; return null; }

    var rec = null;
    for (var i = 0; i < POOL.length; i++) if (POOL[i].el === el) { rec = POOL[i]; break; }

    if (!usable(el)) {
      // 容器还没尺寸（所在面板 display:none / 尚未布局）：延迟重试，最多 6 次
      var tries = (el.__ecTries || 0);
      if (tries < 6) {
        el.__ecTries = tries + 1;
        setTimeout(function () { el.__ecTries = 0; mount(el, option); }, 120 + tries * 120);
      }
      return null;
    }
    el.__ecTries = 0;

    if (!rec) {
      var inst = echarts.init(el, null, { renderer: 'canvas' });
      rec = { el: el, inst: inst, ro: null };
      POOL.push(rec);
      // 容器尺寸变化（拖分隔条 / 切分组 / 显隐侧栏）统一自动适配
      if (typeof ResizeObserver !== 'undefined') {
        rec.ro = new ResizeObserver(function () { safeResize(rec); });
        rec.ro.observe(el);
      }
    }
    // 不合并：每次都是"这一帧的完整数据"，避免上一次的 series 残留
    try { rec.inst.setOption(option, { notMerge: true, lazyUpdate: false }); }
    catch (e) { console.error('[RSChart2] setOption 失败', e); }
    safeResize(rec);
    return rec.inst;
  }

  /** 安全 resize（隐藏容器 resize 会得到 0×0，跳过即可，不必报错） */
  function safeResize(rec) {
    if (!rec || !rec.inst) return;
    var r = rec.el.getBoundingClientRect();
    if (r.width < 8) return;
    try { rec.inst.resize(); } catch (e) { /* 已销毁等 */ }
  }

  /**
   * 批量适配全部图表（main.js 的 resizeAll / navigate 会调用）。
   * 顺手清理已经从 DOM 上摘掉的实例，避免长时间会话里实例表无限增长。
   * @returns {void}
   */
  function resizeAll() {
    for (var i = POOL.length - 1; i >= 0; i--) {
      var rec = POOL[i];
      if (!rec.el.isConnected) {
        try { rec.inst.dispose(); } catch (e) { }
        if (rec.ro) { try { rec.ro.disconnect(); } catch (e) { } }
        POOL.splice(i, 1);
        continue;
      }
      safeResize(rec);
    }
  }

  /** 销毁某容器下的所有图表（视图整段重建 innerHTML 前调用，避免内存泄漏） */
  function disposeIn(host) {
    if (!host) return;
    for (var i = POOL.length - 1; i >= 0; i--) {
      if (host.contains(POOL[i].el)) {
        try { POOL[i].inst.dispose(); } catch (e) { }
        if (POOL[i].ro) { try { POOL[i].ro.disconnect(); } catch (e) { } }
        POOL.splice(i, 1);
      }
    }
  }

  /* ------------------------------------------------------------ 通用 option */

  /**
   * 所有图共享的底：字体、提示框、无边框、白底。
   * @param {Object} [extra] 追加字段（会浅合并到顶层）
   * @returns {Object} option 片段
   */
  function base(extra) {
    var o = {
      backgroundColor: 'transparent',
      textStyle: { fontFamily: T.font, color: T.ink2, fontSize: 11.5 },
      animationDuration: 380,
      animationDurationUpdate: 260,
      tooltip: {
        // 用**实色**深底而不是半透明：环图/气泡图的 tooltip 会浮在浅色扇区上，
        // 半透明底在白底上会变浅、白字读不清（实测过一张"浅灰底 + 白字"的截图）。
        backgroundColor: '#101828', borderWidth: 0, opacity: 1,
        textStyle: { color: '#f8fafc', fontSize: 12 },
        padding: [7, 10], extraCssText: 'border-radius:8px;box-shadow:0 10px 24px rgba(13,22,40,.28)'
      }
    };
    if (extra) for (var k in extra) if (extra.hasOwnProperty(k)) o[k] = extra[k];
    return o;
  }

  /** 类目轴的统一外观（去轴线、淡网格） */
  function catAxis(data, opts) {
    opts = opts || {};
    return {
      type: 'category', data: data, boundaryGap: opts.gap !== false,
      axisLine: { lineStyle: { color: T.line } },
      axisTick: { show: false },
      axisLabel: { color: T.ink3, fontSize: 10.5, interval: opts.interval === undefined ? 'auto' : opts.interval, rotate: opts.rotate || 0 },
      splitLine: { show: !!opts.split, lineStyle: { color: T.lineSoft } }
    };
  }

  /** 数值轴的统一外观 */
  function valAxis(opts) {
    opts = opts || {};
    return {
      type: 'value', name: opts.name || '', nameTextStyle: { color: T.ink3, fontSize: 10.5, padding: [0, 0, 4, 0] },
      min: opts.min, max: opts.max,
      axisLine: { show: false }, axisTick: { show: false },
      axisLabel: { color: T.ink3, fontSize: 10.5, formatter: opts.fmt },
      splitLine: { show: opts.split !== false, lineStyle: { color: T.lineSoft, type: 'dashed' } }
    };
  }

  /** 时间轴（秒 → HH:MM:SS），用于所有"横轴是仿真时刻"的图 */
  function timeAxis(opts) {
    opts = opts || {};
    return Object.assign(catAxis(opts.data || [], { interval: opts.interval, rotate: opts.rotate }), {
      axisLabel: {
        color: T.ink3, fontSize: 10.5,
        formatter: function (v) {
          // 支持两种输入：数字秒 或 "hh:mm:ss" 字符串
          if (typeof v === 'number') return T.fmtHMS(v);
          return String(v);
        }
      }
    });
  }

  /** 秒 → HH:MM:SS（图表轴用；视图侧的 RSUtil.hms 是同一口径） */
  T.fmtHMS = function (s) {
    s = Math.max(0, Math.round(Number(s) || 0));
    var h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
    return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m + ':' + (sec < 10 ? '0' : '') + sec;
  };

  /* ------------------------------------------------------------ 图型构造器 */

  /**
   * 折线/面积图（多序列）。
   * @param {Object} cfg
   *   x           {number[]|string[]} 横轴（秒或时刻串）
   *   series      [{ name, data, color, area, dashed, width }]
   *   yName       纵轴名
   *   cursor      可选：在当前时刻画一条竖线（宏观推演的时间游标）
   *   cursorText  游标文字
   *   hline       可选：{ value, text, color } 画一条水平参考线（如安全容量）
   *   height      容器高度（仅信息，尺寸由 CSS 决定）
   *   legend      是否显示图例（默认 true）
   * @returns {Object} ECharts option
   */
  function optLine(cfg) {
    var isVal = cfg.xType === 'value';
    var xs = cfg.x || [];
    var series = (cfg.series || []).map(function (s, i) {
      var col = s.color || [T.brand, T.teal, T.violet, T.warn, T.ok][i % 5];
      // 数值轴下必须把 [x, y] 成对喂给 ECharts；只给 y 会被当成"下标 0,1,2…"，
      // 于是 1100 个采样点会挤在横轴前 1100 秒里（这个坑踩过一次，别改回去）。
      var data = isVal
        ? (s.data || []).map(function (v, k) { return [xs[k], v]; })
        : s.data;
      var item = {
        name: s.name, type: 'line', data: data, smooth: s.smooth !== false,
        showSymbol: false, symbol: 'circle', symbolSize: 5,
        lineStyle: { width: s.width || 2, color: col, type: s.dashed ? 'dashed' : 'solid' },
        itemStyle: { color: col },
        emphasis: { focus: 'series' }
      };
      if (s.area) {
        item.areaStyle = {
          opacity: 1,
          color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [
            { offset: 0, color: hexA(col, .28) }, { offset: 1, color: hexA(col, .02) }
          ])
        };
      }
      if (s.markLines) item.markLine = s.markLines;
      return item;
    });
    if (cfg.cursor !== undefined && cfg.cursor !== null) {
      // 游标：画在第一条序列上（用 markLine 实现，不额外造一条 series）
      if (series.length) {
        series[0].markLine = series[0].markLine || {
          symbol: 'none', silent: true, animation: false,
          label: { show: !!cfg.cursorText, formatter: cfg.cursorText || '', color: T.brand, fontSize: 10.5, position: 'insideEndTop' },
          lineStyle: { color: T.brand, width: 1.5, type: 'solid' },
          data: [{ xAxis: cfg.cursor }]
        };
      }
    }
    if (cfg.hline) {
      if (series.length) {
        series[0].markLine = series[0].markLine || { symbol: 'none', silent: true, animation: false, data: [] };
        (series[0].markLine.data = series[0].markLine.data || []).push({
          yAxis: cfg.hline.value,
          label: { show: !!cfg.hline.text, formatter: cfg.hline.text || '', color: cfg.hline.color || T.bad, fontSize: 10.5, position: 'insideStartTop' },
          lineStyle: { color: cfg.hline.color || T.bad, width: 1, type: 'dashed' }
        });
      }
    }
    return base({
      grid: { left: 8, right: 14, top: cfg.legend === false ? 12 : 32, bottom: 4, containLabel: true },
      legend: cfg.legend === false ? { show: false } : {
        top: 2, right: 6, itemWidth: 12, itemHeight: 3, itemGap: 14,
        textStyle: { color: T.ink3, fontSize: 11 }
      },
      tooltip: Object.assign(base().tooltip, {
        trigger: 'axis',
        axisPointer: { type: 'line', lineStyle: { color: T.brand, width: 1, type: 'dashed' } },
        valueFormatter: cfg.valueFormatter
      }),
      xAxis: cfg.xType === 'value'
        ? {
            type: 'value', min: cfg.xMin || 0, max: cfg.xMax,
            axisLine: { lineStyle: { color: T.line } }, axisTick: { show: false },
            axisLabel: { color: T.ink3, fontSize: 10.5, formatter: function (v) { return T.fmtHMS(v); } },
            splitLine: { show: false }
          }
        : timeAxis({ data: cfg.x, interval: cfg.interval, rotate: cfg.rotate }),
      yAxis: valAxis({ name: cfg.yName, fmt: cfg.yFmt, min: cfg.yMin, max: cfg.yMax }),
      series: series
    });
  }

  /**
   * 横向/纵向条形图。
   * @param {Object} cfg
   *   cats   类目（车站名/指标名）
   *   data   number[] 或 [{value,color}]
   *   horizontal 是否横向（默认 true，长类目更好读）
   *   color / max / valueFmt / name
   * @returns {Object} ECharts option
   */
  function optBars(cfg) {
    var horiz = cfg.horizontal !== false;
    // interval：类目标签抽稀。260px 高塞 20 个站名会糊成一团，传 1 = 隔一个显示一个
    var cat = catAxis(cfg.cats || [], {
      gap: true,
      interval: cfg.interval === undefined ? 0 : cfg.interval,
      rotate: cfg.rotate || 0
    });
    var val = valAxis({ name: cfg.name, fmt: cfg.valueFmt, max: cfg.max, split: true });
    var series;
    if (cfg.series && cfg.series.length) {
      // 分组柱：同一批类目上叠多个指标（如"到达 vs 上车"），用于看供需缺口
      series = cfg.series.map(function (s, i) {
        var col = s.color || [T.brand, T.teal, T.warn, T.ok][i % 4];
        return {
          name: s.name, type: 'bar', data: s.data, barMaxWidth: cfg.barWidth || 14,
          itemStyle: { borderRadius: horiz ? [0, 4, 4, 0] : [4, 4, 0, 0], color: col },
          label: { show: false }
        };
      });
    } else {
      var items = (cfg.data || []).map(function (d) {
        var v = (d && typeof d === 'object') ? d.value : d;
        var col = (d && typeof d === 'object' && d.color) ? d.color : (cfg.color || T.brand);
        return {
          value: v,
          itemStyle: {
            borderRadius: horiz ? [0, 4, 4, 0] : [4, 4, 0, 0],
            color: new echarts.graphic.LinearGradient(horiz ? 0 : 0, 0, horiz ? 1 : 0, horiz ? 0 : 1, [
              { offset: 0, color: hexA(col, .55) }, { offset: 1, color: col }
            ])
          }
        };
      });
      series = [{
        type: 'bar', data: items, barMaxWidth: cfg.barWidth || 18,
        label: cfg.label ? {
          show: true, position: horiz ? 'right' : 'top', color: T.ink2, fontSize: 10.5,
          formatter: cfg.labelFmt || '{c}'
        } : { show: false }
      }];
    }
    return base({
      grid: { left: 8, right: 20, top: cfg.series && cfg.series.length ? 30 : 10, bottom: 4, containLabel: true },
      legend: (cfg.series && cfg.series.length) ? {
        top: 0, right: 4, itemWidth: 11, itemHeight: 7, itemGap: 12,
        textStyle: { color: T.ink3, fontSize: 10.5 }
      } : { show: false },
      tooltip: Object.assign(base().tooltip, { trigger: 'axis', axisPointer: { type: 'shadow' } }),
      xAxis: horiz ? val : cat,
      yAxis: horiz ? Object.assign(cat, { inverse: cfg.inverse !== false }) : val,
      series: series
    });
  }

  /**
   * 热力矩阵（车站 × 时间）。宏观推演的"全站负荷图"与站台峰谷一览都用它。
   * @param {Object} cfg
   *   xs      横轴类目（时刻串）
   *   ys      纵轴类目（站名）
   *   values  [[xIndex, yIndex, value], ...]
   *   max     色阶上限（默认按数据最大值）
   *   fmt     提示框数值格式函数
   *   colorLow / colorHigh  两端色（默认 蓝浅 → 红）
   * @returns {Object} ECharts option
   */
  function optHeat(cfg) {
    var max = cfg.max || 1;
    var low = cfg.colorLow || '#eef6ff', high = cfg.colorHigh || '#dc2626';
    return base({
      grid: { left: 8, right: 64, top: 8, bottom: 8, containLabel: true },
      tooltip: Object.assign(base().tooltip, {
        position: 'top',
        formatter: function (p) {
          var v = p.value[2];
          return (cfg.ys[p.value[1]] || '') + '<br/>' + (cfg.xs[p.value[0]] || '') +
            '<br/>' + (cfg.fmt ? cfg.fmt(v) : v);
        }
      }),
      xAxis: Object.assign(catAxis(cfg.xs, { gap: false, interval: cfg.interval === undefined ? 'auto' : cfg.interval }), {
        splitArea: { show: false }, splitLine: { show: false }
      }),
      yAxis: Object.assign(catAxis(cfg.ys, { gap: false, interval: 0 }), {
        splitArea: { show: false }, splitLine: { show: false }
      }),
      visualMap: {
        min: 0, max: max, calculable: false, orient: 'vertical', right: 4, top: 'middle',
        itemWidth: 9, itemHeight: 86, textStyle: { color: T.ink3, fontSize: 10 },
        inRange: { color: [low, '#93c5fd', '#fbbf24', high] },
        formatter: function (v) { return Math.round(v); }
      },
      series: [{
        type: 'heatmap', data: cfg.values, progressive: 2000,
        itemStyle: { borderRadius: 2, borderWidth: 1, borderColor: T.plotBg },
        emphasis: { itemStyle: { borderColor: T.ink, borderWidth: 1 } },
        progressiveThreshold: 3000
      }]
    });
  }

  /**
   * 晚点传播甘特图（自定义 series）。
   * 每一行是一列车，每一段是"到达 → 发车 + 区间运行"的时间条；
   * 颜色按该段实际相对计划的偏移量着色（准点灰 → 晚点红）。
   * @param {Object} cfg
   *   trains  [{ id, dir, segs: [{ t0, t1, delay }] }]
   *   maxDelay 色阶上限（秒）
   * @returns {Object} ECharts option
   */
  function optGantt(cfg) {
    var trains = cfg.trains || [];
    var cats = trains.map(function (t) { return t.id + (t.dir === 2 ? '↓' : '↑'); });
    var data = [];
    trains.forEach(function (t, yi) {
      (t.segs || []).forEach(function (s) {
        data.push({ value: [yi, s.t0, s.t1, s.delay], itemStyle: ganttColor(s.delay, cfg.maxDelay) });
      });
    });
    var maxT = cfg.maxTime || 0;
    return base({
      grid: { left: 8, right: 18, top: 10, bottom: 8, containLabel: true },
      tooltip: Object.assign(base().tooltip, {
        formatter: function (p) {
          var v = p.value;
          return cats[v[0]] + '<br/>' + T.fmtHMS(v[1]) + ' → ' + T.fmtHMS(v[2]) +
            '<br/>相对计划 ' + (v[3] >= 0 ? '+' : '') + Math.round(v[3]) + ' s';
        }
      }),
      xAxis: {
        type: 'value', min: 0, max: maxT, axisLine: { show: false }, axisTick: { show: false },
        axisLabel: { color: T.ink3, fontSize: 10, formatter: function (v) { return T.fmtHMS(v); } },
        splitLine: { lineStyle: { color: T.lineSoft, type: 'dashed' } }
      },
      yAxis: Object.assign(catAxis(cats, { gap: true, interval: 0 }), {
        inverse: true, splitLine: { show: false }
      }),
      series: [{
        type: 'custom',
        renderItem: function (params, api) {
          var y = api.value(0), x0 = api.coord([api.value(1), y]), x1 = api.coord([api.value(2), y]);
          var h = Math.max(4, Math.min(11, api.size([0, 1])[1] * 0.5));
          return {
            type: 'rect',
            shape: { x: x0[0], y: x0[1] - h / 2, width: Math.max(1.4, x1[0] - x0[0]), height: h, r: 2 },
            style: api.style({ stroke: 'rgba(255,255,255,.65)', lineWidth: .5 })
          };
        },
        encode: { x: [1, 2], y: 0 },
        data: data, clip: true
      }]
    });
  }

  /** 甘特配色：准点=浅灰蓝，晚点越久越红（阈值 0/60/180/300s） */
  function ganttColor(delay, maxDelay) {
    if (!delay || delay < 1) return '#cbd5e1';
    var t = Math.min(1, delay / (maxDelay || 300));
    var c = ['#fbbf24', '#f97316', '#dc2626'];
    return c[Math.min(2, Math.floor(t * 2.999))];
  }

  /**
   * 气泡散点（服务水平矩阵：横=候车人数比、纵=平均等待、气泡=客流）。
   * @param {Object} cfg { points:[{x,y,size,name,color}], xName, yName, xMax, yMax }
   * @returns {Object} ECharts option
   */
  function optScatter(cfg) {
    var pts = (cfg.points || []).map(function (p) {
      return {
        name: p.name, value: [p.x, p.y, p.size || 1],
        itemStyle: { color: p.color || T.brand, opacity: .78, borderColor: T.plotBg, borderWidth: 1 }
      };
    });
    return base({
      grid: { left: 8, right: 18, top: 16, bottom: 8, containLabel: true },
      tooltip: Object.assign(base().tooltip, {
        formatter: function (p) {
          return p.data.name + '<br/>' + (cfg.xName || 'x') + '：' + fmtNum(p.value[0]) +
            '<br/>' + (cfg.yName || 'y') + '：' + fmtNum(p.value[1]) +
            (p.value[2] ? ('<br/>客流量：' + fmtNum(p.value[2])) : '');
        }
      }),
      xAxis: valAxis({ name: cfg.xName, max: cfg.xMax, split: true }),
      yAxis: valAxis({ name: cfg.yName, max: cfg.yMax, split: true }),
      series: [
        {
          type: 'scatter', data: pts, symbolSize: function (v) {
            return Math.max(9, Math.min(40, 9 + Math.sqrt(v[2] || 1) * 1.3));
          },
          label: {
            show: true, position: 'top', color: T.ink2, fontSize: 10,
            formatter: function (p) { return p.data.name; }
          }
        },
        {
          // 阈值分割线：x=1（达到安全容量）、y=180s（平均等待 3 分钟）用 markLine 表达
          type: 'line', data: [], silent: true, markLine: {
            symbol: 'none', silent: true, animation: false,
            lineStyle: { color: T.warn, type: 'dashed', width: 1 },
            label: { show: true, color: T.warn, fontSize: 10 },
            data: cfg.marks || []
          }
        }
      ]
    });
  }

  /**
   * 环形占比图（乘客状态构成 / 弃乘原因）。
   * @param {Object} cfg { items:[{name,value,color}] }
   * @returns {Object} ECharts option
   */
  function optDonut(cfg) {
    return base({
      tooltip: Object.assign(base().tooltip, { trigger: 'item', formatter: '{b}<br/>{c}（{d}%）' }),
      legend: {
        orient: 'vertical', right: 4, top: 'middle', itemWidth: 9, itemHeight: 9,
        itemGap: 8, textStyle: { color: T.ink3, fontSize: 11 }
      },
      series: [{
        type: 'pie', radius: ['52%', '76%'], center: ['38%', '50%'],
        avoidLabelOverlap: true, itemStyle: { borderColor: T.plotBg, borderWidth: 2 },
        label: { show: false }, labelLine: { show: false },
        data: (cfg.items || []).map(function (x) {
          return { name: x.name, value: x.value, itemStyle: { color: x.color } };
        })
      }]
    });
  }

  /**
   * 河流图（themeRiver）：多元"每小时各站进站量"的堆叠变化，
   * 是导师说的"图形效果里有冲击力的那种"，用来替代表格读客流构成。
   * @param {Object} cfg { xs:[时刻], series:[{name, values:[]}] }
   * @returns {Object} ECharts option
   */
  function optRiver(cfg) {
    var data = [];
    (cfg.series || []).forEach(function (s) {
      (s.values || []).forEach(function (v, i) {
        data.push([cfg.xs[i], v, s.name]);
      });
    });
    return base({
      color: cfg.colors || [T.brand, T.teal, T.ok, T.warn, T.violet, T.pink, '#0891b2', '#65a30d'],
      tooltip: Object.assign(base().tooltip, { trigger: 'axis', axisPointer: { type: 'line', lineStyle: { color: T.brand, opacity: .4 } } }),
      legend: { top: 0, right: 6, itemWidth: 12, itemHeight: 8, textStyle: { color: T.ink3, fontSize: 10.5 } },
      singleAxis: {
        top: 40, bottom: 12, left: 8, right: 14,
        type: 'category', data: cfg.xs,
        axisLabel: { color: T.ink3, fontSize: 10 },
        axisLine: { lineStyle: { color: T.line } },
        axisTick: { show: false }, splitLine: { show: false }
      },
      series: [{
        type: 'themeRiver', data: data, emphasis: { focus: 'series' },
        label: { show: false }, itemStyle: { opacity: .92 }
      }]
    });
  }

  /** 数字格式化（图表提示框用，避免 NaN 露到界面上） */
  function fmtNum(v) {
    if (v === null || v === undefined || isNaN(v)) return '—';
    var n = Number(v);
    if (Math.abs(n) >= 1000) return n.toLocaleString('zh-CN', { maximumFractionDigits: 0 });
    return (Math.abs(n % 1) < 1e-9 ? String(n) : n.toFixed(1));
  }

  /**
   * 组合图：柱 + 折线（双轴）。
   * 典型场景是 ⑪ 需求分析："每 100s 到达曲线"叠在"每 900s 阶段总量柱"上 ——
   * 柱子回答"哪些阶段需求大"，折线回答"峰落在哪一分钟"，一张图两件事。
   * @param {Object} cfg
   *   x       横轴（秒，数值轴）
   *   bars    [{ name, data:[[x,y]...], color }]   阶段柱（左轴）
   *   lines   [{ name, data:[[x,y]...], color }]   细粒度曲线（右轴）
   *   barName / lineName  两个轴的名称
   * @returns {Object} ECharts option
   */
  function optCombo(cfg) {
    var series = [];
    (cfg.bars || []).forEach(function (b, i) {
      series.push({
        name: b.name, type: 'bar', yAxisIndex: 0,
        data: b.data, barMaxWidth: b.width || 26,
        itemStyle: { color: b.color || T.brand, opacity: .9, borderRadius: [3, 3, 0, 0] }
      });
    });
    (cfg.lines || []).forEach(function (l, i) {
      series.push({
        name: l.name, type: 'line', yAxisIndex: 1,
        data: l.data, showSymbol: false, smooth: l.smooth !== false,
        lineStyle: { width: l.width || 1.8, color: l.color || T.warn },
        itemStyle: { color: l.color || T.warn }
      });
    });
    return base({
      grid: { left: 8, right: 12, top: 34, bottom: 6, containLabel: true },
      legend: { top: 2, right: 6, itemWidth: 12, itemHeight: 8, textStyle: { color: T.ink3, fontSize: 10.5 } },
      tooltip: Object.assign(base().tooltip, {
        trigger: 'axis',
        axisPointer: { type: 'cross', lineStyle: { color: T.brand, type: 'dashed' } }
      }),
      xAxis: {
        type: 'value', min: cfg.xMin, max: cfg.xMax,
        axisLine: { lineStyle: { color: T.line } }, axisTick: { show: false },
        axisLabel: { color: T.ink3, fontSize: 10.5, formatter: function (v) { return T.fmtHMS(v); } },
        splitLine: { show: false }
      },
      yAxis: [
        Object.assign(valAxis({ name: cfg.barName || '', split: true }), {}),
        Object.assign(valAxis({ name: cfg.lineName || '', split: false }), { position: 'right' })
      ],
      series: series
    });
  }

  /** #rrggbb + alpha → rgba()；容忍非 6 位色值（原样返回） */
  function hexA(hex, a) {
    if (!hex || hex.charAt(0) !== '#' || hex.length !== 7) return hex;
    var r = parseInt(hex.slice(1, 3), 16), g = parseInt(hex.slice(3, 5), 16), b = parseInt(hex.slice(5, 7), 16);
    return 'rgba(' + r + ',' + g + ',' + b + ',' + a + ')';
  }

  return {
    has: HAS, T: T,
    mount: mount, resizeAll: resizeAll, disposeIn: disposeIn,
    optLine: optLine, optBars: optBars, optHeat: optHeat, optGantt: optGantt,
    optScatter: optScatter, optDonut: optDonut, optRiver: optRiver, optCombo: optCombo,
    fmtNum: fmtNum, hms: T.fmtHMS, hexA: hexA,
    PALETTE: T.ramp, SEQ: T.seq
  };
})();
