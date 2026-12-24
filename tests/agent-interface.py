#!/usr/bin/env python3
"""The VESTA Agent interface v1, driven over real HTTP (PLAN workstream A).

⚠️ THE SHIPPED PROXY, NOT A COPY, AND ITS OWN ROUTE TABLE. The module is loaded
from rootfs/ unchanged and served by `build_app(data_dir=<a temp dir>)`, the
function main() serves. A handler that is not routed, or is routed to the wrong
path, fails here; a test of the handler alone would stay green through it.

⚠️ A FAKE SUPERVISOR, so the villa model's rooms and /agent/v1/info's version
are checked against answers the test controls, never against a guess.

Run: python3 tests/agent-interface.py   (also part of `npm run test:proxy`)
"""
from __future__ import annotations

import asyncio
import hashlib
import importlib.util
import json
import os
import shutil
import struct
import sys
import tempfile
import time
from pathlib import Path

try:
    from aiohttp import web
    from aiohttp.test_utils import TestClient, TestServer
except ModuleNotFoundError:
    print("  FAIL  aiohttp is not installed — `python3 -m pip install -r proxy-requirements.txt`")
    sys.exit(1)

ROOT = Path(__file__).resolve().parent.parent
PROXY = ROOT / "rootfs" / "usr" / "bin" / "supervisor-proxy.py"
TMP = Path(tempfile.mkdtemp(prefix="vk-agent-"))
(TMP / "data" / "www").mkdir(parents=True)

_spec = importlib.util.spec_from_file_location("vk_agent_proxy", PROXY)
proxy = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(proxy)

FAIL = 0
TOKEN = "agent-token-for-tests-0123456789"
INGRESS = {"X-VK-Ingress": "1"}                     # nginx's mark: HA-authenticated owner


def ck(name: str, ok: bool, detail: object = "") -> None:
    global FAIL
    print(f"    {'PASS' if ok else 'FAIL'}  {name}")
    if not ok:
        FAIL += 1
        if detail != "":
            print(f"          got: {detail}")


def options(**opts) -> None:
    (TMP / "data" / "options.json").write_text(json.dumps(opts))


def agent(enabled=None, **fields) -> None:
    """options.json as the Configuration page writes it: the top-level switch
    `agent_enabled` and the `vesta_agent` settings group."""
    opts = {"vesta_agent": fields}
    if enabled is not None:
        opts["agent_enabled"] = enabled
    options(**opts)


def bearer(tok: str = TOKEN, peer: str = "10.0.0.5") -> dict:
    return {"Authorization": f"Bearer {tok}", "X-VK-Peer": peer}


def cookie(role: str) -> dict:
    return {"Cookie": f"{proxy.SESSION_COOKIE}={proxy._make_session_token(role)}"}


def reset_lockout() -> None:
    proxy._auth_failures.clear()
    for hits in proxy._auth_failures_global.values():
        hits[:] = []
    proxy._auth_locks.clear()


async def fake_supervisor() -> TestServer:
    """/addons/self/info and /core/api/template, as the Supervisor answers."""
    async def info(_):
        return web.json_response({"result": "ok", "data": {"version": "9.9.9", "options": {}}})

    async def template(request):
        tpl = (await request.json())["template"]
        if tpl == proxy.LIGHT_SCENES_TEMPLATE:            # the scene-choice ask at start (2.496.440): none here
            return web.Response(text="[]")
        if tpl == proxy.SENSOR_CLASSES_TEMPLATE:          # the sensors' classes, asked at start: none here
            return web.Response(text="[]")
        start = tpl.index("for e in ") + len("for e in ")
        ids = json.loads(tpl[start:tpl.index(" %}", start)])
        areas = {"light.living_ceiling": ["Living", "Ground", "Ceiling"],
                 "switch.pool_pump": ["Garden", None, "Pool pump"]}
        return web.Response(text=json.dumps({e: areas.get(e, [None, None, None]) for e in ids}))

    app = web.Application()
    app.router.add_get("/addons/self/info", info)
    app.router.add_post("/core/api/template", template)
    server = TestServer(app)
    await server.start_server()
    return server


async def main() -> None:
    print(f"  loaded {PROXY.relative_to(ROOT)}, data in a temp dir\n")
    sup = await fake_supervisor()
    proxy.SUPERVISOR = f"127.0.0.1:{sup.port}"
    client = TestClient(TestServer(proxy.build_app(data_dir=str(TMP / "data"))))
    stores = {n: v.path for n, v in vars(proxy).items() if isinstance(v, proxy.JsonStore)}
    ck(f"build_app(data_dir) moves every store ({len(stores)}) and the options",
       len(stores) >= 5 and all(p.startswith(str(TMP / "data") + "/") for p in stores.values())
       and proxy._data("options.json") == str(TMP / "data" / "options.json"), stores)
    # an older version's message stores, left on the install: the start must remove them (2.496.445)
    (TMP / "data").mkdir(parents=True, exist_ok=True)
    (TMP / "data" / "agent-messages.json").write_text('{"messages": []}')
    (TMP / "data" / "agent-choices.json").write_text('{"choices": [], "next_seq": 1}')
    await client.start_server()
    get, put, post = client.get, client.put, client.post

    async def jget(path, headers):
        r = await get(path, headers=headers)
        return r.status, (await r.json() if r.content_type == "application/json" else None)

    # ── off by default (PLAN A2) ─────────────────────────────────────────
    print("  switched off (the default):")
    options()
    status, _ = await jget("/agent/v1/info", bearer())
    ck("every /agent/v1 route answers 404", status == 404, status)
    status, body = await jget("/agent-status", INGRESS)
    ck("the Kiosk sees the agent as not configured", body == {"state": "not_configured"}, body)
    # ⚠️ THE SWITCH, NOT THE TOKEN (owner, 2026-09-29): a valid token left in
    # the field while "Connect the VESTA Agent" is off opens nothing.
    agent(token=TOKEN)
    status, _ = await jget("/agent/v1/info", bearer())
    ck("a valid token with the switch OFF: still 404 — the switch decides", status == 404, status)
    status, body = await jget("/agent-status", INGRESS)
    ck("  ...and the Kiosk still sees no agent (no robot, no menu entry)", body == {"state": "not_configured"}, body)
    agent(enabled="true", token=TOKEN)
    status, _ = await jget("/agent/v1/info", bearer())
    ck("  ...only a real `true` switches it on (a hand-edited string does not)", status == 404, status)
    print("\n  switched on without a usable token:")
    agent(enabled=True)
    status, _ = await jget("/agent/v1/info", bearer())
    ck("no token: 404, the agent stays off", status == 404, status)
    ck("  ...and the start-up log says why", "switched on but its token is empty" in (proxy._agent_config_warning() or ""))
    agent(enabled=True, token="short")
    status, _ = await jget("/agent/v1/info", bearer("short"))
    ck("a token shorter than 16 characters counts as not configured", status == 404, status)
    options()
    ck("switched off: no warning at all (an empty token is then correct)", proxy._agent_config_warning() is None)

    # ── the switch above the group, and the updates that move an install ──
    print("\n  the switch, the settings group, and the updates into them:")
    options(agent_enabled=True, agent_token=TOKEN, vesta_agent={"token": ""})
    status, _ = await jget("/agent/v1/info", bearer())
    ck("before 2.496.218's move, the OLD flat token is read (an update must not drop it)", status == 200, status)
    options(agent_enabled=False, vesta_agent={"enabled": True, "token": TOKEN})
    status, _ = await jget("/agent/v1/info", bearer())
    ck("2.496.218's in-group switch wins over the top-level default beside it, until moved", status == 200, status)
    # the message retention left with the messages (2.496.445): dropped in both places it was ever stored
    pre218 = {"owner_pin": "1234", "sh3d_path": "x", "agent_enabled": True, "agent_token": TOKEN,
              "agent_offline_after_minutes": 7, "agent_message_retention_days": 30,
              "vesta_agent": {"token": "", "offline_after_minutes": 5, "message_retention_days": 90}}
    moved = proxy.migrate_options(pre218)
    ck("from before 2.496.218: the settings move into the group, the switch stays on top, the retention goes",
       moved == {"owner_pin": "1234", "agent_enabled": True, "vesta_agent": {"token": TOKEN,
                 "offline_after_minutes": 7}}, moved)
    from218 = {"owner_pin": "1234", "agent_enabled": False,
               "vesta_agent": {"enabled": True, "token": TOKEN, "offline_after_minutes": 7, "message_retention_days": 90}}
    moved218 = proxy.migrate_options(from218)
    ck("from 2.496.218: the switch moves OUT of the group, on as it was; the retention goes",
       moved218 == {"owner_pin": "1234", "agent_enabled": True, "vesta_agent": {"token": TOKEN,
                    "offline_after_minutes": 7}}, moved218)
    ck("  ...from 2.496.444 (the retention alone left): dropped",
       proxy.migrate_options({"vesta_agent": {"token": TOKEN, "message_retention_days": 90}}) == {"vesta_agent": {"token": TOKEN}})
    ck("  ...and there is nothing to do on an install already moved",
       proxy.migrate_options(moved218) is None)
    options(**moved218)
    status, _ = await jget("/agent/v1/info", bearer())
    ck("after the move the top-level switch and the group open the door", status == 200 and proxy._agent_offline_minutes() == 7, status)
    reset_lockout()

    # ── the token, and only the token (PLAN A3) ──────────────────────────
    print("\n  the bearer gate:")
    agent(enabled=True, token=TOKEN, offline_after_minutes=5)
    reset_lockout()
    status, body = await jget("/agent/v1/info", bearer())
    ck("the right token reads /agent/v1/info", status == 200, status)
    ck("  ...contract 1, the Kiosk's own version, the agent's capabilities",
       body and body["contract"] == 1 and body["version"] == "9.9.9"
       and body["capabilities"] == ["agentPresence", "agentRead", "agentWrite"]
       and "message_retention_days" not in body, body)
    status, _ = await jget("/agent/v1/info", {"X-VK-Peer": "10.0.0.5"})
    ck("no token: 401", status == 401, status)
    status, _ = await jget("/agent/v1/info", {**INGRESS, **cookie("owner")})
    ck("an owner session or Home Assistant Ingress is not the agent: 401", status == 401, status)
    status, _ = await jget("/core/api/states", bearer())
    ck("the token opens nothing of the Home Assistant relay: 401", status == 401, status)
    status, _ = await jget("/fm-data", bearer())
    ck("  ...nor the app's own Facility door", status == 401, status)
    reset_lockout()
    for _ in range(proxy.AUTH_MAX_FAILURES):
        await get("/agent/v1/info", headers=bearer("wrong-token-0123456789", peer="10.9.9.9"))
    status, body = await jget("/agent/v1/info", bearer("wrong-token-0123456789", peer="10.9.9.9"))
    ck("five wrong tokens lock that address's wrong tokens out: 429",
       status == 429 and body.get("retryAfter", 0) > 0, (status, body))
    status, _ = await jget("/agent/v1/info", bearer(peer="10.9.9.9"))
    ck("  ...never the right token, from that very address", status == 200, status)
    status, _ = await jget("/agent/v1/info", bearer("wrong-token-0123456789", peer="10.0.0.5"))
    ck("  ...and another address's wrong token is still plainly refused (401)", status == 401, status)
    reset_lockout()
    for n in range(proxy.AUTH_GLOBAL_MAX_FAILURES):
        await get("/agent/v1/info", headers=bearer("wrong-token-0123456789", peer=f"10.8.{n // 200}.{n % 200 + 1}"))
    status, body = await jget("/agent/v1/info", bearer("wrong-token-0123456789", peer="10.7.7.7"))
    status_right, _ = await jget("/agent/v1/info", bearer())
    ck(f"{proxy.AUTH_GLOBAL_MAX_FAILURES} wrong tokens from strangers lock every wrong token out (429), and the Agent "
       "with the right token still gets in", (status, status_right) == (429, 200), (status, status_right))
    ck("  ...in the agent's own bucket: no profile's lockout moved",
       all(not proxy._auth_failures_global[r] for r in proxy.AUTH_ROLES), proxy._auth_failures_global)
    reset_lockout()

    # ── Facility records (PLAN A4, A5) ───────────────────────────────────
    print("\n  Facility records:")
    base = {"schedules": [], "tickets": [
        {"id": "t1", "title": "Leak", "status": "open", "openedAt": "2026-09-01T00:00:00Z",
         "photoIds": ["ph_one"]}], "completions": [], "costs": [], "savedDocuments": []}
    (TMP / "data" / "fm-data.json").write_text(json.dumps(base))
    status, body = await jget("/agent/v1/fm-data", bearer())
    ck("the agent reads the whole record with its revision",
       status == 200 and body["data"]["tickets"][0]["id"] == "t1" and body["rev"], body)
    rev = body["rev"]

    async def agent_put(doc, rev_):
        r = await put("/agent/v1/fm-data", headers=bearer(),
                      json={"data": doc, **({"rev": rev_} if rev_ else {})})
        return r.status, await r.json()

    status, _ = await agent_put(base, None)
    ck("a write without rev is refused: 428", status == 428, status)
    status, _ = await agent_put(base, "stale")
    ck("a stale rev: 409", status == 409, status)
    new_doc = json.loads(json.dumps(base))
    new_doc["tickets"].append({"id": "t2", "title": "Pump noise", "status": "open",
                               "openedAt": "2026-09-28T00:00:00Z", "photoIds": []})
    new_doc["completions"].append({"id": "c1", "scheduleId": "", "ticketId": "t2", "at": "2026-09-28T01:00:00Z",
                                   "by": "someone", "photoIds": []})
    status, body = await agent_put(new_doc, rev)
    ck("creating records: 200", status == 200, (status, body))
    stored = json.loads((TMP / "data" / "fm-data.json").read_text())
    t2 = next(t for t in stored["tickets"] if t["id"] == "t2")
    t1 = next(t for t in stored["tickets"] if t["id"] == "t1")
    c1 = stored["completions"][0]
    ck("  ...each new record carries source vesta_agent and updatedAt (stamped by the Kiosk)",
       t2.get("source") == "vesta_agent" and t2.get("updatedAt"), t2)
    ck("  ...a completion is signed by the VESTA Agent, whatever it sent", c1.get("by") == "VESTA Agent", c1)
    ck("  ...a record sent back unchanged is not claimed", "source" not in t1, t1)
    rev = body["rev"]
    edited = json.loads(json.dumps(stored))
    edited["tickets"][0]["status"] = "in_progress"
    status, body = await agent_put(edited, rev)
    stored = json.loads((TMP / "data" / "fm-data.json").read_text())
    ck("updating a person's record marks it as changed by the agent",
       status == 200 and stored["tickets"][0].get("source") == "vesta_agent", (status, stored["tickets"][0]))
    rev = body["rev"]
    # ⚠️ t2 HAS NO PHOTO. Removing t1 would be refused by the photo rule
    # below whatever the delete rule said — mutation-testing this file found
    # the delete rule could be switched off with this check still green.
    gone = json.loads(json.dumps(stored))
    gone["tickets"] = [t for t in gone["tickets"] if t["id"] != "t2"]
    status, body = await agent_put(gone, rev)
    ck("removing a record: 403 'may not delete', and nothing is written",
       status == 403 and "may not delete" in body.get("error", "")
       and len(json.loads((TMP / "data" / "fm-data.json").read_text())["tickets"]) == 2,
       (status, body))
    no_photo = json.loads(json.dumps(stored))
    no_photo["tickets"][0]["photoIds"] = []
    status, body = await agent_put(no_photo, rev)
    ck("removing a photo from a record: 403 (it would delete the evidence file)",
       status == 403 and "photo" in body.get("error", ""), (status, body))
    extra = json.loads(json.dumps(stored))
    extra["somethingElse"] = 1
    status, _ = await agent_put(extra, rev)
    ck("changing a key the Kiosk does not know: 403", status == 403, status)
    no_id = json.loads(json.dumps(stored))
    no_id["costs"].append({"label": "x"})
    status, _ = await agent_put(no_id, rev)
    ck("a record without an id: 400", status == 400, status)
    # A record the agent writes is held to what a valid record is — the
    # same rules the Kiosk's own code meets (_fm_record_errors, 2.496.223).
    def with_record(name, record):
        d = json.loads(json.dumps(stored))
        d[name].append(record)
        return d
    before_disk = (TMP / "data" / "fm-data.json").read_text()
    for what, name, record in (
        ("a fault marked resolved with no resolution date", "tickets",
         {"id": "t9", "title": "x", "status": "resolved", "openedAt": "2026-09-28T00:00:00Z", "photoIds": []}),
        ("a fault with a status the Kiosk does not know", "tickets",
         {"id": "t9", "title": "x", "status": "done", "openedAt": "2026-09-28T00:00:00Z", "photoIds": []}),
        ("a cost whose amount is text", "costs",
         {"id": "k9", "at": "2026-09-28T00:00:00Z", "amountIdr": "150000", "label": "x",
          "category": "minor", "photoIds": []}),
        ("a cost in a category the Kiosk does not know", "costs",
         {"id": "k9", "at": "2026-09-28T00:00:00Z", "amountIdr": 5, "label": "x",
          "category": "urgent", "photoIds": []}),
        ("a completion tied to no schedule and no fault", "completions",
         {"id": "c9", "scheduleId": "", "at": "2026-09-28T00:00:00Z", "by": "x", "photoIds": []}),
    ):
        status, body = await agent_put(with_record(name, record), rev)
        ck(f"{what}: 400, named in the answer, nothing written",
           status == 400 and "invalid Facility record" in body.get("error", "")
           and (TMP / "data" / "fm-data.json").read_text() == before_disk, (status, body))
    status, body = await agent_put(with_record("tickets", {
        "id": "t9", "title": "x", "status": "resolved", "openedAt": "2026-09-28T00:00:00Z",
        "resolvedAt": "2026-09-28T02:00:00Z", "photoIds": []}), rev)
    ck("  ...the same fault WITH its resolution date is stored", status == 200, (status, body))
    rev = body.get("rev", rev)
    stored = json.loads((TMP / "data" / "fm-data.json").read_text())

    r = await post("/agent/v1/fm-evidence?id=agentphoto1", headers=bearer(), data=b"\xff\xd8\xff" + b"0" * 64)
    ck("the agent attaches a JPEG: 200", r.status == 200, r.status)
    r = await post("/agent/v1/fm-evidence?id=agentphoto2", headers=bearer(), data=b"not a jpeg")
    ck("  ...anything else: 400", r.status == 400, r.status)

    # ── the message channel is gone (2.496.445) ───────────────────────────
    # The agent never posted a message (people talk to it on Telegram, decision D4) and the Kiosk's agent window was
    # removed (2.496.443): every door of the channel answers 404, to the agent and to every profile alike.
    print("\n  the message channel is gone:")
    gone = []
    for method, path, headers in (("POST", "/agent/v1/messages", bearer()), ("GET", "/agent/v1/choices?since=0", bearer()),
                                  ("GET", "/agent-messages", cookie("owner")), ("GET", "/agent-messages", cookie("guest")),
                                  ("GET", "/agent-messages", INGRESS),
                                  ("POST", "/agent-messages/clear", cookie("owner")), ("GET", "/agent-choices", cookie("ops")),
                                  ("PUT", "/agent-choices", cookie("owner"))):
        r = await (client.request(method, path, headers=headers, json={}))
        if r.status != 404:
            gone.append(f"{method} {path}: {r.status}")
    ck("every route of the message channel answers 404, whoever asks", not gone, gone)
    ck("  ...and its stores, left on an install by an older version, were removed at start — once",
       not (TMP / "data" / "agent-messages.json").exists() and not (TMP / "data" / "agent-choices.json").exists()
       and proxy._remove_retired_data() == [])

    # ── presence (PLAN A7) ───────────────────────────────────────────────
    print("\n  presence:")
    (TMP / "data" / "agent-presence.json").unlink(missing_ok=True)   # start from no heartbeat on record
    status, body = await jget("/agent-status", cookie("ops"))
    ck("no heartbeat on record: offline", body.get("state") == "offline", body)
    r = await post("/agent/v1/heartbeat", headers=bearer(), json={"status": "all quiet"})
    ck("a heartbeat: 200", r.status == 200, r.status)
    status, body = await jget("/agent-status", cookie("ops"))
    ck("  ...online, with its status text", body.get("state") == "online" and body.get("status") == "all quiet", body)
    ck("  ...and no timing when the agent did not say it (the (i) then gives no number)", body.get("cadence") is None, body)
    beat = json.loads((ROOT / "rootfs" / "usr" / "share" / "vesta" / "agent-contract.json").read_text())["heartbeat"]["sample"]
    r = await post("/agent/v1/heartbeat", headers=bearer(), json=beat)
    status, body = await jget("/agent-status", cookie("ops"))
    ck("the agreement's heartbeat: its timing is kept and shown (architecture review, 2026-10-15)",
       r.status == 200 and body.get("cadence") == beat["cadence"], (r.status, body))
    # owner, 2026-12-04: what stops a question asked in the VESTA UI comes with the beat, and the page's read of the
    # conversation says it (the "Ask VESTA" button's mark); a beat that says none, or another shape, marks nothing
    said = []
    # architecture review 2026-12-05: each sentence names its part (heard / answered / aloud); a bare sentence, from an
    # Agent before that, is kept with no part
    heard = {"link": "heard", "say": "VESTA cannot hear a spoken question."}
    for ask in ([heard], ["VESTA cannot hear a spoken question."], [], None, "down", ["x" * 201],
                [{"link": "elsewhere", "say": "x"}], [{"say": "x", "more": 1}]):
        r = await post("/agent/v1/heartbeat", headers=bearer(), json={"status": "x", **({} if ask is None else {"ask": ask})})
        status, body = await jget("/vesta-conversation", cookie("guest"))
        said.append((r.status, body.get("vesta"), body.get("ask")))
    ck("what stops a question comes with the beat, by its part, and every profile's page reads it; no list, or a malformed one, marks nothing and the beat still counts",
       said == [(200, "online", [heard]), (200, "online", [{"link": None, "say": heard["say"]}])] + [(200, "online", [])] * 6, said)
    presence_file = TMP / "data" / "agent-presence.json"
    presence_file.write_text(json.dumps({"last_seen": time.time() - 60 * 60, "status": None, "cadence": None, "ask": [{"link": "heard", "say": "old"}]}))
    status, body = await jget("/vesta-conversation", cookie("guest"))
    ck("  ...and an Agent gone offline marks nothing (the button is not shown at all)", body.get("ask") == [], body)
    # ⚠️ THE BEAT USED TO BE REFUSED WHOLE (400, to 2.496.427): a running Agent whose timing had one wrong field showed
    # Offline for good. A malformed cadence is dropped, the beat still counts (owner, 2026-10-19).
    dropped = []
    for bad in ({"checkMinutes": 0, "nightlyAt": "02:00"}, {"checkMinutes": 5, "nightlyAt": "2am"},
                {"checkMinutes": True, "nightlyAt": "02:00"}, "every 5 min"):
        presence_file = TMP / "data" / "agent-presence.json"
        presence_file.write_text(json.dumps({"last_seen": time.time() - 60 * 60, "status": None, "cadence": beat["cadence"]}))
        r = await post("/agent/v1/heartbeat", headers=bearer(), json={"status": "x", "cadence": bad})
        answer = await r.json()
        status, body = await jget("/agent-status", cookie("ops"))
        stored = json.loads(presence_file.read_text()).get("cadence", "absent")
        dropped.append((bad, r.status, answer.get("cadence"), body.get("state"), body.get("cadence"), stored))
    ck("  ...a malformed cadence is dropped, the beat still counts (online, cadence null), and the answer says why",
       all(st == 200 and isinstance(why, str) and why.startswith("refused: ") and state == "online" and cad is None
           for _, st, why, state, cad, _ in dropped), dropped)
    ck("  ...and it is never stored (the record's cadence is null, not the malformed one)",
       all(kept is None for *_, kept in dropped), dropped)
    # owner, 2026-10-20: the Agent no longer sends day times; an older one that still does — well-formed or not — keeps
    # its beat AND its timing, the times dropped, never a refusal
    kept = []
    for old in (["20:00", "08:00"], [], ["8:00"], "08:00", [f"{h:02d}:00" for h in range(13)]):
        r = await post("/agent/v1/heartbeat", headers=bearer(),
                       json={"status": "x", "cadence": {"checkMinutes": 5, "nightlyAt": "02:00", "dayChecksAt": old}})
        answer = await r.json()
        status, body = await jget("/agent-status", cookie("ops"))
        kept.append((old, r.status, answer.get("cadence"), body.get("state"), body.get("cadence")))
    ck("an older Agent's day times are dropped: the beat counts, its timing is kept as the two numbers, no refusal",
       all(st == 200 and why is None and state == "online" and cad == {"checkMinutes": 5, "nightlyAt": "02:00"}
           for _, st, why, state, cad in kept), kept)
    status, body = await jget("/agent/v1/info", bearer())
    ck("/agent/v1/info lists the checks this Kiosk reads, from the agreement — no \"day\" any more",
       status == 200 and body.get("ticket_checks") == json.loads((ROOT / "rootfs" / "usr" / "share" / "vesta"
       / "agent-contract.json").read_text())["ticket"]["checks"] and "day" not in body["ticket_checks"], body)
    # owner, 2026-10-21: the Agent says when its look last started (the card's Next check counts from it): kept when it
    # is a moment, dropped otherwise — never a refusal
    looks = []
    for look, want in (("2026-10-21T06:40:12+00:00", True), ("soon", False), (12, False), ("x" * 60, False)):
        r = await post("/agent/v1/heartbeat", headers=bearer(),
                       json={"status": "x", "cadence": {"checkMinutes": 5, "nightlyAt": "02:00", "lastLookAt": look}})
        answer = await r.json()
        status, body = await jget("/agent-status", cookie("ops"))
        looks.append((look, want, r.status, answer.get("cadence"), (body.get("cadence") or {}).get("lastLookAt")))
    ck("the Agent's last look is kept when it is a moment, dropped otherwise, the beat and its timing kept",
       all(st == 200 and why is None and (got == look if want else got is None) for look, want, st, why, got in looks), looks)
    r = await post("/agent/v1/heartbeat", headers=bearer(), json=beat)
    ck("  ...a well-formed beat's answer names no refusal", r.status == 200 and "cadence" not in await r.json())
    # ⚠️ THE KIOSK OWNS THE DEVICES ASLEEP BY DESIGN (owner, 2026-10-21): the Agent reads them in every beat's answer
    contract_answer = json.loads((ROOT / "rootfs" / "usr" / "share" / "vesta" / "agent-contract.json").read_text())[
        "heartbeat"]["answer"]
    cfg_file = TMP / "data" / "device-config.json"
    cfg_file.unlink(missing_ok=True)
    r = await post("/agent/v1/heartbeat", headers=bearer(), json=beat)
    none_marked = (await r.json()).get("unavailableByDesign")
    cfg_file.write_text(json.dumps({"unavailableByDesign": [
        "binary_sensor.back_door", "sensor.b_temp", "binary_sensor.back_door", "{{ states('x') }}", 7]}))
    r = await post("/agent/v1/heartbeat", headers=bearer(), json=beat)
    answer = await r.json()
    ck("the beat's answer carries the devices asleep by design, as the agreement declares it (sorted, once, ids only)",
       r.status == 200 and "unavailableByDesign" in contract_answer
       and answer.get("unavailableByDesign") == ["binary_sensor.back_door", "sensor.b_temp"], answer)
    ck("  ...an empty list when none is marked (no setting stored)", none_marked == [], none_marked)
    cfg_file.write_text(json.dumps({"unavailableByDesign": "binary_sensor.x"}))
    r = await post("/agent/v1/heartbeat", headers=bearer(), json=beat)
    ck("  ...and a setting of another shape is an empty list, never a refused beat",
       r.status == 200 and (await r.json()).get("unavailableByDesign") == [])
    cfg_file.unlink(missing_ok=True)
    # ⚠️ THE KIOSK OWNS THE VILLA'S MAINTENANCE MODE (owner, 2026-10-29): the Agent reads it in every beat's answer
    r = await post("/agent/v1/heartbeat", headers=bearer(), json=beat)
    unset = (await r.json()).get("maintenance")
    cfg_file.write_text(json.dumps({"maintenanceMode": True}))
    r = await post("/agent/v1/heartbeat", headers=bearer(), json=beat)
    on = (await r.json()).get("maintenance")
    cfg_file.write_text(json.dumps({"maintenanceMode": "yes"}))
    r = await post("/agent/v1/heartbeat", headers=bearer(), json=beat)
    odd = (await r.json()).get("maintenance")
    ck("the beat's answer carries the villa's maintenance mode, as the agreement declares it: on only when stored true",
       "maintenance" in contract_answer and on is True and unset is False and odd is False, (unset, on, odd))
    cfg_file.unlink(missing_ok=True)
    # ⚠️ ONE "IS THE VILLA EMPTY?" CHOICE (architecture review, 2026-10-30): the sensor picked in Settings › Villa
    r = await post("/agent/v1/heartbeat", headers=bearer(), json=beat)
    unpicked = (await r.json()).get("villaEmptySensor")
    cfg_file.write_text(json.dumps({"presenceSensor": "binary_sensor.house_empty"}))
    r = await post("/agent/v1/heartbeat", headers=bearer(), json=beat)
    picked = (await r.json()).get("villaEmptySensor")
    cfg_file.write_text(json.dumps({"presenceSensor": "{{ states('x') }}"}))
    r = await post("/agent/v1/heartbeat", headers=bearer(), json=beat)
    odd = (await r.json()).get("villaEmptySensor")
    ck("the beat's answer carries the villa's \"empty\" sensor, as the agreement declares it: \"\" when none is picked",
       "villaEmptySensor" in contract_answer and picked == "binary_sensor.house_empty" and unpicked == "" and odd == "",
       (unpicked, picked, odd))
    # ⚠️ EACH CHAT'S LANGUAGE IS THE KIOSK'S (owner, 2026-11-03): set beside the chat in Who gets the messages
    cfg_file.unlink(missing_ok=True)
    r = await post("/agent/v1/heartbeat", headers=bearer(), json=beat)
    no_lang = (await r.json()).get("chatLanguages")
    cfg_file.write_text(json.dumps({"chatLanguages": {"notify.example_group": "de", "notify.example_chat": "fr",
                                                      "notify.example_other": "pt", "sensor.example_x": "fr",
                                                      "notify.{{ x }}": "fr", "notify.example_odd": 3}}))
    r = await post("/agent/v1/heartbeat", headers=bearer(), json=beat)
    langs = (await r.json()).get("chatLanguages")
    ck("the beat's answer carries each chat's language, as the agreement declares it: notify entities and the menu's "
       "languages only, none when none is set",
       "chatLanguages" in contract_answer and no_lang == {}
       and langs == {"notify.example_chat": "fr", "notify.example_group": "de"}, (no_lang, langs))
    # ⚠️ A SETTINGS FILE THAT CANNOT BE READ TELLS THE AGENT NOTHING (architecture review, 2026-10-30): an empty list
    # and "off" made the Agent forget every sleeping device and the maintenance mode it kept
    for broken in ("{not json", json.dumps(["unavailableByDesign"])):
        cfg_file.write_text(broken)
        r = await post("/agent/v1/heartbeat", headers=bearer(), json=beat)
        answer = await r.json()
        ck(f"  ...a settings file that cannot be read ({broken[:12]}): the beat counts, its answer leaves the villa's "
           "settings out (the Agent keeps what it was told)",
           r.status == 200 and answer.get("ok") is True
           and not {"unavailableByDesign", "maintenance", "villaEmptySensor", "chatLanguages"} & answer.keys(), answer)
    cfg_file.unlink(missing_ok=True)
    presence = TMP / "data" / "agent-presence.json"
    presence.write_text(json.dumps({"last_seen": time.time() - 6 * 60, "status": None, "cadence": beat["cadence"]}))
    status, body = await jget("/agent-status", cookie("ops"))
    ck("six minutes of silence (window 5): offline — computed, so a restart cannot lie",
       body.get("state") == "offline", body)
    # architecture review, 2026-10-19: the stored timing was answered offline too, so every card read "Next check:
    # within 5 min" days after the Agent had stopped
    ck("  ...and the cadence is withheld (null): no clock without an Agent to keep it", body.get("cadence") is None, body)
    agent(enabled=True, token=TOKEN, offline_after_minutes=10)
    status, body = await jget("/agent-status", cookie("ops"))
    ck("  ...and the window is the option's", body.get("state") == "online", body)
    ck("  ...online again, its stored timing is shown again", body.get("cadence") == beat["cadence"], body)

    # ── the villa model (PLAN A4) ────────────────────────────────────────
    print("\n  the villa model:")
    (TMP / "data" / "device-config.json").write_text(json.dumps({
        "entityMap": {"light.living_ceiling": {"entityId": "light.living_ceiling", "type": "light",
                                               "label": "Ceiling light"},
                      "light.gone": {"entityId": "light.gone", "type": "light", "label": "Gone"},
                      "light.hall": {"entityId": "light.hall", "type": "light", "label": "Hall light"}},
        "meshBindings": {"mesh_7": "switch.pool_pump"},
        "deviceGroups": [{"id": "g1", "primaryEntityId": "light.living_ceiling",
                          "memberEntityIds": ["sensor.living_power"]}],
        "teleportPoints": [{"name": "Rooftop", "floor": 3}, {"name": "Fitted", "floor": 1, "fitted": True}],
        "dismissedEntityIds": ["light.gone"]}))
    (TMP / "data" / "www" / "villa.glb").write_bytes(b"glTF")
    (TMP / "data" / "www" / "villa.rooms.json").write_text(json.dumps(
        {"rooms": [{"name": "Living", "floor": 1, "points": []}]}))
    async def share(headers, rooms):
        r = await put("/kiosk-rooms", headers=headers, json={"data": {"rooms": rooms}})
        return r.status

    ck("a guest's device does not share rooms: 403", await share(cookie("guest"), {"light.hall": "Hall"}) == 403)
    ck("  ...a room map that is not one: 400", await share(cookie("ops"), {"not an id": "x"}) == 400)
    ck("an owner/ops device shares the rooms it resolved: 200", await share(cookie("ops"), {
        "sensor.living_power": "Living", "light.living_ceiling": "Somewhere else"}) == 200)
    status, body = await jget("/agent/v1/villa-model", bearer())
    devices = {d["entity_id"]: d for d in body.get("devices", [])} if status == 200 else {}
    ck("devices: mapped, mesh-bound and grouped ids; the dismissed one left out",
       set(devices) == {"light.living_ceiling", "switch.pool_pump", "sensor.living_power", "light.hall"},
       sorted(devices))
    ck("  ...the Kiosk's label wins, Home Assistant's name otherwise",
       devices.get("light.living_ceiling", {}).get("name") == "Ceiling light"
       and devices.get("switch.pool_pump", {}).get("name") == "Pool pump")
    ck("  ...each device's room and floor are Home Assistant's area",
       devices.get("light.living_ceiling", {}).get("room") == "Living"
       and devices["light.living_ceiling"]["floor"] == "Ground"
       and devices.get("switch.pool_pump", {}).get("room") == "Garden")
    # each device's name and category as the Kiosk shows them, shared beside the rooms (architecture review scan 3,
    # 2026-10-19): the Kiosk's answer wins over the stored label and category
    r = await put("/kiosk-rooms", headers=cookie("ops"), json={"data": {
        "rooms": {"sensor.living_power": "Living"}, "names": {"light.hall": "Hallway lamp"},
        "categories": {"light.hall": "light"}}})
    ck("a device shares the names and categories the Kiosk shows: 200", r.status == 200)
    ck("  ...a name map that is not one: 400", (await put("/kiosk-rooms", headers=cookie("ops"), json={"data": {
        "rooms": {}, "names": {"light.hall": ""}}})).status == 400)
    status, body = await jget("/agent/v1/villa-model", bearer())
    devices = {d["entity_id"]: d for d in body.get("devices", [])} if status == 200 else {}
    ck("  ...and the villa model names and files the device as the Kiosk does",
       devices.get("light.hall", {}).get("name") == "Hallway lamp" and devices["light.hall"].get("category") == "light",
       devices.get("light.hall"))
    ck("  ...no area: the room the Kiosk shows, marked as the Kiosk's",
       devices.get("sensor.living_power", {}).get("room") == "Living"
       and devices["sensor.living_power"]["room_source"] == "kiosk", devices.get("sensor.living_power"))
    ck("  ...Home Assistant's area still wins over what a device shared",
       devices.get("light.living_ceiling", {}).get("room") == "Living"
       and devices["light.living_ceiling"]["room_source"] == "ha_area")
    ck("  ...neither: it says so rather than guessing",
       devices.get("light.hall", {}).get("room") is None and devices["light.hall"]["room_source"] is None)
    ck("  ...its group", devices.get("sensor.living_power", {}).get("group_id") == "g1")
    names = [(r["name"], r["source"]) for r in body.get("rooms", [])]
    ck("rooms: the floor plan's and the ones people added; fitted points are not rooms",
       names == [("Living", "floor_plan"), ("Rooftop", "added")], names)
    ck("ha_areas says the areas were read", body.get("ha_areas") is True)

    # ── VESTA's messages as they stand (ticket 25 of "One inbox", 2026-10-28) ────────────────────────────────────
    print("\n  VESTA's messages, kept for the tablet:")
    import base64
    cfg_file = TMP / "data" / "device-config.json"
    cfg_file.unlink(missing_ok=True)
    msgs = TMP / "data" / "vesta-messages.json"
    msgs.unlink(missing_ok=True)
    sent = {"key": "incident:90", "title": "#90-P2 (existing)", "roles": ["Owner", "FM"], "to": "Owner & FM", "lead": "Intrusion suspected",
            "body": "Turn on Siren?", "status": ["- Alert sent", "⚠️ Waiting for approval"], "stage": "existing",
            "buttons": [{"label": "Done", "kind": "i", "id": "90:done"}],
            "takes": ["RUN-A"],
            "languages": {"id": {"body": "Nyalakan sirene?", "status": ["- Peringatan terkirim"]}}}
    r = await post("/agent/v1/vesta-message", json=sent)
    ck("no token: refused, nothing kept", r.status == 401 and not msgs.exists(), r.status)
    r = await post("/agent/v1/vesta-message", headers=bearer("wrong-token"), json=sent)
    ck("  ...a wrong token too", r.status == 401, r.status)
    r = await post("/agent/v1/vesta-message", headers=cookie("owner"), json=sent)
    ck("  ...and a signed-in owner's cookie is no token", r.status == 401, r.status)
    reset_lockout()
    r = await post("/agent/v1/vesta-message", headers=bearer(), json=sent)
    answer = await r.json()
    ck("the Agent's push is kept, numbered", r.status == 200 and answer == {"ok": True, "seq": 1}, answer)
    status, body = await jget("/vesta-messages", cookie("guest"))
    got = (body or {}).get("messages", [None])[0] or {}
    ck("  ...and every profile reads it as it was pushed (a guest too)",
       status == 200 and body["last"] == 1 and {k: v for k, v in got.items() if k not in ("seq", "at")} == sent, body)
    status, _ = await jget("/vesta-messages", {})
    ck("  ...but a page with no session reads nothing", status == 401, status)
    jpeg = proxy._JPEG_MAGIC + b"snapshot"
    r = await post("/agent/v1/vesta-message", headers=bearer(),
                   json={**sent, "body": "Camera snapshot", "photo": base64.b64encode(jpeg).decode()})
    status, body = await jget("/vesta-messages", cookie("ops"))
    one = body["messages"]
    pic = (one[0].get("photos") or [{}])[0].get("id", "none") if one else "none"
    ck("a rewrite of the same key REPLACES the record (one line), numbered anew, with its photo (its list of one, its time)",
       r.status == 200 and len(one) == 1 and one[0]["body"] == "Camera snapshot" and one[0]["seq"] == 2
       and "photo" not in one[0] and one[0]["photos"] == [{"id": pic, "label": "", "at": one[0]["at"]}]
       and (TMP / "data" / proxy.ANNOUNCEMENT_PHOTO_DIR / pic).read_bytes() == jpeg, body)
    r = await post("/agent/v1/vesta-message", headers=bearer(),
                   json={**sent, "status": ["- Alert sent", "- Reminder sent", "✅ Done"], "buttons": []})
    status, body = await jget("/vesta-messages", cookie("ops"))
    one = body["messages"]
    ck("  ...a later rewrite with no photo keeps the first one's; with no buttons it withdraws them",
       len(one) == 1 and [p["id"] for p in one[0].get("photos", [])] == [pic] and "buttons" not in one[0]
       and one[0]["status"][-1] == "✅ Done", body)
    status, gbody = await jget("/vesta-messages", cookie("guest"))
    r = await get(f"/announcement-photo/{pic}", headers=cookie("guest"))
    ck("  ...a guest sees that photo while it is the current notification, as a ring's (owner, 2026-10-28)",
       gbody["messages"][0].get("photos") == one[0]["photos"] and r.status == 200, (r.status, gbody))
    # architecture review, 2026-10-30: current as long as the ring holds the screen (the villa's longest full-screen time)
    held, read = proxy.ANNOUNCEMENT_CURRENT_S, proxy.DEVICE_CONFIG.read_status
    proxy.ANNOUNCEMENT_CURRENT_S = 0
    proxy.DEVICE_CONFIG.read_status = lambda: ({}, True)
    await asyncio.sleep(1.1)
    r_gone = await get(f"/announcement-photo/{pic}", headers=cookie("guest"))
    proxy.DEVICE_CONFIG.read_status = lambda: ({"fullScreen": [{"title": "T", "seconds": 120}]}, True)
    r_held = await get(f"/announcement-photo/{pic}", headers=cookie("guest"))
    proxy.ANNOUNCEMENT_CURRENT_S, proxy.DEVICE_CONFIG.read_status = held, read
    ck("  ...current for as long as the villa's longest full-screen time holds it on screen (403 past it, 200 within it)",
       r_gone.status == 403 and r_held.status == 200, (r_gone.status, r_held.status))
    proxy.ANNOUNCEMENT_PHOTO_GRACE_S = 0       # the sweep's grace for a copy not yet recorded: none here
    soon = time.strftime("%Y-%m-%dT%H:%M:%S+00:00", time.gmtime(time.time() + 5))
    await proxy._record_announcement(None, {"event_type": proxy.ANNOUNCEMENT_EVENT, "time_fired": soon,
                                            "data": {"message": "<b>Other</b>"}})
    ck("  ...a villa announcement's sweep leaves a message's photo alone (one folder, two feeds)",
       (TMP / "data" / proxy.ANNOUNCEMENT_PHOTO_DIR / pic).is_file())
    r = await get(f"/announcement-photo/{pic}", headers=cookie("guest"))
    ck("  ...and a newer villa announcement takes the current place: the guest's photo is 403", r.status == 403, r.status)
    await post("/agent/v1/vesta-message", headers=bearer(), json={"key": "note:1", "title": "Morning digest", "body": "New"})
    status, gbody = await jget("/vesta-messages", cookie("guest"))
    r = await get(f"/announcement-photo/{pic}", headers=cookie("guest"))
    ck("  ...but not once a newer message came: the list names no photo and the file is 403",
       r.status == 403 and all("photos" not in m and "photo" not in m for m in gbody["messages"]), (r.status, gbody))
    status, body = await jget("/vesta-messages", cookie("owner"))
    ck("  ...the owner still sees it, and two keys are two lines", len(body["messages"]) == 2
       and body["messages"][0].get("photos"), body)
    # owner, 2026-11-02: #107's card had no photo on the tablet while the villa's own message it took over carried one
    taken = {"id": "taken.jpg", "label": "Parking", "at": "2026-11-06T18:34:10+00:00"}
    await proxy.ANNOUNCED.add(lambda seq: {"seq": seq, "at": proxy._now_iso(), "message": "Motion", "run": "RUN-P",
                                           "photos": [taken]}, proxy._announcements_with)
    # ...and a visit's one announcement, by its key ("One visit, one story", 2026-11-06): every camera, the strongest first
    visit = [{"id": f"v{i}.jpg", "label": f"Camera {i}", "at": f"2026-11-06T18:3{i}:00+00:00"} for i in range(4)]
    await proxy.ANNOUNCED.add(lambda seq: {"seq": seq, "at": proxy._now_iso(), "message": "Visit", "key": "visit:v1",
                                           "run": "RUN-V", "photos": visit}, proxy._announcements_with)
    await post("/agent/v1/vesta-message", headers=bearer(), json={**sent, "key": "incident:91", "takes": ["RUN-P"]})
    await post("/agent/v1/vesta-message", headers=bearer(), json={**sent, "key": "incident:92", "takes": ["RUN-Q"]})
    await post("/agent/v1/vesta-message", headers=bearer(), json={**sent, "key": "incident:93", "takes": ["visit:v1"]})
    status, body = await jget("/vesta-messages", cookie("owner"))
    by_key = {m["key"]: m for m in body["messages"]}
    ck("a card with no photo of its own shows the photos of the villa message it took over (its `takes`: a run, or a "
       "visit's key, its every camera in order, labelled); none without one",
       by_key["incident:91"].get("photos") == [taken] and "photos" not in by_key["incident:92"]
       and by_key["incident:93"].get("photos") == visit, by_key)
    for bad in ({"title": "no key"}, {"key": "k"}, {"key": "k", "buttons": "x"}, [1], "text"):
        r = await post("/agent/v1/vesta-message", headers=bearer(), json=bad)
        ck(f"a push of {str(bad)[:28]!r} is refused (400), nothing kept", r.status == 400, r.status)
    for photo in ("not base64 !!", base64.b64encode(b"not a picture").decode(), base64.b64encode(b"x" * 10).decode()):
        await post("/agent/v1/vesta-message", headers=bearer(), json={"key": "bad-photo", "title": "t", "photo": photo})
    status, body = await jget("/vesta-messages", cookie("owner"))
    bad_photo = next(m for m in body["messages"] if m["key"] == "bad-photo")
    ck("a photo that is not a picture is dropped, the message kept without it",
       "photo" not in bad_photo and "photos" not in bad_photo, bad_photo)
    r = await post("/agent/v1/vesta-message", headers=bearer(), json={
        "key": "k" * 500, "title": "T" * 900, "roles": ["r"] * 30, "status": ["s"] * 90,
        "buttons": [{"label": "b", "kind": "i", "id": str(n)} for n in range(20)] + [{"label": "no id"}, "x"]})
    status, body = await jget("/vesta-messages", cookie("owner"))
    cut = body["messages"][-1]
    lim = proxy.VESTA_MESSAGE_LIMITS
    ck("every field is cut at the agreement's limit (key, title, lists)",
       r.status == 200 and len(cut["key"]) == lim["key"] and len(cut["title"]) == lim["title"]
       and len(cut["roles"]) == lim["roles"] and len(cut["status"]) == lim["status"]
       and len(cut["buttons"]) == lim["buttons"], {k: len(v) for k, v in cut.items() if hasattr(v, "__len__")})
    # what a message is kept as, by example (architecture review round 13): the agreement's examples, replayed through the
    # record the add-on makes and through its door; the Agent replays the same ones through its test copy of the add-on
    print("\n  what a message is kept as (the agreement's vestaMessage.examples):")
    examples = proxy.AGENT_CONTRACT_TABLE["vestaMessage"]["examples"]
    bare = lambda rec: rec and {k: v for k, v in rec.items() if k not in ("seq", "at")}
    for ex in examples:
        made = bare(proxy._vesta_message_record(ex["sent"], 1, "2026-11-01T00:00:00Z"))
        r = await post("/agent/v1/vesta-message", headers=bearer(), json=ex["sent"])
        status, body = await jget("/vesta-messages", cookie("owner"))
        served = next((bare(m) for m in body["messages"] if ex["sent"].get("key") and m["key"] == ex["sent"]["key"]), None)
        ck(f"  ...{ex['why']}: {'kept as the agreement says' if ex['kept'] else 'refused (400)'}",
           made == ex["kept"] and r.status == (200 if ex["kept"] else 400)
           and (served == ex["kept"] if ex["kept"] else served is None), (r.status, made, served))
    ck("  ...the examples cover a report's page and language, other languages, buttons kept and dropped, a cut text, a refusal",
       all(any(f(ex) for ex in examples) for f in (
           lambda ex: (ex["kept"] or {}).get("page"), lambda ex: (ex["kept"] or {}).get("language"),
           lambda ex: ex["kept"] and "page" in ex["sent"] and "page" not in ex["kept"],
           lambda ex: (ex["kept"] or {}).get("languages"),
           lambda ex: ex["kept"] and len(ex["sent"].get("buttons", [])) > len(ex["kept"].get("buttons", [])) > 0,
           lambda ex: ex["kept"] and len(ex["sent"].get("title", "")) > len(ex["kept"].get("title", "")),
           lambda ex: ex["kept"] is None)), [ex["why"] for ex in examples])
    r = await client.delete("/agent/v1/vesta-message", headers=bearer())
    r2 = await client.delete("/agent/v1/vesta-message?key=incident:90", headers=bearer())
    status, body = await jget("/vesta-messages", cookie("owner"))
    ck("the Agent has no way to remove one: no such route, every record still kept",
       r.status in (404, 405) and r2.status in (404, 405) and any(m["key"] == "incident:90" for m in body["messages"]),
       (r.status, r2.status))
    # tickets 26-27 of "One inbox": the run that announced a villa message, which VESTA's card names when it takes it over
    await proxy._record_announcement(None, {"event_type": proxy.ANNOUNCEMENT_EVENT, "context": {"id": "RUN-A"},
                                            "data": {"message": "<b>Door unlocked</b>"}})
    status, body = await jget("/announcements", cookie("guest"))
    ck("the villa's announcement names the run that announced it (the event's context), as VESTA's card names it",
       body["announcements"][-1].get("run") == "RUN-A", body["announcements"][-1])
    cfg_file.write_text(json.dumps({"recordsKeptDays": 30}))
    old = time.strftime("%Y-%m-%dT%H:%M:%S+00:00", time.gmtime(time.time() - 40 * 86400))
    await post("/agent/v1/vesta-message", headers=bearer(), json={"key": "old-one", "title": "Old", "at": old})
    status, body = await jget("/vesta-messages", cookie("owner"))
    ck("kept for the records-kept days only: an older one is gone with the next read",
       "old-one" not in [m["key"] for m in body["messages"]] and "incident:90" in [m["key"] for m in body["messages"]], body)
    cfg_file.write_text(json.dumps({"recordsKeptDays": 0}))
    await post("/agent/v1/vesta-message", headers=bearer(), json={"key": "old-one", "title": "Old", "at": old})
    status, body = await jget("/vesta-messages", cookie("owner"))
    ck("  ...and with records kept for ever, it is kept", "old-one" in [m["key"] for m in body["messages"]], body)
    cfg_file.write_text("{not json")
    status, body = await jget("/vesta-messages", cookie("owner"))
    ck("  ...and while the settings file cannot be read, kept too: an unreadable file never deletes",
       proxy._evidence_retention_days() == 0 and "old-one" in [m["key"] for m in body["messages"]], body)
    cfg_file.unlink(missing_ok=True)

    # ── a report and its page (ticket 20 of "One inbox", 2026-10-29) ─────────────────────────────────────────────
    print("\n  A report, kept with its page:")
    page = b"<!DOCTYPE html><html><body>Weekly</body></html>"
    pages = {}
    for name in ("page-en-0001", "page-fr-0001", "page-loose-01"):
        r = await post(f"/agent/v1/fm-document?id={name}", headers=bearer(), data=page)
        pages[name] = r.status
    r = await post("/agent/v1/fm-document?id=page-en-0002", data=page)
    ck("the Agent uploads a page attached to no fault (its token); without the token, refused",
       set(pages.values()) == {200} and r.status == 401, (pages, r.status))
    report = {"key": "note:weekly", "title": "Weekly report", "to": "FM", "body": "Two things to look at",
              "report": "reports:fm-weekly", "page": "page-en-0001", "language": "en",
              "languages": {"fr": {"body": "Deux choses", "page": "page-fr-0001"}}}
    r = await post("/agent/v1/vesta-message", headers=bearer(), json=report)
    status, body = await jget("/vesta-messages", cookie("ops"))
    got = next((m for m in body["messages"] if m["key"] == "note:weekly"), {})
    ck("a report is kept with its job, its page, its language and each other language's page",
       r.status == 200 and {k: v for k, v in got.items() if k not in ("seq", "at")} == report, got)
    await post("/agent/v1/vesta-message", headers=bearer(), json={"key": "note:weekly", "title": "Weekly report",
                                                                  "body": "Two things to look at, one done"})
    status, body = await jget("/vesta-messages", cookie("ops"))
    got = next((m for m in body["messages"] if m["key"] == "note:weekly"), {})
    ck("  ...a rewrite naming no job or page keeps the first one's (still a report, still its page)",
       got.get("report") == "reports:fm-weekly" and got.get("page") == "page-en-0001"
       and got.get("body") == "Two things to look at, one done", got)
    await post("/agent/v1/vesta-message", headers=bearer(), json={"key": "note:bad-page", "title": "t",
                                                                  "page": "../../etc/passwd", "report": 7})
    status, body = await jget("/vesta-messages", cookie("ops"))
    got = next((m for m in body["messages"] if m["key"] == "note:bad-page"), {})
    ck("  ...a page that is no document id, or a job that is no text, is dropped", "page" not in got
       and "report" not in got, got)
    await post("/agent/v1/vesta-message", headers=bearer(), json=report)       # the report as it was first sent
    old_grace, old_every = proxy.FM_EVIDENCE_ORPHAN_GRACE_SECONDS, proxy.FM_PAGE_SWEEP_EVERY_S
    proxy.FM_EVIDENCE_ORPHAN_GRACE_SECONDS = proxy.FM_PAGE_SWEEP_EVERY_S = 0
    long_ago = time.time() - 3600
    try:
        for name in pages:
            os.utime(TMP / "data" / proxy.FM_EVIDENCE_NAME / f"{name}.html", (long_ago, long_ago))
        proxy._fm_after_write([], [])
    finally:
        proxy.FM_EVIDENCE_ORPHAN_GRACE_SECONDS, proxy.FM_PAGE_SWEEP_EVERY_S = old_grace, old_every
    kept_pages = {n: (TMP / "data" / proxy.FM_EVIDENCE_NAME / f"{n}.html").is_file() for n in pages}
    ck("a fault's write sweeps a page nothing names, never a page a kept report names (it no longer goes with a ticket)",
       kept_pages == {"page-en-0001": True, "page-fr-0001": True, "page-loose-01": False}, kept_pages)
    r = await get("/fm-document/page-en-0001", headers=cookie("ops"))
    ck("  ...and the facility manager opens it in the document viewer", r.status == 200
       and (await r.read()) == page, r.status)
    cfg_file.write_text(json.dumps({"recordsKeptDays": 30}))
    aged = time.time() - 40 * 86400
    os.utime(TMP / "data" / proxy.FM_EVIDENCE_NAME / "page-en-0001.html", (aged, aged))
    proxy._prune_fm_evidence()
    cfg_file.unlink(missing_ok=True)
    ck("  ...but past the records-kept days it goes, named or not (its own lifetime)",
       not (TMP / "data" / proxy.FM_EVIDENCE_NAME / "page-en-0001.html").exists())

    # ── Talking to VESTA (ticket 21 of "One inbox", 2026-10-29) ─────────────────────────────────────────────────────
    print("\n  talking to VESTA on the tablet:")
    asks, turns = TMP / "data" / "vesta-asks.json", TMP / "data" / "vesta-conversation.json"
    (TMP / "data" / "agent-presence.json").unlink(missing_ok=True)
    reset_lockout()
    r = await post("/vesta-ask", headers=cookie("owner"), json={"text": "Is the pool pump on?"})
    ck("a question while VESTA is not running: 503, nothing kept (nobody would answer)",
       r.status == 503 and not asks.exists(), r.status)
    await post("/agent/v1/heartbeat", headers=bearer())
    status, body = await jget("/vesta-conversation", cookie("guest"))
    ck("  ...its heartbeat: every profile reads that VESTA runs (a guest too, who may not see its presence)",
       status == 200 and body["vesta"] == "online" and body["turns"] == [], body)
    r = await post("/vesta-ask", json={"text": "hello"})
    ck("no session: refused, nothing kept", r.status == 401 and not asks.exists(), r.status)
    r = await post("/vesta-ask", headers=cookie("guest"), json={"text": "Open the gate", "profile": "owner"})
    ck("  ...a page naming its profile is refused: the add-on stamps it (400)", r.status == 400 and not asks.exists(),
       r.status)
    for bad in ({"text": ""}, {"text": "  "}, {"text": 3}, {"text": "x" * 2001}, {}):
        r = await post("/vesta-ask", headers=cookie("guest"), json=bad)
        ck(f"  ...a question of {str(bad)[:24]!r} is refused (400)", r.status == 400, r.status)
    r = await post("/vesta-ask", headers=cookie("guest"), json={"text": "  What is the wifi password?  "})
    ck("a guest's question is kept", r.status == 200, r.status)
    r = await post("/vesta-ask", headers=cookie("owner"), json={"text": "Is the pool pump on?"})
    status, body = await jget("/agent/v1/inbox", bearer())
    ck("the Agent collects both, each stamped with the profile that asked, in order",
       status == 200 and [(a["profile"], a["text"]) for a in body["asks"]]
       == [("guest", "What is the wifi password?"), ("owner", "Is the pool pump on?")], body)
    last = body["last"]
    status, _ = await jget("/agent/v1/inbox", {})
    reset_lockout()
    status2, _ = await jget("/agent/v1/inbox", cookie("owner"))
    ck("  ...the inbox is the Agent's only: no token, or a signed-in owner's cookie, is 401",
       status == 401 and status2 == 401, (status, status2))
    reset_lockout()
    began = time.monotonic()
    proxy.CONVERSATION["waitSeconds"] = 1
    status, body = await jget(f"/agent/v1/inbox?after={last}", bearer())
    ck("  ...a read after the last waits for the next one, then answers none",
       status == 200 and body["asks"] == [] and time.monotonic() - began >= 0.9, body)
    status, body = await jget("/vesta-conversation", cookie("guest"))
    ck("the guest reads its own question in its conversation, and not the owner's",
       [(t["from"], t["text"]) for t in body["turns"]] == [("person", "What is the wifi password?")], body)
    r = await post("/agent/v1/conversation-turn", headers=bearer(), json={"key": "turn:1", "profile": "guest",
                                                                          "text": "Being prepared"})
    ck("the Agent's answer is a turn of that profile's conversation", r.status == 200, r.status)
    r = await post("/agent/v1/conversation-turn", json={"key": "turn:x", "profile": "guest", "text": "x"})
    ck("  ...written with its token only (401)", r.status == 401, r.status)
    reset_lockout()
    jpeg = proxy._JPEG_MAGIC + b"camera"
    r = await post("/agent/v1/conversation-turn", headers=bearer(), json={
        "key": "turn:1", "profile": "guest", "text": "The wifi is on the card by the door.",
        "photos": [base64.b64encode(jpeg).decode()]})
    r2 = await post("/agent/v1/conversation-turn", headers=bearer(), json={
        "key": "turn:2", "profile": "owner", "text": "The pool pump is on.", "page": "page-en-0001",
        "photos": [base64.b64encode(jpeg).decode()]})
    status, body = await jget("/vesta-conversation", cookie("guest"))
    ck("a rewrite REPLACES the turn of its key (the waiting answer becomes its result), and a guest gets no picture",
       r.status == 200 and [(t["from"], t.get("text")) for t in body["turns"]]
       == [("person", "What is the wifi password?"), ("vesta", "The wifi is on the card by the door.")]
       and all("photos" not in t for t in body["turns"]), body)
    status, body = await jget("/vesta-conversation", cookie("owner"))
    answer = body["turns"][-1]
    ck("  ...the owner's answer with its picture and its page, and nothing of the guest's",
       r2.status == 200 and len(body["turns"]) == 2 and answer.get("page") == "page-en-0001"
       and (TMP / "data" / proxy.ANNOUNCEMENT_PHOTO_DIR / answer["photos"][0]).read_bytes() == jpeg, body)
    status, body = await jget("/vesta-conversation", cookie("ops"))
    ck("  ...and the facility manager's conversation is its own (empty)", body["turns"] == [], body)
    # architecture review, 2026-10-30: the conversation's pictures share the photo folder; ops may view cameras too
    r = await get(f"/announcement-photo/{answer['photos'][0]}", headers=cookie("owner"))
    r2 = await get(f"/announcement-photo/{answer['photos'][0]}", headers=cookie("ops"))
    ck("  ...the picture of an answer goes to the profile it answered only (404 for another, cameras or not)",
       r.status == 200 and r2.status == 404, (r.status, r2.status))
    # ...and its page (architecture review, 2026-10-30: served to any facility profile by its id)
    await post("/agent/v1/fm-document?id=conv-page-0001", headers={**bearer(), "Content-Type": "text/html; charset=utf-8"},
               data=b"<!doctype html><p>The owner's answer</p>")
    await post("/agent/v1/conversation-turn", headers=bearer(), json={"key": "turn:pg", "profile": "owner",
                                                                      "text": "Here is the page.", "page": "conv-page-0001"})
    r = await get("/fm-document/conv-page-0001", headers=cookie("owner"))
    r2 = await get("/fm-document/conv-page-0001", headers=cookie("ops"))
    ck("  ...the page of an answer too: to the profile it answered only (404 for the facility manager)",
       r.status == 200 and r2.status == 404, (r.status, r2.status))
    # what a turn may hold: the agreement's examples, the Agent's test copy of the add-on replays the same ones
    for ex in proxy.CONVERSATION["turnExamples"]:
        r = await post("/agent/v1/conversation-turn", headers=bearer(), json=ex["turn"])
        ck(f"  ...{ex['why']}: {'kept' if ex['kept'] else 'refused (400)'}", r.status == (200 if ex["kept"] else 400),
           r.status)
    await post("/agent/v1/conversation-turn", headers=bearer(), json={"key": "turn:2", "profile": "owner", "gone": True})
    status, body = await jget("/vesta-conversation", cookie("owner"))
    ck("a withdrawn answer is kept as withdrawn: no words, no picture", body["turns"][-1].get("gone") is True
       and "text" not in body["turns"][-1] and "photos" not in body["turns"][-1], body)
    for _ in range(proxy.ASKS_PER_MINUTE):
        await post("/vesta-ask", headers=cookie("ops"), json={"text": "again?"})
    r = await post("/vesta-ask", headers=cookie("ops"), json={"text": "and again?"})
    ck(f"  ...past {proxy.ASKS_PER_MINUTE} questions a minute a profile is told to wait (429)", r.status == 429, r.status)
    stored = json.loads(asks.read_text())
    old = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - proxy.ASK_KEPT_S - 5))
    asks.write_text(json.dumps([{**stored[0], "at": old}, *stored[1:]]))
    status, body = await jget("/agent/v1/inbox", bearer())
    ck("a question older than the agreement's askKeptSeconds is no longer collected",
       stored[0]["seq"] not in [a["seq"] for a in body["asks"]] and len(body["asks"]) == len(stored) - 1, body)
    cfg_file.write_text(json.dumps({"recordsKeptDays": 1}))
    kept = json.loads(turns.read_text())
    turns.write_text(json.dumps([{**kept[0], "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() - 2 * 86400))},
                                 *kept[1:]]))
    status, body = await jget("/vesta-conversation", cookie("guest"))
    cfg_file.unlink(missing_ok=True)
    ck("a turn past the records-kept days goes", [t.get("text") for t in body["turns"]]
       == ["The wifi is on the card by the door."], body)

    # ── A spoken question (ticket 23 of "One inbox", hold to talk) ─────────────────────────────────────────────────
    print("\n  a question spoken on the tablet:")
    reset_lockout()
    await post("/agent/v1/heartbeat", headers=bearer())
    voice = proxy.CONVERSATION["voice"]

    def wav(seconds=1.0, rate=voice["rate"], channels=1, bits=16, head=b"RIFF"):
        pcm = b"\x01\x00" * int(rate * seconds) * channels
        return (head + struct.pack("<I", 36 + len(pcm)) + b"WAVEfmt " + struct.pack(
            "<IHHIIHH", 16, 1, channels, rate, rate * channels * bits // 8, channels * bits // 8, bits)
            + b"data" + struct.pack("<I", len(pcm)) + pcm)

    said = wav()
    # architecture review, 2026-10-30: a voice was swept only when another came — the Agent's every read sweeps it now
    stale = TMP / "data" / proxy.VOICE_DIR / ("a" * 32)
    stale.parent.mkdir(parents=True, exist_ok=True)
    stale.write_bytes(said)
    os.utime(stale, (time.time() - proxy.ASK_KEPT_S - 5,) * 2)
    await jget("/agent/v1/inbox", bearer())
    ck("a spoken question past the time it is kept goes at the Agent's next read, whoever asks", not stale.exists())
    asks.unlink(missing_ok=True)
    r = await post("/vesta-ask", headers={**cookie("owner"), "Content-Type": "audio/wav"}, data=said)
    status, body = await jget("/agent/v1/inbox", bearer())
    spoken = body["asks"][-1] if body and body["asks"] else {}
    ck("a spoken question is kept for the Agent, stamped with the profile, its sound named and no words yet",
       r.status == 200 and spoken.get("profile") == "owner" and isinstance(spoken.get("voice"), str)
       and "text" not in spoken, (r.status, body))
    status, body = await jget("/vesta-conversation", cookie("owner"))
    line = next((t for t in body["turns"] if t["key"] == f"ask:{spoken.get('seq')}"), {})
    ck("  ...and shown at once in the profile's conversation as a spoken line waiting for its words",
       line.get("from") == "person" and line.get("voice") is True and "text" not in line, body)
    for name, bad in (("8 kHz", wav(rate=8000)), ("stereo", wav(channels=2)), ("8-bit", wav(bits=8)),
                      ("not a WAV", wav(head=b"RIFX")), ("too long", wav(seconds=voice["seconds"] + 1)),
                      ("empty", wav(seconds=0))):
        r = await post("/vesta-ask", headers={**cookie("owner"), "Content-Type": "audio/wav"}, data=bad)
        ck(f"  ...a recording {name} is refused (400)", r.status == 400, r.status)
    r = await post("/vesta-ask", headers={"Content-Type": "audio/wav"}, data=said)
    ck("  ...no session: refused", r.status == 401, r.status)
    reset_lockout()
    r = await get(f"/agent/v1/voice/{spoken.get('voice')}", headers=cookie("owner"))
    ck("its sound is the Agent's only: a signed-in owner's cookie is 401", r.status == 401, r.status)
    reset_lockout()
    for bad in ("..%2Fvesta-asks.json", "0" * 31, "g" * 32):
        r = await get(f"/agent/v1/voice/{bad}", headers=bearer())
        ck(f"  ...a name that is not one of its own ({bad[:12]!r}) is 404", r.status == 404, r.status)
    r = await get(f"/agent/v1/voice/{spoken.get('voice')}", headers=bearer())
    got = await r.read()
    ck("the Agent fetches the WAV as it was recorded", r.status == 200 and got == said
       and r.content_type == "audio/wav", r.status)
    r = await get(f"/agent/v1/voice/{spoken.get('voice')}", headers=bearer())
    ck("  ...once: a voice is the person's, kept no longer than it takes to read it (404 after)", r.status == 404,
       r.status)
    key = f"ask:{spoken.get('seq')}"
    r = await post("/agent/v1/conversation-turn", headers=bearer(), json={"key": key, "profile": "guest",
                                                                          "heard": "Is the pool pump on?"})
    ck("the words heard are refused for another profile's line (400)", r.status == 400, r.status)
    r = await post("/agent/v1/conversation-turn", headers=bearer(), json={"key": key, "profile": "owner",
                                                                          "heard": "  Is the pool pump on?  "})
    status, body = await jget("/vesta-conversation", cookie("owner"))
    line = next((t for t in body["turns"] if t["key"] == key), {})
    ck("the words the Agent heard become the person's question in the thread, still a spoken one",
       r.status == 200 and line.get("text") == "Is the pool pump on?" and line.get("voice") is True
       and line.get("from") == "person", (r.status, line))
    ck("  ...the question's own time kept: the page orders the thread by it (feed.byTime), never by the new number",
       line.get("at") == spoken.get("at"), (line, spoken))
    ck("  ...written once even when two writes come together: the second, merged under the store's lock, changes nothing",
       proxy._with_heard([{**line}], {**line, "text": "Something else", "seq": 99}) == [line])
    r = await post("/agent/v1/conversation-turn", headers=bearer(), json={"key": key, "profile": "owner",
                                                                          "heard": "Something else"})
    typed = next(t for t in body["turns"] if t["from"] == "person" and not t.get("voice"))
    r2 = await post("/agent/v1/conversation-turn", headers=bearer(), json={"key": typed["key"], "profile": "owner",
                                                                           "heard": "Something else"})
    ck("  ...once, and never over a typed question: the person's words are the person's (400, 400)",
       r.status == 400 and r2.status == 400, (r.status, r2.status))

    sound = proxy._recording_line("heldMs=3120;openMs=3001;rate=48000;micRate=24000;blocks=70;missing=2;peakDb=-13",
                                  said, "owner")
    ck("what the page measured of a spoken question is one log line beside the sound that came",
       sound == "[proxy] a spoken question (owner): 1.0s of sound; held 3.1s, microphone open 3.0s; page 48000 Hz, "
                "microphone 24000 Hz; 2 of 72 blocks missing; loudest -13 dB", sound)
    import contextlib
    import io
    printed = io.StringIO()
    with contextlib.redirect_stdout(printed):
        await post("/vesta-ask", headers={**cookie("owner"), "Content-Type": "audio/wav",
                                          "X-Recording": "heldMs=1500;openMs=1400;rate=48000;micRate=48000;"
                                                         "blocks=40;missing=0;peakDb=-20"}, data=said)
    ck("  ...written by the door a spoken question comes through, from the page's X-Recording",
       "held 1.5s, microphone open 1.4s; page 48000 Hz, microphone 48000 Hz; 0 of 40 blocks" in printed.getvalue(),
       printed.getvalue())
    ck("  ...a page that measured nothing, or sent anything else, gives the sound alone",
       all(proxy._recording_line(h, said, "owner").endswith("1.0s of sound (the page measured nothing)")
           for h in (None, "", "heldMs=1", "x=1;y=2" * 40, "heldMs=1;rm -rf /")), sound)

    # ── An answer said aloud (ticket 24 of "One inbox") ─────────────────────────────────────────────────────────────
    print("\n  an answer said aloud:")
    reset_lockout()
    mp3 = b"ID3\x04\x00" + b"\x00" * 400
    r = await post("/agent/v1/speech", headers={**bearer(), "Content-Type": "audio/mpeg"}, data=mp3)
    sound = (await r.json()).get("name") if r.status == 200 else None
    ck("the Agent's sound of an answer is kept, under a name of the add-on's", isinstance(sound, str)
       and proxy.SPEECH_RE.match(sound) is not None and (TMP / "data" / proxy.SPEECH_DIR / sound).read_bytes() == mp3,
       (r.status, sound))
    for name, kind, bad in (("of a type the agreement does not name", "audio/ogg", b"OggS" + b"\x00" * 40),
                            ("that is not the type it says", "audio/mpeg", b"RIFF" + b"\x00" * 40),
                            ("empty", "audio/wav", b"")):
        r = await post("/agent/v1/speech", headers={**bearer(), "Content-Type": kind}, data=bad)
        ck(f"  ...a sound {name} is refused (400)", r.status == 400, r.status)
    r = await post("/agent/v1/speech", headers={**bearer(), "Content-Type": "audio/mpeg"},
                   data=mp3 + b"\x00" * voice["answerBytes"])
    ck("  ...one past the agreement's answerBytes is refused (413)", r.status == 413, r.status)
    reset_lockout()
    r = await post("/agent/v1/speech", headers={**cookie("owner"), "Content-Type": "audio/mpeg"}, data=mp3)
    ck("  ...the door is the Agent's only: a signed-in owner's cookie is 401", r.status == 401, r.status)
    reset_lockout()
    r = await post("/agent/v1/conversation-turn", headers=bearer(), json={
        "key": "turn:aloud", "profile": "owner", "text": "The pool pump is on.", "speech": sound})
    status, body = await jget("/vesta-conversation", cookie("owner"))
    answer = next((t for t in body["turns"] if t["key"] == "turn:aloud"), {})
    ck("the answer's turn names its sound", r.status == 200 and answer.get("speech") == sound, (r.status, answer))
    r = await get(f"/vesta-speech/{sound}", headers=cookie("owner"))
    ck("  ...which the profile it answered hears, as it was made", r.status == 200 and await r.read() == mp3
       and r.content_type == "audio/mpeg", r.status)
    r = await get(f"/vesta-speech/{sound}", headers=cookie("guest"))
    r2 = await get(f"/vesta-speech/{'0' * 32}.mp3", headers=cookie("owner"))
    ck("  ...never another profile (a guest never hears the owner's answers), nor a sound no turn names (404, 404)",
       r.status == 404 and r2.status == 404, (r.status, r2.status))
    r = await post("/agent/v1/conversation-turn", headers=bearer(), json={
        "key": "turn:aloud-only", "profile": "owner", "speech": sound})
    r2 = await post("/agent/v1/conversation-turn", headers=bearer(), json={
        "key": "turn:aloud-bad", "profile": "owner", "text": "x", "speech": "../vesta-asks.json"})
    status, body = await jget("/vesta-conversation", cookie("owner"))
    bad = next((t for t in body["turns"] if t["key"] == "turn:aloud-bad"), {})
    ck("  ...a sound is never a turn on its own (400), and a name not the add-on's is not kept",
       r.status == 400 and r2.status == 200 and "speech" not in bad, (r.status, bad))
    orphan = TMP / "data" / proxy.SPEECH_DIR / ("1" * 32 + ".mp3")
    orphan.write_bytes(mp3)
    os.utime(orphan, (time.time() - proxy.SPEECH_GRACE_S - 5,) * 2)
    young = TMP / "data" / proxy.SPEECH_DIR / ("2" * 32 + ".mp3")
    young.write_bytes(mp3)
    await post("/agent/v1/conversation-turn", headers=bearer(), json={"key": "turn:sweep", "profile": "owner", "text": "x"})
    ck("a sound no turn names is swept at the next write; one just uploaded (its turn on the way) and a named one stay",
       not orphan.exists() and young.exists() and (TMP / "data" / proxy.SPEECH_DIR / sound).exists(),
       sorted(p.name for p in (TMP / "data" / proxy.SPEECH_DIR).iterdir()))

    # ── VESTA's buttons pressed on a tablet (ticket 22 of "One inbox") ───────────────────────────────────────────────
    print("\n  VESTA's buttons pressed on a tablet:")
    reset_lockout()
    asks.unlink(missing_ok=True)
    await post("/agent/v1/heartbeat", headers=bearer())
    await post("/agent/v1/vesta-message", headers=bearer(), json={
        "key": "thread:ap1", "title": "Approval request", "body": "Turn on the pool light?",
        "buttons": [{"label": "Approve", "kind": "a", "id": "ap1:y"}, {"label": "Refuse", "kind": "a", "id": "ap1:n"}]})
    await post("/agent/v1/vesta-message", headers=bearer(), json={
        "key": "incident:77", "title": "#77-P2 (new)", "body": "Door open",
        "buttons": [{"label": "Done", "kind": "i", "id": "77:done", "closes": True},
                    {"label": "Need help", "kind": "i", "id": "77:need_help"}]})
    status, body = await jget("/vesta-messages", cookie("owner"))
    card = next(m for m in body["messages"] if m["key"] == "incident:77")
    ck("an alert's buttons are kept as label, kind and id only (an older Agent's `closes` flag dropped: the tablet draws "
       "Done · Need help wherever the alert shows, owner 2026-10-29)",
       card["buttons"] == [{"label": "Done", "kind": "i", "id": "77:done"},
                           {"label": "Need help", "kind": "i", "id": "77:need_help"}], card["buttons"])
    r = await post("/vesta-press", json={"key": "thread:ap1", "command": "a:ap1:y"})
    ck("no session: refused", r.status == 401, r.status)
    r = await post("/vesta-press", headers=cookie("guest"), json={"key": "thread:ap1", "command": "a:ap1:y"})
    ck("  ...a guest's press of a button that acts is refused (403): answers only", r.status == 403, r.status)
    r = await post("/vesta-press", headers=cookie("owner"), json={"key": "thread:ap1", "command": "a:ap1:x"})
    ck("  ...a button the record does not offer is refused (409)", r.status == 409, r.status)
    r = await post("/vesta-press", headers=cookie("owner"), json={"key": "thread:ap1", "command": "a:ap1:y", "profile": "x"})
    ck("  ...a press naming more than its key and command is refused (400)", r.status == 400, r.status)
    r = await post("/vesta-press", headers=cookie("owner"), json={"key": "thread:ap1", "command": "a:ap1:y"})
    pressed = await r.json()
    status, body = await jget("/agent/v1/inbox", bearer())
    ck("an owner's press is kept for the Agent, stamped owner, with the record and the button, and answered its number",
       r.status == 200 and [(a["profile"], a.get("press")) for a in body["asks"]]
       == [("owner", {"key": "thread:ap1", "kind": "a", "id": "ap1:y"})] and pressed["press"] == body["asks"][0]["seq"],
       (pressed, body))
    await post("/agent/v1/conversation-turn", headers=bearer(), json={
        "key": "turn:9", "profile": "guest", "text": "Stopped at the limit.",
        "buttons": [{"label": "Continue", "kind": "c", "id": "k1"}]})
    r = await post("/vesta-press", headers=cookie("guest"), json={"key": "turn:9", "command": "c:k1"})
    r2 = await post("/vesta-press", headers=cookie("owner"), json={"key": "turn:9", "command": "c:k1"})
    ck("a button of a guest's own answer that does not act: pressed by that guest, by no other profile (409)",
       r.status == 200 and r2.status == 409, (r.status, r2.status))
    await post("/agent/v1/conversation-turn", headers=bearer(), json={"key": "press:1", "profile": "owner",
                                                                      "text": "Approved.", "answers": 1})
    await post("/agent/v1/conversation-turn", headers=bearer(), json={"key": "typing:owner", "profile": "owner",
                                                                      "typing": True})
    status, body = await jget("/vesta-conversation", cookie("owner"))
    ck("VESTA answering (its \"typing…\") is kept for the profile's tablet", any(
        t["key"] == "typing:owner" and t.get("typing") is True for t in body["turns"]), body)
    told = next(t for t in body["turns"] if t["key"] == "press:1")
    ck("  ...a press's short answer comes back in the presser's conversation, naming the press", told.get("answers") == 1,
       told)

    # ── A card's press wakes VESTA at once (architecture review round 6, 2026-10-30) ───────────────────────────────
    print("\n  a person's step on a fault wakes VESTA at once:")
    asks.unlink(missing_ok=True)
    woke = proxy.AGENT_CONTRACT_TABLE["conversation"]["recordsChanged"]
    fault = {"id": "t9", "title": "Pool pump: Unavailable", "status": "open", "openedAt": "2026-10-30T09:00:00Z",
             "photoIds": [], "updates": [{"at": "2026-10-30T09:00:00Z", "status": "open", "by": "Owner", "photoIds": []}]}
    (TMP / "data" / "fm-data.json").write_text(json.dumps({"schedules": [], "completions": [], "costs": [],
                                                            "tickets": [fault], "savedDocuments": []}))

    async def person_writes(step=None, **change):
        _, doc = await jget("/fm-data", cookie("owner"))
        t = next(x for x in doc["data"]["tickets"] if x["id"] == "t9")
        t.update(change)
        if step:
            t["updates"] = [*t.get("updates", []), {"at": "2026-10-30T09:20:00Z", "photoIds": [], "by": "Owner", **step}]
        r = await put("/fm-data", headers=cookie("owner"), json={"data": doc["data"], "rev": doc["rev"]})
        return r.status

    async def woken():
        _, body = await jget("/agent/v1/inbox", bearer())
        return [a for a in body["asks"] if "profile" not in a]

    status = await person_writes({"status": "open", "kind": "help"})
    got = await woken()
    ck("Need help pressed on a card: the inbox holds the agreement's records-changed item, with no profile",
       status == 200 and len(got) == 1 and {k: v for k, v in got[0].items() if k not in ("seq", "at")} == woke
       and woke == {"records": "changed"}, (status, got))
    first = got[0]["seq"] if got else None
    status = await person_writes({"status": "in_progress"}, status="in_progress")
    got = await woken()
    ck("  ...a second press soon after: still ONE such item, the newer one (one read of the records for both)",
       status == 200 and len(got) == 1 and got[0]["seq"] > first, (status, got))
    last = got[0]["seq"] if got else None
    status = await person_writes(title="Pool pump: not running")
    status2 = await person_writes({"status": "in_progress", "kind": "noted", "note": "x"})
    ck("  ...a title edit, or a step VESTA does not act on, wakes nothing",
       (status, status2) == (200, 200) and [a["seq"] for a in await woken()] == [last], await woken())
    _, doc = await jget("/agent/v1/fm-data", bearer())
    t = next(x for x in doc["data"]["tickets"] if x["id"] == "t9")
    t["status"], t["resolvedAt"], t["updates"] = "resolved", "2026-10-30T09:30:00Z", [*t["updates"], {"at": "2026-10-30T09:30:00Z", "status": "resolved",
                                                             "kind": "cleared", "photoIds": []}]
    r = await put("/agent/v1/fm-data", headers=bearer(), json={"data": doc["data"], "rev": doc["rev"]})
    ck("  ...the Agent's own write never wakes it again", r.status == 200 and [a["seq"] for a in await woken()] == [last],
       (r.status, await r.text(), await woken()))
    ck("  ...each step the Agent acts on wakes it: Done, Close, Reopen, Open Ticket, Need help; a guest's report does not",
       [proxy._fm_wakes_agent({"tickets": [fault]}, {"tickets": [{**fault, "updates": [*fault["updates"], u]}]}) for u in (
           {"status": "resolved"}, {"status": "resolved", "kind": "cleared"}, {"status": "open", "kind": "reopened"},
           {"status": "in_progress"}, {"status": "open", "kind": "help"}, {"status": "open", "kind": "noted"},
           {"status": "open", "kind": "retitled"})] == [True, True, True, True, True, False, False]
       and not proxy._fm_wakes_agent({"tickets": []}, {"tickets": [fault]})
       and proxy._fm_wakes_agent({"tickets": []}, {"tickets": [{**fault, "updates": [*fault["updates"],
                                                                                    {"status": "open", "kind": "help"}]}]}))
    # the Agent's read of the records: the file read once per change, each answer the text written from the file alone
    settled_s, proxy.STORE_SETTLED_S = proxy.STORE_SETTLED_S, 0.2
    read_was, reads = proxy.FM_DATA.read_status, []
    proxy.FM_DATA.read_status = lambda: (reads.append(1), read_was())[1]
    await asyncio.sleep(0.3)

    async def agent_reads(**headers):
        r = await client.get("/agent/v1/fm-data", headers=bearer() | headers)
        return await r.text()
    fm_file = TMP / "data" / "fm-data.json"
    whole = json.dumps({"data": proxy._fm_expire(json.loads(fm_file.read_text())), "rev": str(fm_file.stat().st_mtime_ns)})
    tag = hashlib.sha256(whole.encode()).hexdigest()[:32]
    texts = [await agent_reads(), await agent_reads(), await agent_reads(**{proxy.HELD_HEADER: ""}),
             await agent_reads(**{proxy.HELD_HEADER: tag}), await client.get("/fm-data", headers=cookie("owner")),
             await agent_reads(**{proxy.HELD_HEADER: tag})]
    unchanged = json.dumps({"unchanged": True, "rev": str(fm_file.stat().st_mtime_ns), "tag": tag})
    ck("the Agent's reads of the records, once the file is settled: the file read once, the same text as written from it",
       len(reads) == 1 and texts[:2] == [whole, whole] and texts[2] == f'{whole[:-1]}, "tag": "{tag}"}}', (len(reads), texts[0][:80]))
    ck("  ...and unchanged for the tag it holds, word for word, a page's read in between or not",
       texts[3] == unchanged and texts[5] == unchanged, texts[3])
    r = await put("/agent/v1/fm-data", headers=bearer(), json={"data": json.loads(whole)["data"], "rev": json.loads(whole)["rev"]})
    after_save = json.loads(await agent_reads(**{proxy.HELD_HEADER: tag}))
    ck("  ...its own save since: the very next read is the record at the new revision",
       r.status == 200 and after_save.get("rev") == (await r.json())["rev"] != json.loads(whole)["rev"], after_save.get("rev"))
    proxy.STORE_SETTLED_S, proxy.FM_DATA.read_status = settled_s, read_was
    step = lambda n, **more: {"at": f"2026-10-30T09:{n:02d}:00Z", "status": "open", "note": f"n{n}", **more}  # noqa: E731
    many = {"tickets": [{"id": f"f{i}", "updates": [step(1), step(2), step(2)]} for i in range(40)] + [{"id": "bare"}]}
    def saved(**changed):
        return {"tickets": [{**t, **({"updates": changed[t["id"]]} if t["id"] in changed else {})} for t in many["tickets"]]}
    added = proxy._fm_steps_added
    ck("the steps a save added, among faults it left as they were: none for a save that changed nothing",
       added(many, saved()) == [] and added(many, json.loads(json.dumps(many))) == [])
    ck("  ...the one step added to one fault, and to a fault that had none",
       added(many, saved(f7=[step(1), step(2), step(2), step(3, kind="help")])) == [step(3, kind="help")]
       and added(many, saved(bare=[step(5)])) == [step(5)])
    ck("  ...a step written a second time is one added; the same steps in another order, or fewer, are none",
       added(many, saved(f3=[step(1), step(2), step(2), step(2)])) == [step(2)]
       and added(many, saved(f3=[step(2), step(1), step(2)])) == [] and added(many, saved(f3=[step(1)])) == [])
    ck("  ...a step changed is one added, and a new fault's steps are all added",
       added(many, saved(f9=[step(1), step(2), step(2, note="edited")])) == [step(2, note="edited")]
       and added(many, {"tickets": [*many["tickets"], {"id": "new", "updates": [step(8), step(9)]}]}) == [step(8), step(9)])

    # ── the address people reach VESTA UI at (owner, 2026-12-07: the Agent's "#288-P1" link) ──
    print("\n  the public address, learnt from a signed-in browser through Cloudflare:")
    of = proxy._public_origin_of
    cf = {"Cf-Ray": "8a1b2c3d4e5f-SIN", "Cf-Connecting-Ip": "203.0.113.9", "X-Forwarded-Proto": "https", "Host": "villa.localhost"}
    ck("its origin: the scheme X-Forwarded-Proto says, the host X-Forwarded-Host, else Host; the default port dropped",
       [of(cf), of({**cf, "X-Forwarded-Host": "vesta.localhost"}), of({**cf, "Host": "villa.localhost:443"}),
        of({**cf, "X-Forwarded-Proto": "http", "Host": "villa.localhost:8080"}), of({**cf, "Cf-Ray": "", "Host": "Villa.Localhost"})]
       == ["https://villa.localhost", "https://vesta.localhost", "https://villa.localhost", "http://villa.localhost:8080",
           "https://villa.localhost"])
    ck("  ...none without Cloudflare's marks, through Ingress, for a bare IP or a LAN name, nor a host with a path or no scheme",
       [of({k: v for k, v in cf.items() if not k.startswith("Cf-")}), of({**cf, "X-VK-Ingress": "1"}), of({**cf, "Host": "192.168.1.20:8099"}),
        of({**cf, "Host": "homeassistant"}), of({**cf, "Host": "evil.localhost/x"}), of({**cf, "X-Forwarded-Proto": ""})] == [None] * 6)
    status, body = await jget("/agent/public-origin", bearer())
    ck("the Agent asks it with its token: null before any browser said it", (status, body) == (200, {"origin": None}), (status, body))
    await get("/vesta-conversation", headers=cf)
    status, body = await jget("/agent/public-origin", bearer())
    ck("  ...a request with no session names nothing (its headers are anyone's words)", body == {"origin": None}, body)
    for other in ("guest", "ops"):
        await get("/vesta-conversation", headers={**cf, "X-Forwarded-Host": "elsewhere.localhost", **cookie(other)})
    status, body = await jget("/agent/public-origin", bearer())
    ck("  ...nor does a Guest's or a Facility Manager's session, whatever its headers say", body == {"origin": None}, body)
    await get("/vesta-conversation", headers={**cf, **cookie("owner")})
    status, body = await jget("/agent/public-origin", bearer())
    ck("  ...the Owner's request through Cloudflare names it", body == {"origin": "https://villa.localhost"}, body)
    for other in ("guest", "ops"):
        await get("/vesta-conversation", headers={**cf, "X-Forwarded-Host": "elsewhere.localhost", **cookie(other)})
    status, body = await jget("/agent/public-origin", bearer())
    ck("  ...and no other profile can change it afterwards", body == {"origin": "https://villa.localhost"}, body)
    await get("/vesta-conversation", headers={**INGRESS, **cookie("owner"), "Host": "homeassistant.local:8123"})
    await get("/vesta-conversation", headers={**cookie("owner"), "Host": "192.168.1.20:8099"})
    status, body = await jget("/agent/public-origin", bearer())
    ck("  ...Ingress and the LAN change nothing; it is kept on disk across a restart",
       body == {"origin": "https://villa.localhost"}
       and json.loads((TMP / "data" / "public-origin.json").read_text())["origin"] == "https://villa.localhost", body)
    status, _ = await jget("/agent/public-origin", {**cookie("owner"), **INGRESS})
    status2, _ = await jget("/agent/public-origin", bearer("wrong-token-000000000000000000"))
    reset_lockout()
    ck("  ...the Agent's door alone: a session or Ingress gets 401, a wrong token 401", (status, status2) == (401, 401), (status, status2))

    agent(enabled="false", token=TOKEN)
    r = await post("/agent/v1/conversation-turn", headers=bearer(), json={"key": "t", "profile": "guest", "text": "x"})
    r2 = await get("/agent/v1/inbox", headers=bearer())
    ck("with the Agent switched off the inbox and the turn door are 404", r.status == 404 and r2.status == 404,
       (r.status, r2.status))
    r = await post("/agent/v1/vesta-message", headers=bearer(), json=sent)
    ck("with the Agent switched off the door is 404, as every /agent/v1 route", r.status == 404, r.status)
    agent(enabled="true", token=TOKEN)

    await client.close()
    await sup.close()
    print()
    print("✅ the VESTA Agent interface holds" if FAIL == 0 else f"❌ {FAIL} agent-interface check(s) FAILED")


try:
    asyncio.run(main())
except Exception as exc:  # a crash mid-run is a failure, never a quiet stop
    FAIL += 1
    print(f"    FAIL  the run stopped early: {type(exc).__name__}: {exc}")
finally:
    shutil.rmtree(TMP, ignore_errors=True)
sys.exit(1 if FAIL else 0)
