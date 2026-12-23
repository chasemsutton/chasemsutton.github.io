import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} from "@simplewebauthn/server";
import {
  checkSettings,
  destination,
  dispatch,
  hookLimit,
  newSecret,
  protect,
  queue,
  test,
  upcoming,
} from "./notifications.js";
import catalog from "../clash/data/planner.json" with { type: "json" };
import "../clash/village-model.js";
import "../clash/history.js";
import "../clash/journey.js";
import "../clash/archive.js";

const Archive = VillageArchive;
// A month of exports every hour takes about 30 KB, so these only stop misuse.
const monthSize = 700000,
  villageSize = 20e6,
  monthsPerRequest = 12,
  pendingSize = 1e6;
// Filing takes time, so a run does a few uploads of one village. The next minute continues.
const filedPerRun = 3;
// A device stays signed in this long after its last visit.
const sessionLife = 30 * 86400;
const passkeyLimit = 10,
  deviceCodeLife = 600;

const now = () => Math.floor(Date.now() / 1000);
const random = () => crypto.randomUUID() + crypto.randomUUID();
const hash = async (text) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).toBase64();
// Codes people type: no letters that look like digits. Case, spaces and dashes don't matter.
const alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const newCode = (length) =>
  Array.from(crypto.getRandomValues(new Uint8Array(length)), (n) => alphabet[n % 32]).join("").match(/.{5}/g).join("-");
const codeHash = (code) =>
  hash(String(code).toUpperCase().replace(/[^0-9A-Z]/g, "").replaceAll("O", "0").replace(/[IL]/g, "1"));
function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}
function validate(f, message = "Invalid export, timer or plan.") {
  try {
    return f();
  } catch {
    fail(400, message);
  }
}
// Days end at midnight in the account's time zone.
const clockOf = (zone) => BuilderSchedule.wallClock(zone);
const dayOf = (zone, t) => Math.floor(clockOf(zone)(t) / 86400);
const nextDay = (zone, t) => BuilderSchedule.wallToUnix((dayOf(zone, t) + 1) * 86400, clockOf(zone));
function zoneOK(zone) {
  try {
    return typeof zone === "string" && zone.length <= 80 && !!clockOf(zone);
  } catch {
    return false;
  }
}
// Older rows store the goals array directly.
function settingsOf(village) {
  const stored = village ? JSON.parse(village.plan) : [];
  return { plan: [], events: [], boosts: [], seats: [], started: [], ...(Array.isArray(stored) ? { plan: stored } : stored) };
}
const sealed = async ([month, { exports, log }]) => ({
  month,
  count: exports ? VillageHistory.times(exports).length : 0,
  log: await Archive.seal(log),
  exports: exports ? await Archive.seal(exports) : "",
});
const opened = async ({ month, log, exports }) => [
  month,
  { log: await Archive.open(log), exports: exports ? await Archive.open(exports) : null },
];
// Reads a village's months. With a list, it looks up those instead of reading through all of them.
function monthsOf(sql, owner, tag) {
  const read = async (columns, list) => {
    const found = list
      ? sql(`SELECT ${columns} FROM json_each(?) CROSS JOIN months ON month=value WHERE owner=? AND tag=?`, JSON.stringify(list), owner, tag)
      : sql(`SELECT ${columns} FROM months WHERE owner=? AND tag=? ORDER BY month`, owner, tag);
    return (await found.all()).results;
  };
  return {
    read,
    list: async () => (await read("month")).map((m) => m.month),
    open: async (list) => new Map(await Promise.all((await read("month,log,exports", list)).map(opened))),
  };
}
// Saves months right after their village in the same batch, together or not at all.
const saveMonths = (sql, owner, tag, rev, changed) =>
  !changed.length
    ? []
    : [
        sql(
          `INSERT INTO months(owner,tag,month,rev,count,log,exports)
    SELECT ?,?,value->>'month',?,value->>'count',value->>'log',value->>'exports' FROM json_each(?) WHERE changes()=1
    ON CONFLICT(owner,tag,month) DO UPDATE SET rev=excluded.rev,count=excluded.count,log=excluded.log,exports=excluded.exports`,
          owner,
          tag,
          rev,
          JSON.stringify(changed),
        ),
      ];
// Files one village's waiting uploads: which upgrades finished, and when. Of the days that are
// over, only the last export stays.
export async function fileUploads(env, t) {
  const sql = (s, ...params) => env.DB.prepare(s).bind(...params);
  // Claimed for an hour first, so a run that gets cut off doesn't start over every minute.
  const village = await sql(
    "UPDATE villages SET filing=? WHERE filing<=? AND (owner,tag)=(SELECT owner,tag FROM villages WHERE filing<=? ORDER BY filing LIMIT 1) RETURNING *,(SELECT zone FROM accounts WHERE id=owner) zone",
    t + 3600,
    t,
    t,
  ).first();
  if (!village) return false;
  const { owner, tag, rev } = village,
    lines = village.pending.split("\n").filter(Boolean),
    saved = settingsOf(village);
  try {
    const uploads = lines.slice(0, filedPerRun).map((line) => JSON.parse(line));
    const { journey, months, store } = await Archive.settle(
      { ...saved, latest: JSON.parse(village.latest) },
      uploads,
      monthsOf(sql, owner, tag),
      catalog,
    );
    const rest = lines.slice(filedPerRun),
      seen = new Set();
    // Months are UTC, so a local day can begin in the month before.
    const from = uploads.map(({ exports }) => Archive.monthOf(VillageHistory.times(exports).at(-1)));
    const files = await store.open([...new Set([...months.keys(), ...from])]);
    for (const [month, file] of [...files].sort(([a], [b]) => b - a)) {
      const exports = file.exports && VillageHistory.daily(file.exports, t, clockOf(village.zone), seen);
      if (exports !== file.exports) months.set(month, { ...file, exports });
    }
    const changed = await Promise.all([...months].map(sealed));
    // An upload or save that came in between wins, and this tries again later.
    await env.DB.batch([
      sql(
        "UPDATE villages SET rev=rev+1,plan=?,pending=?,filing=? WHERE owner=? AND tag=? AND rev=?",
        JSON.stringify({ ...saved, journey }),
        rest.map((line) => line + "\n").join(""),
        rest.length ? t : null,
        owner,
        tag,
        rev,
      ),
      ...saveMonths(sql, owner, tag, rev + 1, changed),
    ]);
  } catch (e) {
    // Keep them and let the other villages go first.
    console.error("Filing failed", e.message);
    await sql("UPDATE villages SET filing=? WHERE owner=? AND tag=? AND rev=?", t + 86400, owner, tag, rev).run();
  }
  return true;
}
// Rebuild what each destination will hear about one village. A later save wins.
async function requeue(sql, owner, { tag, rev, raw, saved, rows }, hooks, t, unsent = []) {
  if (!hooks.length) return;
  const alerts = upcoming(raw, saved, t, rows, JSON.parse(hooks[0].settings).zone);
  for (const { id, settings } of hooks) {
    const old = unsent.find((q) => q.hook === id);
    const jobs = queue(alerts, raw, JSON.parse(settings), t, old ? JSON.parse(old.jobs) : []);
    await sql(
      `INSERT OR REPLACE INTO queues(hook,owner,tag,rev,jobs,due)
      SELECT h.id,v.owner,v.tag,v.rev,?,? FROM hooks h JOIN villages v ON v.owner=h.owner
      WHERE h.id=? AND v.owner=? AND v.tag=? AND v.rev=?`,
      JSON.stringify(jobs),
      jobs[0]?.send ?? null,
      id,
      owner,
      tag,
      rev,
    ).run();
  }
}
async function requeueAll(sql, owner, hooks, t, unsent = []) {
  const { results } = await sql("SELECT tag,rev,latest,plan FROM villages WHERE owner=?", owner).all();
  for (const v of results)
    await requeue(
      sql,
      owner,
      { tag: v.tag, rev: v.rev, raw: JSON.parse(v.latest), saved: settingsOf(v) },
      hooks,
      t,
      unsent.filter((q) => q.tag === v.tag),
    );
}
async function bodyOf(req) {
  if (!req.headers.get("content-type")?.startsWith("application/json")) fail(415, "JSON required.");
  let size = 0;
  const chunks = [];
  if (req.body)
    for await (const chunk of req.body) {
      if ((size += chunk.length) > 1050000) fail(413, "Upload too large.");
      chunks.push(chunk);
    }
  try {
    return JSON.parse(await new Blob(chunks).text());
  } catch {
    fail(400, "Invalid JSON.");
  }
}

async function handle(req, env, site) {
  const sql = (s, ...params) => env.DB.prepare(s).bind(...params);
  const path = new URL(req.url).pathname,
    t = now(),
    rpID = new URL(site).hostname;
  if (req.method === "GET" && path === "/health")
    return { ok: !!(await sql("SELECT 1 FROM accounts LIMIT 0").all()) };
  if (req.method !== "POST") fail(405, "Use POST.");
  if (env.LIMIT && !(await env.LIMIT.limit({ key: req.headers.get("CF-Connecting-IP") || "local" })).success)
    fail(429, "Try again in a minute.");
  const body = await bodyOf(req);
  if (!body || typeof body !== "object") fail(400, "Invalid request.");
  const bearer = req.headers.get("Authorization")?.match(/^Bearer (.+)$/)?.[1];
  // Signs in, makes an account, or adds a passkey to the account a code belongs to.
  if (path === "/auth/start") {
    const id = crypto.randomUUID(),
      code = body.code === undefined ? null : await codeHash(body.code),
      kind = body.register || code ? "create" : "get";
    const owner = code
      ? (await sql("SELECT owner FROM codes WHERE hash=? AND (expires IS NULL OR expires>?)", code, t).first())?.owner
      : id;
    if (!owner) fail(400, "That code didn’t work. Check it, or get a new one.");
    const { results: have } = await sql("SELECT credential id FROM passkeys WHERE owner=? AND site=?", owner, rpID).all();
    const options =
      kind === "create"
        ? await generateRegistrationOptions({
            rpName: "ClashPlan",
            rpID,
            userName: "Village " + owner.slice(0, 8),
            userID: new TextEncoder().encode(owner),
            excludeCredentials: have.map(({ id }) => ({ id })),
            supportedAlgorithmIDs: [-7, -257],
            authenticatorSelection: { residentKey: "required", userVerification: "required" },
          })
        : await generateAuthenticationOptions({ rpID, userVerification: "required" });
    await sql("INSERT INTO challenges(id,challenge,kind,expires,code) VALUES(?,?,?,?,?)", id, options.challenge, kind, t + 180, code).run();
    return { id, options };
  }
  if (path === "/auth/finish") {
    const challenge = await sql(
      "DELETE FROM challenges WHERE id=? AND expires>? RETURNING *",
      body.id || "",
      t,
    ).first();
    if (!challenge) fail(401, "Passkey request expired.");
    const response = body.credential;
    const config = {
      response,
      expectedOrigin: site,
      expectedRPID: rpID,
      expectedChallenge: challenge.challenge,
      requireUserVerification: true,
    };
    let owner, passkey;
    if (challenge.kind === "create") {
      const result = await verifyRegistrationResponse({ ...config, supportedAlgorithmIDs: [-7, -257] }).catch(
        () => null,
      );
      if (!result?.verified) fail(401, "Registration failed.");
      const c = result.registrationInfo.credential,
        { code } = challenge;
      const name = (typeof body.name === "string" && body.name.trim().slice(0, 40)) || "Passkey";
      const add = (from, ...args) =>
        sql(
          `INSERT INTO passkeys(credential,site,name,public_key,counter,created,owner) SELECT ?,?,?,?,?,?,${from} RETURNING owner`,
          ...[c.id, rpID, name, new Uint8Array(c.publicKey).toBase64(), c.counter, t],
          ...args,
        );
      // A code is used up here and not before, so closing the passkey prompt doesn't cost it.
      const done = await env.DB.batch(
        code
          ? [
              add("owner FROM codes WHERE hash=? AND (expires IS NULL OR expires>?)", code, t),
              sql("DELETE FROM codes WHERE hash=?", code),
            ]
          : [
              sql("INSERT INTO accounts(id) SELECT ? WHERE (SELECT count(*) FROM accounts)<25", challenge.id),
              add("id FROM accounts WHERE id=?", challenge.id),
            ],
      );
      owner = done[code ? 0 : 1].results[0]?.owner;
      if (!owner) code ? fail(400, "That code was already used or has expired.") : fail(403, "Preview account limit reached.");
      passkey = c.id;
    } else {
      const account = await sql("SELECT * FROM passkeys WHERE credential=?", response?.id || "").first();
      if (!account) fail(401, "Unknown passkey.");
      const result = await verifyAuthenticationResponse({
        ...config,
        credential: {
          id: account.credential,
          publicKey: Uint8Array.fromBase64(account.public_key),
          counter: account.counter,
        },
      }).catch(() => null);
      if (!result?.verified) fail(401, "Sign-in failed.");
      ({ owner } = account);
      passkey = account.credential;
      const updated = await sql(
        "UPDATE passkeys SET counter=? WHERE credential=? AND counter=?",
        result.authenticationInfo.newCounter,
        passkey,
        account.counter,
      ).run();
      if (!updated.meta.changes) fail(409, "Sign in again.");
    }
    const token = random();
    await env.DB.batch([
      sql("INSERT INTO sessions(hash,owner,expires,passkey) VALUES(?,?,?,?)", await hash(token), owner, t + sessionLife, passkey),
      // Someone already signed in here added a passkey. The new session takes over.
      ...(bearer ? [sql("DELETE FROM sessions WHERE hash=?", await hash(bearer))] : []),
    ]);
    return { token, owner };
  }
  if (!bearer) fail(401, "Sign in first.");
  const digest = await hash(bearer),
    upload = path === "/v1/exports";
  const account = await (
    upload
      ? sql("SELECT * FROM accounts WHERE upload=?", digest)
      : sql(
          "SELECT a.*,s.passkey FROM accounts a JOIN sessions s ON s.owner=a.id WHERE s.hash=? AND s.expires>?",
          digest,
          t,
        )
  ).first();
  if (!account) fail(401, "Token expired or invalid.");
  const owner = account.id;
  if (path === "/logout") {
    await sql("DELETE FROM sessions WHERE hash=?", digest).run();
    return { ok: true };
  }
  if (path === "/delete-account") {
    await sql("DELETE FROM accounts WHERE id=?", owner).run();
    return { ok: true };
  }
  if (path === "/villages/delete") {
    await sql("DELETE FROM villages WHERE owner=? AND tag=?", owner, String(body.tag)).run();
    return { ok: true };
  }
  if (path === "/account") {
    await sql("UPDATE sessions SET expires=? WHERE hash=? AND expires<?", t + sessionLife, digest, t + sessionLife - 86400).run();
    // Pages say where their device is. That never replaces a choice, unless `auto` says the person just made one.
    const auto = body.auto === undefined ? account.auto : Number(!!body.auto),
      told = (body.auto !== undefined || !!account.auto) && zoneOK(body.zone),
      moved = told && body.zone !== account.zone;
    if (moved || (told && auto !== account.auto)) {
      await env.DB.batch([
        sql("UPDATE accounts SET zone=?,auto=? WHERE id=?", body.zone, auto, owner),
        sql("UPDATE hooks SET settings=json_set(settings,'$.zone',?) WHERE owner=?", body.zone, owner),
      ]);
      Object.assign(account, { zone: body.zone, auto });
    }
    const { results } = await sql("SELECT tag,rev,coalesce(json_extract(plan,'$.name'),'') name FROM villages WHERE owner=? ORDER BY tag", owner).all();
    const hooks = await sql(
      "SELECT id,kind,name,settings,paused,sent,error FROM hooks WHERE owner=? ORDER BY created,id",
      owner,
    ).all();
    // Quiet hours move with it.
    const quiet = moved ? hooks.results.filter((h) => JSON.parse(h.settings).quiet) : [];
    if (quiet.length) {
      const unsent = await sql("SELECT hook,tag,jobs FROM queues WHERE owner=?", owner).all();
      await requeueAll(sql, owner, quiet, t, unsent.results);
    }
    const passkeys = await sql("SELECT credential id,name,site,created FROM passkeys WHERE owner=? ORDER BY created,rowid", owner).all();
    const recovery = await sql("SELECT created FROM codes WHERE owner=? AND kind='recovery'", owner).first();
    return {
      owner,
      passkeys: passkeys.results.map((p) => ({ ...p, current: p.id === account.passkey })),
      recovery: recovery?.created ?? null,
      zone: account.zone,
      auto: !!account.auto,
      villages: results,
      hasToken: !!account.upload,
      hooks: hooks.results.map((h) => ({ ...h, settings: JSON.parse(h.settings), paused: !!h.paused })),
      canNotify: !!env.HOOK_KEY,
    };
  }
  if (path === "/codes") {
    const kind = body.recovery ? "recovery" : "device";
    if (kind === "device" && (await sql("SELECT count(*) n FROM passkeys WHERE owner=?", owner).first()).n >= passkeyLimit)
      fail(409, `Up to ${passkeyLimit} passkeys. Remove one first.`);
    const code = newCode(kind === "recovery" ? 25 : 10);
    // A new one replaces the last.
    await sql(
      "INSERT OR REPLACE INTO codes(hash,owner,kind,created,expires) VALUES(?,?,?,?,?)",
      await codeHash(code),
      owner,
      kind,
      t,
      kind === "recovery" ? null : t + deviceCodeLife,
    ).run();
    return { kind, code };
  }
  if (path === "/passkeys/delete") {
    if (body.id === account.passkey) fail(409, "You’re signed in with this passkey. Sign in with another one to remove it.");
    await sql("DELETE FROM passkeys WHERE credential=? AND owner=?", String(body.id), owner).run();
    return { ok: true };
  }
  if (path === "/token") {
    const key = body.revoke ? null : random();
    await sql("UPDATE accounts SET upload=? WHERE id=?", key ? await hash(key) : null, owner).run();
    return { key };
  }
  if (path === "/hooks/save") {
    if (!env.HOOK_KEY) fail(503, "Notifications aren't set up yet.");
    const settings = JSON.stringify(validate(() => checkSettings(body.settings), "Check what to be told about."));
    const to = body.url ? destination(body.url) : null;
    if (body.url ? !to : !body.id) fail(400, "Use a Discord webhook or another public https:// address.");
    const old = body.id && (await sql("SELECT * FROM hooks WHERE id=? AND owner=?", body.id, owner).first());
    if (body.id && !old) fail(404, "That destination was removed.");
    const name =
      (typeof body.name === "string" && body.name.trim().slice(0, 40)) ||
      (to ? (to.kind === "discord" ? "Discord" : new URL(to.url).hostname.slice(0, 40)) : old.name);
    const kind = to?.kind ?? old.kind;
    // Shown once, so the receiver can check that messages come from here.
    const secret = kind === "webhook" && !old?.secret ? newSecret() : null;
    const id = old ? old.id : crypto.randomUUID();
    const row = [
      kind,
      name,
      to ? await protect(env.HOOK_KEY, to.url, owner) : old.target,
      kind === "discord" ? null : secret ? await protect(env.HOOK_KEY, secret, owner) : old.secret,
      settings,
    ];
    const saved = await (
      old
        ? sql(
            "UPDATE hooks SET kind=?,name=?,target=?,secret=?,settings=?,paused=0,fails=0,error=NULL WHERE id=? RETURNING id",
            ...row,
            id,
          )
        : sql(
            `INSERT INTO hooks(kind,name,target,secret,settings,id,owner,created)
            SELECT ?,?,?,?,?,?,?,? WHERE (SELECT count(*) FROM hooks WHERE owner=?)<? RETURNING id`,
            ...row,
            id,
            owner,
            t,
            owner,
            hookLimit,
          )
    ).first();
    if (!saved) fail(409, `Up to ${hookLimit} destinations. Remove one first.`);
    await requeueAll(sql, owner, [{ id, settings }], t);
    return { id, secret };
  }
  if (path === "/hooks/delete") {
    await sql("DELETE FROM hooks WHERE id=? AND owner=?", String(body.id), owner).run();
    return { ok: true };
  }
  if (path === "/hooks/test") {
    const hook = await sql(
      "UPDATE hooks SET tested=? WHERE id=? AND owner=? AND tested<=? RETURNING *",
      t,
      String(body.id),
      owner,
      t - 10,
    ).first();
    if (!hook) fail(429, "Wait a few seconds before testing again.");
    return { problem: await test(env, hook, t) };
  }
  if (!upload && !["/pull", "/months", "/sync"].includes(path)) fail(404, "Unknown request.");
  // A page left open since before histories were filed by month can't read or save them.
  if (!upload && body.format !== 2) fail(400, "Reload this page to update ClashPlan.");
  const tag = body.tag;
  if (!VillageModel.tagOK(tag) || tag === "#DEMO") fail(400, "Use a real village export.");
  const months = monthsOf(sql, owner, tag);
  if (path === "/months") {
    const list = body.months;
    if (!Array.isArray(list) || list.length > monthsPerRequest || !list.every(Archive.monthOK))
      fail(400, `Ask for up to ${monthsPerRequest} months.`);
    return { months: await months.read("month,rev,count,log,exports", list) };
  }
  const waiting = path === "/pull" ? "pending" : "length(pending) pending";
  const old = await sql(`SELECT rev,latest,plan,uploads,day,${waiting} FROM villages WHERE owner=? AND tag=?`, owner, tag).first();
  const known = old ? JSON.parse(old.latest) : null,
    before = settingsOf(old);
  if (path === "/pull") {
    if (!old) fail(404, "Village unavailable.");
    // Older months wait until someone looks into them.
    const from = Archive.windowStart({ latest: known, journey: before.journey });
    const list = await months.read(`month,rev,count,CASE WHEN month>=${from} THEN log END log`);
    return {
      tag,
      latest: known,
      ...before,
      rev: old.rev,
      months: list.map(({ month, rev, count }) => [month, rev, count]),
      logs: list.filter((m) => m.log).map(({ month, log }) => [month, log]),
      pending: old.pending,
    };
  }
  if (!upload && body.rev !== (old?.rev || 0))
    fail(409, "Cloud changed. Download a backup and pull the cloud version before editing again.");
  // Never an earlier day, so changing time zones doesn't start the count again.
  const day = Math.max(dayOf(account.zone, t), old?.day || 0),
    uploads = (old?.day === day ? old.uploads : 0) + Number(upload);
  if (uploads > 24) fail(429, "Daily upload limit reached.");
  const saved = { ...before };
  let raw = upload ? body : (body.latest ?? known),
    changed = [];
  validate(() => {
    if (VillageModel.check(raw).tag !== tag || (!upload && raw.timestamp < known?.timestamp)) throw Error();
  });
  let entry = "",
    rows;
  if (upload && old) {
    const newer = raw.timestamp > known.timestamp;
    // An upgrade marked as started on the site that this export doesn't show is news too.
    const same = raw.timestamp === known.timestamp ? known : saved.started.every((s) => s.start >= raw.timestamp) &&
      VillageHistory.unchanged(known, raw) && VillageHistory.later(known, raw.timestamp);
    if (same) {
      await sql(
        `UPDATE villages SET uploads=?,day=?${newer ? ",latest=?,rev=rev+1" : ""} WHERE owner=? AND tag=? AND rev=?`,
        ...[uploads, day, ...(newer ? [JSON.stringify(same)] : []), owner, tag, old.rev],
      ).run();
      return { accepted: true, changed: false };
    }
    if (old.pending > pendingSize) fail(503, "Earlier uploads are still being filed. Try again later.");
    entry = JSON.stringify(Archive.waiting(raw, newer ? known : null, before)) + "\n";
    // As in the browser, running upgrades keep the builder numbers they had.
    if (newer) {
      rows = VillageModel.inventory(raw, catalog);
      saved.seats = VillageForecast.carry(VillageForecast.inventory(known, catalog, before), raw, catalog, rows);
    } else raw = known;
  } else if (upload) {
    const next = await Archive.add({ ...before, latest: null }, Archive.file([raw]), months, catalog);
    saved.journey = next.journey;
    changed = await Promise.all([...next.months].map(sealed));
  } else {
    // Clients that don't know a setting leave the saved one alone.
    const checks = {
      name: VillageModel.checkName,
      events: VillageModel.checkEvents,
      boosts: VillageModel.checkBoosts,
      goldPass: VillageModel.checkGoldPass,
      seats: VillageModel.checkSeats,
      started: VillageModel.checkStarted,
      journey: ({ log, ...rest }) => VillageJourney.check(rest),
    };
    validate(() => {
      saved.plan = VillageModel.checkPlan(body.plan);
      for (const [key, check] of Object.entries(checks)) if (body[key] !== undefined) saved[key] = check(body[key]);
      if (body.pass !== undefined)
        saved.pass = VillageModel.goldPassTiers.includes(body.pass)
          ? { pct: body.pass, season: BuilderSchedule.goldPassSeason(t) }
          : null;
      // The browser has combined these already, so they're kept as they come. It checks
      // every export again when it opens them.
      changed = (body.months ?? []).map(({ month, count, log, exports }) => {
        if (!Archive.monthOK(month) || month > Archive.monthOf(t + 300) || !Number.isSafeInteger(count) || count < 0 ||
            count > 5000 || typeof log !== "string" || !log || typeof exports !== "string" || !exports !== !count) throw Error();
        return { month, count, log, exports };
      });
      if (!old && !changed.length) throw Error();
    });
  }
  // The finished upgrades are filed with their months.
  if (saved.journey) delete saved.journey.log;
  saved.started = saved.started.filter((s) => s.start >= raw.timestamp);
  if (changed.some((m) => m.log.length + m.exports.length > monthSize)) fail(413, "Too many exports in one month.");
  if (!upload && changed.length) {
    const { size } = await sql(
      "SELECT coalesce(sum(length(log)+length(exports)),0) size FROM months WHERE owner=? AND tag=?",
      owner,
      tag,
    ).first();
    if (size > villageSize) fail(413, "This village's history is full.");
  }
  const rev = (old?.rev || 0) + 1,
    args = [JSON.stringify(raw), JSON.stringify(saved), uploads, day];
  const [village] = await env.DB.batch([
    old
      ? sql(
          `UPDATE villages SET rev=rev+1,latest=?,plan=?,uploads=?,day=?${entry && ",pending=pending||?,filing=coalesce(filing,?)"}
    WHERE owner=? AND tag=? AND rev=? RETURNING rev`,
          ...args,
          // Once the day is over, spread out.
          ...(entry ? [entry, nextDay(account.zone, t) + (t % 3600)] : []),
          owner,
          tag,
          old.rev,
        )
      : sql(
          `INSERT OR IGNORE INTO villages(owner,tag,rev,latest,plan,uploads,day)
    SELECT ?,?,1,?,?,?,? WHERE (SELECT count(*) FROM villages WHERE owner=?)<5 RETURNING rev`,
          owner,
          tag,
          ...args,
          owner,
        ),
    ...saveMonths(sql, owner, tag, rev, changed),
  ]);
  const row = village.results[0];
  if (!row) fail(409, "Concurrent update or five-village limit. Refresh and retry.");
  const { results: hooks } = await sql("SELECT id,settings FROM hooks WHERE owner=?", owner).all();
  if (hooks.length) {
    const { results: unsent } = await sql("SELECT hook,jobs FROM queues WHERE owner=? AND tag=?", owner, tag).all();
    await requeue(sql, owner, { tag, rev: row.rev, raw, saved, rows }, hooks, t, unsent);
  }
  return upload ? { accepted: true } : { rev: row.rev };
}

export default {
  async fetch(req, env) {
    // The addresses the planner is at, the main one first. It serves the pages too, from `assets`.
    const sites = env.SITES.split(" "),
      origin = req.headers.get("Origin");
    if (sites[0].startsWith("https://") && new URL(req.url).protocol !== "https:")
      return new Response("HTTPS required", { status: 403 });
    if (origin && !sites.includes(origin)) return new Response(null, { status: 403 });
    const site = origin || sites[0];
    const headers = {
      "Access-Control-Allow-Origin": site,
      "Access-Control-Allow-Headers": "content-type,authorization",
      "Access-Control-Allow-Methods": "POST,GET,OPTIONS",
      "Access-Control-Max-Age": "7200",
      "Cache-Control": "no-store",
      Vary: "Origin",
    };
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
    try {
      return Response.json(await handle(req, env, site), { headers });
    } catch (e) {
      return Response.json(
        { error: e.status ? e.message : "Service unavailable." },
        { status: e.status || 500, headers },
      );
    }
  },
  async scheduled(event, env) {
    const t = now();
    await dispatch(env, t);
    await fileUploads(env, t);
    if (new Date(event.scheduledTime).getUTCMinutes() % 10 === 0)
      await env.DB.batch(
        ["sessions", "challenges", "codes"].map((table) =>
          env.DB.prepare("DELETE FROM " + table + " WHERE expires<=?").bind(t),
        ),
      );
  },
};
