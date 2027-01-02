"""Three points of the architecture scan (owner, 2027-01-02): a Retune proposal counts the alerts nobody answered, one
device at a time; a reopened task counts the days it was really open; a fault whose answer was lost is made once.
Synthetic villa; ids invented."""
from __future__ import annotations

import asyncio
import importlib.util
import os
import sys
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import pytest

from helpers import STARTER_SKILLS, make_agent
from kiosk_fake import FakeKiosk
from test_ticket_offer import _asked, _press
from vesta_agent.kiosk import KioskError
from vesta_agent.roster import Roster
from vesta_shared import close_kind
from vesta_shared import message_format as mf
from vesta_shared.problems import Problems
from vesta_shared.store import Store

spec = importlib.util.spec_from_file_location("desk_scan", os.path.join(STARTER_SKILLS, "alert-desk", "scripts", "desk.py"))
desk = importlib.util.module_from_spec(spec)
spec.loader.exec_module(desk)

T0 = datetime(2026, 12, 20, 8, 0, tzinfo=timezone.utc)
RULE = "automation.doors"
LIMIT = int(desk.DEFAULTS["alert_fatigue_per_month"])


def run(c):
    return asyncio.run(c)


# ---------------------------------------------------------------------------------------------- 1 · Retune
def _alert(store, door, k, press=None, sev="critical"):
    """Alert `k` (one every 5 hours: each a new one) of `door`: answered by `press`, then over by itself."""
    at = T0 + timedelta(hours=5 * k)
    ev = {"blueprint": "critical_watchdog", "rule_id": RULE, "incident_id": f"{RULE}-{door}-{k}", "severity": sev,
          "label": "Door open", "entities": [door], "summary": "Door open", "state": "on", "bad_states": ["on"]}
    iid = desk.intake(store, {**ev, "phase": "opened"}, at)["incident_id"]
    if press:
        press(store, iid, at + timedelta(minutes=5))
    desk.intake(store, {**ev, "phase": "resolved"}, at + timedelta(minutes=20))
    return at + timedelta(hours=1)


def _proposed(store, now):
    desk.tick(store, now)
    return [(p["title"], p["detail"]) for p in store.proposals()]


def _button(option):
    return lambda store, iid, at: desk.reply(store, iid, option, "fm", at)


def _in_vesta(kind):
    return lambda store, iid, at: Problems(store).closed_in_kiosk(
        store.last_task(f"incident:{iid}")["id"], "Done", at=at.isoformat(), who="JM", kind=kind)


def _open_ticket(store, iid, at):
    Problems(store).taken_in_kiosk(store.last_task(f"incident:{iid}")["id"], "Ticket opened by JM")


def test_alerts_nobody_answered_are_proposed_naming_the_device_and_one_fewer_is_not(tmp_path):
    store = Store(str(tmp_path / "s.sqlite"))
    for k in range(LIMIT - 1):
        now = _alert(store, "binary_sensor.front_door", k)
    assert _proposed(store, now) == []
    now = _alert(store, "binary_sensor.front_door", LIMIT - 1)
    ((title, detail),) = _proposed(store, now)
    assert title == "Retune 'Doors': it fires too often"
    assert detail.startswith(f"Unanswered alerts of the automation 'Doors' in 30 days: Front door {LIMIT}.")
    # still open at the next count: the same proposal, with the count of today
    now = _alert(store, "binary_sensor.front_door", LIMIT)
    ((again, detail),) = _proposed(store, now)
    assert again == title and f"Front door {LIMIT + 1}." in detail


@pytest.mark.parametrize("press", [
    _button("done"), _button("not_a_problem"), _button("need_help"), _open_ticket,
    _in_vesta(close_kind.DONE), _in_vesta(close_kind.NOT_A_PROBLEM)],
    ids=["done", "not_a_problem", "need_help", "open_ticket", "done_in_vesta", "not_a_problem_in_vesta"])
def test_answered_alerts_never_propose_a_retune(tmp_path, press):
    store = Store(str(tmp_path / "s.sqlite"))
    for k in range(LIMIT + 2):
        now = _alert(store, "binary_sensor.front_door", k, press)
    assert len(store.incident_occurrences()) == LIMIT + 2 and _proposed(store, now) == []


def test_three_busy_doors_are_not_one_bad_automation(tmp_path):
    store = Store(str(tmp_path / "s.sqlite"))
    for k in range(LIMIT + 4):
        now = _alert(store, f"binary_sensor.door_{k % 3}", k)
    assert _proposed(store, now) == []


def test_an_alert_back_within_its_watch_is_answered_run_by_run(tmp_path):
    # the same number, back every hour: the runs a person answered are not counted, the others are
    store = Store(str(tmp_path / "s.sqlite"))
    for k in range(6):
        at = T0 + timedelta(hours=k)
        ev = {"blueprint": "critical_watchdog", "rule_id": RULE, "incident_id": f"{RULE}-{k}", "severity": "critical",
              "label": "Door open", "entities": ["binary_sensor.front_door"], "summary": "Door open", "state": "on",
              "bad_states": ["on"]}
        iid = desk.intake(store, {**ev, "phase": "opened"}, at)["incident_id"]
        if k % 2:
            desk.reply(store, iid, "need_help", "fm", at + timedelta(minutes=5))
        desk.intake(store, {**ev, "phase": "resolved"}, at + timedelta(minutes=20))
    assert len(store.incidents(open_only=False)) == 1
    assert desk.unanswered(store, T0.isoformat()) == {RULE: {"binary_sensor.front_door": 3}}


def test_a_done_then_still_there_stays_answered(tmp_path):
    from vesta_shared import alert_watch as W
    store = Store(str(tmp_path / "s.sqlite"))
    iid = store.new_incident("k", RULE, "binary_sensor.front_door", "P2", {}, T0.isoformat())
    Problems(store).person_done(iid, mf.ON_TELEGRAM, who="JM", at=(T0 + timedelta(minutes=5)).isoformat())
    W.not_over(store, iid)
    store.update_incident(iid, state="resolved", closed_at=(T0 + timedelta(hours=1)).isoformat())
    assert desk.unanswered(store, T0.isoformat()) == {}


def test_an_alert_held_or_sent_to_nobody_or_still_open_is_not_counted(tmp_path):
    store = Store(str(tmp_path / "s.sqlite"))
    over = {"state": "resolved", "closed_at": (T0 + timedelta(hours=1)).isoformat()}
    held = store.new_incident("h", RULE, "binary_sensor.a", "P2", {"held": {"words": "expected"}}, T0.isoformat())
    store.update_incident(held, **over)
    store.update_incident(store.new_incident("l", RULE, "binary_sensor.b", "P4", {}, T0.isoformat()), **over)
    store.new_incident("o", RULE, "binary_sensor.c", "P2", {}, T0.isoformat())
    assert desk.unanswered(store, T0.isoformat()) == {}
    # held first, then asked: a person had it
    store.update_incident(held, asked_at=(T0 + timedelta(minutes=10)).isoformat())
    assert desk.unanswered(store, T0.isoformat()) == {RULE: {"binary_sensor.a": 1}}


# ---------------------------------------------------------------------------------------------- 2 · days to close
def _monthly(store):
    sys.path.insert(0, os.path.join(STARTER_SKILLS, "reports", "scripts"))
    import compose
    import facts
    c = facts.Ctx.__new__(facts.Ctx)
    c.store, c.Z, c.start, c.end = store, ZoneInfo("UTC"), date(2026, 11, 1), date(2026, 11, 30)
    c.s_dt, c.e_dt = datetime(2026, 11, 1, tzinfo=timezone.utc), datetime(2026, 12, 1, tzinfo=timezone.utc)
    c.energy, c.cfg, c._incidents, c.ha_alerts = {}, {}, None, (lambda: [])
    return compose.page({"zone": "UTC", "order": ["kpis_month"], "sections": {"kpis_month": facts.s_kpis_month(c)}}, {})


def _task(store):
    tid = store.add_task("PM-X", "sensor.pump", "Pump weak", source="finding:1")
    store.db.execute("UPDATE tasks SET created_at='2026-11-01T00:00:00+00:00' WHERE id=?", (tid,))
    return tid


def test_a_reopened_task_counts_only_the_days_it_was_open(tmp_path):
    store = Store(str(tmp_path / "s.sqlite"))
    tid = _task(store)
    store.close_task(tid, at="2026-11-02T00:00:00+00:00")
    store.reopen_task(tid, "Pump weak", at="2026-11-29T00:00:00+00:00")
    store.close_task(tid, at="2026-11-30T00:00:00+00:00")
    assert "median 2.0 days to close" in _monthly(store)
    # a third opening adds its own days, the same way
    store.reopen_task(tid, "Pump weak", at="2026-11-30T06:00:00+00:00")
    store.close_task(tid, at="2026-11-30T18:00:00+00:00")
    assert "median 2.5 days to close" in _monthly(store)


def test_a_task_reopened_before_its_openings_were_kept_counts_from_its_last_reopening(tmp_path):
    path = str(tmp_path / "s.sqlite")
    store = Store(path)
    tid = _task(store)
    store.close_task(tid, at="2026-11-02T00:00:00+00:00")
    store.reopen_task(tid, "Pump weak", at="2026-11-29T00:00:00+00:00")
    store.close_task(tid, at="2026-11-30T00:00:00+00:00")
    store.db.execute("ALTER TABLE tasks DROP COLUMN open_before_s"); store.db.commit(); store.db.close()
    assert "median 1.0 days to close" in _monthly(Store(path))


# ---------------------------------------------------------------------------------------------- 3 · one fault
class LosingKiosk(FakeKiosk):
    """Keeps every save; the answer to the next `lose` of them never arrives."""
    lose = 0

    async def _req(self, method, path, body=None, **kw):
        got = await super()._req(method, path, body, **kw)
        if method == "PUT" and self.lose:
            self.lose -= 1
            raise KioskError(f"{method} {path}: ServerDisconnectedError")
        return got


def _villa(tmp_path):
    k = LosingKiosk()
    v = make_agent(tmp_path, {}, roster=Roster.of(fm=[(222, "JM")]), kiosk=k)
    st = Store(v.s.store_path)
    st.raise_finding("PM-X", "sensor.example_a", "offline", "2026-12-09", "P3", "A offline", {})
    return k, v, st


def test_a_fault_whose_answer_was_lost_is_not_made_again(tmp_path):
    k, v, st = _villa(tmp_path)
    k.lose = 1
    run(v.tickets.repair())
    run(v.tickets.repair())
    assert k.tickets == [("A offline", "sensor.example_a")]
    assert [t["todo_uid"] for t in st.tasks(None)] == ["t1"]


def test_a_fault_closed_before_the_agent_knew_it_was_made_stays_closed(tmp_path):
    k, v, st = _villa(tmp_path)
    k.lose = 1
    run(v.tickets.repair())
    k.person_closes("t1", by="JM", at=datetime.now(timezone.utc).isoformat())
    run(v.tickets.repair())
    assert len(k.tickets) == 1 and k.ticket("t1")["status"] == "resolved"
    assert st.tasks("open") == []


def test_create_pressed_again_after_a_lost_answer_makes_one_fault(tmp_path, monkeypatch):
    v, k, _ = _asked(tmp_path, monkeypatch, {"title": "Check the float switch"})
    real, lost = k._req, []

    async def losing(method, path, body=None, **kw):
        got = await real(method, path, body, **kw)
        if method == "PUT" and not lost:
            lost.append(path)
            raise KioskError("PUT: TimeoutError")
        return got
    k._req = losing
    _press(v)
    _press(v)
    assert lost and k.tickets == [("Check the float switch", None)]


def test_the_real_id_is_the_requests_own():
    from vesta_agent.kiosk import MINE, Kiosk
    k = Kiosk("http://kiosk.invalid", "token")
    a = k._ticket_id("task:1:2026-12-09T00:00:00+00:00")
    assert a == k.fault_id_of("task:1:2026-12-09T00:00:00+00:00") and a.startswith(MINE)
    assert a != k._ticket_id("task:1:2026-12-10T00:00:00+00:00") and k._ticket_id() != k._ticket_id()
