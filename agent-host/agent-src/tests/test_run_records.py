"""Architecture review 6: what a run was is written, read and pruned in one module (vesta_shared.agent_records)."""
from __future__ import annotations

from helpers import run_kit, run_terms
import asyncio
from datetime import datetime, timedelta, timezone

from claude_agent_sdk import AssistantMessage, ResultMessage, TextBlock

from helpers import settings
from vesta_agent import runner, status
from vesta_agent.state import State
from vesta_shared import agent_records


def test_the_costs_tabs_rows_are_kept_and_pruned_together(tmp_path):
    # housekeeping kept a job "made without the AI" on the records' limit (90 days) while the AI runs beside it
    # went by the runs' limit: the Costs tab showed one without the other
    st = State(str(tmp_path / "s.db"))
    st.log(agent_records.RUN, {"who": "job:fm-weekly", "cost_usd": 0.3})
    st.log(agent_records.WITHOUT_AI, agent_records.without_ai("fm-weekly", "credit", 1, None))
    st.log("send_failed", {"chat": 1})
    future = (datetime.now(timezone.utc) + timedelta(days=1)).isoformat()
    past = (datetime.now(timezone.utc) - timedelta(days=1)).isoformat()
    gone = st.prune(runs_before=future, records_before=past)
    assert [c["kind"] for c in st.calls_since("2000-01-01")] == ["send_failed"]
    assert gone["runs"] == 2


def test_a_resume_that_failed_before_doing_anything_is_one_row_not_two(monkeypatch, tmp_path):
    # the retry in a new conversation recorded the failed resume as a run of its own: two rows for one question
    lost = [AssistantMessage(content=[TextBlock(text="No conversation found")], model="m", error="unknown"),
            ResultMessage(subtype="success", duration_ms=10, duration_api_ms=5, is_error=True, num_turns=1,
                          session_id="s0", total_cost_usd=0.0, result="", usage={"input_tokens": 0, "output_tokens": 0})]
    ok = [AssistantMessage(content=[TextBlock(text="All quiet.")], model="m"),
          ResultMessage(subtype="success", duration_ms=10, duration_api_ms=5, is_error=False, num_turns=1,
                        session_id="s1", total_cost_usd=0.01, result="All quiet.",
                        usage={"input_tokens": 900, "output_tokens": 20})]
    answers = iter([lost, ok])

    class Fake:
        def __init__(self, options):
            self.msgs = next(answers)

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def query(self, prompt):
            pass

        async def receive_response(self):
            for m in self.msgs:
                yield m
    monkeypatch.setattr(runner, "ClaudeSDKClient", Fake)
    s = settings(str(tmp_path))
    st = State(s.state_path)
    res = asyncio.run(runner.run(s, "sys", "p", run_kit(), run_terms(who="Owner@1"), st, resume="old", asked="all ok?"))
    assert res.text == "All quiet."
    rows = [r for r in status.costs(st)["runs"]]
    assert len(rows) == 1 and rows[0]["asked"] == "all ok?" and rows[0]["cost"] == 0.01


def test_a_run_cut_by_a_stop_is_on_the_costs_tab_with_its_tokens_so_far(monkeypatch, tmp_path):
    # owner, 2026-10-15: two /investigate cut by the agent's updates were missing from the Costs tab, though billed
    from claude_agent_sdk import ToolUseBlock
    first = AssistantMessage(content=[ToolUseBlock(id="t1", name="mcp__vesta__run_skill_script", input={"script": "investigate.py"})],
                             model="m", usage={"input_tokens": 1200, "output_tokens": 80, "cache_read_input_tokens": 30000},
                             message_id="m1")
    second = AssistantMessage(content=[ToolUseBlock(id="t2", name="mcp__vesta__ha_get_logs", input={"hours_back": 6})],
                              model="m", usage={"input_tokens": 900, "output_tokens": 50}, message_id="m2")

    class Fake:
        def __init__(self, options):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def query(self, prompt):
            pass

        async def receive_response(self):
            yield first
            yield second
            await asyncio.Event().wait()                  # still working when the agent stops
    monkeypatch.setattr(runner, "ClaudeSDKClient", Fake)
    s = settings(str(tmp_path))
    st = State(s.state_path)

    async def cut():
        task = asyncio.create_task(runner.run(s, "sys", "p", run_kit(), run_terms(who="Owner@1"), st, asked="/investigate x"))
        await asyncio.sleep(0.05)
        task.cancel()
        try:
            await task
        except asyncio.CancelledError:
            pass
    asyncio.run(cut())
    (row,) = status.costs(st)["runs"]
    assert row["interrupted"] and row["asked"] == "/investigate x" and row["cost"] == 0.0
    assert (row["tokens_in"], row["tokens_out"], row["cache_read"]) == (2100, 130, 30000)
    assert [x["tool"] for x in row["steps"]] == ["run_skill_script", "ha_get_logs"]
    from helpers import page_js
    assert 'r.interrupted ? alertButton("Stopped before its end"' in page_js()                    # the (!) a failed run has


def test_a_script_stopped_with_the_agent_is_not_a_failure_and_a_cut_run_is_no_reply(tmp_path):
    # owner, 2026-10-15: "2 failures" on the Overview were the two investigations' scripts ended by the agent's updates
    from types import SimpleNamespace
    from vesta_agent import script_run
    s = settings(str(tmp_path))
    st = State(s.state_path)
    sk = SimpleNamespace(name="investigate")
    script_run._answer(s, st, sk, "investigate.py", ["find"], script_run.STOPPED_BY_SIGTERM, "", "", 3.0, "ai")
    script_run._answer(s, st, sk, "investigate.py", ["find"], 1, "", "boom", 3.0, "ai")      # a real failure
    st.log(agent_records.RUN_CUT, {"who": "Owner@1", "cost_usd": None, "tokens": {"input_tokens": 10}})
    figures = dict(status.figures(st.calls_since("2000-01-01"), 0.0))
    assert figures["Failures"] == 1 and figures["Replies written"] == 0 and figures["Reports made"] == 0
    assert [r["interrupted"] for r in status.costs(st)["runs"]] == [True]


# ---------------------------------------------------------------- one run's cost, not the conversation's (0.6.260)
def _sdk(monkeypatch, rounds):
    """A fake SDK client answering each run with the next list of messages."""
    answers = iter(rounds)

    class Fake:
        def __init__(self, options):
            self.msgs = next(answers)

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def query(self, prompt):
            pass

        async def receive_response(self):
            for m in self.msgs:
                yield m
    monkeypatch.setattr(runner, "ClaudeSDKClient", Fake)


def _answer(session, total, blocks=None):
    """A run's messages as the SDK sends them: `total` is ResultMessage.total_cost_usd — on a resumed conversation the
    CLI's running total (it restores the conversation's "cost-state" from its transcript, restart or not)."""
    return [AssistantMessage(content=blocks or [TextBlock(text="Done.")], model="m"),
            ResultMessage(subtype="success", duration_ms=10, duration_api_ms=5, is_error=False, num_turns=1,
                          session_id=session, total_cost_usd=total, result="Done.",
                          usage={"input_tokens": 900, "output_tokens": 20, "cache_read_input_tokens": 40000})]


def test_each_turn_of_a_resumed_conversation_records_its_own_cost_even_across_a_restart(monkeypatch, tmp_path):
    # owner's screenshot, 2026-10-19: one chat's Haiku replies of ~48k tokens at 0.44, 0.50 … 0.56 USD — climbing,
    # because each was the conversation's running total; a 48k Haiku reply costs at most about 0.06 USD
    _sdk(monkeypatch, [_answer("s1", 0.30), _answer("s1", 0.34), _answer("s1", 0.37)])
    s = settings(str(tmp_path))
    st = State(s.state_path)
    asyncio.run(runner.run(s, "sys", "p", run_kit(), run_terms(who="Owner@1"), st, asked="one"))
    two = asyncio.run(runner.run(s, "sys", "p", run_kit(), run_terms(who="Owner@1"), st, resume="s1", asked="two"))
    assert two.cost_usd == 0.04
    st = State(s.state_path)                       # the agent restarted: the conversation goes on, its total too
    # … continued by someone else in the chat (a Continue another person pressed): the conversation is what counts
    asyncio.run(runner.run(s, "sys", "p", run_kit(), run_terms(who="Ann@1"), st, resume="s1", asked="three"))
    c = status.costs(st)
    assert [(r["asked"], r["cost"]) for r in c["runs"]] == [("three", 0.03), ("two", 0.04), ("one", 0.3)]
    assert c["period"] == 0.37                      # the Costs tab adds up the runs: the conversation's real total


def test_an_older_conversation_resumed_once_does_not_count_its_history_again(monkeypatch, tmp_path):
    # a run recorded before 0.6.260 kept the CLI's running total as its cost, and no session: it is the base
    s = settings(str(tmp_path))
    st = State(s.state_path)
    st.log(agent_records.RUN, {"who": "Owner@1", "cost_usd": 0.50, "tokens": {"input_tokens": 9, "output_tokens": 9}})
    st.log(agent_records.RUN, {"who": "Other@2", "cost_usd": 0.90, "tokens": {"input_tokens": 9, "output_tokens": 9}})
    _sdk(monkeypatch, [_answer("old", 0.56), _answer("fresh", 0.20)])
    asyncio.run(runner.run(s, "sys", "p", run_kit(), run_terms(who="Owner@1"), st, resume="old", asked="again"))
    # the CLI found no cost to restore: its total is below what the conversation had cost — all of it is this run's
    asyncio.run(runner.run(s, "sys", "p", run_kit(), run_terms(who="Owner@1"), st, resume="old", asked="anew"))
    got = {r["asked"]: r["cost"] for r in status.costs(st)["runs"] if r["asked"]}
    assert got == {"again": 0.06, "anew": 0.2}


def test_a_run_records_the_skills_it_used_in_order_once_each(monkeypatch, tmp_path):
    from claude_agent_sdk import ToolUseBlock
    blocks = [ToolUseBlock(id="1", name="mcp__vesta__read_skill", input={"skill": "reports"}),
              ToolUseBlock(id="2", name="mcp__vesta__run_skill_script", input={"skill": "investigate", "script": "investigate.py"}),
              ToolUseBlock(id="3", name="mcp__vesta__read_skill", input={"skill": "reports"}),
              ToolUseBlock(id="4", name="mcp__vesta__ha_get_state", input={"entity_id": "x"})]
    _sdk(monkeypatch, [_answer("s1", 0.1, blocks), _answer("s2", 0.1, blocks)])
    s = settings(str(tmp_path))
    st = State(s.state_path)
    asyncio.run(runner.run(s, "sys", "p", run_kit(), run_terms(who="Owner@1"), st, asked="chat"))
    from vesta_agent.turn import Terms
    job = Terms(frozenset(), "auto", 1.0, agent_records.for_job("fm-weekly"), "maintenance")   # the job's own skill first
    asyncio.run(runner.run(s, "sys", "p", run_kit(), job, st))
    got = {r["job"]: r["skills"] for r in status.costs(st)["runs"]}
    assert got == {"Chat replies": ["reports", "investigate"], "fm-weekly": ["maintenance", "reports", "investigate"]}


def test_each_way_a_run_ends_leaves_its_whole_record(monkeypatch, tmp_path):
    # the four endings of a run (answered, cut by a stop, a key Anthropic refuses, the day's spending reached) each
    # keep the same record, key for key: the Costs tab, the day's spending and a conversation's cost all read it
    import json
    from claude_agent_sdk import ToolUseBlock
    from vesta_agent import api_errors
    from vesta_agent.ai_link import AiLink
    from vesta_agent.turn import Terms
    usage = {"input_tokens": 900, "output_tokens": 20, "cache_read_input_tokens": 300, "cache_creation_input_tokens": 7}
    step = AssistantMessage(content=[ToolUseBlock(id="t1", name="mcp__vesta__read_skill", input={"skill": "pool"})],
                            model="m", usage={"input_tokens": 1200, "output_tokens": 80}, message_id="m1")
    end = ResultMessage(subtype="success", duration_ms=10, duration_api_ms=5, is_error=False, num_turns=2,
                        session_id="s1", total_cost_usd=1.5, result="All quiet.", usage=usage)
    hang = [False]

    class Fake:
        def __init__(self, options):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def query(self, prompt):
            pass

        async def receive_response(self):
            yield step
            if hang[0]:
                await asyncio.Event().wait()              # still working when the agent stops
            yield AssistantMessage(content=[TextBlock(text="All quiet.")], model="m")
            yield end
    monkeypatch.setattr(runner, "ClaudeSDKClient", Fake)
    limits = tmp_path / "limits.yaml"
    limits.write_text("ai.daily_spend_usd: 1\n")
    monkeypatch.setenv("VESTA_LIMITS", str(limits))
    monkeypatch.setattr(runner, "KEEP_ENV", runner.KEEP_ENV | {"VESTA_LIMITS"})
    terms = Terms(frozenset(), "auto", 1.0, "Owner@1", "maintenance")
    s = settings(str(tmp_path))

    def records(name, runs=1, cut=False, resume=None):
        st = State(str(tmp_path / name))

        async def go():
            for _ in range(runs):
                task = asyncio.create_task(runner.run(s, "sys", "p", run_kit(), terms, st, resume=resume, asked="all ok?"))
                if cut:
                    await asyncio.sleep(0.05)
                    task.cancel()
                try:
                    await task
                except asyncio.CancelledError:
                    pass
        asyncio.run(go())
        return [(r["kind"], json.loads(r["detail"])) for r in st.calls_since("2000-01-01")
                if r["kind"] in (agent_records.RUN, agent_records.RUN_CUT)]

    ((_, first),) = records("a.db")
    assert [x["tool"] for x in first["steps"]] == ["read_skill"]
    answered = {"who": "Owner@1", "cost_usd": 1.5, "stopped_at_limit": False, "denied": [], "error": None,
                "profile": "auto", "model": terms.model, "tokens": usage, "turns": 2, "ms": 10, "asked": "all ok?",
                "problem": None, "steps": first["steps"], "skills": ["maintenance", "pool"], "session": "s1",
                "session_total_usd": 1.5}
    assert first == answered and list(first) == list(answered)
    none = {k: 0 for k in usage}
    # answered, then the next run of the day: the 1.5 USD already spent is over the day's 1
    assert records("d.db", runs=2) == [
        (agent_records.RUN, answered),
        (agent_records.RUN, {**answered, "cost_usd": 0.0, "error": "the day's spending reached", "tokens": none,
                             "turns": 0, "ms": 0, "problem": api_errors.DAILY, "steps": [], "skills": ["maintenance"],
                             "session": None, "session_total_usd": None})]
    hang[0] = True
    unended = {k: v for k, v in answered.items() if k not in ("session", "session_total_usd")}
    assert records("c.db", cut=True) == [
        (agent_records.RUN_CUT, {**unended, "cost_usd": None, "tokens": {**none, "input_tokens": 1200, "output_tokens": 80},
                                 "turns": None, "ms": None})]
    hang[0] = False
    link = AiLink("sk-ant-TEST-000000000000", probe_ai=lambda key: "key")
    link.look()
    monkeypatch.setattr(runner, "LINK", link)
    ((kind, refused),) = records("k.db", resume="old")
    assert isinstance(refused.pop("ms"), int)                 # how long Anthropic took to refuse it again
    assert (kind, refused) == (agent_records.RUN, {
        **{k: v for k, v in answered.items() if k != "ms"}, "cost_usd": 0.0, "error": "api error", "tokens": none,
        "turns": 1, "problem": "key", "steps": [], "skills": ["maintenance"], "session": "old",
        "session_total_usd": None})


