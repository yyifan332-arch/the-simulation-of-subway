/* ============================================================================
   viewMacro.js —— ⑱ 宏观推演（全线节点 · 容量约束 · 列车位置 · 下钻）
   ----------------------------------------------------------------------------
   【这一页在回答什么】
     10-18 导师沟通的第一条方法论是"两套仿真力度"：
       宏观：站台只是一个**节点**，只算"列车到之前有多少人在等、走之后留下多少"，
             不考虑面积与个体（原话："宏观就默认站台就是节点…全抽象成容量"）；
       微观：只对**关心的站台**展开社会力个体（原话："不用都模拟"）。
     本视图就是那个"宏观"：一屏看完全线 20 个节点的负荷、列车在哪、哪一站该限流；
     点某个节点 → 把该时段的宏观读数（人数/容量/等待）作为参数交给 ② 微观回放。

   【口径纪律】
     · 节点大小与颜色全部来自 series.pool（引擎逐 10s 采样），不做任何插值；
     · "超容"= 在场人数 − 安全容量（派生量），界面上必须写"宏观口径"，
       不能说成"引擎测得的排队人数"；
     · 列车位置由 trainRecords 的逐站到发时刻线性插值得到（区间内匀速是**展示假设**，
       在 .ms-top 的注释里写明，避免被当成引擎输出）。

   【交互】
     时间轴拖动 / 播放 / 倍速 · 点节点下钻 · 悬浮看读数 · 图层开关（列车/超容标注）。
   【与其它视图的关系】
     · ② 站台微观回放：读 app.handoff（本页写入）；
     · ⑳ 公式校验：用同一份 series 与 stationFlow 做"公式 vs 微观"对照；
     · ㉑ 服务水平案例：把本页的峰值与超容结论写成结论卡。
   ============================================================================ */
var ViewMacro = (function () {

  /** 模块级状态（会话内保留：切走再切回来仍停在原时刻） */
  var M = {
    t: 0,                 // 当前仿真时刻（秒）
    end: 11000,           // 仿真总时长
    speed: 120,           // 页内倍速下拉的默认档：仿真秒 / 真实秒（推进由总线负责）
    sel: 0,               // 当前选中的站下标（0 起）
    timeSet: false,       // 是否已做"首次进场定位"（只在第一次装载时跳到峰值时刻）
    built: false,         // SVG 是否已建（宽度一变就要重建）
    W: 0,
    layers: { trains: true, over: true },
    pool: [],             // 各站在场人数（每帧更新）
    lineInst: null,       // 人数曲线的 ECharts 实例（用于廉价地挪游标）
    lastCursorPaint: 0,
    // requestPaint() 的双限状态（决策 8：整数秒 + 30 fps）
    lastPaintSec: -1,
    lastPaintAt: 0,
    pendPaint: 0
  };

  var SVG_NS = 'http://www.w3.org/2000/svg';
  var COL = ['#0f9d63', '#84cc16', '#f59e0b', '#ef4444'];   // 畅通 / 较忙 / 拥挤 / 超饱和

  /* ------------------------------------------------------------ 工具 */

  /** 拥挤度 → 色档下标（按 容量比 分 4 档） */
  function levelOf(ratio) {
    if (!(ratio > 0)) return 0;
    if (ratio < 0.6) return 0;
    if (ratio < 0.85) return 1;
    if (ratio < 1.0) return 2;
    return 3;
  }

  /** 秒 → HH:MM:SS（本视图统一口径，与 macroData 一致） */
  function hms(s) { return RSMacroData.hms(s); }

  /* ------------------------------------------------------------ 外壳 */

  function buildShell() {
    return '' +
      '<div class="macro-stage" id="rs-mk-stage">' +
        '<div class="ms-top">' +
          '<span class="t">全线宏观推演</span>' +
          '<span class="n" id="rs-mk-note">—</span>' +
          '<span class="a">' +
            '<label class="tl-chk"><input type="checkbox" id="rs-mk-ltr" checked> 列车位置</label>' +
            '<label class="tl-chk"><input type="checkbox" id="rs-mk-lover" checked> 超容标注</label>' +
            '<span class="src-tag assume" title="区间内按匀速插值仅为展示；引擎只输出逐站到发时刻">位置为插值展示</span>' +
          '</span>' +
        '</div>' +
        '<div class="ms-canvas" id="rs-mk-canvas"><div class="empty">正在装配宏观数据…</div></div>' +
        '<div class="tlbar">' +
          '<button class="tlb" id="rs-mk-home" title="回到 0 时刻">⏮</button>' +
          // 本轮新增两键（§19.4 改动点 16）：改造前 ⑱ 只有 首/播放/末，暂停后没法挪一格
          '<button class="tlb" id="rs-mk-stepb" title="退一步（←）">◀</button>' +
          '<button class="tlb primary" id="rs-mk-play">▶ 播放</button>' +
          '<button class="tlb" id="rs-mk-stepf" title="进一步（→）">▶</button>' +
          '<button class="tlb" id="rs-mk-end" title="跳到末时刻">⏭</button>' +
          '<span class="tl-now" id="rs-mk-now">00:00:00</span>' +
          '<input type="range" id="rs-mk-range" min="0" max="11000" step="10" value="0">' +
          '<span class="tl-total" id="rs-mk-total">/ 00:00:00</span>' +
          '<select class="tl-select" id="rs-mk-speed" title="播放倍速">' +
            // 补 1× / 2×：改造前最低 30×，没有"实时"可看
            '<option value="1">1×</option><option value="2">2×</option>' +
            '<option value="30">30×</option><option value="60">60×</option>' +
            '<option value="120" selected>120×</option><option value="300">300×</option>' +
            '<option value="600">600×</option>' +
          '</select>' +
        '</div>' +
      '</div>' +
      '<div class="metric-strip" id="rs-mk-strip">—</div>' +
      '<div class="handoff" id="rs-mk-handoff">—</div>' +
      '<div class="grid-2">' +
        '<div class="chart-card">' +
          '<div class="cc-head"><span class="cc-t">全站在站人数</span>' +
            '<span class="cc-n">引擎逐 10 秒采样 · 竖线＝当前时刻</span></div>' +
          '<div class="cc-body"><div class="chart-box h300" id="rs-mk-line"></div></div>' +
        '</div>' +
        '<div class="chart-card">' +
          '<div class="cc-head"><span class="cc-t">站台负荷热力图</span>' +
            '<span class="cc-n">每格 = 该站该时段的最大在场人数（非平均）</span></div>' +
          '<div class="cc-body"><div class="chart-box h240" id="rs-mk-heat"></div></div>' +
        '</div>' +
      '</div>' +
      '<div class="grid-2" style="margin-top:12px">' +
        '<div class="chart-card">' +
          '<div class="cc-head"><span class="cc-t" id="rs-mk-arr-t">到达 vs 上车</span>' +
            '<span class="cc-n" id="rs-mk-arr-n">按阶段（900s）统计：柱子高差 = 该阶段的积压</span></div>' +
          '<div class="cc-body"><div class="chart-box h200" id="rs-mk-arrivals"></div></div>' +
        '</div>' +
        '<div class="chart-card">' +
          '<div class="cc-head"><span class="cc-t">站台容量占用</span>' +
            '<span class="cc-n" id="rs-mk-cap-n">全时段峰值 ÷ 安全容量</span></div>' +
          '<div class="cc-body"><div class="chart-box h200" id="rs-mk-capacity"></div></div>' +
        '</div>' +
      '</div>';
  }

  /* ------------------------------------------------------------ SVG 星图 */

  /** 站台的横坐标（含左右留白）；宽度变化时重算 */
  function xOf(i) {
    var n = RSMacroData.stationCount() || 20;
    var mx = 28;
    if (n <= 1) return M.W / 2;
    return mx + i * (M.W - 2 * mx) / (n - 1);
  }

  /**
   * 重建宏观 SVG 底图（站点、轨道、节点）。
   * 只在首次与容器宽度变化时调用；每帧只更新属性，不重建 DOM。
   * @returns {void}
   */
  function buildSvg() {
    var host = document.getElementById('rs-mk-canvas');
    if (!host) return;
    var n = RSMacroData.stationCount();
    var W = Math.max(320, host.clientWidth - 4);
    if (!n) { host.innerHTML = '<div class="empty">数据集里没有车站信息</div>'; return; }
    M.W = W;
    var H = 236;
    // 三条水平参考：上行走廊 / 站台节点中线 / 下行走廊。
    // 站名标签画在节点上方 26px，因此上行走廊还要再高一点，避免列车方块压住站名。
    var yUp = H * 0.26, yDn = H * 0.74;
    M.yUp = yUp; M.yDn = yDn;      // paintFrame 复用同一组纵坐标（别再各自写死）

    // 用 d3 建底图：轨道（双线）+ 站点节点 + 站名 + 列车层
    d3.select(host).selectAll('*').remove();
    var svg = d3.select(host).append('svg')
      .attr('class', 'macro-svg').attr('width', W).attr('height', H)
      .attr('viewBox', '0 0 ' + W + ' ' + H);

    // 渐变轨道底色
    var defs = svg.append('defs');
    var lg = defs.append('linearGradient').attr('id', 'mk-track')
      .attr('x1', '0').attr('x2', '1');
    lg.append('stop').attr('offset', '0%').attr('stop-color', '#dbe6f7');
    lg.append('stop').attr('offset', '50%').attr('stop-color', '#c9d8ee');
    lg.append('stop').attr('offset', '100%').attr('stop-color', '#dbe6f7');

    // 双线轨道（上行 / 下行各一条），中间用虚线表示线路中心
    [yUp, yDn].forEach(function (y) {
      svg.append('line').attr('x1', 16).attr('x2', W - 16).attr('y1', y).attr('y2', y)
        .attr('stroke', 'url(#mk-track)').attr('stroke-width', 9).attr('stroke-linecap', 'round');
      svg.append('line').attr('x1', 16).attr('x2', W - 16).attr('y1', y).attr('y2', y)
        .attr('stroke', '#ffffff').attr('stroke-width', 1.4).attr('stroke-dasharray', '7 9').attr('opacity', .85);
    });
    svg.append('text').attr('x', 18).attr('y', yUp - 12).attr('fill', '#75808f').attr('font-size', 10).text('上行 →');
    svg.append('text').attr('x', 18).attr('y', yDn + 18).attr('fill', '#75808f').attr('font-size', 10).text('← 下行');

    // 站点层：外圈 = 容量环，内圈 = 在站人数（面积随人数）
    var gSt = svg.append('g').attr('class', 'mk-stations');
    var st = gSt.selectAll('g.mk-st').data(d3.range(n)).enter().append('g')
      .attr('class', 'mk-st').attr('transform', function (i) { return 'translate(' + xOf(i) + ',' + (yUp + yDn) / 2 + ')'; })
      .style('cursor', 'pointer');
    st.append('circle').attr('class', 'mk-halo').attr('r', 26).attr('fill', '#2563eb').attr('opacity', 0);
    st.append('circle').attr('class', 'mk-over').attr('r', 18).attr('fill', 'none')
      .attr('stroke', '#ef4444').attr('stroke-width', 1.6).attr('stroke-dasharray', '3 3').attr('opacity', 0);
    st.append('circle').attr('class', 'mk-core').attr('r', 7)
      .attr('fill', '#ffffff').attr('stroke', COL[0]).attr('stroke-width', 2.4);
    st.append('text').attr('class', 'mk-id').attr('text-anchor', 'middle').attr('dy', 3.4)
      .attr('font-size', 10).attr('font-weight', 700).attr('fill', '#101828').text(function (i) { return i + 1; });
    // 站名不再单独画：节点内部的数字已经够识别，而站名标签会与上/下行走廊上的列车方块重叠。
    // 完整站名在 title（原生 tooltip）与底栏"线路概览"里都能看到。
    st.on('click', function (i) { drill(i); })
      .on('mouseover', function (i) { showTip(i); })
      .on('mouseout', hideTip);

    // 列车层：图形元素按需创建/隐藏（不销毁，避免每帧 create/remove）
    svg.append('g').attr('class', 'mk-trains');
    // 悬浮读数（一个共用的小工具条）
    svg.append('g').attr('class', 'mk-tip').attr('opacity', 0)
      .call(function (g) {
        g.append('rect').attr('rx', 6).attr('height', 34).attr('y', -52)
          .attr('fill', 'rgba(16,24,40,.94)').attr('width', 150).attr('x', -75);
        g.append('text').attr('class', 'mk-tip-t1').attr('text-anchor', 'middle').attr('y', -38)
          .attr('font-size', 11).attr('fill', '#fff').attr('font-weight', 600);
        g.append('text').attr('class', 'mk-tip-t2').attr('text-anchor', 'middle').attr('y', -24)
          .attr('font-size', 10).attr('fill', '#c3d3ec');
      });
    M.built = true;
  }

  /** 悬浮提示：显示该站当前时刻的读数与状态 */
  function showTip(i) {
    var cap = RSMacroData.capacity();
    var v = M.pool[i] || 0;
    var ratio = cap.cap > 0 ? v / cap.cap : 0;
    var g = d3.select('#rs-mk-canvas svg .mk-tip').attr('transform', 'translate(' + xOf(i) + ',' + 120 + ')').attr('opacity', 1);
    g.select('.mk-tip-t1').text((i + 1) + ' 站 · ' + v + ' 人');
    g.select('.mk-tip-t2').text('容量比 ' + (ratio * 100).toFixed(0) + '%（' + ['畅通', '较忙', '拥挤', '超饱和'][levelOf(ratio)] + '）');
  }
  function hideTip() { d3.select('#rs-mk-canvas svg .mk-tip').attr('opacity', 0); }

  /* ------------------------------------------------------------ 每帧绘制 */

  /**
   * 绘制某一时刻的画面（节点负荷 + 列车位置 + 读数条）。
   * @param {boolean} [withCharts] 是否同时刷新图表的游标（播放中限频，避免每帧 setOption）
   * @returns {void}
   */
  function paintFrame(withCharts) {
    if (!M.built) return;
    var n = RSMacroData.stationCount();
    var cap = RSMacroData.capacity().cap;
    M.pool = RSMacroData.poolAt(M.t);

    var svg = d3.select('#rs-mk-canvas svg');
    // ---- 节点：内圈面积 ∝ 在站人数；颜色 = 容量比 ----
    svg.selectAll('g.mk-st').each(function (i) {
      var g = d3.select(this);
      var v = M.pool[i] || 0;
      var ratio = cap > 0 ? v / cap : 0;
      var lv = levelOf(ratio);
      // 半径：按"全站最大峰值"归一，这样站与站的差异才看得出来
      // （真实峰值只有几十人时，绝对平方根会把所有节点压成同一尺寸）。
      // 归一化只影响观感，数值仍严格是 series.pool；颜色继续按容量比，不做归一。
      var ref = M.poolRef || 1;
      var r = 8 + Math.min(18, Math.sqrt(v / ref) * 18);
      g.select('.mk-core').attr('r', r).attr('stroke', COL[lv])
        .attr('fill', lv >= 2 ? 'rgba(239,68,68,.10)' : '#ffffff');
      g.select('.mk-over').attr('r', r + 5).attr('opacity', (M.layers.over && ratio >= 1) ? 1 : 0);
      // 超容时外圈做呼吸（CSS 动画加在 class 上，避免每帧改 opacity）
      g.select('.mk-over').attr('class', 'mk-over' + (ratio >= 1 ? ' mk-pulse' : ''));
      g.select('.mk-id').attr('dy', 3.4).attr('font-size', r > 15 ? 11 : 10);
      // 选中站加一圈高亮
      g.select('.mk-halo').attr('r', r + 9).attr('opacity', (i === M.sel) ? 0.12 : 0);
    });

    // ---- 列车：位置按区间插值 ----
    var pos = M.layers.trains ? RSMacroData.trainPositions(M.t) : [];
    var yUp = M.yUp || (236 * 0.26), yDn = M.yDn || (236 * 0.74);
    var gg = svg.select('.mk-trains');
    var sel = gg.selectAll('g.mk-tr').data(pos, function (d) { return d.id; });
    sel.exit().remove();
    var ent = sel.enter().append('g').attr('class', 'mk-tr');
    ent.append('rect').attr('x', -6).attr('y', -4.5).attr('width', 12).attr('height', 9)
      .attr('rx', 2.6).attr('stroke', '#ffffff').attr('stroke-width', 1);
    var all = ent.merge(sel);
    all.attr('transform', function (d) {
      var f = Math.max(0, Math.min(1, d.frac));
      var a = xOf(d.from - 1), b = xOf(d.to - 1);
      var x = d.kind === 'dwell' ? a : (a + (b - a) * f);
      var y = (d.dir === 1 ? yUp : yDn) + ((d.id % 5) - 2) * 1.1;   // 轻微错层，避免完全重叠
      return 'translate(' + x + ',' + y + ')';
    });
    all.select('rect').attr('fill', function (d) {
      var lf = d.load || 0;
      return lf >= 0.9 ? '#ef4444' : lf >= 0.6 ? '#f59e0b' : '#2563eb';
    });
    all.selectAll('title').remove();
    all.append('title').text(function (d) {
      return '列车 ' + d.id + (d.dir === 1 ? ' 上行' : ' 下行') + '\n' +
        (d.kind === 'dwell' ? ('停站 ' + d.from + ' 站') : (d.from + ' → ' + d.to + ' 站')) +
        '\n车上 ' + (d.onboard || 0) + ' 人（载荷 ' + Math.round((d.load || 0) * 100) + '%）';
    });

    // ---- 顶部/底部读数 ----
    var strip = document.getElementById('rs-mk-strip');
    if (strip) {
      var total = M.pool.reduce(function (a, b) { return a + b; }, 0);
      var worst = 0, overCnt = 0;
      for (var i = 0; i < M.pool.length; i++) {
        if ((M.pool[i] || 0) > (M.pool[worst] || 0)) worst = i;
        if (cap > 0 && (M.pool[i] || 0) > cap) overCnt++;
      }
      var wr = cap > 0 ? (M.pool[worst] || 0) / cap : 0;
      strip.innerHTML =
        '<span class="ms">在站总人数 <b>' + total + '</b></span>' +
        '<span class="ms">最挤车站 <b ' + (wr >= 1 ? 'class="bad"' : (wr >= .85 ? 'class="warn"' : '')) + '>' +
          (worst + 1) + ' 站 · ' + (M.pool[worst] || 0) + ' 人</b></span>' +
        '<span class="ms">超容车站 <b ' + (overCnt ? 'class="bad"' : '') + '>' + overCnt + ' / ' + M.pool.length + '</b></span>' +
        '<span class="ms">在途列车 <b>' + pos.length + '</b></span>' +
        '<span class="ms">安全容量 <b>' + cap + '</b><span class="src-tag ' +
          (RSMacroData.capacity().src === 'engine' ? 'engine' : 'assume') + '" title="' +
          (RSMacroData.capacity().src === 'engine' ? '来自引擎 scenario.platformCapacity' : '引擎未设置限值，取 0.5人/m²×540m²=270 人的界面口径') +
        '">' + (RSMacroData.capacity().src === 'engine' ? '引擎' : '界面口径') + '</span></span>';
    }
    var nowEl = document.getElementById('rs-mk-now');
    if (nowEl) nowEl.textContent = hms(M.t);
    var rng = document.getElementById('rs-mk-range');
    if (rng && document.activeElement !== rng) rng.value = String(Math.round(M.t));

    // ---- 图表游标（限频 400ms，避免每帧重建 option） ----
    var now = Date.now();
    if (withCharts !== false && M.lineInst && now - M.lastCursorPaint > 400) {
      M.lastCursorPaint = now;
      try {
        M.lineInst.setOption({ series: [{ markLine: { silent: true, animation: false, symbol: 'none', data: [{ xAxis: Math.round(M.t) }] } }] });
      } catch (e) { }
      paintHandoff();
      paintArrivals();
    }
  }

  /* ------------------------------------------------------------ 交接卡 / 图表 */

  /** 渲染"宏观 → 微观"交接卡（选中站 + 当前时段） */
  function paintHandoff() {
    var el = document.getElementById('rs-mk-handoff');
    if (!el) return;
    var st = M.sel;
    var sm = RSMacroData.stageMetrics(st, M.t);
    if (!sm) { el.innerHTML = '<div class="empty">暂无阶段数据（引擎未导出该站的阶段统计）</div>'; return; }
    var ratio = sm.ratio || 0;
    var cls = ratio >= 1 ? 'bad' : ratio >= 0.85 ? 'warn' : '';
    el.innerHTML =
      '<div class="hd-item"><div class="hd-k">下钻目标</div>' +
        '<div class="hd-v">' + (st + 1) + ' 站 <small>阶段 ' + (sm.i + 1) + ' / ' + hms(sm.t0) + '–' + hms(sm.t1) + '</small></div>' +
        '<div class="hd-n">点左侧任意节点可换站</div></div>' +
      '<div class="hd-item"><div class="hd-k">该时段到达</div>' +
        '<div class="hd-v">' + sm.arrivals + ' <small>人</small></div>' +
        '<div class="hd-n">进站刷卡到达（宏观给定）</div></div>' +
      '<div class="hd-item"><div class="hd-k">该时段上车</div>' +
        '<div class="hd-v">' + sm.boardings + ' <small>人</small></div>' +
        '<div class="hd-n">等于微观回放的上车总数</div></div>' +
      '<div class="hd-item"><div class="hd-k">候车峰值 / 容量</div>' +
        '<div class="hd-v ' + cls + '">' + sm.poolPeak + ' <small>/ ' + sm.capacity + ' 人 · ' + Math.round(ratio * 100) + '%</small></div>' +
        '<div class="bar-mini ' + cls + '"><i style="width:' + Math.min(100, ratio * 100).toFixed(0) + '%"></i></div></div>' +
      '<div class="hd-item"><div class="hd-k">宏观口径超容</div>' +
        '<div class="hd-v ' + (sm.over > 0 ? 'bad' : '') + '">' + sm.over + ' <small>人</small></div>' +
        '<div class="hd-n">超出安全容量，应在站外限流等候</div></div>' +
      '<div class="hd-item"><div class="hd-k">平均等待</div>' +
        '<div class="hd-v">' + Math.round(sm.avgWait) + ' <small>秒</small></div>' +
        '<div class="hd-n">该阶段该站客流样本 ' + (sm.sampleCount || 0) + ' 人</div></div>' +
      '<div class="hd-flow">交接口径：到达 ' + sm.arrivals + ' 人按分布生成乘客个体；上车 ' + sm.boardings +
        ' 人（含此前积压），微观回放与之一致' +
        '<button class="tlb primary" id="rs-mk-drill" style="margin-left:auto">下钻到该站台微观 →</button></div>';
    var btn = document.getElementById('rs-mk-drill');
    if (btn) btn.onclick = function () { drill(st); };
  }

  /** 到发关系（阶段级）：该站每个 900s 阶段有多少人到达、多少人上了车 */
  function paintArrivals() {
    var el = document.getElementById('rs-mk-arrivals');
    if (!el) return;
    var prof = RSMacroData.stageProfile(M.sel);
    if (!prof.length) { el.innerHTML = '<div class="empty">暂无阶段数据</div>'; return; }
    var t = document.getElementById('rs-mk-arr-t');
    if (t) t.textContent = (M.sel + 1) + ' 站：到达 vs 上车（阶段级）';
    var N = document.getElementById('rs-mk-arr-n');
    var gap = prof.reduce(function (a, s) { return a + Math.max(0, (s.arrivals || 0) - (s.boardings || 0)); }, 0);
    if (N) N.textContent = '每个阶段 900s；柱子高差 = 该阶段"积压"的人（合计 ' + gap + ' 人次）';
    RSChart2.mount(el, RSChart2.optBars({
      cats: prof.map(function (s) { return hms(s.t0).slice(0, 5); }),
      horizontal: false, name: '人',
      series: [
        { name: '到达', data: prof.map(function (s) { return s.arrivals || 0; }), color: '#0ea5e9' },
        { name: '上车', data: prof.map(function (s) { return s.boardings || 0; }), color: '#2563eb' }
      ],
      barWidth: 12
    }));
  }

  /** 全站在站人数曲线 */
  function paintLine() {
    var el = document.getElementById('rs-mk-line');
    if (!el) return;
    var n = RSMacroData.stationCount();
    var ticks = RSMacroData.ticks();
    if (!ticks.length) { el.innerHTML = '<div class="empty">暂无序列</div>'; return; }
    var tot = new Array(ticks.length), wait = new Array(ticks.length);
    for (var i = 0; i < ticks.length; i++) { tot[i] = 0; wait[i] = 0; }
    for (var s = 0; s < n; s++) {
      var a = RSMacroData.series('pool', s), b = RSMacroData.series('waiting', s);
      for (var k = 0; k < ticks.length; k++) { tot[k] += (a[k] || 0); wait[k] += (b[k] || 0); }
    }
    M.lineInst = RSChart2.mount(el, RSChart2.optLine({
      x: ticks, xType: 'value', xMin: 0, xMax: M.end,
      series: [
        { name: '在站人数', data: tot, color: '#2563eb', area: true, width: 1.8 },
        { name: '其中候车', data: wait, color: '#0ea5e9', area: false, width: 1.4, dashed: true }
      ],
      yName: '人', legend: true,
      cursor: Math.round(M.t), cursorText: hms(M.t)
    }));
    // 游标要能随播放移动：把 markLine 句柄记下来（paintFrame 里做增量更新）
    if (M.lineInst) {
      try {
        M.lineInst.setOption({ series: [{ markLine: { silent: true, symbol: 'none', animation: false, label: { show: false }, lineStyle: { color: '#2563eb', width: 1.4 }, data: [{ xAxis: Math.round(M.t) }] } }] });
      } catch (e) { }
    }
  }

  /** 站台负荷热力图（站 × 时间） */
  function paintHeat() {
    var el = document.getElementById('rs-mk-heat');
    if (!el) return;
    var g = RSMacroData.heatGrid({ metric: 'pool', bins: 110 });
    RSChart2.mount(el, RSChart2.optHeat({
      xs: g.xs, ys: g.ys, values: g.values, max: g.max,
      fmt: function (v) { return v + ' 人'; },
      colorLow: '#eef6ff', colorHigh: '#dc2626'
    }));
  }

  /** 全站容量占用（峰值 ÷ 容量，横向条） */
  function paintCapacity() {
    var el = document.getElementById('rs-mk-capacity');
    if (!el) return;
    var n = RSMacroData.stationCount();
    var cap = RSMacroData.capacity().cap;
    var cats = [], data = [];
    for (var i = 0; i < n; i++) {
      var arr = RSMacroData.series('pool', i), peak = 0;
      for (var k = 0; k < arr.length; k++) if ((arr[k] || 0) > peak) peak = arr[k];
      var r = cap > 0 ? peak / cap : 0;
      cats.push('站 ' + (i + 1));
      data.push({ value: Math.round(r * 100), color: r >= 1 ? '#ef4444' : r >= 0.85 ? '#f59e0b' : '#2563eb' });
    }
    RSChart2.mount(el, RSChart2.optBars({
      cats: cats, data: data, horizontal: true, name: '峰值 / 容量（%）',
      valueFmt: '{value}%', label: true, labelFmt: '{c}%'
    }));
    var note = document.getElementById('rs-mk-cap-n');
    if (note) note.textContent = '全时段峰值 ÷ 安全容量 ' + cap + ' 人（>100% 为超容）';
  }

  /* ------------------------------------------------------------ 播放控制 */
  /* 【本轮改造】本视图不再有 rAF：原来的 play()/loop() 是四个各自计时的回放器之一（I1）。
     现在 ⑱ 只是 playbook.js 总线的一个 adapter：
       · 播放/暂停/单步/首末由总线驱动，页内按钮只是薄代理；
       · 总线的 seek → setT() → requestPaint()，重绘受"整数秒 + 30 fps"双限（决策 8）；
       · ⑱ 的 ticks:false（图表只有 10 s 采样），所以 HUD 的「1 仿真秒」档置灰。
     ------------------------------------------------------------------------ */

  /** 页内倍速下拉 → 总线速度（单位就是"仿真秒/真实秒"，无需换算） */
  function playSpeed() {
    var s = document.getElementById('rs-mk-speed');
    var v = s ? Number(s.value) : M.speed;
    return (isFinite(v) && v > 0) ? v : (M.speed || 120);
  }

  /**
   * 定位到 t —— 本视图**唯一**写时间入口（原来散在 5 处直接改 M.t）。
   * @param {number} t 目标仿真秒（浮点允许）
   * @param {boolean} [immediate] true = 立即重绘（离散用户动作）；false = 走双限（播放推进）
   * @returns {void}
   */
  function setT(t, immediate) {
    var nt = Number(t);
    if (!isFinite(nt)) nt = 0;
    M.t = Math.max(0, Math.min(M.end, nt));
    requestPaint(!!immediate);
    // 视图自己改了时间 → 把总线缓存追平（§19.2 修正 2）；sync 受 S.silent 保护，不会递归
    if (window.RSPlay) RSPlay.sync();
  }

  /**
   * 重绘调度（**决策 8 的双限**，§19.4 改动点 17）。
   * 只限整数秒不够：300× 时整数秒每秒变 300 次，仍会 300 次全量重绘/秒。
   * 因此再叠一道 30 fps 上限；被限流的那次不丢 —— 用 setTimeout 补一帧，避免画面停在旧值。
   * @param {boolean} [force] true = 离散用户动作，立即重绘（不受双限约束）
   * @param {boolean} [withCharts] 是否同时刷 ECharts 游标（默认 true）
   * @returns {void}
   */
  function requestPaint(force, withCharts) {
    if (!M.built) return;
    var now = Date.now();
    var it = Math.round(M.t);
    if (!force) {
      if (it === M.lastPaintSec) return;                    // 整数秒没变 → 不重绘
      if (now - M.lastPaintAt < 33) {                        // 上限 30 fps
        if (!M.pendPaint) {
          M.pendPaint = setTimeout(function () {
            M.pendPaint = 0;
            requestPaint(true, true);
          }, Math.max(1, 33 - (now - M.lastPaintAt)));
        }
        return;
      }
    }
    M.lastPaintSec = it;
    M.lastPaintAt = now;
    paintFrame(withCharts !== false);
  }

  /**
   * 播放 / 暂停（薄代理）。
   * @param {boolean} [on] 省略时切换；true 强制播、false 强制停
   * @returns {void}
   * 按钮文案由总线统一写回（HUD 与页内同源，决策 11）。
   */
  function play(on) {
    if (!window.RSPlay) return;
    if (on === undefined) RSPlay.toggle();
    else if (on) RSPlay.play();
    else RSPlay.pause();
  }

  /**
   * 把本视图注册为回放总线当前 adapter（幂等：同 key 重复注册 = 覆盖）。
   * ⑱ 的窗口是 0..simSeconds；采样步 10 s（图表的采样步）；事件点 = 阶段边界 900×k；
   * ticks:false —— 图表只有 10 s 采样，跨 1 s 走不出新数据，不允许假装能走（§5.3）。
   * @returns {void}
   */
  function attachPlay() {
    if (!window.RSPlay) return;
    RSPlay.attach('macro', {
      label: '宏观推演',
      ticks: false,                                  // HUD 的「1 仿真秒」档置灰并给 title
      range: function () {
        return (RSMacroData.ready() && M.end > 0) ? { t0: 0, t1: M.end } : null;
      },
      steps: function () {
        var ev = [];
        for (var k = 0; k * 900 <= M.end; k++) ev.push(k * 900);   // 阶段边界
        return { sample: 10, event: ev };
      },
      get: function () { return M.t; },
      seek: function (t) { setT(t, false); },
      step: function (d) { setT(RSPlay.gridNext(this, this.get(), d), true); },
      align: function () { setT(Math.round(M.t / 10) * 10, false); }   // 10 s 采样格
    });
    RSPlay.setSpeed(playSpeed());
  }

  /**
   * 下钻到站台微观：把该时段宏观参数写进 app.handoff，再切视图。
   * @param {number} stIdx 站下标（0 起）
   * @returns {void}
   */
  function drill(stIdx) {
    var app = RSApp.app;
    M.sel = stIdx;
    var sm = RSMacroData.stageMetrics(stIdx, M.t);
    app.handoff = {
      from: 'macro', station: stIdx + 1, t: Math.round(M.t),
      stage: sm ? sm.i : -1,
      t0: sm ? sm.t0 : 0, t1: sm ? sm.t1 : 0,
      arrivals: sm ? sm.arrivals : 0, boardings: sm ? sm.boardings : 0,
      alightings: sm ? sm.alightings : 0, poolPeak: sm ? sm.poolPeak : 0,
      avgWait: sm ? sm.avgWait : 0, capacity: sm ? sm.capacity : 0,
      over: sm ? sm.over : 0, capSrc: sm ? sm.capSrc : 'assumed'
    };
    RSApp.selectStation(stIdx + 1);       // 工具站台下拉 + 线网高亮同步
    RSApp.setMode('micro');               // → ② 站台微观回放
    RSApp.toast('已把 ' + (stIdx + 1) + ' 站 ' + hms(M.t) + ' 的宏观参数交给微观回放');
  }

  /* ------------------------------------------------------------ 视图对象 */

  var view = {
    onConfig: function () {
      var host = document.querySelector('#view-macro');
      if (host && !host.getAttribute('data-built')) {
        host.innerHTML = buildShell();
        host.setAttribute('data-built', '1');
        // 时间轴 / 播放 / 图层
        // 播放/暂停/单步/首末全部交给 playback.js 的回放总线（页内 id 保留，只留一行业务调用）。
        var rng = document.getElementById('rs-mk-range');
        if (rng) rng.oninput = function () {
          if (window.RSPlay) RSPlay.pause();     // 拖时间轴必须先暂停（§9 最后一行）
          setT(Number(rng.value) || 0);
        };
        var pb = document.getElementById('rs-mk-play');
        if (pb) pb.onclick = function () { play(); };
        var hm = document.getElementById('rs-mk-home');
        if (hm) hm.onclick = function () { if (window.RSPlay) RSPlay.home(); };
        var ed = document.getElementById('rs-mk-end');
        if (ed) ed.onclick = function () { if (window.RSPlay) RSPlay.end(); };
        var stb = document.getElementById('rs-mk-stepb');
        if (stb) stb.onclick = function () { if (window.RSPlay) RSPlay.step(-1); };
        var stf = document.getElementById('rs-mk-stepf');
        if (stf) stf.onclick = function () { if (window.RSPlay) RSPlay.step(1); };
        var sp = document.getElementById('rs-mk-speed');
        if (sp) sp.onchange = function () {
          M.speed = Number(sp.value) || 120;
          if (window.RSPlay) RSPlay.setSpeed(playSpeed());
        };
        // 图层开关是离散动作：立即重绘（不受"整数秒 + 30fps"双限约束）
        var ltr = document.getElementById('rs-mk-ltr');
        if (ltr) ltr.onchange = function () { M.layers.trains = ltr.checked; requestPaint(true, false); };
        var lov = document.getElementById('rs-mk-lover');
        if (lov) lov.onchange = function () { M.layers.over = lov.checked; requestPaint(true, false); };
      }
    },

    onShow: function (app) {
      this.onConfig(app);
      attachPlay();                     // 数据未就绪时 range() 为 null，HUD 会置灰
      var note = document.getElementById('rs-mk-note');
      RSMacroData.ensure(app).then(function () {
        var d = RSMacroData.raw();
        M.end = (d && d.meta && d.meta.simSeconds) || 11000;
        if (!M.t) M.t = 0;
        if (note) {
          note.textContent = RSMacroData.stationCount() + ' 站 · 节点=站台（宏观口径，不考虑面积与个体）· ' +
            '采样 step=' + RSMacroData.step() + 's · 全程 ' + hms(M.end);
        }
        var rng = document.getElementById('rs-mk-range');
        if (rng) { rng.max = M.end; }
        var tt = document.getElementById('rs-mk-total');
        if (tt) tt.textContent = '/ ' + hms(M.end);
        // 默认选中"全时段峰值最高的站"——一进来就指向最值得看的那一站
        if (M.sel === 0) M.sel = RSMacroData.hottest();
        // 节点半径的归一化基准：全站峰值的最大值（只用于视觉缩放）
        var mx = 1;
        for (var si = 0; si < RSMacroData.stationCount(); si++) {
          var pk = RSMacroData.peakOf(si).peak;
          if (pk > mx) mx = pk;
        }
        M.poolRef = mx;
        // 首帧不要停在 T=0（那时站台全空、列车还没发车，画面像"坏了"）：
        // 直接定位到该站峰值时刻，一进来就是最拥挤的一幕。
        // 若总线已经带着上一个视图的时刻过来（I4），则沿用总线位置而不是再跳峰值。
        if (!M.timeSet) {
          var busT = (window.RSPlay && RSPlay.state && isFinite(RSPlay.state.t)) ? RSPlay.state.t : 0;
          M.t = busT > 0 ? Math.min(busT, M.end) : (RSMacroData.peakOf(M.sel).t || 0);
          M.timeSet = true;
        }
        buildSvg();
        requestPaint(true, false);
        paintLine(); paintHeat(); paintCapacity(); paintHandoff(); paintArrivals();
        RSChart2.resizeAll();
        attachPlay();                   // 数据就绪 → HUD 由灰变可用
        if (window.RSPlay) RSPlay.sync();
      }, function (e) {
        var c = document.getElementById('rs-mk-canvas');
        if (c) c.innerHTML = '<div class="empty err">宏观数据加载失败：' + RSUtil.esc(e.message) +
          '<br/>请先到「引擎与数据」运行一次引擎导出数据集。</div>';
      });
    },

    /**
     * 离开视图：暂停并注销 adapter。
     * 视图被切走后 DOM 仍留在 MDI 里，不暂停的话总线会继续对隐藏面板做全量重绘（I3）；
     * 注销时**不清零总线时刻**，切回来时由 attach() 把上次位置交还本视图（I4）。
     */
    onHide: function () {
      if (window.RSPlay) { RSPlay.pause(); RSPlay.detach('macro'); }
    },

    /**
     * 工具栏「本页」动作（由 main.js 的 renderCtxActions 渲染）。
     * 只收两个"在页面上不好找"的命令：下钻（藏在交接卡右下角）、跳到峰值（原本要拖时间轴）。
     * 播放 / 倍速这类页面里已有的一级控件不在这里重复 —— 否则又是一处重复入口。
     */
    toolbar: [
      { act: 'drill', label: '下钻选中站台', hint: '用当前时刻该站的宏观参数打开 ② 站台微观回放' },
      { act: 'peak', label: '跳到峰值时刻', hint: '把时间轴移到选中站台在场人数的峰值时刻' }
    ],

    /**
     * 执行工具栏动作。
     * @param {string} act 'drill' | 'peak'
     * @param {Object} app 主控对象
     * @returns {void}
     */
    onToolbar: function (act, app) {
      if (act === 'drill') { drill(M.sel); return; }
      if (act === 'peak') {
        var pk = RSMacroData.peakOf(M.sel);
        setT(pk.t || 0, true);           // 离散跳转 → 立即重绘（并 sync 给总线）
        if (app && app.toast) app.toast((M.sel + 1) + ' 站峰值 ' + pk.peak + ' 人 @ ' + hms(pk.t));
      }
    },

    setSize: function () {
      if (!RSMacroData.ready()) return;
      var host = document.getElementById('rs-mk-canvas');
      if (!host) return;
      // 宽度变化超过 8px 才重建底图，避免每帧/每次布局都重排 SVG
      if (Math.abs(host.clientWidth - 4 - M.W) > 8) { buildSvg(); requestPaint(true, false); }
      RSChart2.resizeAll();
    },

    /**
     * 主状态刷新：回放由总线驱动，这里只保证 adapter 仍挂在总线上
     * （重载数据集后 reset() 会清空注册表，靠这里重新接上，否则 HUD 会永久置灰）。
     */
    render: function () { attachPlay(); },

    /** 供 RSPlay.reset() 在数据整体替换后重新接上本视图（§9「必须能重新 attach」） */
    attachPlay: attachPlay
  };

  /** 全时段峰值最高的站已由 RSMacroData.hottest() 提供（此处不再保留重复实现） */

  return view;
})();
