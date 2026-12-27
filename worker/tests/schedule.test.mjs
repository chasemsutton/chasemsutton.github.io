import test from "node:test";
import assert from "node:assert/strict";
import "../../clash/village-model.js";
import "../../clash/schedule.js";
import catalog from "../../clash/data/planner.json" with { type: "json" };

const M = VillageModel, B = BuilderSchedule;
const seconds = value => Date.parse(value) / 1000;
const inventory = (v, builder) => M.inventory(v, catalog).filter((r) => r.builder === builder);
const jobs = (rows, plan) => plan.map((g, i) => ({
  ...g, i, ...M.progress(rows, g, plan), r: rows.find((r) => r.id === g.id),
  cost: catalog[g.id].levels[g.target],
}));

test("stacked potions accelerate running jobs and carry over to their next levels", () => {
  const stamp = 1760000000, hour = 3600;
  const rows = [
    { id: 1, category: "elixir", level: 1, count: 1, cap: 3, end: stamp + 24 * hour },
    { id: 2, category: "pets", level: 1, count: 1, cap: 3, end: stamp + 24 * hour },
  ];
  const next = { id: 1, target: 3, status: "Planned", r: rows[0], cost: { seconds: 48 * hour } };
  const boosts = M.checkBoosts([
    { type: "research", start: stamp, count: 2, repeat: "once" },
    { type: "research", start: stamp + hour / 2, count: 1, repeat: "once" },
    { type: "builder", start: stamp, count: 1, repeat: "once" },
  ]);
  const board = B.schedule(rows, [next], false, stamp + hour / 2, { boosts, stamp });
  assert.deepEqual(board.timers.map(r => r.end), [stamp + hour, stamp + 24 * hour]);
  assert.equal(next.start, stamp + hour);
  assert.equal(next.end, stamp + 3 * hour);
  const reimported = [{ ...rows[0], end: stamp + 49 * hour }];
  const after = B.schedule(reimported, [], false, stamp + hour,
    { boosts, stamp: stamp + hour });
  assert.equal(after.timers[0].end, stamp + 3 * hour);
});

test("daily boosts preserve local time across DST and tower potions share the tower window", () => {
  const zone = "America/Los_Angeles", hour = 3600;
  const date = s => Date.parse(s) / 1000;
  const start = date("2026-03-07T07:00:00-08:00");
  const tomorrow = date("2026-03-08T07:00:00-07:00");
  const rows = [{ id: 1000039, level: 10, count: 1 },
    { id: 9, category: "bbtroops", level: 1, count: 1, end: start + 48 * hour }];
  const potion = { type: "towerPotion", start: tomorrow, count: 1, repeat: "once" };
  const tower = { type: "tower", start, count: 1 };
  const board = B.schedule(rows, [], true, start + hour, {
    boosts: [potion, { ...tower, repeat: "daily", zone }], stamp: start,
  });
  assert.equal(board.uses.get(1), tomorrow);
  assert.deepEqual(board.spans(rows[1]).slice(0,2), [
    { start, end: start + 32 * 60, rate: 10 },
    { start: tomorrow, end: tomorrow + 62 * 60, rate: 10 },
  ]);
  assert.equal(board.timers[0].end, start + 48 * hour - 9 * 94 * 60);
  const rolling = B.schedule(rows, [], true, start, {
    boosts: [{ ...tower, repeat: "23h" }], stamp: start, towerReady: start + hour,
  });
  assert.equal(rolling.uses.get(0), start + hour);
  assert.equal(rolling.spans(rows[1])[1].start, start + 24 * hour);
});

test("Gold Pass unlocks use the season boundary, calendar day and local time", () => {
  const zone = "America/Los_Angeles";
  const monthly = (pct, day) => ({
    pct, start: seconds(`2026-01-${day}T07:00:00-08:00`), repeat: "monthly", zone,
  });
  const once = { pct: 20, start: seconds("2026-02-06T09:30:00-08:00"), repeat: "once", zone };
  const at = B.goldPassDiscount(M.checkGoldPass([
    monthly(10, "03"), monthly(15, "05"), monthly(20, "08"), once,
  ]));
  for (const [time, pct] of [
    ["2026-01-03T06:59:59-08:00", 0],
    ["2026-01-03T07:00:00-08:00", 10],
    ["2026-01-05T07:00:00-08:00", 15],
    ["2026-02-01T07:59:59Z", 20],
    ["2026-02-01T08:00:00Z", 0],
    ["2026-02-06T09:30:00-08:00", 20],
    ["2026-03-06T09:30:00-08:00", 15],
    ["2026-03-08T06:59:59-07:00", 15],
    ["2026-03-08T07:00:00-07:00", 20],
  ]) assert.equal(at(seconds(time)), pct, time);

  const late = B.goldPassDiscount([monthly(15, "31")]);
  assert.equal(late(seconds("2026-02-28T06:59:59-08:00")), 0);
  assert.equal(late(seconds("2026-02-28T07:00:00-08:00")), 15);
});

test("each queued level uses its start tier and imported timers retain their remaining work", () => {
  const now = seconds("2026-12-31T07:00:00Z"), hour = 3600;
  const at = B.goldPassDiscount([
    { pct: 20, start: seconds("2026-12-08T15:00:00Z"), repeat: "once" },
    { pct: 10, start: seconds("2027-01-03T15:00:00Z"), repeat: "monthly", zone: "America/Los_Angeles" },
  ]);
  const building = { id: 1, level: 1, count: 1, cap: 4 };
  const lab = { id: 2, category: "elixir", level: 1, count: 1, cap: 2, end: now + 30 * hour };
  const goals = [2, 3, 4].map(target => ({
    id: 1, target, status: "Planned", r: building, cost: { seconds: 48 * hour },
  }));
  const costAt = (_, start) => ({
    seconds: 48 * hour * (1 - at(start) / 100),
    costs: [["Gold", 100 - at(start)]],
  });
  const board = B.schedule([building, lab], goals, false, now, { costAt });
  assert.equal(board.timers[0].end, lab.end);
  assert.equal(goals[0].end, now + 48 * hour * 0.8);
  assert(goals[0].end > seconds("2027-01-01T08:00:00Z"));
  assert.equal(goals[1].start, goals[0].end);
  assert.equal(goals[2].start, goals[1].end);
  assert.deepEqual(goals.map(g => g.cost.costs[0][1]), [80, 100, 90]);
  assert.equal(goals[2].end - goals[2].start, 48 * hour * 0.9);

  const nextStamp = now + 26 * hour;
  const refreshed = B.schedule([lab], [], false, nextStamp, { stamp: nextStamp, costAt });
  assert.equal(refreshed.timers[0].end, lab.end);
});

test("dragging changes priority and assignment while preserving the other base and linked levels", () => {
  const v = M.demo(), rows = inventory(v, false);
  const options = B.project(rows, []);
  const king = B.chain(rows, [], options.find(p => p.r.id === 28000000), 63, 2);
  const cannon = B.chain(rows, [], options.find(p => p.r.id === 1000008 && !p.ready), 16, 3)[0];
  const other = {id:1000041, builder:true, target:7, quantity:1, lane:1};
  const plan = [king[0], other, king[1], cannon];
  B.split(plan, 0);
  B.move(plan, 3, {anchor:0, after:false, lane:2});
  assert.deepEqual(plan, [cannon, other, ...king]);
  assert.equal(cannon.lane, 2);
  B.move(plan, 0, {anchor:3, after:true});
  assert.deepEqual(plan, [king[0], other, king[1], cannon]);
  B.move(plan, 2, {lane:5});
  assert.deepEqual(M.checkPlan(plan), plan);
  assert.equal(plan[2].source, 1);
  const list = jobs(rows, plan.filter(g => !g.builder));
  B.schedule(rows, list, false, v.timestamp);
  assert.equal(list[1].start, list[0].end);
  assert.equal(list[1].worker, "Builder 5");
  assert.equal(list[2].start, list[0].end);
});

test("equipment drag moves all levels without moving timed jobs or reversing prerequisites", () => {
  const plan = [1,1,3,2,1].map((id,i) => ({ id, i, r:{ id, category:id === 3 ? "heroes" : "equip" },
    target:[28,29,1,9,30][i], status:"Planned", cost:{costs:[["Shiny Ore",100]]} }));
  const cards = B.equipment(plan);
  assert.equal(cards.length,3);
  assert.equal(cards[0].costs.get("Shiny Ore"),200);
  assert.equal(B.moveCard(plan,cards,2,0,false),false);
  assert.equal(B.moveCard(plan,cards,0,1,true),true);
  assert.deepEqual(plan.map(g => g.i),[3,0,2,1,4]);
  const merged = B.equipment(plan);
  assert.equal(merged[1].to,30);
  assert.equal(merged[1].costs.get("Shiny Ore"),300);
});

test("only selected heroes or pets with positive overlap conflict", () => {
  const events = [{start:10,end:20,ids:[28000000,73000003]}];
  const count = (id,start,end) => B.conflicts({r:{id},start,end},events).length;
  assert.equal(count(28000000,5,10),0);
  assert.equal(count(28000000,20,30),0);
  assert.equal(count(28000001,11,18),0);
  assert.equal(count(28000000,5,11),1);
  assert.equal(count(73000003,5,30),1);
});

test("Builder Base placement tables don't unlock higher camp levels or affect Home Village", () => {
  const v = M.demo();
  v.buildings2[0].lvl = 10;
  v.buildings2.push({data:1000042,lvl:1,cnt:6}, {data:1000049,lvl:1,cnt:2});
  const rows = inventory(v, true);
  for (const id of [1000042,1000049]) {
    const r = rows.find((r) => r.id === id);
    assert.equal(r.cap, 1);
    assert.equal(M.candidate(rows, [], r), null);
    assert(!B.project(rows, []).some((x) => x.r.id === id));
    assert.deepEqual(M.checkPlan([{id, target:2, quantity:1, builder:true}]), []);
  }
  assert(inventory(v, false).find((r) => r.id === 1000000).next);
});

test("active timers, extra builders, chained levels and priority changes", () => {
  const v = M.demo(), now = v.timestamp;
  v.buildings2.push({data:1000047,lvl:1});
  v.buildings2[1].lvl = 5;
  v.buildings2[1].timer = 3200;
  const rows = inventory(v, true);
  const first = B.schedule(rows, [], true, now);
  assert.equal(first.count, 3);
  const input = first.options.find((p) => p.r.id === 1000041);
  const plan = B.chain(rows, [], input, 8, 1);
  B.split(plan, 0);
  plan[1].lane = 2;
  assert.deepEqual(M.checkPlan(plan), plan);
  assert.throws(() => M.checkPlan([{...plan[0],lane:4}]));
  const list = jobs(rows, plan.reverse());
  const chart = B.schedule(rows, list, true, now);
  assert.equal(list[1].start, now + 3200);
  assert.equal(list[0].start, list[1].end);
  assert.equal(list[0].worker, "Builder 2");
  assert.equal(chart.end, list[0].end);
  assert.equal(chart.options.filter((p) => p.r.id === 1000041).length, 1);
});

test("auto uses idle builders, lab and pets run independently, walls take no time", () => {
  const v = M.demo(), now = v.timestamp;
  v.buildings.push({data:1000064,lvl:1});
  v.buildings.push({data:1000010,lvl:10});
  v.pets = [{data:73000003,lvl:1,timer:100}];
  const rows = inventory(v, false);
  const first = B.schedule(rows, [], false, now);
  assert.equal(first.count, 6);
  assert(first.lanes.find((l) => l.name === "Pet House"));
  const plan = [1000008,1000008,4000001,1000010].flatMap((id, i) => {
    const p = first.options.find((x) => x.r.id === id);
    return [{id,builder:false,quantity:id === 1000008 ? i+2 : 1,target:p.level+1}];
  });
  const list = jobs(rows, plan);
  B.schedule(rows, list, false, now);
  assert.deepEqual(list.map((x) => x.worker), ["Builder 3","Builder 4","Laboratory","Instant"]);
  assert.equal(list[2].start, now+92000);
  assert.equal(list[3].start, list[3].end);
});

test("shop purchases respect hall caps, built and merging copies, and chained placement", () => {
  const v = M.demo(), now = v.timestamp;
  v.buildings = [{ data: 1000001, lvl: 17 }, { data: 1000008, lvl: 21, cnt: 2 },
    { data: 1000008, lvl: 21, gear_up: 1 }, { data: 1000085, lvl: 1, cnt: 2 },
    { data: 1000084, lvl: 1, cnt: 2 }, { data: 1000009, lvl: 21, cnt: 4 }];
  v.traps = [{ data: 12000002, lvl: 7, cnt: 7 }];
  const rows = inventory(v, false), purchases = M.purchases(rows, catalog, false);
  const newCopy = id => purchases.find(r => r.id === id);
  assert.equal(newCopy(1000089).count, 2);
  assert.equal(newCopy(1000009).count, 1);
  assert.equal(newCopy(1000008), undefined);
  assert.equal(newCopy(1000102), undefined);
  const plan = B.chain(rows, [], { r: newCopy(12000002), level: 0 }, 2);
  assert.deepEqual(M.checkPlan(plan), plan);
  const list = jobs([...rows, ...purchases], plan);
  const board = B.schedule(rows, list, false, now, { purchases });
  assert.equal(list[0].start, list[0].end);
  assert.equal(list[1].after, list[0]);
  assert.equal(list[1].start, now);
  assert(!board.options.some(p => p.r.id === 12000002 && p.level === 0));
  v.buildings.push({ data: 1000089, lvl: 0, timer: 60 });
  const updated = M.purchases(inventory(v, false), catalog, false);
  assert.equal(updated.find(r => r.id === 1000089).count, 1);
});

test("spent copies stay complete through Start, exports and later goals on remaining copies", () => {
  const v = M.demo(), id = 1000008, merge = 1000085, now = v.timestamp;
  v.buildings = [{ data: 1000001, lvl: 17 }, { data: merge, lvl: 1, cnt: 2 },
    { data: id, lvl: 19, cnt: 2 }, { data: id, lvl: 21 }];
  const rows = inventory(v, false);
  const plan = M.checkPlan(B.chain(rows, [], { r: rows.find(r => r.id === id), level: 19 }, 21));
  assert.deepEqual(plan.map(g => [g.quantity, g.mergedBefore]), [[2, 4], [2, 4]]);
  assert.deepEqual(jobs(rows, plan).map(g => g.status), ["Planned", "Planned"]);
  v.buildings[2].cnt = 1;
  v.buildings[3].cnt = 2;
  const started = M.begin(inventory(v, false), [{ id: merge, target: 1, builder: false, start: now, seconds: 600 }], catalog, now);
  for (const lvl of [0, 1]) {
    v.buildings[3] = { data: merge, lvl, ...(!lvl && { timer: 600 }) };
    for (const current of [started, inventory(v, false)]) {
      assert.deepEqual(jobs(current, plan).map(g => g.status), ["Complete", "Complete"]);
      const r = current.find(r => r.id === id);
      const next = B.chain(current, plan, { r, level: 19 }, 21);
      assert.deepEqual(next.map(g => g.quantity), [3, 3]);
      assert.equal(M.candidate(current, plan, r).quantity, 3);
      const list = jobs(current, [...plan, ...next]);
      B.schedule(current, list, false, now);
      assert(list[2].start && list[3].after === list[2]);
      assert.equal(M.progress(current, { ...plan[0], target: 22 }).have, 0);
    }
  }
});

test("legacy placements still need a real shop copy after earlier merges", () => {
  const v = M.demo(), id = 1000011;
  v.buildings = [{ data: 1000001, lvl: 18 }, { data: id, lvl: 17, cnt: 3 }, { data: 1000102, lvl: 1 }];
  const rows = inventory(v, false), purchases = M.purchases(rows, catalog, false);
  const plan = [1, 2].map(target => ({ id, target, quantity: 4, builder: false }));
  const list = jobs([...rows, ...purchases], plan);
  B.schedule(rows, list, false, v.timestamp, { purchases });
  assert.deepEqual(list.map(g => g.status), ["Planned", "Planned"]);
  assert(list[0].start && list[1].after === list[0]);
});

test("merges check projected finish times, reserve ingredients, and honor gear-up state", () => {
  const v = M.demo(), now = v.timestamp;
  v.buildings = [{ data: 1000001, lvl: 17 }, { data: 1000008, lvl: 20, cnt: 2 },
    { data: 1000008, lvl: 21, gear_up: 1 }, { data: 1000009, lvl: 21, cnt: 2 }];
  const rows = inventory(v, false), purchases = M.purchases(rows, catalog, false);
  const goal = (id, target, quantity, lane) => ({ id, target, quantity, builder: false, lane });
  const plan = [goal(1000008, 21, 2, 1), goal(1000008, 21, 3, 1), goal(1000085, 1, 1, 2),
    goal(1000085, 1, 2, 1), goal(1000085, 1, 3, 1), goal(1000079, 1, 1, 3),
    goal(1000085, 2, 1, 2)];
  plan.at(-1).source = 1;
  const forecast = () => {
    const list = jobs([...rows, ...purchases], plan);
    B.schedule(rows, list, false, now, { purchases });
    return list;
  };
  const early = forecast();
  assert.equal(early[2].mergeWarnings[0].available, 0);
  assert.equal(early[3].start, early[1].end);
  assert.equal(early[3].mergeWarnings.length, 0);
  assert.equal(early[4].mergeWarnings[0].available, 0);
  assert.deepEqual(early[5].mergeWarnings.map(r => r.id), [1000009]);
  assert.equal(early[6].mergeWarnings, early[2].mergeWarnings);
  plan[2].lane = 1;
  const later = forecast();
  assert.equal(later[2].mergeWarnings.length, 0);
  assert.equal(later[3].mergeWarnings[0].available, 0);
  assert.equal(later[6].mergeWarnings, undefined);
});

test("a hall upgrade warns about unplaced buildings, merges and required levels until they start first", () => {
  const v = M.demo(), now = v.timestamp;
  v.buildings = [{ data: 1000001, lvl: 17 }, { data: 1000015, lvl: 1, cnt: 5 }, { data: 1000071, lvl: 9 },
    { data: 1000008, lvl: 21, cnt: 2 }, { data: 1000008, lvl: 21, gear_up: 1 }, { data: 1000085, lvl: 1, cnt: 2 },
    { data: 1000009, lvl: 21, cnt: 3 }, { data: 1000009, lvl: 21, gear_up: 1 }, { data: 1000084, lvl: 1, cnt: 2 }];
  const rows = inventory(v, false), named = needs => Object.fromEntries(needs.build.map(n => [catalog[n.id].name, n.count]));
  const needs = named(M.hallNeeds(rows, catalog, false, 17));
  assert.equal(needs["Firespitter"], 2);
  for (const name of ["Archer Tower", "Multi-Archer Tower", "Ricochet Cannon", "Multi-Gear Tower", "Giga Bomb"]) assert.equal(needs[name], 1, name);
  for (const name of ["Cannon", "Clan Castle", "Eagle Artillery", "Revenge Tower"]) assert.equal(needs[name], undefined, name);
  assert.deepEqual(M.hallNeeds(rows, catalog, false, 17).raise, [{ id: 1000071, level: 9 }]);
  // Walls and free buildings count too, using what the export lists.
  assert.deepEqual([needs["Wall"], needs["Helper Hut"], needs["Crafting Station"]], [325, 1, 1]);
  v.buildings.push({ data: 1000010, lvl: 17, cnt: 300 }, { data: 1000093, lvl: 1 }, { data: 1000097, types: [] });
  const placed = named(M.hallNeeds(inventory(v, false), catalog, false, 17, v));
  assert.deepEqual([placed["Wall"], placed["Helper Hut"], placed["Crafting Station"]], [25, undefined, undefined]);
  assert.equal(named(M.hallNeeds(rows, catalog, false, 18))["Wall"], undefined);
  const base = M.demo();
  base.buildings2 = [{ data: 1000034, lvl: 9 }, { data: 1000033, lvl: 5, cnt: 170 }, { data: 1000042, lvl: 1, cnt: 6 }, { data: 1000039, lvl: 5 }];
  const baseNeeds = named(M.hallNeeds(inventory(base, true), catalog, true, 9, base));
  assert.deepEqual([baseNeeds["Walls/Builder Base"], baseNeeds["Army Camp/Builder Base"], baseNeeds["Reinforcement Camp"], baseNeeds["Clock Tower"]], [10, undefined, 2, undefined]);
  const at = hall => M.hallNeeds([{ id: 1000001, level: hall, count: 1, builder: false }], catalog, false, hall).raise;
  assert.deepEqual(at(9), [{ id: 1000071, level: 3 }]);
  assert.deepEqual(at(16), [{ id: 1000071, level: 9 }, { id: 1000031, level: 7 }]);

  const goal = (id, target, lane) => ({ id, target, quantity: 1, builder: false, ...(lane && { lane }) });
  const hallNeeds = () => ({ build: [{ id: 1000089, count: 1 }], raise: [{ id: 1000071, level: 10 }] });
  const run = plan => {
    const list = jobs(rows, plan).map(g => ({ ...g, r: g.r || { id: g.id, category: "defenses" } }));
    B.schedule(rows, list, false, now, { purchases: M.purchases(rows, catalog, false), hallNeeds });
    return list.find(g => g.id === 1000001);
  };
  assert.deepEqual(run([goal(1000001, 18)]).hallWarnings.map(n => n.id), [1000089, 1000071]);
  // Placing counts once it starts; a level counts once it finishes.
  assert.deepEqual(run([goal(1000089, 1), goal(1000071, 10), goal(1000001, 18)]).hallWarnings.map(n => n.id), [1000071]);
  assert.equal(run([goal(1000089, 1), goal(1000071, 10, 2), goal(1000001, 18, 2)]).hallWarnings, undefined);
});

test("an earlier TH18 unlock on another builder cannot pull the hall ahead of the second Firespitter", () => {
  const now = 1760000000, v = { timestamp: now, buildings: [
    { data: 1000001, lvl: 17 }, { data: 1000015, lvl: 1, cnt: 2 }, { data: 1000007, lvl: 15 },
    { data: 1000106, lvl: 10 }, { data: 1000089, lvl: 0, timer: 3600 },
  ] };
  const rows = inventory(v, false);
  const goal = (id, target, lane, quantity = 1) => ({ id, target, lane, quantity, builder: false });
  const squad = goal(1000106, 11, 2), fire = goal(1000089, 1, 1, 2);
  const hall = goal(1000001, 18, 1), lab = goal(1000007, 16, 1);
  const plan = [squad, hall, fire, lab];
  const run = () => {
    const purchases = M.purchases(rows, catalog, false, 18);
    for (const r of rows) r.later = M.item(catalog, r.id, false, 0, 18).cap;
    const list = jobs(rows, plan);
    B.schedule(rows, list, false, now, { purchases, needs: g => M.needs(catalog, g),
      hallNeeds: () => ({ build: [{ id: fire.id, count: 1 }], raise: [] }) });
    return list;
  };
  assert.equal(run()[1].hallWarnings[0].id, fire.id);
  B.move(plan, 1, { anchor: 2, after: true, lane: 1 });
  const [unlock, second, th, laboratory] = run();
  assert.equal(second.start, now + 3600);
  assert.equal(th.start, second.end);
  assert.equal(th.hallWarnings, undefined);
  assert.equal(unlock.start, th.end);
  assert.equal(laboratory.start, th.end);
});

test("upgrades a planned hall unlocks wait for it and for the buildings it leads to", () => {
  const v = M.demo(), now = v.timestamp;
  v.buildings = [{ data: 1000001, lvl: 17 }, { data: 1000015, lvl: 1, cnt: 5 }, { data: 1000007, lvl: 15 },
    { data: 1000011, lvl: 16, cnt: 5 }, { data: 1000068, lvl: 11 }];
  v.units = [{ data: 4000000, lvl: 12 }];
  const goal = (id, target, quantity = 1) => ({ id, target, quantity, builder: false });
  const run = (plan, raw = v, time = now) => {
    const rows = inventory(raw, false), last = M.reach(rows, plan, false);
    const purchases = [...M.purchases(rows, catalog, false, last), ...M.unlocks(rows, catalog, false, last, plan)];
    for (const r of [...rows, ...purchases]) r.later = M.item(catalog, r.id, false, 0, last).cap;
    const list = jobs(rows, plan).map(g => ({ ...g, r: g.r || M.item(catalog, g.id, false, 0, 17) }));
    return { list, purchases, board: B.schedule(rows, list, false, time, { purchases, needs: g => M.needs(catalog, g) }) };
  };
  const lab = catalog[4000000].levels[13].lab, after = [goal(4000000, 13), goal(1000007, lab), goal(1000086, 1), goal(1000011, 1, 6), goal(73000017, 2)];
  assert.equal(lab, 16);
  const { list: [troop, laboratory, tower, copy, raven, hall], purchases } = run([...after, goal(1000001, 18)]);
  assert.equal(hall.start, now);
  assert.equal(laboratory.start, hall.end);
  assert.equal(troop.start, laboratory.end);
  assert.equal(tower.start, hall.end);
  assert.equal(copy.start, hall.end);
  assert.equal(raven.start, hall.end);
  assert.deepEqual(raven.missing, [{ id: 1000068, level: 12 }]);
  assert.equal(purchases.find(r => r.id === 1000086).hall, 18);
  // Without the hall they can't be scheduled, and nothing extra is offered.
  const alone = run(after);
  assert(alone.list.every(g => g.blocked && !g.end));
  assert(!alone.board.options.some(p => p.r.hall || p.level >= p.r.cap));
  // A hall already upgrading unlocks them when its timer ends.
  const running = structuredClone(v);
  running.buildings[0].timer = 5000;
  assert.equal(run([goal(1000086, 1)], running).list[0].start, now + 5000);
  // A missing future building is known to be unbuilt, even without a row in the export.
  const lower = M.demo(), pet = goal(73000000, 2), nextHall = goal(1000001, 14);
  const [dog, house] = run([pet, goal(1000068, 1), nextHall], lower).list;
  assert.equal(dog.start, house.end);
  assert.deepEqual(run([pet, nextHall], lower).list[0].missing, [{ id: 1000068, level: 1 }]);
  // Confirming the finished hall raises every cap on that base.
  const begun = M.begin(M.inventory(running, catalog), [{ id: 1000086, builder: false, target: 1, start: now + 6000, seconds: 60,
    done: { id: 1000001, end: now + 5000 } }], catalog, now);
  assert.equal(begun.find(r => r.id === 1000007).cap, 16);
  assert.equal(begun.find(r => r.id === 1000086).end, now + 6060);
});

test("starting the next upgrade frees the finished one, holds its builder and can be undone", () => {
  const stamp = 1760000000, hour = 3600, now = stamp + 2 * hour;
  const raw = { tag: "#TEST123", timestamp: stamp, buildings: [
    { data: 1000001, lvl: 17 }, { data: 1000015, lvl: 1, cnt: 5 },
    { data: 1000008, lvl: 15, timer: hour }, { data: 1000009, lvl: 15, timer: 5 * hour },
    { data: 1000008, lvl: 14, cnt: 3 },
  ] };
  const rows = inventory(raw, false);
  const plan = [2, 3].map(quantity => ({ id: 1000008, target: 15, quantity, builder: false }));
  plan.push({ id: 1000008, target: 16, quantity: 2, builder: false, source: 3 });
  const before = jobs(rows, plan);
  const board = B.schedule(rows, before, false, now, { stamp });
  // The expired timer keeps Builder 1; the running one stays on Builder 2.
  assert.deepEqual(board.timers.map(r => r.worker), ["Builder 1", "Builder 2"]);
  assert.equal(board.lanes[0].jobs[0].start, now);
  B.claim(plan, 1, rows);
  assert.deepEqual(plan.map(g => [g.quantity, g.source]), [[3, undefined], [2, undefined], [2, 2]]);
  const started = M.checkStarted([{ id: 1000008, builder: false, target: 15, start: now, seconds: 24 * hour, lane: 1,
    done: { id: 1000008, end: stamp + hour } }]);
  const after = M.begin(rows, started, catalog, stamp);
  assert.equal(M.total(after), M.total(rows));
  assert.equal(M.total(after.filter(r => r.id === 1000008 && r.level === 16 && !r.end)), 1);
  assert.equal(M.total(after.filter(r => r.id === 1000008 && r.level === 14 && !r.end)), 2);
  const next = B.schedule(after, jobs(after, plan), false, now, { stamp });
  assert.deepEqual(next.lanes.slice(0, 2).map(l => [l.jobs[0].r.id, l.jobs[0].end]),
    [[1000008, now + 24 * hour], [1000009, stamp + 5 * hour]]);
  // A newer export wins, and a missing copy is ignored.
  assert.deepEqual(M.begin(rows, started, catalog, now + 1), rows);
  assert.deepEqual(M.begin(rows, [{ ...started[0], target: 9, done: undefined }], catalog, stamp), rows);
  assert.throws(() => M.checkStarted([{ ...started[0], lane: 7 }]));
});

test("identical copies go to whichever upgrade can use them soonest", () => {
  const now = 1760000000, hour = 3600, id = 1000008;
  const rows = inventory({ tag: "#TEST123", timestamp: now, buildings: [{ data: 1000001, lvl: 17 },
    { data: 1000015, lvl: 1, cnt: 5 }, { data: id, lvl: 21 }, { data: id, lvl: 19, timer: 6 * hour }, { data: id, lvl: 19 }] }, false);
  const goal = (target, quantity, lane, source) => ({ id, builder: false, target, quantity, lane, ...(source && { source }) });
  // Builder 1 finishes a level 20 soon. Builder 2 makes another, then upgrades that one itself.
  const own = goal(20, 3, 2);
  for (const plan of [[own, goal(21, 2, 1, 3), goal(21, 3, 2)], [own, goal(21, 2, 2), goal(21, 3, 1, 3)], [own, goal(21, 2, 2), goal(21, 3, 1)]]) {
    const goals = jobs(rows, plan);
    B.schedule(rows, goals, false, now);
    const [first, second] = [1, 2].map(lane => goals.find(g => g.target === 21 && g.lane === lane));
    assert.equal(first.start, now + 6 * hour);
    assert.equal(first.after, undefined);
    assert.equal(second.start, goals[0].end);
    assert.equal(second.after, goals[0]);
  }
});

test("levels added together run back to back, move whole and can be taken apart and linked", () => {
  const now = 1760000000, hour = 3600, id = 1000008;
  const rows = inventory({ tag: "#TEST123", timestamp: now, buildings: [{ data: 1000001, lvl: 17 }, { data: 1000015, lvl: 1, cnt: 2 },
    { data: id, lvl: 17, cnt: 2 }, { data: 1000009, lvl: 20 }, { data: 1000009, lvl: 19, timer: 30 * hour }] }, false);
  const option = (plan, id, level) => B.schedule(rows, jobs(rows, plan), false, now).options.find(p => p.r.id === id && p.level === level);
  const draw = plan => {
    const goals = jobs(rows, M.checkPlan(plan)), board = B.schedule(rows, goals, false, now);
    return { goals, bars: board.lanes.map(l => B.bars(l.jobs).map(steps => steps.map(g => g.i ?? "live"))) };
  };
  const plan = [];
  plan.push(...B.chain(rows, plan, option(plan, id, 17), 20));
  plan.push(...B.chain(rows, plan, option(plan, id, 17), 20));
  plan.push(...B.chain(rows, plan, option(plan, 1000009, 20), 21));
  assert.deepEqual(plan.map(g => !!g.joined), [false, true, true, false, true, true, false]);
  assert.deepEqual(B.group(plan, 4), [3, 4, 5]);
  // Each set of levels is one bar on one builder.
  assert.deepEqual(draw(plan).bars, [[["live"], [3, 4, 5]], [[0, 1, 2], [6]]]);
  // Any level moves its whole group, and nothing lands between two of its levels.
  B.move(plan, 4, { anchor: 1, after: false, lane: 1 });
  assert.deepEqual(plan.map(g => [g.quantity, g.lane]), [[2, 1], [2, 1], [2, 1], [1, undefined], [1, undefined], [1, undefined], [1, undefined]]);
  B.move(plan, 6, { anchor: 3, after: true, lane: 2 });
  assert.deepEqual(plan.map(g => g.id === id), [true, true, true, true, true, true, false]);
  assert.deepEqual(draw(plan).bars, [[["live"], [0, 1, 2]], [[3, 4, 5], [6]]]);
  // Apart, each level is its own bar again. In a row they can be linked, but not across items.
  B.split(plan, 4);
  let { goals, bars } = draw(plan);
  assert.deepEqual(bars[1], [[3], [4], [5], [6]]);
  assert(B.linkable([goals[3]], [goals[4]]) && !B.linkable([goals[5]], [goals[6]]) && !B.linkable([goals[3]], [goals[5]]));
  // Linking the next level of another copy swaps the two copies.
  B.split(plan, 0);
  plan[4].lane = 1;
  B.link(plan, 0, 4);
  assert.deepEqual([plan[4].source, plan[1].source, plan[4].joined, plan[1].joined, plan[4].lane], [2, 1, true, undefined, 1]);
  B.link(plan, 0, 1);
  B.link(plan, 3, 4);
  assert.deepEqual([plan[1].source, plan[4].source, plan[3].lane], [2, 1, 1]);
  assert.throws(() => B.link(plan, 3, 6));
  // Without its first level the rest is still one group. A flag without a source is dropped.
  B.link(plan, 1, 2);
  M.remove(plan, 0);
  assert.deepEqual(B.group(plan, 0), [0, 1]);
  assert.equal("joined" in M.checkPlan(plan)[0], false);
  assert.throws(() => B.move(plan, 0, { anchor: 99 }));
});

test("levels linked to a running upgrade stay right behind it", () => {
  const now = 1760000000, hour = 3600, id = 1000008;
  const raw = { tag: "#TEST123", timestamp: now, buildings: [{ data: 1000001, lvl: 17 }, { data: 1000015, lvl: 1, cnt: 3 },
    { data: id, lvl: 17, timer: 20 * hour }, { data: id, lvl: 17, timer: 50 * hour }, { data: id, lvl: 17 }, { data: 1000009, lvl: 19 }] };
  const rows = inventory(raw, false);
  const draw = (plan, list = rows, at = now) => {
    const goals = jobs(list, M.checkPlan(plan)), board = B.schedule(list, goals, false, at, { stamp: now });
    return { goals, board, bars: board.lanes.map(l => B.bars(l.jobs).map(steps => steps.map(g => g.i ?? "live"))) };
  };
  const goal = (target, quantity, more) => ({ id, builder: false, target, quantity, ...more });
  const tower = { id: 1000009, builder: false, target: 20, quantity: 1, lane: 1 };
  const plan = [tower, goal(19, 1, { lane: 2 }), goal(20, 1, { source: 1, joined: true, lane: 2 })];
  let { board } = draw(plan);
  const [, second] = board.lanes, [live, next] = B.bars(second.jobs);
  assert.deepEqual(board.lanes.slice(0, 2).map(l => l.jobs[0].quantity), [1, 2]);
  assert(B.linkable(live, next));
  B.link(plan, live[0], next[0].i);
  // Linked to the later of two running copies, the levels follow that one, on its builder, and
  // come first in the plan.
  assert.deepEqual(plan.map(g => [g.target, g.source, g.joined, g.lane]), [[19, 2, true, 2], [20, 1, true, 2], [20, undefined, undefined, 1]]);
  assert.deepEqual(draw(plan).bars, [[["live"], [2]], [["live", 0, 1]], []]);
  plan.unshift(plan.pop());
  // They stay there ahead of other work, even when that comes first in the plan.
  tower.lane = 2;
  let shown = draw(plan);
  assert.deepEqual(shown.bars, [[["live"]], [["live", 1, 2], [0]], []]);
  assert.equal(shown.goals[1].start, now + 50 * hour);
  assert.equal(shown.goals[0].start, shown.goals[2].end);
  assert.equal(B.linkable(shown.board.lanes[1].jobs.slice(0, 1), shown.board.lanes[1].jobs.slice(1, 3)), false);
  // The earlier copy finishing changes nothing. Once their own is done, they are a normal group.
  assert.deepEqual(draw(plan, rows, now + 30 * hour).bars[1], [["live", 1, 2], [0]]);
  shown = draw(plan, rows, now + 60 * hour);
  assert.deepEqual(shown.bars.flat(), [[1, 2], [0]]);
  assert.equal(shown.goals[1].start, now + 60 * hour);
  // Apart, the next level can use the copy that is ready sooner.
  B.split(plan, 1);
  for (const g of plan) delete g.lane;
  shown = draw(plan);
  assert.equal(shown.goals[1].start, now + 20 * hour);
  assert(shown.bars.flat().every(steps => steps.length === 1));
});

test("starting the first level of a group keeps the rest with it", () => {
  const now = 1760000000, hour = 3600, id = 1000008;
  const rows = inventory({ tag: "#TEST123", timestamp: now - hour, buildings: [{ data: 1000001, lvl: 17 }, { data: 1000015, lvl: 1, cnt: 3 },
    { data: id, lvl: 17, cnt: 3 }] }, false);
  const plan = [];
  for (let n = 0; n < 3; n++) plan.push(...B.chain(rows, plan, B.schedule(rows, jobs(rows, plan), false, now).options.find(p => p.level === 17 && p.r.id === id), 19));
  // The third group's first level starts, so it becomes the first copy.
  B.claim(plan, 4, rows);
  assert.deepEqual([plan[4].quantity, plan[5].source, plan[0].quantity, plan[1].source], [1, 1, 3, 3]);
  const begun = M.begin(rows, M.checkStarted([{ id, builder: false, target: 18, start: now, seconds: 9 * hour, lane: 2 }]), catalog, now - hour);
  const goals = jobs(begun, plan), board = B.schedule(begun, goals, false, now + hour, { stamp: now - hour });
  assert.equal(goals[4].status, "In progress");
  assert.deepEqual(B.bars(board.lanes[1].jobs).map(steps => steps.map(g => g.i ?? "live")), [["live", 5]]);
  assert.equal(goals[5].start, now + 9 * hour);
  assert.deepEqual(board.lanes.flatMap(l => B.bars(l.jobs)).map(steps => steps.length), [2, 2, 2]);
});

test("a group waits for a higher hall only where it has to", () => {
  const now = 1760000000, id = 1000008;
  const rows = inventory({ tag: "#TEST123", timestamp: now, buildings: [{ data: 1000001, lvl: 13 }, { data: 1000015, lvl: 1, cnt: 2 },
    { data: id, lvl: 18 }] }, false);
  const top = rows.find(r => r.id === id).cap;
  const hall = { id: 1000001, builder: false, target: 14, quantity: 1 };
  const list = B.schedule(rows, jobs(rows, [hall]), false, now, { purchases: [] });
  const input = { ...list.options.find(p => p.r.id === id), r: { ...rows.find(r => r.id === id), later: top + 1 } };
  rows.find(r => r.id === id).later = top + 1;
  const plan = [hall, ...B.chain(rows, [hall], input, top + 1)];
  const goals = jobs(rows, plan), board = B.schedule(rows, goals, false, now, { needs: g => M.needs(catalog, g) });
  const last = goals.at(-1);
  assert.equal(last.start, goals[0].end);
  assert.equal(last.waits, goals[0].end);
  assert.equal(goals.at(-2).start < goals[0].end, true);
  const bars = board.lanes.flatMap(l => B.bars(l.jobs)).filter(steps => steps[0].id === id);
  assert.deepEqual(bars.map(steps => steps.length), [plan.length - 2, 1]);
  assert.equal(B.linkable(...bars), false);  // They already are one group.
});

test("running upgrades keep their builder number across imports", () => {
  const stamp = 1760000000, hour = 3600;
  const raw = (timestamp, buildings) => inventory({ tag: "#TEST123", timestamp,
    buildings: [{ data: 1000001, lvl: 17 }, { data: 1000015, lvl: 1, cnt: 5 }, ...buildings] }, false);
  const before = raw(stamp, [{ data: 1000008, lvl: 15, timer: hour }, { data: 1000009, lvl: 15, timer: 9 * hour }]);
  const after = raw(stamp + 2 * hour, [{ data: 1000008, lvl: 16 }, { data: 1000009, lvl: 15, timer: 7 * hour },
    { data: 1000012, lvl: 9, timer: 90 * hour }]);
  const seats = M.checkSeats(M.carrySeats([...B.seats(before, false)], after));
  assert.deepEqual(seats, [{ id: 1000009, builder: false, end: stamp + 9 * hour, lane: 2 }]);
  after.find(r => r.id === 1000009).lane = 2;
  assert.deepEqual([...B.seats(after, false)].map(([r, n]) => [r.id, n]), [[1000009, 2], [1000012, 1]]);
  // Three identical upgrades: the finished one leaves the other two where they were.
  const camps = raw(stamp, [1, 9, 50].map(n => ({ data: 1000000, lvl: 9, timer: n * hour })));
  const left = raw(stamp + 2 * hour, [{ data: 1000000, lvl: 10 }, ...[48, 6].map(n => ({ data: 1000000, lvl: 9, timer: n * hour }))]);
  assert.deepEqual(M.carrySeats([...B.seats(camps, false)], left).map(s => [s.lane, s.end]).sort(),
    [[2, stamp + 8 * hour], [3, stamp + 50 * hour]]);
});
