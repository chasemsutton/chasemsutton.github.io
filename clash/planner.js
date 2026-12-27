"use strict";
const Planner = (() => {
  const M = VillageModel,
    B = BuilderSchedule,
    F = VillageForecast,
    H = VillageHistory,
    J = VillageJourney,
    A = VillageArchive,
    previewSite = VillageCloud.preview;
  let board, zoom = "day", zoomDay, choice = "", picker = null;
  const openSchedules = new Set();
  let overviewBoard, runs = [], road, wholePlan = true;
  let db,
    catalog,
    active,
    villages = [],
    rows = [],
    builder = false;
  let error = "",
    loading,
    writing = false,
    loaded = false;
  const current = () => active?.latest;
  const page = () => location.hash.split("/")[2] || "overview";
  const dates = (t) =>
    new Date(t * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  const finishDate = new Intl.DateTimeFormat(undefined, {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  });
  const visible = () => rows.filter((r) => r.builder === builder);
  const newCopies = (list) => F.copies(rows, active.plan, builder, catalog, list);
  const topLevel = r => r.later ?? r.cap;
  const hallNow = () => rows.find(r => r.id === M.hallId(builder))?.level || 0;
  const hallName = level => `${builder ? "Builder Hall" : "Town Hall"} ${level}`;
  const hallTag = level => (builder ? "BH" : "TH") + level;
  // The hall an upgrade waits for, or 0 if the current one allows it.
  const waitsFor = (r, target) => {
    const at = Math.max(r.hall || 0, catalog[r.id]?.levels[target]?.[builder ? "bh" : "th"] || 0);
    return at > hallNow() ? at : 0;
  };
  const sum = M.total;
  const button = (act, label, id = "", cls = "") =>
    `<button type="button" class="${cls}" data-v="${act}" data-i="${esc(id)}">${label}</button>`;
  const heading = (name, side = "") => `<div class="vp-title"><h2>${name}</h2>${side}</div>`;
  const note = (msg) => `<p class="vp-muted">${msg}</p>`;
  const title = () => M.villageName(active);
  const openPicker = () => picker?.isConnected && picker.open ? picker : null;
  function toast(msg, undo, failed = false) {
    // An open picker would cover the message, so it has its own line for them.
    if (openPicker()) {
      const line = $(".vp-pick-note", picker);
      line.textContent = msg;
      line.classList.toggle("vp-warning", failed);
      return;
    }
    let el = $("#vtoast");
    if (!el) {
      el = document.createElement("div");
      el.id = "vtoast";
      el.role = "status";
      document.body.append(el);
    }
    el.textContent = msg;
    if (undo != null) el.insertAdjacentHTML("beforeend", button("undo-start", "Undo", undo));
    el.hidden = false;
    clearTimeout(el.timer);
    el.timer = setTimeout(() => (el.hidden = true), undo != null ? 10000 : 5000);
  }
  const villageRows = (village) => F.inventory(village.latest, catalog, village);
  function select(key, apply = false) {
    active = villages.find((v) => v.tag === key) || villages[0];
    rows = active ? villageRows(active) : [];
    runs = active?.journey.running || [];
    if (active) {
      localStorage.setItem("cr.current", active.tag);
      if (apply) {
        const bh = rows.find((r) => r.id === 1000034);
        if (bh) localStorage.setItem("cr.bh", bh.level);
      }
    } else for (const key of ["cr.current", "cr.thOwn"]) localStorage.removeItem(key);
  }
  // People who use the planner: signed in, or with a village here. Until the villages have
  // loaded, the last one shown says so.
  const hasVillage = () => loaded ? !!active : !!localStorage.getItem("cr.current");
  const member = () => VillageCloud.signedIn() || hasVillage();
  // What Reference's Town Hall and Gold Pass follow. Without unlock dates there is no pass.
  const now = () => active ? { th: hallLevel(false), gp: active.goldPass?.length ? goldPassAt() : 0 } : null;
  // Browser storage. `villages` holds the newest export, the plan and what is running.
  // `months` holds everything older, a record per village and month: { tag, month, log, exports }.
  const monthsOf = (tag, from = 0) => IDBKeyRange.bound([tag, from], [tag, Infinity]);
  const answer = (req) => new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  // The finished upgrades pages show without anyone digging, see VillageArchive.windowStart.
  async function recentLog(v, changed = new Map()) {
    const from = A.windowStart(v), stored = await answer(db.transaction("months").objectStore("months").getAll(monthsOf(v.tag, from)));
    const logs = new Map([...stored.map((m) => [m.month, m.log]), ...[...changed].filter(([m, { log }]) => m >= from && log).map(([m, { log }]) => [m, log])]);
    return [...logs].sort(([a], [b]) => a - b).flatMap(([, log]) => log);
  }
  const readAll = async () => Promise.all((await answer(db.transaction("villages").objectStore("villages").getAll()))
    .map(async (v) => ({ ...v, journey: { ...v.journey, log: await recentLog(v) } })));
  const anyVersion = Symbol();
  // Saves a village and the months that changed together. `change` turns the stored copy into
  // the new one, or null to remove it. A month without `exports` keeps the ones it has.
  async function store(tag, version, change, months = new Map()) {
    const files = await Promise.all([...months].map(async ([month, { log, exports, partial, ...about }]) => ({ month, log,
      exports: exports && await A.seal(exports), about: { ...(exports !== undefined && { count: exports ? H.times(exports).length : 0 }), ...about } })));
    let next;
    await new Promise((ok, fail) => {
      const tx = db.transaction(["villages", "months"], "readwrite"), filed = tx.objectStore("months"),
        village = tx.objectStore("villages"), read = village.get(tag);
      read.onsuccess = () => {
        if (version !== anyVersion && read.result?.version !== version) return tx.abort();
        next = change(read.result);
        if (!next) {
          village.delete(tag);
          filed.delete(monthsOf(tag));
          return;
        }
        next.months = { ...next.months };
        for (const { month, log, exports, about } of files) {
          next.months[month] = { count: 0, seen: 0, ...next.months[month], ...about };
          const at = [tag, month], put = (old) => filed.put({ tag, month, log: log ?? old?.log ?? [], exports: exports === undefined ? old?.exports ?? null : exports });
          if (log && exports !== undefined) put();
          else filed.get(at).onsuccess = (e) => put(e.target.result);
        }
        const { log, ...journey } = next.journey;
        village.put({ ...next, journey });
      };
      tx.oncomplete = ok;
      tx.onabort = () =>
        fail(Object.assign(Error(tx.error?.message || "This village changed in another tab. Reload before editing."), { stale: !tx.error }));
    });
    return next;
  }
  // Until December 2026 a village held every export in one list. File them by month.
  async function fileOld(v) {
    const { exports, ...rest } = v, { latest, first, journey, months } = A.convert(v, catalog), sent = new Set(v.cloud?.times);
    journey.starts = journey.starts.map((t, i) => t || (rest.plan?.some((g) => g.builder === !!i) ? first : 0));
    for (const m of months.values()) m.unsent = !m.exports || H.times(m.exports).some((t) => !sent.has(t));
    if (rest.cloud) rest.cloud = { ...rest.cloud, times: undefined, months: {} };
    await store(v.tag, v.version, () => ({ ...rest, latest, journey }), months);
  }
  const openStorage = () => new Promise((resolve, reject) => {
    const req = indexedDB.open("clashref-planner-v1", 2);
    req.onupgradeneeded = ({ oldVersion }) => {
      if (oldVersion < 1) req.result.createObjectStore("villages", { keyPath: "tag" });
      req.result.createObjectStore("months", { keyPath: ["tag", "month"] });
    };
    req.onsuccess = () => {
      // Never hold up an update made in another tab.
      req.result.onversionchange = () => req.result.close();
      resolve(req.result);
    };
    req.onblocked = () => reject(Error("ClashPlan was updated. Close its other tabs first."));
    req.onerror = () => reject(Error("Browser storage unavailable. Allow site data and reload."));
  });
  async function load() {
    db ||= await openStorage();
    catalog ||= await fetch("data/planner.json?v=4").then((r) => r.json());
    for (const v of await answer(db.transaction("villages").objectStore("villages").getAll())) if (v.exports) await fileOld(v);
    villages = (await readAll()).map((v) => ({ ...v, plan: M.checkPlan(v.plan) }));
    select(localStorage.getItem("cr.current"));
    loaded = true;
    VillageCloud.start(cloudHost);
  }
  const ready = () =>
    (loading ||= load()
      .catch((e) => {
        error = e.message;
        loading = null;
      })
      .then(() => {
        if (catalog) error = "";
      }));
  // `cloud`, `localOnly` and `months` describe the stored copy, so an edit never overwrites them.
  async function write(next, { months, meta } = {}) {
    next.plan = M.checkPlan(next.plan);
    next.name = M.checkName(next.name);
    next.events = M.checkEvents(next.events);
    next.boosts = M.checkBoosts(next.boosts);
    next.goldPass = M.checkGoldPass(next.goldPass);
    next.seats = M.checkSeats(next.seats);
    // A newer export already includes these.
    next.started = M.checkStarted(next.started).filter((s) => s.start >= next.latest.timestamp);
    next.journey = J.check(next.journey);
    const version = crypto.randomUUID();
    await store(next.tag, next.version, (old) => ({ ...next, cloud: old?.cloud, localOnly: old?.localOnly, months: old?.months, ...meta?.(version), version }), months);
    villages = await readAll();
  }
  async function save(next, { months, apply = false } = {}) {
    await write(next, { months });
    select(next.tag, apply);
    VillageCloud.changed();
  }
  async function removeVillage({ tag, version }) {
    await store(tag, version, () => null);
    villages = await readAll();
    select(tag, true);
    VillageCloud.changed();
  }
  // What cloud saves need from the planner. They run in the background, so they only
  // replace what's on screen while nothing is being edited.
  const cloudHost = {
    villages: () => villages,
    catalog: () => catalog,
    toast,
    idle: () => !writing && !document.querySelector(".vp dialog[open], .vp-lifted, #vp-inspect:not([hidden])") &&
      !document.activeElement?.matches("textarea, input:not([type=checkbox], [type=range])"),
    refresh: async () => { if (location.hash.startsWith("#/village") && cloudHost.idle()) await run(() => {}); },
    // The saved villages, picking up changes from other tabs.
    async stored(now) {
      const all = await readAll(), key = (list) => list.map((v) => v.tag + v.version).sort().join();
      if (key(all) !== key(villages) && (now || cloudHost.idle())) {
        villages = all;
        select(active?.tag ?? localStorage.getItem("cr.current"));
        if (!now) await cloudHost.refresh();
      }
      return all;
    },
    // Changes what a stored village says about its cloud copy.
    async mark(tag, change) {
      const next = await store(tag, anyVersion, (old) => old ? { ...old, ...change(old) } : null);
      cloudHost.note(next);
    },
    note(next) {
      const v = next && villages.find((x) => x.tag === next.tag);
      if (v) Object.assign(v, { cloud: next.cloud, localOnly: next.localOnly, months: next.months });
    },
    // A village's months on this device, opened.
    async files(tag, list) {
      const stored = db.transaction("months").objectStore("months");
      const found = (await Promise.all(list.map((m) => answer(stored.get([tag, m]))))).filter(Boolean);
      return new Map(await Promise.all(found.map(async ({ month, log, exports }) => [month, { log, exports: exports && await A.open(exports) }])));
    },
    // Keep downloaded months, unless the village changed meanwhile.
    async keep(v, months) {
      if (months.size) await store(v.tag, v.version, (old) => old, months).then(cloudHost.note, (e) => { if (!e.stale) throw e; });
    },
    async receive(next, cloud, clean, months) {
      const prior = villages.find((v) => v.tag === next.tag);
      next.journey = { ...J.check(next.journey), log: await recentLog(next, months) };
      const finished = prior && next.latest.timestamp > prior.latest.timestamp ? finishPlans(next) : [];
      await write(next, { months, meta: (version) => ({ cloud: { ...cloud, version: clean && !finished.length ? version : "" } }) });
      select(active?.tag ?? next.tag, !active);
      if (finished.length) toast(finished.map(finishedToast).join(" · "));
    },
  };
  // Where VillageArchive.add finds a village's months. Older ones may still be in the cloud.
  const shelf = (v) => ({ list: () => VillageCloud.months(v), open: (list, whole) => whole ? VillageCloud.open(v, list) : cloudHost.files(v.tag, list) });
  // A plan with everything finished moves to the finished plans.
  function finishPlans(next) {
    const list = villageRows(next), finished = [];
    for (const base of [false, true]) {
      const goals = next.plan.filter(g => g.builder === base), hall = list.find(r => r.id === (base ? 1000034 : 1000001));
      if (!goals.length || !hall || goals.some(g => M.progress(list, g, goals).status !== "Complete")) continue;
      const start = planStart(next, base), log = next.journey.log.filter(e => e.builder === base && e.end > start);
      const end = Math.max(start, log.filter(e => e.planned).at(-1)?.end || next.latest.timestamp);
      const chapter = { builder: base, name: `${hall.name} ${hall.level} plan`, hall: hall.level, start, end,
        done: entryCount(log.filter(e => e.end <= end)), planned: goals.length };
      next.plan = next.plan.filter(g => g.builder !== base);
      next.journey = { ...next.journey, chapters: [...next.journey.chapters, chapter].slice(-J.chapterLimit),
        starts: next.journey.starts.map((t, i) => i === Number(base) ? 0 : t) };
      finished.push(chapter);
    }
    return finished;
  }
  const finishedToast = c => `${c.name} finished: ${fmt(c.done)} upgrade${c.done === 1 ? "" : "s"} in ${dayCount(c.start, c.end)}`;
  // Reads an export or a backup: { tag, incoming months, journey }.
  function parse(input) {
    if (input?.format === "clashref-3") {
      const { tag, months, journey } = input;
      if (!Array.isArray(months) || !months.length) throw Error("Empty backup.");
      const incoming = new Map(months.map((m) => [m?.month, A.check(m?.month, m, tag)]));
      return { backup: true, tag, incoming, journey: J.check(journey) };
    }
    const backup = ["clashref-1", "clashref-2"].includes(input?.format), exports = backup ? H.unpack(input.exports) : [input];
    if (!exports.length) throw Error("Empty backup.");
    exports.forEach(M.check);
    const { tag } = exports[0];
    if (exports.some((x) => x.tag !== tag)) throw Error("Backups must contain one village.");
    if (!backup) return { tag, incoming: A.file(exports) };
    const { journey, months } = A.convert({ exports: M.merge(exports), plan: M.checkPlan(input.plan), journey: input.journey }, catalog);
    return { backup, tag, incoming: months, journey };
  }
  async function ingest(input) {
    const { backup, tag, incoming, journey } = parse(input), prior = villages.find((v) => v.tag === tag);
    if (backup && prior && !confirm("Merge this history and replace the local plan for " + M.villageName(prior) + "?")) return;
    const next = {
      ...prior,
      tag,
      name: (backup && M.checkName(input.name)) || prior?.name,
      plan: backup ? M.checkPlan(input.plan) : prior?.plan || [],
      events: backup && input.events !== undefined ? M.checkEvents(input.events) : prior?.events || [],
      boosts: backup && input.boosts !== undefined ? M.checkBoosts(input.boosts) : prior?.boosts || [],
      goldPass: backup && input.goldPass !== undefined ? M.checkGoldPass(input.goldPass) : prior?.goldPass || [],
      started: backup && input.started !== undefined ? M.checkStarted(input.started) : prior?.started || [],
    };
    const [newest, first] = [Math.max, Math.min].map((pick) => pick(...[...incoming.values()].flatMap((m) => m.exports ? [H.times(m.exports)[0], H.times(m.exports).at(-1)] : [])));
    const newer = prior && newest > prior.latest.timestamp;
    const { added, latest, journey: record, months } = await A.add(
      { latest: prior?.latest, plan: next.plan, journey: { ...(backup && input.journey ? journey : prior?.journey), running: prior?.journey.running || [] } },
      incoming, shelf(prior || { tag }), catalog, { hints: newer ? F.hints(prior.latest, catalog, prior) : [], running: journey?.running });
    if (!latest) throw Error("Empty backup.");
    // A plan without a start date counts from the first export that came with it.
    record.starts = record.starts.map((t, i) => t || (next.plan.some((g) => g.builder === !!i) ? first : 0));
    Object.assign(next, { latest, journey: record });
    next.journey.log = await recentLog(next, months);
    if (newer) next.seats = F.carry(villageRows(prior), latest, catalog);
    const finished = finishPlans(next);
    for (const m of months.values()) m.unsent = true;
    await save(next, { months, apply: true });
    const duplicate = prior && !added, key = tag;
    builder = false;
    location.hash = "#/village";
    toast(
      finished.length
        ? finished.map(finishedToast).join(" · ")
        : key === "#DEMO"
        ? "Sample village ready"
        : backup
          ? "Backup restored"
          : duplicate
            ? "Already imported"
            : "Village saved",
    );
  }
  const previewNote = () => previewSite ? '<footer class="vp-preview">ClashPlan preview · <a href="https://clashref.github.io/">Main reference ↗</a></footer>' : "";
  function home() {
    if (member()) return app.insertAdjacentHTML("beforeend", `<div class="vp">${previewNote()}</div>`);
    app.insertAdjacentHTML(
      "afterbegin",
      `<div class="vp vp-entry"><a href="#/village"><img src="crest.svg" width="40" height="45" alt=""><span><strong>ClashPlan</strong><small id="vp-summary">Import an export or try the sample planner</small></span><b>›</b></a>${previewSite ? '<div class="vp-preview">Planner preview · <a href="https://clashref.github.io/">Main reference ↗</a></div>' : ""}</div>`,
    );
    ready().then(() => {
      if (active && $("#vp-summary"))
        $("#vp-summary").textContent =
          title() + " · " + active.plan.length + " in plan · " + fmt(exportCount(active)) + " exports";
    });
  }
  async function category() {
    const hash = location.hash;
    await ready();
    if (hash !== location.hash || !active) return;
    const lookup = new Map();
    for (const r of rows) {
      if (!r.category) continue;
      const path = "#/c/" + r.category + "/" + encodeURIComponent(r.full);
      if (!lookup.has(path)) lookup.set(path, []);
      lookup.get(path).push(r);
    }
    for (const tile of app.querySelectorAll("a.tile.unit")) {
      const own = lookup.get(tile.hash.split("?")[0]);
      const label = tile.querySelector(".lbl");
      if (!own || !label || label.querySelector(".vp-owned")) continue;
      const levels = own.map((r) => r.level),
        low = Math.min(...levels),
        high = Math.max(...levels);
      const badge = document.createElement("span");
      badge.className = "vp-owned";
      badge.textContent = "Yours · " + (low === high ? low : low + "–" + high);
      badge.title = title() + " · " + sum(own) + " owned";
      if (own.every((r) => r.cap && r.level >= r.cap)) badge.classList.add("vp-max");
      label.append(badge);
    }
  }
  // On a Reference item, under its picture: your copies, their next upgrade and what's left.
  const brief = n => n < 1e4 ? spaced(n) : n < 1e6 ? +(n / 1e3).toFixed(1) + "K" : +(n / 1e6).toFixed(2) + "M";
  function ownRow(r) {
    const square = n => n ? levelSquare(n, capColor(r, n), "Level") : levelSquare("New", "vp-level-new", "Unbuilt");
    const next = !r.end && r.next && price(r.next, r.category), add = M.candidate(rows, active.plan, r);
    const time = next && (next.seconds ? compactTime(next.seconds) : next.seconds === 0 ? "Instant" : "");
    const state = r.end ? `Done ${esc(clockDate(r.end))}` : next ? `${gameCost(next, brief)}<small>${time}</small>`
      : r.cap && r.level >= r.cap ? r.cap === r.gameCap ? "Max level" : `Max for ${r.builder ? "Builder Hall" : "Town Hall"} ${hallLevel(r.builder)}`
      : esc(catalog[r.id]?.note || "No data");
    return `<div class="vp-own-row">${square(r.level)}${r.count > 1 ? `<b>×${r.count}</b>` : ""}${r.end || next ? chevron + square(r.level + 1) : ""}
      <span class="vp-cost-line">${state}</span>${add ? button("add", "+ Plan", rows.indexOf(r), "vp-plus") : next ? "<small>Planned</small>" : ""}</div>`;
  }
  const hallLevel = base => rows.find(r => r.id === (base ? 1000034 : 1000001))?.level;
  function remaining(own) {
    const totals = new Map();
    let seconds = 0,
      steps = 0,
      missing = false;
    for (const r of own) {
      for (let target = r.level + (r.end ? 2 : 1); target <= r.cap; target++) {
        const cost = price(catalog[r.id]?.levels[target], r.category);
        if (!cost || cost.seconds == null) missing = true;
        if (!cost) continue;
        steps += r.count;
        seconds += (cost.seconds || 0) * r.count;
        for (const [resource, n] of cost.costs)
          totals.set(resource, (totals.get(resource) || 0) + r.count * n);
      }
    }
    if (!steps) return "";
    const why = "All your copies, not counting upgrades in progress." + (missing ? " Some costs or times are unavailable." : "");
    return `<span class="vp-cost-line" title="${why}"><small>${fmt(steps)} more to ${own[0].builder ? "BH" : "TH"}${hallLevel(own[0].builder)} max</small>${gameCost({ costs: [...totals] }, brief)}${
      seconds ? `<small>${compactTime(seconds)}</small>` : ""}</span>`;
  }
  async function detail(cat, u) {
    const hash = location.hash;
    await ready();
    if (hash !== location.hash || !active) return;
    const own = rows.filter((r) => r.full === u.n && r.category === cat.id);
    $("#vp-detail")?.remove();
    if (!own.length) return;
    $(".hero", app).insertAdjacentHTML("afterend", `<div id="vp-detail" class="vp vp-panel">
      <div class="vp-own-row vp-own-head"><a href="#/village">${villages.length > 1 ? esc(title()) : "Yours"}</a>${remaining(own)}</div>${own.map(ownRow).join("")}</div>`);
  }
  function icon(r) {
    return `<span class="vp-icon" aria-hidden="true"><b>${esc(r.name[0])}</b>${r.image ? img(r.image, "") : ""}</span>`;
  }
  const levelSquare = (level, cls = "", label = "Current level") =>
    `<span class="vp-level ${cls}" title="${esc(label)}" aria-label="${esc(label)} ${level}">${level}</span>`;
  const capColor = (r, level) => level === r.gameCap ? "vp-level-gold" : level === r.cap ? "vp-level-blue" : "";
  function artwork(r, level = r.level, cap = true, count = 0) {
    const rarity = r.rarity ? ` vp-rarity-${r.rarity.toLowerCase()}` : "";
    const image = catalog[r.id]?.images?.[level] || r.image;
    const capped = cap && r.cap && level >= r.cap;
    const maxColor = capColor(r, r.cap);
    return `<span class="vp-art${rarity}" ${r.rarity ? `title="${esc(r.rarity)} equipment"` : ""}>
      ${image ? img(image, "", "vp-art-image") : `<b>${esc(r.name[0])}</b>`}${count > 1 ? `<span class="vp-copy-count" aria-label="${count} copies">×${count}</span>` : ""}<span class="vp-levels">${level ? levelSquare(level, capped ? maxColor : "") : levelSquare("New", "vp-level-new", "Unbuilt")}${cap && r.cap && !capped ? levelSquare(r.cap,
        maxColor,
        r.cap === r.gameCap ? "Maximum level in game" : `Maximum at your ${r.builder ? "Builder Hall" : "Town Hall"}`) : ""}</span></span>`;
  }
  function columnControl() {
    const selected = Number(localStorage.getItem("cr.pickerColumns")) || 0;
    return `<label class="vp-column-control">Columns <select data-card-columns aria-label="Upgrade picker columns">${[0,1,2,3,4,5,6].map(n => `<option value="${n}" ${n === selected ? "selected" : ""}>${n || "Auto"}</option>`).join("")}</select></label>`;
  }
  function applyColumns(el) {
    const count = Number(localStorage.getItem("cr.pickerColumns"));
    if (count >= 1 && count <= 6) {
      el.dataset.columns = count;
      el.style.setProperty("--vp-columns", count);
    } else {
      delete el.dataset.columns;
      el.style.removeProperty("--vp-columns");
    }
  }
  const levelLegend = () => `<div class="vp-level-legend">${levelSquare("#")} Current ${levelSquare("#", "vp-level-blue")} Hall max ${levelSquare("#", "vp-level-gold")} Game max</div>`;
  const spaced = amount => fmt(amount).replaceAll(",", " ");
  const resourceIcons = resource => resource.split(" or ").map(k => {
    const key = k.replace(/^Builder /, "");
    return RESOURCE_ICONS[key] ? img("https://static.wikia.nocookie.net/clashofclans/images/" + RESOURCE_ICONS[key], k, "resource-icon") : `<span>${esc(k)}</span>`;
  });
  function gameCost(cost, format = spaced) {
    return `<span class="vp-game-costs">${(cost?.costs || []).map(([resource, amount]) =>
      `<span class="vp-game-cost" aria-label="${esc(fmt(amount) + " " + resource)}" title="${esc(resource)}"><b>${format(amount)}</b>${
        resourceIcons(resource).join('<span class="vp-cost-or">or</span>')}</span>`).join("")}</span>`;
  }
  // Line icons for controls that have no room for words.
  const glyph = (path, size = 18) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${path}</svg>`;
  const pencil = glyph('<path d="M4 20h4L19 9l-4-4L4 16zM13 7l4 4"/>', 13);
  const eventIcon = glyph('<path d="M5 6h14v14H5zM5 10h14M9 3v4m6-4v4m-3 5.5v5M9.5 15h5"/>', 20);
  const binIcon = glyph('<path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/>');
  const plusIcon = glyph('<path d="M12 5v14M5 12h14"/>');
  const closeIcon = glyph('<path d="m7 7 10 10M17 7 7 17"/>');
  const linkIcon = glyph('<path d="M10 14a5 5 0 0 0 7 0l3-3a5 5 0 0 0-7-7l-1 1"/><path d="M14 10a5 5 0 0 0-7 0l-3 3a5 5 0 0 0 7 7l1-1"/>', 14);
  const splitIcon = glyph('<path d="m14 7 2-2a4 4 0 0 1 5 5l-3 3M10 17l-2 2a4 4 0 0 1-5-5l3-3M8 3v3M3 8h3M16 21v-3M21 16h-3"/>', 14);
  // Column-first order matches the two-row in-game equipment display.
  const equipmentLayout = {
    "Barbarian King": ["Barbarian Puppet", "Rage Vial", "Earthquake Boots", "Vampstache", "Giant Gauntlet", "Spiky Ball", "Blizzard Axe", "Snake Bracelet", "Stick Horse"],
    "Archer Queen": ["Archer Puppet", "Invisibility Vial", "Giant Arrow", "Healer Puppet", "Frozen Arrow", "Magic Mirror", "Monolith Arrow", "Action Figure"],
    "Minion Prince": ["Henchmen Puppet", "Dark Orb", "Metal Pants", "Noble Iron", "Dark Crown", "Meteor Staff", "Portal Pendant"],
    "Grand Warden": ["Eternal Tome", "Life Gem", "Rage Gem", "Healing Tome", "Fireball", "Heroic Torch", "Lavaloon Puppet"],
    "Royal Champion": ["Seeking Shield", "Royal Gem", "Hog Rider Puppet", "Haste Vial", "Rocket Spear", "Electro Boots", "Frost Flake"],
    "Dragon Duke": ["Fire Heart", "Flame Blower", "Stun Blaster", "Electro Fangs", "Rocket Backpack", "Revenge Deck"],
  };
  // Equipment always has two rows; each hero gets an independent horizontal rail.
  function cardGroups(items, render, titleFor, preserveSlots = true) {
    const groups = new Map();
    for (const item of items) {
      const r = item.r || item, title = titleFor(item);
      const key = r.category === "equip" ? `Equipment / ${r.hero || "Other heroes"}` : title;
      if (!groups.has(key)) groups.set(key, { equipment: r.category === "equip", items: [] });
      groups.get(key).items.push(item);
    }
    const sections = [...groups], order = ["Barbarian King", "Archer Queen", "Minion Prince", "Grand Warden", "Royal Champion", "Dragon Duke"];
    const heroes = sections.filter(([,s]) => s.equipment).sort(([,a],[,b]) =>
      order.indexOf((a.items[0].r || a.items[0]).hero) - order.indexOf((b.items[0].r || b.items[0]).hero));
    let hero = 0;
    return sections.map(s => s[1].equipment ? heroes[hero++] : s).map(([title, section]) => {
      const layout = equipmentLayout[(section.items[0].r || section.items[0]).hero] || [];
      const rank = item => { const at = layout.indexOf((item.r || item).name); return at < 0 ? layout.length : at; };
      if (section.equipment) section.items.sort((a,b) => rank(a)-rank(b));
      return `<section class="vp-card-section"><h3>${esc(title)}</h3>
        <div class="${section.equipment ? "vp-hero-rail" : "vp-card-grid"}" ${section.equipment ? `tabindex="0" role="region" aria-label="${esc(title)}; scroll sideways"` : ""}>${section.items.map(item => {
          const slot = rank(item);
          const placement = section.equipment && preserveSlots && slot < layout.length ? `style="grid-row:${slot%2+1};grid-column:${Math.floor(slot/2)+1}"` : "";
          return render(item, placement);
        }).join("")}</div></section>`;
    }).join("");
  }
  function name(r) {
    const link = `#/c/${r.category}/${encodeURIComponent(r.full)}?from=${encodeURIComponent(location.hash)}`;
    return r.category ? `<a href="${esc(link)}">${esc(r.name)}</a>` : esc(r.name);
  }
  const goldPassForecasts = new WeakMap();
  function goldPassAt(time = Math.floor(Date.now() / 1000)) {
    const entries = active.goldPass;
    if (entries?.length) {
      if (!goldPassForecasts.has(entries)) goldPassForecasts.set(entries, B.goldPassDiscount(entries));
      return goldPassForecasts.get(entries)(time);
    }
    return B.goldPassSeason(time) === B.goldPassSeason(Date.now() / 1000) ? loadGoldPass() : 0;
  }
  const sales = F.sales(GAME_EVENTS);
  // What an upgrade costs if it starts at `at`. Null gives the normal price.
  function price(u, category, at = Date.now() / 1000) {
    if (!u) return null;
    const off = at === null ? { from: [] } : F.savings(category, at, goldPassAt, sales);
    const { costs, seconds } = F.price(u, off);
    const time = seconds === null ? "Time unknown" : seconds ? fmtDuration(seconds) : "Instant";
    return { costs, seconds, from: off.from, text: [...costs.map(([k, n]) => fmt(n) + " " + k), time, ...off.from].join(" · ") };
  }
  // This base's discount events that are on or still to come.
  const salesAhead = () => sales.filter(s => s.end > Date.now() / 1000 && s.categories.some(c => c.startsWith("bb") === builder));
  function salePanel(list) {
    const percent = n => Math.round(100 - n * 100) + "% off";
    return salesAhead().map(s => {
      const last = railDate.format((s.end - 1) * 1000), count = list.filter(g => g.start && F.covers(s, g.r.category, g.start)).length;
      const off = s.cost === s.time ? percent(s.cost) + " cost and time"
        : [s.cost < 1 && percent(s.cost) + " cost", s.time < 1 && percent(s.time) + " time"].filter(Boolean).join(" · ");
      return `<section class="vp-panel vp-sale"><div class="vp-line"><span><strong>${esc(s.name)}</strong>
        <small>${s.start > Date.now() / 1000 ? `${railDate.format(s.start * 1000)} – ${last}` : `On now, through ${last}`} · ${off}</small></span>
        <small>${count ? `${fmt(count)} planned upgrade${count === 1 ? "" : "s"} start${count === 1 ? "s" : ""} during it` : "Nothing planned starts during it"}</small></div></section>`;
    }).join("");
  }
  const chevron = '<svg class="vp-job-arrow" width="9" height="14" viewBox="0 0 9 14" aria-hidden="true"><path d="M1.5 1.5 7 7l-5.5 5.5"/></svg>';
  // The weekday is enough within a week; later finishes add the date.
  const cardDate = (time) => {
    const day = railWeekday.format(time * 1000);
    return time - Date.now() / 1000 < 6 * 86400 ? `${day} ${railTime.format(time * 1000)}` : `${day}, ${shortDate(time)}`;
  };
  const nextJob = (r) => F.following(overviewBoard, r);
  // Today needs only the time.
  const clockDate = (time) => new Date(time * 1000).toDateString() === new Date(Date.now()).toDateString() ? railTime.format(time * 1000) : cardDate(time);
  // Start counts from the tap, or from when the upgrade could first have begun: its builder
  // was free and the level and buildings it needs were done.
  const startPlanned = () => localStorage.getItem("cr.startAt") === "planned";
  function startTime(r, next, lane) {
    const stamp = current().timestamp, now = Math.max(Math.floor(Date.now() / 1000), stamp);
    const tapped = { start: now, seconds: next.cost.seconds };
    if (!startPlanned()) return tapped;
    const only = goals().filter(g => g.i === next.i).map(g => ({ ...g, lane }));
    forecast(visible(), only, Math.min(now, Math.max(r.end, stamp)));
    const [g] = only;
    return g?.start < now ? { start: g.start, seconds: g.cost.seconds, early: true } : tapped;
  }
  // A free builder's next upgrade can still wait for its previous level or a building it needs.
  function waitFoot(next) {
    const needs = [{ id: next.id, level: next.target - 1 }, ...M.needs(catalog, next)];
    const on = overviewBoard.lanes.flatMap(l => l.jobs).find(j => j.end === next.start && needs.some(n => n.id === j.r.id && n.level && j.target >= n.level));
    const time = clockDate(next.start);
    return on ? `<div class="vp-job-foot" title="${esc(`${next.r.name} ${next.target} needs ${on.r.name} level ${on.target}`)}"><span>${esc(on.r.name)}</span><span>&nbsp;${on.target} at ${esc(time)}</span></div>`
      : `<div class="vp-job-foot">Can start ${esc(time)}</div>`;
  }
  // Exports leave out whoever has nothing running. They keep a card with the last upgrade
  // they finished, as long as something is planned for them or could be.
  function idleJobs(schedule) {
    const built = (id, level = 1) => rows.find(r => r.id === id && r.builder === builder && r.level >= level);
    const huts = built(1000015) || M.item(catalog, 1000015, false, 1, 1);
    const places = new Map([...Array.from({ length: schedule.count }, (_, i) => ["Builder " + (i + 1), huts]),
      ...(builder ? [["Star Lab", built(1000046)]] : [["Laboratory", built(1000007)], ["Pet House", built(1000068)]])]);
    const possible = new Set(schedule.options.filter(p => catalog[p.r.id]?.levels[p.level + 1]?.seconds > 0 &&
      M.needs(catalog, { id: p.r.id, builder, target: p.level + 1 }).every(n => built(n.id, n.level))).map(p => B.track(p.r)));
    const idle = [...places].filter(([worker, place]) => place && !schedule.timers.some(r => r.worker === worker) &&
      (F.following(schedule, { worker }) || possible.has(worker.replace(/ \d$/, ""))));
    if (!idle.length) return [];
    const past = laneHistory(finishedSoFar(schedule.timers).list, schedule);
    return idle.map(([worker, place]) => {
      const last = past.get(worker)?.at(-1)?.e;
      // An export can be a few seconds ahead of this device's clock.
      const end = Math.min(last?.end || 0, schedule.now);
      return { ...(last ? { ...entryItem(last), level: last.target - 1 } : { place }), worker, idle: true, end, workEnd: end };
    });
  }
  function lookAhead(list, upcoming) {
    overviewBoard = forecast(list, upcoming);
    overviewBoard.timers.sort((a,b) => a.end - b.end);
    overviewBoard.cards = [...overviewBoard.timers, ...idleJobs(overviewBoard)].sort((a,b) => a.end - b.end);
  }
  // One builder: the upgrade it is on, the one planned after it, and when it is free.
  function jobCard(r) {
    const { now } = overviewBoard, start = r.startedAt || current().timestamp;
    // Exports don't say when it started. Its price around then gives the length it probably had.
    const length = at => price(catalog[r.id]?.levels[r.level + 1], r.category, at)?.seconds, about = r.startedAt ? 0 : length(start);
    const duration = about && length(r.workEnd - about);
    const next = nextJob(r), ready = r.end <= now, i = overviewBoard.cards.indexOf(r);
    const waiting = ready && next && next.start > now;
    // The price sits under the next upgrade, then moves onto Start once it can begin.
    const startable = ready && next && !waiting, cost = next?.cost?.costs?.length ? gameCost(next.cost) : "";
    const plan = (label, cls) => `<button type="button" class="${cls}" data-plan-next="${i}" aria-label="Plan the next upgrade for ${esc(r.worker || "this builder")}">${label}</button>`;
    const foot = !ready ? `<div class="vp-job-foot" title="${dates(r.end)}">${esc(cardDate(r.end))}</div>`
      : waiting ? waitFoot(next)
      : next ? `<button type="button" class="vp-job-foot vp-job-go" data-v="start" data-i="${i}" aria-label="Start ${esc([next.r.name, ...(next.cost?.costs || []).map(([k, n]) => `${fmt(n)} ${k}`)].join(", "))}"><span>Start${cost ? "" : ` ${esc(next.r.name)}`}</span>${cost}</button>`
      : plan("<span>Plan next upgrade</span>", "vp-job-foot vp-job-go");
    return `<article class="vp-timer vp-job-card" data-timer-end="${r.end}" data-duration="${Math.max(duration || 0, r.workEnd - start, 1)}"
        data-work-start="${start}" data-work-end="${r.workEnd}" data-category="${esc(r.category || "")}" ${ready ? "data-free" : ""} ${waiting ? `data-wait="${next.start}"` : ""}>
      <div class="vp-job-head"><strong class="vp-time-left" data-end="${r.end}"></strong>${r.worker ? `<span class="vp-job-who">${esc(r.worker)}</span>` : ""}</div>
      <div class="vp-job-flow">
        ${r.place ? `<div class="vp-job-now" title="${esc(r.worker)} is free"><span class="vp-art">${img(r.place.image, "", "vp-art-image")}</span><small>Free</small></div>`
          : `<div class="vp-job-now" title="${esc(r.name)} → ${r.level + 1}">${artwork(r, ready ? r.level + 1 : r.level, false)}<small>${name(r)}</small></div>`}
        ${chevron}
        ${next ? `<div class="vp-job-next" title="Next: ${esc(next.r.name)} → ${next.target}">${artwork(next.r, next.target - 1, false)}<small>${name(next.r)}</small>${startable ? "" : cost}</div>`
          : `<div class="vp-job-next">${plan('<b aria-hidden="true">+</b><small>Plan next</small>', "vp-job-plan")}</div>`}
      </div>
      ${foot}
      <progress max="1" value="0" aria-label="${esc(r.name || r.worker)} upgrade progress"></progress>
    </article>`;
  }
  function timerCard(items, cooldown = false) {
    if (!items.length) return "";
    const card = cooldown ? cooldownCard : jobCard;
    function cooldownCard(r) {
      const end = r.end || 0,
        total = Math.max(r.duration || 0, end - current().timestamp, 1);
      return `<article class="vp-timer" data-timer-end="${end}" data-duration="${total}" data-cooldown="true">
        <div class="vp-timer-top">${icon(r)}<div><strong>${name(r)}</strong><small>Lv ${r.level || 1}</small></div></div>
        <strong class="vp-time-left" data-end="${end}"></strong>
        <small class="vp-timer-date" title="${dates(end)}">${r.end ? finishDate.format(end * 1000) : "No cooldown"}</small>
        <progress max="1" value="0" aria-label="${esc(r.name)} cooldown progress"></progress>
      </article>`;
    }
    const crew = r => r.place ? r.worker.startsWith("Builder") : B.track(r) === "Builder";
    const workers = items.filter(crew), research = items.filter(r => !crew(r));
    return `<section class="vp-panel vp-timers" data-timers="${cooldown ? "cooldowns" : "upgrades"}">${heading(cooldown ? "Cooldowns" : "Upgrades in progress", counter(cooldown ? items : items.filter(r => r.end > overviewBoard.now)))}
      ${cooldown ? `<div class="vp-timer-grid">${items.map(card).join("")}</div>` :
        `<div class="vp-timer-grid vp-builders">${workers.map(card).join("")}</div>${research.length ? `<div class="vp-timer-grid vp-research">${research.sort((a,b) => Number(a.worker === "Pet House") - Number(b.worker === "Pet House")).map(card).join("")}</div>` : ""}`}
      ${note(cooldown ? "Availability estimated from your last export. Import again to confirm." : "Expected times from your last export, scheduled boosts and upgrades you started here. Import again to confirm.")}</section>`;
  }
  function cooldowns(list) {
    const raw = current();
    const items = [];
    const helpers = new Set((raw.helpers || []).map(r => r.data));
    for (const r of list) {
      if (helpers.has(r.id)) items.push({ ...r, end: Math.max(0, ...r.cooldowns, r.end || 0), duration: 23 * 3600 });
      else for (const end of r.cooldowns) items.push({ ...r, end, duration: end - raw.timestamp });
    }
    for (const [field, end] of M.cooldowns(raw.boosts, raw.timestamp)) {
      if (field.startsWith("clocktower") !== builder) continue;
      const label = field.split("_")[0];
      const name = label === "clocktower" ? "Clock Tower" : label.charAt(0).toUpperCase() + label.slice(1);
      const unit = list.find((r) => r.name === name);
      items.push({ ...unit, name, end, duration: label === "clocktower" ? 22 * 3600 : end - raw.timestamp });
    }
    return items;
  }
  const counter = (list) => `<em>${list.length}</em>`;
  function nextUpgrade(timers) {
    const next = timers.find((r) => r.end > Date.now() / 1000);
    if (!next) return timers.length ? "Upgrades expected ready" : "No active upgrade timers";
    return `Next up &nbsp; <b>${esc(next.name)}</b> <strong data-end="${next.end}"></strong>`;
  }
  const emptyPlan = () => '<div class="vp-empty">No upgrades queued.<a href="#/village/plan/edit" data-add>Add upgrades →</a></div>';
  const forecast = (list, upcoming, now = Math.floor(Date.now() / 1000), plan = active.plan) => F.schedule({
    raw: current(), rows, plan, boosts: active.boosts, builder, catalog,
    costAt: (g, start) => price(catalog[g.id]?.levels[g.target], g.r.category, start),
  }, list, upcoming, now);
  function overview() {
    const list = visible(),
      hall = list.find((r) => r.id === (builder ? 1000034 : 1000001));
    if (!hall) return note("No Builder Base in this export.");
    const known = list.filter((r) => r.cap),
      max = sum(known.filter((r) => r.level >= r.cap));
    const upcoming = goals();
    lookAhead(list, upcoming);
    const { timers, cards } = overviewBoard;
    const equipment = B.equipment(upcoming), grouped = new Set(equipment.flatMap(c => c.indices)),
      planned = [...upcoming.filter(g => g.start && !grouped.has(g.i)),
        ...equipment.map(c => ({ ...c, start: upcoming.find(g => g.i === c.indices[0]).start }))]
        .sort((a,b) => a.start - b.start);
    const queue = `<section class="vp-panel vp-up-next">${heading("Up next", counter(planned) + '<a href="#/village/plan">My plan →</a>')}
      ${planned.slice(0, 3).map(g => g.indices ? equipmentRow(g) : goalRow(g)).join("") || emptyPlan()}</section>`;
    return `<section class="vp-hero">
      <div><small>${active.tag === "#DEMO" ? title() : `<button type="button" data-rename title="${active.name ? `${esc(active.tag)} · Change nickname` : "Add a nickname"}">${esc(title())}${pencil}</button>`} &nbsp; / &nbsp; ${builder ? "Builder Base" : "Home Village"}</small>
        <h1>${esc(hall.name)} ${hall.level}</h1>
        <p id="vp-next">${nextUpgrade(timers)}</p>
        <a href="#/village/plan/edit" data-add>Add upgrades →</a>
      </div>
      <span class="vp-portrait">${hall.image ? img(hall.image, "", "lv") : ""}<img src="crest.svg" alt=""></span>
    </section>
    <div class="vp-columns">
      <div>${timerCard(cards) || queue}${salePanel(upcoming)}${boostPanel(overviewBoard)}${goldPassPanel()}${timerCard(cooldowns(list), true)}</div>
      <div>${cards.length ? queue : ""}
        <section class="vp-panel">${heading("Level progress", `<small>${max} / ${sum(known)} at cap</small>`)}
          ${[...new Set(known.map((r) => r.group))].map((k) => {
            const items = known.filter((r) => r.group === k),
              done = sum(items.filter((r) => r.level >= r.cap));
            return `<button class="vp-meter" data-group="${esc(k)}"><span>${esc(k)}</span><small>${done} / ${sum(items)}</small><progress aria-label="${esc(k)} at cap" max="${sum(items)}" value="${done}"></progress></button>`;
          }).join("")}
          ${note("Owned copies at their current hall cap. Tap one to add its upgrades.")}
        </section>
      </div>
    </div>`;
  }
  const goals = (plan = active.plan) => F.goals(rows, plan, builder, catalog, (level, category) => price(level, category, null));
  const shortDate = (time) => finishDate.format(time * 1000);
  const railDate = new Intl.DateTimeFormat(undefined, {month: "short", day: "numeric"});
  const railWeekday = new Intl.DateTimeFormat(undefined, {weekday: "short"});
  const railTime = new Intl.DateTimeFormat(undefined, {hour: "numeric", minute: "2-digit"});
  const compactTime = (seconds) => fmtDuration(seconds).split(" ").slice(0, 2).join(" ");
  const laneOptions = (value) => '<option value="0">Auto</option>' +
    Array.from({ length: board.count }, (_, i) =>
      `<option value="${i+1}" ${value === i+1 ? "selected" : ""}>Builder ${i+1}</option>`
    ).join("");
  const isMerge = g => g.target === 1 && g.r.merge;
  function planWarning(g) {
    const merges = (g.mergeWarnings || []).map(({ id, level, count, geared, available }) =>
      `Needs ${count} level ${level} ${geared ? "geared-up " : geared === false ? "non-geared " : ""}${catalog[id].name}${count > 1 ? "s" : ""} (${available} ready at start)`);
    const halls = g.hallWarnings || [], unit = id => catalog[id].name.split("/")[0];
    const build = halls.filter(n => n.count).map(n => unit(n.id) + (n.count > 1 ? ` ×${n.count}` : ""));
    const levels = [...halls.filter(n => n.level), ...(g.missing || [])].map(n => `${unit(n.id)} level ${n.level}`);
    return [...merges, build.length && `Place first: ${build.join(", ")}`, levels.length && `Needs ${levels.join(" and ")} first`]
      .filter(Boolean).join(" · ");
  }
  // What a bar or row shows for upgrades grouped together: the first level to the last, with
  // their costs and warnings summed up. The lowest level can already be `running`; its cost is paid.
  function barOf(steps) {
    if (steps.length === 1) return { ...steps[0], steps };
    const running = steps[0].live ? steps[0] : null, planned = running ? steps.slice(1) : steps;
    const [first] = planned, last = steps.at(-1), { start } = steps[0];
    const costs = new Map(), from = new Map();
    for (const { cost } of planned) {
      for (const [k, n] of cost.costs) costs.set(k, (costs.get(k) || 0) + n);
      for (const label of cost.from) from.set(label, (from.get(label) || 0) + 1);
    }
    const cost = { costs: [...costs], from: [...from].map(([label, n]) => n < planned.length ? `${label} on ${n} of ${planned.length}` : label) };
    // Each building once, at the highest level or count any of the levels asks for.
    const most = key => [...steps.flatMap(g => g[key] || []).reduce((all, n) => {
      const id = n.id + (n.level ? "-level" : ""), prior = all.get(id);
      return !prior || (n.level || n.count) > (prior.level || prior.count) ? all.set(id, n) : all;
    }, new Map()).values()];
    return { ...first, steps, running, start, target: last.target, end: last.end, hallWarnings: most("hallWarnings"), missing: most("missing"),
      cost: { ...cost, text: [...cost.costs.map(([k, n]) => fmt(n) + " " + k), last.end ? fmtDuration(last.end - start) || "Instant" : "", ...cost.from].filter(Boolean).join(" · ") } };
  }
  const levelRange = steps => `level${steps.length > 1 ? "s" : ""} ${steps[0].target}${steps.length > 1 ? "–" + steps.at(-1).target : ""}`;
  function goalRow(g, editable = false) {
    const when = g.start && g.end > g.start ? `${shortDate(g.start)} – ${shortDate(g.end)}` : g.blocked || g.worker || g.status;
    const warning = planWarning(g);
    const jump = editable && (g.blocked || warning && g.end > g.start);
    return `<div class="vp-row ${warning ? "vp-merge-warning" : ""}">${icon(g.r)}
      <div><strong>${isMerge(g) ? "Merge " : ""}${jump ? esc(g.r.name) : name(g.r)} → ${g.target}</strong>
        <small>${esc(when)}</small>
        ${warning ? `<small class="vp-warning">⚠ ${esc(warning)}</small>` : ""}
        ${g.status === "Planned" ? `<small>${esc(g.cost?.text || "Cost unavailable")}</small>` : ""}
        ${jump ? `<button data-show-goal="${g.i}" aria-label="Show ${esc(g.r.name)} level ${g.target} on the timeline">Show on timeline ›</button>` : ""}</div>
      ${editable ? button("remove", "Remove", g.i) : ""}</div>`;
  }
  function gearQueue() {
    const cards = board.cards;
    if (!cards.length) return "";
    return `<section class="vp-panel">${heading("Equipment", counter(cards))}
      ${cards.map((c,i) => {
        const label = `${c.r.name} · Lv ${c.from} → ${c.to}`;
        const later = active.plan.some(g => g.id === c.r.id && g.builder === c.r.builder && g.target > c.to);
        const extend = !later && c.to < topLevel(c.r) && catalog[c.r.id]?.levels[c.to+1];
        return `<div class="vp-row vp-job" data-card="${i}">
          <button class="vp-gear" data-drag="${c.indices[0]}" aria-label="${esc(label)}" title="Hold to move or use the up and down keys">
            ${icon(c.r)}<span><strong>${esc(c.r.name)}</strong> <span class="vp-range">Lv ${c.from} → ${c.to}</span>
            ${oreCost(c.costs)}${c.warning ? `<small class="vp-warning">⚠ ${esc(c.warning)}</small>` : ""}</span>
          </button><span class="vp-equipment-controls">
          <button data-v="gear-minus" data-i="${i}" aria-label="Subtract one ${esc(c.r.name)} level" title="${later ? "Adjust the later levels of this equipment first" : "Subtract one level"}" ${later ? "disabled" : ""}>−</button>
          <button data-v="gear-plus" data-i="${i}" aria-label="Add one ${esc(c.r.name)} level" title="${later ? "Later levels are already queued" : c.to >= topLevel(c.r) ? "At hall maximum" : "Add one level"}" ${extend ? "" : "disabled"}>+</button>
          <button data-v="remove" data-i="${c.indices[0]}" aria-label="Remove ${esc(c.r.name)} from plan" title="Remove from plan">×</button></span></div>`;
      }).join("")}
      ${cards.length > 1 ? note("Hold for 0.5 s to reorder equipment, or use ↑ and ↓ when focused.") : ""}</section>`;
  }
  const oreCost = costs => `<span class="vp-ores">${gameCost({ costs: [...costs] }, fmt)}</span>`;
  function equipmentRow(c) {
    return `<div class="vp-row vp-equipment-summary">${icon(c.r)}<div><strong>${name(c.r)}</strong>
      <span class="vp-range">Lv ${c.from} → ${c.to}</span>
      ${oreCost(c.costs)}</div></div>`;
  }
  const optionKey = (p) => `${p.r.id}-${p.level}${p.r.purchase && p.level > 0 ? "-new" : ""}`;
  const purchaseGroup = "New";
  // Picker filters: a few main groups, each split into its Reference categories.
  const pickerGroups = [
    ["Buildings", ["defenses", "traps", "army", "resource", "walls", "townhall", "crafted", "supercharge", "helpers",
      "bbdefenses", "bbtraps", "bbbuildings", "bbwalls"]],
    ["Lab", ["elixir", "dark", "super", "espells", "dspells", "siege", "squads", "bbtroops"]],
    ["Heroes", ["heroes", "equip", "pets", "bbheroes"]],
  ];
  const pickerOrder = pickerGroups.flatMap(([, ids]) => ids);
  const subLabels = { army: "Army", resource: "Resource", crafted: "Crafted", siege: "Sieges", equip: "Equipment",
    bbbuildings: "Buildings", bbdefenses: "Defenses", bbtraps: "Traps", bbwalls: "Walls", bbtroops: "Troops", bbheroes: "Heroes" };
  // Shield Brooch has no Reference category yet; file it with the other equipment.
  const categoryOf = r => r.category || (r.group === "Hero Equipment" ? "equip" : "");
  const topGroup = r => pickerGroups.find(([, ids]) => ids.includes(categoryOf(r)))?.[0] || "Buildings";
  const subRank = r => { const at = pickerOrder.indexOf(categoryOf(r)); return at < 0 ? pickerOrder.length : at; };
  const subKey = r => categoryOf(r) || r.group;
  const subLabel = r => subLabels[categoryOf(r)] || r.group;
  const topRank = p => pickerGroups.findIndex(([name]) => name === p.top);
  const byPickerOrder = (a,b) => topRank(a) - topRank(b) || subRank(a.r) - subRank(b.r) ||
    a.r.group.localeCompare(b.r.group) || a.r.name.localeCompare(b.r.name) || a.level - b.level;
  // planNext: open the picker once Edit plan is on screen, for a builder or one category.
  // reopen: whose details to show again after its levels were linked or taken apart.
  // spot: where the picker's upgrades go, if not simply to the end of the plan. `lane` is a builder.
  // `worker` with `at` is a place in that row, right before or `after` the upgrade `at` names.
  let showUnavailable = false, spot = null, planNext = null, reopen = null;
  // The level last added stays chosen for the item's other copies.
  let keep = null;
  const picked = () => board.open.find((p) => optionKey(p) === choice);
  // The highest level that can be done now, with this hall, Laboratory and so on as they are.
  function reachable(p) {
    const stands = ({ id, level }) => {
      const own = rows.filter(r => r.id === id && r.level);
      return !own.length || own.some(r => r.level >= level);
    };
    let level = p.level;
    while (level < topLevel(p.r) && catalog[p.r.id].levels[level + 1] && !waitsFor(p.r, level + 1) &&
      M.needs(catalog, { id: p.r.id, builder, target: level + 1 }).every(stands)) level++;
    return level;
  }
  const isBuilderJob = p => B.track(p.r) === "Builder" && categoryOf(p.r) !== "equip";
  const goalKey = g => [g.id, g.target, g.quantity].join();
  // The bars on either side of the spot, null at the ends of a row.
  function gap() {
    if (!spot?.at) return null;
    for (const lane of board.lanes) {
      const i = lane.bars.findIndex(b => b.steps.some(s => goalKey(s) === spot.at));
      if (i >= 0) return { lane, prev: lane.bars[spot.after ? i : i - 1] || null, next: lane.bars[spot.after ? i + 1 : i] || null };
    }
    return null;
  }
  const where = ({ prev, next }) => spot.after ? `after ${prev.r.name} ${prev.target}` : `before ${next.r.name} ${next.target}`;
  // Only upgrades with a timer can go between others, each kind in its own row.
  const inRow = p => !spot?.at || (spot.lane ? isBuilderJob(p) : B.track(p.r) === spot.worker) &&
    Object.values(catalog[p.r.id].levels).some(l => l.seconds > 0);
  // When the copy, the hall and the buildings an option needs are ready, as far as the plan knows.
  function readyAt(p) {
    const reached = ({ id, level }) => visible().some(r => r.id === id && r.level >= level) ? 0
      : (board.timers.find(r => r.id === id && r.level + 1 >= level) || board.planned.find(g => g.id === id && g.target === level))?.end || 0;
    return Math.max(p.after ? p.after.end ?? Infinity : p.ready, ...[...(p.r.hall ? [{ id: M.hallId(builder), level: p.r.hall }] : []),
      ...M.needs(catalog, { id: p.r.id, builder, target: p.level + 1 })].map(reached));
  }
  function pickLabel(p) {
    const state = p.unavailable || (p.gate ? `After ${hallTag(p.gate)}` : p.after ? `Queued to ${p.level}` : p.ready ? "After timer" :
      p.r.purchase ? p.r.merge ? "Merge" : "New purchase" : "");
    // A card may also have levels or extra copies beyond today's cap.
    const later = !p.unavailable && !p.gate && topLevel(p.r) > p.r.cap && waitsFor(p.r, p.r.cap + 1);
    const hint = p.extra?.length ? p.extra.join(" · ") : later ? `Lv ${p.r.cap + 1}${topLevel(p.r) > p.r.cap + 1 ? "+" : ""} after ${hallTag(later)}` : "";
    // An item waiting for a hall shows the level it will have and that hall's cap.
    const at = p.gate && !p.unavailable ? artwork({ ...p.r, cap: topLevel(p.r) }, p.level, true, p.count) : artwork(p.r, p.r.level, true, p.count);
    return `${at}<span class="vp-pick-name">${esc(p.r.name)}
      ${state ? `<small class="vp-pick-state${p.gate ? " vp-unlock" : ""}">${esc(state)}</small>` : ""}
      ${hint ? `<small class="vp-pick-state vp-unlock">${esc(hint)}</small>` : ""}</span>`;
  }
  function gatherChoices() {
    const choices = new Map(), late = new Map();
    const row = board.options.filter(inRow), by = gap()?.next?.start ?? Infinity;
    board.open = spot?.at ? row.map(p => ({ ...p, at: readyAt(p) })).sort((a, b) => a.at - b.at) : row;
    for (const p of board.open) {
      const key = optionKey(p), list = p.at > by ? late : choices;
      if (!list.has(key)) list.set(key, { ...p, gate: waitsFor(p.r, p.level + 1) });
      else {
        const card = list.get(key);
        card.count += p.count;
        if (p.r.hall && p.r.hall > (card.r.hall || 0)) (card.extra ||= []).push(`${p.count} after ${hallTag(p.r.hall)}`);
      }
    }
    const entry = r => searchEntry({ name: r.name, key: r.full, extra: r.group + " " + (r.hero || "") });
    board.choices = [...choices.values()].map(p => ({ ...p, top: topGroup(p.r), entry: entry(p.r) })).sort(byPickerOrder);
    // While the picker stays open it decides what comes after an upgrade with nothing left to add.
    if (!choices.has(choice) && !openPicker()) choice = board.choices.length ? optionKey(board.choices.find(p => !p.gate) || board.choices[0]) : "";
    // Owned items without level data (B.O.B's Hut, Helper Hut) have nothing to pick.
    const listed = r => Object.keys(catalog[r.id]?.levels || {}).length || catalog[r.id]?.note;
    // What isn't ready in time for the spot is only shown on request, or in a search.
    const waiting = [...late].filter(([key]) => !choices.has(key)).map(([, p]) => ({
      ...p, gate: 0, top: topGroup(p.r), entry: entry(p.r),
      unavailable: p.gate ? `After ${hallTag(p.gate)}` : Number.isFinite(p.at) ? `Ready ${railDate.format(p.at * 1000)}` : `Queued to ${p.level}`,
    }));
    board.displayChoices = [...board.choices, ...waiting, ...visible().filter(r => listed(r) && inRow({ r }) && ![...board.choices, ...waiting].some(p => p.r.id === r.id && p.r.level === r.level)).map(r => ({
      r, level: r.level, count: r.count, top: topGroup(r),
      unavailable: !r.cap ? "Level data pending" : r.level >= topLevel(r) ? "At cap" : `Queued to ${topLevel(r)}`,
      entry: entry(r),
    }))].sort(byPickerOrder);
  }
  // The foot of the picker holds the chosen upgrade and how far to take it.
  function drawFoot() {
    const foot = $("#vp-pick-foot"), p = board.choices.find(p => optionKey(p) === choice);
    foot.hidden = !p && !$(".vp-pick-note", picker).textContent;
    foot.innerHTML = "";
    // Choosing something else for you would make a second tap on Add queue it.
    if (!p) return void (foot.innerHTML = "<div><small>Choose another upgrade, or tap Done.</small></div>");
    const levels = [];
    for (let target = p.level + 1; target <= topLevel(p.r); target++) {
      if (!catalog[p.r.id].levels[target]) break;
      const action = target === 1 && p.r.purchase ? p.r.merge ? "Merge · " : "Place · " : "";
      const hall = waitsFor(p.r, target);
      levels.push(`<option value="${target}">${action}Lv ${target}${hall ? ` · after ${hallTag(hall)}` : ""}</option>`);
    }
    const most = reachable(p), last = p.level + levels.length;
    keepPictures(foot, `${artwork(p.r, p.level, false)}
      <div><strong>${esc(p.r.name)}</strong><span class="vp-cost-line"></span><small></small></div>
      <span class="vp-step"><button data-step="-1" aria-label="One level less">−</button>
        <span class="vp-over"><span aria-hidden="true"></span><select id="vp-through" aria-label="Last level to add">${levels.join("")}</select></span>
        <button data-step="1" aria-label="One level more">+</button>
        <button data-most="${most > p.level ? most : ""}" title="${most > p.level ? `Level ${most} is the highest you can do now` : "Nothing you can do right now"}">Max</button></span>
      ${button("queue", "Add", "", "vp-primary")}`);
    // A shop copy that is placed instantly starts at level 2, its first real upgrade.
    setThrough(keep?.id === p.r.id && keep.through > p.level ? Math.min(keep.through, last)
      : p.r.purchase && p.level === 0 && !p.r.merge && p.r.next.seconds === 0 && levels.length > 1 ? 2 : p.level + 1);
  }
  function setThrough(target) {
    const foot = $("#vp-pick-foot"), p = board.choices.find(p => optionKey(p) === choice), select = $("#vp-through");
    select.value = target;
    const costs = new Map();
    let seconds = 0;
    for (let level = p.level + 1; level <= target; level++) {
      const step = price(catalog[p.r.id].levels[level], p.r.category);
      seconds += step.seconds || 0;
      for (const [k, n] of step.costs) costs.set(k, (costs.get(k) || 0) + n);
    }
    const hall = waitsFor(p.r, target);
    $(".vp-over>span", foot).innerHTML = levelSquare(target, capColor(p.r, target), "Last level to add");
    $(".vp-cost-line", foot).innerHTML = gameCost({ costs: [...costs] });
    $("small", foot).textContent = [p.level === 0 && p.r.merge && "Merge", seconds ? compactTime(seconds) : "Instant", hall && `after ${hallTag(hall)}`,
      [spot?.lane && isBuilderJob(p) && `Builder ${spot.lane}`, gap() && where(gap())].filter(Boolean).join(", ")].filter(Boolean).join(" · ");
    $('[data-step="-1"]', foot).disabled = target <= p.level + 1;
    $('[data-step="1"]', foot).disabled = target >= +select.lastElementChild.value;
    const most = $("[data-most]", foot);
    most.disabled = !most.dataset.most || target === +most.dataset.most;
  }
  // Replace an element's contents but keep the pictures it already loaded, so they don't flash.
  function keepPictures(el, html) {
    const next = document.createElement("div"), loaded = new Map();
    next.innerHTML = html;
    for (const image of el.querySelectorAll("img")) loaded.set(image.src, [...(loaded.get(image.src) || []), image]);
    for (const image of next.querySelectorAll("img")) {
      const old = loaded.get(image.src)?.pop();
      if (!old) continue;
      old.className = image.className;
      image.replaceWith(old);
    }
    el.replaceChildren(...next.childNodes);
  }
  function dialog(title, body) {
    const box = document.createElement("dialog");
    box.className = "vp-dialog";
    box.setAttribute("aria-labelledby","vp-dialog-title");
    box.innerHTML = `<div class="vp-title"><h2 id="vp-dialog-title">${title}</h2><button aria-label="Close">×</button></div>${body}`;
    $(".vp").append(box);
    $(".vp-title button",box).onclick = () => box.close();
    box.onclose = () => box.remove();
    box.showModal();
    return box;
  }
  function rename() {
    const box = dialog("Village nickname", `<form class="vp-event-form"><label>Nickname<input name="name" maxlength="${M.nameLimit}" autocomplete="off" value="${esc(active.name || "")}" placeholder="${esc(active.tag)}" autofocus></label>
      ${note("The game’s export only has your player tag, so you can type your village’s name here. Leave it empty to show the tag.")}
      <div class="vp-buttons"><button class="vp-primary">Save</button></div></form>`);
    const field = $("input", box);
    field.select();
    $("form", box).onsubmit = e => {
      e.preventDefault();
      box.close();
      if (M.checkName(field.value) !== (active.name || "")) run(() => save({ ...active, name: field.value }));
    };
  }
  // Stays open while upgrades are added. Each one is saved at once, so Done only closes it.
  function chooseUpgrade(top = "", category = "", reveal = false) {
    let all, tops;
    keep = null;
    function gather() {
      all = board.displayChoices;
      const hasPurchases = all.some(p => p.r.purchase && !p.unavailable);
      const groups = pickerGroups.map(([name]) => name).filter(name => all.some(p => p.top === name));
      // One group on its own, as when inserting in the Laboratory, is everything there is.
      tops = [...(groups.length === 1 ? [] : ["All"]), ...groups, ...(hasPurchases ? [purchaseGroup] : [])];
    }
    gather();
    const topLabel = name => name === "Lab" && builder ? "Star Lab" : name;
    const box = picker = dialog("Add upgrades", `<input type="search" id="vp-find" maxlength="60" placeholder="Search upgrades · aq, edrag, axe…" aria-label="Search upgrades" autofocus>
      <div class="vp-groups"></div>
      <div class="vp-groups vp-subgroups" hidden></div>
      <div class="vp-card-tools">${levelLegend()}${columnControl()}</div><div class="vp-options"></div>
      <div class="vp-pick-note" role="status"></div><div id="vp-pick-foot" hidden></div>`);
    box.onclose = () => {
      box.remove();
      if (picker !== box) return;
      picker = null;
      const inserted = spot?.at && box.added;
      spot = null;
      if (!inserted || !$(".vp-scroll")) return;
      // The last upgrade inserted is selected. Bring it into view.
      const scroll = $(".vp-scroll"), bar = $(".vp-block[aria-pressed=true]", scroll);
      if (bar && (bar.offsetLeft < scroll.scrollLeft - 30 || bar.offsetLeft > scroll.scrollLeft + scroll.clientWidth - 160))
        scroll.scrollLeft = Math.max(0, bar.offsetLeft - 60);
    };
    const field = $("#vp-find",box), results = $(".vp-options",box), subs = $(".vp-subgroups",box);
    // Search shares the title row with Done; the title stays for screen readers.
    const done = $(".vp-title button",box);
    done.className = "vp-pick-done";
    done.textContent = "Done";
    done.removeAttribute("aria-label");
    $(".vp-title h2",box).classList.add("vp-sr");
    $(".vp-title",box).insertBefore(field, done);
    let current = tops.includes(top) ? top : tops[0], sub = category;
    applyColumns(results);
    // Lab and pet work can't go to the builder being added to.
    function drawTops() {
      const row = $(".vp-groups",box);
      row.hidden = tops.length < 2;
      row.innerHTML = tops.map(k => `<button data-group-filter="${esc(k)}">${esc(topLabel(k))}</button>`).join("");
    }
    drawTops();
    const suits = p => !spot?.lane || isBuilderJob(p);
    if (picked() && !suits(picked())) choice = "";
    function showSubs() {
      const seen = new Map();
      for (const p of all) if (p.top === current && !seen.has(subKey(p.r))) seen.set(subKey(p.r), subLabel(p.r));
      subs.hidden = seen.size < 2 || current === "All" || current === purchaseGroup;
      subs.innerHTML = subs.hidden ? "" : [...seen].map(([key, label]) =>
        `<button data-sub-filter="${esc(key)}" aria-pressed="${key === sub}">${esc(label)}</button>`).join("");
    }
    // `added`: something was just queued, so keep the view where it was.
    function filterOptions(added = false) {
      const tokens = searchTokens(field.value);
      const showPurchases = current === purchaseGroup;
      let matches = all.filter(p => showPurchases ? p.r.purchase :
        current === "All" || p.top === current && (!sub || subKey(p.r) === sub));
      if (tokens.length) {
        const scores = matches.map(p => ({ p, score: searchScore(p.entry,tokens) }));
        const threshold = scores.some(x => x.score >= 60) ? 50 : 1;
        matches = scores.filter(x => x.score >= threshold).sort((a,b) => b.score-a.score).map(x => x.p);
      }
      for (const b of box.querySelectorAll("[data-group-filter]"))
        b.setAttribute("aria-pressed", b.dataset.groupFilter === current);
      showSubs();
      // Maxed and fully queued copies stay out of the way until asked for; a search shows them.
      const hidden = tokens.length ? 0 : matches.filter(p => p.unavailable).length;
      if (hidden && !showUnavailable) matches = matches.filter(p => !p.unavailable);
      // Keep the chosen upgrade among the ones on show.
      const open = matches.filter(p => !p.unavailable);
      if (!open.some(p => optionKey(p) === choice)) choice = open.length && !added ? optionKey(open.find(suits) || open[0]) : "";
      const toggle = hidden ? `<button class="vp-show-unavailable" data-show-unavailable>${showUnavailable ? "Hide" : "Show"} ${hidden} ${spot?.at ? "that can’t go here" : "maxed or queued"}</button>` : "";
      const top = results.scrollTop, rails = new Map([...results.querySelectorAll(".vp-hero-rail")].map(el => [el.ariaLabel, el.scrollLeft]));
      keepPictures(results, (cardGroups(matches, (p, placement) => `<button class="vp-pick-card" data-option="${optionKey(p)}" aria-pressed="${choice === optionKey(p)}" ${placement} ${p.unavailable ? "disabled" : ""}>${pickLabel(p)}</button>`,
        p => showPurchases ? purchaseGroup : p.r.group,
        !tokens.length) || note(spot?.at ? `Nothing ${tokens.length ? "matching" : "else"} can go here.` : hidden ? "Everything here is maxed or queued." : "No matching upgrades at this hall level.")) + toggle);
      results.scrollTop = added ? top : 0;
      if (added) for (const el of results.querySelectorAll(".vp-hero-rail")) el.scrollLeft = rails.get(el.ariaLabel) || 0;
      drawFoot();
    }
    // Called after the page behind has caught up with an added upgrade.
    box.update = () => {
      const before = tops.join();
      gather();
      if (tops.join() !== before) drawTops();
      if (!tops.includes(current)) { current = tops[0]; sub = ""; }
      filterOptions(true);
      ($("[data-v=queue]",box) || done).focus({ preventScroll: true });
    };
    field.oninput = () => { current = tops[0]; sub = ""; filterOptions(); };
    // Without preventDefault the same press could also tap Add.
    field.onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); $("[data-v=queue]",box)?.focus(); } };
    box.onchange = e => { if (e.target.id === "vp-through") setThrough(+e.target.value); };
    box.onclick = e => {
      const b = e.target.closest("button");
      if (b?.dataset.groupFilter) {
        current = b.dataset.groupFilter;
        sub = "";
        field.value = "";
        filterOptions();
      } else if (b?.dataset.subFilter) {
        sub = sub === b.dataset.subFilter ? "" : b.dataset.subFilter;
        filterOptions();
      } else if (b?.hasAttribute("data-show-unavailable")) {
        showUnavailable = !showUnavailable;
        const top = results.scrollTop;
        filterOptions();
        results.scrollTop = showUnavailable ? top : 0;
      } else if (b?.dataset.option && !b.disabled) {
        choice = b.dataset.option;
        for (const card of results.querySelectorAll("[data-option]")) card.setAttribute("aria-pressed", card === b);
        drawFoot();
      } else if (b?.dataset.step) setThrough(+$("#vp-through").value + +b.dataset.step);
      else if (b?.dataset.most) setThrough(+b.dataset.most);
    };
    filterOptions();
    if (reveal) $("[data-option][aria-pressed=true]",results)?.scrollIntoView({ block: "center" });
  }
  const repeatNames = { once: "Once", daily: "Daily", "23h": "Every 23 hours" };
  function schedulePanel(key, title, count, add, body, status = "") {
    return `<section class="vp-panel vp-schedule vp-${key}">
      <button type="button" class="vp-plus" data-${key === "boosts" ? "boost" : key}="-1">${add}</button>
      <details data-schedule="${key}" ${openSchedules.has(key) ? "open" : ""}>
        <summary><strong>${title}${count ? ` (${count})` : ""}</strong>${status ? `<small>${status}</small>` : ""}</summary>
        ${body}
      </details></section>`;
  }
  function boostPanel(schedule) {
    const entries = (active.boosts || []).map((b,i) => ({ ...b, i }))
      .filter(b => Boolean(M.boostTypes[b.type].base) === builder);
    const body = entries.map(b => {
      const next = schedule.uses.get(b.i);
      const timing = b.repeat === "daily"
        ? `Daily at ${new Intl.DateTimeFormat(undefined, { timeZone: b.zone, hour: "numeric", minute: "2-digit" }).format(b.start * 1000)} · ${b.zone}`
        : b.repeat === "23h" ? repeatNames[b.repeat] : shortDate(b.start);
      const detail = b.repeat === "once" ? timing : `${timing} · ${next ? "Next " + shortDate(next) : "Starts " + shortDate(b.start)}`;
      return `<div class="vp-line"><span><strong>${M.boostTypes[b.type].name}${b.count > 1 ? " ×" + b.count : ""}</strong><small>${esc(detail)}</small></span>
        <button type="button" data-boost="${b.i}" aria-label="Edit ${M.boostTypes[b.type].name}">Edit</button></div>`;
    }).join("") || note(builder ? "Schedule Clock Tower boosts and potions." : "Schedule Builder, Research or Pet Potions.");
    return schedulePanel("boosts", "Boosts", entries.length, "+ Boost", body);
  }
  function editBoost(i) {
    const boosts = [...(active.boosts || [])], entry = boosts[i];
    const now = Math.floor(Date.now() / 1000), ready = F.towerReady(current());
    const zone = entry?.zone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    const tower = visible().find(r => r.id === 1000039)?.level;
    const types = Object.entries(M.boostTypes).filter(([key, type]) =>
      Boolean(type.base) === builder && (key !== "tower" || tower || entry?.type === key));
    const date = B.localTime(entry?.start || Math.ceil(Math.max(now, builder ? ready : 0) / 60) * 60, zone);
    const box = dialog(entry ? "Edit boost" : "Schedule boost", `<form class="vp-event-form vp-boost-form">
      <label>Boost<select name="type">${types.map(([key,type]) =>
        `<option value="${key}" ${entry?.type === key ? "selected" : ""}>${type.name}</option>`).join("")}</select></label>
      <div class="vp-dates">
        <label>First use<select name="when"><option value="now">Now</option><option value="scheduled" ${entry ? "selected" : ""}>Choose date and time</option></select></label>
        <label>Repeat<select name="repeat">${Object.entries(repeatNames).map(([key,label]) =>
          `<option value="${key}" ${entry?.repeat === key ? "selected" : ""}>${label}</option>`).join("")}</select></label>
      </div>
      <label data-boost-start>Start date and time<input type="datetime-local" name="start" required value="${date}"><small>${esc(zone)}</small></label>
      <label data-boost-count>Potions per use<input type="number" name="count" min="1" max="${M.potionLimit}" required value="${entry?.count || 1}"></label>
      <p class="vp-muted" data-boost-hint></p><p role="alert" class="vp-warning" data-boost-error hidden></p>
      <div class="vp-buttons">${entry ? '<button type="button" class="vp-danger">Delete</button>' : ""}
        <button class="vp-primary">Save boost</button></div></form>`);
    const form = $("form", box), fields = form.elements;
    const input = key => fields.namedItem(key);
    const refresh = () => {
      const type = M.boostTypes[input("type").value], free = !type.seconds;
      const start = input("start"), count = input("count"), when = input("when");
      when.options[0].disabled = free && ready > Date.now() / 1000;
      if (when.options[0].disabled) when.value = "scheduled";
      start.disabled = when.value === "now";
      $("[data-boost-start]",form).hidden = start.disabled;
      count.disabled = free;
      $("[data-boost-count]",form).hidden = free;
      $("[data-boost-hint]",form).textContent = free
        ? `×10 for ${(12 + 2 * tower)} min at level ${tower}. ${ready > now ? "Available " + shortDate(ready) + ". " : ""}Scheduled uses follow the Clock Tower cooldown.`
        : `×${type.rate} for ${type.seconds / 60} min per potion. Extra potions extend the duration.`;
    };
    form.onchange = e => {
      if (!entry && e.target === input("repeat") && input("repeat").value === "daily") {
        const local = B.localTime(Math.floor(Date.now() / 1000), zone);
        const morning = new Date(local.slice(0,10) + "T07:00Z");
        if (local.slice(11) >= "07:00") morning.setUTCDate(morning.getUTCDate() + 1);
        input("start").value = morning.toISOString().slice(0,16);
        input("when").value = "scheduled";
      }
      $("[data-boost-error]",form).hidden = true;
      refresh();
    };
    const commit = () => {
      box.close();
      run(async () => {
        await save({ ...active, boosts });
        if (!entry) openSchedules.add("boosts");
      });
    };
    if (entry) $(".vp-danger",form).onclick = () => { boosts.splice(i,1); commit(); };
    form.onsubmit = e => {
      e.preventDefault();
      const type = input("type").value, repeat = input("repeat").value, free = type === "tower";
      const start = input("when").value === "now" ? Math.floor(Date.now() / 1000)
        : entry && input("start").value === date ? entry.start : B.parseLocal(input("start").value, zone);
      const index = entry ? i : boosts.length;
      const next = { type, start, repeat, count: free ? 1 : +input("count").value, zone };
      try {
        if (free && repeat === "once" && start >= current().timestamp && start < ready)
          throw Error("Choose a time after the Clock Tower cooldown ends.");
        boosts[index] = next;
        M.checkBoosts(boosts);
      } catch (error) {
        if (entry) boosts[i] = entry;
        else boosts.length = index;
        const message = $("[data-boost-error]",form);
        message.textContent = error.message;
        message.hidden = false;
        return;
      }
      commit();
    };
    refresh();
  }
  function goldPassPanel() {
    const entries = (active.goldPass || []).map((entry, i) => ({ ...entry, i }))
      .sort((a, b) => a.start - b.start || a.pct - b.pct);
    const rows = entries.map(entry => {
      const clock = new Intl.DateTimeFormat(undefined, {
        timeZone: entry.zone, hour: "numeric", minute: "2-digit",
      }).format(entry.start * 1000);
      const local = B.localTime(entry.start, entry.zone);
      const timing = entry.repeat === "monthly"
        ? `Day ${Number(local.slice(8, 10))} at ${clock} each month · ${entry.zone} · From ${shortDate(entry.start)}`
        : `${shortDate(entry.start)} · Once`;
      return `<div class="vp-line"><span><strong>${entry.pct}% unlock</strong><small>${esc(timing)}</small></span>
        <button type="button" data-gold-pass="${entry.i}" aria-label="Edit ${entry.pct}% Gold Pass unlock">Edit</button></div>`;
    }).join("");
    const help = note(entries.length ? "Tiers reset each season. Upgrades keep the savings from their start."
      : "Add unlock dates to forecast your tiers. The boost picked in Settings, under Clash Ref, applies until you do.");
    return schedulePanel("gold-pass", "Gold Pass", entries.length, "+ Unlock", rows + help,
      `${goldPassAt()}% off new upgrades now`);
  }
  function editGoldPass(i) {
    const entries = [...(active.goldPass || [])], entry = entries[i];
    const zone = entry?.zone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    const date = B.localTime(entry?.start ?? Math.floor(Date.now() / 1000), zone);
    const box = dialog(entry ? "Edit Gold Pass unlock" : "Schedule Gold Pass unlock",
      `<form class="vp-event-form vp-gold-pass-form">
        <div class="vp-dates">
          <label>Savings<select name="pct">${M.goldPassTiers.map(pct =>
            `<option value="${pct}" ${entry?.pct === pct ? "selected" : ""}>${pct}%</option>`).join("")}</select></label>
          <label>Repeat<select name="repeat"><option value="once">Once</option>
            <option value="monthly" ${entry?.repeat === "monthly" ? "selected" : ""}>Monthly</option></select></label>
        </div>
        <label>First unlock<input type="datetime-local" name="start" required value="${date}"><small>${esc(zone)}</small></label>
        <p class="vp-muted">Monthly unlocks repeat on the same day and time. Shorter months use their last day.
          New seasons start at 08:00 UTC on the first.</p>
        <p role="alert" class="vp-warning" hidden></p>
        <div class="vp-buttons">${entry ? '<button type="button" class="vp-danger">Delete</button>' : ""}
          <button class="vp-primary">Save unlock</button></div></form>`);
    const form = $("form", box), fields = form.elements;
    const commit = goldPass => {
      box.close();
      run(async () => {
        await save({ ...active, goldPass });
        if (!entry) openSchedules.add("gold-pass");
      });
    };
    if (entry) $(".vp-danger", form).onclick = () => commit(entries.filter((_, index) => index !== i));
    form.onsubmit = e => {
      e.preventDefault();
      const value = fields.namedItem("start").value;
      entries[entry ? i : entries.length] = {
        pct: Number(fields.namedItem("pct").value),
        repeat: fields.namedItem("repeat").value,
        start: entry && value === date ? entry.start : B.parseLocal(value, zone),
        zone,
      };
      try {
        commit(M.checkGoldPass(entries));
      } catch (error) {
        const message = $(".vp-warning", form);
        message.textContent = error.message;
        message.hidden = false;
        if (!entry) entries.pop();
      }
    };
  }
  const eventsForBase = () => (active.events || []).map((e,i) => ({ ...e, i }))
    .filter(e => e.builder === builder).sort((a,b) => a.start - b.start);
  function editEvent(i = -1) {
    const events = [...(active.events || [])], event = events[i];
    const units = visible().filter(r => ["heroes","bbheroes","pets"].includes(r.category));
    const local = t => {
      const date = new Date(t * 1000);
      return new Date((t - date.getTimezoneOffset()*60)*1000).toISOString().slice(0,16);
    };
    const start = event?.start || Math.ceil(Date.now()/3600000)*3600;
    const box = dialog(event ? "Edit event" : "New event", `<form class="vp-event-form">
      <label>Event name<input required maxlength="60" name="title" value="${esc(event?.name || "")}" placeholder="Clan war" autofocus></label>
      <div class="vp-dates">
        <label>Starts<input type="datetime-local" required name="start" value="${local(start)}"></label>
        <label>Ends<input type="datetime-local" required name="end" value="${local(event?.end || start + 86400)}"></label>
      </div><small>Local time · ${esc(Intl.DateTimeFormat().resolvedOptions().timeZone)}</small>
      ${units.length ? `<strong>Keep available</strong><div class="vp-units">${units.map(r =>
        `<label><input type="checkbox" name="unit" value="${r.id}" ${event?.ids.includes(r.id) ? "checked" : ""}>${icon(r)}${esc(r.name)}</label>`
      ).join("")}</div>${note("Overlapping upgrades for selected heroes and pets turn red.")}` : ""}
      <div class="vp-buttons">${event ? '<button type="button" class="vp-danger">Delete</button>' : ""}
        <button class="vp-primary">Save event</button></div></form>`);
    const form = $("form",box);
    function commit() {
      box.close();
      run(() => save({ ...active, events }));
    }
    if (event) $(".vp-danger",form).onclick = () => {
      if (!confirm("Delete this event?")) return;
      events.splice(i,1);
      commit();
    };
    form.onsubmit = e => {
      e.preventDefault();
      const fields = new FormData(form);
      const name = fields.get("title").trim();
      const start = Date.parse(fields.get("start"))/1000, end = Date.parse(fields.get("end"))/1000;
      const error = !name ? "Enter an event name." : !(end > start) ? "End must be after start." :
        !event && events.length >= 100 ? "Remove an older event first." : "";
      if (error) {
        const input = form.elements.namedItem(!name ? "title" : "end");
        input.setCustomValidity(error);
        input.reportValidity();
        input.oninput = () => input.setCustomValidity("");
        return;
      }
      events[event ? i : events.length] = { name, start, end, builder, ids: fields.getAll("unit").map(Number) };
      commit();
    };
  }
  function eventList() {
    const events = eventsForBase();
    if (!events.length) return "";
    return `<details class="vp-events"><summary>Events (${events.length})</summary>${events.map(e => {
      const units = e.ids.map(id => catalog[id]?.name).filter(Boolean).join(", ");
      return `<div class="vp-line"><span>${esc(e.name)}<small>${shortDate(e.start)} – ${shortDate(e.end)}${units ? " · " + esc(units) : ""}</small></span>
        ${e.end > board.now ? `<button data-show-event="${e.i}">Show</button>` : ""}
        <button data-event="${e.i}">Edit</button></div>`;
    }).join("")}</details>`;
  }
  function timeline() {
    const { now, lanes } = board, left = board.end - now;
    const events = eventsForBase().filter(e => e.end > now);
    const { from, past } = board;
    const position = (start,end) => `left:calc(var(--day) * ${(Math.max(start,from)-from)/86400});width:calc(var(--day) * ${(end-Math.max(start,from))/86400})`;
    const deals = salesAhead();
    const bands = events.map(e => `<span class="vp-band" style="${position(e.start,e.end)}"></span>`).join("")
      + deals.map(s => `<span class="vp-band vp-deal" style="${position(s.start,s.end)}"></span>`).join("");
    const names = events.map(e => `<button data-event="${e.i}" title="${esc(e.name)} · ${shortDate(e.start)} – ${shortDate(e.end)}" style="${position(e.start,e.end)}">${esc(e.name)}</button>`).join("")
      + deals.map(s => `<span class="vp-deal" title="${esc(s.name)} · ${shortDate(s.start)} – ${shortDate(s.end)}" style="${position(s.start,s.end)}">${esc(s.name)}</span>`).join("");
    let conflicts = 0;
    const lines = lanes.map((lane, i) => {
      const free = lane.jobs.at(-1)?.end;
      const availability = free ? railDate.format(free * 1000) : "Free now";
      const bars = lane.bars.map((g, j) => {
        g.conflicts = [...new Set(g.steps.flatMap(s => B.conflicts(s,events).map(e => e.name)))];
        const warning = planWarning(g), conflict = g.conflicts.length || warning, next = lane.bars[j + 1];
        if (conflict) conflicts++;
        const label = [`${isMerge(g.steps[0]) ? "Merge " : ""}${g.r.name} → ${g.target}`, `${shortDate(g.start)} – ${shortDate(g.end)}`,
          g.steps.length > 1 && `${g.steps.length} levels`, g.running && `${g.running.target} in progress`, g.conflicts.length && "Conflict with " + g.conflicts.join(", "), warning].filter(Boolean).join(" · ");
        const live = g.live ? g : g.running, begun = live && from < now ? startOf(live.r) : now;
        const share = time => (time - g.start) / (g.end - g.start) * 100 + "%";
        return `${begun < now ? `<span class="vp-elapsed" aria-hidden="true" style="${position(begun,now)}"></span>` : ""}<button class="vp-block ${g.live ? "vp-live" : g.running ? "vp-part" : ""} ${conflict ? "vp-conflict" : ""}" data-block="${i}-${j}" ${g.live ? "" : `data-drag="${g.i}"`} ${g.running ? "data-loose" : ""} aria-label="${esc(label)}" title="${esc(label)}"
          style="${position(g.start,g.end)}">${g.running ? `<s style="width:${share(g.running.end)}"></s>` : ""}${g.steps.slice(1).map((s, n) => `<u style="left:${share(s.start)}"><span class="vp-level ${capColor(g.r, g.steps[n].target)}">${g.steps[n].target}</span></u>`).join("")}<div class="vp-bar-content">${artwork(g.r, g.steps[0].target - 1, false)}<span class="vp-bar-arrow" aria-hidden="true">→</span>${levelSquare(g.target, `vp-level-target ${capColor(g.r, g.target)}`, "After upgrade")}<span class="vp-bar-copy"><b>${conflict ? "⚠ " : ""}${esc(g.r.name)}</b><small>${compactTime(g.end-g.start)}</small></span></div><i>${g.target}</i></button>${next && B.linkable(g.steps, next.steps)
          ? `<button class="vp-seam" data-v="link" data-i="${next.i}" aria-label="${esc(linkLabel(lane, j))}" title="${esc(linkLabel(lane, j))}"
          style="left:calc(var(--day) * ${(next.start-from)/86400});--room:calc(var(--day) * ${Math.min(g.end - g.start, next.end - next.start)/86400})">${linkIcon}</button>` : ""}`;
      }).join("");
      const done = (past.get(lane.name) || []).map((j, k) => {
        const r = entryItem(j.e), label = `${r.name} → ${j.target} · ${finishedWhen(j.e)}`;
        return `<button class="vp-block vp-past" data-past="${i}-${k}" aria-label="${esc(label)}" title="${esc(label)}"
          style="${position(j.start,j.end)}"><div class="vp-bar-content">${artwork(r, j.target, false)}<span class="vp-bar-copy"><b>✓ ${esc(r.name)}</b><small>Lv ${j.target}</small></span></div><i>${j.target}</i></button>`;
      }).join("");
      return `<div class="vp-track" data-track="${i}"><div class="vp-label" title="${lane.name} · ${free ? shortDate(free) : "Free now"}"><b>${lane.name.replace("Laboratory", "Lab").replace("Pet House", "Pets")}</b><small>${availability}</small></div>
        <div class="vp-gantt"><div class="vp-grid" aria-hidden="true"></div>${bands}${done}${bars || `<span class="vp-idle" style="margin-left:calc(var(--day) * ${(now-from)/86400})">Available</span>`}${from < now ? `<span class="vp-nowline" aria-hidden="true" style="${position(now,now)}"></span>` : ""}</div></div>`;
    });
    // No date grid or guessed durations for work that can't start. Keep each
    // copy selectable by plan index even if it has no builder assigned.
    const undated = board.planned.filter(g => g.blocked).map(g => {
      const track = B.track(g.r), lane = track === "Builder" ? g.lane ? "Builder " + g.lane : "Auto" : track;
      return `<button class="vp-block vp-undated" data-undated="${g.i}" title="${esc(g.blocked)}">
        <div class="vp-bar-content">${artwork(g.r, g.target - 1, false)}<span class="vp-bar-copy"><b>${esc(g.r.name)} → ${g.target}</b><small>${lane}</small></span></div></button>`;
    }).join("");
    return `<section class="vp-panel vp-chart">
      <div class="vp-title"><h2 class="vp-finish">${left ? `<span class="vp-sr">Estimated finish</span><strong title="${shortDate(board.end)}">${railWeekday.format(board.end * 1000)}, ${railDate.format(board.end * 1000)}</strong>
        <small>${left < 2 * 86400 ? compactTime(left) : dayCount(now, board.end)} left</small>` : "All builders free"}</h2>
        ${conflicts ? `<button class="vp-warning" data-show-conflict aria-label="${conflicts} conflict${conflicts === 1 ? "" : "s"}. Show the first" title="Show the first conflict">⚠ ${conflicts}</button>` : ""}
        <div class="vp-zoom"><button data-chart-scale="0.8" aria-label="Zoom out">−</button>${[["day","Day"],["week","Week"],["fit","Fit"]].map(([v,t]) =>
          `<button data-zoom="${v}" aria-pressed="${v === zoom}">${t}</button>`).join("")}<button data-chart-scale="1.25" aria-label="Zoom in">+</button></div>
      </div>
      <div class="vp-scroll" tabindex="0" aria-label="Upgrade schedule"><div>
        ${names ? `<div class="vp-track vp-names"><div class="vp-label">Events</div><div>${names}</div></div>` : ""}
        <div class="vp-track vp-axis"><div class="vp-label">Free after</div><div></div></div>
        ${lines.join("")}
      </div></div>
      ${undated ? `<div class="vp-track vp-no-date"><div class="vp-label">No date</div><div>${undated}</div></div>` : ""}
      ${eventList()}
    </section>`;
  }
  // The first and last bar of a string of levels that could be one group.
  function stringOf(lane, j) {
    let [a, b] = [j, j];
    while (a > 0 && B.linkable(lane.bars[a - 1].steps, lane.bars[a].steps)) a--;
    while (lane.bars[b + 1] && B.linkable(lane.bars[b].steps, lane.bars[b + 1].steps)) b++;
    return [a, b];
  }
  function linkLabel(lane, j) {
    const [a, b] = stringOf(lane, j);
    return `Link ${lane.bars[j].r.name} ${levelRange([lane.bars[a].steps[0], lane.bars[b].steps.at(-1)])}`;
  }
  // Follows the bottom of the screen while the timeline is in view. A selected bar's details take its place.
  const dock = () => `<div class="vp-dock"><div id="vp-inspect" aria-live="polite" hidden></div>
    <div class="vp-dock-add"><button id="vp-pick" class="vp-primary" aria-haspopup="dialog">+ Add upgrades</button>
      <button data-event="-1" aria-label="Add event" title="Add event">${eventIcon}</button></div></div>`;
  // Share one time scale across ticks, jobs and shaded windows. Only render
  // nearby dates, extending the scroll area as the user approaches its end.
  let chartObserver, chartEvents, scaleChart;
  const chartPad = 16;  // Matches --pad: room for half of the Now label beside the names.
  function layoutChart(restore = null) {
    chartObserver?.disconnect();
    chartEvents?.abort();
    scaleChart = null;
    const scroll = $(".vp-scroll");
    if (!scroll) return;
    chartEvents = new AbortController();
    for (const source of document.querySelectorAll(".vp [data-drag]"))
      source.addEventListener("touchmove", preventHeldScroll, { passive:false, signal:chartEvents.signal });
    const canvas = scroll.firstElementChild, axis = $(".vp-axis>div+div",scroll);
    const labels = [...scroll.querySelectorAll(".vp-names>div+div>*")];
    let width, day, step, px, extent, first, origin;
    const stamp = i => {
      const date = new Date(origin);
      if (step >= 86400) date.setDate(date.getDate() + i * step / 86400);
      else date.setTime(origin + i * step * 1000);
      return date.getTime() / 1000;
    };
    // A seam shows the level done there. It fades as the name, which stays in view, slides over it,
    // and where the seam before leaves too little room.
    const seams = [...scroll.querySelectorAll(".vp-block:has(>u)")].map(bar => ({ copy: $(".vp-bar-content", bar), marks: [...bar.querySelectorAll("u>span")] }));
    function markSeams() {
      const shown = seams.map(({ copy, marks }) => {
        const name = copy.getBoundingClientRect().right;
        let prior = -Infinity;
        return marks.map(mark => {
          const { left, right } = mark.getBoundingClientRect();
          const show = Math.max(0, Math.min(1, (left - name + 8) / 28, (left - prior) / 8));
          prior = right + 6;
          return show.toFixed(2);
        });
      });
      seams.forEach(({ marks }, i) => marks.forEach((mark, n) => mark.style.setProperty("--show", shown[i][n])));
    }
    function draw() {
      const x = scroll.scrollLeft;
      if (x + width * 2 > extent) {
        extent = x + width * 5;
        canvas.style.setProperty("--chart", extent + "px");
      }
      const start = Math.max(0, Math.floor(x/px)-2);
      if (start === first) return;
      first = start;
      const ticks = Array.from({ length: Math.ceil(width/px)+6 }, (_,n) => {
        const time = stamp(start+n), left = (time-board.from)/86400*day;
        return { time, left };
      }).filter(t => t.left >= 0);
      const label = ({time,left}, now = false) => {
        const date = new Date(time*1000), midnight = date.getHours() === 0 && date.getMinutes() === 0;
        return `<span ${now ? 'class="vp-now"' : ""} style="left:${left}px" data-time="${time}" title="${shortDate(time)}">${now ? "Now"
          : step < 86400 && !midnight ? railTime.format(date) : `${px >= 100 ? `<small>${railWeekday.format(date)}</small> ` : ""}${railDate.format(date)}`}</span>`;
      };
      const nowAt = (board.now-board.from)/86400*day;
      axis.innerHTML = label({time:board.now,left:nowAt},true) + ticks.filter(t => Math.abs(t.left-nowAt) >= 60).map(t => label(t)).join("");
      for (const grid of scroll.querySelectorAll(".vp-grid")) grid.innerHTML = ticks.map(t => `<span style="left:${t.left}px"></span>`).join("");
    }
    function resize() {
      if (!scroll.isConnected) return;
      const available = scroll.clientWidth - $(".vp-label",scroll).offsetWidth - 2*chartPad;
      if (available === width) return;
      width = Math.max(100,available);
      const fit = Math.max(board.end - board.now, 86400);
      const ticks = Math.max(1, Math.min(8, Math.floor(width / 80)));
      const desired = fit / ticks;
      const tickSize = seconds => [3600,10800,21600,43200,86400,172800,604800,1209600,2592000].find(s => s >= seconds) || Math.ceil(seconds/2592000)*2592000;
      step = zoom === "custom" ? tickSize(80*86400/zoomDay) : zoom === "fit" ? tickSize(desired) : zoom === "day" ? 86400 : 604800;
      day = zoom === "custom" ? zoomDay : zoom === "fit" ? width * 86400 / fit : 155 * 86400 / step;
      px = day * step / 86400;
      // Open at the present, with a glimpse of what came before.
      const target = restore ?? (board.from < board.now ? Math.max(0, (board.now-board.from)/86400*day - 30) : 0);
      const anchor = new Date(board.from*1000);
      if (step >= 86400) anchor.setHours(0,0,0,0);
      else anchor.setHours(Math.floor(anchor.getHours()/(step/3600))*(step/3600),0,0,0);
      origin = anchor.getTime();
      extent = Math.max(target + width*4, (Math.max(board.end,...[...eventsForBase(), ...salesAhead()].map(e => e.end))-board.from)/86400*day + width);
      canvas.style.setProperty("--chart",extent+"px");
      canvas.style.setProperty("--day",day+"px");
      canvas.style.setProperty("--tick",px+"px");
      // Pack overlapping or very short event titles onto separate lines.
      const ends = [];
      for (const label of labels) {
        const left = label.offsetLeft;
        let line = ends.findIndex(end => end + 4 <= left);
        if (line < 0) line = ends.length;
        label.style.top = (4 + line*28)+"px";
        ends[line] = left + label.offsetWidth;
      }
      if (labels.length) labels[0].parentElement.style.height = (8 + 28*ends.length)+"px";
      first = null;
      scroll.scrollLeft = target;
      restore = null;
      draw();
      markSeams();
      placePins();
    }
    scroll.onscroll = () => { draw(); markSeams(); placePins(); };
    // Keep the time under the fingers fixed while changing pixels per day.
    // Reuse the canvas so a pinch never replaces the active touch targets.
    scaleChart = (nextDay, clientX, focalTime) => {
      if (!scroll.isConnected) return;
      const x = Math.max(0, (clientX ?? scroll.getBoundingClientRect().left + scroll.clientWidth/2) - scroll.getBoundingClientRect().left - $(".vp-label",scroll).offsetWidth - chartPad);
      const time = focalTime ?? (scroll.scrollLeft + x) / day;
      zoomDay = Math.max(.05, Math.min(6000, nextDay));
      restore = Math.max(0, time*zoomDay - x);
      zoom = "custom";
      width = undefined;
      for (const button of document.querySelectorAll("[data-zoom]")) button.setAttribute("aria-pressed", "false");
      resize();
    };
    let pinch, suppressTapUntil = 0;
    const gap = touches => Math.hypot(touches[1].clientX-touches[0].clientX, touches[1].clientY-touches[0].clientY);
    const middle = touches => (touches[0].clientX+touches[1].clientX)/2;
    scroll.addEventListener("touchstart", e => {
      if (e.touches.length < 2) return;
      stopDrag();
      pinch = { gap: Math.max(1,gap(e.touches)), day, x: middle(e.touches), left: scroll.scrollLeft };
      if (e.cancelable) e.preventDefault();
    }, {passive:false, signal:chartEvents.signal});
    scroll.addEventListener("touchmove", e => {
      if (!pinch) return;
      if (e.cancelable) e.preventDefault();
      if (e.touches.length !== 2) return;
      const x = Math.max(0, pinch.x-scroll.getBoundingClientRect().left-$(".vp-label",scroll).offsetWidth-chartPad);
      const next = Math.max(.05, Math.min(6000,pinch.day*gap(e.touches)/pinch.gap));
      // Use the original focal time, including any movement of the midpoint.
      scaleChart(next, middle(e.touches), (pinch.left+x)/pinch.day);
    }, {passive:false, signal:chartEvents.signal});
    const endPinch = e => {
      if (!pinch) return;
      suppressTapUntil = performance.now()+400;
      if (e.cancelable) e.preventDefault();
      if (!e.touches.length) pinch = null;
    };
    scroll.addEventListener("touchend", endPinch, {passive:false, signal:chartEvents.signal});
    scroll.addEventListener("touchcancel", endPinch, {passive:false, signal:chartEvents.signal});
    scroll.addEventListener("click", e => {
      if (performance.now() < suppressTapUntil) { e.preventDefault(); e.stopPropagation(); }
    }, {capture:true, signal:chartEvents.signal});
    scroll.addEventListener("wheel", e => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      stopDrag();
      scaleChart(day*Math.exp(-e.deltaY*.01),e.clientX);
    }, {passive:false, signal:chartEvents.signal});
    chartObserver = new ResizeObserver(resize);
    chartObserver.observe(scroll);
    resize();
  }
  function inspectPast(block) {
    const [i, k] = block.dataset.past.split("-");
    const j = board.past.get(board.lanes[i].name)[k], r = entryItem(j.e);
    showCard(block, `${artwork(r, j.target, false)}<div><strong>✓ ${esc(r.name)} <em>→</em> ${j.target}</strong>
      <small>${esc(finishedWhen(j.e))}</small><small>${j.e.planned ? "From your plan" : "Not in your plan"}</small></div>`);
  }
  function inspectUndated(block) {
    const g = board.planned.find(g => g.i === +block.dataset.undated);
    const fix = g.needsHall && $(".vp-stuck [data-need]");
    showCard(block, `${artwork(g.r, g.target - 1, false)}
      <div><strong>${esc(g.r.name)} <em>→</em> ${g.target}</strong><small>${esc(g.cost?.text || "Cost unavailable")}</small></div>
      <button class="vp-tool" data-v="remove" data-i="${g.i}" aria-label="Remove from plan">${binIcon}</button>`,
      `<strong class="vp-warning">⚠ ${esc(g.blocked)}</strong>${fix ? fix.outerHTML : ""}`);
  }
  function showOnChart(block) {
    if (!block) return;
    const undated = block.hasAttribute("data-undated");
    if (undated) block.scrollIntoView({ block: "center", inline: "center" });
    else {
      const scroll = $(".vp-scroll"), rail = $(".vp-label", scroll).getBoundingClientRect().right;
      const space = scroll.getBoundingClientRect().right - rail;
      scroll.scrollLeft += block.getBoundingClientRect().left - rail - Math.max(36, (space - block.offsetWidth) / 2);
      block.closest(".vp-track").scrollIntoView({ block: "center", inline: "nearest" });
    }
    block.focus({ preventScroll: true });
    if (block.getAttribute("aria-pressed") !== "true") {
      if (undated) inspectUndated(block);
      else inspect(block);
    }
  }
  function blockForGoal(index) {
    for (const [i, lane] of (board?.lanes || []).entries()) {
      const j = lane.bars?.findIndex(b => b.steps.some(g => g.i === index));
      if (j >= 0) return $(`[data-block="${i}-${j}"]`);
    }
    return $(`[data-undated="${index}"]`);
  }
  function closeCard() {
    $(".vp-block[aria-pressed=true]")?.removeAttribute("aria-pressed");
    $(".vp-insert")?.remove();
    $("#vp-inspect").hidden = true;
    $("#vp-inspect").innerHTML = "";
  }
  function showCard(block, details, alerts = "", more = "") {
    const open = block.getAttribute("aria-pressed") === "true", card = $("#vp-inspect");
    closeCard();
    if (open) return;
    block.setAttribute("aria-pressed", "true");
    card.hidden = false;
    card.classList.toggle("vp-alert", Boolean(alerts));
    card.innerHTML = `${alerts ? `<div class="vp-alerts">${alerts}</div>` : ""}<div class="vp-card-row">${details}
      <button class="vp-tool" data-close-card aria-label="Close">${closeIcon}</button></div>${more}`;
    // Keep the bar in sight when its details would cover it.
    const covered = block.getBoundingClientRect().bottom + 8 - card.getBoundingClientRect().top;
    if (covered > 0) window.scrollBy(0, covered);
  }
  // What a red bar is waiting for. Buildings show as pictures that open the picker.
  function alertStrip(g) {
    const halls = g.hallWarnings || [];
    // A few get their name beside the picture. A long list stays compact.
    const tiles = (label, list) => list.length ? `<strong class="vp-warning">${label}</strong><div class="vp-needed ${list.length < 4 ? "vp-named" : ""}">${list.map(n => {
      const name = catalog[n.id].name.split("/")[0], label = name + (n.level ? ` level ${n.level}` : n.count > 1 ? ` ×${n.count}` : "");
      return `<button ${n.level ? "" : 'class="vp-place"'} data-need="${n.id}-${n.level || 1}" aria-label="${esc(label)}" title="${esc(label)}">${artwork(M.item(catalog, n.id, builder, 0, hallNow()), n.level || 1, false)}${
        n.level ? "" : n.count > 1 ? `<b>×${n.count}</b>` : ""}${list.length < 4 ? `<span>${esc(name)}${n.level ? " " + n.level : ""}</span>` : ""}</button>`;
    }).join("")}</div>` : "";
    const merges = planWarning({ mergeWarnings: g.mergeWarnings });
    return [g.conflicts.length && `<strong class="vp-warning">Conflict with ${esc(g.conflicts.join(", "))}</strong>`,
      merges && `<strong class="vp-warning">${esc(merges)}</strong>`, tiles("Place first", halls.filter(n => n.count)),
      tiles("Upgrade first", [...halls.filter(n => n.level), ...(g.missing || [])])].filter(Boolean).join("");
  }
  function inspect(block) {
    const [i,j] = block.dataset.block.split("-");
    const track = board.lanes[i], g = track.bars[j], [a, b] = stringOf(track, +j);
    const lane = +i < board.count ? +i + 1 : null, length = g.end - g.start;
    // A group lists when each level is done, and can be taken apart again.
    const more = g.steps.length > 1 || a < b ? `<div class="vp-group">${g.steps.length > 1 ? `<div class="vp-group-steps">${g.steps.map(s =>
        `<span ${s.live ? 'class="vp-now-step"' : ""} title="${s.live ? "In progress, done " : shortDate(s.start) + " – "}${shortDate(s.end)}">${levelSquare(s.target, capColor(s.r, s.target), s.live ? "In progress: level" : "Level")}${railDate.format(s.end * 1000)}</span>`).join("")}</div>` : ""}
      ${a < b ? button("link", `${linkIcon} Link ${levelRange([track.bars[a].steps[0], track.bars[b].steps.at(-1)])}`, track.bars[b].i) : ""}
      ${g.running?.r.startedAt ? button("undo-start", "Undo start", g.running.r.started) : ""}
      ${g.steps.length > 1 ? button("split", splitIcon + " Separate", g.i) : ""}</div>` : "";
    const [start, end] = [g.start, g.end].map(t => railDate.format(t * 1000));
    const when = g.live ? `Done ${railWeekday.format(g.end * 1000)}, ${shortDate(g.end)}`
      : `${length < 86400 ? `${shortDate(g.start)} – ${start === end ? railTime.format(g.end * 1000) : shortDate(g.end)}` : `${start} – ${end}`} · ${compactTime(length)}`;
    showCard(block, `${artwork(g.r, g.steps[0].target - 1, false)}
      <div><strong>${isMerge(g.steps[0]) ? "Merge " : ""}${esc(g.r.name)} <span class="vp-nowrap"><em>→</em> ${g.target}</span></strong>
        <small title="${shortDate(g.start)} – ${shortDate(g.end)}">${when}</small>
        ${g.live ? "<small>In progress</small>" : `<span class="vp-cost-line">${gameCost(g.cost)}${g.cost.from.map(s => `<small>${esc(s)}</small>`).join("")}${g.running ? `<small>for ${levelRange(g.steps.slice(1))}</small>` : ""}</span>`}</div>
      ${g.live ? g.r.startedAt ? button("undo-start", "Undo start", g.r.started) : ""
        : lane && !g.running ? `<span class="vp-over vp-assign"><span aria-hidden="true"><b>B<span class="vp-long">uilder </span>${lane}</b>${glyph('<path d="m7 10 5 5 5-5"/>', 14)}</span><select data-lane="${g.i}" aria-label="Assign upgrade">${laneOptions(g.lane)}</select></span>` : ""}
      ${g.live ? "" : `<button class="vp-tool" data-v="remove" data-i="${g.i}" aria-label="Remove from plan" title="Remove from plan">${binIcon}</button>`}`, alertStrip(g), more);
    if ($("#vp-inspect").hidden) return;
    // A + at each end of the bar. Nothing can go before what is running, or before the rest of
    // a group whose first level has just finished.
    const pin = side => `<button data-insert="${side}" aria-label="Insert an upgrade ${side} ${esc(g.r.name)} ${g.target}" title="Insert an upgrade ${side} this one"><i>${plusIcon}</i></button>`;
    const { left, width } = block.style;
    const first = g.live || g.running || g.behind;
    block.insertAdjacentHTML("afterend", `<span class="vp-insert${first ? " vp-first" : ""}" style="left:calc(${left} - var(--pin));width:calc(${width} + 2*var(--pin))">${first ? "" : pin("before")}${pin("after")}</span>`);
    placePins();
    // Make room for the second + when the bar ends right at the edge.
    const scroll = $(".vp-scroll"), over = block.getBoundingClientRect().right + 32 - scroll.getBoundingClientRect().right;
    if (over > 0 && over < 34) scroll.scrollBy({ left: over, behavior: "smooth" });
  }
  // While its end of the bar is out of view, a + waits at the edge and points that way.
  function placePins() {
    const pins = document.querySelectorAll("[data-insert]");
    if (!pins.length) return;
    const bar = $(".vp-block[aria-pressed=true]").getBoundingClientRect(), scroll = $(".vp-scroll");
    const from = $(".vp-label", scroll).getBoundingClientRect().right, to = scroll.getBoundingClientRect().right;
    for (const pin of pins) pin.classList.toggle("vp-away", pin.dataset.insert === "before" ? bar.left < from - 2 : bar.right > to + 2);
  }
  // Open the picker for the place next to the selected bar. After it, start with its next level.
  function insertBeside(side) {
    const [i, j] = $(".vp-block[aria-pressed=true]").dataset.block.split("-"), track = board.lanes[i], g = track.bars[j], after = side === "after";
    spot = { worker: track.name, lane: +i < board.count ? +i + 1 : null, at: goalKey(after ? g.steps.at(-1) : g.steps[0]), after };
    gatherChoices();
    const next = after && board.choices.find(p => p.r.id === g.r.id && p.level === g.target);
    choice = next ? optionKey(next) : "";
    chooseUpgrade("", "", !!next);
  }
  // What the plan needs in a chosen stretch of days, beside its full cost.
  const needRanges = { today: ["Today", "today"], tomorrow: ["Tomorrow", "tomorrow"], week: ["1 week", "in 1 week"] };
  const resourceOrder = ["Gold", "Elixir", "Dark Elixir", "Gold or Elixir", "Builder Gold", "Builder Elixir", "Shiny Ore", "Glowy Ore", "Starry Ore"];
  let needRange = "today";
  function resourcePanel() {
    const planned = board.planned.filter(g => !g.blocked), blocked = board.planned.length - planned.length;
    if (!planned.length) return "";
    const midnight = n => { const d = new Date(board.now * 1000); d.setHours(0,0,0,0); d.setDate(d.getDate() + n); return d / 1000; };
    const from = needRange === "tomorrow" ? midnight(1) : board.now, to = midnight({ today: 1, tomorrow: 2, week: 7 }[needRange]);
    const starting = planned.filter(g => g.start >= from && g.start < to), when = needRanges[needRange][1];
    const sum = list => {
      const totals = new Map();
      for (const g of list) for (const [k, n] of g.cost.costs) totals.set(k, (totals.get(k) || 0) + n);
      return totals;
    };
    const need = sum(starting), all = sum(planned), rank = k => (resourceOrder.indexOf(k) + 1) || 99;
    const notes = [starting.some(g => !g.cost.seconds) && "Upgrades without a timer count as soon as they can start.",
      blocked && `${blocked} upgrade${blocked === 1 ? " that can’t start yet isn’t" : "s that can’t start yet aren’t"} counted.`].filter(Boolean);
    return `<section class="vp-panel vp-resources"><div class="vp-title"><h2>Resources</h2><div class="vp-zoom">${Object.entries(needRanges).map(([key, [label]]) =>
        `<button data-need-range="${key}" aria-pressed="${key === needRange}">${label}</button>`).join("")}</div></div>
      <div class="vp-resource-head" aria-hidden="true"><b>Needed ${when}</b><span>Whole plan</span></div>
      ${[...all].sort(([a], [b]) => rank(a) - rank(b)).map(([k, total]) => { const n = need.get(k) || 0; return `<div class="vp-resource${n ? "" : " vp-none"}" role="group" aria-label="${esc(`${k}: ${fmt(n)} needed ${when}, ${fmt(total)} for the whole plan`)}">
        <span>${resourceIcons(k).join("")}</span><b>${spaced(n)}</b><strong>${spaced(total)}</strong><i><u style="width:${n / total * 100}%"></u></i></div>`; }).join("")}
      ${notes.length ? `<small class="vp-resource-note">${notes.join(" ")}</small>` : ""}
      <div class="vp-resource-foot"><span><b>${fmt(starting.length)}</b> start${starting.length === 1 ? "s" : ""} ${when}</span><span><b>${fmt(planned.length)}</b> upgrade${planned.length === 1 ? "" : "s"} in plan</span></div></section>`;
  }
  // An extra shop copy can need a higher hall even if its first level doesn't.
  // Recover that requirement after the hall is removed, without offering new copies.
  function blockedHalls(list, plan) {
    if (!list.some(g => g.blocked)) return;
    const id = M.hallId(builder), last = M.reach(rows, plan, builder);
    const stock = M.purchases(rows, catalog, builder, M.item(catalog, id, builder).gameCap);
    for (const g of list.filter(g => g.blocked).sort((a,b) => a.target - b.target)) {
      let at = waitsFor(g.r, g.target);
      if (g.target === 1) {
        let n = g.quantity - g.have - g.busy;
        const copy = stock.find(r => r.id === g.id && (n -= r.count) <= 0);
        at = Math.max(at, copy?.hall || 0);
      } else if (g.source) {
        const previous = list.find(x => x.id === g.id && x.target === g.target - 1 && x.quantity === g.source);
        at = Math.max(at, previous?.needsHall || 0);
      }
      if (at > last) {
        g.needsHall = at;
        g.blocked = `Needs ${hallName(at)}`;
      }
    }
  }
  function blockedPanel(list) {
    const stuck = list.filter(g => g.blocked);
    if (!stuck.length) return "";
    const id = M.hallId(builder), next = M.reach(rows, active.plan, builder) + 1;
    const fix = stuck.some(g => g.needsHall) && board.choices.some(p => p.r.id === id && p.level === next - 1);
    return `<section class="vp-panel vp-stuck"><div class="vp-title"><h2>⚠ Can’t start (${stuck.length})</h2>
      ${fix ? `<button data-need="${id}-${next}">+ Plan ${hallTag(next)}</button>` : ""}</div>
      <div>${stuck.map(g => goalRow(g, true)).join("")}</div></section>`;
  }
  function plan() {
    const list = goals();
    board = forecast(visible(), list);
    if (!board.count) return note("No Builder Base in this export.");
    const { list: finished } = finishedSoFar(board.timers), since = board.now - 90*86400;
    board.past = laneHistory(finished.filter(e => e.end > since), board);
    for (const name of board.past.keys())
      if (board.past.get(name).length && !board.lanes.some(l => l.name === name)) board.lanes.push({ name, jobs: [] });
    board.from = Math.max(since, Math.min(board.now, ...[...board.past.values()].flat().map(j => j.start)));
    for (const lane of board.lanes) lane.bars = B.bars(lane.jobs).map(barOf);
    board.planned = list.filter(g => g.status === "Planned");
    blockedHalls(board.planned, active.plan);
    board.cards = B.equipment(list);
    for (const c of board.cards) c.warning = planWarning({ missing: list.find(g => g.i === c.indices.at(-1))?.missing });
    const others = list.filter(g => !g.blocked && (g.r.category !== "equip" || g.status !== "Planned"))
      .filter(g => !g.lead || g.lead === g || g.lead.live && g.lead.steps[1] === g).map(g => barOf(!g.lead ? [g] : g.steps.filter(s => !s.blocked)));
    gatherChoices();
    return `<h1 class="vp-sr">Edit plan</h1>
      ${blockedPanel(board.planned)}
      <div class="vp-planner">${timeline()}${dock()}</div>
      <div class="vp-columns">${resourcePanel()}<div>${salePanel(list)}${boostPanel(board)}${goldPassPanel()}</div></div>
      ${gearQueue()}
      ${others.length ? `<details class="vp-panel vp-all"><summary>Other upgrades (${others.length})</summary>
        ${others.map(g => goalRow(g,true)).join("")}</details>` : ""}
      ${note(`Tap a bar for its details and to insert upgrades before or after it, or hold it for half a second to move it. Pinch to zoom, and scroll sideways for ${board.from < board.now ? "finished upgrades and " : ""}later dates. Red bars need something that isn’t ready at the planned start.`)}
      ${note(`Dates and costs are a forecast from your ${dates(current().timestamp)} export. Costs and times count the Gold Pass and events on at each upgrade’s start. Builder numbers are planning slots. Import again to confirm progress.`)}`;
  }
  /* My plan → Progress: what the plan has done, what it is doing and what is left. */
  const planView = () => ["progress", "edit"].find(v => v === location.hash.split("/")[3]);
  const hasProgress = () => active.plan.some(g => g.builder === builder) || active.journey.chapters.some(c => c.builder === builder);
  const planTabs = view => `<nav class="vp-base vp-plan-tabs" aria-label="My plan">${[["progress", "Progress"], ["edit", "Edit plan"]].map(([key, label]) =>
    `<a href="#/village/plan/${key}" ${view === key ? 'aria-current="page"' : ""}>${label}</a>`).join("")}</nav>`;
  const planStart = (village, base) => village.journey.starts[Number(base)] || village.latest.timestamp;
  const categoryId = id => catalog[id]?.category || "";
  const entryCount = list => list.reduce((n, e) => n + J.weight(e, categoryId(e.id)), 0);
  const entrySeconds = e => catalog[e.id]?.levels[e.target]?.seconds || 0;
  const entryItem = e => M.item(catalog, e.id, e.builder, e.target, rows.find(r => r.id === (e.builder ? 1000034 : 1000001))?.level || 0);
  const dayCount = (start, end) => { const n = Math.max(1, Math.round((end - start) / 86400)); return `${fmt(n)} day${n === 1 ? "" : "s"}`; };
  const finishedWhen = e => e.after ? `Finished between ${shortDate(e.after)} and ${shortDate(e.end)}` : `Finished ${shortDate(e.end)}`;
  // When a running upgrade began: marked here, or worked out from its first export.
  const startOf = r => r.startedAt || runs.find(x => x.id === r.id && x.builder === r.builder && x.level === r.level && x.end === r.workEnd)?.start || current().timestamp;
  // Confirmed finishes, plus timers that have run out since the latest export.
  function finishedSoFar(timers) {
    const now = Date.now() / 1000, lane = r => +r.worker?.match(/^Builder (\d+)$/)?.[1] || undefined;
    const stamp = current().timestamp, started = (active.started || []).filter(s => s.builder === builder && s.start >= stamp);
    const replaced = started.filter(s => s.done).map(s => {
      const before = started.find(x => x.id === s.done.id && x.start + x.seconds === s.done.end);
      const run = runs.find(x => x.id === s.done.id && x.builder === builder && x.end === s.done.end);
      const target = before?.target || run?.level + 1;
      return target && { id: s.done.id, builder, target, start: before?.start || run?.start, end: Math.max(stamp, Math.min(s.done.end, s.start)), lane: s.lane };
    }).filter(Boolean);
    const ready = timers.filter(r => r.end <= now).map(r => ({ id: r.id, builder, target: r.level + 1, start: Math.min(startOf(r), r.end), end: r.end, lane: lane(r) }));
    for (const e of [...replaced, ...ready])
      if (active.plan.some(g => g.id === e.id && g.builder === builder && g.target === e.target)) e.planned = 1;
    // `rows` already includes everything except timers that ran out.
    return { applied: [...active.journey.log.filter(e => e.builder === builder), ...replaced], ready,
      get list() { return [...this.applied, ...ready].sort((a, b) => a.end - b.end); } };
  }
  function laneHistory(list, schedule) {
    const busy = schedule.lanes.flatMap(l => l.jobs.filter(j => j.live).map(j => ({ name: l.name, start: startOf(j.r), end: j.end })));
    return J.tracks(list, busy, Array.from({ length: schedule.count }, (_, i) => "Builder " + (i + 1)),
      e => B.track(entryItem(e)), entrySeconds);
  }
  function buildRoad() {
    const list = goals(), schedule = board = forecast(visible(), list), now = schedule.now;
    const start = planStart(active, builder), finished = finishedSoFar(schedule.timers);
    const done = finished.list.filter(e => e.end > start);
    const running = schedule.timers.filter(r => r.end > now), planned = list.filter(g => g.status === "Planned");
    const end = Math.max(now, schedule.end);
    // Walls, gear and helpers wait on loot instead of a timer, so spread them over the plan.
    const loot = planned.filter(g => !g.blocked && !g.cost?.seconds && ["walls", "bbwalls", "equip", "helpers"].includes(g.r.category));
    const paced = new Map(loot.map((g, i) => [g, end > now ? Math.max(g.end, Math.round(now + (end - now) * (i + 1) / loot.length)) : Infinity]));
    const units = [
      ...done.map(e => ({ id: e.id, target: e.target, end: e.end, n: J.weight(e, categoryId(e.id)), state: "done", planned: !!e.planned })),
      ...running.map(r => ({ id: r.id, target: r.level + 1, end: r.end, n: 1, state: "live" })),
      ...planned.map(g => ({ id: g.id, target: g.target, n: 1, state: "plan", planned: true, loot: paced.has(g), blocked: g.blocked,
        end: g.blocked ? Infinity : paced.get(g) ?? Math.max(now + 1, g.end) })),
    ];
    // Troops, pets and heroes a planned hall opens up arrive at their first level with it.
    const arrivals = newCopies(visible()).filter(r => r.unlock).map(r => ({ id: r.id, target: r.level, unlock: true,
      end: r.hall ? units.find(u => u.id === M.hallId(builder) && u.target === r.hall)?.end ?? Infinity : 0 }));
    const step = end - Math.min(start, now) > 60 * 86400 ? 86400 : 21600;
    road = { now, start, end, units, step, schedule, goalCount: list.length,
      from: now - Math.ceil(Math.max(now - start, step) / step) * step,
      to: now + Math.ceil(Math.max(end - now, step) / step) * step,
      total: units.reduce((n, u) => n + u.n, 0), applied: finished.applied,
      pending: units.filter(u => u.state !== "done").concat(finished.ready.map(e => ({ id: e.id, target: e.target, end: e.end })), arrivals.filter(e => e.end < Infinity)) };
    const past = laneHistory(done, schedule);
    const names = [...new Set([...schedule.lanes.map(l => l.name), ...[...past].filter(([, jobs]) => jobs.length).map(([name]) => name)])];
    road.lanes = names.map(name => ({ name, jobs: [
      ...(past.get(name) || []).map(j => ({ r: entryItem(j.e), target: j.target, start: j.start, end: j.end, e: j.e })),
      ...(schedule.lanes.find(l => l.name === name)?.jobs || []).map(g => ({ r: g.r, target: g.target, start: g.live ? startOf(g.r) : g.start, end: g.end })),
    ] }));
    return road;
  }
  const unitsDone = (units, at) => units.reduce((n, u) => n + (u.end <= at ? u.n : 0), 0);
  // Levels or copies of one item in a row on the same builder share a bar.
  function roadGroups(jobs) {
    const groups = [];
    for (const j of jobs.filter(j => j.end > road.from)) {
      const last = groups.at(-1);
      if (last && last.r.id === j.r.id && j.start - last.end < 86400) {
        last.jobs.push(j);
        last.end = Math.max(last.end, j.end);
      } else groups.push({ r: j.r, jobs: [j], start: Math.max(road.from, j.start), end: j.end });
    }
    for (const g of groups) {
      const targets = g.jobs.map(j => j.target), climbing = targets.every((t, i) => !i || t === targets[i-1] + 1);
      g.label = climbing ? `${g.r.name} → ${targets.at(-1)}` : `${g.r.name} ×${targets.length}`;
    }
    return groups;
  }
  function roadPanel() {
    const span = road.to - road.from, percent = t => (t - road.from) / span * 100;
    const long = span > 45 * 86400, width = long && !wholePlan ? span / (30 * 86400) * 100 : 100;
    const count = Math.round(width / 100 * (innerWidth > 700 ? 7 : 3)), labels = [];
    for (let i = 0; i < count; i++) {
      const t = road.from + span * (i + .5) / count;
      if (Math.abs(t - road.now) / span * width > (innerWidth > 700 ? 6 : 13)) labels.push(`<span style="left:${percent(t)}%">${railDate.format(t * 1000)}</span>`);
    }
    road.bars = [];
    const lines = road.lanes.map(lane => `<div class="vp-road-lane">${roadGroups(lane.jobs).map(g => {
      const length = Math.max(1, g.end - g.start), i = road.bars.push({ ...g, lane: lane.name }) - 1;
      return `<button class="vp-road-bar" data-road="${i}" aria-label="${esc(`${g.label} · ${shortDate(g.start)} – ${shortDate(g.end)}`)}" title="${esc(g.label)}"
        style="left:${percent(g.start)}%;width:${(g.end - g.start) / span * 100}%">${g.jobs.map(j => {
          const a = Math.max(g.start, j.start), b = Math.max(a, j.end);
          return `<i data-a="${a}" data-b="${b}" style="left:${(a - g.start) / length * 100}%;width:${(b - a) / length * 100}%"><u></u></i>`;
        }).join("")}<span>${artwork(g.r, g.jobs.at(-1).target, false)}<b>${esc(g.label)}</b></span></button>`;
    }).join("")}</div>`).join("");
    return `<section class="vp-panel vp-road"><div class="vp-title"><h2>Timeline</h2>
        ${long ? `<div class="vp-zoom">${[["all", "Whole plan"], ["month", "Month"]].map(([key, label]) =>
          `<button data-road-range="${key}" aria-pressed="${wholePlan === (key === "all")}">${label}</button>`).join("")}</div>` : ""}</div>
      <div class="vp-road-body"><div class="vp-road-names" aria-hidden="true"><b></b>${road.lanes.map(l =>
        `<b title="${esc(l.name)}">${esc(l.name.replace("Builder ", "B").replace("Laboratory", "Lab").replace("Pet House", "Pets"))}</b>`).join("")}</div>
        <div class="vp-road-scroll" tabindex="0" role="region" aria-label="Plan timeline"><div class="vp-road-canvas" style="width:${width}%">
          <div class="vp-road-axis">${labels.join("")}<span class="vp-now" style="left:${percent(road.now)}%;transform:translateX(${percent(road.now) < 5 ? 0 : percent(road.now) > 95 ? -100 : -50}%)">Now</span></div>
          ${lines}<span class="vp-road-now" style="left:${percent(road.now)}%"></span><span class="vp-road-head"></span></div></div></div>
      <div class="vp-road-slider"><input type="range" id="vp-date" aria-label="Date to view" min="${road.from}" max="${road.to}" step="${road.step}" value="${road.now}"></div>
      <div class="vp-road-key"><span class="vp-key vp-key-done">Done</span><span class="vp-key vp-key-live">Upgrading</span><span class="vp-key">Planned</span><small>Drag the slider to see any day. Tap a bar for details.</small></div>
      <div id="vp-road-info" aria-live="polite" hidden></div>
      <div id="vp-day">${dayPanel()}</div></section>`;
  }
  function showRoadBar(el) {
    const g = road.bars[+el.dataset.road], info = $("#vp-road-info");
    document.querySelector(".vp-road-bar[aria-pressed=true]")?.removeAttribute("aria-pressed");
    el.setAttribute("aria-pressed", "true");
    info.hidden = false;
    info.innerHTML = `<strong>${esc(g.label)}</strong><small>${esc(g.lane)}</small>${g.jobs.map(j => `<div><b>Lv ${j.target}</b><span>${esc(
      j.e ? finishedWhen(j.e) + (j.e.planned ? "" : " · not in your plan") : `${shortDate(j.start)} – ${shortDate(j.end)}`)}</span></div>`).join("")}`;
  }
  // Move the whole page to a moment: bars, goals, the headline and the village itself.
  function scrub(at = road.now) {
    const field = $("#vp-date");
    field.value = at;
    at = +field.value;
    const today = at === road.now, span = road.to - road.from, x = (at - road.from) / span * 100;
    field.setAttribute("aria-valuetext", today ? "Today" : railDate.format(at * 1000));
    for (const seg of document.querySelectorAll(".vp-road-bar i")) {
      const a = +seg.dataset.a, b = +seg.dataset.b;
      seg.className = b <= at ? "vp-on" : a < at ? "vp-mid" : "";
      seg.firstElementChild.style.width = b <= at ? "100%" : a < at ? (at - a) / (b - a) * 100 + "%" : "0";
    }
    const head = $(".vp-road-head"), scroller = $(".vp-road-scroll");
    head.style.left = x + "%";
    head.hidden = today;
    if (scroller.scrollWidth > scroller.clientWidth)
      scroller.scrollLeft = scroller.scrollWidth * x / 100 - scroller.clientWidth / 2;
    const done = unitsDone(road.units, at), live = road.units.filter(u => u.state === "live").length;
    const pct = road.total ? Math.floor(done / road.total * 100) : 0;
    $("#vp-pct").textContent = pct + "%";
    $("#vp-pct-label").textContent = today ? "of your plan done" : `${at < road.now ? "done on" : "done by"} ${railDate.format(at * 1000)}`;
    $("#vp-pct-count").textContent = `${fmt(done)} of ${fmt(road.total)} upgrades${today && live ? ` · ${live} upgrading now` : ""}`;
    $("#vp-pct-bar").style.width = (road.total ? done / road.total * 100 : 0) + "%";
    $("#vp-live-bar").style.width = (today && road.total ? live / road.total * 100 : 0) + "%";
    for (const el of document.querySelectorAll("[data-goal]")) {
      const g = road.goals[+el.dataset.goal], n = unitsDone(g.units, at);
      el.classList.toggle("vp-goal-done", n === g.total);
      el.querySelector(".vp-goal-count").textContent = n === g.total ? `✓ ${g.finished ? "Finished " + g.when : "Done"}` : `${fmt(n)} of ${fmt(g.total)}${g.when ? " · " + g.when : ""}`;
      const pips = el.querySelectorAll(".vp-pips i");
      if (g.total > 40) pips[0].style.setProperty("--fill", n / g.total * 100 + "%");
      else pips.forEach((pip, i) => pip.className = i < n ? "vp-on" : today && i < n + g.live ? "vp-mid" : "");
    }
    showDay(at, today);
  }
  // The village at one moment. The slider changes it many times a second, so its parts stay
  // in place and only their contents change. Rebuilding them makes every picture flash.
  function dayPanel() {
    const own = visible(), heroes = own.filter((r, i) => ["heroes", "bbheroes"].includes(r.category) && own.findIndex(x => x.id === r.id) === i);
    const levels = at => J.levelsAt(own, road.applied, road.pending, at, catalog), allowed = new Map();
    const lanes = road.lanes.filter(l => l.jobs.length), open = !localStorage.getItem("cr.dayClosed");
    road.day = { heroes, levels, lanes, present: levels(road.now), chips: new Map(),
      allowed: hall => allowed.get(hall) || allowed.set(hall, J.allowed(hall, builder, catalog)).get(hall) };
    return `<div class="vp-day-head"><h3><button type="button" data-day-toggle aria-expanded="${open}" aria-controls="vp-day-body"><b></b><small></small></button></h3><button type="button" data-today aria-label="Back to today">Today</button></div>
      <div id="vp-day-body" ${open ? "" : "hidden"}><div class="vp-day-stats">${"<div><b></b><small></small></div>".repeat(3)}</div>
      ${heroes.length ? `<div class="vp-day-heroes" style="--all:${heroes.length}">${heroes.map(r =>
        `<span title="${esc(r.name)}">${artwork(r, r.level, false)}<em></em></span>`).join("")}</div>` : ""}
      ${lanes.length ? `<div class="vp-day-busy">${lanes.map(l => `<div title="${esc(l.name)}"></div>`).join("")}</div>` : ""}</div>`;
  }
  // One element per upgrade, kept while the page is open so its picture loads once.
  function dayChip(j) {
    const { chips } = road.day;
    if (!chips.has(j)) {
      const el = document.createElement("div");
      el.className = "vp-bar-content";
      el.innerHTML = `${artwork(j.r, j.target - 1, false)}<b>${esc(j.r.name)}</b><span><span class="vp-bar-arrow" aria-hidden="true">→</span>${
        levelSquare(j.target, `vp-level-target ${capColor(j.r, j.target)}`, "After upgrade")}</span>`;
      for (const image of el.querySelectorAll("img")) {
        image.onerror = () => image.remove();
        image.decoding = "sync";
        image.loading = "eager";
      }
      chips.set(j, el);
    }
    return chips.get(j);
  }
  function showDay(at, today) {
    const { heroes, levels, lanes, present, allowed } = road.day, box = $("#vp-day");
    const top = l => Math.max(0, ...[...(l || [])].filter(([, n]) => n > 0).map(([level]) => level));
    const state = levels(at), hall = top(state.get(M.hallId(builder))), days = Math.round(Math.abs(at - road.now) / 86400);
    const write = (el, text) => { if (el.textContent !== text) el.textContent = text; };
    write(box.querySelector("h3 b"), today ? "Your village today" : "Your village on " + new Date(at * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }));
    write(box.querySelector("h3 small"), today ? "Drag the slider to look back or ahead"
      : at > road.now ? days ? `In ${dayCount(0, days * 86400)}` : "Later today" : days ? `${dayCount(0, days * 86400)} ago` : "Earlier today");
    box.querySelector("[data-today]").hidden = today;
    if ($("#vp-day-body").hidden) return;
    // Get the other pictures ready on the first move, before the slider reaches them.
    if (!today && !road.day.warm) {
      road.day.warm = true;
      for (const l of lanes) l.jobs.forEach(dayChip);
    }
    let busy = 0;
    box.querySelectorAll(".vp-day-busy>div").forEach((slot, i) => {
      const job = lanes[i].jobs.find(j => (j.start < at || !today && j.start === at) && j.end > at), chip = job && dayChip(job);
      busy += Number(!!job);
      if (chip) { if (slot.firstChild !== chip) slot.replaceChildren(chip); }
      // Exports don't show who was free in the past.
      else write(slot, at < road.now ? "" : lanes[i].name + " free");
    });
    const share = Math.floor(J.share(state, allowed(hall)) * 100 + 1e-9);
    [[hall, builder ? "Builder Hall" : "Town Hall"], [share + "%", `of ${hallTag(hall)} max levels`], [busy, "upgrading"]].forEach(([value, label], i) => {
      const el = box.querySelectorAll(".vp-day-stats>div")[i];
      write(el.firstChild, String(value));
      write(el.lastChild, label);
    });
    box.querySelectorAll(".vp-day-heroes>span").forEach((el, i) => {
      const level = top(state.get(heroes[i].id)), change = level - top(present.get(heroes[i].id));
      write(el.querySelector(".vp-level"), String(level || "–"));
      write(el.querySelector("em"), change ? (change > 0 ? "+" : "−") + Math.abs(change) : "");
    });
  }
  function roadGoals() {
    const groups = new Map(), final = J.levelsAt(visible(), road.applied, road.pending.filter(u => !u.blocked), Infinity, catalog);
    for (const u of road.units) {
      if (!groups.has(u.id)) groups.set(u.id, []);
      groups.get(u.id).push(u);
    }
    const all = [...groups].map(([id, units]) => {
      const target = Math.max(...units.map(u => u.target)), copies = units.filter(u => u.target === target).length;
      const r = entryItem({ id, builder, target }), owned = [...(final.get(id) || [])].filter(([, n]) => n > 0);
      const many = owned.reduce((n, [, count]) => n + count, 0) > 1;
      const maxed = r.cap && target === r.cap && owned.every(([level]) => level >= r.cap);
      const last = Math.max(...units.map(u => u.end)), left = units.filter(u => u.state !== "done");
      return { id, r, units, total: units.reduce((n, u) => n + u.n, 0), live: units.filter(u => u.state === "live").length,
        planned: units.some(u => u.planned) || active.plan.some(g => g.id === id && g.builder === builder),
        title: maxed ? `Max ${many ? "every " : ""}${r.name}` : `${r.name}${copies > 1 ? ` ×${copies}` : ""} to ${target}`,
        last, finished: !left.length, blocked: left.some(u => u.blocked),
        when: left.some(u => u.blocked) ? "needs an earlier step" : left.length && left.every(u => u.loot || u.end === Infinity) ? "no timer" : Number.isFinite(last) ? railDate.format(last * 1000) : "" };
    }).sort((a, b) => Number(a.finished) - Number(b.finished) || (a.finished ? b.last - a.last : a.last - b.last));
    road.goals = [...all.filter(g => g.planned), ...all.filter(g => !g.planned)];
    const row = g => `<div class="vp-goal" data-goal="${road.goals.indexOf(g)}">${artwork(g.r, g.r.level, false)}<strong title="Level ${g.r.level}">${esc(g.title)}</strong><small class="vp-goal-count"></small>
      <div class="vp-pips ${g.total > 40 ? "vp-pips-long" : ""}" aria-hidden="true">${"<i></i>".repeat(g.total > 40 ? 1 : g.total)}</div></div>`;
    const planned = road.goals.filter(g => g.planned), extra = road.goals.filter(g => !g.planned), shown = 8;
    return `<section class="vp-panel vp-goals">${heading("Goals", counter(planned))}
        ${planned.slice(0, shown).map(row).join("") || note("Nothing planned yet.")}
        ${planned.length > shown ? `<details><summary>Show ${planned.length - shown} more</summary>${planned.slice(shown).map(row).join("")}</details>` : ""}</section>
      ${extra.length ? `<section class="vp-panel vp-goals"><details><summary><strong>Not in your plan (${extra.length})</strong><small>Counted in your progress</small></summary>${extra.map(row).join("")}</details></section>` : ""}`;
  }
  function chapterItems(c, log) {
    const items = new Map();
    for (const e of log.filter(e => e.builder === c.builder && e.end > c.start && e.end <= c.end)) {
      const item = items.get(e.id) || { n: 0, target: 0, e };
      item.n += e.n || 1;
      item.target = Math.max(item.target, e.target);
      items.set(e.id, item);
    }
    return [...items.values()].sort((a, b) => b.n - a.n).map(x => {
      const r = entryItem({ ...x.e, target: x.target });
      return `<span>${artwork(r, x.target, false)}<b>${esc(r.name)}</b><small>${fmt(x.n)} upgrade${x.n === 1 ? "" : "s"}</small></span>`;
    }).join("");
  }
  // A plan from long ago reads its months once it's opened.
  async function fillChapter(box) {
    const c = active.journey.chapters[+box.dataset.chapterItems];
    delete box.dataset.chapterItems;
    const files = await tryMonths(VillageCloud.months(active).filter(m => m >= A.monthOf(c.start) && m <= A.monthOf(c.end)));
    box.innerHTML = chapterItems(c, files.flatMap(f => f.log)) || missingNote(files) || "Nothing recorded.";
  }
  function chapterList() {
    const chapters = active.journey.chapters.map((c, i) => ({ ...c, i })).filter(c => c.builder === builder).reverse();
    if (!chapters.length) return "";
    return `<section class="vp-panel vp-chapters">${heading("Finished plans", counter(chapters))}${chapters.map(c => {
      const recent = A.monthOf(c.start) >= A.windowStart(active);
      const hall = M.item(catalog, builder ? 1000034 : 1000001, builder, c.hall, c.hall);
      return `<details><summary>${artwork(hall, c.hall, false)}<span><strong>${esc(c.name)}</strong>
          <small>✓ ${fmt(c.done)} upgrade${c.done === 1 ? "" : "s"} · ${dayCount(c.start, c.end)}</small><small>${railDate.format(c.start * 1000)} – ${new Date(c.end * 1000).toLocaleDateString(undefined, { dateStyle: "medium" })}</small></span></summary>
        <div class="vp-chapter-items" ${recent ? "" : `data-chapter-items="${c.i}"`}>${recent ? chapterItems(c, active.journey.log) : "Loading…"}</div><button type="button" data-chapter="${c.i}">Rename or delete</button></details>`;
    }).join("")}</section>`;
  }
  function editChapter(i) {
    const { journey } = active, c = journey.chapters[i];
    const box = dialog("Finished plan", `<form class="vp-event-form"><label>Name<input name="title" required maxlength="60" value="${esc(c.name)}"></label>
      <div class="vp-buttons"><button type="button" class="vp-danger">Delete</button><button class="vp-primary">Save name</button></div></form>`);
    const commit = chapters => { box.close(); run(() => save({ ...active, journey: { ...journey, chapters } })); };
    $(".vp-danger", box).onclick = () => {
      if (confirm(`Delete ${c.name}? Its upgrades stay in History.`)) commit(journey.chapters.filter((_, n) => n !== i));
    };
    $("form", box).onsubmit = e => {
      e.preventDefault();
      const name = new FormData(e.target).get("title").trim();
      if (name) commit(journey.chapters.map((x, n) => n === i ? { ...x, name } : x));
    };
  }
  function progress() {
    if (!visible().some(r => r.id === (builder ? 1000034 : 1000001))) return note("No Builder Base in this export.");
    const chapters = chapterList();
    if (!active.plan.some(g => g.builder === builder))
      return `<div class="vp-plan-title"><h1>My plan</h1></div>
        <section class="vp-panel"><div class="vp-empty">${chapters ? "Plan finished. Ready for the next one?" : "No upgrades planned yet."}<a href="#/village/plan/edit">Plan upgrades →</a></div></section>${chapters}`;
    buildRoad();
    const left = road.end - road.now, blocked = road.units.some(u => u.blocked), goals = roadGoals();
    return `<div class="vp-plan-title"><h1>My plan</h1><div>Started <b>${railDate.format(road.start * 1000)}</b></div></div>
      <section class="vp-panel vp-summary"><div><div><strong id="vp-pct"></strong> <span id="vp-pct-label"></span></div><small id="vp-pct-count"></small></div>
        <div><b>${left ? (blocked ? "Scheduled through " : "Done by ") + railDate.format(road.end * 1000) : "No timers left"}</b>
          ${blocked ? '<a class="vp-warning" href="#/village/plan/edit">⚠ Some upgrades can’t start</a>' : `<small>${left ? compactTime(left) + " left" : "Import to confirm"}</small>`}</div>
        <div class="vp-summary-bar" aria-hidden="true"><i id="vp-pct-bar"></i><i id="vp-live-bar"></i></div></section>
      ${roadPanel()}${goals}${chapters}
      ${note(`Counts everything finished since the plan started, planned or not. A batch of unplanned walls counts once. ${
        road.units.some(u => u.loot) ? "Walls, equipment and helpers have no timer, so they’re spread evenly up to the finish date. " : ""}Builder rows are estimates, since exports don’t say who did what.`)}`;
  }
  /* History. Months stay closed, and unread, until someone looks into them. */
  let dug = null;
  // What has been opened of this village. A new export starts over but keeps the same months open.
  const digging = () => dug?.version === active.version ? dug
    : (dug = { tag: active.tag, version: active.version, files: new Map(), against: "previous",
      open: dug?.tag === active.tag ? dug.open : new Set(["exports" + exportMonths()[0]]) });
  async function openMonths(list) {
    const { files } = digging(), missing = list.filter(m => !files.has(m)), latest = current();
    if (missing.length) {
      const found = VillageCloud.open(active, missing);
      for (const m of missing) files.set(m, found.then(all => {
        const file = all.get(m) || { log: [], exports: null };
        // Without the newest months, show at least the latest export.
        if (m === A.monthOf(latest.timestamp) && (file.partial || !file.exports)) file.exports = H.merge(file.exports || [latest], [latest]);
        // Try again next time for one that couldn't be loaded.
        if (file.partial) files.delete(m);
        return file;
      }, e => { files.delete(m); throw e; }));
    }
    return Promise.all(list.map(m => files.get(m)));
  }
  const tryMonths = list => openMonths(list).catch(() => list.map(() => ({ log: [], exports: null, unread: true })));
  const exportCount = v => VillageCloud.months(v).reduce((n, m) => n + VillageCloud.count(v, m), 0);
  const exportMonths = () => VillageCloud.months(active).filter(m => VillageCloud.count(active, m));
  const monthName = m => new Date(Math.floor(m / 100), m % 100 - 1, 15).toLocaleDateString(undefined, { month: "long", year: "numeric" });
  const missingNote = files => files.some(f => f.unread) ? note("This part of the history couldn’t be read.") : files.some(f => f.partial) ? note(VillageCloud.signedIn()
    ? "Some of this is only in the cloud, which can’t be reached right now." : "Some of this is only in the cloud. Sign in under Settings, then Sync, to load it.") : "";
  // This year's months, with earlier years folded up.
  function monthList(months, kind, side = () => "") {
    const row = m => `<details class="vp-month" data-month="${m}" data-kind="${kind}" ${digging().open.has(kind + m) ? "open" : ""}><summary>${monthName(m)}<small>${side([m])}</small></summary><div>${note("Loading…")}</div></details>`;
    const years = new Map();
    for (const m of months) years.set(Math.floor(m / 100), [...years.get(Math.floor(m / 100)) || [], m]);
    return [...years].map(([year, list], i) => i ? `<details class="vp-year" data-year="${kind + year}" ${digging().open.has(kind + year) ? "open" : ""}><summary>${year}<small>${side(list)}</small></summary>${list.map(row).join("")}</details>`
      : list.map(row).join("")).join("");
  }
  async function fillMonth(box) {
    if (box.dataset.full) return;
    box.dataset.full = "1";
    const [file] = await tryMonths([+box.dataset.month]);
    if (file.partial || file.unread) delete box.dataset.full;
    box.lastElementChild.innerHTML = (box.dataset.kind === "exports" ? exportDays(file, +box.dataset.month)
      : finishedRows(finishedGroups(file.log.filter(e => e.builder === builder).reverse())) || note("Nothing finished this month.")) + missingNote([file]);
  }
  // The cloud keeps the last export of each day, so the list goes by the same days.
  const inZone = (t, style) => new Date(t * 1000).toLocaleString(undefined, { timeZone: VillageCloud.zone(), ...style });
  const exportDate = t => inZone(t, { dateStyle: "medium", timeStyle: "short" });
  // An upload that shows no changes only moves the latest export's time, so the last one saved
  // in the history can be older but is the same village.
  function exportDays({ exports }, month) {
    const days = new Map(), latest = month === exportMonths()[0] && exports && H.times(exports)[0];
    const dayOf = t => inZone(t, { weekday: "short", month: "short", day: "numeric" });
    for (const t of exports ? H.times(exports) : []) days.set(dayOf(t), [...days.get(dayOf(t)) || [], t]);
    const clock = t => inZone(t, { hour: "numeric", minute: "2-digit" });
    const since = t => { const now = current().timestamp; return now <= t ? "" : `, no changes by ${dayOf(now) === dayOf(t) ? clock(now) : exportDate(now)}`; };
    return [...days].map(([day, times]) => `<div class="vp-day-exports"><b>${day}</b><div>${times.map(t => t === latest
      ? `<span>${clock(t)} · Latest${since(t)}</span>` : `<button type="button" data-compare="${t}" aria-pressed="${digging().against === t}">${clock(t)}</button>`).join("")}</div></div>`).join("");
  }
  // Copies finished together share a row.
  function finishedGroups(log) {
    const same = new Map();
    for (const e of log) {
      const key = [e.id, e.target, e.after, e.end, !!e.planned].join(), first = same.get(key);
      if (first) first.n += e.n || 1;
      else same.set(key, { ...e, n: e.n || 1 });
    }
    return [...same.values()];
  }
  const finishedRows = list => list.map(e => { const r = entryItem(e); return `<div class="vp-row">${icon(r)}<div><strong>${name(r)} → ${e.target}${e.n > 1 ? ` ×${fmt(e.n)}` : ""}</strong>
      <small>${esc(finishedWhen(e))}</small></div>${e.planned ? '<small class="vp-planned-tag">Planned</small>' : ""}</div>`; }).join("");
  function finishedPanel() {
    const { timers } = forecast(visible(), []), most = 300;
    const list = finishedGroups(finishedSoFar(timers).list.reverse()), from = A.windowStart(active);
    const older = VillageCloud.months(active).filter(m => list.length > most ? m <= A.monthOf(list[most].end) : m < from);
    return `<section class="vp-panel vp-finished">${heading("Finished upgrades", older.length ? "" : counter(list))}
      ${finishedRows(list.slice(0, 8)) || note(older.length ? "Nothing finished recently." : "Finished upgrades appear here after your next import.")}
      ${list.length > 8 ? `<details><summary>Show ${fmt(Math.min(list.length, most) - 8)} more</summary>${finishedRows(list.slice(8, most))}</details>` : ""}
      ${older.length ? `<details class="vp-year" data-year="earlier" ${digging().open.has("earlier") ? "open" : ""}><summary>Earlier months</summary>${monthList(older, "finished")}</details>` : ""}</section>`;
  }
  const lookBack = { previous: "Previous export", 1: "1 day earlier", 7: "1 week earlier", 30: "1 month earlier", 91: "3 months earlier",
    182: "6 months earlier", 365: "1 year earlier", 730: "2 years earlier", first: "First export" };
  // The export to compare with: a time, or the last one from at least that many days earlier.
  async function findExport(against) {
    const latest = current().timestamp, months = exportMonths();
    let file, at = typeof against === "number" ? against : against === "first" ? 0 : latest - against * 86400;
    if (against === "previous") {
      [file] = await tryMonths([months[0]]);
      at = (file.exports ? H.times(file.exports)[0] : latest) - 1;
    }
    for (const m of months.filter(m => m <= A.monthOf(at)).concat(months.at(-1))) {
      [file] = await tryMonths([m]);
      const i = file.exports ? H.times(file.exports).findIndex(t => t <= at) : -1;
      if (i >= 0) return H.unpack(H.newest(file.exports, i + 1))[i];
    }
    const oldest = file?.exports && H.unpack(file.exports).at(-1);
    return oldest?.timestamp < latest ? oldest : null;
  }
  function history() {
    const months = exportMonths(), total = exportCount(active), { against } = digging();
    const some = n => `${fmt(n)} export${n === 1 ? "" : "s"}`, first = months.at(-1);
    const saved = `<section class="vp-panel vp-saved">${heading("Saved exports", `<em>${fmt(total)}</em>`)}
      ${monthList(months, "exports", list => some(list.reduce((n, m) => n + VillageCloud.count(active, m), 0)))}</section>`;
    if (total < 2) return `<h1>History</h1>${finishedPanel()}${saved}${note("Import a second export for this player to compare levels.")}`;
    const choices = Object.entries(lookBack).sort(([a], [b]) => (a === "first") - (b === "first") || (b === "previous") - (a === "previous") || a - b)
      .filter(([days]) => !(days > 0) || A.monthOf(current().timestamp - days * 86400) >= first);
    return `<h1>History</h1><div class="vp-columns"><div>${finishedPanel()}<div class="vp-panel">${heading("Village changes")}
      <label class="vp-compare">Compare the latest export with<select id="vp-compare">${choices.map(([key, label]) =>
        `<option value="${key}" ${against === key ? "selected" : ""}>${label}</option>`).join("")}<option id="vp-compare-one" hidden></option></select></label>
      <div id="vp-changes">${note("Loading…")}</div></div></div><div>${saved}</div></div>`;
  }
  async function showChanges() {
    const box = $("#vp-changes");
    if (!box) return;
    const { against } = digging();
    const older = await findExport(against);
    if (!box.isConnected || digging().against !== against) return;
    // One picked from the list isn't among the choices, so it gets its own.
    const one = $("#vp-compare-one"), select = $("#vp-compare");
    one.hidden = typeof against !== "number";
    if (!one.hidden) one.value = against, one.textContent = exportDate(against);
    select.value = against;
    for (const el of document.querySelectorAll("[data-compare]")) el.setAttribute("aria-pressed", +el.dataset.compare === older?.timestamp);
    if (!older) { box.innerHTML = note(VillageCloud.signedIn() ? "Older exports can’t be reached right now." : "Older exports are in the cloud. Sign in under Settings, then Sync, to load them."); return; }
    const [before, after] = [older, current()].map(raw => M.inventory(raw, catalog).filter(r => r.builder === builder));
    const levels = (list, id) => {
      const counts = new Map();
      for (const r of list.filter((r) => r.id === id))
        counts.set(r.level, (counts.get(r.level) || 0) + r.count);
      return (
        [...counts]
          .sort(([a], [b]) => a - b)
          .map(([lv, n]) => `Lv ${lv}${n > 1 ? " × " + n : ""}`)
          .join(", ") || "—"
      );
    };
    const changed = [...new Map([...before, ...after].map((r) => [r.id, r])).values()].filter(
      (r) => levels(before, r.id) !== levels(after, r.id),
    );
    box.innerHTML = note(`Since ${exportDate(older.timestamp)}`) + (changed.map((r) => `<div class="vp-row">${icon(r)}<div><strong>${name(r)}</strong><small>${levels(before, r.id)} → ${levels(after, r.id)}</small></div></div>`).join("")
      || note("No level or quantity changes between these exports."));
  }
  function compareWith(against) {
    digging().against = against;
    return showChanges();
  }
  function importer() {
    return `${active ? "" : "<h1>Import</h1>"}<div class="${active ? "vp-columns" : "vp-single"}"><div class="vp-panel vp-box">${heading("Import village")}
      ${note("In Clash of Clans, open Settings → More Settings and copy your village data. Paste the JSON below or choose a saved export or backup.")}
      <textarea rows="4" aria-label="Village JSON" placeholder="Paste village JSON here" id="vp-json" spellcheck="false"></textarea>
      <div class="vp-buttons">${button("paste", "Import JSON", "", "vp-primary")}${button("file", "Choose file")}<input type="file" id="vp-file" accept=".json,.txt,application/json,text/plain" hidden></div>
      ${note("Saved in this browser, and in the cloud once you sign in under Settings, then Sync. Clearing site data removes villages that are only on this device, so download a backup first.")}
      ${active ? "" : button("demo", "Try a sample village →", "", "vp-sample")}</div>
      ${
        active
          ? `<div class="vp-panel vp-box">${heading(esc(title()), `<small>${active.name ? esc(active.tag) + " · " : ""}${fmt(exportCount(active))} export${exportCount(active) === 1 ? "" : "s"} saved</small>`)}
      <div class="vp-buttons">${active.tag === "#DEMO" ? "" : `<button type="button" data-rename>${active.name ? "Change nickname" : "Add a nickname"}</button>`}${button("backup", "Download backup")}${button("delete", "Remove from device", "", "vp-danger")}</div></div>`
          : ""
      }</div>`;
  }
  function tick() {
    const now = Math.floor(Date.now() / 1000), today = new Date(now * 1000).toDateString();
    const next = $("#vp-next [data-end]");
    if (next && +next.dataset.end <= Date.now() / 1000) {
      $("#vp-next").innerHTML = nextUpgrade(overviewBoard.timers);
    }
    for (const el of document.querySelectorAll("[data-end]")) {
      const t = +el.dataset.end - now, cooldown = el.closest("[data-cooldown]");
      el.textContent = t <= 0 ? cooldown ? "Available" : el.closest("[data-wait]") ? "Waiting" : el.closest(".vp-job-card") ? "Ready" : "Expected ready" : fmtDuration(t).split(" ").slice(0, 2).join(" ");
      el.classList.toggle("vp-done", t <= 0);
      el.classList.toggle("vp-today", t > 0 && new Date(+el.dataset.end * 1000).toDateString() === today);
      el.classList.toggle("vp-soon", t > 0 && t < 48 * 3600);
    }
    let changed = false;
    for (const card of document.querySelectorAll("[data-timer-end]")) {
      const t = +card.dataset.timerEnd - now, progress = card.querySelector("progress");
      const stamp = +card.dataset.workStart;
      const work = t > 0 && card.hasAttribute("data-work-end")
        ? +card.dataset.workEnd - stamp - B.workBetween(stamp, Math.max(stamp, now), overviewBoard.spans(card.dataset))
        : t;
      progress.value = Math.max(0, Math.min(1, 1 - work / +card.dataset.duration));
      card.classList.toggle("vp-ready", t <= 0);
      const date = card.querySelector(".vp-timer-date");
      if (date) date.hidden = t <= 0;
      else if (t <= 0 && !card.hasAttribute("data-free") || +card.dataset.wait <= now) changed = true;
    }
    // A finished upgrade frees its builder: offer the next one without a reload.
    if (changed && !writing) {
      lookAhead(visible(), goals());
      $('[data-timers="upgrades"]').outerHTML = timerCard(overviewBoard.cards);
      tick();
    }
  }
  setInterval(tick, 1000);
  // Reference pages keep this header for people who use the planner.
  function frame() {
    header("reference");
    ready().then(() => {
      if (location.hash.startsWith("#/village")) return;
      if (syncSettings() || !member()) render(); else header("reference");
    });
  }
  function header(tab) {
    const tabs = hasVillage() ? [
      ["overview", "Overview"], ["plan", "My plan"], ["history", "History"],
    ] : [["overview", "Welcome"], ["import", "Import"]];
    const link = ([key, label]) =>
      `<a href="#/village/${key}" ${tab === key ? 'aria-current="page"' : ""}>${label}</a>`;
    // Dialogs live here. An open picker stays while the plan behind it changes.
    const el = $("#vp-header");
    for (const child of [...el.children]) if (child !== openPicker()) child.remove();
    el.insertAdjacentHTML("afterbegin", `<div class="vp-bar">
      <a class="vp-logo" href="#/village"><img src="crest.svg" width="36" height="40" alt="">Clash<span>Plan</span></a>
      <nav class="vp-tabs" aria-label="Planner">${tabs.map(link).join("")}<a href="#/" ${tab === "reference" ? 'aria-current="page"' : ""}>Reference</a></nav>
      <div class="vp-utilities">
        <a id="vp-settings" href="#/village/settings${tab === "reference" ? "/ref" : ""}" ${tab === "settings" ? 'aria-current="page"' : ""}>
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
            <circle cx="12" cy="12" r="3.4"/><path d="M10 2h4l.6 2.6 2 .9 2.4-1.2 2.2 3.4-2 2 .1 2.6 2.2 1.8-1.8 3.7-2.7-.6-2 1.6-.5 2.9h-5L9 19l-2.1-1.5-2.8.6-1.7-3.7 2.3-2-.1-2.5-2-1.8 2.2-3.7L7.3 5.5l2.1-1z"/>
          </svg><span>Settings</span>
        </a>
      </div>
    </div>`);
  }
  // On Reference pages this header scrolls away and leaves the title and search in view.
  new ResizeObserver(([{ target }]) => document.documentElement.style.setProperty("--vp-head", target.offsetHeight + "px")).observe(document.getElementById("vp-header"));

  // ---- settings ----
  // Someone who only looks things up gets Reference's settings and nothing else.
  const sections = () => member() ? [["plan", "ClashPlan"], ["sync", "Sync"], ["ref", "Clash Ref"]] : [["ref", "Clash Ref"]];
  const section = () => location.hash.split("/")[3];
  // The address says which tab is open. Without one, it's the last of the planner's own two.
  function settingsAddress() {
    const known = sections().map(([key]) => key);
    if (page() === "cloud") return "settings/sync";
    if (known.includes(section())) {
      if (section() !== "ref") localStorage.setItem("cr.settingsTab", section());
      return "";
    }
    if (section() === "sync") return "overview"; // Signed out with nothing here, that's where signing in is.
    return "settings/" + (known.includes(localStorage.getItem("cr.settingsTab")) ? localStorage.getItem("cr.settingsTab") : known[0]);
  }
  function settingsPage() {
    const tabs = sections();
    $("#settings").dataset.tab = section();
    $("#settingsHead").innerHTML = `<h1>Settings</h1>${tabs.length < 2 ? "" : `<nav class="vp-base vp-plan-tabs" aria-label="Settings">${tabs.map(([key, label]) =>
      `<a href="#/village/settings/${key}" ${section() === key ? 'aria-current="page"' : ""}>${label}</a>`).join("")}</nav>`}`;
    $("#startSel").value = startPlanned() ? "planned" : "now";
    $("#startSel").onchange = (e) => localStorage.setItem("cr.startAt", e.target.value);
    syncSettings();
    if (section() === "plan") zoneSetting();
  }
  // Every time zone the browser knows, by region.
  function zoneSetting() {
    const select = $("#zoneSel"), { chosen, detected, placeOf } = VillageCloud, regions = new Map();
    if (document.activeElement === select) return;
    const known = Intl.supportedValuesOf ? Intl.supportedValuesOf("timeZone") : [];
    for (const zone of new Set(["UTC", ...known, chosen() || "UTC"])) {
      const region = zone.includes("/") ? zone.split("/")[0] : "";
      regions.set(region, [...regions.get(region) || [], zone]);
    }
    const list = zones => zones.map(zone => `<option value="${esc(zone)}">${esc(placeOf(zone))}</option>`).join("");
    select.innerHTML = `<option value="">Automatic (${esc(placeOf(detected()))})</option>${[...regions].map(([region, zones]) =>
      region ? `<optgroup label="${esc(region)}">${list(zones)}</optgroup>` : list(zones)).join("")}`;
    select.value = chosen();
    select.onchange = async () => {
      const saved = VillageCloud.setZone(select.value);
      await cloudHost.refresh();
      await saved;
      select.value = chosen();
    };
  }
  function toolbar(tab) {
    if (!active || tab === "settings") return "";
    const bases = ["home", "builder"].map((key, i) =>
      `<button data-v="${key}" aria-pressed="${builder === Boolean(i)}">${i ? 'Builder<span class="vp-long"> Base</span>' : 'Home<span class="vp-long"> Village</span>'}</button>`
    ).join("");
    const options = villages.map((v) =>
      `<option ${v === active ? "selected" : ""} value="${esc(v.tag)}">${esc(M.villageName(v))}${v.name && villages.some((x) => x !== v && x.name === v.name) ? ` (${esc(v.tag)})` : ""}</option>`
    ).join("");
    const importLink = `<a class="vp-primary" href="#/village/import">Import</a>`;
    if (tab === "plan") return `<div class="vp-toolbar vp-plan-bar"><div class="vp-base">${bases}</div>${planTabs(planView())}
      <div class="vp-tools"><small class="vp-fresh">${active.tag === "#DEMO" ? "Sample data" : "Exported " + dates(current().timestamp)}</small>
        ${villages.length > 1 ? `<select aria-label="Village" id="vp-switch">${options}</select>` : ""}${importLink}</div></div>`;
    return `<div class="vp-toolbar">
      ${tab === "import" ? "<h1>Import</h1>" : `<div class="vp-base">${bases}</div>`}
      <div class="vp-tools">
        ${villages.length > 1 ? `<small class="vp-fresh">${active.tag === "#DEMO" ? "Sample data" : "Exported " + dates(current().timestamp)}</small>` : ""}
        ${villages.length > 1 || tab === "import"
          ? `<select aria-label="Village" id="vp-switch">${options}</select>`
          : `<small>${active.tag === "#DEMO" ? "Sample data" : "Exported " + dates(current().timestamp)} · ${VillageCloud.state(active)}</small>`}
        ${tab === "import" ? "" : importLink}
      </div>
    </div>`;
  }
  async function show() {
    setChrome("ClashPlan", false, false);
    await ready();
    if (!location.hash.startsWith("#/village")) return;
    // The Upgrades page became the picker in Edit plan.
    if (page() === "upgrades") window.history.replaceState(window.history.state, "", "#/village/plan/edit");
    if (["settings", "cloud"].includes(page())) {
      const to = settingsAddress();
      if (to) window.history.replaceState(window.history.state, "", "#/village/" + to);
    }
    const tab = page();
    // Open My plan on the view it was left on, or its progress the first time. A fixed address
    // keeps the view from switching while you add the first upgrades.
    if (tab === "plan" && active) {
      if (planView()) localStorage.setItem("cr.planView", planView());
      else window.history.replaceState(window.history.state, "", "#/village/plan/" +
        (hasProgress() && localStorage.getItem("cr.planView") !== "edit" ? "progress" : "edit"));
    }
    header(tab);
    if (tab === "settings") settingsPage();
    showSettings(tab === "settings");
    if (error) {
      app.innerHTML = note(esc(error) + " Reload to retry.");
      return;
    }
    const views = new Map([["plan", planView() === "progress" ? progress : plan], ["history", history]]);
    const display = tab === "settings" ? () => section() === "sync" ? VillageCloud.panel(active, true) : ""
      : tab === "import" ? importer
      : active ? views.get(tab) || overview
      : VillageCloud.available ? () => VillageCloud.panel(null) : importer;
    app.innerHTML = `<div class="vp">${toolbar(tab)}${VillageCloud.strip(active, tab)}${display()}
      ${previewNote()}</div>`;
    layoutChart();
    if (reopen !== null) {
      const block = blockForGoal(reopen);
      reopen = null;
      if (block) block.hasAttribute("data-undated") ? inspectUndated(block) : inspect(block);
    }
    if (page() === "plan" && openPicker()) picker.update();
    if ($("#vp-date")) scrub();
    showChanges();
    for (const box of document.querySelectorAll(".vp-month[open]")) fillMonth(box);
    // Coming from an overview card, pick straight away for that builder.
    if (planNext && $("#vp-pick")) {
      const lane = +planNext.worker?.match(/^Builder (\d+)$/)?.[1];
      spot = lane <= board.count ? { lane } : null;
      if (board.displayChoices.length) chooseUpgrade(...(planNext.view || (planNext.worker === "Pet House" ? ["Heroes", "pets"] : planNext.worker.startsWith("Builder") ? ["Buildings"] : ["Lab"])));
    }
    planNext = null;
    tick();
    if (section() === "sync") VillageCloud.visit();
  }
  // Compare the same upgrades, even when removing a copy renumbers the remaining ones.
  // Ignore old warnings and ordinary queue shifts. A later prerequisite matters only
  // when it actually passes the upgrade's former start.
  function impact(next, prior) {
    const before = new Map(board.planned.map(g => [prior ? g.i : goalKey(g), g]));
    const affected = [];
    for (const g of next) {
      const old = before.get(prior ? prior[g.i] : goalKey(g));
      if (!old || old.blocked || g.status !== "Planned") continue;
      if (g.blocked) {
        affected.push([g, g.blocked]);
        continue;
      }
      const worse = key => (g[key] || []).filter(n => !(old[key] || []).some(x =>
        x.id === n.id && x.level === n.level && x.geared === n.geared &&
        (x.count || 0) - (x.available || 0) >= (n.count || 0) - (n.available || 0)));
      const issue = planWarning({ missing: worse("missing"), hallWarnings: worse("hallWarnings"), mergeWarnings: worse("mergeWarnings") });
      if (issue) affected.push([g, issue]);
      else if (g.waits > old.start) affected.push([g, `Starts ${shortDate(g.start)} instead of ${shortDate(old.start)}`]);
    }
    return affected;
  }
  async function reviewEdit(plan, original, i, removing, lost) {
    const list = goals(plan);
    // Forecast with the proposed hall and copies, leaving the current picker intact on Cancel.
    forecast(visible().map(r => ({ ...r })), list, board.now, plan);
    blockedHalls(list, plan);
    const before = new Map(original.map((p, n) => [p, n]));
    const affected = impact(list, plan.map(p => before.get(p)));
    if (!affected.length && !lost.length) return true;
    const action = removing ? "Remove" : "Move", entry = active.plan[i];
    const box = dialog(`${action} ${esc(catalog[entry.id]?.name.split("/")[0] || "upgrade")} → ${entry.target}?`,
      `<div class="vp-impact" role="alert">
        ${lost.length ? "<strong>These later levels will also be removed</strong>" : ""}
        ${lost.map(g => `<p>${esc(g.r.name)} → ${g.target}</p>`).join("")}
        ${affected.length ? `<strong>⚠ Affected upgrades (${affected.length})</strong>` : ""}
        ${affected.map(([g, reason]) => `<p>${esc(g.r.name)} → ${g.target}<small>${esc(reason)}</small></p>`).join("")}
      </div>
      ${affected.some(([g]) => g.blocked) ? note("Upgrades that can’t start will stay in your plan without dates until you restore what they need.") : ""}
      <form method="dialog" class="vp-buttons"><button autofocus>Cancel</button><button class="vp-confirm" value="apply">${action} anyway</button></form>`);
    return new Promise(resolve => box.addEventListener("close", () => resolve(box.returnValue === "apply"), { once: true }));
  }
  async function handle(act, i, value) {
    if (act === "demo") {
      if (villages.some((v) => v.tag === "#DEMO")) {
        select("#DEMO", true);
        location.hash = "#/village";
        return;
      }
      const sample = M.demo(),
        older = structuredClone(sample);
      older.timestamp -= 86400;
      older.heroes[0].lvl--;
      older.buildings2[1].lvl--;
      return ingest({ format: "clashref-1", exports: [sample, older], plan: [] });
    }
    if (act === "paste") return ingest(JSON.parse($("#vp-json").value.trim()));
    if (act === "backup") {
      const { tag, name, plan, events = [], boosts = [], goldPass = [], started = [], journey: { log, ...journey } } = active;
      const list = VillageCloud.months(active), files = await openMonths(list);
      if (files.some((f) => f.partial) && !confirm("Some older exports are only in the cloud and can’t be reached right now. Download a backup without them?")) return;
      const months = files.map(({ log, exports }, n) => ({ month: list[n], log, exports })).filter((m) => m.exports || m.log.length);
      const a = document.createElement("a");
      a.href = URL.createObjectURL(
        new Blob([JSON.stringify({ format: "clashref-3", tag, name, plan, events, boosts, goldPass, started, journey, months })], { type: "application/json" }),
      );
      a.download = `clashref-${active.tag.slice(1)}-${current().timestamp}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      return;
    }
    if (act === "delete") {
      if (confirm(`Remove ${title()} and all its exports and plans from this browser?${active.cloud ? " Its cloud copy stays in your account." : ""}`)) {
        VillageCloud.forget(active.tag);
        await removeVillage(active);
      }
      return;
    }
    if (act === "home" || act === "builder") {
      builder = act === "builder";
      choice = "";
      return;
    }
    if (act.startsWith("cloud-")) return VillageCloud.action(act, { toast, i });
    if (act === "undo-start") {
      const started = (active.started || []).slice(), [entry] = started.splice(i, 1);
      if (!entry) return;
      await save({ ...active, started });
      toast(catalog[entry.id].name + " is back in your plan");
      return;
    }
    const plan = structuredClone(active.plan), original = plan.slice(), lost = [];
    if (act === "start") {
      const r = overviewBoard.cards[i], next = r && nextJob(r);
      if (!next || r.end > overviewBoard.now || next.start > overviewBoard.now) return;
      const lane = +r.worker.match(/^Builder (\d+)$/)?.[1] || undefined;
      const { start, seconds, early } = startTime(r, next, lane);
      const started = [...(active.started || []), { id: next.id, builder, target: next.target,
        start, seconds, lane, geared: !!next.geared,
        ...(!r.idle && { done: { id: r.id, end: r.workEnd } }) }];
      B.claim(plan, next.i, rows);
      await save({ ...active, plan, started });
      toast(`${next.r.name} started${lane ? " on " + r.worker : ""}${early ? " at " + clockDate(start) : ""}`, started.length - 1);
      return;
    }
    if (act === "gear-plus" || act === "gear-minus") {
      const card = board.cards[i];
      if (!card || plan.some(g => g.id === card.r.id && g.builder === card.r.builder && g.target > card.to)) return;
      const last = card.indices.at(-1);
      if (act === "gear-minus") M.remove(plan, last);
      else {
        if (card.to >= topLevel(card.r) || !catalog[card.r.id]?.levels[card.to+1]) return;
        const steps = B.chain(rows, plan, {r:card.r, level:card.to, after:plan[last]}, card.to+1);
        plan.splice(last+1, 0, ...steps);
      }
    } else if (act === "add") {
      const g = M.candidate(rows, plan, rows[i]);
      if (!g) return;
      plan.push(g);
    } else if (act === "queue") {
      const input = picked(), through = +$("#vp-through")?.value;
      if (!input || !through) return;
      const lane = spot?.lane && isBuilderJob(input) ? spot.lane : undefined;
      const steps = B.chain(rows, plan, input, through, lane), place = gap();
      plan.push(...steps);
      const landed = place && insertSteps(plan, steps, place, lane);
      // Next comes another copy, from this card and then from ones at other levels, still up to
      // the same level. After the last copy nothing is chosen, so one tap too many adds nothing.
      const { id } = input.r, again = keep?.id === id && keep.through === through;
      const copy = input.count > 1 ? input : board.choices.findLast(p => p.r.id === id && optionKey(p) !== choice &&
        !p.after && !p.gate && p.level < through && !p.r.purchase === !input.r.purchase);
      keep = { id, through };
      choice = copy ? optionKey(copy) : again ? "" : optionKey({ r: input.r, level: through });
      const before = picker?.added || 0;
      if (picker) picker.added = before + steps.length;
      toast((landed ? `${input.r.name} ${levelRange(steps)} added ${landed}` : `${input.r.name} queued through level ${through}${lane ? " on Builder " + lane : ""}`) +
        (before ? ` · ${before + steps.length} added` : ""));
    } else if (act === "move") {
      if (value.card != null) {
        if (!B.moveCard(plan,board.cards,value.card,value.anchor,value.after)) throw Error("Earlier levels must come first.");
      } else {
        for (const n of value.pins || []) plan[n].lane = value.lane;
        if (value.loose) delete plan[i].joined;
        B.move(plan, i, value);
      }
    } else if (act === "assign") {
      for (const n of B.group(plan, i)) {
        if (value) plan[n].lane = value;
        else delete plan[n].lane;
      }
    } else if (act === "split") {
      B.split(plan, i);
      reopen = i;
    } else if (act === "link") {
      const lane = board.lanes.find(l => l.bars.some(b => b.i === i));
      if (!lane) return;
      const at = lane.bars.findIndex(b => b.i === i), [a, b] = stringOf(lane, at), linked = lane.bars.slice(a, b + 1);
      const own = plan[i];
      // From the end, as linking to a running upgrade moves the rest up in the plan.
      for (let n = linked.length - 1; n; n--) {
        const last = linked[n - 1].steps.at(-1);
        B.link(plan, last.live ? last : last.i, linked[n].i);
      }
      reopen = plan.indexOf(own);
    } else if (act === "remove") {
      const list = goals();
      forecast(visible(), list, board.now); // Which level follows which, as the timeline shows it.
      // Blocked levels have individual rows. Removing one never silently removes
      // the earlier, still schedulable part of a group.
      const scheduled = new Set(list.filter(g => g.status === "Planned" && !g.blocked).map(g => g.i));
      const removed = B.group(plan, i).filter(n => n === i || scheduled.has(i) && scheduled.has(n));
      // Only later levels of this copy go with it. Other upgrades stay in the plan.
      for (const n of removed) for (const g of list) {
        const follows = g.after?.i === n || (g.blocked && g.id === plan[n].id && g.target === plan[n].target + 1 && g.source === plan[n].quantity);
        if (follows && !removed.includes(g.i)) {
          removed.push(g.i);
          lost.push(g);
        }
      }
      for (const index of removed.sort((a,b) => b-a)) {
        // Completed and running copies still count toward later quantity goals.
        if (list.find((g) => g.i === index).status === "Planned") M.remove(plan, index);
        else plan.splice(index, 1);
      }
    } else return;
    if ((act === "remove" || act === "assign" || (act === "move" && value.card == null)) &&
        !await reviewEdit(plan, original, i, act === "remove", lost)) {
      if ($("#vp-inspect:not([hidden])")) reopen = i;
      return;
    }
    const next = { ...active, plan };
    // The plan starts when its first upgrade is added.
    if (plan.some(g => g.builder === builder) && !active.plan.some(g => g.builder === builder))
      next.journey = { ...active.journey, starts: active.journey.starts.map((t, n) => n === Number(builder) ? Math.floor(Date.now() / 1000) : t) };
    const finished = act === "remove" ? finishPlans(next) : [];
    await save(next);
    if (finished.length) toast(finished.map(finishedToast).join(" · "));
    if (act === "add") toast("Added to " + (plan.at(-1).builder ? "Builder Base" : "Home Village") + " plan");
  }
  async function run(fn) {
    if (writing) return;
    writing = true;
    // Keep controls visibly unavailable until the account refresh completes.
    const controls = document.querySelectorAll(".vp button[data-v]:enabled, .vp select:enabled");
    const left = $(".vp-scroll")?.scrollLeft;
    const expanded = $(".vp-all")?.open;
    for (const control of controls) control.disabled = true;
    try {
      await fn();
      await render();
      if (left && $(".vp-scroll")) layoutChart(left);
      if (expanded && $(".vp-all")) $(".vp-all").open = true;
    } catch (e) {
      toast(e instanceof SyntaxError ? "Invalid JSON. Paste the complete export." : e.message, null, true);
    } finally {
      writing = false;
      for (const control of controls) control.disabled = false;
    }
  }
  // Where in the plan an upgrade goes to come between two others, by their places in `source`.
  // Timeline order is not priority order, so "before the next bar" can jump ahead of the
  // previous one too. Try both and keep the one that starts closest to `want`.
  function squeeze(source, i, { prev = null, next = null, worker, lane, want, loose }) {
    const options = [
      next !== null && { anchor: next, after: false },
      prev !== null && { anchor: prev, after: true },
      next === null && prev === null && { anchor: null, after: true },
    ].filter(Boolean);
    // Auto-assigned neighbors stay on this builder, so the gap you chose keeps its shape.
    const pins = lane ? [prev, next].filter(n => n !== null).flatMap(n => B.group(source, n)).filter(n => !source[n].lane) : [];
    const moving = B.group(source, i);
    let best;
    for (const option of options) {
      const plan = source.slice();
      for (const n of moving) plan[n] = { ...plan[n] };
      const moved = plan[i];
      for (const n of pins) plan[n] = { ...plan[n], lane };
      // The running level can't move, so the rest leaves it behind.
      if (loose) delete moved.joined;
      B.move(plan, i, { ...option, lane });
      const list = goals(plan);
      forecast(visible(), list, board.now, plan);
      const job = list.find((g) => g.i === plan.indexOf(moved));
      if (!job?.start) continue;
      const score = (job.worker === worker ? 0 : 1e12) + Math.abs(job.start - want);
      if (!best || score < best.score) best = { ...option, score, job, list };
    }
    return best && { ...best, pins };
  }
  // Move upgrades just added to the end of the plan into the gap the picker was opened for.
  // Returns where they went, for the message.
  function insertSteps(plan, steps, { lane: row, prev, next }, lane) {
    const timed = steps.find(s => catalog[s.id].levels[s.target].seconds > 0);
    if (!timed) return "";
    const want = prev?.end ?? board.now, i = plan.indexOf(timed);
    const best = squeeze(plan, i, { prev: prev?.live ? null : prev?.i, next: next?.i, worker: row.name, lane, want });
    if (!best) return "";
    for (const n of best.pins) plan[n].lane = lane;
    // If the place doesn't hold, upgrades for later give way by following it in the plan. The same
    // upgrade could take this copy, as copies are alike, and leave its own that isn't ready yet.
    // Others in that row could keep a time this one is too long to fit in front of.
    const order = plan.slice(), entries = list => list.map(g => plan[g.i]);
    const same = entries(board.planned.filter(g => g.id === timed.id && g.target === timed.target && g.start > want));
    const later = entries(next ? row.bars.slice(row.bars.indexOf(next)) : []);
    const there = job => job?.worker === row.name && job.start >= want && !(job.start > next?.start);
    let placed;
    for (const yielding of [[], same, later, [...new Set([...later, ...same])]]) {
      if (placed && !yielding.length) continue;
      plan.splice(0, plan.length, ...order);
      B.move(plan, i, { anchor: best.anchor, after: best.after, lane });
      let last = timed;
      for (const g of yielding) {
        B.move(plan, plan.indexOf(g), { anchor: plan.indexOf(last), after: true });
        last = g;
      }
      const list = goals(plan);
      forecast(visible(), list, board.now, plan);
      const job = list.find(g => g.i === plan.indexOf(timed)), found = there(job);
      if (found || !placed) placed = { job, list, found, plan: plan.slice() };
      if (found) break;
    }
    plan.splice(0, plan.length, ...placed.plan);
    const { job, list, found } = placed;
    const text = `${found ? where({ prev, next }) + ", starting" : "and starts"} ${shortDate(job.start)}`;
    // Whatever is added next follows these, up to the first level that has to wait.
    let last = job;
    for (const s of steps.slice(steps.indexOf(timed) + 1)) {
      const g = list.find(g => goalKey(g) === goalKey(s));
      if (g?.start === last.end) last = g;
    }
    spot = { ...spot, at: goalKey(last), after: true };
    reopen = plan.indexOf(timed);
    return text;
  }
  // Drops change queue priority and assignment. The scheduler still owns
  // start times, including timers and prerequisites on other builders.
  function dropTarget(d) {
    const hit = document.elementFromPoint(d.x, d.y);
    if (d.card != null) {
      const row = hit?.closest("[data-card]");
      if (!row || row.dataset.card === d.card) return;
      const card = +d.card, anchor = +row.dataset.card;
      const box = row.getBoundingClientRect();
      const after = d.y > box.top + box.height / 2;
      if (!B.moveCard(active.plan.slice(), board.cards, card, anchor, after)) return;
      return { el: row, card, anchor, after, label: after ? "Move below" : "Move above" };
    }
    // Find the row under the finger, or the nearest one when it sits in a gap between rows.
    let track = hit?.closest(".vp-chart [data-track]");
    if (!track && d.block) {
      const rows = [...document.querySelectorAll(".vp-chart [data-track]")].map((row) => {
        const box = row.getBoundingClientRect();
        return { row, gap: d.y < box.top ? box.top - d.y : d.y > box.bottom ? d.y - box.bottom : 0, box };
      }).filter(({ gap, box }) => gap <= 16 && d.x >= box.left && d.x <= box.right).sort((a,b) => a.gap - b.gap);
      track = rows[0]?.row;
    }
    if (!track || !d.block) return;
    const from = +d.block.closest("[data-track]").dataset.track;
    const to = +track.dataset.track;
    if (from !== to && (from >= board.count || to >= board.count)) return;
    const el = track.querySelector(".vp-gantt");
    const day = parseFloat(getComputedStyle(el).getPropertyValue("--day"));
    const origin = el.getBoundingClientRect().left;
    const timeAt = (x) => board.from + (x - origin) / day * 86400;
    const bars = [...el.querySelectorAll("[data-drag]")].sort((a,b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left);
    const index = bars.findIndex((bar) => {
      const box = bar.getBoundingClientRect();
      return d.x < box.left + box.width / 2;
    });
    const next = bars[index], prev = index < 0 ? bars.at(-1) : bars[index - 1];
    if (next === d.block || prev === d.block) return;
    const lane = to < board.count ? to + 1 : null;
    // Recalculate only when crossing into a different insertion slot.
    if (d.drop?.el === el && d.drop.prev === prev && d.drop.next === next) return d.drop;
    // Start where the finger is: right after the previous bar, or now when there is none.
    const want = prev ? timeAt(prev.getBoundingClientRect().right) : Math.max(board.now, timeAt(d.x) - 3600);
    const best = squeeze(active.plan, d.i, { prev: prev && +prev.dataset.drag, next: next && +next.dataset.drag, worker: board.lanes[to].name, lane, want, loose: d.loose });
    if (!best) return;
    const affected = impact(best.list).length;
    return { el, prev, next, anchor: best.anchor, after: best.after, lane, pins: best.pins, loose: d.loose, affected,
      mark: (best.job.start - board.from) / 86400 * day, label: best.job.worker + " · " + shortDate(best.job.start) + (affected ? ` · ${affected} affected` : "") };
  }
  let drag;
  function paintDrag() {
    const d = drag;
    if (!d.source.isConnected) return stopDrag();
    d.drop?.el.classList.remove("vp-before", "vp-after");
    d.drop = dropTarget(d);
    if (d.drop) {
      const { el, mark, after } = d.drop;
      if (mark != null) el.style.setProperty("--mark", mark + "px");
      el.classList.add(after ? "vp-after" : "vp-before");
    }
    // The icon floats just above the finger; its pointer marks the exact drop point.
    d.chip.classList.toggle("vp-drag-none", !d.drop);
    d.chip.classList.toggle("vp-drag-warning", !!d.drop?.affected);
    d.chip.setAttribute("aria-label", `${d.drop?.label || "Move"} · ${d.title}`);
    const below = d.y < d.chip.offsetHeight + 24;
    d.chip.classList.toggle("vp-drag-below", below);
    d.chip.style.left = Math.max(4, Math.min(d.x - d.chip.offsetWidth / 2, innerWidth - d.chip.offsetWidth - 4)) + "px";
    d.chip.style.top = (below ? d.y + 18 : d.y - d.chip.offsetHeight - 14) + "px";
    d.chip.style.setProperty("--tip", Math.max(10, Math.min(d.x - parseFloat(d.chip.style.left), d.chip.offsetWidth - 10)) + "px");
    // Keep long queues and zoomed timelines reachable while holding a drag.
    const delta = (x, lo, hi) => x < lo + 28 ? -10 : x > hi - 28 ? 10 : 0;
    const dy = delta(d.y, 0, innerHeight);
    const scroll = document.elementFromPoint(d.x, d.y)?.closest(".vp-scroll");
    const dx = scroll && delta(d.x, scroll.querySelector(".vp-label").getBoundingClientRect().right, scroll.getBoundingClientRect().right);
    if (dy || dx) d.frame = requestAnimationFrame(() => {
      const top = scrollY, left = scroll?.scrollLeft;
      if (dy) window.scrollBy(0, dy);
      if (dx) scroll.scrollLeft += dx;
      if (top !== scrollY || left !== scroll?.scrollLeft) paintDrag();
    });
  }
  function stopDrag() {
    if (!drag) return;
    const d = drag;
    drag = null;
    clearTimeout(d.timer);
    cancelAnimationFrame(d.frame);
    d.chip?.remove();
    d.drop?.el.classList.remove("vp-before", "vp-after");
    d.source.classList.remove("vp-lifted");
    if (d.source.hasPointerCapture(d.id)) d.source.releasePointerCapture(d.id);
  }
  // Native scrolling wins until a stationary half-second hold. Capturing
  // immediately or disabling touch-action would steal ordinary swipes.
  document.addEventListener("pointerdown", (e) => {
    const source = e.target.closest("[data-drag]");
    if (!source || writing || drag || !e.isPrimary || e.button !== 0) return;
    const i = +source.dataset.drag;
    const d = drag = { source, i, id: e.pointerId, x: e.clientX, y: e.clientY,
      block: source.closest(".vp-block"), loose: source.hasAttribute("data-loose"), card: source.closest("[data-card]")?.dataset.card,
      title: source.getAttribute("aria-label").split(" · ").slice(0,2).join(" · ") };
    d.timer = setTimeout(() => {
      if (drag !== d || !source.isConnected || writing) return stopDrag();
      source.setPointerCapture(d.id);
      source.classList.add("vp-lifted");
      d.chip = document.createElement("div");
      d.chip.className = "vp-drag-chip";
      d.chip.setAttribute("role", "status");
      // Only the upgrade's icon, with its current level at lower left like the bar.
      const art = source.querySelector(".vp-art")?.cloneNode(true);
      if (art) d.chip.append(art);
      else d.chip.textContent = d.title;
      // Inside .vp so the level square keeps its game styling.
      ($(".vp") || document.body).append(d.chip);
      paintDrag();
    }, 500);
  });
  function preventHeldScroll(e) {
    if (drag?.chip && e.cancelable) e.preventDefault();
  }
  document.addEventListener("contextmenu", e => {
    if (e.target.closest("[data-drag]")) e.preventDefault();
  });
  document.addEventListener("pointermove", (e) => {
    const d = drag;
    if (!d || e.pointerId !== d.id) return;
    if (!d.chip) {
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 8) stopDrag();
      return;
    }
    d.x = e.clientX;
    d.y = e.clientY;
    cancelAnimationFrame(d.frame);
    paintDrag();
  });
  document.addEventListener("pointerup", (e) => {
    const d = drag;
    if (!d || e.pointerId !== d.id) return;
    if (d.chip) {
      // A captured pointer also produces a click on the original bar.
      const skip = (event) => event.stopPropagation();
      d.source.addEventListener("click", skip, {once: true});
      setTimeout(() => d.source.removeEventListener("click", skip), 400);
      // Drop exactly where the preview was showing, even if the finger shifts on release.
      const target = d.source.isConnected && d.drop;
      if (target) run(() => handle("move", d.i, target));
    }
    stopDrag();
  });
  document.addEventListener("lostpointercapture", (e) => {
    if (e.pointerId === drag?.id && e.target === drag.source) stopDrag();
  });
  document.addEventListener("pointercancel", (e) => {
    if (e.pointerId === drag?.id) stopDrag();
  });
  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape") return;
    stopDrag();
    if ($("#vp-inspect") && !$(".vp-dialog")) closeCard();
  });
  window.addEventListener("blur", stopDrag);
  document.addEventListener("toggle", ({ target }) => {
    if (!target.isConnected) return;
    const { month, year, kind, schedule: key } = target.dataset || {};
    if (month || year) digging().open[target.open ? "add" : "delete"](month ? kind + month : year);
    if (month && target.open) fillMonth(target);
    const items = target.open && target.querySelector("[data-chapter-items]");
    if (items) fillChapter(items);
    if (!key) return;
    if (target.open) openSchedules.add(key);
    else openSchedules.delete(key);
  }, true);
  // Leaving the page leaves its dialog too. This runs before the next page is drawn.
  addEventListener("hashchange", () => { for (const box of document.querySelectorAll(".vp-dialog")) box.close(); });
  document.addEventListener("keydown", e => {
    const row = e.target.closest(".vp-gear")?.closest("[data-card]");
    if (!row || !["ArrowUp","ArrowDown"].includes(e.key)) return;
    e.preventDefault();
    const card = +row.dataset.card, after = e.key === "ArrowDown";
    const anchor = card + (after ? 1 : -1);
    if (board.cards[anchor]) run(() => handle("move",0,{ card, anchor, after }))
      .then(() => document.querySelectorAll(".vp-gear")[anchor]?.focus());
  });
  document.addEventListener("click", (e) => {
    if (e.target.closest("#vp-pick")) {
      spot = null;
      gatherChoices();
      return chooseUpgrade();
    }
    if (e.target.closest("[data-close-card]")) return closeCard();
    const pin = e.target.closest("[data-insert]");
    if (pin) return insertBeside(pin.dataset.insert);
    // From a missing building, start with that building.
    const need = e.target.closest("[data-need]");
    if (need) {
      const [id, level] = need.dataset.need.split("-").map(Number);
      spot = null;
      gatherChoices();
      const fits = board.choices.filter(p => p.r.id === id && p.level < level && topLevel(p.r) >= level);
      if (!fits.length) return toast(need.title + " isn’t something you can add to the plan now");
      choice = optionKey(fits.at(-1));
      return chooseUpgrade("", "", true);
    }
    const range = e.target.closest("[data-need-range]");
    if (range) {
      needRange = range.dataset.needRange;
      $(".vp-resources").outerHTML = resourcePanel();
      return $(`[data-need-range="${needRange}"]`).focus();
    }
    const showGoal = !e.target.closest("[data-v]") && e.target.closest(".vp-row")?.querySelector("[data-show-goal]");
    if (showGoal) return showOnChart(blockForGoal(+showGoal.dataset.showGoal));
    const undated = e.target.closest("[data-undated]");
    if (undated) return inspectUndated(undated);
    if (e.target.closest("[data-show-conflict]")) {
      const bad = [...document.querySelectorAll(".vp-chart .vp-conflict")].sort((a,b) => a.offsetLeft - b.offsetLeft)[0];
      return showOnChart(bad);
    }
    const upNext = e.target.closest("[data-plan-next]");
    if (upNext) {
      planNext = { worker: overviewBoard.cards[+upNext.dataset.planNext].worker || "Builder" };
      location.hash = "#/village/plan/edit";
      return;
    }
    const boost = e.target.closest("[data-boost]");
    if (boost) return editBoost(+boost.dataset.boost);
    const pass = e.target.closest("[data-gold-pass]");
    if (pass) return editGoldPass(+pass.dataset.goldPass);
    const jump = e.target.closest("[data-show-event]");
    if (jump) {
      const scroll = $(".vp-scroll");
      const start = active.events[+jump.dataset.showEvent].start;
      const day = parseFloat(getComputedStyle(scroll.firstElementChild).getPropertyValue("--day"));
      scroll.scrollLeft = Math.max(0, (start - board.from) / 86400 * day - scroll.clientWidth * .12);
      scroll.scrollIntoView({block:"center"});
      return;
    }
    const event = e.target.closest(".vp [data-event]");
    if (event) return editEvent(+event.dataset.event);
    const scale = e.target.closest("[data-zoom]");
    if (scale) {
      zoom = scale.dataset.zoom;
      for (const b of document.querySelectorAll("[data-zoom]")) b.setAttribute("aria-pressed", b === scale);
      layoutChart();
      return;
    }
    const scaleBy = e.target.closest("[data-chart-scale]");
    if (scaleBy && scaleChart) {
      const day = parseFloat(getComputedStyle($(".vp-scroll").firstElementChild).getPropertyValue("--day"));
      scaleChart(day * +scaleBy.dataset.chartScale);
      return;
    }
    const block = e.target.closest("[data-block]");
    if (block) return inspect(block);
    const past = e.target.closest("[data-past]");
    if (past) return inspectPast(past);
    const bar = e.target.closest("[data-road]");
    if (bar) return showRoadBar(bar);
    const dayToggle = e.target.closest("[data-day-toggle]");
    if (dayToggle) {
      const body = $("#vp-day-body");
      body.hidden = !body.hidden;
      dayToggle.setAttribute("aria-expanded", String(!body.hidden));
      if (body.hidden) localStorage.setItem("cr.dayClosed", "1");
      else localStorage.removeItem("cr.dayClosed");
      return scrub(+$("#vp-date").value);
    }
    const roadRange = e.target.closest("[data-road-range]");
    if (roadRange) {
      wholePlan = roadRange.dataset.roadRange === "all";
      const at = +$("#vp-date").value;
      $(".vp-road").outerHTML = roadPanel();
      scrub(at);
      return;
    }
    if (e.target.closest("[data-today]")) return scrub(road.now);
    const chapter = e.target.closest("[data-chapter]");
    if (chapter) return editChapter(+chapter.dataset.chapter);
    const meter = e.target.closest(".vp-meter");
    if (meter) {
      const sample = visible().find(r => r.group === meter.dataset.group);
      planNext = { view: sample ? [topGroup(sample), subKey(sample)] : [] };
      location.hash = "#/village/plan/edit";
      return;
    }
    // The link itself opens Edit plan.
    if (e.target.closest("[data-add]")) {
      planNext = { view: [] };
      return;
    }
    const snapshot = e.target.closest("[data-compare]");
    if (snapshot) {
      compareWith(+snapshot.dataset.compare).then(() => $("#vp-changes")?.closest(".vp-panel").scrollIntoView({ block: "start", behavior: "smooth" }));
      return;
    }
    if (e.target.closest("[data-rename]")) return rename();
    const b = e.target.closest("button[data-v]");
    if (!b) return;
    if (b.dataset.v === "file") return $("#vp-file").click();
    if (b.dataset.v === "cloud-hook-edit") return VillageCloud.editHook(+b.dataset.i, { dialog, toast });
    if (b.dataset.v === "cloud-use-code") return VillageCloud.useCode({ dialog, toast });
    run(() => handle(b.dataset.v, +b.dataset.i));
  });
  document.addEventListener("change", (e) => {
    const t = e.target;
    if (t.matches("[data-card-columns]")) {
      localStorage.setItem("cr.pickerColumns", t.value);
      applyColumns($(".vp-options",t.closest("dialog")));
    }
    if (t.matches("[data-lane]")) run(() => handle("assign", +t.dataset.lane, +t.value));
    if (t.matches("[data-cloud-keep]")) run(() => VillageCloud.toggle(+t.dataset.cloudKeep, t.checked).catch((e) => { t.checked = !t.checked; throw e; }));
    if (t.id === "vp-switch") {
      select(t.value, true);
      render();
    }
    if (t.id === "vp-compare") {
      compareWith(Number.isInteger(+t.value) && +t.value > 1000 ? +t.value : t.value);
    }
    if (t.id === "vp-file" && t.files.length) {
      const file = t.files[0];
      t.value = "";
      run(async () => {
        if (file.size > 64000000) throw Error("File exceeds 64 MB.");
        await ingest(JSON.parse(await file.text()));
      });
    }
  });
  document.addEventListener("input", (e) => {
    if (e.target.id === "vp-date") {
      const at = +e.target.value;
      cancelAnimationFrame(road.frame);
      road.frame = requestAnimationFrame(() => { if ($("#vp-date")) scrub(at); });
    }
  });
  document.addEventListener(
    "error",
    (e) => {
      if (e.target.matches?.(".vp-icon img, .vp-portrait .lv")) e.target.remove();
    },
    true,
  );
  return { home, show, detail, category, member, frame, now };
})();
