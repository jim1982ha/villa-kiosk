"""The villa restarted while the agent was reconnecting: its own message and the alert it hands over are ONE message in
each chat (owner, 2027-01-02, #373: two messages for one reason, and "Not a problem" struck only the second).
Synthetic villa; ids invented."""
from __future__ import annotations

import asyncio
import time
from datetime import datetime, timedelta, timezone

import pytest

from ha_fake import FakeHA, tool
from helpers import make_agent
from telegram_fake import BOT
from vesta_agent.ha_events import CONTEXT_KEY
from vesta_agent.roster import Roster

OWNER, FM, GROUP = 111, 222, -100123
RULE = "automation.example_restart"


def sends(*messages) -> list[dict]:
    """The steps a run leaves for each message it sent: emptied, then the answer Telegram gave it."""
    return [s for chat, mid in messages for s in (
        {"variables": {"kept": None}},
        {"variables": {"kept": {"chats": [{"chat_id": chat, "message_id": mid, "entity_id": "notify.example"}]}},
         "result": {"params": {"domain": "telegram_bot", "service": "send_message"}}})]


def handed(now, **more) -> dict:
    event = {"blueprint": "critical_system", "rule_id": RULE, "incident_id": f"{RULE}-1", "phase": "opened",
             "reason": "guarded_automations_down", "severity": "critical", "label": "The villa's system restarted",
             "entities": [RULE], "disabled": ["example"], "missing": [], "priority": "P1",
             "timestamp": (now - timedelta(minutes=1)).isoformat(),
             "summary": "♻️ The villa's system restarted.\n⚠️ Left off: example.", **more}
    return {"result": {"event": "vesta_critical_event", "event_data": event}}


def offline(now, device: str) -> dict:
    """A device found offline at the restart: one run hands over one alert for each."""
    return handed(now, blueprint="critical_watchdog", incident_id=f"{RULE}-{device}", reason="unavailable",
                  label=f"Device {device} offline", entities=[f"switch.{device}"], summary=f"Device {device} offline.")


def agent(tmp_path, now, steps: list[dict]):
    start = (now - timedelta(minutes=1)).isoformat()
    ha = FakeHA(states={RULE: {"state": "on", "attributes": {"last_triggered": start}}}, tools=[tool("ha_get_state")],
                traces={RULE: [{"run_id": "r1", "start": start, "actions": [
                    {"variables": {"context": {"id": "ctx-1"}}}, *steps]}]})
    v = make_agent(tmp_path, {}, roster=Roster.of(owner=[(OWNER, "Owner"), (GROUP, "Owner chat")], fm=[(FM, "Wayan")]),
                   skills=["alert-desk"], reader=ha)
    v.bot_username = BOT["username"]
    return v


def caught_up(tmp_path, before: list[dict], after: list[dict] = (), middle=lambda now: [handed(now)]):
    now = datetime.now(timezone.utc)
    steps = middle(now)
    v = agent(tmp_path, now, [*before, *steps, *after])

    async def go():
        connected = asyncio.Event()
        connected.set()
        return await v.handovers.back(connected, (now - timedelta(minutes=5)).isoformat())
    assert asyncio.run(go()) == len([s for s in steps if "event" in s.get("result", {})])
    return v


@pytest.mark.parametrize("when", ["before", "after"])
def test_the_villas_own_message_becomes_the_alert_and_the_press_strikes_it(tmp_path, when):
    mine = sends((GROUP, 2153), (FM, 4323))
    v = caught_up(tmp_path, mine if when == "before" else [], mine if when == "after" else [])
    assert {c: r["mid"] for c, r in v.thread.shown(1).items() if c in (GROUP, FM)} == {GROUP: 2153, FM: 4323}
    assert [s for s in v.tg.sent if s[0] in (GROUP, FM)] == [], "no second message for the same reason"
    asyncio.run(v.on_ha_event("telegram_callback", {
        "id": "cb", "data": "i:1:not_a_problem", "chat_id": FM, "user_id": FM, "bot": BOT,
        "message": {"message_id": 4323, "chat": {"id": FM}}}))
    last = {(c, m): text for c, m, text in v.tg.edits}
    for villa_message in ((GROUP, 2153), (FM, 4323)):
        assert "(closed)" in last[villa_message] and "Not a problem" in last[villa_message], last


def test_a_run_that_sent_nothing_still_gets_the_agents_own_message(tmp_path):
    v = caught_up(tmp_path, [])
    assert GROUP in [s[0] for s in v.tg.sent] and FM in [s[0] for s in v.tg.sent]


def mine(v, iid) -> dict:
    return {c: r["mid"] for c, r in v.thread.shown(iid).items() if c in (GROUP, FM)}


def test_two_alerts_of_one_run_keep_each_its_own_message(tmp_path):
    # the loop around the sends shows the LAST answer on its own step, which comes first
    loop = [{"variables": {"kept": {"chats": [{"chat_id": FM, "message_id": 21}]}}}]
    v = caught_up(tmp_path, loop, middle=lambda now: [
        *sends((GROUP, 10), (FM, 11)), offline(now, "one"), *sends((GROUP, 20), (FM, 21)), offline(now, "two")])
    assert (mine(v, 1), mine(v, 2)) == ({GROUP: 10, FM: 11}, {GROUP: 20, FM: 21})
    assert [s for s in v.tg.sent if s[0] in (GROUP, FM)] == [] and not {(GROUP, 10), (FM, 11)} & {tuple(d) for d in v.tg.deleted}
    last = {(c, m): text for c, m, text in v.tg.edits}
    assert "Device one" in last[(GROUP, 10)] and "Device two" in last[(GROUP, 20)]


def live(v, device: str | None, messages):
    now = datetime.now(timezone.utc)
    for chat, mid in messages:
        asyncio.run(v.on_ha_event("telegram_sent", {"chat_id": chat, "message_id": mid, "bot": BOT, CONTEXT_KEY: "ctx-1"}))
    event = (offline(now, device) if device else handed(now))["result"]["event_data"]
    asyncio.run(v.on_ha_event("vesta_critical_event", {**event, CONTEXT_KEY: "ctx-1"}))


def test_two_alerts_of_one_run_heard_live_keep_each_its_own_message(tmp_path):
    v = agent(tmp_path, datetime.now(timezone.utc), [])
    live(v, "one", [(GROUP, 10), (FM, 11)])
    live(v, "two", [(GROUP, 20), (FM, 21)])
    assert (mine(v, 1), mine(v, 2)) == ({GROUP: 10, FM: 11}, {GROUP: 20, FM: 21})


@pytest.mark.parametrize("ago, found", [(59, True), (61, False)])
def test_a_message_sent_just_before_the_connection_came_back_is_found(tmp_path, monkeypatch, ago, found):
    now = datetime.now(timezone.utc)
    v = agent(tmp_path, now, [*sends((GROUP, 10), (FM, 11)), handed(now)])
    v.handovers._listening_since = time.monotonic() - ago
    live(v, None, [])                                          # the alert heard, its message not
    assert (mine(v, 1) == {GROUP: 10, FM: 11}) is found
