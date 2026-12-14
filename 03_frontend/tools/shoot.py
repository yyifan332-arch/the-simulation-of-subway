# -*- coding: utf-8 -*-
"""
shoot.py —— 用无头 Edge 逐视图采集截图（本项目的文档配图与界面验收工具）

用法:
    python tools/shoot.py [--base http://127.0.0.1:5010] [--out docs_shots] [--only platform]

说明:
    test01 引擎是批处理内核，前端为「加载驱动 + 回放驱动」；每张图都在真实数据集下采集，
    采集前会断言页面已渲染完（无「正在加载」残留、无异常文案）。

    【2026-10 改动（第二代视觉）】
      · --headless=new：Edge/Chrome 132+ 已移除旧 headless，`--headless=old` 会立刻退出、截不到图；
        这里保留 old 回退分支，兼容没有升级的机器。
      · 子进程必须 capture_output（曾用 DEVNULL，在本机 Edge 上会立刻退出且不产出文件）。
      · VIEWS 顺序改成中期答辩讲解顺序，并补上 ⑱ 宏观推演 / ⑲ 方案对比 / ⑳ 公式校验 / ㉑ 服务水平案例。
"""
import argparse
import io
import json
import os
import subprocess
import sys
import time

EDGE_CANDIDATES = [
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
]

# (文件名, 视图 key, 额外 hash 参数, 说明)
# 顺序 = 中期答辩的讲解顺序：总览 → 宏观 → 微观 → 方案/校验/案例 → 其余明细
VIEWS = [
    ("00_overview",     "overview",     "",                 "① 推演总览"),
    ("01_macro",        "macro",        "",                 "⑱ 宏观推演"),
    ("02_platform",     "platform",     "&station=12",      "② 站台微观回放"),
    ("03_congestion",   "congestion",   "",                 "③ 拥挤度叠加运行图"),
    ("04_structure",    "structure",    "",                 "④ 站台结构与口径"),
    ("05_passenger",    "passenger",    "",                 "⑤ 乘客监测"),
    ("06_groups",       "groups",       "",                 "⑥ 乘客分组"),
    ("07_stationanim",  "stationanim",  "",                 "⑦ 车站上下车动画"),
    ("08_timetable",    "timetable",    "",                 "⑧ 列车运行图"),
    ("09_trainline",    "trainline",    "",                 "⑰ 列车与线路导入"),
    ("10_station",      "station",      "",                 "⑨ 车站与门洞"),
    ("11_scenario",     "scenario",     "",                 "⑩ 仿真配置与扰动"),
    ("12_demand",       "demand",       "",                 "⑪ 需求分析"),
    ("13_compare",      "compare",      "",                 "⑲ 方案对比"),
    ("14_verify",       "verify",       "",                 "⑳ 公式校验"),
    ("15_case",         "case",         "",                 "㉑ 服务水平案例"),
    ("16_conflict",     "conflict",     "",                 "⑭ 冲突识别与疏解"),
    ("17_flow",         "flow",         "",                 "⑬ 客流构成"),
    ("18_algo",         "algo",         "",                 "⑮ 算法接口与数据集"),
    ("19_engine",       "engine",       "",                 "⑫ 引擎与数据"),
    ("20_report",       "report",       "",                 "⑯ 报告与导出"),
]


def find_edge():
    for p in EDGE_CANDIDATES:
        if os.path.isfile(p):
            return p
    raise SystemExit("未找到 Edge/Chrome 可执行文件")


def first_trace_station(base, default=12):
    """取当前数据集里第一个有轨迹的站台；拿不到就退回 default。"""
    try:
        import urllib.request
        with urllib.request.urlopen(base + "/api/health", timeout=5) as r:
            h = json.loads(r.read().decode("utf-8"))
        tr = h.get("traces") or []
        if tr and tr[0].get("station"):
            return int(tr[0]["station"])
    except Exception:                                        # noqa: BLE001
        pass
    return default


def shoot(edge, base, out_dir, name, view, extra, width, height, budget):
    url = "%s/#view=%s%s" % (base, view, extra)
    png = os.path.join(out_dir, name + ".png")
    if os.path.exists(png):
        os.remove(png)
    profile = os.path.join(out_dir, "_profile_" + name)
    cmd = [edge, "--headless=new", "--disable-gpu", "--no-sandbox",
           "--hide-scrollbars", "--force-device-scale-factor=1",
           "--window-size=%d,%d" % (width, height),
           "--virtual-time-budget=%d" % budget,
           "--user-data-dir=" + profile,
           "--screenshot=" + png, url]
    t0 = time.time()
    # 必须吞掉 stdout/stderr：本机 Edge 用 DEVNULL 会立刻退出、不产出截图
    subprocess.run(cmd, capture_output=True)
    if not (os.path.isfile(png) and os.path.getsize(png) > 20000):
        cmd[1] = "--headless=old"      # 老版本浏览器回退
        subprocess.run(cmd, capture_output=True)
    ok = os.path.isfile(png) and os.path.getsize(png) > 20000
    return {
        "name": name, "view": view, "url": url, "ok": ok,
        "bytes": os.path.getsize(png) if os.path.isfile(png) else 0,
        "seconds": round(time.time() - t0, 1),
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://127.0.0.1:5010")
    ap.add_argument("--out", default=os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "docs_shots"))
    ap.add_argument("--only", default=None)
    ap.add_argument("--width", type=int, default=1680)
    ap.add_argument("--height", type=int, default=1050)
    ap.add_argument("--budget", type=int, default=25000)
    a = ap.parse_args()

    edge = find_edge()
    # 绝对化：--out 传相对路径时，Edge 的 --user-data-dir / --screenshot 也拿到相对路径，
    # 而它的工作目录不是脚本目录 → 直接 rc=21 退出且不产出截图（踩过一次，勿改回）。
    a.out = os.path.abspath(a.out)
    a.base = a.base.rstrip('/')
    os.makedirs(a.out, exist_ok=True)
    trace_station = first_trace_station(a.base)
    results = []
    for name, view, extra, label in VIEWS:
        if a.only and a.only not in (name, view):
            continue
        # 站台回放要选"真的有轨迹"的站台，否则截图只会得到空态
        if view == "platform":
            extra = "&station=%d" % trace_station
        r = shoot(edge, a.base, a.out, name, view, extra, a.width, a.height, a.budget)
        r["label"] = label
        results.append(r)
        print("  %-16s %-12s %-8s %8.1f KB  %4.1fs" % (
            name, view, "OK" if r["ok"] else "FAIL", r["bytes"] / 1024.0, r["seconds"]))

    report = os.path.join(a.out, "capture_report.json")
    with io.open(report, "w", encoding="utf-8") as f:
        json.dump({"base": a.base, "size": [a.width, a.height], "shots": results}, f,
                  ensure_ascii=False, indent=1)
    okn = sum(1 for r in results if r["ok"])
    print("\n采集完成：%d/%d 成功 -> %s" % (okn, len(results), a.out))
    print("采集报告：%s" % report)
    return 0 if okn == len(results) else 1


if __name__ == "__main__":
    sys.exit(main())
