from pathlib import Path
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:5010"
OUT = Path(__file__).resolve().parents[1] / "docs_shots_orbit_p0p3"
OUT.mkdir(parents=True, exist_ok=True)

ROUTES = [
    ("overview_1366.png", "#/observe/overview?t=1200&pause=1", None),
    ("network_heat_1366.png", "#/observe/network?t=4200&pause=1", None),
    ("scenario_builder_1366.png", "#/simulate/scenario?t=4200&pause=1", None),
    ("console_replay_1366.png", "#/observe/overview?t=1200&pause=1", None),
    ("algo_fitness_1366.png", "#/system/algo?t=4200&pause=1", "fitness"),
    ("algo_rl_1366.png", "#/system/algo?t=4200&pause=1", "rl"),
    ("algo_dataset_1366.png", "#/system/algo?t=4200&pause=1", "dataset"),
]

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    page = browser.new_page(viewport={"width": 1366, "height": 768})
    for name, route, tab in ROUTES:
        page.goto(f"{BASE}/{route}", wait_until="networkidle")
        page.wait_for_function("() => document.querySelector('#viewContent > *')")
        page.evaluate("() => { if(window.OR.closeFocus) window.OR.closeFocus(); if(window.OR.closeInspector) window.OR.closeInspector(); }")
        if tab:
            page.evaluate("window.OR.S.algoTab = '{}'; window.OR.render();".format(tab))
            page.wait_for_timeout(300)
        if name == "console_replay_1366.png":
            page.evaluate("window.OR.setConsoleMode('replay')")
        page.wait_for_timeout(200)
        page.screenshot(path=OUT / name)

    page.evaluate("location.hash = '#/observe/overview?t=4200&pause=1'")
    page.wait_for_function("() => document.querySelector('#viewContent > *')")
    page.evaluate("window.OR.setConsoleMode('job')")
    page.wait_for_timeout(150)
    page.screenshot(path=OUT / "console_job_1366.png")

    page.evaluate("window.OR.StationAnim.open(5)")
    page.wait_for_selector("#stationAnimHost canvas")
    page.screenshot(path=OUT / "station_anim_1366.png")

    browser.close()
