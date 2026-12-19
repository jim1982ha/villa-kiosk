"""Where an entity id stands in the villa's system: there, turned off on purpose, or gone, and whether any automation
or script still names it. ONE reading for the night check, the 5-minute check and the alert desk.

⚠️ ONE ANSWER (architecture review, 2026-12-19, item 1): the question was answered in four places, each with its own
mix of "not found", the registry's disabled_by and the villa's search. #265 was fixed in the alert desk alone: a
device turned off on purpose still counted as gone there, and an alert judged by its states never learnt that its
device was renamed.

⚠️ NOT READ IS NOT GONE: only Home Assistant's own "not found" makes an id gone; a read that fails says UNKNOWN (or
None), never gone.
"""
from __future__ import annotations

from vesta_shared.automation_words import ids_named

IN_SYSTEM = "in_system"      # the villa's system did not say "not found" (it may still be offline)
TURNED_OFF = "turned_off"    # "not found" as a state, but its registry row is disabled on purpose
GONE = "gone"                # deleted or renamed: the villa's own "not found", no registry row turned off
UNKNOWN = "unknown"          # not readable now


def where(client, ids) -> dict[str, str]:
    """{id: IN_SYSTEM | TURNED_OFF | GONE | UNKNOWN} for each of `ids`."""
    ids = sorted(set(ids))
    if not ids:
        return {}
    try:
        gone = set(client.not_found(ids)) & set(ids)
    except Exception:  # noqa: BLE001 — not readable now
        return dict.fromkeys(ids, UNKNOWN)
    try:
        off = {r["entity_id"] for r in client.entity_entries(sorted(gone)) if r.get("disabled_by")} if gone else set()
    except Exception:  # noqa: BLE001 — "not found" read, the registry not: gone or turned off cannot be told
        return {e: UNKNOWN if e in gone else IN_SYSTEM for e in ids}
    return {e: TURNED_OFF if e in off else GONE if e in gone else IN_SYSTEM for e in ids}


def named_by(client, ids) -> dict[str, list[dict]] | None:
    """{id: the automations and scripts naming it WHOLE ([{"entity_id", "kind", "config"}])} for `ids` — an id inside a
    longer one ("switch.a" in "switch.a_2", the usual rename) or in a rule's prose does not count (ids_named). None when
    the villa's search cannot be read."""
    ids = sorted(set(ids))
    if not ids:
        return {}
    try:
        rules = client.rules_mentioning(ids)
    except Exception:  # noqa: BLE001 — not readable now (or a client that cannot search)
        return None
    out: dict[str, list[dict]] = {}
    for r in rules:
        for e in ids_named(r.get("config") or {}, ids):
            out.setdefault(e, []).append(r)
    return out


def over_for(client, ids) -> str | None:
    """Why an alert about `ids` can no longer hold, whatever it claims: TURNED_OFF when each one is turned off or gone
    and unused, one at least turned off; GONE when each one is gone and no automation or script names it; None
    otherwise, or when either cannot be read (what was read before stands)."""
    stand = where(client, ids)
    if not stand or any(s in (IN_SYSTEM, UNKNOWN) for s in stand.values()):
        return None
    gone = [e for e, s in stand.items() if s == GONE]
    if gone:
        names = named_by(client, gone)
        if names is None or any(names.get(e) for e in gone):
            return None
    return TURNED_OFF if TURNED_OFF in stand.values() else GONE
