import test from "node:test";
import assert from "node:assert/strict";
import "../../clash/village-model.js";
import "../../clash/schedule.js";
import catalog from "../../clash/data/planner.json" with { type: "json" };

const M = VillageModel, B = BuilderSchedule;
const seconds = value => Date.parse(value) / 1000;
const inventory = (v, builder) => M.inventory(v, catalog).filter((r) => r.builder === builder);
const jobs = (rows, plan) => plan.map((g, i) => ({
  ...g, i, ...M.progress(rows, g), r: rows.find((r) => r.id === g.id),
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
