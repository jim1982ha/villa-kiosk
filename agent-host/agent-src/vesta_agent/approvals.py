"""An approval request from start to end: asked, shown in every chat it is for, decided by a press, its device followed
until it gets there, expired when nobody answers — and what the AI is told of all that before it answers.

⚠️ ONE HOME (architecture review 19, 2026-10-10). The request's life was spread over seven modules (actions, outcome, app,
tools, incident_thread, state, the AI's prompt), and the day's defects all sat between them: a curtain still moving was
recorded "failed" while its message said "Opened" — and the AI then said it had failed; a follow-up lost at a restart
left "Opening…" for good; an expired request kept its buttons for days; the AI saw only two hours of requests when one
may wait 24. Here one record (state.approvals, its status: pending → moving → done / failed, refused, expired) decides
what every copy says and what the AI is told. actions.py keeps the rules (may this be asked, may this person approve)
and the call to Home Assistant; incident_thread.py keeps the copies; layout.py how they read.
"""
from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timedelta, timezone
from typing import Awaitable, Callable

from vesta_shared.message_format import acted, audience, person
from vesta_shared.limits import limit
from vesta_shared.press_words import outcomes, press_answer

from . import background, layout
from .press import TABLET
from .notice import when
from .policy import Decision
from . import siren

log = logging.getLogger("vesta.approvals")

#: An approval request's title, above "To:" (message_format: the one layout of every message sent on its own).
TITLE = "Approval request"

#: A device still on its way after an approval (a curtain says "closed" until it has finished moving): looked at this
#: often, for this long; then the request says done or not done. A restart takes it up again (resume).
FOLLOW_EVERY_S = 5


def follow_for_s() -> float:
    return limit("actions.follow_seconds", 90, unit="seconds", group="run", lo=10, hi=900,
                 says="Monitoring period after an approved action, until the device reaches the requested state.",
                 reached="The request is closed as completed or not completed, based on the device state.", told="person")


def decided_for() -> timedelta:
    """How far back the AI is told of decided requests (the waiting ones, whatever their age, until they expire)."""
    return timedelta(hours=limit("ai.decided_requests_hours", 2, unit="hours", group="ai", lo=1, hi=168,
                                 says="Period of completed approval requests provided to the AI.",
                                 reached="Earlier requests are not provided.", told=""))

#: What a decided request says under its line: what, when, then who — written by message_format.acted, as a pressed
#: button's line and the Cockpit's steps are (one writer, architecture review 2026-10-19); the tail is each state's own.
_APPROVED = acted("Approved", "{time}", "{by}") + "."
#: ⚠️ ONE TABLE OF A REQUEST'S STATES (architecture review 20, 21): their words were written in four places and "failed"
#: meant three things — the villa's rules refused it at the press (nothing tried), Home Assistant refused it, or the device
#: never got there — told to the AI as "failed by JM"; then the notes under the request were still written in actions.py
#: and here, twice each. state → (what the AI is told, after "by <name> on <time>"; the press's toast when it comes after
#: this state, its situation in press_words (each chat's language); the note every copy shows under its line — `note()`,
#: its other languages press_words.OUTCOMES).
STATES: dict[str, tuple[str, str, str]] = {
    # ⚠️ IN THE PAGE'S OWN WORDS (owner, 2026-10-29: "more user friendly"): "the buttons work for", as Allowed actions
    # names the setting ("Approve buttons work for")
    "pending": ("waiting for approval", "still_waiting",
                "Waiting for {who} to approve: the buttons work for {minutes}min from {time}."),
    "approved": ("approved, its result not recorded yet", "already_approved", _APPROVED),
    "moving": ("approved; the device was still on its way", "already_moving", _APPROVED),
    "done": ("approved, and done", "already_done", _APPROVED),
    "failed": ("approved, but it did not happen", "already_failed", _APPROVED),
    "blocked": ("pressed, but the agent's rules no longer allowed it: nothing was tried", "no_longer",
                "No longer allowed: {why}."),
    "refused": ("refused", "already_refused", acted("Refused", "{time}", "{by}") + ". Nothing was done."),
    "expired": ("expired: nobody answered in time", "expired", acted("Expired", "{time}") + ": nothing was done."),
    # asked only while the villa was empty (the siren's gate), someone in it before anyone approved (owner's Telegram,
    # 2026-10-31: the owner coming home was asked to sound the siren on themselves)
    "withdrawn": ("withdrawn: someone came home, nothing was done", "withdrawn",
                  acted("Withdrawn", "{time}") + ": someone came home. Nothing was done."),
    "unknown": ("approved; the agent restarted before it could see the result", "already_approved", _APPROVED),
    # nobody received it (architecture review 21): never "waiting" — no chat had its buttons
    "undelivered": ("never delivered: no chat received it, nothing is waiting", "undelivered", ""),
}


def note(state: str, by: str = "", why: str = "", time: str = "{time}", who: str = "", minutes="") -> str:
    """What every copy of a request says under its line once it is in `state`, in English ("{time}": now, filled when
    shown); `who` and `minutes`: a pending request's — who may approve it, how long it waits (the request's own words
    were written in actions.py beside this table until architecture review round 3, 2026-10-19). Its other languages:
    `note_in`; both together for a close: `closing`."""
    return STATES[state][2].format(by=person(by) or "someone", why=why or "the agent's rules changed", time=time,
                                   who=who or "someone", minutes=minutes)


def note_in(state: str, by: str = "", time: str = "{time}") -> dict[str, str]:
    """`note` in every other language that has words for it ({code: text}): each chat's copy reads its own, a language
    without them the whole line in English (press_words.outcome)."""
    return outcomes(state, time, by)


def closing(state: str, by: str = "", why: str = "", time: str = "{time}") -> dict:
    """What a request's copies say once it is in `state`, as IncidentThread.close takes it: {note, note_in}.
    ⚠️ EVERY CLOSE OF A REQUEST (review of item 4, 2026-12-14): a French chat read "Refusé le …" after a press but
    "Expired on …" after an expiry, a restart or a withdrawal — those closes passed the English note alone."""
    return {"note": note(state, by, why, time=time), "note_in": note_in(state, by, time) or None}


def toast(state: str, lang: str = "en") -> str:
    """The press's answer when the request is already in `state`, in `lang`."""
    return press_answer(STATES[state][1], lang) if state in STATES else f"Already {state}."


def approval_thread(approval_id: str) -> str:
    """The thread of an approval request: its copies in every chat it was sent to, settled together by a press, as an
    incident's are (owner, 2026-10-10: one mechanism for every message that has copies in several chats)."""
    return f"approval-{approval_id}"


class Approvals:
    def __init__(self, *, state, policy: Callable, actions, thread, post: Callable[..., Awaitable], timezone_name: str,
                 safe: Callable[[Awaitable], Awaitable], edit: Callable[..., Awaitable] | None = None,
                 tablet_keeps: Callable[[], bool] = lambda: False, visits=None):
        self.state, self.policy, self.actions, self.thread = state, policy, actions, thread
        self.post = post                # posting.Poster.post: the one way a message is put in a chat
        self.visits = visits            # visit.Visits: a visit's siren request told as a line of its story
        self.edit = edit                # delivery.Delivery.edit: the asker's answer, told each step (answered)
        self.tablet_keeps = tablet_keeps  # a Kiosk keeps VESTA's messages: a request may wait there (ask)
        self.tz, self._safe = timezone_name, safe
        # a request "approved" before this moment, still without its outcome, was cut by a stop (resume)
        self.started = datetime.now(timezone.utc)

    # ------------------------------------------------------------------ asked and shown
    async def ask(self, msg, head: str = "", origin=None) -> int:
        """An approval request (actions.request's Outgoing) in every chat it is for, each copy one message of the same
        thread: a press in one settles them all. `head`: why it is asked (the intrusion), kept when the body changes.
        Returns how many chats have it. A visit's siren question is never one: it is on the visit's card
        (visit.Visits.offered).

        ⚠️ NONE IS "UNDELIVERED", NEVER "WAITING" (architecture review 21): recorded pending before the sends, a request
        no chat received was told to the AI as waiting until it expired — "it is waiting for your approval", no button
        anywhere.

        ⚠️ THE ALERTS' MECHANISM, NOT A SECOND ONE (owner, 2026-10-10): its copies are kept and settled as an incident's
        are (incident_thread.py), under the heading every message of the agent's carries — in the asking chat too."""
        n = 0
        # whom it is shared with, when either role may approve it (the tablet's requests go to both roles' chats): its
        # last line names them (message_format.shared_with)
        lists = self.policy().roster
        whom = {msg.to} if msg.to else {r for r in ("owner", "fm") if set(msg.chats) & set(lists.chats_for(r))}
        for chat in msg.chats:
            # ⚠️ OWED IS ON ITS WAY (review of item 1, 2026-12-14): a copy Telegram did not take for now is sent at the
            # next housekeeping (IncidentThread.received) — ended "undelivered" here, it arrived later with buttons that
            # answered "Never delivered." It waits as any request; its expiry settles a copy still owed (never sent)
            if await self.post(chat, msg.text, status=msg.status, lead=head, roles={msg.to} if msg.to else (), also=whom, title=TITLE,
                               keyboard=msg.keyboard, thread=approval_thread(msg.approval_id), origin=origin) \
                    or self.thread.received(approval_thread(msg.approval_id), chat):
                n += 1
        if not msg.chats and self.tablet_keeps():
            # ⚠️ NO TELEGRAM CHAT MAY APPROVE IT, THE TABLET DOES (owner, 2026-10-29): kept for the tablet alone, with its
            # buttons, in the one layout (title, "To:", the action, where it stands) — pressed there, it is settled there
            roles = {msg.to} if msg.to else {"owner", "fm"}
            parts = layout.parts(body=msg.text, lead=head, head=layout.head(TITLE, audience(roles)),
                                 status=layout.fill_time(msg.status, datetime.now(timezone.utc), self.tz))
            self.thread.tell(approval_thread(msg.approval_id), parts, msg.keyboard)
        if not n and self.tablet_keeps():
            # the tablet keeps it with its buttons: none of its chats took it (Telegram off, or refusing — Poster.post told
            # the tablet then), or it has none — it waits there, pressable, until it expires
            n = 1
        if not n:
            self.state.undeliver_approval(msg.approval_id)
            log.warning("approval %s: no chat received it", msg.approval_id)
        return n

    # ⚠️ THE ASKER HEARS WHAT BECAME OF IT (owner, 2026-10-29: approved on Telegram, the light on, and the tablet's
    # conversation still said "It will switch on once you press Approve" — "a single message to merge both status is
    # enough"): a request shown in another chat than the one it was asked in (the tablet's conversation; a facility
    # manager's chat for an owner-only action) has its asker's answer rewritten in place at each step — approved,
    # done or not, refused, expired — as every copy of the request is.
    def answered(self, approval_ids, chat: int, mid: int | None, text: str) -> None:
        """The answer `mid` (its words `text`) told the asker in `chat` of these requests: kept for the ones not shown
        there, so each step rewrites it (_tell_asker)."""
        for aid in approval_ids:
            if mid and text and int(chat) not in self.thread.chats(approval_thread(aid)):
                self.state.keep_approval_answer(aid, chat, mid, text)

    async def _tell_asker(self, aid: str, body: str = "") -> None:
        """The asker's answer (answered) says where the request stands now, under its own words: one message. Forgotten
        once the request is settled."""
        told, ap = self.state.approval_answer(aid), self.state.approval(aid)
        if self.visits is not None:
            await self.visits.decided(aid, ap)          # a visit's siren: its story says what became of it
        if not told or not ap or self.edit is None or ap["status"] == "pending":
            return
        line = note(ap["status"], ap.get("decided_name") or "", time=self._at(ap["decided_at"])) if ap.get("decided_at") else ""
        said = " ".join(x for x in (line, (body or "").strip()) if x)
        await self.edit(told["chat"], told["mid"], layout.render(layout.parts(body=told["text"], status=said)))
        if ap["status"] not in ("approved", "moving"):
            self.state.drop_approval_answer(aid)

    def shown_in(self, approval_ids, chat: int) -> bool:
        """Is one of these requests shown in `chat`? Then it is the answer there (app._converse sends no other)."""
        return any(int(chat) in self.thread.chats(approval_thread(a)) for a in approval_ids)

    # ------------------------------------------------------------------ a press
    async def press(self, p) -> None:
        """Approve / Refuse pressed (app's Press): the person's rights and the rules are checked again (actions.decide),
        every copy says what was decided, by whom and when, and a device still moving is followed."""
        aid, yn = p.parts
        ap = self.state.approval(aid)
        key = approval_thread(aid)
        # ⚠️ ONE CHECK OF WHERE IT MAY BE PRESSED: a siren question on a visit's card (visit.Visits.offered) in the owner
        # chats it was asked in alone — never a message of its own to post or settle, the card says what became of it
        # (_tell_asker); any other request in the chat that asked it and those showing it. A tablet shows every request
        # it keeps, whoever's chat it was sent to (ticket 22 of "One inbox")
        on_card = self.visits.asked_in(aid) if self.visits is not None else None
        allowed = on_card if on_card is not None else (
            None if not ap else [ap["chat_id"], *self.thread.chats(key)])
        if allowed is not None and p.chat not in allowed and p.place != TABLET:
            self.state.log("press_refused", {"approval": aid, "by": p.presser, "reason": "button pressed from another chat"})
            return await p.toast(press_answer("other_chat", p.lang))
        out = await asyncio.to_thread(self.actions.decide, aid, p.presser, yn == "y", chat=p.chat,
                                      name=p.name, lang=p.lang)
        await p.toast(out["toast"])
        if not out.get("state"):
            return
        if p.mid and p.chat not in self.thread.chats(key) and on_card is None:
            # a request sent before 0.12.128 has no thread: the pressed message is its one copy
            from .layout import legacy
            await self.thread.own(key, p.chat, int(p.mid), legacy(p.words))
        await self.thread.close(key, body=out.get("body"), **closing(out["state"], out.get("by", ""), out.get("why", "")))
        await self._tell_asker(aid, out.get("body") or "")
        if out.get("follow"):
            self._watch(aid, out["follow"])

    # ------------------------------------------------------------------ a device still on its way
    def _watch(self, aid: str, decision: Decision) -> None:
        # cut at a stop: followed again at the next start (resume)
        background.run(self._safe(self._follow(aid, decision)), "approval follow")

    async def _follow(self, aid: str, decision: Decision) -> None:
        """Read the device again until it gets there (or follow_for_s() passes); then the record and every copy say the same
        thing: done, or not done."""
        waited = 0.0
        while waited < follow_for_s():
            await asyncio.sleep(FOLLOW_EVERY_S)
            waited += FOLLOW_EVERY_S
            body = await asyncio.to_thread(self.actions.recheck, decision)
            if body:
                return await self._settle(aid, "done", body)
        await self._settle(aid, "failed", await asyncio.to_thread(self.actions.recheck, decision, True))

    async def _settle(self, aid: str, status: str, body: str) -> None:
        # ⚠️ ONE VERDICT (architecture review 19): the record said "failed" at the first reading while the message,
        # rewritten later, said "Opened" — and the AI, reading the record, told the owner it had failed
        self.state.finish_approval(aid, status, {"ok": status == "done", "text": body})
        await self.thread.rewrite(approval_thread(aid), body)
        await self._tell_asker(aid, body)

    async def resume(self) -> None:
        """At start: a request still "moving" (its device was being followed when the agent stopped) is followed again —
        never left saying "Opening…" for good; one "approved" before this start with no outcome (the agent stopped while
        carrying it out) is ended by reading its device now, or said unknown (architecture review 20); one decided whose
        copies still carry their buttons says so in every chat.

        ⚠️ WHENEVER IT WAS APPROVED (architecture review 21): only a request approved more than 2 minutes before was
        ended — one approved in the seconds before an update came back 40 s later, under that limit, and nothing looks
        again: its buttons stayed for good. Before this start, no one can still be carrying it out."""
        for ap in self.state.approvals_in("moving"):
            self._watch(ap["id"], self._decision(ap))
        for ap in self.state.approvals_in("approved"):
            if ap.get("decided_at") and datetime.fromisoformat(ap["decided_at"]) < self.started:
                # its copies may still carry the buttons (the press stopped before them): who approved it, and what is
                # known now — the device in the state asked for is done, anything else is said unknown, never "failed"
                body = await asyncio.to_thread(self.actions.recheck, self._decision(ap))
                status = "done" if body else "unknown"
                said = body or "The agent restarted before it could see the result: check the device."
                self.state.finish_approval(ap["id"], status, {"ok": bool(body), "text": said})
                await self.thread.close(approval_thread(ap["id"]), body=said,
                                        **closing(status, ap.get("decided_name") or "", time=self._at(ap["decided_at"])))
                await self._tell_asker(ap["id"], said)
        # decided, but stopped before its copies said so (the press's own task cut by the stop): they say it now, their
        # buttons gone — a copy already settled is left as it is (IncidentThread.close)
        for ap in self.state.approvals_decided_since((self.started - timedelta(days=1)).isoformat()):
            if ap["status"] in ("approved", "moving", "undelivered") or not ap.get("decided_at"):
                continue
            key = approval_thread(ap["id"])
            if self.thread.answering(key):
                await self.thread.close(key, **closing(ap["status"], ap.get("decided_name") or "",
                                                       time=self._at(ap["decided_at"])))

    @staticmethod
    def _decision(ap: dict) -> Decision:
        a = ap["action"]
        return Decision(True, "", ap["required_role"], a.get("domain", ""), a.get("service", ""),
                        list(a.get("entity_ids") or []), dict(a.get("data") or {}))

    # ------------------------------------------------------------------ nobody answered
    async def expire(self, now: datetime | None = None) -> int:
        """Every request past its time that nobody answered says so, in every chat, and loses its buttons (before, only a
        press after the time did: a request kept "Waiting for approval" and its buttons for days). Only an expiry that was
        recorded is announced: a press that claimed the request first keeps its own outcome. A request asked only while
        the villa is empty (the siren's gate) is withdrawn the same way once someone is in it. Returns how many."""
        now = now or datetime.now(timezone.utc)
        n = 0
        pending = self.state.approvals_in("pending")
        # read once per pass, and only when such a request waits: the villa's sensor is not asked every 30 seconds
        read: list[bool] = []

        def occupied() -> bool:
            if not read:
                read.append(bool(self.actions.occupied()))
            return read[0]
        for ap in pending:
            if datetime.fromisoformat(ap["expires_at"]) <= now and self.state.expire_approval(ap["id"]):
                ended = "expired"
            elif siren.withdrawn_now(ap["action"], occupied) and self.state.withdraw_approval(ap["id"]):
                ended = "withdrawn"
            else:
                continue
            await self.thread.close(approval_thread(ap["id"]), **closing(ended))
            await self._tell_asker(ap["id"])
            n += 1
        return n

    async def withdraw(self, aid: str) -> bool:
        """Request `aid`, still waiting, withdrawn now — a visit someone came home to (visit.Visits.withdraw): every copy
        says so and loses its buttons, as when expire finds someone home. False when it no longer waited."""
        if not self.state.withdraw_approval(aid):
            return False
        await self.thread.close(approval_thread(aid), **closing("withdrawn"))
        await self._tell_asker(aid)
        return True

    # ------------------------------------------------------------------ what the AI is told
    def now(self, now: datetime | None = None) -> str:
        """The requests as they stand now, for the AI before it answers: every one still waiting, whatever its age, and
        those DECIDED in the last two hours, whenever they were asked — what became of each, by whom, when.

        ⚠️ NEVER FROM ITS MEMORY (owner, 2026-10-10): asked again for the curtain, the AI answered "Approval request already
        sent 22 min ago" — it remembered asking, never learnt it had been approved. A press goes to the agent, not to the
        conversation: the agent says what is waiting and what was decided (review 20: by the decision's time — a request
        asked three hours before and approved now was in neither list)."""
        now = now or datetime.now(timezone.utc)
        waiting = [a for a in self.state.approvals_in("pending") if datetime.fromisoformat(a["expires_at"]) > now]
        decided = self.state.approvals_decided_since((now - decided_for()).isoformat())[:limit(
            "ai.decided_requests_shown", 5, unit="requests", group="ai", lo=1, hi=100,
            says="Number of completed approval requests provided to the AI.",
            reached="Earlier requests are not provided.", told="")]
        lines = [f"- waiting: {a['action'].get('plain', '?')} (asked {self._at(a['created_at'])})" for a in waiting] \
            or ["- nothing is waiting for approval"]
        for a in decided:
            words = STATES.get(a["status"], (a["status"], ""))[0]
            who = [f"by {a['decided_name']}"] if a.get("decided_name") and a["status"] != "expired" else []
            when_ = [f"on {self._at(a['decided_at'])}"] if a.get("decided_at") else []
            lines.append(f"- {a['action'].get('plain', '?')} — {words} ({' '.join(who + when_)})")
        return ("[Requests for approval, checked just now; answer from this, never from memory. An action asked now is "
                "a new request: call ha_call_service for it, whatever was asked before]\n" + "\n".join(lines))

    def _at(self, iso: str) -> str:
        return when(datetime.fromisoformat(iso), self.tz)
