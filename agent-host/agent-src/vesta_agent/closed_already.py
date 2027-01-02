"""A villa message about an alert closed already: the one module that decides what it does to the alert's cards.

⚠️ THE CARD STAYS, WHAT HAPPENED ADDED (owner, 2026-12-12, #308): "Not a problem" at 18:25, the door locked at 20:12;
the villa's all-clear at 20:13 replaced the 18:23 card by a new message still saying only "Not a problem at 18:25" — a
fresh notification with old words, nothing saying the door was locked. Every card of the alert stays where it is and
says what happened in one quiet line after the close it shows (an edit rings nobody); the villa's own message goes.

⚠️ ONE RULE FOR EVERY LATE WORD (architecture review 2026-12-13, item 1): only the late all-clear followed it. The
automation giving up on an alert a person closed (#117) and a lasting repeat after "Not a problem" (#201) still made
the villa's message the card, a fresh message repeating the old close. The desk says only what happened
(result.closed_already: ended, gave up, lasting) and its words; this module does the rest, for all three alike:
- which cards say it: every copy for an end or a giving up (the alert's, for everyone, as its close); for a lasting
  repeat the copies where the villa's message came (the chats first told: notice.Notices.meant then redraws the copies
  it is meant for, owner 2026-11-20 #201), the tablet's card always;
- the line: the close the card shows, word for word in its chat's language, then the words (`after`) — a second word
  replaces the first, never adds to it;
- the villa's message: gone where the chat holds a card (IncidentThread.leaves_card), taken over saying the same line
  where it holds none (`stands`).

⚠️ NEVER IN THE CRITICAL PATH: the villa sends its own message whether or not VESTA runs; this only edits and removes
what it can. Nothing here reaches a siren: it edits copies and deletes the villa's message, nothing else.
"""
from __future__ import annotations

from datetime import datetime

from vesta_shared.result import ENDED, GAVE_UP, LASTING, LATE_STEPS
from vesta_shared.status_words import pick

from . import layout

__all__ = ["ENDED", "GAVE_UP", "LASTING", "ClosedAlready", "after", "close_said", "happened", "stands_in"]


def close_said(p: dict) -> dict:
    """The close copy `p` shows, as it was said (its note and its other languages: layout.note_said), {} when its
    bottom line says no close.

    ⚠️ THE ONE READING OF "THE CLOSE A CARD SHOWS" (architecture review 2026-12-13, item 1): Outcome, the thread's
    end-after-close, its tablet line and its watch's end each read it their own way. A note drawn with no step of its
    own is a close: IncidentThread.close draws its note so (`said` without a stage), and a closed alert's copy carries
    no other — a close replaces the restated note of an alert taken on."""
    said = p.get("said")
    return said if isinstance(said, dict) and not said.get("stage") else {}


def _close_before(p: dict) -> tuple[str, dict]:
    """The close copy `p` shows without any word said after it (`after`): its bottom line and its other languages."""
    said = close_said(p)
    close = said.get("close") if isinstance(said.get("close"), dict) else said
    base = str(close.get("status") or ("" if said.get("close") else p.get("status")) or "").strip()
    return base, close.get("status_in") if isinstance(close.get("status_in"), dict) else {}


def stands_in(p: dict, lang: str) -> tuple[str, dict | None] | None:
    """Where card `p` stands, in language `lang`: (its bottom line, the note it was drawn from) — a close in every
    language it was said in, else its line as shown; None when it shows none."""
    said = close_said(p)
    if said.get("status"):
        return pick(str(said["status"]), said.get("status_in"), lang), said
    return (str(p["status"]), p.get("said") if isinstance(p.get("said"), dict) else None) if p.get("status") else None


def after(p: dict, words: str, words_in: dict | None, lang: str | None, now: datetime, zone: str) -> dict:
    """Card `p`, closed, saying `words` after its close ("{time}": the villa's time `now`; `words_in`: its other
    languages), shown in `lang` (None: English): "Not a problem at 18:25 (Owner in VESTA). Cleared at 20:12."
    Kept as said in every language, the close it followed kept apart: a later word replaces this one."""
    base, base_in = _close_before(p)
    then = lambda b, e: f"{b} {e}".strip()         # noqa: E731
    note = then(base, layout.fill_time(words, now, zone))
    note_in = {k: then(str(base_in.get(k) or base).strip(), layout.fill_time(pick(words, words_in, k), now, zone))
               for k in {*base_in, *(words_in or {})}}
    q = layout.changed(p, status=pick(note, note_in, lang) if lang else note, mark=p.get("mark"))
    q["said"] = {**layout.note_said(note, note_in, now, zone), "close": {"status": base, "status_in": base_in}}
    return q


def happened(h: dict) -> str | None:
    """What a villa message the desk handed on (result.closed_already) says of its alert closed already: ENDED,
    GAVE_UP, LASTING — None for a message about an open alert. A desk from before (a starter skill edited on a villa
    keeps its own) marked an end `after_close` and the rest `as_it_stands`, the close said again as its words."""
    if h.get("closed_already") in LATE_STEPS:
        return str(h["closed_already"])
    if h.get("after_close"):
        return ENDED
    if h.get("as_it_stands"):
        return LASTING if h.get("stage") == LATE_STEPS[LASTING] else GAVE_UP
    return None


class ClosedAlready:
    """What one villa message about an alert closed already does to its cards (`thread`: incident_thread.IncidentThread,
    the one that changes them)."""

    def __init__(self, thread):
        self.thread = thread

    @staticmethod
    def _words(h: dict) -> tuple[str, dict | None]:
        """The words to say after the close: none from a desk from before (its words were the close itself)."""
        if h.get("as_it_stands") and not h.get("closed_already"):
            return "", None
        return str(h.get("status") or ""), h.get("status_in") if isinstance(h.get("status_in"), dict) else None

    async def said(self, iid: int, h: dict) -> int:
        """An end or a giving up: every card of `iid` says it now, before (and whether or not) the villa's own message
        of it comes. How many chats show it."""
        words, words_in = self._words(h)
        if happened(h) == LASTING or not words:
            return 0
        return await self.thread.after_close(iid, words, words_in)

    async def villa_messages(self, iid: int, h: dict, found: list[tuple[int, int]]) -> tuple[list, list[int]]:
        """The villa's messages `found` ([(chat, message id)]) of `iid`: in a chat holding a card, the card says what
        happened (a lasting repeat's: said here, in those chats) and the message goes. Returns the messages left to
        take over (their chat holds no card: `stands` says the line) and the chats whose card told a lasting repeat
        (its step, recorded where it was told)."""
        holds = [(c, m) for c, m in found if self.thread.holds(iid, c, m)]
        words, words_in = self._words(h)
        lasting = happened(h) == LASTING and bool(words)
        if lasting:
            await self.thread.after_close(iid, words, words_in, only={c for c, _m in holds})
        # ⚠️ A CARD FOUND GONE WHILE IT WAS TOLD HOLDS NOTHING (owner, 2027-01-02, #373): his group's card had been deleted
        # there; the restart's message was neither removed nor taken over, and read "New alert", no number, for good
        stays = [(c, m) for c, m in holds if await self.thread.leaves_card(iid, c, m)]
        return [x for x in found if x not in stays], [c for c, _m in stays] if lasting else []

    def stands(self, iid: int, chat: int) -> tuple[str, dict | None] | None:
        """The line a chat holding no card of `iid` takes the villa's message over with: the one every other copy shows
        (the tablet's card, everyone's), in the chat's language; None without a card."""
        p = self.thread.card_parts(iid)
        return stands_in(p, self.thread.words.lang(chat)) if p else None
