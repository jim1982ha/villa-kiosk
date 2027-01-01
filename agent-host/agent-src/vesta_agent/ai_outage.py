"""Telling the owner on Telegram that the AI cannot answer, and that it answers again: the one place that decides it.

⚠️ THE OWNER HEARS WHAT THE BUTTON SHOWS (architecture review, 2026-12-05): a problem only a translation or a photo pick
met at night reached nobody, and "the AI answers again" was never said. Told: a problem that needs the owner (no
credit, a refused key: api_errors.NEEDS_THE_OWNER) at most every `notices.owner_repeat_hours` per kind, never again in
a chat just told; and its end, once, when the owner was told of it.

⚠️ ITS OWN MODULE (architecture review 2026-12-09, item 4): the pause and the "told, still open" mark sat in app.py
beside the wiring, while what the AI's state is lived in ai_link.py; app now only hands the changes in.
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Awaitable, Callable

from vesta_shared.limits import limit

from .api_errors import LASTING, NEEDS_THE_OWNER, cause
from .routing import Routing

#: The problem the owner was last told stops the AI, until told it answers again.
OWNER_TOLD_OPEN = "owner_told:open"


class AiOutage:
    def __init__(self, state, policy: Callable, carry_out: Callable[..., Awaitable]):
        self.state = state              # state.State: when each kind was last told, and the one still open
        self.policy = policy            # () → Policy: whether the villa has an owner chat at all
        self.carry_out = carry_out      # outcome.Outcome.carry_out: the message, as every other the agent sends

    async def tell(self, problem: str | None, already_told: list[int]) -> None:
        """No credit, a refused key: every reply and report stops until the owner acts. Told in the owner chat at most
        every 12 hours per kind, and not again in a chat that was just told (`already_told`)."""
        text = NEEDS_THE_OWNER.get(problem or "")
        if not text or not Routing(self.policy()).target("owner"):
            return
        now = datetime.now(timezone.utc)
        last = self.state.owner_told(problem)
        again = limit("notices.owner_repeat_hours", 12, unit="hours", group="text", lo=1, hi=168,
                      says="Minimum interval between notifications to the owner of AI unavailability.",
                      reached="The notification is not repeated within this interval.", told="")
        if last and now - datetime.fromisoformat(last) < timedelta(hours=again):
            return
        self.state.mark_owner_told(problem, now.isoformat())
        if problem in LASTING:
            # only a problem the AI link holds ends with "The AI answers again" (changed): the day's spending reached
            # (api_errors.DAILY) ends by itself with the day
            self.state.put(OWNER_TOLD_OPEN, problem)
        await self.carry_out({"send": [{"to": "owner", "title": "The AI cannot answer", "text": text}]},
                             skip=already_told)

    async def changed(self, was: str | None, now: str | None) -> None:
        """The AI link's lasting problem changed (ai_link.py, seen by Ask VESTA's look each minute): a problem that
        needs the owner is told as a turn tells it (`tell`, the same pause); its end, once, when the owner was told."""
        if now in NEEDS_THE_OWNER:
            await self.tell(now, [])
        elif now is None and was and self.state.get(OWNER_TOLD_OPEN):
            self.state.put(OWNER_TOLD_OPEN, "")
            if Routing(self.policy()).target("owner"):
                await self.carry_out({"send": [{"to": "owner", "title": "The AI answers again",
                                                "text": f"The VESTA Agent answers again. It had stopped "
                                                        f"because {cause(was)}."}]})
