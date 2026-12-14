/* ============================================================================
   main.js —— 视图注册表 + RSBoot 懒加载 + RSApp 主状态机
   ----------------------------------------------------------------------------
   【文件定位】
     主控层，最后加载、最先启动。负责：
       · 声明「有哪些视图」（RS_VIEW_META / RS_VIEW_GROUPS 两张注册表）；
       · RSBoot 按注册表顺序把 16 个 view*.js 用 <script> 注入并等待全部就绪；
       · RSApp 承担全局状态、外壳渲染（左栏/右栏/线网/状态栏）、视图切换、
         事件委托、弹窗/看板/自检入口。
     数据流向：后端 REST（API）→ app.data 全局快照 → paintChrome() 画外壳
              → navigate(key) → 视图的 onShow/render 自行向 app.data 取数渲染。

   【架构沿革（对齐上一版前端的设计约定）】
     · 五区固定外壳（标题栏/菜单栏/工具栏/工作区/状态栏），中栏 MDI 多视图共存，
       切换只切 .active（不销毁 DOM，保留各视图的滚动位置与选中项）；
     · 注册表驱动：加视图 = RS_VIEW_META 登记 + RS_VIEW_GROUPS 归组 + 新建 viewXxx.js
       （本版把 .mpane 容器也改为按注册表自动生成，因此 index.html 完全不必改）；
     · RSBoot 按注册表顺序注入 <script>，带 ?v= 版本串（缓存击穿）；
     · 生命周期五钩子：onConfig / onShow / onHide / setSize / render；
     · 前端不持有权威状态：所有数据来自 REST；本版由「轮询驱动」改为
       「加载驱动 + 回放驱动」（因为 test01 引擎是批处理、无 IPC）。

   【与最终用户最相关的三个"探针"】
     · 状态栏「视图」：当前视图名；导航计数只保留在 title 里做诊断（见 navigate 注释）；
     · 状态栏「错误 N」  ：HTTP 层错误累计（见 updateErrCell）；
     · ?clicktest=1 / ?selftest=1 两个自检入口（见 init 末尾）。
   ============================================================================ */

/* ---------------------------------------------------------------- 注册表 */
/**
 * 视图注册表：key → { n 视图编号, script 脚本文件名, label 中文名, desc 详细说明 }。
 * @type {Object<string, {n:string, script:string, label:string, desc:string}>}
 *
 * 三处会读它：
 *   ① RSBoot.loadViews    —— 按 Object.keys 顺序注入脚本；
 *   ② renderViewNav / buildPanes —— 生成 MDI 页签、视图菜单、.mpane 容器；
 *   ③ DOMContentLoaded    —— 用 key 反查全局视图实现（resolveViewImpl）。
 * 注意：这里的编号（①..⑯）与 README/设计文档中的视图编号一致，视图文件内的
 *       自述也用同一编号，改编号时要一起改。
 */
var RS_VIEW_META = {
  overview:  { n: '①', script: 'viewOverview.js',  label: '推演总览',          desc: '本轮推演的三个主指标与两张主图（其余指标收进抽屉）' },
  macro:     { n: '⑱', script: 'viewMacro.js',     label: '宏观推演',          desc: '全线节点 · 容量约束 · 列车位置 · 下钻到站台微观' },
  platform:  { n: '②', script: 'viewPlatform.js',  label: '站台微观回放',      desc: '站台社会力回放与门洞三态' },
  congestion:{ n: '③', script: 'viewCongestion.js', label: '拥挤度叠加运行图', desc: '运行线按断面拥挤度着色' },
  structure: { n: '④', script: 'viewStructure.js', label: '站台结构与口径',    desc: '站台几何、门洞与区域参数' },
  passenger: { n: '⑤', script: 'viewPassenger.js', label: '乘客监测',          desc: '逐乘客状态与等待/行程时间' },
  groups:    { n: '⑥', script: 'viewGroups.js',    label: '乘客分组',          desc: '按段分组的规模与组成' },
  stationanim:{ n: '⑦', script: 'viewStationAnim.js', label: '车站上下车动画', desc: '车站节点上下车动画' },
  timetable: { n: '⑧', script: 'viewTimetable.js', label: '列车运行图',        desc: '计划与实际列车运行图' },
  station:   { n: '⑨', script: 'viewStation.js',   label: '车站与门洞',        desc: '各站队列、在站人数与门洞时序' },
  scenario:  { n: '⑩', script: 'viewScenario.js',  label: '仿真配置与扰动',    desc: '仿真参数、运营模式与扰动注入' },
  demand:    { n: '⑪', script: 'viewDemand.js',    label: '需求分析',          desc: '需求计划表的只读聚合' },
  engine:    { n: '⑫', script: 'viewEngine.js',    label: '引擎与数据',        desc: '引擎运行、数据集与能力边界' },
  flow:      { n: '⑬', script: 'viewFlow.js',      label: '客流构成',          desc: '客流构成与等待、行程分布' },
  conflict:  { n: '⑭', script: 'viewConflict.js',  label: '冲突识别与疏解',    desc: '四类约束校核与规则式疏解' },
  algo:      { n: '⑮', script: 'viewAlgo.js',      label: '算法接口与数据集',  desc: '适应度接口与强化学习环境' },
  report:    { n: '⑯', script: 'viewReport.js',    label: '报告与导出',        desc: '引擎报告原文与导出' },
  trainline: { n: '⑰', script: 'viewTrainline.js', label: '列车与线路导入',    desc: '导入线路与班次并应用到仿真' },
  compare:   { n: '⑲', script: 'viewCompare.js',   label: '方案对比',          desc: '无调度 vs 提前折返 / 小交路：指标差异与晚点传播' },
  verify:    { n: '⑳', script: 'viewVerify.js',    label: '公式校验',          desc: '宏观公式 vs 微观回放：两条曲线与误差指标' },
  case:      { n: '㉑', script: 'viewCase.js',      label: '服务水平案例',      desc: '指标 → 现象 → 结论：可写进中期报告的案例页' }
};

/**
 * 视图分组表：决定「顶栏工作区 Tab」与「左侧 rail 的分段」。
 * 每个分组的第一个视图是该分组的落地页（点工作区即可进入）。
 *
 * 【第二代的拆分原则】（对应导师"你们现在优先实现什么功能"的追问）
 *   推演总览  —— 回答"这一轮跑出了什么"，含宏观/微观两个入口的落地页
 *   站台微观  —— 回答"某个站台上人是怎么走的"（社会力 · 门洞 · 上下车）
 *   方案与校验 —— 回答"调整和不调整差多少、我的公式可信不可信、结论是什么"
 *   列车与需求 —— 运行图 / 导入 / 扰动配置 / 需求
 *   数据与接口 —— 分组、客流构成、引擎产物、算法接口、报告
 * 分组只影响导航呈现，不影响 RS_VIEW_META 的完整性（21 个视图必须各自出现在某一组）。
 */
var RS_VIEW_GROUPS = [
  { title: '推演总览', views: ['overview', 'macro', 'congestion', 'structure'] },
  { title: '站台微观', views: ['platform', 'stationanim', 'station', 'passenger'] },
  { title: '方案与校验', views: ['compare', 'verify', 'case', 'conflict'] },
  { title: '列车与需求', views: ['timetable', 'trainline', 'scenario', 'demand'] },
  { title: '数据与接口', views: ['groups', 'flow', 'engine', 'algo', 'report'] }
];

/**
 * 左侧导航的图标渲染。
 *
 * 【为什么从"一个汉字"换成线性图标 + 全名】
 *   第一版导航是 52px 宽的一列汉字方块（总/宏/拥/构…）：缩写不表意、
 *   21 个挤在一起、分组标题被裁掉，第一眼读不出"这一栏是什么"。
 *   现在改成语义明确的线性图标（Lucide 24×24，离线固化在 js/navIcons.js），
 *   并用 currentColor 继承文字颜色 —— 选中态、悬停态、深底都不用另做一套图标。
 *
 * @param {string} key 视图注册表键
 * @returns {string} 内联 SVG 片段（无尺寸，尺寸由 .sn-ic 的 CSS 决定）
 */
function navIcon(key) {
  var body = (window.RS_NAV_ICON && window.RS_NAV_ICON[key]) ||
             '<circle cx="12" cy="12" r="8"></circle>';
  return '<svg class="sn-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
         'stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
         body + '</svg>';
}

/** 折叠按钮的箭头（同样用 SVG，不用字符箭头，避免不同字体下粗细不一） */
var NAV_CHEVRON = '<svg class="sn-ic" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
  'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m15 18-6-6 6-6"/></svg>';

/* ---------------------------------------------------------------- 视图排序 */
// 视图编号的规范顺序（①…⑰）。菜单排序按它取下标，**不能用 localeCompare**：
// 实测中文排序规则会把"⑩"排在"②"前面，输出 ①⑩⑪…⑯②③…，反而比不排序更乱。
var RS_VIEW_ORDER = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳㉑';
/**
 * 取视图编号的排序键。
 * @param {Object} meta RS_VIEW_META 的一项
 * @returns {number} 编号在规范顺序里的下标；编号缺失/不在表内时返回 999（排到最后）
 */
function viewOrderKey(meta) {
  var i = RS_VIEW_ORDER.indexOf(String((meta && meta.n) || ''));
  return i < 0 ? 999 : i;
}

/* ---------------------------------------------------------------- RSBoot */
/**
 * RSBoot —— 视图脚本加载器。
 * 之所以要"逐个按序插入 <script>"而不是在 index.html 里写 16 个标签：
 *   · 注册表是唯一事实来源，加视图不必改 HTML；
 *   · 便于在脚本缺失时给出可读告警而不是静默空白。
 * 顺序由 RS_VIEW_META 的键顺序决定，即注册顺序。
 */
var RSBoot = (function () {
  /**
   * 资源版本串（用于 JS/CSS 的缓存击穿）。
   *
   * 原实现从 `location.search` 里找 `?v=`，但页面地址就是 `/`，**根本没有查询串**，
   * 于是恒返回空串 → 16 个视图脚本全部以 `js/viewXxx.js`（无版本）加载。
   * 这些 URL 永不变化，浏览器可以永久缓存它们，而 `main.js` 却带版本串在不断更新，
   * 结果就是「新主程序 + 旧视图脚本」的版本错配。
   *
   * 现在优先用服务端注入的 `window.__TF_ASSET_V__`（与 index.html 同一次响应生成，
   * 必然同源同版本），`location.search` 只作为兜底。
   * @returns {string} 版本串，可能为 ''（此时不加 ?v=）
   */
  function assetV() {
    if (window.__TF_ASSET_V__) return String(window.__TF_ASSET_V__);
    var m = location.search.match(/[?&]v=([^&]+)/);
    return m ? m[1] : '';
  }
  /**
   * 按注册表顺序注入全部视图脚本，全部加载完成后回调。
   * @param {Function} done 全部脚本 onload/onerror 之后的回调（只调用一次）
   * @returns {void}
   *
   * 采用「串行链式」而非并行注入：串行能保证脚本执行顺序与注册表一致，
   * 而视图脚本之间虽然没有硬依赖，但顺序确定更利于排查；
   * 单个脚本 404 时不中断（只 console.warn），保证其余视图仍可用
   * ——最终哪一个视图不可用会在启动序列里被 resolveViewImpl 汇总报告。
   */
  function loadViews(done) {
    var keys = Object.keys(RS_VIEW_META);
    var i = 0;
    function next() {
      if (i >= keys.length) { done(); return; }      // 全部加载完（或已跳过）
      var k = keys[i++];
      var meta = RS_VIEW_META[k];
      if (!meta.script) { next(); return; }          // 注册表项没有脚本（占位视图）→ 跳过
      var s = document.createElement('script');
      // 带版本串：与 index.html 中的 css/js 使用同一 __TF_ASSET_V__，保证前后端版本一致
      s.src = 'js/' + meta.script + (assetV() ? '?v=' + assetV() : '');
      s.onload = next;
      s.onerror = function () {
        // 容错：一个视图脚本失败不影响其它视图；缺失的视图会在启动时被报出来
        console.warn('[RSBoot] 视图脚本加载失败：' + meta.script);
        next();
      };
      document.body.appendChild(s);
    }
    next();
  }
  return { loadViews: loadViews, assetV: assetV };
})();

/* ---------------------------------------------------------------- RSApp  */
/**
 * RSApp —— 全局主状态机与外壳渲染器。
 * 对外（return 部分）暴露 init/navigate/dispatch/…；
 * 视图钩子里拿到的是内部状态对象 app（额外挂了 getTrace/toast/modal 等便捷方法）。
 */
var RSApp = (function () {
  var navCount = 0;          // 导航次数（状态栏探针）
  /**
   * 全局状态对象。它同时是「视图 API 的上下文」：视图钩子收到它，
   * 可读 app.data（数据快照）、app.station（当前站），可调用挂在其上的便捷方法。
   */
  var app = {
    view: null,                   // 当前视图 key
    views: {},                    // key → 视图实现（启动时由窗口全局名解析填充）
    data: {                       // 全局数据快照（加载驱动）
      health: null, overview: null, stations: null, traces: [],
      structure: null, schedule: null, capability: null, engineInfo: null
    },
    station: null,                // 当前选中站台（1..20）
    traceCache: {},               // 站台轨迹缓存（按需加载，大文件）
    log: [],                      // 日志条目数组（倒序，最新在前）
    loading: false
  };

  /* ---------------------------------------------------------- 日志 / 提示 */
  // 说明：app.log 是普通数组；这里对元素做防御性判空，
  // 避免任何一次异常在"渲染日志"这一步引发二次异常、掩盖真正的首个错误。
  /**
   * 追加一条日志（倒序存放，最多保留 300 条）并立即刷新右栏日志面板。
   * @param {string} msg 日志正文
   * @param {string} [level='info'] 'info' | 'warn' | 'err'
   * @returns {void}
   * 注意：函数名是 log，但绝不能赋值给 app.log —— app.log 是日志数组本身，
   *       视图请用 app.logMsg(msg, level)（见文件末尾的挂载段）。
   */
  function log(msg, level) {
    // 防御：万一 app.log 被外部改写成了非数组，这里重建，保证日志功能永不整体失效
    if (!Array.isArray(app.log)) app.log = [];
    app.log.unshift({ t: new Date().toLocaleTimeString('zh-CN', { hour12: false }), msg: String(msg), level: level || 'info' });
    if (app.log.length > 300) app.log.splice(300);   // 截断（splice 只传起始下标 = 删除到末尾）
    renderLog();
  }
  /**
   * 把 app.log 渲染进右栏「加载与错误日志」面板，并更新条目数徽标。
   * @returns {void}
   * 只渲染最近 120 条（面板本身可滚动，渲染太多会拖慢每次 log 调用的重绘）。
   * 颜色约定：err 深红、warn 棕、info 深灰。
   */
  function renderLog() {
    var el = document.getElementById('rs-right-log');
    var badge = document.getElementById('rs-right-logbadge');
    var entries = Array.isArray(app.log) ? app.log : [];
    if (badge) badge.textContent = String(entries.length);
    if (!el) return;
    if (!entries.length) { el.innerHTML = '<div class="empty">暂无日志</div>'; return; }
    var h = '';
    for (var i = 0; i < Math.min(entries.length, 120); i++) {
      var L = entries[i];
      if (!L) continue;                              // 兼容历史上可能存在的空洞
      var color = L.level === 'err' ? '#a00' : (L.level === 'warn' ? '#a86400' : '#333');
      h += '<div style="color:' + color + '"><span class="mono" style="color:#777">' + RSUtil.esc(L.t) + '</span> ' +
           RSUtil.esc(L.msg) + '</div>';
    }
    el.innerHTML = h || '<div class="empty">暂无日志</div>';
  }

  // 提示限频表：文案前 60 字符 → 最近一次弹出时间
  var toastAt = {};
  /**
   * 右下角浮层提示（同时写入日志）。
   * @param {string} msg 提示文案
   * @param {boolean} [isErr] true = 错误样式，停留 6s；否则 3s
   * @returns {void}
   * 限频策略：相同文案（取前 60 字符作为 key）4s 内只弹一次。
   *   离线场景下同一错误会被多个请求同时触发，不限频会瞬间糊满屏幕。
   */
  function toast(msg, isErr) {
    var key = String(msg).slice(0, 60);
    var now = Date.now();
    if (toastAt[key] && now - toastAt[key] < 4000) return;   // 限频
    toastAt[key] = now;
    var w = document.getElementById('rs-toast');
    var d = document.createElement('div');
    d.className = 'toast' + (isErr ? ' err' : '');
    d.textContent = msg;
    w.appendChild(d);
    // 自动消失；用 parentNode 判空是因为用户可能在超时前手动清空了提示容器
    setTimeout(function () { if (d.parentNode) d.parentNode.removeChild(d); }, isErr ? 6000 : 3000);
    log(msg, isErr ? 'err' : 'info');
  }

  /* ------------------------------------------------------------- 状态栏 */
  /**
   * 设置状态栏最左侧的状态灯。
   * @param {string} text 文案（'Ready' | '加载中…' | '编译中…' | '无数据' …）
   * @param {string} [cls] 附加类（'ok' 绿 / 'run' 黄 / 'err' 红）
   */
  function setState(text, cls) {
    var e = document.getElementById('rs-sb-state');
    e.textContent = text;
    e.className = 'sb-cell sb-state ' + (cls || '');
  }

  /**
   * 错误计数单元：把 API.errStat 暴露到界面上，闭合"错误可观测"。
   * 上一版前端就把 errStat 作为可观测项，但只在内部累计；这里直接显示并支持点击看详情，
   * 让"有没有静默失败"一眼可见（自动化冒烟也断言这一格必须为 0）。
   * @returns {void}
   * 副作用：设置 #rs-sb-err 的文本/样式，并把 onclick 换成"显示错误详情弹窗"。
   */
  function updateErrCell() {
    var el = document.getElementById('rs-sb-err');
    if (!el) return;
    var s = API.errorStat();
    el.textContent = '错误 ' + s.total;
    // 有错误时加 .bad 变红，方便在截图对比里一眼看出
    el.className = 'sb-cell sb-err' + (s.total ? ' bad' : '');
    el.onclick = function () {
      if (!s.total) { toast('本次会话没有 HTTP 层错误'); return; }
      modal('HTTP 层错误累计',
        '<div class="kv"><div class="k">累计次数</div><div class="v">' + RSUtil.num(s.total) + '</div>' +
        '<div class="k">最近一次</div><div class="v">' + RSUtil.esc(s.last || '—') + '</div>' +
        '<div class="k">发生时间</div><div class="v">' + (s.lastAt ? new Date(s.lastAt).toLocaleTimeString('zh-CN', { hour12: false }) : '—') + '</div>' +
        '<div class="k">请求地址</div><div class="v mono">' + RSUtil.esc(s.lastUrl || '—') + '</div></div>' +
        '<div class="ana-note">业务软失败（接口返回 <span class="mono">ok:false</span>）不计入此数，由各视图就地提示。</div>',
        '<button class="tlb" data-close="1">知道了</button>', 560);
    };
  }
  /**
   * 刷新整条状态栏 + 工具栏组 2 的徽标/规模文案。
   * @returns {void}
   * 数据来源：app.data.overview（引擎总报告）与 app.traces（轨迹索引）。
   * 未加载时全部显示 "—"，不留空白也不显示 undefined。
   */
  function updateStatus() {
    var o = app.data.overview;
    var m = o && o.meta, st = o && o.stats;
    document.getElementById('rs-sb-data').textContent = m
      ? ('数据：引擎 ' + m.engine + ' · ' + RSUtil.hms(m.simSeconds) + ' · ' + m.stationCount + ' 站 · ' + m.trainCount + ' 列')
      : '数据：未加载';
    // 「仿真进度 + 墙钟耗时 + 等效加速比」是课题关心的性能指标（×2800 级别）
    document.getElementById('rs-sb-sim').textContent = m
      ? ('仿真：' + RSUtil.hms(m.endTime) + ' / ' + RSUtil.hms(m.simSeconds) + '（墙钟 ' + RSUtil.num(m.wallTimeSec) + 's · ×' + RSUtil.num(m.speedup) + '）')
      : '仿真：—';
    document.getElementById('rs-sb-people').textContent = st
      ? ('乘客：' + RSUtil.num(st.totalPassengers) + ' 总 / ' + RSUtil.num(st.totalDeparted) + ' 离站 / ' + RSUtil.num(st.totalAbandoned) + ' 弃乘')
      : '乘客：—';
    document.getElementById('rs-sb-trace').textContent = app.traces.length
      ? ('轨迹：' + app.traces.length + ' 站台（' + app.traces.map(function (t) { return t.station; }).join('/') + '）')
      : '轨迹：无';
    document.getElementById('rs-sb-clock').textContent = '系统 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false });
    updateErrCell();       // 每次刷状态栏都同步一次错误计数

    // 工具栏组 2：数据集状态徽标与规模
    renderPipe();
    var d = document.getElementById('rs-tl-dataset');
    if (d) d.textContent = m ? (m.stationCount + ' 站 · ' + m.trainCount + ' 列 · ' + RSUtil.num(st.totalPassengers) + ' 乘客') : '—';
    var c = document.getElementById('rs-tl-clock');
    if (c) c.textContent = m ? ('仿真 ' + RSUtil.hms(m.simSeconds) + ' · 生成于 ' + m.generatedAt) : '—';
    var rb = document.getElementById('rs-right-badge');
    if (rb) rb.textContent = m ? ('引擎 ' + m.engine + ' · ' + m.generatedAt) : '—';
    var kb = document.getElementById('rs-right-kpibadge');
    if (kb && st) kb.textContent = '总 ' + RSUtil.num(st.totalPassengers) + ' 人';
  }

  /**
   * 顶栏「流水线状态」chip：引擎已编译 → 数据已导出 → 数据新鲜度。
   *
   * 为什么把它放到顶栏：导师在 10-18 会上第一句就是"你们前后端连起来了吗"。
   * 原来这件事只能靠"左栏能列出数字"间接判断，出问题时看不出是没编译、没导出还是没加载。
   * 三枚 chip 把三段链路显式化：哪一段断了就红哪一段，答辩演示也不会卡在"为什么没数据"。
   * @returns {void}
   * 只写文本与 class，不重建 DOM（每次 loadAll/updateStatus 都会调用，必须廉价）。
   */
  function renderPipe() {
    var o = app.data.overview;
    var ei = app.data.engineInfo;
    var exe = ei && (ei.harnessExe || (ei.harness && ei.harness.exe));
    var compiled = !!(exe && exe.path);
    // 第一枚仍写在 #rs-badge-state 上（updateStatus 的既有出口，样式由 CSS 改成 chip）
    var b = document.getElementById('rs-badge-state');
    if (b) {
      b.className = 'chip ' + (compiled ? 'ok' : 'warn');
      b.textContent = compiled ? '引擎已编译' : '引擎待编译';
    }
    var pipe = document.getElementById('rs-pipe');
    if (!pipe) return;
    var html = '';
    var m = o && o.meta;
    // ① 引擎可执行是否就绪（原来单独挂在 #rs-badge-state 上，新版统一并入流水线）
    html += '<span class="chip ' + (compiled ? 'ok' : 'warn') + '">' + (compiled ? '引擎已编译' : '引擎待编译') + '</span>';
    // ② 数据是否已导出
    html += '<span class="chip ' + (m ? 'ok' : 'err') + '">' + (m ? '数据已导出' : '数据未导出') + '</span>';
    // ③ 数据新鲜度：超过 2 小时算"要重跑"，超过 24 小时算"明显过期"
    if (m && m.generatedAt) {
      var t = Date.parse(String(m.generatedAt).replace(/-/g, '/'));
      var ageMin = isNaN(t) ? -1 : Math.max(0, (Date.now() - t) / 60000);
      var label = ageMin < 0 ? ('生成于 ' + m.generatedAt)
                : ageMin < 1 ? '刚刚生成'
                : ageMin < 60 ? (Math.round(ageMin) + ' 分钟前')
                : (Math.round(ageMin / 60) + ' 小时前');
      var cls = ageMin < 0 ? 'ghost' : ageMin > 1440 ? 'err' : ageMin > 120 ? 'warn' : 'ghost';
      html += '<span class="chip ' + cls + '" title="数据集生成时间 ' + RSUtil.esc(m.generatedAt) + '">' + RSUtil.esc(label) + '</span>';
    }
    if (pipe.innerHTML !== html) pipe.innerHTML = html;
    pipe.className = 'pipe';
  }

  /* ---------------------------------------------------------- 数据加载 */
  // 从服务端内联的 __TF_BOOT__ 同步播种（有则首帧即有完整数据）
  /**
   * 用服务端内联的 window.__TF_BOOT__ 播种全局数据。
   * @returns {boolean} 是否播种到了至少一项有效数据
   *
   * 背景：Flask 在返回 index.html 时把 health/overview/stations/capability/traces
   *       直接内联进 HTML，于是首帧就能渲染出完整外壳，**不必等 8 个 REST 请求**，
   *       这在离线大文件（passengers.json 8MB）场景下明显改善首屏体验。
   * 注意：这里只做"有则覆盖"，不清理旧值；traces 可能来自 health 或 overview，两处都取。
   */
  function seedBoot() {
    var boot = window.__TF_BOOT__;
    if (!boot) return false;
    var any = false;
    if (boot.health) { app.data.health = boot.health; app.traces = boot.health.traces || app.traces; any = true; }
    if (boot.overview) { app.data.overview = boot.overview; app.traces = boot.overview.traces || app.traces; any = true; }
    if (boot.stations) { app.data.stations = boot.stations; any = true; }
    if (boot.capability) { app.data.capability = boot.capability; any = true; }
    if (boot.traces) { app.traces = boot.traces; }
    return any;
  }

  // 一次性把外壳各区域画出来（左栏 / 车站表 / 右栏 / 线网 / 导航 / 状态栏）
  // 每步独立容错：任何一步异常都不会阻断其余区域，并把原因显示到状态栏。
  /**
   * 一次性重画整个外壳。
   * @returns {void}
   * 容错设计：7 个渲染步骤各自 try/catch，任一步失败只把原因写到状态栏消息格，
   *           其余区域照常渲染 —— 避免"一处数据缺字段导致整个界面空白"。
   * 步骤顺序有依赖：buildStationSelect 必须先于 renderStationTable/renderNetwork
   * （后者读 app.station），updateStatus 放最后（汇总前面几步的写入结果）。
   */
  function paintChrome() {
    var steps = [buildStationSelect, renderLeft, renderStationTable, renderRight, renderNetwork, renderViewNav, updateStatus];
    for (var i = 0; i < steps.length; i++) {
      try { steps[i](); }
      catch (e) { setMessage('渲染异常（' + steps[i].name + '）：' + (e && e.message ? e.message : e)); }
    }
  }

  /** 写状态栏右侧的消息格（唯一的"非弹窗"提示通道，自检结果也写在这里） */
  function setMessage(msg) {
    var el = document.getElementById('rs-sb-msg');
    if (el) el.textContent = msg;
  }

  /**
   * 加载/重载全部基础数据（加载驱动的入口）。
   * @param {boolean} [silent] true = 不弹成功提示（自动刷新、启动流程用）
   * @returns {Promise<boolean>} 是否走了 __TF_BOOT__ 内联播种路径
   *
   * 流程：
   *   ① seedBoot() 内联播种 —— 有数据就立刻画一次外壳（首帧可用）；
   *   ② 只请求「还缺什么」：health/overview/stations/capability 已有就跳过，
   *      但 engineInfo 与 pool 序列每次都刷（它们是廉价的实时信息）；
   *   ③ Promise.all 里每个请求都挂 catch —— 单个接口失败只记 warn，不阻断整体；
   *   ④ 收尾统一 paintChrome + 状态栏 + （必要时）toast，再 dispatch 让当前视图重画。
   *
   * 注意：该函数被「重载数据」菜单、引擎运行/编译完成后、启动流程三处调用。
   */
  function loadAll(silent) {
    setState('加载中…', 'run');

    var booted = seedBoot();
    if (booted) {
      // 有内联数据：先把外壳画出来（用户立刻看到内容），再去补请求
      paintChrome();
      setState('就绪', 'ok');
      log('首屏数据已加载');
    }

    var chain = [];
    if (!app.data.health) chain.push(API.health().then(function (h) {
      app.data.health = h; app.traces = h.traces || app.traces;
      log('引擎：' + (h.compiler ? ('编译器 ' + h.compiler) : '未找到编译器') +
          '；nt 主机 ' + (h.harness && h.harness.exe ? '就绪' : '未编译') +
          '；数据状态 ' + ((h.composition && h.composition.status) || 'unknown'));
    }));
    if (!app.data.overview) chain.push(API.overview().then(function (o) {
      // overview 是"数据集是否已导出"的权威判断：软失败直接抛，走下面的 catch 记 warning
      if (o.ok === false) throw new Error(o.error || '数据集未导出');
      app.data.overview = o;
      app.traces = o.traces || [];
      log('数据集已加载：' + o.meta.stationCount + ' 站 / ' + o.meta.trainCount + ' 列 / ' +
          o.stats.totalPassengers + ' 名乘客');
    }));
    if (!app.data.stations) chain.push(API.stations().then(function (s) { app.data.stations = s; }));
    if (!app.data.capability) chain.push(API.capability().then(function (c) { app.data.capability = c; }));
    // 引擎信息每次都刷：它反映磁盘上 tf_export.exe 与数据集的实时状态
    chain.push(API.engineInfo().then(function (e) { app.data.engineInfo = e; }));
    // 全站在场人数「合计」序列：看板与部分视图要用，这里一次性算好后缓存
    chain.push(API.series('pool').then(function (s) {
      if (s && s.ok !== false && s.series) {
        var ticks = s.ticks || [];
        var total = new Array(ticks.length);
        for (var i = 0; i < ticks.length; i++) {
          // 逐时刻把所有车站序列相加 → 全站在场人数合计
          var sum = 0;
          s.series.forEach(function (x) { sum += (x.values[i] || 0); });
          total[i] = sum;
        }
        app.data.seriesCache = { ticks: ticks, total: total, step: s.step };
      }
    }));

    // 逐个 catch：任何一个接口失败都只是"少一块数据"，不能让整个加载失败
    return Promise.all(chain.map(function (p) { return p.catch(function (e) { log('加载失败：' + e.message, 'warn'); }); }))
      .then(function () {
        app.traceCache = {};                       // 重载数据后轨迹缓存必须失效（可能已被引擎重写）
        // 数据整体替换 → 回放控制台暂停 + 全部 detach（旧窗口坐标已失效，§9）。
        // reset() 内部会请当前视图重新 attach，所以跑完引擎回到 ② 不会看到永久置灰的控制台。
        if (window.RSPlay) RSPlay.reset();
        paintChrome();
        setState(app.data.overview ? '就绪' : '无数据', app.data.overview ? 'ok' : 'err');
        setMessage(app.data.overview ? '数据集就绪（引擎 ' + app.data.overview.meta.engine + '）' : '尚无数据集');
        // booted 时说明首帧已渲染过，这里只需让当前视图重画；否则启动流程会接管跳转
        if (booted) { dispatch(); }
        else if (!silent) toast(app.data.overview ? '数据集已重新加载' : '尚无数据集：请到「引擎与数据」视图运行引擎');
        else dispatch();
        return booted;
      });
  }

  /* -------------------------------------------------------- 左栏渲染 */
  /**
   * 左栏上段「数据集与场景」：以 key-value 表列出引擎元信息 + 一个
   * 「解析需求计划表」按钮（10 万行 CSV，按需解析，结果缓存在 app.data.schedule）。
   * @returns {void}
   */
  function renderLeft() {
    var h = app.data.health, o = app.data.overview;
    var el = document.getElementById('rs-left-source');
    var badge = document.getElementById('rs-left-badge');
    if (!el) return;
    var m = o && o.meta;
    if (badge) badge.textContent = m ? (m.stationCount + ' 站') : '未加载';
    var rows = [];
    if (m) {
      // 侧栏只放结论性字段；编译器/主机/数据集状态在右栏，路径与口径在 ⑫ 视图。
      rows.push(['引擎', m.engine]);
      rows.push(['规模', m.stationCount + ' 站 · ' + m.trainCount + ' 列']);
      rows.push(['仿真', RSUtil.hms(m.simSeconds) + ' · ' + RSUtil.num(m.executedSteps) + ' 步']);
      rows.push(['分组', (o.config.group || {}).modes ? o.config.group.modes[String(m.groupMode)] : '—']);
      rows.push(['需求', String(m.schedule || '—').split(/[\\/]/).pop()]);
      rows.push(['性能', '墙钟 ' + RSUtil.num(m.wallTimeSec) + ' s · ×' + RSUtil.num(m.speedup)]);
    }
    if (!rows.length) { el.innerHTML = '<div class="empty">尚未加载数据集</div>'; }
    else {
      var html = '<div class="kv">';
      rows.forEach(function (r) {
        // title 保留完整值：侧栏用省略号截断长路径，但鼠标悬停仍能看到原文
        html += '<div class="k">' + RSUtil.esc(r[0]) + '</div>' +
                '<div class="v" title="' + RSUtil.esc(r[1]) + '">' + RSUtil.esc(r[1]) + '</div>';
      });
      html += '</div>';
      // 按需解析按钮：需求计划表约 10 万行，解析耗时数秒，故不随启动自动跑
      html += '<div style="margin-top:5px"><button class="tlb small" data-act="schedule-load">◫ 解析需求计划表（10 万行）</button> ' +
              '<span id="rs-sched-state" style="color:#555"></span></div>';
      el.innerHTML = html;
      // 重新渲染会丢掉监听，因此每次渲染后都要重新绑定（这个按钮在左栏内，不在全局委托范围）
      var b = el.querySelector('[data-act=schedule-load]');
      if (b) b.addEventListener('click', loadSchedule);
    }
    if (app.data.schedule) showScheduleState();     // 已解析过：直接把统计结果补上
  }

  /** 在按钮旁显示需求计划表的解析统计（有效/空行/无效/耗时） */
  function showScheduleState() {
    var el = document.getElementById('rs-sched-state');
    if (!el) return;
    var s = app.data.schedule;
    el.textContent = '有效 ' + RSUtil.num(s.rows) + ' 行 / 空行 ' + RSUtil.num(s.blank) +
      ' / 无效 ' + RSUtil.num(s.skipped) + '（' + RSUtil.num(s.parseSeconds) + 's）';
  }

  /**
   * 解析需求计划表（passenger_schedule.csv，约 10 万行）。
   * @returns {Promise<Object|null>} 解析结果对象，失败返回 null
   * 服务端超时设为 180s（见 API.schedule）。成功后写入 app.data.schedule 并 dispatch，
   * 这样 ⑪需求分析 / ⑯报告 等视图会立刻用上 OD 矩阵与等待容忍分布。
   */
  function loadSchedule() {
    var el = document.getElementById('rs-sched-state');
    if (el) el.textContent = '解析中…';
    toast('正在解析需求计划表…');
    return API.schedule().then(function (s) {
      if (s.ok === false) {
        toast(s.error || '解析失败', true);
        if (el) el.textContent = '失败';
        return null;
      }
      app.data.schedule = s;
      showScheduleState();
      log('需求计划表：有效 ' + s.rows + ' 行，空行 ' + s.blank + ' 行，OD 矩阵 ' +
          s.odMatrix.matrix.length + '×' + s.odMatrix.matrix.length);
      toast('需求计划表解析完成：有效 ' + s.rows + ' 行');
      dispatch();                                    // 通知当前视图重画（可能正显示等待分布）
      return s;
    }, function (e) {
      toast('解析失败：' + e.message, true);
      if (el) el.textContent = '失败';
      return null;
    });
  }

  /**
   * 左栏下段「车站概览 · 20 站」表格：逐站峰值在场/峰值时刻/均值在场/末态候车/门洞三态/是否有轨迹。
   * @returns {void}
   * 行可点击 → selectStation(id)；表格渲染后交给 TableFit 做宽度适配。
   * 门洞列用「左/右」两个三态字符（封/下/上）压缩显示，详见 RSChart.PALETTE.doorName。
   */
  function renderStationTable() {
    var el = document.getElementById('rs-left-stations');
    var badge = document.getElementById('rs-left-stbadge');
    if (!el) return;
    var s = app.data.stations;
    if (!s || s.ok === false || !s.stations) { el.innerHTML = '<div class="empty">无车站数据</div>'; return; }
    // 峰值在场人数用于徽标（"20 站 · 峰值在场 N"），先扫一遍取最大值
    var maxPool = 1;
    s.stations.forEach(function (x) { if ((x.peakPool || 0) > maxPool) maxPool = x.peakPool; });
    if (badge) badge.textContent = s.count + ' 站 · 峰值在场 ' + maxPool;
    var h = '<table class="tbl"><thead><tr>' +
      '<th title="站号">站</th>' +
      '<th title="峰值在场人数">峰值</th>' +
      '<th title="峰值出现时刻">时刻</th>' +
      '<th title="末态候车人数">候车</th></tr></thead><tbody>';
    s.stations.forEach(function (x) {
      // data-station 是下面点选逻辑的钩子；当前站加 .sel 高亮
      // 均值/门洞/轨迹不在这里展开：⑨ 车站与门洞视图有完整明细，侧栏只回答"哪站人多"。
      h += '<tr data-station="' + x.id + '" style="cursor:pointer"' + (app.station === x.id ? ' class="sel"' : '') + '>' +
        '<td class="c"><b>' + x.id + '</b></td>' +
        '<td><b>' + RSUtil.num(x.peakPool) + '</b></td>' +
        '<td>' + RSUtil.hms(x.peakAt) + '</td>' +
        '<td>' + RSUtil.num(x.waitingQueue) + '</td></tr>';
    });
    h += '</tbody></table>';
    el.innerHTML = h;
    // 事件绑定用 RSUtil.$$ 逐个绑：行数只有 20，没必要上委托
    RSUtil.$$('tr[data-station]', el).forEach(function (tr) {
      tr.addEventListener('click', function () {
        selectStation(Number(tr.getAttribute('data-station')));
      });
    });
    TableFit.schedule(el);      // 左栏很窄，宽表需要横向滚动兜底
  }

  /* -------------------------------------------------------- 右栏渲染 */
  /**
   * 右栏上段「引擎与数据集」标签墙 + 中段「统计 · KPI」卡片。
   * @returns {void}
   * 标签（badge）用「就绪/缺失」两态直观表达六件事是否可用：
   *   test01 源码目录、编译器、引擎主机 exe、数据集、轨迹、需求表。
   * 这些判断全部读 health/artifacts，不在前端做文件系统推断。
   */
  function renderRight() {
    var o = app.data.overview, h = app.data.health;
    var el = document.getElementById('rs-right-engine');
    if (el) {
      if (!o && !h) { el.innerHTML = '<div class="empty">未加载</div>'; }
      else {
        var badges = '';
        /** 小工具：生成一枚标签（txt 一律 esc，cls 为 ok/err/空） */
        function tag(txt, cls) { return '<span class="badge ' + (cls || '') + '" style="margin:1px 2px">' + RSUtil.esc(txt) + '</span>'; }
        var cmp = (h && h.composition) || {};
        var ntExe = h && h.harness && h.harness.exe;
        badges += tag('nt 主机 ' + (ntExe ? '已编译' : '未编译'), ntExe ? 'ok' : 'err');
        var cst = cmp.status || (o && o.meta && o.meta.composition && o.meta.composition.status) || 'ok';
        var ccls = cst === 'ok' ? 'ok' : (cst === 'ops-only' || cst === 'degraded' ? 'warn' : '');
        badges += tag('数据 ' + cst, ccls);
        badges += tag('编译器 ' + ((h && h.compiler) ? '就绪' : '缺失'), (h && h.compiler) ? 'ok' : 'err');
        badges += tag('数据集 ' + ((h && h.dataset) ? '已导出' : '缺失'), (h && h.dataset) ? 'ok' : 'err');
        badges += tag('轨迹 ' + (app.traces.length ? app.traces.length + ' 站台' : '无'), app.traces.length ? 'ok' : 'err');
        // 需求表：在 artifacts 清单里按文件名包含关系找（后端未提供专门的布尔字段）
        badges += tag('需求表 ' + ((h && h.artifacts || []).some(function (a) { return a.name.indexOf('passenger_schedule') >= 0; }) ? '存在' : '缺失'), '');
        var hh = '<div class="badge-wrap">' + badges + '</div>';
        el.innerHTML = hh;
      }
    }

    var k = document.getElementById('rs-right-kpi');
    var kb = document.getElementById('rs-right-kpibadge');
    if (k) {
      if (!o) { k.innerHTML = '<div class="empty">无数据</div>'; if (kb) kb.textContent = '—'; }
      else {
        var st = o.stats;
        if (kb) kb.textContent = o.meta && o.meta.engine === 'nt'
          ? 'nt 同次推演口径' : '当前数据集口径';
        k.innerHTML = RSChart.kpis([
          { label: '总乘客', value: RSUtil.num(st.totalPassengers) },
          { label: '已离站', value: RSUtil.num(st.totalDeparted), cls: 'good' },
          { label: '弃乘', value: RSUtil.num(st.totalAbandoned), cls: st.totalAbandoned > 0 ? 'warn' : '' },
          { label: '未完成', value: RSUtil.num(st.unfinished) },
          { label: '换乘', value: RSUtil.num(st.totalTransfers) },
          { label: '平均等待', value: RSUtil.dur(st.averageWaitTime) },
          { label: '平均行程', value: RSUtil.dur(st.averageTravelTime) },
          { label: '已处理事件', value: RSUtil.num(st.totalEventsProcessed) }
        ]);
      }
    }
    renderLog();      // 右栏下段日志也在这里统一刷新
  }

  /* -------------------------------------------------------- 线网横条 */
  var NET_MIN_STEP = 96;      // 每个车站的最小水平间距（px）；20 站 → 至少 1920px，故需要横向滚动
  /**
   * 底栏「线路概览」：单线 20 站的示意图（SVG），可点击选站。
   * @returns {void}
   * 画法：一条主线 + 站间「100s」行程标注 + 每站一个圆点（当前站高亮）+ 峰值在场人数。
   * 宽度取 max(容器宽, 站数 × NET_MIN_STEP)，配合 .net-scroll 的横向滚动，
   * 保证 20 个站名/数字不重叠。
   */
  function renderNetwork() {
    var el = document.getElementById('rs-net-scroll');
    if (!el) return;
    var o = app.data.overview;
    var n = (o && o.meta && o.meta.stationCount) || 20;
    var W = Math.max(el.clientWidth || 800, n * NET_MIN_STEP);
    var H = 74;
    var X = RSUtil.lin(1, n, 40, W - 40);       // 站号 1..n → 像素 x
    var s = '<svg class="net-svg" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '">';
    s += '<line x1="' + X(1) + '" y1="26" x2="' + X(n) + '" y2="26" stroke="#3fbf5f" stroke-width="3"/>';
    // 区间：站间行程 100s / 停留 30s（引擎常量）
    var sec = 100;
    for (var i = 1; i < n; i++) {
      var mx = (X(i) + X(i + 1)) / 2;         // 标注放在相邻两站中点
      s += '<text x="' + mx.toFixed(1) + '" y="18" text-anchor="middle" font-size="9" fill="#9fd6a8">' + sec + 's</text>';
    }
    // 站号 → 车站数据 的映射（用于显示峰值在场人数）
    var stMap = {};
    var sList = (app.data.stations && app.data.stations.stations) || [];
    for (var q = 0; q < sList.length; q++) stMap[sList[q].id] = sList[q];
    for (var k = 1; k <= n; k++) {
      var x = X(k);
      var sel = (app.station === k);
      var info = stMap[k];
      // 当前站：更大、金色、白描边（在绿色主线上最醒目）
      s += '<circle cx="' + x.toFixed(1) + '" cy="26" r="' + (sel ? 7 : 5) + '" fill="' + (sel ? '#ffd479' : '#d94b3f') +
           '" stroke="' + (sel ? '#fff' : '#7a1f18') + '" stroke-width="1.5" data-station="' + k + '" style="cursor:pointer"/>';
      s += '<text class="net-node-id" x="' + x.toFixed(1) + '" y="46" text-anchor="middle">' + k + '</text>';
      if (info) {
        s += '<text class="net-node-label" x="' + x.toFixed(1) + '" y="60" text-anchor="middle">峰 ' + RSUtil.num(info.peakPool || 0) + '</text>';
      }
    }
    s += '</svg>';
    el.innerHTML = s;
    RSUtil.$$('circle[data-station]', el).forEach(function (c) {
      c.addEventListener('click', function () { selectStation(Number(c.getAttribute('data-station'))); });
    });
  }

  /* -------------------------------------------------------- 视图导航 */
  /**
   * 按注册表生成 16 个视图面板容器（.mpane），每个视图一个，常驻 DOM。
   * @returns {void}
   * 关键属性：data-rgroup="auto" 让 RSLayout 自动分配稳定组名；
   *           data-rsize="content" 用「内容高度」模式（视图是竖向堆叠的段落）；
   *           data-rmin="56" 每段最小 56px。
   * 若 MDI 里已有 .mpane 则直接返回（幂等，重复调用不会重复建面板）。
   */
  function buildPanes() {
    var mdi = document.getElementById('rs-mdi');
    if (mdi.querySelector('.mpane')) return;
    var h = '';
    Object.keys(RS_VIEW_META).forEach(function (key) {
      // 每个视图面板本身就是一个「纵向可调整面板组」：
      // RSLayout 会把直接子元素按 .ana-title 切成 .pane-sec 段落并注入分隔条。
      h += '<div class="mpane" id="view-' + key + '" data-rgroup="auto" data-rdir="col" data-rsize="content" data-rmin="56"></div>';
    });
    mdi.innerHTML = h;
  }

  /**
   * 渲染视图导航（分组按钮 / 视图菜单 / MDI 页签）。
   *
   * 【为什么改成"建一次，之后只切 active 类"】
   * 原实现每次 navigate 都把容器 innerHTML 全量重建并逐个 addEventListener。
   * 真实鼠标点击是 mousedown → mouseup → click 三步；若重建恰好落在 mousedown 与
   * mouseup 之间，浏览器会把 click 派发到**最近的共同祖先**（容器本身），
   * 页签自己的处理器就永远不会执行 —— 用户看到的现象就是"点了没反应"。
   * 程序化 .click() 没有这个时间差，所以自动化测试测不出来。
   *
   * 现在：容器只在首次构建；切换视图只改 class；点击用**事件委托**绑在容器上
   * （委托本身也免疫子元素重建）。副作用是更省 DOM 操作、且不打断焦点。
   *
   * @returns {void}
   */
  function renderViewNav() {
    // ---- 工作区 Tab（顶栏）：只建一次 ----
    var gr = document.getElementById('rs-view-groups');
    if (gr && !gr.getAttribute('data-built')) {
      var h = '';
      RS_VIEW_GROUPS.forEach(function (g, gi) {
        // data-group 存下标而不是标题，索引更稳定（标题将来可能改文案）
        h += '<button class="tlb" data-group="' + gi + '">' + RSUtil.esc(g.title) +
             '<span class="tlb-count">' + g.views.length + '</span></button>';
      });
      gr.innerHTML = h;
      gr.setAttribute('data-built', '1');        // 标记已建，避免重复 innerHTML 打断点击
      gr.addEventListener('click', function (e) {
        // 事件委托：从实际点击目标向上找最近的 button[data-group]
        var b = e.target.closest ? e.target.closest('button[data-group]') : null;
        if (!b || !gr.contains(b)) return;
        var g = RS_VIEW_GROUPS[Number(b.getAttribute('data-group'))];
        if (g && g.views.length) navigate(g.views[0]);   // 点工作区 = 跳到该区第一个视图
      });
    }
    // 当前视图所属工作区高亮：只改 class，不重建 DOM（避免打断点击）
    if (gr) {
      var curGi = String(groupIndexOf(app.view));
      RSUtil.$$('button[data-group]', gr).forEach(function (b) {
        b.classList.toggle('on', b.getAttribute('data-group') === curGi);
      });
      // 顶栏 Tab 行若溢出，把当前工作区滚动到可见区域（否则深链进来会"看不到自己在哪"）
      var on = gr.querySelector('button[data-group="' + curGi + '"]');
      if (on && on.scrollIntoView) { try { on.scrollIntoView({ block: 'nearest', inline: 'nearest' }); } catch (e) { } }
    }

    // ---- 左侧 rail：21 个视图的一级导航 ----
    renderSidenav();

    // ---- 视图菜单项：只建一次 ----
    var mv = document.getElementById('rs-menu-views');
    if (mv && !mv.getAttribute('data-built')) {
      var h2 = '';
      // 按视图编号（①②③…）排序输出，而**不是**按 Object.keys 的插入顺序。
      // 原实现直接遍历 RS_VIEW_META 的键，一旦有人在注册表中间插入新视图（或调整了书写顺序），
      // 菜单就会变成「① ② ④ ③ ⑤…」这种乱序，而 MDI 页签是按分组渲染的、顺序正确 ——
      // 同一份界面两处顺序不一致会让使用者怀疑自己点错了入口。
      Object.keys(RS_VIEW_META).sort(function (a, b) {
        return viewOrderKey(RS_VIEW_META[a]) - viewOrderKey(RS_VIEW_META[b]);
      }).forEach(function (k) {
        h2 += '<a data-view="' + k + '">' + RS_VIEW_META[k].n + ' ' + RSUtil.esc(RS_VIEW_META[k].label) + '</a>';
      });
      mv.innerHTML = h2;
      mv.setAttribute('data-built', '1');
      mv.addEventListener('click', function (e) {
        var a = e.target.closest ? e.target.closest('a[data-view]') : null;
        if (a && mv.contains(a)) navigate(a.getAttribute('data-view'));
      });
    }

    // ---- MDI 页签：新版视觉里已隐藏（由顶栏 Tab + rail 承担），
    //      但仍按分组维护，保留 ?clicktest=1 的导航链路自检能力 ----
    var tabs = document.getElementById('rs-mdi-tabs');
    if (tabs) {
      var cur = app.view;
      // 找出当前视图属于哪个分组（视图一定属于某组；找不到时兜底到第一组）
      var g = null;
      RS_VIEW_GROUPS.forEach(function (x) { if (x.views.indexOf(cur) >= 0) g = x; });
      if (!g) g = RS_VIEW_GROUPS[0];
      var gi = String(RS_VIEW_GROUPS.indexOf(g));
      // data-group 记录"页签行当前代表哪个分组"：只有跨组时才需要重建 DOM
      if (tabs.getAttribute('data-group') !== gi) {
        var h3 = '';
        g.views.forEach(function (k) {
          var nm = RS_VIEW_META[k] || { n: '', label: k };   // 容错：注册表缺项时仍能显示
          h3 += '<div class="mdi-tab" data-view="' + k + '">' +
                nm.n + ' ' + RSUtil.esc(nm.label) + '</div>';
        });
        tabs.innerHTML = h3;
        tabs.setAttribute('data-group', gi);

      }
      // 无论是否重建，都只做"切 active"（不碰 DOM 结构）
      // 仅当状态真的变化时才 toggle，避免无谓的样式重算（也避免打断 CSS 过渡）
      RSUtil.$$('.mdi-tab', tabs).forEach(function (t) {
        var on = t.getAttribute('data-view') === cur;
        if (on !== t.classList.contains('active')) t.classList.toggle('active', on);
      });
    }
  }

  /**
   * 绑定导航搜索框。
   *
   * 交互约定（尽量少让人学）：
   *   · 输入即过滤：按"视图名 / 描述 / 分组名 / 编号"四个字段子串匹配（不区分大小写）；
   *   · Enter：跳到第一条命中项并清空搜索（继续用键盘也能走）；
   *   · Esc：清空并恢复全部；
   *   · 分组标题在没有命中项时自动隐藏，避免只剩一排空标题；
   *   · 全部不命中时显示"没有匹配的视图"，而不是留一片空白。
   * @param {HTMLElement} el 导航容器
   * @returns {void}
   */
  function bindNavSearch(el) {
    var input = document.getElementById('rs-nav-search');
    if (!input) return;
    var empty = document.getElementById('rs-nav-empty');
    var items = RSUtil.$$('.sn-item', el);
    var secs = RSUtil.$$('.sn-sec', el);

    /** 按关键词过滤（空串 = 全部显示） */
    function apply(q) {
      q = String(q || '').trim().toLowerCase();
      var shown = 0;
      items.forEach(function (b) {
        var kw = (b.getAttribute('data-kw') || '').toLowerCase();
        var hit = !q || kw.indexOf(q) >= 0;
        b.hidden = !hit;
        if (hit) shown++;
      });
      // 分组标题：只要组内还有可见项就显示
      secs.forEach(function (sec) {
        var any = false, node = sec.nextElementSibling;
        while (node && !node.classList.contains('sn-sec')) {
          if (node.classList.contains('sn-item') && !node.hidden) { any = true; break; }
          node = node.nextElementSibling;
        }
        sec.hidden = !any;
      });
      if (empty) empty.hidden = shown > 0;
    }

    input.addEventListener('input', function () { apply(input.value); });
    input.addEventListener('keydown', function (e) {
      if (e.key === 'Enter') {
        var first = items.filter(function (b) { return !b.hidden; })[0];
        if (first) {
          navigate(first.getAttribute('data-view'));
          input.value = '';
          apply('');
          input.blur();
        }
      } else if (e.key === 'Escape') {
        input.value = '';
        apply('');
        input.blur();
      }
      // 防止 Esc/Enter 冒泡到全局（全局 Esc 是关弹窗/看板）
      e.stopPropagation();
    });
  }

  /** 取某视图所属工作区下标（找不到时返回 0） */
  function groupIndexOf(viewKey) {
    var gi = 0;
    RS_VIEW_GROUPS.forEach(function (g, i) {
      if (g.views.indexOf(viewKey) >= 0) gi = i;
    });
    return gi;
  }

  /**
   * 渲染左侧导航（全部视图的一级入口，图标 + 全名 + 编号）。
   *
   * 【为什么不是"一个汉字一列"】
   *   初版把 21 个视图压成一列 38px 的汉字方块，观感上是"一堵墙"：
   *     · 总/宏/拥/构 这类缩写不表意，新用户必须逐个点开才知道是什么；
   *     · 分组标题只有 52px 宽，被裁成两个字（"方案与…"）；
   *     · 21 个方形按钮等高密排，没有分组呼吸感。
   *   现在的做法：**语义图标（Lucide）+ 全名 + 视图编号 + 分组分隔线**，
   *   默认展开 212px（信息一眼可读），可一键收成 60px 图标条（中栏让给图），
   *   折叠状态写进 RSLayout 持久化，窄屏（<1280）自动收起。
   * 交互沿用"建一次 + 事件委托"（与工作区 Tab 同一套理由：mousedown 与 click 之间
   * 若重建 DOM，click 会被派发到共同祖先，表现为"点了没反应"）。
   * @returns {void}
   */
  function renderSidenav() {
    var el = document.getElementById('rs-nav');
    if (!el) return;
    if (!el.getAttribute('data-built')) {
      var h = '<div class="sn-top"><span class="sn-title">视图导航</span>' +
              '<button class="sn-toggle" data-nav-act="toggle" title="收起 / 展开导航" ' +
              'aria-label="收起或展开导航">' + NAV_CHEVRON + '</button></div>' +
              // 搜索框：21 个视图靠肉眼找太慢，输入关键词（"拥挤""方案""校验"）即时过滤
              '<div class="sn-search-wrap"><input id="rs-nav-search" class="sn-search" ' +
              'type="search" placeholder="搜索视图（如 拥挤 / 方案）" autocomplete="off" ' +
              'aria-label="搜索视图"></div>';
      RS_VIEW_GROUPS.forEach(function (g) {
        // 折叠组：分组标题点一下展开/收起；默认只展开"当前视图所在的那一组"，
        // 21 项压成 5 行标题 + 1 组内容，左栏不再"一眼望不到底"。
        h += '<div class="sn-sec" data-sec="' + RSUtil.esc(g.title) + '" data-grp="' + RSUtil.esc(g.title) + '">' +
             '<span>' + RSUtil.esc(g.title) + '</span><i class="sn-caret" aria-hidden="true"></i></div>';
        h += '<div class="sn-grp" data-grp="' + RSUtil.esc(g.title) + '">';
        g.views.forEach(function (k) {
          var nm = RS_VIEW_META[k] || { n: '', label: k };
          // data-kw 供搜索用：名称 + 描述 + 分组 + 编号，一起参与匹配
          h += '<button class="sn-item" data-view="' + k + '" data-kw="' +
               RSUtil.esc((nm.label || k) + ' ' + (nm.desc || '') + ' ' + g.title + ' ' + (nm.n || '')) +
               '" title="' + RSUtil.esc(nm.n + ' ' + (nm.desc || nm.label)) + '">' +
               navIcon(k) +
               '<span class="sn-label">' + RSUtil.esc(nm.label) + '</span></button>';
        });
        h += '</div>';
      });
      h += '<div class="sn-empty" id="rs-nav-empty" hidden>没有匹配的视图</div>';
      el.innerHTML = h;

    // ---- 分组折叠：只展开当前视图所在的组 ----
    var curGrp = null;
    (function () {
      var gk = (RS_VIEW_META[app.view] || {}).group;
      RS_VIEW_GROUPS.forEach(function (g) {
        if (g.views.indexOf(app.view) >= 0) curGrp = g.title;
      });
    })();
    Array.prototype.forEach.call(el.querySelectorAll('.sn-sec'), function (sec) {
      var title = sec.getAttribute('data-grp');
      var grp = el.querySelector('.sn-grp[data-grp="' + title.replace(/"/g, '\\"') + '"]');
      var open = (title === (curGrp || (RS_VIEW_GROUPS[0] || {}).title));
      sec.classList.toggle('open', open);
      if (grp) grp.classList.toggle('collapsed', !open);
      sec.addEventListener('click', function () {
        var g2 = el.querySelector('.sn-grp[data-grp="' + title.replace(/"/g, '\\"') + '"]');
        if (!g2) return;
        var willOpen = g2.classList.contains('collapsed');
        g2.classList.toggle('collapsed', !willOpen);
        sec.classList.toggle('open', willOpen);
      });
    });
      el.setAttribute('data-built', '1');
      bindNavSearch(el);
      el.addEventListener('click', function (e) {
        var t = e.target.closest ? e.target.closest('[data-view],[data-nav-act]') : null;
        if (!t || !el.contains(t)) return;
        if (t.getAttribute('data-nav-act') === 'toggle') {
          // 【注意】这里**只改 class + 落盘**，不调用 RSLayout.apply()。
          // apply() 会连带重排三栏、触发 fireResize → 全量 rescan，在点击事件里同步跑
          // 会卡住主线程（实测 CDP 的 Runtime.evaluate 会 60s 超时）。
          // 折叠只是导航条自己的宽度变化，交给 CSS 即可；图表尺寸用一次延迟 resize 兜住。
          var collapsed = !el.classList.contains('collapsed');
          el.classList.toggle('collapsed', collapsed);
          el.classList.toggle('expanded', !collapsed);
          RSLayout.set('railCollapsed', collapsed);
          RSLayout.set('railExpanded', !collapsed);
          setTimeout(resizeAll, 80);
          return;
        }
        navigate(t.getAttribute('data-view'));
      });
    }
    RSUtil.$$('.sn-item', el).forEach(function (b) {
      b.classList.toggle('on', b.getAttribute('data-view') === app.view);
    });
  }

  /**
   * 渲染工具栏的「本页动作」区。
   *
   * 【为什么工具栏要留这一段】
   *   工具条原来有 4 个按钮（运行图 / 拥挤度叠加 / 方案对比 / 参数配置）——
   *   它们与左侧导航里的 ⑧③⑲⑩ 是**同一件事的两个入口**，属于纯重复：
   *   用户要么从导航进，要么从工具条进，两条路都能到，反而增加判断成本。
   *   删掉之后空出来的位置不该浪费：这里改成**上下文动作区**，由当前视图注册
   *   `view.toolbar = [{act, label, hint, primary}]` + `view.onToolbar(act, app)`。
   *   放什么、不放什么有一条明确纪律：
   *     · 只放"在当前页面里找不到、或藏在二级面板里"的命令（如"下钻选中站台"）；
   *     · 页面上已有的一级控件（播放条、站台下拉）**不再重复**放在这里。
   * @returns {void}
   */
  function renderCtxActions() {
    var el = document.getElementById('rs-tl-ctx');
    if (!el) return;
    var v = app.view ? app.views[app.view] : null;
    var acts = (v && v.toolbar) || [];
    if (!acts.length) {
      // 没有本页动作时整组隐藏（不留一条空分隔线，工具栏保持"每格都有内容"）
      if (el.innerHTML) el.innerHTML = '';
      el.classList.add('is-empty');
      return;
    }
    el.classList.remove('is-empty');
    var h = '<span class="tl-label">本页</span>';
    acts.forEach(function (a) {
      h += '<button class="tlb' + (a.primary ? ' primary' : '') + '" data-act="ctx" data-ctx="' +
           RSUtil.esc(a.act) + '" title="' + RSUtil.esc(a.hint || a.label) + '">' +
           RSUtil.esc(a.label) + '</button>';
    });
    el.innerHTML = h;
  }

  /* ------------------------------------------------- 主题 / 氛围层 / 滚动渐入 */
  /**
   * 应用主题（深色/浅色）。三件事一起做，缺一件就会"只换了一半"：
   *   ① body 上加/去 .theme-dark（CSS 令牌全部由它驱动）；
   *   ② 通知 ECharts 层重新采样 CSS 变量（图表文字/网格/边框跟着换）；
   *   ③ 开关 Three.js 氛围层（浅色下关掉，避免深色粒子浮在白底上）。
   * @param {boolean} dark true=深色
   * @param {boolean} [silent] true=不重画当前视图（首屏初始化时用）
   * @returns {void}
   */
  function applyTheme(dark, silent) {
    document.body.classList.toggle('theme-dark', !!dark);
    document.body.classList.toggle('theme-light', !dark);
    try { RSLayout.set('themeDark', !!dark); } catch (e) { }
    try { RSLayout.set('themeVersion', 1); } catch (e) { }
    var lb = document.getElementById('rs-theme-label');
    // 按钮上写"点了会变成什么"，而不是"现在是什么"（现状由背景/整体观感直接可见，
    // 按钮只负责表达动作，避免"显示深色但页面是白的"这种歧义）
    if (lb) lb.textContent = dark ? '切换浅色' : '切换深色';
    var btn = document.getElementById('rs-theme-toggle');
    if (btn) {
      btn.setAttribute('aria-pressed', dark ? 'true' : 'false');
      btn.setAttribute('title', dark ? '当前：深色 · 点击切换为白色科技风' : '当前：白色科技风 · 点击切换为深色');
    }
    if (window.RSChart2 && RSChart2.refreshTheme) { try { RSChart2.refreshTheme(); } catch (e) { } }
    if (window.RSThreeBg) { try { RSThreeBg.setTheme(!!dark); } catch (e) { } }
    // ECharts 的 option 是挂载时算好的：不重画就还是旧色板
    if (!silent) { dispatch(); setTimeout(markReveal, 30); }
  }

  /** 切换主题（工具栏按钮的唯一入口） */
  function toggleTheme() {
    applyTheme(!document.body.classList.contains('theme-dark'));
  }

  /* 滚动渐入：卡片进入视口时淡入上移。用 IntersectionObserver 而不是 scroll 监听，
     不占主线程；进入后立即 unobserve，不做"来回滚反复动"的廉价效果。 */
  var revealIO = null;
  function initReveal() {
    if (revealIO || !window.IntersectionObserver) return;
    revealIO = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (en.isIntersecting) { en.target.classList.add('in'); revealIO.unobserve(en.target); }
      });
    }, { rootMargin: '0px 0px -6% 0px', threshold: 0.05 });
  }
  /**
   * 给当前视图里的"内容块"打上渐入标记。每次切视图/重画后调用。
   * 只给卡片级元素加（chart-card / hero / handoff / 结论卡），不给表格行加 ——
   * 400 行的表格逐行动画只会拖慢渲染。
   * @returns {void}
   */
  function markReveal() {
    initReveal();
    if (!revealIO) return;
    var pane = document.querySelector('.mpane.active');
    if (!pane) return;
    // 数值降级（R6）：KPI 超过 6 张就加 .dense，压成一行细卡。
    // 只在 class 层面收，不动 DOM 结构 —— 各视图的引用/尺寸测量都不受影响。
    Array.prototype.forEach.call(pane.querySelectorAll('.ana-row.kpis'), function (g) {
      if (g.children.length > 6) g.classList.add('dense');
    });
    var els = pane.querySelectorAll('.chart-card, .hero, .handoff, .concl .c-item, .metric-strip');
    for (var i = 0; i < els.length; i++) {
      var el = els[i];
      if (el.getAttribute('data-rv')) continue;
      el.setAttribute('data-rv', '1');
      el.classList.add('reveal');
      revealIO.observe(el);
    }
  }

  /* -------------------------------------------------------- 视图切换 */
  /**
   * 解析地址栏 hash 为参数对象（深链支持）。
   * @returns {Object<string,string>} 形如 {view:'platform', station:'12'}
   * 支持 `#view=platform&station=12`；键值都做 decodeURIComponent。
   * 只在 i > 0 时收录（即必须有 "=" 且键非空），忽略残缺片段。
   */
  function parseHash() {
    // 支持深链：#view=platform&station=12
    var out = {};
    var h = (location.hash || '').replace(/^#/, '');
    if (!h) return out;
    h.split('&').forEach(function (kv) {
      var i = kv.indexOf('=');
      if (i > 0) out[decodeURIComponent(kv.slice(0, i))] = decodeURIComponent(kv.slice(i + 1));
    });
    return out;
  }
  /**
   * 把当前视图与站台写回地址栏（用 replaceState，不产生历史记录堆积）。
   * @returns {void}
   * 用途：刷新后能回到同一个视图/站台（init 里读 RSLayout.get('view') 与 hash）。
   * try/catch：file:// 协议或某些内嵌浏览器禁止 history API，失败时静默忽略。
   */
  function writeHash() {
    try {
      var s = '#view=' + app.view + (app.station ? ('&station=' + app.station) : '');
      if (location.hash !== s) history.replaceState(null, '', s);
    } catch (e) { }
  }

  /**
   * 切换视图（唯一的视图切换入口）。
   * @param {string} key 视图注册表键；非法值回落到 'overview'
   * @returns {void}
   *
   * 执行顺序（顺序敏感）：
   *   ① 导航探针自增并写状态栏（诊断用，见下）；
   *   ② 若已是当前视图 → 只 dispatch（重画）并返回；
   *   ③ 调上一个视图的 onHide（清理定时器/订阅）；
   *   ④ 更新 app.view、持久化、写 hash；
   *   ⑤ 切 .mpane 的 .active、更新 MDI 描述与标题栏；
   *   ⑥ 刷新导航（页签 active）；
   *   ⑦ 依次调用新视图的 setSize → onShow → render，**整块 try/catch**：
   *      视图渲染异常不能拖垮主控，只记日志 + toast；
   *   ⑧ TableFit.scheduleAll 兜底表格宽度。
   *
   * 导航探针的意义：navCount 不变 = 点击根本没进处理器（事件绑定/遮挡问题）；
   * navCount 增加但画面不变 = 处理器执行了，是视图渲染问题。这两种故障的排查方向完全不同。
   */
  function navigate(key) {
    if (!RS_VIEW_META[key]) key = 'overview';
    // 导航探针：无论走哪条分支都记一笔 —— 用来区分两种故障
    //   · 计数不变  → 点击事件根本没进处理器（事件绑定/命中问题）
    //   · 计数增加而画面不变 → 处理器执行了，是视图渲染问题
    navCount++;
    var navEl = document.getElementById('rs-sb-nav');
    if (navEl) {
      var nm = RS_VIEW_META[key] ? (RS_VIEW_META[key].n + ' ' + RS_VIEW_META[key].label) : key;
      // 状态栏展示当前视图；导航计数只留在 title 里做诊断，不把调试数字摆给最终用户。
      navEl.textContent = '视图 ' + nm;
      navEl.title = '导航计数 ' + navCount + '（诊断）';
    }
    // 重复导航到同一视图：不走切换流程（避免 onHide/onShow 抖动），只重画
    if (app.view === key) { dispatch(); writeHash(); return; }
    var prev = app.view ? app.views[app.view] : null;
    if (prev && prev.onHide) { try { prev.onHide(); } catch (e) { } }

    app.view = key;
    RSLayout.set('view', key);      // 持久化：刷新后回到这个视图
    writeHash();

    // 视图面板共存，只切 active —— 保留各视图的滚动位置、选中项、图表实例
    var panes = RSUtil.$$('.mpane');
    panes.forEach(function (p) { p.classList.toggle('active', p.id === 'view-' + key); });

    var meta = RS_VIEW_META[key];
    document.getElementById('rs-mdi-desc').textContent = meta.desc;
    // 顶栏只显示「编号 + 视图名」；品牌与引擎信息在左侧品牌区与右侧数据集状态里，不重复。
    document.getElementById('rs-title-text').textContent = meta.n + ' ' + meta.label;
    document.title = meta.n + ' ' + meta.label + ' · 单线轨道交通仿真工作台';

    renderViewNav();
    renderCtxActions();
    // 回放控制台是在视图之上的一层"常驻 HUD"：切视图后它必须重新读到新视图的 adapter
    // （可用性 / 视图名 / 步长 / 倍速都随视图变），所以紧跟在 renderCtxActions 之后刷新一次。
    if (window.RSPlay) RSPlay.refresh();
    updateModeSwitch();
    var v = app.views[key];
    if (v) {
      try {
        // 三步都调用：setSize 让图表适配当前面板宽度，onShow 决定取数/复用缓存，render 做最终重绘
        if (v.setSize) v.setSize(app);
        if (v.onShow) v.onShow(app);
        if (v.render) v.render(app);
      } catch (e) {
        console.error(e);
        log('视图「' + meta.label + '」渲染异常：' + (e && e.message ? e.message : e), 'err');
        toast('视图渲染异常：' + (e && e.message ? e.message : e), true);
      }
    }
    // ECharts 的容器尺寸依赖"面板已经显示出来"：这里排两次（本帧末 + 120ms 后），
    // 覆盖"从 display:none 切到可见"的首次量尺寸。RSChart2 内部还会做延迟重试兜底。
    if (window.RSChart2) {
      RSChart2.resizeAll();
      setTimeout(function () { RSChart2.resizeAll(); }, 120);
    }
    // 新视图的内容刚写入 DOM，这里统一排一次表格适配（TableFit 内部会合并多次调用）
    TableFit.scheduleAll(document.getElementById('rs-mdi'));
    // 长页面分页（R8）：只在渲染完成后量一次高度，把块分成 第1/2/3 页
    if (window.RSPager) {
      setTimeout(function () {
        var vw = document.querySelector('.mpane.active [id^="view-"]');
        if (vw) RSPager.build(vw, document.querySelector('.mpane.active'));
      }, 60);
    }
    // 左栏折叠跟随当前视图：只展开它所在的组（其余收成一行标题）
    (function () {
      var nav = document.getElementById('rs-nav');
      if (!nav) return;
      var openTitle = null;
      RS_VIEW_GROUPS.forEach(function (g) { if (g.views.indexOf(app.view) >= 0) openTitle = g.title; });
      Array.prototype.forEach.call(nav.querySelectorAll('.sn-sec'), function (sec) {
        var t = sec.getAttribute('data-grp');
        var grp = nav.querySelector('.sn-grp[data-grp="' + t.replace(/"/g, '\\"') + '"]');
        var open = (t === openTitle);
        sec.classList.toggle('open', open);
        if (grp) grp.classList.toggle('collapsed', !open);
      });
    })();
    // 渐入标记放在下一帧：此时视图的 innerHTML 已就位，observer 才能量到真实位置
    setTimeout(markReveal, 20);
  }

  /**
   * 同步工具栏的"仿真力度"分段控件（宏观 / 微观）到当前视图。
   * @returns {void}
   *
   * 口径：macro → 宏观；platform / stationanim → 微观；其余视图不改变两边的高亮
   * （避免在"运行图"页把某个模式误标成当前模式，让人以为视图和模式绑死了）。
   */
  function updateModeSwitch() {
    var el = document.getElementById('rs-mode');
    if (!el) return;
    var mode = app.view === 'macro' ? 'macro'
             : (app.view === 'platform' || app.view === 'stationanim') ? 'micro' : null;
    if (!mode) return;
    RSUtil.$$('button[data-mode]', el).forEach(function (b) {
      b.classList.toggle('on', b.getAttribute('data-mode') === mode);
    });
  }

  /**
   * 切换仿真力度（宏观 ↔ 微观）。工具栏分段控件的唯一入口。
   * @param {string} mode 'macro' | 'micro'
   * @returns {void}
   * 宏观 → ⑱ 宏观推演；微观 → ② 站台微观回放（保留 app.station 为下钻目标）。
   */
  function setMode(mode) {
    navigate(mode === 'micro' ? 'platform' : 'macro');
  }

  /**
   * 只重画当前视图（不切 .active、不调 onShow），用于数据刷新后。
   * @returns {void}
   */
  function dispatch() {
    var v = app.view ? app.views[app.view] : null;
    if (!v) return;
    if (v.render) { try { v.render(app); } catch (e) { console.error(e); } }
    TableFit.scheduleAll(document.getElementById('rs-mdi'));
  }

  /**
   * 尺寸变化后的统一处理：通知当前视图重算尺寸 + 重画线网横条。
   * @returns {void}
   * 由 RSLayout.onResize 回调（延迟 30ms）、显隐复选框、工具栏「适配」按钮调用。
   */
  function resizeAll() {
    var v = app.view ? app.views[app.view] : null;
    if (v && v.setSize) { try { v.setSize(app); } catch (e) { } }
    // ECharts 的 canvas 不会自动跟着容器变化：布局一改就统一适配一次
    if (window.RSChart2) { try { RSChart2.resizeAll(); } catch (e) { } }
    renderNetwork();     // 线网图的宽度依赖容器宽，必须重画
  }

  /* -------------------------------------------------------- 站台选择 */
  /**
   * 生成工具栏的「站台」下拉框：1..20，有轨迹的站加「（有轨迹）」后缀。
   * @returns {void}
   * 副作用：若尚未选站，则默认选第一个有轨迹的站（回放视图需要）；
   *         设置 sel.onchange（用 onXXX 赋值而不是 addEventListener，天然避免重复绑定）。
   */
  function buildStationSelect() {
    var sel = document.getElementById('rs-station-sel');
    if (!sel) return;
    var n = (app.data.overview && app.data.overview.meta.stationCount) || 20;
    // 轨迹索引 → 字典，便于 O(1) 判断某站是否有轨迹
    var traced = {};
    app.traces.forEach(function (t) { traced[t.station] = t; });
    var h = '';
    for (var i = 1; i <= n; i++) {
      h += '<option value="' + i + '">站 ' + i + (traced[i] ? '（有轨迹）' : '') + '</option>';
    }
    sel.innerHTML = h;
    if (!app.station) {
      // 首次进入：优先选有轨迹的站（②站台微观回放默认有东西可看）
      app.station = app.traces.length ? app.traces[0].station : 1;
    }
    sel.value = String(app.station);
    sel.onchange = function () { selectStation(Number(sel.value)); };
    updateTraceLabel();
  }

  /** 更新工具栏上的轨迹摘要（时间窗 T=startTick…endTick / 乘客数 / 采样步长） */
  function updateTraceLabel() {
    var el = document.getElementById('rs-tl-trace');
    if (!el) return;
    var t = null;
    app.traces.forEach(function (x) { if (x.station === app.station) t = x; });
    el.textContent = t ? ('轨迹 T=' + t.startTick + '…' + t.endTick + ' · ' + t.passengerCount + ' 人 · step=' + t.step)
                       : '该站无轨迹数据';
  }

  /**
   * 选中一个站台（下拉框、左栏车站表、线网图三处共同入口）。
   * @param {number} id 站号（1..20）
   * @returns {void}
   * 副作用：更新 hash、下拉框、轨迹摘要、左栏车站表高亮、线网图高亮；
   *         再 dispatch() 重画当前视图；最后若视图实现了可选的 onStation 钩子则调用它
   *         （②站台微观回放/⑦车站动画 用它切换数据源）。
   */
  function selectStation(id) {
    // 决策 5 / §19.4 改动点 5：换站台一律先暂停回放（保持当前仿真秒，越界由视图夹取并提示）。
    // 必须放在最前面：后面的 dispatch()/onStation() 会触发重绘与新数据加载。
    if (window.RSPlay) RSPlay.pause();
    app.station = id;
    writeHash();
    var sel = document.getElementById('rs-station-sel');
    if (sel) sel.value = String(id);
    updateTraceLabel();
    renderStationTable();
    renderNetwork();
    dispatch();
    var v = app.view ? app.views[app.view] : null;
    if (v && v.onStation) { try { v.onStation(app, id); } catch (e) { console.error(e); } }
  }

  /**
   * 取某站轨迹（带缓存）。
   * @param {number} station 站号
   * @returns {Promise<Object>} 轨迹对象（trace_<station>.json 的内容，含 passengers/frames 等）
   * 缓存策略：成功才写 app.traceCache；失败不缓存，允许用户重试。
   * 之所以要缓存：单站轨迹 2.8~3.4MB，视图切换/重画时反复拉取不可接受。
   */
  function getTrace(station) {
    if (app.traceCache[station]) return Promise.resolve(app.traceCache[station]);
    return API.trace(station).then(function (t) {
      if (t && t.ok !== false) app.traceCache[station] = t;
      return t;
    });
  }

  /* -------------------------------------------------------- 弹窗 / 看板 */
  /**
   * 打开模态弹窗。
   * @param {string} title 标题（会 esc）
   * @param {string} bodyHtml 正文 HTML 片段（**调用方负责净化**外部数据）
   * @param {string} [footHtml] 底部按钮区 HTML（含 data-close="1" 的按钮会自动关闭）
   * @param {number} [width=720] 弹窗宽度 px
   * @returns {HTMLElement} 弹窗元素（调用方可继续 querySelector 绑定内部控件）
   *
   * 关闭方式：右上角 × 、底部 [data-close] 按钮（只绑第一个）、点击遮罩空白处。
   * 遮罩点击特意加了 justResized() 判断：刚拖过分隔条就抬手时，
   * mouseup 可能落在刚出现的遮罩上，会把弹窗瞬间关掉（误关）。
   */
  function modal(title, bodyHtml, footHtml, width) {
    var mask = document.getElementById('rs-modal-mask');
    var m = document.getElementById('rs-modal');
    m.style.width = (width || 720) + 'px';
    m.innerHTML = '<div class="modal-title"><span>' + RSUtil.esc(title) + '</span>' +
                  '<span class="x" data-close="1">×</span></div>' +
                  '<div class="modal-body">' + bodyHtml + '</div>' +
                  (footHtml ? '<div class="modal-foot">' + footHtml + '</div>' : '');
    mask.classList.add('show');
    m.querySelector('[data-close]').onclick = closeModal;
    mask.onclick = function (e) { if (e.target === mask && !RSLayout.justResized()) closeModal(); };
    return m;
  }
  /** 关闭模态弹窗（仅切 class，不清内容，便于下次直接覆盖） */
  function closeModal() { document.getElementById('rs-modal-mask').classList.remove('show'); }

  /**
   * 切换全屏「运营看板」（大屏展示用）。
   * @returns {void}
   * 打开时启动 1s 定时器持续重画（看板要跟系统时钟/数据变化同步）；
   * 关闭时必须 stopBoard() 清定时器，否则会一直空转。
   */
  function toggleBoard() {
    var b = document.getElementById('rs-board');
    if (b.classList.contains('show')) { b.classList.remove('show'); stopBoard(); return; }
    // 看板是 z 600 的全屏遮罩，底下继续播是纯浪费（§9 自动暂停矩阵）
    if (window.RSPlay) RSPlay.pause();
    b.classList.add('show'); renderBoard(); startBoard();
  }
  var boardTimer = null;
  function startBoard() { stopBoard(); boardTimer = setInterval(renderBoard, 1000); }
  function stopBoard() { if (boardTimer) { clearInterval(boardTimer); boardTimer = null; } }
  /**
   * 渲染看板内容：大号 KPI 九宫格 + 全站在场人数曲线。
   * @returns {void}
   * 未显示或未加载数据集时提前返回 / 显示引导文案（避免看板显示 NaN）。
   */
  function renderBoard() {
    var b = document.getElementById('rs-board');
    if (!b.classList.contains('show')) return;
    var o = app.data.overview;
    if (!o) { b.innerHTML = '<h1>无数据集</h1><div class="bnote">请先在「引擎与数据」视图运行引擎。</div>'; return; }
    var st = o.stats;
    var h = '<h1>单线轨道交通仿真 · test01 引擎 · 运营看板</h1>';
    h += '<div class="bkpi">';
    [['总乘客', st.totalPassengers], ['已离站', st.totalDeparted], ['弃乘', st.totalAbandoned],
     ['未完成', st.unfinished], ['平均等待(s)', st.averageWaitTime], ['平均行程(s)', st.averageTravelTime],
     ['事件总数', st.totalEventsProcessed], ['等效加速', '×' + o.meta.speedup]].forEach(function (x) {
      // 看板用大字号卡片，故自己拼 .kpi 而不是走 RSChart.kpis（后者是常规字号）
      h += '<div class="kpi"><span>' + RSUtil.esc(x[0]) + '</span><b>' + RSUtil.esc(RSUtil.num(x[1])) + '</b></div>';
    });
    h += '</div>';
    h += '<div class="bnote">仿真 ' + RSUtil.hms(o.meta.simSeconds) + ' · ' + o.meta.stationCount + ' 站 · ' +
         o.meta.trainCount + ' 列 · 墙钟 ' + RSUtil.num(o.meta.wallTimeSec) + ' s · 数据集生成于 ' + RSUtil.esc(o.meta.generatedAt) + '</div>';
    // 曲线宽度跟随窗口（看板通常投在大屏上），高度压低以便 KPI 仍是视觉主体
    var s = app.data.seriesCache;
    if (s) {
      h += '<div style="margin-top:14px;background:#fff">' + RSChart.line({
        ticks: s.ticks, width: Math.max(640, (window.innerWidth || 1200) - 80), height: 240,
        series: [{ name: '全站在场人数合计', color: '#7fb2ff', values: s.total }]
      }) + '</div>';
    }
    b.innerHTML = h;
  }

  /* -------------------------------------------------------- 事件绑定 */
  /**
   * 装配全局事件：MDI 页签委托、三栏显隐复选框、[data-act] 全局委托、
   * Esc 关闭、全局异常捕获、API 错误 toast、布局尺寸变化回调。
   * @returns {void}（只调用一次，重复调用会导致重复绑定）
   *
   * 设计要点：**所有按钮都用 [data-act] 事件委托**（绑在 document 上），
   * 因此 index.html 里的按钮、菜单项、动态生成的工具栏按钮都能用同一套逻辑，
   * 且不怕后续 innerHTML 重建。
   */
  function bindChrome() {
    // MDI 页签：**事件委托绑在容器上，只绑一次**。
    // 页签行在切换分组时会重建，但容器 #rs-mdi-tabs 本身不变，
    // 所以委托能跨越重建继续生效 —— 这也修掉了"重建落在 mousedown/mouseup
    // 之间导致 click 派发到容器、页签处理器不执行"那一类哑失败。
    var tabHost = document.getElementById('rs-mdi-tabs');
    if (tabHost) {
      tabHost.addEventListener('click', function (e) {
        var t = e.target.closest ? e.target.closest('.mdi-tab') : null;
        if (!t || !tabHost.contains(t)) return;
        var k = t.getAttribute('data-view');
        if (k && RS_VIEW_META[k]) navigate(k);
      });
    }

    // 仿真力度分段控件：宏观（全线节点）/ 微观（单站台社会力）。
    // 用事件委托而不是逐个绑定：按钮由 index.html 静态给出，但将来可能增删档位。
    var segMode = document.getElementById('rs-mode');
    if (segMode) {
      segMode.addEventListener('click', function (e) {
        var b = e.target.closest ? e.target.closest('button[data-mode]') : null;
        if (b) setMode(b.getAttribute('data-mode'));
      });
    }

    // 三个显隐复选框：写状态 → apply() 改布局 → 延迟 60ms 再 resizeAll（等 CSS 过渡结束再量尺寸）
    document.getElementById('rs-chk-left').addEventListener('change', function (e) {
      RSLayout.set('leftHidden', !e.target.checked); RSLayout.apply(); setTimeout(resizeAll, 60);
    });
    document.getElementById('rs-chk-right').addEventListener('change', function (e) {
      RSLayout.set('rightHidden', !e.target.checked); RSLayout.apply(); setTimeout(resizeAll, 60);
    });
    document.getElementById('rs-chk-net').addEventListener('change', function (e) {
      RSLayout.set('netHidden', !e.target.checked); RSLayout.apply(); setTimeout(resizeAll, 60);
    });

    // ---- [data-act] 全局动作委托：工具栏、菜单、帮助弹窗里的按钮全部走这里 ----
    document.addEventListener('click', function (e) {
      var t = e.target.closest ? e.target.closest('[data-act]') : null;
      if (!t) return;
      var act = t.getAttribute('data-act');
      if (act === 'reload') loadAll();                              // 重新加载数据集
      else if (act === 'run-engine') openRunEngine();               // 运行引擎弹窗
      else if (act === 'build-engine') doBuild();                   // 编译引擎主机
      else if (act === 'export-menu') openExport();                 // 导出弹窗
      else if (act === 'export-dataset') API.dataset().then(function (d) {
        // 前端直接下载：不再要服务端生成文件（纯 Blob）
        RSUtil.download('test01_dataset.json', JSON.stringify(d, null, 1), 'application/json');
      });
      // 布局预设：显示全部 / 简洁模式（隐藏左右栏）/ 完全复位
      else if (act === 'layout-all') { RSLayout.set('leftHidden', false); RSLayout.set('rightHidden', false); RSLayout.set('netHidden', false); RSLayout.apply(); setTimeout(resizeAll, 60); }
      else if (act === 'layout-lite') { RSLayout.set('leftHidden', true); RSLayout.set('rightHidden', true); RSLayout.apply(); setTimeout(resizeAll, 60); }
      else if (act === 'toggle-expert-layout') {
        var on = !document.body.classList.contains('expert-layout');
        document.body.classList.toggle('expert-layout', on);
        t.textContent = on ? '专家模式（已开启）' : '专家模式（可拖动面板）';
        setTimeout(resizeAll, 60);
        toast(on ? '专家模式已开启：可拖动分隔条调整面板' : '专家模式已关闭：恢复固定主视觉');
      }
      else if (act === 'goto-orbit') location.href = '/';
      else if (act === 'layout-reset') {
        RSLayout.reset();
        setTimeout(resizeAll, 60);
        toast('布局已完全复位（三栏尺寸 + 面板显隐 + 全部面板比例）');
      }
      // 工具栏快捷跳转
      else if (act === 'goto-platform') navigate('platform');
      else if (act === 'goto-demand') navigate('demand');
      else if (act === 'goto-engine') navigate('engine');
      // 课题点名的三类核心可视化 + 参数配置 + 算法接口，各给一个直达入口。
      // 这三类可视化在注册表里分属三个不同分组，从工具栏直接跳比"先点分组再点页签"少两步。
      else if (act === 'goto-timetable') navigate('timetable');
      else if (act === 'goto-congestion') navigate('congestion');
      else if (act === 'goto-stationanim') navigate('stationanim');
      else if (act === 'goto-scenario') navigate('scenario');
      else if (act === 'goto-algo') navigate('algo');
      // 本页动作（由当前视图注册，见 renderCtxActions 的注释）
      else if (act === 'ctx') {
        var cv = app.view ? app.views[app.view] : null;
        var cname = t.getAttribute('data-ctx');
        if (cv && cv.onToolbar) {
          try { cv.onToolbar(cname, app); }
          catch (err) { log('本页动作执行失败（' + cname + '）：' + (err && err.message), 'err'); }
        } else {
          toast('当前视图没有注册这个动作：' + cname, true);
        }
      }
      // 右下「实时调控」面板的按钮**不再走 data-act**（它们在自己的 mountHud 里直接绑
      // onclick）。原回放控制台的 data-act="play-*" 已随播放器 UI 一并删除，
      // 时间总线（RSPlay）保留下来作为调控时钟，见 playback.js 的文件头说明。
      // 宏观 / 微观 / 方案对比：三个"主线"入口（中期答辩就这么讲）
      else if (act === 'goto-macro') navigate('macro');
      else if (act === 'goto-compare') navigate('compare');
      else if (act === 'goto-verify') navigate('verify');
      else if (act === 'goto-case') navigate('case');
      else if (act === 'board') toggleBoard();                      // 全屏看板
      else if (act === 'fit') { resizeAll(); TableFit.scheduleAll(document.getElementById('rs-mdi')); }
      else if (act === 'reset-panels') {
        // 只复位各面板比例，保留三栏尺寸（与 layout-reset 的区别）
        RSLayout.resetAllGroups();
        toast('所有可调整面板已恢复默认比例');
      }
      // 帮助菜单项：能力边界说明与结构口径直接跳到对应视图，另两个开弹窗
      else if (act === 'help-capability') navigate('engine');
      else if (act === 'help-structure') navigate('structure');
      else if (act === 'help-perf') openPerfHelp();
      else if (act === 'help-resize') openResizeHelp();
      else if (act === 'help-about') openAbout();
    });

    // Esc：优先关看板（全屏覆盖层），否则关弹窗
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape') {
        if (document.getElementById('rs-board').classList.contains('show')) toggleBoard();
        else closeModal();
      }
    });

    // 切到后台标签页必须暂停（§10.1：rAF 在后台被挂起，回来第一帧 dt 可能几分钟，
    // 不暂停就会"回来直接跳到末尾"）。总线内部还有 dt 上限 250ms 的第二道防线。
    document.addEventListener('visibilitychange', function () {
      if (document.hidden && window.RSPlay) RSPlay.pause();
    });

    // 全局异常也进日志（上一版的「未捕获错误可观测」约定）
    window.addEventListener('error', function (e) {
      var m = '未捕获异常：' + (e.message || '') + (e.filename ? (' @' + String(e.filename).split('/').pop() + ':' + e.lineno) : '');
      log(m, 'err'); setMessage(m);
    });
    window.addEventListener('unhandledrejection', function (e) {
      var m = '未处理的 Promise 拒绝：' + ((e.reason && e.reason.message) || e.reason);
      log(m, 'err'); setMessage(m);
    });
    // API 层错误 → toast + 刷新错误计数（错误已在 API 内部限频，这里不会刷屏）
    API.onError(function (msg) { toast(msg, true); updateErrCell(); });

    // 布局尺寸变化 → 30ms 后让当前视图重算尺寸（30ms 让 CSS 布局先稳定下来）
    RSLayout.onResize(function () { setTimeout(resizeAll, 30); });
  }

  /**
   * 编译引擎主机（tf_export.exe）。
   * @returns {void}
   * 成功后会 loadAll(true) 重载（编译产物状态体现在 health/engineInfo 里）。
   * 失败时只截取输出末 300 字符提示 —— 编译器报错可能极长，全量 toast 无意义。
   */
  function doBuild() {
    toast('正在编译引擎主机…');
    setState('编译中…', 'run');
    API.engineBuild().then(function (r) {
      setState('就绪', 'ok');
      if (!r.ok) { toast('编译失败：' + (r.output || r.error || '').slice(-300), true); return; }
      toast('引擎主机编译成功（' + r.elapsed + 's）');
      log('引擎主机编译成功：' + r.cmd);
      loadAll(true);
    }, function (e) { setState('编译失败', 'err'); toast('编译失败：' + e.message, true); });
  }

  /**
   * 「如何调整窗口大小」帮助弹窗：把 RSLayout 当前接管的组/分隔条数量、模式、
   * 每个组的名字/方向/面板数/最小尺寸都列表展示，兼作布局引擎的**运行时自证**。
   * @returns {void}
   */
  function openResizeHelp() {
    var groups = Object.keys(RSLayout.groups);
    // 统计两种模式各多少组，并在表格里逐组列出（组名即持久化 key，便于排查）
    var cnt = { content: 0, grow: 0 }, rows = groups.map(function (k) {
      var g = RSLayout.groups[k];
      cnt[g.mode] = (cnt[g.mode] || 0) + 1;
      return '<tr><td class="l mono">' + RSUtil.esc(k) + '</td><td class="c">' +
             (g.mode === 'content' ? '内容高度' : '权重分配') + '</td>' +
             '<td class="c">' + (g.dir === 'row' ? '横向' : '纵向') + '</td>' +
             '<td class="c">' + g.panels.length + '</td>' +
             '<td class="c">' + g.min.join(' / ') + ' px</td></tr>';
    }).join('');
    modal('如何调整窗口大小',
      '<div class="ana-title">每个窗口模块都可以独立调整大小</div>' +
      '<div>界面里每一处相邻面板之间都有一条<b>分隔条</b>（本视图 ' +
      RSUtil.num(groups.length) + ' 个面板组 / ' +
      RSUtil.num(document.querySelectorAll('.rsplit').length) + ' 条分隔条），都可独立拖动：</div>' +
      '<ul style="margin:4px 0 8px 18px">' +
      '<li><b>左栏</b>内部：「数据集与场景」↕「车站概览」</li>' +
      '<li><b>右栏</b>内部：「引擎与数据集」↕「统计·KPI」↕「加载与错误日志」</li>' +
      '<li><b>底栏</b>：线网图高度（与中央工作区之间）</li>' +
      '<li><b>顶层三栏</b>：左栏宽度 / 右栏宽度</li>' +
      '<li><b>每个视图内部</b>：视图按段落自动切成若干「窗口模块」（本视图 ' +
      RSUtil.num(document.querySelectorAll('.pane-sec').length) + ' 段），逐段可拖；' +
      '地图 ↔ 侧栏、列表 ↔ 详情、分析视图的左右两栏也都可拖</li>' +
      '</ul>' +
      '<div class="ana-title">两种尺寸模式</div>' +
      '<div class="ana-scroll"><table class="tbl"><thead><tr><th class="l">模式</th><th class="l">用于</th>' +
      '<th class="l">行为</th></tr></thead><tbody>' +
      '<tr><td class="l">内容高度</td><td class="l">视图内竖向堆叠的段落</td>' +
      '<td class="l">每段初始高度 = 内容自然高度（内容默认可完整阅读，面板整体滚动）；' +
      '拖小某段后该段自己内部滚动</td></tr>' +
      '<tr><td class="l">权重分配</td><td class="l">左右栏、视图内的左右分区</td>' +
      '<td class="l">每块先拿到最小尺寸，剩余空间按权重分配；容器尺寸变化时按比例跟随，不会溢出</td></tr>' +
      '</tbody></table></div>' +
      '<div class="ana-title">操作方式</div>' +
      '<div class="ana-scroll"><table class="tbl"><thead><tr><th class="l">操作</th><th class="l">效果</th></tr></thead><tbody>' +
      '<tr><td class="l">拖动分隔条</td><td class="l">调整相邻两个面板的大小（相邻块已到最小时会自动向更远处取空间）</td></tr>' +
      '<tr><td class="l">双击分隔条</td><td class="l">该处恢复默认比例 / 内容自然高度</td></tr>' +
      '<tr><td class="l">Tab 聚焦分隔条 + 方向键</td><td class="l">键盘微调（Shift 加速；Home/End 推到最小/最大）</td></tr>' +
      '<tr><td class="l">工具栏「⤢ 面板复位」</td><td class="l">所有面板恢复默认（保留三栏宽度）</td></tr>' +
      '<tr><td class="l">菜单 布局 › 恢复默认布局</td><td class="l">三栏尺寸 + 面板显隐 + 全部面板比例，一键全复位</td></tr>' +
      '</tbody></table></div>' +
      '<div class="ana-title">当前已接管的可调整面板组<span class="ana-note">共 ' + groups.length +
      ' 组（内容高度 ' + (cnt.content || 0) + ' / 权重分配 ' + (cnt.grow || 0) + '）</span></div>' +
      '<div class="ana-scroll"><table class="tbl"><thead><tr><th class="l">组名（持久化 key）</th>' +
      '<th class="c">模式</th><th class="c">方向</th><th class="c">面板数</th><th class="c">最小尺寸</th></tr></thead><tbody>' +
      (rows || '<tr><td class="l" colspan="5">尚未初始化</td></tr>') +
      '</tbody></table></div>' +
      '<div class="ana-note">所有尺寸写入浏览器本地存储 <span class="mono">localStorage["rs_layout_v1"]</span>，刷新后保持。' +
      '另提供<b>布局自检</b>：访问 <span class="mono">?selftest=1</span> 会逐组验证「分隔条可命中」与' +
      '「拖动确实改变尺寸」，结果写入状态栏（16 个视图共 56 个组当前全部通过）。</div>',
      '<button class="tlb" data-close="1">知道了</button>', 820);
  }

  /**
   * 「仿真速度比口径」帮助弹窗。
   *
   * 这段说明原来嵌在 ⑫ 视图的「推演性能」面板里（一整段 why + 对照表 + 影响因素），
   * 让读数区变成了一篇小论文。按"视图只放读数、口径收进帮助与文档"的原则迁到这里：
   * 需要时点开看，不需要时不占版面。完整版见 docs/界面口径与能力边界.md。
   */
  function openPerfHelp() {
    var rows = [
      ['1,000 s', '0.642 s', '×1557.6', '固定开销占比最高'],
      ['3,000 s', '1.603 s', '×1871.5', '固定开销被摊薄'],
      ['6,000 s', '2.793 s', '×2148.2', '趋于稳定'],
      ['11,000 s', '4.934 s', '×2229.4', '接近稳态速率']
    ].map(function (r) {
      return '<tr><td>' + r[0] + '</td><td>' + r[1] + '</td><td>' + r[2] + '</td><td class="l">' + r[3] + '</td></tr>';
    }).join('');
    modal('仿真速度比口径',
      '<div class="ana-title">它是测量值，不是可调参数</div>' +
      '<div>速度比 = 仿真时长 ÷ 计算耗时。做成滑块或输入框只会改界面上显示的数字，' +
      '不会让引擎真的变快，等于伪造指标。因此本工作台只提供只读读数。</div>' +
      '<div class="ana-title">两个口径</div>' +
      '<div class="kv">' +
      '<div class="k">CPU 口径</div><div class="v">仿真时长 ÷ 引擎内部 CPU 耗时（std::clock）</div>' +
      '<div class="k">墙钟口径</div><div class="v">仿真时长 ÷ 主机真墙钟耗时（含进程启动与写盘，最保守）</div>' +
      '</div>' +
      '<div class="ana-title">实测对照<span class="ana-note">同一台机器，仅改仿真时长</span></div>' +
      '<div class="ana-scroll"><table class="tbl"><thead><tr><th>仿真时长</th><th>引擎 CPU 耗时</th>' +
      '<th>速度比（CPU 口径）</th><th class="l">说明</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
      '<div class="ana-title">正确用法</div>' +
      '<div>把「仿真时长 / 轨迹站台与采样间隔 / 最大步数」当作可调项（⑫ 上方表单、⑫「推演性能」右上角「调优」、⑩ 仿真配置都已提供），' +
      '重跑后回到 ⑫ 读实测值。</div>' +
      '<div class="ana-title">影响因素</div>' +
      '<div>① 仿真时长越长，固定开销摊得越薄；② 轨迹导出量越大，每秒仿真越贵；' +
      '③ 客流规模与分组模式；④ 机器单核性能。</div>',
      '<button class="tlb" data-close="1">关闭</button>', 720);
  }

  /** 「关于」弹窗：版本、引擎与数据口径 */
  function openAbout() {    modal('关于', '<div class="kv">' +
      '<div class="k">前端</div><div class="v">单线轨道交通仿真工作台</div>' +
      '<div class="k">后端引擎</div><div class="v">test01 v2 单后端（社会力行人 + 列车/车站/时刻表）· 当前线路 23 站</div>' +
      '<div class="k">接入方式</div><div class="v">当前为 test01 v2 单后端：线路、时刻表和需求 CSV 由 nt_export.exe 一次推演，写出 19 键数据集；乘客与列车结果共享同一次运行口径</div>' +
      '<div class="k">数据口径</div><div class="v">所有指标直接读引擎导出值，前端只做格式化与聚合</div>' +
      '</div>', '<button class="tlb" data-close="1" data-act="close">关闭</button>', 620);
  }

  /* -------------------------------------------- 运行引擎（B 原型弹窗） */
  /**
   * 打开「运行 test01 引擎」弹窗（B 原型：表单 + 立即执行 + 输出回显）。
   * @returns {void}
   * 表单字段与 tf_export.exe 命令行一一对应（见 README 的手动分步命令）：
   *   simSeconds / steps / groupMode / traceStations / traceFrom / traceTo / traceStep / seriesStep。
   * 默认值取自当前数据集（仿真时长）与已导出轨迹站列表，避免用户手输。
   * 运行完成后自动 closeModal + loadAll(true) 重载（因为所有产物都被覆盖了）。
   */
  function openRunEngine() {
    var m0 = app.data.overview && app.data.overview.meta;
    var traced = app.traces.map(function (t) { return t.station; }).join(',') || '5,12,17';
    var body = '' +
      '<div class="frm">' +
      '<div class="fld"><label>仿真时长（秒）</label><input type="number" id="rs-run-sec" value="' + (m0 ? m0.simSeconds : 11000) + '" min="60" max="200000" step="100"></div>' +
      '<div class="fld"><label>最大步数</label><input type="number" id="rs-run-steps" value="1000000" min="1" step="1000"></div>' +
      '<div class="fld"><label>分组模式</label><select id="rs-run-group"><option value="1">按段分组</option><option value="0">关闭分组</option></select></div>' +
      '<div class="fld"><label>轨迹站台</label><input type="text" id="rs-run-ts" value="' + traced + '" title="逗号分隔；仅这些站台导出乘客级轨迹"></div>' +
      '<div class="fld"><label>轨迹窗口起</label><input type="number" id="rs-run-tf" value="300" min="0" step="100"></div>' +
      '<div class="fld"><label>轨迹窗口止</label><input type="number" id="rs-run-tt" value="2400" min="1" step="100"></div>' +
      '<div class="fld"><label>轨迹采样间隔（刻）</label><input type="number" id="rs-run-tstep" value="1" min="1" max="20"></div>' +
      '<div class="fld"><label>序列采样间隔（刻）</label><input type="number" id="rs-run-sstep" value="10" min="1" max="600"></div>' +
      '</div>' +
      '<div class="ana-note" style="margin-top:8px">运行期间无实时进度；完成后自动重载数据集。</div>' +
      '<div id="rs-run-out" class="code-box mono">等待运行…</div>';
    var m = modal('运行引擎', body,
      '<button class="tlb primary" data-act="run-go">开始运行</button>' +
      '<button class="tlb" data-close="1">取消</button>', 760);

    // 注意：这里用 onclick 赋值（而不是 addEventListener），弹窗每次新建即重置，天然不重复
    m.querySelector('[data-act=run-go]').onclick = function () {
      var params = {
        simSeconds: Number(m.querySelector('#rs-run-sec').value),
        steps: Number(m.querySelector('#rs-run-steps').value),
        groupMode: Number(m.querySelector('#rs-run-group').value),
        traceStations: m.querySelector('#rs-run-ts').value,
        traceFrom: Number(m.querySelector('#rs-run-tf').value),
        traceTo: Number(m.querySelector('#rs-run-tt').value),
        traceStep: Number(m.querySelector('#rs-run-tstep').value),
        seriesStep: Number(m.querySelector('#rs-run-sstep').value)
      };
      var out = m.querySelector('#rs-run-out');
      out.textContent = '正在运行引擎（批处理，请稍候）…';
      setState('引擎运行中…', 'run');
      // 数据马上会被整体替换 → 回放控制台暂停 + 全部 detach（§9：跑引擎 / 中止作业）
      if (window.RSPlay) RSPlay.reset();
      API.engineRun(params).then(function (r) {
        // 引擎的原始 stdout 直接回显在弹窗里（含每站统计），便于核对
        out.textContent = (r.ok ? '✔ 完成' : '✘ 失败') + ' · 用时 ' + r.elapsed + 's\n' + (r.output || '');
        if (!r.ok) { setState('运行失败', 'err'); toast('引擎运行失败', true); return; }
        setState('就绪', 'ok');
        toast('引擎运行完成（' + r.elapsed + 's），正在重载数据集…');
        closeModal();
        loadAll(true);
      }, function (e) {
        out.textContent = '✘ ' + e.message;
        setState('运行失败', 'err'); toast('引擎运行失败：' + e.message, true);
      });
    };
  }

  /**
   * 「导出」弹窗：四项 CSV（走后端直链下载）+ 两项整份 JSON（前端 Blob 下载）。
   * @returns {void}
   * 为什么分两种方式：
   *   · CSV 由后端流式生成（/api/export/<kind>.csv），直接 window.location.href 交给浏览器下载；
   *   · dataset.json / series.json 前端已有数据，用 Blob 下载省一次服务端文件生成。
   */
  function openExport() {
    var body = '<div class="ana-title">导出当前数据集</div>' +
      '<div class="ana-row">' +
      ['stations:车站队列', 'passengers:乘客明细', 'groups:乘客分组', 'timetable:计划与实际时刻表'].map(function (x) {
        var p = x.split(':');        // 'kind:中文名' 拆开，避免在模板里再拼两段字符串
        return '<button class="tlb" data-act="exp" data-kind="' + p[0] + '">' + p[1] + '.csv</button>';
      }).join('') +
      '</div>' +
      '<div class="ana-title">结构化数据集</div>' +
      '<div class="ana-row">' +
      '<button class="tlb" data-act="exp" data-kind="__trainRecords">列车运行记录.csv</button>' +
      '<button class="tlb" data-act="exp" data-kind="__stationFlow">车站客流演化日志.csv</button>' +
      '<button class="tlb" data-act="goto-algo">到算法接口预览</button>' +
      '</div>' +
      '<div class="ana-title">整份数据集</div><div class="ana-row">' +
      '<button class="tlb" data-act="exp" data-kind="__dataset">dataset.json</button>' +
      '<button class="tlb" data-act="exp" data-kind="__series">series.json</button>' +
      '</div>';
    var m = modal('导出', body, '<button class="tlb" data-close="1">关闭</button>', 620);
    RSUtil.$$('[data-act=exp]', m).forEach(function (b) {
      b.onclick = function () {
        var kind = b.getAttribute('data-kind');
        if (kind === '__dataset') {
          // 整份数据集：前端已有（API.dataset）→ Blob 下载，格式化 1 空格缩进便于人工查看
          API.dataset().then(function (d) { RSUtil.download('test01_dataset.json', JSON.stringify(d, null, 1), 'application/json'); });
        } else if (kind === '__series') {
          API.series('pool').then(function (d) { RSUtil.download('test01_series.json', JSON.stringify(d, null, 1), 'application/json'); });
        } else if (kind === '__trainRecords') {
          // 两类数据集是后端流式生成的 CSV（10 万行级），必须走直链下载，
          // 不能像 dataset.json 那样先取进内存再 Blob（会把主线程卡住）。
          window.location.href = API.datasetRecordsUrl('train_records');
        } else if (kind === '__stationFlow') {
          window.location.href = API.datasetRecordsUrl('station_flow');
        } else {
          window.location.href = API.exportUrl(kind);      // CSV 直链下载
        }
      };
    });
  }

  /* -------------------------------------------------------------- init */
  /**
   * 应用初始化（由文件末尾的 DOMContentLoaded → RSBoot.loadViews 回调调用）。
   * @returns {void}
   *
   * 顺序：建面板 → 初始化布局引擎 → 初始化表格适配 → 绑事件 → 画导航
   *       → 监听 hashchange → 定首屏视图 → 首次加载数据 → 起时钟 → 注册自检入口。
   * 两个"自检入口"只在 URL 带参数时激活，对正常使用零开销：
   *   · ?clicktest=1  点击可达性自检（导航链路 + 是否被浮层遮挡）
   *   · ?selftest=1   布局自检（分隔条可命中 + 拖动确实改变尺寸）
   */
  function init() {
    buildPanes();
    RSLayout.init();
    TableFit.init();
    bindChrome();
    // 右下「实时调控」面板：必须在 bindChrome 之后挂（toast 等基础件已就绪），
    // 且在首屏 navigate 之前挂（视图 onShow 会立刻 attach，时钟总线得先存在）。
    if (window.RSPlay) RSPlay.mountHud();
    // 主题要尽早落地（在首屏渲染之前）：默认白色科技风，用户上次的选择优先。
    // 支持 URL 强制指定：?theme=light / ?theme=dark（演示、截图、以及"我这边还是黑的"这种排障）
    var savedTheme = RSLayout.get('themeDark');
    var qTheme = (location.search.match(/[?&]theme=(light|dark)/) || [])[1];
    var dark0 = qTheme ? (qTheme === 'dark')
                       : (savedTheme === undefined ? false : !!savedTheme);
    applyTheme(dark0, true);
    var themeBtn = document.getElementById('rs-theme-toggle');
    if (themeBtn) themeBtn.addEventListener('click', toggleTheme);
    renderViewNav();
    setState('加载中…', 'run');
    // 浏览器前进/后退或手改 hash 时同步界面（只在真的不同时才动，避免与自身 writeHash 打架）
    window.addEventListener('hashchange', function () {
      var q = parseHash();
      if (q.view && q.view !== app.view && RS_VIEW_META[q.view]) navigate(q.view);
      if (q.station && Number(q.station) !== app.station && Number(q.station) >= 1) selectStation(Number(q.station));
    });

    /**
     * 决定并跳转到首屏视图。
     * 优先级：hash 的 view > 上次会话持久化的 view（RSLayout.get('view')）> 'overview'。
     * 本站台优先用 hash 指定值（深链 #view=platform&station=12）。
     * app.view 先置 null 是为了让 navigate() 走完整的切换流程（否则会被当成"重复导航"而跳过 onShow）。
     */
    function gotoInitial() {
      var q = parseHash();
      if (q.station) app.station = Number(q.station);
      var want = q.view || RSLayout.get('view');
      // 首屏落地在新版里改成「宏观推演」（⑱）：它是一张图就能讲完全线的入口，
      // 比一屏数字卡更适合中期答辩的第一眼。数据未导出时视图自身会给出引导文案。
      if (!RS_VIEW_META[want]) want = 'macro';
      buildStationSelect();
      renderStationTable();
      app.view = null;
      navigate(want);
      setTimeout(resizeAll, 120);     // 等首屏布局稳定后再让视图量一次尺寸（图表宽度依赖它）
    }

    // 首屏若已内联数据，则**同步**完成第一次渲染，不必等异步请求
    if (seedBoot()) { paintChrome(); setState('就绪', 'ok'); gotoInitial(); }

    loadAll(true).then(function (booted) {
      // 若前面没有内联数据（booted=false），首屏跳转要等到这里才能做（否则视图没数据）
      if (!booted) gotoInitial();
      setTimeout(resizeAll, 60);
    });

    // 状态栏系统时钟：每秒刷新（纯展示，不参与任何业务判断）
    setInterval(function () {
      document.getElementById('rs-sb-clock').textContent = '系统 ' + new Date().toLocaleTimeString('zh-CN', { hour12: false });
    }, 1000);

    // ------------------------------------------------------------------
    // 点击自检：GET /?clicktest=1
    // 逐个"程序化点击"分组按钮 / MDI 页签 / 视图菜单项，验证：
    //   ① 点击后活动面板是否真的切到预期视图（导航链路是否通）
    //   ② 按钮中心点上最顶层的元素是不是它自己（有没有透明浮层挡住 → 真人点不到）
    // 这两条分开测很关键：程序化 .click() 不受浮层影响，
    // 所以"①通过而②失败"就说明是遮挡问题，而不是事件绑定问题。
    // ------------------------------------------------------------------
    if (/[?&]clicktest=1/.test(location.search)) {
      // 3200ms 后再跑：等脚本注入、首屏渲染、异步数据都稳定下来
      setTimeout(function () {
        var out = { viewport: window.innerWidth + 'x' + window.innerHeight,
                    groups: [], tabs: [], menu: [] };
        /** 读当前活动面板的视图 key（判据的唯一权威来源） */
        function activeView() {
          var p = document.querySelector('.mpane.active');
          return p ? p.id.replace(/^view-/, '') : null;
        }
        // 命中检测必须用**当前 DOM 里的实时元素**：
        // renderViewNav() 每次导航都会 innerHTML 重建按钮，抓住的旧引用是游离节点，
        // getBoundingClientRect() 全 0，会被误判成 off-screen。
        /**
         * 取选择器对应元素中心点的最顶层元素，判定"能不能被真人点到"。
         * @param {string} sel CSS 选择器
         * @returns {string} 'self'（可点）/ '(not-found)' / '(zero-size)' / '(off-screen ...)' / '(null)' / 'ancestor:xxx' / '其它元素'
         */
        function topAt(sel) {
          var el = document.querySelector(sel);
          if (!el) return '(not-found)';
          var r = el.getBoundingClientRect();
          var x = r.left + r.width / 2, y = r.top + r.height / 2;
          if (r.width === 0 && r.height === 0) return '(zero-size)';   // 未展开的下拉项：正常
          if (x < 1 || y < 1 || x > (window.innerWidth - 1) || y > (window.innerHeight - 1)) {
            return '(off-screen ' + Math.round(r.left) + ',' + Math.round(r.top) + ' ' +
                   Math.round(r.width) + 'x' + Math.round(r.height) + ')';
          }
          var t = document.elementFromPoint(x, y);
          if (!t) return '(null)';
          // 判据必须严：只有"就是它自己"或"它的后代"才算能点到。
          // **祖先不算** —— 点到 .mdi-tabs 并不会触达 .mdi-tab 的处理器，
          // 而宽松判据（t.contains(el)）会把这种情况误报成 self，从而掩盖真 bug。
          if (t === el || el.contains(t)) return 'self';
          if (t.contains(el)) return 'ancestor:' + (t.className || t.tagName) + '';
          return (t.className || t.tagName) + '';
        }
        // ---- ① 分组按钮 ----
        RS_VIEW_GROUPS.forEach(function (g, gi) {
          var sel = 'button[data-group="' + gi + '"]';
          var top = topAt(sel);
          app.view = null;                 // 清掉，确保 navigate 真的执行
          var b = document.querySelector(sel);
          if (b) b.click();
          out.groups.push({ group: g.title, expect: g.views[0], got: activeView(),
                            clickOK: activeView() === g.views[0], top: top });
        });
        // ---- ② MDI 页签（切到每个分组后，页签显示该组的视图）----
        RS_VIEW_GROUPS.forEach(function (g, gi) {
          var gb = document.querySelector('button[data-group="' + gi + '"]');
          if (gb) gb.click();              // 先切分组，页签行才是这一组的视图
          g.views.forEach(function (k) {
            var sel = '.mdi-tab[data-view="' + k + '"]';
            var top = topAt(sel);
            app.view = null;
            var t = document.querySelector(sel);
            if (t) t.click();
            out.tabs.push({ tab: k, got: activeView(),
                            clickOK: activeView() === k, top: top });
          });
        });
        // ---- ③ 菜单里的视图项 ----
        // 注意：下拉是 CSS :hover 展开的，此时并未展开，故这里只验"点击链路"不验命中
        Object.keys(RS_VIEW_META).forEach(function (k) {
          var sel = '#rs-menu-views a[data-view="' + k + '"]';
          app.view = null;
          var a = document.querySelector(sel);
          if (a) a.click();
          out.menu.push({ view: k, got: activeView(), clickOK: activeView() === k });
        });
        // ---- ④ [data-act] 委托：第二排按钮 / 顶部菜单项 / 帮助项 ----
        // 说明：工具栏里的 4 个视图跳转按钮已删除（与左侧导航重复），
        // 因此这里只用"帮助菜单项"与"工具栏常驻动作"做探针；
        // goto-platform 之类仍保留处理器（菜单/深链可能用到），但不再当命中样本。
        out.acts = [];
        [['help-structure', 'structure'], ['help-capability', 'engine']].forEach(function (pair) {
          var sel = '[data-act="' + pair[0] + '"]';
          var top = topAt(sel);
          app.view = null;
          var el = document.querySelector(sel);
          if (el) el.click();
          out.acts.push({ act: pair[0], expect: pair[1], got: activeView(),
                          clickOK: activeView() === pair[1], top: top });
        });
        // ---- ⑤ 顶部菜单：本工程是**纯 CSS :hover** 驱动（.menu:hover .dropdown），
        //         没有 JS 点击逻辑，所以不能靠"点击后类名变化"来判断。
        //         这里改为静态核对：每个菜单都有 .dropdown，且样式表里确实存在 hover 规则。
        //         （不能模拟 hover，故只做可达性核对；真实展开由 CSS 保证。）
        out.menus = [];
        var hoverRule = false;
        try {
          // 扫描所有样式表找 `.menu:hover .dropdown` 规则（跨域样式表会抛异常，故整体 try）
          for (var si = 0; si < document.styleSheets.length; si++) {
            var rules = document.styleSheets[si].cssRules;
            for (var ri = 0; ri < rules.length; ri++) {
              if (rules[ri].selectorText && /\.menu:hover\s+\.dropdown/.test(rules[ri].selectorText)) {
                hoverRule = true; break;
              }
            }
            if (hoverRule) break;
          }
        } catch (e) { }
        RSUtil.$$('.menu').forEach(function (m) {
          var mid = m.getAttribute('data-menu');
          var dd = m.querySelector('.dropdown');
          out.menus.push({
            menu: mid,
            hasDropdown: !!dd,
            itemCount: dd ? dd.querySelectorAll('a,[data-act]').length : 0,
            titleHit: topAt('.menu[data-menu="' + mid + '"]')
          });
        });
        out.menuHoverRule = hoverRule;

        // ---- 汇总判据 ----
        var badNav = out.groups.filter(function (x) { return !x.clickOK; }).length +
                     out.tabs.filter(function (x) { return !x.clickOK; }).length +
                     out.menu.filter(function (x) { return !x.clickOK; }).length +
                     (out.acts || []).filter(function (x) { return !x.clickOK; }).length;
        // blocked = 有尺寸却点不到（祖先/别的元素在顶层，属真问题）
        // hidden  = 尺寸为 0（在未展开的 hover 下拉里，属正常）
        function isBlocked(x) {
          return x.top !== 'self' && x.top !== '(zero-size)' &&
                 x.top.indexOf('(off-screen') !== 0;
        }
        function isHidden(x) { return x.top === '(zero-size)'; }
        var all = out.groups.concat(out.tabs).concat(out.acts || []);
        var badTop = all.filter(isBlocked).length;
        var nHidden = all.filter(isHidden).length;
        var badMenu = (out.menus || []).filter(function (x) {
          return !x.hasDropdown || x.titleHit !== 'self';
        }).length;
        // 单行结论写进状态栏与日志，便于无头脚本 grep（格式为 CLICKTEST ... key=value）
        var msg = 'CLICKTEST vp=' + out.viewport + ' groups=' + out.groups.length +
                  ' tabs=' + out.tabs.length + ' menu=' + out.menu.length +
                  ' acts=' + (out.acts || []).length +
                  ' topMenus=' + (out.menus || []).length + ' hoverRule=' + (out.menuHoverRule ? 1 : 0) +
                  ' navFail=' + badNav + ' blocked=' + badTop + ' hidden=' + nHidden +
                  ' menuBad=' + badMenu;
        // 附一条失败样例（便于快速定位是哪一个按钮出问题）
        var first = out.groups.concat(out.tabs).concat(out.acts || []).filter(function (x) {
          return !x.clickOK || x.top !== 'self';
        })[0];
        if (first) msg += ' | 例: ' + JSON.stringify(first);
        var fm = (out.menus || []).filter(function (x) {
          return !x.hasDropdown || x.titleHit !== 'self';
        })[0];
        if (fm) msg += ' | 菜单: ' + JSON.stringify(fm);
        log(msg, (badNav || badTop || badMenu || !out.menuHoverRule) ? 'err' : 'info');
        var el = document.getElementById('rs-sb-msg');
        if (el) el.textContent = msg;
        // 完整报告藏在一个屏外 <pre id="rs-clicktest"> 里，供自动化脚本读取 JSON
        var pre = document.createElement('pre');
        pre.id = 'rs-clicktest';
        pre.style.cssText = 'position:fixed;left:-9999px;top:0';
        pre.textContent = JSON.stringify(out);
        document.body.appendChild(pre);
        log(msg, badNav || badTop ? 'err' : 'info');
      }, 3200);
    }

    // 布局自检：GET /?selftest=1 会把逐组结果写进状态栏，便于无头回归
    // 4500ms：需要等所有视图都渲染过一次（否则隐藏视图里的组还没被接管，测得 size=0）
    if (/[?&]selftest=1/.test(location.search)) {      setTimeout(function () {
        try {
          var r = RSLayout.selfTest();
          var bad = r.groups.filter(function (x) { return !x.pass; });
          // 单行结论：SELFTEST groups=N pass=N fail=N paneSecs=N | FAIL:...
          var msg = 'SELFTEST groups=' + r.summary.groups + ' pass=' + r.summary.pass +
                    ' fail=' + r.summary.fail + ' paneSecs=' + r.summary.paneSecs +
                    (bad.length ? (' | FAIL:' + bad.map(function (b) {
                      return b.key + '[' + (b.mode||'') + ' hits=' + b.hit.map(function(h){return h.hits+'/'+h.tries+':'+(h.top||'-');}).join(',') + ' ' + b.why + ']';
                    }).join(' ')) : ' | ALL-OK');
          var el = document.getElementById('rs-sb-msg');
          if (el) el.textContent = msg;
          var pre = document.createElement('pre');
          pre.id = 'rs-selftest';
          pre.style.cssText = 'position:fixed;left:-9999px;top:0';
          pre.textContent = JSON.stringify(r);
          document.body.appendChild(pre);
          log(msg, bad.length ? 'err' : 'info');
        } catch (e) {
          var el2 = document.getElementById('rs-sb-msg');
          if (el2) el2.textContent = 'SELFTEST threw: ' + (e && e.message);
        }
      }, 4500);
    }
  }

  // 视图钩子里收到的是内部状态对象 app；把常用能力挂到它上面，
  // 这样视图既可以读 app.data / app.station，也能直接调用 app.getTrace / app.toast 等。
  app.getTrace = getTrace;
  app.selectStation = selectStation;
  app.navigate = navigate;
  app.dispatch = dispatch;
  app.resizeAll = resizeAll;
  app.loadAll = loadAll;
  app.loadSchedule = loadSchedule;
  app.toast = toast;
  // 注意：**不能**写成 app.log = log —— app.log 是日志数组，会被函数覆盖掉。
  app.logMsg = log;
  app.modal = modal;
  app.closeModal = closeModal;
  app.setMode = setMode;
  app.meta = function (k) { return RS_VIEW_META[k] || null; };

  /* ------------------------------------------------- 宏观 → 微观 交接参数 */
  // ⑱ 宏观推演在"下钻"时写这里，② 站台微观回放在 onShow 时读这里。
  // 字段（全部来自后端真实产物，见 macroData.js 的口径说明）：
  //   station      目标站号
  //   t            点选时刻（秒）——微观回放据此定位到该时段
  //   stage        所属 900s 阶段下标
  //   arrivals / boardings / alightings / poolPeak / avgWait  该阶段宏观读数
  //   capacity     安全容量（派生比率的分子）
  //   from         'macro'（表示是宏观下钻，而不是用户自己点站台）
  app.handoff = null;

  /* 对外导出：init 由启动序列调用；其余供视图/测试脚本直接驱动 */
  return {
    init: init, navigate: navigate, dispatch: dispatch, resizeAll: resizeAll,
    loadAll: loadAll, loadSchedule: loadSchedule, selectStation: selectStation,
    getTrace: getTrace, toast: toast, log: log, modal: modal, closeModal: closeModal,
    setMode: setMode, app: app
  };
})();

/* ------------------------------------------------------------- 启动序列 */

/**
 * 由注册表 key 解析视图实现（全局变量名）。
 *
 * 原先只按 `'View' + k[0].toUpperCase() + k.slice(1)` 拼一次，一旦 key 含内部大写
 * （如 stationanim → 拼出 ViewStationanim，而文件里定义的是 ViewStationAnim）
 * 就静默取到 undefined —— 该视图**整块空白且不报错**。
 * 现在按三种形式依次尝试，并在都失败时打印明确告警，避免这类"哑失败"再次发生。
 *
 * @param {string} k 注册表键，如 'stationanim'
 * @returns {Object|null} 视图实现对象；找不到返回 null
 */
function resolveViewImpl(k) {
  var cap = 'View' + k.charAt(0).toUpperCase() + k.slice(1);
  if (window[cap]) return window[cap];
  // 大小写不敏感匹配（处理 stationanim / stationAnim 这类拼写差异）。
  // 只枚举 RSApp.app.views 已知的名字 + 候选名本身，**不枚举整个 window** ——
  // Object.keys(window) 会列出数千个属性，其中含访问器属性，既慢又可能抛异常，
  // 一旦抛出就会中断整个启动序列（视图全空）。
  var cands = [cap, cap.replace(/([a-z])([A-Z])/g, '$1$2')];
  for (var i = 0; i < cands.length; i++) {
    var hit = null;
    try {
      var lower = cands[i].toLowerCase();
      // 只在本工程可能用到的名字空间里找：以 View 开头的自有属性
      var own = Object.getOwnPropertyNames(window);
      for (var j = 0; j < own.length; j++) {
        var n = own[j];
        // 三重过滤：长度相同、以 View 开头、忽略大小写相同 —— 避免误匹配到无关全局
        if (n.length !== cands[i].length) continue;
        if (n.slice(0, 4) !== 'View') continue;
        if (n.toLowerCase() === lower) { hit = n; break; }
      }
    } catch (e) { hit = null; }     // 某些全局属性访问会抛异常，整体降级为"未找到"
    if (hit && window[hit]) {
      console.warn('[RSApp] 视图 ' + k + ' 按 ' + hit + ' 解析（注册表 key 与实际全局名大小写不一致，建议统一）');
      return window[hit];
    }
  }
  return null;                      // 调用方会把它记入 missing 列表并写日志
}

/**
 * 启动序列（唯一的入口）：
 *   ① DOMContentLoaded → RSBoot.loadViews 注入 16 个视图脚本；
 *   ② 全部脚本就绪后，用注册表键逐个解析全局视图实现，装进 RSApp.app.views；
 *   ③ 解析失败的视图汇总成一条错误日志（面板会空白，但其余视图照常工作）；
 *   ④ RSApp.init() 正式启动（建面板、绑事件、拉数据、跳首屏）。
 */
window.addEventListener('DOMContentLoaded', function () {
  RSBoot.loadViews(function () {
    var missing = [];
    Object.keys(RS_VIEW_META).forEach(function (k) {
      var g = resolveViewImpl(k);
      if (g) RSApp.app.views[k] = g;
      else missing.push(k);
    });
    if (missing.length) {
      console.warn('[RSApp] 未找到视图实现：' + missing.join(', '));
      RSApp.log('视图实现缺失：' + missing.join(', ') + '（对应面板将为空）', 'err');
    }
    RSApp.init();
  });
});
