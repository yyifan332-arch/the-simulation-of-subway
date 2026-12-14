# -*- coding: utf-8 -*-
"""
ui_smoke.py —— 界面冒烟自检（对标上一版前端的 ui_smoke.py）

上一版前端把自检分成 3 类：REST 契约（rest_smoke.py）/ 界面冒烟（ui_smoke.py）/ 引擎口径。
本版此前只有"引擎口径"与截图采集，缺一类**可断言的界面自检**。本工具补上：

对 16 个视图逐个做真实浏览器渲染（无头 Edge/Chrome + --dump-dom），断言

  1. 页面无硬错误标记（视图渲染异常 / 未捕获异常 / HTTP 500 / Uncaught）
  2. 状态栏「错误」计数必须为 0（API.errStat 暴露到界面，见 main.js:updateErrCell）
  3. 当前视图面板已激活且**真的渲染出内容**（不是空面板、不是「正在加载」残留）
  4. 关键 DOM 结构存在（每视图有各自的断言标记）
  5. 可调整面板已接管（.rsplit > 0），且布局自检 fail=0（页面 ?selftest=1 输出）

用法：
    python tools/ui_smoke.py                       # 16 视图
    python tools/ui_smoke.py --only platform       # 单视图排查
    python tools/ui_smoke.py --json out.json       # 另存机读报告
    python tools/ui_smoke.py --budget 45000        # 加大虚拟时间预算（慢机器）

退出码：0 = 全部通过；1 = 有失败。
"""
import argparse
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time

EDGE_CANDIDATES = [
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
]

# (view key, 说明, 关键 DOM 断言)  —— 断言用正则，命中即通过
VIEWS = [
    ("overview",    "① 仿真总览",       [r'class="kpi', r'ana-title']),
    ("platform",    "② 站台微观回放",   [r'<svg', r'rs-pf-']),
    ("congestion",  "③ 拥挤度叠加",     [r'<svg', r'畅通|较忙|拥挤|超饱和']),
    ("structure",   "④ 站台结构与口径", [r'class="tbl"', r'门洞']),
    ("passenger",   "⑤ 乘客监测",       [r'ld-wrap|ld-list|ld-detail']),
    ("groups",      "⑥ 乘客分组",       [r'ana-|tbl']),
    ("stationanim", "⑦ 车站上下车动画", [r'<svg|pf-wrap']),
    ("timetable",   "⑧ 列车运行图",     [r'<path', r'计划线']),
    ("station",     "⑨ 车站与门洞",     [r'<svg|tbl']),
    ("scenario",    "⑩ 仿真配置与扰动", [r'rs-sc-', r'ana-title']),
    ("demand",      "⑪ 需求分析",       [r'ana-|tbl']),
    ("engine",      "⑫ 引擎与数据",     [r'能力|artifact|rs-eg-']),
    ("flow",        "⑬ 客流构成",       [r'ana-|tbl']),
    ("conflict",    "⑭ 冲突识别与疏解", [r'C1|C2|冲突']),
    ("algo",        "⑮ 算法接口",       [r'rs-al-']),
    ("report",      "⑯ 报告与导出",     [r'rs-rp-']),
    ("trainline",   "⑰ 列车与线路导入", [r'rs-tl-', r'ana-title']),
]

# 硬错误标记：出现即视为该视图渲染失败。
# ★ 这里**只放"运行时才会产生的"文案**，不放"可能出现在文档/源码里的"词。
#   实测踩过：原先把「未捕获异常」也列进来，而 index.html 里有一句解释日志区用途的
#   HTML 注释正好含这四个字 —— HTML 注释同样在 dumped DOM 里，于是文档本身被当成错误，
#   新增视图一上来就报"未捕获异常"。要检测的是异常，不是"提到异常的文字"。
HARD_ERROR_PATTERNS = ["视图渲染异常", "HTTP 500", "TypeError", "ReferenceError"]


def find_browser():
    for p in EDGE_CANDIDATES:
        if os.path.isfile(p):
            return p
    for name in ("msedge", "chrome", "chromium", "chromium-browser"):
        p = shutil.which(name)
        if p:
            return p
    return None


def dump_dom(browser, url, budget, profile):
    cmd = [browser, "--headless=old", "--disable-gpu", "--no-sandbox",
           "--window-size=1680,1050",
           "--virtual-time-budget=%d" % budget,
           "--user-data-dir=%s" % profile,
           "--dump-dom", url]
    try:
        p = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, timeout=budget / 1000 + 60)
        return p.stdout.decode("utf-8", "replace")
    except subprocess.TimeoutExpired:
        return ""


def text_of(html):
    """粗略去标签，用于'是否真的渲染出内容'的判断"""
    s = re.sub(r"(?is)<(script|style)[^>]*>.*?</\1>", " ", html)
    s = re.sub(r"(?s)<[^>]+>", " ", s)
    s = re.sub(r"&nbsp;?", " ", s)
    return re.sub(r"\s+", " ", s).strip()


def check_view(browser, base, key, label, asserts, budget, tmproot, with_selftest):
    url = "%s/?%s#view=%s" % (base, "selftest=1" if with_selftest else "", key)
    profile = os.path.join(tmproot, "p_" + key)
    t0 = time.time()
    html = dump_dom(browser, url, budget, profile)
    dt = time.time() - t0

    rec = {"view": key, "label": label, "url": url, "ok": True,
           "ms": round(dt * 1000), "checks": [], "note": ""}

    def add(name, passed, detail=""):
        rec["checks"].append({"name": name, "pass": bool(passed), "detail": detail})
        if not passed:
            rec["ok"] = False

    if not html:
        rec["ok"] = False
        rec["note"] = "浏览器未返回 DOM（超时或启动失败）"
        return rec

    # 1) 硬错误标记
    hits = [p for p in HARD_ERROR_PATTERNS if p in html]
    add("无硬错误标记", not hits, ",".join(hits))

    # 2) 状态栏错误计数必须为 0
    m = re.search(r'id="rs-sb-err"[^>]*>([^<]*)<', html)
    err_txt = (m.group(1).strip() if m else "")
    add("状态栏错误数=0", err_txt == "错误 0", err_txt or "未找到 #rs-sb-err")

    # 3) 当前视图面板已激活且渲染出内容
    #    注意：class 属性在 id 之前（buildPanes 先写 class），属性顺序不能假设，
    #    所以要取"包含该 id 的整个开始标签"来判断 active。
    idx = html.find('id="view-%s"' % key)
    if idx < 0:
        add("视图面板存在", False, "未找到 #view-%s" % key)
    else:
        start = html.rfind("<div", 0, idx)
        end_tag = html.find(">", idx)
        tag = html[start:end_tag + 1] if start >= 0 and end_tag > 0 else ""
        add("视图面板已激活", "active" in tag, tag[:70])
        nxt = html.find('class="mpane', end_tag + 1)
        body = html[end_tag + 1: nxt if nxt > 0 else end_tag + 400000]
        body_txt = text_of(body)
        add("面板已渲染内容", len(body_txt) > 40, "正文字符数=%d" % len(body_txt))
        add("无加载残留", "正在加载" not in body_txt, "")
        for i, pat in enumerate(asserts):
            add("结构断言#%d /%s/" % (i + 1, pat[:22]), re.search(pat, body) is not None)

    # 4) 可调整面板已接管
    n_split = len(re.findall(r'class="rsplit"', html))
    n_group = len(re.findall(r'data-rs-ready="1"', html))
    add("可调整面板已接管", n_split > 0 and n_group > 0, "分隔条=%d 组=%d" % (n_split, n_group))

    # 5) 布局自检（页面 ?selftest=1 的输出）
    if with_selftest:
        sm = re.search(r"SELFTEST\s+groups=(\d+)\s+pass=(\d+)\s+fail=(\d+)", html)
        if sm:
            g, ps, fl = int(sm.group(1)), int(sm.group(2)), int(sm.group(3))
            add("布局自检 fail=0", fl == 0 and g > 0 and ps == g,
                "groups=%d pass=%d fail=%d" % (g, ps, fl))
        else:
            add("布局自检 fail=0", False, "未捕获 SELFTEST 输出")

    return rec


def main():
    # Windows 控制台常是 GBK，中文/符号会炸；统一改成 UTF-8 并容错
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:                                        # noqa: BLE001
        pass

    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default=os.environ.get("TF_BASE", "http://127.0.0.1:5010"))
    ap.add_argument("--only", default="")
    ap.add_argument("--budget", type=int, default=40000, help="虚拟时间预算 ms（默认 40000）")
    ap.add_argument("--json", dest="json_out", default="")
    ap.add_argument("--no-selftest", action="store_true", help="跳过布局自检（更快）")
    args = ap.parse_args()

    browser = find_browser()
    if not browser:
        print("找不到无头浏览器（Edge/Chrome）。可设 EDGE_CANDIDATES 后重试。")
        return 2

    views = VIEWS
    if args.only:
        keys = [k.strip() for k in args.only.split(",")]
        views = [v for v in VIEWS if v[0] in keys]
        if not views:
            print("未知视图：%s（可用：%s）" % (args.only, ",".join(v[0] for v in VIEWS)))
            return 2

    print("=" * 78)
    print("界面冒烟自检  ->  %s" % args.base)
    print("浏览器：%s" % browser)
    print("=" * 78)

    tmproot = tempfile.mkdtemp(prefix="rs_uismoke_")
    results = []
    try:
        for key, label, asserts in views:
            rec = check_view(browser, args.base, key, label, asserts, args.budget,
                            tmproot, not args.no_selftest)
            results.append(rec)
            npass = sum(1 for c in rec["checks"] if c["pass"])
            ntot = len(rec["checks"])
            flag = "OK  " if rec["ok"] else "FAIL"
            print("  %s %-12s %-16s %2d/%2d  %5dms  %s"
                  % (flag, key, label, npass, ntot, rec["ms"], rec["note"]))
            for c in rec["checks"]:
                if not c["pass"]:
                    print("         x %s   %s" % (c["name"], c["detail"]))
    finally:
        shutil.rmtree(tmproot, ignore_errors=True)

    ok = sum(1 for r in results if r["ok"])
    fail = [r for r in results if not r["ok"]]
    total_checks = sum(len(r["checks"]) for r in results)
    passed_checks = sum(sum(1 for c in r["checks"] if c["pass"]) for r in results)

    print("-" * 78)
    print("视图 %d 个：通过 %d，失败 %d ；断言 %d 条：通过 %d"
          % (len(results), ok, len(fail), total_checks, passed_checks))
    if fail:
        print("失败视图：%s" % ", ".join(r["view"] for r in fail))

    if args.json_out:
        with io.open(args.json_out, "w", encoding="utf-8") as f:
            json.dump({"base": args.base, "browser": browser,
                       "views": len(results), "ok": ok, "fail": len(fail),
                       "checks": total_checks, "checksPass": passed_checks,
                       "results": results}, f, ensure_ascii=False, indent=1)
        print("机读报告 -> %s" % args.json_out)

    return 1 if fail else 0


if __name__ == "__main__":
    sys.exit(main())
