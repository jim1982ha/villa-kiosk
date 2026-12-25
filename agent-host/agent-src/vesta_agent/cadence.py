"""How often a piece of housekeeping runs: every N seconds, at once on the first round.

⚠️ ONE CLOCK FOR "EVERY N SECONDS" (architecture review round 16): app.Vesta kept a hand-made timestamp per job, each
started its own way. The Kiosk's faults started at 0.0 and were checked against time.monotonic(), which starts at the
machine's boot: on a machine up for less than 5 minutes (a power cut) the first read waited until then; its twin, the
villa's lists of who gets the messages, had been fixed alone (0.6.422, started at None). Now each job declares its
cadence here, and the first round runs at once by construction.
"""
from __future__ import annotations

from datetime import datetime, timedelta
from typing import Callable

from vesta_shared import timeutil


class Every:
    """Due every `seconds` (a number, or a setting read at each round: the Limits tab applies at once), and at the first
    round — never a wait measured from a clock that may have started just now. ⚠️ AFTER THE FIRST, AT THE ROUND TIMES
    OF ITS PERIOD (owner, 2026-12-25, timeutil.round_mark): every 5 minutes is 09:40, 09:45…, whenever the agent
    started."""

    def __init__(self, seconds: float | Callable[[], float]):
        self._seconds = seconds if callable(seconds) else (lambda: float(seconds))
        self._last: datetime | None = None     # None: never run, due at the first round
        #: the villa's clock (the app runs in its time zone); a test moves its own
        self.clock: Callable[[], datetime] = lambda: datetime.now().astimezone()

    def due(self, now: datetime | None = None) -> bool:
        """True when the job runs now; False until a round time of its period has passed since it last ran."""
        now = now or self.clock()
        period = timedelta(seconds=max(1.0, float(self._seconds())))
        if self._last is not None and timeutil.round_mark(now, period) <= self._last <= now:
            return False
        self._last = now
        return True

