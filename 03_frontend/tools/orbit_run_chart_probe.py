from pathlib import Path
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:5010"
OUT = Path(__file__).resolve().parents[1] / "docs_shots_orbit_closeout"
OUT.mkdir(parents=True, exist_ok=True)

with sync_playwright() as p:
    b = p.chromium.launch(headless=True)
    page = b.new_page(viewport={"width": 1366, "height": 768})
    page.goto(f"{BASE}/#/observe/network?t=7200&pause=1", wait_until="networkidle")
    page.wait_for_selector(".net-string-controls")
    page.wait_for_timeout(250)
    page.screenshot(path=OUT / "network_layout_1366.png")
    rects = page.evaluate("""() => {
      const c = document.querySelector('#netString').getBoundingClientRect();
      const items = Array.from(document.querySelectorAll('.net-string-controls > *')).map(el => {
        const r = el.getBoundingClientRect();
        return {tag: el.className, x:r.x, y:r.y, w:r.width, h:r.height};
      });
      return {canvas:{x:c.x,y:c.y,w:c.width,h:c.height}, items};
    }""")
    print("layout", rects)
    print("canvas_style", page.evaluate("""() => {
      const c=document.querySelector('#netString canvas');
      const p=document.querySelector('#netString').getBoundingClientRect();
      const t=document.querySelector('.net-toolbar').getBoundingClientRect();
      return {position:getComputedStyle(c).position,top:getComputedStyle(c).top,height:getComputedStyle(c).height,cssTop:c.style.top,cssHeight:c.style.height,offset:document.querySelector('#netString').getAttribute('data-canvas-offset'),parent:{y:p.y,h:p.height},toolbar:{y:t.y,h:t.height}};
    }"""))
    max_bottom = max(item["y"] + item["h"] for item in rects["items"])
    print("controls_bottom", max_bottom, "canvas_top", rects["canvas"]["y"])
    point = page.evaluate("""() => {
      const cv=document.querySelector('#netString canvas');
      const r=cv.getBoundingClientRect();
      const n=window.OR.S.n, maxT=window.OR.S.maxT;
      const tr=Object.values(window.OR.S.actualById).find(x=>x.stops&&x.stops.length>2);
      const s=tr.stops[1], a=tr.stops[0];
      return {x:r.x+36+((s.arrive||0)/maxT)*(r.width-48), y:r.y+72+(((s.station-1)/(n-1))*(r.height-96))};
    }""")
    before = page.evaluate("() => window.OR.S.selTrain")
    page.mouse.move(point["x"], point["y"])
    page.wait_for_timeout(100)
    tip = page.locator("#tip").inner_text()
    page.screenshot(path=OUT / "network_train_hover_1366.png")
    page.mouse.click(point["x"], point["y"])
    after = page.evaluate("() => window.OR.S.selTrain")
    manual = page.evaluate("() => !!window.OR.S.selTrainManual")
    print("hover_tip", tip)
    print("selection", before, after)
    print("manual", manual)
    print("hotspot", page.locator(".net-hotspot").inner_text())
    assert max_bottom <= rects["canvas"]["y"] + 72, "toolbar overlaps plot area"
    assert tip.startswith("列车 #"), "train hover is not prioritized over heat"
    assert after != before or manual, "train click did not select"
    page.set_viewport_size({"width": 843, "height": 929})
    page.goto(f"{BASE}/#/observe/network?t=7200&pause=1", wait_until="networkidle")
    page.wait_for_selector(".net-string-controls")
    overflow = page.evaluate("() => ({sw:document.documentElement.scrollWidth, iw:window.innerWidth})")
    print("overflow_843", overflow)
    assert overflow["sw"] <= overflow["iw"] + 1, "843 overflow in network"
    b.close()
