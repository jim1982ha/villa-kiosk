"""One look at an alert's devices (vesta_shared.alert_watch.look; architecture review 2026-12-11): for each stage of an
alert's life, what "still there", "over" and "cannot tell" lead to, and where its life stands after. What the owner
sees hangs on it: an open alert closes only after its wait, a device that stops answering is said once, a Done on a
door still unlocked reopens it, a "Not a problem" still there keeps holding. A table at the module's interface: a plain
store, the alert in its stage, one reading, the step and the stage after. Invented entities."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest

from vesta_shared import alert_watch as W
from vesta_shared.close_kind import DONE, NOT_A_PROBLEM
from vesta_shared.store import Incident, Store

T0 = datetime(2026, 12, 11, 8, 0, tzinfo=timezone.utc)
RULE, DOOR = "automation.example_door", "lock.example_door"
WAIT = 10                                  # the desk's clear_minutes
TERMS = W.terms(WAIT, 4)


def alert(store: Store, claim: bool = True) -> int:
    """The door's alert, open since T0: judged by its claim, or (claim False) by its bad states."""
    notes = {"ha_incident": f"{RULE}-1", "message": "Door unlocked",
             **({"claim": "{{ is_state('lock.example_door', 'unlocked') }}"} if claim else
                {"mode": "state", "bad_states": ["unlocked"]})}
    iid = store.new_incident(f"{RULE}|{DOOR}", RULE, DOOR, "P2", notes, T0.isoformat())
    W.carry(store, iid, TERMS)
    return iid


def in_stage(store: Store, stage: str) -> int:
    iid = alert(store)
    if stage == W.AWAITING_READ:
        W.close(store, iid, Incident.DONE, T0.isoformat(), by=DONE, person="Done by JM", reply="Done on Telegram by JM")
    elif stage == W.LASTING:
        W.close(store, iid, Incident.DONE, T0.isoformat(), by=NOT_A_PROBLEM, reply="Not a problem on Telegram by JM")
    return iid


def read(store: Store, iid: int, there, at) -> tuple[str, str]:
    """One look at `at` reading `there`: (its step, the stage after)."""
    look = W.look(store, store.incident(iid), at, there, WAIT)
    return look.step, W.stage(store.incident(iid), at)


LATER = T0 + timedelta(minutes=WAIT + 1)


@pytest.mark.parametrize("stage, there, step, after", [
    (W.OPEN_NOW, True, W.HOLDS, W.OPEN_NOW),
    (W.OPEN_NOW, None, W.SAY_SILENT, W.OPEN_NOW),
    (W.OPEN_NOW, False, W.WAITS, W.CLEARING),            # over since this look: it closes after its wait
    (W.AWAITING_READ, True, W.STILL_THERE, W.WATCHED),   # the desk reopens it (desk.reopen)
    (W.AWAITING_READ, False, W.CONFIRMED, W.WATCHED),
    (W.AWAITING_READ, None, W.UNCHECKED, W.WATCHED),
    (W.LASTING, True, W.LASTS, W.LASTING),
    (W.LASTING, False, W.NOTHING, W.LASTING),
    (W.LASTING, None, W.NOTHING, W.LASTING),
])
def test_one_reading_per_stage(tmp_path, stage, there, step, after):
    store = Store(str(tmp_path / "s.sqlite"))
    iid = in_stage(store, stage)
    assert W.stage(store.incident(iid), LATER) == stage
    assert read(store, iid, there, LATER) == (step, after)


def test_an_open_alert_closes_only_after_its_wait_and_says_silence_once(tmp_path):
    store = Store(str(tmp_path / "s.sqlite"))
    iid = alert(store)
    assert read(store, iid, False, T0) == (W.WAITS, W.CLEARING)
    assert read(store, iid, False, T0 + timedelta(minutes=WAIT - 1)) == (W.WAITS, W.CLEARING)
    assert read(store, iid, True, T0 + timedelta(minutes=WAIT - 1)) == (W.HOLDS, W.OPEN_NOW)    # back: starts again
    assert read(store, iid, False, T0 + timedelta(minutes=WAIT)) == (W.WAITS, W.CLEARING)
    assert read(store, iid, False, T0 + timedelta(minutes=2 * WAIT)) == (W.CLOSES, W.CLEARING)
    # a device that stops answering: said once, then its answer with the problem still there said once
    other = alert(store)
    assert read(store, other, None, T0)[0] == W.SAY_SILENT
    assert read(store, other, None, T0 + timedelta(minutes=5))[0] == W.SILENT
    assert read(store, other, True, T0 + timedelta(minutes=10))[0] == W.ANSWERS
    assert read(store, other, True, T0 + timedelta(minutes=15))[0] == W.HOLDS


def test_an_alert_judged_by_its_states_closes_from_the_moment_they_left_them(tmp_path):
    store = Store(str(tmp_path / "s.sqlite"))
    iid = alert(store, claim=False)
    left = T0 - timedelta(minutes=WAIT)
    look = W.look(store, store.incident(iid), T0, False, WAIT, out_of=lambda: left)
    assert look.step == W.CLOSES and look.closes == T0.isoformat() and look.closes_moved
    unknown = W.look(store, store.incident(alert(store, claim=False)), T0, False, WAIT, out_of=lambda: None)
    assert unknown.step == W.WAITS and unknown.closes is None


def test_a_persons_close_is_read_again_once_after_its_wait(tmp_path):
    store = Store(str(tmp_path / "s.sqlite"))
    iid = in_stage(store, W.AWAITING_READ)
    assert W.to_read(store, T0 + timedelta(minutes=WAIT - 1), WAIT) == []
    assert [(i["id"], s) for i, s in W.to_read(store, LATER, WAIT)] == [(iid, W.AWAITING_READ)]
    look = W.look(store, store.incident(iid), LATER, False, WAIT)
    assert (look.step, look.who) == (W.CONFIRMED, "Done by JM")
    assert W.to_read(store, LATER, WAIT) == []
