"""The villa's alerts handed over while the agent was not listening, taken in when it starts (owner's end-to-end test,
2026-10-30: the test lock's alert, handed over during an update's restart, opened no incident — an orphan line on the
tablet). Read from each handing rule's runs since the agent last heard the villa; once each, whichever way it came.
Synthetic villa; ids invented."""
from __future__ import annotations

import asyncio
import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

from ha_fake import FakeHA
from helpers import make_agent
from vesta_agent.ha_events import CONTEXT_KEY
from vesta_agent.roster import Roster

NOW = datetime.now(timezone.utc)
RULE = "automation.example_watchdog"


def handover(incident_id: str, phase: str = "opened") -> dict:
    return {"blueprint": "example_watchdog", "rule_id": RULE, "incident_id": incident_id, "phase": phase,
            "timestamp": f"2026-10-30T00:4{len(phase) % 10}:00+08:00",
            "severity": "critical", "label": "Example device unavailable", "entities": ["lock.example"]}


def run_of(run_id: str, minutes_ago: float, data: dict) -> dict:
    return {"run_id": run_id, "start": (NOW - timedelta(minutes=minutes_ago)).isoformat(),
            "actions": [{"variables": {"context": {"id": f"ctx-{run_id}"}}},
                        {"result": {"event": "vesta_message", "event_data": {"message": "x"}}},
                        {"result": {"event": "vesta_critical_event", "event_data": data}}]}


def agent(tmp_path, runs):
    # the automation ran last when its latest run started; nothing in its own config names the event (on a blueprint it
    # never does: owner's 10-day check, 2026-12-31, every critical alert of a restart lost)
    last = max((r["start"] for r in runs), default=None)
    ha = FakeHA(states={RULE: {"state": "on", "attributes": {"last_triggered": last}},
                        "automation.never_ran": {"state": "on", "attributes": {"last_triggered": None}}},
                traces={RULE: runs})
    return make_agent(tmp_path, {}, roster=Roster.of(owner=[(111, "Owner")]), reader=ha)


def taken_in(v) -> list:
    return [c for c in v.state.calls("critical_event")]


def catch_up(v, last_heard: datetime | None) -> int:
    async def go():
        connected = asyncio.Event()
        connected.set()
        return await v.catch_up(connected, last_heard.isoformat() if last_heard else None)
    return asyncio.run(go())


def test_an_alert_handed_over_while_the_agent_was_away_is_taken_in_at_start(tmp_path, monkeypatch):
    v = agent(tmp_path, [run_of("r0", 120, handover("i-old")),         # before the agent stopped: had been taken in
                         run_of("r1", 3, handover("i-missed"))])         # during the restart
    seen = []

    async def critical(event):
        seen.append(event)
    monkeypatch.setattr(v, "on_critical", critical)
    assert catch_up(v, NOW - timedelta(minutes=5)) == 1
    assert [e["incident_id"] for e in seen] == ["i-missed"]
    # as the socket delivers it: its run's context beside its data (the villa's message of that run is the incident's)
    assert seen[0][CONTEXT_KEY] == "ctx-r1"


def test_one_automation_whose_runs_cannot_be_read_never_hides_the_others(tmp_path):
    v = agent(tmp_path, [run_of("r1", 3, handover("i-missed"))])
    ha, soon = v.reader, (NOW - timedelta(minutes=2)).isoformat()
    ha._states["automation.a_no_runs_kept"] = {"state": "on", "attributes": {"last_triggered": soon}}
    asked = ha.tool

    def tool(name, args, partial=False):
        if args.get("automation_id") == "automation.a_no_runs_kept":
            raise RuntimeError("no runs kept")
        return asked(name, args, partial)
    ha.tool = tool
    assert catch_up(v, NOW - timedelta(minutes=5)) == 1 and len(taken_in(v)) == 1


def test_a_handover_taken_in_live_is_never_taken_in_twice(tmp_path):
    # the last beat comes up to a minute before the stop: a handover inside that minute came live AND is in the runs
    v = agent(tmp_path, [run_of("r1", 1, handover("i-both"))])
    asyncio.run(v.on_critical(handover("i-both")))
    catch_up(v, NOW - timedelta(minutes=2))
    assert len(taken_in(v)) == 1
    # ...while its later phase is its own handover
    asyncio.run(v.on_critical(handover("i-both", phase="resolved")))
    assert len(taken_in(v)) == 2


def test_a_rules_repeat_of_an_open_alert_is_its_own_handover(tmp_path):
    # "still there": the same incident id and phase, a later moment — never taken for the first one
    v = agent(tmp_path, [])
    asyncio.run(v.on_critical(handover("i-1")))
    asyncio.run(v.on_critical({**handover("i-1"), "timestamp": "2026-10-30T01:00:00+08:00"}))
    assert len(taken_in(v)) == 2


def test_a_handover_is_remembered_as_long_as_the_catch_up_looks_back(tmp_path, monkeypatch):
    # the villa messages kept 1 hour, the catch-up 6: one taken in 3 hours before a stop is still known as taken in
    from vesta_agent import missed_at_start
    from vesta_agent.state import State
    monkeypatch.setattr(State, "ha_sent_keep_h", staticmethod(lambda: 1))
    monkeypatch.setattr(missed_at_start, "catch_up_hours", lambda: 6)
    v = agent(tmp_path, [])
    early = NOW - timedelta(hours=3)
    assert v.state.alert_seen("i-1:opened:t", at=early) is False
    assert v.state.alert_seen("i-2:opened:t", at=NOW) is False      # a later write prunes what is past the window
    assert v.state.alert_seen("i-1:opened:t", at=NOW) is True


def test_what_was_missed_is_asked_for_again_until_the_villa_answers(tmp_path, monkeypatch):
    # review, 2026-12-31: read once, right after a restart of the villa's system, when its history is often not ready
    v = agent(tmp_path, [run_of("r1", 3, handover("i-missed"))])
    monkeypatch.setattr("vesta_agent.missed_at_start.READ_AGAIN_S", (0, 0, 0))
    real, left = v.reader.all_entity_ids, [2]

    def not_ready(*a, **kw):
        if left[0]:
            left[0] -= 1
            raise ConnectionError("not ready")
        return real(*a, **kw)
    monkeypatch.setattr(v.reader, "all_entity_ids", not_ready)
    assert catch_up(v, NOW - timedelta(minutes=5)) == 1 and len(taken_in(v)) == 1


def test_an_alert_whose_handling_was_cut_is_handled_again_and_one_that_always_fails_is_given_up(tmp_path, monkeypatch):
    # owner, 2026-12-31: marked as taken in before the alert desk ran, one cut by a restart never got its number
    from vesta_agent import app
    v = agent(tmp_path, [])
    ran, answers = [], []

    async def job(sk, cmd, timeout=None, values=None, origin=None, decided=None, told=None):
        ran.append(cmd)
        got = answers.pop(0)
        if isinstance(got, BaseException):
            raise got
        return got
    monkeypatch.setattr(v, "run_code_job", job)
    monkeypatch.setattr(v.skills, "handlers", lambda what: [(SimpleNamespace(name="alert-desk"), "desk.py")])
    ev = {**handover("i-cut"), "timestamp": NOW.isoformat()}
    answers[:] = [asyncio.CancelledError(), {"decision": "new"}]
    try:
        asyncio.run(v.on_critical(ev))                                     # the agent stopped in the middle
    except asyncio.CancelledError:
        pass
    assert asyncio.run(v.unfinished_alerts()) == 1 and len(ran) == 2
    assert asyncio.run(v.unfinished_alerts()) == 0 and len(ran) == 2       # handled: never again
    # a script that had nothing to say ended; one that stopped did not, and is tried ALERT_TRIES times, no more
    answers[:] = [{}]
    asyncio.run(v.on_critical({**ev, "incident_id": "i-silent"}))
    assert asyncio.run(v.unfinished_alerts()) == 0
    ran.clear()
    answers[:] = [app.Stopped() for _ in range(10)]
    asyncio.run(v.on_critical({**ev, "incident_id": "i-fails"}))
    for _ in range(6):
        asyncio.run(v.unfinished_alerts())
    assert len(ran) == 1 + app.ALERT_TRIES and v.state.alerts_unfinished() == {}


def desk_agent(tmp_path, monkeypatch, answers: list, ran: list):
    """An agent whose alert desk answers `answers` in turn, each kept and then carried out as run_code_job does;
    an answer (result, "cut") is cut after it was decided and before it was carried out."""
    v = agent(tmp_path, [])
    sent = []

    async def carry(res, skill=None, origin=None, later=None):
        sent.append(res)
        return {}

    async def job(sk, cmd, timeout=None, values=None, origin=None, decided=None, told=None):
        with open(values["event"], encoding="utf-8") as f:
            ran.append(json.load(f)["phase"])
        res = answers.pop(0)
        cut = isinstance(res, tuple)
        res = res[0] if cut else res
        if isinstance(res, BaseException):
            raise res
        decided(res)
        if cut:
            raise asyncio.CancelledError()
        await carry(res)
        told()
        if res.get("cut_after"):
            raise asyncio.CancelledError()
        return res
    monkeypatch.setattr(v, "run_code_job", job)
    monkeypatch.setattr(v.outcome, "carry_out", carry)
    monkeypatch.setattr(v.skills, "handlers", lambda what: [(SimpleNamespace(name="alert-desk"), "desk.py")])
    return v, sent


def cut_short(v, ev) -> None:
    try:
        asyncio.run(v.on_critical(ev))
    except asyncio.CancelledError:
        pass


def test_an_alert_decided_and_not_told_is_told_at_the_next_try_without_being_decided_twice(tmp_path, monkeypatch):
    # review, 2026-12-31: decided again, the desk read it as a blink of itself and nobody was told
    ran = []
    v, told = desk_agent(tmp_path, monkeypatch, [({"decision": "counted", "send": ["P1"]}, "cut")], ran)
    cut_short(v, {**handover("i-cut"), "timestamp": NOW.isoformat()})
    assert told == [] and ran == ["opened"]
    assert asyncio.run(v.unfinished_alerts()) == 1
    assert [t["send"] for t in told] == [["P1"]] and ran == ["opened"]
    assert asyncio.run(v.unfinished_alerts()) == 0 and len(told) == 1


def test_an_unfinished_alert_is_handled_before_its_own_all_clear_never_after(tmp_path, monkeypatch):
    # review, 2026-12-31: handled again after its all-clear, it opened an alert for a problem already over
    ran = []
    v, _told = desk_agent(tmp_path, monkeypatch, [asyncio.CancelledError(), {"decision": "new"}, {"decision": "closed"}], ran)
    cut_short(v, {**handover("i-1"), "timestamp": NOW.isoformat()})
    asyncio.run(v.on_critical({**handover("i-1", "resolved"), "timestamp": (NOW + timedelta(minutes=1)).isoformat()}))
    assert ran == ["opened", "opened", "resolved"] and v.state.alerts_unfinished() == {}
    assert asyncio.run(v.unfinished_alerts()) == 0 and len(ran) == 3


def test_an_alert_told_before_the_stop_is_not_told_again(tmp_path, monkeypatch):
    # review, 2026-12-31: stopped while the tablet's faults were saved, after Telegram had it, it came a second time
    ran = []
    v, sent = desk_agent(tmp_path, monkeypatch, [{"decision": "new", "cut_after": True}], ran)
    cut_short(v, {**handover("i-told"), "timestamp": NOW.isoformat()})
    assert len(sent) == 1 and asyncio.run(v.unfinished_alerts()) == 0 and len(sent) == 1


def test_an_alert_closed_since_the_stop_is_not_told_as_back(tmp_path, monkeypatch):
    ran = []
    v, sent = desk_agent(tmp_path, monkeypatch, [({"decision": "reopened", "incident_id": 7, "send": ["Back"]}, "cut")], ran)
    cut_short(v, {**handover("i-back"), "timestamp": NOW.isoformat()})
    monkeypatch.setattr(v.outcome.buttons, "open", lambda iid: False)          # closed with Done meanwhile
    asyncio.run(v.unfinished_alerts())
    assert sent == [] and v.state.alerts_unfinished() == {}


def test_an_alert_told_is_not_told_again_when_the_agent_stops_during_the_kiosks_saves(tmp_path, monkeypatch):
    # review, 2026-12-31: the real run, stopped in the Kiosk's saves after Telegram had the alert — at its first try,
    # and at the try after a stop
    from vesta_agent import app
    v = agent(tmp_path, [])
    sent = []

    async def carry(res, skill=None, origin=None, later=None):
        sent.append(res["send"])

    async def stopped(later):
        raise asyncio.CancelledError()
    answer = SimpleNamespace(ok=True, error=None, result=lambda: {"decision": "new", "send": ["P1"]})
    monkeypatch.setattr(app.script_run, "run_command", lambda *a, **k: answer)
    monkeypatch.setattr(v.outcome, "carry_out", carry)
    monkeypatch.setattr(v.outcome, "finish", stopped)
    monkeypatch.setattr(v.skills, "handlers", lambda what: [(SimpleNamespace(name="alert-desk"), "desk.py")])
    ev = {**handover("i-saves"), "timestamp": NOW.isoformat()}
    cut_short(v, ev)
    assert sent == [["P1"]] and v.state.alerts_unfinished() == {}
    # decided, stopped before it was told, then stopped again in the saves of the next try
    again = {**ev, "incident_id": "i-again"}
    key = v.intake.key(again)
    v.state.alert_begun(key, again, 0, {"alert-desk": {"decision": "new", "send": ["P1"]}})
    for _ in range(2):
        try:
            asyncio.run(v.unfinished_alerts())
        except asyncio.CancelledError:
            pass
    assert len(sent) == 2 and v.state.alerts_unfinished() == {}
