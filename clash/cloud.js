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
  let auth = null,
    account = null,
    issued = "";
  const btn = (act, text, cls = "") => `<button data-v="cloud-${act}" class="${cls}">${text}</button>`;
  const box = (title, body) => `<section class="vp-panel vp-box"><h2>${title}</h2>${body}</section>`;
  function panel(active) {
    if (!endpoint)
      return box(
        "Saved on this device",
        `<p>Cloud sync is awaiting Cloudflare setup. Passkeys, API uploads and Discord reminders are offline.</p>
      <p class="vp-muted">Transfer a village between devices using a backup. Your plan and export history are included.</p><a href="#/village/import">Open import &amp; backups →</a>`,
      );
    if (!account)
      return `<section class="vp-login vp-panel">
        <img src="crest.svg" width="68" height="77" alt="">
        <h1>Your village awaits</h1>
        ${btn("login", "Sign in with passkey", "vp-primary")}
        ${btn("register", "Create account")}
        <p class="vp-muted">Sync your villages and plans, set Discord reminders and manage API uploads. Sign in again after a reload.</p>
        ${active
          ? '<a href="#/village">Back to my village →</a>'
          : '<div class="vp-guest"><a href="#/village/import">Import a village</a><button data-v="demo" class="vp-sample">Try a sample village →</button></div>'}
      </section>`;
    const existing = account.villages.find((v) => v.tag === active?.tag);
    return (active ? "" : "<h1>Cloud sync</h1>") + '<div class="vp-columns"><div>' + (
      box(
        "Cloud villages",
        `<p>${account.villages.length} of 5 villages · Latest 30 exports and plan per village</p>
      ${!active || active.tag === "#DEMO" ? '<a href="#/village/import">Import a village to sync →</a>' : ""}
      ${active && active.tag !== "#DEMO" ? `<div class="vp-buttons">${btn("push", "Save " + esc(active.tag) + " to cloud", "vp-primary")}</div>` : ""}
      ${existing && existing.rev !== active.cloudRev ? "<p>New cloud version available. Download a local backup before loading it.</p>" : ""}
      ${account.villages.length ? `<label>Cloud copy<select id="vp-remote">${account.villages.map((v) => `<option ${v === existing ? "selected" : ""}>${esc(v.tag)}</option>`).join("")}</select></label>${btn("pull", "Load from cloud")}` : ""}
      <p class="vp-muted">Use Save after editing and Load on your other device. Loading merges history and replaces the local plan. Signing out keeps device data.</p>
      <div class="vp-buttons">${btn("refresh", "Refresh")}${btn("logout", "Sign out")}</div>`,
      ) +
      '</div><div>' + box(
        "Discord reminders",
        `<p>${account.webhook ? "Enabled" : "Off"} · Expected upgrade completions for all cloud villages. Notifications use your last synced timers, even when this page is closed.</p>
      ${
        account.canNotify
          ? `<label>Discord webhook URL<input type="password" autocomplete="off" id="vp-hook" placeholder="https://discord.com/api/webhooks/…"></label>
      <p class="vp-muted">This shares your player tag and upgrade names with that channel. Only connect a channel you control.</p>
      <div class="vp-buttons">${btn("hook", "Enable reminders")}${account.webhook ? btn("unhook", "Disable") : ""}</div>`
          : "Webhook setup pending."
      }`,
      ) +
      box(
        "Upload API",
        `<p>POST a village JSON export to</p><code>${esc(endpoint)}/v1/exports</code>
      <p class="vp-muted">Use Content-Type application/json and Authorization Bearer followed by your token. Up to 24 uploads per village per UTC day. Tokens only allow uploads. Keep yours private.</p>
      ${issued ? `<p>Copy your new token now. It appears only once.</p><code id="vp-token">${esc(issued)}</code>` : ""}
      <div class="vp-buttons">${btn("token", account.hasToken ? "Replace token" : "Create token")}${account.hasToken ? btn("revoke", "Revoke") : ""}</div>`,
      ) +
      box(
        "Account",
        `<p class="vp-muted">Deleting this account removes all cloud villages, credentials and reminders.</p>${btn("delete", "Delete cloud account", "vp-danger")}`,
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
  async function action(act, { active, villages, save, toast }) {
    issued = "";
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
        exports: active.exports.slice(0, 30),
        plan: active.plan,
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
      data.exports.forEach(VillageModel.check);
      await save(
        {
          ...prior,
          tag,
          plan: data.plan,
          events: data.events || [],
          boosts: data.boosts ?? prior?.boosts ?? [],
          goldPass: data.goldPass ?? prior?.goldPass ?? [],
          journey: VillageJourney.join(prior?.journey, data.journey),
          exports: VillageModel.merge(prior?.exports || [], data.exports),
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
    } else if (act === "cloud-hook" || act === "cloud-unhook") {
      const url = act === "cloud-hook" ? $("#vp-hook").value.trim() : "";
      if (!url && act === "cloud-hook") throw Error("Enter a Discord webhook URL.");
      await call("/webhook", { url });
    }
    account = await call("/account");
    if (act === "cloud-register" || act === "cloud-login") location.hash = "#/village/cloud";
  }
  return { panel, action, available: Boolean(endpoint) };
})();
