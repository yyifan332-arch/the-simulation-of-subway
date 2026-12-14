/* ============================================================================
   viewAlgo.js —— ⑭ 算法接口与数据集（课题的"多算法友好接口 + 数据生成"）

   三块内容，全部是**真实可调用**的接口（不是文档占位）：
     ① 适应度函数接口  —— POST /api/opt/fitness：给定决策参数 → 真跑一次引擎 → 返回标量目标值 + 可解释分量
     ② 强化学习环境    —— POST /api/rl/reset · /api/rl/step：Gym 风格的 reset/step/observation/reward
     ③ 数据集生成      —— GET /api/dataset/records：课题要求的「列车运行记录」+「车站客流演化日志」

   【本次补注：视图编号订正】上面这行"⑭"是上一版布局的编号。当前 main.js 的视图
   注册表里本视图编号为 ⑮（key = 'algo'，script = viewAlgo.js，归属"分析与接口"组）。
   下面注释中出现的"⑭"一律按旧编号理解，实际以 main.js 的 RS_VIEWS 为准。

   【文件定位】
      整页"接口工作台"视图（不用 RSViewFactory）。它和别的视图最大的不同是：
      **它有写操作**。①②③ 三个区块里，适应度评估与 RL 的 reset/step 都会真正驱动
      test01 引擎重跑（POST），因此本视图是"前端少数能改变后端数据集的入口之一"
      （另两个是 ⑫ 引擎与数据 视图的编译/运行，以及 ⑩ 场景配置的扰动重跑）。
      正因如此，POST 类接口在 api.js 里被刻意排除在请求去重之外（连点两次=两次操作）。

   【要解决的问题】
      课题要求"面向多算法友好"：任何 GA / ALNS / RL 研究者都应该能只写自己的算法，
      不必碰仿真内核。本视图把三件事固定成契约并**当场可验证**：
        · 适应度：参数 dict → 标量目标值 + 可解释分量（每次调用真跑一次引擎）；
        · 环境：Gym 风格的 reset/step/observation/reward（回合式，因为内核是批处理）；
        · 数据集：课题要求的两张结构化记录表，可直接下载 CSV 拿去微调/训练。

   【依赖的全局对象】
      API      —— fitness / rlSpec / rlReset / rlStep / datasetRecords / datasetRecordsUrl
      RSChart  —— kpis（指标卡，本视图大量使用）
      RSUtil   —— esc / num / pct / $ / download（纯前端 Blob 下载）
      TableFit —— scheduleAll：宽表（动作空间、两张记录表）渲染后自适应
      注意：本视图**不用** RSApp.app.data.*，数据全部是"点一次取一次"的即时结果，
      因此没有缓存失效问题；三个模块级变量只用来记住"当前展示的是哪一份结果"。

   【关键数据结构】
      ① 适应度 POST /api/opt/fitness
         body = { weights:{wait,travel,abandon,overcrowd}, simSeconds, perturb:[ "offline:1800:3" … ] }
         返回 { ok, objective, components:{averageWaitTime, averageTravelTime,
                abandonRate, overcrowdPersonStages}, weights, stats, run:{elapsed,params},
                contract:{input,output,usage} }
         目标函数（越小越好，见 server/analysis.py::fitness）：
           J = w1·平均等待 + w2·平均行程 + w3·弃乘率×3600 + w4·超容(人·阶段)×0.5
         其中 overcrowdPersonStages = Σ_站 Σ_阶段 max(0, poolPeak − 候车区安全容量270)：
         它是"人·阶段"量纲的拥塞积分，不是人数峰值。
         弃乘率乘 3600 是为了折算成"等效秒"，与等待/行程同量纲后加权才有意义。
      ② RL 环境
         GET  /api/rl/spec   → { ok, actionSpace:[{name,desc,args}], note }
            4 个动作：noop（空操作）/ interrupt_train（列车中断，引擎事件43 掉线清退）
                      / skip_station（跳站，引擎事件41）/ evacuate（紧急疏散，引擎事件40）
         POST /api/rl/reset  body={simSeconds}  → { ok, step:0, observation, reward, actionSpace, elapsed, envSpec }
         POST /api/rl/step   body={action, args} → { ok, step, observation, reward, done:true, info:{applied,spec,elapsed} }
         observation 字段（server/analysis.py::rl_observation）：
             totalPassengers / departed / abandoned / unfinished /
             averageWaitTime / averageTravelTime / peakOnboard（断面载客峰值）/
             platformPeak（各站各阶段 poolPeak 的最大值）/ waitQueuePeak / abnormalEvents
         reward = −(平均等待 + 0.2×平均行程 + 3600×弃乘率)  —— 与 fitness 同源取负，越大越好
         语义提醒：test01 是批处理内核，step 不是"推进一个 tick"，而是
         "施加一个动作后重跑一次完整推演"，所以 done 恒为 true（回合式）。
      ③ 数据集 GET /api/dataset/records
         返回 { ok, meta:{engine,simSeconds,endTime,tickSeconds,stationCount,trainCount,
                groupMode,schedule,generatedAt,wallTimeSec,speedup,stageSeconds},
                trainRecords:[{trainID,direction,station,arrive,depart,dwell,boarded,alighted,onboard,loadFactor}],
                stationFlow:[{station,t0,t1,arrivals,boardings,alightings,waitPeak,poolPeak,poolAvg,avgWait,sampleCount}],
                stats, schema:{trainRecords,stationFlow,note} }
         CSV 直链：/api/dataset/records.csv?kind=train_records | station_flow

   【注意事项】
      · 三个接口都可能很慢（每次都要真跑引擎）：api.js 给它们配了 900s 超时，
        本视图在等待期间把对应区块替换成"正在运行…/reset 中…"文案。
      · bindRl() 用**事件委托**挂在 #view-algo 上，只绑一次（靠 onConfig 的 data-built 守卫）；
        这是必要的，因为动作空间的按钮是异步渲染出来的（spec 到手才画），逐个绑会漏。
      · doRlStep 的动作参数是**前端写死的示例值**（trainID=3、at=1200、stationID=7 等）：
        本视图的定位是"证明接口可用"，不是参数编辑器；接入真实算法时由算法决定这些参数。
      · 数据集两表都只显示前 400 条（页面性能），全量走 CSV/JSON 导出。
      · 本视图不轮询、不自动刷新：所有结果都需要用户显式点击后重新取。
   ============================================================================ */
var ViewAlgo = (function () {
  /* 三个模块级状态变量：分别缓存"最近一次拿到的" RL 环境规格 / 数据集记录 / 适应度结果。
     它们只服务于"重复渲染"（例如切回视图不用重新请求），不参与任何计算。
     注意它们**不**随引擎重跑而失效：引擎重跑后请点按钮重新取（本视图刻意不做自动刷新）。 */
  var spec = null, rec = null, fit = null;

  var view = {
    /**
     * 首次装配：一次性写出三大区块的骨架（表单 + 三个结果容器 + 两组按钮），并绑定各自的事件。
     * @param {Object} app 主控对象（本函数不使用其字段）
     * @returns {void}
     * 副作用：给宿主打 data-built="1"、写 innerHTML、给 4 个按钮挂 onclick、调用 bindRl() 挂事件委托。
     * 幂等：已带 data-built 时直接跳过 —— 关键，因为 bindRl() 在宿主上加了委托监听，
     *       重复执行会叠加多个监听器（同一次点击就会触发多次 reset/step，从而多次重跑引擎）。
     */
    onConfig: function (app) {
      var host = document.querySelector('#view-algo');
      if (host && !host.getAttribute('data-built')) {
        host.setAttribute('data-built', '1');
        host.innerHTML =
          '<div class="ana-title">适应度函数</div>' +
          '<div class="frm">' +
          '<div class="fld"><label>w_等待</label><input type="number" id="rs-al-w1" value="1.0" step="0.1"></div>' +
          '<div class="fld"><label>w_行程</label><input type="number" id="rs-al-w2" value="0.2" step="0.1"></div>' +
          '<div class="fld"><label>w_弃乘</label><input type="number" id="rs-al-w3" value="1.0" step="0.1"></div>' +
          '<div class="fld"><label>w_超容</label><input type="number" id="rs-al-w4" value="2.0" step="0.1"></div>' +
          '<div class="fld"><label>候选解：仿真时长（s）</label><input type="number" id="rs-al-sec" value="3600" min="300" step="300"></div>' +
          '<div class="fld"><label>候选解：扰动（可选）</label><input type="text" id="rs-al-pt" placeholder="offline:1800:3"></div>' +
          '<button class="tlb primary" id="rs-al-fit">评估适应度</button>' +
          '</div>' +
          '<div id="rs-al-fitout"><div class="empty">尚未评估</div></div>' +
          '<div class="ana-title">强化学习环境</div>' +
          '<div id="rs-al-rl"><div class="empty">正在读取环境规格…</div></div>' +
          '<div class="ana-title">数据集生成</div>' +
          '<div class="ana-row">' +
          '<button class="tlb" id="rs-al-load">读取数据集记录</button>' +
          '<button class="tlb" id="rs-al-csv1">列车运行记录 CSV</button>' +
          '<button class="tlb" id="rs-al-csv2">车站客流演化日志 CSV</button>' +
          '<button class="tlb" id="rs-al-json">全量 JSON</button>' +
          '</div>' +
          '<div id="rs-al-rec"><div class="empty">点击「读取当前数据集记录」</div></div>';
        // 主按钮：跑一次真实适应度评估（最慢的一个动作，文案里已提示"真跑一次引擎"）
        RSUtil.$('#rs-al-fit').onclick = doFitness;
        RSUtil.$('#rs-al-load').onclick = loadRecords;
        // 两个 CSV 走**浏览器直链**（后端流式生成），前端不必把 10 万行读进内存
        RSUtil.$('#rs-al-csv1').onclick = function () { window.location.href = API.datasetRecordsUrl('train_records'); };
        RSUtil.$('#rs-al-csv2').onclick = function () { window.location.href = API.datasetRecordsUrl('station_flow'); };
        // 全量 JSON：必须走 API + Blob（要的是解析后的对象），缩进 1 空格以控制体积
        RSUtil.$('#rs-al-json').onclick = function () {
          API.datasetRecords().then(function (d) {
            RSUtil.download('test01_dataset_records.json', JSON.stringify(d, null, 1), 'application/json');
          });
        };
        // RL 区块的按钮是异步渲染出来的，只能走事件委托（见 bindRl 注释）
        bindRl();
      }
    },

    /**
     * 每次切到本视图时调用：补齐两块"首次需要网络"的内容。
     * @param {Object} app 主控对象
     * @returns {void}（异步）
     * 副作用：可能各发起 1 次 GET（/api/rl/spec 与 /api/dataset/records）。
     * 设计取舍：只补"还没有的"（!spec / !rec），已有数据不重复拉 ——
     *           这两个接口本身不跑引擎，但仍没必要每次切视图都打一遍。
     * 注意：fit（适应度结果）与 RL 的观测**不会**在这里自动重取，因为那需要真跑引擎。
     */
    onShow: function (app) {
      this.onConfig(app);
      if (!spec) { loadRlSpec(); }
      if (!rec) { loadRecords(); }
    },

    /* 离开视图：无定时器/订阅，无需清理（保留钩子以符合统一生命周期） */
    onHide: function () { },

    /* 尺寸变化：内容是文档流 + 横向滚动表格，宽度由 CSS/TableFit 处理，无需重算 */
    setSize: function () { },

    /* 布局统一重绘入口：本视图没有"数据变了要重画"的全局信号（结果都在本地变量里），故为空实现 */
    render: function () { }
  };

  /* ================================================================ ① 适应度 */
  /**
   * 读取表单里的决策参数与权重，调用适应度接口（会真跑一次引擎），并把结果画成 KPI + 契约表。
   * @returns {void}（异步；本函数没有入参与返回值，全部通过 DOM 读写）
   * 副作用：
   *   · 立即把 #rs-al-fitout 换成"正在运行…"；
   *   · POST /api/opt/fitness（900s 超时，服务端会 subprocess 调 tf_export.exe）；
   *   · 成功后写 fit（模块级变量）并重写 #rs-al-fitout，末尾 TableFit.scheduleAll(out)。
   * 边界：
   *   · 业务软失败 {ok:false}（如引擎未编译/计划表缺失）→ 显示 r.error，不写 fit；
   *   · 硬失败（超时/HTTP 非 2xx）→ 第二个回调显示"评估失败：…"；
   *   · 表单元素缺失时 RSUtil.$ 返回 null，后面的 .value 会抛错 —— 这是有意的：
   *     骨架没建起来（onConfig 未执行）属于装配错误，应当立刻暴露而不是静默送出空参数。
   */
  function doFitness() {
    var host = document.querySelector('#view-algo');
    var out = RSUtil.$('#rs-al-fitout', host);
    var body = {
      // 权重顺序与后端 analysis.fitness 解包的键名一一对应（wait/travel/abandon/overcrowd）
      weights: {
        wait: Number(RSUtil.$('#rs-al-w1', host).value),
        travel: Number(RSUtil.$('#rs-al-w2', host).value),
        abandon: Number(RSUtil.$('#rs-al-w3', host).value),
        overcrowd: Number(RSUtil.$('#rs-al-w4', host).value)
      },
      // 候选解 = 仿真时长（引擎的 --sim-seconds）
      simSeconds: Number(RSUtil.$('#rs-al-sec', host).value),
      // 扰动是可选项：留空则传空数组（后端会当成"无扰动"）。
      // 格式形如 "offline:1800:3"（类型:时刻:参数…），与 ⑩ 场景配置里拼的 spec 同一套语法。
      perturb: (RSUtil.$('#rs-al-pt', host).value || '').trim() ? [RSUtil.$('#rs-al-pt', host).value.trim()] : []
    };
    out.innerHTML = '<div class="empty">正在运行引擎评估适应度…</div>';
    API.fitness(body).then(function (r) {
      if (r.ok === false) { out.innerHTML = '<div class="empty err">' + RSUtil.esc(r.error) + '</div>'; return; }
      fit = r;
      var c = r.components;      // 可解释分量：把标量 J 拆成 4 项，便于判断"这次为什么变差"
      var h = RSChart.kpis([
        // J 标成绿色（good）是因为它是"越小越好"的主指标，不是"越大越好"
        { label: '目标函数 J（越小越好）', value: RSUtil.num(r.objective, 2), cls: 'good' },
        { label: '平均等待（s）', value: RSUtil.num(c.averageWaitTime, 2) },
        { label: '平均行程（s）', value: RSUtil.num(c.averageTravelTime, 2) },
        // RSUtil.pct 接受的是 0~1 的比率（后端 abandonRate 已归一），不要再 ×100
        { label: '弃乘率', value: RSUtil.pct(c.abandonRate) },
        { label: '候车区超容（人·阶段）', value: RSUtil.num(c.overcrowdPersonStages) },
        // run.elapsed 是引擎子进程的真实墙钟耗时（不含网络与 Flask 开销）
        { label: '引擎耗时', value: RSUtil.num(r.run.elapsed, 2) + ' s' }
      ]);
      // 契约表把后端的自述原样展示：GA/ALNS 侧只需要把"个体编码"映射成这里的 body，
      // 因此这一行"用法"就是给算法作者看的接入说明（避免他们去读后端源码）
      h += '<div class="ana-title">接口契约</div>';
      h += '<div class="ana-scroll"><table class="tbl"><thead><tr><th class="l">项</th><th class="l">说明</th></tr></thead><tbody>' +
           row('调用方式', 'POST /api/opt/fitness') +
           row('输入', RSUtil.esc(r.contract.input)) +
           row('输出', RSUtil.esc(r.contract.output)) +
           row('用法', RSUtil.esc(r.contract.usage)) +
           // 这里再写一遍目标函数式，是因为它决定了"权重该怎么调"（与 analysis.fitness 保持一致）
           row('目标函数', 'J = w₁·平均等待 + w₂·平均行程 + w₃·弃乘率×3600 + w₄·超容(人·阶段)×0.5') +
           '</tbody></table></div>';
      h += '<div class="ana-note">本次评估真实运行了引擎，耗时 ' + RSUtil.num(r.run.elapsed, 2) + ' s。</div>';
      out.innerHTML = h;
      // 契约表是宽表，渲染后统一排期做宽度自适应
      TableFit.scheduleAll(out);
      // 硬失败分支：不动 fit，也不动上面已渲染的内容（out 当前是"正在运行…"，必须替换掉）
    }, function (e) { out.innerHTML = '<div class="empty err">评估失败：' + RSUtil.esc(e.message) + '</div>'; });
  }

  /**
   * 生成"项 / 值"两列表格的一行。本文件内的小工具（与 viewStructure.js 的同名函数互不影响，
   * 两者都在各自 IIFE 内部）。
   * @param {string} k 左侧项名
   * @param {*} v 右侧值（先 String() 再 esc；注意此处与 viewStructure 不同，
   *              **调用方已经对 v 做过 esc**（见上面 row('输入', RSUtil.esc(...))），
   *              所以本函数再做一次 esc 是幂等的二次转义安全网，不会破坏内容）
   * @returns {string} '<tr>…</tr>'
   */
  function row(k, v) { return '<tr><td class="l">' + RSUtil.esc(k) + '</td><td class="l">' + RSUtil.esc(String(v)) + '</td></tr>'; }

  /* ================================================================ ② RL 环境 */
  /**
   * 取一次 RL 环境规格（动作空间 + 说明），成功后交给 paintRl() 渲染。
   * @returns {void}（异步）
   * 副作用：GET /api/rl/spec；成功后写 spec 并重画 RL 区块；失败时把 #rs-al-rl 换成错误态。
   * 边界：spec 只在这里赋值，onShow 用 !spec 判断"是否已取过"。
   */
  function loadRlSpec() {
    API.rlSpec().then(function (s) {
      spec = s;
      paintRl();
    }, function (e) {
      var el = document.getElementById('rs-al-rl');
      if (el) el.innerHTML = '<div class="empty err">' + RSUtil.esc(e.message) + '</div>';
    });
  }

  /**
   * 在视图宿主上装一次**事件委托**，统一处理 RL 区块内所有 [data-rl] 按钮。
   * @returns {void}
   * 副作用：给 #view-algo 增加一个 click 监听（永久存在，本视图不卸载监听）。
   * 为什么用委托而不是逐个绑定：动作空间按钮是 loadRlSpec 异步返回后才生成的，
   *   而且每次 paintRl() 都会重建它们；委托只绑一次就能覆盖后续所有重建。
   * 边界：e.target 可能是文本节点或 SVG（老浏览器无 closest）→ 用 closest 存在性判断兜底，
   *   拿不到 [data-rl] 直接 return（因此点击区块内其它按钮不会误触发）。
   * 注意：本函数只能被调用一次，重复调用会让同一次点击触发多次 step（见 onConfig 的幂等注释）。
   */
  function bindRl() {
    // 事件委托：RL 区块内的按钮
    var host = document.querySelector('#view-algo');
    host.addEventListener('click', function (e) {
      // closest 自下而上找最近的 [data-rl] 祖先（按钮本身或按钮内的图标）
      var b = e.target.closest ? e.target.closest('[data-rl]') : null;
      if (!b) return;
      var act = b.getAttribute('data-rl');
      // reset 无参数；step 需要用 data-idx 回查动作（spec 在闭包里，可直接取数组元素）
      if (act === 'reset') doRlReset();
      else if (act === 'step') doRlStep(Number(b.getAttribute('data-idx')));
    });
  }

  /**
   * 渲染 RL 区块：左侧 reset 表单 + 动作空间表，右侧"环境观测 / 奖励"结果容器。
   * @returns {void}
   * 副作用：重写 #rs-al-rl 的 innerHTML（会连带清空右侧的观测结果 —— 因此本函数只在
   *         spec 首次到手时调用，不在每次 step 后调用）。
   * 边界：容器不存在或 spec 为空时直接返回（不抛错，因为本函数由异步回调触发）。
   * 说明：动作表里的 noop 行不渲染 step 按钮（它没有参数、也不改变场景，单独跑一次没意义）。
   */
  function paintRl() {
    var el = document.getElementById('rs-al-rl');
    if (!el || !spec) return;
    var h = '<div class="ana-flex" data-rgroup="auto" data-rdir="row" data-rmin="480,240" data-rdefault="62,38"><div class="ana-col">';
    // reset 的仿真时长默认 2400s：比候选解默认值(3600)短，保证"点一下就能较快看到结果"
    h += '<div class="frm"><div class="fld"><label>reset：仿真时长（s）</label><input type="number" id="rs-al-rlsec" value="2400" min="300" step="300"></div>' +
         '<button class="tlb" data-rl="reset">reset</button></div>';
    h += '<div class="ana-title">动作空间<span class="ana-note">' + (spec.actionSpace || []).length + ' 个</span></div>';
    // step 按钮直接放在参数列里：少一列后表格在左栏也能完整显示，不必横向滚动
    h += '<div class="ana-scroll"><table class="tbl rl-table" style="width:100%"><thead><tr><th class="l">动作</th><th class="l">说明</th><th class="l">参数 / 操作</th></tr></thead><tbody>';
    (spec.actionSpace || []).forEach(function (a, i) {
      // data-idx 记录动作在 actionSpace 里的下标：step 时用它回查 a.name 与 a.args 约定
      h += '<tr><td class="l mono">' + RSUtil.esc(a.name) + '</td><td class="l">' + RSUtil.esc(a.desc) + '</td>' +
           '<td class="l">' + rlArgCell(a) +
           (a.name === 'noop' ? '' : ' <button class="tlb small" data-rl="step" data-idx="' + i + '">step</button>') +
           '</td></tr>';
    });
    h += '</tbody></table></div>';
    // 右侧容器 id=rs-al-rlobs 是 doRlReset / doRlStep / paintObs 共同读写的锚点
    h += '</div><div class="ana-col"><div class="ana-title">环境观测 / 奖励</div><div id="rs-al-rlobs"><div class="empty">尚未 reset</div></div>';
    h += '<div class="ana-note">每次 step 重跑一次完整推演，done 恒为 true。</div></div></div>';
    el.innerHTML = h;
  }

  /**
   * 执行一次 reset：用表单里的仿真时长跑一次完整推演，并返回初始观测。
   * @returns {void}（异步）
   * 副作用：POST /api/rl/reset（900s 超时，服务端真跑引擎）；
   *         写入 #rs-al-rlobs 的加载态/结果/错误态。
   * 边界：表单元素缺失时用 {} 兜底并回落到默认 2400s
   *       （`(document.getElementById(x) || {}).value || 2400` 是防御式写法：
   *        元素可能尚未渲染；|| 2400 同时兜住空字符串这种"值缺失"情形）。
   */
  function doRlReset() {
    var el = document.getElementById('rs-al-rlobs');
    if (el) el.innerHTML = '<div class="empty">reset 中（跑一次完整推演）…</div>';
    API.rlReset({ simSeconds: Number((document.getElementById('rs-al-rlsec') || {}).value || 2400) })
      .then(function (r) { paintObs(r); }, function (e) {
        if (el) el.innerHTML = '<div class="empty err">' + RSUtil.esc(e.message) + '</div>';
      });
  }

  /**
   * 动作参数编辑器的字段规格表。
   * @type {Object<string, Array<{k:string, label:string, def:number, min:number, max:number}>>}
   *
   * 参数名必须与 server/analysis.py::rl_step 里取用的键名一致，否则后端会用默认值兜底，
   * 表现为"界面上改了参数但结果没变"。
   * 语义（与引擎异常事件的签名一一对应）：
   *   interrupt_train → 事件43 TriggerTrainOfflineClear(sim, trainID, reason)，at = 触发时刻
   *   skip_station    → 事件41 TriggerSkipStation(sim, trainID, stationID)
   *   evacuate        → 事件40 TriggerEmergencyEvacuation(sim, locationID, locationType, ...)，
   *                     locationType 0=车站 / 1=列车 / 2=区间
   * noop 无需参数，故不在表里（step 按钮也不渲染）。
   *
   * 为什么要有这张表：原实现把参数写死在前端（trainID=3 / at=1200 / stationID=7…），
   * 界面上无法修改 —— 接入真实算法时"必须改前端代码"才能换动作参数，
   * 这与"多算法友好接口"的定位相矛盾。现在改为按本表动态生成输入框。
   */
  var RL_ARGS = {
    interrupt_train: [{ k: 'trainID', label: '列车ID', def: 3, min: 1, max: 500 },
                      { k: 'at', label: '触发时刻(s)', def: 1200, min: 0, max: 200000 }],
    skip_station: [{ k: 'trainID', label: '列车ID', def: 3, min: 1, max: 500 },
                   { k: 'stationID', label: '跳站站号', def: 7, min: 1, max: 20 },
                   { k: 'at', label: '触发时刻(s)', def: 1200, min: 0, max: 200000 }],
    evacuate: [{ k: 'locationID', label: '地点ID', def: 5, min: 0, max: 100 },
               { k: 'locationType', label: '地点类型(0车站/1列车/2区间)', def: 0, min: 0, max: 2 },
               { k: 'at', label: '触发时刻(s)', def: 1200, min: 0, max: 200000 }]
  };

  /**
   * 生成某个动作在动作空间表里的"参数输入"单元格（无参数动作返回 —）。
   * @param {Object} a 动作描述（含 name）
   * @returns {string} HTML 片段
   */
  function rlArgCell(a) {
    var fs = RL_ARGS[a.name];
    if (!fs) return '—';
    return fs.map(function (f) {
      return '<label style="margin-right:6px;white-space:nowrap">' + RSUtil.esc(f.label) +
             '<input type="number" class="tlb" style="width:64px;margin-left:2px" data-rlarg="' + a.name + '.' + f.k +
             '" value="' + f.def + '" min="' + f.min + '" max="' + f.max + '"></label>';
    }).join('');
  }

  /**
   * 从动作空间表里读取某动作的参数输入（读不到时回退到默认值）。
   * @param {string} name 动作名
   * @returns {Object} 形如 { trainID: 3, at: 1200 }；noop 返回 {}
   */
  function readRlArgs(name) {
    var fs = RL_ARGS[name];
    var out = {};
    if (!fs) return out;
    fs.forEach(function (f) {
      var e = document.querySelector('[data-rlarg="' + name + '.' + f.k + '"]');
      var v = e ? Number(e.value) : f.def;
      out[f.k] = isFinite(v) ? v : f.def;
    });
    return out;
  }

  /**
   * 执行一次 step：把第 idx 个动作翻译成引擎扰动参数、重跑推演，并展示新的观测与奖励。
   * @param {number} idx 动作在 spec.actionSpace 里的下标（来自按钮的 data-idx）
   * @returns {void}（异步）
   * 副作用：POST /api/rl/step（900s 超时）；写入 #rs-al-rlobs；成功时把动作名与参数回显在结果里。
   * 边界：idx 越界（spec 变了/按钮是旧的）→ 取不到动作，直接 return，不发请求。
   *
   * 参数来源：动作空间表里该动作那一行的输入框（见 RL_ARGS / rlArgCell），
   * 因此接入真实算法时**不必改前端**：算法把参数写进这些输入框再触发 step 即可。
   * noop 不在动作表里渲染 step 按钮，但即使被调用 args={} 也是合法的（后端复用当前状态）。
   */
  function doRlStep(idx) {
    var a = (spec.actionSpace || [])[idx];
    if (!a) return;
    var el = document.getElementById('rs-al-rlobs');
    if (el) el.innerHTML = '<div class="empty">step 中（施加动作后重跑推演）…</div>';
    var args = readRlArgs(a.name);
    // 把动作名与参数一起交回 paintObs，用于在结果区回显"我到底施加了什么"
    API.rlStep({ action: a.name, args: args }).then(function (r) { paintObs(r, a.name, args); },
      function (e) { if (el) el.innerHTML = '<div class="empty err">' + RSUtil.esc(e.message) + '</div>'; });
  }

  /**
   * 把 reset / step 的返回体渲染成观测 KPI（reset 与 step 共用，因此形参 act/args 可选）。
   * @param {Object} r 返回体：{ ok, step, observation, reward, info:{elapsed}, actionSpace?, envSpec? }
   * @param {string} [act] 本次施加的动作名；reset 时不传（因此不显示"已施加动作"那一行）
   * @param {Object} [args] 本次动作的参数，随动作名一起回显
   * @returns {void}
   * 副作用：重写 #rs-al-rlobs 的 innerHTML；末尾 TableFit.scheduleAll(el)。
   * 边界：
   *   · 容器不存在（视图已被切走/销毁）→ 直接返回，不报错；
   *   · 业务软失败 {ok:false} → 显示 r.error；
   *   · observation 缺失（引擎没跑出数据集）→ 用 {} 兜底，各 KPI 显示为 "—"（RSUtil.num 的行为）。
   * 单位提醒：averageWaitTime 是仿真秒；peakOnboard 是断面载客峰值（人）；platformPeak 是站台在场人数峰值。
   */
  function paintObs(r, act, args) {
    var el = document.getElementById('rs-al-rlobs');
    if (!el) return;
    if (r.ok === false) { el.innerHTML = '<div class="empty err">' + RSUtil.esc(r.error) + '</div>'; return; }
    var o = r.observation || {};
    var h = RSChart.kpis([
      // step 计数在后端 _RL 里自增；reset 后为 0
      { label: 'step', value: r.step },
      // reward 标 warn（黄）：它是"越大越好"的负向代价，与 J 的方向相反，用颜色区分开
      { label: 'reward', value: RSUtil.num(r.reward, 2), cls: 'warn' },
      // done：Gym 契约的必需字段。test01 是批处理内核，"施加动作 → 重跑整场推演"即一个完整回合，
      // 因此 done 恒为 true（不是"没跑完"）。这里如实显示，并在下方注里说明回合语义。
      { label: 'done', value: String(r.done === true), cls: r.done ? 'good' : '' },
      { label: '总乘客', value: RSUtil.num(o.totalPassengers) },
      { label: '已离站', value: RSUtil.num(o.departed) },
      { label: '弃乘', value: RSUtil.num(o.abandoned) },
      { label: '平均等待', value: RSUtil.num(o.averageWaitTime, 1) + ' s' },
      { label: '断面载客峰值', value: RSUtil.num(o.peakOnboard) },
      { label: '站台峰值', value: RSUtil.num(o.platformPeak) },
      { label: '异常事件数', value: RSUtil.num(o.abnormalEvents) }
    ]);
    // act 存在才追加回显行（reset 调用不带 act，因此 reset 结果里没有这一行）
    if (act) h += '<div class="ana-note">已施加动作 <b>' + RSUtil.esc(act) + '</b>，参数 ' + RSUtil.esc(JSON.stringify(args)) +
                  ' → 引擎重跑完成（' + RSUtil.num((r.info || {}).elapsed, 2) + ' s）</div>';
    // 完整 observation JSON：接真实算法时通常要直接把这一坨喂给策略网络/状态编码器，
    // 只给 KPI 卡片是不够的（缺字段、缺类型）。用 <pre> 原样展示并可复制。
    h += '<details style="margin-top:4px"><summary class="ana-note" style="cursor:pointer">observation JSON</summary>' +
         '<pre class="code-box mono" style="max-height:220px">' +
         RSUtil.esc(JSON.stringify(o, null, 1)) + '</pre></details>';
    // info / envSpec：Gym 契约里 info 承载"本次动作实际被翻译成什么参数"，对排障很关键
    if (r.info || r.envSpec) {
      h += '<details style="margin-top:2px"><summary class="ana-note" style="cursor:pointer">info / envSpec</summary>' +
           '<pre class="code-box mono" style="max-height:200px">' +
           RSUtil.esc(JSON.stringify({ info: r.info || null, envSpec: r.envSpec || null }, null, 1)) + '</pre></details>';
    }
    h += '<div class="ana-note">一次 reset + 一次 step 构成一个回合。</div>';
    el.innerHTML = h;
    TableFit.scheduleAll(el);
  }

  /* ================================================================ ③ 数据集 */
  /**
   * 取一次"两类结构化记录"（列车运行记录 + 车站客流演化日志）。
   * @returns {void}（异步）
   * 副作用：GET /api/dataset/records（120s 超时，服务端现场重跑统计）；成功写 rec 并 paintRecords()。
   * 边界：
   *   · 业务软失败 {ok:false}（未导出数据集）→ 显示 d.error，不写 rec（下次切回视图会重试）；
   *   · 硬失败 → 显示异常消息。
   * 注意：这是**读**接口（不跑引擎），但它依赖的 dataset.json 必须由引擎先跑出来。
   */
  function loadRecords() {
    var el = document.getElementById('rs-al-rec');
    if (el) el.innerHTML = '<div class="empty">正在读取…</div>';
    API.datasetRecords().then(function (d) {
      if (d.ok === false) { el.innerHTML = '<div class="empty err">' + RSUtil.esc(d.error) + '</div>'; return; }
      rec = d;
      paintRecords();
    }, function (e) { el.innerHTML = '<div class="empty err">' + RSUtil.esc(e.message) + '</div>'; });
  }

  /**
   * 渲染两张记录表（各取前 400 条）+ 顶部元信息 KPI。
   * @returns {void}
   * 副作用：重写 #rs-al-rec 的 innerHTML；末尾 TableFit.scheduleAll(el)。
   * 边界：容器不存在或 rec 为空时直接返回；meta/schema 用 {} / || 兜底。
   *
   * 两张表的来源（server/analysis.py::dataset_export）：
   *   trainRecords 由 dataset.json 的 trainRecords.list[].stops[] 摊平而来：
   *     dwell = depart − arrive（在服务端算好）；onboard 是逐站累计 boarded − alighted 得到的**断面载客**；
   *     loadFactor = onboard ÷ 列车参考定容（0~1 小数，本视图再 ×100 显示成百分比）。
   *   stationFlow 由 stationFlow.stations[].stages[] 摊平而来：每个"阶段"（stageSeconds，默认 900s）
   *     一行，poolPeak/poolAvg 是站台在场人数（含候车+下车走廊）的峰值/均值，waitPeak 是候车队列峰值。
   */
  function paintRecords() {
    var el = document.getElementById('rs-al-rec');
    if (!el || !rec) return;
    var m = rec.meta || {};
    var trs = rec.trainRecords || [], sfs = rec.stationFlow || [];
    var h = RSChart.kpis([
      { label: '列车运行记录条数', value: trs.length },
      { label: '车站客流记录条数', value: sfs.length },
      // stageSeconds 是阶段切分粒度：车站表的每一行覆盖 [t0,t1] 这么长的一段仿真时间
      { label: '阶段时长', value: (m.stageSeconds || 0) + ' s' },
      { label: '覆盖列车', value: m.trainCount + ' 列' },
      { label: '覆盖车站', value: m.stationCount + ' 站' },
      { label: '仿真时长', value: RSUtil.hms(m.simSeconds) },
      // speedup = 仿真秒 ÷ 墙钟秒（引擎"等效加速比"），test01 实测数千倍
      { label: '等效加速比', value: '×' + RSUtil.num(m.speedup), cls: 'good' },
      { label: '数据集生成时刻', value: m.generatedAt, small: true }
    ]);
    // schema.note 是后端对字段来源的自述（到发时刻来自事件50/51、上下车人数来自事件19/26…），
    // 直接展示可以免去使用者去翻源码确认字段口径
    h += '<div class="ana-note">' + RSUtil.esc(rec.schema.note) + '</div>';

    /* ------------------------------------------ 列车运行记录（trainRecords） */
    h += '<div class="ana-title">列车运行记录<span class="ana-note">字段：' + RSUtil.esc(rec.schema.trainRecords) + '</span></div>';
    h += '<div class="ana-scroll" style="max-height:300px"><table class="tbl"><thead><tr>' +
         '<th>列车</th><th>方向</th><th>站</th><th>到站</th><th>发车</th><th>停站</th>' +
         '<th>上车</th><th>下车</th><th>断面载客</th><th>满载率</th></tr></thead><tbody>';
    // slice(0,400)：一行一停站，110 列车 × 20 站 ≈ 2200+ 行，全渲染会让切视图明显卡顿
    trs.slice(0, 400).forEach(function (r) {
      // direction > 0 → 上行（引擎里方向枚举 1=上行 / -1=下行），与 RSChart 的线路色板口径一致
      h += '<tr><td class="c">#' + r.trainID + '</td><td class="c">' + (r.direction > 0 ? '上' : '下') + '</td>' +
           '<td class="c">' + r.station + '</td><td>' + RSUtil.hms(r.arrive) + '</td><td>' + RSUtil.hms(r.depart) + '</td>' +
           '<td>' + RSUtil.num(r.dwell) + '</td><td>' + RSUtil.num(r.boarded) + '</td><td>' + RSUtil.num(r.alighted) + '</td>' +
           // 断面载客是本表最有信息量的一列（拥挤度 = 断面载客 ÷ 参考定员），加粗便于扫读
           '<td><b>' + RSUtil.num(r.onboard) + '</b></td><td>' + RSUtil.esc(RSUtil.num((r.loadFactor || 0) * 100, 1)) + '%</td></tr>';
    });
    h += '</tbody></table></div>';
    if (trs.length > 400) h += '<div class="ana-note">仅显示前 400 条，共 ' + trs.length + ' 条；导出 CSV 可拿全量。</div>';

    /* --------------------------------------- 车站客流演化日志（stationFlow） */
    h += '<div class="ana-title">车站客流演化日志<span class="ana-note">字段：' + RSUtil.esc(rec.schema.stationFlow) + '</span></div>';
    h += '<div class="ana-scroll" style="max-height:300px"><table class="tbl"><thead><tr>' +
         '<th>站</th><th>阶段</th><th>到达</th><th>上车</th><th>下车</th><th>候车峰值</th>' +
         '<th>在场峰值</th><th>在场均值</th><th>平均等候</th></tr></thead><tbody>';
    sfs.slice(0, 400).forEach(function (r) {
      // "阶段"列直接显示 [t0–t1] 的原始仿真秒（不转 HH:MM:SS），因为它是桶边界、不是时刻点
      h += '<tr><td class="c">' + r.station + '</td><td class="c">' + r.t0 + '–' + r.t1 + '</td>' +
           '<td>' + RSUtil.num(r.arrivals) + '</td><td>' + RSUtil.num(r.boardings) + '</td><td>' + RSUtil.num(r.alightings) + '</td>' +
           '<td>' + RSUtil.num(r.waitPeak) + '</td><td><b>' + RSUtil.num(r.poolPeak) + '</b></td>' +
           // poolAvg 是均值，保留 1 位小数才看得出差异；avgWait 单位是秒
           '<td>' + RSUtil.num(r.poolAvg, 1) + '</td><td>' + RSUtil.num(r.avgWait, 1) + ' s</td></tr>';
    });
    h += '</tbody></table></div>';
    if (sfs.length > 400) h += '<div class="ana-note">仅显示前 400 条，共 ' + sfs.length + ' 条。</div>';

    // 两张表都是宽表，渲染完一次性排期做宽度/高度自适应
    el.innerHTML = h;
    TableFit.scheduleAll(el);
  }

  /* 对外只暴露 view（main.js 按注册表 key='algo' 取全局名 ViewAlgo）。
     模块级 spec/rec/fit 仍留在闭包里：它们是"看着方便"的中间结果，外部无需访问。 */
  return view;
})();
