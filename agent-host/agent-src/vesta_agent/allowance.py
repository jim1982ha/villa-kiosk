"""How much of the AI one person, one chat and one day may use: the answers and the approval requests counted over a
window, and what the AI has cost today.

⚠️ NO LIMIT BUT THE REPLY'S (security audit 2026-12-25, A1-6 and A2-5). Anyone the villa's lists name, and any member
of a listed group, could write message after message: each one an AI run up to the limit per reply, each able to post
another Approve request in every owner chat, and nothing added the runs up. Three brakes, each a setting of the Limits
tab, the owner's own use counted like anyone's:

    answers     one person, and one chat, in the window              app.Vesta.converse, a Continue pressed
    requests    one person, and one chat, in the window              actions.Actions.request (a person's own only)
    spending    every AI run of the villa's day, whoever started it   runner.run

⚠️ NEVER AN ALERT (agent-host/CLAUDE.md "Never in the critical path"). An alert is heard, filed and sent by code, with
no AI run; a request no person asked for (the siren's question on a visit, a job's) is never counted. Past the day's
spending the AI's own work stops as it does without credit: an alert card stays in English, a report is made from its
figures.

The counts are kept in memory: a restart starts them again, the day's spending is read from the run records.
"""
from __future__ import annotations

import threading
import time
from collections import deque
from datetime import datetime, timezone
from typing import Callable
from zoneinfo import ZoneInfo

from vesta_shared.agent_records import run_cost
from vesta_shared.limits import limit
from vesta_shared.press_words import has, press_answer
from vesta_shared.status_words import duration


def window_s() -> int:
    """The window the answers and the approval requests of a person or a chat are counted over, in seconds."""
    return 60 * limit("people.count_window_minutes", 60, unit="minutes", group="run", lo=1, hi=1440,
                      says="The window over which one person's or one chat's AI answers and approval requests are "
                           "counted.",
                      reached="An answer or a request older than this no longer counts.", told="")


def answers_per_person() -> int:
    return limit("chat.answers_per_person", 60, unit="answers in the window", group="run", lo=1, hi=10000,
                 says="AI answers one person may get within the window (people.count_window_minutes), in all their "
                      "chats, the owner included.",
                 reached="The person is told once when to ask again; their messages are not answered until then.",
                 told="person")


def answers_per_chat() -> int:
    return limit("chat.answers_per_chat", 120, unit="answers in the window", group="run", lo=1, hi=10000,
                 says="AI answers one chat may get within the window (people.count_window_minutes), whoever asks in "
                      "it.",
                 reached="The chat is told once when to ask again; its messages are not answered until then.",
                 told="person")


def requests_per_person() -> int:
    return limit("actions.requests_per_person", 20, unit="requests in the window", group="run", lo=1, hi=10000,
                 says="Approval requests one person may have sent within the window (people.count_window_minutes), "
                      "the owner included. A request no person asked for (an alert's, the siren's) is never counted.",
                 reached="No request is sent; the AI tells the person when to ask again.", told="person")


def requests_per_chat() -> int:
    return limit("actions.requests_per_chat", 40, unit="requests in the window", group="run", lo=1, hi=10000,
                 says="Approval requests asked from one chat within the window (people.count_window_minutes), whoever "
                      "asks in it.",
                 reached="No request is sent; the AI tells the person when to ask again.", told="person")


def daily_usd() -> float:
    """The most the AI may cost in one villa day, every run counted (answers, reports, translations, photo picks)."""
    return limit("ai.daily_spend_usd", 20, unit="US$", group="run", lo=1, hi=10000,
                 says="The most the AI may cost in one day (the villa's day), every AI run counted: answers, reports, "
                      "translations of alert cards.",
                 reached="No AI run starts until the next day: a person who asks reads why, the owner is told, a "
                         "report is made from its figures, an alert card stays in English. Alerts are sent as ever.",
                 told="person")


class Over:
    """A count that is full: whose (`whose`: "person" or "chat"), how many it holds (`most`), over which window
    (`window_s`) and in how many seconds one is free again (`wait_s`)."""

    def __init__(self, whose: str, most: int, window: int, wait_s: float):
        self.whose, self.most, self.window_s, self.wait_s = whose, most, window, max(1.0, wait_s)


class Pace:
    """One kind of thing counted per person and per chat over the window (the answers; the approval requests).
    `take(person, chat)`: one more goes if there is room (None), else the count that is full (Over) and nothing is
    counted. `give_back(person, chat)`: the one just taken did not go after all.

    ⚠️ "IS THERE ROOM" AND "TAKE IT" ARE ONE STEP (review of 2026-12-25): they were two calls with nothing held between
    them, and a request is made in a worker thread (tools: asyncio.to_thread), so two at once could both find room
    for the last one. One method, under one lock; no caller asks first and takes after."""

    def __init__(self, per_person: Callable[[], int], per_chat: Callable[[], int],
                 now: Callable[[], float] = time.monotonic):
        self._most = {"person": per_person, "chat": per_chat}
        self._at: dict[tuple[str, int], deque] = {}
        self._now = now
        self._told: set[tuple[str, int]] = set()
        self._lock = threading.Lock()

    def _kept(self, key: tuple[str, int], window: int) -> deque:
        at = self._at.setdefault(key, deque())
        while at and self._now() - at[0] >= window:
            at.popleft()
        if not at:
            self._at.pop(key, None)
        return at

    def _full(self, person: int | None, chat: int | None) -> Over | None:
        window = window_s()
        for whose, who in (("person", person), ("chat", chat)):
            if who is None:
                continue
            at, most = self._kept((whose, int(who)), window), int(self._most[whose]())
            if len(at) >= most:
                # the oldest of the newest `most`: when it leaves the window one more may go
                return Over(whose, most, window, window - (self._now() - at[-most]))
        return None

    def take(self, person: int | None, chat: int | None) -> Over | None:
        with self._lock:
            over = self._full(person, chat)
            if over is not None:
                return over
            for whose, who in (("person", person), ("chat", chat)):
                if who is not None:
                    self._at.setdefault((whose, int(who)), deque()).append(self._now())
                    self._told.discard((whose, int(who)))
            return None

    def give_back(self, person: int | None, chat: int | None) -> None:
        with self._lock:
            for whose, who in (("person", person), ("chat", chat)):
                at = self._at.get((whose, int(who))) if who is not None else None
                if at:
                    at.pop()

    def first_told(self, over: Over, person: int | None, chat: int | None) -> bool:
        """Is this the first refusal of `over`'s count since one last went (take)? A refusal is said once: a person who
        keeps writing gets no message per message (rules/RULES.md: a repeated problem is one line)."""
        key = (over.whose, int(person if over.whose == "person" else chat))
        with self._lock:
            if key in self._told:
                return False
            self._told.add(key)
            return True


def answers_said(over: Over, lang: str = "en") -> str:
    """What a person reads when the answers are full, in the chat's language: how many, in which window, when to ask
    again; every number the setting's own (press_words `answers_person`, `answers_chat`)."""
    kind = f"answers_{over.whose}"
    lang = lang if has(kind, lang) else "en"
    return press_answer(kind, lang, n=over.most, window=duration(over.window_s, lang), wait=duration(over.wait_s, lang))


def requests_said(over: Over, name: str) -> str:
    """What the AI is told when `name`'s approval request is not sent (actions.Actions.request), to say to them: as
    every refusal of a request, the AI's to pass on in the person's language."""
    whose = f"{name} has" if over.whose == "person" else "This chat has"
    one = "person" if over.whose == "person" else "chat"
    return (f"Refused: {whose} asked for {over.most} approvals in {duration(over.window_s)}, the most one {one} may "
            f"ask for. No request was sent. Tell them so, and that they can ask again in {duration(over.wait_s)}.")


def day_start(zone: str, now: datetime | None = None) -> datetime:
    """The villa day's first moment (midnight in `zone`), in UTC, as the agent's records are dated."""
    now = now or datetime.now(timezone.utc)
    try:
        tz = ZoneInfo(zone)
    except Exception:  # noqa: BLE001 — a zone the system does not know: the UTC day
        tz = timezone.utc
    return now.astimezone(tz).replace(hour=0, minute=0, second=0, microsecond=0).astimezone(timezone.utc)


def spent_today(state, zone: str, now: datetime | None = None) -> float:
    """What the AI's runs have cost since the villa day began, as the Costs tab counts each (agent_records.run_cost)."""
    return round(sum(run_cost(d) for d in state.runs_since(day_start(zone, now).isoformat())), 6)


def day_spent(state, zone: str, now: datetime | None = None) -> bool:
    """Has the AI reached the day's spending (ai.daily_spend_usd)? Then no run starts (runner.run)."""
    return spent_today(state, zone, now) >= float(daily_usd())
