/* ============================================================================
   viewDemand.js —— ⑧ 需求分析（C 原型，只读聚合）
   数据源：test01 的需求输入 passenger_schedule.csv
     （ArrivalTime,StartStationID,DestinationStationID,MaxWaitTime,MaxTransferCount）
   注意：这是**输入产物**，引擎不输出"实际 OD"；本视图只做只读聚合，不做任何回写。

   【本次补注：视图编号订正】上面这行"⑧"是上一版布局的编号。当前 main.js 的视图
   注册表里本视图编号为 ⑪（key = 'demand'，script = viewDemand.js，归属"需求与实验"组）。
   下面注释中出现的"⑧"一律按旧编号理解，实际以 main.js 的 RS_VIEWS 为准。

   【本次补注：与"随机客流生成"的分工（最易混淆的一处）】
     本视图**不生成**客流，它是"**读**已有需求计划表并做统计"的只读聚合页。
     真正的"非齐次泊松随机客流生成"在 ⑩ 仿真配置与扰动（viewScenario.js）里：
       · 剖面（profile）＝ 时段到达率折线 λ(t)，单位 人/秒（全线合计）。
         5 个预设来自 server/demand.py 的 PROFILES：
           flat 平峰（恒定 λ=4.0，作对照基线）、am_peak 早高峰（单峰）、
           pm_peak 晚高峰（峰值后移）、double_peak 双峰（早+晚）、ramp 线性增长（压力测试）。
         剖面点由前端传给 POST /api/demand/generate，后端在相邻点之间做**分段线性插值**得到 λ(t)；
         再对每一仿真秒用 Knuth 算法抽一个泊松数 n~Poisson(λ(t))（λ>30 时退化为正态近似），
         即"非齐次泊松到达"；OD 与等待容忍则从自带计划表里**按经验分布抽样**（时间随机、空间结构保持）。
       · 生成后如何跑引擎：生成物是一个 CSV（默认 generated_schedule.csv，落在 frontend_test01/data/），
         前端拿到 g.path 后再调用 POST /api/engine/run（body.schedule = 该路径）驱动 test01 引擎重跑；
         引擎本身不做任何随机化 —— 它永远只是"读 CSV 里的固定到达时刻"，随机性完全在计划表这一层。
       · 生成后再回到本视图，展示的就是这份新计划表的聚合结果（本视图读的是引擎目录下
         test01/passenger_schedule.csv；若要用生成表做默认输入，需要替换该文件或走 ⑩ 的重跑入口）。

   【文件定位】
      整页分析型只读视图（不用 RSViewFactory）。数据来自 GET /api/schedule，
      由 main.js 的 RSApp.loadSchedule() 统一取回并放进 app.data.schedule 全局快照，
      因此本视图与"顶部工具条的『解析需求计划表』按钮""⑧ 列车运行图视图"共享同一份解析结果，
      服务端只解析一次（10 万行 CSV，落盘缓存 data/schedule_summary.json）。

   【要解决的问题】
      需求侧（客流从哪来、什么时候来、去哪、愿意等多久）是仿真结果的第一解释变量。
      没有这一页，看到"平均等待 122s"只能猜原因；有了它就能对照：
      到达峰值时段是否与运力时段错配、OD 是否集中在少数几站、等待容忍分布是否被截断。

   【依赖的全局对象】
      RSApp.loadSchedule() —— 触发解析（返回 Promise；内部调 API.schedule()）
      RSApp.app.data.schedule —— 解析结果快照（本视图的唯一数据源）
      RSChart  —— line（分时到达曲线）/ hbars（各站起终点量级）/ heat（OD 矩阵）/ bars（两个分布）
      RSUtil   —— esc / num / bytes / hms / $ 
      TableFit —— scheduleAll(host)：宽表自适应

   【关键数据结构】（app.data.schedule ↔ engine_host.schedule_summary()，字段一一对应）
      file / sizeBytes / header / rows / blank / skipped / rawLines / badStation / parseSeconds
        rows=有效数据行（实测 40000）、blank=空行（实测 60000）、skipped=其他无效行
      arrivalRange [tMin,tMax] / avgMaxWaitTime / avgMaxTransferCount
      arrivalHistogram  {"起始秒": 人数}  —— 按 **100 仿真秒**分桶
      waitHistogram     {"起始秒": 人数}  —— 按 **60 秒**分桶（最大等待容忍）
      transferHistogram {"次数": 人数}    —— 最大换乘次数（整数键）
      byStartStation / byDestStation      —— {"站号": 人数}
      odMatrix {stationMin, stationMax, matrix[][]} —— 行=起点站，列=终点站，只覆盖出现过站号的范围
      peakBin —— 到达人数最多的那个桶的起始秒
      blankLines —— 后端写死的说明文案（解释"100000 行里 60000 空行"这一事实）

   【注意事项】
      · 本视图**只读**：没有任何"分时规则 / 车站权重 / 慢速乘客 / 进站限流 / 需求曲线预设"的编辑入口，
        因为 test01 引擎里根本没有这些概念（见页面底部"口径与边界"）。要改需求只能换 CSV。
      · 解析很贵（10 万行，0.1~2s）：首访自动解析一次，并靠 view._loading 标志防止
        用户在解析途中反复切换视图触发重复请求。
      · 引擎不输出"实际 OD / 上下车人数 / 换乘人次"：想看去 ① 仿真总览 与 ⑬ 客流构成，
        不要拿本页的"需求"当成"实际发生量"来解读。
      · 站号范围不是硬编码的 1..20：以 odMatrix.stationMin/stationMax 为准（数据里出现过谁就画谁）。
   ============================================================================ */
var ViewDemand = (function () {
  /* 生命周期五钩子。注意 view 对象上还有一个**运行时才出现**的字段 view.app
     （由 onShow 赋值），下面 setSize/render 用它判断"数据是否已就绪"。 */
  var view = {
    /**
     * 首次装配：写入一个"解析需求计划表"的占位块，并绑定按钮。
     * @param {Object} app 主控对象（本函数不使用其字段）
     * @returns {void}
     * 副作用：给宿主打 data-built="1"、写 innerHTML、给 #rs-dm-load 挂 onclick。
     * 幂等：已带 data-built 时直接跳过 —— 否则每次切入都会重建 DOM 与按钮监听。
     */
    onConfig: function (app) {
      var host = document.querySelector('#view-demand');
      if (host && !host.getAttribute('data-built')) {
        host.setAttribute('data-built', '1');
        // 占位文案里带按钮：解析是"用户可见的昂贵操作"，让用户知道自己在等什么（10 万行）
        host.innerHTML = '<div class="empty">正在准备需求分析…<br>' +
          '<button class="tlb" id="rs-dm-load" style="margin-top:6px">◫ 解析 10 万行需求计划表</button></div>';
        // 手动入口：解析完成后重画本视图（不依赖 RSApp 的全局 dispatch）
        RSUtil.$('#rs-dm-load').onclick = function () { RSApp.loadSchedule().then(function () { render(); }); };
      }
    },

    /**
     * 每次切到本视图时调用：有数据就画，没有就自动触发一次解析。
     * @param {Object} app 主控对象，缓存到 this.app 供 setSize/render 使用
     * @returns {void}（异步：解析完成后 render）
     * 副作用：可能发起 1 次 GET /api/schedule（服务端有自己的缓存，重复调用不会重复解析 CSV）。
     * 并发保护：this._loading 为真时不再发起第二次解析（视图被快速反复切换的场景）。
     * 边界：解析**失败**也调用 render() —— 由 render() 显示"尚未解析 + 重试按钮"，
     *       而不是把页面留在"正在准备"的假加载态里。
     */
    onShow: function (app) {
      this.onConfig(app);
      this.app = app;
      // 已有全局快照：直接画（切视图即时响应，不闪加载态）
      if (app.data.schedule) render();
      else if (!this._loading) {
        // 需求表解析在服务端只做一次并落盘缓存（10 万行 ≈ 0.1~2 s），首访自动加载
        this._loading = true;
        var self = this;
        // 成功/失败都复位标志并重画：失败态由 render() 内的空态分支承担
        RSApp.loadSchedule().then(function () { self._loading = false; render(); },
                                 function () { self._loading = false; render(); });
      }
    },

    /* 离开视图：无定时器/订阅，无需清理（保留钩子以符合统一生命周期） */
    onHide: function () { },

    /* 尺寸变化：图表宽度由 render() 内部按容器宽度重算，故这里直接重画一次
       （用 view.app 而不是 this：setSize 可能被布局以非 view 上下文调用） */
    setSize: function () { if (view.app && view.app.data.schedule) render(); },

    /* 布局统一重绘入口：同样只在数据就绪时重画，避免用空数据覆盖已有内容 */
    render: function () { if (view.app && view.app.data.schedule) render(); }
  };

  /**
   * 渲染整页：需求计划表 KPI → 分时到达曲线 → 各站起/终点量级 → OD 矩阵 → 两个分布 → 口径说明。
   * @returns {void}
   * 数据来源：直接读全局 RSApp.app.data.schedule（不通过入参传，因为本函数也会被
   *           onConfig 里的按钮回调直接调用，那里拿不到 app）。
   * 副作用：重写 #view-demand 的 innerHTML；末尾 TableFit.scheduleAll(host)。
   * 边界：s 为空（尚未解析或解析失败）→ 渲染"尚未解析"空态 + 重新解析按钮，然后 return。
   */
  function render() {
    var host = document.querySelector('#view-demand');
    var s = RSApp.app.data.schedule;
    if (!s) {
      // 空态自带按钮：失败后用户不必去别处找入口（onclick 与 onConfig 里的那个语义相同）
      host.innerHTML = '<div class="empty">尚未解析需求计划表。<br>' +
        '<button class="tlb" id="rs-dm-load" style="margin-top:6px">◫ 解析 10 万行需求计划表</button></div>';
      RSUtil.$('#rs-dm-load').onclick = function () { RSApp.loadSchedule().then(function () { render(); }); };
      return;
    }
    var h = '';   // 与其它视图一致：内存拼串 + 末尾一次 innerHTML

    /* ------------------------------------------------ ① 计划表元信息 KPI */
    // "空行 60000 / 有效 40000"是这张表最反直觉的地方（文件有 10 万行但只有 4 万条需求），
    // 所以把 rows/blank/skipped 三个数并排放在最前面，并在下面用 s.blankLines 解释原因。
    h += '<div class="ana-title">需求计划表</div>';
    h += RSChart.kpis([
      { label: '文件', value: s.file, small: true },
      { label: '文件大小', value: RSUtil.bytes(s.sizeBytes) },
      { label: '有效数据行', value: RSUtil.num(s.rows) },
      { label: '空行', value: RSUtil.num(s.blank) },
      { label: '无效行', value: RSUtil.num(s.skipped) },
      // 到达时刻范围用 HH:MM:SS 显示（引擎时间轴就是仿真秒）
      { label: '到达时刻范围', value: RSUtil.hms(s.arrivalRange[0]) + ' … ' + RSUtil.hms(s.arrivalRange[1]), small: true },
      { label: '平均最大等待容忍', value: RSUtil.num(s.avgMaxWaitTime, 1) + ' s' },
      { label: '平均最大换乘次数', value: RSUtil.num(s.avgMaxTransferCount, 2) },
      { label: '解析耗时', value: RSUtil.num(s.parseSeconds, 2) + ' s' },
      // badStation：站号越界（不在 1..20）但仍被计入统计的行数 —— 数据质量探针
      { label: '越界站 ID 行', value: RSUtil.num(s.badStation) }
    ]);
    // 只回显列名，方便对照 CSV；空行数的解释在 docs/界面口径与能力边界.md。
    h += '<div class="ana-note">列：' + RSUtil.esc((s.header || []).join(' · ')) + '</div>';

    /* ------------------------------------------------ ② 分时到达曲线 */
    // 直方图的键是字符串（JSON 对象键），必须先转数字再排序，否则 "1000" 会排在 "200" 前面。
    var bins = Object.keys(s.arrivalHistogram).map(Number).sort(function (a, b) { return a - b; });
    // ticks 直接就是桶起始秒（因为分桶等宽，RSChart.line 的横轴是仿真秒）
    var ticks = bins.map(function (b) { return b; });
    var vals = bins.map(function (b) { return s.arrivalHistogram[String(b)]; });
    h += '<div class="ana-title">分时到达需求<span class="ana-note">柱=每 900s 阶段总量 · 线=每 100s 到达人数 · 峰值 T=' +
         RSUtil.hms(s.peakBin) + '（' + RSUtil.num(s.arrivalHistogram[String(s.peakBin)]) + ' 人）</span></div>';
    // 【第二代】把"到达曲线"和"阶段总量"叠到一张图（双轴组合图）：
    //   柱子回答"哪些阶段需求大"（与 ⑱ 宏观推演的阶段口径一致），
    //   折线回答"峰落在哪一分钟"。原来只有一条线，看不出阶段边界。
    h += '<div class="chart-card"><div class="cc-body"><div class="chart-box h300" id="rs-dm-arrival"></div></div></div>';

    /* ------------------------------------------------ ③ 各站起/终点量级 */
    // 行数由站号范围决定（不是写死的 20），缺站号用 0 补齐，保证条形图行序与站号一致。
    var stMin = s.odMatrix.stationMin, stMax = s.odMatrix.stationMax;
    var rows = [];
    for (var i = stMin; i <= stMax; i++) {
      rows.push({
        label: '站 ' + i,
        a: s.byStartStation[String(i)] || 0,     // 作为起点（蓝）
        b: s.byDestStation[String(i)] || 0       // 作为终点（橙）
      });
    }
    /* 各站起/终点：改成"净差值"图。
       原来画两根并列长条（起点 2000 / 终点 2015），前 90% 的柱长完全一样、没有信息量，
       差异只体现在柱端那几像素。真正要回答的是"这个站净产生客流还是净吸引客流"，
       所以只画差值（终点 − 起点），零轴居中：向左=净始发、向右=净到达，绝对值放 tooltip。 */
    var netCats = [], netDelta = [], netStart = [], netDest = [];
    for (var j = stMin; j <= stMax; j++) {
      var a0 = s.byStartStation[String(j)] || 0, b0 = s.byDestStation[String(j)] || 0;
      netCats.push('站 ' + j);
      netDelta.push(b0 - a0);
      netStart.push(a0);
      netDest.push(b0);
    }
    var maxAbs = 0, iOrigin = 0, iDest = 0;
    netDelta.forEach(function (v, i) {
      if (Math.abs(v) > Math.abs(netDelta[maxAbs])) maxAbs = i;
      if (v < netDelta[iOrigin]) iOrigin = i;
      if (v > netDelta[iDest]) iDest = i;
    });
    h += '<div class="ana-title">各站净需求（终点 − 起点）' +
         '<span class="ana-note">向左＝净始发（产生客流）· 向右＝净到达（吸引客流）· 单位：人</span></div>';
    h += '<div class="chart-box h300" id="rs-dm-netod"></div>';
    h += '<div class="ana-hint">净始发最多：<b>' + RSUtil.esc(netCats[iOrigin]) + '</b>（' +
         RSUtil.num(netDelta[iOrigin]) + ' 人）· 净到达最多：<b>' + RSUtil.esc(netCats[iDest]) + '</b>（+' +
         RSUtil.num(netDelta[iDest]) + ' 人）。全站起终点量级接近说明这份需求计划是"均衡型"，' +
         '图上能看出的就是这点差异。</div>';

    /* ------------------------------------------------ ④ OD 需求矩阵 */
    // 行=起点、列=终点；只覆盖"数据里出现过的站号"区间，避免画出大片全 0 的行列。
    var labels = [];
    for (var k = stMin; k <= stMax; k++) labels.push(k);
    h += '<div class="ana-title">OD 需求矩阵<span class="ana-note">行 = 起点站，列 = 终点站，单元格 = 需求人数</span></div>';
    h += '<div class="ana-scroll">' + RSChart.heat({
      // corner 里的反斜杠是"起点\终点"的转义写法（JS 字符串里需双写）
      matrix: s.odMatrix.matrix, labels: labels, corner: '起点\\终点', rgb: [10, 36, 106]
    }) + '</div>';

    /* ------------------------------------------------ ⑤ 等待容忍与换乘分布 */
    // 两个直方图同样先把字符串键转数字并排序，再交给 RSChart.bars（离散分箱）。
    var wh = Object.keys(s.waitHistogram).map(Number).sort(function (a, b) { return a - b; });
    var th = Object.keys(s.transferHistogram).map(Number).sort(function (a, b) { return a - b; });
    h += '<div class="ana-flex" data-rgroup="auto" data-rdir="row" data-rmin="240,240"><div class="ana-col">' +
         '<div class="ana-title">最大等待容忍分布<span class="ana-note">每 60 s 一档</span></div>' +
         '<div class="ana-scroll">' + RSChart.bars({
           // 标签写成区间 "60–119"，比只写桶起点更容易读懂（桶宽固定 60s）
           items: wh.map(function (b) { return { label: b + '–' + (b + 59), value: s.waitHistogram[String(b)], color: '#12a5a5' }; }),
           width: Math.max(420, wh.length * 92), height: 200
         }) + '</div></div><div class="ana-col">' +
         '<div class="ana-title">最大换乘次数分布</div>' +
         '<div class="ana-scroll">' + RSChart.bars({
           // 换乘次数的键本身就是完整取值（0/1/2…），所以标签不加区间
           items: th.map(function (b) { return { label: b + ' 次', value: s.transferHistogram[String(b)], color: '#6a1b9a' }; }),
           width: Math.max(320, th.length * 88), height: 200
         }) + '</div></div></div>';

    host.innerHTML = h;
    // 到达需求组合图：柱 = 每 900s 阶段总量，线 = 每 100s 到达人数（双轴）。
    // 阶段边界按 900s 切（与 stationFlow / ⑱ 的阶段口径一致），不是前端随便分组。
    var arrBox = document.getElementById('rs-dm-arrival');
    if (arrBox && window.RSChart2 && ticks.length) {
      var SEC = 900;
      var stageSum = {};
      ticks.forEach(function (b, i) {
        var k = Math.floor(b / SEC);
        stageSum[k] = (stageSum[k] || 0) + (vals[i] || 0);
      });
      var barData = Object.keys(stageSum).map(Number).sort(function (a, b) { return a - b; })
        .map(function (k) { return [k * SEC, stageSum[k]]; });
      var lineData = ticks.map(function (b, i) { return [b, vals[i] || 0]; });
      RSChart2.mount(arrBox, RSChart2.optCombo({
        xMin: 0, xMax: ticks[ticks.length - 1] + 100,
        bars: [{ name: '阶段到达总量（900s）', data: barData, color: '#93c5fd' }],
        lines: [{ name: '每 100s 到达人数', data: lineData, color: '#2563eb' }],
        barName: '人 / 阶段', lineName: '人 / 100s'
      }));
    }
    // 净需求图：零轴居中的差值条（向左=净始发，向右=净到达）。
    // 绝对值（起点/终点各多少人）不再画成两根长条，而是放进 tooltip 与下方一句话里。
    var odBox = document.getElementById('rs-dm-netod');
    if (odBox && window.RSChart2) {
      RSChart2.mount(odBox, RSChart2.optBars({
        cats: netCats, horizontal: true,
        name: '净需求（终点 − 起点，人）',
        data: netDelta.map(function (v, i) {
          return { value: v, color: v >= 0 ? '#f59e0b' : '#2563eb' };
        }),
        label: true, labelFmt: function (p) { return (p.value > 0 ? '+' : '') + p.value; }
      }));
    }
    // 宽表（OD 矩阵 20×20）渲染完成后统一排期测量宽度，超宽时由 TableFit 加滚动提示
    TableFit.scheduleAll(host);
  }

  return view;
})();
