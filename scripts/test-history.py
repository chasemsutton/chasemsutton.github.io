"""Long histories on two devices. Run against the local Worker, as for test-planner.py. Synthetic data only."""
import json, os, threading, time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
SHOTS = os.getenv("PLANNER_SCREENSHOTS")
URL = "http://localhost:8792/#/village"
API = "http://127.0.0.1:8793"
DAY = 86400
SimpleHTTPRequestHandler.log_message = lambda *args: None
ThreadingHTTPServer.request_queue_size = 64
server = ThreadingHTTPServer(("127.0.0.1", 8792), partial(SimpleHTTPRequestHandler, directory=str(ROOT / "clash")))
threading.Thread(target=server.serve_forever, daemon=True).start()
now = int(time.time())


def age_at(stamp):
    return (now - stamp) / DAY + 6


def village(stamp):
    """The Archer Queen gains a level every ten days, last four days ago, so a date tells her level."""
    age = age_at(stamp)
    left = age % 10 * DAY
    return {"tag": "#L0NG", "timestamp": stamp,
            "buildings": [{"data": 1000001, "lvl": 17}, {"data": 1000008, "lvl": 18, "cnt": 7}, {"data": 1000015, "lvl": 1, "cnt": 5},
                          {"data": 1000071, "lvl": 11}],
            "heroes": [{"data": 28000001, "lvl": 90 - int(age // 10), "timer": int(left)}]}


# An export every second day for about 16 months, up to an hour ago.
exports = [village(now - 3600 - i * 2 * DAY) for i in range(240)]

try:
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome", args=["--host-resolver-rules=MAP localhost 127.0.0.1"])
        expect.set_options(timeout=9000)
        errors = []

        def device(width):
            page = browser.new_context(viewport={"width": width, "height": 860}, service_workers="block", accept_downloads=True).new_page()
            page.set_default_timeout(9000)
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("dialog", lambda d: d.accept())
            page.asked = []
            page.on("request", lambda r: page.asked.append(json.loads(r.post_data)["months"]) if r.url.endswith("/months") and r.method == "POST" else None)
            return page

        def tab(page, name):
            page.goto(URL + ("/" + name if name else ""), wait_until="domcontentloaded")

        def look(page):
            page.evaluate("document.activeElement.blur(); dispatchEvent(new Event('online'))")

        def total(page):
            return page.locator(".vp-saved .vp-title em")

        def snap(page, name):
            if SHOTS:
                page.screenshot(path=str(Path(SHOTS) / (name + ".png")), full_page=True)

        def stored(page):
            """How many exports this device really holds."""
            return page.evaluate("""async () => {
              const wait = r => new Promise(done => r.onsuccess = () => done(r.result)), db = await wait(indexedDB.open("clashref-planner-v1"));
              let n = 0;
              for (const m of await wait(db.transaction("months").objectStore("months").getAll())) if (m.exports) n += VillageHistory.times(await VillageArchive.open(m.exports)).length;
              db.close();
              return n;
            }""")

        def month(page, kind, index):
            box = page.locator(f'.vp-month[data-kind="{kind}"]').nth(index)
            box.evaluate("el => { for (let p = el.parentElement; p; p = p.parentElement) if (p.tagName === 'DETAILS') p.open = true; }")
            return box

        a, b = device(390), device(1280)
        cdp = a.context.new_cdp_session(a)
        cdp.send("WebAuthn.enable")
        cdp.send("WebAuthn.addVirtualAuthenticator", {"options": {"protocol": "ctap2", "transport": "internal", "hasResidentKey": True,
                 "hasUserVerification": True, "isUserVerified": True, "automaticPresenceSimulation": True}})

        # Restored from an old backup, everything is filed by month and only the newest is open.
        tab(a, "import")
        a.fill("#vp-json", json.dumps({"format": "clashref-1", "exports": exports, "plan": []}))
        a.click('[data-v="paste"]')
        expect(a.locator(".vp-hero")).to_be_visible()
        tab(a, "history")
        expect(total(a)).to_have_text("240")
        months = a.locator('.vp-month[data-kind="exports"]')
        count = months.count()
        assert 16 <= count <= 17, count
        expect(a.locator(".vp-day-exports").first).to_contain_text("Latest")
        assert a.locator('.vp-month[data-kind="exports"][open]').count() == 1
        expect(a.locator(".vp-finished > .vp-row").first).to_contain_text("Archer Queen → 90")
        expect(a.locator("#vp-changes")).to_contain_text("No level or quantity changes")
        for choice, level in [("30", 87), ("365", 53), ("first", 90 - int(age_at(exports[-1]["timestamp"]) // 10))]:
            a.select_option("#vp-compare", choice)
            expect(a.locator("#vp-changes")).to_contain_text(f"Lv {level} → Lv 90")
        # Exports are listed under the days of the chosen time zone.
        for zone in ["Pacific/Kiritimati", "Pacific/Pago_Pago", ""]:
            tab(a, "settings/plan")
            a.select_option("#zoneSel", zone)
            tab(a, "history")
            day, clock = a.evaluate("""([t, zone]) => [{ weekday: "short", month: "short", day: "numeric" }, { hour: "numeric", minute: "2-digit" }]
              .map(style => new Date(t * 1000).toLocaleString(undefined, { timeZone: zone || undefined, ...style }))""", [exports[0]["timestamp"], zone])
            expect(a.locator(".vp-day-exports b").first).to_have_text(day)
            expect(a.locator(".vp-day-exports span").first).to_have_text(clock + " · Latest")
        old = month(a, "exports", count - 2)
        old.locator("summary").click()
        pick = old.locator("[data-compare]").first
        pick.click()
        expect(pick).to_have_attribute("aria-pressed", "true")
        expect(a.locator("#vp-changes")).to_contain_text("→ Lv 90")
        expect(a.locator("#vp-compare option:checked")).to_contain_text(time.strftime("%Y", time.localtime(int(pick.get_attribute("data-compare")))))
        older = month(a, "finished", 2)
        older.locator("summary").click()
        expect(older.locator(".vp-row").first).to_contain_text("Archer Queen")
        assert a.evaluate("document.documentElement.scrollWidth<=innerWidth")
        snap(a, "history-phone")

        # In the cloud, another device gets the village without its history.
        tab(a, "settings/sync")
        a.click('[data-v="cloud-register"]')
        expect(a.locator(".vp-cloud-villages")).to_contain_text("Saved to cloud")
        tab(b, "")
        b.evaluate("session => localStorage.setItem('cr.cloud', session)", a.evaluate("localStorage.getItem('cr.cloud')"))
        b.reload()
        expect(b.locator(".vp-hero")).to_contain_text("Town Hall 17")
        tab(b, "plan/progress")
        b.wait_for_timeout(500)
        assert b.asked == [] and stored(b) == 0
        tab(b, "history")
        expect(total(b)).to_have_text("240")
        expect(b.locator(".vp-finished > .vp-row").first).to_contain_text("Archer Queen → 90")
        expect(b.locator("#vp-changes")).to_contain_text("No level or quantity changes")
        assert len(b.asked) == 1 and len(b.asked[0]) == 1, b.asked
        # Each older month downloads once, when it's opened.
        old = month(b, "exports", count - 2)
        old.locator("summary").click()
        expect(old.locator("[data-compare]").first).to_be_visible()
        assert len(b.asked) == 2 and len(b.asked[1]) == 1, b.asked
        older = month(b, "finished", 3)
        older.locator("summary").click()
        expect(older.locator(".vp-row").first).to_contain_text("Archer Queen")
        snap(b, "history-wide")
        b.reload()
        expect(b.locator("#vp-changes")).to_contain_text("No level or quantity changes")
        month(b, "exports", count - 2).locator("summary").click()
        expect(month(b, "exports", count - 2).locator("[data-compare]").first).to_be_visible()
        assert len(b.asked) == 3, b.asked

        # Uploads by API and an offline import both land, on both devices.
        tab(a, "settings/sync")
        a.click('[data-v="cloud-token"]')
        key = a.locator("#vp-token").inner_text()
        upload = lambda raw: a.context.request.post(API + "/v1/exports", data=raw, headers={"Authorization": "Bearer " + key})
        tab(b, "import")
        b.context.set_offline(True)
        b.fill("#vp-json", json.dumps({**village(now - 60), "decos": [{"data": 18000001, "cnt": 1}]}))
        b.click('[data-v="paste"]')
        expect(b.locator(".vp-hero")).to_be_visible()
        b.wait_for_timeout(2300)
        changed = {**village(now - 1800), "decos": [{"data": 18000002, "cnt": 1}]}
        assert upload(changed).ok and upload(village(now - 200 * DAY + 5)).ok
        b.context.set_offline(False)
        with b.expect_response(lambda r: r.url.endswith("/sync") and r.ok):
            look(b)
        tab(b, "history")
        expect(total(b)).to_have_text("243")
        look(a)
        tab(a, "history")
        expect(total(a)).to_have_text("243")
        newest = a.locator(".vp-day-exports").first.locator("button, span").first
        expect(newest).to_contain_text("Latest")
        expect(newest).not_to_contain_text("no changes")

        # Looking again without changes only moves the latest export's time.
        assert upload({**village(now - 5), "decos": [{"data": 18000001, "cnt": 1}]}).json()["changed"] is False
        for page in (a, b):
            tab(page, "")
            look(page)
            tab(page, "history")
            expect(page.locator(".vp-day-exports").first.locator("button, span").first).to_contain_text("no changes by")
            expect(total(page)).to_have_text("243")
        snap(a, "history-unchanged")

        # A backup holds all of it, wherever it was.
        assert stored(b) < 100
        tab(b, "import")
        with b.expect_download() as download:
            b.click('[data-v="backup"]')
        backup = json.loads(Path(download.value.path()).read_text(encoding="utf-8"))
        assert sum(1 + len(m["exports"]["earlier"]) for m in backup["months"]) == 243
        log = [e for m in backup["months"] for e in m["log"]]
        assert sorted(e["target"] for e in log) == list(range(91 - int(age_at(exports[-1]["timestamp"]) // 10), 91)), len(log)

        # Turning cloud saves off here first brings everything home.
        c = device(1280)
        tab(c, "")
        c.evaluate("session => localStorage.setItem('cr.cloud', session)", a.evaluate("localStorage.getItem('cr.cloud')"))
        c.reload()
        expect(c.locator(".vp-hero")).to_contain_text("Town Hall 17")
        tab(c, "settings/sync")
        toggle = c.locator(".vp-cloud-villages li", has_text="#L0NG").locator("input")
        c.context.set_offline(True)
        toggle.click()
        expect(c.locator("#vtoast")).to_be_visible()
        expect(toggle).to_be_checked()
        c.context.set_offline(False)
        toggle.click()
        expect(c.locator(".vp-cloud-villages")).to_contain_text("Saved on this device")
        assert stored(c) == 243, stored(c)
        c.context.set_offline(True)
        tab(c, "history")
        expect(total(c)).to_have_text("243")
        c.select_option("#vp-compare", "first")
        expect(c.locator("#vp-changes")).to_contain_text("→ Lv 90")

        # Back in the cloud, and restored on an empty device.
        c.context.set_offline(False)
        tab(c, "settings/sync")
        toggle.click()
        expect(c.locator(".vp-cloud-villages")).to_contain_text("Saved to cloud")
        d = device(390)
        tab(d, "import")
        d.fill("#vp-json", json.dumps(backup))
        d.click('[data-v="paste"]')
        expect(d.locator(".vp-hero")).to_be_visible()
        assert stored(d) == 243
        tab(d, "history")
        expect(total(d)).to_have_text("243")
        assert not errors, errors
        browser.close()
        print("Months, looking back, loading on demand, uploads, offline imports, backups and leaving the cloud passed")
finally:
    server.shutdown()
