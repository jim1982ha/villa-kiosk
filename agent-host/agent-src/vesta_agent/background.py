"""The Agent's background work: one owner, finished before a stop (architecture review, 2026-12-14, item 3).

⚠️ ONE OWNER OF EVERY BACKGROUND JOB. Nine parts of the Agent each kept their own set of tasks, and a stop waited for
three of them (the villa's messages, a tablet question, a scheduled job, plus Home Assistant's events): the VESTA UI
card's latest change could be cut mid-push (a close then left the card as before it), and a visit's choice of photo
cut between deleting a step's frames and putting the kept one in place. Now every part hands its task here:

  run(coro, name, finish=)   started and kept (asyncio holds only a weak reference to a task nobody keeps); `name` says
                             what it is in the stop's log; `finish`: it must finish before the Agent stops
  idle(*names)               until every job (or those whose name starts with one of `names`) has ended — the tests
  stop(within)               at a stop: the jobs that must finish are given `within` seconds (new ones they start too),
                             then cut; every other job is cut at once after them — owed by its own part (kiosk_owed,
                             in_progress, an approval followed again at start), never by this module

A part keeps its own per-key map when it needs one (one push per key, one run per job), its task registered here.
"""
from __future__ import annotations

import asyncio
import logging
import time
from typing import Coroutine

log = logging.getLogger("vesta")

#: every job running: task → (its name, must it finish before a stop)
_jobs: dict[asyncio.Future, tuple[str, bool]] = {}


def run(coro: Coroutine, name: str, finish: bool = False) -> asyncio.Task:
    """`coro` started in the background as job `name`; `finish`: given its time at a stop rather than cut at once."""
    return keep(asyncio.get_running_loop().create_task(coro, name=name), name, finish)


def keep(task: asyncio.Future, name: str, finish: bool = False) -> asyncio.Future:
    """A task or future already started (asyncio.ensure_future's), kept as job `name`."""
    _jobs[task] = (name, finish)
    task.add_done_callback(lambda t: _jobs.pop(t, None))
    return task


def _mine(names: tuple[str, ...] = (), finish: bool | None = None) -> list[asyncio.Future]:
    """The jobs of the running loop not ended yet (one ended as its loop closed never ran its done-callback: left out)."""
    loop = asyncio.get_running_loop()
    for t in [t for t in _jobs if t.done()]:
        _jobs.pop(t, None)
    return [t for t, (name, must) in list(_jobs.items())
            if t.get_loop() is loop and not t.done() and (not names or name.startswith(names))
            and (finish is None or must == finish)]


async def idle(*names: str) -> None:
    """Until every job (those whose name starts with one of `names`; none: all), and those they start, has ended."""
    while pending := _mine(names):
        await asyncio.gather(*pending, return_exceptions=True)
        await asyncio.sleep(0)


async def stop(within: float) -> int:
    """At a stop: the jobs that must finish given `within` seconds, those they start included, then cut; every other
    job cut after them. How many of those that must finish finished."""
    deadline = time.monotonic() + within
    seen: set[asyncio.Future] = set()
    while (left := _mine(finish=True)) and (wait := deadline - time.monotonic()) > 0:
        seen.update(left)
        await asyncio.wait(left, timeout=wait)
    left = _mine(finish=True)
    seen.update(left)
    if seen:
        log.info("Stopping: %d of %d running task(s) finished%s", len(seen) - len(left), len(seen),
                 f"; cut: {', '.join(sorted({_jobs[t][0] for t in left if t in _jobs}))}" if left else "")
    rest = left + _mine(finish=False)
    for t in rest:
        t.cancel()
    await asyncio.gather(*rest, return_exceptions=True)
    return len(seen) - len(left)
