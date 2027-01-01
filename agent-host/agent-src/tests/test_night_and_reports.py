"""The night check and the reports, as the owner reads them (architecture review 30, 2026-10-11). Invented villa."""
from __future__ import annotations

import asyncio
import importlib.util
import os
import sys

from helpers import STARTER_SKILLS, make_agent
from kiosk_fake import FakeKiosk
from vesta_shared import result
from vesta_shared.problems import Problems
from vesta_shared.store import Store
from vesta_agent.roster import Roster

PM = os.path.join(STARTER_SKILLS, "preventive-maintenance", "scripts")


def _load(name, folder):
    if folder not in sys.path:
        sys.path.insert(0, folder)
    return importlib.import_module(name)


def test_a_pump_that_ran_short_keeps_its_fault_until_a_quiet_night(tmp_path):
    # its fault was made and resolved in the same second: "Cleared: the check no longer sees it", the digest "nothing new"
    nightly, R = _load("nightly", PM), _load("rules", PM)
    k = FakeKiosk()
    v = make_agent(tmp_path, {}, roster=Roster.of(fm=[(222, "Fabien")]), kiosk=k)
    st = Store(v.s.store_path)
    f = R.Finding("PM-RUNHOURS", "sensor.pool_pump_power", "pool_pump", "power", "P3",
                  "Pool Pump ran 3.0 h against 8.0 h scheduled.", {})
    rules = dict(state_rules=nightly.STATE_RULES, event_rules=nightly.EVENT_RULES, worsened_step=15)
    night = Problems(st).record_night([f], "2026-10-05", **rules)
    assert night["task_ids"]
    asyncio.run(v.outcome.carry_out({"actions": [result.faults_changed()]}, "preventive-maintenance"))
    asyncio.run(v.tickets.repair())
    assert k.tickets and not k.resolved and Problems(st).open_problems()
    Problems(st).record_night([], "2026-10-06", **rules)                                # a night without it
    asyncio.run(v.tickets.repair())
    assert k.resolved == ["t1"]


def test_fixed_lists_what_ended_never_what_happened_once(tmp_path):
    sys.path.insert(0, os.path.join(STARTER_SKILLS, "reports", "scripts"))
    facts = _load("facts", os.path.join(STARTER_SKILLS, "reports", "scripts"))
    from datetime import date
    st = Store(str(tmp_path / "s.sqlite"))
    once, _ = st.raise_finding("PM-RUNHOURS", "sensor.p", "power", "2026-10-05", "P4", "Pump ran short", {})
    st.close_finding("PM-RUNHOURS", "sensor.p", "2026-10-05")
    lasted, _ = st.raise_finding("PM-OFF", "sensor.q", "offline", "2026-10-03", "P3", "Plug offline", {})
    st.close_finding("PM-OFF", "sensor.q", "2026-10-06")

    class C:
        store, start, end = st, date(2026, 10, 1), date(2026, 10, 31)
    assert [f["title"] for f in facts.s_fixed_suggest(C)["fixed"]] == ["Plug offline"]


def test_back_again_is_said_when_the_run_before_began_long_ago(tmp_path):
    nightly, R = _load("nightly", PM), _load("rules", PM)
    st = Store(str(tmp_path / "s.sqlite"))
    rules = dict(state_rules=nightly.STATE_RULES, event_rules=nightly.EVENT_RULES, worsened_step=15)
    rule = sorted(nightly.STATE_RULES)[0]
    f = lambda: R.Finding(rule, "switch.gate_relay", "gate", "offline", "P3", "Gate relay has been offline for 40 h.", {})
    pb = Problems(st)
    pb.record_night([f()], "2026-09-20", **rules)
    for d in range(21, 31):
        pb.record_night([f()], f"2026-09-{d}", **rules)
    for d in range(1, 9):
        pb.record_night([f()], f"2026-10-0{d}", **rules)
    pb.record_night([], "2026-10-09", **rules)                                           # gone
    back = pb.record_night([f()], "2026-10-10", **rules)["again"]                        # back
    assert back and back[0]["again"] >= 1


def test_visits_alike_but_for_their_time_are_one_row_with_its_count_each_person_their_own():
    # an alert's title says when ("… today at 09:17 …"): the same person at the same door is still one row of the report
    facts = _load("facts", os.path.join(STARTER_SKILLS, "reports", "scripts"))
    row = lambda who, day, hm: {"what": f"{who} opened the Garden door today at {hm}, while the villa was empty",   # noqa: E731
                                "when": f"2026-12-{day}T{hm}:00+08:00", "when_h": f"{day}/12/2026 {hm}", "lasted": "30min", "outcome": "Done"}
    got = facts._grouped([row("Alice", 24, "09:17"), row("Bob", 24, "10:00"), row("Alice", 26, "11:40")])
    assert [(r["what"].split()[0], r["times"]) for r in got] == [("Bob", 1), ("Alice", 2)], got
    assert "at 11:40" in got[1]["what"] and got[1]["when_h"] == "26/12/2026 11:40", "the words are its latest one's"
