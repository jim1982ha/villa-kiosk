"""Telling the owner on Telegram that VESTA refuses the Agent's saves, and that it takes them again.

⚠️ REFUSED FOR HOURS, AND ONLY THE LOG KNEW (owner, 2026-12-16): VESTA answered 413 to every write of the
Facility record (its body cap, 1 MiB, under the record's own 4 MB); the Agent logged it every 18 s, alerts stayed
"(new)" on the tablet, and the owner found out from a stuck alert. A fault cannot carry this news (faults are what
fails), so it goes to the owner chat: once the saves have failed for `kiosk.refused_minutes`, and once when they work.

Only a refusal that stops EVERY save counts: VESTA not answering, refusing the Agent's key (401), its own error
(5xx), the record too large (413) or changing under every write (409). One record's content refused (400, 403: an
entity it does not know) stops that record alone, and the others still save.
"""
from __future__ import annotations

import asyncio
import logging
from datetime import datetime, timedelta, timezone
from typing import Awaitable, Callable
from zoneinfo import ZoneInfo

from vesta_shared.limits import limit

from .routing import Routing
from vesta_shared import timeutil

log = logging.getLogger("vesta.kiosk")

#: When the run of refusals the owner was told of began, until told the saves work again.
TOLD_OPEN = "kiosk_saves:told"
#: refusals of a write only: a read that works says nothing about them
WRITE_ONLY = (409, 413)


def stops_every_save(status: int | None) -> bool:
    return status is None or status == 401 or status >= 500 or status in WRITE_ONLY


def reason(status: int | None) -> str:
    """Why, in the owner's words."""
    if status is None:
        return "it does not answer"
    if status == 401:
        return "it no longer accepts the VESTA Agent's key"
    if status == 413:
        return "the facility record is too large for it"
    if status == 409:
        return "the facility record keeps changing under every save"
    return "it reports an error of its own"


def advice(status: int | None) -> str:
    """What the owner can do, by the reason: a restart cannot shrink a record."""
    if status in WRITE_ONLY:
        return "Report it: VESTA needs a fix."
    if status == 401:
        return "Check the VESTA Agent's key in the VESTA app's configuration, then report it."
    return "If it lasts, restart the VESTA app (Settings › Apps) and report it."


def since_words(first: datetime, now: datetime, zone: str) -> str:
    """When something began, in the villa's time: the hour, with its day when that is not today."""
    z = ZoneInfo(zone)
    a, b = first.astimezone(z), now.astimezone(z)
    return a.strftime("%H:%M") if a.date() == b.date() else a.strftime("%d/%m at %H:%M")


class SaveRun:
    """The run of refusals that stop every save (Kiosk._edit, Kiosk.held_tickets): its first and last, and the last
    one's status; ended by a write that lands, or by a read that works when no write was refused (VESTA answers
    and takes the key again).
    ⚠️ BY WHERE IT FAILED, NOT ITS STATUS (review, 2026-12-16): a write answered 500 or timing out after a read that
    worked was ended by that read at every try, and never reached the owner."""

    def __init__(self) -> None:
        self.first: datetime | None = None
        self.last: datetime | None = None
        self.status: int | None = None
        self.writes_refused = False
        self.landed: datetime | None = None

    def failed(self, status: int | None, now: datetime | None = None, write: bool = False) -> None:
        """`write`: the write itself failed (its read worked): a read that works says nothing about it."""
        if not stops_every_save(status):
            return
        now = now or datetime.now(timezone.utc)
        self.first, self.last, self.status = self.first or now, now, status
        self.writes_refused = self.writes_refused or write or status in WRITE_ONLY

    def read_ok(self, now: datetime | None = None) -> None:
        if self.first and not self.writes_refused:
            self.saved(now)

    def saved(self, now: datetime | None = None) -> None:
        self.first = self.last = self.status = None
        self.writes_refused = False
        self.landed = now or datetime.now(timezone.utc)


class SavesRefused:
    def __init__(self, run: SaveRun, state, policy: Callable, carry_out: Callable[..., Awaitable], zone: str):
        self.run = run                  # the Kiosk's SaveRun
        self.state = state              # state.State: the run the owner was told of, kept across a restart
        self.policy = policy            # () → Policy: whether the villa has an owner chat
        self.carry_out = carry_out      # outcome.Outcome.carry_out: the message, as every other the agent sends
        self.zone = zone

    async def check(self, now: datetime | None = None) -> None:
        """Still refused `kiosk.refused_minutes` after the first refusal: told once; working again after it: told
        once. Nothing in a villa with no owner chat."""
        now = now or datetime.now(timezone.utc)
        after = limit("kiosk.refused_minutes", 30, unit="minutes", group="run", lo=5, hi=1440,
                      says="How long VESTA may refuse every save of the VESTA Agent before the owner is told on "
                           "Telegram.",
                      reached="The owner is told once, and once again when the saves work.", told="person")
        r, told = self.run, self.state.get(TOLD_OPEN)
        if not Routing(self.policy()).target("owner"):
            return
        if r.first and not told and r.last - r.first >= timedelta(minutes=after):
            self.state.put(TOLD_OPEN, r.first.isoformat())
            log.warning("VESTA has refused every save since %s (%s): the owner is told", r.first.isoformat(),
                        r.status)
            await self.carry_out({"send": [{"to": "owner", "title": "VESTA refuses the VESTA Agent's saves",
                                            "text": (
                f"Since {since_words(r.first, now, self.zone)}, VESTA has refused every save the VESTA Agent makes: "
                f"{reason(r.status)}. Faults and alerts in VESTA are not brought up to date; Telegram alerts "
                f"are not affected. {advice(r.status)}")}]})
        elif told and not r.first and r.landed and r.landed >= datetime.fromisoformat(told):
            self.state.put(TOLD_OPEN, "")
            await self.carry_out({"send": [{"to": "owner", "title": "VESTA takes the VESTA Agent's saves again",
                                            "text": "VESTA takes the VESTA Agent's saves again: faults and "
                                                    "alerts there are brought up to date."}]})

    async def watch(self, stop: asyncio.Event) -> None:
        """Looks once a minute until `stop`."""
        while not stop.is_set():
            try:
                await self.check()
            except Exception as e:  # noqa: BLE001 — the next minute looks again
                log.warning("VESTA's refusals could not be looked at (%s)", type(e).__name__)
            try:
                await asyncio.wait_for(stop.wait(), timeout=timeutil.until_round(60))
            except asyncio.TimeoutError:
                pass
