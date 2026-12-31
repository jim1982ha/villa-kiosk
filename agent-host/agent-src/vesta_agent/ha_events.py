"""The one Home Assistant websocket: LISTEN ONLY, to the event types below and to the states it watches.

  vesta_critical_event   fired by the VESTA rules (the critical_* blueprints), AFTER
                         their own Telegram message: the alert desk's input
  telegram_text          what Home Assistant receives on the villa bot, as it fires it
  telegram_command       for its own automations: the agent reads Telegram from here
  telegram_callback      and never from Telegram itself (telegram.py sends only)
  telegram_attachment    a photo, a file or a VOICE MESSAGE: only its file id travels here
  telegram_sent          a message Home Assistant itself sent on the bot (its chat and message id). With the
                         automation run's context, which its vesta_critical_event shares, it tells which of
                         Home Assistant's messages belongs to which incident (one message per incident per chat)
  vesta_message          fired by the villa's own automations AFTER their Telegram message (a doorbell, a camera):
                         that message's words, drawn again in each chat's language (villa_messages.py)

Decision D1 (owner, 2026-09-30): an exception to "Home Assistant only through HA
MCP", because HA MCP has no event-listening tool. The socket subscribes to these
types, and to the states of the few entities it is told to watch (WATCHED), and SENDS NOTHING ELSE: no service call, no event, no write of any kind
travels on it. Everything Home Assistant does with Telegram (alerts, the gate
button, any automation) keeps working whether this process runs or not.

The connection doubles as the "villa silent" watch: while it is up, a beat is
written every minute; the alert desk opens an incident when the beat is older than
its limit (internet, power or Home Assistant down).
"""

from __future__ import annotations

import asyncio
import json
import logging
from datetime import datetime, timedelta, timezone
from typing import Awaitable, Callable

import aiohttp

from vesta_shared import timeutil
from vesta_shared.limits import limit

from . import background

log = logging.getLogger("vesta.ha_events")

#: the villa's registries changed (a device hidden, unhidden, renamed, added or deleted): the agent reads its devices
#: again (app.devices_changed) — owner, 2026-10-21: an entity unhidden at 02:00 stayed missing from the Rules pickers,
#: and a deleted one kept its fault, until the 01:30 rebuild of the next night
#: …and an automation saved (automation_reloaded): the critical-devices Automation's wait, which the night check waits
#: for, is read again the same day (architecture review 2026-12-09, item 1), never only at the next 01:30
REGISTRY_EVENTS = ("entity_registry_updated", "device_registry_updated", "automation_reloaded")
EVENT_TYPES = ("vesta_critical_event", "vesta_message", "telegram_text", "telegram_command", "telegram_callback",
               "telegram_attachment", "telegram_sent") + REGISTRY_EVENTS
#: What the handler is told when an entity it watches (`watch`) says something new, and once at each connection (what
#: changed while the socket was down): the entities' ids under "entities". ⚠️ SOMEONE TAKEN OFF A LIST KEPT THEIR RIGHTS UP
#: TO 5 MINUTES (owner, 2026-12-31: the villa's lists of who gets the messages were read every 5 minutes only)
WATCHED = "watched_changed"
#: Where an event's data carries the context id of whatever fired it (an automation run: its message and its
#: vesta_critical_event share it). Home Assistant puts the context beside the data; this copies it in.
CONTEXT_KEY = "_context_id"
BACKOFF_START = 5
BACKOFF_MAX = 300
HEARTBEAT_S = 30
def beat_seconds() -> int:
    """How often the beat is written while the socket is up (the alert desk's "villa silent" reads its age)."""
    return limit("villa.beat_seconds", 60, unit="seconds", group="read", lo=10, hi=300,
                 says="How often the agent records that its connection to the villa's system is up; the alert desk "
                      'calls the villa silent when that record is older than its own "no contact" time.',
                 reached="Longer: a cut is noticed up to this much later.", told="")


def websocket_url(ha_url: str) -> str:
    base = ha_url.rstrip("/")
    if base.startswith("https://"):
        base = "wss://" + base[len("https://"):]
    elif base.startswith("http://"):
        base = "ws://" + base[len("http://"):]
    return base + "/api/websocket"


class HaEvents:
    def __init__(self, ha_url: str, token: str, handler: Callable[[str, dict], Awaitable[None]],
                 beat: Callable[[], None], headers: dict | None = None, event_types=EVENT_TYPES,
                 watch: tuple[str, ...] = (), back: Callable[[datetime], Awaitable[None]] | None = None):
        self.url = websocket_url(ha_url)
        self.token = token
        self.handler = handler
        self.beat = beat
        self.headers = headers or {}
        self.event_types = tuple(event_types)
        self.watch = tuple(watch)
        self.connected = asyncio.Event()
        #: told when a connection that was lost is back, with the moment the villa was last surely heard: what was
        #: handed over in between is looked for (missed_at_start.py)
        self.back = back
        self._lost_at: datetime | None = None

    async def run(self, stop: asyncio.Event) -> None:
        delay = BACKOFF_START
        while not stop.is_set():
            # ⚠️ THE SESSION RACES THE STOP: a socket waiting for its next event would
            # otherwise hold a stop until Home Assistant happened to send something.
            session = asyncio.create_task(self._session(stop))
            stopper = asyncio.create_task(stop.wait())
            done, _ = await asyncio.wait({session, stopper}, return_when=asyncio.FIRST_COMPLETED)
            if stopper in done:
                session.cancel()
                await asyncio.gather(session, return_exceptions=True)
                break
            stopper.cancel()
            try:
                session.result()
                delay = BACKOFF_START
            except asyncio.CancelledError:
                raise
            except PermissionError as e:
                # our own message, no secret in it: say plainly that the token is the problem
                log.error("Home Assistant events: %s, retry in %d s", e, delay)
            except Exception as e:  # noqa: BLE001
                # never the URL or the token: only what kind of failure it was
                log.warning("Home Assistant events: connection lost (%s), retry in %d s", type(e).__name__, delay)
            if self.connected.is_set():
                # it was connected: the next try soon, never the wait an earlier outage had grown to
                delay = BACKOFF_START
                # a dead socket is noticed up to two heartbeats late: looked for from before it (taken in once each)
                self._lost_at = datetime.now(timezone.utc) - timedelta(seconds=2 * HEARTBEAT_S)
            self.connected.clear()
            try:
                await asyncio.wait_for(stop.wait(), timeout=delay)
            except asyncio.TimeoutError:
                pass
            delay = min(delay * 2, BACKOFF_MAX)

    async def _session(self, stop: asyncio.Event) -> None:
        timeout = aiohttp.ClientTimeout(total=None, connect=20, sock_read=None)
        async with aiohttp.ClientSession(timeout=timeout, headers=self.headers) as http:
            async with http.ws_connect(self.url, heartbeat=HEARTBEAT_S, max_msg_size=4 * 1024 * 1024) as ws:
                first = await ws.receive_json(timeout=20)
                if first.get("type") != "auth_required":
                    raise ConnectionError("unexpected first message")
                await ws.send_json({"type": "auth", "access_token": self.token})
                reply = await ws.receive_json(timeout=20)
                if reply.get("type") != "auth_ok":
                    # a refused token will not fix itself: say so plainly, then keep retrying slowly
                    raise PermissionError("Home Assistant refused the VESTA Agent token")
                ids = {}
                for n, et in enumerate(self.event_types, start=1):
                    await ws.send_json({"id": n, "type": "subscribe_events", "event_type": et})
                    ids[n] = et
                if self.watch:
                    n = len(ids) + 1
                    await ws.send_json({"id": n, "type": "subscribe_entities", "entity_ids": list(self.watch)})
                    ids[n] = WATCHED
                pending = set(ids)
                self.connected.set()
                log.info("Home Assistant events: listening to %s", ", ".join(self.event_types))
                self.beat()
                lost, self._lost_at = self._lost_at, None
                if lost is not None and self.back is not None:
                    background.run(self.back(lost), "ha events back")
                beat_task = asyncio.create_task(self._beats(stop))
                try:
                    while not stop.is_set():
                        msg = await ws.receive()
                        if msg.type in (aiohttp.WSMsgType.CLOSE, aiohttp.WSMsgType.CLOSED, aiohttp.WSMsgType.ERROR):
                            raise ConnectionError("socket closed")
                        if msg.type != aiohttp.WSMsgType.TEXT:
                            continue
                        try:
                            data = json.loads(msg.data)
                        except ValueError:
                            continue
                        for item in data if isinstance(data, list) else [data]:
                            await self._dispatch(item, ids, pending)
                finally:
                    beat_task.cancel()

    async def _dispatch(self, item: dict, ids: dict, pending: set) -> None:
        kind = item.get("type")
        if kind == "result":
            n = item.get("id")
            if n in pending:
                pending.discard(n)
                if not item.get("success"):
                    log.error("Home Assistant events: subscription to %s refused", ids.get(n))
            return
        if kind != "event":
            return
        ev = item.get("event") or {}
        if ids.get(item.get("id")) == WATCHED:
            # added (at each connection, or back) and changed; one that is gone says nothing to read
            moved = [e for k in ("a", "c") if isinstance(ev.get(k), dict) for e in ev[k]]
            if moved:
                background.run(self._handle(WATCHED, {"entities": moved}), f"ha event {WATCHED}", finish=True)
            return
        et = ev.get("event_type")
        if et not in self.event_types:
            return
        # ⚠️ A TASK, NEVER AWAITED HERE: a conversation takes the model tens of seconds,
        # and the socket must keep reading (and answering Home Assistant's pings) meanwhile.
        data = dict(ev.get("data") or {})
        ctx = (ev.get("context") or {}).get("id")
        if ctx:
            data[CONTEXT_KEY] = ctx
        background.run(self._handle(et, data), f"ha event {et}", finish=True)

    async def _handle(self, et: str, data: dict) -> None:
        try:
            await self.handler(et, data)
        except Exception:  # noqa: BLE001
            log.exception("handling %s failed", et)

    async def _beats(self, stop: asyncio.Event) -> None:
        while not stop.is_set():
            await asyncio.sleep(timeutil.until_round(beat_seconds()))
            try:
                self.beat()
            except Exception:  # noqa: BLE001
                log.exception("beat failed")
