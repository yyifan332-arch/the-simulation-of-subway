from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:5010"

with sync_playwright() as p:
    b = p.chromium.launch(headless=True)
    page = b.new_page(viewport={"width": 1366, "height": 768})
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(f"{BASE}/#/observe/network?t=4200&pause=1", wait_until="networkidle")
    page.wait_for_selector(".net-string-controls")
    print("network_legend", page.locator(".net-legend").count())
    print("dev_zero", page.locator(".net-dev-zero.show").inner_text() if page.locator(".net-dev-zero.show").count() else "no-zero-panel")

    page.goto(f"{BASE}/#/observe/overview?t=4200&pause=1", wait_until="networkidle")
    page.wait_for_function("() => document.querySelector('#viewContent > *')")
    page.evaluate("window.OR.setConsoleMode('job')")
    page.wait_for_selector("#jobConsole")
    page.evaluate("() => { window.OR.jobPollStop(); window.OR.jobStatus = () => Promise.resolve({ok:true, done:true, returncode:0, progress:{percent:100, estimated:false}, elapsed:2.3}); window.OR.renderJobConsole(); window.OR.jobPollStart('job-stub'); }")
    page.wait_for_timeout(200)
    print("job_done_text", page.locator("#jobStatus").inner_text())
    print("load_enabled", not page.locator('[data-job-load]').is_disabled())

    page.evaluate("window.OR.StationAnim.open(5)")
    page.wait_for_selector("#stationAnimHost canvas")
    page.wait_for_timeout(350)
    print("station_text_has_pool_capacity", "在场 / 安全容量" in page.evaluate("() => document.querySelector('#focusPanel').innerText"))

    page.evaluate("window.OR.about()")
    page.wait_for_timeout(100)
    print("about_4_11", page.evaluate("() => document.querySelector('#focusPanel').innerText.includes('四个工作区 · 十一个视图')"))
    print("pageerrors", errors)
    b.close()
