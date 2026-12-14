import json
from playwright.sync_api import sync_playwright

with sync_playwright() as p:
    b = p.chromium.launch(headless=True)
    page = b.new_page(viewport={"width": 1366, "height": 768})
    page.goto("http://127.0.0.1:5010/#/simulate/runs?t=4200&pause=1", wait_until="networkidle")
    page.wait_for_timeout(300)
    print(json.dumps(page.evaluate("() => Array.from(document.querySelectorAll('.src')).map(el => ({text:el.innerText,html:el.outerHTML}))"), ensure_ascii=True))
    b.close()
