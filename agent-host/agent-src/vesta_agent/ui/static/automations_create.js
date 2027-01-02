// VESTA Agent page — Create Automation, step by step: its purpose, its devices, its conditions, its message, its name (owner,
// 2027-01-02, instead of a list of blueprint names). Each step asks what the automation's own sentence names and what its
// blueprint requires; the rest is folded under it, so a blueprint needs no form of its own here.
import { ask, button, dropdown, fill, folded, h, infoButton, note, pillButton, popup } from "./core.js";
import { arr, autos, bps, chart, common, devKey, ents, first, grouped, inFile, lacking, must, nameOf, add, open, save, say, sentence, settingField, spoken, unsaved, val, put, review } from "./automations.js";

// what a person wants to be told: [blueprint, its settings that say so, title, words, what else]. `more`: settings asked
// besides the sentence's; `whole`: it covers the whole villa by itself, a second one repeats the first; `given`: a first
// value; `fit`: settings that follow the devices chosen. A blueprint the villa does not use has no card, one not named here stands by its own name.
const TYPES = [
  ["critical", "Alert", "Notification when a fault or an activity is detected.", [
    ["critical_condition", { alert_mode: "state" }, "Device in an Undesired State", "Leak, smoke, unlocked door or any other reported state."],
    ["critical_condition", { alert_mode: "numeric" }, "Value Outside a Limit", "Temperature, power, voltage, storage or any other reading."],
    ["critical_watchdog", {}, "Device Offline", "Device unavailable or missing from the villa's system."],
    ["critical_battery", {}, "Low Battery", "All batteries of the villa, verified at a defined time.", { whole: true }],
    ["critical_schedule", { watchdog_mode: "infra" }, "Continuous Power Required", "Power consumption below the minimum at any time."],
    ["critical_schedule", { watchdog_mode: "schedule" }, "Operation Required on Schedule", "Power consumption below the minimum during scheduled hours."],
    ["critical_schedule", { watchdog_mode: "min_run_frequency" }, "Operation Required at Regular Intervals", "Device not operated for a number of days."],
    ["critical_device_schedule", {}, "Device Operated on a Schedule", "Device switched on according to its schedule. Alert if it remains off."],
    ["critical_presence_guard", { raise_as: "visit" }, "Activity While the Villa Is Empty", "Lock, door, motion or camera activity, recorded as one visit.", { more: "run_when villa_empty_entity", given: { run_when: "empty_or_waiting" } }]]],
  ["roi", "Energy Report", "Report entry when energy is wasted.", [
    ["roi_idle_load", {}, "Left On in an Unoccupied Room", "Device in operation while no presence is detected."],
    ["roi_vacancy_waste", {}, "Left On While the Villa Is Empty", "Comfort devices in operation during an absence."],
    ["roi_runtime_cap", {}, "Maximum Runtime Exceeded", "Device in operation for too long without interruption.", { more: "power_threshold report_bucket", fit: (a) => { const d = (arr(val(a, "load_entities"))[0] || "").split(".")[0]; return { detection_mode: { climate: "climate", media_player: "media_player", sensor: "power_sensor" }[d] || "switch_like" }; } }],
    ["roi_schedule_overrun", {}, "Power Use Outside Permitted Hours", "Power consumption above the limit outside a schedule."],
    ["roi_condition", { mode: "time_window" }, "Active During Restricted Hours", "Device on or open between two times."],
    ["roi_condition", { mode: "sun" }, "Active in Daylight", "Lighting on while the sun is up."],
    ["roi_condition", { mode: "numeric" }, "Setpoint Outside Its Range", "Air conditioning set too low or too high.", { more: "numeric_attribute", given: { numeric_attribute: "temperature" } }],
    ["roi_condition", { mode: "state" }, "Wasteful State", "Device in a defined state for too long."]]],
  ["audit", "System Check", "Periodic verification of the villa's system.", [
    ["audit_config_integrity", {}, "Critical Automation Inactive", "Critical automations verified every day.", { whole: true }],
    ["critical_system", {}, "System Restart", "Each restart of the villa's system.", { whole: true }],
    ["audit_registry_hygiene", {}, "Device in the Wrong Room", "Room assignment of the selected devices."],
    ["audit_notification_path", {}, "Notification Channel Test", "Test message sent to the alert channels."],
    ["audit_coverage", {}, "Coverage Gap Reminder", "Reminder of missing sensors and unmetered circuits.", { more: "gap_descriptions" }]]],
];
const clone = (x) => (x === undefined ? x : JSON.parse(JSON.stringify(x)));
// the purposes this villa can have, by type: its blueprints' own, then each of its blueprints that none names
function purposes() {
  const held = [...new Map(autos.filter((a) => !a.fresh).map((a) => [a.b, a])).values()], known = new Set(TYPES.flatMap(([, , , l]) => l.map(([b]) => b)));
  const like = (b) => held.find((a) => a.b === b);
  const made = ([b, set, title, words, extra]) => ({ b, set, title, words, ...extra, path: like(b).path, file: like(b).file });
  const out = TYPES.map(([kind, title, words, list]) => ({ kind, title, words, list: list.filter(([b]) => like(b)).map(made) }));
  held.filter((a) => !known.has(a.b)).forEach((a) => (out.find((t) => a.b.startsWith(t.kind)) || out[2]).list.push(made([a.b, {}, a.b, "", {}])));
  return out.filter((t) => t.list.length);
}
const others = (p) => autos.filter((a) => !a.fresh && a.path === p.path && Object.entries(p.set).every(([k, v]) => val(a, k) === v));
// the states worth offering for these devices: what each kind reports, and what each says now
const STATES = { binary_sensor: ["on", "off"], lock: ["unlocked", "locked", "jammed"], cover: ["open", "closed"], switch: ["on", "off"], light: ["on", "off"], fan: ["on", "off"], input_boolean: ["on", "off"], media_player: ["playing", "on", "off"], climate: ["cool", "heat", "off"] };
function offered(a, k) {
  if (k === "report_bucket") return [...new Set(autos.filter((x) => x !== a && bps[x.path][k]).map((x) => val(x, k)).filter(Boolean))].sort();
  if (!["bad_states", "undesired_state", "trigger_states"].includes(k)) return [];
  const ids = arr(val(a, devKey(a)));
  return [...new Set(ids.flatMap((id) => [...(STATES[id.split(".")[0]] || []), ents[id]?.s]).filter((s) => s && !["unavailable", "unknown"].includes(s)))].slice(0, 8);
}
const slug = (t) => t.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 40);

export function create() {
  const types = purposes(); let type = types[0], gone = [], first0 = "", p = null, a = null, from = "", at = 0, busy = false, typed = false;
  const dlg = popup("Create Automation", h("div", { class: "autos wizard" })), body = dlg.querySelector(".wizard");
  // what was entered is asked about before the window closes, by whichever way it is closed
  const leave = async () => { if (busy) return; if (!a || await ask({ title: "Discard New Automation?", text: "The entered settings will be lost.", ok: "Discard", danger: true })) dlg.close(); };
  fill(dlg.querySelector(".popup-head"), h("h2", {}, "Create Automation"), button("", { onclick: leave }, "Close"));
  dlg.addEventListener("cancel", (e) => { if (e.target === dlg) { e.preventDefault(); leave(); } });
  // ⚠️ THE ESCAPE KEY IS TAKEN HERE, before the browser: pressed twice it closed this window under its own question, all lost.
  // It closes what is on top: the question, else the list open in the window, else (asked) the window
  const esc = (e) => { if (e.key !== "Escape") return; e.preventDefault(); const top = [...document.querySelectorAll("dialog[open]")].at(-1);
    if (top && top !== dlg) { e.stopPropagation(); top.close(); } else if (!dlg.querySelector(".floating")) leave(); };
  addEventListener("keydown", esc, true); dlg.addEventListener("close", () => removeEventListener("keydown", esc, true));
  dlg.addEventListener("click", (e) => { if (e.target === dlg) { e.stopImmediatePropagation(); leave(); } }, true);

  // the settings entered here, without the devices a copy leaves alone and what follows them
  const entered = () => JSON.stringify(Object.entries(a.i).filter(([k]) => bps[a.path][k]?.t !== "entity" && !(k in (p.fit?.(a) || {}))).sort());
  const start = (source) => {
    from = source; const path = p.path, i = source ? clone(autos.find((x) => x.id === source).i) : clone({ ...p.set, ...p.given });
    // another's settings, never its devices, sensors or catalogue number: what it had is asked for (`gone`), those chosen here stay
    gone = []; const own = (k) => ["entity", "device", "area"].includes(bps[path][k].t) || ["device_names", "rule_id"].includes(k);
    if (source) Object.keys(i).filter((k) => bps[path][k] && own(k)).forEach((k) => { if (arr(i[k]).length && bps[path][k].t !== "object" && k !== "rule_id") gone.push(k); delete i[k]; });
    if (a) Object.keys(a.i).filter((k) => bps[path][k] && own(k)).forEach((k) => { i[k] = a.i[k]; });
    Object.keys(bps[path]).forEach((k) => { if (!(k in i) && ["entity", "device", "area"].includes(bps[path][k].t) && common({ path }, k)) i[k] = clone(inFile(common({ path }, k)[0], k) ?? bps[path][k].d); });
    a = { id: String(Date.now()), n: a && typed ? a.n : "", path, b: p.b, file: p.file, on: true, d: a?.d || "", i, fresh: true };
    refit(); first0 = entered();
  };
  // ---- the steps of this automation: a part with nothing to ask is no step
  const asked = (k) => spoken(a).includes(`{${k}}`) || must(a, k) || first(a, k) > 0 || (p.more || "").split(" ").includes(k) || gone.includes(k);
  const PARTS = [["Devices", /^Monitored/], ["Conditions", /^(Trigger|Additional)/], ["Notification", /^(Notification|All-Clear)/]];
  const steps = () => {
    const gs = a ? grouped(a) : [], fixed = a ? [...Object.keys(p.set), ...Object.keys(p.fit?.(a) || {})] : [], at0 = (k) => { const i = spoken(a).indexOf(`{${k}}`); return i < 0 ? 1e4 : i; };
    const parts = PARTS.map(([t, is]) => { const ks = gs.filter(([g]) => is.test(g)).flatMap(([, l]) => l).filter((k) => !fixed.includes(k)); return { t, main: ks.filter(asked).sort((x, y) => at0(x) - at0(y)), rest: ks.filter((k) => !asked(k)) }; });
    // what a step would only fold away goes with the conditions' fold
    const few = parts.filter((x) => !x.main.length), kept = parts.filter((x) => x.main.length); if (kept.length) (kept.find((x) => x.t === "Conditions") || kept.at(-1)).rest.push(...few.flatMap((x) => x.rest));
    if (a && !bps[a.path].vesta_priority) kept.forEach((x) => { if (x.t === "Notification") x.t = "Report"; });
    return [{ t: "Purpose" }, ...(a ? kept : PARTS.map(([t]) => ({ t }))), { t: "Confirmation" }];
  };
  // a limit its blueprint leaves at 0 is a value to give, never one to keep unseen: 0W would alert at once
  const NEEDED = ["report_bucket", "occupancy_entities", "gap_descriptions", "villa_empty_entity", "camera_main"], blank = (k, f) => (f.t === "number" ? f.d === 0 && !(k in a.i) : NEEDED.includes(k) && !arr(val(a, k)).length);
  const open0 = () => [...new Set([...lacking(a), ...grouped(a).flatMap(([, l]) => l).filter((k) => asked(k) && blank(k, bps[a.path][k]))])];
  const gaps = (s) => (a && s.main ? open0().filter((k) => s.main.includes(k) || s.rest.includes(k)) : []);
  const refit = () => { if (p.fit) Object.entries(p.fit(a)).forEach(([k, v]) => put(a, k, v)); };
  const go = (n) => { at = n; draw(); dlg.scrollTop = 0; body.querySelector("h3")?.focus({ preventScroll: true }); };
  const rail = (list) => h("ol", { class: "wizard-rail" }, list.map((s, i) => { const reach = i <= at || (a && list.slice(1, i).every((x) => !gaps(x).length));
    return h("li", { class: i === at ? "now" : i < at ? "done" : "" }, h("button", { type: "button", disabled: !reach, "aria-current": i === at ? "step" : null, onclick: () => go(i) }, h("span", { class: "step-mark" }, i < at ? "✓" : String(i + 1)), h("span", { class: "t" }, s.t))); }));
  const title = (t, words) => [h("h3", { tabindex: -1 }, t), words ? h("p", { class: "lead" }, words) : null];
  const foot = (...kids) => h("div", { class: "actions wizard-foot" }, kids);

  function purpose(list) {
    const pick = async (x) => { if (p !== x || !a) {
      const some = a && (entered() !== first0 || Object.keys(a.i).some((k) => bps[a.path][k]?.t === "entity" && !common(a, k) && arr(a.i[k]).length));
      if (some && !await ask({ title: "Change Purpose?", text: "The entered devices and settings will be lost. Name and description are retained.", ok: "Change Purpose", danger: true })) return;
      const was = a; p = x; a = null; start(""); if (was) { a.d = was.d; if (typed) a.n = was.n; } } go(1); };
    fill(body, rail(list), title("Select Purpose"),
      h("div", { class: "wizard-types", role: "radiogroup", "aria-label": "Automation type" }, types.map((t) => h("button", { type: "button", role: "radio", "aria-checked": String(t === type), class: t === type ? "on" : "", onclick: () => { type = t; draw(); body.querySelector(".wizard-types .on")?.focus({ preventScroll: true }); } }, h("b", {}, t.title), h("span", {}, t.words)))),
      h("div", { class: "wizard-cards" }, type.list.map((x) => { const l = others(x);
        return h("button", { type: "button", class: x === p ? "on" : "", onclick: () => pick(x) }, h("b", {}, x.title), x.words ? h("span", {}, x.words) : null, h("small", {}, l.length ? `In use: ${l.slice(0, 2).map((o) => o.n).join(", ")}${l.length > 2 ? ` and ${l.length - 2} more` : ""}` : "Not in use")); })));
  }
  // the sentence as it stands, each of its values with the number of the step that sets it, and leading there (owner,
  // 2027-01-02). A span, not a button: a button is one block, and a long value left a hole in the sentence on a phone
  const words = (list) => sentence(a, (k) => { const i = list.findIndex((s) => s.main?.includes(k)), gap = open0().includes(k), lead = i >= 0 && i <= at;
    // its number stays with its last word, or with the last letters of a word longer than a phone is wide
    const t = [...(gap ? `[${bps[a.path][k].n}]` : String(say(a, k)))], cut = Math.max(t.lastIndexOf(" ") + 1, t.length - 12), press = () => go(i);
    return h("span", { class: "value" + (gap ? " gap" : "") + (lead ? " lead" : ""), title: i < 0 ? null : `Step ${i + 1}: ${list[i].t}`, ...(lead ? { role: "button", tabindex: 0, onclick: press, onkeydown: (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); press(); } } } : {}) },
      t.slice(0, cut).join(""), h("span", { class: "last" }, t.slice(cut).join(""), i < 0 ? null : h("sup", { class: lead ? "on" : "" }, String(i + 1)))); });
  function part(list, s) {
    const say0 = h("p", { class: "auto-say" }), next = button("primary", { onclick: () => go(at + 1) }, "Next"), why = h("span", { class: "small wizard-why" }), under = h("div"); let ch = null;
    const light = () => { fill(say0, words(list)); const g = gaps(s), wrong = body.querySelector("[aria-invalid]"); next.disabled = g.length > 0 || !!wrong; why.textContent = g.length ? `Required: ${g.map((k) => bps[a.path][k].n).join(", ")}` : wrong ? `Invalid value: ${wrong.getAttribute("aria-label")}` : "";
      const k = devKey(a), twice = s.t === "Devices" && k ? others(p).map((o) => [o, arr(val(o, k)).filter((id) => arr(val(a, k)).includes(id))]).filter(([, l]) => l.length) : [];
      fill(under, twice.map(([o, l]) => note("warn", `Already Monitored: ${o.n}`, h("p", {}, l.map(nameOf).join(", "))))); ch?.draw(); };
    const again = () => { const folds = body.querySelector("details")?.open ?? true, y = dlg.scrollTop; refit(); part(steps(), steps()[at]); const d = body.querySelector("details"); if (d) d.open = folds; dlg.scrollTop = y; };
    const field = (k) => { const f = settingField(a, k, light, again), l = offered(a, k); if (bps[a.path][k].t === "number" && open0().includes(k)) f.querySelector("input").value = ""; if (!l.length) return f;
      const many = bps[a.path][k].m || Array.isArray(bps[a.path][k].d), now = arr(val(a, k));
      f.append(h("div", { class: "wizard-offers" }, l.map((v) => pillButton({ class: "pill-btn" + (now.includes(v) ? " on" : ""), "aria-pressed": String(now.includes(v)), onclick: () => { put(a, k, many ? (now.includes(v) ? now.filter((x) => x !== v) : [...now, v]) : v); again(); } }, v)))); return f; };
    const same = others(p), ids = arr(val(a, devKey(a))).filter((id) => ents[id]?.s);
    const now = s.t === "Conditions" && ids.length ? h("p", { class: "muted small" }, `Current: ${ids.slice(0, 4).map((id) => `${nameOf(id)} ${ents[id].s}${ents[id].u || ""}`).join(" · ")}${ids.length > 4 ? ` and ${ids.length - 4} more` : ""}`) : null;
    ch = s.t === "Conditions" ? chart(a, () => again()) : null;
    fill(body, rail(list), title(s.t === "Devices" ? "Select Devices" : s.t === "Conditions" ? "Define Conditions" : s.t === "Report" ? "Define Report Entry" : "Define Notification"), say0,
      at === 1 && p.whole && same.length ? note("warn", `Already in Use: ${same.map((o) => o.n).join(", ")}`, h("p", {}, "It covers the whole villa: a second automation repeats its notifications."), button("", { onclick: () => { dlg.close(); open(same[0].id); } }, `Open ${same[0].n}`)) : null,
      at === 1 && same.length ? h("div", { class: "auto-set" }, h("div", { class: "set" }, h("div", { class: "set-name" }, h("span", { class: "with-info" }, "Copy Settings From", infoButton("Copy Settings From", "Settings of an existing automation with the same purpose, used as initial values. Devices and sensors are not copied."))), h("div", { class: "set-ctl" }, dropdown([["", "None (default values)"], ...same.map((x) => [x.id, x.n])], from, async (v) => { if (entered() === first0 || await ask({ title: "Replace Settings?", text: "The entered settings will be replaced. The selected devices are retained.", ok: "Replace", danger: true })) start(v); draw(); }, "Copy Settings From")))) : null,
      h("div", { class: "auto-set" }, s.main.map(field)), under, now, ch?.node,
      s.rest.length ? folded("Default Values", `(${s.rest.length})`, true, h("div", { class: "auto-set" }, s.rest.map((k) => settingField(a, k, light, again)))) : null,
      foot(why, button("", { onclick: () => go(at - 1) }, "Back"), next));
    light();
  }
  function confirm(list) {
    const free = (n) => !autos.some((x) => x.path === p.path && x.n === n);
    if (!typed) { const base = slug(nameOf(arr(val(a, devKey(a)))[0] || "") || p.title) || "automation"; let n = base, i = 2; while (!free(n)) n = `${base}_${i++}`; a.n = n; }
    const why = h("span", { class: "small wizard-why" }), ok = button("primary", { onclick: () => finish(false) }, "Create Automation"), all = button("", { onclick: () => finish(true) }, "Edit All Settings");
    const name = h("input", { type: "text", spellcheck: "false", autocomplete: "off", value: a.n, "aria-label": "Name", oninput: () => { typed = true; a.n = slug(name.value); check(); }, onchange: () => { name.value = a.n; check(); } });
    // typed as it is said ("Test page"), saved as the villa's system writes it (owner, 2027-01-02)
    const as = h("div", { class: "muted small saved-as" });
    const check = () => { as.textContent = a.n && a.n !== name.value ? `Saved as: ${a.n}` : ""; const miss = open0(); why.textContent = !a.n ? "Required: Name" : !free(a.n) ? "Name already in use." : miss.length ? `Required: ${miss.map((k) => bps[a.path][k].n).join(", ")}` : ""; ok.disabled = !!why.textContent; all.disabled = !!why.textContent && !miss.length; };
    const line = (l, t, ctl) => h("div", { class: "set full" }, h("div", { class: "set-name" }, h("span", { class: "with-info" }, l, t ? infoButton(l, t) : null)), h("div", { class: "set-ctl" }, ctl));
    fill(body, rail(list), title("Confirm Automation"), h("p", { class: "auto-say" }, words(list)),
      line("Name", "Displayed in the automation list. Capital letters and spaces are converted: \"Test page\" is saved as test_page.", h("div", {}, name, as)), settingField(a, "description", () => {}, () => {}),
      h("p", { class: "muted small" }, `Purpose: ${p.title}. Blueprint: ${p.b}. The automation is active after creation.`),
      foot(why, button("", { onclick: () => go(at - 1) }, "Back"), all, ok));
    check();
  }
  // `later`: on the page, not saved yet, with every setting; else saved at once, unless other changes wait: then all are reviewed
  function finish(later) {
    const waiting = unsaved() > 0; a.alias = `${p.b}---${a.n} [package]`; add(a);
    if (later) { dlg.close(); return open(a.id); }
    if (waiting) { dlg.close(); open(a.id); return review(); }
    busy = true; save(dlg, body, []);
  }
  function draw() { const list = steps(); at = Math.min(at, list.length - 1); if (!at) purpose(list); else if (at === list.length - 1) confirm(list); else part(list, list[at]); }
  draw();
}
