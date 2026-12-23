"use strict";
const VillageCloud = (() => {
  // Explicit origin binding. Never accept an API host from a link or backup.
  // The Worker serves the planner and its API at one address. The old address still works.
  const home = "https://clashref-planner-preview.clashref.workers.dev", oldHome = "https://chasemsutton.github.io";
  const preview = [home, oldHome].includes(location.origin), kept = (key) => localStorage.getItem(key);
  // Nothing is kept at the old address, so go on to the new one.
  if (location.origin === oldHome && (kept("cr.moved") || !kept("cr.cloud") && [null, "#DEMO"].includes(kept("cr.current"))))
    location.replace(home + "/" + location.hash);
  const endpoint = preview ? home : location.origin === "http://localhost:8792" ? "http://127.0.0.1:8793" : "";
  const M = VillageModel, S = VillageSync, H = VillageHistory, J = VillageJourney, A = VillageArchive, demoTag = "#DEMO";
  // Stay signed in on this device until you sign out or a month passes without a visit.
  const remembered = "cr.cloud", unwanted = "cr.cloudSkip";
  const recall = (key, fallback) => { try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; } };
  const remember = (key, value) => { try { value == null ? localStorage.removeItem(key) : localStorage.setItem(key, JSON.stringify(value)); } catch {} };
  const syncPage = "#/village/settings/sync";
  let auth = endpoint ? recall(remembered, null) : null,
    account = null,
    issued = "",
    signing = null,
    shown = {};
  function sign(next) {
    auth = next;
    account = null;
    trouble = "";
    conflicts.clear();
    remember(remembered, next);
  }
  // ---- time zone ----
  // Decides when a day ends. It follows this device unless one was chosen. An account has one for
  // all its devices, and `unsent` marks a choice made here that the account hasn't heard of.
  const zoned = "cr.zone", detected = () => Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  function chosen() {
    const { zone = "" } = recall(zoned, {});
    try { return zone && Intl.DateTimeFormat(undefined, { timeZone: zone }) && zone; } catch { return ""; }
  }
  const zone = () => chosen() || detected();
  const placeOf = (zone) => zone.split("/").slice(1).join(" / ").replaceAll("_", " ") || zone;
  function setZone(next) {
    remember(zoned, { zone: next, unsent: true });
    return sync();
  }
  async function visitAccount() {
    const before = recall(zoned, {}), { zone: mine, unsent } = before;
    account = await call("/account", { zone: unsent && mine || detected(), ...(unsent && { auto: !mine }) });
    checked = Date.now();
    if (!account.zone || JSON.stringify(recall(zoned, {})) !== JSON.stringify(before)) return;
    remember(zoned, account.auto ? null : { zone: account.zone });
    if (unsent && mine && mine !== account.zone) host.toast("The cloud doesn’t know that time zone. Choose another city nearby.");
  }
  const btn = (act, text, cls = "", i = "") => `<button type="button" data-v="cloud-${act}" data-i="${i}" class="${cls}">${text}</button>`;
  const box = (title, body) => `<section class="vp-panel vp-box"><h2>${title}</h2>${body}</section>`;

  // ---- cloud saves ----
  // Every village saves by itself unless it is kept on this device. `cloud` on a stored
  // village remembers the cloud revision, what it held, its months as [revision, exports]
  // and which local version matches it. `months` describes this device's copy of each month:
  // how many exports it has, the cloud revision it includes and whether some are `unsent`.
  const conflicts = new Set();
  let host, trouble = "", timer = 0, busy = null, again = "", checked = 0, crowded = false;
  const stays = (v) => v.localOnly || (v.cloud && v.cloud.owner !== auth?.owner);
  const unsaved = (v) => !v.cloud || v.cloud.version !== v.version;
  function label(v) {
    if (!endpoint || !v || v.tag === demoTag || stays(v) && auth || !auth && !v.cloud) return "Saved on this device";
    if (!auth) return "Cloud saves paused";
    if (conflicts.has(v.tag)) return "Waiting for your choice";
    if (!unsaved(v)) return "Saved to cloud";
    return trouble ? "Saved here, not uploaded yet" : crowded && !v.cloud ? "Only on this device, the cloud is full" : "Saving to cloud…";
  }
  const state = (v) => `<span data-cloud-state="${esc(v.tag)}">${label(v)}</span>`;
  function paint() {
    for (const el of document.querySelectorAll("[data-cloud-state]")) {
      const v = host.villages().find((x) => x.tag === el.dataset.cloudState), text = v && label(v);
      if (text && el.textContent !== text) el.textContent = text;
    }
  }

  // ---- history, one month at a time ----
  const inCloud = (v, m) => v.cloud?.months?.[m] || [0, 0], here = (v, m) => v.months?.[m] || { count: 0, seen: 0 };
  // Newest first. Some may only be in the cloud, or have newer exports there.
  const months = (v) => [...new Set([v.months, v.cloud?.months].flatMap((list) => Object.keys(list || {}).map(Number)))].sort((a, b) => b - a);
  const behind = (v, m) => inCloud(v, m)[0] > (here(v, m).seen || 0);
  // The cloud keeps one export of each past day, so its count can also be lower.
  const count = (v, m) => !behind(v, m) ? here(v, m).count : here(v, m).unsent ? Math.max(here(v, m).count, inCloud(v, m)[1]) : inCloud(v, m)[1];
  async function download(tag, list) {
    const found = new Map();
    for (let i = 0; i < list.length; i += 12)
      for (const m of (await call("/months", { format: 2, tag, months: list.slice(i, i + 12) })).months)
        found.set(m.month, { ...A.check(m.month, { log: await A.open(m.log), exports: m.exports && await A.open(m.exports) }, tag), seen: m.rev });
    return found;
  }
  // Open months of a village, first downloading and keeping what only the cloud has. A month
  // that couldn't be brought up to date is marked `partial`.
  async function open(v, list) {
    const files = await host.files(v.tag, list), late = list.filter((m) => behind(v, m));
    if (!late.length) return files;
    const found = auth && !stays(v) ? await download(v.tag, late).catch(() => new Map()) : new Map();
    for (const m of late) {
      const mine = files.get(m), theirs = found.get(m);
      if (!theirs) files.set(m, { log: [], exports: null, ...mine, partial: true });
      else if (here(v, m).unsent && mine) found.set(m, { ...theirs, log: mine.log,
        exports: mine.exports && theirs.exports ? H.merge(theirs.exports, mine.exports) : mine.exports || theirs.exports });
    }
    for (const [m, file] of found) files.set(m, file);
    await host.keep(v, found);
    return files;
  }
  // Before a cloud copy goes away, this device needs all of it.
  async function gather(v) {
    const late = months(v).filter((m) => behind(v, m));
    for (let i = 0; i < late.length; i += 12)
      if ([...(await open(v, late.slice(i, i + 12))).values()].some((file) => file.partial))
        throw Error(`Couldn’t download all of ${M.villageName(v)}’s history, so nothing was removed. Try again in a minute.`);
  }
  // Leaving the cloud. If this village goes back, everything counts as new to it.
  const unlink = (v) => ({ cloud: undefined, months: Object.fromEntries(Object.entries(v.months || {}).map(([m, { count }]) => [m, { count, seen: 0, unsent: true }])) });

  async function pull(v, tag, now, keep) {
    const remote = await call("/pull", { format: 2, tag }), index = Object.fromEntries(remote.months.map(([m, ...about]) => [m, about]));
    if (M.check(remote.latest).tag !== tag) throw Error("Damaged cloud village.");
    remote.journey = J.check(remote.journey);
    let files = new Map();
    for (const [m, log] of remote.logs) files.set(m, { log: A.check(m, { log: await A.open(log) }, tag).log });
    let store = { list: () => Object.keys(index).map(Number), open: (list) => download(tag, list.filter((m) => index[m])) };
    // The cloud files uploads from the API once a day. Show them now. It will come to the same result.
    const waiting = (remote.pending || "").split("\n").filter(Boolean).map((line) => JSON.parse(line));
    if (waiting.length) {
      const early = await A.settle({ ...S.edits(remote), latest: remote.latest, journey: remote.journey }, waiting, store, host.catalog());
      for (const [m, { log, exports }] of early.months) files.set(m, { log, exports, seen: index[m]?.[0] || 0 });
      remote.journey = { ...early.journey, log: [] };
      store = early.store;
    }
    const result = v ? S.reconcile(v, remote, keep)
      : { next: { tag, latest: remote.latest, ...S.edits(remote), seats: remote.seats || [], journey: remote.journey }, clean: true };
    // Exports the cloud doesn't have, or no longer has if it was emptied from another device.
    const fresh = v && remote.rev < (v.cloud?.rev || 0);
    const unsent = v ? months(v).filter((m) => here(v, m).count && (here(v, m).unsent || fresh || !index[m])) : [];
    if (result && unsent.length) {
      if (!fresh && !waiting.length && !Object.entries(index).some(([m, [rev]]) => rev > (here(v, m).seen || 0))) files = new Map(); // Nothing new there.
      else {
        const { next } = result, base = { latest: remote.latest, plan: next.plan, journey: { ...next.journey, running: remote.journey.running } };
        const all = await A.add(base, await host.files(tag, unsent), store, host.catalog(), { running: J.check(v.journey).running });
        Object.assign(next, { latest: all.latest, journey: all.journey });
        for (const m of unsent) files.set(m, { ...files.get(m), unsent: false, ...(fresh && { seen: 0 }) });
        for (const [m, file] of all.months) files.set(m, { ...file, seen: index[m]?.[0] || 0, unsent: true });
      }
    }
    // An edit may have started while this loaded.
    if (!now && !host.idle()) throw Object.assign(Error("Busy."), { stale: true });
    if (!result) {
      conflicts.add(tag);
      return host.refresh();
    }
    conflicts.delete(tag);
    await host.receive(result.next, { owner: auth.owner, rev: remote.rev, base: S.edits(remote), months: index }, result.clean && !unsent.length, files);
    if (!now) await host.refresh();
  }
  // Uploads the edits, with the months that have something new. A long history takes several rounds.
  async function push(v, there) {
    const base = S.edits(v), { chapters, starts, running } = J.check(v.journey);
    let index = there ? v.cloud?.months || {} : {}, waiting = months(v).filter((m) => v.months?.[m] && (here(v, m).unsent || !there));
    do {
      const sending = [], files = await open(v, waiting.slice(0, 12));
      let size = 0;
      for (const month of waiting.slice(0, 12)) {
        const file = files.get(month) || { log: [], exports: null };
        if (file.partial) throw Error("Can't reach the cloud.");
        const packed = { month, count: file.exports ? H.times(file.exports).length : 0, log: await A.seal(file.log), exports: file.exports ? await A.seal(file.exports) : "" };
        if (sending.length && size + packed.log.length + packed.exports.length > 700000) break;
        size += packed.log.length + packed.exports.length;
        sending.push(packed);
      }
      waiting = waiting.slice(sending.length);
      const { rev } = await call("/sync", {
        format: 2, tag: v.tag, rev: there?.rev || 0, ...base, ...(sending.length && { latest: v.latest, months: sending }),
        seats: v.seats || [],
        journey: { chapters, starts, running },
        // The Gold Pass chosen on the site prices plans without their own unlock dates.
        pass: loadGoldPass(),
      });
      if (there) there.rev = rev;
      else account.villages.push(there = { tag: v.tag, rev });
      there.name = base.name;
      index = { ...index, ...Object.fromEntries(sending.map((m) => [m.month, [rev, m.count]])) };
      await host.mark(v.tag, (stored) => ({
        localOnly: false,
        cloud: { owner: auth.owner, rev, base, months: index, version: waiting.length ? "" : v.version },
        // An import may have added to a month while it uploaded.
        ...(stored.version === v.version && { months: { ...stored.months, ...Object.fromEntries(sending.map((m) => [m.month, { count: m.count, seen: rev }])) } }),
      }));
    } while (waiting.length);
  }
  // One pass over every village. `now` means the person asked, so nothing is being edited.
  async function pass(full, now) {
    if (full || !account) await visitAccount();
    let later = false;
    const skip = new Set(recall(unwanted, [])), list = await host.stored(now);
    for (const v of list) {
      if (v.tag === demoTag || stays(v)) continue;
      const there = account.villages.find((x) => x.tag === v.tag);
      if (!there && v.cloud) {
        // Taken out of the cloud from another device. Don't put it back.
        await host.mark(v.tag, (stored) => ({ localOnly: true, ...unlink(stored) }));
        host.toast(M.villageName(v) + " is now only on this device");
      } else if (there && (there.rev !== v.cloud?.rev || (there.name || "") !== (v.cloud.base?.name || ""))) {
        if (conflicts.has(v.tag)) continue;
        if (now || host.idle()) await pull(v, v.tag, now);
        if (!conflicts.has(v.tag)) later = true;
      } else if (unsaved(v)) {
        crowded = !there && account.villages.length >= 5;
        if (!crowded) await push(v, there);
      }
    }
    for (const { tag } of account.villages) {
      if (list.some((v) => v.tag === tag) || skip.has(tag)) continue;
      if (now || host.idle()) await pull(null, tag, now);
      else later = true;
    }
    return later;
  }
  // Runs one pass at a time across tabs. Edits made meanwhile start another.
  function sync({ full = true, now = false } = {}) {
    if (!auth || !host) return Promise.resolve();
    clearTimeout(timer);
    timer = 0;
    if (busy) {
      again = full || again === "full" ? "full" : "edits";
      return now ? busy.then(() => sync({ full, now })) : busy;
    }
    const before = JSON.stringify([account, trouble]);
    const locked = navigator.locks ? (f) => navigator.locks.request("clashref-cloud", f) : (f) => f();
    busy = locked(async () => {
      let wait = 0;
      paint();
      try {
        for (let round = 0; round < 3; round++) {
          try {
            // A pull can leave something to upload, so look again.
            if (!(await pass(full || round > 0, now))) break;
            if (!now && !host.idle()) { wait = 5; break; }
          } catch (e) {
            // Something changed here or in the cloud meanwhile. Start over.
            if (e.status !== 409 && !e.stale) throw e;
          }
          if (round === 2) wait = 5;
        }
        trouble = "";
      } catch (e) {
        if (!auth) return;
        trouble = e instanceof TypeError ? "Can't reach the cloud." : e.message;
        wait = 60;
      }
      if (wait) schedule(wait * 1000, true);
    }).finally(() => {
      busy = null;
      paint();
      if (!now && location.hash === syncPage && JSON.stringify([account, trouble]) !== before) host.refresh();
      if (again) {
        const full = again === "full";
        again = "";
        schedule(500, full);
      }
    });
    return busy;
  }
  function schedule(delay, full = false) {
    if (!auth) return;
    clearTimeout(timer);
    timer = setTimeout(() => sync({ full }), delay);
    paint();
  }
  // Called after every local save. Waits for a pause between edits.
  const changed = () => busy ? (again ||= "edits", paint()) : schedule(2000);
  // Look for changes from other devices, unless that was just done.
  const visit = (age = 3000) => { if (Date.now() - checked > age) sync(); };
  function start(planner) {
    host = planner;
    if (!endpoint) return;
    sync();
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") { if (timer) sync({ full: false }); }
      else visit(60000);
    });
    addEventListener("online", () => sync());
    // Signing in or out in one tab counts for all of them.
    addEventListener("storage", (e) => {
      if (e.key !== remembered) return;
      sign(recall(remembered, null));
      remember(remembered, auth);
      auth ? sync() : host.refresh();
    });
  }

  // Shown above a page when something needs a decision.
  const line = (text, buttons) => `<section class="vp-cloud-strip"><p>${text}</p><div class="vp-buttons">${buttons}</div></section>`;
  const strip = (v, tab) => moving() + choice(v, tab);
  function moving() {
    if (location.origin !== oldHome) return "";
    return line(`<b>ClashPlan has a new address.</b> ${auth ? "Get a code here, open the new address, choose <b>Use a code</b> there and make a passkey. Your villages and plans come along."
      : "Download a backup of each village under Import here, then import it there."}`,
      (auth ? btn("code", "Get a code", "vp-primary") : "") + `<a href="${home}/#/village" target="_blank" rel="noopener">Open new address ↗</a>` + btn("moved", "I’m done here"));
  }
  function choice(v, tab) {
    if (!endpoint || !v || v.tag === demoTag || tab === "import" || tab === "settings") return "";
    const i = host.villages().indexOf(v);
    if (auth && conflicts.has(v.tag) && !stays(v)) return line("<b>This plan changed on two devices.</b> Which one do you want to keep? Exports from both are kept.",
      btn("keep-device", "This device’s", "", i) + btn("keep-cloud", "The other one", "", i));
    if (auth || v.localOnly || tab !== "overview") return "";
    const open = (text) => `<a class="vp-primary" href="${syncPage}">${text}</a>`;
    return v.cloud ? line("<b>Cloud saves are paused.</b> Sign in to keep this village up to date everywhere.", open("Sign in") + btn("local", "Keep on this device", "", i))
      : line("<b>Only saved in this browser.</b> Turn on cloud saves to back it up and use it on your other devices.", open("Turn on") + btn("local", "Keep on this device", "", i));
  }
  const named = (v, about) => `<span>${esc(M.villageName(v))}<small>${v.name ? esc(v.tag) + " · " : ""}${about}</small></span>`;
  function saves() {
    const list = host.villages().map((v, i) => ({ v, i })).filter(({ v }) => v.tag !== demoTag), tags = new Set(list.map(({ v }) => v.tag));
    const away = account.villages.map((v, i) => ({ ...v, i })).filter((v) => !tags.has(v.tag));
    const rows = list.map(({ v, i }) => {
      const other = v.cloud && v.cloud.owner !== auth.owner && !v.localOnly;
      return `<li><label><input type="checkbox" role="switch" data-cloud-keep="${i}" ${stays(v) ? "" : "checked"}>${named(v, other ? "Saved to another account" : state(v))}</label>
        ${conflicts.has(v.tag) && !stays(v) ? `<div class="vp-buttons">${btn("keep-device", "Keep this device’s plan", "", i)}${btn("keep-cloud", "Keep the other plan", "", i)}</div>` : ""}</li>`;
    });
    return box("Cloud saves", `<p>On for every village. Changes save by themselves and show up on your other devices. Turn one off to keep it on this device only.</p>
      ${trouble ? `<p class="vp-hook-problem">${esc(trouble)} Your changes are safe on this device and will upload when it works again.</p>` : ""}
      <ul class="vp-cloud-list vp-cloud-villages">${rows.join("")}${away.map((v) => `<li>${named(v, "In the cloud, not on this device")}${btn("load", "Load", "", v.i)}</li>`).join("")}</ul>
      ${list.length ? "" : '<a href="#/village/import">Import a village →</a>'}
      <p class="vp-muted">${account.villages.length} of 5 villages · Your whole history is kept · You stay signed in on this device</p>
      <div class="vp-buttons">${btn("refresh", "Sync now")}${btn("logout", "Sign out")}</div>`);
  }
  async function toggle(i, on) {
    const v = host.villages()[i];
    if (on) {
      await host.mark(v.tag, (stored) => ({ localOnly: false, ...unlink(stored) }));
      return sync({ now: true });
    }
    const there = v.cloud?.owner === auth.owner && account.villages.some((x) => x.tag === v.tag);
    if (there && !confirm(`Keep ${M.villageName(v)} on this device only? Its cloud copy and notifications will be removed. Other devices keep their own copy.`)) return;
    if (there) {
      // Its newest exports and older months may only be in the cloud.
      await sync({ now: true });
      if (trouble) throw Error(trouble);
      await gather(host.villages().find((x) => x.tag === v.tag));
    }
    let before;
    await host.mark(v.tag, (stored) => { before = { cloud: stored.cloud, months: stored.months }; return { localOnly: true, ...unlink(stored) }; });
    conflicts.delete(v.tag);
    try {
      if (busy) await busy;
      if (there) await call("/villages/delete", { tag: v.tag });
    } catch (e) {
      await host.mark(v.tag, () => ({ localOnly: false, ...before }));
      throw e;
    }
    account = await call("/account");
  }
  // Removing a village from this browser shouldn't bring it straight back.
  const forget = (tag) => auth && remember(unwanted, [...new Set([...recall(unwanted, []), tag])]);

  // ---- signing in ----
  // `body` says how: { register } makes an account, { code } adds a passkey to the account the
  // code belongs to, and neither signs in with a passkey made before.
  async function enter(body) {
    if (!window.PublicKeyCredential?.parseRequestOptionsFromJSON)
      throw Error("Use a current browser with passkey support.");
    const { options, id } = await call("/auth/start", body), create = !!(body.register || body.code);
    const publicKey = create
      ? PublicKeyCredential.parseCreationOptionsFromJSON(options)
      : PublicKeyCredential.parseRequestOptionsFromJSON(options);
    const credential = await navigator.credentials[create ? "create" : "get"]({ publicKey }).catch((e) => {
      throw e.name === "InvalidStateError" ? Error("This device already has a passkey for your account.")
        : e.name === "NotAllowedError" ? Error("The passkey prompt was closed or took too long. Try again.") : e;
    });
    const empty = !host.villages().length;
    sign(await call("/auth/finish", { id, credential: credential.toJSON(), name: device() }));
    await sync({ now: true });
    location.hash = empty && host.villages().length ? "#/village" : syncPage;
  }
  // What to call a passkey made here.
  function device() {
    const ua = navigator.userAgent;
    if (/Mac/.test(ua) && navigator.maxTouchPoints > 1) return /iPhone/.test(ua) ? "iPhone" : "iPad";
    return [["iPhone", /iPhone/], ["iPad", /iPad/], ["Android", /Android/], ["Chromebook", /CrOS/], ["Windows", /Windows/], ["Mac", /Mac/], ["Linux", /Linux/]]
      .find(([, about]) => about.test(ua))?.[0] || "Passkey";
  }
  function useCode({ dialog, toast }) {
    const form = $("form", dialog("Use a code", `<form class="vp-event-form vp-hook-form">
        <label>Code<input name="code" required autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="60" placeholder="XXXXX-XXXXX"></label>
        <p class="vp-muted">On a device that’s signed in, open Settings, then Sync, and choose <b>Get a code for another device</b>. A recovery code works too. You’ll make a passkey here next.</p>
        <p role="alert" class="vp-warning" hidden></p>
        <div class="vp-buttons"><button class="vp-primary">Continue</button></div></form>`));
    const box = form.closest("dialog"), warning = $(".vp-warning", form), button = $("button", form);
    form.onsubmit = async (e) => {
      e.preventDefault();
      button.disabled = true;
      warning.hidden = true;
      try {
        await enter({ code: form.elements.code.value });
        box.close();
        await render();
        toast("Signed in. Next time, use the passkey you just made.");
      } catch (e) {
        warning.textContent = e.message;
        warning.hidden = false;
      } finally {
        button.disabled = false;
      }
    };
  }
  const madeOn = (t) => new Date(t * 1000).toLocaleDateString(undefined, { dateStyle: "medium" });
  const reveal = (kind, about) => shown.kind !== kind ? "" : `<p>${about}</p><code id="vp-code">${esc(shown.code)}</code>`;
  const copy = (kind) => shown.kind === kind ? btn("copy", "Copy code", "vp-primary") : "";
  const passkeys = () => box("Passkeys", `<p>Any of these signs in to this account.</p>
      <ul class="vp-cloud-list">${account.passkeys.map((p, i) => `<li><span>${esc(p.name)}<small>${p.current ? "You signed in with this one · " : ""}Added ${madeOn(p.created)}${p.site === location.hostname ? "" : ` · Only works at ${esc(p.site)}`}</small></span>${p.current ? "" : btn("passkey-remove", "Remove", "", i)}</li>`).join("")}</ul>
      ${reveal("device", "On the other device, choose <b>Use a code</b> and enter this within 10 minutes. Whoever enters it can use your account.")}
      <div class="vp-buttons">${copy("device")}${btn("code", shown.kind === "device" ? "Get a new code" : "Get a code for another device")}${btn("passkey-add", "Add one here")}</div>`) +
    box("Recovery code", `${reveal("recovery", "Save this somewhere other than this device. It appears only once.") || (account.recovery
        ? `<p class="vp-muted">Made ${madeOn(account.recovery)}. It works once, under <b>Use a code</b> on the sign-in page.</p>`
        : "<p>If you lose every passkey, a recovery code is the only way back into this account.</p>")}
      <div class="vp-buttons">${copy("recovery")}${shown.kind === "recovery" ? "" : btn("recovery", account.recovery ? "Replace recovery code" : "Create recovery code", account.recovery ? "" : "vp-primary")}</div>`);

  // ---- notifications ----
  const choices = {
    finished: ["Upgrade finished", "Which builder is free, and your next planned upgrade with its cost"],
    soon: ["Finishing soon", "Time to collect what the next upgrade costs", "lead",
      [[900, "15 minutes before"], [3600, "1 hour before"], [10800, "3 hours before"], [21600, "6 hours before"], [86400, "1 day before"]]],
    ready: ["Helper or Clock Tower ready", "When its cooldown ends"],
    event: ["War or event starts", "The events you added to My plan"],
    export: ["Time to import again", "When your last export gets old", "days",
      [[1, "After 1 day"], [2, "After 2 days"], [3, "After 3 days"], [5, "After 5 days"], [7, "After a week"], [14, "After 2 weeks"]]],
  };
  const clock = (minute) => new Date(2000, 0, 1, 0, minute).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const moment = (t) => new Date(t * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
  function hookRow(h, i) {
    const { events, tag, quiet } = h.settings;
    const about = [h.kind === "discord" ? "Discord" : "Webhook", ...(tag ? [M.villageName(account.villages.find((v) => v.tag === tag) || { tag })] : []), ...(quiet ? [`Quiet ${clock(quiet.from)} to ${clock(quiet.to)}`] : [])];
    const state = h.paused ? `Paused after failing. ${h.error}. Send a test to turn it back on.`
      : h.error ? `Last try failed. ${h.error}.` : h.sent ? "Last sent " + moment(h.sent) : "Nothing sent yet";
    return `<li><div class="vp-hook-top"><div><strong>${esc(h.name)}</strong><small>${esc(about.join(" · "))}</small></div>
        <div class="vp-buttons">${btn("hook-test", "Send test", "", i)}${btn("hook-edit", "Edit", "", i)}</div></div>
      <small>${esc(events.map((e) => choices[e][0]).join(", "))}</small>
      <small class="${h.error ? "vp-hook-problem" : ""}">${esc(state)}</small>
      ${signing?.id === h.id ? `<p>Copy your signing key now. It appears only once.</p><code id="vp-signing">${esc(signing.secret)}</code>` : ""}</li>`;
  }
  const sample = {
    type: "upgrade.finished",
    timestamp: "2026-12-22T18:00:00.000Z",
    text: "Cannon level 15 should be done. Builder 3 is free. Next: Air Defense level 12 for 5,000,000 Gold.",
    data: {
      village: "#TAG", name: "Your nickname", base: "home", exported: "2026-12-22T09:30:00.000Z",
      upgrade: { id: 1000008, name: "Cannon", level: 15 }, worker: "Builder 3",
      next: { id: 1000012, name: "Air Defense", level: 12, starts: "2026-12-22T18:00:00.000Z", seconds: 604800, costs: [{ resource: "Gold", amount: 5000000 }] },
    },
  };
  const notifications = () => box("Notifications", !account.canNotify ? "<p>Notifications aren't set up yet.</p>" : `
      <p>Hear when a builder is free and what your plan has next, even with this page closed.</p>
      ${account.hooks.length ? `<ul class="vp-hooks">${account.hooks.map(hookRow).join("")}</ul>` : ""}
      <div class="vp-buttons">${btn("hook-edit", account.hooks.length ? "Add another" : "Add Discord or a webhook", account.hooks.length ? "" : "vp-primary", -1)}</div>
      <p class="vp-muted">${account.villages.length ? "Times are estimates from your latest export and plan." : "Turn on cloud saves for a village first. Messages come from its export and plan."}</p>
      <details class="vp-hook-help"><summary>What a webhook receives</summary>
        <p class="vp-muted">Any https address works, such as one from Home Assistant, Zapier, Make or your own server. Each alert is a POST with this JSON. <b>text</b> is the finished sentence.</p>
        <pre>${esc(JSON.stringify(sample, null, 2))}</pre>
        <p class="vp-muted">Other types are upgrade.finishing_soon, cooldown.ready, event.started and export.old. Tests add <b>"test": true</b>. Messages are signed as in <a href="https://www.standardwebhooks.com/" target="_blank" rel="noopener">Standard Webhooks</a>, using the key shown when you add the address. Repeats keep the same webhook-id.</p></details>`);
  const minutes = (value) => { const [h, m] = value.split(":").map(Number); return h * 60 + m; };
  const timeValue = (n) => `${String(Math.floor(n / 60)).padStart(2, "0")}:${String(n % 60).padStart(2, "0")}`;
  function editHook(i, { dialog, toast }) {
    const hook = account.hooks[i];
    const s = hook?.settings || { events: ["finished", "ready"], lead: 3600, days: 3, tag: "", quiet: null };
    const quiet = s.quiet || { from: 1320, to: 420 };
    const form = $("form", dialog(hook ? "Edit " + esc(hook.name) : "Add a destination", `<form class="vp-event-form vp-hook-form">
        <label>${hook ? "New address" : "Discord webhook or https:// address"}<input name="url" type="password" autocomplete="off" spellcheck="false" ${hook ? "" : "required"} placeholder="${hook ? "Leave empty to keep the current one" : "https://discord.com/api/webhooks/…"}"></label>
        ${hook ? "" : '<p class="vp-muted">In Discord, open the channel’s settings, then Integrations, Webhooks, New Webhook, Copy Webhook URL. Messages show your village’s tag or nickname and its upgrades, so pick a channel you control.</p>'}
        <label>Name<input name="name" maxlength="40" value="${esc(hook?.name || "")}" placeholder="Optional"></label>
        <fieldset class="vp-about"><legend>Tell me about</legend>
          ${Object.entries(choices).map(([key, [name, about, field, options]]) => `<div><label><input type="checkbox" name="events" value="${key}" ${s.events.includes(key) ? "checked" : ""}><span>${name}<small>${about}</small></span></label>
            ${field ? `<select name="${field}" aria-label="${name}: when">${options.map(([n, text]) => `<option value="${n}" ${s[field] === n ? "selected" : ""}>${text}</option>`).join("")}</select>` : ""}</div>`).join("")}
        </fieldset>
        ${account.villages.length > 1 || s.tag ? `<label>Village<select name="tag"><option value="">All villages</option>${[...account.villages, ...(!s.tag || account.villages.some((v) => v.tag === s.tag) ? [] : [{ tag: s.tag }])].map((v) => `<option value="${esc(v.tag)}" ${v.tag === s.tag ? "selected" : ""}>${esc(v.name ? `${v.name} (${v.tag})` : v.tag)}</option>`).join("")}</select></label>` : ""}
        <div class="vp-quiet"><label><input type="checkbox" name="quiet" ${s.quiet ? "checked" : ""}><span>Quiet hours<small>Messages wait until they end</small></span></label>
          <span><input type="time" name="from" aria-label="Quiet from" value="${timeValue(quiet.from)}"> to <input type="time" name="to" aria-label="Quiet until" value="${timeValue(quiet.to)}"></span></div>
        <p role="alert" class="vp-warning" hidden></p>
        <div class="vp-buttons">${hook ? '<button type="button" class="vp-danger">Remove</button>' : ""}<button class="vp-primary">${hook ? "Save" : "Add"}</button></div></form>`));
    const fields = form.elements, box = form.closest("dialog"), warning = $(".vp-warning", form);
    function warn(message) {
      warning.textContent = message;
      warning.hidden = !message;
      if (message) warning.scrollIntoView({ block: "nearest" });
    }
    async function send(path, body, done) {
      const buttons = form.querySelectorAll("button");
      for (const b of buttons) b.disabled = true;
      try {
        const result = await call(path, body);
        signing = result.secret ? result : null;
        account = await call("/account");
        box.close();
        await render();
        toast(done);
      } catch (e) {
        warn(e.message);
      } finally {
        for (const b of buttons) b.disabled = false;
      }
    }
    if (hook) $(".vp-danger", form).onclick = () => {
      if (confirm(`Remove ${hook.name}?`)) send("/hooks/delete", { id: hook.id }, "Removed");
    };
    form.onsubmit = (e) => {
      e.preventDefault();
      const events = [...form.querySelectorAll('[name="events"]:checked')].map((x) => x.value);
      const from = fields.from.value, to = fields.to.value, hush = fields.quiet.checked;
      const problem = !events.length ? "Choose at least one thing to hear about."
        : hush && (!from || !to || from === to) ? "Choose when quiet hours start and end." : "";
      warn(problem);
      if (problem) return;
      send("/hooks/save", {
        id: hook?.id,
        url: fields.url.value.trim() || undefined,
        name: fields.name.value,
        settings: {
          events, lead: +fields.lead.value, days: +fields.days.value, tag: fields.tag?.value || "",
          quiet: hush ? { from: minutes(from), to: minutes(to) } : null,
          zone: zone(),
        },
      }, hook ? "Saved" : "Added. Send a test to try it.");
    };
  }

  // `titled` when the page already has a heading.
  function panel(active, titled = !!active) {
    if (!endpoint)
      return box(
        "Saved on this device",
        `<p>Cloud sync is awaiting Cloudflare setup. Passkeys, API uploads and notifications are offline.</p>
      <p class="vp-muted">Transfer a village between devices using a backup. Your plan and export history are included.</p><a href="#/village/import">Open import &amp; backups →</a>`,
      );
    if (!auth)
      return `<section class="vp-login vp-panel">
        <img src="crest.svg" width="68" height="77" alt="">
        <h1>${active ? "Turn on cloud saves" : "Your village awaits"}</h1>
        ${btn("login", "Sign in with passkey", "vp-primary")}
        <div class="vp-buttons">${btn("register", "Create account")}${btn("use-code", "Use a code")}</div>
        <p class="vp-muted">Your villages and plans save by themselves and follow you to your other devices. You can also get notifications and upload exports automatically. You stay signed in on this device.</p>
        ${active
          ? '<a href="#/village">Back to my village →</a>'
          : '<div class="vp-guest"><a href="#/village/import">Import a village</a><button data-v="demo" class="vp-sample">Try a sample village →</button></div>'}
      </section>`;
    if (!account)
      return box("Cloud saves", trouble
        ? `<p>${esc(trouble)} Your changes are safe on this device and will upload when it works again.</p><div class="vp-buttons">${btn("refresh", "Try again", "vp-primary")}${btn("logout", "Sign out")}</div>`
        : "<p>Connecting…</p>");
    return (titled ? "" : "<h1>Sync</h1>") + '<div class="vp-columns"><div>' + saves() + passkeys() +
      '</div><div>' + notifications() +
      box(
        "Upload API",
        `<p>POST a village JSON export to</p><code>${esc(endpoint)}/v1/exports</code>
      <p class="vp-muted">Use Content-Type application/json and Authorization Bearer followed by your token. Up to 24 uploads per village a day. Every finished upgrade is kept, with the last export of each day. Your days end at midnight in ${esc(placeOf(zone()))}, which you can change under <a href="#/village/settings/plan">ClashPlan</a>. Tokens only allow uploads. Keep yours private.</p>
      ${issued ? `<p>Copy your new token now. It appears only once.</p><code id="vp-token">${esc(issued)}</code>` : ""}
      <div class="vp-buttons">${btn("token", account.hasToken ? "Replace token" : "Create token")}${account.hasToken ? btn("revoke", "Revoke") : ""}</div>`,
      ) +
      box(
        "Account",
        `<p class="vp-muted">Deleting this account removes all cloud villages, credentials and notifications. Villages on this device stay.</p>${btn("delete", "Delete cloud account", "vp-danger")}`,
      ) +
    '</div></div>';
  }
  async function call(path, body = {}) {
    if (!endpoint) throw Error("Cloud sync unavailable.");
    const token = auth?.token, text = JSON.stringify(body);
    const res = await fetch(endpoint + path, {
      method: "POST",
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      // Lets the last edit finish uploading while the page closes.
      keepalive: document.visibilityState === "hidden" && text.length < 60000,
      headers: {
        "Content-Type": "application/json",
        ...(token ? { Authorization: "Bearer " + token } : {}),
      },
      body: text,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (res.status === 401 && token && token === auth?.token) {
        sign(null);
        host.refresh();
      }
      throw Object.assign(Error(data.error || "Cloud request failed."), { status: res.status });
    }
    return data;
  }
  async function action(act, { toast, i }) {
    if (act === "cloud-copy") return navigator.clipboard.writeText(shown.code).then(() => toast("Code copied"));
    if (act !== "cloud-hook-test") issued = "", signing = null, shown = {};
    if (act === "cloud-moved") {
      if (!confirm("Always open the new address from now on? Villages that were only kept here can’t be reached after this.")) return;
      localStorage.setItem("cr.moved", "1");
      return location.replace(home + "/#/village");
    }
    if (act === "cloud-local") {
      const v = host.villages()[i], away = months(v).reduce((n, m) => n + count(v, m) - here(v, m).count, 0);
      if (away && !confirm(`${away} of this village’s exports are only in the cloud. Sign in first if you want them here too. Keep it on this device without them?`)) return;
      return host.mark(v.tag, (stored) => ({ localOnly: true, ...unlink(stored) }));
    }
    if (act === "cloud-register" || act === "cloud-login") {
      return enter({ register: act === "cloud-register" });
    }
    if (act === "cloud-passkey-add") {
      await enter({ code: (await call("/codes")).code });
      return toast("Passkey added");
    }
    if (act === "cloud-code" || act === "cloud-recovery") {
      const recovery = act === "cloud-recovery";
      if (recovery && account?.recovery && !confirm("Replace your recovery code? The old one stops working.")) return;
      shown = await call("/codes", { recovery });
      location.hash = syncPage;
    }
    if (act === "cloud-passkey-remove") {
      const { id, name } = account.passkeys[i];
      if (!confirm(`Remove the passkey “${name}”? Devices that signed in with it are signed out.`)) return;
      await call("/passkeys/delete", { id });
    }
    if (act === "cloud-logout" || act === "cloud-delete") {
      if (act === "cloud-delete" && !confirm("Permanently delete this account and all cloud data? Villages on this device stay.")) return;
      if (busy) await busy;
      // Upload the last edits before leaving.
      if (act === "cloud-logout" && timer) await sync({ full: false, now: true });
      const { owner } = auth, linked = () => host.villages().filter((v) => v.cloud?.owner === owner);
      if (act === "cloud-delete" && linked().length) {
        await sync({ now: true });
        if (trouble) throw Error(trouble);
        for (const v of linked()) await gather(v);
      }
      // Signing out works offline too. The session then ends by itself.
      await call(act === "cloud-delete" ? "/delete-account" : "/logout").catch((e) => { if (act === "cloud-delete" || e.status) throw e; });
      if (act === "cloud-delete") for (const v of linked()) await host.mark(v.tag, unlink);
      sign(null);
      return;
    }
    if (act === "cloud-refresh") {
      await sync({ now: true });
      if (trouble) throw Error(trouble);
      return;
    }
    if (act === "cloud-keep-device" || act === "cloud-keep-cloud") {
      const v = host.villages()[i];
      if (busy) await busy;
      const latest = (await host.stored(true)).find((x) => x.tag === v.tag);
      await pull(latest, v.tag, true, act === "cloud-keep-device" ? "device" : "cloud");
      await sync({ now: true });
      toast(act === "cloud-keep-device" ? "Kept this device’s plan" : "Loaded the other plan");
      return;
    }
    if (act === "cloud-load") {
      const { tag } = account.villages[i];
      remember(unwanted, recall(unwanted, []).filter((x) => x !== tag));
      await sync({ now: true });
      return;
    }
    if (act === "cloud-token" || act === "cloud-revoke") {
      if (account.hasToken && !confirm("Invalidate the current upload token?")) return;
      issued = (await call("/token", { revoke: act === "cloud-revoke" })).key;
    } else if (act === "cloud-hook-test") {
      const hook = account.hooks[i], { problem } = await call("/hooks/test", { id: hook.id });
      toast(problem ? `${hook.name}: ${problem}` : `Test sent to ${hook.name}`);
    }
    account = await call("/account");
  }
  return { panel, action, editHook, useCode, preview, start, changed, visit, toggle, strip, state, forget, months, count, open, zone, chosen, detected, placeOf, setZone, signedIn: () => !!auth, available: Boolean(endpoint) };
})();
