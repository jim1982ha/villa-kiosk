"""The villa's alerts handed to the agent: each taken in once, in the order the villa handed them over, with the
messages the villa itself sent for it, and handled to its end, whatever stopped in the middle.

⚠️ ITS OWN MODULE (architecture review, 2027-01-02): the order was kept by app.py, the missed ones found by
missed_at_start.py, each made ready by alert_intake.py and remembered by state.py; every one of them was tested, and the
three faults below sat in how they were joined. Three ways in, and nothing else to know: `heard` (the villa's
connection), `back` (the connection is there, or there again), `unfinished` (every 5 minutes).
⚠️ AN ALL-CLEAR WAS LOST when its run had begun before the agent stopped: a door's run lasts as long as the door is
open, and the runs were chosen by their start. Each handover counts by its own moment (missed_at_start.alerts).
⚠️ AN ALERT WAS OPENED AFTER ITS OWN ALL-CLEAR, heard live while the missed ones were still being read: closed by nobody.
⚠️ AN ALL-CLEAR OVERTOOK ITS ALERT just after a reconnection: the alert waited for the villa's messages to be read
before it took its turn. It takes its turn first, and that reading is bounded (SENT_READ_S).
"""
from __future__ import annotations

import asyncio
import logging
import time
from datetime import datetime, timedelta, timezone
from typing import Awaitable, Callable, Iterable

from vesta_shared.alert_watch import all_clear
from vesta_shared.timeutil import moment

from . import missed_at_start
from .ha_events import CONTEXT_KEY

log = logging.getLogger("vesta")

#: How often one alert is handled again when its handling did not end (unfinished)
ALERT_TRIES = 3
#: How long after a connection came back an alert heard live may have been announced by the villa just before it
JUST_BACK_S = 60
#: The longest the villa's own message of such an alert is looked for, in seconds: the alerts behind it wait meanwhile
SENT_READ_S = 10


class Handovers:
    def __init__(self, *, state, intake, reader: Callable[[], object], open_rules: Callable[[], Iterable[str]],
                 handle: Callable[..., Awaitable[bool]], other: Callable[[missed_at_start.Missed, bool], Awaitable[None]],
                 safe: Callable[[Awaitable], Awaitable]):
        """`handle(event, decided, keep, told)`: what the skills do of one alert, whether it ended. `decided`: what each
        decided already ({skill: result}); `keep(skill, result)`: told each decision before it is carried out; `told()`:
        called once every skill's is. `other(missed, late)`: a Telegram update found with the alerts. `open_rules`: the
        automations with an alert still open. `reader`: () → the villa's reader."""
        self.state, self.intake, self.reader = state, intake, reader
        self.open_rules, self.handle, self.other, self.safe = open_rules, handle, other, safe
        self._listening_since: float | None = None
        self._catching = 0                       # the catch-ups running: what ends meanwhile is kept for them
        self._cleared: dict[str, dict] = {}      # {incident id: its all-clear}, heard live during a catch-up

    # ------------------------------------------------------------------ the three ways in
    async def heard(self, event: dict) -> None:
        """An alert the villa hands over now.

        ⚠️ ONE AT A TIME, IN THE ORDER THEY CAME (owner, 2026-12-16, #326 and #327): the entrance unlocked then locked
        again 55 ms apart; each event is its own task (ha_events), so two alert desks ran together, neither found the
        other's alert and each opened one, for one visit and one Telegram card."""
        if self._catching and (run := event.get("incident_id")):
            self._cleared.pop(run, None)                # its latest word counts: open again, its all-clear is past
            if all_clear(event):
                self._cleared[run] = event
        async with self._turn():
            await self.safe(self._sent_before_listening(event))
            await self._take(event)

    async def back(self, connected: asyncio.Event, last_heard: str | None) -> int:
        """Once the villa is heard again: every alert handed over and every Telegram update people sent while the agent
        was not listening, taken in in time order (missed_at_start.py), as the connection would have delivered them.
        How many."""
        self._catching += 1
        try:
            return await self._back(connected, last_heard)
        finally:
            self._catching -= 1
            if not self._catching:
                self._cleared.clear()

    async def unfinished(self) -> int:
        """Every alert taken in whose handling did not end (a stop in the middle, a script that failed): handled again
        (_again). At the start and every 5 minutes, beside the other work. How many."""
        n = 0
        for key in self.state.alerts_unfinished():
            async with self._turn():
                if (row := self.state.alerts_unfinished().get(key)) is not None:
                    await self._in_order(row["event"])
                n += await self._again(key)
        return n

    # ------------------------------------------------------------------ inside
    def _turn(self) -> asyncio.Lock:
        loop = asyncio.get_running_loop()
        if getattr(self, "_loop", None) is not loop:      # a lock belongs to one loop (tests run several)
            self._loop, self._lock = loop, asyncio.Lock()
        return self._lock

    async def _take(self, event: dict) -> bool:
        """`event` taken in and handled, inside the turn; whether it was new."""
        # taken in once, its visit and its devices' names read as the villa has them now (alert_intake.py)
        if not await self.intake.take(event):
            return False
        await self.safe(self._in_order(event))
        await self._carry(event)
        self._over(event)
        return True

    async def _carry(self, event: dict) -> None:
        """`event` handled by the skills; no longer unfinished once each told what it decided, or ended with nothing."""
        key = self.intake.key(event)
        row = self.state.alerts_unfinished().get(key) if key else None
        decided = dict((row or {}).get("decided") or {})

        def keep(name: str, res: dict) -> None:
            if row is not None:
                decided[name] = res
                self.state.alert_begun(key, event, int(row.get("tries") or 0), decided)

        def told() -> None:
            if key:
                self.state.alert_done(key)
        if await self.handle(event, decided, keep, told):
            told()

    async def _again(self, key: str, counts: bool = True) -> bool:
        """Unfinished alert `key` handled again, inside the turn: ALERT_TRIES times at most, then given up with a word
        in the log; one older than the catch-up looks back is left. Whether it was. `counts`: a try made for a newer
        event of its run (_in_order) is not counted: several within seconds would use them all up."""
        row = self.state.alerts_unfinished().get(key)      # handled meanwhile: nothing left to do
        if row is None:
            return False
        event, tries = row["event"], int(row.get("tries") or 0) + int(counts)
        at = moment(event.get("timestamp"))
        old = at is not None and datetime.now(timezone.utc) - at > timedelta(hours=missed_at_start.catch_up_hours())
        if tries > ALERT_TRIES or old:
            log.warning("Alert not handled, given up (%s): %s", "too old" if old else f"{ALERT_TRIES} tries",
                        event.get("label") or event.get("rule_id"))
            self.state.alert_done(key)
            return False
        self.state.alert_begun(key, event, tries, row.get("decided"))
        self.state.alert_seen(key)                         # the catch-up never takes it in a second time
        log.info("Alert whose handling did not end, handled again: %s", event.get("label") or event.get("rule_id"))
        await self.intake.read(event)
        await self._carry(event)
        self._over(event)
        return True

    def _over(self, event: dict) -> None:
        """`event` handled, an all-clear: an alert of its run whose handling still fails is dropped."""
        if event.get("incident_id") and all_clear(event) and self.intake.key(event) not in self.state.alerts_unfinished():
            for key, row in self.state.alerts_unfinished().items():
                if row["event"].get("incident_id") == event["incident_id"]:
                    self.state.alert_done(key)

    async def _in_order(self, event: dict) -> None:
        """What came before `event` of the same run and is unfinished, handled first. ⚠️ NEVER AN ALERT AFTER ITS OWN
        ALL-CLEAR (review, 2026-12-31): handled again after it, it opened an alert for a problem already over."""
        run, at = event.get("incident_id"), moment(event.get("timestamp"))
        for key, row in self.state.alerts_unfinished().items() if run and at else ():
            before = moment(row["event"].get("timestamp"))
            if row["event"].get("incident_id") == run and before is not None and before < at:
                await self._again(key, counts=False)

    async def _sent_before_listening(self, event: dict) -> None:
        """An alert heard live within a minute of a connection coming back, its message not: the villa sent it just
        before, so its number is read from the run (the gap the catch-up does not see: the alert itself was heard).
        Unread in time, no other alert of this connection waits for it: the villa is slow, each would wait as long."""
        ctx, since = event.get(CONTEXT_KEY), self._listening_since
        if not ctx or since is None or time.monotonic() - since > JUST_BACK_S or self.state.ha_sent(str(ctx)):
            return
        try:
            sent = await asyncio.wait_for(asyncio.to_thread(missed_at_start.run_sent, self.reader(), event,
                                                            datetime.now(timezone.utc)), SENT_READ_S)
        except Exception as e:  # noqa: BLE001 — too slow, or not answering: the alert goes on without it
            self._listening_since = None
            log.info("The villa's own message of an alert could not be read (%s): %s", type(e).__name__,
                     event.get("label") or event.get("rule_id"))
            return
        for chat, mid in sent:
            self.state.note_ha_sent(str(ctx), chat, mid)

    async def _back(self, connected: asyncio.Event, last_heard: str | None) -> int:
        await connected.wait()
        self._listening_since = time.monotonic()
        now = datetime.now(timezone.utc)
        span = missed_at_start.window(last_heard, now)
        # ⚠️ NOT AT THE FIRST START OF AN ENGINE THAT RECORDS THEM (round 9): the engine before kept no record of the updates
        # it took in live, so the minute before its stop would be answered a second time
        telegram = self.state.updates_recorded(now)
        if span is None:
            return 0
        # ⚠️ ASKED AGAIN UNTIL IT ANSWERS (review, 2026-12-31): right after a restart of the villa's system its history is
        # often not ready; one failed read lost every alert of that gap for good
        for wait in (*missed_at_start.READ_AGAIN_S, None):
            try:
                found = await asyncio.to_thread(missed_at_start.missed, self.reader(), *span, telegram,
                                                tuple(self.open_rules()))
                break
            except Exception as e:  # noqa: BLE001
                if wait is None:
                    raise
                log.info("What was missed could not be read (%s): again in %d s", type(e).__name__, wait)
                await asyncio.sleep(wait)
                await connected.wait()
        now = datetime.now(timezone.utc)
        late = timedelta(minutes=missed_at_start.catch_up_minutes())
        alerts = [m for m in found if m.event_type == missed_at_start.EVENT]
        last = {m.data.get("incident_id"): m for m in alerts if not all_clear(m.data)}     # the last before each all-clear
        taken: set[str] = set()
        caught: set[tuple[int, int]] = set()          # the villa's messages of the alerts caught up
        live: dict[str, set] = {}                     # {run's context: its messages heard live}, its all-clear's among them
        for m in found:
            if m.event_type != missed_at_start.EVENT:
                await self.other(m, now - m.at > late)
                continue
            log.info("Alert handed over while the agent was not listening: %s", m.data.get("label") or m.data.get("rule_id"))
            run = m.data.get("incident_id")
            ctx = str(m.data.get(CONTEXT_KEY) or "")
            async with self._turn():
                if m.sent and ctx:                             # none in the trace: what was heard live stays
                    live.setdefault(ctx, set()).update(self.state.ha_sent(ctx))
                    caught.update(m.sent)
                    self.state.set_ha_sent(ctx, m.sent)
                if await self._take(m.data) and run:
                    taken.add(run)
                if run in taken and last.get(run) is m and (over := self._ended_since(m)) is not None:
                    # its all-clear came live before it and found nothing to close: handled now, after it, with its own
                    # messages; taken in here when its turn has not come yet, never a second time
                    log.info("Alert over before it was taken in, closed: %s", over.get("label") or over.get("rule_id"))
                    if own := ({*live.get(ctx, ()), *self.state.ha_sent(ctx)} - caught if ctx else None):
                        self.state.set_ha_sent(ctx, own)
                    key = self.intake.key(over)
                    self.state.alert_begun(key, over)
                    self.state.alert_seen(key)
                    await self._carry(over)
                    self._over(over)
        return len(found)

    def _ended_since(self, m: missed_at_start.Missed) -> dict | None:
        """The all-clear of missed alert `m`'s run, heard live during this catch-up and later than it; None without one."""
        over = self._cleared.get(m.data.get("incident_id"))
        at, began = moment((over or {}).get("timestamp")), moment(m.data.get("timestamp"))
        return over if at is not None and (began is None or at > began) else None
