/* ============================================================================
   tableFit.js —— 表格/宽内容自适应（简化版，保留上一版前端的设计思想）
   ----------------------------------------------------------------------------
   【要解决的问题】
     仿真结果表往往列多、行多：直接塞进 MDI 面板会（a）撑破布局，（b）被 CSS 压扁后
     数字换行不可读。本模块统一处理三件事：

       1. 过宽  → 给容器加 .ana-scroll 允许横向滚动，并在容器上方插入一条
                  .ana-hint 提示条，明确写出「内容宽 Npx 超出容器 Mpx」，
                  而不是静默截断或压缩列宽。
       2. 过高  → 给容器设 maxHeight + overflowY:auto（表格内部滚动）。
       3. 矩阵表 → 由 CSS 的 .mat 类负责固定首列（JS 不参与）。

   【调用约定】
     · 视图渲染完表格后调用 TableFit.schedule(wrap) 或 TableFit.scheduleAll(root)；
     · main.js 在启动时调用一次 TableFit.init() 装上全局监听。
     · 之所以「排期 60ms 后再测量」：innerHTML 刚写完时浏览器还没完成布局，
       立刻读 scrollWidth/offsetHeight 会拿到 0 或旧值。

   【作用范围限制】
     只在中央 MDI 工作区（#rs-mdi）内部生效。左/右栏的小表格由容器自身 CSS 滚动即可，
     若也插入提示条，会在窄侧栏里塞进无意义的文字横幅。
   ============================================================================ */
window.TableFit = (function () {
  // 待测量的容器队列 + 是否已排期（合并同一帧内的多次 schedule，避免重复测量）
  var pending = [];
  var scheduled = false;

  /**
   * 对单个容器做一次测量与修正（宽/高两个方向）。
   * @param {HTMLElement} wrap 带 .ana-scroll 类的滚动容器
   * @returns {void}
   *
   * 传入 null、或节点已脱离文档（wrap.parentNode 为空，常见于视图切换后被丢弃的节点）
   * 时直接返回，避免对游离节点做无意义的测量。
   */
  function fitOne(wrap) {
    if (!wrap || !wrap.parentNode) return;
    // 只在中央 MDI 工作区内做"过宽提示"；侧栏的小表格由容器自身滚动即可，
    // 否则会在左/右栏插入无意义的提示条。
    var inMdi = false, n = wrap;
    // 沿父链向上找 #rs-mdi：找到说明这个容器在 MDI 内
    while (n) { if (n.id === 'rs-mdi') { inMdi = true; break; } n = n.parentNode; }
    if (!inMdi) return;
    // 优先测量表格本体（.tbl）的宽度，没有表格则退化为测容器自身
    var table = wrap.querySelector ? wrap.querySelector('table.tbl') : null;
    var target = table || wrap;
    // 横向：内容宽度 vs 容器可用宽度
    var avail = wrap.clientWidth || 0;                 // clientWidth 不含滚动条，正是「可用宽」
    var need = target.scrollWidth || target.offsetWidth || 0;
    // +2px 容差：避免因亚像素取整在临界值上反复切换 class 造成抖动
    var tooWide = avail > 0 && need > avail + 2;
    wrap.classList.toggle('ana-scroll', true);          // 恒开：保留滚动能力
    wrap.classList.toggle('hint', tooWide);             // hint 控制容器上方是否留出提示条位置
    // 宽表只给容器开启横向滚动，不再逐表插一条“可横向滚动”的提示：
    // 同一页有 3~5 张宽表时，这些重复提示比滚动条本身更吵。
    // 若历史版本已经插入过提示条，顺手清掉（窗口变宽/换视图后不能留误导文案）。
    var hint = wrap.previousSibling;
    if (hint && hint.classList && hint.classList.contains('ana-hint')) {
      hint.parentNode.removeChild(hint);
    }
    // 纵向：限高（窗口高度 - 320px 留给标题栏/工具栏/状态栏等固定区域，下限 180px 保证小窗口可读）
    if (table) {
      var maxH = Math.max(180, (window.innerHeight || 800) - 320);
      if (table.offsetHeight > maxH) {
        wrap.style.maxHeight = maxH + 'px';
        wrap.style.overflowY = 'auto';
      } else {
        wrap.style.maxHeight = '';      // 恢复由 CSS 决定高度
      }
    }
  }

  /**
   * 批量执行队列中的测量。由 setTimeout 排期调用，也会在内部排期关闭后重新打开。
   * @returns {void}
   * 单个容器测量异常（例如节点被并发移除）不影响其余容器。
   */
  function run() {
    scheduled = false;
    // 先取快照再清空队列：run 过程中若有新 schedule，能进入下一轮而不会被本轮的清空吃掉
    var list = pending.slice();
    pending.length = 0;
    for (var i = 0; i < list.length; i++) {
      try { fitOne(list[i]); } catch (e) { }
    }
  }

  /**
   * 排期一次测量（合并 60ms 内的重复调用）。
   * @param {HTMLElement} [wrap] 可选；提供则加入队列
   * @returns {void}
   */
  function schedule(wrap) {
    if (wrap) pending.push(wrap);
    if (scheduled) return;
    scheduled = true;
    setTimeout(run, 60);        // 60ms：等浏览器完成布局后再测量
  }

  // 扫描指定根下所有 .ana-scroll / table 容器
  /**
   * 扫描某个根节点下所有 .ana-scroll 容器并批量排期。
   * @param {HTMLElement|Document} [root=document] 扫描范围（视图通常传自己的容器或 #rs-mdi）
   * @returns {void}
   */
  function scheduleAll(root) {
    var nodes = (root || document).querySelectorAll('.ana-scroll');
    for (var i = 0; i < nodes.length; i++) pending.push(nodes[i]);
    if (!scheduled) { scheduled = true; setTimeout(run, 60); }
  }

  /**
   * 一次性初始化全局监听（由 main.js 启动时调用，重复调用会重复注册，故只调一次）。
   * 监听两种触发源：
   *   · ResizeObserver 观察 #rs-mdi 尺寸变化（拖动分隔条、切换视图使 MDI 变宽变窄）；
   *   · window resize（浏览器窗口本身缩放）。
   * 两者都用 debounce(140ms) 包装，避免拖动过程中每帧测量。
   * @returns {void}
   */
  function init() {
    if (window.ResizeObserver) {
      var ro = new ResizeObserver(RSUtil.debounce(function () { scheduleAll(document.getElementById('rs-mdi')); }, 140));
      var mdi = document.getElementById('rs-mdi');
      if (mdi) ro.observe(mdi);
    }
    window.addEventListener('resize', RSUtil.debounce(function () { scheduleAll(document.getElementById('rs-mdi')); }, 140));
  }

  /* 对外：init 装监听；schedule/scheduleAll 供视图渲染后主动排期 */
  return { init: init, schedule: schedule, scheduleAll: scheduleAll };
})();
