"""Talking to VESTA on the tablet (ticket 21 of "One inbox", owner 2026-10-28), through the Kiosk fake: a question typed
on a tablet is collected from the Kiosk's inbox, enters where a Telegram message does (the gate, then converse) in its
profile's own conversation, and VESTA's answer lands as a turn of that conversation — never on Telegram. A guest gets
answers only. Synthetic villa; ids invented."""
from __future__ import annotations

import asyncio
import base64

import pytest

from vesta_agent import background
from ai_fake import FakeAI
from helpers import make_agent
from ha_fake import FakeHA, tool
from kiosk_fake import FakeKiosk
from vesta_agent import tablet, tool_access
from vesta_agent.roster import TABLET_BASE
from vesta_agent.roster import Roster
from vesta_agent.policy import Policy

OWNER, FM = 111, 222


#: the villa's people, as the VESTA Kiosk's lists name them
ROSTER = Roster.of(owner=[(OWNER, "Owner")], fm=[(FM, "Wayan")])


def policy(**extra):
    return {"ha_read_tools": ["ha_get_state", "ha_get_camera_image"], **extra}


@pytest.fixture
def kiosk():
    return FakeKiosk()


@pytest.fixture
def agent(tmp_path, kiosk):
    return make_agent(tmp_path, policy(), roster=ROSTER, skills=["investigate"],
                      reader=FakeHA(tools=[tool("ha_get_state"), tool("ha_get_camera_image")]), kiosk=kiosk)


def collect(v) -> float:
    """One read of the Kiosk's inbox, and every question it brought answered."""
    async def go():
        pause = await v.tablet.collect(v.on_tablet)
        await v.tablet.idle()
        await v.chat_jobs.idle()
        return pause
    return asyncio.run(go())


def test_a_tablet_question_reaches_the_conversation_and_its_answer_lands_as_a_turn(agent, kiosk, monkeypatch):
    ai = FakeAI("The pool pump is on.").install(monkeypatch)
    kiosk.person_asks("owner", "Is the pool pump on?")
    collect(agent)
    assert len(ai.runs) == 1
    run = ai.runs[0]
    # entered at the conversation's entry, as the owner, told where it was written and how that place shows the answer
    assert '"""Is the pool pump on?"""' in run["prompt"] and "role owner" in run["prompt"]
    assert "conversation in VESTA" in run["prompt"] and "apart from every Telegram chat" in run["prompt"]
    assert "tablet" not in run["prompt"].lower()                            # no device it cannot know (owner, 2026-12-18)
    assert run["folder"].endswith(f"chats/{tablet.chat_of('owner')}")       # its own conversation, its own folder
    assert [t["text"] for t in kiosk.conversation("owner")] == ["The pool pump is on."]
    assert agent.tg.sent == []                                             # nothing reached Telegram
    # "VESTA is answering" while it worked, withdrawn once it was done (owner, 2026-10-29: a running indicator)
    typing = [t for t in kiosk.turns_pushed if t["key"] == "typing:owner"]
    assert typing[0].get("typing") is True and typing[-1].get("gone") is True, typing
    # collected once: the next read, and a restart (the last one collected is kept), never answer it again
    collect(agent)
    agent.tablet = tablet.Tablet(kiosk, agent.state)
    collect(agent)
    assert len(ai.runs) == 1 and agent.state.tablet_after() == 1


def test_each_profile_is_its_own_conversation_apart_from_telegram(agent, kiosk, monkeypatch):
    FakeAI(lambda run: "Answered.").install(monkeypatch)
    kiosk.person_asks("owner", "first")
    kiosk.person_asks("guest", "second")
    collect(agent)
    owner, guest = tablet.chat_of("owner"), tablet.chat_of("guest")
    assert owner != guest and min(owner, guest) >= TABLET_BASE      # no Telegram chat has such an id
    assert len(kiosk.conversation("owner")) == 1 and len(kiosk.conversation("guest")) == 1
    assert tablet.chat_of("boss") is None and tablet.profile_of(OWNER) is None


def test_a_guests_turn_offers_no_tool_that_acts_and_no_camera(agent, kiosk, monkeypatch):
    ai = FakeAI("ok").install(monkeypatch)
    kiosk.person_asks("guest", "Turn the pool lights on")
    kiosk.person_asks("owner", "Turn the pool lights on")
    collect(agent)
    by_role = {("guest" if "role guest" in r["prompt"] else "owner"): r["tools"] for r in ai.runs}
    assert not by_role["guest"] & tool_access.ACTS                          # no action, no approval, no fault, no report
    assert "ha_get_camera_image" not in by_role["guest"] and "ha_get_state" in by_role["guest"]   # answers, from readings
    assert {"ha_call_service", "ha_get_camera_image"} <= by_role["owner"]  # the owner's rights unchanged


def test_new_conversation_and_a_command_go_through_the_gate_as_on_telegram(agent, kiosk, monkeypatch):
    ai = FakeAI("ok").install(monkeypatch)
    chat = tablet.chat_of("owner")
    agent.state.set_session(chat, "old-session")
    kiosk.person_asks("owner", "/new")
    collect(agent)
    assert agent.state.session(chat)[0] is None and kiosk.conversation("owner")[-1]["text"] == "New conversation."
    kiosk.person_asks("owner", "/investigate")
    collect(agent)
    assert kiosk.conversation("owner")[-1]["text"].startswith("Write your question after /investigate")
    assert ai.runs == []                                                    # neither reached the AI
    kiosk.person_asks("owner", "/whoami")
    collect(agent)
    # no Telegram id to tell at the tablet: who is signed in there (it went unanswered until review R)
    assert kiosk.conversation("owner")[-1]["text"] == "You are Owner in VESTA; VESTA answers you as Owner."
    # the role in its words, never its code (round 2: the facility manager's tablet ended "…answers you as fm.")
    kiosk.person_asks("ops", "/whoami")
    collect(agent)
    assert kiosk.conversation("ops")[-1]["text"].endswith("VESTA answers you as Facility Manager."), \
        kiosk.conversation("ops")[-1]


@pytest.mark.parametrize("typed, told", [
    ("/help", "VESTA has no /help command. Write your question in your own words."),
    ("/status now", "VESTA has no /status command. Write your question in your own words."),
    ("/ask", "Write your question after /ask."),
])
def test_what_telegram_leaves_unanswered_is_answered_on_the_tablet(agent, kiosk, monkeypatch, typed, told):
    """Architecture review R (2026-10-29): Telegram leaves a command that is not VESTA's to the villa's automations or
    another bot reading the same chat; only VESTA reads the tablet, where silence was the dots for the time a question is
    kept, then "No answer came"."""
    ai = FakeAI("ok").install(monkeypatch)
    kiosk.person_asks("owner", typed)
    collect(agent)
    assert [t["text"] for t in kiosk.conversation("owner") if t.get("text")][-1] == told
    assert ai.runs == []


def test_vesta_cannot_answer_right_now_on_the_tablet_as_on_telegram(agent, kiosk, monkeypatch):
    FakeAI("", problem="offline").install(monkeypatch)
    kiosk.person_asks("ops", "Any fault today?")   # the facility manager's profile
    collect(agent)
    assert kiosk.conversation("ops")[-1]["text"].startswith("I cannot answer right now")


def test_an_answers_pictures_and_page_go_with_it(agent, kiosk, tmp_path):
    chat = tablet.chat_of("owner")
    jpeg = base64.b64encode(b"\xff\xd8\xff camera").decode()
    page = tmp_path / "investigation.html"
    page.write_bytes(b"<!doctype html><p>Readings</p>")

    async def go():
        await agent.delivery.reply(chat, "The gate is closed.", photos=[(jpeg, "image/jpeg")])
        await agent.delivery.send(chat, "The investigation", document=str(page))
    asyncio.run(go())
    shown = kiosk.conversation("owner")
    assert shown[0]["text"] == "The gate is closed." and shown[0]["photos"] == [jpeg]     # one turn, words and picture
    assert shown[1]["page"] and kiosk.documents == [page.read_bytes()]                    # the page uploaded first
    assert agent.tg.sent == []


def test_being_prepared_is_replaced_by_the_result(tmp_path, kiosk):
    # with Telegram off: the tablet is the second place precisely for when Telegram is not there
    agent = make_agent(tmp_path, policy(), roster=ROSTER, kiosk=kiosk, telegram_on=False)
    chat = tablet.chat_of("owner")
    replied = asyncio.Event()

    async def work(origin):
        await replied.wait()
        await agent.delivery.send(chat, "The weekly report", origin=origin)

    async def go():
        agent.chat_jobs.turn(chat)
        assert agent.chat_jobs.start(chat, "fm-weekly", work)
        mid = await agent.delivery.send(chat, "The weekly report is being prepared.")
        await agent.chat_jobs.replied(chat, mid)
        replied.set()
        await agent.chat_jobs.idle()
    asyncio.run(go())
    assert [t["text"] for t in kiosk.conversation("owner")] == ["The weekly report"]      # the waiting line withdrawn
    assert any(t.get("gone") for t in kiosk.turns_pushed)                                 # withdrawn, never removed


def test_an_older_kiosk_keeps_no_questions(agent, kiosk, monkeypatch):
    ai = FakeAI("ok").install(monkeypatch)
    kiosk.keeps_turns = False
    kiosk.person_asks("owner", "hello")
    assert collect(agent) == tablet.NO_INBOX_S and ai.runs == []


def test_the_owner_at_the_tablet_is_the_owner_for_an_action_that_runs_at_once(tmp_path, monkeypatch):
    # architecture review 2026-10-29 #1: the People module answers for the tablet — an action the rules let run at once
    # when a person asks ran from the owner's Telegram chat and became an approval request from the tablet
    from test_call_service_shape import StrictSession, Writer
    from vesta_agent.actions import Actions
    from vesta_agent.state import State
    monkeypatch.delenv("VESTA_HA_READ_ONLY", raising=False)
    session = StrictSession()
    pol = Policy({"act_enabled": True, "allowed_services": {"light.turn_on": "direct"}}, Roster.of(owner=[(OWNER, "Owner")]))
    actions = Actions(lambda: pol, State(str(tmp_path / "s.db")),
                      lambda: Writer("http://unused", "UTC", write=True, session=session))
    owner, guest = tablet.chat_of("owner"), tablet.chat_of("guest")
    answer, msg = actions.request("light", "turn_on", "light.example_pool", {}, tablet.person_of("owner"), owner,
                                  own_words=True)
    assert msg is None and "without approval" in answer and len(session.calls) == 1        # done at once, as on Telegram
    _, msg = actions.request("light", "turn_on", "light.example_pool", {}, tablet.person_of("guest"), guest,
                             own_words=True)
    assert msg is not None and len(session.calls) == 1                                     # a guest is nobody registered
    assert pol.roster.person(owner).role == "owner" and pol.roster.person(guest) is None
    # ...and a tablet is never sent a role's messages: it is in no role's chats, and no listed chat
    assert owner not in pol.roster.chats_for("owner") and not pol.roster.knows_chat(owner)


def test_the_tablet_answer_says_what_became_of_a_request_approved_on_telegram(tmp_path, monkeypatch):
    # owner, 2026-10-29: approved on Telegram, the light on, and the tablet still said "It will switch on once you press
    # Approve" — "a single message to merge both status is enough"
    from telegram_fake import BOT
    kiosk = FakeKiosk()
    v = make_agent(tmp_path, {**policy(), "act_enabled": True, "allowed_services": {"light.turn_on": "owner"}}, roster=ROSTER, kiosk=kiosk)

    class Writer:
        def call_service(self, *a):
            pass

        def states(self, ids):
            return {i: {"state": "on"} for i in ids}
    v.actions.writer_factory = Writer

    async def act(run):
        await run["call"]("ha_call_service", {"domain": "light", "service": "turn_on", "entity_id": "light.example_gym"})
    FakeAI("I've asked to turn on the gym light. It will switch on once you press Approve.", act=act).install(monkeypatch)
    kiosk.person_asks("owner", "turn on the gym light")
    collect(v)
    (answer,) = kiosk.conversation("owner")
    assert "once you press Approve" in answer["text"] and "Approved" not in answer["text"]
    # the request went to the owner's Telegram chat (the tablet shows no buttons yet): pressed there
    mid, (chat, _text, keyboard) = next((n, s) for n, s in enumerate(v.tg.sent, start=1001) if s[2])
    data = keyboard["inline_keyboard"][0][0]["callback_data"]

    async def press():
        await v.on_ha_event("telegram_callback", {"id": "cb", "data": data, "chat_id": chat, "user_id": OWNER,
                                                  "from_first": "JM", "message": {"message_id": mid, "chat": {"id": chat}},
                                                  "bot": BOT})
        await background.idle("approval")
    asyncio.run(press())
    (told,) = kiosk.conversation("owner")                                  # ONE message, rewritten in place
    assert told["key"] == answer["key"] and "once you press Approve" in told["text"]
    import re
    assert re.fullmatch(r"I've asked to turn on the gym light\. It will switch on once you press Approve\.\n\n"
                        r"Approved on \d\d/\d\d/\d{4} \d\d:\d\d by Owner\. Turned on Example gym\.", told["text"]), told["text"]
    assert v.state.approval_answer(next(iter(v.state.approvals_decided_since("2000")))["id"]) is None   # settled: forgotten


def test_the_tablet_answer_says_when_nobody_answered_the_request(tmp_path, monkeypatch):
    from datetime import datetime, timedelta, timezone
    kiosk = FakeKiosk()
    v = make_agent(tmp_path, {**policy(), "act_enabled": True, "allowed_services": {"light.turn_on": "owner"}}, roster=ROSTER, kiosk=kiosk)

    async def act(run):
        await run["call"]("ha_call_service", {"domain": "light", "service": "turn_on", "entity_id": "light.example_gym"})
    FakeAI("I've asked for approval.", act=act).install(monkeypatch)
    kiosk.person_asks("ops", "turn on the gym light")                     # the facility manager, at the tablet
    collect(v)
    assert asyncio.run(v.approvals.expire(datetime.now(timezone.utc) + timedelta(days=1))) == 1
    (told,) = kiosk.conversation("ops")
    assert told["text"].startswith("I've asked for approval.\n\nExpired on ") and "nothing was done" in told["text"]


def test_a_request_either_may_approve_asked_at_the_tablet_reaches_both_roles(tmp_path):
    # owner, 2026-10-29: "approval required by either FM or Owner, I don't see any notification on the FM Telegram chat"
    from vesta_agent.routing import Routing
    pol = Policy({}, Roster.of(owner=[(OWNER, "Owner")], fm=[(FM, "Wayan")]))
    r, tab = Routing(pol), tablet.chat_of("owner")
    assert r.approver_chats("any", tab) == [OWNER, FM]                    # both roles' chats, the owner's first
    assert r.approver_chats("owner", tab) == [OWNER]                      # only the owner may: the owner's alone
    assert r.approver_chats("any", FM) == [FM]                            # asked in a chat: shown there, as before


def _approval_villa(tmp_path, monkeypatch, role="any"):
    kiosk = FakeKiosk()
    v = make_agent(tmp_path, {**policy(), "act_enabled": True, "allowed_services": {"light.turn_on": role}}, roster=ROSTER, kiosk=kiosk)
    done = []

    class Writer:
        def call_service(self, *a):
            done.append(a)

        def states(self, ids):
            return {i: {"state": "on"} for i in ids}
    v.actions.writer_factory = Writer

    async def act(run):
        await run["call"]("ha_call_service", {"domain": "light", "service": "turn_on", "entity_id": "light.example_gym"})
    FakeAI("I've asked for approval.", act=act).install(monkeypatch)
    kiosk.person_asks("owner", "turn on the gym light")
    collect(v)
    asyncio.run(background.idle("kiosk push"))
    (aid,) = [a["id"] for a in v.state.approvals_in("pending")]
    record = next(m for m in kiosk.messages.values() if any(b["kind"] == "a" for b in m.get("buttons") or []))
    return v, kiosk, aid, record, done


def test_approve_pressed_on_the_tablet_runs_the_same_as_on_telegram(tmp_path, monkeypatch):
    # ticket 22 of "One inbox": a tablet press enters the one table of button kinds, the same handler as Telegram's
    v, kiosk, aid, record, done = _approval_villa(tmp_path, monkeypatch)
    assert [b["label"] for b in record["buttons"]] == ["Approve", "Refuse"]          # the card on the tablet carries them
    yes = next(b for b in record["buttons"] if b["label"] == "Approve")
    press = kiosk.person_presses("owner", record["key"], yes["kind"], yes["id"])
    collect(v)
    asyncio.run(background.idle("approval"))
    assert v.state.approval(aid)["status"] == "done" and len(done) == 1             # carried out
    assert kiosk.answer("owner", press["seq"])                                       # its short answer, for the tablet
    assert any("Approved on" in line for m in kiosk.messages.values() for line in m.get("status") or [])  # every copy says so
    assert all(e[1] for e in v.tg.edits if e[0] in (OWNER, FM))                      # …Telegram's copies too


def test_a_guests_press_acts_on_nothing(tmp_path, monkeypatch):
    v, kiosk, aid, record, done = _approval_villa(tmp_path, monkeypatch)
    yes = next(b for b in record["buttons"] if b["label"] == "Approve")
    press = kiosk.person_presses("guest", record["key"], yes["kind"], yes["id"])     # (the add-on refuses it first)
    collect(v)
    assert v.state.approval(aid)["status"] == "pending" and done == []
    assert kiosk.answer("guest", press["seq"])                                       # told why, under the button


def test_with_no_telegram_chat_a_request_waits_on_the_tablet_and_is_approved_there(tmp_path, monkeypatch):
    # owner, 2026-10-29: "if no Telegram is available but Kiosk is opened with a Owner (or FM) profile: shall the
    # notification (approval) appear as notification in this UI?" — yes, with its buttons
    kiosk = FakeKiosk()
    v = make_agent(tmp_path, {"act_enabled": True, "allowed_services": {"light.turn_on": "owner"}}, roster=Roster.of(),
                   kiosk=kiosk, telegram_on=False)
    done = []

    class Writer:
        def call_service(self, *a):
            done.append(a)

        def states(self, ids):
            return {i: {"state": "on"} for i in ids}
    v.actions.writer_factory = Writer

    async def act(run):
        await run["call"]("ha_call_service", {"domain": "light", "service": "turn_on", "entity_id": "light.example_gym"})
    FakeAI("I've asked for approval.", act=act).install(monkeypatch)
    kiosk.person_asks("owner", "turn on the gym light")
    collect(v)
    asyncio.run(background.idle("kiosk push"))
    (aid,) = [a["id"] for a in v.state.approvals_in("pending")]                 # waiting, never "undelivered"
    card = next(m for m in kiosk.messages.values() if m.get("title") == "Approval request")
    assert [b["label"] for b in card["buttons"]] == ["Approve", "Refuse"] and card["to"] == "Owner"
    yes = card["buttons"][0]
    kiosk.person_presses("owner", card["key"], yes["kind"], yes["id"])
    collect(v)
    asyncio.run(background.idle("approval"))
    asyncio.run(background.idle("kiosk push"))
    assert v.state.approval(aid)["status"] == "done" and len(done) == 1
    settled = kiosk.messages[card["key"]]
    assert "buttons" not in settled and any("Approved on" in line for line in settled["status"])   # settled on the tablet
    assert "Approved on" in kiosk.conversation("owner")[-1]["text"]                                    # and the answer says so


def test_a_tablet_conversation_is_never_shared_whoever_built_the_question():
    """Round 2 of review R: whether others read a place is the chat's own, so a command offer pressed on a tablet
    (built in Telegram's shape by command_offers.typed) is judged as the tablet it was pressed on."""
    from vesta_agent import intake
    chat = tablet.chat_of("owner")
    q = intake.from_telegram("telegram_command", {"chat_id": chat, "user_id": chat, "command": "/help", "args": []})
    got = intake.gate(q, type("P", (), {"destinations": [], "roles_in": lambda *a: [], "person": lambda *a: None,
                                         "member": lambda *a: tablet.person_of("owner")})(), "bot", lambda *a: False)
    assert got.action == "told", got
    q = intake.from_telegram("telegram_command", {"chat_id": OWNER, "user_id": OWNER, "command": "/help", "args": []})
    assert intake.gate(q, type("P", (), {"destinations": [], "roles_in": lambda *a: [], "person": lambda *a: None,
                                         "member": lambda *a: None})(), "bot", lambda *a: False).action == "drop"


def test_a_guest_is_not_given_the_villas_status(tmp_path, kiosk, monkeypatch):
    # architecture review round 8: the status check before each answer names the offline devices, the open alerts and
    # the locks, which the guest's tablet does not show
    v = make_agent(tmp_path, policy(), roster=ROSTER, skills=["villa-concierge"], reader=FakeHA(tools=[tool("ha_get_state")]),
                   kiosk=kiosk)
    ai = FakeAI("ok").install(monkeypatch)
    kiosk.person_asks("guest", "Is it warm inside?")
    kiosk.person_asks("owner", "Is it warm inside?")
    collect(v)
    by_role = {("guest" if "role guest" in r["prompt"] else "owner"): r["prompt"] for r in ai.runs}
    assert "villa-concierge skill" in by_role["owner"] and "villa-concierge skill" not in by_role["guest"]


def test_an_answer_the_kiosk_did_not_take_arrives_after_a_restart(agent, kiosk):
    # ⚠️ architecture review round 16: a turn was written once — a Kiosk restarting, and the answer never appeared; what
    # was owed was held in memory, so a restart lost it too
    from helpers import restarted
    chat = tablet.chat_of("owner")
    kiosk.unreachable = True
    mid = asyncio.run(agent.delivery.reply(chat, "The pool pump is on."))
    assert mid and kiosk.conversation("owner") == []
    again = restarted(agent)                              # the Kiosk still down while the agent starts again
    kiosk.unreachable = False
    asyncio.run(again.housekeeping())                     # the first pass after a start sends what is owed
    assert [t["text"] for t in kiosk.conversation("owner")] == ["The pool pump is on."]
    pushed = len(kiosk.turns_pushed)
    again.owed._retry_s = lambda: 0                       # the next pass due at once: nothing is owed any more
    asyncio.run(again.housekeeping())
    assert len(kiosk.turns_pushed) == pushed, "taken once: never written again"


def test_the_newest_copy_of_an_owed_turn_wins(agent, kiosk):
    chat = tablet.chat_of("owner")
    kiosk.unreachable = True

    async def go():
        mid = await agent.delivery.send(chat, "VESTA is preparing the report.")
        await agent.delivery.edit(chat, mid, "The report is ready.")
        kiosk.unreachable = False
        agent.owed._retry_s = lambda: 0
        await agent.housekeeping()
        # owed, then a newer copy taken: the one owed is never written over it
        kiosk.unreachable = True
        mid = await agent.delivery.send(chat, "Looking at the gate.")
        kiosk.unreachable = False
        await agent.delivery.edit(chat, mid, "The gate is closed.")
        await agent.housekeeping()
    asyncio.run(go())
    assert [t["text"] for t in kiosk.conversation("owner")] == ["The report is ready.", "The gate is closed."]
    assert [t.get("text") for t in kiosk.turns_pushed if t["key"].startswith("turn:")] == \
        ["The report is ready.", "The gate is closed."]


def test_an_edit_after_a_restart_keeps_the_turns_pictures(agent, kiosk):
    # each turn's last record was held in memory: after a restart an edit rewrote it as words alone, its pictures gone
    from helpers import restarted
    chat = tablet.chat_of("owner")
    jpeg = base64.b64encode(b"\xff\xd8\xff camera").decode()
    mid = asyncio.run(agent.delivery.reply(chat, "The gate, looked at now.", photos=[(jpeg, "image/jpeg")]))
    again = restarted(agent)
    assert asyncio.run(again.delivery.edit(chat, mid, "The gate is closed."))
    (turn,) = kiosk.conversation("owner")
    assert turn["text"] == "The gate is closed." and turn["photos"] == [jpeg], turn


@pytest.mark.parametrize("label", ["🔎 Investigate this", "No, thanks"])
def test_a_button_pressed_on_a_tablet_answer_never_comes_back(agent, kiosk, monkeypatch, label):
    # owner, 2026-11-04 (a screenshot of the tablet's conversation): "the offered buttons are coming back, even if i
    # previously already clicked on them" — only the open page hid them; the turn itself kept them at every later read
    FakeAI(lambda run: "Read. For a full analysis write /investigate followed by your question.").install(monkeypatch)
    kiosk.person_asks("owner", "Why did the pool pump keep starting?")
    collect(agent)
    (offered,) = [t for t in kiosk.conversation("owner") if t.get("buttons")]
    button = next(b for b in offered["buttons"] if b["label"] == label)
    kiosk.person_presses("owner", offered["key"], button["kind"], button["id"])
    collect(agent)
    now = next(t for t in kiosk.conversation("owner") if t["key"] == offered["key"])
    assert "buttons" not in now, now                                        # what every later read of it shows
    # …and says what was chosen, by whom, under its words, as Telegram's copy does
    # (its one bottom line, under an empty line: owner, 2026-12-07)
    assert now["text"].startswith("Read. For a full analysis") and "\n\n" in now["text"] and "Status:" not in now["text"], now["text"]
    assert now["text"].endswith(" by Owner in VESTA"), now["text"]


def test_an_answer_pressed_before_the_fix_loses_its_buttons_at_the_start(agent, kiosk, monkeypatch):
    # a turn pressed before 0.12.448 kept its buttons: the next start takes off the ones that can no longer be pressed
    FakeAI(lambda run: "Read. For a full analysis write /investigate followed by your question.").install(monkeypatch)
    kiosk.person_asks("owner", "Why did the pool pump keep starting?")
    kiosk.person_asks("owner", "And the jacuzzi?")
    collect(agent)
    pressed, other = [t for t in kiosk.conversation("owner") if t.get("buttons")]
    oid = pressed["buttons"][0]["id"]
    assert agent.state.claim_command_offer(oid, tablet.chat_of("owner"))   # pressed, as a release before the fix did
    assert asyncio.run(agent.tablet.settle_spent(agent.command_offers.spent)) == 1
    held = {t["key"]: t for t in kiosk.conversation("owner")}
    assert "buttons" not in held[pressed["key"]] and held[pressed["key"]]["text"] == pressed["text"]
    assert held[other["key"]]["buttons"] == other["buttons"]                # one still to press keeps its buttons
