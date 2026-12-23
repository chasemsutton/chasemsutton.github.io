// Combines a village on this device with its cloud copy. Pure logic, no DOM or network.
// Exports combine month by month in archive.js. This is about everything else.
globalThis.VillageSync = (() => {
  "use strict";
  const M = VillageModel, J = VillageJourney;
  const parts = ["plan", "events", "boosts", "goldPass", "started"];
  // What a person changes by hand. Everything else follows from the exports.
  const edits = v => ({ ...Object.fromEntries(parts.map(key => [key, v?.[key] || []])), name: v?.name || "" });
  // A newer export already includes upgrades started before it.
  // The nickname combines by itself, so it never asks which plan to keep.
  const text = (v, stamp) => JSON.stringify({ ...edits(v), name: "", started: edits(v).started.filter(s => s.start >= stamp) });

  // `local.cloud.base` holds the edits both sides last agreed on. Returns null when both
  // changed them since, unless `keep` says which side to use: "device" or "cloud".
  function reconcile(local, remote, keep) {
    const newest = Math.sign(local.latest.timestamp - remote.latest.timestamp), recent = newest > 0 ? local : remote;
    const base = local.cloud?.base, [mine, theirs, before] = [local, remote, base].map(v => text(v, recent.latest.timestamp));
    const take = keep || (mine === theirs || mine === before ? "cloud" : theirs === before ? "device" : null);
    if (!take) return null;
    const from = take === "cloud" ? remote : local, other = from === local ? remote : local;
    const journey = { ...J.check(from.journey), log: [], running: J.check(recent.journey).running };
    // Plans finished before the two copies first met belong to both.
    if (!base) {
      const seen = new Set(journey.chapters.map(c => [c.builder, c.start, c.end].join()));
      journey.chapters = [...J.check(other.journey).chapters.filter(c => !seen.has([c.builder, c.start, c.end].join())), ...journey.chapters]
        .sort((a, b) => a.end - b.end).slice(-J.chapterLimit);
    }
    const [name, there, agreed] = [local, remote, base].map(v => edits(v).name);
    const called = name === agreed ? there : name;
    return {
      next: { ...local, ...edits(from), name: called, latest: recent.latest, journey, seats: (newest ? recent : from).seats || [] },
      // Nothing left to upload, apart from exports.
      clean: !!base && take === "cloud" && called === there,
    };
  }
  return { edits, reconcile };
})();
