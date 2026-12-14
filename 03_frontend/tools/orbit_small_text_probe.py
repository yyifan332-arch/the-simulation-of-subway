import json
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:5010"
ROUTES = {
    "network": "#/observe/network?t=4200&pause=1",
    "demand": "#/explain/demand?t=4200&pause=1",
    "runs": "#/simulate/runs?t=4200&pause=1",
    "diagnostics": "#/simulate/diagnostics?t=4200&pause=1",
    "api": "#/system/api?t=4200&pause=1",
}

with sync_playwright() as p:
    b = p.chromium.launch(headless=True)
    page = b.new_page(viewport={"width": 1366, "height": 768})
    for name, route in ROUTES.items():
        page.goto(f"{BASE}/{route}", wait_until="networkidle")
        page.wait_for_timeout(250)
        rows = page.evaluate("""() => Array.from(document.querySelectorAll('body *')).filter(el => {
          if (el.closest('canvas')) return false;
          const t=(el.innerText||'').trim();
          if(!t||el.children.length||!el.offsetParent)return false;
          return parseFloat(getComputedStyle(el).fontSize)<10;
        }).slice(0,80).map(el=>({tag:el.tagName,cls:el.className,text:(el.innerText||'').trim().slice(0,40),fs:getComputedStyle(el).fontSize}))""")
        print(name, json.dumps(rows, ensure_ascii=True))
    b.close()
