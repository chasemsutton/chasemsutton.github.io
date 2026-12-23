"""Moving to the new address, codes, several passkeys and recovery. Synthetic data only.
Both real addresses are answered from this folder and the local Worker, so nothing reaches the internet."""
import json, os, re, time
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
SHOTS = os.getenv("PLANNER_SCREENSHOTS")
WORKER = "http://127.0.0.1:8793"
NEW, OLD = "https://clashref-planner-preview.clashref.workers.dev", "https://chasemsutton.github.io"
now = int(time.time())
village = {"tag": "#M0VE", "timestamp": now - 600, "buildings": [{"data": 1000001, "lvl": 17}, {"data": 1000008, "lvl": 18, "cnt": 7}]}

with sync_playwright() as pw:
    browser = pw.chromium.launch(channel="chrome")
    expect.set_options(timeout=9000)
    errors, answer = [], {"accept": True}

    def serve(route):
        """Pages of the new address come from the Worker, as they do live. The old address has files only."""
        request = route.request
        if request.url.startswith(OLD + "/clash/"):
            path = request.url[len(OLD + "/clash/"):].split("?")[0].split("#")[0] or "index.html"
            return route.fulfill(path=ROOT / "clash" / path) if (ROOT / "clash" / path).is_file() else route.fulfill(status=404)
        if not request.url.startswith(NEW + "/"):
            return route.abort()
        route.fulfill(response=route.fetch(url=WORKER + request.url[len(NEW):], max_redirects=0))

    def device(width, passkeys=True):
        context = browser.new_context(viewport={"width": width, "height": 860}, service_workers="block", permissions=["clipboard-read", "clipboard-write"])
        context.route("**/*", serve)
        page = context.new_page()
        page.set_default_timeout(9000)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("dialog", lambda d: d.accept() if answer["accept"] else d.dismiss())
        cdp = context.new_cdp_session(page)
        cdp.send("WebAuthn.enable")
        page.key = lambda: cdp.send("WebAuthn.addVirtualAuthenticator", {"options": {"protocol": "ctap2", "transport": "internal", "hasResidentKey": True,
                                    "hasUserVerification": True, "isUserVerified": True, "automaticPresenceSimulation": True}})["authenticatorId"]
        page.lose = lambda key: cdp.send("WebAuthn.removeVirtualAuthenticator", {"authenticatorId": key})
        page.first = page.key() if passkeys else None
        return page

    def box(page, title):
        return page.locator(".vp-box", has=page.locator("h2", has_text=re.compile(f"^{title}$")))

    def snap(page, name):
        assert page.evaluate("document.documentElement.scrollWidth<=innerWidth"), name
        if SHOTS:
            page.screenshot(path=str(Path(SHOTS) / (name + ".png")), full_page=True)

    def use(page, code):
        page.click('[data-v="cloud-use-code"]')
        page.fill('.vp-dialog [name="code"]', code)
        page.click(".vp-dialog .vp-primary")

    # A visitor with nothing at the old address goes straight to the new one, keeping the page they asked for.
    phone = device(390)
    phone.goto(OLD + "/clash/#/village/import")
    phone.wait_for_url(NEW + "/#/village/import")
    phone.goto(OLD + "/clash/")
    phone.wait_for_url(NEW + "/#/village")
    expect(phone.locator(".vp-login")).to_be_visible()
    snap(phone, "signin")

    # Someone who still has a village there is told about the move instead.
    desk = device(1280)
    desk.goto(OLD + "/clash/")
    desk.wait_for_url(NEW + "/#/village")
    desk.route(OLD + "/clash/blank", lambda r: r.fulfill(body="<p>", content_type="text/html"))
    desk.goto(OLD + "/clash/blank")
    desk.evaluate("localStorage.setItem('cr.current', '#M0VE')")
    desk.goto(OLD + "/clash/#/village/import")
    expect(desk.locator(".vp-cloud-strip")).to_contain_text("Download a backup")
    desk.fill("#vp-json", json.dumps(village))
    desk.click('[data-v="paste"]')
    expect(desk.locator(".vp-hero")).to_contain_text("Town Hall 17")
    desk.goto(OLD + "/clash/#/village/cloud")
    desk.click('[data-v="cloud-register"]')
    expect(box(desk, "Cloud saves")).to_contain_text("Saved to cloud")
    expect(desk.locator(".vp-cloud-strip")).to_contain_text("Your villages and plans come along")

    # A code from there makes a passkey for the same account at the new address.
    desk.click('.vp-cloud-strip [data-v="cloud-code"]')
    code = desk.locator("#vp-code").inner_text()
    assert re.fullmatch(r"[0-9A-Z]{5}-[0-9A-Z]{5}", code), code
    snap(desk, "moving")
    desk.click('[data-v="cloud-copy"]')
    assert desk.evaluate("navigator.clipboard.readText()") == code
    expect(desk.locator("#vp-code")).to_have_text(code)
    use(phone, "WRONG-00000")
    expect(phone.locator(".vp-dialog .vp-warning")).to_contain_text("didn’t work")
    snap(phone, "use-code")
    phone.fill('.vp-dialog [name="code"]', code.lower().replace("-", " "))
    phone.click(".vp-dialog .vp-primary")
    expect(phone.locator(".vp-hero")).to_contain_text("Town Hall 17")
    expect(phone.locator(".vp-dialog")).to_have_count(0)
    phone.goto(NEW + "/#/village/cloud")
    keys = box(phone, "Passkeys").locator("li")
    expect(keys).to_have_count(2)
    expect(keys.first).to_contain_text("Only works at chasemsutton.github.io")
    expect(keys.last).to_contain_text("You signed in with this one")
    expect(keys.last.locator("button")).to_have_count(0)

    # It's the passkey from then on. The code is used up.
    phone.click('[data-v="cloud-logout"]')
    phone.click('[data-v="cloud-login"]')
    expect(keys).to_have_count(2)
    tablet = device(820)
    tablet.goto(NEW)
    use(tablet, code)
    expect(tablet.locator(".vp-dialog .vp-warning")).to_contain_text("didn’t work")
    tablet.keyboard.press("Escape")

    # A device has one passkey for an account.
    phone.click('[data-v="cloud-passkey-add"]')
    expect(phone.locator("#vtoast")).to_contain_text("already has a passkey")
    expect(keys).to_have_count(2)

    # A recovery code replaces a lost passkey, once.
    recovery = box(phone, "Recovery code")
    expect(recovery).to_contain_text("only way back")
    recovery.locator('[data-v="cloud-recovery"]').click()
    saved = phone.locator("#vp-code").inner_text()
    assert len(saved) == 29, saved
    snap(phone, "passkeys-phone")
    phone.reload()
    expect(recovery).to_contain_text("Made ")
    expect(phone.locator("#vp-code")).to_have_count(0)
    use(tablet, saved)
    expect(tablet.locator(".vp-hero")).to_contain_text("Town Hall 17")
    tablet.goto(NEW + "/#/village/cloud")
    expect(box(tablet, "Recovery code")).to_contain_text("only way back")
    others = box(tablet, "Passkeys").locator("li")
    expect(others).to_have_count(3)

    # Still signed in, a device without its passkey can make another.
    tablet.lose(tablet.first)
    tablet.key()
    tablet.click('[data-v="cloud-passkey-add"]')
    expect(others).to_have_count(4)
    expect(others.last).to_contain_text("You signed in with this one")

    # Removing a passkey signs out the devices that used it.
    answer["accept"] = False
    others.nth(1).locator("button").click()
    expect(others).to_have_count(4)
    answer["accept"] = True
    others.nth(1).locator("button").click()
    expect(others).to_have_count(3)
    snap(tablet, "passkeys-tablet")
    phone.reload()
    expect(phone.locator(".vp-login")).to_be_visible()

    # Done with the old address, it always leads to the new one.
    desk.click('[data-v="cloud-moved"]')
    desk.wait_for_url(NEW + "/#/village")
    desk.goto(OLD + "/clash/#/c/heroes")
    desk.wait_for_url(NEW + "/#/c/heroes")
    assert not errors, errors
    browser.close()
    print("Forwarding, moving with a code, several passkeys, recovery and removal passed")
