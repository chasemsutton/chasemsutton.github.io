"""My plan progress: finished history, date slider, goals, timeline past and finished plans. No Worker needed."""
import json
import threading
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
BASE, DAY, NOW = "http://127.0.0.1:8796/", 86400, 1797868800


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT / "clash"), **kwargs)

    def log_message(self, *args):
        pass


def village(at, cannons, king, walls=0):
    unit = lambda id, level, timer: {"data": id, "lvl": level, **({"timer": timer} if timer else {})}
    return {"tag": "#PROG99", "timestamp": at, "buildings": [
        {"data": 1000001, "lvl": 17}, {"data": 1000015, "lvl": 1, "cnt": 5},
        *[unit(1000008, *c) for c in cannons], {"data": 1000010, "lvl": 16, "cnt": 100 - walls},
        *([{"data": 1000010, "lvl": 17, "cnt": walls}] if walls else [])], "heroes": [unit(28000000, *king)]}


def goal(id, target, quantity=1):
    return {"id": id, "builder": False, "target": target, "quantity": quantity}


# The default queue of 5 refuses connections when a page opens many at once.
ThreadingHTTPServer.request_queue_size = 64
server = ThreadingHTTPServer(("127.0.0.1", 8796), Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
try:
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome", headless=True)
        context = browser.new_context(viewport={"width": 390, "height": 844}, timezone_id="America/Los_Angeles",
                                      service_workers="block", accept_downloads=True)
        page = context.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("dialog", lambda d: d.accept())
        page.add_init_script(f"window.testNow={NOW}000; Date.now=()=>window.testNow")

        def load(data):
            page.goto(BASE + "#/village/import", wait_until="domcontentloaded")
            page.fill("#vp-json", json.dumps(data))
            page.click('[data-v="paste"]')
            expect(page.locator(".vp-hero")).to_be_visible()

        def slide(days):
            page.evaluate("""d=>{const el=document.querySelector('#vp-date');el.value=testNow/1000+d*86400;
                el.dispatchEvent(new Event('input',{bubbles:true}))}""", days)

        # A Cannon and 40 walls finished; the King (planned) and one Cannon are still running.
        old = village(NOW - 10 * DAY, [(18, 4 * DAY), (18, 0)], (90, 0))
        new = village(NOW - 60, [(19, 0), (18, 3 * DAY)], (90, 2 * DAY), walls=40)
        plan = [goal(1000008, 19, 1), goal(1000008, 19, 2), goal(28000000, 91), goal(28000000, 92)]
        load({"format": "clashref-1", "exports": [old, new], "plan": plan})
        page.locator('.vp-tabs a[href="#/village/plan"]').click()
        expect(page).to_have_url(BASE + "#/village/plan/progress")
        # Done: Cannon and one wall batch. Running: two. Planned: King 92.
        expect(page.locator("#vp-pct")).to_have_text("40%")
        expect(page.locator("#vp-pct-count")).to_have_text("2 of 5 upgrades · 2 upgrading now")
        cannon = page.locator(".vp-goal").filter(has_text="Cannon")
        king = page.locator(".vp-goal").filter(has_text="Barbarian King")
        expect(cannon.locator(".vp-goal-count")).to_contain_text("1 of 2")
        expect(cannon.locator(".vp-pips .vp-on")).to_have_count(1)
        expect(cannon.locator(".vp-pips .vp-mid")).to_have_count(1)
        expect(page.locator(".vp-goals summary")).to_contain_text("Not in your plan (1)")
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")

        # Forward: running work finishes. Back: it hasn't happened yet.
        slide(4)
        expect(page.locator("#vp-pct")).to_have_text("80%")
        expect(cannon).to_have_class("vp-goal vp-goal-done")
        expect(page.locator(".vp-day-heroes")).to_contain_text("91+1")
        page.evaluate("document.querySelector('#vp-date').value=document.querySelector('#vp-date').max;document.querySelector('#vp-date').dispatchEvent(new Event('input',{bubbles:true}))")
        expect(page.locator("#vp-pct")).to_have_text("100%")
        # The village summary keeps its pictures and its size at every date, and never loses progress.
        moves = page.evaluate("""async()=>{const el=document.querySelector('#vp-date'),day=document.querySelector('#vp-day'),
            kept=[...day.querySelectorAll('.vp-day-heroes img,.vp-day-heroes .vp-art')],heights=new Set(),shares=[];
            for(let v=+el.min;v<=+el.max;v+=+el.step){el.value=v;el.dispatchEvent(new Event('input',{bubbles:true}));
              await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
              heights.add(Math.round(day.getBoundingClientRect().height));shares.push(parseInt(day.querySelectorAll('.vp-day-stats b')[1].textContent))}
            return {kept:kept.length>0&&kept.every(x=>x.isConnected),heights:[...heights],shares}}""")
        assert moves["kept"] and len(moves["heights"]) == 1 and moves["shares"] == sorted(moves["shares"]), moves
        slide(4)
        king_bar = page.locator(".vp-day-busy .vp-bar-content").filter(has_text="Barbarian King")
        expect(king_bar.locator(".vp-art .vp-level")).to_have_text("91")
        expect(king_bar.locator(".vp-level-target")).to_have_text("92")
        expect(page.locator(".vp-day-busy")).to_contain_text("free")
        # Collapsed, the goals move up and still follow the slider. The choice survives a reload.
        gap = lambda: page.evaluate("document.querySelector('.vp-goals').getBoundingClientRect().top-document.querySelector('#vp-date').getBoundingClientRect().top")
        before, toggle = gap(), page.locator("[data-day-toggle]")
        toggle.click()
        expect(toggle).to_have_attribute("aria-expanded", "false")
        expect(page.locator("#vp-day-body")).to_be_hidden()
        assert gap() < before - 150, (before, gap())
        slide(-8)
        expect(cannon.locator(".vp-pips .vp-on")).to_have_count(0)
        expect(toggle).to_contain_text("8 days ago")
        page.reload(wait_until="domcontentloaded")
        expect(page.locator("#vp-date")).to_be_visible()
        expect(page.locator("#vp-day-body")).to_be_hidden()
        slide(4)
        toggle.click()
        expect(page.locator("#vp-day-body")).to_be_visible()
        expect(page.locator(".vp-day-heroes")).to_contain_text("91+1")
        expect(king_bar.locator(".vp-level-target")).to_have_text("92")
        slide(-8)
        expect(page.locator("#vp-pct")).to_have_text("0%")
        expect(page.locator(".vp-day-stats")).to_contain_text("1upgrading")
        page.click("[data-today]")
        expect(page.locator("#vp-pct")).to_have_text("40%")
        page.locator(".vp-road-bar").first.click()
        expect(page.locator("#vp-road-info")).to_contain_text("Finished")

        # The editor opens at the present, and earlier work is a scroll away.
        page.click('a[href="#/village/plan/edit"]')
        size = page.viewport_size
        for width in [320, 360, 402, 1280]:
            page.set_viewport_size({"width": width, "height": 874})
            tops = page.locator('.vp-plan-bar .vp-base, .vp-plan-bar .vp-primary').evaluate_all('els => els.map(e => e.getBoundingClientRect()).map(r => r.top + r.height / 2)')
            assert max(tops) - min(tops) < 3, (width, tops)  # Base, view and Import share one row.
        page.set_viewport_size(size)
        scroll = page.locator(".vp-scroll")
        expect(page.locator(".vp-past")).to_have_count(1)
        assert scroll.evaluate("el=>el.scrollLeft") > 300
        offset = page.evaluate("""()=>{const now=document.querySelector('.vp-axis .vp-now').getBoundingClientRect(),
            live=document.querySelector('.vp-live').getBoundingClientRect();return Math.abs(now.left+now.width/2-live.left)}""")
        assert offset < 2, offset
        # Dragging still lands under the pointer when the chart starts in the past.
        page.click('.vp-zoom [data-zoom="week"]')
        page.locator(".vp-chart").evaluate("el=>el.scrollIntoView({block:'center'})")
        bar, row = page.locator('[data-drag="3"]').bounding_box(), page.locator('[data-track="3"] .vp-label').bounding_box()
        live = page.locator(".vp-live").first.bounding_box()
        page.mouse.move(bar["x"] + bar["width"] / 2, bar["y"] + 20)
        page.mouse.down()
        page.wait_for_timeout(600)
        page.mouse.move(live["x"] + 60, row["y"] + 25, steps=5)
        mark = page.locator(".vp-gantt.vp-before,.vp-gantt.vp-after")
        expect(mark).to_have_count(1)
        # King 92 waits for 91, which has two days left.
        gap = mark.evaluate("el=>(parseFloat(el.style.getPropertyValue('--mark'))-parseFloat(el.querySelector('.vp-nowline').offsetLeft))/parseFloat(getComputedStyle(el).getPropertyValue('--day'))")
        assert abs(gap - 2) < .1, gap
        page.mouse.up()
        expect(page.locator('[data-track="3"] [data-drag]')).to_have_count(1)
        page.locator(".vp-past").evaluate("el=>el.click()")
        expect(page.locator("#vp-inspect")).to_contain_text("From your plan")

        page.locator('.vp-tabs a[href="#/village/history"]').click()
        expect(page.locator(".vp-finished .vp-row")).to_have_count(2)
        expect(page.locator(".vp-finished")).to_contain_text("Wall → 17 ×40")

        # Importing the finished village closes the plan and keeps it.
        page.evaluate(f"testNow+={12 * DAY}000")
        load(village(NOW + 12 * DAY - 60, [(19, 0), (19, 0)], (92, 0), walls=40))
        expect(page.locator("#vtoast")).to_contain_text("Town Hall 17 plan finished: 5 upgrades")
        page.locator('.vp-tabs a[href="#/village/plan"]').click()
        expect(page).to_have_url(BASE + "#/village/plan/edit")  # Where it was left.
        page.click('a[href="#/village/plan/progress"]')
        expect(page.locator(".vp-empty")).to_contain_text("Plan finished")
        chapter = page.locator(".vp-chapters details")
        expect(chapter).to_have_count(1)
        expect(chapter).to_contain_text("5 upgrades")
        chapter.locator("summary").click()
        expect(chapter.locator(".vp-chapter-items")).to_contain_text("Barbarian King")
        chapter.locator("[data-chapter]").click()
        page.fill('dialog input[name="title"]', "Winter push")
        page.click("dialog .vp-primary")
        expect(chapter).to_contain_text("Winter push")

        # Browser storage from before months held every export with its village. It opens unchanged.
        old_copy = page.evaluate("""async () => {
          const open = indexedDB.open("clashref-planner-v1"), wait = r => new Promise(done => r.onsuccess = () => done(r.result));
          const store = (await wait(open)).transaction(["villages", "months"]);
          const [[v], months] = await Promise.all(["villages", "months"].map(name => wait(store.objectStore(name).getAll())));
          const { latest, months: about, ...rest } = v, exports = [];
          for (const m of months) if (m.exports) exports.push(...VillageHistory.unpack(await VillageArchive.open(m.exports)));
          const { running, ...journey } = v.journey;
          return { ...rest, exports: VillageModel.merge(exports), journey: { ...journey, log: months.flatMap(m => m.log) } };
        }""")
        assert len(old_copy["exports"]) == 3 and old_copy["journey"]["log"]
        for packed in [False, True]:
            before = browser.new_context(service_workers="block", timezone_id="America/Los_Angeles").new_page()
            before.on("pageerror", lambda e: errors.append(str(e)))
            before.add_init_script(f"Date.now=()=>{NOW + 12 * DAY}000")
            before.goto(BASE + "history.js")
            before.evaluate("""([v, packed]) => new Promise(done => {
              const open = indexedDB.open("clashref-planner-v1", 1);
              open.onupgradeneeded = () => open.result.createObjectStore("villages", { keyPath: "tag" });
              open.onsuccess = () => {
                if (packed) v.exports = { format: 1, latest: v.exports[0], earlier: v.exports.slice(1).map(({ timestamp, ...set }) => ({ t: timestamp, keys: ["tag", "timestamp", "buildings", "heroes"], set })) };
                const tx = open.result.transaction("villages", "readwrite");
                tx.objectStore("villages").put(v);
                tx.oncomplete = () => { open.result.close(); done(); };
              };
            })""", [old_copy, packed])
            before.goto(BASE + "#/village/plan")
            expect(before.locator(".vp-chapters")).to_contain_text("Winter push")
            before.goto(BASE + "#/village/history")
            expect(before.locator(".vp-saved .vp-title em")).to_have_text("3")
            expect(before.locator(".vp-finished")).to_contain_text("Barbarian King")
            expect(before.locator("#vp-changes")).to_contain_text("Lv 18")
            before.reload()
            expect(before.locator(".vp-saved .vp-title em")).to_have_text("3")
            before.context.close()

        # Backups carry it to another browser.
        page.goto(BASE + "#/village/import")
        page.click("[data-rename]")
        page.fill(".vp-dialog input", "Main village")
        page.click(".vp-dialog .vp-primary")
        expect(page.locator(".vp-box h2", has_text="Main village")).to_be_visible()
        with page.expect_download() as download:
            page.click('[data-v="backup"]')
        backup = json.loads(Path(download.value.path()).read_text(encoding="utf-8"))
        assert backup["format"] == "clashref-3" and any(m["exports"] for m in backup["months"])
        other = browser.new_context(service_workers="block").new_page()
        other.add_init_script(f"Date.now=()=>{NOW + 12 * DAY}000")
        other.goto(BASE + "#/village/import", wait_until="domcontentloaded")
        other.fill("#vp-json", json.dumps(backup))
        other.click('[data-v="paste"]')
        expect(other.locator(".vp-hero")).to_contain_text("Main village")
        other.goto(BASE + "#/village/plan")
        expect(other.locator(".vp-chapters")).to_contain_text("Winter push")

        # The next plan starts from its first upgrade, without the old work.
        page.goto(BASE + "#/village/plan/edit")
        page.click("#vp-pick")
        page.fill("#vp-find", "king")
        page.click('[data-option="28000000-92"]')
        page.click('[data-v="queue"]')
        page.click('.vp-pick-done')
        expect(page.locator(".vp-block[data-drag]")).to_have_count(1)
        expect(page).to_have_url(BASE + "#/village/plan/edit")
        page.click('a[href="#/village/plan/progress"]')
        expect(page.locator("#vp-pct-count")).to_have_text("0 of 1 upgrades")
        assert not errors, errors
        browser.close()
        print("Progress, date slider, goals, timeline past, drag, history, finished plans and backup passed")
finally:
    server.shutdown()
