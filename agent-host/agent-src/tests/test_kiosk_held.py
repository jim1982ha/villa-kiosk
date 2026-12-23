"""The Facility record is sent again only when it changed: the agent says which one it holds (X-VK-Held), a Kiosk that
would give the same one answers "unchanged" (its _store_get_handler), and a Kiosk that knows no tag gives the record at
every read, as ever. Against a stand-in served over HTTP, answering as each of the two Kiosks does."""
from __future__ import annotations

import asyncio
import hashlib
import json

import pytest
from aiohttp import web

from vesta_agent.kiosk import Kiosk, KioskError, one_read

TOKEN = "kiosk-TEST-token"


def _fault(tid: str, title: str) -> dict:
    return {"id": tid, "title": title, "status": "open", "openedAt": "2026-12-01T00:00:00.000Z", "photoIds": [],
            "updates": [{"at": "2026-12-01T00:00:00.000Z", "status": "open", "photoIds": [], "by": "Owner"}]}


class KioskServer:
    """`knows_tag`: answers a reader that names the record it holds as the Kiosk since 2.496.1089 does; False: an older
    one, which gives the record whatever the reader says."""

    def __init__(self, knows_tag: bool):
        self.knows_tag = knows_tag
        self.doc = {"tickets": [_fault("person-1", "Raised by a person")], "schedules": [], "completions": [],
                    "costs": [], "savedDocuments": []}
        self.n = 1
        self.whole = 0              # how many reads were answered with the record
        self.unchanged = 0          # …and how many with "unchanged"
        self.wrongly_unchanged = 0  # the next reads it answers "unchanged" whatever the reader holds
        self.hold: asyncio.Event | None = None    # set: the next read's answer, made, waits for it before it leaves
        self.waiting = asyncio.Event()            # …and says here that it waits

    @property
    def rev(self) -> str:
        return f"r{self.n}"

    def person_saves(self, tid: str, title: str) -> None:
        self.doc = dict(self.doc, tickets=[*self.doc["tickets"], _fault(tid, title)])
        self.n += 1

    def app(self):
        async def get(req):
            answer = made(req)                           # the record as it is when the read arrives
            if self.hold is not None:
                hold, self.hold = self.hold, None
                self.waiting.set()
                await hold.wait()
            return answer

        def made(req):
            if self.wrongly_unchanged:
                self.wrongly_unchanged -= 1
                return web.json_response({"unchanged": True, "rev": self.rev, "tag": "0" * 32})
            held = req.headers.get("X-VK-Held") if self.knows_tag else None
            if held is None:
                self.whole += 1
                return web.json_response({"data": self.doc, "rev": self.rev})
            text = json.dumps({"data": self.doc, "rev": self.rev})
            tag = hashlib.sha256(text.encode("utf-8")).hexdigest()[:32]
            if held == tag:
                self.unchanged += 1
                return web.json_response({"unchanged": True, "rev": self.rev, "tag": tag})
            self.whole += 1
            return web.Response(text=f'{text[:-1]}, "tag": "{tag}"}}', content_type="application/json")

        async def put(req):
            body = await req.json()
            if body.get("rev") != self.rev:
                return web.json_response({"error": "stale", "data": self.doc, "rev": self.rev}, status=409)
            self.doc, self.n = body["data"], self.n + 1
            return web.json_response({"ok": True, "rev": self.rev})

        a = web.Application()
        a.router.add_get("/agent/v1/fm-data", get)
        a.router.add_put("/agent/v1/fm-data", put)
        return a


def _with(knows_tag: bool, play) -> None:
    async def go():
        server = KioskServer(knows_tag)
        runner = web.AppRunner(server.app())
        await runner.setup()
        site = web.TCPSite(runner, "127.0.0.1", 0)
        await site.start()
        k = Kiosk(f"http://127.0.0.1:{site._server.sockets[0].getsockname()[1]}", TOKEN)
        try:
            await play(server, k)
        finally:
            await k.close()
            await runner.cleanup()
    asyncio.run(go())


def test_a_record_nobody_changed_is_sent_once_and_every_reader_sees_the_same_faults():
    async def play(server, k):
        first = await k.held_tickets(fresh=True)
        second = await k.held_tickets(fresh=True)
        third = await k.held_tickets(fresh=True)
        assert (server.whole, server.unchanged) == (1, 2)
        assert first == second == third and first["person-1"]["title"] == "Raised by a person"
        # each reader's faults are its own: what one does to them, no other reader sees
        second["person-1"]["title"] = "changed by a reader"
        second.pop("person-1")
        assert (await k.held_tickets(fresh=True)) == first
    _with(True, play)


def test_a_record_a_person_changed_is_read_at_the_next_read():
    async def play(server, k):
        assert set(await k.held_tickets(fresh=True)) == {"person-1"}
        server.person_saves("person-2", "Saved meanwhile")
        held = await k.held_tickets(fresh=True)
        assert set(held) == {"person-1", "person-2"} and held["person-2"]["title"] == "Saved meanwhile"
        assert server.whole == 2
        await k.held_tickets(fresh=True)
        assert (server.whole, server.unchanged) == (2, 1)      # …and held from then on
    _with(True, play)


def test_the_agents_own_save_is_seen_at_once_and_lands_on_a_persons_save():
    async def play(server, k):
        await k.held_tickets(fresh=True)
        tid = await k.add_ticket("Pump runs short")
        held = await k.held_tickets(fresh=True)
        assert held[tid]["title"] == "Pump runs short" and "person-1" in held
        with one_read():                                        # inside one result too: its own write, at once
            await k.held_tickets()
            assert await k.resolve_ticket(tid, note="Done") is True
            assert (await k.held_tickets())[tid]["status"] == "resolved"
        assert (await k.held_tickets(fresh=True))[tid]["status"] == "resolved"
        # a person saved since the record held: the agent's save keeps theirs
        await k.held_tickets(fresh=True)
        server.person_saves("person-2", "Saved meanwhile")
        tid2 = await k.add_ticket("Battery low")
        assert {"person-1", "person-2", tid, tid2} <= {t["id"] for t in server.doc["tickets"]}
        assert {"person-1", "person-2", tid, tid2} <= set(await k.held_tickets(fresh=True))
    _with(True, play)


def test_a_save_that_changes_nothing_writes_nothing_and_one_that_does_is_written():
    async def play(server, k):
        await k.held_tickets(fresh=True)
        with one_read():
            assert await k.amend("person-1", lambda t: None) == 0
            assert await k.amend("person-1", lambda t: None) == 0
            assert server.n == 1                                 # no write: the revision is the one read
            assert await k.amend("person-1", lambda t: dict(t, note="Check the timer")) == 1
            assert server.n == 2 and server.doc["tickets"][0]["note"] == "Check the timer"
            assert await k.amend("person-1", lambda t: None) == 0
            assert await k.amend("person-1", lambda t: dict(t, note="Check the timer") if t.get("note") is None else None) == 0
            assert server.n == 2
        assert await k.amend("person-1", lambda t: None) == 0
        assert await k.amend("person-1", lambda t: dict(t, note="Timer checked")) == 1
        assert server.n == 3 and server.doc["tickets"][0]["note"] == "Timer checked"
    _with(True, play)


def test_a_kiosk_that_knows_no_tag_gives_the_record_at_every_read_and_all_still_works():
    async def play(server, k):
        first = await k.held_tickets(fresh=True)
        assert await k.held_tickets(fresh=True) == first
        assert (server.whole, server.unchanged) == (2, 0)
        server.person_saves("person-2", "Saved meanwhile")
        assert set(await k.held_tickets(fresh=True)) == {"person-1", "person-2"}
        tid = await k.add_ticket("Pump runs short")
        held = await k.held_tickets(fresh=True)
        assert held[tid]["title"] == "Pump runs short" and {"person-1", "person-2"} <= set(held)
        assert await k.amend(tid, lambda t: None) == 0
        assert server.unchanged == 0
    _with(False, play)


def test_unchanged_said_of_a_record_the_agent_does_not_hold_is_read_whole_once():
    async def play(server, k):
        server.wrongly_unchanged = 1                             # at the first read: the agent holds none
        held = await k.held_tickets(fresh=True)
        assert held["person-1"]["title"] == "Raised by a person" and server.whole == 1
        await k.held_tickets(fresh=True)
        server.person_saves("person-2", "Saved meanwhile")
        server.wrongly_unchanged = 1                             # …and of a record that changed since
        assert set(await k.held_tickets(fresh=True)) == {"person-1", "person-2"}
    _with(True, play)


def test_unchanged_said_twice_to_a_reader_holding_none_is_a_read_that_failed_and_the_next_one_works():
    async def play(server, k):
        server.wrongly_unchanged = 2
        with pytest.raises(KioskError):                          # as a read VESTA refused: nothing made up
            await k.held_tickets(fresh=True)
        with pytest.raises(KioskError):
            server.wrongly_unchanged = 2
            await k.add_ticket("Pump runs short")
        assert server.n == 1 and len(server.doc["tickets"]) == 1     # nothing written from a record not read
        assert set(await k.held_tickets(fresh=True)) == {"person-1"}
        tid = await k.add_ticket("Pump runs short")
        assert tid in await k.held_tickets(fresh=True)
    _with(True, play)


@pytest.mark.parametrize("held_before", [True, False])
def test_a_read_answered_before_the_agents_own_save_leaves_no_older_record_held(held_before):
    """A read whose answer was made before the agent's save and arrives after it: "unchanged" of the record held
    before the save (`held_before`), or that record whole (the agent held none)."""
    async def play(server, k):
        if held_before:
            await k.held_tickets(fresh=True)
        server.hold = asyncio.Event()
        hold = server.hold
        slow = asyncio.create_task(k.held_tickets(fresh=True))
        await server.waiting.wait()
        tid = await k.add_ticket("Pump runs short")              # read, written and answered meanwhile
        hold.set()
        late = await slow
        assert "person-1" in late
        if held_before:
            assert tid in late                                   # the record held was written over: read whole again
        for _ in range(2):
            now = await k.held_tickets(fresh=True)
            assert now[tid]["title"] == "Pump runs short" and "person-1" in now
        assert await k.resolve_ticket(tid, note="Done") is True  # …and the next save starts from the record as it is
        assert [t["status"] for t in server.doc["tickets"]] == ["open", "resolved"]
    _with(True, play)


def test_what_a_reader_does_to_its_copy_of_a_fault_no_other_reader_sees():
    async def play(server, k):
        steps = [{"at": "2026-12-02T08:00:00.000Z", "status": "open", "photoIds": [], "kind": "noted",
                  "note": "Telegram: sent", "by": "VESTA Agent"},
                 {"at": "2026-12-03T08:00:00.000Z", "status": "resolved", "photoIds": [], "by": "Facility manager",
                  "note": "Done"}]
        fault = dict(_fault("person-3", "Gate stays open"), status="resolved", resolvedAt="2026-12-03T08:00:00.000Z",
                     titlePattern={"words": ["open since"]}, expected=["the gardener"])
        fault["updates"] = fault["updates"] + steps
        server.doc = dict(server.doc, tickets=[*server.doc["tickets"], fault])
        first = await k.held_tickets(fresh=True)
        assert first["person-3"]["noted"] and first["person-3"]["gestures"]
        as_read = json.dumps(first, sort_keys=True, default=str)
        for inside_one_result in (False, True):
            mine = await k.held_tickets(fresh=True)
            f = mine["person-3"]
            f["title"] = "changed by a reader"
            f["noted"].append(("2026-12-04T00:00:00.000Z", "a reader's line"))
            f["gestures"][0]["kind"] = "changed by a reader"
            f["gestures"].clear()
            for v in f.values():                                 # whatever else it holds that can be changed
                if isinstance(v, dict):
                    v["a reader"] = "wrote here"
                elif isinstance(v, list):
                    v.append("a reader's")
            mine.pop("person-1")
            if inside_one_result:
                with one_read():
                    assert json.dumps(await k.held_tickets(), sort_keys=True, default=str) == as_read
                    assert json.dumps(await k.held_tickets(), sort_keys=True, default=str) == as_read
            assert json.dumps(await k.held_tickets(fresh=True), sort_keys=True, default=str) == as_read
        assert server.whole == 1                                 # all of them from the one record sent
        # …and a save made after them writes none of it
        assert await k.amend("person-1", lambda t: dict(t, note="Check the timer")) == 1
        kept = next(t for t in server.doc["tickets"] if t["id"] == "person-3")
        assert kept == fault
    _with(True, play)
