/* ============================================================================
   viewFlow.js —— ⑩ 客流构成（C 原型）
   数据源：test01 引擎 Passenger 全表（离线聚合，避免把 4 万条明细拉到前端计算）
   ----------------------------------------------------------------------------
   【编号口径】
     标题里的「⑩」沿用上一版前端的视图编号；本代 main.js RS_VIEW_META 里本视图是
     「⑬ 客流构成」（key = `flow`，容器 #view-flow），而 ⑩ 是「仿真配置与扰动」。
     两处指的是同一个视图实现，后文提到编号一律以 RS_VIEW_META 为准。

   【文件定位】
     中栏 MDI 的 #view-flow 面板，C 原型（整页分析型）：自己实现完整生命周期，不套 viewFactory。
     它是 16 个视图里唯一不为主数据发请求的一个 —— 客流聚合在引擎导出 dataset.json 时就已经算好了
     （tf_export.cpp 遍历一次 sim.Passengers 生成 flow 段），本页直接消费 app.data.overview.flow。
     只有「末态各站在站人数」这一段需要补一次 API.stations() -> GET /api/stations。

   【要解决的问题】
     引擎侧已经做过一次全量扫描，前端再拉 4 万条明细自己聚合属于重复劳动，而且会拖慢首屏。
     所以本页的定位是「把引擎既有字段摆成可读的分布」：状态构成、起终站量级、等待与行程分档、弃乘原因。
     上一版前端这一页是「OD 矩阵 / 换乘走行 / 站台拥挤度 / 闸机瓶颈」，这些派生量在本代引擎里不存在，
     页面末尾必须把这条边界写明，避免读者以为「没显示 = 数据为 0」。

   【关键数据结构】
     app.data.overview.flow（dataset.json 的 flow 段，全部是引擎原样口径）：
     · byStatus         末态乘客状态直方图 { "状态码": 人数 }，状态码为引擎 PassengerStatus 0..13
     · byStartStation   以站号为键的「起始站」计数（引擎 Passenger::StartStationID）
     · byDestStation    以站号为键的「目标站」计数（引擎 Passenger::DestinationStationID）
     · waitHistogram    总等待时间直方图，桶宽 60 s（引擎按 (w 除以 60) 取整再乘 60 分桶）
     · travelHistogram  总行程时间直方图，桶宽 120 s（引擎按 (tt 除以 120) 取整再乘 120 分桶）
     · abandonReasons   弃乘原因文本 -> 人数（引擎 Passenger::AbandonReason 原样字符串）
     cache.stations = GET /api/stations 的 stations[]，本页只用 poolCount（仿真末态的在站人数；
     该接口的 note 已说明 peakPool / meanPool 才是从逐刻时间序列取的峰值与均值）
     cache.meta = overview.meta，用 stationCount 决定「起终站」段画几个站（默认 20）

   【注意事项】
     1. paint() 不接收 app 参数，而是直接读全局 RSApp.app —— 因此本文件必须在 main.js 之后加载。
        这是本文件唯一的外部耦合点，改动这里时要连带检查 main.js 的加载顺序。
     2. abandonReasons 的键是自由文本，且带动态秒数（例如「等待超时（最大等待时间137秒）」），
        所以条目可能上百、一条一档；本页对它只做表格 + 占比，不做图表。
     3. 末态车站快照是「后到」的（API.stations 异步），因此本页会渲染两次：
        第一次不含快照段，快照回来后补上；宁可先出内容也不让整页空等。
     4. onStation 钩子在本视图其实是空转：main.js 只在当前视图实现了该钩子时调用它
        （真实消费者是 ② 站台微观回放 / ⑦ 车站上下车动画），本页不依赖「当前选中站」。
   ============================================================================ */
var ViewFlow = (function () {
  // 本页的渲染数据快照（模块级，生命周期等于页面）：{ flow, stations, meta }
  var cache = null;

  var view = {
    /**
     * 首次装配：写入「正在聚合客流构成…」占位。
     * @param {Object} app 主控对象（装配阶段不使用它）
     * @returns {void}
     * 副作用：首次给 #view-flow 打 data-built="1" 并写占位 HTML。
     * 幂等：data-built 保护；真正的渲染在 paint()。
     */
    onConfig: function (app) {
      var host = document.querySelector('#view-flow');
      if (host && !host.getAttribute('data-built')) {
        host.setAttribute('data-built', '1');
        host.innerHTML = '<div class="empty">正在聚合客流构成…</div>';
      }
    },
    /**
     * 切到本视图：装配后触发 load（本页每次切换都重建缓存并重绘）。
     * @param {Object} app 主控对象 RSApp.app（load 要读 app.data.overview 与 app.data.stations）
     * @returns {void}
     * 副作用：可能触发一次 GET /api/stations（仅当 app.data.stations 尚未加载时）；随后整页重绘。
     */
    onShow: function (app) { this.onConfig(app); load(app); },
    /** 离开本视图：无定时器、无在途订阅（API.stations 的回调只写 DOM，不持有本视图引用），无需清理 */
    onHide: function () { },
    /** 尺寸变化：面板变宽后 SVG 不会自动回流，所以有缓存就整页重绘一次（顺带重跑 TableFit） */
    setSize: function () { if (cache) paint(); },
    /** 布局统一重绘入口：数据不随尺寸变化，重绘由 onShow / setSize 触发，故为空实现 */
    render: function () { },

    /** 站台选择变化（main.js 的 selectStation 会调用当前视图的 onStation）：
     *  本页的聚合与选站无关（flow 段是全线路口径），因此只是顺手重绘一次，不做任何换数据源的动作 */
    onStation: function () { if (cache) paint(); }
  };

  /**
   * 组装本页的渲染缓存 cache 并首次渲染。
   * @param {Object} app 主控对象 RSApp.app
   * @returns {void}
   * 副作用：写 cache；可能发起 GET /api/stations（异步补末态车站快照并再次 paint）。
   * 边界：app.data.overview 为空（数据集还没导出 / 还没加载）时，直接在面板上写空态并返回。
   */
  function load(app) {
    var host = document.querySelector('#view-flow');
    var o = app.data.overview;
    if (!o) { host.innerHTML = '<div class="empty err">尚未加载数据集</div>'; return; }
    // 客流聚合已随 dataset.json 导出（flow 段），无需再拉 4 万条明细
    // 注意 o.stations 在本代后端并不存在（overview() 只返回 meta/stats/events/flow/statusNames/
    // trainStatusNames/doorStateNames/config/traces），这里的兜底写作是为兼容而保留；
    // 因此下面 API.stations() 那条分支才是实际生效的取数路径。
    cache = { flow: o.flow, stations: o.stations || null, meta: o.meta };
    if (!app.data.stations) {
      // 外壳只在首屏加载一次 app.data.stations，若为空（例如直接深链到本视图）就自己补一次；
      // 拿到后只做一次覆盖式重绘，不追加 DOM（整页重画，避免出现两段末态快照）
      API.stations().then(function (s) { cache.stations = s.stations; paint(); });
    }
    // 先渲染一次：此时 cache.stations 可能还是 null，末态车站快照段会被跳过，
    // 等上面那次请求回来后由它触发的 paint() 补上 —— 有意的「先出内容，后补细节」
    paint();
  }

  /**
   * 整页渲染客流构成。
   *
   * 【第二代：5 张柱图 → 1 张环图 + 1 张分组柱（其余收进抽屉）】
   *   旧版一屏堆了 5 张手绘 SVG 柱图（状态构成 / 起终站 / 等待分布 / 行程分布 / 末态在站），
   *   每张都自带一套坐标与配色，读起来像"报表拼贴"，而且要从头滚到尾。
   *   现在：
   *     · 首屏只留两张**最能回答问题**的图——"人最后停在哪一态"（环图）与
   *       "哪些站是主要出发/到达站"（起点/终点分组柱，20 站一屏可比）；
   *     · 等待 / 行程 / 末态在站 / 弃乘原因收进"更多分布"抽屉（默认收起，数据不丢）。
   * @returns {void}
   * 边界：host 不存在或 cache 为空（未经过 load）时直接返回，安全空操作。
   */
  function paint() {
    var host = document.querySelector('#view-flow');
    if (!host || !cache) return;
    var f = cache.flow || {};
    var byStatus = f.byStatus || {};
    // 状态中文名从全局主控对象取（本函数没有 app 形参，这是唯一的取用途径）
    var names = (RSApp.app.data.overview.statusNames) || {};

    /* ---- ① 末态构成（环图数据） ---- */
    // total 由各状态人数累加：它等于"引擎末态仍在册的乘客数"，与 ① 的 totalPassengers 口径不同
    var items = [];
    var total = 0;
    Object.keys(byStatus).forEach(function (k) { total += byStatus[k]; });
    Object.keys(byStatus).sort(function (a, b) { return byStatus[b] - byStatus[a]; }).forEach(function (k) {
      items.push({ name: names[k] || ('状态' + k), value: byStatus[k], color: statusColor(k) });
    });

    /* ---- ② 起终站（分组柱数据） ---- */
    // 引擎直方图的键是字符串站号且只含"实际出现过"的站；这里按 stationCount 补齐 1..n，
    // 某站 0 人也要显示 0，而不是整站在图上消失（否则会误读成"这站没人"）。
    var byStart = f.byStartStation || {}, byDest = f.byDestStation || {};
    var n = (cache.meta || {}).stationCount || 20;
    var cats = [], startData = [], destData = [];
    for (var i = 1; i <= n; i++) {
      cats.push('站 ' + i);
      startData.push(byStart[String(i)] || 0);
      destData.push(byDest[String(i)] || 0);
    }

    /** 生成一张图表卡（标题 + 说明 + 固定高度画布） */
    function card(title, note, id, h) {
      return '<div class="chart-card">' +
        '<div class="cc-head"><span class="cc-t">' + title + '</span><span class="cc-n">' + note + '</span></div>' +
        '<div class="cc-body"><div class="chart-box ' + (h || 'h260') + '" id="' + id + '"></div></div></div>';
    }

    // 弃乘原因按"去掉括号内动态秒数"归并：引擎原文是「等待超时（最大等待时间137秒）」
    // 这类自由文本，逐条计数会把 700+ 条原文说成 700+ 类原因（08 记录的 B3）。
    var arRaw = f.abandonReasons || {};
    var arGroups = {};
    Object.keys(arRaw).forEach(function (k) {
      var key = k.replace(/[（(].*?[）)]/g, '').trim() || '其他';
      arGroups[key] = (arGroups[key] || 0) + arRaw[k];
    });
    var h = '';
    h += '<div class="metric-strip">' +
      '<span class="ms">末态在册 <b>' + RSUtil.num(total) + '</b> 人</span>' +
      '<span class="ms">覆盖站台 <b>' + n + '</b></span>' +
      '<span class="ms">弃乘原因 <b>' + Object.keys(arGroups).length + '</b> 类（原文 ' +
      Object.keys(arRaw).length + ' 条）</span>' +
      '</div>';

    h += '<div class="grid-2">' +
      card('乘客末态构成', '环=人数占比 · 颜色=引擎状态色（与 ② 同源）', 'rs-fl-donut', 'h260') +
      // 【R4 差异＞绝对值】起点/终点的绝对值每站都接近 2000，画两根等长柱没有信息量；
      // 只画差值（终点 − 起点）：向左=净始发、向右=净到达，和 ⑪ 用同一种读法。
      card('各站净客流（终点 − 起点）', '向左＝净始发 · 向右＝净到达 · 单位：人', 'rs-fl-od', 'h260') +
      '</div>';

    /* ---- ③ 抽屉：其余分布（数据不丢，只是不再抢首屏） ---- */
    var wh = Object.keys(f.waitHistogram || {}).map(Number).sort(function (a, b) { return a - b; });
    var th = Object.keys(f.travelHistogram || {}).map(Number).sort(function (a, b) { return a - b; });
    h += '<details class="drawer"><summary>更多分布（等待 / 行程 / 末态在站 / 弃乘原因）' +
         '<span class="d-note">点开查看；与引擎导出同源</span></summary><div class="d-body">';
    h += '<div class="grid-2">' +
      card('总等待时间分布', '每 60 秒一档（引擎按等待时长分箱）', 'rs-fl-wait', 'h220') +
      card('总行程时间分布', '每 120 秒一档（引擎按行程时长分箱）', 'rs-fl-travel', 'h220') +
      '</div>';
    if (cache.stations) {
      h += '<div class="chart-card" style="margin-top:12px">' +
        '<div class="cc-head"><span class="cc-t">末态各站在站人数</span>' +
        '<span class="cc-n">仿真结束时刻 · 只取末态值，不含峰值</span></div>' +
        '<div class="cc-body"><div class="chart-box h300" id="rs-fl-end"></div></div></div>';
    }
    // 弃乘原因：键是引擎写入的自由文本（含动态秒数）；先归并再展示，避免 700+ 条原文刷屏
    var ar = arGroups;
    var ak = Object.keys(ar);
    h += '<div class="ana-title" style="margin-top:14px">弃乘原因分布' +
         '<span class="ana-note">按原因归并（括号内秒数已折叠）</span></div>';
    if (!ak.length) h += '<div class="empty">本次仿真没有记录到弃乘原因（无弃乘或原因为空）</div>';
    else {
      h += '<div class="ana-scroll"><table class="tbl"><thead><tr><th class="l">原因</th><th>人数</th><th>占比</th></tr></thead><tbody>';
      var sum = 0;
      ak.forEach(function (k) { sum += ar[k]; });
      ak.sort(function (a, b) { return ar[b] - ar[a]; }).forEach(function (k) {
        h += '<tr><td class="l">' + RSUtil.esc(k) + '</td><td>' + ar[k] + '</td><td>' +
             RSUtil.pct(sum ? ar[k] / sum : 0) + '</td></tr>';
      });
      h += '</tbody></table></div>';
    }
    h += '</div></details>';

    host.innerHTML = h;

    /* ---- 挂图（ECharts） ---- */
    if (window.RSChart2) {
      RSChart2.mount(document.getElementById('rs-fl-donut'), RSChart2.optDonut({ items: items }));
      RSChart2.mount(document.getElementById('rs-fl-od'), RSChart2.optBars({
        cats: cats, horizontal: true, name: '净客流（终点 − 起点，人）',
        data: cats.map(function (c, i) {
          var v = destData[i] - startData[i];
          return { value: v, color: v >= 0 ? '#f59e0b' : '#2563eb' };
        }),
        label: true, labelFmt: function (p) { return (p.value > 0 ? '+' : '') + p.value; },
        interval: 1        // 20 个站名在 260px 高里太密：隔一个显示一个
      }));
      /* 直方图的横轴是"区间"（0–59、60–119…），18–22 档时全写会糊成一条黑线（实测过）。
         这里做两件事：① 标签只写桶的**起点**（区间含义放 axis name 与标题说明里）；
         ② 按数量抽稀到最多 8 个标签。精确区间仍在 tooltip / 下方抽屉表里。 */
      function binTickLabel(n) { return String(n); }
      var wEl = document.getElementById('rs-fl-wait');
      if (wEl) {
        RSChart2.mount(wEl, RSChart2.optBars({
          cats: wh.map(binTickLabel),
          data: wh.map(function (b) { return { value: f.waitHistogram[String(b)], color: '#0ea5e9' }; }),
          horizontal: false, name: '人 / 60s 区间（起点 s）', barWidth: 16,
          interval: Math.max(1, Math.ceil(wh.length / 8))
        }));
      }
      var tEl = document.getElementById('rs-fl-travel');
      if (tEl) {
        RSChart2.mount(tEl, RSChart2.optBars({
          cats: th.map(binTickLabel),
          data: th.map(function (b) { return { value: f.travelHistogram[String(b)], color: '#7c3aed' }; }),
          horizontal: false, name: '人 / 120s 区间（起点 s）', barWidth: 16,
          interval: Math.max(1, Math.ceil(th.length / 8))
        }));
      }
      var eEl = document.getElementById('rs-fl-end');
      if (eEl) {
        RSChart2.mount(eEl, RSChart2.optBars({
          cats: (cache.stations || []).map(function (s) { return '站 ' + s.id; }),
          data: (cache.stations || []).map(function (s) { return { value: s.poolCount, color: '#2563eb' }; }),
          horizontal: true, name: '人', barWidth: 10
        }));
      }
    }
    // 表格宽度适配（表格可能很宽，由 TableFit 决定是否加横向滚动）
    TableFit.scheduleAll(host);
  }

  // 状态配色统一取色板（原本 4 个视图各写了一份完全相同的副本，已合并到 chart.js）
  /**
   * 乘客状态码取色（本地壳函数）。
   * @param {number|string} k 引擎 PassengerStatus，取值 0..13
   * @returns {string} 十六进制颜色；未知码由 RSChart.paxColor 兜底为中性灰
   * 与 ① 总览 / ② 站台微观回放共用 chart.js 的 PALETTE.pax，保证同一状态在全工作台同色。
   */
  function statusColor(k) { return RSChart.paxColor(k); }

  // IIFE 返回视图单例：main.js 把注册表 key `flow` 按「View + Flow」解析成本全局变量
  return view;
})();
