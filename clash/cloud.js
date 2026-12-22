"use strict";
const VillageCloud = (() => {
  // Explicit origin binding. Never accept an API host from a link or backup.
  const PREVIEW_API = "https://clashref-planner-preview.sutton1611.workers.dev";
  const endpoint =
    location.origin === "http://localhost:8792"
      ? "http://127.0.0.1:8793"
      : location.origin === "https://chasemsutton.github.io"
        ? PREVIEW_API
        : "";
  // The Worker keeps this many exports per village.
  const exportLimit = 365;
  let auth = null,
    account = null,
    issued = "",
    signing = null;
  const btn = (act, text, cls = "", i = "") => `<button type="button" data-v="cloud-${act}" data-i="${i}" class="${cls}">${text}</button>`;
  const box = (title, body) => `<section class="vp-panel vp-box"><h2>${title}</h2>${body}</section>`;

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
    const about = [h.kind === "discord" ? "Discord" : "Webhook", ...(tag ? [tag] : []), ...(quiet ? [`Quiet ${clock(quiet.from)} to ${clock(quiet.to)}`] : [])];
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
      village: "#TAG", base: "home", exported: "2026-12-22T09:30:00.000Z",
      upgrade: { id: 1000008, name: "Cannon", level: 15 }, worker: "Builder 3",
      next: { id: 1000012, name: "Air Defense", level: 12, starts: "2026-12-22T18:00:00.000Z", seconds: 604800, costs: [{ resource: "Gold", amount: 5000000 }] },
    },
  };
  const notifications = () => box("Notifications", !account.canNotify ? "<p>Notifications aren't set up yet.</p>" : `
      <p>Hear when a builder is free and what your plan has next, even with this page closed.</p>
      ${account.hooks.length ? `<ul class="vp-hooks">${account.hooks.map(hookRow).join("")}</ul>` : ""}
      <div class="vp-buttons">${btn("hook-edit", account.hooks.length ? "Add another" : "Add Discord or a webhook", account.hooks.length ? "" : "vp-primary", -1)}</div>
      <p class="vp-muted">${account.villages.length ? "Times are estimates from the village and plan you last saved to cloud." : "Save a village to cloud first. Messages come from its export and plan."}</p>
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
        ${hook ? "" : '<p class="vp-muted">In Discord, open the channel’s settings, then Integrations, Webhooks, New Webhook, Copy Webhook URL. Messages show your player tag and upgrades, so pick a channel you control.</p>'}
        <label>Name<input name="name" maxlength="40" value="${esc(hook?.name || "")}" placeholder="Optional"></label>
        <fieldset class="vp-about"><legend>Tell me about</legend>
          ${Object.entries(choices).map(([key, [name, about, field, options]]) => `<div><label><input type="checkbox" name="events" value="${key}" ${s.events.includes(key) ? "checked" : ""}><span>${name}<small>${about}</small></span></label>
            ${field ? `<select name="${field}" aria-label="${name}: when">${options.map(([n, text]) => `<option value="${n}" ${s[field] === n ? "selected" : ""}>${text}</option>`).join("")}</select>` : ""}</div>`).join("")}
        </fieldset>
        ${account.villages.length > 1 || s.tag ? `<label>Village<select name="tag"><option value="">All villages</option>${[...new Set([...account.villages.map((v) => v.tag), ...(s.tag ? [s.tag] : [])])].map((t) => `<option ${t === s.tag ? "selected" : ""}>${esc(t)}</option>`).join("")}</select></label>` : ""}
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
          zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        },
      }, hook ? "Saved" : "Added. Send a test to try it.");
    };
  }

  function panel(active) {
    if (!endpoint)
      return box(
        "Saved on this device",
        `<p>Cloud sync is awaiting Cloudflare setup. Passkeys, API uploads and notifications are offline.</p>
      <p class="vp-muted">Transfer a village between devices using a backup. Your plan and export history are included.</p><a href="#/village/import">Open import &amp; backups →</a>`,
      );
    if (!account)
      return `<section class="vp-login vp-panel">
        <img src="crest.svg" width="68" height="77" alt="">
        <h1>Your village awaits</h1>
        ${btn("login", "Sign in with passkey", "vp-primary")}
        ${btn("register", "Create account")}
        <p class="vp-muted">Sync your villages and plans, get notifications and manage API uploads. Sign in again after a reload.</p>
        ${active
          ? '<a href="#/village">Back to my village →</a>'
          : '<div class="vp-guest"><a href="#/village/import">Import a village</a><button data-v="demo" class="vp-sample">Try a sample village →</button></div>'}
      </section>`;
    const existing = account.villages.find((v) => v.tag === active?.tag);
    return (active ? "" : "<h1>Cloud sync</h1>") + '<div class="vp-columns"><div>' + (
      box(
        "Cloud villages",
        `<p>${account.villages.length} of 5 villages · Latest ${exportLimit} exports and plan per village</p>
      ${!active || active.tag === "#DEMO" ? '<a href="#/village/import">Import a village to sync →</a>' : ""}
      ${active && active.tag !== "#DEMO" ? `<div class="vp-buttons">${btn("push", "Save " + esc(active.tag) + " to cloud", "vp-primary")}</div>` : ""}
      ${existing && existing.rev !== active.cloudRev ? "<p>New cloud version available. Download a local backup before loading it.</p>" : ""}
      ${account.villages.length ? `<label>Cloud copy<select id="vp-remote">${account.villages.map((v) => `<option ${v === existing ? "selected" : ""}>${esc(v.tag)}</option>`).join("")}</select></label>${btn("pull", "Load from cloud")}` : ""}
      <p class="vp-muted">Use Save after editing and Load on your other device. Loading merges history and replaces the local plan. Signing out keeps device data.</p>
      <div class="vp-buttons">${btn("refresh", "Refresh")}${btn("logout", "Sign out")}</div>`,
      ) +
      '</div><div>' + notifications() +
      box(
        "Upload API",
        `<p>POST a village JSON export to</p><code>${esc(endpoint)}/v1/exports</code>
      <p class="vp-muted">Use Content-Type application/json and Authorization Bearer followed by your token. Up to 24 uploads per village per UTC day. Tokens only allow uploads. Keep yours private.</p>
      ${issued ? `<p>Copy your new token now. It appears only once.</p><code id="vp-token">${esc(issued)}</code>` : ""}
      <div class="vp-buttons">${btn("token", account.hasToken ? "Replace token" : "Create token")}${account.hasToken ? btn("revoke", "Revoke") : ""}</div>`,
      ) +
      box(
        "Account",
        `<p class="vp-muted">Deleting this account removes all cloud villages, credentials and notifications.</p>${btn("delete", "Delete cloud account", "vp-danger")}`,
      )
    ) + '</div></div>';
  }
  async function call(path, body = {}) {
    if (!endpoint) throw Error("Cloud sync unavailable.");
    const res = await fetch(endpoint + path, {
      method: "POST",
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        ...(auth ? { Authorization: "Bearer " + auth.token } : {}),
      },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) {
      if (res.status === 401 && auth) {
        auth = account = null;
        render();
      }
      throw Error(data.error || "Cloud request failed.");
    }
    return data;
  }
  async function action(act, { active, villages, save, toast, i }) {
    if (act !== "cloud-hook-test") issued = "", signing = null;
    if (act === "cloud-register" || act === "cloud-login") {
      const register = act === "cloud-register";
      if (!window.PublicKeyCredential?.parseRequestOptionsFromJSON)
        throw Error("Use a current browser with passkey support.");
      const { options, id } = await call("/auth/start", { register });
      const publicKey = register
        ? PublicKeyCredential.parseCreationOptionsFromJSON(options)
        : PublicKeyCredential.parseRequestOptionsFromJSON(options);
      const credential = await navigator.credentials[register ? "create" : "get"]({ publicKey });
      auth = await call("/auth/finish", { id, credential: credential.toJSON() });
    } else if (act === "cloud-logout" || act === "cloud-delete") {
      if (act === "cloud-delete" && !confirm("Permanently delete this account and all cloud data?")) return;
      await call(act === "cloud-delete" ? "/delete-account" : "/logout");
      account = auth = null;
      return;
    } else if (act === "cloud-push") {
      const rev = active.owner === auth.owner ? active.cloudRev || 0 : 0;
      const result = await call("/sync", {
        tag: active.tag,
        exports: VillageHistory.newest(VillageHistory.pack(active.exports), exportLimit),
        plan: active.plan,
        seats: active.seats || [],
        started: active.started || [],
        // The Gold Pass chosen on the site prices plans without their own unlock dates.
        pass: loadGoldPass(),
        events: active.events || [],
        boosts: active.boosts || [],
        goldPass: active.goldPass || [],
        journey: VillageJourney.forSync(active.journey),
        rev,
      });
      await save({ ...active, cloudRev: result.rev, owner: auth.owner });
      toast("Cloud copy updated");
    } else if (act === "cloud-pull") {
      const tag = $("#vp-remote").value,
        prior = villages.find((v) => v.tag === tag);
      if (prior && !confirm("Merge export history and replace the local plan for " + tag + "?")) return;
      const data = await call("/pull", { tag });
      const exports = VillageHistory.unpack(data.exports);
      exports.forEach(VillageModel.check);
      // Builder numbers and started upgrades belong to the newer export.
      const newer = !prior || exports[0].timestamp >= prior.exports[0].timestamp;
      await save(
        {
          ...prior,
          tag,
          plan: data.plan,
          events: data.events || [],
          boosts: data.boosts ?? prior?.boosts ?? [],
          goldPass: data.goldPass ?? prior?.goldPass ?? [],
          journey: VillageJourney.join(prior?.journey, data.journey),
          ...(newer && { seats: data.seats || [], started: data.started || [] }),
          exports: VillageModel.merge(prior?.exports || [], exports),
          cloudRev: data.rev,
          owner: auth.owner,
        },
        false,
        true,
      );
      toast("Cloud copy loaded");
    } else if (act === "cloud-token" || act === "cloud-revoke") {
      if (account.hasToken && !confirm("Invalidate the current upload token?")) return;
      issued = (await call("/token", { revoke: act === "cloud-revoke" })).key;
    } else if (act === "cloud-hook-test") {
      const hook = account.hooks[i], { problem } = await call("/hooks/test", { id: hook.id });
      toast(problem ? `${hook.name}: ${problem}` : `Test sent to ${hook.name}`);
    }
    account = await call("/account");
    if (act === "cloud-register" || act === "cloud-login") location.hash = "#/village/cloud";
  }
  return { panel, action, editHook, available: Boolean(endpoint) };
})();
