// Pure planning logic. Times are Unix seconds. Each call handles one base.
globalThis.BuilderSchedule = (() => {
  "use strict";
  const M = VillageModel;
  function builders(rows, builder) {
    const owned = (id) => M.total(rows.filter((r) => r.id === id && r.level > 0));
    if (builder) {
      const hall = rows.find((r) => r.id === 1000034)?.level || 0;
      return Number(hall > 0) + Number(hall >= 6) + Number(!!owned(1000047));
    }
    return Math.min(5, owned(1000015) || 5) + Number(!!owned(1000064));
  }
  function track(r) {
    if (r.category === "pets") return "Pet House";
    if (r.category === "bbtroops") return "Star Lab";
    if (["elixir", "dark", "espells", "dspells", "siege", "squads"].includes(r.category))
      return "Laboratory";
    return "Builder";
  }

  // The export groups identical copies. Consume one copy at the previous
  // level for each upgrade, then offer its output to the next level.
  function project(rows, goals) {
    const pool = rows.map((r) => ({
      r, level: r.level + Number(!!r.end), count: r.count, ready: r.end || 0,
    })).sort((a,b) => a.ready - b.ready);
    const pending = goals.filter((g) => g.status === "Planned")
      .sort((a,b) => a.target - b.target || Number(!!b.source) - Number(!!a.source) || a.quantity - b.quantity);
    for (const g of pending) {
      const matches = (p) => p.count && p.r.id === g.id && p.level === g.target - 1;
      const input = (g.source && pool.find((p) => matches(p) && p.after?.quantity === g.source))
        || pool.find(matches);
      if (!input || !(g.target <= input.r.cap) || g.cost?.seconds == null) {
        g.blocked = !input ? "Previous level missing" : "Check hall cap or level data";
        continue;
      }
      input.count--;
      g.after = input.after;
      g.ready = input.ready;
      pool.push({ r: input.r, level: g.target, count: 1, after: g, ready: 0 });
    }
    return pool.filter((p) => p.count && p.level < p.r.cap);
  }

  function chain(rows, plan, input, through, lane) {
    const { id, builder, cap } = input.r;
    if (!Number.isInteger(through) || through <= input.level || through > cap) throw Error("Choose a valid level.");
    const steps = [];
    let source = input.after?.quantity;
    for (let target = input.level + 1; target <= through; target++) {
      const { have, busy } = M.progress(rows, { id, builder, target });
      const prior = plan.filter((g) => g.builder === builder && g.id === id && g.target === target);
      const quantity = Math.max(have + busy, ...prior.map((g) => g.quantity)) + 1;
      steps.push({ id, builder, target, quantity, ...(lane && { lane }), ...(source && { source }) });
      source = quantity;
    }
    return steps;
  }

  // Queue indices refer to the saved plan, which interleaves the two bases.
  // Keep the other base in its original slots and move the entire goal,
  // including its copy number and any link to a previous level.
  function move(plan, i, { anchor, after, lane }) {
    const goal = plan[i];
    if (lane) goal.lane = lane;
    if (anchor == null || anchor === i) return;
    const indices = plan.map((_, j) => j).filter((j) => plan[j].builder === goal.builder);
    const order = indices.filter((j) => j !== i);
    const at = order.indexOf(anchor);
    if (at < 0) throw Error("Choose an upgrade from the same base.");
    order.splice(at + Number(!!after), 0, i);
    const sorted = order.map((j) => plan[j]);
    indices.forEach((j, pos) => { plan[j] = sorted[pos]; });
  }

  function conflicts(job, events) {
    return events.filter(e => e.ids.includes(job.r.id) && job.start < e.end && job.end > e.start);
  }

  // Consecutive equipment levels share a card, even with timed jobs between them.
  function equipment(goals) {
    const cards = [];
    for (const g of goals) {
      if (g.r.category !== "equip" || g.status !== "Planned" || g.blocked) continue;
      let card = cards.at(-1);
      if (!card || card.r.id !== g.id || card.to !== g.target - 1) {
        card = { r: g.r, from: g.target - 1, indices: [], costs: new Map() };
        cards.push(card);
      }
      card.indices.push(g.i);
      card.to = g.target;
      for (const [k,n] of g.cost.costs) card.costs.set(k, (card.costs.get(k) || 0) + n);
    }
    return cards;
  }

  function moveCard(plan, cards, from, anchor, after) {
    const order = cards.slice();
    const [card] = order.splice(from, 1);
    order.splice(order.indexOf(cards[anchor]) + Number(after), 0, card);
    const last = new Map();
    for (const c of order) {
      if (last.has(c.r.id) && last.get(c.r.id) !== c.from) return false;
      last.set(c.r.id, c.to);
    }
    const sorted = order.flatMap(c => c.indices.map(i => plan[i]));
    cards.flatMap(c => c.indices).forEach((i,j) => plan[i] = sorted[j]);
    return true;
  }

  function schedule(rows, goals, builder, now) {
    const options = project(rows, goals);
    const busy = rows.filter((r) => r.end > now).sort((a,b) => a.end - b.end);
    const count = Math.max(builders(rows, builder),
      Math.min(builder ? 3 : 6, M.total(busy.filter((r) => track(r) === "Builder"))));
    const workers = Array.from({length: count}, (_, i) => ({ name: "Builder " + (i + 1), jobs: [] }));
    const lanes = [...workers];
    function slots(r) {
      const name = track(r);
      if (name === "Builder") return workers;
      let lane = lanes.find((l) => l.name === name);
      if (!lane) lanes.push(lane = { name, jobs: [] });
      return [lane];
    }
    for (const r of busy) {
      const choices = slots(r);
      for (let n = 0; n < Math.min(r.count, choices.length); n++) {
        const lane = choices.find((l) => !l.jobs.length);
        if (lane) lane.jobs.push({ r, start: now, end: r.end, target: r.level + 1, live: true });
      }
    }
    // Reserve priority jobs first. Shorter work may still fit before a
    // reserved job waiting for its prerequisite on another builder.
    function place(g) {
      if (g.status !== "Planned" || g.blocked || g.end) return;
      if (g.after) place(g.after);
      const ready = Math.max(now, g.ready, g.after?.end || 0);
      const length = g.cost.seconds;
      if (!length) {
        g.start = g.end = ready;
        g.worker = "Instant";
        return;
      }
      const choices = track(g.r) === "Builder" && workers[g.lane - 1] ? [workers[g.lane - 1]] : slots(g.r);
      let best;
      for (const lane of choices) {
        let start = ready;
        for (const job of lane.jobs) {
          if (start + length <= job.start) break;
          start = Math.max(start, job.end);
        }
        if (!best || start < best.start) best = { lane, start };
      }
      if (!best) {
        g.blocked = "No builder available";
        return;
      }
      g.start = best.start;
      g.end = g.start + length;
      g.worker = best.lane.name;
      best.lane.jobs.push(g);
      best.lane.jobs.sort((a,b) => a.start - b.start);
    }
    goals.forEach(place);
    const end = Math.max(now, ...lanes.map((l) => l.jobs.at(-1)?.end || 0));
    return { count, lanes, options, now, end };
  }
  return { schedule, chain, track, project, move, equipment, moveCard, conflicts };
})();
