/* ============================================================================
   pager.js —— 视图内分页（把"要滚很久"的长页面切成 第 1/2/3 页）
   ----------------------------------------------------------------------------
   为什么不做滚动加载：这是本地工作台，数据全在内存里，读者的真实痛点是
   "一屏看不完、又不想一直滚"，分页比无限滚动更符合"查表"的心智。

   规则：
     · 只对**视图根节点的直接子块**分页（标题 + 卡片 + 表格 = 一个块），
       不拆开"标题 + 它的图"，避免翻页后标题和图分家；
     · 每页高度上限 ~880px（按 1000px 视口留出工具条/状态栏）；
       单个块本身超过上限时独占一页（不硬切，切了反而看不懂）；
     · 分页只加 display:none，**不移动 DOM**：各视图的节点引用、
       TableFit 的列宽测量、ECharts 实例都仍然有效；
     · 翻页后调一次 RSChart2.resizeAll()，让被隐藏过的 canvas 重新量尺寸；
     · 只有 ≥2 页时才显示翻页条；页面滚动位置在翻页后回到顶部。
   ============================================================================ */
window.RSPager = (function () {

  var PAGE_MAX = 880;        // 单页高度上限（px）
  var state = { pages: [], cur: 1, host: null, bar: null };

  /** 页条：第 1 2 3 … 页 + 上一页/下一页 */
  function makeBar(total) {
    var bar = document.createElement('div');
    bar.className = 'pg-bar';
    bar.innerHTML = '<button class="pg-btn" data-pg="prev" type="button">上一页</button>' +
      '<span class="pg-nums"></span>' +
      '<button class="pg-btn" data-pg="next" type="button">下一页</button>' +
      '<span class="pg-meta"></span>';
    var nums = bar.querySelector('.pg-nums');
    for (var i = 1; i <= total; i++) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'pg-btn pg-num';
      b.setAttribute('data-pg', String(i));
      b.textContent = String(i);
      nums.appendChild(b);
    }
    bar.addEventListener('click', function (e) {
      var t = e.target.closest('.pg-btn');
      if (!t) return;
      var k = t.getAttribute('data-pg');
      if (k === 'prev') go(state.cur - 1);
      else if (k === 'next') go(state.cur + 1);
      else go(Number(k));
    });
    return bar;
  }

  /** 切页：隐藏其它页的块，同步按钮态，重排隐藏过的图表 */
  function go(n) {
    var total = state.pages.length;
    if (!total) return;
    n = Math.max(1, Math.min(total, n));
    state.cur = n;
    var keep = state.pages[n - 1] || {};
    for (var i = 0; i < state.pages.length; i++) {
      state.pages[i].items.forEach(function (el) { el.style.display = keep.items.indexOf(el) >= 0 ? '' : 'none'; });
    }
    if (state.bar) {
      Array.prototype.forEach.call(state.bar.querySelectorAll('.pg-num'), function (b) {
        b.classList.toggle('on', Number(b.getAttribute('data-pg')) === n);
      });
      var prev = state.bar.querySelector('[data-pg="prev"]');
      var next = state.bar.querySelector('[data-pg="next"]');
      if (prev) prev.disabled = n <= 1;
      if (next) next.disabled = n >= total;
      var meta = state.bar.querySelector('.pg-meta');
      if (meta) meta.textContent = '第 ' + n + ' / ' + total + ' 页';
    }
    var sc = state.host && state.host.scrollParent;
    if (sc) sc.scrollTop = 0;
    // 被 display:none 期间 ECharts 拿不到尺寸，显示后必须重算
    if (window.RSChart2 && RSChart2.resizeAll) setTimeout(function () { RSChart2.resizeAll(); }, 30);
  }

  /**
   * 给一个视图根节点建立分页。
   * @param {HTMLElement} viewEl 视图根（`#view-xxx`）
   * @param {HTMLElement} pane 所在的 .mpane（用于滚动复位）
   * @returns {void}
   */
  function build(viewEl, pane) {
    clear(viewEl);
    if (!viewEl || !viewEl.children.length) return;
    // 找滚动容器：视图根通常在一个 overflow:auto 的 .mdi-body 里
    var sc = viewEl.closest('.mdi-body') || viewEl.closest('.mpane') || null;
    viewEl.scrollParent = sc;

    var pages = [], cur = { items: [], h: 0 };
    Array.prototype.forEach.call(viewEl.children, function (el) {
      if (el.classList.contains('pg-bar')) return;
      // <details> 抽屉里的内容不算高度（收起时约 40px，展开后是读者自己选的）
      var h = el.offsetHeight || 0;
      if (cur.h > 0 && cur.h + h > PAGE_MAX) { pages.push(cur); cur = { items: [], h: 0 }; }
      cur.items.push(el);
      cur.h += h;
    });
    if (cur.items.length) pages.push(cur);
    if (pages.length < 2) return;           // 一页能装下就不加翻页条

    state.pages = pages; state.host = viewEl;
    var bar = makeBar(pages.length);
    viewEl.appendChild(bar);
    state.bar = bar;
    go(1);
  }

  /** 清掉旧翻页条并恢复所有块可见（切视图时调用） */
  function clear(viewEl) {
    var root = viewEl || state.host;
    if (!root) return;
    if (state.pages.length) {
      state.pages.forEach(function (p) { p.items.forEach(function (el) { el.style.display = ''; }); });
    }
    var old = root.querySelector(':scope > .pg-bar');
    if (old) old.remove();
    state.pages = []; state.cur = 1; state.bar = null; state.host = null;
  }

  return { build: build, clear: clear, go: go };
})();
