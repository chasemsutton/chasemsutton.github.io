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
  const nameLimit = 30;
  const tagOK = (t) => typeof t === "string" && /^#[A-Z0-9]{2,23}$/.test(t);
  // The game's export has a tag but no name, so a village can be given one.
  function checkName(name = "") {
    if (typeof name !== "string" || (name = name.replace(/[\s\p{Cc}]+/gu, " ").trim()).length > nameLimit)
      throw Error(`Use up to ${nameLimit} characters for a nickname.`);
    return name;
  }
  const villageName = (v) => (v.tag === "#DEMO" ? "Sample village" : v.name || v.tag);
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
          (g.mergedBefore !== undefined && !integer(g.mergedBefore, 0, 10000)) ||
          (g.lane !== undefined && !integer(g.lane, 1, g.builder ? 3 : 6)) ||
          (g.source !== undefined && !integer(g.source, 1, 10000)) ||
          typeof g.builder !== "boolean",
      )
    )
      throw Error("Invalid plan or more than 1,000 entries.");
    return plan.filter((g) => !camp(g.id) || g.target === 1)
      .map(({ id, target, quantity, builder, lane, source, joined, mergedBefore }) => ({
        id, target, quantity, builder, ...(mergedBefore !== undefined && { mergedBefore }), ...(lane && { lane }), ...(source && { source }),
        ...(source && joined === true && { joined }),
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
  // Highest level of an item at a hall. Every row of every village asks, so answers are kept.
  const caps = new WeakMap();
  function capOf(id, levels, needed, hall = Infinity) {
    if (!levels) return 0;
    const known = caps.get(levels) || caps.set(levels, new Map()).get(levels), key = needed + hall;
    if (!known.has(key)) known.set(key, Math.max(0, ...Object.keys(levels).map(Number)
      .filter(n => (!camp(id) || n === 1) && (hall === Infinity || levels[n][needed] <= hall))));
    return known.get(key);
  }
  function item(catalog, id, builder, level, hall, group) {
    const unit = catalog[id] || {}, full = unit.name || `Item #${id}`, needed = builder ? "bh" : "th";
    const after = camp(id) && level ? undefined : unit.levels?.[level + 1];
    return {
      id, full, name: full.split("/")[0], category: unit.category, group: unit.group || group,
      hero: unit.hero, rarity: unit.rarity, builder, level,
      merge: unit.merge?.map(input => ({ ...input, maxCopies: Math.max(0, ...Object.values(catalog[input.id]?.limits || {})) })),
      ingredient: lists(catalog).ingredients.has(id),
      image: unit.images?.[level] || unit.image,
      cap: capOf(id, unit.levels, needed, hall),
      gameCap: capOf(id, unit.levels, needed),
      next: after?.[needed] <= hall ? after : undefined,
    };
  }
  // Buildings that hold back an upgrade besides the hall itself.
  const gates = { lab: 1000007, hh: 1000071, ph: 1000068, bs: 1000070, starLab: 1000046 };
  function needs(catalog, { id, builder, target }) {
    const u = catalog[id]?.levels?.[target] || {};
    return [[hallId(builder), u[builder ? "bh" : "th"]], ...Object.entries(gates).map(([key, gate]) => [gate, u[key]])]
      .filter(([gate, level]) => gate !== id && integer(level, 1, 99)).map(([gate, level]) => ({ id: gate, level }));
  }
  // The highest hall the village reaches once its running and planned hall upgrades finish.
  function reach(rows, plan, builder) {
    const id = hallId(builder), hall = rows.find(r => r.id === id);
    let level = hall ? hall.level + Number(!!hall.end) : 0;
    while (level && plan.some(g => g.id === id && g.builder === builder && g.target === level + 1)) level++;
    return level;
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
    // The closest finish times go first, so a finished upgrade can't take the number of an
    // identical one that is still running.
    const pairs = [...before].flatMap(([old, lane]) =>
      rows.filter(r => r.end && r.id === old.id && r.builder === old.builder && r.level === old.level)
        .map(r => ({ old, lane, r, gap: Math.abs(r.end - old.end) }))).sort((a,b) => a.gap - b.gap);
    for (const { old, lane, r } of pairs) {
      if (used.has(old) || used.has(r)) continue;
      used.add(old).add(r);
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
      // A finished hall raises the caps of everything on its base.
      if (r.id === hallId(r.builder)) rows = rows.map(x => x.builder !== r.builder ? x :
        { ...x, ...item(catalog, x.id, x.builder, x.level, hall(x.builder), x.group) });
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
  // The parts of the catalog with shop limits, and the ones halls open up.
  const listed = new WeakMap();
  const lists = catalog => listed.get(catalog) || listed.set(catalog, {
    ingredients: new Set(Object.values(catalog).flatMap(u => (u.merge || []).map(x => x.id))),
    sold: Object.entries(catalog).filter(([, unit]) => unit.limits),
    opened: Object.entries(catalog).filter(([, unit]) => unlockable.includes(unit.category)),
  }).get(catalog);
  // Copies left to place now, then the extra ones each hall up to `last` adds.
  function purchases(rows, catalog, builder, last = 0) {
    const hall = rows.find(r => r.id === hallId(builder))?.level || 0;
    const placed = new Map();
    for (const r of rows) {
      if (r.builder !== builder) continue;
      placed.set(r.id, (placed.get(r.id) || 0) + r.count);
      // The shop limits count the original copies, including those already merged.
      for (const input of r.merge || [])
        placed.set(input.id, (placed.get(input.id) || 0) + r.count * input.count);
    }
    return lists(catalog).sold.flatMap(([key, unit]) => {
      const copies = [], id = +key;
      let owned = placed.get(id) || 0;
      for (let at = hall; at <= Math.max(hall, last); at++) {
        if (!(unit.levels[1][builder ? "bh" : "th"] <= at)) continue;
        const limit = Object.entries(unit.limits).findLast(([level]) => +level <= at)?.[1] || 0;
        const count = limit - owned;
        if (count <= 0) continue;
        copies.push({ ...item(catalog, id, builder, 0, at), count, purchase: true, ...(at > hall && { hall: at }) });
        owned = limit;
      }
      return copies;
    });
  }
  // Troops, spells, pets and heroes a later hall opens up. They arrive at level 1 and
  // aren't in the export yet. Keep the ones already planned once that hall is done.
  const unlockable = ["elixir", "dark", "espells", "dspells", "siege", "squads", "pets", "heroes", "bbtroops", "bbheroes"];
  function unlocks(rows, catalog, builder, last, plan = []) {
    const hall = rows.find(r => r.id === hallId(builder))?.level || 0, names = new Map();
    const units = lists(catalog).opened.filter(([, unit]) => unit.category.startsWith("bb") === builder);
    for (const [, unit] of units) names.set(unit.name, (names.get(unit.name) || 0) + 1);
    return units.flatMap(([key, unit]) => {
      const id = +key, first = Math.min(...Object.keys(unit.levels).map(Number)), at = unit.levels[first]?.[builder ? "bh" : "th"];
      // Two IDs share the name Meteor Golem; an export has to show which one is real.
      if (!(at <= last) || rows.some(r => r.id === id) || names.get(unit.name) > 1 ||
          !(at > hall || plan.some(g => g.id === id && g.builder === builder))) return [];
      return [{ ...item(catalog, id, builder, first, Math.max(at, hall)), count: 1, unlock: true, ...(at > hall && { hall: at }) }];
    });
  }
  // Copies each hall allows of things the picker doesn't sell: walls and free buildings.
  // From the wiki's Wall, Helper Hut, Crafting Station and Builder Hall pages, Dec 22, 2026.
  const unsold = [
    { 1000010: { 2: 25, 3: 50, 4: 75, 5: 100, 6: 125, 7: 175, 8: 225, 9: 250, 10: 275, 11: 300, 14: 325, 19: 350 },
      1000093: { 9: 1 }, 1000097: { 11: 1 } },
    { 1000033: { 1: 10, 2: 20, 3: 50, 4: 75, 5: 100, 6: 120, 7: 140, 8: 160, 9: 180 },
      1000042: { 1: 1, 2: 2, 3: 3, 4: 4, 6: 5, 7: 6 }, 1000049: { 6: 1, 9: 2 }, 1000039: { 4: 1 }, 1000078: { 6: 1 } },
  ];
  // What the game asks for before a hall can be upgraded: everything it allows placed,
  // walls, traps and merges included, a Hero Hall high enough for its heroes, and at Town Hall 16
  // the Eagle Artillery that merges into the hall. The Clan Castle is exempt. Unsold items
  // can't be planned, so they are only checked at the current hall, against the export.
  function hallNeeds(rows, catalog, builder, hall, raw = {}) {
    const build = new Map(), raise = [];
    for (const p of purchases(rows, catalog, builder, hall))
      if (p.id !== 1000014) build.set(p.id, (build.get(p.id) || 0) + p.count);
    if (rows.find(r => r.id === hallId(builder))?.level === hall)
      for (const [key, limits] of Object.entries(unsold[Number(builder)])) {
        const id = +key, limit = Object.entries(limits).findLast(([level]) => +level <= hall)?.[1] || 0;
        // The Crafting Station has no level of its own, so the inventory leaves it out.
        const listed = (raw[builder ? "buildings2" : "buildings"] || []).filter(x => x.data === id && x.lvl == null).length;
        const count = limit - listed - total(rows.filter(r => r.id === id && r.builder === builder));
        if (count > 0) build.set(id, count);
      }
    if (!builder) {
      const heroes = Object.values(catalog).filter(u => u.category === "heroes" && u.levels[1]?.th <= hall).map(u => u.levels[1].hh || 0);
      if (heroes.length) raise.push({ id: gates.hh, level: Math.max(...heroes) });
      if (hall === 16) raise.push({ id: 1000031, level: 7 });
    }
    return { build: [...build].map(([id, count]) => ({ id, count })), raise };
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
  // A merge spends its inputs when construction starts. Keep credit for their
  // levels, without putting the spent defenses back in the scheduler's pool.
  // Older plans numbered only standalone copies. Credit only the shortfall
  // implied by their highest copy number, leaving remaining copies upgradeable.
  function mergeBase(rows, plan, id, builder) {
    const goals = plan.filter(g => g.id === id && g.builder === builder);
    const known = goals.find(g => g.mergedBefore !== undefined);
    if (known) return known.mergedBefore;
    const used = mergedCount(rows, id, builder, 1);
    let left = total(rows.filter(r => r.id === id && r.builder === builder && !r.purchase));
    // A legacy placement can be for a copy that isn't unlocked yet. Leave
    // room for it instead of crediting it to a merge that predates the plan.
    if (used && goals.some(g => g.target === 1)) {
      const input = rows.flatMap(r => r.merge || []).find(x => x.id === id);
      left = Math.max(left, (input?.maxCopies || 0) - used);
    }
    const highest = Math.max(left, ...goals.map(g => g.quantity));
    return Math.max(0, used - (highest - left));
  }
  function mergedCount(rows, id, builder, target) {
    let count = 0;
    for (const r of rows) if (r.merge && r.builder === builder && (r.level || r.end))
      for (const input of r.merge) if (input.id === id && input.level >= target) count += r.count * input.count;
    return count;
  }
  function progress(rows, g, plan = [g]) {
    const same = rows.filter((r) => r.id === g.id && r.builder === g.builder);
    const used = mergedCount(rows, g.id, g.builder, g.target);
    const credit = used ? Math.max(0, used - (g.mergedBefore ?? mergeBase(rows, plan, g.id, g.builder))) : 0;
    const have = total(same.filter((r) => r.level >= g.target)) + credit;
    const busy = total(same.filter((r) => r.level === g.target - 1 && r.end));
    return {
      have,
      busy,
      status: have >= g.quantity ? "Complete" : have + busy >= g.quantity ? "In progress" : "Planned",
    };
  }
  function candidate(rows, plan, r) {
    if (!r.next || r.end) return null;
    const g = { id: r.id, builder: r.builder, target: r.level + 1,
      ...(r.ingredient && { mergedBefore: mergeBase(rows, plan, r.id, r.builder) }) },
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
      if (x.target === g.target + 1 && x.source === g.quantity) {
        delete x.source;
        delete x.joined;
      }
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
    inventory, purchases, unlocks, needs, reach, hallNeeds, hallId, item, progress, mergeBase, candidate, remove, total, merge, demo, tagOK, nameLimit, checkName, villageName, cooldowns };
})();
