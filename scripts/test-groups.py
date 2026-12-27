"""Levels added together: the picker keeps their level, and the timeline moves, separates and links them, also to a running upgrade."""
import json
import re
import threading
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
URL = "http://127.0.0.1:8799/"
CANNON, QUEEN = 1000008, 28000001


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT / "clash"), **kwargs)

    def log_message(self, *args):
        pass


ThreadingHTTPServer.request_queue_size = 64
server = ThreadingHTTPServer(("127.0.0.1", 8799), Handler)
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
        raw = {"tag": "#GROUPS", "timestamp": page.evaluate("Date.now() / 1000"), "buildings": [
            {"data": 1000001, "lvl": 16}, {"data": 1000015, "lvl": 1, "cnt": 3}, {"data": 1000007, "lvl": 9},
            {"data": 1000071, "lvl": 9}, {"data": CANNON, "lvl": 17, "cnt": 2}, {"data": CANNON, "lvl": 18},
            {"data": 1000009, "lvl": 19}], "heroes": [{"data": QUEEN, "lvl": 78}], "units": [{"data": 4000008, "lvl": 6}]}
        page.fill("#vp-json", json.dumps(raw))
        page.click('[data-v="paste"]')
        expect(page.locator(".vp-hero")).to_contain_text("Town Hall 16")
        page.goto(URL + "#/village/plan/edit")

        through, add, most = page.locator("#vp-through"), page.locator('[data-v="queue"]'), page.locator("[data-most]")
        foot, bars, details = page.locator("#vp-pick-foot"), page.locator(".vp-block[data-drag]"), page.locator("#vp-inspect")
        cannons = page.locator('.vp-block[data-drag][aria-label^="Cannon"]')
        saved = lambda: page.evaluate("""() => new Promise(done => {
            const open = indexedDB.open('clashref-planner-v1');
            open.onsuccess = () => { const all = open.result.transaction('villages').objectStore('villages').getAll();
                all.onsuccess = () => { open.result.close(); done(all.result.find(v => v.tag === '#GROUPS').plan); }; };
        })""")

        def pick(option, search):
            page.click("#vp-pick")
            page.fill("#vp-find", search)
            page.click(f'[data-option="{option}"]')

        # Max stops at what this hall, Laboratory and Hero Hall allow today, even with more to choose from.
        top = page.evaluate("""([id, hall]) => { const levels = CLASH_LEVELS[id].levels;
            return Math.max(...Object.keys(levels).map(Number).filter(n => levels[n].th <= 16 && (levels[n].hh || 0) <= hall)); }""".replace("CLASH_LEVELS",
            json.dumps({str(QUEEN): json.loads((ROOT / "clash/data/planner.json").read_text(encoding="utf-8"))[str(QUEEN)]})), [str(QUEEN), 9])
        pick(f"{QUEEN}-78", "archer queen")
        most.click()
        expect(through).to_have_value(str(top))
        assert int(page.locator("#vp-through option").last.get_attribute("value")) >= top
        expect(most).to_be_disabled()
        page.click('[data-step="-1"]')
        expect(most).to_be_enabled()
        page.fill("#vp-find", "dragon")
        page.click('[data-option="4000008-6"]')
        expect(most).to_be_disabled()  # Level 7 needs a higher Laboratory.
        expect(most).to_have_attribute("title", "Nothing you can do right now")

        # One level for all copies: the same tap adds each, then the copy one level higher, then nothing.
        page.fill("#vp-find", "cannon")
        page.click(f'[data-option="{CANNON}-17"]')
        page.select_option("#vp-through", "19")
        for n in range(1, 4):
            expect(through).to_have_value("19")
            expect(foot.locator(".vp-art .vp-level")).to_have_text("18" if n == 3 else "17")
            add.click()
            expect(cannons).to_have_count(n)
        expect(add).to_have_count(0)
        expect(foot).to_contain_text("Choose another upgrade")
        assert [(g["target"], bool(g.get("joined"))) for g in saved()] == [(18, False), (19, True)] * 2 + [(19, False)]
        # Another item starts at its own next level.
        page.fill("#vp-find", "archer tower")
        page.click('[data-option="1000009-19"]')
        expect(through).to_have_value("20")
        page.click(".vp-pick-done")

        # A group is one bar with its whole cost, and the levels with their dates below.
        page.click('[data-zoom="day"]')
        group = page.locator('.vp-block[title*="2 levels"]')
        expect(group).to_have_count(2)
        expect(group.first.locator("u")).to_have_count(1)
        group.first.click()
        levels = json.loads((ROOT / "clash/data/planner.json").read_text(encoding="utf-8"))[str(CANNON)]["levels"]
        expect(details.locator(".vp-game-cost")).to_have_attribute("aria-label", f"{levels['18']['cost'] + levels['19']['cost']:,} Gold")
        expect(details.locator(".vp-group-steps .vp-level")).to_have_text(["18", "19"])
        for width in [320, 360, 402, 1280]:
            page.set_viewport_size({"width": width, "height": 874})
            assert page.evaluate("document.documentElement.scrollWidth<=innerWidth"), width
            box, button = details.bounding_box(), details.locator('[data-v="split"]').bounding_box()
            assert button["x"] >= box["x"] and button["x"] + button["width"] <= box["x"] + box["width"] and button["height"] >= 28, width
        page.set_viewport_size({"width": 402, "height": 874})
        # Choosing a builder counts for every level.
        page.select_option("#vp-inspect [data-lane]", "3")
        expect(page.locator('[data-track="2"] .vp-block[title*="2 levels"]')).to_have_count(1)
        assert [g.get("lane") for g in saved()].count(3) == 2

        def drag(bar, target, x):
            page.locator(".vp-chart").evaluate("el => el.scrollIntoView({ block: 'center' })")
            a, b = bar.bounding_box(), target.bounding_box()
            page.mouse.move(a["x"] + 20, a["y"] + a["height"] / 2)
            page.mouse.down()
            expect(page.locator(".vp-drag-chip")).to_be_visible(timeout=1500)
            page.mouse.move(b["x"] + x, b["y"] + b["height"] / 2, steps=8)
            page.wait_for_timeout(120)
            page.mouse.up()
            expect(page.locator(".vp-drag-chip")).to_have_count(0)

        # Dragging takes both levels along.
        page.click('[data-zoom="fit"]')
        row = lambda n: page.locator(f'[data-track="{n}"] .vp-gantt')
        drag(row(2).locator('.vp-block[title*="2 levels"]'), row(0), 2)
        expect(row(2).locator(".vp-block")).to_have_count(0)
        assert sorted(g.get("lane") or 0 for g in saved() if g["target"] == 18) == sorted(g.get("lane") or 0 for g in saved() if g.get("joined"))
        assert 1 in [g.get("lane") for g in saved() if g.get("joined")]

        # Taken apart, the details stay open and offer to link the levels again.
        first = row(0).locator('.vp-block[title*="2 levels"]').first
        first.click()
        details.locator('[data-v="split"]').click()
        expect(group).to_have_count(1)
        expect(cannons).to_have_count(4)
        expect(details.locator('[data-v="link"]')).to_have_text("Link levels 18–19")
        # Moved to another builder, the level can't be linked. Dragged back into the row, it can.
        page.click("[data-close-card]")
        expect(page.locator(".vp-seam")).to_have_count(1)
        higher = row(0).locator('.vp-block[aria-label^="Cannon → 19"]:not([title*="levels"])').first
        drag(higher, row(2), 200)
        expect(page.locator(".vp-seam")).to_have_count(0)
        moved = row(2).locator('.vp-block[aria-label^="Cannon → 19"]')
        expect(moved).to_have_count(1)
        box = row(0).locator('.vp-block[aria-label^="Cannon → 18"]').bounding_box()
        drag(moved, row(0), box["x"] + box["width"] - row(0).bounding_box()["x"] + 4)
        seam = page.locator(".vp-seam")
        expect(seam).to_have_count(1)
        expect(seam).to_have_attribute("aria-label", "Link Cannon levels 18–19")
        page.click('[data-zoom="day"]')  # Room for the button between the bars.
        seam.click()
        expect(group).to_have_count(2)
        expect(seam).to_have_count(0)
        expect(details).to_contain_text("Separate")
        page.reload()
        expect(group).to_have_count(2)

        # Adding the next level on its own can be linked to the group before it. Removing a group takes it whole.
        group.first.click()
        page.click("[data-insert=after]")
        expect(through).to_have_value("20")
        add.click()
        page.click(".vp-pick-done")
        # It goes right after that group, before the other one, and is selected.
        expect(seam).to_have_count(1)
        expect(cannons.nth(1)).to_have_attribute("aria-pressed", "true")
        group.first.click()
        expect(details.locator('[data-v="link"]')).to_have_text("Link levels 18–20")
        details.locator('[data-v="link"]').click()
        expect(page.locator('.vp-block[title*="3 levels"]')).to_have_count(1)
        before = len(saved())
        details.locator('[data-v="remove"]').click()  # No question: nothing else depends on it.
        expect(page.locator('.vp-block[title*="3 levels"]')).to_have_count(0)
        assert len(saved()) == before - 3
        page.click(".vp-all summary")
        expect(page.locator(".vp-all .vp-row").filter(has_text="Cannon")).to_have_count(2)  # A group is one row here too.

        # The levels after a running upgrade can be linked to it, from the seam or from either bar's details.
        raw["timestamp"] += 60
        raw["buildings"] = [b for b in raw["buildings"] if b["data"] not in (CANNON, 1000009)] + [
            {"data": CANNON, "lvl": 17, "timer": 2 * 86400}, {"data": 1000009, "lvl": 18}]
        page.goto(URL + "#/village/import")
        page.fill("#vp-json", json.dumps(raw))
        page.click('[data-v="paste"]')
        expect(page.locator(".vp-hero")).to_be_visible()
        page.goto(URL + "#/village/plan/edit")
        page.wait_for_selector("#vp-pick")
        # After this export only one Cannon can reach 19. Removing that level frees
        # it for the other copy. Its missing level 18 must not be silently deleted.
        for _ in range(2):
            bars.last.click()
            details.locator('[data-v="remove"]').click()
            expect(details.locator('[data-v="remove"]')).to_have_count(0)
        expect(bars).to_have_count(0)
        expect(page.locator(".vp-stuck")).to_contain_text("Cannon → 18")
        page.click('.vp-stuck [data-v="remove"]')
        expect(page.locator(".vp-stuck")).to_have_count(0)
        assert not saved()
        pick(f"{CANNON}-18", "cannon")
        page.select_option("#vp-through", "20")
        add.click()
        page.click(".vp-pick-done")
        page.click('[data-zoom="day"]')
        live, part = page.locator('.vp-live[aria-label^="Cannon"]'), page.locator('.vp-part[aria-label^="Cannon"]')
        plan = lambda: [(g["target"], g.get("source"), bool(g.get("joined"))) for g in saved()]
        expect(live).to_have_count(1)
        assert plan() == [(19, None, False), (20, 1, True)], plan()
        expect(seam).to_have_attribute("aria-label", "Link Cannon levels 18–20")
        live.click()
        details.locator('[data-v="link"]').click()
        expect(part).to_have_count(1)
        expect(part).to_have_attribute("aria-label", re.compile("Cannon → 20 .* 3 levels · 18 in progress"))
        expect(live).to_have_count(0)
        assert plan() == [(19, 1, True), (20, 1, True)], plan()
        # One bar, bright up to the end of the level that is running.
        for zoom in ["day", "week", "fit"]:
            page.click(f'[data-zoom="{zoom}"]')
            bright, seams = part.locator("s").bounding_box(), [u.bounding_box()["x"] for u in part.locator("u").all()]
            assert len(seams) == 2 and abs(bright["x"] + bright["width"] - seams[0]) < 1, (zoom, bright, seams)
            assert abs(bright["x"] - part.bounding_box()["x"]) < 1
            days = (seams[1] - bright["x"]) / bright["width"] * 2
            assert abs(days - 2 - levels["19"]["seconds"] / 86400) < .1, (zoom, days)
        # Each seam names the level done there. It fades while the name or the seam before gets close.
        show = lambda mark: float(mark.evaluate("el => el.style.getPropertyValue('--show')"))
        marks, seen = part.locator("u > .vp-level"), []
        expect(marks).to_have_text(["18", "19"])
        for zoom, x in [("week", 0), ("fit", 0), ("day", 0), ("day", 120), ("day", 240), ("day", 0)]:
            page.click(f'[data-zoom="{zoom}"]')
            page.locator(".vp-scroll").evaluate("(el, x) => el.scrollLeft = x", x)
            page.wait_for_timeout(80)
            name = part.locator(".vp-bar-content").bounding_box()
            prior = -1e9
            for mark, line in zip(marks.all(), part.locator("u").all()):
                box, edge = mark.bounding_box(), line.bounding_box()["x"]
                if not box:  # Too short a bar for more than its picture.
                    assert part.bounding_box()["width"] < 80
                    continue
                assert 3 < edge - box["x"] - box["width"] < 8, (zoom, x, box, edge)
                want = max(0, min(1, (box["x"] - name["x"] - name["width"] + 8) / 28, (box["x"] - prior) / 8))
                seen.append(show(mark))
                assert abs(seen[-1] - want) < .1, (zoom, x, box, name, seen[-1], want)
                prior = edge
        assert seen[-2:] == [1, 1] and 0 in seen, seen
        # Scrolling slowly under the name dims it bit by bit, and back again.
        sweep = lambda xs: [page.locator(".vp-scroll").evaluate("""(el, x) => new Promise(done => { el.scrollLeft = x;
            requestAnimationFrame(() => requestAnimationFrame(() => done(+document.querySelector('.vp-part u>.vp-level').style.getPropertyValue('--show')))); })""", x) for x in xs]
        there = sweep(range(0, 300, 4))
        assert there[0] == 1 and there[-1] == 0 and there == sorted(there, reverse=True), there
        assert len([v for v in there if 0 < v < 1]) >= 5 and max(a - b for a, b in zip(there, there[1:])) < .2, there
        back = sweep(range(296, -1, -4))
        assert back == there[::-1], back
        # What is still to pay leaves out the level that is running.
        expect(details.locator(".vp-game-cost")).to_have_attribute("aria-label", f"{levels['19']['cost'] + levels['20']['cost']:,} Gold")
        expect(details).to_contain_text("for levels 19–20")
        expect(details.locator(".vp-now-step .vp-level")).to_have_text(["18"])
        expect(details.locator("[data-lane]")).to_have_count(0)
        page.reload()
        expect(part).to_have_count(1)

        # Dragging takes only the levels that haven't started. Back in the row, they can be linked again.
        page.click('[data-zoom="fit"]')
        home = part.locator("xpath=ancestor::*[@data-track]").get_attribute("data-track")
        away = "2" if home != "2" else "1"
        drag(part, row(away), 200)
        expect(live).to_have_count(1)
        expect(row(away).locator('.vp-block[title*="2 levels"]')).to_have_count(1)
        expect(seam).to_have_count(0)
        box = live.bounding_box()
        drag(row(away).locator('.vp-block[title*="2 levels"]'), row(home), box["x"] + box["width"] - row(home).bounding_box()["x"] + 4)
        page.click('[data-zoom="day"]')
        seam.click()
        expect(part).to_have_count(1)
        # Taken apart, one tap links the whole string again. Removing it leaves the running level.
        details.locator('[data-v="split"]').click()
        expect(live).to_have_count(1)
        expect(cannons).to_have_count(2)
        expect(details.locator('[data-v="link"]')).to_have_text("Link levels 18–20")
        details.locator('[data-v="link"]').click()
        expect(part).to_have_count(1)
        assert plan() == [(19, 1, True), (20, 1, True)], plan()
        details.locator('[data-v="remove"]').click()
        expect(live).to_have_count(1)
        assert plan() == [], plan()

        # Starting the first level of a group keeps the group in one bar.
        pick("1000009-18", "archer tower")
        page.select_option("#vp-through", "20")
        add.click()
        page.click(".vp-pick-done")
        page.goto(URL + "#/village")
        page.locator('[data-v="start"][aria-label^="Start Archer Tower"]').click()
        expect(page.get_by_text(re.compile("Archer Tower started on Builder"))).to_be_visible()
        page.goto(URL + "#/village/plan/edit")
        tower = page.locator('.vp-part[aria-label^="Archer Tower"]')
        expect(tower).to_have_attribute("aria-label", re.compile("2 levels · 19 in progress"))
        tower.click()
        details.locator('[data-v="undo-start"]').click()
        expect(tower).to_have_count(0)
        expect(page.locator('.vp-block[data-drag][aria-label^="Archer Tower"][title*="2 levels"]')).to_have_count(1)
        assert not errors, errors
        browser.close()
        print("Kept level, Max, grouped bars, dragging, separating and linking passed")
finally:
    server.shutdown()
