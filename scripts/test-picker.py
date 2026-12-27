"""Shared upgrade cards, hero rails, queued copies and calendar-aligned timeline."""
import json
import threading
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
CATALOG = json.loads((ROOT / "clash/data/planner.json").read_text())


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT / "clash"), **kwargs)

    def log_message(self, *args):
        pass


ThreadingHTTPServer.request_queue_size = 64
server = ThreadingHTTPServer(("127.0.0.1", 8795), Handler)
threading.Thread(target=server.serve_forever, daemon=True).start()
try:
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome", headless=True)
        context = browser.new_context(viewport={"width": 402, "height": 874},
                                      timezone_id="America/Los_Angeles", has_touch=True)
        page = context.new_page()
        page.set_default_timeout(8000)
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.add_init_script("Date.now=()=>Date.parse('2026-12-20T23:30:00-08:00')")
        page.goto("http://127.0.0.1:8795/#/village")
        page.click('[data-v="demo"]')
        expect(page.locator('.vp-hero')).to_contain_text('Town Hall 13')
        raw = page.evaluate("VillageModel.demo()")
        raw["tag"] = "#CARDS123"
        raw["buildings2"].append({"data": 1000039, "lvl": 8})
        raw["buildings"] = [{"data": 1000001, "lvl": 17},
                            {"data": 1000015, "lvl": 1, "cnt": 5},
                            {"data": 1000008, "lvl": 21},
                            {"data": 1000008, "lvl": 19, "cnt": 2},
                            {"data": 1000020, "lvl": 8},
                            {"data": 1000026, "lvl": 13},
                            {"data": 1000029, "lvl": 8},
                            {"data": 1000059, "lvl": 6}]
        raw['heroes'].append({'data':28000000,'lvl':100})
        next(x for x in raw['heroes'] if x['data'] == 28000001)['lvl'] = 99
        raw["equipment"] = [{"data": int(k), "lvl": 11} for k, u in CATALOG.items()
                            if u.get("category") == "equip"]
        next(x for x in raw['equipment'] if x['data'] == 90000063)['lvl'] = 27
        page.goto("http://127.0.0.1:8795/#/village/import")
        page.fill("#vp-json", json.dumps(raw))
        page.click('[data-v="paste"]')
        expect(page.locator('.vp-hero')).to_contain_text('Town Hall 17')
        # The old Upgrades address opens Edit plan, whose picker replaced it.
        page.goto("http://127.0.0.1:8795/#/village/upgrades")
        expect(page).to_have_url("http://127.0.0.1:8795/#/village/plan/edit")
        expect(page.locator('.vp-tabs a')).to_have_text(['Overview', 'My plan', 'History', 'Reference'])
        expect(page.locator('.vp-chart [data-zoom]')).to_have_text(['Day', 'Week', 'Fit'])
        expect(page.locator('.vp-chart .vp-zoom [aria-pressed="true"]')).to_have_text('Day')
        expect(page.locator('.vp-live[aria-label^="Archer Queen"] .vp-level-target.vp-level-blue')).to_be_visible()
        page.click('#vp-pick')
        for columns in ['1', '2', '4', '5', '6', '3']:
            page.select_option('[data-card-columns]', columns)
            assert page.locator('.vp-options .vp-card-grid').first.evaluate('el=>getComputedStyle(el).gridTemplateColumns.split(" ").length') == int(columns)
        page.fill('#vp-find', 'cannons')
        cannon = page.locator('[data-option="1000008-19"]')
        expect(cannon.locator('.vp-level[title="Current level"]')).to_have_text('19')
        expect(cannon.locator('.vp-level-gold')).to_have_text('21')
        cannon.click()
        expect(page.locator('#vp-pick-foot .vp-game-cost b')).to_have_text('2 600 000')
        expect(page.locator('#vp-pick-foot .resource-icon')).to_have_attribute('alt', 'Gold')
        page.fill('#vp-find', 'king')
        king = page.locator('[data-option="28000000-100"]')
        expect(king.locator('.vp-level')).to_have_count(1)
        expect(king.locator('.vp-level-blue')).to_have_text('100')
        page.fill('#vp-find', 'cannon')
        cap_pick = page.locator('[data-option="1000008-21"]')
        expect(cap_pick.locator('.vp-level')).to_have_count(1)
        expect(cap_pick.locator('.vp-level-gold')).to_have_text('21')
        expect(page.locator('[data-option="1000008-19"] .vp-copy-count')).to_have_text('×2')
        page.fill('#vp-find', '')
        page.click('[data-group-filter="Heroes"]')
        page.click('[data-sub-filter="equip"]')
        expect(page.locator('.vp-options .vp-card-section')).to_have_count(6)
        expect(page.locator('.vp-options h3')).to_contain_text(['Barbarian King', 'Archer Queen', 'Minion Prince', 'Grand Warden', 'Royal Champion', 'Dragon Duke'])
        rail = page.locator('.vp-options .vp-card-section').filter(has=page.locator('h3', has_text='Barbarian King')).locator('.vp-hero-rail')
        expect(rail.locator('.vp-rarity-common')).not_to_have_count(0)
        expect(rail.locator('.vp-rarity-epic')).not_to_have_count(0)
        expect(rail.locator('.vp-rarity-legendary')).to_have_count(1)
        for name, row, column in [('Barbarian Puppet',1,1), ('Rage Vial',2,1),
                                  ('Earthquake Boots',1,2), ('Vampstache',2,2),
                                  ('Blizzard Axe',1,4), ('Snake Bracelet',2,4)]:
            tile = rail.locator('button').filter(has=page.locator('.vp-pick-name', has_text=name))
            assert tile.evaluate('el=>[el.style.gridRow,el.style.gridColumn]') == [str(row), str(column)]
        assert rail.locator('.vp-art').first.evaluate('''el=>{
            const art=el.getBoundingClientRect(), badges=el.querySelector('.vp-levels');
            const current=badges.firstElementChild.getBoundingClientRect();
            const max=badges.lastElementChild.getBoundingClientRect();
            return current.left<art.left+10 && current.bottom>art.bottom-10 && max.left>current.right;
        }''')
        for width, height in [(320, 568), (402, 874), (402, 460), (1280, 900)]:
            page.set_viewport_size({"width": width, "height": height})
            assert page.evaluate("document.documentElement.scrollWidth<=innerWidth")
            assert rail.evaluate("el=>getComputedStyle(el).gridTemplateRows.split(' ').length===2")
            if width <= 402:
                assert rail.evaluate("el=>el.scrollWidth>el.clientWidth")
                rail.evaluate("el=>el.scrollLeft=el.scrollWidth")
                assert rail.evaluate("el=>el.scrollLeft>0")
            expect(page.locator('.vp-options')).to_be_visible()
        page.set_viewport_size({"width": 402, "height": 874})
        rail.evaluate("el=>el.scrollLeft=0")
        page.screenshot(path=str(ROOT.parent / "hero-picker.png"))
        page.fill('#vp-find', 'axe')
        page.click('[data-option="90000063-27"]')
        page.select_option('#vp-through', '29')
        page.click('[data-v="queue"]')
        page.click('.vp-pick-done')
        gear = page.locator('.vp-job').filter(has_text='Blizzard Axe')
        expect(gear).to_contain_text('27 → 29')
        prior_cost = gear.locator('.vp-ores').inner_text()
        page.click('[data-v="gear-plus"]')
        expect(gear).to_contain_text('27 → 30')
        expect(gear.locator('[data-v="gear-plus"]')).to_be_disabled()
        for total in ['11,400', '760', '135']:
            expect(gear).to_contain_text(total)
        assert gear.locator(".vp-ores img.resource-icon").count() == 3
        assert "Ore" not in gear.locator(".vp-ores").inner_text()
        for width in (320, 390):
            page.set_viewport_size({"width": width, "height": 874})
            remove = gear.get_by_role("button", name="Remove Blizzard Axe from plan")
            assert remove.bounding_box()["x"] + remove.bounding_box()["width"] <= width
            remove.click(trial=True)
            assert gear.locator('.vp-ores').evaluate('''el=>{
                const card = el.closest('.vp-job').getBoundingClientRect();
                const ores = [...el.querySelectorAll('.vp-game-cost')].map(cost=>cost.getBoundingClientRect());
                return ores.length === 3 && ores.every(ore=>ore.right <= card.right && ore.bottom <= card.bottom);
            }''')
        page.set_viewport_size({"width": 402, "height": 874})
        page.click('[data-v="gear-minus"]')
        expect(gear).to_contain_text('27 → 29')
        expect(gear.locator('.vp-ores')).to_have_text(prior_cost)
        expect(gear.locator('[data-v="gear-plus"]')).to_be_enabled()
        page.reload()
        expect(gear).to_contain_text('27 → 29')
        page.click('[data-v="gear-minus"]')
        expect(gear).to_contain_text('27 → 28')
        page.click('[data-v="gear-minus"]')
        expect(gear).to_have_count(0)
        page.goto("http://127.0.0.1:8795/#/village")
        lab = page.locator('[data-work-end][data-category="elixir"]')
        original_end = int(lab.get_attribute("data-timer-end"))
        page.click('[data-boost="-1"]')
        page.select_option('.vp-boost-form [name="type"]', 'research')
        expect(page.locator('.vp-boost-form [name="when"]')).to_have_value('now')
        page.fill('.vp-boost-form [name="count"]', '2')
        page.get_by_role("button", name="Save boost").click()
        expect(page.locator(".vp-boosts")).to_contain_text("Research Potion ×2")
        now = raw["timestamp"]
        assert int(lab.get_attribute("data-timer-end")) == now + (original_end - now + 23) // 24
        page.reload()
        expect(lab).to_have_attribute("data-timer-end", str(now + (original_end - now + 23) // 24))
        boost_edit = page.locator('.vp-boosts button[data-boost="0"]')
        expect(boost_edit).to_be_hidden()
        expect(page.locator('.vp-boosts button[data-boost="-1"]')).to_be_visible()
        page.locator('.vp-boosts summary').press("Enter")
        boost_edit.click()
        page.locator('.vp-boost-form .vp-danger').click()
        expect(lab).to_have_attribute("data-timer-end", str(original_end))
        page.goto("http://127.0.0.1:8795/#/village/plan/edit")
        # The picker stays open between adds, with the same search, scroll position and pictures.
        # Both Cannon copies can be chained to 21, then remain visible as fully queued.
        page.click('#vp-pick')
        page.click('[data-group-filter="Buildings"]')
        page.click('[data-option="1000008-19"]')
        page.wait_for_function("[...document.querySelectorAll('.vp-options .vp-art-image')].slice(0, 6).every(x => x.complete && x.naturalWidth)")
        page.evaluate("document.querySelector('.vp-options').scrollTop = 40; window.shown = [...document.querySelectorAll('.vp-options .vp-art-image')].slice(0, 6)")
        note, add = page.locator('.vp-pick-note'), page.locator('[data-v="queue"]')
        bars = page.locator('.vp-block[aria-label^="Cannon"]')
        expect(note).to_be_hidden()
        for copy in range(1, 3):
            if copy == 1: page.select_option('#vp-through', '21')
            expect(page.locator('#vp-through')).to_have_value('21')  # The second copy keeps the level.
            add.click()
            expect(bars).to_have_count(copy)  # The plan behind keeps up, with one bar per copy.
            expect(note).to_have_text('Cannon queued through level 21' + (' · 4 added' if copy == 2 else ''))
            expect(page.locator('dialog[open]')).to_have_count(1)
            assert page.evaluate("document.querySelector('.vp-options').scrollTop") == 40
            assert page.evaluate("shown.every(x => x.isConnected)")
            expect(page.locator('[data-group-filter="Buildings"]')).to_have_attribute('aria-pressed', 'true')
        # With nothing left to add there, a second tap can't queue something else.
        expect(add).to_have_count(0)
        expect(page.locator('#vp-pick-foot')).to_contain_text('Choose another upgrade')
        page.click('[data-option="1000001-17"]')
        expect(add).to_be_visible()
        page.fill('#vp-find', 'army camp')
        page.press('#vp-find', 'Enter')
        expect(add).to_be_focused()
        page.wait_for_timeout(150)
        expect(note).not_to_contain_text('Army Camp')  # One press only moves to Add.
        page.keyboard.press('Enter')
        expect(note).to_contain_text('Army Camp')
        expect(add).to_be_focused()
        page.click('.vp-pick-done')
        expect(page.locator('.vp-dialog')).to_have_count(0)
        page.locator('.vp-block[data-drag][aria-label^="Army Camp"]').click()
        page.click('#vp-inspect [data-v="remove"]')
        page.click('#vp-pick')
        page.fill('#vp-find', 'cannon')
        queued = page.locator('[data-option="1000008-19"]')
        expect(queued).to_be_disabled()
        expect(queued).to_contain_text('Queued to 21')
        expect(queued.locator('.vp-level[title="Current level"]')).to_have_text('19')
        page.click(".vp-pick-done")
        # The rest looks at single levels, so take both groups apart.
        for copy in range(2):
            page.locator('.vp-block[title*="2 levels"]').first.click()
            page.click('.vp-group [data-v="split"]')
            expect(bars).to_have_count(3 + copy)
        page.click('[data-close-card]')
        # Resources: each range sums the upgrades that start in it; the plan total never changes.
        cost = {n: CATALOG['1000008']['levels'][str(n)]['cost'] for n in (20, 21)}
        for key in ['today', 'tomorrow', 'week']:
            page.click(f'[data-need-range="{key}"]')
            expect(page.locator(f'[data-need-range="{key}"]')).to_have_attribute('aria-pressed', 'true')
            starts = page.evaluate('''key => {
                const midnight = n => { const d = new Date(Date.now()); d.setHours(0,0,0,0); d.setDate(d.getDate()+n); return d.getTime(); };
                const [from, to] = {today: [Date.now()-1000, midnight(1)], tomorrow: [midnight(1), midnight(2)], week: [Date.now()-1000, midnight(7)]}[key];
                return [...document.querySelectorAll('.vp-block[data-drag]')].map(el => {
                    const day = parseFloat(getComputedStyle(el).getPropertyValue('--day'));
                    const start = Date.now() + el.offsetLeft / day * 86400000;
                    return [el.getAttribute('aria-label').match(/Cannon → (\\d+)/)[1], start >= from && start < to];
                });
            }''', key)
            assert len(starts) == 4, starts
            need, total = sum(cost[int(n)] for n, inside in starts if inside), sum(cost[int(n)] for n, _ in starts)
            row = page.locator('.vp-resource')
            expect(row).to_have_count(1)
            assert row.locator('b').inner_text() == f'{need:,}'.replace(',', ' '), (key, need, row.inner_text())
            assert row.locator('strong').inner_text() == f'{total:,}'.replace(',', ' '), (key, total, row.inner_text())
            expect(page.locator('.vp-resource-foot')).to_contain_text(f"{sum(i for _, i in starts)} start")
            expect(page.locator('.vp-resource-foot')).to_contain_text('4 upgrades in plan')
        # Every date label and vertical line shares the same timestamp scale as jobs.
        for zoom in ['day', 'week', 'fit']:
            page.click(f'[data-zoom="{zoom}"]')
            assert page.locator('.vp-axis [data-time]').evaluate_all('''els=>els.every(e=>{
                const time=+e.dataset.time, d=new Date(time*1000);
                return e.textContent.startsWith('Now') || (d.getHours()===0 && d.getMinutes()===0);
            })''')
            assert page.locator('.vp-axis [data-time]').evaluate_all('''els=>els.every(e=>{
                const canvas=e.closest('.vp-scroll').firstElementChild;
                const day=parseFloat(getComputedStyle(canvas).getPropertyValue('--day'));
                const now=Date.now()/1000;
                return Math.abs(parseFloat(e.style.left)-(+e.dataset.time-now)/86400*day)<.02;
            })''')
        page.click('[data-zoom="day"]')
        # Real two-finger touch gestures change scale continuously, keep their
        # focal time fixed and never start a held upgrade drag or page zoom.
        scroll = page.locator('.vp-scroll')
        scroll.scroll_into_view_if_needed()
        scroll.evaluate('el=>el.scrollLeft=400')
        bounds = scroll.bounding_box()
        midpoint = bounds['x'] + bounds['width'] - 120
        y = bounds['y'] + 90
        cdp = context.new_cdp_session(page)
        def touch(kind, gap):
            points = [{'id':1, 'x':midpoint-gap/2, 'y':y}, {'id':2, 'x':midpoint+gap/2, 'y':y}] if gap else []
            cdp.send('Input.dispatchTouchEvent', {'type':kind, 'touchPoints':points})
        def position():
            return scroll.evaluate('''(el,mid)=>{
                const day=parseFloat(getComputedStyle(el.firstElementChild).getPropertyValue('--day'));
                const x=mid-el.getBoundingClientRect().left-el.querySelector('.vp-label').offsetWidth-16;
                return [day,(el.scrollLeft+x)/day];
            }''', midpoint)
        before = position()
        touch('touchStart', 70)
        for gap in [85, 105, 125, 140]:
            touch('touchMove', gap)
        touch('touchEnd', 0)
        after = position()
        assert abs(after[0]/before[0]-2)<.03, (before,after)
        assert abs(after[1]-before[1])*after[0]<2, (before,after)
        touch('touchStart', 140)
        for gap in [120, 100, 85, 70]:
            touch('touchMove', gap)
        touch('touchEnd', 0)
        restored = position()
        assert abs(restored[0]-before[0])<1, (before,restored)
        assert abs(restored[1]-before[1])*restored[0]<2, (before,restored)
        expect(page.locator('.vp-lifted,.vp-drag-chip')).to_have_count(0)
        assert page.evaluate('visualViewport.scale') == 1
        assert '12:00 AM' not in page.locator('.vp-axis').inner_text()
        assert page.locator('.vp-axis [data-time]:not(:first-child) small').first.inner_text() in ['Sun','Mon','Tue','Wed','Thu','Fri','Sat']
        expect(page.locator('[data-chart-scale="1.25"]')).to_be_hidden()  # Phones pinch instead.
        page.set_viewport_size({"width": 700, "height": 874})
        page.click('[data-chart-scale="1.25"]')
        assert abs(position()[0]/before[0]-1.25)<.03
        page.set_viewport_size({"width": 402, "height": 874})
        page.click('[data-zoom="day"]')
        assert page.locator('.vp-block').first.evaluate("el=>el.querySelector('.vp-bar-content').scrollWidth<=el.clientWidth")
        block = page.locator('.vp-block[data-drag="0"]')
        expect(block.locator('.vp-level[title="Current level"]')).to_have_text('19')
        expect(block.locator('.vp-level-target')).to_have_text('20')
        expect(block.locator('.vp-level-target.vp-level-blue, .vp-level-target.vp-level-gold')).to_have_count(0)
        expect(page.locator('.vp-block[aria-label^="Cannon → 21"] .vp-level-target.vp-level-gold')).to_have_count(2)
        assert block.locator('.vp-art').evaluate('''el=>{
            const icon=el.getBoundingClientRect(), badge=el.querySelector('.vp-level').getBoundingClientRect();
            return Math.abs(icon.width-icon.height)<1 && badge.height<=14 && badge.width*badge.height<icon.width*icon.height*.2;
        }''')
        page.screenshot(path=str(ROOT.parent / 'timeline-icons.png'), full_page=True)
        # Confirm a Dec 24 10:45 AM completion sits between Dec 24 and 25 midnights.
        raw['buildings'].append({'data':1000009,'lvl':19,'timer':int((24*3+11.25)*3600)})
        page.goto('http://127.0.0.1:8795/#/village/import')
        raw['timestamp'] += 1
        raw['buildings'][-1]['timer'] -= 1
        page.fill('#vp-json', json.dumps(raw))
        page.click('[data-v="paste"]')
        expect(page.locator('.vp-hero')).to_contain_text('Town Hall 17')
        page.goto('http://127.0.0.1:8795/#/village/plan/edit')
        page.click('[data-zoom="day"]')
        live = page.locator('.vp-live').filter(has_text='Archer Tower')
        expect(live).to_have_count(1)
        assert live.evaluate('''el=>{
            const day=parseFloat(getComputedStyle(el).getPropertyValue('--day'));
            const end=(new Date('2026-12-24T10:45:00-08:00').getTime()-Date.now())/86400000*day;
            return Math.abs(el.offsetLeft+el.offsetWidth-end)<2;
        }''')
        for pct, day in [(10, "03"), (15, "05"), (20, "08")]:
            page.click('[data-gold-pass="-1"]')
            page.select_option('.vp-gold-pass-form [name="pct"]', str(pct))
            page.select_option('.vp-gold-pass-form [name="repeat"]', 'monthly')
            page.fill('.vp-gold-pass-form [name="start"]', f'2026-12-{day}T07:00')
            page.get_by_role("button", name="Save unlock").click()
            expect(page.locator(".vp-gold-pass")).to_contain_text(f"{pct}% unlock")
        expect(page.locator(".vp-gold-pass")).to_contain_text("20% off new upgrades now")
        gold_pass = page.locator('.vp-gold-pass')
        gold_pass.locator('summary').click()
        expect(gold_pass.locator('.vp-line').first).to_be_hidden()
        expect(gold_pass.get_by_text("20% off new upgrades now")).to_be_visible()
        expect(gold_pass.get_by_role("button", name="+ Unlock")).to_be_visible()
        gold_pass.locator('summary').click()
        expect(gold_pass.get_by_role("button", name="Edit 20% Gold Pass unlock")).to_be_visible()
        page.locator('.vp-block[data-drag="0"]').click()
        expect(page.locator('#vp-inspect')).to_contain_text("Gold Pass 20%")
        page.goto('http://127.0.0.1:8795/#/village')
        expect(page.locator('[data-work-end][data-category="elixir"]')).to_have_attribute(
            "data-timer-end", str(original_end + 1))  # The second export is one second newer.
        page.reload()
        expect(page.locator(".vp-gold-pass")).to_contain_text("Day 8 at 7:00 AM each month")
        page.goto('http://127.0.0.1:8795/#/village/plan/edit')
        page.click('[data-v="builder"]')
        expect(page.locator(".vp-gold-pass")).to_contain_text("20% off new upgrades now")
        page.click('[data-boost="-1"]')
        page.select_option('.vp-boost-form [name="repeat"]', 'daily')
        expect(page.locator('.vp-boost-form [name="start"]')).to_have_value('2026-12-21T07:00')
        page.get_by_role("button", name="Save boost").click()
        expect(page.locator(".vp-boosts")).to_contain_text("Daily at 7:00 AM")
        page.get_by_role("button", name="Edit Clock Tower").click()
        page.select_option('.vp-boost-form [name="repeat"]', '23h')
        page.get_by_role("button", name="Save boost").click()
        expect(page.locator(".vp-boosts")).to_contain_text("Every 23 hours")
        page.click('[data-v="home"]')
        page.click('#vp-pick')
        firespitter = page.locator('[data-option="1000089-0"]')
        giga_bomb = page.locator('[data-option="12000020-0"]')
        expect(firespitter.locator('xpath=ancestor::section[1]/h3')).to_have_text('Defenses')
        expect(giga_bomb.locator('xpath=ancestor::section[1]/h3')).to_have_text('Traps')
        page.click('[data-group-filter="Buildings"]')
        page.click('[data-sub-filter="defenses"]')
        expect(firespitter).to_be_enabled()
        expect(page.locator('[data-option="1000085-0"]')).to_contain_text('Merge')
        expect(giga_bomb).to_have_count(0)
        page.click('[data-group-filter="New"]')
        expect(page.locator('[data-option="1000089-0"] .vp-copy-count')).to_have_text('×2')
        expect(page.locator('[data-option="1000079-0"]')).to_contain_text('Merge')
        for item in [1000084, 1000009, 12000020, 12000002, 12000006]:
            expect(page.locator(f'[data-option="{item}-0"]')).to_be_enabled()
        expect(page.locator('[data-option="1000008-21"]')).to_have_count(0)
        page.click('[data-group-filter="Buildings"]')
        page.click('[data-sub-filter="traps"]')
        expect(firespitter).to_have_count(0)
        giga_bomb.click()
        expect(page.locator('#vp-through')).to_have_value('2')
        page.click('[data-v="queue"]')
        page.click('.vp-pick-done')
        expect(page.locator('.vp-block[aria-label^="Giga Bomb → 2"]')).to_have_count(1)
        page.click('#vp-pick')
        page.click('[data-group-filter="Buildings"]')
        page.click('[data-sub-filter="defenses"]')
        page.click('[data-option="1000085-0"]')
        expect(page.locator('#vp-through')).to_have_value('1')
        page.click('[data-v="queue"]')
        page.click('.vp-pick-done')
        merge = page.locator('.vp-block[aria-label^="Merge Ricochet Cannon"]')
        expect(page.locator('.vp-block.vp-conflict[aria-label^="Merge Ricochet Cannon"]')).to_have_count(1)
        merge.click()
        expect(page.locator('#vp-inspect .vp-warning')).to_contain_text('Needs 2 level 21 non-geared Cannons')
        # Assign the merge to a builder that frees up after both Cannons reach 21; the warning clears.
        conflict = page.locator('.vp-block.vp-conflict[aria-label^="Merge Ricochet Cannon"]')
        lanes = page.locator('#vp-inspect [data-lane] option').count()
        for lane in range(1, lanes):
            page.select_option('#vp-inspect [data-lane]', str(lane))
            page.wait_for_timeout(150)
            if not conflict.count(): break
            merge.click()
        expect(conflict).to_have_count(0)
        expect(merge).to_have_count(1)
        page.reload()
        expect(merge).to_have_count(1)
        expect(page.locator('.vp-block.vp-conflict[aria-label^="Merge Ricochet Cannon"]')).to_have_count(0)
        # A Town Hall upgrade warns about what the game wants placed first, and opens the next hall's upgrades.
        def pick(option, group):
            page.click('#vp-pick')
            page.click(f'[data-group-filter="{group}"]')
            page.click(f'[data-option="{option}"]')
        page.click('#vp-pick')
        expect(page.locator('[data-group-filter="After TH18"]')).to_have_count(0)
        page.keyboard.press('Escape')
        pick('1000001-17', 'Buildings')
        page.click('[data-v="queue"]')
        page.click('.vp-pick-done')
        hall = page.locator('.vp-block.vp-conflict[aria-label^="Town Hall → 18"]')
        expect(hall).to_have_count(1)
        hall.click()
        expect(page.locator('#vp-inspect .vp-warning')).to_have_text(['Place first', 'Upgrade first'])
        # The level sits in the picture's corner instead of covering it, and a short list says what it shows.
        need = page.locator('#vp-inspect .vp-needed').last.locator('button').first
        badge, art = (need.locator(x).bounding_box() for x in ('.vp-level', '.vp-art-image'))
        assert badge['width'] < art['width'] * .6 and badge['height'] < art['height'] * .6, (badge, art)
        expect(page.locator('#vp-inspect .vp-named button > span:last-child')).to_have_text(
            page.locator('#vp-inspect .vp-named button').evaluate_all("e => e.map(x => x.title.replace(' level', '').replace(/ ×.*/, ''))"))
        assert page.locator('#vp-inspect .vp-named button').count()
        missing = page.get_by_role('button', name='Firespitter ×2', exact=True)
        expect(missing).to_be_visible()
        # A missing building opens the picker with it chosen.
        missing.click()
        expect(page.locator('#vp-pick-foot strong')).to_have_text('Firespitter')
        page.keyboard.press('Escape')
        # The details stand in for the Add button until they are closed.
        expect(page.locator('#vp-pick')).to_be_hidden()
        page.keyboard.press('Escape')
        expect(page.locator('#vp-inspect')).to_be_hidden()
        page.click('[data-show-conflict]')
        expect(hall).to_have_attribute('aria-pressed', 'true')
        page.click('[data-close-card]')
        page.click('#vp-pick')
        expect(page.locator('[data-group-filter="After TH18"]')).to_have_count(0)
        tower = page.locator('[data-option="1000086-0"]')
        expect(tower).to_contain_text('After TH18')
        page.click('[data-group-filter="New"]')
        expect(tower).to_be_enabled()
        page.click('[data-group-filter="Buildings"]')
        page.click('[data-sub-filter="defenses"]')
        expect(tower).to_contain_text('After TH18')
        tower.click()
        expect(page.locator('#vp-through option').first).to_have_text('Place · Lv 1 · after TH18')
        page.click('[data-v="queue"]')
        page.click('.vp-pick-done')
        expect(page.locator('.vp-block[aria-label^="Revenge Tower → 1"]')).to_have_count(1)
        times = page.evaluate("""() => ['Town Hall → 18', 'Revenge Tower → 1'].map(name => {
            const b = [...document.querySelectorAll('.vp-block')].find(b => b.getAttribute('aria-label').startsWith(name));
            const left = b.getBoundingClientRect(); return [left.left, left.right]; })""")
        assert times[1][0] >= times[0][1] - 1, times
        hall.click()
        page.click('#vp-inspect [data-v="remove"]')
        expect(page.locator('.vp-impact')).to_contain_text('Revenge Tower → 1')
        expect(page.locator('.vp-impact')).to_contain_text('Needs Town Hall 18')
        page.get_by_role('button', name='Cancel').click()
        expect(hall).to_have_attribute('aria-pressed', 'true')
        page.click('#vp-inspect [data-v="remove"]')
        page.click('.vp-confirm')
        expect(page.locator('.vp-block[aria-label^="Revenge Tower"]')).to_have_count(0)
        expect(page.locator('.vp-stuck')).to_contain_text('Revenge Tower')
        page.reload()
        expect(page.locator('.vp-stuck')).to_contain_text('Needs Town Hall 18')
        page.click('.vp-stuck [data-need]')
        expect(page.locator('#vp-pick-foot strong')).to_have_text('Town Hall')
        page.click('[data-v="queue"]')
        page.click('.vp-pick-done')
        expect(page.locator('.vp-stuck')).to_have_count(0)
        expect(page.locator('.vp-block[aria-label^="Revenge Tower → 1"]')).to_have_count(1)
        # Steppers and the level menu agree, and three ore costs fit beside them.
        page.click('#vp-pick')
        page.fill('#vp-find', 'rage vial')
        foot = page.locator('#vp-pick-foot')
        expect(page.locator('[data-step="-1"]')).to_be_disabled()
        page.click('[data-step="1"]')
        expect(page.locator('#vp-through')).to_have_value('13')
        expect(foot.locator('.vp-over .vp-level')).to_have_text('13')
        page.click('[data-step="-1"]')
        expect(page.locator('#vp-through')).to_have_value('12')
        page.select_option('#vp-through', '18')
        expect(foot.locator('.vp-over .vp-level')).to_have_text('18')
        assert foot.locator('.vp-game-cost').count() >= 2
        for width in [320, 360, 402, 1280]:
            page.set_viewport_size({"width": width, "height": 874})
            assert foot.evaluate('''el => {
                const box = el.getBoundingClientRect(), parts = [...el.children].map(c => c.getBoundingClientRect()).filter(r => r.width);
                const costs = [...el.querySelectorAll('.vp-game-cost')].map(c => c.getBoundingClientRect().right);
                return parts.every((r, i) => r.right <= box.right && (!i || r.left >= parts[i-1].right - 1)) &&
                    Math.max(...costs) <= el.querySelector('.vp-step').getBoundingClientRect().left;
            }'''), width
        page.set_viewport_size({"width": 402, "height": 874})
        page.click(".vp-pick-done")
        # The + after a bar offers its next level and sends it to the same builder.
        page.click('[data-zoom="fit"]')
        lane = page.locator('[data-track]').filter(has=page.locator('.vp-live[aria-label^="Archer Tower → 20"]'))
        planned = lane.locator('[data-drag]').count()
        lane.locator('.vp-live').click()
        page.click('[data-insert=after]')
        expect(foot).to_contain_text('Archer Tower')
        expect(foot).to_contain_text(lane.locator('.vp-label b').inner_text())
        expect(page.locator('#vp-through')).to_have_value('21')
        page.click('[data-v="queue"]')
        page.click('.vp-pick-done')
        expect(lane.locator('[data-drag][aria-label^="Archer Tower → 21"]')).to_have_count(1)
        expect(lane.locator('[data-drag]')).to_have_count(planned + 1)
        page.click('[data-close-card]')  # The new bar is selected.
        # Details and page fit at every width, with every control in reach.
        for width in [320, 360, 402, 768, 1280]:
            page.set_viewport_size({"width": width, "height": 874})
            page.locator('.vp-block[data-drag]').first.click()
            assert page.evaluate("document.documentElement.scrollWidth<=innerWidth"), width
            for control in page.locator('#vp-inspect button').all():
                box = control.bounding_box()
                assert box['x'] >= 0 and box['x'] + box['width'] <= width and box['height'] >= 30, (width, box)
            page.click('[data-close-card]')
        assert not errors, errors
        browser.close()
        print('Cards, timeline, scheduled boosts, Gold Pass, shop purchases, merge and Town Hall warnings, next-hall upgrades, resources and bar details passed')
finally:
    server.shutdown()
