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

  // Builder numbers follow the finish order, after any already assigned. An expired
  // timer keeps its number, so the other builders and their planned work don't shift.
  function seats(rows, builder) {
    const limit = builder ? 3 : 6, seats = new Map(), taken = new Set();
    const due = (r) => r.workEnd || r.end;
    const crew = rows.filter((r) => r.end && track(r) === "Builder").sort((a,b) => due(a) - due(b));
    const sit = (r, n) => { if (!taken.has(n)) { seats.set(r, n); taken.add(n); } };
    for (const r of crew) if (r.lane) sit(r, r.lane);
    for (const r of crew) for (let n = 1; n <= limit && !seats.has(r); n++) sit(r, n);
    return seats;
  }

  // Levels added together stay one group: `joined` marks an upgrade that moves and runs
  // with the level before it, which `source` names.
  const alike = (a, b) => a.id === b.id && a.builder === b.builder;
  const joins = (g, prior) => g.joined && g.source === prior.quantity && g.target === prior.target + 1 && alike(g, prior);
  // Where a group's upgrades are in the saved plan, lowest level first.
  function group(plan, i) {
    const places = [i];
    for (let at; (at = plan.findIndex(p => joins(plan[places[0]], p))) >= 0;) places.unshift(at);
    for (let at; (at = plan.findIndex(p => joins(p, plan[places.at(-1)]))) >= 0;) places.push(at);
    return places;
  }
  function split(plan, i) {
    for (const n of group(plan, i)) delete plan[n].joined;
  }
  // Group an upgrade, or one that is running, with the next level of the same item. Copies are
  // alike, so whatever followed the first one trades places with it. Work that follows a running
  // upgrade goes first in the plan, so it still comes next once that is done.
  function link(plan, i, j) {
    const first = i?.live ? i : plan[i], next = plan[j];
    if (!first || !next || !alike(first, next) || next.target !== first.target + 1) throw Error("Only levels that follow each other can be linked.");
    const other = plan.find(g => g !== next && alike(g, first) && g.target === next.target && g.source === first.quantity);
    if (other) {
      delete other.joined;
      if (next.source) other.source = next.source;
      else delete other.source;
    }
    next.source = first.quantity;
    next.joined = true;
    const lane = first.lane || next.lane;
    for (const n of group(plan, j)) {
      if (lane) plan[n].lane = lane;
      else delete plan[n].lane;
    }
    if (first.live) move(plan, j, { anchor: plan.findIndex(g => g.builder === next.builder), after: false });
  }

  // The export groups identical copies. Consume one copy at the previous
  // level for each upgrade, then offer its output to the next level.
  const cap = (r) => r.later ?? r.cap;  // `later` counts hall upgrades still in the plan.
  function project(rows, goals) {
    const pool = rows.map((r) => ({
      r, level: r.level + Number(!!r.end), count: r.count, ready: r.end || 0,
    })).sort((a,b) => a.ready - b.ready);
    const pending = goals.filter((g) => g.status === "Planned")
      .sort((a,b) => a.target - b.target || Number(!!b.joined) - Number(!!a.joined) || Number(!!b.source) - Number(!!a.source) || a.quantity - b.quantity);
    for (const g of pending) {
      Object.assign(g, { lead: g, steps: [g] });
      const matches = (p) => p.count && p.r.id === g.id && p.level === g.target - 1;
      const running = g.joined && pool.find((p) => matches(p) && !p.after && p.r.copy === g.source);
      const input = (g.source && pool.find((p) => matches(p) && p.after?.quantity === g.source))
        || running || pool.find(matches);
      if (!input || !(g.target <= cap(input.r)) || g.cost?.seconds == null) {
        g.blocked = !input ? "Previous level missing" : g.target > cap(input.r) && g.target <= input.r.gameCap
          ? "Needs a higher hall in the plan first" : "Check hall cap or level data";
        continue;
      }
      input.count--;
      g.after = input.after;
      if (g.after && joins(g, g.after)) (g.lead = g.after.lead).steps.push(g);
      else if (running) g.behind = running.r;
      g.ready = input.ready;
      g.geared = input.r.geared;
      g.hall = input.r.hall;
      pool.push({ r: input.r, level: g.target, count: 1, after: g, ready: 0 });
    }
    return pool.filter((p) => p.count && p.level < cap(p.r));
  }

  function checkMerges(rows, goals) {
    const jobs = goals.filter(g => g.end).sort((a,b) => a.start - b.start);
    const recipes = jobs.filter(g => g.target === 1 && g.r.merge);
    if (!recipes.length) return;

    // Merge ingredients are max-level defenses. Count each copy once, at the
    // time it reaches the required level, and consume it at the merge's start.
    const levels = new Map(recipes.flatMap(g => g.r.merge.map(input => [input.id, input.level])));
    const stock = rows.filter(r => levels.has(r.id) && r.level + Number(!!r.end) >= levels.get(r.id))
      .map(r => ({ id: r.id, geared: !!r.geared, count: r.count, ready: r.end || 0 }));
    for (const g of jobs) {
      if (g.target === levels.get(g.id))
        stock.push({ id: g.id, geared: !!g.geared, count: 1, ready: g.end });
    }
    stock.sort((a,b) => a.ready - b.ready);
    for (const g of recipes) {
      const needed = g.r.merge.map(input => {
        const copies = stock.filter(r => r.id === input.id && r.ready <= g.start &&
          (input.geared === undefined || input.geared === r.geared));
        return { input, copies, available: M.total(copies) };
      });
      g.mergeWarnings = needed.filter(x => x.available < x.input.count)
        .map(({ input, available }) => ({ ...input, available }));
      if (g.mergeWarnings.length) continue;
      for (const { input, copies } of needed) {
        let remaining = input.count;
        for (const copy of copies) {
          const used = Math.min(remaining, copy.count);
          copy.count -= used;
          remaining -= used;
          if (!remaining) break;
        }
      }
    }
    for (const g of jobs) {
      if (g.after?.mergeWarnings?.length) g.mergeWarnings = g.after.mergeWarnings;
    }
  }

  // The game won't start a hall upgrade until everything the current hall allows is placed.
  // Placing a copy counts as soon as it starts; a required level counts when it finishes.
  function checkHalls(rows, goals, builder, hallNeeds) {
    const id = M.hallId(builder);
    for (const g of goals) {
      if (g.id !== id || !g.end) continue;
      const { build, raise } = hallNeeds(g.target - 1);
      const missing = [
        ...build.map(n => ({ ...n, count: n.count - goals.filter(x => x.id === n.id && x.target === 1 && x.end && x.start <= g.start).length })),
        ...raise.filter(n => !rows.some(r => r.id === n.id && r.level + Number(!!r.end && r.end <= g.start) >= n.level) &&
          !goals.some(x => x.id === n.id && x.target >= n.level && x.end && x.end <= g.start)),
      ].filter(n => n.count === undefined || n.count > 0);
      if (missing.length) g.hallWarnings = missing;
    }
  }

  function chain(rows, plan, input, through, lane) {
    const { id, builder } = input.r;
    if (!Number.isInteger(through) || through <= input.level || through > cap(input.r)) throw Error("Choose a valid level.");
    const steps = [];
    const base = input.r.ingredient ? { mergedBefore: M.mergeBase(rows, plan, id, builder) } : {};
    let source = input.after?.quantity;
    for (let target = input.level + 1; target <= through; target++) {
      const { have, busy } = M.progress(rows, { id, builder, target, ...base });
      const prior = plan.filter((g) => g.builder === builder && g.id === id && g.target === target);
      const quantity = Math.max(have + busy, ...prior.map((g) => g.quantity)) + 1;
      steps.push({ id, builder, target, quantity, ...base, ...(lane && { lane }), ...(source && { source }), ...(steps.length && { joined: true }) });
      source = quantity;
    }
    return steps;
  }

  // Queue indices refer to the saved plan, which interleaves the two bases.
  // Keep the other base in its original slots and move the entire goal,
  // including its copy number and any link to a previous level. Groups move whole,
  // and nothing lands inside one.
  function move(plan, i, { anchor, after, lane }) {
    const moving = group(plan, i);
    if (lane) for (const j of moving) plan[j].lane = lane;
    if (anchor == null || moving.includes(anchor)) return;
    const indices = plan.map((_, j) => j).filter((j) => plan[j].builder === plan[i].builder);
    const order = indices.filter((j) => !moving.includes(j));
    if (!order.includes(anchor)) throw Error("Choose an upgrade from the same base.");
    const spots = group(plan, anchor).map((j) => order.indexOf(j));
    order.splice(after ? Math.max(...spots) + 1 : Math.min(...spots), 0, ...moving);
    const sorted = order.map((j) => plan[j]);
    indices.forEach((j, pos) => { plan[j] = sorted[pos]; });
  }

  // Identical copies count toward quantity goals in order. Starting a later copy
  // takes over the next open goal, so its own entry is the one marked in progress.
  function claim(plan, i, rows) {
    const g = plan[i], { have, busy } = M.progress(rows, g, plan);
    const same = (x) => x.id === g.id && x.builder === g.builder;
    const first = plan.filter((x) => same(x) && x.target === g.target && x.quantity > have + busy)
      .sort((a,b) => a.quantity - b.quantity)[0];
    if (!first || first === g) return;
    const [a, b] = [g.quantity, first.quantity];
    for (const x of plan) {
      if (!same(x) || x.target !== g.target + 1) continue;
      if (x.source === a) x.source = b;
      else if (x.source === b) x.source = a;
    }
    g.quantity = b;
    first.quantity = a;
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

  const day = 86400, rolling = 23 * 3600;
  // Time zone formats are slow to make, so each is made once.
  const clocks = new Map();
  const wallClock = zone => clocks.get(zone) || clocks.set(zone, clockIn(zone)).get(zone);
  function clockIn(zone) {
    const format = new Intl.DateTimeFormat("sv-SE", {
      timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
    });
    return (time) => Date.parse(format.format(time * 1000).replace(" ", "T") + "Z") / 1000;
  }
  function wallToUnix(local, wall) {
    // Use the earlier time in a fall-back fold and move forward through a spring gap.
    const offsets = [local - day, local + day].map(t => wall(t) - t);
    const times = offsets.map(offset => local - offset).sort((a,b) => a - b);
    return times.find(t => wall(t) === local) ?? times[1];
  }
  const localTime = (time, zone) => new Date(wallClock(zone)(time) * 1000).toISOString().slice(0,16);
  const parseLocal = (value, zone) => wallToUnix(Date.parse(value + "Z") / 1000, wallClock(zone));

  function goldPassSeason(time) {
    // Clash seasons roll over at 08:00 UTC on the first of the month.
    const date = new Date((time - 8 * 3600) * 1000);
    date.setUTCDate(1);
    return date.setUTCHours(8, 0, 0, 0) / 1000;
  }
  function goldPassDiscount(entries) {
    const rules = entries.map(entry => {
      if (entry.repeat === "once") return { ...entry, season: goldPassSeason(entry.start) };
      const wall = wallClock(entry.zone), anchor = new Date(wall(entry.start) * 1000);
      return { ...entry, wall, anchor };
    });
    const unlocksBySeason = new Map();
    return time => {
      const season = goldPassSeason(time);
      if (!unlocksBySeason.has(season)) {
        const monthStart = new Date(season * 1000);
        const year = monthStart.getUTCFullYear(), month = monthStart.getUTCMonth();
        const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
        const unlocks = rules.flatMap(rule => {
          if (rule.repeat === "once") return rule.season === season ? [rule] : [];
          const date = new Date(rule.anchor);
          date.setUTCFullYear(year, month, Math.min(lastDay, date.getUTCDate()));
          const wallTime = date.getTime() / 1000;
          const unlock = wallTime === rule.anchor.getTime() / 1000
            ? rule.start : wallToUnix(wallTime, rule.wall);
          return unlock < rule.start ? [] : [{ pct: rule.pct, start: Math.max(season, unlock) }];
        });
        unlocksBySeason.set(season, unlocks);
      }
      return unlocksBySeason.get(season).reduce((pct, unlock) =>
        time >= unlock.start ? Math.max(pct, unlock.pct) : pct, 0);
    };
  }

  function boostWindows(rows, goals, builder, now, boosts, stamp, towerReady) {
    const keys = builder ? ["tower", "towerPotion"] : ["builder", "research", "pet"];
    const tower = rows.find(r => r.id === 1000039)?.level || 0;
    // Unboosted work done serially bounds every possible scheduled finish.
    const last = Math.max(now + 3 * day, ...rows.map(r => r.end || 0))
      + goals.reduce((sum,g) => sum + (g.status === "Planned" ? g.cost?.seconds || 0 : 0), 0);
    const uses = new Map(), windows = {};
    const batches = boosts.flatMap((boost, index) => {
      if (!keys.includes(boost.type) || (boost.type === "tower" && !tower)) return [];
      const type = M.boostTypes[boost.type];
      return [{ ...boost, index, duration: (type.seconds || (12 + 2 * tower) * 60) * boost.count }];
    });
    const floor = Math.max(stamp, now - 365 * day) - batches.reduce((total, b) => total + b.duration, 0);
    const doses = [];
    for (const b of batches) {
      const add = (start) => { if (start >= floor && start < last) doses.push({ ...b, start }); };
      if (b.repeat === "once") add(b.start);
      else if (b.repeat === "23h") {
        let first = b.start + Math.max(0, Math.ceil((floor - b.start) / rolling)) * rolling;
        if (b.type === "tower" && towerReady > stamp) {
          for (; first < stamp; first += rolling) add(first);
          first = Math.max(first, towerReady);
        }
        for (let time = first; time < last; time += rolling) add(time);
      } else {
        const wall = wallClock(b.zone), origin = wall(b.start);
        const first = origin + Math.max(0, Math.floor((wall(floor) - origin) / day)) * day;
        for (let local = first; local < last + day; local += day)
          add(local === origin ? b.start : wallToUnix(local, wall));
      }
    }
    for (const dose of doses.sort((a,b) => a.start - b.start)) {
      const { type, start, duration, index } = dose;
      if (type === "tower" && start >= stamp) {
        if (start < towerReady) continue;
        towerReady = start + duration + 22 * 3600;
      }
      if (start >= now && !uses.has(index)) uses.set(index, start);
      const key = builder ? "tower" : type;
      const spans = windows[key] ||= [];
      const span = spans.at(-1);
      if (span && start <= span.end) span.end += duration;
      else spans.push({ start, end: start + duration, rate: M.boostTypes[type].rate });
    }
    return { uses, spans: (r) => windows[builder ? "tower" :
      ({ "Builder": "builder", "Laboratory": "research", "Pet House": "pet" })[track(r)]] || [] };
  }
  function firstSpan(spans, time) {
    let lo = 0, hi = spans.length;
    while (lo < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (spans[mid].end <= time) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }
  function finish(start, work, spans) {
    let time = start;
    for (let i = firstSpan(spans, start); i < spans.length; i++) {
      const span = spans[i];
      if (time + work <= span.start) break;
      const idle = Math.max(0, span.start - time);
      work -= idle;
      time += idle;
      const capacity = (span.end - time) * span.rate;
      if (work <= capacity) return time + Math.ceil(work / span.rate);
      work -= capacity;
      time = span.end;
    }
    return time + work;
  }
  function workBetween(start, end, spans) {
    let work = end - start;
    for (let i = firstSpan(spans, start); i < spans.length && spans[i].start < end; i++) {
      const span = spans[i];
      work += (Math.min(span.end, end) - Math.max(span.start, start)) * (span.rate - 1);
    }
    return work;
  }

  function schedule(rows, goals, builder, now, {
    boosts = [], stamp = now, towerReady = 0, costAt = g => g.cost, purchases = [], needs = () => [], hallNeeds,
  } = {}) {
    const { uses, spans } = boostWindows(rows, goals, builder, now, boosts, stamp, towerReady);
    rows = rows.map(r => r.end ? {
      ...r, end: finish(r.startedAt || stamp, r.end - (r.startedAt || stamp), spans(r)), workEnd: r.end,
    } : r);
    const timers = rows.filter(r => r.end);
    // Which copy a running upgrade makes, counted like the plan's quantities: after the ones
    // that have the level, soonest first.
    for (const r of timers) r.copy = M.progress(rows, { ...r, target: r.level + 1 }, goals).have + 1 +
      timers.filter(x => x.id === r.id && x.level === r.level).sort((a,b) => a.end - b.end).indexOf(r);
    const options = project([...rows, ...purchases], goals);
    const busy = rows.filter((r) => r.end > now).sort((a,b) => a.end - b.end);
    const seated = seats(timers, builder);
    const count = Math.max(builders(rows, builder), ...[...seated].filter(([r]) => r.end > now).map(([, n]) => n));
    const workers = Array.from({length: count}, (_, i) => ({ name: "Builder " + (i + 1), jobs: [] }));
    const lanes = [...workers];
    function slots(r) {
      const name = track(r);
      if (name === "Builder") return workers;
      let lane = lanes.find((l) => l.name === name);
      if (!lane) lanes.push(lane = { name, jobs: [] });
      return [lane];
    }
    for (const r of timers) {
      const lane = track(r) === "Builder" ? workers[seated.get(r) - 1] : slots(r)[0];
      r.worker = lane?.name;
      if (lane && r.end <= now) lane.last = r;
    }
    for (const r of busy) {
      const lane = track(r) === "Builder" ? workers[seated.get(r) - 1] : slots(r)[0];
      if (!lane || lane.jobs.length) continue;
      const job = { id: r.id, builder: r.builder, r, geared: r.geared, start: now, end: r.end, target: r.level + 1, quantity: r.copy, live: true };
      Object.assign(job, { lead: job, steps: [job], ...(track(r) === "Builder" && { lane: seated.get(r) }) });
      lane.jobs.push(job);
    }
    // The rest of a group whose lower level is running stays right behind it, and still comes
    // first when that is done.
    const tied = goals.filter(g => {
      const job = g.behind && lanes.flatMap(l => l.jobs).find(j => j.r === g.behind);
      if (!job) return false;
      g.after = job;
      for (const step of g.steps) step.lead = job;
      job.steps.push(...g.steps);
      return true;
    });
    // When a building reaches a level: 0 if it has, null if nothing planned gets it there.
    // Return the prerequisite itself while its place in the queue is still undecided.
    function arrival({ id, level }) {
      const own = rows.filter(r => r.id === id), goal = goals.find(g => g.id === id && g.target === level && g.status === "Planned");
      if (own.some(r => r.level >= level)) return 0;
      const live = own.filter(r => r.end && r.level + 1 >= level).map(r => r.end);
      if (live.length) return Math.min(...live);
      if (goal && !goal.blocked) return goal.end ?? goal;
      // An incomplete export can omit a building. One the village hasn't even
      // unlocked yet, such as the Pet House at TH13, definitely needs placing.
      return own.length || goal || purchases.some(r => r.id === id && r.purchase && r.hall) ? null : 0;
    }
    // When the buildings an upgrade needs are there, and the ones nothing planned gets there.
    // Null without its hall.
    function waits(g) {
      const hall = M.hallId(builder), missing = [];
      let ready = now;
      for (const need of [...(g.hall ? [{ id: hall, level: g.hall }] : []), ...needs(g)]) {
        const at = arrival(need);
        if (typeof at === "object" && at !== null) return { ready: Infinity, pending: at };
        if (at === null && need.id === hall) return null;
        if (at === null) missing.push(need);
        else ready = Math.max(ready, at);
      }
      return { ready, missing };
    }
    // Copies of the same item at the same level are interchangeable. Upgrades that could
    // swap the copy they use are listed together.
    const kind = g => [g.id, g.target, !!g.geared, g.hall || 0].join();
    const twins = new Map();
    for (const g of goals) if (g.status === "Planned" && !g.blocked)
      (twins.get(kind(g)) || twins.set(kind(g), []).get(kind(g))).push(g);
    const copyReady = g => Math.max(g.ready || 0, g.after?.end || 0);
    // The earliest place for upgrades that run back to back, on a copy that comes from `after`.
    // The run ends early at a level that would have to wait for something.
    function fit(run, ready, after) {
      const [{ g }] = run;
      if (!g.cost.seconds) return { start: ready, end: ready, parts: [{ g, start: ready, end: ready, cost: costAt(g, ready) }], lane: { name: "Instant" } };
      const held = after?.live && g.lead === after && lanes.find(l => l.jobs.includes(after));
      const choices = held ? [held] : track(g.r) === "Builder" && workers[g.lane - 1] ? [workers[g.lane - 1]] : slots(g.r);
      const windows = spans(g.r);
      const quote = start => {
        const parts = [];
        let end = start;
        for (const step of run) {
          if (parts.length && step.ready > end) break;
          const cost = costAt(step.g, end), begin = end;
          end = finish(begin, cost.seconds, windows);
          parts.push({ g: step.g, start: begin, end, cost });
        }
        return { parts, end };
      };
      // The next level of an upgrade stays with the builder doing the previous one
      // when that builder can start it just as early.
      const home = choices.find((l) => (l.last?.id === g.id && l.last.level + 2 === g.target) || l.jobs.some((j) => j === after ||
        (j.live && j.r.id === g.id && j.target === g.target - 1)));
      let best;
      for (const lane of choices) {
        let start = ready;
        let estimate = quote(start);
        for (const job of lane.jobs) {
          if (estimate.end <= job.start) break;
          if (job.end <= start) continue;
          start = job.end;
          estimate = quote(start);
        }
        if (!best || start < best.start || (start === best.start && lane === home)) best = { lane, start, ...estimate };
      }
      return best;
    }
    // Reserve priority jobs first. Shorter work may still fit before a
    // reserved job waiting for its prerequisite on another builder.
    function place(g) {
      if (g.status !== "Planned" || g.blocked || g.end) return;
      // Keep the previous levels of this copy together in priority order, but
      // let the whole chain wait if it needs a building later in the plan.
      if (g.after) {
        const pending = place(g.after);
        if (pending || g.end) return pending;
      }
      const own = g.after?.blocked ? null : waits(g);
      if (own?.pending) return own.pending;
      if (!own) {
        g.blocked = g.after?.blocked ? "Previous level missing" : "Needs a higher hall in the plan first";
        return;
      }
      const { ready } = own, run = [{ g, ...own }];
      // The rest of its group comes along while nothing holds it up.
      for (const step of g.cost.seconds ? g.lead.steps.slice(g.lead.steps.indexOf(g) + 1) : []) {
        const rest = step.cost.seconds ? waits(step) : null;
        if (!rest) break;
        run.push({ g: step, ...rest });
      }
      let best = fit(run, Math.max(ready, copyReady(g)), g.after), from = g;
      if (!best) {
        g.blocked = "No builder available";
        return;
      }
      // Use the copy that lets this start soonest. When several do, take the one ready
      // last and leave the others for upgrades that could use them earlier.
      for (const x of g.lead === g ? twins.get(kind(g)) : []) {
        if (x === g || x.lead !== x || x.end || x.blocked || (x.after && !x.after.end)) continue;
        const at = copyReady(x);
        if (at === copyReady(from)) continue;
        const spot = fit(run, Math.max(ready, at), x.after);
        if (spot.start < best.start || (spot.start === best.start && at > copyReady(from))) [best, from] = [spot, x];
      }
      if (from !== g) [g.after, g.ready, from.after, from.ready] = [from.after, from.ready, g.after, g.ready];
      best.parts.forEach((part, n) => {
        Object.assign(part.g, { start: part.start, end: part.end, cost: part.cost, worker: best.lane.name, waits: run[n].ready });
        if (run[n].missing.length) part.g.missing = run[n].missing;
        best.lane.jobs?.push(part.g);
      });
      if (!best.lane.jobs) return;
      best.lane.jobs.sort((a,b) => a.start - b.start);
    }
    // Always take the first ready entry in plan order. Recursively placing a later
    // prerequisite here let an unlock on another builder jump the hall ahead of
    // work explicitly queued before it. Retry as soon as the prerequisite settles,
    // including when a whole group was scheduled together or a level was blocked.
    const queue = new Set([...tied, ...goals.filter(g => g.behind), ...goals]);
    const waiting = new Map();
    while (queue.size) {
      const size = queue.size;
      for (const g of queue) {
        const prior = waiting.get(g);
        if (prior && !prior.end && !prior.blocked) continue;
        const pending = place(g);
        if (pending) {
          waiting.set(g, pending);
          continue;
        }
        queue.delete(g);
        waiting.delete(g);
        if (waiting.size) break;
      }
      if (queue.size === size) {
        for (const g of queue) g.blocked = "Circular upgrade requirements";
        break;
      }
    }
    checkMerges(rows, goals);
    if (hallNeeds) checkHalls(rows, goals, builder, hallNeeds);
    const end = Math.max(now, ...lanes.map((l) => l.jobs.at(-1)?.end || 0));
    return { count, lanes, options, now, end, timers, uses, spans };
  }
  // One bar per group on the timeline, as long as its levels run back to back.
  function bars(jobs) {
    const list = [];
    for (const g of jobs) {
      const steps = list.at(-1), last = steps?.at(-1);
      if (last && !g.live && g.after === last && g.lead === last.lead && g.start === last.end) steps.push(g);
      else list.push([g]);
    }
    return list;
  }
  // Whether the first upgrade of `next` could be linked to the last one of `steps`, the bar
  // right before it: the next level of the same kind of item, held up by nothing else.
  function linkable(steps, next) {
    const last = steps.at(-1), [g] = next;
    return !g.live && alike(last, g) && g.target === last.target + 1 && !!last.geared === !!g.geared &&
      last.lead.steps.at(-1) === last && g.lead === g && g.waits <= last.end;
  }
  return { schedule, chain, track, project, group, split, link, bars, linkable, move, claim, seats, equipment, moveCard, conflicts, localTime, parseLocal,
    wallClock, wallToUnix, workBetween, goldPassSeason, goldPassDiscount };
})();
