"""Cloud saves on two devices. Run against the local Worker, as for test-planner.py. Synthetic data only."""
import json, os, threading, time
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
SHOTS = os.getenv("PLANNER_SCREENSHOTS")
URL = "http://localhost:8792/#/village"
SimpleHTTPRequestHandler.log_message = lambda *args: None
ThreadingHTTPServer.request_queue_size = 64
server = ThreadingHTTPServer(("127.0.0.1", 8792), partial(SimpleHTTPRequestHandler, directory=str(ROOT / "clash")))
threading.Thread(target=server.serve_forever, daemon=True).start()
now = int(time.time())


def village(stamp, cannon=18, tag="#SYNCTEST"):
    return {"tag": tag, "timestamp": stamp,
            "buildings": [{"data": 1000001, "lvl": 17}, {"data": 1000008, "lvl": cannon, "cnt": 2},
                          {"data": 1000009, "lvl": 18, "timer": 90000 - (stamp - now)}, {"data": 1000015, "lvl": 1, "cnt": 5},
                          {"data": 1000071, "lvl": 11}],
            "heroes": [{"data": 28000000, "lvl": 90}, {"data": 28000001, "lvl": 90}]}


try:
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome", args=["--host-resolver-rules=MAP localhost 127.0.0.1"])
        expect.set_options(timeout=9000)
        errors, answers = [], {"accept": True}

        def device(width):
            page = browser.new_context(viewport={"width": width, "height": 860}, service_workers="block").new_page()
            page.set_default_timeout(9000)
            page.on("pageerror", lambda e: errors.append(str(e)))
            page.on("dialog", lambda d: d.accept() if answers["accept"] else d.dismiss())
            return page

        def tab(page, name):
            page.goto(URL + ("/" + name if name else ""), wait_until="domcontentloaded")

        def state(page, text):
            expect(page.locator("[data-cloud-state]").first).to_have_text(text)

        def add(page, search):
            page.click("#vp-pick")
            page.fill("#vp-find", search)
            page.locator('[data-v="queue"]').click()
            page.click(".vp-pick-done")

        def look(page):
            page.evaluate("document.activeElement.blur(); dispatchEvent(new Event('online'))")

        def snap(page, name):
            if SHOTS:
                page.screenshot(path=str(Path(SHOTS) / (name + ".png")), full_page=True)

        def bars(page, count):
            expect(page.locator(".vp-block[data-drag]")).to_have_count(count)

        a, b = device(390), device(1280)
        cdp = a.context.new_cdp_session(a)
        cdp.send("WebAuthn.enable")
        cdp.send("WebAuthn.addVirtualAuthenticator", {"options": {"protocol": "ctap2", "transport": "internal", "hasResidentKey": True,
                 "hasUserVerification": True, "isUserVerified": True, "automaticPresenceSimulation": True}})

        # Signed out, a village offers cloud saves once and can stay here.
        tab(a, "import")
        a.fill("#vp-json", json.dumps(village(now - 600)))
        a.click('[data-v="paste"]')
        expect(a.locator(".vp-cloud-strip")).to_contain_text("Only saved in this browser")
        state(a, "Saved on this device")
        snap(a, "sync-strip")
        tab(a, "import")
        a.fill("#vp-json", json.dumps(village(now - 600, tag="#HERE0NLY")))
        a.click('[data-v="paste"]')
        a.click('.vp-cloud-strip [data-v="cloud-local"]')
        expect(a.locator(".vp-cloud-strip")).to_have_count(0)

        # Signing in saves every other village by itself.
        a.select_option("#vp-switch", "#SYNCTEST")
        a.click(".vp-cloud-strip a")
        a.click('[data-v="cloud-register"]')
        rows = a.locator(".vp-cloud-villages li")
        expect(rows).to_have_count(2)
        mine = rows.filter(has_text="#SYNCTEST")
        expect(mine).to_contain_text("Saved to cloud")
        expect(mine.locator("input")).to_be_checked()
        expect(rows.filter(has_text="#HERE0NLY").locator("input")).not_to_be_checked()
        assert a.evaluate("document.documentElement.scrollWidth<=innerWidth")

        # Still signed in after a reload, so settings can change without the passkey.
        cdp.send("WebAuthn.disable")
        a.reload()
        expect(mine).to_contain_text("Saved to cloud")
        a.locator('[data-v="cloud-hook-edit"]').click()
        a.fill('.vp-hook-form [name="url"]', "https://chasemsutton.github.io/clash/")
        a.locator(".vp-hook-form .vp-primary").click()
        expect(a.locator(".vp-hooks li")).to_have_count(1)
        snap(a, "sync-page-phone")

        # Days end by this device's clock until someone chooses a time zone.
        def zone(page, pick=None):
            tab(page, "settings/plan")
            select = page.locator("#zoneSel")
            if pick is not None:
                # Only the request with the choice names `auto`. An ordinary refresh can still be under way.
                with page.expect_response(lambda r: r.url.endswith("/account") and r.ok and '"auto"' in (r.request.post_data or "")) as told:
                    select.select_option(pick)
                answer = told.value.json()
            shown = select.evaluate("el => [el.value, el.selectedOptions[0].text]")
            snap(page, "settings-zone-" + str(page.viewport_size["width"]))
            assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
            tab(page, "settings/sync")
            expect(page.locator(".vp-box", has_text="Upload API")).to_contain_text("Your days end at midnight in " + (shown[0].split("/")[-1] or city))
            return shown if pick is None else (answer["zone"], answer["auto"])
        home = a.evaluate("Intl.DateTimeFormat().resolvedOptions().timeZone")
        city = home.split("/")[-1].replace("_", " ")
        assert zone(a) == ["", f"Automatic ({city})"], zone(a)
        assert zone(a, "Asia/Tokyo") == ("Asia/Tokyo", False)
        a.reload()
        expect(mine).to_contain_text("Saved to cloud")
        assert zone(a) == ["Asia/Tokyo", "Tokyo"]

        # An edit uploads by itself. The other device gets the village and the plan.
        tab(a, "plan/edit")
        with a.expect_response(lambda r: r.url.endswith("/sync") and r.ok) as sent:
            add(a, "king")
        assert len(sent.value.request.post_data) < 3000
        bars(a, 1)
        tab(b, "")
        b.evaluate("session => localStorage.setItem('cr.cloud', session)", a.evaluate("localStorage.getItem('cr.cloud')"))
        b.reload()
        expect(b.locator(".vp-hero")).to_contain_text("Town Hall 17")
        state(b, "Saved to cloud")
        assert zone(b) == ["Asia/Tokyo", "Tokyo"]  # A choice counts on every device.
        tab(b, "settings/sync")
        assert zone(b, "") == (home, True)
        tab(b, "plan/edit")
        bars(b, 1)
        with b.expect_response(lambda r: r.url.endswith("/sync") and r.ok):
            add(b, "queen")
        look(a)
        bars(a, 2)

        # So does a nickname, both ways.
        def rename(page, name):
            tab(page, "")
            page.click(".vp-hero [data-rename]")
            page.fill(".vp-dialog input", name)
            with page.expect_response(lambda r: r.url.endswith("/sync") and r.ok):
                page.click(".vp-dialog .vp-primary")
        rename(a, "Main village")
        tab(b, "")
        look(b)
        expect(b.locator(".vp-hero")).to_contain_text("Main village")
        rename(b, "War base")
        look(a)
        expect(a.locator(".vp-hero")).to_contain_text("War base")
        tab(a, "plan/edit")
        tab(b, "plan/edit")

        # It waits while something is open here.
        with b.expect_response(lambda r: r.url.endswith("/sync") and r.ok):
            add(b, "cannon")
        a.click("#vp-pick")
        look(a)
        a.wait_for_timeout(700)
        expect(a.locator("dialog[open]")).to_have_count(1)
        bars(a, 2)
        a.keyboard.press("Escape")
        look(a)
        bars(a, 3)

        # An upload and an offline edit combine without asking.
        tab(a, "settings/sync")
        a.click('[data-v="cloud-token"]')
        key = a.locator("#vp-token").inner_text()
        b.context.set_offline(True)
        add(b, "cannon")
        bars(b, 4)
        b.wait_for_timeout(2300)
        assert a.context.request.post("http://127.0.0.1:8793/v1/exports", data={**village(now - 60), "decos": [{"data": 18000001, "cnt": 1}]}, headers={"Authorization": "Bearer " + key}).ok
        b.context.set_offline(False)
        with b.expect_response(lambda r: r.url.endswith("/sync") and r.ok):
            look(b)
        expect(b.locator(".vp-cloud-strip")).to_have_count(0)
        bars(b, 4)
        tab(b, "history")
        expect(b.locator(".vp-title", has_text="Saved exports")).to_contain_text("2")

        # Different plans on both sides ask which one to keep.
        tab(a, "plan/edit")
        look(a)
        bars(a, 4)
        tab(b, "plan/edit")
        b.context.set_offline(True)
        add(b, "archer tower")
        bars(b, 5)
        tab_b = b.locator(".vp-cloud-strip")
        with a.expect_response(lambda r: r.url.endswith("/sync") and r.ok):
            add(a, "queen")
        b.wait_for_timeout(2300)
        b.context.set_offline(False)
        look(b)
        expect(tab_b).to_contain_text("changed on two devices")
        snap(b, "sync-conflict")
        tab_b.locator('[data-v="cloud-keep-device"]').click()
        expect(tab_b).to_have_count(0)
        bars(b, 5)
        look(a)
        expect(a.locator(".vp-block", has_text="Archer Tower").or_(a.locator('.vp-block[title*="Archer Tower"]')).first).to_be_attached()

        # A village can leave the cloud. Other devices keep their copy.
        tab(b, "settings/sync")
        expect(b.locator(".vp-cloud-villages")).to_contain_text("War base")
        snap(b, "sync-page-wide")
        toggle = b.locator(".vp-cloud-villages li", has_text="#SYNCTEST").locator("input")
        answers["accept"] = False
        toggle.click()
        expect(toggle).to_be_checked()
        answers["accept"] = True
        toggle.click()
        expect(toggle).not_to_be_checked()
        expect(b.locator(".vp-cloud-villages")).to_contain_text("Saved on this device")
        tab(a, "settings/sync")
        look(a)
        expect(mine.locator("input")).not_to_be_checked()
        expect(a.locator(".vp-box", has_text="Cloud saves").first).to_contain_text("0 of 5 villages")
        mine.locator("input").click()
        expect(mine).to_contain_text("Saved to cloud")

        # Removed from this browser, it stays in the cloud and doesn't come back until asked.
        tab(a, "import")
        a.click('[data-v="delete"]')
        expect(a.locator("#vp-switch")).to_have_value("#HERE0NLY")
        tab(a, "settings/sync")
        expect(mine).to_contain_text("In the cloud, not on this device")
        expect(mine).to_contain_text("War base")
        snap(a, "sync-away")
        a.click('[data-v="cloud-load"]')
        expect(mine).to_contain_text("Saved to cloud")

        # Signing out keeps the villages here and says that saving paused.
        a.click('[data-v="cloud-logout"]')
        expect(a.locator(".vp-login")).to_be_visible()
        tab(a, "")
        a.select_option("#vp-switch", "#SYNCTEST")
        expect(a.locator(".vp-cloud-strip")).to_contain_text("Cloud saves are paused")
        b.reload()
        expect(b.locator(".vp-login")).to_be_visible()  # The copied session was the same one.
        assert not errors, errors
        browser.close()
        print("Automatic saves, staying signed in, two devices, conflicts, local-only and sign-out passed")
finally:
    server.shutdown()
