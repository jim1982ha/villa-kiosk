"""Telling the owner on Telegram that the VESTA Agent keeps standing still, and that it runs normally again.

⚠️ SLOW FOR DAYS, AND ONLY THE LOG KNEW (retro, 2026-12-23): every 5 minutes, and at each alert step, the Agent stood
still about 18 s; its log said it from 2026-12-21 at least, and the owner found out when the villa's system, hearing
nothing, sent a visit's photos itself as separate messages.

What is measured is the standstill itself: a task that asks to wake each second and sees how late it woke. A slow
answer from the villa's system, Telegram or VESTA stops nothing else, so it never counts. One standstill (a start, a
backup of the machine) is not news: they must keep coming for `agent.standstill_minutes`. An Agent stopped for good
says nothing here: the villa's system watches for that.
"""
from __future__ import annotations

import asyncio
import logging
import time
from datetime import datetime, timedelta, timezone
from typing import Awaitable, Callable

from vesta_shared.limits import limit
from vesta_shared.timeutil import lasting

from .kiosk_saves import since_words
from .routing import Routing

log = logging.getLogger("vesta")

#: When the owner was told of a run of standstills, until told it is over.
TOLD_OPEN = "standstill:told"


def standstill_s() -> float:
    return limit("agent.standstill_s", 10, unit="seconds", group="run", lo=2, hi=120,
                 says="How long the VESTA Agent must stand still, doing nothing else, for it to count.",
                 reached="It is noted in the log; the owner is told when it keeps happening.", told="")


def quiet_s() -> float:
    return 60 * limit("agent.standstill_quiet_minutes", 15, unit="minutes", group="run", lo=5, hi=1440,
                      says="How long the VESTA Agent must not stand still to be said to run normally again: longer than "
                           "a few of its regular checks, so that one fast check is not the end.",
                      reached="Its standstills are over; the owner is told, when told of them.", told="")


class Standstill:
    """⚠️ EVERY MOMENT HERE IS THE MACHINE'S OWN COUNT (time.monotonic), turned into the villa's time only in the words:
    a clock put forward an hour ended the run at once, and "is slow" came again half an hour later (review)."""

    def __init__(self, state, policy: Callable, carry_out: Callable[..., Awaitable], zone: str):
        self.state = state              # state.State: whether the owner was told, kept across a restart
        self.policy = policy            # () → Policy: whether the villa has an owner chat
        self.carry_out = carry_out      # outcome.Outcome.carry_out: the message, as every other the agent sends
        self.zone = zone
        self.first: float | None = None         # the run of standstills: its first, its last, its longest
        self.last: float | None = None
        self.longest = 0.0
        self.looking_since: float | None = None

    def _since(self, moment: float, at: float) -> str:
        now = datetime.now(timezone.utc)
        return since_words(now - timedelta(seconds=at - moment), now, self.zone)

    def woke(self, late_s: float, at: float | None = None) -> None:
        """The task that asks to wake each second woke `late_s` late."""
        at = time.monotonic() if at is None else at
        self.looking_since = at if self.looking_since is None else self.looking_since
        if late_s < standstill_s():
            return
        log.warning("The VESTA Agent stood still for %.0f s", late_s)
        if self.last is None or at - self.last > quiet_s():
            self.first, self.longest = at, 0.0
        self.last, self.longest = at, max(self.longest, late_s)

    async def check(self, at: float | None = None) -> None:
        """Standstills that keep coming for `agent.standstill_minutes`: told once; none for
        `agent.standstill_quiet_minutes` after it: told once. Nothing in a villa with no owner chat."""
        at = time.monotonic() if at is None else at
        after = limit("agent.standstill_minutes", 30, unit="minutes", group="run", lo=5, hi=1440,
                      says="How long the VESTA Agent may keep standing still before the owner is told on Telegram.",
                      reached="The owner is told once, and once again when it runs normally.", told="person")
        if not Routing(self.policy()).target("owner"):
            return
        told = self.state.get(TOLD_OPEN)
        going_on = self.last is not None and at - self.last <= quiet_s()
        if not told and going_on and self.last - self.first >= after * 60:
            self.state.put(TOLD_OPEN, datetime.now(timezone.utc).isoformat())
            await self.carry_out({"send": [{"to": "owner", "title": "The VESTA Agent is slow", "text": (
                f"Since {self._since(self.first, at)}, the VESTA Agent keeps standing still, for up to "
                f"{lasting(self.longest)} at a time. Messages can come late, and a visit's photos can come as "
                f"separate messages. Alerts still reach you. Report it if it goes on.")}]})
        elif told and not going_on:
            # quiet since the last one, or since the start when the agent was started again after it
            quiet = self.last if self.last is not None else self.looking_since
            if quiet is None or at - quiet <= quiet_s():
                return
            self.state.put(TOLD_OPEN, "")
            await self.carry_out({"send": [{"to": "owner", "title": "The VESTA Agent runs normally again",
                                            "text": f"The VESTA Agent has not stood still since "
                                                    f"{self._since(quiet, at)}."}]})

    async def watch(self, stop: asyncio.Event, every_s: float = 1.0) -> None:
        """Wakes every second until `stop`, and looks once a minute. ⚠️ ITS OWN TASK: no alert or press waits for it."""
        looked = time.monotonic()
        while not stop.is_set():
            asked = time.monotonic()
            try:
                await asyncio.wait_for(stop.wait(), timeout=every_s)
            except asyncio.TimeoutError:
                pass
            woke = time.monotonic()
            try:
                self.woke(woke - asked - every_s)
                if woke - looked >= 60:
                    looked = woke
                    await self.check()
            except Exception as e:  # noqa: BLE001 — the next minute looks again
                log.warning("The VESTA Agent's standstills could not be looked at (%s)", type(e).__name__)
