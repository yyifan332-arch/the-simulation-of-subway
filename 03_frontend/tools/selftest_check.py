# -*- coding: utf-8 -*-
"""
selftest_check.py —— 跑项目自带的两套自检并打印结论。

  ?clicktest=1  导航链路 + 命中检测（页面会把 JSON 写进 <pre id="rs-clicktest">）
  ?selftest=1   布局自检（分隔条可拖动，结果写进 <pre id="rs-selftest">）

用法:
    python tools/selftest_check.py [--base http://127.0.0.1:5015]
"""
import argparse
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import edge_cdp as ecd

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

EDGE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"


def run_one(base, port, mode, pre_id, wait, profile):
    proc = ecd.launch_edge(EDGE, port, os.path.join(os.environ["TEMP"], profile),
                           start_url="about:blank", headed=False, size="1680,1050")
    try:
        ecd.wait_devtools(port, 40)
        url = base + "/?" + mode
        tab = ecd.new_tab(port, url)
        cdp = ecd.CDP(tab["webSocketDebuggerUrl"], timeout=120)
        cdp.call("Runtime.enable")
        cdp.call("Page.navigate", {"url": url})
        time.sleep(wait)
        r = cdp.call("Runtime.evaluate", {"expression":
            "(function(){var p=document.getElementById('%s');return p?p.textContent:'(missing)';})()" % pre_id,
            "returnByValue": True})
        return r["result"].get("value")
    finally:
        try:
            import subprocess
            subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"], capture_output=True)
        except Exception:
            pass


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://127.0.0.1:5015")
    a = ap.parse_args()

    click = run_one(a.base, 9350, "clicktest=1", "rs-clicktest", 8.0, "_st_click")
    print("CLICKTEST:", str(click)[:1200])
    try:
        j = json.loads(click)
        bad = [x for x in j.get("tabs", []) + j.get("menu", []) if not x.get("clickOK")]
        print("  navFail(tabs+menu) =", len(bad))
    except Exception:
        print("  （无法解析 JSON，见上一行原文）")

    lay = run_one(a.base, 9351, "selftest=1", "rs-selftest", 9.0, "_st_layout")
    txt = str(lay)
    try:
        j = json.loads(txt)
        s = j.get("summary", {})
        print("SELFTEST summary:", s)
        for g in j.get("groups", []):
            if not g.get("pass"):
                print("  FAIL", g.get("key"), g.get("why"), g.get("warn"))
    except Exception:
        print("SELFTEST:", txt[:600])
    return 0


if __name__ == "__main__":
    sys.exit(main())
