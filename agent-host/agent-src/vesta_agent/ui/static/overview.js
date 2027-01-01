// VESTA Agent page — the Overview tab: the agent's state, the changes made on these pages, copying the setup.
import { api, ask, bullets, button, capital, card, chip, fileBase64, fileButton, fill, follow, go, h, heading, jobsBanner, loading, NEWEST_FIRST, none, note, paged, place, plural, problemsBox, reasons, setting, tabbedCard, tell, toast, $view, where } from "./core.js";

// ---------------------------------------------------------------- overview
export async function overview() {
  loading();
  const o = await api("GET", "api/overview");
  const off = o.skills.filter((s) => !s.ok && !s.off);
  const r = o.last_24h;
  const kids = [
    jobsBanner(o.jobs_not_set, () => go("overview")),
    // the Rules and Skills tabs are one click away: only what is wrong with them is shown here
    o.policy_problems.length ? problemsBox(o.policy_problems, "Invalid rules:") : null,
    // a chat of People that Telegram refused the last message to (status.unreachable: the words are the agent's)
    o.unreachable.length ? problemsBox(o.unreachable, `${plural(o.unreachable.length, "chat", "chats")} unreachable (${where("people")}):`) : null,
    off.length ? problemsBox(off.map((s) => `${s.name}: ${s.problem}`), `${plural(off.length, "skill", "skills")} in error:`) : null,
  ];
  if (r) {
    // ⚠️ THE SCHEDULED JOBS ONLY (owner, 2026-10-22): the counters moved to the Costs tab, over its period, and the
    // card's sub-title "Scheduled jobs run" went with them: it was the only thing left under the card's own title.
    // Each run's outcome in the agent's words (status.jobs_run `words`: done / not prepared (why) / stopped by a restart)
    // how far back is a setting (page.last_day_hours): the title says it, the lead links to it (core.setting)
    const lh = o.last_hours;
    kids.push(card(place("last_day", { hours: lh.value }), h("span", {}, "Scheduled jobs executed in the last ",
      setting(`${lh.value} hours`, lh.ref), "."),
      r.scheduled_jobs.length
        ? paged(["Job", "Execution Time", "Result"], [...r.scheduled_jobs].reverse().map((j) => [j.label || j.job, j.at, j.words]), 10, { nav: NEWEST_FIRST })
        : none(`No scheduled jobs executed in the last ${lh.value} hours.`, "p")));
  } else {
    kids.push(card(place("last_day", { hours: o.last_hours.value }), "No Records Available"));
  }
  kids.push(await historyCard(), setupCard(o.setup));
  fill($view, ...kids);
}

// ---------------------------------------------------------------- overview › changes made on these pages (4C)
export async function historyCard() {
  const { changes, kept_days: kept } = await api("GET", "api/history");
  const undo = (c) => async () => {
    if (!(await ask({ title: "Reverse Change?", text: c.what, ok: "Reverse" }))) return;
    try {
      const r = await api("POST", `api/history/${c.id}/undo`);
      // an automation's: the agent writes the package file and validates it (package_automations.undo)
      if (r.pending) { toast("Reversal in progress…"); const done = await follow(r); if (!done.ok) return tell("Reversal Failed", [done.error]); }
      toast("Change Reversed Successfully"); go("overview");
    }
    catch (e) { tell("Reversal Failed", reasons(e)); }
  };
  // how long they are kept: the agent rule's value now, a link to its row (core.setting), never a default written here
  const lead = h("span", {}, "Changes saved on this page, most recent first. Retention period: ",
    setting(`${kept.value} days`, kept.ref), ". Reverse restores the previous version after validation and is recorded as a new entry.");
  return card(place("changes"), lead,
    changes.length ? paged(["Date", "Module", "Change", ""], changes.map((c) => [
      c.at,
      chip(c.place === "Undo" ? "Reversal" : c.place, c.chip),                                             // its status: history.CHIPS
      c.what,
      // the server says which changes Undo handles (server.undoable): the page kept its own list and left out the instructions
      c.undone_by ? none("Reversed") : c.undoable ? button("", { onclick: undo(c) }, "Reverse") : ""]), 10, { nav: NEWEST_FIRST })
    : none("No Records Available", "p"));
}

// ---------------------------------------------------------------- overview › copy this setup to another villa (3A, 3B)
// the choices and their words are the agent's (setup_copy.offer): the page typed them, and one named a removed card
export function exportCard(offer) {
  const parts = Object.fromEntries(offer.parts.map((p) => [p.key, p.on]));
  const tick = (k, label, sub) => h("label", { class: "tick" }, h("input", { type: "checkbox", checked: parts[k], onchange: (e) => { parts[k] = e.target.checked; } }),
    h("span", {}, label, sub ? h("span", { class: "muted small block" }, sub) : null));
  const stay = (label, sub) => h("div", { class: "tick" }, h("span", { class: "lock" }, "✕"), h("span", {}, label, sub ? h("span", { class: "muted small block" }, sub) : null));
  const btn = button("primary", { onclick: async () => {
    btn.disabled = true;
    try {
      const { blob, name } = await api("POST", "api/setup/export", parts, { file: true });
      const a = h("a", { href: URL.createObjectURL(blob), download: name || "vesta-agent-setup.zip" });
      document.body.append(a); a.click(); a.remove();
    } catch (e) { tell("Export Failed", reasons(e)); }
    btn.disabled = false;
  } }, "Export Configuration");
  return h("div", {}, h("p", { class: "muted" }, `Exports skills and transferable rules to a single file. Import at the target villa: ${where("setup_in")}.`),
    h("div", { class: "grid two" },
      h("div", { class: "box" }, heading("Included Data"), offer.parts.map((p) => tick(p.key, p.words, p.note))),
      h("div", { class: "box" }, heading("Excluded Data"), offer.stays.map((x) => stay(x.words, x.note)))),
    h("div", { class: "actions" }, btn));
}

// Overview › Copy the setup: Download and Import, two tabs of one card (owner, 2026-10-06: a cleaner overview)
export function setupCard(offer) {
  return tabbedCard(place("setup"), "setup", [["out", place("setup_out"), null, () => exportCard(offer)], ["in", place("setup_in"), null, importCard]],
    "Transfers skills and transferable agent rules between villas. Users, chats, devices, keys and records are excluded.");
}

export function importCard() {
  const out = h("div");
  let zip = null;
  async function look(file) {
    fill(out, h("p", { class: "muted" }, "Processing…"));
    zip = await fileBase64(file);
    try { show(file.name, await api("POST", "api/setup/import", { zip })); }
    catch (e) { fill(out, problemsBox(reasons(e), "Invalid configuration file:")); }
  }
  function show(name, p) {
    const CH = { same: "gray" };                 // a status each (core.STATUS): nothing to do is quiet, a change the page's own
    fill(out,
      h("p", { class: "muted" }, `${name}${p.made_with ? `, agent version ${p.made_with}` : ""}. Changes take effect after Apply.`),
      // the shared table: 10 rows a page, each row a labelled card on a phone (a setup can carry many skills)
      paged(["Item", "Change", "Details"], p.rows.map((r) => [r.what,
        chip(capital(r.change), CH[r.change] || ""),
        { v: r.detail, cls: "muted" }])),
      p.misfits.length ? note("warn", `${plural(p.misfits.length, "item", "items")} not compatible with this villa`, bullets(p.misfits)) : null,
      h("div", { class: "actions" },
        button("", { onclick: () => fill(out) }, "Cancel"),
        button("primary", { disabled: !p.changes, onclick: async () => {
          try { await api("POST", "api/setup/import", { zip, apply: true, fingerprint: p.fingerprint }); toast(`Configuration Imported Successfully. Details: ${where("changes")}.`); go("overview"); }
          catch (e) { tell("Import Failed", reasons(e)); }
        } }, p.changes ? `Apply Changes (${p.changes})` : "No Changes")));
  }
  return h("div", {}, h("p", { class: "muted" }, "Imports a configuration file exported from another villa. Changes and incompatible items are displayed for review before processing."),
    // the page's own file chooser (core.fileButton), as Skills' "Import skill"
    h("div", { class: "actions" }, fileButton(".zip,application/zip", look, "Select Configuration File")), out);
}
