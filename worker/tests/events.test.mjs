import test from "node:test";
import assert from "node:assert/strict";
import "../../clash/village-model.js";
import "../../clash/schedule.js";
import "../../clash/events.js";
import "../../clash/forecast.js";
import { upcoming } from "../notifications.js";
import catalog from "../../clash/data/planner.json" with { type: "json" };

const M = VillageModel, F = VillageForecast;
const at = value => Date.parse(value) / 1000;
const jam = { name: "Jam", start: "2027-03-01", end: "2027-03-15", costMultiplier: 0.5, timeMultiplier: 0.5, categories: ["defenses", "equip"], banner: "x" };

test("the event list is valid", () => {
  const known = new Set(Object.values(catalog).map(u => u.category).filter(Boolean));
  for (const e of GAME_EVENTS) {
    assert.ok(e.name && e.banner && e.banner.length <= 160, e.name);
    for (const key of ["costMultiplier", "timeMultiplier"]) if (key in e) assert.ok(e[key] > 0 && e[key] <= 1, `${e.name}: ${key}`);
    if ("costMultiplier" in e || "timeMultiplier" in e) assert.ok(e.categories.some(c => known.has(c)), e.name);
  }
  for (const s of F.sales(GAME_EVENTS, "UTC")) assert.ok(s.start < s.end, s.name);
});
test("a date is a whole day where the player lives, and a time is exact", () => {
  const [la] = F.sales([jam], "America/Los_Angeles");
  // Daylight saving time starts in between.
  assert.deepEqual([la.start, la.end], [at("2027-03-01T08:00:00Z"), at("2027-03-16T07:00:00Z")]);
  const [exact] = F.sales([{ ...jam, start: "2027-03-01T08:00:00Z", end: "2027-03-15T08:00:00Z" }], "Asia/Tokyo");
  assert.deepEqual([exact.start, exact.end], [at("2027-03-01T08:00:00Z"), at("2027-03-15T08:00:00Z")]);
  assert.deepEqual(F.sales([{ ...jam, costMultiplier: undefined, timeMultiplier: undefined }], "UTC"), []);
});
test("discounts multiply and only cover what they list, while they last", () => {
  const sales = F.sales([jam], "UTC"), on = at("2027-03-05T00:00:00Z"), near = x => [+x.cost.toFixed(6), +x.time.toFixed(6), ...x.from];
  assert.deepEqual(near(F.savings("defenses", on, () => 20, sales)), [0.4, 0.4, "Gold Pass 20%", "Jam"]);
  assert.deepEqual(near(F.savings("equip", on, () => 20, sales)), [0.5, 0.5, "Jam"]);
  assert.deepEqual(near(F.savings("heroes", on, () => 0, sales)), [1, 1]);
  assert.deepEqual(near(F.savings("defenses", at("2027-02-28T23:59:59Z"), () => 0, sales)), [1, 1]);
  assert.deepEqual(near(F.savings("defenses", at("2027-03-15T23:59:59Z"), () => 0, sales)), [0.5, 0.5, "Jam"]);
  assert.deepEqual(near(F.savings("defenses", at("2027-03-16T00:00:00Z"), () => 0, sales)), [1, 1]);
});
test("an upgrade gets the discount of the moment it starts, in the plan and in notifications", () => {
  // Air Defense 9 starts the minute the running Cannon is done, on one builder.
  const stamp = at("2027-02-28T20:00:00Z"), raw = seconds => ({ tag: "#TEST", timestamp: stamp,
    buildings: [{ data: 1000001, lvl: 13 }, { data: 1000015, lvl: 1 }, { data: 1000008, lvl: 14, timer: seconds }, { data: 1000012, lvl: 8 }] });
  const plan = [{ id: 1000012, target: 9, quantity: 1, builder: false, lane: 1 }], level = catalog[1000012].levels[9];
  GAME_EVENTS.push(jam);
  try {
    const next = (seconds, zone) => upcoming(raw(seconds), { plan }, stamp, undefined, zone).find(a => a.id === 1000008).next;
    assert.deepEqual([next(3600).costs[0][1], next(3600).seconds], [level.cost, level.seconds]);
    assert.deepEqual([next(5 * 3600).costs[0][1], next(5 * 3600).seconds], [level.cost / 2, level.seconds / 2]);
    // Midnight comes eight hours later in Los Angeles.
    assert.equal(next(5 * 3600, "America/Los_Angeles").costs[0][1], level.cost);
    assert.equal(next(13 * 3600, "America/Los_Angeles").costs[0][1], level.cost / 2);
  } finally { GAME_EVENTS.pop(); }
});
