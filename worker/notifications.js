import "../clash/village-model.js";
import catalog from "../clash/data/planner.json" with { type: "json" };

const encode = (text) => new TextEncoder().encode(text);
export function validHook(url) {
  return (
    typeof url === "string" &&
    /^https:\/\/discord\.com\/api\/webhooks\/\d{15,25}\/[a-zA-Z0-9_-]{40,180}$/.test(url)
  );
}
async function key(secret) {
  return crypto.subtle.importKey("raw", Uint8Array.fromBase64(secret), "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
}
export async function protect(secret, url, owner) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encode(owner) },
    await key(secret),
    encode(url),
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
export function pending(raw, now) {
  const jobs = VillageModel.inventory(raw, catalog)
    .filter((r) => r.end > now)
    .map((r) => ({
      at: r.end,
      label: `${r.name} → level ${r.level + 1}${r.builder ? " (Builder Base)" : ""}`,
    }))
    .sort((a, b) => a.at - b.at);
  if (jobs.length > 32) throw Error("Too many timers");
  return jobs;
}
export async function dispatch(env, now, send = fetch) {
  const sql = (s, ...args) => env.DB.prepare(s).bind(...args);
  // Lease via compare-and-set. A new upload replaces both the lease and the timer list.
  const { results } = await sql(
    "SELECT owner,tag,rev,due FROM villages WHERE due<=? ORDER BY due LIMIT 6",
    now,
  ).all();
  for (const { owner, tag, rev, due } of results) {
    const lease = now + 180;
    const claim = await sql(
      "UPDATE villages SET due=? WHERE owner=? AND tag=? AND rev=? AND due=? RETURNING jobs,attempts",
      lease,
      owner,
      tag,
      rev,
      due,
    ).first();
    if (!claim) continue;
    let jobs = JSON.parse(claim.jobs),
      attempts = claim.attempts;
    const { webhook } = (await sql("SELECT webhook FROM accounts WHERE id=?", owner).first()) || {};
    let next = null;
    try {
      if (webhook) {
        const target = await reveal(env.HOOK_KEY, webhook, owner);
        if (!validHook(target)) throw Error("Invalid destination");
        const dueNow = jobs.filter((j) => j.at <= now && j.at >= now - 3600);
        if (dueNow.length) {
          const content =
            `Clash Reference · ${tag}\nExpected complete based on your last export\n` +
            dueNow.map((j) => j.label).join("\n");
          const res = await send(target, {
            method: "POST",
            headers: { "content-type": "application/json" },
            redirect: "error",
            body: JSON.stringify({ content: content.slice(0, 1900), allowed_mentions: { parse: [] } }),
            signal: AbortSignal.timeout(7000),
          });
          if (!res.ok) throw Error("Delivery failed");
        }
        jobs = jobs.filter((j) => j.at > now);
        next = jobs[0]?.at ?? null;
      } else jobs = [];
      attempts = 0;
    } catch {
      attempts++;
      if (attempts >= 4) {
        jobs = jobs.filter((j) => j.at > now);
        attempts = 0;
        next = jobs[0]?.at ?? null;
      } else next = now + 60 * 2 ** attempts;
    }
    await sql(
      "UPDATE villages SET jobs=?,due=?,attempts=? WHERE owner=? AND tag=? AND rev=? AND due=?",
      JSON.stringify(jobs),
      next,
      attempts,
      owner,
      tag,
      rev,
      lease,
    ).run();
  }
}
