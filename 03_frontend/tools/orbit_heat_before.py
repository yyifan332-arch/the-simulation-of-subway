from pathlib import Path
from playwright.sync_api import sync_playwright

OUT = Path(__file__).resolve().parents[1] / "docs_shots_orbit_closeout"
OUT.mkdir(parents=True, exist_ok=True)

with sync_playwright() as p:
    b = p.chromium.launch(headless=True)
    page = b.new_page(viewport={"width": 1366, "height": 768}, device_scale_factor=2)
    page.goto("http://127.0.0.1:5010/#/observe/network?t=7200&pause=1", wait_until="networkidle")
    page.wait_for_selector(".net-string-controls")
    page.wait_for_timeout(300)
    page.locator("#netString").screenshot(path=OUT / "network_before_7200.png")
    b.close()
