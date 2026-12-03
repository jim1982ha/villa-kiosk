"""The agent's contact with the villa's system: when it last heard it, and since when it may call it silent.

  heard(store, at)                 → the event socket is up at `at` (written while connected, vesta_agent.ha_events)
  started(store, at)               → the agent starts at `at`; returns when it last heard the villa BEFORE this start
  silent_since(store, now, minutes) → since when the villa has been silent, None while it is not
  in_contact(store, now, minutes)  → was it heard within `minutes` of `now` (what "back online" needs)
  last_heard(store)                → the last moment it was heard, None when never

⚠️ ONE OWNER OF THE BEAT (architecture review, 2026-12-01; owner, #255-P1): one stored row ("ha_events") meant three
things — the socket is up now, when the agent last heard the villa before it stopped (what the catch-up at start
reads), and, after #255's fix, when the agent started. Two rules of order held it together and lived in comments of
app.main: read the row before beating it, and beat it before the scheduler's first tick. After a ten-hour stop the
first tick read the beat of before the stop and told "Villa silent since Mon 30/11 23:58" to the owner and the
facility manager, with the villa answering. Now the start is its own row, `started` reads and writes in the one right
order, and the desk asks `silent_since` instead of reading a raw row.

⚠️ AN AGENT THAT WAS NOT RUNNING CANNOT CALL THE VILLA SILENT: silence is counted from the later of the last time it
heard the villa and its own start. A villa that never answers after a start is silent since that start.
"""
from __future__ import annotations

from datetime import datetime, timedelta

from .timeutil import moment

HEARD = "ha_events"            # the row's name since the first version: a store of before reads the same
STARTED = "agent_started"


def heard(store, at: datetime) -> None:
    store.beat(HEARD, at.isoformat())


def last_heard(store) -> str | None:
    return store.last_beat(HEARD)


def started(store, at: datetime) -> str | None:
    """The agent starts at `at`: returns when it last heard the villa before (what it must catch up from; None on a
    first start) and marks the start, so that no check counts the time it was stopped as the villa's silence."""
    before = last_heard(store)
    store.beat(STARTED, at.isoformat())
    return before


def silent_since(store, now: datetime, minutes: float) -> str | None:
    """Since when the villa has been silent at `now` — no contact for more than `minutes` while the agent ran — as a
    stored moment; None while it is not, or when the agent never heard it and never started (nothing to say)."""
    known = [m for m in (last_heard(store), store.last_beat(STARTED)) if m]
    if not known:
        return None
    since = max(known, key=moment)
    return since if moment(now) - moment(since) > timedelta(minutes=minutes) else None


def in_contact(store, now: datetime, minutes: float) -> bool:
    """Was the villa heard within `minutes` of `now`? Not the opposite of silent: an agent that just started has
    heard nothing yet and may not call the villa silent either — a silence told before its stop is not over."""
    last = moment(last_heard(store))
    return bool(last) and moment(now) - last <= timedelta(minutes=minutes)
