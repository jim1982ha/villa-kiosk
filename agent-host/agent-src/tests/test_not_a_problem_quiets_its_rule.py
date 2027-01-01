""""Not a problem" stops its rule's repeats (owner, 2026-11-21): the door left unlocked on purpose was still sent to
Telegram every 30 minutes by its rule. A person's "Not a problem" — on Telegram or in the Cockpit — tells the villa's
rule (the event its repeat wait hears) that this run sends the alert no more until the problem is over (owner,
2026-11-23, #225: it came back after a day, the door still unlocked on purpose); a repeat that still comes (Home
Assistant restarted the run) tells it again, however late. Since 2026-12-12 an alert VESTA chases tells its rule
the same from its first message (owner, "one ringing rule": repeats nobody answered ring as VESTA's reminders; the
villa sends the alert itself, always). Synthetic villa; ids invented."""
from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone

import pytest

from helpers import make_agent
from ha_fake import FakeHA, tool
from telegram_fake import BOT
from vesta_agent.roster import Roster
from vesta_shared.result import QUIET_EVENT, QUIET_FOR_MIN

OWNER, FM, GROUP = 111, 222, -100123
RULE = "automation.critical_condition_example_door"


def run(coro):
    return asyncio.run(coro)


class Villa:
    """The villa's side of the executor's writes: the events it heard."""
    events: list = []

    def fire_event(self, event_type, data):
        Villa.events.append((event_type, dict(data)))
        return {"success": True}

    def call_service(self, domain, service, data):
        return {}

    def states(self, entity_ids=None):
        return {}


@pytest.fixture
def agent(tmp_path):
    v = make_agent(tmp_path, {}, roster=Roster.of(owner=[(OWNER, "Owner"), (GROUP, "Owner chat")], fm=[(FM, "Wayan")]),
                   skills=["alert-desk"], reader=FakeHA(tools=[tool("ha_get_state")]))
    v.bot_username = BOT["username"]
    Villa.events = []
    v.actions.writer_factory = Villa
    return v


def alert(v, run_no: int, at: datetime | None = None):
    """The rule's alert (its first, or a repeat of run `run_no`)."""
    run(v.on_ha_event("vesta_critical_event", {
        "blueprint": "critical_condition", "rule_id": RULE, "incident_id": f"{RULE}-{run_no}", "phase": "opened",
        "severity": "critical", "label": "Door unlocked", "entities": ["lock.example_door"],
        "bad_states": ["unlocked"], "mode": "state", "summary": "Door is unlocked for 10min",
        "timestamp": (at or datetime.now(timezone.utc)).isoformat(), "priority": "P1"}))


def press(v, option="not_a_problem"):
    """The owner's "Not a problem" (or `option`) on the alert's card in the group."""
    mid = v.thread.shown(1)[GROUP]["mid"]
    run(v.on_ha_event("telegram_callback", {"id": "cb", "data": f"i:1:{option}", "chat_id": GROUP, "user_id": OWNER,
                                            "message": {"message_id": mid, "chat": {"id": GROUP}}, "bot": BOT}))


def quiets() -> list[dict]:
    """What the automation's runs were told."""
    return [d for t, d in Villa.events if t == QUIET_EVENT and "incident_id" in d]


def kept() -> list[dict]:
    """What the villa was told to keep of an alert closed "Not a problem": no run is named."""
    return [d for t, d in Villa.events if t == QUIET_EVENT and "incident_id" not in d]


def test_not_a_problem_on_telegram_tells_the_rules_run_to_stop_until_the_problem_is_over(agent):
    alert(agent, 1)
    # chased by VESTA from its first message: its rule's run repeats it no more, VESTA reminds (owner, 2026-12-12)
    timed = {"rule_id": RULE, "incident_id": f"{RULE}-1", "for_minutes": QUIET_FOR_MIN,
             "entities": ["lock.example_door"], "priority": "P1"}     # what the villa keeps of it (vesta_repeat.jinja)
    assert quiets() == [timed], quiets()
    press(agent)
    # the close that holds: told once more, with no end but the problem's own (owner, 2026-12-31: a stopped agent never
    # leaves an alert silent, but "Not a problem" stays silent)
    assert quiets() == [timed, {k: v for k, v in timed.items() if k != "for_minutes"}], quiets()
    # and last, kept at the villa, so its automation started again does not send it (owner, 2027-01-01)
    assert kept() == [{k: v for k, v in timed.items() if k != "incident_id"}] and Villa.events[-1][1] == kept()[0]


def test_a_done_tells_the_rule_nothing_more(agent):
    # a Done is read again by VESTA (alert_watch AWAITING_READ), the run told once while VESTA chased it
    alert(agent, 1)
    press(agent, "done")
    assert [q["incident_id"] for q in quiets()] == [f"{RULE}-1"], quiets()


def test_a_repeat_tells_it_again_however_late(agent):
    alert(agent, 1)
    press(agent)
    # Home Assistant restarted: the same problem under another run, which never heard the first
    alert(agent, 2)
    # (the first run told for a while, then by its "Not a problem" until the problem is over)
    assert [q["incident_id"] for q in quiets()] == [f"{RULE}-1", f"{RULE}-1", f"{RULE}-2"]
    assert "for_minutes" not in quiets()[-1]
    # a repeat that still gets through hours later, and the next a day after it (the event unheard): told again
    now = datetime.now(timezone.utc)
    assert repeat_at(agent, 2, now + timedelta(hours=20)) == "lasting"
    assert repeat_at(agent, 2, now + timedelta(hours=40)) == "lasting"
    assert [q["incident_id"] for q in quiets()] == [f"{RULE}-1"] * 2 + [f"{RULE}-2"] * 3, quiets()


def repeat_at(v, run_no: int, at: datetime) -> str:
    """A repeat of run `run_no` read by the desk at `at` (its own clock), carried out as the engine does: its decision."""
    import json
    import os
    path = os.path.join(v.s.out_dir, f"repeat-{run_no}.json")
    with open(path, "w", encoding="utf-8") as f:
        json.dump({"blueprint": "critical_condition", "rule_id": RULE, "incident_id": f"{RULE}-{run_no}",
                   "phase": "opened", "severity": "critical", "label": "Door unlocked",
                   "entities": ["lock.example_door"], "bad_states": ["unlocked"], "mode": "state",
                   "summary": "Door is unlocked", "timestamp": at.isoformat(), "priority": "P1"}, f)
    res = run(v.run_code_job(v.skills.get("alert-desk"), f"desk.py intake --event {path} --now {at.isoformat()}", 60))
    return res.get("decision")


def test_not_a_problem_in_the_cockpit_tells_the_rule_once_to_stay_quiet_until_it_is_over(tmp_path):
    from test_cockpit_languages import villa
    from test_cockpit_close_told import told
    v, k, uid = villa(tmp_path)                       # chased from its first message: its run told then
    Villa.events = []
    v.actions.writer_factory = Villa
    now = datetime.now(timezone.utc)
    k.person_closes(uid, by="Luc", at=now.strftime("%Y-%m-%dT%H:%M:00.000Z"), lasting=True, cockpit=True)
    assert run(v.tickets.repair())["handed"] == 1
    told(v, now + timedelta(minutes=1))
    told(v, now + timedelta(minutes=6))
    (q,) = quiets()
    assert "for_minutes" not in q
