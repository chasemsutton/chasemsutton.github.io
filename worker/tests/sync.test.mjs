import test from "node:test";
import assert from "node:assert/strict";
import "../../clash/village-model.js";
import "../../clash/history.js";
import "../../clash/journey.js";
import "../../clash/sync.js";

const { reconcile, upload, edits } = globalThis.VillageSync, H = globalThis.VillageHistory;
const raw = (t, lvl = 12) => ({ tag: "#TEST", timestamp: t, buildings: [{ data: 1000001, lvl }] });
const goal = (target) => ({ id: 1000008, target, quantity: 1, builder: false });
const village = (times, plan = [], more) => ({ tag: "#TEST", exports: times.map((t) => raw(t)), plan, seats: [], ...more });
const synced = (v, base) => ({ ...v, cloud: { base: edits(base) } });
const times = (r) => H.times(r.next.exports);

test("a change on one side wins by itself, and exports always combine", () => {
  const start = village([200, 100], [goal(5)]);
  const elsewhere = reconcile(synced(start, start), village([200, 100], [goal(5), goal(6)]));
  assert.equal(elsewhere.next.plan.length, 2);
  assert.equal(elsewhere.clean, true);
  // Only this device changed the plan while an upload added an export.
  const here = reconcile(synced(village([200, 100], [goal(9)]), start), village([300, 200, 100], [goal(5)], { seats: [1] }));
  assert.deepEqual(here.next.plan, [goal(9)]);
  assert.deepEqual(times(here), [300, 200, 100]);
  assert.deepEqual(here.next.seats, [1]); // They go with the newest export.
  assert.equal(here.clean, false);
  // This device only imported.
  const imported = reconcile(synced(village([400, 200, 100], [goal(5)], { seats: [2] }), start), village([200, 100], [goal(7)]));
  assert.deepEqual([imported.next.plan, imported.next.seats, imported.clean], [[goal(7)], [2], false]);
});
test("different changes on both sides need a choice", () => {
  const start = village([100], [goal(5)]), here = synced(village([100], [goal(6)]), start), there = village([200, 100], [goal(7)]);
  assert.equal(reconcile(here, there), null);
  assert.deepEqual(reconcile(here, there, "device").next.plan, [goal(6)]);
  assert.deepEqual(reconcile(here, there, "cloud").next.plan, [goal(7)]);
  assert.deepEqual(times(reconcile(here, there, "device")), [200, 100]);
  assert(reconcile(here, village([200, 100], [goal(6)]))); // The same change isn't a conflict.
});
test("a nickname combines by itself, even while the plan needs a choice", () => {
  const start = village([100], [goal(5)], { name: "Main" }), name = (r) => r.next.name;
  const renamed = reconcile(synced(village([100], [goal(5)], { name: "Farm" }), start), village([100], [goal(6)], { name: "Main" }));
  assert.deepEqual([name(renamed), renamed.next.plan, renamed.clean], ["Farm", [goal(6)], false]);
  const elsewhere = reconcile(synced(village([100], [goal(7)], { name: "Main" }), start), village([100], [goal(5)], { name: "War" }));
  assert.deepEqual([name(elsewhere), elsewhere.next.plan], ["War", [goal(7)]]);
  assert.deepEqual([name(reconcile(synced(start, start), village([100], [goal(5)]))), reconcile(synced(start, start), start).clean], ["", true]); // Taken off elsewhere.
  const here = synced(village([100], [goal(6)], { name: "Farm" }), start), there = village([100], [goal(7)], { name: "Main" });
  assert.equal(reconcile(here, there), null);
  assert.deepEqual([name(reconcile(here, there, "cloud")), reconcile(here, there, "cloud").clean], ["Farm", false]);
  // Villages saved before nicknames existed.
  assert.equal(name(reconcile(village([100]), start)), "Main");
  assert.equal(name(reconcile({ ...village([100]), cloud: { base: {} } }, start)), "Main");
});
test("a started upgrade the newer export includes isn't a change", () => {
  const begun = { id: 1, builder: false, target: 2, start: 150, seconds: 9 }, start = village([100], [goal(5)], { started: [begun] });
  const result = reconcile(synced(start, start), village([200, 100], [goal(6)], { started: [] }));
  assert.deepEqual(result.next.plan, [goal(6)]);
});
test("the first meeting keeps whichever side has a plan and every finished plan", () => {
  const chapter = (name, end) => ({ builder: false, name, hall: 12, start: end - 5, end, done: 1, planned: 1 });
  const journey = (...chapters) => ({ log: [], chapters, starts: [0, 0] });
  const here = village([100], [], { journey: journey(chapter("Old", 50)) }), there = village([90], [goal(5)], { journey: journey(chapter("Cloud", 60)) });
  const a = reconcile(here, there), b = reconcile(there, here);
  assert.deepEqual([a.next.plan, b.next.plan], [[goal(5)], [goal(5)]]);
  for (const r of [a, b]) assert.deepEqual(r.next.journey.chapters.map((c) => c.name), ["Old", "Cloud"]);
  assert.equal(a.clean, false);
  assert.equal(reconcile(village([100], [goal(1)]), village([100], [goal(2)])), null);
});
test("uploads hold only what the cloud is missing", () => {
  const list = village([500, 400, 300, 200]).exports;
  assert.deepEqual(H.times(upload(list).exports), [500, 400, 300, 200]);
  assert.deepEqual(H.times(upload(list, [500, 400, 300, 200]).exports), [500]);
  assert.deepEqual(H.times(upload(list, [400, 300, 200]).exports), [500]);
  assert.deepEqual(H.times(upload(list, [500, 400, 200]).exports), [500, 400, 300]);
  const long = village(Array.from({ length: 400 }, (_, i) => 1000 - i)).exports;
  assert.equal(upload(long).times.length, 365);
  assert.equal(H.times(upload(long, upload(long).times).exports).length, 1);
});
