/* ============================================================================
   viewCongestion.js —— ④ 拥挤度叠加运行图（课题要求的前端可视化 ②）

   数据：dataset.trainRecords（引擎日志还原）
     · 每个停站的 arrive/depart/boarded/alighted/onboard
     · 断面载客 = 该站发车时的 onboard（= 上一断面载客 + 上车 − 下车）
   口径（**关键，界面上必须写清**）：
     引擎自带的列车定员为 TRAIN_CAPACITY_DEFAULT = 2000 人，用它算满载率永远接近 0、没有信息量。
     因此本视图的"拥挤度"是 **断面载客量 ÷ 参考定员**，其中参考定员是**分析参数**（可调），
     不是引擎输出。区间底色 = 该断面的拥挤度；车站色块 = 该站站台在场峰值。
   ============================================================================ */

/* ============================================================================
   viewCongestion.js —— 补充说明：分层位置 / 依赖 / 数据结构 / 注意事项
   ----------------------------------------------------------------------------
   【文件定位】
     main.js 的 RS_VIEW_META 中 key='congestion'、编号 ③，归在「运行监控」组
     （标的正是课题要求的可视化 ②）。本文件上方的「④」是上一版布局的遗留编号，
     本版编号一律以 RS_VIEW_META 为准。
     属于「整页分析型」视图（不是 viewFactory.js 的「列表 + 详情」原型 A），
     自己实现五个生命周期钩子，并自己拼时间-距离运行图。
     【本轮 d3 改造】比例尺改为 RSD3.scaleLinear（d3 适配层）、SVG 节点改用 d3 selection
     构造、断面着色由"四级硬阈值"改为 **d3 连续热力插值**（阈值语义与图例仍保留四级，
     见 RSChart.congestionRamp）。数据取用、事件绑定、data-* 与 id 名一律未动。
     提示：main.js 只调 setSize → onShow → render，**不**主动调 onConfig，
     所以 onShow 里必须自己补调一次（data-built 哨兵保证表单单次构建）。

   【要解决的问题】
     运行图能看出"车在哪、隔多久"，但看不出"车有多挤"。本视图把同一张时间-距离图的
     每一段线按该断面的拥挤度着色，让"哪个区间、哪个时段最挤"一眼可见；
     再在右侧给 20 个车站的站台在场峰值色块，把"车上挤"与"站台挤"两个问题放在同一屏对比。

   【依赖的全局对象】
     RSUtil     esc()（所有悬停 title 文本都要净化）、num()/hms()、lin() 比例尺。
     API        API.records() → engine_host.py:train_records()，一次性返回
                trainRecords + stationFlow + perturbLog + events + meta 五块。
     RSChart    PALETTE.congestion（拥挤度四级）与 kpis()；
                本视图不自己写颜色、也不自己判级，一律走 congestionColor/congestionLevel。
     TableFit   scheduleAll(host)：KPI 与说明块之后统一做一次列宽适配。

   【关键数据结构】
     cache.trainRecords（引擎导出的「列车运行记录」，tf_export.cpp 逐列逐站还原）：
       capacity    引擎自带定员 TRAIN_CAPACITY_DEFAULT = 2000 人/列（无区分度，仅供参考）
       peakOnboard 全周期断面载客峰值（引擎已算好）
       list[]      { trainID, direction(1 上行 / -1 下行),
                     stops:[{ station, arrive, depart, boarded, alighted, onboard, loadFactor }] }
                   stops 已按行车方向排列（下行是 20→1）；onboard = 逐站累计 boarded − alighted
                   且在引擎侧做了下限 0 截断，因此它不等于"票面人数"而等于"车上实际人数"。
     cache.stationFlow（「车站客流演化日志」，按 stageSeconds 分阶段）：
       stageSeconds/stageCount；stations:[{ station, stages:[{ t0, t1, arrivals, boardings,
       alightings, waitPeak, poolPeak, poolAvg, avgWait, sampleCount }] }]
     cache.meta.stationCount = 20（线路硬编码，见引擎 LINE_STATION_COUNT）。

   【口径（界面上必须与这段注释一致）】
     拥挤度 = 断面载客 ÷ 参考定员，其中：
       · 断面载客 = 该站发车时的 onboard（即上一断面载客 + 本站在此上车 − 在此下车），
         来自引擎逐站累计，是真实推演结果；
       · 参考定员 = 本视图顶部的**分析参数**（默认 200 人/列，可调），不是引擎输出 ——
         引擎自带的 2000 人/列会让满载率永远接近 0、没有信息量，故界面把它单独标为
         「引擎自带定员」，与「参考定员（分析参数）」分两行展示，避免读者混淆。
     四级分档（严格小于阈值上界，与 chart.js:congestionLevel 完全同源）：
       畅通 < 0.30 ≤ 较忙 < 0.60 ≤ 拥挤 < 1.00 ≤ 超饱和（最后一档为兜底）
     车站色块的"拥挤度"用的是另一个分母：站台在场峰值 ÷ 候车区安全容量 270 人
     （与 ⑭ 冲突识别默认的安全容量一致），不要与断面的参考定员混为一谈。

   【注意事项】
     1. 引擎是批处理内核：不做轮询、不注入指令；数据只在进入视图时取一次（缓存到 cache）。
     2. 时间轴按"当前筛选出的列车"重算（tMin/tMax 只扫 list），所以改方向/列车数会改变横轴范围；
        KPI 里的"最拥挤断面"则刻意扫全量 all（不受显示条数影响），两者不是同一批数据。
     3. 下行列车（direction < 0）必须先把 stops 反转再画，否则线上会出现"从 20 站往回跳"的折线。
     4. 区间着色取的是区段**起点站**的 onboard（即离开该站时车上人数），中文标题里写作"断面载客"。
   ============================================================================ */
var ViewCongestion = (function () {
  // 最近一次 API.records() 的完整响应（含 trainRecords / stationFlow / meta）；null = 还没取过。
  var cache = null;
  // 视图交互状态：refCap 是**分析参数**（参考定员，可调），其余是筛选与显示开关。
  // 默认 200 人/列：与 2000 人的引擎定员相比，200 才能让本线路的断面载客落在有区分度的区间。
  var st = { refCap: 200, showSections: true, showStations: true, dir: 'all', limit: 12 };

  // 拥挤度四级统一收口到 RSChart.PALETTE.congestion（见 chart.js），本视图不再自带颜色值。
  // 四级色板在本视图里有两个用途：① 图例的离散色块（LEVELS[].color，语义不变）；
  // ② 连续热力插值的节点色（RSChart.congestionRamp 内部引用的就是同一份色板）。
  var LEVELS = RSChart.PALETTE.congestion;
  /** 拥挤度 → 档位名（畅通/较忙/拥挤/超饱和），用于 KPI、图例与悬停 title。
   *  注意：档位名仍走**离散四级**判定（RSChart.congestionLevel）；给图形上色则改用
   *  RSChart.congestionRamp()（d3 连续插值，阈值点仍命中四级色板颜色）—— 这样界面上
   *  "四级阈值"的说法与文字仍严格成立，只是颜色不再硬切。 */
  function levelName(r) { return RSChart.congestionLevel(r).name; }

  var view = {
    /**
     * 首次装配：建出参数表单、图例容器与图容器，并接上交互。
     * @param {Object} app 主控对象（本视图实际只依赖全局 API/RSUtil/RSApp）
     * @returns {void}
     * 副作用：改写 #view-congestion 的 innerHTML；给 #rs-cg-go/-sec/-sta 挂事件。
     * 幂等：data-built 哨兵防重复建 DOM（重建会把用户调过的参考定员重置回 200）。
     * 交互分工：改参数（定员/方向/条数）要点「⟳ 刷新」才生效；两个复选框立即重画。
     */
    onConfig: function (app) {
      var host = document.querySelector('#view-congestion');
      if (host && !host.getAttribute('data-built')) {
        host.setAttribute('data-built', '1');
        host.innerHTML =
          '<div class="ana-title">拥挤度叠加运行图<span class="ana-note">颜色 = 断面载客 ÷ 参考定员</span></div>' +
          '<div class="frm">' +
          '<div class="fld"><label>参考定员（人/列）</label><input type="number" id="rs-cg-cap" value="200" min="20" step="20">' +
          '<span class="hint">分析参数</span></div>' +
          '<div class="fld"><label>方向</label><select id="rs-cg-dir"><option value="all">全部</option><option value="1">上行 1→20</option><option value="-1">下行 20→1</option></select></div>' +
          '<div class="fld"><label>显示列车数</label><select id="rs-cg-limit"><option value="6">6</option><option value="12" selected>12</option><option value="24">24</option><option value="999">全部</option></select></div>' +
          '<div class="chk"><input type="checkbox" id="rs-cg-sec" checked><label for="rs-cg-sec">区间拥挤度</label></div>' +
          '<div class="chk"><input type="checkbox" id="rs-cg-sta" checked><label for="rs-cg-sta">车站拥挤度</label></div>' +
          '<button class="tlb" id="rs-cg-go">刷新</button>' +
          '</div>' +
          // 图例容器：内容由 paint() 生成（阈值与当前参考定员都要写进去，所以不能静态写死）
          '<div class="pf-legend" id="rs-cg-legend"></div>' +
          '<div id="rs-cg-body"><div class="empty">正在加载…</div></div>';
        var self = this;
        RSUtil.$('#rs-cg-go').onclick = function () {
          // || 200 兜底：用户清空输入框时 Number('') = 0，会让拥挤度除零变成 Infinity。
          st.refCap = Number(RSUtil.$('#rs-cg-cap').value) || 200;
          st.dir = RSUtil.$('#rs-cg-dir').value;
          st.limit = Number(RSUtil.$('#rs-cg-limit').value);
          paint();
        };
        // 「区间拥挤度」关掉后会退回按方向着色（蓝/紫），用于对比"拥挤度视角 vs 普通运行图视角"。
        RSUtil.$('#rs-cg-sec').onchange = function () { st.showSections = this.checked; paint(); };
        RSUtil.$('#rs-cg-sta').onchange = function () { st.showStations = this.checked; paint(); };
      }
    },
    /**
     * 每次切到本视图时调用。
     * @param {Object} app 主控对象
     * @returns {void}
     * 副作用：补调 onConfig；首次进入时发 API.records()（这是一个约 120s 超时的大接口），
     *         之后只用 cache 本地重画。
     * 取舍：records() 返回的数据集很大且要现场重跑统计，所以只在首次进入时取一次；
     *       数据集变化后需要点「⟳ 刷新」（刷新按钮只重画、不重取 —— 与 ⑨/⑧ 的策略不同，见注意事项）。
     * 边界：后端返回 {ok:false}（通常是没有数据集）与 Promise reject（网络）分两条分支提示。
     */
    onShow: function (app) {
      this.onConfig(app);
      // 已有缓存时直接重画：图表宽度依赖容器 clientWidth，此时容器才是可见的、量出来才准。
      if (cache) { paint(); return; }
      API.records().then(function (r) {
        if (r.ok === false) { document.querySelector('#rs-cg-body').innerHTML = '<div class="empty err">' + RSUtil.esc(r.error) + '</div>'; return; }
        cache = r;
        paint();
      }, function (e) {
        document.querySelector('#rs-cg-body').innerHTML = '<div class="empty err">加载失败：' + RSUtil.esc(e.message) + '</div>';
      });
    },
    /** 离开视图：无定时器/无订阅需要清理，保留空实现以符合统一生命周期 */
    onHide: function () { },
    /** 面板尺寸变化钩子：图幅按容器宽度现算，故直接重画（不重取数） */
    setSize: function () { if (cache) paint(); },
    /** 布局统一重绘入口：数据不随其它视图变化，故空实现（重画由 onShow 与交互触发） */
    render: function () { }
  };

  /* ---------------------------------------------------------------- 渲染 */
  /**
   * 用 cache 重画图例 + 运行图 SVG + KPI + 读图说明。
   * @returns {void}
   * 副作用：改写 #rs-cg-legend 与 #rs-cg-body；末尾 TableFit.scheduleAll。
   * 边界：host 或 cache 缺失时直接返回；筛选后没有列车时输出"无可绘制的列车"空态。
   * 布局：左 78px 放站名、右 96px 放车站拥挤度色块；高度随站数增长（120 + n×17）。
   */
  function paint() {
    var host = document.getElementById('rs-cg-body');
    if (!host || !cache) return;
    var tr = cache.trainRecords || {};
    var all = tr.list || [];
    var flow = cache.stationFlow || {};
    // 站数取后端 meta（引擎 LINE_STATION_COUNT=20），缺 meta 时兜底 20。
    var n = (cache.meta || {}).stationCount || 20;

    // 图例
    // 区间标签由相邻两档阈值拼出（本档下界 – 本档上界），而不是写死数字：
    // 这样换色板/改阈值时图例自动跟着变；最后一档上界 99 是兜底值，显示成 ∞。
    var lg = document.getElementById('rs-cg-legend');
    if (lg) {
      lg.innerHTML = LEVELS.map(function (L, i) {
        var lo = i === 0 ? 0 : LEVELS[i - 1].t;
        return '<span><i style="background:' + L.color + '"></i>' + L.name + ' (' +
               (lo * 100).toFixed(0) + '%–' + (L.t > 90 ? '∞' : (L.t * 100).toFixed(0) + '%') + ')</span>';
      }).join('') + '<span class="ana-note">拥挤度 = 断面载客 ÷ 参考定员 ' + st.refCap + ' 人</span>';
    }

    // 筛选：方向比对统一转成字符串，避免 Number('all')=NaN 与 direction 的数字类型打架。
    var list = all.filter(function (t) { return st.dir === 'all' || String(t.direction) === String(st.dir); })
                  .slice(0, st.limit);
    if (!list.length) { host.innerHTML = '<div class="empty">无可绘制的列车</div>'; return; }

    // 全局最拥挤断面（用于 KPI 与说明）
    // 刻意扫 all 而不是 list：这个 KPI 是"数据集层面的极值"，不应随"显示 6/12/24 列"而变。
    var worst = null;
    all.forEach(function (t) {
      (t.stops || []).forEach(function (s) {
        var r = (s.onboard || 0) / st.refCap;
        if (!worst || r > worst.r) worst = { r: r, train: t.trainID, station: s.station, onboard: s.onboard };
      });
    });

    // 时间范围
    // 只按当前显示的列车算时间轴：否则显示 6 列时横轴仍被整个仿真周期撑满，运行线挤成一团。
    var tMin = Infinity, tMax = 0;
    list.forEach(function (t) {
      (t.stops || []).forEach(function (s) {
        // depart 缺失（末站/日志截断）时用 arrive 兜底，保证 tMax 不会漏掉该站
        if (s.arrive) { tMin = Math.min(tMin, s.arrive); tMax = Math.max(tMax, s.depart || s.arrive); }
      });
    });
    // 全部时刻无效时给一个 1 秒宽度的假定义域，避免 lin 的分母变成 0/-Infinity。
    if (!isFinite(tMin)) { tMin = 0; tMax = 1; }

    var W = Math.max(660, ((document.getElementById('rs-cg-body') || {}).clientWidth || 900) - 20);
    var H = 120 + n * 17;
    // PAD_T 从 26 加到 46：顶部让出一条"全网热度条"的位置（见下面的热力条）
    var PAD_L = 78, PAD_R = 96, PAD_T = 46, PAD_B = 30;
    // 两个比例尺改用 d3（RSD3 适配层）：X = 仿真秒（按当前筛选出的列车重算），
    // Y = 站序且**反向**（值域 r0 是底部像素、r1 是顶部），纵轴反向正是"站 1 在底部"的实现方式。
    var X = RSD3.scaleLinear([tMin, tMax], [PAD_L, W - PAD_R]);
    var Y = RSD3.scaleLinear([1, n], [H - PAD_B, PAD_T]);

    /* 连续热力着色：拥挤度 → 颜色。
       与改造前的区别：原来用 RSChart.congestionColor() 做四级硬切（同一区间内颜色恒定、
       跨阈值时突变）；现在用 RSChart.congestionRamp()，它在 **d3.interpolateRgb** 上做
       分段线性插值 —— 四个阈值点（0.30/0.60/1.00 与末档）仍然严格命中四级色板的颜色，
       所以图例与阈值语义完全不变，只是阈值之间变成连续渐变，颜色深浅直接反映拥挤程度。
       下面两条着色路径（区间线、车站色块）共用这同一个函数，保证同一屏内口径一致。 */
    var ramp = RSChart.congestionRamp;

    // SVG 根与节点一律用 d3 selection 构造（RSD3.svgRoot / append / attr / text），
    // 最后再序列化成字符串交给 innerHTML —— 视图的其余代码因此完全不用改。
    var svg = RSD3.svgRoot(W, H, 'chart-svg');
    svg.append('rect').attr('x', 0).attr('y', 0).attr('width', W).attr('height', H).attr('fill', '#fff');

    // 站网格
    // 每 5 站加深一次横线，给 20 条密集网格一个人眼锚点。
    for (var s = 1; s <= n; s++) {
      var y = Y(s);
      svg.append('line')
         .attr('x1', PAD_L).attr('y1', RSD3.r1(y)).attr('x2', W - PAD_R).attr('y2', RSD3.r1(y))
         .attr('stroke', s % 5 === 0 ? '#d8d2c4' : '#f2f0e9');
      // 站名标签走 .text()（textContent），安全且不会像 esc() 那样把 & 双重编码
      svg.append('text')
         .attr('x', PAD_L - 5).attr('y', RSD3.r1(y + 3))
         .attr('text-anchor', 'end').attr('font-size', 10).attr('fill', '#333')
         .text('站 ' + s);
    }
    // 时间刻度
    // 步长向上取整到整分钟且不超过 8 格；起点对齐到步长整数倍，避免出现 01:03:17 这类脏标签。
    var span = tMax - tMin;
    var stepT = Math.max(60, Math.ceil(span / 8 / 60) * 60);
    for (var t = Math.ceil(tMin / stepT) * stepT; t <= tMax; t += stepT) {
      var x = X(t);
      svg.append('line')
         .attr('x1', RSD3.r1(x)).attr('y1', PAD_T).attr('x2', RSD3.r1(x)).attr('y2', H - PAD_B)
         .attr('stroke', '#f2f0e9');
      svg.append('text')
         .attr('x', RSD3.r1(x)).attr('y', H - PAD_B + 14)
         .attr('text-anchor', 'middle').attr('font-size', 10).attr('fill', '#555')
         .text(RSUtil.hms(t));
    }

    // 车站拥挤度色块（站台在场峰值按阶段，取该站各阶段最大值）
    // 注意分母是"候车区安全容量"而不是参考定员：车站拥挤与车上拥挤是两套口径。
    if (st.showStations) {
      var peakByStation = {};
      (flow.stations || []).forEach(function (x) {
        var mx = 0;
        // 逐阶段取最大：池峰（poolPeak）是"站台在场人数"峰值，不是候车队列峰值（那是 waitPeak）
        (x.stages || []).forEach(function (g) { mx = Math.max(mx, g.poolPeak || 0); });
        peakByStation[x.station] = mx;
      });
      var capS = 270;   // 与冲突识别默认的候车区安全容量一致
      for (var s2 = 1; s2 <= n; s2++) {
        var pk = peakByStation[s2] || 0;
        var rr = pk / capS;
        var col = ramp(rr);          // 连续热力着色（阈值语义同上）
        var yy = Y(s2);
        // 色块固定宽 70px、画在绘图区右侧留白里；fill-opacity 0.75 让白字仍可读
        svg.append('rect')
           .attr('x', W - PAD_R + 4).attr('y', RSD3.r1(yy - 6)).attr('width', 70).attr('height', 12)
           .attr('fill', col).attr('fill-opacity', 0.75).attr('stroke', '#888').attr('stroke-width', 0.5);
        // 峰值恒为白色文字：底色的各档（绿/黄/橙/红）都足够深，白字对比度可接受
        // 档位名仍取 RSChart.congestionLevel() 的**离散四级**名称，保证"四级语义"在文字上可读
        svg.append('text')
           .attr('x', W - PAD_R + 6).attr('y', RSD3.r1(yy + 3))
           .attr('font-size', 9).attr('fill', '#fff')
           .text(pk + ' 人 / ' + levelName(rr));
      }
    }

    /* ---------------- 全网热度条（站台峰热力条） ----------------
       运行图告诉你"哪趟车在哪个区间挤"，但看不出"整条线什么时候最挤"。
       这里在绘图区顶部贴一条 12px 的热力条：横轴与运行图同一把时间尺，
       颜色 = 该时刻**全站在场人数合计 ÷ (站数 × 安全容量)**，直接回答"什么时候该限流"。
       数据优先用 RSMacroData 的逐 10s 序列（与 ⑱ 同源）；未装配时退化为
       stationFlow 的阶段均值（13 段，较粗但同样是引擎产物，并在角标里说明）。
       口径提示：这是"站上"的拥挤，与运行线的"车上"拥挤是两套指标，不能混读。 */
    (function drawHeatStrip() {
      var stripY = PAD_T - 20, stripH = 12;
      var x0 = PAD_L, x1 = W - PAD_R;
      var capS = 270;
      var series = (window.RSMacroData && RSMacroData.ready && RSMacroData.ready())
        ? RSMacroData.series('pool', 0) : null;
      var bars = [];   // [{a,b,ratio,label}]
      if (series && series.length) {
        var ticks = RSMacroData.ticks();
        var nb = 90;                       // 90 列：每列约 1–2 分钟，肉眼能分辨峰
        var per = Math.max(1, Math.floor(ticks.length / nb));
        for (var bi = 0; bi < ticks.length; bi += per) {
          var tA = ticks[bi], tB = ticks[Math.min(ticks.length - 1, bi + per - 1)];
          if (tB < tMin || tA > tMax) continue;
          var tot = RSMacroData.totalPool(tA);
          bars.push({
            a: Math.max(tMin, tA), b: Math.min(tMax, tB),
            ratio: tot / Math.max(1, n * capS), label: '全网在站 ' + tot + ' 人'
          });
        }
      } else {
        var sec = flow.stageSeconds || 900;
        (flow.stations && flow.stations[0] ? [] : []).length;  // noop，保持结构清晰
        for (var k = 0; k < (flow.stageCount || 0); k++) {
          var t0 = k * sec, t1 = (k + 1) * sec;
          if (t1 < tMin || t0 > tMax) continue;
          var sum = 0, cnt = 0;
          (flow.stations || []).forEach(function (x) {
            var g = (x.stages || [])[k];
            if (g) { sum += g.poolAvg || 0; cnt++; }
          });
          bars.push({
            a: Math.max(tMin, t0), b: Math.min(tMax, t1),
            ratio: (cnt ? sum / cnt : 0) / Math.max(1, capS),
            label: '阶段 ' + (k + 1) + ' 平均在站 ' + Math.round(cnt ? sum / cnt : 0) + ' 人/站'
          });
        }
      }
      if (!bars.length) return;
      var maxR = 0;
      bars.forEach(function (b2) { if (b2.ratio > maxR) maxR = b2.ratio; });
      var gStrip = svg.append('g').attr('class', 'cg-heat');
      bars.forEach(function (b2) {
        var px = X(b2.a), px2 = X(b2.b);
        var col = ramp(maxR > 0 ? b2.ratio / maxR : 0);
        gStrip.append('rect')
          .attr('x', RSD3.r1(px)).attr('y', stripY)
          .attr('width', Math.max(1, RSD3.r1(px2) - RSD3.r1(px)))
          .attr('height', stripH).attr('fill', col).attr('fill-opacity', 0.9)
          .append('title').text(b2.label + '（该时段 ' + RSUtil.hms(b2.a) + '）');
      });
      gStrip.append('text').attr('x', PAD_L - 5).attr('y', stripY + 9)
        .attr('text-anchor', 'end').attr('font-size', 9.5).attr('fill', '#75808f')
        .text('全网热度');
      gStrip.append('text').attr('x', x1).attr('y', stripY - 3)
        .attr('text-anchor', 'end').attr('font-size', 9).attr('fill', '#94a3b8')
        .text('站台在站人数（越红越挤）');
    })();

    // 运行线：逐区间按断面载客着色
    list.forEach(function (t2) {
      // 复制一份再反转：直接 reverse() 会就地改写 cache 里的 stops 数组，
      // 下次重画（切开关/缩放窗口）时顺序就错了。
      var stops = (t2.stops || []).slice();
      if (t2.direction < 0) stops.reverse();
      // 每列车一个 <g>：把同一列车的线段收在一个组里，DOM 结构比改造前更清晰
      // （改造前是 40 多个 <line> 平铺在根上，无法按车定位/调试）。
      var gTrain = svg.append('g').attr('class', 'cg-train').attr('id', 'cg-train-' + t2.trainID);
      for (var i = 0; i < stops.length; i++) {
        var a = stops[i];
        // 拥挤度 = 该站发车时的 onboard ÷ 参考定员；onboard 缺失按 0 处理（老数据集）
        var r = (a.onboard || 0) / st.refCap;
        // 关掉"区间拥挤度"时退回按方向着色（上行蓝 / 下行紫，与 ⑧ 运行图同色系）
        var col = st.showSections ? ramp(r) : (t2.direction > 0 ? '#1f6fd0' : '#6a1b9a');
        // 停站水平段
        // depart 缺失时退化成零长线段（Math 上就是 x1==x2），仍能显示 title 且不产生 NaN
        gTrain.append('line')
           .attr('x1', RSD3.r1(X(a.arrive))).attr('y1', RSD3.r1(Y(a.station)))
           .attr('x2', RSD3.r1(X(a.depart || a.arrive))).attr('y2', RSD3.r1(Y(a.station)))
           .attr('stroke', col).attr('stroke-width', 4).attr('stroke-linecap', 'round')
           // 原生 tooltip：<title> 是 SVG 的悬停提示。文案里全是引擎数字与站号，
           // 且经 .text() 写入（textContent），不需要也不能再做 HTML 转义。
           .append('title').text(
             '列车#' + t2.trainID + ' 站' + a.station + '｜上车 ' + (a.boarded || 0) + ' 下车 ' + (a.alighted || 0) +
             '｜发车载客 ' + (a.onboard || 0) + ' 人｜拥挤度 ' + (r * 100).toFixed(0) + '%（' + levelName(r) + '）');
        // 区间斜线（本断面载客 = 本站发车后的载客）
        // 区间与下一站之间的斜线用"本站"的拥挤度着色：断面载客在区间内不再变化，
        // 直到下一站发生上下车才会改变。
        if (i + 1 < stops.length) {
          var b = stops[i + 1];
          gTrain.append('line')
             .attr('x1', RSD3.r1(X(a.depart || a.arrive))).attr('y1', RSD3.r1(Y(a.station)))
             .attr('x2', RSD3.r1(X(b.arrive))).attr('y2', RSD3.r1(Y(b.station)))
             .attr('stroke', col).attr('stroke-width', 2.4).attr('stroke-opacity', 0.9)
             .append('title').text(
               '区间 站' + a.station + '→站' + b.station + '｜断面载客 ' + (a.onboard || 0) + ' 人｜拥挤度 ' +
               (r * 100).toFixed(0) + '%');
        }
      }
      // 车次标注：画在 stops[0]（已按方向反转后的首站），因此上下行的标号都在"起点"一侧。
      var f = (t2.stops || [])[0];
      if (f) {
        svg.append('text')
           .attr('x', RSD3.r1(X(f.arrive) + 2)).attr('y', RSD3.r1(Y(f.station) - 4))
           .attr('font-size', 8).attr('fill', '#555').text('#' + t2.trainID);
      }
    });

    // 轴框最后画，压住线段端点毛刺；右上角的表头说明右侧色块的含义
    svg.append('rect')
       .attr('x', PAD_L).attr('y', PAD_T).attr('width', W - PAD_L - PAD_R).attr('height', H - PAD_T - PAD_B)
       .attr('fill', 'none').attr('stroke', '#d5dce7');
    svg.append('text')
       .attr('x', W - PAD_R + 4).attr('y', PAD_T - 8)
       .attr('font-size', 9).attr('fill', '#555').text('站台峰值/拥挤度');

    var svgStr = RSD3.serialize(svg);      // 选择集 → 字符串（补 xmlns，供 innerHTML 使用）

    var h = '';
    // KPI 把"参考定员（分析参数）"与"引擎自带定员"并列：这是本视图最重要的口径声明。
    // 「最拥挤拥挤度」的 cls 用三段式：≥1.00 红、≥0.60 黄、其余绿（与四级色板的前三档边界一致）。
    h += RSChart.kpis([
      { label: '参考定员（分析参数）', value: st.refCap + ' 人/列' },
      { label: '引擎自带定员', value: (tr.capacity || 0) + ' 人/列', small: true },
      { label: '全周期断面载客峰值', value: (tr.peakOnboard || 0) + ' 人' },
      { label: '最拥挤断面', value: worst ? ('列车#' + worst.train + ' · 站' + worst.station) : '—', small: true },
      { label: '最拥挤拥挤度', value: worst ? (worst.r * 100).toFixed(0) + '% · ' + levelName(worst.r) : '—',
        small: true, cls: worst && worst.r >= 1 ? 'bad' : (worst && worst.r >= 0.6 ? 'warn' : 'good') },
      { label: '显示列车数', value: list.length + ' / ' + all.length }
    ]);
    h += '<div class="ana-scroll">' + svgStr + '</div>';
    h += '<div class="ana-note">悬停看明细；右侧色块为站台峰值拥挤度。</div>';
    host.innerHTML = h;
    // KPI/表格里的数字列需要列宽适配（TableFit 必须在 innerHTML 之后排队）
    TableFit.scheduleAll(host);
  }

  return view;
})();
