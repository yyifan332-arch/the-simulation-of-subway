from pathlib import Path
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:5010"
OUT = Path(__file__).resolve().parents[1] / "docs_shots_orbit_closeout"
OUT.mkdir(parents=True, exist_ok=True)

with sync_playwright() as p:
    b = p.chromium.launch(headless=True)
    page = b.new_page(viewport={"width": 1366, "height": 768}, device_scale_factor=2)
    page.goto(f"{BASE}/#/observe/overview?t=4200&pause=1", wait_until="networkidle")
    page.wait_for_function("() => document.querySelector('#viewContent > *')")
    page.goto(f"{BASE}/#/observe/network?t=4200&pause=1", wait_until="networkidle")
    page.wait_for_selector(".net-string-controls")
    page.evaluate("localStorage.setItem('orbit:net-heat-mode','peak')")
    page.reload(wait_until="networkidle")
    page.wait_for_selector(".net-string-controls")
    page.wait_for_timeout(300)
    page.locator("#netDev").locator("xpath=ancestor::section[1]").screenshot(
        path=OUT / "network_dev_zero_1366.png"
    )
    page.goto(f"{BASE}/#/observe/network?t=7200&pause=1", wait_until="networkidle")
    page.wait_for_selector(".net-string-controls")
    page.wait_for_timeout(300)
    page.locator("#netString").screenshot(path=OUT / "network_heat_peak_1366.png")
    page.goto(f"{BASE}/#/observe/overview?t=4200&pause=1", wait_until="networkidle")
    page.wait_for_function("() => document.querySelector('#viewContent > *')")
    page.evaluate("window.OR.StationAnim.open(5)")
    page.wait_for_selector("#stationAnimHost canvas")
    page.wait_for_timeout(450)
    page.locator("#focusPanel").screenshot(path=OUT / "station_anim_1366.png")
    page.evaluate("window.OR.StationAnim.open(6)")
    page.wait_for_timeout(450)
    page.locator("#focusPanel").screenshot(path=OUT / "station_switch_1366.png")
    page.evaluate("window.OR.closeFocus()")

    page.evaluate("window.OR.setConsoleMode('job')")
    page.wait_for_selector("#jobConsole")
    stubs = [
        ("job_running_stub_1366.png", {"ok": True, "done": False, "aborted": False, "lineCount": 3, "elapsed": 1.2, "progress": {"percent": 35, "estimated": False}}),
        ("job_done_stub_1366.png", {"ok": True, "done": True, "returncode": 0, "aborted": False, "elapsed": 2.4, "progress": {"percent": 100, "estimated": False}}),
        ("job_aborted_stub_1366.png", {"ok": True, "done": False, "returncode": None, "aborted": True, "elapsed": 2.0, "progress": {"percent": 18, "estimated": False}}),
    ]
    for name, stub in stubs:
        page.evaluate("(stub) => { OR.jobPollStop(); OR.jobStatus = () => Promise.resolve(stub); OR.jobPollStart('stub-job'); }", stub)
        page.wait_for_timeout(150)
        page.locator("#transport").screenshot(path=OUT / name)

    page.set_viewport_size({"width": 843, "height": 929})
    page.goto(f"{BASE}/#/observe/overview?t=4200&pause=1", wait_until="networkidle")
    page.wait_for_function("() => document.querySelector('#viewContent > *')")
    page.evaluate("window.OR.StationAnim.open(5)")
    page.wait_for_selector("#stationAnimHost canvas")
    page.wait_for_timeout(450)
    page.locator("#focusPanel").screenshot(path=OUT / "station_anim_843.png")
    b.close()
