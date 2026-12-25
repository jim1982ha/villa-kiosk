"""How much of the AI one person, one chat and one day may use (security audit 2026-12-25, A1-6 and A2-5): the answers
and the approval requests of a person and of a chat within the window, and the AI's cost of the day. Each limit from
both sides, through the agent's real path: messages as Home Assistant fires them, the real runner on a stand-in for the
AI program, the alert desk's own script. Synthetic villa: every id invented."""
from __future__ import annotations

import asyncio
import itertools
from datetime import datetime, timedelta, timezone

from claude_agent_sdk import AssistantMessage, ResultMessage, TextBlock

from ai_fake import FakeAI
from helpers import body, make_agent, run_kit, run_terms, settings
from telegram_fake import BOT
from test_visit_story import PARKING, Visit, copy, play, send, villa
from test_visit_story import kiosk, media  # noqa: F401 — its fixtures
from vesta_agent import allowance, api_errors, runner, status
from vesta_agent.roster import Roster
from vesta_agent.state import State

OWNER, FM, STAFF, ANNA, BUDI = 111, 222, -100444, 601, 602
ROSTER = Roster.of(owner=[(OWNER, "Owner")], fm=[(FM, "Wayan"), (STAFF, "Staff")])
_IDS = itertools.count(1)


def limits(tmp_path, monkeypatch, **values):
    """The Limits tab's file with these values, as the agent reads it."""
    p = tmp_path / "limits.yaml"
    p.write_text("".join(f"{k.replace('__', '.')}: {v}\n" for k, v in values.items()))
    monkeypatch.setenv("VESTA_LIMITS", str(p))
    # the real runner clears the environment before it starts the AI program (runner.clean_environ); on a villa the
    # file is then found at its usual place, in a test only by this name
    monkeypatch.setattr(runner, "KEEP_ENV", runner.KEEP_ENV | {"VESTA_LIMITS"})


class Clock:
    """The seconds the counts read, moved by the test."""

    def __init__(self):
        self.t = 1000.0

    def __call__(self) -> float:
        return self.t


def agent(tmp_path, monkeypatch, policy=None):
    v = make_agent(tmp_path, policy or {}, roster=ROSTER)
    v.server_tools = [{"name": "ha_get_state", "annotations": {"readOnlyHint": True}}]
    v.bot_username = BOT["username"]
    clock = Clock()
    v.answers_pace = allowance.Pace(allowance.answers_per_person, allowance.answers_per_chat, now=clock)
    v.actions.requests_pace = allowance.Pace(allowance.requests_per_person, allowance.requests_per_chat, now=clock)
    return v, clock, FakeAI("All quiet.").install(monkeypatch)


def ask(v, chat, user, name="X"):
    words = "is the pool OK?" if chat > 0 else f"@{BOT['username']} is the pool OK?"
    asyncio.run(v.on_ha_event("telegram_text", {"id": next(_IDS), "chat_id": chat, "text": words, "user_id": user,
                                                "from_first": name, "bot": BOT}))


def to(v, chat):
    return [t for c, t, _k in v.tg.sent if c == chat]


def test_a_person_gets_the_answers_of_the_window_and_reads_once_when_to_ask_again(tmp_path, monkeypatch):
    limits(tmp_path, monkeypatch, chat__answers_per_person=3, people__count_window_minutes=10)
    v, clock, ai = agent(tmp_path, monkeypatch)
    for _ in range(3):
        ask(v, FM, FM)
        clock.t += 60
    assert len(ai.runs) == 3 and to(v, FM) == ["All quiet."] * 3, "the third, the last of the window, is answered"
    ask(v, FM, FM)                                                   # the fourth, 3min after the first of 10min
    assert len(ai.runs) == 3, "one more than the window's answers starts no AI run"
    said = allowance.answers_said(allowance.Over("person", 3, 600, 420))
    assert to(v, FM)[3:] == [said] and "3 " in said and "10min" in said and "7min" in said
    ask(v, FM, FM)
    assert len(ai.runs) == 3 and len(to(v, FM)) == 4, "asked again: still no run, and the sentence is not repeated"
    ask(v, OWNER, OWNER)
    assert len(ai.runs) == 4 and to(v, OWNER) == ["All quiet."], "another person is answered"
    clock.t += 7 * 60                                                # the first answer has left the window
    ask(v, FM, FM)
    assert len(ai.runs) == 5 and to(v, FM)[-1] == "All quiet."


def test_a_chat_gets_the_answers_of_the_window_whoever_asks_in_it(tmp_path, monkeypatch):
    limits(tmp_path, monkeypatch, chat__answers_per_person=2, chat__answers_per_chat=3)
    v, _clock, ai = agent(tmp_path, monkeypatch)
    ask(v, STAFF, ANNA, "Anna")
    ask(v, STAFF, ANNA, "Anna")
    ask(v, STAFF, BUDI, "Budi")
    assert len(ai.runs) == 3, "the chat's third answer, from a second member, goes"
    ask(v, STAFF, BUDI, "Budi")                                      # Budi's second, the chat's fourth
    assert len(ai.runs) == 3
    assert to(v, STAFF)[-1] == allowance.answers_said(allowance.Over("chat", 3, 3600, 3600))
    ask(v, FM, FM)
    assert len(ai.runs) == 4, "another chat is answered"


def test_an_alert_reaches_every_chat_while_the_answers_are_used_up(tmp_path, kiosk, media, monkeypatch):
    # agent-host/CLAUDE.md "Never in the critical path": the counts are the AI answers' alone
    limits(tmp_path, monkeypatch, chat__answers_per_person=1, chat__answers_per_chat=1, ai__daily_spend_usd=1)
    ai = FakeAI("All quiet.").install(monkeypatch)
    v = villa(tmp_path, kiosk)
    v.server_tools = [{"name": "ha_get_state", "annotations": {"readOnlyHint": True}}]
    v.state.log("run", {"who": "Owner@111", "cost_usd": 5.0})         # the day's spending is past its limit too
    for chat in (111, 222, 111, 222):
        ask(v, chat, chat)
    assert len(ai.runs) == 2
    vi = Visit(media=media)
    vi.add("motion", PARKING, "18:20:16", photo=True)
    play(v, send(vi.event("opened")))
    assert copy(v, 111) and copy(v, 222), "the alert is in the owner's and the facility manager's chat"


def test_a_person_sends_the_approval_requests_of_the_window_and_one_more_is_refused(tmp_path, monkeypatch):
    limits(tmp_path, monkeypatch, actions__requests_per_person=2, people__count_window_minutes=10)
    v, clock, _ai = agent(tmp_path, monkeypatch, {"act_enabled": True, "allowed_services": {"light.turn_on": "owner"}})
    wayan = v.policy().roster.person(FM)
    sent = [v.actions.request("light", "turn_on", "light.pool", {}, wayan, FM) for _ in range(2)]
    assert all(msg is not None for _answer, msg in sent), "the second, the last of the window, is sent"
    answer, msg = v.actions.request("light", "turn_on", "light.pool", {}, wayan, FM)
    assert msg is None and answer == allowance.requests_said(allowance.Over("person", 2, 600, 600), "Wayan")
    assert len(v.state.approvals_in("pending")) == 2, "no third request waits for the owner"
    # a request no person asked for (an alert's, the siren's question) is never counted, never refused
    assert v.actions.request("light", "turn_on", "light.pool", {}, None, None)[1] is not None
    assert v.actions.request("light", "turn_on", "light.pool", {}, v.policy().roster.person(OWNER), OWNER)[1] is not None
    clock.t += 10 * 60
    assert v.actions.request("light", "turn_on", "light.pool", {}, wayan, FM)[1] is not None, "the window has passed"


def test_a_chat_sends_the_approval_requests_of_the_window_whoever_asks_in_it(tmp_path, monkeypatch):
    limits(tmp_path, monkeypatch, actions__requests_per_person=2, actions__requests_per_chat=3)
    v, _clock, _ai = agent(tmp_path, monkeypatch, {"act_enabled": True, "allowed_services": {"light.turn_on": "owner"}})
    anna, budi = (v.policy().roster.member(who, STAFF, name) for who, name in ((ANNA, "Anna"), (BUDI, "Budi")))
    got = [v.actions.request("light", "turn_on", "light.pool", {}, p, STAFF)[1] for p in (anna, anna, budi)]
    assert all(got), "the chat's third request, from a second member, is sent"
    answer, msg = v.actions.request("light", "turn_on", "light.pool", {}, budi, STAFF)
    assert msg is None and answer == allowance.requests_said(allowance.Over("chat", 3, 3600, 3600), budi.name)


ANSWER = "All quiet."


def program(cost: list, started: list):
    """The AI program's stand-in: each start answers ANSWER and costs the next of `cost`."""
    class Program:
        def __init__(self, options):
            started.append(1)

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def query(self, prompt):
            pass

        async def receive_response(self):
            yield AssistantMessage(content=[TextBlock(text=ANSWER)], model="m")
            yield ResultMessage(subtype="success", duration_ms=10, duration_api_ms=5, is_error=False, num_turns=1,
                                session_id=f"s{len(started)}", total_cost_usd=cost.pop(0), result=ANSWER,
                                usage={"input_tokens": 10, "output_tokens": 5})
    return Program


def test_no_ai_run_starts_once_the_day_has_cost_its_limit(tmp_path, monkeypatch):
    limits(tmp_path, monkeypatch, ai__daily_spend_usd=1)
    started: list = []
    monkeypatch.setattr(runner, "ClaudeSDKClient", program([0.99, 0.01, 0.5], started))
    s = settings(str(tmp_path))
    st = State(s.state_path)

    def run(who="Owner@1"):
        return asyncio.run(runner.run(s, "sys", "prompt", run_kit(), run_terms(who=who), st, asked="all ok?"))

    assert run().text == ANSWER and allowance.spent_today(st, s.timezone) == 0.99
    assert run().text == ANSWER and started == [1, 1], "0.99 USD spent of 1: one more run starts"
    assert allowance.spent_today(st, s.timezone) == 1.0
    stopped = run("job:weekly")                                      # whoever asks: a chat, a report, a translation
    assert (stopped.problem, stopped.text, stopped.cost_usd) == (api_errors.DAILY, "", 0.0) and started == [1, 1]
    (row,) = [r for r in status.costs(st)["runs"] if r["error"]]
    assert row["cause"] == api_errors.cause(api_errors.DAILY) and row["cost"] == 0.0, "the Costs tab says why"
    # the next villa day starts from nothing
    tomorrow = datetime.now(timezone.utc) + timedelta(days=1)
    assert allowance.spent_today(st, s.timezone, tomorrow) == 0.0 and not allowance.day_spent(st, s.timezone, tomorrow)


def test_past_the_days_spending_a_person_reads_why_and_the_owner_is_told_once(tmp_path, monkeypatch):
    limits(tmp_path, monkeypatch, ai__daily_spend_usd=1)
    started: list = []
    monkeypatch.setattr(runner, "ClaudeSDKClient", program([1.0], started))
    v = make_agent(tmp_path, {}, roster=ROSTER)
    v.server_tools = [{"name": "ha_get_state", "annotations": {"readOnlyHint": True}}]
    ask(v, FM, FM)
    assert to(v, FM) == [ANSWER] and started == [1]
    for _ in range(2):
        ask(v, FM, FM)
    assert started == [1], "no AI program is started past the day's spending"
    assert to(v, FM)[1:] == [api_errors.FOR_PERSON[api_errors.DAILY]] * 2
    assert [body(t) for t in to(v, OWNER)] == [api_errors.NEEDS_THE_OWNER[api_errors.DAILY]]


def test_the_last_place_of_the_window_goes_once_however_many_ask_at_once():
    """Review of 2026-12-25: "is there room" then "take it" were two steps, and a request is made in a worker thread."""
    import threading
    import time

    def most() -> int:
        time.sleep(0.002)                                    # the settings file being read: others get in meanwhile
        return 1
    pace = allowance.Pace(most, lambda: 1000)
    got: list = []
    start = threading.Barrier(20)

    def one():
        start.wait(timeout=20)
        got.append(pace.take(FM, FM))
    threads = [threading.Thread(target=one) for _ in range(20)]
    for t in threads:
        t.start()
    for t in threads:
        t.join(timeout=20)
    assert len(got) == 20 and got.count(None) == 1 and all(isinstance(o, allowance.Over) for o in got if o is not None)


def test_a_continue_pressed_as_the_last_answer_goes_is_not_used_up_for_nothing(tmp_path, monkeypatch):
    """Review of 2026-12-25: room was looked at when Continue was pressed and taken later; a message answered in
    between used the Continue up, then refused it. Its answer is taken at the press."""
    from vesta_agent.press import Press
    limits(tmp_path, monkeypatch, chat__answers_per_person=1)
    v, _clock, ai = agent(tmp_path, monkeypatch)
    wayan = v.policy().roster.person(FM)
    cont = v.state.new_continuation(FM, "conversation-1", FM)
    toasts: list[str] = []

    async def toast(text: str):
        toasts.append(text)
        await v._may_answer(FM, wayan)                       # a message of theirs arrives while the press is handled

    asyncio.run(v._press_continue(Press(chat=FM, mid=1, presser=FM, person=wayan, parts=[cont], toast=toast)))
    assert [(r["resume"], r["asked"]) for r in ai.runs] == [("conversation-1", None)], "the Continue went on"
    # a Continue that cannot be used (pressed twice) takes nobody's answer
    limits(tmp_path, monkeypatch, chat__answers_per_person=2)
    v, _clock, ai = agent(tmp_path, monkeypatch)

    async def quiet(text: str):
        toasts.append(text)
    asyncio.run(v._press_continue(Press(chat=FM, mid=1, presser=FM, person=wayan, parts=["gone"], toast=quiet)))
    ask(v, FM, FM)
    ask(v, FM, FM)
    assert len(ai.runs) == 2
