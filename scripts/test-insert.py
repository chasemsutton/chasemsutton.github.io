"""The + at each end of a selected bar: what the picker offers there and where the upgrades land."""
import json
import re
import threading
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
URL = "http://127.0.0.1:8801/"
CANNON, TOWER, WALL, QUEEN = 1000008, 1000009, 1000010, 28000001
DRAGON, BARBARIAN, GIANT, LASSI, YAK, PUPPET = 4000008, 4000000, 4000003, 73000000, 73000001, 90000000


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT / "clash"), **kwargs)

    def log_message(self, *args):
        pass


ThreadingHTTPServer.request_queue_size = 64
server = ThreadingHTTPServer(("127.0.0.1", 8801), Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
try:
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome", headless=True)
        context = browser.new_context(viewport={"width": 402, "height": 874}, timezone_id="America/Los_Angeles", has_touch=True)
        page = context.new_page()
        page.set_default_timeout(8000)
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.add_init_script("Date.now=()=>Date.parse('2026-12-20T10:00:00-08:00')")
        page.goto(URL + "#/village/import")
        raw = {"tag": "#INSERT", "timestamp": page.evaluate("Date.now() / 1000"), "buildings": [
            {"data": 1000001, "lvl": 16}, {"data": 1000015, "lvl": 1, "cnt": 2}, {"data": 1000007, "lvl": 13},
            {"data": 1000071, "lvl": 9}, {"data": 1000068, "lvl": 8}, {"data": WALL, "lvl": 14, "cnt": 100},
            {"data": CANNON, "lvl": 17, "timer": 86400}, {"data": CANNON, "lvl": 17, "cnt": 3}, {"data": TOWER, "lvl": 16, "cnt": 4}],
            "heroes": [{"data": QUEEN, "lvl": 78}], "equipment": [{"data": PUPPET, "lvl": 5}],
            "units": [{"data": DRAGON, "lvl": 6}, {"data": BARBARIAN, "lvl": 8}, {"data": GIANT, "lvl": 8}],
            "pets": [{"data": LASSI, "lvl": 5}, {"data": YAK, "lvl": 5}]}
        page.fill("#vp-json", json.dumps(raw))
        page.click('[data-v="paste"]')
        expect(page.locator(".vp-hero")).to_contain_text("Town Hall 16")
        page.goto(URL + "#/village/plan/edit")

        add, done, foot = page.locator('[data-v="queue"]'), page.locator(".vp-pick-done"), page.locator("#vp-pick-foot")
        message, details = page.locator(".vp-pick-note"), page.locator("#vp-inspect")
        before, after = page.locator("[data-insert=before]"), page.locator("[data-insert=after]")
        cards = lambda: page.eval_on_selector_all(".vp-dialog [data-option]:enabled", "all => all.map(x => +x.dataset.option.split('-')[0])")
        row = lambda name: page.locator("[data-track]").filter(has=page.locator(f'.vp-label b:text-is("{name}")'))
        bar = lambda name, text: row(name).locator(f'.vp-block[aria-label^="{text}"]')

        def order(name):
            return row(name).locator("[data-block]").evaluate_all(
                "all => all.sort((a, b) => a.offsetLeft - b.offsetLeft).map(b => b.getAttribute('aria-label').split(' · ')[0])")

        def queue(option, search, times=1):
            page.click("#vp-pick")
            page.fill("#vp-find", search)
            page.click(f'[data-option="{option}"]')
            for _ in range(times):
                add.click()
            done.click()

        queue(f"{TOWER}-16", "archer tower", 3)
        queue(f"{TOWER}-17", "archer tower", 2)
        queue(f"{DRAGON}-6", "dragon")
        queue(f"{BARBARIAN}-8", "barbarian")
        queue(f"{LASSI}-5", "lassi")
        page.click('[data-zoom="day"]')
        assert order("Builder 1")[0] == "Cannon → 18" and len(order("Builder 2")) == 3, (order("Builder 1"), order("Builder 2"))

        # What is running takes work after it only. A finished upgrade has no buttons, and closing takes them away.
        bar("Builder 1", "Cannon → 18").click()
        expect(before).to_have_count(0)
        expect(after).to_have_count(1)
        page.click("[data-close-card]")
        expect(after).to_have_count(0)

        # Before the first upgrade on a builder: only builder work with a timer, and it goes right there.
        first = order("Builder 2")
        bar("Builder 2", first[0]).first.click()
        assert "Insert an upgrade before Archer Tower 17" in before.get_attribute("aria-label")
        before.click()
        assert set(cards()) >= {CANNON, QUEEN} and not set(cards()) & {WALL, PUPPET, DRAGON, BARBARIAN, GIANT, LASSI, YAK}, cards()
        expect(page.locator("[data-group-filter=Lab]")).to_have_count(0)
        page.fill("#vp-find", "yak")
        expect(page.locator(".vp-options")).to_have_text("Nothing matching can go here.")
        page.fill("#vp-find", "cannon")
        # The running Cannon isn't done by then, so it is shown but can't be chosen.
        expect(page.locator(f'[data-option="{CANNON}-18"]')).to_be_disabled()
        expect(page.locator(f'[data-option="{CANNON}-18"]')).to_contain_text("Ready Dec 21")
        page.click(f'[data-option="{CANNON}-17"]')
        expect(foot).to_contain_text("Builder 2, before Archer Tower 17")
        add.click()
        expect(message).to_contain_text("Cannon level 18 added before Archer Tower 17, starting Dec 20, 10:00 AM")
        # Another one follows it, on the same builder.
        expect(foot).to_contain_text("Builder 2, after Cannon 18")
        page.fill("#vp-find", "archer queen")
        page.click(f'[data-option="{QUEEN}-78"]')
        add.click()
        expect(message).to_contain_text("Archer Queen level 79 added after Cannon 18")
        expect(message).to_contain_text("2 added")
        done.click()
        assert order("Builder 2")[:3] == ["Cannon → 18", "Archer Queen → 79", first[0]], order("Builder 2")
        # The last one added is selected, with room for more on either side.
        expect(bar("Builder 2", "Archer Queen → 79")).to_have_attribute("aria-pressed", "true")
        expect(details).to_contain_text("Archer Queen → 79")
        expect(before).to_have_count(1)

        # After a bar starts with its next level. The place holds when the page is loaded again.
        after.click()
        expect(page.locator("#vp-through")).to_have_value("80")
        page.click('[data-step="1"]')
        add.click()
        expect(message).to_contain_text("Archer Queen levels 80–81 added after Archer Queen 79")
        done.click()
        page.reload()
        expect(bar("Builder 2", "Cannon → 18")).to_be_visible()
        assert order("Builder 2")[:4] == ["Cannon → 18", "Archer Queen → 79", "Archer Queen → 81", first[0]], order("Builder 2")

        # The Laboratory only takes research, and the Pet House only pets. With one group left there is nothing to filter.
        bar("Lab", "Barbarian → 9").click()
        before.click()
        assert set(cards()) == {GIANT, DRAGON}, cards()  # Dragon 7 is done by then, so its next level fits too.
        expect(page.locator("[data-group-filter]:visible")).to_have_count(0)
        page.click("[data-show-unavailable]")
        expect(page.locator(".vp-dialog [data-option]:disabled").filter(has_text="Barbarian")).to_contain_text("Ready")
        page.click(f'[data-option="{GIANT}-8"]')
        add.click()
        done.click()
        assert order("Lab") == ["Dragon → 7", "Giant → 9", "Barbarian → 9"], order("Lab")
        bar("Pets", "L.A.S.S.I → 6").click()
        before.click()
        assert set(cards()) == {YAK}, cards()
        add.click()
        done.click()
        assert order("Pets") == ["Mighty Yak → 6", "L.A.S.S.I → 6"], order("Pets")

        # On a bar longer than the screen both buttons stay in view and point to the end that isn't.
        bar("Lab", "Dragon → 7").click()
        page.locator(".vp-scroll").evaluate("e => e.scrollLeft = 0")
        page.wait_for_function("!document.querySelector('[data-insert=before]').classList.contains('vp-away')")
        def inside(pin):
            box, chart = pin.bounding_box(), page.locator(".vp-scroll").bounding_box()
            return box["x"] >= chart["x"] + 60 and box["x"] + box["width"] <= chart["x"] + chart["width"] + 1
        away = lambda pin: "vp-away" in (pin.get_attribute("class") or "")
        assert inside(before) and inside(after) and not away(before) and away(after)
        page.locator(".vp-scroll").evaluate("e => e.scrollLeft = 200")
        page.wait_for_function("document.querySelector('[data-insert=before]').classList.contains('vp-away')")
        assert inside(before) and inside(after) and away(after)
        # Even the narrowest bars keep them apart.
        for zoom in ["week", "fit"]:
            page.click(f'[data-zoom="{zoom}"]')
            for n in range(page.locator(".vp-block[data-drag]").count()):
                block = page.locator(".vp-block[data-drag]").nth(n)
                # As near the right edge as it can be and still be seen whole.
                block.evaluate("b => { const s = b.closest('.vp-scroll'); s.scrollLeft += b.getBoundingClientRect().right + 2 - s.getBoundingClientRect().right; b.click(); }")
                if after.count():
                    page.wait_for_function("""() => { const [a, b] = [...document.querySelectorAll('[data-insert] i')].map(i => i.getBoundingClientRect()); return b.left - a.right >= -12; }""")
        page.click("[data-close-card]")

        # The usual picker still offers everything and adds to the end.
        page.click("#vp-pick")
        assert {WALL, PUPPET, GIANT, YAK} <= set(cards()), cards()
        done.click()

        # Planning next from a builder's card keeps that builder for everything added.
        raw["timestamp"] += 60
        raw["tag"] = "#NEXT"
        page.goto(URL + "#/village/import")
        page.fill("#vp-json", json.dumps(raw))
        page.click('[data-v="paste"]')
        expect(page.locator(".vp-hero")).to_be_visible()
        page.locator("[data-plan-next]").first.click()
        page.click(f'[data-option="{TOWER}-16"]')
        builder = re.search(r"Builder \d", foot.inner_text())[0]
        add.click()
        expect(message).to_contain_text(f"on {builder}")
        expect(foot).to_contain_text(builder)
        add.click()
        expect(message).to_contain_text(f"on {builder} · 2 added")
        done.click()
        assert order(builder)[-2:] == ["Archer Tower → 17"] * 2, order(builder)
        for width in [320, 402, 1280]:
            page.set_viewport_size({"width": width, "height": 874})
            bar(builder, "Archer Tower → 17").last.click()
            assert page.evaluate("document.documentElement.scrollWidth <= innerWidth"), width
            page.click("[data-close-card]")
        assert not errors, errors
        browser.close()
        print("Insert buttons, what fits in each row, landing between bars, following additions and long or narrow bars passed")
finally:
    server.shutdown()
