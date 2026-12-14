/* ============================================================================
   ui/drawer.js —— 通用右侧抽屉（导出中心 / 口径 / 详情复用）
   ========================================================================== */
(function () {
  'use strict';
  var OR = window.OR, U = OR.U;
  var DR = OR.ui.drawer = {};
  var mask, panel, bodyEl, footEl, titleEl, subEl;

  function ensure() {
    if (panel) return;
    mask = document.createElement('div');
    mask.className = 'drawer-mask';
    mask.id = 'drawerMask';
    panel = document.createElement('aside');
    panel.className = 'drawer';
    panel.id = 'drawer';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.innerHTML =
      '<div class="drawer-h"><b id="drawerTitle"></b><span class="s" id="drawerSub"></span>' +
        '<button class="icon-btn" data-drawer-close style="margin-left:auto">✕</button></div>' +
      '<div class="drawer-b" id="drawerBody"></div>' +
      '<div class="drawer-f" id="drawerFoot"></div>';
    document.body.appendChild(mask);
    document.body.appendChild(panel);
    bodyEl = panel.querySelector('#drawerBody');
    footEl = panel.querySelector('#drawerFoot');
    titleEl = panel.querySelector('#drawerTitle');
    subEl = panel.querySelector('#drawerSub');
    mask.addEventListener('click', DR.close);
    panel.querySelector('[data-drawer-close]').addEventListener('click', DR.close);
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && panel.classList.contains('open')) { e.stopPropagation(); DR.close(); }
    }, true);
  }

  DR.open = function (o) {
    ensure();
    titleEl.textContent = o.title || '';
    subEl.textContent = o.sub || '';
    bodyEl.innerHTML = o.body || '';
    footEl.innerHTML = o.foot || '';
    mask.classList.add('open');
    panel.classList.add('open');
    if (o.onMount) o.onMount(bodyEl, footEl);
  };

  DR.close = function () {
    if (!panel) return;
    mask.classList.remove('open');
    panel.classList.remove('open');
  };

  DR.isOpen = function () { return !!(panel && panel.classList.contains('open')); };
})();
