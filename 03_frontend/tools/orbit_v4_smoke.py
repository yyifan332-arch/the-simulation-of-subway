#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""orbit_v4_smoke.py —— ORBIT 模块分工正交重构冒烟与交互断言

覆盖：
  · 11 个视图 × 3 个视口，实测回放 / 场景投影两个结果源；
  · 全局结果源（顶栏唯一控制 + 页头只读徽标 + URL source + 时间范围）；
  · 场景编辑（六模块、33 参数、影响摘要、参数橱窗、差异、导入导出）；
  · 查看投影 / 提交推演 / 任务面板 / 旧路由兼容；
  · 方案对比（含本地投影基线）、诊断（含投影约束）。

v5 适配说明（2026-12-15 后续修改）：
  · 编组定员已从首屏主控件移入参数橱窗，本脚本改为打开橱窗后设置；
  · 投影对比默认基线为同源「场景基线 · 数据集零点」，不再把实测基线混入投影对比。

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
import tempfile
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
RESULT_VIEWS = {("observe", "overview"), ("observe", "network"), ("explain", "demand"),
                ("explain", "platform"), ("simulate", "runs"), ("simulate", "diagnostics")}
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


def fail(results, label, detail=""):
    return check(False, label, results, detail)


def attach_errors(page):
    errors = []
    page.on("pageerror", lambda e: errors.append("pageerror: " + str(e)))
    page.on(
        "console",
        lambda m: errors.append("console: " + m.text) if m.type == "error" else None,
    )
    return errors


def load(page, board, lens, source=None, wait=800):
    url = f"{BASE}/#/{board}/{lens}"
    if source:
        url += f"?source={source}"
    page.goto(url, wait_until="load")
    page.wait_for_function("window.OR && OR.S && OR.S.ready", timeout=15000)
    page.wait_for_timeout(wait)


def set_control(page, key, ctl, value):
    page.evaluate(
        """([key, ctl, value]) => {
            const el = document.querySelector(`[data-sd-key="${key}"][data-sd-ctl="${ctl}"]`);
            if (!el) throw new Error('missing control ' + key + ':' + ctl);
            el.value = String(value);
            el.dispatchEvent(new Event('input', {bubbles: true}));
            el.dispatchEvent(new Event('change', {bubbles: true}));
        }""",
        [key, ctl, value],
    )


def scenario_state(page):
    return page.evaluate(
        """() => ({
            board: OR.S.board, lens: OR.S.lens, source: OR.S.resultSource,
            values: OR.ScenarioDeck.values(),
            changes: OR.ScenarioDeck.changes().map(c => c.key),
            diff: (document.querySelector('#sdDiffCount') || {}).textContent || '',
            impact: [...document.querySelectorAll('.sd-impact-row')].map(e => e.innerText.replace(/\\s+/g, ' ').trim()),
            mods: document.querySelectorAll('.sd-mod').length
        })"""
    )


def main():
    results = []
    failures = 0
    with sync_playwright() as p:
        browser = launch(p)

        # ------------------------------------------------------------------ 全视图 × 实测回放
        for width, height in VIEWPORTS:
            ctx = browser.new_context(viewport={"width": width, "height": height})
            page = ctx.new_page()
            errors = attach_errors(page)
            for board, lens in VIEWS:
                errors.clear()
                load(page, board, lens, source="actual", wait=750)
                tag = f"{width} {board}/{lens}"
                dims = page.evaluate(
                    "({sw:document.documentElement.scrollWidth,sh:document.documentElement.scrollHeight,iw:innerWidth,ih:innerHeight})"
                )
                no_scroll = dims["sh"] <= dims["ih"] and dims["sw"] <= dims["iw"]
                failures += 0 if check(no_scroll, f"[实测] {tag} 无页面滚动", results, str(dims)) else 1
                failures += 0 if check(len(errors) == 0, f"[实测] {tag} 无脚本错误", results, "; ".join(errors[:2])) else 1
                text = visible_text(page)
                hits = sorted(set(m.group(0) for m in BANNED.finditer(text)))
                failures += 0 if check(not hits, f"[实测] {tag} 无防御性文案", results, str(hits)) else 1

                ui = page.evaluate(
                    """() => ({
                        sw: (() => { const e = document.querySelector('#resultSourceSwitch'); return e ? getComputedStyle(e).display : 'missing'; })(),
                        trans: (() => { const e = document.querySelector('#transport'); return e ? getComputedStyle(e).display : 'missing'; })(),
                        badges: [...document.querySelectorAll('.page-source-badge')].map(e => e.innerText.trim()),
                        active: [...document.querySelectorAll('#resultSourceSwitch [data-result-source]')].filter(e => e.classList.contains('on')).map(e => e.innerText.trim()),
                        title: (document.querySelector('#bhName') || {}).textContent || '',
                        lensOn: (document.querySelector('#lenses .lens.on') || {}).textContent || ''
                    })"""
                )
                is_result = (board, lens) in RESULT_VIEWS
                if is_result:
                    failures += 0 if check(ui["sw"] != "none" and ui["sw"] != "missing", f"[实测] {tag} 全局结果源可见", results, ui["sw"]) else 1
                    failures += 0 if check(ui["trans"] != "none" and ui["trans"] != "missing", f"[实测] {tag} 时间轴可见", results, ui["trans"]) else 1
                    failures += 0 if check(ui["badges"] == ["实测回放"], f"[实测] {tag} 页头源徽标为实测回放", results, str(ui["badges"])) else 1
                    failures += 0 if check(ui["active"] == ["实测回放"], f"[实测] {tag} 结果源控制只激活实测回放", results, str(ui["active"])) else 1
                else:
                    failures += 0 if check(ui["sw"] == "none", f"[实测] {tag} 不显示结果源控制", results, ui["sw"]) else 1
                    failures += 0 if check(ui["trans"] == "none", f"[实测] {tag} 不显示时间轴", results, ui["trans"]) else 1
                    failures += 0 if check(ui["badges"] == [], f"[实测] {tag} 不显示结果源徽标", results, str(ui["badges"])) else 1

                if board == "simulate" and lens == "scenario":
                    failures += 0 if check(page.locator("#sdDeck").count() == 1, f"[实测] {tag} 场景页已渲染", results) else 1
                    failures += 0 if check(page.locator(".sd-mod").count() == 6, f"[实测] {tag} 六个场景模块", results) else 1
                    failures += 0 if check(page.locator(".sd-impact-row").count() == 5, f"[实测] {tag} 五个影响摘要项", results) else 1
                    failures += 0 if check(page.locator(".sd-kpi").count() == 0, f"[实测] {tag} 无重复 KPI 横条", results) else 1
                    failures += 0 if check(page.locator("#sdStage").count() == 0, f"[实测] {tag} 无线路运行舞台", results) else 1
                    failures += 0 if check(page.locator("[data-sd-mode]").count() == 0, f"[实测] {tag} 无页内推演/回放切换", results) else 1
                    failures += 0 if check(page.locator("#sdRun").count() == 0, f"[实测] {tag} 无页内播放按钮", results) else 1
                    failures += 0 if check(page.locator("#sdViewProjection").count() == 1 and page.locator("#sdSubmitRun").count() == 1,
                                           f"[实测] {tag} 查看投影与提交推演入口", results) else 1
                if board == "system":
                    failures += 0 if check(page.locator("#consoleMode").count() == 0, f"[实测] {tag} 无底部回放/作业切换", results) else 1
            ctx.close()

        # ------------------------------------------------------------------ 全视图 × 场景投影
        for width, height in VIEWPORTS:
            ctx = browser.new_context(viewport={"width": width, "height": height})
            page = ctx.new_page()
            errors = attach_errors(page)
            for board, lens in VIEWS:
                errors.clear()
                load(page, board, lens, source="projection", wait=800)
                tag = f"{width} {board}/{lens}"
                dims = page.evaluate(
                    "({sw:document.documentElement.scrollWidth,sh:document.documentElement.scrollHeight,iw:innerWidth,ih:innerHeight})"
                )
                no_scroll = dims["sh"] <= dims["ih"] and dims["sw"] <= dims["iw"]
                failures += 0 if check(no_scroll, f"[投影] {tag} 无页面滚动", results, str(dims)) else 1
                failures += 0 if check(len(errors) == 0, f"[投影] {tag} 无脚本错误", results, "; ".join(errors[:2])) else 1
                text = visible_text(page)
                hits = sorted(set(m.group(0) for m in BANNED.finditer(text)))
                failures += 0 if check(not hits, f"[投影] {tag} 无防御性文案", results, str(hits)) else 1

                ui = page.evaluate(
                    """() => ({
                        sw: (() => { const e = document.querySelector('#resultSourceSwitch'); return e ? getComputedStyle(e).display : 'missing'; })(),
                        trans: (() => { const e = document.querySelector('#transport'); return e ? getComputedStyle(e).display : 'missing'; })(),
                        badges: [...document.querySelectorAll('.page-source-badge')].map(e => e.innerText.trim()),
                        active: [...document.querySelectorAll('#resultSourceSwitch [data-result-source]')].filter(e => e.classList.contains('on')).map(e => e.innerText.trim()),
                        src: OR.S.resultSource
                    })"""
                )
                is_result = (board, lens) in RESULT_VIEWS
                if is_result:
                    failures += 0 if check(ui["src"] == "projection", f"[投影] {tag} 结果源为场景投影", results, ui["src"]) else 1
                    failures += 0 if check(ui["badges"] == ["场景投影"], f"[投影] {tag} 页头源徽标为场景投影", results, str(ui["badges"])) else 1
                    failures += 0 if check(ui["active"] == ["场景投影"], f"[投影] {tag} 结果源控制只激活场景投影", results, str(ui["active"])) else 1
                else:
                    failures += 0 if check(ui["sw"] == "none", f"[投影] {tag} 不显示结果源控制", results, ui["sw"]) else 1
                    failures += 0 if check(ui["trans"] == "none", f"[投影] {tag} 不显示时间轴", results, ui["trans"]) else 1

                if (board, lens) == ("observe", "overview"):
                    ok = page.locator(".proj-view").count() == 1 and page.locator(".proj-kpi").count() == 5 and page.locator(".proj-panel").count() == 4
                    failures += 0 if check(ok, f"[投影] {tag} 投影聚合总览", results, f"view={page.locator('.proj-view').count()} kpi={page.locator('.proj-kpi').count()} panel={page.locator('.proj-panel').count()}") else 1
                    failures += 0 if check(page.locator(".ops-stage").count() == 0, f"[投影] {tag} 不展示实测车次舞台", results) else 1
                elif (board, lens) in (("observe", "network"), ("explain", "platform")):
                    failures += 0 if check(page.locator(".proj-cap-view").count() == 1, f"[投影] {tag} 能力分层视图", results) else 1
                elif (board, lens) == ("explain", "demand"):
                    failures += 0 if check(page.locator(".journey-row").count() >= 2 and page.locator(".journey-foot").count() == 1,
                                           f"[投影] {tag} 需求结果随源更新", results) else 1
                elif (board, lens) == ("simulate", "runs"):
                    failures += 0 if check(page.locator(".db-row").count() == 6, f"[投影] {tag} 对比行随源计算", results, str(page.locator(".db-row").count())) else 1
                elif (board, lens) == ("simulate", "diagnostics"):
                    failures += 0 if check(page.locator("#diaList .citem").count() == 7 and page.locator("#diaReport .report-card").count() == 3,
                                           f"[投影] {tag} 投影约束与报告", results) else 1
            ctx.close()

        # ------------------------------------------------------------------ 场景编辑交互
        ctx = browser.new_context(viewport={"width": 1366, "height": 768}, accept_downloads=True)
        page = ctx.new_page()
        errors = attach_errors(page)
        load(page, "simulate", "scenario", source="actual")
        page.screenshot(path=str(OUT / "v4_scenario_1366.png"))

        # 33 个声明参数在参数橱窗中可达
        rows = set()
        for sec in ("control", "line", "express", "formation", "disturb", "resolve"):
            page.locator(f'[data-sd-mod="{sec}"] [data-sd-open]').first.click()
            page.wait_for_timeout(220)
            if sec == "line":
                routing = page.locator('#sdWindow [data-sd-set="routing"]')
                if routing.count() > 1:
                    routing.nth(1).click()
                    page.wait_for_timeout(140)
            if sec == "disturb":
                page.locator('#sdWindow [data-sd-key="interruption"]').check()
                page.locator('#sdWindow [data-sd-key="skipAndEvacuate"]').check()
                page.wait_for_timeout(250)
                station_sel = page.locator('#sdWindow [data-sd-key="skipStation"]')
                if station_sel.count():
                    station_sel.select_option(index=0)
                    page.wait_for_timeout(180)
                page.screenshot(path=str(OUT / "v4_param_window_disturb_1366.png"))
            for key in page.locator("#sdWindow [data-sd-row]").evaluate_all(
                "els=>els.map(e=>e.getAttribute('data-sd-row'))"
            ):
                rows.add(key)
            page.keyboard.press("Escape")
            page.wait_for_timeout(150)
        declared = api_keys()
        missing = sorted(set(declared) - rows)
        failures += 0 if check(len(declared) == 33, "接口声明 33 项参数", results, f"count={len(declared)}") else 1
        failures += 0 if check(not missing, "33 项参数全部在橱窗可达", results, str(missing)) else 1

        # 参数橱窗：打开、拖动、Esc
        page.locator('[data-sd-mod="control"] [data-sd-open]').first.click()
        page.wait_for_timeout(220)
        failures += 0 if check("open" in (page.locator("#sdWindowMask").get_attribute("class") or ""), "打开参数橱窗", results) else 1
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
        failures += 0 if check("open" not in (page.locator("#sdWindowMask").get_attribute("class") or ""), "Esc 关闭橱窗", results) else 1

        # 重置
        page.locator("#sdReset").click()
        page.wait_for_timeout(320)
        failures += 0 if check(page.locator("#sdDiffCount").inner_text() == "0", "恢复基线后差异归零", results) else 1

        # 数字输入联动影响摘要（仿真时长 -> 运输能力）
        num = page.locator('[data-sd-mod="control"] [data-sd-key="simSeconds"][data-sd-ctl="num"]')
        num.fill("9000")
        num.press("Enter")
        page.wait_for_timeout(420)
        st = scenario_state(page)
        failures += 0 if check(st["values"]["simSeconds"] == 9000, "数字输入更新场景草稿", results, str(st["values"]["simSeconds"])) else 1
        failures += 0 if check("7.92" in st["impact"][1], "数字输入联动影响摘要", results, st["impact"][1]) else 1
        failures += 0 if check(st["diff"] == "1", "变更计数正确", results, st["diff"]) else 1

        # 滑杆输入联动影响摘要（定员 -> 运输能力；v5 起编组定员位于参数橱窗）
        page.locator("#sdReset").click()
        page.wait_for_timeout(280)
        page.locator('[data-sd-mod="formation"] [data-sd-open="formation"]').first.click()
        page.wait_for_timeout(280)
        set_control(page, "formation", "range", 900)
        page.wait_for_timeout(420)
        st = scenario_state(page)
        failures += 0 if check(st["values"]["formation"] == 900, "滑杆输入更新场景草稿", results, str(st["values"]["formation"])) else 1
        failures += 0 if check("19.08" in st["impact"][1], "滑杆输入联动影响摘要", results, st["impact"][1]) else 1
        page.keyboard.press("Escape")
        page.wait_for_timeout(220)
        page.locator("#sdReset").click()
        page.wait_for_timeout(280)

        # 组合场景：发车间隔 120 + 时长 9000
        set_control(page, "headwayS", "range", 120)
        set_control(page, "simSeconds", "num", 9000)
        page.wait_for_timeout(500)
        st = scenario_state(page)
        failures += 0 if check(st["values"]["headwayS"] == 120 and st["values"]["simSeconds"] == 9000,
                               "组合参数写入草稿", results, str({k: st["values"][k] for k in ("headwayS", "simSeconds")})) else 1
        failures += 0 if check(st["diff"] == "3", "组合参数变更计数", results, st["diff"]) else 1
        failures += 0 if check("32.0" in st["impact"][0], "影响摘要实时更新", results, st["impact"][0]) else 1

        # 差异窗
        page.locator("#sdDiffBtn").click()
        page.wait_for_timeout(300)
        diff_text = visible_text(page)
        failures += 0 if check("场景差异" in diff_text and "推演时长" in diff_text and "发车间隔" in diff_text,
                               "差异窗列出场景变更", results, "") else 1
        page.screenshot(path=str(OUT / "v4_scenario_diff_1366.png"))
        page.keyboard.press("Escape")
        page.wait_for_timeout(200)

        # 时间先放到 12000，再进入投影，验证时间范围夹紧到 9000
        page.evaluate("OR.Time.seek(12000,{pause:true,sync:false})")
        page.wait_for_timeout(200)
        page.locator("#sdViewProjection").click()
        page.wait_for_timeout(1300)
        proj = page.evaluate(
            """() => ({
                view: OR.S.board + '/' + OR.S.lens, src: OR.S.resultSource,
                t: OR.S.t, tmax: OR.ResultSource.timeMax(),
                hash: location.hash,
                total: (document.querySelector('#tcode em') || {}).textContent || '',
                ticks: document.querySelectorAll('#scrub .tick').length,
                kpis: [...document.querySelectorAll('.proj-kpi-val b')].map(e => e.textContent),
                badge: [...document.querySelectorAll('.page-source-badge')].map(e => e.innerText.trim()),
                panels: document.querySelectorAll('.proj-panel').length,
                active: [...document.querySelectorAll('#resultSourceSwitch [data-result-source]')].filter(e => e.classList.contains('on')).map(e => e.innerText.trim()),
                sw: (() => { const e = document.querySelector('#resultSourceSwitch'); return e ? getComputedStyle(e).display : 'missing'; })()
            })"""
        )
        failures += 0 if check(proj["view"] == "observe/overview" and proj["src"] == "projection", "查看投影切换到总览", results, str(proj)) else 1
        failures += 0 if check("source=projection" in proj["hash"], "URL 记录场景投影", results, proj["hash"]) else 1
        failures += 0 if check(proj["t"] == 9000 and proj["tmax"] == 9000, "投影时间范围夹紧到场景时长", results, str((proj["t"], proj["tmax"]))) else 1
        failures += 0 if check("02:30:00" in proj["total"] and proj["ticks"] == 9, "时间轴总时长随结果源切换", results, f"{proj['total']} ticks={proj['ticks']}") else 1
        failures += 0 if check(proj["badge"] == ["场景投影"] and proj["active"] == ["场景投影"], "总览页源徽标与全局控件一致", results, str((proj["badge"], proj["active"]))) else 1
        failures += 0 if check(proj["panels"] == 4 and proj["kpis"][:2] == ["18,707", "32.0"], "投影总览使用场景投影指标", results, str(proj["kpis"])) else 1
        page.screenshot(path=str(OUT / "v4_projection_overview_1366.png"))

        # 全局结果源切换：实测回放 <-> 场景投影
        page.locator('#resultSourceSwitch [data-result-source="actual"]').click()
        page.wait_for_timeout(1000)
        act = page.evaluate(
            """() => ({
                src: OR.S.resultSource, view: OR.S.board + '/' + OR.S.lens,
                badge: [...document.querySelectorAll('.page-source-badge')].map(e => e.innerText.trim()),
                total: (document.querySelector('#tcode em') || {}).textContent || '',
                hash: location.hash,
                projViews: document.querySelectorAll('.proj-view').length,
                active: [...document.querySelectorAll('#resultSourceSwitch [data-result-source]')].filter(e => e.classList.contains('on')).map(e => e.innerText.trim())
            })"""
        )
        failures += 0 if check(act["src"] == "actual" and act["badge"] == ["实测回放"], "切换回实测回放", results, str(act)) else 1
        failures += 0 if check(act["projViews"] == 0 and "04:01:40" in act["total"], "总览恢复实测舞台与时间范围", results, f"proj={act['projViews']} total={act['total']}") else 1
        failures += 0 if check("source=projection" not in act["hash"], "切换实测后 URL 清理 source", results, act["hash"]) else 1
        page.locator('#resultSourceSwitch [data-result-source="projection"]').click()
        page.wait_for_timeout(950)
        failures += 0 if check(page.evaluate("OR.S.resultSource") == "projection", "结果源可切回场景投影", results) else 1

        # 投影 · 客流需求
        page.evaluate("OR.go('explain','demand')")
        page.wait_for_timeout(1100)
        demand = page.evaluate(
            """() => ({
                rows: [...document.querySelectorAll('.journey-row')].map(e => e.innerText.replace(/\\s+/g, ' ').trim()),
                foot: (document.querySelector('.journey-foot') || {}).innerText || '',
                badge: [...document.querySelectorAll('.page-source-badge')].map(e => e.innerText.trim())
            })"""
        )
        failures += 0 if check(any("18,707" in r for r in demand["rows"]), "投影客流结果按源重算", results, str(demand["rows"][:2])) else 1
        failures += 0 if check("99.9%" in demand["foot"] and "18,726" in demand["foot"], "投影需求完成率与总乘客一致", results, demand["foot"]) else 1
        page.screenshot(path=str(OUT / "v4_projection_demand_1366.png"))

        # 投影 · 线网 / 站台能力分层
        page.evaluate("OR.go('observe','network')")
        page.wait_for_timeout(850)
        failures += 0 if check(page.locator(".proj-cap-view").count() == 1, "投影线网保留聚合层与下一步", results) else 1
        page.screenshot(path=str(OUT / "v4_projection_network_1366.png"))
        page.evaluate("OR.go('explain','platform')")
        page.wait_for_timeout(850)
        failures += 0 if check(page.locator(".proj-cap-view").count() == 1, "投影站台保留聚合层与下一步", results) else 1
        page.screenshot(path=str(OUT / "v4_projection_platform_1366.png"))

        # 投影 · 方案对比（A=全局结果源，B=基线快照）
        page.evaluate("OR.go('simulate','runs')")
        page.wait_for_timeout(1000)
        compare = page.evaluate(
            """() => ({
                badge: [...document.querySelectorAll('.page-source-badge')].map(e => e.innerText.trim()),
                rows: (OR.S.compare && OR.S.compare.rows || []).map(r => ({key: r.key, current: r.current, baseline: r.baseline, delta: r.delta})),
                dbRows: document.querySelectorAll('.db-row').length,
                baseline: OR.S.compare && OR.S.compare.baseline && OR.S.compare.baseline.name
            })"""
        )
        failures += 0 if check(compare["dbRows"] == 6 and compare["badge"] == ["场景投影"], "投影方案对比使用当前结果源", results, str(compare)) else 1
        failures += 0 if check(any(r["key"] == "totalDeparted" and r["current"] == 18707 for r in compare["rows"]),
                               "投影对比当前值等于投影指标", results, str(compare["rows"][:2])) else 1
        page.screenshot(path=str(OUT / "v4_projection_compare_1366.png"))

        # 将当前投影设为基线（浏览器本地存储）
        page.once("dialog", lambda d: d.accept("投影基线 · 冒烟"))
        page.locator("#cmpCreateSnap").click()
        page.wait_for_timeout(700)
        local = page.evaluate(
            """() => ({
                local: !!(OR.S.compare && OR.S.compare.baseline && OR.S.compare.baseline.local),
                name: OR.S.compare && OR.S.compare.baseline && OR.S.compare.baseline.name,
                deltas: (OR.S.compare && OR.S.compare.rows || []).map(r => r.delta),
                options: [...document.querySelectorAll('#cmpBaselineSel option')].map(o => o.textContent)
            })"""
        )
        failures += 0 if check(local["local"] and local["name"] == "投影基线 · 冒烟", "保存当前投影为本地基线", results, str(local["name"])) else 1
        failures += 0 if check(all(abs(d or 0) < 1e-9 for d in local["deltas"]), "投影与自身基线差值归零", results, str(local["deltas"])) else 1
        failures += 0 if check(any("场景投影" in o for o in local["options"]), "本地投影基线进入下拉列表", results, "") else 1
        server_val = page.evaluate(
            """() => {
                const op = [...document.querySelectorAll('#cmpBaselineSel option')].find(o => o.value && !o.textContent.includes('场景投影'));
                return op ? op.value : '';
            }"""
        )
        if server_val:
            page.select_option("#cmpBaselineSel", server_val)
            page.wait_for_timeout(700)
            after_sel = page.evaluate("() => (OR.S.compare && OR.S.compare.rows || []).map(r => [r.key, r.current, r.baseline])")
            failures += 0 if check(after_sel and after_sel[0] == ["totalDeparted", 18707, 29907], "投影对比可切换默认场景基线", results, str(after_sel[:2])) else 1
            page.screenshot(path=str(OUT / "v4_projection_compare_1366.png"))
        else:
            failures += fail(results, "投影对比可切换默认场景基线", "no projection baseline")

        # 在对比页切回实测，再切回投影
        page.locator('#resultSourceSwitch [data-result-source="actual"]').click()
        page.wait_for_timeout(900)
        actual_rows = page.evaluate("() => (OR.S.compare && OR.S.compare.rows || []).map(r => [r.key, r.current])")
        failures += 0 if check(actual_rows and actual_rows[0] == ["totalDeparted", 29907], "对比页切换结果源后重算", results, str(actual_rows[:2])) else 1
        page.locator('#resultSourceSwitch [data-result-source="projection"]').click()
        page.wait_for_timeout(850)

        # 投影 · 诊断
        page.evaluate("OR.go('simulate','diagnostics')")
        page.wait_for_timeout(1000)
        diag = page.evaluate(
            """() => ({
                items: document.querySelectorAll('#diaList .citem').length,
                report: (document.querySelector('#diaReport') || {}).innerText || '',
                counts: OR.ResultSource.conflicts().counts,
                badge: [...document.querySelectorAll('.page-source-badge')].map(e => e.innerText.trim())
            })"""
        )
        failures += 0 if check(diag["items"] == 7 and diag["report"].count("行") >= 3, "投影诊断展示 7 类约束与报告摘要", results, str(diag)) else 1
        failures += 0 if check("SCENARIO" in diag["report"] and "PROJECTION" in diag["report"] and "CONSTRAINTS" in diag["report"],
                               "投影诊断报告按场景分组", results, diag["report"].replace("\n", " ")[:120]) else 1
        failures += 0 if check(diag["badge"] == ["场景投影"], "诊断页源徽标一致", results, str(diag["badge"])) else 1
        page.screenshot(path=str(OUT / "v4_projection_diag_1366.png"))

        # 约束检视器：采纳建议只回到场景调整
        page.locator("#diaList .citem").first.click()
        page.wait_for_timeout(350)
        insp = page.evaluate(
            """() => ({
                open: document.querySelector('#inspector').classList.contains('open'),
                toScene: document.querySelectorAll('#inspector [data-i-act="to-scenario"]').length
            })"""
        )
        failures += 0 if check(insp["open"] and insp["toScene"] == 1, "约束检视器提供去场景调整入口", results, str(insp)) else 1
        page.locator('#inspector [data-i-act="to-scenario"]').click()
        page.wait_for_timeout(750)
        failures += 0 if check(page.evaluate("OR.S.board + '/' + OR.S.lens") == "simulate/scenario",
                               "诊断建议回场景草稿", results, page.evaluate("OR.S.board + '/' + OR.S.lens")) else 1

        # 开启中断事件，验证投影约束 C4 变为中等
        page.locator('[data-sd-mod="disturb"] [data-sd-open]').first.click()
        page.wait_for_timeout(220)
        page.locator('#sdWindow [data-sd-key="interruption"]').check()
        page.wait_for_timeout(260)
        page.keyboard.press("Escape")
        page.wait_for_timeout(200)
        failures += 0 if check(page.evaluate("OR.ScenarioDeck.values().interruption") is True, "场景可注入中断事件", results) else 1
        page.locator("#sdViewProjection").click()
        page.wait_for_timeout(1200)
        page.evaluate("OR.go('simulate','diagnostics')")
        page.wait_for_timeout(950)
        warn = page.evaluate(
            """() => ({
                counts: OR.ResultSource.conflicts().counts,
                c4: (() => {
                    const el = [...document.querySelectorAll('#diaList .citem')].find(e => e.innerText.includes('C4'));
                    return el ? el.innerText.replace(/\\s+/g, ' ').trim() : '';
                })()
            })"""
        )
        failures += 0 if check((warn["counts"].get("medium") or 0) >= 1 and "已配置 1 起异常事件" in warn["c4"],
                               "投影诊断响应场景异常事件", results, str(warn)) else 1
        page.screenshot(path=str(OUT / "v4_projection_diag_warn_1366.png"))

        # 任务面板（全局，不是模式）
        page.locator("#taskChip").click()
        page.wait_for_timeout(400)
        task = page.evaluate(
            """() => ({
                open: document.querySelector('#jobDrawer').classList.contains('open'),
                text: (document.querySelector('#jobConsole') || {}).innerText || '',
                inTransport: document.querySelectorAll('#transport #jobConsole').length,
                consoleMode: document.querySelectorAll('#consoleMode, .console-mode').length
            })"""
        )
        failures += 0 if check(task["open"] and "去场景提交" in task["text"], "任务面板可从全局入口打开", results, task["text"].replace("\n", " ")[:100]) else 1
        failures += 0 if check(task["inTransport"] == 0 and task["consoleMode"] == 0, "任务面板已脱离时间轴与模式开关", results, str(task)) else 1
        page.screenshot(path=str(OUT / "v4_task_drawer_1366.png"))
        page.locator("#jobDrawerClose").click()
        page.wait_for_timeout(250)
        failures += 0 if check(not page.locator("#jobDrawer").evaluate("el=>el.classList.contains('open')"), "任务面板可关闭", results) else 1

        # 提交推演入口（只验证确认层与参数，不实际发起后台作业）
        page.evaluate("OR.go('simulate','scenario')")
        page.wait_for_timeout(600)
        page.locator("#sdSubmitRun").click()
        page.wait_for_timeout(400)
        submit = page.evaluate(
            """() => ({
                open: document.querySelector('#focusMask').classList.contains('open'),
                title: (document.querySelector('#focusPanel .focus-h') || {}).innerText || '',
                text: (document.querySelector('#focusPanel') || {}).innerText || '',
                params: OR.ScenarioDeck.runParams()
            })"""
        )
        failures += 0 if check(submit["open"] and "提交推演" in submit["title"], "场景提交推演入口", results, submit["title"].replace("\n", " ")) else 1
        failures += 0 if check(submit["params"].get("simSeconds") == 9000 and "headwayPlan" in submit["params"],
                               "提交参数携带场景差异", results, str(submit["params"])) else 1
        failures += 0 if check(str(submit["params"].get("interruption", "")).startswith("offline:"),
                               "异常事件映射为引擎扰动参数", results, str(submit["params"].get("interruption"))) else 1
        page.screenshot(path=str(OUT / "v4_submit_modal_1366.png"))
        page.locator("#focusPanel [data-close-focus]").first.click()
        page.wait_for_timeout(250)
        failures += 0 if check(not page.locator("#focusMask").evaluate("el=>el.classList.contains('open')"), "提交确认可取消", results) else 1

        # 导出 / 导入
        page.locator("#sdReset").click()
        page.wait_for_timeout(300)
        with page.expect_download() as dl:
            page.locator("#sdExportBtn").click()
        export_path = dl.value.path()
        exported = json.load(open(export_path, encoding="utf-8"))
        failures += 0 if check(dl.value.suggested_filename == "orbit-scenario.json", "场景导出文件名", results, dl.value.suggested_filename) else 1
        failures += 0 if check(exported.get("resultSource") == "projection" and len(exported.get("values", {})) >= 33,
                               "导出场景包含结果源与全部参数", results, f"src={exported.get('resultSource')} values={len(exported.get('values', {}))}") else 1
        imported = dict(exported)
        imported["values"] = dict(exported["values"])
        imported["values"].update({"simSeconds": 9000, "headwayS": 120, "headwayPlan": "0:120", "formation": 900})
        imp_path = Path(tempfile.gettempdir()) / "orbit_default_import_smoke.json"
        with io.open(imp_path, "w", encoding="utf-8") as f:
            json.dump(imported, f, ensure_ascii=False)
        page.set_input_files("#sdFile", str(imp_path))
        page.wait_for_timeout(700)
        st = scenario_state(page)
        failures += 0 if check(st["values"]["formation"] == 900 and st["values"]["headwayS"] == 120, "场景导入恢复草稿", results, str({k: st["values"][k] for k in ("simSeconds", "headwayS", "formation")})) else 1
        failures += 0 if check("19.71" in st["impact"][1], "导入后影响摘要更新", results, st["impact"][1]) else 1
        page.locator("#sdReset").click()
        page.wait_for_timeout(300)

        # 全局时间轴 / 倍速（实测回放）
        page.evaluate("OR.ResultSource.set('actual',{toast:false})")
        page.evaluate("OR.go('observe','overview')")
        page.wait_for_timeout(1000)
        speed_idx = page.evaluate("OR.SPEED_OPTIONS.findIndex(s=>+s.value===20)")
        page.locator("#speedRange").evaluate(
            "(el,idx)=>{const set=Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set;set.call(el,String(idx));el.dispatchEvent(new Event('input',{bubbles:true}))}",
            speed_idx,
        )
        page.wait_for_timeout(250)
        failures += 0 if check(page.evaluate("OR.S.speed") == 20, "倍速滑杆切换档位", results, page.locator("#speedOut").inner_text()) else 1
        scr = page.locator("#scrub").bounding_box()
        page.mouse.move(scr["x"] + scr["width"] * 0.5, scr["y"] + scr["height"] / 2)
        page.wait_for_timeout(250)
        tip = page.locator("#scrubTip").inner_text()
        failures += 0 if check(tip.startswith("T+"), "时间轴悬停显示时刻", results, tip) else 1
        before_t = page.evaluate("OR.S.t")
        page.mouse.click(scr["x"] + scr["width"] * 0.5, scr["y"] + scr["height"] / 2)
        page.wait_for_timeout(300)
        after_t = page.evaluate("OR.S.t")
        failures += 0 if check(abs(after_t - before_t) > 100 and not page.evaluate("OR.S.playing"), "时间轴点击定位并暂停", results, f"{before_t}->{after_t}") else 1
        page.screenshot(path=str(OUT / "v4_overview_actual_1366.png"))

        # 旧路由兼容 + URL source + 持久化
        page.goto(f"{BASE}/#/sim/params", wait_until="load")
        page.wait_for_function("window.OR && OR.S && OR.S.ready", timeout=15000)
        page.wait_for_timeout(600)
        failures += 0 if check(page.evaluate("OR.S.board + '/' + OR.S.lens") == "simulate/scenario", "旧路由 sim/params 兼容", results) else 1
        page.goto(f"{BASE}/#/run/wall", wait_until="load")
        page.wait_for_function("window.OR && OR.S && OR.S.ready", timeout=15000)
        page.wait_for_timeout(600)
        failures += 0 if check(page.evaluate("OR.S.board + '/' + OR.S.lens") == "observe/overview", "旧路由 run/wall 兼容", results) else 1
        page.goto(f"{BASE}/#/data/pipeline", wait_until="load")
        page.wait_for_function("window.OR && OR.S && OR.S.ready", timeout=15000)
        page.wait_for_timeout(600)
        failures += 0 if check(page.evaluate("OR.S.board + '/' + OR.S.lens") == "system/pipeline", "旧路由 data/pipeline 兼容", results) else 1

        page.goto(f"{BASE}/#/observe/overview?source=projection", wait_until="load")
        page.wait_for_function("window.OR && OR.S && OR.S.ready", timeout=15000)
        page.wait_for_timeout(900)
        failures += 0 if check(page.evaluate("OR.S.resultSource") == "projection", "URL source=projection 可直达", results) else 1
        clean = ctx.new_page()
        clean.goto(f"{BASE}/#/observe/overview", wait_until="load")
        clean.wait_for_function("window.OR && OR.S && OR.S.ready", timeout=15000)
        clean.wait_for_timeout(700)
        failures += 0 if check(clean.evaluate("OR.S.resultSource") == "projection", "结果源在新标签页保持", results) else 1
        clean.close()
        page.goto(f"{BASE}/#/observe/overview?source=actual", wait_until="load")
        page.wait_for_function("window.OR && OR.S && OR.S.ready", timeout=15000)
        page.wait_for_timeout(700)
        failures += 0 if check(page.evaluate("OR.S.resultSource") == "actual", "URL source=actual 可直达", results) else 1
        page.goto(f"{BASE}/#/observe/overview?mode=job", wait_until="load")
        page.wait_for_function("window.OR && OR.S && OR.S.ready", timeout=15000)
        page.wait_for_timeout(700)
        failures += 0 if check(page.locator("#jobDrawer").evaluate("el=>el.classList.contains('open')"),
                               "旧 mode=job 链接兼容为任务面板", results) else 1
        page.locator("#jobDrawerClose").click()
        page.wait_for_timeout(200)

        # 交互过程整体检查
        failures += 0 if check(not errors, "交互过程无脚本错误", results, "; ".join(errors[:3])) else 1
        hits = sorted(set(m.group(0) for m in BANNED.finditer(visible_text(page))))
        failures += 0 if check(not hits, "交互末尾可见文本无防御性文案", results, str(hits)) else 1

        # 1600 场景与投影截图
        page.set_viewport_size({"width": 1600, "height": 900})
        load(page, "simulate", "scenario", source="actual", wait=1000)
        page.screenshot(path=str(OUT / "v4_scenario_1600.png"))
        page.locator("#sdViewProjection").click()
        page.wait_for_timeout(1200)
        page.screenshot(path=str(OUT / "v4_projection_overview_1600.png"))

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
