"""The Automations tab: the villa's automations kept in its package files, read, and their settings changed there.

⚠️ THE OWNER'S DECISIONS (2027-01-02). The automations stay in the package files; the page shows every one built on a
blueprint, changes its settings and its description, creates one and deletes one (asked for the same day): no on/off, no
rename, never a blueprint. Written only on a person's Save on the page (app.on_request, kind "automations"): no skill, job or AI answer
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
NAME = re.compile(r"[a-z0-9_]{1,60}")
ENTITY = re.compile(r"[a-z_]+\.[a-z0-9_]+")
TIME = re.compile(r"([01]\d|2[0-3]):[0-5]\d:[0-5]\d")
COMMENT = re.compile(r"(?:^|(?<=\s))#[^\n]*", re.M)
#: how ha-mcp ends a preview it cut (200 lines)
CUT = "... diff truncated"
#: the kinds of field the page has
EDITED = ("number", "boolean", "duration", "time", "select", "entity", "text", "object")
UNITS = {"days": 86400, "hours": 3600, "minutes": 60, "seconds": 1}
DESCRIPTION = {"n": "Description", "t": "text", "ml": True, "o": []}


#: how long a deleted automation's name is tried again for, a person waiting at the window
FORGET_SECONDS = 3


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


def _places(text: str) -> list[dict]:
    """Where each automation stands in `text`: {id, path, first, last} (its own lines, `last` its last line with a value:
    the comments and empty lines after it belong to what follows)."""
    lines, out = text.split("\n"), []
    seq = yaml.compose(text, _Plain)
    ends = [t.end_mark for t in yaml.scan(text) if isinstance(t, (yaml.ScalarToken, yaml.FlowSequenceEndToken, yaml.FlowMappingEndToken))]
    for n, plain in zip(seq.value if seq else [], parse(text) or [], strict=True):
        first = n.start_mark.line
        # a text of several lines ends at the start of the line after it
        last = max(m.line - (1 if m.column == 0 else 0) for m in ends if n.start_mark.index < m.index <= n.end_mark.index)
        while last > first and not lines[last].strip():
            last -= 1
        a = plain if isinstance(plain, dict) else {}
        out.append({"id": str(a.get("id")), "path": (a.get("use_blueprint") or {}).get("path"), "first": first, "last": last})
    return out


def without(text: str, aid: str) -> tuple[str, dict]:
    """`text` without the automation `aid`, and what puts it back: {text: its own lines, after: the id of the one before
    it (None: it was the first), lead: the comments and empty lines between the two}. ⚠️ A comment above it stays."""
    places = _places(text)
    n = next(i for i, p in enumerate(places) if p["id"] == aid)
    lines, p = text.split("\n"), places[n]
    new = "\n".join(lines[:p["first"]] + lines[p["last"] + 1:])
    if [x for x in parse(text) if str(x.get("id")) != aid] != (parse(new) or []):
        raise ValueError("the text without this automation does not read back as asked")
    return new, {"text": "\n".join(lines[p["first"]:p["last"] + 1]), "after": places[n - 1]["id"] if n else None,
                 "lead": p["first"] - (places[n - 1]["last"] + 1 if n else 0)}


def within(text: str, block: str, after: str | None, lead: int = 0) -> str:
    """`text` with the lines `block` (one automation) `lead` lines after the automation `after`; first when None, last
    when it is not there any more."""
    places, lines = _places(text), text.split("\n")
    n = -1 if after is None else next((i for i, p in enumerate(places) if p["id"] == after), len(places) - 1)
    at = (places[n]["last"] + 1 if n >= 0 else 0) + lead
    if n + 1 < len(places):
        at = min(at, places[n + 1]["first"])
    new = "\n".join(lines[:at] + block.split("\n") + lines[at:])
    one = parse(block + "\n")[0]                         # a text of several lines ends with its line
    if [x for x in parse(new) if str(x.get("id")) != str(one["id"])] != (parse(text) or []) or one not in parse(new):
        raise ValueError("the text with this automation does not read back as asked")
    return new


def written_as(text: str, a: dict) -> str:
    """One automation as the lines `text` writes its own in."""
    out = io.StringIO()
    _round(text).dump(CommentedSeq([_node(a)]), out)
    return out.getvalue().rstrip("\n")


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

    def named(self) -> dict[str, str]:
        """{automation id: its name in the villa's system (automation.…)}, asked as `running` is."""
        said = self.ha.template("{% for s in states.automation %}{{ s.attributes.id }}|{{ s.entity_id }}\n{% endfor %}")
        return dict(ln.strip().rsplit("|", 1) for ln in str(said).split("\n") if "|" in ln)

    def _forget(self, ids, names: dict[str, str] | None = None) -> None:
        """⚠️ A DELETED AUTOMATION STAYED LISTED, UNAVAILABLE (the owner's first delete, 2027-01-02): the villa's system keeps
        the name of one taken out of a file. `ids`: those the villa is known not to run any more; put back within 30 days,
        one finds its label and room again. Left there when this fails: the delete itself is done.
        ⚠️ `names` IS READ BEFORE THE FILE IS WRITTEN: asked just after a delete which names are left over, the villa's
        system refused, once and then for 20s (the owner's second and third deletes), and the person waited for it."""
        if not ids:
            return
        until = self.clock.monotonic() + FORGET_SECONDS
        left = list(ids)
        while True:
            try:
                names = self.named() if names is None else names
                while left:
                    if left[0] in names:
                        self.ha.tool("ha_remove_entity", {"entity_id": names[left[0]]})
                    left.pop(0)
                return
            except Exception as e:  # noqa: BLE001 — the file is written: whatever fails here, the delete is done and told so
                if not isinstance(e, HAError) or self.clock.monotonic() >= until:
                    log.warning("a deleted automation is still listed as unavailable: %s: %s", type(e).__name__, e)
                    return
            self.clock.sleep(1)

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

    def _loaded(self, ids: list[str], gone: tuple = ()) -> list[str]:
        """The automations of `ids` the villa's system does not run after a save, and those of `gone` (deleted) it still
        runs ([] when all is as asked). A villa that does not answer is asked again until the time is up; not heard,
        none of them is known to be."""
        until = self.clock.monotonic() + loaded_seconds()
        while True:
            try:
                states = self.running() if ids or gone else {}
            except HAError as e:
                log.warning("the automations could not be read after a write: %s", e)
                states = None
            bad = [i for i in ids if (states or {}).get(i) not in ("on", "off")] + [
                i for i in gone if states is None or states.get(i) in ("on", "off")]
            if not bad or self.clock.monotonic() >= until:
                return bad
            self.clock.sleep(1)

    def _new(self, m: dict, autos: dict[str, dict], files: dict[str, str], taken: set) -> tuple[dict, dict]:
        """A new automation as its file will hold it, and {the lines, its file, the one it goes after}. Named as the others
        of its blueprint are, in the file most of them are in. Raises ValueError saying what is missing."""
        like = [a for a in autos.values() if a["use_blueprint"]["path"] == m.get("path")]
        name = str(m.get("name") or "")
        if not like:
            raise ValueError("Blueprint not in use in the package files.")
        if not NAME.fullmatch(name):
            raise ValueError("Invalid name. Permitted characters: lower-case letters, digits and _.")
        file = Counter(a["file"] for a in like).most_common(1)[0][0]
        last = [a for a in like if a["file"] == file][-1]
        family, sep, rest = str(last.get("alias") or "").partition("---")
        alias = (family + sep if sep else "") + name + (" [package]" if (rest or family).rstrip().endswith("[package]") else "")
        # the whole title: two blueprints may each have a "pool_pump"
        if alias in {a.get("alias") for a in autos.values()} | taken:
            raise ValueError(f"Name already in use: {name}.")
        aid = int(time.time() * 1000)
        while str(aid) in autos or str(aid) in {str(x.get("id")) for t in files.values() for x in parse(t) or [] if isinstance(x, dict)}:
            aid += 1
        a = {"id": str(aid), "alias": alias, "description": str(m.get("description") or ""),
             "use_blueprint": {"path": m["path"], "input": dict(m.get("i") or {})}}
        if not a["description"]:
            del a["description"]
        return a, {"text": written_as(files[file], a), "file": file, "after": str(last["id"])}

    def save(self, edits: dict, seen: dict, step=lambda n: None, only_these: bool = False, place: str = "Automations",
             what=None, made: list = (), gone: list = (), back: dict | None = None) -> dict:
        """Write `edits` {id: {setting: value or None}}. `seen`: each automation's settings as the page showed them.
        `only_these`: a reversal compares the settings it puts back, not the whole automation. `made`: new automations
        [{key: the page's own, path, name, description, i: its settings}]; `gone`: ids deleted; `back`: one deleted put
        back as it was ({text, file, after}). All of it in one save: all or nothing."""
        step(0)
        files = self.files()
        autos = self.built(files)
        edits = {str(i): dict(e) for i, e in edits.items() if e}
        gone = [str(i) for i in gone]
        if any(i not in autos for i in [*edits, *gone]):
            return {"ok": False, "error": "Automation no longer in the package files."}
        if not (edits or made or gone or back):
            return {"ok": False, "error": "No changes to save."}
        clash, kept = [], []
        for i, was in seen.items():
            if i not in autos:
                continue
            now = _own(autos[i])
            keys = edits.get(i, {}) if only_these else {**was, **now}
            moved = [{"id": i, "k": k, "was": was.get(k), "now": now.get(k)} for k in keys
                     if not _same(was.get(k), now.get(k))]
            if moved and i in gone:
                return {"ok": False, "error": "Concurrent change detected in this automation. The current version is displayed.",
                        "autos": self._rows(autos, self.running())}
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
        new_ones: dict[str, tuple[dict, dict]] = {}
        for m in made:
            try:
                a, where = self._new(m, autos, files, {x["alias"] for x, _ in new_ones.values()})
            except ValueError as e:
                return {"ok": False, "error": str(e)}
            while a["id"] in new_ones:                    # two in the same millisecond
                a["id"] = str(int(a["id"]) + 1)
                where["text"] = written_as(files[where["file"]], a)
            if (path := m["path"]) not in fields:
                fields[path] = _fields(self.blueprint(path))[0]
            given = a["use_blueprint"]["input"]
            for k in {**given, **{k: None for k, f in fields[path].items() if f["req"]}}:
                f, v = fields[path].get(k), given.get(k)
                if f and f["t"] not in EDITED and any(_same(v, _own(x).get(k)) for x in autos.values() if x["use_blueprint"]["path"] == path):
                    continue                              # copied from another as it is: the page has no field for it
                if why := self.problem(f, v, None):
                    wrong.append({"id": str(m.get("key")), "k": k, "why": why})
            new_ones[a["id"]] = (a, where)
        if wrong:
            return {"ok": False, "invalid": wrong}
        if back:
            a = parse(back["text"] + "\n")[0]
            if back["file"] not in files or str(a["id"]) in autos or a.get("alias") in {x.get("alias") for x in autos.values()}:
                return {"ok": False, "error": "Restoration not possible: package file no longer available or name already in use."}
            new_ones[str(a["id"])] = (a, back)
        ran, since = self.running(), self.started()
        names = self.named() if gone else None
        new = {}
        for file, text in files.items():
            mine = {i: e for i, e in edits.items() if autos[i]["file"] == file}
            if mine:
                try:
                    new[file] = edited(text, mine)
                except Uncommented as e:
                    return {"ok": False, "error": f"The change removes a comment from {file}: {e}. Edit this automation in the file."}
        cut = {}
        try:
            for i in gone:
                file = autos[i]["file"]
                if len(parse(new.get(file, files[file]))) == 1:
                    return {"ok": False, "error": f"Only automation in {file}: deletion is not available on this page."}
                new[file], cut[i] = without(new.get(file, files[file]), i)
                cut[i]["file"] = file
            for a, where in new_ones.values():
                file = where["file"]
                new[file] = within(new.get(file, files[file]), where["text"], where["after"], where.get("lead", 0))
        except ValueError as e:
            log.warning("automations not saved: %s", e)
            return {"ok": False, "error": "The package file cannot be changed without altering other lines. Edit it in the file."}
        ids = [*edits, *new_ones]
        step(1)
        written, why, unsure, unlogged = [], {}, None, False
        def put_back(said):
            res = self._back(files, new, written, ran, step, said)
            if res["restored"]:
                self._forget(new_ones)
            return res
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
            bad = self._loaded(ids, tuple(gone))
            old = self._not_restarted(ids, since) if unsure and not bad else []
        except Changed:
            written.pop()
            return put_back({"error": "Concurrent change detected in the package file."})
        except Exception as e:  # noqa: BLE001 — ⚠️ WHATEVER FAILS ONCE A FILE IS WRITTEN PUTS IT BACK: a file left changed was told as not saved
            log.warning("automations not saved: %s: %s", type(e).__name__, e)
            return put_back({"error": str(e) if isinstance(e, HAError) else f"Processing error ({type(e).__name__})."})
        if bad:
            return put_back({"refused": bad, "names": [_name(new_ones[i][0]) if i in new_ones else _name(autos[i]) for i in bad], "why": next((why[i] for i in bad if why.get(i)), None)})
        if old:
            # ⚠️ A CONFIGURATION WITH AN ERROR ANYWHERE CAN SKIP THE RESTART AND SAY NOTHING: the previous settings then still
            # run, "on", while the file and the page say the new ones
            return put_back({"refused": old, "names": [_name(new_ones[i][0]) if i in new_ones else _name(autos[i]) for i in old], "why": f"Automation not restarted. Configuration check of the villa's system: {unsure}"})
        def note(i, name, line, before, after, **target):
            nonlocal unlogged
            try:
                if self.history:
                    self.history.record(place, line, {"kind": "automation", "id": i, "name": name, **target},
                                        json.dumps(before, default=str), json.dumps(after, default=str))
            except Exception:  # noqa: BLE001 — the villa runs the new settings: saved, its line missing and said so
                log.exception("a saved change is not in the change log")
                unlogged = True
        for i, e in edits.items():
            was, name = _own(autos[i]), _name(autos[i])
            path = autos[i]["use_blueprint"]["path"]
            line = what(i) if what else f"{name}: " + "; ".join(
                f"{(DESCRIPTION if k == 'description' else fields[path][k])['n']}: "
                f"{words(fields[path].get(k), was.get(k))} → {words(fields[path].get(k), v)}" for k, v in e.items())
            note(i, name, line, {k: was.get(k) for k in e}, e)
        for i, (a, _) in new_ones.items():
            note(i, _name(a), what(i) if what else f"{_name(a)}: automation created", None, _own(a), change="created")
        for i in gone:
            note(i, _name(autos[i]), what(i) if what else f"{_name(autos[i])}: automation deleted", cut[i], None, change="deleted")
        self._forget(gone, names)
        # from what was read and written: a villa that stops answering now has saved all the same
        return {"ok": True, "saved": list(edits), "made": list(new_ones), "gone": gone, "kept": kept, "unlogged": unlogged,
                "autos": self._rows(self.built({**files, **new}), {**ran, **dict.fromkeys(new_ones, "on")})}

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
        how = {"place": "Undo", "what": lambda _: f"Reversal: {ch['what']}"}
        if ch["target"].get("change") == "deleted":
            res = self.save({}, {}, step, back=before, **how)
        elif ch["target"].get("change") == "created":
            res = self.save({}, {i: after}, step, gone=[i], **how)
            if res.get("autos") and not res["ok"]:
                res = {"clash": True}
        else:
            res = self.save({i: before}, {i: after}, step, only_these=True, **how)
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
