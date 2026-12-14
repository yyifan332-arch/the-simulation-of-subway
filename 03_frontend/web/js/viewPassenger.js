/* ============================================================================
   viewPassenger.js —— ④ 乘客监测（A 原型：列表 + 详情）
   数据源：test01 引擎 Passenger 全字段（tf_export.cpp 导出 passengers.json 分页接口）
   ----------------------------------------------------------------------------
   【编号口径】
     标题里的「④」沿用上一版前端的视图编号。在本代（frontend_test01）里，
     main.js RS_VIEW_META 登记的是「⑤ 乘客监测」（key = `passenger`，容器 #view-passenger），
     而 ④ 实际是「站台结构与口径」。两处指的是同一个视图实现，
     本文件后续提到编号时一律以 RS_VIEW_META 为准。

   【文件定位】
     中栏 MDI 的 #view-passenger 面板，是 viewFactory.js「列表 + 详情」原型（A 原型）的消费者。
     骨架（选中高亮、空态 / 加载态 / 错误态、查询解析、详情异步取数、行点击绑定、表格宽度适配）
     全部由 RSViewFactory.listDetail(cfg) 收口，本文件只提供取数与渲染回调，外加控制条那一段 DOM。
     取数一律经 api.js（API.passengers / API.passenger），本文件不出现 fetch。

   【要解决的问题】
     dataset.json 只有聚合量，回答不了「89 号乘客为什么还没走」。这一页把 4 万条乘客明细做成
     「服务端筛选分页 + 单人全字段详情」的查询台：左侧列表负责定位人，右侧详情回答
     「他此刻在哪、卡在哪一态、时间都花在哪个阶段」。
     筛选必须在后端做 —— passengers.json 是 8MB 级文件，拉全量到前端再筛会把首屏拖垮。

   【关键数据结构】
     · 列表（API.passengers -> { ok, total, offset, limit, rows, statusNames }）
       每行就是一个引擎 Passenger 结构体的导出：id 乘客ID / ss 起始站 / ds 目标站 / cs 当前站 /
       st 状态码（引擎 PassengerStatus 0..13）/ stName 状态中文名（后端用 GetStatusName(0, st) 补的）/
       at 生成时刻 / mw 最大等待容忍 / mtc 最大换乘次数 / tc 已换乘次数 / wt 总等待 / tt 总行程 /
       gid 所属组（-1 未分组）/ tid 所乘列车（-1 未乘车）/ slot 站台门洞槽位（-1 未分配）/
       px,py 站台坐标（米；小于 0 表示不在站台上）/ ar 弃乘原因 / or 掉线原因
     · 详情（API.passenger/<id> -> { ok, passenger }）字段同上，并补全 6 个阶段时间戳：
       ep 进入站台完成 / bs 上车开始 / be 上车完成 / as 下车开始 / ae 下车完成 / lv 离站或弃乘
     · 状态码配色：RSChart.paxColor 覆盖 0..13（见 chart.js 的 PALETTE.pax），未知码回中性灰

   【注意事项】
     1. 列表每次最多 300 条（fetchList 里写死 limit=300），meta.total 才是命中总数；
        渲染时必须把「仅显示前 N 条」明说，否则用户会把截断误判成「筛选没生效」。
     2. 搜索框只接受整数 ID（后端 int(q) 解析失败即一个都不匹配），
        因此这里不做任何加工，直接把原始文本透传给后端。
     3. alwaysReload: false —— 切回本视图复用已加载的列表，避免每次切页都重扫 8MB 明细；
        代价是「去 ⑫ 重新跑引擎后再切回来」看到的仍是旧列表，需要手动点一次「查询」。
     4. 详情里所有字段都过 RSUtil.esc / RSUtil.num / RSUtil.hms：
        ar / or 是引擎生成的自由文本（含中文括号与数字），直接拼进 innerHTML 会破坏 DOM。
   ============================================================================ */
var ViewPassenger = (function () {

  // 原型实例：它自己持有 _rows / _sel / _loading / _bound 等状态，本文件把它当黑盒使用。
  // 下面 5 个生命周期钩子几乎全是转调；本文件唯一的自有逻辑是「先建控制条 DOM，再转调」。
  var fl = RSViewFactory.listDetail({
    key: 'passenger',
    listEl: '#rs-pax-list',
    detailEl: '#rs-pax-detail',
    searchEl: '#rs-pax-id',
    filterEl: '#rs-pax-status',
    buttonEl: '#rs-pax-go',
    emptyList: '无匹配乘客，请调整状态筛选或乘客 ID',
    emptyDetail: '请从左侧列表选择一名乘客查看其状态轨迹',
    // idType:'number' 让原型把从 data-id 读回的字符串主键转成数字，与 idOf 的返回类型保持一致
    idType: 'number',
    /**
     * 从列表行取主键。
     * @param {Object} p 一行乘客（引擎 Passenger 的导出字段）
     * @returns {number} 乘客 ID；原型用它做选中比对，因此必须与列表渲染时的 data-id 同源
     */
    idOf: function (p) { return p.id; },
    // false = 切回本视图时复用 _rows 直接重绘（8MB 明细的服务端筛选很贵，不适合每次切页都重取）；
    // 代价是引擎重跑后需要手动点「查询」，这是有意的性能取舍。
    alwaysReload: false,

    /**
     * 取左侧列表（服务端筛选 + 分页）。
     * @param {Object} app 主控对象（本回调不使用，仅为满足原型签名）
     * @param {string} q 搜索框原文；后端按整数解析为乘客 ID，解析失败则一条都不匹配
     * @param {string} status 状态筛选值；'all' 表示全部，其余为引擎状态码的字符串形式
     * @returns {Promise<Object>} { ok, total, offset, limit, rows[], statusNames }
     * 副作用：GET /api/passengers?q=&status=&limit=300（api.js 的 API.passengers）
     * 边界：limit 写死 300 —— 再大就会把响应体推到 MB 级，用户也不需要在一页里看 4 万行。
     */
    fetchList: function (app, q, status) {
      return API.passengers({ q: q, status: status, limit: 300 });
    },
    /**
     * 取单名乘客的完整详情（含 6 个阶段时间戳与弃乘 / 掉线原因）。
     * @param {Object} app 主控对象（未使用）
     * @param {number|string} id 乘客 ID，来自左侧列表的选中项
     * @returns {Promise<Object>} { ok, passenger }；引擎里没有该 ID 时返回 ok:false + error 文案
     * 副作用：GET /api/passenger/<id>
     */
    fetchDetail: function (app, id) { return API.passenger(id); },

    /**
     * 渲染左侧列表（原型约定：每行必须带 class="ld-row" 与 data-id，行点击由原型统一绑定）。
     * @param {Element} el 列表容器 #rs-pax-list
     * @param {Array<Object>} rows 乘客行数组
     * @param {number|string|null} sel 当前选中主键（用于加 .sel 高亮）
     * @param {Object} meta 原型透传的列表响应（本函数只用 total 判断是否被截断）
     * @returns {void}
     * 副作用：el.innerHTML 整段重建
     * 边界：rows 为空时原型不会调用本函数（空态由原型渲染），所以这里不处理空数组。
     */
    renderList: function (el, rows, sel, meta) {
      /* 【分页】原来一次把 300 条全塞进滚动容器：用户看到的是"怎么只有 30 个"，
         实际是容器只露出 30 行、其余要自己滚。现在改成**显式分页**：
         每页 30 条（一屏正好看满），页脚给出 第 x/y 页 与"载入 N / 命中 M"的口径。 */
      var selfFn = arguments.callee;   // 非严格模式下可取到自身，用于翻页重渲染
      var PAGE = 30;
      var total = rows.length;
      var pages = Math.max(1, Math.ceil(total / PAGE));
      var page = Math.min(pages, Math.max(1, Number(meta && meta.page) || 1));
      var slice = rows.slice((page - 1) * PAGE, page * PAGE);
      var h = '<div class="ld-rows">';
      slice.forEach(function (p) {
        // 统一转字符串比较：原型在渲染后从 data-id（字符串）读回选中值，再按 idType 转数字，
        // 在这一刻两边的类型并不可靠，所以用 String() 归一。
        h += '<div class="ld-row' + (String(p.id) === String(sel) ? ' sel' : '') + '" data-id="' + p.id + '">' +
             '<span class="tag" style="width:58px">#' + p.id + '</span>' +
             '<span class="tag" style="flex:1">站' + p.ss + '→' + p.ds + '</span>' +
             // stName 由后端用 GetStatusName(0, st) 补上；缺失时退回裸状态码，绝不显示 "undefined"
             '<span class="tag" style="color:' + statusColor(p.st) + '">' + RSUtil.esc(p.stName || p.st) + '</span>' +
             '</div>';
      });
      h += '</div>';
      h += '<div class="pg-bar" style="margin-top:8px">' +
        '<button class="pg-btn" data-pax-pg="prev" type="button"' + (page <= 1 ? ' disabled' : '') + '>上一页</button>' +
        '<span class="pg-meta">第 ' + page + ' / ' + pages + ' 页</span>' +
        '<button class="pg-btn" data-pax-pg="next" type="button"' + (page >= pages ? ' disabled' : '') + '>下一页</button>' +
        '<span class="pg-meta" style="margin-left:auto">已载入 ' + total + ' 条 · 命中 ' +
        (meta && meta.total ? meta.total : total) + ' 条</span>' +
        '</div>';
      el.innerHTML = h;
      // 翻页只在这批已载入的行里翻，不再发请求（300 条是引擎侧的读取上限）
      Array.prototype.forEach.call(el.querySelectorAll('[data-pax-pg]'), function (b) {
        b.addEventListener('click', function () {
          if (this.disabled) return;
          var np = this.getAttribute('data-pax-pg') === 'next' ? page + 1 : page - 1;
          var m2 = Object.assign({}, meta || {}, { page: np });
          selfFn(el, rows, sel, m2);
        });
      });
    },

    /**
     * 渲染右侧详情（单人全字段 + 阶段时间戳表）。
     * @param {Element} el 详情容器 #rs-pax-detail
     * @param {Object} res API.passenger 的响应 { ok, passenger }
     * @returns {void}
     * 副作用：el.innerHTML 整段重建
     * 边界：res.passenger 缺失（引擎里没有这个 ID）时渲染空态并直接返回，不再继续取字段。
     */
    renderDetail: function (el, res) {
      var p = res.passenger;
      if (!p) { el.innerHTML = '<div class="empty">未找到该乘客</div>'; return; }
      var h = '<div><b>乘客 #' + p.id + '</b> <span style="color:' + statusColor(p.st) + ';font-weight:bold">' +
              RSUtil.esc(p.stName || p.st) + '</span></div>';
      h += '<div class="kv" style="margin-top:4px">' +
           kv('起始站 → 目标站', '站' + p.ss + ' → 站' + p.ds) +
           kv('当前所在站', '站' + p.cs) +
           kv('到达时刻', RSUtil.hms(p.at)) +
           kv('最大等待容忍', RSUtil.num(p.mw) + ' s') +
           kv('最大换乘次数 / 已换乘', p.mtc + ' / ' + p.tc) +
           kv('总等待时间', RSUtil.num(p.wt) + ' s') +
           kv('总行程时间', RSUtil.num(p.tt) + ' s') +
           // gid / tid / slot 都用负数表示「无」（引擎的约定是 -1），
           // 因此不能写成 `p.gid ? … : …` —— 0 也是合法的组 ID / 列车 ID / 门洞槽位。
           kv('所属乘客组', p.gid < 0 ? '未分组' : ('组 #' + p.gid)) +
           kv('所乘列车', p.tid < 0 ? '未乘车' : ('列车 #' + p.tid)) +
           kv('门洞槽位', doorText(p.slot)) +
           // px 小于 0 是引擎「不在站台上」的哨兵值（如仍在列车中 / 已离站），此时坐标没有意义
           kv('站台坐标 (x, y)', (p.px < 0 ? '不在站台' : ('(' + RSUtil.num(p.px, 2) + ', ' + RSUtil.num(p.py, 2) + ') m'))) +
           // ar / or 只在真的发生过弃乘 / 掉线时才由引擎写出这两个键（tf_export.cpp 的条件输出），
           // 所以这里用三元决定是否渲染该行，而不是显示一条「弃乘原因：—」的噪声。
           (p.ar ? kv('弃乘原因', p.ar) : '') +
           (p.or ? kv('掉线原因', p.or) : '') +
           '</div>';
      h += '<div class="ana-title">状态时间带<span class="ana-note">宽度 ∝ 停留时长 · 颜色 = 引擎状态色（与 ② 同源）</span></div>';
      h += bandHtml(p);
      // 精确时刻仍保留（放进抽屉）：看图知道"卡在哪"，看表才能和引擎日志 [T=xxx] 对齐
      h += '<details class="drawer"><summary>精确时刻（表格）<span class="d-note">与引擎日志对齐用</span></summary><div class="d-body">' +
           '<div class="ana-scroll"><table class="tbl" style="width:100%"><thead><tr><th class="l">阶段</th><th>时刻</th></tr></thead><tbody>' +
           tr('进入站台开始', p.ep) +
           tr('上车开始', p.bs) +
           tr('上车完成', p.be) +
           tr('下车开始', p.as) +
           tr('下车完成', p.ae) +
           tr('离站 / 弃乘', p.lv) +
           '</tbody></table></div></div></details>';
      el.innerHTML = h;
    }
  });

  /**
   * 把一名乘客的旅程画成"状态时间带"（HTML flex 分段，不用 canvas/SVG）。
   *
   * 【为什么换成时间带】原来这里是一张"阶段 → 时刻"的六行表：能查到数字，
   * 但看不出"时间花在哪一段"。时间带用**宽度 ∝ 时长**直接回答这个问题：
   * 宽度最长的那一段就是这名乘客的主要等待来源。
   * 分段的边界全部来自引擎导出的时间戳（at/ep/bs/be/as/ae/lv），不做任何插值；
   * 缺失（引擎写 0 = 尚未发生）的段直接跳过，不画成 0 宽度的假段。
   * @param {Object} p 乘客详情（API.passenger 返回的 passenger 对象）
   * @returns {string} HTML；没有任何有效时间戳时返回一行说明
   */
  function bandHtml(p) {
    // [起, 止, 状态码, 标签]：状态码取自引擎 PassengerStatus，用于取同一套配色
    var segs = [
      [p.at, p.ep, 1, '进站走行'],
      [p.ep, p.bs, 3, '候车'],
      [p.bs, p.be, 4, '上车'],
      [p.be, p.as, 5, '在车'],
      [p.as, p.ae, 6, '下车'],
      [p.ae, p.lv, 7, '出站']
    ].filter(function (s) {
      return s[0] > 0 && s[1] > 0 && s[1] > s[0];
    });
    if (!segs.length) return '<div class="empty">该乘客没有任何有效时间戳（可能仍在仿真中或数据缺失）</div>';
    var total = segs.reduce(function (a, s) { return a + (s[1] - s[0]); }, 0);
    var h = '<div class="pax-band" title="总历时 ' + RSUtil.num(total, 0) + ' s">';
    segs.forEach(function (s) {
      var dur = s[1] - s[0];
      var pct = total ? dur / total : 0;
      h += '<span class="pax-seg" style="flex:' + dur + ' 1 0;background:' + statusColor(s[2]) + '" title="' +
           RSUtil.esc(s[3]) + ' ' + RSUtil.hms(s[0]) + ' → ' + RSUtil.hms(s[1]) + '（' + RSUtil.num(dur, 0) + ' s，' +
           RSUtil.pct(pct) + '）">' + (pct > 0.08 ? RSUtil.esc(s[3]) : '') + '</span>';
    });
    h += '</div>';
    // 图注：把"最长的一段"直接说出来，省得读者自己比宽度
    var longest = segs.slice().sort(function (a, b) { return (b[1] - b[0]) - (a[1] - a[0]); })[0];
    h += '<div class="ana-hint">总历时 ' + RSUtil.num(total, 0) + ' s；最长一段是 <b>' + RSUtil.esc(longest[3]) +
         '</b>（' + RSUtil.num(longest[1] - longest[0], 0) + ' s，占 ' +
         RSUtil.pct(total ? (longest[1] - longest[0]) / total : 0) + '）。悬停分段可看起止时刻。</div>';
    return h;
  }

  /**
   * 键值对单元格。配合 .kv 的 CSS 网格，一次产出「键 div + 值 div」两个元素。
   * @param {string} k 键名（目前都是内部常量，仍统一 esc 以防将来改成动态键）
   * @param {*} v 值；任意类型先 String() 再 esc()
   * @returns {string} 形如 '<div class="k">…</div><div class="v">…</div>'
   */
  function kv(k, v) { return '<div class="k">' + RSUtil.esc(k) + '</div><div class="v">' + RSUtil.esc(String(v)) + '</div>'; }
  /**
   * 状态时间线的一行。
   * @param {string} k 阶段名
   * @param {number} v 该阶段发生的仿真秒；引擎在「尚未发生」时写 0，而不是 null
   * @returns {string} 一个 <tr>；v <= 0 时显示 "—"
   * 说明：用 > 0 判断而不是真值判断，是因为 0 表示「尚未发生」必须显示为 —；
   *       同时把 HH:MM:SS 与原始秒数并列给出，便于和引擎日志里的 [T=xxx] 对齐。
   */
  function tr(k, v) {
    return '<tr><td class="l">' + RSUtil.esc(k) + '</td><td>' + (v > 0 ? RSUtil.hms(v) + '（' + v + ' s）' : '—') + '</td></tr>';
  }
  /**
   * 门洞槽位号转人话。引擎用 PlatformDoorIdx（0..15）编码「侧别 + 门序」：
   * slot 大于等于 8 为右 / 下行侧，slot 对 8 取余为门序（0..7），每 2 个门序对应 1 节车厢。
   * @param {number} slot 引擎 PlatformDoorIdx；-1 表示尚未分配门洞
   * @returns {string} 形如 '侧右/下行 · 门序 3 · 车厢 1'；未分配返回 '未分配'
   * 边界：null / undefined / 小于 0 一律按未分配处理（引擎在候车阶段就是 -1）。
   */
  function doorText(slot) {
    if (slot === null || slot === undefined || slot < 0) return '未分配';
    // 8 = 每侧 8 个门洞（本线路 4 节车厢 × 每车 2 门），两侧共 16 个门洞 = PLATFORM_DOOR_COUNT
    return '侧' + (slot >= 8 ? '右/下行' : '左/上行') + ' · 门序 ' + (slot % 8) + ' · 车厢 ' + Math.floor((slot % 8) / 2);
  }
  // 状态配色统一取色板（与「② 站台微观回放」共用同一份，避免两处副本漂移）
  /**
   * 乘客状态码取色（本地壳函数）。
   * @param {number|string} k 引擎 PassengerStatus，取值 0..13
   * @returns {string} 十六进制颜色；未知码由 RSChart.paxColor 兜底为中性灰
   * 与 ② 站台微观回放共用 chart.js 的 PALETTE.pax，两处色板不会各自漂移。
   */
  function statusColor(k) { return RSChart.paxColor(k); }

  return {
    /**
     * 视图装配：首次进入时把控制条 + 列表 / 详情两栏骨架写进 #view-passenger，然后转调原型。
     * @param {Object} app 主控对象 RSApp.app（要读 app.data.overview.statusNames 来建状态下拉）
     * @returns {void}
     * 副作用：· 首次给 #view-passenger 打 data-built="1" 并写入控制条 DOM；
     *         · 每次都转调 fl.onConfig(app)（原型内部有 _bound 幂等保护，多次调用安全）。
     * 边界：状态下拉只列出 statusNames 里「有名字且不是 '未知'」的状态码 ——
     *       引擎枚举是 0..15，其中 0/1 等早期状态在末态数据里通常为 0 人，列出来只增加选择成本。
     */
    onConfig: function (app) {
      var host = document.querySelector('#view-passenger');
      if (host && !host.getAttribute('data-built')) {
        host.setAttribute('data-built', '1');
        var names = (app.data.overview && app.data.overview.statusNames) || {};
        var opts = '<option value="all">全部状态</option>';
        // 按状态码数值升序（不是字典序）：'10' 必须排在 '9' 之后，否则用户在下拉里找不到状态
        Object.keys(names).sort(function (a, b) { return Number(a) - Number(b); }).forEach(function (k) {
          if (names[k] && names[k] !== '未知') opts += '<option value="' + k + '">' + k + ' ' + RSUtil.esc(names[k]) + '</option>';
        });
        // 控制条 DOM 只建一次（data-built 保护）：原型会把事件绑到这三个元素上，
        // 若每次切换都重建 DOM，绑定就落在被丢弃的旧节点上，交互会静默失效。
        // data-rgroup / data-rdir / data-rmin / data-rdefault 由 layout.js 接管：
        // 左列表 : 右详情默认按 42 : 58 分宽、各自最小 200px，分隔条可拖动并持久化到 localStorage。
        host.innerHTML =
          '<div class="ana-title">乘客监测<span class="ana-note">共 ' +
          RSUtil.num((app.data.overview && app.data.overview.stats || {}).totalPassengers) + ' 名乘客</span></div>' +
          '<div class="ld-wrap" data-rgroup="pax-ld" data-rdir="row" data-rmin="200,200" data-rdefault="42,58">' +
          '<div class="ld-list">' +
          '<div class="ld-bar">' +
          '<select id="rs-pax-status">' + opts + '</select>' +
          '<input type="text" id="rs-pax-id" placeholder="乘客 ID">' +
          '<button class="tlb" id="rs-pax-go">查询</button>' +
          '</div>' +
          '<div id="rs-pax-list"><div class="empty">正在加载…</div></div>' +
          '</div>' +
          '<div class="ld-detail"><div id="rs-pax-detail"><div class="empty">请从左侧列表选择一名乘客</div></div></div>' +
          '</div>';
      }
      fl.onConfig(app);
    },
    /** 切到本视图：先保证骨架存在，再把生命周期交给原型（有缓存则直接重绘，无缓存才取数） */
    onShow: function (app) { this.onConfig(app); fl.onShow(app); },
    /** 离开本视图：原型没有定时器 / 订阅 / 在途请求，这里只是转调（保留钩子以符合统一生命周期） */
    onHide: function () { fl.onHide(); },
    /** 尺寸变化：转调原型；原型只有在配置了 chartEl 时才做重算，本视图无图表，实际是空操作 */
    setSize: function (app) { fl.setSize(app); },
    /** 布局统一重绘入口：数据不随尺寸变化，原型内为空实现（重绘只由 load / 行点击触发） */
    render: function (app) { fl.render(app); }
  };
})();
