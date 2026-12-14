import argparse
import json
from pathlib import Path
from playwright.sync_api import sync_playwright

BASE = "http://127.0.0.1:5010"
OUT = Path(__file__).resolve().parents[1] / "docs_shots_orbit_declutter"
OUT.mkdir(parents=True, exist_ok=True)

ROUTES = [
    ("overview", "#/observe/overview?t=4200&pause=1"),
    ("network", "#/observe/network?t=4200&pause=1"),
    ("demand", "#/explain/demand?t=4200&pause=1"),
    ("platform", "#/explain/platform?station=5&t=4200&pause=1"),
    ("scenario", "#/simulate/scenario?t=4200&pause=1"),
    ("runs", "#/simulate/runs?t=4200&pause=1"),
    ("diagnostics", "#/simulate/diagnostics?t=4200&pause=1"),
    ("api", "#/system/api?t=4200&pause=1"),
    ("algo", "#/system/algo?t=4200&pause=1"),
]

MOBILE_ROUTES = [
    ("network", "#/observe/network?t=4200&pause=1"),
    ("platform", "#/explain/platform?station=5&t=4200&pause=1"),
    ("diagnostics", "#/simulate/diagnostics?t=4200&pause=1"),
]


def measure(page):
    return page.evaluate("""() => {
      const leaves = Array.from(document.querySelectorAll('body *')).filter(el => {
        if (el.closest('canvas')) return false;
        const t = (el.innerText || '').trim();
        return t && el.children.length === 0 && el.offsetParent;
      });
      const fonts = leaves.map(el => parseFloat(getComputedStyle(el).fontSize)).filter(Number.isFinite);
      const intro = document.querySelector('.page-intro');
      const main = document.querySelector('#viewContent');
      return {
        fontSizes: fonts,
        below10: fonts.filter(v => v < 10).length,
        below9_5: fonts.filter(v => v < 9.5).length,
        viewBiz: document.querySelectorAll('.view-biz').length,
        viewBasis: document.querySelectorAll('.view-basis').length,
        viewProv: document.querySelectorAll('.view-prov').length,
        tileK: document.querySelectorAll('.tile-k').length,
        src: document.querySelectorAll('.src').length,
        pageIntroHeight: intro ? intro.getBoundingClientRect().height : null,
        viewContentHeight: main ? main.getBoundingClientRect().height : null,
        firstChartHeight: (() => {
          const el = document.querySelector('#viewContent .tile');
          return el ? el.getBoundingClientRect().height : null;
        })()
      };
    }""")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--label", default="before")
    args = ap.parse_args()

    result = {"label": args.label, "routes": {}}
    with sync_playwright() as p:
        browser = p.chromium.launch(headless=True)
        page = browser.new_page(viewport={"width": 1366, "height": 768})
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        for name, route in ROUTES:
            page.goto(f"{BASE}/{route}", wait_until="networkidle")
            page.wait_for_function("() => document.querySelector('#viewContent > *')")
            page.evaluate("() => { if (window.OR.closeFocus) OR.closeFocus(); if (window.OR.closeInspector) OR.closeInspector(); }")
            page.wait_for_timeout(250)
            data = measure(page)
            data["screenshot"] = str(OUT / f"{args.label}_{name}_1366.png")
            page.screenshot(path=data["screenshot"], full_page=False)
            result["routes"][name] = data

        page.set_viewport_size({"width": 843, "height": 929})
        for name, route in MOBILE_ROUTES:
            page.goto(f"{BASE}/{route}", wait_until="networkidle")
            page.wait_for_function("() => document.querySelector('#viewContent > *')")
            page.wait_for_timeout(200)
            data = measure(page)
            data["screenshot"] = str(OUT / f"{args.label}_{name}_843.png")
            page.screenshot(path=data["screenshot"], full_page=False)
            result["routes"][f"{name}_843"] = data
        result["pageerrors"] = errors
        browser.close()

    json_path = OUT / f"{args.label}_metrics.json"
    json_path.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({
        "json": str(json_path),
        "routes": {
            k: {"below10": v["below10"], "tileK": v["tileK"], "src": v["src"],
                "intro": v["pageIntroHeight"], "main": v["viewContentHeight"]}
            for k, v in result["routes"].items()
        },
        "pageerrors": result["pageerrors"],
    }, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
