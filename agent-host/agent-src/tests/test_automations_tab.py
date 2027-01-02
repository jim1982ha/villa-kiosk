"""The Automations tab (vesta_agent/package_automations.py; owner, 2027-01-02): what a Save writes in the villa's package
files, what stops it, and how it is put back. The villa is a stand-in that keeps files as ha-mcp does: it previews a
write, wants the preview's token, and runs every automation whose settings its blueprint accepts."""
from __future__ import annotations

import difflib
import hashlib
import io
import json
from types import SimpleNamespace

import pytest
import yaml
from ruamel.yaml import YAML

from vesta_agent.history import History
from vesta_agent.package_automations import PackageAutomations
from vesta_shared.ha_client import HAError, McpClient

PUMP = """blueprint:
  name: Pump watch
  domain: automation
  input:
    watching:
      name: What is watched
      input:
        pump:
          name: Pump power
          selector: {entity: {domain: [sensor, siren, switch], multiple: true}}
        limit:
          name: Power limit
          default: 50
          selector: {number: {min: 0, max: 5000, unit_of_measurement: W}}
    quiet_for:
      name: Quiet for
      default: {minutes: 5}
      selector: {duration: {}}
    at:
      name: Check time
      default: "08:00:00"
      selector: {time: {}}
    bad:
      name: Bad state
      default: "off"
      selector: {select: {options: ["on", "off"]}}
"""
ONE = """automation:
  # the pumps: one line each
  - id: "1"
    alias: watch---pool_pump [package]
    description: Alerts under 100W.
    use_blueprint:
      path: shared/pump.yaml
      input:
        pump:
          - sensor.pool_pump
        limit: 100   # measured in May
        at: 08:00:00
  - id: "2"
    alias: watch---well_pump [package]
    use_blueprint:
      path: shared/pump.yaml
      input:
        pump: [sensor.well_pump]
        limit: 200

template: []
"""
TWO = """automation:
- id: "3"
  alias: watch---tank_pump [package]
  use_blueprint:
    path: shared/pump.yaml
    input:
      pump: [siren.tank]
- id: plain
  alias: written by hand
  triggers: []
"""


class Villa:
    """The villa's system behind ha-mcp: its package files, and which automations run."""
    server_info = {"name": "ha-mcp", "version": "8.5.0"}

    def __init__(self):
        self.files = {"packages/one.yaml": ONE, "packages/two.yaml": TWO}
        self.writes, self.refuses, self.meanwhile = [], lambda a: False, None
        #: reads of the automations that fail (a number, or after a write only); more of a write's answer; what runs now
        self.silent, self.says, self.restarts, self.unread = 0, {}, True, False
        self.live = dict.fromkeys("123", 0)
        #: {id: name} of every automation it ever had: one no longer in a file stays listed, unavailable, until removed
        self.listed, self.keeps = {"1": "automation.pool_pump", "2": "automation.well_pump"}, None
        #: times it refuses to remove a name; it refuses to say which are left over, once an automation is deleted
        self.busy = 0

    def _doc(self, file):
        text = self.files[file]
        y = YAML()
        y.preserve_quotes, y.width = True, 2 ** 31
        dash = 2 if "\n  - " in text else 0
        y.indent(mapping=2, sequence=dash + 2, offset=dash)
        return y, y.load(text)

    @staticmethod
    def _text(y, doc):
        out = io.StringIO()
        y.dump(doc, out)
        return out.getvalue()

    def _tool(self, name, args):
        if name == "ha_config_get_yaml":
            out = []
            for f in self.files:
                y, doc = self._doc(f)
                out.append({"file": f, "yaml_path": "automation", "content": self._text(y, doc["automation"])})
            return {"success": True, "matches": out}
        if name == "ha_manage_blueprints":
            return {"success": True, "data": {"yaml": "not: a blueprint" if self.unread and "other" in args["path"] else PUMP}}
        if name == "ha_eval_template":
            if "states.automation" in args["template"] and self.writes and self.silent:
                self.silent -= 1
                raise HAError("ha-mcp unreachable (ReadTimeout)")
            if "restored" in args["template"] and self.writes:
                raise HAError("ha_eval_template failed: SERVICE_CALL_FAILED, Command failed: {}")
            if "states.automation" in args["template"] and "entity_id" in args["template"]:
                return {"success": True, "result": "\n".join(f"{i}|{e}" for i, e in self.listed.items())}
            if "last_changed" in args["template"]:
                return {"success": True, "result": "\n".join(f"{i}|{n}" for i, n in self.live.items())}
            if "states.automation" in args["template"]:
                autos = [a for t in self.files.values() for a in yaml.safe_load(t)["automation"]]
                return {"success": True, "result": "\n".join(
                    f"{a['id']}|{'unavailable' if self.refuses(a) else 'on'}" for a in autos)}
            rows = [["sensor.pool_pump", "Pool pump", "Pool", "120", "W", "dev1"], ["siren.tank", "Tank siren", "", "off", "", ""],
                    ["light.hall", "Hall", "", "on", "", ""]]
            return {"success": True, "result": "#\n" + "\n".join(json.dumps(r) for r in rows)}
        if name == "ha_remove_entity":
            if self.keeps:
                raise self.keeps
            if self.busy:
                self.busy -= 1
                raise HAError("ha_remove_entity failed: SERVICE_CALL_FAILED")
            self.listed = {i: e for i, e in self.listed.items() if e != args["entity_id"]}
            return {"success": True, "entity_id": args["entity_id"]}
        assert name == "ha_config_set_yaml", name
        f = args["file"]
        if self.meanwhile:
            self.meanwhile, edit = None, self.meanwhile
            self.files[f] = edit(self.files[f])
        y, doc = self._doc(f)
        doc["automation"] = y.load(args["content"])
        new = self._text(y, doc)
        token = hashlib.sha256(new.encode()).hexdigest()
        shown = list(difflib.unified_diff(self.files[f].split("\n"), new.split("\n"), f, f, lineterm=""))
        # as the villa's side does: a long one is cut
        diff = "\n".join(shown if len(shown) <= 200 else shown[:200] + [f"... diff truncated ({len(shown) - 200} more lines)"])
        if args.get("confirm_token") != token:
            return {"success": True, "preview": True, "written": False, "diff": diff, "confirm_token": token}
        self.files[f] = new
        self.writes.append(f)
        self.listed |= {str(a["id"]): f"automation.a{a['id']}" for a in yaml.safe_load(new)["automation"] if str(a["id"]) not in self.listed}
        autos = [a for t in self.files.values() for a in yaml.safe_load(t)["automation"]]
        if self.restarts:
            self.live = {i: n + 1 for i, n in self.live.items()}
        bad = [{"domain": "automation", "id": "other", "validation_error": "Another automation's own fault."}] + [
            {"domain": "automation", "id": a["id"], "validation_error": f"expected a lower limit in {a['id']}"}
            for a in autos if self.refuses(a)]
        return {"success": True, "written": True, "diff": diff, "config_check": "ok", "config_check_invalid_items": bad, **self.says}

    def call_raw(self, name, args):
        return {"content": [{"type": "text", "text": json.dumps(self._tool(name, args))}]}


@pytest.fixture
def desk(tmp_path):
    villa = Villa()
    now = SimpleNamespace(t=0.0)
    clock = SimpleNamespace(monotonic=lambda: now.t, sleep=lambda s: setattr(now, "t", now.t + s))
    d = PackageAutomations(McpClient("http://villa", "UTC", session=villa, packages=True),
                           History(str(tmp_path / "h.sqlite")), siren="switch.siren_plug", clock=clock)
    d.villa = villa
    return d


def seen(d):
    return {a["id"]: {"description": a["d"], **a["i"]} for a in d.read()["autos"]}


def lines(before, after):
    return [x for x in difflib.ndiff(before.split("\n"), after.split("\n")) if x[0] in "+-"]


def test_the_page_lists_what_is_built_on_a_blueprint_with_its_settings(desk):
    r = desk.read()
    assert [(a["n"], a["file"], a["on"]) for a in r["autos"]] == [
        ("pool_pump", "packages/one.yaml", True), ("well_pump", "packages/one.yaml", True), ("tank_pump", "packages/two.yaml", True)]
    f = r["bps"]["shared/pump.yaml"]
    assert f["limit"]["n"] == "Power limit" and f["limit"]["u"] == "W" and f["pump"]["req"] and not f["limit"]["req"]
    assert r["secs"]["shared/pump.yaml"][0] == ["What is watched", ["pump", "limit"]]
    # offered: the devices a setting may take; one the villa does not have is said; a light is not for this blueprint
    assert r["ents"]["sensor.pool_pump"]["dev"] == "dev1" and r["ents"]["sensor.well_pump"]["miss"] and "light.hall" not in r["ents"]
    assert r["sirens"] == ["siren.tank"]


def test_a_save_changes_its_lines_and_no_other(desk):
    was = dict(desk.villa.files)
    res = desk.save({"1": {"limit": 150, "at": "10:00:00", "bad": "on", "description": "Alerts under 150W."}}, seen(desk))
    assert res["ok"] and res["saved"] == ["1"] and res["kept"] == []
    after = desk.villa.files["packages/one.yaml"]
    got = lines(was["packages/one.yaml"], after)
    # the comments, the other automation and the other parts of the file are as they were
    assert len([x for x in got if x[0] == "-"]) == 3 and "# the pumps: one line each" in after and "# measured in May" in after
    mine = yaml.safe_load(after)["automation"][0]
    # read by the villa's system as written: a time and a state stay words
    assert mine["use_blueprint"]["input"] == {"pump": ["sensor.pool_pump"], "limit": 150, "at": "10:00:00", "bad": "on"}
    assert mine["description"] == "Alerts under 150W." and desk.villa.files["packages/two.yaml"] == was["packages/two.yaml"]
    row = desk.history.rows(1)[0]
    assert row["place"] == "Automations" and "Power limit: 100W → 150W" in row["what"] and row["what"].startswith("pool_pump: ")


def test_a_setting_taken_out_goes_back_to_its_default(desk):
    assert desk.save({"1": {"limit": None}}, seen(desk))["ok"]
    assert "limit" not in yaml.safe_load(desk.villa.files["packages/one.yaml"])["automation"][0]["use_blueprint"]["input"]
    assert desk.save({"1": {"pump": None}}, seen(desk))["invalid"][0]["k"] == "pump"


def test_the_same_automation_changed_meanwhile_stops_the_save(desk):
    was = seen(desk)
    desk.villa.files["packages/one.yaml"] = desk.villa.files["packages/one.yaml"].replace("limit: 100 ", "limit: 120 ")
    res = desk.save({"1": {"limit": 150}}, was)
    assert res["clash"] == [{"id": "1", "k": "limit", "was": 100, "now": 120}] and desk.villa.writes == []
    assert next(a for a in res["autos"] if a["id"] == "1")["i"]["limit"] == 120          # the page shows the file as it is


def test_another_automation_changed_meanwhile_is_kept_and_said(desk):
    was = seen(desk)
    desk.villa.files["packages/one.yaml"] = desk.villa.files["packages/one.yaml"].replace("limit: 200", "limit: 250")
    res = desk.save({"1": {"limit": 150}}, was)
    assert res["ok"] and res["kept"] == [{"id": "2", "k": "limit", "was": 200, "now": 250}]
    assert "limit: 250" in desk.villa.files["packages/one.yaml"] and "limit: 150" in desk.villa.files["packages/one.yaml"]


def test_a_change_between_the_reading_and_the_write_is_never_lost(desk):
    was = seen(desk)
    desk.villa.meanwhile = lambda t: t.replace("limit: 200", "limit: 250")
    res = desk.save({"1": {"limit": 150}}, was)
    assert not res["ok"] and "Concurrent change" in res["error"] and res["written"] is False
    assert "limit: 250" in desk.villa.files["packages/one.yaml"] and desk.villa.writes == []


def test_one_refused_puts_every_file_back(desk):
    was = dict(desk.villa.files)
    s = seen(desk)
    desk.villa.refuses = lambda a: a["id"] == "3" and a["use_blueprint"]["input"].get("limit") == 75
    steps = []
    res = desk.save({"1": {"limit": 150}, "3": {"limit": 75}}, s, steps.append)
    assert res["refused"] == ["3"] and res["restored"] and steps == [0, 1, 2, 3]
    assert res["why"] == "expected a lower limit in 3"           # its own reason, never another automation's
    assert desk.villa.files == was and desk.history.rows() == []


@pytest.mark.parametrize("k, v, why", [
    ("limit", 9000, "Permitted range"), ("limit", "150", "Number"), ("at", "8:00", "Invalid time"), ("quiet_for", {"minutes": -1}, "duration"),
    ("bad", "maybe", "permitted values"), ("pump", ["switch.siren_plug\n"], "Invalid device"), ("pump", ["not an id"], "Invalid device"), ("gone", 1, "no longer used"),
    # never a siren: by its kind, or the villa's siren whatever it is
    ("pump", ["sensor.pool_pump", "siren.hall"], "Sirens"), ("pump", ["switch.siren_plug"], "Sirens")])
def test_a_value_the_blueprint_cannot_take_is_refused_before_any_write(desk, k, v, why):
    res = desk.save({"1": {k: v}}, seen(desk))
    assert why in res["invalid"][0]["why"] and desk.villa.writes == []


def test_a_siren_already_there_stays(desk):
    assert desk.save({"3": {"pump": ["siren.tank", "sensor.pool_pump"]}}, seen(desk))["ok"]
    assert "Sirens" in desk.save({"3": {"pump": ["siren.tank", "siren.hall"]}}, seen(desk))["invalid"][0]["why"]


@pytest.mark.parametrize("v, ok", [(0, True), (5000, True), (5001, False), (-1, False)])
def test_a_number_is_taken_up_to_its_limits(desk, v, ok):
    assert desk.save({"1": {"limit": v}}, seen(desk))["ok"] is ok


@pytest.mark.parametrize("silent, ok", [(3, True), (20, True), (22, False)])
def test_a_villa_that_does_not_answer_after_the_write(desk, silent, ok):
    # a short silence is waited for; past the time limit every file is put back, never left changed and told as not saved
    was, s = dict(desk.villa.files), seen(desk)
    desk.villa.silent = silent
    res = desk.save({"1": {"limit": 150}}, s)
    assert res["ok"] is ok and (len(desk.history.rows()) == 1) is ok
    assert (desk.villa.files == was) is not ok
    if not ok:
        assert res["written"] and res["restored"] and res["refused"] == ["1"]


def test_a_reload_that_failed_is_not_a_save(desk):
    was, s = dict(desk.villa.files), seen(desk)
    desk.villa.says = {"reload_error": "timed out"}
    res = desk.save({"1": {"limit": 150}}, s)
    assert not res["ok"] and "not restarted" in res["error"] and res["restored"] is False      # its restart failed as well
    assert desk.villa.files == was and desk.history.rows() == []


@pytest.mark.parametrize("fails", ["empty answer", "step"])
def test_whatever_fails_once_a_file_is_written_puts_it_back(desk, fails):
    was, s, steps = dict(desk.villa.files), seen(desk), []

    def step(n):
        steps.append(n)
        if fails == "step" and n == 2:
            raise OSError("disk full")
    if fails == "empty answer":
        tool, desk.ha.tool = desk.ha.tool, lambda name, args: (
            tool(name, args) and None if args.get("confirm_token") and len(desk.villa.writes) == 0 else tool(name, args))
    res = desk.save({"1": {"limit": 150}}, s, step)
    assert not res["ok"] and res["written"] and res["restored"] and desk.villa.files == was and desk.history.rows() == []


def test_a_save_the_change_log_did_not_take_is_still_a_save(desk, monkeypatch):
    import sqlite3
    s = seen(desk)

    def locked(*a):
        raise sqlite3.OperationalError("database is locked")
    monkeypatch.setattr(desk.history, "record", locked)
    res = desk.save({"1": {"limit": 150}}, s)
    assert res["ok"] and res["unlogged"] and "limit: 150" in desk.villa.files["packages/one.yaml"]


@pytest.mark.parametrize("check", ["errors", "unavailable"])
@pytest.mark.parametrize("restarts", [True, False])
def test_a_configuration_not_verified_stops_a_save_only_when_nothing_restarted(desk, restarts, check):
    was, s = dict(desk.villa.files), seen(desk)
    desk.villa.says, desk.villa.restarts = {"config_check": check, f"config_check_{'errors' if check == 'errors' else 'error'}": "light: bad"}, restarts
    res = desk.save({"1": {"limit": 150}}, s)
    assert res["ok"] is restarts
    if not restarts:
        assert "light: bad" in res["why"] and desk.villa.files == was


def long_file(desk):
    desk.villa.files["packages/one.yaml"] = "automation:\n" + "".join(
        f'  - id: "L{i}"\n    alias: watch---n{i} [package]\n    use_blueprint:\n      path: shared/pump.yaml\n      input:\n'
        f"        pump: [sensor.well_pump]\n        limit: 200\n" for i in range(60))
    return {f"L{i}": {"limit": 150} for i in range(60)}


def test_a_long_save_is_saved_and_another_change_in_it_is_still_seen(desk):
    edits = long_file(desk)
    assert desk.save(edits, seen(desk))["ok"] and desk.villa.files["packages/one.yaml"].count("limit: 150") == 60
    edits = long_file(desk)
    s = seen(desk)
    desk.villa.meanwhile = lambda t: t.replace('watch---n59 [package]', 'watch---renamed [package]')
    res = desk.save(edits, s)
    assert "Concurrent change" in res["error"] and not res["written"] and "renamed" in desk.villa.files["packages/one.yaml"]


def test_a_whole_number_written_with_a_point_is_no_change(desk):
    desk.villa.files["packages/one.yaml"] = ONE.replace("limit: 200", "limit: 200.0")
    s = seen(desk)
    s["2"]["limit"] = 200                                          # as the browser sends it back
    assert desk.save({"2": {"at": "09:00:00"}}, s)["ok"]


def test_a_blueprint_that_cannot_be_read_hides_its_own_automations_only(desk):
    desk.villa.files["packages/two.yaml"] = TWO.replace("shared/pump", "shared/other")
    desk.villa.unread = True
    r = desk.read()
    assert [a["n"] for a in r["autos"]] == ["pool_pump", "well_pump"] and r["unread"] == ["shared/other.yaml"]


def test_a_number_sign_inside_a_text_is_no_comment(desk):
    desk.villa.files["packages/one.yaml"] = ONE.replace("Alerts under 100W.", '"Pump #2, see alert #12."')
    assert desk.save({"1": {"description": "Pump 2."}}, seen(desk))["ok"]


def test_a_save_that_would_lose_a_comment_is_refused(desk):
    desk.villa.files["packages/one.yaml"] = ONE.replace("          - sensor.pool_pump\n", "          - sensor.pool_pump   # the old one\n")
    res = desk.save({"1": {"pump": ["sensor.well_pump"]}}, seen(desk))
    assert "the old one" in res["error"] and desk.villa.writes == []
    # nor the heading after a setting taken out; the remark on the setting's own line goes with it
    desk.villa.files["packages/one.yaml"] = ONE.replace("        at: 08:00:00\n", "        at: 08:00:00   # early\n  # the well\n")
    assert "the well" in desk.save({"1": {"at": None}}, seen(desk))["error"] and desk.villa.writes == []


@pytest.mark.parametrize("later, taken", [(24, True), (26, False)])
def test_a_save_the_page_gave_up_on_is_never_carried_out(tmp_path, later, taken):
    import time
    from vesta_agent import requests_box
    from vesta_agent.ui.server import PAGE_WAITS_S
    rid = requests_box.submit(str(tmp_path), "automations", {"do": "save"}, within=PAGE_WAITS_S)
    assert [r for r, _ in requests_box.pending(str(tmp_path), time.time() + later)] == ([rid] if taken else [])
    assert requests_box.result(str(tmp_path), rid)[0] == ("waiting" if taken else "gone")


def test_a_reversal_puts_back_its_own_settings_only(desk):
    desk.save({"1": {"limit": 150, "quiet_for": {"minutes": 9}}}, seen(desk))
    first = desk.history.rows(1)[0]["id"]
    desk.save({"1": {"description": "Another text."}}, seen(desk))
    assert desk.undo(first)["ok"]
    a = yaml.safe_load(desk.villa.files["packages/one.yaml"])["automation"][0]
    assert a["description"] == "Another text." and a["use_blueprint"]["input"]["limit"] == 100
    assert "quiet_for" not in a["use_blueprint"]["input"]
    assert "cannot be reversed" in desk.undo(first)["error"]
    # a setting changed since: refused, nothing written
    desk.save({"1": {"limit": 150}}, seen(desk))
    second = desk.history.rows(1)[0]["id"]
    desk.save({"1": {"limit": 175}}, seen(desk))
    n = len(desk.villa.writes)
    assert "Subsequent change" in desk.undo(second)["error"] and len(desk.villa.writes) == n


NEW = {"key": "page-1", "path": "shared/pump.yaml", "name": "garden_pump", "description": "Alerts under 80W.",
       "i": {"pump": ["sensor.pool_pump"], "limit": 80, "at": "10:00:00"}}


def autos_of(desk, file="packages/one.yaml"):
    return yaml.safe_load(desk.villa.files[file])["automation"]


def test_a_new_automation_is_written_beside_those_of_its_blueprint_and_can_be_reversed(desk):
    was = dict(desk.villa.files)
    res = desk.save({}, seen(desk), made=[NEW])
    assert res["ok"] and len(res["made"]) == 1
    new = autos_of(desk)[-1]
    assert new["alias"] == "watch---garden_pump [package]" and new["id"] == res["made"][0]
    assert new["use_blueprint"] == {"path": "shared/pump.yaml", "input": NEW["i"]} and new["description"] == "Alerts under 80W."
    # nothing else of the villa's files moved, and the page shows it running
    assert not [x for x in lines(was["packages/one.yaml"], desk.villa.files["packages/one.yaml"]) if x[0] == "-"]
    assert next(a for a in res["autos"] if a["id"] == new["id"])["on"]
    row = desk.history.rows(1)[0]
    assert row["what"] == "garden_pump: automation created"
    assert desk.undo(row["id"])["ok"] and desk.villa.files == was


def test_a_new_automation_edited_since_is_not_reversed(desk):
    aid = desk.save({}, seen(desk), made=[NEW])["made"][0]
    first = desk.history.rows(1)[0]["id"]
    assert desk.save({aid: {"limit": 90}}, seen(desk))["ok"]
    assert "Subsequent change" in desk.undo(first)["error"] and len(autos_of(desk)) == 3


def test_two_blueprints_may_each_have_an_automation_of_one_name(desk):
    desk.villa.files["packages/two.yaml"] = TWO.replace("watch---tank_pump", "other---pool_pump").replace("shared/pump", "shared/other")
    was = dict(desk.villa.files)
    assert desk.save({}, {}, gone=["1"])["ok"] and desk.undo(desk.history.rows(1)[0]["id"])["ok"] and desk.villa.files == was
    desk.villa.files["packages/one.yaml"] = ONE.replace("pool_pump [package]", "main_pump [package]")
    assert desk.save({}, {}, made=[{**NEW, "name": "pool_pump"}])["ok"]


@pytest.mark.parametrize("was, now", [
    ("        at: 08:00:00\n", "        at: 08:00:00\n    description: |\n      First line.\n      Second line.\n"),    # it ends with a text
    ('  - id: "2"\n', '\n  # the well, asked for in May\n\n  - id: "2"\n')])                                     # comments before the next
@pytest.mark.parametrize("aid", ["1", "2"])
def test_a_deleted_automation_comes_back_at_its_place_whatever_surrounds_it(desk, was, now, aid):
    desk.villa.files["packages/one.yaml"] = ONE.replace("    description: Alerts under 100W.\n", "").replace(was, now)
    before = dict(desk.villa.files)
    res = desk.save({}, {}, gone=[aid])
    if aid == "1" and "asked for in May" in now:
        # the villa's writer would drop a comment left at the head of the list: refused, never lost
        assert not res["ok"] and desk.villa.writes == [] and desk.villa.files == before
        return
    assert res["ok"]
    assert "asked for in May" not in now or "asked for in May" in desk.villa.files["packages/one.yaml"]
    assert desk.undo(desk.history.rows(1)[0]["id"])["ok"] and desk.villa.files == before


def test_the_only_automation_of_a_file_is_not_deleted(desk):
    desk.villa.files["packages/two.yaml"] = TWO.split("- id: plain")[0]
    assert "Only automation" in desk.save({}, {}, gone=["3"])["error"] and desk.villa.writes == []


def test_a_setting_the_page_has_no_field_for_is_copied_as_it_is(desk, monkeypatch):
    monkeypatch.setattr("test_automations_tab.PUMP", PUMP + "    room:\n      name: Room\n      default: ''\n      selector: {area: {}}\n")
    desk.villa.files["packages/one.yaml"] = ONE.replace("        limit: 200", "        limit: 200\n        room: garden")
    assert desk.save({}, {}, made=[{**NEW, "i": {**NEW["i"], "room": "garden"}}])["ok"]
    assert "not maintained" in desk.save({}, {}, made=[{**NEW, "name": "b", "i": {**NEW["i"], "room": "attic"}}])["invalid"][0]["why"]


@pytest.mark.parametrize("change, why", [
    ({"name": "pool_pump"}, "already in use"), ({"name": "Garden pump"}, "Invalid name"), ({"path": "shared/none.yaml"}, "not in use"),
    ({"i": {"limit": 80}}, "Required field"), ({"i": {"pump": ["siren.hall"]}}, "Sirens"), ({"i": {"pump": ["sensor.pool_pump"], "limit": 9000}}, "Permitted range")])
def test_a_new_automation_that_cannot_work_is_refused_before_any_write(desk, change, why):
    res = desk.save({}, seen(desk), made=[{**NEW, **change}])
    assert not res["ok"] and why in (res.get("error") or res["invalid"][0]["why"]) and desk.villa.writes == []


def test_a_new_automation_the_villa_refuses_takes_the_edits_saved_with_it_back(desk):
    was, s = dict(desk.villa.files), seen(desk)
    desk.villa.refuses = lambda a: "garden_pump" in a["alias"]
    res = desk.save({"1": {"limit": 150}}, s, made=[NEW])
    assert not res["ok"] and res["names"] == ["garden_pump"] and res["restored"] and desk.villa.files == was


@pytest.mark.parametrize("aid, file", [("1", "packages/one.yaml"), ("2", "packages/one.yaml"), ("3", "packages/two.yaml")])
def test_a_deleted_automation_leaves_every_other_line_and_comes_back_as_it_was(desk, aid, file):
    was = dict(desk.villa.files)
    res = desk.save({}, {aid: seen(desk)[aid]}, gone=[aid])
    assert res["ok"] and aid not in [a["id"] for a in res["autos"]]
    got = lines(was[file], desk.villa.files[file])
    assert got and all(x[0] == "-" for x in got) and aid not in [str(a["id"]) for a in autos_of(desk, file)]
    assert file != "packages/one.yaml" or "# the pumps: one line each" in desk.villa.files[file]
    # its own comments come back with it, at its place
    assert desk.undo(desk.history.rows(1)[0]["id"])["ok"] and desk.villa.files == was


@pytest.mark.parametrize("keeps", [None, HAError("ha-mcp unreachable (ReadTimeout)"), ValueError("an answer that cannot be read")])
def test_a_deleted_automation_is_no_longer_listed_in_the_villa(desk, keeps):
    desk.villa.keeps = keeps
    assert desk.save({}, {}, gone=["2"])["ok"]                       # a name that could not be removed never fails the delete
    assert ("2" in desk.villa.listed) is bool(keeps) and "1" in desk.villa.listed


@pytest.mark.parametrize("busy, left", [(1, False), (3, False), (999, True)])
def test_a_villa_busy_restarting_its_automations_is_asked_again_and_nobody_waits_long(desk, busy, left):
    desk.villa.busy, t = busy, desk.clock.monotonic()
    assert desk.save({}, {}, gone=["2"])["ok"] and ("2" in desk.villa.listed) is left
    assert desk.clock.monotonic() - t <= 5


def test_a_new_automation_the_villa_refuses_is_not_listed_either(desk):
    desk.villa.refuses = lambda a: "garden_pump" in a["alias"]
    before = set(desk.villa.listed) | {"3", "plain"}
    assert not desk.save({}, {}, made=[NEW])["ok"] and set(desk.villa.listed) <= before


def test_the_page_removes_the_name_of_one_automation_and_nothing_else():
    page = McpClient("http://villa", "UTC", session=Villa(), packages=True)
    assert page.tool("ha_remove_entity", {"entity_id": "automation.pool_pump"})["success"]
    for bad in ("lock.entrance", ["automation.pool_pump"], "automation.a, lock.b", ""):
        with pytest.raises(HAError, match="only one automation"):
            page.tool("ha_remove_entity", {"entity_id": bad})
    for who in ({}, {"write": True}):
        with pytest.raises(HAError, match="refused"):
            McpClient("http://villa", "UTC", session=Villa(), **who).tool("ha_remove_entity", {"entity_id": "automation.pool_pump"})


def test_an_automation_changed_meanwhile_is_not_deleted(desk):
    was = seen(desk)
    desk.villa.files["packages/one.yaml"] = ONE.replace("limit: 200", "limit: 250")
    res = desk.save({}, {"2": was["2"]}, gone=["2"])
    assert "Concurrent change" in res["error"] and desk.villa.writes == [] and len(autos_of(desk)) == 2


def test_only_the_pages_client_writes_a_package_file():
    args = {"yaml_path": "automation", "file": "packages/one.yaml", "action": "replace", "content": "[]"}
    for who in ({}, {"write": True}):
        with pytest.raises(HAError, match="refused"):
            McpClient("http://villa", "UTC", session=Villa(), **who).tool("ha_config_set_yaml", args)
    page = McpClient("http://villa", "UTC", session=Villa(), packages=True)
    assert page.tool("ha_config_set_yaml", args)["preview"]
    for bad in ({"file": "configuration.yaml"}, {"file": "packages/../configuration.yaml"}, {"yaml_path": "script"}, {"action": "remove"}):
        with pytest.raises(HAError, match="ha_config_set_yaml|must be one of"):
            page.tool("ha_config_set_yaml", {**args, **bad})
    with pytest.raises(HAError, match="refused"):
        page.tool("ha_call_service", {"domain": "siren", "service": "turn_on"})
