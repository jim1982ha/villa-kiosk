"""An incident's message in each chat: the one module that decides what a chat shows of an incident.

⚠️ ONE MESSAGE PER INCIDENT PER CHAT (owner, 2026-10-09: "only show the latest message for a given incident, so the
Telegram channel is not overflowed"). Every message about an incident — the alert, a reminder, an escalation, an
answer, and Home Assistant's own alert once its incident is known — replaces the earlier one in the same chat: the
new one is posted first, then the older one is deleted, so a failed send never leaves the chat without the incident.
One Telegram will no longer let the bot delete (older than 48 hours) is cut down to a pointer instead.

⚠️ ONE MODULE SENDS, RECORDS AND REPLACES EVERY COPY (architecture review, 2026-11-20): `deliver` sends a copy through
the chats' adapter (send / edit / delete), records its id the moment it arrives, makes it the chat's copy, retires the
older one and cleans up a copy a stop left unrecorded. The poster only lays the copy out and names its step (whether it rings is decided here, below);
the other modules ask the thread what a chat shows (`chats`, `card`, `settled`, `answering`, `replaced`, `parts`)
instead of reading its records.

⚠️ ONE MODULE, ONE RECORD (architecture review 12, 2026-10-09). This was spread over two record families with two
lifetimes, alert_buttons' replace / adopt / settle, and the order outcome.carry_out ran them in. Settling after the
sends took the buttons off the owner's escalation the moment "Need help" sent it, and the latest-message records were
never pruned. Here a chat holds one record per incident (state.incident_message) and `close` settles only what was
shown before it, whatever order the caller uses.

⚠️ ONE CHANGE AT A TIME PER INCIDENT (architecture review scan 1, 2026-10-19 — #55 shown twice in the owner's group): a
post read the chat's record, waited on Telegram to delete the older message, then wrote its own. Every Home Assistant
event, button press and scheduler tick is its own task, and nothing ran one incident's changes one at a time: two
posts read the same record, one's message was left in the chat with nothing pointing at it — its buttons live. Every
public method holds the incident's lock; what it reads, it reads under it.

⚠️ THE THREAD DECIDES WHETHER A STEP RINGS (architecture review 2026-12-13, item 3): "ring or not" was one decision
(review 2026-11-09, card 1) in a module of its own whose tokens (RING_NEW, EDIT_QUIET, EDIT_ELSE_RING, SEND_SILENT)
meant something only here: the poster worked out "can it be an edit" from the thread's own facts, the tablet assumed
its card, and where a result had already rung was carried outcome → siren → visit — a handover's rule (a90bd8f40)
changed five modules. The thread is handed the step (`Step`) with the message, and decides edit or send, with or
without its sound, from the chat's record it holds; it remembers where one result put a card (`one_result`).

⚠️ RING ONLY FOR WHAT CHANGES THE PICTURE (owner, 2026-11-08, visit #154): the first alert, its return, a stronger step,
a reminder, an escalation and a person's Need help ring (message_format.rings, the step's table); the siren's question rings
once. Every other step is told quietly: its copy edited in place where the chat holds one, else sent without a sound.

⚠️ WHOEVER MUST ACT NOW IS RUNG (owner, 2026-12-12, "one ringing rule"; 2026-12-31): an escalation rings, in a chat that
holds the alert already too: a P1's owner had it from the start, and their call at 45 minutes made no sound.
"""
from __future__ import annotations

from contextlib import contextmanager
from contextvars import ContextVar
from datetime import datetime, timedelta, timezone
from typing import Awaitable, Callable, NamedTuple

import asyncio
import logging

from vesta_shared.limits import limit
from vesta_shared.message_format import rings
from vesta_shared.messaging import incident_tag
from vesta_shared.status_words import pick

from . import kiosk_messages, layout
from .telegram import FAILED, GONE, MAYBE, REFUSED, REJECTED

log = logging.getLogger("vesta.thread")

Edit = Callable[..., Awaitable]     # (chat, message id, text[, keyboard])
Delete = Callable[[int, int], Awaitable]

#: How long a copy Telegram did not take (a change, or the copy itself) is tried again (at every housekeeping pass), then
#: given up.
#: ⚠️ A DURATION, NEVER A COUNT (architecture review 22): 12 tries were meant as "about an hour" at one pass every five
#: minutes — housekeeping runs every 30 seconds, so a 10-minute internet cut outlived them and left the buttons.


#: How many of a chat's earlier copies of an incident are remembered as replaced (never taken over again).
REPLACED_KEPT = 50


def owed_for() -> timedelta:
    return timedelta(hours=limit("telegram.edit_retry_hours", 2, unit="hours", group="text", lo=1, hi=72,
                                 says="How long a message Telegram refused to update is tried again (its buttons "
                                      "removed, its status written).",
                                 reached="It is given up: that copy keeps its old text and buttons.", told=""))


class PlainWords:
    """A thread's words as given: its copies' headings, Status and language with no notices to draw them (a test, or a
    thread built before them). notice.Notices is the one the engine uses: the same methods."""

    def retitle(self, iid, head: str, chat: int = 0, said: dict | None = None) -> str:
        return head

    def heading(self, chat: int, incident: int | None = None) -> str | None:
        return None

    def split_in(self, said: dict) -> None:
        return None

    def split(self, said: dict) -> None:
        return None

    def lang(self, chat: int) -> str:
        return "en"

    def redrawn(self, chat: int, incident, parts: dict, head=None) -> dict:
        return {**parts, "head": head if head is not None else parts.get("head") or ""}

    def everyone(self, incident, parts: dict) -> dict:
        h = layout.head_of(parts.get("head"))
        return {**parts, "head": {k: v for k, v in h.items() if k != "lang"}} if h and h.get("lang") else parts

    def closed_now(self, incident: int) -> bool:
        return False

    def refold(self, incident: int) -> bool:
        return False


class Step(NamedTuple):
    """The step of an alert a message tells: incident `incident`'s step `stage` (`mark`: its press, "help"). No incident:
    a message about none (an approval request, a report), which is no step and rings."""
    incident: int | str | None = None
    stage: str | None = None
    mark: str | None = None

    def rings(self) -> bool:
        """Does this message ring? A step that rings rings in every chat and on the tablet; every other step never (see
        the module's note)."""
        return self.incident is None or rings(self.stage, self.mark)


#: A message about no incident: it rings, never an edit
NO_STEP = Step()

#: Where the result being carried out put each incident's card: {(incident, chat)} (`one_result`); None outside one.
#: ⚠️ PER RESULT, NEVER SHARED (owner, 2026-11-08, #154): each Home Assistant event is its own task, so two results
#: carried out at once each keep their own — a context variable, not a field of the one thread. A task started inside a
#: result sees the same set: only `deliver` and `adopt` write it and only `visit.offered` reads it, none of them from a
#: background task — a `deliver` moved into one would record into a result already over.
_SHOWN_NOW: ContextVar[set | None] = ContextVar("shown_now", default=None)


#: The tablet's card as a change's copy (`IncidentThread._every_copy`): chat 0, which notice.Notices draws as everyone's,
#: in English
CARD = 0
#: When the tablet's card is a change's only copy (`IncidentThread._every_copy`): no chat holds the alert (Telegram
#: off), or no copy was drawn
NO_CHAT, NONE_DRAWN = "no chat", "none drawn"
#: The card as a copy's record when it is the only one: a live copy (a message id no chat has) with the marks it keeps
CARD_MID, CARD_MARKS = -1, ("settled", "interim", "finished", "reopened")
#: A copy owed and never sent (its record has no message id, `unsent`), as every change draws it: a live copy no chat has
#: yet — what it shows then is what `catch_up` sends
UNSENT_MID = -2
#: A record's keys saying what is owed: the change or the copy Telegram did not take, since when, and the copy to send
OWED_KEYS = ("owed", "owed_since", "owed_tries")


def _owes(said) -> bool:
    """Is a change Telegram answered `said` to owed (tried again by `catch_up`)? Only one not taken for now (FAILED, or an
    adapter's plain False): never one gone from its chat, nor a chat Telegram refuses until a person acts, nor a new
    message that may have arrived, nor a message Telegram refuses as it is (REJECTED: the same call fails the same way —
    a send too long or badly marked up was tried 240 times in two hours) (telegram.Said)."""
    return not said and said is not GONE and said is not REFUSED and said is not MAYBE and said is not REJECTED


def _stored(rec: dict) -> dict:
    """A record as kept: a copy never sent keeps no message id (UNSENT_MID is how a change sees it)."""
    return {k: v for k, v in rec.items() if k != "mid"} if rec.get("mid") == UNSENT_MID else rec


class Shown(NamedTuple):
    """What one copy shows after a change (`IncidentThread._every_copy`): its `parts` — `redraw`: its heading drawn as
    the incident stands now and its alert words in its chat's language, by the routine; False: as given — its record's
    marks (`marks`: settled, interim, finished, buttons…; `drop`: those it loses) and its buttons (`keyboard`; none:
    those its record keeps while it still answers). `show`: False records the marks alone, the copy left as it is."""
    parts: dict | None = None
    marks: dict = {}
    drop: tuple = ()
    keyboard: dict | None = None
    redraw: bool = True
    show: bool = True


def _live_keyboard(rec: dict, keyboard: dict | None) -> dict | None:
    """The buttons a copy shows: `keyboard`, else those its record keeps while it still answers."""
    return keyboard or (rec.get("kb") if rec.get("buttons") and not rec.get("settled") else None)


def _same(p: dict, rec: dict) -> bool:
    """Whether a copy recorded as `rec` already IS `p` — its parts, not only its text: Telegram shows a copy's latest
    line alone (layout.render), so a new step (its `said`) can leave the text as it was (owner, 2026-12-07)."""
    return layout.render(p) == rec.get("text") and p == layout.of(rec)


class IncidentThread:
    def __init__(self, state, timezone: str, edit: Edit | None = None, delete: Delete | None = None, *,
                 words=None, name: Callable[[int | str], str] = incident_tag, translations: Callable[[], object] | None = None,
                 mirror=None, media: Callable[..., Awaitable] | None = None, send: Callable[..., Awaitable] | None = None):
        """⚠️ EVERY COLLABORATOR AT CONSTRUCTION (architecture review 2026-10-30, round 2): eight of them were set on the
        thread after it was built, each a None the code had to test for, and one forgotten was a feature silently off.

        `words`: notice.Notices (or PlainWords): `retitle` (a copy's heading as its incident stands now); `heading` (chat,
        incident): the whole heading drawn again, used when a copy's status is REPLACED; `lang` (chat) and
        `restatus` (chat, parts): each chat's bottom line in its own language (owner, 2026-10-23); `everyone` and
        `split` (a step's `said`): the tablet's card — its "To:", the incident's story and its state line, everyone's
        (`tell`); `refold` (incident): a history recorded a line per repeat, folded (True).
        `name`: incidents.Incidents.name, how the incident is named ("#9-P2") in a pointer to its newer message.
        `translations` () → translation.Translations (or None): the alert's own words in each chat's language, when known,
        else asked for in the background (owner, 2026-10-23); a lookup, since they are built on this thread. None: as
        written.
        `mirror` (a record): kiosk_messages.KioskMessages.keep, the copy as it stands kept for the tablet too (ticket 25
        of "One inbox"); None: not kept. Called at every change that is the incident's own step, never at a retry or a
        redraw in another language (`tell` of _show): the tablet's record is the latest step, not whichever chat was
        drawn last."""
        self.state = state
        self.tz = timezone
        self.edit = edit                # Telegram's edit (its buttons go); None while Telegram is off
        self.delete = delete            # Telegram's deleteMessage: True when the message is gone
        self.words = words or PlainWords()
        self.name = name
        self._translations = translations or (lambda: None)
        self._wanted: dict[tuple[str, int], tuple] = {}  # (incident, chat) → its words still to translate, once recorded
        self.mirror = mirror
        self.worded: Callable[[dict], dict] = lambda b: b      # alert_buttons.AlertButtons.worded, once it is built
        # a copy's picture replaced (delivery.Delivery.edit_media: a telegram.Said), and every copy the thread sends
        # (delivery.Delivery.send_said: the id, or why not — `deliver`, `resend`, `picture`); with `edit` and `delete`, the one
        # adapter to the chats (Telegram's client in the engine, the tests' fake Telegram)
        self.media, self.send = media, send
        self._locks: dict[str, asyncio.Lock] = {}
        self._flying: set[tuple[str, int, int]] = set()   # (incident, chat, id): sent, its `post` on the way

    def _lock(self, iid: int | str) -> asyncio.Lock:
        """Incident `iid`'s lock: its copies change one at a time (see the module's note)."""
        return self._locks.setdefault(str(iid), asyncio.Lock())

    async def deliver(self, iid: int | str, chat: int, text: str, parts: dict, *, limit: int | None = None,
                      step: Step = NO_STEP, keyboard: dict | None = None, document: str | None = None,
                      photo=None, sheet: str | None = None, origin=None, reply_to: int | None = None) -> int | None:
        """Thread `iid`'s copy (an incident, an approval request) in `chat`: `text`, laid out from `parts` (layout.py) to
        `limit`, with `keyboard`, `document` or `photo` ((base64, mime)), telling `step`. Whether it rings is decided
        here (`Step.rings`): a step that does not ring, told on the incident's own copy as text (no file, no reply), is
        an edit of the chat's copy (`restep`) where it holds a live one; sent, it goes with its sound when it rings where
        nothing is held (a handover too), else without. Sent, its id is recorded at once, then it becomes the chat's
        copy and the older one goes (`_post`). Not taken (Telegram off, or refusing), the tablet is told it all the same
        (`tell`). `sheet`: `photo` is a visit's sheet (its fingerprint), never the tablet's. The message id, or None
        when nothing arrived.

        ⚠️ ONE WAY IN (architecture review, 2026-11-20): the send happened outside the thread, and each caller (the
        poster, a re-send, a picture) had to send, call `sent`, then `post` — a caller that forgot `sent` left a copy a
        stop could strand with live buttons (#199)."""
        editable = step.incident is not None and str(step.incident) == str(iid) and not document and not reply_to
        # ⚠️ A RING OWED IS NOT LOST TO A QUIET STEP (review of item 1, 2026-12-14): a ringing step that did not go out
        # here, then a quiet one arriving before the housekeeping, sent it silently and the missed ring was gone
        owed = self.state.incident_message(iid, chat) or {}
        ring_owed = bool(owed.get("owed") and (owed.get("unsent") or {}).get("rings"))
        rings_here = step.rings() or ring_owed
        if editable and not ring_owed and not step.rings():
            # ⚠️ A QUIET STEP IS AN EDIT (owner, 2026-11-08, live #154): a chat that shows the alert already gets its
            # copy edited in place, its picture kept — never sent again (restep)
            mid = await self.restep(iid, chat, {**parts, "limit": limit}, keyboard)
            if mid:
                self._shown(iid, chat)
                return mid
        mid = await self._send(iid, chat, text, {**parts, "limit": limit}, keyboard=keyboard, document=document,
                               photo=photo, origin=origin, sheet=sheet, **({"reply_to": reply_to} if reply_to else {}),
                               **({} if rings_here else {"silent": True}))
        if not mid:
            if mid is FAILED and not document and not reply_to:
                # ⚠️ A COPY THAT DID NOT GO OUT IS OWED (architecture review 2026-12-14, item 1): a refused edit was tried
                # again for two hours, a refused first copy never — that chat had no card while its "To:" named it
                async with self._lock(iid):
                    self._owe(iid, chat, {**parts, "limit": limit}, keyboard, rings=rings_here)
            # ⚠️ THE TABLET TOO WHEN TELEGRAM DID NOT TAKE IT (off, or refused): the thread records only what arrived, and
            # the tablet is the second place precisely for when Telegram is not there (spec, "Without the internet").
            # ⚠️ TOLD BY THE THREAD, THE ONE WRITER OF AN INCIDENT'S RECORD (architecture review 2026-10-29 #1): built by
            # the poster, one chat's refusal replaced the card with one that named only that chat and none of the
            # villa's runs it stands for — the villa's own alert came back beside it on the tablet
            self.tell(iid, parts, keyboard, photo)
            return None
        self._shown(iid, chat)
        flying = (str(iid), int(chat), int(mid))
        self._flying.add(flying)
        try:
            async with self._lock(iid):
                await self._post(iid, chat, mid, {**parts, "limit": limit}, buttons=bool(keyboard), keyboard=keyboard,
                                 photo=None if sheet else photo, sheet=sheet)
        finally:
            self._flying.discard(flying)
        return mid

    def _owe(self, iid: int | str, chat: int, parts: dict, keyboard: dict | None, rings: bool) -> None:
        """Under the incident's lock: the copy of `iid` showing `parts` that Telegram did not take in `chat` for now
        (telegram.FAILED) is owed — ONE record per chat copy, whether the change missed was a send or an edit: the
        chat's record shows `parts` now, as `_show` keeps a refused edit, marked `unsent`, and `catch_up` sends it as it
        stands then (its sound if this step or an earlier missed one rang), within owed_for(). A chat holding no copy gets a
        record with no message id, which every change draws as a copy (UNSENT_MID) but which no chat holds (`chats`)."""
        rec = self.state.incident_message(iid, chat) or {}
        now = datetime.now(timezone.utc).isoformat()
        unsent = {"rings": bool(rings or (rec.get("unsent") or {}).get("rings"))}
        kept = {k: v for k, v in rec.items() if k not in ("interim", "kb", "finished", *OWED_KEYS)}
        self.state.set_incident_message(iid, chat, {**kept, "parts": parts, "text": layout.render(parts),
                                                    "buttons": bool(keyboard), "settled": False,
                                                    **({"kb": keyboard} if keyboard else {}),
                                                    "owed": True, "owed_since": rec.get("owed_since") or now,
                                                    "unsent": unsent})
        log.info("%s in chat %s: its copy did not go out: sent again at the next housekeeping", iid, chat)

    @staticmethod
    @contextmanager
    def one_result():
        """Within it, the thread remembers where it puts each incident's card (`deliver`, `adopt`): one script result
        carried out (outcome.Outcome.carry_out). Nested, the inner result keeps its own."""
        token = _SHOWN_NOW.set(set())
        try:
            yield
        finally:
            _SHOWN_NOW.reset(token)

    def _shown(self, iid: int | str, chat: int) -> None:
        """This result put incident `iid`'s card in `chat` (sent, edited in place, or the villa's taken over)."""
        now = _SHOWN_NOW.get()
        if now is not None:
            now.add((str(iid), int(chat)))

    def shown_now(self, iid: int | str, chat: int) -> bool:
        """Did the result being carried out put incident `iid`'s card in `chat` already? A visit's siren question asked
        by the same result then goes on that card quietly; elsewhere the card is sent again with it, ringing
        (visit.Visits.offered; owner, 2026-11-08, #154: the card, then the question, then the reminder each rang)."""
        return (str(iid), int(chat)) in (_SHOWN_NOW.get() or ())

    async def _send(self, iid: int | str, chat: int, text: str, parts: dict, *, sheet: str | None = None,
                    **how) -> int | None:
        """`text` sent to `chat` as a copy of `iid` showing `parts` (`how`: delivery.Delivery.send's own arguments); its
        id, None when nothing arrived. Known the moment Telegram gives it, with what it shows, before `_post` records it
        (that waits for the incident's lock): one never recorded (the work stopped in between) is dealt with at the next
        post, close or housekeeping pass (`_strays`).

        ⚠️ A COPY SENT IS KNOWN AT ONCE (owner, 2026-11-20, #199): a copy sent at 17:23 was never recorded, the agent
        stopped for an update while its post waited for the lock; it kept "monitoring until 17:53" and live buttons."""
        mid = await self.send(chat, text, **how) if self.send is not None else None
        if mid:
            kb = how.get("keyboard")
            self.state.add_incident_sent(iid, chat, int(mid), {"parts": parts, "buttons": bool(kb),
                                                              **({"kb": kb} if kb else {}),
                                                              **({"sheet": sheet} if sheet else {})})
        return mid

    async def _retire(self, iid: int | str, chat: int, mid: int) -> bool:
        """Copy `mid` of `iid` in `chat`, no longer its copy there, goes: deleted, or — past Telegram's 48 hours, it
        cannot be — cut down to a pointer to the newer one, its buttons gone. True when it was deleted."""
        gone = bool(self.delete and await self.delete(chat, mid))
        if not gone and self.edit:
            await self.edit(chat, mid, f"{self.name(iid)} · see the newer message below.")
        return gone

    async def _strays(self, iid: int | str, only: int | None = None) -> int:
        """Under the incident's lock: every copy of `iid` sent but never recorded (`_send`), in chat `only` or every
        chat. In a chat that holds a record it goes (`_retire`) and is remembered as replaced. In a chat that holds none
        it is the chat's only copy: the newest becomes the chat's record as it was sent (a row from before 0.12.525,
        what it shows not kept, stays as it is). A copy whose post is still on the way is left to it. How many went or
        were recorded.

        ⚠️ A FIRST COPY CUT BEFORE ITS RECORD IS STILL ITS CHAT'S COPY (architecture review, 2026-11-20): an approval
        request's copy, or an alert's first in a chat, sent and never recorded was in no record — no press settled it,
        no close reached it, its buttons live for good."""
        n = 0
        for chat_iid, chat, sent in self.state.incidents_sent():
            if str(chat_iid) != str(iid) or (only is not None and int(chat) != int(only)):
                continue
            mids = sorted(sent)
            rec = self.state.incident_message(iid, chat)
            if not rec or not rec.get("mid"):
                if any((str(iid), int(chat), m) in self._flying for m in mids):
                    continue                    # its post, on the way, records it
                if kept := [m for m in mids if sent[m]]:
                    m, was = kept[-1], sent[kept[-1]]
                    log.info("%s in chat %s: message %s sent but never recorded is its copy there now", iid, chat, m)
                    await self._post(iid, chat, m, was.get("parts") or {}, buttons=bool(was.get("buttons")),
                                     keyboard=was.get("kb"), sheet=was.get("sheet"), tell=False)
                    n += 1
                continue
            done = [m for m in mids if m == int(rec["mid"])]
            for m in mids:
                if m == int(rec["mid"]) or (str(iid), int(chat), m) in self._flying:
                    continue
                gone = await self._retire(iid, chat, m)
                log.info("%s in chat %s: message %s sent but never recorded %s (its message is %s)", iid, chat, m,
                         "deleted" if gone else "now a pointer" if self.edit else "kept", rec.get("mid"))
                done.append(m)
                n += 1
            if done:
                # read again: a copy sent meanwhile (`_send` needs no lock) is kept for its own post
                self.state.drop_incident_sent(iid, chat, done)
                rec = self.state.incident_message(iid, chat) or rec
                gone = [m for m in done if m != int(rec["mid"]) and m not in (rec.get("replaced") or [])]
                if gone:
                    self.state.set_incident_message(iid, chat, {**rec, "replaced": [*(rec.get("replaced") or []),
                                                                                     *gone][-REPLACED_KEPT:]})
        return n

    def taken(self, iid: int | str, run: str) -> None:
        """The villa's automation run `run` (its context id) is incident `iid`'s: its announcement on the tablet gives way
        to the incident's card. Told again at once when the card was already told without it."""
        if run and self.state.add_incident_run(iid, run):
            self.retell(iid)

    def retell(self, iid: int | str) -> None:
        """Incident `iid`'s card told to the tablet again as it was kept, drawn as the incident stands now (its "To:":
        steps recorded since, a run taken over since)."""
        if card := self.state.incident_card(iid):
            self.tell(iid, card["parts"], card.get("keyboard"), marks=card.get("marks"))

    def tell(self, iid: int | str, parts: dict, keyboard: dict | None = None, photo=None,
             marks: dict | None = None) -> None:
        """Keep the copy as it stands for the tablet (`mirror`): one record per incident, replaced at each step.
        `marks`: what the card recorded as its only copy (settled, interim, finished: `_every_copy`), none for a new
        step (open, as a chat's copy a new post makes). Drawn from the incident (`words.everyone`): its latest step
        (`_latest_step`), its ONE story and every button a copy still answering shows (`_card_keyboard`) — whichever
        chat's copy is told.

        ⚠️ THE CARD IS KEPT HERE, NOT REBUILT FROM THE CHATS (architecture review round 14, card 2): it was held in memory
        only, so after a restart a request only the tablet holds kept its Approve button once decided or expired
        (`_tell_alone` had nothing to change), and every open alert's card was guessed back from the Telegram copies
        (`tell_open`). It is the thread's own record now (state.incident_card): its picture is not, the Kiosk keeps
        one a later copy does not carry (agent-contract.json vestaMessage.keptOnRewrite)."""
        if self.mirror is None:
            return
        parts = self.words.everyone(iid, self._latest_step(iid, parts))
        keyboard = self._card_keyboard(iid, keyboard)
        self.state.set_incident_card(iid, {"parts": parts, "keyboard": keyboard, **({"marks": marks} if marks else {})})
        # ⚠️ THE VILLA'S OWN MESSAGES IT STANDS FOR (tickets 26-27 of "One inbox", owner 2026-10-28: "update the existing
        # card, the same way it is done on Telegram"): every run of the villa's alert this incident took over, so the
        # tablet shows this one card in place of the villa's alert, its repeat and its all-clear
        # ⚠️ A VISIT'S PHOTOS ARE ITS ONE LIST (visit.photos): the siren's snapshots with the villa's, as Telegram's picture
        from .visit import photos
        said = parts.get("said")
        # ⚠️ AN ALERT'S CARD: ITS POP-UP ONLY WHEN IT RINGS (owner, 2026-11-08, visit #154): the tablet holds the alert's
        # card (replaced in place), so a step rings there as in every chat
        step = Step(iid, said.get("stage") if isinstance(said, dict) else None, parts.get("mark"))
        self.mirror(kiosk_messages.of_parts(kiosk_messages.thread_key(iid), parts, keyboard=keyboard,
                                            photo=kiosk_messages.photo_b64(photo), quiet=not step.rings(),
                                            step=self.words.split(said) if isinstance(said, dict) else None,
                                            words_in=self.words.split_in(said) if isinstance(said, dict) else None,
                                            takes=self.state.incident_runs(iid),
                                            photos=photos(self.state, iid) if str(iid).isdigit() else None))

    def _latest_step(self, iid: int | str, parts: dict) -> dict:
        """A chat's copy with the bottom line of the incident's latest step: its own, else the card's when the card
        already says a later one.

        ⚠️ EACH CHAT ITS OWN BOTTOM LINE, THE TABLET THE LATEST (owner, 2026-11-20, live #201): a chat's copy says its
        own latest step now (the facility manager's never the owner's escalation), and the card was told from whichever
        chat was drawn last — a visit's line seen after the escalation, drawn in the FM's chat last, gave the tablet
        the reminder back."""
        card = self.state.incident_card(iid) or {}
        old = card.get("parts") or {}
        mine, kept = parts.get("said"), old.get("said")
        if not (isinstance(mine, dict) and isinstance(kept, dict) and mine.get("stage") and kept.get("stage")):
            return parts
        try:
            later = datetime.fromisoformat(str(kept["at"])) > datetime.fromisoformat(str(mine["at"]))
        except (KeyError, TypeError, ValueError):
            return parts
        return {**parts, "status": old.get("status") or "", "said": kept, "mark": old.get("mark")} if later else parts

    def _card_keyboard(self, iid: int | str, keyboard: dict | None) -> dict | None:
        """The buttons of incident `iid`'s card on the tablet: every button a copy still answering shows (each once),
        with `keyboard`, the copy being told's (one Telegram did not take is in no chat).

        ⚠️ EVERYONE'S, NOT THE LAST CHAT DRAWN'S (architecture review 2026-11-14 b, card 2): every copy is told here in
        turn, and the card kept the buttons of whichever was drawn last — a copy settled in one chat, or redrawn there
        without them, took Done and Need help off the tablet while another chat still asked."""
        rows = [*((keyboard or {}).get("inline_keyboard") or ())]
        for _chat, rec in self.state.incident_chats(iid):
            if rec.get("mid") and rec.get("buttons") and not rec.get("settled") and rec.get("kb"):
                rows += rec["kb"].get("inline_keyboard") or ()
        seen, out = set(), []
        for b in (b for row in rows for b in row):
            if b.get("callback_data") not in seen:
                seen.add(b.get("callback_data"))
                out.append(self.worded(b))
        return {"inline_keyboard": [out]} if out else None

    def tell_open(self, open_incidents) -> int:
        """At start: each open incident's card told to the tablet again, as it was kept (`tell`) — how many. A copy the
        Kiosk had not kept when the Agent stopped, an alert closed meanwhile too, is the owed's (kiosk_owed.py, kept in
        the state), sent again at the first housekeeping pass.
        ⚠️ ALERT #83 (owner, 2026-10-29): an incident with no card kept had none on the tablet, which showed its short list
        while Telegram showed the card. Every step since engine 0.6.420 keeps its card; an open alert with none (older
        still) is told at its next step."""
        told = 0
        for iid in open_incidents:
            if self.mirror is not None and self.state.incident_card(iid):
                self.retell(iid)
                told += 1
        return told

    async def _post(self, iid: int | str, chat: int, mid: int, parts: dict, *, buttons: bool = False,
                    keyboard: dict | None = None, photo=None, sheet: str | None = None, tell: bool = True) -> None:
        """Under the incident's lock: message `mid`, in `chat` with these `parts`, is now `iid`'s copy there — the earlier
        one goes (`_retire`). `photo`: the picture it carries ((base64, mime)), kept for the tablet; `sheet`: the
        visit's sheet it carries (its fingerprint: `picture` leaves it as it is). `tell`: it is the thread's latest step
        (a copy recorded late, by `_strays`, is not: the tablet already holds what came after it)."""
        old = self.state.incident_message(iid, chat)
        if old and old.get("mid") and old["mid"] != mid:
            gone = await self._retire(iid, chat, old["mid"])
            # what happened to the earlier copy, said (owner, 2026-10-10: two messages of #14 stayed in the group)
            log.info("%s in chat %s: message %s replaced by %s (%s)", iid, chat, old["mid"], mid,
                     "deleted" if gone else "kept, now a pointer" if self.edit else "kept")
        # ⚠️ A CARD REPLACED IS NEVER TAKEN OVER AGAIN (owner, 2026-11-06, #125-P1 at 18:53): the reminder replaced the
        # villa's card 1464 by 1472; the all-clear of the same automation run named 1464 again, the take-over edited a
        # message gone ("message to edit not found"), recorded it, and deleted the live 1472. The ids replaced are kept
        replaced = [*((old or {}).get("replaced") or []),
                    *([old["mid"]] if old and old.get("mid") and old["mid"] != mid else [])][-REPLACED_KEPT:]
        # its buttons kept with it: a quiet update (`sync`) or a retry (`catch_up`) shows them again, never drops them
        self.state.set_incident_message(iid, chat, {"mid": mid, "parts": parts, "text": layout.render(parts),
                                                    "buttons": buttons, "settled": False,
                                                    **({"kb": keyboard} if buttons and keyboard else {}),
                                                    **({"replaced": replaced} if replaced else {}),
                                                    **({"sheet": sheet} if sheet else {})})
        if tell:
            self.tell(iid, parts, keyboard if buttons else None, photo)
        want, tr = self._wanted.pop((str(iid), int(chat)), None), self._translations()
        if want and tr is not None:
            tr.later(int(iid), chat, want)      # recorded now: its translation redraws this very copy
        # recorded now; a copy sent before it and never recorded (a stop in between: `_send`) goes
        self.state.drop_incident_sent(iid, chat, [int(mid)])
        await self._strays(iid, chat)

    def own_words(self, iid: int | str, chat: int, p: dict) -> dict:
        """A card of incident `iid` about to go to `chat` (Poster.post, Outcome's take-over), its alert words in the chat's
        language: known, translated; not yet, as written, and asked for once the copy is recorded (`_post`), never
        waited for (translation.py).

        ⚠️ THE THREAD'S JOB, ONCE (architecture review 2026-10-30, round 2): the poster and the take-over each applied
        the translation and asked for the rest after posting, the take-over by reaching into the poster for it."""
        tr = self._translations()
        if tr is None:
            return p
        p, want = tr.apply(int(iid), chat, p)
        if want:
            self._wanted[(str(iid), int(chat))] = want
        else:
            self._wanted.pop((str(iid), int(chat)), None)
        return p

    def _translate(self, iid: int | str, chat: int, p: dict) -> dict:
        """A redrawn copy's alert words (translation.Translations.draw): kept, drawn; not yet, as written and asked for."""
        tr = self._translations()
        return tr.draw(iid, chat, p) if tr is not None else p

    async def adopt(self, iid: int, chat: int, mid: int, parts: dict, keyboard: dict | None = None) -> bool:
        """One of Home Assistant's own messages (a VESTA rule's alert, its all-clear) belongs to incident `iid`: it is
        rewritten as the incident's message — its number, the original alert and, while it is open, its buttons
        (`keyboard`) — and replaces the earlier one. False when it is no longer in its chat (telegram.GONE): it is
        never kept as the incident's copy, the caller posts one (owner's drill #129: the group's card deleted in the
        chat was taken over, its next step "kept, now a pointer" to a message nobody could see)."""
        text = layout.render(parts)
        async with self._lock(iid):
            if self.edit:
                said = await (self.edit(chat, mid, text, keyboard) if keyboard else self.edit(chat, mid, text))
                if said is GONE:
                    log.info("%s in chat %s: message %s is no longer there: not taken over", iid, chat, mid)
                    return False
            await self._post(iid, chat, mid, parts, buttons=bool(keyboard), keyboard=keyboard)
            self._shown(iid, chat)
            return True

    async def own(self, iid: int | str, chat: int, mid: int, parts: dict) -> None:
        """Message `mid`, already in `chat` and never recorded as a copy (an approval request sent before 0.12.128,
        pressed: its one copy), is `iid`'s copy there as it stands, its buttons live — what follows (a close) reaches
        it as any copy."""
        async with self._lock(iid):
            await self._post(iid, chat, mid, parts, buttons=True)

    async def stray(self, iid: int | str, chat: int, mid: int) -> bool:
        """A message of incident `iid` in `chat` that is NOT its message there (a button pressed on it): it goes, or —
        past Telegram's 48 hours — points to the newer one, so no chat keeps two copies with live buttons. True when it
        was one."""
        async with self._lock(iid):
            rec = self.state.incident_message(iid, chat)
            if not rec or not rec.get("mid") or int(rec["mid"]) == int(mid):
                return False            # no card there (none, or one owed and never sent), or it is the card
            gone = await self._retire(iid, chat, mid)
            log.info("%s in chat %s: stray message %s %s (its message is %s)", iid, chat, mid,
                     "deleted" if gone else "now a pointer" if self.edit else "kept", rec.get("mid"))
            return True

    async def settle_pressed(self, iid: int | str, chat: int, mid: int) -> bool:
        """Copy `mid` of incident `iid` in `chat`, pressed after its incident closed: settled, its buttons gone, its
        words as they are. ⚠️ (review of item 4, 2026-12-14): answered "Already answered.", a copy on record whose row
        of buttons survived kept it for good — `stray` leaves the copy on record alone. True when it changed."""
        async with self._lock(iid):
            rec = self.state.incident_message(iid, chat) or {}
            if not rec.get("mid") or int(rec["mid"]) != int(mid) or rec.get("settled") and not rec.get("buttons"):
                return False
            if self.edit is not None and rec.get("text"):
                await self.edit(chat, int(mid), rec["text"])
            self.state.set_incident_message(iid, chat, _stored({k: v for k, v in rec.items() if k not in ("kb", "interim")}
                                                                | {"settled": True, "buttons": False}))
            return True

    async def close(self, iid: int | str, note: str, body: str | None = None, mark: str | None = None,
                    note_in: dict | None = None, final: bool = False, interim: bool = False,
                    closed: bool = False) -> int:
        """Every message of incident `iid`, in every chat, loses its buttons and shows `note` (who did what, when;
        "{time}": the villa's time now) — a copy without buttons too (owner, 2026-10-11: one incident, one picture);
        `note_in`: the same in other languages ({code: text}), each chat showing the one it reads (owner, 2026-10-23).
        Returns how many chats show it now. Settled once: a second close changes nothing but a heading now "(closed)".

        ⚠️ ALL OF THEM, NOT THE ONE PRESSED (owner, 2026-10-01): a P1 goes to the owner's chat and the facility
        manager's; pressed in one, the others kept buttons that only answered "already closed".

        `final`: its watch is over (the desk's watch_over, owner 2026-10-25) — every copy, settled or not, once: where it
        stood (its close, "Cleared on … Watch 1h.") becomes a line of its Status, in each chat's language, and `note`
        ("Closed on …: it did not come back within 1h.") the line under it; its title "(closed)", its alert struck.

        `interim`: the engine's receipt of a press, its buttons gone at once — the skill's answer that follows (its
        settle) replaces it in every copy. ⚠️ ONE LAST LINE IN EVERY CHAT (architecture review 21 card 1): "Not a problem"
        pressed in the FM's chat ended "… (Luc). Watch 1h." there and "… (Luc)." in the owner's group — the receipt
        settled the group's copy first, and the desk's own words, its watch, were then dropped as "settled already".

        `closed`: `note` tells a close that happened, even if the incident is open again by now (its line kept in the
        story, notice.close_step). ⚠️ A CLOSE AND A REOPENING READ TOGETHER (architecture review 24): Done then Reopen in
        the Cockpit, read in one go (presses made while VESTA restarted), left the facility manager's chat and the
        tablet's card with "Reopened in the Cockpit" under an alert they were never told was closed."""
        if final:
            return await self._finish(iid, note, note_in)

        def draw(chat: int, rec: dict, p: dict, now: datetime) -> Shown | None:
            said = pick(note, note_in, self._lang(chat))
            said = layout.fill_time(said, now, self.tz) if said else said           # 10/10/2026 17:13, as every notice
            if rec.get("settled") and not rec.get("interim") and not rec.get("reopened"):
                # ⚠️ SETTLED BEFORE ITS INCIDENT CLOSED (owner, 2026-10-11): a press settles every copy at once, the desk
                # closes the incident just after — the group's copy kept "New" above "Done pressed by Fabien"
                head = self.words.retitle(iid, p.get("head") or "", chat, p.get("said"))
                return Shown({**p, "head": head}, redraw=False) if head != (p.get("head") or "") else None
            if not said:
                # settled with no words: a chat's copy is only marked, the tablet's card (its only copy) loses its buttons
                return Shown(marks={"settled": True}, show=False) if chat != CARD else \
                    Shown(layout.changed(p, body=body) if body is not None else p, marks={"settled": True}, redraw=False)
            # where it stands is the note now, under the line at the bottom; a new body when one is given (an approved
            # request: what happened) — the head and the lead kept (layout.py). Settled: decided, whatever Telegram said
            # — a copy it did not take is owed and tried again (`catch_up`)
            q = layout.changed(p, status=said, body=body, mark=mark)
            if note_in:
                # its other languages kept with it: a copy another chat later gets of this one says its own (sync)
                q["said"] = layout.note_said(note, note_in, now, self.tz)
            # "Closed" once its incident is (notice.py); a copy settled by an earlier close, left as it was while the
            # alert came back (`sync`), says this one
            return Shown(q, marks={"settled": True, **({"interim": True} if interim else {})}, drop=("interim", "reopened"))

        async with self._lock(iid):
            await self._strays(iid)             # a copy sent and never recorded keeps no buttons past the close
            now = datetime.now(timezone.utc)
            n = await self._every_copy(iid, draw)
            if note and not interim and str(iid).isdigit() and (closed or self.words.closed_now(int(iid))):
                # the close's own line in its story (notice.close_step), whoever settled it: the desk, the Cockpit
                from .notice import close_step
                close_step(self.state, int(iid), layout.fill_time(note, now, self.tz),
                           {k: layout.fill_time(v, now, self.tz) for k, v in (note_in or {}).items() if isinstance(v, str)})
            return n

    async def _finish(self, iid: int | str, note: str, note_in: dict | None) -> int:
        """`close` with `final`: the incident's last word (see there). Returns how many chats show it now."""
        from .closed_already import close_said
        from .notice import CLEARED_STAGE, note_step
        if not note:
            return 0

        def draw(chat: int, rec: dict, p: dict, now: datetime) -> Shown:
            q = layout.changed(p, status=layout.fill_time(pick(note, note_in, self._lang(chat)), now, self.tz))
            if note_in:
                q["said"] = layout.note_said(note, note_in, now, self.tz)
            return Shown(q, marks={"settled": True, "finished": True})              # "(closed)", its story listed

        async with self._lock(iid):
            chats = self.state.incident_chats(iid)
            held = self.state.incident_card(iid) or {}
            shown = [layout.of(rec) for _c, rec in chats if not rec.get("finished")] if chats else \
                [held.get("parts") or {}] if not (held.get("marks") or {}).get("finished") else []
            if not any(shown):
                return 0
            # where it stood, kept in its story in every language its close was said in (closed_already.close_said)
            said = next((s for q in shown if (s := close_said(q))), None)
            stood = (said or {}).get("status") or (shown[0].get("status") or "")
            if stood.strip() and str(iid).isdigit():
                note_step(self.state, int(iid), CLEARED_STAGE, stood.strip(), (said or {}).get("status_in"))
            return await self._every_copy(iid, draw, which=lambda _chat, rec: not rec.get("finished"))

    async def after_close(self, iid: int | str, words: str, words_in: dict | None = None, only=None) -> int:
        """Incident `iid`, closed already, said more on the villa's side (closed_already.py): every copy (`only`: those of
        these chats) keeps the close it shows, word for word in its chat's language, and says `words` after it
        ("{time}": the villa's time now; `words_in`: its other languages) — "Not a problem at 18:25 (Owner in
        VESTA). Cleared at 20:12." — edited in place, quietly (an edit rings nobody). The tablet's card with it: told
        by the copies, else (no copy changed) itself. Returns how many chats show it now."""
        from .closed_already import after
        async with self._lock(iid):
            return await self._every_copy(
                iid, lambda chat, _rec, p, now: Shown(after(p, words, words_in, self._lang(chat), now, self.tz)),
                which=lambda chat, rec: bool(rec.get("mid")) and not rec.get("gone") and (
                    only is None or chat in only or chat == CARD),                  # the tablet's card always
                card=NONE_DRAWN)

    def card_parts(self, iid: int | str) -> dict | None:
        """What incident `iid`'s card on the tablet shows, as parts (everyone's); None without one."""
        return (self.state.incident_card(iid) or {}).get("parts")

    def holds(self, iid: int | str, chat: int, mid: int) -> bool:
        """Does `chat` hold a live card of incident `iid` other than message `mid`?"""
        rec = self.state.incident_message(iid, chat)
        return bool(rec and rec.get("mid") and not rec.get("gone") and int(rec["mid"]) != int(mid))

    async def leaves_card(self, iid: int | str, chat: int, mid: int, look: bool = False) -> bool:
        """The villa's own message `mid` in `chat` about incident `iid` (closed already, or only blinking) never replaces the chat's card:
        it goes (`_retire`), remembered as replaced so it is never taken over. False when the chat holds no live card of
        it (`holds`: the caller takes `mid` over as its card there).

        ⚠️ `look`: IS THE CARD STILL THERE? (review, 2026-12-31): deleted in its chat by a person, then its device
        blinked, and the villa's message went too: the open alert had no message left. The card is shown again as it is
        (Telegram changes nothing); told it is gone, it is recorded so."""
        async with self._lock(iid):
            if not self.holds(iid, chat, mid):
                return False
            rec = self.state.incident_message(iid, chat)
            if look and self.edit and rec.get("text") and rec["mid"] != UNSENT_MID:
                kb = rec.get("kb") if rec.get("buttons") and not rec.get("settled") else None
                said = await (self.edit(chat, rec["mid"], rec["text"], kb) if kb else self.edit(chat, rec["mid"], rec["text"]))
                if said is GONE:
                    log.info("%s in chat %s: message %s is no longer there", iid, chat, rec["mid"])
                    self.state.set_incident_message(iid, chat, {**rec, "gone": True})
                    return False
            gone = await self._retire(iid, chat, mid)
            log.info("%s in chat %s: the villa's message %s %s, its card %s kept", iid, chat, mid,
                     "deleted" if gone else "now a pointer" if self.edit else "kept", rec["mid"])
            replaced = [*(rec.get("replaced") or []), int(mid)][-REPLACED_KEPT:]
            self.state.set_incident_message(iid, chat, {**rec, "replaced": replaced})
            return True

    async def restate(self, iid: int | str, note: str, note_in: dict | None = None,
                      keyboard: Callable[[int], dict | None] | None = None) -> int:
        """Every copy of incident `iid` shows `note` as where it stands, WITHOUT settling: the incident is open and ends
        as any does (its close still says how). For an alert someone took on as a ticket, in the VESTA Kiosk or on
        Telegram (owner, 2026-10-15). `keyboard(chat)`: the buttons each copy keeps now (alert_buttons.AlertButtons.still:
        owner, 2026-11-05, Done and Need help stay once taken on), none: its buttons go. `note_in`: the same in other
        languages ({code: text}), each chat showing the one it reads, kept as `close` keeps it so a copy another chat
        gets later says its own (architecture review O); a kiosk_words.Words `note` brings its own (`langs`). Returns how
        many chats show it now.

        ⚠️ THE THREAD RECORDS ITS OWN "TAKEN" STEP (architecture review round 16): app glued it on after the call
        (thread.restate, then note_step) while `_finish` records its CLEARED itself — two ways to put a step in the
        story, and a second caller of restate would have left it out. It is recorded AFTER the copies are drawn: listed in
        every later "Status:" (its close included), never twice beside the status saying it now."""
        from .notice import TAKEN_STAGE, note_step
        if note_in is None:
            note_in = getattr(note, "langs", None) or None

        def draw(chat: int, _rec: dict, p: dict, now: datetime) -> Shown:
            q = layout.changed(p, status=layout.fill_time(pick(note, note_in, self._lang(chat)), now, self.tz))
            if note_in:
                q["said"] = layout.note_said(note, note_in, now, self.tz)
            kb = keyboard(chat) if keyboard else None
            return Shown(q, marks={"settled": False, "buttons": bool(kb)}, drop=("interim", "kb"), keyboard=kb)

        async with self._lock(iid):
            # a press's receipt (`interim`: its buttons gone at once) is replaced by what the press did
            n = await self._every_copy(iid, draw, which=lambda _chat, rec: bool(rec.get("mid")) and not (
                rec.get("settled") and not rec.get("interim")))
            if str(iid).isdigit():
                note_step(self.state, int(iid), TAKEN_STAGE, str(note), note_in)
            return n

    async def unsettle(self, iid: int | str, note: str, keyboard: Callable[[int], dict | None]) -> int:
        """A press that could not be carried out: every copy its receipt settled (`interim`) shows `note` (why, and what
        to do instead) with its buttons back (`keyboard(chat)`), as before the press — nothing half done (owner,
        2026-11-05: Open Ticket on Telegram with the VESTA Kiosk unreachable). Returns how many chats show it now."""
        def draw(chat: int, _rec: dict, p: dict, _now: datetime) -> Shown:
            kb = keyboard(chat)
            return Shown(layout.changed(p, status=note), marks={"settled": False, "buttons": bool(kb)},
                         drop=("interim", "kb"), keyboard=kb)

        async with self._lock(iid):
            return await self._every_copy(iid, draw, which=lambda _chat, rec: bool(rec.get("mid")) and bool(
                rec.get("settled") and rec.get("interim")))

    def _own_words(self, iid: int | str, chat: int, p: dict) -> dict:
        """A redrawn copy's alert words in the language its heading now reads (translation.Translations.draw): kept,
        drawn; not yet, English now and translated afterwards.

        ⚠️ A CLOSE DRAWS THE WORDS TOO (owner, 2026-10-24: the group switched from Indonesian to Chinese; #80's close read
        its Status in Chinese over the alert's words in English). The heading and Status were redrawn in the chat's
        language now, the words kept the copy's old drawing — another language's, so shown in English — and nothing
        asked for the new one. Only sync drew them."""
        return self._translate(iid, chat, p)

    def _lang(self, chat: int) -> str:
        """The language chat `chat` reads (`language`); English without it."""
        return self.words.lang(chat)

    def _head_now(self, iid: int | str, chat: int, head: str) -> str:
        """A copy's heading when its status is replaced: drawn again as the incident stands (reheading), else its title
        brought up to date (retitle) — a message about no incident keeps its own."""
        whole = self.words.heading(chat, int(iid)) if str(iid).isdigit() and head else None
        return whole or self.words.retitle(iid, head, chat)

    async def sync(self, iid: int | str, parts: dict, skip=(), keyboard=None, head_for=None, only=None) -> int:
        """Every copy of incident `iid` outside `skip` (the chats just sent it) that the change is meant for
        (`only(chat)`; none: every copy) shows `parts` too — the same title, "To:" and status, in the chat's language,
        edited quietly (an edit makes no sound) (owner, 2026-10-11: "this should be exactly the same, since we are
        speaking about the same incident"). A copy still asked to answer keeps its buttons (`keyboard(chat)`). Returns
        how many changed.

        ⚠️ ONLY THE CHATS IT IS MEANT FOR (owner, 2026-11-20, live #201, reversing 2026-11-07 #146-P2 "every copy at every
        change"): the owner's group, joined at the escalation, was edited at every still-there alert to the facility
        manager, its bottom line "Still-there alert sent 11:29 (to: FM)". A copy left out stays as it was; one settled
        while the alert opens again is marked `reopened`, so its close still reaches it (`close`)."""
        def draw(chat: int, rec: dict, own: dict, _now: datetime) -> Shown | None:
            # a press's receipt (`interim`) is replaced by what the press did, whichever chat that was meant for
            if only is not None and not rec.get("interim") and not only(chat):
                if rec.get("settled") and keyboard is not None and not rec.get("reopened"):
                    return Shown(marks={"reopened": True}, show=False)
                return None
            p = {**parts, "limit": own.get("limit")}
            # this chat's heading and this step's bottom line, in its own language (notice.Notices.redrawn)
            p = self.words.redrawn(chat, iid, p, head_for(chat, parts.get("said")) if head_for else None)
            # ⚠️ ITS OWN WORDS, NEVER THE ENGLISH BACK (owner, 2026-10-23): `parts` are another chat's copy — its
            # translation, if any, is that chat's; this one draws its own
            p = self._translate(iid, chat, p)
            if _same(p, rec):
                return None
            # ⚠️ OPEN AGAIN, EVERY COPY ASKS AGAIN (owner, 2026-11-07, live #146-P2): the owner's group copy, settled at
            # the all-clear, stayed settled through the return, so the Done in the Cockpit never reached it
            again = {"settled": False, "buttons": True} if rec.get("settled") and keyboard is not None else {}
            live = {**rec, **again}.get("buttons") and not {**rec, **again}.get("settled")
            return Shown(p, marks=again, keyboard=keyboard(chat) if live and keyboard else None, redraw=False)

        async with self._lock(iid):
            return await self._every_copy(iid, draw, which=lambda chat, rec: chat not in skip and bool(rec.get("mid")),
                                          card=None)

    async def refold(self, iid: int | str) -> int:
        """Incident `iid`'s story listed a step once per repeat (an engine before 0.6.447): it is ONE line, counted
        (words.refold: the history folded), and the tablet's card, which tells the story, is told again. No Telegram
        copy changes: each shows its one bottom line. Returns 1 when the story was folded, else 0."""
        async with self._lock(iid):
            if not self.words.refold(int(iid)):
                return 0
            self.retell(iid)
            return 1

    async def reheaded(self, iid: int | str, heads: dict, body: str | None = None,
                       keyboard: Callable[[int], dict | None] | None = None) -> int:
        """Every copy of incident `iid` shows the heading `heads` gives its chat ({chat: heading}: notice.Notices.observe,
        a visit's story as it stands) and, when given, the alert's new `body` — quietly, an edit, its buttons and bottom
        line kept; the tablet's card with it, its story as the incident's now even when no copy changed (`_every_copy`). `keyboard(chat)`: the buttons a copy still answering shows now (a visit's
        siren question come or gone: alert_buttons.AlertButtons), drawn again. Returns how many changed."""
        async with self._lock(iid):
            return await self._reheaded(iid, heads, body, keyboard)

    async def _reheaded(self, iid: int | str, heads: dict, body: str | None = None, keyboard=None) -> int:
        def draw(chat: int, rec: dict, p: dict, _now: datetime) -> Shown | None:
            p = {**p, "head": heads[chat]}
            if body is not None and body != p.get("body"):
                p = self._own_words(iid, chat, layout.changed(p, body=body))
            kb = rec.get("kb") if rec.get("buttons") and not rec.get("settled") else None
            marks = {}
            if keyboard is not None and kb is not None:
                kb = keyboard(chat)
                marks = {"kb": kb} if kb else {"buttons": False, "kb": None}
            if _same(p, rec) and kb == rec.get("kb"):
                return None
            return Shown(p, marks=marks, redraw=False)

        return await self._every_copy(iid, draw, which=lambda chat, rec: chat in heads and bool(rec.get("mid")),
                                      card=None)

    async def rebuttoned(self, iid: int | str, keyboard: Callable[[int], dict | None]) -> int:
        """Every copy of incident `iid` still answering shows the buttons `keyboard(chat)` gives now, where they changed
        since it was drawn (a new version's icons, at its start: owner, 2026-12-31) — an edit, so no sound, its words
        and picture kept. None given: the copy is left as it is. Returns how many changed."""
        def draw(chat: int, rec: dict, p: dict, _now: datetime) -> Shown | None:
            kb = keyboard(chat) if rec.get("buttons") and not rec.get("settled") else None
            return Shown(p, marks={"kb": kb}, keyboard=kb, redraw=False) if kb and kb != rec.get("kb") else None

        async with self._lock(iid):
            return await self._every_copy(iid, draw, which=lambda _chat, rec: bool(rec.get("mid")), card=None)

    async def restep(self, iid: int | str, chat: int, parts: dict, keyboard: dict | None = None) -> int | None:
        """Incident `iid`'s copy in `chat` shows `parts` now — a step that does not ring (`deliver`), edited in
        place, its picture kept — with `keyboard` (none: its buttons go), open again. Its message id; None when the chat
        holds no live copy (none, or deleted there): the caller sends one.

        ⚠️ A QUIET STEP IS AN EDIT (owner, 2026-11-08, live #154 at 09:35): "Escalation sent 09:35 … (to: Owner)" sent the
        visit's card again in the owner's group, which had it from the start — a text message, its picture lost."""
        async with self._lock(iid):
            rec = self.state.incident_message(iid, chat)
            if not rec or not rec.get("mid") or rec.get("gone") or self.edit is None:
                return None
            p = {**parts, "limit": layout.of(rec).get("limit") or parts.get("limit")}
            kept = {k: v for k, v in rec.items() if k not in ("interim", "kb", "finished")}
            ok = await self._show(iid, chat, {**kept, "settled": False, "buttons": bool(keyboard)}, p, keyboard=keyboard)
            if not ok and (self.state.incident_message(iid, chat) or {}).get("gone"):
                return None
            return int(rec["mid"])

    async def resend(self, iid: int | str, chat: int, sheet: tuple[bytes, str] | None = None,
                     keyboard: Callable[[int], dict | None] | None = None, head: str | None = None,
                     like: int | None = None) -> bool:
        """Incident `iid`'s copy in `chat` sent again as a new message — it rings, always — with the visit's
        sheet (`sheet`: jpeg, fingerprint: visit.Visits.sheet), its heading `head` when given and the buttons
        `keyboard(chat)` gives it; the older one goes (`_post`). Only a copy still answering. A chat that holds no copy
        gets chat `like`'s (`head`: its own heading), still answering. False when it was not sent."""
        import base64
        from vesta_shared.messaging import telegram_caption_chars, telegram_message_chars
        async with self._lock(iid):
            rec = self.state.incident_message(iid, chat)
            if (not rec or not rec.get("mid")) and like is not None:
                rec = self.state.incident_message(iid, like)
            if not rec or not rec.get("mid") or rec.get("settled") or not rec.get("buttons") or self.edit is None:
                return False            # nothing to send again, or Telegram off
            kb = (keyboard(chat) if keyboard else None) or rec.get("kb")
            p = {**layout.of(rec), **({"head": head} if head else {}),
                 "limit": telegram_caption_chars() if sheet else telegram_message_chars()}
            mid = await self._send(iid, chat, layout.render(p), p, keyboard=kb, sheet=sheet[1] if sheet else None,
                                   **({"photo": (base64.b64encode(sheet[0]).decode(), "image/jpeg")} if sheet else {}))
            if not mid:
                if mid is FAILED and not (self.state.incident_message(iid, chat) or {}).get("mid"):
                    # a chat holding no card: owed as any copy (`_owe`), its buttons with it, ringing — one holding a
                    # card has the question put on it instead (visit.Visits.offered: reheaded)
                    self._owe(iid, chat, p, kb, rings=True)
                return False
            await self._post(iid, chat, mid, p, buttons=bool(kb), keyboard=kb, sheet=sheet[1] if sheet else None)
            return True

    async def picture(self, iid: int | str, sheet: tuple[bytes, str],
                      keyboard: Callable[[int], dict | None] | None = None) -> int:
        """Every copy of incident `iid` carries the visit's sheet (`sheet`: jpeg, fingerprint: visit.Visits.sheet), its
        caption drawn again within a caption's limit and its buttons kept — replaced in place, no sound; a copy that is
        a text message (Telegram gives no text message a picture) sent again as a photo, which replaces it (`_post`),
        without a sound: a picture given again is no news. Returns how many copies carry it now."""
        import base64
        from vesta_shared.messaging import telegram_caption_chars
        jpeg, made = sheet
        async with self._lock(iid):
            n = 0
            for chat, rec in self.state.incident_chats(iid):
                if not rec.get("mid") or rec.get("gone") or rec.get("sheet") == made:
                    continue            # no copy there (or one owed: sent as text, the next picture reaches it), or gone
                p = {**layout.of(rec), "limit": telegram_caption_chars()}
                text = layout.render(p)
                live = rec.get("buttons") and not rec.get("settled")
                kb = ((keyboard(chat) if keyboard else None) or rec.get("kb")) if live else None
                said = await self.media(chat, rec["mid"], jpeg, text, kb) if self.media else REFUSED
                if said is GONE:
                    # ⚠️ DELETED IN ITS CHAT, MARKED AT ONCE (architecture review 2026-12-14, item 1): it was tried again
                    # at every new photo of the visit
                    log.info("%s in chat %s: message %s is no longer there", iid, chat, rec["mid"])
                    self.state.set_incident_message(iid, chat, {**rec, "gone": True})
                elif said:
                    # the buttons it shows now kept with it ("All photos" once a second photo came): a later edit
                    # that keeps the record's buttons never takes that row off
                    self.state.set_incident_message(iid, chat, {**rec, "parts": p, "text": text, "sheet": made,
                                                                **({"kb": kb} if kb else {})})
                    n += 1
                elif said == "not_media":
                    mid = await self._send(iid, chat, text, p, keyboard=kb, sheet=made,
                                           photo=(base64.b64encode(jpeg).decode(), "image/jpeg"),
                                           silent=True)
                    if mid:
                        await self._post(iid, chat, mid, p, buttons=bool(kb), keyboard=kb, sheet=made)
                        n += 1
            return n

    def held(self, iid: int | str, chat: int, mid: int) -> bool:
        """Does chat `chat` already hold a copy of incident `iid` — `mid` itself, a newer one, or one that replaced
        `mid`? Then `mid` is never taken over again."""
        rec = self.state.incident_message(iid, chat)
        return bool(rec) and (int(rec.get("mid") or 0) == int(mid) or int(mid) in (rec.get("replaced") or []))

    # ------------------------------------------------------------------ what a chat shows, asked
    # ⚠️ ASKED, NEVER READ FROM THE RECORD (architecture review, 2026-11-20): outcome, visit, the buttons and the
    # approvals each read the record's keys (mid, settled, buttons, replaced) themselves; its shape is this module's.
    def chats(self, iid: int | str) -> list[int]:
        """The chats that hold a copy of `iid` (one owed and never sent is in none yet: `_owe`)."""
        return [chat for chat, rec in self.state.incident_chats(iid) if rec.get("mid")]

    def card(self, iid: int | str, chat: int) -> int | None:
        """The message id of `iid`'s copy in `chat`; None when the chat holds none."""
        rec = self.state.incident_message(iid, chat)
        return int(rec["mid"]) if rec and rec.get("mid") else None

    def cards(self, iid: int | str) -> list[tuple[int, int]]:
        """(chat, message id) of every copy of `iid`."""
        return [(chat, int(rec["mid"])) for chat, rec in self.state.incident_chats(iid) if rec.get("mid")]

    def parts(self, iid: int | str, chat: int) -> dict | None:
        """What `iid`'s copy in `chat` shows, as parts (layout.of); None when the chat holds none."""
        rec = self.state.incident_message(iid, chat)
        return layout.of(rec) if rec else None

    def owes(self, iid: int | str, chat: int) -> bool:
        """Is a copy of `iid` owed in `chat` (`_owe`): Telegram did not take it for now, it goes at the next housekeeping?"""
        rec = self.state.incident_message(iid, chat) or {}
        return bool(rec.get("owed") and rec.get("unsent"))

    def received(self, iid: int | str, chat: int) -> bool:
        """Did `chat` receive `iid` — it holds its card, or one is owed there (on its way at the next housekeeping)?

        ⚠️ ONE ANSWER FOR EVERY REQUEST (review of item 1, 2026-12-14): an approval (approvals.Approvals.ask) and the
        siren's question on a visit's card (visit.Visits.offered → siren.py) ended "undelivered" when no chat held a
        card, while an owed copy carrying its buttons went later — each press answered "Never delivered." Received, it
        waits as pending; its expiry settles the thread, and a copy still owed is given up, never sent."""
        return self.card(iid, chat) is not None or self.owes(iid, chat)

    def settled(self, iid: int | str, chat: int) -> bool:
        """Is `iid`'s copy in `chat` answered already (its buttons gone)?"""
        return bool((self.state.incident_message(iid, chat) or {}).get("settled"))

    def settled_everywhere(self, iid: int | str) -> bool:
        """Is every copy of `iid` answered already — and is there one?"""
        copies = [rec for _chat, rec in self.state.incident_chats(iid) if rec.get("mid")]
        return bool(copies) and all(rec.get("settled") for rec in copies)

    def answering(self, iid: int | str) -> list[int]:
        """The chats whose copy of `iid` still asks to be answered (its buttons live), in chat order."""
        return [chat for chat, rec in self.state.incident_chats(iid)
                if rec.get("mid") and rec.get("buttons") and not rec.get("settled")]

    def replaced(self, iid: int | str, chat: int, mid: int) -> bool:
        """Was message `mid` a copy of `iid` in `chat` that a newer one replaced? Then it is never taken over again."""
        return int(mid) in ((self.state.incident_message(iid, chat) or {}).get("replaced") or [])

    async def translated(self, iid: int | str, chat: int, draw: Callable[[int | str, int, dict], dict]) -> bool:
        """The copy of `iid` in `chat` drawn again now that its words are known in its language (`draw`: its parts as
        the chat reads them — translation.Translations.apply), as it stands now, under the incident's lock: a copy
        redrawn, replaced or closed meanwhile is drawn from what it is now. Its buttons stay (`_show`). True when
        Telegram took the edit; a refused one keeps the English on the card (owed: tried again, catch_up)."""
        async with self._lock(iid):
            rec = self.state.incident_message(iid, chat)
            if not rec or not rec.get("mid"):
                return False
            p = draw(iid, chat, layout.of(rec))
            if _same(p, rec):
                return False
            return await self._show(iid, chat, rec, p, tell=False)           # the same step, in another language

    async def rewrite(self, iid: int | str, body: str) -> None:
        """Every copy of `iid` says `body` now in its middle part, its heading and status kept (an approved request whose
        device got there: "Opening …" becomes "Opened …")."""
        async with self._lock(iid):
            await self._every_copy(iid, lambda _chat, _rec, p, _now: Shown(layout.changed(p, body=body), redraw=False))

    async def _every_copy(self, iid: int | str, draw: Callable[[int, dict, dict, datetime], "Shown | None"], *,
                          which: Callable[[int, dict], bool] | None = None, card: str | None = NO_CHAT) -> int:
        """Under the incident's lock: every copy of incident `iid` this change is for (`which(chat, record)`; none:
        every one) shows it — `draw(chat, record, parts, now)` gives what the copy shows now (Shown), None leaves it as
        it is. The rest is done here, once for every change: its heading as the incident stands now and its alert words
        in its chat's language (Shown.redraw), its marks recorded, shown (`_show`: a copy Telegram refused is owed and
        tried again), and the tablet's card told ONCE, after every copy, from the last one drawn — drawn from the
        incident all the same (`tell`) — or, no copy drawn, told again as it was kept (`retell`: the incident's story
        may have a line no copy shows). `card`: when the
        tablet's card is the change's only copy, drawn as `draw(CARD, …)` from its own record — NO_CHAT: no chat holds
        the alert (Telegram off); NONE_DRAWN: no copy was drawn; None: never. Returns how many chats show it now.

        ⚠️ ONE ROUTINE FOR EVERY CHANGE (architecture review 2026-12-13, item 2): close, its watch's end, the end after a
        close, a take-on, an unsettled press, a step's quiet copies, a new heading and a new body each picked the copies
        their own way and repeated the rest; only the close and the end after a close reached the tablet's card when no
        chat held the alert, so with Telegram off "Ticket opened", the watch's "Closed on …" and the could-not-be-done
        note never reached it — and the card was told once per chat, drawn from whichever came last."""
        now = datetime.now(timezone.utc)
        chats = self.state.incident_chats(iid)
        n, last = 0, None
        for chat, rec in chats:
            if not rec.get("mid"):
                if not rec.get("unsent"):
                    continue
                rec = {**rec, "mid": UNSENT_MID}        # owed, never sent: changed as a copy, sent as it stands then
            if which is not None and not which(chat, rec):
                continue
            got = draw(chat, rec, layout.of(rec), now)
            if got is None:
                continue
            kept = {k: v for k, v in rec.items() if k not in got.drop} | dict(got.marks)
            if not got.show:
                self.state.set_incident_message(iid, chat, _stored(kept))
                continue
            p = self._own_words(iid, chat, {**got.parts, "head": self._head_now(iid, chat, got.parts.get("head") or "")}) \
                if got.redraw else got.parts
            n += await self._show(iid, chat, kept, p, keyboard=got.keyboard, tell=False)
            last = (p, _live_keyboard(kept, got.keyboard))
        held = self.state.incident_card(iid) if last is None and (
            card == NONE_DRAWN or (card == NO_CHAT and not [r for _c, r in chats if r.get("mid")])) else None
        if held is not None:
            # the tablet's card is the only copy: its record changes itself (a request only the tablet keeps — no
            # Telegram chat may approve it: approvals.ask — or every alert while Telegram is off)
            # ⚠️ ITS OWN MARKS, AS A CHAT'S COPY (review of item 2, 2026-12-13): drawn from a record with none, every
            # change's filter let it through — with Telegram off a take-on wrote "Ticket opened" over its close, and a
            # second watch's end drew it again. The card stands for a live copy (CARD_MID) carrying what it recorded
            rec = {**(held.get("marks") or {}), "mid": CARD_MID,
                   **({"kb": held["keyboard"], "buttons": True} if held.get("keyboard") else {})}
            got = draw(CARD, rec, held["parts"], now) if which is None or which(CARD, rec) else None
            if got is not None:
                kept = {k: v for k, v in rec.items() if k not in got.drop} | dict(got.marks)
                p = got.parts if got.parts is not None and got.show else held["parts"]
                if got.show and got.redraw and str(iid).isdigit():
                    # its heading as the incident stands now ("(closed)"): a visit that ended while VESTA was away is
                    # the tablet's card alone (owner's drill, 2026-11-07, #138), its close read as one there too
                    p = {**p, "head": self._head_now(iid, CARD, p.get("head") or "")}
                self.tell(iid, p, _live_keyboard(kept, got.keyboard) if got.show else held.get("keyboard"),
                          marks={k: v for k, v in kept.items() if k in CARD_MARKS and v})
                return n
        if last is not None:
            self.tell(iid, *last)
        elif str(iid).isdigit():
            # ⚠️ A LINE OF THE STORY NO COPY SHOWS (architecture review 2026-12-14, item 2): a copy kept the story's lines
            # in its heading, so a new line changed every copy and the card was told from one. A heading keeps none now:
            # the card, which tells them, is told again (an identical record is not pushed: KioskMessages.keep)
            self.retell(iid)
        return n

    async def _show(self, iid: int | str, chat: int, rec: dict, p: dict, keyboard: dict | None = None,
                    tell: bool = True) -> bool:
        """The copy in `chat` shows `p` now (its buttons gone). The record keeps `p` whatever Telegram said; a copy Telegram
        did not take is OWED and tried again by `catch_up`. `tell`: it is the incident's own latest step, so the tablet's
        record becomes `p` too — whatever Telegram said (the tablet is the second place, not the second try).

        ⚠️ RECORDED ONLY WHEN SHOWN (architecture review 21): a refused edit (a network blip) was recorded settled like
        a shown one and never tried again — one chat kept Done / Need help, "Already answered." at every press."""
        text = layout.render(p)
        # a copy that keeps its buttons keeps them through the edit, and through a retry (`catch_up`: its "kb")
        keyboard = _live_keyboard(rec, keyboard)
        if rec.get("mid") == UNSENT_MID:
            # owed and never sent (`_owe`): nothing to edit — it shows this when `catch_up` sends it
            rec = _stored(rec) | {"parts": p, "text": text, **({"kb": keyboard} if keyboard else {})}
            self.state.set_incident_message(iid, chat, rec)
            if tell:
                self.tell(iid, p, keyboard)
            return False
        # ⚠️ A STEP TELEGRAM DOES NOT SHOW IS STILL A STEP (owner, 2026-12-07: Telegram shows the latest line alone): a
        # step that only adds a line of the story leaves the text as it was — nothing to edit, but the record keeps the
        # step and the tablet's card, which tells every one, gets it. Compared with what the chat was last SHOWN (the
        # record as stored: `rec` may carry its new buttons already)
        shown = self.state.incident_message(iid, chat) or {}
        same = (text == shown.get("text") and not shown.get("owed") and shown.get("mid") == rec.get("mid")
                and (keyboard or None) == ((shown.get("kb") if shown.get("buttons") and not shown.get("settled") else None)
                                           or None))
        said = True if same else await (self.edit(chat, rec["mid"], text, keyboard) if keyboard
                                        else self.edit(chat, rec["mid"], text)) if self.edit else False
        ok = bool(said)
        now = datetime.now(timezone.utc)
        since = rec.get("owed_since") or now.isoformat()
        rec = {k: v for k, v in rec.items() if k not in OWED_KEYS} | {"parts": p, "text": text}
        if keyboard:
            rec["kb"] = keyboard
        if said is GONE:
            # deleted in its chat: no retry can ever show it (it was tried again for two hours)
            log.info("%s in chat %s: message %s is no longer there", iid, chat, rec["mid"])
            rec["gone"] = True
        elif not ok:
            log.info("%s in chat %s: message %s not updated (%s)", iid, chat, rec["mid"],
                     "tried again later" if _owes(said) else f"Telegram answered {said}: not tried again")
        if (not ok and _owes(said)) or rec.get("unsent"):
            # a change not taken, or a copy still to send (`_owe`: this edit never replaces it — its sound is owed)
            rec |= {"owed": now - datetime.fromisoformat(since) < owed_for(), "owed_since": since}
            if not rec["owed"]:
                rec.pop("owed_since")   # given up: a later change starts its own two hours (architecture review 23)
                rec.pop("unsent", None)
                log.info("%s in chat %s: message %s given up", iid, chat, rec["mid"])
        self.state.set_incident_message(iid, chat, rec)
        if tell:
            self.tell(iid, p, keyboard)
        return ok

    async def catch_up(self) -> int:
        """Every copy Telegram did not take for now is tried again (housekeeping, every 30 seconds; for owed_for() — a
        message deleted in the chat can never be changed): a change edited again, a copy that did not go out sent as it
        stands now (`_send_owed`). Returns how many are shown now."""
        n = 0
        for iid, chat, _rec in self.state.incident_messages_owed():
            async with self._lock(iid):
                rec = self.state.incident_message(iid, chat)        # as it stands now, under its lock
                if rec and rec.get("owed") and rec.get("unsent"):
                    n += await self._send_owed(iid, chat, rec)
                    continue
                elif rec and rec.get("owed"):
                    n += await self._show(iid, chat, rec, layout.of(rec), tell=False)       # a retry, not a new step
        # a copy sent and never recorded (`sent`: a stop in between), whatever its incident's state, a closed one too
        for iid in {i for i, _chat, _mids in self.state.incidents_sent()}:
            async with self._lock(iid):
                await self._strays(iid)
        return n

    async def _send_owed(self, iid: int | str, chat: int, rec: dict) -> int:
        """Under the incident's lock: the copy of `iid` owed in `chat` (`_owe`) sent as it stands now — every change since
        drew it — with its sound when the step it missed rang, and made the chat's copy (`_post`: an older one goes). Not
        sent, and no longer owed: past owed_for(), settled meanwhile (an alert answered or closed is never brought back
        to a chat that never saw it), or Telegram refusing the chat or perhaps having taken it. 1 when it went."""
        sent = next((m for i, c, m in self.state.incidents_sent() if str(i) == str(iid) and int(c) == int(chat)), {})
        if any((str(iid), int(chat), m) in self._flying for m in sent):
            return 0                    # a copy of it on its way: its post makes it the card
        if kept := [m for m in sorted(sent) if sent[m]]:
            # ⚠️ ONE TELEGRAM TOOK BUT NOBODY RECORDED IS THE CARD (review of item 1): a stop between a send and its record
            # left a copy in the chat — sending the owed one too rang a second card
            m, was = kept[-1], sent[kept[-1]]
            log.info("%s in chat %s: message %s sent but never recorded is its copy there now: nothing owed", iid, chat, m)
            await self._post(iid, chat, m, was.get("parts") or {}, buttons=bool(was.get("buttons")),
                             keyboard=was.get("kb"), sheet=was.get("sheet"), tell=False)
            return 1
        settled = rec.get("settled") and not rec.get("interim")
        since = datetime.fromisoformat(rec.get("owed_since") or datetime.now(timezone.utc).isoformat())
        if settled or datetime.now(timezone.utc) - since >= owed_for():
            log.info("%s in chat %s: its copy that did not go out is given up (%s)", iid, chat,
                     "settled meanwhile" if settled else "not sent in time")
            self._unowe(iid, chat, rec, edit=bool(settled))
            return 0
        p = layout.of(rec)
        kb = _live_keyboard(rec, None)
        mid = await self._send(iid, chat, layout.render(p), p, keyboard=kb, retry=True,
                               **({} if rec["unsent"].get("rings") else {"silent": True}))
        if mid:
            log.info("%s in chat %s: its copy that did not go out is sent now (%s)", iid, chat, mid)
            await self._post(iid, chat, int(mid), p, buttons=bool(kb), keyboard=kb, tell=False)  # a retry, not a step
            return 1
        if mid is not FAILED:
            log.info("%s in chat %s: its copy that did not go out is given up (Telegram answered %s)", iid, chat, mid)
            self._unowe(iid, chat, rec, edit=True)
        return 0

    def _unowe(self, iid: int | str, chat: int, rec: dict, edit: bool) -> None:
        """The copy owed in `chat` is no longer sent: a chat with no copy loses the record; one holding an older copy
        keeps it, the change it shows owed as an edit when `edit` (a no-op for Telegram when it was shown)."""
        if not rec.get("mid"):
            self.state.drop_incident_message(iid, chat)
            return
        kept = {k: v for k, v in rec.items() if k not in ("unsent", *OWED_KEYS)}
        if edit:
            kept |= {k: rec[k] for k in ("owed", "owed_since") if k in rec}
        self.state.set_incident_message(iid, chat, kept)

    def shown(self, iid: int | str) -> dict[int, dict]:
        """What each chat shows of incident `iid`: {chat: {mid, parts, text, buttons, settled}}."""
        return dict(self.state.incident_chats(iid))
