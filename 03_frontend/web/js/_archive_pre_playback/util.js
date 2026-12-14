/* ============================================================================
   util.js —— 无依赖工具库（必须最先加载）
   ----------------------------------------------------------------------------
   【文件定位】
     整个前端的最底层模块：不引用任何其它 js（除浏览器原生 API），
     被 api.js / chart.js / layout.js / tableFit.js / viewFactory.js / view*.js /
     main.js 全量引用，因此 index.html 中它必须是第一个 <script>。

   【对外契约】（沿用上一版前端，视图层一律通过这些函数做输出，禁止自己写）
     · esc(s)     转义 & < > " ' —— 唯一可用于「把外部文本拼进 innerHTML」的净化手段。
                  引擎 JSON 里的站名、乘客备注等都属于外部数据，未经 esc() 直接拼 HTML
                  会造成结构破坏（站名里出现 "<" 就会破坏 DOM）甚至 XSS。
     · num()/pct() 把 null/undefined/NaN/'' 统一显示为 "—"，
                  保证页面里永不出现 "NaN"、"undefined"、"Infinity" 这类脏值。
     · hms()/dur()/bytes() 三类量纲的统一格式化，避免各视图各写一套。

   【命名约定】
     本模块全部函数挂到 window.RSUtil 上（IIFE 闭包私有实现 + 白名单导出），
     外部不可访问内部辅助变量，保证不污染全局命名空间。
   ============================================================================ */
window.RSUtil = (function () {

  /* ------------------------------------------------------------------ 文本净化 */

  /**
   * HTML 转义。把可能被当成标签/属性的 5 个字符换成实体。
   * @param {*} s 任意值（null/undefined 视为空串，其余先 String() 再转义）
   * @returns {string} 可安全拼接进 innerHTML / 属性值的字符串
   *
   * 注意：单引号也转义成 &#39;，因为本项目的视图大量使用
   *       '<div title="' + esc(x) + '">' 与 onclick="fn('x')" 两种拼法。
   * 注意：本函数不处理反引号，视图里请勿用模板字符串承载未转义的用户数据。
   */
  function esc(s) {
    if (s === null || s === undefined) return '';
    return String(s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  /* ------------------------------------------------------------------ 数值格式化 */

  /**
   * 数值格式化：null/undefined/NaN/'' → "—"。
   * @param {*} v 待格式化值（数字或数字字符串）
   * @param {number} [digits] 小数位。
   *        省略时用「智能模式」：整数就直接输出整数；非整数保留 3 位后又按四舍五入还原，
   *        目的是让 12.000000001 这类浮点噪声显示成 12，而 3.14159 显示成 3.142。
   * @returns {string} 展示用字符串（永不返回 NaN/Infinity）
   */
  // 数值格式化：null/undefined/NaN/'' → "—"
  function num(v, digits) {
    if (v === null || v === undefined || v === '') return '—';
    var n = Number(v);
    if (!isFinite(n)) return '—';
    if (digits === undefined) {
      return (Math.abs(n - Math.round(n)) < 1e-9) ? String(Math.round(n))
        : String(Math.round(n * 1000) / 1000);
    }
    return n.toFixed(digits);
  }

  /**
   * 比率格式化：输入「已归一的比率」（0.42 表示 42%），输出带 % 的字符串。
   * 注意：引擎侧的 ratio 字段多为 0~1 小数，视图不要先 ×100 再调用本函数。
   * @param {*} v 比率值
   * @param {number} [digits=1] 百分数保留的小数位
   * @returns {string} 形如 "42.0%"；无效值返回 "—"
   */
  function pct(v, digits) {
    if (v === null || v === undefined || v === '') return '—';
    var n = Number(v);
    if (!isFinite(n)) return '—';
    return (n * 100).toFixed(digits === undefined ? 1 : digits) + '%';
  }

  /* ------------------------------------------------------------------ 量纲格式化 */

  /**
   * 仿真秒 → "HH:MM:SS"。仿真时间轴的所有刻度/游标标注都用它。
   * @param {*} sec 仿真秒（可为小数，内部四舍五入到整秒）
   * @returns {string} 形如 "01:23:45"；无效值返回 "—"
   */
  // 秒 → HH:MM:SS
  function hms(sec) {
    if (sec === null || sec === undefined || sec === '') return '—';
    var n = Number(sec);
    if (!isFinite(n)) return '—';
    n = Math.round(n);
    var h = Math.floor(n / 3600), m = Math.floor((n % 3600) / 60), s = n % 60;
    // 补零小工具：只在闭包内可见，减少重复的三元表达式
    function p(x) { return (x < 10 ? '0' : '') + x; }
    return p(h) + ':' + p(m) + ':' + p(s);
  }

  /**
   * 仿真秒 → 紧凑时长文案（KPI 卡片用，比 HH:MM:SS 更省横向空间）。
   * 分档：<60s 用 "12.3 s"；<3600s 用 "3 m 20 s"；否则 "1 h 23 m"。
   * @param {*} sec 仿真秒
   * @returns {string} 展示用时长；无效值返回 "—"
   */
  // 秒 → "1h23m" 紧凑格式（KPI 用）
  function dur(sec) {
    if (sec === null || sec === undefined || sec === '') return '—';
    var n = Number(sec);
    if (!isFinite(n)) return '—';
    if (n < 60) return (Math.round(n * 10) / 10) + ' s';
    if (n < 3600) return Math.floor(n / 60) + ' m ' + Math.round(n % 60) + ' s';
    return Math.floor(n / 3600) + ' h ' + Math.floor((n % 3600) / 60) + ' m';
  }

  /**
   * 字节数 → "12.3 KB" / "1.05 MB"。用于「引擎与数据集」视图展示导出文件体积。
   * @param {*} b 字节数
   * @returns {string} 展示用体积；非法值返回 "—"
   */
  function bytes(b) {
    // 注意这里用 !b && b !== 0 而不是 !b：0 字节是合法值，要显示成 "0 B"
    if (!b && b !== 0) return '—';
    if (b < 1024) return b + ' B';
    if (b < 1048576) return (b / 1024).toFixed(1) + ' KB';
    return (b / 1048576).toFixed(2) + ' MB';
  }

  /* ------------------------------------------------------------------ 运算与调度 */

  /**
   * 把 v 夹到 [lo, hi] 区间内。热力着色、比例尺、面板尺寸多处复用。
   * @param {number} v 原值
   * @param {number} lo 下界
   * @param {number} hi 上界
   * @returns {number} 夹紧后的值（不修改入参）
   */
  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

  /**
   * 节流：ms 内最多执行一次，且「尾部会补一次」。
   * 行为细节：首次调用立即执行；随后的调用如果在窗口内，只记录参数，
   *           等窗口结束再执行一次（因此不会丢掉最后一次参数）。
   * 不能用于「必须每次都不丢」的场景（那种场景用 debounce 或直接调用）。
   * @param {Function} fn 目标函数
   * @param {number} ms 节流窗口（毫秒）
   * @returns {Function} 包装后的函数，透传 this 与参数
   */
  function throttle(fn, ms) {
    var last = 0, timer = null, lastArgs = null;
    return function () {
      var now = Date.now(), self = this;
      lastArgs = arguments;
      if (now - last >= ms) { last = now; fn.apply(self, lastArgs); }
      else if (!timer) {
        // 尾部补执行：只在窗口末执行一次，期间的新参数会覆盖 lastArgs
        timer = setTimeout(function () { timer = null; last = Date.now(); fn.apply(self, lastArgs); }, ms - (now - last));
      }
    };
  }

  /**
   * 防抖：停止触发 ms 后才执行一次。
   * 本项目中大量用于 window.resize（RSLayout 重排、TableFit 重新测量），
   * 避免拖动窗口时每帧都做 DOM 测量。
   * @param {Function} fn 目标函数
   * @param {number} ms 静默期（毫秒）
   * @returns {Function} 包装后的函数
   */
  function debounce(fn, ms) {
    var t = null;
    return function () {
      var self = this, a = arguments;
      clearTimeout(t);
      t = setTimeout(function () { fn.apply(self, a); }, ms);
    };
  }

  /**
   * 线性比例尺工厂（不依赖 D3）：返回把 [d0,d1] 映射到 [r0,r1] 的函数。
   * 本项目所有 SVG 图表的 X/Y 轴都由它生成（见 chart.js）。
   * @param {number} d0 数据域起点
   * @param {number} d1 数据域终点
   * @param {number} r0 值域起点（像素）
   * @param {number} r1 值域终点（像素）
   * @returns {function(number): number} 映射函数
   * 细节：当天数域跨度为 0 时按 1 处理，避免除零产生 Infinity 坐标。
   */
  // 线性比例尺（不依赖 D3）
  function lin(d0, d1, r0, r1) {
    var dd = (d1 - d0) || 1;
    return function (v) { return r0 + (v - d0) * (r1 - r0) / dd; };
  }

  /**
   * 热力着色：t=0 → 白，t=1 → 指定深色，中间线性插值。
   * @param {number} t 归一化强度（内部 clamp 到 0~1）
   * @param {number[]} [rgb=[10,36,106]] 深色端 RGB 分量
   * @returns {string} "rgb(r,g,b)"，可直接写进 style 属性
   */
  // 颜色插值：0→#fff, 1→指定深色（热力表用）
  function heat(t, rgb) {
    t = clamp(t, 0, 1);
    var c = rgb || [10, 36, 106];
    var r = Math.round(255 + (c[0] - 255) * t);
    var g = Math.round(255 + (c[1] - 255) * t);
    var b = Math.round(255 + (c[2] - 255) * t);
    return 'rgb(' + r + ',' + g + ',' + b + ')';
  }

  /* ------------------------------------------------------------------ DOM 小工具 */

  /**
   * 极简元素工厂：createElement + className + innerHTML 三合一。
   * @param {string} tag 标签名，如 'div'
   * @param {string} [cls] class 名（可为空）
   * @param {string} [html] 内层 HTML。调用方必须自己保证已用 esc() 净化外部数据。
   * @returns {HTMLElement} 新建但尚未插入文档的元素
   */
  function el(tag, cls, html) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html !== undefined) e.innerHTML = html;
    return e;
  }

  /**
   * querySelector 简写。
   * @param {string} sel CSS 选择器
   * @param {Element|Document} [root=document] 限定查找根
   * @returns {Element|null}
   */
  function $(sel, root) { return (root || document).querySelector(sel); }

  /**
   * querySelectorAll 简写，且返回真正的数组（可用 forEach/map 等数组方法）。
   * @param {string} sel CSS 选择器
   * @param {Element|Document} [root=document] 限定查找根
   * @returns {Element[]}
   */
  function $$(sel, root) { return Array.prototype.slice.call((root || document).querySelectorAll(sel)); }

  /* ------------------------------------------------------------------ 导出能力 */

  /**
   * 纯前端下载：Blob + 临时 <a download> 触发浏览器保存。
   * 用于「导出 dataset.json / 看板 PNG 之外的 CSV」等不需要服务端的导出。
   * @param {string} filename 建议带扩展名
   * @param {string} text 文件内容
   * @param {string} [mime='text/plain;charset=utf-8'] MIME 类型
   * @returns {void}
   * 副作用：向 body 临时插入一个隐藏 <a>，点击后立即移除并释放 ObjectURL
   *         （用 setTimeout 0 是为了让浏览器先完成下载请求的发起）。
   */
  // 下载文本（纯前端 Blob）
  function download(filename, text, mime) {
    var blob = new Blob([text], { type: mime || 'text/plain;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click();
    setTimeout(function () { document.body.removeChild(a); URL.revokeObjectURL(url); }, 0);
  }

  /**
   * 二维数组 → CSV 文本。
   * @param {string[]} headers 表头
   * @param {Array<Array<*>>} rows 数据行
   * @returns {string} 以 BOM + CRLF 结尾换行的 CSV
   *
   * 两个兼容性细节：
   *   1. 前置 \ufeff（UTF-8 BOM）——否则 Excel 打开中文会乱码；
   *   2. 换行用 \r\n ——Excel/记事本对 LF-only 的兼容性较差；
   *   3. 单元格内出现 , " 换行时用双引号包裹，且内部 " 翻倍（RFC 4180）。
   */
  function toCSV(headers, rows) {
    function cell(v) {
      if (v === null || v === undefined) return '';
      var s = String(v);
      return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }
    var out = [headers.map(cell).join(',')];
    for (var i = 0; i < rows.length; i++) out.push(rows[i].map(cell).join(','));
    return '\ufeff' + out.join('\r\n');
  }

  /* ------------------------------------------------------------------ 白名单导出 */
  return {
    esc: esc, num: num, pct: pct, hms: hms, dur: dur, bytes: bytes,
    clamp: clamp, throttle: throttle, debounce: debounce, lin: lin, heat: heat,
    el: el, $: $, $$: $$, download: download, toCSV: toCSV
  };
})();
