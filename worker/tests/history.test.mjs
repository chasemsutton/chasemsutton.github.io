import test from "node:test";
import assert from "node:assert/strict";
import "../../clash/village-model.js";
import "../../clash/history.js";

const M = globalThis.VillageModel, H = globalThis.VillageHistory, text = JSON.stringify;
const row = (t, more) => ({ tag: "#TEST", timestamp: t, buildings: [{ data: 1000001, lvl: 12 }], ...more });

test("an unchanged export costs almost nothing", () => {
  const at = (t, left) => row(t, { units: [{ data: 1, lvl: 3, timer: left }], boosts: { clocktower_cooldown: left }, decos: [1, 2, 3] });
  const packed = H.pack([at(5000, 1000), at(4000, 2000), at(3500, 2500)]);
  assert.deepEqual(packed.earlier, [{ t: 4000 }, { t: 3500 }]);
});
test("random histories rebuild exactly, whichever way they are saved", () => {
  let seed = 11;
  const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (let round = 0; round < 40; round++) {
    let raw = row(1000000, { helpers: [{ data: 9, lvl: 1, helper_cooldown: 500 }], units: Array.from({ length: random(30) }, (_, i) => ({ data: i, lvl: random(9) })), skins: [5, 6, 7], boosts: {} });
    const list = [raw];
    for (let i = 0; i < 12; i++) {
      raw = structuredClone(raw);
      const gap = 1 + random(4000);
      raw.timestamp += gap;
      for (const group of ["units", "helpers"]) for (const x of raw[group]) for (const k of ["timer", "helper_cooldown"])
        if (x[k]) (x[k] -= gap - random(2)) > 0 || delete x[k];
      for (let n = random(6); n--;) {
        const at = random(raw.units.length + 1), one = raw.units[at];
        [() => raw.units.splice(at, 1), () => raw.units.splice(at, 0, { data: 100 + random(9), lvl: 1, cnt: 2 }),
          () => one && (one.lvl++, one.timer = 5000 + random(90000)), () => raw.units.reverse(), () => raw.skins.push(random(50)),
          () => (raw["extra" + random(3)] = random(2) ? [] : { a: [random(5)], timer: 40 }), () => delete raw["extra" + random(3)],
          () => (raw.boosts = { b_cooldown: random(900), name: "é\u2028" }), () => (raw.units = random(3) ? raw.units : null),
          () => (raw = Object.fromEntries(Object.entries(raw).reverse()))][random(10)]();
        raw.units ??= [];
      }
      list.unshift(raw);
    }
    const packed = JSON.parse(text(H.pack(list)));
    assert.equal(text(H.unpack(packed)), text(list));
    let one = null;
    for (const x of list.slice().reverse()) one = H.merge(one, [x], 400, () => {});
    assert.equal(text(one), text(packed));
    // Missing pieces from the middle and the end are filled in; the oldest drop off at the limit.
    const part = H.pack(list.filter((_, i) => i % 3));
    assert.equal(text(H.unpack(H.merge(part, packed, 400, () => {}))), text(list));
    assert.equal(text(H.unpack(H.merge(part, packed, 5, () => {}))), text(list.slice(0, 5)));
    const full = H.pack(list.slice(0, 5));
    assert.deepEqual(H.merge(full, packed, 5, assert.fail), full);
  }
});
test("odd keys are plain data and damaged histories are refused", () => {
  const odd = JSON.parse('{"tag":"#TEST","timestamp":10,"__proto__":{"polluted":1},"buildings":[{"data":1,"__proto__":{"x":1}}]}');
  const newer = row(20, { buildings: [{ data: 1, lvl: 2 }] });
  assert.equal(text(H.unpack(JSON.parse(text(H.pack([newer, odd]))))), text([newer, odd]));
  assert.equal({}.polluted, undefined);
  for (const bad of [undefined, 5, {}, { format: 1 }, { format: 1, latest: newer, earlier: [{}] }, { format: 1, latest: newer, earlier: [{ t: 20 }] },
    { format: 1, latest: newer, earlier: [null] }, { format: 1, latest: newer, earlier: [{ t: 5, lists: { buildings: [0.5] } }] },
    { format: 1, latest: newer, earlier: [{ t: 5, lists: { buildings: [1, {}] } }] }, { format: 1, latest: newer, earlier: [{ t: 5, keys: 5 }] }])
    assert.throws(() => H.unpack(bad), /Damaged/);
  const list = [newer, odd];
  assert.equal(H.unpack(list), list);
});
