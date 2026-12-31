"""A step repeated in a row is ONE Status line with its count (owner, 2026-11-06, #125-P1: four cameras saw one person
within a minute, the villa's rule sent four "opened" events, and Telegram and the tablet's card listed "Still-there
alert sent 06/11/2026 18:35 (to: Owner & FM)" three times, its bottom line "Still there: 6 times since …" after five
alerts). Through the real path: the villa's messages and events as the engine receives them, the alert desk's
`desk.py` as the engine runs it, every chat's copy, the tablet's card and the fault's story in the Kiosk fake — and an
alert an older engine recorded a line per repeat, read as one line once the engine starts. Synthetic villa; ids
invented."""
from __future__ import annotations

import asyncio
import re

import pytest

from vesta_agent import background
from helpers import bottom, make_agent, status, story
from ha_fake import FakeHA, tool
from kiosk_fake import FakeKiosk
from telegram_fake import BOT
from vesta_agent import notice
from vesta_agent.roster import Roster
from test_kiosk_messages import GROUP, FM_CHAT, OWNER, alert, tick
from test_one_message_per_incident import shown

pytestmark = pytest.mark.usefixtures("one_reminder")      # its cards are read with a reminder on them

STILL = "Still-there alert sent"
CAMERAS = ("gate", "path", "door", "garden")


@pytest.fixture
def kiosk():
    return FakeKiosk()


@pytest.fixture
def agent(tmp_path, kiosk):
    # the villa's group holds both roles: the villa's rule posts there, every step to the facility manager listed there too
    v = make_agent(tmp_path, {}, roster=Roster.of(owner=[(OWNER, "Owner"), (GROUP, "Villa group")],
                                                  fm=[(FM_CHAT, "Wayan"), (GROUP, "Villa group")]),
                   skills=["alert-desk"], reader=FakeHA(tools=[tool("ha_get_state")]), kiosk=kiosk)
    v.bot_username = BOT["username"]
    return v


def scenario(v, *steps):
    async def go():
        for step in steps:
            await step(v)
        await background.idle("kiosk push")
    asyncio.run(go())


async def four_cameras(v):
    """The villa's rule alerting, then alerting again three times within its cooldown (one camera each), the Kiosk's
    fault brought up to date after each (the repair, as the engine's 5-minute pass may run between them)."""
    for n in range(4):
        await alert(v, context=f"RUN-{n + 1}", mid=500 + n, summary=f"Seen by the {CAMERAS[n]} camera")
        await v.tickets.repair()


def latest(v, chat):
    """The text the chat's copy of the alert shows now (one message per incident per chat)."""
    (text,) = shown(v, chat)
    return text


def lines(v, chat):
    """A copy's story as it keeps it, its history and where it stands; its Telegram message shows where it stands alone,
    its ONE bottom line, no "Status:" (owner, 2026-12-07)."""
    text, st = v.state.incident_message(1, chat)["text"], [ln for ln in story(v, chat) if ln.strip()]
    assert "Status:" not in text and bottom(text) in st, (text, st)
    return st


def fault_lines(kiosk):
    """The fault's story in the Cockpit: its Telegram lines (kind "noted")."""
    (t,) = [t for t in kiosk.doc["data"]["tickets"] if t.get("alertNumber") == 1]
    return [u["note"] for u in t["updates"] if u.get("kind") == "noted"]


def test_the_villas_rule_alerting_again_in_a_row_is_one_line_with_its_count(agent, kiosk):
    scenario(agent, four_cameras)
    (_new, still) = agent.state.incident_history(1)
    assert still["stage"] == "still" and still["times"] == 3, still
    # while it is the latest step, its bottom line says it, counted once: four alerts, four times — in every chat
    for chat in (GROUP, FM_CHAT):
        copy = latest(agent, chat)
        assert not [ln for ln in lines(agent, chat) if ln.startswith("- ") and STILL in ln], copy
        assert STILL in status(copy) and "Still there: 4 times since " in status(copy), status(copy)
    card = kiosk.messages["incident:1"]["status"]
    assert len([ln for ln in card if STILL in ln]) == 1, card
    # the fault's story, brought up to date after each: its line replaced, counted, never one more per repeat
    assert [n for n in fault_lines(kiosk) if STILL in n] == ["Still-there alert sent, 3 times (to: FM)"]
    # then the reminder: the still-there one line above it, its latest moment and its count, on the tablet too
    scenario(agent, lambda v: tick(v, 20), lambda v: v.tickets.repair())
    card = kiosk.messages["incident:1"]["status"]
    (said,) = [ln for ln in card if STILL in ln]
    assert re.fullmatch(r"- Still-there alert sent (?:\d\d/\d\d(?:/\d{4})? )?\d\d:\d\d, 3 times \(to: FM\)", said), card
    assert "Reminder sent" in card[-1], card
    # …and on Telegram, the reminder's copy: the same line
    assert [ln for ln in lines(agent, FM_CHAT) if STILL in ln] == [said]
    # the fault's story in the Cockpit: one line, counted
    noted = fault_lines(kiosk)
    assert [n for n in noted if STILL in n] == ["Still-there alert sent, 3 times (to: FM)"], noted


def test_a_device_blinking_changes_nothing_on_its_card(agent, kiosk):
    # owner, 2026-12-31 (#398): a relay going off, answering, off again was "Still there: 20 times", a new card each time
    scenario(agent, lambda v: alert(v, context="RUN-1", mid=500, summary="Relay off\nSince 12:05"))
    before = {chat: latest(agent, chat) for chat in (GROUP, FM_CHAT)}
    sent, edits = len(agent.tg.sent), len(agent.tg.edits)
    for n in range(3):
        scenario(agent, lambda v, n=n: alert(v, context=f"RUN-{n + 2}", mid=501 + n, summary=f"Relay off\nSince 12:{10 + n}"))
    assert {chat: latest(agent, chat) for chat in (GROUP, FM_CHAT)} == before
    assert agent.thread.shown(1)[GROUP]["mid"] == 500                         # its card stays where it is...
    assert {(GROUP, m) for m in (501, 502, 503)} <= {tuple(d) for d in agent.tg.deleted}      # ...the villa's copies go
    assert len(agent.tg.sent) == sent
    assert {before[GROUP]} >= {e[2] for e in agent.tg.edits[edits:]}          # looked for (is it still there?), never changed
    assert [h["stage"] for h in agent.state.incident_history(1)] == ["new"]
    # another thing said is new: told on the card, counted from here
    scenario(agent, lambda v: alert(v, context="RUN-9", mid=509, summary="Relay off, pump running\nSince 12:20"))
    assert STILL in status(latest(agent, GROUP)) and "pump running" in latest(agent, GROUP)


def test_a_blink_never_takes_the_only_message_of_a_chat_whose_card_was_deleted(agent, kiosk):
    # review, 2026-12-31: the card deleted in Telegram by a person, then a blink: the villa's message went too
    scenario(agent, lambda v: alert(v, context="RUN-1", mid=500, summary="Relay off\nSince 12:05"))
    agent.tg.gone.add((GROUP, 500))
    scenario(agent, lambda v: alert(v, context="RUN-2", mid=501, summary="Relay off\nSince 12:10"))
    assert (GROUP, 501) not in {tuple(d) for d in agent.tg.deleted}
    assert agent.thread.shown(1)[GROUP]["mid"] == 501


@pytest.mark.parametrize("reminded", [True, False], ids=["a-reminder-after", "the-repeat-last"])
def test_an_alert_an_older_engine_recorded_once_per_repeat_reads_one_line_after_the_start(agent, kiosk, monkeypatch,
                                                                                         reminded):
    # what an engine before 0.6.447 wrote: a step per repeat, each copy listing them
    with monkeypatch.context() as m:
        m.setattr(notice, "_same_step", lambda last, line: False)
        scenario(agent, four_cameras, *([lambda v: tick(v, 20)] if reminded else []), lambda v: v.tickets.repair())
    assert [h["stage"] for h in agent.state.incident_history(1)] == ["new", "still", "still", "still"] + (
        ["reminder"] if reminded else [])
    assert len([u for u in fault_lines(kiosk) if STILL in u]) == 3
    copies = {chat: latest(agent, chat) for chat in (GROUP, FM_CHAT)}
    assert max(len([ln for ln in lines(agent, c) if ln.startswith("- ") and STILL in ln]) for c in copies) >= 2, copies
    # the engine starts (its real start): the history folded, every copy and the tablet's card drawn again, their
    # bottom lines kept
    from vesta_agent.app import Vesta
    agent.state.db.close()
    again = Vesta(agent.s, telegram=agent.tg, reader=agent.reader, kiosk=agent.kiosk)

    async def start(v):
        await v.start()
        await background.idle("kiosk push")
    asyncio.run(start(again))
    agent = again
    assert [(h["stage"], h.get("times")) for h in agent.state.incident_history(1)] == \
        [("new", None), ("still", 3)] + ([("reminder", None)] if reminded else [])
    for chat, before in copies.items():
        now = latest(agent, chat)
        assert status(now) == status(before), "its bottom line stays"
        # each step said once: the repeat one line, counted — or its bottom line alone while it is the latest
        said = [ln for ln in lines(agent, chat) if STILL in ln]
        assert len(said) == 1 and (said[0].endswith(", 3 times (to: FM)") if reminded else said[0] == lines(agent, chat)[-1]), now
        assert sum("Reminder sent" in ln for ln in lines(agent, chat)) == (1 if reminded else 0), now
    card = kiosk.messages["incident:1"]["status"]
    assert len([ln for ln in card if STILL in ln]) == 1, card
    # the fault's story: its three lines one, counted
    scenario(agent, lambda v: v.tickets.repair())
    noted = fault_lines(kiosk)
    assert [n for n in noted if STILL in n] == ["Still-there alert sent, 3 times (to: FM)"], noted


def test_a_copy_recorded_with_its_own_list_of_steps_reads_the_same_after_the_start(agent, kiosk, monkeypatch):
    # architecture review 2026-12-14, item 2: a copy recorded before kept its chat's own list of steps (`history`) and
    # everyone's (`story`) in its heading, an older engine's repeats a line each. It still loads: its Telegram message
    # stays exactly as it was, and the VESTA UI card tells the repeats as ONE line, from the incident's story
    from vesta_agent import layout
    with monkeypatch.context() as m:
        m.setattr(notice, "_same_step", lambda last, line: False)
        scenario(agent, four_cameras, lambda v: tick(v, 20))
    rec = agent.state.incident_message(1, FM_CHAT)
    lines = agent.notices.story_lines(1)
    head = {k: v for k, v in rec["parts"]["head"].items() if k != "day"} | {"history": lines[:2], "story": lines}
    agent.state.set_incident_message(1, FM_CHAT, {**rec, "parts": {**rec["parts"], "head": head}})
    assert layout.render(agent.state.incident_message(1, FM_CHAT)["parts"]) == rec["text"]
    from vesta_agent.app import Vesta
    agent.state.db.close()
    again = Vesta(agent.s, telegram=agent.tg, reader=agent.reader, kiosk=agent.kiosk)

    async def start(v):
        await v.start()
        await background.idle("kiosk push")
    asyncio.run(start(again))
    assert again.state.incident_message(1, FM_CHAT)["text"] == rec["text"]
    card = kiosk.messages["incident:1"]["status"]
    assert len([ln for ln in card if STILL in ln]) == 1 and "Reminder sent" in card[-1], card
