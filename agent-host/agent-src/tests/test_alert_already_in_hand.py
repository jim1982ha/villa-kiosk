"""An automation that starts again on a problem already there does not send its alert again while VESTA has that very
alert in hand (owner, 2026-12-31, #403: it rang 3h after a reload; 2027-01-01: nor without a sound); anything else rings. The villa's own files, rendered
as its system does: the sensor of packages/vesta_message.yaml, then custom_templates/vesta_repeat.jinja."""
from __future__ import annotations

import ast
import os
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import jinja2
import pytest
import yaml
from jinja2.sandbox import ImmutableSandboxedEnvironment

from vesta_shared import result as R

HA = os.path.join(os.path.dirname(__file__), "..", "homeassistant")
RULE, NOW = "automation.pump_running", datetime(2026, 12, 31, 20, 0, tzinfo=timezone.utc)


class Data(dict):
    __getattr__ = dict.get


class Villa:
    """The villa's note of the alerts VESTA has in hand, and what its rule file answers."""

    def __init__(self):
        self.now, self.alerts = NOW, None
        self.env = ImmutableSandboxedEnvironment(loader=jinja2.FileSystemLoader(os.path.join(HA, "custom_templates")))
        self.env.globals.update(now=lambda: self.now, state_attr=lambda e, a: self.alerts
                                if (e, a) == ("sensor.vesta_alerts_in_hand", "alerts") else None)
        self.env.filters["float"] = lambda v, d=0: float(v or d)
        with open(os.path.join(HA, "packages", "vesta_message.yaml"), encoding="utf-8") as f:
            blocks = yaml.safe_load(f)["template"]
        self.note = next(s for b in blocks for s in b["sensor"] if s["unique_id"] == "vesta_alerts_in_hand")

    def hears(self, kind, **data):
        event = SimpleNamespace(event_type=kind, data=Data(data))
        self.alerts = ast.literal_eval(self.env.from_string(self.note["attributes"]["alerts"]).render(
            trigger=SimpleNamespace(event=event), this=SimpleNamespace(attributes={"alerts": self.alerts})))

    def told(self, *entities, priority="P1", minutes=R.QUIET_FOR_MIN):
        told = R.quiet_rule(403, RULE, f"{RULE}-1", minutes, list(entities), priority)
        self.hears("vesta_alert_quiet", rule_id=told["rule_id"], incident_id=told["run"], entities=told["entities"],
                   priority=told["priority"], **({"for_minutes": told["minutes"]} if "minutes" in told else {}))

    def silent(self, *entities, rule=RULE, priority="P1") -> bool:
        return self.env.get_template("vesta_repeat.jinja").render(
            vr_rule=rule, vr_entities=list(entities), vr_priority=priority) == "true"


def test_the_alert_vesta_has_in_hand_is_known_as_such():
    v = Villa()
    v.told("s.a", "s.b")
    assert v.silent("s.b", "s.a")
    v.told("s.c")                                    # another device of the same automation: both are kept
    assert v.silent("s.a", "s.b") and v.silent("s.c")


@pytest.mark.parametrize("again", [dict(entities=["s.new"]), dict(entities=["s.a", "s.new"]),
                                   dict(entities=["s.a"], rule="automation.other")])
def test_anything_else_rings(again):
    v = Villa()
    v.told("s.a")
    assert not v.silent(*again.pop("entities"), **again)


def test_a_higher_priority_rings_and_a_lower_one_does_not():
    v = Villa()
    v.told("s.a", priority="P2")
    assert not v.silent("s.a", priority="P1") and v.silent("s.a", priority="P2")
    v.told("s.a", priority="P1")
    assert v.silent("s.a", priority="P2")


def test_nothing_told_rings():
    assert not Villa().silent("s.a")


def test_vesta_stopped_rings():
    v = Villa()
    v.told("s.a")
    v.now += timedelta(minutes=R.QUIET_FOR_MIN + 1)
    assert not v.silent("s.a")


def test_a_problem_that_ended_rings_when_it_comes_back():
    v = Villa()
    v.told("s.a")
    v.hears("vesta_critical_event", rule_id=RULE, phase="opened", entities=["s.a"])
    v.hears("vesta_critical_event", rule_id=RULE, phase="restated", entities=["s.a"])
    v.hears("vesta_critical_event", rule_id="automation.other", phase="resolved", entities=["s.a"])
    assert v.silent("s.a")
    v.hears("vesta_critical_event", rule_id=RULE, phase="resolved", entities=["s.a"])
    assert not v.silent("s.a")


def test_an_alert_vesta_closed_rings_when_it_comes_back():
    v = Villa()
    v.told("s.a")
    v.told("s.b")
    over = R.in_hand_no_more(403, RULE, ["s.a"])
    v.hears("vesta_alert_quiet", rule_id=over["rule_id"], entities=over["entities"])
    assert not v.silent("s.a") and v.silent("s.b")


# ------------------------------------------------------------------------------ the desk and the villa's files together
def _life(tmp_path, first):
    """An alert answered `first`, reopened in VESTA 1min later, and the villa hearing all the desk tells it."""
    from test_alert_desk import BAD, T0, Villa as Devices, desk, event
    from vesta_shared.problems import Problems
    from vesta_shared.store import Store
    store, villa = Store(str(tmp_path / "s.sqlite")), Villa()
    devices = Devices(**{"lock.front_door": [(T0 - timedelta(minutes=10), "unlocked")]})
    alert = event(mode="state", bad_states=BAD, priority="P2")

    def hear(res, minutes):
        villa.now = T0 + timedelta(minutes=minutes)
        for a in res["actions"]:
            if a.get("action") == R.QUIET_RULE:
                villa.hears(R.QUIET_EVENT, rule_id=a["rule_id"], incident_id=a["run"], entities=a["entities"],
                            priority=a.get("priority"), **({"for_minutes": a["minutes"]} if "minutes" in a else {}))
        return res

    def look(minutes):
        devices.now = T0 + timedelta(minutes=minutes)
        return hear(desk.tick(store, devices.now, client=devices), minutes)
    iid = hear(desk.intake(store, alert, T0, occupancy_reader=lambda: "occupied"), 0)["incident_id"]
    hear(desk.reply(store, iid, first, "fm", T0 + timedelta(minutes=6)), 6)
    Problems(store).reopened_in_kiosk(store.last_task(f"incident:{iid}")["id"], by="Wayan")
    look(20)
    return store, villa, devices, look, hear, iid, alert


@pytest.mark.parametrize("minutes", [5, 200])
def test_an_alert_its_automation_did_not_send_again_says_nothing_and_its_new_run_is_kept_quiet(tmp_path, minutes):
    # 2027-01-01: two open doors sent three times, each time a blueprint was saved; past 2h VESTA would have sent it itself
    from test_alert_desk import BAD, T0, desk, event
    from vesta_shared.store import Store
    store = Store(str(tmp_path / "s.sqlite"))
    door = dict(mode="state", bad_states=BAD, priority="P2")
    iid = desk.intake(store, event(**door), T0, occupancy_reader=lambda: "occupied")["incident_id"]
    res = desk.intake(store, event(started=1790009000, sent=False, **door), T0 + timedelta(minutes=minutes),
                      occupancy_reader=lambda: "occupied")
    assert (res["incident_id"], res["send"], res.get("ha_messages")) == (iid, [], None)
    (told,) = [a for a in res["actions"] if a.get("action") == R.QUIET_RULE]
    assert told["run"].endswith("-1790009000") and told["minutes"] == R.QUIET_FOR_MIN
    assert store.incident(iid)["count"] == 1


def test_one_not_sent_again_still_rings_when_it_is_worse_or_vesta_has_no_such_alert(tmp_path):
    from test_alert_desk import BAD, T0, desk, event
    from vesta_shared.store import Store
    store = Store(str(tmp_path / "s.sqlite"))
    door = dict(mode="state", bad_states=BAD, sent=False)
    new = desk.intake(store, event(priority="P2", **door), T0, occupancy_reader=lambda: "occupied")
    assert new["decision"] == "new" and new["send"]
    worse = desk.intake(store, event(started=1790000060, priority="P1", **door), T0 + timedelta(minutes=5),
                        occupancy_reader=lambda: "occupied")
    assert worse["send"]


def test_a_done_not_read_again_yet_is_not_reopened_by_an_alert_not_sent(tmp_path):
    from test_alert_desk import BAD, T0, desk, event
    from vesta_shared.store import Store
    store = Store(str(tmp_path / "s.sqlite"))
    door = dict(mode="state", bad_states=BAD, priority="P2")
    iid = desk.intake(store, event(**door), T0, occupancy_reader=lambda: "occupied")["incident_id"]
    desk.reply(store, iid, "done", "fm", T0 + timedelta(minutes=6))
    res = desk.intake(store, event(started=1790000420, sent=False, **door), T0 + timedelta(minutes=7),
                      occupancy_reader=lambda: "occupied")
    assert (res["incident_id"], res["send"]) == (iid, []) and store.incident(iid)["closed_at"]
    runs = lambda res: {a["run"][-10:] for a in res["actions"] if a.get("action") == R.QUIET_RULE and a["run"]}  # noqa: E731
    assert runs(res) == {"1790000420"}
    # still there when it is read again, then "Not a problem": said to the run that is going, never to the one that ended
    from test_alert_desk import Villa as Devices
    devices = Devices(**{"lock.front_door": [(T0 - timedelta(minutes=10), "unlocked")]})
    devices.now = T0 + timedelta(minutes=20)
    desk.tick(store, devices.now, client=devices)
    assert not store.incident(iid)["closed_at"]
    assert runs(desk.reply(store, iid, "not_a_problem", "fm", T0 + timedelta(minutes=28))) == {"1790000420"}


@pytest.mark.parametrize("first", ["not_a_problem", "done"])
def test_an_alert_reopened_then_over_rings_when_its_problem_comes_back(tmp_path, first):
    # 2027-01-01: reopened after "Not a problem", its close was never said to the villa: back within 35min, no sound
    from test_alert_desk import T0
    store, villa, devices, look, _, iid, alert = _life(tmp_path, first)
    here = dict(rule=alert["rule_id"], priority="P2")
    assert villa.silent("lock.front_door", **here)                       # reopened and asked: in hand
    devices.timeline["lock.front_door"].append((T0 + timedelta(minutes=21), "locked"))
    for m in range(25, 60, 5):
        look(m)
        if store.incident(iid)["closed_at"]:
            break
    assert store.incident(iid)["closed_at"]
    look(m + 5)
    assert not villa.silent("lock.front_door", **here)


def test_a_second_not_a_problem_is_told_until_the_problem_is_over_again(tmp_path):
    from test_alert_desk import T0, desk
    store, _, _, _, hear, iid, _ = _life(tmp_path, "not_a_problem")
    res = hear(desk.reply(store, iid, "not_a_problem", "fm", T0 + timedelta(minutes=22)), 22)
    told, kept = [a for a in res["actions"] if a.get("action") == R.QUIET_RULE]
    assert told["run"] and "minutes" not in told and not kept["run"]


def _left_on_purpose(tmp_path):
    from test_alert_desk import T0, desk
    store, villa, devices, look, hear, iid, alert = _life(tmp_path, "not_a_problem")
    hear(desk.reply(store, iid, "not_a_problem", "fm", T0 + timedelta(minutes=22)), 22)
    return store, villa, devices, look, hear, iid, alert, dict(rule=alert["rule_id"], priority="P2")


def test_not_a_problem_is_not_sent_again_by_a_restart_while_the_door_stays_unlocked(tmp_path):
    # owner, 2027-01-01: unlocked on purpose, it rang again after each save
    from test_alert_desk import BAD, T0, desk, event
    store, villa, _, look, hear, iid, _, here = _left_on_purpose(tmp_path)
    for m in range(25, 300, 5):
        look(m)
        assert villa.silent("lock.front_door", **here), m
    assert not villa.silent("lock.front_door", rule=here["rule"], priority="P1")      # worse: it rings
    res = hear(desk.intake(store, event(started=1790009000, sent=False, mode="state", bad_states=BAD, priority="P2"),
                           T0 + timedelta(minutes=300), occupancy_reader=lambda: "occupied"), 300)
    assert (res["incident_id"], res["send"], res.get("ha_messages")) == (iid, [], None) and store.incident(iid)["closed_at"]
    assert res["actions"][0]["run"].endswith("-1790009000") and villa.silent("lock.front_door", **here)


@pytest.mark.parametrize("all_clear", [True, False])
def test_not_a_problem_rings_again_once_the_door_was_locked_or_vesta_stopped(tmp_path, all_clear):
    from test_alert_desk import BAD, T0, desk, event
    store, villa, devices, look, hear, _, _, here = _left_on_purpose(tmp_path)
    look(30)
    devices.timeline["lock.front_door"].append((T0 + timedelta(minutes=31), "locked"))
    if all_clear:
        end = event(mode="state", bad_states=BAD, priority="P2", phase="resolved")
        villa.now = T0 + timedelta(minutes=32)
        villa.hears("vesta_critical_event", rule_id=here["rule"], phase="resolved", entities=["lock.front_door"])
        hear(desk.intake(store, end, villa.now, occupancy_reader=lambda: "occupied"), 32)
        assert not villa.silent("lock.front_door", **here)
    look(35)                                          # its all-clear missed, or its blueprint sends none: the look says so
    assert not villa.silent("lock.front_door", **here)
    devices.timeline["lock.front_door"].append((T0 + timedelta(minutes=38), "unlocked"))
    for m in range(40, 90, 5):                        # back, its automation restarted meanwhile: it must be sent
        look(m)
        assert not villa.silent("lock.front_door", **here), m


def test_one_closed_by_an_older_vesta_is_kept_while_it_lasts_and_never_after_it_was_over(tmp_path):
    from test_alert_desk import T0
    store, villa, devices, look, _, iid, _, here = _left_on_purpose(tmp_path)
    store.note(iid, {"quieted_at": None}, drop=("quieted_kept",))       # as 0.12.629 left it
    villa.alerts = []
    look(25)
    assert villa.silent("lock.front_door", **here)
    store.note(iid, {"quieted_at": None}, drop=("quieted_kept",))
    villa.alerts = []
    devices.timeline["lock.front_door"] += [(T0 + timedelta(minutes=26), "locked"), (T0 + timedelta(minutes=33), "unlocked")]
    for m in range(30, 60, 5):
        look(m)
        assert not villa.silent("lock.front_door", **here), m


def test_a_device_that_does_not_answer_is_kept_for_a_while_only(tmp_path):
    from test_alert_desk import T0
    _, villa, devices, look, _, _, _, here = _left_on_purpose(tmp_path)
    look(35)
    devices.timeline["lock.front_door"].append((T0 + timedelta(minutes=36), "unavailable"))
    look(40)
    assert villa.silent("lock.front_door", **here)
    for m in range(45, 85, 5):
        look(m)
    assert not villa.silent("lock.front_door", **here)


def test_an_alert_opened_again_soon_after_not_a_problem_stays_known_at_the_villa(tmp_path):
    from test_alert_desk import BAD, T0, desk, event
    store, villa, devices, look, hear, iid, _, here = _left_on_purpose(tmp_path)
    door = dict(mode="state", bad_states=BAD, priority="P2")
    devices.timeline["lock.front_door"] += [(T0 + timedelta(minutes=23), "locked"), (T0 + timedelta(minutes=25), "unlocked")]
    hear(desk.intake(store, event(phase="resolved", **door), T0 + timedelta(minutes=24), occupancy_reader=lambda: "occupied"), 24)
    new = hear(desk.intake(store, event(started=1790002000, **door), T0 + timedelta(minutes=35),
                           occupancy_reader=lambda: "occupied"), 35)
    assert new["incident_id"] != iid and new["send"]
    look(36)
    assert villa.silent("lock.front_door", **here)
