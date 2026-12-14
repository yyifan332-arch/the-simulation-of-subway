/* ============================================================================
   viewGroups.js —— ⑤ 乘客分组（C 原型）
   数据源：test01 引擎 Simulation::Groups（PassengerGroup，按段分组）
   ----------------------------------------------------------------------------
   【编号口径】
     标题里的「⑤」沿用上一版前端的视图编号；本代 main.js RS_VIEW_META 里本视图是
     「⑥ 乘客分组」（key = `groups`，容器 #view-groups），而 ⑤ 是「乘客监测」。
     两处指的是同一个视图实现，后文提到编号一律以 RS_VIEW_META 为准。

   【文件定位】
     中栏 MDI 的 #view-groups 面板，属于「C 原型：整页分析型」视图 ——
     不套 viewFactory.js 的「列表 + 详情」骨架，而是自己在 onShow 里取数、在 paint 里一次性渲染整页。
     取数经 api.js 的 API.groups(limit) -> GET /api/groups，
     对应后端 engine_host.group_list()：把 dataset.json 的 groups.list 按组规模降序截前 limit 条，
     其余字段原样放进 summary 返回。所有字段都是引擎导出产物，前端不参与仿真、不下发指令。

   【要解决的问题】
     「按段分组」在引擎里是站台社会力模型的加速手段（组级质心只算一次力），在运营视角上则反映
     「谁和谁结伴、结伴的人堵在哪里」。本页要回答三个问题：现在有多少组、组规模怎么分布、
     这些组卡在哪个位置 / 哪个状态。同时必须在页面末尾写明「本代引擎是扁平分组」——
     因为上一版文档描述过「可嵌套乘客组」，而本代引擎并未实现，不点破就会被误读。

   【关键数据结构】
     API.groups -> { ok, summary, rows[], statusNames }
     · summary = dataset.json 的 groups 去掉 list 后的部分：
       total（创建过的组总数）/ count（当前存活组数）/ totalMembers / maxSize /
       sizeHistogram（{ 规模桶下界: 组数 }，桶宽 5，由引擎按 (size 除以 5) 取整再乘 5 得到）
     · rows[] 每行一个 PassengerGroup：
       id 组 ID / locationType 位置类型（1 = 站台候车组，4 = 离站侧离站或换乘组）/
       locationID 位置 ID（站台号或离站侧号）/ segmentEnd 段结束点（方向或目标站）/
       status 组状态码（引擎 GroupStatus 0..13，与乘客状态一一对应）/
       sceneTime 场景时间（时间窗口基准）/ carIndex 车厢号 / size 组内人数（引擎在导出时现算）
     · statusNames 由后端取自 GetStatusName(1, s)，即「组状态」的中文名
     · 组键 = 位置类型 + 位置 ID + 段结束点（引擎的 GroupKey），
       所以同一站台、同一方向的乘客会被并进同一个组；这是「按段分组」的实现口径

   【注意事项】
     1. cache 是模块级变量：本视图在页面生命周期内只把 API.groups(400) 的结果缓存一次。
        引擎重跑（dataset.json 变了）之后它不会自动失效，需要刷新整页 —— 这是有意的：
        分组明细不随任何筛选条件变化，没有重复取数的必要。
     2. 「最多显示 400 组」是前端请求上限而不是引擎上限：组数可能上千，
        一屏把上千行表格渲染出来会明显卡顿（外层 .ana-scroll 只解决滚动，不解决渲染量）。
     3. byLoc / byStatus 两张小表是前端对「已取回的那 400 组」现算的样本计数，不是引擎字段，
        因此口径上要和 summary.count（当前存活组数，全量）区分开。
     4. 分组数为 0（分组模式关闭）时 summary 各字段依然存在，页面自然显示 0，不需要额外空态分支。
   ============================================================================ */
var ViewGroups = (function () {
  // 上一次 API.groups 的响应（模块级，生命周期等于页面）：命中即直接 paint，不再发请求
  var cache = null;

  // 位置类型枚举的中文名。引擎里只有这两个取值（PassengerGroup.h 的 GLOC_PLATFORM = 1 /
  // GLOC_LEAVING_SIDE = 4），所以不做动态查询；遇到未知值由渲染处降级成「其他（码）」。
  var LOC = { 1: '站台（候车组）', 4: '离站侧（离站/换乘组）' };

  var view = {
    /**
     * 首次装配：写入「正在加载乘客分组…」占位。
     * @param {Object} app 主控对象（装配阶段不使用它）
     * @returns {void}
     * 副作用：首次给 #view-groups 打 data-built="1" 并写占位 HTML。
     * 幂等：data-built 保护；真正的渲染在 paint()。
     * 边界：宿主元素不存在时静默返回，不抛异常（空数据不该被渲染成「视图渲染异常」）。
     */
    onConfig: function (app) {
      var host = document.querySelector('#view-groups');
      if (host && !host.getAttribute('data-built')) {
        host.setAttribute('data-built', '1');
        host.innerHTML = '<div class="empty">正在加载乘客分组…</div>';
      }
    },
    /**
     * 切到本视图：有缓存就直接重绘，没有才请求 API.groups(400)。
     * @param {Object} app 主控对象 RSApp.app（paint 要读 overview.config.group 与 meta.groupMode）
     * @returns {void}
     * 副作用：首次进入时 GET /api/groups?limit=400；随后 paint(app, g) 整页重建。
     * 边界：· 业务软失败（ok:false，通常是「尚未导出数据集」）-> 把 error 文案写进面板，不走 paint
     *         （没有 summary 可画）；
     *       · Promise reject（网络 / 超时）-> 同样写错误态，前缀「加载失败：」以示区分。
     * 并发：本视图没有 _loading 保护，但因为命中 cache 就短路，反复切换不会反复发请求。
     */
    onShow: function (app) {
      this.onConfig(app);
      // 缓存优先：分组明细与筛选条件无关，切回视图不需要重新取（引擎重跑后需刷新页面才更新）
      if (cache) { this.paint(app, cache); return; }
      var self = this;
      API.groups(400).then(function (g) {
        // ok:false 是业务软失败（例如数据集未导出），不属于 HTTP 错误，故不计入 API.errStat
        if (g.ok === false) { document.querySelector('#view-groups').innerHTML = '<div class="empty err">' + RSUtil.esc(g.error) + '</div>'; return; }
        // 缓存的是整个响应对象（含 summary / rows / statusNames），paint 直接消费
        cache = g;
        self.paint(app, g);
      }, function (e) {
        document.querySelector('#view-groups').innerHTML = '<div class="empty err">加载失败：' + RSUtil.esc(e.message) + '</div>';
      });
    },
    /** 离开本视图：只有一次性的取数，没有定时器与订阅，无需清理（保留钩子以符合统一生命周期） */
    onHide: function () { },
    /** 尺寸变化：本页 SVG 宽度在 paint 时按条目数一次算死，表格由 TableFit 自适应，无需重算 */
    setSize: function () { },
    /** 布局统一重绘入口：数据不随尺寸变化，重绘只由 onShow（首取）触发，故为空实现 */
    render: function () { },

    /**
     * 整页渲染：分组总览 KPI + 组规模分布 + 两张计数小表 + 组明细大表 + 口径说明。
     * @param {Object} app 主控对象（读 overview.config.group 与 overview.meta.groupMode）
     * @param {Object} g API.groups 的响应 { summary, rows, statusNames }
     * @returns {void}
     * 副作用：改写 #view-groups 的 innerHTML；末尾 TableFit.scheduleAll(host) 适配宽表。
     * 边界：调用方只在 ok 时调用本函数，故不兜底 g.summary；
     *       rows 为空时表格自然为空，条形图由 RSChart.bars 自己返回「无数据」空态。
     */
    paint: function (app, g) {
      var host = document.querySelector('#view-groups');
      var s = g.summary, rows = g.rows || [];
      // app.data.overview 理论上必然已加载（后端 group_list 与 overview 读同一份 dataset.json，
      // API.groups 成功即说明数据集在），但首帧仍有竞态，所以两层 && 兜底成 {}：
      // 分组模式名读不到就显示 "—"，不让整页因此崩掉。
      var cfg = (app.data.overview && app.data.overview.config || {}).group || {};
      // 组状态中文名来自后端 GetStatusName(1, s)，缺项时渲染处降级为「状态 N」
      var names = g.statusNames || {};
      var h = '';

      /* ------------------------------------------------ 板块 1：分组总览 */
      // 标题里直接给出引擎分组模式（cfg.modes 是 { "0": 关闭分组, "1": 按段分组 } 的枚举表，
      // 用 meta.groupMode 取当前值）与两个阈值：时间窗口、组最大人数。
      // 后两张卡是「口径卡」而不是数值卡：说明分组只有站台 / 离站侧两种位置，以及组键由哪三段构成，
      // 让读者不必翻引擎头文件就能解释下面表格里的 locationType / segmentEnd。
      h += '<div class="ana-title">分组总览<span class="ana-note">' +
           RSUtil.esc((cfg.modes || {})[String((app.data.overview.meta || {}).groupMode)] || '—') +
           ' · 时间窗口 ' + RSUtil.num(cfg.timeWindow) + ' s · 上限 ' + RSUtil.num(cfg.maxSize) + ' 人</span></div>';
      h += RSChart.kpis([
        { label: '当前存活组数', value: RSUtil.num(s.count) },
        { label: '组内乘客总数', value: RSUtil.num(s.totalMembers) },
        { label: '最大组规模', value: RSUtil.num(s.maxSize) },
        // 平均规模是前端现算：totalMembers 除以 count，count 为 0 时显示 "—"（不做除零兜底数字）
        { label: '平均组规模', value: s.count ? RSUtil.num(s.totalMembers / s.count, 2) : '—' }
      ]);

      /* ------------------------------------------------ 板块 2：组规模分布 */
      // 桶标签用「下界–下界+4」还原引擎的 (size 除以 5) 取整再乘 5 分桶（tf_export.cpp 的 bySize），
      // 例如桶键 0 表示 0~4 人、桶键 5 表示 5~9 人。
      // 键按数值升序排，避免字符串排序把 '10' 排到 '5' 前面；颜色写死主题蓝，单序列分布不需要语义色。
      var items = [];
      Object.keys(s.sizeHistogram || {}).sort(function (a, b) { return Number(a) - Number(b); }).forEach(function (k) {
        items.push({ label: k + '–' + (Number(k) + 4), value: s.sizeHistogram[k], color: '#3a6ea5' });
      });
      h += '<div class="ana-title">组规模分布<span class="ana-note">每 5 人一档 · 柱高 = 组数</span></div>';
      h += '<div class="chart-card"><div class="cc-body"><div class="chart-box h200" id="rs-gr-size"></div></div></div>';

      /* ------------------------------------------------ 板块 2b：按车厢（车厢级容量） */
      // 引擎在导出分组时给每个组带 carIndex（乘客被分配的车厢），因此这里可以做
      // **车厢级**的"候车需求 vs 每车厢定员"对比 —— 这补上了导师 00:15:15 说的
      // "容量约束其实是按车厢做的，不是按整列"。
      // 口径说明：这是"候车需求"按车厢的分布，不是"车上实际载客"；
      // 车上每节车厢的实时载荷引擎未导出（已在文档的待办里记明）。
      var trCfg = ((app.data.overview && app.data.overview.config || {}).train) || {};
      var carCount = Number(trCfg.carCount) || 4;
      var perCarCap = trCfg.capacity && carCount ? Math.round(trCfg.capacity / carCount) : 0;
      var byCar = [];
      for (var ci = 0; ci < carCount; ci++) byCar.push(0);
      rows.forEach(function (r) {
        var idx = Number(r.carIndex);
        if (!isFinite(idx) || idx < 0 || idx >= carCount) return;
        byCar[idx] += (r.size || 0);
      });
      var carCats = [], carPeople = [], carCap = [];
      for (var cj = 0; cj < carCount; cj++) {
        carCats.push('车厢 ' + (cj + 1));
        carPeople.push(byCar[cj]);
        carCap.push(perCarCap);
      }
      h += '<div class="ana-title">按车厢：候车需求 vs 每车厢定员' +
           '<span class="ana-note">定员 ' + RSUtil.num(trCfg.capacity) + ' 人 ÷ ' + carCount + ' 节 = ' +
           RSUtil.num(perCarCap) + ' 人/节（来自引擎 config.train）</span></div>';
      h += '<div class="grid-2"><div class="chart-card"><div class="cc-body"><div class="chart-box h300" id="rs-gr-car"></div></div>' +
           '<div class="cc-foot">只统计已取回的 ' + rows.length + ' 个组（请求上限 400）；' +
           '这是"候车需求"按车厢的分布，不是车上实际载客。</div></div>' +
           '<div class="chart-card"><div class="cc-head"><span class="cc-t">口径说明</span></div>' +
           '<div class="cc-body" style="padding:10px 12px"><div class="c-b">' +
           '① 组是引擎按「位置 + 段结束点 + 车厢」聚合出来的，所以 carIndex 就是乘客被分配的车厢；<br/>' +
           '② 每车厢定员 = 整列定员 ÷ 编组车数，用于判断"哪节车厢的候车需求已经压满"；<br/>' +
           '③ <b>车上每节车厢的实时载荷引擎未导出</b>，因此这里不做"车厢拥挤度"推断 —— ' +
           '要那一项需要引擎按 carIndex 输出 onboard。</div></div></div></div>';

      // 按位置类型 / 状态统计
      // 下面两张表是对「已取回的 rows」现算的样本计数（前端聚合，不是引擎字段）：
      // 请求上限 400，因此两表合计可能小于 summary.count，口径差异已在标题里用「组数」标注。
      var byLoc = {}, byStatus = {};
      rows.forEach(function (r) {
        byLoc[r.locationType] = (byLoc[r.locationType] || 0) + 1;
        // 组状态码与乘客状态码共用 0..13 的语义（PassengerGroup.h 的 GroupStatus），
        // 所以 names 直接用后端的 groupStatusNames 即可，不必另建映射表。
        byStatus[r.status] = (byStatus[r.status] || 0) + 1;
      });
      // data-rgroup="auto" 让 layout.js 按「所在 .mpane + 组内序号」自动生成持久化 key；
      // data-rdir="row" 表示两栏横向排列并注入竖向分隔条，data-rmin 给两栏各 240px 的最小宽度。
      h += '<div class="ana-flex" data-rgroup="auto" data-rdir="row" data-rmin="240,240"><div class="ana-col">' +
           '<div class="ana-title">按位置类型</div><table class="tbl" style="width:100%">' +
           '<thead><tr><th class="l">位置类型</th><th>组数</th></tr></thead><tbody>';
      Object.keys(byLoc).forEach(function (k) {
        // 未知位置类型降级显示原始码：宁可露出 '2'，也不要静默丢掉一行（引擎若新增位置类型能立刻被发现）
        h += '<tr><td class="l">' + RSUtil.esc(LOC[k] || ('其他（' + k + '）')) + '</td><td>' + byLoc[k] + '</td></tr>';
      });
      h += '</tbody></table></div><div class="ana-col">' +
           '<div class="ana-title">按组状态</div><table class="tbl" style="width:100%">' +
           '<thead><tr><th class="l">组状态</th><th>组数</th></tr></thead><tbody>';
      // 状态表按组数降序：读者关心的是「多数组卡在哪个状态」，状态码顺序没有信息量
      Object.keys(byStatus).sort(function (a, b) { return byStatus[b] - byStatus[a]; }).forEach(function (k) {
        h += '<tr><td class="l">' + RSUtil.esc(names[k] || ('状态 ' + k)) + '</td><td>' + byStatus[k] + '</td></tr>';
      });
      h += '</tbody></table></div></div>';

      /* ------------------------------------------------ 板块 3：组明细 */
      // 明细不做分页 / 虚拟滚动：400 行 × 8 列的静态表格在现代浏览器里开销可接受，
      // 且外层 .ana-scroll 已提供滚动；排序与截断都在后端完成（group_list 按组规模降序后取前 limit）。
      h += '<div class="ana-title">组明细<span class="ana-note">最多 400 组</span></div>';
      h += '<div class="ana-scroll"><table class="tbl"><thead><tr>' +
           '<th>组 ID</th><th>位置类型</th><th>位置 ID</th><th>段结束点</th><th>组状态</th>' +
           '<th>场景时间</th><th>车厢</th><th>组规模</th></tr></thead><tbody>';
      rows.forEach(function (r) {
        // locationType 与状态各走一次「有中文名就用中文名，否则回退原始码」的降级；
        // locationID / segmentEnd / carIndex / sceneTime 是引擎原始值，直接展示不做翻译。
        h += '<tr><td class="c">#' + r.id + '</td><td class="c">' + RSUtil.esc(LOC[r.locationType] || r.locationType) + '</td>' +
             '<td class="c">' + r.locationID + '</td><td class="c">' + r.segmentEnd + '</td>' +
             '<td class="c">' + RSUtil.esc(names[r.status] || r.status) + '</td>' +
             '<td>' + RSUtil.hms(r.sceneTime) + '</td><td class="c">' + r.carIndex + '</td>' +
             '<td><b>' + r.size + '</b></td></tr>';
      });
      h += '</tbody></table></div>';

      // 一次性写回整页：本页没有可交互控件，不需要保留任何 DOM 状态。
      // scheduleAll 统一排在最后：明细表很宽，由 TableFit 按容器宽度决定是否加横向滚动。
      host.innerHTML = h;
      // 两张图挂载：组规模分布（柱）+ 按车厢需求 vs 定员（分组柱）。
      // items 用 [ {label,value} ]，这里转成 ECharts 的类目/数值数组。
      if (window.RSChart2) {
        var sizeBox = document.getElementById('rs-gr-size');
        if (sizeBox) {
          // 本次运行可能一个存活组都没有（分组模式关闭 / 时间窗口内未成组）。
          // 这种情况直接给文字说明，不画一张全 0 的空图 —— 空图会被误读成"加载失败"。
          if (!items.length) sizeBox.innerHTML = '<div class="empty">本次运行没有存活的乘客组，因此没有规模分布</div>';
          else RSChart2.mount(sizeBox, RSChart2.optBars({
            cats: items.map(function (x) { return x.label + ' 人'; }),
            data: items.map(function (x) { return { value: x.value, color: '#2563eb' }; }),
            horizontal: false, name: '组数', barWidth: 18
          }));
        }
        var carBox = document.getElementById('rs-gr-car');
        if (carBox) {
          if (!rows.length) carBox.innerHTML = '<div class="empty">没有组数据，无法按车厢统计候车需求</div>';
          else RSChart2.mount(carBox, RSChart2.optBars({
            cats: carCats, horizontal: false, name: '人',
            series: [
              { name: '候车需求', data: carPeople, color: '#2563eb' },
              { name: '每车厢定员', data: carCap, color: '#cbd5e1' }
            ],
            barWidth: 22
          }));
        }
      }
      TableFit.scheduleAll(host);
    }
  };
  // IIFE 返回视图单例：main.js 把注册表 key `groups` 按「View + Groups」解析成本全局变量
  return view;
})();
