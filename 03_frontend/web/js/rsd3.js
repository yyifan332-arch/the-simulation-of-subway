/* ============================================================================
   rsd3.js —— d3 适配层（D3 Adapter，唯一允许触碰 d3 的模块）
   ----------------------------------------------------------------------------
   【文件定位】
     夹在 vendor/d3.v7.min.js 与 chart.js / 16 个 view*.js 之间的一层薄封装：
       vendor/d3.v7.min.js  →  rsd3.js（window.RSD3）  →  chart.js（window.RSChart）
                                                        →  view*.js
     上层**只认 RSD3**，不直接使用 window.d3。这样做的唯一目的是：让"d3 没加载成功"
     这条故障路径只有一处需要处理 —— 就在本文件里。

   【为什么需要适配层（而不是到处写 d3）
     1) 本项目是**完全离线、零构建、无 CDN** 的单页应用：d3 是本地 vendor 副本，
        仍有可能因为文件缺失/被策略拦截/被缓存污染而加载失败。若各视图直接调 d3，
        失败时第一个 assert 就会抛 TypeError，16 个视图全部白屏。
     2) 各视图只用到 d3 的很小一个子集（比例尺 / 折线生成器 / 颜色插值 / 坐标轴 /
        SVG 节点构造）。把子集收口在这里，升级 d3 大版本时只需要改这一个文件。

   【降级策略（关键）】
     · window.d3 存在且关键 API 齐全 → available=true，本模块的函数**直接转发**给 d3。
     · window.d3 缺失/残缺 → available=false，且 window.RSD3 仍然导出**一整套等价实现**
       （miniLinear / miniBand / miniLine / miniInterpolateRgb / miniExtent /
        miniAxis + MiniSel 选择集），语义与上面这批 d3 API 对齐：
          · scaleLinear / scaleBand 的映射公式与 d3 一致（分段线性、band 均分）；
          · line() 的 .defined() 断点语义与 d3 一致（断点后重新用 M 起笔）；
          · interpolateRgb 与 d3 一样在 sRGB 上做线性插值，输出同样格式的 "rgb(r, g, b)"；
          · 选择集只实现本项目用到的方法（append/attr/style/text/classed/selectAll/
            data/join/remove/each/call/node/nodes/datum），支持 d3 v7 的 data().join() 数据绑定。
       因此**上层代码不需要写 if (RSD3.available) 分支**，也不会因为少了 d3 白屏。
     · 降级只影响"实现方式"，不改变任何对外契约：同一个 opts 进去，出来的还是同一种
       HTML/SVG 片段（chart.js 的公开 API 与 16 个视图的调用点一行都不用改）。

   【对外契约】
     available               布尔：d3 是否可用（仅用于自检/探针展示，业务代码不需要判断）
     d3                      d3 命名空间引用（降级时为 null；上层不建议直接使用）
     FONT_SIZE               轴与图注的基础字号（12，与 css/railsys.css:40 的 body 字号一致）
     scaleLinear(dom, rng)   线性比例尺，返回可调用的标尺函数（带 .domain/.range/.ticks/.invert/.copy）
     scaleBand(dom, rng, p)  离散比例尺，返回带 .bandwidth()/.step() 的标尺函数
     line()                  折线/阶梯线生成器（.x/.y/.defined 与 d3.line() 同形）
     interpolateRgb(a, b)    两色之间的 sRGB 插值器：t → "rgb(r, g, b)"
     extent(arr, acc)        [最小值, 最大值]（忽略 null/undefined/NaN，与 d3.extent 同口径）
     axisBottom(scale, o)    横轴渲染器，返回 function(selection)；按本项目 12px 桌面风格配置
     axisLeft(scale, o)      纵轴渲染器，同上
     svgRoot(w, h, cls)      创建带 viewBox 与 class 的 <svg> 根，返回选择集（SVG 命名空间）
     serialize(sel)          选择集 → 字符串（补 xmlns，供视图用 innerHTML 插入）
     selectAll/select        直接转发给 d3（降级时走 MiniSel）

   【依赖】
     window.d3（可选）、浏览器原生 DOM API。不依赖 RSUtil（避免 util 与 rsd3 相互引用）。
   ============================================================================ */
window.RSD3 = (function () {

  /* ------------------------------------------------------------ 常量与探测 */

  var SVGNS = 'http://www.w3.org/2000/svg';
  var XHTMLNS = 'http://www.w3.org/1999/xhtml';

  // 需要建在 SVG 命名空间下的标签（降级实现自己建节点时用来自动判命名空间）
  var SVG_TAGS = {
    svg: 1, g: 1, rect: 1, circle: 1, ellipse: 1, line: 1, polyline: 1, polygon: 1,
    path: 1, text: 1, tspan: 1, title: 1, defs: 1, clipPath: 1, mask: 1,
    linearGradient: 1, radialGradient: 1, stop: 1, marker: 1, use: 1, image: 1
  };

  /* 本项目桌面 UI 的基础字号：body { font-size: 12px }（css/railsys.css:40）。
     轴的刻度文字统一用它，避免 d3 默认的 10px/sans-serif 与界面其它文字不一致。 */
  var FONT_SIZE = 12;
  var TEXT_COLOR = '#555';          // 轴刻度文字颜色（与 chart.js 原有取值一致）
  var GRID_COLOR = '#e6e3da';       // 网格线颜色
  var AXIS_COLOR = '#aca899';       // 轴线/边框颜色

  // 关键 API 齐备才认为"可用"。只探测本项目真正会调用的那批，缺任何一个就整体降级，
  // 避免出现"一半 d3 一半兜底"的混合状态（那才是最难查的故障形态）。
  var d3 = null;
  try {
    var cand = window.d3;
    if (cand && typeof cand.select === 'function' && typeof cand.scaleLinear === 'function' &&
        typeof cand.scaleBand === 'function' && typeof cand.line === 'function' &&
        typeof cand.interpolateRgb === 'function' && typeof cand.extent === 'function' &&
        typeof cand.axisBottom === 'function' && typeof cand.axisLeft === 'function') {
      d3 = cand;
    }
  } catch (e) { d3 = null; }
  var available = !!d3;

  /* 在控制台留下一条**可观测**的降级痕迹：d3 缺失属于"能力降级"，不是错误，
     所以用 warn 而不是 error —— 本项目的端到端验证要求控制台 error 数为 0。 */
  if (!available) {
    try {
      console.warn('[RSD3] 未检测到本地 d3（vendor/d3.v7.min.js），已切换到等价的手写兜底实现：' +
                   '图表仍可正常绘制，但不会使用 d3 的比例尺/生成器。');
    } catch (e2) { }
  }

  /* ------------------------------------------------------------ 数值小工具 */

  /* 坐标保留 1 位小数：与改造前手写实现（toFixed(1)）的视觉与体积保持一致，
     避免序列化出的 path 里出现 15 位浮点噪声。 */
  function r1(v) { return Math.round(v * 10) / 10; }

  /* ------------------------------------------------------------ 选择集降级实现
     MiniSel 只覆盖本项目用到的那部分 d3-selection 语义。它不是 d3 的完整替代，
     但足以让 chart.js 与三个绘图视图在"没有 d3"时画出完全一样的结构。
     约定：selectAll() 的父节点取当前选择集的第一个节点（本项目的用法都是
           "在某个 <g> 上 selectAll 一批子元素"，不需要 d3 那种多父节点分组）。 */
  function nsFor(name, parent) {
    if (parent && parent.namespaceURI === SVGNS) return SVGNS;
    return SVG_TAGS[name] ? SVGNS : XHTMLNS;
  }

  function MiniSel(nodes, parent, data) {
    this._nodes = nodes || [];
    this._parent = parent || null;
    this._data = data || null;
    this._slots = null;        // data() 之后：与 _data 等长的"命中节点"数组（空洞 = 需要 enter）
    this._exits = [];          // data() 之后：旧节点里没被任何新数据认领的（交给 exit 处理）
  }

  MiniSel.prototype.nodes = function () { return this._nodes.slice(); };
  MiniSel.prototype.node = function () { return this._nodes[0] || null; };
  MiniSel.prototype.size = function () { return this._nodes.length; };

  MiniSel.prototype.each = function (fn) {
    for (var i = 0; i < this._nodes.length; i++) fn.call(this._nodes[i], this._nodes[i].__data__, i);
    return this;
  };

  /* call(fn, ...args)：与 d3 的 selection.call 语义完全一致 ——
     调用 fn(selection, ...args)（选择集作为**第一个实参**传进去，而不是当 this），
     因为本项目的坐标轴渲染器就是写成 function(sel) 的。 */
  MiniSel.prototype.call = function (fn) {
    var args = Array.prototype.slice.call(arguments, 1);
    fn.apply(null, [this].concat(args));
    return this;
  };

  MiniSel.prototype.attr = function (name, value) {
    if (name && typeof name === 'object') {
      for (var k in name) if (Object.prototype.hasOwnProperty.call(name, k)) this.attr(k, name[k]);
      return this;
    }
    for (var i = 0; i < this._nodes.length; i++) {
      var n = this._nodes[i];
      var v = (typeof value === 'function') ? value.call(n, n.__data__, i) : value;
      /* 与 d3 一致：null 表示"移除该属性"，而不是写成字符串 "null" */
      if (v === null || v === undefined) n.removeAttribute(name);
      else n.setAttribute(name, String(v));
    }
    return this;
  };

  MiniSel.prototype.style = function (name, value) {
    for (var i = 0; i < this._nodes.length; i++) {
      var n = this._nodes[i];
      var v = (typeof value === 'function') ? value.call(n, n.__data__, i) : value;
      if (v === null || v === undefined) { if (n.style.removeProperty) n.style.removeProperty(name); }
      else n.style.setProperty(name, String(v));
    }
    return this;
  };

  /* text()：直接写 textContent —— 天然免疫 HTML 注入（等价于 esc() 的效果，
     且不会像 esc() 那样把 "&" 双重编码成字面量 "&amp;"）。 */
  MiniSel.prototype.text = function (value) {
    for (var i = 0; i < this._nodes.length; i++) {
      var n = this._nodes[i];
      var v = (typeof value === 'function') ? value.call(n, n.__data__, i) : value;
      n.textContent = (v === null || v === undefined) ? '' : String(v);
    }
    return this;
  };

  MiniSel.prototype.classed = function (name, on) {
    for (var i = 0; i < this._nodes.length; i++) {
      var n = this._nodes[i];
      if (on) n.classList.add(name); else n.classList.remove(name);
    }
    return this;
  };

  MiniSel.prototype.datum = function (d) {
    this._data = [d];
    for (var i = 0; i < this._nodes.length; i++) this._nodes[i].__data__ = d;
    return this;
  };

  MiniSel.prototype.append = function (name) {
    var out = [];
    for (var i = 0; i < this._nodes.length; i++) {
      var p = this._nodes[i];
      var e = document.createElementNS(nsFor(name, p), name);
      // d3 的子节点会继承父节点的 datum（本项目靠它把"组的数据"带到子元素上）
      if (p.__data__ !== undefined) e.__data__ = p.__data__;
      p.appendChild(e);
      out.push(e);
    }
    return new MiniSel(out, out.length ? out[0].parentNode : null);
  };

  MiniSel.prototype.selectAll = function (selector) {
    var out = [];
    for (var i = 0; i < this._nodes.length; i++) {
      var list = this._nodes[i].querySelectorAll(selector);
      for (var j = 0; j < list.length; j++) out.push(list[j]);
    }
    return new MiniSel(out, this._nodes[0] || null);
  };

  MiniSel.prototype.select = function (selector) {
    var out = [];
    for (var i = 0; i < this._nodes.length; i++) {
      var e = this._nodes[i].querySelector(selector);
      if (e) out.push(e);
    }
    return new MiniSel(out, out.length ? out[0].parentNode : null);
  };

  MiniSel.prototype.remove = function () {
    for (var i = 0; i < this._nodes.length; i++) {
      var n = this._nodes[i];
      if (n.parentNode) n.parentNode.removeChild(n);
    }
    return this;
  };

  /* data(values, key)：只做"绑定"，不建节点（与 d3 v7 一致，建节点由 join 负责）。
     命中规则：给了 key 就按 key 复用旧节点（进入/更新/退出的经典三态）；没给 key 就按下标复用。 */
  MiniSel.prototype.data = function (values, key) {
    values = values || [];
    var parent = this._parent || (this._nodes[0] && this._nodes[0].parentNode) || null;
    var old = this._nodes.slice();
    var slots = new Array(values.length);
    if (typeof key === 'function') {
      var map = {};
      for (var i = 0; i < old.length; i++) {
        var k = String(key(old[i].__data__, i));
        if (!Object.prototype.hasOwnProperty.call(map, k)) map[k] = old[i];
      }
      for (var j = 0; j < values.length; j++) {
        var k2 = String(key(values[j], j));
        if (Object.prototype.hasOwnProperty.call(map, k2)) slots[j] = map[k2];
      }
    } else {
      for (var m = 0; m < values.length && m < old.length; m++) slots[m] = old[m];
    }
    var exits = [];
    for (var o = 0; o < old.length; o++) if (slots.indexOf(old[o]) < 0) exits.push(old[o]);
    var s = new MiniSel([], parent, values);
    s._slots = slots;
    s._exits = exits;
    return s;
  };

  /* join(enter[, update][, exit])：d3 v7 的数据绑定入口。
     enter 可以是标签名（join('circle')）或 function(enterSel)（join(function(e){e.append('circle')})）。
     与 d3 一样，enter/update/exit 回调的返回值被忽略，最终返回"更新后的合并选择集"，
     后续 .attr()/.text() 会作用在全部节点上。 */
  MiniSel.prototype.join = function (enter, update, exit) {
    var parent = this._parent;
    var values = this._data || [];
    var slots = this._slots || [];
    var self = this;

    function mk(name) {
      var e = document.createElementNS(nsFor(name, parent), name);
      if (parent) parent.appendChild(e);
      return e;
    }

    var missing = [];
    for (var i = 0; i < values.length; i++) if (!slots[i]) missing.push(i);

    if (missing.length && typeof enter === 'function') {
      // 交给调用方建节点：enterSel.append() 会就近把新节点登记回 slots，保证下标对齐
      var enterSel = new MiniSel([], parent, values);
      enterSel.append = function (name) {
        var out = [];
        for (var q = 0; q < missing.length; q++) {
          var idx = missing[q];
          var n = mk(name);
          n.__data__ = values[idx];
          slots[idx] = n;
          out.push(n);
        }
        return new MiniSel(out, parent);
      };
      enter(enterSel);
    } else if (missing.length) {
      for (var m = 0; m < missing.length; m++) {
        var node = mk(String(enter));
        node.__data__ = values[missing[m]];
        slots[missing[m]] = node;
      }
    }

    var out = [];
    for (var j = 0; j < values.length; j++) {
      var n2 = slots[j];
      if (n2) { n2.__data__ = values[j]; out.push(n2); }
    }
    if (typeof update === 'function') update(new MiniSel(out, parent, values));
    if (typeof exit === 'function' && self._exits.length) {
      exit(new MiniSel(self._exits.slice(), parent, self._exits.map(function (x) { return x.__data__; })));
    }
    var merged = new MiniSel(out, parent, values);
    merged._slots = out;
    return merged;
  };

  MiniSel.prototype.filter = function (fn) {
    var out = [];
    for (var i = 0; i < this._nodes.length; i++) if (fn.call(this._nodes[i], this._nodes[i].__data__, i)) out.push(this._nodes[i]);
    return new MiniSel(out, this._parent);
  };

  /* ------------------------------------------------------------ 比例尺 */

  /* 兜底线性比例尺：映射公式与 d3.scaleLinear 相同，且与 chart.js 改造前的
     RSUtil.lin 完全等价（定义域跨度为 0 时按 1 处理，避免除零产生 Infinity/NaN 坐标）。 */
  function miniLinear(dom, rng) {
    var d = dom.slice(), r = rng.slice();
    function s(v) {
      var dd = (d[1] - d[0]) || 1;
      return r[0] + (v - d[0]) * (r[1] - r[0]) / dd;
    }
    s.domain = function (v) { if (!arguments.length) return d.slice(); d = v.slice(); return s; };
    s.range = function (v) { if (!arguments.length) return r.slice(); return (r = v.slice(), s); };
    s.invert = function (y) { var dd = (r[1] - r[0]) || 1; return d[0] + (y - r[0]) * (d[1] - d[0]) / dd; };
    /* ticks()：按 d3 的"1/2/5×10^k"步长挑刻度，供 axisBottom/axisLeft 使用 */
    s.ticks = function (count) {
      count = count || 6;
      var lo = Math.min(d[0], d[1]), hi = Math.max(d[0], d[1]);
      if (!isFinite(lo) || !isFinite(hi) || hi === lo) return [lo];
      var step0 = (hi - lo) / count;
      var mag = Math.pow(10, Math.floor(Math.log(step0) / Math.LN10));
      var norm = step0 / mag;
      var step = (norm >= 5 ? 10 : norm >= 2 ? 5 : norm >= 1 ? 2 : 1) * mag;
      var out = [];
      for (var v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(Math.round(v / step) * step);
      return out;
    };
    s.copy = function () { return miniLinear(d, r); };
    return s;
  }

  /* 兜底离散比例尺：与 d3.scaleBand 相同的"均分 + paddingInner"口径 */
  function miniBand(dom, rng, padding) {
    var d = dom.slice(), r = rng.slice(), pad = (padding === undefined ? 0.1 : padding);
    function index(v) { for (var i = 0; i < d.length; i++) if (String(d[i]) === String(v)) return i; return -1; }
    function step() { return d.length ? (r[1] - r[0]) / d.length : 0; }
    function bw() { return step() * (1 - pad); }
    function s(v) { var i = index(v); return i < 0 ? undefined : r[0] + step() * i + step() * pad / 2; }
    s.domain = function (v) { if (!arguments.length) return d.slice(); d = v.slice(); return s; };
    s.range = function (v) { if (!arguments.length) return r.slice(); r = v.slice(); return s; };
    s.bandwidth = bw;
    s.step = step;
    s.paddingInner = function (v) { if (!arguments.length) return pad; pad = v; return s; };
    s.copy = function () { return miniBand(d, r, pad); };
    return s;
  }

  function scaleLinear(domain, range) {
    var dom = (domain && domain.length) ? domain.slice() : [0, 1];
    var rng = (range && range.length) ? range.slice() : [0, 1];
    if (available) return d3.scaleLinear().domain(dom).range(rng);
    return miniLinear(dom, rng);
  }

  function scaleBand(domain, range, padding) {
    var dom = (domain && domain.length) ? domain.slice() : [];
    var rng = (range && range.length) ? range.slice() : [0, 1];
    if (available) {
      var s = d3.scaleBand().domain(dom).range(rng);
      if (padding !== undefined) s.paddingInner(padding);
      return s;
    }
    return miniBand(dom, rng, padding);
  }

  /* 分位比例尺：把连续值映射到 n 个等宽离散区间（拥挤度离散着色的备选方案，
     本版拥挤度叠加用的是 scaleLinear + interpolateRgb 的连续口径，这里保留给后续视图）。 */
  function scaleQuantize(domain, range) {
    if (available) return d3.scaleQuantize().domain(domain || [0, 1]).range(range || [0, 1]);
    var dom = (domain || [0, 1]).slice(), rng = (range || [0, 1]).slice();
    function s(v) {
      var dd = (dom[1] - dom[0]) || 1;
      var t = (v - dom[0]) / dd;
      t = t < 0 ? 0 : (t > 1 ? 1 : t);
      var i = Math.min(rng.length - 1, Math.floor(t * rng.length));
      return rng[i];
    }
    s.invertExtent = function (c) {
      var i = rng.indexOf(c); if (i < 0) return [NaN, NaN];
      var step = ((dom[1] - dom[0]) || 1) / rng.length;
      return [dom[0] + i * step, dom[0] + (i + 1) * step];
    };
    return s;
  }

  /* ------------------------------------------------------------ 折线生成器 */

  /* 兜底折线生成器：.defined() 的语义与 d3.line() 完全一致 ——
     命中 undefined 的点会"断开"，并在下一个有效点重新用 M 起笔（而不是连一条跨缺口的直线）。 */
  function miniLine() {
    var x = function (d) { return d[0]; };
    var y = function (d) { return d[1]; };
    var def = function () { return true; };
    function gen(data) {
      if (!data || !data.length) return null;      // 与 d3.line() 一致：空数据返回 null
      var out = '', started = false;
      for (var i = 0; i < data.length; i++) {
        var d = data[i];
        if (!def(d, i, data)) { started = false; continue; }
        var px = x(d, i, data), py = y(d, i, data);
        if (px === null || py === null || !isFinite(px) || !isFinite(py)) { started = false; continue; }
        out += (started ? 'L' : 'M') + px + ',' + py;
        started = true;
      }
      return out;
    }
    gen.x = function (f) { if (!arguments.length) return x; x = f; return gen; };
    gen.y = function (f) { if (!arguments.length) return y; y = f; return gen; };
    gen.defined = function (f) { if (!arguments.length) return def; def = f; return gen; };
    // 本项目只用直线段；curve 调用被接受但不改变行为（保持与 d3.line() 的链式写法兼容）
    gen.curve = function () { return gen; };
    return gen;
  }

  function line() { return available ? d3.line() : miniLine(); }

  /* ------------------------------------------------------------ 颜色与统计 */

  // 解析 '#rgb' / '#rrggbb' / 'rgb(r,g,b)' / 'rgba(...)' → [r,g,b]
  function parseColor(c) {
    if (typeof c !== 'string') return [0, 0, 0];
    var s = c.trim();
    var m = /^#([0-9a-f]{3})$/i.exec(s);
    if (m) return [parseInt(m[1][0] + m[1][0], 16), parseInt(m[1][1] + m[1][1], 16), parseInt(m[1][2] + m[1][2], 16)];
    m = /^#([0-9a-f]{6})$/i.exec(s);
    if (m) return [parseInt(m[1].slice(0, 2), 16), parseInt(m[1].slice(2, 4), 16), parseInt(m[1].slice(4, 6), 16)];
    m = /^rgba?\(([^)]+)\)$/i.exec(s);
    if (m) {
      var p = m[1].split(',');
      return [Number(p[0]) || 0, Number(p[1]) || 0, Number(p[2]) || 0];
    }
    return [0, 0, 0];
  }

  /* 兜底颜色插值：在 sRGB 通道上线性插值，输出与 d3.interpolateRgb 相同的
     "rgb(r, g, b)" 文本（d3 也是这个格式，含空格）。 */
  function miniInterpolateRgb(a, b) {
    var ca = parseColor(a), cb = parseColor(b);
    return function (t) {
      t = t < 0 ? 0 : (t > 1 ? 1 : t);
      return 'rgb(' + Math.round(ca[0] + (cb[0] - ca[0]) * t) + ', ' +
                      Math.round(ca[1] + (cb[1] - ca[1]) * t) + ', ' +
                      Math.round(ca[2] + (cb[2] - ca[2]) * t) + ')';
    };
  }

  function interpolateRgb(a, b) { return available ? d3.interpolateRgb(a, b) : miniInterpolateRgb(a, b); }

  function extent(arr, acc) {
    if (available) return acc ? d3.extent(arr, acc) : d3.extent(arr);
    var lo, hi, i, v;
    for (i = 0; i < (arr || []).length; i++) {
      v = acc ? acc(arr[i], i) : arr[i];
      if (v === null || v === undefined || (typeof v === 'number' && isNaN(v))) continue;
      if (lo === undefined || v < lo) lo = v;
      if (hi === undefined || v > hi) hi = v;
    }
    return [lo, hi];
  }

  /* ------------------------------------------------------------ 坐标轴
     轻封装：用 d3 原生 axis 生成刻度，再把刻度的排版统一成本项目的桌面风格
     （12px、继承界面字体、灰字、浅色网格线）。
     返回 function(selection)，用法与 d3 一致：sel.call(RSD3.axisBottom(X, {...}))。
     可选项：
       tickValues  显式刻度值数组（给了就不再用 scale.ticks()）—— 本项目的时间轴需要
                   "对齐到整分钟"的刻度，必须显式给值才能保持原有口径；
       tickCount   未给 tickValues 时的刻度数量（默认 6）；
       tickFormat  v => 文本（会转成字符串，但**不做 HTML 转义**：轴文本走 textContent）；
       tickSize    刻度线长度，负值 = 向绘图区内画（网格线就是这么来的）；
       tickPadding 刻度文字与轴线的间距；
       fontSize    刻度文字字号（默认 FONT_SIZE = 12）；
       color       刻度文字颜色；gridColor 刻度线颜色；axisColor 轴线颜色。 */
  function axisCommon(orient, scale, o) {
    o = o || {};
    var fontSize = o.fontSize || FONT_SIZE;
    var color = o.color || TEXT_COLOR;
    var gridColor = o.gridColor || GRID_COLOR;
    var axisColor = o.axisColor || AXIS_COLOR;
    var size = (o.tickSize === undefined) ? 6 : o.tickSize;
    var pad = (o.tickPadding === undefined) ? 4 : o.tickPadding;
    var fmt = o.tickFormat || function (v) { return String(v); };
    return function (sel) {
      if (available) {
        var ax = (orient === 'bottom' ? d3.axisBottom(scale) : d3.axisLeft(scale))
          /* 只设 tickSizeInner、并把 tickSizeOuter 归零：d3 的 tickSize(n) 会同时把
             "两端的封口线"也设成 n，传负的网格线长度时会画出一个多余的方括号。 */
          .tickSizeInner(size).tickSizeOuter(0).tickPadding(pad)
          .tickFormat(function (v) { return fmt(v); });
        if (o.tickValues) ax.tickValues(o.tickValues);
        else ax.ticks(o.tickCount || 6);
        sel.call(ax);
        /* d3 的 axis 会给"刻度文字"写死 fill:currentColor / font-size:10，
           并把 font-family:sans-serif 设在**轴组本身**（由刻度文字继承）。
           currentColor 会把网格线画成界面文字色（深色）、sans-serif 又会脱离本项目的
           界面字体，所以这里统一覆盖：组上清掉 font-family 让页面字体自然继承，
           刻度文字改成显式字号/颜色，刻度线与轴线改成浅色网格风格。
           注意 text-anchor 是 d3 按方向设在组上的（bottom=middle / left=end），
           必须保留，不能一起清掉。 */
        sel.attr('font-family', null);
        sel.selectAll('.tick text').attr('font-size', fontSize).attr('fill', color);
        sel.selectAll('.tick line').attr('stroke', gridColor);
        sel.selectAll('path.domain').attr('stroke', axisColor).attr('fill', 'none');
      } else {
        /* 兜底实现：同一批刻度值、同样的字号与间距，只用手工节点（MiniSel 也支持）。
           坐标约定与 d3 的 axis 一致：轴线在组内 (0,0)，bottom 轴向下画刻度、
           left 轴向左画刻度（tickSize 为负时方向反转 —— 网格线就是这么来的）。 */
        var bottom = (orient === 'bottom');
        var vals = o.tickValues || (scale.ticks ? scale.ticks(o.tickCount || 6) : []);
        var domain = scale.domain ? scale.domain() : [0, 1];
        sel.append('path').attr('class', 'domain').attr('d',
          bottom ? ('M' + scale(domain[0]) + ',0H' + scale(domain[domain.length - 1]))
                 : ('M0,' + scale(domain[0]) + 'V' + scale(domain[domain.length - 1]))
        ).attr('stroke', axisColor).attr('fill', 'none');
        for (var i = 0; i < vals.length; i++) {
          (function (v) {
            var p = scale(v);
            var g = sel.append('g').attr('class', 'tick')
              .attr('transform', bottom ? ('translate(' + p + ',0)') : ('translate(0,' + p + ')'));
            g.append('line').attr(bottom ? 'y2' : 'x2', size).attr('stroke', gridColor);
            g.append('text')
              .attr('fill', color).attr('font-size', fontSize)
              .attr(bottom ? 'y' : 'x', bottom ? ((size > 0 ? size : 0) + pad) : (-pad))
              .attr('dy', bottom ? '0.71em' : '0.32em')
              .attr('text-anchor', bottom ? 'middle' : 'end')
              .text(String(fmt(v)));
          })(vals[i]);
        }
      }
      return sel;
    };
  }

  function axisBottom(scale, o) { return axisCommon('bottom', scale, o); }
  function axisLeft(scale, o) { return axisCommon('left', scale, o); }

  /* ------------------------------------------------------------ SVG 根与序列化 */

  /* 建 <svg> 根：带 width/height/viewBox 与 class（默认 chart-svg，与 css 的
     .chart-svg { display:block; width:100% } 配套 —— SVG 会随容器宽度等比缩放）。
     返回**选择集**而不是字符串：调用方随后用 append/attr 建节点，最后用 serialize() 转回字符串。 */
  function svgRoot(width, height, cls) {
    var w = width || 800, h = height || 220;
    var node = document.createElementNS(SVGNS, 'svg');
    var sel = available ? d3.select(node) : new MiniSel([node], node);
    return sel.attr('width', w).attr('height', h)
              .attr('viewBox', '0 0 ' + w + ' ' + h)
              .attr('class', cls || 'chart-svg');
  }

  /* 选择集 → 字符串。用 outerHTML 而不是 XMLSerializer 的原因：
     本项目拿到的字符串最终要经过 innerHTML 进 DOM（HTML 解析器），outerHTML 的
     输出与它同源、最不容易出现命名空间/自闭合标签的意外；只在开头补一条 xmlns
     声明（HTML 序列化不保证输出它，而 SVG 片段带上它更稳妥）。 */
  function serialize(sel) {
    var node = (sel && typeof sel.node === 'function') ? sel.node() : sel;
    if (!node) return '';
    var s = node.outerHTML || '';
    if (s.indexOf('xmlns=') < 0) s = s.replace('<svg', '<svg xmlns="' + SVGNS + '"');
    return s;
  }

  /* 直接对已有节点建选择集（转发 d3.select；降级时用 MiniSel） */
  function select(node) { return available ? d3.select(node) : new MiniSel([node], node); }

  function selectAll(selector, root) {
    if (available) return d3.selectAll(selector);
    return new MiniSel(Array.prototype.slice.call((root || document).querySelectorAll(selector)), root || null);
  }

  /* ------------------------------------------------------------ 白名单导出 */
  return {
    available: available,
    d3: d3,
    FONT_SIZE: FONT_SIZE,
    TEXT_COLOR: TEXT_COLOR,
    GRID_COLOR: GRID_COLOR,
    AXIS_COLOR: AXIS_COLOR,
    r1: r1,
    scaleLinear: scaleLinear,
    scaleBand: scaleBand,
    scaleQuantize: scaleQuantize,
    line: line,
    interpolateRgb: interpolateRgb,
    extent: extent,
    axisBottom: axisBottom,
    axisLeft: axisLeft,
    svgRoot: svgRoot,
    serialize: serialize,
    select: select,
    selectAll: selectAll
  };
})();
