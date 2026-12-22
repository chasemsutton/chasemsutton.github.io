// Shared by the browser and upload API. No DOM or network access.
globalThis.VillageModel = (() => {
  "use strict";
  const groups =
    "buildings traps units siege_machines heroes spells pets equipment buildings2 traps2 units2 heroes2 helpers".split(
      " ",
    );
  const integer = (n, min, max) => Number.isSafeInteger(n) && n >= min && n <= max;
  // The Builder Base tables number separate camp placements, not upgrade levels.
  const camp = (id) => id === 1000042 || id === 1000049;
  const tagOK = (t) => typeof t === "string" && /^#[A-Z0-9]{2,23}$/.test(t);
  function check(raw) {
    if (
      !tagOK(raw?.tag) ||
      !integer(raw.timestamp, 1, Date.now() / 1000 + 300) ||
      JSON.stringify(raw).length > 64000
    )
      throw Error("Choose a village export with a valid player tag and timestamp.");
    let count = 0;
    for (const group of groups) {
      const items = raw[group] ?? [];
      if (!Array.isArray(items) || (count += items.length) > 1500) throw Error("Invalid village inventory.");
      for (const row of items) {
        if (
          !integer(row?.data, 1, 999999999) ||
          ("lvl" in row && !integer(row.lvl, 0, 999)) ||
          ("cnt" in row && !integer(row.cnt, 1, 10000)) ||
          ("timer" in row && !integer(row.timer, 0, 31536000))
        )
          throw Error("Invalid level, quantity or timer in " + group);
      }
    }
    if (!raw.buildings?.some((x) => x.data === 1000001 && x.lvl > 0))
      throw Error("Town Hall missing from export.");
    return raw;
  }
  function checkPlan(plan) {
    if (
      !Array.isArray(plan) ||
      plan.length > 1000 ||
      plan.some(
        (g) =>
          !integer(g?.id, 1, 999999999) ||
          !integer(g.target, 1, 999) ||
          !integer(g.quantity, 1, 10000) ||
          (g.lane !== undefined && !integer(g.lane, 1, g.builder ? 3 : 6)) ||
          (g.source !== undefined && !integer(g.source, 1, 10000)) ||
          typeof g.builder !== "boolean",
      )
    )
      throw Error("Invalid plan or more than 1,000 entries.");
    return plan.filter((g) => !camp(g.id) || g.target === 1)
      .map(({ id, target, quantity, builder, lane, source }) => ({
        id, target, quantity, builder, ...(lane && { lane }), ...(source && { source }),
      }));
  }
  function checkEvents(events = []) {
    if (!Array.isArray(events) || events.length > 100) throw Error("Save up to 100 events per village.");
    return events.map(({ name, start, end, ids, builder }) => {
      if (typeof name !== "string" || !name.trim() || name.length > 60 ||
          !integer(start, 1, 253402300799) || !integer(end, start + 1, 253402300799) ||
          typeof builder !== "boolean" || !Array.isArray(ids) || ids.length > 64 ||
          ids.some(id => !integer(id, 1, 999999999))) throw Error("Check event name, dates and selections.");
      return { name: name.trim(), start, end, ids: [...new Set(ids)], builder };
    });
  }
  const hallId = builder => builder ? 1000034 : 1000001;
  function item(catalog, id, builder, level, hall, group) {
    const unit = catalog[id] || {}, full = unit.name || `Item #${id}`;
    const levels = Object.entries(unit.levels || {}).filter(([n]) => !camp(id) || +n === 1);
    const unlocked = levels.filter(([, u]) => u[builder ? "bh" : "th"] <= hall);
    return {
      id, full, name: full.split("/")[0], category: unit.category, group: unit.group || group,
      hero: unit.hero, rarity: unit.rarity, builder, level, merge: unit.merge,
      image: unit.images?.[level] || unit.image,
      cap: Math.max(0, ...unlocked.map(([n]) => +n)),
      gameCap: Math.max(0, ...levels.map(([n]) => +n)),
      next: unlocked.find(([n]) => +n === level + 1)?.[1],
    };
  }
  function inventory(raw, catalog) {
    const halls = [false, true].map(builder =>
      (raw[builder ? "buildings2" : "buildings"] || []).find(x => x.data === hallId(builder))?.lvl || 0);
    return groups.flatMap(group => {
      const builder = group.endsWith("2");
      return (raw[group] || []).filter(x => x.lvl != null).map(x => ({
        ...item(catalog, x.data, builder, x.lvl, halls[+builder], group.replace(/2$/, "")),
        count: x.cnt || 1,
        geared: x.gear_up === 1 || x.gear_up === true,
        end: x.timer == null ? null : raw.timestamp + x.timer,
        cooldowns: cooldowns(x, raw.timestamp).map(([, end]) => end),
      }));
    });
  }
  // Upgrades marked as started on the overview since the latest export. They change
  // the inventory as the game would until a newer export replaces them.
  function checkStarted(started = []) {
    if (!Array.isArray(started) || started.length > 200) throw Error("Import a new export before starting more upgrades.");
    return started.map((s) => {
      const { id, builder, target, start, seconds, lane, geared, done } = s || {};
      if (!integer(id, 1, 999999999) || typeof builder !== "boolean" || !integer(target, 1, 999) ||
          !integer(start, 1, 253402214399) || !integer(seconds, 1, 31536000) ||
          (lane !== undefined && !integer(lane, 1, builder ? 3 : 6)) ||
          (done !== undefined && (!integer(done?.id, 1, 999999999) || !integer(done.end, 1, 253402300799))))
        throw Error("Invalid started upgrade.");
      return { id, builder, target, start, seconds, ...(lane && { lane }), ...(geared && { geared: true }),
        ...(done && { done: { id: done.id, end: done.end } }) };
    });
  }
  // Exports don't identify builders. Upgrades still running after an import keep the
  // builder number they had, so planned work stays with the right one.
  function checkSeats(seats = []) {
    if (!Array.isArray(seats) || seats.length > 20 || seats.some((s) => !integer(s?.id, 1, 999999999) ||
        typeof s.builder !== "boolean" || !integer(s.end, 1, 253402300799) || !integer(s.lane, 1, s.builder ? 3 : 6)))
      throw Error("Invalid builder assignments.");
    return seats.map(({ id, builder, end, lane }) => ({ id, builder, end, lane }));
  }
  function carrySeats(before, rows) {
    const seats = [], used = new Set();
    for (const [old, lane] of before) {
      const r = rows.filter(r => r.end && !used.has(r) && r.id === old.id && r.builder === old.builder && r.level === old.level)
        .sort((a,b) => Math.abs(a.end - old.end) - Math.abs(b.end - old.end))[0];
      if (!r) continue;
      used.add(r);
      seats.push({ id: r.id, builder: r.builder, end: r.end, lane });
    }
    return seats;
  }
  function begin(rows, started = [], catalog, stamp) {
    rows = rows.slice();
    const hall = builder => rows.find(r => r.id === hallId(builder))?.level || 0;
    const finish = i => {
      const r = rows[i];
      rows[i] = { ...r, ...item(catalog, r.id, r.builder, r.level + 1, hall(r.builder), r.group),
        end: null, lane: undefined, started: undefined, startedAt: undefined };
    };
    const take = (i, count = 1) => {
      const r = rows[i];
      if (r.count > count) rows[i] = { ...r, count: r.count - count };
      else rows.splice(i, 1);
    };
    started.forEach((s, index) => {
      if (s.start < stamp) return;
      const same = r => r.id === s.id && r.builder === s.builder;
      const find = level => {
        const free = r => same(r) && r.level === level && !r.end;
        const exact = rows.findIndex(r => free(r) && !!r.geared === !!s.geared);
        return exact < 0 ? rows.findIndex(free) : exact;
      };
      // The builder's previous upgrade is confirmed done by starting the next one.
      const done = s.done ? rows.findIndex(r => r.builder === s.builder && r.id === s.done.id && r.end === s.done.end) : -1;
      if (done >= 0) finish(done);
      const level = s.target - 1;
      let at = find(level);
      if (at < 0 && level) {
        const waiting = rows.findIndex(r => same(r) && r.level === level - 1 && r.end);
        if (waiting < 0) return;
        finish(waiting);
        at = waiting;
      }
      const from = at < 0 ? { ...item(catalog, s.id, s.builder, 0, hall(s.builder)), cooldowns: [] } : rows[at];
      if (at >= 0) take(at);
      if (!level) for (const input of from.merge || []) {
        for (let left = input.count; left > 0;) {
          const i = rows.findIndex(r => r.id === input.id && r.level === input.level && !r.end &&
            (input.geared === undefined || input.geared === !!r.geared));
          if (i < 0) break;
          const used = Math.min(left, rows[i].count);
          take(i, used);
          left -= used;
        }
      }
      rows.push({ ...from, count: 1, end: s.start + s.seconds, startedAt: s.start, started: index, lane: s.lane });
    });
    return rows;
  }
  function purchases(rows, catalog, builder) {
    const hall = rows.find(r => r.id === hallId(builder))?.level || 0;
    const placed = new Map();
    for (const r of rows) {
      if (r.builder !== builder) continue;
      placed.set(r.id, (placed.get(r.id) || 0) + r.count);
      // The shop limits count the original copies, including those already merged.
      for (const input of r.merge || [])
        placed.set(input.id, (placed.get(input.id) || 0) + r.count * input.count);
    }
    return Object.entries(catalog).flatMap(([key, unit]) => {
      if (!unit.limits || !(unit.levels[1][builder ? "bh" : "th"] <= hall)) return [];
      const limit = Object.entries(unit.limits).findLast(([level]) => +level <= hall)?.[1] || 0;
      const id = +key, count = limit - (placed.get(id) || 0);
      return count > 0 ? [{ ...item(catalog, id, builder, 0, hall), count, purchase: true }] : [];
    });
  }
  const boostTypes = {
    builder: { name: "Builder Potion", rate: 10, seconds: 3600 },
    research: { name: "Research Potion", rate: 24, seconds: 3600 },
    pet: { name: "Pet Potion", rate: 24, seconds: 3600 },
    tower: { name: "Clock Tower", rate: 10, base: true },
    towerPotion: { name: "Clock Tower Potion", rate: 10, base: true, seconds: 1800 },
  };
  const boostLimit = 50, potionLimit = 20;
  function checkBoosts(boosts = []) {
    if (!Array.isArray(boosts) || boosts.length > boostLimit)
      throw Error("Save up to 50 boosts per village.");
    return boosts.map((boost) => {
      const { type, start, repeat, count, zone } = boost || {};
      if (!Object.hasOwn(boostTypes, type) || !integer(start, 1, 253402214399) ||
          !["once", "daily", "23h"].includes(repeat) ||
          !integer(count, 1, type === "tower" ? 1 : potionLimit))
        throw Error("Check the boost type, start time and quantity.");
      if (repeat === "daily") {
        if (typeof zone !== "string" || zone.length > 80) throw Error("Choose a valid time zone.");
        new Intl.DateTimeFormat("en", { timeZone: zone });
      }
      return { type, start, repeat, count, ...(repeat === "daily" && { zone }) };
    });
  }
  const goldPassLimit = 50;
  const goldPassTiers = [10, 15, 20];
  function checkGoldPass(entries = []) {
    if (!Array.isArray(entries) || entries.length > goldPassLimit)
      throw Error("Save up to 50 Gold Pass unlocks per village.");
    return entries.map((entry) => {
      const { pct, start, repeat, zone } = entry || {};
      if (!goldPassTiers.includes(pct) || !integer(start, 1, 253402214399) ||
          !["once", "monthly"].includes(repeat) || typeof zone !== "string" || zone.length > 80)
        throw Error("Choose a Gold Pass tier, date, and time zone.");
      new Intl.DateTimeFormat("en", { timeZone: zone });
      return { pct, start, repeat, zone };
    });
  }
  const total = (rows) => rows.reduce((n, r) => n + r.count, 0);
  function cooldowns(fields, stamp) {
    return Object.entries(fields || {})
      .filter(([key, seconds]) => key.includes("cooldown") && integer(seconds, 1, 31536000))
      .map(([key, seconds]) => [key, stamp + seconds]);
  }
  function progress(rows, g) {
    const same = rows.filter((r) => r.id === g.id && r.builder === g.builder);
    const have = total(same.filter((r) => r.level >= g.target));
    const busy = total(same.filter((r) => r.level === g.target - 1 && r.end));
    return {
      have,
      busy,
      status: have >= g.quantity ? "Complete" : have + busy >= g.quantity ? "In progress" : "Planned",
    };
  }
  function candidate(rows, plan, r) {
    if (!r.next || r.end) return null;
    const g = { id: r.id, builder: r.builder, target: r.level + 1 },
      { have, busy } = progress(rows, g);
    const prior = plan.filter((x) => x.id === g.id && x.builder === g.builder && x.target === g.target);
    const quantity = Math.max(have + busy, ...prior.map((x) => x.quantity)) + 1;
    return quantity <= have + busy + r.count ? { ...g, quantity } : null;
  }
  function remove(plan, i) {
    const [g] = plan.splice(i, 1);
    for (const x of plan) {
      if (x.id !== g.id || x.builder !== g.builder) continue;
      if (x.target === g.target && x.quantity > g.quantity) x.quantity--;
      if (x.target === g.target + 1 && x.source === g.quantity) delete x.source;
      else if (x.target === g.target + 1 && x.source > g.quantity) x.source--;
    }
  }
  function merge(...sets) {
    return [...new Map(sets.flat().map((x) => [x.timestamp, x])).values()].sort(
      (a, b) => b.timestamp - a.timestamp,
    );
  }
  function demo() {
    return {
      tag: "#DEMO",
      timestamp: Math.floor(Date.now() / 1000),
      buildings: [
        { data: 1000001, lvl: 13 },
        { data: 1000008, lvl: 15, cnt: 4 },
        { data: 1000008, lvl: 16, timer: 9400 },
        { data: 1000009, lvl: 17, cnt: 5 },
        { data: 1000004, lvl: 15, cnt: 7 },
        { data: 1000000, lvl: 10, cnt: 4 },
        { data: 1000007, lvl: 11 },
        { data: 1000015, lvl: 1, cnt: 5 },
      ],
      heroes: [
        { data: 28000000, lvl: 61 },
        { data: 28000001, lvl: 69, timer: 49100 },
      ],
      units: [
        { data: 4000000, lvl: 9 },
        { data: 4000001, lvl: 8 },
        { data: 4000008, lvl: 7, timer: 92000 },
      ],
      spells: [{ data: 26000000, lvl: 9 }],
      equipment: [{ data: 90000000, lvl: 11 }],
      buildings2: [
        { data: 1000034, lvl: 8 },
        { data: 1000041, lvl: 6, cnt: 2 },
        { data: 1000046, lvl: 7, timer: 7200 },
      ],
      units2: [{ data: 4000034, lvl: 13 }],
      heroes2: [{ data: 28000003, lvl: 19 }],
    };
  }
  return { groups, check, checkPlan, checkEvents, checkBoosts, boostTypes, boostLimit, potionLimit,
    checkGoldPass, goldPassTiers, checkStarted, begin, checkSeats, carrySeats,
    inventory, purchases, item, progress, candidate, remove, total, merge, demo, tagOK, cooldowns };
})();
