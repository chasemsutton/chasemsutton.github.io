"use strict";
const Planner = (() => {
  const M = VillageModel,
    B = BuilderSchedule,
    previewSite = location.hostname === "chasemsutton.github.io";
  let board, zoom = "fit", choice = "", preferred = 0;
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
  const sum = M.total;
  const button = (act, label, id = "", cls = "") =>
    `<button type="button" class="${cls}" data-v="${act}" data-i="${esc(id)}">${label}</button>`;
  const heading = (name, side = "") => `<div class="vp-title"><h2>${name}</h2>${side}</div>`;
  const note = (msg) => `<p class="vp-muted">${msg}</p>`;
  const tag = () => (active?.tag === "#DEMO" ? "Sample village" : active?.tag);
  function toast(msg) {
    let el = $("#vtoast");
    if (!el) {
      el = document.createElement("div");
      el.id = "vtoast";
      el.role = "status";
      document.body.append(el);
    }
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(el.timer);
    el.timer = setTimeout(() => (el.hidden = true), 5000);
  }
  function select(key, apply = false) {
    active = villages.find((v) => v.tag === key) || villages[0];
    rows = active ? M.inventory(current(), catalog) : [];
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
    const [all, lookup] = await Promise.all([readAll(), fetch("data/planner.json").then((r) => r.json())]);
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
    if (!remove) next.plan = M.checkPlan(next.plan);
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
      exports: M.merge(snapshots, prior?.exports || []),
    };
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
  function name(r) {
    const link = `#/c/${r.category}/${encodeURIComponent(r.full)}?from=${encodeURIComponent(location.hash)}`;
    return r.category ? `<a href="${esc(link)}">${esc(r.name)}</a>` : esc(r.name);
  }
  function price(u, category) {
    if (!u) return null;
    const d = discountsFor(category),
      amounts = [u.cost].flat(),
      resources = [u.resource].flat();
    const parts = amounts.map((n, i) => [resources[i], Math.round(n * d.cost)]).filter(([, n]) => n > 0);
    const costs =
      u.payment === "any" && parts.length ? [[parts.map((p) => p[0]).join(" or "), parts[0][1]]] : parts;
    const seconds = Number.isFinite(u.seconds) ? Math.round(u.seconds * d.time) : null;
    const time = seconds === null ? "Time unknown" : seconds ? fmtDuration(seconds) : "Instant";
    return { costs, seconds, text: [...costs.map(([k, n]) => fmt(n) + " " + k), time].join(" · ") };
  }
  function row(r, compact = false) {
    const max = r.cap && r.level >= r.cap,
      g = M.candidate(rows, active.plan, r);
    const state = r.end ? "Upgrading" : max ? "At cap" : r.next ? "Planned" : "No data";
    return `<div class="vp-row">${compact ? "" : icon(r)}<div>${compact ? "" : `<strong>${name(r)}</strong>`}<small>Lv ${r.level}${r.cap ? " / " + r.cap : ""}${r.count > 1 ? " × " + r.count : ""}</small>
      ${r.next && !r.end ? `<small>${esc(price(r.next, r.category).text)}</small>` : ""}</div>
      ${g ? button("add", "+ Plan", rows.indexOf(r), "vp-plus") : `<small>${state}</small>`}</div>`;
  }
  function timerCard(items, cooldown = false) {
    if (!items.length) return "";
    return `<section class="vp-panel">${heading(cooldown ? "Cooldowns" : "Upgrades in progress", counter(items))}
      ${items.map((r) => `<div class="vp-row">${icon(r)}
        <div><strong>${name(r)}</strong><small>${cooldown ? "Cooldown" : "Lv " + r.level + " → " + (r.level + 1)}</small></div>
        <div class="vp-right"><strong data-end="${r.end}"></strong><small title="${dates(r.end)}">${finishDate.format(r.end * 1000)}</small></div></div>`).join("")}
      ${note("Expected times from the last export. Import again to confirm.")}</section>`;
  }
  function cooldowns(list) {
    const raw = current();
    const items = [];
    const helpers = new Map();
    for (const r of list) {
      for (const end of r.cooldowns) {
        if (r.group === "helpers" && !r.category) helpers.set(end, (helpers.get(end) || 0) + r.count);
        else items.push({ ...r, end });
      }
    }
    for (const [end, n] of helpers) items.push({ name: n > 1 ? `Helpers × ${n}` : "Helper", end });
    for (const [field, end] of M.cooldowns(raw.boosts, raw.timestamp)) {
      if (field.startsWith("clocktower") !== builder) continue;
      const label = field.split("_")[0];
      const name = label === "clocktower" ? "Clock Tower" : label.charAt(0).toUpperCase() + label.slice(1);
      const unit = list.find((r) => r.name === name);
      items.push({ ...unit, name, end });
    }
    return items.sort((a, b) => a.end - b.end);
  }
  const counter = (list) => `<em>${list.length}</em>`;
  function nextUpgrade(timers) {
    const next = timers.find((r) => r.end > Date.now() / 1000);
    if (!next) return timers.length ? "Upgrades expected ready" : "No active upgrade timers";
    return `Next up &nbsp; <b>${esc(next.name)}</b> <strong data-end="${next.end}"></strong>`;
  }
  const emptyPlan = () => '<div class="vp-empty">No upgrades queued.<a href="#/village/upgrades">Choose an upgrade →</a></div>';
  function overview() {
    const list = visible(),
      hall = list.find((r) => r.id === (builder ? 1000034 : 1000001));
    if (!hall) return note("No Builder Base in this export.");
    const known = list.filter((r) => r.cap),
      max = sum(known.filter((r) => r.level >= r.cap));
    const timers = list.filter((r) => r.end).sort((a, b) => a.end - b.end);
    const upcoming = goals();
    B.schedule(list, upcoming, builder, Math.floor(Date.now() / 1000));
    const planned = upcoming.filter((g) => g.start).sort((a,b) => a.start - b.start);
    const queue = `<section class="vp-panel">${heading("Up next", counter(planned) + '<a href="#/village/plan">My plan →</a>')}
      ${planned.slice(0, 3).map((g) => goalRow(g)).join("") || emptyPlan()}</section>`;
    return `<section class="vp-hero">
      <div><small>${esc(tag())} &nbsp; / &nbsp; ${builder ? "Builder Base" : "Home Village"}</small>
        <h1>${esc(hall.name)} ${hall.level}</h1>
        <p id="vp-next">${nextUpgrade(timers)}</p>
        <a href="#/village/upgrades">Browse upgrades →</a>
      </div>
      <span class="vp-portrait">${hall.image ? img(hall.image, "", "lv") : ""}<img src="crest.svg" alt=""></span>
    </section>
    <div class="vp-columns">
      <div>${timerCard(timers) || queue}${timerCard(cooldowns(list), true)}</div>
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
    const groups = [...new Set(visible().map((r) => r.group))].sort();
    const options = (pairs, key) =>
      pairs
        .map(([k, t]) => `<option value="${esc(k)}" ${k === key ? "selected" : ""}>${esc(t)}</option>`)
        .join("");
    return `<div class="vp-plan-title"><h1>Upgrades</h1><a href="#/village/plan">Plan multiple levels →</a></div><div class="vp-filters"><input type="search" aria-label="Search village" placeholder="Search your village" id="vp-search" value="${esc(search)}">
      <select id="vp-group" aria-label="Category"><option value="">All categories</option>${options(
        groups.map((k) => [k, k]),
        group,
      )}</select>
      <select id="vp-filter" aria-label="Status">${options(
        [
          ["all", "All levels"],
          ["next", "Can plan"],
          ["busy", "Upgrading"],
          ["max", "At cap"],
        ],
        filter,
      )}</select></div>
      <section class="vp-panel"><div id="vp-items"></div>${note('For multiple levels or upgrades after a running timer, open <a href="#/village/plan">My plan</a>. Active discounts apply.')}</section>`;
  }
  function refreshList() {
    const list = visible().filter(
      (r) =>
        (!group || r.group === group) &&
        r.name.toLowerCase().includes(search.toLowerCase()) &&
        (filter === "all" ||
          (filter === "busy" && r.end) ||
          (filter === "next" && M.candidate(rows, active.plan, r)) ||
          (filter === "max" && r.cap && r.level >= r.cap)),
    );
    $("#vp-items").innerHTML = list.map((r) => row(r)).join("") || note("No matching upgrades.");
  }
  function goals(plan = active.plan) {
    return plan
      .map((g, i) => {
        const r = rows.find((x) => x.id === g.id && x.builder === g.builder) || {
          name: catalog[g.id]?.name || "Item #" + g.id,
        };
        return {
          ...g,
          i,
          r,
          ...M.progress(rows, g),
          cost: price(catalog[g.id]?.levels[g.target], r.category),
        };
      })
      .filter((g) => g.builder === builder);
  }
  const shortDate = (time) => finishDate.format(time * 1000);
  const railDate = new Intl.DateTimeFormat(undefined, {month: "short", day: "numeric"});
  const railTime = new Intl.DateTimeFormat(undefined, {hour: "numeric", minute: "2-digit"});
  const compactTime = (seconds) => fmtDuration(seconds).split(" ").slice(0, 2).join(" ");
  const laneOptions = (value) => '<option value="0">Auto</option>' +
    Array.from({ length: board.count }, (_, i) =>
      `<option value="${i+1}" ${value === i+1 ? "selected" : ""}>Builder ${i+1}</option>`
    ).join("");
  function goalRow(g, pos = -1, list = []) {
    const editable = pos >= 0;
    const scheduled = g.start && g.end > g.start;
    const assign = editable && scheduled && B.track(g.r) === "Builder";
    const when = scheduled ? `${g.worker} · ${shortDate(g.start)} – ${shortDate(g.end)}` : g.blocked || g.worker || g.status;
    const grip = editable && (list.length > 1 || assign)
      ? `<span class="vp-grip" data-drag="${g.i}" title="Drag to reorder or assign" aria-hidden="true">${icon(g.r)}</span>`
      : icon(g.r);
    return `<div class="vp-row ${editable ? "vp-job" : ""}" id="vp-goal-${g.i}" tabindex="-1">${grip}
      <div><strong>${name(g.r)} → ${g.target}</strong>${g.quantity > 1 ? " · #" + g.quantity : ""}
        <small class="vp-when">${esc(when)}</small>
        ${g.status === "Planned" ? `<small>${esc(g.cost?.text || "Cost unavailable")}</small>` : ""}</div>
      ${assign ? `<select data-lane="${g.i}" aria-label="Assign ${esc(g.r.name)} level ${g.target}">${laneOptions(g.lane)}</select>` : ""}
      ${editable ? `<div class="vp-controls">${pos ? button("up", '<span aria-label="Move up">↑</span>', g.i) : ""}${pos < list.length - 1 ? button("down", '<span aria-label="Move down">↓</span>', g.i) : ""}${button("remove", '<span aria-label="Remove">×</span>', g.i)}</div>` : ""}</div>`;
  }
  const optionKey = (p) => p.r.id + "-" + p.level;
  function composer() {
    if (!board.options.length) return note("No further upgrades available at this hall level.");
    const choices = new Map();
    for (const p of board.options) {
      const key = optionKey(p);
      if (!choices.has(key)) choices.set(key, { ...p });
      else choices.get(key).count += p.count;
    }
    const items = [...choices.values()].sort((a,b) => a.r.name.localeCompare(b.r.name) || a.level - b.level);
    if (!choices.has(choice)) choice = optionKey(items[0]);
    return `<div class="vp-panel vp-compose">
      <label>Upgrade<select id="vp-pick">${items.map((p) =>
        `<option value="${optionKey(p)}" ${optionKey(p) === choice ? "selected" : ""}>${esc(p.r.name)} · Lv ${p.level}${p.count > 1 ? " × " + p.count : ""}${p.after ? " (queued)" : p.ready ? " (after timer)" : ""}</option>`
      ).join("")}</select></label>
      <label>Through<select id="vp-through"></select></label>
      <label>Assign to<select id="vp-assign"></select></label>
      ${button("queue", "+ Add to plan", "", "vp-primary")}</div>`;
  }
  const picked = () => board.options.find((p) => optionKey(p) === choice);
  function updatePicker() {
    const p = picked();
    const levels = [];
    for (let target = p.level + 1; target <= p.r.cap; target++) {
      if (!catalog[p.r.id].levels[target]) break;
      levels.push(`<option value="${target}">Lv ${target}</option>`);
    }
    $("#vp-through").innerHTML = levels.join("");
    const selector = $("#vp-assign");
    const mode = catalog[p.r.id].levels[p.level + 1]?.seconds === 0 ? "Instant" : B.track(p.r);
    selector.disabled = mode !== "Builder";
    selector.innerHTML = selector.disabled ? `<option value="0">${mode}</option>` : laneOptions(preferred);
  }
  function timeline() {
    const { now, end, lanes } = board;
    const duration = Math.max(end - now, 3600);
    const scale = zoom === "day" ? 86400 : zoom === "week" ? 604800 : Math.ceil(duration / 6);
    const ticks = Math.min(350, Math.ceil(duration / scale));
    const span = Math.max(duration, ticks * scale);
    const pct = (seconds) => (seconds / span * 100) + "%";
    const labels = Array.from({ length: ticks }, (_, i) => {
      const d = new Date(1000 * (now + span * i / ticks));
      const label = span < 86400 ? d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
        : span/ticks < 86400 ? "+" + Math.round(span*i/ticks/3600) + "h"
        : d.toLocaleDateString(undefined, {month: "short", day: "numeric"});
      return `<span>${i ? label : "Now"}</span>`;
    });
    const lines = lanes.map((lane, i) => {
      const free = lane.jobs.at(-1)?.end;
      const availability = free ? `${railDate.format(free * 1000)}<br>${railTime.format(free * 1000)}` : "Free now";
      const bars = lane.jobs.map((g, j) => {
        const label = `${g.r.name} → ${g.target} · ${shortDate(g.start)} – ${shortDate(g.end)}`;
        const initials = g.r.name.split(/\s+/).map((word) => word[0]).join("").slice(0,3);
        return `<button class="vp-block ${g.live ? "vp-live" : ""}" data-block="${i}-${j}" ${g.live ? "" : `data-drag="${g.i}"`} aria-label="${esc(label)}" title="${esc(label)}"
          style="left:${pct(g.start-now)};width:${pct(g.end-g.start)}"><b>${esc(g.r.name)} → ${g.target}</b><i><strong>${esc(initials)} </strong>${g.target}</i><span>${compactTime(g.end-g.start)}</span></button>`;
      }).join("");
      return `<div class="vp-track" data-track="${i}"><div class="vp-label" title="${lane.name} · ${free ? shortDate(free) : "Free now"}"><b>${lane.name === "Laboratory" ? "Lab" : lane.name}</b><small>${availability}</small></div>
        <div class="vp-gantt">${bars || '<span class="vp-idle">Available</span>'}</div></div>`;
    });
    return `<section class="vp-panel vp-chart">
      <div class="vp-title"><h2>Builder timeline</h2>
        <div class="vp-zoom">${[["fit","Fit"],["week","Week"],["day","Day"]].map(([v,t]) =>
          `<button data-zoom="${v}" aria-pressed="${v === zoom}">${t}</button>`).join("")}</div>
      </div>
      <div class="vp-scroll ${zoom === "fit" ? "vp-fit" : ""}" data-span="${span}" tabindex="0" aria-label="Upgrade schedule"><div style="--ticks:${ticks};--chart:${zoom === "fit" ? 0 : ticks * 155}px">
        <div class="vp-track vp-axis"><div class="vp-label">Free after</div><div>${labels.join("")}</div></div>
        ${lines.join("")}
      </div></div>
      <div id="vp-inspect" aria-live="polite"><span class="vp-key">In progress</span><span class="vp-key">Planned</span><small>Drag gold bars to move upgrades. Tap for details.</small></div>
    </section>`;
  }
  function inspect(block) {
    const [i,j] = block.dataset.block.split("-");
    const lane = board.lanes[i], g = lane.jobs[j];
    $(".vp-block[aria-pressed=true]")?.removeAttribute("aria-pressed");
    block.setAttribute("aria-pressed", "true");
    $("#vp-inspect").innerHTML = `<strong>${esc(g.r.name)} → ${g.target}</strong>
      <span>${lane.name} · ${g.live ? "In progress" : shortDate(g.start)} – ${shortDate(g.end)}</span>
      ${g.live ? "" : `<button data-jump="${g.i}">Edit in queue ↓</button>`}`;
  }
  function plan() {
    const list = goals(), totals = new Map();
    board = B.schedule(visible(), list, builder, Math.floor(Date.now()/1000));
    if (!board.count) return note("No Builder Base in this export.");
    let time = 0, unknown = 0;
    for (const g of list.filter((g) => g.status === "Planned")) {
      if (g.blocked) { unknown++; continue; }
      time += g.cost.seconds;
      for (const [k, n] of g.cost.costs) totals.set(k, (totals.get(k) || 0) + n);
    }
    const elapsed = board.end - board.now;
    return `<div class="vp-plan-title"><h1>My plan</h1>
      <div>${elapsed ? `Estimated finish <b>${shortDate(board.end)}</b> · ${compactTime(elapsed)}` : "All builders free"}</div></div>
      ${composer()}${timeline()}
      <section class="vp-panel">${heading("Upgrade queue", counter(list) + '<a href="#/village/upgrades">Browse upgrades →</a>')}
        ${list.map(goalRow).join("") || emptyPlan()}
        ${note("Drag an icon or use the arrows to change priority. Auto picks the earliest available builder. Each level waits for the previous one.")}</section>
      ${list.length ? `<section class="vp-panel">${heading("Estimated totals")}
        ${[...totals].map(([k, n]) => `<div class="vp-line">${esc(k)}<b>${fmt(n)}</b></div>`).join("")}
        <div class="vp-line">Combined upgrade time<b>${fmtDuration(time)}</b></div>
        ${note("New work only, with current discounts." + (unknown ? " Unscheduled items excluded." : ""))}</section>` : ""}
      ${note("Forecast from now using the latest export. Builder numbers are planning slots. Assumes resources and other requirements are met at your current hall. Import again to confirm progress.")}`;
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
      after = visible();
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
    const next = $("#vp-next [data-end]");
    if (next && +next.dataset.end <= Date.now() / 1000) {
      $("#vp-next").innerHTML = nextUpgrade(visible().filter((r) => r.end).sort((a,b) => a.end - b.end));
    }
    for (const el of document.querySelectorAll("[data-end]")) {
      const t = +el.dataset.end - Math.floor(Date.now() / 1000);
      el.textContent = t <= 0 ? "Expected ready" : fmtDuration(t).split(" ").slice(0, 2).join(" ");
      el.classList.toggle("vp-done", t <= 0);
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
    if ($("#vp-items")) refreshList();
    if ($("#vp-pick")) updatePicker();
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
      const { exports, plan } = active;
      const a = document.createElement("a");
      a.href = URL.createObjectURL(
        new Blob([JSON.stringify({ format: "clashref-1", exports, plan })], { type: "application/json" }),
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
      preferred = 0;
      group = search = "";
      filter = "all";
      return;
    }
    if (act.startsWith("cloud-")) return VillageCloud.action(act, { active, villages, save, toast });
    const plan = structuredClone(active.plan);
    if (act === "add") {
      const g = M.candidate(rows, plan, rows[i]);
      if (!g) return;
      plan.push(g);
    } else if (act === "queue") {
      const input = picked(), through = +$("#vp-through").value;
      const lane = +$("#vp-assign").value;
      const steps = B.chain(rows, plan, input, through, lane);
      plan.push(...steps);
      choice = input.r.id + "-" + (input.count > 1 ? input.level : through);
      if (lane) preferred = lane;
      toast(`${input.r.name} queued through level ${through}`);
    } else if (act === "move") {
      B.move(plan, i, value);
    } else if (act === "assign") {
      if (value) plan[i].lane = value;
      else delete plan[i].lane;
    } else if (act === "remove") {
      const list = goals();
      B.project(visible(), list);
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
    } else {
      const order = goals().map((g) => g.i),
        j = order[order.indexOf(i) + (act === "up" ? -1 : 1)];
      if (j == null) return;
      [plan[i], plan[j]] = [plan[j], plan[i]];
    }
    await save({ ...active, plan });
    if (act === "add") toast("Added to " + (plan.at(-1).builder ? "Builder Base" : "Home Village") + " plan");
  }
  async function run(fn) {
    if (writing) return;
    writing = true;
    // Keep controls visibly unavailable until the account refresh completes.
    const controls = document.querySelectorAll(".vp button[data-v]:enabled, .vp select:enabled, #vp-hook:enabled");
    const left = $(".vp-scroll")?.scrollLeft;
    for (const control of controls) control.disabled = true;
    try {
      await fn();
      await render();
      if (left && $(".vp-scroll")) $(".vp-scroll").scrollLeft = left;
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
    const row = hit?.closest(".vp-job");
    if (row) {
      const grip = row.querySelector(".vp-grip");
      if (!grip) return;
      const anchor = +grip.dataset.drag;
      if (anchor === d.i) return;
      const box = row.getBoundingClientRect();
      const after = d.y > box.top + box.height / 2;
      return { el: row, anchor, after, label: after ? "Move below" : "Move above" };
    }
    const track = hit?.closest("[data-track]");
    if (!track || !d.block) return;
    const from = +d.block.closest("[data-track]").dataset.track;
    const to = +track.dataset.track;
    if (from !== to && (from >= board.count || to >= board.count)) return;
    const el = track.querySelector(".vp-gantt");
    const bars = [...el.querySelectorAll("[data-drag]")];
    const index = bars.findIndex((bar) => {
      const box = bar.getBoundingClientRect();
      return d.x < box.left + box.width / 2;
    });
    const next = bars[index], prev = index < 0 ? bars.at(-1) : bars[index - 1];
    if (next === d.block || prev === d.block) return;
    const anchor = (next || prev)?.dataset.drag;
    const target = { el, anchor: anchor == null ? null : +anchor, after: !next,
      lane: to < board.count ? to + 1 : null };
    // Recalculate only when crossing into a different insertion slot.
    if (d.drop?.el === el && d.drop.anchor === target.anchor && d.drop.after === target.after)
      return d.drop;
    const plan = active.plan.slice();
    const moved = plan[d.i] = { ...plan[d.i] };
    B.move(plan, d.i, target);
    const list = goals(plan);
    B.schedule(visible(), list, builder, board.now);
    const indexInPlan = plan.indexOf(moved);
    const job = list.find((g) => g.i === indexInPlan);
    if (!job?.start) return;
    const span = +el.closest(".vp-scroll").dataset.span;
    target.mark = (job.start - board.now) / span * 100;
    target.label = job.worker + " · " + shortDate(job.start);
    return target;
  }
  let drag;
  function paintDrag() {
    const d = drag;
    if (!d.source.isConnected) return stopDrag();
    d.drop?.el.classList.remove("vp-before", "vp-after");
    d.drop = dropTarget(d);
    if (d.drop) {
      const { el, mark, after } = d.drop;
      if (mark != null) el.style.setProperty("--mark", mark + "%");
      el.classList.add(after ? "vp-after" : "vp-before");
    }
    d.chip.textContent = `${d.drop?.label || "Cancel"} · ${d.title}`;
    d.chip.style.left = Math.max(6, Math.min(d.x - 50, innerWidth - d.chip.offsetWidth - 6)) + "px";
    d.chip.style.top = (d.y > 65 ? d.y - 56 : d.y + 16) + "px";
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
    cancelAnimationFrame(d.frame);
    d.chip?.remove();
    d.drop?.el.classList.remove("vp-before", "vp-after");
    d.source.classList.remove("vp-lifted");
    if (d.source.hasPointerCapture(d.id)) d.source.releasePointerCapture(d.id);
  }
  document.addEventListener("pointerdown", (e) => {
    const source = e.target.closest("[data-drag]");
    if (!source || writing || drag || !e.isPrimary || e.button !== 0) return;
    const i = +source.dataset.drag;
    drag = { source, i, id: e.pointerId, x: e.clientX, y: e.clientY,
      block: $(`.vp-block[data-drag="${i}"]`),
      title: $("#vp-goal-" + i + " strong").textContent };
    source.setPointerCapture(e.pointerId);
  });
  document.addEventListener("pointermove", (e) => {
    const d = drag;
    if (!d || e.pointerId !== d.id) return;
    if (!d.chip) {
      if (Math.hypot(e.clientX - d.x, e.clientY - d.y) < 6) return;
      d.source.classList.add("vp-lifted");
      d.chip = document.createElement("div");
      d.chip.className = "vp-drag-chip";
      document.body.append(d.chip);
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
      d.x = e.clientX;
      d.y = e.clientY;
      const target = d.source.isConnected && dropTarget(d);
      if (target) run(() => handle("move", d.i, target));
    }
    stopDrag();
  });
  document.addEventListener("lostpointercapture", (e) => {
    if (e.pointerId === drag?.id) stopDrag();
  });
  document.addEventListener("pointercancel", (e) => {
    if (e.pointerId === drag?.id) stopDrag();
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") stopDrag(); });
  window.addEventListener("blur", stopDrag);
  document.addEventListener("click", (e) => {
    const scale = e.target.closest("[data-zoom]");
    if (scale) {
      zoom = scale.dataset.zoom;
      $(".vp-chart").outerHTML = timeline();
      return;
    }
    const block = e.target.closest("[data-block]");
    if (block) return inspect(block);
    const jump = e.target.closest("[data-jump]");
    if (jump) {
      const row = $("#vp-goal-" + jump.dataset.jump);
      row.scrollIntoView({ block: "center" });
      row.focus({ preventScroll: true });
      return;
    }
    const meter = e.target.closest(".vp-meter");
    if (meter) {
      group = meter.dataset.group;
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
    if (t.id === "vp-pick") {
      choice = t.value;
      updatePicker();
    }
    if (t.id === "vp-assign") preferred = +t.value;
    if (t.matches("[data-lane]")) run(() => handle("assign", +t.dataset.lane, +t.value));
    if (t.id === "vp-switch") {
      select(t.value, true);
      group = search = "";
      filter = "all";
      render();
    }
    if (t.id === "vp-group") {
      group = t.value;
      refreshList();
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
