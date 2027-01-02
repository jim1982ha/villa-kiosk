"""What a villa message means for its alert (vesta_shared.alert_watch.hear; architecture review 2026-12-13, item 5):
each message — an alert, its all-clear, its rule giving up, its rule restating what it claims — against the alert's
life, the decision and the record after. What the owner sees hangs on it: a repeat is counted on its number with its
latest words, an alert back within its watch reopens under its own number, a repeat after "Not a problem" stays quiet,
the villa's late all-clear is said on the closed card and ends the "Not a problem", nothing new opens while the desk
opens none. A table at the module's interface: a plain store, the alert in its stage, one message. Invented entities."""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone

from vesta_shared import alert_watch as W
from vesta_shared.close_kind import NOT_A_PROBLEM
from vesta_shared.store import Incident, Notes, Store, notes_of

T0 = datetime(2026, 12, 13, 8, 0, tzinfo=timezone.utc)
RULE, DOOR = "automation.example_door", "lock.example_door"
TERMS = W.terms(10, 4)                     # back within 4h reopens it; a person's close read again after 10 minutes


def event(phase="opened", run=1, **extra) -> dict:
    return {"phase": phase, "rule_id": RULE, "entity_id": DOOR, "ha_incident": f"{RULE}-{run}",
            "all_clear": True, **extra}


def opened(store: Store) -> int:
    ev = event()
    iid = store.new_incident(W.keys(ev)[0], RULE, DOOR, "P2",
                             {"ha_incident": ev["ha_incident"], "mode": "state", "bad_states": ["unlocked"],
                              "message": "Door unlocked"}, T0.isoformat())
    W.carry(store, iid, TERMS)
    return iid


def store_of(tmp_path) -> Store:
    return Store(str(tmp_path / "s.sqlite"))


def at(minutes: float) -> datetime:
    return T0 + timedelta(minutes=minutes)


# ------------------------------------------------------------------------------------------------------- an alert
def test_a_first_alert_is_new_and_nothing_is_written(tmp_path):
    store = store_of(tmp_path)
    assert W.hear(store, event(), T0).verdict == W.NEW
    assert store.incidents(open_only=False) == []


def test_a_repeat_is_counted_on_its_number_with_its_latest_words(tmp_path):
    store = store_of(tmp_path)
    iid = opened(store)
    W.clearing(store, store.incident(iid), at(1), 10)                  # seen clearing: a repeat says it is not over
    h = W.hear(store, event(message="Door still unlocked"), at(5))
    assert (h.verdict, h.incident["id"]) == (W.OPEN, iid)
    assert h.last_seen == T0.isoformat()                              # seen before this one: its cooldown counts from it
    inc = store.incident(iid)
    assert inc["count"] == 2 and inc["last_seen_at"] == at(5).isoformat()
    assert notes_of(inc)["message"] == "Door still unlocked" == h.notes["message"]
    assert W.CLEAR_SINCE not in notes_of(inc)                         # its wait to close starts again


def test_an_alert_back_within_its_watch_reopens_under_its_own_number(tmp_path):
    store = store_of(tmp_path)
    iid = opened(store)
    W.close(store, iid, Incident.RESOLVED, at(10).isoformat())
    h = W.hear(store, event(run=2, message="Door unlocked again"), at(60))
    assert (h.verdict, h.incident["id"]) == (W.BACK, iid)
    inc = store.incident(iid)
    assert inc["closed_at"] is None and inc["reopened_at"] == at(60).isoformat() and inc["count"] == 1
    assert notes_of(inc)["ha_incident"] == f"{RULE}-2" and h.notes["message"] == "Door unlocked again"
    assert len(json.loads(inc["occurrences"])) == 1                   # the run that ended is kept as its own
    # past its watch: a new number
    W.close(store, iid, Incident.RESOLVED, at(70).isoformat())
    assert W.hear(store, event(run=3), at(70 + 4 * 60 + 1)).verdict == W.NEW


def test_nothing_new_or_back_opens_while_the_desk_opens_none(tmp_path):
    store = store_of(tmp_path)
    shut = lambda: False                                              # noqa: E731 — maintenance mode on
    assert W.hear(store, event(), T0, opens=shut).verdict == W.HELD_OFF
    assert store.incidents(open_only=False) == []
    iid = opened(store)
    W.close(store, iid, Incident.RESOLVED, at(10).isoformat())
    before = store.incident(iid)
    assert W.hear(store, event(run=2), at(60), opens=shut).verdict == W.HELD_OFF
    assert store.incident(iid) == before                              # closed still, untouched
    # an alert already open carries on, whatever the gate (its promise); the gate is not even asked
    asked = []
    other = Store(str(tmp_path / "t.sqlite"))
    oid = opened(other)
    assert W.hear(other, event(), at(5), opens=lambda: asked.append(1) or False).verdict == W.OPEN
    assert asked == [] and other.incident(oid)["count"] == 2


def test_a_repeat_after_not_a_problem_is_recorded_only(tmp_path):
    store = store_of(tmp_path)
    iid = opened(store)
    W.close(store, iid, Incident.DONE, at(5).isoformat(), by=NOT_A_PROBLEM, reply="Not a problem on Telegram by JM")
    h = W.hear(store, event(run=2), at(20 * 60), opens=lambda: False)
    assert (h.verdict, h.incident["id"]) == (W.LASTING, iid)
    inc = store.incident(iid)
    assert inc["closed_at"] == at(5).isoformat() and inc["count"] == 1        # never reopened, never counted
    assert notes_of(inc)[Notes.LASTING]["seen"] == at(20 * 60).isoformat()    # it lasts from this repeat
    assert W.stage(inc, at(40 * 60)) == W.LASTING


def test_not_a_problem_ends_when_the_problem_gets_worse(tmp_path):
    # 2027-01-01: a mains overload closed "Not a problem" as a P2 rose to a P1 in the same run: the card stayed closed
    store = store_of(tmp_path)
    iid = opened(store)                                               # a P2
    W.close(store, iid, Incident.DONE, at(5).isoformat(), by=NOT_A_PROBLEM, reply="Not a problem on Telegram by JM")
    for same_or_lower in ("P2", "P3", None):
        assert W.hear(store, event(), at(10), sev=same_or_lower).verdict == W.LASTING
    assert W.hear(store, event(), at(15), opens=lambda: False, sev="P1").verdict == W.HELD_OFF   # maintenance mode
    assert store.incident(iid)["closed_at"]
    h = W.hear(store, event(message="Power cut likely"), at(20), sev="P1")
    inc = store.incident(iid)
    assert (h.verdict, h.incident["id"]) == (W.RISEN, iid) and inc["closed_at"] is None and inc["count"] == 2
    assert notes_of(inc)["message"] == "Power cut likely" and Notes.LASTING not in notes_of(inc)


# ------------------------------------------------------------------------------------------- an end of its open alert
def test_an_all_clear_of_its_open_alert_clears_and_the_desk_closes_it(tmp_path):
    store = store_of(tmp_path)
    iid = opened(store)
    for ev in (event("resolved"), event("resolved", run=2), event("abandoned", still_true="false")):
        h = W.hear(store, ev, at(30))
        assert (h.verdict, h.incident["id"]) == (W.CLEARS, iid)
    assert store.incident(iid)["closed_at"] is None                   # the close, its words and its watch: the desk's


def test_a_rule_giving_up_still_there_leaves_its_alert_to_the_desk(tmp_path):
    store = store_of(tmp_path)
    iid = opened(store)
    h = W.hear(store, event("abandoned", still_true="true", bad_states=["unlocked", "jammed"]), at(30))
    assert (h.verdict, h.incident["id"]) == (W.GIVES_UP, iid)
    p = notes_of(store.incident(iid))
    assert p[W.ABANDONED] is True and p["bad_states"] == ["unlocked", "jammed"] == h.notes["bad_states"]
    assert store.incident(iid)["closed_at"] is None


# --------------------------------------------------------------------------------------- an end of one closed already
def test_the_villas_all_clear_after_not_a_problem_is_said_on_it_and_ends_it(tmp_path):
    store = store_of(tmp_path)
    iid = opened(store)
    W.close(store, iid, Incident.DONE, at(5).isoformat(), by=NOT_A_PROBLEM, reply="Not a problem on Telegram by JM")
    h = W.hear(store, event("resolved", run=2), at(120))             # Home Assistant restarted: another run says it
    assert (h.verdict, h.incident["id"], h.lasted["id"]) == (W.CLEARED_LATE, iid, iid)
    assert Notes.LASTING not in notes_of(store.incident(iid))
    assert W.hear(store, event(run=3), at(130)).verdict == W.NEW      # the problem over: its next alert is new


def test_a_late_all_clear_or_giving_up_of_a_closed_run_is_said_after_its_close(tmp_path):
    store = store_of(tmp_path)
    iid = opened(store)
    W.close(store, iid, Incident.RESOLVED, at(10).isoformat())
    h = W.hear(store, event("resolved"), at(20))
    assert (h.verdict, h.incident["id"], h.lasted) == (W.CLEARED_LATE, iid, None)
    h = W.hear(store, event("abandoned", still_true="true"), at(25))
    assert (h.verdict, h.incident["id"], h.lasted) == (W.GAVE_UP_LATE, iid, None)
    assert store.incident(iid)["closed_at"] == at(10).isoformat()      # closed still
    # an end of nothing known, or a day too late: nothing
    assert W.hear(store, event("resolved", run=9), at(30)).verdict == W.NEW
    assert W.hear(store, event("resolved"), at(10 + 25 * 60)).verdict == W.NEW


# ---------------------------------------------------------------------------------------------- its rule restating
def test_a_restating_judges_its_open_alert_by_what_it_claims_now_never_its_words(tmp_path):
    store = store_of(tmp_path)
    assert W.hear(store, event("restated", claim="{{ true }}"), T0).verdict == W.NEW
    iid = opened(store)
    h = W.hear(store, event("restated", claim="{{ is_state('lock.example_door', 'unlocked') }}",
                            message="Reworded"), at(5))
    assert (h.verdict, h.incident["id"]) == (W.OPEN, iid)
    p = notes_of(store.incident(iid))
    assert p["claim"].startswith("{{ is_state") and p["message"] == "Door unlocked"
    assert store.incident(iid)["count"] == 1                          # not a repeat: nothing counted
