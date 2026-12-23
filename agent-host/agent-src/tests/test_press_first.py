"""A press is answered at once, whatever VESTA's saves of the steps before it (owner, 2026-12-18, #333: Not a
problem pressed at 00:33:18 on the tablet, carried out at 00:34:14 behind the alert's first steps, the card closed at
00:34:35), and one alert step reads the Facility record once ("Every time it saves, the Agent reads the whole Facility
record and writes it back ... one alert step does several reads"). Through the real path: Home Assistant's alert taken
over, the alert desk's desk.py as the engine runs it, a VESTA whose Facility record answers slowly. Synthetic villa;
ids invented."""
from __future__ import annotations

import asyncio
import contextvars
import copy
import logging
from datetime import datetime, timezone

import pytest

from helpers import make_agent
from ha_fake import FakeHA, tool
from kiosk_fake import FakeKiosk
from telegram_fake import BOT
from vesta_agent import background
from vesta_agent.ha_events import CONTEXT_KEY
from vesta_agent.roster import Roster
from vesta_shared.store import Store

OWNER, FM = 111, 222
GROUP, FM_CHAT = -100123, 222
SUMMARY = "🔓 Laundry door unlocked\nLaundry lock is unlocked\nHeld 1min"
FM_DATA = "/agent/v1/fm-data"


#: Set inside the earlier step's repair (`hang_repairs`): its requests to the Facility record hang
IN_REPAIR = contextvars.ContextVar("in_repair", default=False)


class SlowKiosk(FakeKiosk):
    """VESTA whose Facility record answers the requests of a repair only once `gate` opens (every request
    while `gate` is closed with `all_slow`), each request counted."""

    def __init__(self):
        super().__init__()
        self.gate: asyncio.Event | None = None
        self.all_slow = False
        self.waiting = 0
        self.requests: list[str] = []

    async def _req(self, method, path, body=None, content=None, **kw):
        if path == FM_DATA:
            self.requests.append(method)
            if self.gate is not None and not self.gate.is_set() and (self.all_slow or IN_REPAIR.get()):
                self.waiting += 1
                try:
                    await self.gate.wait()
                finally:
                    self.waiting -= 1
        return await super()._req(method, path, body, content=content, **kw)


def hang_repairs(v):
    """Every repair's requests to the Facility record hang while the stand-in's gate is closed."""
    repair = v.tickets.repair

    async def slow(*a, **k):
        IN_REPAIR.set(True)
        return await repair(*a, **k)
    v.tickets.repair = slow


@pytest.fixture
def kiosk():
    return SlowKiosk()


@pytest.fixture
def agent(tmp_path, kiosk):
    v = make_agent(tmp_path, {}, roster=Roster.of(owner=[(OWNER, "Owner"), (GROUP, "Owner chat")], fm=[(FM_CHAT, "Wayan")]),
                   skills=["alert-desk"], reader=FakeHA(tools=[tool("ha_get_state")]), kiosk=kiosk)
    v.bot_username = BOT["username"]
    return v


async def alert(v, context="RUN-1", mid=500):
    """Home Assistant's alert in the group, then its rule's event: VESTA takes the alert over (its opening step)."""
    await v.on_ha_event("telegram_sent", {"chat_id": GROUP, "message_id": mid, "bot": BOT, CONTEXT_KEY: context})
    await v.on_ha_event("vesta_critical_event", {
        "blueprint": "critical_condition", "rule_id": "automation.critical_condition_laundry",
        "incident_id": "automation.critical_condition_laundry-1", "phase": "opened", "severity": "critical",
        "label": "Laundry door unlocked", "entities": ["lock.laundry"], "summary": SUMMARY,
        "timestamp": datetime.now(timezone.utc).isoformat(), CONTEXT_KEY: context})


async def until(check, within=30.0):       # a busy machine is given time: only a wait that never ends fails
    for _ in range(int(within / 0.01)):
        if check():
            return True
        await asyncio.sleep(0.01)
    return False


def shown(v, kiosk) -> tuple:
    """What the facility manager's Telegram copy and the tablet's card show of alert #1 now."""
    rec = v.state.incident_message(1, FM_CHAT) or {}
    card = {k: x for k, x in (kiosk.messages.get("incident:1") or {}).items() if k != "at"}
    return rec.get("text"), rec.get("buttons"), card


def test_a_press_is_answered_at_once_while_the_steps_fault_save_hangs(agent, kiosk):
    """The opening step's repair hangs in VESTA; the facility manager presses Done meanwhile: well within the
    card's own limit (kiosk.message_timeout_s, untouched), the desk has carried the press out and its answer is in the
    Telegram copy and in the tablet's card, which keeps no button — while that save still hangs. The fault lands
    closed once VESTA answers: one alert, one fault."""
    hang_repairs(agent)

    async def go():
        kiosk.gate = asyncio.Event()
        step = asyncio.create_task(alert(agent))
        assert await until(lambda: kiosk.waiting), "the opening step reached its repair, which hangs"
        assert await until(lambda: agent.state.incident_message(1, FM_CHAT) is not None)
        kb = next(k for c, _t, k in reversed(agent.tg.sent) if c == FM_CHAT and k)
        done = next(b["callback_data"] for row in kb["inline_keyboard"] for b in row if b["callback_data"].endswith(":done"))
        mid = agent.state.incident_message(1, FM_CHAT)["mid"]
        pushed = len(kiosk.pushed)
        press = asyncio.create_task(agent.on_ha_event("telegram_callback", {
            "id": "cb", "data": done, "chat_id": FM_CHAT, "user_id": FM,
            "message": {"message_id": mid, "chat": {"id": FM_CHAT}}, "bot": BOT}))
        card_limit = agent.messages._timeout_s()
        start = asyncio.get_running_loop().time()
        # the desk carried the press out (its alert closed in its store), and both copies lost their buttons
        out = await until(lambda: Store(agent.s.store_path).incident(1).get("closed_at")
                          and shown(agent, kiosk)[1] is False and len(kiosk.pushed) > pushed
                          and "buttons" not in shown(agent, kiosk)[2], within=card_limit)
        await asyncio.sleep(0.3)                                     # what was on its way then has landed
        took = asyncio.get_running_loop().time() - start
        then, still = shown(agent, kiosk), kiosk.waiting
        kiosk.gate.set()
        await asyncio.wait_for(asyncio.gather(step, press), 30)
        await background.idle("kiosk push")
        assert still, "the opening step's save was still hanging when the press was answered"
        assert out and took < card_limit, (took, card_limit)
        assert then == shown(agent, kiosk), "both copies already said the press's answer, as they say it in the end"
    asyncio.run(go())
    assert len(Store(agent.s.store_path).incidents(open_only=False)) == 1, "one alert"
    # the fault the opening step owed is made all the same, closed as the press left it (Tickets.owe_unmade)
    (tid,) = kiosk._kept()
    assert kiosk.ticket(tid)["status"] == "resolved" and kiosk.numbers[tid] == 1, kiosk.doc


def test_an_opening_step_reads_the_facility_record_at_most_twice(agent, kiosk):
    async def go():
        await alert(agent)
        await background.idle("kiosk push")
    asyncio.run(go())
    assert kiosk.tickets, "the alert's fault was made"
    assert kiosk.requests.count("GET") <= 2, kiosk.requests


class _State:
    def log(self, *_a, **_k):
        pass


def _tickets(tmp_path, k):
    from vesta_agent.tickets import Tickets
    path = str(tmp_path / "agent.db")
    return Tickets(kiosk=k, state=_State(), store_path=path), Store(path)


def _task(st):
    from vesta_shared.problems import Problems
    iid = st.new_incident("k", "door_unlocked", "lock.example_door", "P2", {"message": "Door unlocked"})
    return Problems(st).open_task("incident", iid, "door_unlocked", "lock.example_door", "Door unlocked")[0]


def test_a_repair_in_a_run_never_makes_a_fault_another_repair_made_meanwhile(tmp_path):
    """Release review, 2026-12-18: a run's repair decided from the copy its card push read earlier, before another
    repair (the 5-minute one, another run's) made the task's fault — and made a second fault for one task."""
    from vesta_agent.kiosk import one_read
    k = FakeKiosk()
    t, st = _tickets(tmp_path, k)

    async def go():
        with one_read():                       # an alert step's run (run_code_job)
            await k.held_tickets()             # its card push read the record before its task existed
            _task(st)
            # meanwhile, a repair outside this run makes the task's fault
            await contextvars.Context().run(asyncio.ensure_future, t.repair())
            await asyncio.sleep(0.2)
            assert len(k._kept()) == 1
            await t.repair()                   # this run's own repair (Outcome.finish)
        return len(k._kept())
    assert asyncio.run(go()) == 1, "one fault for one task"


def test_a_task_closed_before_its_fault_was_made_gets_it_closed_after_a_restart(tmp_path):
    """A step owed its task a fault, a press closed the task, and the Agent restarted before the step's repair: the
    next repair, of a new Agent, makes the fault, closed."""
    k = FakeKiosk()
    t, st = _tickets(tmp_path, k)
    task = _task(st)
    assert t.owe_unmade() == [task]                     # the step's result, carried out (Outcome._owe_repair)
    st.close_task(task, "done", note="Done", who="Wayan")   # the press, before the step's repair ran
    again, _st = _tickets(tmp_path, k)                  # restarted: nothing of the run kept in memory
    asyncio.run(again.repair())
    (tid,) = k._kept()
    assert k.ticket(tid)["status"] == "resolved", k.doc
    asyncio.run(again.repair())
    assert len(k._kept()) == 1, "made once"


def test_a_persons_save_after_the_runs_read_still_lands(agent, kiosk):
    """Inside one run the record is read once; a person saves after that read: the agent's write is refused (409), it
    reads again and writes on top of the person's save, which stays."""
    from vesta_agent.kiosk import one_read

    async def go():
        await alert(agent)
        await background.idle("kiosk push")
        tid = kiosk._kept()[0]
        with one_read():
            await kiosk.held_tickets()                   # the run's one read
            kiosk.doc["data"].setdefault("costs", []).append({"id": "cost-1", "amount": 12})
            kiosk.doc["rev"] += 1                       # a person's save after it
            assert await kiosk.resolve_ticket(tid, note="Done", who="Wayan")
        return tid
    tid = asyncio.run(go())
    assert kiosk.doc["data"]["costs"] == [{"id": "cost-1", "amount": 12}], "the person's save stays"
    assert kiosk.ticket(tid)["status"] == "resolved", "the agent's close landed on top"


def _said(caplog, level) -> list:
    return [r for r in caplog.records if r.levelno == level and r.name.startswith("vesta")]


@pytest.mark.parametrize("answer_s,warned", [(0.05, 0), (0.5, 2)])
def test_a_request_is_said_once_only_over_the_limit(caplog, monkeypatch, answer_s, warned):
    """A real Kiosk door: two reads, each one warning when it took more than logs.slow_request_s, none just under;
    both through one connection pool."""
    from aiohttp import web
    from vesta_agent.kiosk import Kiosk
    from vesta_shared import ha_client
    monkeypatch.setattr(ha_client, "slow_request_s", lambda: 0.3)

    async def fm(_request):
        await asyncio.sleep(answer_s)
        return web.json_response({"data": {"tickets": []}, "rev": "1"})

    async def go():
        app = web.Application()
        app.router.add_get(FM_DATA, fm)
        runner = web.AppRunner(app)
        await runner.setup()
        site = web.TCPSite(runner, "127.0.0.1", 0)
        await site.start()
        port = site._server.sockets[0].getsockname()[1]
        k = Kiosk(f"http://127.0.0.1:{port}", "token")
        try:
            assert await k.held_tickets() == {}
            first = k._http
            assert await k.held_tickets() == {} and k._http is first, "one connection pool for every request"
        finally:
            await k.close()
            await runner.cleanup()
    with caplog.at_level(logging.INFO):
        asyncio.run(go())
    assert len(_said(caplog, logging.WARNING)) == warned, [r.getMessage() for r in caplog.records]


@pytest.mark.parametrize("lasting_s,lines", [(0.05, 0), (0.5, 1)])
def test_a_run_says_its_parts_once_only_over_the_limit(caplog, monkeypatch, lasting_s, lines):
    from vesta_agent import timings
    from vesta_shared import ha_client
    monkeypatch.setattr(ha_client, "slow_request_s", lambda: 0.3)

    async def go():
        with timings.tally("a run"):
            with timings.part(timings.DECISION):
                await asyncio.sleep(lasting_s)
    with caplog.at_level(logging.INFO):
        asyncio.run(go())
    assert len([r for r in _said(caplog, logging.INFO) if r.module == "timings"]) == lines


def test_a_copy_of_our_own_write_is_never_written_back_over_the_kiosks_stamps():
    """Inside one read, a save after a save reads the record first: what the Kiosk stamped on the first write is
    kept as it stamped it."""
    from vesta_agent.kiosk import noted, one_read, retitled
    k = FakeKiosk()

    async def go():
        tid = await k.add_ticket("Pump weak")
        with one_read():
            await k.amend(tid, retitled("Pump very weak"))
            k.ticket(tid)["updates"][-1]["by"] = "VESTA Agent"        # the proxy's stamp on the step it took in
            k.ticket(tid)["source"] = "vesta_agent"
            stamped = copy.deepcopy(k.ticket(tid))
            await k.amend(tid, noted([{"id": "l1", "at": "2026-12-18T00:33:00+00:00", "note": "Alert sent"}]))
        return tid, stamped
    tid, stamped = asyncio.run(go())
    now = k.ticket(tid)
    assert now["source"] == "vesta_agent" and now["updates"][:len(stamped["updates"])] == stamped["updates"], now
