import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} from "@simplewebauthn/server";
import { dispatch, pending, protect, validHook } from "./notifications.js";
import "../clash/village-model.js";
import "../clash/journey.js";

const now = () => Math.floor(Date.now() / 1000);
const random = () => crypto.randomUUID() + crypto.randomUUID();
const hash = async (text) =>
  new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))).toBase64();
function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}
function validate(f) {
  try {
    return f();
  } catch {
    fail(400, "Invalid export, timer or plan.");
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
    await sql("INSERT INTO sessions VALUES(?,?,?)", await hash(token), owner, t + 86400).run();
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
  if (path === "/account") {
    const { results } = await sql("SELECT tag,rev FROM villages WHERE owner=? ORDER BY tag", owner).all();
    return {
      owner,
      villages: results,
      hasToken: !!account.upload,
      webhook: !!account.webhook,
      canNotify: !!env.HOOK_KEY,
    };
  }
  if (path === "/token") {
    const key = body.revoke ? null : random();
    await sql("UPDATE accounts SET upload=? WHERE id=?", key ? await hash(key) : null, owner).run();
    return { key };
  }
  if (path === "/webhook") {
    if (body.url && (!env.HOOK_KEY || !validHook(body.url)))
      fail(400, "Use a Discord webhook URL without query parameters.");
    const hook = body.url ? await protect(env.HOOK_KEY, body.url, owner) : null;
    const { results } = await sql("SELECT tag,rev,snapshots FROM villages WHERE owner=?", owner).all();
    await env.DB.batch([
      sql("UPDATE accounts SET webhook=? WHERE id=?", hook, owner),
      ...results.map((v) => {
        const jobs = hook ? pending(JSON.parse(v.snapshots)[0], t) : [];
        return sql(
          "UPDATE villages SET jobs=?,due=?,attempts=0 WHERE owner=? AND tag=? AND rev=?",
          JSON.stringify(jobs),
          jobs[0]?.at ?? null,
          owner,
          v.tag,
          v.rev,
        );
      }),
    ]);
    return { ok: true };
  }
  if (!upload && path !== "/pull" && path !== "/sync") fail(404, "Unknown request.");
  const tag = body.tag;
  if (!VillageModel.tagOK(tag) || tag === "#DEMO") fail(400, "Use a real village export.");
  const old = await sql("SELECT * FROM villages WHERE owner=? AND tag=?", owner, tag).first();
  const previous = old ? JSON.parse(old.snapshots) : [];
  // Older rows store the goals array directly. Preserve extra settings for legacy clients.
  const stored = old ? JSON.parse(old.plan) : [];
  const savedPlan = Array.isArray(stored) ? { plan: stored, events: [], boosts: [] } : { boosts: [], ...stored };
  if (path === "/pull") {
    if (!old) fail(404, "Village unavailable.");
    return { tag, exports: previous, ...savedPlan, rev: old.rev };
  }
  if (!upload && body.rev !== (old?.rev || 0))
    fail(409, "Cloud changed. Download a backup and pull the cloud version before editing again.");
  const day = Math.floor(t / 86400),
    uploads = (old?.day === day ? old.uploads : 0) + Number(upload);
  if (uploads > 24) fail(429, "Daily upload limit reached.");
  const incoming = upload ? [body] : body.exports;
  if (!Array.isArray(incoming) || !incoming.length || incoming.length > 30) fail(400, "Send 1–30 exports.");
  validate(() =>
    incoming.forEach((raw) => {
      if (VillageModel.check(raw).tag !== tag) throw Error();
    }),
  );
  const snapshots = VillageModel.merge(incoming, previous).slice(0, 30);
  const data = JSON.stringify(snapshots),
    plan = upload ? old?.plan || "[]" : JSON.stringify(validate(() => ({
      plan: VillageModel.checkPlan(body.plan),
      events: body.events === undefined ? savedPlan.events : VillageModel.checkEvents(body.events),
      boosts: body.boosts === undefined ? savedPlan.boosts : VillageModel.checkBoosts(body.boosts),
      goldPass: body.goldPass === undefined ? savedPlan.goldPass : VillageModel.checkGoldPass(body.goldPass),
      journey: body.journey === undefined ? savedPlan.journey : VillageJourney.check(body.journey),
    })));
  if (new TextEncoder().encode(data).length > 900000) fail(413, "Cloud history exceeds 900 KB.");
  const changed = snapshots[0].timestamp !== previous[0]?.timestamp;
  const jobs = changed ? validate(() => pending(snapshots[0], t)) : JSON.parse(old.jobs);
  const due = account.webhook ? (changed ? (jobs[0]?.at ?? null) : old.due) : null;
  const args = [data, plan, JSON.stringify(jobs), due, uploads, day];
  const saved = await (
    old
      ? sql(
          `UPDATE villages SET rev=rev+1,snapshots=?,plan=?,jobs=?,due=?,uploads=?,day=?,attempts=?
    WHERE owner=? AND tag=? AND rev=? AND due IS ? RETURNING rev`,
          ...args,
          changed ? 0 : old.attempts,
          owner,
          tag,
          old.rev,
          old.due,
        )
      : sql(
          `INSERT OR IGNORE INTO villages(owner,tag,rev,snapshots,plan,jobs,due,uploads,day)
    SELECT ?,?,1,?,?,?,?,?,? WHERE (SELECT count(*) FROM villages WHERE owner=?)<5 RETURNING rev`,
          owner,
          tag,
          ...args,
          owner,
        )
  ).first();
  if (!saved) fail(409, "Concurrent update or five-village limit. Refresh and retry.");
  return upload ? { accepted: true } : { rev: saved.rev };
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
