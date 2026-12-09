"""The villa's critical devices: ONE list, the one its "critical devices offline" rule watches.

⚠️ OWNER, 2026-10-18 (architecture review, offline devices #2): four parts each had their own idea of "critical" — the
rule's list, the knowledge pack (locks, motors, scheduled assets), the reports (the security family) and the Kiosk
(none: every offline device red). Now every automation built from the blueprint below names them in its input; the
Kiosk reads the same rule (the agreement's `criticalDevices`, agent-contract.json — test_critical_devices pins them
equal). A villa without such a rule has no critical device: nothing is guessed.
"""
from __future__ import annotations

import os

#: The agreement's criticalDevices (agent-contract.json): the blueprint's file name without ".yaml", and its input.
BLUEPRINT = "critical_watchdog"
INPUT = "critical_entities"


def built_from(config: dict, blueprint: str = BLUEPRINT) -> bool:
    """An automation's config made from `blueprint` (its path's file name, in any folder)."""
    path = str(((config or {}).get("use_blueprint") or {}).get("path") or "")
    name = os.path.basename(path)
    return (name[:-5] if name.endswith(".yaml") else name) == blueprint


#: The blueprint's wait before it alerts: a device offline for less than this is not alerted yet.
GRACE_INPUT = "grace_period"


def _minutes(v) -> float | None:
    """A duration input as the villa stores it ({hours, minutes, seconds, days}, "HH:MM:SS", "HH:MM", or seconds), in
    minutes; None for anything else (a template)."""
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return float(v) / 60
    if isinstance(v, str) and v.count(":") == 1:
        v = v + ":00"
    if isinstance(v, dict):
        try:
            return sum(float(v.get(k) or 0) * m for k, m in (("days", 1440), ("hours", 60), ("minutes", 1),
                                                             ("seconds", 1 / 60)))
        except (TypeError, ValueError):
            return None
    if isinstance(v, str) and v.count(":") == 2:
        try:
            h, m, s = (float(x) for x in v.split(":"))
            return h * 60 + m + s / 60
        except ValueError:
            return None
    return None


def _graces(configs):
    """Each automation built from the blueprint: (its alias or id, its Grace period input as stored)."""
    return [(str(c.get("alias") or c.get("entity_id") or c.get("id") or "?"),
             ((c.get("use_blueprint") or {}).get("input") or {}).get(GRACE_INPUT)) for c in configs or () if built_from(c)]


def unread_waits(configs) -> list[str]:
    """The automations built from the blueprint whose Grace period cannot be read (left to the blueprint's default, or
    a template): named, never guessed — the night check then leaves their devices to their alert for its margin only."""
    return [name for name, v in _graces(configs) if _minutes(v) is None]


def critical_watch(configs) -> list[dict]:
    """Each automation built from the blueprint, as the night check leaves a device to it: {"rule": its entity id
    (automation_configs gives each its own; "" when not known), "wait": its Grace period in minutes (None: unreadable,
    unread_waits names it), "entities": what it watches}.

    ⚠️ READ FROM THE AUTOMATION, NEVER A COPY (architecture review 2026-12-09, item 1; villa, 2026-11-25: two offline
    messages for one relay). The night check leaves a watched device to ITS automation's alert for that automation's
    wait plus a margin, and only while that automation is on (off, it sends nothing). The wait was a number of the
    skill's kept equal to the Automation's by hand: raising the Grace period above it gave two messages again."""
    out = []
    for c in configs or ():
        if not built_from(c):
            continue
        inp = (c.get("use_blueprint") or {}).get("input") or {}
        val = inp.get(INPUT)
        ents = sorted({e for e in ([val] if isinstance(val, str) else (val or [])) if isinstance(e, str) and "." in e})
        out.append({"rule": str(c.get("entity_id") or ""), "wait": _minutes(inp.get(GRACE_INPUT)), "entities": ents})
    return out


#: The critical rules' "When this rule runs" choice (owner, 2026-10-20): the blueprints' input, the stand-alone
#: rules' variable; "always" when a rule does not say.
RUN_WHEN_INPUT, RUN_WHEN_VARIABLE, RUN_WHEN = "run_when", "vg_run_when", ("always", "empty", "occupied")


def run_when(config: dict) -> str:
    """When a rule runs, as its configuration says: "always", "empty" (only while the villa is empty) or "occupied"
    (only while someone is in) — its blueprint input, else its own variable; anything else is "always"."""
    c = config or {}
    v = ((c.get("use_blueprint") or {}).get("input") or {}).get(RUN_WHEN_INPUT)
    if v is None:
        v = (c.get("variables") or {}).get(RUN_WHEN_VARIABLE)
    return v if v in RUN_WHEN else "always"


def critical_entities(configs) -> set[str]:
    """The entity ids every automation in `configs` built from the blueprint watches (a string or a list)."""
    out: set[str] = set()
    for c in configs or ():
        if not built_from(c):
            continue
        val = ((c.get("use_blueprint") or {}).get("input") or {}).get(INPUT)
        for e in ([val] if isinstance(val, str) else (val or [])):
            if isinstance(e, str) and "." in e:
                out.add(e)
    return out
