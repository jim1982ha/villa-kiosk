"""The villa restarted while the agent was reconnecting: its own message and the alert it hands over are ONE message in
each chat (owner, 2027-01-02, #373: two messages for one reason, and "Not a problem" struck only the second).
Synthetic villa; ids invented."""
from __future__ import annotations

import asyncio
from datetime import datetime, timedelta, timezone

import pytest

from ha_fake import FakeHA, tool
from helpers import make_agent
from telegram_fake import BOT
from vesta_agent.roster import Roster

OWNER, FM, GROUP = 111, 222, -100123
RULE = "automation.example_restart"


def sends(*messages) -> list[dict]:
    """The steps a run leaves for each message it sent: emptied, then the answer Telegram gave it."""
    return [s for chat, mid in messages for s in (
        {"variables": {"kept": None}},
        {"variables": {"kept": {"chats": [{"chat_id": chat, "message_id": mid, "entity_id": "notify.example"}]}},
         "result": {"params": {"domain": "telegram_bot", "service": "send_message"}}})]


def caught_up(tmp_path, before: list[dict], after: list[dict] = ()):
    now = datetime.now(timezone.utc)
    start = (now - timedelta(minutes=1)).isoformat()
    event = {"blueprint": "critical_system", "rule_id": RULE, "incident_id": f"{RULE}-1", "phase": "opened",
             "reason": "guarded_automations_down", "severity": "critical", "label": "The villa's system restarted",
             "entities": [RULE], "disabled": ["example"], "missing": [], "timestamp": start, "priority": "P1",
             "summary": "♻️ The villa's system restarted.\n⚠️ Left off: example."}
    handed = {"result": {"event": "vesta_critical_event", "event_data": event}}
    ha = FakeHA(states={RULE: {"state": "on", "attributes": {"last_triggered": start}}}, tools=[tool("ha_get_state")],
                traces={RULE: [{"run_id": "r1", "start": start, "actions": [
                    {"variables": {"context": {"id": "ctx-1"}}}, *before, handed, *after]}]})
    v = make_agent(tmp_path, {}, roster=Roster.of(owner=[(OWNER, "Owner"), (GROUP, "Owner chat")], fm=[(FM, "Wayan")]),
                   skills=["alert-desk"], reader=ha)
    v.bot_username = BOT["username"]

    async def go():
        connected = asyncio.Event()
        connected.set()
        return await v.catch_up(connected, (now - timedelta(minutes=5)).isoformat())
    assert asyncio.run(go()) == 1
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
