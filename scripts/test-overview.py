"""Overview layout, calendar-day timer colors, helper readiness and picker scrolling."""
import re
import json
import os
import threading
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT / "clash"), **kwargs)

    def log_message(self, *args):
        pass


server = ThreadingHTTPServer(("127.0.0.1", 8794), Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
try:
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome", headless=True)
        context = browser.new_context(viewport={"width": 402, "height": 874},
                                      timezone_id="America/Los_Angeles", has_touch=True)
        page = context.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        # Local noon. Date.now can advance independently to exercise midnight and expiry.
        page.add_init_script("window.testNow=Date.parse('2026-12-20T20:00:00Z'); Date.now=()=>window.testNow")
        page.goto("http://127.0.0.1:8794/#/village", wait_until="domcontentloaded")
        page.click('[data-v="demo"]')
        expect(page.locator('.vp-hero')).to_be_visible()
        raw = page.evaluate("VillageModel.demo()")
        raw["tag"] = "#TEST123"
        raw["buildings"] = [{"data": 1000001, "lvl": 17}, {"data": 1000015, "lvl": 1, "cnt": 5},
                            {"data": 1000064, "lvl": 1}, {"data": 1000007, "lvl": 11}, {"data": 1000068, "lvl": 4}] + [
            {"data": 1000008, "lvl": 15, "timer": n} for n in [180000, 144000, 36000, 7200, 600, 30]]
        raw["heroes"] = [{"data": 28000000, "lvl": 61}]
        raw["pets"] = [{"data": 73000003, "lvl": 6, "timer": 500}]
        raw["helpers"] = [{"data": 93000000, "lvl": 6, "helper_cooldown": 100},
                          {"data": 93000001, "lvl": 1, "helper_cooldown": 100},
                          {"data": 93000002, "lvl": 2, "helper_cooldown": 0},
                          {"data": 93000003, "lvl": 1}]
        raw["equipment"] += [{"data": 90000062, "lvl": 1}, {"data": 90000063, "lvl": 27}]
        page.goto("http://127.0.0.1:8794/#/village/import")
        page.fill("#vp-json", json.dumps(raw))
        page.click('[data-v="paste"]')
        builders = page.locator(".vp-builders .vp-timer")
        research = page.locator(".vp-research .vp-timer")
        helpers = page.locator('[data-timers="cooldowns"] .vp-timer')
        long = page.locator(f'.vp-builders [data-timer-end="{raw["timestamp"] + 180000}"]')
        tomorrow = page.locator(f'.vp-builders [data-timer-end="{raw["timestamp"] + 144000}"]')
        today = page.locator(f'.vp-builders [data-timer-end="{raw["timestamp"] + 36000}"]')
        expect(builders).to_have_count(6)
        expect(research).to_have_count(2)
        expect(research.nth(0)).to_contain_text("Laboratory")
        expect(research.nth(1)).to_contain_text("Pet House")
        expect(helpers).to_have_count(4)
        for i, name in enumerate(["Builder's Apprentice", "Lab Assistant", "Alchemist", "Prospector"]):
            expect(helpers.nth(i)).to_contain_text(name)
            expect(helpers.nth(i).locator("img")).to_be_visible()
        expect(page.locator('[data-cooldown].vp-ready')).to_have_count(2)
        expect(long.locator(".vp-soon")).to_have_count(0)
        expect(tomorrow.locator(".vp-soon")).to_have_count(1)
        expect(tomorrow.locator(".vp-today")).to_have_count(0)  # Tomorrow despite <48h.
        expect(today.locator(".vp-today")).to_have_count(1)
        # A nickname replaces the tag, survives a reload and can be taken off again.
        def rename(name):
            page.locator("[data-rename]").first.click()
            page.fill(".vp-dialog input", name)
            page.keyboard.press("Enter")
            expect(page.locator("dialog[open]")).to_have_count(0)
        hero = page.locator(".vp-hero [data-rename]")
        expect(hero).to_have_text("#TEST123")
        rename(" <b>Main</b>  & friends wide W")
        expect(hero).to_have_text("<b>Main</b> & friends wide W")
        page.reload(wait_until="domcontentloaded")
        expect(hero).to_have_text("<b>Main</b> & friends wide W")
        expect(page.locator("#vp-switch option:checked")).to_have_text("<b>Main</b> & friends wide W")
        for width in [320, 390, 402, 440, 768, 1280]:
            page.set_viewport_size({"width": width, "height": 900})
            assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
            boxes = [builders.nth(i).bounding_box() for i in range(6)]
            assert abs(boxes[0]["y"] - boxes[1]["y"]) < 1
            assert boxes[2]["y"] > boxes[0]["y"] and boxes[4]["y"] > boxes[2]["y"]
            assert research.first.bounding_box()["y"] > boxes[-1]["y"]
            assert page.locator(".vp-timers").first.evaluate("el=>[...el.querySelectorAll('*')].every(x=>getComputedStyle(x).textOverflow==='ellipsis'||x.scrollWidth<=x.clientWidth+1)")
        page.set_viewport_size({"width": 402, "height": 874})
        rename("")
        expect(hero).to_have_text("#TEST123")
        page.select_option("#vp-switch", "#DEMO")
        expect(hero).to_have_count(0)
        page.select_option("#vp-switch", "#TEST123")
        before = long.locator("progress").evaluate("el=>el.value")
        page.evaluate("testNow+=110000")
        expect(page.locator('[data-cooldown].vp-ready')).to_have_count(4)
        assert long.locator("progress").evaluate("el=>el.value") > before
        # Midnight changes today's gold to tomorrow's green even though <24h remains.
        page.evaluate("testNow=Date.parse('2026-12-20T07:30:00Z')")  # Dec 19, 11:30 PM.
        expect(today.locator(".vp-today")).to_have_count(0)
        expect(today.locator(".vp-soon")).to_have_count(1)
        page.evaluate("testNow=Date.parse('2026-12-20T08:00:00Z')")
        expect(today.locator(".vp-today")).to_have_count(1)
        page.evaluate("testNow=Date.parse('2026-12-20T20:00:00Z')")
        expect(helpers.nth(2).locator(".vp-time-left")).to_have_text("Available")
        expect(today.locator(".vp-time-left")).to_have_text("10h")
        if os.getenv("PLANNER_SCREENSHOTS"):
            page.screenshot(path=str(ROOT.parent / "overview-cards.png"), full_page=True)
        # The overview's link and level bars open the picker, at the right category.
        page.click(".vp-hero [data-add]")
        expect(page.locator('[data-group-filter="All"]')).to_have_attribute("aria-pressed", "true")
        page.keyboard.press("Escape")
        page.click('.vp-tabs a[href="#/village/overview"]')
        page.locator(".vp-meter", has_text="Equipment").click()
        expect(page.locator('[data-sub-filter="equip"]')).to_have_attribute("aria-pressed", "true")
        for query in ["Shield Brooch", "Prospector"]:
            page.fill("#vp-find", query)
            expect(page.locator(".vp-options")).to_contain_text(query)
            expect(page.locator(".vp-options")).not_to_contain_text("Item #")
        page.fill("#vp-find", "axe")
        page.click('[data-option="90000063-27"]')
        page.select_option("#vp-through", "30")
        page.click('[data-v="queue"]')
        page.click('.vp-pick-done')
        expect(page.locator(".vp-gear")).to_contain_text("27 → 30")
        # Plenty of results at multiple viewport sizes must not shrink the categories.
        for width, height in [(320, 568), (402, 874), (402, 460), (1280, 900)]:
            page.set_viewport_size({"width": width, "height": height})
            page.click("#vp-pick")
            strip = page.locator(".vp-groups").first
            rect = strip.bounding_box()
            buttons = strip.locator("button")
            for i in range(buttons.count()):
                b = buttons.nth(i).bounding_box()
                assert b["height"] >= 30 and b["y"] >= rect["y"]
                assert b["y"] + b["height"] <= rect["y"] + rect["height"] + 1
            before = strip.bounding_box()
            assert page.locator(".vp-options").evaluate("el=>el.scrollHeight>el.clientHeight")
            page.locator(".vp-options").evaluate("el=>el.scrollTop=el.scrollHeight")
            assert strip.bounding_box() == before
            page.click('[data-group-filter="Lab"]')
            expect(page.locator('[data-group-filter="Lab"]')).to_have_attribute("aria-pressed", "true")
            expect(page.locator(".vp-options h3").first).to_be_visible()
            page.click(".vp-pick-done")
        page.set_viewport_size({"width": 402, "height": 874})
        page.goto("http://127.0.0.1:8794/#/village")
        summary = page.locator(".vp-equipment-summary")
        expect(summary).to_have_count(1)
        for text in ["27 → 30", "11,400", "760", "135"]:
            expect(summary).to_contain_text(text)
        expect(page.locator(".vp-up-next .vp-title em")).to_have_text("1")
        page.evaluate("navigator.serviceWorker.ready.then(()=>true)")
        context.set_offline(True)
        page.reload(wait_until="domcontentloaded")
        expect(page.locator(".vp-equipment-summary")).to_contain_text("27 → 30")
        expect(page.locator('[data-cooldown] img')).to_have_count(4)
        assert page.locator('[data-cooldown] img').evaluate_all("els=>els.every(x=>x.complete&&x.naturalWidth>0)")
        # The card offers the builder's next planned upgrade, and Start switches it over.
        page.goto("http://127.0.0.1:8794/#/village/plan/edit")
        page.click("#vp-pick")
        page.fill("#vp-find", "king")
        page.click('[data-option="28000000-61"]')
        page.click('[data-v="queue"]')
        page.click('.vp-pick-done')
        page.goto("http://127.0.0.1:8794/#/village")
        first = page.locator(".vp-builders .vp-job-card").filter(has_text="Builder 1")
        expect(first.locator(".vp-job-next")).to_contain_text("Barbarian King")
        expect(first.locator(".vp-job-next .vp-game-cost")).to_have_count(1)
        page.evaluate("testNow+=40000")  # The shortest timer ends; the card offers Start without a reload.
        expect(first.locator('[data-v="start"]')).to_have_attribute("aria-label", re.compile(r"^Start Barbarian King, [\d,]+ Dark Elixir$"))
        expect(first.locator('[data-v="start"] .vp-game-cost')).to_have_count(1)  # The price moves onto Start.
        expect(first.locator(".vp-job-next .vp-game-cost")).to_have_count(0)
        second = page.locator(".vp-builders .vp-job-card").filter(has_text="Builder 6")
        expect(second.locator('[data-v="start"]')).to_have_count(0)
        expect(second.locator("[data-plan-next]")).to_have_count(1)
        first.locator('[data-v="start"]').click()
        expect(first.locator(".vp-job-now")).to_contain_text("Barbarian King")
        expect(first).to_have_attribute("data-work-start", str(int(page.evaluate("testNow") // 1000)))  # From the tap.
        expect(builders).to_have_count(6)
        page.reload(wait_until="domcontentloaded")
        expect(first.locator(".vp-job-now")).to_contain_text("Barbarian King")
        page.goto("http://127.0.0.1:8794/#/village/plan/edit")
        page.locator('.vp-live[aria-label^="Barbarian King"]').click()
        page.click('[data-v="undo-start"]')
        page.goto("http://127.0.0.1:8794/#/village")
        page.evaluate("testNow+=40000")  # The shortest timer ends; the card offers Start without a reload.
        expect(first.locator('[data-v="start"]')).to_have_attribute("aria-label", re.compile(r"^Start Barbarian King, [\d,]+ Dark Elixir$"))
        # Settings can count Start from when the builder became free instead.
        page.click("#vp-settings")
        page.select_option("#startSel", "planned")
        page.click("#vp-settings")
        first.locator('[data-v="start"]').click()
        expect(first).to_have_attribute("data-work-start", str(raw["timestamp"] + 30))
        expect(page.get_by_text(re.compile(r"Barbarian King started on Builder 1 at 12:00\sPM"))).to_be_visible()
        page.locator('[data-v="undo-start"]').click()
        expect(first.locator('[data-v="start"]')).to_have_count(1)
        second.locator("[data-plan-next]").click()
        expect(page.locator("dialog[open]")).to_have_count(1)
        # A newer export leaves out whoever finished. They keep a card, with Start if something is planned.
        # It is dated 20 seconds ahead of this device's clock.
        page.evaluate("testNow+=60000")
        later = json.loads(json.dumps(raw))
        later["timestamp"] += 120
        cannons = [{**b, "timer": b["timer"] - 120} for b in later["buildings"] if b.get("timer", 0) > 120]
        later["buildings"] = [b for b in later["buildings"] if "timer" not in b] + cannons + [
            {"data": 1000008, "lvl": 16}]
        later["units"] = [{**u, "lvl": u["lvl"] + 1, "timer": 0} if u.get("timer") else u for u in later["units"]]
        for u in later["units"]:
            if u.get("timer") == 0:
                del u["timer"]
        later["pets"][0]["timer"] -= 120
        page.goto("http://127.0.0.1:8794/#/village/import")
        page.fill("#vp-json", json.dumps(later))
        page.click('[data-v="paste"]')
        expect(page.locator('[data-timers="upgrades"] .vp-title em')).to_have_text("6")  # Running ones only.
        expect(builders).to_have_count(6)
        expect(builders.first).to_contain_text("Builder 1")
        expect(first.locator(".vp-job-now")).to_contain_text("Cannon")
        expect(first.locator(".vp-time-left")).to_have_text("Ready")
        expect(research).to_have_count(2)
        expect(research.nth(0)).to_contain_text("Laboratory")
        expect(research.nth(0).locator(".vp-job-go")).to_have_text("Plan next upgrade")
        first.locator('[data-v="start"]').click()
        expect(first.locator(".vp-job-now")).to_contain_text("Barbarian King")
        expect(first.locator('[data-v="start"]')).to_have_count(0)
        expect(builders).to_have_count(6)
        # The export showed it not running yet, so the planned time can't be earlier than that.
        expect(first).to_have_attribute("data-work-start", str(later["timestamp"]))
        # The next export replaces the guess with the game's timer, on the same builder.
        page.evaluate("testNow+=120000")
        real = json.loads(json.dumps(later))
        real["timestamp"] += 100
        for b in real["buildings"] + real["pets"]:
            if "timer" in b:
                b["timer"] -= 100
        real["heroes"] = [{"data": 28000000, "lvl": 61, "timer": 123456}]
        page.goto("http://127.0.0.1:8794/#/village/import")
        page.fill("#vp-json", json.dumps(real))
        page.click('[data-v="paste"]')
        expect(first.locator(".vp-job-now")).to_contain_text("Barbarian King")
        expect(first).to_have_attribute("data-timer-end", str(real["timestamp"] + 123456))
        # With no earlier export to say what they did last, the card says they are free.
        later["tag"] = "#TEST124"
        page.goto("http://127.0.0.1:8794/#/village/import")
        page.fill("#vp-json", json.dumps(later))
        page.click('[data-v="paste"]')
        expect(page.locator(".vp-hero [data-rename]")).to_have_text("#TEST124")
        expect(builders.filter(has_text="Free")).to_have_count(1)
        expect(research.nth(0).locator(".vp-job-now")).to_have_text("Free")
        # A free builder whose next upgrade needs a level still in progress says what it waits for.
        later["tag"] = "#TEST125"
        later["buildings"] = [b for b in later["buildings"] if b != {"data": 1000008, "lvl": 16}]
        page.goto("http://127.0.0.1:8794/#/village/import")
        page.fill("#vp-json", json.dumps({"format": "clashref-1", "exports": [later], "plan": [
            {"id": 1000008, "builder": False, "target": 17, "quantity": 1, "lane": 6}]}))
        page.click('[data-v="paste"]')
        expect(page.locator(".vp-hero [data-rename]")).to_have_text("#TEST125")
        expect(second.locator(".vp-time-left")).to_have_text("Waiting")
        expect(second.locator(".vp-job-foot")).to_have_text(re.compile(r"^Cannon\s16 at 12:10\sPM$"))
        expect(second.locator(".vp-job-go")).to_have_count(0)
        page.evaluate("testNow+=600000")
        expect(second.locator(".vp-time-left")).to_have_text("Ready")
        expect(second.locator('[data-v="start"]')).to_have_count(1)
        assert not errors, errors
        browser.close()
        print("Overview: six builders in three rows; research below; local-day colors; live progress; individual helpers; grouped equipment; picker scrolling; offline portraits; up next, Start and Undo; idle builders and Lab keep a card passed")
finally:
    server.shutdown()
