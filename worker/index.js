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

// A packed export takes a few hundred bytes, so a cloud village can keep a long history.
const exportLimit = 365;
// A device stays signed in this long after its last visit.
const sessionLife = 30 * 86400;

const now = () => Math.floor(Date.now() / 1000);
const random = () => crypto.randomUUID() + crypto.randomUUID();
const hash = async (text) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).toBase64();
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
// Older rows store the goals array directly.
function settingsOf(village) {
  const stored = village ? JSON.parse(village.plan) : [];
  return { plan: [], events: [], boosts: [], seats: [], started: [], ...(Array.isArray(stored) ? { plan: stored } : stored) };
}
// Rebuild what each destination will hear about one village. A later save wins.
async function requeue(sql, owner, { tag, rev, raw, saved }, hooks, t, unsent = []) {
  if (!hooks.length) return;
  const alerts = upcoming(raw, saved, t);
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

async function handle(req, env) {
  const sql = (s, ...params) => env.DB.prepare(s).bind(...params);
  const path = new URL(req.url).pathname,
    t = now(),
    rpID = new URL(env.SITE).hostname;
  if (req.method === "GET" && path === "/health")
    return { ok: !!(await sql("SELECT 1 FROM accounts LIMIT 0").all()) };
  if (req.method !== "POST") fail(405, "Use POST.");
  if (env.LIMIT && !(await env.LIMIT.limit({ key: req.headers.get("CF-Connecting-IP") || "local" })).success)
    fail(429, "Try again in a minute.");
  const body = await bodyOf(req);
  if (!body || typeof body !== "object") fail(400, "Invalid request.");
  if (path === "/auth/start") {
    const id = crypto.randomUUID(),
      kind = body.register ? "create" : "get";
    const options =
      kind === "create"
        ? await generateRegistrationOptions({
            rpName: "Clash Reference Preview",
            rpID,
            userName: "Village " + id.slice(0, 8),
            userID: new TextEncoder().encode(id),
            supportedAlgorithmIDs: [-7, -257],
            authenticatorSelection: { residentKey: "required", userVerification: "required" },
          })
        : await generateAuthenticationOptions({ rpID, userVerification: "required" });
    await sql("INSERT INTO challenges VALUES(?,?,?,?)", id, options.challenge, kind, t + 180).run();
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
      expectedOrigin: env.SITE,
      expectedRPID: rpID,
      expectedChallenge: challenge.challenge,
      requireUserVerification: true,
    };
    let owner;
    if (challenge.kind === "create") {
      const result = await verifyRegistrationResponse({ ...config, supportedAlgorithmIDs: [-7, -257] }).catch(
        () => null,
      );
      if (!result?.verified) fail(401, "Registration failed.");
      const c = result.registrationInfo.credential;
      owner = body.id;
      const created = await sql(
        "INSERT INTO accounts(id,credential,public_key,counter) SELECT ?,?,?,? WHERE (SELECT count(*) FROM accounts)<25",
        owner,
        c.id,
        new Uint8Array(c.publicKey).toBase64(),
        c.counter,
      ).run();
      if (!created.meta.changes) fail(403, "Preview account limit reached.");
    } else {
      const account = await sql("SELECT * FROM accounts WHERE credential=?", response?.id || "").first();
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
      owner = account.id;
      const updated = await sql(
        "UPDATE accounts SET counter=? WHERE id=? AND counter=?",
        result.authenticationInfo.newCounter,
        owner,
        account.counter,
      ).run();
      if (!updated.meta.changes) fail(409, "Sign in again.");
    }
    const token = random();
    await sql("INSERT INTO sessions VALUES(?,?,?)", await hash(token), owner, t + sessionLife).run();
    return { token, owner };
  }
  const bearer = req.headers.get("Authorization")?.match(/^Bearer (.+)$/)?.[1];
  if (!bearer) fail(401, "Sign in first.");
  const digest = await hash(bearer),
    upload = path === "/v1/exports";
  const account = await (
    upload
      ? sql("SELECT * FROM accounts WHERE upload=?", digest)
      : sql(
          "SELECT a.* FROM accounts a JOIN sessions s ON s.owner=a.id WHERE s.hash=? AND s.expires>?",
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
    const { results } = await sql("SELECT tag,rev,coalesce(json_extract(plan,'$.name'),'') name FROM villages WHERE owner=? ORDER BY tag", owner).all();
    const hooks = await sql(
      "SELECT id,kind,name,settings,paused,sent,error FROM hooks WHERE owner=? ORDER BY created,id",
      owner,
    ).all();
    return {
      owner,
      villages: results,
      hasToken: !!account.upload,
      hooks: hooks.results.map((h) => ({ ...h, settings: JSON.parse(h.settings), paused: !!h.paused })),
      canNotify: !!env.HOOK_KEY,
    };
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
    const { results } = await sql("SELECT tag,rev,snapshots,plan FROM villages WHERE owner=?", owner).all();
    for (const v of results)
      await requeue(
        sql,
        owner,
        { tag: v.tag, rev: v.rev, raw: VillageHistory.latest(JSON.parse(v.snapshots)), saved: settingsOf(v) },
        [{ id, settings }],
        t,
      );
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
  if (!upload && path !== "/pull" && path !== "/sync") fail(404, "Unknown request.");
  const tag = body.tag;
  if (!VillageModel.tagOK(tag) || tag === "#DEMO") fail(400, "Use a real village export.");
  const old = await sql("SELECT * FROM villages WHERE owner=? AND tag=?", owner, tag).first();
  const stored = old ? JSON.parse(old.snapshots) : null,
    before = settingsOf(old);
  if (path === "/pull") {
    if (!old) fail(404, "Village unavailable.");
    return { tag, exports: stored, ...before, rev: old.rev };
  }
  if (!upload && body.rev !== (old?.rev || 0))
    fail(409, "Cloud changed. Download a backup and pull the cloud version before editing again.");
  const day = Math.floor(t / 86400),
    uploads = (old?.day === day ? old.uploads : 0) + Number(upload);
  if (uploads > 24) fail(429, "Daily upload limit reached.");
  const incoming = upload ? [body] : body.exports;
  const count = validate(() => VillageHistory.times(incoming).length);
  if (!count || count > exportLimit) fail(400, `Send 1–${exportLimit} exports.`);
  const history = validate(() =>
    VillageHistory.merge(stored, incoming, exportLimit, (raw) => {
      if (VillageModel.check(raw).tag !== tag) throw Error();
    }),
  );
  const data = JSON.stringify(history),
    raw = VillageHistory.latest(history);
  if (new TextEncoder().encode(data).length > 900000) fail(413, "Cloud history exceeds 900 KB.");
  // Clients that don't know a setting leave the saved one alone.
  const checks = {
    name: VillageModel.checkName,
    events: VillageModel.checkEvents,
    boosts: VillageModel.checkBoosts,
    goldPass: VillageModel.checkGoldPass,
    seats: VillageModel.checkSeats,
    started: VillageModel.checkStarted,
    journey: VillageJourney.check,
  };
  const saved = { ...before };
  if (upload) {
    // As in the browser, running upgrades keep the builder numbers they had.
    if (old && raw.timestamp > VillageHistory.latest(stored).timestamp)
      saved.seats = VillageForecast.carry(
        VillageForecast.inventory(VillageHistory.latest(stored), catalog, before),
        raw,
        catalog,
      );
  } else
    validate(() => {
      saved.plan = VillageModel.checkPlan(body.plan);
      for (const [key, check] of Object.entries(checks)) if (body[key] !== undefined) saved[key] = check(body[key]);
      if (body.pass !== undefined)
        saved.pass = VillageModel.goldPassTiers.includes(body.pass)
          ? { pct: body.pass, season: BuilderSchedule.goldPassSeason(t) }
          : null;
    });
  saved.started = saved.started.filter((s) => s.start >= raw.timestamp);
  const args = [data, JSON.stringify(saved), uploads, day];
  const row = await (
    old
      ? sql(
          `UPDATE villages SET rev=rev+1,snapshots=?,plan=?,uploads=?,day=?
    WHERE owner=? AND tag=? AND rev=? RETURNING rev`,
          ...args,
          owner,
          tag,
          old.rev,
        )
      : sql(
          `INSERT OR IGNORE INTO villages(owner,tag,rev,snapshots,plan,uploads,day)
    SELECT ?,?,1,?,?,?,? WHERE (SELECT count(*) FROM villages WHERE owner=?)<5 RETURNING rev`,
          owner,
          tag,
          ...args,
          owner,
        )
  ).first();
  if (!row) fail(409, "Concurrent update or five-village limit. Refresh and retry.");
  const { results: hooks } = await sql("SELECT id,settings FROM hooks WHERE owner=?", owner).all();
  if (hooks.length) {
    const { results: unsent } = await sql("SELECT hook,jobs FROM queues WHERE owner=? AND tag=?", owner, tag).all();
    await requeue(sql, owner, { tag, rev: row.rev, raw, saved }, hooks, t, unsent);
  }
  return upload ? { accepted: true } : { rev: row.rev };
}

export default {
  async fetch(req, env) {
    if (env.SITE.startsWith("https://") && new URL(req.url).protocol !== "https:")
      return new Response("HTTPS required", { status: 403 });
    const origin = req.headers.get("Origin");
    if (origin && origin !== env.SITE) return new Response(null, { status: 403 });
    const headers = {
      "Access-Control-Allow-Origin": env.SITE,
      "Access-Control-Allow-Headers": "content-type,authorization",
      "Access-Control-Allow-Methods": "POST,GET,OPTIONS",
      "Cache-Control": "no-store",
      Vary: "Origin",
    };
    if (req.method === "OPTIONS") return new Response(null, { status: 204, headers });
    try {
      return Response.json(await handle(req, env), { headers });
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
    if (new Date(event.scheduledTime).getUTCMinutes() % 10 === 0)
      await env.DB.batch(
        ["sessions", "challenges"].map((table) =>
          env.DB.prepare("DELETE FROM " + table + " WHERE expires<=?").bind(t),
        ),
      );
  },
};
