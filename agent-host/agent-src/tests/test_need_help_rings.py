"""A person's Need help forwarded to the escalation role rings; a plain escalation rings in every chat too
(owner, 2026-12-31). The thread decides it, handed the step (architecture review 2026-12-13, item 3):
what each chat of the fake Telegram and the tablet's card show. Synthetic chats; ids invented."""
import asyncio

from helpers import settings
from telegram_fake import FakeTelegram
from vesta_agent import layout
from vesta_agent.delivery import Delivery
from vesta_agent.incident_thread import IncidentThread, Step
from vesta_agent.policy import Policy
from vesta_agent.roster import Roster
from vesta_agent.state import State
from vesta_shared.message_format import rings

HELD, BARE = -100500, 222          # a chat that holds the alert's copy, one that holds none


def test_an_escalation_rings_with_or_without_a_persons_need_help():
    assert rings("escalated", "help") and rings("escalated") and rings("new")
    assert not rings("still")


def _thread(tmp_path):
    tg, st = FakeTelegram(), State(settings(str(tmp_path)).state_path)
    d = Delivery(tg, st, lambda: Policy({}, Roster()))
    cards: list[dict] = []
    th = IncidentThread(st, "UTC", edit=d.edit, delete=d.delete, media=d.edit_media, send=d.send, mirror=cards.append)
    return th, tg, cards


def _step(th, chat, stage, mark=None, **how):
    p = layout.parts(head=f"#7-P2 ({stage})\nTo: FM", body="Door unlocked", status=f"{stage} step", mark=mark)
    p["said"] = {"stage": stage}
    return asyncio.run(th.deliver(7, chat, layout.render(p), p, step=Step(7, stage, mark), **how))


def test_each_step_rings_or_not_in_each_chat_and_on_the_tablet(tmp_path):
    th, tg, cards = _thread(tmp_path)
    _step(th, HELD, "new")
    assert len(tg.sent) == 1 and not tg.silent, "the first alert rings"
    assert "quiet" not in cards[-1], "and pops up on the tablet"

    n = len(tg.sent)
    _step(th, HELD, "still")
    assert len(tg.sent) == n and tg.edits, "a still-there step edits the copy the chat holds, no new message"
    assert cards[-1].get("quiet")
    _step(th, BARE, "still")
    assert (BARE, tg.next_id) in tg.silent, "where the chat holds none it is sent without a sound"

    n = len(tg.sent)
    _step(th, HELD, "escalated")
    assert len(tg.sent) == n + 1 and (HELD, tg.next_id) not in tg.silent, "an escalation rings where the alert is held too"
    assert "quiet" not in cards[-1], "and on the tablet"
    _step(th, 333, "escalated")
    assert tg.sent[-1][0] == 333 and (333, tg.next_id) not in tg.silent, "and in a chat without a copy"

    _step(th, HELD, "escalated", "help")
    assert tg.sent[-1][0] == HELD and (HELD, tg.next_id) not in tg.silent, "a person's Need help rings, sent again"
    assert "quiet" not in cards[-1]

    held = th.card(7, HELD)
    _step(th, HELD, "update", reply_to=held)
    assert tg.sent[-1][0] == HELD and (HELD, tg.next_id) in tg.silent, "a reply is never an edit: sent quietly"


def test_a_message_about_no_incident_rings(tmp_path):
    th, tg, _cards = _thread(tmp_path)
    p = layout.parts(head="Approval request\nTo: Owner", body="Turn on the pump?")
    asyncio.run(th.deliver("ap1", HELD, layout.render(p), p))
    assert len(tg.sent) == 1 and not tg.silent


def test_the_thread_remembers_where_one_result_put_the_card(tmp_path):
    # owner, 2026-11-08, #154: the card, then the siren's question, then the reminder each rang. A visit's question
    # asked by the result that just put the card in a chat goes on it quietly there (visit.Visits.offered asks this)
    th, _tg, _cards = _thread(tmp_path)
    with th.one_result():
        _step(th, HELD, "new")
        assert th.shown_now(7, HELD) and not th.shown_now(7, BARE)
        with th.one_result():
            assert not th.shown_now(7, HELD), "another result keeps its own"
    assert not th.shown_now(7, HELD), "outside a result nothing was rung"
