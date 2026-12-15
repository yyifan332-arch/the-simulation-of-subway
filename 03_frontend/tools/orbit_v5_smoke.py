#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""orbit_v5_smoke.py —— 真实性门槛 / 列车对象化调整 / 折返与设施来源 / 首屏收敛

覆盖：
  · 场景首屏：四类任务入口、首屏主控件收敛、执行状态标签、33 项参数可达；
  · 执行门槛：仅 simulation 参数进入 runParams，estimate 仅进投影；
  · 列车动作：深链预选、停运/改起终点/前加开/后加开、校验、时间点、差异窗、
    自动保存、导出导入、恢复基线、确认提交请求体（stub，不启动真实作业）；
  · 来源与降级：静态校核 / 按图定推断 / 自动演示 / 后端 turnbacks+routes /
    trainMotion 读取层 / 事故微观入口缺席；
  · 站台设施：无真实设施时的示意几何 + 画布避让；真实 facility 的读取、
    来源徽标、hover 命中与设施检视；
  · 同源对比：实测只对实测基线、投影只对投影基线；诊断逐项来源；
  · 数据接口页扩展契约与示例；关键视图 × 3 视口无页面滚动；
  · 交互过程无脚本错误、无防御性文案。

前置：本地 ORBIT 已启动（默认 http://127.0.0.1:5010）
用法：python tools/orbit_v5_smoke.py
输出：evidence/v5_smoke_result.json 与 evidence/v5_*.png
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
VIEWPORTS = [(1366, 768), (1600, 900), (1920, 1080)]
BANNED = re.compile(
    r"未建模|未采集|能力边界|口径|不支持|无法|不代表|不会|不能|只读|不保证|机制示意|未配置|未应用"
)
OLD_TERMS = ["追踪间隔过近", "站台占用重叠", "折返喉区占用", "追踪余量校核", "运行间隔校核通过"]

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
    results.append({"check": label, "ok": ok, "detail": str(detail)[:800]})
    print(("PASS" if ok else "FAIL"), label, str(detail)[:160])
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


def goto(page, url, wait=850):
    page.goto(BASE + url, wait_until="load")
    page.wait_for_function("window.OR && OR.S && OR.S.ready", timeout=15000)
    page.wait_for_timeout(wait)


def reload(page, wait=900):
    page.reload(wait_until="load")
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


def open_window(page, mod):
    page.locator(f'[data-sd-mod="{mod}"] [data-sd-open="{mod}"]').first.click()
    page.wait_for_timeout(300)


def close_overlay(page):
    page.keyboard.press("Escape")
    page.wait_for_timeout(240)


def no_scroll(page):
    return page.evaluate(
        "({sw:document.documentElement.scrollWidth,sh:document.documentElement.scrollHeight,iw:innerWidth,ih:innerHeight})"
    )


def banned_hits(page):
    return sorted(set(m.group(0) for m in BANNED.finditer(visible_text(page))))


def assert_clean_view(page, results, label, errors):
    dims = no_scroll(page)
    check(dims["sh"] <= dims["ih"] and dims["sw"] <= dims["iw"], f"{label} 无页面滚动", results, dims)
    check(len(errors) == 0, f"{label} 无脚本错误", results, "; ".join(errors[:2]))
    hits = banned_hits(page)
    check(not hits, f"{label} 无防御性文案", results, hits)
    return dims


def scenario_first_screen(page):
    return page.evaluate(
        """() => ({
            tasks: [...document.querySelectorAll('.sd-task')].map(e => e.innerText.trim()),
            activeTasks: [...document.querySelectorAll('.sd-task.on')].length,
            mods: document.querySelectorAll('.sd-mod').length,
            modsHit: [...document.querySelectorAll('.sd-mod.task-hit')].map(e => e.getAttribute('data-sd-mod')),
            modsDim: [...document.querySelectorAll('.sd-mod.task-dim')].map(e => e.getAttribute('data-sd-mod')),
            controls: [...new Set([...document.querySelectorAll('#sdMods [data-sd-key]')].map(e => e.getAttribute('data-sd-key')))].sort(),
            rows: document.querySelectorAll('#sdMods [data-sd-row]').length,
            execTags: [...document.querySelectorAll('#sdMods .sd-exec-tag')].map(e => e.innerText.trim()),
            impactRows: document.querySelectorAll('.sd-impact-row').length,
            kpis: document.querySelectorAll('.sd-kpi').length,
            sub: (document.querySelector('#sdBoardSub') || {}).innerText || '',
            stat: (document.querySelector('#sdBoardStat') || {}).innerText || '',
            actionline: (document.querySelector('#sdActionLine') || {}).innerText || '',
            adjustButtons: [...document.querySelectorAll('#sdTrainEntry, #sdTrainEntryCard')].map(e => e.innerText.trim()),
            taskbar: (() => {
                const tb = document.querySelector('.sd-taskbar');
                const board = document.querySelector('.sd-board');
                if (!tb || !board) return null;
                const tr = tb.getBoundingClientRect(), br = board.getBoundingClientRect();
                return {sw: tb.scrollWidth, cw: tb.clientWidth, right: Math.round(tr.right), boardRight: Math.round(br.right)};
            })(),
            drawerOpen: !!document.querySelector('#taMask.open'),
            windowOpen: !!document.querySelector('#sdWindowMask.open')
        })"""
    )


def main():
    results = []
    with sync_playwright() as p:
        browser = launch(p)

        # ==================================================================
        # C1 · 场景首屏 / 执行门槛 / 列车动作全流程（1366×768）
        # ==================================================================
        ctx = browser.new_context(viewport={"width": 1366, "height": 768})
        page = ctx.new_page()
        errors = attach_errors(page)
        goto(page, "/#/simulate/scenario")

        fs = scenario_first_screen(page)
        check(fs["tasks"] == ["仿真控制", "行车组织", "线路与事件条件", "客流需求"], "四类任务入口齐备", results, fs["tasks"])
        check(fs["mods"] == 6 and fs["impactRows"] == 5, "场景首屏保留六模块与影响摘要", results, f"mods={fs['mods']} impact={fs['impactRows']}")
        check(fs["controls"] == ["headwayS", "interruption", "simSeconds", "stageSeconds", "turnback"],
              "首屏主控件收敛为五项", results, fs["controls"])
        hidden = {"formation", "expressRatio", "expressStops", "sectionCapacityDrop", "deviation",
                  "conflictCheck", "autoResolve", "stationCount", "skipAndEvacuate", "walkJitter"}
        check(not (hidden & set(fs["controls"])), "估算/预留/复杂参数退出首屏主控件", results, sorted(hidden & set(fs["controls"])))
        check("12 实跑 · 5 估算 · 16 输入/预留" in fs["sub"], "首屏显示执行状态摘要", results, fs["sub"])
        check("实跑" in fs["execTags"] and "估算" in fs["execTags"] and "前端校核" in fs["execTags"], "首屏控件带执行状态标签", results, sorted(set(fs["execTags"])))
        check(fs["kpis"] == 0 and "暂无动作" in fs["actionline"], "场景首屏无旧 KPI 与旧回放条", results, f"kpi={fs['kpis']} action={fs['actionline']}")
        check(len(fs["adjustButtons"]) == 2, "首屏提供两处调整列车入口", results, fs["adjustButtons"])
        tb = fs["taskbar"]
        check(bool(tb) and tb["right"] <= tb["boardRight"] and tb["sw"] <= tb["cw"] + 2, "任务栏在 1366 宽度内完整显示", results, tb)
        assert_clean_view(page, results, "[首屏] 1366 场景", errors)
        old_hits = [t for t in OLD_TERMS if t in visible_text(page)]
        check(not old_hits, "首屏无旧推断式冲突文案", results, old_hits)
        page.screenshot(path=str(OUT / "v5_scenario_1366.png"))

        # ---- 四类任务入口：定位 / 筛选，不复制参数写入入口
        expected_tasks = [
            ("control", ["control"], ["line", "express", "formation", "disturb", "resolve"], "仿真控制", ["simSeconds", "stageSeconds", "traceFrom", "traceTo"]),
            ("conditions", ["line", "disturb", "resolve"], ["control", "express", "formation"], "扰动与异常", ["sectionCapacityDrop", "interruption", "skipAndEvacuate"]),
            ("demand", ["disturb"], ["control", "line", "express", "formation", "resolve"], "扰动与异常", ["arrivalDist", "demandMode"]),
        ]
        for tid, hit, dim, win_title, focus in expected_tasks:
            page.click(f'[data-sd-task="{tid}"]')
            page.wait_for_timeout(420)
            tstate = page.evaluate(
                """() => ({
                    active: [...document.querySelectorAll('.sd-task.on')].map(e => e.getAttribute('data-sd-task')),
                    hit: [...document.querySelectorAll('.sd-mod.task-hit')].map(e => e.getAttribute('data-sd-mod')),
                    dim: [...document.querySelectorAll('.sd-mod.task-dim')].map(e => e.getAttribute('data-sd-mod')),
                    win: (document.querySelector('#sdWindow .sd-window-title h2') || {}).innerText || '',
                    focus: [...document.querySelectorAll('#sdWindow .sd-param.task-focus')].map(e => e.getAttribute('data-sd-row')),
                    task: (document.querySelector('.sd-window-task') || {}).innerText || '',
                    masks: document.querySelectorAll('#sdWindowMask.open').length,
                    controls: [...new Set([...document.querySelectorAll('#sdMods [data-sd-key]')].map(e => e.getAttribute('data-sd-key')))].length
                })"""
            )
            check(tstate["active"] == [tid] and tstate["hit"] == hit and tstate["dim"] == dim,
                  f"任务 {tid} 高亮/降级对应模块", results, tstate)
            check(tstate["masks"] == 1 and win_title in tstate["win"], f"任务 {tid} 打开对应橱窗", results, tstate["win"])
            check(all(k in tstate["focus"] for k in focus), f"任务 {tid} 聚焦典型参数", results, tstate["focus"])
            check(tstate["controls"] == 5, f"任务 {tid} 不产生第二套首屏控件", results, tstate["controls"])
            close_overlay(page)
            cleared = page.evaluate("({active:document.querySelectorAll('.sd-task.on').length,hit:document.querySelectorAll('.sd-mod.task-hit').length,win:document.querySelectorAll('#sdWindowMask.open').length})")
            check(cleared["active"] == 0 and cleared["hit"] == 0 and cleared["win"] == 0, f"任务 {tid} 可关闭并清除定位", results, cleared)

        page.click('[data-sd-task="operation"]')
        page.wait_for_timeout(650)
        op = page.evaluate(
            """() => ({
                active: [...document.querySelectorAll('.sd-task.on')].map(e => e.getAttribute('data-sd-task')),
                drawer: !!document.querySelector('#taMask.open'),
                picks: document.querySelectorAll('[data-ta-pick]').length,
                types: document.querySelectorAll('.ta-type-btn').length,
                forms: document.querySelectorAll('.ta-compose [data-ta-field]').length
            })"""
        )
        check(op["active"] == ["operation"] and op["drawer"] and op["picks"] > 0 and op["types"] == 0 and op["forms"] == 0,
              "行车组织任务在未选车时只展示候选车", results, op)
        page.click(".ta-foot [data-ta-close]")
        page.wait_for_timeout(320)
        check(page.evaluate("document.querySelectorAll('.sd-task.on').length") == 0, "关闭列车抽屉后任务高亮复位", results)

        # ---- 33 项参数可达 + 每行执行标签
        rows, row_tags, label_set = set(), [], set()
        for sec in ("control", "line", "express", "formation", "disturb", "resolve"):
            open_window(page, sec)
            if sec == "line":
                routing = page.locator('#sdWindow [data-sd-set="routing"]')
                if routing.count() > 1:
                    routing.nth(1).click()
                    page.wait_for_timeout(180)
            if sec == "disturb":
                page.locator('#sdWindow [data-sd-key="interruption"]').check()
                page.wait_for_timeout(220)
                page.locator('#sdWindow [data-sd-key="skipAndEvacuate"]').check()
                page.wait_for_timeout(260)
            win_rows = page.locator("#sdWindow [data-sd-row]").evaluate_all("els=>els.map(e=>e.getAttribute('data-sd-row'))")
            tags = page.locator("#sdWindow [data-sd-row] .sd-exec-tag").evaluate_all("els=>els.map(e=>e.innerText.trim())")
            rows.update(win_rows)
            row_tags.append((sec, len(win_rows), len(tags)))
            label_set.update(tags)
            close_overlay(page)
        declared = api_keys()
        check(len(declared) == 33 and len(rows) >= 33, "33 项声明参数在橱窗中可达", results, f"declared={len(declared)} rows={len(rows)}")
        check(not (set(declared) - rows), "接口参数全部可定位", results, sorted(set(declared) - rows))
        check(all(n == t and n > 0 for _, n, t in row_tags), "每个参数行带且仅带一个执行标签", results, row_tags)
        check({"实跑", "估算", "输入项", "预留", "前端校核"} <= label_set, "执行标签覆盖五类状态", results, sorted(label_set))
        page.click("#sdReset")
        page.wait_for_timeout(350)

        # ---- 执行门槛：只有 simulation 进入 runParams
        open_window(page, "control")
        set_control(page, "simSeconds", "num", 9000)
        page.wait_for_timeout(280)
        close_overlay(page)
        open_window(page, "formation")
        set_control(page, "formation", "range", 900)
        page.wait_for_timeout(280)
        close_overlay(page)
        open_window(page, "line")
        page.locator('#sdWindow [data-sd-set="routing"]').nth(1).click()
        page.wait_for_timeout(280)
        close_overlay(page)
        open_window(page, "disturb")
        page.locator('#sdWindow [data-sd-key="interruption"]').check()
        page.wait_for_timeout(300)
        close_overlay(page)
        open_window(page, "express")
        set_control(page, "expressRatio", "range", 10)
        page.wait_for_timeout(280)
        close_overlay(page)
        open_window(page, "resolve")
        page.locator('#sdWindow [data-sd-key="autoResolve"]').check()
        page.wait_for_timeout(300)
        close_overlay(page)
        gate = page.evaluate(
            """() => ({
                params: OR.ScenarioDeck.runParams(),
                changed: OR.ScenarioDeck.changes().map(c => c.key),
                summary: OR.Execution.summary(),
                conflictMode: OR.Execution.resolve('conflictCheck').mode,
                conflictLabel: OR.Execution.resolve('conflictCheck').label,
                values: OR.ScenarioDeck.values()
            })"""
        )
        params = gate["params"]
        check(params.get("simSeconds") == 9000 and params.get("expressRatio") == 10 and str(params.get("interruption", "")).startswith("offline:"),
              "仿真参数进入 runParams", results, params)
        forbidden = ["formation", "trainCapacity", "routing", "shortTurnFrom", "shortTurnTo", "autoResolve", "conflictCheck", "deviation", "expressStops", "expressRatio_"]
        check(not any(k in params for k in forbidden), "估算/预留参数不进入 runParams", results, {k: params.get(k) for k in forbidden if k in params})
        check(gate["summary"]["simulation"] == 12 and gate["summary"]["estimate"] == 5 and gate["summary"]["total"] == 33,
              "执行统计 12 实跑 / 5 估算 / 33 项", results, gate["summary"])
        check(gate["conflictMode"] == "estimate" and gate["conflictLabel"] == "前端校核", "冲突校核标为前端校核", results, f"{gate['conflictMode']}/{gate['conflictLabel']}")
        page.click("#sdReset")
        page.wait_for_timeout(350)
        check(page.locator("#sdDiffCount").inner_text() == "0", "恢复基线清除差异", results)

        # ---- 深链预选列车 + 列车动作全流程
        goto(page, "/#/simulate/scenario?train=2012", 1000)
        sel = page.evaluate(
            """() => ({
                focus: OR.S.scenarioTrainFocus,
                open: !!document.querySelector('#taMask.open'),
                title: (document.querySelector('.ta-train-top h3') || {}).innerText || '',
                chain: (document.querySelector('.ta-chain .ta-sec-h') || {}).innerText || '',
                hash: location.hash,
                types: [...document.querySelectorAll('.ta-type-btn')].map(e => ({t: e.innerText.trim(), d: e.disabled})),
                nav: [...document.querySelectorAll('.ta-nav-btn')].map(e => e.innerText.trim())
            })"""
        )
        check(sel["focus"] == 2012 and sel["open"] and "2012" in sel["title"], "深链打开场景并预选列车", results, sel)
        check("按图定接续推断" in sel["chain"] and "train=2012" in sel["hash"], "深链保留车次且标识接续来源", results, sel["chain"] + " | " + sel["hash"])
        check(sel["types"][3]["d"] and sel["types"][4]["d"] and "待实跑" in sel["types"][3]["t"], "未接入的动作保持待实跑禁用", results, sel["types"])
        check(len(sel["nav"]) == 2 and all(sel["nav"]), "提供上一列/下一列相邻车", results, sel["nav"])
        page.screenshot(path=str(OUT / "v5_drawer_selected_1366.png"))

        def action_state():
            return page.evaluate(
                """() => ({
                    actions: OR.TrainActions.runActions(),
                    errors: (document.querySelector('#taErrors') || {}).innerText || '',
                    diff: (document.querySelector('#sdDiffCount') || {}).innerText || '',
                    stat: (document.querySelector('#sdBoardStat') || {}).innerText || '',
                    actionline: (document.querySelector('#sdActionLine') || {}).innerText || '',
                    markers: document.querySelectorAll('#sdActionLine .sd-actionline-track i').length,
                    listRows: document.querySelectorAll('.ta-action-row').length,
                    impact: [...document.querySelectorAll('#sdImpactChanges .sd-change-line')].map(e => e.innerText.replace(/\\s+/g, ' ').trim()),
                    hash: location.hash
                })"""
            )

        at_num = '[data-ta-field="at"][data-ta-ctl="num"]'
        page.fill(at_num, "9000")
        page.dispatch_event(at_num, "change")
        page.click("[data-ta-add]")
        page.wait_for_timeout(420)
        st = action_state()
        check(not st["actions"] and "终到" in st["errors"], "停运超出车次终到时刻被校验拦截", results, st["errors"])
        page.fill(at_num, "1500")
        page.dispatch_event(at_num, "change")
        page.click("[data-ta-add]")
        page.wait_for_timeout(500)
        st = action_state()
        check(len(st["actions"]) == 1 and st["actions"][0]["type"] == "stop" and st["actions"][0]["service"] == 2012, "停运动作加入场景", results, st["actions"])
        check(st["diff"] == "1" and st["stat"] == "1 项变更" and st["markers"] == 1 and st["listRows"] == 1, "动作计入差异、时间条与动作清单", results, st)

        page.click('[data-ta-type="reroute"]')
        page.wait_for_timeout(300)
        page.fill(at_num, "1500")
        page.dispatch_event(at_num, "change")
        page.click("[data-ta-add]")
        page.wait_for_timeout(350)
        st = action_state()
        check(len(st["actions"]) == 1 and "起终点与原车次相同" in st["errors"], "改起终点未变化被校验拦截", results, st["errors"])
        page.select_option('[data-ta-field="destination"]', "12")
        page.wait_for_timeout(160)
        page.click("[data-ta-add]")
        page.wait_for_timeout(450)
        st = action_state()
        reroute = [a for a in st["actions"] if a["type"] == "reroute"]
        check(len(st["actions"]) == 2 and reroute and reroute[0]["origin"] == 23 and reroute[0]["destination"] == 12 and reroute[0]["at"] == 1500,
              "改起终点动作写入起终点与时刻", results, reroute)

        page.click('[data-ta-type="add"]')
        page.wait_for_timeout(320)
        add_default = page.evaluate(
            """() => ({fields: Object.fromEntries([...document.querySelectorAll('.ta-compose [data-ta-field]')].map(e => [e.getAttribute('data-ta-field') + ':' + (e.getAttribute('data-ta-ctl') || ''), e.value])), hint: (document.querySelector('.ta-form-hint') || {}).innerText || ''})"""
        )
        check("参照 #2012" in add_default["hint"] and "newService:" in add_default["fields"],
              "前后加开绑定参照车次", results, add_default["hint"])
        page.click("[data-ta-add]")
        page.wait_for_timeout(480)
        page.click('[data-ta-position="before"]')
        page.wait_for_timeout(320)
        before_at = page.locator(at_num).input_value()
        page.click("[data-ta-add]")
        page.wait_for_timeout(480)
        st = action_state()
        adds = [a for a in st["actions"] if a["type"] == "add"]
        check(len(st["actions"]) == 4 and len(adds) == 2 and {a["position"] for a in adds} == {"after", "before"},
              "前后加开各生成一条动作", results, adds)
        check(all(a.get("referenceService") == 2012 for a in adds) and len({a.get("newService") for a in adds}) == 2 and before_at != "",
              "加开动作带参照车次与不同新车次号", results, {"before_at": before_at, "adds": adds})
        check(st["markers"] >= 4 and "4 项" in st["actionline"] and any("列车动作" in x for x in st["impact"]),
              "动作汇总进入时间条与场景变更", results, {"line": st["actionline"], "impact": st["impact"][:3]})
        page.screenshot(path=str(OUT / "v5_drawer_actions_1366.png"))

        page.click(".ta-foot [data-ta-close]")
        page.wait_for_timeout(350)
        closed = page.evaluate("({open:!!document.querySelector('#taMask.open'), focus:OR.S.scenarioTrainFocus, hash:location.hash})")
        check(not closed["open"] and closed["focus"] is None and "train=" not in closed["hash"], "关闭抽屉清理车次深链", results, closed)

        page.click("#sdDiffBtn")
        page.wait_for_timeout(380)
        diff = page.evaluate(
            """() => ({
                text: (document.querySelector('#sdWindow') || {}).innerText || '',
                rows: document.querySelectorAll('#sdWindow .sd-diff-row').length,
                actions: document.querySelectorAll('#sdWindow .sd-diff-action').length,
                remove: document.querySelectorAll('#sdWindow [data-sd-remove-train-action]').length
            })"""
        )
        check(diff["rows"] == 4 and diff["actions"] == 4 and diff["remove"] == 4 and "场景差异" in diff["text"], "差异窗列出列车动作并可移除", results, {k: diff[k] for k in ("rows", "actions", "remove")})
        page.screenshot(path=str(OUT / "v5_diff_actions_1366.png"))
        page.locator("#sdWindow [data-sd-remove-train-action]").first.click()
        page.wait_for_timeout(420)
        after_rm = page.evaluate("({rows:document.querySelectorAll('#sdWindow .sd-diff-row').length,diff:document.querySelector('#sdDiffCount').innerText,count:(document.querySelector('#sdWindowCount')||{}).innerText})")
        check(after_rm["rows"] == 3 and after_rm["diff"] == "3", "差异窗移除动作后计数同步", results, after_rm)
        close_overlay(page)

        reload(page)
        restored = page.evaluate(
            """() => ({
                n: OR.S.scenarioDraft.trainActions.length,
                actions: OR.TrainActions.runActions(),
                diff: (document.querySelector('#sdDiffCount') || {}).innerText || '',
                drawer: !!document.querySelector('#taMask.open')
            })"""
        )
        check(restored["n"] == 3 and len(restored["actions"]) == 3 and restored["diff"] == "3" and not restored["drawer"],
              "自动保存后刷新恢复列车动作", results, restored)

        pv = page.evaluate(
            """() => OR.Interventions.create({key:'headwayPlan', effectiveAt:1800, endAt:null, scopeType:'line', scopeId:'line', newValue:'0:180', note:'v5 冒烟'})"""
        )
        page.wait_for_timeout(480)
        mixed = page.evaluate(
            """() => ({
                p: OR.S.scenarioDraft.paramActions.length,
                diff: (document.querySelector('#sdDiffCount') || {}).innerText || '',
                timeline: OR.TrainActions.timelineEvents().map(e => e.label),
                markers: document.querySelectorAll('#sdActionLine .sd-actionline-track i').length
            })"""
        )
        check(pv.get("ok") and mixed["p"] == 1 and mixed["diff"] == "4" and mixed["markers"] == 4 and len(mixed["timeline"]) == 4,
              "参数时间点并入同一份场景草稿与动作时间条", results, mixed)

        with page.expect_download() as dl:
            page.click("#sdExportBtn")
        export_path = dl.value.path()
        exported = json.load(open(export_path, encoding="utf-8"))
        check(dl.value.suggested_filename == "orbit-scenario.json" and exported.get("version") == 3,
              "导出场景为 v3 时间点动作格式", results, f"{dl.value.suggested_filename} v={exported.get('version')}")
        check(len(exported.get("trainActions", [])) == 3 and len(exported.get("paramActions", [])) == 1 and len(exported.get("values", {})) >= 33,
              "导出包含参数、列车动作与时间点动作", results, {"v": len(exported.get("values", {})), "ta": len(exported.get("trainActions", [])), "pa": len(exported.get("paramActions", []))})

        page.click("#sdReset")
        page.wait_for_timeout(400)
        reset_state = page.evaluate("({n:OR.S.scenarioDraft.trainActions.length,p:OR.S.scenarioDraft.paramActions.length,diff:document.querySelector('#sdDiffCount').innerText,line:(document.querySelector('#sdActionLine')||{}).innerText})")
        check(reset_state["n"] == 0 and reset_state["p"] == 0 and reset_state["diff"] == "0" and "暂无动作" in reset_state["line"],
              "恢复基线清空参数、列车动作与时间点动作", results, reset_state)

        imported = json.loads(json.dumps(exported))
        imported["values"]["simSeconds"] = 9000
        imp_path = Path(tempfile.gettempdir()) / "orbit_v5_import.json"
        with io.open(imp_path, "w", encoding="utf-8") as f:
            json.dump(imported, f, ensure_ascii=False)
        page.set_input_files("#sdFile", str(imp_path))
        page.wait_for_timeout(1000)
        imp_state = page.evaluate(
            """() => ({
                n: OR.S.scenarioDraft.trainActions.length,
                p: OR.S.scenarioDraft.paramActions.length,
                sim: OR.ScenarioDeck.values().simSeconds,
                diff: (document.querySelector('#sdDiffCount') || {}).innerText || '',
                timeline: OR.TrainActions.timelineEvents().map(e => e.label),
                hasTrain: !!document.querySelector('#sdImpactChanges .sd-change-line')
            })"""
        )
        check(imp_state["n"] == 3 and imp_state["p"] == 1 and imp_state["sim"] == 9000 and imp_state["diff"] == "5",
              "导入恢复参数、列车动作与时间点动作", results, imp_state)
        check(len(imp_state["timeline"]) == 4 and imp_state["hasTrain"], "导入后时间条与场景变更同步", results, imp_state["timeline"])
        page.click("#sdReset")
        page.wait_for_timeout(380)

        # ---- 提交确认：动作随作业请求体下发（stub，不启动真实作业）
        page.evaluate("OR.TrainActions.add({type:'stop', service:2012, at:1500})")
        page.wait_for_timeout(420)
        page.evaluate(
            """() => {
                window.__v5Job = null;
                window.__v5OrigStart = OR.startJob;
                window.__v5OrigDrawer = OR.openTaskDrawer;
                OR.startJob = function (body) { window.__v5Job = body; return Promise.resolve({ok: true, jobId: 'v5-test-job'}); };
                OR.openTaskDrawer = function () {};
            }"""
        )
        page.click("#sdSubmitRun")
        page.wait_for_timeout(500)
        modal = page.evaluate(
            """() => ({
                open: document.querySelector('#focusMask').classList.contains('open'),
                text: (document.querySelector('#focusPanel') || {}).innerText || '',
                paramsCount: Object.keys(OR.ScenarioDeck.runParams()).length
            })"""
        )
        check(modal["open"] and "列车动作 · 1 项" in modal["text"] and "随作业下发 · 待实跑" in modal["text"],
              "提交确认展示列车动作与执行状态", results, modal["text"].replace("\n", " ")[:240])
        page.screenshot(path=str(OUT / "v5_confirm_actions_1366.png"))
        page.click("[data-run-go]")
        page.wait_for_timeout(850)
        job = page.evaluate("({body:window.__v5Job, jobId:OR.S.jobId, open:document.querySelector('#focusMask').classList.contains('open')})")
        check(bool(job["body"]) and isinstance(job["body"].get("trainActions"), list) and len(job["body"]["trainActions"]) == 1,
              "作业请求体携带 trainActions", results, job["body"])
        check(job["body"].get("simSeconds") == 14500, "作业请求体同时携带仿真参数", results, job["body"].get("simSeconds"))
        check(job["jobId"] == "v5-test-job" and not job["open"], "确认后提交到同一作业入口", results, job["jobId"])
        page.evaluate("() => { OR.startJob = window.__v5OrigStart; OR.openTaskDrawer = window.__v5OrigDrawer; }")
        page.click("#sdReset")
        page.wait_for_timeout(300)

        check(len(errors) == 0, "场景交互全过程无脚本错误", results, "; ".join(errors[:3]))
        ctx.close()

        # ==================================================================
        # C2 · 场景入口/干预 UI/能力门槛/检视器（1366×768）
        # ==================================================================
        ctx = browser.new_context(viewport={"width": 1366, "height": 768})
        page = ctx.new_page()
        errors = attach_errors(page)
        goto(page, "/#/simulate/scenario")

        page.click("#sdTrainEntryCard")
        page.wait_for_timeout(600)
        entry = page.evaluate(
            """() => ({
                open: !!document.querySelector('#taMask.open'),
                picks: document.querySelectorAll('[data-ta-pick]').length,
                types: document.querySelectorAll('.ta-type-btn').length,
                forms: document.querySelectorAll('.ta-compose [data-ta-field]').length,
                focus: OR.S.scenarioTrainFocus
            })"""
        )
        check(entry["open"] and entry["picks"] > 0 and entry["types"] == 0 and entry["forms"] == 0, "首屏调整入口未选车时只给候选车", results, entry)
        page.locator("[data-ta-pick]").first.click()
        page.wait_for_timeout(500)
        picked = page.evaluate(
            """() => ({
                focus: OR.S.scenarioTrainFocus,
                open: !!document.querySelector('#taMask.open'),
                form: document.querySelectorAll('.ta-compose [data-ta-field]').length,
                hash: location.hash,
                title: (document.querySelector('.ta-train-top h3') || {}).innerText || ''
            })"""
        )
        check(picked["open"] and picked["form"] > 0 and picked["hash"].find("train=") >= 0, "选中候选车后出现动作表单并写入深链", results, picked)
        page.click(".ta-foot [data-ta-close]")
        page.wait_for_timeout(320)

        page.evaluate("OR.S.selTrain = 2012; OR.S.selTrainManual = true;")
        page.click('[data-sd-task="operation"]')
        page.wait_for_timeout(700)
        selected = page.evaluate(
            """() => ({
                active: [...document.querySelectorAll('.sd-task.on')].map(e => e.getAttribute('data-sd-task')),
                open: !!document.querySelector('#taMask.open'),
                picks: document.querySelectorAll('[data-ta-pick]').length,
                title: (document.querySelector('.ta-train-top h3') || {}).innerText || '',
                focus: OR.S.scenarioTrainFocus
            })"""
        )
        check(selected["open"] and selected["picks"] == 0 and "2012" in selected["title"] and selected["focus"] == 2012,
              "行车组织任务沿用当前选中列车", results, selected)
        page.click(".ta-foot [data-ta-close]")
        page.wait_for_timeout(320)

        # ---- 参数干预 UI 与统一草稿
        page.evaluate("OR.Interventions.open()")
        page.wait_for_timeout(450)
        iv_open = page.evaluate(
            """() => ({
                open: document.querySelector('#inspector').classList.contains('open'),
                mode: OR.S.inspectorMode,
                fields: ['ivEffective', 'ivParam', 'ivValue', 'ivNote'].map(id => !!document.getElementById(id)),
                param: (document.querySelector('#ivParam') || {}).value || ''
            })"""
        )
        check(iv_open["open"] and iv_open["fields"] == [True, True, True, True] and iv_open["mode"] == "intervention", "参数时间点编辑器可用", results, iv_open)
        page.fill("#ivValue", "9000")
        page.fill("#ivNote", "v5 界面草稿")
        page.click("#ivForm .iv-submit")
        page.wait_for_timeout(700)
        iv_created = page.evaluate(
            """() => ({
                n: OR.S.scenarioDraft.paramActions.length,
                err: (document.querySelector('#ivError') || {}).innerText || '',
                diff: (document.querySelector('#sdDiffCount') || {}).innerText || '',
                listed: document.querySelectorAll('#ivList [data-iv]').length,
                timeline: OR.TrainActions.timelineEvents().map(e => e.label)
            })"""
        )
        check(iv_created["n"] == 1 and not iv_created["err"] and iv_created["diff"] == "1" and iv_created["listed"] == 1,
              "界面保存的时间点草稿写入统一场景草稿", results, iv_created)
        page.locator("#ivList [data-iv-delete]").first.click()
        page.wait_for_timeout(450)
        iv_deleted = page.evaluate("({n:OR.S.scenarioDraft.paramActions.length,diff:(document.querySelector('#sdDiffCount')||{}).innerText||'',listed:document.querySelectorAll('#ivList [data-iv]').length})")
        check(iv_deleted["n"] == 0 and iv_deleted["diff"] == "0" and iv_deleted["listed"] == 0, "界面删除时间点草稿同步场景", results, iv_deleted)
        page.click("#inspector [data-i-close]")
        page.wait_for_timeout(300)

        # ---- 旧独立草稿迁移并移除旧 key
        page.evaluate(
            """() => {
                localStorage.setItem('orbit:interventions:v1', JSON.stringify([{id:'iv-legacy', effectiveAt:2400, endAt:null, scopeType:'line', scopeId:'line', key:'headwayPlan', label:'发车间隔', oldValue:'0:200', newValue:'0:240', unit:'s', note:'旧草稿', enabled:true, status:'draft'}]));
                localStorage.removeItem('orbit:scenario-v3');
                localStorage.removeItem('orbit:scenario-v2');
            }"""
        )
        reload(page)
        migrated = page.evaluate(
            """() => ({
                n: OR.S.scenarioDraft.paramActions.length,
                first: (OR.S.scenarioDraft.paramActions[0] || {}).id || '',
                oldKey: localStorage.getItem('orbit:interventions:v1'),
                diff: (document.querySelector('#sdDiffCount') || {}).innerText || '',
                timeline: OR.TrainActions.timelineEvents().map(e => e.label)
            })"""
        )
        check(migrated["n"] == 1 and migrated["first"] == "iv-legacy" and migrated["oldKey"] is None and migrated["diff"] == "1",
              "旧干预草稿迁移到场景草稿并移除旧 key", results, migrated)
        page.click("#sdReset")
        page.wait_for_timeout(350)

        # ---- 后端能力注入前/后动作门槛
        page.click("#sdTrainEntry")
        page.wait_for_timeout(550)
        page.locator("[data-ta-pick]").first.click()
        page.wait_for_timeout(450)
        pre_cap = page.evaluate(
            """() => [[...document.querySelectorAll('.ta-type-btn')].map(e => ({t: e.innerText.trim(), d: e.disabled})), (document.querySelector('.ta-head-tags .ta-src-tag') || {}).innerText || '']"""
        )
        check(pre_cap[0][3]["d"] and pre_cap[0][4]["d"] and "待实跑" in pre_cap[1], "无动作能力时提前折返/清客禁用", results, pre_cap)
        page.click(".ta-foot [data-ta-close]")
        page.wait_for_timeout(300)
        page.evaluate(
            """() => {
                OR.S.capability = {capability: [{feature: '列车动作（停运/加开/改起终点）', support: 'full'}]};
                OR.TrainActions.resetCache();
            }"""
        )
        page.click("#sdTrainEntry")
        page.wait_for_timeout(550)
        page.locator("[data-ta-pick]").first.click()
        page.wait_for_timeout(450)
        post_cap = page.evaluate(
            """() => [[...document.querySelectorAll('.ta-type-btn')].map(e => ({t: e.innerText.trim(), d: e.disabled})), (document.querySelector('.ta-head-tags .ta-src-tag') || {}).innerText || '']"""
        )
        check((not post_cap[0][3]["d"]) and (not post_cap[0][4]["d"]) and "后端执行" in post_cap[1], "声明动作能力后预留动作启用并标后端执行", results, post_cap)
        page.click('[data-ta-type="advance-turnback"]')
        page.wait_for_timeout(280)
        page.click("[data-ta-add]")
        page.wait_for_timeout(480)
        adv = page.evaluate("({actions:OR.TrainActions.runActions(), errors:(document.querySelector('#taErrors')||{}).innerText||''})")
        check(len(adv["actions"]) == 1 and adv["actions"][0]["type"] == "advance-turnback" and "turnbackStation" in adv["actions"][0],
              "提前折返按契约写入折返站", results, adv)
        page.click(".ta-foot [data-ta-close]")
        page.wait_for_timeout(300)
        page.evaluate("() => { OR.S.capability = null; OR.TrainActions.resetCache(); }")
        page.click("#sdReset")
        page.wait_for_timeout(320)

        # ---- 检视器：列车运行链 / 场景入口
        page.evaluate("OR.inspect('train', 2012)")
        page.wait_for_timeout(450)
        insp = page.evaluate(
            """() => ({
                open: document.querySelector('#inspector').classList.contains('open'),
                text: (document.querySelector('#inspector') || {}).innerText || '',
                chainBtn: document.querySelectorAll('#inspector [data-i-act="train-chain"]').length,
                toScene: document.querySelectorAll('#inspector [data-i-act="to-scenario"]').length
            })"""
        )
        check(insp["open"] and insp["chainBtn"] == 1 and insp["toScene"] == 1 and "按图定接续推断" in insp["text"],
              "列车检视器展示运行链与场景入口", results, insp["text"].replace("\n", " ")[:180])
        page.click('#inspector [data-i-act="to-scenario"]')
        page.wait_for_timeout(950)
        train_scene = page.evaluate(
            """() => ({
                view: OR.S.board + '/' + OR.S.lens,
                open: !!document.querySelector('#taMask.open'),
                focus: OR.S.scenarioTrainFocus,
                title: (document.querySelector('.ta-train-top h3') || {}).innerText || '',
                hash: location.hash
            })"""
        )
        check(train_scene["view"] == "simulate/scenario" and train_scene["open"] and train_scene["focus"] == 2012 and "train=2012" in train_scene["hash"],
              "列车检视器深链进入场景并预选车次", results, train_scene)
        page.click(".ta-foot [data-ta-close]")
        page.wait_for_timeout(320)
        check(len(errors) == 0, "入口/干预/能力门槛无脚本错误", results, "; ".join(errors[:3]))
        ctx.close()

        # ==================================================================
        # C3 · 来源标注 / 自动演示 / 后端折返对象 / 同源对比 / 诊断来源
        # ==================================================================
        ctx = browser.new_context(viewport={"width": 1366, "height": 768})
        page = ctx.new_page()
        errors = attach_errors(page)
        goto(page, "/#/observe/overview", 1150)

        base_ops = page.evaluate(
            """() => {
                const d = OR.charts.ops.detail(1008, OR.S.t);
                const side = document.querySelector('.ops-side');
                return {
                    turnLabel: (document.querySelector('[data-count-label="turnback"]') || {}).innerText || '',
                    legend: (document.querySelector('.ops-legend') || {}).innerText.replace(/\\s+/g, ' ').trim(),
                    source: OR.charts.ops.sourceState(),
                    hasMotion: OR.charts.ops.hasMotion(),
                    chain: d ? d.chain.source : '',
                    route: d ? d.route.source : '',
                    track: d && d.track ? d.track : null,
                    sideText: side ? side.innerText : '',
                    accident: document.body.innerText.includes('事故微观'),
                    body: document.body.innerText
                };
            }"""
        )
        check(base_ops["turnLabel"] == "折返·推算" and base_ops["source"]["turnbacks"] == "inferred", "无后端折返对象时标为推算来源", results, base_ops["turnLabel"] + " / " + str(base_ops["source"]))
        check("按图定推断" in base_ops["legend"] and "静态校核" in base_ops["legend"] and "待避·解释" in base_ops["legend"],
              "运营舞台图例标明推断与静态校核来源", results, base_ops["legend"])
        check(base_ops["chain"] == "inferred" and base_ops["route"] == "inferred" and not base_ops["hasMotion"], "无后端对象时运行链为图定推断且无运行曲线", results, base_ops)
        check(not any(t in base_ops["body"] for t in OLD_TERMS), "运营舞台无旧推断式冲突文案", results, [t for t in OLD_TERMS if t in base_ops["body"]])
        check(not base_ops["accident"], "无 trainMotion 数据时不出现事故微观入口", results)
        page.screenshot(path=str(OUT / "v5_ops_sources_1366.png"))

        page.click('[data-ops-act="demo"]')
        page.wait_for_timeout(750)
        demo = page.evaluate(
            """() => ({
                tag: (document.querySelector('[data-scenario-tag]') || {}).innerText || '',
                on: (document.querySelector('[data-ops-act="demo"]') || {}).classList.contains('on')
            })"""
        )
        check("自动演示" in demo["tag"] and demo["on"], "自动演示显示明确状态与来源", results, demo)
        page.click('[data-ops-act="demo"]')
        page.wait_for_timeout(380)
        page.click('[data-ops-act="hold"]')
        page.wait_for_timeout(560)
        hold_state = page.evaluate(
            """() => ({
                tag: (document.querySelector('[data-scenario-tag]') || {}).innerText || '',
                side: (document.querySelector('.ops-side') || {}).innerText || ''
            })"""
        )
        check("待避 / 越行 · 运行解释" in hold_state["tag"] and "待避·解释" in hold_state["side"], "待避/越行标为运行解释", results, hold_state["tag"])
        page.click('[data-ops-act="hold"]')
        page.wait_for_timeout(320)
        page.click('[data-ops-act="conflict"]')
        page.wait_for_timeout(560)
        conflict_state = page.evaluate(
            """() => ({
                tag: (document.querySelector('[data-scenario-tag]') || {}).innerText || '',
                body: document.body.innerText
            })"""
        )
        check("静态间隔校核" in conflict_state["tag"], "冲突镜头标为静态校核", results, conflict_state["tag"])
        check(not any(t in conflict_state["body"] for t in OLD_TERMS), "静态校核视图无旧冲突标签", results)
        page.click('[data-ops-act="conflict"]')
        page.wait_for_timeout(320)

        # ---- 注入后端 turnbacks / routes
        inj = page.evaluate(
            """() => {
                const plan = OR.S.actualById[1008] || OR.S.planById[1008];
                const last = plan.stops[plan.stops.length - 1];
                const first = plan.stops[0];
                OR.S.ds.turnbacks = [{physicalTrainId: 'T-08', fromService: 1008, toService: 2014, station: last.station,
                    track: 2, arriveAt: last.arrive, departAt: last.arrive + 120, state: 'turnback', cleared: true}];
                OR.S.ds.routes = [{service: 1008, origin: first.station, destination: last.station, direction: plan.direction, short: false}];
                OR.charts.ops.invalidate();
                OR.Time.seek(last.arrive + 60, {pause: true, sync: false});
                return {last, t: OR.S.t};
            }"""
        )
        page.evaluate("OR.go('observe','overview')")
        page.wait_for_timeout(1100)
        be = page.evaluate(
            """() => {
                const d = OR.charts.ops.detail(1008, OR.S.t);
                const ev = OR.charts.ops.events(OR.S.t, 1008, 6).rows;
                return {
                    countLabel: (document.querySelector('[data-count-label="turnback"]') || {}).innerText || '',
                    source: OR.charts.ops.sourceState(),
                    chain: OR.charts.ops.chain(1008),
                    detail: d ? {load: d.load, cleared: d.pos && d.pos.cleared, track: d.track, turnback: d.turnback} : null,
                    events: ev.map(e => ({label: e.label, type: e.type, source: e.source}))
                };
            }"""
        )
        check(be["countLabel"] == "折返" and be["source"]["turnbacks"] == "backend", "后端折返对象生效后计数改为折返", results, be["countLabel"] + " / " + str(be["source"]))
        check(be["chain"]["source"] == "backend" and be["chain"]["physicalTrainId"] == "T-08" and be["chain"]["nextService"] == 2014,
              "运行链使用后端车底与接续车次", results, {"source": be["chain"]["source"], "phys": be["chain"]["physicalTrainId"], "next": be["chain"]["nextService"]})
        check(be["detail"] and be["detail"]["load"] == 0 and be["detail"]["cleared"] and be["detail"]["track"]["source"] == "backend",
              "清客/空车折返时 onboard 归零并标后端来源", results, be["detail"])
        check(any(e["type"] == "turnback" and e["source"] == "backend" and "折返作业" in e["label"] for e in be["events"]),
              "临近事件包含后端折返作业", results, be["events"])
        page.evaluate("OR.inspect('chain', OR.charts.ops.chain(1008))")
        page.wait_for_timeout(480)
        cinsp = page.evaluate(
            """() => ({
                open: document.querySelector('#inspector').classList.contains('open'),
                text: (document.querySelector('#inspector') || {}).innerText || ''
            })"""
        )
        check(cinsp["open"] and all(k in cinsp["text"] for k in ("后端车底链", "物理车底", "T-08", "已清客", "在场景中调整这列车")),
              "折返作业链详情展示物理车底与清客状态", results, cinsp["text"].replace("\n", " ")[:220])
        page.screenshot(path=str(OUT / "v5_chain_backend_1366.png"))
        page.click("#inspector [data-i-close]")
        page.wait_for_timeout(260)

        page.evaluate("OR.S.selTrain = 1008; OR.S.selTrainManual = true; OR.go('observe','network')")
        page.wait_for_timeout(1150)
        net = page.evaluate(
            """() => {
                const chain = document.querySelector('.net-chain-btn');
                const tile = document.querySelector('#netTrain');
                return {
                    chain: chain ? chain.innerText.replace(/\\s+/g, ' ').trim() : '',
                    bottom: chain ? Math.round(chain.getBoundingClientRect().bottom) : 0,
                    tileBottom: tile ? Math.round(tile.getBoundingClientRect().bottom) : 0,
                    ta: document.querySelectorAll('.net-ta-btn').length
                };
            }"""
        )
        check("后端车底链" in net["chain"] and "#1008" in net["chain"] and "#2014" in net["chain"] and net["ta"] == 1,
              "线网列车详情显示后端车底链与调整入口", results, net)
        check(net["bottom"] <= net["tileBottom"] and net["tileBottom"] > 0, "线网运行链入口位于列车卡片内", results, {"bottom": net["bottom"], "tileBottom": net["tileBottom"]})
        page.screenshot(path=str(OUT / "v5_network_chain_1366.png"))
        page.click(".net-ta-btn")
        page.wait_for_timeout(950)
        net_go = page.evaluate(
            """() => ({
                view: OR.S.board + '/' + OR.S.lens,
                open: !!document.querySelector('#taMask.open'),
                focus: OR.S.scenarioTrainFocus,
                title: (document.querySelector('.ta-train-top h3') || {}).innerText || '',
                hash: location.hash
            })"""
        )
        check(net_go["view"] == "simulate/scenario" and net_go["open"] and net_go["focus"] == 1008 and "train=1008" in net_go["hash"],
              "线网调整列车按钮深链进入场景", results, net_go)
        page.click(".ta-foot [data-ta-close]")
        page.wait_for_timeout(320)

        # ---- trainMotion 读取层（不生成事故微观入口）
        motion = page.evaluate(
            """() => {
                OR.S.ds.trainMotion = [{service: 1008, segments: [
                    {t0: 1250, t1: 1310, v: 14.2, a: 0.8, mode: 'traction', atpLimit: 16.0}
                ]}];
                OR.charts.ops.invalidate();
                const m = OR.charts.ops.motion(1008, 1280);
                const d = OR.charts.ops.detail(1008, 1280);
                return {has: OR.charts.ops.hasMotion(), m: m, detailMotion: d && d.motion, body: document.body.innerText};
            }"""
        )
        check(motion["has"] and motion["m"] and motion["m"]["source"] == "backend" and motion["m"]["v"] == 14.2 and motion["detailMotion"] is not None,
              "trainMotion 存在时读取层返回后端曲线", results, motion["m"])
        check("事故微观" not in motion["body"], "无 trainMotion 入口伪装，仅按数据读取", results)
        page.evaluate(
            """() => {
                const d = document.createElement('div');
                d.id = 'motionTest';
                d.style.cssText = 'position:fixed;left:0;top:0;width:1200px;height:700px;z-index:9999;background:#05070c';
                document.body.appendChild(d);
                window.__v5MotionStage = OR.OpsStage.mount(d, {mode: 'focus', selectedId: 1008});
            }"""
        )
        page.wait_for_timeout(900)
        motion_dom = page.evaluate(
            """() => ({
                text: (document.querySelector('#motionTest .ops-motion') || {}).innerText || '',
                side: (document.querySelector('#motionTest .ops-side') || {}).innerText || ''
            })"""
        )
        check("后端 trainMotion" in motion_dom["text"] and "14.2 m/s" in motion_dom["text"] and "ATP 限速" in motion_dom["text"],
              "数据存在时运行曲线在列车详情中显示", results, motion_dom["text"].replace("\n", " | ")[:200])
        page.evaluate("() => { if (window.__v5MotionStage) window.__v5MotionStage.destroy(); const d = document.getElementById('motionTest'); if (d) d.remove(); }")
        page.wait_for_timeout(300)

        # ---- 诊断来源
        page.evaluate("OR.ResultSource.set('actual', {toast: false})")
        page.evaluate("OR.go('simulate','diagnostics')")
        page.wait_for_timeout(1050)
        diag = page.evaluate(
            """() => ({
                items: [...document.querySelectorAll('#diaList .citem')].map(e => e.innerText.replace(/\\s+/g, ' ').trim()),
                tags: [...document.querySelectorAll('#diaList .dia-src')].map(e => e.innerText.trim()),
                body: document.body.innerText
            })"""
        )
        check("静态校核" in diag["tags"] and "运行记录" in diag["tags"] and "待校核" in diag["tags"], "诊断逐项标注静态校核/运行记录/待校核", results, sorted(set(diag["tags"])))
        c5 = [x for x in diag["items"] if x.startswith("C5") or x.startswith("C6")]
        check(len(c5) == 2 and all("待校核" in x for x in c5), "C5/C6 以待校核呈现且不生成确定结论", results, c5)
        check(not any(t in diag["body"] for t in OLD_TERMS), "诊断页无旧冲突文案", results)
        page.screenshot(path=str(OUT / "v5_diagnostics_1366.png"))
        page.evaluate("OR.ResultSource.set('projection', {toast: false})")
        page.wait_for_timeout(1000)
        diag_proj = page.evaluate(
            """() => ({
                tags: [...document.querySelectorAll('#diaList .dia-src')].map(e => e.innerText.trim()),
                first: (document.querySelector('#diaList .citem') || {}).innerText || ''
            })"""
        )
        check(diag_proj["tags"] and all(t == "投影估算" for t in diag_proj["tags"]), "投影诊断逐项标为投影估算", results, diag_proj["tags"])

        # ---- 同源对比：实测对实测、投影对投影
        page.evaluate("""() => { const v = OR.ScenarioDeck.values(); v.simSeconds = 9000; OR.ScenarioDeck.persistDraft(); }""")
        page.wait_for_timeout(300)
        page.evaluate("OR.ResultSource.set('actual', {toast: false})")
        page.evaluate("OR.go('simulate','runs')")
        page.wait_for_timeout(1000)
        cmp_act = page.evaluate(
            """() => ({
                kind: (document.querySelector('.cmp-kind-tag') || {}).innerText || '',
                options: [...document.querySelectorAll('#cmpBaselineSel option')].map(o => o.textContent),
                baseline: OR.S.compare && OR.S.compare.baseline && OR.S.compare.baseline.name,
                rows: (OR.S.compare && OR.S.compare.rows || []).map(r => [r.key, r.current, r.baseline]),
                curMetric: OR.ResultSource.metrics().totalDeparted,
                actual: OR.S.stats.totalDeparted
            })"""
        )
        check("实测" in cmp_act["kind"] and "投影" not in cmp_act["kind"], "实测对比标为实测 ↔ 实测", results, cmp_act["kind"])
        opts_act = [o for o in cmp_act["options"] if o.strip() and o.strip() != "请选择…"]
        check(opts_act and all("实测基线" in o and "场景投影" not in o for o in opts_act), "实测对比只列实测基线", results, opts_act)
        check(cmp_act["rows"] and cmp_act["rows"][0][0] == "totalDeparted" and cmp_act["rows"][0][1] == 29907, "实测对比当前值等于实测指标", results, cmp_act["rows"][:2])

        page.evaluate("OR.ResultSource.set('projection', {toast: false})")
        page.wait_for_timeout(1000)
        cmp_proj = page.evaluate(
            """() => ({
                kind: (document.querySelector('.cmp-kind-tag') || {}).innerText || '',
                options: [...document.querySelectorAll('#cmpBaselineSel option')].map(o => o.textContent),
                baseline: OR.S.compare && OR.S.compare.baseline && OR.S.compare.baseline.name,
                rows: (OR.S.compare && OR.S.compare.rows || []).map(r => [r.key, r.current, r.baseline]),
                curMetric: OR.ResultSource.metrics().totalDeparted,
                actual: OR.S.stats.totalDeparted
            })"""
        )
        opts_proj = [o for o in cmp_proj["options"] if o.strip() and o.strip() != "请选择…"]
        check("投影" in cmp_proj["kind"] and "实测" not in cmp_proj["kind"], "投影对比标为投影 ↔ 投影", results, cmp_proj["kind"])
        check(opts_proj and all("实测基线" not in o for o in opts_proj), "投影对比只列投影基线", results, opts_proj)
        check(cmp_proj["rows"] and cmp_proj["rows"][0][0] == "totalDeparted" and
              cmp_proj["rows"][0][1] == cmp_proj["curMetric"] and cmp_proj["rows"][0][2] == cmp_proj["actual"] and
              cmp_proj["curMetric"] != cmp_proj["actual"], "投影对比只与同源场景基线比较", results, cmp_proj["rows"][:2])
        page.once("dialog", lambda d: d.accept("v5 投影基线"))
        page.locator("#cmpCreateSnap").click()
        page.wait_for_timeout(850)
        cmp_local = page.evaluate(
            """() => ({
                baseline: OR.S.compare && OR.S.compare.baseline && OR.S.compare.baseline.name,
                local: !!(OR.S.compare && OR.S.compare.baseline && OR.S.compare.baseline.local),
                deltas: (OR.S.compare && OR.S.compare.rows || []).map(r => r.delta),
                options: [...document.querySelectorAll('#cmpBaselineSel option')].map(o => o.textContent),
                kind: (document.querySelector('.cmp-kind-tag') || {}).innerText || ''
            })"""
        )
        check(cmp_local["local"] and cmp_local["baseline"] == "v5 投影基线" and all(abs(d or 0) < 1e-9 for d in cmp_local["deltas"]),
              "保存当前投影为同源基线并归零差值", results, {"name": cmp_local["baseline"], "deltas": cmp_local["deltas"]})
        check(any("场景投影" in o for o in cmp_local["options"]), "本地投影基线进入投影下拉", results, cmp_local["options"])
        page.screenshot(path=str(OUT / "v5_compare_projection_1366.png"))
        page.locator('#resultSourceSwitch [data-result-source="actual"]').click()
        page.wait_for_timeout(950)
        back_act = page.evaluate(
            """() => ({
                kind: (document.querySelector('.cmp-kind-tag') || {}).innerText || '',
                options: [...document.querySelectorAll('#cmpBaselineSel option')].map(o => o.textContent),
                baseline: OR.S.compare && OR.S.compare.baseline && OR.S.compare.baseline.name,
                rows: (OR.S.compare && OR.S.compare.rows || []).map(r => [r.key, r.current])
            })"""
        )
        check("实测" in back_act["kind"] and back_act["baseline"] and "实测" not in back_act["baseline"] and
              any("实测基线" in o for o in back_act["options"]) and back_act["rows"] and back_act["rows"][0] == ["totalDeparted", 29907],
              "对比页切回实测后重建同类基线", results, back_act)
        page.locator('#resultSourceSwitch [data-result-source="projection"]').click()
        page.wait_for_timeout(950)
        back_proj = page.evaluate(
            """() => ({
                kind: (document.querySelector('.cmp-kind-tag') || {}).innerText || '',
                baseline: OR.S.compare && OR.S.compare.baseline && OR.S.compare.baseline.name,
                rows: (OR.S.compare && OR.S.compare.rows || []).map(r => [r.key, r.current, r.baseline]),
                curMetric: OR.ResultSource.metrics().totalDeparted,
                actual: OR.S.stats.totalDeparted
            })"""
        )
        check("投影" in back_proj["kind"] and "实测" not in (back_proj["baseline"] or "") and back_proj["rows"] and
              back_proj["rows"][0][0] == "totalDeparted" and back_proj["rows"][0][1] == back_proj["curMetric"] and
              back_proj["rows"][0][2] == back_proj["actual"] and back_proj["curMetric"] != back_proj["actual"],
              "对比页切回投影后重建同类基线", results, back_proj)

        # ---- 投影总览显示列车动作变更
        page.evaluate("OR.TrainActions.add({type:'stop', service:2012, at:1500})")
        page.wait_for_timeout(450)
        page.evaluate("OR.go('observe','overview')")
        page.wait_for_timeout(1100)
        proj_change = page.evaluate(
            """() => ({
                rows: [...document.querySelectorAll('.proj-change-row')].map(e => e.innerText.replace(/\\s+/g, ' ').trim()),
                body: document.body.innerText
            })"""
        )
        check(any("停运" in r for r in proj_change["rows"]), "投影总览同步列车动作变更", results, proj_change["rows"][:4])
        check(not any(t in proj_change["body"] for t in OLD_TERMS), "投影总览无旧推断文案", results)
        check(len(errors) == 0, "来源/对比/诊断交互无脚本错误", results, "; ".join(errors[:3]))
        ctx.close()

        # ==================================================================
        # C4 · 站台设施：示意几何与真实设施来源、hover/click、检视器、聚焦图例
        # ==================================================================
        ctx = browser.new_context(viewport={"width": 1366, "height": 768})
        page = ctx.new_page()
        errors = attach_errors(page)
        goto(page, "/#/explain/platform", 1400)
        page.evaluate("OR.Time.seek(4200, {pause: true, sync: false})")
        page.wait_for_timeout(650)

        def facility_screen(box, dims, cm_x, cm_y):
            L = dims["L"]
            Wd = dims["Wd"]
            W = box["width"]
            H = box["height"]
            scale = min((W - 18) / L, (H - 24) / Wd)
            ox = (W - L * scale) / 2
            oy = (H - Wd * scale) / 2 + 2
            return box["x"] + ox + cm_x * scale, box["y"] + oy + cm_y * scale

        syn = page.evaluate(
            """() => {
                const tr = OR.S.traces[OR.S.traceStation];
                return {
                    src: (document.querySelector('#platCanvasHost') || {}).getAttribute('data-fac-source'),
                    avoid: (document.querySelector('#platCanvasHost') || {}).getAttribute('data-fac-avoid'),
                    legend: (document.querySelector('#platFacLegend') || {}).innerText || '',
                    real: OR.charts.platformFacilityInfo(tr).real,
                    dims: {L: (tr.map && tr.map.length) || 4500, Wd: (tr.map && tr.map.width) || 1200}
                };
            }"""
        )
        syn_box = page.locator("#platCanvasHost canvas").bounding_box()
        check(syn["src"] == "schematic" and syn["avoid"] == "schematic" and not syn["real"], "无真实设施时站台标为示意几何并启用画布避让", results, syn)
        check("示意几何" in syn["legend"] and "立柱" in syn["legend"] and "扶梯" in syn["legend"] and "楼梯" in syn["legend"],
              "站台图例展示设施类型与示意来源", results, syn["legend"].replace("\n", " "))
        assert_clean_view(page, results, "[站台] 示意几何", errors)
        page.screenshot(path=str(OUT / "v5_platform_schematic_1366.png"))
        sx, sy = facility_screen(syn_box, syn["dims"], 2250, 540)
        page.mouse.move(sx, sy)
        page.wait_for_timeout(360)
        syn_tip = page.evaluate("({text:(document.querySelector('#tip')||{}).innerText||'',cls:(document.querySelector('#tip')||{}).className||''})")
        check("立柱" in syn_tip["text"] and "示意几何" in syn_tip["text"] and "show" in syn_tip["cls"], "示意立柱 hover 命中并标明演示几何", results, syn_tip["text"].replace("\n", " | "))
        page.mouse.click(sx, sy)
        page.wait_for_timeout(480)
        syn_insp = (page.locator("#inspector").inner_text() or "").replace("\n", " | ")
        check("站台设施 · 立柱" in syn_insp and "来源 示意几何" in syn_insp and "演示几何 · 画布层避让" in syn_insp,
              "示意设施检视器说明演示几何与避让", results, syn_insp[:220])
        page.screenshot(path=str(OUT / "v5_facility_schematic_1366.png"))
        page.click("#inspector [data-i-close]")
        page.wait_for_timeout(280)

        page.evaluate(
            """async () => {
                const st = OR.S.traceStation || 5;
                const trace = await OR.loadTrace(st);
                trace.map = trace.map || {};
                trace.map.facilitySource = '现场调研';
                trace.map.facilities = [
                    {id: 'col-03', kind: 'column', x: 2250, y: 540},
                    {id: 'esc-left', kind: 'escalator', x: 160, y: 510, w: 260, h: 180},
                    {id: 'stair-1', kind: 'stairs', x: 3450, y: 540, w: 180, h: 120}
                ];
            }"""
        )
        page.evaluate("OR.go('explain', 'platform')")
        page.wait_for_timeout(1400)
        page.evaluate("OR.Time.seek(4200, {pause: true, sync: false})")
        page.wait_for_timeout(650)
        real = page.evaluate(
            """() => {
                const tr = OR.S.traces[OR.S.traceStation];
                return {
                    src: (document.querySelector('#platCanvasHost') || {}).getAttribute('data-fac-source'),
                    avoid: (document.querySelector('#platCanvasHost') || {}).getAttribute('data-fac-avoid'),
                    legend: (document.querySelector('#platFacLegend') || {}).innerText || '',
                    info: OR.charts.platformFacilityInfo(tr),
                    dims: {L: (tr.map && tr.map.length) || 4500, Wd: (tr.map && tr.map.width) || 1200}
                };
            }"""
        )
        real_box = page.locator("#platCanvasHost canvas").bounding_box()
        check(real["src"] == "backend" and real["avoid"] == "none" and real["info"]["real"] and real["info"]["count"] == 3,
              "真实设施接入后关闭示意避让并标后端来源", results, {"src": real["src"], "avoid": real["avoid"], "count": real["info"]["count"]})
        check("现场调研" in real["legend"] and "3 项" in real["legend"], "真实设施图例展示来源与数量", results, real["legend"].replace("\n", " "))
        rx, ry = facility_screen(real_box, real["dims"], 2250, 540)
        page.mouse.move(rx, ry)
        page.wait_for_timeout(360)
        real_tip = page.evaluate("({text:(document.querySelector('#tip')||{}).innerText||'',cls:(document.querySelector('#tip')||{}).className||''})")
        check("立柱" in real_tip["text"] and "现场调研" in real_tip["text"], "真实设施 hover 标明来源", results, real_tip["text"].replace("\n", " | "))
        page.mouse.click(rx, ry)
        page.wait_for_timeout(500)
        real_insp = (page.locator("#inspector").inner_text() or "").replace("\n", " | ")
        check("col-03" in real_insp and "现场调研" in real_insp and "站台障碍物 · 乘客轨迹按设施绕行" in real_insp,
              "真实设施检视器展示坐标、标识与模型作用", results, real_insp[:220])
        page.screenshot(path=str(OUT / "v5_platform_real_1366.png"))
        page.click("#inspector [data-i-close]")
        page.wait_for_timeout(280)
        ex, ey = facility_screen(real_box, real["dims"], 160, 510)
        page.mouse.move(ex, ey)
        page.wait_for_timeout(360)
        esc_tip = page.evaluate("(document.querySelector('#tip')||{}).innerText||''")
        check("扶梯" in esc_tip and "现场调研" in esc_tip, "扶梯设施可 hover 识别", results, esc_tip.replace("\n", " | "))
        page.mouse.move(700, 200)
        page.wait_for_timeout(200)
        assert_clean_view(page, results, "[站台] 真实现场设施", errors)

        page.click('[data-focus="plat-canvas"]')
        page.wait_for_timeout(1000)
        focus_plat = page.evaluate(
            """() => ({
                open: document.querySelector('#focusMask').classList.contains('open'),
                legend: (document.querySelector('#platFacLegendFocus') || {}).innerText || '',
                body: document.body.innerText
            })"""
        )
        check(focus_plat["open"] and "现场调研" in focus_plat["legend"] and "3 项" in focus_plat["legend"],
              "聚焦站台保留设施来源图例", results, focus_plat["legend"].replace("\n", " "))
        page.screenshot(path=str(OUT / "v5_platform_focus_1366.png"))
        assert_clean_view(page, results, "[站台] 聚焦", errors)
        page.keyboard.press("Escape")
        page.wait_for_timeout(350)
        check(len(errors) == 0, "站台设施交互无脚本错误", results, "; ".join(errors[:3]))
        ctx.close()

        # ==================================================================
        # C5 · 接口契约与关键视图 × 3 视口
        # ==================================================================
        ctx = browser.new_context(viewport={"width": 1366, "height": 768})
        page = ctx.new_page()
        errors = attach_errors(page)
        goto(page, "/#/system/api", 1000)
        api = page.evaluate(
            """() => ({
                rows: document.querySelectorAll('#apiList .api-row').length,
                groups: [...document.querySelectorAll('#apiList .api-g')].map(e => e.innerText),
                demo: [...document.querySelectorAll('#apiList .api-row')].map(e => e.getAttribute('data-api')).filter(p => ['trainActions','turnbacks / routes','facilities','trainMotion'].includes(p)),
                dims: {sh: document.documentElement.scrollHeight, ih: innerHeight, sw: document.documentElement.scrollWidth, iw: innerWidth}
            })"""
        )
        check(api["rows"] == 23 and "扩展契约" in api["groups"], "接口目录含扩展契约条目", results, {"rows": api["rows"], "groups": api["groups"]})
        check(api["dims"]["sh"] <= api["dims"]["ih"] and api["dims"]["sw"] <= api["dims"]["iw"], "接口页 1366 无页面滚动", results, api["dims"])
        check(not banned_hits(page), "接口目录 1366 无防御性文案", results, banned_hits(page))
        check(len(errors) == 0, "接口目录 1366 无脚本错误", results, "; ".join(errors[:2]))
        check(len(api["demo"]) == 4, "列车动作/折返/设施/运行曲线契约均可点击", results, api["demo"])
        ext_checks = [
            ("trainActions", ["trainActions", "referenceService", "newService"]),
            ("turnbacks / routes", ["turnbacks", "routes", "physicalTrainId"]),
            ("facilities", ["facilities", "facilitySource", "escalator"]),
            ("trainMotion", ["trainMotion", "atpLimit", "traction"]),
        ]
        for api_name, tokens in ext_checks:
            page.click(f'#apiList .api-row[data-api="{api_name}"]')
            page.wait_for_timeout(260)
            sample = page.locator("#apiSample").inner_text()
            check(all(t in sample for t in tokens), f"契约示例 {api_name} 可读", results, sample[:160].replace("\n", " | "))
        page.click('#apiList .api-row[data-api="/api/engine/job/start"]')
        page.wait_for_timeout(260)
        job_sample = page.locator("#apiSample").inner_text()
        check("trainActions" in job_sample and "referenceService" in job_sample, "作业接口示例携带列车动作", results, job_sample[:160].replace("\n", " | "))
        page.click('#apiList .api-row[data-api="/api/scenario/params"]')
        page.wait_for_timeout(700)
        params_sample = page.locator("#apiSample").inner_text()
        check('"params"' in params_sample and '"key"' in params_sample, "场景参数接口可查看真实响应", results, params_sample[:120].replace("\n", " | "))
        pdims = page.evaluate("({sh:document.documentElement.scrollHeight,ih:innerHeight,sw:document.documentElement.scrollWidth,iw:innerWidth})")
        check(pdims["sh"] <= pdims["ih"] and pdims["sw"] <= pdims["iw"], "场景参数响应展开后接口页无页面滚动", results, pdims)
        check(len(errors) == 0, "接口示例交互无脚本错误", results, "; ".join(errors[:2]))
        page.screenshot(path=str(OUT / "v5_api_1366.png"))
        ctx.close()

        for width, height in VIEWPORTS:
            ctx = browser.new_context(viewport={"width": width, "height": height})
            page = ctx.new_page()
            errors = attach_errors(page)
            tag = f"{width}×{height}"
            # 场景首屏
            goto(page, "/#/simulate/scenario?source=actual", 900)
            fs = scenario_first_screen(page)
            check(fs["controls"] == ["headwayS", "interruption", "simSeconds", "stageSeconds", "turnback"] and fs["mods"] == 6,
                  f"[{tag}] 场景首屏保持收敛", results, fs["controls"])
            tb = fs["taskbar"]
            check(bool(tb) and tb["right"] <= tb["boardRight"] and tb["sw"] <= tb["cw"] + 2, f"[{tag}] 场景任务栏完整显示", results, tb)
            assert_clean_view(page, results, f"[{tag}] 场景首屏", errors)
            if width != 1366:
                page.screenshot(path=str(OUT / f"v5_scenario_{width}.png"))
            # 场景投影
            errors.clear()
            goto(page, "/#/simulate/scenario?source=projection", 900)
            assert_clean_view(page, results, f"[{tag}] 场景投影", errors)
            # 深链抽屉
            errors.clear()
            goto(page, "/#/simulate/scenario?source=actual&train=2012", 1000)
            dr = page.evaluate(
                """() => {
                    const m = document.querySelector('#taMask');
                    const d = document.querySelector('#taDrawer');
                    const r = d ? d.getBoundingClientRect() : null;
                    return {
                        open: !!(m && m.classList.contains('open')),
                        drawer: r ? {l: Math.round(r.left), r: Math.round(r.right), t: Math.round(r.top), b: Math.round(r.bottom)} : null,
                        vw: innerWidth, vh: innerHeight,
                        dims: {sh: document.documentElement.scrollHeight, ih: innerHeight, sw: document.documentElement.scrollWidth, iw: innerWidth}
                    };
                }"""
            )
            check(dr["open"] and dr["drawer"] and dr["drawer"]["l"] >= 0 and dr["drawer"]["r"] <= dr["vw"] + 1 and
                  dr["drawer"]["t"] >= 0 and dr["drawer"]["b"] <= dr["vh"] + 1, f"[{tag}] 列车抽屉完整落在视口内", results, dr)
            check(dr["dims"]["sh"] <= dr["dims"]["ih"] and dr["dims"]["sw"] <= dr["dims"]["iw"], f"[{tag}] 抽屉打开时无页面滚动", results, dr["dims"])
            assert_clean_view(page, results, f"[{tag}] 列车抽屉", errors)
            if width != 1366:
                page.screenshot(path=str(OUT / f"v5_drawer_{width}.png"))
            errors.clear()
            # 线网运行链
            goto(page, "/#/observe/network?source=actual", 1100)
            net = page.evaluate(
                """() => {
                    const chain = document.querySelector('.net-chain-btn');
                    const tile = document.querySelector('#netTrain');
                    return {
                        chain: chain ? chain.innerText.replace(/\\s+/g, ' ').trim() : '',
                        bottom: chain ? Math.round(chain.getBoundingClientRect().bottom) : 0,
                        tileBottom: tile ? Math.round(tile.getBoundingClientRect().bottom) : 0,
                        body: document.body.innerText
                    };
                }"""
            )
            check("按图定接续推断" in net["chain"] and net["bottom"] <= net["tileBottom"], f"[{tag}] 线网运行链完整落在卡片内", results, net["chain"])
            check(not any(t in net["body"] for t in OLD_TERMS), f"[{tag}] 线网无旧冲突文案", results)
            assert_clean_view(page, results, f"[{tag}] 线网", errors)
            # 站台
            errors.clear()
            goto(page, "/#/explain/platform?source=actual", 1200)
            plat = page.evaluate(
                """() => ({
                    src: (document.querySelector('#platCanvasHost') || {}).getAttribute('data-fac-source'),
                    avoid: (document.querySelector('#platCanvasHost') || {}).getAttribute('data-fac-avoid'),
                    legend: (document.querySelector('#platFacLegend') || {}).innerText || '',
                    dims: {sh: document.documentElement.scrollHeight, ih: innerHeight, sw: document.documentElement.scrollWidth, iw: innerWidth}
                })"""
            )
            check(plat["src"] == "schematic" and plat["avoid"] == "schematic" and "示意几何" in plat["legend"], f"[{tag}] 站台示意来源可见", results, plat)
            assert_clean_view(page, results, f"[{tag}] 站台", errors)
            # 诊断（实测与投影）
            errors.clear()
            goto(page, "/#/simulate/diagnostics?source=actual", 1050)
            dia = page.evaluate("({tags:[...document.querySelectorAll('#diaList .dia-src')].map(e=>e.innerText.trim()), body:document.body.innerText})")
            check("静态校核" in dia["tags"] and "待校核" in dia["tags"], f"[{tag}] 诊断来源标签可见", results, dia["tags"])
            check(not any(t in dia["body"] for t in OLD_TERMS), f"[{tag}] 诊断无旧冲突文案", results)
            assert_clean_view(page, results, f"[{tag}] 诊断实测", errors)
            errors.clear()
            goto(page, "/#/simulate/diagnostics?source=projection", 1050)
            dia_p = page.evaluate("({tags:[...document.querySelectorAll('#diaList .dia-src')].map(e=>e.innerText.trim())})")
            check(bool(dia_p["tags"]) and all(t == "投影估算" for t in dia_p["tags"]), f"[{tag}] 投影诊断标为投影估算", results, dia_p["tags"][:4])
            assert_clean_view(page, results, f"[{tag}] 诊断投影", errors)
            # 接口页
            errors.clear()
            goto(page, "/#/system/api", 950)
            assert_clean_view(page, results, f"[{tag}] 接口目录", errors)
            check(len(errors) == 0, f"[{tag}] 关键视图无脚本错误", results, "; ".join(errors[:2]))
            ctx.close()

        browser.close()

    total = len(results)
    passed = sum(1 for r in results if r["ok"])
    failures = total - passed
    payload = {
        "suite": "orbit_v5_smoke",
        "generatedAt": "2026-12-15",
        "base": BASE,
        "total": total,
        "passed": passed,
        "failed": failures,
        "results": results,
    }
    (OUT / "v5_smoke_result.json").write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\nRESULT {passed}/{total} passed, {failures} failed")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
