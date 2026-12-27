"""Future hall unlocks, moves across builders and missing prerequisites."""
import json
import threading
from contextlib import ExitStack
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT / "clash"), **kwargs)

    def log_message(self, *args):
        pass


def goal(item, target, quantity=1, **options):
    return dict(id=item, builder=False, target=target, quantity=quantity, **options)


ThreadingHTTPServer.request_queue_size = 64
with ThreadingHTTPServer(("127.0.0.1", 0), Handler) as server, sync_playwright() as pw, ExitStack() as stack:
    threading.Thread(target=server.serve_forever, daemon=True).start()
    stack.callback(server.shutdown)
    url = f"http://127.0.0.1:{server.server_port}/#/village"
    browser = pw.chromium.launch(channel="chrome", headless=True)
    page = browser.new_page(viewport={"width": 1100, "height": 840}, timezone_id="America/Los_Angeles")
    page.set_default_timeout(6000)
    errors = []
    page.on("pageerror", lambda e: errors.append(str(e)))
    page.add_init_script("Date.now=()=>Date.parse('2026-12-20T10:00:00-08:00')")
    page.goto(url + "/import")
    raw = {"tag": "#UNLOCK", "timestamp": page.evaluate("Date.now()/1000"), "buildings": [
        {"data": 1000001, "lvl": 17}, {"data": 1000015, "lvl": 1, "cnt": 2},
        {"data": 1000008, "lvl": 17, "timer": 432000}, {"data": 1000007, "lvl": 15},
        {"data": 1000011, "lvl": 17, "cnt": 5}, {"data": 1000068, "lvl": 11}],
        "units": [{"data": 4000000, "lvl": 12}], "heroes": [{"data": 28000000, "lvl": 90}]}
    plan = [goal(1000001, 18, lane=2), goal(1000086, 1, lane=1), goal(1000007, 16, lane=2),
            goal(4000000, 13), goal(1000011, 1, 6, lane=1)]
    page.fill("#vp-json", json.dumps({"format": "clashref-1", "exports": [raw], "plan": plan}))
    page.click('[data-v="paste"]')
    expect(page.locator(".vp-hero")).to_contain_text("Town Hall 17")
    page.goto(url + "/plan/edit")
    page.click('[data-zoom="fit"]')
    hall, tower, lab, troop = [page.locator(f'.vp-block[aria-label^="{name} →"]')
                               for name in ("Town Hall", "Revenge Tower", "Laboratory", "Barbarian")]
    impact = page.locator(".vp-impact")
    remove = page.locator('#vp-inspect [data-v="remove"]')
    page.click("#vp-pick")
    page.click('[data-group-filter="Heroes"]')
    page.click('[data-sub-filter="pets"]')
    expect(page.locator('[data-option="73000017-1"]')).to_contain_text("After TH18")
    page.keyboard.press("Escape")

    # Moving the hall to the busy builder pushes back the unlocks. Review before saving.
    page.locator(".vp-chart").evaluate("el => el.scrollIntoView({block:'center'})")
    a, b = hall.bounding_box(), tower.bounding_box()
    page.mouse.move(a["x"] + 15, a["y"] + a["height"] / 2)
    page.mouse.down()
    expect(page.locator(".vp-drag-chip")).to_be_visible()
    page.mouse.move(b["x"] + 8, b["y"] + b["height"] / 2, steps=6)
    expect(page.locator(".vp-drag-warning")).to_be_visible()
    page.mouse.up()
    expect(impact).to_contain_text("Revenge Tower → 1")
    expect(impact).to_contain_text("instead of")
    page.keyboard.press("Escape")
    expect(page.locator('[data-track="1"] .vp-block').first).to_have_attribute("data-drag", "0")
    hall.click()
    page.select_option("#vp-inspect [data-lane]", "1")
    expect(impact).to_contain_text("Laboratory → 16")
    expect(impact).to_contain_text("Barbarian → 13")
    page.click(".vp-confirm")
    expect(page.locator('[data-track="0"] [data-drag="0"]')).to_be_visible()
    assert tower.bounding_box()["x"] >= hall.bounding_box()["x"] + hall.bounding_box()["width"] - 1

    # A missing Laboratory level keeps the research visible, with a red bar and a repair action.
    lab.click()
    remove.click()
    expect(impact).to_contain_text("Needs Laboratory level 16 first")
    page.click(".vp-confirm")
    expect(page.locator('.vp-conflict[aria-label^="Barbarian →"]')).to_be_visible()
    troop.click()
    page.click('[data-need="1000007-16"]')
    expect(page.locator("#vp-through")).to_have_value("16")
    page.click('[data-v="queue"]')
    page.click(".vp-pick-done")
    expect(page.locator('.vp-conflict[aria-label^="Barbarian →"]')).to_have_count(0)

    # The sixth Wizard Tower needs TH18 even though its level 1 is available much earlier.
    hall.click()
    remove.click()
    expect(impact).to_contain_text("Wizard Tower → 1")
    for width in (320, 402, 1100):
        page.set_viewport_size({"width": width, "height": 840})
        assert page.locator(".vp-dialog").evaluate("el=>el.scrollWidth <= el.clientWidth")
    page.click(".vp-confirm")
    stuck = page.locator(".vp-stuck")
    expect(stuck.locator(".vp-row")).to_have_count(4)
    expect(stuck.locator(".vp-row").filter(has_text="Wizard Tower")).to_contain_text("Needs Town Hall 18")
    expect(page.locator(".vp-resources")).to_have_count(0)  # Nothing with a date to budget for.
    page.reload()
    page.click('a[href="#/village/plan/progress"]')
    page.click(".vp-summary a.vp-warning")
    page.click(".vp-stuck [data-need]")
    page.click('[data-v="queue"]')
    page.click(".vp-pick-done")
    expect(stuck).to_have_count(0)
    expect(tower).to_be_visible()
    expect(troop).to_be_visible()
    assert not errors, errors
    browser.close()
    print("Hall unlocks, drag and assignment warnings, missing Lab and restoring future copies passed")
