# -*- coding: utf-8 -*-
"""
make_nav_icons.py —— 生成 web/js/navIcons.js（左侧导航的 21 个线性图标）

为什么要有这个脚本：
  导航从"一个汉字"改成"图标 + 全名"后，需要 21 个风格一致的图标。
  手画 SVG 既慢又容易风格漂移，所以统一取开源的 Lucide 图标集
  （MIT/ISC 授权，24×24 线性描边、stroke=currentColor），只抽取 <svg> 内部元素，
  由前端用 currentColor 继承颜色，因此深浅底、选中态都不用改图标本身。

  图标在这里**离线固化**进仓库（生成物是纯 JS 字符串），运行时不依赖网络。

用法（联网时执行一次即可）：
    python tools/make_nav_icons.py
"""
import io
import os
import re
import urllib.request

VERSION = "1.61.0"
BASE = "https://unpkg.com/lucide-static@%s/icons/%%s.svg" % VERSION

# 视图 key → (lucide 图标名, 备选名)。备选用于图标集改名时兜底。
MAP = {
    "overview":   ("layout-dashboard", "grid-2x2"),
    "macro":      ("network", "share-2"),
    "platform":   ("person-standing", "footprints"),
    "congestion": ("gauge", "chart-line"),
    "structure":  ("ruler", "ruler-dimension-line"),
    "passenger":  ("users", "user-round"),
    "groups":     ("boxes", "package"),
    "stationanim": ("train-front", "train"),
    "station":    ("door-open", "map-pin"),
    "timetable":  ("table-2", "table"),
    "trainline":  ("file-input", "file-up"),
    "scenario":   ("sliders-horizontal", "settings-2"),
    "compare":    ("git-compare", "arrow-left-right"),
    "verify":     ("sigma", "check-check"),
    "case":       ("file-text", "clipboard-list"),
    "conflict":   ("triangle-alert", "alert-triangle"),
    "flow":       ("waypoints", "share-2"),
    "algo":       ("cpu", "brain-circuit"),
    "engine":     ("server-cog", "server"),
    "demand":     ("chart-column", "bar-chart-3"),
    "report":     ("file-down", "download"),
}


def fetch(name):
    url = BASE % name
    with urllib.request.urlopen(url, timeout=30) as r:
        return r.read().decode("utf-8")


def inner(svg):
    """取出 <svg> 内部元素，压成一行（保留 path/circle/rect/line 等）。"""
    m = re.search(r"<svg[^>]*>(.*)</svg>", svg, re.S)
    if not m:
        raise ValueError("no svg body")
    body = m.group(1)
    body = re.sub(r"<!--.*?-->", "", body, flags=re.S)
    body = re.sub(r"\s+", " ", body).strip()
    body = body.replace('class="', 'data-c="')     # 去掉 lucide 的 class 属性，避免与项目样式冲突
    return body


def main():
    out = {}
    for key, names in MAP.items():
        body = None
        for n in names:
            try:
                body = inner(fetch(n))
                break
            except Exception as e:                  # noqa: BLE001
                print("  %-12s %-22s 失败：%s" % (key, n, e))
        if body:
            out[key] = body
            print("  %-12s -> %s" % (key, names[0] if body else "?"))
        else:
            out[key] = '<circle cx="12" cy="12" r="8" />'   # 兜底：一个圆
    lines = ['/* ============================================================================',
             '   navIcons.js —— 左侧导航图标（Lucide %s，ISC 授权，离线固化）' % VERSION,
             '   ----------------------------------------------------------------------------',
             '   由 tools/make_nav_icons.py 生成，请勿手改；需要换图标就改那张 MAP 再重跑脚本。',
             '   用法：<svg class="sn-ic" viewBox="0 0 24 24">' + '加上对应字符串' + '</svg>',
             '   ============================================================================ */',
             'window.RS_NAV_ICON = {']
    for k, v in out.items():
        lines.append("  %s: '%s'," % (k, v.replace("'", "\\'")))
    lines.append('};')
    dst = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                       "web", "js", "navIcons.js")
    with io.open(dst, "w", encoding="utf-8", newline="\n") as f:
        f.write("\n".join(lines) + "\n")
    print("已写出", dst, os.path.getsize(dst), "bytes")


if __name__ == "__main__":
    main()
