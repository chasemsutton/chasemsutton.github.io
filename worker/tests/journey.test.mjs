import test from "node:test";
import assert from "node:assert/strict";
import "../../clash/village-model.js";
import "../../clash/schedule.js";
import "../../clash/history.js";
import "../../clash/journey.js";
import "../../clash/archive.js";
import catalog from "../../clash/data/planner.json" with { type: "json" };

const J = VillageJourney, H = VillageHistory, A = VillageArchive, day = 86400, t0 = 1700000000, CANNON = 1000008, KING = 28000000, WALL = 1000010;
const raw = (at, buildings = [], rest = {}) => ({ tag: "#TEST", timestamp: t0 + at * day,
  buildings: [{ data: 1000001, lvl: 17 }, { data: 1000015, lvl: 1, cnt: 5 }, ...buildings], ...rest });
const cannon = (lvl, days, cnt) => ({ data: CANNON, lvl, ...(days && { timer: days * day }), ...(cnt && { cnt }) });
const goal = (id, target, quantity = 1) => ({ id, builder: false, target, quantity });
const record = (exports, plan = [], journey, hints) => J.record(exports, plan, catalog, journey, hints);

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

test("a merge spends its inputs at start without repeating their upgrades when it finishes", () => {
  const merge = { data: 1000085, lvl: 0, timer: day };
  const plan = [{ ...goal(CANNON, 21, 2), mergedBefore: 0 }];
  const first = raw(0, [cannon(20, 1), cannon(21)]);
  const building = raw(1, [merge]);
  const done = raw(2, [{ data: 1000085, lvl: 1 }]);
  const { log } = record([first, building, done], plan);
  assert.deepEqual(log.map(e => [e.id, e.target, e.planned, e.end]), [
    [CANNON, 21, 1, t0 + day], [1000085, 1, undefined, t0 + 2 * day]]);
  const later = record([raw(1, [cannon(20), merge]), raw(2, [cannon(21), { data: 1000085, lvl: 1 }])],
    [{ ...goal(CANNON, 21, 3), mergedBefore: 0 }]);
  assert.deepEqual(later.log.filter(e => e.id === CANNON).map(e => e.planned), [1]);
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

// A village's months as they'd be stored, added to one export or backup at a time.
function shelf() {
  const kept = new Map(), looked = [], copy = x => structuredClone(x);
  let v = { latest: null, plan: [], journey: null };
  return { looked, kept, get v() { return v; },
    async add(incoming, options, open = m => copy(kept.get(m))) {
      const store = { list: () => [...kept.keys()], open: (list, whole) => (looked.push(...list), new Map(list.filter(m => kept.has(m)).map(m => [m, open(m, whole)]))) };
      const next = await A.add(v, incoming, store, catalog, options);
      for (const [m, file] of next.months) kept.set(m, copy(file));
      v = { latest: next.latest, plan: [], journey: next.journey };
      return next;
    },
    get log() { return [...kept].sort(([a], [b]) => a - b).flatMap(([, m]) => m.log); },
    get exports() { return [...kept].sort(([a], [b]) => b - a).flatMap(([, m]) => m.exports ? H.unpack(m.exports) : []); } };
}
// 120 days with Cannons and a hero at work until they run out of levels, exported every 31 hours.
function season() {
  const list = [], seconds = (id, level) => catalog[id].levels[level + 1]?.seconds ?? Infinity;
  const jobs = [[CANNON, 3], [CANNON, 11], [KING, 45]].map(([id, level]) => ({ id, level, left: seconds(id, level) }));
  for (let i = 0; i < 94; i++) {
    const at = i * 31 / 24;
    if (i) for (const j of jobs) { j.left -= 31 * 3600; while (j.left <= 0) j.left += seconds(j.id, ++j.level); }
    const row = j => ({ data: j.id, lvl: j.level, ...(j.left < Infinity && { timer: Math.round(j.left) }) });
    list.unshift({ ...raw(at, [row(jobs[0]), row(jobs[1])], { heroes: [row(jobs[2])] }), timestamp: Math.round(t0 + at * day) });
  }
  return list;
}
test("filing exports one at a time gives the same history as comparing them all", async () => {
  const list = season(), whole = record(list), one = shelf();
  for (const x of list.slice().reverse()) await one.add(A.file([x]));
  assert.ok(one.kept.size >= 4 && whole.log.length > 30);
  assert.deepEqual([one.log, one.v.journey.running, one.exports], [whole.log, whole.running, list]);
  // The next one opens its own month and nothing older.
  one.looked.length = 0;
  await one.add(A.file([{ ...list[0], timestamp: list[0].timestamp + 60 }]));
  assert.deepEqual([...new Set(one.looked)], [A.monthOf(list[0].timestamp + 60)]);
  // Late ones fit in between, whatever the order.
  const mixed = shelf(), order = list.map((x, i) => [x, i * 37 % 94]).sort((a, b) => a[1] - b[1]).map(([x]) => x);
  for (let i = 0; i < 94; i += 9) await mixed.add(A.file(order.slice(i, i + 9)));
  const about = list => list.map(e => [e.id, e.target, e.end, e.after]);
  assert.deepEqual([about(mixed.log), mixed.exports], [about(whole.log), list]);
  // The same export again changes nothing.
  const again = await mixed.add(A.file([list[50]]));
  assert.deepEqual([again.added, again.months.size], [0, 0]);
});
test("months that bring their finished upgrades keep them and only fill in where they meet", async () => {
  const list = season(), whole = record(list), part = (a, b) => A.convert({ exports: list.slice(a, b) }, catalog);
  const both = shelf(), newer = part(0, 40), older = part(40, 94);
  newer.months.get(A.monthOf(list[5].timestamp)).log.at(-1).lane = 3;
  await both.add(newer.months, { running: newer.journey.running });
  assert.deepEqual(both.v.journey.running.map(r => r.end), whole.running.map(r => r.end));
  await both.add(older.months, { running: older.journey.running });
  const plain = both.log.map(({ lane, start, ...e }) => e);
  assert.deepEqual([plain, both.exports], [whole.log.map(({ start, ...e }) => e), list]);
  assert.equal(both.log.filter(e => e.lane === 3).length, 1);
  assert.equal(older.first, list.at(-1).timestamp);
});
test("nothing is worked out from a month that isn't all here", async () => {
  const list = season(), one = shelf(), late = list[60];
  for (const x of list.filter(x => x !== late).reverse()) await one.add(A.file([x]));
  const before = structuredClone(one.log);
  await one.add(A.file([late]), {}, m => ({ ...structuredClone(one.kept.get(m)), partial: true }));
  assert.deepEqual([one.log, one.exports], [before, list]);
  // A newer export doesn't need the rest of its month.
  const { months } = await one.add(A.file([{ ...raw(130, [{ data: 1000012, lvl: 2 }]) }]), {}, m => ({ log: one.kept.get(m).log, exports: null, partial: true }));
  assert.ok([...months.values()].some(m => m.log.at(-1)?.after === list[0].timestamp));
});
test("compressed months survive, and damaged or enormous ones are refused", async () => {
  const [[month, file]] = [...A.file(season(), [])].slice(1), text = await A.seal(file.exports);
  assert.ok(text.startsWith("H4sI") && text.length < JSON.stringify(file.exports).length);
  assert.deepEqual(await A.open(text), file.exports);
  assert.deepEqual(await A.open(JSON.stringify(file.exports)), file.exports);
  assert.deepEqual(A.check(month, file, "#TEST"), file);
  for (const bad of [null, 5, "", "H4sI", text.slice(0, 60), "!!", await A.seal("x".repeat(9e6))]) await assert.rejects(A.open(bad), /Damaged/, String(bad).slice(0, 9));
  assert.throws(() => A.check(month + 1, file, "#TEST"), /Damaged/);
  assert.throws(() => A.check(month, file, "#OTHER"), /Damaged/);
  assert.throws(() => A.check(month, { ...file, log: [{ id: 1, builder: false, target: 1, end: 5 }] }, "#TEST"), /Damaged/);
  assert.deepEqual([202612, 202601].map(A.monthOK).concat([202600, 202613, 5, "202601"].map(A.monthOK)), [true, true, false, false, false, false]);
  assert.equal(A.windowStart({ latest: { timestamp: Date.UTC(2026, 11, 23) / 1000 }, journey: { starts: [0, 0] } }), 202609);
  assert.equal(A.windowStart({ latest: { timestamp: Date.UTC(2026, 11, 23) / 1000 }, journey: { starts: [Date.UTC(2026, 1, 3) / 1000, 0] } }), 202602);
});
test("bad finished upgrades and plans are refused", () => {
  const e = end => ({ id: KING, builder: false, target: 5, end });
  assert.throws(() => J.check({ log: [{ ...e(10), after: 20 }] }));
  assert.throws(() => J.check({ running: [{ id: KING, builder: false, level: 5, start: 20, end: 10 }] }));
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
