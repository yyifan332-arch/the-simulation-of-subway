/* ============================================================================
   viewScenario.js —— ⑩ 仿真配置与扰动（课题要求的"前端控制仿真参数"）
   ----------------------------------------------------------------------------
   【文件定位】
     把"课题里的可配置项"变成一张可操作的表单，并**如实标注后端支持度**。
     它是前端唯一能把参数真正传给 C++ 引擎的地方（通过 POST /api/engine/run）。

   【设计要点（与课题"可实现功能以后端的实现为准"一致）】
     · 参数面**完整照课题列出**（线路/粒度/起止/快慢比/阶段/交路/编组/到达分布/走行分布/
       上车选择/到发扰动/区间能力下降/行车中断/冲突疏解开关）；
     · 每个参数都带**后端支持度**标记：✅ 现引擎已生效（实测）/ ⚠️ 部分 / ❌ 需引擎扩展；
     · 只有 ✅ 与 ⚠️ 的参数会进入实际运行；❌ 的参数**不静默忽略**，而是在"待办清单"里列出，
       作为引擎开发的接口契约。

   【页面结构（对应 paint() 里的六个区块）】
     ① 仿真控制参数表单（时长/步数/阶段/分组/轨迹窗口/采样间隔）—— 会真正传给引擎
     ② 复杂运营模式（发车间隔计划/小交路/折返/快车/停运/时刻调整/定员）
     ③ 不确定性与扰动（到发扰动 ±s + 随机种子，保证可复现）
     ④ 随机客流生成（非齐次泊松）→ 生成 CSV 后交给引擎读取，零引擎改动
     ⑤ 扰动/异常场景注入（行车中断事件43 / 跳站事件41 / 紧急疏散事件40）
     + 完整参数面表格（按 group 分组，逐项显示支持度与依据）
     + 待办清单（❌ 项 → 需要新增的引擎能力）

   【与其他视图的联动】
     · 运行完成后调用 RSApp.loadAll(true) 重载全局数据；
     · 并调用 ViewConflict.invalidate() 让 ⑭ 冲突视图丢弃缓存重新校验（因为数据集换了）。
   ============================================================================ */
var ViewScenario = (function () {
  // 后端返回的参数面（含 group/level/why 等元信息），首次加载后缓存
  var params = null;

  /**
   * 视图实现（五钩子）。本视图是"表单型"，没有播放/动画，故 onHide/setSize/render 均为空。
   */
  var view = {
    /** 首次装配：先放一个加载态（真正的表单在 onShow 取到参数面后再画） */
    onConfig: function (app) {
      var host = document.querySelector('#view-scenario');
      if (host && !host.getAttribute('data-built')) {
        host.setAttribute('data-built', '1');
        host.innerHTML = '<div class="empty">正在加载参数面…</div>';
      }
    },
    /**
     * 切到本视图：取参数面并渲染。
     * 缓存策略：params 已在内存时直接重画（用户切走再回来不会闪加载态，
     *           也避免丢掉他在表单里已经填的内容——因为重画用的是同一份 DOM 结构）。
     */
    onShow: function (app) {
      this.onConfig(app);
      var self = this;
      if (params) { paint(); bind(); return; }
      API.scenarioParams().then(function (p) {
        params = p;
        paint(); bind();
      }, function (e) {
        document.querySelector('#view-scenario').innerHTML = '<div class="empty err">加载失败：' + RSUtil.esc(e.message) + '</div>';
      });
    },
    onHide: function () { },
    setSize: function () { },
    render: function () { }
  };

  /**
   * 后端支持度的三种徽标样式（文案 / 前景色 / 背景色）。
   * 文案里的 ✅⚠️❌ 是刻意保留的：它们同时出现在文档、答辩 PPT 与界面上，口径统一。
   */
  var BADGE = {
    ok: ['已生效', '#16720f', '#eaf7ea'],
    partial: ['部分生效', '#a86400', '#fdf6e3'],
    todo: ['需扩展', '#a00', '#fdeeee']
  };

  /**
   * 渲染整个视图（六区块 + 参数面表格 + 待办清单）。
   * @returns {void}
   * 实现方式：拼一整个 HTML 字符串后一次性 host.innerHTML 赋值，
   *           最后 TableFit.scheduleAll(host) 让宽表获得横向滚动兜底。
   * 之所以不做增量更新：本视图是"静态配置页"，整块重画的成本远低于增量逻辑的复杂度。
   */
  function paint() {
    var host = document.querySelector('#view-scenario');
    var list = params.params || [];
    var ov = (window.RSApp && RSApp.app && RSApp.app.data && RSApp.app.data.overview) || {};
    var meta = ov.meta || {};
    var currentStations = meta.stationCount || 20;
    var currentSeconds = meta.simSeconds || 11000;
    // 按 group 分桶（保持后端返回的首次出现顺序，Object 的键顺序即插入顺序）
    var groups = {};
    list.forEach(function (p) { (groups[p.group] = groups[p.group] || []).push(p); });

    var h = '';
    h += '<div class="ana-title">仿真参数配置<span class="ana-note">共 ' + list.length + ' 项</span></div>';
    // 支持度统计：让"能跑多少"一眼可见（可运行子集 = ok + partial）
    var cnt = { ok: 0, partial: 0, todo: 0 };
    list.forEach(function (p) { cnt[p.level] = (cnt[p.level] || 0) + 1; });
    h += RSChart.kpis([
      { label: '已生效', value: cnt.ok, cls: 'good' },
      { label: '部分生效', value: cnt.partial, cls: 'warn' },
      { label: '需扩展', value: cnt.todo, cls: 'bad' },
      { label: '可运行子集', value: (cnt.ok + cnt.partial) + ' / ' + list.length }
    ]);

    // ---- ① 实际可运行的运行参数表单（唯一会真正下发给引擎的一组）----
    // 字段与课题「仿真控制与可视化」列出的可配置项一一对应：
    //   线路选择 / 仿真起止时间 / 快慢比 / 仿真粒度（秒级）/ 阶段时长 / 冲突疏解开关
    h += '<div class="ana-title">仿真控制</div>';
    h += '<div class="frm">' +
      fldNum('rs-sc-sec', '仿真时长（s）', currentSeconds, 60, 200000, 100) +
      fldNum('rs-sc-steps', '最大步数', 1000000, 1, 100000000, 1000) +
      fldNum('rs-sc-stage', '阶段时长（s）', 900, 30, 7200, 30) +
      fldSel('rs-sc-group', '分组模式', [['1', '按段分组'], ['0', '关闭分组']]) +
      fldNum('rs-sc-tf', '轨迹窗口起（s）', 300, 0, 200000, 100) +
      fldNum('rs-sc-tt', '轨迹窗口止（s）', 2400, 1, 200000, 100) +
      fldTxt('rs-sc-ts', '轨迹站台', '5,12,17') +
      fldNum('rs-sc-tstep', '轨迹采样间隔（刻）', 1, 1, 20, 1) +
      fldNum('rs-sc-sstep', '序列采样间隔（刻）', 10, 1, 600, 1) +
      // 课题明确要求"线路选择"与"仿真粒度（秒级）"可配置。
      // 两者都受引擎硬编码限制，故做成**只读控件 + 能力说明**，而不是做成能改却无效的下拉框
      // （能改但无效，比不能改更容易误导评审）。
      fldSel('rs-sc-line', '线路选择', [['current', '当前线路 · ' + currentStations + ' 站']], true) +
      fldSel('rs-sc-gran', '仿真粒度', [['1', '1 s / tick']], true) +
      '</div>';

    // ---- ② 运营场景（时刻表由引擎主机自建）----
    // 这些能力不改动 test01 内核，而是由 tf_export.cpp 主机"自建时刻表"实现，
    // 因此它们是 ✅ 已生效：这正是"引擎只读、主机驱动"架构带来的收益。
    h += '<div class="ana-title">运营模式</div>';
    h += '<div class="frm">' +
      fldTxt('rs-sc-hw', '发车间隔计划（加开/停运）', '') +
      fldTxt('rs-sc-st', '小交路区段 a,b', '') +
      fldNum('rs-sc-str', '折返列车比例', 0.5, 0, 1, 0.1) +
      fldTxt('rs-sc-ex', '快车停站方案（站号，逗号分隔）', '') +
      fldNum('rs-sc-exr', '快车比例', 0.5, 0, 1, 0.1) +
      fldTxt('rs-sc-skip', '停运班次（方向内序号）', '') +
      fldTxt('rs-sc-off', '单车时刻调整（列车:±秒）', '') +
      fldNum('rs-sc-cap', '列车定员（0=引擎默认 2000）', 0, 0, 5000, 100) +
      '</div>';
    // 给出可直接粘贴的示例串，降低"格式记不住"的使用成本（只留一行，不展开解释）
    h += '<div class="ana-note">格式示例：间隔 <span class="mono">0:200,3600:120</span> · ' +
         '小交路 <span class="mono">5,15</span> · 快车 <span class="mono">1,7,14,20</span> · ' +
         '调整 <span class="mono">5:+60,9:-30</span></div>';

    // ---- 多编组与安全容量（本轮后端新增的"真约束"）----
    // 这两项不是"支持度标注"，而是**引擎里真正会改变推演结果**的参数：
    //   · 候车区安全容量：内核的 COND_PLATFORM_CAPACITY 是进站事件的硬门控，
    //     此前被初始化成 10000（等于关闭）；填了值以后"站台满了就不让再进站"真正生效。
    //     实测代价：2400 s 场景下弃乘 1729 → 7223（乘客被拦在站外直至超时），
    //     这正是"安全容量约束"的真实代价，不是免费的改善（详见交付说明的实测对照）。
    //   · 多编组：引擎的每列车定员条件本就逐车独立，按"车厢数 × 每车厢定员"折算，
    //     因此可以让不同列车有不同定员。**注意**：车厢数/车门数在引擎里是编译期常量
    //     COND_TRAIN_CAR_COUNT = 4，所以本项改变的是**运力**，不是站台上真有 8 节车厢。
    h += '<div class="ana-title">多编组与安全容量</div>';
    h += '<div class="frm">' +
      fldNum('rs-sc-platcap', '候车区安全容量（人，0=不限制）', 0, 0, 20000, 10) +
      fldTxt('rs-sc-form', '多编组计划（列车:车厢数）', '') +
      fldNum('rs-sc-turn', '最小折返作业时间（s，0=不校核）', 0, 0, 3600, 30) +
      fldNum('rs-sc-head', '最小追踪间隔（s，0=不校核）', 0, 0, 900, 10) +
      fldNum('rs-sc-fleet', '可用车底数上限（列，0=不限）', 0, 0, 200, 1) +
      '</div>';
    h += '<div class="ana-note">示例：多编组 <span class="mono">1:8,3:2</span>（列车 1 用 8 车厢，定员按 500 人/车厢折算）· ' +
         '安全容量 <span class="mono">270</span> 人。约束阈值填 0 表示不校核。</div>' +
         '<div id="rs-sc-constraints"></div>';

    // ---- ②b 折返作业（真正进事件调度）----
    // 【为什么单独成块、且措辞要这么重】这是本轮唯一"改变列车生死路径"的开关：
    //   关闭 = 列车到端站即销毁（基线口径）；开启 = 占用折返线 → 折返作业 → 换端
    //   → 按反方向续跑（事件52/53 编排）。两者服务指标必然不同，因此必须在界面上
    //   说清楚"这不是参数微调，而是换了运营方式"，并明确它默认关闭。
    h += '<div class="ana-title">折返作业<span class="ana-note">默认关闭</span></div>';
    h += '<div class="frm">' +
      fldChk('rs-sc-tb', '开启折返（列车到端站占折返线→换端→反方向续跑）', false) +
      fldNum('rs-sc-tbt', '折返作业耗时（s）', 180, 30, 3600, 30) +
      fldNum('rs-sc-tbk', '每端折返线条数', 2, 1, 20, 1) +
      fldTxt('rs-sc-tbf', '折返配置文件（可选，留空=内置默认）', '') +
      '</div>';
    h += '<div class="ana-note">开启后列车到端站不再销毁，改为占用折返线、换端并按反方向续跑；' +
         '与「最小折返作业时间」的事后校核相互独立。</div>';

    // ---- ③ 不确定性与扰动 ----
    h += '<div class="ana-title">不确定性与扰动</div>';
    h += '<div class="frm">' +
      fldNum('rs-sc-jit', '到发时间扰动 ±（s）', 0, 0, 300, 5) +
      fldNum('rs-sc-seed', '随机种子', 20261006, 1, 999999999, 1) +
      // 走行速度分布（G9）：幅度 + 抽样种子。默认 0.30 / 0 = 与改动前逐位一致。
      fldNum('rs-sc-wj', '走行速度差异幅度 J（0=人人同速）', 0.3, 0, 2, 0.05) +
      fldNum('rs-sc-ws', '走行抽样种子（0=旧口径）', 0, 0, 999999999, 1) +
      // 进出站/换乘走行**时间**分布（默认 0 = 关闭，与改动前逐位一致）
      fldNum('rs-sc-wtj', '连续异质性幅度（轴③，0=关闭）', 0, 0, 2, 0.05) +
      // 走行分布轴①：慢速乘客子群（老人/带行李）
      fldNum('rs-sc-wsr', '慢速乘客比例（轴①，0=无）', 0, 0, 1, 0.05) +
      fldNum('rs-sc-wsf', '慢速乘客速度系数（轴①，1=不减速）', 1, 0.1, 1, 0.05) +
      // 走行分布轴②：出入口位置差异
      fldNum('rs-sc-ews', '出入口→闸机基准走行（轴②，s；0=不启用）', 0, 0, 600, 5) +
      fldNum('rs-sc-ewp', '每个出入口递增（轴②，s/口）', 0, 0, 120, 1) +
      '</div>';
    // 扰动是"确定性可复现"的（固定种子），且同时导出未扰动计划线。
    h += '<div class="ana-note">固定种子可复现；开启后同时导出未扰动计划线。</div>';

    // ---- ④ 随机客流生成 ----
    // 思路：前端（后端 Flask）生成一份符合非齐次泊松过程的 passenger_schedule.csv，
    //       再由引擎按"自带计划表"读取 —— 于是引入到达不确定性而**完全不需要改引擎**。
    h += '<div class="ana-title">随机客流生成<span class="ana-note">非齐次泊松到达</span></div>';
    h += '<div class="frm">' +
      '<div class="fld"><label>时段到达率预设</label><select id="rs-sc-dp"></select></div>' +
      fldNum('rs-sc-dscale', '总体倍率', 1, 0.1, 5, 0.1) +
      fldNum('rs-sc-dseed', '客流随机种子', 20261006, 1, 999999999, 1) +
      '<button class="tlb" id="rs-sc-dgen">生成需求计划表</button>' +
      '<button class="tlb" id="rs-sc-duse">用生成的客流运行</button>' +
      '</div>';
    h += '<div id="rs-sc-dinfo"></div>';      // 生成结果（KPI + 分时柱状图）注入点

    // ---- ⑤ 扰动/异常注入 ----
    // test01 里本就实现了这三个异常事件（40/41/43），但历史上从未被调用过；
    // 本前端把它们接出来，于是"异常场景"从"代码里有"变成"界面上能跑"。
    h += '<div class="ana-title">异常场景注入</div>';
    h += '<div class="frm">' +
      fldSel('rs-sc-pk', '扰动类型', [['offline', '行车中断（列车掉线清退 · 事件43）'],
                                      ['skip', '列车跳站（事件41）'],
                                      ['evacuate', '紧急疏散（事件40 · 车站）']]) +
      fldNum('rs-sc-pat', '触发时刻（s）', 3600, 0, 200000, 60) +
      fldNum('rs-sc-pa', '列车ID', 3, 1, 500, 1) +
      fldNum('rs-sc-pb', '参数（跳站=站号 / 疏散=地点类型）', 7, 0, 100, 1) +
      '<button class="tlb" id="rs-sc-padd">加入扰动列表</button>' +
      '<button class="tlb" id="rs-sc-pclr">清空</button>' +
      '</div>';
    h += '<div id="rs-sc-plist" class="ana-scroll"></div>';   // 已添加扰动列表注入点

    // ---- 执行区 ----
    // 课题要求"冲突疏解开关"可配置。两个开关的语义必须讲清，否则会被误认为"自动疏解在跑引擎"：
    //   · 冲突识别开关 = 运行完成后**自动到 ⑭ 视图做一次约束校核**并给出结论（纯前端行为）；
    //   · 自动疏解开关 = 校核发现可执行方案时，**把方案参数回填到本表单**待你确认（不擅自重跑）。
    //     之所以不自动重跑：一次规则式疏解可能要把仿真重跑数轮，未经确认就重跑会覆盖当前数据集。
    h += '<div class="ana-title">冲突识别与疏解</div>';
    h += '<div class="frm">' +
      '<label class="tl-chk"><input type="checkbox" id="rs-sc-ccheck" checked> 运行后自动做冲突识别</label>' +
      '<label class="tl-chk"><input type="checkbox" id="rs-sc-cauto"> 发现可执行方案时自动回填疏解参数</label>' +
      '</div>';

    h += '<div class="ana-row" style="margin-top:10px">' +
      '<button class="tlb primary" id="rs-sc-run">按此配置运行并重载</button>' +
      '<button class="tlb" id="rs-sc-reset">恢复默认配置</button>' +
      '</div>';
    // 引擎 stdout 回显区（批处理内核没有实时进度，只能等结束后整段显示）
    h += '<div id="rs-sc-out" class="code-box mono">等待运行…</div>';

    // ---- 完整参数面（按后端给的 group 分组渲染）----
    // 【本轮新增「接线实况」列 —— 为什么必须有它】
    //   这张表的 key 是**课题参数面的声明名**，但后端真正读取的是另一批名字
    //   （routing 实际要吃 shortTurnFrom+shortTurnTo，formation 要吃 formationPlan …）。
    //   此前只列 key 不列接线，于是"✅ 引擎已生效"与"把这个 key 传过去其实没用"
    //   可以同时成立 —— 对按此表写自动化脚本的人（GA/RL）是静默陷阱。
    //   现在每行直接标出：直接生效 / 归一为 X / 未建模 / 改用某接口 / 前端流程。
    var WIRE = {
      direct:      ['直接生效', '#16720f', '#eaf7ea'],
      alias:       ['归一', '#0a4f8a', '#e8f2fb'],
      unsupported: ['不生效', '#a00', '#fdeeee'],
      endpoint:    ['改用接口', '#a86400', '#fdf6e3'],
      frontend:    ['前端流程', '#555', '#f0f0f0']
    };
    Object.keys(groups).forEach(function (g) {
      h += '<div class="ana-title">' + RSUtil.esc(g) + '<span class="ana-note">' + groups[g].length + ' 项</span></div>';
      h += '<div class="ana-scroll"><table class="tbl"><thead><tr><th class="l">参数</th><th class="c">当前/默认</th>' +
           '<th class="c">后端支持度</th><th class="c">接线实况</th><th class="l">依据 / 说明</th></tr></thead><tbody>';
      groups[g].forEach(function (p) {
        var b = BADGE[p.level] || BADGE.todo;      // 未知 level 一律按"需扩展"处理（保守）
        var cur = p.default;
        // simSeconds 的实际值来自上方运行表单（引擎每次运行时才确定），故这里不显示数字默认值
        if (p.key === 'simSeconds') cur = '运行表单';
        // 接线实况：wired 是后端本轮新增的字段；老后端没有时退化为"未知"而不是假装 direct
        var w = WIRE[p.wired] || ['未知', '#666', '#f0f0f0'];
        var wireTip = p.wiredNote || '';
        if (p.wired === 'alias' && p.wiredAs && p.wiredAs.length) {
          wireTip = '传「' + p.key + '」会被归一为「' + p.wiredAs.join(' + ') + '」后生效';
        }
        h += '<tr><td class="l">' + RSUtil.esc(p.label) + '<div class="mono" style="font-size:10px;color:#777">' + RSUtil.esc(p.key) + '</div></td>' +
             '<td class="c">' + RSUtil.esc(String(cur)) + '</td>' +
             '<td class="c" style="background:' + b[2] + ';color:' + b[1] + ';font-weight:bold;white-space:nowrap">' + b[0] + '</td>' +
             '<td class="c" style="background:' + w[2] + ';color:' + w[1] + ';font-weight:bold;white-space:nowrap"' +
             (wireTip ? ' title="' + RSUtil.esc(wireTip) + '"' : '') + '>' + w[0] + '</td>' +
             '<td class="l">' + RSUtil.esc(p.why) + '</td></tr>';
      });
      h += '</tbody></table></div>';
    });
    // ---- 实测风险提示（后端顶层 warnings 下发）----
    // 为什么必须显示：这些是**受控实验证实**的风险，只写在代码注释里等于没写。
    // 为什么用顶层数组而不是挂在参数行上：最严重的那条（platformSafetyCapacity）
    // 是 ⑩ 的一个**表单控件**（rs-sc-platcap），不在参数面列表里 —— 只做逐行挂载
    // 的话这条风险根本渲染不出来。兼容旧后端：没有 warnings 时退回逐行 p.warning。
    var warned = (params.warnings && params.warnings.length)
      ? params.warnings
      : list.filter(function (p) { return p.warning; }).map(function (p) {
          var w = p.warning; w.label = w.label || p.label; w.key = w.key || p.key; return w;
        });
    if (warned.length) {
      h += '<div class="ana-title">参数风险</div>';
      warned.forEach(function (w) {
        var danger = (w.level === 'danger');
        h += '<div class="alert' + (danger ? ' danger' : '') + '">' +
             '<div class="alert-title">' + RSUtil.esc(w.label || '') +
             '（<span class="mono">' + RSUtil.esc(w.key || '') + '</span>）· ' + RSUtil.esc(w.title || '') + '</div>' +
             '<div class="advice"><b>建议：</b>' + RSUtil.esc(w.advice || '') + '</div>';
        // 实测细节默认折叠：告警本身要显眼，实测表和长解释不该占首屏。
        h += '<details class="fold"><summary>详情与实测对照</summary>' +
             '<div style="margin-top:3px">' + RSUtil.esc(w.detail || '') + '</div>';
        if (w.measured && w.measured.length) {
          var cols = Object.keys(w.measured[0]);
          h += '<div class="ana-scroll" style="margin-top:4px"><table class="tbl"><thead><tr>';
          cols.forEach(function (c) { h += '<th class="c">' + RSUtil.esc(c) + '</th>'; });
          h += '</tr></thead><tbody>';
          w.measured.forEach(function (m) {
            h += '<tr>';
            cols.forEach(function (c) { h += '<td class="c">' + RSUtil.esc(String(m[c])) + '</td>'; });
            h += '</tr>';
          });
          h += '</tbody></table></div>';
        }
        h += '</details></div>';
      });
    }

    host.innerHTML = h;
    TableFit.scheduleAll(host);      // 参数面表格列多，交给 TableFit 做宽度兜底
    renderConstraints();             // 约束求解结论（车底周转 / 安全间隔）
  }

  /* ---------------------------------------------------------- 表单字段生成器 */
  /**
   * 生成一个"数字输入"字段。
   * @param {string} id 输入框 id（bind/runWithConfig 按 id 取值）
   * @param {string} label 中文标签（会 esc）
   * @param {number} val 默认值
   * @param {number} min 下界、max 上界、step 步长（都写进 HTML 属性，由浏览器约束）
   * @returns {string} .fld 片段
   */
  function fldNum(id, label, val, min, max, step) {
    return '<div class="fld"><label>' + RSUtil.esc(label) + '</label><input type="number" id="' + id + '" value="' + val +
           '" min="' + min + '" max="' + max + '" step="' + step + '"></div>';
  }
  /** 生成"文本输入"字段；默认值过 esc（可能含逗号/冒号等格式串） */
  function fldTxt(id, label, val) {
    return '<div class="fld"><label>' + RSUtil.esc(label) + '</label><input type="text" id="' + id + '" value="' + RSUtil.esc(val) + '"></div>';
  }
  /**
   * 生成"下拉选择"字段。
   * @param {Array<Array<string>>} opts [[value, 显示文案], …]
   * @param {boolean} [readonly] true = 只读（用于"引擎能力边界"型选项：只有唯一合法值，
   *        做成可编辑下拉只会误导使用者，故 disabled 并加标题说明）
   * @returns {string} .fld 片段
   * 注意：disabled 的 select **不会**被表单读取，本视图也从不读取 rs-sc-line / rs-sc-gran，
   *       因此不存在"看着能改、其实改了没用"的歧义。
   */
  function fldSel(id, label, opts, readonly) {
    var o = '';
    opts.forEach(function (x, i) {
      // 首项即当前唯一有效值 → 默认选中；只读时整框置灰
      o += '<option value="' + x[0] + '"' + (i === 0 ? ' selected' : '') + '>' + RSUtil.esc(x[1]) + '</option>';
    });
    return '<div class="fld"><label>' + RSUtil.esc(label) + '</label><select id="' + id + '"' +
           (readonly ? ' disabled title="该项受引擎硬编码限制，当前只有唯一合法取值"' : '') + '>' + o + '</select></div>';
  }
  /**
   * 生成"复选框"字段（用于布尔型引擎开关，如折返作业）。
   * @param {string} id input 的 id
   * @param {string} label 显示文案
   * @param {boolean} checked 初始是否勾选
   * @returns {string} .fld 片段
   * 读取方式与 fldNum 一致：RSUtil.$('#id').checked（见 readForm 里的 g()）。
   */
  function fldChk(id, label, checked) {
    return '<div class="fld"><label>' + RSUtil.esc(label) + '</label>' +
           '<input type="checkbox" id="' + id + '"' + (checked ? ' checked' : '') + '></div>';
  }

  /* ---------------------------------------------------------- 模块级状态 */
  var PERTURBS = [];              // 已添加的扰动清单，元素是引擎能识别的规约串（见下）
  var GEN = null;                 // 最近一次生成的随机客流（含 path，供"用生成的客流运行"）
  var PROFILES = null;            // 到达率预设表（首次加载后缓存，避免重复请求）
  // 引擎主机允许的编组车厢数上限（与 tf_export.cpp 的 FORMATION_CAR_MAX 保持一致）。
  // 改主机那个常量时这里必须同步，否则前端会算出主机夹取后的另一个定员。
  var OPT_CAR_MAX = 12;
  // 约束求解结论缓存：undefined=未取过 / null=本次数据集没有该段 / 对象=结论。
  // 单独缓存是因为它来自 /api/dataset（完整 dataset.json），不适合每次重绘都拉。
  var CONSTRAINTS;

  /**
   * 绑定表单上所有按钮的事件（每次 paint() 后必须重调，因为 innerHTML 会丢掉监听）。
   * @returns {void}
   * 统一用 onclick 赋值而不是 addEventListener：赋值天然覆盖旧监听，不会重复触发。
   */
  function bind() {
    var host = document.querySelector('#view-scenario');
    if (!host) return;
    // 「加入扰动列表」：把三个输入框拼成引擎能解析的规约串
    //   行车中断  offline:<时刻>:<列车ID>
    //   跳站      skip:<时刻>:<列车ID>:<站号>
    //   紧急疏散  evacuate:<时刻>:<列车ID>:<地点类型>
    RSUtil.$('#rs-sc-padd', host).onclick = function () {
      var kind = RSUtil.$('#rs-sc-pk', host).value;
      var at = Number(RSUtil.$('#rs-sc-pat', host).value);
      var a = Number(RSUtil.$('#rs-sc-pa', host).value);
      var b = Number(RSUtil.$('#rs-sc-pb', host).value);
      var spec = kind === 'offline' ? ('offline:' + at + ':' + a)
               : kind === 'skip' ? ('skip:' + at + ':' + a + ':' + b)
               : ('evacuate:' + at + ':' + a + ':' + b);
      PERTURBS.push(spec);
      renderPerturbs();
    };
    RSUtil.$('#rs-sc-pclr', host).onclick = function () { PERTURBS = []; renderPerturbs(); };
    RSUtil.$('#rs-sc-run', host).onclick = function () { runWithConfig(); };
    RSUtil.$('#rs-sc-dgen', host).onclick = generateDemand;
    // 「用生成的客流运行」：把生成的 CSV 路径作为 schedule 参数传给引擎
    RSUtil.$('#rs-sc-duse', host).onclick = function () {
      if (!GEN) { RSApp.toast('请先生成需求计划表', true); return; }
      runWithConfig(GEN.path);
    };
    RSUtil.$('#rs-sc-reset', host).onclick = resetForm;
    // 两个冲突流程开关只记录"用户意图"，不发起任何请求（真正生效在 afterRunConflictFlow）
    // 之所以还要绑事件：要把选择持久化到 sessionStorage，避免切视图后 DOM 重建把它们重置为默认值。
    ['rs-sc-ccheck', 'rs-sc-cauto'].forEach(function (id) {
      var e = RSUtil.$('#' + id, host);
      if (!e) return;
      var saved = sessionStorage.getItem('rs_' + id);
      if (saved !== null) e.checked = (saved === '1');
      e.onchange = function () { try { sessionStorage.setItem('rs_' + id, e.checked ? '1' : '0'); } catch (err) { } };
    });
    loadProfiles();
    renderPerturbs();
  }

  /**
   * 加载"时段到达率预设"并填充下拉框（只加载一次，之后命中 PROFILES 缓存直接返回）。
   * @returns {void}
   * 失败静默：预设加载失败不影响其它功能（下拉框会空着，用户仍可用默认剖面）。
   */
  function loadProfiles() {
    var sel = document.getElementById('rs-sc-dp');
    if (!sel || PROFILES) return;
    API.demandProfiles().then(function (p) {
      PROFILES = p;
      var h = '';
      (p.profiles || []).forEach(function (x) {
        // 选项文案带上平均到达率 λ，便于判断"这个剖面对应多大客流"
        h += '<option value="' + x.key + '">' + RSUtil.esc(x.label) + '（平均 λ=' + x.avgLambda + ' 人/秒）</option>';
      });
      sel.innerHTML = h;
      var info = document.getElementById('rs-sc-dinfo');
      if (info) info.innerHTML = '<div class="ana-note">' + RSUtil.esc(p.note || '') + '</div>';
    }, function () { });
  }

  /**
   * 生成随机客流（非齐次泊松）并展示结果。
   * @returns {void}（异步，结果写入 #rs-sc-dinfo）
   *
   * 请求参数取自当前表单（剖面 key / 仿真时长 / 倍率 / 种子 / 阶段时长），
   * 生成结果是服务端写出的 CSV 文件（路径在 g.path），随后可"用生成的客流运行"。
   * 展示内容：KPI（总量、平均/峰值 λ、OD 组合数、文件与体积、与自带计划表的对照）
   *          + 各阶段到达量柱状图 —— 后者让"非齐次"这一性质肉眼可见。
   */
  function generateDemand() {
    var host = document.querySelector('#view-scenario');
    var info = RSUtil.$('#rs-sc-dinfo', host);
    var body = {
      profileKey: RSUtil.$('#rs-sc-dp', host).value || 'flat',   // 未选预设时退化为"平坦"剖面
      simSeconds: Number(RSUtil.$('#rs-sc-sec', host).value),
      scale: Number(RSUtil.$('#rs-sc-dscale', host).value),
      seed: Number(RSUtil.$('#rs-sc-dseed', host).value),
      stageSeconds: Number(RSUtil.$('#rs-sc-stage', host).value)
    };
    info.innerHTML = '<div class="empty">正在生成非齐次泊松到达的需求计划表…</div>';
    API.demandGenerate(body).then(function (g) {
      if (g.ok === false) { info.innerHTML = '<div class="empty err">' + RSUtil.esc(g.error) + '</div>'; return; }
      GEN = g;
      // 柱状图宽度按阶段数自适应（每阶段约 96px，避免标签重叠）
      var maxA = 1;
      (g.stages || []).forEach(function (s) { maxA = Math.max(maxA, s.arrivals); });
      var h = RSChart.kpis([
        { label: '生成客流总量', value: RSUtil.num(g.totalPassengers) + ' 人', cls: 'good' },
        { label: '平均 λ', value: RSUtil.num(g.avgLambda, 2) + ' 人/秒' },
        { label: '峰值 λ', value: RSUtil.num(g.peakLambda, 2) + ' 人/秒' },
        { label: '到达率预设', value: g.profileLabel, small: true },
        { label: 'OD 组合数', value: g.odSize },
        { label: '文件', value: g.file + '（' + RSUtil.bytes(g.sizeBytes) + '）', small: true },
        { label: '对照：自带计划表', value: RSUtil.num(g.compare.builtinTotal) + ' 人 / λ≈' + g.compare.builtinAvgLambda, small: true }
      ]);
      var items = (g.stages || []).map(function (s) {
        // 柱标签用时间段（HH:MM:SS–HH:MM:SS），值是该阶段到达人数
        return { label: RSUtil.hms(s.t0) + '–' + RSUtil.hms(s.t1), value: s.arrivals, color: '#12a5a5' };
      });
      h += '<div class="ana-scroll">' + RSChart.bars({ items: items, width: Math.max(460, items.length * 96), height: 190 }) + '</div>';
      h += '<div class="ana-note">' + RSUtil.esc(g.note) + '</div>';
      info.innerHTML = h;
      RSApp.toast('随机客流已生成：' + g.totalPassengers + ' 人');
      TableFit.scheduleAll(info);
    }, function (e) {
      info.innerHTML = '<div class="empty err">生成失败：' + RSUtil.esc(e.message) + '</div>';
    });
  }

  /**
   * 把表单恢复为出厂默认值，并清空扰动清单与生成结果。
   * @returns {void}
   * 默认值集中写在 d 对象里（键即输入框 id），避免散落在 paint() 与 reset 两处产生漂移。
   * 注意：'rs-sc-ts'（轨迹站台）不在 d 里，单独赋值 —— 因为它要覆盖 HTML 里的 value 属性而非数字。
   */
  function resetForm() {
    var host = document.querySelector('#view-scenario');
    var d = { 'rs-sc-sec': 11000, 'rs-sc-steps': 1000000, 'rs-sc-stage': 900, 'rs-sc-tf': 300,
              'rs-sc-tt': 2400, 'rs-sc-tstep': 1, 'rs-sc-sstep': 10,
              'rs-sc-hw': '', 'rs-sc-st': '', 'rs-sc-str': 0.5, 'rs-sc-ex': '', 'rs-sc-exr': 0.5,
              'rs-sc-skip': '', 'rs-sc-off': '', 'rs-sc-cap': 0, 'rs-sc-jit': 0, 'rs-sc-seed': 20261006,
              'rs-sc-dscale': 1, 'rs-sc-dseed': 20261006,
              // 本轮新增：安全容量 0 = 不限制；编组留空 = 统一 4 车厢；三个约束阈值 0 = 不校核
              'rs-sc-platcap': 0, 'rs-sc-form': '', 'rs-sc-turn': 0, 'rs-sc-head': 0, 'rs-sc-fleet': 0,
              // 折返作业：默认关闭（基线口径）；耗时/条数只在开启时下发
              'rs-sc-tbt': 180, 'rs-sc-tbk': 2, 'rs-sc-tbf': '',
              // 走行速度分布：默认值即引擎默认口径（J=0.30 / seed=0 → 与改动前逐位一致）
              'rs-sc-wj': 0.3, 'rs-sc-ws': 0,
              // 走行时间分布：默认 0 = 关闭（逐位兼容）
              'rs-sc-wtj': 0,
              // 走行分布轴① 慢速子群 / 轴② 出入口位置差异：默认全关
              'rs-sc-wsr': 0, 'rs-sc-wsf': 1, 'rs-sc-ews': 0, 'rs-sc-ewp': 0 };
    Object.keys(d).forEach(function (k) { var e = RSUtil.$('#' + k, host); if (e) e.value = d[k]; });
    // 复选框单独复位（.value 对 checkbox 无效，必须设 .checked）
    var tb = RSUtil.$('#rs-sc-tb', host); if (tb) tb.checked = false;
    var ts = RSUtil.$('#rs-sc-ts', host); if (ts) ts.value = '5,12,17';
    PERTURBS = []; GEN = null;
    renderPerturbs();
    var info = RSUtil.$('#rs-sc-dinfo', host); if (info) info.innerHTML = '';
    RSApp.toast('已恢复默认配置');
  }

  /**
   * 重绘"已添加扰动"列表。
   * @returns {void}
   * 空列表时显示一段引导文案 —— 顺带把三个引擎事件函数名（TriggerTrainOfflineClear /
   * TriggerSkipStation / TriggerEmergencyEvacuation）写在界面上，方便对照引擎源码。
   */
  function renderPerturbs() {
    var el = document.getElementById('rs-sc-plist');
    if (!el) return;
    if (!PERTURBS.length) { el.innerHTML = '<div class="empty">尚未添加扰动</div>'; return; }
    var h = '<table class="tbl"><thead><tr><th>#</th><th class="l">类型</th><th>时刻</th><th>参数</th><th>动作</th></tr></thead><tbody>';
    PERTURBS.forEach(function (s, i) {
      var p = s.split(':');                             // 规约串拆开显示（类型/时刻/参数）
      var kind = p[0] === 'offline' ? '行车中断（掉线清退）' : (p[0] === 'skip' ? '跳站' : '紧急疏散');
      h += '<tr><td class="c">' + (i + 1) + '</td><td class="l">' + RSUtil.esc(kind) + '</td><td>' + p[1] + ' s</td>' +
           '<td class="mono">' + RSUtil.esc(s) + '</td>' +
           '<td class="c"><button class="tlb small" data-del="' + i + '">删除</button></td></tr>';
    });
    h += '</tbody></table>';
    el.innerHTML = h;
    // 删除按钮：按 data-del 下标从 PERTURBS 中移除后整表重绘（列表很短，重绘成本可忽略）
    RSUtil.$$('[data-del]', el).forEach(function (b) {
      b.onclick = function () { PERTURBS.splice(Number(b.getAttribute('data-del')), 1); renderPerturbs(); };
    });
  }

  /**
   * 规范化"多编组计划"并交给引擎。
   * @param {string} input 界面形如 "1:8,3:2"（列车ID:车厢数）
   * @returns {string} 引擎形态（**同样**是"列车ID:车厢数"，只做格式校验与范围夹取）
   *
   * 【为什么不再做"车厢数 → 整车定员"的换算】
   *   早期版本受限于"车厢数是编译期常量"，只能把编组差异折算成整车定员下发。
   *   本轮已在内核里加入**可变编组**（`TrainCarCountTable()` + `Train::Cars`），
   *   每列车的车门条件循环都按各自的车厢数走，因此现在下发的就是**真实车厢数**：
   *   引擎自己按 `车厢数 × 每车厢定员(500)` 算整车定员、按车厢数建车门条件。
   *   换算职责回到引擎一侧，前端只做校验，避免两边各算一遍导致口径不一致。
   */
  function buildFormationPlan(input) {
    var raw = String(input || '').trim();
    if (!raw) return '';
    var out = [];
    raw.split(',').forEach(function (tok) {
      var kv = String(tok).split(':');
      if (kv.length !== 2) return;                       // 格式不对的项直接跳过
      var tid = parseInt(kv[0], 10), cars = parseInt(kv[1], 10);
      if (!isFinite(tid) || !isFinite(cars) || tid <= 0 || cars <= 0) return;
      // 与引擎主机的 FORMATION_CAR_MIN/MAX 保持一致，避免下发了引擎会夹取的值
      if (cars < 1) cars = 1;
      if (cars > OPT_CAR_MAX) cars = OPT_CAR_MAX;
      out.push(tid + ':' + cars);
    });
    return out.join(',');
  }

  /**
   * 渲染「约束求解结论」（车底周转 / 安全行车间隔）—— 由引擎在自建时刻表后求解并导出。
   * @returns {void}
   * 数据来源：`/api/dataset/records` 的 `meta.constraints`（主机写入 dataset.json 的 scenario 段）。
   * 为什么放在 ⑩ 视图：这三个阈值就在这里配置，结论紧邻参数才便于"改一个值、看它怎么变"。
   */
  function renderConstraints() {
    var el = document.getElementById('rs-sc-constraints');
    if (!el) return;
    // overview 只带 meta/stats/config，**不含** scenario 段，因此约束结论必须从
    // /api/dataset（= 完整 dataset.json）里取。结果缓存一次，避免每次 paint 都拉 700KB。
    if (CONSTRAINTS === undefined) {
      el.innerHTML = '<div class="ana-note">正在读取约束求解结论…</div>';
      API.dataset().then(function (d) {
        CONSTRAINTS = (d && d.scenario && d.scenario.constraints) || null;
        renderConstraints();
      }, function () { CONSTRAINTS = null; renderConstraints(); });
      return;
    }
    var c = CONSTRAINTS;
    if (!c) {
      el.innerHTML = '<div class="empty">当前数据集没有约束求解结论，重跑一次引擎即可生成</div>';
      return;
    }
    var h = '<div class="ana-title">约束求解结论<span class="ana-note">参数改了需重跑</span></div>';
    h += RSChart.kpis([
      { label: '计划班次数', value: RSUtil.num(c.services) },
      { label: '所需最少车底（列）', value: RSUtil.num(c.fleetRequired),
        cls: c.fleetFeasible ? '' : 'bad' },
      { label: '实际最小折返时间', value: c.turnaroundMin >= 0 ? (RSUtil.num(c.turnaroundMin) + ' s') : '—',
        cls: c.turnaroundViolations > 0 ? 'warn' : 'good' },
      { label: '折返作业违例', value: RSUtil.num(c.turnaroundViolations),
        cls: c.turnaroundViolations > 0 ? 'bad' : 'good' },
      { label: '实际最小追踪间隔', value: c.headwayWorst ? (RSUtil.num(c.headwayWorst) + ' s') : '—',
        cls: c.headwayViolations > 0 ? 'warn' : 'good' },
      { label: '安全间隔违例', value: RSUtil.num(c.headwayViolations),
        cls: c.headwayViolations > 0 ? 'bad' : 'good' },
      { label: '可用车底是否够用', value: c.fleetFeasible ? '够用' : '不足',
        cls: c.fleetFeasible ? 'good' : 'bad' }
    ]);
    h += '<div class="ana-note">三项均为时刻表事后解算，不改变推演；要变成硬约束需改内核。</div>';
    el.innerHTML = h;
    TableFit.scheduleAll(el);
  }

  /**
   * 按当前表单配置运行引擎，并重载全局数据。
   * @param {string} [schedulePath] 可选的"需求计划表 CSV 路径"（用随机客流生成时传入）
   * @returns {void}（异步；引擎 stdout 写入 #rs-sc-out）
   *
   * 组装规则（重要，避免把空值下发给引擎）：
   *   · 所有空字符串/0/NaN 的可选参数最终会被 `delete` 掉（见函数末尾的清理循环），
   *     因此引擎不会收到 "headwayPlan: ''" 这种无意义值；
   *   · 小交路只在格式合法（两个数、a>0、b>a）时才写入 shortTurnFrom/To；
   *   · expressRatio 只在填了快车停站方案时才有意义，故有条件地写入；
   *   · perturb 为扰动规约串数组。
   * 成功后：RSApp.loadAll(true) 重载全部数据集，并让 ⑭ 冲突视图失效重算。
   */
  function runWithConfig(schedulePath) {
    var host = document.querySelector('#view-scenario');
    var out = RSUtil.$('#rs-sc-out', host);
    // 简写取值函数：g('rs-sc-sec') 等价于读表单值
    var g = function (id) { return RSUtil.$('#' + id, host).value; };
    // 复选框没有 .value，必须读 .checked（用 g() 会得到 'on'，是常见陷阱）
    var readChk = function (id) {
      var el = RSUtil.$('#' + id, host);
      return !!(el && el.checked);
    };
    var p = {
      simSeconds: Number(g('rs-sc-sec')),
      steps: Number(g('rs-sc-steps')),
      stageSeconds: Number(g('rs-sc-stage')),
      groupMode: Number(g('rs-sc-group')),
      traceFrom: Number(g('rs-sc-tf')),
      traceTo: Number(g('rs-sc-tt')),
      traceStations: g('rs-sc-ts'),
      traceStep: Number(g('rs-sc-tstep')),
      seriesStep: Number(g('rs-sc-sstep')),
      // 复杂运营模式
      headwayPlan: (g('rs-sc-hw') || '').trim() || undefined,
      jitterSec: Number(g('rs-sc-jit')) || undefined,
      seed: Number(g('rs-sc-seed')) || undefined,
      expressStations: (g('rs-sc-ex') || '').trim() || undefined,
      expressRatio: (g('rs-sc-ex') || '').trim() ? Number(g('rs-sc-exr')) : undefined,
      skipServices: (g('rs-sc-skip') || '').trim() || undefined,
      trainOffsets: (g('rs-sc-off') || '').trim() || undefined,
      trainCapacity: Number(g('rs-sc-cap')) || undefined,
      perturb: PERTURBS.slice()
    };
    // 小交路区段 "a,b" → shortTurnFrom/shortTurnTo（只有格式合法才下发）
    var st = (g('rs-sc-st') || '').trim();
    if (st) {
      var ab = st.split(',').map(function (x) { return Number(x); });
      if (ab.length >= 2 && ab[0] > 0 && ab[1] > ab[0]) {
        p.shortTurnFrom = ab[0]; p.shortTurnTo = ab[1];
        // 折返（小交路）列车比例：**本次修复的一处真实缺陷**——
        // 表单里早就有"折返列车比例"输入框，但此前从未写进请求体，
        // 于是引擎永远按命令行默认 0.5 跑，用户在界面上改它没有任何效果。
        // 引擎主机的参数名是 shortTurnRatio（见 engine_host.run_engine → --short-turn-ratio），
        // 且只在给了小交路区段时才有意义，故与 shortTurnFrom/To 一起下发。
        var str = Number(g('rs-sc-str'));
        p.shortTurnRatio = isFinite(str) ? Math.min(1, Math.max(0, str)) : 0.5;
      }
    }
    if (schedulePath) p.schedule = schedulePath;      // 用随机客流运行时指定 CSV
    // ---- 本轮新增：候车区安全容量（硬门控）与多编组（逐车定员）----
    // 0 / 空值表示"不下发"，从而保持引擎默认行为（安全容量=10000 即不限制、编组统一 4 车厢）。
    var platCap = Number(g('rs-sc-platcap'));
    if (isFinite(platCap) && platCap > 0) p.platformSafetyCapacity = Math.round(platCap);
    var formPlan = buildFormationPlan(g('rs-sc-form'));
    if (formPlan) p.formationPlan = formPlan;
    // 约束模型阈值（0 = 不下发，保持引擎不校核的默认行为）
    var tTurn = Number(g('rs-sc-turn'));
    if (isFinite(tTurn) && tTurn > 0) p.minTurnaroundSec = Math.round(tTurn);
    var tHead = Number(g('rs-sc-head'));
    if (isFinite(tHead) && tHead > 0) p.minHeadwaySec = Math.round(tHead);
    var tFleet = Number(g('rs-sc-fleet'));
    if (isFinite(tFleet) && tFleet > 0) p.maxFleetSize = Math.round(tFleet);
    // ---- 折返作业（真正进事件调度）----
    // 关闭时**一个 --turnback* 参数都不下发**，引擎保持"终点站离站销毁"的基线路径。
    var tbOn = readChk('rs-sc-tb');
    if (tbOn) {
      p.turnback = 1;
      var tbt = Number(g('rs-sc-tbt'));
      if (isFinite(tbt) && tbt > 0) p.turnbackTime = Math.round(tbt);
      var tbk = Number(g('rs-sc-tbk'));
      if (isFinite(tbk) && tbk > 0) p.turnbackTracks = Math.round(tbk);
      var tbf = (g('rs-sc-tbf') || '').trim();
      if (tbf) p.turnbackFile = tbf;      // 路径必须存在，后端会先校验再起进程
    }
    // ---- 走行速度分布（G9）----
    // 【为什么要判空而不是直接 Number()】这两个控件的默认值就是"引擎默认口径"
    // （J=0.30 / seed=0）。若用户没改过，下发的值与引擎默认完全相同，结果一致；
    // 但为了让请求体保持精简、且避免把 0 误当"未填"，这里对空串跳过、对其余显式下发。
    var wj = (g('rs-sc-wj') || '').trim();
    if (wj !== '') { var wjv = Number(wj); if (isFinite(wjv)) p.walkJitter = wjv; }
    var ws = (g('rs-sc-ws') || '').trim();
    if (ws !== '') { var wsv = Number(ws); if (isFinite(wsv)) p.walkSeed = Math.max(0, Math.round(wsv)); }
    var wtj = (g('rs-sc-wtj') || '').trim();
    if (wtj !== '') { var wtjv = Number(wtj); if (isFinite(wtjv)) p.walkTimeJitter = wtjv; }
    // 走行分布轴① 慢速乘客子群
    var wsr = (g('rs-sc-wsr') || '').trim();
    if (wsr !== '') { var wsrV = Number(wsr); if (isFinite(wsrV)) p.walkSlowRatio = wsrV; }
    var wsf = (g('rs-sc-wsf') || '').trim();
    if (wsf !== '') { var wsfV = Number(wsf); if (isFinite(wsfV)) p.walkSlowFactor = wsfV; }
    // 走行分布轴② 出入口位置差异
    var ews = (g('rs-sc-ews') || '').trim();
    if (ews !== '') { var ewsV = Number(ews); if (isFinite(ewsV)) p.entranceWalkSec = Math.max(0, Math.round(ewsV)); }
    var ewp = (g('rs-sc-ewp') || '').trim();
    if (ewp !== '') { var ewpV = Number(ewp); if (isFinite(ewpV)) p.entranceWalkSpreadSec = Math.max(0, Math.round(ewpV)); }
    // 清理 undefined 键：JSON.stringify 会把 undefined 键丢掉，但显式删除更直观，
    // 也保证界面上回显的"参数"与实际下发的完全一致。
    Object.keys(p).forEach(function (k) { if (p[k] === undefined) delete p[k]; });

    out.textContent = '正在运行 test01 引擎…\n参数: ' + JSON.stringify(p) + '\n';
    RSApp.toast('引擎运行中…');
    API.engineRun(p).then(function (r) {
      out.textContent += (r.ok ? '✔ 完成' : '✘ 失败') + ' · 用时 ' + r.elapsed + 's\n' + (r.output || '');
      RSApp.toast(r.ok ? ('运行完成（' + r.elapsed + 's）') : '运行失败', !r.ok);
      if (r.ok) {
        // 数据集被覆盖 → 重载全局快照；并让冲突视图丢弃缓存（其校验结果依赖数据集）
        CONSTRAINTS = undefined;      // 约束结论随数据集一起变了，必须重新取
        RSApp.loadAll(true);
        if (window.ViewConflict && ViewConflict.invalidate) ViewConflict.invalidate();
        // 课题要求"冲突疏解开关"可配置：开关只作用于**前端流程**（见 paint 里的说明）
        afterRunConflictFlow();
      }
    }, function (e) { out.textContent += '✘ ' + e.message; RSApp.toast('运行失败：' + e.message, true); });
  }

  /**
   * 引擎运行成功后的"冲突识别与疏解"前端流程（由 ⑥ 区块的两个开关控制）。
   * @returns {void}（异步）
   *
   * 流程（**全部是前端行为，不改变引擎语义**）：
   *   ① 若"运行后自动做冲突识别"打开 → GET /api/conflicts（后端在刚导出的数据集上做约束校核）；
   *      有 high 级冲突时提示条数并引导到 ⑭ 视图看逐条明细与疏解方案；
   *   ② 若"发现可执行方案时自动回填"也打开 → GET /api/conflicts/resolve 取规则式方案，
   *      把第一个 feasible 方案的 runParams **回填到本表单**，等你确认后再点运行。
   *
   * 为什么"自动疏解"不是自动重跑：一次规则式疏解往往要把整段仿真重跑数轮，
   * 未经确认就连环重跑会覆盖当前数据集、也会让使用者失去对场景的控制权；
   * 因此这里只做到"参数回填 + 明确提示"，重跑仍需人点一次按钮。
   */
  function afterRunConflictFlow() {
    var host = document.querySelector('#view-scenario');
    if (!host) return;
    var cbCheck = RSUtil.$('#rs-sc-ccheck', host);
    if (!cbCheck || !cbCheck.checked) return;

    API.conflicts({}).then(function (c) {
      if (!c || c.ok === false) return;
      var sm = c.summary || {};
      var high = Number(sm.high || 0);
      if (!high) {
        RSApp.toast('冲突识别：本次运行未发现高级别冲突');
        return;
      }
      RSApp.toast('冲突识别：发现 ' + high + ' 条高级别冲突，已切到「⑭ 冲突识别与疏解」查看明细');
      // 注意：日志必须走 RSApp.log（对外导出的是 log/toast/modal…），
      // 而**不是** RSApp.logMsg —— logMsg 只挂在内部状态对象 app 上（app.logMsg），
      // 写成 RSApp.logMsg 会抛 "is not a function"，并被全局 unhandledrejection 捕获成红色错误日志。
      RSApp.log('冲突识别：high=' + high + ' / na=' + (sm.na || 0) + ' / ok=' + (sm.ok || 0), 'warn');

      var cbAuto = RSUtil.$('#rs-sc-cauto', host);
      if (!cbAuto || !cbAuto.checked) { RSApp.navigate('conflict'); return; }

      // 取规则式疏解方案：后端会先重算一遍冲突，因此耗时与上一步同级（api.js 给了 120s 超时）
      return API.resolve({}).then(function (rr) {
        var plans = (rr && rr.plans) || [];
        var pick = null;
        for (var i = 0; i < plans.length; i++) {
          if (plans[i] && plans[i].feasible && plans[i].runParams) { pick = plans[i]; break; }
        }
        if (!pick) { RSApp.toast('自动疏解：暂无带可执行参数的方案', true); RSApp.navigate('conflict'); return; }
        applyRunParams(pick.runParams);
        RSApp.toast('自动疏解：已把方案「' + pick.name + '」的参数回填到本页表单，确认后点「运行」执行');
        RSApp.log('自动疏解方案已回填：' + pick.name + ' —— ' + (pick.action || ''), 'info');
        RSApp.navigate('conflict');
      });
    }).catch(function (e) {
      // 冲突校核失败不应影响"引擎已跑完"这个主结果，只记日志
      RSApp.log('冲突识别失败：' + (e && e.message ? e.message : e), 'warn');
    });
  }

  // 供「⑭ 冲突识别」的"执行并重跑"调用：把主机的场景参数同步到表单，再执行
  /**
   * 把"疏解方案返回的运行参数"回填到本视图表单。
   * @param {Object} rp 含 headwayPlan / trainOffsets / trainCapacity 的方案对象
   * @returns {boolean} 是否成功回填（视图未渲染时返回 false）
   * 用途：⑭ 冲突视图给出规则式疏解方案后，点"执行并重跑"→ 在这里把方案写进表单 →
   *       用户能直观看到"疏解到底改了哪个参数"，而不是黑盒地跑一次。
   */
  function applyRunParams(rp) {
    if (!rp) return false;
    var host = document.querySelector('#view-scenario');
    if (!host) return false;
    if (rp.headwayPlan) { var e1 = RSUtil.$('#rs-sc-hw', host); if (e1) e1.value = rp.headwayPlan; }
    if (rp.trainOffsets) { var e2 = RSUtil.$('#rs-sc-off', host); if (e2) e2.value = rp.trainOffsets; }
    if (rp.trainCapacity) { var e3 = RSUtil.$('#rs-sc-cap', host); if (e3) e3.value = rp.trainCapacity; }
    // 疏解方案还可能带小交路与折返比例（routing 类方案），这两个字段此前会被静默丢弃，
    // 导致"回填"看起来生效了、实际跑的还是旧交路。这里一并回填。
    if (rp.shortTurnFrom && rp.shortTurnTo) {
      var e4 = RSUtil.$('#rs-sc-st', host); if (e4) e4.value = rp.shortTurnFrom + ',' + rp.shortTurnTo;
    }
    if (rp.shortTurnRatio !== undefined && rp.shortTurnRatio !== null) {
      var e5 = RSUtil.$('#rs-sc-str', host); if (e5) e5.value = rp.shortTurnRatio;
    }
    if (rp.expressStations) { var e6 = RSUtil.$('#rs-sc-ex', host); if (e6) e6.value = rp.expressStations; }
    if (rp.expressRatio !== undefined && rp.expressRatio !== null) {
      var e7 = RSUtil.$('#rs-sc-exr', host); if (e7) e7.value = rp.expressRatio;
    }
    if (rp.skipServices) { var e8 = RSUtil.$('#rs-sc-skip', host); if (e8) e8.value = rp.skipServices; }
    if (rp.jitterSec !== undefined && rp.jitterSec !== null) { var e9 = RSUtil.$('#rs-sc-jit', host); if (e9) e9.value = rp.jitterSec; }
    if (rp.seed !== undefined && rp.seed !== null) { var e10 = RSUtil.$('#rs-sc-seed', host); if (e10) e10.value = rp.seed; }
    // 约束阈值与折返：这五项此前会被静默丢弃（后端 _merge_base 已补齐，前端也必须回填），
    // 否则"执行并重跑"看起来生效、实际跑的还是旧口径。
    if (rp.minTurnaroundSec !== undefined && rp.minTurnaroundSec !== null) { var e11 = RSUtil.$('#rs-sc-turn', host); if (e11) e11.value = rp.minTurnaroundSec; }
    if (rp.minHeadwaySec !== undefined && rp.minHeadwaySec !== null) { var e12 = RSUtil.$('#rs-sc-head', host); if (e12) e12.value = rp.minHeadwaySec; }
    if (rp.maxFleetSize !== undefined && rp.maxFleetSize !== null) { var e13 = RSUtil.$('#rs-sc-fleet', host); if (e13) e13.value = rp.maxFleetSize; }
    if (rp.platformSafetyCapacity !== undefined && rp.platformSafetyCapacity !== null) { var e14 = RSUtil.$('#rs-sc-platcap', host); if (e14) e14.value = rp.platformSafetyCapacity; }
    if (rp.formationPlan) { var e15 = RSUtil.$('#rs-sc-form', host); if (e15) e15.value = rp.formationPlan; }
    // 折返开关是复选框，必须设 .checked（.value 无效）
    if (rp.turnback !== undefined && rp.turnback !== null) {
      var e16 = RSUtil.$('#rs-sc-tb', host);
      if (e16) e16.checked = !!Number(rp.turnback);
    }
    if (rp.turnbackTime !== undefined && rp.turnbackTime !== null) { var e17 = RSUtil.$('#rs-sc-tbt', host); if (e17) e17.value = rp.turnbackTime; }
    if (rp.turnbackTracks !== undefined && rp.turnbackTracks !== null) { var e18 = RSUtil.$('#rs-sc-tbk', host); if (e18) e18.value = rp.turnbackTracks; }
    if (rp.turnbackFile) { var e19 = RSUtil.$('#rs-sc-tbf', host); if (e19) e19.value = rp.turnbackFile; }
    // 走行速度分布（G9）
    if (rp.walkJitter !== undefined && rp.walkJitter !== null) { var e20 = RSUtil.$('#rs-sc-wj', host); if (e20) e20.value = rp.walkJitter; }
    if (rp.walkSeed !== undefined && rp.walkSeed !== null) { var e21 = RSUtil.$('#rs-sc-ws', host); if (e21) e21.value = rp.walkSeed; }
    if (rp.walkTimeJitter !== undefined && rp.walkTimeJitter !== null) { var e22 = RSUtil.$('#rs-sc-wtj', host); if (e22) e22.value = rp.walkTimeJitter; }
    if (rp.walkSlowRatio !== undefined && rp.walkSlowRatio !== null) { var e23 = RSUtil.$('#rs-sc-wsr', host); if (e23) e23.value = rp.walkSlowRatio; }
    if (rp.walkSlowFactor !== undefined && rp.walkSlowFactor !== null) { var e24 = RSUtil.$('#rs-sc-wsf', host); if (e24) e24.value = rp.walkSlowFactor; }
    if (rp.entranceWalkSec !== undefined && rp.entranceWalkSec !== null) { var e25 = RSUtil.$('#rs-sc-ews', host); if (e25) e25.value = rp.entranceWalkSec; }
    if (rp.entranceWalkSpreadSec !== undefined && rp.entranceWalkSpreadSec !== null) { var e26 = RSUtil.$('#rs-sc-ewp', host); if (e26) e26.value = rp.entranceWalkSpreadSec; }
    return true;
  }

  // 把辅助方法挂到视图对象上（main.js 以 View<Key> 注册视图）
  // 这两个方法会被别的视图跨视图调用（⑭ 用 applyRunParams、⑬⑭ 也可用 runWithConfig）
  view.applyRunParams = applyRunParams;
  view.runWithConfig = runWithConfig;
  return view;
})();
