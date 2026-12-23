"use strict";
// Clash Reference -- vanilla JS, hash routing, data in data/*.json.
// Add a category: drop data/<id>.json (same shape as elixir.json) and set "data" for it in data/categories.json.
const $ = (s, el = document) => el.querySelector(s);
const app = $("#app"), titleEl = $("#title"), backBtn = $("#back"), tabsEl = $("#tabs");
// Query-only preview: never persists or changes the published category manifest.
const preview = new URLSearchParams(location.search).get("preview");
// Highest supported TH; update here when new Town Hall data is added.
const MAX_TH = 19;
// Shown while the wiki is still filling in the latest update (set to a message; "" hides it).
const UPDATE_NOTE = "";
const savedTH = Number(localStorage.getItem("cr.th"));
const hasSavedTH = Number.isInteger(savedTH) && savedTH >= 1 && savedTH <= MAX_TH;
const S = {
  th: hasSavedTH ? Math.min(savedTH, MAX_TH) : MAX_TH,
  only: localStorage.getItem("cr.only") !== "0",
  tab: localStorage.getItem("cr.tab") || "stats",
  lvl: {}, cur: {},
};
let CATS = null, INFO = null; const CACHE = {}, PENDING = {};
// Offline support and faster repeat visits on the live site only (tests use other hosts).
const useServiceWorker = typeof navigator !== "undefined" && "serviceWorker" in navigator && /^(?:clashref-planner-preview\.clashref\.workers\.dev|chasemsutton\.github\.io|clashref\.github\.io|localhost|127\.0\.0\.1)$/.test(location.hostname);
const categoryPath = (c) => c.data || ((preview === "true" || preview === "all" || preview === c.id) ? `data/${c.id}.json` : null);
// "TBA" marks values of the latest update that aren't on the wiki yet.
const isTBA = (v) => v === "TBA";
// Classic categories show their note while it explains TBA values from the latest update.
const updateNote = (cat) => (/\bTBA\b/.test(cat.note || "") ? `<p class="note">${esc(cat.note)}</p>` : "");
// Group tiles (e.g. Guardians) open a list of other units in the same category: a unit's
// "groupOf" names its members. Town Hall's Guardians predate the field.
const LEGACY_GROUPS = {townhall: {"Town Hall/Guardians": ["Longshot", "Smasher", "Logger"]}};
const groupSlug = (name) => name.split("/").pop().toLowerCase().replace(/[^a-z0-9]+/g, "-");
function catGroups(cat) {
  const out = {};
  for (const u of cat?.units || []) if (u.groupOf) out[u.n] = u.groupOf;
  return Object.keys(out).length ? out : LEGACY_GROUPS[cat?.id] || {};
}
const unitHref = (catId, u) => catGroups(CACHE[catId])[u.n] ? `#/c/${catId}?group=${groupSlug(u.n)}` : `#/c/${catId}/${encodeURIComponent(u.n)}`;
const removedText = (u) => u.removedLabel || `Removed at TH ${u.removedAtTH}`;
const tbaNote = (n) => `${n} of these upgrade${n === 1 ? " hasn't" : "s haven't"} been revealed yet (TBA), so the totals leave ${n === 1 ? "it" : "them"} out.`;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (v) => (typeof v === "number" ? v.toLocaleString("en-US") : v);
const mins = (t) => { const g = (re) => { const m = String(t).match(re); return m ? +m[1] : 0; }; return g(/(\d+)d/) * 1440 + g(/(\d+)h/) * 60 + g(/(\d+)m/); };
const fmtMins = (m) => { const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60; return [d && d + "d", h && h + "h", mm && mm + "m"].filter(Boolean).join(" ") || "0m"; };
const short = (n) => n >= 1e6 ? (n / 1e6).toFixed(n % 1e6 ? 1 : 0).replace(/\.0$/, "") + "M" : n >= 1e3 ? Math.round(n / 1e3) + "K" : String(n);

// ---- settings bar ----
// Reference opens inside ClashPlan for people who use the planner. Settings is a page there.
let inPlan = false;
const thSel = $("#thSel");
for (let i = 1; i <= MAX_TH; i++) thSel.insertAdjacentHTML("beforeend", `<option value="${i}">Town Hall ${i}</option>`);
// With a village in ClashPlan, the Town Hall and Gold Pass follow it until one is picked here.
// Returns whether anything is different from the last time.
function followPlan() {
  const plan = Planner.now(), th = !!plan && !localStorage.getItem("cr.thOwn"), gp = !!plan && savedPass() === null;
  if (th && S.th !== plan.th) { S.th = plan.th; S.lvl = {}; localStorage.setItem("cr.th", S.th); }
  S.gp = gp ? plan.gp : loadGoldPass();
  for (const select of [thSel, gpSel]) {
    const option = select.querySelector("[value=plan]");
    if (!plan) option?.remove();
    else if (!option) select.insertAdjacentHTML("afterbegin", '<option value="plan">Follow ClashPlan</option>');
  }
  thSel.value = th ? "plan" : S.th;
  gpSel.value = gp ? "plan" : S.gp;
  $("#thHint").textContent = th ? `Town Hall ${S.th} right now.` : "";
  $("#gpHint").textContent = gp ? `Uses the Gold Pass unlocks planned in ClashPlan, ${S.gp ? S.gp + "%" : "none"} right now.` : "Resets each month with the pass.";
  const state = [S.th, S.gp, ...DISCOUNT_EVENTS.map(eventOn)].join(), changed = state !== S.drawn;
  S.drawn = state;
  return changed;
}
function syncSettings() { const changed = followPlan(); $("#onlyTH").checked = S.only; $("#thBadge").textContent = S.th; syncDiscountControls(); return changed; }
function selectTownHall(level) { S.th = level; S.lvl = {}; localStorage.setItem("cr.th", S.th); syncSettings(); render(); }
thSel.onchange = () => {
  const own = thSel.value !== "plan";
  if (own && Planner.now()) localStorage.setItem("cr.thOwn", "1"); else localStorage.removeItem("cr.thOwn");
  if (own) selectTownHall(+thSel.value); else render();
};
function welcomeTownHall() {
  const dialog = $("#welcomeTH"), select = $("#welcomeTHSelect");
  if (location.hash.startsWith("#/village") || hasSavedTH || typeof dialog.showModal !== "function") return;
  $("#welcomeImport").onclick = () => { dialog.close(); location.hash = "#/village"; };
  select.innerHTML = thSel.innerHTML;
  select.value = S.th;
  $("#welcomeTHForm").onsubmit = (event) => {
    event.preventDefault();
    selectTownHall(+select.value);
    dialog.close();
    $("#settingsBtn").focus();
  };
  dialog.addEventListener("cancel", (event) => event.preventDefault());
  dialog.showModal();
}
$("#onlyTH").onchange = (e) => { S.only = e.target.checked; localStorage.setItem("cr.only", S.only ? "1" : "0"); render(); };
function showSettings(open) {
  $("#settings").hidden = !open;
  $("#settingsBtn").setAttribute("aria-expanded", String(open));
}
$("#settingsBtn").onclick = () => showSettings($("#settings").hidden);
// A category hidden from Home is shown at the top of the category that leads with it
// (Walls inside Defenses), so Back from its items returns there instead of to its own page.
const hostCat = (id) => CATS?.groups.flatMap((g) => g.cats).find((c) => c.leadingCategories?.includes(id))?.id;
backBtn.onclick = () => {
  const r = route();
  // Pages opened from a link on another page ("See Super Barbarian", a Guardians tile on Town Hall) carry ?from= so Back returns there.
  const from = r.from ? "&from=" + encodeURIComponent(r.from) : "";
  if (r.group) { location.hash = r.unit ? `#/c/${r.cat}?group=${encodeURIComponent(r.group)}${from}` : r.from || `#/c/${r.cat}`; return; }
  if (r.from) { location.hash = r.from; return; }
  const host = hostCat(r.cat);
  location.hash = r.unit ? `#/c/${host || r.cat}${r.cat === "equip" && r.hero ? "?hero=" + encodeURIComponent(r.hero) : ""}` : r.cat === "equip" && r.hero ? `#/c/heroes/${encodeURIComponent(r.hero)}` : host ? `#/c/${host}` : "#/";
};
tabsEl.querySelectorAll("button").forEach((b) => (b.onclick = () => { S.tab = b.dataset.tab; localStorage.setItem("cr.tab", S.tab); render(); }));

// ---- helpers over a category data file ----
const reqTH = (cat, u, r) => { if (cat.rowTH) return +r[r.length - 1]; const lab = +r[r.length - 1]; return lab ? lab + cat.thOffset : u.u; };
const unlockText = (cat, u) => u.unl || `${cat.unlock} ${u.b} (TH${u.u})`;
const resOf = (cat, u) => u.res || cat.res;
const maxAt = (cat, u) => { let m = 0; u.l.forEach((r) => { if (reqTH(cat, u, r) <= S.th) m = +r[0]; }); return m; };
const imgFor = (u, lvl) => {
  if (!u.img || !u.img.length) return u.av;
  for (const [url, range] of u.img) { const [a, b] = String(range).split("-").map(Number); if (lvl >= a && lvl <= (b || a)) return url; }
  return u.img[u.img.length - 1][0];
};
function levelPill(level, fullMax, fallback, kind = "Lv", extra = "") {
  const full = level > 0 && level === fullMax;
  const maximum = kind === "Qty" ? "Maximum quantity in game" : "Maximum level in game";
  return `<span class="sub${extra}${full ? " full-max" : ""}"${full ? ` title="${maximum}" aria-label="${kind} ${level}, ${maximum.toLowerCase()}"` : ''}>${level ? kind + " " + level : esc(fallback)}</span>`;
}
const img = (src, alt, cls = "") => `<img class="${cls}" src="${esc(src)}" alt="${esc(alt)}" loading="${cls === "av" || cls === "lv" ? "eager" : "lazy"}" referrerpolicy="no-referrer">`;
// Keep source labels in tooltips/accessibility text; only compact their presentation.
const RESOURCE_ICONS = {
  "Gold": "1/10/Gold.png/revision/latest?cb=20180110234054",
  "Elixir": "4/43/Elixir.png/revision/latest?cb=20180110233824",
  "Dark Elixir": "4/4e/Dark_Elixir.png/revision/latest?cb=20180110233856",
  "Shiny Ore": "d/da/Shiny_Ore.png/revision/latest?cb=20231214003018",
  "Glowy Ore": "7/72/Glowy_Ore.png/revision/latest?cb=20231214002947",
  "Starry Ore": "0/07/Starry_Ore.png/revision/latest?cb=20231214002537",
  "Gems": "d/d5/Gems.png/revision/latest?cb=20150520002705",
  "Wall Ring": "6/60/Wall_Ring.png/revision/latest?cb=20180302001348",
};
function compactColumn(label) {
  return label.replace(/^Ability Attributes \/ /, "").replace(/^Hero Boosts? \/ /, "Hero ")
    .replace(/Damage per Second/gi, "DPS").replace(/Damage per (?:Hit|Shot|Attack)/gi, "Dmg/hit")
    .replace(/Hitpoints?/gi, "HP").replace(/Laboratory/gi, "Lab").replace(/Blacksmith/gi, "Smith")
    .replace(/Town Hall/g, "TH").replace(/Builder Hall/g, "BH")
    .replace(/Level Required/g, "lvl").replace(/ Level\b/g, " lvl")
    .replace(/^(?:Research|Build|Upgrade) Time$/, "Time").replace(/Experience Gained/g, "XP")
    .replace(/Movement Speed/g, "Move speed").replace(/Increase/gi, "+")
    .replace(/Maximum/g, "Max").replace(/Number of /g, "").replace(/Health Recovery/g, "Healing");
}
function columnHeader(label, resource = "") {
  const names = resource ? resource.split(" / ") : [];
  const capacity = /capacity|^Total.*storage/i.test(label);
  if (!resource && capacity) names.push(...new Set(label.match(/\b(?:Dark Elixir|Gold|Elixir)\b/g) || []));
  if (!resource && /cost/i.test(label)) {
    const ore = label.match(/\b(?:Shiny|Glowy|Starry) Ore\b/);
    const match = label.match(/\(([^)]+)\)/);
    if (ore) names.push(ore[0]);
    else if (match) names.push(...match[1].split(" / "));
  }
  const iconKey = (name) => name.replace(/^Builder /, "");
  if (names.length && names.every((n) => RESOURCE_ICONS[iconKey(n)])) {
    const description = capacity ? label : `${label}: ${names.join(" or ")}`;
    const kind = capacity ? /^Total/i.test(label) ? "Total" : "Capacity" : /cumulative/i.test(label) ? "Total" : /boost/i.test(label) ? "Boost" : /gear up/i.test(label) ? "Gear up" : "";
    return `<th class="resource-heading" title="${esc(description)}" aria-label="${esc(description)}">${names.map((name) => img("https://static.wikia.nocookie.net/clashofclans/images/" + RESOURCE_ICONS[iconKey(name)], name, "resource-icon")).join(" / ")}${kind ? `<small class="cost-kind">${kind}</small>` : ""}</th>`;
  }
  return `<th title="${esc(label)}" aria-label="${esc(label)}"><span class="column-label">${esc(compactColumn(label))}</span></th>`;
}
function tableTitle(table, cat) {
  const source = (table.heading || "").replace(/\s*\[\s*\]/g, "");
  const superchargeSection = /^Supercharges?(?: \/|$)/i.test(source);
  if (source && !/^(?:Statistics|Supercharges?)(?: \/|$)/i.test(source)) return source;
  const columns = table.columns.join(" | ");
  let title;
  if (/^charge/i.test(table.columns[0]) || (superchargeSection && /^level$/i.test(table.columns[0]))) title = "Supercharge stats";
  else if (/gear up/i.test(columns)) title = "Gear-up requirements";
  else if (/boost (?:cost|duration)/i.test(columns)) title = "Boost requirements";
  else if (/^(?:(?:TH|BH) )?level$/i.test(table.columns[0])) title = /cost|time/i.test(columns) ? "Upgrade stats" : "Stats by level";
  else if (/rarity|unlock requirement/i.test(columns)) title = "Equipment details";
  else if (/^(?:Town|Builder) Hall Level$/i.test(table.columns[0])) title = "Hall requirements";
  else if (["espells", "dspells"].includes(cat.id)) title = "Spell details";
  else if (cat.id === "equip") title = "Ability details";
  else if (/attack|preferred target|movement speed|range/i.test(columns)) title = "Attack details";
  else title = "General details";
  const context = source.split(" / ").slice(1).filter((part) => !["Home Village", "Builder Base"].includes(part));
  return [title, ...context].join(" / ");
}
function tableColumnOrder(columns) {
  const rest = columns.map((_, i) => i).slice(1);
  if (!/level|charge/i.test(columns[0])) return [0, ...rest];
  const cost = (i) => /cost/i.test(columns[i]);
  return [0, ...rest.filter(cost), ...rest.filter((i) => !cost(i))];
}
// Data files use normal HTTP caching (GitHub Pages: 10 minutes); only the small
// manifest is revalidated every load. Concurrent loads share one request.
async function loadCat(id) {
  const meta = CATS.groups.flatMap((g) => g.cats).find((c) => c.id === id);
  if (!meta || !categoryPath(meta)) return null;
  if (CACHE[id]) return CACHE[id];
  return PENDING[id] ||= fetch(categoryPath(meta)).then(async (response) => response.ok ? (CACHE[id] = await response.json()) : null)
    .finally(() => { delete PENDING[id]; });
}
let infoPending = null;
async function loadInfo() {
  if (INFO) return INFO;
  return infoPending ||= fetch("data/info.json").then((response) => {
    if (!response.ok) throw new Error("Info descriptions unavailable");
    return response.json();
  }).then((data) => (INFO = data)).finally(() => { infoPending = null; });
}
// After the first screen is drawn, quietly load every open category so search and
// navigation are instant. Skipped when the visitor asks to save data or is on 2G.
let prefetched = false;
function prefetchAll() {
  if (prefetched || typeof navigator === "undefined" || typeof window.setTimeout !== "function") return;
  prefetched = true;
  const conn = navigator.connection;
  if (conn?.saveData || /2g$/.test(conn?.effectiveType || "")) return;
  const idle = window.requestIdleCallback ? (fn) => window.requestIdleCallback(fn, {timeout: 3000}) : (fn) => window.setTimeout(fn, 1000);
  // On a first visit, give the new service worker a moment to take over so the
  // preloaded data is also saved for offline use.
  const sw = useServiceWorker ? navigator.serviceWorker : null;
  const ready = sw && !sw.controller ? new Promise((resolve) => { sw.addEventListener("controllerchange", resolve, {once: true}); window.setTimeout(resolve, 4000); }) : Promise.resolve();
  ready.then(() => idle(() => {
    CATS.groups.flatMap((g) => g.cats).filter(categoryPath).forEach((c) => loadCat(c.id).catch(() => {}));
    loadInfo().catch(() => {});
  }));
}
function route() {
  const [path, query = ""] = location.hash.replace(/^#\/?/, "").split("?");
  const p = path.split("/").map(decodeURIComponent);
  const q = new URLSearchParams(query);
  return p[0] === "c" ? {cat: p[1], unit: p[2], hero: q.get("hero") || "", group: q.get("group") || "", from: q.get("from") || ""} : {};
}

// ---- views ----
function footer() {
  return `
  <footer class="src">Sources: upgrade costs, times, HP and DPS from the game's own files (game data of Nov 17, 2026, via the <a href="https://github.com/clashperk/clashofclans.js" target="_blank" rel="noopener">clashofclans.js</a> and <a href="https://github.com/ClashKingInc/ClashKingAssets" target="_blank" rel="noopener">ClashKing</a> exports); other stats and images from the <a href="https://clashofclans.fandom.com/wiki/Clash_of_Clans_Wiki" target="_blank" rel="noopener">Clash of Clans Fandom wiki</a> (read Dec 9, 2026), including the Town Hall 19 update, the 2025\u20132026 cost and time cuts and the Oct 20, 2026 balance changes; checked against <a href="https://supercell.com/en/games/clashofclans/blog/" target="_blank" rel="noopener">Supercell's patch notes</a> through Nov 16, 2026. Unofficial fan reference, not affiliated with Supercell.</footer>`;
}
function home() {
  setChrome("Clash Reference", false, false);
  app.innerHTML = CATS.groups.map((g) => `<h2 class="group">${esc(g.heading)}</h2><div class="grid">${g.cats.filter((c) => !c.hiddenFromHome).map((c) => categoryPath(c)
    ? `<a class="tile" href="#/c/${c.id}">${img(c.img, c.label)}${!c.data ? '<span class="sub">Preview</span>' : ""}<span class="lbl">${esc(c.label)}</span></a>`
    : `<div class="tile off" aria-disabled="true">${img(c.img, c.label)}<span class="sub">Coming soon</span><span class="lbl">${esc(c.label)}</span></div>`).join("")}</div>`).join("") + footer();
}
function infoCopy(cat, u) {
  const copy = INFO?.entries?.[cat.id]?.[u.n];
  if (!copy) return "";
  const node = (item) => `<div class="merge-building">${img(item.url, `${item.name} level ${item.level}`)}<span>${esc(item.name)}</span><small>Level ${item.level}</small></div>`;
  const merge = copy.merge ? `<figure class="info-merge"><div class="merge-flow">${node(copy.merge.ingredients[0])}<span class="merge-symbol" aria-hidden="true">+</span>${node(copy.merge.ingredients[1])}<span class="merge-symbol" aria-hidden="true">&rarr;</span>${node(copy.merge.result)}</div><figcaption>${esc(copy.merge.caption)}</figcaption></figure>` : "";
  return `<article class="info-copy"><h3>About ${esc(u.n.replace("/Builder Base", "").replace("Town Hall/", ""))}</h3><p>${esc(copy.overview)}</p>${copy.mechanics?.length ? `<h4>How it works</h4>${copy.mechanics.map((text) => `<p>${esc(text)}</p>`).join("")}` : ""}${merge}<h4>Practical use</h4><p>${esc(copy.strategy)}</p><p class="info-reference">Mechanics reference: <a href="${esc(copy.source.url)}" target="_blank" rel="noopener">Clash of Clans Wiki</a></p></article>`;
}
function catView(cat) {
  if (cat.format === "wiki-review-v1") return reviewCategory(cat);
  setChrome(cat.label, true, false);
  const list = cat.units;
  app.innerHTML = updateNote(cat) + `<div class="grid units">${list.map((u) => { const m = maxAt(cat, u); return `<a class="tile unit ${m ? "" : "locked"}" href="#/c/${cat.id}/${encodeURIComponent(u.n)}">${img(u.av, u.n)}${levelPill(m, +u.l[u.l.length - 1][0], "Unlock at TH " + u.u)}<span class="lbl">${esc(u.n)}</span></a>`; }).join("")}</div>
  <p class="note">Badge = max level at TH${S.th}; gray cards show the unlock TH. ${inPlan ? 'Change your Town Hall in <a href="#/village/settings/ref">Settings</a>.' : "Tap the TH button at top right to change Town Hall."}</p>` + footer();
  Planner.category();
}
function troopConnection(cat, u) {
  if (!["elixir", "dark", "super"].includes(cat.id)) return null;
  const boosted = cat.id === "super" ? u : CACHE.super?.units.find((troop) => troop.baseTroop === u.n);
  if (!boosted?.baseTroop || !boosted.baseResearch) return null;
  const baseCat = Object.values(boosted.baseResearch)[0].resource === "Dark Elixir" ? "dark" : "elixir";
  const target = cat.id === "super" ? baseCat : "super";
  const meta = CATS?.groups.flatMap((g) => g.cats).find((c) => c.id === target);
  if (!meta || !categoryPath(meta)) return null;
  return {cat: target, name: cat.id === "super" ? boosted.baseTroop : boosted.n, base: boosted.baseTroop, level: boosted.baseLevelRequired, th: boosted.unlockTH};
}
function troopLink(cat, u) {
  const link = troopConnection(cat, u);
  return link ? `<div class="troop-connection"><a class="related-link" href="#/c/${link.cat}/${encodeURIComponent(link.name)}?from=${fromHere()}">See ${esc(link.name)} &rarr;</a><p>Boost requires ${esc(link.base)} level ${link.level} \u00b7 TH${link.th}</p></div>` : "";
}
// The current page as a ?from= target, without its own from so links don't nest.
const fromHere = () => { const [path, query = ""] = location.hash.split("?"), q = new URLSearchParams(query); q.delete("from"); return encodeURIComponent(path + (String(q) ? "?" + q : "")); };
const isBuildingCategory = (cat) => ["defenses", "traps", "army", "resource", "walls", "townhall", "crafted", "supercharge", "bbdefenses", "bbtraps", "bbbuildings", "bbwalls"].includes(cat.id);
const buildingLabel = (name) => name.replace(/\/Builder Base$/, "").replace(/^Town Hall\//, "");
function levelUnlockNotice(required, current, kind = "TH") {
  return required > current ? `<p class="level-unlock" role="status">Unlocks at ${kind} ${required}</p>` : "";
}
function detailArtwork(cat, u, level) {
  const single = isBuildingCategory(cat) || ["heroes", "bbheroes"].includes(cat.id);
  const levelImage = cat.format === "wiki-review-v1" ? reviewLevelImage(u, level) : img(imgFor(u, level), `${u.n} level ${level}`, "lv");
  if (single) return `<div class="imgs single">${levelImage || img(u.av, u.n, "lv")}</div>`;
  return `<div class="imgs${levelImage ? "" : " single"}">${u.av ? img(u.av, u.n, "av") : ""}${levelImage}</div>`;
}
function unitView(cat, u) {
  if (cat.format === "wiki-review-v1") return reviewUnit(cat, u);
  setChrome(isBuildingCategory(cat) ? buildingLabel(u.n) : u.n, true, true);
  const k = u.c.length, maxAll = +u.l[u.l.length - 1][0], mTH = maxAt(cat, u);
  const levels = u.l.map((r) => +r[0]);
  const key = cat.id + "|" + u.n;
  let lvl = S.lvl[key] || mTH || levels[0]; if (!levels.includes(lvl)) lvl = mTH || levels[0];
  const row = u.l.find((r) => +r[0] === lvl) || u.l[0];
  const idx = levels.indexOf(lvl);
  const R = resOf(cat, u), D = discountsFor(cat.id);
  const needs =+row[3 + k] ? `${cat.reqName} ${row[3 + k]} (TH${reqTH(cat, u, row)})` : unlockText(cat, u);
  let html = `<div class="hero">${detailArtwork(cat, u, lvl)}
    <div class="lvpick"><button id="lvDown" ${idx <= 0 ? "disabled" : ""} aria-label="Lower level">&minus;</button><div class="lvnum">Level ${lvl}<small>${mTH ? "max " + mTH + " at TH" + S.th : "Unlock at TH " + u.u} \u00b7 ${maxAll} in game</small></div><button id="lvUp" ${idx < 0 || idx >= levels.length - 1 ? "disabled" : ""} aria-label="Higher level">+</button></div>
    ${levelUnlockNotice(reqTH(cat, u, row), S.th)}<div class="cap">${u.hs ? "Housing " + u.hs + " \u00b7 " : ""}Unlocks: ${esc(unlockText(cat, u))} \u00b7 Upgrades with ${R}</div>${cat.id === "heroes" ? `<a class="related-link" href="#/c/equip?hero=${encodeURIComponent(u.n)}" aria-label="See ${esc(u.n)} equipment">See equipment &rarr;</a>` : ""}${troopLink(cat, u)}</div>
    `;
  if (S.tab !== "info") html += `<div class="props">${u.c.map((c, i) => `<div><span>${esc(c)}</span><span>${fmt(row[1 + i])}</span></div>`).join("")}
    <div><span>Upgrade cost</span><span>${isTBA(row[1 + k]) ? "TBA" : +row[1 + k] ? discCell(+row[1 + k], "cost", D) + " " + R : "Unlocked with the " + cat.noun}</span></div>
    <div><span>Upgrade time</span><span>${row[2 + k] ? discCell(row[2 + k], "time", D) : "\u2013"}</span></div><div><span>Needs</span><span>${needs}</span></div></div>`;
  const tab = S.tab;
  if (tab === "stats") {
    const rows = u.l;
    html += `<h3 class="sec">Upgrade stats</h3><div class="tblwrap"><table><thead><tr>${columnHeader("Level")}${columnHeader("Upgrade cost", R)}${columnHeader("Time")}${u.c.map((c) => columnHeader(c)).join("")}${columnHeader(cat.req)}${columnHeader("TH")}</tr></thead><tbody>
    ${rows.map((r) => `<tr class="${+r[0] === lvl ? "sel " : ""}${reqTH(cat, u, r) > S.th ? "over" : ""}" data-l="${r[0]}"><td><b>${r[0]}</b></td><td class="cost">${isTBA(r[1 + k]) ? "TBA" : +r[1 + k] ? discCell(+r[1 + k], "cost", D) : "\u2013"}</td><td>${r[2 + k] ? discCell(r[2 + k], "time", D) : "\u2013"}</td>${u.c.map((c, i) => `<td>${fmt(r[1 + i])}</td>`).join("")}<td>${+r[3 + k] || "\u2013"}</td><td>${reqTH(cat, u, r)}</td></tr>`).join("")}</tbody></table></div>
    <p class="note">Cost (${R}) and time are to reach that level. ${cat.req} = ${cat.reqName} level required. Tap a row to select it. Swipe the table sideways for more columns.${D.list.length ? " " + esc(discountSummary(cat.id)) : ""}</p>`;
  } else if (tab === "info") {
    const P = [...(u.hs ? [["Housing space", u.hs]] : []), ["Preferred target", u.tg], ["Attack type", u.at], ["Movement speed", u.ms], ["Attack speed", u.sp], ["Range", u.rg], ...u.ex,
      ["Upgrade resource", R], ["Unlocks", unlockText(cat, u)], [`Max level at TH${S.th}`, mTH || "Not unlocked yet"], ["Max level in game", `${maxAll} (TH${reqTH(cat, u, u.l[u.l.length - 1])})`],
      ...(cat.regen ? [["Regeneration time", cat.regen]] : []), ["Last balance change", u.ch || "\u2013"]];
    const ths = []; for (let t = 1; t <= MAX_TH; t++) { let m = 0; u.l.forEach((r) => { if (reqTH(cat, u, r) <= t) m = +r[0]; }); if (m) ths.push([t, m]); }
    html += infoCopy(cat, u) + `<details class="info-details"><summary>Technical details &amp; hall caps</summary>${u.note ? `<div class="props"><div><span>${esc(u.note)}</span></div></div>` : ""}<div class="props">${P.map(([a, b]) => `<div><span>${esc(a)}</span><span>${esc(b)}</span></div>`).join("")}</div>
    ${u.eq ? `<h3 class="sec">Equipment &amp; pets</h3><div class="props"><div><span>Equipment (pick 2)</span><span>${u.eq.map(esc).join(", ")}</span></div><div><span>Pets</span><span>${esc(u.pets || "")}</span></div></div>` : ""}
    <h3 class="sec">Max level by Town Hall</h3><div class="tblwrap"><table><thead><tr><th>Town Hall</th><th>Max level</th></tr></thead><tbody>${ths.map(([t, m]) => `<tr class="${t === S.th ? "sel" : ""}"><td>TH${t}</td><td>${m}</td></tr>`).join("")}</tbody></table></div></details>`;
  } else if (tab === "images") {
    html += `<h3 class="sec">Images</h3><div class="imgs-list">${(u.img || []).map(([src, range, label]) => { const [a, b] = String(range).split("-").map(Number); const sel = lvl >= a && lvl <= (b || a); return `<figure class="${sel ? "sel" : ""}">${img(src, u.n + " level " + range)}<figcaption>${esc(label || "Level " + range)}</figcaption></figure>`; }).join("") || "<p class='note'>No level images yet.</p>"}</div>`;
  } else if (tab === "max") {
    const target = S.only ? mTH : maxAll;
    let cur = Math.min(S.cur[key] || 1, Math.max(target, 1));
    const left = u.l.filter((r) => +r[0] > cur && +r[0] <= target);
    const cost = left.reduce((s, r) => s + Math.round((+r[1 + k] || 0) * D.cost), 0), time = Math.round(left.reduce((s, r) => s + mins(r[2 + k]) * D.time, 0));
    const unknown = left.filter((r) => isTBA(r[1 + k]) || isTBA(r[2 + k])).length;
    html += `<h3 class="sec">Remaining to max</h3><div class="props maxbox">
      <div><span>My current level</span><span><select id="curSel">${Array.from({ length: Math.max(target, 1) }, (_, i) => `<option ${i + 1 === cur ? "selected" : ""}>${i + 1}</option>`).join("")}</select></span></div>
      <div><span>Target</span><span>Level ${target || "\u2013"} ${S.only ? "(max at TH" + S.th + ")" : "(max in game)"}</span></div>
      <div><span>Upgrades left</span><span>${left.length}</span></div>
      <div><span>${R} needed</span><span class="big${D.cost < 1 ? " disc" : ""}"${D.cost < 1 ? "" : ' style="color:var(--elix)"'}>${fmt(cost)}</span></div>
      <div><span>${cat.timeLabel || "Lab time"}</span><span class="big${D.time < 1 ? " disc" : ""}">${fmtMins(time)}</span></div></div>
      ${unknown ? `<p class="note">${tbaNote(unknown)}</p>` : ""}<p class="note">${esc(discountSummary(cat.id))}</p>`;
  }
  app.innerHTML = html + updateNote(cat) + footer();
  Planner.detail(cat, u);
  const go = (d) => { const n = levels[idx + d]; if (n) { S.lvl[key] = n; unitView(cat, u); } };
  $("#lvDown").onclick = () => go(-1); $("#lvUp").onclick = () => go(1);
  app.querySelectorAll("tr[data-l]").forEach((tr) => (tr.onclick = () => { S.lvl[key] = +tr.dataset.l; unitView(cat, u); }));
  const cs = $("#curSel"); if (cs) cs.onchange = () => { S.cur[key] = +cs.value; unitView(cat, u); };
  tabsEl.querySelectorAll("button").forEach((b) => b.classList.toggle("on", b.dataset.tab === tab));
}
function setChrome(t, back, tabs) { titleEl.textContent = t; document.title = t === "Clash Reference" ? t : t + " \u00b7 Clash Reference"; backBtn.hidden = !back; tabsEl.hidden = !tabs;
  const r = route();
  let path = r.cat ? "/c/" + encodeURIComponent(r.cat) + (r.unit ? "/" + encodeURIComponent(r.unit) : "") : "/";
  const filters = new URLSearchParams();
  if (r.cat === "equip" && r.hero && CACHE.equip?.units.some((u) => u.hero === r.hero)) filters.set("hero", r.hero);
  if (r.group) filters.set("group", r.group);
  if (filters.size) path += "?" + filters;
  window.ClashAnalytics?.page({path, title: document.title});
}

const reviewHall = (cat) => cat.id.startsWith("bb") ? Number(localStorage.getItem("cr.bh") || 10) : S.th;
const quantityAtHall = (u, hall, counts = u.quantityByHall) => Math.max(0, ...Object.entries(counts || {}).filter(([h]) => +h <= hall).map(([, qty]) => qty));
function reviewHallControl(cat) {
  return cat.id.startsWith("bb") ? `<p class="note"><label>Builder Hall <select id="reviewHall">${Array.from({length: 10}, (_, i) => `<option value="${i + 1}" ${reviewHall(cat) === i + 1 ? "selected" : ""}>${i + 1}</option>`).join("")}</select></label></p>` : "";
}
function bindReviewHall(cat, rerender) {
  if ($("#reviewHall")) $("#reviewHall").onchange = (e) => { localStorage.setItem("cr.bh", e.target.value); S.lvl = {}; rerender(); };
}
function reviewTotals(cat, u, table, levels, key) {
  if (u.progressionNote) return `<p class="note">${esc(u.progressionNote)}</p>`;
  if (u.removedAtTH && reviewHall(cat) >= u.removedAtTH) return `<p class="note">${esc(removedText(u))}. Historical upgrade stats remain available in Stats.</p>`;
  if (!table || !u.hallByLevel) return `<p class="note">Totals need a verified hall mapping. See Stats for individual costs and times.</p>`;
  if (!levels.length) return `<p class="note">Unlock at ${cat.id.startsWith("bb") ? "BH" : "TH"} ${Math.min(...Object.values(u.hallByLevel))}. Select a higher hall to calculate upgrades.</p>`;
  const current = levels.includes(String(S.cur[key])) ? String(S.cur[key]) : levels[0];
  const remaining = table.rows.filter((r) => levels.includes(r[0]) && +r[0] > +current);
  const costs = table.columns.map((c, i) => ({c, i})).filter(({c}) => /cost/i.test(c) && !/cumulative|boost|gear up/i.test(c));
  const timeIndex = table.columns.findIndex((c) => /(?:build|upgrade|research) time/i.test(c));
  // Unrevealed (TBA) upgrades in a previewed update are left out of the totals and counted in a note.
  const left = remaining.filter((r) => ![...costs.map(({i}) => i), timeIndex].some((i) => isTBA(r[i])));
  const unknown = remaining.length - left.length;
  if (!costs.length) return `<p class="note">No direct upgrade cost is listed for this unit. See its source requirements in Stats.</p>`;
  const parse = (v) => /^(?:[\d,]+|N\/A|\u2013|-)$/.test(v || "") ? (Number(v.replaceAll(",", "")) || 0) : null;
  if (costs.some(({i}) => left.some((r) => parse(r[i]) === null))) return `<p class="note">Costs include special conditions; use the individual rows in Stats.</p>`;
  const seconds = (v) => {
    if (/^(N\/A|\u2013|-)$/.test(v || "")) return 0;
    if (!/^(?:\d+\s*[dhms]\s*)+$/.test(v || "")) return null;
    return [...v.matchAll(/(\d+)\s*([dhms])/g)].reduce((a, m) => a + +m[1] * ({d:86400,h:3600,m:60,s:1}[m[2]]), 0);
  };
  const D = discountsFor(cat.id);
  const times = timeIndex < 0 ? [] : left.map((r) => { const s = seconds(r[timeIndex]); return s === null ? null : s * D.time; });
  const costTotal = (c, i) => { const m = discountKind(c) === "cost" ? D.cost : 1; return {m, total: left.reduce((a, r) => a + Math.round(parse(r[i]) * m), 0)}; };
  const costRows = costs.map(({c, i}) => { const {m, total} = costTotal(c, i); return `<div><span>${esc(c)}</span><span${m < 1 ? ' class="disc"' : ""}>${fmt(total)}</span></div>`; }).join("");
  return `<div class="props"><div><span>My current level</span><select id="reviewCurrent">${levels.map((v) => `<option ${v === current ? "selected" : ""}>${v}</option>`).join("")}</select></div><div><span>Target</span><span>Level ${levels[levels.length - 1]}</span></div>${costRows}${u.upgradeTime === "Instant" ? `<div><span>Upgrade time</span><span>Instant</span></div>` : ""}${timeIndex >= 0 && !times.includes(null) ? `<div><span>Upgrade time</span><span${D.time < 1 ? ' class="disc"' : ""}>${fmtMins(Math.floor(times.reduce((a,b) => a+b,0) / 60))}</span></div>` : ""}</div>${unknown ? `<p class="note">${tbaNote(unknown)}</p>` : ""}<p class="note">${esc(discountSummary(cat.id))} Alternative payment columns are shown separately. Excludes prerequisite building upgrades.</p>`;
}
// Source-table previews deliberately do not infer hall limits from troop levels.
// Multiple tables preserve alternate attack modes, abilities and resource costs.
// "unverified" also holds reminders for whoever keeps the data up to date. Those aren't shown.
function reviewNotes(u) {
  const doubts = new Set((u.unverified || []).filter((x) => !/manual (?:review|verification)/.test(x)));
  return [u.note, ...doubts].filter(Boolean).map((x) => `<p class="note">${esc(x)}</p>`).join("");
}
function reviewCategory(cat) {
  const groups = catGroups(cat);
  const groupTile = Object.keys(groups).find((n) => groupSlug(n) === route().group);
  const inGroups = new Set(Object.values(groups).flat());
  setChrome(groupTile ? buildingLabel(groupTile) : cat.label, true, false);
  const hall = reviewHall(cat);
  const hero = cat.id === "equip" ? route().hero || "" : "";
  const heroes = cat.id === "equip" ? [...new Set(cat.units.map((u) => u.hero))] : [];
  const suffix = hero ? "?hero=" + encodeURIComponent(hero) : groupTile ? "?group=" + groupSlug(groupTile) + (route().from ? "&from=" + encodeURIComponent(route().from) : "") : "";
  const meta = CATS.groups.flatMap((g) => g.cats).find((c) => c.id === cat.id);
  const linked = (meta?.leadingCategories || []).flatMap((id) => (CACHE[id]?.units || []).map((u) => ({u, id})));
  const list = [...linked.map((item) => item.u), ...cat.units].filter((u) => (!hero || u.hero === hero) && (groupTile ? groups[groupTile].includes(u.n) : !inGroups.has(u.n)));
  const renderTile = (u) => {
    const targetCat = linked.find((item) => item.u === u)?.id || cat.id;
    const caps = u.hallByLevel;
    const max = caps ? Math.max(0, ...Object.entries(caps).filter(([, h]) => h <= hall).map(([l]) => +l)) : null;
    const unlock = caps ? Math.min(...Object.values(caps)) : u.unlockHall;
    const removed = u.removedAtTH && hall >= u.removedAtTH;
    const locked = max === 0 || (unlock && hall < unlock);
    const badge = u.placeholderOnly && !locked && !removed ? levelPill(0, 0, "Lv TBA") : u.quantityByHall && quantityAtHall(u, hall) > 0 ? levelPill(quantityAtHall(u, hall), Math.max(...Object.values(u.quantityByHall)), "", "Qty") : removed ? levelPill(0, 0, removedText(u)) : caps ? levelPill(max, Math.max(...Object.keys(caps).map(Number)), `Unlock at ${cat.id.startsWith("bb") ? "BH" : "TH"} ${unlock}`, cat.id === "supercharge" ? "Charge" : cat.id === "crafted" ? "Module" : u.levelKind || "Lv") : levelPill(0, 0, unlock ? locked ? `Unlock at ${cat.id.startsWith("bb") ? "BH" : "TH"} ${unlock}` : u.n === "B.O.B Control" ? "Task upgrades" : "Available" : u.pill || "Hall cap unverified");
    // Walls show how many pieces the hall allows (top left) beside their level (top right).
    const pieces = u.countByHall && !locked ? quantityAtHall(u, hall, u.countByHall) : 0;
    const qty = pieces ? levelPill(pieces, Math.max(...Object.values(u.countByHall)), "", "Qty", " qty") : "";
    const building = isBuildingCategory(cat);
    const imageLevel = max || Math.min(...Object.keys(caps || {1: 1}).map(Number));
    const source = building ? buildingImage(u, imageLevel, hall)?.url || u.av : u.av;
    const artwork = building ? `<span class="tile-art">${img(source, caps && cat.id !== "supercharge" ? `${u.n} level ${imageLevel * (u.imageLevelMultiplier || 1)}` : u.n)}</span>` : source ? img(source, u.n) : "";
    return `<a class="tile unit${building ? " building" : ""}${cat.id === "defenses" ? " defense" : ""}${locked || removed ? " locked" : ""}" href="${removed && u.movedTo ? u.movedTo + (u.movedTo.includes("?") ? "&" : "?") + "from=" + fromHere() : groups[u.n] ? `#/c/${cat.id}?group=${groupSlug(u.n)}` : `#/c/${targetCat}/${encodeURIComponent(u.n)}${suffix}`}">${artwork}${qty}${badge}<span class="lbl">${esc(building ? buildingLabel(u.n) : u.n)}</span></a>`;
  };
  const tiles = cat.id === "equip" ? heroes.map((name) => {
    const items = list.filter((u) => u.hero === name);
    return items.length ? `<h2 class="equipment-group">${esc(name)}</h2>${items.map(renderTile).join("")}` : "";
  }).join("") : cat.sections && !groupTile ? (() => {
    const grouped = new Set(cat.sections.flatMap((section) => section.units));
    return list.filter((u) => !grouped.has(u.n)).map(renderTile).join("") + cat.sections.map((section) => {
      const items = list.filter((u) => section.units.includes(u.n));
      return items.length ? `<h2 class="equipment-group">${esc(section.heading)}</h2>${items.map(renderTile).join("")}` : "";
    }).join("");
  })() : list.map(renderTile).join("");
  const filter = cat.id === "equip" ? `<div class="equipment-filter"><label for="heroFilter">Hero</label><select id="heroFilter"><option value="">All heroes</option>${heroes.map((name) => `<option value="${esc(name)}" ${name === hero ? "selected" : ""}>${esc(name)}</option>`).join("")}</select>${hero ? `<a href="#/c/equip">All equipment</a>` : ""}</div>` : "";
  app.innerHTML = reviewHallControl(cat) + filter + `<div class="grid units">${tiles}</div>` + reviewNotes(cat);
  bindReviewHall(cat, () => reviewCategory(cat));
  fitQtyPills();
  Planner.category();
  if (cat.id === "equip") $("#heroFilter").onchange = (e) => { location.hash = "#/c/equip" + (e.target.value ? "?hero=" + encodeURIComponent(e.target.value) : ""); };
}
// A wall's Qty pill drops just below the level pill when the tile is too narrow for both side by side.
function fitQtyPills() {
  for (const qty of app.querySelectorAll(".tile .sub.qty")) {
    const level = qty.parentElement.querySelector(".sub:not(.qty)");
    qty.style.top = "";
    if (level && qty.getBoundingClientRect().right + 3 > level.getBoundingClientRect().left) qty.style.top = level.offsetTop + level.offsetHeight + 3 + "px";
  }
}
window.addEventListener("resize", fitQtyPills);
function galleryEntries(u) {
  if (u.levelImages) return Object.entries(u.levelImages).sort(([a], [b]) => +a - +b).map(([level, image]) => ({...image, level: +level, label: u.levelLabels?.[level] || `Level ${level}`}));
  const stem = u.n.split("/")[0].toLowerCase().replace(/[^a-z0-9]/g, "");
  const validLevels = new Set((u.tables || []).filter((t) => /^level$/i.test(t.columns[0])).flatMap((t) => t.rows.map((r) => parseInt(r[0], 10))));
  return u.images.map((image) => {
    const file = image.file.replace(/^File:/, "").replace(/\.(?:png|webp|jpe?g)$/i, "");
    const normalized = file.toLowerCase().replace(/[^a-z0-9]/g, "");
    const match = normalized.startsWith(stem) && normalized.slice(stem.length).match(/^(\d+)/);
    const level = match && validLevels.has(+match[1]) ? +match[1] : null;
    const label = level !== null ? `Level ${level}` : image.url === u.av ? "Icon" : /effect|used|in.?action/i.test(file) ? "Effect preview" : "Artwork";
    return {...image, level, label};
  });
}
function buildingImage(u, level, hall = S.th) {
  return (+level === 1 && u.townHallImages?.[hall]) || u.levelImages?.[+level * (u.imageLevelMultiplier || 1)] || u.staticImage;
}
function reviewLevelImage(u, level) {
  const image = buildingImage(u, level);
  if (image) return img(image.url, `${u.n} level ${level}`, "lv");
  const stem = u.n.split("/")[0].toLowerCase().replace(/[^a-z0-9]/g, "");
  const candidates = u.images.map((i) => {
    const name = i.file.replace(/^File:/, "").toLowerCase().replace(/[^a-z0-9]/g, "");
    const match = name.startsWith(stem) && name.slice(stem.length).match(/^(\d+)png$/);
    return match ? {url: i.url, level: +match[1]} : null;
  }).filter((i) => i && i.level <= +level).sort((a,b) => b.level - a.level);
  return candidates.length ? img(candidates[0].url, `${u.n} level ${level}`, "lv") : "";
}
function equipmentRowAtHall(u, table, row) {
  if (row[0] !== "1") return row;
  const lower = (u.lowerTownHallStats || []).find((t) => t.rows.some((r) => +r[0] === S.th));
  if (!lower) return row;
  const values = lower.rows.find((r) => +r[0] === S.th);
  const normalize = (c) => c.replace(/\*/g, "");
  return table.columns.map((c, i) => {
    const j = lower.columns.findIndex((h) => normalize(h) === normalize(c));
    return j < 0 ? row[i] : values[j];
  });
}
function reviewLevelCaption(cat, u) {
  const hall = reviewHall(cat), kind = cat.id.startsWith("bb") ? "BH" : "TH";
  if (u.removedAtTH && hall >= u.removedAtTH) return removedText(u);
  if (u.levelKind === "TH") return "Built into TH12-16";
  if (!u.hallByLevel) return "Hall cap unverified";
  const max = Math.max(0, ...Object.entries(u.hallByLevel).filter(([, h]) => h <= hall).map(([l]) => +l));
  return `max ${max} at ${kind}${hall} \u00b7 ${Math.max(...Object.keys(u.hallByLevel).map(Number))} in game`;
}
const isUpgradeTable = (table) => /^(?:(?:TH|BH) level|level|charge(?: level)?)$/i.test(table.columns[0]);
function reviewRowHall(u, table, row) {
  if (table.hallByLevel) return table.hallByLevel[row[0]];
  if (!/^\d+\*?$/.test(row[0])) return null;
  const index = table.columns.findIndex((c) => /^(?:Town|Builder) Hall Level Required$/i.test(c));
  return index >= 0 ? parseInt(row[index], 10) || u.hallByLevel?.[row[0]] : isUpgradeTable(table) ? u.hallByLevel?.[row[0]] : null;
}
function reviewUnit(cat, u) {
  setChrome(isBuildingCategory(cat) ? buildingLabel(u.n) : u.n, true, true);
  const key = `${cat.id}|${u.n}`;
  const table = u.tables.find((t) => isUpgradeTable(t) && t.rows.some((r) => /^\d+$/.test(r[0])));
  const levels = table ? table.rows.map((r) => r[0]).filter((v) => /^\d+$/.test(v)) : [];
  const hallLevels = levels.filter((v) => !u.hallByLevel || u.hallByLevel[v] <= reviewHall(cat));
  const stored = String(S.lvl[key] || "");
  const selected = levels.includes(stored) ? stored : hallLevels[hallLevels.length - 1] || levels[0] || "1";
  const index = levels.indexOf(selected);
  const D = discountsFor(cat.id);
  let html = reviewHallControl(cat) + `<div class="hero">${detailArtwork(cat, u, selected)}${u.quantityByHall ? quantityAtHall(u, reviewHall(cat)) > 0 ? `<p class="cap"><b>Qty ${quantityAtHall(u, reviewHall(cat))}</b> at ${cat.id.startsWith("bb") ? "BH" : "TH"}${reviewHall(cat)}</p>` : levelUnlockNotice(u.unlockHall, reviewHall(cat), cat.id.startsWith("bb") ? "BH" : "TH") : ""}${levels.length ? `<div class="lvpick"><button id="lvDown" ${index <= 0 ? "disabled" : ""} aria-label="Lower level">&minus;</button><div class="lvnum">${u.levelKind === "TH" ? esc(u.levelLabels[selected]) : `${cat.id === "supercharge" ? "Charge" : cat.id === "crafted" ? "Module level" : "Level"} ${esc(selected)}`}<small>${esc(reviewLevelCaption(cat, u))}</small></div><button id="lvUp" ${index >= levels.length - 1 ? "disabled" : ""} aria-label="Higher level">+</button></div>` : ""}${levelUnlockNotice(u.hallByLevel?.[selected], reviewHall(cat), cat.id.startsWith("bb") ? "BH" : "TH")}${u.mergeNotice ? `<p class="merge-notice">${esc(u.mergeNotice)}</p>` : ""}${troopLink(cat, u)}</div>${u.imageNote ? `<p class="note">${esc(u.imageNote)}</p>` : ""}`;
  const selectableRow = (t, r) => isUpgradeTable(t) && /^charge/i.test(t.columns[0]) === /^charge/i.test(table?.columns[0] || "") && levels.includes(r[0]);
  const renderTable = (t) => {
    const order = tableColumnOrder(t.columns);
    return `<h3 class="sec">${esc(tableTitle(t, cat))}</h3>${t.note ? `<p class="note">${esc(t.note)}</p>` : ""}<div class="tblwrap"><table${t.wrap ? ' class="wrap-table"' : ""}><thead><tr>${order.map((i) => columnHeader(t.columns[i])).join("")}</tr></thead><tbody>${t.rows.map((r) => `<tr ${selectableRow(t, r) ? `data-review-level="${esc(r[0])}"` : ""} class="${selectableRow(t, r) && r[0] === selected ? "sel " : ""}${reviewRowHall(u, t, r) > reviewHall(cat) ? "over" : ""}">${order.map((i) => `<td${/cost/i.test(t.columns[i]) ? ' class="cost"' : ''}>${i === 0 && t.markedLevels?.[r[0]] ? `<abbr title="${esc(t.markedLevels[r[0]])}">${esc(r[i])}*</abbr>` : discCell(r[i] ?? "", discountKind(t.columns[i]), D)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  };
  if (S.tab === "images") {
    html += `<div class="imgs-list">${galleryEntries(u).map((i) => `<figure class="${i.level === +selected ? "sel" : ""}">${img(i.url, `${u.n}: ${i.label}`)}<figcaption>${esc(i.label)}</figcaption></figure>`).join("")}</div>`;
  } else if (S.tab === "max") {
    html += u.quantityByHall ? `<p class="note">${esc(u.quantityNote || "Hero Banners unlock through Hero Hall progression and have no upgrade levels or costs.")}</p>${u.tables.map(renderTable).join("")}` : reviewTotals(cat, u, table, S.only ? hallLevels : levels, key);
  } else if (S.tab === "info") {
    html += infoCopy(cat, u) + (u.quantityByHall ? u.tables.map(renderTable).join("") : "") + `<details class="info-details"><summary>Technical details &amp; hall caps</summary>`;
    html += [...(u.quantityByHall ? [] : u.tables), ...(u.lowerTownHallStats || [])].filter((t) => !/^(?:level|charge(?: level)?)\b/i.test(t.columns[0])).map(renderTable).join("");
    if (u.specialLevelTables?.length) html += `<details class="note"><summary>Event-only levels (excluded from normal caps)</summary>${u.specialLevelTables.map(renderTable).join("")}</details>`;
    if (u.verification && u.hallByLevel) html += renderTable({heading: "Maximum usable level by Town Hall", columns: ["Town Hall", "Max level"], rows: Array.from({length: MAX_TH}, (_, i) => [String(i + 1), String(Math.max(0, ...Object.entries(u.hallByLevel).filter(([, h]) => h <= i + 1).map(([l]) => +l)))])});
    html += "</details>";
  } else {
    if (table) {
      const rawRow = table.rows.find((r) => r[0] === selected);
      const row = rawRow && equipmentRowAtHall(u, table, rawRow);
      if (row) html += `<div class="props">${table.columns.map((c, i) => `<div><span>${esc(c)}</span><span>${row[i] ? discCell(row[i], discountKind(c), D) : "\u2013"}</span></div>`).join("")}</div>`;
    }
    html += u.tables.map(renderTable).join("");
  }
  html += reviewNotes(u) + `<p class="note">${u.source ? `Source: <a href="${esc(u.source)}" target="_blank" rel="noopener">${esc(u.n)} on Fandom</a> \u00b7 fetched ${esc(cat.updated)}.` : esc(u.sourceNote || "No wiki page yet.")} ${esc(discountSummary(cat.id))}</p>`;
  app.innerHTML = html;
  Planner.detail(cat, u);
  bindReviewHall(cat, () => reviewUnit(cat, u));
  if ($("#reviewCurrent")) $("#reviewCurrent").onchange = (e) => { S.cur[key] = e.target.value; reviewUnit(cat, u); };
  const go = (d) => { S.lvl[key] = levels[index + d]; reviewUnit(cat, u); };
  if ($("#lvDown")) { $("#lvDown").onclick = () => go(-1); $("#lvUp").onclick = () => go(1); }
  app.querySelectorAll("[data-review-level]").forEach((r) => r.onclick = () => { S.lvl[key] = r.dataset.reviewLevel; reviewUnit(cat, u); });
  tabsEl.querySelectorAll("button").forEach((b) => b.classList.toggle("on", S.tab === b.dataset.tab));
}

const scrollPositions = (() => {
  try {
    const saved = JSON.parse(sessionStorage.getItem("cr.scroll") || "{}");
    return saved && typeof saved === "object" && !Array.isArray(saved) ? saved : {};
  } catch { return {}; }
})();
let activeScrollKey = "", scrollRestoring = false, scrollVersion = 0;
const pageScrollKey = (r) => (location.hash || "#/") + (r.unit ? "|" + S.tab : "");
function savePageScroll(persist = false) {
  if (activeScrollKey && !scrollRestoring) scrollPositions[activeScrollKey] = window.scrollY || 0;
  if (persist) { try { sessionStorage.setItem("cr.scroll", JSON.stringify(scrollPositions)); } catch {} }
}
function restorePageScroll(key, version) {
  const saved = scrollPositions[key];
  const top = Number.isFinite(saved) && saved >= 0 ? saved : 0;
  requestAnimationFrame(() => {
    if (version !== scrollVersion) return;
    window.scrollTo(0, top);
    requestAnimationFrame(() => {
      if (version !== scrollVersion) return;
      scrollRestoring = false;
      savePageScroll();
    });
  });
}
if (typeof history !== "undefined") history.scrollRestoration = "manual";
window.addEventListener("scroll", () => savePageScroll(), {passive: true});
window.addEventListener("pagehide", () => savePageScroll(true));
if (typeof document.addEventListener === "function") document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "hidden") savePageScroll(true);
});
let lastRoute = "";
async function render() {
  syncSettings();
  const r = route(), scrollKey = pageScrollKey(r);
  const changedPage = scrollKey !== activeScrollKey;
  if (changedPage) { savePageScroll(); activeScrollKey = scrollKey; scrollRestoring = true; scrollVersion++; }
  const version = scrollVersion;
  try {
    if (!CATS) CATS = await fetch("data/categories.json", { cache: "no-cache" }).then((r) => r.json());
    if (version !== scrollVersion) return;
    if (location.hash !== lastRoute) {
      if (r.unit) delete S.lvl[`${r.cat}|${r.unit}`];
      showSettings(false);
      lastRoute = location.hash;
    }
    const planner = location.hash.startsWith("#/village");
    inPlan = !planner && Planner.member();
    document.body.classList.toggle("vp-mode", planner);
    document.body.classList.toggle("vp-ref", inPlan);
    $("#vp-header").hidden = !planner && !inPlan;
    if (planner) return await Planner.show();
    if (inPlan) Planner.frame();
    if (!r.cat) { home(); Planner.home(); return; }
    if (r.unit && catGroups(CACHE[r.cat] || {id: r.cat})[r.unit]) { location.hash = `#/c/${r.cat}?group=${groupSlug(r.unit)}`; return; }
    if (r.cat === "townhall" && /^Town Hall\/Giga (?:Tesla|Inferno)(?: \(TH1[3-6]\))?$/.test(r.unit || "")) {
      location.hash = "#/c/townhall/" + encodeURIComponent("Town Hall/Giga Weapon"); return;
    }
    // Preserve older links after giving Builder Walls its own home tile.
    if (r.cat === "bbbuildings" && r.unit === "Walls/Builder Base") {
      const walls = CATS.groups.flatMap((g) => g.cats).find((c) => c.id === "bbwalls");
      if (walls && categoryPath(walls)) { location.hash = "#/c/bbwalls/" + encodeURIComponent(r.unit); return; }
    }
    // Hidden categories have no page of their own; open the category that shows them.
    if (!r.unit && hostCat(r.cat)) { location.replace?.("#/c/" + hostCat(r.cat)); return; }
    const cat = await loadCat(r.cat);
    if (version !== scrollVersion) return;
    if (!cat) { location.hash = "#/"; return; }
    if (!r.unit) {
      const meta = CATS.groups.flatMap((g) => g.cats).find((c) => c.id === cat.id);
      await Promise.all((meta?.leadingCategories || []).map(loadCat));
      if (version !== scrollVersion) return;
      return catView(cat);
    }
    const u = cat.units.find((x) => x.n === r.unit);
    if (!u) { location.hash = "#/c/" + cat.id; return; }
    if (["elixir", "dark"].includes(cat.id)) await loadCat("super");
    if (S.tab === "info" && !INFO) await loadInfo();
    if (version !== scrollVersion) return;
    unitView(cat, u);
  } catch (e) { app.innerHTML = `<p class="loading">Couldn't load data (${esc(e.message)}). Pull to refresh.</p>`; }
  finally { if (changedPage) restorePageScroll(scrollKey, version); if (CATS) prefetchAll(); }
}
// ---- events: the schedule lives in events.js ----
// Each event shows its banner (and discount estimate) only from start to end, so an
// ended event disappears by itself. Date-only values use the visitor's local day.
function eventTime(value, end) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(value || ""));
  if (m) return new Date(+m[1], +m[2] - 1, +m[3] + (end ? 1 : 0)).getTime() - (end ? 1 : 0);
  const t = Date.parse(value);
  return Number.isFinite(t) ? t : NaN;
}
function activeEvents(list, now = Date.now()) {
  return (Array.isArray(list) ? list : []).filter((e) => e && eventTime(e.start, false) <= now && now <= eventTime(e.end, true));
}
const ACTIVE_EVENTS = activeEvents(GAME_EVENTS);
// ---- discounts: the visitor's Gold Pass boost plus any running event they switch on ----
// data/ always holds normal values; discounts are applied only when drawing. Discounts
// multiply (Hammer Jam's 50% with a 20% Gold Pass boost = 0.5 x 0.8, so 60% off).
const GOLD_PASS_STEPS = [0, 10, 15, 20];
const GOLD_PASS_EXCLUDED = ["equip", "helpers"]; // ore and gem costs aren't boosted
const DISCOUNT_EVENTS = ACTIVE_EVENTS.filter((e) => e.costMultiplier < 1 || e.timeMultiplier < 1);
// The pass resets every season, so a saved boost only lasts for the month it was chosen in.
const seasonKey = (d = new Date()) => `${d.getFullYear()}-${d.getMonth() + 1}`;
function savedPass() {
  try { const v = JSON.parse(localStorage.getItem("cr.gp") || "null"); return v && v.season === seasonKey() && GOLD_PASS_STEPS.includes(v.pct) ? v.pct : null; } catch { return null; }
}
const loadGoldPass = () => savedPass() ?? 0;
function loadEventChoices() {
  try { const v = JSON.parse(localStorage.getItem("cr.events") || "[]"); return new Set(Array.isArray(v) ? v : []); } catch { return new Set(); }
}
S.gp = loadGoldPass();
S.events = loadEventChoices();
// An event counts by itself with a village in ClashPlan, as it does in the plan, until it's
// switched off ("-" and its name). Everyone else switches it on.
const eventOn = (e) => S.events.has(e.name) || (!!Planner.now() && !S.events.has("-" + e.name));
function eventOff(e) {
  const c = e.costMultiplier ?? 1, t = e.timeMultiplier ?? 1, pct = (m) => `${Math.round((1 - m) * 100)}% off`;
  return c === t ? pct(c) : t === 1 ? `${pct(c)} costs` : c === 1 ? `${pct(t)} times` : `${pct(c)} costs, ${pct(t)} times`;
}
function discountsFor(catId, goldPass = S.gp) {
  const list = [];
  if (goldPass && !GOLD_PASS_EXCLUDED.includes(catId)) list.push({label: `Gold Pass ${goldPass}%`, cost: 1 - goldPass / 100, time: 1 - goldPass / 100});
  for (const e of DISCOUNT_EVENTS) {
    if (eventOn(e) && (e.categories || []).includes(catId)) list.push({label: `${e.name} ${eventOff(e)}`, cost: e.costMultiplier ?? 1, time: e.timeMultiplier ?? 1});
  }
  return {list, cost: list.reduce((m, d) => m * d.cost, 1), time: list.reduce((m, d) => m * d.time, 1)};
}
// Upgrade cost and time columns; boost costs, Wall Rings and stat timings stay as they are.
const COST_COLUMN = /^(?:(?:Base )?Research |Build |Upgrade |Gear Up |Cumulative )?Cost(?:$| \(| \/)/i;
const TIME_COLUMN = /^(?:(?:Base )?Research|Build|Upgrade|Gear Up) Time$/i;
const discountKind = (column) => COST_COLUMN.test(column) && !/wall ring/i.test(column) ? "cost" : TIME_COLUMN.test(column) ? "time" : "";
function durationSeconds(value) {
  const s = String(value ?? "").trim();
  if (!/^(?:\d+\s*[dhms]\s*)+$/.test(s)) return null;
  return [...s.matchAll(/(\d+)\s*([dhms])/g)].reduce((a, m) => a + +m[1] * {d: 86400, h: 3600, m: 60, s: 1}[m[2]], 0);
}
function fmtDuration(seconds) {
  let left = Math.round(seconds);
  return [[86400, "d"], [3600, "h"], [60, "m"], [1, "s"]].map(([n, unit]) => { const q = Math.floor(left / n); left -= q * n; return q ? q + unit : ""; }).filter(Boolean).join(" ") || "0s";
}
// The discounted text for a plain number or duration, or null when nothing changes.
function discountValue(value, kind, d) {
  const m = d?.[kind];
  if (!kind || !(m < 1)) return null;
  if (kind === "cost") {
    const text = String(value ?? "").trim();
    const n = typeof value === "number" ? value : /^\d[\d,]*$/.test(text) ? Number(text.replaceAll(",", "")) : NaN;
    return n > 0 ? fmt(Math.round(n * m)) : null;
  }
  const s = durationSeconds(value);
  return s > 0 ? fmtDuration(s * m) : null;
}
function discCell(value, kind, d, shown = fmt(value)) {
  const v = discountValue(value, kind, d);
  return v === null ? esc(shown) : `<span class="disc" title="Normal: ${esc(shown)}">${esc(v)}</span>`;
}
const settingsPlace = () => inPlan ? "Settings, under Clash Ref" : "settings (TH button)";
function discountSummary(catId) {
  const d = discountsFor(catId);
  if (d.list.length) return `Green values include ${d.list.map((x) => x.label).join(" + ")}. Change this in ${settingsPlace()}.`;
  const waiting = DISCOUNT_EVENTS.find((e) => (e.categories || []).includes(catId));
  if (waiting) return `Normal values. ${waiting.name} is on: apply its ${eventOff(waiting)} ${inPlan ? "in " + settingsPlace() : "from the banner or settings"}.`;
  if (catId === "helpers") return "Helper upgrades cost Gems and are instant. Gold Pass boosts don't apply.";
  if (S.gp && GOLD_PASS_EXCLUDED.includes(catId)) return "Normal values. Gold Pass boosts don't apply to equipment.";
  return "Normal values. Set your Gold Pass boost in " + settingsPlace() + ".";
}
const gpSel = $("#gpSel"), eventToggles = $("#eventToggles"), hja = $("#hja");
function saveChoice(key, value) { try { localStorage.setItem(key, value); } catch {} }
function setGoldPass(pct) { S.gp = GOLD_PASS_STEPS.includes(pct) ? pct : 0; saveChoice("cr.gp", JSON.stringify({pct: S.gp, season: seasonKey()})); render(); }
function setEventDiscount(name, on) { S.events.delete((on ? "-" : "") + name); S.events.add((on ? "" : "-") + name); saveChoice("cr.events", JSON.stringify([...S.events])); render(); }
eventToggles.innerHTML = DISCOUNT_EVENTS.map((e, i) => `<label class="chk"><input type="checkbox" data-event="${i}"> Apply ${esc(e.name)} (${esc(eventOff(e))})</label>`).join("");
hja.innerHTML = DISCOUNT_EVENTS.map((e, i) => `<button type="button" class="hja-btn" data-event="${i}" aria-pressed="false"></button>`).join("");
gpSel.onchange = () => { if (gpSel.value !== "plan") return setGoldPass(+gpSel.value); localStorage.removeItem("cr.gp"); render(); };
eventToggles.onchange = (ev) => { const i = ev.target?.dataset?.event; if (i !== undefined) setEventDiscount(DISCOUNT_EVENTS[+i].name, ev.target.checked); };
hja.onclick = (ev) => { const b = ev.target?.closest?.("button[data-event]"); if (b) { const e = DISCOUNT_EVENTS[+b.dataset.event]; setEventDiscount(e.name, !eventOn(e)); } };
function syncDiscountControls() {
  eventToggles.querySelectorAll("input[data-event]").forEach((c) => (c.checked = eventOn(DISCOUNT_EVENTS[+c.dataset.event])));
  hja.querySelectorAll("button[data-event]").forEach((b) => {
    const e = DISCOUNT_EVENTS[+b.dataset.event], on = eventOn(e), named = DISCOUNT_EVENTS.length > 1 ? " " + e.name : "";
    b.textContent = on ? `Applied${named} ✓` : `Apply${named}`;
    b.setAttribute("aria-pressed", String(on));
    b.setAttribute("aria-label", `${on ? "Stop applying" : "Apply"} ${e.name} ${eventOff(e)}`);
    b.classList.toggle("on", on);
  });
}
// Event banner: clamp to 2 lines; chevron only when the text overflows.
const hj = $("#hj"), hjt = $("#hjt"), hjc = $("#hjc");
{
  const banners = [...(UPDATE_NOTE ? [UPDATE_NOTE] : []), ...ACTIVE_EVENTS.map((e) => e.banner).filter(Boolean)];
  hjt.textContent = banners.join(" ");
  hj.hidden = !banners.length;
}
function checkHJ() { if (hj.classList.contains("open")) return; hjc.hidden = !(hjt.scrollHeight > hjt.clientHeight + 1); }
hjc.onclick = () => { const o = hj.classList.toggle("open"); hjc.setAttribute("aria-expanded", o); hjc.setAttribute("aria-label", o ? "Collapse note" : "Show full note"); if (!o) checkHJ(); };
window.addEventListener("resize", checkHJ); checkHJ();
window.addEventListener("hashchange", render);
// overflow-x on the table wrapper prevents native sticky cells from following
// the page scroll. Mirror only the active header below the sticky app controls.
function installTableHeaders() {
  const floating = document.createElement("div");
  floating.className = "floating-table-header";
  floating.hidden = true;
  floating.setAttribute("aria-hidden", "true");
  document.body.append(floating);
  let tables = [], active = null, signature = "", pending = false;
  const update = () => {
    pending = false;
    const top = $(".top").getBoundingClientRect().bottom;
    const wrapper = tables.find((w) => {
      const rect = w.getBoundingClientRect();
      return rect.top < top && rect.bottom > top;
    });
    if (!wrapper) { floating.hidden = true; active = null; return; }
    const table = $("table", wrapper), head = $("thead", table);
    const widths = [...head.rows[0].cells].map((c) => c.getBoundingClientRect().width);
    const size = widths.join(",");
    if (active !== wrapper || size !== signature) {
      const clone = document.createElement("table");
      const columns = document.createElement("colgroup");
      widths.forEach((width) => {
        const col = document.createElement("col");
        col.style.width = `${width}px`;
        columns.append(col);
      });
      clone.style.width = `${table.getBoundingClientRect().width}px`;
      clone.append(columns, head.cloneNode(true));
      floating.replaceChildren(clone);
      active = wrapper; signature = size;
    }
    const rect = wrapper.getBoundingClientRect();
    const height = head.getBoundingClientRect().height;
    floating.style.left = `${rect.left + wrapper.clientLeft}px`;
    floating.style.width = `${wrapper.clientWidth}px`;
    floating.style.top = `${Math.min(top, rect.bottom - height)}px`;
    floating.hidden = false;
    floating.scrollLeft = wrapper.scrollLeft;
  };
  const schedule = () => {
    if (!pending) { pending = true; requestAnimationFrame(update); }
  };
  floating.addEventListener("scroll", () => {
    if (active && active.scrollLeft !== floating.scrollLeft) active.scrollLeft = floating.scrollLeft;
  }, {passive: true});
  new MutationObserver(() => {
    tables = [...app.querySelectorAll(".tblwrap")].filter((w) => $("thead", w) && w.querySelectorAll("tbody tr").length >= 5);
    active = null;
    schedule();
  }).observe(app, {childList: true, subtree: true});
  new ResizeObserver(schedule).observe($(".top"));
  app.addEventListener("toggle", schedule, true);
  window.addEventListener("scroll", schedule, {capture: true, passive: true});
  window.addEventListener("resize", schedule);
}
if (typeof MutationObserver !== "undefined") installTableHeaders();

// ---- global search bar (every page) ----
const searchKey = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, "");
const searchTokens = (s) => String(s).toLowerCase().split(/[\s\/]+/).map(searchKey).filter(Boolean);
// Shorthand and plain descriptions that initials, prefixes and typo matching can't
// derive. Keep this short: each word also matches by prefix (3+ letters), so a
// loose word here adds noise to many searches. Typo matching never uses these.
const SEARCH_ALIASES = {
  // Community shorthand
  "Earthquake Spell": ["eq", "quake"], "Earthquake Boots": ["eq"], "Fireball": ["fb"], "Town Hall/Giga Weapon": ["gt", "gi", "giga tesla", "giga inferno"],
  "Barracks": ["rax"], "Dark Barracks": ["rax", "drax"], "Builder Barracks": ["rax"], "Elixir Collector": ["pump"], "Elixir Collector/Builder Base": ["pump"],
  "Dark Elixir Drill": ["de"], "Dark Elixir Storage": ["de"], "Skeleton Spell": ["skelly", "skellies"], "Skeleton Trap": ["skelly", "skellies"],
  "Lava Hound": ["lalo"], "Balloon": ["lalo"], "Lavaloon Puppet": ["lalo"], "Electro Dragon": ["edrake"], "Laboratory": ["lab"], "Workshop": ["siege"],
  // What an item looks like, for when the name doesn't come to mind
  "Giant Gauntlet": ["glove", "fist"], "Vampstache": ["mustache", "moustache"], "Eternal Tome": ["book"], "Healing Tome": ["book"],
  "Rocket Backpack": ["jetpack"], "Revenge Deck": ["cards"], "Frost Flake": ["snowflake"], "Flame Blower": ["flamethrower"], "L.A.S.S.I": ["dog"],
};
const searchName = (n) => n.replace(/\/Builder Base$/, "").replace(/^Town Hall\//, "");
function searchParts(text) {
  const parts = [], words = [];
  String(text).toLowerCase().split(/[\s\/]+/).forEach((w) => {
    const p = w.split("-").map(searchKey).filter(Boolean);
    parts.push(...p); words.push(...p);
    if (p.length > 1) words.push(p.join(""));
  });
  return {parts, words};
}
function searchEntry(e) {
  const {parts, words} = searchParts(e.name);
  const initials = new Set([parts.map((p) => p[0]).join("")]);
  if (parts.length > 2 && parts[parts.length - 1] === "spell") initials.add(parts.slice(0, -1).map((p) => p[0]).join(""));
  return {...e, parts, words, compact: parts.join(""), initials: [...initials].filter((i) => i.length >= 2),
    aliases: (SEARCH_ALIASES[e.key] || []).map(searchKey), keywords: searchTokens((SEARCH_ALIASES[e.key] || []).join(" ")), extra: searchParts(e.extra || "").words};
}
function editDistance(a, b) {
  let prev = Array.from({length: b.length + 1}, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}
function tokenScore(t, e) {
  if (e.words.some((w) => w.startsWith(t))) return 3;
  if (e.keywords.some((w) => w === t || (t.length >= 3 && w.startsWith(t)))) return 2.5;
  // Plurals: "hogs", "loons", "witches".
  const stems = t.length > 3 && t.endsWith("s") ? [t.slice(0, -1), ...(t.length > 4 && t.endsWith("es") ? [t.slice(0, -2)] : [])] : [];
  if (stems.some((st) => e.words.some((w) => w.startsWith(st)))) return 2.5;
  if (t.length >= 3 && e.words.some((w) => w.includes(t) || stems.some((st) => w.includes(st)))) return 2;
  if (t.length >= 4) {
    const limit = t.length >= 7 ? 2 : 1;
    if (e.words.some((w) => w.length >= 3 && Math.min(editDistance(t, w), editDistance(t, w.slice(0, t.length))) <= limit)) return 0.4;
  }
  return e.extra.some((w) => w.startsWith(t)) ? 0.2 : 0;
}
// Higher is better; 0 means no match. Exact names and initials beat name prefixes,
// which beat aliases, then word matches, then typo matches. Ties keep category order.
function searchScore(e, tokens) {
  const joined = tokens.join("");
  if (!joined) return 0;
  if (joined === e.compact) return 100;
  if (e.initials.includes(joined)) return 90;
  if (tokens.length === 1 && joined.length >= 4 && e.parts.slice(1).some((w, i) => joined[0] === e.parts[i][0] && w.startsWith(joined.slice(1)))) return 85;
  if (e.compact.startsWith(joined)) return 80;
  if (e.aliases.includes(joined)) return 78;
  let sum = 0, named = false;
  for (const t of tokens) { const s = tokenScore(t, e); if (!s) { sum = -1; break; } sum += s; if (s >= 0.4) named = true; }
  // Small coverage bonus so "Cannon" outranks "Cannon Cart" for "cannon".
  const covered = e.parts.filter((p) => tokens.some((t) => p.startsWith(t))).length / e.parts.length;
  if (sum > 0 && named) return 40 + (sum / tokens.length) * 10 + covered * 5;
  if (tokens.length === 1 && joined.length >= 2 && e.initials.some((i) => i.startsWith(joined))) return 35;
  return 0;
}
function searchImage(cat, u) {
  if (!isBuildingCategory(cat) || cat.format !== "wiki-review-v1") return u.av;
  const hall = reviewHall(cat), caps = u.hallByLevel || {1: 1};
  const level = Math.max(0, ...Object.entries(caps).filter(([, h]) => h <= hall).map(([l]) => +l)) || Math.min(...Object.keys(caps).map(Number));
  return buildingImage(u, level, hall)?.url || u.av;
}
function searchIndex(cats) {
  const out = [];
  cats.forEach((c, ci) => {
    if (!c.hiddenFromHome) out.push(searchEntry({name: c.label, key: c.label, sub: "Category", img: c.img, href: `#/c/${c.id}`, cat: c.id, order: ci * 1000, extra: ""}));
    (CACHE[c.id]?.units || []).forEach((u, ui) => out.push(searchEntry({
      name: searchName(u.n), key: u.n, sub: c.label + (u.hero ? " · " + u.hero : ""), img: searchImage(CACHE[c.id], u), cat: c.id, order: ci * 1000 + ui + 1,
      href: unitHref(c.id, u),
      extra: `${c.label} ${u.hero || ""}`,
    })));
  });
  return out;
}
function searchResults(entries, text, current = "") {
  const tokens = searchTokens(text);
  const scored = entries.map((e) => ({e, s: searchScore(e, tokens)})).filter((r) => r.s > 0);
  // Typo and partial-initial guesses only show when nothing matches properly.
  const strong = scored.some((r) => r.s >= 60);
  return scored.filter((r) => !strong || r.s >= 50)
    .sort((a, b) => b.s - a.s || (b.e.cat === current) - (a.e.cat === current) || a.e.order - b.e.order).slice(0, 30).map((r) => r.e);
}
function installSearch() {
  if (typeof document.addEventListener !== "function") return;
  const box = $("#gsearch"), input = $("#gq"), list = $("#gresults");
  box.hidden = false;
  let loading = null, indexed = null, indexedHall = "", results = [], active = -1, version = 0;
  const load = () => loading ||= (async () => {
    if (!CATS) CATS = await fetch("data/categories.json", {cache: "no-cache"}).then((r) => r.json());
    const cats = CATS.groups.flatMap((g) => g.cats).filter(categoryPath);
    await Promise.all(cats.map((c) => loadCat(c.id).catch(() => null)));
    return cats;
  })();
  const close = () => { list.hidden = true; list.innerHTML = ""; results = []; active = -1; input.setAttribute("aria-expanded", "false"); input.removeAttribute("aria-activedescendant"); };
  const mark = () => {
    list.querySelectorAll("li[role=option]").forEach((li, i) => li.setAttribute("aria-selected", String(i === active)));
    if (active >= 0) { input.setAttribute("aria-activedescendant", "gs-" + active); $("#gs-" + active)?.scrollIntoView({block: "nearest"}); }
    else input.removeAttribute("aria-activedescendant");
  };
  const open = (html) => { list.innerHTML = html; list.hidden = false; input.setAttribute("aria-expanded", "true"); };
  async function show() {
    const text = input.value, v = ++version;
    if (!searchTokens(text).length) return close();
    if (!indexed) open(`<li class="gs-msg">Loading&#8230;</li>`);
    let cats;
    try { cats = await load(); } catch { loading = null; if (v === version) open(`<li class="gs-msg">Couldn't load search. Try again.</li>`); return; }
    if (v !== version) return;
    const hallKey = S.th + "|" + localStorage.getItem("cr.bh");
    if (!indexed || indexedHall !== hallKey) { indexed = searchIndex(cats); indexedHall = hallKey; }
    results = searchResults(indexed, text, route().cat || "");
    active = results.length ? 0 : -1;
    open(results.length ? results.map((e, i) => `<li role="option" id="gs-${i}" aria-selected="false"><a href="${esc(e.href)}" tabindex="-1" data-i="${i}">${e.img ? img(e.img, "", "gs-i") : `<span class="gs-i"></span>`}<span class="gs-t"><b>${esc(e.name)}</b><small>${esc(e.sub)}</small></span></a></li>`).join("")
      : `<li class="gs-msg">No matches. Try a name or shorthand like aq, rc, xbow or edrag.</li>`);
    mark();
  }
  const go = (i) => { const e = results[i]; if (!e) return; input.value = ""; close(); input.blur(); if (location.hash !== e.href) location.hash = e.href; };
  input.addEventListener("input", show);
  input.addEventListener("focus", () => { load().catch(() => { loading = null; }); if (input.value) show(); });
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "ArrowDown" || ev.key === "ArrowUp") {
      if (!results.length) return;
      ev.preventDefault(); active = (active + (ev.key === "ArrowDown" ? 1 : -1) + results.length) % results.length; mark();
    } else if (ev.key === "Enter") { ev.preventDefault(); go(Math.max(active, 0)); }
    else if (ev.key === "Escape") { if (input.value || !list.hidden) { ev.preventDefault(); input.value = ""; close(); } else input.blur(); }
  });
  list.addEventListener("click", (ev) => { const a = ev.target.closest("a[data-i]"); if (a) { ev.preventDefault(); go(+a.dataset.i); } });
  document.addEventListener("pointerdown", (ev) => { if (!box.contains(ev.target)) close(); });
  document.addEventListener("keydown", (ev) => {
    const t = ev.target, typing = t && (t.isContentEditable || /^(?:INPUT|SELECT|TEXTAREA)$/.test(t.tagName));
    if (ev.key === "/" && !typing && !ev.ctrlKey && !ev.metaKey && !ev.altKey) { ev.preventDefault(); input.focus(); }
  });
  window.addEventListener("hashchange", close);
}
installSearch();
if (useServiceWorker) {
  window.addEventListener("load", () => navigator.serviceWorker.register("sw.js").catch(() => {}));
}
// The preview's default entry opens the planner. Keep #/ and deep reference links intact.
if (!location.hash && !location.search && VillageCloud.preview) history.replaceState(null, "", "#/village");
welcomeTownHall();
render();
