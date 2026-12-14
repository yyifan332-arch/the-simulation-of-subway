from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:5010"

with sync_playwright() as p:
    b = p.chromium.launch(headless=True)
    page = b.new_page(viewport={"width": 1366, "height": 768})
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))

    page.goto(f"{BASE}/#/observe/network?t=4200&pause=1", wait_until="networkidle")
    page.wait_for_function("() => document.querySelector('.net-string-controls')")
    print("network controls", page.locator(".net-string-controls .net-ctl").count())
    print("heat on", "on" in page.locator('[data-net-heat]').get_attribute("class"))
    print("dev on", "on" in page.locator('[data-net-dev]').get_attribute("class"))

    page.evaluate("window.OR.StationAnim.open(5)")
    page.wait_for_selector("#stationAnimHost canvas")
    print("station anim opened", page.locator("#stationAnimHost canvas").count())
    page.evaluate("window.OR.setConsoleMode('job')")
    page.wait_for_selector("#jobConsole")
    print("job console visible", page.locator("#jobConsole").is_visible())
    print("job pause disabled", page.locator('[data-job-pause]').is_disabled())
    page.evaluate("location.hash = '#/simulate/scenario?t=4200&pause=1'")
    page.wait_for_selector(".scen-builder")
    print("scenario builder", page.locator(".scen-builder").count())
    print("scenario sections", page.locator(".scen-nav button").count())
    page.evaluate("location.hash = '#/system/algo?t=4200&pause=1'")
    page.wait_for_selector(".algo-shell")
    print("algo view", page.locator(".algo-shell").count())
    print("algo tabs", page.locator(".algo-tabs button").count())
    page.locator('[data-algo-tab="rl"]').click()
    page.wait_for_selector("#rlSpec")
    page.wait_for_timeout(600)
    print("rl spec text", page.locator("#rlSpec").inner_text()[:120])
    print("pageerrors", errors)
    b.close()
