"""Run against the local Worker. Uses virtual passkeys and a synthetic player."""
import json,os,re,threading,sqlite3,time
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
    browser=pw.chromium.launch(channel="chrome",headless=True,args=["--host-resolver-rules=MAP localhost 127.0.0.1"])
    context=browser.new_context(viewport={"width":390,"height":844},accept_downloads=True,has_touch=True)
    page=context.new_page()
    page.set_default_timeout(15000)
    expect.set_options(timeout=15000)
    errors=[]
    page.on("pageerror",lambda e:errors.append(str(e)))
    page.on("dialog",lambda d:d.accept())
    page.on("response",lambda r:print("HTTP",r.status,r.url) if r.status>=400 and "8793" in r.url else None)
    cdp=context.new_cdp_session(page)
    cdp.send("WebAuthn.enable")
    cdp.send("WebAuthn.addVirtualAuthenticator",{"options":{"protocol":"ctap2","transport":"internal","hasResidentKey":True,"hasUserVerification":True,"isUserVerified":True,"automaticPresenceSimulation":True}})
    def click(action): page.locator('[data-v="'+action+'"]').first.click()
    def tab(name):
        page.locator('a[href="#/village/'+name+'"]:visible').first.click()
        if name=="plan":page.locator('a[href="#/village/plan/edit"]').first.click()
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
        expect(page.locator('[data-group-filter="Buildings"]')).to_have_attribute("aria-pressed","true")
        expect(page.locator('[data-sub-filter="defenses"]')).to_have_attribute("aria-pressed","true")
        expect(page.locator(".vp-options")).to_contain_text("Cannon")
        page.click(".vp-pick-done")
        page.locator('.vp-tabs a[href="#/"]').click()
        expect(page.locator("#gq")).to_be_visible()
        page.click("#vp-settings")
        expect(page.locator('#settingsHead [aria-current]')).to_have_text("Clash Ref")
        page.select_option("#gpSel","20")
        page.locator('.vp-tabs a[href="#/"]').click()
        expect(page.locator("#vp-header [aria-current]")).to_have_text("Reference")
        page.evaluate("location.hash='#/c/heroes'")
        expect(page.locator('.vp-owned').first).to_be_visible()
        fits()
        page.locator('a.tile[href*="Barbarian%20King"]').first.click()
        expect(page.locator("#vp-detail")).to_contain_text("more to TH13 max")
        fits()
        page.locator('#vp-detail a').first.click()
        tab("plan")
        def add(*names):
            page.click("#vp-pick")
            for name in names:
                page.fill("#vp-find",name)
                click("queue")
                expect(page.locator(".vp-pick-note")).to_contain_text(name)
            page.click(".vp-pick-done")
        add("Barbarian King","Cannon")
        click("builder")
        add("Double Cannon")
        click("home")
        # My plan comes back on the view it was left on.
        for view in ["progress","edit"]:
            page.click(f'a[href="#/village/plan/{view}"]')
            tab("history")
            page.click('.vp-tabs a[href="#/village/plan"]')
            expect(page).to_have_url(re.compile(f"/plan/{view}$"))
        def pick(key,query=""):
            page.click("#vp-pick")
            page.fill("#vp-find",query)
            page.click('[data-option="'+key+'"]')
        def drag(source,target,x=.5,y=.5,touch=False,hold=True):
            source.scroll_into_view_if_needed()
            a,b=source.bounding_box(),target.bounding_box()
            start=(a["x"]+a["width"]/2,a["y"]+a["height"]/2)
            end=(b["x"]+b["width"]*x,b["y"]+b["height"]*y)
            def send(kind,p):
                cdp.send("Input.dispatchTouchEvent",{"type":kind,"touchPoints":[dict(zip(("x","y"),p))] if p else []})
            if touch:send("touchStart",start)
            else:
                page.mouse.move(*start)
                page.mouse.down()
            page.wait_for_timeout(320)
            assert not page.locator(".vp-drag-chip").count()
            if hold:
                expect(page.locator(".vp-drag-chip")).to_be_visible(timeout=900)
            if touch:
                send("touchMove",end)
                send("touchEnd",None)
            else:
                page.mouse.move(*end,steps=8)
                page.mouse.up()
            page.wait_for_timeout(220)
        def center():page.locator(".vp-chart").evaluate("el=>el.scrollIntoView({block:'center'})")
        def job(i):return page.locator('.vp-block[data-drag="'+str(i)+'"]')
        def track(i):return page.locator('[data-track="'+str(i)+'"] .vp-gantt')
        center()
        # A swipe beginning on the bar must still scroll.
        rect=job(0).bounding_box()
        chart=page.locator(".vp-scroll").bounding_box()
        visible_right=min(rect["x"]+rect["width"],chart["x"]+chart["width"])
        x,y=(rect["x"]+visible_right)/2,rect["y"]+15
        for kind,offset in [("touchStart",0),("touchMove",40),("touchMove",90),("touchEnd",None)]:
            cdp.send("Input.dispatchTouchEvent",{"type":kind,"touchPoints":[] if offset is None else [{"x":x-offset,"y":y}]})
        page.wait_for_timeout(300)
        assert page.locator(".vp-scroll").evaluate("el=>el.scrollLeft")>0
        page.click('[data-zoom="fit"]')
        center()
        before=job(0).evaluate("el=>el.closest('[data-track]').dataset.track")
        drag(job(0),track(4),x=.12,hold=False)
        assert job(0).evaluate("el=>el.closest('[data-track]').dataset.track")==before
        drag(job(0),track(4),x=.12,touch=True)
        expect(track(4).locator('[data-drag="0"]')).to_have_count(1,timeout=2000)
        page.set_viewport_size({"width":1280,"height":960})
        center()
        drag(job(0),track(2),x=.12)
        expect(track(2).locator('[data-drag="0"]')).to_have_count(1)
        click("builder")
        expect(page.locator(".vp-all")).to_contain_text("Double Cannon")
        tab("history")
        expect(page.locator(".vp-row:not(.vp-finished *)")).to_contain_text("Double Cannon")
        tab("import")
        with page.expect_download() as download:click("backup")
        backup=json.loads(Path(download.value.path()).read_text())
        assert backup["format"]=="clashref-3" and len(backup["plan"])==3
        packed=[m["exports"] for m in backup["months"] if m["exports"]]
        assert sum(1+len(p["earlier"]) for p in packed)==2
        sample=packed[0]["latest"]
        sample["tag"]="#TEST123"
        page.fill("#vp-json",json.dumps(sample))
        click("paste")
        expect(page.locator("#vp-switch")).to_have_value("#TEST123")
        tab("plan")
        page.click("#vp-pick")
        page.click('[data-group-filter="Lab"]')
        expect(page.locator(".vp-options h3").first).to_have_text("Elixir Troops")
        expect(page.locator('[data-sub-filter="elixir"]')).to_be_visible()
        page.fill("#vp-find","aq")
        expect(page.locator(".vp-options button").first).to_contain_text("Archer Queen")
        page.fill("#vp-find","barbarin")
        page.click('[data-option="28000000-61"]')
        page.select_option("#vp-through","64")
        click("queue")
        page.click(".vp-pick-done")
        # Levels added together are one bar. Taken apart, each moves on its own.
        expect(page.locator(".vp-block[data-drag]")).to_have_count(1)
        job(0).click()
        page.click('.vp-group [data-v="split"]')
        expect(page.locator(".vp-block[data-drag]")).to_have_count(3)
        page.click("[data-close-card]")
        assert page.locator(".vp-live[data-drag]").count()==0
        center()
        drag(job(2),track(4),x=.08)
        expect(track(4).locator('[data-drag="2"]')).to_have_count(1)
        page.click('[data-event="-1"]')
        page.fill('[name=title]',"War")
        page.fill('[name=start]',time.strftime("%Y-%m-%dT%H:%M",time.localtime(time.time()-600)))
        page.fill('[name=end]',time.strftime("%Y-%m-%dT%H:%M",time.localtime(time.time()+3600)))
        page.check('[value="28000000"][name=unit]')
        page.click(".vp-event-form .vp-primary")
        expect(page.locator(".vp-conflict")).to_have_count(1)
        expect(page.locator(".vp-names")).to_contain_text("War")
        page.click('[data-zoom="day"]')
        job(0).click()
        expect(page.locator("#vp-inspect")).to_contain_text("Conflict with War")
        page.click("[data-close-card]")
        page.click('[data-event="-1"]')
        page.fill('[name=title]',"Next season")
        for field,days in [("start",40),("end",44)]:
            page.fill('[name='+field+']',time.strftime("%Y-%m-%dT%H:%M",time.localtime(time.time()+days*86400)))
        page.click(".vp-event-form .vp-primary")
        page.click(".vp-events summary")
        page.click('[data-show-event="1"]')
        assert page.locator(".vp-scroll").evaluate("el=>el.scrollLeft>5000")
        assert page.locator(".vp-label").first.bounding_box()["x"]<150
        page.click('.vp-names [data-event="1"]')
        page.click(".vp-event-form .vp-danger")
        expect(page.locator(".vp-names button")).to_have_count(1)
        fits()
        page.click('[data-zoom="fit"]')
        for w in [320,390,768,1280]:
            page.set_viewport_size({"width":w,"height":900})
            page.wait_for_timeout(120)
            fits()
            assert page.locator(".vp-scroll").evaluate("""el => {
              const lane=el.querySelector('.vp-gantt'), x=lane.getBoundingClientRect().left
              const day=parseFloat(getComputedStyle(lane).getPropertyValue('--day'))
              const labels=[...el.querySelectorAll('.vp-axis [data-time]')]
              const origin=+labels[0].dataset.time-parseFloat(labels[0].style.left)/day*86400
              return el.scrollWidth>el.clientWidth && labels.every(s=>{
                const b=s.getBoundingClientRect()
                return Math.abs(b.left+b.width/2-x-(+s.dataset.time-origin)/86400*day)<1
              })
            }""")
            assert page.locator(".vp-label").first.bounding_box()["width"] <= (70 if w<=800 else 88)
            if os.getenv("PLANNER_SCREENSHOTS"):snap("events-"+str(w))
        page.set_viewport_size({"width":390,"height":844})
        page.click('[data-gold-pass="-1"]')
        page.select_option('.vp-gold-pass-form [name="pct"]', '15')
        page.select_option('.vp-gold-pass-form [name="repeat"]', 'monthly')
        page.fill('.vp-gold-pass-form [name="start"]', '2099-01-05T07:00')
        page.get_by_role("button", name="Save unlock").click()
        expect(page.locator(".vp-gold-pass")).to_contain_text("15% unlock")
        tab("import")
        with page.expect_download() as download:click("backup")
        saved=json.loads(Path(download.value.path()).read_text())
        assert saved["events"][0]["name"]=="War"
        assert saved["goldPass"][0]["pct"]==15 and saved["goldPass"][0]["repeat"]=="monthly"
        assert saved["plan"][-1]["lane"]==5 and saved["plan"][-1]["source"]==1
        page.click("#vp-settings"); tab("settings/sync")
        click("cloud-register")
        expect(page.locator(".vp-cloud-villages")).to_contain_text("Saved to cloud")
        click("cloud-token")
        key=page.locator("#vp-token").inner_text()
        sample["timestamp"]+=1
        sample["buildings"][1]["lvl"]+=1
        def post(path,body,token):
            return context.request.post("http://127.0.0.1:8793"+path,data=body,headers={"Authorization":"Bearer "+token})
        assert post("/account",{},key).status==401
        assert post("/v1/exports",sample,key).ok
        # Notifications: nothing real is contacted except this site, which refuses the POST.
        click("cloud-hook-edit")
        form=page.locator(".vp-hook-form")
        expect(form.locator('[name="lead"]')).to_be_hidden()
        form.locator('[value="soon"]').check()
        expect(form.locator('[name="lead"]')).to_be_visible()
        form.locator('[name="url"]').fill("http://localhost/hook")
        form.locator(".vp-primary").click()
        expect(form.locator(".vp-warning")).to_contain_text("https://")
        form.locator('[name="url"]').fill("https://chasemsutton.github.io/clash/")
        form.locator('[name="name"]').fill("Lights <b>")
        form.locator('[name="quiet"]').check()
        form.locator(".vp-primary").click()
        expect(page.locator("#vp-signing")).to_contain_text("whsec_")
        expect(page.locator(".vp-hooks strong")).to_have_text("Lights <b>")
        expect(page.locator(".vp-hooks li")).to_contain_text("Quiet 10:00 PM to 7:00 AM")
        fits()
        click("cloud-hook-test")
        expect(page.locator("#vtoast")).to_contain_text("Lights <b>: ")
        expect(page.locator(".vp-hook-problem")).to_contain_text("Last try failed")
        click("cloud-hook-edit")
        form.locator('[name="quiet"]').uncheck()
        for name in ["soon","ready"]:form.locator('[value="'+name+'"]').uncheck()
        form.locator(".vp-primary").click()
        expect(page.locator(".vp-hook-problem")).to_have_count(0)
        expect(page.locator("#vp-signing")).to_have_count(0)
        # A finished timer is delivered by the scheduled run.
        sample["timestamp"]=int(time.time())
        sample["buildings"][1]["timer"]=1
        sample["buildings"][1]["lvl"]+=1
        assert post("/v1/exports",sample,key).ok
        page.wait_for_timeout(1200)
        assert context.request.get("http://127.0.0.1:8793/cdn-cgi/handler/scheduled").ok
        click("cloud-refresh")
        expect(page.locator(".vp-hook-problem")).to_contain_text("Last try failed")
        click("cloud-hook-edit")
        form.locator(".vp-danger").click()
        expect(page.locator(".vp-hooks")).to_have_count(0)
        print("Notification settings, test message and scheduled delivery passed")
        tab("plan")
        page.get_by_role("button", name="Edit 15% Gold Pass unlock").click()
        with page.expect_response(lambda r:r.url.endswith("/sync") and r.ok):
            page.click(".vp-gold-pass-form .vp-danger")
        expect(page.locator(".vp-gold-pass")).not_to_contain_text("15% unlock")
        expect(page.locator(".vp-conflict")).to_have_count(1)
        expect(track(4).locator('[data-drag="2"]')).to_have_count(1)
        job(0).click()
        page.click('#vp-inspect [data-v="remove"]')
        expect(page.locator(".vp-impact")).to_contain_text("later levels will also be removed")
        page.click(".vp-confirm")
        expect(page.locator(".vp-block[data-drag]")).to_have_count(0)
        page.click("#vp-settings"); tab("settings/sync")
        click("cloud-revoke")
        expect(page.locator('[data-v="cloud-revoke"]')).to_have_count(0)
        assert post("/v1/exports",sample,key).status==401
        click("cloud-logout")
        click("cloud-login")
        expect(page.locator(".vp-cloud-villages")).to_contain_text("Saved to cloud")
        fits()
        click("cloud-delete")
        expect(page.locator('[data-v="cloud-register"]')).to_be_visible()
        print("Passkey registration, upload isolation, conflicts, revocation, sign-in and deletion passed")
        tab("history")
        expect(page.locator(".vp-row:not(.vp-finished *)")).to_contain_text("Cannon")
        page.evaluate('navigator.serviceWorker.ready.then(()=>true)')
        context.set_offline(True)
        page.reload(wait_until="domcontentloaded")
        expect(page.locator(".vp-row:not(.vp-finished *)")).to_contain_text("Cannon")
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
            expect(page.locator(".vp-saved .vp-title em")).to_have_text(str(len(exports)))
            tab("plan")
            click("builder")
            pick("1000044-4")
            page.select_option("#vp-through","10")
            click("queue")
            page.click(".vp-pick-done")
            expect(page.locator(".vp-block[data-drag]")).to_have_count(1)
            fits()
            click("home")
            pick("90000063-27","axe")
            page.select_option("#vp-through","30")
            click("queue")
            page.click(".vp-pick-done")
            gear=page.locator(".vp-gear")
            expect(gear).to_have_count(1)
            for val in ["27 → 30","11,400","760","135"]:expect(gear).to_contain_text(val)
            page.click("#vp-pick")
            page.click('[data-group-filter="Heroes"]')
            page.click('[data-sub-filter="equip"]')
            page.locator(".vp-options button",has_not_text="Blizzard Axe").first.click()
            click("queue")
            page.click(".vp-pick-done")
            expect(gear).to_have_count(2)
            if os.getenv("PLANNER_SCREENSHOTS"):
                gear.first.evaluate("el=>el.scrollIntoView({block:'center'})")
                snap("equipment-preview")
            fits()
            gear.first.evaluate("el=>el.scrollIntoView({block:'center'})")
            drag(gear.first,gear.last,y=.85,touch=True)
            expect(gear.last).to_contain_text("27 → 30")
            page.set_viewport_size({"width":1360,"height":850})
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
