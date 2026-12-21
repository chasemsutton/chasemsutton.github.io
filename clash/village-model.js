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
  function inventory(raw, catalog) {
    const rows = groups.flatMap((group) =>
      (raw[group] || [])
        .filter((x) => x.lvl != null)
        .map((x) => {
          const id = x.data,
            unit = catalog[id] || {},
            full = unit.name || `Item #${id}`;
          return {
            id,
            full,
            name: full.split("/")[0],
            category: unit.category,
            group: unit.group || group.replace(/2$/, ""),
            hero: unit.hero,
            rarity: unit.rarity,
            builder: group.endsWith("2"),
            level: x.lvl,
            count: x.cnt || 1,
            image: unit.images?.[x.lvl] || unit.image,
            end: x.timer == null ? null : raw.timestamp + x.timer,
            cooldowns: cooldowns(x, raw.timestamp).map(([, end]) => end),
          };
        }),
    );
    const halls = [1000001, 1000034].map((i) => rows.find((r) => r.id === i)?.level || 0);
    for (const r of rows) {
      const entries = Object.entries(catalog[r.id]?.levels || {}).filter(
        ([n, u]) => (!camp(r.id) || +n === 1) && u[r.builder ? "bh" : "th"] <= halls[+r.builder],
      );
      r.cap = Math.max(0, ...entries.map(([n]) => +n));
      r.gameCap = Math.max(0, ...Object.keys(catalog[r.id]?.levels || {}).filter(n => !camp(r.id) || +n === 1).map(Number));
      r.next = entries.find(([n]) => +n === r.level + 1)?.[1];
    }
    return rows;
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
  return { check, checkPlan, checkEvents, checkBoosts, boostTypes, boostLimit, potionLimit,
    checkGoldPass, goldPassTiers,
    inventory, progress, candidate, remove, total, merge, demo, tagOK, cooldowns };
})();
