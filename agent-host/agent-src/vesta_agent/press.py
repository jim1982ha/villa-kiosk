"""A press on one of the agent's buttons, as every handler gets it — whatever place it was pressed in.

⚠️ WHO PRESSED, ON WHICH MESSAGE, NEVER TELEGRAM'S WORDING OF IT (architecture review, 2026-10-29). The handlers read the
raw Telegram callback themselves — the presser's first name (approvals, command offers), the pressed message's text
(approvals, a report button), its rows of buttons (command offers), its id inside the callback (alert buttons), whether
its words were a file's caption (Delivery.settle) — so a press made anywhere else (the tablet, ticket 22 of "One inbox")
would have had to be dressed up as a Telegram callback, field by field. Here a press is what the handlers need to know,
read from Telegram in ONE place (`from_telegram`); the tablet's press (ticket 22 of "One inbox") is the second reading
(`from_tablet`): a press on a VESTA message the tablet keeps (each copy of the record is settled by its own thread, so
no message id), or on a turn of the presser's own conversation (its id, words and buttons: settled as a message is).
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Awaitable, Callable

from vesta_shared.messaging import Headed, tg_len

from .roster import Person


@dataclass
class Press:
    """A press, as its handler gets it."""
    chat: int
    mid: int | None                      # the message pressed
    presser: int | None                  # who pressed (their id where they pressed)
    person: Person | None                # who that is, with the role they press with there (Roster.member)
    parts: list[str]                     # the button's own data after its kind (button_data.read)
    toast: Callable[[str], Awaitable]    # the short notice over the button
    name: str | None = None              # the presser's name as the place gives it (Telegram's first name)
    words: str = ""                      # the pressed message's words, as it shows them now
    rows: list[list[dict]] = field(default_factory=list)   # its buttons, row by row ({"text", "callback_data"})
    caption: bool = False                # its words are a picture's or a file's caption (a shorter limit)
    place: str = "telegram"              # where it was pressed: TELEGRAM, or TABLET (a record kept for every chat)
    lang: str = "en"                     # the chat's language: every answer to the press is in it (press_words)


TELEGRAM, TABLET = "telegram", "tablet"


def as_sent(msg: dict) -> str:
    """A pressed message's words, known as a message in the shape (messaging.Headed) when Telegram shows its first line
    as its title, bold and whole, and its last line as its bottom line, in italics: an answer to a person has no style."""
    text = str(msg.get("text") or msg.get("caption") or "")
    spans = [(x.get("type"), x.get("offset"), x.get("length")) for x in
             (msg.get("entities" if msg.get("text") else "caption_entities") or []) if isinstance(x, dict)]
    if ("bold", 0, tg_len(text.split("\n", 1)[0])) not in spans:
        return text
    last = tg_len(text.rpartition("\n")[2])
    return Headed(text, ("italic", tg_len(text) - last, last) in spans)


def from_telegram(q: dict, chat: int, person: Person | None, parts: list[str],
                  toast: Callable[[str], Awaitable]) -> Press:
    """A Telegram button press, as Home Assistant fired it (telegram_callback): the ONE reading of its fields."""
    msg = q.get("message") or {}
    mid = msg.get("message_id")
    return Press(chat=chat, mid=int(mid) if str(mid or "").lstrip("-").isdigit() else None, presser=q.get("user_id"),
                 person=person, parts=parts, toast=toast, name=q.get("from_first"),
                 words=as_sent(msg),
                 rows=[list(r) for r in ((msg.get("reply_markup") or {}).get("inline_keyboard") or []) if isinstance(r, list)],
                 caption=msg.get("caption") is not None or bool(msg.get("document") or msg.get("photo")))


def from_tablet(chat: int, person: Person | None, parts: list[str], toast: Callable[[str], Awaitable],
                name: str | None = None, turn: tuple[int, dict] | None = None) -> Press:
    """A press on a tablet (tablet.Tablet.collect: the Kiosk stamped who pressed): its conversation is the chat, the
    signed-in profile the presser (Roster.member knows the owner and the facility manager there). `turn`: the turn of
    that conversation it was pressed on (tablet.Tablet.pressed_turn: its message id and record), settled as a Telegram
    message is. ⚠️ (owner, 2026-11-04: "the offered buttons are coming back, even if i previously already clicked on
    them"): a press on a turn had no message to settle, so the turn kept its buttons; only the open page hid them, and
    every later read of the conversation offered them again."""
    from .kiosk_messages import rows_of
    mid, rec = turn or (None, {})
    return Press(chat=chat, mid=mid, presser=chat, person=person, parts=parts, toast=toast, name=name,
                 words=str(rec.get("text") or ""), rows=rows_of(rec.get("buttons")), place=TABLET)
