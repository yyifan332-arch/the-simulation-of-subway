# -*- coding: utf-8 -*-
"""
orbit_smoke.py —— ORBIT 13 视图冒烟探针（无头 Edge + 自研 CDP）

用法：
    python tools/orbit_smoke.py                     # 自己拉起无头 Edge（端口 9444）
    python tools/orbit_smoke.py --attach 9444       # 复用已启动的 Edge
    python tools/orbit_smoke.py --base http://127.0.0.1:5010 --shot docs_shots_smoke

检查项（每个视图，**每个视图一个新标签页**，避免上一屏的图表/定时器互相干扰）：
    · data-manifest-missing / data-manifest-ok
    · window.__ORBIT_ERRS（脚本错误）
    · #canvas 内是否出现 .page 与 .pane
    · 是否命中“渲染失败 / 视图未装配 / 模块未装配”
    · 画布数量（有图表的视图应 >0）
退出码：全部通过 0，否则 1。
"""
import argparse
import base64
import json
import os
import sys
import tempfile
import time
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import edge_cdp  # noqa: E402

EDGE_CANDIDATES = [
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
]

ROUTES = [
    ("observe", "overview"), ("observe", "timetable"), ("observe", "congestion"),
    ("flow", "demand"), ("flow", "station"),
    ("simulate", "scenario"), ("simulate", "jobs"), ("simulate", "compare"), ("simulate", "diagnostics"),
    ("algo", "experiment"), ("algo", "dataset"),
    ("data", "pipeline"), ("data", "spec"),
]

PROBE = r"""
(function () {
  var cv = document.querySelector('#canvas');
  var empty = cv ? cv.querySelector('.empty') : null;
  return JSON.stringify({
    errs: (window.__ORBIT_ERRS || []).join(' | '),
    missing: document.documentElement.getAttribute('data-manifest-missing') || '',
    view: document.body.getAttribute('data-view') || '',
    page: !!document.querySelector('#canvas .page'),
    panes: document.querySelectorAll('#canvas .pane').length,
    canvases: document.querySelectorAll('#canvas canvas').length,
    emptyText: empty ? (empty.innerText || '').slice(0, 140) : ''
  });
})()
"""


def find_edge():
    for p in EDGE_CANDIDATES:
        if os.path.isfile(p):
            return p
    raise SystemExit("未找到 Edge/Chrome 可执行文件")


def close_tab(port, tab_id):
    try:
        urllib.request.urlopen("http://127.0.0.1:%d/json/close/%s" % (port, tab_id), timeout=5).read()
    except Exception:                                            # noqa: BLE001
        pass


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://127.0.0.1:5010")
    ap.add_argument("--port", type=int, default=9444)
    ap.add_argument("--attach", type=int, default=0, help="复用已启动的 DevTools 端口")
    ap.add_argument("--wait", type=float, default=2.6)
    ap.add_argument("--shot", default="")
    args = ap.parse_args()

    port = args.attach or args.port
    if not args.attach:
        profile = tempfile.mkdtemp(prefix="orbit_smoke_")
        edge_cdp.launch_edge(find_edge(), port, profile, start_url="about:blank", headed=False)

    fails = []
    print("%-22s %-4s %-5s %-6s %-5s %s" % ("route", "page", "pane", "canvas", "err", "note"))
    for board, lens in ROUTES:
        url = "%s/#/%s/%s" % (args.base, board, lens)
        try:
            tab = edge_cdp.new_tab(port, args.base + "/")
            cdp = edge_cdp.ReconnectingCDP(tab["webSocketDebuggerUrl"])
            cdp.call("Page.enable")
            cdp.call("Runtime.enable")
            # 等首屏渲染完成后再改路由：boot 结束时会 Router.sync() 回写 hash，
            # 过早设置会被它覆盖（表现为“路由不符:observe-overview”）。
            for _ in range(40):
                time.sleep(0.25)
                try:
                    if cdp.eval("!!document.querySelector('#canvas .page')", timeout=5):
                        break
                except Exception:
                    pass
            cdp.eval("location.hash = %s" % json.dumps("#/" + board + "/" + lens))
            time.sleep(args.wait)
            d = json.loads(cdp.eval(PROBE, timeout=10))
        except Exception as e:                                   # noqa: BLE001
            fails.append((board, lens, "probe: %s" % e))
            print("%-22s %-4s %-5s %-6s %-5s %s" % (board + "/" + lens, "?", "?", "?", "?", "探针失败 %s" % e))
            continue

        note = []
        if not d["page"]:
            note.append("无 .page")
        if d["missing"]:
            note.append("缺模块:" + d["missing"])
        if d["errs"]:
            note.append("JS:" + d["errs"][:100])
        if "渲染失败" in d["emptyText"] or "未装配" in d["emptyText"]:
            note.append("空壳:" + d["emptyText"][:60])
        if d["view"] != "%s-%s" % (board, lens):
            note.append("路由不符:" + d["view"])
        if note:
            fails.append((board, lens, "; ".join(note)))
        print("%-22s %-4s %-5d %-6d %-5s %s" % (
            board + "/" + lens, "Y" if d["page"] else "N", d["panes"], d["canvases"],
            "Y" if d["errs"] else "-", "; ".join(note)[:140]))

        if args.shot:
            os.makedirs(args.shot, exist_ok=True)
            try:
                shot = cdp.call("Page.captureScreenshot", {"format": "png"}, timeout=20)
                with open(os.path.join(args.shot, "%s_%s.png" % (board, lens)), "wb") as f:
                    f.write(base64.b64decode(shot["data"]))
            except Exception as e:                               # noqa: BLE001
                print("  截图失败:", e)
        close_tab(port, tab["id"])

    print("")
    if fails:
        print("FAIL %d/%d" % (len(fails), len(ROUTES)))
        for f in fails:
            print("  - %s/%s: %s" % f)
        return 1
    print("PASS %d/%d 视图" % (len(ROUTES), len(ROUTES)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
