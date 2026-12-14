/* ============================================================================
   viewStation.js —— ⑦ 车站与门洞（C 原型：时间序列 + 门洞时序）
   数据源：
     · series.json  —— 引擎逐（采样）刻的各站队列/在站人数（tf_export.cpp 采样）
     · stations     —— 仿真结束时的各站快照与门洞三态/车门负载
     · trace        —— 若该站有轨迹，额外给出门洞三态时序与列车停站窗口
   ============================================================================ */

/* ============================================================================
   viewStation.js —— 补充说明：分层位置 / 依赖 / 数据结构 / 注意事项
   ----------------------------------------------------------------------------
   【文件定位】
     运行监控与列车运行两组的整页分析型视图：main.js 的 RS_VIEW_META 中
     key='station'、编号 ⑨「车站与门洞」；本文件上方的「⑦」是上一版布局的遗留编号，
     本版编号一律以 RS_VIEW_META 为准。
     它实现的是「整页分析型」原型（不是 viewFactory.js 的「列表 + 详情」原型 A），
     所以自己实现 onConfig/onShow/onHide/setSize/render 五个生命周期钩子。
     注意：main.js 的切换逻辑只调 setSize → onShow → render（离开时调 onHide），
     **不会**主动调 onConfig；因此各视图都要在 onShow 里自己补调一次 onConfig，
     并用 data-built 哨兵保证「DOM 只建一次、用户填过的输入不被重置」。

   【要解决的问题】
     「每一刻有多少人在站」有两个不可互相替代的观察层次：
       · 逐刻时间序列（引擎按 seriesStep 采样）—— 看趋势、找峰值与峰值时刻；
       · 仿真结束时刻的末态快照 —— 看四条队列（站外 / 候车 / 下车 / 离站）与门洞三态的定格值。
     二者数据源不同，所以 load() 用 Promise.all 并发取回，再交给两个纯渲染函数落 DOM。
     门洞三态是「离散状态的变化点」而不是连续量，用折线画会骗人，故单独做成变化点列表。

   【依赖的全局对象】
     RSUtil    文本净化与格式化：esc() 必须包住所有来自引擎的文本，num()/hms() 统一量纲。
     API       API.series(metric, stations) 与 API.stations()（口径见 api.js 的接口表）。
     RSChart   kpis() 画顶部指标行、line() 画多站折线；颜色不再自己写常量。
     TableFit  scheduleAll(host)：宽表渲染完必须排队做一次列宽适配。
     RSApp     RSApp.app.traces（已导出轨迹的站台清单，来自 trace_index）
               与 RSApp.app.getTrace(station)（带 traceCache 的轨迹取数，单个 trace_*.json 约 3MB）。

   【关键数据结构】
     API.series 返回 { ok, metric, step, ticks:[仿真秒…], stationCount:20,
                       series:[{ station:1..20, values:[与 ticks 等长的整数…] }] }
       · values[i] 是 ticks[i] 时刻该站的指标值；
       · 「站台筛选」文本框由后端解析：只认纯数字 token，'all'、空串、字母一律忽略，
         即解析不出内容就等价于不筛选（见 engine_host.py:series_data）。
     API.stations 返回每站末态快照（engine_host.py:station_list）：
       · id 1..20 / entranceQueue / waitingQueue / alightingQueue / leavingQueue / poolCount；
       · doorState = [左, 右]，0 封堵 / 1 列车处理下车中 / 2 列车处理上车中
         （与引擎 DoorCorridorState、chart.js 的 PALETTE.door 对齐）；
       · doorLoad、alightLoad 都是 [side][k]：side 0 = 左（上行）、1 = 右（下行），
         k = 0..7 共 8 个门洞（引擎 PLATFORM_DOOR_COUNT = 8，左右合计 16 个门洞通道）；
         corridorBusy = [左, 右] 是两侧走廊当前占用人数。
       · 后端还附带 peakPool/meanPool/peakAt/hasTrace（由时间序列补出，因为末态快照几乎全空），
         本视图当前未展示这些字段。
     trace 的 doorRuns = { tick:[…], left:[…], right:[…] }，三个数组等长：
       下标 i 表示「第 i 次门洞状态变化发生在 tick[i]，此后左侧 = left[i]、右侧 = right[i]」，
       值域即上面的三态编码。轨迹元信息（station/startTick/endTick/step/passengerCount）在 traces 里。

   【注意事项】
     1. 引擎是批处理内核：本视图不轮询，也没有暂停/单步/倍速（引擎无 IPC，不可被外部驱动）。
     2. doorOpen 指标是位掩码（1=左 2=右 3=双侧），不是人数，读图时要按「状态值」而不是规模解读。
     3. 轨迹区是「先出表壳、再逐站异步填内容」的两段式渲染：3MB 级的 trace 不适合首屏串行拉取，
        且每行填充彼此独立 —— 某站失败只是该行保持占位文案，不影响其它行与整表。
     4. 站号恒为 1..20（引擎 LINE_STATION_COUNT = 20，线路拓扑硬编码），不存在其它线路。
   ============================================================================ */
var ViewStation = (function () {
  // 查询条件（用户输入）：跨「切走再切回」保留，所以放在闭包里而不是从 DOM 读初值。
  // metric 取值必须是下列 METRICS 的键 —— 后端对未知指标直接返回 {ok:false}（会顶掉整个折线区）。
  var state = { metric: 'pool', stations: '' };
  // 最近一次取回的响应（series / stations 两份），供 setSize() 在窗口尺寸变化时重画而无需重取。
  var cache = {};

  // 指标字典：键 ↔ 引擎 series.data 的六个矩阵名（tf_export.cpp 的 sNames），改键名会直接取不到数。
  var METRICS = {
    pool: '站台在场人数',
    waiting: '站台候车队列',
    entrance: '站外排队（进站前）',
    leaving: '离站队列',
    alighting: '下车队列',
    doorOpen: '门洞开放位（1=左 2=右 3=双侧）'
  };

  var view = {
    /**
     * 首次装配：一次性建出视图骨架 DOM、填好指标下拉框，并绑定「刷新」按钮。
     * @param {Object} app 主控对象。本视图实际只依赖全局 RSApp/API，未从 app 读字段。
     * @returns {void}
     * 副作用：改写 #view-station 的 innerHTML；随后用 RSUtil.$ 解析出 #rs-st-go 并挂 onclick。
     * 幂等：以 host 上的 data-built 属性做哨兵 —— 重复进入不会重建表单
     *       （重建会把用户刚填的指标/站台筛选重置回默认值，且会叠加事件监听）。
     * 边界：host 不存在（HTML 里没有 #view-station）时整段跳过，静默不做任何事。
     */
    onConfig: function (app) {
      var host = document.querySelector('#view-station');
      if (host && !host.getAttribute('data-built')) {
        host.setAttribute('data-built', '1');
        // 下拉选项由 METRICS 生成，保证「界面上能选的指标」与「后端支持的指标」同一份来源。
        var opts = '';
        Object.keys(METRICS).forEach(function (k) {
          opts += '<option value="' + k + '"' + (k === state.metric ? ' selected' : '') + '>' + METRICS[k] + '</option>';
        });
        host.innerHTML =
          '<div class="ana-title">车站与门洞</div>' +
          '<div class="frm">' +
          '<div class="fld"><label>指标</label><select id="rs-st-metric">' + opts + '</select></div>' +
          '<div class="fld"><label>站台筛选</label><input type="text" id="rs-st-stations" placeholder="如 5,12,17（空=全部）"></div>' +
          '<button class="tlb" id="rs-st-go">刷新</button>' +
          '</div>' +
          // 折线区与快照区分成两个容器：加载态只覆盖折线区，快照区保持上一次的内容不闪白。
          '<div id="rs-st-ts"><div class="empty">正在加载…</div></div>' +
          '<div id="rs-st-snap"></div>';
        RSUtil.$('#rs-st-go').onclick = function () {
          // 三个输入一次性快照进 state，再清 cache 强制重取（只改 DOM 值不会触发任何重取）。
          state.metric = RSUtil.$('#rs-st-metric').value;
          state.stations = RSUtil.$('#rs-st-stations').value;
          cache = {};
          load();
        };
      }
    },
    /**
     * 每次切到本视图（或被别处 dispatch）时调用。
     * @param {Object} app 主控对象
     * @returns {void}
     * 副作用：补调 onConfig（main.js 不会替视图调它）、拉两份数据、重绘两块 DOM。
     * 取舍：这里刻意**不**复用 cache —— 车站快照会随「再跑一次引擎」而变，
     *       而本视图的取数是后端聚合好的矩阵（便宜），所以每次进来都重取以保证不过期。
     */
    onShow: function (app) { this.onConfig(app); load(); },
    /** 离开视图：无定时器 / 无订阅需要清理，保留空实现以符合统一生命周期 */
    onHide: function () { },
    /**
     * 面板尺寸变化时的重绘钩子（由 main.js 的 resizeAll → setSize 调用）。
     * @returns {void}
     * 只重画折线：图表宽度是按容器 clientWidth 现算的，尺寸变了必须重算；
     * 且这里**不**重新取数、也不重画快照表（表宽由 TableFit 自己处理）。
     */
    setSize: function () { if (cache.series) paintSeries(); },
    /** 布局统一重绘入口：本视图数据不随其它视图变化，重绘只在 onShow/交互时发生，故空实现 */
    render: function () { }
  };

  /* ---------------------------------------------------------------- 取数 */
  /**
   * 并发取「逐刻时间序列」与「各站末态快照」，成功后重绘两块 DOM。
   * @returns {void}
   * 副作用：改写 #rs-st-ts（加载态/错误态）并触发 paintSeries()、paintSnapshot()。
   * 调用方：onShow（每次进入）与「⟳ 刷新」按钮。
   * 错误处理是两条独立分支，不能合并：
   *   · HTTP 200 + {ok:false} → 业务软失败（如指标名不被后端识别），展示后端给的 error 文案；
   *   · Promise 被 reject → 网络/超时硬失败，展示 e.message。
   * 注意：只有 series 的失败会被显式提示；stations 失败时 paintSnapshot() 内部自行跳过（见下）。
   */
  function load() {
    var host = document.getElementById('rs-st-ts');
    if (host) host.innerHTML = '<div class="empty">正在加载…</div>';
    // 两个请求并发而不是串行：stations() 内部还要读一次时间序列算峰值，串行会白等一个 RTT。
    Promise.all([
      API.series(state.metric, state.stations),
      API.stations()
    ]).then(function (r) {
      // ok === false 是后端的「业务软失败」约定（HTTP 仍是 200），必须显式判断，否则会把空表当成功画。
      if (r[0].ok === false) { host.innerHTML = '<div class="empty err">' + RSUtil.esc(r[0].error) + '</div>'; return; }
      cache.series = r[0];
      cache.stations = r[1];
      paintSeries();
      paintSnapshot();
    }, function (e) {
      if (host) host.innerHTML = '<div class="empty err">加载失败：' + RSUtil.esc(e.message) + '</div>';
    });
  }

  /* ---------------------------------------------------------- 折线区渲染 */
  // 多站折线用的固定色序：按 series 下标循环取色，避免同一张图里出现同色曲线。
  // （这里不复用 RSChart.PALETTE.series 是有意的：本项目最多 20 站同时上屏，需要 20 个可区分色。）
  var COLORS = ['#0a246a', '#1f6fd0', '#12a5a5', '#2f9e44', '#d97b1f', '#c02a2a', '#6a1b9a', '#8a6d1a',
                '#0a8f2a', '#b03060', '#00838f', '#5d4037', '#455a64', '#827717', '#4a148c', '#bf360c',
                '#1b5e20', '#01579b', '#33691e', '#880e4f'];

  /**
   * 用 cache.series 重绘「多站指标折线 + 峰值汇总表」。
   * @returns {void}
   * 副作用：改写 #rs-st-ts 的 innerHTML；末尾交给 TableFit 做列宽适配。
   * 边界：host 或 cache.series 缺失时直接返回（例如只改了筛选还没成功取数）。
   * 说明：宽度按容器 clientWidth 现算（下限 520px），所以窗口缩放后必须重画 —— 见 setSize()。
   */
  function paintSeries() {
    var host = document.getElementById('rs-st-ts');
    if (!host || !cache.series) return;
    var sr = cache.series;
    // 站号 → 系列名/颜色的映射只在这一处做，后面的表格与图表共用同一份 series 数组。
    var series = sr.series.map(function (x, i) {
      return { name: '站 ' + x.station, color: COLORS[i % COLORS.length], values: x.values };
    });
    // 图表宽度跟面板走（ECharts 自适应，不再需要手算像素宽度）。
    var h = '';
    h += RSChart.kpis([
      { label: '指标', value: METRICS[sr.metric] || sr.metric, small: true },
      { label: '采样间隔', value: RSUtil.num(sr.step) + ' 刻' },
      { label: '采样点数', value: RSUtil.num((sr.ticks || []).length) },
      { label: '覆盖站台', value: sr.series.length + ' / ' + sr.stationCount }
    ]);
    // 【第二代】折线图从"手绘 SVG"换成 ECharts：
    //   · 20 条 × 1100 点用 canvas 画，滚动/缩放不卡；
    //   · 十字准线 + 图例可点选（隐藏某条线），这是 SVG 版没有的交互；
    //   · 与 ⑱⑲⑳ 的图共用同一套主题与提示框样式，观感统一。
    h += '<div class="chart-box h300" id="rs-st-echart"></div>';
    if (!window.RSChart2) h += '<div class="ana-hint">图表组件未加载，下方表格仍可用。</div>';
    // 【小倍数（small multiples）】
    // 原来这里是"20 站 × 5 列"的峰值表 + 一条 6 站叠线：表格要逐行读，叠线看不出形状。
    // 改成 Tufte 的小倍数：20 个迷你图并排、**共享同一纵轴**，峰位/形状/量级一眼可比；
    // 数字只保留峰值（其余均值/末值退到抽屉里的表格），点击格子直接切到该站。
    var allMax = 0;
    sr.series.forEach(function (x) { x.values.forEach(function (v) { if (v > allMax) allMax = v; }); });
    if (!allMax) allMax = 1;
    var nT = (sr.ticks || []).length || 1;
    var CAP = 270;   // 站台安全容量（界面口径，与 ③ 的热力条一致）
    h += '<div class="ana-title">各站曲线（小倍数）<span class="ana-note">同一纵轴 · 峰值标在右上 · 点格子切到该站</span></div>';
    h += '<div class="sm-grid">';
    sr.series.forEach(function (x) {
      var w = 132, hh = 30, mx = 0, at = 0, sum = 0;
      var pts = [];
      for (var i = 0; i < x.values.length; i++) {
        var v = x.values[i];
        if (v > mx) { mx = v; at = sr.ticks ? sr.ticks[i] : i; }
        sum += v;
        var px = (i / Math.max(1, nT - 1)) * w;
        var py = hh - (v / allMax) * (hh - 3) - 1;
        pts.push(px.toFixed(1) + ',' + py.toFixed(1));
      }
      var ratio = mx / CAP;
      var hot = ratio >= 0.8;
      h += '<button class="sm-cell" data-station="' + x.station + '" title="站 ' + x.station +
           ' · 峰值 ' + mx + ' 人（占安全容量 ' + Math.round(ratio * 100) + '%）· 点此切到该站">' +
           '<span class="sm-h"><b>站 ' + x.station + '</b>' + (hot ? '<i class="sm-hot"></i>' : '') +
           '<span class="sm-v">' + mx + '</span></span>' +
           '<svg class="sm-svg" viewBox="0 0 ' + w + ' ' + hh + '" preserveAspectRatio="none" aria-hidden="true">' +
           '<polyline fill="none" stroke="' + (hot ? '#ef4444' : '#2563eb') + '" stroke-width="1.3" points="' +
           pts.join(' ') + '"/></svg></button>';
    });
    h += '</div>';
    // 精确数值退到抽屉：柱图/迷你图看形状，表格只在需要读数时展开
    if (sr.series.length > 1) {
      h += '<details class="drawer" style="margin-top:8px"><summary>各站峰值 / 均值 / 末值（表格）' +
           '<span class="d-note">小倍数显示趋势，表格提供精确值</span></summary><div class="d-body">' +
           '<div class="ana-scroll"><table class="tbl"><thead><tr>' +
           '<th>站台</th><th>峰值</th><th>峰值时刻</th><th>均值</th><th>末值</th></tr></thead><tbody>';
      sr.series.forEach(function (x) {
        var mx2 = 0, at2 = 0, sum2 = 0;
        for (var i = 0; i < x.values.length; i++) {
          if (x.values[i] > mx2) { mx2 = x.values[i]; at2 = sr.ticks[i]; }
          sum2 += x.values[i];
        }
        h += '<tr><td class="c">站 ' + x.station + '</td><td><b>' + mx2 + '</b></td><td>' + RSUtil.hms(at2) + '</td>' +
             '<td>' + (x.values.length ? (sum2 / x.values.length).toFixed(1) : '—') + '</td>' +
             '<td>' + (x.values.length ? x.values[x.values.length - 1] : '—') + '</td></tr>';
      });
      h += '</tbody></table></div></div></details>';
    }
    host.innerHTML = h;
    // 点小倍数格子 → 切到该站（与左侧"站台"下拉同一条路径，避免两套选中逻辑）
    Array.prototype.forEach.call(host.querySelectorAll('.sm-cell'), function (el) {
      el.addEventListener('click', function () {
        var st = Number(this.getAttribute('data-station'));
        if (st >= 1 && window.RSApp && RSApp.selectStation) RSApp.selectStation(st);
      });
    });
    // 图：多站指标曲线（ECharts）。
    // 【为什么要限条数】20 条曲线叠在一张图上是一团"面条"，看不出任何东西；
    // 这里按峰值取前 6 条上色画线，其余站在下方表格里仍可查（表格是全量）。
    // 用户若在"站台筛选"里只选了 3–5 站，则原样全画。
    var box = document.getElementById('rs-st-echart');
    if (box && window.RSChart2) {
      var ticks = sr.ticks || [];
      var drawn = series.slice();
      var truncated = false;
      if (drawn.length > 8) {
        drawn = drawn.map(function (s) {
          var mx = 0;
          for (var i = 0; i < s.values.length; i++) if (s.values[i] > mx) mx = s.values[i];
          return { s: s, mx: mx };
        }).sort(function (a, b) { return b.mx - a.mx; }).slice(0, 6)
          .map(function (x) { return x.s; });
        truncated = true;
      }
      RSChart2.mount(box, RSChart2.optLine({
        x: ticks, xType: 'value', xMin: ticks.length ? ticks[0] : 0,
        xMax: ticks.length ? ticks[ticks.length - 1] : 0,
        series: drawn.map(function (s) {
          return { name: s.name, data: s.values, color: s.color, width: 1.4, smooth: false };
        }),
        yName: METRICS[sr.metric] || sr.metric,
        legend: true,
        valueFormatter: function (v) { return Math.round(v); }
      }));
      if (truncated) {
        var tip = document.createElement('div');
        tip.className = 'ana-hint';
        tip.textContent = '本图只叠画峰值前 6 的站（' + drawn.map(function (s) { return s.name; }).join('、') +
          '）以免"面条图"；全部 ' + series.length + ' 站的形状见上方小倍数网格，精确数字见抽屉里的表格。';
        box.parentNode.insertBefore(tip, box.nextSibling);
      }
    }
    // 渲染后再做列宽适配（必须在 innerHTML 之后，否则量不到真实宽度）。
    TableFit.scheduleAll(host);
  }

  /* -------------------------------------------------------- 快照区渲染 */
  /**
   * 用 cache.stations 重绘「末态快照表」与「门洞三态时序」两块内容。
   * @returns {void}
   * 副作用：改写 #rs-st-snap；并对每个有轨迹的站台发起一次 getTrace()，异步回填表格单元格。
   * 边界：host 或 cache.stations 缺失、或 stations 是 {ok:false} 时直接返回（不覆盖已有内容）。
   * 无轨迹时：只画快照表并给出「怎么才能有轨迹」的指引（去 ⑫ 跑引擎时指定轨迹站台），
   *           而不是留一片空白 —— 空白会被误读成「加载失败」。
   */
  function paintSnapshot() {
    var host = document.getElementById('rs-st-snap');
    if (!host || !cache.stations || cache.stations.ok === false) return;
    var list = cache.stations.stations || [];
    // 门洞三态文案：下标即引擎 DoorCorridorState（0/1/2），与 chart.js 的 PALETTE.doorName 同义。
    var doorName = ['封堵', '下车中', '上车中'];
    var h = '<div class="ana-title">车站快照<span class="ana-note">仿真结束时刻</span></div>';
    h += '<div class="ana-scroll"><table class="tbl"><thead><tr><th>站</th><th>在站人数</th><th>候车队列</th><th>站外排队</th>' +
         '<th>下车队列</th><th>离站队列</th><th>门洞 左/右</th><th>走廊占用 左/右</th>' +
         '<th class="l">左(上行)各门等待</th><th class="l">右(下行)各门等待</th><th class="l">左各门离站</th><th class="l">右各门离站</th>' +
         '</tr></thead><tbody>';
    list.forEach(function (s) {
      h += '<tr><td class="c"><b>' + s.id + '</b></td><td>' + s.poolCount + '</td><td>' + s.waitingQueue + '</td>' +
           '<td>' + s.entranceQueue + '</td><td>' + s.alightingQueue + '</td><td>' + s.leavingQueue + '</td>' +
           // doorState 是 [左,右]；corridorBusy 缺失时（老数据集）退化成 "—" 而不是显示 undefined。
           '<td class="c">' + doorName[s.doorState[0]] + ' / ' + doorName[s.doorState[1]] + '</td>' +
           '<td class="c">' + (s.corridorBusy ? (s.corridorBusy[0] + ' / ' + s.corridorBusy[1]) : '—') + '</td>' +
           // doorLoad/alightLoad 的结构是 [side][8]，side 0=左(上行)、1=右(下行)，交给 arr() 压成一行文本。
           '<td class="l mono" style="font-size:11px">' + arr(s.doorLoad && s.doorLoad[0]) + '</td>' +
           '<td class="l mono" style="font-size:11px">' + arr(s.doorLoad && s.doorLoad[1]) + '</td>' +
           '<td class="l mono" style="font-size:11px">' + arr(s.alightLoad && s.alightLoad[0]) + '</td>' +
           '<td class="l mono" style="font-size:11px">' + arr(s.alightLoad && s.alightLoad[1]) + '</td>' +
           '</tr>';
    });
    h += '</tbody></table></div>';
    h += '<div class="ana-title">门洞三态时序（有轨迹数据的站台）</div>';
    // 轨迹清单来自全局启动数据（trace_index），不依赖本视图的两次取数，所以能在这里同步判断。
    var traces = (RSApp.app.traces || []);
    if (!traces.length) {
      h += '<div class="empty">当前数据集没有站台轨迹；运行引擎时指定轨迹站台后可见。</div>';
      host.innerHTML = h;
      return;
    }
    h += '<div class="ana-scroll"><table class="tbl"><thead><tr><th>站台</th><th>窗口</th><th>变化点数</th>' +
         '<th class="l">门洞三态变化点（时刻:左/右）</th></tr></thead><tbody>';
    // 两段式渲染的第一段：先把表壳（含每行的占位单元格 id）写出去，用户立刻看到结构。
    var pending = traces.length;
    traces.forEach(function (t, idx) {
      var rowId = 'rs-st-door-' + t.station;
      h += '<tr><td class="c">站 ' + t.station + '</td><td class="c">' + t.startTick + '…' + t.endTick + '</td>' +
           '<td class="c" id="' + rowId + '-n">…</td><td class="l mono" style="font-size:11px" id="' + rowId + '">加载中…</td></tr>';
    });
    h += '</tbody></table></div>';
    host.innerHTML = h;
    TableFit.scheduleAll(host);
    // 第二段：逐站异步拉取 trace 并只回填本行两个单元格（用 id 定位，不用重排整表）。
    traces.forEach(function (t) {
      RSApp.app.getTrace(t.station).then(function (tr) {
        // 单站失败/缺数据时静默跳过：该行保持占位文案，其它行不受影响。
        if (!tr || tr.ok === false) return;
        var dr = tr.doorRuns, parts = [];
        // 只渲染前 40 个变化点：一站可能有成百上千次门洞开合，全量铺开会把表格撑成几十屏。
        for (var i = 0; i < dr.tick.length && i < 40; i++) {
          // 格式「时刻:左/右」，例 350:2/0 = 该刻左侧开始上车、右侧封堵。
          parts.push(dr.tick[i] + ':' + dr.left[i] + '/' + dr.right[i]);
        }
        var e = document.getElementById('rs-st-door-' + t.station);
        var en = document.getElementById('rs-st-door-' + t.station + '-n');
        // 用 textContent 而不是 innerHTML：这三个数组都是引擎数值，但保持「非必要不拼 HTML」的一贯做法。
        if (e) e.textContent = parts.join('  ') + (dr.tick.length > 40 ? ' …' : '');
        // 变化点数显示真实总数（dr.tick.length），不是被截断后的 40。
        if (en) en.textContent = String(dr.tick.length);
      });
    });
  }

  /* ---------------------------------------------------------- 单元格小工具 */
  /**
   * 把「每侧 8 个门洞」的数组压成一行可读文本。
   * @param {number[]|null|undefined} a 形如 [3,0,5,0,0,0,0,0] 的门洞负载数组；可能为空（老数据集）
   * @returns {string} 全 0 时返回 "全 0"（比一串 0/0/0/0 更好读）；空数组/空值返回 "—"；否则返回 "3/0/5/…"
   * 说明：不区分「空数组」与「null」，二者对读者都是「没有数据」。
   */
  function arr(a) {
    if (!a) return '—';
    // Math.max.apply 展开传参：8 个元素，不存在参数长度上限风险。
    var mx = Math.max.apply(null, a);
    if (mx === 0) return '全 0';
    return a.join('/');
  }

  return view;
})();
