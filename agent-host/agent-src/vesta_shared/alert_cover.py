"""What the villa's own alerts follow now: ONE reader of "which alert already has this device's problem".

  named(inc)                    → the entities alert `inc` names
  followed(store, pack, now)    → {kind: {physical device (else the entity): the alert's number}} for every KIND

⚠️ ONE READER, EVERY KIND (architecture review, 2026-12-01; owner, 2026-12-04, #221 still two problems on one card): an
offline device and a low battery were handed to their alert by two readers of an alert, written weeks apart
(endings.alerted_offline, endings.alerted_battery), and they did not read it alike — one took open alerts only and the
alert's `entity_id` whole, the other took every alert that still has its problem and split the `entity_id` the desk
joins with commas. And the battery reader knew a battery only by its level sensor ("19 %"), while the villa's Low
battery Automation names the device's "battery low" flag: the hand-over 0.12.547 shipped never happened on the villa.
Now: which entities an alert names (`named`), whether it still has its problem (`HAS_IT`), and what each kind of
problem asks of the alert and of the entity (`KINDS`) are each said once, here. A new kind is one row of KINDS.
"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Callable, NamedTuple

from . import alert_watch
from .store import alerted_states, entity_names, notes_of

#: Where an alert's life stands while it still has its problem (alert_watch.stage): open, its all-clear being waited
#: out, a person's close waiting to be read again, or closed "Not a problem" while it lasts — the person's answer to
#: the alert is their answer to the device.
HAS_IT = (alert_watch.OPEN_NOW, alert_watch.CLEARING, alert_watch.AWAITING_READ, alert_watch.LASTING)

OFFLINE, BATTERY = "offline", "battery"


def named(inc) -> list[str]:
    """The entities alert `inc` names, once each, in its order: its notes' `entities`, then its own `entity_id` (which
    the desk joins with commas when the alert named several). ⚠️ THE ONE READING (architecture review, 2026-12-05):
    four more readers took the first id only, ignored the notes, or kept a comma-joined id whole, so an alert about
    several devices was checked on one of them, or on none."""
    row = dict(inc) if inc is not None else {}
    return entity_names(notes_of(row).get("entities"), row.get("entity_id"))


def named_in(event: dict) -> list[str]:
    """The same reading of an alert's event (or its notes), whose `entities` and `entity_id` sit at its top."""
    return entity_names((event or {}).get("entities"), (event or {}).get("entity_id"))


class Kind(NamedTuple):
    """One kind of problem an alert can follow: `about(inc)` — is this alert about it at all — and
    `covers(pack, entity)` — does naming this entity mean following its device for it."""
    about: Callable[[dict], bool]
    covers: Callable[[object, str], bool]


def _says_unavailable(inc) -> bool:
    # ⚠️ ONLY AN ALERT ABOUT STATES (2026-10-20): a numeric Automation's events carry its blueprint's default bad
    # states ["unavailable"]; which states an alert is about is the desk's reading (store.alerted_states)
    said = alerted_states(inc)
    return bool(said and "unavailable" in said[1])


#: offline: an alert whose bad states hold "unavailable" follows every device it names (a phase is its meter);
#: battery: an alert that is NOT about states (one that says "unavailable" says the sensor is gone, nothing of its
#: charge) follows the battery of each device whose battery entity it names — its level or its "battery low" flag.
KINDS: dict[str, Kind] = {
    OFFLINE: Kind(_says_unavailable, lambda pack, e: True),
    BATTERY: Kind(lambda inc: alerted_states(inc) is None, lambda pack, e: e in pack.battery_entities()),
}


def followed(store, pack, now: datetime | None = None) -> dict[str, dict[str, int]]:
    """For every kind of KINDS, the devices (pack.physical_device_of, else the entity) an alert of the villa's own
    follows now, each with that alert's number (the oldest that has it). None known without the store or the pack."""
    out: dict[str, dict[str, int]] = {k: {} for k in KINDS}
    if store is None or pack is None:
        return out
    at = now or datetime.now(timezone.utc)
    for inc in store.incidents(open_only=False):
        row = dict(inc)
        if alert_watch.stage(row, at) not in HAS_IT:
            continue
        for kind, k in KINDS.items():
            if not k.about(row):
                continue
            for e in named(row):
                if k.covers(pack, e):
                    out[kind].setdefault(pack.physical_device_of(e) or e, int(row["id"]))
    return out
