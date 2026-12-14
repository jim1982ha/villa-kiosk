"""What Telegram answered, understood once; a copy that did not go out is sent again (architecture review 2026-12-14,
item 1; owner: "do all the recommended optimization").

The real adapter on scripted answers: each call about a message says one outcome (telegram.Said). Then the thread, through
the one Delivery and the tests' fake Telegram: a first copy refused on a hiccup is sent at the next housekeeping, as it
stands then and ringing as its step would, within the two hours, then given up; a chat that refuses the bot, or a send
that may have arrived, is never sent again; a message deleted in its chat is marked gone at once, whatever was sent to
it. Synthetic chats; ids invented."""
import asyncio
from datetime import timedelta

import pytest

from helpers import settings
from telegram_fake import FakeTelegram
from test_telegram_retry import bot, ok, waits  # noqa: F401 — the scripted Telegram, and its pause as a fixture
from vesta_agent import incident_thread, layout
from vesta_agent import telegram as T
from vesta_agent.delivery import Delivery
from vesta_agent.incident_thread import IncidentThread, Step
from vesta_agent.policy import Policy
from vesta_agent.roster import Roster
from vesta_agent.state import State
from vesta_agent.telegram import TelegramError

HELD, BARE = -100500, 222


def no(code: int, words: str) -> dict:
    return {"ok": False, "error_code": code, "description": words}


# ---------------------------------------------------------------- the real adapter: one outcome per call
@pytest.mark.usefixtures("waits")
def test_an_edit_says_one_outcome():
    tg, _ = bot([ok(1), no(400, "Bad Request: message is not modified"), no(400, "Bad Request: message to edit not found"),
                 no(403, "Forbidden: bot was blocked by the user"), no(502, "Bad Gateway"), no(502, "Bad Gateway")])
    got = [asyncio.run(tg.edit(100, 5, "Hello")) for _ in range(5)]
    assert got == [T.SHOWN, T.UNCHANGED, T.GONE, T.REFUSED, T.FAILED]
    assert [bool(x) for x in got] == [True, True, False, False, False], "true only when it shows what was asked"


@pytest.mark.usefixtures("waits")
def test_a_picture_says_one_outcome():
    tg, _ = bot([ok(1), no(400, "Bad Request: there is no media in the message"),
                 no(400, "Bad Request: message to edit not found"), no(403, "Forbidden: bot was kicked")])
    got = [asyncio.run(tg.edit_media(100, 5, b"jpeg", "Caption")) for _ in range(4)]
    assert got == [T.SHOWN, T.NOT_MEDIA, T.GONE, T.REFUSED]


@pytest.mark.usefixtures("waits")
def test_buttons_say_gone_for_a_message_deleted_in_its_chat():
    tg, _ = bot([ok(1), no(400, "Bad Request: message is not modified"), no(400, "Bad Request: message to edit not found")])
    got = [asyncio.run(tg.buttons(100, 5, None)) for _ in range(3)]
    assert got == [T.SHOWN, T.UNCHANGED, T.GONE]


@pytest.mark.usefixtures("waits")
def test_a_delete_of_a_message_already_gone_is_done():
    tg, _ = bot([ok(1), no(400, "Bad Request: message to delete not found"), no(400, "Bad Request: message can't be deleted")])
    got = [asyncio.run(tg.delete(100, 5)) for _ in range(3)]
    assert got == [T.SHOWN, T.UNCHANGED, T.REJECTED]
    assert [bool(x) for x in got] == [True, True, False]


def _send_fails(answers) -> tuple[T.Said, int]:
    tg, s = bot(answers)
    try:
        asyncio.run(tg.send(100, "Hello"))
    except TelegramError as e:
        return e.said, len(s.posts)
    raise AssertionError("it was sent")


@pytest.mark.usefixtures("waits")
def test_a_send_says_why_it_did_not_arrive():
    assert _send_fails([no(403, "Forbidden: bot can't initiate conversation with a user")]) == (T.REFUSED, 1)
    assert _send_fails([no(502, "Bad Gateway"), no(502, "Bad Gateway")]) == (T.FAILED, 2)
    said, posts = _send_fails([asyncio.TimeoutError()])
    assert (said, posts) == (T.MAYBE, 1), "a request that went out with no answer may have arrived: never sent twice"


# ---------------------------------------------------------------- the thread: a copy that did not go out
def _thread(tmp_path):
    tg, st = FakeTelegram(), State(settings(str(tmp_path)).state_path)
    d = Delivery(tg, st, lambda: Policy({}, Roster()))
    th = IncidentThread(st, "UTC", edit=d.edit, delete=d.delete, media=d.edit_media, send=d.send_said)
    return th, tg


def _step(th, chat, stage, body="Door unlocked", mark=None):
    p = layout.parts(head=f"#7-P2 ({stage})\nTo: FM", body=body, status=f"{stage} step", mark=mark)
    p["said"] = {"stage": stage}
    return asyncio.run(th.deliver(7, chat, layout.render(p), p, step=Step(7, stage, mark),
                                  keyboard={"inline_keyboard": [[{"text": "Done", "callback_data": "done:7"}]]}))


def _housekeeping(th) -> int:
    return asyncio.run(th.catch_up())


def test_a_first_card_refused_on_a_hiccup_is_sent_at_the_next_housekeeping(tmp_path):
    th, tg = _thread(tmp_path)
    tg.refuse = {"send"}
    assert _step(th, BARE, "new") is None
    assert th.chats(7) == [] and not tg.sent, "no chat holds it yet"
    assert _housekeeping(th) == 0, "Telegram still refusing: still owed"
    tg.refuse = set()
    assert _housekeeping(th) == 1
    assert [c for c, _t, _k in tg.sent] == [BARE] and (BARE, tg.next_id) not in tg.silent, "it rings, as its step"
    assert tg.sent[-1][2], "with its buttons"
    assert th.card(7, BARE) == tg.next_id, "it is the chat's card now: the next step edits it"
    assert _housekeeping(th) == 0 and len(tg.sent) == 1, "sent once"


def test_a_quiet_step_owed_goes_without_a_sound(tmp_path):
    th, tg = _thread(tmp_path)
    tg.refuse = {"send"}
    _step(th, BARE, "still")
    tg.refuse = set()
    _housekeeping(th)
    assert (BARE, tg.next_id) in tg.silent


def test_an_owed_card_goes_as_it_stands_then(tmp_path):
    th, tg = _thread(tmp_path)
    tg.refuse = {"send"}
    _step(th, BARE, "new")
    asyncio.run(th.rewrite(7, "Door locked again"))
    tg.refuse = set()
    _housekeeping(th)
    assert "Door locked again" in tg.sent[-1][1] and "Door unlocked" not in tg.sent[-1][1]


def test_an_owed_card_is_given_up_after_its_hours(tmp_path, monkeypatch):
    th, tg = _thread(tmp_path)
    tg.refuse = {"send"}
    _step(th, BARE, "new")
    monkeypatch.setattr(incident_thread, "owed_for", lambda: timedelta(0))
    tg.refuse = set()
    assert _housekeeping(th) == 0 and not tg.sent
    monkeypatch.setattr(incident_thread, "owed_for", lambda: timedelta(hours=2))
    assert _housekeeping(th) == 0 and not tg.sent, "given up for good"


def test_a_chat_that_refuses_the_bot_is_not_sent_again(tmp_path):
    th, tg = _thread(tmp_path)
    tg.refuse = {f"blocked {BARE}"}
    _step(th, BARE, "new")
    tg.refuse = set()
    assert _housekeeping(th) == 0 and not tg.sent


def test_a_send_that_may_have_arrived_is_not_sent_again(tmp_path):
    th, tg = _thread(tmp_path)
    tg.refuse = {"maybe"}
    _step(th, BARE, "new")
    tg.refuse = set()
    assert _housekeeping(th) == 0 and not tg.sent


def test_an_alert_closed_meanwhile_is_not_brought_to_a_chat_that_never_saw_it(tmp_path):
    th, tg = _thread(tmp_path)
    _step(th, HELD, "new")
    tg.refuse = {"send"}
    _step(th, BARE, "new")
    tg.refuse = set()
    asyncio.run(th.close(7, "Done by Luc."))
    assert tg.edits and tg.edits[-1][0] == HELD, "the chat that holds it shows the close"
    assert _housekeeping(th) == 0
    assert [c for c, _t, _k in tg.sent] == [HELD], "nothing sent to the chat that never had it"


def test_a_ringing_step_missed_where_a_card_is_held_rings_at_housekeeping(tmp_path):
    th, tg = _thread(tmp_path)
    _step(th, HELD, "new")
    first = th.card(7, HELD)
    tg.refuse = {"send"}
    _step(th, HELD, "escalated", mark="help")            # a person's Need help rings, sent again
    tg.refuse = set()
    assert _housekeeping(th) == 1
    assert tg.sent[-1][0] == HELD and (HELD, tg.next_id) not in tg.silent
    assert th.card(7, HELD) == tg.next_id and (HELD, first) in tg.deleted, "it replaces the older card"


def test_a_change_refused_by_a_chat_that_blocked_the_bot_is_not_tried_again(tmp_path):
    th, tg = _thread(tmp_path)
    _step(th, BARE, "new")
    tg.refuse = {f"blocked {BARE}"}
    asyncio.run(th.close(7, "Done by Luc."))
    tg.refuse = set()
    n = len(tg.edits)
    assert _housekeeping(th) == 0 and len(tg.edits) == n


def test_a_change_refused_on_a_hiccup_is_still_tried_again(tmp_path):
    th, tg = _thread(tmp_path)
    _step(th, BARE, "new")
    tg.refuse = {"edit"}
    asyncio.run(th.close(7, "Done by Luc."))
    tg.refuse = set()
    assert _housekeeping(th) == 1 and "Done by Luc" in tg.edits[-1][2]


def test_a_picture_for_a_card_deleted_in_its_chat_marks_it_gone_and_is_not_tried_again(tmp_path):
    th, tg = _thread(tmp_path)
    _step(th, BARE, "new")
    tg.gone.add((BARE, th.card(7, BARE)))
    asked = []
    real = tg.edit_media

    async def media(*a, **k):
        asked.append(a[:2])
        return await real(*a, **k)
    tg.edit_media = media
    assert asyncio.run(th.picture(7, (b"jpeg1", "f1"))) == 0
    assert asyncio.run(th.picture(7, (b"jpeg2", "f2"))) == 0
    assert len(asked) == 1, "asked once, never again at the visit's next photo"
    n = len(tg.sent)
    _step(th, BARE, "still")
    assert len(tg.sent) == n + 1, "the next step sends a new card: the gone one is never edited"


def test_a_ring_owed_is_not_lost_to_a_quiet_step_that_comes_first(tmp_path):
    th, tg = _thread(tmp_path)
    _step(th, HELD, "new")
    tg.refuse = {"send"}
    _step(th, HELD, "escalated", mark="help")            # rings: did not go out
    tg.refuse = set()
    n = len(tg.sent)
    _step(th, HELD, "still")                             # quiet, before the housekeeping
    assert len(tg.sent) == n + 1 and (HELD, tg.next_id) not in tg.silent, "sent, with the sound it owed"
    assert _housekeeping(th) == 0 and len(tg.sent) == n + 1, "nothing owed any more"


def test_a_copy_telegram_took_but_nobody_recorded_becomes_the_card_not_a_second_one(tmp_path):
    th, tg = _thread(tmp_path)
    tg.refuse = {"send"}
    _step(th, BARE, "new")
    # a later copy Telegram took, the agent stopped before recording it (its id kept the moment it arrived)
    p = layout.parts(head="#7-P2 (new)\nTo: FM", body="Door unlocked", status="new step")
    th.state.add_incident_sent(7, BARE, 5555, {"parts": p, "buttons": False})
    tg.refuse = set()
    assert _housekeeping(th) == 1
    assert not tg.sent, "no second copy sent"
    assert th.card(7, BARE) == 5555


def test_a_request_telegram_did_not_take_for_now_waits_and_goes_at_housekeeping(tmp_path):
    from helpers import make_agent
    v = make_agent(tmp_path, {"act_enabled": True, "allowed_services": {"cover.open_cover": "any"}},
                   roster=Roster.of(owner=[(111, "JM")]))
    v.tg.refuse.add("send")
    _, msg = v.actions.request("cover", "open_cover", "cover.bedroom3", {}, v.policy().roster.person(111), 111)
    assert asyncio.run(v.approvals.ask(msg)) == 1
    assert v.state.approval(msg.approval_id)["status"] == "pending", "it waits: its copy is on its way"
    v.tg.refuse.clear()
    asyncio.run(v.thread.catch_up())
    assert [(c, bool(k)) for c, _t, k in v.tg.sent] == [(111, True)], "sent with its buttons, which still answer"


@pytest.mark.usefixtures("waits")
def test_a_message_telegram_rejects_as_it_is_is_not_owed():
    assert _send_fails([no(400, "Bad Request: can't parse entities")]) == (T.REJECTED, 1)
    assert _send_fails([no(429, "Too Many Requests: retry after 999")]) == (T.FAILED, 1), "a slow-down is for now"
    assert not incident_thread._owes(T.REJECTED) and incident_thread._owes(T.FAILED)


def test_a_question_sent_again_to_a_chat_without_its_card_is_owed_with_its_buttons(tmp_path):
    # the siren's question on a visit's card (visit.Visits.offered): an owner chat without the card gets another chat's
    # copy; Telegram not taking it for now, it is owed — received, so the request waits — and goes with its buttons
    th, tg = _thread(tmp_path)
    _step(th, HELD, "new")
    tg.refuse = {"send"}
    ask = {"inline_keyboard": [[{"text": "Sound siren", "callback_data": "a:x1:y"}]]}
    assert not asyncio.run(th.resend(7, BARE, keyboard=lambda c: ask, like=HELD))
    assert th.received(7, BARE) and th.card(7, BARE) is None
    tg.refuse = set()
    assert _housekeeping(th) == 1
    assert tg.sent[-1][0] == BARE and tg.sent[-1][2] == ask and (BARE, tg.next_id) not in tg.silent
