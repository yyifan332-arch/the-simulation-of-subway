/* ============================================================================
   ui/kit.js —— 视图层通用 HTML 片段（卡片 / KPI / 徽标 / 图例 / 榜单 / 行）
   约定：只产出字符串，不绑定事件；事件由各 board 用 U.on 代理。
   ========================================================================== */
(function () {
  'use strict';
  var OR = window.OR, U = OR.U;
  var K = OR.ui = OR.ui || {};

  K.pane = function (o) {
    o = o || {};
    var head = '';
    if (o.title || o.k || o.tools) {
      head = '<header class="pane-h">' +
        (o.k ? '<span class="k">' + U.esc(o.k) + '</span>' : '') +
        (o.title ? '<h3>' + U.esc(o.title) + '</h3>' : '') +
        (o.tools ? '<div class="tools">' + o.tools + '</div>' : '') +
      '</header>';
    }
    return '<section class="pane ' + (o.cls || '') + '"' + (o.id ? ' id="' + o.id + '"' : '') + '>' +
      head + '<div class="pane-b ' + (o.pad === false ? 'flush' : '') + '">' + (o.body || '') + '</div></section>';
  };

  K.kpi = function (o) {
    return '<div class="kpi2 ' + (o.cls || '') + '"' + (o.id ? ' id="' + o.id + '"' : '') +
      (o.act ? ' data-act="' + U.esc(o.act) + '"' : '') + '>' +
      '<div class="lab">' + U.esc(o.label) + (o.prov ? OR.prov(o.prov) : '') + '</div>' +
      '<div class="num"><b>' + U.esc(o.value == null ? '—' : o.value) + '</b><span>' + U.esc(o.unit || '') + '</span></div>' +
      '<div class="sub">' + (o.sub || '') + '</div>' +
      (o.spark ? '<div class="kspark" id="' + o.spark + '"></div>' : '') +
    '</div>';
  };

  K.badge = function (level, text) {
    var map = { ok: 'ok', partial: 'partial', todo: 'todo', na: 'na', accent: 'accent' };
    return '<span class="badge ' + (map[level] || 'na') + '">' + U.esc(text) + '</span>';
  };

  K.legend = function (labels) {
    labels = labels || ['畅通', '较忙', '拥挤', '超饱和', '限流'];
    var out = '<div class="legend5">';
    for (var i = 0; i < labels.length; i++) {
      out += '<span class="lg-i"><i class="lg-sw sw' + (i + 1) + '"></i>' + U.esc(labels[i]) + '</span>';
    }
    return out + '</div>';
  };

  K.rankRow = function (o) {
    return '<div class="rank-i l' + (o.level || 1) + '" data-rank="' + U.esc(o.key) + '"' +
      (o.act ? ' data-act="' + U.esc(o.act) + '"' : '') + '>' +
      '<span class="no">' + (o.no || '') + '</span>' +
      '<span class="nm">' + U.esc(o.name) + '</span>' +
      '<span class="val">' + U.esc(o.value) + '</span>' +
      '<span class="lv">' + (o.badge || '') + '</span>' +
    '</div>';
  };

  K.sec = function (text) { return '<div class="sec-title">' + U.esc(text) + '</div>'; };

  K.kv = function (rows) {
    return '<div class="kv">' + rows.map(function (r) {
      return '<span class="k">' + U.esc(r[0]) + '</span><span class="v">' + (r[2] ? r[1] : U.esc(r[1])) + '</span>';
    }).join('') + '</div>';
  };

  K.chips = function (list, current, act) {
    return '<div class="chips">' + list.map(function (c) {
      return '<button class="chip-s ' + (c.has ? 'has' : 'none') + (c.id === current ? ' on' : '') + '"' +
        ' data-' + act + '="' + c.id + '" title="' + U.esc(c.title || c.label) + '">' + U.esc(c.label) + '</button>';
    }).join('') + '</div>';
  };

  K.bytes = U.bytes;
})();
