from pathlib import Path
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:5010"
OUT = Path(__file__).resolve().parents[1] / "docs_shots_orbit_p0p3"
OUT.mkdir(parents=True, exist_ok=True)

ROUTES = [
    ("overview_1366.png", "#/observe/overview?t=1200&pause=1"),
    ("network_1366.png", "#/observe/network?t=1200&pause=1"),
    ("platform_1366.png", "#/explain/platform?station=5&t=4200&pause=1"),
    ("scenario_1366.png", "#/simulate/scenario?t=4200&pause=1"),
]

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True)
    page = browser.new_page(viewport={"width": 1366, "height": 768})
    for name, route in ROUTES:
        page.goto(f"{BASE}/{route}", wait_until="networkidle")
        page.wait_for_function("() => document.querySelector('#viewContent > *')")
        page.wait_for_timeout(250)
        page.screenshot(path=OUT / name)
    browser.close()
