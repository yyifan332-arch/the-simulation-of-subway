from pathlib import Path
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:5010"
OUT = Path(__file__).resolve().parents[1] / "docs_shots_orbit_closeout"
OUT.mkdir(parents=True, exist_ok=True)

with sync_playwright() as p:
    b = p.chromium.launch(headless=True)
    page = b.new_page(viewport={"width": 1366, "height": 768})
    page.goto(f"{BASE}/#/observe/network?t=4200&pause=1", wait_until="networkidle")
    page.wait_for_selector(".net-string-controls")
    page.screenshot(path=OUT / "network_dev_zero_1366.png")

    page.goto(f"{BASE}/#/simulate/scenario?t=4200&pause=1", wait_until="networkidle")
    page.wait_for_selector(".scen-builder")
    page.screenshot(path=OUT / "scenario_builder_1366.png")

    page.goto(f"{BASE}/#/system/algo?t=4200&pause=1", wait_until="networkidle")
    page.wait_for_selector(".algo-shell")
    page.screenshot(path=OUT / "algo_fitness_1366.png")

    page.goto(f"{BASE}/#/observe/overview?t=4200&pause=1", wait_until="networkidle")
    page.wait_for_function("() => document.querySelector('#viewContent > *')")
    page.evaluate("window.OR.setConsoleMode('job')")
    page.wait_for_timeout(100)
    page.screenshot(path=OUT / "job_running_1366.png")

    page.evaluate("window.OR.StationAnim.open(5)")
    page.wait_for_selector("#stationAnimHost canvas")
    page.wait_for_timeout(350)
    page.screenshot(path=OUT / "station_anim_1366.png")

    page.set_viewport_size({"width": 843, "height": 929})
    page.evaluate("window.OR.StationAnim.open(5)")
    page.wait_for_selector("#stationAnimHost canvas")
    page.wait_for_timeout(350)
    page.screenshot(path=OUT / "station_anim_843.png")
    b.close()
