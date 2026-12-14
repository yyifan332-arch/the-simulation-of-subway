/* ============================================================================
   layout.js —— 通用布局引擎：**每个窗口模块都能自主调整大小**
   ----------------------------------------------------------------------------
   【文件定位】
     界面骨架层。负责「窗格多大」这件事，不关心窗格里画什么：
       · 顶层三栏尺寸、底栏线网高度、左右栏显隐；
       · 任意容器内部的分割条（下文 B 机制）；
       · 尺寸持久化（localStorage）与尺寸变化广播（onResize 回调）。
     main.js 在启动时调用 RSLayout.init()，之后由 MutationObserver 自动跟踪视图重建。

   【两套机制】

   A) 顶层三栏（左 | 中 | 右）与底栏高度
      —— 由固定位置的 .gutter / #rs-gutter-net 拖动，尺寸以 px 存 localStorage。

   B) **通用「可调整面板组」**（本文件的核心）
      任何带 `data-rgroup` 的容器，其直接子元素都自动成为可独立调整大小的面板，
      面板之间由本文件注入 `.rsplit` 分隔条。声明式，视图只需加一个属性：

        <div class="pf-wrap" data-rgroup="platform" data-rdir="row"
             data-rmin="200" data-rdefault="70,30"> … </div>

     属性：
        data-rgroup   组名（持久化 key，全局唯一；填 auto = 按「所在 .mpane + 组内序号」自动生成）
        data-rdir     row=子面板横向排列（拖竖向分隔条）| col=纵向排列（默认 col）
        data-rmin     每个面板的最小像素（默认 64）；也可给 data-rmin="200,180"
        data-rdefault 初始权重（逗号分隔，默认各 1）；只在首次（无 localStorage）时使用
        data-rreset   双击/中键恢复默认时使用的权重（默认同 data-rdefault）
        data-rsize    col 方向下填 content = 用「内容高度」模式（见下），否则为权重模式

      模型一（默认，权重 / grow）：`flex: <w> 1 <最小px>` + `min-width/min-height`。
      因此容器被外部（拖外层 gutter / 改窗口大小）改尺寸时，面板按比例跟随，
      不会溢出——这是嵌套可调整面板能稳定工作的关键。拖动只影响相邻两个面板，总权重守恒。

      模型二（content，内容高度）：每段写死像素高度（flex: 0 0 Npx），初始值 = 内容自然高度，
      整个面板随内容变高、由 .mdi 统一滚动。适合「竖向堆叠的段落」，
      避免把 12 个段落挤成 12 个 46px 的小窗口。

      交互：拖动 / 双击复位 / 键盘（Tab 聚焦分隔条，←→↑↓ 调整，Home·End 到边界）
      持久化：写 localStorage['rs_layout_v1'].groups[组名]
   ============================================================================ */
window.RSLayout = (function () {
  // localStorage 键名。带版本后缀：改布局默认值/模型时直接换 key，避免读到旧结构。
  // _v2：第二代视觉（左栏与底栏线网默认收起，首屏让给主画布），换 key 让老会话重取默认值。
  // _v3：白色科技风成为默认主题。**必须换 key**：老会话里存着 themeDark:true，
  //      即使代码里改默认值也压不过它（表现为"改了还是黑的"，实测踩过）。
  //      换 key 等于让所有老会话回落到出厂默认；用户的宽高/面板比例会重置一次，可接受。
  var KEY = 'rs_layout_v3';

  // 顶层布局状态（不含各组权重，各组权重在 state.groups 里）
  var state = {
    left: 300, right: 300, net: 96,          // 左栏宽 / 右栏宽 / 线网栏高（px）
    // 默认只留右栏（引擎状态 + 读数 + 日志）；左栏与线网默认收起，需要时工具栏一键打开
    leftHidden: true, rightHidden: false, netHidden: true,
    // 左侧导航（sidenav）：collapsed=只显示图标；expanded=用户手动展开（覆盖窄屏自动收起）
    railCollapsed: false, railExpanded: true,
    // 主题：false=白色科技风（默认）；true=深色。由 main.js 的 applyTheme() 读写
    themeDark: false,
    // 主题默认值的迁移版本号（1 = 白色科技风为默认）。见 load() 里的一次性迁移
    themeVersion: 1,
    view: 'macro',                           // 当前视图键（由 main.js 写入，用于刷新后恢复）
    groups: {}          // 组名 -> 权重数组（或内容高度模式下的像素高度数组）
  };

  // 出厂默认值：双击分隔条 / 「恢复默认布局」都回到这里
  var DEFAULTS = { left: 300, right: 300, net: 96 };

  // 尺寸变化回调列表：视图借此重画图表（RSChart 需要明确的像素宽度）
  var resizeCbs = [];

  // 最近一次拖动结束的时刻。justResized() 用它做「刚拖完就别抢焦点/别弹提示」的判断。
  var dragEndAt = 0;

  // 运行时组表：组名 -> { el, dir, panels[], splits[], min[], mode, w, px, ... }
  // 注意与 state.groups（纯数据、持久化）区分：这里是含 DOM 引用的运行时对象。
  var groups = {};

  /* ------------------------------------------------------------ 持久化 */

  /**
   * 从 localStorage 读取布局状态（覆盖 state 的同名字段）。
   * @returns {void}
   * 容错策略：解析失败、字段缺失、非本版本字段一律忽略，保留内存中的默认值，
   *           因此「localStorage 被禁用 / 存了脏数据」不会导致布局崩掉。
   * 注意：只接收 state 已有的键（state.hasOwnProperty 白名单），防止旧版本残留字段污染状态。
   */
  function load() {
    try {
      var raw = localStorage.getItem(KEY);
      if (raw) {
        var o = JSON.parse(raw);
        for (var k in o) {
          if (!state.hasOwnProperty(k)) continue;
          // groups 是字典，需要逐组合并（而不是整个替换），这样新增的组也能保留旧值
          if (k === 'groups' && o[k] && typeof o[k] === 'object') {
            for (var g in o[k]) if (o[k].hasOwnProperty(g)) state.groups[g] = o[k][g];
          } else state[k] = o[k];
        }
        /* ---- 主题默认值迁移（一次性）----
           白色科技风成为默认主题之前，深色是默认，老会话的 localStorage 里带着
           themeDark:true。用户升级后打开仍是黑的，会被误认为"没生效"。
           用 themeVersion 做一次性迁移：老数据（没有版本号）一律回落到白色科技风，
           之后用户在顶栏的切换才会被尊重（迁移只发生一次，不会每次都覆盖用户选择）。 */
        if (Number(o.themeVersion) !== 1) {
          state.themeDark = false;
          state.themeVersion = 1;
          try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e2) { }
        }
      }
    } catch (e) { /* localStorage 不可用则用默认值 */ }
  }

  /**
   * 把当前 state 写回 localStorage。
   * @returns {void}
   * 隐私模式/配额满时 setItem 会抛异常，这里静默吞掉——布局尺寸丢失不影响功能。
   */
  function save() {
    try { localStorage.setItem(KEY, JSON.stringify(state)); } catch (e) { }
  }

  /** 读一个顶层状态字段（'left' | 'right' | 'net' | 'view' …） */
  function get(k) { return state[k]; }

  /** 写一个顶层状态字段并立即持久化（注意：只写内存不重排，需要重排请再调 apply()） */
  function set(k, v) { state[k] = v; save(); }

  /**
   * 注册「尺寸变化」回调。视图在 onConfig 阶段注册，之后面板尺寸变动时会被通知。
   * @param {Function} cb 无参回调；抛异常会被吞掉，不影响其它回调
   */
  function onResize(cb) { resizeCbs.push(cb); }

  /**
   * 是否处于「刚拖动/刚调整完」的窗口期（250ms 内）。
   * @returns {boolean} true 表示刚刚发生过用户拖动
   * 用途：拖动过程中不要弹 toast / 不要抢焦点，否则会打断拖动。
   */
  function justResized() { return Date.now() - dragEndAt < 250; }

  /** 广播尺寸变化（逐个调用回调，单个回调异常不影响其余） */
  function fireResize() {
    for (var i = 0; i < resizeCbs.length; i++) { try { resizeCbs[i](); } catch (e) { } }
  }

  /* ------------------------------------------------------------------ */
  /*  A. 顶层布局                                                        */
  /* ------------------------------------------------------------------ */

  /**
   * 把 state 里的尺寸/显隐应用到顶层 DOM（三栏宽度、线网栏高度、复选框状态）。
   * @returns {void}
   * 关键约束：
   *   · 左右栏宽度上限 = (窗口宽 - 420) / 2 —— 420px 是中央 MDI 必须保留的最小可用宽度；
   *   · 线网栏高度上限 = 窗口高 - 260 —— 260px 是标题栏+工具栏+状态栏等固定区域；
   *   · 所有尺寸都过一次 clamp，因此「在小窗口下保存的尺寸，换到更小窗口打开」也不会挤爆。
   * 末尾调用 fireResize()：CSS 已按比例处理面板跟随，但图表需要显式重画。
   */
  function apply() {
    var left = document.getElementById('rs-left');
    var right = document.getElementById('rs-right');
    var gl = document.getElementById('rs-gutter-left');
    var gr = document.getElementById('rs-gutter-right');
    var net = document.getElementById('rs-netbar');
    var gnet = document.getElementById('rs-gutter-net');
    var ctr = document.getElementById('rs-center');
    // 骨架节点缺失（例如单测只加载部分 DOM）时直接返回，不报错
    if (!left || !right || !net) return;

    var w = window.innerWidth || 1200;
    var h = window.innerHeight || 800;
    var maxSide = Math.max(150, Math.floor((w - 420) / 2));       // 中央至少留 420px
    var lw = RSUtil.clamp(state.left, 150, maxSide);
    var rw = RSUtil.clamp(state.right, 150, maxSide);
    var nh = RSUtil.clamp(state.net, 40, Math.max(60, h - 260));

    left.style.width = lw + 'px';
    right.style.width = rw + 'px';
    net.style.height = nh + 'px';
    // 用 class 控制显隐（CSS 里 .hidden{display:none}），而不是直接改 display，便于 CSS 统一处理
    left.classList.toggle('hidden', !!state.leftHidden);
    right.classList.toggle('hidden', !!state.rightHidden);
    net.classList.toggle('hidden', !!state.netHidden);
    // 分隔条跟随面板显隐：左栏或右栏任一隐藏时，左侧 gutter 就没有意义了
    if (gl) gl.classList.toggle('hidden', !!state.leftHidden || !!state.rightHidden);
    if (gr) gr.classList.toggle('hidden', !!state.rightHidden);
    if (gnet) gnet.classList.toggle('hidden', !!state.netHidden);
    if (ctr) ctr.classList.toggle('hidden', false);               // 中央区永不隐藏

    // 工具栏上的三个复选框要反映真实状态（反向：勾选 = 未隐藏）
    var chkL = document.getElementById('rs-chk-left');
    var chkR = document.getElementById('rs-chk-right');
    var chkN = document.getElementById('rs-chk-net');
    if (chkL) chkL.checked = !state.leftHidden;
    if (chkR) chkR.checked = !state.rightHidden;
    if (chkN) chkN.checked = !state.netHidden;

    // 左侧导航的展开/收起（第二代新增）。.expanded 用来覆盖"窄屏自动收起"的媒体查询：
    // 只有用户主动点开时才加，避免窄屏下永远展开把中栏挤没。
    var nav = document.getElementById('rs-nav');
    if (nav) {
      nav.classList.toggle('collapsed', !!state.railCollapsed);
      nav.classList.toggle('expanded', !!state.railExpanded && !state.railCollapsed);
    }

    // 容器尺寸变化后，各组按权重自动跟随；这里只需重算一次（CSS 已处理比例）
    fireResize();
  }

  /**
   * 装配一个侧栏拖动条（左栏或右栏）。
   * @param {string} gutterId 分隔条元素 id（'rs-gutter-left' | 'rs-gutter-right'）
   * @param {string} side 'left' | 'right'，决定拖动方向的正负号
   * @returns {void}
   *
   * 交互四件套（本文件所有分隔条都遵循同一套，保证手感一致）：
   *   ① mousedown 记录起点与起始宽度，给 body 加 .rs-resizing（CSS 里禁用文本选中、统一光标）；
   *   ② window mousemove 计算增量（左栏向右变宽，右栏向左变宽，故右栏符号取反）；
   *   ③ window mouseup 结束拖动 → 持久化 + apply() 让上层布局收敛；
   *   ④ dblclick 复位到出厂宽度；键盘 ←→ 微调（Shift 加速 4 倍）、Home 归位 150。
   * 注意监听挂在 window 上（而不是分隔条自身）：鼠标快速划出分隔条时拖动不能断。
   */
  function initGutter(gutterId, side) {
    var g = document.getElementById(gutterId);
    if (!g) return;
    var dragging = false, startX = 0, startW = 0;
    // 分隔条决定的是哪一侧的面板宽度
    var panel = document.getElementById(side === 'left' ? 'rs-left' : 'rs-right');

    g.addEventListener('mousedown', function (e) {
      dragging = true; startX = e.clientX;
      // 从当前实际像素宽度起算（而不是 state，防止 state 与 DOM 暂时不同步）
      startW = parseInt(panel.style.width, 10) || DEFAULTS[side];
      document.body.classList.add('rs-resizing');
      document.body.setAttribute('data-rsdir', 'row');   // CSS 据此设置 col-resize 光标
      e.preventDefault();                                // 阻止拖动时选中文本
    });
    window.addEventListener('mousemove', function (e) {
      if (!dragging) return;
      // 右栏在分隔条的左边，鼠标左移才是变宽，故取反
      var d = (side === 'left') ? (e.clientX - startX) : (startX - e.clientX);
      var maxSide = Math.max(150, Math.floor(((window.innerWidth || 1200) - 420) / 2));
      state[side] = RSUtil.clamp(startW + d, 150, maxSide);
      panel.style.width = state[side] + 'px';
      // 拖动过程中不 fireResize：每帧重画图表会卡；松手后 apply() 里统一广播
    });
    window.addEventListener('mouseup', function () {
      if (!dragging) return;
      dragging = false; dragEndAt = Date.now();
      document.body.classList.remove('rs-resizing');
      document.body.removeAttribute('data-rsdir');
      save(); apply();                                   // 落盘 + 收敛（并对图表发一次重画通知）
    });
    g.addEventListener('dblclick', function () { state[side] = DEFAULTS[side]; save(); apply(); });
    // 键盘可达性
    g.tabIndex = 0;                                      // 让分隔条可被 Tab 聚焦（无障碍要求）
    g.addEventListener('keydown', function (e) {
      var step = e.shiftKey ? 40 : 10, d = 0;
      // 键盘语义：Left 永远是「把左栏变窄 / 右栏变宽」以外的直觉方向，即「向左移动分隔条」
      if (e.key === 'ArrowLeft') d = (side === 'left') ? -step : step;
      else if (e.key === 'ArrowRight') d = (side === 'left') ? step : -step;
      else if (e.key === 'Home') { state[side] = 150; save(); apply(); e.preventDefault(); return; }
      if (!d) return;
      e.preventDefault();                                // 避免方向键滚动页面
      state[side] = RSUtil.clamp(state[side] + d, 150,
        Math.max(150, Math.floor(((window.innerWidth || 1200) - 420) / 2)));
      panel.style.width = state[side] + 'px';
      save();
    });
  }

  /**
   * 装配底栏（线网图）的横向拖动条。逻辑与 initGutter 对称，只是轴换成 Y 且方向相反
   * （分隔条在下方，向上拖 = 线网栏变高）。
   * @returns {void}
   */
  function initNetGutter() {
    var g = document.getElementById('rs-gutter-net');
    if (!g) return;
    var dragging = false, startY = 0, startH = 0;
    g.addEventListener('mousedown', function (e) {
      dragging = true; startY = e.clientY; startH = state.net;
      document.body.classList.add('rs-resizing');
      document.body.setAttribute('data-rsdir', 'col');   // 竖向拖动 → row-resize 光标
      e.preventDefault();
    });
    window.addEventListener('mousemove', function (e) {
      if (!dragging) return;
      // 向上移动（clientY 变小）→ 线网栏变高，故用减法
      state.net = RSUtil.clamp(startH - (e.clientY - startY), 40, Math.max(60, (window.innerHeight || 800) - 260));
      document.getElementById('rs-netbar').style.height = state.net + 'px';
    });
    window.addEventListener('mouseup', function () {
      if (!dragging) return;
      dragging = false; dragEndAt = Date.now();
      document.body.classList.remove('rs-resizing');
      document.body.removeAttribute('data-rsdir');
      save(); apply();
    });
    g.addEventListener('dblclick', function () { state.net = DEFAULTS.net; save(); apply(); });
    g.tabIndex = 0;
    g.addEventListener('keydown', function (e) {
      var d = 0, step = e.shiftKey ? 40 : 8;
      // ArrowUp 让线网栏变高（与鼠标向上拖一致）
      if (e.key === 'ArrowUp') d = step; else if (e.key === 'ArrowDown') d = -step;
      if (!d) return;
      e.preventDefault();
      state.net = RSUtil.clamp(state.net + d, 40, Math.max(60, (window.innerHeight || 800) - 260));
      document.getElementById('rs-netbar').style.height = state.net + 'px';
      save();
    });
  }

  /* ------------------------------------------------------------------ */
  /*  B0. 把视图面板自动切成「段落面板」                                  */
  /* ------------------------------------------------------------------ */
  /**
   * 视图内容是一长串并列区块（每个 .ana-title 起一个新段落）。
   * 这里把 .mpane 的直接子元素按「遇到 .ana-title 就另起一段」切分，
   * 每段包成 <div class="pane-sec">，于是 pane 本身成为一个纵向可调整面板组。
   * 视图侧无需任何改动 —— 它们本来就一致地用 .ana-title 做段落标题。
   *
   * @param {HTMLElement} pane 视图根容器（class 含 .mpane）
   * @returns {boolean} true = 本次真的做了切分（调用方据此决定是否需要重新 scan）
   *
   * 幂等性判断不能只看 data-rstacked 属性：视图重绘会替换子元素但保留 pane 上的属性，
   * 因此必须实际检查「是否存在 .pane-sec 子元素」。
   */
  function stackPane(pane) {
    // 只有确实已经切好段（存在直接子 .pane-sec）才跳过；
    // 视图重绘会替换子元素但保留 pane 上的属性，所以不能只看 data-rstacked。
    var already = false;
    for (var c = 0; c < pane.children.length; c++) {
      if (pane.children[c].classList && pane.children[c].classList.contains('pane-sec')) { already = true; break; }
    }
    if (already) { pane.setAttribute('data-rstacked', '1'); return false; }
    pane.removeAttribute('data-rstacked');               // 标记与真实结构不一致时以结构为准
    if (!pane.children || pane.children.length === 0) return false;   // 空 pane：留到有内容再说

    var kids = Array.prototype.slice.call(pane.children);   // 先快照，后面要移动节点
    // 切段规则：段落标题（.ana-title）只吸附**紧随其后的那一个**内容块；
    // 其余每个直接子元素各自成段。这样"标题 + 表格"是一段，
    // 而并列的两个内容容器（如 #rs-st-ts 与 #rs-st-snap）天然分成两段。
    var sections = [], pending = null;
    for (var i = 0; i < kids.length; i++) {
      var k = kids[i];
      var isTitle = k.classList && k.classList.contains('ana-title');
      if (isTitle) {
        if (pending) { sections.push(pending); }   // 上一个标题没有跟内容块（标题后又是标题）
        pending = [k];
      } else {
        if (pending) { pending.push(k); sections.push(pending); pending = null; }  // 标题 + 内容 → 一段
        else sections.push([k]);                   // 无标题的独立块自成一段
      }
    }
    if (pending) sections.push(pending);           // 收尾：最后一个标题没有内容块
    // 只有 1 段时不值得接管（也没有可拖的分隔条），避免给单块视图凭空加包装层
    if (sections.length < 2) { pane.setAttribute('data-rstacked', '1'); return false; }

    // 逐段包壳：注意先把 box 插到该段第一个元素之前，再把整段元素搬进 box，
    // 这样每一段的相对顺序不变（insertBefore 的参照节点是段首元素）。
    for (var s = 0; s < sections.length; s++) {
      var box = document.createElement('div');
      box.className = 'pane-sec';
      pane.insertBefore(box, sections[s][0]);
      for (var j = 0; j < sections[s].length; j++) box.appendChild(sections[s][j]);
    }
    pane.setAttribute('data-rstacked', '1');
    return true;
  }

  /** 对所有视图面板做段落切分；返回是否有改动 */
  /**
   * 对所有 .mpane 做段落切分。
   * @returns {boolean} 是否有任一 pane 发生了变化
   * 单个 pane 切分异常不影响其它 pane（视图 DOM 结构各异，容错优先）。
   */
  function stackAllPanes() {
    var changed = false;
    var panes = document.querySelectorAll('.mpane');
    for (var i = 0; i < panes.length; i++) {
      try { if (stackPane(panes[i])) changed = true; } catch (e) { }
    }
    return changed;
  }

  /* ------------------------------------------------------------------ */
  /*  B1. 通用可调整面板组                                                */
  /* ------------------------------------------------------------------ */
  /**
   * 解析逗号分隔的数字属性（data-rmin / data-rdefault / data-rreset）。
   * @param {string} s 原始属性值
   * @param {number} n 期望的个数（= 面板数）
   * @param {number} dflt 全部缺失或个数不匹配时的兜底值
   * @returns {number[]} 长度恰为 n 的数组
   * 规则：过滤掉非有限数与 ≤0 的值；个数与面板数不一致时整体回退为 dflt（不做局部补齐，
   *       因为「3 个值给 5 个面板」说明作者写错了，猜测补齐反而更难排查）。
   */
  function parseNums(s, n, dflt) {
    var out = [];
    if (s) out = String(s).split(',').map(function (x) { return parseFloat(x); })
      .filter(function (x) { return isFinite(x) && x > 0; });
    if (out.length !== n) { out = []; for (var i = 0; i < n; i++) out.push(dflt); }
    return out;
  }

  // 有效下限：面板很多 / 窗口很小时，若各自都坚持固定最小像素，下限之和会超过容器，
  // 内容被裁掉。这里统一把下限压到容器的 60% 以内。**拖动、键盘、自检、应用样式
  // 四处必须用同一个下限**，否则会出现"算出来该动、实际不动"的假失败。
  /**
   * 计算第 k 个面板的**有效**最小尺寸。
   * @param {Object} g 组对象
   * @param {number} k 面板下标
   * @returns {number} 有效最小像素 = min(声明下限, (可用空间 × 0.6) / 面板数)
   * 为什么要压：段落很多（如仿真配置 22 段）时，若每段都坚持 64px 下限，
   *             下限之和会超过容器高度，剩余空间为 0，结果一个都拖不动。
   */
  function effMin(g, k) {
    var n = g.panels.length;
    var size = g.dir === 'row' ? (g.el.clientWidth || 0) : (g.el.clientHeight || 0);
    if (size <= 0) return g.min[k];             // 容器不可见（隐藏视图）：按声明值，不做压缩
    var gaps = (n - 1) * 6;                       // 分隔条自身占位
    // 先把分隔条占位扣掉，再保证下限之和不超过剩余空间的 60% ——
    // 否则段落很多（如仿真配置 22 段）时下限之和会超过容器，剩余空间为 0，一个都拖不动。
    var cap = Math.max(12, Math.floor((size - gaps) * 0.6 / Math.max(1, n)));
    return Math.min(g.min[k], cap);
  }

  /** 组内所有面板的有效最小尺寸之和（布局计算的基础量） */
  function minSum(g) {
    var s = 0;
    for (var k = 0; k < g.panels.length; k++) s += effMin(g, k);
    return s;
  }

  /**
   * 权重模型：**每块先拿到自己的最小尺寸，剩余空间再按权重分配**
   *   flex: <权重> 1 <最小尺寸px>
   * 这是关键修正。原先用 `flex: <权重> 1 0px`（basis=0），当两块的最小尺寸之和
   * 大于它们的权重份额时，夹取会退化成"谁也没变"——表现为分隔条拖不动。
   * 现在权重只在"剩余空间"上竞争：权重 0 = 恰好停在最小尺寸，永远可满足。
   */
  /**
   * 计算组内「可自由分配的空间」。
   * @param {Object} g 组对象
   * @returns {number} 容器尺寸 - 分隔条占位 - 所有面板有效最小尺寸之和（下限 0）
   * 这个值就是权重的「分母」：perPx = 总权重 / freeSpace，拖动时用它把像素换算成权重。
   */
  function freeSpace(g) {
    var size = g.dir === 'row' ? (g.el.clientWidth || 0) : (g.el.clientHeight || 0);
    var n = g.panels.length;
    var gaps = (n - 1) * 6;                         // 分隔条自身占位
    return Math.max(0, size - gaps - minSum(g));
  }

  /**
   * 按权重模式应用样式（写 flex / min-*）。
   * @param {Object} g 组对象（读取 g.w 与 g.min）
   * @returns {void}
   */
  function applyGroup(g) {
    var n = g.panels.length;
    for (var k = 0; k < n; k++) {
      var mn = effMin(g, k);
      // flex-grow = 权重、flex-shrink = 1、flex-basis = 最小尺寸 → 权重只竞争剩余空间
      g.panels[k].style.flex = g.w[k] + ' 1 ' + mn + 'px';
      // 同时写 min-width/min-height：即使容器被压缩到小于下限之和，也不会把面板压成 0
      if (g.dir === 'row') g.panels[k].style.minWidth = mn + 'px';
      else g.panels[k].style.minHeight = mn + 'px';
    }
  }

  /* --- 「内容高度」模式 ---------------------------------------------------
     用于视图面板（.mpane）：每段用**显式像素高度**，初始值 = 内容自然高度，
     整个面板随内容变高、由 .mdi 统一滚动。这样：
       · 默认状态下所有内容都可读（不会把 12 段挤成 12 个 46px 的小窗口）
       · 拖动分隔条直接改相邻两段的像素高度，被压小的段落自己内部滚动
     权重模式（grow）适合"必须在固定高度里分配"的场合（左右栏、视图内的左右分区），
     内容高度模式适合"内容本来就有自然高度"的场合（竖向堆叠的段落）。            */
  /**
   * 逐个测量面板的自然内容高度，作为内容高度模式的初始像素值。
   * @param {HTMLElement[]} panels 面板元素
   * @returns {number[]} 每段高度（下限 90px，上限 900px，取整）
   * 上限 900 的作用：某些图表容器会撑出极长内容（如 20 站 100% 高堆积图），
   * 不限制会让单段吃掉整屏，用户反而看不到别的段落。
   */
  function measurePx(panels) {
    var out = [];
    for (var q = 0; q < panels.length; q++) {
      // scrollHeight 取内容真实高度；节点不可见时它为 0，故用 offsetHeight 兜底
      var h = Math.max(panels[q].scrollHeight || 0, panels[q].offsetHeight || 0, 90);
      out.push(Math.min(Math.round(h), 900));
    }
    return out;
  }

  /**
   * 按内容高度模式应用样式：flex: 0 0 Npx（不伸不缩），并清掉权重模式留下的
   * min-height（否则 min-height 会把 flex-basis 顶大，拖动失效）。
   */
  function applyPxGroup(g) {
    for (var k = 0; k < g.panels.length; k++) {
      g.panels[k].style.flex = '0 0 ' + g.px[k] + 'px';
      g.panels[k].style.minHeight = '0px';
    }
  }

  /** 按组的模式分派到对应的应用函数 */
  function applyAny(g) { if (g.mode === 'content') applyPxGroup(g); else applyGroup(g); }

  // 把像素尺寸换算成权重（拖动时用）
  /** 组的当前像素尺寸（row 取宽、col 取高） */
  function groupSize(g) {
    return g.dir === 'row' ? g.el.clientWidth : g.el.clientHeight;
  }

  /**
   * 设置权重并落盘 + 重排 + 广播。
   * @param {Object} g 组对象
   * @param {number[]} w 新权重数组（长度须等于面板数）
   * @returns {void}
   * 负值/NaN 一律归零：权重 0 表示「恰好停在最小尺寸」，是可表达的状态。
   */
  function setWeights(g, w) {
    for (var i = 0; i < w.length; i++) if (!(w[i] > 0)) w[i] = 0;   // 0 = 停在最小尺寸
    g.w = w;
    state.groups[g.key] = w.slice();      // 存副本，避免后续改动污染持久化数据
    applyGroup(g);
    fireResize();
  }

  /**
   * 把一次拖动换算成权重变化，并**级联**分配到相邻面板之外。
   * 只改相邻两块的常见实现会有一个死角：若相邻块已经贴在自己的最小尺寸，
   * 拖动就完全没反应（用户会认为"这条分隔条坏了"）。
   * 这里向右取不够就继续往右取，向左同理，于是只要组内还有剩余空间就一定拖得动。
   *
   * @param {number[]} w0 拖动开始时的权重快照
   * @param {number} idx 分隔条左/上侧的面板下标（分隔条位于 idx 与 idx+1 之间）
   * @param {number} dW 权重增量（正 = idx 变大）
   * @returns {number[]} 新权重数组（不修改 w0）
   */
  function applyDelta(w0, idx, dW) {
    var w = w0.slice(), i;
    if (dW > 0) {
      var need = dW;
      // 向右（后面）依次借权重，直到凑够 need
      for (i = idx + 1; i < w.length && need > 0; i++) {
        var t = Math.min(w[i], need); w[i] -= t; need -= t;
      }
      w[idx] += (dW - need);                       // 没取够就只加能取到的部分（不凭空造空间）
    } else if (dW < 0) {
      // 负增量：先把 idx 自己的权重让给 idx+1，不够再从左侧（前面）借
      var want = -dW;
      var fromA = Math.min(w[idx], want);
      w[idx] -= fromA; w[idx + 1] += fromA; want -= fromA;
      for (i = idx - 1; i >= 0 && want > 0; i--) { // A 已到最小，继续从左侧取
        var t2 = Math.min(w[i], want); w[i] -= t2; w[idx + 1] += t2; want -= t2;
      }
    }
    return w;
  }

  /**
   * 给一条分隔条绑定全部交互（拖动 / 双击复位 / 键盘 / 无障碍属性）。
   * @param {Object} g 组对象
   * @param {number} idx 该分隔条对应的左侧/上侧面板下标
   * @param {HTMLElement} split 分隔条元素
   * @returns {void}
   *
   * 核心换算：像素增量 d → 权重增量 d × perPx，其中 perPx = 总权重 / freeSpace。
   *           （因为权重只在「自由空间」上分配，像素与权重是线性关系。）
   * 内容高度模式下不做换算，像素就是像素。
   */
  function bindSplit(g, idx, split) {
    // 拖动轴取值函数：横向组看 clientX，纵向组看 clientY
    function axis(e) { return g.dir === 'row' ? e.clientX : e.clientY; }
    var PXMIN = 56;                              // 内容高度模式下每段的最小高度

    function onDown(e) {
      if (e.button !== 0) return;                // 只响应左键（右键留给浏览器菜单）
      var isPx = g.mode === 'content';
      // 自由空间为 0 时无论怎么拖都不会有变化，直接不启动拖动（避免"拖了没反应"的困惑）
      var free = isPx ? 1 : freeSpace(g);
      if (free <= 0) return;
      var start = axis(e);
      var w0 = (isPx ? g.px : g.w).slice();      // 快照：拖动全程基于起点计算，避免误差累积
      var total = 0;
      for (var i = 0; i < w0.length; i++) total += w0[i];
      if (!isPx && total <= 0) return;           // 权重全 0：没有可再分配的余地
      var perPx = isPx ? 1 : total / free;       // 像素 → 权重的换算系数
      var dragging = true;

      split.classList.add('dragging');
      document.body.classList.add('rs-resizing');
      document.body.setAttribute('data-rsdir', g.dir);   // 光标方向
      e.preventDefault();

      function onMove(ev) {
        if (!dragging) return;
        var d = (axis(ev) - start) * perPx;
        if (isPx) {
          // 内容高度模式：直接改相邻两段的像素高度，并保证双方都不小于 PXMIN
          var dPxv = axis(ev) - start;
          var a = w0[idx] + dPxv, b = w0[idx + 1] - dPxv;
          if (a < PXMIN) { a = PXMIN; b = w0[idx] + w0[idx + 1] - PXMIN; }   // 顶到上界时把余量全给另一段
          if (b < PXMIN) { b = PXMIN; a = w0[idx] + w0[idx + 1] - PXMIN; }
          g.px = w0.slice(); g.px[idx] = a; g.px[idx + 1] = b;
          applyPxGroup(g);
        } else {
          // 权重模式：像素增量换算成权重增量后走级联分配
          g.w = applyDelta(w0, idx, d);
          applyGroup(g);
        }
        fireResize();        // 拖动过程中也广播：图表要跟着面板宽度实时重画
      }
      function onUp() {
        if (!dragging) return;
        dragging = false; dragEndAt = Date.now();
        split.classList.remove('dragging');
        document.body.classList.remove('rs-resizing');
        document.body.removeAttribute('data-rsdir');
        g.autoW = false;                           // 用户调过，之后不再自动重测
        state.groups[g.key] = (isPx ? g.px : g.w).slice();
        save();
        // 拖动结束一定要解绑 window 上的临时监听，否则会一份份累积
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      }
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    }

    split.addEventListener('mousedown', onDown);
    // 双击复位：内容高度模式回到「重新测量的内容高度」；权重模式回到 data-rdefault/data-rreset
    split.addEventListener('dblclick', function () {
      if (g.mode === 'content') {
        g.px = measurePx(g.panels); g.dflt = g.px.slice(); g.autoW = true;
        applyPxGroup(g); state.groups[g.key] = g.px.slice(); save();
      } else {
        // 优先用记住的 dflt（可能来自上一次自动测量），否则解析 data-rdefault
        setWeights(g, (g.dflt && g.dflt.length === g.panels.length)
          ? g.dflt.slice() : parseNums(g.resetAttr, g.panels.length, 1));
        save();
      }
    });
    // 键盘微调：内容高度模式 12px/次（Shift 40px）；权重模式按总权重的 5%（Shift 15%）
    split.addEventListener('keydown', function (e) {
      if (g.mode === 'content') {
        var dpx = (e.shiftKey ? 40 : 12) * (e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0);
        if (!dpx) return;
        e.preventDefault();
        var px = g.px.slice();
        px[idx] = Math.max(PXMIN, px[idx] + dpx);
        px[idx + 1] = Math.max(PXMIN, px[idx + 1] - dpx);
        g.px = px; g.autoW = false; applyPxGroup(g);
        state.groups[g.key] = px.slice(); save();
        return;
      }
      var free = freeSpace(g);
      if (free <= 0) return;
      var total = 0;
      for (var i = 0; i < g.w.length; i++) total += g.w[i];
      var step = (e.shiftKey ? 0.15 : 0.05) * (total > 0 ? total : 1);
      var d = 0;
      // 方向键语义：向「该面板收缩的方向」为负增量
      if (g.dir === 'row') { if (e.key === 'ArrowLeft') d = -step; else if (e.key === 'ArrowRight') d = step; }
      else { if (e.key === 'ArrowUp') d = -step; else if (e.key === 'ArrowDown') d = step; }
      if (d) {
        e.preventDefault();
        var w = g.w.slice();
        w[idx] = Math.max(0, w[idx] + d);
        w[idx + 1] = Math.max(0, w[idx + 1] - d);
        setWeights(g, w); save();
        return;
      }
      // Home/End：把相邻两块合并到一侧（idx 收到最小 / idx+1 收到最小）
      if (e.key === 'Home' || e.key === 'End') {
        e.preventDefault();
        var w2 = g.w.slice();
        if (e.key === 'Home') { w2[idx + 1] = w2[idx] + w2[idx + 1]; w2[idx] = 0; }
        else { w2[idx] = w2[idx] + w2[idx + 1]; w2[idx + 1] = 0; }
        setWeights(g, w2); save();
      }
    });
    split.title = '拖动调整大小 · 双击恢复默认 · 聚焦后可用方向键微调（Shift 加速）';
    // 无障碍：宣告这是分隔条及其方向，屏幕阅读器可识别
    split.setAttribute('role', 'separator');
    split.setAttribute('aria-orientation', g.dir === 'row' ? 'vertical' : 'horizontal');
    split.tabIndex = 0;
  }

  /**
   * 扫描 root 下所有 data-rgroup 容器并接管。
   * 幂等：已接管的容器会跳过，因此视图每次重建 DOM 后再调一次也安全。
   * 组名支持 "auto"：按「所在 .mpane + 该 pane 内的文档序序号」生成稳定 key。
   *   —— 序号在**全量列表上预先分配**（不看是否已接管），否则局部重绘时序号会漂移、
   *      导致两个不同的组抢同一个 key。
   *
   * @param {HTMLElement|Document} [root=document] 扫描范围
   * @returns {void}
   *
   * 三个阶段：
   *   ① 为 auto 容器预分配稳定 key；
   *   ② 逐个容器「复用已有组对象」或「重建组对象 + 注入分隔条」；
   *   ③ 标记-清除：删掉本轮未出现的组（视图已被销毁）。
   */
  function scan(root) {
    var host = root || document;
    var list = host.querySelectorAll('[data-rgroup]');

    // 第一遍：为所有 auto 容器按文档序分配稳定 key
    var counters = {}, autoKey = {};
    for (var a = 0; a < list.length; a++) {
      if (list[a].getAttribute('data-rgroup') !== 'auto') continue;
      // 作用域 = 所在视图面板的 id（不同视图里同序号的两个组不会撞 key）
      var paneA = list[a].closest ? list[a].closest('.mpane') : null;
      var scopeA = paneA ? paneA.id : 'doc';
      counters[scopeA] = (counters[scopeA] || 0) + 1;
      autoKey[a] = scopeA + '#' + counters[scopeA];
    }

    // 运行时组表用「标记-清除」维护：保留仍然有效的组对象（拖动闭包依赖它），
    // 只删掉本轮没见到的。不能每轮清空重建，否则未持久化权重的组会丢失。
    var seen = {};

    // 第二遍：接管 / 重建
    for (var i = 0; i < list.length; i++) {
      var el = list[i];
      var key = (el.getAttribute('data-rgroup') === 'auto') ? autoKey[i] : el.getAttribute('data-rgroup');
      if (!key) continue;
      var dir = (el.getAttribute('data-rdir') || 'col') === 'row' ? 'row' : 'col';

      // 面板 = 非 .rsplit 的直接子元素
      var panels = [];
      for (var c = 0; c < el.children.length; c++) {
        var ch = el.children[c];
        if (ch.classList && ch.classList.contains('rsplit')) continue;
        panels.push(ch);
      }
      // 面板不足 2 个：不接管（也不标记），等视图渲染完再来。
      // 原先在这里标记 ready，导致**空 pane 被永久跳过** —— 这是"并不是全部可调"的根因之一。
      if (panels.length < 2) continue;

      var prevG = groups[key];

      // 结构校验：期望的分隔条条数 = 面板数 - 1。
      // 视图重绘会连带替换分隔条与面板元素，此时即便 ready 也必须重建。
      var wantSplits = panels.length - 1, gotSplits = 0;
      for (var e = 0; e < el.children.length; e++) {
        if (el.children[e].classList && el.children[e].classList.contains('rsplit')) gotSplits++;
      }
      var sameEls = prevG && prevG.panels.length === panels.length && prevG.panels[0] === panels[0];
      if (prevG && sameEls && gotSplits === wantSplits) {
        // 结构未变：复用原组对象（保持拖动闭包与当前权重）
        prevG.dir = dir;
        prevG.panels = panels;
        prevG.min = parseNums(el.getAttribute('data-rmin'), panels.length, 64);
        prevG.dflt = prevG.dflt || prevG.w.slice();
        // 内容高度模式下，若还没被用户调过、且当前可见，就按真实内容重测一次
        // （offsetParent !== null = 元素在当前视图中可见；隐藏视图测得的高度是 0，不能采用）
        if (prevG.mode === 'content' && prevG.autoW && el.offsetParent !== null) {
          prevG.px = measurePx(panels);
          prevG.dflt = prevG.px.slice();
        }
        applyAny(prevG);
        seen[key] = 1;
        continue;
      }
      // 清理旧分隔条后重建（从后往前删，避免下标错位）
      for (var d = el.children.length - 1; d >= 0; d--) {
        if (el.children[d].classList && el.children[d].classList.contains('rsplit')) el.removeChild(el.children[d]);
      }

      var mins = parseNums(el.getAttribute('data-rmin'), panels.length, 64);
      if (mins.length !== panels.length) mins = parseNums(null, panels.length, 64);
      var dflt = parseNums(el.getAttribute('data-rdefault'), panels.length, 1);
      var resetAttr = el.getAttribute('data-rreset') || el.getAttribute('data-rdefault');

      // 建立组对象
      // 只有 col 方向 + data-rsize="content" 才用内容高度模式（row 方向没有"自然高度"的概念）
      var mode = (dir === 'col' && el.getAttribute('data-rsize') === 'content') ? 'content' : 'grow';
      var g = { key: key, el: el, dir: dir, panels: panels, splits: [], min: mins, mode: mode,
                resetAttr: resetAttr || dflt.join(','), w: null, px: null, autoW: false };

      if (mode === 'content') {
        // 内容高度模式：优先用持久化像素，否则现场测量并标记 autoW（后续可自动重测）
        var storedPx = state.groups[key];
        if (storedPx && storedPx.length === panels.length) { g.px = storedPx.slice(); g.autoW = false; }
        else { g.px = measurePx(panels); g.autoW = true; }
        g.dflt = g.px.slice();
      } else {
        // 权重：优先 localStorage，其次 data-rdefault，最后按**内容自然尺寸**分配
        var stored = state.groups[key];
        if (stored && stored.length === panels.length) {
          g.w = stored.slice();
        } else if (el.getAttribute('data-rdefault')) {
          g.w = dflt.slice();
          g.autoW = false;                     // 作者显式指定了默认权重，不需自动测量
        } else {
          // 没有任何显式配置：用「内容自然高度 - 最小尺寸」作为权重，
          // 于是初始布局就是"内容多的段落占得多"，比平均分配好看得多。
          var meas = [];
          for (var q = 0; q < panels.length; q++) {
            var mn0 = Math.min(mins[q], 64);
            var nat = Math.max(panels[q].scrollHeight || 0, panels[q].offsetHeight || 0, mn0);
            meas.push(Math.max(1, nat - mn0));      // 权重 = 超出最小尺寸的部分
          }
          g.w = meas;
          g.autoW = true;
        }
        g.dflt = g.w.slice();
      }

      // 注入分隔条（在每两个相邻面板之间）
      for (var s = 0; s < panels.length - 1; s++) {
        var sp = document.createElement('div');
        sp.className = 'rsplit';
        sp.setAttribute('data-rsplit', key + ':' + s);   // 便于自检/调试时定位是哪一条
        el.insertBefore(sp, panels[s + 1]);              // 插到第 s+1 个面板之前
        g.splits.push(sp);
        bindSplit(g, s, sp);
      }
      el.classList.add('rgroup');                        // CSS 据此把容器设为 flex 布局
      el.setAttribute('data-rs-ready', '1');
      el.setAttribute('data-rs-n', String(panels.length));   // 自检脚本读这个数字
      applyAny(g);
      groups[key] = g;
      seen[key] = 1;
    }

    // 标记-清除：移除本轮未出现的组
    for (var old in groups) {
      if (groups.hasOwnProperty(old) && !seen[old]) delete groups[old];
    }
  }

  /** 让某个组恢复默认权重 */
  /**
   * 把某个组恢复为 data-rreset / data-rdefault 声明的权重。
   * @param {string} key 组名
   * @returns {void}（组不存在时静默返回）
   */
  function resetGroup(key) {
    var g = groups[key];
    if (!g) return;
    setWeights(g, parseNums(g.resetAttr, g.panels.length, 1));
    save();
  }

  /** 全部组恢复默认 */
  /**
   * 所有组恢复默认：优先用运行时记下的 dflt（可能来自自动测量的内容尺寸），
   * 没有则回退到声明的 resetAttr。
   * @returns {void}
   */
  function resetAllGroups() {
    Object.keys(groups).forEach(function (k) {
      var g = groups[k];
      if (g.dflt && g.dflt.length === g.panels.length) { setWeights(g, g.dflt.slice()); save(); }
      else resetGroup(k);
    });
  }

  /* ------------------------------------------------------------ 自检 */
  /**
   * 布局自检：逐组验证「分隔条可命中」+「拖动确实改变面板尺寸」。
   * 用于回答"是不是真的全部可调"，也便于回归。
   * @returns {{groups:Object[], summary:{groups:number,pass:number,fail:number,panesStacked:number,paneSecs:number}}}
   *          每个组记录：分隔条命中采样结果 hit[]、拖动前后像素 before/after、
   *          判定 drag、失败原因 why、警告 warn、结论 pass。
   *
   * 通过判据（三条，缺一不可，但各有豁免）：
   *   ① 在视口内的分隔条必须可命中（elementsFromPoint 的最上层是分隔条自身）；
   *   ② 完全滚出视口的分隔条不算失败（tries=0，滚过去就能抓）；
   *   ③ 拖动必须真的改变尺寸；组内剩余空间为 0 时拖不动是数学必然，记为警告而非失败。
   */
  function selfTest() {
    var out = { groups: [], summary: {} };
    var okN = 0, badN = 0;
    Object.keys(groups).forEach(function (k) {
      var g = groups[k];
      var rec = { key: k, dir: g.dir, panels: g.panels.length, splits: g.splits.length,
                  hit: [], drag: false, before: [], after: [], min: g.min.slice(), size: 0, why: '', mode: g.mode };
      // 1) 分隔条命中检测：沿其长边取多个采样点（限制在视口内），任一点命中即算可抓。
      //    只用几何中心会在"分隔条很长、部分被滚动裁掉"时误判为不可抓。
      for (var s = 0; s < g.splits.length; s++) {
        var sp = g.splits[s];
        var r = sp.getBoundingClientRect();
        var hits = 0, tries = 0, topName = null;
        // 采样点必须落在**真正的可见区域**内：既要避开窗口外的部分，
        // 也要避开被滚动容器裁掉的部分（内容高度模式下 pane 比 .mdi 高，
        // 若不裁剪会把采样点落到下方线网栏上，误判成"被遮挡"）。
        var clipEl = (g.el.closest ? g.el.closest('.mdi') : null);
        var cr = clipEl ? clipEl.getBoundingClientRect()
                        : { top: 0, left: 0, bottom: (window.innerHeight || 800), right: (window.innerWidth || 1200) };
        // 注意：祖先的 overflow 裁剪**不会**改变子元素的 getBoundingClientRect，
        // 所以必须用 clientHeight/clientWidth 算出滚动容器真正的可见范围。
        var clipTop = clipEl ? cr.top : 0;
        var clipBottom = clipEl ? (cr.top + clipEl.clientHeight) : (window.innerHeight || 800);
        var clipLeft = clipEl ? cr.left : 0;
        var clipRight = clipEl ? (cr.left + clipEl.clientWidth) : (window.innerWidth || 1200);
        // 可见区间 = 分隔条自身矩形 ∩ 滚动容器视口 ∩ 浏览器窗口
        var visTop = Math.max(r.top, clipTop, 0), visBottom = Math.min(r.bottom, clipBottom, window.innerHeight || 800);
        var visLeft = Math.max(r.left, clipLeft, 0), visRight = Math.min(r.right, clipRight, window.innerWidth || 1200);
        for (var f = 1; f <= 5; f++) {
          // 分隔条整体在可见区之外（例如滚到下方线网栏后面）→ 不采样，记为"不在视口内"
          if (visBottom - visTop < 4 || visRight - visLeft < 4) break;
          var cx, cy;
          if (g.dir === 'row') {
            // 竖向分隔条：x 取中心、y 沿可见高度均匀取 5 点
            cx = r.left + r.width / 2;
            cy = visTop + (visBottom - visTop) * f / 6;
          } else {
            cy = r.top + r.height / 2;
            cx = visLeft + (visRight - visLeft) * f / 6;
          }
          if (cx < 1 || cy < 1 || cx > (window.innerWidth || 1200) - 1 || cy > (window.innerHeight || 800) - 1) continue;
          tries++;
          var stack = document.elementsFromPoint(cx, cy);
          // 命中判定：栈顶就是分隔条，或分隔条的子孙（正常情况栈顶即分隔条）
          if (stack && stack.length && (stack[0] === sp || sp.contains(stack[0]))) hits++;
          // 未命中时记下"谁挡住了"，写进报告便于排查（只记第一次）
          else if (!topName) topName = stack && stack.length ? ((stack[0].className || stack[0].tagName) + ' >stack[' + stack.slice(0,4).map(function(z){return z.className||z.tagName;}).join('|') + ']') : null;
        }
        rec.hit.push({ i: s, w: Math.round(r.width), h: Math.round(r.height),
                       ok: hits > 0, hits: hits, tries: tries, top: topName,
                       visible: r.width > 0 && r.height > 0 });
      }
      // 2) 拖动模拟：按各自的模式真的改一次尺寸，看面板像素是否变化
      var sz = groupSize(g);
      rec.size = sz;
      // 记录拖动前的诊断量（权重和、flex 原文），失败时能直接看出是"权重为 0"还是"样式没生效"
      try {
        if (g.mode === 'content') {
          rec.diag = 'px={' + g.px.join(',') + '}';
        } else {
          var wsum = 0; for (var z = 0; z < g.w.length; z++) wsum += g.w[z];
          rec.wsum = Math.round(wsum);
          rec.w0 = Math.round(g.w[0]);
          rec.flex0 = g.panels[0].style.flex;
          rec.minh0 = g.dir === 'row' ? g.panels[0].style.minWidth : g.panels[0].style.minHeight;
        }
      } catch (e) { }
      try {
        // 计算值（getComputedStyle）用于确认 CSS 真的生效而不是被别的规则覆盖
        var cs = getComputedStyle(g.el);
        rec.disp = cs.display + '/' + cs.flexDirection;
        var cp = getComputedStyle(g.panels[0]);
        rec.p0 = cp.display + ' fg=' + cp.flexGrow + ' fb=' + cp.flexBasis + ' mh=' + cp.minHeight + ' h=' + cp.height;
      } catch (e) { }
      if (sz > 0 && g.panels.length >= 2) {
        rec.before = g.panels.map(function (p) {
          return g.dir === 'row' ? p.offsetWidth : p.offsetHeight;
        });
        if (g.mode === 'content') {
          // 内容高度模式：把第 0 段加高 120px、第 1 段减 120px
          var px = g.px.slice();
          px[0] += 120; px[1] = Math.max(56, px[1] - 120);
          applyPxGroup({ panels: g.panels, px: px });
          rec.after = g.panels.map(function (p) { return p.offsetHeight; });
          rec.drag = Math.abs(rec.after[0] - rec.before[0]) >= 4;   // 4px 容差，避免亚像素噪声
          rec.free = -1;                                  // 内容模式总是可调
          if (!rec.drag) rec.why = 'px-drag<4px (' + rec.before[0] + '→' + rec.after[0] + ')';
          applyPxGroup(g);                                // 还原
        } else {
          var free = freeSpace(g);
          var w0 = g.w.slice(), total = 0;
          for (var t = 0; t < w0.length; t++) total += w0[t];
          if (free > 0 && total > 0) {
            var perPx = total / free;
            var dPx = Math.max(60, Math.round(sz * 0.3));   // 拖 30% 容器尺寸
            // 注意这里只做样式应用、不改 g.w（故无需事后恢复权重）
            applyGroup({ el: g.el, dir: g.dir, panels: g.panels, min: g.min,
                         w: applyDelta(w0, 0, dPx * perPx) });
          }
          rec.after = g.panels.map(function (p) {
            return g.dir === 'row' ? p.offsetWidth : p.offsetHeight;
          });
          rec.drag = Math.abs(rec.after[0] - rec.before[0]) >= 4;
          rec.free = free;
          if (!rec.drag) rec.why = 'drag<4px (' + rec.before[0] + '→' + rec.after[0] + ') free=' + rec.free;
          applyGroup(g);                             // 还原
        }
      } else {
        rec.why = 'size=0 或面板不足';               // 隐藏视图或未接管
        // 第二代：左栏 / 线网栏默认是收起的（.hidden），它们的组本来就没有尺寸。
        // 这种情况不该判失败 —— 否则每次 selftest 都会固定报两条"fail"，
        // 让人误以为布局坏了。标记 skipped 后由上层统计区分。
        var hostEl = g && g.el;
        if ((hostEl && hostEl.classList && hostEl.classList.contains('hidden')) ||
            !rec.hit.length) {
          rec.skipped = true;
        }
      }
      // 通过判据：
      //  · 在视口内的分隔条必须可命中（hits>0）；
      //  · 完全滚出视口的分隔条（tries=0）不算失败 —— 滚到那里就能抓；
      //  · 拖动必须真的改变尺寸；组内剩余空间为 0 时拖不动是数学必然，记为警告。
      var onScreen = rec.hit.filter(function (h) { return h.tries > 0; });
      var hitOK = onScreen.every(function (h) { return h.ok; });
      var allOff = rec.hit.length > 0 && onScreen.length === 0;
      rec.pass = (hitOK || allOff) && (rec.drag || rec.free === 0);
      // 警告：不判失败但要写进报告，便于区分"真坏了"与"数学上确实没空间"
      rec.warn = [];
      if (!hitOK && !allOff) rec.warn.push('covered:' + onScreen.filter(function (h) { return !h.ok; }).length);
      if (allOff) rec.warn.push('all-offscreen');
      if (!rec.drag && rec.free === 0) rec.warn.push('no-free-space');
      if (rec.skipped) { rec.pass = true; rec.warn.push('skipped(hidden)'); }
      if (rec.pass) okN++; else badN++;
      out.groups.push(rec);
    });
    out.summary = { groups: Object.keys(groups).length, pass: okN, fail: badN,
                    panesStacked: document.querySelectorAll('.mpane[data-rstacked="1"]').length,
                    paneSecs: document.querySelectorAll('.pane-sec').length };
    return out;
  }

  /* ------------------------------------------------------------ 初始化 */
  /**
   * 恢复出厂布局：三栏尺寸、显隐、全部组权重复位，并落盘。
   * @returns {void}（对应菜单「布局 → 恢复默认布局」）
   */
  function reset() {
    state.left = DEFAULTS.left; state.right = DEFAULTS.right; state.net = DEFAULTS.net;
    state.leftHidden = state.rightHidden = state.netHidden = false;
    state.groups = {};                 // 清掉所有持久化权重，强制下次扫描时重新按内容测量
    save(); apply(); resetAllGroups();
  }

  /**
   * 布局引擎初始化（由 main.js 在 DOM 就绪后调用一次）。
   * @returns {void}
   * 顺序敏感：先 load() 恢复尺寸 → 装三个拖动条 → rescan()（切段 + 接管）→ apply()。
   * apply() 放在 rescan() 之后：接管的组需要容器尺寸已确定才能算出正确的 freeSpace。
   * 之后用 MutationObserver 兜住视图按需重建 DOM 的情况（视图异步取数后才渲染）。
   */
  function init() {
    load();
    initGutter('rs-gutter-left', 'left');
    initGutter('rs-gutter-right', 'right');
    initNetGutter();
    window.addEventListener('resize', RSUtil.debounce(function () { apply(); rescan(); }, 140));
    rescan();
    apply();

    // 视图会按需重建 DOM（含异步取数后重绘），用 MutationObserver 兜住：
    // 先做段落切分（.mpane → .pane-sec），再接管新出现的 data-rgroup 容器。
    var mdi = document.getElementById('rs-mdi');
    if (mdi && window.MutationObserver) {
      var pending = false;
      new MutationObserver(function () {
        // 240ms 合并窗口：一次视图渲染会触发几十次 mutation，必须合并成一次 rescan
        if (pending) return;
        pending = true;
        setTimeout(function () { pending = false; rescan(); }, 240);
      }).observe(mdi, { childList: true, subtree: true });
    }
  }

  /** 段落切分 + 接管（顺序敏感：必须先切段，再 scan） */
  function rescan() {
    stackAllPanes();
    scan(document);
  }

  /* 对外导出：init 由 main.js 调用；apply/rescan 供视图渲染后主动触发；
     get/set 读写顶层尺寸；resetReset* 供菜单；selfTest 供自动化测试取布局健康报告 */
  return {
    init: init, apply: apply, get: get, set: set, onResize: onResize,
    justResized: justResized, reset: reset,
    scan: scan, rescan: rescan, stackAllPanes: stackAllPanes,
    resetGroup: resetGroup, resetAllGroups: resetAllGroups, selfTest: selfTest,
    groups: groups, _state: state
  };
})();
