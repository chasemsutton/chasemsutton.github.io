"use strict";
const Planner = (() => {
  const M = VillageModel,
    B = BuilderSchedule,
    previewSite = location.hostname === "chasemsutton.github.io";
  let board, zoom = "day", zoomDay, choice = "";
  const openSchedules = new Set();
  let overviewBoard;
  let db,
    catalog,
    active,
    villages = [],
    rows = [],
    builder = false,
    search = "",
    filter = "all",
    group = "",
    compare = 1;
  let error = "",
    loading,
    writing = false;
  const current = () => active?.exports[0];
  const page = () => location.hash.split("/")[2] || "overview";
  const dates = (t) =>
    new Date(t * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  const finishDate = new Intl.DateTimeFormat(undefined, {
    month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  });
  const visible = () => rows.filter((r) => r.builder === builder);
  const newCopies = () => M.purchases(rows, catalog, builder);
  const sum = M.total;
  const button = (act, label, id = "", cls = "") =>
    `<button type="button" class="${cls}" data-v="${act}" data-i="${esc(id)}">${label}</button>`;
  const heading = (name, side = "") => `<div class="vp-title"><h2>${name}</h2>${side}</div>`;
  const note = (msg) => `<p class="vp-muted">${msg}</p>`;
  const tag = () => (active?.tag === "#DEMO" ? "Sample village" : active?.tag);
  function toast(msg, undo) {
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
  function villageRows(village) {
    const list = M.inventory(village.exports[0], catalog), seats = (village.seats || []).slice();
    for (const r of list) {
      const at = r.end ? seats.findIndex((s) => s.id === r.id && s.builder === r.builder && s.end === r.end) : -1;
      if (at >= 0) r.lane = seats.splice(at, 1)[0].lane;
    }
    return M.begin(list, village.started, catalog, village.exports[0].timestamp);
  }
  function select(key, apply = false) {
    active = villages.find((v) => v.tag === key) || villages[0];
    rows = active ? villageRows(active) : [];
    compare = 1;
    if (active) {
      localStorage.setItem("cr.current", active.tag);
      if (apply) {
        const bh = rows.find((r) => r.id === 1000034);
        if (bh) localStorage.setItem("cr.bh", bh.level);
        S.th = rows.find((r) => r.id === 1000001).level;
        S.lvl = {};
        localStorage.setItem("cr.th", S.th);
        syncSettings();
      }
    }
  }
  const readAll = () =>
    new Promise((resolve, reject) => {
      const req = db.transaction("villages").objectStore("villages").getAll();
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  async function load() {
    if (!db)
      db = await new Promise((resolve, reject) => {
        const req = indexedDB.open("clashref-planner-v1", 1);
        req.onupgradeneeded = () => req.result.createObjectStore("villages", { keyPath: "tag" });
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(Error("Browser storage unavailable. Allow site data and reload."));
      });
    const [all, lookup] = await Promise.all([readAll(), fetch("data/planner.json?v=3").then((r) => r.json())]);
    villages = all.map((v) => ({ ...v, plan: M.checkPlan(v.plan) }));
    catalog = lookup;
    select(localStorage.getItem("cr.current"));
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
  async function save(next, remove = false, apply = false) {
    if (!remove) {
      next.plan = M.checkPlan(next.plan);
      next.events = M.checkEvents(next.events);
      next.boosts = M.checkBoosts(next.boosts);
      next.goldPass = M.checkGoldPass(next.goldPass);
      next.seats = M.checkSeats(next.seats);
      // A newer export already includes these.
      next.started = M.checkStarted(next.started).filter((s) => s.start >= next.exports[0].timestamp);
    }
    await new Promise((ok, fail) => {
      const tx = db.transaction("villages", "readwrite"),
        store = tx.objectStore("villages"),
        read = store.get(next.tag);
      read.onsuccess = () => {
        if (read.result?.version !== next.version) {
          tx.abort();
          return;
        }
        if (remove) store.delete(next.tag);
        else store.put({ ...next, version: crypto.randomUUID() });
      };
      tx.oncomplete = ok;
      tx.onabort = () =>
        fail(Error(tx.error?.message || "This village changed in another tab. Reload before editing."));
    });
    villages = await readAll();
    select(next.tag, apply);
  }
  async function ingest(input) {
    const backup = input?.format === "clashref-1";
    const snapshots = backup ? input.exports : [input];
    if (!Array.isArray(snapshots) || !snapshots.length) throw Error("Empty backup.");
    snapshots.forEach(M.check);
    const key = snapshots[0].tag;
    if (snapshots.some((x) => x.tag !== key)) throw Error("Backups must contain one village.");
    const prior = villages.find((v) => v.tag === key);
    if (backup && prior && !confirm("Merge this history and replace the local plan for " + key + "?")) return;
    const next = {
      ...prior,
      tag: key,
      plan: backup ? M.checkPlan(input.plan) : prior?.plan || [],
      events: backup && input.events !== undefined ? M.checkEvents(input.events) : prior?.events || [],
      boosts: backup && input.boosts !== undefined ? M.checkBoosts(input.boosts) : prior?.boosts || [],
      goldPass: backup && input.goldPass !== undefined ? M.checkGoldPass(input.goldPass) : prior?.goldPass || [],
      started: backup && input.started !== undefined ? M.checkStarted(input.started) : prior?.started || [],
      exports: M.merge(snapshots, prior?.exports || []),
    };
    if (prior && next.exports[0].timestamp > prior.exports[0].timestamp) {
      const before = villageRows(prior);
      next.seats = M.carrySeats([false, true].flatMap((base) =>
        [...B.seats(before.filter((r) => r.builder === base), base)]), M.inventory(next.exports[0], catalog));
    }
    const duplicate = prior && prior.exports.length === next.exports.length;
    await save(next, false, true);
    builder = false;
    group = "";
    search = "";
    filter = "all";
    location.hash = "#/village";
    toast(
      key === "#DEMO"
        ? "Sample village ready"
        : backup
          ? "Backup restored"
          : duplicate
            ? "Already imported"
            : "Saved on this device",
    );
  }
  function home() {
    app.insertAdjacentHTML(
      "afterbegin",
      `<div class="vp vp-entry"><a href="#/village"><img src="crest.svg" width="40" height="45" alt=""><span><strong>ClashPlan</strong><small id="vp-summary">Import an export or try the sample planner</small></span><b>›</b></a>${previewSite ? '<div class="vp-preview">Planner preview · <a href="https://clashref.github.io/">Main reference ↗</a></div>' : ""}</div>`,
    );
    ready().then(() => {
      if (active && $("#vp-summary"))
        $("#vp-summary").textContent =
          tag() + " · " + active.plan.length + " in plan · " + active.exports.length + " exports";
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
      badge.title = tag() + " · " + sum(own) + " owned";
      if (own.every((r) => r.cap && r.level >= r.cap)) badge.classList.add("vp-max");
      label.append(badge);
    }
  }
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
    const parts = [...totals].map(([k, n]) => fmt(n) + " " + k);
    parts.push(seconds ? fmtDuration(seconds) : "Instant");
    return note(
      "<b>To your hall cap · " +
        fmt(steps) +
        " upgrade" +
        (steps === 1 ? "" : "s") +
        "</b><br>" +
        esc(parts.join(" · ")) +
        "<br>Across owned copies, excluding upgrades in progress." +
        (missing ? " Some costs or times are unavailable." : ""),
    );
  }
  async function detail(cat, u) {
    const hash = location.hash;
    await ready();
    if (hash !== location.hash || !active) return;
    const own = rows.filter((r) => r.full === u.n && r.category === cat.id);
    if (!own.length) return;
    $("#vp-detail")?.remove();
    app.insertAdjacentHTML(
      "afterbegin",
      `<div id="vp-detail" class="vp vp-panel">${heading(`<a href="#/village">${esc(tag())}</a>`, "Your levels")}${own.map((r) => row(r, true)).join("")}${remaining(own)}</div>`,
    );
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
  function columnControl(view) {
    const selected = Number(localStorage.getItem("cr." + view + "Columns")) || 0;
    return `<label class="vp-column-control">Columns <select data-card-columns="${view}" aria-label="${view === "picker" ? "Upgrade picker" : "Upgrades"} columns">${[0,1,2,3,4,5,6].map(n => `<option value="${n}" ${n === selected ? "selected" : ""}>${n || "Auto"}</option>`).join("")}</select></label>`;
  }
  function applyColumns(el, view) {
    const count = Number(localStorage.getItem("cr." + view + "Columns"));
    if (count >= 1 && count <= 6) {
      el.dataset.columns = count;
      el.style.setProperty("--vp-columns", count);
    } else {
      delete el.dataset.columns;
      el.style.removeProperty("--vp-columns");
    }
  }
  const levelLegend = () => `<div class="vp-level-legend">${levelSquare("#")} Current ${levelSquare("#", "vp-level-blue")} Hall max ${levelSquare("#", "vp-level-gold")} Game max</div>`;
  function gameCost(cost, format = amount => fmt(amount).replaceAll(",", " ")) {
    return `<span class="vp-game-costs">${(cost?.costs || []).map(([resource, amount]) => {
      const keys = resource.split(" or ");
      return `<span class="vp-game-cost" aria-label="${esc(fmt(amount) + " " + resource)}" title="${esc(resource)}"><b>${format(amount)}</b>${keys.map(k => {
        const key = k.replace(/^Builder /, "");
        return RESOURCE_ICONS[key] ? img("https://static.wikia.nocookie.net/clashofclans/images/" + RESOURCE_ICONS[key], k, "resource-icon") : `<span>${esc(k)}</span>`;
      }).join('<span class="vp-cost-or">or</span>')}</span>`;
    }).join("")}</span>`;
  }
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
  function upgradeCard(r, placement = "") {
    const g = M.candidate(rows, active.plan, r), cost = !r.end && price(r.next, r.category);
    const state = r.end ? "Upgrading" : r.cap && r.level >= r.cap ? "At cap" : r.next ? "Queued" : catalog[r.id]?.note || (catalog[r.id]?.helper ? "Helper" : "No level data");
    return `<article class="vp-upgrade-card" data-owned="${r.id}-${r.level}" ${placement}>${gameCost(cost)}${artwork(r, r.level, true, r.count)}
      <strong>${name(r)}</strong>
      ${cost ? `<small>${cost.seconds === null ? "Time unknown" : cost.seconds ? fmtDuration(cost.seconds) : "Instant"} → ${r.level + 1}</small>` : ""}
      ${g ? button("add", "+ Plan", rows.indexOf(r), "vp-plus") : `<small class="vp-card-state">${esc(state)}</small>`}</article>`;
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
  function price(u, category, goldPass = goldPassAt()) {
    if (!u) return null;
    const d = discountsFor(category, goldPass),
      amounts = [u.cost].flat(),
      resources = [u.resource].flat();
    const parts = amounts.map((n, i) => [resources[i], Math.round(n * d.cost)]).filter(([, n]) => n > 0);
    const costs =
      u.payment === "any" && parts.length ? [[parts.map((p) => p[0]).join(" or "), parts[0][1]]] : parts;
    const seconds = Number.isFinite(u.seconds) ? Math.round(u.seconds * d.time) : null;
    const time = seconds === null ? "Time unknown" : seconds ? fmtDuration(seconds) : "Instant";
    const pass = GOLD_PASS_EXCLUDED.includes(category) ? 0 : goldPass;
    return { costs, seconds, text: [...costs.map(([k, n]) => fmt(n) + " " + k), time,
      ...(pass ? [`Gold Pass ${pass}%`] : [])].join(" · ") };
  }
  function row(r, compact = false) {
    const max = r.cap && r.level >= r.cap,
      g = M.candidate(rows, active.plan, r);
    const state = r.end ? "Upgrading" : max ? "At cap" : r.next ? "Planned" :
      catalog[r.id]?.helper ? "Helper" : catalog[r.id]?.note || "No data";
    return `<div class="vp-row">${compact ? "" : icon(r)}<div>${compact ? "" : `<strong>${name(r)}</strong>`}<small>Lv ${r.level}${r.cap ? " / " + r.cap : ""}${r.count > 1 ? " × " + r.count : ""}</small>
      ${r.next && !r.end ? `<small>${esc(price(r.next, r.category).text)}</small>` : ""}</div>
      ${g ? button("add", "+ Plan", rows.indexOf(r), "vp-plus") : `<small>${state}</small>`}</div>`;
  }
  const chevron = '<svg class="vp-job-arrow" width="9" height="14" viewBox="0 0 9 14" aria-hidden="true"><path d="M1.5 1.5 7 7l-5.5 5.5"/></svg>';
  // The weekday is enough within a week; later finishes add the date.
  const cardDate = (time) => {
    const day = railWeekday.format(time * 1000);
    return time - Date.now() / 1000 < 6 * 86400 ? `${day} ${railTime.format(time * 1000)}` : `${day}, ${shortDate(time)}`;
  };
  // The first planned upgrade on the same builder, Laboratory or Pet House.
  const nextJob = (r) => overviewBoard.lanes.find(l => l.name === r.worker)?.jobs.find(j => !j.live);
  // One builder: the upgrade it is on, the one planned after it, and when it is free.
  function jobCard(r) {
    const { now } = overviewBoard, start = r.startedAt || current().timestamp;
    const duration = r.startedAt ? 0 : price(catalog[r.id]?.levels[r.level + 1], r.category, 0)?.seconds;
    const next = nextJob(r), ready = r.end <= now, i = overviewBoard.timers.indexOf(r);
    const waiting = ready && next && next.start > now;
    const plan = (label, cls) => `<button type="button" class="${cls}" data-plan-next="${i}" aria-label="Plan the next upgrade for ${esc(r.worker || "this builder")}">${label}</button>`;
    const foot = !ready ? `<div class="vp-job-foot" title="${dates(r.end)}">${esc(cardDate(r.end))}</div>`
      : waiting ? `<div class="vp-job-foot" title="Waiting for an earlier level">Next ${esc(cardDate(next.start))}</div>`
      : next ? `<button type="button" class="vp-job-foot vp-job-go" data-v="start" data-i="${i}"><span>Start ${esc(next.r.name)}</span></button>`
      : plan("<span>Plan next upgrade</span>", "vp-job-foot vp-job-go");
    return `<article class="vp-timer vp-job-card" data-timer-end="${r.end}" data-duration="${Math.max(duration || 0, r.workEnd - start, 1)}"
        data-work-start="${start}" data-work-end="${r.workEnd}" data-category="${esc(r.category || "")}" ${ready ? "data-free" : ""} ${waiting ? `data-wait="${next.start}"` : ""}>
      <div class="vp-job-head"><strong class="vp-time-left" data-end="${r.end}"></strong>${r.worker ? `<span class="vp-job-who">${esc(r.worker)}</span>` : ""}</div>
      <div class="vp-job-flow">
        <div class="vp-job-now" title="${esc(r.name)} → ${r.level + 1}">${artwork(r, ready ? r.level + 1 : r.level, false)}<small>${name(r)}</small></div>
        ${chevron}
        ${next ? `<div class="vp-job-next" title="Next: ${esc(next.r.name)} → ${next.target}">${artwork(next.r, next.target - 1, false)}<small>${name(next.r)}</small></div>`
          : `<div class="vp-job-next">${plan('<b aria-hidden="true">+</b><small>Plan next</small>', "vp-job-plan")}</div>`}
      </div>
      ${foot}
      <progress max="1" value="0" aria-label="${esc(r.name)} upgrade progress"></progress>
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
    const workers = items.filter(r => B.track(r) === "Builder"),
      research = items.filter(r => B.track(r) !== "Builder");
    return `<section class="vp-panel vp-timers" data-timers="${cooldown ? "cooldowns" : "upgrades"}">${heading(cooldown ? "Cooldowns" : "Upgrades in progress", counter(items))}
      ${cooldown ? `<div class="vp-timer-grid">${items.map(card).join("")}</div>` :
        `<div class="vp-timer-grid vp-builders">${workers.map(card).join("")}</div>${research.length ? `<div class="vp-timer-grid vp-research">${research.sort((a,b) => Number(B.track(a) === "Pet House") - Number(B.track(b) === "Pet House")).map(card).join("")}</div>` : ""}`}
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
  const emptyPlan = () => '<div class="vp-empty">No upgrades queued.<a href="#/village/upgrades">Choose an upgrade →</a></div>';
  const towerReady = () => M.cooldowns(current().boosts, current().timestamp)
    .find(([key]) => key === "clocktower_cooldown")?.[1] || 0;
  function forecast(list, upcoming, now = Math.floor(Date.now() / 1000)) {
    return B.schedule(list, upcoming, builder, now, {
      boosts: active.boosts, stamp: current().timestamp, towerReady: towerReady(),
      purchases: newCopies(),
      costAt: (g, start) => price(catalog[g.id]?.levels[g.target], g.r.category, goldPassAt(start)),
    });
  }
  function overview() {
    const list = visible(),
      hall = list.find((r) => r.id === (builder ? 1000034 : 1000001));
    if (!hall) return note("No Builder Base in this export.");
    const known = list.filter((r) => r.cap),
      max = sum(known.filter((r) => r.level >= r.cap));
    const upcoming = goals();
    overviewBoard = forecast(list, upcoming);
    const timers = overviewBoard.timers.sort((a,b) => a.end - b.end);
    const equipment = B.equipment(upcoming), grouped = new Set(equipment.flatMap(c => c.indices)),
      planned = [...upcoming.filter(g => g.start && !grouped.has(g.i)),
        ...equipment.map(c => ({ ...c, start: upcoming.find(g => g.i === c.indices[0]).start }))]
        .sort((a,b) => a.start - b.start);
    const queue = `<section class="vp-panel vp-up-next">${heading("Up next", counter(planned) + '<a href="#/village/plan">My plan →</a>')}
      ${planned.slice(0, 3).map(g => g.indices ? equipmentRow(g) : goalRow(g)).join("") || emptyPlan()}</section>`;
    return `<section class="vp-hero">
      <div><small>${esc(tag())} &nbsp; / &nbsp; ${builder ? "Builder Base" : "Home Village"}</small>
        <h1>${esc(hall.name)} ${hall.level}</h1>
        <p id="vp-next">${nextUpgrade(timers)}</p>
        <a href="#/village/upgrades">Browse upgrades →</a>
      </div>
      <span class="vp-portrait">${hall.image ? img(hall.image, "", "lv") : ""}<img src="crest.svg" alt=""></span>
    </section>
    <div class="vp-columns">
      <div>${timerCard(timers) || queue}${boostPanel(overviewBoard)}${goldPassPanel()}${timerCard(cooldowns(list), true)}</div>
      <div>${timers.length ? queue : ""}
        <section class="vp-panel">${heading("Level progress", `<small>${max} / ${sum(known)} at cap</small>`)}
          ${[...new Set(known.map((r) => r.group))].map((k) => {
            const items = known.filter((r) => r.group === k),
              done = sum(items.filter((r) => r.level >= r.cap));
            return `<button class="vp-meter" data-group="${esc(k)}"><span>${esc(k)}</span><small>${done} / ${sum(items)}</small><progress aria-label="${esc(k)} at cap" max="${sum(items)}" value="${done}"></progress></button>`;
          }).join("")}
          ${note("Owned copies at their current hall cap. Items without level data appear in Upgrades.")}
        </section>
      </div>
    </div>`;
  }
  function upgrades() {
    const options = (pairs, key) =>
      pairs
        .map(([k, t]) => `<option value="${esc(k)}" ${k === key ? "selected" : ""}>${esc(t)}</option>`)
        .join("");
    return `<div class="vp-plan-title"><h1>Upgrades</h1><a href="#/village/plan">Plan multiple levels →</a></div>
      <div class="vp-list-filters"><input type="search" aria-label="Search village" placeholder="Search your village" id="vp-search" value="${esc(search)}">
      <div id="vp-list-chips"></div></div>
      <section class="vp-panel"><div class="vp-card-tools">${levelLegend()}<label class="vp-column-control">Show <select id="vp-filter" aria-label="Status">${options(
        [
          ["all", "All levels"],
          ["next", "Can plan"],
          ["busy", "Upgrading"],
          ["max", "At cap"],
        ],
        filter,
      )}</select></label>${columnControl("upgrade")}</div><div id="vp-items"></div>${note('For multiple levels or upgrades after a running timer, open <a href="#/village/plan">My plan</a>. Active discounts apply.')}</section>`;
  }
  // Same main groups, sub-categories and order as the upgrade picker.
  function refreshList() {
    const all = visible().map(r => ({ r, top: topGroup(r), level: r.level })).sort(byPickerOrder);
    const tops = pickerGroups.map(([name]) => name).filter(name => all.some(p => p.top === name));
    if (!tops.includes(group)) group = "";
    const subs = new Map();
    for (const p of all) if (p.top === group && !subs.has(subKey(p.r))) subs.set(subKey(p.r), subLabel(p.r));
    if (!subs.has(listSub)) listSub = "";
    const label = name => name === "Lab" && builder ? "Star Lab" : name;
    $("#vp-list-chips").innerHTML = `<div class="vp-groups">${["", ...tops].map(k =>
      `<button data-list-group="${esc(k)}" aria-pressed="${k === group}">${esc(label(k) || "All")}</button>`).join("")}</div>
      ${group && subs.size > 1 ? `<div class="vp-groups vp-subgroups">${[...subs].map(([k, t]) =>
        `<button data-list-sub="${esc(k)}" aria-pressed="${k === listSub}">${esc(t)}</button>`).join("")}</div>` : ""}`;
    const capped = r => r.cap && r.level >= r.cap && !r.end;
    let list = all.map(p => p.r).filter(
      (r) =>
        (!group || topGroup(r) === group && (!listSub || subKey(r) === listSub)) &&
        (!search.trim() || searchScore(searchEntry({ name: r.name, key: r.full, extra: r.hero || "" }), searchTokens(search)) > 0) &&
        (filter === "all" ||
          (filter === "busy" && r.end) ||
          (filter === "next" && M.candidate(rows, active.plan, r)) ||
          (filter === "max" && r.cap && r.level >= r.cap)),
    );
    // Like the picker, items already at cap wait behind a toggle.
    const hidden = filter === "all" && !search.trim() ? list.filter(capped).length : 0;
    if (hidden && !showCapped) list = list.filter(r => !capped(r));
    const toggle = hidden ? `<button class="vp-show-unavailable" data-list-capped>${showCapped ? "Hide" : "Show"} ${hidden} at cap</button>` : "";
    $("#vp-items").innerHTML = (cardGroups(list, upgradeCard, r => r.group, !search.trim()) ||
      note(hidden ? "Everything here is at cap." : "No matching upgrades.")) + toggle;
    applyColumns($("#vp-items"), "upgrade");
  }
  function goals(plan = active.plan) {
    const hall = rows.find(r => r.id === (builder ? 1000034 : 1000001))?.level || 0;
    return plan
      .map((g, i) => ({ ...g, i }))
      .filter(g => g.builder === builder)
      .map(g => {
        const r = rows.find(x => x.id === g.id && x.builder === builder) || M.item(catalog, g.id, builder, 0, hall);
        return {
          ...g,
          r,
          ...M.progress(rows, g),
          cost: price(catalog[g.id]?.levels[g.target], r.category, 0),
        };
      });
  }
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
  function mergeWarning(g) {
    return g.mergeWarnings?.map(({ id, level, count, geared, available }) =>
      `Needs ${count} level ${level} ${geared ? "geared-up " : geared === false ? "non-geared " : ""}${catalog[id].name}${count > 1 ? "s" : ""} (${available} ready at start)`
    ).join(" · ") || "";
  }
  function goalRow(g, editable = false) {
    const when = g.start && g.end > g.start ? `${shortDate(g.start)} – ${shortDate(g.end)}` : g.blocked || g.worker || g.status;
    const warning = mergeWarning(g);
    return `<div class="vp-row ${warning ? "vp-merge-warning" : ""}">${icon(g.r)}
      <div><strong>${isMerge(g) ? "Merge " : ""}${name(g.r)} → ${g.target}</strong>
        <small>${esc(when)}</small>
        ${warning ? `<small class="vp-warning">⚠ ${esc(warning)}</small>` : ""}
        ${g.status === "Planned" ? `<small>${esc(g.cost?.text || "Cost unavailable")}</small>` : ""}</div>
      ${editable ? button("remove", "Remove", g.i) : ""}</div>`;
  }
  function gearQueue() {
    const cards = board.cards;
    if (!cards.length) return "";
    return `<section class="vp-panel">${heading("Equipment", counter(cards))}
      ${cards.map((c,i) => {
        const label = `${c.r.name} · Lv ${c.from} → ${c.to}`;
        const later = active.plan.some(g => g.id === c.r.id && g.builder === c.r.builder && g.target > c.to);
        const extend = !later && c.to < c.r.cap && catalog[c.r.id]?.levels[c.to+1];
        return `<div class="vp-row vp-job" data-card="${i}">
          <button class="vp-gear" data-drag="${c.indices[0]}" aria-label="${esc(label)}" title="Hold to move or use the up and down keys">
            ${icon(c.r)}<span><strong>${esc(c.r.name)}</strong> <span class="vp-range">Lv ${c.from} → ${c.to}</span>
            ${oreCost(c.costs)}</span>
          </button><span class="vp-equipment-controls">
          <button data-v="gear-minus" data-i="${i}" aria-label="Subtract one ${esc(c.r.name)} level" title="${later ? "Adjust the later levels of this equipment first" : "Subtract one level"}" ${later ? "disabled" : ""}>−</button>
          <button data-v="gear-plus" data-i="${i}" aria-label="Add one ${esc(c.r.name)} level" title="${later ? "Later levels are already queued" : c.to >= c.r.cap ? "At hall maximum" : "Add one level"}" ${extend ? "" : "disabled"}>+</button>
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
  let showUnavailable = false, listSub = "", showCapped = false, selectedLane = null, planNext = null;
  const picked = () => board.options.find((p) => optionKey(p) === choice);
  function pickLabel(p) {
    const state = p.unavailable || (p.after ? `Queued to ${p.level}` : p.ready ? "After timer" :
      p.r.purchase ? p.r.merge ? "Merge" : "New purchase" : "");
    return `${artwork(p.r, p.r.level, true, p.count)}<span class="vp-pick-name">${esc(p.r.name)}
      ${state ? `<small class="vp-pick-state">${esc(state)}</small>` : ""}</span>`;
  }
  function composer() {
    const choices = new Map();
    for (const p of board.options) {
      const key = optionKey(p);
      if (!choices.has(key)) choices.set(key, { ...p });
      else choices.get(key).count += p.count;
    }
    const entry = r => searchEntry({ name: r.name, key: r.full, extra: r.group + " " + (r.hero || "") });
    board.choices = [...choices.values()].map(p => ({ ...p, top: topGroup(p.r), entry: entry(p.r) })).sort(byPickerOrder);
    if (!choices.has(choice)) choice = board.choices.length ? optionKey(board.choices[0]) : "";
    // Owned items without level data (B.O.B's Hut, Helper Hut) have nothing to pick.
    const listed = r => Object.keys(catalog[r.id]?.levels || {}).length || catalog[r.id]?.note;
    board.displayChoices = [...board.choices, ...visible().filter(r => listed(r) && !board.choices.some(p => p.r.id === r.id && p.r.level === r.level)).map(r => ({
      r, level: r.level, count: r.count, top: topGroup(r),
      unavailable: !r.cap ? "Level data pending" : r.level >= r.cap ? "At cap" : `Queued to ${r.cap}`,
      entry: entry(r),
    }))].sort(byPickerOrder);
    return `<div class="vp-panel vp-compose">
      <button id="vp-pick" aria-haspopup="dialog" aria-label="Choose upgrade"></button>
      <label>Through<select id="vp-through"></select></label>
      ${button("queue", "+ Add to plan", "", "vp-primary")}</div>`;
  }
  function updatePicker() {
    const p = board.choices.find(p => optionKey(p) === choice);
    $("#vp-pick").innerHTML = p ? pickLabel(p) : "Browse your upgrades";
    $("[data-v=queue]").disabled = !p;
    $("[data-v=queue]").textContent = selectedLane && p && B.track(p.r) === "Builder" ? `+ Add to Builder ${selectedLane}` : "+ Add to plan";
    $("#vp-through").disabled = !p;
    const levels = [];
    for (let target = (p?.level || 0) + 1; p && target <= p.r.cap; target++) {
      if (!catalog[p.r.id].levels[target]) break;
      const action = target === 1 && p.r.purchase ? p.r.merge ? "Merge · " : "Place · " : "";
      levels.push(`<option value="${target}">${action}Lv ${target}</option>`);
    }
    $("#vp-through").innerHTML = levels.join("");
    if (p?.r.purchase && p.level === 0 && !p.r.merge && p.r.next.seconds === 0 && levels.length > 1)
      $("#vp-through").value = "2";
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
  function chooseUpgrade(top = "All", category = "") {
    const all = board.displayChoices;
    const hasPurchases = all.some(p => p.r.purchase);
    const tops = ["All", ...pickerGroups.map(([name]) => name).filter(name => all.some(p => p.top === name)), ...(hasPurchases ? [purchaseGroup] : [])];
    const topLabel = name => name === "Lab" && builder ? "Star Lab" : name;
    const box = dialog("Choose upgrade", `<input type="search" id="vp-find" maxlength="60" placeholder="Search upgrades · aq, edrag, axe…" aria-label="Search upgrades" autofocus>
      <div class="vp-groups">${tops.map(k => `<button data-group-filter="${esc(k)}">${esc(topLabel(k))}</button>`).join("")}</div>
      <div class="vp-groups vp-subgroups" hidden></div>
      <div class="vp-card-tools">${levelLegend()}${columnControl("picker")}</div><div class="vp-options"></div>`);
    const field = $("#vp-find",box), results = $(".vp-options",box), subs = $(".vp-subgroups",box);
    // Search shares the title row with the close button; the title stays for screen readers.
    $(".vp-title h2",box).classList.add("vp-sr");
    $(".vp-title",box).insertBefore(field, $(".vp-title button",box));
    let current = tops.includes(top) ? top : "All", sub = category;
    applyColumns(results, "picker");
    function showSubs() {
      const seen = new Map();
      for (const p of all) if (p.top === current && !seen.has(subKey(p.r))) seen.set(subKey(p.r), subLabel(p.r));
      subs.hidden = seen.size < 2 || current === "All" || current === purchaseGroup;
      subs.innerHTML = subs.hidden ? "" : [...seen].map(([key, label]) =>
        `<button data-sub-filter="${esc(key)}" aria-pressed="${key === sub}">${esc(label)}</button>`).join("");
    }
    function filterOptions() {
      const tokens = searchTokens(field.value);
      const showPurchases = current === purchaseGroup;
      let matches = all.filter(p => showPurchases ? p.r.purchase : current === "All" || p.top === current && (!sub || subKey(p.r) === sub));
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
      const toggle = hidden ? `<button class="vp-show-unavailable" data-show-unavailable>${showUnavailable ? "Hide" : "Show"} ${hidden} maxed or queued</button>` : "";
      results.innerHTML = (cardGroups(matches, (p, placement) => `<button class="vp-pick-card" data-option="${optionKey(p)}" aria-pressed="${choice === optionKey(p)}" ${placement} ${p.unavailable ? "disabled" : ""}>${pickLabel(p)}</button>`,
        p => showPurchases ? purchaseGroup : p.r.group,
        !tokens.length) || note(hidden ? "Everything here is maxed or queued." : "No matching upgrades at this hall level.")) + toggle;
      results.scrollTop = 0;
    }
    field.oninput = () => { current = "All"; sub = ""; filterOptions(); };
    field.onkeydown = e => { if (e.key === "Enter") $("button:not(:disabled)",results)?.click(); };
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
        updatePicker();
        box.close();
      }
    };
    filterOptions();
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
    const now = Math.floor(Date.now() / 1000), ready = towerReady();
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
      : "Add unlock dates to forecast your tiers. The Reference setting applies until you add a schedule.");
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
    const { now, lanes } = board;
    const events = eventsForBase().filter(e => e.end > now);
    const position = (start,end) => `left:calc(var(--day) * ${(Math.max(start,now)-now)/86400});width:calc(var(--day) * ${(end-Math.max(start,now))/86400})`;
    const bands = events.map(e => `<span class="vp-band" style="${position(e.start,e.end)}"></span>`).join("");
    const names = events.map(e => `<button data-event="${e.i}" title="${esc(e.name)} · ${shortDate(e.start)} – ${shortDate(e.end)}" style="${position(e.start,e.end)}">${esc(e.name)}</button>`).join("");
    let conflicts = 0;
    const lines = lanes.map((lane, i) => {
      const free = lane.jobs.at(-1)?.end;
      const availability = free ? `${railDate.format(free * 1000)}<br>${railTime.format(free * 1000)}` : "Free now";
      const bars = lane.jobs.map((g, j) => {
        g.conflicts = B.conflicts(g,events).map(e => e.name);
        const warning = mergeWarning(g), conflict = g.conflicts.length || warning;
        if (conflict) conflicts++;
        const label = [`${isMerge(g) ? "Merge " : ""}${g.r.name} → ${g.target}`, `${shortDate(g.start)} – ${shortDate(g.end)}`,
          g.conflicts.length && "Conflict with " + g.conflicts.join(", "), warning].filter(Boolean).join(" · ");
        return `<button class="vp-block ${g.live ? "vp-live" : ""} ${conflict ? "vp-conflict" : ""}" data-block="${i}-${j}" ${g.live ? "" : `data-drag="${g.i}"`} aria-label="${esc(label)}" title="${esc(label)}"
          style="${position(g.start,g.end)}"><div class="vp-bar-content">${artwork(g.r, g.target - 1, false)}<span class="vp-bar-arrow" aria-hidden="true">→</span>${levelSquare(g.target, `vp-level-target ${capColor(g.r, g.target)}`, "After upgrade")}<span class="vp-bar-copy"><b>${conflict ? "⚠ " : ""}${esc(g.r.name)}</b><small>${compactTime(g.end-g.start)}</small></span></div><i>${g.target}</i></button>`;
      }).join("");
      return `<div class="vp-track" data-track="${i}"><div class="vp-label" title="${lane.name} · ${free ? shortDate(free) : "Free now"}"><b>${lane.name === "Laboratory" ? "Lab" : lane.name}</b><small>${availability}</small></div>
        <div class="vp-gantt"><div class="vp-grid" aria-hidden="true"></div>${bands}${bars || '<span class="vp-idle">Available</span>'}</div></div>`;
    });
    return `<section class="vp-panel vp-chart">
      <div class="vp-title"><h2>Builder timeline</h2>
        <button class="vp-plus" data-event="-1">+ Event</button>
        <div class="vp-zoom"><button data-chart-scale="0.8" aria-label="Zoom out">−</button>${[["day","Day"],["week","Week"],["fit","Fit"]].map(([v,t]) =>
          `<button data-zoom="${v}" aria-pressed="${v === zoom}">${t}</button>`).join("")}<button data-chart-scale="1.25" aria-label="Zoom in">+</button></div>
      </div>
      <div class="vp-scroll" tabindex="0" aria-label="Upgrade schedule"><div>
        ${names ? `<div class="vp-track vp-names"><div class="vp-label">Events</div><div>${names}</div></div>` : ""}
        <div class="vp-track vp-axis"><div class="vp-label">Free after</div><div></div></div>
        ${lines.join("")}
      </div></div>
      <div id="vp-inspect" aria-live="polite"><span class="vp-key">In progress</span><span class="vp-key">Planned</span>
        ${conflicts ? `<span class="vp-warning">⚠ ${conflicts} conflict${conflicts === 1 ? "" : "s"}</span>` : ""}
        <small>Tap for details · Hold 0.5 s to move · Pinch to zoom · Scroll sideways for later dates</small></div>
      ${eventList()}
    </section>`;
  }
  // Share one time scale across ticks, jobs and shaded windows. Only render
  // nearby dates, extending the scroll area as the user approaches its end.
  let chartObserver, chartEvents, scaleChart;
  function layoutChart(restore = 0) {
    chartObserver?.disconnect();
    chartEvents?.abort();
    scaleChart = null;
    const scroll = $(".vp-scroll");
    if (!scroll) return;
    chartEvents = new AbortController();
    for (const source of document.querySelectorAll(".vp [data-drag]"))
      source.addEventListener("touchmove", preventHeldScroll, { passive:false, signal:chartEvents.signal });
    const canvas = scroll.firstElementChild, axis = $(".vp-axis>div+div",scroll);
    const labels = [...scroll.querySelectorAll(".vp-names button")];
    let width, day, step, px, extent, first, origin;
    const stamp = i => {
      const date = new Date(origin);
      if (step >= 86400) date.setDate(date.getDate() + i * step / 86400);
      else date.setTime(origin + i * step * 1000);
      return date.getTime() / 1000;
    };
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
        const time = stamp(start+n), left = (time-board.now)/86400*day;
        return { time, left };
      }).filter(t => t.left >= 0);
      const label = ({time,left}, now = false) => {
        const date = new Date(time*1000), midnight = date.getHours() === 0 && date.getMinutes() === 0;
        return `<span style="left:${left}px" data-time="${time}" title="${shortDate(time)}">${now ? `Now<small>${railTime.format(date)}</small>` : `<small>${railWeekday.format(date)}</small>${railDate.format(date)}${step < 86400 && !midnight ? `<small>${railTime.format(date)}</small>` : ""}`}</span>`;
      };
      axis.innerHTML = (x < width && !ticks.some(t => t.left < 60) ? label({time:board.now,left:0},true) : "") + ticks.map(t => label(t)).join("");
      for (const grid of scroll.querySelectorAll(".vp-grid")) grid.innerHTML = ticks.map(t => `<span style="left:${t.left}px"></span>`).join("");
    }
    function resize() {
      if (!scroll.isConnected) return;
      const available = scroll.clientWidth - $(".vp-label",scroll).offsetWidth - 60;
      if (available === width) return;
      width = Math.max(100,available);
      const fit = Math.max(board.end - board.now, 86400);
      const ticks = Math.max(1, Math.min(8, Math.floor(width / 80)));
      const desired = fit / ticks;
      const tickSize = seconds => [3600,10800,21600,43200,86400,172800,604800,1209600,2592000].find(s => s >= seconds) || Math.ceil(seconds/2592000)*2592000;
      step = zoom === "custom" ? tickSize(80*86400/zoomDay) : zoom === "fit" ? tickSize(desired) : zoom === "day" ? 86400 : 604800;
      day = zoom === "custom" ? zoomDay : zoom === "fit" ? width * 86400 / fit : 155 * 86400 / step;
      px = day * step / 86400;
      const anchor = new Date(board.now*1000);
      if (step >= 86400) anchor.setHours(0,0,0,0);
      else anchor.setHours(Math.floor(anchor.getHours()/(step/3600))*(step/3600),0,0,0);
      origin = anchor.getTime();
      extent = Math.max(restore + width*4, (Math.max(board.end,...eventsForBase().map(e => e.end))-board.now)/86400*day + width);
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
      scroll.scrollLeft = restore;
      restore = 0;
      draw();
    }
    scroll.onscroll = draw;
    // Keep the time under the fingers fixed while changing pixels per day.
    // Reuse the canvas so a pinch never replaces the active touch targets.
    scaleChart = (nextDay, clientX, focalTime) => {
      if (!scroll.isConnected) return;
      const x = Math.max(0, (clientX ?? scroll.getBoundingClientRect().left + scroll.clientWidth/2) - scroll.getBoundingClientRect().left - $(".vp-label",scroll).offsetWidth - 30);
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
      const x = Math.max(0, pinch.x-scroll.getBoundingClientRect().left-$(".vp-label",scroll).offsetWidth-30);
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
  function inspect(block) {
    const [i,j] = block.dataset.block.split("-");
    const g = board.lanes[i].jobs[j];
    // New upgrades go to the builder of the selected bar.
    selectedLane = +i < board.count ? +i + 1 : null;
    updatePicker();
    $(".vp-block[aria-pressed=true]")?.removeAttribute("aria-pressed");
    block.setAttribute("aria-pressed", "true");
    const warning = mergeWarning(g);
    $("#vp-inspect").innerHTML = `<strong>${isMerge(g) ? "Merge " : ""}${esc(g.r.name)} → ${g.target}</strong>
      <span>${g.live ? "In progress" : shortDate(g.start)} – ${shortDate(g.end)}</span>
      ${g.conflicts.length ? `<strong class="vp-warning">Conflict with ${esc(g.conflicts.join(", "))}</strong>` : ""}
      ${warning ? `<strong class="vp-warning">⚠ ${esc(warning)}</strong>` : ""}
      ${g.live ? g.r.startedAt ? button("undo-start", "Undo start", g.r.started) : "" : `<small>${esc(g.cost.text)}</small>
        ${B.track(g.r) === "Builder" ? `<select data-lane="${g.i}" aria-label="Assign upgrade">${laneOptions(g.lane)}</select>` : ""}
        ${button("remove","Remove",g.i)}`}`;
  }
  function plan() {
    selectedLane = null;
    const list = goals(), totals = new Map();
    board = forecast(visible(), list);
    if (!board.count) return note("No Builder Base in this export.");
    let time = 0, unknown = 0;
    for (const g of list.filter((g) => g.status === "Planned")) {
      if (g.blocked) { unknown++; continue; }
      time += g.cost.seconds;
      for (const [k, n] of g.cost.costs) totals.set(k, (totals.get(k) || 0) + n);
    }
    board.cards = B.equipment(list);
    const others = list.filter(g => g.r.category !== "equip" || g.blocked || g.status !== "Planned");
    const elapsed = board.end - board.now;
    return `<div class="vp-plan-title"><h1>My plan</h1>
      <div>${elapsed ? `Estimated finish <b>${shortDate(board.end)}</b> · ${compactTime(elapsed)}` : "All builders free"}</div></div>
      ${composer()}${timeline()}${boostPanel(board)}${goldPassPanel()}
      ${gearQueue()}
      ${others.length ? `<details class="vp-panel vp-all"><summary>Other upgrades (${others.length})</summary>
        ${others.map(g => goalRow(g,true)).join("")}</details>` : ""}
      ${list.length ? `<section class="vp-panel">${heading("Estimated totals")}
        ${[...totals].map(([k, n]) => `<div class="vp-line">${k.endsWith(" Ore") ? oreCost([[k,n]]) : `${esc(k)}<b>${fmt(n)}</b>`}</div>`).join("")}
        <div class="vp-line">Combined upgrade time<b>${fmtDuration(time)}</b></div>
        ${note("Gold Pass savings use each upgrade’s scheduled start." + (unknown ? " Unscheduled items excluded." : ""))}</section>` : ""}
      ${note("Forecast from now using the latest export. Red merge bars show missing ingredients at the planned start. Builder numbers are planning slots. Import again to confirm progress.")}`;
  }
  function history() {
    const all = active.exports;
    const saved = `<section class="vp-panel">${heading("Saved exports", counter(all))}
      <div class="vp-line">${dates(all[0].timestamp)}<small>Latest</small></div>
      ${all.slice(1).map((x, i) => `<button data-compare="${i+1}" class="vp-line" aria-pressed="${compare === i+1}">${dates(x.timestamp)}<small>${compare === i+1 ? "Selected" : "Compare"}</small></button>`).join("")}
      </section>`;
    if (all.length < 2)
      return `<h1>History</h1>${saved}${note("Import a second export for this player to compare levels.")}`;
    const before = M.inventory(all[compare], catalog).filter((r) => r.builder === builder),
      after = M.inventory(current(), catalog).filter((r) => r.builder === builder);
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
    return `<h1>History</h1><div class="vp-columns"><div class="vp-panel">${heading("Village changes")}
      <label class="vp-compare">Compare the latest export with<select id="vp-compare">${all
        .slice(1)
        .map(
          (x, i) =>
            `<option value="${i + 1}" ${compare === i + 1 ? "selected" : ""}>${dates(x.timestamp)}</option>`,
        )
        .join("")}</select></label>
      ${changed.map((r) => `<div class="vp-row">${icon(r)}<div><strong>${name(r)}</strong><small>${levels(before, r.id)} → ${levels(after, r.id)}</small></div></div>`).join("") || note("No level or quantity changes between these exports.")}</div>${saved}</div>`;
  }
  function importer() {
    return `${active ? "" : "<h1>Import</h1>"}<div class="${active ? "vp-columns" : "vp-single"}"><div class="vp-panel vp-box">${heading("Import village")}
      ${note("In Clash of Clans, open Settings → More Settings and copy your village data. Paste the JSON below or choose a saved export or backup.")}
      <textarea rows="4" aria-label="Village JSON" placeholder="Paste village JSON here" id="vp-json" spellcheck="false"></textarea>
      <div class="vp-buttons">${button("paste", "Import JSON", "", "vp-primary")}${button("file", "Choose file")}<input type="file" id="vp-file" accept=".json,.txt,application/json,text/plain" hidden></div>
      ${note("Saved in this browser. Clearing site data removes local villages. Download a backup before switching devices or sites.")}
      ${active ? "" : button("demo", "Try a sample village →", "", "vp-sample")}</div>
      ${
        active
          ? `<div class="vp-panel vp-box">${heading(esc(tag()), `<small>${active.exports.length} saved</small>`)}
      <div class="vp-buttons">${button("backup", "Download backup")}${button("delete", "Remove from device", "", "vp-danger")}</div></div>`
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
      el.textContent = t <= 0 ? cooldown ? "Available" : el.closest(".vp-job-card") ? "Ready" : "Expected ready" : fmtDuration(t).split(" ").slice(0, 2).join(" ");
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
      overviewBoard = forecast(visible(), goals());
      $('[data-timers="upgrades"]').outerHTML = timerCard(overviewBoard.timers.sort((a,b) => a.end - b.end));
      tick();
    }
  }
  setInterval(tick, 1000);
  function header(tab) {
    const tabs = active ? [
      ["overview", "Overview"], ["upgrades", "Upgrades"], ["plan", "My plan"], ["history", "History"],
    ] : [["overview", "Welcome"], ["import", "Import"]];
    const link = ([key, label]) =>
      `<a href="#/village/${key}" ${tab === key ? 'aria-current="page"' : ""}>${label}</a>`;
    $("#vp-header").innerHTML = `<div class="vp-bar">
      <a class="vp-logo" href="#/village"><img src="crest.svg" width="36" height="40" alt="">Clash<span>Plan</span></a>
      <nav class="vp-tabs" aria-label="Planner">${tabs.map(link).join("")}<a href="#/">Reference</a></nav>
      <div class="vp-utilities">${link(["cloud", "Sync"])}
        <button id="vp-settings" aria-controls="settings" aria-expanded="${!$("#settings").hidden}" aria-label="Settings">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
            <circle cx="12" cy="12" r="3.4"/><path d="M10 2h4l.6 2.6 2 .9 2.4-1.2 2.2 3.4-2 2 .1 2.6 2.2 1.8-1.8 3.7-2.7-.6-2 1.6-.5 2.9h-5L9 19l-2.1-1.5-2.8.6-1.7-3.7 2.3-2-.1-2.5-2-1.8 2.2-3.7L7.3 5.5l2.1-1z"/>
          </svg><span>Settings</span>
        </button>
      </div>
    </div>`;
    $("#vp-settings").onclick = () => showSettings($("#settings").hidden);
  }
  function toolbar(tab) {
    if (!active) return "";
    const bases = ["home", "builder"].map((key, i) =>
      `<button data-v="${key}" aria-pressed="${builder === Boolean(i)}">${i ? "Builder Base" : "Home Village"}</button>`
    ).join("");
    const options = villages.map((v) =>
      `<option ${v === active ? "selected" : ""} value="${esc(v.tag)}">${v.tag === "#DEMO" ? "Sample village" : esc(v.tag)}</option>`
    ).join("");
    return `<div class="vp-toolbar">
      ${["import","cloud"].includes(tab) ? `<h1>${tab === "import" ? "Import" : "Sync"}</h1>` : `<div class="vp-base">${bases}</div>`}
      <div class="vp-tools">
        ${villages.length > 1 ? `<small class="vp-fresh">${active.tag === "#DEMO" ? "Sample data" : "Exported " + dates(current().timestamp)}</small>` : ""}
        ${villages.length > 1 || tab === "cloud" || tab === "import"
          ? `<select aria-label="Village" id="vp-switch">${options}</select>`
          : `<small>${active.tag === "#DEMO" ? "Sample data" : "Exported " + dates(current().timestamp)} · Saved locally</small>`}
        ${tab === "import" ? "" : '<a class="vp-primary" href="#/village/import"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2.3" aria-hidden="true"><path d="M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5"/></svg>Import</a>'}
      </div>
    </div>`;
  }
  async function show() {
    setChrome("ClashPlan", false, false);
    await ready();
    if (!location.hash.startsWith("#/village")) return;
    const tab = page();
    header(tab);
    if (error) {
      app.innerHTML = note(esc(error) + " Reload to retry.");
      return;
    }
    const views = new Map([["upgrades", upgrades], ["plan", plan], ["history", history]]);
    const display = tab === "cloud" ? () => VillageCloud.panel(active)
      : tab === "import" ? importer
      : active ? views.get(tab) || overview
      : VillageCloud.available ? () => VillageCloud.panel(null) : importer;
    app.innerHTML = `<div class="vp">${toolbar(tab)}${display()}
      ${previewSite ? '<footer class="vp-preview">ClashPlan preview · <a href="https://clashref.github.io/">Main reference ↗</a></footer>' : ""}</div>`;
    layoutChart();
    if ($("#vp-items")) refreshList();
    if ($("#vp-pick")) updatePicker();
    // Coming from an overview card, pick straight away for that builder.
    if (planNext && $("#vp-pick")) {
      selectedLane = +planNext.match(/^Builder (\d+)$/)?.[1] || null;
      if (selectedLane > board.count) selectedLane = null;
      updatePicker();
      if (board.choices.length) chooseUpgrade(...(planNext === "Pet House" ? ["Heroes", "pets"] : planNext.startsWith("Builder") ? ["Buildings"] : ["Lab"]));
    }
    planNext = null;
    tick();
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
      const { exports, plan, events = [], boosts = [], goldPass = [], started = [] } = active;
      const a = document.createElement("a");
      a.href = URL.createObjectURL(
        new Blob([JSON.stringify({ format: "clashref-1", exports, plan, events, boosts, goldPass, started })], { type: "application/json" }),
      );
      a.download = `clashref-${active.tag.slice(1)}-${current().timestamp}.json`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      return;
    }
    if (act === "delete") {
      if (confirm("Remove " + tag() + " and all its local exports and plans from this browser?"))
        await save(active, true, true);
      return;
    }
    if (act === "home" || act === "builder") {
      builder = act === "builder";
      choice = "";
      group = search = "";
      filter = "all";
      return;
    }
    if (act.startsWith("cloud-")) return VillageCloud.action(act, { active, villages, save, toast });
    if (act === "undo-start") {
      const started = (active.started || []).slice(), [entry] = started.splice(i, 1);
      if (!entry) return;
      await save({ ...active, started });
      toast(catalog[entry.id].name + " is back in your plan");
      return;
    }
    const plan = structuredClone(active.plan);
    if (act === "start") {
      const r = overviewBoard.timers[i], next = r && nextJob(r);
      if (!next || r.end > overviewBoard.now || next.start > overviewBoard.now) return;
      const lane = +r.worker.match(/^Builder (\d+)$/)?.[1] || undefined;
      const started = [...(active.started || []), { id: next.id, builder, target: next.target,
        start: Math.floor(Date.now() / 1000), seconds: next.cost.seconds, lane, geared: !!next.geared,
        done: { id: r.id, end: r.workEnd } }];
      B.claim(plan, next.i, rows);
      await save({ ...active, plan, started });
      toast(`${next.r.name} started${lane ? " on " + r.worker : ""}`, started.length - 1);
      return;
    }
    if (act === "gear-plus" || act === "gear-minus") {
      const card = board.cards[i];
      if (!card || plan.some(g => g.id === card.r.id && g.builder === card.r.builder && g.target > card.to)) return;
      const last = card.indices.at(-1);
      if (act === "gear-minus") M.remove(plan, last);
      else {
        if (card.to >= card.r.cap || !catalog[card.r.id]?.levels[card.to+1]) return;
        const steps = B.chain(rows, plan, {r:card.r, level:card.to, after:plan[last]}, card.to+1);
        plan.splice(last+1, 0, ...steps);
      }
    } else if (act === "add") {
      const g = M.candidate(rows, plan, rows[i]);
      if (!g) return;
      plan.push(g);
    } else if (act === "queue") {
      const input = picked(), through = +$("#vp-through").value;
      const lane = selectedLane && B.track(input.r) === "Builder" ? selectedLane : undefined;
      const steps = B.chain(rows, plan, input, through, lane);
      plan.push(...steps);
      choice = optionKey({ r: input.r, level: input.count > 1 ? input.level : through });
      toast(`${input.r.name} queued through level ${through}${lane ? " on Builder " + lane : ""}`);
    } else if (act === "move") {
      if (value.card != null) {
        if (!B.moveCard(plan,board.cards,value.card,value.anchor,value.after)) throw Error("Earlier levels must come first.");
      } else {
        for (const n of value.pins || []) plan[n] = { ...plan[n], lane: value.lane };
        B.move(plan, i, value);
      }
    } else if (act === "assign") {
      if (value) plan[i].lane = value;
      else delete plan[i].lane;
    } else if (act === "remove") {
      const list = goals();
      B.project([...visible(), ...newCopies()], list);
      const removed = [i];
      let next = list.find((g) => g.after?.i === i);
      while (next) {
        removed.push(next.i);
        next = list.find((g) => g.after?.i === next.i);
      }
      if (removed.length > 1 && !confirm(`Remove this upgrade and ${removed.length-1} later level(s) that depend on it?`)) return;
      for (const index of removed.sort((a,b) => b-a)) {
        // Completed and running copies still count toward later quantity goals.
        if (list.find((g) => g.i === index).status === "Planned") M.remove(plan, index);
        else plan.splice(index, 1);
      }
    } else return;
    await save({ ...active, plan });
    if (act === "add") toast("Added to " + (plan.at(-1).builder ? "Builder Base" : "Home Village") + " plan");
  }
  async function run(fn) {
    if (writing) return;
    writing = true;
    // Keep controls visibly unavailable until the account refresh completes.
    const controls = document.querySelectorAll(".vp button[data-v]:enabled, .vp select:enabled, #vp-hook:enabled");
    const left = $(".vp-scroll")?.scrollLeft;
    const expanded = $(".vp-all")?.open;
    for (const control of controls) control.disabled = true;
    try {
      await fn();
      await render();
      if (left && $(".vp-scroll")) layoutChart(left);
      if (expanded && $(".vp-all")) $(".vp-all").open = true;
    } catch (e) {
      toast(e instanceof SyntaxError ? "Invalid JSON. Paste the complete export." : e.message);
    } finally {
      writing = false;
      for (const control of controls) control.disabled = false;
    }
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
    const timeAt = (x) => board.now + (x - origin) / day * 86400;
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
    // Timeline order is not priority order, so "before the next bar" can jump ahead of
    // the previous one too. Try both placements and keep the one that starts where the
    // finger is: right after the previous bar, or now when there is none.
    const want = prev ? timeAt(prev.getBoundingClientRect().right) : Math.max(board.now, timeAt(d.x) - 3600);
    const options = [
      next && { anchor: +next.dataset.drag, after: false },
      prev && { anchor: +prev.dataset.drag, after: true },
      !next && !prev && { anchor: null, after: true },
    ].filter(Boolean);
    // Auto-assigned neighbors stay on this builder, so the gap you chose keeps its shape.
    const pins = lane ? [prev, next].filter(Boolean).map((bar) => +bar.dataset.drag).filter((n) => !active.plan[n].lane) : [];
    let best;
    for (const option of options) {
      const plan = active.plan.slice();
      const moved = plan[d.i] = { ...plan[d.i] };
      for (const n of pins) plan[n] = { ...plan[n], lane };
      B.move(plan, d.i, { ...option, lane });
      const list = goals(plan);
      forecast(visible(), list, board.now);
      const job = list.find((g) => g.i === plan.indexOf(moved));
      if (!job?.start) continue;
      const score = (job.worker === board.lanes[to].name ? 0 : 1e12) + Math.abs(job.start - want);
      if (!best || score < best.score) best = { ...option, score, job };
    }
    if (!best) return;
    return { el, prev, next, anchor: best.anchor, after: best.after, lane, pins,
      mark: (best.job.start - board.now) / 86400 * day, label: best.job.worker + " · " + shortDate(best.job.start) };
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
      block: source.closest(".vp-block"), card: source.closest("[data-card]")?.dataset.card,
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
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") stopDrag(); });
  window.addEventListener("blur", stopDrag);
  document.addEventListener("toggle", ({ target }) => {
    const key = target.dataset?.schedule;
    if (!key || !target.isConnected) return;
    if (target.open) openSchedules.add(key);
    else openSchedules.delete(key);
  }, true);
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
    if (e.target.closest("#vp-pick")) return chooseUpgrade();
    const upNext = e.target.closest("[data-plan-next]");
    if (upNext) {
      planNext = overviewBoard.timers[+upNext.dataset.planNext].worker || "Builder";
      location.hash = "#/village/plan";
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
      scroll.scrollLeft = Math.max(0, (start - board.now) / 86400 * day - scroll.clientWidth * .12);
      scroll.scrollIntoView({block:"center"});
      return;
    }
    const event = e.target.closest("[data-event]");
    if (event) return editEvent(+event.dataset.event);
    const scale = e.target.closest("[data-zoom]");
    if (scale) {
      zoom = scale.dataset.zoom;
      $(".vp-chart").outerHTML = timeline();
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
    const chip = e.target.closest("[data-list-group],[data-list-sub],[data-list-capped]");
    if (chip) {
      if (chip.hasAttribute("data-list-capped")) showCapped = !showCapped;
      else if (chip.dataset.listSub !== undefined) listSub = listSub === chip.dataset.listSub ? "" : chip.dataset.listSub;
      else { group = chip.dataset.listGroup; listSub = ""; }
      refreshList();
      return;
    }
    const meter = e.target.closest(".vp-meter");
    if (meter) {
      const sample = visible().find(r => r.group === meter.dataset.group);
      group = sample ? topGroup(sample) : "";
      listSub = sample ? subKey(sample) : "";
      search = "";
      filter = "all";
      delete scrollPositions["#/village/upgrades"];
      location.hash = "#/village/upgrades";
      return;
    }
    const snapshot = e.target.closest("[data-compare]");
    if (snapshot) {
      compare = +snapshot.dataset.compare;
      show().then(() => window.scrollTo(0, 0));
      return;
    }
    const b = e.target.closest("button[data-v]");
    if (!b) return;
    if (b.dataset.v === "file") return $("#vp-file").click();
    run(() => handle(b.dataset.v, +b.dataset.i));
  });
  document.addEventListener("change", (e) => {
    const t = e.target;
    if (t.matches("[data-card-columns]")) {
      const view = t.dataset.cardColumns;
      localStorage.setItem("cr." + view + "Columns", t.value);
      applyColumns(view === "picker" ? $(".vp-options",t.closest("dialog")) : $("#vp-items"), view);
    }
    if (t.matches("[data-lane]")) run(() => handle("assign", +t.dataset.lane, +t.value));
    if (t.id === "vp-switch") {
      select(t.value, true);
      group = search = "";
      filter = "all";
      render();
    }
    if (t.id === "vp-filter") {
      filter = t.value;
      refreshList();
    }
    if (t.id === "vp-compare") {
      compare = +t.value;
      show();
    }
    if (t.id === "vp-file" && t.files.length) {
      const file = t.files[0];
      t.value = "";
      run(async () => {
        if (file.size > 32000000) throw Error("File exceeds 32 MB.");
        await ingest(JSON.parse(await file.text()));
      });
    }
  });
  document.addEventListener("input", (e) => {
    if (e.target.id === "vp-search") {
      search = e.target.value;
      refreshList();
    }
  });
  document.addEventListener(
    "error",
    (e) => {
      if (e.target.matches?.(".vp-icon img, .vp-portrait .lv")) e.target.remove();
    },
    true,
  );
  return { home, show, detail, category };
})();
