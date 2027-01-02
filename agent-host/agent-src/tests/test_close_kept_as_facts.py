"""A person's close is kept as what happened (which button, where, who) and worded when it is shown (architecture
review of 2026-12-19, item 3): it was kept as a finished sentence, so a change of words ("on the tablet", then "in the
VESTA UI", then "in VESTA") had to search and replace the old sentences every time one was shown. Synthetic villa; ids
invented."""
from __future__ import annotations

import importlib.util
import os
from datetime import datetime, timezone

from helpers import STARTER_SKILLS
from vesta_shared import message_format as mf
from vesta_shared.problems import Problems
from vesta_shared.store import Store

spec = importlib.util.spec_from_file_location("desk_facts", os.path.join(STARTER_SKILLS, "alert-desk", "scripts", "desk.py"))
desk = importlib.util.module_from_spec(spec)
spec.loader.exec_module(desk)


def alert(st, key="automation.example_door|lock.example_door", at="2026-09-30T08:00:00+00:00"):
    iid = st.new_incident(key, "automation.example_door", "lock.example_door", "P2", {"message": "Door unlocked"}, at=at)
    st.update_incident(iid, state="asked", asked_at=datetime.now(timezone.utc).isoformat(), assignee="fm")
    tid, _ = Problems(st).open_task("incident", iid, "automation.example_door", "lock.example_door", "Door unlocked")
    return iid, tid


def test_a_report_says_a_close_made_before_in_the_words_of_today(tmp_path, monkeypatch):
    from test_reports import _ctx
    facts, c, st = _ctx(tmp_path)
    c.cfg["incident_words"] = {"done": "Done"}
    c.ha_alerts = lambda: []
    iid, _ = alert(st)
    desk.reply(st, iid, "done", "owner", datetime.now(timezone.utc), name="Jim", place="tablet")
    assert [r["outcome"] for r in facts._alert_rows(c)] == ["Done in VESTA by Jim"]
    # the place gets another name after the press: one table changes, and the close made before says it
    monkeypatch.setitem(mf.DONE_IN, mf.ON_TABLET, "Done in the app")
    assert [r["outcome"] for r in facts._alert_rows(c)] == ["Done in the app by Jim"]


def test_a_task_closed_before_says_its_close_in_the_words_of_today(tmp_path, monkeypatch):
    st = Store(str(tmp_path / "s.db"))
    iid, tid = alert(st)
    desk.reply(st, iid, "done", "owner", datetime(2026, 12, 24, 0, 34, tzinfo=timezone.utc), name="Jim", place="tablet")
    assert Problems.close_said(st.task(tid), "UTC").startswith("Done in VESTA on ")
    # the place gets another name after the press: the still-there message and the night check say it
    monkeypatch.setitem(mf.DONE_IN, mf.ON_TABLET, "Done in the app")
    said = Problems.close_said(st.task(tid), "UTC")
    assert said.startswith("Done in the app on ") and said.endswith("by Jim")


def test_the_cockpit_card_says_a_close_made_before_in_the_words_of_today(tmp_path, monkeypatch):
    st = Store(str(tmp_path / "s.db"))
    iid, tid = alert(st)
    desk.reply(st, iid, "done", "owner", datetime.now(timezone.utc), name="Jim", place="tablet")
    assert Problems(st).card(st.task(tid))["note"] == "Done in VESTA by Jim."
    monkeypatch.setitem(mf.DONE_IN, mf.ON_TABLET, "Done in the app")
    assert Problems(st).card(st.task(tid))["note"] == "Done in the app by Jim."


def test_closes_saved_as_sentences_are_kept_as_facts_once_the_agent_starts(tmp_path, monkeypatch):
    from test_reports import _ctx
    facts, c, st = _ctx(tmp_path)
    c.cfg["incident_words"] = {"done": "Done"}
    c.ha_alerts = lambda: []
    iid, tid = alert(st)
    desk.reply(st, iid, "done", "owner", datetime.now(timezone.utc), place="tablet")
    # the store as an Agent before 0.12.595 left it: each close a sentence, in the words of its day
    old = "Done in the VESTA UI (Owner at the tablet)"
    st.note(iid, drop=("closed_by",), reply=old)
    st.db.execute("UPDATE tasks SET close_note=?, closed_who=? WHERE id=?", (f"{old}.", "Owner at the tablet", tid))
    st.db.execute("ALTER TABLE tasks DROP COLUMN close_fact")
    st.db.commit()
    st = Store(st.path)                                        # the Agent starts
    c.store = st
    monkeypatch.setitem(mf.DONE_IN, mf.ON_TABLET, "Done in the app")
    assert [r["outcome"] for r in facts._alert_rows(c)] == ["Done in the app by Owner in VESTA"]
    assert Problems(st).card(st.task(tid))["note"] == "Done in the app by Owner in VESTA."
    assert Problems.close_said(st.task(tid), "UTC").startswith("Done in the app on ")


def test_a_close_saved_without_its_place_reads_as_it_did(tmp_path):
    st = Store(str(tmp_path / "s.db"))
    iid, tid = alert(st)
    st.close_task(tid, "done", "Done by Jim.", "Jim")
    before = Problems.close_said(st.task(tid), "UTC")
    st.db.execute("ALTER TABLE tasks DROP COLUMN close_fact")
    st.db.commit()
    st = Store(st.path)                                        # the Agent starts
    assert Problems.close_said(st.task(tid), "UTC") == before
    assert before.startswith("Done in the Cockpit on ")
