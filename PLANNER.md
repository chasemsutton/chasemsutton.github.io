# Clash Reference planner preview

The personal GitHub Pages site opens ClashPlan at `/clash/` or `/clash/#/village`. First-time visitors can sign in, import a village or try the sample. Returning visitors see the locally saved village. Reference opens the catalog at `/clash/#/` and Settings controls the shared Gold Pass and event discounts. This preview uses the public reference release `9f350f1`. The planner has no PC automation, production credentials or private village data.

## Browser storage

The planner stores exports and plans by tag in IndexedDB. Select Import to download or restore a single-village backup. Backups contain game data and plans, so keep them private. Import merges timestamps and restores the backed-up plan. Newer timestamps win and a duplicate cannot replace an existing snapshot. Timers are estimates. Costs apply the reference page's Gold Pass and event settings. Eligibility checks hall caps only. Only owned items with a reference mapping count toward completion.

The accountless planner works without a Worker. Signing out of cloud sync leaves local history on the device. Use Import → Remove from device on a shared browser. The main site and preview have separate browser storage and passkeys.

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

## Preview deployment

Keep real credentials out of this public Pages repository. The checked-in Worker config has a placeholder D1 ID. Create a separate D1 database named clashref-planner-preview and put its ID into an ignored copy of wrangler.jsonc named wrangler.live.jsonc. Use that config with `--config wrangler.live.jsonc` for every live command. Apply schema.sql with `wrangler d1 execute clashref-planner-preview --remote --file schema.sql`. Set HOOK_KEY through Wrangler secrets using 32 random bytes encoded as base64. Retain that key across deployments. Deploy the Worker and verify /health before setting PREVIEW_API in clash/cloud.js to its HTTPS origin. Bump cloud.js in the HTML and the service worker cache version. No custom domain or DNS changes are required.

Sync is explicit. Save sends the latest 30 exports and current plan. Load merges exports and replaces the local plan. Revision conflicts stop a write. Back up before choosing a version. Limits are 25 accounts on the preview, 5 villages per account, 900 KB of snapshots per cloud village and 24 API uploads per village per UTC day. Accounts use a single discoverable passkey with user verification. Losing the passkey may lose cloud access. Use a synced passkey and keep backups.

POST raw game JSON to `/v1/exports` using `Content-Type: application/json` and `Authorization: Bearer <upload token>`. Generate or revoke that upload-only token in Sync. It cannot read the account or modify the plan. Uploads do not confirm ownership of an in-game tag. Villages are isolated by account.

Reminders are opt-in, restricted to Discord webhook URLs and sent from a shared minute cron. Enabling sends future estimated completions to the selected channel. The webhook is encrypted with HOOK_KEY. New exports replace pending timers. Retries are bounded, delivery can be delayed or duplicated after interruption, and events over an hour late are discarded. No message is sent on signup.

## Promotion after review

Port the planner files, reference integration points and catalog builder onto the latest main reference site. Regenerate the catalog from its current manifest and include the new JS and CSS in the Pages workflow's allowlist. Do not publish to the main site until the owner approves.

The existing Worker and D1 database can be promoted together. Preserve HOOK_KEY, the upload endpoint and the single reminder schedule. Before switching, support linking a main-site passkey from an authenticated preview session and verify the new sign-in. The current schema stores only one credential per account and the Worker accepts only the preview origin. Use an explicit origin allowlist during migration and bind each challenge to its intended origin and RP ID. Provide backup import for local history because browser storage is separate on each host. After migration, isolate ongoing preview development from live data with a separate test deployment.
