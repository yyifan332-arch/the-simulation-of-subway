/* ============================================================================
   viewEngine.js —— ⑨ 引擎与数据（B 原型：表单/列表 + 动作 + 状态）
   这是本前端唯一"驱动 test01 引擎"的地方，也是**如实交代能力边界**的地方。
   ============================================================================ */

/* ============================================================================
   viewEngine.js —— 补充说明：分层位置 / 依赖 / 数据结构 / 注意事项
   ----------------------------------------------------------------------------
   【文件定位】
     main.js 的 RS_VIEW_META 中 key='engine'、编号 ⑫「引擎与数据」，归在「需求与实验」组。
     本文件上方的「⑨」是上一版布局的遗留编号，本版编号一律以 RS_VIEW_META 为准。
     属于「整页分析型」视图（不是 viewFactory.js 的「列表 + 详情」原型 A）。
     关键定位：**整个前端只有这里会向引擎发出"动作"**（编译、运行），其余视图都只是
     读已导出的数据集；因此"数据集从哪来""为什么某视图没数据"的答案都收口在本页。

   【要解决的问题】
     三件事必须在界面上说清楚，否则使用者会把"前端没做"误当成"引擎不行"：
       1. 当前真正生效的是什么（引擎目录 / C++ 编译器 / 引擎主机 exe / 数据集 / 轨迹站台）；
       2. 数据集是怎么来的（点「运行引擎并导出」，批处理跑完再一次性导出 JSON）；
       3. 哪些功能引擎根本没有实现（能力边界矩阵，逐条给依据）。
     所以本视图的组织顺序是「状态徽章 → 运行表单 → 产物清单 → 只读预览 → 能力矩阵」。

   【依赖的全局对象】
     RSUtil    esc()/bytes()/$()/$$()；bytes() 用于把产物体积显示成 KB/MB。
     API       API.engineInfo() / engineBuild() / engineRun(params) / capability() / engineFile(name, limit)。
               超时口径见 api.js：build 180s、run 600s（最慢的两个），info/capability/file 走默认 30s。
     TableFit  scheduleAll(el)：产物表与能力表渲染后各自排队做一次列宽适配。
     RSApp     RSApp.toast(msg, isErr) 提示、RSApp.loadAll(true) 运行成功后重载全局数据集、
               RSApp.app（其它视图读的同一份全局状态）。

   【关键数据结构】
     API.engineInfo()（app.py:/api/engine/info → engine_host.py）：
       test01 / test01Exists        引擎源码目录路径与是否存在
       compiler                     找到的 g++ 路径；未找到时为 null（编译按钮必然失败）
       harnessSource {path,size,mtime}  引擎主机源码（engine/tf_export.cpp）
       harnessExe    {path,size,mtime}  编译产物；为 null 表示还没编译过
       dataDir                      数据集输出目录
       dataset                       dataset.json 的 {path,size,mtime}；null = 尚未导出
       traces[]                     已导出的轨迹索引（每项含 station/startTick/endTick/step/passengerCount/file/size）
       artifacts[]                  test01 自带产物 {label,name,path,size,mtime}（报告/计划表/源码等，只读）
       executables[]                test01 目录里既有的旧构建 exe {name,path,size,mtime}
     API.engineRun(params) 的入参（本页表单只暴露前 8 个，其余由 ⑩ 场景视图使用）：
       simSeconds / steps / groupMode(0 关闭分组、1 按段分组) / traceStations("5,12,17") /
       traceFrom / traceTo / traceStep / seriesStep
       —— 后端还有 headwayPlan、jitterSec、seed、shortTurn、express、skipServices、
          trainOffsets、trainCapacity、perturb 等可选参数（engine_host.py:run_engine）。
     返回 {ok, elapsed(秒), cmd, output}；ok=false 时 output/error 里是编译或运行失败原因。
     API.capability() → {ok, capability:[{feature, support:'full'|'partial'|'none', evidence}]}；
       evidence 是"引擎源码里的依据"，界面必须原样展示，不能改写成宣传语。
     API.engineFile(name, limit) → {ok, name, size, truncated, text}；limit 是**字节数**上限，
       服务端按字节截断并置 truncated=true（本页固定请求 120000 字节）。

   【注意事项】
     1. 批处理内核：run 是一个"发出去就只能等"的长请求（最长 600s），期间引擎**没有**
        实时状态可轮询 —— 界面上的 #rs-eg-out 只是"正在运行…"的文案占位，不是进度流。
        这也是本视图（以及整个前端）不做轮询、不做暂停/单步/倍速的根本原因。
     2. 运行成功后调用 RSApp.loadAll(true) 重载全局数据集；但其它视图各自的 cache 不会自动失效
        （例如 ⑧ 时刻表缓存），需要用户切走再切回或手动刷新。
     3. 只读预览有双重限制：服务端只允许 test01 目录内的文件（防目录穿越），且只读前 120KB；
        预览内容一律 esc() 后放进 <pre>，不解析、不改写。
     4. 能力矩阵里 support='none' 的条目表示引擎源码中不存在对应实现（如牵引动力学、延误统计、
        实时交互控制），本前端因此不提供入口 —— 这是"如实交代"而不是"功能缺失"。
     5. render() 被 main.js 的 dispatch() 调用（选站、切视图等都会触发），所以 refresh() 会被
        较频繁地调用；它只发两个轻量 GET，没有定时器、也不会堆叠（无去重但请求本身很快）。
   ============================================================================ */
var ViewEngine = (function () {
  /**
   * 本视图最近一次「运行引擎并导出」的记录。
   * @type {{elapsed:number, params:Object, at:number}|null}
   * 用途：给「推演性能」面板提供**主机墙钟口径**的速度比。
   * 为什么不由全局快照提供：后端 `/api/engine/info` 不返回"上次运行"记录，
   * 前端的 `RSApp.app.data` 里也没有该字段，所以这份数据只能由触发运行的地方自己留存
   * （这样不必新增后端接口就能让墙钟口径有数可显）。
   */
  var LATEST_RUN = null;

  // 作业状态轮询定时器句柄（同一时刻只允许一个；离开视图或作业结束时必须清掉）
  var JOB_TIMER = null;

  var view = {
    // 主控对象引用：onConfig 收到后存下来，供本视图内部（refresh 之外的路径）使用。
    app: null,

    /**
     * 首次装配：建出整页骨架并绑定三个动作按钮。
     * @param {Object} app 主控对象
     * @returns {void}
     * 副作用：把 app 存到 view.app；改写 #view-engine 的 innerHTML；调用 bind(host) 挂事件。
     * 幂等：data-built 哨兵防重复建 DOM —— 否则「编译/运行」按钮会被重复绑定，
     *       一次点击触发多次引擎运行（引擎是批处理，会白跑几分钟）。
     * 边界：host 不存在时整段跳过（表单与按钮都不会建，后续 refresh 也会因哨兵缺失而直接返回）。
     */
    onConfig: function (app) {
      this.app = app;
      var host = document.querySelector('#view-engine');
      if (host && !host.getAttribute('data-built')) {
        host.setAttribute('data-built', '1');
        host.innerHTML = shell();
        bind(host);
      }
    },

    /**
     * 每次切到本视图时调用。
     * @param {Object} app 主控对象
     * @returns {void}
     * 副作用：补调 onConfig（main.js 不会替视图调它）、调用 refresh() 重取引擎状态与能力矩阵。
     * 说明：这里**不**缓存状态 —— 引擎状态（是否已编译、数据集大小/时间）随时可能被外部改变，
     *       所以每次进入都重新探测（两个轻量 GET，代价可接受）。
     */
    onShow: function (app) { this.onConfig(app); refresh(); },
    /** 离开视图：无定时器/无订阅需要清理，保留空实现以符合统一生命周期 */
    onHide: function () { jobPollStop(); },
    /** 尺寸变化钩子：本页没有按宽度现算的图表（只有普通表格），故无需处理 */
    setSize: function () { },
    /**
     * 布局统一重绘入口（main.js 的 dispatch 会调它）。
     * @returns {void}
     * 副作用：重新探测引擎状态并重画产物表与能力表。
     * 取舍：宁可多发两个 GET 也不缓存 —— 本页的"新鲜度"比省流量重要（它就是用来判断
     *       引擎/数据集到底处于什么状态的）。
     */
    render: function () { refresh(); }
  };

  /* ---------------------------------------------------------------- 骨架 */
  /**
   * 返回整页的静态骨架 HTML（表单 + 三个动作按钮 + 四块由 refresh 填充的容器）。
   * @returns {string} 视图根内容；所有文案是常量，不含外部数据，故无需 esc()
   * 说明：拆成函数是为了让 onConfig 只做"装配"这一件事；骨架里各容器 id 与 refresh() 一一对应：
   *       #rs-eg-status / #rs-eg-files / #rs-eg-artifacts / #rs-eg-preview / #rs-eg-cap。
   */
  function shell() {
    return '' +
      '<div class="ana-title">引擎状态</div>' +
      // 状态徽章容器：内容由 refresh() 依据 engineInfo 生成（存在/缺失、有/无都要显示出来）
      '<div id="rs-eg-status"></div>' +
      '<div id="rs-eg-compose"></div>' +

      '<div class="ana-title">运行引擎</div>' +
      '<div class="frm">' +
      // 默认值 11000s / 1000000 步 与 engine_host.py:run_engine 的默认参数一致，
      // 即"不改任何输入直接点运行"等价于后端默认场景。
      '<div class="fld"><label>仿真时长（秒）</label><input type="number" id="rs-eg-sec" value="11000" min="60" step="100"></div>' +
      '<div class="fld"><label>最大步数</label><input type="number" id="rs-eg-steps" value="1000000" min="1" step="1000"></div>' +
      // groupMode 传数字 1/0（后端按 int 解析）：1=按段分组、0=关闭分组
      '<div class="fld"><label>分组模式</label><select id="rs-eg-group"><option value="1">按段分组</option><option value="0">关闭分组</option></select></div>' +
      // 轨迹站台是逗号分隔的站号串，直接原样交给后端（后端会透传给引擎主机的 --trace-stations）
      '<div class="fld"><label>轨迹站台</label><input type="text" id="rs-eg-ts" value="5,12,17" placeholder="5,12,17" title="逗号分隔的站号"></div>' +
      // 轨迹窗口（起/止）与采样间隔只影响 trace_*.json 的体积，不影响主仿真结果
      '<div class="fld"><label>轨迹窗口起</label><input type="number" id="rs-eg-tf" value="300" min="0" step="100"></div>' +
      '<div class="fld"><label>轨迹窗口止</label><input type="number" id="rs-eg-tt" value="2400" min="1" step="100"></div>' +
      '<div class="fld"><label>轨迹采样间隔</label><input type="number" id="rs-eg-tstep" value="1" min="1" max="20"></div>' +
      // 序列采样间隔（刻）直接决定 ⑨ 车站视图时间序列的点数与体积，默认 10
      '<div class="fld"><label>序列采样间隔</label><input type="number" id="rs-eg-sstep" value="10" min="1" max="600"></div>' +
      '</div>' +
      '<div class="ana-row">' +
      '<button class="tlb" id="rs-eg-build">编译 nt 主机</button>' +
      '<button class="tlb primary" id="rs-eg-run">运行引擎并导出</button>' +
      '<button class="tlb" id="rs-eg-reload">重新加载数据集</button>' +
      '</div>' +
      // 输出框：用 textContent 写、不用 innerHTML —— 引擎/编译器的原始输出属于不可信文本
      '<div id="rs-eg-out" class="code-box mono">等待编译或运行…</div>' +

      /* ---- 仿真作业 ----
         异步启动 → 轮询进度与输出 → 随时中止 → 改参数重跑。
         引擎是批处理内核，没有 IPC 与状态序列化，因此不支持真正的暂停/单步；
         界面把这一点收在标题右侧的一句短提示里，不展开成长段说明。 */
      '<div class="ana-title">仿真作业<span class="ana-note">可中止，不支持暂停/单步</span></div>' +
      '<div class="ana-row">' +
      '<button class="tlb" id="rs-eg-jobstart">启动作业</button>' +
      '<button class="tlb" id="rs-eg-jobabort">中止作业</button>' +
      '<button class="tlb small" id="rs-eg-jobreload">载入数据集</button>' +
      '<span class="tl-text" id="rs-eg-jobmeta">—</span>' +
      '</div>' +
      '<div class="pgbar"><div id="rs-eg-jobbar" class="pgbar-fill"></div><span id="rs-eg-jobpct">0%</span></div>' +
      '<div id="rs-eg-joblog" class="code-box mono">暂无输出</div>' +

      '<div class="ana-title">推演性能' +
      '<button class="tlb small ana-action" id="rs-eg-tune" title="调整影响速度比的输入参数并重跑">调优</button></div>' +
      '<div id="rs-eg-perf"></div>' +
      '<div class="ana-title">数据集文件</div><div id="rs-eg-files"></div>' +

      '<div class="ana-title">引擎产物<span class="ana-note">只读预览</span></div>' +
      '<div id="rs-eg-artifacts"></div>' +
      '<div id="rs-eg-preview"></div>' +

      '<div class="ana-title">能力边界</div>' +
      '<div id="rs-eg-cap"></div>';
  }

  /* ---------------------------------------------------------------- 动作 */
  /**
   * 给三个动作按钮挂 onclick：编译引擎主机 / 运行引擎并导出 / 重新加载数据集。
   * @param {HTMLElement} host 视图根元素（用于在内部按范围查询表单控件，避免与其它视图 id 冲突）
   * @returns {void}
   * 副作用：三个按钮的点击会分别发 POST /api/engine/build、POST /api/engine/run、
   *         以及调用 RSApp.loadAll() 重载全局数据集；运行成功时还会 toast + loadAll(true)。
   * 注意：这两个 POST 都是**长请求**（180s / 600s），期间界面只能显示文案；
   *       且 API 层对 POST 不做去重（POST 有副作用），所以连点两次就是真的跑两次。
   */
  function bind(host) {
    // 编译：只重编译引擎主机（tf_export.cpp → tf_export.exe），不动数据集。
    // 编译失败时把 cmd 与编译器输出原样贴出来（这是排查环境问题最有用的信息）。
    RSUtil.$('#rs-eg-build', host).onclick = function () {
      var out = RSUtil.$('#rs-eg-out');
      out.textContent = '正在编译…';
      API.engineBuild().then(function (r) {
        var pok = !!(r.passenger && r.passenger.ok);
        var head = (r.ok ? '✔ 运营侧 yyf 编译成功' : '✘ 运营侧 yyf 编译失败') +
                   ' / ' + (pok ? '✔ 乘客侧 test01 编译成功' : '✘ 乘客侧 test01 编译失败') +
                   '（' + r.elapsed + 's）\n';
        // textContent 赋值（不是 innerHTML）：输出里可能含 < > 等字符，且这是不可信文本
        out.textContent = head + (r.cmd || '') + '\n' + (r.output || '') +
          (r.passenger ? ('\n--- 乘客侧 ---\n' + (r.passenger.cmd || '') + '\n' +
                          (r.passenger.error || r.passenger.output || '')) : '');
        RSApp.toast(r.ok ? 'nt 主机编译成功' : 'nt 主机编译失败', !r.ok);
        // 无论成败都刷新状态徽章：成功 → exe 变为"已编译"，失败 → 提示信息更新
        refresh();
      }, function (e) { out.textContent = '✘ ' + e.message; RSApp.toast('编译失败：' + e.message, true); });
    };
    RSUtil.$('#rs-eg-tune', host).onclick = openTune;
    RSUtil.$('#rs-eg-run', host).onclick = function () {
      var out = RSUtil.$('#rs-eg-out');
      // 表单值 → 后端参数对象：键名必须与 engine_host.py:run_engine 的 params 完全一致，
      // 用 Number() 转数字是因为 input.value 永远是字符串。
      var p = {
        simSeconds: Number(RSUtil.$('#rs-eg-sec', host).value),
        steps: Number(RSUtil.$('#rs-eg-steps', host).value),
        groupMode: Number(RSUtil.$('#rs-eg-group', host).value),
        // traceStations 保持字符串原样（后端会再拆逗号），不要在这里 Number() 化
        traceStations: RSUtil.$('#rs-eg-ts', host).value,
        traceFrom: Number(RSUtil.$('#rs-eg-tf', host).value),
        traceTo: Number(RSUtil.$('#rs-eg-tt', host).value),
        traceStep: Number(RSUtil.$('#rs-eg-tstep', host).value),
        seriesStep: Number(RSUtil.$('#rs-eg-sstep', host).value)
      };
      out.textContent = '正在运行 test01 引擎（批处理）…';
      RSApp.toast('引擎运行中…');
      API.engineRun(p).then(function (r) {
        out.textContent = (r.ok ? '✔ 完成' : '✘ 失败') + ' · 用时 ' + r.elapsed + 's\n' + (r.output || '');
        RSApp.toast(r.ok ? ('引擎运行完成（' + r.elapsed + 's）') : '引擎运行失败', !r.ok);
        // 记下这次运行的**参数 + 主机墙钟耗时**，供「推演性能」面板算墙钟口径的速度比。
        // 后端 /api/engine/info 不返回"上次运行"记录，而前端的全局快照里也没有该字段，
        // 因此这份数据只能由触发运行的地方自己留存 —— 不新增后端接口就能让墙钟口径有数可显。
        LATEST_RUN = { elapsed: r.elapsed, params: p, at: Date.now() };
        // 只有成功才重载全局数据集（失败时磁盘上的数据集没被改写，重载没意义还白等）
        if (r.ok) RSApp.loadAll(true);
        refresh();
      }, function (e) { out.textContent = '✘ ' + e.message; RSApp.toast('运行失败：' + e.message, true); });
    };
    // 重新加载：只让主控去重读 /api/overview 等启动数据，不跑引擎
    RSUtil.$('#rs-eg-reload', host).onclick = function () { RSApp.loadAll(); };
    // ---- 仿真作业控制台：启动 / 中止 / 单独重载 ----
    RSUtil.$('#rs-eg-jobstart', host).onclick = jobStart;
    RSUtil.$('#rs-eg-jobabort', host).onclick = jobAbort;
    RSUtil.$('#rs-eg-jobreload', host).onclick = function () { RSApp.loadAll(true); refresh(); };
    // 初次进入时拉一次作业状态：可能上一次会话留下了一个已完成的作业，界面要如实显示而不是空白
    API.jobStatus(null, 60).then(function (st) { if (st && st.jobId) paintJob(st); }, function () { });
  }

  /* ---------------------------------------------------------------- 推演性能调优 */
  /**
   * 打开「推演性能调优」弹窗：**不设定速度比**，只调整决定它的输入并重跑。
   *
   * 为什么不做“速度比”输入框：速度比 = 仿真时长 ÷ 计算耗时，是测量值；
   * 任何直接给速度比赋值的控件都只能改显示数字，等于伪造指标。
   * 本弹窗把可调项（时长 / 步数 / 轨迹站台与采样 / 分组模式）集中起来，
   * 运行成功后写回 LATEST_RUN，并通过 loadAll + refresh 让面板重新显示实测值。
   */
  function openTune() {
    var host = document.querySelector('#view-engine');
    var o = RSApp.app.data.overview;
    var m = o && o.meta;
    // 表单里有值就以表单为准（用户可能刚改过但还没运行）；否则回落到数据集/默认值。
    function cur(id, dflt) {
      var e = RSUtil.$('#' + id, host);
      return e && e.value !== '' ? e.value : dflt;
    }
    var sec = cur('rs-eg-sec', (m && m.simSeconds) || 11000);
    var steps = cur('rs-eg-steps', 1000000);
    var group = String(cur('rs-eg-group', '1'));
    var traced = (RSApp.app.traces || []).map(function (t) { return t.station; }).join(',');
    var ts = cur('rs-eg-ts', traced || '5,12,17');
    var tf = cur('rs-eg-tf', 300);
    var tt = cur('rs-eg-tt', 2400);
    var tstep = cur('rs-eg-tstep', 1);
    var sstep = cur('rs-eg-sstep', 10);
    var groupOpts = '<option value="1"' + (group === '1' ? ' selected' : '') + '>按段分组</option>' +
                    '<option value="0"' + (group === '0' ? ' selected' : '') + '>关闭分组</option>';
    var body = '' +
      '<div class="ana-note">速度比不能直接设定。下面调整的是决定它的输入，运行后回到面板读新值。</div>' +
      '<div class="frm" style="margin-top:8px">' +
      '<div class="fld"><label>仿真时长（秒）</label><input type="number" id="rs-tune-sec" value="' + RSUtil.esc(sec) + '" min="60" step="100"></div>' +
      '<div class="fld"><label>最大步数</label><input type="number" id="rs-tune-steps" value="' + RSUtil.esc(steps) + '" min="1" step="1000"></div>' +
      '<div class="fld"><label>分组模式</label><select id="rs-tune-group">' + groupOpts + '</select></div>' +
      '<div class="fld"><label>轨迹站台</label><input type="text" id="rs-tune-ts" value="' + RSUtil.esc(ts) + '" title="逗号分隔的站号"></div>' +
      '<div class="fld"><label>轨迹窗口起</label><input type="number" id="rs-tune-tf" value="' + RSUtil.esc(tf) + '" min="0" step="100"></div>' +
      '<div class="fld"><label>轨迹窗口止</label><input type="number" id="rs-tune-tt" value="' + RSUtil.esc(tt) + '" min="1" step="100"></div>' +
      '<div class="fld"><label>轨迹采样间隔</label><input type="number" id="rs-tune-tstep" value="' + RSUtil.esc(tstep) + '" min="1" max="20"></div>' +
      '<div class="fld"><label>序列采样间隔</label><input type="number" id="rs-tune-sstep" value="' + RSUtil.esc(sstep) + '" min="1" max="600"></div>' +
      '</div>' +
      '<div class="ana-row" style="margin-top:8px">' +
      '<button class="tlb small" data-tune-add="3600">时长 +1 h</button>' +
      '<button class="tlb small" data-tune-add="7200">时长 +2 h</button>' +
      '</div>' +
      '<div class="ana-note">经验：仿真时长越长、轨迹站台越少，速度比越高；轨迹导出量同时决定文件体积。</div>' +
      '<div id="rs-tune-out" class="code-box mono">等待运行…</div>';
    var mEl = RSApp.modal('推演性能调优', body,
      '<button class="tlb primary" id="rs-tune-go">运行并重新测量</button>' +
      '<button class="tlb" data-close="1">取消</button>', 760);

    RSUtil.$$('[data-tune-add]', mEl).forEach(function (b) {
      b.onclick = function () {
        var e = mEl.querySelector('#rs-tune-sec');
        e.value = String(Number(e.value || 0) + Number(b.getAttribute('data-tune-add')));
      };
    });

    mEl.querySelector('#rs-tune-go').onclick = function () {
      var go = this;
      var q = function (id) { return mEl.querySelector('#' + id); };
      var p = {
        simSeconds: Number(q('rs-tune-sec').value),
        steps: Number(q('rs-tune-steps').value),
        groupMode: Number(q('rs-tune-group').value),
        traceStations: q('rs-tune-ts').value,
        traceFrom: Number(q('rs-tune-tf').value),
        traceTo: Number(q('rs-tune-tt').value),
        traceStep: Number(q('rs-tune-tstep').value),
        seriesStep: Number(q('rs-tune-sstep').value)
      };
      var out = q('rs-tune-out');
      go.disabled = true; go.textContent = '运行中…';
      out.textContent = '正在运行 test01 引擎（批处理）…';
      API.engineRun(p).then(function (r) {
        out.textContent = (r.ok ? '✔ 完成' : '✘ 失败') + ' · 用时 ' + r.elapsed + 's\n' + (r.output || '');
        if (!r.ok) {
          go.disabled = false; go.textContent = '运行并重新测量';
          RSApp.toast('引擎运行失败', true);
          return;
        }
        LATEST_RUN = { elapsed: r.elapsed, params: p, at: Date.now() };
        RSApp.toast('运行完成，正在重载数据集…');
        RSApp.closeModal();
        RSApp.loadAll(true);
        refresh();
      }, function (e) {
        out.textContent = '✘ ' + e.message;
        go.disabled = false; go.textContent = '运行并重新测量';
        RSApp.toast('运行失败：' + e.message, true);
      });
    };
  }

  /* ---------------------------------------------------------------- 推演性能 */
  /**
   * 渲染「推演性能」面板（**只读**实测指标）。
   * @returns {void}
   *
   * 速度比 = 仿真时长 ÷ 计算耗时，是测量结果而不是可调参数，因此做成滑块只会伪造指标；
   * 但同一台机器改仿真时长确实会改变它（固定开销被摊薄）。
   * 这层口径说明、实测对照表与影响因素已移到 docs/界面口径与能力边界.md，
   * 视图里只保留读数与一枚「达标」标记 —— 界面不写小论文。
   *
   * 两个口径必须分清，否则指标会被高估：
   *   · 引擎自报 speedup = simSeconds ÷ wallTimeSec，wallTimeSec 由 std::clock() 测得（CPU 时间）；
   *   · 主机另有真墙钟耗时（engine_host.run_engine 的 elapsed），含进程启动与写盘。
   */
  function renderPerf() {
    var el = document.getElementById('rs-eg-perf');
    if (!el) return;
    var o = RSApp.app.data.overview;
    var m = o && o.meta;
    if (!m) { el.innerHTML = '<div class="empty">尚未导出数据集，无法给出实测性能</div>'; return; }
    var sim = Number(m.simSeconds) || 0;
    var cpu = Number(m.wallTimeSec) || 0;          // 引擎自报（CPU 口径）
    var steps = Number(m.executedSteps) || 0;
    var rate = cpu > 0 ? (sim / cpu) : 0;          // 推演速率：仿真秒 / CPU 秒
    // 主机墙钟耗时优先取数据集自带字段（tf_export 本轮新增 wallClockSec / speedupWallClock），
    // 它是"引擎自己量的真墙钟"，不依赖本次会话是否点过运行；
    // 老数据集没有这两个字段时，退化为用本视图上次运行的 elapsed（并做仿真时长一致性校验）。
    var wallClock = _numOrNull(m.wallClockSec);
    var speedupWall = _numOrNull(m.speedupWallClock);
    if (wallClock === null && LATEST_RUN && LATEST_RUN.elapsed) {
      // 一致性校验：数据集可能已被别处重跑（⑩ 或 ⑭ 解冲突），此时留存记录与当前数据集不同源，
      // 拿它算墙钟速度比会给出错误结论 —— 所以只在仿真时长一致时才采用。
      if (!LATEST_RUN.params || Number(LATEST_RUN.params.simSeconds) === sim) {
        wallClock = Number(LATEST_RUN.elapsed);
        speedupWall = wallClock > 0 ? (sim / wallClock) : null;
      }
    }

    var reached = m.speedup > 1000;
    var h = RSChart.kpis([
      { label: '仿真时长', value: RSUtil.hms(sim) },
      { label: '执行步数', value: RSUtil.num(steps) + ' 步', small: true },
      { label: '轨迹站台', value: (o.traces || []).length + ' 站', small: true },
      { label: '引擎耗时（CPU）', value: RSUtil.num(cpu, 3) + ' s' },
      { label: '墙钟耗时', value: wallClock === null ? '—' : (RSUtil.num(wallClock, 2) + ' s') },
      {
        label: '仿真速度比（CPU 口径）', value: '×' + RSUtil.num(m.speedup),
        cls: reached ? 'good' : 'bad',
        flag: reached ? { text: '达标 ≥1000:1' } : { text: '未达标 ≥1000:1', tone: 'bad' }
      },
      {
        label: '仿真速度比（墙钟口径）', value: speedupWall ? ('×' + RSUtil.num(speedupWall)) : '—',
        cls: speedupWall && speedupWall > 1000 ? 'good' : ''
      },
      { label: '推演速率', value: RSUtil.num(rate) + ' 仿真秒/秒', small: true }
    ]);
    el.innerHTML = h;
    TableFit.scheduleAll(el);
  }

  /**
   * 把可能是字符串/undefined 的数值安全转成 number。
   * @param {*} v 原值
   * @returns {number|null} 可用的有限数，否则 null（区别于 0：0 是合法测量值）
   */
  function _numOrNull(v) {
    if (v === null || v === undefined || v === '') return null;
    var n = Number(v);
    return isFinite(n) ? n : null;
  }

  /* ---------------------------------------------------------------- 仿真作业 */
  /**
   * 收集作业参数（与阻塞式运行共用同一组表单控件，保证两种方式口径一致）。
   * @returns {Object} 与 API.engineRun 相同的参数对象
   * 注意：表单里没有的项（编组/小交路/扰动/站台容量…）不在这里设置 —— 它们属于 ⑩ 仿真配置；
   *       作业控制台只负责"用当前这套基础参数跑一次并盯着它"。
   */
  function jobParams() {
    var host = document.querySelector('#view-engine');
    return {
      simSeconds: Number(RSUtil.$('#rs-eg-sec', host).value),
      steps: Number(RSUtil.$('#rs-eg-steps', host).value),
      groupMode: Number(RSUtil.$('#rs-eg-group', host).value),
      traceStations: RSUtil.$('#rs-eg-ts', host).value,
      traceFrom: Number(RSUtil.$('#rs-eg-tf', host).value),
      traceTo: Number(RSUtil.$('#rs-eg-tt', host).value),
      traceStep: Number(RSUtil.$('#rs-eg-tstep', host).value),
      seriesStep: RSUtil.$('#rs-eg-sstep', host).value
    };
  }

  /**
   * 渲染一次作业状态（进度条 / 元信息 / 输出尾部）。
   * @param {Object} st API.jobStatus 的返回体
   * @returns {void}
   * 输出用 textContent 而不是 innerHTML：引擎 stdout 属于不可信文本，
   * 拼 HTML 会被其中偶然出现的标记字符破坏结构。
   */
  function paintJob(st) {
    var bar = document.getElementById('rs-eg-jobbar');
    var pct = document.getElementById('rs-eg-jobpct');
    var meta = document.getElementById('rs-eg-jobmeta');
    var log = document.getElementById('rs-eg-joblog');
    var pr = (st && st.progress) || {};
    var p = Math.max(0, Math.min(100, Number(pr.percent) || 0));
    if (bar) bar.style.width = p + '%';
    if (pct) {
      // 如实标注进度来源：有引擎阶段标记就是真实进度；否则是"按时间估计"
      pct.textContent = p + '%' + (pr.estimated ? ' · 估算' : '')
                      + (pr.stageTotal ? (' · 阶段 ' + pr.stage + '/' + pr.stageTotal) : '');
    }
    if (meta) {
      var state = st.active ? '运行中' : (st.done ? (st.aborted ? '已中止' : (st.returncode === 0 ? '已完成' : '失败')) : '空闲');
      meta.textContent = '作业 ' + (st.jobId || '—') + ' · ' + state +
        ' · 已用 ' + RSUtil.num(st.elapsed, 2) + ' s · 输出 ' + RSUtil.num(st.lineCount) + ' 行';
    }
    if (log) {
      var lines = (st && st.lines) || [];
      log.textContent = lines.length ? lines.join('\n') : '（暂无输出）';
      log.scrollTop = log.scrollHeight;
    }
  }

  /**
   * 启动一次异步仿真作业，并开始轮询进度。
   * @returns {void}（异步）
   * 轮询策略：1s 一次（作业通常 5~15 s 完成），完成后自动停表并重载数据集。
   * 只有"启动成功"才开表；失败（例如已有作业在跑）只提示，不轮询。
   */
  function jobStart() {
    var log = document.getElementById('rs-eg-joblog');
    // 先清掉上一次的残留（body 之类），否则作业完成前这里会一直显示旧内容，
    // 看起来像"新作业没有任何输出"。
    if (log) log.textContent = '正在启动作业…';
    API.jobStart(jobParams()).then(function (r) {
      if (!r || r.ok === false) {
        RSApp.toast('启动作业失败：' + ((r && r.error) || '未知错误'), true);
        if (log) log.textContent = '启动失败：' + ((r && r.error) || '');
        return;
      }
      RSApp.toast('仿真作业已启动（' + r.jobId + '）');
      jobPollStart(r.jobId);
    }, function (e) {
      RSApp.toast('启动作业失败：' + e.message, true);
      if (log) log.textContent = '启动失败：' + e.message;
    });
  }

  /** 开始轮询作业状态（幂等：已开表则先清掉旧表，避免多表叠加） */
  function jobPollStart(jobId) {
    jobPollStop();
    var tick = function () {
      API.jobStatus(jobId, 200).then(function (st) {
        paintJob(st);
        if (st && !st.active) {
          jobPollStop();
          if (st.done && !st.aborted && st.returncode === 0) {
            RSApp.toast('仿真作业完成，正在重载数据集…');
            RSApp.loadAll(true);
            refresh();
          } else if (st.aborted) {
            RSApp.toast('作业已中止（磁盘数据集保持中止前最后一次成功导出的内容）', true);
          } else {
            RSApp.toast('作业失败（returncode=' + st.returncode + '）', true);
          }
        }
      }, function () { /* 单次轮询失败不致命，等下一次 */ });
    };
    tick();
    JOB_TIMER = setInterval(tick, 1000);
  }

  /** 停止轮询（离开视图 / 再次启动 / 中止时都要调，否则定时器会一直跑） */
  function jobPollStop() {
    if (JOB_TIMER) { clearInterval(JOB_TIMER); JOB_TIMER = null; }
  }

  /** 中止当前作业（**不是暂停**：杀进程组，之后只能改参数重跑） */
  function jobAbort() {
    API.jobAbort(null).then(function (r) {
      if (!r || r.ok === false) { RSApp.toast('中止失败：' + ((r && r.error) || ''), true); return; }
      RSApp.toast('已请求中止作业（不可续算，需重跑）', true);
    }, function (e) { RSApp.toast('中止失败：' + e.message, true); });
  }

  /* ---------------------------------------------------------------- 状态刷新 */
  /**
   * 探测引擎状态 + 画数据集文件表 + 画产物清单 + 画能力边界矩阵。
   * @returns {void}
   * 副作用：两个并发 GET（engineInfo/capability）；改写 #rs-eg-status、#rs-eg-files、
   *         #rs-eg-artifacts、#rs-eg-preview（由 preview 写）、#rs-eg-cap；
   *         给产物表里的每个「预览」按钮挂 onclick。
   * 边界：宿主还没建（data-built 为空）时直接返回 —— 这是 render() 在视图未装配时被调用的防护。
   * 编码细节：artifacts 与 executables 都被拼成表；exe 行没有预览按钮（二进制不可读）。
   */
  /**
   * 渲染「双后端合并」块：两张来源卡 + 一张对拍表。
   * 口径：乘客侧=test01，运营侧=yyf；两边是同一需求表下的两次独立推演，
   * 对拍表只展示差异，不做"抹平"。
   * @param {Object} info /api/engine/info 返回体
   */
  function renderCompose(info) {
    var el = document.getElementById('rs-eg-compose');
    if (!el) return;
    var cmp = info.composition || {};
    var cons = cmp.consistency || {};
    function cell(v) { return (v === null || v === undefined || v === '') ? '—' : RSUtil.esc(String(v)); }
    function side(name, role, st) {
      st = st || {};
      var exe = st.exe || {};
      return '<div class="fld" style="min-width:220px">' +
        '<label>' + name + ' · ' + role + '</label>' +
        '<div class="mono" style="font-size:11px">目录：' + cell(st.dir) + '</div>' +
        '<div class="mono" style="font-size:11px">主机：' + (exe.size ? RSUtil.bytes(exe.size) : '未编译') + '</div>' +
        '<div class="mono" style="font-size:11px">源码存在：' + (st.exists ? '是' : '否') + '</div>' +
        '</div>';
    }
    var h = '<div class="ana-title">当前数据来源：nt 单后端（乘客 + 运营同次推演）</div>' +
      '<div class="ana-row">' + side('nt 后端', 'test01 v2', {
        dir: info.test01, exists: info.test01Exists,
        exe: (((info.harnesses || {}).single || {}).exe || info.harnessExe)
      }) + '</div>' +
      '<div class="tl-text">数据状态：<b>' + cell(cmp.status || info.datasetEngine || 'unknown') +
      '</b> · 模式：' + cell(cmp.mode || 'single') + '</div>';
    if (cons && cons.totalPassengers) {
      var ROWS = [
        ['总乘客数', 'totalPassengers'],
        ['已完成出站', 'totalDeparted'],
        ['弃乘', 'totalAbandoned'],
        ['平均候车（s）', 'averageWaitTime'],
        ['平均行程（s）', 'averageTravelTime'],
        ['上车记录', 'boardRecords']
      ];
      h += '<div class="ana-scroll"><table class="tbl"><thead><tr>' +
        '<th class="l">对拍项</th><th>运营侧 yyf</th><th>乘客侧 test01</th><th>差值（乘客−运营）</th><th>相对差</th>' +
        '</tr></thead><tbody>';
      ROWS.forEach(function (r) {
        var c = cons[r[1]] || {};
        var pct = (c.deltaPct === null || c.deltaPct === undefined) ? '—' : (c.deltaPct + '%');
        h += '<tr><td class="l">' + r[0] + '</td><td>' + cell(c.ops) + '</td><td>' + cell(c.passenger) +
             '</td><td>' + cell(c.delta) + '</td><td>' + pct + '</td></tr>';
      });
      h += '</tbody></table></div>' +
        '<div class="tl-text">判定：' + cell(cons.verdict) +
        '（总乘客数一致 = 同一份需求表；其余差异来自两侧独立推演，不是一场耦合仿真）</div>';
    } else {
      h += '<div class="empty">尚无合并对拍记录：先点「运行引擎并导出」，或查看 /api/composition。</div>';
    }
    el.innerHTML = h;
  }

  function refresh() {
    var host = document.querySelector('#view-engine');
    // 未装配则返回：refresh 可能由 render() 在 onConfig 之前被调到
    if (!host || !host.getAttribute('data-built')) return;
    API.engineInfo().then(function (info) {
      var st = document.getElementById('rs-eg-status');
      if (st) {
        // 徽章顺序刻意固定为「依赖链的顺序」：引擎目录 → 编译器 → 主机 exe → 数据集 → 轨迹。
        // 第三个参数决定徽章样式（ok/err），因此必须传布尔表达式而不是文案。
        var r = [];
        var hs = info.harnesses || {};
        var single = hs.single || {};
        var exe = single.exe || info.harnessExe;
        var cmp = info.composition || {};
        r.push(badge('nt 后端源码', info.test01Exists ? ('存在 · ' + info.test01) : '缺失', info.test01Exists));
        r.push(badge('nt 主机 nt_export.exe', exe ? ('已编译 · ' + RSUtil.bytes(exe.size)) : '未编译（请点「编译引擎主机」）', !!exe));
        var cst = cmp.status || 'none';
        r.push(badge('数据状态 ' + cst, (cmp.mode || 'single') + (cmp.reason ? '；' + (Array.isArray(cmp.reason) ? cmp.reason.join('；') : cmp.reason) : ''),
                      cst === 'ok'));
        r.push(badge('C++ 编译器', info.compiler || '未找到（无法重编译引擎主机）', !!info.compiler));
        r.push(badge('数据集 dataset.json', info.dataset ? ('已导出 · ' + RSUtil.bytes(info.dataset.size)) : '未导出', !!info.dataset));
        r.push(badge('站台轨迹', info.traces && info.traces.length ? (info.traces.length + ' 个站台') : '无', !!(info.traces && info.traces.length)));
        // 能力降级：两侧各自没有的能力由各自主机写进 notApplied，这里**必须显示出来**。
        var na = info.notApplied || [];
        if (na.length) r.push(badge('能力降级 ' + na.length + ' 项', na.join('；'), false));
        st.innerHTML = '<div class="badge-wrap">' + r.join('') + '</div>' +
          '<div class="kv" style="margin-top:5px">' +
          '<div class="k">nt 数据目录</div><div class="v mono" style="font-size:11px">' + RSUtil.esc(info.dataDir) + '</div>' +
          '</div>';
        renderCompose(info);
      }

      // 推演性能面板（只读实测）
      renderPerf();

      // 数据集文件
      // 只列"本前端产出"的两类文件：dataset.json（一次导出）+ trace_<站>.json（逐站轨迹）。
      var f = document.getElementById('rs-eg-files');
      if (f) {
        var h = '<div class="ana-scroll"><table class="tbl"><thead><tr><th class="l">文件</th><th>大小</th><th>修改时间</th></tr></thead><tbody>';
        var files = [];
        if (info.dataset) files.push(['dataset.json', info.dataset]);
        (info.traces || []).forEach(function (t) {
          // trace 的 mtime 在 trace_index 里没有，置 null → 表格里显示 "—"（而不是 1970 年）
          files.push([t.file, { size: t.size, mtime: null }]);
        });
        if (!files.length) h += '<tr><td class="l" colspan="3">尚无数据集文件</td></tr>';
        files.forEach(function (x) {
          // mtime 是秒级 Unix 时间戳（engine_host.py:_stat 的 int(st.st_mtime)），故 ×1000 给 Date
          h += '<tr><td class="l mono">' + RSUtil.esc(x[0]) + '</td><td>' + RSUtil.bytes(x[1].size) + '</td>' +
               '<td>' + (x[1].mtime ? new Date(x[1].mtime * 1000).toLocaleString('zh-CN') : '—') + '</td></tr>';
        });
        h += '</tbody></table></div>';
        f.innerHTML = h;
      }

      // 产物清单
      // 这里同时列 test01 自带的报告/计划表（可预览）与旧构建 exe（不可预览），
      // 目的就是让读者看到"引擎确实有这些产物，但它们不是本前端生成的"。
      var a = document.getElementById('rs-eg-artifacts');
      if (a) {
        var h2 = '<div class="ana-scroll"><table class="tbl"><thead><tr><th class="l">产物</th><th class="l">路径</th>' +
                 '<th>大小</th><th>操作</th></tr></thead><tbody>';
        (info.artifacts || []).forEach(function (x) {
          // data-preview 里放的是相对 test01 目录的路径（服务端会做目录穿越校验）
          h2 += '<tr><td class="l">' + RSUtil.esc(x.label) + '</td>' +
                '<td class="l mono" style="font-size:11px">' + RSUtil.esc(x.name) + '</td>' +
                '<td>' + RSUtil.bytes(x.size) + '</td>' +
                '<td class="c"><button class="tlb small" data-preview="' + RSUtil.esc(x.name) + '">预览</button></td></tr>';
        });
        (info.executables || []).forEach(function (x) {
          h2 += '<tr><td class="l">可执行文件</td><td class="l mono" style="font-size:11px">' + RSUtil.esc(x.name) + '</td>' +
                '<td>' + RSUtil.bytes(x.size) + '</td><td class="c">—</td></tr>';
        });
        h2 += '</tbody></table></div>';
        a.innerHTML = h2;
        // 事件在渲染后统一绑定（用属性选择器 + 闭包捕获文件名），避免把文件名拼进 onclick 字符串
        RSUtil.$$('[data-preview]', a).forEach(function (b) {
          b.onclick = function () { preview(b.getAttribute('data-preview')); };
        });
      }
    });

    // 能力矩阵单独发一个请求：它和引擎状态互不依赖，串行会白等一个 RTT
    API.capability().then(function (c) {
      var el = document.getElementById('rs-eg-cap');
      if (!el) return;
      // 支持度 → 文案/样式两张查表：后端只给 full|partial|none 三种枚举，
      // 用查表而不是 if 链，缺项时也不会崩（显示成 undefined 而不是抛异常）。
      var LABEL = { full: '完全支持', partial: '部分支持', none: '后端无实现' };
      // ---- 前端本地注入两行（决策 9 / §2.4）----
      // 为什么**新增行**而不是改旧行：后端 /api/capability 的行是按 feature 名被外部工具匹配的，
      // 改旧行会让那些工具静默失配；而"回放层能做、推演层做不到"这条口径必须出现在矩阵里，
      // 否则界面有播放条、矩阵写"无实现"，自己打脸（风险 R4）。
      var FRONT = [
        { feature: '回放层时间轴控制（播放/暂停/单步/1×）', support: 'full',
          evidence: '依据：前端 RSPlay' },
        { feature: '推演层实时控制（暂停推演/断点续算）', support: 'none',
          evidence: '依据：内核无 IPC' }
      ];
      var h = '<div class="ana-scroll"><table class="tbl"><thead><tr><th class="l">功能</th><th class="c">支持度</th><th class="l">依据</th></tr></thead><tbody>';
      FRONT.concat(c.capability || []).forEach(function (x) {
        // 行内颜色也按支持度三分，evidence 原样展示且必须 esc()
        h += '<tr><td class="l">' + RSUtil.esc(x.feature) + '</td>' +
             '<td class="c" style="color:' + (x.support === 'full' ? '#16720f' : (x.support === 'partial' ? '#a86400' : '#a00')) +
             ';font-weight:bold">' + LABEL[x.support] + '</td>' +
             '<td class="l">' + RSUtil.esc(x.evidence) + '</td></tr>';
      });
      h += '</tbody></table></div>';
      el.innerHTML = h;
      TableFit.scheduleAll(el);
    });
  }

  /* ---------------------------------------------------------------- 小组件 */
  /**
   * 生成一个状态徽章（引擎状态行的最小单元）。
   * @param {string} label 徽章左侧的固定文案（如 'C++ 编译器'），本函数内部会 esc()
   * @param {string} value 右侧的实际值/诊断文案（可能来自后端路径，必须 esc()）
   * @param {boolean} ok true = 正常（绿底 .ok），false = 缺失/异常（红底 .err）
   * @returns {string} '<span class="badge ok|err">label：value</span>'
   * 说明：第三个参数决定样式而不是"值是否非空"，因为像「未找到（无法重编译引擎主机）」
   *       这类文案本身是有信息的，但状态是失败。
   */
  function badge(label, value, ok) {
    return '<span class="badge ' + (ok ? 'ok' : 'err') + '">' + RSUtil.esc(label) + '：' + RSUtil.esc(value) + '</span>';
  }

  /**
   * 只读预览 test01 目录内的某个产物文件（前 120KB）。
   * @param {string} name 相对 test01 目录的路径，来自产物表的 data-preview 属性
   * @returns {void}
   * 副作用：改写 #rs-eg-preview，先显示读取中，再显示 <pre> 原文或错误文案。
   * 边界：后端会拒绝 test01 目录之外或不存在/非文件的路径（返回 ok:false + 400 文案）；
   *       truncated=true 时在标题里注明只显示了前 120KB，避免读者以为文件就这么长。
   * 安全：文件内容属于外部数据，一律 esc() 后放进 <pre>，不做任何解析/高亮/改写。
   */
  function preview(name) {
    var host = document.getElementById('rs-eg-preview');
    host.innerHTML = '<div class="empty">正在读取 ' + RSUtil.esc(name) + '…</div>';
    // limit 是字节数上限（api.js 的 engineFile(name, limit)），120000 ≈ 120KB
    API.engineFile(name, 120000).then(function (r) {
      if (r.ok === false) { host.innerHTML = '<div class="empty err">' + RSUtil.esc(r.error) + '</div>'; return; }
      host.innerHTML = '<div class="ana-title">' + RSUtil.esc(r.name) + '<span class="ana-note">' +
        RSUtil.bytes(r.size) + (r.truncated ? '（仅显示前 120 KB）' : '') + '</span></div>' +
        // white-space:pre-wrap 保留原文换行/缩进，同时在超宽行时自动折行而不是撑破面板
        '<pre class="code-box mono" style="max-height:360px">' + RSUtil.esc(r.text) + '</pre>';
    }, function (e) { host.innerHTML = '<div class="empty err">' + RSUtil.esc(e.message) + '</div>'; });
  }

  return view;
})();
