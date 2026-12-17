"""A press is answered at once, whatever the VESTA UI's saves of the steps before it (owner, 2026-12-18, #333: Not a
problem pressed at 00:33:18 on the tablet, carried out at 00:34:14 behind the alert's first steps, the card closed at
00:34:35), and one alert step reads the Facility record once ("Every time it saves, the Agent reads the whole Facility
record and writes it back ... one alert step does several reads"). Through the real path: Home Assistant's alert taken
over, the alert desk's desk.py as the engine runs it, a VESTA UI whose Facility record answers slowly. Synthetic villa;
ids invented."""
from __future__ import annotations

import asyncio
import copy
import logging
import re
from datetime import datetime, timezone

import pytest

from helpers import make_agent, status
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


class SlowKiosk(FakeKiosk):
    """The VESTA UI whose Facility record answers only once `gate` opens (None: at once), each request counted; a
    person's save can be slipped in just before the agent's next write (`person_saves_before_write`)."""

    def __init__(self):
        super().__init__()
        self.gate: asyncio.Event | None = None
        self.waiting = 0
        self.requests: list[str] = []
        self.person_saves_before_write = None

    async def _req(self, method, path, body=None, content=None, **kw):
        if path == FM_DATA:
            self.requests.append(method)
            if method == "PUT" and self.person_saves_before_write:
                save, self.person_saves_before_write = self.person_saves_before_write, None
                save()
            if self.gate is not None and not self.gate.is_set():
                self.waiting += 1
                try:
                    await self.gate.wait()
                finally:
                    self.waiting -= 1
        return await super()._req(method, path, body, content=content, **kw)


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


async def until(check, within=5.0):
    for _ in range(int(within / 0.01)):
        if check():
            return True
        await asyncio.sleep(0.01)
    return False


def fm_copy(v) -> str:
    """The facility manager's copy of alert #1 as Telegram shows it now (its latest text, edits included)."""
    mid = v.state.incident_message(1, FM_CHAT)["mid"]
    edited = [t for c, m, t in v.tg.edits if c == FM_CHAT and m == mid]
    if edited:
        return edited[-1]
    n = 1000
    for chat, text, _kb in v.tg.sent:
        n += 1
        if chat == FM_CHAT and n == mid:
            return text
    return ""


def test_a_press_is_answered_while_the_steps_fault_save_is_still_slow(agent, kiosk):
    """The opening step's fault save hangs in the VESTA UI; the facility manager presses Done meanwhile: the desk
    carries the press out, its words reach the Telegram copy and the tablet's card, before that save ends — and the
    fault lands closed once the VESTA UI answers, still one alert."""
    async def go():
        agent.messages._timeout_s = lambda: 0.05     # the card's own limit on its fault's update (kiosk_messages)
        kiosk.gate = asyncio.Event()
        step = asyncio.create_task(alert(agent))
        assert await until(lambda: kiosk.waiting), "the opening step reached its fault save, which hangs"
        assert await until(lambda: agent.state.incident_message(1, FM_CHAT) is not None)
        kb = next(k for c, _t, k in reversed(agent.tg.sent) if c == FM_CHAT and k)
        done = next(b["callback_data"] for row in kb["inline_keyboard"] for b in row if b["callback_data"].endswith(":done"))
        mid = agent.state.incident_message(1, FM_CHAT)["mid"]
        press = asyncio.create_task(agent.on_ha_event("telegram_callback", {
            "id": "cb", "data": done, "chat_id": FM_CHAT, "user_id": FM,
            "message": {"message_id": mid, "chat": {"id": FM_CHAT}}, "bot": BOT}))
        # the desk's own answer, not the engine's receipt of the press: "Done at 00:33 (Wayan). Watch 4h."
        answered = await until(lambda: re.search(r"Done (?:on|at) .*\(Wayan\)\. Watch", status(fm_copy(agent)) or ""))
        card = kiosk.messages.get("incident:1") or {}
        still = kiosk.waiting
        kiosk.gate.set()
        await asyncio.wait_for(asyncio.gather(step, press), 30)
        await background.idle("kiosk push")
        assert still, "the opening step's fault save was still hanging when the press was answered"
        assert answered, f"the press was answered before the slow save ended: {status(fm_copy(agent))!r}"
        assert "buttons" not in card and any("Wayan" in ln for ln in card.get("status") or ()), card
    asyncio.run(go())
    assert len(Store(agent.s.store_path).incidents(open_only=False)) == 1, "one alert"
    # the fault the opening step owed is made all the same, closed as the press left it (Tickets.repair made_closed)
    (tid,) = kiosk._kept()
    assert kiosk.ticket(tid)["status"] == "resolved" and kiosk.numbers[tid] == 1, kiosk.doc


def test_an_opening_step_reads_the_facility_record_at_most_twice(agent, kiosk):
    async def go():
        await alert(agent)
        await background.idle("kiosk push")
    asyncio.run(go())
    assert kiosk.tickets, "the alert's fault was made"
    assert kiosk.requests.count("GET") <= 2, kiosk.requests


def test_a_persons_save_between_the_read_and_the_write_still_lands(agent, kiosk):
    """The agent's copy is older than the record when it writes (a person saved meanwhile): the VESTA UI refuses it
    (409), the agent reads again and writes on top of the person's save, which stays."""
    async def go():
        await alert(agent)
        await background.idle("kiosk push")
    asyncio.run(go())
    tid = kiosk._kept()[0]

    def person():
        kiosk.doc["data"].setdefault("costs", []).append({"id": "cost-1", "amount": 12})
        kiosk.doc["rev"] += 1
    kiosk.person_saves_before_write = person
    rev = kiosk.doc["rev"]

    async def press():
        sk = agent.skills.get("alert-desk")
        await agent.run_code_job(sk, "desk.py reply --incident 1 --option done --from fm --name Wayan --place telegram",
                                 60)
        await background.idle("kiosk push")
    asyncio.run(press())
    assert kiosk.person_saves_before_write is None, "a person saved just before the agent's write"
    assert kiosk.doc["data"]["costs"] == [{"id": "cost-1", "amount": 12}], "the person's save stays"
    assert kiosk.ticket(tid)["status"] == "resolved" and kiosk.doc["rev"] > rev + 1, "the agent's close landed on top"


def test_a_slow_run_says_where_its_time_went(agent, kiosk, caplog, monkeypatch):
    from vesta_agent import timings
    monkeypatch.setattr(timings, "slow_request_s", lambda: 0.05)

    async def go():
        kiosk.gate = asyncio.Event()
        asyncio.get_running_loop().call_later(0.2, kiosk.gate.set)
        await alert(agent)
        await background.idle("kiosk push")
    with caplog.at_level(logging.INFO):
        asyncio.run(go())
    lines = [r.getMessage() for r in caplog.records]
    run = [ln for ln in lines if ln.startswith("Skill alert-desk's run of desk.py took ")]
    assert run and "desk decision" in run[0] and "fault saves" in run[0], lines


def test_a_slow_answer_of_the_vesta_ui_is_said_with_its_time(caplog, monkeypatch):
    """A real Kiosk door that answers late: one warning naming the request and how long it took; the next request
    goes through the same connection pool."""
    from aiohttp import web
    from vesta_agent import timings
    from vesta_agent.kiosk import Kiosk
    monkeypatch.setattr(timings, "slow_request_s", lambda: 0.05)

    async def fm(_request):
        await asyncio.sleep(0.2)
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
    said = [r.getMessage() for r in caplog.records if r.levelno == logging.WARNING]
    assert len([s for s in said if re.fullmatch(r"The VESTA UI took 0\.\d s to answer GET /agent/v1/fm-data", s)]) == 2, said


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
