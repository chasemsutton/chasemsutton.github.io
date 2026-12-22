# Clash Reference planner preview

The personal GitHub Pages site opens ClashPlan at `/clash/` or `/clash/#/village`. First-time visitors can sign in, import a village or try the sample. Returning visitors see the locally saved village. Reference opens the catalog at `/clash/#/` and Settings controls the shared Gold Pass and event discounts. This preview uses the public reference release `9f350f1`. The planner has no PC automation, production credentials or private village data.

## Browser storage

The planner stores exports and plans by tag in IndexedDB. Select Import to download or restore a single-village backup. Backups contain game data and plans, so keep them private. Import merges timestamps and restores the backed-up plan. Newer timestamps win and a duplicate cannot replace an existing snapshot. Timers are estimates. Costs apply Gold Pass and event discounts. Only owned items with a reference mapping count toward completion.

The accountless planner works without a Worker. Signing out of cloud sync leaves local history on the device. Use Import → Remove from device on a shared browser. The main site and preview have separate browser storage and passkeys.

## Overview

Running builder upgrades use a two-column card grid, with Laboratory/Star Lab and Pet House research in a separate row below. Each card has an estimated progress bar based on its exported finish time and the current reference duration, adjusted for discounts. Countdown text is white for longer work, green below 48 hours, and gold when the finish falls on the device's current calendar day. Each card shows the current upgrade, the next one planned on the same builder, Laboratory or Pet House, and the finish time: weekday and time within six days, with the date added after that. With nothing planned, **Plan next** opens the picker for that builder.

The next upgrade's price, from the plan, sits under its name. When a timer ends, the card turns gold and offers **Start** for the next planned upgrade, with the price on the button. Start marks the finished upgrade as done and runs the next one from that moment, using its planned duration. The message has an Undo button, and selecting the running bar in My plan offers **Undo start** later. Started upgrades are stored on the device and in backups, apart from the exports, and are dropped once a newer export is imported. Sync and Discord reminders don't include them.

Each owned helper has its own cooldown card, even when multiple helpers share a deadline. Zero or absent cooldowns show Available; elapsed cooldowns turn the border gold without reloading. Helper bars use Supercell's 23-hour workday. Up next uses the same consecutive-equipment grouping and summed ore costs as My plan.

Helper identities and local portraits come from ClashKingAssets at the revision in `scripts/planner-sources.json`. Helper levels, gem costs and Town Hall caps come from Reference's Helpers category, so the picker offers helper upgrades as instant work. Equipment index 62 is Shield Brooch, confirmed by the [19.32.20 game-file record](https://github.com/Sir-Teo/web-coc/blob/080e86c57a3bf3ce303c3d862ca96cffde094b34/reference/equipment/shield-brooch-19.json). Its icon comes from the [November game-data report](https://github.com/NotAmti/Clash-of-Clans-Datamine/blob/763a08aa9cab2aba52a522e7ccaf192b9b2379b8/reports/2026-11-16_0f8af5ebc59d.md). It displays Reference data pending until the shared reference release supplies its upgrade table.

## Plan progress and history

My plan has two views. **Progress** opens first once a plan exists, and **Edit plan** holds the draggable timeline, the picker, resources, boosts and Gold Pass. Both share one row with the Home/Builder switch and an Import button. The row shows the export time when there is room; otherwise the note at the end of Edit plan has it.

Progress counts every upgrade finished since the plan's first upgrade was added, planned or not, plus running and planned work. An unplanned batch of walls counts once. The timeline merges consecutive levels or copies of one item on the same row. Its date slider moves the bars, goals, percentage and village summary to any day of the plan. Walls, equipment and helpers have no timer, so they are spread evenly up to the finish date. Goals list one row per item with a segment per upgrade.

`clash/journey.js` works out finished upgrades by comparing saved exports. An upgrade seen running keeps its timer's finish. One that started and finished between two exports, or ended early, shows that window instead. Unlocks and sections missing from an older export don't count. Exports don't identify builders, so rows use the planner's numbers when known and free time otherwise. Each village stores the result in `journey` (finished upgrades, finished plans and plan start times), and it travels in backups. Plans saved before this feature count from the first saved export.

When an import completes every planned upgrade, the plan moves to Finished plans, where it can be renamed or deleted. History lists all finished upgrades.

Sync sends the newest 1,000 finished upgrades, along with finished plans and plan start times. Loading keeps older entries already on the device.

## Builder schedule

The picker and Upgrades share game-style artwork: black current-level squares at bottom left and a blue hall-cap square at bottom right, gold when that cap is the maximum in Reference. Equipment uses the reference hero and rarity metadata, with labeled sections, two rows per hero and independent horizontal scrolling. Both use the same filters: Buildings, Lab (Star Lab in Builder Base) and Heroes, each with a second row of sub-category chips, plus New in the picker when the hall has new purchases or merges. A planned or running hall upgrade adds an **After TH18** group (see below). Buildings lists Defenses, Traps, Army, Resource, Walls, Town Hall, Crafted, Supercharges and Helpers in that order; Lab lists Elixir and Dark Troops, Super Troops, Elixir and Dark Spells, Sieges and Squads; Heroes lists Heroes, Equipment and Pets. New comes last. Maxed and fully queued copies are hidden behind a **Show maxed or queued** button (**Show at cap** in Upgrades) until you search, and then appear disabled at the end, labeled with their queued cap. Items without upgrade levels, such as B.O.B's Hut and the Helper Hut, are left out of the picker. The picker defaults to three columns on phones and puts search beside its close button. Upgrades shows space-separated costs with resource icons and keeps reference discounts applied.

Timeline bars show the starting icon/level, an arrow and the target-level square when space allows. Narrow bars retain the icon or target number; tapping always opens full details. Calendar-day gridlines mark local midnight, including daylight-saving transitions. Labels, gridlines, events and upgrade positions use the same timestamp scale. Now has its own label. The timeline’s header shows when all scheduled work finishes, and a red count that jumps to the first conflict. Each row shows the date it is free after. Phones pinch to zoom; wider screens also get − and + buttons.

In Edit plan, **+ Add upgrade** and the event button follow the bottom of the screen while the timeline is in view. The picker opens with groups or search with reference shorthand. Its foot shows the chosen upgrade, the last level to queue with − and + (tap the level for the full list), and the summed cost and time. Something on show is always chosen, and Enter in the search box moves to Add. The picker includes copies due from timers and existing plans. New work uses the earliest available builder. A later level of the same upgrade stays on the builder doing the level before it, including one already in progress, when that builder can start it just as early. Select a bar to replace the bottom buttons with its details: dates, cost, builder, removal and anything it is waiting for. Its **+** opens the picker at that upgrade’s next level and sends what you add to the same builder, which the picker’s foot names. Pictures of missing buildings open the picker with that building chosen. Close the details with ×, Escape or another tap on the bar. Finished work is teal, running work is solid gold and planned work is outlined. Scroll left of Now for up to 90 days of finished upgrades. Hold an outlined or red planned bar for half a second to move it between builders or change priority. While held, the upgrade shows as just its icon with the current level, with a pointer at the drop point; it turns gray where it can't go. Dropping between two bars tries placing it right after the earlier bar and right before the later one, and keeps whichever starts closest to the end of the earlier bar on the chosen builder. Auto-assigned neighbors on either side are kept on that builder so the gap holds. Finger gaps between rows snap to the nearest row. The marker previews the start after timers and prerequisites, and release uses the slot the marker was showing. Research and pets stay on their own tracks. Scroll sideways in any zoom to see later dates. Fit scales to the scheduled work.

The picker’s **New** filter includes remaining shop copies at the current hall. Instant purchases default to planning through level 2 when available, and their placement cost is included. Merge warnings turn the bar red when the required levels or geared-up defenses are missing at the scheduled start. Each valid merge consumes its ingredients for later merges. The placement limits and recipes come from `scripts/planner-shop.json` and use Reference’s costs and times.

A hall upgrade’s bar turns red when the game would refuse it at the planned start, and lists what is missing. Everything the current hall allows must have been placed, including walls, traps and merges (starting a building is enough). The Clan Castle, Builder’s Huts and B.O.B’s Hut are exempt. Walls, the Helper Hut, the Crafting Station and Builder Base’s camps, Clock Tower and O.T.T.O’s Outpost can’t be planned as new copies, so they are checked against the latest export, and only for the current hall. Hero Hall must have finished the level that unlocks the hall’s newest hero, and Town Hall 16 also needs a level 7 Eagle Artillery. These rules follow the wiki’s [Town Hall](https://clashofclans.fandom.com/wiki/Town_Hall) and [Hero Hall](https://clashofclans.fandom.com/wiki/Hero_Hall) pages and the [minimum requirements list](https://clashofclans.fandom.com/wiki/User_blog:Yehor4k2007/Required_Upgrades_for_each_Town_Hall_Level_(Minimal_Requirements_to_upgrade_a_Town_Hall)), read Dec 22, 2026. Hero banners aren’t in the export, so they aren’t checked.

Once a hall upgrade is planned or running, levels, copies, merges, troops, spells and pets that hall unlocks can be planned too. They sit in their own **After TH18** group so the other groups stay short, and never start before that hall finishes. Work that also needs a Laboratory, Hero Hall, Pet House or Blacksmith level waits for it when it is planned, and turns red when it isn’t. Removing the hall upgrade removes the work that depends on it, after a confirmation.

**Resources** sits under the timeline. Today, Tomorrow or 1 week sets the amounts on the left, and the right shows the whole plan. An upgrade’s full cost counts on the day it is scheduled to start, with that day’s Gold Pass savings. Today is what is left of today, Tomorrow only tomorrow, and 1 week today plus the next six days. Running upgrades are already paid for, so they aren’t counted. Walls, equipment and other upgrades without a timer count as soon as they can start.

Use the event button to mark a time window and select heroes or pets to keep available. Times display in the device's local time zone. Overlapping jobs turn red and keep their scheduled dates. Use Events to jump to a window, edit it or delete it. Events belong to one village and base and travel with the plan in backups and explicit Sync. Each village can save up to 100 events.

Use **+ Boost** on Overview or My plan to enter a Builder, Research, Pet or Clock Tower Potion, or a regular Clock Tower activation in Builder Base. Pick Now or a date and time, then choose Once, Daily or Every 23 hours. Daily uses keep the chosen local time in their saved time zone. Every 23 hours uses a rolling interval. Multiple potions extend the boost duration at the same speed.

Scheduled boosts change running and queued upgrade estimates in the planner. The forecast treats the latest export's timers as work remaining at that timestamp and assumes each planned use happens as scheduled. Regular Clock Tower activations use its exported level and respect the known cooldown. Reimport after changes in the game. Boosts travel in backups and Sync. Discord reminders continue to use exported timers.

Use **+ Unlock** in the Gold Pass panel to schedule 10%, 15% or 20% savings once or every month. Monthly unlocks use the chosen day and time in their saved time zone. Short months use the final day. Tiers reset at 08:00 UTC on the first, and the highest tier unlocked that season sets the cost and duration for each new upgrade at its scheduled start. Imported upgrades keep their exported timers. Gold Pass schedules travel in backups and Sync. Villages without a schedule use the Gold Pass setting from Reference for the current season.

Equipment has a separate list. Consecutive levels of the same item share one card with summed ore costs. Hold the card for half a second to reorder it, or focus it and press an arrow key. Other upgrades includes instant and blocked entries. Removing a prerequisite asks before removing linked future levels. Invalid higher-level Builder Base camp goals are discarded when read.

Queued work starts from the current time. Builder numbers are planning slots assigned in order of availability, since exports do not identify individual builders. An upgrade still running after an import keeps its number, and a finished one holds its number until then. Home uses Builder’s Huts and B.O.B’s Hut, with five regular slots assumed when hut data is absent. Builder Base uses the Master Builder, O.T.T.O from BH6 and B.O.T.O’s Shack. Research and pets have separate queues. Instant upgrades add cost without reserving a duration. The forecast checks prior levels, hall caps, shop merge ingredients, hall upgrade requirements, and the Laboratory, Hero Hall, Pet House, Blacksmith and Star Laboratory levels in Reference. It assumes sufficient resources. It does not start upgrades or schedule alerts for hypothetical work.

## Development

Run `python scripts/planner-catalog.py` to generate `clash/data/planner.json` using the pinned game sources. An optional checkout path supplies its .game-data cache. The main reference repository's game-data-manifest.json takes precedence when present.

From worker/ with Node 24 installed, run

```sh
npm ci
npm test
npx wrangler d1 execute clashref-planner-preview --local --file schema.sql
npx wrangler dev --local --port 8793 --var SITE:http://localhost:8792 --test-scheduled
```

From the repository root, run `python scripts/test-planner.py` with Python Playwright and Chrome. The test uses a loopback-only server, a throwaway browser profile, a virtual passkey and synthetic exports. Optional LOCAL_SNAPSHOTS points at a local collector SQLite database for extra browser-only tests. The Discord tests use an injected fake sender. Never use a real Discord webhook for a test.

`python scripts/test-overview.py` independently checks the two-column overview, local-midnight timer colors, live helper readiness, the next upgrade with Start and Undo, grouped equipment, category sizing under scrolling, and offline helper portraits. It requires no Worker.

`python scripts/test-progress.py` checks progress, the date slider, goals, the timeline's past, dragging, history, finished plans and backups. It requires no Worker.

`python scripts/test-picker.py` checks hero sections, two-row rails, rarity colors, current/cap badges, game-style costs, fully queued Cannon copies, timeline icons, calendar-date alignment, the resources panel, bar details and the picker’s level controls at phone and desktop sizes. It requires no Worker and uses synthetic data.

## Preview deployment

Keep real credentials out of this public Pages repository. The checked-in Worker config has a placeholder D1 ID. Create a separate D1 database named clashref-planner-preview and put its ID into an ignored copy of wrangler.jsonc named wrangler.live.jsonc. Use that config with `--config wrangler.live.jsonc` for every live command. Apply schema.sql with `wrangler d1 execute clashref-planner-preview --remote --file schema.sql`. Set HOOK_KEY through Wrangler secrets using 32 random bytes encoded as base64. Retain that key across deployments. Deploy the Worker and verify /health before setting PREVIEW_API in clash/cloud.js to its HTTPS origin. Bump cloud.js in the HTML and the service worker cache version. No custom domain or DNS changes are required.

Sync is explicit. Save sends the latest 30 exports and current plan. Load merges exports and replaces the local plan. Revision conflicts stop a write. Back up before choosing a version. Limits are 25 accounts on the preview, 5 villages per account, 900 KB of snapshots per cloud village and 24 API uploads per village per UTC day. Accounts use a single discoverable passkey with user verification. Losing the passkey may lose cloud access. Use a synced passkey and keep backups.

POST raw game JSON to `/v1/exports` using `Content-Type: application/json` and `Authorization: Bearer <upload token>`. Generate or revoke that upload-only token in Sync. It cannot read the account or modify the plan. Uploads do not confirm ownership of an in-game tag. Villages are isolated by account.

Reminders are opt-in, restricted to Discord webhook URLs and sent from a shared minute cron. Enabling sends future estimated completions to the selected channel. The webhook is encrypted with HOOK_KEY. New exports replace pending timers. Retries are bounded, delivery can be delayed or duplicated after interruption, and events over an hour late are discarded. No message is sent on signup.

## Promotion after review

Port the planner files, reference integration points and catalog builder onto the latest main reference site. Regenerate the catalog from its current manifest and include the new JS and CSS in the Pages workflow's allowlist. Do not publish to the main site until the owner approves.

The existing Worker and D1 database can be promoted together. Preserve HOOK_KEY, the upload endpoint and the single reminder schedule. Before switching, support linking a main-site passkey from an authenticated preview session and verify the new sign-in. The current schema stores only one credential per account and the Worker accepts only the preview origin. Use an explicit origin allowlist during migration and bind each challenge to its intended origin and RP ID. Provide backup import for local history because browser storage is separate on each host. After migration, isolate ongoing preview development from live data with a separate test deployment.
