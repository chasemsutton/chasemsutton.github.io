"""Game events: the plan's prices and times, the timeline, the banner and Reference."""
import json
import re
import threading
from functools import partial
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
CANNON = json.loads((ROOT / "clash/data/planner.json").read_text())["1000008"]["levels"]
URL = "http://127.0.0.1:8798/"
EVENT = {"name": "Test Jam", "start": "2027-02-10", "end": "2027-02-12", "costMultiplier": .5, "timeMultiplier": .5,
         "categories": ["defenses"], "banner": "Test Jam (Feb 10–12): 50% off defenses."}


class Handler(SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


ThreadingHTTPServer.request_queue_size = 64
server = ThreadingHTTPServer(("127.0.0.1", 8798), partial(Handler, directory=str(ROOT / "clash")))
threading.Thread(target=server.serve_forever, daemon=True).start()
try:
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome", headless=True)
        errors = []

        def device(now, storage=None):
            context = browser.new_context(viewport={"width": 402, "height": 874}, timezone_id="America/Los_Angeles",
                                          service_workers="block", storage_state=storage)
            context.route("**/events.js*", lambda r: r.fulfill(body="globalThis.GAME_EVENTS=" + json.dumps([EVENT]), content_type="text/javascript"))
            page = context.new_page()
            page.set_default_timeout(9000)
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.add_init_script("""{ const Real = Date, now = Date.parse('%s');
              Date = class extends Real { constructor(...a) { a.length ? super(...a) : super(now); } static now() { return now; } }; }""" % now)
            return page

        def amount(level, share=1):
            return f"{round(CANNON[str(level)]['cost'] * share):,}"

        # One builder is busy until February 11, so the first planned level starts during the event.
        page = device("2027-02-08T12:00:00-08:00")
        page.goto(URL + "#/village/import")
        stamp = page.evaluate("Date.now() / 1000")
        raw = {"tag": "#EVENTS", "timestamp": int(stamp), "buildings": [{"data": 1000001, "lvl": 17}, {"data": 1000015, "lvl": 1},
               {"data": 1000008, "lvl": 15, "timer": 3 * 86400}]}
        page.fill("#vp-json", json.dumps(raw))
        page.click('[data-v="paste"]')
        sale = page.locator(".vp-sale")
        expect(sale).to_contain_text("Feb 10 – Feb 12 · 50% off cost and time")
        expect(sale).to_contain_text("Nothing planned starts during it")
        expect(page.locator("#hj")).to_be_hidden()  # The banner waits for the first day.
        page.goto(URL + "#/village/plan/edit")
        page.click("#vp-pick")
        page.fill("#vp-find", "cannon")
        page.click('[data-option="1000008-16"]')
        page.select_option("#vp-through", "21")
        page.click('[data-v="queue"]')
        page.click(".vp-pick-done")
        blocks = page.locator(".vp-block[data-drag]")
        # The five levels are one bar whose price counts the event for the four that start in it.
        expect(blocks).to_have_count(1)
        blocks.first.dispatch_event("click")
        card = page.locator("#vp-inspect")
        total = sum(int(amount(level, .5 if level < 21 else 1).replace(",", "")) for level in range(17, 22))
        expect(card.locator(".vp-game-cost")).to_have_attribute("aria-label", f"{total:,} Gold")
        expect(card).to_contain_text("Test Jam on 4 of 5")
        page.click('.vp-group [data-v="split"]')
        expect(blocks).to_have_count(5)
        page.click("[data-close-card]")
        during = 0
        starts = page.evaluate("""() => [...document.querySelectorAll('.vp-block[data-drag]')].map(b => b.title.split(' · ')[1])""")
        for i in range(5):
            blocks.nth(i).dispatch_event("click")
            card = page.locator("#vp-inspect")
            level = 17 + i
            expect(card).to_contain_text(f"→ {level}")
            on = bool(re.match(r"Feb 1[12]", starts[i]))
            during += on
            expect(card.locator(".vp-game-cost")).to_have_attribute("aria-label", amount(level, .5 if on else 1) + " Gold")
            expect(card.get_by_text("Test Jam")).to_have_count(int(on))
            blocks.nth(i).dispatch_event("click")
        assert during == 4 and starts[4].startswith("Feb 13, 12:00 AM"), starts  # The last starts just after.
        expect(sale).to_contain_text(f"{during} planned upgrade")
        expect(page.locator(".vp-names .vp-deal")).to_have_text("Test Jam")
        expect(page.locator(".vp-band.vp-deal").first).to_be_attached()
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")

        # While it's on, the banner has nothing to apply and Reference counts it until switched off.
        page = device("2027-02-12T12:00:00-08:00")
        page.goto(URL + "#/village/import")
        page.fill("#vp-json", json.dumps({**raw, "timestamp": int(stamp) + 4 * 86400, "buildings": [
            {"data": 1000001, "lvl": 17}, {"data": 1000015, "lvl": 1}, {"data": 1000008, "lvl": 15}]}))
        page.click('[data-v="paste"]')
        expect(page.locator(".vp-sale")).to_contain_text("On now, through Feb 12")
        expect(page.locator("#hj")).to_contain_text("Test Jam")
        expect(page.locator("#hja")).to_be_hidden()
        page.goto(URL + "#/c/defenses/Cannon")
        expect(page.locator("#vp-detail .vp-own-row:not(.vp-own-head) .vp-game-cost")).to_have_attribute("aria-label", amount(16, .5) + " Gold")
        expect(page.locator(".props .disc").first).to_be_visible()
        page.reload()
        expect(page.locator(".props .disc").first).to_be_visible()
        page.goto(URL + "#/village/settings/ref")
        box = page.locator("#eventToggles input")
        expect(box).to_be_checked()
        box.uncheck()
        page.goto(URL + "#/c/defenses/Cannon")
        expect(page.locator(".props").first).to_be_visible()
        expect(page.locator(".props .disc")).to_have_count(0)
        page.reload()
        expect(page.locator("#vp-detail")).to_be_visible()
        expect(page.locator(".props .disc")).to_have_count(0)
        page.goto(URL + "#/village/settings/ref")
        expect(box).not_to_be_checked()
        box.check()
        page.goto(URL + "#/c/defenses/Cannon")
        expect(page.locator(".props .disc").first).to_be_visible()

        # A visitor still switches it on.
        page = device("2027-02-12T12:00:00-08:00")
        page.add_init_script("localStorage.setItem('cr.th', '17')")
        page.goto(URL + "#/c/defenses/Cannon")
        expect(page.locator(".props").first).to_be_visible()
        expect(page.locator(".props .disc")).to_have_count(0)
        page.click("#hja button")
        expect(page.locator(".props .disc").first).to_be_visible()
        page.click("#hja button")
        expect(page.locator(".props .disc")).to_have_count(0)
        assert not errors, errors
        print("Event prices in the plan, timeline, overview, banner and Reference passed")
finally:
    server.shutdown()
