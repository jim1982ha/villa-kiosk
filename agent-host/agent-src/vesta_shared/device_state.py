"""What a device's state says — offline, a battery's charge — one reading for every skill.

⚠️ THE REPORTS AND THE NIGHT CHECK JUDGED THE SAME DEVICE TWO WAYS (architecture review, 2026-10-07):
  - "unknown" is a sensor with no value to give (a wind chill on a warm day) while its device reports; the night
    check learnt that on 2026-10-04, the weekly report still counted such sensors as offline devices;
  - a battery reporting in volts was read by the report as a percentage: a 3.0 V cell showed "3 %, replace".

⚠️ ONE READING, EVERY CALLER (architecture review, 2026-10-13): five scripts kept their own tuple of "does not answer"
states, and the night check's reconnect count still put "unknown" in it — a sensor with no value now and then read as
"dropped and reconnected 12 times: a Wi-Fi or power problem". Home Assistant itself says "unavailable" when it loses
a device; "unknown" is an entity that answers with no value (a button never pressed, a select with no option, a wind
chill on a still day). A device lost for good while saying "unknown" is the silent check's (PM-SILENT), not this one's.
"""
from __future__ import annotations

OFFLINE = frozenset({"unavailable"})          # lost; "unknown" is not offline
NO_VALUE = frozenset({"unknown", ""})         # it answers, without a value
#: What a state says, one of four. ABSENT is an entity Home Assistant does not have (no state at all).
ANSWERS, NO_VALUE_NOW, OFFLINE_NOW, ABSENT = "answers", "no value", "offline", "absent"
#: …and a fifth, which only the knowledge pack can tell (KnowledgePack.standing): "unavailable" from a device the VESTA
#: Kiosk lists as unavailable by design — asleep between its reports, not lost (vesta_shared.asleep)
ASLEEP_NOW = "asleep"


def reading(state) -> str:
    """What `state` (a state string, or None for an entity Home Assistant does not have) says of its device."""
    if state is None:
        return ABSENT
    st = str(state)
    return OFFLINE_NOW if st in OFFLINE else NO_VALUE_NOW if st in NO_VALUE else ANSWERS


def is_offline(state) -> bool:
    return reading(state) == OFFLINE_NOW


def has_value(state) -> bool:
    """A value to read: neither absent, offline nor without a value."""
    return reading(state) == ANSWERS


def answers(pack, entity_id: str, row: dict | None, now=None) -> bool:
    """Does `entity_id` answer now (`row`: its state row read now — state, last_changed — None when the villa's system
    has none), by the knowledge pack's standing (KnowledgePack.standing; no pack: `reading`)? A value, or asleep between
    its reports by design: yes. No value ("unknown"): only once that has held the settle time after a restart
    (vesta_shared.restart.minutes) — a device still loading answers with no value first; `now` None: not yet. Offline,
    or no state: no.

    ⚠️ ONE ANSWER TO "DOES IT ANSWER" (architecture review 2026-12-09, item 2): the night check's hidden-device fault
    (endings.answers, review 2026-11-13: "opened by one test, closed by another"), the offline check's "its device
    answers" close and its device grouping (vesta_shared.offline) each had their own rule — the offline check counted
    a sibling "unknown" while its integration loaded after a restart as the device answering, and closed its fault."""
    if not row:
        return False
    st = row.get("state")
    standing = pack.standing(entity_id, st) if pack is not None else reading(st)
    if standing in (ANSWERS, ASLEEP_NOW):
        return True
    if standing != NO_VALUE_NOW or now is None:
        return False
    from . import restart          # restart reads this module: imported when asked, never at load
    return out_of(row, OFFLINE, now, restart.minutes(), unknown_tells=True)


def _out(st: str, bad, unknown_tells: bool, offline_ok: bool) -> bool:
    """Is this state out of the `bad` states (offline only when `offline_ok`, "unknown" only when `unknown_tells`)?"""
    return bool(st) and st not in bad and not (is_offline(st) and not offline_ok) \
        and not (reading(st) == NO_VALUE_NOW and not unknown_tells)


def out_of(row: dict, bad, now, minutes: float, unknown_tells: bool = False, offline_ok: bool = False) -> bool:
    """Has this entity (a state row: state, last_changed) been out of the `bad` states for `minutes`, told by its
    state's age alone? Offline counts as out of them only when `offline_ok` (a rule that does not list it); "unknown"
    only when `unknown_tells` (a device that reports, its sensor without a value: back online — never "the door is
    locked"). False for a state younger than `minutes`, which proves nothing: out_for reads its history.

    ⚠️ ONE ANSWER TO "IS IT BACK" (architecture review 22): the alert desk said "unknown" was not back, the night check's
    recheck said it was, and the desk knew only "unavailable" — a Wi-Fi access point "disconnected" never closed."""
    from datetime import datetime, timedelta, timezone
    st, since = str(row.get("state") or ""), row.get("last_changed")
    if not _out(st, bad, unknown_tells, offline_ok) or not since:
        return False
    return now - datetime.fromisoformat(since).astimezone(timezone.utc) >= timedelta(minutes=minutes)


def out_for(client, entity_ids, states: dict, bad, now, minutes: float, unknown_tells: bool = False,
            offline_ok: bool = False, pack=None) -> bool:
    """Have ALL these entities been out of the `bad` states for the last `minutes`? `states`: their state rows, read
    now. One out of them now whose state is younger than `minutes` is judged by its history over those minutes, which
    must open with the state carried over from before them (Home Assistant's own first row) — without it, not yet.

    ⚠️ A NEW READING IS NOT A RETURN (villa, 2026-10-15): a humidity sensor offline for 45 h reported again at 14:03 and
    every 4 min 53 s after. "Unchanged for 10 minutes" never came, and its fault stayed in the Cockpit until the 02:00
    check: the state's age measured its last reading, not its return. The alert desk's clear had the same flaw for any
    alert on a reading that keeps changing (a temperature)."""
    from datetime import timedelta
    since = out_since(client, entity_ids, states, bad, now, minutes, unknown_tells, offline_ok, pack)
    return since is not None and now - since >= timedelta(minutes=minutes)


def out_since(client, entity_ids, states: dict, bad, now, minutes: float, unknown_tells: bool = False,
              offline_ok: bool = False, pack=None):
    """Since when ALL these entities have been out of the `bad` states (a datetime), None when one is in them now or
    it cannot be told yet: out_for's answer with its moment — a state older than `minutes` since its last change, a
    younger one since the first row after its last bad one within the `minutes` read (their start when none).
    `pack`: a device it lists as unavailable by design reads its minutes as vesta_shared.asleep.held_window reads them
    (its last report holds, from before them too).

    ⚠️ ONE READING FOR THE TIME AND THE CLOSE (architecture review, 2026-10-22): the alert desk showed "closes at
    about" from the last change of the state read now, and closed from the history — a sensor reporting every 5
    minutes moved its time on each report and closed before it, and a door asleep between reports showed a time when
    nothing closed."""
    from datetime import datetime, timedelta, timezone
    from .asleep import held_window
    since, young = [], []
    for e in entity_ids:
        row = states.get(e) or {}
        if not _out(str(row.get("state") or ""), bad, unknown_tells, offline_ok):
            return None
        if out_of(row, bad, now, minutes, unknown_tells, offline_ok):
            since.append(datetime.fromisoformat(row["last_changed"]).astimezone(timezone.utc))
        else:
            young.append(e)
    if young:
        start = now - timedelta(minutes=minutes)
        # ⚠️ ONLY WHAT WAS READ (round 2, 2026-10-16): a reading that stopped short of now says nothing of the minutes
        # after it — a bad state there would have passed for "back" (vesta_shared.past)
        past = held_window(client, pack, young, start, now, now=now)
        for e in young:
            # nothing from before the minutes: it cannot be told yet (a second's grace: the stamp may come back rounded)
            if not past.whole(e) or past.state_at(e, start + timedelta(seconds=1)) is None:
                return None
            rows = past.changes(e)
            at = start
            for k, (_, s) in enumerate(rows):
                if not _out(s, bad, unknown_tells, offline_ok):
                    at = rows[k + 1][0] if k + 1 < len(rows) else None
            if at is None:
                return None
            since.append(max(at, start))
    return max(since) if since else None


# A battery's charge lives in vesta_shared.battery (its one owner, 2026-10-19). The name stays here for a starter skill
# a villa edited (kept by updates) that still imports it.
from .battery import charge as battery_charge  # noqa: E402,F401


# Whether the villa's system is restarting, or was, belongs to vesta_shared.restart (its one owner, 2026-11-13). The
# names stay here for a starter skill a villa edited (kept by updates) that still imports them.
def ha_restarts(logbook: list[dict]) -> list:
    from .restart import Restarts
    return Restarts(logbook, 0).starts


def settling(logbook: list[dict], now, settle_minutes: float) -> bool:
    from .restart import Restarts
    return Restarts(logbook, settle_minutes).settling(now)


def in_restart(when, restarts: list, settle_minutes: float) -> bool:
    from datetime import timedelta
    return any(abs(when - r) <= timedelta(minutes=settle_minutes) for r in restarts)


def __getattr__(name: str):
    if name == "RestartDrops":            # read when asked: vesta_shared.restart reads this module's is_offline
        from .restart import RestartDrops
        return RestartDrops
    raise AttributeError(name)
