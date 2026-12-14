#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""ORBIT maturity smoke check for the current web/next frontend.

The Flask server is expected to already run on TF_PORT (default 5010).
This script verifies the P0 time/speed/platform contract and the page-level
business capability labels without modifying the application.
"""

import json
import os
import sys
from urllib.parse import urlsplit

from playwright.sync_api import sync_playwright


BASE = os.environ.get("TF_BASE", "http://127.0.0.1:5010")
SHOTS = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
                     "docs_shots_orbit_maturity")


def main():
    os.makedirs(SHOTS, exist_ok=True)
    checks = []
    console_errors = []
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)

        page = browser.new_page(viewport={"width": 1366, "height": 768})
        page.on("console", lambda msg: console_errors.append({
            "type": msg.type, "text": msg.text
        }) if msg.type == "error" else None)
        page.goto(f"{BASE}/#/observe/overview?t=1200&pause=1", wait_until="networkidle")
        page.wait_for_selector("#viewContent > *")

        labels = [b.inner_text().strip() for b in page.locator("#speed button").all()]
        expected = ["1×", "5×", "10×", "50×", "200×", "1000×", "2000×", "全速"]
        checks.append({"name": "speed labels", "ok": labels == expected,
                       "actual": labels, "expected": expected})

        basis_count = page.locator(".basis-btn").count()
        checks.append({"name": "view basis button", "ok": basis_count >= 1, "actual": basis_count})

        page.locator('[data-speed="2000"]').click()
        checks.append({"name": "2000x selected",
                       "ok": "on" in page.locator('[data-speed="2000"]').get_attribute("class")})
        page.locator('[data-speed="max"]').click()
        checks.append({"name": "max speed selected",
                       "ok": "on" in page.locator('[data-speed="max"]').get_attribute("class")
                       and page.evaluate("() => window.OR.S.speedMode === 'max'")})
        page.locator('[data-speed="2000"]').click()

        turn_time = page.evaluate(
            "() => {let best=null; const actual=window.OR.S.actualById||{};"
            "for(const id in actual){const p=actual[id]; if(!p||!p.stops||!p.stops.length)continue;"
            "const last=p.stops[p.stops.length-1]; if(last.arrive==null)continue;"
            "if(!best||last.arrive<best.arrive)best=last;} return best?Math.round(best.arrive+(best.depart-best.arrive)*.6):3600;}")
        page.evaluate("location.hash = '#/observe/overview?t=' + {} + '&pause=1'".format(turn_time))
        page.wait_for_function("() => document.querySelector('.ops-frame-chip')")
        checks.append({"name": "ops frame chip", "ok": "快照 T+" in page.locator(".ops-frame-chip").inner_text(),
                       "actual": page.locator(".ops-frame-chip").inner_text()})
        checks.append({"name": "ops frame chip fast at 2000x",
                       "ok": "fast" in page.locator(".ops-frame-chip").get_attribute("class"),
                       "actual": page.locator(".ops-frame-chip").get_attribute("class")})
        page.screenshot(path=os.path.join(SHOTS, "ops_turnback_1366.png"))

        hold_time = page.evaluate(
            "() => {const trains=window.OR.S.trains||[];"
            "for(let i=0;i<trains.length;i++){const tr=trains[i];"
            "const p=window.OR.S.actualById&&window.OR.S.actualById[tr.trainID];"
            "if(!p||!p.stops||!p.stops.length)continue;"
            "const last=p.stops[p.stops.length-1];"
            "for(let t=last.depart+1;t<=last.depart+180;t++){"
            "const s=window.OR.charts.ops.state(tr,t);"
            "if(s&&s.state==='turnback-hold')return t;}}return null;}")
        checks.append({"name": "turnback hold state exists", "ok": hold_time is not None,
                       "actual": hold_time})
        if hold_time is not None:
            page.evaluate("location.hash = '#/observe/overview?t=' + {} + '&pause=1'".format(hold_time))
            page.wait_for_function("() => document.querySelector('.ops-frame-chip')")
            page.screenshot(path=os.path.join(SHOTS, "ops_turnback_hold_1366.png"))

        overflow = page.evaluate(
            "() => ({sw:document.documentElement.scrollWidth, iw:window.innerWidth})")
        checks.append({"name": "no horizontal overflow 1366", "ok": overflow["sw"] <= overflow["iw"] + 1,
                       "actual": overflow})

        page.evaluate("location.hash = '#/explain/platform?station=5&t=1000&pause=1'")
        page.wait_for_function("() => document.querySelector('#platCanvasHost canvas')")
        page.wait_for_timeout(400)
        actual_url = page.url
        checks.append({"name": "platform keeps t=1000", "ok": "t=1000" in urlsplit(actual_url).fragment,
                       "actual": actual_url})
        overlay = page.locator("#platDomainOverlay")
        checks.append({"name": "before-window overlay", "ok": "show" in overlay.get_attribute("class")
                       and "早于轨迹窗口" in overlay.inner_text(), "actual": overlay.inner_text()[:160]})
        page.locator('[data-plat-jump]').click()
        page.wait_for_function("() => !document.querySelector('#platDomainOverlay').classList.contains('show')")
        checks.append({"name": "jump to trace start",
                       "ok": "早于轨迹窗口" not in overlay.inner_text() and "show" not in overlay.get_attribute("class"),
                       "actual": overlay.inner_text()[:80]})

        hud = page.evaluate(
            "() => {const h=document.querySelector('.plat-hudbar');"
            "if(!h)return null;return {client:h.clientWidth,scroll:h.scrollWidth};}")
        checks.append({"name": "platform hud fits 1366", "ok": bool(hud and hud["scroll"] <= hud["client"] + 1),
                       "actual": hud})

        page.evaluate("location.hash = '#/explain/platform?station=5&t=5495&pause=1'")
        page.wait_for_function("() => document.querySelector('#platCanvasHost canvas')")
        page.wait_for_timeout(400)
        overlay = page.locator("#platDomainOverlay")
        checks.append({"name": "after-window overlay", "ok": "show" in overlay.get_attribute("class")
                       and "已越过轨迹终点" in overlay.inner_text(), "actual": overlay.inner_text()[:160]})
        page.screenshot(path=os.path.join(SHOTS, "platform_after_window_1366.png"))

        page.evaluate("location.hash = '#/observe/overview?t=1200&pause=1'")
        page.wait_for_function("() => document.querySelector('#viewContent > *')")
        page.screenshot(path=os.path.join(SHOTS, "overview_business_1366.png"))

        page.set_viewport_size({"width": 843, "height": 929})
        page.evaluate("location.hash = '#/explain/platform?station=5&t=4200&pause=1'")
        page.wait_for_function("() => document.querySelector('#platCanvasHost canvas')")
        page.wait_for_timeout(300)
        overflow = page.evaluate(
            "() => ({sw:document.documentElement.scrollWidth, iw:window.innerWidth})")
        checks.append({"name": "no horizontal overflow 843", "ok": overflow["sw"] <= overflow["iw"] + 1,
                       "actual": overflow})
        page.screenshot(path=os.path.join(SHOTS, "platform_inside_843.png"))

        page.set_viewport_size({"width": 1366, "height": 768})
        page.evaluate("location.hash = '#/observe/overview?t=1200&pause=1'")
        page.wait_for_function("() => document.querySelector('#viewContent > *')")

        routes = [
            ("observe", "overview"), ("observe", "network"),
            ("explain", "demand"), ("explain", "platform"),
            ("simulate", "scenario"), ("simulate", "runs"), ("simulate", "diagnostics"),
            ("system", "pipeline"), ("system", "assets"), ("system", "api"),
            ("system", "algo"),
        ]
        for board, lens in routes:
            page.evaluate("location.hash = '#/{}/{}/?t=4200&pause=1'".format(board, lens))
            page.wait_for_timeout(120)
            count = page.locator(".basis-btn").count()
            checks.append({"name": f"basis button {board}/{lens}", "ok": count >= 1,
                           "actual": count})
            overflow = page.evaluate(
                "() => ({sw:document.documentElement.scrollWidth, iw:window.innerWidth})")
            checks.append({"name": f"no overflow {board}/{lens}",
                           "ok": overflow["sw"] <= overflow["iw"] + 1,
                           "actual": overflow})

        page.evaluate("location.hash = '#/simulate/scenario?t=4200&pause=1'")
        page.wait_for_function("() => document.querySelector('#viewContent > *')")
        page.locator('[data-act="intervene"]').click()
        page.wait_for_selector("#inspector.intervention-open")
        checks.append({"name": "intervention default value label",
                       "ok": "启动默认值" in page.locator(".iv-original").inner_text(),
                       "actual": page.locator(".iv-original").inner_text()})

        browser.close()

    result = {
        "ok": all(c["ok"] for c in checks),
        "checks": checks,
        "consoleErrors": console_errors,
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result["ok"] and not console_errors else 1


if __name__ == "__main__":
    sys.exit(main())
