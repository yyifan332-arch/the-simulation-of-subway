from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:5010"


def canvas_nonzero(page):
    return page.evaluate("""() => {
      const c = document.querySelector('#stationAnimHost canvas');
      if (!c) return 0;
      const ctx = c.getContext('2d');
      const d = ctx.getImageData(0, 0, c.width, c.height).data;
      let n = 0;
      for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++;
      return n;
    }""")


with sync_playwright() as p:
    b = p.chromium.launch(headless=True)
    page = b.new_page(viewport={"width": 1366, "height": 768})
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.goto(f"{BASE}/#/observe/overview?t=4200&pause=1", wait_until="networkidle")
    page.wait_for_function("() => document.querySelector('#viewContent > *')")
    page.evaluate("window.OR.setConsoleMode('job')")
    page.evaluate("window.OR.setConsoleMode('replay')")
    display = page.eval_on_selector("#jobConsole", "el => getComputedStyle(el).display")
    print("replay_job_display", display)

    page.evaluate("window.OR.StationAnim.open(5)")
    page.wait_for_selector("#stationAnimHost canvas")
    page.wait_for_timeout(400)
    n1 = canvas_nonzero(page)
    page.evaluate("window.OR.StationAnim.open(6)")
    page.wait_for_timeout(400)
    n2 = canvas_nonzero(page)
    print("station_pixels", n1, n2)

    page.evaluate("window.OR.closeFocus()")
    page.evaluate("location.hash = '#/observe/network?t=4200&pause=1'")
    page.wait_for_selector(".basis-btn")
    page.locator(".basis-btn").click()
    page.wait_for_selector(".basis-panel")
    basis_text = page.locator(".basis-panel").inner_text()
    print("basis_drawer", basis_text[:120])
    page.evaluate("window.OR.closeFocus()")
    layout = page.evaluate("""() => {
      const c=document.querySelector('#netString').getBoundingClientRect();
      const items=Array.from(document.querySelectorAll('.net-string-controls > *')).map(el=>{
        const r=el.getBoundingClientRect(); return {y:r.y,h:r.height};
      });
      return {canvasY:c.y, maxBottom:Math.max(...items.map(x=>x.y+x.h))};
    }""")
    point = page.evaluate("""() => {
      const cv=document.querySelector('#netString canvas');
      const r=cv.getBoundingClientRect();
      const n=window.OR.S.n, maxT=window.OR.S.maxT;
      const tr=Object.values(window.OR.S.actualById).find(x=>x.stops&&x.stops.length>2);
      const s=tr.stops[1];
      return {x:r.x+36+((s.arrive||0)/maxT)*(r.width-48), y:r.y+72+(((s.station-1)/(n-1))*(r.height-96))};
    }""")
    sel_before = page.evaluate("() => window.OR.S.selTrain")
    page.mouse.move(point["x"], point["y"])
    page.wait_for_timeout(80)
    train_tip = page.locator("#tip").inner_text()
    page.mouse.click(point["x"], point["y"])
    sel_after = page.evaluate("() => window.OR.S.selTrain")
    manual = page.evaluate("() => !!window.OR.S.selTrainManual")
    print("layout", layout, "tip", train_tip, "selection", sel_before, sel_after)
    peak_class = page.locator('.net-mode [data-net-mode="peak"]').get_attribute("class")
    print("heat_peak_on", peak_class)
    print("hotspot", page.locator(".net-hotspot").inner_text())
    page.locator('[data-net-mode="mean"]').click()
    print("heat_mode_saved", page.evaluate("() => localStorage.getItem('orbit:net-heat-mode')"))
    page.wait_for_selector(".net-dev-zero.show")
    print("zero_bars", page.locator("#netDevBars").count())
    print("pageerrors", errors)
    assert display == "none", "replay mode still shows job console"
    assert n1 > 1000 and n2 > 1000, "station animation canvas blank after switch"
    assert "业务能力" in basis_text and "数据口径" in basis_text, "basis drawer missing business/data basis"
    assert layout["maxBottom"] <= layout["canvasY"] + 72, "toolbar overlaps plot area"
    assert train_tip.startswith("列车 #"), "train hover stolen by heat layer"
    assert sel_after != sel_before or manual, "train click not selecting"
    assert peak_class and "on" in peak_class, "peak heat mode not default"
    assert "最挤" in page.locator(".net-hotspot").inner_text() or "无拥挤" in page.locator(".net-hotspot").inner_text(), "hotspot missing"
    assert page.evaluate("() => localStorage.getItem('orbit:net-heat-mode')") == "mean", "heat mode not persisted"
    assert page.locator("#netDevBars").count() == 0, "zero deviation still renders empty ranking chart"
    assert not errors, "page errors present"
    b.close()
