"""What the villa is told of the alerts VESTA has in hand: its automation sends such an alert again no more, and one that
starts again on it sends nothing (custom_templates/vesta_repeat.jinja). WHICH alerts are in hand is the alert
desk's to say (its `in_hand`, given here as `ours`); which run was told, for how long, when again and when it is over
are kept here.

    told(store, out, now, ours, heard)      after any desk result: the alerts it touched
    looked(store, out, now, ours)           at the desk's look every 5 minutes: those, told again, and the ones over

⚠️ ONE OWNER (architecture review, 2027-01-01): the desk kept this in two functions and three notes its callers had to
run in order, and #403 rang every 2h. An alert closed "Not a problem", then reopened in VESTA, kept the note of its
first close: once over, the villa was never told, and the same problem back within 35min came without a sound."""
from __future__ import annotations

from datetime import datetime, timedelta

from . import alert_watch as W
from . import result as R
from .store import Store, notes_of
from .timeutil import moment

#: An alert's notes of it: the run last told · when it was last told (None once the villa heard it is over) · the run,
#: when that last telling was for as long as the problem lasts ("Not a problem"), None when it was for a while · False
#: once a look read that problem over: the villa keeps it no more, until its next alert
RUN, AT, UNTIL_OVER, KEPT = "quieted_run", "quieted_at", "quieted_until_over", "quieted_kept"


def _touched(out: dict) -> list[int]:
    """Every incident desk result `out` names: its own, and each one its messages, actions, settles or id lists name."""
    ids: list[int] = []
    for v in [[out.get("incident_id")]] + [v for v in out.values() if isinstance(v, list)]:
        for x in v:
            i = x.get("incident_id") if isinstance(x, dict) else x
            if isinstance(i, int) and not isinstance(i, bool) and i not in ids:
                ids.append(i)
    return ids


def _tell(store: Store, out: dict, now: datetime, inc, p: dict, run: str) -> None:
    """Run `run` of alert `inc` told: until its problem is over when a person said "Not a problem", else for a while."""
    over = moment(W.lasting_since(inc)) is not None
    out.setdefault("actions", []).append(R.quiet_rule(inc["id"], str(inc["rule_id"]), run,
                                                      None if over else R.QUIET_FOR_MIN, p.get("entities"), inc["severity"]))
    if over and p.get("entities"):
        # after the run's own: that one, with no end, takes the alert out of what the villa keeps
        out["actions"].append(R.still_in_hand(inc["id"], str(inc["rule_id"]), p["entities"], inc["severity"]))
    store.note(inc["id"], {RUN: run, AT: now.isoformat(), UNTIL_OVER: run if over else None, KEPT: True})


def _which(inc) -> tuple:
    """What the villa knows alert `inc` by: its automation and its devices."""
    of = notes_of(inc).get("entities") or []
    return str(inc["rule_id"] or ""), tuple(sorted([of] if isinstance(of, str) else of))


def told(store: Store, out: dict, now: datetime, ours, heard: tuple | None = None) -> dict:
    """Desk result `out` made (intake, tick, reply): every alert it touched that is in hand (`ours`) has its rule's run
    told to send it again no more (result.quiet_rule), ONCE per run — the problem's end still reaches VESTA, which says
    it on the alert's card. Not in hand, nothing: the rule repeats as before. `heard`: (incident, run) of the rule's own
    alert this result answers — a repeat that got through is a run that never heard (Home Assistant restarted it, or the
    event was lost): told again, whatever was sent before. `out`, its actions added.

    ⚠️ DECIDED ONCE, WHATEVER MADE IT IN HAND (architecture review, 2026-12-14, item 4): each way an alert became chased
    had to remember to say so, and two forgot — a held alert asked once people were in, one raised back to a chase — so
    the rule rang one more repeat before it heard.

    ⚠️ VESTA'S REMINDERS, NOT THE RULE'S REPEATS (owner, 2026-12-12, "one ringing rule"): the rule's repeat was a new
    message that rang every 30 minutes saying "New alert". ⚠️ THE VILLA SENDS THE ALERT ITSELF, ALWAYS (owner,
    2026-12-12: "critical alerts received on telegram without any agent working: this is a must have. But the agent can
    re-write an existing notification as soon as the critical alert could have been sent"): told only once VESTA has the
    alert the villa already sent; never heard (VESTA away), the rule repeats and says its all-clear as before — nothing
    on the villa waits for this.

    ⚠️ NOT A PROBLEM STOPS THE REPEATS UNTIL THE PROBLEM IS OVER (owner, 2026-11-21: the door left unlocked on purpose
    was still sent to Telegram every 30 minutes by its rule; owner, 2026-11-23, #225: a day later it started again,
    the door still unlocked on purpose). The run heard it for the rest of the run (the rule's repeat wait); a repeat
    that still comes tells it again: one repeat at most gets through."""
    hid, hrun = heard or (None, None)
    for iid in _touched(out):
        inc = store.incident(iid)
        # (a Done not read again yet is told too, as `looked` does, when its rule started again on it)
        if not inc or not (ours(dict(inc)) or (iid == hid and inc.get("closed_at") and W.awaiting_read(inc))):
            continue
        p = notes_of(inc)
        rule = str(inc["rule_id"] or "")
        run = str((hrun if iid == hid else None) or p.get("ha_incident") or "")
        if not rule.startswith("automation.") or not run.startswith(f"{rule}-"):
            continue
        over = moment(W.lasting_since(inc)) is not None
        if iid != hid and p.get(UNTIL_OVER if over else RUN) == run:
            continue                                   # told already, and nothing says that run missed it
        _tell(store, out, now, inc, p, run)
    return out


def looked(store: Store, out: dict, now: datetime, ours) -> dict:
    """The desk's look every 5 minutes made `out`: what it touched (told); every alert told for a while and not over told
    again every QUIET_RENEW_MIN, whoever has it now (asked, on hold, taken with Open Ticket, a Done not read again yet,
    closed "Not a problem" and still there);
    those over said so.

    ⚠️ A STOPPED AGENT NEVER LEAVES AN ALERT SILENT (owner, 2026-12-31): told once, a rule repeated no more until its
    problem was over, even with VESTA stopped for good an hour later: no reminder from anyone. Told for QUIET_FOR_MIN
    at a time, it repeats by itself again once VESTA is not heard."""
    told(store, out, now, ours)
    for inc in [*store.incidents(open_only=True), *W.awaiting(store)]:
        p = notes_of(inc)
        rule, run = str(inc["rule_id"] or ""), str(p.get(RUN) or "")          # the run last told, whichever sent it
        if not run or not run.startswith(f"{rule}-") or moment(W.lasting_since(inc)) is not None:
            continue
        last = moment(p.get(AT)) if p.get(AT) else None
        if last is None or now - last >= timedelta(minutes=R.QUIET_RENEW_MIN):
            _tell(store, out, now, inc, p, run)
    # ⚠️ OVER IS SAID TO THE VILLA TOO (review, 2026-12-31): most blueprints send no all-clear, so an alert VESTA closed
    # stayed "in hand" there up to QUIET_FOR_MIN, and the same problem back within it could come without a sound
    still_open = [_which(i) for i in store.incidents(open_only=True)]
    for inc in store.incidents(open_only=False):
        if not inc.get("closed_at") or AT not in (inc.get("payload") or "") or W.awaiting_read(inc):
            continue
        p = notes_of(inc)
        last = moment(p.get(AT)) if p.get(AT) else None
        there = W.lasting_read(inc, now)
        if W.lasting(inc, now) and there is not False:
            # ⚠️ NOT A PROBLEM IS KEPT AT THE VILLA TOO (owner, 2027-01-01): told to its run only, a save or a restart
            # started another, which rang. Told again by each look that sees it there; one that cannot tell lets it run out.
            # ⚠️ OVER ONCE, IT IS KEPT NO MORE (review, 2027-01-01): most blueprints send no all-clear, so a pump that
            # recovered, then failed again around a restart, was told to nobody. Only its next alert (told) keeps it again
            if there and p.get(UNTIL_OVER) and p.get(KEPT) is not False and p.get("entities") and (
                    last is None or now - last >= timedelta(minutes=R.QUIET_RENEW_MIN)):
                out.setdefault("actions", []).append(
                    R.still_in_hand(inc["id"], str(inc["rule_id"]), p["entities"], inc["severity"]))
                store.note(inc["id"], {AT: now.isoformat()})
            continue
        if there is False and p.get(KEPT) is not False:
            store.note(inc["id"], {KEPT: False})
        if last is None:
            continue
        # (never while another alert of the same devices is open: what the villa keeps is that one's now)
        if now - last < timedelta(minutes=R.QUIET_FOR_MIN) and p.get("entities") and _which(inc) not in still_open and \
                str(inc["rule_id"] or "").startswith("automation."):
            out.setdefault("actions", []).append(R.in_hand_no_more(inc["id"], inc["rule_id"], p["entities"]))
        store.note(inc["id"], {AT: None})
    return out
