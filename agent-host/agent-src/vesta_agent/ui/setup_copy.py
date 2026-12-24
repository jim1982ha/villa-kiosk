"""Copy this villa's agent setup to another villa: one file out, a preview in, nothing written before Apply (0.6.42).

⚠️ WHAT NEVER LEAVES THE VILLA: who gets the messages and each chat's language (the villa's own, the VESTA Kiosk's), the
devices (protected, excluded, the allowed lists, the siren, the system actions, notify recipients), keys and tokens, and the records. They are
this villa's — an entity id from one villa means nothing, or something else, on another. The file carries the
skills (their villa.* files only if asked) and the shareable part of the rules:

  ai        settings: brain, limit per reply, web search, new conversation, the AI jobs
  actions   allowed_services: each service and who decides
  tools     what the AI can use: ha_read_tools, agent_tools, tool_access, and the skills switched off
  keep      settings.keep: how long records are kept
  limits    limits.yaml: the Limits tab's values of the limits written in the agent's code (2026-10-20: they stayed
            behind; those inside the skills and the rules travel with them)
  instructions   instructions.md (off unless ticked: the standing rules are often the villa's own)

The AI settings go in the CURRENT shape (settings.skill_ai, one brain and one limit per skill): a villa whose rules
were never saved since that change still holds the older `jobs` / `skill_brains`, moved here exactly as the page's
next save would move them (policy_doc.ai_moved). The skills switched off name only skills the villa has.

An import shows every change (added, replaced, changed, same) and what does not fit this villa, then writes only
on Apply — skills through the same checks as a save (a replaced skill moved to skills/.trash, this villa's own
villa.* files kept), the rules through policy.problems(). Every change is one row of the page's history.
"""
from __future__ import annotations

import hashlib
import io
import json
import os
import shutil
import tempfile
import zipfile
from datetime import datetime, timezone

import yaml

from .. import __version__, tool_access
from ..history import policy_change
from ..places import title, where
from ..policy import RULE_WORDS, WORDS, Policy, problems as policy_problems, setup_fields
from ..skills import FILE_NAME, SKILL_NAME, VILLA_PREFIX, SkillError, is_junk, skill_files, parse_skill, ai_jobs, job_owners, job_starters
from vesta_shared import limits as code_limits
from .policy_doc import existing_off

# ⚠️ WHAT THE EXPORT OFFERS, IN ITS WORDS (architecture review 9): the page typed these and one named a card that no
# longer existed ("The AI", "allowed lists"). key → (the words, the note under them, ticked at first), in order.
PART_WORDS = {
    "skills": ("The skills, every file", None, True),
    "villa_files": ("This villa's own choices inside the skills",
                    "the skills' villa.* files: e.g. which speech-to-text to use, the villa's extra report entries, the "
                    "commands switched off on the Skills tab. Untick to send the skills as released, without them.", True),
    "ai": (f"{title('ai')}: brains, spending limits, when the conversation context is deleted, web search", None, True),
    "actions": (f"{title('actions')}: each service and who decides", None, True),
    "tools": (f"{title('tools')}: tool switches, per role, skills switched off", None, True),
    "keep": (WORDS["settings.keep"], None, True),
    "limits": ("The Limits tab's values", "the limits written in the agent's code; those inside the skills and the "
               "agent rules go with them", True),
    # ticked at first (owner, 2026-10-20): "copy this villa as it is" includes its standing rules
    "instructions": ("instructions.md", "your standing instructions for the agent", True),
}
PARTS = tuple(PART_WORDS)
#: what never leaves a villa: (words, note)
STAYS = (("Who gets the messages, and each chat's language", "each villa's own, set in VESTA"),
         ("Devices: protected, left alone, the devices each service may act on, the siren", "entity ids are this villa's"),
         ("Keys and tokens", "never in any file the page makes"), ("Records, transcripts, costs", None))


def offer() -> dict:
    """The export's choices as the page draws them."""
    return {"parts": [{"key": k, "words": w, "note": n, "on": on} for k, (w, n, on) in PART_WORDS.items()],
            "stays": [{"words": w, "note": n} for w, n in STAYS]}
# what each part carries: policy.FIELDS, the one table of the file's settings
AI_SETTINGS = tuple(k.split(".", 1)[1] for k in setup_fields("ai"))
# an older villa's AI jobs (`jobs`, `skill_brains`) are carried as written: the page's next save moves them to skill_ai
OLD_AI_SETTINGS = ("jobs", "skill_brains")
TOOL_SECTIONS = tuple(setup_fields("tools"))
ACTION_SECTIONS = tuple(setup_fields("actions"))
MAX_FILES = 400
MAX_UNPACKED = 20 * 1024 * 1024


class NotASetup(ValueError):
    pass


class NotASkill(ValueError):
    pass


#: what a zip made on a Mac carries and nobody wrote, beside a tool's leftovers (skills.is_junk): never a file
_ZIP_JUNK = ("__MACOSX",)


def _junk(path: str) -> bool:
    """Is a zip entry a leftover in any part of its path (skills.is_junk, the one rule of what makes up a skill)?"""
    parts = path.split("/")
    return parts[0] in _ZIP_JUNK or any(is_junk(p, folder=True) for p in parts[:-1]) or is_junk(parts[-1])


def _entries(data: bytes, refused, what: str) -> list[tuple[str, bytes]]:
    """A zip's files as (path, bytes), the ONE reading of an imported zip (a setup, a .skill): not a zip, too many
    files or too large raises `refused`; a folder entry and the junk a zip tool adds are left out."""
    try:
        z = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile:
        raise refused(f"Not {what}.") from None
    infos = [i for i in z.infolist() if not i.is_dir() and not _junk(i.filename)]
    if len(infos) > MAX_FILES or sum(i.file_size for i in infos) > MAX_UNPACKED:
        raise refused(f"This file is too large for {what}.")
    return [(i.filename, z.read(i)) for i in infos]


def _front(md: str) -> dict:
    """SKILL.md's front matter (the `---` block a skill starts with), {} when it has none. ⚠️ A COLON IN A VALUE: a
    description reads "Keeps the pool clean: when to run the pump", which strict YAML refuses; then each line is read
    as `key: the rest`, as the page's Markdown view reads it (markdown.js meta)."""
    if not md.startswith("---"):
        return {}
    end = md.find("\n---", 3)
    if end < 0:
        return {}
    block = md[3:end]
    try:
        meta = yaml.safe_load(block)
        if isinstance(meta, dict):
            return meta
    except yaml.YAMLError:
        pass
    return {k.strip(): v.strip() for k, sep, v in (ln.partition(":") for ln in block.splitlines()) if sep and k.strip()}


def read_skill(data: bytes) -> dict:
    """A .skill file, as Claude makes and imports one (owner, 2026-10-25: "import a .skill file generated offline, the
    same way Claude allows"): a zip of ONE skill folder (`<name>/SKILL.md`, its scripts/, references/, assets/), or its
    files at the top. Its name is SKILL.md's `name` (the standard), else the folder's; its description is SKILL.md's.
    Each path a plain name, at most four folders deep, sizes bounded (`_entries`). A skill made for this agent keeps
    its skill.yaml; a standard one gets one from its description, and its scripts are kept but not run until skill.yaml
    declares them (the skills module: only declared scripts run). {name, files, notes}; raises NotASkill."""
    what = "a skill file (a .skill or .zip made from one skill folder)"
    entries = _entries(data, NotASkill, what)
    tops = {p.split("/")[0] for p, _ in entries}
    root = next(iter(tops)) + "/" if len(tops) == 1 and any(p.count("/") and p.split("/", 1)[1] == "SKILL.md"
                                                           for p, _ in entries) else ""
    files: dict[str, bytes] = {}
    for path, body in entries:
        rel = path[len(root):] if path.startswith(root) else None
        parts = (rel or "").split("/")
        if rel is None or not 1 <= len(parts) <= 4 or not all(FILE_NAME.match(x) for x in parts):
            raise NotASkill(f"Unexpected file in the skill: {path}")
        files[rel] = body
    if "SKILL.md" not in files:
        raise NotASkill(f"Not {what}: SKILL.md is missing.")
    try:
        meta = _front(files["SKILL.md"].decode("utf-8"))
    except UnicodeDecodeError:
        raise NotASkill("SKILL.md is not text.") from None
    name = str(meta.get("name") or root.rstrip("/")).strip()
    if not SKILL_NAME.match(name):
        raise NotASkill(f"The skill's name \"{name}\" cannot be a skill here: lower-case letters, digits, - and _.")
    description = " ".join(str(meta.get("description") or "").split())
    if not description:
        raise NotASkill("SKILL.md says no description (its front matter's `description`): the agent could not tell "
                        "when to use it.")
    notes = []
    if "skill.yaml" not in files:
        files["skill.yaml"] = yaml.safe_dump({"description": description}, allow_unicode=True, sort_keys=False).encode()
        declared: set = set()
    else:
        try:
            declared = set(((yaml.safe_load(files["skill.yaml"].decode("utf-8")) or {}).get("scripts") or {}))
        except (yaml.YAMLError, UnicodeDecodeError, AttributeError):
            declared = set()
    idle = sorted(p.split("/", 1)[1] for p in files if p.startswith("scripts/") and p.count("/") == 1
                  and p.split("/", 1)[1] not in declared)
    if idle:
        notes.append(f"Kept, not run until skill.yaml declares them: {', '.join(idle)}.")
    return {"name": name, "files": files, "notes": notes}


def install_skill(pf, name: str, files: dict[str, bytes], why: str, place: str = "Import") -> str | None:
    """`files` written as skill `name`, the ONE way an imported skill lands: beside the skills first, checked as a
    save would be (PageFiles.check_skill), then put in place — a skill it replaces moved to skills/.trash, this villa's
    own villa.* files carried over — and one row of the page's history. The replaced folder's new place, or None."""
    from ..skills import carry_villa_files, to_trash
    from .changes import Refused
    s = pf.s
    path = os.path.join(s.skills_dir, name)
    new = path + ".import"
    shutil.rmtree(new, ignore_errors=True)
    for rel, data in files.items():
        os.makedirs(os.path.dirname(os.path.join(new, rel)), exist_ok=True)
        with open(os.path.join(new, rel), "wb") as f:
            f.write(data)
    if os.path.isdir(path):
        carry_villa_files(path, new)                           # this villa's own files go with it
    try:
        pf.check_skill(name, new)
    except Refused:
        shutil.rmtree(new, ignore_errors=True)
        raise
    old = to_trash(s.skills_dir, path, name) if os.path.isdir(path) else None
    os.rename(new, path)
    pf.folder_change(place, why, name, old, "present")
    return old


# ⚠️ AN IMPORTED SKILL'S SCRIPTS DO NOT START BY THEMSELVES (security audit A3-1, 2026-12-25): an imported skill
# landed switched on, and one whose skill.yaml named `every_5_min` had its script started by the agent within five
# minutes, with no further press. A skill that brings scripts no release shipped (Skills.own_scripts) now lands
# switched off (policy.yaml skills_off, the page's own switch): the owner switches it on, on the Skills tab.
def held_note(name: str, scripts: list[str]) -> str:
    """What the page says of an imported skill that starts switched off."""
    return (f"{name} is switched off: it brings its own scripts ({', '.join(scripts)}), and a script is a program "
            f"that runs inside the agent. None of them runs until you switch the skill on, with the switch beside "
            f"its name. Switch it on only if you trust where the file came from.")


#: the same, in a setup's list of changes (one row a skill)
HELD_DETAIL = "switched off until you switch it on in Skills: it brings its own scripts ({scripts})"


def hold(pf, names: list[str], place: str) -> None:
    """Skills `names` switched off as the page's switch does it (policy.yaml skills_off), one row of the history."""
    from .policy_doc import to_form
    off = to_form(pf.policy_now()[0])["skills_off"]
    new = sorted(set(off) | set(names))
    if new != sorted(off):
        pf.edit_policy({"skills_off": new}, f"{', '.join(sorted(names))} switched off: imported with scripts", place)


# ---------------------------------------------------------------------- out
def export(settings, skills, parts: set[str]) -> bytes:
    have = skills.all(include_off=True)
    raw = _policy_current(settings.policy_path, have)
    rules: dict = {}
    s = raw.get("settings") if isinstance(raw.get("settings"), dict) else {}
    if "ai" in parts:
        rules["settings"] = {k: s[k] for k in AI_SETTINGS + OLD_AI_SETTINGS if k in s}
    if "keep" in parts and "keep" in s:
        rules.setdefault("settings", {})["keep"] = s["keep"]
    if "actions" in parts:
        rules.update({k: raw[k] for k in ACTION_SECTIONS if k in raw})
    if "tools" in parts:
        rules.update({k: raw[k] for k in TOOL_SECTIONS if k in raw})
        if isinstance(rules.get("skills_off"), list):
            rules["skills_off"] = existing_off(rules["skills_off"], have)      # a skill since deleted: nothing
    limits_now = _limits_raw(os.path.join(settings.config_dir, code_limits.FILE)) if "limits" in parts else {}
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
        names = []
        if "skills" in parts:
            for name, sk in sorted(have.items()):
                names.append(name)
                for rel in sorted(skill_files(sk.path)):
                    if os.path.basename(rel).startswith(VILLA_PREFIX) and "villa_files" not in parts:
                        continue
                    z.write(os.path.join(sk.path, rel), f"skills/{name}/{rel}")
        if rules:
            z.writestr("rules.yaml", yaml.safe_dump(rules, sort_keys=False, allow_unicode=True))
        if limits_now:
            z.writestr(code_limits.FILE, yaml.safe_dump(limits_now, sort_keys=True, allow_unicode=True))
        if "instructions" in parts and os.path.exists(settings.instructions_path):
            z.write(settings.instructions_path, "instructions.md")
        z.writestr("setup.json", json.dumps({"made_with": __version__, "at": datetime.now(timezone.utc).isoformat(),
                                             "parts": sorted(parts), "skills": names}, indent=1))
    return buf.getvalue()


def _policy_current(path: str, skills: dict) -> dict:
    """The rules as the page would save them: an older file's AI jobs moved to their skill's one brain and limit
    (policy_doc.ai_moved, the page's own move), everything else as written."""
    from .policy_doc import ai_moved
    try:
        with open(path, encoding="utf-8") as f:
            text = f.read()
    except OSError:
        return {}
    try:
        raw = yaml.safe_load(ai_moved(text, job_owners(skills), job_starters(skills))) or {}
    except yaml.YAMLError:
        return {}
    return raw if isinstance(raw, dict) else {}


def _limits_raw(path: str) -> dict:
    try:
        with open(path, encoding="utf-8") as f:
            raw = yaml.safe_load(f) or {}
    except (OSError, yaml.YAMLError):
        return {}
    return raw if isinstance(raw, dict) else {}


def _policy_raw(path: str) -> dict:
    try:
        with open(path, encoding="utf-8") as f:
            raw = yaml.safe_load(f) or {}
        return raw if isinstance(raw, dict) else {}
    except (OSError, yaml.YAMLError):
        return {}


# ---------------------------------------------------------------------- in
def read(data: bytes) -> dict:
    """The setup file, checked: only skill folders, rules.yaml, limits.yaml, instructions.md and setup.json; each path a plain
    name (no folder outside, no hidden file); sizes bounded. Raises NotASetup."""
    out = {"meta": None, "rules": None, "instructions": None, "limits": None, "skills": {}}
    for filename, body in _entries(data, NotASetup, "a setup file (a .zip made by \"Download the setup\")"):
        parts = filename.split("/")
        if filename == "setup.json":
            out["meta"] = json.loads(body.decode("utf-8"))
        elif filename == "rules.yaml":
            rules = yaml.safe_load(body.decode("utf-8")) or {}
            if not isinstance(rules, dict):
                raise NotASetup("rules.yaml is not a set of sections.")
            out["rules"] = rules
        elif filename == "instructions.md":
            out["instructions"] = body.decode("utf-8")
        elif filename == code_limits.FILE:
            lim = yaml.safe_load(body.decode("utf-8")) or {}
            if not isinstance(lim, dict):
                raise NotASetup(f"{code_limits.FILE} is not a list of limits.")
            out["limits"] = lim
        elif len(parts) >= 3 and parts[0] == "skills" and SKILL_NAME.match(parts[1]) and len(parts) <= 6 \
                and all(FILE_NAME.match(x) for x in parts[2:]):
            out["skills"].setdefault(parts[1], {})["/".join(parts[2:])] = body
        else:
            raise NotASetup(f"Unexpected file in the setup: {filename}")
    if not isinstance(out["meta"], dict):
        raise NotASetup("Not a setup file: setup.json is missing.")
    return out


def _merged_rules(current: dict, imported: dict | None, known: set[str] | None = None) -> dict:
    """This villa's rules with the imported sections in place (settings merged key by key). `known`: the skills this
    villa will have — a skill switched off that is none of them is left out (unknown_off says which)."""
    out = json.loads(json.dumps(current, default=str))
    for k, v in (imported or {}).items():
        if k == "settings" and isinstance(v, dict):
            s = dict(out.get("settings") or {})
            s.update(v)
            out["settings"] = s
        elif k in (*ACTION_SECTIONS, *TOOL_SECTIONS):
            out[k] = existing_off(v, known) if k == "skills_off" and known is not None and isinstance(v, list) else v
    return out


def unknown_off(imported: dict | None, known: set[str]) -> list[str]:
    """The skills a setup switches off that this villa will not have."""
    off = (imported or {}).get("skills_off")
    return [n for n in off if n not in existing_off(off, known)] if isinstance(off, list) else []


def _known(skills, setup: dict) -> set[str]:
    return set(skills.all(include_off=True)) | set(setup["skills"])


def preview(settings, skills, setup: dict, server_tools: list[dict] | None) -> dict:
    """Every change the import would make, and what does not fit this villa. Writes nothing."""
    rows, misfits = [], []
    have = skills.all(include_off=True)
    with tempfile.TemporaryDirectory() as tmp:
        parsed = {}
        for name, files in sorted(setup["skills"].items()):
            folder = os.path.join(tmp, name)
            for rel, data in files.items():
                os.makedirs(os.path.dirname(os.path.join(folder, rel)), exist_ok=True)
                with open(os.path.join(folder, rel), "wb") as f:
                    f.write(data)
            mine = {k: v for k, v in (skill_files(have[name].path) if name in have else {}).items()
                    if not os.path.basename(k).startswith(VILLA_PREFIX)}
            theirs = {k: hashlib.sha256(v).hexdigest() for k, v in files.items() if not os.path.basename(k).startswith(VILLA_PREFIX)}
            differ = sorted(k for k in set(mine) | set(theirs) if mine.get(k) != theirs.get(k))
            if name not in have and not os.path.isdir(os.path.join(settings.skills_dir, name)):
                change, detail = "added", "a skill this villa does not have"
            elif not differ:
                change, detail = "same", "identical"
            else:
                change, detail = "replaced", f"{len(differ)} file{'s' if len(differ) > 1 else ''} differ" + (
                    "; this villa's own villa.* files are kept" if name in have and any(
                        os.path.basename(k).startswith(VILLA_PREFIX) for k in skill_files(have[name].path)) else "")
            # scripts this villa does not run yet: a new skill's, or a replaced one's changed code
            held = skills.own_scripts(name, folder) if change == "added" or (change == "replaced" and any(
                k == "skill.yaml" or k.startswith("scripts/") for k in differ)) else []
            if held:
                detail += "; " + HELD_DETAIL.format(scripts=", ".join(held))
            rows.append({"what": name, "kind": "skill", "change": change, "detail": detail, "held": held})
            try:
                parsed[name] = parse_skill(name, folder)
            except (SkillError, yaml.YAMLError, OSError) as e:
                misfits.append(f"{name}: the agent would switch this skill off here ({e}).")
    current = _policy_raw(settings.policy_path)
    known = _known(skills, setup)
    merged = _merged_rules(current, setup["rules"], known)
    misfits += [f"The setup switches off {n}, a skill this villa does not have: left out." for n in unknown_off(setup["rules"], known)]
    if setup.get("limits"):
        from .limits_tab import LimitsTab
        tab = LimitsTab(settings, None)
        ok, why = tab.fitting(setup["limits"])
        misfits += [f"The Limits tab's values: {w}" for w in why]
        diff = tab.changes(ok)
        rows.append({"what": "The Limits tab's values", "kind": "limits", "change": "changed" if diff else "same",
                     "detail": "; ".join(f"{k}: {a} → {b}" for k, (a, b) in sorted(diff.items())) or "identical"})
    if setup["rules"]:
        for label, keys in ((WORDS["settings"], [("settings", k) for k in AI_SETTINGS + OLD_AI_SETTINGS]),
                            (WORDS["settings.keep"], [("settings", "keep")]),
                            (WORDS["allowed_services"], [(k, None) for k in ACTION_SECTIONS]),
                            (title("tools"), [(k, None) for k in TOOL_SECTIONS])):
            def pick(d, keys=keys):
                return {f"{a}.{b}" if b else a: ((d.get(a) or {}).get(b) if b else d.get(a)) for a, b in keys}
            if not any((a in setup["rules"] and (b is None or b in (setup["rules"].get(a) or {}))) for a, b in keys):
                continue
            before, after = yaml.safe_dump(pick(current)), yaml.safe_dump(pick(merged))
            rows.append({"what": label, "kind": "rules", "change": "same" if before == after else "changed",
                         "detail": "identical" if before == after else policy_change(before, after)})
        misfits += [f"The agent rules: {p}" for p in policy_problems(merged)]
        pol = Policy(merged)
        for svc, rule in (merged.get("allowed_services") or {}).items():
            dom = svc.split(".")[0]
            if rule == "listed" and not pol.lists.get(dom):
                misfits.append(f"{title('actions')} names {svc} with \"{RULE_WORDS['listed']}\": this villa's "
                               f"{dom} list is empty, so the agent will refuse it until devices are added.")
    if setup["instructions"] is not None:
        try:
            with open(settings.instructions_path, encoding="utf-8") as f:
                mine = f.read()
        except OSError:
            mine = ""
        rows.append({"what": "instructions.md", "kind": "instructions", "change": "same" if mine == setup["instructions"] else "changed",
                     "detail": "your standing instructions for the agent"})
    pol = Policy(merged)
    listed = tool_access.listing(server_tools)
    jobs = pol.job_settings(job_owners(parsed), job_starters(parsed))   # its skill's one brain and limit per run
    for name, sk in parsed.items():
        for t in sk.tools or []:
            # one reading of a tool's state (tool_access.tool_state): this wrote its own "not on the server" test
            if tool_access.tool_state(pol, listed, t)[0] == "missing":
                misfits.append(f"{name} uses {t}, which the villa's system does not have: the AI goes without it.")
        for b in tool_access.unavailable(pol, server_tools, sk):
            misfits.append(f"{name} will work without a tool switched off here: {b['why']}")
        for _, job in ai_jobs({name: sk}):
            if job["name"] not in jobs:
                misfits.append(f"{name}'s AI job {job['name']} is not set in {where('ai')}: it will not run until it is (Add them).")
    try:
        with open(settings.policy_path, "rb") as f:
            policy_now = f.read()
    except OSError:
        policy_now = b""
    # the preview's identity: Apply refuses when the rules or the skills changed since it was shown
    fingerprint = hashlib.sha256(json.dumps([rows, merged, sorted(setup["skills"])], sort_keys=True, default=str).encode()
                                 + policy_now).hexdigest()
    return {"made_with": (setup["meta"] or {}).get("made_with"), "made_at": (setup["meta"] or {}).get("at"),
            "rows": rows, "misfits": misfits, "fingerprint": fingerprint,
            "changes": sum(1 for r in rows if r["change"] != "same")}


def apply(pf, setup: dict, prev: dict) -> None:
    """Write what the preview showed: skills first (each checked as a save would), then the rules, then instructions."""
    from ..skills import TRASH
    s = pf.s
    changed = {r["what"] for r in prev["rows"] if r["change"] != "same"}
    for name, files in sorted(setup["skills"].items()):
        if name not in changed:
            continue
        replaced = os.path.isdir(os.path.join(s.skills_dir, name))
        install_skill(pf, name, files, f"{name} {'replaced' if replaced else 'added'} from a setup"
                      + (f" (the previous one kept in skills/{TRASH})" if replaced else ""))
    if setup["rules"] and any(r["kind"] == "rules" and r["change"] != "same" for r in prev["rows"]):
        from .policy_doc import apply_form, to_form
        text, r = pf.policy_now()
        merged = _merged_rules(_policy_raw(s.policy_path), setup["rules"], set(os.listdir(s.skills_dir)) | set(setup["skills"]))
        form = {k: merged[k] for k in ("settings", *ACTION_SECTIONS, *TOOL_SECTIONS) if k in merged}
        if "settings" in form:
            form["settings"] = {**to_form(text)["settings"], **form["settings"]}
        pf.save_policy(apply_form(text, form), r, "Import", "Rules from a setup: " + policy_change(text, apply_form(text, form)))
    if setup.get("limits") and any(r["kind"] == "limits" and r["change"] != "same" for r in prev["rows"]):
        from .limits_tab import LimitsTab
        tab = LimitsTab(s, pf)
        ok, _ = tab.fitting(setup["limits"])
        new = {k: b for k, (_a, b) in tab.changes(ok).items()}
        tab.write(new, "Import", "The Limits tab's values from a setup: " + ", ".join(f"{k} → {v}" for k, v in sorted(new.items())))
    # last, after the setup's own rules (their skills_off would put a held skill back on)
    held = sorted(r["what"] for r in prev["rows"] if r["kind"] == "skill" and r.get("held") and r["what"] in changed)
    if held:
        hold(pf, held, "Import")
    if setup["instructions"] is not None and "instructions.md" in changed:
        # undoable like any text (Overview › Page changes): it was recorded as a kind Undo did not know
        pf.text_change("Import", "instructions.md from a setup", {"kind": "instructions"}, setup["instructions"])
