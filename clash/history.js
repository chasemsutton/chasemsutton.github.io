// Saved exports, packed. The newest is kept whole and each older one is a short list of
// differences from the export after it. Pure logic shared by the browser and the Worker.
globalThis.VillageHistory = (() => {
  "use strict";
  const integer = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;
  const text = JSON.stringify, reach = 24;
  const plain = x => x !== null && typeof x === "object" && !Array.isArray(x);
  const damaged = () => { throw Error("Damaged export history."); };
  const countdown = key => key === "timer" || key.includes("cooldown");
  const counts = (key, value) => countdown(key) && Number.isSafeInteger(value) && value > 0;

  // The same entry `seconds` earlier: a running countdown had that much more left.
  function earlier(entry, seconds) {
    if (!plain(entry) || !Object.entries(entry).some(([key, value]) => counts(key, value))) return entry;
    return Object.fromEntries(Object.entries(entry).map(([key, value]) => [key, counts(key, value) ? value + seconds : value]));
  }
  // The fields that differ, if both entries have the same ones.
  function fields(a, b) {
    if (!plain(a) || !plain(b) || text(Object.keys(a)) !== text(Object.keys(b))) return null;
    return Object.fromEntries(Object.entries(b).filter(([key, value]) => text(a[key]) !== text(value)));
  }

  // Steps that turn list `a` into `b`: a number keeps that many entries, a negative one
  // skips them, an object changes fields of the next entry and an array adds new entries.
  function compare(a, b) {
    const from = a.map(x => text(x)), to = b.map(x => text(x)), steps = [];
    const step = n => {
      if (!n) return;
      if (typeof steps.at(-1) === "number" && Math.sign(steps.at(-1)) === Math.sign(n)) steps[steps.length - 1] += n;
      else steps.push(n);
    };
    const add = entry => Array.isArray(steps.at(-1)) ? steps.at(-1).push(entry) : steps.push([entry]);
    let i = 0, j = 0;
    while (j < to.length) {
      if (i < from.length && from[i] === to[j]) { step(1); i++; j++; continue; }
      // Look for the nearest place where the two lists agree again.
      let skip = Math.min(1, from.length - i), fresh = 1;
      search: for (let d = 1; d <= reach; d++) {
        for (let s = 0; s <= d; s++) {
          if (i + s >= from.length || j + d - s >= to.length || from[i + s] !== to[j + d - s]) continue;
          skip = s;
          fresh = d - s;
          break search;
        }
      }
      for (; skip && fresh; skip--, fresh--, i++, j++) {
        const changed = fields(a[i], b[j]);
        if (changed) steps.push(changed);
        else { step(-1); add(b[j]); }
      }
      step(-skip);
      i += skip;
      while (fresh--) add(b[j++]);
    }
    return steps;
  }
  function apply(a, steps) {
    if (!Array.isArray(steps)) damaged();
    const out = [];
    let i = 0;
    for (const s of steps) {
      if (Array.isArray(s)) for (const entry of s) out.push(entry);
      else if (plain(s)) {
        if (!plain(a[i])) damaged();
        out.push({ ...a[i++], ...s });
      } else {
        if (!Number.isSafeInteger(s) || !s || i + Math.abs(s) > a.length) damaged();
        if (s > 0) for (let k = i; k < i + s; k++) out.push(a[k]);
        i += Math.abs(s);
      }
    }
    return out;
  }

  // What to change in `next` to get `raw`, the export before it.
  function difference(next, raw) {
    const seconds = next.timestamp - raw.timestamp, lists = {}, set = {};
    const keys = Object.keys(raw);
    for (const key of keys) {
      if (key === "timestamp") continue;
      const value = raw[key], base = next[key];
      if (Array.isArray(value) && Array.isArray(base)) {
        const steps = compare(base.map(x => earlier(x, seconds)), value);
        if (steps.length > 1 || (steps[0] ?? 0) !== base.length) lists[key] = steps;
      } else if (!Object.hasOwn(next, key) || text(earlier(base, seconds)) !== text(value)) set[key] = value;
    }
    const change = { t: raw.timestamp, ...(text(keys) !== text(Object.keys(next)) && { keys }),
      ...(Object.keys(lists).length && { lists }), ...(Object.keys(set).length && { set }) };
    // Keep the whole export if the short form wouldn't rebuild it exactly.
    if (text(restore(next, change)) === text(raw)) return change;
    const { timestamp, ...rest } = raw;
    return { t: timestamp, keys, set: rest };
  }
  function restore(next, change) {
    if (!plain(change) || !integer(change.t, 1, next.timestamp - 1)) damaged();
    const { t, keys = Object.keys(next), lists = {}, set = {} } = change, seconds = next.timestamp - t;
    if (!Array.isArray(keys) || keys.length > 200) damaged();
    return Object.fromEntries(keys.map(key => {
      if (key === "timestamp") return [key, t];
      if (Object.hasOwn(set, key)) return [key, set[key]];
      const base = next[key];
      if (!Array.isArray(base)) return [key, earlier(base, seconds)];
      const aged = base.map(x => earlier(x, seconds));
      return [key, Object.hasOwn(lists, key) ? apply(aged, lists[key]) : aged];
    }));
  }

  // Exports newest first, as VillageModel.merge returns them.
  const pack = exports => ({ format: 1, latest: exports[0], earlier: exports.slice(1).map((raw, i) => difference(exports[i], raw)) });
  // Older backups hold a plain list of whole exports.
  const whole = packed => Array.isArray(packed);
  function valid(packed) {
    if (!whole(packed) && (packed?.format !== 1 || !plain(packed.latest) || !integer(packed.latest.timestamp, 1, Infinity) ||
        !Array.isArray(packed.earlier))) damaged();
    return packed;
  }
  function unpack(packed) {
    if (whole(valid(packed))) return packed;
    const out = [packed.latest];
    for (const change of packed.earlier) out.push(restore(out.at(-1), change));
    return out;
  }
  const latest = packed => whole(valid(packed)) ? packed[0] : packed.latest;
  const times = packed => whole(valid(packed)) ? packed.map(x => x?.timestamp) : [packed.latest.timestamp, ...packed.earlier.map(x => x?.t)];
  const newest = (packed, limit) => whole(packed) ? packed.slice(0, limit) : { ...packed, earlier: packed.earlier.slice(0, limit - 1) };

  // Add exports to a packed history. Only the differences around a new export are worked
  // out again, so the usual one costs a single comparison however long the history is.
  function merge(stored, incoming) {
    if (whole(stored)) stored = pack(stored);
    const have = new Set(times(stored)), last = times(incoming).findLastIndex(t => !have.has(t));
    if (last < 0) return stored;
    // Older entries can only be rebuilt through the newer ones before them.
    const fresh = VillageModel.merge(unpack(newest(incoming, last + 1)).filter(x => !have.has(x.timestamp)));
    const earlier = [];
    let latest, prev, raw = stored.latest, at = 0;
    const add = (next, change = prev && difference(prev, next)) => {
      if (prev) earlier.push(change);
      else latest = next;
      prev = next;
    };
    for (const x of fresh) {
      for (let linked = false; raw?.timestamp > x.timestamp; linked = true) {
        add(raw, linked ? stored.earlier[at - 1] : undefined);
        raw = at < stored.earlier.length ? restore(raw, stored.earlier[at++]) : null;
      }
      add(x);
    }
    if (raw) add(raw);
    return { format: 1, latest, earlier: [...earlier, ...stored.earlier.slice(at)] };
  }

  // ---- the same village, looked at again ----
  // Nothing happened if every countdown only lost the time that passed. The game's helper
  // cooldowns slip by a few minutes a day, and obstacles grow by themselves.
  function steady(a, b, seconds) {
    if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => steady(x, b[i], seconds));
    if (!plain(a) || !plain(b)) return a === b;
    return [...new Set([...Object.keys(a), ...Object.keys(b)])].every(key => {
      if (key === "timestamp" || key.startsWith("obstacles")) return true;
      if (!countdown(key)) return steady(a[key], b[key], seconds);
      const before = a[key] || 0, after = b[key] || 0;
      if (key === "timer" && !before !== !after) return false;
      return Math.abs(Math.max(0, before - seconds) - after) <= (key === "timer" ? 10 : 300);
    });
  }
  const unchanged = (raw, next) => next.timestamp > raw.timestamp && steady(raw, next, next.timestamp - raw.timestamp);
  // An unchanged export as of a later time. Its finish times stay exactly the same.
  function later(raw, t) {
    const seconds = t - raw.timestamp;
    const wait = (x, key) => counts(key, x) ? Math.max(key === "timer" ? 1 : 0, x - seconds) :
      Array.isArray(x) ? x.map(y => wait(y, "")) :
      plain(x) ? Object.fromEntries(Object.entries(x).map(([k, y]) => [k, wait(y, k)])) : x;
    return { ...wait(raw, ""), timestamp: t };
  }
  // Keeps the last export of every day before today, and all of today's. `clock` turns a time into
  // local time. A local day can touch two UTC months, so trim the newer one first and share `seen`.
  function daily(packed, now, clock = t => t, seen = new Set()) {
    const day = t => Math.floor(clock(t) / 86400), today = day(now);
    const keep = times(packed).map(t => day(t)).map(d => d >= today || !seen.has(d) && !!seen.add(d));
    if (keep.every(Boolean)) return packed;
    if (!keep.some(Boolean)) return null;
    if (whole(packed)) return pack(packed.filter((_, i) => keep[i]));
    const raws = unpack(packed), left = [...raws.keys()].filter(i => keep[i]);
    return { format: 1, latest: raws[left[0]], earlier: left.slice(1).map((i, n) =>
      left[n] === i - 1 ? packed.earlier[i - 1] : difference(raws[left[n]], raws[i])) };
  }
  return { pack, unpack, latest, times, newest, merge, unchanged, later, daily };
})();
