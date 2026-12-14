/* ============================================================================
   api.js —— 全部 HTTP 访问的唯一出口（视图不直接 fetch）
   ----------------------------------------------------------------------------
   【文件定位】
     网络层。视图层（view*.js）与主控层（main.js）只允许通过 window.API 取数，
     不允许自己写 fetch/XHR。好处：
       · 超时、错误上报、请求去重只在一个地方实现；
       · 需要替换后端地址/加鉴权头时只改这一个文件；
       · 全局错误计数（状态栏「错误 N」）能真实反映 HTTP 层故障。

   【与后端的约定】
     后端 = frontend_test01/server/app.py（Flask，默认 http://127.0.0.1:5010）。
     · 成功：HTTP 200 + JSON 体，多数业务接口再带 {"ok": true, ...}
     · 业务软失败：HTTP 200 + {"ok": false, "error": "..."} —— 本层不抛异常，
       由调用方（视图）自行提示，因为它属于「参数/数据问题」而不是「网络问题」。
     · 硬失败：HTTP 非 2xx、超时、CORS、连接被拒 —— 本层抛 Error 并计入 errStat。

   【沿用上一版前端的网络层设计】
     · request()    统一入口，带单次超时（离线/大文件场景，统一 30s，大接口单独覆盖）
     · inflight     请求去重（同 method:url 复用同一 Promise，防止重复点击造成雪崩）
     · 错误可观测   errStat 统计 + onError 回调（main.js 注入限频 toast）
   ============================================================================ */
window.API = (function () {

  // 默认超时 30s：本地引擎导出 dataset.json 约 762KB、passengers.json 约 8MB，
  // 慢盘/首包情况下 30s 足够；超大接口（schedule/fitness/rl/*）在方法里单独放大。
  var TIMEOUT = 30000;

  // 去重表：key = method + ':' + url，value = 正在飞行中的 Promise
  var inflight = {};

  // 错误统计：状态栏「错误 N」读这里；lastUrl/lastAt 供点击查看最近一次错误
  var errStat = { total: 0, last: '', lastAt: 0, lastUrl: '' };

  // 错误回调列表：main.js 通过 API.onError(cb) 注入 toast 提示
  var onErrorCbs = [];

  // 同一类错误 5s 内只上报一次，避免刷屏（例如离线时同时失败 8 个请求）
  var lastErrMsg = '', lastErrAt = 0;

  /**
   * 注册错误监听回调。回调签名 cb(msg, url)。
   * @param {Function} cb 监听函数；回调内部抛错会被吞掉，不影响其它监听者
   * @returns {void}
   */
  function onError(cb) { onErrorCbs.push(cb); }

  /**
   * 记录一次网络错误并（限频地）广播给监听者。
   * @param {string} msg 错误描述（形如 "HTTP 404：/api/xxx" 或 "请求超时：..."）
   * @param {string} [url] 出错地址，便于排查
   * @returns {void}
   * 副作用：errStat.total 自增；5s 内重复的同类消息不会再次触发回调（但仍计数）。
   */
  function reportError(msg, url) {
    errStat.total++; errStat.last = msg; errStat.lastAt = Date.now(); errStat.lastUrl = url || '';
    var now = Date.now();
    // 同类消息 5s 内静默：只累计计数，不再通知 UI，防止 toast 刷屏
    if (msg === lastErrMsg && now - lastErrAt < 5000) return;
    lastErrMsg = msg; lastErrAt = now;
    for (var i = 0; i < onErrorCbs.length; i++) {
      // 单个回调异常不能影响其它回调与主流程
      try { onErrorCbs[i](msg, url); } catch (e) { /* 忽略回调自身异常 */ }
    }
  }

  /**
   * 统一请求入口。返回 Promise<解析后的 JSON>。
   * @param {string} url 目标地址（相对路径，由 Flask 同源提供）
   * @param {Object} [opts]
   * @param {string} [opts.method='GET'] 请求方法
   * @param {Object} [opts.body] 请求体对象，会自动 JSON.stringify
   * @param {number} [opts.timeout=TIMEOUT] 本次超时毫秒数
   * @returns {Promise<Object>} 解析后的 JSON 对象
   * @throws {Error} 超时 / HTTP 非 2xx / JSON 解析失败 / 网络不可达时 reject
   *
   * 去重规则：仅对非 POST 请求去重（POST 有副作用：跑引擎、生成客流、RL step，
   *           同一 URL 连点两次语义上就是两次操作，必须真的发两次）。
   */
  function request(url, opts) {
    opts = opts || {};
    var key = (opts.method || 'GET') + ':' + url;
    // 命中飞行中的同 key GET：直接复用，不再发第二次网络请求
    if (opts.method !== 'POST' && inflight[key]) return inflight[key];

    // AbortController 用于超时后真正中断底层连接（否则只是「放弃等待」）
    var ctrl = ('AbortController' in window) ? new AbortController() : null;
    var p = new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        if (ctrl) ctrl.abort();
        reject(new Error('请求超时（' + Math.round(TIMEOUT / 1000) + 's）：' + url));
      }, opts.timeout || TIMEOUT);

      fetch(url, {
        method: opts.method || 'GET',
        // 只有带 body 时才设置 Content-Type，避免 GET 请求产生不必要的预检
        headers: opts.body ? { 'Content-Type': 'application/json' } : undefined,
        body: opts.body ? JSON.stringify(opts.body) : undefined,
        signal: ctrl ? ctrl.signal : undefined
      }).then(function (r) {
        clearTimeout(timer);
        // 硬失败：非 2xx 一律当异常处理（包括 404/500 返回的 HTML 错误页）
        if (!r.ok) throw new Error('HTTP ' + r.status + '：' + url);
        return r.json();
      }).then(function (j) {
        // 业务软失败 {ok:false} 在此**不**抛异常，交给调用方展示
        resolve(j);
      }).catch(function (e) {
        clearTimeout(timer);
        // 区分「用户不可见的 AbortError」与真正的网络错误，给出可读文案
        var msg = (e && e.name === 'AbortError') ? ('请求超时：' + url) : (e && e.message ? e.message : String(e));
        reportError(msg, url);
        reject(new Error(msg));
      });
    });

    if (opts.method !== 'POST') {
      inflight[key] = p;
      // 无论成功失败都要清理去重表，否则失败的 key 会被永久复用
      p.then(function () { delete inflight[key]; }, function () { delete inflight[key]; });
    }
    return p;
  }

  /**
   * 把对象编成查询串（含前导 "?"），自动跳过空值。
   * @param {Object} params 键值对；null/undefined/'' 的项会被忽略
   * @returns {string} 形如 "?dir=1&limit=50"；无有效项时返回 ''
   * 说明：键值都做 encodeURIComponent，因此站名等中文参数可直接传入。
   */
  function q(params) {
    var parts = [];
    for (var k in params) {
      if (!params.hasOwnProperty(k)) continue;      // 只取自有属性，避免原型链污染
      var v = params[k];
      if (v === null || v === undefined || v === '') continue;   // 空值不发给后端
      parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(v));
    }
    return parts.length ? ('?' + parts.join('&')) : '';
  }

  /* ---------------------------------------------------------------- 对外接口表
     命名规则：一个方法对应一个后端路由。带 (body) 的走 POST。
     超时覆盖说明：
       dataset   60s   —— dataset.json 约 762KB 且带聚合
       trace     90s   —— 单站轨迹 trace_*.json 2.8~3.4MB，是最大的单体响应
       records/conflicts/datasetRecords 120s —— 需要现场重跑统计
       schedule  180s  —— 生成整表时刻表 + 逐乘客行程
       demandGenerate 300s —— 现场生成随机客流（要跑引擎）
       engineRun 600s  —— 跑一次完整引擎导出
       fitness/rlReset/rlStep 900s —— 优化/RL 单步要重跑仿真，最慢
     无参方法多为「读已导出产物」，失败通常是「数据集未导出」，视图应提示去 ⑪ 跑引擎。
  ------------------------------------------------------------------------------- */
  return {
    onError: onError,
    errorStat: function () { return errStat; },     // 状态栏读取错误计数
    TIMEOUT: TIMEOUT,

    // ---- 基础 / 能力 / 概览 ----
    health: function () { return request('/api/health'); },                 // 服务存活探测
    capability: function () { return request('/api/capability'); },         // 引擎能力边界矩阵（⑪ 用）
    overview: function () { return request('/api/overview'); },             // ① 总览 KPI
    dataset: function () { return request('/api/dataset', { timeout: 60000 }); },  // ①⑪ 数据集摘要
    stations: function () { return request('/api/stations'); },             // 20 站基础信息（左栏/②⑨用）
    trains: function () { return request('/api/trains'); },                 // 列车运行线（⑧ 用）
    timetable: function (dir, limit) { return request('/api/timetable' + q({ dir: dir, limit: limit })); },  // ⑦ 时刻表
    groups: function (limit) { return request('/api/groups' + q({ limit: limit })); },                        // ⑤ 乘客组
    passengers: function (p) { return request('/api/passengers' + q(p || {})); },  // ④ 乘客列表（服务端筛选分页）
    passenger: function (id) { return request('/api/passenger/' + id); },   // ④ 单个乘客完整事件时间戳
    series: function (metric, stations) { return request('/api/series' + q({ metric: metric, stations: stations })); },  // ⑨ 多站曲线
    traceIndex: function () { return request('/api/trace'); },              // 可回放站列表（下拉框数据源）
    trace: function (station) { return request('/api/trace/' + station, { timeout: 90000 }); },  // ② 站台微观轨迹
    structure: function () { return request('/api/structure'); },           // ③ 站台结构与口径
    schedule: function () { return request('/api/schedule', { timeout: 180000 }); },  // ⑦⑮ 生成时刻表

    // ---- 场景配置 / 运行记录 / 冲突 / 算法接口 / 数据集 ----
    scenarioParams: function () { return request('/api/scenario/params'); },                       // ⑩ 19 项课题参数
    records: function () { return request('/api/records', { timeout: 120000 }); },                 // ⑩ 运行记录
    conflicts: function (c) { return request('/api/conflicts' + q(c || {}), { timeout: 120000 }); },        // ⑭ 冲突校验
    resolve: function (c) { return request('/api/conflicts/resolve' + q(c || {}), { timeout: 120000 }); },  // ⑭ 规则式疏解
    fitness: function (body) { return request('/api/opt/fitness', { method: 'POST', body: body || {}, timeout: 900000 }); },  // ⑮ 适应度（GA/ALNS）
    rlSpec: function () { return request('/api/rl/spec'); },                                       // ⑮ Gym 风格环境规格
    rlReset: function (body) { return request('/api/rl/reset', { method: 'POST', body: body || {}, timeout: 900000 }); },   // ⑮ RL 重置
    rlStep: function (body) { return request('/api/rl/step', { method: 'POST', body: body || {}, timeout: 900000 }); },     // ⑮ RL 单步
    datasetRecords: function () { return request('/api/dataset/records', { timeout: 120000 }); },  // ⑮ 两类数据集生成
    datasetRecordsUrl: function (kind) { return '/api/dataset/records.csv?kind=' + kind; },        // ⑮ 数据集 CSV 直链

    // ---- 随机客流生成（非齐次泊松） ----
    demandProfiles: function () { return request('/api/demand/profiles'); },                       // ⑫ 可选到达强度剖面
    demandGenerate: function (body) { return request('/api/demand/generate', { method: 'POST', body: body || {}, timeout: 300000 }); },  // ⑫ 生成客流
    demandGenerated: function () { return request('/api/demand/generated'); },                     // ⑫ 已生成结果查询

    // ---- 引擎主机（编译 / 运行 / 读产物尾部） ----
    engineInfo: function () { return request('/api/engine/info'); },                                    // ⑪ 引擎可执行与数据集状态
    engineBuild: function () { return request('/api/engine/build', { method: 'POST', timeout: 180000 }); },  // ⑪ 编译 tf_export.exe
    engineRun: function (params) { return request('/api/engine/run', { method: 'POST', body: params || {}, timeout: 600000 }); },  // ⑪ 运行引擎导出
    engineFile: function (name, limit) { return request('/api/engine/file' + q({ name: name, limit: limit })); },  // ⑪/⑯ 查看产物原文
    // ---- 统一报告（由合并后的 dataset.json 生成；不读后端遗留 txt） ----
    report: function () { return request('/api/report', { timeout: 120000 }); },
    reportTextUrl: function (fmt) { return '/api/report' + q({ format: fmt || 'txt' }); },
    reportExportUrl: function (fmt) { return '/api/report/export' + q({ format: fmt || 'txt' }); },
    reportDiff: function () { return request('/api/report/diff'); },
    reportSource: function (backend) { return request('/api/report/source' + q({ backend: backend || 'yyf' })); },
    // ---- 实时调控（右下角常驻面板）：T 生效的全量重跑，不是断点续算 ----
    /** 调控面板的只读现状：当前班距 / 折返开关 / 基线 / 最近 10 条历史 */
    controlState: function () { return request('/api/control/state'); },
    /** 下发 {t, actions} → 后端叠加到基线参数 → 从 0 重跑 → 返回 kpis/delta */
    controlApply: function (body) { return request('/api/control/apply', { method: 'POST', body: body || {}, timeout: 900000 }); },
    /** 还原基线：用基线启动参数再全量重跑一次（不复制文件，避免混合数据集） */
    controlRestore: function () { return request('/api/control/restore', { method: 'POST', body: {}, timeout: 900000 }); },
    // ---- 线路拓扑（增删车站：运行期改站数） ----
    /** 读当前线路拓扑（站数 / 单程时分 / 需求表来源 / 数据集是否已按该拓扑重跑） */
    lineTopology: function () { return request('/api/line/topology'); },
    /** 设置线路站数（粘性生效；**不自动重跑**，重跑由调用方显式发起） */
    lineTopologySet: function (n) {
      return request('/api/line/topology', { method: 'POST', body: { stationCount: Number(n) } });
    },

    /** ⑰ 线路与列车导入：方案清单 + 三种格式模板（一次请求拿全，界面首屏不必发两次） */
    trainline: function () { return request('/api/trainline'); },
    /** ⑰ 只解析与校验，**不落盘**（界面上"解析并校验"按钮走这里） */
    trainlineParse: function (body) { return request('/api/trainline/parse', { method: 'POST', body: body || {} }); },
    /** ⑰ 校验 + 落盘（= "应用到仿真"，同时生成引擎要读的中间 CSV） */
    trainlineSave: function (body) { return request('/api/trainline/save', { method: 'POST', body: body || {} }); },
    /** ⑰ 按导入时刻表真正跑一次引擎（同步；要进度与中止请用 trainlineJob） */
    trainlineApply: function (body) { return request('/api/trainline/apply', { method: 'POST', body: body || {}, timeout: 900000 }); },
    /** ⑰ 按导入时刻表启动异步作业（进度可见、可中止） */
    trainlineJob: function (body) { return request('/api/trainline/job', { method: 'POST', body: body || {} }); },
    /** ⑰ 当前生效的导入方案（判据是数据集里记录的 timetableFile，而不是"我以为应用了"） */
    trainlineCurrent: function () { return request('/api/trainline/current'); },
    /** ⑰ 当前线路口径（站名/里程；引擎拓扑不可变，这里只是展示口径） */
    trainlineLine: function () { return request('/api/trainline/line'); },
    /** ⑰ 读取某份方案的完整文档（含逐站明细，供"编辑表格"回填） */
    trainlineDetail: function (stem) { return request('/api/trainline/detail' + q({ stem: stem }), { timeout: 120000 }); },
    /** ⑰ 删除某份方案 */
    trainlineDelete: function (stem) { return request('/api/trainline/delete', { method: 'POST', body: { stem: stem } }); },
    /** ⑰ 下载某份方案（kind = json | engine | readable），返回直链给 <a download> 用 */
    trainlineFileUrl: function (stem, kind) { return '/api/trainline/file' + q({ stem: stem, kind: kind || 'engine' }); },

    // ---- 仿真作业控制（异步启动 / 进度轮询 / 中止） ----
    // 与 engineRun 的区别：engineRun 会**阻塞到跑完**（适合脚本与疏解重跑），
    // 作业三件套则"立即返回句柄 → 轮询进度 → 可中止"，适合界面上的仿真过程监控。
    // 口径提醒：test01 无 IPC 与状态序列化，所以这里能做到的是"启动/进度/中止/重跑"，
    // **做不到真正的"暂停推演/单步推演"**；界面文案不得把"中止后重跑"写成"暂停/继续"。
    jobStart: function (params) { return request('/api/engine/job/start', { method: 'POST', body: params || {}, timeout: 60000 }); },
    jobStatus: function (jobId, tail) { return request('/api/engine/job/status' + q({ jobId: jobId, tail: tail || 200 }), { timeout: 30000 }); },
    jobAbort: function (jobId) { return request('/api/engine/job/abort', { method: 'POST', body: { jobId: jobId } }); },
    jobHistory: function () { return request('/api/engine/job/history'); },

    // 直链导出（交给浏览器下载，不走 fetch，故没有超时/错误统计）
    exportUrl: function (kind) { return '/api/export/' + kind + '.csv'; }
  };
})();
