// VESTA Agent page — the Skills tab.
import { api, ask, backButton, bullets, button, capital, card, chip, dot, dropdown, field, fileBase64, fileButton, fill, guard, h, heading, infoButton, loading, measured, none, note, page, paged, pillButton, place, placed, plural, popup, problemsBox, reasons, seconds, setBar, setting, subTabs, tabbed, tell, tileCard, toast, toggle, toggleCard, $view, where } from "./core.js";
import { openTools } from "./rules.js";
import { fileEditor } from "./viewer.js";

// ---------------------------------------------------------------- skills
// A skill's state against this release: it follows the releases (never edited here), it was edited here (updates
// paused), or it is the villa's own. Its on/off switch is the villa's (policy.yaml skills_off).
export const STATE_WORDS = { follows: "Standard Version", edited: "Modified · Updates Suspended", own: "Custom Skill" };

export function skillChips(s) {
  return [s.off ? chip("Inactive", "gray") : null,
          !s.off && !s.ok ? chip("Error", "alert") : null,
          s.state === "edited" ? chip("Modified", "warn") : null];
}

export function skillSwitch(name, on, select) {
  return toggle(on, async (now, box) => {
    if (!now && !(await ask({ title: `Deactivate Skill ${name}?`, ok: "Deactivate", danger: true,
      text: "Scheduled jobs, alert processing and chat use stop immediately. Files are retained. Reactivation is possible at any time." }))) { box.checked = true; return; }
    if (!(await guard())) { box.checked = !now; return; }
    try { await api("PUT", `api/skills/${encodeURIComponent(name)}/on`, { on: now }); toast(`Skill ${now ? "Activated" : "Deactivated"}: ${name}`);
      skills(document.querySelector(".skill-item.on")?.dataset.skill || select); }     // the skill open NOW (show() moves it)
    catch (err) { box.checked = !now; tell("Change Failed", reasons(err)); }
  }, `${name} on`, { cls: "skill-switch", title: on ? "Active" : "Inactive" });
}

export async function skills(select = null, at = undefined) {
  loading();
  const { skills: list } = await api("GET", "api/skills");
  if (select && !list.some((s) => s.name === select)) select = null;      // an address kept from before the skill was deleted
  placed();
  const side = card("Skills", "Agent functions, each stored as a folder of files. Use the switch to activate or deactivate a skill. Changes apply at next use; restart not required.",
    // each skill: its name and line (opens it), and its On/Off switch beside it (owner, 2026-10-06)
    list.length ? list.map((s) => h("div", { class: "skill-item" + (s.name === select ? " on" : "") + (s.off ? " is-off" : ""), "data-skill": s.name },
      h("button", { type: "button", class: "skill-open", onclick: () => show(s.name) },
        h("div", { class: "skill-name" }, h("b", {}, s.name), ...skillChips(s)),
        // the agent's verdict on its tools under the description, when it has one (tool_access.health `line`)
        h("div", { class: "d" }, s.off ? "Inactive · Files retained" : s.ok ? [s.description, s.line ? h("div", { class: "muted small" }, s.line) : null] : s.line)),
      skillSwitch(s.name, !s.off, select))) : none("No Skills Available. Standard skills are installed at first agent startup.", "p"),
    h("div", { class: "actions" }, button("", { onclick: newSkill }, "Create Skill"), importSkillButton()));
  const pane = h("div");
  side.classList.add("skills-side");
  fill($view, h("div", { class: "skills" }, side, pane));
  page.dirty = false; setBar(null);
  if (select) await openSkill(select, pane, list.find((s) => s.name === select), at);
  // ⚠️ PICKING A SKILL REDRAWS ITS PANE, NOT THE LIST (owner, 2026-10-08: the list vanished and came back on every
  // click): the highlight moves and the pane opens; a change to the list itself (a switch, a release) still redraws it
  async function show(name) {
    if (!(await guard())) return;
    side.querySelectorAll(".skill-item").forEach((el) => el.classList.toggle("on", el.dataset.skill === name));
    page.dirty = false; setBar(null);
    openSkill(name, pane, list.find((s) => s.name === name));
  }
}

export async function setCommand(skill, script, command, on, box) {
  try { await api("PUT", `api/skills/${encodeURIComponent(skill)}/commands`, { script, command, on }); toast(`Command ${on ? "Activated" : "Deactivated"}: ${command || script}`); }
  catch (e) { box.checked = !on; box.closest(".tool-card")?.classList.toggle("is-on", !on); tell("Change Failed", reasons(e)); }
}

// A command's Offline Test: run by the agent on the live villa, exactly as the AI would — nothing is sent.
// ⚠️ OPENED FROM ITS OWN CARD (owner, 2026-10-08: the "Try a command" tab became an "Offline Test" pill on each
// command's card, in a popup): the script and the command are the card's, so only the options are asked; then Run.
export const FLAG_HELP = { date: "YYYY-MM-DD", text: "Text", switch: "" };
export const OFFLINE_TEST_INFO = "Executes the command in test mode. No changes to the villa's system, no AI use and no cost. Resulting messages and faults are displayed only, not sent. Output files are stored in the agent's out folder for subsequent steps.";
export function tryPanel(name, d, script, command = null) {
  const out = h("div");
  let values = {};
  const opts = h("div", { class: "try-opts" });
  const args = () => {
    const a = command ? [command] : [];
    for (const [flag, kind] of Object.entries(script.flags)) {
      const v = values[flag];
      if (kind === "switch") { if (v) a.push(flag); } else if (v) a.push(flag, String(v));
    }
    return a;
  };
  const draw = () => {
    // A file it reads is one an earlier step left in the out folder (a page's --facts: the file the step before it
    // wrote): chosen among them, the one named after the option first. A file it writes is named here, for the next
    // step (--energy: the week's energy, saved by another skill's script, 2026-10-06)
    const flags = Object.entries(script.flags);
    fill(opts, flags.length ? flags.map(([flag, kind]) => {
      const label = flag.replace(/^--/, "").replace(/-/g, " ");
      if (kind === "infile" && values[flag] === undefined) {
        // the newest file named after the option, a report's or an earlier test's ({value, label}: server._out_files)
        const own = (d.out_files || []).find((f) => f.value.split("/").pop().replace(/\.[^.]+$/, "") === flag.replace(/^--/, ""));
        values[flag] = own ? own.value : "";
      }
      const input = kind === "outfile"
        ? h("input", { type: "text", value: values[flag] || "", placeholder: "File name, for example week.json", "aria-label": label,
            oninput: (e) => { values[flag] = e.target.value.trim(); } })
        : kind === "infile"
        ? dropdown([["", "Not specified"], ...(d.out_files || []).map((f) => [f.value, f.label])], values[flag], (v) => { values[flag] = v; }, label)
        : Array.isArray(kind)
        ? dropdown([["", "Not specified"], ...kind.map((k) => [k, k])], values[flag] || "", (v) => { values[flag] = v; }, label)
        : kind === "switch"
          ? toggle(!!values[flag], (on) => { values[flag] = on; }, label, { words: "Yes" })
          : h("input", { type: "text", value: values[flag] || "", placeholder: FLAG_HELP[kind] || "", "aria-label": label,
              oninput: (e) => { values[flag] = e.target.value.trim(); } });
      return field(capital(label), input,
        kind === "infile" ? `${flag} · Output file of a previous step` : kind === "outfile" ? `${flag} · Stored for subsequent steps`
          : Array.isArray(kind) ? `Permitted values: ${kind.join(", ")}` : flag);
    }) : none("No Parameters Required", "p"));
  };
  // the answer is asked for every second: a command may run for minutes (nightly.py), longer than a page request lives
  const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));
  async function waitFor(rid) {
    const t0 = Date.now();
    for (;;) {
      const r = await api("GET", `api/tries/${encodeURIComponent(rid)}`);
      if (!r.pending) return r;
      const s = Math.round((Date.now() - t0) / 1000);
      if (!r.started && s > 30) return { ok: false, error: "Execution not started: agent stopped or configuration incomplete. Refer to the agent log." };
      fill(out, h("p", { class: "muted" }, r.started ? `Executing… ${seconds(s)}` : "Waiting for agent…"));
      await sleep(1000);
    }
  }
  async function run() {
    fill(out, h("p", { class: "muted" }, "Executing…"));
    try {
      const { pending } = await api("POST", `api/skills/${encodeURIComponent(name)}/try`, { script: script.script, args: args() });
      const r = await waitFor(pending);
      // a file it saved is offered to the next step at once
      try { d.out_files = (await api("GET", `api/skills/${encodeURIComponent(name)}`)).out_files; draw(); } catch { /* kept */ }
      fill(out, r.ok === false && r.exit === undefined ? problemsBox([r.error], "Execution failed:") : [
        // the verdict is the agent's (script_run.py), the same for every run: not worked out again here
        h("div", { class: "try-result" }, chip(r.verdict_words || r.verdict, { done: "", nothing: "warn" }[r.verdict] ?? "alert"),
          h("span", { class: "muted small" }, `${seconds(r.seconds)} · Test result · No messages sent`)),
        r.error ? problemsBox([r.error], "Script error:") : null,
        h("pre", { class: "out" }, pretty(r.output))]);
    } catch (e) { fill(out, problemsBox(reasons(e), "Execution failed:")); }
  }
  draw();
  return h("div", {},
    opts,
    h("div", { class: "actions" }, button("primary", { onclick: run }, "Execute")),
    out);
}

// The pill on a command's card that opens its Offline Test (only while the AI may run it: switched off, it is not
// what the AI would run)
export function offlineTestPill(name, d, script, command) {
  return pillButton({ onclick: () =>
    // the title names the script too: two scripts may share a command name (compose.py and facts.py both have fm-weekly);
    // no subtitle and no "Options" heading under it (owner, 2026-10-08: redundant)
    popup(`Offline Test · ${command ? `${script.script} ${command}` : script.script}`, tryPanel(name, d, script, command), OFFLINE_TEST_INFO) },
    // on a narrow card only "Test" (app.css: a container query on .tool-card)
    h("span", { class: "long" }, "Offline "), "Test");
}

export function pretty(text) {
  try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text || "(No output)"; }
}

export function shown(rows, around = 2) {
  const keep = rows.map(() => false);
  rows.forEach((r, i) => { if (!r.same) for (let k = Math.max(0, i - around); k <= Math.min(rows.length - 1, i + around); k++) keep[k] = true; });
  const out = [];
  rows.forEach((r, i) => { if (keep[i]) out.push(r); else if (out.length && out[out.length - 1] !== null) out.push(null); });
  if (out.length && out[out.length - 1] === null) out.pop();
  if (rows.length && !keep[0] && out[0] !== null) out.unshift(null);
  return out;
}

// ⚠️ ONE "TAKE THE RELEASE VERSION" (owner, 2026-10-08: "i don't see any Take the release version button"): it was
// only in the banner, which "Keep mine" hides for the rest of the release — the Compare tab described a button that
// was not there. The banner and the Compare tab both draw this one.
const TAKE_RELEASE_TEXT = () => `Replaces the skill files with the standard version. Villa-specific files (villa.*) are retained. Modified files are moved to skills/.trash and can be restored in ${where("changes")}.`;
export function takeReleaseButton(name) {
  return button("primary", { onclick: async () => {
    if (!(await ask({ title: "Restore Standard Version?", ok: "Restore", danger: true,
      text: TAKE_RELEASE_TEXT() }))) return;
    try { await api("POST", `api/skills/${encodeURIComponent(name)}/take-release`); toast("Standard Version Restored Successfully"); skills(name); }
    catch (err) { tell("Change Failed", reasons(err)); }
  } }, "Restore Standard Version");
}

// One of a skill's files, in a list of them (Files, Compare): the open one lit; `marks`: its dots
const fileChoice = (words, on, pick, title = null, marks = null) =>
  h("button", { type: "button", class: on ? "on" : "", title, onclick: pick }, words, marks);

// Skills › Compare: an edited starter skill's file beside the release's, and the way back to the release's version
export async function comparePanel(name, rel) {
  const box = h("div");
  const list = rel.differs || [];
  let file = list.find((f) => !(rel.only_here || []).includes(f)) || list[0];
  const draw = async () => {
    const { rows } = await api("GET", `api/skills/${encodeURIComponent(name)}/compare?path=${encodeURIComponent(file)}`);
    fill(box,
      h("div", { class: "files" }, list.map((f) => fileChoice(
        f + ((rel.only_here || []).includes(f) ? " · Current version only" : (rel.only_release || []).includes(f) ? " · Standard version only" : ""),
        f === file, () => { file = f; draw(); }))),
      h("div", { class: "compare" },
        h("div", { class: "compare-head" }, h("b", {}, "Current Version"), h("b", {}, "Standard Version")),
        // only the changed lines and 2 around each; "…" where the files agree (on a phone: one column, labelled)
        shown(rows).map((r) => r === null ? h("div", { class: "compare-gap" }, "…") : h("div", { class: "compare-row" + (r.same ? "" : " diff") },
          h("pre", { class: r.here === null ? "gap" : "", "data-side": "here" }, r.here ?? ""),
          h("pre", { class: r.release === null ? "gap" : "", "data-side": "release" }, r.release ?? "")))),
      h("div", { class: "actions" }, takeReleaseButton(name),
        infoButton("Restore Standard Version", TAKE_RELEASE_TEXT())));
  };
  if (file) await draw(); else fill(box, none("No Differences", "p"));
  return box;
}

export async function newSkill() {
  const name = await ask({ title: "Create Skill", text: "Skill name. Permitted characters: lower-case letters, digits, - and _.", ok: "Create", input: "Example: pool-care" });
  if (!name || !(await guard())) return;
  try { await api("POST", "api/skills", { name }); toast(`Skill Created Successfully: ${name}`); skills(name); }
  catch (e) { tell("Creation Failed", reasons(e)); }
}

// ⚠️ A .skill FILE MADE OFFLINE (owner, 2026-10-25: "the same way Claude allows to import .skill file"): the zip of
// one skill folder Claude makes; read and checked by the agent (setup_copy.read_skill), never replacing a skill here
export function importSkillButton() {
  return fileButton(".skill,.zip,application/zip", async (file) => {
    if (!(await guard())) return;
    try {
      const r = await api("POST", "api/skills/import", { data: await fileBase64(file) });
      toast(`Skill Imported Successfully: ${r.name}`);
      if (r.notes.length) tell(`Import Notes: ${r.name}`, r.notes);
      skills(r.name);
    } catch (e) { tell("Import Failed", reasons(e)); }
  }, "Import Skill");
}

export let filesOpen = false;

export const ABOUT = "\u0000about", COMPARE = "\u0000compare";

// One skill: its name, state and switch on top, then four views (owner, 2026-10-06: "very messy" — one thing at a
// time). About: when it is called and the tools it uses (tabs), the commands it runs (each with its Offline Test).
// Files: the editor. Compare.
export async function openSkill(name, pane, info, path = ABOUT) {
  const enc = encodeURIComponent(name);
  const [{ files }, d] = await Promise.all([api("GET", `api/skills/${enc}/files`), api("GET", `api/skills/${enc}`)]);
  if (path === COMPARE && (d.release || {}).state !== "edited") path = ABOUT;
  const isFile = ![ABOUT, COMPARE].includes(path);
  if (isFile && !files.some((x) => x.path === path)) path = files.length ? files[0].path : null;
  const rel = d.release || {};
  const goTo = async (p) => { if (p !== path && await guard()) openSkill(name, pane, info, p); };
  // this skill and this file, in the address: where a reload and the Limits tab's Back return (core.go's place;
  // About and Compare: the skill)
  placed(name, ...(isFile && path ? path.split("/") : []));
  pane.closest(".skills")?.classList.add("has-open");

  // ---- the head (a phone only: the list is hidden there) and the state pill, which sits on the tabs' line
  const pill = rel.state ? chip(STATE_WORDS[rel.state], { edited: "warn", own: "gray" }[rel.state] || "") : null;
  const back = backButton("‹ Skill List", async () => { if (await guard()) skills(); });
  back.classList.add("back-to-list");
  const head = h("div", { class: "skill-head" },
    h("div", { class: "skill-title" }, h("h2", {}, name), pill ? pill.cloneNode(true) : null,     // the phone's place for the pill
      d.off ? chip("Inactive", "gray") : !d.ok ? chip("Error", "alert") :
        d.without && d.without.length ? chip("Tool Unavailable", "warn") : null),
    skillSwitch(name, !d.off, name));

  // ---- what needs the owner's attention, above everything
  // a tool it uses that is switched off: it still works, without it (owner, 2026-10-10: who asks decides, never the skill).
  // ⚠️ A WARNING, NEVER AN ERROR (the rules: red means "needs attention"): the same amber as the head's
  // "Works without a tool" pill
  const fixes = (d.without || []).filter((b) => b.fix);
  const blocked = d.without && d.without.length ? note("warn", "Unavailable tools:",
    [bullets(d.without.map((b) => b.why)),
     h("div", { class: "muted" }, "Reports and AI functions continue without these tools. Activation applies to the entire skill.")],
    [fixes.map((b) => button("primary", { onclick: async () => {
       // 2C's one-press fix: the agent switches the tool on where its switch is (tool_access.switch_on), same checks as a save
       try { await api("POST", "api/tools/on", { tool: b.tool }); toast(`Tool Activated: ${b.label}`); skills(name); } catch (err) { tell("Change Failed", reasons(err)); }
     } }, `Activate ${b.label}`)),
     button("", { onclick: async () => { if (await guard()) openTools(); } }, `Open ${where("tools")}`)]) : null;
  const notLoaded = info && !info.ok && !d.off ? problemsBox([info.problem], "Skill not loaded:") : null;
  const releaseBanner = rel.state === "edited" && !rel.kept ? note("warn", "New Standard Version Available",
    h("div", { class: "muted" }, `Skill modified locally; update not applied. Files with differences: ${rel.differs.length}.`),
    [button("", { onclick: () => goTo(COMPARE) }, "Compare"),
     button("", { onclick: async () => {
       try { await api("POST", `api/skills/${enc}/keep`); toast("Current Version Retained"); skills(name); } catch (err) { tell("Operation Failed", reasons(err)); }
     } }, "Keep Current Version"),
     takeReleaseButton(name)]) : null;

  // ---- the views
  const FILES = "\u0000files";             // the Files tab stands for whichever file is open
  const tabs = subTabs([[ABOUT, place("skill_about")], [FILES, place("skill_files")],
                        rel.state === "edited" ? [COMPARE, place("skill_compare")] : null], isFile ? FILES : path,
                       (k) => goTo(k === FILES ? (isFile ? path : "SKILL.md") : k));
  // ⚠️ NO TITLE, NO DESCRIPTION, NO SWITCH HERE ON A WIDE SCREEN (owner, 2026-10-06): the list beside it holds the
  // name, the line and the switch. The name and the switch come back on a phone, where the list is hidden.
  const draw = (...kids) => {
    const box = card(null, null, back, head, blocked, notLoaded, releaseBanner, h("div", { class: "skill-bar" }, tabs, pill), ...kids);
    box.classList.add("skill-pane");
    fill(pane, box);
  };

  // the skill's one Delete, on About and on Files alike (owner, 2026-10-20: "Delete Skill", on About too)
  const delSkill = async () => {
    if (!(await ask({ title: `Delete Skill ${name}?`, ok: "Delete Skill", danger: true,
                      text: "The skill is deactivated immediately and moved to skills/.trash. It is not reinstalled automatically." }))) return;
    try { await api("DELETE", `api/skills/${enc}`); page.dirty = false; toast(`Skill Deleted Successfully: ${name}`); skills(); }
    catch (e) { tell("Deletion Failed", reasons(e)); }
  };
  const delSkillButton = () => button("danger push-right", { onclick: delSkill }, "Delete Skill");

  if (path === ABOUT) { draw(aboutSkill(name, d), h("div", { class: "actions" }, delSkillButton())); setBar(null); return; }
  if (path === COMPARE) { draw(await comparePanel(name, rel)); setBar(null); return; }

  // ---- Files: the list, the editor, the file's actions
  const probs = h("div");
  // the one file editor (viewer.fileEditor): Tab-indent, Formatted / Raw, the file's version, its save
  const ed = fileEditor(path, (content, rev) => api("PUT", `api/skills/${enc}/file?path=${encodeURIComponent(path)}`, { content, rev }), probs);
  const { ta, view } = ed;
  const load = async (p) => {
    const f = await api("GET", `api/skills/${enc}/file?path=${encodeURIComponent(p)}`);
    ed.set(f.content, f.rev, f.settings);
  };
  // one line of files while collapsed; a button shows them all, and appears only when they do not fit on that line.
  // Open or closed is kept from skill to skill. ⚠️ THE FILES KEEP THEIR ORDER (owner, 2026-10-08: the open one moved
  // to the front): when the open file would be hidden off that line, the list opens instead.
  const differs = new Set(rel.differs || []), villa = new Set(rel.villa || []);
  const fileList = h("div", { class: "files" + (filesOpen ? "" : " collapsed") },
    files.map((x) => fileChoice(x.path, x.path === path, () => goTo(x.path),
      [differs.has(x.path) ? "Differs from standard version" : "", villa.has(x.path) ? "Villa-specific file, retained during updates" : ""].filter(Boolean).join(" · ") || null,
      [differs.has(x.path) ? dot("warn") : null, villa.has(x.path) ? dot() : null])));
  const more = pillButton({ hidden: true, onclick: () => {
    filesOpen = !filesOpen; fileList.classList.toggle("collapsed", !filesOpen); fits(); } });
  const fits = () => {
    const on = fileList.querySelector("button.on"), first = fileList.firstElementChild;
    if (!filesOpen && on && first && on.offsetTop > first.offsetTop) { filesOpen = true; fileList.classList.remove("collapsed"); }
    const overflow = fileList.scrollHeight > fileList.clientHeight + 1;
    more.hidden = !filesOpen && !overflow;
    more.textContent = filesOpen ? "Show Less" : `All Files (${files.length})`;
  };
  measured(fileList, fits);              // on the page (core.measured): the file names' font widens them once it loads
  const save = () => ed.save(`Changes Saved Successfully: ${path}`);
  const newFile = async () => {
    const p = await ask({ title: "Create File", text: `Skill: ${name}. The name may include a folder.`, ok: "Create",
                          input: "Example: scripts/check.py" });
    if (!p || !(await guard())) return;
    try {
      await api("PUT", `api/skills/${enc}/file?path=${encodeURIComponent(p)}`, { content: p.endsWith(".py") ? "#!/usr/bin/env python3\n" : "", rev: null });
      toast(`File Created Successfully: ${p}`); openSkill(name, pane, info, p);
    } catch (e) { tell("Creation Failed", reasons(e)); }
  };
  const delFile = async () => {
    if (!(await ask({ title: `Delete File ${path}?`, text: `The file is removed from the skill ${name}.`, ok: "Delete", danger: true }))) return;
    try { await api("DELETE", `api/skills/${enc}/file?path=${encodeURIComponent(path)}`); page.dirty = false; toast(`File Deleted Successfully: ${path}`); openSkill(name, pane, info, "SKILL.md"); }
    catch (e) { fill(probs, problemsBox(reasons(e), "Deletion failed:")); }
  };
  draw(h("div", { class: "files-row" }, fileList, more),
    (differs.size || villa.size || view.toggle) ? h("div", { class: "file-bar" }, (differs.size || villa.size) ? h("p", { class: "muted small legend" },
      differs.size ? [dot("warn"), " Differs from standard version  "] : null,
      villa.size ? [dot(), " Villa-specific file, retained during updates"] : null) : null, view.toggle) : null,
    probs, path ? [ta, view.box] : none("No Files Available", "p"),
    h("div", { class: "actions" },
      button("", { onclick: newFile }, "Create File"),
      files.find((x) => x.path === path)?.deletable ? button("", { onclick: delFile }, "Delete File") : null,
      delSkillButton()));
  setBar({ save, discard: () => load(path), idle: path ? `File: ${path}. Validated before saving.` : "" });
  if (path) await load(path);
  if (fileList.isConnected) fits();
}

// Skills › About (owner, 2026-10-08): on top when the skill is called; below it ONE section of two tabs — the commands
// it runs (each card with its Offline Test), the tools it uses (as cards).
export const ABOUT_TEXT = {
  when: place("skill_when"), tools: place("skill_tools"), commands: place("skill_commands"),
  switches: "Inactive commands are not available to the AI. Stored in villa.skill.yaml; retained during updates and included when the skill is copied.",
};

export function aboutSkill(name, d) {
  if (!d.acts) return h("p", { class: "muted" }, "Invalid skill.yaml. Correct the file under Files.");
  // When the skill runs: the schedule first, then events, then the chats — a table like every other (core.paged)
  // rows as the agent sends them, in their order (server.skill_detail): drawn, never parsed
  const KIND = { ai: "AI Job", code: "Script" };
  // a scheduled job's time is a setting: its link to the Limits tab's row (`ref`; the other rows have none)
  const acts = () => paged(["Trigger", "Process"], d.acts.map((a) => [setting(a.when, a.ref),
    [a.job ? h("b", {}, a.job) : a.script ? h("code", {}, a.script) : h("span", { class: "muted" }, a.note || ""),
     a.kind ? chip(KIND[a.kind], "gray") : null]]), 10, { cls: "skill-runs" });
  // Skill tools: the agent's one verdict (tool_access.health: its `line`, drawn as it is, as the skills list shows it:
  // what is wrong is said once, by the note over the tabs), then every tool as a card — core.tileCard, the commands' own card without their switch (a tool is
  // switched on or off in Rules, for every skill at once: the tab's (i), `where_tools`, says so in the agent's words)
  // a tool switched off or never given is quiet; one the villa's system no longer has needs attention
  const tools = () => [d.line ? h("p", { class: "muted" }, d.line) : null,
      h("div", { class: "tool-grid three" }, d.tools.map((n) => tileCard(n.label, {
        on: n.on, chip: n.on ? null : chip(n.words, n.state === "missing" ? "alert" : "gray"),
        words: h("div", { class: "muted" }, h("code", {}, n.tool)) })))];
  // Skill commands: a card per command (core.toggleCard), three a line, each with its Offline Test
  const runs = () => (d.scripts || []).map((sc) => h("div", { class: "cmd-group" },
    h("div", { class: "cmd-script" }, h("code", {}, sc.script)),
    h("div", { class: "tool-grid three" }, sc.commands.length
      ? sc.commands.map((c) => toggleCard(c.on, (on, box) => setCommand(name, sc.script, c.name, on, box), c.name, {
          label: `${sc.script} ${c.name}`,
          words: c.words ? h("div", { class: "muted" }, c.words) : null,
          action: c.on ? offlineTestPill(name, d, sc, c.name) : null,
          meta: c.job_only ? h("span", { class: "muted small" }, `Chat requests are executed as job ${c.job_only}.`) : null }))
      // a script without commands: what it does (skill.yaml `description`). ⚠️ NOT ITS OPTIONS (owner, 2026-10-08:
      // "--as-of, --out, --skip-raw: too much detail for this view") — they are in its Offline Test, where they are used
      : [toggleCard(!sc.whole_off, (on, box) => setCommand(name, sc.script, null, on, box), sc.script, {
          words: h("div", { class: "muted" }, sc.description || "Available to the AI"),
          action: !sc.whole_off ? offlineTestPill(name, d, sc, null) : null })])));
  // a skill without scripts has no Commands tab
  const hasRuns = !!(d.scripts && d.scripts.length);
  // what the switches do, behind the Commands tab's (i), as every other explanation on the page
  // a skill that lists no tool has no Tools tab (owner, 2026-10-19: an empty tab saying "lists none" told nothing)
  const hasTools = !!(d.tools && d.tools.length);
  const tabs = (hasRuns || hasTools) ? tabbed("about", [hasRuns && ["commands", ABOUT_TEXT.commands, ABOUT_TEXT.switches, runs],
    hasTools && ["tools", ABOUT_TEXT.tools, d.where_tools || null, tools]]) : null;
  return h("div", { class: "about" },
    // the skill's whole description first (owner, 2026-10-20): the list on the left cuts it to a few lines
    d.description ? h("p", { class: "about-desc" }, d.description) : null,
    h("section", { class: "about-sec" }, heading(place("skill_when", { skill: name })), acts()),   // the open skill named
    tabs ? h("section", { class: "about-sec" }, tabs.bar, tabs.body) : null);
}
