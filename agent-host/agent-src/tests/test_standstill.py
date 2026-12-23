"""The owner is told when the VESTA Agent keeps standing still, and when it runs normally again (retro, 2026-12-23:
about 18 s at every 5-minute check for days, and only the log knew). Synthetic villa."""
from __future__ import annotations

import asyncio
import time

from helpers import make_agent
from vesta_agent.roster import Roster
from vesta_agent.standstill import TOLD_OPEN, Standstill

T0 = 1_000_000.0             # the machine's own count of seconds
SLOW, FINE = "The VESTA Agent is slow", "The VESTA Agent runs normally again"


def villa(tmp_path, owner=True):
    v = make_agent(tmp_path, {}, roster=Roster.of(owner=[(111, "Owner")] if owner else [], fm=[(222, "JM")]))
    sent = []

    async def carry(result, *a, **kw):
        sent.extend((m["to"], m["title"], m["text"]) for m in result.get("send", []))
    v.standstill.carry_out = carry
    return v, sent


def minutes(s, start, end, late=18.0, every=5):
    """A standstill of `late` s every `every` minutes from `start` to `end`, looked at each minute, as watch does."""
    async def go():
        for m in range(start, end + 1):
            now = T0 + 60 * m
            s.woke(late if (m - start) % every == 0 else 0.0, now)
            await s.check(now)
    asyncio.run(go())


def titles(sent):
    return [t for _, t, _ in sent]


def test_told_once_after_half_an_hour_and_once_when_it_is_over(tmp_path):
    v, sent = villa(tmp_path)
    minutes(v.standstill, 0, 29)
    assert sent == [], "standing still for less than 30 minutes: not yet"
    minutes(v.standstill, 30, 90)
    assert titles(sent) == [SLOW] and sent[0][0] == "owner"
    assert "18s" in sent[0][2]
    minutes(v.standstill, 91, 104, late=0.0)
    assert titles(sent) == [SLOW], "one fast check is not the end"
    minutes(v.standstill, 105, 200, late=0.0)
    assert titles(sent) == [SLOW, FINE]


def test_one_missing_check_does_not_start_the_half_hour_again(tmp_path):
    v, sent = villa(tmp_path)
    minutes(v.standstill, 0, 12)
    minutes(v.standstill, 20, 30)               # nothing between 10 and 20, as in the villa on 22 December
    assert titles(sent) == [SLOW]


def test_standstills_up_to_the_quiet_time_apart_are_one_run_and_rarer_ones_are_not_news(tmp_path):
    v, sent = villa(tmp_path)
    minutes(v.standstill, 0, 600, every=16)
    assert sent == []
    minutes(v.standstill, 1000, 1060, every=15)
    assert titles(sent) == [SLOW]


def test_the_end_is_told_just_after_the_quiet_time_not_at_it(tmp_path):
    v, sent = villa(tmp_path)
    minutes(v.standstill, 0, 30)
    minutes(v.standstill, 31, 45, late=0.0)
    assert titles(sent) == [SLOW]
    minutes(v.standstill, 46, 46, late=0.0)
    assert titles(sent) == [SLOW, FINE]


def test_a_long_standstill_is_worded_as_every_duration(tmp_path):
    v, sent = villa(tmp_path)
    minutes(v.standstill, 0, 30, late=120.0)
    assert "for up to 2min at a time" in sent[0][2]


def test_just_under_the_limit_does_not_count_and_just_over_does(tmp_path):
    v, sent = villa(tmp_path)
    minutes(v.standstill, 0, 60, late=9.9)
    assert sent == []
    minutes(v.standstill, 100, 160, late=10.1)
    assert titles(sent) == [SLOW]


def test_the_end_is_told_after_the_update_that_fixed_it(tmp_path):
    v, sent = villa(tmp_path)
    minutes(v.standstill, 0, 40)
    s = v.standstill
    assert s.state.get(TOLD_OPEN)
    v.standstill = Standstill(s.state, s.policy, s.carry_out, s.zone)          # the agent started again
    minutes(v.standstill, 45, 59, late=0.0)
    assert titles(sent) == [SLOW], "just started: too early to say"
    minutes(v.standstill, 60, 70, late=0.0)
    assert titles(sent) == [SLOW, FINE]


def test_nothing_in_a_villa_with_no_owner_chat(tmp_path):
    v, sent = villa(tmp_path, owner=False)
    minutes(v.standstill, 0, 60)
    assert sent == []


def test_the_agent_really_standing_still_is_seen_and_a_slow_answer_is_not(tmp_path, monkeypatch):
    v, _ = villa(tmp_path)
    monkeypatch.setattr("vesta_agent.standstill.standstill_s", lambda: 2.0)

    async def go(work):
        stop = asyncio.Event()
        task = asyncio.create_task(v.standstill.watch(stop, every_s=0.05))
        await asyncio.sleep(0.2)
        await work()
        await asyncio.sleep(0.2)
        stop.set()
        await task

    async def slow_answer():
        await asyncio.sleep(2.5)

    async def standing_still():
        time.sleep(2.5)
    asyncio.run(go(slow_answer))
    assert v.standstill.last is None
    asyncio.run(go(standing_still))
    assert v.standstill.last is not None and v.standstill.longest >= 2.0
