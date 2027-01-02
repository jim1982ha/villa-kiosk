"""An alert card read by the owner (2026-10-16, alert #43): a rule's alert in the group, its all-clear, the same alert
back within the reopen window, then a reminder — and what each card says of it. Synthetic villa; ids invented.

The six points of the owner's page, as checked here:
1. a step's bottom line says what was sent, when and to whom — a quiet edit of the group's copy never reads as if it
   happened at that message's own time — and the step is not then told twice;
2. the rule's all-clear and the closing note to the facility manager are ONE line;
3. a new run of the alert starts at its own "- Back at …" line, shaped like every other step;
4. "To:" counts the rule's own chat from the first message — REVERSED by the owner on 2026-10-17: "To:" follows the
   priority (the roles it reaches, then whoever a later step went to), whatever chat the rule posts in;
A. the roles read "FM" in every line of an alert card's "Status:" and its "To:".
(5, the rule's own text, and 6, the buttons in the group, are left as they are: the report says why.)"""
from __future__ import annotations

import asyncio
import re
from datetime import datetime, timedelta, timezone

import pytest

from helpers import bottom, make_agent, recipients, status, story, title
from ha_fake import FakeHA, tool
from telegram_fake import BOT
from vesta_agent import layout
from vesta_agent.layout import head_text
from vesta_agent.ha_events import CONTEXT_KEY
from vesta_agent.roster import Roster

pytestmark = pytest.mark.usefixtures("one_reminder")      # its cards are read with a reminder on them

OWNER, FM = 111, 222
GROUP, FM_CHAT = -100123, 222
RULE = "automation.critical_condition_phase"
SUMMARY = "⚡ Phase C high\nPhase C 4580 W\nAbove 4000 W, Held 15min"
#: A Status moment: its time alone on the alert's day, "08/11 09:20" another (timeutil.status_moment), whole elsewhere
T = r"(?:\d\d/\d\d(?:/\d{4})? )?\d\d:\d\d"


def run(coro):
    return asyncio.run(coro)


@pytest.fixture
def agent(tmp_path):
    v = make_agent(tmp_path, {}, roster=Roster.of(owner=[(OWNER, "Owner"), (GROUP, "Owner chat")], fm=[(FM, "Wayan"), (FM_CHAT, "Facility manager chat")]), skills=["alert-desk"],
                   reader=FakeHA(tools=[tool("ha_get_state")]))
    v.bot_username = BOT["username"]
    return v


def rule(v, phase: str, run_no: int, mid: int | None, priority: str | None = None, chat: int = GROUP, **extra):
    """The villa's rule: its own message in the group (or `chat`; `mid` None: none), then its event — one run, one
    context (`extra`: more of the event's fields)."""
    ctx = f"RUN-{run_no}-{phase}-{mid}"
    if mid is not None:
        run(v.on_ha_event("telegram_sent", {"chat_id": chat, "message_id": mid, "bot": BOT, CONTEXT_KEY: ctx}))
    if extra.get("blueprint", "critical_condition") == "critical_condition":
        extra.setdefault("all_clear", True)
    run(v.on_ha_event("vesta_critical_event", {
        "blueprint": "critical_condition", "rule_id": RULE, "incident_id": f"{RULE}-{run_no}", "phase": phase,
        "severity": "critical", "label": "Phase C high", "entities": ["sensor.phase_c"], "summary": SUMMARY,
        "timestamp": datetime.now(timezone.utc).isoformat(), CONTEXT_KEY: ctx, **({"priority": priority} if priority else {}),
        **extra}))


def tick(v, minutes):
    at = (datetime.now(timezone.utc) + timedelta(minutes=minutes)).isoformat()
    run(v.run_code_job(v.skills.get("alert-desk"), f"desk.py tick --now {at}", 60))


def card(v, chat) -> str:
    return v.thread.shown(1)[chat]["text"]


def status_lines(v, chat) -> list[str]:
    """Chat `chat`'s copy's story as it keeps it (every step, then where it stands); its Telegram message shows where it
    stands alone, its ONE bottom line, no "Status:" (owner, 2026-12-07)."""
    text, st = card(v, chat), story(v, chat)
    assert "Status:" not in text and bottom(text) in st, (text, st)
    return st


def same_line(a: str, b: str) -> bool:
    """Two bottom lines saying the same, their icon and how their moments are written aside (the tablet keeps them
    whole, Telegram writes a moment of the alert's day as its time alone)."""
    plain = lambda s: re.sub(rf"\b(?:on|at) {T}", "at —", s.removeprefix("✅ "))      # noqa: E731
    return plain(a) == plain(b)


def to_of(v, chat) -> str:
    """Whom chat `chat`'s copy is to, as its heading keeps it; its last line names them only when it is shared with
    another role than the chat's (owner, 2027-01-02)."""
    to, own = v.thread.shown(1)[chat]["parts"]["head"]["to"], {GROUP: "Owner", FM_CHAT: "FM"}[chat]
    assert recipients(card(v, chat)) == ("" if to.replace(" (escalation)", "") == own else to), (to, card(v, chat))
    return to


def test_to_follows_the_priority_never_the_chat_the_rule_posts_in(agent):
    # owner, 2026-10-17 (told it reverses 2026-10-16's point 4): a P2 reaches the FM — "(FM)" in the group too, where
    # the owner reads it; once escalated, the owner's copy names the owner, and why (owner, 2026-11-12: "To:" is whom
    # that copy went to, "(escalation)" for a role the priority does not reach)
    rule(agent, "opened", 1, 500)
    assert to_of(agent, GROUP) == "FM"
    assert to_of(agent, FM_CHAT) == "FM"
    tick(agent, 20)
    tick(agent, 50)
    assert to_of(agent, GROUP) == "Owner (escalation)"
    assert to_of(agent, FM_CHAT) == "FM"


def test_an_escalated_alert_names_the_owner_in_his_group_until_it_is_closed(agent):
    # owner, 2026-12-31, live #397-P2: escalated to the owner's group at 08:30, cleared at 10:50 — the group's title
    # turned to "FM (watch)", the all-clear's own recipient, then back to "Owner (escalation) (closed)"
    rule(agent, "opened", 1, 500)
    tick(agent, 20)
    tick(agent, 50)
    # one state at a time (owner, 2026-12-31, #398): "Escalation" while open, then "Cleared", "Closed"
    assert title(card(agent, GROUP)) == "#1-P2, Escalation"
    assert title(card(agent, FM_CHAT)) == "#1-P2, Existing"
    rule(agent, "resolved", 1, None)
    assert title(card(agent, GROUP)) == "#1-P2, Cleared"
    assert title(card(agent, FM_CHAT)) == "#1-P2, Cleared"
    tick(agent, 400)
    assert title(card(agent, GROUP)) == "#1-P2, Closed"
    assert title(card(agent, FM_CHAT)) == "#1-P2, Closed"


def test_an_answer_in_the_group_never_widens_to(agent):
    # owner, 2026-10-17: a copy for no role (the answer to a press, in its own chat) is about the roles the incident
    # already reached — Done pressed in the group the owner reads must not turn a P2's "To: FM" into "Owner & FM"
    rule(agent, "opened", 1, 500)
    run(agent.on_ha_event("telegram_callback", {"id": "cb", "data": "i:1:done", "chat_id": GROUP, "user_id": OWNER,
                                                "message": {"message_id": 500, "chat": {"id": GROUP}}, "bot": BOT}))
    assert agent.tg.toasts, "a press on the rule's own copy, taken over, is the agent's to answer"
    assert title(card(agent, GROUP)).endswith(", Cleared"), card(agent, GROUP)     # closed, watched (owner, 2026-10-25)
    assert to_of(agent, GROUP) == "FM", card(agent, GROUP)
    # the VESTA UI card tells every step, each to whom it went: the FM's alone
    hist = agent.notices.history_lines(1)
    assert hist and all(ln.endswith(" (to: FM)") for ln in hist), hist


def test_a_p1_names_both_roles_from_its_first_message(agent):
    rule(agent, "opened", 1, 500, priority="P1")
    assert to_of(agent, GROUP) == "Owner & FM"


def test_the_rules_all_clear_and_the_closing_note_are_one_line(agent):
    # point 2: "Update sent 15:40 to Owner" and "Closing note sent 15:40 to Facility Manager" for one end
    rule(agent, "opened", 1, 500)
    rule(agent, "resolved", 1, 501)
    # the incident's story, as the VESTA UI card tells it
    hist = agent.notices.history_lines(1)
    # the close standing is the card's bottom line, never also a line above it (owner, 2026-11-05, #118); its step is
    # kept once, with whom it went to, for when the alert comes back (below)
    assert len(hist) == 1 and re.fullmatch(rf"- Alert sent {T} \(to: FM\)", hist[0]), hist
    assert [h["stage"] for h in agent.state.incident_history(1)] == ["new", "closed"]
    assert status_lines(agent, FM_CHAT)[-1].startswith("✅ Cleared at "), card(agent, FM_CHAT)
    assert not any("Update sent" in ln or "Closing note" in ln for ln in status_lines(agent, FM_CHAT))


def test_not_a_problem_then_the_rules_late_all_clear_tell_the_press_once(agent):
    # owner, 2026-11-05 (#118): "Not a problem" at 00:19; the rule's all-clear at 00:27 made the card "Cleared on 00:27.
    # Watch 1h" with "- Closing note sent" twice above it, and its watch's end summed up that "Cleared"
    rule(agent, "opened", 1, 500, priority="P1")                          # to the owner too: the group lists it
    run(agent.on_ha_event("telegram_callback", {"id": "cb", "data": "i:1:not_a_problem", "chat_id": GROUP,
                                                "user_id": OWNER, "message": {"message_id": 500, "chat": {"id": GROUP}},
                                                "bot": BOT}))
    rule(agent, "resolved", 1, 501)
    tick(agent, 24 * 60)
    lines = status_lines(agent, GROUP)
    assert len(lines) == 2 and lines[0].startswith("- Alert sent "), lines
    # as pressed, word for word, then its end (owner, 2026-12-12, #308)
    assert re.fullmatch(rf"✅ Not a problem (?:on|at) {T} by Owner\. Cleared (?:on|at) {T}\.", lines[1]), lines
    assert not any("Closing note" in ln or "did not come back" in ln for ln in lines), lines


@pytest.mark.parametrize("villa_says_it", [True, False])
def test_the_end_of_an_alert_closed_not_a_problem_is_a_quiet_line_of_its_card(agent, villa_says_it):
    # owner, 2026-12-12 (#308): "Not a problem" at 18:25, the door locked at 20:12; the villa's all-clear at 20:13
    # replaced the 18:23 card by a new message still saying only "Not a problem at 18:25" — a fresh notification with
    # old words, nothing saying the door was locked. The card stays, edited (no sound), its close and then its end; an
    # older automation's own all-clear message goes, a newer one sends none
    rule(agent, "opened", 1, 500, priority="P1")
    run(agent.on_ha_event("telegram_callback", {"id": "cb", "data": "i:1:not_a_problem", "chat_id": GROUP,
                                                "user_id": OWNER, "message": {"message_id": 500, "chat": {"id": GROUP}},
                                                "bot": BOT}))
    sent, others = len(agent.tg.sent), {c: r["mid"] for c, r in agent.thread.shown(1).items()}
    rule(agent, "resolved", 1, 501 if villa_says_it else None)
    shown = agent.thread.shown(1)
    assert {c: r["mid"] for c, r in shown.items()} == others, shown          # every chat keeps its card
    assert len(agent.tg.sent) == sent, agent.tg.sent[sent:]                    # nothing new rings
    assert ((GROUP, 501) in [tuple(d) for d in agent.tg.deleted]) == villa_says_it, agent.tg.deleted
    ended = rf"✅ Not a problem (?:on|at) {T} by Owner\. Cleared (?:on|at) {T}\."
    for chat in shown:
        assert re.fullmatch(ended, bottom(card(agent, chat))), card(agent, chat)
    # the tablet's card says the same
    assert re.fullmatch(ended.removeprefix("✅ "), agent.state.incident_card(1)["parts"]["status"].removeprefix("✅ ")), \
        agent.state.incident_card(1)["parts"]


@pytest.mark.parametrize("villa_says_it", [True, False])
@pytest.mark.parametrize("still_true", [True, False])
def test_the_automation_giving_up_after_not_a_problem_is_a_quiet_line_of_its_card(agent, villa_says_it, still_true):
    # owner, 2026-11-04 (#117) then 2026-12-12 (#308's rule for every villa message about an alert closed already):
    # "Not a problem" pressed, then the automation's own "no longer tracking this incident" became the card again, a
    # fresh message repeating the close. The card stays, edited (no sound): its close, then that the automation stopped
    # watching it; the villa's own message goes; the tablet's card says the same
    rule(agent, "opened", 1, 500, priority="P1")
    run(agent.on_ha_event("telegram_callback", {"id": "cb", "data": "i:1:not_a_problem", "chat_id": GROUP,
                                                "user_id": OWNER, "message": {"message_id": 500, "chat": {"id": GROUP}},
                                                "bot": BOT}))
    closed = {c: bottom(card(agent, c)) for c in agent.thread.shown(1)}
    sent, others = len(agent.tg.sent), {c: r["mid"] for c, r in agent.thread.shown(1).items()}
    rule(agent, "abandoned", 1, 501 if villa_says_it else None, still_true=still_true)
    shown = agent.thread.shown(1)
    assert {c: r["mid"] for c, r in shown.items()} == others, shown          # every chat keeps its card
    assert len(agent.tg.sent) == sent, agent.tg.sent[sent:]                    # nothing new rings
    assert ((GROUP, 501) in [tuple(d) for d in agent.tg.deleted]) == villa_says_it, agent.tg.deleted
    lines = {c: bottom(card(agent, c)) for c in shown}
    for chat, line in lines.items():
        # its close word for word, then one more sentence saying what the automation did
        assert line.startswith(f"{closed[chat]} ") and len(line) > len(closed[chat]) + 5, (closed[chat], line)
    assert len(set(lines.values())) == 1, lines
    tablet = agent.state.incident_card(1)["parts"]["status"]
    assert same_line(tablet, lines[GROUP]), (tablet, lines)


def test_a_lasting_repeat_after_not_a_problem_never_reaches_the_card_as_a_new_message(agent):
    # owner, 2026-11-20 (#201) then 2026-12-12 (#308's rule): the automation's repeat of a door left unlocked on
    # purpose replaced the card by a new message repeating "Not a problem"; the card stays, its line added after the
    # close, and the automation's own message goes. Its all-clear later replaces that line by the end
    rule(agent, "opened", 1, 500, chat=FM_CHAT)                          # a P2: the facility manager's chat alone
    run(agent.on_ha_event("telegram_callback", {"id": "cb", "data": "i:1:not_a_problem", "chat_id": FM_CHAT,
                                                "user_id": FM, "message": {"message_id": 500, "chat": {"id": FM_CHAT}},
                                                "bot": BOT}))
    closed, sent = bottom(card(agent, FM_CHAT)), len(agent.tg.sent)
    rule(agent, "opened", 1, 501, chat=FM_CHAT)
    shown = agent.thread.shown(1)
    assert shown[FM_CHAT]["mid"] == 500 and (FM_CHAT, 501) in agent.tg.deleted and len(agent.tg.sent) == sent
    lasting = bottom(card(agent, FM_CHAT))
    assert lasting.startswith(f"{closed} ") and lasting != closed, lasting
    assert same_line(agent.state.incident_card(1)["parts"]["status"], lasting)
    rule(agent, "resolved", 1, None)
    ended = bottom(card(agent, FM_CHAT))
    assert re.fullmatch(rf"{re.escape(closed)} Cleared (?:on|at) {T}\.", ended), ended     # replaced, never added
    assert agent.thread.shown(1)[FM_CHAT]["mid"] == 500 and len(agent.tg.sent) == sent


def test_each_restart_of_the_villa_keeps_its_own_message_in_both_chats_after_not_a_problem(agent):
    # owner, 2027-01-02 (#373): the 11:15 restart's message was deleted from the facility manager's chat
    said = dict(blueprint="critical_system", rule_id="automation.critical_system_guard", priority="P1",
                entities=["automation.example"], label="The villa's system restarted", summary="Restarted.\nLeft off: Example.")
    def restarts(no, *mids):
        for chat, mid in zip((GROUP, FM_CHAT), mids):
            run(agent.on_ha_event("telegram_sent", {"chat_id": chat, "message_id": mid, "bot": BOT,
                                                    CONTEXT_KEY: f"RUN-{no}-opened-None"}))
        rule(agent, "opened", no, None, **said)
    restarts(1, 500, 600)
    run(agent.on_ha_event("telegram_callback", {"id": "cb", "data": "i:1:not_a_problem", "chat_id": GROUP,
                                                "user_id": OWNER, "message": {"message_id": 500, "chat": {"id": GROUP}},
                                                "bot": BOT}))
    restarts(2, 501, 601)
    shown = agent.thread.shown(2)                                        # an alert of its own, the first as it was
    assert {c: shown[c]["mid"] for c in (GROUP, FM_CHAT)} == {GROUP: 501, FM_CHAT: 601}
    assert not {(GROUP, 501), (FM_CHAT, 601)} & {tuple(d) for d in agent.tg.deleted}
    assert all("Closed" not in shown[c]["text"] and shown[c]["buttons"] for c in (GROUP, FM_CHAT)), shown


def test_a_lasting_repeat_becomes_the_card_of_a_chat_whose_card_was_deleted(agent):
    # owner, 2027-01-02 (#373): "Not a problem", the card deleted in the owner's chat, then the villa restarted: its
    # message stayed there as it came, "New alert" and no number, while the facility manager's card said the line
    rule(agent, "opened", 1, 500, priority="P1")
    run(agent.on_ha_event("telegram_callback", {"id": "cb", "data": "i:1:not_a_problem", "chat_id": GROUP,
                                                "user_id": OWNER, "message": {"message_id": 500, "chat": {"id": GROUP}},
                                                "bot": BOT}))
    sent = len(agent.tg.sent)
    agent.tg.gone.add((GROUP, 500))
    rule(agent, "opened", 2, 501, priority="P1")
    shown = agent.thread.shown(1)[GROUP]
    assert shown["mid"] == 501 and ", Closed" in shown["text"].split("\n")[0], shown
    assert re.fullmatch(rf"✅ Not a problem (?:on|at) {T} by Owner\. Still there (?:on|at) {T}\.", bottom(shown["text"])), shown
    assert (GROUP, 501) not in agent.tg.deleted and len(agent.tg.sent) == sent


def test_not_a_problem_on_a_p2_reopens_its_card_when_it_becomes_a_p1(agent):
    # 2027-01-01: the facility manager closed a P2 "Not a problem", the same run rose to a P1: the card stayed closed,
    # struck through, without buttons. It opens again under its number, for the owner too, rung once
    rule(agent, "opened", 1, 500, priority="P2", chat=FM_CHAT)
    run(agent.on_ha_event("telegram_callback", {"id": "cb", "data": "i:1:not_a_problem", "chat_id": FM_CHAT,
                                                "user_id": FM, "message": {"message_id": 500, "chat": {"id": FM_CHAT}},
                                                "bot": BOT}))
    sent = len(agent.tg.sent)
    rule(agent, "opened", 1, 501, priority="P1", chat=FM_CHAT)
    assert "#1-P1" in card(agent, FM_CHAT) and "Now P1" in bottom(card(agent, FM_CHAT)) and "<s>" not in card(agent, FM_CHAT)
    shown = agent.thread.shown(1)
    assert shown[FM_CHAT]["mid"] == 501, "the villa's own P1 message becomes the card: the phone rings once"
    assert [s[0] for s in agent.tg.sent[sent:]].count(FM_CHAT) == 0


@pytest.mark.parametrize("old", ["after_close", "as_it_stands", "lasting"])
def test_an_older_desks_word_about_an_alert_closed_already_follows_the_same_rule(agent, old):
    # review of 2026-12-13's item 1: a desk a villa edited keeps its own script, which still says a late all-clear with
    # `after_close` and a giving up or a lasting repeat with `as_it_stands` (its words: the close again). It must run, and
    # what each chat and the VESTA UI card show follow the #308 rule: the card stays, the villa's message goes
    from vesta_shared import result as R
    rule(agent, "opened", 1, 500, priority="P1")
    run(agent.on_ha_event("telegram_callback", {"id": "cb", "data": "i:1:not_a_problem", "chat_id": GROUP,
                                                "user_id": OWNER, "message": {"message_id": 500, "chat": {"id": GROUP}},
                                                "bot": BOT}))
    closed = {c: bottom(card(agent, c)) for c in agent.thread.shown(1)}
    sent, others = len(agent.tg.sent), {c: r["mid"] for c, r in agent.thread.shown(1).items()}
    run(agent.on_ha_event("telegram_sent", {"chat_id": GROUP, "message_id": 501, "bot": BOT, CONTEXT_KEY: "OLD-RUN"}))
    close_again = agent.state.incident_card(1)["parts"]["status"]
    shape = {"after_close": dict(stage="closed", status="Cleared on {time}.", after_close=True),
             "as_it_stands": dict(stage="closed", status=close_again, as_it_stands=True),
             "lasting": dict(stage="lasting", status=close_again, as_it_stands=True,
                             since=datetime.now(timezone.utc).isoformat())}[old]
    run(agent.outcome.carry_out({"ha_messages": [R.ha_message(1, SUMMARY, "OLD-RUN", **shape)]}, "alert-desk"))
    shown = agent.thread.shown(1)
    assert {c: r["mid"] for c, r in shown.items()} == others, shown          # every chat keeps its card
    assert len(agent.tg.sent) == sent and (GROUP, 501) in [tuple(d) for d in agent.tg.deleted], agent.tg.deleted
    for chat in shown:
        line = bottom(card(agent, chat))
        if old == "after_close":
            assert re.fullmatch(rf"{re.escape(closed[chat])} Cleared (?:on|at) {T}\.", line), line
        else:
            assert line == closed[chat], line                                 # the close never said twice
    assert same_line(agent.state.incident_card(1)["parts"]["status"], bottom(card(agent, GROUP)))


def test_a_second_end_replaces_the_first_and_a_chat_without_a_card_reads_the_same_line(agent):
    # reviewer, 2026-12-12 (#308's fix): a second late all-clear (a restart's replay, another run's) said the end twice,
    # and a chat holding no card took the villa's message over saying the end alone, the person's close lost
    rule(agent, "opened", 1, 500, chat=FM_CHAT)                          # a P2: the facility manager's chat alone
    assert GROUP not in agent.thread.shown(1)
    run(agent.on_ha_event("telegram_callback", {"id": "cb", "data": "i:1:not_a_problem", "chat_id": FM_CHAT,
                                                "user_id": FM, "message": {"message_id": 500, "chat": {"id": FM_CHAT}},
                                                "bot": BOT}))
    sent = len(agent.tg.sent)
    ended = rf"✅ Not a problem (?:on|at) {T} by Wayan\. Cleared (?:on|at) {T}\."
    rule(agent, "resolved", 1, None)                                      # a newer automation: no message of its own
    rule(agent, "resolved", 1, 601, chat=FM_CHAT)                         # an older one's, replayed: it goes
    rule(agent, "resolved", 1, 602)                                       # in the group, which holds no card
    shown = agent.thread.shown(1)
    assert shown[FM_CHAT]["mid"] == 500 and shown[GROUP]["mid"] == 602, shown
    assert (FM_CHAT, 601) in agent.tg.deleted and len(agent.tg.sent) == sent, (agent.tg.deleted, agent.tg.sent[sent:])
    for chat in (FM_CHAT, GROUP):
        assert re.fullmatch(ended, bottom(card(agent, chat))), card(agent, chat)
    tablet = agent.state.incident_card(1)["parts"]["status"]
    assert re.fullmatch(ended.removeprefix("✅ "), tablet) and tablet.count("Cleared") == 1, tablet


def test_the_late_all_clear_of_an_alert_the_desk_closed_leaves_its_cards_as_they_are(agent):
    # its close already said its end ("Cleared at …"): nothing added; a chat holding no card reads the same line
    rule(agent, "opened", 1, 500, chat=FM_CHAT)
    rule(agent, "resolved", 1, 501, chat=FM_CHAT)                         # over while open: the desk's close
    line = bottom(card(agent, FM_CHAT))
    assert re.fullmatch(rf"✅ Cleared (?:on|at) {T}\..*", line), line
    sent = len(agent.tg.sent)
    rule(agent, "resolved", 1, 502, chat=FM_CHAT)                         # a late all-clear: it goes
    rule(agent, "resolved", 1, 503)                                       # in the group, which holds no card
    shown = agent.thread.shown(1)
    assert shown[FM_CHAT]["mid"] == 501 and (FM_CHAT, 502) in agent.tg.deleted and len(agent.tg.sent) == sent
    assert bottom(card(agent, FM_CHAT)) == line and bottom(card(agent, GROUP)) == line, (card(agent, FM_CHAT),
                                                                                       card(agent, GROUP))


def test_not_a_problem_is_closed_at_once_and_its_rules_repeats_are_lines_of_its_card(agent):
    # owner, 2026-11-21 (#210: "Shouldn't it become closed directly?"): the Cockpit put its fault under Closed at once
    # while Telegram said "(cleared)" for 1h. Closed at once, no watch, the same on both
    rule(agent, "opened", 1, 500, priority="P1")
    run(agent.on_ha_event("telegram_callback", {"id": "cb", "data": "i:1:not_a_problem", "chat_id": GROUP,
                                                "user_id": OWNER, "message": {"message_id": 500, "chat": {"id": GROUP}},
                                                "bot": BOT}))
    text = card(agent, GROUP)
    assert ", Closed" in text.split("\n")[0] and "Watch" not in text, text
    assert re.fullmatch(rf"✅ Not a problem (?:on|at) {T} by Owner\.", status_lines(agent, GROUP)[-1]), text
    sent = len(agent.tg.sent)
    for mid in (501, 502, 503):
        rule(agent, "opened", 1, mid)                                      # its rule's repeats: nobody rung
    # ...and the alert's ONE card says it, never a "New alert" card of its own beside it (owner, 2026-11-20: "Wasn't it
    # merged into a single telegram notification before?"): the card stays where it is, the villa's messages go
    # (owner, 2026-12-12, #308's rule for every villa message about an alert closed already)
    shown = agent.thread.shown(1)[GROUP]
    assert shown["mid"] == 500 and "New alert" not in shown["text"] and ", Closed" in shown["text"].split("\n")[0], shown
    assert {(GROUP, m) for m in (501, 502, 503)} <= {tuple(d) for d in agent.tg.deleted}, agent.tg.deleted
    assert len(agent.tg.sent) == sent, agent.tg.sent[sent:]
    # each repeat its own time, on ONE line counted from the close (owner, 2026-11-20, #208: "I still receive telegram
    # notification without seeing any new texts in the status section"), the close still the last line, saying after
    # it that its problem is still there
    lines = status_lines(agent, GROUP)
    assert re.fullmatch(rf"- Still there at {T}, {T}, {T} since {T}", lines[-2]), lines
    assert re.fullmatch(rf"✅ Not a problem (?:on|at) {T} by Owner\. Still there (?:on|at) {T}\.", lines[-1]), lines
    assert bottom(shown["text"]) == lines[-1], shown
    assert sum(ln.startswith("- Still there") for ln in lines) == 1, lines
    # the tablet's card and the Kiosk fault's story tell it too
    assert any(x["note"].startswith("Still there, 3 times since ") for x in agent.notices.story(1))
    tick(agent, 5 * 60)                                                    # nothing more said: no watch to end
    assert status_lines(agent, GROUP) == lines


def test_the_all_clear_of_a_run_restarted_after_not_a_problem_is_its_cards(agent):
    # owner, 2026-11-21 (#210): the villa's system restarted while the door stayed unlocked; its all-clear, from the
    # restarted run, stayed a message of its own ("Cleared on 14:07") under the card it ends
    rule(agent, "opened", 1, 500, priority="P1")
    run(agent.on_ha_event("telegram_callback", {"id": "cb", "data": "i:1:not_a_problem", "chat_id": GROUP,
                                                "user_id": OWNER, "message": {"message_id": 500, "chat": {"id": GROUP}},
                                                "bot": BOT}))
    rule(agent, "opened", 2, 501)                                         # the restarted run's repeat: the same card
    rule(agent, "resolved", 2, 502)                                       # its all-clear: a line of the card
    shown = agent.thread.shown(1)[GROUP]
    assert shown["mid"] == 500 and ", Closed" in shown["text"].split("\n")[0], shown
    assert re.fullmatch(rf"✅ Not a problem (?:on|at) {T} by Owner\. Cleared (?:on|at) {T}\.",
                        status_lines(agent, GROUP)[-1]), shown


def test_a_lasting_repeat_is_a_line_of_the_chats_first_told_never_of_the_owner_escalated_to(agent):
    # owner, 2026-11-20 (#201): a P2 to the facility manager, escalated to the owner, then "Not a problem" — the rule's
    # repeats are lines of the FM's card; the owner's chats, joined at the escalation, list closes and presses only
    rule(agent, "opened", 1, 500, chat=FM_CHAT)
    tick(agent, 20)
    tick(agent, 50)                                                        # the escalation: the owner's chats
    run(agent.on_ha_event("telegram_callback", {"id": "cb", "data": "i:1:not_a_problem", "chat_id": FM_CHAT,
                                                "user_id": FM, "message": {"message_id": agent.thread.shown(1)[FM_CHAT]["mid"],
                                                                           "chat": {"id": FM_CHAT}}, "bot": BOT}))
    owners = {c: card(agent, c) for c in (GROUP, OWNER)}
    for mid in (501, 502):
        rule(agent, "opened", 1, mid, chat=FM_CHAT)
    lines = status_lines(agent, FM_CHAT)
    assert sum(ln.startswith("- Still there") for ln in lines) == 1, lines
    assert any(re.fullmatch(rf"- Still there at {T}, {T} since {T}", ln) for ln in lines), lines
    assert {c: card(agent, c) for c in (GROUP, OWNER)} == owners


def test_a_run_that_came_back_starts_at_a_back_at_line_and_a_reminder_carries_its_own_time(agent):
    rule(agent, "opened", 1, 500)
    rule(agent, "resolved", 1, 501)
    rule(agent, "opened", 2, 502)                       # back within the reopen window: the same #1
    assert set(agent.thread.shown(1)) == {GROUP, FM_CHAT}
    back = card(agent, GROUP)
    assert back.startswith("#1-P2, Existing\n")
    assert re.fullmatch(rf"Back at {T}, 2nd time in 7 days",
                        status(back).removeprefix("⚙️ ")), status(back)
    before = card(agent, GROUP)
    tick(agent, 20)                                     # the reminder: to the FM alone
    # owner, 2026-11-20, live #201 (reversing 2026-11-07 #146-P2 "every copy the same"): a step to the FM alone
    # leaves the owner's group copy as it was
    assert card(agent, GROUP) == before and card(agent, FM_CHAT) != before
    group = card(agent, FM_CHAT)                        # the FM's copy tells it
    # point 1: the bottom line says its own step — never "Reminder: no answer after 15min" alone under 18:03
    assert re.fullmatch(rf"⚙️ Reminder sent {T}, No answer after 15min", status_lines(agent, FM_CHAT)[-1]), group
    lines = status_lines(agent, FM_CHAT)
    # ... and is told once: the history above it stops before it (drawn as it stood before this step)
    assert sum("Reminder sent" in ln for ln in lines) == 1, lines
    # point 3: the second run starts at its own "- Back at" line, shaped like every other step (owner, 2026-10-17,
    # #51: "— Came back … —" then "- Came-back alert sent …" were two shapes for one moment; reworded 2026-10-18, #52:
    # the count after a comma, whom in brackets); A: "FM", never "Facility Manager"
    assert re.fullmatch(rf"- Back at {T}, 2nd time in 7 days \(to: FM\)", lines[2]), lines
    # the close in its own words, its moment and its watch (architecture review 22, card 6: "- Closing note sent …"
    # said a message went, never what closed it)
    assert re.fullmatch(rf"- Cleared (?:on|at) {T}\. Watch .+", lines[1]) and lines[3].startswith("⚙️ Reminder sent"), lines
    assert not any("ame back" in ln or "ame-back" in ln or ln.startswith("—") for ln in lines), lines
    assert "Facility Manager" not in group and "facility manager" not in group
    fm_before = card(agent, FM_CHAT)
    tick(agent, 50)                                     # the escalation: to the owner — in the group, not the FM's chat
    lines = status_lines(agent, GROUP)
    assert re.fullmatch(rf"⚙️ FM alerted at {T}, Escalation sent at {T}", lines[-1]), lines
    # the VESTA UI card, everyone's, tells every step before it, the FM's reminder too; the group's message never
    # showed the reminder (owner, 2026-11-20, live #201); the escalation leaves the FM's copy as it was
    assert re.fullmatch(rf"- Alert sent {T} \(to: FM\)", lines[0]) and lines[2].startswith("- Back at "), lines
    assert lines[3].startswith("- Reminder sent ") and "Reminder" not in card(agent, GROUP), lines
    assert card(agent, FM_CHAT) == fm_before and to_of(agent, FM_CHAT) == "FM", fm_before


def test_the_back_line_counts_the_runs_and_an_older_record_has_none():
    from datetime import datetime
    from vesta_agent.notice import Notices, _ordinal
    n = Notices(None, lambda: None, "UTC")
    at = datetime.fromisoformat("2026-10-16T18:03:00+00:00")
    assert n.step("back", {"fm"}, at, 3) == "Back at 16/10/2026 18:03, 3rd time in 7 days (to: FM)"
    assert n.step("back", {"fm"}, at) == "Back at 16/10/2026 18:03 (to: FM)"
    assert n.step("reminder", {"fm"}, at, 3) == "Reminder sent 16/10/2026 18:03 (to: FM)"
    assert [_ordinal(k) for k in (1, 2, 3, 4, 11, 12, 13, 21, 22, 101)] == \
        ["1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "101st"]


def test_only_a_later_step_says_itself_on_the_bottom_line():
    from vesta_agent.notice import Notices
    n = Notices(None, lambda: None, "UTC")
    at = datetime(2026, 10, 16, 18, 20, tzinfo=timezone.utc)
    assert n.bottom("reminder", {"fm"}, "No answer after 15min", at) == \
        "Reminder sent 16/10/2026 18:20, No answer after 15min (to: FM)"
    assert n.bottom("escalated", {"owner"}, "", at) == "Escalation sent at 16/10/2026 18:20 (to: Owner)"
    for stage in ("new", "closed", "update", "pressed", None):
        assert n.bottom(stage, {"owner", "fm"}, "Cleared on 16/10/2026 18:20.", at) == "Cleared on 16/10/2026 18:20."


def test_every_step_is_one_line_of_the_step_table_and_said_the_same_everywhere():
    # architecture review, 2026-10-17: a step was named in five tables; a new one is ONE line of STEPS, and every reader
    # — the history, the title, the bottom line, the Kiosk's card, the stages a skill may set — follows it
    from vesta_agent.notice import Notices
    from vesta_shared.message_format import STEPS
    from vesta_shared.result import STAGES, message

    class Hist:
        def __init__(self):
            self.h = {}

        def incident_history(self, iid):
            return list(self.h.get(iid, []))

        def set_incident_history(self, iid, v):
            self.h[iid] = v

    at = datetime(2026, 10, 16, 18, 20, tzinfo=timezone.utc)
    for stage, step in STEPS.items():
        state = Hist()
        n = Notices(state, lambda: None, "UTC")
        assert stage in STAGES and message("fm", "x", incident=7, stage=stage)["stage"] == stage
        assert head_text(n.heading(-1, 7, to="fm", stage=stage)).split("\n")[0] == {"new": "#7, New", "existing": "#7, Existing", "closed": "#7, Closed"}[step.title]
        n.record(7, stage, [(-1, "fm")], at)
        line = step.line.format(sent=step.sent, at="16/10/2026 18:20", times="", who="FM")
        assert layout.status_story.texts(n.story_lines(7))[-1] == f"- {line}", stage
        said = n.bottom(stage, {"fm"}, "why", at)
        assert said == (f"{line.removesuffix(' (to: FM)')}, why (to: FM)" if step.timed else "why"), stage
        # the fault's line: the same words, its moment left to the Kiosk (status_story: one writer)
        from vesta_agent.status_story import SLOT, bare
        assert [s["note"] for s in n.story(7)] == [bare(step.line.format(sent=step.sent, at=SLOT, times="", who="FM"))], stage


def follows(v, blueprint: str, rule_id: str, mid: int):
    """A rule on "Follow Vesta Agent Setting": its own message in the group, then its event with no priority."""
    ctx = f"RUN-{rule_id}"
    run(v.on_ha_event("telegram_sent", {"chat_id": GROUP, "message_id": mid, "bot": BOT, CONTEXT_KEY: ctx}))
    run(v.on_ha_event("vesta_critical_event", {
        "blueprint": blueprint, "rule_id": rule_id, "incident_id": f"{rule_id}-1", "phase": "opened",
        "severity": "critical", "priority": "", "label": "Check", "entities": ["sensor.x"], "summary": "🔔 Check\nx",
        "timestamp": datetime.now(timezone.utc).isoformat(), CONTEXT_KEY: ctx}))


@pytest.mark.parametrize("blueprint, rule_id, prio, to", [
    ("critical_battery", "automation.critical_battery_low_battery", "P1", "Owner & FM"),
    ("audit_config_integrity", "automation.audit_config_integrity_critical_automation_off", "P2", "FM")])
def test_a_follow_rule_of_a_kind_with_no_route_is_retitled_by_its_names_priority(agent, blueprint, rule_id, prio, to):
    # owner, 2026-10-19: the villa's own message cannot know the priority of a rule on "Follow" (its "To:" is the
    # villa-wide setting); the agent's card replaces it in the group with the priority its name gives, and its "To:"
    follows(agent, blueprint, rule_id, 500)
    grp = card(agent, GROUP)
    assert title(grp) == f"#1-{prio}, New", grp
    # the villa's own message is taken over: rewritten in place (P2: no buttons for the owner), or replaced by the card
    # with the owner's buttons (P1) — never left with its villa-wide "To:"
    assert agent.thread.shown(1)[GROUP]["mid"] == 500 or (GROUP, 500) in agent.tg.deleted
    assert FM_CHAT in agent.thread.shown(1)                            # the FM is told either way


def test_a_new_number_within_the_week_counts_it_too():
    # architecture review, 2026-10-19: a return after reopen_hours is a NEW number (owner, 2026-10-18), and its card
    # and the digest said "(again: 3 times in 7 days)" while its Telegram message said New, as if the first
    from datetime import datetime
    from vesta_agent.notice import Notices
    at = datetime.fromisoformat("2026-10-16T18:03:00+00:00")
    n = Notices(None, lambda: None, "UTC")
    assert n.step("new", {"fm"}, at, 3) == "Alert sent 16/10/2026 18:03, 3rd time in 7 days (to: FM)"
    assert n.step("new", {"fm"}, at, 1) == "Alert sent 16/10/2026 18:03 (to: FM)"

    class Kept:                                                      # the state: an incident's history, kept
        def __init__(self):
            self.h = {}

        def incident_history(self, i):
            return list(self.h.get(i, []))

        def set_incident_history(self, i, h):
            self.h[i] = h
    kept = Kept()
    n = Notices(kept, lambda: None, "UTC", runs=lambda iid: {7: 3, 8: 1}[iid])
    n.record(7, "new", [(FM, "fm")], at)
    n.record(8, "new", [(FM, "fm")], at)
    n.record(7, "reminder", [(FM, "fm")], at)
    assert [h.get("run") for h in kept.incident_history(7)] == [3, None]      # ONE count: problems.incident_runs
    assert kept.incident_history(8)[0]["run"] == 1


def test_a_new_number_of_an_alert_seen_this_week_says_so_on_its_card(agent):
    # the same rule alerted yesterday under another number (closed hours ago: past reopen_hours): today's "New" card
    # counts the week on its first line, as the Cockpit's "(again: 2 times in 7 days)" and the digest do
    from vesta_shared.store import Store
    st = Store(agent.s.store_path)
    day_ago = datetime.now(timezone.utc) - timedelta(days=1)
    old = st.new_incident(f"{RULE}|sensor.phase_c", RULE, "sensor.phase_c", "P2", {"message": "Phase C high"}, day_ago.isoformat())
    st.update_incident(old, closed_at=(day_ago + timedelta(minutes=30)).isoformat(), state="resolved")
    rule(agent, "opened", 2, 500)
    hist = agent.notices.history_lines(old + 1)
    assert re.fullmatch(rf"- Alert sent {T}, 2nd time in 7 days \(to: FM\)", hist[0]), hist


def test_an_end_naming_every_sensor_goes_on_the_card_of_the_one_that_was_wet(agent):
    # owner, 2026-12-31, live #388: the kitchen sensor's leak, the villa's system restarted while it was wet (its run
    # has another id after it), then the rule's "2 of 2 back to normal" for both its sensors stayed a message of its
    # own, without the alert's number, never closed
    leak, both = ["binary_sensor.kitchen_leak"], ["binary_sensor.laundry_leak", "binary_sensor.kitchen_leak"]
    rule(agent, "opened", 1, 500, priority="P1", entities=leak, rule_uid="77")
    rule(agent, "resolved", 2, 501, priority="P1", entities=both, rule_uid="77")
    assert title(card(agent, GROUP)) == "#1-P1, Cleared"
    assert bottom(card(agent, GROUP)).startswith("✅ Cleared"), card(agent, GROUP)


def test_an_end_of_other_sensors_leaves_the_alert_open(agent):
    # the same rule's end that does not name the wet sensor, and another rule's end that does: neither ends it
    leak, other = ["binary_sensor.kitchen_leak"], ["binary_sensor.laundry_leak", "binary_sensor.garage_leak"]
    rule(agent, "opened", 1, 500, priority="P1", entities=leak, rule_uid="77")
    rule(agent, "resolved", 2, None, priority="P1", entities=other, rule_uid="77")
    rule(agent, "resolved", 3, None, priority="P1", entities=leak + other, rule_uid="78", rule_id="automation.other")
    assert title(card(agent, GROUP)) == "#1-P1, New"
