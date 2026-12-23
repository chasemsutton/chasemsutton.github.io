import "../clash/village-model.js";
import "../clash/schedule.js";
import "../clash/events.js";
import "../clash/forecast.js";
import catalog from "../clash/data/planner.json" with { type: "json" };

const M = globalThis.VillageModel,
  B = globalThis.BuilderSchedule,
  F = globalThis.VillageForecast;
const encode = (text) => new TextEncoder().encode(text);
const integer = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;
export const hookLimit = 5;
const attemptLimit = 4,
  pauseAfter = 3;

// ---- destinations ----
const discord =
  /^https:\/\/(?:(?:canary|ptb)\.)?discord(?:app)?\.com(\/api\/webhooks\/\d{15,25}\/[a-zA-Z0-9_-]{40,180})$/;
// A Discord webhook or another public https address, or null. Cloudflare's network can't
// reach private ones; this also turns down names that only work on someone's own network.
export function destination(url) {
  if (typeof url !== "string" || url.length > 1000) return null;
  const path = url.trim().match(discord)?.[1];
  if (path) return { kind: "discord", url: "https://discord.com" + path };
  const at = URL.parse(url.trim());
  if (at?.protocol !== "https:" || at.username || at.password) return null;
  if (!["", "8443", "8123"].includes(at.port)) return null;
  const host = at.hostname.replace(/\.$/, "");
  if (/(^|\.)discord(app)?\.com$/.test(host)) return null;
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*\.(?=[a-z0-9-]*[a-z])[a-z0-9-]{2,}$/.test(host)) return null;
  if (/\.(localhost|local|internal|intranet|lan|home|corp|test|invalid|example|arpa|onion)$/.test(host)) return null;
  at.hash = "";
  return { kind: "webhook", url: at.href };
}
async function key(secret) {
  return crypto.subtle.importKey("raw", Uint8Array.fromBase64(secret), "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
}
export async function protect(secret, value, owner) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encode(owner) },
    await key(secret),
    encode(value),
  );
  return iv.toBase64() + "." + new Uint8Array(data).toBase64();
}
async function reveal(secret, blob, owner) {
  const [iv, data] = blob.split(".").map((x) => Uint8Array.fromBase64(x));
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv, additionalData: encode(owner) },
    await key(secret),
    data,
  );
  return new TextDecoder().decode(plain);
}
export const newSecret = () => "whsec_" + crypto.getRandomValues(new Uint8Array(32)).toBase64();

// ---- choices ----
const kinds = ["finished", "soon", "ready", "event", "export"];
export function checkSettings(input) {
  const { events, lead = 3600, days = 3, tag = "", quiet = null, zone = "UTC" } = input || {};
  if (
    !Array.isArray(events) ||
    !events.length ||
    events.some((e) => !kinds.includes(e)) ||
    !integer(lead, 300, 604800) ||
    !integer(days, 1, 30) ||
    (tag !== "" && !M.tagOK(tag)) ||
    typeof zone !== "string" ||
    zone.length > 80 ||
    (quiet !== null &&
      (!integer(quiet?.from, 0, 1439) || !integer(quiet.to, 0, 1439) || quiet.from === quiet.to))
  )
    throw Error("Invalid notification settings.");
  new Intl.DateTimeFormat("en", { timeZone: zone });
  return {
    events: kinds.filter((k) => events.includes(k)),
    lead,
    days,
    tag,
    quiet: quiet && { from: quiet.from, to: quiet.to },
    zone,
  };
}

// ---- what will happen ----
// Everything the village's export and plan say is coming up, before anyone's choices.
// `zone` is where an event's days start and end.
export function upcoming(raw, saved, now, list, zone = "UTC") {
  const rows = F.inventory(raw, catalog, saved, list),
    alerts = [];
  if (rows.filter((r) => r.end).length > 64) return alerts;
  const pass = saved.goldPass?.length
    ? B.goldPassDiscount(saved.goldPass)
    : (at) => (saved.pass?.season === B.goldPassSeason(at) ? saved.pass.pct : 0);
  const sales = F.sales(GAME_EVENTS, zone);
  const costAt = (g, start) => F.price(catalog[g.id]?.levels[g.target], F.savings(g.r.category, start, pass, sales));
  for (const builder of [false, true]) {
    const list = rows.filter((r) => r.builder === builder),
      base = builder ? "builder" : "home";
    if (!list.some((r) => r.id === M.hallId(builder))) continue;
    const goals = F.goals(rows, saved.plan, builder, catalog);
    const board = F.schedule(
      { raw, rows, plan: saved.plan, boosts: saved.boosts || [], builder, catalog, costAt },
      list,
      goals,
      now,
    );
    const planned = goals.some((g) => g.status !== "Complete");
    for (const r of board.timers) {
      const next = F.following(board, r);
      alerts.push({
        kind: "finished",
        at: r.end,
        base,
        id: r.id,
        name: r.name,
        level: r.level + 1,
        worker: r.worker,
        planned,
        ...(next && {
          next: {
            id: next.id,
            name: next.r.name,
            level: next.target,
            start: Math.max(next.start, r.end),
            seconds: next.cost.seconds,
            costs: next.cost.costs,
          },
        }),
      });
    }
    if (builder && F.towerReady(raw))
      alerts.push({ kind: "ready", at: F.towerReady(raw), base, id: 1000039, name: "Clock Tower" });
  }
  for (const helper of raw.helpers || []) {
    const at = Math.max(0, ...M.cooldowns(helper, raw.timestamp).map(([, end]) => end));
    if (at) alerts.push({ kind: "ready", at, base: "home", id: helper.data, name: M.item(catalog, helper.data).name });
  }
  for (const e of saved.events || [])
    alerts.push({ kind: "event", at: e.start, base: e.builder ? "builder" : "home", name: e.name, end: e.end });
  return alerts;
}
// Moves a time inside quiet hours to when they end.
function quietly({ quiet, zone }) {
  if (!quiet) return (at) => at;
  const wall = B.wallClock(zone);
  return (at) => {
    const local = wall(at),
      minute = Math.floor((local % 86400) / 60),
      midnight = local - (local % 86400);
    const { from, to } = quiet;
    const inside = from < to ? minute >= from && minute < to : minute >= from || minute < to;
    return inside ? B.wallToUnix(midnight + to * 60 + (minute >= to ? 86400 : 0), wall) : at;
  };
}
// One destination's messages for one village, soonest first. `unsent` holds the previous
// list: what already happened stays, unless that builder is working again.
export function queue(alerts, raw, settings, now, unsent = []) {
  const { events, lead, days, tag } = settings;
  if (tag && tag !== raw.tag) return [];
  const hold = quietly(settings);
  const all = alerts.flatMap((a) => [
    ...(events.includes(a.kind) ? [a] : []),
    ...(a.kind === "finished" && events.includes("soon") ? [{ ...a, kind: "soon", at: a.at - lead, end: a.at }] : []),
  ]);
  if (events.includes("export"))
    all.push({ kind: "export", at: raw.timestamp + days * 86400, base: "home", days });
  const working = (a) => alerts.find((b) => b.kind === "finished" && b.at > now && b.worker === a.worker && b.base === a.base);
  const kept = unsent.filter((a) => a.at <= now && a.kind !== "export" &&
    (a.kind === "finished" ? !working(a) : a.kind !== "soon" || working(a)?.at === a.end));
  const coming = all
    .filter((a) => a.at > now)
    .sort((a, b) => a.at - b.at)
    .slice(0, 100)
    .map((a) => ({ ...a, send: hold(a.at), exported: raw.timestamp }))
    // Nobody needs "finishing soon" or "starts now" once it's over.
    .filter((a) => !(a.end <= a.send));
  return [...kept, ...coming].sort((a, b) => a.send - b.send);
}

// ---- wording ----
const number = (n) => n.toLocaleString("en-US");
function span(seconds) {
  const [n, unit] = seconds % 86400 === 0 ? [seconds / 86400, "day"] : seconds % 3600 === 0 ? [seconds / 3600, "hour"] : [Math.round(seconds / 60), "minute"];
  return `${n} ${unit}${n === 1 ? "" : "s"}`;
}
// `when` writes a time: Discord shows its own in each reader's time zone.
export function describe(a, when) {
  const unit = `${a.name} level ${a.level}`,
    who = a.worker && (a.base === "builder" && a.worker.startsWith("Builder ") ? a.worker + " (Builder Base)" : a.worker);
  const next = () => {
    const { name, level, costs, start } = a.next;
    const price = costs.map(([resource, n]) => `${number(n)} ${resource}`).join(" and ");
    return `${name} level ${level}${price ? " for " + price : ""}${start > (a.kind === "soon" ? a.end : a.at) + 300 ? ", from " + when(start) : ""}.`;
  };
  if (a.kind === "finished")
    return [
      `${unit} should be done.`,
      who && `${who} is free.`,
      a.next ? "Next: " + next() : who && a.planned && "Nothing planned for it yet.",
    ].filter(Boolean).join(" ");
  if (a.kind === "soon")
    return `${unit} finishes ${when(a.end)}.${a.next ? ` Next for ${who}: ${next()}` : ""}`;
  if (a.kind === "ready") return `${a.name} is ready again.`;
  if (a.kind === "event") return `${a.name} has started. It ends ${when(a.end)}.`;
  return `Your last export is ${span(a.days * 86400)} old. Import a new one to keep your plan and reminders right.`;
}
const types = {
  finished: "upgrade.finished",
  soon: "upgrade.finishing_soon",
  ready: "cooldown.ready",
  event: "event.started",
  export: "export.old",
};
function discordBody(alerts, { tag, name }, test) {
  const lines = alerts.map((a) => (alerts.length > 1 ? "- " : "") + describe(a, (t) => `<t:${t}:f>`));
  const foot = `\n-# ${name ? name.replace(/[\\`*_~|<>[\]]/g, "\\$&") : tag} · From your export <t:${alerts[0].exported}:R>`;
  return {
    username: "ClashPlan",
    content: ((test ? "**Test** · " : "") + lines.join("\n")).slice(0, 1990 - foot.length) + foot,
    allowed_mentions: { parse: [] },
  };
}
function webhookBody(a, { tag, name }, zone, test) {
  const format = new Intl.DateTimeFormat("en-US", { timeZone: zone, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
  const iso = (t) => new Date(t * 1000).toISOString();
  return {
    type: types[a.kind],
    timestamp: iso(a.at),
    ...(test && { test: true }),
    text: (test ? "Test: " : "") + describe(a, (t) => format.format(t * 1000)),
    data: {
      village: tag,
      ...(name && { name }),
      base: a.base,
      exported: iso(a.exported),
      ...(a.level && { upgrade: { id: a.id, name: a.name, level: a.level } }),
      ...(a.worker && { worker: a.worker }),
      ...(a.kind === "ready" && { ready: a.name }),
      ...(a.kind === "event" && { event: a.name }),
      ...(a.end && { ends: iso(a.end) }),
      ...(a.next && {
        next: {
          id: a.next.id,
          name: a.next.name,
          level: a.next.level,
          starts: iso(a.next.start),
          seconds: a.next.seconds,
          costs: a.next.costs.map(([resource, amount]) => ({ resource, amount })),
        },
      }),
    },
  };
}
// Signed as the Standard Webhooks specification describes.
export async function sign(secret, id, stamp, body) {
  const hmac = await crypto.subtle.importKey(
    "raw",
    Uint8Array.fromBase64(secret.replace(/^whsec_/, "")),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return "v1," + new Uint8Array(await crypto.subtle.sign("HMAC", hmac, encode(`${id}.${stamp}.${body}`))).toBase64();
}

// ---- delivery ----
// Sends one message. Returns "" or what went wrong; `gone` means it won't work again.
async function deliver(env, hook, alerts, village, now, send, test = false) {
  const url = await reveal(env.HOOK_KEY, hook.target, hook.owner);
  if (destination(url)?.url !== url) return { problem: "Address not allowed", gone: true };
  const { zone } = JSON.parse(hook.settings),
    headers = { "content-type": "application/json", "user-agent": "ClashPlan" };
  let body;
  if (hook.kind === "discord") body = JSON.stringify(discordBody(alerts, village, test));
  else {
    const [a] = alerts;
    body = JSON.stringify(webhookBody(a, village, zone, test));
    // The same alert keeps its ID when it is retried, so receivers can drop repeats.
    const seed = encode([hook.id, village.tag, a.kind, a.at, a.id, a.level, a.name, a.worker, test && now].join("|"));
    const digest = [...new Uint8Array(await crypto.subtle.digest("SHA-256", seed))].slice(0, 16);
    const id = "msg_" + digest.map((b) => b.toString(16).padStart(2, "0")).join("");
    headers["webhook-id"] = id;
    headers["webhook-timestamp"] = String(now);
    headers["webhook-signature"] = await sign(await reveal(env.HOOK_KEY, hook.secret, hook.owner), id, now, body);
  }
  try {
    const res = await send(url, {
      method: "POST",
      headers,
      // Workers have no "error" mode by default. A redirect counts as a failed delivery.
      redirect: "manual",
      body,
      signal: AbortSignal.timeout(7000),
    });
    await res.body?.cancel();
    if (res.ok) return { problem: "" };
    return {
      problem: `Answered with ${res.status}`,
      gone: res.status === 410 || (hook.kind === "discord" && [401, 403, 404].includes(res.status)),
    };
  } catch {
    return { problem: "No answer" };
  }
}
const nickname = "json_extract(v.plan,'$.name') nickname";
export async function test(env, hook, now, send = fetch) {
  const { results } = await env.DB.prepare(`SELECT q.tag,q.jobs,${nickname} FROM queues q JOIN villages v USING(owner,tag) WHERE q.hook=? ORDER BY q.due`).bind(hook.id).all();
  // Show a real upgrade when there is one.
  const queued = results.flatMap((q) => JSON.parse(q.jobs).map((job) => ({ tag: q.tag, name: q.nickname, job })))
    .sort((a, b) => Number(b.job.kind === "finished") - Number(a.job.kind === "finished"))[0];
  const { tag, name, job } = queued || {
    tag: "#SAMPLE",
    job: {
      kind: "finished", at: now, exported: now, base: "home", id: 1000008, name: "Cannon", level: 15, worker: "Builder 3", planned: true,
      next: { id: 1000012, name: "Air Defense", level: 12, start: now, seconds: 604800, costs: [["Gold", 5000000]] },
    },
  };
  const { problem } = await deliver(env, hook, [job], { tag, name }, now, send, true);
  await env.DB.prepare(
    problem ? "UPDATE hooks SET error=? WHERE id=?" : "UPDATE hooks SET error=?,sent=?,fails=0,paused=0 WHERE id=?",
  ).bind(...(problem ? [problem, hook.id] : [null, now, hook.id])).run();
  return problem;
}
export async function dispatch(env, now, send = fetch) {
  const sql = (s, ...args) => env.DB.prepare(s).bind(...args);
  const { results } = await sql(
    `SELECT q.tag,q.rev,q.due,${nickname},json_extract(v.latest,'$.timestamp') seen,h.* FROM queues q JOIN hooks h ON h.id=q.hook JOIN villages v ON v.owner=q.owner AND v.tag=q.tag
    WHERE q.due<=? AND h.paused=0 ORDER BY q.due LIMIT 12`,
    now,
  ).all();
  await Promise.all(results.map(async (hook) => {
    // Lease via compare-and-set. A new upload replaces both the lease and the list.
    const { id, tag, rev, due, seen } = hook,
      hold = quietly(JSON.parse(hook.settings)),
      lease = now + 180;
    const claim = await sql(
      "UPDATE queues SET due=? WHERE hook=? AND tag=? AND rev=? AND due=? RETURNING jobs,attempts",
      lease, id, tag, rev, due,
    ).first();
    if (!claim) return;
    let attempts = claim.attempts,
      // Uploads without changes only move the export's time, so the list can say an older one.
      jobs = JSON.parse(claim.jobs)
        .map((j) => {
          const at = j.kind === "export" ? Math.max(j.at, seen + j.days * 86400) : j.at;
          return { ...j, exported: Math.max(j.exported, seen), ...(at > j.at && { at, send: hold(at) }) };
        })
        .filter((j) => j.send >= now - 3600)
        .sort((a, b) => a.send - b.send);
    const ready = jobs.filter((j) => j.send <= now);
    // Discord gets one message for everything due. Webhooks get one per alert.
    const batches = !ready.length ? [] : hook.kind === "discord" ? [ready] : ready.slice(0, 3).map((j) => [j]);
    let result, wait = null;
    for (const batch of batches) {
      result = await deliver(env, hook, batch, { tag, name: hook.nickname }, now, send).catch(() => ({ problem: "Couldn't send" }));
      if (result.problem) break;
      attempts = 0;
      jobs = jobs.filter((j) => !batch.includes(j));
    }
    if (result?.problem) {
      const over = result.gone || ++attempts >= attemptLimit;
      if (over) {
        jobs = jobs.filter((j) => j.send > now);
        attempts = 0;
      } else wait = now + 60 * 2 ** attempts;
      await sql(
        "UPDATE hooks SET error=?,fails=fails+?,paused=(? OR fails+?>=?) WHERE id=?",
        result.problem, Number(over), Number(!!result.gone), Number(over), pauseAfter, id,
      ).run();
    } else if (result) await sql("UPDATE hooks SET error=NULL,fails=0,sent=? WHERE id=?", now, id).run();
    await sql(
      "UPDATE queues SET jobs=?,due=?,attempts=? WHERE hook=? AND tag=? AND rev=? AND due=?",
      JSON.stringify(jobs), wait ?? jobs[0]?.send ?? null, attempts, id, tag, rev, lease,
    ).run();
  }));
}
