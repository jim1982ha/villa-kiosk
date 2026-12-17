"""How long one run of a skill took, part by part, in the Agent's log when it was slow.

⚠️ A SLOW STEP SAYS WHERE ITS TIME WENT (owner, 2026-12-18, #333): the villa's "new" step took almost a minute to be
handled, the owner's press waited behind it, and the log showed three 14-second gaps nobody could explain. Now each run
of a skill (app.Vesta.run_code_job) and each result carried out on its own (outcome.Outcome.carry_out) keeps a tally:

  tally(what)       the run's tally, opened once (a tally opened inside another adds to it); at its end, ONE line when
                    it lasted more than slow_request_s(): its total and each part
  part(name)        the time spent inside, added to the open tally's part `name` (nothing without one)
  add(name, s)      the same, for a time measured by the caller

Background work started inside a run (the VESTA UI card's push) adds to the same tally while it runs. The parts can
overlap (a fault save in the background while a Telegram message goes), so they need not add up to the total.
"""
from __future__ import annotations

import contextvars
import logging
import time
from contextlib import contextmanager

from vesta_shared.ha_client import slow_request_s

log = logging.getLogger("vesta")

#: The parts a run's line names, in this order (any other part follows them)
TURN, DECISION, TELEGRAM, CARD, FAULTS = ("waiting for its turn", "desk decision", "Telegram sends", "VESTA UI card",
                                          "fault saves")
ORDER = (TURN, DECISION, TELEGRAM, CARD, FAULTS)

_open: contextvars.ContextVar[dict | None] = contextvars.ContextVar("vesta_timings", default=None)


@contextmanager
def tally(what: str):
    """One run's tally (see the module's note); inside another, that one's."""
    if _open.get() is not None:
        yield
        return
    parts: dict[str, float] = {}
    start = time.monotonic()
    token = _open.set(parts)
    try:
        yield
    finally:
        _open.reset(token)
        total = time.monotonic() - start
        if total > slow_request_s():
            names = [n for n in ORDER if n in parts] + sorted(n for n in parts if n not in ORDER)
            log.info("%s took %.1f s: %s", what[:1].upper() + what[1:], total,
                     ", ".join(f"{n} {parts[n]:.1f} s" for n in names) or "no part measured")


def add(name: str, seconds: float) -> None:
    parts = _open.get()
    if parts is not None:
        parts[name] = parts.get(name, 0.0) + max(0.0, seconds)


@contextmanager
def part(name: str):
    start = time.monotonic()
    try:
        yield
    finally:
        add(name, time.monotonic() - start)


def slow(who: str, what: str, seconds: float, logger: logging.Logger) -> None:
    """One request that took more than slow_request_s(), said: '<who> took 14.2 s to answer <what>'."""
    if seconds > slow_request_s():
        logger.warning("%s took %.1f s to answer %s", who, seconds, what)
