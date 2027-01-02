// VESTA Agent page — the Automations tab: the villa's package automations, their settings read and changed in the
// package file (vesta_agent/package_automations.py; owner, 2027-01-02). The agent reads and writes, this page shows.
import { api, ask, button, card, cardWith, chip, counted, DASH, dropdown, figures, fill, floating, folded, follow, group, h, infoButton, loading, none, note, page, paged, pillButton, placed, plural, popup, problemsBox, reasons, searchBox, segmented, setBar, svg, tabbed, toast, toggle, $view, where } from "./core.js";
import { lines } from "./yaml.js";
import { create } from "./automations_create.js";

let D = null, autos = [], bps = {}, secs = {}, ents = {}, by = {};
let edits = {}, sel = null, SEARCH = "", SHOW = "all", bpSel = null, openOnPhone = false, READINGS = {};
const J = JSON.stringify, same = (a, b) => J(a ?? null) === J(b ?? null);

// what the agent answered, whole or (after a save) the automations alone
function take(d) {
  if (d.bps) { D = d; ({ bps, secs, ents } = d); READINGS = {}; }
  autos = [...d.autos, ...(d.drop ? [] : fresh())]; by = Object.fromEntries(autos.map((a) => [a.id, a])); COMMON = commonOf();
  if (!by[sel]) sel = (autos.find((a) => a.on) || autos[0])?.id ?? null;
  if (!autos.some((a) => a.path === bpSel)) bpSel = by[sel]?.path ?? null;
}
const agent = async (what, body, onStep) => follow(await api("POST", `api/automations/${what}`, body || {}), onStep);

// ---- values: a pending change, else what is saved, else the blueprint's default
// (an edit of null takes the setting out of the file)
const inFile = (a, k) => (k === "description" ? a.d : a.i[k]) ?? undefined;
const val = (a, k) => { const v = k in (edits[a.id] || {}) ? edits[a.id][k] ?? undefined : inFile(a, k); return v === undefined ? bps[a.path][k]?.d ?? undefined : v; };
const before = (a, k) => { const v = inFile(a, k); return v === undefined ? bps[a.path][k]?.d ?? undefined : v; };
const changed = (a, k) => k in (edits[a.id] || {});
// a new automation, on the page only until it is saved: its settings are written straight into it, not kept as changes
const fresh = () => autos.filter((a) => a.fresh);
const count = () => fresh().length + Object.values(edits).reduce((n, e) => n + Object.keys(e).length, 0);
function put(a, k, v) {
  if (a.fresh) { if (k === "description") a.d = v || ""; else if (v === null) delete a.i[k]; else a.i[k] = v; return bar(); }
  const e = (edits[a.id] ??= {});
  if (same(v, before(a, k)) || (v === null && inFile(a, k) === undefined)) delete e[k]; else e[k] = v;
  if (!Object.keys(e).length) delete edits[a.id];
  bar();
}
const arr = (v) => (v === null || v === undefined || v === "" ? [] : [].concat(v));

// ---- durations, joined as the page writes them: "1h 30min"
const SEC = { d: 86400, h: 3600, min: 60, s: 1 }, KEY = { d: "days", h: "hours", min: "minutes", s: "seconds" };
const secsOf = (v) => (v && typeof v === "object" ? Object.entries(KEY).reduce((n, [u, k]) => n + (v[k] || 0) * SEC[u], 0) : 0);
const words = (n) => { const o = []; for (const u of ["d", "h", "min", "s"]) { const q = Math.floor(n / SEC[u]); if (q) { o.push(q + u); n -= q * SEC[u]; } } return o.join(" ") || "0s"; };
const parts = (n, like) => { const o = {}; for (const u of ["d", "h", "min", "s"]) { if (u === "d" && !(like && "days" in like)) continue; o[KEY[u]] = Math.floor(n / SEC[u]); n -= o[KEY[u]] * SEC[u]; } return o; };
function readDuration(t) {
  const s = t.trim().toLowerCase(); if (s === "0") return 0;
  const m = [...s.matchAll(/(\d+)\s*(days?|d|hours?|h|minutes?|mins?|min|m|seconds?|secs?|s)(?![a-z])/g)];
  if (!m.length || s.replace(/(\d+)\s*(days?|d|hours?|h|minutes?|mins?|min|m|seconds?|secs?|s)(?![a-z])/g, "").trim()) return null;
  return m.reduce((n, [, q, u]) => n + q * SEC[u[0] === "m" ? "min" : u[0]], 0);
}
const nextDuration = (n, dir) => { const st = (x) => (x < 60 ? 5 : x < 600 ? 60 : x < 3600 ? 300 : x < 21600 ? 1800 : 3600); return Math.max(0, n + dir * st(dir < 0 ? n - 1 : n)); };
const stepOf = (v) => 10 ** Math.max(0, Math.floor(Math.log10(Math.max(1, Math.abs(v)))) - 1);
const nextNumber = (v, dir) => { const st = stepOf(v); return dir > 0 ? Math.floor(v / st + 1e-9) * st + st : Math.ceil(v / st - 1e-9) * st - st; };

// ---- names
// a light or a fan is often named by its place on the switch ("Light Top"): its room says which
const nameOf = (id) => { const e = ents[id]; return !e ? id : e.a && /^(light|fan)\./.test(id) && !e.n.includes(e.a) ? `${e.n} (${e.a})` : e.n; };
const shortNames = (a, id) => (val(a, "device_names") || {})[id] || nameOf(id);
// what an automation watches, for its line in the list
const DEVKEYS = ["watched_entities", "critical_entities", "load_entities", "trigger_entities", "power_sensor", "device"];
const devKey = (a) => DEVKEYS.find((k) => arr(val(a, k)).length);
const missing = (a) => Object.keys(bps[a.path]).filter((k) => bps[a.path][k].t === "entity").flatMap((k) => arr(val(a, k))).filter((id) => ents[id]?.miss);
// a thermostat gives its set temperature no unit
const unitAt = (id) => ents[id]?.u || (/^climate\./.test(id || "") ? "°" : "");
const unitOf = (a, k) => (/threshold|^mains_limit|clear_margin/.test(k) ? bps[a.path][k].u || unitAt(arr(val(a, devKey(a)))[0]) || "" : bps[a.path][k].u || "");
const glue = (u) => ({ minutes: "min", hours: "h", degrees: "°" })[u] ?? (["days", "MiB"].includes(u) ? ` ${u}` : u);
const DAYS = { 0: "every day", 1: "Monday", 2: "Tuesday", 3: "Wednesday", 4: "Thursday", 5: "Friday", 6: "Saturday", 7: "Sunday", mon: "Monday", tue: "Tuesday", wed: "Wednesday", thu: "Thursday", fri: "Friday", sat: "Saturday", sun: "Sunday" };
const label = (a, k, v) => (bps[a.path][k].o.find((o) => o[0] === String(v)) || [null, String(v ?? DASH)])[1];
const prio = (a) => { const p = val(a, "vesta_priority"); return p === "follow" ? "Follow" : p || null; };

// ---- a common setting: two automations or more have it, and every one holds the same value. Read once, from the files.
// A device one is LOCKED (one automation alone with another "Villa empty" would disagree with all the others); a number or a
// delay stays open, and the review says who still has the old value.
let COMMON = {};
function commonOf() {
  const seen = {};
  autos.filter((a) => !a.fresh).forEach((a) => Object.entries(bps[a.path]).forEach(([k, f]) => { const v = inFile(a, k) ?? f.d; if (arr(v).length) (seen[`${k}:${f.t}`] ??= []).push([a, J(Array.isArray(v) ? [...v].sort() : f.t === "duration" ? secsOf(v) : [v])]); }));
  return Object.fromEntries(Object.entries(seen).filter(([, l]) => l.length > 1 && new Set(l.map((x) => x[1])).size === 1).map(([k, l]) => [k, l.map((x) => x[0])]));
}
const common = (a, k) => COMMON[`${k}:${bps[a.path][k]?.t}`];
const locked = (a, k) => ["entity", "device", "area"].includes(bps[a.path][k]?.t) && !!common(a, k) && arr(val(a, k)).length > 0;
const left = (a, k) => (["number", "duration"].includes(bps[a.path][k]?.t) ? (common(a, k) || []).filter((o) => o.id !== a.id && !same(val(o, k), val(a, k))) : []);
// ---- every (i) of this page is ONE paragraph, a bold word where a part begins: never a list or an empty line.
// A blueprint's own words on a setting, without what is wrong on this page: a dated note, the blueprint's screen ("the section
// below"), the modes that do not use it (the setting is hidden then), and, locked, how to empty it.
const helpOf = (f, lock) => (f.h || "").replace(/\s*\(owner, \d{4}-\d\d-\d\d[^)]*\)/g, "").replaceAll("the VESTA UI", "VESTA").split(/(?<=\.)\s+/)
  .filter((t) => !/section below|modes? ignores? it|^Not used by/i.test(t) && !(lock && /\b(leave|left)\b.*\bempty\b/i.test(t))).join(" ");
const tip = (...kids) => h("div", { class: "auto-tip" }, kids);
// a locked setting's: the name to look for in the package files, then its devices, each a link where the villa's system has its page
function lockedTip(a, k) {
  const n = common(a, k).length, ids = arr(val(a, k)), help = helpOf(bps[a.path][k], true);
  return tip(help ? `${help} ` : null, h("b", {}, "Locked:"), ` value shared by ${n} automations. To replace the device, edit `, h("code", {}, k), " in the package files. ",
    h("b", {}, ids.length > 1 ? "Devices:" : "Device:"), " ", ids.flatMap((id, i) => [i ? ", " : null, ents[id]?.dev
      ? h("a", { href: `/config/devices/device/${encodeURIComponent(ents[id].dev)}`, target: "_top", class: "link" }, h("code", {}, id))
      : [h("code", {}, id), " (defined in a package file)"]]), ".");
}

// a value in words, as the sentence and the lists say it
function say(a, k) {
  const f = bps[a.path][k], v = val(a, k);
  if (f.t === "duration") return secsOf(v) || k !== "confirm_for" ? words(secsOf(v)) : "without delay";
  if (f.t === "entity") { const l = arr(v); return l.length ? shortNames(a, l[0]) + (l.length > 1 ? ` and ${l.length - 1} more` : "") : "no device selected"; }
  if (f.t === "number") return `${v}${+v === 1 ? glue(unitOf(a, k)).replace(/s$/, "") : glue(unitOf(a, k))}`;
  if (f.t === "time") return String(v).slice(0, 5);
  if (k === "bad_states") return same(arr(v), ["on"]) ? "detected" : arr(v).join(", ") || "in no state defined";
  if (/weekday/.test(k)) return arr(v).map((d) => DAYS[d] || d).join(" and ");
  if (k === "vesta_priority") {
    // "follow" in the blueprint's own words when it means something else ("All channels": the channel test)
    const l = label(a, k, v);
    return v !== "follow" ? v : /VESTA Agent|^follow$/i.test(l) ? "the priority assigned by the VESTA Agent" : l.toLowerCase();
  }
  if (/priority/.test(k)) return label(a, k, v);
  if (f.t === "select") return label(a, k, v).toLowerCase();
  return String(v ?? DASH);
}

// ---- one sentence per blueprint: words, and {setting} where a value sits
const num = (a) => val(a, "alert_mode") === "numeric";
// what is sent: its title, or "it" (a blueprint saved before it had one, or a title left empty: the message is its title)
const sent = (a) => (bps[a.path].alert_label && String(val(a, "alert_label") ?? "").trim() ? "{alert_label}" : "it");
const SAY = {
  critical_condition: (a) => (num(a) ? "When {watched_entities} stays {direction} {threshold}" : "When {watched_entities} is {bad_states}")
    + (secsOf(val(a, "confirm_for")) ? " for {confirm_for}" : " {confirm_for}") + ", send {alert_label} as {vesta_priority}."
    + (num(a) && second(a) ? " At {second_threshold}, escalate to {second_priority}." : "")
    + (val(a, "send_all_clear") ? " Send the all-clear after {clear_for}." : ""),
  critical_schedule: (a) => ({ min_run_frequency: "When {power_sensor} has not run for {max_days_since_run}", schedule: "When {power_sensor} stays below {power_threshold} for {duration_offline} during {expected_schedule}", infra: "When {power_sensor} stays below {power_threshold} for {duration_offline}" })[val(a, "watchdog_mode")] + ", send {alert_label} as {vesta_priority}.",
  critical_device_schedule: () => "Run {device} on {schedule}. When it is off for {off_for} during those hours, send {off_title} as {vesta_priority}.",
  critical_watchdog: () => "When {critical_entities} is offline for {grace_period}, send {alert_label} as {vesta_priority}.",
  critical_battery: () => "{weekday} at {check_time}, when a battery is under {threshold}, send {alert_label} as {vesta_priority}.",
  critical_system: () => "When the villa's system restarts, wait at most {settle_delay}, then send {alert_label} as {vesta_priority}.",
  critical_presence_guard: (a) => "While the villa is empty, when {trigger_entities} detects presence, send {alert_label} as {vesta_priority}." + (counts(a, "clear_for") ? " Close the visit after {clear_for}." : ""),
  roi_condition: (a) => ({ state: "When {watched_entities} is {undesired_state}", numeric: "When {watched_entities} is set {numeric_direction} {numeric_threshold}", sun: val(a, "sun_after") ? "When {watched_entities} is on after sunrise" : "When {watched_entities} is on in daylight", time_window: "When {watched_entities} is on or open from {window_after} to {window_before}" })[val(a, "mode")] + " for {min_duration}, add it to the report under {report_bucket}.",
  roi_idle_load: () => "When {load_entities} runs for {min_duration} while {occupancy_entities} detects no presence, add it to the report under {report_bucket}.",
  roi_runtime_cap: (a) => "When {load_entities} runs for {max_runtime} without a break, send " + sent(a) + " as {vesta_priority}.",
  roi_schedule_overrun: () => "When {power_sensor} stays above {power_threshold} for {min_duration} outside {schedule_entity}, add it to the report under {report_bucket}.",
  roi_vacancy_waste: (a) => "When {load_entities} runs for {min_duration} while the villa is empty, add it to the report. From {push_watts_threshold}, send " + sent(a) + " as {vesta_priority}.",
  audit_config_integrity: (a) => "Every day at {scan_time}, when a critical automation is off, send " + sent(a) + " as {vesta_priority}.",
  audit_coverage: (a) => "On day {digest_day} of the chosen months at {digest_time}, send " + (sent(a) === "it" ? "the known gaps" : sent(a)) + " as {vesta_priority}.",
  audit_notification_path: (a) => "On {test_weekday} at {test_time}, send " + (sent(a) === "it" ? "a test message" : sent(a)) + (val(a, "vesta_priority") === "follow" ? " to" : " as") + " {vesta_priority}.",
  audit_registry_hygiene: () => "On {scan_weekday} at {scan_time}, when {watched_entities} is in the wrong room, send {alert_label} as {vesta_priority}.",
};
const second = (a) => val(a, "second_priority") && val(a, "second_priority") !== "none";
// one device "stays", several "stay"
const MANY = { stays: "stay", is: "are", runs: "run", has: "have", detects: "detect" };
// a blueprint with no sentence written yet: the automation's own description
const spoken = (a) => (SAY[a.b] ? SAY[a.b](a) : String(val(a, "description") || a.n)).replace(/\{(\w+)\} (stays|is|runs|has|detects)\b/g, (m, k, w) => (bps[a.path][k]?.t === "entity" && arr(val(a, k)).length > 1 ? `{${k}} ${MANY[w]}` : m));
const sentence = (a, draw) => spoken(a).split(/(\{\w+\})/).filter(Boolean).map((p) => (p[0] === "{" ? draw(p.slice(1, -1)) : p));
// the list's short line: what triggers it
function short(a) {
  const s = spoken(a).split(/, (send|add|raise|then)/)[0].replace(/^(When|While the villa is empty, when) /, "");
  const line = s.replace(/\{(\w+)\}/g, (_, k) => say(a, k)).split(". When")[0];
  return line[0].toUpperCase() + line.slice(1);
}

// ---- which settings apply: a setting that depends on another, and the values of the other for which its blueprint reads it.
// It then stands in its own section, filled or not; otherwise it is not on the page at all (owner, 2027-01-02)
const is = (...l) => (v) => l.includes(v), filled = (v) => arr(v).filter(Boolean).length > 0;
const WHEN = {
  critical_condition: [["alert_mode", is("state"), "bad_states"], ["alert_mode", is("numeric"), "direction threshold clear_margin second_priority"], ["second_priority", (v) => !!v && v !== "none", "second_threshold second_label"]],
  critical_schedule: [["watchdog_mode", is("schedule"), "expected_schedule"], ["watchdog_mode", is("min_run_frequency"), "last_run_tracker max_days_since_run check_time"], ["watchdog_mode", is("infra", "schedule"), "duration_offline"]],
  critical_device_schedule: [["keep_off", Boolean, "night_title night_running_title night_failed_title meters running_above"]],
  critical_presence_guard: [["raise_as", is("visit"), "clear_for confirmation_window night_only_entities seen_in drill vesta_wait"], ["seen_in", filled, "seen_in_night seen_in_label"],
    ["send_photo", Boolean, "camera_main photo_mode"], ["photo_mode", is("fixed"), "photo_delay"]],
  roi_condition: [["mode", is("state"), "undesired_state"], ["mode", is("numeric"), "numeric_attribute numeric_threshold numeric_direction"], ["mode", is("sun"), "sun_after"], ["sun_after", (v) => !v, "sun_elevation"],
    ["mode", is("time_window"), "window_after window_before"], ["only_while_entity", filled, "only_while_attribute only_while_state"]],
  roi_runtime_cap: [["detection_mode", is("power_sensor"), "power_threshold"], ["detection_mode", is("switch_like", "climate", "media_player"), "reporting_power_sensor"]],
};
const needs = (a, k) => (WHEN[a.b] || []).find(([, , ks]) => ks.split(" ").includes(k));
function counts(a, k) {
  if (a.fresh && k === "device_names" && !arr(val(a, "watched_entities")).length) return false;
  const w = needs(a, k); return !w || (counts(a, w[0]) && w[1](val(a, w[0]))); }
const steers = (a, k) => (WHEN[a.b] || []).some(([on]) => on === k);      // changing it changes which settings apply
const MODES = ["alert_mode", "watchdog_mode", "mode", "detection_mode", "second_priority", "keep_off", "send_all_clear", "raise_as"];
// in its section; the others, never filled in and applying whatever the mode, fold under "Default Values"
const own = (a, k) => a.fresh || inFile(a, k) !== undefined || changed(a, k) || MODES.includes(k) || first(a, k) > 0 || !!needs(a, k);

// without a value its automation can never act: required by its blueprint, or said so in the blueprint's words
const NEEDED = ["bad_states", "undesired_state", "expected_schedule", "last_run_tracker", "schedule_entity"];
const must = (a, k) => bps[a.path][k].req || NEEDED.includes(k) || (DEVKEYS.includes(k) && !/optional/i.test(bps[a.path][k].n));
const lacking = (a) => Object.keys(bps[a.path]).filter((k) => counts(a, k) && !filled(val(a, k)) && must(a, k));
// of an automation already in the file: only what this edit emptied, or what the mode just chosen asks for
const gapsOf = (a) => lacking(a).filter((k) => a.fresh || changed(a, k) || (needs(a, k) && changed(a, needs(a, k)[0])));

// ---- what each setting is for: one order for every blueprint
const GROUPS = [["Monitored Devices", (k, f) => ["entity", "device", "area"].includes(f.t) && !["villa_empty_entity"].includes(k) || k === "device_names"],
  ["Trigger Conditions", (k, f) => /mode$|direction|threshold|margin|confirm|duration|grace|states?$|runtime|days_since|time$|weekday|month|digest_day|window|sun_|off_for|only_while|limit|above|attribute|raise_as|night_only/.test(k) && !/clear|second_(priority|label)|photo|^seen/.test(k)],
  ["Notification", (k) => /priority|label|title|photo|notification|bucket|report|rule_id|watts|gap_/.test(k)],
  ["All-Clear", (k) => /clear|repeat/.test(k)], ["Additional Parameters", () => true]];
// Priority and Alert Title, at one place on every automation that has them: first under Notification, top right, also while they
// hold their blueprint's default (owner, 2027-01-02: they stood under "Default Values" on some)
const first = (a, k) => ["Priority", "Alert Title"].indexOf(bps[a.path][k].n) + 1;      // 0: neither; by the name on the screen, its key differs
function grouped(a) {
  const keys = secs[a.path].flatMap(([, ks]) => ks).filter((k) => bps[a.path][k] && counts(a, k)), out = GROUPS.map(([t]) => [t, []]);
  keys.forEach((k) => out[GROUPS.findIndex(([, is]) => is(k, bps[a.path][k]))][1].push(k));
  const n = out.find(([t]) => t === "Notification"); n[1].sort((x, y) => (first(a, x) || 9) - (first(a, y) || 9));
  return out.filter(([, ks]) => ks.length);
}

// ---- the controls
// ⚠️ WHAT IS TYPED COUNTS AS IT IS TYPED (owner, 2027-01-02: "i can't press Next"): `live` takes each letter and redraws what
// follows from it, never the field itself; an entry not valid yet is said only once the field is left (`after`)
// An entry not valid leaves the value as it was when the field was entered, never a half of it ("1h 30" kept 1h)
function holder(a, k, input) {
  let was = null; const hold = () => { const v = a.fresh && !(k in a.i) ? null : val(a, k) ?? null; was = () => put(a, k, v); };
  return { hold, take: (ok) => { if (!ok) was?.(); if (ok) input().removeAttribute("aria-invalid"); else input().setAttribute("aria-invalid", "true"); return ok; } };
}
function stepper(a, k, after, live) {
  const f = bps[a.path][k], dur = f.t === "duration";
  const text = () => (dur ? words(secsOf(val(a, k))) : `${val(a, k) ?? ""}${glue(unitOf(a, k))}`);
  const inp = h("input", { type: "text", value: text(), onfocus: () => { inp.select(); held.hold(); }, "aria-label": f.n, autocomplete: "off",
    oninput: () => { held.take(write(a, k, dur ? inp.value : bare(inp.value))); live(); },
    onchange: () => { if (!held.take(write(a, k, dur ? inp.value : bare(inp.value)))) after(bounds(a, k)); else { inp.value = text(); after(); } },
    onkeydown: (e) => { if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); move(e.key === "ArrowUp" ? 1 : -1); } else if (e.key === "Enter") inp.blur(); } });
  const held = holder(a, k, () => inp);
  const move = (dir) => { const v = dur ? words(nextDuration(secsOf(val(a, k)), dir)) : String(nextNumber(+val(a, k) || 0, dir)); if (held.take(write(a, k, v))) { inp.value = text(); after(); } };
  const box = h("div", { class: "step" }, h("button", { type: "button", "aria-label": `${f.n}: less`, onclick: () => move(-1) }, "−"),
    inp, h("button", { type: "button", "aria-label": `${f.n}: more`, onclick: () => move(1) }, "+"));
  box.refresh = () => { held.take(true); inp.value = text(); };
  return box;
}
const readTime = (t) => (/^([01]?\d|2[0-3]):[0-5]\d$/.test(t.trim()) ? t.trim().padStart(5, "0") + ":00" : null);
const bare = (t) => t.trim().replace(/[^\d.,]+$/, "");        // "6200W" → "6200"
function write(a, k, t) {
  const f = bps[a.path][k];
  if (f.t === "duration") { const n = readDuration(t); if (n === null) return false; put(a, k, n === secsOf(before(a, k)) ? before(a, k) : parts(n, before(a, k))); return true; }
  const n = Number(String(t).replace(",", ".")); if (t === "" || !Number.isFinite(n) || (f.lo !== null && n < f.lo) || (f.hi !== null && n > f.hi)) return false;
  put(a, k, +n.toFixed(2)); return true;
}
const bounds = (a, k) => (bps[a.path][k].t === "duration" ? "Invalid duration. Format: 30s, 10min, 1h 30min" : `Invalid value. Permitted range: ${bps[a.path][k].lo ?? "no minimum"} to ${bps[a.path][k].hi ?? "no maximum"}`);

// the device picker: the page's own look and list (rules.js picker)
function picker(a, k, after) {
  const f = bps[a.path][k], one = !f.m, box = h("div", { class: "picker" }), shown = h("button", { type: "button", class: "picker-box", "aria-haspopup": "listbox", "aria-label": f.n });
  const search = h("input", { type: "search", placeholder: "Search by Name, Room or ID", "aria-label": "Search devices" }), list = h("div", { class: "picker-list", role: "listbox" });
  const panel = h("div", { class: "picker-panel" }, search, list);
  let float = null;
  const draw = () => { const cur = arr(val(a, k)); fill(shown, cur.length ? h("span", { class: "picker-chosen" }, cur.map((id) => chip(nameOf(id), ents[id] && !ents[id].miss ? "" : "alert", id))) : none(one ? "Select Device" : "Select Devices"), h("span", { class: "caret" }, "▾")); };
  const rows = () => {
    const cur = arr(val(a, k)), q = search.value.trim().toLowerCase();
    const found = Object.entries(ents).filter(([id, e]) => cur.includes(id) || (!e.miss && !D.sirens.includes(id) && (!f.dom || [].concat(f.dom).includes(id.split(".")[0])))).filter(([id, e]) => `${e.n} ${e.a || ""} ${id}`.toLowerCase().includes(q)).sort((x, y) => cur.includes(y[0]) - cur.includes(x[0]) || x[1].n.localeCompare(y[1].n)), pool = found.slice(0, 100);
    // a setting of one device that may stay empty ("Leave it empty to …") has a None line
    const clear = one && !f.req && !f.d && /\bempty\b/i.test(f.h || "") && !/required/i.test(f.h) && !q ? h("div", { class: "picker-row" + (cur.length ? "" : " on"), role: "option", "aria-selected": String(!cur.length), onclick: () => { put(a, k, null); draw(); after(); float?.close(); } },
      h("input", { type: "radio", checked: !cur.length, tabindex: -1 }), h("span", { class: "picker-text" }, h("b", {}, "None"))) : null;
    fill(list, clear, pool.length ? pool.map(([id, e]) => h("div", { class: "picker-row" + (cur.includes(id) ? " on" : ""), role: "option", "aria-selected": String(cur.includes(id)), onclick: () => {
      const now = arr(val(a, k)); put(a, k, one ? id : now.includes(id) ? now.filter((x) => x !== id) : [...now, id]); draw(); after(); if (one) float?.close(); else rows(); } },
      h("input", { type: one ? "radio" : "checkbox", checked: cur.includes(id), tabindex: -1 }), h("span", { class: "picker-text" }, h("b", {}, e.miss ? id : e.n), h("small", {}, e.miss ? "Not found in the villa's system" : [e.a, e.s && e.s + (e.u || ""), id].filter(Boolean).join(" · "))))) : none("No Matching Devices", "p"),
      found.length > pool.length ? h("p", { class: "muted small" }, `${pool.length} of ${found.length} devices displayed. Refine the search.`) : null);
  };
  shown.addEventListener("click", () => { if (float) return float.close(); search.value = ""; rows(); float = floating(shown, panel, { width: Math.max(shown.getBoundingClientRect().width, 340), onClose: () => { float = null; shown.setAttribute("aria-expanded", "false"); } }); shown.setAttribute("aria-expanded", "true"); search.focus({ preventScroll: true }); });
  search.addEventListener("input", rows); draw(); box.append(shown); return box;
}

function control(a, k, after, live) {
  const f = k === "description" ? { t: "text", ml: true, n: "Description", o: [] } : bps[a.path][k], v = val(a, k);
  // a choice the file writes as a number stays one: the blueprint compares it as it is written
  const kind = (x) => (f.t === "select" && typeof [].concat(before(a, k))[0] === "number" ? (Array.isArray(x) ? x.map(Number) : Number(x)) : x);
  const set = (x) => { put(a, k, kind(x)); after(); };
  // a field of words: `read` gives its value, or null while it is not one
  const typed = (read, bad) => { let at = null; const held = holder(a, k, () => at), keep = (e) => { at = e.target; const x = read(at.value); if (x !== null) put(a, k, x); return held.take(x !== null); };
    return { onfocus: held.hold, oninput: (e) => { keep(e); live(); }, onchange: (e) => { if (keep(e)) after(); else after(bad); } }; };
  if (f.t === "boolean") return toggle(!!v, set, f.n, { words: null });
  if (f.t === "duration" || f.t === "number") return stepper(a, k, after, live);
  const few = k === "vesta_priority" || k === "second_priority" ? f.o.map(([x, l]) => [x, x === "follow" ? "Follow" : l, x === "follow" ? l : null]) : f.o;
  if (f.t === "select" && !f.m && f.o.some((o) => o[0] === String(v)) && few.map((o) => o[1]).join("").length <= 18) return segmented(few, String(v), set, f.n);
  if (f.t === "select" && !f.m) return dropdown(f.o.some((o) => o[0] === String(v)) ? f.o : [[v ?? "", v ?? DASH], ...f.o], v, set, f.n);
  if (f.t === "select") { const now = new Set(arr(v).map(String)); return h("div", { class: "limit-words" }, f.o.map(([x, l]) => toggle(now.has(x), (on) => { on ? now.add(x) : now.delete(x); set(f.o.map((o) => o[0]).filter((o) => now.has(o))); }, l, { words: l }))); }
  if (f.t === "entity") return picker(a, k, after);
  if (k === "device_names") { const names = { ...(v || {}) }; return h("div", { class: "names" }, arr(val(a, "watched_entities")).map((id) => h("label", {}, h("span", {}, nameOf(id)), h("input", { type: "text", value: names[id] || "", placeholder: "Default name", "aria-label": `Short name of ${nameOf(id)}`, ...typed((x) => { if (x.trim()) names[id] = x.trim(); else delete names[id]; return { ...names }; }) })))); }
  if (f.t === "device") return h("span", {}, plural(arr(v).length, "device", "devices"));
  if (f.t === "time") return h("input", { type: "text", value: String(v ?? "").slice(0, 5), placeholder: "08:00", "aria-label": f.n, ...typed(readTime, "Invalid time. Format: HH:MM") });
  if (f.ml) return h("textarea", { rows: 3, "aria-label": f.n, ...typed((x) => x) }, v || "");
  return h("input", { type: "text", value: f.m ? arr(v).join(", ") : v ?? "", "aria-label": f.n, ...typed((x) => (f.m ? x.split(",").map((y) => y.trim()).filter(Boolean) : x.trim())) });
}

const shownValue = (a, k, v) => { const f = bps[a.path][k]; if (!f) return "the text before"; if (v === undefined || v === null || v === "") return "empty"; if (f.t === "duration") return words(secsOf(v)); if (f.t === "boolean") return v ? "on" : "off"; if (f.t === "entity") return plural(arr(v).length, "device", "devices"); if (f.t === "select" && !f.m) return label(a, k, v); if (typeof v === "object") return "the list before"; return String(v) + (f.t === "number" ? glue(unitOf(a, k)) : ""); };
function settingField(a, k, refresh, redraw) {
  const f = k === "description" ? { n: "Description", t: "text", ml: true } : bps[a.path][k], hint = h("div", { class: "small hint" });
  if (locked(a, k)) return h("div", { class: "set locked", "data-k": k },
    h("div", { class: "set-name" }, h("span", { class: "with-info" }, f.n, infoButton(f.n, () => lockedTip(a, k)))),
    h("div", { class: "set-ctl" }, h("span", { class: "chips" }, arr(val(a, k)).map((id) => chip(nameOf(id), "gray", id)))));
  const tick = (bad) => {
    box.classList.toggle("edited", !bad && changed(a, k)); box.classList.toggle("bad", !!bad);
    fill(hint, bad || (changed(a, k) ? [`Previous value: ${shownValue(a, k, before(a, k))}`, pillButton({ onclick: (e) => { e.preventDefault(); put(a, k, before(a, k)); redraw(); } }, "Revert")] : null));
  };
  const after = (bad) => { tick(typeof bad === "string" ? bad : null); if (MODES.includes(k) || steers(a, k) || DEVKEYS.includes(k)) redraw(); else refresh(); };
  const wide = f.t === "entity" && f.m || f.t === "select" && f.m || k === "device_names" || f.ml || (f.t === "text" && !/rule_id/.test(k));
  const ctl = control(a, k, after, () => { tick(); refresh(); }), box = h("div", { class: "set" + (wide ? " full" : ""), "data-k": k },
    h("div", { class: "set-name" }, h("span", { class: "with-info" }, f.n, helpOf(f) ? infoButton(f.n, helpOf(f)) : null), hint), h("div", { class: "set-ctl" }, ctl));
  box.ctl = ctl; box.tick = tick; tick();
  return box;
}

// ---- the last 24 hours, with the limit on it
const CHART = { critical_condition: (a) => num(a) && { k: "threshold", below: val(a, "direction") === "below", hold: secsOf(val(a, "confirm_for")), ids: arr(val(a, "watched_entities")), two: second(a) ? "second_threshold" : null, clear: secsOf(val(a, "clear_for")), margin: +val(a, "clear_margin") || 0 },
  critical_schedule: (a) => val(a, "watchdog_mode") !== "min_run_frequency" && { k: "power_threshold", below: true, hold: secsOf(val(a, "duration_offline")), ids: arr(val(a, "power_sensor")), scheduled: val(a, "watchdog_mode") === "schedule" } };
// When it would have triggered: every recorded reading, each holding until the next, past the limit for the automation's own
// delay, until its all-clear (decision 7). A reading missing (unavailable) changes nothing. → [[from, to]] in ms
function times(c, lim, rows, end) {
  const bad = (v) => (c.below ? v < lim : v > lim), well = (v) => (c.below ? v >= lim + (c.margin || 0) : v <= lim - (c.margin || 0));
  const out = []; let from = null, good = null, open = false;
  const list = rows.filter((r) => r[1] !== null);
  list.forEach(([t, v], i) => {
    const until = i + 1 < list.length ? list[i + 1][0] : end;
    if (open) {
      if (well(v)) { good ??= t; if (until - good >= (c.clear || 0) * 1000) { out[out.length - 1][1] = good + (c.clear || 0) * 1000; open = false; from = good = null; } } else good = null;
    } else if (bad(v)) { from ??= t; if (until - from >= c.hold * 1000) { open = true; good = null; out.push([from, end]); } } else from = null;
  });
  return out;
}
// the line drawn: each reading holds until the next; at most the lowest and highest of each pixel column, a gap where none
function path(rows, x, y) {
  let d = "", col = null, lo = 0, hi = 0, last = null, on = false;
  const flush = () => { if (col === null) return; d += `${on ? "L" : "M"}${col} ${y(last ?? lo).toFixed(1)}L${col} ${y(lo).toFixed(1)}L${col} ${y(hi).toFixed(1)}L${col} ${y(now).toFixed(1)}`; on = true; last = now; col = null; };
  let now = 0;
  for (const [t, v] of rows) {
    const c = Math.round(x(t));
    if (v === null) { flush(); on = false; last = null; continue; }
    if (c !== col) { flush(); col = c; lo = hi = v; } else { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    now = v;
  }
  flush(); return last === null ? d : `${d}H${Math.round(x(Infinity))}`;
}
// the readings of these sensors, asked once and kept until the page is read again
const readingsOf = (ids) => (READINGS[ids.join()] ??= agent("readings", { ids }).catch((e) => ({ ok: false, error: reasons(e)[0] })));
// the Y axis: round values from under the lowest to over the highest, each with its unit (owner, 2027-01-02: on every chart)
function axisOf(lo, hi, unit) {
  const raw = (hi - lo) / 4 || 1, ten = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 5, 10].find((m) => m * ten >= raw * .999) * ten;
  const from = Math.floor(lo / step + 1e-9), to = Math.ceil(hi / step - 1e-9), digits = Math.max(0, -Math.floor(Math.log10(step) + 1e-9));
  const ticks = Array.from({ length: to - from + 1 }, (_, i) => (from + i) * step), labels = ticks.map((v) => `${v.toFixed(digits)}${unit}`);
  return { ticks, labels, dom: [ticks[0], ticks.at(-1)], width: Math.max(...labels.map((l) => l.length)) * 8.8 + 10 };
}
function chart(a, refreshField) {
  const c = CHART[a.b]?.(a); if (!c) return null;
  const ids = c.ids.filter((id) => ents[id] && !ents[id].miss); if (!ids.length) return null;
  let R0 = null;
  const box = h("div", { class: "chart" }), facts = h("div"), H = 230, u = glue(unitOf(a, c.k)), T = 14, B = 24;
  const keys = h("div", { class: "keys" }, ids.map((id, i) => h("span", {}, h("i", { class: `s${i % 3}` }), shortNames(a, id))));
  let axis = null;
  const draw = () => {
    if (!R0) return;
    const c2 = CHART[a.b](a), W = Math.max(280, box.clientWidth || 600), R = 78, lim = +val(a, c.k), two = c2.two ? +val(a, c2.two) : null;
    const rows = (id) => R0.readings[id] || [];
    let low = Infinity, high = -Infinity; ids.forEach((id) => rows(id).forEach(([, v]) => { if (v !== null) { low = Math.min(low, v); high = Math.max(high, v); } }));
    if (low === Infinity) return fill(box, none("No Records Available", "p"));
    const lo0 = Math.min(low, lim, two ?? lim), hi0 = Math.max(high, lim, two ?? lim), pad = (hi0 - lo0) * .08 || 1;
    axis = drag && axis ? axis : axisOf(lo0 >= 0 ? Math.max(0, lo0 - pad) : lo0 - pad, hi0 + pad, u);
    const L = axis.width, [lo, hi] = axis.dom, x = (t) => L + (Math.min(1, (Math.min(t, R0.end) - R0.start) / (R0.end - R0.start))) * (W - R - L), y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
    const hits = ids.map((id) => times(c2, lim, rows(id), R0.end)), clock = (t) => new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone: D.zone }).format(new Date(t));
    const s = svg("svg", { viewBox: `0 0 ${W} ${H}`, role: "img", "aria-label": `Last ${D.hours} hours, limit ${lim}${u}` });
    axis.ticks.forEach((v, j) => s.append(svg("line", { class: "grid-line", x1: L, x2: W - R, y1: y(v), y2: y(v) }), svg("text", { class: "y-axis", x: L - 8, y: y(v) + 4, "text-anchor": "end" }, axis.labels[j])));
    hits.forEach((hs) => hs.forEach(([f, t]) => s.append(svg("rect", { class: "hit", x: x(f), y: T, width: Math.max(3, x(t) - x(f)), height: H - T - B }))));
    ids.forEach((id, i) => s.append(svg("path", { class: `line s${i % 3}`, d: path(rows(id), x, y) })));
    const marks = W < 480 ? 3 : 5; for (let j = 0; j < marks; j++) { const i = R0.start + j * (R0.end - R0.start) / (marks - 1); s.append(svg("text", { x: x(i), y: H - 6, "text-anchor": j === 0 ? "start" : j === marks - 1 ? "end" : "middle" }, clock(i))); }
    const limit = (k, v, cls) => {
      const yy = Math.min(H - B, Math.max(T, y(v)));
      const g = svg("g", { class: "grip", tabindex: 0, role: "slider", "aria-label": bps[a.path][k].n, "aria-valuenow": v }, svg("rect", { x: W - R + 4, y: yy - 13, width: R - 6, height: 26, rx: 13 }), svg("text", { x: W - R / 2 + 1, y: yy + 4.5, "text-anchor": "middle" }, `${v}${u}`));
      g.addEventListener("pointerdown", (e) => { e.preventDefault(); drag = k;
        const move = (ev) => { const b = box.getBoundingClientRect(), raw = lo + (1 - (ev.clientY - b.top - T) / (H - T - B)) * (hi - lo), st = Math.max(1, stepOf(hi - lo) / 1); if (write(a, k, String(Math.round(Math.min(hi, Math.max(lo, raw)) / st) * st))) { draw(); refreshField(k); } };
        const up = () => { drag = null; removeEventListener("pointermove", move); removeEventListener("pointerup", up); removeEventListener("pointercancel", up); draw(); };
        addEventListener("pointermove", move); addEventListener("pointerup", up); addEventListener("pointercancel", up); });
      g.addEventListener("keydown", (e) => { const d = { ArrowUp: 1, ArrowDown: -1 }[e.key]; if (d) { e.preventDefault(); write(a, k, String(nextNumber(v, d))); draw(); refreshField(k); box.querySelectorAll(".grip")[cls ? 1 : 0]?.focus(); } });
      s.append(svg("line", { class: `limit ${cls}`, x1: L, x2: W - R + 4, y1: yy, y2: yy }), g);
    };
    limit(c.k, lim, ""); if (two !== null) limit(c2.two, two, "two");
    fill(box, s);
    const total = hits.reduce((q, hs) => q + hs.length, 0), peak = c2.below ? low : high;
    fill(facts, figures([c2.scheduled ? null : ["Simulated Triggers", String(total)], [c2.below ? "Minimum Value" : "Maximum Value", `${Math.round(peak)}${u}`]].filter(Boolean)));
  };
  let drag = null;
  fill(box, h("p", { class: "muted" }, "Loading…"));
  readingsOf(ids).then((d) => { if (d.ok) { R0 = d; draw(); } else fill(box, none(`Chart not available: ${d.error}`, "p")); });
  const ro = new ResizeObserver(() => requestAnimationFrame(() => box.isConnected && !drag && draw())); ro.observe(box);
  return { node: group(`Last ${D.hours} Hours`, `${c.below ? "Below" : "Above"} limit for ${words(c.hold)}${c.scheduled ? " during scheduled hours" : ""}. Drag the limit line to simulate another value.`, facts, box, keys), draw };
}

// ---- YAML, as the package file writes it
const scalar = (v) => (typeof v !== "string" ? String(v) : v === "" ? '""' : /^[A-Za-z_][\w ./-]*$/.test(v) && !/^(on|off|yes|no|true|false|null|y|n)$/i.test(v) ? v : J(v));
const yaml = (k, v, p) => (v === undefined || v === null ? [] : Array.isArray(v) ? (v.length ? [`${p}${k}:`, ...v.map((x) => `${p}  - ${scalar(x)}`)] : [`${p}${k}: []`])
  : v && typeof v === "object" ? (Object.keys(v).length ? [`${p}${k}:`, ...Object.entries(v).map(([q, w]) => `${p}  ${q}: ${scalar(w)}`)] : [`${p}${k}: {}`])
  : String(v).includes("\n") ? [`${p}${k}: |-`, ...v.split("\n").map((l) => (l ? `${p}  ${l}` : ""))] : [`${p}${k}: ${scalar(v)}`]);
function diff(o, n) {            // old and new lines of one setting: [mark, line]
  const head = o.length && n.length && o[0] === n[0] ? 1 : 0;
  return [...(head ? [["", o[0]]] : []), ...merge(o.slice(head), n.slice(head))];
}
function merge(o, n) {
  const t = Array.from({ length: o.length + 1 }, () => Array(n.length + 1).fill(0));
  for (let i = o.length - 1; i >= 0; i--) for (let j = n.length - 1; j >= 0; j--) t[i][j] = o[i] === n[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
  const out = []; let i = 0, j = 0;
  while (i < o.length || j < n.length) if (i < o.length && j < n.length && o[i] === n[j]) { out.push(["", o[i++]]); j++; } else if (i < o.length && (j >= n.length || t[i + 1][j] >= t[i][j + 1])) out.push(["del", o[i++]]); else out.push(["add", n[j++]]);
  return out;
}
const asFile = (a, k) => (k in (edits[a.id] || {}) ? edits[a.id][k] : inFile(a, k));
function wholeYaml(a) {
  const d = (k, p) => diff(yaml(k, inFile(a, k), p), yaml(k, asFile(a, k), p));
  const keys = [...new Set([...Object.keys(a.i), ...Object.keys(edits[a.id] || {})])].filter((k) => k !== "description");
  return [["", `- id: "${a.id}"`], ["", `  alias: ${a.alias}`], ...d("description", "  "), ["", "  use_blueprint:"], ["", `    path: ${a.path}`], ["", "    input:"], ...keys.flatMap((k) => d(k, "      "))];
}
const yamlBox = (rows, cls = "") => h("pre", { class: `yaml-view ${cls}` }, rows.map(([m, l]) => h("span", { class: `y-line ${m}` }, lines(l)[0].map((p) => (p.t === "ind" || p.t === "text" || p.t === "val" ? p.v : h("span", { class: `y-${p.t}` }, p.v))))));

// numbers the description still gives after their setting moved
function stale(a) {
  const text = String(val(a, "description"));
  return Object.keys(edits[a.id] || {}).filter((k) => bps[a.path][k] && ["number", "duration"].includes(bps[a.path][k].t)).map((k) => shownValue(a, k, before(a, k))).filter((w) => new RegExp(`(^|[^\\d])${w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\d])`).test(text));
}

// ---- saving: one look at every change, then one save
function bar() {
  const n = count(); page.dirty = n > 0; if (!n) return setBar(null);
  // ⚠️ ONE NEW AUTOMATION AND NOTHING ELSE IS SAVED FROM HERE (owner, 2027-01-02: "I rather expected to see a save button"):
  // its settings are on the page already; a field still missing opens the review, which names it
  const made = fresh(), only = n === 1 && made.length === 1;
  setBar({ label: only ? "Save Automation" : counted("Review Changes", n), save: () => { if (!only || gapsOf(made[0]).length) return review(); const body = h("div"); save(popup("Save in Progress", body), body, []); },
    discard: async () => { if (await ask({ title: "Discard All Changes?", text: [...fresh().map((a) => `${a.n}: new automation`), ...Object.keys(edits).map((id) => `${by[id].n}: ${plural(Object.keys(edits[id]).length, "change", "changes")}`)], ok: "Discard", danger: true })) { edits = {}; page.dirty = false; take({ autos: autos.filter((a) => !a.fresh), drop: true }); draw(); } } });
}
const named = (a, k) => (k === "description" ? "Description" : bps[a.path][k]?.n || k);
function review() {
  const ids = Object.keys(edits), made = fresh(), gaps = [...made, ...ids.map((id) => by[id])].flatMap(gapsOf), body = h("div", { class: "auto-review" }), dlg = popup(counted("Review Changes", count()), body);
  const missed = (a) => gapsOf(a).map((k) => note("alert", `Required Field Missing: ${named(a, k)}`, null, button("", { onclick: () => { dlg.close(); open(a.id, k); } }, "Complete Field")));
  fill(body, made.map((a) => h("div", { class: "review" }, h("h3", {}, a.n, " ", chip("New", "warn")), h("div", { class: "muted small" }, a.file), yamlBox(wholeYaml(a).slice(1).map(([, l]) => ["add", l]), "small-box"), missed(a))),
    ids.map((id) => { const a = by[id], old = stale(a); return h("div", { class: "review" }, h("h3", {}, a.n), h("div", { class: "muted small" }, a.file),
      yamlBox(Object.keys(edits[id]).flatMap((k) => diff(yaml(k, inFile(a, k), ""), yaml(k, edits[id][k], ""))), "small-box"), missed(a),
      old.length ? note("warn", `Description contains the previous value: ${old.join(", ")}`, null, button("", { onclick: () => { dlg.close(); open(id, "description"); } }, "Edit Description")) : null,
      Object.keys(edits[id]).map((k) => { const o = left(a, k); return o.length ? note("warn", `${named(a, k)} remains ${shownValue(o[0], k, val(o[0], k))} in: ${o.map((x) => x.n).join(", ")}`, null, button("", { onclick: () => { o.forEach((x) => put(x, k, val(a, k))); dlg.close(); draw(); review(); } }, o.length > 1 ? counted("Apply to All", o.length) : `Apply to ${o[0].n}`)) : null; })); }),
    made.length ? h("p", {}, made.length > 1 ? "The new automations are active after saving." : "The new automation is active after saving.") : null,
    !ids.length ? null : h("p", {}, `Saving restarts the modified ${ids.length > 1 ? "automations" : "automation"} and resets active delay timers.`),
    h("div", { class: "actions" }, button("primary", { disabled: gaps.length > 0, onclick: () => save(dlg, body, ids) }, "Save")));
}
const STEPS = (n) => ["Reading current file", "Writing changes", counted("Validating automations", n), "Restoring previous version"];
// `del`: the automation deleted, else every change of the page is saved. ⚠️ THE WINDOW STAYS WITH ITS RESULT until it is closed
// by its button (owner, 2027-01-02: "don't close it by itself but show the results")
async function save(dlg, body, ids, del = null) {
  const list = h("ol", { class: "save-steps", "aria-live": "polite" }), head = dlg.querySelector(".popup-head");
  const made = del ? [] : fresh(), steps = STEPS(ids.length + made.length || 1);
  fill(head, h("h2", {}, del ? "Deletion in Progress" : "Save in Progress")); fill(body, list); body.classList.remove("wizard"); dlg.addEventListener("click", (e) => { if (e.target === dlg) e.stopImmediatePropagation(); }, true);
  // only its buttons close it: not Escape, and not a phone's Back, which a page cannot refuse twice: it opens again as it was
  const stay = (e) => { if (e.type !== "keydown" || e.key === "Escape") e.preventDefault(); };
  dlg.addEventListener("cancel", stay); addEventListener("keydown", stay, true);
  dlg.addEventListener("close", () => { if (dlg.dataset.done) removeEventListener("keydown", stay, true); else { document.body.append(dlg); dlg.showModal(); } });
  let was = 0, back = false;
  const show = (at) => { back = at === 3; if (!back) was = at;
    fill(list, (back ? steps : steps.slice(0, 3)).map((t, i) => { const bad = back && i === was, now = i === at, done = i < at && !bad && !(back && i > was);
      return back && i > was && !now ? null : h("li", { class: bad ? "bad" : done ? "done" : now ? "now" : "" }, h("span", { class: "step-mark" }, bad ? "!" : done ? "✓" : ""), t); })); };
  show(0);
  const seen = Object.fromEntries(autos.filter((a) => !a.fresh).map((a) => [a.id, { description: a.d, ...a.i }]));
  let res;
  try { res = await (del ? agent("delete", { id: del.id, seen: { [del.id]: seen[del.id] } }, show) : agent("save", { edits, seen, made: made.map((a) => ({ key: a.id, path: a.path, name: a.n, description: a.d, i: a.i })) }, show)); } catch (e) { res = { ok: false, error: reasons(e)[0] }; }
  // the words of each refusal are taken before the page holds the file as it is now
  const r = res.clash ? { kind: "clash", rows: res.clash.map((c) => ({ ...c, mine: edits[c.id]?.[c.k], edited: c.k in (edits[c.id] || {}) })) }
    : res.ok ? { kind: "saved", del: del?.n, made: made.map((a) => a.n), n: res.saved.length, name: by[res.saved[0]]?.n, kept: res.kept, unlogged: res.unlogged }
    : { kind: "refused", del: del?.n, ...res };
  const at = made.findIndex((a) => a.id === sel);
  if (res.ok && at >= 0) sel = res.made[at];
  if (res.ok && del) delete edits[del.id];
  if (res.autos) take({ ...res, drop: res.ok && !del });
  if (res.ok && !del) edits = {};
  Object.entries(edits).forEach(([id, e]) => { if (!by[id]) delete edits[id]; else Object.keys(e).forEach((k) => put(by[id], k, e[k])); });
  draw();
  // each step as it ended: all done, else the one it stopped at, and whether the version before is back
  const ends = (i) => (res.ok ? "done" : i === 3 ? (res.restored ? "done" : "bad") : i < was ? "done" : i === was ? "bad" : null);
  fill(list, steps.map((t, i) => { const e = i === 3 && !back ? null : ends(i); return e ? h("li", { class: e }, h("span", { class: "step-mark" }, e === "done" ? "✓" : "!"), t) : null; }));
  fill(head, h("h2", {}, res.unknown ? "Result Unknown" : `${del ? "Deletion" : "Save"} ${res.ok ? "Completed" : "Not Completed"}`));
  const { node, actions } = result(r, dlg); body.append(node, h("div", { class: "actions" }, actions));
  dlg.scrollTop = 0; actions.at(-1).focus();
}
// what a save did: its note, and the buttons that close the window
function result(s, dlg) {
  const press = (t, then, cls = "") => button(cls, { onclick: () => { dlg.dataset.done = "1"; dlg.close(); then?.(); } }, t), close = press("Close", null, "primary");
  const openButton = (id, k) => press(`Open ${by[id].n}`, () => open(id, k)), told = (st, title, words, actions = [close]) => ({ node: note(st, title, words), actions });
  const moved = (c) => h("p", {}, h("b", {}, `${by[c.id]?.n}, ${named(by[c.id], c.k)}`), `: ${shownValue(by[c.id], c.k, c.was)} → ${shownValue(by[c.id], c.k, c.now)}`);
  if (s.kind === "saved") return told(s.kept.length ? "warn" : "", s.del ? "Automation Deleted Successfully" : s.made.length && !s.n ? (s.made.length > 1 ? "Automations Created Successfully" : "Automation Created Successfully") : "Changes Saved Successfully",
    h("div", {}, s.kept.length ? [h("p", {}, "Concurrent changes retained:"), s.kept.filter((c) => by[c.id]).map(moved)] : null,
      h("p", {}, `${s.del ? `${s.del} stopped and removed.` : [s.made.length ? `${s.made.join(", ")} active and validated.` : "", s.n ? `${s.n > 1 ? `${s.n} automations` : s.name} restarted and validated.` : ""].filter(Boolean).join(" ")} ${s.unlogged ? "Change Log entry not recorded: reversal not available." : `Reversal: ${where("changes")}.`}`)));
  if (s.kind === "refused") {
    const first = s.invalid?.[0], id = [first?.id || s.refused?.[0]].find((i) => by[i]), after = h("p", {}, `${s.written ? (s.restored ? "Previous version restored. " : "Previous version not restored: verify the package file. ") : ""}${s.del ? "Automation not deleted." : "Unsaved changes retained."}`);
    const why = s.invalid ? s.invalid.map((x) => h("p", {}, `${by[x.id].n}, ${named(by[x.id], x.k)}: ${x.why}`))
      : s.refused ? [h("p", {}, `${s.del ? "Still running after the deletion" : "Not running after the save"}: ${(s.names || s.refused.map((i) => by[i]?.n)).join(", ")}.`), s.why ? h("p", {}, s.why) : null] : h("p", {}, s.error || "No reason provided.");
    return told("alert", s.unknown ? "Save Result Unknown" : s.del ? `Deletion Failed: ${s.del}` : id ? `Save Failed: ${by[id].n} Rejected` : "Save Failed", h("div", {}, why, after), [...(id ? [openButton(id, first?.k)] : []), close]);
  }
  const names = [...new Set(s.rows.map((c) => by[c.id]?.n))].join(", "), mine = s.rows.filter((c) => c.edited && by[c.id]), other = s.rows.filter((c) => !c.edited && by[c.id]);
  const keep = (theirs) => { mine.forEach((c) => put(by[c.id], c.k, theirs ? before(by[c.id], c.k) : c.mine)); draw(); };
  const val1 = (c, v) => shownValue(by[c.id], c.k, v);
  return told("warn", `Save Cancelled: Concurrent Change in ${names}`, h("div", {},
    h("p", {}, mine.length ? "Select the value to retain, then save again." : "The current version is displayed. Entered values are retained: save again to apply."),
    mine.map((c) => h("dl", { class: "clash" }, h("dt", {}, `${by[c.id].n}, ${named(by[c.id], c.k)}`),
      h("dd", {}, h("span", {}, "Original Value"), h("b", {}, val1(c, c.was))), h("dd", {}, h("span", {}, "Current File Value"), h("b", {}, val1(c, c.now))), h("dd", {}, h("span", {}, "Entered Value"), h("b", {}, val1(c, c.mine))))),
    other.map(moved)),
    mine.length ? [press(mine.length > 1 ? "Keep Current Values" : `Keep Current: ${val1(mine[0], mine[0].now)}`, () => keep(true)), press(mine.length > 1 ? "Apply Entered Values" : `Apply Entered: ${val1(mine[0], mine[0].mine)}`, () => keep(false), "primary")] : undefined);
}

// ---- a new automation (automations_create.js) put on the page, not saved yet; and one taken off it
function add(a) {
  autos.push(a); by[a.id] = a; sel = a.id; openOnPhone = true; SHOW = "all"; SEARCH = ""; VIEW = "settings"; bar();
}
// out of the file at once, after one question; a new one not saved yet is only taken off the page
async function remove(a) {
  if (a.fresh) { if (await ask({ title: `Discard ${a.n}?`, text: "The new automation has not been saved.", ok: "Discard", danger: true })) { take({ autos: autos.filter((x) => x !== a), drop: true }); draw(); } return; }
  if (!await ask({ title: `Delete Automation ${a.n}?`, text: `The automation is stopped immediately and removed from ${a.file}. Its open alert is closed. Reversal: ${where("changes")}.`, ok: "Delete Automation", danger: true })) return;
  const body = h("div", { class: "auto-review" }); save(popup("", body), body, [], a);
}

// ---- the list
function listCard(again) {
  const box = h("div", { class: "auto-list" });
  const match = (a) => (SHOW === "all" || (SHOW === "on") === a.on) && `${a.n} ${a.n.replaceAll("_", " ")} ${a.b} ${val(a, "description")} ${missing(a).length ? "not found" : ""} ${DEVKEYS.flatMap((k) => arr(val(a, k))).map((i) => nameOf(i) + " " + i).join(" ")}`.toLowerCase().includes(SEARCH.trim().toLowerCase());
  const item = (a) => h("div", { class: "skill-item" + (a.id === sel ? " on" : "") + (a.on ? "" : " is-off"), "data-id": a.id }, h("button", { type: "button", class: "skill-open", onclick: () => { sel = a.id; openOnPhone = true; placed(sel); again(); } },
    h("span", { class: "skill-name" }, h("b", {}, a.n), a.fresh ? chip("New", "warn") : null, changed1(a) ? chip("Modified", "warn") : null, missing(a).length ? chip("Device Not Found", "warn") : null, a.on ? (prio(a) ? chip(prio(a), "gray") : null) : chip("Inactive", "gray")), h("div", { class: "d" }, short(a))));
  const drawList = () => { const found = autos.filter(match), g = new Map(); found.forEach((a) => g.set(a.path, [...(g.get(a.path) || []), a]));
    const keep = box.scrollTop;
    fill(box, found.length ? [...g].map(([b, l]) => folded(l[0].b, String(l.length), !!SEARCH || l.some((a) => a.on) || l.some((a) => a.id === sel), l.map(item))) : none("No Matching Records", "p")); box.scrollTop = keep; };
  drawList();
  const node = card(null, null,
    searchBox("Search by Name or Device", SEARCH, (t) => { SEARCH = t; drawList(); }), h("div", { class: "toolbar" }, segmented([["all", counted("All", autos.length)], ["on", counted("Active", autos.filter((a) => a.on).length)], ["off", counted("Inactive", autos.filter((a) => !a.on).length)]], SHOW, (v) => { SHOW = v; drawList(); }, "Show")), box);
  return { node, drawList, show: () => { const el = box.querySelector(".skill-item.on"); if (el && box.scrollHeight > box.clientHeight) box.scrollTop = el.offsetTop - box.offsetTop - 80; } };
}
const changed1 = (a) => a.id in edits;

// ---- one automation
let VIEW = "settings";
function pane(a, list, again) {
  const say0 = h("p", { class: "auto-say" }), fields = {}, body = h("div", { class: "auto-set" });
  const drawSay = () => fill(say0, sentence(a, (k) => h("button", { type: "button", class: "setting" + (changed(a, k) ? " edited" : ""), title: bps[a.path][k].n, onclick: () => focusField(k) }, say(a, k))));
  const focusField = (k) => { if (VIEW !== "settings") { VIEW = "settings"; again(k); return; } const f = fields[k]; if (!f) return; const d = f.closest("details"); if (d) d.open = true; f.scrollIntoView({ behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "center" }); f.classList.add("lit"); setTimeout(() => f.classList.remove("lit"), 1800); f.querySelector("input:not([type=checkbox]), .picker-box, textarea, .seg .on")?.focus({ preventScroll: true }); };
  const ch = chart(a, (k) => { fields[k]?.ctl.refresh?.(); fields[k]?.tick?.(); drawSay(); list.drawList(); });
  const refresh = () => { drawSay(); ch?.draw(); list.drawList(); };
  drawSay();
  const lost = missing(a);
  if (VIEW === "yaml") fill(body, h("p", { class: "muted" }, a.file), h("div", { class: "file-view pad-y" }, yamlBox(wholeYaml(a))));
  else {
    const mk = (k) => (fields[k] = settingField(a, k, refresh, () => again()));
    const gs = grouped(a), rest = gs.flatMap(([, ks]) => ks.filter((k) => !own(a, k)));
    const part = ([t, ks]) => { const l = ks.filter((k) => own(a, k)); return l.length ? group(t, null, l.map(mk)) : null; };
    const left = gs.filter(([t]) => /Monitored|Trigger/.test(t)), right = gs.filter((g) => !left.includes(g));
    fill(body, h("div", { class: "auto-cols" }, h("div", {}, left.map(part)), h("div", {}, right.map(part), group("General Information", null, mk("description")))),
      rest.length ? folded("Default Values", `(${rest.length})`, false, h("div", { class: "auto-cols" }, h("div", {}, rest.filter((_, i) => i % 2 === 0).map(mk)), h("div", {}, rest.filter((_, i) => i % 2).map(mk)))) : null);
  }
  const status = h("span", { class: "chips" }, a.fresh ? chip("New", "warn") : chip(a.on ? "Active" : "Inactive", a.on ? "" : "gray"));
  const node = h("div", {}, h("div", { class: "back-to-list-wrap" }, h("button", { type: "button", class: "btn back-to-list", onclick: () => { openOnPhone = false; again(); } }, "‹ Automation List")),
    lost.length ? note("warn", `${plural(lost.length, "device", "devices")} not found in the villa's system`, h("div", { class: "muted" }, lost.join(", "))) : null,
    cardWith(status, a.n, `Blueprint: ${a.b}. Select a value to edit the corresponding field.`, say0, ch?.node),
    cardWith(segmented([["settings", "Form"], ["yaml", "YAML"]], VIEW, (v) => { VIEW = v; again(); }, "View"), "Configuration", "Parameters applicable to this automation.", body,
      h("div", { class: "actions" }, button("danger push-right", { onclick: () => remove(a) }, a.fresh ? "Discard Automation" : "Delete Automation"))));
  return { node, focusField };
}
let view = null;
function one() {
  const box = h("div", { class: "skills" + (openOnPhone ? " has-open" : "") }), side = h("div", { class: "skills-side" }), right = h("div", { class: "skill-pane" });
  const again = (focus) => {
    const openFolds = [...right.querySelectorAll("details")].map((d) => d.open), was = right.dataset.id, y = scrollY;
    box.classList.toggle("has-open", openOnPhone); list.drawList(); const p = pane(by[sel], list, again); fill(right, p.node); right.dataset.id = sel; bar();
    if (was === sel) [...right.querySelectorAll("details")].forEach((d, i) => { d.open = openFolds[i] ?? d.open; }); else if (innerWidth < 760) scrollTo(0, 0);
    if (was === sel) scrollTo(0, y); if (typeof focus === "string") p.focusField(focus);
  };
  const list = listCard(again); side.append(list.node); box.append(side, right); again(); requestAnimationFrame(list.show); view = { again };
  return box;
}
function open(id, k) { sel = id; openOnPhone = true; VIEW = "settings"; page.tabs.automations = "one"; draw(); requestAnimationFrame(() => view.again(k)); }

// ---- side by side: the automations of one blueprint, the settings worth comparing as columns
function side() {
  const box = h("div"), names = [...new Map(autos.map((a) => [a.path, a.b]))];
  const again = () => {
    const l = autos.filter((a) => a.path === bpSel);
    const keys = secs[bpSel].flatMap(([, ks]) => ks).filter((k) => bps[bpSel][k] && (["number", "duration", "time"].includes(bps[bpSel][k].t) || k === "vesta_priority") && l.some((a) => counts(a, k) && own(a, k)));
    const order = ["vesta_priority", "threshold", "second_threshold", "confirm_for", "clear_for", "repeat_after"]; keys.sort((x, y) => (order.indexOf(x) + 1 || 99) - (order.indexOf(y) + 1 || 99));
    const cellOf = (a, k) => {
      const f = bps[a.path][k]; if (!counts(a, k)) return none();
      if (f.t === "select") { const d = dropdown(f.o.map(([v, t]) => [v, v === "follow" ? "Follow" : t]), val(a, k), (v) => { put(a, k, v); d.classList.toggle("edited", changed(a, k)); }, `${a.n}, ${f.n}`); d.classList.toggle("edited", changed(a, k)); return d; }
      const text = () => (f.t === "duration" ? words(secsOf(val(a, k))) : f.t === "time" ? String(val(a, k)).slice(0, 5) : `${val(a, k)}${glue(unitOf(a, k))}`);
      const i = h("input", { type: "text", value: text(), "aria-label": `${a.n}, ${f.n}`, class: changed(a, k) ? "edited" : null, onfocus: () => held.hold(), oninput: () => { keep(); i.classList.toggle("edited", changed(a, k)); }, onchange: () => {
        if (!keep()) toast(f.t === "time" ? "Invalid time. Format: HH:MM" : bounds(a, k)); i.value = text(); held.take(true); i.classList.toggle("edited", changed(a, k)); } });
      const held = holder(a, k, () => i), keep = () => { const t = i.value.trim(); if (f.t !== "time") return held.take(write(a, k, f.t === "number" ? bare(t) : t)); const x = readTime(t); if (x !== null) put(a, k, x); return held.take(x !== null); };
      return i;
    };
    fill(box, h("div", { class: "toolbar" }, h("div", { class: "search-box" }, dropdown(names.map(([p, b]) => [p, counted(b, autos.filter((a) => a.path === p).length)]), bpSel, (v) => { bpSel = v; again(); }, "Blueprint"))),
      paged(["Automation", ...keys.map((k) => bps[bpSel][k].n)], l.map((a) => [{ cls: "words", v: h("div", {}, h("button", { type: "button", class: "name-link", onclick: () => open(a.id) }, a.n), a.on ? null : chip("Inactive", "gray"), h("div", { class: "muted small" }, say(a, devKey(a) || keys[0]))) }, ...keys.map((k) => cellOf(a, k))]), 12, { cls: "side" }));
  };
  again();
  return card("Per blueprint", "Automations of the selected blueprint. Values can be edited in the table.", box);
}

const ABOUT = tip("Automations identified by ", h("b", {}, "[package]"), " in their name in the villa's system. Changes are saved to the package file; blueprints are not modified. Other automations and the activation status are maintained in the villa's system.");
function draw() {
  const t = tabbed("automations", [["one", "Record View", null, one], ["side", "Per blueprint", null, side]]);
  const unread = D.unread?.length ? note("warn", "Blueprint Not Available", h("p", {}, `Automations not displayed. Blueprint: ${D.unread.join(", ")}.`)) : null;
  fill($view, h("div", { class: "autos" }, h("div", { class: "card-title" }, h("h2", {}, counted("Automations", autos.length), infoButton("Automations", ABOUT)), h("div", { class: "card-title-right" }, button("", { onclick: create }, "Create Automation"))), unread, t.bar, t.body)); bar();
}
// The tab: everything read again each time it opens (`id`: the automation the address names)
export async function automations(id) {
  loading(); edits = {}; page.dirty = false;
  let d;
  try { d = await agent("read"); } catch (e) { d = { ok: false, error: reasons(e)[0] }; }
  if (page.current !== "automations") return;
  if (!d.ok) { fill($view, card("Automations", null, problemsBox([d.error], "Data not available:"), button("", { onclick: () => automations(id) }, "Retry"))); return; }
  if (id) { sel = id; openOnPhone = true; }
  take(d);
  if (!autos.length && !D.unread?.length) { fill($view, card("Automations", null, none("No Records Available", "p"))); return; }
  draw();
}
// for the steps of a new automation
export { add, arr, autos, bps, chart, common, count as unsaved, devKey, ents, first, grouped, inFile, lacking, must, nameOf, open, put, review, save, say, sentence, settingField, spoken, val };
