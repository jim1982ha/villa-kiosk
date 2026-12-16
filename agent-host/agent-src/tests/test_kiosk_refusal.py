"""A fault the Kiosk refuses stops no other, and the Kiosk's own reason is kept (architecture review round 2, 2026-10-19).

The villa: one fault the proxy refused ended the repair for every fault after it, every 5 minutes, and all the log
and the chat said was "KioskError". Synthetic villa; ids invented."""
from __future__ import annotations

import asyncio

from helpers import make_agent
from kiosk_fake import FakeKiosk
from vesta_agent.kiosk import KioskError
from vesta_shared.store import Store
from vesta_agent.roster import Roster

FM = 222
SENTENCE = "a fault's entity must be one the villa knows"


def run(c):
    return asyncio.run(c)


def _villa(tmp_path, k):
    v = make_agent(tmp_path, {}, roster=Roster.of(fm=[(FM, "JM")]), kiosk=k)
    st = Store(v.s.store_path)
    st.raise_finding("PM-X", "sensor.example_a", "offline", "2026-10-09", "P3", "A offline", {})
    st.raise_finding("PM-X", "sensor.example_b", "offline", "2026-10-09", "P3", "B offline", {})
    return v, st


def test_a_refused_fault_does_not_stop_the_others_and_the_reason_is_logged(tmp_path, caplog):
    k = FakeKiosk()
    v, _ = _villa(tmp_path, k)
    k.refuses("t1", 403, SENTENCE)                                   # the first fault made (t1) is refused
    with caplog.at_level("WARNING", logger="vesta.outcome"):
        run(v.tickets.repair())
    assert k.tickets == [("B offline", "sensor.example_b")]           # the second was still made
    assert SENTENCE in caplog.text and "answered 403" in caplog.text and "KioskError" not in caplog.text


def test_a_refused_change_leaves_the_other_faults_brought_up_to_date(tmp_path, caplog):
    k = FakeKiosk()
    v, st = _villa(tmp_path, k)
    run(v.tickets.repair())
    assert k.titles == {"t1": "A offline", "t2": "B offline"}
    st.raise_finding("PM-X", "sensor.example_a", "offline", "2026-10-10", "P3", "A offline 2 days", {})
    st.raise_finding("PM-X", "sensor.example_b", "offline", "2026-10-10", "P3", "B offline 2 days", {})
    k.refuses("t1", 403, SENTENCE)
    with caplog.at_level("WARNING", logger="vesta.outcome"):
        run(v.tickets.repair())
    assert k.titles == {"t1": "A offline", "t2": "B offline 2 days"}
    assert "Kiosk fault t1 could not be brought up to date: writing the Facility records answered 403: " + SENTENCE in caplog.text


def test_a_kiosk_that_cannot_be_reached_still_ends_the_round(tmp_path, caplog):
    # a refusal is one fault's; a connection refused or a timeout is every fault's — no point trying the next
    k = FakeKiosk()
    v, _ = _villa(tmp_path, k)
    orig, puts = k._req, []

    async def unreached(method, path, body=None):
        if method == "PUT":
            puts.append(path)
            raise KioskError(f"PUT {path}: ClientConnectorError")
        return await orig(method, path, body)
    k._req = unreached
    with caplog.at_level("WARNING", logger="vesta.outcome"):
        run(v.tickets.repair())
    assert k.tickets == [] and puts == ["/agent/v1/fm-data"]          # one try, then the next repair
    assert "ClientConnectorError" in caplog.text


def test_the_refusals_words_reach_the_chat_answer(tmp_path):
    k = FakeKiosk()
    v = make_agent(tmp_path, {}, roster=Roster.of(fm=[(FM, "JM")]), kiosk=k)
    k.refuses("t1", 403, SENTENCE)
    tools = {t.name: t for t in v.toolbox().tool_objects(None, None)}
    out = run(tools["create_ticket"].handler({"title": "Pump weak"}))
    assert out.get("is_error")
    assert out["content"][0]["text"] == f"The Kiosk did not record the fault: writing the Facility records answered 403: {SENTENCE}."



def _owner_villa(tmp_path, k):
    v = make_agent(tmp_path, {}, roster=Roster.of(owner=[(111, "Owner")], fm=[(FM, "JM")]), kiosk=k)
    Store(v.s.store_path).raise_finding("PM-X", "sensor.example_a", "offline", "2026-10-09", "P3", "A offline", {})
    sent = []

    async def carry(result, *a, **kw):
        sent.extend((m["title"], m["text"]) for m in result.get("send", []))
    v.saves_refused.carry_out = carry
    return v, sent


def _minutes_on(k, n):
    """The run began `n` minutes before its last refusal."""
    from datetime import timedelta
    k.saves.first = k.saves.last - timedelta(minutes=n)


def test_the_owner_is_told_when_the_saves_keep_failing_and_when_they_work_again(tmp_path):
    # owner, 2026-12-16: the VESTA UI refused every save for hours; only the log knew
    k = FakeKiosk()
    v, sent = _owner_villa(tmp_path, k)
    for tid in ("t1", "t2", "t3"):                                    # each try makes the next id
        k.refuses(tid, 413, "data payload too large")
    run(v.tickets.repair())
    run(v.saves_refused.check())
    assert sent == [], "a refusal just now is not news yet"
    run(v.tickets.repair())
    _minutes_on(k, 29)
    run(v.saves_refused.check())
    assert sent == [], "29 minutes: not yet"
    _minutes_on(k, 31)                                               # ...but still refused past half an hour
    run(v.saves_refused.check())
    run(v.saves_refused.check())
    assert [t for t, _ in sent] == ["The VESTA UI refuses the VESTA Agent's saves"], "told once"
    assert "the facility record is too large for it" in sent[0][1] and "413" not in sent[0][1]
    k._refused.clear()
    run(v.tickets.repair())
    run(v.saves_refused.check())
    run(v.saves_refused.check())
    assert [t for t, _ in sent][1:] == ["The VESTA UI takes the VESTA Agent's saves again"]


def test_one_fault_refused_alone_is_not_every_save_refused(tmp_path):
    # the reviewer's case: one fault names an entity the VESTA UI does not know (403), every other save still works
    k = FakeKiosk()
    v, sent = _owner_villa(tmp_path, k)
    for tid in ("t1", "t2", "t3"):
        k.refuses(tid, 403, SENTENCE)
    run(v.tickets.repair())
    run(v.tickets.repair())
    assert k.saves.first is None
    run(v.saves_refused.check())
    assert sent == []


def test_a_vesta_ui_that_does_not_answer_is_told_though_no_save_was_tried(tmp_path):
    # the reviewer's case: the repair reads the record first and stops there, so no save is ever attempted
    k = FakeKiosk()
    v, sent = _owner_villa(tmp_path, k)
    k.unreachable = True
    run(v.tickets.repair())
    run(v.tickets.repair())
    _minutes_on(k, 31)
    run(v.saves_refused.check())
    assert [t for t, _ in sent] == ["The VESTA UI refuses the VESTA Agent's saves"]
    assert "it does not answer" in sent[0][1]
    k.unreachable = False
    run(v.tickets.repair())                                          # answering again: the read alone says so
    run(v.saves_refused.check())
    assert [t for t, _ in sent][1:] == ["The VESTA UI takes the VESTA Agent's saves again"]


def test_a_write_refused_while_every_read_works_is_told(tmp_path):
    # the reviewer's case: the VESTA UI's disk full: each read answers, each write answers 500; the read before each
    # write must not end the run
    k = FakeKiosk()
    v, sent = _owner_villa(tmp_path, k)
    for tid in ("t1", "t2", "t3", "t4"):
        k.refuses(tid, 500, "disk full")
    run(v.tickets.repair())
    run(v.tickets.repair())
    assert k.saves.first is not None
    _minutes_on(k, 31)
    run(v.tickets.repair())
    run(v.saves_refused.check())
    assert [t for t, _ in sent] == ["The VESTA UI refuses the VESTA Agent's saves"]
    assert "it reports an error of its own" in sent[0][1]
