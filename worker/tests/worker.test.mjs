import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { dispatch, protect, validHook, pending } from "../notifications.js";
import worker from "../index.js";
import catalog from "../../clash/data/planner.json" with { type: "json" };

// Node 24 test shim. workerd supports the typed array methods directly.
Uint8Array.fromBase64 ??= (x) => new Uint8Array(Buffer.from(x, "base64"));
Uint8Array.prototype.toBase64 ??= function () {
  return Buffer.from(this).toString("base64");
};
const M = globalThis.VillageModel,
  site = "https://chasemsutton.github.io";
const hook = "https://discord.com/api/webhooks/" + "1".repeat(18) + "/" + "x".repeat(55);
const second = () => Math.floor(Date.now() / 1000);
function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
  const env = {
    SITE: site,
    HOOK_KEY: crypto.getRandomValues(new Uint8Array(32)).toBase64(),
    DB: {
      prepare: (s) => ({
        bind: (...args) => ({
          first: () => db.prepare(s).get(...args),
          all: () => ({ results: db.prepare(s).all(...args) }),
          run: () => ({ meta: db.prepare(s).run(...args) }),
        }),
      }),
      batch: (qs) => qs.map((q) => q.run()),
    },
  };
  async function session(owner) {
    db.prepare("INSERT INTO accounts(id,credential,public_key,counter) VALUES(?,?,?,0)").run(
      owner,
      owner,
      "key",
    );
    const digest = new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(owner)),
    ).toBase64();
    db.prepare("INSERT INTO sessions VALUES(?,?,?)").run(digest, owner, second() + 600);
  }
  async function post(path, body = {}, token = "a", status = 200, origin = site) {
    const result = await worker.fetch(
      new Request("https://example.com/" + path, {
        method: "POST",
        headers: {
          Origin: origin,
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
      }),
      env,
    );
    assert.equal(result.status, status, path);
    if (status === 403) return;
    return result.json();
  }
  return { db, env, session, post };
}
const village = () => ({
  tag: "#TEST",
  timestamp: second(),
  buildings: [
    { data: 1000001, lvl: 12 },
    { data: 1000008, lvl: 14, timer: 90 },
  ],
});
test("dashboard count, repeated upgrades, quantity reconciliation and validation", () => {
  const raw = M.demo(),
    rows = M.inventory(M.check(raw), catalog),
    r = rows.find((x) => x.id === 1000008);
  const plan = [];
  for (let i = 0; i < 4; i++) plan.push(M.candidate(rows, plan, r));
  assert.equal(M.candidate(rows, plan, r), null);
  M.remove(plan, 1);
  assert.deepEqual(
    plan.map((g) => g.quantity),
    [2, 3, 4],
  );
  raw.buildings[1].cnt--;
  raw.buildings.push({ data: r.id, lvl: 15, timer: 120 });
  assert.equal(M.progress(M.inventory(raw, catalog), plan[0]).status, "In progress");
  raw.buildings.at(-1).lvl++;
  delete raw.buildings.at(-1).timer;
  assert.equal(M.progress(M.inventory(raw, catalog), plan[0]).status, "Complete");
  assert.throws(() => M.check({ ...raw, tag: "<script>" }));
  assert.throws(() => M.check({ ...raw, buildings: [] }));
  assert.equal(pending(raw, raw.timestamp).length, 4);
});
test("reject plain HTTP on a live deployment and allow local development", async () => {
  const { env } = setup();
  const request = new Request("http://127.0.0.1:8793/health");
  assert.equal((await worker.fetch(request, env)).status, 403);
  assert.equal((await worker.fetch(request, { ...env, SITE: "http://localhost:8792" })).status, 200);
});
test("sync keeps lane selections and prerequisites and rejects invalid builder slots", async () => {
  const { post, session } = setup();
  await session("a");
  const raw = village();
  const plan = [
    { id:1000008, target:16, quantity:1, builder:false, lane:3 },
    { id:1000008, target:17, quantity:1, builder:false, lane:2, source:1 },
  ];
  const body = { tag: raw.tag, rev:0, exports:[raw], plan };
  const result = await post("sync", body);
  assert.deepEqual((await post("pull", {tag: raw.tag})).plan, plan);
  await post("sync", {...body, rev:result.rev, plan:[{...plan[0],lane:7}]}, "a", 400);
});
test("plan settings survive uploads and older clients, and invalid entries cannot replace them", async () => {
  const { post, session } = setup();
  await session("a");
  const raw = village(), tag = raw.tag;
  const { key } = await post("token");
  await post("v1/exports", raw, key);
  const before = await post("pull", {tag});
  assert.deepEqual(before.events, []);
  assert.deepEqual(before.boosts, []);
  const events = [{name:"War", start:1700000000, end:1700086400, ids:[28000000,73000003], builder:false}];
  const boosts = [{type:"tower", start:1700000000, count:1, repeat:"daily", zone:"America/Los_Angeles"}];
  const goldPass = [{pct:10, start:1700000000, repeat:"monthly", zone:"America/Los_Angeles"}];
  const body = {tag, exports:[raw], plan:[], rev:before.rev};
  const journey = {log:[{id:28000000, builder:false, target:50, end:1700000000, start:1699000000, lane:2, planned:1}],
    chapters:[{builder:false, name:"TH17 plan", hall:17, start:1690000000, end:1700000000, done:9, planned:4}], starts:[1700000500,0]};
  const {rev} = await post("sync", {...body, events, boosts, goldPass, journey});
  await post("sync", {...body, rev, journey:{log:[{id:1}]}}, "a", 400);
  await post("sync", {...body, rev, events:[{...events[0],end:1}]}, "a", 400);
  await post("sync", {...body, rev, boosts:[{...boosts[0],count:2}]}, "a", 400);
  await post("sync", {...body, rev, goldPass:[{...goldPass[0],pct:30}]}, "a", 400);
  await post("sync", {...body, rev});
  await post("v1/exports",raw,key);
  const after = await post("pull", {tag});
  assert.deepEqual(after.events, events);
  assert.deepEqual(after.boosts, boosts);
  assert.deepEqual(after.goldPass, goldPass);
  assert.deepEqual(after.journey, journey);
  await post("sync", {...body, rev:after.rev, events:[], boosts:[], goldPass:[]});
  const cleared = await post("pull", {tag});
  assert.deepEqual(cleared.events, []);
  assert.deepEqual(cleared.boosts, []);
  assert.deepEqual(cleared.goldPass, []);
});
test("account isolation, scope and quota", async () => {
  const { post, session } = setup();
  await session("a");
  await session("b");
  const raw = village(),
    { key } = await post("token");
  await post("v1/exports", raw, key);
  await post("pull", { tag: raw.tag }, "b", 404);
  await post("pull", { tag: raw.tag }, key, 401);
  await post("account", {}, "a", 403, "https://example.com");
  await post("sync", { tag: raw.tag, rev: 0, exports: [raw], plan: [] }, "a", 409);
  for (let i = 1; i < 24; i++) await post("v1/exports", raw, key);
  await post("v1/exports", raw, key, 429);
  assert.equal((await post("pull", { tag: raw.tag })).exports.length, 1);
  for (let i = 0; i < 4; i++) await post("v1/exports", { ...raw, tag: "#ALT" + i }, key);
  await post("v1/exports", { ...raw, tag: "#LAST" }, key, 409);
});
test("Discord allowlist, encrypted storage, rescheduling, retry and one delivery", async () => {
  const { post, session, db, env } = setup();
  await session("a");
  assert(!validHook(hook + "?redirect=1"));
  await post("webhook", { url: "http://localhost" }, "a", 400);
  await post("webhook", { url: hook });
  assert(!db.prepare("SELECT webhook FROM accounts").get().webhook.includes(hook));
  const raw = village(),
    { key } = await post("token");
  await post("v1/exports", raw, key);
  raw.timestamp++;
  raw.buildings[1].timer = 240;
  await post("v1/exports", raw, key);
  const sent = [];
  const fake = async (url, options) => {
    assert.equal(url, hook);
    sent.push(JSON.parse(options.body));
    return { ok: true };
  };
  await dispatch(env, raw.timestamp + 91, fake);
  assert.equal(sent.length, 0);
  await dispatch(env, raw.timestamp + 240, async () => ({ ok: false }));
  await dispatch(env, raw.timestamp + 241, fake);
  assert.equal(sent.length, 0);
  await Promise.all([dispatch(env, raw.timestamp + 400, fake), dispatch(env, raw.timestamp + 400, fake)]);
  await dispatch(env, raw.timestamp + 800, fake);
  assert.equal(sent.length, 1);
  assert.match(sent[0].content, /Cannon/);
  assert.deepEqual(sent[0].allowed_mentions.parse, []);
  raw.timestamp++;
  await post("v1/exports", raw, key);
  raw.timestamp++;
  delete raw.buildings[1].timer;
  await post("v1/exports", raw, key);
  await dispatch(env, raw.timestamp + 500, fake);
  assert.equal(sent.length, 1);
  await post("webhook", { url: "" });
  assert.equal(db.prepare("SELECT webhook FROM accounts").get().webhook, null);
});
