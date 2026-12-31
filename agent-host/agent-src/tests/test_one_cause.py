"""One cause, one alert; an alert that reached the owner rings no more on a timer; a reading that moved updates its card (owner, 2026-12-31).
Invented entities."""
from __future__ import annotations

import importlib.util
import os
from datetime import datetime, timedelta, timezone

import pytest

from helpers import STARTER_SKILLS
from vesta_shared import message_format
from vesta_shared.store import Incident, Store

spec = importlib.util.spec_from_file_location("desk_cause", os.path.join(STARTER_SKILLS, "alert-desk", "scripts", "desk.py"))
desk = importlib.util.module_from_spec(spec)
spec.loader.exec_module(desk)
T0 = datetime(2026, 12, 31, 3, 0, tzinfo=timezone.utc)


def m(minutes: float) -> datetime:
    return T0 + timedelta(minutes=minutes)


@pytest.fixture
def store(tmp_path):
    return Store(str(tmp_path / "store.sqlite"))


def alert(store, at, blueprint, name, prio, said, run=1):
    return desk.intake(store, {
        "blueprint": blueprint, "rule_id": f"automation.{name}", "rule_uid": name, "phase": "opened",
        "incident_id": f"automation.{name}-{run}", "severity": "warning", "priority": prio, "label": name,
        "entities": [f"switch.{name}"], "summary": said, "timestamp": at.isoformat(), "_context_id": f"CTX-{name}-{run}"},
        at, occupancy_reader=lambda: "occupied")


def restart(store, at=T0):
    return alert(store, at, "critical_system", "restart_guard", "P1", "System restarted\nPower cut")["incident_id"]


def pump(store, at, name="pump", prio="P2", run=1):
    return alert(store, at, "critical_schedule", name, prio, f"{name} is off\nCheck it", run)


def test_equipment_a_restart_stopped_is_listed_on_the_restarts_alert(store):
    cause = restart(store)
    a, b = pump(store, m(5)), pump(store, m(6), "relay")
    for res in (a, b):
        assert res["decision"] == "explained" and res["send"] == []
        assert res["ha_messages"][0]["incident_id"] == cause               # the villa's message becomes the cause's card
    text = desk.about(store.incident(cause), "x")["text"]
    assert text.index("System restarted") < text.index("• pump is off") < text.index("• relay is off")
    assert store.incident(a["incident_id"])["state"] == Incident.HELD
    pump(store, m(10), run=2)
    assert desk.about(store.incident(cause), "x")["text"].count("pump is off") == 1


def test_one_that_is_back_leaves_the_restarts_card_and_makes_no_message_of_its_own(store):
    cause = restart(store)
    pump(store, m(5)), pump(store, m(6), "relay")
    res = desk.intake(store, {"blueprint": "critical_schedule", "rule_id": "automation.pump", "rule_uid": "pump",
                              "incident_id": "automation.pump-1", "phase": "resolved", "priority": "P2",
                              "entities": ["switch.pump"], "summary": "pump is on", "_context_id": "CTX-ok"}, m(9))
    assert [h["incident_id"] for h in res["ha_messages"]] == [cause] and res["send"] == []
    text = desk.about(store.incident(cause), "x")["text"]
    assert "relay is off" in text and "pump is off" not in text


def test_still_there_later_it_is_an_alert_of_its_own_once(store):
    restart(store)
    iid = pump(store, m(5))["incident_id"]

    def told(at):
        return [s for s in desk.tick(store, at)["send"] if s["incident_id"] == iid]
    assert told(m(60)) == []
    assert {s["stage"] for s in told(m(66))} == {"new"}
    assert store.incident(iid)["state"] == Incident.ASKED
    assert told(m(67)) == []


def test_the_restarts_alert_closed_by_a_person_leaves_none_of_them_behind(store):
    cause = restart(store)
    iid = pump(store, m(5))["incident_id"]
    desk.reply(store, cause, "done", "owner", m(10), name="Owner")
    assert [s for s in desk.tick(store, m(11))["send"] if s["incident_id"] == iid]
    assert store.incident(iid)["state"] == Incident.ASKED


@pytest.mark.parametrize("prio, at, before", [("P1", 5, True), ("P2", 45, True), ("P2", 5, False)])
def test_a_p1_a_late_one_and_one_without_a_restart_are_alerts_as_any(store, prio, at, before):
    if before:
        restart(store)
    assert pump(store, m(at), prio=prio)["decision"] == "new"


def test_one_that_becomes_a_p1_leaves_the_restarts_card(store):
    restart(store)
    iid = pump(store, m(5))["incident_id"]
    res = pump(store, m(10), prio="P1", run=2)
    assert res["incident_id"] == iid and res["send"] and store.incident(iid)["state"] == Incident.ASKED


def rings(store, iid, start, end):
    """Each message the desk sends of alert `iid` between two moments that rings: when, and whom."""
    return [(t, s["to"]) for t in range(start, end, 5) for s in desk.tick(store, m(t))["send"]
            if s["incident_id"] == iid and message_format.rings(s["stage"], s.get("mark"))]


def leak(store, prio):
    return alert(store, T0, "critical_binary_trip", "leak", prio, "Water leak\nClose the valve")["incident_id"]


@pytest.mark.parametrize("prio", ["P1", "P2"])
def test_an_ongoing_alert_rings_no_more_once_it_has_reached_the_owner(store, prio):
    # owner, 2026-12-31, live #402 and #403: "once it has reached the owner, stop ringing the phone regularly"
    iid = leak(store, prio)
    # a P1 reached the owner from the start: never escalated (owner, #402: "P1 shouldn't generate any escalation"); the
    # facility manager is asked once, never reminded (owner, 2027-01-01: "I don't want any reminded after 15min for the FM")
    assert rings(store, iid, 5, 3 * 24 * 60) == ([(45, "owner")] if prio == "P2" else [])
    assert store.incident(iid)["closed_at"] is None, "still open on its card"


@pytest.mark.usefixtures("one_reminder")
@pytest.mark.parametrize("prio", ["P1", "P2"])
def test_a_villa_that_wants_a_reminder_still_gets_one(store, prio):
    assert rings(store, leak(store, prio), 5, 3 * 24 * 60) == [(15, "fm")] + ([(45, "owner")] if prio == "P2" else [])


def ended(store, at):
    desk.intake(store, {"blueprint": "critical_binary_trip", "rule_id": "automation.leak", "rule_uid": "leak",
                        "incident_id": "automation.leak-1", "phase": "resolved", "priority": "P2",
                        "entities": ["switch.leak"], "summary": "dry", "_context_id": "CTX-ok"}, at)


def test_a_p2_that_comes_back_reaches_the_owner_once_counted_from_its_return(store):
    iid = leak(store, "P2")
    assert rings(store, iid, 5, 20) == []
    ended(store, m(20))
    assert alert(store, m(30), "critical_binary_trip", "leak", "P2", "Water leak\nClose the valve", 2)["incident_id"] == iid
    assert rings(store, iid, 35, 600) == [(75, "owner")]


def test_a_p2_listed_on_a_restart_then_asked_reaches_the_owner_once(store):
    restart(store)
    iid = pump(store, m(5))["incident_id"]
    assert rings(store, iid, 5, 600) == [(65, "fm"), (110, "owner")]


@pytest.mark.parametrize("was", [Incident.ASKED, Incident.REASKED])
def test_a_p2_raised_to_p1_as_its_escalation_falls_due_is_not_escalated(store, monkeypatch, was):
    iid = leak(store, "P2")
    store.move(iid, (Incident.ASKED,), was)
    look = desk.closes_soon

    def raised_meanwhile(*a):
        alert(store, m(46), "critical_binary_trip", "leak", "P1", "Water leak\nClose the valve", 2)
        return look(*a)
    monkeypatch.setattr(desk, "closes_soon", raised_meanwhile)
    assert desk.tick(store, m(46))["escalated"] == [] and store.incident(iid)["state"] == Incident.ASKED


def test_an_alert_reminded_before_the_update_still_reaches_the_owner_once(store):
    iid = leak(store, "P2")
    store.move(iid, (Incident.ASKED,), Incident.REASKED, reasked_at=m(15).isoformat())
    assert rings(store, iid, 20, 300) == [(45, "owner")]


def test_a_need_help_is_an_answer_nothing_rings_after_it(store):
    iid = leak(store, "P1")
    desk.reply(store, iid, "need_help", "fm", m(5), name="FM")
    assert rings(store, iid, 10, 300) == []


@pytest.mark.parametrize("readings, decisions", [
    (("6300 W", "6500 W", "9400 W"), ("blinked", "counted")),
    (("6000 W", "6800 W", "7600 W"), ("blinked", "counted")),      # it creeps up: measured from what the card says
    (("6300 W for 5 min", "6300 W for 50 min"), ("blinked",)),     # lasting longer is no worse reading
])
def test_a_reading_that_moved_updates_its_card(store, readings, decisions):
    def load(at, reading, run):
        return alert(store, at, "critical_condition", "phase", "P2", f"Phase A high\n{reading}", run)
    iid = load(T0, readings[0], 1)["incident_id"]
    for n, (reading, decision) in enumerate(zip(readings[1:], decisions), start=2):
        assert load(m(n * 3), reading, n)["decision"] == decision, reading
    shown = desk.about(store.incident(iid), "x")["text"]
    assert (readings[-1] if decisions[-1] == "counted" else readings[0]) in shown


class Villa:
    """What the villa's system answers when the desk reads an alert's claim again; `down`: it does not answer."""
    val, down = "true", False

    def _up(self):
        if self.down:
            raise OSError("down")

    def template(self, _text):
        self._up()
        return self.val

    def states(self, ids=None):
        self._up()
        return {e: {"entity_id": e, "state": "on", "attributes": {}} for e in ids or []}

    def not_found(self, _ids):
        self._up()
        return []

    def __getattr__(self, name):
        raise OSError(name)


def rung(res, iid):
    return [s["to"] for s in res["send"] if s["incident_id"] == iid and s["stage"] in ("new", "back", "reminder", "escalated", "stronger")]


@pytest.mark.usefixtures("one_reminder")
def test_a_villa_unreadable_after_one_clear_look_never_silences_a_leak(store):
    # review, 2026-12-31: one clear reading, then nothing readable: no reminder, no call, for ever
    villa, iid = Villa(), leak(store, "P2")
    store.note(iid, {"claim": "x"})
    villa.val = "false"
    desk.tick(store, m(3), client=villa)
    villa.down = True
    at = [t for t in range(8, 180, 5) if rung(desk.tick(store, m(t), client=villa), iid)]
    assert at[0] <= 23 and len(at) == 2, at                # the reminder, then the owner's call


def test_a_listed_pump_is_never_held_for_ever_by_one_clear_look(store):
    restart(store)
    villa, iid = Villa(), pump(store, m(5))["incident_id"]
    store.note(iid, {"claim": "x"})
    villa.val = "false"
    desk.tick(store, m(6), client=villa)
    villa.down = True
    assert [t for t in range(10, 90, 5) if "new" in {s["stage"] for s in desk.tick(store, m(t), client=villa)["send"]
                                                    if s["incident_id"] == iid}] == [65]


@pytest.mark.usefixtures("one_reminder")
@pytest.mark.parametrize("reads", ["true", "false"])
def test_a_p1_that_goes_off_and_on_is_still_reminded_once(store, reads):
    villa, iid = Villa(), leak(store, "P1")
    store.note(iid, {"claim": "x"})
    villa.val, stages = reads, []
    for n, t in enumerate(range(5, 240, 5), start=2):
        stages += [s["stage"] for s in desk.tick(store, m(t), client=villa)["send"]
                   if s["incident_id"] == iid and s["stage"] != "still"]
        if store.incident(iid)["closed_at"] is None:
            alert(store, m(t + 2), "critical_binary_trip", "leak", "P1", "Water leak\nClose the valve", n)
    assert stages == ["reminder"], stages


def test_a_problem_that_becomes_a_p1_rings_once_for_both_then_no_more(store):
    iid = leak(store, "P2")
    res = alert(store, m(3), "critical_binary_trip", "leak", "P1", "Water leak\nClose the valve", 2)
    assert res["incident_id"] == iid and set(rung(res, iid)) == {"owner", "fm"}
    assert rings(store, iid, 5, 120) == []
    again = alert(store, m(121), "critical_binary_trip", "leak", "P1", "Water leak\nClose the valve", 3)
    assert not rung(again, iid), "the same priority again is quiet"


@pytest.mark.parametrize("how", ["cockpit", "gave_up", "read_over"])
def test_the_restarts_card_lists_only_what_it_still_stands_for(store, how):
    cause = restart(store)
    iid = pump(store, m(5))["incident_id"]
    villa = None
    if how == "cockpit":
        desk.Problems(store).closed_in_kiosk(store.last_task(f"incident:{iid}")["id"], "said", at=m(7).isoformat(), who="JM")
    elif how == "gave_up":
        desk.intake(store, {"blueprint": "critical_schedule", "rule_id": "automation.pump", "rule_uid": "pump",
                            "incident_id": "automation.pump-1", "phase": "abandoned", "still_true": True, "priority": "P2",
                            "entities": ["switch.pump"], "summary": "pump is off", "_context_id": "CTX-x"}, m(9))
    else:
        villa = Villa()
        villa.val = "false"
        store.note(iid, {"claim": "x"})
    for t in (10, 20, 25):
        desk.tick(store, m(t), client=villa)
    assert "pump is off" not in desk.about(store.incident(cause), "x")["text"]


def test_a_listed_alert_lowered_meanwhile_asks_nobody(store):
    restart(store)
    iid = pump(store, m(5))["incident_id"]
    pump(store, m(9), prio="P3", run=2)
    assert not [s for t in range(10, 200, 5) for s in desk.tick(store, m(t))["send"] if s["incident_id"] == iid]
    assert store.incident(iid)["state"] == Incident.DIGEST


@pytest.mark.usefixtures("one_reminder")
def test_a_reminder_of_the_restart_never_lists_a_pump_closed_since(store):
    cause = restart(store)
    iid = pump(store, m(5))["incident_id"]
    desk.Problems(store).closed_in_kiosk(store.last_task(f"incident:{iid}")["id"], "said", at=m(14).isoformat(), who="JM")
    told = [s for s in desk.tick(store, m(16))["send"] if s["incident_id"] == cause]
    assert "reminder" in {s["stage"] for s in told} and not [s for s in told if "pump is off" in s["text"]]
