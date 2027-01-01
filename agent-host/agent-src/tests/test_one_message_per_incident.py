"""One message per incident per chat (owner, 2026-10-09): "only show the latest message for a given incident, so
the Telegram channel is not overflowed", each message recalling the original alert, the incident's number always
there and always written the same way — Home Assistant's own alert included. Synthetic villa; ids invented."""
from __future__ import annotations

import re

from vesta_shared import status_words
from vesta_shared.timeutil import villa_time

import asyncio
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
import yaml

from helpers import bottom, make_agent, body, status, story
from ha_fake import FakeHA, tool
from telegram_fake import BOT
from vesta_agent import app
from vesta_agent.ha_events import CONTEXT_KEY
from vesta_agent.roster import Roster

pytestmark = pytest.mark.usefixtures("one_reminder")      # its cards are read with a reminder on them

SHIPPED_STOP_FINISH_S = app.STOP_FINISH_S
OWNER, FM = 111, 222
GROUP, FM_CHAT = -100123, 222
SUMMARY = "🔓 Laundry door unlocked\nLaundry lock is unlocked\nHeld 1min"


def run(coro):
    return asyncio.run(coro)


@pytest.fixture
def agent(tmp_path):
    v = make_agent(tmp_path, {}, roster=Roster.of(owner=[(OWNER, "Owner"), (GROUP, "Owner chat")], fm=[(FM, "Wayan"), (FM_CHAT, "Facility manager chat")]), skills=["alert-desk"],
                   reader=FakeHA(tools=[tool("ha_get_state")]))
    v.bot_username = BOT["username"]
    return v


def ha_alert(v, context="RUN-1", mid=500):
    """What Home Assistant does: its rule's message in the group (telegram_sent), then the rule's event — one run,
    one context."""
    run(v.on_ha_event("telegram_sent", {"chat_id": GROUP, "message_id": mid, "bot": BOT, CONTEXT_KEY: context}))
    run(v.on_ha_event("vesta_critical_event", {
        "blueprint": "critical_condition", "rule_id": "automation.critical_condition_laundry",
        "incident_id": "automation.critical_condition_laundry-1", "phase": "opened", "severity": "critical",
        "label": "Laundry door unlocked", "entities": ["lock.laundry"], "summary": SUMMARY,
        "timestamp": datetime.now(timezone.utc).isoformat(), CONTEXT_KEY: context}))


def tick(v, minutes):
    sk = v.skills.get("alert-desk")
    at = (datetime.now(timezone.utc) + timedelta(minutes=minutes)).isoformat()
    run(v.run_code_job(sk, f"desk.py tick --now {at}", 60))


def shown(v, chat):
    """What the chat shows now: every message sent there that was not deleted since (its latest text, edits
    included)."""
    ids, texts = [], {}
    n = 1000
    for c, text, _kb in v.tg.sent:
        n += 1
        if c == chat:
            ids.append(n); texts[n] = text
    for c, mid, text in v.tg.edits:
        if c == chat:
            texts[mid] = text
            if mid not in ids:
                ids.append(mid)                # Home Assistant's own message, rewritten
    gone = {mid for c, mid in v.tg.deleted if c == chat}
    return [texts[m] for m in ids if m not in gone]


def test_home_assistants_alert_takes_the_incidents_number(agent):
    ha_alert(agent)
    (grp,) = shown(agent, GROUP)
    assert re.match(r"#1-P2, [^\n]+ \(new\)\n", grp) and status(grp) == "" and body(grp).startswith("🔓") and SUMMARY in grp and "What to do" not in grp
    (fm,) = shown(agent, FM_CHAT)
    assert status(fm) == "" and body(fm).startswith("🔓") and SUMMARY in fm and "Press Done" not in fm and "Reply Done" not in fm


def test_each_chat_keeps_only_the_latest_message_and_it_recalls_the_alert(agent):
    ha_alert(agent)
    tick(agent, 20)                            # the reminder replaces the alert in the FM's chat
    (fm,) = shown(agent, FM_CHAT)
    # the step says itself — what, when, to whom — before the desk's words (owner, 2026-10-16, #43)
    assert re.fullmatch(r"Reminder sent (?:\d\d/\d\d(?:/\d{4})? )?\d\d:\d\d, No answer after 15min", status(fm)) \
        and SUMMARY in fm and "What to do" not in fm
    assert agent.tg.sent[-1][2], "the reminder carries the buttons"
    tick(agent, 50)                            # the escalation replaces Home Assistant's alert in the owner's chat
    (grp,) = shown(agent, GROUP)
    assert re.fullmatch(r"FM alerted at (?:\d\d/\d\d(?:/\d{4})? )?\d\d:\d\d, Escalation sent at (?:\d\d/\d\d(?:/\d{4})? )?\d\d:\d\d",
                        status(grp)) and SUMMARY in grp
    # the escalation rings (owner, 2026-12-31): sent again with its sound, the copy it replaces taken away
    assert (GROUP, 500) in agent.tg.deleted and agent.tg.sent[-1][0] != FM_CHAT
    assert len(shown(agent, FM_CHAT)) == 1     # the FM's reminder is untouched by the owner's message


def test_an_answer_replaces_the_alert_where_it_was_given(agent):
    ha_alert(agent)
    tick(agent, 20)
    reminder = 1000 + len(agent.tg.sent)
    iid = agent.tg.sent[-1][2]["inline_keyboard"][0][0]["callback_data"].split(":")[1]
    run(agent.on_ha_event("telegram_callback", {"id": "cb", "data": f"i:{iid}:done", "chat_id": FM_CHAT, "user_id": FM,
                                                "message": {"message_id": reminder, "chat": {"id": FM_CHAT}}, "bot": BOT}))
    (fm,) = shown(agent, FM_CHAT)
    # the alert first, then where it stands, with when (owner, 2026-10-10) — and no promise of a check this alert's rule
    # gives no states for (architecture review 23: "will check it stays quiet" was never kept)
    # who pressed it by name, as the button's own footer says it (owner, 2026-10-11)
    assert re.fullmatch(r"Done (?:on|at) (?:\d\d/\d\d(?:/\d{4})? )?\d\d:\d\d \(Wayan\)\. Watch 4h\.", status(fm)) \
        and body(fm).index(SUMMARY) < fm.index("Done at ")


def test_a_message_past_telegrams_48_hours_becomes_a_pointer(agent):
    ha_alert(agent)
    agent.tg.refuse.add("delete")
    tick(agent, 20)
    first_fm = next(n for n, (c, _t, _k) in enumerate(agent.tg.sent, start=1001) if c == FM_CHAT)
    assert (FM_CHAT, first_fm, "#1-P2 · see the newer message below.") in agent.tg.edits


def test_the_owner_and_the_fm_in_one_chat_get_one_message_with_the_buttons(agent):
    from vesta_shared import result as R
    res = {"send": [R.message("owner", "Incident #9 · New alert\nx"),
                    R.message("fm", "Incident #9 · New alert\nx\nPress Done or Need help.", incident=9, buttons=True),
                    R.message("owner", "Incident #9 · New alert\nx", incident=9)], "incident_id": 9}
    from vesta_agent.routing import Routing
    route = Routing(agent.policy())
    route.target = lambda to, origin=None, language=None: {"owner": [GROUP], "fm": [FM_CHAT]}[to]
    kept, _ = route.deliveries(res["send"])
    assert [m.get("keyboard") for _, m, _ in kept] == [None, True, None]       # different chats: all three kept
    route.target = lambda to, origin=None, language=None: [GROUP]                          # the owner and the FM share the group
    kept, _ = route.deliveries(res["send"])
    assert [(m.get("keyboard"), roles) for _, m, roles in kept if m.get("incident_id")] == [(True, {"owner", "fm"})]


def test_home_assistants_messages_of_another_run_are_never_taken(agent):
    run(agent.on_ha_event("telegram_sent", {"chat_id": GROUP, "message_id": 777, "bot": BOT, CONTEXT_KEY: "OTHER"}))
    ha_alert(agent, context="RUN-1", mid=500)
    assert all(mid != 777 for _c, mid, _t in agent.tg.edits) and (GROUP, 777) not in agent.tg.deleted


def test_need_help_reaches_the_owner_with_the_buttons_to_answer(agent):
    # architecture review 12 (live defect): the owner's escalation lost its buttons the moment it arrived — the
    # answer's settle ran after its sends and edited every message holding the buttons, the new one included
    ha_alert(agent)
    tick(agent, 20)                                                     # the FM's reminder, with the buttons
    reminder = 1000 + len(agent.tg.sent)
    iid = agent.tg.sent[-1][2]["inline_keyboard"][0][0]["callback_data"].split(":")[1]
    run(agent.on_ha_event("telegram_callback", {"id": "cb", "data": f"i:{iid}:need_help", "chat_id": FM_CHAT, "user_id": FM,
                                                "message": {"message_id": reminder, "chat": {"id": FM_CHAT}}, "bot": BOT}))
    owner = agent.thread.shown(int(iid))[GROUP]
    assert owner["buttons"] and not owner["settled"], owner
    # the escalation's step to the owner only — never the presser's chat, which got the answer (owner, 2026-10-16)
    assert re.fullmatch(r"Escalation sent .+, Need help at .+ \(Wayan\): Owner is asked to act\.",
                        status(owner["text"])) and SUMMARY in owner["text"]
    # a person's Need help forwarded rings (owner, 2026-11-09): a new message with its sound, its buttons with it
    assert owner["mid"] > reminder and (GROUP, owner["mid"]) not in agent.tg.silent and owner.get("kb"), \
        "it rings: a new message, its buttons there"
    (fm,) = shown(agent, FM_CHAT)
    # the same sentence in every chat (2026-10-11); the owner's copy, the escalation, says its step first (2026-10-16)
    # each message says the minute it was sent: the two may fall either side of one (2027-01-02, 19:58 and 19:59)
    untimed = lambda said: re.sub(r"\d\d:\d\d", "", said)  # noqa: E731
    assert untimed(status(owner["text"])).endswith(", " + untimed(status(fm)))
    # the Kiosk's card tells the same story, through the wiring the app gives its tickets (owner, 2026-10-14), from the
    # alert sent on (ticket 19 of "One inbox") — and Telegram's Status the same events in the same words: the press,
    # then the escalation; never an "Update sent" (architecture review, 2026-10-15)
    notes = [x["note"] for x in agent.tickets.story(int(iid))]
    assert notes == ["Alert sent (to: FM)", "Reminder sent (to: FM)",
                     "🆘 Need help on Telegram (Wayan)", "Escalation sent (to: Owner)"], notes
    # the VESTA UI card tells every step before its bottom line, the escalation — the press said by that answer while
    # nothing but its escalation follows it (architecture review 23, card 4: said twice)
    lines = story(agent, GROUP, int(iid))[:-1]
    kinds = [next((k for k in ("Alert sent", "Reminder sent", "🆘 Need help on", "Escalation sent")
                   if ln.startswith("- " + k)), ln) for ln in lines]
    assert kinds == ["Alert sent", "Reminder sent"], lines


def test_a_second_close_changes_nothing_and_the_records_are_pruned_with_the_others(agent):
    ha_alert(agent)
    iid = 1
    # the FM's alert and Home Assistant's, taken over WITH the buttons (owner, 2026-10-10: every message of an open alert)
    assert run(agent.thread.close(iid, "Done pressed by FM on {time}")) == 2
    assert run(agent.thread.close(iid, "Done pressed by FM on {time}")) == 0
    from datetime import datetime, timedelta, timezone
    soon = (datetime.now(timezone.utc) + timedelta(minutes=1)).isoformat()
    agent.state.prune(runs_before="1970", records_before=soon)
    assert agent.thread.shown(iid) == {}


def test_every_message_of_an_open_alert_has_its_buttons_in_every_chat(agent):
    # owner, 2026-10-10: "the user shall not have to type to reply anything" — the group's copy of incident #9 was Home
    # Assistant's own alert, taken over without the buttons and saying "Reply Done"
    ha_alert(agent)
    group_edit = next(kb for (c, mid, _), kb in zip(agent.tg.edits, agent.tg.edit_keyboards) if c == GROUP and mid == 500)
    assert group_edit and all(b["callback_data"].startswith("i:1:") for b in group_edit["inline_keyboard"][0])
    assert all("Reply Done" not in t for _, t, _ in agent.tg.sent) and all("Reply Done" not in t for _, _, t in agent.tg.edits)
    # a message about it with no buttons asked for still gets them while it is open
    from vesta_shared import result as R
    run(agent.outcome.carry_out({"send": [R.message("owner", "Incident #1 · still open", incident=1)]}, "alert-desk"))
    assert agent.tg.sent[-1][2], "an open alert's message carries its buttons"
    # the VESTA UI card says that message once: in its bottom line, never again as a Status line above it
    card = agent.state.incident_card(1)["parts"]
    told = "\n".join(map(str, card.get("story") or []))
    assert "Update sent" not in told, told


def test_every_notice_has_one_heading_with_the_incidents_history(agent):
    # owner, 2026-10-10: one heading for every notice. 2026-10-11 (#21: "redundant and at different places"), in the
    # order the owner drew: "#7 (existing)", "To: Wayan", the alert, then "Status:" — the history ("- Alert sent
    # 11/10/2026 09:57 to Wayan") and where it stands, each a block — never "For: the Owner, Incident: Follow Up #7"
    from vesta_shared import result as R
    run(agent.outcome.carry_out({"send": [R.message("fm", "Pump stopped", incident=7, buttons=True, stage="new")]}, "alert-desk"))
    first = agent.tg.sent[-1][1]
    # owner, 2026-12-07: whom it is to in its title, its one bottom line under the alert, no "Status:"
    assert re.fullmatch(r"#7, .+ \(new\)\nPump stopped\n⚠️ New alert", first), first
    run(agent.outcome.carry_out({"send": [R.message("owner", "Still stopped", incident=7, buttons=True,
                                                    stage="escalated")]}, "alert-desk"))
    owner_chat, later = agent.tg.sent[-1][:2]
    # in the owner's chat: "To:" names whom this copy went to (owner, 2026-11-12); its "Status:" the first alert, the
    # FM's, and its own steps (owner, 2026-11-20, live #201: each chat its own lines)
    assert re.fullmatch(r"#7, Owner \(escalation\)\nStill stopped\n"
                        r"⚙️ Escalation sent (?:on|at) (?:\d\d/\d\d(?:/\d{4})? )?\d\d:\d\d", later), later
    assert re.fullmatch(r"- Alert sent (?:\d\d/\d\d(?:/\d{4})? )?\d\d:\d\d \(to: FM\)\n⚙️ Escalation sent (?:on|at) (?:\d\d/\d\d(?:/\d{4})? )?\d\d:\d\d",
                        "\n".join(story(agent, owner_chat, 7))), story(agent, owner_chat, 7)
    # the FM's copy is left as it was: the escalation was not meant for it (owner, 2026-11-20, live #201)
    assert agent.thread.shown(7)[FM_CHAT]["text"] == first, agent.thread.shown(7)[FM_CHAT]["text"]


def test_a_fault_closed_in_the_kiosk_says_who_and_when_on_telegram():
    # owner, 2026-10-10: a Close in the Cockpit must act on the Telegram messages like a button: who, and when
    # (the alert desk tells it, Notes.KIOSK_CLOSED, with its watch: test_cockpit_close_told_by_desk)
    from vesta_shared import kiosk_words
    note = kiosk_words.closed("Facility manager", "2026-10-10T09:13:00.000Z", "Asia/Singapore", end=True)
    assert note == "Done in the Cockpit on 10/10/2026 17:13 (Facility manager)."
    assert kiosk_words.closed("", None, "UTC", end=True) == "Done in the Cockpit on {time}."   # an older Kiosk: noticed now


def test_the_kiosk_is_read_every_five_minutes(agent, monkeypatch):
    # it was read at start, at 01:30 and after the night check only: an alert closed in the Cockpit kept its buttons
    from vesta_agent import app as app_module
    calls = []

    async def repair():
        calls.append(1)
        return 0
    agent.tickets.repair = repair
    # villa_devices: at a minute ending in 0 housekeeping reads the tool list again, and its toolbox asks for it
    agent.kiosk = type("K", (), {"enabled": True, "villa_devices": None})()
    clock = [datetime(2026, 10, 10, 9, 38, 5, tzinfo=timezone.utc)]
    agent.kiosk_faults_every.clock = lambda: clock[0]
    run(agent.housekeeping())
    clock[0] += timedelta(seconds=60)
    run(agent.housekeeping())                                          # a minute later: not again
    clock[0] += timedelta(seconds=app_module.KIOSK_EVERY_S)
    run(agent.housekeeping())
    assert len(calls) == 2


def test_the_kiosk_answer_gives_who_closed_a_fault_and_when():
    # the real reader of the Kiosk's Facility records (the fake skips it): the close's profile and moment reach the note
    from kiosk_fake import FakeKiosk
    k = FakeKiosk(
        {"id": "va-1", "title": "Door", "status": "resolved", "resolvedAt": "2026-10-10T09:13:00.000Z",
         "updates": [{"at": "2026-10-10T09:13:00.000Z", "status": "resolved", "by": "Owner", "photoIds": []}]},
        {"id": "va-2", "title": "Pump", "status": "open"})
    held = run(k.held_tickets())
    assert held["va-1"]["by"] == "Owner" and held["va-1"]["resolved_at"] == "2026-10-10T09:13:00.000Z"
    assert held["va-2"]["by"] == "" and held["va-2"]["status"] == "open"


def test_a_press_puts_where_it_stands_last_in_place_of_the_old_status():
    # owner, 2026-10-10: "the update of the message (when clicked) shall appear at the bottom", with its time — never
    # stacked under an older status; under "Status:" since 2026-10-12 (one layout, the "-------" line retired)
    from vesta_agent import layout
    reminder = layout.parts(head="Approval request\nTo: JM_FM", body="Door left open\nWhat to do: close it",
                            status="Reminder: no answer after 15min")
    assert layout.render(layout.changed(reminder, status="Done pressed by JM_O on 10/10/2026 15:04")) == \
        "Approval request, JM_FM\nDoor left open\nWhat to do: close it\nDone pressed by JM_O on 10/10/2026 15:04"
    new = layout.parts(head="#14-P2 (closed)\nTo: JM_FM", body="Door left open")
    assert layout.render(layout.changed(new, status="Done pressed by JM_O on 10/10/2026 15:04")) == \
        "#14-P2, JM_FM (closed)\nDoor left open\n✅ Done pressed by JM_O on 10/10/2026 15:04"
    # architecture review 19: the parts are kept, never cut out of the text — an alert holding its own "-------" line
    # keeps its end at a press, and a request's lead (why it is asked) stays when its body says what became of it
    odd = layout.parts(head="Siren request\nTo: JM_FM", body="Pump log:\n\nStatus:\nstopped at 03:00")
    assert layout.render(layout.changed(odd, status="Done")).endswith("Pump log:\n\nStatus:\nstopped at 03:00\nDone")
    siren = layout.parts(head="Approval request\nTo: the Owner", lead="Intrusion suspected: 2 sensors.", body="Turn on Siren?",
                         status="Waiting for approval")
    assert layout.render(layout.changed(siren, status="Approved by JM", body="Turned on Siren.")) == \
        "Approval request, the Owner\nIntrusion suspected: 2 sensors.\nTurned on Siren.\nApproved by JM"


def test_home_assistants_cleared_in_time_message_says_cleared_with_its_time(agent):
    # architecture review 23: its "✅ cleared just inside the limit", taken over, read "🔶 no longer tracked"
    ha_alert(agent)
    run(agent.on_ha_event("telegram_sent", {"chat_id": GROUP, "message_id": 600, "bot": BOT, CONTEXT_KEY: "RUN-2"}))
    run(agent.on_ha_event("vesta_critical_event", {
        "blueprint": "critical_condition", "rule_id": "automation.critical_condition_laundry",
        "incident_id": "automation.critical_condition_laundry-1", "phase": "abandoned", "severity": "critical",
        "label": "Laundry door unlocked", "entities": ["lock.laundry"], "still_true": False,
        "summary": "🔶 Laundry door unlocked — no longer tracked after 30min", CONTEXT_KEY: "RUN-2",
        "timestamp": datetime.now(timezone.utc).isoformat()}))
    adopted = [t for c, mid, t in agent.tg.edits if (c, mid) == (GROUP, 600)]
    assert adopted and re.fullmatch(r"Cleared (?:on|at) (?:\d\d/\d\d(?:/\d{4})? )?\d\d:\d\d: back to normal when the alert stopped "
                                    r"watching it\. Watch 4h\.", status(adopted[-1]))


def test_a_button_the_skill_renames_still_answers_the_alert(agent):
    # architecture review, 2026-10-13: the engine drew "Done" and handed the desk the LABEL, which the desk read back by
    # its first word — renamed on one side, a press became "Noted from …" and the alert stayed open with no button.
    # The buttons are the skill's (skill.yaml `buttons`); a press passes its option.
    import os
    import yaml
    path = os.path.join(agent.skills.dir, "alert-desk", "skill.yaml")
    spec = yaml.safe_load(open(path, encoding="utf-8"))
    spec["buttons"][0]["label"] = "Fait"
    del spec["buttons"][0]["icon"]
    with open(path, "w", encoding="utf-8") as fh:
        yaml.safe_dump(spec, fh, allow_unicode=True)
    ha_alert(agent)
    tick(agent, 20)
    kb = agent.tg.sent[-1][2]["inline_keyboard"][0]
    assert [b["text"] for b in kb] == ["Fait", "👌", "🎫", "🆘"]
    iid = kb[0]["callback_data"].split(":")[1]
    run(agent.on_ha_event("telegram_callback", {"id": "cb", "data": kb[0]["callback_data"], "chat_id": FM_CHAT,
                                                "user_id": FM, "bot": BOT,
                                                "message": {"message_id": 1000 + len(agent.tg.sent), "chat": {"id": FM_CHAT}}}))
    (fm,) = shown(agent, FM_CHAT)
    assert re.fullmatch(r"Fait (?:on|at) (?:\d\d/\d\d(?:/\d{4})? )?\d\d:\d\d \(Wayan\)\. Watch 4h\.", status(fm))
    from vesta_shared.store import Store
    assert Store(agent.s.store_path).incident(int(iid))["closed_at"]


def test_two_posts_of_one_incident_at_once_leave_one_copy_in_the_chat(tmp_path):
    # architecture review scan 1, 2026-10-19 (#55 twice in the owner's group): a post read the chat's record, waited on
    # Telegram's delete, then wrote its own — two at once both read the same record, and one new message was left with
    # nothing pointing at it. The thread changes one incident's copies one at a time.
    from vesta_agent.incident_thread import IncidentThread
    from vesta_agent.state import State
    shown: set[int] = {1}                                   # the chat's messages: message 1 is #55's copy on record

    async def delete(_chat, mid):
        await asyncio.sleep(0)                              # Telegram answers later: the other task runs meanwhile
        shown.discard(mid)
        return True

    async def edit(*_a):
        await asyncio.sleep(0)
        return True
    ids = iter((1, 2, 3))

    async def send(_chat, _text, **_how):
        mid = next(ids)
        shown.add(mid)
        return mid
    th = IncidentThread(State(str(tmp_path / "s.db")), "UTC", edit=edit, delete=delete, send=send)
    asyncio.run(th.deliver(55, GROUP, "x", {"body": "x"}))

    async def both():
        await asyncio.gather(th.deliver(55, GROUP, "a", {"body": "a"}), th.deliver(55, GROUP, "b", {"body": "b"}))
    asyncio.run(both())
    assert shown == {th.shown(55)[GROUP]["mid"]}, (shown, th.shown(55))


def villa_alert(v, rule: str, blueprint: str | None, context: str = "RUN-1", mid: int = 500, more: str = ""):
    """The villa's own message in the owner's group, then its rule's event (one run, one context) — a rule of another
    priority than ha_alert's: its route in the desk's rules.yaml decides (P1 critical_binary_trip, P3 the default)."""
    run(v.on_ha_event("telegram_sent", {"chat_id": GROUP, "message_id": mid, "bot": BOT, CONTEXT_KEY: context}))
    run(v.on_ha_event("vesta_critical_event", {
        "blueprint": blueprint, "rule_id": rule, "incident_id": rule + "-1", "phase": "opened", "severity": "critical",
        "label": "Laundry door unlocked", "entities": ["lock.laundry"], "summary": SUMMARY + more,
        "timestamp": datetime.now(timezone.utc).isoformat(), CONTEXT_KEY: context}))


def test_the_villas_message_taken_over_is_the_desks_copy_in_that_chat(agent):
    # architecture review, 2026-10-19 (measured): a P1 rang the owner's group twice — the villa's own message was taken
    # over (number, heading, buttons), then deleted for an identical one of the desk's. ONE copy per chat, whatever
    # wrote it: the taken-over message stays, the desk's copy of the same step is not sent there; every other chat of
    # the priority gets its one message
    villa_alert(agent, "automation.critical_water_leak", "critical_binary_trip")           # P1: owner and FM
    assert agent.tg.deleted == [], agent.tg.deleted
    (grp,) = shown(agent, GROUP)
    assert grp.startswith("#1-P1, Owner & FM (new)\n") and SUMMARY in grp
    group_edit = next(kb for (c, mid, _), kb in zip(agent.tg.edits, agent.tg.edit_keyboards) if (c, mid) == (GROUP, 500))
    assert group_edit and all(b["callback_data"].startswith("i:1:") for b in group_edit["inline_keyboard"][0])
    assert [c for c, _t, _k in agent.tg.sent] == [OWNER, FM_CHAT]          # one each; none to the group
    assert agent.thread.shown(1)[GROUP]["mid"] == 500 and agent.thread.shown(1)[GROUP]["buttons"]
    # the copies are one picture: the same heading in every chat
    heads = {c: r["text"].split("\n")[0] for c, r in agent.thread.shown(1).items()}
    assert heads == {GROUP: "#1-P1, Owner & FM (new)", OWNER: "#1-P1, Owner & FM (new)",
                     FM_CHAT: "#1-P1, Owner & FM (new)"}, heads
    # a later step of the desk's (its reminder, to the FM) replaces the older copy where it lands: one copy per chat, still;
    # the owner has a P1 from the start, so nothing more comes to them (owner, 2026-12-31, #402)
    tick(agent, 20)
    assert agent.tg.deleted == [(FM_CHAT, 1002)], "the owner is not reminded: their copies stay as they were"
    tick(agent, 50)
    assert agent.tg.deleted == [(FM_CHAT, 1002)], agent.tg.deleted
    assert all(len(shown(agent, c)) == 1 and said in shown(agent, c)[0]
               for c, said in ((GROUP, "New alert"), (OWNER, "New alert"), (FM_CHAT, "Reminder sent")))


def test_to_follows_the_priority_a_p3_in_the_owners_group_is_never_to_owner(agent):
    # owner, 2026-10-17: "To:" follows the PRIORITY, never the roles of the chat the rule posts in. Measured
    # 2026-10-19: a P3's own message, taken over in the owner's group, read "To: Owner" — the chat's roles, since a P3
    # reaches nobody (the desk's people_roles). It reads what the priority does instead, in the desk's own words
    villa_alert(agent, "automation.maintenance_pump", None)                                 # the default route: P3
    (grp,) = shown(agent, GROUP)
    assert grp.startswith("#1-P3, digest (new)\n") and status(grp) == "" and agent.tg.sent == [], grp
    assert agent.notices.reaches(1) == ["digest"]
    # the rule alerts again, saying more: its new message is taken over as a still-there — its step line too never names the chat
    villa_alert(agent, "automation.maintenance_pump", None, context="RUN-2", mid=501, more=" and open")
    (grp,) = shown(agent, GROUP)
    assert grp.startswith("#1-P3, digest (existing)\n") and "Owner" not in grp, grp
    assert re.fullmatch(r"- Alert sent .+ \(to: digest\)", story(agent, GROUP, 1)[0]) and "(to: " not in status(grp), grp
    # the Kiosk's story of it, the same words (never "Owner")
    assert all("Owner" not in x["note"] for x in agent.tickets.story(1))
    # a P2 (the FM's) in the same group: "To: FM" — escalated, the owner's copy says why (owner, 2026-11-12)
    ha_alert(agent, context="RUN-3", mid=502)
    assert shown(agent, GROUP)[-1].startswith("#2-P2, FM (new)\n")
    tick(agent, 20)
    tick(agent, 50)
    assert {c: r["text"].split("\n")[0] for c, r in agent.thread.shown(2).items()} == \
        {GROUP: "#2-P2, Owner (escalation)", OWNER: "#2-P2, Owner (escalation)",
         FM_CHAT: "#2-P2, FM (existing)"}


def test_every_copy_carries_the_incidents_word_and_its_own_status_lines(agent):
    # architecture review, 2026-10-19 (measured): P2, the villa's copy in the owner's group; Done by Wayan; the fault
    # reopened in the Cockpit; the tick asked the FM again. The group kept "#1-P2 (closed)" over "Done on … (Wayan)."
    # while the FM's copy read "(existing)". Direction stated to the owner: the title word and "To:" are the
    # INCIDENT's — the same in every copy; the Status lines are each chat's own (#55 unchanged)
    ha_alert(agent)
    fm_mid = 1000 + len(agent.tg.sent)
    iid = int(agent.tg.sent[-1][2]["inline_keyboard"][0][0]["callback_data"].split(":")[1])
    run(agent.on_ha_event("telegram_callback", {"id": "cb", "data": f"i:{iid}:done", "chat_id": FM_CHAT, "user_id": FM,
                                                "message": {"message_id": fm_mid, "chat": {"id": FM_CHAT}}, "bot": BOT}))
    words = lambda: {c: r["text"].split("\n")[0] for c, r in agent.thread.shown(iid).items()}
    assert words() == {GROUP: "#1-P2, FM (cleared)", FM_CHAT: "#1-P2, FM (cleared)"}, words()   # closed, watched alike (2026-10-25)
    from vesta_shared.store import Notes, Store
    st = Store(agent.s.store_path)
    st.note(iid, {Notes.KIOSK_REOPENED: "Reopened in the Cockpit on 19/10/2026 10:00 (JM)"})
    st.update_incident(iid, closed_at=None, state="asked")
    group = agent.thread.shown(iid)[GROUP]["text"]
    tick(agent, 5)
    # the reopening is asked of the FM alone: the owner's group is left as it was (owner, 2026-11-20, live #201: each
    # chat only the steps meant for it), its close still reaching it (test_every_copy_alike)
    assert words() == {GROUP: "#1-P2, FM (cleared)", FM_CHAT: "#1-P2, FM (existing)"}, words()
    assert agent.thread.shown(iid)[GROUP]["text"] == group
    fm = agent.thread.shown(iid)[FM_CHAT]["text"]
    # ⚠️ A REOPENING UNDOES AN ENDING (owner, 2026-11-05): the chat that is asked again reads the reopening
    assert status(fm).startswith("Reopen request sent ") and "Reopened in the Cockpit" in status(fm), fm
    kept = story(agent, FM_CHAT, iid)                       # the close kept above it, Telegram showing the latest alone
    assert any("Done at" in ln for ln in kept[:-1]) and "Done at" not in fm, (fm, kept)
    assert fm.split("\n")[0] == "#1-P2, FM (existing)"


def test_a_cleared_alert_is_watched_then_closed_struck_with_the_time_it_ended(agent):
    # owner, 2026-10-25 (#86): "(cleared)" while it can come back as the same alert; when the watch ends, every copy says
    # so — "Closed on …: it did not come back within 1h." under its "Cleared on … Watch 1h." — "(closed)", its alert struck
    from vesta_shared import message_layout as F
    from vesta_shared.alert_watch import until as watch_until
    from vesta_shared.store import Store
    from vesta_shared.timeutil import moment_label
    ha_alert(agent)
    run(agent.on_ha_event("vesta_critical_event", {
        "blueprint": "critical_condition", "rule_id": "automation.critical_condition_laundry",
        "incident_id": "automation.critical_condition_laundry-1", "phase": "resolved", "severity": "critical",
        "label": "Laundry door unlocked", "entities": ["lock.laundry"], "timestamp": datetime.now(timezone.utc).isoformat(),
        CONTEXT_KEY: "RUN-2"}))
    cards = lambda: {c: r["text"] for c, r in agent.thread.shown(1).items()}
    assert cards() and all(re.match(r"#1-P2, [^\n]+ \(cleared\)\n", t) for t in cards().values()), cards()
    assert all("strikethrough" not in [e["type"] for e in F.telegram_entities(t)] for t in cards().values())
    until = watch_until(Store(agent.s.store_path).incident(1))
    edits = len(agent.tg.edits)
    tick(agent, int((until - datetime.now(timezone.utc)).total_seconds() // 60) - 1)      # still watched: nothing
    assert len(agent.tg.edits) == edits and all(re.match(r"#1-P2, [^\n]+ \(cleared\)\n", t) for t in cards().values())
    tick(agent, int((until - datetime.now(timezone.utc)).total_seconds() // 60) + 2)      # its watch over
    for chat, text in cards().items():
        status = story(agent, chat, 1)
        assert bottom(text) == status[-1] and "Status:" not in text, (text, status)   # the latest line alone
        assert re.match(r"#1-P2, [^\n]+ \(closed\)\n", text), text
        assert status[-2].startswith("- Cleared at ") and "Watch" in status[-2], status
        assert re.match(r"✅ Closed (?:on|at) ", status[-1]) and "did not come back within" in status[-1], status
        # the moment its watch ended (its Cockpit card's "VESTA confirms by"), never the look that noticed it — as
        # every Status moment is written: its time alone on the alert's own day (timeutil.status_moment)
        day = villa_time(Store(agent.s.store_path).incident(1)["opened_at"], agent.s.timezone).date()
        assert status[-1].startswith(status_words.moments(f"✅ Closed on {moment_label(until, agent.s.timezone)}:", day)), \
            (status, until)
        assert "strikethrough" in [e["type"] for e in F.telegram_entities(text)], text
    edits = len(agent.tg.edits)
    tick(agent, int((until - datetime.now(timezone.utc)).total_seconds() // 60) + 7)      # said once
    assert len(agent.tg.edits) == edits


def _reminder_cut_before_its_record(v):
    """The reminder sent to the FM's chat, then the work stopped (an update) before it was recorded: Telegram took the
    copy, then was slow to delete the older one, and the stop came first — no record names the new copy."""
    sk = v.skills.get("alert-desk")
    at = (datetime.now(timezone.utc) + timedelta(minutes=20)).isoformat()
    real = v.tg.delete

    async def go():
        reached = asyncio.Event()

        async def slow(chat, mid):
            if chat == FM_CHAT:
                reached.set()
                await asyncio.Event().wait()         # Telegram answering slowly: the stop comes first
            return await real(chat, mid)
        v.tg.delete = slow
        work = asyncio.create_task(v.run_code_job(sk, f"desk.py tick --now {at}", 60))
        await asyncio.wait_for(reached.wait(), 30)
        work.cancel()                                # the stop
        await asyncio.gather(work, return_exceptions=True)
    try:
        run(go())
    finally:
        v.tg.delete = real


def test_a_copy_sent_but_never_recorded_goes_at_the_close(agent):
    # owner, 2026-11-20, #199: a copy sent at 17:23 was never recorded (VESTA stopped for an update in between); it kept
    # "monitoring until 17:53" and its buttons for good
    ha_alert(agent)
    _reminder_cut_before_its_record(agent)
    assert len(shown(agent, FM_CHAT)) == 2, "the stop left a second copy in the chat"
    recorded = agent.state.incident_message(1, FM_CHAT)["mid"]
    run(agent.on_ha_event("telegram_callback", {"id": "cb", "data": "i:1:done", "chat_id": FM_CHAT, "user_id": FM,
                                                "message": {"message_id": recorded, "chat": {"id": FM_CHAT}}, "bot": BOT}))
    (fm,) = shown(agent, FM_CHAT)
    assert "Done" in status(fm)


def test_a_copy_sent_but_never_recorded_goes_at_the_first_housekeeping_after_a_restart(agent):
    from helpers import restarted
    ha_alert(agent)
    _reminder_cut_before_its_record(agent)
    after = restarted(agent)
    run(after.housekeeping())
    assert len(shown(after, FM_CHAT)) == 1


def test_a_stray_copy_of_an_alert_already_answered_goes_at_its_press(agent):
    # #199's copy of 17:23, left before this was fixed: the agent's own message, but no record names it; pressed once
    # the alert is answered, it goes instead of answering "Already answered." for good
    ha_alert(agent)
    recorded = agent.state.incident_message(1, FM_CHAT)["mid"]
    kb = {"inline_keyboard": [[{"text": "Done", "callback_data": "i:1:done"}]]}
    unknown = run(agent.delivery.telegram.send(FM_CHAT, "#1-P2 (new)", keyboard=kb))
    press = lambda mid: run(agent.on_ha_event("telegram_callback", {   # noqa: E731
        "id": f"cb{mid}", "data": "i:1:done", "chat_id": FM_CHAT, "user_id": FM,
        "message": {"message_id": mid, "chat": {"id": FM_CHAT}}, "bot": BOT}))
    run(agent.thread.close(1, "Closed {time}."))                     # every copy on record settled
    assert agent.state.incident_message(1, FM_CHAT)["mid"] == recorded and len(shown(agent, FM_CHAT)) == 2
    press(unknown)
    assert (FM_CHAT, unknown) in agent.tg.deleted and len(shown(agent, FM_CHAT)) == 1


def test_a_stop_lets_an_alert_being_carried_out_finish(agent, monkeypatch):
    # owner, 2026-11-20, #199: an update stopped the agent between Telegram taking a copy and its record
    monkeypatch.setattr("vesta_agent.app.STOP_FINISH_S", 60)         # a busy test machine is not a stuck job
    grace = yaml.safe_load((Path(app.__file__).parents[1] / "vesta-agent.yaml").read_text())["stop_grace_seconds"]
    assert 1 <= SHIPPED_STOP_FINISH_S < grace, "time for a slow Telegram answer, within what the host gives"
    sent = agent.tg.send

    async def slow(*a, **k):
        await asyncio.sleep(0.3)                     # Telegram answering slowly
        return await sent(*a, **k)
    agent.tg.send = slow

    async def go():
        await agent.on_ha_event("telegram_sent", {"chat_id": GROUP, "message_id": 500, "bot": BOT, CONTEXT_KEY: "RUN-1"})
        work = asyncio.create_task(agent.on_ha_event("vesta_critical_event", {
            "blueprint": "critical_condition", "rule_id": "automation.critical_condition_laundry",
            "incident_id": "automation.critical_condition_laundry-1", "phase": "opened", "severity": "critical",
            "label": "Laundry door unlocked", "entities": ["lock.laundry"], "summary": SUMMARY,
            "timestamp": datetime.now(timezone.utc).isoformat(), CONTEXT_KEY: "RUN-1"}))
        await asyncio.sleep(0)
        return await agent.finish_running([work])    # the stop, the alert still on its way
    assert run(go()) == 1
    (fm,) = shown(agent, FM_CHAT)
    assert agent.state.incident_message(1, FM_CHAT)["mid"] and SUMMARY in fm


def test_an_alerts_first_line_names_whom_its_bottom_lines_step_went_to(agent):
    # owner, live #288-P1 (2026-12-08 01:20): the owner's group read "#288-P1, Owner (existing)" over "Still-there
    # alert sent 01:20 … (to: Owner & FM)" — the title named the escalation before it, to the owner alone. The first
    # line names whom the step its bottom line shows went to, in every chat, at every step
    def agree():
        for c in (GROUP, OWNER, FM_CHAT):
            text = shown(agent, c)[-1]
            title = text.split("\n")[0]
            whom = "Owner & FM (new)" if "New alert" in text else \
                "FM (existing)" if "Reminder sent " in status(text) else "Owner & FM (existing)"
            assert title == f"#1-P1, {whom}" and "(to: " not in text, (c, text)      # said once, by the title
    villa_alert(agent, "automation.critical_water_leak", "critical_binary_trip")          # P1: owner and FM
    for m in (20, 40, 60):
        tick(agent, m)
    # the reminder went to the FM alone: their copy says so, the owner's keep the first alert
    assert "Reminder sent " in status(shown(agent, FM_CHAT)[-1])
    agree()
    # the villa's rule alerts again, saying more: its still-there, taken over in the owner's group, went to the owner and the FM
    villa_alert(agent, "automation.critical_water_leak", "critical_binary_trip", context="RUN-2", mid=501, more=" and open")
    assert status(shown(agent, GROUP)[-1]).startswith("Still-there alert sent ")
    assert shown(agent, GROUP)[-1].startswith("#1-P1, Owner & FM (existing)\n"), shown(agent, GROUP)[-1]
    agree()
    villa_alert(agent, "automation.critical_water_leak", "critical_binary_trip", context="RUN-3", mid=502)
    agree()


def test_done_pressed_on_an_open_alert_reads_watched_with_its_close_in_every_chat(agent):
    # live #289-P1 (2026-12-08 01:30): Done pressed in the owner's chat on an alert still open. What every chat shows
    # once the desk answered: "(cleared)" in the first line, the close's ✅ and its watch on the bottom line, no buttons
    villa_alert(agent, "automation.critical_watchdog_test_devices", "critical_watchdog")   # P1: owner and FM
    mid = agent.thread.shown(1)[OWNER]["mid"]
    run(agent.on_ha_event("telegram_callback", {"id": "cb", "data": "i:1:done", "chat_id": OWNER, "user_id": OWNER,
                                                "message": {"message_id": mid, "chat": {"id": OWNER}}, "bot": BOT}))
    for c in (GROUP, OWNER, FM_CHAT):
        text = shown(agent, c)[-1]
        assert text.split("\n")[0] == "#1-P1, Owner & FM (cleared)", (c, text)
        assert re.fullmatch(r"✅ Done at \d\d:\d\d \(.+\)\. Watch \d+h\.", text.split("\n")[-1]), (c, text)
    mids = {c: r["mid"] for c, r in agent.thread.shown(1).items()}
    last_kb = {c: kb for (c, m, _), kb in zip(agent.tg.edits, agent.tg.edit_keyboards) if mids.get(c) == m}
    assert last_kb == {GROUP: None, OWNER: None, FM_CHAT: None}, last_kb      # its buttons gone in every chat


def test_an_escalation_rings_in_every_chat_it_goes_to(agent):
    # owner, 2026-12-12 ("one ringing rule": whoever must act now is rung): the escalation reaches the owner's own chat,
    # which held no copy of the alert, and (2026-12-31) the group, which held the villa's: each gets it with its sound
    ha_alert(agent)
    tick(agent, 20)
    tick(agent, 50)
    ids = {i: c for i, (c, _t, _kb) in enumerate(agent.tg.sent, start=1001)}
    owners = [i for i, c in ids.items() if c == OWNER]
    assert owners and len(shown(agent, OWNER)) == 1, "the owner's chat gets the alert, one message"
    assert all((OWNER, i) not in agent.tg.silent for i in owners), "it rings in the owner's chat"
    group = [i for i, c in ids.items() if c == GROUP]
    assert len(group) == 1 and (GROUP, group[0]) not in agent.tg.silent and len(shown(agent, GROUP)) == 1, "and the group's"
