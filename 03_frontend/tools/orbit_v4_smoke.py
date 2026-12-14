#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""orbit_v4_smoke.py —— ORBIT 推演台重构冒烟与交互断言

前置：本地 ORBIT 已启动（默认 http://127.0.0.1:5010）
用法：python tools/orbit_v4_smoke.py
依赖：playwright（使用系统 Edge；找不到时回退到 Playwright 自带 Chromium）
输出：evidence/v4_smoke_result.json 与关键截图
"""
from __future__ import annotations

import io
import json
import os
import re
import sys
import urllib.request
from pathlib import Path

from playwright.sync_api import sync_playwright

BASE = os.environ.get("ORBIT_BASE", "http://127.0.0.1:5010").rstrip("/")
ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "evidence"
OUT.mkdir(parents=True, exist_ok=True)

VIEWS = [
    ("observe", "overview"),
    ("observe", "network"),
    ("explain", "demand"),
    ("explain", "platform"),
    ("simulate", "scenario"),
    ("simulate", "runs"),
    ("simulate", "diagnostics"),
    ("system", "pipeline"),
    ("system", "assets"),
    ("system", "algo"),
    ("system", "api"),
]
VIEWPORTS = [(1366, 768), (1600, 900), (1920, 1080)]
BANNED = re.compile(
    r"未建模|未采集|能力边界|口径|不支持|无法|不代表|不会|不能|只读|不保证|机制示意|未配置|未应用"
)

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

EDGE_PATHS = [
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
]


def launch(p):
    for edge in EDGE_PATHS:
        if os.path.exists(edge):
            return p.chromium.launch(executable_path=edge, headless=True, args=["--disable-gpu"])
    return p.chromium.launch(headless=True)


def api_keys():
    with urllib.request.urlopen(BASE + "/api/scenario/params", timeout=10) as r:
        data = json.loads(r.read().decode("utf-8"))
    return [p["key"] for p in data.get("params", [])]


def visible_text(page):
    return page.locator("body").inner_text()


def check(condition, label, results, detail=""):
    ok = bool(condition)
    results.append({"check": label, "ok": ok, "detail": detail})
    print(("PASS" if ok else "FAIL"), label, detail)
    return ok


def main():
    results = []
    failures = 0
    with sync_playwright() as p:
        browser = launch(p)
        # ------------------------------------------------------------ 全视图
        for width, height in VIEWPORTS:
            ctx = browser.new_context(viewport={"width": width, "height": height})
            page = ctx.new_page()
            errors = []
            page.on("pageerror", lambda e: errors.append("pageerror: " + str(e)))
            page.on(
                "console",
                lambda m: errors.append("console: " + m.text) if m.type == "error" else None,
            )
            for board, lens in VIEWS:
                errors.clear()
                page.goto(f"{BASE}/#/{board}/{lens}", wait_until="load")
                page.wait_for_timeout(1600)
                dims = page.evaluate(
                    "({sw:document.documentElement.scrollWidth,sh:document.documentElement.scrollHeight,iw:innerWidth,ih:innerHeight})"
                )
                no_scroll = dims["sh"] <= dims["ih"] and dims["sw"] <= dims["iw"]
                failures += 0 if check(no_scroll, f"{width} {board}/{lens} 无页面滚动", results, str(dims)) else 1
                failures += 0 if check(len(errors) == 0, f"{width} {board}/{lens} 无脚本错误", results, "; ".join(errors[:2])) else 1
                if not errors:
                    text = visible_text(page)
                    hits = sorted(set(m.group(0) for m in BANNED.finditer(text)))
                    failures += 0 if check(not hits, f"{width} {board}/{lens} 无防御性文案", results, str(hits)) else 1
                if board == "simulate" and lens == "scenario":
                    failures += 0 if check(page.locator("#sdDeck").count() == 1, f"{width} 推演台已渲染", results) else 1
                    failures += 0 if check(page.locator(".sd-mod").count() == 6, f"{width} 六个场景模块", results) else 1
                    failures += 0 if check(page.locator(".sd-kpi").count() == 5, f"{width} 五个投影指标", results) else 1
                    failures += 0 if check(page.locator("#sdStage svg").count() == 1, f"{width} 线路图已绘制", results) else 1
            ctx.close()

        # ------------------------------------------------------------ 推演台交互
        ctx = browser.new_context(viewport={"width": 1366, "height": 768}, accept_downloads=True)
        page = ctx.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append("pageerror: " + str(e)))
        page.on(
            "console",
            lambda m: errors.append("console: " + m.text) if m.type == "error" else None,
        )
        page.goto(f"{BASE}/#/simulate/scenario", wait_until="load")
        page.wait_for_timeout(1600)
        page.screenshot(path=str(OUT / "v4_scenario_1366.png"))

        # 所有 33 个声明参数都必须在参数橱窗中可达
        rows = set()
        for sec in ("control", "line", "express", "formation", "disturb", "resolve"):
            page.locator(f'[data-sd-mod="{sec}"] [data-sd-open]').first.click()
            page.wait_for_timeout(220)
            if sec == "line":
                page.locator('#sdWindow [data-sd-set="routing"]').nth(1).click()
                page.wait_for_timeout(150)
            if sec == "disturb":
                page.locator('#sdWindow [data-sd-key="interruption"]').check()
                page.locator('#sdWindow [data-sd-key="skipAndEvacuate"]').check()
                page.wait_for_timeout(250)
            for key in page.locator("#sdWindow [data-sd-row]").evaluate_all(
                "els=>els.map(e=>e.getAttribute('data-sd-row'))"
            ):
                rows.add(key)
            if sec == "disturb":
                page.screenshot(path=str(OUT / "v4_param_window_disturb_1366.png"))
            page.keyboard.press("Escape")
            page.wait_for_timeout(160)
        declared = api_keys()
        missing = sorted(set(declared) - rows)
        failures += 0 if check(len(declared) == 33, "接口声明 33 项参数", results, f"count={len(declared)}") else 1
        failures += 0 if check(not missing, "33 项参数全部在橱窗可达", results, str(missing)) else 1

        # 重置，保证下列断言从基线开始
        page.locator("#sdReset").click()
        page.wait_for_timeout(300)
        failures += 0 if check(page.locator("#sdDiffCount").inner_text() == "0", "恢复基线后差异归零", results) else 1

        # 数字输入 -> KPI 联动
        before = page.locator(".sd-kpi-main b").nth(1).inner_text()
        num = page.locator('[data-sd-mod="control"] [data-sd-key="simSeconds"][data-sd-ctl="num"]')
        num.fill("9000")
        num.press("Enter")
        page.wait_for_timeout(350)
        after = page.locator(".sd-kpi-main b").nth(1).inner_text()
        failures += 0 if check(before != after and after == "7.92", "数字输入即时联动指标", results, f"{before} -> {after}") else 1
        failures += 0 if check(page.locator("#sdBoardStat").inner_text().startswith("1 "), "变更计数正确", results) else 1
        page.locator("#sdReset").click()
        page.wait_for_timeout(250)

        # 滑杆拖动联动
        slider = page.locator('[data-sd-mod="formation"] [data-sd-key="formation"][data-sd-ctl="range"]')
        slider.evaluate(
            "el=>{const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;set.call(el,'900');el.dispatchEvent(new Event('input',{bubbles:true}))}"
        )
        page.wait_for_timeout(350)
        form_val = page.evaluate("OR.ScenarioDeck.values().formation")
        cap_text = page.locator(".sd-kpi-main b").nth(1).inner_text()
        failures += 0 if check(form_val == 900, "滑杆输入更新草稿", results, str(form_val)) else 1
        failures += 0 if check(cap_text == "19.08", "滑杆输入联动指标", results, cap_text) else 1
        page.locator("#sdReset").click()
        page.wait_for_timeout(250)

        # 推演 / 回放
        page.locator('[data-sd-mode="replay"]').click()
        page.wait_for_timeout(220)
        lbl = page.locator(".sd-kpi-head em").first.inner_text()
        failures += 0 if check("回放" in lbl, "切换回放模式", results, lbl) else 1
        page.locator('[data-sd-mode="live"]').click()
        page.wait_for_timeout(220)
        lbl = page.locator(".sd-kpi-head em").first.inner_text()
        failures += 0 if check("推演" in lbl, "切换推演模式", results, lbl) else 1

        # 播放 / 暂停
        page.locator("#sdRun").click()
        page.wait_for_timeout(650)
        playing = page.evaluate("OR.S.playing")
        chip = page.locator("#sdLive").inner_text()
        failures += 0 if check(playing and "推演" in chip, "开始推演", results, chip) else 1
        page.locator("#sdRun").click()
        page.wait_for_timeout(250)
        failures += 0 if check(not page.evaluate("OR.S.playing"), "暂停推演", results) else 1

        # 参数橱窗：打开、拖动、Esc
        page.locator('[data-sd-mod="control"] [data-sd-open]').first.click()
        page.wait_for_timeout(220)
        failures += 0 if check("open" in page.locator("#sdWindowMask").get_attribute("class"), "打开参数橱窗", results) else 1
        page.screenshot(path=str(OUT / "v4_param_window_control_1366.png"))
        h = page.locator("#sdWindow .sd-window-h").bounding_box()
        page.mouse.move(h["x"] + 240, h["y"] + 20)
        page.mouse.down()
        page.mouse.move(h["x"] + 280, h["y"] + 56, steps=4)
        page.mouse.up()
        page.wait_for_timeout(160)
        tf = page.locator("#sdWindow").evaluate("el=>el.style.transform")
        failures += 0 if check("translate" in tf, "橱窗可拖动", results, tf) else 1
        page.keyboard.press("Escape")
        page.wait_for_timeout(180)
        failures += 0 if check("open" not in page.locator("#sdWindowMask").get_attribute("class"), "Esc 关闭橱窗", results) else 1

        # 扰动事件在图上形成事件针
        page.locator('[data-sd-mod="disturb"] [data-sd-open]').first.click()
        page.wait_for_timeout(200)
        page.locator('#sdWindow [data-sd-key="interruption"]').check()
        page.wait_for_timeout(250)
        page.keyboard.press("Escape")
        page.wait_for_timeout(200)
        failures += 0 if check(page.locator(".sd-ev-pin").count() >= 1, "事件注入显示在时间轴", results, str(page.locator(".sd-ev-pin").count())) else 1
        page.locator("#sdReset").click()
        page.wait_for_timeout(250)

        # 站台 / 列车交互
        page.locator(".sd-station").nth(4).click(force=True)
        page.wait_for_timeout(220)
        failures += 0 if check(page.locator("#inspector.open").count() == 1, "点击车站打开检视器", results) else 1
        page.locator("[data-i-close]").click()
        page.wait_for_timeout(160)
        page.locator(".sd-train").first.dblclick(force=True)
        page.wait_for_timeout(220)
        failures += 0 if check(page.locator("#inspector.open").count() == 1, "双击列车打开检视器", results) else 1
        page.locator("[data-i-close]").click()
        page.wait_for_timeout(160)

        # 趋势带点击定位时间
        box = page.locator(".sd-trend-hit").bounding_box()
        page.mouse.click(box["x"] + box["width"] * 0.5, box["y"] + box["height"] * 0.5)
        page.wait_for_timeout(250)
        t_mid = page.evaluate("OR.S.t")
        failures += 0 if check(1000 < t_mid < 13000, "点击趋势带定位时间", results, str(t_mid)) else 1

        # 速度滑杆
        speed_idx = page.evaluate("OR.SPEED_OPTIONS.findIndex(s=>+s.value===20)")
        page.locator("#speedRange").evaluate(
            "(el,idx)=>{const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;set.call(el,String(idx));el.dispatchEvent(new Event('input',{bubbles:true}))}",
            speed_idx,
        )
        page.wait_for_timeout(200)
        failures += 0 if check(page.evaluate("OR.S.speed") == 20, "倍速滑杆切换档位", results, page.locator("#speedOut").inner_text()) else 1

        # 时间轴悬停提示
        scr = page.locator("#scrub").bounding_box()
        page.mouse.move(scr["x"] + scr["width"] * 0.5, scr["y"] + scr["height"] / 2)
        page.wait_for_timeout(220)
        tip = page.locator("#scrubTip").inner_text()
        failures += 0 if check(tip.startswith("T+"), "时间轴悬停显示时刻", results, tip) else 1

        # 导出
        with page.expect_download() as dl:
            page.locator("#sdExportBtn").click()
        failures += 0 if check(dl.value.suggested_filename == "orbit-scenario.json", "场景导出", results, dl.value.suggested_filename) else 1

        # 截图与残留检查
        page.locator("#sdReset").click()
        page.wait_for_timeout(250)
        clean = ctx.new_page()
        clean.set_viewport_size({"width": 1600, "height": 900})
        clean.goto(f"{BASE}/#/simulate/scenario", wait_until="load")
        clean.wait_for_timeout(1600)
        clean.wait_for_selector("#sdDeck", timeout=5000)
        state = clean.evaluate("({b:OR.S.board,l:OR.S.lens,hash:location.hash})")
        failures += 0 if check(state["b"] == "simulate" and state["l"] == "scenario",
                               "保存倍速后新标签页保持推演台路由", results, str(state)) else 1
        clean.screenshot(path=str(OUT / "v4_scenario_1600.png"))
        clean.close()
        hits = sorted(set(m.group(0) for m in BANNED.finditer(visible_text(page))))
        failures += 0 if check(not hits, "推演台无防御性文案", results, str(hits)) else 1
        failures += 0 if check(not errors, "交互过程无脚本错误", results, "; ".join(errors[:3])) else 1

        ctx.close()
        browser.close()

    summary = {
        "base": BASE,
        "checks": results,
        "total": len(results),
        "passed": sum(1 for r in results if r["ok"]),
        "failed": sum(1 for r in results if not r["ok"]),
    }
    with io.open(OUT / "v4_smoke_result.json", "w", encoding="utf-8") as f:
        json.dump(summary, f, ensure_ascii=False, indent=2)
    print(f"\nRESULT {summary['passed']}/{summary['total']} passed, {summary['failed']} failed")
    return 0 if summary["failed"] == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
