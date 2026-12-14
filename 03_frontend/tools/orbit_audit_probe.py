from playwright.sync_api import sync_playwright

with sync_playwright() as p:
    b = p.chromium.launch(headless=True)
    page = b.new_page(viewport={"width": 1366, "height": 768})
    page.goto("http://127.0.0.1:5010/#/observe/overview?t=1200&pause=1")
    page.wait_for_function("() => window.OR && window.OR.S && window.OR.S.ready")
    print("speed", page.evaluate("window.OR.S.speed"), page.evaluate("window.OR.S.speedMode"))
    print("onCount", page.locator("#speed button.on").count())
    print("onLabels", page.locator("#speed button.on").all_inner_texts())
    print("srcTags", page.evaluate("() => Array.from(document.querySelectorAll('.src')).map(e => e.textContent.trim())"))
    print("helpCount", page.evaluate("() => document.body.innerText.includes('三个工作区 · 十个透镜')"))
    b.close()
