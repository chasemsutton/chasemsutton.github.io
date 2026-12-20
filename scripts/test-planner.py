"""Run against the local Worker. Uses virtual passkeys and a synthetic player."""
import json,os,threading,sqlite3,time
from http.server import ThreadingHTTPServer,SimpleHTTPRequestHandler
from pathlib import Path
from playwright.sync_api import sync_playwright,expect

ROOT=Path(__file__).resolve().parents[1]
class Handler(SimpleHTTPRequestHandler):
    def __init__(self,*args,**kwargs): super().__init__(*args,directory=str(ROOT/'clash'),**kwargs)
    def log_message(self,*args): pass

server=ThreadingHTTPServer(('127.0.0.1',8792),Handler)
threading.Thread(target=server.serve_forever,daemon=True).start()
try:
 with sync_playwright() as pw:
    browser=pw.chromium.launch(channel="chrome",headless=True)
    context=browser.new_context(viewport={"width":390,"height":844},accept_downloads=True)
    page=context.new_page()
    page.set_default_timeout(5500)
    errors=[]
    page.on("pageerror",lambda e:errors.append(str(e)))
    page.on("dialog",lambda d:d.accept())
    page.on("response",lambda r:print("HTTP",r.status,r.url) if r.status>=400 and "8793" in r.url else None)
    cdp=context.new_cdp_session(page)
    cdp.send("WebAuthn.enable")
    cdp.send("WebAuthn.addVirtualAuthenticator",{"options":{"protocol":"ctap2","transport":"internal","hasResidentKey":True,"hasUserVerification":True,"isUserVerified":True,"automaticPresenceSimulation":True}})
    def click(action): page.locator('[data-v="'+action+'"]').first.click()
    def tab(name):page.locator('a[href="#/village/'+name+'"]:visible').first.click()
    def fits():assert page.evaluate('document.documentElement.scrollWidth<=innerWidth'),page.url
    def snap(name):page.screenshot(path=str(ROOT.parent/(name+'.png')),timeout=8000)
    try:
        page.goto("http://localhost:8792/#/village",wait_until="domcontentloaded")
        expect(page.locator(".vp-login")).to_contain_text("Sign in with passkey")
        fits()
        click("demo")
        expect(page.locator(".vp-hero")).to_contain_text("Town Hall 13")
        page.wait_for_timeout(650)
        fits()
        if os.getenv("PLANNER_SCREENSHOTS"):snap("preview-home")
        page.locator(".vp-meter",has_text="Defenses").click()
        expect(page.locator("#vp-group")).to_have_value("Defenses")
        expect(page.locator("#vp-items")).to_contain_text("Cannon")
        page.select_option("#vp-group","")
        page.click("#vp-settings")
        page.select_option("#gpSel","20")
        expect(page.locator("#gpSel")).to_have_value("20")
        page.click("#vp-settings")
        page.locator('.vp-tabs a[href="#/"]').click()
        expect(page.locator("#gq")).to_be_visible()
        expect(page.locator("#vp-header")).to_be_hidden()
        page.evaluate("location.hash='#/c/heroes'")
        expect(page.locator('.vp-owned').first).to_be_visible()
        fits()
        page.locator('a.tile[href*="Barbarian%20King"]').first.click()
        expect(page.locator("#vp-detail")).to_contain_text("To your hall cap")
        fits()
        page.locator('#vp-detail a').first.click()
        tab("upgrades")
        page.fill("#vp-search","King")
        click("add")
        page.fill("#vp-search","Cannon")
        click("add")
        page.locator("#vp-items a").first.click()
        expect(page.locator("#vp-detail")).to_contain_text("Your levels")
        page.click("#back")
        click("builder")
        page.fill("#vp-search","Double Cannon")
        click("add")
        click("home")
        tab("plan")
        expect(page.locator(".vp-row")).to_have_count(2)
        click("down")
        expect(page.locator(".vp-row").first).to_contain_text("Cannon")
        fits()
        click("builder")
        expect(page.locator(".vp-row")).to_have_count(1)
        tab("history")
        expect(page.locator(".vp-row")).to_contain_text("Double Cannon")
        tab("import")
        with page.expect_download() as download:click("backup")
        backup=json.loads(Path(download.value.path()).read_text())
        assert len(backup["plan"])==3 and len(backup["exports"])==2
        sample=backup["exports"][0]
        sample["tag"]="#TEST123"
        page.fill("#vp-json",json.dumps(sample))
        click("paste")
        expect(page.locator("#vp-switch")).to_have_value("#TEST123")
        tab("cloud")
        click("cloud-register")
        expect(page.locator('[data-v="cloud-push"]')).to_be_visible()
        click("cloud-push")
        expect(page.locator("#vp-remote")).to_have_value("#TEST123")
        click("cloud-token")
        key=page.locator("#vp-token").inner_text()
        sample["timestamp"]+=1
        sample["buildings"][1]["lvl"]+=1
        def post(path,body,token):
            return context.request.post("http://127.0.0.1:8793"+path,data=body,headers={"Authorization":"Bearer "+token})
        assert post("/account",{},key).status==401
        assert post("/v1/exports",sample,key).ok
        click("cloud-push")
        expect(page.locator("#vtoast")).to_contain_text("Cloud changed")
        click("cloud-pull")
        expect(page.locator("#vtoast")).to_contain_text("Cloud copy loaded")
        click("cloud-revoke")
        expect(page.locator('[data-v="cloud-revoke"]')).to_have_count(0)
        assert post("/v1/exports",sample,key).status==401
        click("cloud-logout")
        click("cloud-login")
        expect(page.locator("#vp-remote")).to_have_value("#TEST123")
        fits()
        click("cloud-delete")
        expect(page.locator('[data-v="cloud-register"]')).to_be_visible()
        print("Passkey registration, upload isolation, conflicts, revocation, sign-in and deletion passed")
        tab("history")
        expect(page.locator(".vp-row")).to_contain_text("Cannon")
        page.evaluate('navigator.serviceWorker.ready.then(()=>true)')
        context.set_offline(True)
        page.reload(wait_until="domcontentloaded")
        expect(page.locator(".vp-row")).to_contain_text("Cannon")
        tab("overview")
        expect(page.locator(".vp-hero")).to_be_visible()
        assert page.evaluate("Promise.all(['crest.svg','ridge.svg'].map(async u=>(await fetch(u)).ok)).then(a=>a.every(Boolean))")
        context.set_offline(False)
        print("Offline reload passed")
        if os.getenv("LOCAL_SNAPSHOTS"):
            with sqlite3.connect(Path(os.environ["LOCAL_SNAPSHOTS"]).resolve().as_uri()+"?mode=ro",uri=True) as db:
                exports=[json.loads(x[0]) for x in db.execute("select raw_json from snapshots order by export_timestamp desc")]
            for raw in exports+exports[:1]:
                tab("import")
                page.fill("#vp-json",json.dumps(raw))
                click("paste")
                expect(page.locator(".vp-hero")).to_be_visible()
            tab("history")
            expect(page.locator("#vp-compare option")).to_have_count(len(exports)-1)
            tab("upgrades")
            page.fill("#vp-search","Queen")
            expect(page.locator("#vp-items")).to_contain_text("Archer Queen")
            fits()
            page.set_viewport_size({"width":1360,"height":850})
            page.fill("#vp-search","")
            fits()
            tab("overview")
            expect(page.locator(".vp-hero")).to_be_visible()
            assert page.locator(".vp-columns").evaluate("el => el.children[0].offsetTop === el.children[1].offsetTop")
            fits()
            print("Local export import, deduplication and search passed",len(exports))
        assert not errors,errors
        print("Planner browser tests passed")
    except Exception:
        print("Errors",errors,"toast",page.locator('#vtoast').all_text_contents(),page.url)
        raise
    finally:browser.close()
finally:server.shutdown()
