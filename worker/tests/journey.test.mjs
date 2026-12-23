import test from "node:test";
import assert from "node:assert/strict";
import "../../clash/village-model.js";
import "../../clash/schedule.js";
import "../../clash/journey.js";
import catalog from "../../clash/data/planner.json" with { type: "json" };

const J = VillageJourney, day = 86400, t0 = 1700000000, CANNON = 1000008, KING = 28000000, WALL = 1000010;
const raw = (at, buildings = [], rest = {}) => ({ tag: "#TEST", timestamp: t0 + at * day,
  buildings: [{ data: 1000001, lvl: 17 }, { data: 1000015, lvl: 1, cnt: 5 }, ...buildings], ...rest });
const cannon = (lvl, days, cnt) => ({ data: CANNON, lvl, ...(days && { timer: days * day }), ...(cnt && { cnt }) });
const goal = (id, target, quantity = 1) => ({ id, builder: false, target, quantity });
const record = (exports, plan = [], journey, hints) => J.record(exports, plan, catalog, journey, hints).journey;

test("a timer seen running gives an exact finish; one that was missed keeps its window", () => {
  const { log } = record([raw(0, [cannon(18, 2), cannon(18)]), raw(10, [cannon(19, 0, 2)])]);
  assert.equal(log.length, 2);
  assert.deepEqual([log[0].end, log[0].after], [t0 + 2 * day, undefined]);
  assert.deepEqual([log[1].end, log[1].after], [t0 + 10 * day, t0]);
});

test("a timer still running is not finished, and a boosted one ends by the export", () => {
  const still = record([raw(0, [cannon(18, 9), cannon(18)]), raw(3, [cannon(18, 6), cannon(19)])]);
  assert.deepEqual(still.log.map(e => e.after), [t0]);
  const boosted = record([raw(0, [cannon(18, 9)]), raw(3, [cannon(19)])]);
  assert.deepEqual([boosted.log[0].end, boosted.log[0].after], [t0 + 3 * day, t0]);
});

test("planned copies are marked and the mark outlives the goal", () => {
  const exports = [raw(0, [cannon(18, 0, 3)]), raw(20, [cannon(19, 0, 2), cannon(18)])];
  const first = record(exports, [goal(CANNON, 19, 1)]);
  assert.deepEqual(first.log.map(e => e.planned || 0).sort(), [0, 1]);
  assert.deepEqual(record(exports, [], first).log, first.log);
});

test("rebuilding is stable and keeps entries older than the first export", () => {
  const old = { id: KING, builder: false, target: 50, end: t0 - 5 * day };
  const once = record([raw(0, [cannon(18, 2)]), raw(4, [cannon(19)])], [], { ...J.empty(), log: [old] },
    [{ id: CANNON, builder: false, target: 19, start: t0 - day, end: t0 + 2 * day, lane: 4 }]);
  assert.deepEqual(once.log[0], old);
  assert.equal(once.log[1].lane, 4);
  assert.equal(once.log[1].start, t0 - day);
  assert.deepEqual(record([raw(0, [cannon(18, 2)]), raw(4, [cannon(19)])], [], once), once);
});

test("unlocks and sections missing from an older export are not upgrades; purchases and merges are", () => {
  const { log } = record([raw(0, [cannon(18)]), raw(5, [cannon(18), cannon(1)], {
    heroes: [{ data: KING, lvl: 60 }], traps: [{ data: 12000000, lvl: 5, cnt: 6 }] })]);
  assert.deepEqual(log.map(e => [e.id, e.target]), [[CANNON, 1]]);
  const ricochet = Object.entries(catalog).find(([, u]) => u.name === "Ricochet Cannon"), [need] = ricochet[1].merge;
  const merged = record([raw(0, [cannon(need.level, 0, 4)]), raw(9, [cannon(need.level, 0, 4 - need.count), { data: +ricochet[0], lvl: 1 }])]);
  assert.deepEqual(merged.log.map(e => [e.id, e.target]), [[+ricochet[0], 1]]);
});

test("unplanned wall batches count once and planned walls count each", () => {
  const wall = (lvl, cnt) => ({ data: WALL, lvl, cnt });
  const exports = [raw(0, [wall(16, 100)]), raw(1, [wall(16, 60), wall(17, 40)])];
  const [batch] = record(exports).log;
  assert.equal(batch.n, 40);
  assert.equal(J.weight(batch, "walls"), 1);
  const [mixed] = record(exports, [1, 2, 3].map(n => goal(WALL, 17, n))).log;
  assert.equal(J.weight(mixed, "walls"), 4);
});

test("builder rows never overlap, follow known builders and keep a hero's levels in order", () => {
  const seconds = e => catalog[e.id].levels[e.target].seconds;
  const { log } = record([raw(0, [cannon(18, 3), cannon(18, 0, 4)], { heroes: [{ data: KING, lvl: 60 }] }),
    raw(40, [cannon(20, 0, 5)], { heroes: [{ data: KING, lvl: 66 }] })]);
  log[0].lane = 3;
  const names = [1, 2, 3, 4, 5].map(n => "Builder " + n);
  const lanes = J.tracks(log, [], names, () => "Builder", seconds), jobs = [...lanes.values()].flat();
  assert.equal(jobs.length, log.length);
  assert.ok(lanes.get("Builder 3").some(j => j.e === log[0]));
  for (const row of lanes.values()) row.forEach((j, i) => assert.ok(!i || j.start >= row[i-1].end));
  const king = jobs.filter(j => j.id === KING).sort((a, b) => a.target - b.target);
  king.forEach((j, i) => assert.ok(!i || j.start >= king[i-1].end));
});

test("levels at a date undo later finishes and add planned ones", () => {
  const rows = [{ id: CANNON, level: 19, count: 2 }, { id: CANNON, level: 18, count: 1 }];
  const finished = [{ id: CANNON, target: 19, end: 100 }, { id: CANNON, target: 19, end: 200 }];
  const pending = [{ id: CANNON, target: 19, end: 400 }, { id: CANNON, target: 20, end: 500 }];
  const at = t => [...J.levelsAt(rows, finished, pending, t, catalog).get(CANNON)].filter(([, n]) => n).sort();
  assert.deepEqual(at(150), [[18, 2], [19, 1]]);
  assert.deepEqual(at(300), [[18, 1], [19, 2]]);
  assert.deepEqual(at(500), [[19, 2], [20, 1]]);
});

test("loading a shorter cloud history keeps older local entries, and bad data is refused", () => {
  const e = end => ({ id: KING, builder: false, target: 5, end });
  const joined = J.join({ ...J.empty(), log: [e(10), e(20)] }, { ...J.empty(), log: [e(20), e(30)] });
  assert.deepEqual(joined.log.map(x => x.end), [10, 20, 30]);
  assert.throws(() => J.check({ log: [{ ...e(10), after: 20 }] }));
  assert.throws(() => J.check({ chapters: [{ builder: false, name: " ", hall: 1, start: 1, end: 2, done: 1, planned: 1 }] }));
});

test("finishing an upgrade never lowers the share of a hall's levels", () => {
  const RICOCHET = 1000085, FIRESPITTER = Number(Object.keys(catalog).find(id => catalog[id].name === "Firespitter"));
  const rows = [{ id: 1000001, level: 17, count: 1 }, { id: CANNON, level: 21, count: 2 }, { id: CANNON, level: 15, count: 1 },
    { id: FIRESPITTER, level: 0, count: 1 }, { id: KING, level: 60, count: 1 }];
  const pending = [[FIRESPITTER, 1], [FIRESPITTER, 1], [RICOCHET, 1], [CANNON, 16], [KING, 61], [RICOCHET, 2], [1000001, 18]]
    .map(([id, target], i) => ({ id, target, end: i + 1 }));
  const share = at => {
    const state = J.levelsAt(rows, [], pending, at, catalog);
    return J.share(state, J.allowed([...state.get(1000001)].findLast(([, n]) => n)[0], false, catalog));
  };
  for (let at = 1; at <= 6; at++) assert.ok(share(at) > share(at - 1) || pending[at - 1].id === RICOCHET && share(at) === share(at - 1) , `step ${at}`);
  assert.ok(share(7) < share(6));
  // A copy under construction becomes the finished one instead of an extra.
  assert.deepEqual([...J.levelsAt(rows, [], pending, 2, catalog).get(FIRESPITTER)], [[0, 0], [1, 2]]);
  assert.equal(J.share(new Map([[CANNON, new Map([[21, 7]])]]), [{ id: CANNON, cap: 21, copies: 7, merge: [] }]), 1);
});

test("a unit that arrives with a new hall can be upgraded after it", () => {
  const pending = [{ id: KING, target: 1, end: 5, unlock: true }, { id: KING, target: 2, end: 9 }];
  assert.equal(J.levelsAt([], [], pending, 4, catalog).get(KING), undefined);
  assert.equal(J.levelsAt([], [], pending, 9, catalog).get(KING).get(2), 1);
});
