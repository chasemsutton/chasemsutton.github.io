// Combines a village on this device with its cloud copy. Pure logic, no DOM or network.
globalThis.VillageSync = (() => {
  "use strict";
  const M = VillageModel, H = VillageHistory, J = VillageJourney;
  const exportLimit = 365; // The Worker keeps this many exports per village.
  const parts = ["plan", "events", "boosts", "goldPass", "started"];
  // What a person changes by hand. Everything else follows from the exports.
  const edits = v => ({ ...Object.fromEntries(parts.map(key => [key, v?.[key] || []])), name: v?.name || "" });
  // A newer export already includes upgrades started before it.
  // The nickname combines by itself, so it never asks which plan to keep.
  const text = (v, stamp) => JSON.stringify({ ...edits(v), name: "", started: edits(v).started.filter(s => s.start >= stamp) });

  // `local.cloud.base` holds the edits both sides last agreed on. Returns null when both
  // changed them since, unless `keep` says which side to use: "device" or "cloud".
  function reconcile(local, remote, keep) {
    const exports = M.merge(local.exports, remote.exports), stamp = exports[0].timestamp;
    const base = local.cloud?.base, [mine, theirs, before] = [local, remote, base].map(v => text(v, stamp));
    const take = keep || (mine === theirs || mine === before ? "cloud" : theirs === before ? "device" : null);
    if (!take) return null;
    const from = take === "cloud" ? remote : local, other = from === local ? remote : local;
    const newest = Math.sign(local.exports[0].timestamp - remote.exports[0].timestamp);
    const journey = J.join(other.journey, J.check(from.journey));
    // Plans finished before the two copies first met belong to both.
    if (!base) {
      const seen = new Set(journey.chapters.map(c => [c.builder, c.start, c.end].join()));
      journey.chapters = [...J.check(other.journey).chapters.filter(c => !seen.has([c.builder, c.start, c.end].join())), ...journey.chapters]
        .sort((a, b) => a.end - b.end).slice(-J.chapterLimit);
    }
    const [name, there, agreed] = [local, remote, base].map(v => edits(v).name);
    const called = name === agreed ? there : name;
    const kept = new Set(H.times(remote.exports));
    return {
      next: { ...local, ...edits(from), name: called, exports, journey, seats: (newest > 0 ? local : newest < 0 ? remote : from).seats || [] },
      // Nothing left to upload.
      clean: !!base && take === "cloud" && called === there && exports.slice(0, exportLimit).every(x => kept.has(x.timestamp)),
    };
  }
  // The exports the cloud doesn't have yet, given the times it does have. At least the newest.
  function upload(exports, have = []) {
    const packed = H.newest(H.pack(exports), exportLimit), times = H.times(packed), known = new Set(have);
    return { times, exports: H.newest(packed, Math.max(1, times.findLastIndex(t => !known.has(t)) + 1)) };
  }
  return { exportLimit, edits, reconcile, upload };
})();
