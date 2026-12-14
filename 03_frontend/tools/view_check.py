# -*- coding: utf-8 -*-
"""
_check_views.py —— 轻量巡检：逐个视图导航，收集 console 错误 / 未捕获异常 / 面板是否为空。

用法:
    python tools/_check_views.py [--base http://127.0.0.1:5015] [--only macro,compare]

比 edge_verify.py 轻：只开一个无头页（CDP），用 RSApp.navigate() 切视图，
每次等待一段时间后读取 #view-<key> 的文本长度与可见高度，并抓 Runtime 异常。
"""
import argparse
import json
import os
import sys
import time

# Windows 控制台默认 GBK，打印 R² / 中文数字会抛 UnicodeEncodeError；统一转 UTF-8
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import edge_cdp as ecd

EDGE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
VIEWS = ["overview", "macro", "platform", "congestion", "structure", "passenger", "groups",
         "stationanim", "timetable", "trainline", "station", "scenario", "demand",
         "compare", "verify", "case", "conflict", "flow", "algo", "engine", "report"]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://127.0.0.1:5015")
    ap.add_argument("--only", default=None)
    ap.add_argument("--port", type=int, default=9340)
    a = ap.parse_args()
    keys = a.only.split(",") if a.only else VIEWS

    proc = ecd.launch_edge(EDGE, a.port, os.path.join(os.environ["TEMP"], "_chk_views"),
                           start_url="about:blank", headed=False, size="1680,1050")
    try:
        ecd.wait_devtools(a.port, 40)
        tab = ecd.new_tab(a.port, a.base + "/#view=macro")
        cdp = ecd.CDP(tab["webSocketDebuggerUrl"], timeout=90)
        cdp.call("Runtime.enable")
        cdp.call("Page.enable")
        # 不调 Emulation.setDeviceMetricsOverride：首屏 macro 会在主线程里算热力矩阵，
        # 大任务期间 CDP 调用可能超时；窗口尺寸交给 launch_edge 的 --window-size 即可。
        cdp.call("Page.navigate", {"url": a.base + "/#view=macro"})
        time.sleep(9)
        bad = 0
        for k in keys:
            n0 = len(cdp.exceptions) + len([c for c in cdp.console if c.get("type") == "error"])
            r = cdp.call("Runtime.evaluate", {"expression":
                "RSApp.navigate('%s'); 'ok'" % k, "returnByValue": True})
            time.sleep(2.6)
            expr = ("(function(){var el=document.querySelector('#view-%s');"
                    "if(!el) return 'NO-PANE';"
                    "return JSON.stringify({txt:el.innerText.length,"
                    "h:Math.round(el.getBoundingClientRect().height),"
                    "empty:!!el.querySelector('.empty'),"
                    "chars:(el.innerText||'').slice(0,60)});})()" % k)
            r = cdp.call("Runtime.evaluate", {"expression": expr, "returnByValue": True})
            info = r["result"].get("value")
            n1 = len(cdp.exceptions) + len([c for c in cdp.console if c.get("type") == "error"])
            flag = "OK " if (n1 - n0) == 0 else "ERR"
            if (n1 - n0) != 0 or info == "NO-PANE":
                bad += 1
            print("%-3s %-12s %s" % (flag, k, info))
            if n1 > n0:
                for ex in cdp.exceptions[n0:]:
                    print("      !!", str(ex)[:300])
                for c in [c for c in cdp.console if c.get("type") == "error"][n0:]:
                    print("      !!", str(c.get("args"))[:300])
        print("\n异常视图数:", bad)
        return 1 if bad else 0
    finally:
        # 必须连子进程一起杀：Edge 会派生 10+ 个 renderer/utility 进程，
        # 只 terminate 主进程会留下它们，下一次 CDP 会话就会挂到残留实例上（实测会 90s 超时）。
        try:
            import subprocess
            subprocess.run(["taskkill", "/PID", str(proc.pid), "/T", "/F"],
                           capture_output=True)
        except Exception:
            pass


if __name__ == "__main__":
    sys.exit(main())
