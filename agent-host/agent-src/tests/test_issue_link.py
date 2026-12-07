"""An alert's "#288-P1" on Telegram is ONE link to its card in the VESTA UI (owner, 2026-12-07: Telegram made "#288"
alone a hashtag, which opened nothing): `<public address>/?issue=288`, the address the Kiosk says. Without one known, the
message goes as before; the Kiosk away, the last address known stays and nothing waits on it."""
from __future__ import annotations

import asyncio

from vesta_agent.kiosk import Kiosk, KioskError
from vesta_agent.telegram import Telegram
from vesta_shared.messaging import tg_len

ALERT = "#288-P1, Owner & FM (existing)\n🚨 House & Pool Relay unavailable\n⚙️ Reminder sent 22:38 (to: Owner & FM)"


def _telegram(origin=lambda: None):
    tg = Telegram("42:TEST")
    tg.origin = origin
    calls = []

    async def api(method, **data):
        calls.append((method, data))
        return {"message_id": 7}
    tg.api = api
    return tg, calls


def _links(data: dict) -> list[dict]:
    return [e for e in data.get("entities") or () if e["type"] == "text_link"]


def test_an_alerts_number_is_one_link_to_its_card_when_the_address_is_known():
    tg, calls = _telegram(lambda: "https://vesta.example.com/")
    asyncio.run(tg.send(-100, ALERT))
    asyncio.run(tg.edit(-100, 7, ALERT.replace("(existing)", "(closed)")))
    for _, data in calls:
        (link,) = _links(data)
        assert link["url"] == "https://vesta.example.com/?issue=288"
        assert (link["offset"], link["length"]) == (0, tg_len("#288-P1"))     # the whole "#288-P1", nothing more


def test_without_an_address_or_for_another_message_there_is_no_link():
    tg, calls = _telegram()
    asyncio.run(tg.send(-100, ALERT))
    with_address, more = _telegram(lambda: "https://vesta.example.com")
    asyncio.run(with_address.send(-100, "Approval request\nTo: Owner\nTurn on Siren?\nWaiting."))
    asyncio.run(with_address.send(-100, "#288 is the one you asked about."))
    assert not _links(calls[0][1])
    assert not any(_links(d) for _, d in more)
    # with no address the alert keeps its text and its styles
    assert calls[0][1]["text"] == ALERT and calls[0][1]["entities"]


def test_an_address_that_cannot_be_read_never_stops_a_send():
    def broken():
        raise RuntimeError("no Kiosk")
    tg, calls = _telegram(broken)
    asyncio.run(tg.send(-100, ALERT))
    assert calls and calls[0][1]["text"] == ALERT and not _links(calls[0][1])


def test_the_kiosk_away_keeps_the_last_address_and_its_null_clears_it():
    k = Kiosk("http://kiosk:8099", "token")
    answers = [(200, {"origin": "https://vesta.example.com/"}), KioskError("GET: ClientConnectorError"),
               (503, {}), (200, {"origin": None})]

    async def req(method, path, *a, **kw):
        assert (method, path) == ("GET", "/agent/public-origin")
        got = answers.pop(0)
        if isinstance(got, Exception):
            raise got
        return got
    k._req = req
    seen = [asyncio.run(k.public_origin()) for _ in range(4)]
    assert seen == ["https://vesta.example.com", "https://vesta.example.com", "https://vesta.example.com", None]
