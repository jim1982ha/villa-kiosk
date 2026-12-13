"""One saying per thing (owner, 2026-10-11, the laundry door's #21: "few information appears to be redundant and at
different places, so it's hard to understand what the agent wants to say").

The message read: "For: the Owner, P2 Incident: Follow Up #21" / "First time seen on …, to the Owner, JM" / the alert /
"🔶 Laundry Room door unlocked — no longer tracked after 30min ("Repeat after"); the next breach alerts again." /
"Still not clear, and the rule has stopped watching it". Synthetic villa; ids invented."""
from __future__ import annotations

import asyncio
import importlib.util
import os
import re
from datetime import datetime, timedelta, timezone

from helpers import STARTER_SKILLS, bottom as last_line, keep_roster, make_agent, story
from vesta_agent.layout import head_text
from vesta_shared.store import Store
from vesta_agent.roster import Roster

spec = importlib.util.spec_from_file_location("desk27", os.path.join(STARTER_SKILLS, "alert-desk", "scripts", "desk.py"))
desk = importlib.util.module_from_spec(spec)
spec.loader.exec_module(desk)

T0 = datetime(2026, 10, 1, 9, 0, tzinfo=timezone.utc)
OWNER, FM = 111, 222
ALERT = "🔓 Laundry door unlocked\nLaundry lock is locked\nHeld 1min"
GAVE_UP = '🔶 Laundry door unlocked — no longer tracked after 30min ("Repeat after"); the next breach alerts again.'


def ev(phase, **extra):
    return {"blueprint": "critical_condition", "rule_id": "automation.laundry", "incident_id": "automation.laundry-1",
            "phase": phase, "severity": "critical", "label": "Laundry door unlocked", "entities": ["lock.laundry"],
            "mode": "state", "bad_states": ["locked"], **extra}


def test_a_rule_that_gave_up_is_said_once_in_the_desks_words(tmp_path):
    store = Store(str(tmp_path / "s.sqlite"))
    desk.intake(store, ev("opened", summary=ALERT), T0, occupancy_reader=lambda: "x")
    out = desk.intake(store, ev("abandoned", summary=GAVE_UP, still_true=True), T0 + timedelta(minutes=30),
                      occupancy_reader=lambda: "x")
    (owner,) = [s for s in out["send"] if s["to"] == "owner"]
    for m in (owner, out["ha_messages"][0]):
        assert "no longer tracked" not in m["text"] and "Repeat after" not in m["text"]   # Home Assistant's words: gone
        assert m["text"].count("Laundry door unlocked") == 1                              # its name once
        # owner, 2026-10-17 (#45): a still-there notice, sent where an escalation goes — never a second "Escalation sent";
        # its line says its own time, so the words do not repeat it
        assert m["status"] == "Still not fixed (will close itself once fixed or press Done)"
        assert m["stage"] == "still", m
    assert owner.get("keyboard") and [s["to"] for s in out["send"]] == ["owner"]


def test_a_rule_alerting_again_while_open_is_a_still_there_alert_never_a_reminder(tmp_path):
    # owner, 2026-10-17 (#45): "Reminder sent 11:38 to Owner & FM" — the load had moved to another phase and the
    # villa's rule alerted again; a reminder is only the desk's own chase of the facility manager
    store = Store(str(tmp_path / "s.sqlite"))
    desk.intake(store, ev("opened", summary=ALERT), T0, occupancy_reader=lambda: "x")
    out = desk.intake(store, ev("opened", summary=ALERT), T0 + timedelta(hours=2), occupancy_reader=lambda: "x")
    assert out["decision"] == "repeat"
    assert {m["stage"] for m in out["send"] + out["ha_messages"]} == {"still"}


def test_the_heading_names_the_incident_first_and_what_was_sent_to_whom(tmp_path):
    from vesta_shared import result as R
    v = make_agent(tmp_path, {}, roster=Roster.of(owner=[(OWNER, "Jim")], fm=[(FM, "JM")]))
    run = asyncio.run
    run(v.outcome.carry_out({"send": [R.message("fm", ALERT, incident=21, buttons=True, stage="new")]}, "alert-desk"))
    run(v.outcome.carry_out({"send": [R.message("fm", ALERT, incident=21, stage="reminder", status="Reminder")]}, "alert-desk"))
    run(v.outcome.carry_out({"send": [R.message("owner", ALERT, incident=21, stage="escalated", status="x")]}, "alert-desk"))
    # owner, 2026-10-11: "#1-P2 (existing)", "To:", the alert, "Status:" — the history with a dash per line, then where
    # it stands (owner, 2026-10-13: in the same block, and "To:" says roles, never names)
    text = v.tg.sent[-1][1]
    # its title says whom this copy went to (owner, 2026-11-12), on the one first line (owner, 2026-12-07)
    assert text.split("\n")[0] == "#21, Owner (existing)", text
    # its own step on its one bottom line: what, when, to whom (owner, 2026-10-16); Telegram shows where it stands
    # alone (owner, 2026-12-07)
    assert re.fullmatch(r"⚙️ Escalation sent (?:\d\d/\d\d(?:/\d{4})? )?\d\d:\d\d, x \(to: Owner\)", last_line(text)), text
    assert "Alert sent" not in text and "Status:" not in text, text
    # the VESTA UI card tells every step before it, a dash per line, whoever it went to (the incident's one story)
    status_block = "\n".join(story(v, OWNER, 21))
    assert re.fullmatch(r"- Alert sent (?:\d\d/\d\d(?:/\d{4})? )?\d\d:\d\d \(to: FM\)\n"
                        r"- Reminder sent (?:\d\d/\d\d(?:/\d{4})? )?\d\d:\d\d \(to: FM\)\n"
                        r"⚙️ Escalation sent (?:\d\d/\d\d(?:/\d{4})? )?\d\d:\d\d, x \(to: Owner\)", status_block), status_block
    # the FM's chat keeps its reminder: the escalation was not meant for it (owner, 2026-11-20, live #201)
    assert re.fullmatch(r"⚙️ Reminder sent (?:\d\d/\d\d(?:/\d{4})? )?\d\d:\d\d, Reminder \(to: FM\)",
                        last_line(v.thread.shown(21)[FM]["text"])), v.thread.shown(21)[FM]["text"]
    assert not any(w in text for w in ("For:", "First time seen", ", to ", "Follow Up", "-------"))


def test_a_copy_settled_by_a_press_is_headed_closed_once_the_desk_closes_it(tmp_path):
    # owner, 2026-10-11: the group's copy kept "New" above "Done pressed by Fabien" — the press settles every copy, the
    # desk closes the incident just after
    from vesta_shared import result as R
    v = make_agent(tmp_path, {}, roster=Roster.of(fm=[(FM, "Fabien")]))
    st = Store(v.s.store_path)
    iid = st.new_incident("k", "automation.r", "lock.a", "P2", {"message": "Door unlocked"})
    run = asyncio.run
    run(v.outcome.carry_out({"send": [R.message("fm", "Door unlocked", incident=iid, buttons=True, stage="new")]}, "alert-desk"))
    run(v.thread.close(iid, "Done pressed by Fabien on {time}."))                      # the press
    # its status replaced, the copy lists every earlier step — the alert sent — and is no longer "new" (owner,
    # 2026-10-15: a replaced status dropped the step it showed)
    assert v.tg.edits[-1][2].split("\n")[0] == f"#{iid}-P2, FM (existing)"
    assert any(ln.startswith("- Alert sent ") and "(to: FM)" in ln for ln in story(v, FM, iid)), story(v, FM, iid)
    st.update_incident(iid, closed_at=datetime.now(timezone.utc).isoformat(), state="done")   # the desk closes it
    run(v.thread.close(iid, "Done pressed by Fabien on {time}."))                      # the desk's settle
    assert v.tg.edits[-1][2].startswith(f"#{iid}-P2, FM (closed)\n")
    assert v.tg.edits[-1][2].endswith("Done pressed by Fabien at " + v.tg.edits[-1][2].rsplit(" at ", 1)[1])
    n = len(v.tg.edits)
    run(v.thread.close(iid, "x"))
    assert len(v.tg.edits) == n                                                        # once headed so: nothing more


def test_one_result_records_one_history_line_per_kind_of_notice(tmp_path):
    # owner, 2026-10-11: "Escalated … to Jim, Fabien" — Fabien had only been told his own "Need help" was passed on
    from vesta_shared import result as R
    v = make_agent(tmp_path, {}, roster=Roster.of(owner=[(OWNER, "Jim")], fm=[(FM, "Fabien")]))
    run = asyncio.run
    run(v.outcome.carry_out({"send": [R.message("fm", ALERT, incident=4, buttons=True, stage="new")]}, "alert-desk"))
    run(v.outcome.carry_out({"send": [R.message("owner", ALERT, incident=4, stage="escalated", status="over to you"),
                                      R.message("fm", ALERT, incident=4, stage="update", status="owner told")]}, "alert-desk"))
    hist = [(h["stage"], v.notices._roles(h)) for h in v.state.incident_history(4)]
    assert hist == [("new", {"fm"}), ("escalated", {"owner"}), ("update", {"fm"})]


def test_the_bottom_line_shows_the_stage_by_its_icon():
    # owner, 2026-10-11: "⚠️ for New alert, ⚠️ ⚙️ for Follow-up, 🆘 for Need help pressed, ☑️ for Closed if the device logs
    # owner, 2026-11-23: "change the ⚠️ ⚙️ to simply ⚙️": a follow-up wears ⚙️ alone
    # no answers, ✅ for Closed when there is no issue"
    from vesta_agent import layout
    def bottom(head, status="", mark=None):
        return layout.render(layout.parts(head=head, body="Door unlocked", status=status, mark=mark)).rsplit("\n", 1)[1]
    assert bottom("#3-P2 (new)\nTo: JM") == "⚠️ New alert"
    assert bottom("#3-P2 (existing)\nTo: JM", "Reminder: no answer after 15min") == "⚙️ Reminder: no answer after 15min"
    assert bottom("#3-P2 (existing)\nTo: JM", "Need help pressed by Fabien: over to you.", "help") == \
        "🆘 Need help pressed by Fabien: over to you."
    assert bottom("#3-P2 (closed)\nTo: JM", "Done pressed by Fabien. Note: VESTA cannot check this one.",
                  "unchecked") == "☑️ Done pressed by Fabien. Note: VESTA cannot check this one."
    assert bottom("#3-P2 (closed)\nTo: JM", "Cleared on 11/10/2026 10:27.") == \
        "✅ Cleared on 11/10/2026 10:27."
    # the stage's own words, with no moment to give: never a "{time}" shown (owner, 2026-10-19: one closing wording)
    assert bottom("#3-P2 (closed)\nTo: JM") == "✅ Cleared."
    assert bottom("#3-P2 (existing)\nTo: JM", "x", "unchecked") == "⚙️ x"         # ☑️ only on a closure
    # a copy sent before 0.12.152 ("For: JM, P2 Incident: Follow Up #3") is never drawn half old, half new: it gets
    # the new heading whole when it changes (Notices.retitle — test_an_old_copy_gets_the_new_heading_whole)
    # a "For: JM" heading recorded before 0.12.175 is laid out in the one layout, under UNTITLED (owner, 2026-10-12)
    assert layout.render(layout.parts(head="For: JM", body="Weekly report", status="Sent")) == \
        "Message from VESTA, JM\nWeekly report\nSent"
    # a new status brings its own mark: "Need help" replaced by "Done pressed" is no longer 🆘
    helped = layout.parts(head="#3-P2 (closed)\nTo: JM", body="b", status="Need help pressed", mark="help")
    assert layout.render(layout.changed(helped, status="Done pressed by Jim.")).endswith("\n✅ Done pressed by Jim.")


def test_need_help_and_an_unchecked_closure_carry_their_icon_end_to_end(tmp_path):
    v = make_agent(tmp_path, {}, roster=Roster.of(owner=[(OWNER, "Jim")], fm=[(FM, "Fabien")]), skills=["alert-desk"])
    st = Store(v.s.store_path)
    now = datetime.now(timezone.utc)
    iid = desk.intake(st, ev("opened", summary=ALERT), now, occupancy_reader=lambda: "x")["incident_id"]
    asyncio.run(v.outcome.carry_out(desk.reply(st, iid, "need_help", "fm", now, name="Fabien"), "alert-desk"))
    # the owner's escalation says its step first (owner, 2026-10-16): "🆘 Escalation sent … to Owner — Need help …"
    assert all(t.rsplit("\n", 1)[1].startswith("🆘 ") and " (Fabien)" in t.rsplit("\n", 1)[1]
               for _, t, _ in v.tg.sent[-2:])
    asyncio.run(v.outcome.carry_out(desk.reply(st, iid, "done", "owner", now, name="Jim"), "alert-desk"))
    assert v.tg.edits[-1][2].rsplit("\n", 1)[1].startswith("✅ Done at ")     # the owner's copy, settled
    # 10min later the lock does not answer: closed, not checked
    class Silent:
        def states(self, ids):
            return {}
    asyncio.run(v.outcome.carry_out(desk.tick(st, now + timedelta(minutes=11), client=Silent()), "alert-desk"))
    assert v.tg.sent[-1][1].rsplit("\n", 1)[1].startswith("☑️ Done (Jim). Note: VESTA cannot check this one")


def test_telegram_shows_the_title_in_bold_the_alert_quoted_and_the_status_quoted_in_italics_in_one_block():
    # owner, 2026-10-11: "the first line underlined", "text inside each section in quote style", "everything below the
    # Status line in italic" — Telegram's own markers over the text sent as it is (no markup to break on "<" or "_").
    # Owner, 2026-10-13: the title in bold (underlined, it read as a link); the history and where it stands ONE block
    from vesta_agent import layout
    from vesta_agent.telegram import Telegram
    from vesta_shared.message_layout import telegram_entities
    from vesta_shared.messaging import tg_len
    tg, calls = Telegram("t0k3n"), []

    async def api(method, **data):
        calls.append((method, data))
        return {"message_id": 7}
    tg.api = api
    alert = "🚪 Gate <relay> released\nGate_Relay is off\nWhat to do: check it."
    history = "- Alert sent 11/10/2026 05:23 to Owner & Facility Manager\n- Escalation sent 11/10/2026 05:23 to Owner"
    bottom = "⚙️ Still not right when the alert stopped watching it on 11/10/2026 05:23."
    status = f"{history}\n{bottom}"
    # owner, 2026-12-07: whom it is to in its title, its ONE bottom line under the alert, no "Status:"
    text = f"#1-P2, Owner (existing)\n{alert}\n{bottom}"
    asyncio.run(tg.send(1, text))
    asyncio.run(tg.edit(1, 7, text))
    asyncio.run(tg.send(1, "The pool is fine: 27 °C."))                          # an answer to a person: no heading
    (m1, d1), (m2, d2), (m3, d3) = calls

    def at(part):
        return tg_len(text[:text.index(part)])
    assert m1 == "sendMessage" and d1["text"] == text and d1["entities"] == [
        {"type": "bold", "offset": 0, "length": tg_len("#1-P2, Owner (existing)")},
        {"type": "blockquote", "offset": at(alert), "length": tg_len(alert)},
        {"type": "blockquote", "offset": at(bottom), "length": tg_len(bottom)},
        {"type": "italic", "offset": at(bottom), "length": tg_len(bottom)}]
    assert m2 == "editMessageText" and d2["entities"] == d1["entities"]
    assert "entities" not in d3                                                   # not in the layout: as it is
    # every other message sent on its own is in the same layout, so styled the same (owner, 2026-10-12: one layout)
    request = layout.render(layout.parts(head="Approval request\nTo: Owner", lead="Intrusion suspected.", body="Turn on Siren?",
                                         status="Waiting for approval by the owner"))
    # whom it is to in its title, as an alert's (owner, 2026-12-08), where it stands its last line, no "Status:"
    assert request == ("Approval request, Owner\nIntrusion suspected.\nTurn on Siren?\n"
                       "Waiting for approval by the owner")
    assert [e["type"] for e in telegram_entities(request)] == ["bold", "blockquote"], telegram_entities(request)
    # the first alert, drawn by the layout: its title, its quote, its bottom line in italics
    first = layout.render(layout.parts(head=layout.head("#1-P2", "Jim", word="new"), body="Door unlocked"))
    assert first == "#1-P2, Jim (new)\nDoor unlocked\n⚠️ New alert", first
    assert [e["type"] for e in telegram_entities(first)] == ["bold", "blockquote", "blockquote", "italic"]
    # a message sent before 2026-12-07, its lines under "Status:", is still styled as it was when edited
    old = f"#1-P2 (existing)\nTo: Owner\n{alert}\nStatus:\n{status}"
    assert [e["type"] for e in telegram_entities(old)] == ["bold", "blockquote", "blockquote", "italic"]


def test_one_incident_one_picture_in_every_chat_of_the_same_people(tmp_path):
    # owner, 2026-10-11: "this should be exactly the same, since we are speaking about the same incident" — kept for
    # every chat a step went to; for the others reversed on 2026-10-18 (#55), back on 2026-11-07 (#146-P2), and
    # reversed again on 2026-11-20 (live #201): a reminder to the facility managers leaves the owner's group as it was
    from vesta_shared import result as R
    GROUP, JM2 = -100123, 333
    v = make_agent(tmp_path, {}, roster=Roster.of(owner=[(GROUP, "VillaGroup")], fm=[(FM, "Fabien"), (JM2, "JM")]))
    run = asyncio.run
    run(v.outcome.carry_out({"send": [R.message("owner", ALERT, incident=5, buttons=True, stage="new"),
                                      R.message("fm", ALERT, incident=5, buttons=True, stage="new")]}, "alert-desk"))
    run(v.outcome.carry_out({"send": [R.message("fm", ALERT, incident=5, buttons=True, stage="reminder",
                                                status="No answer after 15min")]}, "alert-desk"))
    shown = {c: r["text"] for c, r in v.thread.shown(5).items()}
    assert set(shown) == {GROUP, FM, JM2} and shown[FM] == shown[JM2], shown     # the two FMs: one picture
    text = shown[FM]
    # whom this copy went to (owner, 2026-11-12: the reminder, to the FM), never a name (owner, 2026-10-13)
    assert text.startswith("#5, FM (existing)\n") and \
        re.search(r"\n⚙️ Reminder sent (?:\d\d/\d\d(?:/\d{4})? )?\d\d:\d\d, No answer after 15min \(to: FM\)$", text), text
    # the group: neither sent the reminder nor edited, its buttons kept (owner, 2026-11-20, live #201)
    first_group = next(t for c, t, _ in v.tg.sent if c == GROUP)
    assert not [c for c, _, _ in v.tg.sent[3:] if c == GROUP] and first_group.startswith("#5, Owner & FM (new)\n")
    assert not [e for e in v.tg.edits if e[0] == GROUP] and shown[GROUP] == first_group, shown[GROUP]
    group = v.thread.shown(5)[GROUP]
    assert group["buttons"] and not group["settled"]


def test_a_close_reaches_a_copy_without_buttons_too(tmp_path):
    # one incident, one picture (owner, 2026-10-11): a copy sent without buttons kept its old status at a close
    from vesta_shared import result as R
    v = make_agent(tmp_path, {}, roster=Roster.of(owner=[(OWNER, "Jim")], fm=[(FM, "Fabien")]))
    asyncio.run(v.outcome.carry_out({"send": [R.message("owner", ALERT, incident=6, stage="new"),
                                              R.message("fm", ALERT, incident=6, buttons=True, stage="new")]}, "x"))
    assert not v.thread.shown(6)[OWNER]["buttons"]
    asyncio.run(v.thread.close(6, "Done on {time} (Fabien)."))
    # its status replaced: the copy is "existing" (its icon ⚙️) and keeps the alert sent (owner, 2026-10-15)
    assert all(r["text"].rsplit("\n", 1)[1].startswith("⚙️ Done at ") for r in v.thread.shown(6).values())
    assert all(story(v, c, 6)[0].startswith("- Alert sent ") for c in v.thread.shown(6)), v.thread.shown(6)


def test_an_old_copy_gets_the_new_heading_whole(tmp_path):
    # review 28: a copy sent before 0.12.152, settled, showed the old heading with the new icons and no style
    v = make_agent(tmp_path, {}, roster=Roster.of(fm=[(FM, "Fabien")]))
    head = head_text(v.notices.retitle(9, "For: Fabien, P2 Incident: Follow Up #9\nAlert sent on 09/10/2026 13:12, to Fabien", FM))
    assert head.split("\n")[:2] == ["#9 (new)", "To: FM"]


def test_the_history_names_roles_and_keeps_its_first_alert(tmp_path):
    # review 28: after 20 notices the first alert vanished without a word. Owner, 2026-10-13: roles, never names — a
    # person leaving the People list changes nothing
    v = make_agent(tmp_path, {}, roster=Roster.of(fm=[(FM, "Fabien"), (444, "Ketut")]))
    v.notices.record(5, "new", [(FM, "fm"), (444, "fm")])
    keep_roster(v.s, Roster.of(fm=[(FM, "Fabien"), (555, "Made")]))     # Ketut gone from the Kiosk's list, Made in
    for i in range(25):
        # two kinds in turn: the same step in a row is ONE line, counted (owner, 2026-11-06)
        v.notices.record(5, ("reminder", "escalated")[i % 2], [(FM, "fm"), (555, "fm")])
    assert head_text(v.notices.heading(FM, 5, "fm")).split("\n")[1] == "To: FM"
    lines = v.notices.history_lines(5)                  # the incident's story, as the VESTA UI card tells it
    assert lines[0].startswith("- Alert sent ") and lines[0].endswith(" (to: FM)")
    assert lines[1] == "- … 7 earlier notices" and len(lines) == 20


def test_a_heading_is_facts_and_a_heading_stored_as_text_reads_the_same():
    from vesta_agent import layout
    from vesta_shared.message_format import UNTITLED
    # architecture review, 2026-10-17: the heading was written as text and read back by patterns; it is facts now, and
    # a copy recorded before (0.12.229 and earlier) is read once, into the same facts — drawn the same, ✅ and all
    # its Status lines left out (the incident's story is the one list: 2026-12-14), the day they were written kept
    old = "#3-P2 (closed)\nTo: Owner & FM\n- Alert sent 16/10/2026 18:03 to Owner & FM"
    h = layout.head("#3-P2", "Owner & FM", "closed", day="2026-10-16")
    assert layout.head_of(old) == h and layout.head_text(h) == old.rsplit("\n", 1)[0]
    for head in (old, h):
        text = layout.render(layout.parts(head=head, body="Door unlocked", status="Cleared."))
        assert text.split("\n")[0] == "#3-P2, Owner & FM (closed)" and text.endswith("\n✅ Cleared."), text
    assert layout.head_of("For: JM") == layout.head(UNTITLED, "JM")
    assert layout.head_of("Approval request\nTo: Owner")["word"] is None
    # a title that only LOOKS like a stage is never read as one once it is facts
    odd = layout.head("Pump (closed)", "Owner")
    assert layout.render(layout.parts(head=odd, body="b", status="s")).endswith("\ns")


def test_each_chat_takes_only_the_steps_meant_for_it_and_the_card_tells_every_step(tmp_path):
    # owner, 2026-11-20, live #201 (reversing 2026-11-07 #146-P2 "every copy the same lines"): the owner's group, joined
    # at the escalation, was edited at every reminder and still-there alert sent to the FM, its bottom line "Still-there
    # alert sent 11:29 (to: FM)". Each chat takes the steps meant for it; the VESTA UI card, everyone's, tells every one
    # (architecture review 2026-12-14, item 2: one story per incident, the per-chat lists nobody saw gone)
    from vesta_shared import result as R
    GROUP = -100123
    v = make_agent(tmp_path, {}, roster=Roster.of(owner=[(GROUP, "VillaGroup")], fm=[(FM, "Wayan")]))
    run = asyncio.run

    def send(*msgs):
        run(v.outcome.carry_out({"send": [R.message(to, ALERT, incident=9, buttons=True, stage=st, status=st)
                                          for to, st in msgs]}, "alert-desk"))
    send(("fm", "new"))
    send(("fm", "reminder"))
    send(("owner", "escalated"))
    send(("owner", "still"), ("fm", "still"))

    # the tablet's card is everyone's: every step, the one its bottom line says under them
    card = v.state.incident_card(9)["parts"]
    told = [ln.split(" ")[1] + ln[ln.rindex(" (to:"):] for ln in v.notices.history_lines(9, 1)]
    assert told == ["Alert (to: FM)", "Reminder (to: FM)", "Escalation (to: Owner)"], told
    assert len(card["story"]) == len(told) and card["status"].startswith("Still-there alert sent"), card
    # a step to the FM alone: nothing in the group, neither a message nor an edit; its bottom line stays its own
    group = v.thread.shown(9)[GROUP]["text"]
    edits, sent = len(v.tg.edits), len(v.tg.sent)
    send(("fm", "reminder"))
    assert not [e for e in v.tg.edits[edits:] if e[0] == GROUP] and not [s for s in v.tg.sent[sent:] if s[0] == GROUP]
    assert v.thread.shown(9)[GROUP]["text"] == group and "Reminder" not in group.rsplit("\n", 1)[1], group
    assert "Reminder" in v.thread.shown(9)[FM]["text"].rsplit("\n", 1)[1], v.thread.shown(9)[FM]["text"]
