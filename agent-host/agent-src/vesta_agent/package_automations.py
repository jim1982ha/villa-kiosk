"""The Automations tab: the villa's automations kept in its package files, read, and their settings changed there.

⚠️ THE OWNER'S DECISIONS (2027-01-02). The automations stay in the package files; the page shows every one built on a
blueprint and changes its settings and its description, nothing else: no on/off, no rename, none added or deleted, never a
blueprint. Written only on a person's Save on the page (app.on_request, kind "automations"): no skill, job or AI answer
reaches this module, and the client it writes with is the only one that may (read_guard.PAGE_TOOLS).

A save reads the file again first. An edited automation that changed since the page was opened stops it: nothing is
written, both values are told. Another automation's change is kept and told. Then it is all or nothing: every file
written, every edited automation read back from the villa's system; one that does not load puts every file back.

⚠️ NEVER A SIREN (agent-host/CLAUDE.md): a siren is not accepted as a setting's device, so no automation can be pointed at
one from here; one already in the file stays as it is.
"""
from __future__ import annotations

import io
import json
import logging
import re
import time
from collections import Counter
from datetime import datetime, timedelta, timezone

import yaml
from ruamel.yaml import YAML
from ruamel.yaml.comments import CommentedMap, CommentedSeq
from ruamel.yaml.scalarstring import DoubleQuotedScalarString, LiteralScalarString

from vesta_shared.ha_client import HAError
from vesta_shared.limits import limit

log = logging.getLogger("vesta.automations")

KEY = "automation"
ENTITY = re.compile(r"[a-z_]+\.[a-z0-9_]+")
TIME = re.compile(r"([01]\d|2[0-3]):[0-5]\d:[0-5]\d")
COMMENT = re.compile(r"(?:^|(?<=\s))#[^\n]*", re.M)
#: how ha-mcp ends a preview it cut (200 lines)
CUT = "... diff truncated"
UNITS = {"days": 86400, "hours": 3600, "minutes": 60, "seconds": 1}
DESCRIPTION = {"n": "Description", "t": "text", "ml": True, "o": []}


def loaded_seconds() -> int:
    """How long a saved automation may take to be running again before the save is put back."""
    return limit("automations.loaded_seconds", 20, unit="seconds", group="read", lo=5, hi=120,
                 says="Maximum waiting time for saved automations to restart.",
                 reached="The previous version is restored.", told="person")


def chart_hours() -> int:
    return limit("automations.chart_hours", 24, unit="hours", group="read", lo=1, hi=168,
                 says="Period displayed in the automation chart.",
                 reached="Earlier readings are not displayed.", told="")


# ------------------------------------------------------------------ YAML: read as the villa's system reads it, comments kept
class _Plain(yaml.SafeLoader):
    """The values as the villa's system reads them; a tag (!secret, !input) stays its own text."""


_Plain.add_multi_constructor("!", lambda loader, suffix, node: f"!{suffix} {getattr(node, 'value', '')}".strip()
                             if isinstance(node, yaml.ScalarNode) else f"!{suffix}")


def parse(text: str):
    return yaml.load(text, _Plain)  # noqa: S506 — _Plain is a SafeLoader


def _round(text: str) -> YAML:
    y = YAML(typ="rt")
    y.preserve_quotes = True
    y.width = 2 ** 31                                  # a long line is never wrapped: only the edited lines change
    first = next((ln for ln in text.split("\n") if ln.strip() and not ln.lstrip().startswith("#")), "- ")
    dash = len(first) - len(first.lstrip())
    y.indent(mapping=2, sequence=dash + 2, offset=dash)
    return y


def _scalar(v):
    """⚠️ A WORD THAT YAML READS AS SOMETHING ELSE IS QUOTED: `on` is true and 10:00:00 is 36000 for the villa's system."""
    if not isinstance(v, str):
        return v
    if "\n" in v:
        return LiteralScalarString(v)
    try:
        plain = yaml.safe_load(v) == v
    except yaml.YAMLError:
        plain = False
    return v if plain else DoubleQuotedScalarString(v)


def _node(v):
    if isinstance(v, list):
        return CommentedSeq([_node(x) for x in v])
    if isinstance(v, dict):
        return CommentedMap((_scalar(k), _node(x)) for k, x in v.items())
    return _scalar(v)


def edited(text: str, edits: dict[str, dict]) -> str:
    """`text` (the automations of one file) with each automation's settings changed: {id: {setting: value}}, None taking
    the setting out of the file. Every other line stays as it was, comments included; checked by reading it again."""
    y = _round(text)
    doc = y.load(text)
    want = parse(text)
    own: list[str] = []                                 # the remark on a removed setting's own line goes with it
    for live, plain in zip(doc, want, strict=True):
        for k, v in edits.get(str(plain.get("id")), {}).items():
            for a, value in ((live, _node(v)), (plain, v)):
                node = a if k == "description" else a["use_blueprint"].setdefault("input", {})
                if v is None:
                    if a is live and (said := (node.ca.items.get(k) or [None] * 3)[2]):
                        own += _comments(said.value.split("\n")[0])
                    node.pop(k, None)
                else:
                    node[k] = value
    out = io.StringIO()
    y.dump(doc, out)
    new = out.getvalue()
    if parse(new) != want:
        raise ValueError("the edited text does not read back as asked")
    # a comment inside a list that is replaced goes with it, and nothing else here would say so
    if lost := Counter(_comments(text)) - Counter(_comments(new)) - Counter(own):
        raise Uncommented(next(iter(lost)))
    return new


def _comments(text: str) -> list[str]:
    """Every comment of this YAML text; a "#" inside a value is none."""
    values = [(t.start_mark.index, t.end_mark.index) for t in yaml.scan(text) if isinstance(t, yaml.ScalarToken)]
    return [m[0].strip() for m in COMMENT.finditer(text) if not any(a <= m.start() < b for a, b in values)]


# ------------------------------------------------------------------ what the page shows
def _fields(text: str) -> tuple[dict, list]:
    """A blueprint's settings by name, and its sections in order [[title, [names]]]."""
    fields: dict[str, dict] = {}
    sections: list = []

    def field(k, v):
        sel = v.get("selector") or {}
        kind = next(iter(sel), "text")
        q = sel.get(kind) or {}
        options = [[str(o["value"]), str(o.get("label") or o["value"])] if isinstance(o, dict) else [str(o), str(o)]
                   for o in q.get("options") or []]
        domains = q.get("domain")
        if domains is None:
            flt = q.get("filter") or []
            domains = [d for f in ([flt] if isinstance(flt, dict) else flt) for d in _list(f.get("domain"))] or None
        fields[k] = {"n": v.get("name") or k, "h": " ".join(str(v.get("description") or "").split()), "t": kind,
                     "d": v.get("default"), "req": "default" not in v, "m": bool(q.get("multiple")),
                     "u": q.get("unit_of_measurement") or "", "lo": q.get("min"), "hi": q.get("max"),
                     "dom": _list(domains) or None, "ml": bool(q.get("multiline")), "o": options,
                     "own": bool(q.get("custom_value"))}
    for k, v in (((parse(text) or {}).get("blueprint") or {}).get("input") or {}).items():
        v = v or {}
        if "input" in v:
            for kk, vv in (v["input"] or {}).items():
                field(kk, vv or {})
            sections.append([v.get("name") or k, list(v["input"] or {})])
        else:
            field(k, v)
            sections.append([None, [k]])
    return fields, sections


def _list(v) -> list:
    return [] if v is None or v == "" else list(v) if isinstance(v, (list, tuple)) else [v]


def _own(a: dict) -> dict:
    """What the page may change of an automation: its description and its blueprint's settings."""
    return {"description": a.get("description") or "", **((a.get("use_blueprint") or {}).get("input") or {})}


def _whole(v):
    """5.0 is 5: the browser sends the one back for the other, and it read as someone else's change on every save."""
    if isinstance(v, dict):
        return {k: _whole(x) for k, x in v.items()}
    if isinstance(v, list):
        return [_whole(x) for x in v]
    return int(v) if isinstance(v, float) and v.is_integer() else v


def _same(a, b) -> bool:
    return json.dumps(_whole(a), sort_keys=True, default=str) == json.dumps(_whole(b), sort_keys=True, default=str)


def _name(a: dict) -> str:
    """An automation's short name: its title without the family before "---" and the [package] after it."""
    return str(a.get("alias") or a.get("id")).split("---", 1)[-1].replace("[package]", "").strip()


class PackageAutomations:
    def __init__(self, client, history=None, siren: str | None = None, clock=time):
        self.ha, self.history, self.siren, self.clock = client, history, siren, clock

    # -------------------------------------------------------------- reading
    def files(self) -> dict[str, str]:
        """{package file: its automations' text, comments kept}."""
        body = self.ha.tool("ha_config_get_yaml", {"yaml_path": KEY, "file": "packages/*.yaml", "include_content": True})
        return {m["file"]: m["content"] for m in body.get("matches") or [] if m.get("content")}

    @staticmethod
    def built(files: dict[str, str]) -> dict[str, dict]:
        """{id: automation} of every automation built on a blueprint, each with its `file`."""
        out: dict[str, dict] = {}
        for file, text in files.items():
            for a in parse(text) or []:
                if isinstance(a, dict) and a.get("id") and (a.get("use_blueprint") or {}).get("path"):
                    # as the page will hold it: a date of the file is its text
                    out[str(a["id"])] = {**json.loads(json.dumps(a, default=str)), "file": file}
        return out

    def running(self) -> dict[str, str]:
        """{automation id: its state} as the villa's system runs them now."""
        said = self.ha.template("{% for s in states.automation %}{{ s.attributes.id }}|{{ s.state }}\n{% endfor %}")
        return dict(ln.strip().rsplit("|", 1) for ln in str(said).split("\n") if "|" in ln)

    def started(self) -> dict[str, str]:
        """{automation id: the moment it last started or was switched} — it moves when a saved change is taken in."""
        said = self.ha.template("{% for s in states.automation %}{{ s.attributes.id }}|{{ s.last_changed.timestamp() }}\n{% endfor %}")
        return dict(ln.strip().rsplit("|", 1) for ln in str(said).split("\n") if "|" in ln)

    def blueprint(self, path: str) -> str:
        body = self.ha.tool("ha_manage_blueprints", {"action": "get", "domain": KEY, "path": path})
        return (body.get("data") or body).get("yaml") or ""

    def devices(self) -> dict[str, dict]:
        """Every device the villa has: {id: {n: name, a: room, s: state, u: unit, dev: its device page}}."""
        out: dict[str, dict] = {}
        size = limit("automations.devices_page", 400, unit="devices", group="read", lo=50, hi=2000,
                     says="Number of devices per retrieval for the device selection.",
                     reached="Further devices are retrieved with the next page.", told="")
        start = 0
        while True:
            said = str(self.ha.template(
                # the first line keeps the answer a text: a lone row would come back as a list
                "#\n{% for s in (states | list)[" + f"{start}:{start + size}" + "] %}{{ [s.entity_id, s.name, "
                "area_name(s.entity_id) or '', s.state[:40], s.attributes.unit_of_measurement | default('', true), "
                "device_id(s.entity_id) or ''] | to_json }}\n{% endfor %}"))
            rows = [json.loads(ln) for ln in said.split("\n") if ln.strip().startswith("[")]
            for eid, name, area, state, unit, dev in rows:
                out[eid] = {"n": name, "a": area, "s": state, "u": unit, "dev": dev}
            start += size
            if len(rows) < size:
                return out

    def read(self) -> dict:
        autos = self.built(self.files())
        states = self.running()
        bps, secs, unread = {}, {}, []
        for path in sorted({a["use_blueprint"]["path"] for a in autos.values()}):
            try:
                text = self.blueprint(path)
                bps[path], secs[path] = _fields(text)
                if not bps[path]:
                    raise KeyError("no settings")
            except (HAError, yaml.YAMLError, KeyError, TypeError) as e:
                log.warning("the blueprint %s could not be read: %s", path, e)
                # its automations cannot be shown without it: said on the page, the others stay
                bps.pop(path, None)
                unread.append(path)
        autos = {i: a for i, a in autos.items() if a["use_blueprint"]["path"] in bps}
        devices = self.devices()
        used = set(re.findall(r'"([a-z_]+\.[a-z0-9_]+)"', json.dumps([_own(a) for a in autos.values()], default=str)))
        wanted = {d for f in bps.values() for x in f.values() if x["t"] == "entity" for d in (x["dom"] or ["*"])}
        ents = {e: v for e, v in devices.items() if e in used or "*" in wanted or e.split(".")[0] in wanted}
        for e in used - set(devices):
            if any(e in _list(v) for a in autos.values() for k, v in _own(a).items()
                   if (bps[a["use_blueprint"]["path"]].get(k) or {}).get("t") == "entity"):
                ents[e] = {"n": e, "miss": True}
        return {"ok": True, "autos": self._rows(autos, states), "bps": bps, "secs": secs, "ents": ents,
                "sirens": sorted(e for e in ents if self._siren(e)), "hours": chart_hours(), "zone": self.ha.zone,
                "unread": unread}

    @staticmethod
    def _rows(autos: dict[str, dict], states: dict[str, str]) -> list[dict]:
        return [{"id": i, "alias": a.get("alias") or i, "n": _name(a), "path": a["use_blueprint"]["path"],
                 "b": a["use_blueprint"]["path"].rsplit("/", 1)[-1].rsplit(".", 1)[0], "file": a["file"],
                 "on": states.get(i) == "on", "d": a.get("description") or "",
                 "i": a["use_blueprint"].get("input") or {}} for i, a in autos.items()]

    def readings(self, ids: list) -> dict:
        """Every recorded reading of these sensors over the chart's period: {id: [[moment in ms, number or None]]}."""
        ids = [str(i) for i in ids if ENTITY.fullmatch(str(i))][:12]
        end = datetime.now(timezone.utc)
        start = end - timedelta(hours=chart_hours())
        out = {}
        for eid, rows in self.ha.history(ids, start, end).items():
            line = []
            for r in rows:
                at = datetime.fromisoformat(str(r.get("last_changed") or r.get("last_updated")).replace("Z", "+00:00"))
                try:
                    v = float(r.get("state"))
                except (TypeError, ValueError):
                    v = None                             # unavailable: no reading, a gap on the chart
                line.append([int(max(at, start).timestamp() * 1000), v])
            out[eid] = line
        return {"ok": True, "readings": out, "start": int(start.timestamp() * 1000), "end": int(end.timestamp() * 1000)}

    # -------------------------------------------------------------- what a value must be
    def _siren(self, eid: str) -> bool:
        return eid.split(".")[0] == "siren" or eid == self.siren

    def problem(self, f: dict | None, v, before) -> str | None:
        """Why the blueprint cannot take this value, or None."""
        if f is None:
            return "Field no longer used by its blueprint."
        if v is None:
            return "Required field missing." if f.get("req") else None
        t = f["t"]
        if t == "number":
            if isinstance(v, bool) or not isinstance(v, (int, float)):
                return "Number required."
            if (f["lo"] is not None and v < f["lo"]) or (f["hi"] is not None and v > f["hi"]):
                return f"Permitted range: {f['lo']} to {f['hi']}."
            return None
        if t == "boolean":
            return None if isinstance(v, bool) else "Active or inactive required."
        if t == "duration":
            ok = isinstance(v, dict) and v and all(k in UNITS and isinstance(n, int) and not isinstance(n, bool) and n >= 0
                                                   for k, n in v.items())
            return None if ok else "Invalid duration."
        if t == "time":
            return None if isinstance(v, str) and TIME.fullmatch(v) else "Invalid time. Format: HH:MM"
        if t == "select":
            known = {o[0] for o in f["o"]}
            if isinstance(v, list) != f["m"] or (not f["own"] and not {str(x) for x in _list(v)} <= known):
                return "Value not in the list of permitted values."
            return None
        if t == "entity":
            ids = _list(v)
            if isinstance(v, list) and not f["m"] and not isinstance(before, list):
                return "One device only."
            if not all(isinstance(x, str) and ENTITY.fullmatch(x) for x in ids):
                return "Invalid device."
            if any(self._siren(x) for x in set(ids) - set(_list(before))):
                return "Sirens cannot be assigned on this page."
            return "Required field missing." if f.get("req") and not ids else None
        if t == "text":
            ok = all(isinstance(x, str) for x in v) if isinstance(v, list) and f["m"] else isinstance(v, str)
            return None if ok else "Text required."
        if t == "object":
            ok = isinstance(v, dict) and all(isinstance(k, str) and isinstance(x, str) for k, x in v.items())
            return None if ok else "Invalid value."
        return "Field not maintained on this page."

    # -------------------------------------------------------------- saving
    def _write(self, file: str, old: str, new: str) -> dict:
        """One file's automations written, when the villa's system would change exactly these lines and no other."""
        args = {"yaml_path": KEY, "file": file, "action": "replace", "content": new, "MandatoryBPS": False}
        seen = self.ha.tool("ha_config_set_yaml", args)
        if not seen.get("preview"):
            raise HAError("the write was not previewed first")
        want = Counter(ln.strip() for ln in new.split("\n"))
        want.subtract(Counter(ln.strip() for ln in old.split("\n")))
        got: Counter = Counter()
        diff = str(seen.get("diff") or "")
        for ln in diff.split("\n"):
            if ln[:1] in "+-" and not ln.startswith(("+++", "---")) and ln:
                got[ln[1:].strip()] += 1 if ln[0] == "+" else -1
        if CUT in diff:
            # a long save: only its first lines are shown, so the file is read again instead
            if self.files().get(file) != old:
                raise Changed(file)
        elif {k: n for k, n in want.items() if n and k} != {k: n for k, n in got.items() if n and k}:
            raise Changed(file)
        done = self.ha.tool("ha_config_set_yaml", {**args, "confirm_token": seen.get("confirm_token")})
        if not done.get("written"):
            raise Changed(file)
        return done

    def _loaded(self, ids: list[str]) -> list[str]:
        """The automations of `ids` the villa's system does not run after a save ([] when every one is back). A villa that
        does not answer is asked again until the time is up; not heard, none of them is known to run."""
        until = self.clock.monotonic() + loaded_seconds()
        while True:
            try:
                states = self.running() if ids else {}
            except HAError as e:
                log.warning("the automations could not be read after a write: %s", e)
                states = {}
            bad = [i for i in ids if states.get(i) not in ("on", "off")]
            if not bad or self.clock.monotonic() >= until:
                return bad
            self.clock.sleep(1)

    def save(self, edits: dict, seen: dict, step=lambda n: None, only_these: bool = False, place: str = "Automations",
             what=None) -> dict:
        """Write `edits` {id: {setting: value or None}}. `seen`: each automation's settings as the page showed them.
        `only_these`: a reversal compares the settings it puts back, not the whole automation."""
        step(0)
        files = self.files()
        autos = self.built(files)
        edits = {str(i): dict(e) for i, e in edits.items() if e}
        gone = [i for i in edits if i not in autos]
        if gone or not edits:
            return {"ok": False, "error": "Automation no longer in the package files." if gone else "No changes to save."}
        clash, kept = [], []
        for i, was in seen.items():
            if i not in autos:
                continue
            now = _own(autos[i])
            keys = edits.get(i, {}) if only_these else {**was, **now}
            moved = [{"id": i, "k": k, "was": was.get(k), "now": now.get(k)} for k in keys
                     if not _same(was.get(k), now.get(k))]
            (clash if i in edits else kept).extend(moved)
        if clash:
            return {"ok": False, "clash": clash, "autos": self._rows(autos, self.running())}
        fields, wrong = {}, []
        for i, e in edits.items():
            path = autos[i]["use_blueprint"]["path"]
            if path not in fields:
                fields[path] = _fields(self.blueprint(path))[0]
            for k, v in e.items():
                f = DESCRIPTION if k == "description" else fields[path].get(k)
                if why := self.problem(f, v, _own(autos[i]).get(k)):
                    wrong.append({"id": i, "k": k, "why": why})
        if wrong:
            return {"ok": False, "invalid": wrong}
        ran, since = self.running(), self.started()
        new = {}
        for file, text in files.items():
            mine = {i: e for i, e in edits.items() if autos[i]["file"] == file}
            if mine:
                try:
                    new[file] = edited(text, mine)
                except Uncommented as e:
                    return {"ok": False, "error": f"The change removes a comment from {file}: {e}. Edit this automation in the file."}
        step(1)
        written, why, unsure, unlogged = [], {}, None, False
        back = lambda said: self._back(files, new, written, ran, step, said)  # noqa: E731
        try:
            for file, text in new.items():
                written.append(file)
                said = self._write(file, files[file], text)
                why |= {str(x.get("id")): str(x.get("validation_error") or "") for x in said.get("config_check_invalid_items") or []
                        if isinstance(x, dict) and x.get("domain", KEY) == KEY}
                if said.get("reload_error"):
                    raise HAError(f"Automations not restarted: {said['reload_error']}")
                if said.get("config_check") in ("errors", "unavailable"):
                    unsure = unsure or str(said.get("config_check_errors") or said.get("config_check_error") or "not verified")
            step(2)
            bad = self._loaded(list(edits))
            old = self._not_restarted(list(edits), since) if unsure and not bad else []
        except Changed:
            written.pop()
            return back({"error": "Concurrent change detected in the package file."})
        except Exception as e:  # noqa: BLE001 — ⚠️ WHATEVER FAILS ONCE A FILE IS WRITTEN PUTS IT BACK: a file left changed was told as not saved
            log.warning("automations not saved: %s: %s", type(e).__name__, e)
            return back({"error": str(e) if isinstance(e, HAError) else f"Processing error ({type(e).__name__})."})
        if bad:
            return back({"refused": bad, "why": next((why[i] for i in bad if why.get(i)), None)})
        if old:
            # ⚠️ A CONFIGURATION WITH AN ERROR ANYWHERE CAN SKIP THE RESTART AND SAY NOTHING: the previous settings then still
            # run, "on", while the file and the page say the new ones
            return back({"refused": old, "why": f"Automation not restarted. Configuration check of the villa's system: {unsure}"})
        for i, e in edits.items():
            was, name = _own(autos[i]), _name(autos[i])
            path = autos[i]["use_blueprint"]["path"]
            line = what(i) if what else f"{name}: " + "; ".join(
                f"{(DESCRIPTION if k == 'description' else fields[path][k])['n']}: "
                f"{words(fields[path].get(k), was.get(k))} → {words(fields[path].get(k), v)}" for k, v in e.items())
            try:
                if self.history:
                    self.history.record(place, line, {"kind": "automation", "id": i, "name": name},
                                        json.dumps({k: was.get(k) for k in e}), json.dumps(e))
            except Exception:  # noqa: BLE001 — the villa runs the new settings: saved, its line missing and said so
                log.exception("a saved change is not in the change log")
                unlogged = True
        # from what was read and written: a villa that stops answering now has saved all the same
        return {"ok": True, "saved": list(edits), "kept": kept, "unlogged": unlogged,
                "autos": self._rows(self.built({**files, **new}), ran)}

    def _not_restarted(self, ids: list[str], since: dict[str, str]) -> list[str]:
        try:
            now = self.started()
        except HAError:
            return ids
        return [i for i in ids if now.get(i) == since.get(i)]

    def _back(self, files, new, written, ran, step, said: dict) -> dict:
        """Every file this save changed put back as it was. `written`: whether one was changed; `restored`: whether the
        villa's system confirms it runs what ran before (`ran`). A villa that does not answer is asked again."""
        step(3)
        ids, changed, ok = [], False, True
        for file in written:
            until = self.clock.monotonic() + loaded_seconds()
            while True:
                try:
                    if self.files().get(file) == files[file]:
                        break                              # never written, or back already
                    changed = True
                    done = self._write(file, new[file], files[file])
                    if not done.get("reload_error"):
                        break
                    log.error("%s is restored, its automations not restarted: %s", file, done["reload_error"])
                    ok = False
                    break
                except Exception as e:  # noqa: BLE001 — told as not restored, never lost
                    log.error("the previous version of %s could not be restored: %s", file, e)
                    if isinstance(e, Changed) or self.clock.monotonic() >= until:
                        ok, changed = False, True
                        break
                    self.clock.sleep(1)
            ids += [str(a["id"]) for a in parse(files[file]) if isinstance(a, dict) and ran.get(str(a.get("id"))) in ("on", "off")]
        return {"ok": False, "restored": ok and not (changed and self._loaded(ids)), "written": changed, **said}

    def undo(self, cid: int, step=lambda n: None) -> dict:
        """One line of the Change Log put back: only its own settings, and only while they still hold what it left."""
        from .ui.changes import undoable
        ch = self.history.get(cid)
        if not ch or ch["target"].get("kind") != "automation" or not undoable(ch):
            return {"ok": False, "error": "This change cannot be reversed."}
        i = str(ch["target"]["id"])
        before, after = json.loads(ch["before"]), json.loads(ch["after"])
        res = self.save({i: before}, {i: after}, step, only_these=True, place="Undo", what=lambda _: f"Reversal: {ch['what']}")
        if res.get("ok") and not res["unlogged"]:
            self.history.mark_undone(cid, max(r["id"] for r in self.history.rows(1)))
        elif res.get("clash"):
            res = {"ok": False, "error": "Subsequent change detected. Reverse the later change first."}
        elif res.get("invalid"):
            res = {"ok": False, "error": res["invalid"][0]["why"]}
        elif res.get("refused"):
            res = {"ok": False, "error": "Validation failed. " + (
                "Current version retained." if res["restored"] else "The package file requires verification.")}
        return res


class Uncommented(Exception):
    """The edit would take this comment out of the file."""


class Changed(Exception):
    """The file is not what this save read: someone wrote it in between."""


def words(f: dict | None, v) -> str:
    """A setting's value for the Change Log's line."""
    f = f or {}
    if v is None or v == "" or v == []:
        return "empty"
    if isinstance(v, bool):
        return "on" if v else "off"
    if f.get("t") == "duration" and isinstance(v, dict):
        n, out = sum(UNITS.get(k, 0) * (x or 0) for k, x in v.items()), []
        for unit, size in (("d", 86400), ("h", 3600), ("min", 60), ("s", 1)):
            if n >= size:
                out.append(f"{n // size}{unit}")
                n %= size
        return " ".join(out) or "0s"
    if f.get("t") == "entity":
        ids = _list(v)
        return ids[0] if len(ids) == 1 else f"{len(ids)} devices"
    if f.get("t") == "select" and not isinstance(v, list):
        return next((label for value, label in f["o"] if value == str(v)), str(v))
    if isinstance(v, (list, dict)):
        return f"{len(v)} item{'s' if len(v) != 1 else ''}"
    text = str(v) + (f.get("u") or "" if f.get("t") == "number" else "")
    return text if len(text) <= 60 else text[:59] + "…"
