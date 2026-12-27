// What a village is doing now and what its plan does next. Pure logic shared by the
// browser and the Worker, so a notification names the same upgrade as the timeline.
globalThis.VillageForecast = (() => {
  "use strict";
  const M = VillageModel, B = BuilderSchedule;
  const noPass = ["equip", "helpers"]; // Ore and gem costs have no Gold Pass savings.

  // The inventory with known builder numbers and the upgrades marked as started.
  // `list` is M.inventory's answer, if someone already has it. It gets changed.
  function inventory(raw, catalog, { seats = [], started = [] } = {}, list = M.inventory(raw, catalog)) {
    const left = seats.slice();
    for (const r of list) {
      const at = r.end ? left.findIndex(s => s.id === r.id && s.builder === r.builder && s.end === r.end) : -1;
      if (at >= 0) r.lane = left.splice(at, 1)[0].lane;
    }
    return M.begin(list, started, catalog, raw.timestamp);
  }
  // Builder numbers to keep when a newer export replaces these rows.
  const carry = (rows, raw, catalog, list = M.inventory(raw, catalog)) => M.carrySeats([false, true].flatMap(builder =>
    [...B.seats(rows.filter(r => r.builder === builder), builder)]), list);

  // What a newer export can't say about the upgrades it replaces: builder numbers, starts
  // and finishes sped up by boosts.
  function hints(raw, catalog, { seats, started = [], boosts }) {
    const rows = inventory(raw, catalog, { seats }), stamp = raw.timestamp;
    const timers = [false, true].flatMap(builder => B.schedule(rows.filter(r => r.builder === builder), [], builder, stamp,
      { boosts, stamp, towerReady: towerReady(raw) }).timers);
    const lane = r => +r.worker?.match(/^Builder (\d+)$/)?.[1] || undefined;
    return [
      ...timers.map(r => ({ id: r.id, builder: r.builder, target: r.level + 1, end: r.end, lane: lane(r) })),
      ...started.map(s => ({ id: s.id, builder: s.builder, target: s.target, start: s.start, end: s.start + s.seconds, lane: s.lane })),
    ];
  }

  function price(level, { cost = 1, time = 1 } = {}) {
    if (!level) return null;
    const amounts = [level.cost].flat(), resources = [level.resource].flat();
    const parts = amounts.map((n, i) => [resources[i], Math.round(n * cost)]).filter(([, n]) => n > 0);
    return {
      costs: level.payment === "any" && parts.length ? [[parts.map(p => p[0]).join(" or "), parts[0][1]]] : parts,
      seconds: Number.isFinite(level.seconds) ? Math.round(level.seconds * time) : null,
    };
  }
  // Events that make upgrades cheaper or faster, as times. A date without a time is that whole
  // day in `zone`, or on this device.
  function sales(list, zone) {
    const moment = (value, days) => {
      const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)?.slice(1).map(Number);
      if (!date) return Date.parse(value) / 1000;
      const [y, m, d] = [date[0], date[1] - 1, date[2] + days];
      return zone ? B.wallToUnix(Date.UTC(y, m, d) / 1000, B.wallClock(zone)) : new Date(y, m, d).getTime() / 1000;
    };
    return list.filter(e => e.costMultiplier < 1 || e.timeMultiplier < 1).map(e => ({
      name: e.name, categories: e.categories || [], cost: e.costMultiplier ?? 1, time: e.timeMultiplier ?? 1,
      start: moment(e.start, 0), end: moment(e.end, 1),
    }));
  }
  const covers = (sale, category, time) => time >= sale.start && time < sale.end && sale.categories.includes(category);
  // What an upgrade that starts at `time` saves. `pass` is the Gold Pass boost by then.
  // They multiply: 50% off with a 20% boost is 60% off.
  function savings(category, time, pass, sales) {
    const boost = noPass.includes(category) ? 0 : pass(time), on = sales.filter(s => covers(s, category, time));
    return {
      cost: on.reduce((n, s) => n * s.cost, 1 - boost / 100),
      time: on.reduce((n, s) => n * s.time, 1 - boost / 100),
      from: [...(boost ? [`Gold Pass ${boost}%`] : []), ...on.map(s => s.name)],
    };
  }
  // One base's planned upgrades with their status. `i` is the place in the saved plan.
  function goals(rows, plan, builder, catalog, costOf = price) {
    const hall = rows.find(r => r.id === M.hallId(builder))?.level || 0;
    return plan.map((g, i) => ({ ...g, i })).filter(g => g.builder === builder).map(g => {
      const r = rows.find(x => x.id === g.id && x.builder === builder) || M.item(catalog, g.id, builder, 0, hall);
      return { ...g, r, ...M.progress(rows, g, plan), cost: costOf(catalog[g.id]?.levels[g.target], r.category) };
    });
  }
  // Everything not built yet, including what the hall upgrades in the plan will unlock.
  // `later` is each item's cap once those halls are done.
  function copies(rows, plan, builder, catalog, list = rows.filter(r => r.builder === builder)) {
    const last = M.reach(list, plan, builder);
    const extra = [...M.purchases(rows, catalog, builder, last), ...M.unlocks(list, catalog, builder, last, plan)];
    for (const r of [...list, ...extra]) r.later = M.item(catalog, r.id, builder, 0, last).cap;
    return extra;
  }
  const towerReady = raw => M.cooldowns(raw.boosts, raw.timestamp).find(([key]) => key === "clocktower_cooldown")?.[1] || 0;
  function schedule({ raw, rows, plan, boosts, builder, catalog, costAt }, list, upcoming, now) {
    return B.schedule(list, upcoming, builder, now, {
      boosts, stamp: raw.timestamp, towerReady: towerReady(raw), costAt,
      purchases: copies(rows, plan, builder, catalog, list),
      needs: g => M.needs(catalog, g),
      hallNeeds: hall => M.hallNeeds(rows, catalog, builder, hall, raw),
    });
  }
  // The first planned upgrade on the same builder, Laboratory or Pet House.
  const following = (board, r) => board.lanes.find(l => l.name === r.worker)?.jobs.find(j => !j.live);

  return { inventory, carry, hints, price, sales, covers, savings, goals, copies, towerReady, schedule, following };
})();
