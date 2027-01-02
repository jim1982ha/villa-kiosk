"""The villa's alerts handed over while the agent was not listening, taken in when it starts (owner's end-to-end test,
2026-10-30: the test lock's alert, handed over during an update's restart, opened no incident — an orphan line on the
tablet). Read from each handing rule's runs since the agent last heard the villa; once each, whichever way it came.
Synthetic villa; ids invented."""
from __future__ import annotations

import asyncio
import json
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import pytest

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
        return await v.handovers.back(connected, last_heard.isoformat() if last_heard else None)
    return asyncio.run(go())


def test_an_alert_handed_over_while_the_agent_was_away_is_taken_in_at_start(tmp_path, monkeypatch):
    v = agent(tmp_path, [run_of("r0", 120, handover("i-old")),         # before the agent stopped: had been taken in
                         run_of("r1", 3, handover("i-missed"))])         # during the restart
    seen = []

    async def critical(event, decided, keep, told):
        seen.append(event)
        return True
    monkeypatch.setattr(v.handovers, "handle", critical)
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
    asyncio.run(v.handovers.heard(handover("i-both")))
    catch_up(v, NOW - timedelta(minutes=2))
    assert len(taken_in(v)) == 1
    # ...while its later phase is its own handover
    asyncio.run(v.handovers.heard(handover("i-both", phase="resolved")))
    assert len(taken_in(v)) == 2


def test_a_rules_repeat_of_an_open_alert_is_its_own_handover(tmp_path):
    # "still there": the same incident id and phase, a later moment — never taken for the first one
    v = agent(tmp_path, [])
    asyncio.run(v.handovers.heard(handover("i-1")))
    asyncio.run(v.handovers.heard({**handover("i-1"), "timestamp": "2026-10-30T01:00:00+08:00"}))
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
    from vesta_agent import app, handover as handing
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
        asyncio.run(v.handovers.heard(ev))                                     # the agent stopped in the middle
    except asyncio.CancelledError:
        pass
    assert asyncio.run(v.handovers.unfinished()) == 1 and len(ran) == 2
    assert asyncio.run(v.handovers.unfinished()) == 0 and len(ran) == 2       # handled: never again
    # a script that had nothing to say ended; one that stopped did not, and is tried ALERT_TRIES times, no more
    answers[:] = [{}]
    asyncio.run(v.handovers.heard({**ev, "incident_id": "i-silent"}))
    assert asyncio.run(v.handovers.unfinished()) == 0
    ran.clear()
    answers[:] = [app.Stopped() for _ in range(10)]
    asyncio.run(v.handovers.heard({**ev, "incident_id": "i-fails"}))
    for _ in range(6):
        asyncio.run(v.handovers.unfinished())
    assert len(ran) == 1 + handing.ALERT_TRIES and v.state.alerts_unfinished() == {}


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
        asyncio.run(v.handovers.heard(ev))
    except asyncio.CancelledError:
        pass


def test_an_alert_decided_and_not_told_is_told_at_the_next_try_without_being_decided_twice(tmp_path, monkeypatch):
    # review, 2026-12-31: decided again, the desk read it as a blink of itself and nobody was told
    ran = []
    v, told = desk_agent(tmp_path, monkeypatch, [({"decision": "counted", "send": ["P1"]}, "cut")], ran)
    cut_short(v, {**handover("i-cut"), "timestamp": NOW.isoformat()})
    assert told == [] and ran == ["opened"]
    assert asyncio.run(v.handovers.unfinished()) == 1
    assert [t["send"] for t in told] == [["P1"]] and ran == ["opened"]
    assert asyncio.run(v.handovers.unfinished()) == 0 and len(told) == 1


def test_an_unfinished_alert_is_handled_before_its_own_all_clear_never_after(tmp_path, monkeypatch):
    # review, 2026-12-31: handled again after its all-clear, it opened an alert for a problem already over
    ran = []
    v, _told = desk_agent(tmp_path, monkeypatch, [asyncio.CancelledError(), {"decision": "new"}, {"decision": "closed"}], ran)
    cut_short(v, {**handover("i-1"), "timestamp": NOW.isoformat()})
    asyncio.run(v.handovers.heard({**handover("i-1", "resolved"), "timestamp": (NOW + timedelta(minutes=1)).isoformat()}))
    assert ran == ["opened", "opened", "resolved"] and v.state.alerts_unfinished() == {}
    assert asyncio.run(v.handovers.unfinished()) == 0 and len(ran) == 3


def test_an_alert_told_before_the_stop_is_not_told_again(tmp_path, monkeypatch):
    # review, 2026-12-31: stopped while the tablet's faults were saved, after Telegram had it, it came a second time
    ran = []
    v, sent = desk_agent(tmp_path, monkeypatch, [{"decision": "new", "cut_after": True}], ran)
    cut_short(v, {**handover("i-told"), "timestamp": NOW.isoformat()})
    assert len(sent) == 1 and asyncio.run(v.handovers.unfinished()) == 0 and len(sent) == 1


def test_an_alert_closed_since_the_stop_is_not_told_as_back(tmp_path, monkeypatch):
    ran = []
    v, sent = desk_agent(tmp_path, monkeypatch, [({"decision": "reopened", "incident_id": 7, "send": ["Back"]}, "cut")], ran)
    cut_short(v, {**handover("i-back"), "timestamp": NOW.isoformat()})
    monkeypatch.setattr(v.outcome.buttons, "open", lambda iid: False)          # closed with Done meanwhile
    asyncio.run(v.handovers.unfinished())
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
            asyncio.run(v.handovers.unfinished())
        except asyncio.CancelledError:
            pass
    assert len(sent) == 2 and v.state.alerts_unfinished() == {}


# ---------------------------------------------------------------- what ends around a stop (architecture review, 2027-01-02)
def door(phase: str, minutes_ago: float) -> dict:
    """A door left unlocked: its automation runs as long as the door stays so, and hands over its start and its end."""
    return {"blueprint": "critical_condition", "rule_id": RULE, "incident_id": "door-1", "phase": phase, "reason": "state",
            "severity": "critical", "priority": "P2", "label": "Example door unlocked", "entities": ["lock.example"],
            "summary": "Example door " + ("unlocked." if phase == "opened" else "locked again."),
            "timestamp": (NOW - timedelta(minutes=minutes_ago)).isoformat()}


def door_run(began: float, *events: dict, ended: float | None = None) -> dict:
    return {"run_id": "r-door", "start": (NOW - timedelta(minutes=began)).isoformat(),
            "finish": None if ended is None else (NOW - timedelta(minutes=ended)).isoformat(),
            "actions": [{"variables": {"context": {"id": "ctx-door"}}},
                        *({"result": {"event": "vesta_critical_event", "event_data": e}} for e in events)]}


def desk(tmp_path, runs):
    last = (NOW - timedelta(minutes=60)).isoformat()
    ha = FakeHA(states={RULE: {"state": "on", "attributes": {"last_triggered": last}},
                        "lock.example": {"state": "locked", "attributes": {}}}, traces={RULE: runs})
    return make_agent(tmp_path, {}, roster=Roster.of(owner=[(111, "Owner")], fm=[(222, "Wayan")]), skills=["alert-desk"],
                      reader=ha)


def open_alerts(v) -> list:
    from vesta_shared.store import Store
    return [i["id"] for i in Store(v.s.store_path).incidents()]


def all_alerts(v) -> list:
    from vesta_shared.store import Store
    return [i["id"] for i in Store(v.s.store_path).incidents(open_only=False)]


def test_an_all_clear_during_the_stop_closes_its_alert_however_long_ago_its_run_began(tmp_path):
    opened, over = door("opened", 59), door("resolved", 1)
    v = desk(tmp_path, [door_run(60, opened, over, ended=1)])
    asyncio.run(v.handovers.heard(opened))
    assert open_alerts(v) == [1]
    assert catch_up(v, NOW - timedelta(minutes=3)) == 1          # the start was taken in live: only the end was missed
    assert open_alerts(v) == [] and all_alerts(v) == [1]


def test_an_alert_over_before_it_was_taken_in_is_not_left_open(tmp_path, monkeypatch):
    # its all-clear came live while the villa's history was not ready yet, and found nothing to close
    opened, over = door("opened", 2), door("resolved", 0)
    v = desk(tmp_path, [door_run(2, opened)])
    v.reader._states[RULE]["attributes"]["last_triggered"] = opened["timestamp"]
    monkeypatch.setattr("vesta_agent.missed_at_start.READ_AGAIN_S", (0.05,))
    real, tries = v.reader.all_entity_ids, []

    def not_ready(*a, **kw):
        tries.append(1)
        if len(tries) == 1:
            raise ConnectionError("not ready")
        return real(*a, **kw)
    monkeypatch.setattr(v.reader, "all_entity_ids", not_ready)

    async def go():
        connected = asyncio.Event()
        connected.set()
        back = asyncio.create_task(v.handovers.back(connected, (NOW - timedelta(minutes=5)).isoformat()))
        while not tries:
            await asyncio.sleep(0.01)
        await v.handovers.heard(over)
        return await back
    assert asyncio.run(go()) == 1
    assert all_alerts(v) == [1] and open_alerts(v) == []


def handled(v, monkeypatch, slow: float = 0) -> list:
    """The phases the alert desk handles, in order; an opening takes `slow` seconds."""
    ran, real = [], v.handovers.handle

    async def handle(event, *a):
        ran.append(event["phase"])
        if event["phase"] == "opened":
            await asyncio.sleep(slow)
        return await real(event, *a)
    monkeypatch.setattr(v.handovers, "handle", handle)
    return ran


@pytest.mark.parametrize("end_first", [True, False])
def test_an_all_clear_heard_live_during_the_catch_up_is_handled_after_its_alert_and_once(tmp_path, monkeypatch, end_first):
    # before its alert is read from the villa, or while that alert is being handled; its own message becomes the card
    opened, over = {**door("opened", 2), CONTEXT_KEY: "ctx-door"}, {**door("resolved", 0), CONTEXT_KEY: "ctx-door"}
    run = door_run(2, opened)
    run["actions"].insert(1, {"variables": {"kept": {"chats": [{"chat_id": 222, "message_id": 10}]}},
                              "result": {"params": {"domain": "telegram_bot", "service": "send_message"}}})
    v = desk(tmp_path, [run])
    v.reader._states[RULE]["attributes"]["last_triggered"] = opened["timestamp"]
    ran = handled(v, monkeypatch, slow=0.2)
    real, held = v.reader.all_entity_ids, [end_first]

    def read(*a, **kw):
        import time
        while held[0]:
            time.sleep(0.01)
        return real(*a, **kw)
    monkeypatch.setattr(v.reader, "all_entity_ids", read)

    async def go():
        connected = asyncio.Event()
        connected.set()
        back = asyncio.create_task(v.handovers.back(connected, (NOW - timedelta(minutes=5)).isoformat()))
        await asyncio.sleep(0.02)
        while not end_first and not ran:
            await asyncio.sleep(0.01)
        v.state.note_ha_sent("ctx-door", 222, 30)                       # the villa's own "locked again"
        live = asyncio.create_task(v.handovers.heard(over))
        if end_first:
            await live
            held[0] = False
        await asyncio.gather(back, live)
    asyncio.run(go())
    assert ran == (["resolved", "opened", "resolved"] if end_first else ["opened", "resolved"])
    assert all_alerts(v) == [1] and open_alerts(v) == []
    assert v.thread.shown(1)[222]["mid"] == 30 and (222, 10) in {tuple(d) for d in v.tg.deleted}


def test_an_earlier_end_never_closes_an_alert_that_began_after_it(tmp_path, monkeypatch):
    opened, over = door("opened", 1), door("resolved", 2)
    v = desk(tmp_path, [door_run(3, opened)])
    v.reader._states[RULE]["attributes"]["last_triggered"] = opened["timestamp"]
    v.handovers._cleared["door-1"] = over
    assert catch_up(v, NOW - timedelta(minutes=5)) == 1 and open_alerts(v) == [1]


def test_an_alert_of_a_run_still_going_is_taken_in_though_it_began_before_the_stop(tmp_path):
    # a door's automation waits its delay first: begun an hour ago, its alert handed over during the stop
    v = desk(tmp_path, [door_run(60, door("opened", 1))])
    v.reader._states[RULE]["attributes"]["current"] = 1
    assert catch_up(v, NOW - timedelta(minutes=3)) == 1 and open_alerts(v) == [1]


def test_an_all_clear_never_overtakes_its_alert_just_after_a_reconnection(tmp_path, monkeypatch):
    # the alert waits for the villa's own message of its run to be read; its end comes meanwhile
    import time
    opened, over = ({**door(p, 0), CONTEXT_KEY: "ctx-door"} for p in ("opened", "resolved"))
    over["timestamp"] = (NOW + timedelta(seconds=1)).isoformat()
    v = desk(tmp_path, [])
    v.handovers._listening_since = time.monotonic()
    asked = []

    def slow(reader, event, now):
        asked.append(event["phase"])
        time.sleep(0.3 if event["phase"] == "opened" else 0)
        return []
    monkeypatch.setattr("vesta_agent.missed_at_start.run_sent", slow)

    async def go():
        first = asyncio.create_task(v.handovers.heard(opened))
        while not asked:
            await asyncio.sleep(0.01)
        await asyncio.gather(first, v.handovers.heard(over))
    asyncio.run(go())
    assert all_alerts(v) == [1] and open_alerts(v) == []


@pytest.mark.parametrize("fails", [False, True])
def test_a_villa_slow_to_tell_its_messages_or_not_answering_holds_the_alerts_up_once_only(tmp_path, monkeypatch, fails):
    import time
    v = desk(tmp_path, [])
    v.handovers._listening_since = time.monotonic()
    monkeypatch.setattr("vesta_agent.handover.SENT_READ_S", 0.05)
    asked = []

    def slow(reader, event, now):
        asked.append(event["incident_id"])
        if fails:
            raise ConnectionError("not answering")
        time.sleep(0.3)
        return []
    monkeypatch.setattr("vesta_agent.missed_at_start.run_sent", slow)

    async def go():
        for n in (1, 2, 3):
            await v.handovers.heard({**door("opened", 0), "incident_id": f"door-{n}", "entities": [f"lock.example_{n}"],
                                     CONTEXT_KEY: f"ctx-{n}"})
    asyncio.run(go())
    assert asked == ["door-1"] and len(open_alerts(v)) == 3
