"""Taking in one alert the villa's own VESTA automations hand over (a vesta_critical_event), before the alert desk
reads it: once only, its visit as the villa holds it NOW, its devices' names as the villa names them now.

⚠️ ITS OWN MODULE (architecture review 2026-12-09, item 3): these steps sat in app.py between the socket and the skill
hook, so testing a visit's step "as the villa holds it now" needed the whole agent. Each read is BOUNDED and NEVER
FATAL (translation.names_seconds): unread, the event goes on as it came — the villa's own alert was already sent.
"""
from __future__ import annotations

import asyncio
import logging
from typing import Callable

from vesta_shared import visit_state

from .translation import alert_names, names_seconds

log = logging.getLogger("vesta")


class AlertIntake:
    def __init__(self, state, reader: Callable[[], object]):
        self.state = state              # state.State: alerts already taken in, the devices' names kept
        self.reader = reader            # () → the villa's reader (asked each time: the app's own may be replaced)

    async def take(self, event: dict) -> bool:
        """`event` ready for the alert desk — its visit's record as the villa holds it now (`event["visit"]["now"]`),
        its devices' names kept — or False when it was taken in already.

        ⚠️ ONCE EACH, WHICHEVER WAY IT CAME: the socket, or the catch-up at start (missed_at_start.py); BY ITS MOMENT TOO:
        a rule's repeat ("still there") is a new handover under the same incident id and phase."""
        if (k := self.key(event)) and self.state.alert_known(k):
            log.info("Alert already taken in: %s (%s)", event.get("label") or event.get("rule_id"), event.get("phase"))
            return False
        if k:
            # kept until handled to its end (state.alerts_unfinished), and before it counts as taken in
            self.state.alert_begun(k, event)
            self.state.alert_seen(k)
        await self.read(event)
        return True

    @staticmethod
    def key(event: dict) -> str | None:
        """A handover's own name: its incident, its phase and its moment; None when it does not say them."""
        if event.get("incident_id") and event.get("timestamp"):
            return f"{event['incident_id']}:{event.get('phase') or ''}:{event['timestamp']}"
        return None

    async def read(self, event: dict) -> None:
        """`event`'s visit and devices as the villa has them now."""
        await self._visit_now(event)
        await self._names(event)

    async def _visit_now(self, event: dict) -> None:
        """A visit's step with its record as the villa holds it NOW (`visit.now`: who holds it, each chat's card, the
        villa's replies, an answer, a reminder sent, its latest step) — the alert desk tells the step from it.
        ⚠️ AN EVENT IS THE RECORD AS IT WAS (owner's drill #129): VESTA restarted mid-visit took in the events it missed,
        each saying "VESTA holds it" from before the villa took it back — it rang the door again in both chats over the
        villa's own reply."""
        v = event.get("visit")
        rec = v.get("record") if isinstance(v, dict) else None
        if not (isinstance(rec, str) and rec.startswith("sensor.") and event.get("incident_id")):
            return
        # ⚠️ ENDED WHILE VESTA WAS AWAY (owner's drill, 2026-11-07, #138): the catch-up replayed a visit the villa had
        # closed, VESTA opened it again, told the villa and rewrote its record — what the record says now, as the tick
        # reads it too (visit_state.now_of: one decision)
        now = await self.visit_record(rec, event["incident_id"], names_seconds())
        if now is not None:
            v["now"] = now

    async def visit_record(self, rec: str, visit: str, wait: float | None = None) -> dict | None:
        """What the villa's record `rec` holds of visit `visit` now (visit_state.now_of); None when it cannot be read.
        `wait`: at most so many seconds (an alert coming in is never held up); None: as long as the reader itself does."""
        try:
            got = await asyncio.wait_for(asyncio.to_thread(self.reader().states, [rec]), timeout=wait)
        except Exception as e:  # noqa: BLE001 — a timeout too: what VESTA knows already stands
            log.info("The visit's record could not be read (%s)", type(e).__name__)
            return None
        return visit_state.now_of(((got or {}).get(rec) or {}) if isinstance(got, dict) else {}, visit)

    async def _names(self, event: dict) -> None:
        """The alert's devices as the villa's system names them now, kept for its card's translation (translation.py:
        a name is a value, never words to translate); unread, the names kept before and the knowledge pack's."""
        ents = event.get("entities")
        ents = str(ents).split(",") if isinstance(ents, str) else ents if isinstance(ents, list) else []
        ents = [e.strip() for e in ents if isinstance(e, str) and "." in e]
        if not ents:
            return
        try:
            names = await asyncio.wait_for(asyncio.to_thread(alert_names, self.reader(), ents), timeout=names_seconds())
            self.state.note_entity_names(names)
        except Exception as e:  # noqa: BLE001 — a timeout too: the names already known are used
            log.info("The alert's device names could not be read from the villa's system (%s): the names already "
                     "known are used", type(e).__name__)
