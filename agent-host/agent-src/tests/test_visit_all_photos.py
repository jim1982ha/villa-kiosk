"""A visit's every photo on ask, its picture's count line last, the tablet's state the stage alone (owner, 2026-11-07),
through the real path: the visit's events as the engine receives them, the alert desk's desk.py, each chat's copy, a
press as Telegram fires it, the tablet's card. Synthetic villa: every id invented."""
from __future__ import annotations

import re

from test_visit_story import (DOOR_MOTION, ENTRANCE, FM, LOCK, OWNER, PARKING, WATERWALL, Visit, copy, lines, play, send,
                              tick, villa)
from test_visit_story import kiosk, media  # noqa: F401 — its fixtures
from helpers import keep_roster
from vesta_agent.roster import Roster
from vesta_shared.press_words import press_answer
from vesta_agent import button_data
from telegram_fake import BOT

import pytest  # noqa: E402

pytestmark = pytest.mark.usefixtures("one_reminder")      # its cards are read with a reminder on them

LATER = 333


def _press(v, chat, data, mid, cb="cb"):
    async def go(v):
        await v.on_ha_event("telegram_callback", {"id": cb, "data": data, "chat_id": chat, "user_id": chat,
                                                  "message": {"message_id": mid, "chat": {"id": chat}}, "bot": BOT})
    play(v, go)


def _photos_button(v, chat):
    rec = copy(v, chat)
    rows = (rec.get("kb") or {}).get("inline_keyboard") or []
    return [b for row in rows for b in row if b["callback_data"].startswith(button_data.PHOTOS + ":")], rows


def test_all_photos_sends_every_photo_of_the_visit_in_its_one_order_in_the_chat_pressed_only(tmp_path, kiosk, media):
    v = villa(tmp_path, kiosk)
    vi = Visit(media=media)
    vi.add("motion", PARKING, "18:20:16", photo=True)
    play(v, send(vi.event("opened")))
    assert _photos_button(v, OWNER)[0] == [], "one photo: its picture shows it whole already"
    vi.add("motion", ENTRANCE, "18:34:47", photo=True)
    vi.add("lock", LOCK, "18:35:40", how="lock", photo=True)       # the strongest, the sheet's first and largest
    for i in range(10):
        vi.add("motion", WATERWALL, f"18:4{i}:00", photo=True)
    play(v, send(vi.event()))
    (button,), rows = _photos_button(v, OWNER)
    assert [b["text"] for b in rows[0]] == ["✅", "👌", "🎫", "🆘", "📷"], "the last of one line of icons (owner, 2026-12-31)"
    assert v.buttons.worded(button)["text"] == "All photos", "a sentence naming it says its words"
    assert all(b["kind"] != button_data.PHOTOS for b in kiosk.messages["incident:1"].get("buttons") or []), \
        "the tablet shows every photo: no such button there"
    mid = copy(v, OWNER)["mid"]
    _press(v, OWNER, button["callback_data"], mid)
    albums = v.tg.albums
    assert [(c, r) for c, _caps, r in albums] == [(OWNER, mid), (OWNER, mid)], "replies to the card, in that chat alone"
    caps = [cap for _c, cs, _r in albums for cap in cs]
    assert [len(cs) for _c, cs, _r in albums] == [10, 3], "albums of up to 10"
    # the visit's one order (visit_state.ordered): the strongest step's first, as the picture's largest tile, then
    # every other photo oldest first (architecture review of visits, 2026-11-07, card 3)
    assert caps[:3] == ["Outdoor entrance Lock · 18:35", "Parking · 18:20", "Entrance Left · 18:34"], caps
    assert caps[3:] == [f"Waterwall Buddha · 18:4{i}" for i in range(10)], "every other photo, oldest first"
    assert v.tg.toasts[-1][1] == "13 photos: sending.", v.tg.toasts
    # pressed again later: the visit's photos as they are then, sent again
    _press(v, OWNER, button["callback_data"], mid, cb="cb2")
    assert len(v.tg.albums) == 4 and not [a for a in v.tg.albums if a[0] == FM]


def test_a_start_draws_an_open_alerts_old_buttons_again_without_a_sound(tmp_path, kiosk, media):
    # owner, 2026-12-31, live #404: sent by an older version, its four words cut and "📷 All photos" on a second line
    v = villa(tmp_path, kiosk)
    vi = Visit(media=media)
    vi.add("motion", PARKING, "18:20:16", photo=True)
    vi.add("motion", ENTRANCE, "18:34:47", photo=True)
    play(v, send(vi.event("opened")))
    now = {c: copy(v, c) for c in (OWNER, FM)}
    for c, rec in now.items():
        old = [[{**b, "text": "words"} for b in rec["kb"]["inline_keyboard"][0]]]
        v.state.set_incident_message(1, c, {**rec, "kb": {"inline_keyboard": old}})
    sent, edits = len(v.tg.sent), len(v.tg.edits)

    async def start(v):
        await v.redraw_buttons()
    play(v, start)
    assert len(v.tg.sent) == sent and len(v.tg.edits) == edits + 2, "each copy edited in place, nothing sent"
    for c, rec in now.items():
        assert v.tg.edit_keyboards[-1]["inline_keyboard"][0][-1]["text"] == "📷"
        assert copy(v, c)["kb"] == rec["kb"] and copy(v, c)["text"] == rec["text"] and copy(v, c)["mid"] == rec["mid"]
    play(v, start)
    assert len(v.tg.edits) == edits + 2, "already drawn: nothing to do at the next start"
    # an answered one keeps no button
    _press(v, OWNER, now[OWNER]["kb"]["inline_keyboard"][0][0]["callback_data"], now[OWNER]["mid"])
    edits = len(v.tg.edits)
    play(v, start)
    assert len(v.tg.edits) == edits and not copy(v, OWNER)["buttons"]


def test_the_more_photos_line_is_the_last_status_line_whatever_comes_after(tmp_path, kiosk, media):
    v = villa(tmp_path, kiosk)
    vi = Visit(media=media)
    for i in range(10):
        vi.add("motion", PARKING if i % 2 else ENTRANCE, f"18:2{i}:00", photo=True)
    play(v, send(vi.event("opened")))
    vi.add("lock", LOCK, "18:40:00", how="lock")                     # a later step: its line comes after, by time
    play(v, send(vi.event()))
    shown = lines(v, OWNER)
    # the siren the lock asked for snapped a camera: its snapshot counted too (architecture review of 2026-11-10)
    assert shown[-2] == f"- +{len(v.visits.every_photo(1)) - 9} more photos in VESTA", shown
    # the tablet shows every photo: the line is Telegram's alone (owner's screenshot, 2026-11-08, #154)
    tablet = kiosk.messages["incident:1"]["status"]
    assert not [ln for ln in tablet if "more photos" in ln] and tablet[-2] == shown[-3], tablet


def test_the_tablets_state_is_the_stage_alone_its_words_a_status_line_above(tmp_path, kiosk, media):
    v = villa(tmp_path, kiosk)
    vi = Visit(media=media)
    vi.add("motion", PARKING, "18:20:16", photo=True)
    play(v, send(vi.event("opened")))
    play(v, lambda v: tick(v, 20))                                  # no answer: the reminder
    bottom = lines(v, FM)[-1]
    assert "Reminder sent" in bottom and "No answer after" in bottom, ("Telegram keeps the whole line", bottom)
    tablet = kiosk.messages["incident:1"]["status"]
    assert re.fullmatch(r"\S+( \S+)? Reminder sent (\d\d/\d\d )?\d\d:\d\d", tablet[-1]), tablet
    words = bottom[bottom.index("No answer after"):]
    assert tablet[-2] == f"- {words} (to: FM)", (tablet, words)


def test_the_more_photos_line_counts_the_cameras_the_siren_snapped(tmp_path, kiosk, media):
    # architecture review of 2026-11-10, card 1: the desk counted the villa's photos only, before the siren snapped its
    # cameras; the snapshots, the newest, pushed villa photos off the picture and the line never said so
    v = villa(tmp_path, kiosk)
    vi = Visit(media=media)
    vi.add("motion", PARKING, "18:20:16", photo=True)
    play(v, send(vi.event("opened")))
    vi.add("motion", PARKING, "18:33:50")                          # seen with no photo: the siren snaps its camera
    vi.add("motion", ENTRANCE, "18:34:00", photo=True)
    for i in range(7):
        vi.add("motion", WATERWALL, f"18:34:1{i}", photo=True)
    vi.add("lock", LOCK, "18:35:40", how="lock")
    vi.add("motion", DOOR_MOTION, "18:35:41", photo=True)
    play(v, send(vi.event()))
    assert v.state.approvals_in("pending") and v.state.visit_snaps(1), "the siren asked, a camera snapped"
    every = v.visits.every_photo(1)
    assert len(every) == 10 + len(v.state.visit_snaps(1))
    for chat in (OWNER, FM):
        (line,) = [ln for ln in lines(v, chat) if "more photos" in ln]
        assert line == f"- +{len(every) - 9} more photos in VESTA", (chat, line)



def test_all_photos_pressed_in_a_chat_that_was_not_sent_the_visit_sends_no_photo(tmp_path, kiosk, media):
    # security audit 2026-12-25 (A1-4): a Telegram client can press any button data on any message of the Agent's;
    # "p:<number>" pressed by a listed person sent every photo of a visit their chat never received
    v = villa(tmp_path, kiosk)
    vi = Visit(media=media)
    vi.add("motion", PARKING, "18:20:16", photo=True)
    vi.add("motion", ENTRANCE, "18:34:47", photo=True)
    play(v, send(vi.event("opened")))
    (button,), _rows = _photos_button(v, OWNER)
    # a facility manager listed after the visit: their chat holds a message of the Agent's, never this visit's card
    keep_roster(v.s, Roster.of(owner=[(OWNER, "Owner")], fm=[(FM, "Wayan"), (LATER, "Komang")]))
    got = []

    async def hello(v):
        got.append(await v.delivery.send(LATER, "Hello"))
    play(v, hello)
    (mid,) = got
    assert v.state.is_own_message(LATER, mid)
    _press(v, LATER, button["callback_data"], mid)
    assert v.tg.albums == [], "no photo of a visit this chat was not sent"
    assert v.tg.toasts[-1][1] == press_answer("other_chat")
    # the chats that were sent it get its photos as before
    _press(v, FM, button["callback_data"], copy(v, FM)["mid"], cb="cb2")
    assert [c for c, _caps, _r in v.tg.albums] == [FM]
