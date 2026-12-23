import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { checkSettings, describe, destination, dispatch, queue, sign, upcoming } from "../notifications.js";
import worker, { fileUploads } from "../index.js";
import catalog from "../../clash/data/planner.json" with { type: "json" };

// Node 24 test shim. workerd supports the typed array methods directly.
Uint8Array.fromBase64 ??= (x) => new Uint8Array(Buffer.from(x, "base64"));
Uint8Array.prototype.toBase64 ??= function () {
  return Buffer.from(this).toString("base64");
};
const M = globalThis.VillageModel,
  H = globalThis.VillageHistory,
  A = globalThis.VillageArchive,
  B = globalThis.BuilderSchedule,
  site = "https://chasemsutton.github.io";
const hook = "https://discord.com/api/webhooks/" + "1".repeat(18) + "/" + "x".repeat(55);
const second = () => Math.floor(Date.now() / 1000);
function setup() {
  const db = new DatabaseSync(":memory:");
  db.exec(readFileSync(new URL("../schema.sql", import.meta.url), "utf8"));
  const env = {
    SITES: site + " https://planner.example",
    HOOK_KEY: crypto.getRandomValues(new Uint8Array(32)).toBase64(),
    DB: {
      prepare: (s) => ({
        bind: (...args) => ({
          first: () => db.prepare(s).get(...args),
          all: () => ({ results: db.prepare(s).all(...args) }),
          run: () => ({ meta: db.prepare(s).run(...args) }),
        }),
      }),
      batch: (qs) => qs.map((q) => q.all()),
    },
  };
  async function session(owner) {
    db.prepare("INSERT INTO accounts(id) VALUES(?)").run(owner);
    db.prepare("INSERT INTO passkeys VALUES(?,?,'planner.example','Phone','key',0,?)").run(owner + "-key", owner, second());
    const digest = new Uint8Array(
      await crypto.subtle.digest("SHA-256", new TextEncoder().encode(owner)),
    ).toBase64();
    db.prepare("INSERT INTO sessions VALUES(?,?,?,?)").run(digest, owner, second() + 600, owner + "-key");
  }
  async function post(path, body = {}, token = "a", status = 200, origin = site) {
    if (["pull", "sync", "months"].includes(path)) body = { format: 2, ...body };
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
// What a browser sends: the newest export, and each month packed.
const upload = async (...exports) => ({
  latest: M.merge(exports)[0],
  months: await Promise.all([...A.file(exports, [])].map(async ([month, m]) =>
    ({ month, count: H.times(m.exports).length, log: await A.seal(m.log), exports: await A.seal(m.exports) }))),
});
// Every saved export and finished upgrade, as a browser that opens all months sees them.
async function everything(post, tag, token) {
  const { months: list } = await post("pull", { tag }, token);
  const { months } = await post("months", { tag, months: list.map(([month]) => month) }, token);
  const files = await Promise.all(months.reverse().map(async (m) => ({ ...m, log: await A.open(m.log), exports: H.unpack(await A.open(m.exports)) })));
  for (const [i, m] of files.entries()) assert.deepEqual(list.at(-1 - i), [m.month, m.rev, m.exports.length]);
  return { exports: files.flatMap((m) => m.exports), log: files.flatMap((m) => m.log), files };
}
// What a browser shows before the uploads are filed.
async function waiting(post, tag) {
  const remote = await post("pull", { tag }), uploads = remote.pending.split("\n").filter(Boolean).map((line) => JSON.parse(line));
  const { months: stored } = await post("months", { tag, months: remote.months.map(([month]) => month) });
  const files = new Map(await Promise.all(stored.map(async (m) => [m.month, { log: await A.open(m.log), exports: m.exports ? await A.open(m.exports) : null }])));
  const store = { list: () => [...files.keys()], open: (list) => new Map(list.filter((m) => files.has(m)).map((m) => [m, files.get(m)])) };
  const { journey, months } = await A.settle(remote, uploads, store, catalog);
  const log = [...new Map([...files, ...months])].sort(([a], [b]) => a - b).flatMap(([, m]) => m.log);
  return { uploads, months, running: journey.running, log };
}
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
  const alerts = upcoming(raw, { plan }, raw.timestamp);
  assert.equal(alerts.filter((a) => a.kind === "finished").length, 4);
});
test("reject plain HTTP on a live deployment and allow local development", async () => {
  const { env } = setup();
  const request = new Request("http://127.0.0.1:8793/health");
  assert.equal((await worker.fetch(request, env)).status, 403);
  assert.equal((await worker.fetch(request, { ...env, SITES: "http://localhost:8792" })).status, 200);
});
test("sync keeps lane selections and prerequisites and rejects invalid builder slots", async () => {
  const { post, session } = setup();
  await session("a");
  const raw = village();
  const plan = [
    { id:1000008, target:16, quantity:1, builder:false, lane:3 },
    { id:1000008, target:17, quantity:1, builder:false, lane:2, source:1 },
  ];
  const body = { tag: raw.tag, rev:0, ...await upload(raw), plan };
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
  const body = {tag, plan:[], rev:before.rev};
  const journey = {log:[{id:28000000, builder:false, target:50, end:1700000000, start:1699000000, lane:2, planned:1}],
    chapters:[{builder:false, name:"TH17 plan", hall:17, start:1690000000, end:1700000000, done:9, planned:4}], starts:[1700000500,0],
    running:[{id:1000008, builder:false, level:14, end:1700000900, start:1700000100}]};
  const {rev} = await post("sync", {...body, events, boosts, goldPass, journey});
  await post("sync", {...body, rev, journey:{running:[{id:1}]}}, "a", 400);
  await post("sync", {...body, rev, events:[{...events[0],end:1}]}, "a", 400);
  await post("sync", {...body, rev, boosts:[{...boosts[0],count:2}]}, "a", 400);
  await post("sync", {...body, rev, goldPass:[{...goldPass[0],pct:30}]}, "a", 400);
  await post("sync", {...body, rev});
  await post("v1/exports",raw,key);
  const after = await post("pull", {tag});
  assert.deepEqual(after.events, events);
  assert.deepEqual(after.boosts, boosts);
  assert.deepEqual(after.goldPass, goldPass);
  // Finished upgrades belong to their months, not here.
  delete journey.log;
  assert.deepEqual(after.journey, journey);
  await post("sync", {...body, rev:after.rev, events:[], boosts:[], goldPass:[]});
  const cleared = await post("pull", {tag});
  assert.deepEqual(cleared.events, []);
  assert.deepEqual(cleared.boosts, []);
  assert.deepEqual(cleared.goldPass, []);
});
test("a nickname is saved, survives uploads and older clients, and names the messages", async () => {
  const { post, session, env } = setup();
  await session("a");
  const raw = village(), body = { tag: raw.tag, plan: [] }, named = async () => (await post("account")).villages[0].name;
  let { rev } = await post("sync", { ...body, ...await upload(raw), rev: 0 });
  assert.equal(await named(), "");
  await post("sync", { ...body, rev, name: "x".repeat(31) }, "a", 400);
  await post("sync", { ...body, rev, name: 5 }, "a", 400);
  ({ rev } = await post("sync", { ...body, rev, name: "  Main\n *base* " }));
  ({ rev } = await post("sync", { ...body, rev }));
  await post("v1/exports", raw, (await post("token")).key);
  assert.equal((await post("pull", { tag: raw.tag })).name, "Main *base*");
  assert.equal(await named(), "Main *base*");
  await post("hooks/save", { url: hook, name: "Discord", settings: settings() });
  await post("hooks/save", { url: "https://automation.somewhere.net/hook", settings: settings() });
  const { sent, send } = receiver();
  await dispatch(env, raw.timestamp + 100, send);
  const text = sent.find((m) => m.json.content).json.content, data = sent.find((m) => m.json.data).json.data;
  assert(text.includes("\n-# Main \\*base\\* · From your export"));
  assert.deepEqual([data.village, data.name], ["#TEST", "Main *base*"]);
  ({ rev } = await post("sync", { ...body, rev, name: "" }));
  assert.equal(await named(), "");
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
  await post("sync", { tag: raw.tag, rev: 0, ...await upload(raw), plan: [] }, "a", 409);
  for (let i = 1; i < 24; i++) await post("v1/exports", raw, key);
  await post("v1/exports", raw, key, 429);
  assert.equal((await everything(post, raw.tag)).exports.length, 1);
  assert.equal((await post("pull", { tag: raw.tag })).rev, 1); // Repeats change nothing.
  assert.deepEqual((await post("months", { tag: raw.tag, months: [A.monthOf(raw.timestamp)] }, "b")).months, []);
  for (let i = 0; i < 4; i++) await post("v1/exports", { ...raw, tag: "#ALT" + i }, key);
  await post("v1/exports", { ...raw, tag: "#LAST" }, key, 409);
});
const settings = (more) => ({ events: ["finished"], zone: "UTC", ...more });
// A fake receiver. Never use a real Discord webhook in a test.
function receiver(answer = { ok: true }) {
  const sent = [];
  const send = async (url, options) => {
    assert.equal(options.redirect, "manual"); // Workers reject "error".
    sent.push({ url, headers: options.headers, body: options.body, json: JSON.parse(options.body) });
    return answer;
  };
  return { sent, send };
}
test("destinations: Discord and public https addresses only", () => {
  assert.deepEqual(destination(hook), { kind: "discord", url: hook });
  assert.deepEqual(destination(hook.replace("discord.com", "canary.discord.com")), { kind: "discord", url: hook });
  assert.deepEqual(destination(" https://hooks.nabu.casa/abc?x=1#y "), { kind: "webhook", url: "https://hooks.nabu.casa/abc?x=1" });
  assert.equal(destination("https://ha.somewhere.net:8123/api/webhook/abc").kind, "webhook");
  for (const url of [hook + "?redirect=1", "https://discord.com/api/users", "http://somewhere.net/a", "https://localhost/a",
    "https://127.0.0.1/a", "https://2130706433/a", "https://0x7f.1/a", "https://[::1]/a", "https://printer.local/a", "https://nas/a",
    "https://a.internal./x", "https://user:pw@somewhere.net/", "https://somewhere.net:22/", "javascript:alert(1)", "", null, {}])
    assert.equal(destination(url), null, String(url));
});
test("notification choices are validated", () => {
  assert.deepEqual(checkSettings(settings({ events: ["soon", "finished", "soon"], quiet: { from: 1320, to: 420, x: 1 } })),
    { events: ["finished", "soon"], lead: 3600, days: 3, tag: "", quiet: { from: 1320, to: 420 }, zone: "UTC" });
  for (const bad of [{ events: [] }, { events: ["other"] }, { lead: 1 }, { days: 99 }, { tag: "x" }, { zone: "Nowhere/Now" },
    { quiet: { from: 5, to: 5 } }, { quiet: { from: -1, to: 5 } }])
    assert.throws(() => checkSettings(settings(bad)));
});
test("messages name the builder and the next planned upgrade with its cost", () => {
  const stamp = second(), raw = {
    tag: "#TEST", timestamp: stamp, boosts: { clocktower_cooldown: 4000 },
    helpers: [{ data: 93000000, lvl: 2, helper_cooldown: 5000 }],
    buildings: [{ data: 1000001, lvl: 13 }, { data: 1000008, lvl: 14, timer: 7200 }, { data: 1000012, lvl: 8, cnt: 2 },
      { data: 1000007, lvl: 11 }],
    units: [{ data: 4000000, lvl: 7, timer: 9000 }],
    buildings2: [{ data: 1000034, lvl: 8 }, { data: 1000039, lvl: 5 }, { data: 1000041, lvl: 5, timer: 6000 }],
  };
  const level = catalog[1000012].levels[9];
  const plan = [{ id: 1000012, target: 9, quantity: 1, builder: false, lane: 1 }];
  const events = [{ name: "War", start: stamp + 100, end: stamp + 90000, ids: [], builder: false }];
  const alerts = upcoming(raw, { plan, events }, stamp), utc = (t) => new Date(t * 1000).toISOString();
  const cannon = alerts.find((a) => a.id === 1000008);
  assert.equal(describe(cannon, utc),
    `Cannon level 15 should be done. Builder 1 is free. Next: Air Defense level 9 for ${level.cost.toLocaleString("en-US")} ${level.resource}.`);
  assert.match(describe(alerts.find((a) => a.id === 4000000), utc), /Laboratory is free\. Nothing planned for it yet\.$/);
  // No plan at all on the Builder Base, so nothing nags about it.
  assert.match(describe(alerts.find((a) => a.id === 1000041), utc), /Builder 1 \(Builder Base\) is free\.$/);
  // A Gold Pass unlock saved with the plan, or the pass chosen on the site this season, changes the price.
  for (const saved of [{ goldPass: [{ pct: 20, start: stamp - 60, repeat: "once", zone: "UTC" }] },
    { pass: { pct: 20, season: BuilderSchedule.goldPassSeason(stamp + 7200) } }]) {
    if (BuilderSchedule.goldPassSeason(stamp - 60) !== BuilderSchedule.goldPassSeason(stamp + 7200)) continue;
    const [, amount] = upcoming(raw, { plan, ...saved }, stamp).find((a) => a.id === 1000008).next.costs[0];
    assert.equal(amount, Math.round(level.cost * 0.8));
  }
  const all = queue(alerts, raw, checkSettings(settings({ events: ["finished", "soon", "ready", "event", "export"] })), stamp);
  assert.deepEqual(all.map((a) => [a.kind, a.at - stamp]), [["event", 100], ["soon", 2400], ["soon", 3600], ["ready", 4000],
    ["ready", 5000], ["soon", 5400], ["finished", 6000], ["finished", 7200], ["finished", 9000], ["export", 3 * 86400]]);
  assert.match(describe(all[2], utc), /^Cannon level 15 finishes .* Next for Builder 1: Air Defense level 9 for /);
  assert.equal(describe(all[3], utc), "Clock Tower is ready again.");
  assert.match(describe(all[4], utc), / is ready again\.$/);
  assert.match(describe(all[0], utc), /^War has started\. It ends /);
  assert.match(describe(all.at(-1), utc), /^Your last export is 3 days old\./);
  assert.deepEqual(queue(alerts, raw, checkSettings(settings({ tag: "#OTHER" })), stamp), []);
  // An upgrade marked as started counts, and the builder's own number stays with it.
  const started = [{ id: 1000012, builder: false, target: 9, start: stamp + 10, seconds: 500, lane: 4 }];
  assert.equal(upcoming(raw, { plan: [], started }, stamp + 20).find((a) => a.id === 1000012).worker, "Builder 4");
});
test("quiet hours hold messages until they end", () => {
  const at = (iso) => Date.parse(iso) / 1000, raw = { tag: "#TEST", timestamp: at("2026-12-20T00:00:00Z") };
  const zone = "America/Los_Angeles", night = checkSettings(settings({ events: ["finished", "soon"], quiet: { from: 1320, to: 420 }, zone }));
  const finish = (iso) => ({ kind: "finished", at: at(iso), name: "Cannon", level: 2, worker: "Builder 1", base: "home" });
  const list = queue([finish("2026-12-21T07:00:00Z"), finish("2026-12-21T12:00:00Z"), finish("2026-12-21T20:00:00Z")], raw, night, raw.timestamp);
  // 11 PM and 4 AM in Los Angeles wait until 7 AM. Their "finishing soon" would arrive too late.
  assert.deepEqual(list.map((a) => [a.kind, a.send]), [["soon", at("2026-12-21T19:00:00Z") - 0], ["finished", at("2026-12-21T15:00:00Z")],
    ["finished", at("2026-12-21T15:00:00Z")], ["finished", at("2026-12-21T20:00:00Z")]].sort((a, b) => a[1] - b[1]));
  const lunch = checkSettings(settings({ quiet: { from: 720, to: 780 } }));
  assert.equal(queue([finish("2026-12-21T12:30:00Z")], raw, lunch, raw.timestamp)[0].send, at("2026-12-21T13:00:00Z"));
  // A new export overnight keeps held messages, unless that builder is already working again.
  const later = at("2026-12-21T13:00:00Z"), held = list.filter((a) => a.at < later && a.kind === "finished");
  assert.equal(queue([], raw, night, later, held).length, 2);
  assert.equal(queue([finish("2026-12-23T20:00:00Z")], raw, night, later, held).filter((a) => a.at < later).length, 0);
});
test("visits keep a device signed in and a village can leave the cloud", async () => {
  const { post, session, db } = setup();
  await session("a");
  await session("b");
  const left = () => db.prepare("SELECT expires FROM sessions WHERE owner='a'").get().expires - second();
  await post("account");
  assert(left() > 29 * 86400 && left() <= 30 * 86400);
  const raw = village(), body = { tag: raw.tag, rev: 0, ...await upload(raw), plan: [] };
  await post("hooks/save", { url: hook, settings: settings() });
  await post("sync", body);
  await post("villages/delete", { tag: raw.tag }, "b");
  assert.equal((await post("account")).villages.length, 1);
  assert.equal(db.prepare("SELECT count(*) n FROM queues").get().n, 1);
  await post("villages/delete", { tag: raw.tag });
  assert.deepEqual((await post("account")).villages, []);
  assert.equal(db.prepare("SELECT count(*) n FROM queues").get().n, 0);
  assert.equal(db.prepare("SELECT count(*) n FROM months").get().n, 0);
  assert.equal((await post("sync", body)).rev, 1);
  await post("logout");
  await post("account", {}, "a", 401);
});
test("Discord: encrypted storage, rescheduling, retry and one delivery", async () => {
  const { post, session, db, env } = setup();
  await session("a");
  await session("b");
  await post("hooks/save", { url: "http://localhost", settings: settings() }, "a", 400);
  await post("hooks/save", { url: hook, settings: {} }, "a", 400);
  await post("hooks/save", { settings: settings() }, "a", 400);
  const { id, secret } = await post("hooks/save", { url: hook, name: " War room ", settings: settings() });
  assert.equal(secret, null);
  assert(!JSON.stringify(db.prepare("SELECT * FROM hooks").all()).includes("xxxx"));
  const raw = village(),
    { key } = await post("token");
  await post("v1/exports", raw, key);
  raw.timestamp++;
  raw.buildings[1].timer = 240;
  await post("v1/exports", raw, key);
  const { sent, send } = receiver();
  await dispatch(env, raw.timestamp + 91, send);
  assert.equal(sent.length, 0);
  await dispatch(env, raw.timestamp + 240, async () => ({ ok: false, status: 500 }));
  assert.equal((await post("account")).hooks[0].error, "Answered with 500");
  await dispatch(env, raw.timestamp + 241, send);
  assert.equal(sent.length, 0);
  await Promise.all([dispatch(env, raw.timestamp + 400, send), dispatch(env, raw.timestamp + 400, send)]);
  await dispatch(env, raw.timestamp + 800, send);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].url, hook);
  assert.match(sent[0].json.content, /^Cannon level 15 should be done\. Builder 1 is free\.\n-# #TEST · From your export <t:\d+:R>$/);
  assert.deepEqual(sent[0].json.allowed_mentions.parse, []);
  const [shown] = (await post("account")).hooks;
  assert.deepEqual([shown.name, shown.kind, shown.error, shown.sent, shown.target], ["War room", "discord", null, raw.timestamp + 400, undefined]);
  // A cancelled upgrade sends nothing.
  raw.timestamp++;
  await post("v1/exports", raw, key);
  raw.timestamp++;
  delete raw.buildings[1].timer;
  await post("v1/exports", raw, key);
  await dispatch(env, raw.timestamp + 500, send);
  assert.equal(sent.length, 1);
  // Someone else's account can't see, change, test or remove it.
  assert.deepEqual((await post("account", {}, "b")).hooks, []);
  await post("hooks/save", { id, settings: settings() }, "b", 404);
  await post("hooks/test", { id }, "b", 429);
  await post("hooks/delete", { id }, "b");
  assert.equal((await post("account")).hooks.length, 1);
  await post("hooks/delete", { id });
  assert.equal(db.prepare("SELECT count(*) n FROM queues").get().n, 0);
});
test("webhooks are signed, sent one alert at a time and pause after repeated failures", async () => {
  const { post, session, db, env } = setup();
  await session("a");
  const raw = village(), url = "https://automation.somewhere.net/hook";
  raw.buildings.push({ data: 1000009, lvl: 12, timer: 95 });
  await post("sync", { tag: raw.tag, rev: 0, ...await upload(raw), plan: [] });
  const { id, secret } = await post("hooks/save", { url, settings: settings() });
  assert.match(secret, /^whsec_[A-Za-z0-9+/]{43}=$/);
  assert.equal((await post("account")).hooks[0].name, "automation.somewhere.net");
  const { sent, send } = receiver();
  await dispatch(env, raw.timestamp + 100, send);
  assert.deepEqual(sent.map((m) => m.json.type), ["upgrade.finished", "upgrade.finished"]);
  const [first, other] = sent;
  assert.deepEqual(first.json.data.upgrade, { id: 1000008, name: "Cannon", level: 15 });
  assert.equal(first.json.text, "Cannon level 15 should be done. Builder 1 is free.");
  assert.notEqual(first.headers["webhook-id"], other.headers["webhook-id"]);
  const { createHmac } = await import("node:crypto");
  const expected = createHmac("sha256", Buffer.from(secret.slice(6), "base64"))
    .update(`${first.headers["webhook-id"]}.${first.headers["webhook-timestamp"]}.${first.body}`).digest("base64");
  assert.equal(first.headers["webhook-signature"], "v1," + expected);
  // The example from the Standard Webhooks specification's own tests.
  assert.equal(await sign("whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw", "msg_p5jXN8AQM9LWM0D4loKWxJek", 1614265330, '{"test": 2432232314}'),
    "v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
  // Editing keeps the address and the signing key.
  assert.equal((await post("hooks/save", { id, name: "Lights", settings: settings({ events: ["finished", "soon"], lead: 300 }) })).secret, null);
  assert.equal((await post("account")).hooks[0].name, "Lights");
  let calls = 0, ids = new Set();
  const down = async (_, { headers }) => (calls++, ids.add(headers["webhook-id"]), { ok: false, status: 503 });
  for (let round = 0; round < 3; round++) {
    raw.timestamp++;
    raw.buildings = village().buildings;
    await post("sync", { tag: raw.tag, rev: round + 1, ...await upload(raw), plan: [] });
    for (let t = raw.timestamp + 90; t < raw.timestamp + 3000; t += 60) await dispatch(env, t, down);
  }
  assert.equal(calls, 12); // Three alerts, four tries each.
  assert.equal(ids.size, 3);
  assert.equal((await post("account")).hooks[0].paused, true);
  // A working test turns it back on. Tests can't be repeated quickly.
  const real = globalThis.fetch;
  try {
    globalThis.fetch = async () => ({ ok: false, status: 404 });
    assert.deepEqual(await post("hooks/test", { id }), { problem: "Answered with 404" });
    await post("hooks/test", { id }, "a", 429);
    db.exec("UPDATE hooks SET tested=0");
    const { sent, send } = receiver();
    globalThis.fetch = send;
    assert.deepEqual(await post("hooks/test", { id }), { problem: "" });
    assert.equal(sent[0].json.test, true);
    assert.match(sent[0].json.text, /^Test: /);
  } finally {
    globalThis.fetch = real;
  }
  assert.deepEqual([(await post("account")).hooks[0]].map((h) => [h.paused, h.error]), [[false, null]]);
  for (let i = 0; i < 4; i++) await post("hooks/save", { url, settings: settings() });
  await post("hooks/save", { url, settings: settings() }, "a", 409);
});
test("a deleted Discord webhook pauses at once", async () => {
  const { post, session, env } = setup();
  await session("a");
  const raw = village();
  await post("hooks/save", { url: hook, settings: settings() });
  await post("sync", { tag: raw.tag, rev: 0, ...await upload(raw), plan: [] });
  await dispatch(env, raw.timestamp + 90, async () => ({ ok: false, status: 404 }));
  const [shown] = (await post("account")).hooks;
  assert.deepEqual([shown.paused, shown.error], [true, "Answered with 404"]);
});
// Exports every few hours, with a Cannon finishing now and then.
function season(count, hours, end = second() - 60) {
  const cannons = Array.from({ length: 6 }, () => 4), list = [];
  for (let i = 0, timer = 0, at = 0; i < count; i++) {
    const timestamp = end - (count - 1 - i) * hours * 3600;
    if (timer > 0 && (timer -= hours * 3600) <= 0) cannons[at]++, at = (at + 1) % 6;
    if (timer <= 0) timer = 30 * 3600 + i;
    list.unshift({ ...village(), timestamp, buildings: [{ data: 1000001, lvl: 16 }, { data: 1000015, lvl: 1, cnt: 5 },
      ...cannons.map((lvl, n) => ({ data: 1000008, lvl, ...(n === at && { timer }) }))] });
  }
  return list;
}
test("uploads file exports by month, rebuild exactly and record what finished", async () => {
  const { post, session, db, env } = setup();
  await session("a");
  const exports = season(75, 23), tag = "#TEST", { key } = await post("token");
  const fresh = () => db.exec("UPDATE villages SET uploads=0");
  // Mostly in order, with a few arriving late.
  const late = [exports[40], exports[12], exports[74]];
  for (const raw of [...exports.filter((x) => !late.includes(x)).reverse(), ...late]) { await post("v1/exports", raw, key); fresh(); }
  const early = await waiting(post, tag);
  assert(early.uploads.length > 20 && early.uploads.length < exports.length - 20, "Uploads without changes aren't kept: " + early.uploads.length);
  // Filing them a few at a time gives what a browser already showed.
  assert.equal(await fileUploads(env, second()), false);
  for (let i = 0; await fileUploads(env, second() + 2 * 86400); i++) assert(i < 40);
  const all = await everything(post, tag), order = (list) => list.map((e) => JSON.stringify([e.id, e.target, e.end, e.after])).sort();
  assert.deepEqual(order(all.log), order(early.log));
  assert(all.files.length >= 3 && all.files.every((m) => m.exports.every((x) => A.monthOf(x.timestamp) === m.month)));
  assert(all.exports.every((x) => exports.some((y) => JSON.stringify(x) === JSON.stringify(y))));
  assert.equal(new Set(all.exports.map((x) => Math.floor(x.timestamp / 86400))).size, all.exports.length);
  // The same finishes as comparing every export at once.
  const whole = globalThis.VillageJourney.record(exports, [], catalog);
  assert(whole.log.length > 20);
  assert.deepEqual(order(all.log), order(whole.log));
  const { journey, latest, logs, months, pending } = await post("pull", { tag });
  assert.deepEqual([latest, journey.running.length, pending], [exports[0], 1, ""]);
  assert.deepEqual([early.running, db.prepare("SELECT filing FROM villages").get().filing], [journey.running, null]);
  assert.equal(journey.running[0].start, whole.running[0].start);
  // Recent finishes come along. Months are only listed.
  assert(logs.length >= 3 && !JSON.stringify(months).includes("H4s"));
  // An upload writes the village and one month, and never reads the others.
  const revs = () => db.prepare("SELECT month,rev FROM months ORDER BY month").all().map((m) => m.rev);
  const before = revs(), next = structuredClone(exports[0]);
  next.timestamp += 30;
  next.buildings.push({ data: 1000009, lvl: 5 });
  await post("v1/exports", next, key);
  assert.deepEqual(revs(), before);
  while (await fileUploads(env, second() + 2 * 86400));
  assert.deepEqual(revs().slice(0, -2), before.slice(0, -2));
  assert.notDeepEqual(revs(), before);
});
test("an upload without changes only moves the export's time", async () => {
  const { post, session, db, env } = setup();
  await session("a");
  const raw = { ...village(), timestamp: second() - 7200, helpers: [{ data: 93000000, lvl: 3, helper_cooldown: 40000 }], obstacles: [{ data: 8000001, cnt: 2 }] }, { key } = await post("token");
  raw.buildings[1].timer = 90000;
  const at = (seconds, change = (x) => x) => {
    const next = structuredClone(raw);
    next.timestamp += seconds;
    next.buildings[1].timer -= seconds;
    next.helpers[0].helper_cooldown -= seconds;
    return change(next) || next;
  };
  const row = () => db.prepare("SELECT rev,latest,plan,pending,filing,uploads FROM villages").get();
  await post("v1/exports", raw, key);
  await post("hooks/save", { url: hook, settings: { events: ["finished", "export"], days: 1, zone: "UTC" } });
  const first = row(), jobs = () => db.prepare("SELECT rev,jobs FROM queues").get();
  const queued = jobs();
  // Helper cooldowns slip a little, and obstacles don't count.
  assert.equal((await post("v1/exports", at(3600, (x) => { x.helpers[0].helper_cooldown += 200; x.obstacles[0].cnt = 5; }), key)).changed, false);
  const same = row();
  assert.deepEqual([same.rev, same.plan, same.pending, same.filing, same.uploads], [first.rev + 1, first.plan, "", null, 2]);
  assert.deepEqual(JSON.parse(same.latest), at(3600));
  assert.deepEqual(jobs(), queued);
  // The reminder about an old export counts from the last look, not the last change.
  const sent = [], send = async (url, { body }) => (sent.push(JSON.parse(body).content), new Response(null, { status: 204 }));
  await dispatch(env, raw.timestamp + 86400 + 60, send);
  assert.equal(sent.length, 0);
  await dispatch(env, raw.timestamp + 90000 + 60, send);
  assert.deepEqual([sent.length, /Cannon level 15 should be done/.test(sent[0]), sent[0].includes(`<t:${raw.timestamp + 3600}:R>`), /export is/.test(sent[0])], [1, true, true, true]);
  // Anything else is a change: a boost, a finish, a helper at work, something new.
  const changes = [(x) => { x.buildings[1].timer -= 3600; }, (x) => { x.buildings[1] = { data: 1000008, lvl: 15 }; }, (x) => { x.helpers[0].helper_cooldown += 3600; },
    (x) => { x.buildings.push({ data: 1000009, lvl: 1 }); }, (x) => { x.decos = [{ data: 18000001, cnt: 1 }]; }, (x) => { delete x.buildings[1].timer; }];
  for (const change of changes) assert.equal(H.unchanged(at(3600), at(5400, change)), false, String(change));
  // So is an upgrade marked as started that the export doesn't show.
  const { rev } = await post("pull", { tag: raw.tag });
  await post("sync", { tag: raw.tag, rev, plan: [], started: [{ id: 1000001, builder: false, target: 13, start: raw.timestamp + 4000, seconds: 5000 }] });
  assert.equal((await post("v1/exports", at(5400), key)).changed, undefined);
  assert.deepEqual([row().pending.split("\n").length, JSON.parse(row().plan).started], [2, []]);
});
test("codes add passkeys: one for another device, one for recovery, each used once", async () => {
  const { post, session, db, env } = setup();
  await session("a");
  await session("b");
  const account = () => post("account"), start = (code, status = 200) => post("auth/start", { code }, "x", status);
  assert.deepEqual([(await account()).passkeys.map((p) => [p.name, p.site, p.current]), (await account()).recovery], [[["Phone", "planner.example", true]], null]);
  const { code } = await post("codes");
  assert.match(code, /^[0-9A-HJKMNP-TV-Z]{5}-[0-9A-HJKMNP-TV-Z]{5}$/);
  // However it's typed. The new passkey belongs to the same account.
  const typed = code.toLowerCase().replace("-", " ").replaceAll("0", "o").replaceAll("1", "l"), { options } = await start(typed);
  assert.equal(Buffer.from(options.user.id, "base64url").toString(), "a");
  assert.deepEqual([options.rp.id, options.excludeCredentials], ["chasemsutton.github.io", []]);
  // At an address that already has one, the device is told.
  const there = await worker.fetch(new Request("https://example.com/auth/start", { method: "POST", headers: { Origin: "https://planner.example", "Content-Type": "application/json" }, body: JSON.stringify({ code }) }), env);
  assert.equal(there.headers.get("Access-Control-Allow-Origin"), "https://planner.example");
  const other = (await there.json()).options;
  assert.deepEqual([other.rp.id, other.excludeCredentials.map((c) => c.id)], ["planner.example", ["a-key"]]);
  // A new code replaces the last one, and it doesn't stay valid.
  const next = (await post("codes")).code;
  for (const wrong of [code, "", null, "AAAAA-AAAAA", {}]) await start(wrong, 400);
  await start(next);
  db.exec("UPDATE codes SET expires=1");
  await start(next, 400);
  const recovery = (await post("codes", { recovery: true })).code;
  assert.equal(recovery.length, 29);
  assert((await account()).recovery >= second() - 5);
  await worker.scheduled({ scheduledTime: Date.UTC(2026, 0, 1) }, env);
  assert.deepEqual(db.prepare("SELECT kind,expires FROM codes").all().map((c) => ({ ...c })), [{ kind: "recovery", expires: null }]);
  await start(recovery);
  assert(!JSON.stringify(db.prepare("SELECT * FROM codes").all()).includes(recovery.slice(0, 5)), "Only a hash is stored");
  // A failed passkey leaves the code alone.
  const { id } = await start(recovery);
  await post("auth/finish", { id, credential: {} }, "x", 401);
  await start(recovery);
});
test("a removed passkey signs its devices out, but not the one in use or someone else's", async () => {
  const { post, session, db } = setup();
  await session("a");
  await session("b");
  db.prepare("INSERT INTO passkeys VALUES('old','a','planner.example','Old phone','key',0,1)").run();
  db.exec("UPDATE sessions SET passkey='old' WHERE owner='b'");
  db.exec("UPDATE sessions SET owner='a' WHERE owner='b'"); // Someone still signed in on the old phone.
  assert.equal((await post("account", {}, "b")).passkeys.find((p) => p.current).id, "old");
  await post("passkeys/delete", { id: "a-key" }, "a", 409);
  await post("passkeys/delete", { id: "b-key" });
  await post("passkeys/delete", { id: "old" });
  assert.deepEqual(db.prepare("SELECT credential FROM passkeys ORDER BY 1").all().map((p) => p.credential), ["a-key", "b-key"]);
  await post("account", {}, "b", 401);
  await post("account");
  for (let i = 0; i < 9; i++) db.prepare("INSERT INTO passkeys VALUES(?,'a','planner.example','x','key',0,1)").run("k" + i);
  await post("codes", {}, "a", 409);
  await post("codes", { recovery: true });
});
test("days end at midnight in the account's time zone, found by itself or chosen", async () => {
  const { post, session, db, env } = setup();
  await session("a");
  const { key } = await post("token"), about = () => ({ ...db.prepare("SELECT zone,auto FROM accounts").get() });
  const visit = async (body) => { const { zone, auto } = await post("account", body); assert.deepEqual(about(), { zone, auto: Number(auto) }); return [zone, auto]; };
  // It follows the last device, until someone chooses. Pages from before say nothing.
  assert.deepEqual(await visit({}), ["UTC", true]);
  assert.deepEqual(await visit({ zone: "Asia/Tokyo" }), ["Asia/Tokyo", true]);
  for (const zone of ["Mars/Base", "", 5, null]) assert.deepEqual(await visit({ zone }), ["Asia/Tokyo", true]);
  assert.deepEqual(await visit({ zone: "America/Los_Angeles", auto: false }), ["America/Los_Angeles", false]);
  assert.deepEqual(await visit({ zone: "Asia/Tokyo" }), ["America/Los_Angeles", false]);
  assert.deepEqual(await visit({ zone: "Mars/Base", auto: false }), ["America/Los_Angeles", false]);
  assert.deepEqual(await visit({ zone: "Asia/Tokyo", auto: true }), ["Asia/Tokyo", true]);
  await visit({ zone: "America/Los_Angeles", auto: false });

  // An upload waits for the next midnight there.
  const wall = B.wallClock("America/Los_Angeles"), raw = village(), row = () => db.prepare("SELECT filing,uploads,day FROM villages").get();
  raw.timestamp -= 600;
  await post("v1/exports", raw, key);
  await post("v1/exports", { ...raw, timestamp: raw.timestamp + 60, decos: [{ data: 18000001, cnt: 1 }] }, key);
  const { filing } = row(), left = filing - second();
  assert(left > 0 && left < 25 * 3600 + 3600 && wall(filing) % 86400 < 3600, String(left));
  // Another time zone doesn't bring back uploads that were used.
  for (const zone of ["Pacific/Kiritimati", "Pacific/Pago_Pago", "Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
    await visit({ zone, auto: false });
    await post("v1/exports", { ...raw, timestamp: raw.timestamp - 60 }, key);
  }
  assert(row().uploads >= 4, "Counted " + row().uploads);
});
test("a local day keeps one export, also when it spans two months", async () => {
  const { post, session, db, env } = setup();
  await session("a");
  const { key } = await post("token");
  await post("account", { zone: "America/Los_Angeles", auto: false });
  // October 31 in Los Angeles lasts from 07:00 UTC that day to 07:00 UTC on November 1.
  const at = ["2026-10-30T20:00Z", "2026-10-31T06:00Z", "2026-10-31T08:00Z", "2026-10-31T20:00Z", "2026-11-01T01:00Z", "2026-11-01T06:30Z", "2026-11-01T09:00Z", "2026-11-01T12:00Z"].map((x) => Date.parse(x) / 1000);
  for (const [i, timestamp] of at.entries()) await post("v1/exports", { ...village(), timestamp, decos: [{ data: 18000001, cnt: i + 1 }] }, key);
  db.exec("UPDATE villages SET filing=1");
  while (await fileUploads(env, Date.parse("2026-11-01T15:00Z") / 1000));
  assert.deepEqual((await everything(post, "#TEST")).exports.map((x) => x.timestamp), [at[7], at[6], at[5], at[1]]);
  // A month can end up without exports and still list what finished.
  await post("villages/delete", { tag: "#TEST" });
  const done = (timestamp, lvl) => ({ ...village(), timestamp, buildings: [{ data: 1000001, lvl: 12 }, { data: 1000008, lvl }] });
  for (const [i, lvl] of [[2, 14], [3, 15], [4, 16]]) await post("v1/exports", done(at[i], lvl), key);
  db.exec("UPDATE villages SET filing=1");
  while (await fileUploads(env, Date.parse("2026-11-02T15:00Z") / 1000));
  const { months, logs } = await post("pull", { tag: "#TEST" });
  assert.deepEqual([months.map(([m, , n]) => [m, n]), logs.map(([m]) => m)], [[[202610, 0], [202611, 1]], [202610, 202611]]);
  assert.deepEqual(await Promise.all(logs.map(async ([, log]) => (await A.open(log)).map((e) => e.target))), [[15], [16]]);
});
test("quiet hours follow the account's time zone, and held messages stay", async () => {
  const { post, session, db } = setup();
  await session("a");
  await post("account", { zone: "UTC", auto: false });
  const raw = { ...village(), timestamp: second() };
  raw.buildings[1].timer = 6 * 3600;
  await post("sync", { tag: raw.tag, rev: 0, plan: [], ...(await upload(raw)) });
  const end = raw.timestamp + 6 * 3600, minute = Math.floor((end % 86400) / 60), around = (n) => (n + 1440) % 1440;
  await post("hooks/save", { url: hook, settings: { events: ["finished"], zone: "UTC", quiet: { from: around(minute - 60), to: around(minute + 60) } } });
  const jobs = () => JSON.parse(db.prepare("SELECT jobs FROM queues").get().jobs);
  assert(jobs()[0].send > end);
  const held = { ...jobs()[0], at: second() - 60, worker: "Builder 5", name: "Held" };
  db.prepare("UPDATE queues SET jobs=?").run(JSON.stringify([held, ...jobs()]));
  // Five hours away, the finish is outside them.
  await post("account", { zone: "Asia/Karachi", auto: false });
  assert.deepEqual(jobs().map((j) => [j.name === "Held", j.send === end]).sort(), [[false, true], [true, false]]);
  assert.equal((await post("account")).hooks[0].settings.zone, "Asia/Karachi");
});
test("uploads that wait keep their plan, and a device that saved them first changes nothing", async () => {
  const { post, session, db, env } = setup();
  await session("a");
  const start = second() - 40000, tag = "#TEST", { key } = await post("token");
  const raw = (hours, lvl, more = []) => ({ tag, timestamp: start + hours * 3600, buildings: [{ data: 1000001, lvl: 17 }, { data: 1000008, lvl, timer: 90000 }, ...more] });
  const plan = [{ id: 1000008, target: 16, quantity: 1, builder: false }, { id: 1000009, target: 1, quantity: 1, builder: false }];
  await post("sync", { tag, rev: 0, plan, ...(await upload(raw(0, 14))) });
  await post("v1/exports", raw(2, 15), key);
  await post("v1/exports", raw(4, 16), key);
  let { rev } = await post("pull", { tag });
  // The plan was finished and moved away before the uploads were filed.
  await post("sync", { tag, rev, plan: [] });
  await post("v1/exports", raw(6, 16, [{ data: 1000009, lvl: 1 }]), key);
  const early = await waiting(post, tag), short = (list) => list.map((e) => [e.id, e.target, e.after - start, e.end - start, e.planned]);
  assert.deepEqual(short(early.log), [[1000008, 15, 0, 7200, undefined], [1000008, 16, 7200, 14400, 1], [1000009, 1, 14400, 21600, undefined]]);
  // A device with an import of its own sends the months it worked out.
  const months = await Promise.all([...early.months].map(async ([month, m]) => ({ month, count: H.times(m.exports).length, log: await A.seal(m.log), exports: await A.seal(m.exports) })));
  ({ rev } = await post("pull", { tag }));
  await post("sync", { tag, rev, plan: [], months, journey: { running: early.running } });
  while (await fileUploads(env, second() + 2 * 86400));
  const all = await everything(post, tag);
  assert.deepEqual(all.log, early.log);
  assert.deepEqual((await post("pull", { tag })).journey.running, early.running);
  // Damaged uploads wait for another day instead of holding up every run.
  db.exec(`UPDATE villages SET pending='{}' || char(10),filing=1`);
  const { error } = console;
  console.error = () => {};
  assert.equal(await fileUploads(env, second()), true);
  console.error = error;
  assert.equal(await fileUploads(env, second()), false);
  assert.equal(db.prepare("SELECT pending FROM villages").get().pending, "{}\n");
});
test("long histories only bring recent months until older ones are asked for", async () => {
  const { post, session, db } = setup();
  await session("a");
  const exports = season(120, 100), tag = "#TEST", body = { tag, plan: [], ...await upload(...exports) };
  const log = await A.seal([{ id: 1000008, builder: false, target: 5, end: exports.at(-1).timestamp }]);
  body.months.find((m) => m.month === A.monthOf(exports.at(-1).timestamp)).log = log;
  const { rev } = await post("sync", { ...body, rev: 0 });
  let pulled = await post("pull", { tag });
  assert(pulled.months.length > 12);
  assert.deepEqual(pulled.logs.map(([m]) => m), pulled.months.map(([m]) => m).filter((m) => m >= A.monthOf(exports[0].timestamp - 90 * 86400)));
  assert.deepEqual((await post("months", { tag, months: [pulled.months[0][0]] })).months[0].log, log);
  // A plan started long ago needs its finished upgrades from then on.
  await post("sync", { tag, plan: [], rev, journey: { starts: [exports[60].timestamp, 0] } });
  assert.equal((await post("pull", { tag })).logs[0][0], A.monthOf(exports[60].timestamp));
  // Only what was sent changed.
  const [old, recent] = [pulled.months[0], pulled.months.at(-1)];
  const one = await upload({ ...exports[0], timestamp: exports[0].timestamp + 9 });
  await post("sync", { tag, plan: [], rev: rev + 1, ...one });
  pulled = await post("pull", { tag });
  assert.deepEqual([pulled.months[0], pulled.months.at(-1)[1]], [old, recent[1] + 2]);
  // A save against an older revision changes no month either.
  await post("sync", { tag, plan: [], rev, ...one, months: [{ ...one.months[0], count: 4999 }] }, "a", 409);
  assert.equal(db.prepare("SELECT count(*) n FROM months WHERE count=4999").get().n, 0);
});
test("damaged, foreign and outdated requests are refused", async () => {
  const { post, session } = setup();
  await session("a");
  const raw = village(), tag = raw.tag, good = await upload(raw), [month] = good.months, body = { tag, rev: 0, plan: [], ...good };
  await post("sync", { tag, rev: 0, plan: [] }, "a", 400);
  await post("sync", { ...body, months: [] }, "a", 400);
  await post("sync", { ...body, latest: { ...raw, tag: "#OTHER" } }, "a", 400);
  for (const bad of [{ month: 202613 }, { month: 209901 }, { month: "1" }, { count: 0 }, { count: 1.5 }, { exports: "" }, { exports: 5 }, { log: "" }, { log: null }])
    await post("sync", { ...body, months: [{ ...month, ...bad }] }, "a", 400);
  await post("sync", { ...body, months: [{ ...month, exports: "x".repeat(700001) }] }, "a", 413);
  await post("sync", { ...body, months: 5 }, "a", 400);
  const { rev } = await post("sync", body);
  await post("sync", { ...body, rev, latest: { ...raw, timestamp: raw.timestamp - 1 } }, "a", 400);
  for (const months of [undefined, [0], Array(13).fill(month.month), ["202601"]]) await post("months", { tag, months }, "a", 400);
  // Pages from before months can't make sense of them.
  for (const path of ["pull", "sync"]) assert.match((await post(path, { ...body, format: undefined }, "a", 400)).error, /Reload/);
});
