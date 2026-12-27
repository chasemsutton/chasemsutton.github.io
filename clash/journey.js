// Finished upgrades and finished plans. Pure logic shared by the browser and the Worker.
// Times are Unix seconds.
globalThis.VillageJourney = (() => {
  "use strict";
  const M = VillageModel;
  const integer = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;
  const time = n => integer(n, 1, 253402300799);
  const logLimit = 50000, chapterLimit = 200;
  // `log` lists finished upgrades and `running` the ones the newest export shows, with
  // when they began. The log is filed by month (archive.js), so it's usually a part of it.
  const empty = () => ({ log: [], chapters: [], starts: [0, 0], running: [] });

  function check(journey) {
    if (journey == null) return empty();
    const { log = [], chapters = [], starts = [0, 0], running = [] } = journey;
    if (!Array.isArray(log) || log.length > logLimit || !Array.isArray(running) || running.length > 100 || !Array.isArray(chapters) || chapters.length > chapterLimit ||
        !Array.isArray(starts) || starts.length !== 2 || starts.some(t => t !== 0 && !time(t)))
      throw Error("Invalid upgrade history.");
    return {
      log: log.map(e => {
        const { id, builder, target, start, end, after, n, lane, planned } = e || {};
        if (!integer(id, 1, 999999999) || typeof builder !== "boolean" || !integer(target, 1, 999) || !time(end) ||
            (start !== undefined && (!time(start) || start > end)) || (after !== undefined && (!time(after) || after > end)) ||
            (n !== undefined && !integer(n, 1, 10000)) || (lane !== undefined && !integer(lane, 1, 6)) ||
            (planned !== undefined && !integer(planned, 1, 10000)))
          throw Error("Invalid finished upgrade.");
        return { id, builder, target, end, ...(start && { start }), ...(after && { after }), ...(n > 1 && { n }),
          ...(lane && { lane }), ...(planned && { planned }) };
      }),
      chapters: chapters.map(c => {
        const { builder, name, hall, start, end, done, planned } = c || {};
        if (typeof builder !== "boolean" || typeof name !== "string" || !name.trim() || name.length > 60 ||
            !integer(hall, 1, 99) || !time(start) || !time(end) || start > end ||
            !integer(done, 0, 100000) || !integer(planned, 1, 1000))
          throw Error("Invalid finished plan.");
        return { builder, name: name.trim(), hall, start, end, done, planned };
      }),
      starts: starts.slice(),
      running: running.map(r => {
        const { id, builder, level, start, end } = r || {};
        if (!integer(id, 1, 999999999) || typeof builder !== "boolean" || !integer(level, 0, 999) || !time(start) || !time(end) || start > end)
          throw Error("Invalid running upgrade.");
        return { id, builder, level, end, start };
      }),
    };
  }

  const same = (a, b) => a.id === b.id && a.builder === b.builder;
  // An export's rows by item, with how many copies are at each level.
  function flatten(raw, catalog) {
    const items = new Map();
    const add = (group, id, level, count, end, spent = false) => {
      const builder = group.endsWith("2"), key = id + (builder ? "b" : "");
      if (!items.has(key)) items.set(key, { id, builder, group, rows: [], levels: {}, spent: 0 });
      const item = items.get(key);
      item.rows.push({ id, builder, level, count, end });
      item.levels[level] = (item.levels[level] || 0) + count;
      if (spent) item.spent += count;
    };
    for (const group of M.groups) for (const x of raw[group] || []) {
      if (x.lvl == null) continue;
      const count = x.cnt || 1, end = x.timer == null ? null : raw.timestamp + x.timer;
      add(group, x.data, x.lvl, count, end);
      // A level-zero merge has already spent its ingredients. Carry them on
      // both sides of the comparison, even when the last standalone copy went.
      if (x.lvl || end) for (const input of catalog[x.data]?.merge || [])
        add(group, input.id, input.level, count * input.count, null, true);
    }
    return items;
  }
  const reached = (rows, target) => rows.reduce((n, r) => n + (r.level >= target ? r.count : 0), 0);

  // Exports list levels, not finishes. Compare how many copies reached each level.
  function between(before, after, raw, stamp, done, plan, catalog) {
    const log = [];
    for (const [key, r] of after) {
      const prior = before.get(key);
      if (JSON.stringify(r.levels) === JSON.stringify(prior?.levels)) continue;
      const unit = catalog[r.id], now = r.rows, old = prior?.rows.slice() || [];
      // A newly unlocked unit, or a section missing from the older export, isn't an upgrade.
      let fresh = M.total(now) - M.total(old);
      if (!unit?.limits || !(r.group in raw))
        for (const x of now.slice().sort((a, b) => a.level - b.level)) {
          if (fresh <= 0) break;
          const count = Math.min(fresh, x.count);
          old.push({ ...x, count });
          fresh -= count;
        }
      const top = Math.max(...now.map(x => x.level));
      for (let target = unit?.limits ? 1 : 2; target <= top; target++) {
        const level = unit?.levels?.[target];
        const had = reached(old, target), have = reached(now, target);
        if (!level || have <= had) continue;
        let left = have - had;
        let planned = plan.filter(g => {
          if (!same(g, r) || g.target !== target) return false;
          const quantity = g.quantity + (g.mergedBefore ?? prior?.spent ?? 0);
          return quantity > had && quantity <= have;
        }).length;
        const base = { id: r.id, builder: r.builder, target };
        const mark = () => planned > 0 && planned-- ? { planned: 1 } : {};
        for (const run of done.filter(x => same(x, r) && x.level === target - 1).sort((a, b) => a.end - b.end).slice(0, left)) {
          log.push({ ...base, start: Math.min(run.start, stamp), end: Math.min(run.end, stamp),
            ...(run.end > stamp && { after: raw.timestamp }), ...mark() });
          left--;
        }
        if (!left) continue;
        if (level.seconds) while (left--) log.push({ ...base, after: raw.timestamp, end: stamp, ...mark() });
        else log.push({ ...base, after: raw.timestamp, end: stamp, ...(left > 1 && { n: left }),
          ...(planned && { planned: Math.min(planned, left) }) });
      }
    }
    return log;
  }

  // Follow running timers from export to export, so finishes and estimated starts are known.
  function replay(exports, plan, catalog, runs = []) {
    const log = [];
    let rows, last;
    for (const raw of exports.slice().sort((a, b) => a.timestamp - b.timestamp)) {
      const next = flatten(raw, catalog), pool = runs, stamp = raw.timestamp;
      runs = [...next.values()].flatMap(x => x.rows).filter(r => r.end).flatMap(r => Array.from({ length: r.count }, () => r)).map(r => {
        // Boosts only shorten a timer. A later finish means another copy was started.
        const old = pool.filter(x => same(x, r) && x.level === r.level && r.end <= x.end + 600)
          .sort((a, b) => Math.abs(a.end - r.end) - Math.abs(b.end - r.end))[0];
        if (old) pool.splice(pool.indexOf(old), 1);
        const seconds = catalog[r.id]?.levels?.[r.level + 1]?.seconds || 0;
        const start = old?.start ?? Math.max(last?.timestamp || 1, Math.min(stamp, r.end - seconds));
        return { id: r.id, builder: r.builder, level: r.level, end: r.end, start };
      });
      if (rows) log.push(...between(rows, next, last, stamp, pool, plan, catalog));
      rows = next;
      last = raw;
    }
    return { log, runs };
  }

  // Work out the finishes between these exports, keeping what they can't show: exact
  // finishes, builder numbers, planned marks and anything outside them. `follows` means the
  // journey ends at the first of them, so its running upgrades carry on from there.
  function record(exports, plan, catalog, journey, hints = [], follows = false) {
    const prior = check(journey), stamps = exports.map(x => x.timestamp);
    const oldest = Math.min(...stamps), newest = Math.max(...stamps);
    const { log, runs } = replay(exports, plan, catalog, follows ? prior.running : []);
    // Both are the earliest an upgrade can have begun, so the later one is closer.
    if (!follows) for (const run of runs) {
      const old = prior.running.find(x => same(x, run) && x.level === run.level && Math.abs(x.end - run.end) <= 600);
      if (old) run.start = Math.min(run.end, Math.max(run.start, old.start));
    }
    const outside = e => e.end <= oldest || e.end > newest;
    // A hint about an upgrade that is still running says nothing about finished copies.
    hints = hints.slice();
    for (const run of runs) {
      const at = hints.findIndex(h => same(h, run) && h.target === run.level + 1 && run.end <= h.end + 600);
      if (at >= 0) hints.splice(at, 1);
    }
    const known = [...prior.log.filter(e => !outside(e)), ...hints];
    for (const e of log.sort((a, b) => a.end - b.end)) {
      const old = known.filter(x => same(x, e) && x.target === e.target)
        .sort((a, b) => Math.abs(a.end - e.end) - Math.abs(b.end - e.end))[0];
      if (!old) continue;
      known.splice(known.indexOf(old), 1);
      if (old.lane) e.lane = old.lane;
      if (old.planned) e.planned = Math.min(e.n || 1, Math.max(e.planned || 0, old.planned));
      if (old.start && old.start < e.end) e.start = old.start;
      if (e.after && !old.after && old.end > e.after && old.end <= e.end) {
        e.end = old.end;
        delete e.after;
      }
      if (e.start > e.end) delete e.start;
    }
    const all = [...prior.log.filter(outside), ...log].sort((a, b) => a.end - b.end || a.target - b.target);
    return { ...prior, log: all, running: runs };
  }

  // Walls are bought by the hundred: an unplanned batch counts once.
  function weight(e, category) {
    const n = e.n || 1;
    return ["walls", "bbwalls"].includes(category) ? (e.planned || 0) + Number(n > (e.planned || 0)) : n;
  }

  // Place finished upgrades on builder rows. Exports don't say who did what, so unknown
  // ones go wherever there was room. `busy` lists running upgrades with their row names.
  function tracks(entries, busy, names, trackOf, secondsOf) {
    const lanes = new Map(names.map(name => [name, []]));
    const lane = name => lanes.get(name) || lanes.set(name, []).get(name);
    const rowsFor = name => name === "Builder" ? [...lanes.keys()].filter(k => k.startsWith("Builder ")) : (lane(name), [name]);
    const overlap = (jobs, a, b) => jobs.reduce((n, j) => n + Math.max(0, Math.min(j.end, b) - Math.max(j.start, a)), 0);
    const taken = new Map();
    const hold = (name, job) => (taken.get(name) || taken.set(name, []).get(name)).push(job);
    for (const b of busy) hold(b.name, b);
    // Each finished level follows on from a finished copy of the level before it.
    const placed = [];
    const previous = (e, by) => placed.filter(j => !j.next && j.id === e.id && j.target === e.target - 1 && j.end <= by)
      .sort((a, b) => b.end - a.end)[0];
    const put = (name, e, start, end, before) => {
      const job = { e, id: e.id, target: e.target, start, end, name };
      if (before) before.next = true;
      placed.push(job);
      lane(name).push(job);
      hold(name, job);
    };
    const timed = entries.filter(e => secondsOf(e) > 0);
    const exact = timed.filter(e => !e.after).sort((a, b) => Number(!!b.lane) - Number(!!a.lane) || a.end - b.end);
    for (const e of exact) {
      const start = e.start ?? e.end - secondsOf(e), track = trackOf(e), before = previous(e, start + 3600);
      const own = track === "Builder" && e.lane && `Builder ${e.lane}`;
      const name = own || rowsFor(track).map((name, i) => ({ name, i, cost: overlap(taken.get(name) || [], start, e.end) }))
        .sort((a, b) => a.cost - b.cost || Number(b.name === before?.name) - Number(a.name === before?.name) || a.i - b.i)[0].name;
      put(name, e, start, e.end, before);
    }
    // The rest finished somewhere between two exports. Fit them into the free time there.
    const batches = new Map();
    for (const e of timed.filter(e => e.after).sort((a, b) => a.end - b.end || a.target - b.target)) {
      const key = [e.after, e.end, trackOf(e)].join();
      if (!batches.has(key)) batches.set(key, []);
      batches.get(key).push(e);
    }
    for (const batch of batches.values()) {
      const { after, end } = batch[0], free = [];
      for (const name of rowsFor(trackOf(batch[0]))) {
        let at = after;
        for (const j of (taken.get(name) || []).slice().sort((a, b) => a.start - b.start)) {
          if (j.end <= at || j.start >= end) continue;
          if (j.start > at) free.push({ name, start: at, end: j.start });
          at = Math.max(at, j.end);
        }
        if (at < end) free.push({ name, start: at, end });
      }
      const room = free.reduce((n, f) => n + f.end - f.start, 0);
      const scale = Math.min(1, room / batch.reduce((n, e) => n + secondsOf(e), 0));
      for (const e of batch) {
        const need = Math.max(1, Math.floor(secondsOf(e) * scale));
        const before = previous(e, end), from = f => Math.max(f.start, before?.end || 0);
        const spot = free.filter(f => f.end - from(f) >= need)
            .sort((a, b) => from(a) - from(b) || Number(b.name === before?.name) - Number(a.name === before?.name))[0]
          || free.slice().sort((a, b) => (b.end - from(b)) - (a.end - from(a)))[0];
        if (!spot || spot.end <= from(spot)) { put(before?.name || rowsFor(trackOf(e))[0], e, end, end, before); continue; }
        const start = from(spot), stop = Math.min(spot.end, start + need);
        put(spot.name, e, start, stop, before);
        if (start > spot.start) free.push({ name: spot.name, start: spot.start, end: start });
        spot.start = stop;
      }
    }
    for (const jobs of lanes.values()) jobs.sort((a, b) => a.start - b.start);
    return lanes;
  }

  // Levels owned at a moment: undo what finished later, or add what will finish by then.
  function levelsAt(rows, finished, pending, at, catalog) {
    const state = new Map();
    const levels = id => state.get(id) || state.set(id, new Map()).get(id);
    const add = (id, level, n) => { const l = levels(id); l.set(level, Math.max(0, (l.get(level) || 0) + n)); };
    for (const r of rows) add(r.id, r.level, r.count);
    const ingredients = (id, sign) => {
      for (const input of catalog[id]?.merge || []) add(input.id, input.level, sign * input.count);
    };
    for (const e of finished.filter(e => e.end > at).sort((a, b) => b.end - a.end || b.target - a.target)) {
      const n = Math.min(e.n || 1, levels(e.id).get(e.target) || 0);
      if (!n) continue;
      add(e.id, e.target, -n);
      if (e.target > 1) add(e.id, e.target - 1, n);
      else ingredients(e.id, n);
    }
    for (const e of pending.filter(e => e.end <= at).sort((a, b) => a.end - b.end || a.target - b.target)) {
      const ready = levels(e.id).get(e.target - 1);
      if (e.target > 1 && !ready && !e.unlock) continue;
      // A new building under construction is listed at level 0, its ingredients already used.
      if (ready) add(e.id, e.target - 1, -1);
      else ingredients(e.id, -1);
      add(e.id, e.target, 1);
    }
    return state;
  }

  // What a hall allows: each item's highest level, and its copies where the game limits them.
  const allowed = (hall, builder, catalog) => Object.entries(catalog).flatMap(([key, unit]) => {
    const id = +key, cap = M.item(catalog, id, builder, 0, hall).cap;
    if (!cap || id === M.hallId(builder) || ["walls", "bbwalls"].includes(unit.category)) return [];
    const copies = unit.limits && (Object.entries(unit.limits).findLast(([level]) => +level <= hall)?.[1] || 0);
    return copies === 0 ? [] : [{ id, cap, copies, merge: unit.merge || [] }];
  });
  // The part of those levels a village has, from 0 to 1. Copies not placed yet count as
  // level 0 and merged ones keep the levels that went into them, so finishing an upgrade
  // never lowers it. Only a new hall does, by allowing more.
  function share(state, allowed) {
    const total = id => [...(state.get(id) || [])].reduce((n, [, count]) => n + count, 0), merged = new Map();
    for (const { id, merge } of allowed)
      for (const input of merge) merged.set(input.id, (merged.get(input.id) || 0) + total(id) * input.count);
    let have = 0, most = 0;
    for (const { id, cap, copies } of allowed) {
      const used = merged.get(id) || 0;
      for (const [level, n] of state.get(id) || []) have += Math.min(level, cap) * n;
      have += used * cap;
      most += Math.max(copies || 0, total(id) + used) * cap;
    }
    return most ? have / most : 0;
  }

  return { check, empty, record, weight, tracks, levelsAt, allowed, share, chapterLimit };
})();
