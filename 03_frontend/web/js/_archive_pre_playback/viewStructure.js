/* ============================================================================
   viewStructure.js —— ③ 站台结构与口径（C 原型：规格浏览器）
   数据源：test01 引擎常量（PlatformMap::Initialize / RebuildWalls 解析式）
          + test01/output/platform_structure.txt 自带口径文档章节

   【本次补注：视图编号订正】上面这行"③"是上一版布局的编号。当前 main.js 的视图
   注册表里本视图编号为 ④（key = 'structure'，script = viewStructure.js，归属"运行监控"组）。
   下面注释里出现的"③"一律按旧编号理解，实际以 main.js 的 RS_VIEWS 为准。

   【文件定位】
      只读的"规格浏览器"视图（整页分析型，不用 RSViewFactory 的列表+详情原型）。
      它是**引擎常量到前端的一比一映射**：所有数字都由后端 /api/structure 从
      dataset.json 的 config 段读出（engine_host.structure()），前端不做任何换算，
      只做排版与格式化。因此这个视图可以当作"引擎参数的手册页"来用。

   【要解决的问题】
      站台几何、门洞、墙段、区域、社会力参数在引擎里散落在多个头文件与
      PlatformMap::Initialize()/RebuildWalls() 的解析式里，评审与联调时很难核对。
      本视图把它们集中展示，并逐条与引擎自检报告的数字对齐（38/46/54 条墙段），
      让"前端展示的几何"与"引擎实际用的几何"能被一眼验证是否同源。

   【依赖的全局对象】
      API      —— structure()（唯一数据来源，读 dataset.json 的 config 段）
      RSUtil   —— esc / num / $（选择器）
      RSChart  —— kpis() 指标卡
      TableFit —— scheduleAll(host)：渲染完宽表后统一做宽度/高度自适应

   【关键数据结构】（API.structure() 返回，与 server/engine_host.py 的 structure() 一一对应）
      platform   —— dataset.json 的 config.platform 原样透传（单位：米；连续坐标，无元胞取整）
        width / length / coreX0 / coreX1       站台宽（x 向 12m）、长（y 向 45m）、核心区 x 范围 [1,11]
        doorCount / doorsPerCar / doorWidth / doorSpacing / doorFirstCenter
                                               每侧门洞数（8）、每车厢车门数（2）、门宽 2m、
                                               中心间距 5m、首门中心 y=5m → 两侧合计 16 个门洞
        concourseDepth                         两端站厅深度（1m）
        upDoorTrainX / downDoorTrainX / doorTrainMargin / doorTrainArriveX
                                               列车侧判达线 0.3 / 11.7m、余量 0.25m、判达线 0.55m
        cell / cellCols / cellRows             仅显示层栅格化参数（0.2m、60×225），不参与仿真
      doors[]    —— 每一个门洞一条：{index, car, yMin, yMax, centerY, upSlot, downSlot, upTarget, downTarget}
                    · index 是"每侧门序"0..7（不是全局 0..15）；
                    · car = index // doorsPerCar，即该门属于第几节车厢；
                    · upTarget/downTarget 是上车乘客的**目标点**（左 0.3m / 右 11.7m，y=门中心）
      zones[]    —— 22 个区域：2 端厅(kind=1) + 4 核心段(kind=0) + 8 左槽 + 8 右槽(kind=2)
                    {index, kind, side, door, area:[x0,y0,x1,y1], label}
      walls      —— {closed, openLeft, openBoth}，每个是墙段数组，元素为 [x0,y0,x1,y1]
      wallCounts —— {closed, openLeft, openBoth}，引擎自检应为 38 / 46 / 54
      socialForce—— 46 项引擎常量 {name, value, unit, desc}（SocialForceMovement.h）
      line / train / group / global —— 线路、列车、分组、全局常量
      conditions —— 条件（资源）初值 ConditionValues：[{id, name, value}]
      rawDoc     —— platform_structure.txt 的章节摘录（每节最多 24 行）

   【注意事项】
      · 数据依赖 dataset.json，未导出数据集时后端直接返回 {ok:false}，视图显示错误空态；
        正确做法是先到"引擎与数据"视图跑一次引擎。
      · 结果缓存在模块级变量 cache 里：引擎产物是批处理的，页面存续期内不会变；
        想刷新请刷新页面（这避免了每次切视图都重新拉几十 KB 的结构 JSON）。
      · 门洞三态在这里只是**文字口径说明**，实时状态请看"站台动画/站台"视图
        （引擎 DoorCorridorState 0 封堵 / 1 处理下车中 / 2 处理上车中，与列车上落客联动）。
      · 墙段表只列前 8 条（"…"表示截断）：完整清单在引擎产物与后端 JSON 里，
        页面上只用于肉眼核对几何形状。
   ============================================================================ */
var ViewStructure = (function () {
  /* 结构口径的唯一缓存（模块级，跨视图切换存活）。
     之所以敢缓存：/api/structure 读的是 dataset.json —— 引擎跑完才写一次，
     页面存续期内不会变；而它体积不小（22 个区域 + 3 组墙段 + 46 项社会力参数）。
     置空时机：只有整页刷新（没有"引擎重跑后自动失效"的钩子，因为本视图不轮询）。 */
  var cache = null;

  var view = {
    /**
     * 首次装配：只放一个加载占位，真正的骨架由 paint() 一次写完。
     * @param {Object} app 主控对象（本函数不使用其字段）
     * @returns {void}
     * 副作用：给宿主打 data-built="1" 并写入"正在加载…"。
     * 幂等：已带 data-built 直接跳过 —— 否则切回视图时会把已经渲染好的大表格清空重来。
     */
    onConfig: function (app) {
      var host = document.querySelector('#view-structure');
      if (host && !host.getAttribute('data-built')) {
        host.setAttribute('data-built', '1');
        host.innerHTML = '<div class="empty">正在加载站台结构口径…</div>';
      }
    },
    /**
     * 每次切到本视图时调用：命中缓存直接重绘，否则取一次结构 JSON。
     * @param {Object} app 主控对象，透传给 paint()
     * @returns {void}（异步：网络返回后才 paint）
     * 副作用：首次执行会发起 1 次 GET /api/structure；写 #view-structure 的 innerHTML。
     * 边界：
     *   · 业务软失败（{ok:false}，通常是"尚未导出数据集"）→ 显示后端返回的 error 文案；
     *   · 硬失败（超时/HTTP 非 2xx）→ 显示"加载失败：<message>"；
     *   · 两种失败都**不**写 cache，因此下次切回来会重试（区别于成功后的永久缓存）。
     */
    onShow: function (app) {
      // onConfig 在这里重入是必要的：视图可能被布局隐藏后重新创建 DOM
      this.onConfig(app);
      if (cache) { this.paint(app, cache); return; }
      // self 捕获：下面的回调里 this 不再是 view
      var self = this;
      API.structure().then(function (s) {
        // 业务软失败：后端明确告诉我们"数据结构化失败"，就地提示、不缓存
        if (s.ok === false) { document.querySelector('#view-structure').innerHTML = '<div class="empty err">' + RSUtil.esc(s.error) + '</div>'; return; }
        cache = s;
        self.paint(app, s);
      }, function (e) {
        document.querySelector('#view-structure').innerHTML = '<div class="empty err">加载失败：' + RSUtil.esc(e.message) + '</div>';
      });
    },

    /* 离开视图：无定时器/订阅，无需清理（保留钩子以符合统一生命周期） */
    onHide: function () { },

    /* 尺寸变化：内容是文档流 + 横向滚动表格，由 CSS 自适应；表格宽度由 TableFit 在 paint 后排期测量 */
    setSize: function () { },

    /* 布局统一重绘入口：本视图的重绘必须带数据（paint 需要 s），故不在此处重画，
       避免出现"用空数据覆盖已渲染页面"的情况 */
    render: function () { },

    /* ------------------------------------------------------------------ 渲染 */
    /**
     * 把结构 JSON 整体渲染成"规格书"页面（本视图唯一的渲染函数，约 6 个板块）。
     * @param {Object} app 主控对象（当前实现未使用其字段，保留形参是为了与其它视图生命周期一致）
     * @param {Object} s API.structure() 的返回体，字段见文件头【关键数据结构】
     * @returns {void}
     * 副作用：重写 #view-structure 的 innerHTML；渲染后调用 TableFit.scheduleAll(host) 做宽表自适应。
     * 边界：host 不存在时抛错（与其它视图一致：不静默吞掉"视图未注册"这种装配问题）；
     *       walls 的某一组缺失时用 || [] 兜底，socialForce/conditions 同理。
     */
    paint: function (app, s) {
      var host = document.querySelector('#view-structure');
      // pf = 引擎的 config.platform（原样透传）；doors = 每侧门洞表（8 条）
      var pf = s.platform, doors = s.doors;
      var h = '';   // 全部 HTML 先在内存里拼好，最后一次性 innerHTML（避免多次重排）

      /* ---------------------------------------------------- ① 坐标系与尺度 */
      // 这一段是理解其余所有数字的前提：引擎用**连续坐标（米）**，不是元胞网格。
      // 唯一的栅格参数（cell/cellCols/cellRows）只用于引擎自己的字符画显示层，
      // 所以这里刻意标注"仅栅格化"，防止读者误以为仿真按格走。
      h += '<div class="ana-title">坐标系与尺度</div>';
      h += RSChart.kpis([
        { label: '站台宽（x 向）', value: RSUtil.num(pf.width, 2) + ' m' },
        { label: '站台长（y 向）', value: RSUtil.num(pf.length, 2) + ' m' },
        { label: '核心区 x 范围', value: pf.coreX0 + ' … ' + pf.coreX1 + ' m' },
        { label: '两端站厅深度', value: RSUtil.num(pf.concourseDepth, 2) + ' m' },
        { label: '显示栅格（仅栅格化）', value: pf.cellCols + ' × ' + pf.cellRows + ' @ ' + RSUtil.num(pf.cell, 2) + ' m' },
        { label: '区域数', value: s.zones.length },
        // 引擎里 doorCount 是"每侧"门数（8），全线门洞总数要 ×2（=16）
        { label: '门洞数（总/每侧）', value: (pf.doorCount * 2) + ' / ' + pf.doorCount },
        { label: '每车厢车门数', value: pf.doorsPerCar }
      ]);

      /* ---------------------------------------------------- ② 门洞布局表 */
      // 每行对应引擎 doors[] 的一条。注意 index 是"每侧门序"0..7：
      // 左（上行）与右（下行）各有一组同序号的门洞，它们的 y 完全相同、x 不同。
      h += '<div class="ana-title">门洞布局<span class="ana-note">宽 ' + RSUtil.num(pf.doorWidth, 2) +
           ' m · 间距 ' + RSUtil.num(pf.doorSpacing, 2) + ' m · 首门 y=' + RSUtil.num(pf.doorFirstCenter, 2) + ' m</span></div>';
      h += '<div class="ana-scroll"><table class="tbl"><thead><tr>' +
           '<th>门序</th><th>所属车厢</th><th>y 区间 (m)</th><th>中心 y</th>' +
           '<th>左(上行)上车目标点</th><th>右(下行)上车目标点</th><th>槽位尺寸 (m)</th>' +
           '</tr></thead><tbody>';
      doors.forEach(function (d) {
        h += '<tr><td class="c"><b>' + d.index + '</b></td>' +
             // car 由后端算好（index // doorsPerCar），前端不重复计算口径
             '<td class="c">车厢 ' + d.car + '</td>' +
             // yMin/yMax = centerY ± doorWidth/2，就是门洞在 y 向占的连续区间
             '<td class="c">[' + RSUtil.num(d.yMin, 2) + ', ' + RSUtil.num(d.yMax, 2) + ']</td>' +
             '<td class="c">' + RSUtil.num(d.centerY, 2) + '</td>' +
             // upTarget/downTarget 是引擎给上车乘客指定的目标点（x 取列车侧判达线附近，y 取门中心）
             '<td class="c">(' + RSUtil.num(d.upTarget[0], 2) + ', ' + RSUtil.num(d.upTarget[1], 2) + ')</td>' +
             '<td class="c">(' + RSUtil.num(d.downTarget[0], 2) + ', ' + RSUtil.num(d.downTarget[1], 2) + ')</td>' +
             // 槽位 x 向宽度恒为 1.00 m（核心区左边界 1.0 → 车门线 0.0；右侧 11.0 → 12.0）
             '<td class="c">1.00 × ' + RSUtil.num(pf.doorWidth, 2) + '</td></tr>';
      });
      h += '</tbody></table></div>';

      /* ------------------------------------------- ③ 上车到达判定 + 门洞三态 */
      // 这是本视图里唯一"规则说明"性质的板块（其余都是数值表）。
      // 判达线由 doorTrainArriveX 直接给出（后端已按 upDoorTrainX ± doorTrainMargin 算好），
      // 右侧用 width - doorTrainArriveX 镜像得到 —— 左右对称是引擎的构造约定。
      h += '<div class="ana-title">上车到达判定与门洞三态</div>';
      h += '<div class="ana-flex" data-rgroup="auto" data-rdir="row" data-rmin="240,240"><div class="ana-col">' +
           '<b>上车到达判定（只有一条路）</b><div>' +
           '必须同时满足：① 该侧门洞处于 <b>处理上车</b> 且该侧走廊内已无下车乘客（先下后上，CorridorBusy=0）；' +
           '② 乘客已走进<b>本车门</b>的门洞槽位并走到列车侧一层：左 x ≤ ' + RSUtil.num(pf.doorTrainArriveX, 2) +
           ' m、右 x ≥ ' + RSUtil.num(pf.width - pf.doorTrainArriveX, 2) + ' m（判达线由 <code>PLATFORM_DOOR_TRAIN_ARRIVE_X</code> = 列车侧 ' +
           RSUtil.num(pf.upDoorTrainX, 2) + ' m ± 余量 ' + RSUtil.num(pf.doorTrainMargin, 2) + ' m 得到）。</div>' +
           '<div class="ana-note" style="margin-top:4px">SF_YIELD_STANDOFF = 0.60 m 把上车乘客挡在开口外，避免堵门。</div>' +
           // 三态表：数值与 engine 的 DoorCorridorState 对齐（0/1/2），与 RSChart.PALETTE.door 同一口径
           '</div><div class="ana-col"><b>门洞三态</b><table class="tbl" style="width:100%">' +
           '<thead><tr><th>值</th><th class="l">名称</th><th class="l">几何 / 运动学</th></tr></thead><tbody>' +
           '<tr><td class="c">0</td><td class="l">无列车停靠</td><td class="l">槽位不可通行，核心区侧墙补封堵段；墙壁力把乘客挡在门前</td></tr>' +
           '<tr><td class="c">1</td><td class="l">列车处理下车中</td><td class="l">槽位可通行；对未判达的上车乘客施加相对障碍力（竖向 ×1.6 / 横向 ×0.5）</td></tr>' +
           '<tr><td class="c">2</td><td class="l">列车处理上车中</td><td class="l">槽位可通行，普通空间，无排斥；到达判定走路线①</td></tr>' +
           '</tbody></table></div></div>';

      /* ---------------------------------------------------- ④ 边界墙段清单 */
      // 墙段是社会力模型里"墙壁力"的唯一几何来源（引擎 RebuildWalls() 按门洞开闭状态解析式重建）。
      // 三种场景的条数是引擎的自检基准：38（两侧全封）/46（一侧全开）/54（两侧全开）。
      // 条数随开洞增多而增加，是因为"封堵段"被替换成"槽位上下两条侧壁"（1 条变 2 条）。
      h += '<div class="ana-title">边界墙段</div>';
      h += RSChart.kpis([
        { label: '两侧封堵', value: s.wallCounts.closed + ' 条' },
        { label: '左(上行)开 / 右封堵', value: s.wallCounts.openLeft + ' 条' },
        { label: '两侧全开', value: s.wallCounts.openBoth + ' 条' },
        // 这两个值是引擎常量（不在 wallCounts 里），写死是为了让读者知道力的作用尺度
        { label: '墙段作用范围', value: 'SF_WALL_RANGE = 1.50 m' },
        { label: '墙段分桶', value: '2.00 m / 桶' }
      ]);
      h += '<div class="ana-scroll"><table class="tbl"><thead><tr><th>场景</th><th>条数</th><th class="l">前 8 条墙段 [x0,y0,x1,y1]（米）</th></tr></thead><tbody>';
      // 三行 = 三种门洞开闭组合；键名与后端 walls 对象的键一一对应
      [['closed', '两侧封堵'], ['openLeft', '左开右封'], ['openBoth', '两侧全开']].forEach(function (p) {
        var arr = s.walls[p[0]] || [];
        h += '<tr><td class="l">' + p[1] + '</td><td>' + arr.length + '</td><td class="l mono" style="font-size:11px">' +
             // slice(0,8)：只列前 8 条做形状核对，完整清单在引擎产物/后端 JSON 里
             RSUtil.esc(arr.slice(0, 8).map(function (w) {
               return '[' + w.map(function (v) { return RSUtil.num(v, 2); }).join(',') + ']';
             }).join(' ')) + (arr.length > 8 ? ' …' : '') + '</td></tr>';
      });
      h += '</tbody></table></div>';

      /* ---------------------------------------------------- ⑤ 区域表 */
      // 22 个区域的构造顺序与引擎 PlatformMap::Initialize 完全一致：
      //   0 上端厅 → 1..4 四个核心段 → 5 下端厅 → 6..13 左槽位 → 14..21 右槽位
      // kind：0=核心段 · 1=端厅 · 2=门洞槽位
      // side：-1=端厅/核心段（不分侧，door 也为 -1） · 0=左(上行)槽位 · 1=右(下行)槽位
      // door：该槽位对应的门序（0..7），非槽位区域为 -1
      h += '<div class="ana-title">区域表（' + s.zones.length + ' 个）<span class="ana-note">kind：0=核心段 · 1=端厅 · 2=门洞槽位</span></div>';
      h += '<div class="ana-scroll"><table class="tbl"><thead><tr><th>#</th><th>kind</th><th>side</th><th>door</th>' +
           '<th class="l">区域 [x0,y0,x1,y1]（米）</th><th class="l">说明</th></tr></thead><tbody>';
      s.zones.forEach(function (z) {
        var a = z.area;   // [x0,y0,x1,y1]，与墙段同样的四元组约定
        h += '<tr><td class="c">' + z.index + '</td><td class="c">' + z.kind + '</td><td class="c">' + z.side + '</td>' +
             '<td class="c">' + z.door + '</td>' +
             '<td class="l mono" style="font-size:11px">[' + a.map(function (v) { return RSUtil.num(v, 2); }).join(', ') + ']</td>' +
             // label 由后端拼好（含"左(上行)/右(下行)"字样），必须 esc 后再拼
             '<td class="l">' + RSUtil.esc(z.label) + '</td></tr>';
      });
      h += '</tbody></table></div>';

      /* ---------------------------------------------------- ⑥ 社会力模型参数 */
      // 46 项参数直接读自引擎常量（SocialForceMovement.h），前端只做表格化。
      // 值保留 4 位小数：像 SF_TAU=0.5、SF_DT=0.3333 这类时间量纲差异在 3 位时会看不出来。
      h += '<div class="ana-title">社会力模型参数<span class="ana-note">' + (s.socialForce || []).length + ' 项</span></div>';
      h += '<div class="ana-scroll"><table class="tbl"><thead><tr><th class="l">参数名</th><th>值</th><th class="l">单位</th>' +
           '<th class="l">说明</th></tr></thead><tbody>';
      (s.socialForce || []).forEach(function (p) {
        h += '<tr><td class="l mono">' + RSUtil.esc(p.name) + '</td><td>' + RSUtil.esc(RSUtil.num(p.value, 4)) + '</td>' +
             '<td class="l">' + RSUtil.esc(p.unit) + '</td><td class="l">' + RSUtil.esc(p.desc) + '</td></tr>';
      });
      h += '</tbody></table></div>';

      /* ------------------------------------- ⑦ 线路 / 列车 / 分组 / 全局常量 */
      // 这一块是"引擎参数总表"，左右两栏分别放"运行图相关"与"乘客行为相关"。
      // 所有值原样来自引擎常量，前端只补单位与文案（例如 arrivalFormula 是引擎的到站时刻公式文本）。
      h += '<div class="ana-title">线路 / 列车 / 分组 / 全局常量</div>';
      var line = s.line, tr = s.train, gp = s.group, gl = s.global;
      h += '<div class="ana-flex" data-rgroup="auto" data-rdir="row" data-rmin="240,240"><div class="ana-col"><table class="tbl" style="width:100%">' +
           '<thead><tr><th class="l">项</th><th>值</th></tr></thead><tbody>' +
           row('线路车站数', line.stationCount) +
           // 上行 = 1→20，下行 = 20→1（下行直接用 lastUp→firstUp 表达，不引入额外字段）
           row('上行', line.firstUp + ' → ' + line.lastUp) +
           row('下行', line.lastUp + ' → ' + line.firstUp) +
           row('发车间隔', tr.serviceInterval + ' s（上下行各自）') +
           row('站间行程', tr.sectionTime + ' s') +
           row('每站停留', tr.stopTime + ' s') +
           row('列车定员', tr.capacity + ' 人/列') +
           row('车厢数 / 每车厢车门', tr.carCount + ' / ' + tr.doorsPerCar) +
           row('单程耗时', tr.oneWayTime + ' s') +
           // arrivalFormula 是引擎给出的到站时刻解析式文本（如 "200*i + 130*k"），非计算值
           row('到站时刻式', tr.arrivalFormula) +
           '</tbody></table></div>' +
           '<div class="ana-col"><table class="tbl" style="width:100%">' +
           '<thead><tr><th class="l">项</th><th>值</th></tr></thead><tbody>' +
           row('默认最大等待容忍', gl.defaultMaxWaitTime + ' s') +
           row('默认最大换乘次数', gl.defaultMaxTransferCount) +
           row('进站耗时', gl.enterPlatformTime + ' s') +
           row('上车 / 下车耗时', gl.boardTime + ' / ' + gl.alightTime + ' s') +
           row('进站 / 出站闸机数', gl.entranceGates + ' / ' + gl.exitGates) +
           row('每车厢车门可通过人数', gl.doorClearSum) +
           // 分组参数：groupMode 0=关闭 / 1=按段分组（模式名在 group.modes 里）
           row('分组：时间窗口', gp.timeWindow + ' s') +
           row('分组：组最大人数', gp.maxSize) +
           '</tbody></table></div></div>';

      /* ------------------------------------------------ ⑧ 条件（资源）初值 */
      // ConditionValues：引擎里"资源/条件"的初值表，是决策逻辑的前提量（如站台空余容量）。
      // 注意同名 id 可能重复出现（引擎按名称独立登记），所以这里不做去重，原样列出。
      h += '<div class="ana-title">条件（资源）初值</div>';
      h += '<div class="ana-scroll"><table class="tbl"><thead><tr><th>条件 ID</th><th class="l">名称</th><th>值</th></tr></thead><tbody>';
      (s.conditions || []).forEach(function (c) {
        h += '<tr><td class="c mono">' + c.id + '</td><td class="l">' + RSUtil.esc(c.name) + '</td><td>' + RSUtil.num(c.value) + '</td></tr>';
      });
      h += '</tbody></table></div>';

      /* -------------------------------------- ⑨ 引擎自带口径文档章节摘录 */
      // rawDoc 由后端从 platform_structure.txt 抽取：以【】开头的行当标题，其后最多 24 行当正文。
      // 这一段是"引擎自述"，比前端的二次排版更权威，出争议时以它为准。
      if (s.rawDoc && s.rawDoc.length) {
        h += '<div class="ana-title">引擎原始文档<span class="ana-note">platform_structure.txt · ' + s.rawDoc.length + ' 节</span></div>';
        h += '<div class="code-box mono" style="max-height:420px">';
        s.rawDoc.forEach(function (sec) {
          h += '<div style="color:#2563eb;font-weight:600;margin-top:6px">' + RSUtil.esc(sec.title) + '</div>';
          // 章节正文用 \n 连接后放进 <pre>，保留引擎文档里的缩进与列对齐
          h += '<pre style="margin:0;font-size:11px;white-space:pre-wrap">' +
               RSUtil.esc((sec.lines || []).join('\n')) + '</pre>';
        });
        h += '</div>';
      }

      host.innerHTML = h;
      // 全部表格渲染完后统一排期测量：此时 DOM 已插入，TableFit 会在下一帧量 scrollWidth
      TableFit.scheduleAll(host);
    }
  };

  /**
   * 生成"项 / 值"两列表格的一行（本文件内的小工具，只为少写重复的 <tr> 拼接）。
   * @param {string} k 左侧项名（中文，内部会 esc）
   * @param {*} v 右侧值（任意类型，先 String() 再 esc；null/undefined 会显示成 "null"/"undefined"，
   *              因为这些常量在引擎里恒有值，出现空值本身就是异常信号，不该被美化）
   * @returns {string} 形如 '<tr><td class="l">项</td><td>值</td></tr>'
   */
  function row(k, v) {
    return '<tr><td class="l">' + RSUtil.esc(k) + '</td><td>' + RSUtil.esc(String(v)) + '</td></tr>';
  }

  return view;
})();
