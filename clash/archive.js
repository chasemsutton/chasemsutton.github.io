// Long histories, filed by month. A village keeps its newest export and what is running. Each
// month holds its own exports, packed, and the upgrades finished in it. Pages open only the
// months they show, so a history can grow for years without slowing anything down.
// Pure logic shared by the browser and the Worker, which bring their own storage.
globalThis.VillageArchive = (() => {
  "use strict";
  const H = VillageHistory, J = VillageJourney;
  const damaged = () => { throw Error("Damaged export history."); };
  // Months are UTC and written as 202612, so every device files an export the same way.
  const monthOf = t => { const d = new Date(t * 1000); return d.getUTCFullYear() * 100 + d.getUTCMonth() + 1; };
  const monthOK = n => Number.isSafeInteger(n) && n >= 197001 && n <= 999912 && n % 100 >= 1 && n % 100 <= 12;

  // ---- compressed text, about a seventh of the size ----
  const largest = 8e6; // Far more than a month of the biggest exports. Stops a tiny file from unpacking into a huge one.
  async function seal(value) {
    const text = JSON.stringify(value);
    if (typeof CompressionStream === "undefined") return text;
    const packed = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
    const bytes = new Uint8Array(await new Response(packed).arrayBuffer());
    let out = "";
    for (let i = 0; i < bytes.length; i += 8192) out += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(out);
  }
  async function open(text) {
    if (typeof text !== "string") damaged();
    // Browsers too old to compress keep plain JSON.
    if (/^[[{]/.test(text)) return JSON.parse(text);
    try {
      const packed = new Blob([Uint8Array.from(atob(text), c => c.charCodeAt(0))]);
      const reader = packed.stream().pipeThrough(new DecompressionStream("gzip")).getReader(), chunks = [];
      for (let size = 0, part; !(part = await reader.read()).done; chunks.push(part.value))
        if ((size += part.value.length) > largest) { reader.cancel().catch(() => {}); damaged(); }
      return JSON.parse(await new Blob(chunks).text());
    } catch { damaged(); }
  }

  // ---- filing ----
  // Sort exports, and the finished upgrades if they are known, into months.
  function file(exports, log) {
    const months = new Map(), at = t => months.get(monthOf(t)) || months.set(monthOf(t), { exports: [], ...(log && { log: [] }) }).get(monthOf(t));
    for (const raw of VillageModel.merge(exports)) at(raw.timestamp).exports.push(raw);
    for (const e of log || []) at(e.end).log.push(e);
    for (const m of months.values()) m.exports = m.exports.length ? H.pack(m.exports) : null;
    return months;
  }
  // A month from the cloud or a backup, checked before anything uses it.
  function check(month, { log, exports }, tag) {
    const entries = J.check({ log }).log, belongs = t => monthOf(t) === month;
    if (!monthOK(month) || !entries.every(e => belongs(e.end))) damaged();
    if (exports) for (const raw of H.unpack(exports)) if (VillageModel.check(raw).tag !== tag || !belongs(raw.timestamp)) damaged();
    return { log: entries, exports: exports || null };
  }
  // A village or backup from before months, which held every export in one list.
  function convert({ exports, plan = [], journey }, catalog) {
    const list = H.unpack(exports), { log, ...rest } = J.record(list, plan, catalog, journey);
    return { latest: list[0], first: list.at(-1).timestamp, journey: rest, months: file(list, log) };
  }
  // Pages show the last 90 days, and further back when a plan started before that.
  const windowStart = ({ latest, journey }) =>
    monthOf(Math.min(latest.timestamp - 90 * 86400, ...(journey?.starts || []).filter(Boolean)));

  // Add months to a history and work out what finished around the new exports.
  // `base` is what is known now: { latest, plan, journey }, with journey's log left out.
  // `incoming` maps months to { exports, log }. Without a log it's worked out from the exports.
  // `store.list()` gives the months the base has, `store.open(months, whole)` their contents.
  // A month marked `partial` lacks exports that are only in the cloud, so nothing is worked
  // out from it. `running` describes the incoming exports, if that is known.
  async function add({ latest = null, plan = [], journey }, incoming, store, catalog, { hints = [], running } = {}) {
    const { log: _, ...rest } = J.check(journey), kept = new Map(), changed = new Set(), raws = new Map(), spans = [];
    if (latest) raws.set(latest.timestamp, latest);
    const newest = [...incoming.values()].filter(m => m.exports).map(m => H.latest(m.exports));
    // Exports newer than everything here only need the newest one, not the months around them.
    const whole = !!latest && [...incoming.values()].some(m => m.exports && H.times(m.exports).at(-1) < latest.timestamp);
    const look = async months => {
      const missing = months.filter(m => !kept.has(m)), found = missing.length ? await store.open(missing, whole) : new Map();
      for (const m of missing) kept.set(m, { exports: null, log: [], ...found.get(m) });
    };
    await look([...incoming.keys()]);

    const fresh = [];
    hints = hints.slice();
    for (const [month, { exports, log }] of incoming) {
      const have = kept.get(month), old = new Set(have.exports ? H.times(have.exports) : []), empty = !old.size && !have.log.length;
      const times = exports ? H.times(exports).filter(t => !old.has(t) && t !== latest?.timestamp) : [];
      if (empty && log?.length) { have.log = log; changed.add(month); }
      else if (log) hints.push(...log);
      if (!times.length) continue;
      have.exports = old.size ? H.merge(have.exports, exports) : exports;
      raws.set(H.latest(exports).timestamp, H.latest(exports));
      changed.add(month);
      fresh.push(...times);
      // A month that arrives with its log only needs working out where it meets the others.
      if (empty && log) spans.push([null, times.at(-1)], [times[0], null]);
      else spans.push([null, times.at(-1)], [times.at(-1), times[0]], [times[0], null]);
    }
    if (!fresh.length) return { latest, journey: rest, months: new Map([...changed].map(m => [m, kept.get(m)])), added: 0 };

    // The nearest export before (-1) or after (+1) a time, in whichever month it is.
    const listed = [...new Set([...latest ? await store.list() : [], ...incoming.keys()])].sort((a, b) => a - b);
    const near = async (t, way) => {
      const beyond = times => times.reduce((best, x) => (x - t) * way > 0 && (best === null || (best - x) * way > 0) ? x : best, null);
      const best = beyond([...fresh, ...latest ? [latest.timestamp] : []]);
      if (!latest || !whole || way < 0 && best >= latest.timestamp) return best;
      for (const m of way < 0 ? listed.slice().reverse() : listed) {
        if ((m - monthOf(t)) * way < 0) continue;
        if (best !== null && (m - monthOf(best)) * way > 0) break;
        await look([m]);
        const found = beyond([...(kept.get(m).exports ? H.times(kept.get(m).exports) : []), ...best === null ? [] : [best]]);
        if (found !== null) return found;
      }
      return best;
    };
    const between = [];
    for (const [from, to] of spans) {
      const a = from ?? await near(to, -1) ?? to, b = to ?? await near(from, 1) ?? from, now = latest?.timestamp;
      // What came after the newest export carries on from it, whatever happens before it.
      if (a < now && now < b) between.push([a, now], [now, b]);
      else if (a < b) between.push([a, b]);
    }
    between.sort((x, y) => x[0] - y[0]);
    const joined = [];
    for (const [a, b] of between) {
      const end = joined.at(-1)?.[1];
      if (a < end || a === end && a !== latest?.timestamp) joined.at(-1)[1] = Math.max(end, b);
      else joined.push([a, b]);
    }

    const last = newest.reduce((best, raw) => !best || raw.timestamp > best.timestamp ? raw : best, latest);
    if (last !== latest && running) rest.running = running;
    const inside = (e, a, b) => e.end > a && e.end <= b;
    for (const [a, b] of joined) {
      const follows = a === latest?.timestamp, months = listed.filter(m => m >= monthOf(a) && m <= monthOf(b));
      if (!follows) await look(months);
      if (!follows && months.some(m => kept.get(m).partial)) continue;
      const times = new Set([a, b, ...fresh.filter(t => t > a && t < b)]);
      if (!follows) for (const m of months) for (const t of kept.get(m).exports ? H.times(kept.get(m).exports) : []) if (t > a && t < b) times.add(t);
      for (const t of times) if (!raws.has(t)) for (const raw of H.unpack(kept.get(monthOf(t)).exports)) raws.set(raw.timestamp, raw);
      const known = follows ? [] : months.flatMap(m => kept.get(m).log).filter(e => inside(e, a, b));
      const { log, running } = J.record([...times].map(t => raws.get(t)), plan, catalog, { ...rest, log: known }, hints, follows);
      if (b === last.timestamp) rest.running = running;
      const touched = [...new Set([...known, ...log].map(e => monthOf(e.end)))];
      await look(touched);
      for (const m of touched) {
        const month = kept.get(m), next = [...month.log.filter(e => !inside(e, a, b)), ...log.filter(e => monthOf(e.end) === m)]
          .sort((x, y) => x.end - y.end || x.target - y.target);
        if (JSON.stringify(next) === JSON.stringify(month.log)) continue;
        month.log = next;
        changed.add(m);
      }
    }
    return { latest: last, journey: rest, months: new Map([...changed].map(m => [m, kept.get(m)])), added: fresh.length };
  }

  // ---- uploads that wait ----
  // The Worker files API uploads once a day. Until then each waits with the export it replaced
  // and what that export couldn't say: builder numbers, starts, boosts and the plan.
  const waiting = (raw, before, { seats, started, boosts, plan, journey }) => ({
    exports: H.pack(before ? [raw, before] : [raw]), seats, started, boosts, running: journey?.running || [],
    plan: plan.map(({ id, builder, target, quantity, mergedBefore }) => ({ id, builder, target, quantity,
      ...(mergedBefore !== undefined && { mergedBefore }) })),
  });
  // Files uploads that waited, exactly as if each had been filed when it came. The browser does
  // the same to show them early. `store` comes back including the result.
  async function settle({ latest, plan, journey }, uploads, store, catalog) {
    const months = new Map(), late = [];
    const filed = {
      list: async () => [...new Set([...await store.list(), ...months.keys()])],
      open: async (list, whole) => {
        const rest = list.filter(m => !months.has(m)), found = rest.length ? await store.open(rest, whole) : new Map();
        return new Map([...found, ...list.filter(m => months.has(m)).map(m => [m, months.get(m)])]);
      },
    };
    let { log, ...record } = J.check(journey);
    const keep = next => { for (const [m, file] of next.months) months.set(m, file); };
    for (const upload of uploads) {
      const [raw, before] = H.unpack(upload.exports), goals = upload.plan || plan;
      if (VillageModel.check(raw).tag !== latest.tag) damaged();
      if (!before) { late.push(raw); continue; }
      const hints = VillageForecast.hints(before, catalog, upload);
      // Which of the known running upgrades were running then.
      const { running } = J.record([before], goals, catalog, { running: [...record.running, ...upload.running] }, [], true);
      const next = await add({ latest: before, plan: goals, journey: { ...record, running } }, file([raw]), filed, catalog, { hints });
      keep(next);
      // A device may have saved this export already. What was running still moves on.
      record = { ...record, running: (next.added ? next.journey : J.record([before, raw], goals, catalog, { running }, hints, true)).running };
    }
    // Uploads older than one that was already here.
    for (const raw of late) {
      const next = await add({ latest, plan, journey: record }, file([raw]), filed, catalog);
      keep(next);
      record = next.journey;
    }
    return { journey: record, months, store: filed };
  }

  return { monthOf, monthOK, seal, open, file, check, convert, windowStart, add, waiting, settle };
})();
