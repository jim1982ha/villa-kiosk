#!/usr/bin/env python3
"""The app's own store doors — /device-config and /fm-data — over real HTTP.

⚠️ THESE WERE PINNED ONLY BY SOURCE TEXT. The security suite asserted that the
factory's source contained "expected_rev" and "async with lock"; nothing ever
sent a stale revision, a corrupt file or two racing writes at the doors the
kiosk actually uses. Served here by `build_app(data_dir=<a temp dir>)`, the
function main() serves, so a door that is unrouted or routed wrong fails too.

Run: python3 tests/store-doors.py   (also part of `npm run test:proxy`)
"""
from __future__ import annotations

import asyncio
import base64
import gzip
import importlib.util
import json
import os
import shutil
import sys
import tempfile
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

try:
    from aiohttp.test_utils import TestClient, TestServer
except ModuleNotFoundError:
    print("  FAIL  aiohttp is not installed — `python3 -m pip install -r proxy-requirements.txt`")
    sys.exit(1)

ROOT = Path(__file__).resolve().parent.parent
PROXY = ROOT / "rootfs" / "usr" / "bin" / "supervisor-proxy.py"
TMP = Path(tempfile.mkdtemp(prefix="vk-stores-"))
DATA = TMP / "data"
DATA.mkdir()
(DATA / "options.json").write_text(json.dumps({"owner_pin": "1234"}))

_spec = importlib.util.spec_from_file_location("vk_store_proxy", PROXY)
proxy = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(proxy)

FAIL = 0


def ck(name: str, ok: bool, detail: object = "") -> None:
    global FAIL
    print(f"    {'PASS' if ok else 'FAIL'}  {name}")
    if not ok:
        FAIL += 1
        if detail != "":
            print(f"          got: {detail}")


def cookie(role: str) -> dict:
    return {"Cookie": f"{proxy.SESSION_COOKIE}={proxy._make_session_token(role)}"}


def on_disk(name: str):
    return json.loads((DATA / name).read_text())


async def main() -> None:
    client = TestClient(TestServer(proxy.build_app(data_dir=str(DATA))))
    await client.start_server()
    owner, guest, ops = cookie("owner"), cookie("guest"), cookie("ops")

    async def call(method, path, headers, body=None):
        r = await client.request(method, path, headers=headers, json=body)
        return r.status, (await r.json() if r.content_type == "application/json" else None)

    # ── /device-config: the owner's shared settings ──────────────────────
    print("  /device-config:")
    status, body = await call("GET", "/device-config", guest)
    ck("never written: any session reads an empty document and a string rev",
       status == 200 and body == {"config": {}, "rev": "0"}, (status, body))
    status, _ = await call("PUT", "/device-config", guest, {"config": {"a": 1}})
    ck("a guest may not write it: 403", status == 403, status)
    status, body = await call("PUT", "/device-config", owner, {"config": {"a": 1}})
    rev1 = (body or {}).get("rev")
    ck("the owner writes it: 200 and the new rev", status == 200 and isinstance(rev1, str)
       and rev1 != "0" and on_disk("device-config.json") == {"a": 1}, (status, body))
    status, body = await call("GET", "/device-config", guest)
    ck("  ...and every session reads that document at that rev",
       body == {"config": {"a": 1}, "rev": rev1}, body)
    status, body = await call("PUT", "/device-config", owner, {"config": {"a": 2}, "rev": rev1})
    rev2 = (body or {}).get("rev")
    ck("a write naming the current rev lands", status == 200 and rev2 != rev1, (status, body))
    status, body = await call("PUT", "/device-config", owner, {"config": {"a": 3}, "rev": rev1})
    ck("a write naming a STALE rev: 409 with the current document and rev, nothing written",
       status == 409 and body == {"error": "conflict", "config": {"a": 2}, "rev": rev2}
       and on_disk("device-config.json") == {"a": 2}, (status, body))
    status, _ = await call("PUT", "/device-config", owner, {"config": [1, 2]})
    ck("the wrong top-level type: 400", status == 400, status)
    status, _ = await call("PUT", "/device-config", owner,
                           {"config": {"x": "y" * (proxy.DEVICE_CONFIG_MAX_BYTES + 1)}})
    ck("past the byte cap: 413, nothing written", status == 413
       and on_disk("device-config.json") == {"a": 2}, status)
    (DATA / "device-config.json").write_text("{not json")
    status, body = await call("PUT", "/device-config", owner, {"config": {"a": 9}})
    ck("a CORRUPT file refuses the write (409) and stays on disk to recover",
       status == 409 and (DATA / "device-config.json").read_text() == "{not json", (status, body))
    status, body = await call("GET", "/device-config", guest)
    ck("  ...while the GET degrades to empty, so a client can still render",
       status == 200 and body["config"] == {}, (status, body))
    (DATA / "device-config.json").unlink()

    # Two writes on ONE rev, sent together: the lock makes exactly one win.
    _, body = await call("PUT", "/device-config", owner, {"config": {"n": 0}})
    base = body["rev"]
    results = await asyncio.gather(*(
        call("PUT", "/device-config", owner, {"config": {"n": i}, "rev": base}) for i in (1, 2)))
    ck("two writes naming the same rev at once: exactly one lands",
       sorted(s for s, _ in results) == [200, 409], [s for s, _ in results])

    # ── /fm-data: the Facility record ────────────────────────────────────
    print("\n  /fm-data:")
    record = {"schedules": [], "completions": [], "costs": [], "savedDocuments": [],
              "tickets": [{"id": "t1", "status": "open", "reportedBy": "owner"}]}
    (DATA / "fm-data.json").write_text(json.dumps(record))
    status, body = await call("GET", "/fm-data", guest)
    ck("a guest reads an EMPTY record, with the real rev",
       status == 200 and body["data"]["tickets"] == [] and body["rev"] != "0", (status, body))
    guest_rev = body["rev"]
    report = {"id": "g1", "status": "open", "reportedBy": "guest", "title": "AC drips"}
    status, body = await call("PUT", "/fm-data", guest,
                              {"data": {**body["data"], "tickets": [report]}, "rev": guest_rev})
    ck("a guest's fault report is filed onto the REAL record, which keeps its tickets",
       status == 200 and [t["id"] for t in on_disk("fm-data.json")["tickets"]] == ["t1", "g1"],
       (status, body))
    status, body = await call("PUT", "/fm-data", guest, {"data": {
        "tickets": [{**report, "id": "g2", "status": "resolved"}]}})
    ck("  ...but not a pre-resolved one: 403", status == 403, (status, body))
    status, body = await call("PUT", "/fm-data", guest,
                              {"data": {"tickets": [{**report, "id": "g3"}]}, "rev": guest_rev})
    ck("a guest's STALE write gets the empty view back in its 409, not the record",
       status == 409 and body["data"]["tickets"] == [] and body["rev"] != guest_rev, (status, body))
    status, body = await call("GET", "/fm-data", ops)
    ck("a facility manager reads the whole record", len(body["data"]["tickets"]) == 2, body)
    status, body = await call("PUT", "/fm-data", ops, {"data": {**body["data"], "tickets": []},
                                                       "rev": body["rev"]})
    ck("deleting evidence without the superadmin code: 403, nothing deleted",
       status == 403 and len(on_disk("fm-data.json")["tickets"]) == 2, (status, body))

    # The app's door and the agent's door open ONE store, so they share ONE lock.
    options = on_disk("options.json")
    options["agent_enabled"] = True
    options["vesta_agent"] = {"token": "agent-token-for-tests-0123456789"}
    (DATA / "options.json").write_text(json.dumps(options))
    _, body = await call("GET", "/fm-data", ops)
    shared_rev, doc = body["rev"], body["data"]
    agent = {"Authorization": "Bearer agent-token-for-tests-0123456789", "X-VK-Peer": "10.0.0.9"}
    extra = {"id": "a1", "status": "open", "reportedBy": "owner"}
    results = await asyncio.gather(
        call("PUT", "/fm-data", ops, {"data": {**doc, "tickets": doc["tickets"] + [
            {"id": "o1", "status": "open", "reportedBy": "owner"}]}, "rev": shared_rev}),
        call("PUT", "/agent/v1/fm-data", agent, {"data": {**doc, "tickets": doc["tickets"] + [extra]},
                                                 "rev": shared_rev}))
    ck("the app and the agent writing on one rev at once: exactly one lands",
       sorted(s for s, _ in results) == [200, 409], results)

    # owner, 2026-12-16: the record stopped saving at 1.05 MB (aiohttp's own 1 MiB body cap), its own cap 4 MB
    _, body = await call("GET", "/agent/v1/fm-data", agent)
    # ...made of faults each under one record's own cap (FM_RECORD_MAX_BYTES)
    big = [{"id": f"a2-{i}", "status": "open", "reportedBy": "owner", "description": "x" * 100_000} for i in range(20)]
    status, _ = await call("PUT", "/agent/v1/fm-data", agent,
                           {"data": {**body["data"], "tickets": body["data"]["tickets"] + big}, "rev": body["rev"]})
    ck("a 2 MB record, under its 4 MB cap, is saved", status == 200
       and sum(t["id"].startswith("a2-") for t in on_disk("fm-data.json")["tickets"]) == 20, status)

    # ── retention: a closed fault leaves by itself (owner, 2026-10-14) ───
    print("\n  closed-fault retention:")
    import time as _t
    def ago(days):
        return _t.strftime("%Y-%m-%dT%H:%M:%SZ", _t.gmtime(_t.time() - days * 86400))
    def closed(rid, days, kind=None):
        step = {"at": ago(days), "status": "resolved", "photoIds": []}
        if kind:
            step["kind"] = kind
        return {"id": rid, "status": "resolved", "reportedBy": "owner", "openedAt": ago(days + 1),
                "resolvedAt": ago(days), "photoIds": [], "updates": [step]}
    kept_ids = ["open1", "cleared89", "fixed100", "fixed364"]
    aged = {"schedules": [], "completions": [], "costs": [], "savedDocuments": [], "tickets": [
        {"id": "open1", "status": "open", "reportedBy": "owner"},
        closed("cleared89", 89, "cleared"), closed("cleared91", 91, "cleared"),
        closed("fixed100", 100), closed("fixed364", 364), closed("fixed366", 366),
        {**closed("old300", 300), "updates": []},
    ]}
    aged["tickets"][-1]["resolvedAt"] = ago(366)
    (DATA / "fm-data.json").write_text(json.dumps(aged))
    status, body = await call("GET", "/fm-data", ops)
    ck("the GET leaves out a no-action close past 90 days and a repair past the evidence window (365)",
       [t["id"] for t in body["data"]["tickets"]] == kept_ids, [t["id"] for t in body["data"]["tickets"]])
    ck("  ...and says so beside the record: the two windows the app names its figures by",
       body.get("retention") == {"clearedDays": 90, "repairedDays": 365, "recordsDays": 365} and "retention" not in body["data"], body.get("retention"))
    status, body2 = await call("GET", "/agent/v1/fm-data", agent)
    ck("  ...and so does the agent's GET", [t["id"] for t in body2["data"]["tickets"]] == kept_ids, body2)
    status, put = await call("PUT", "/fm-data", ops, {"data": aged, "rev": body["rev"]})
    ck("a write from a stale copy that still holds them: 200, no superadmin code, and they stay gone",
       status == 200 and [t["id"] for t in on_disk("fm-data.json")["tickets"]] == kept_ids,
       (status, put, [t["id"] for t in on_disk("fm-data.json")["tickets"]]))
    status, put = await call("PUT", "/agent/v1/fm-data", agent, {"data": body2["data"], "rev": put["rev"]})
    ck("the agent writing its copy back is not a delete it may not make", status == 200, (status, put))
    # the owner's "keep for ever" in Advanced Settings (2.496.454: a shared setting, no longer an add-on option)
    (DATA / "device-config.json").write_text(json.dumps({"recordsKeptDays": 0}))
    (DATA / "fm-data.json").write_text(json.dumps(aged))
    status, body = await call("GET", "/fm-data", ops)
    ck("evidence window 0: repairs are kept for ever, no-action closes still leave",
       [t["id"] for t in body["data"]["tickets"]] == ["open1", "cleared89", "fixed100", "fixed364", "fixed366", "old300"],
       [t["id"] for t in body["data"]["tickets"]])
    ck("  ...and the published window says it: repairs 0 (for ever)", body.get("retention") == {"clearedDays": 90, "repairedDays": 0, "recordsDays": 0},
       body.get("retention"))

    # ── /announcements: the villa's announcements, kept by the add-on (2.496.557, 2026-10-28) ──────────────────────
    # Driven through the add-on's own recorder (what its listener calls for each bus event) and read over HTTP.
    print("  /announcements:")
    app = client.server.app
    ev = lambda msg, at=None, et=proxy.ANNOUNCEMENT_EVENT: {
        "event_type": et, "data": {"message": msg}, **({"time_fired": at} if at else {})}
    status, _ = await call("GET", "/announcements", {})
    ck("no session: refused", status == 401, status)
    status, body = await call("GET", "/announcements", guest)
    ck("never written: a guest reads none, last 0", status == 200 and body == {"announcements": [], "last": 0, "first": 1, "kept": []},
       (status, body))
    ck("the event it keeps is named in the one table", proxy.ANNOUNCEMENT_EVENT == proxy.HA_COMMANDS.get("announcement")
       and bool(proxy.ANNOUNCEMENT_EVENT) and proxy.ANNOUNCEMENT_EVENT not in proxy.ALLOWED_EVENT_TYPES)
    await proxy._record_announcement(app, ev("<b>One</b>"))
    await proxy._record_announcement(app, ev("<b>Other</b>", et="telegram_text"))
    await proxy._record_announcement(app, ev("   "))
    status, body = await call("GET", "/announcements", ops)
    ck("an announcement is kept; another event type and an empty text are not",
       [a["message"] for a in body["announcements"]] == ["<b>One</b>"] and body["last"] == 1, body)

    async def later():
        await asyncio.sleep(0.3)
        await proxy._record_announcement(app, ev("<b>Two</b>"))
    t0 = asyncio.get_running_loop().time()
    (status, body), _ = await asyncio.gather(call("GET", "/announcements?after=1", guest), later())
    waited = asyncio.get_running_loop().time() - t0
    ck("a read after the last one waits for the next and answers it at once",
       status == 200 and [a["message"] for a in body["announcements"]] == ["<b>Two</b>"] and body["last"] == 2
       and waited < 5, (status, body, round(waited, 2)))
    proxy.ANNOUNCEMENT_WAIT_S = 0.2
    status, body = await call("GET", "/announcements?after=2", guest)
    ck("  ...and answers none when nothing came", status == 200 and body == {"announcements": [], "last": 2, "first": 1, "kept": [1, 2]}, body)
    proxy.ANNOUNCEMENT_WAIT_S = 5
    t0 = asyncio.get_running_loop().time()
    status, body = await call("GET", "/announcements?after=9", guest)
    waited = asyncio.get_running_loop().time() - t0
    ck("  ...but at once when the page holds more than the store (it started again)", body["announcements"] == []
       and body["last"] == 2 and waited < 2, (body, round(waited, 2)))
    # a page that came back asks what it missed (audit, 2026-12-24): answered at once, the numbers still kept named
    t0 = asyncio.get_running_loop().time()
    status, body = await call("GET", "/announcements?after=2&wait=0", guest)
    waited = asyncio.get_running_loop().time() - t0
    ck("a page that came back and missed nothing is told so at once, with every number still kept",
       status == 200 and body == {"announcements": [], "last": 2, "first": 1, "kept": [1, 2]} and waited < 2,
       (body, round(waited, 2)))
    status, body = await call("GET", "/announcements?after=1&wait=0", guest)
    ck("  ...and one that missed an announcement is given it alone",
       [a["message"] for a in body["announcements"]] == ["<b>Two</b>"] and body["kept"] == [1, 2], body)
    proxy.ANNOUNCEMENT_WAIT_S = 0.2
    status, _ = await call("GET", "/announcements?after=x", guest)
    ck("  ...and refuses an after that is no number", status == 400, status)
    old = "2020-01-01T00:00:00+00:00"
    await proxy._record_announcement(app, ev("<b>Old</b>", at=old))
    status, body = await call("PUT", "/device-config", owner, {"config": {"recordsKeptDays": 30}})
    status, body = await call("GET", "/announcements", guest)
    ck("one older than the records-kept days is no longer kept",
       [a["message"] for a in body["announcements"]] == ["<b>One</b>", "<b>Two</b>"], body)
    await proxy._record_announcement(app, ev("<b>Older</b>", at=old))
    ck("  ...nor written: the store is tidied as each one is kept (review Q 4: the feed's one tidy)",
       "<b>Older</b>" not in [a.get("message") for a in on_disk("announcements.json")], on_disk("announcements.json"))
    status, body = await call("PUT", "/device-config", owner, {"config": {"recordsKeptDays": 0}})
    status, body = await call("GET", "/announcements", guest)
    ck("  ...and it is deleted, not hidden: keeping for ever afterwards does not bring it back",
       "<b>Old</b>" not in [a["message"] for a in body["announcements"]], body)
    await proxy._record_announcement(app, ev("<b>Old</b>", at=old))
    status, body = await call("GET", "/announcements", guest)
    # numbered on from the last number given (4 was the tidied "Older"): never a number a page already holds
    ck("  ...and with records kept for ever, it is", "<b>Old</b>" in [a["message"] for a in body["announcements"]]
       and body["last"] == 5, body)
    (DATA / "announcements.json").write_text("{not json")
    await proxy._record_announcement(app, ev("<b>After</b>"))
    ck("a corrupt store starts again with the next one", on_disk("announcements.json")[0]["message"] == "<b>After</b>",
       (DATA / "announcements.json").read_text()[:80])
    # review Q round 2: what a page holds is what the add-on keeps, and a number is never given twice
    ck("  ...numbered on from the last given, never from 1: an open page takes it as news, not a store started again",
       on_disk("announcements.json")[0]["seq"] == 6, on_disk("announcements.json"))
    (DATA / "announcements.json").write_text("[]")                     # every one tidied away
    await proxy._record_announcement(app, ev("<b>Next</b>"))
    status, body = await call("GET", "/announcements", guest)
    ck("  ...nor when every one was tidied away", [a["seq"] for a in body["announcements"]] == [7] and body["last"] == 7, body)
    ck("each answer says the first number still kept: a page drops what it holds below it", body["first"] == 7, body)
    status, body = await call("GET", "/announcements?after=2&wait=0", guest)
    ck("  ...a page that came back holding only numbers tidied away since is given all that is kept, and its first",
       [a["seq"] for a in body["announcements"]] == [7] and body["first"] == 7 and body["kept"] == [7], body)

    # ── one line per key, with its photos (2.496.558, 2026-10-28; a list of them: "One visit, one story", 2.496.731) ──
    print("  /announcements, one line per key, with its photos:")
    media = TMP / "media"
    (media / "cams").mkdir(parents=True)
    proxy.MEDIA_DIR = str(media)
    (media / "cams" / "ring1.jpg").write_bytes(proxy._JPEG_MAGIC + b"first ring")
    kev = lambda msg, **more: {"event_type": proxy.ANNOUNCEMENT_EVENT, "data": {"message": msg, **more}}
    (DATA / "announcements.json").write_text("[]")
    # a ring's `photos`: one path, no camera named
    await proxy._record_announcement(app, kev("<b>Ring</b>", key="run-1", photos=[{"path": f"{media}/cams/ring1.jpg"}],
                                               buttons=[[["🔓 Unlock", "/unlock_gate"]]]))
    status, body = await call("GET", "/announcements", owner)
    ring = body["announcements"][0]
    ring_photo = (ring.get("photos") or [{}])[0].get("id", "none")
    photo_file = DATA / proxy.ANNOUNCEMENT_PHOTO_DIR / ring_photo
    ck("the ring is kept with its key, its button and a copy of its photo: a list of one, no camera named, the ring's time",
       ring.get("key") == "run-1" and ring.get("buttons") == [[["🔓 Unlock", "/unlock_gate"]]] and "photo" not in ring
       and ring.get("photos") == [{"id": ring_photo, "label": "", "at": ring["at"]}]
       and photo_file.is_file() and photo_file.read_bytes().endswith(b"first ring"), ring)
    (media / "cams" / "ring1.jpg").write_bytes(proxy._JPEG_MAGIC + b"second ring")
    r = await client.get(f"/announcement-photo/{ring_photo}", headers=owner)
    ck("  ...served to the owner as it was when the ring came, even after the file changed",
       r.status == 200 and (await r.read()).endswith(b"first ring") and r.headers.get("Content-Type") == "image/jpeg",
       r.status)
    r = await client.get(f"/announcement-photo/{ring_photo}", headers=guest)
    status, gbody = await call("GET", "/announcements", guest)
    ck("  ...a guest sees it while it is the current notification (owner, 2026-10-28)",
       r.status == 200 and gbody["announcements"][0].get("photos") == ring["photos"], (r.status, gbody))
    await proxy._record_announcement(app, kev("<b>Weekly test</b>"))
    r = await client.get(f"/announcement-photo/{ring_photo}", headers=guest)
    status, gbody = await call("GET", "/announcements", guest)
    ck("  ...but not once another notification came after it: 403, and its list names no photo",
       r.status == 403 and all("photos" not in a and "photo" not in a for a in gbody["announcements"]), (r.status, gbody))
    ck("  ...nor once it is older than the current notification's time, even as the newest",
       proxy._current_photo_names([{**ring, "seq": 9}], proxy._iso_epoch(ring["at"]) + proxy.ANNOUNCEMENT_CURRENT_S + 1) == set()
       and proxy._current_photo_names([{**ring, "seq": 9}], proxy._iso_epoch(ring["at"]) + 1) == {ring_photo})
    ck("  ...as long as the ring holds the screen: a longer full-screen time keeps it current (architecture review 2026-10-30)",
       proxy._current_photo_names([{**ring, "seq": 9}], proxy._iso_epoch(ring["at"]) + 90, 120) == {ring_photo}
       and proxy._current_photo_names([{**ring, "seq": 9}], proxy._iso_epoch(ring["at"]) + 121, 120) == set())
    # each picked announcement its own seconds (owner, 2026-11-03): current for the LONGEST; a config an older Kiosk
    # stored (the titles and one time for all) read in today's shape by the store (_device_config_today), as the page
    # reads its own (config/migrations.ts)
    fs = lambda *secs: [{"title": f"T{i}", "seconds": s} for i, s in enumerate(secs)]
    cfg_file = DATA / "device-config.json"
    kept_cfg = cfg_file.read_text() if cfg_file.exists() else None
    for stored, want in (({"fullScreen": fs(10, 120, 30)}, 120), ({"fullScreen": fs(30)}, 60),
                         ({"fullScreen": fs("x", True, -5)}, 60), ({"fullScreen": "x"}, 60),
                         ({"fullScreen": fs(100000)}, 60), ({"fullScreen": fs(600, 90)}, 600),
                         ({"fullScreen": []}, 60), ({}, 60), ("{not json", 60),
                         ({"fullScreenFor": ["A", "B"], "ringShownForS": 120}, 120),
                         ({"fullScreenFor": ["A", "B"], "ringShownForS": 100000}, 60),
                         ({"fullScreenFor": [], "ringShownForS": 120}, 60),
                         ({"fullScreenFor": ["A"], "ringShownForS": "x"}, 60),
                         ({"fullScreen": fs(90), "fullScreenFor": ["A"], "ringShownForS": 300}, 90)):
        cfg_file.write_text(stored if isinstance(stored, str) else json.dumps(stored))
        ck(f"  ...the villa's full-screen times read from its settings {stored}: current for {want}s",
           proxy._ring_current_s() == want, proxy._ring_current_s())
    was = proxy.DEVICE_CONFIG.read_status
    proxy.DEVICE_CONFIG.read_status = lambda: ({"fullScreenFor": ["A"], "ringShownForS": 300}, True)
    ck("  ...its reader reads today's shape only: the old keys, unmigrated, name no time",
       proxy._villa_setting("fullScreen") == 0, proxy._villa_setting("fullScreen"))
    proxy.DEVICE_CONFIG.read_status = was
    # the settings file is read once per change, not once per ask (2026-12-23: every repaired fault asked for the
    # records' days, each ask read the whole file, and the Agent waited 18 s for an answer)
    reads = []
    def counted():
        reads.append(1)
        return was()
    proxy.DEVICE_CONFIG.read_status = counted
    settled_s, proxy.STORE_SETTLED_S = proxy.STORE_SETTLED_S, 0.2
    cfg_file.write_text(json.dumps({"recordsKeptDays": 30}))
    first = [proxy._evidence_retention_days() for _ in range(3)]
    ck("a settings file changed a moment ago is read at every ask (just under the settling time)",
       first == [30, 30, 30] and len(reads) == 3, (first, len(reads)))
    await asyncio.sleep(0.3)
    del reads[:]
    asked = [proxy._evidence_retention_days() for _ in range(50)] + [proxy._ring_current_s()]
    ck("  ...once settled, fifty asks and another setting's read the file once, with the same answers",
       asked == [30] * 50 + [60] and len(reads) == 1, (asked[:3], len(reads)))
    cfg_file.write_text(json.dumps({"recordsKeptDays": 60}))
    ck("  ...a setting saved since (the same size) is the answer at the very next ask",
       proxy._evidence_retention_days() == 60, proxy._evidence_retention_days())
    await asyncio.sleep(0.3)
    cfg_file.write_text("{not json")
    await asyncio.sleep(0.3)
    ck("  ...and a file that can no longer be read keeps everything, held or not",
       [proxy._evidence_retention_days() for _ in range(3)] == [0, 0, 0], proxy._evidence_retention_days())
    cfg_file.unlink()
    ck("  ...no file: the default, never the last file's answer",
       proxy._evidence_retention_days() == proxy.RECORDS_KEPT_DAYS.default, proxy._evidence_retention_days())
    cfg_file.write_text("{}")
    proxy.STORE_SETTLED_S = settled_s
    proxy.DEVICE_CONFIG.read_status = was
    if kept_cfg is None:
        cfg_file.unlink()
    else:
        cfg_file.write_text(kept_cfg)
    await proxy._record_announcement(app, kev("<b>Opened at 09:03</b>", key="run-1"))
    status, body = await call("GET", "/announcements", owner)
    same = [a for a in body["announcements"] if a.get("key") == "run-1"]
    ck("the rewrite REPLACES the ring (one line), comes as a newer one, has no button, keeps the first photos",
       len(same) == 1 and same[0]["message"] == "<b>Opened at 09:03</b>" and same[0]["seq"] > ring["seq"]
       and "buttons" not in same[0] and same[0].get("photos") == ring["photos"], body)
    await proxy._record_announcement(app, kev("<b>Other</b>"))
    await proxy._record_announcement(app, kev("<b>Other</b>"))
    status, body = await call("GET", "/announcements", owner)
    ck("  ...while two announcements with no key stay two lines",
       [a["message"] for a in body["announcements"]].count("<b>Other</b>") == 2, body)
    # (A photo path outside the media folder, or not a picture: the private security suite.)

    # ── a visit: every camera's photo, labelled, the strongest first, one record rewritten at each step ──────────────
    # ("One visit, one story", owner 2026-11-06: the villa fires its announcement after each step, key "visit:<id>")
    for cam in ("lock", "parking", "entrance", "door", "inside"):
        (media / "cams" / f"{cam}.jpg").write_bytes(proxy._JPEG_MAGIC + f"photo of {cam}".encode())
    shot = lambda cam, label, at: {"path": f"{media}/cams/{cam}.jpg", "label": label, "at": at}
    step3 = [shot("lock", "Entrance lock", "2026-11-06T18:35:40+00:00"), shot("parking", "Parking", "2026-11-06T18:34:10+00:00"),
             shot("entrance", "Entrance left", "2026-11-06T18:34:47+00:00"), shot("door", "Main door", "2026-11-06T18:35:41+00:00")]
    copies_before = set(p.name for p in (DATA / proxy.ANNOUNCEMENT_PHOTO_DIR).iterdir())
    await proxy._record_announcement(app, kev("<b>Visit</b>", key="visit:v1", photos=step3))
    status, body = await call("GET", "/announcements", owner)
    visit = [a for a in body["announcements"] if a.get("key") == "visit:v1"]
    told = visit[0].get("photos", []) if visit else []
    ck("a visit's four photos kept in the villa's order, the main one first, each with its camera and time",
       len(visit) == 1 and [(p["label"], p["at"]) for p in told] == [
           ("Entrance lock", "2026-11-06T18:35:40+00:00"), ("Parking", "2026-11-06T18:34:10+00:00"),
           ("Entrance left", "2026-11-06T18:34:47+00:00"), ("Main door", "2026-11-06T18:35:41+00:00")]
       and [(DATA / proxy.ANNOUNCEMENT_PHOTO_DIR / p["id"]).read_bytes() for p in told]
       == [proxy._JPEG_MAGIC + f"photo of {c}".encode() for c in ("lock", "parking", "entrance", "door")], visit)
    step4 = step3 + [shot("inside", "Living room", "2026-11-06T18:36:50+00:00")]
    await proxy._record_announcement(app, kev("<b>Visit, someone inside</b>", key="visit:v1", photos=step4))
    status, body = await call("GET", "/announcements", owner)
    visit = [a for a in body["announcements"] if a.get("key") == "visit:v1"]
    retold = visit[0].get("photos", []) if visit else []
    copies = set(p.name for p in (DATA / proxy.ANNOUNCEMENT_PHOTO_DIR).iterdir()) - copies_before
    ck("  ...the next step REPLACES it (one line), its five photos, the four earlier ones the same copies (none made twice)",
       len(visit) == 1 and visit[0]["message"] == "<b>Visit, someone inside</b>"
       and [p["id"] for p in retold[:4]] == [p["id"] for p in told] and retold[4]["label"] == "Living room"
       and copies == {p["id"] for p in retold}, (visit, sorted(copies)))
    status, gbody = await call("GET", "/announcements", guest)
    gvisit = [a for a in gbody["announcements"] if a.get("key") == "visit:v1"]
    served = [(await client.get(f"/announcement-photo/{p['id']}", headers=guest)).status for p in retold]
    ck("  ...a guest is told its every photo while it is the current notification, and served each",
       len(gvisit) == 1 and gvisit[0].get("photos") == retold and served == [200] * 5, (gbody, served))
    odd = [shot("door", "Main door", "2026-11-06T18:35:41+00:00"), {"path": "/etc/passwd", "label": "x"}, "x",
           shot("door", "Again", "2026-11-06T18:35:42+00:00"), {**shot("lock", "  Entrance lock  ", "not a time")}]
    srcs = proxy._announcement_photo_sources(kev("<b>V</b>", photos=odd))
    ck("  ...one that is no picture in the media folder is left out, a file named twice kept once, a label trimmed, a "
       "time that is none left empty (the announcement's own then)",
       [(os.path.basename(p["path"]), p["label"], p["at"]) for p in srcs]
       == [("door.jpg", "Main door", "2026-11-06T18:35:41+00:00"), ("lock.jpg", "Entrance lock", "")], srcs)
    many = [{"path": str(media / "cams" / f"m{i}.jpg"), "label": f"C{i}"} for i in range(30)]
    for i in range(30):
        (media / "cams" / f"m{i}.jpg").write_bytes(proxy._JPEG_MAGIC + bytes([i]))
    limit = proxy.VESTA_MESSAGE_LIMITS["photos"]
    ck(f"  ...at most the agreement's {limit}, the first ones", [p["label"] for p in proxy._announcement_photo_sources(
        kev("<b>V</b>", photos=many))] == [f"C{i}" for i in range(limit)])
    flagged = proxy._announcement_photo_sources(kev("<b>V</b>", photos=[{**shot("door", "Main door", "2026-11-06T18:35:41+00:00"),
        "strongest": True}, {**shot("lock", "Entrance lock", "2026-11-06T18:35:40+00:00"), "strongest": "yes"}]))
    kept = proxy._copy_announcement_photos(flagged)
    ck("  ...the strongest step's photo keeps its flag (`strongest: true` only) from the event to the kept record",
       [p.get("strongest") for p in flagged] == [True, None] and [p.get("strongest") for p in kept] == [True, None], kept)
    # ⚠️ Telegram and the tablet show the same photos (owner, 2026-11-08, #154): VESTA's card names a visit's one list,
    # the villa's files by their path, the cameras its siren snapped as the picture itself
    snap = base64.b64encode(proxy._JPEG_MAGIC + b"garden snapshot").decode()
    pushed = proxy._pushed_photos([{**shot("door", "Main door", "2026-11-06T18:35:41+00:00"), "strongest": True},
                                   {"photo": snap, "label": "Garden", "at": "2026-11-06T18:36:00+00:00"},
                                   {"path": "/etc/passwd", "label": "x"}, {"photo": "not a picture", "label": "y"}, "z"])
    taken = proxy._copy_announcement_photos(flagged)
    listed = await proxy._listed_photos({"photos": [{"path": str(media / "cams" / "door.jpg"), "label": "Door"}],
                                         "takes": ["visit:v1"]})
    ck("a VESTA card's own photos: a media file copied, a snapshot kept, anything else left out",
       [(p["label"], p.get("strongest")) for p in pushed] == [("Main door", True), ("Garden", None)]
       and all((DATA / proxy.ANNOUNCEMENT_PHOTO_DIR / p["id"]).is_file() for p in pushed), pushed)
    # ⚠️ one list for a visit (architecture review 2026-11-09, card 4): a push's own list is the card's only one
    ck("  ...a push carrying its list shows that list alone, never the taken ones beside it; one with none, the taken "
       "ones", [p["label"] for p in listed] == ["Door"]
       and [p["label"] for p in proxy._message_photos(None, taken, "2026-11-06T18:40:00+00:00")]
       == ["Main door", "Entrance lock"], listed)
    # ⚠️ formats outlive their writer: a record an older Kiosk kept with its single `photo` (before 2.496.731)
    legacy_id = "e" * 32 + ".jpg"
    (DATA / proxy.ANNOUNCEMENT_PHOTO_DIR / legacy_id).write_bytes(proxy._JPEG_MAGIC + b"kept before")
    stored = json.loads((DATA / "announcements.json").read_text())
    stored.append({"seq": max(a["seq"] for a in stored) + 1, "at": proxy._now_iso(), "message": "<b>Old ring</b>",
                   "key": "old-1", "photo": legacy_id})
    (DATA / "announcements.json").write_text(json.dumps(stored))
    proxy.ANNOUNCEMENT_PHOTO_GRACE_S, held_grace = 0, proxy.ANNOUNCEMENT_PHOTO_GRACE_S
    await proxy._record_announcement(app, kev("<b>Later</b>"))
    proxy.ANNOUNCEMENT_PHOTO_GRACE_S = held_grace
    status, body = await call("GET", "/announcements", owner)
    old_ring = next((a for a in body["announcements"] if a.get("key") == "old-1"), {})
    ck("a record kept with the single `photo` an older Kiosk wrote is read as its list of one, written back so, its file "
       "kept by the sweep",
       old_ring.get("photos") == [{"id": legacy_id, "label": "", "at": old_ring.get("at")}] and "photo" not in old_ring
       and all("photo" not in a for a in on_disk("announcements.json"))
       and (DATA / proxy.ANNOUNCEMENT_PHOTO_DIR / legacy_id).is_file(), (old_ring, on_disk("announcements.json")[-3:]))
    pending = DATA / proxy.ANNOUNCEMENT_PHOTO_DIR / ("f" * 32 + ".jpg")
    pending.write_bytes(proxy._JPEG_MAGIC)
    proxy._sweep_announcement_photos([], [])
    ck("a copy made a moment ago, its record not yet written, is not swept as an orphan", pending.exists())
    pending.unlink()
    proxy.ANNOUNCEMENT_PHOTO_GRACE_S = 0   # the sweep's grace for a copy not yet recorded: none here
    (media / "cams" / "ring2.jpg").write_bytes(proxy._JPEG_MAGIC + b"new ring")
    await proxy._record_announcement(app, kev("<b>Ring again</b>", key="run-1", photos=[{"path": f"{media}/cams/ring2.jpg"}]))
    ck("a rewrite bringing its own photo: the first copy is deleted", not photo_file.exists(),
       sorted(p.name for p in (DATA / proxy.ANNOUNCEMENT_PHOTO_DIR).iterdir()))
    (DATA / "announcements.json").write_text(json.dumps(
        [{**a, "at": old} for a in json.loads((DATA / "announcements.json").read_text())]))
    status, body = await call("PUT", "/device-config", owner, {"config": {"recordsKeptDays": 30}})
    status, body = await call("GET", "/announcements", owner)
    left = sorted(p.name for p in (DATA / proxy.ANNOUNCEMENT_PHOTO_DIR).iterdir())
    ck("past the records-kept days the announcements go, and their photos with them",
       body["announcements"] == [] and left == [], (body, left))

    # ── a button pressed on the tablet (ticket 15 of "One inbox", 2026-10-28) ──────────────────────────────────────
    print("  /announcement-press, a ring's button pressed on the tablet:")
    fired = []

    async def fire(_app, data):
        fired.append(data)
        return True

    proxy._fire_press = fire
    ck("the one event it fires is named in the one table, and no page may subscribe to it",
       proxy.ANNOUNCEMENT_PRESS == proxy.HA_COMMANDS.get("press") and bool(proxy.ANNOUNCEMENT_PRESS)
       and proxy.ANNOUNCEMENT_PRESS not in proxy.ALLOWED_EVENT_TYPES)
    await proxy._record_announcement(app, kev("<b>Ring</b>", key="run-2", buttons=[[["🔓 Unlock", "/unlock_gate"]]]))
    press = {"key": "run-2", "command": "/unlock_gate"}
    status, _ = await call("POST", "/announcement-press", {}, press)
    ck("no session: 401, nothing fired", status == 401 and fired == [], (status, fired))
    status, body = await call("POST", "/announcement-press", guest, press)
    ck("a guest presses a button the ring offers: the press signal goes with its command, the ring's key and who "
       "pressed (the profile's own name)",
       status == 200 and fired == [{**press, "by": proxy._profile_label("guest")}] and fired[0]["by"],
       (status, body, fired))
    fired.clear()
    for who, wrong in (("another command", {"key": "run-2", "command": "/open_everything"}),
                       ("another ring's key", {"key": "run-1", "command": "/unlock_gate"}),
                       ("a key no ring has", {"key": "run-9", "command": "/unlock_gate"}),
                       ("no key", {"command": "/unlock_gate"}),
                       ("a command that is not a string", {"key": "run-2", "command": ["/unlock_gate"]}),
                       ("more than the button says", {**press, "extra": "x"})):
        status, _ = await call("POST", "/announcement-press", guest, wrong)
        ck(f"  ...refused for {who}, nothing fired", status in (400, 409) and fired == [], (status, fired))
    status, _ = await call("POST", "/announcement-press", owner, {"key": "run-2", "command": "/open_everything"})
    ck("  ...and the owner too may press only what a ring offers", status == 409 and fired == [], (status, fired))
    await proxy._record_announcement(app, kev("<b>Opened at 09:05</b>", key="run-2"))
    status, _ = await call("POST", "/announcement-press", guest, press)
    ck("once the rewrite withdrew the button (answered, opened, timed out): 409, nothing fired",
       status == 409 and fired == [], (status, fired))
    await proxy._record_announcement(app, kev("<b>Ring</b>", key="run-3", buttons=[[["🔓 Unlock", "/unlock_gate"]]]))

    async def unreachable(_app, _data):
        return False

    proxy._fire_press = unreachable
    status, _ = await call("POST", "/announcement-press", guest, {"key": "run-3", "command": "/unlock_gate"})
    ck("the villa's system not reached: 502, so the tablet says it was not sent", status == 502, status)

    # ── who opened a ticket, corrected: the superadmin code, asked by the server (owner, 2026-12-30: "it shall not be
    # editable, unless user long press on it and enter the superadmin PIN code") ─────────────────────────────────────
    print("  /fm-data, who opened a ticket:")
    pin_was, proxy._configured_superadmin_pin = proxy._configured_superadmin_pin, lambda: "123456"
    _, body = await call("GET", "/fm-data", ops)
    # from today: a fixed day went past the days the villa keeps a closed ticket, and the save was refused (2027-01-01)
    def days_ago(n, hour):
        return time.strftime(f"%Y-%m-%dT{hour:02d}:00:00Z", time.gmtime(time.time() - n * 86400))

    opened = {"id": "tk-opener", "title": "Pump", "status": "in_progress", "openedAt": days_ago(3, 8), "photoIds": [],
              "updates": [{"at": days_ago(3, 8), "status": "in_progress", "photoIds": [], "by": "Owner", "who": "First name"}]}
    bare = {**opened, "id": "tk-bare", "updates": [{k: v for k, v in opened["updates"][0].items() if k != "who"}]}
    others = [t for t in body["data"].get("tickets", [])]

    async def put_tickets(*tickets, **more):
        _, now = await call("GET", "/fm-data", ops)
        return await call("PUT", "/fm-data", ops, {"data": {**now["data"], "tickets": others + list(tickets)}, "rev": now["rev"], **more})

    status, _ = await put_tickets(opened, bare)
    ck("a ticket opens with a name, or none, with no code", status == 200, status)
    change = {"of": opened["updates"][0]["at"], "who": "Second name", "was": "First name", "at": days_ago(2, 8)}
    renamed = {**opened, "whoChanges": [change]}
    status, said = await put_tickets(renamed, bare)
    ck("a corrected name without the code: refused, in words", status == 403 and "superadmin code" in said.get("error", ""), (status, said))
    for what, changed in (("the step's own name", {**opened, "updates": [{**opened["updates"][0], "who": "Second name"}]}),
                          ("the step moved", {**opened, "updates": [{**opened["updates"][0], "at": days_ago(3, 9)}]}),
                          ("the step gone", {**opened, "updates": []})):
        status, _ = await put_tickets(changed, bare)
        ck(f"  ...{what}: refused", status == 403, status)
    status, _ = await put_tickets(opened, {**bare, "updates": [{**bare["updates"][0], "who": "A name"}]})
    ck("  ...a name given where there was none: refused", status == 403, status)
    status, _ = await put_tickets({**opened, "title": "Pump, noisy", "updates": opened["updates"] + [
        {"at": days_ago(2, 9), "status": "resolved", "photoIds": [], "who": "Worker"}],
        "status": "resolved", "resolvedAt": days_ago(2, 9)}, bare)
    ck("  ...the ticket's title, and a new step with its own name: no code", status == 200, status)
    status, _ = await put_tickets(opened, bare)
    ck("  ...a worker's name on a close taken away: refused too", status == 403, status)
    token = proxy._mint_elevation()
    _, now = await call("GET", "/fm-data", ops)
    held = next(t for t in now["data"]["tickets"] if t["id"] == "tk-opener")
    status, _ = await put_tickets({**held, "whoChanges": [change]}, bare, elevation=token)
    ck("with the code: saved", status == 200, status)
    status, _ = await put_tickets({**held, "whoChanges": [{**change, "who": "Third name"}]}, bare, elevation=token)
    ck("  ...one code, one change; and the trace itself cannot be rewritten without one", status == 403, status)
    status, _ = await put_tickets(held, bare)
    ck("  ...nor taken away", status == 403, status)
    proxy._configured_superadmin_pin = lambda: ""
    status, _ = await put_tickets({**held, "whoChanges": []}, bare, elevation=proxy._mint_elevation())
    ck("  ...and with no superadmin code set in the app: never", status == 403, status)
    proxy._configured_superadmin_pin = pin_was

    # ── a message erased: held, then the superadmin code (owner, 2026-10-29: a stale card is removed as a Facility
    # record is, never by a button) ─────────────────────────────────────────────────────────────────────────────────
    print("  /message-erase, a kept message removed with the superadmin code:")
    _, body = await call("GET", "/announcements", owner)
    gone = body["announcements"][0]["seq"]
    erase = {"feed": "villa", "seq": gone}
    proxy._configured_superadmin_pin = lambda: ""
    status, _ = await call("POST", "/message-erase", owner, {**erase, "elevation": proxy._mint_elevation()})
    ck("no superadmin code configured: 403 even with a token, nothing removed", status == 403, status)
    proxy._configured_superadmin_pin = lambda: "123456"
    status, _ = await call("POST", "/message-erase", {}, {**erase, "elevation": proxy._mint_elevation()})
    ck("no session: 401", status == 401, status)
    status, _ = await call("POST", "/message-erase", owner, erase)
    ck("no fresh authorisation: 403", status == 403, status)
    status, _ = await call("POST", "/message-erase", owner, {**erase, "elevation": "not-a-token"})
    ck("  ...nor a made-up one", status == 403, status)
    _, still = await call("GET", "/announcements", owner)
    ck("  ...the message is still kept", any(a["seq"] == gone for a in still["announcements"]), still)
    token = proxy._mint_elevation()
    status, body = await call("POST", "/message-erase", guest, {**erase, "elevation": token})
    _, after = await call("GET", "/announcements", owner)
    ck("with a fresh authorisation (any profile: the code is the gate): 200, and it is no longer kept",
       status == 200 and all(a["seq"] != gone for a in after["announcements"]), (status, body, after))
    ck("  ...every read names what is kept, so a page left open drops it too",
       sorted(after.get("kept") or []) == sorted(a["seq"] for a in after["announcements"]), after)
    status, _ = await call("POST", "/message-erase", owner, {**erase, "elevation": token})
    ck("  ...the authorisation is spent: the same token again is 403", status == 403, status)
    status, _ = await call("POST", "/message-erase", owner, {**erase, "elevation": proxy._mint_elevation()})
    ck("a message no longer kept: 404", status == 404, status)
    status, _ = await call("POST", "/message-erase", owner, {"feed": "elsewhere", "seq": 1, "elevation": proxy._mint_elevation()})
    ck("a feed that is not one of the two: 400", status == 400, status)
    await proxy.MESSAGED.add(lambda seq: {"seq": seq, "key": "note:1", "at": proxy._now_iso(), "title": "Old report",
                                          "body": "Still open"}, proxy._announcements_with)
    _, vm = await call("GET", "/vesta-messages", owner)
    seq = vm["messages"][-1]["seq"]
    status, _ = await call("POST", "/message-erase", owner, {"feed": "vesta", "seq": seq, "elevation": proxy._mint_elevation()})
    _, vm = await call("GET", "/vesta-messages", owner)
    ck("VESTA's messages are erased the same way", status == 200 and all(m["seq"] != seq for m in vm["messages"]), (status, vm))
    # ⚠️ ONE CODE FOR ONE CARD'S RECORDS (owner, 2026-12-18: #333's card took its ticket, then its message was refused)
    two = []
    for n in (2, 3, 4):
        await proxy.MESSAGED.add(lambda seq, n=n: {"seq": seq, "key": f"note:{n}", "at": proxy._now_iso(), "title": "Old",
                                                   "body": "Kept"}, proxy._announcements_with)
    _, vm = await call("GET", "/vesta-messages", owner)
    seqs = [m["seq"] for m in vm["messages"]][-3:]
    token = proxy._mint_elevation(2)
    for s in seqs:
        status, _ = await call("POST", "/message-erase", owner, {"feed": "vesta", "seq": s, "elevation": token})
        two.append(status)
    ck("a code asked for two records removes two, and the third with it is 403", two == [200, 200, 403], two)
    ck("  ...at most 16 for one code (17 asked: 16), at least one (0 asked: 1)",
       proxy._elevation_tokens[proxy._mint_elevation(17)][1] == 16 and proxy._elevation_tokens[proxy._mint_elevation(0)][1] == 1)

    # ── each store's own limit, from both sides (owner, 2026-12-16) ──────
    # Just under: it lands. Just over: the STORE answers ("<key> payload too large"), never a layer in front of it —
    # aiohttp's unseen 1 MiB cap refused the Facility record at 1.05 MB while its own limit is 4 MB.
    print("\n  each store's limit, from both sides:")

    def fill(cap: int, wrap) -> str:
        """The longest filler whose stored document stays `cap - 2000` bytes or under."""
        lo, hi = 0, cap
        while lo < hi:
            mid = (lo + hi + 1) // 2
            lo, hi = (mid, hi) if len(json.dumps(wrap("y" * mid)).encode()) <= cap - 2000 else (lo, mid - 1)
        return "y" * lo

    cap = proxy.DEVICE_CONFIG.max_bytes
    _, body = await call("GET", "/device-config", guest)
    status, _ = await call("PUT", "/device-config", owner,
                           {"config": {"x": fill(cap, lambda f: {"x": f})}, "rev": body["rev"]})
    ck(f"device settings just under {cap} bytes land", status == 200, status)
    _, body = await call("GET", "/device-config", guest)
    status, said = await call("PUT", "/device-config", owner, {"config": {"x": "y" * (cap + 1)}, "rev": body["rev"]})
    ck("  ...and just over are refused by the store itself", status == 413
       and (said or {}).get("error") == "config payload too large", (status, said))

    cap = proxy.FM_DATA.max_bytes
    _, body = await call("GET", "/agent/v1/fm-data", agent)
    record = body["data"]

    def with_note(f):
        # the filler over as many faults as it takes, each under one record's own cap (FM_RECORD_MAX_BYTES)
        return {**record, "tickets": record["tickets"] + [
            {"id": f"a3-{i}", "status": "open", "reportedBy": "owner", "description": f[at:at + 150_000],
             "source": "agent", "updatedAt": "x" * 40} for i, at in enumerate(range(0, max(len(f), 1), 150_000))]}
    status, said = await call("PUT", "/agent/v1/fm-data", agent, {"data": with_note(fill(cap, with_note)),
                                                                 "rev": body["rev"]})
    ck(f"the Facility record just under {cap} bytes lands", status == 200, (status, said))
    _, body = await call("GET", "/agent/v1/fm-data", agent)
    status, said = await call("PUT", "/agent/v1/fm-data", agent, {"data": {**body["data"], "tickets": body["data"][
        "tickets"] + [{"id": "a4", "status": "open", "reportedBy": "owner", "description": "y" * 150_000}]},
        "rev": body["rev"]})
    ck("  ...and just over is refused by the store itself", status == 413
       and (said or {}).get("error") == "data payload too large", (status, said))

    cap = proxy.KIOSK_ROOMS.max_bytes

    def rooms_of(f):
        n = max(1, len(f) // 120)
        half = (n + 1) // 2                     # two maps: each stays under the guard's 10,000 entries
        return {"rooms": {f"sensor.room_{i:05d}": "R" * 100 for i in range(half)},
                "names": {f"sensor.name_{i:05d}": "N" * 100 for i in range(n - half)}, "categories": {}}
    status, said = await call("PUT", "/kiosk-rooms", ops, {"data": rooms_of(fill(cap, rooms_of))})
    ck(f"the shared rooms just under {cap} bytes land", status == 200, (status, said))
    status, said = await call("PUT", "/kiosk-rooms", ops, {"data": rooms_of("y" * (cap + 240_000))})
    ck("  ...and just over are refused by the store itself", status == 413
       and (said or {}).get("error") == "data payload too large", (status, said))

    await client.close()


asyncio.run(main())

# ── a record that asked, rewritten: the add-on remembers it asked (owner, 2026-10-29: finished goes to Closed) ───────
print("\n  a record that asked, rewritten:")
ring = {"seq": 1, "key": "R1", "message": "Visitor", "buttons": [["Unlock", "/unlock"]]}
opened = proxy._announcements_with([ring], {"seq": 2, "key": "R1", "message": "Opened at 14:17"})
ck("a rewrite of one that offered buttons is stamped `asked` (the ring opened or missed, the approval answered)",
   opened == [{"seq": 2, "key": "R1", "message": "Opened at 14:17", "asked": True}], opened)
again = proxy._announcements_with(opened, {"seq": 3, "key": "R1", "message": "Opened (edited)"})
ck("  ...and keeps it on every later rewrite", again[-1].get("asked") is True, again)
note = proxy._announcements_with([{"seq": 1, "key": "N1", "message": "Note"}], {"seq": 2, "key": "N1", "message": "Note 2"})
fresh = proxy._announcements_with([], {"seq": 1, "key": "Q", "message": "Ask", "asked": True, "buttons": [["Ok", "/ok"]]})
ck("  ...never on a record that never asked, and never taken from the writer",
   "asked" not in note[-1] and "asked" not in fresh[-1], (note, fresh))

# owner, 2026-11-07 (drill, VESTA stopped): the villa's visit card took its last step's time (a press) for its own
v1 = {"seq": 1, "key": "visit:x", "at": "2026-11-07T08:48:10+08:00", "message": "Step 1"}
v3 = proxy._announcements_with(proxy._announcements_with([v1], {"seq": 2, "key": "visit:x", "at": "2026-11-07T08:49:00+08:00",
     "message": "Step 2"}), {"seq": 3, "key": "visit:x", "at": "2026-11-07T08:53:00+08:00", "message": "Done", "since": "x"})
ck("a rewrite keeps when its first version arrived (`since`), never the writer's",
   v3[-1].get("since") == "2026-11-07T08:48:10+08:00" and v3[-1]["at"] == "2026-11-07T08:53:00+08:00"
   and "since" not in proxy._announcements_with([], dict(v1, since="x"))[-1], v3)

# owner, 2026-11-07: the villa's visit card names its device and offers its buttons (the press door checks its record)
named = proxy._announcement_record({"event_type": proxy.ANNOUNCEMENT_EVENT, "data": {"message": "<b>x</b>", "key": "visit:x",
    "device": " Test door ", "entity_id": "binary_sensor.example_door", "record": "sensor.example_visit"}}, 1)
odd = proxy._announcement_record({"event_type": proxy.ANNOUNCEMENT_EVENT, "data": {"message": "<b>x</b>", "key": "visit:x",
    "device": 5, "entity_id": "../x", "record": "sensor.x/../y"}}, 1)
ck("a visit's announcement keeps its device's name, its entity and its visit record; nothing else in their place",
   (named.get("device"), named.get("entity_id"), named.get("record")) == ("Test door", "binary_sensor.example_door", "sensor.example_visit")
   and not {"device", "entity_id", "record"} & set(odd), (named, odd))
# architecture review of 2026-11-07, card 4: the villa sends its visit card's facts; the tablet draws them as VESTA's card
facts = proxy._announcement_record({"event_type": proxy.ANNOUNCEMENT_EVENT, "data": {"message": "<b>x</b>", "key": "visit:x",
    "card": {"title": " Test door opened ", "stage": "new", "status": "⚠️ New alert", "since": "2026-11-07T07:09:59+08:00",
             "until": "2026-11-07T07:40:00+08:00", "lines": ["Seen at Parking, 07:09", 5, " ", "y" * 900], "room": "Hall", "extra": 1}}}, 1)
bad_card = [proxy._announcement_record({"event_type": proxy.ANNOUNCEMENT_EVENT, "data": {"message": "<b>x</b>", "card": c}}, 1)
            for c in ({"title": "x", "stage": "later"}, {"stage": "new"}, ["x"], "x")]
ck("a visit's announcement keeps its card's facts, each a string cut at its length, nothing else; none for one that is no card",
   facts.get("card") == {"title": "Test door opened", "stage": "new", "status": "⚠️ New alert", "since": "2026-11-07T07:09:59+08:00",
                         "until": "2026-11-07T07:40:00+08:00", "lines": ["Seen at Parking, 07:09", "y" * proxy.ANNOUNCEMENT_CARD_LINE_MAX],
                         "room": "Hall"} and not any("card" in r for r in bad_card), (facts, bad_card))
ck("  ...the press door finds the record by the card's key, refuses a visit not open, VESTA's or another option",
   proxy._visit_record_of([named], "visit:x") == "sensor.example_visit" and proxy._visit_record_of([named], "visit:y") is None
   and proxy._visit_press_refusal("visit:x", "done", {"state": "open", "attributes": {"id": "x", "owner": "villa"}}) is None
   and proxy._visit_press_refusal("visit:x", "done", {"state": "open", "attributes": {"id": "x", "owner": "vesta"}}) is not None
   and proxy._visit_press_refusal("visit:x", "done", {"state": "closed", "attributes": {"id": "x"}}) is not None
   and proxy._visit_press_refusal("visit:x", "unlock", {"state": "open", "attributes": {"id": "x"}}) is not None)

# ── VESTA's card shows the pictures of the villa's messages it took over (owner, 2026-11-02: #107 on the tablet) ─────
print("\n  a card that took a villa message over:")
ph = lambda i: {"id": i, "label": i[0].upper(), "at": "2026-11-06T18:00:00+00:00"}
kept = [{"seq": 1, "run": "R-OLD", "photos": [ph("a.jpg")]}, {"seq": 2, "run": "R-1", "message": "no photo"},
        {"seq": 3, "run": "R-1", "photos": [ph("b.jpg")]}, {"seq": 4, "run": "R-2", "photos": [ph("c.jpg"), ph("b.jpg")]},
        {"seq": 5, "key": "visit:v1", "run": "R-9", "photos": [ph("d.jpg"), ph("e.jpg"), ph("f.jpg"), ph("g.jpg")]},
        {"seq": 6, "run": "R-5", "photos": [ph("h.jpg")]}]
names = lambda takes: [p["id"] for p in proxy._taken_photos(kept, takes)]
ck("the photos of the runs it took over, the newest message's first, each once; none when none carried one",
   names(["R-1"]) == ["b.jpg"] and names(["R-1", "R-5"]) == ["h.jpg", "b.jpg"] and names(["R-1", "R-2"]) == ["c.jpg", "b.jpg"]
   and names(["R-3"]) == [] and names([]) == [], [names(t) for t in (["R-1"], ["R-1", "R-5"], ["R-1", "R-2"], ["R-3"])])
ck("  ...a visit's one announcement taken by its key: its four photos in its order, labels kept",
   proxy._taken_photos(kept, ["visit:v1"]) == kept[4]["photos"], proxy._taken_photos(kept, ["visit:v1"]))
mixed = proxy._message_photos("own.jpg", proxy._taken_photos(kept, ["R-2"]), "2026-11-06T19:00:00+00:00")
same = proxy._message_photos("b.jpg", proxy._taken_photos(kept, ["R-2"]), "2026-11-06T19:00:00+00:00")
ck("  ...its own picture first (no camera named, its time), then the taken ones, each once (the same picture: one id)",
   [p["id"] for p in mixed] == ["own.jpg", "c.jpg", "b.jpg"] and mixed[0] == {"id": "own.jpg", "label": "",
                                                                              "at": "2026-11-06T19:00:00+00:00"}
   and [p["id"] for p in same] == ["b.jpg", "c.jpg"], (mixed, same))
seen = proxy._photos_seen({"seq": 1, "photos": [ph("a.jpg"), ph("b.jpg")]}, {"b.jpg"})
gone = proxy._photos_seen({"seq": 1, "photos": [ph("a.jpg")], "text": "t"}, {"b.jpg"})
turn = proxy._photos_seen({"seq": 1, "photos": ["a.jpg"]}, set())
ck("a profile that may not view cameras is told only the current notification's photos; none left, no list",
   seen == {"seq": 1, "photos": [ph("b.jpg")]} and gone == {"seq": 1, "text": "t"} and turn == {"seq": 1}, (seen, gone, turn))
listed = proxy._announcements_kept([{"seq": 1, "at": "2026-11-06T10:00:00+00:00", "photo": "z.jpg"},
                                    {"seq": 2, "at": "2026-11-06T10:01:00+00:00", "photo": "", "message": "m"},
                                    {"seq": 3, "photos": [ph("y.jpg")], "photo": "x.jpg"}], time.time(), 0, 10**6)
ck("the tidy reads an older Kiosk's single `photo` as a list of one; an empty one as none; a list already there wins",
   listed == [{"seq": 1, "at": "2026-11-06T10:00:00+00:00", "photos": [{"id": "z.jpg", "label": "",
                                                                       "at": "2026-11-06T10:00:00+00:00"}]},
              {"seq": 2, "at": "2026-11-06T10:01:00+00:00", "message": "m"}, {"seq": 3, "photos": [ph("y.jpg")]}], listed)

# ── the villa's settings in today's shape (architecture review round 17) ───────────────────────────────────────
# villa-settings.json: each single-value setting's default and bounds, read by the app and by this server; its
# `examples` (an older Kiosk's shapes and today's) driven through the server's migration here and the app's in
# tests/oracles/messages_settings.mjs.
print("  the villa's settings, written down once, in today's shape:")
V = json.loads((ROOT / "rootfs" / "usr" / "share" / "vesta" / "villa-settings.json").read_text())
row = V["settings"]["recordsKeptDays"]
ck("the records' days: the server's default and bounds are the table's row",
   (proxy.RECORDS_KEPT_DAYS.default, proxy.RECORDS_KEPT_DAYS.lo, proxy.RECORDS_KEPT_DAYS.hi) == (row["default"], row["min"], row["max"])
   and proxy._records_kept_days(proxy.NOT_STORED) == row["default"], (proxy.RECORDS_KEPT_DAYS.default, proxy.RECORDS_KEPT_DAYS.hi))
# ⚠️ ONE RULE, BOTH SIDES (architecture review, owner approved 2026-11-20): out of range is kept at the nearest bound
# (the Kiosk used to drop it, this server to clamp it); a value of another kind is not kept
ck("  ...a number of days out of range is kept at the nearest bound, a fraction as its whole days, text not at all",
   proxy._villa_keep("recordsKeptDays", row["max"] + 1) == row["max"] and proxy._villa_keep("recordsKeptDays", -1) == row["min"]
   and proxy._villa_keep("recordsKeptDays", 1.5) == 1
   and all(proxy._villa_keep("recordsKeptDays", v) is proxy.NOT_STORED for v in ("30", None, True, float("nan"))))
ck("  ...the full-screen time's bounds too", proxy._full_screen_bounds() == tuple(V["fullScreenSeconds"][k] for k in ("default", "min", "max"))
   and proxy._seconds_ok(V["fullScreenSeconds"]["max"]) and not proxy._seconds_ok(V["fullScreenSeconds"]["max"] + 1)
   and not proxy._seconds_ok(V["fullScreenSeconds"]["min"] - 1))
ck("  ...maintenance mode: not stored, the row's default", proxy.VILLA_SETTINGS["maintenanceMode"].read(proxy.NOT_STORED)
   is V["settings"]["maintenanceMode"]["default"])
for e in V["examples"]:
    ck(f"migrated as the table's example says: {e['_']}", proxy._device_config_today(e["stored"]) == e["today"],
       proxy._device_config_today(e["stored"]))
ck("  ...today's shape is left as it is (the same document twice)",
   all(proxy._device_config_today(e["today"]) == e["today"] for e in V["examples"]))
was_table = proxy.VILLA_SETTINGS_TABLE
proxy.VILLA_SETTINGS_TABLE = {}
old = {"fullScreenFor": ["A"], "ringShownForS": 9}
ck("an unreadable table migrates nothing (nothing dropped on a guess), and keeps the records for ever",
   proxy._device_config_today(old) == old and proxy._records_kept_option().hi == 0)
proxy.VILLA_SETTINGS_TABLE = was_table


async def migrated_on_load_and_put() -> None:
    data = TMP / "migrate"
    data.mkdir()
    (data / "options.json").write_text(json.dumps({"owner_pin": "1234"}))
    old_shape = {"fullScreenFor": ["Example visitor", "Example overload"], "ringShownForS": 100000,
                 "alertThresholds": {"sensor.example_reading": {"max": 30}}, "maintenanceMode": True}
    today = {"fullScreen": [{"title": "Example visitor", "seconds": 60}, {"title": "Example overload", "seconds": 60}],
             "maintenanceMode": True}
    (data / "device-config.json").write_text(json.dumps(old_shape))
    client = TestClient(TestServer(proxy.build_app(data_dir=str(data))))
    await client.start_server()
    owner = cookie("owner")
    try:
        on_file = json.loads((data / "device-config.json").read_text())
        ck("at start, an older Kiosk's settings are written in today's shape, once (100000 seconds: the default 60s)",
           on_file == today, on_file)
        r = await client.request("GET", "/device-config", headers=owner)
        body = await r.json()
        ck("  ...and served so", r.status == 200 and body["config"] == today, body)
        r = await client.request("PUT", "/device-config", headers=owner, json={"config": {**old_shape, "fullScreenFor": ["Example visitor"],
                                                                                    "ringShownForS": 15}, "rev": body["rev"]})
        on_file = json.loads((data / "device-config.json").read_text())
        ck("an older tablet's cached page writing the old shape: stored in today's (its time read, the old keys dropped)",
           r.status == 200 and on_file == {"fullScreen": [{"title": "Example visitor", "seconds": 15}], "maintenanceMode": True}, (r.status, on_file))
        r = await client.request("PUT", "/device-config", headers=owner, json={"config": {"fullScreen": [
            {"title": "Example visitor", "seconds": 100000}, {"title": "Example overload", "seconds": 600}]}})
        on_file = json.loads((data / "device-config.json").read_text())
        ck("  ...a time out of range in today's shape: that item left out, as every tablet reads it",
           r.status == 200 and on_file == {"fullScreen": [{"title": "Example overload", "seconds": 600}]}, on_file)
        ck("  ...a document already in today's shape is not written again at start", not await proxy.DEVICE_CONFIG.settle())
        r = await client.request("PUT", "/device-config", headers=owner, json={"config": {
            "recordsKeptDays": 99999, "latitude": "0.5", "presenceSensor": "Example empty sensor", "maintenanceMode": True,
            "unavailableByDesign": ["binary_sensor.example_door", "Example door", "binary_sensor.example_door"]}})
        on_file = json.loads((data / "device-config.json").read_text())
        ck("the save keeps each villa setting by its rule: the days at the most allowed, a value of another kind and an id "
           "that is none dropped, a list's ids each once",
           r.status == 200 and on_file == {"recordsKeptDays": 3650, "maintenanceMode": True,
                                           "unavailableByDesign": ["binary_sensor.example_door"]}, on_file)
    finally:
        await client.close()


asyncio.run(migrated_on_load_and_put())

# ── how a closed fault was closed: the agreement's histories (architecture review, 2026-10-15) ───────────────────
# agent-contract.json `ticketUpdate.histories`: the cases tests/oracles/fault_close.mjs drives through the app's
# fmEngine.lastResolution / isClearedStep — the same ones, through the proxy's reading, so neither side is tested on
# histories of its own (2.496.372 fixed the same misreading on both). Each says which step last closed the fault,
# whether with no work done, and whether the server still keeps it at the agreement's `now` and evidence window.
print("  the close the server judges a fault by (the agreement's histories):")
H = json.loads((ROOT / "rootfs" / "usr" / "share" / "vesta" / "agent-contract.json").read_text())["ticketUpdate"]["histories"]
now = proxy._iso_epoch(H["now"])
RECORDS_DAYS_AS_STORED = proxy._evidence_retention_days
proxy._evidence_retention_days = lambda: H["evidenceDays"]
ck("the agreement holds the histories both sides read", len(H["cases"]) >= 10, len(H["cases"]))
for c in H["cases"]:
    ticket = {"id": "h", "title": c["_"], "status": "resolved", "resolvedAt": c["resolvedAt"],
              "updates": [{"photoIds": [], **u} for u in c["updates"]]}
    last = proxy._fm_last_resolution(ticket)
    got = {"last": next((i for i, u in enumerate(ticket["updates"]) if u is last), None),
           "cleared": proxy._fm_cleared_step(last) if last else None,
           "expired": proxy._fm_ticket_expired(ticket, now)}
    ck(c["_"], got == {k: c[k] for k in ("last", "cleared", "expired")}, got)
# ── a camera's red marks with a picture (agent-contract.json cameraMarks, owner 2026-12-13) ─────────────────────────
# The add-on pairs each camera with its motion sensor itself (ha-commands.json `detection`); a picture is asked of the
# villa's system once per moment, named by that moment whichever copy asks; the tablet lists a camera's pictures of the last day and shows one, to a profile
# shown cameras, from the cameras' folder only.
print("  a camera's red marks with a picture:")
MARKS = json.loads((ROOT / "rootfs" / "usr" / "share" / "vesta" / "agent-contract.json").read_text())["cameraMarks"]


async def camera_marks() -> None:
    data = TMP / "marks"
    data.mkdir()
    (data / "options.json").write_text(json.dumps({"owner_pin": "1234"}))
    cams = TMP / "media" / "vesta" / "cameras"
    proxy.CAMERA_MARKS_DIR = str(cams)
    (cams / "example_living").mkdir(parents=True)
    from datetime import datetime as _dt, timedelta as _td, timezone as _tz
    zone = _tz(_td(hours=8))
    proxy._villa_zone["zone"] = zone          # the villa's time zone, as its system would say it
    now = _dt.now(zone).replace(microsecond=0)
    names = {k: (now - _td(hours=h)).strftime(MARKS["stamp"]) + ".jpg" for k, h in (("new", 1), ("older", 3), ("old", 30))}
    for n in names.values():
        (cams / "example_living" / n).write_bytes(b"\xff\xd8" + n.encode())
    (cams / "example_living" / "notes.txt").write_text("not a picture")
    (TMP / "media" / "secret.jpg").write_bytes(b"\xff\xd8secret")
    client = TestClient(TestServer(proxy.build_app(data_dir=str(data))))
    await client.start_server()
    try:
        # the pairing: each camera whose linked entity detects presence (ha-commands.json `detection`, the page's rule)
        entity_map = {
            "camera.example_living": {"type": "camera", "linkedEntityId": "binary_sensor.example_living_motion"},
            "camera.example_living_wide": {"type": "camera", "linkedEntityId": "binary_sensor.example_living_motion"},
            "camera.example_parking": {"type": "camera", "linkedEntityId": "binary_sensor.parking_pir"},
            "camera.terrace": {"type": "camera", "linkedEntityId": "binary_sensor.terrace_door"},
            "camera.gate": {"type": "camera", "linkedEntityId": "switch.gate_relay"},
            "light.hall": {"type": "light", "linkedEntityId": "binary_sensor.hall_motion"}}
        pairs = proxy.camera_motion_pairs(entity_map, {"binary_sensor.example_living_motion": "occupancy",
                                                       "binary_sensor.terrace_door": "door"})
        ck("the add-on pairs each camera with its linked sensor when that detects presence (by its class, with none its id)",
           pairs == {"binary_sensor.example_living_motion": ["camera.example_living", "camera.example_living_wide"],
                     "binary_sensor.parking_pir": ["camera.example_parking"]}, pairs)

        asked = []

        class _Resp:
            status = 200
            async def __aenter__(self): return self
            async def __aexit__(self, *a): return False

        class _Villa:
            """The villa's system: a snapshot writes its file where the template names it (the moment, villa time)."""
            def post(self, url, **kw):
                asked.append(kw["json"])
                name = kw["json"]["filename"]
                iso = name.split("as_datetime('")[1].split("'")[0]
                local = _dt.fromisoformat(iso).astimezone(zone).strftime(MARKS["stamp"])
                Path(name.split("{{")[0]).mkdir(parents=True, exist_ok=True)
                (Path(name.split("{{")[0]) / f"{local}.jpg").write_bytes(b"\xff\xd8")
                return _Resp()

        proxy.CAMERA_MARK_TURN_S = 0
        moment = (now - _td(minutes=5)).astimezone(_tz.utc).isoformat()
        event = {"variables": {"trigger": {"entity_id": "binary_sensor.example_living_motion",
                                           "to_state": {"last_changed": moment}}}}
        copies = [proxy.CameraMarksJob({"session": _Villa()}) for _ in range(2)]
        for job in copies:                    # VESTA and VESTA (dev2), both watching the same villa
            job.pairs = pairs
            for _ in range(2):                # a sensor flickering on within the gap
                await job.on_event(event)
            await asyncio.gather(*list(job.tasks))
        ck("a sensor turning on asks ONE picture of each of its cameras: a flicker none more, a second copy none once it is written",
           sorted(a["entity_id"] for a in asked) == ["camera.example_living", "camera.example_living_wide"], asked)
        ck("  ...named by the sensor's own moment, in the camera's own folder",
           asked and moment in asked[0]["filename"] and asked[0]["filename"].startswith(str(cams) + "/"), asked[:1])
        for n in list((cams / "example_living").iterdir()):
            if n.name not in names.values() and n.suffix == ".jpg":
                n.unlink()                     # the listing below reads the pictures made above only

        # one connection, two jobs: one refused, the other still served; a job's watch made again when it changes
        class _Msg:
            def __init__(self, data): self.type, self.data = proxy.WSMsgType.TEXT, json.dumps(data)

        class _WS:
            def __init__(self, incoming): self.sent, self.incoming = [], list(incoming)
            async def send_json(self, m): self.sent.append(m)
            async def receive(self, timeout=None):
                if not self.incoming:
                    return type("M", (), {"type": proxy.WSMsgType.CLOSED})()
                nxt = self.incoming.pop(0)
                if nxt == "tick":
                    link.RECHECK_S = 0
                    return type("M", (), {"type": proxy.WSMsgType.TEXT, "data": "{}"})()
                return _Msg(nxt)

        heard = []

        class _Job:
            def __init__(self, name, wants): self.name, self.wants = name, wants
            async def wanted(self): return self.wants.pop(0) if len(self.wants) > 1 else self.wants[0]
            async def on_event(self, e): heard.append((self.name, e))

        refused = _Job("refused", [[{"type": "subscribe_events", "event_type": "x"}]])
        served = _Job("served", [[{"type": "subscribe_trigger", "trigger": {"entity_id": ["a"]}}],
                                 [{"type": "subscribe_trigger", "trigger": {"entity_id": ["a", "b"]}}]])
        link = proxy.VillaLink(lambda: None, [refused, served])
        ws = _WS([{"id": 1, "type": "result", "success": False, "error": {"message": "no"}},
                  {"id": 2, "type": "event", "event": "seen"}, "tick", {"id": 2, "type": "event", "event": "late"},
                  {"id": 4, "type": "event", "event": "after"}])
        await link.serve(ws)
        ck("one connection: a job the villa's system refuses does not stop the other",
           ("served", "seen") in heard and not any(n == "refused" for n, _ in heard), heard)
        ck("  ...a job's watch that changes is dropped and made again; events of the old one go nowhere",
           [m["type"] for m in ws.sent[2:]] == ["unsubscribe_events", "subscribe_trigger"] and ws.sent[2]["subscription"] == 2
           and ("served", "after") in heard and ("served", "late") not in heard, (ws.sent, heard))

        r = await client.request("GET", "/camera-marks?camera=camera.example_living", headers=cookie("owner"))
        body = await r.json()
        ck("the tablet lists a camera's pictures of the last day, oldest first, each with the moment its name says",
           r.status == 200 and [m["name"] for m in body["marks"]] == [names["older"], names["new"]]
           and body["marks"][1]["at"] == (now - _td(hours=1)).isoformat(), body)
        r = await client.request("GET", "/camera-marks?camera=camera.example_living&hours=48", headers=cookie("owner"))
        ck("  ...a longer window lists the older one too", len((await r.json())["marks"]) == 3)
        r = await client.request("GET", "/camera-marks?camera=camera.nowhere", headers=cookie("owner"))
        ck("  ...a camera with no folder: none", r.status == 200 and (await r.json())["marks"] == [])
        r = await client.request("GET", "/camera-marks?camera=light.hall", headers=cookie("owner"))
        ck("  ...not a camera: 400", r.status == 400)
        r = await client.request("GET", "/camera-marks?camera=camera.example_living", headers=cookie("guest"))
        ck("  ...a profile not shown cameras: 403", r.status == 403, r.status)
        r = await client.request("GET", f"/camera-mark/example_living/{names['new']}", headers=cookie("owner"))
        ck("the tablet shows one picture", r.status == 200 and await r.read() == b"\xff\xd8" + names["new"].encode())
        r = await client.request("GET", f"/camera-mark/example_living/{names['new']}", headers=cookie("guest"))
        ck("  ...never to a profile not shown cameras", r.status == 403, r.status)
        for bad in ("example_living/notes.txt", "..%2F..%2Fsecret.jpg", f"..%2Fexample_living/{names['new']}"):
            r = await client.request("GET", f"/camera-mark/{bad}", headers=cookie("owner"))
            ck(f"  ...nothing outside the cameras' pictures ({bad}): 404", r.status == 404, r.status)
    finally:
        await client.close()


asyncio.run(camera_marks())
shutil.rmtree(TMP, ignore_errors=True)

async def websocket_message_size() -> None:
    """A websocket message past aiohttp's own 4 MiB reaches the tablet; past WS_MAX_MSG_BYTES the relay closes
    (owner, 2026-12-16: the same kind of unseen library limit as the 1 MiB body cap). Core is a stand-in socket."""
    from aiohttp import WSMsgType, web as _web
    print("\n  the websocket's message limit, from both sides:")
    size = {"n": 0}

    async def core(request):
        ws = _web.WebSocketResponse(max_msg_size=0)
        await ws.prepare(request)
        await ws.send_str(json.dumps({"type": "auth_required", "pad": "s" * size["n"]}))
        async for _ in ws:
            pass
        return ws
    fake = _web.Application()
    fake.router.add_get("/core/websocket", core)
    core_server = TestServer(fake)
    await core_server.start_server()
    was = proxy.SUPERVISOR
    proxy.SUPERVISOR = f"{core_server.host}:{core_server.port}"
    client = TestClient(TestServer(proxy.build_app(data_dir=str(DATA))))
    await client.start_server()
    try:
        async def first_message(n: int):
            size["n"] = n
            ws = await client.ws_connect("/core/websocket", headers=cookie("owner"), max_msg_size=0)
            msg = await ws.receive(timeout=20)
            await ws.close()
            return msg
        msg = await first_message(5 * 1024 * 1024)
        ck("a 5 MiB message from Core (past aiohttp's own 4 MiB) reaches the tablet whole",
           msg.type == WSMsgType.TEXT and len(msg.data) > 5 * 1024 * 1024, msg.type)
        under = proxy.WS_MAX_MSG_BYTES - 1000
        msg = await first_message(under - 100)                       # the frame's JSON adds under 100 bytes
        ck("  ...one just under WS_MAX_MSG_BYTES too",
           msg.type == WSMsgType.TEXT and len(msg.data) > under - 100, msg.type)
        msg = await first_message(proxy.WS_MAX_MSG_BYTES + 1)
        ck("  ...and one past it closes the relay", msg.type in (WSMsgType.CLOSE, WSMsgType.CLOSED, WSMsgType.CLOSING,
                                                                  WSMsgType.ERROR), msg.type)
    finally:
        proxy.SUPERVISOR = was
        await client.close()
        await core_server.close()


asyncio.run(websocket_message_size())


async def record_sizes() -> None:
    """How full each record is (owner, 2026-12-16 retro item 1): the Readiness page's door and the villa's sensor, the
    same numbers. The villa's system is a stand-in that keeps what it is told."""
    from aiohttp import web as _web
    print("\n  how full each record is:")
    data = Path(tempfile.mkdtemp(prefix="vk-records-"))
    (data / "options.json").write_text(json.dumps({"owner_pin": "1234"}))
    # 3,999,600 bytes of 4,000,000: 99.99%, read 99 (floored, the page's rule), never "100"
    (data / "fm-data.json").write_text(json.dumps({"n": "x" * 3_999_591}))
    told: list = []

    async def states(request):
        told.append((time.monotonic(), await request.json()))
        return _web.json_response({})
    fake = _web.Application()
    fake.router.add_post(f"/core/api/states/{getattr(proxy, 'RECORDS_SENSOR', 'none')}", states)
    ha = TestServer(fake)
    await ha.start_server()
    was = proxy.SUPERVISOR, getattr(proxy, "RECORDS_SENSOR_EVERY_S", None), getattr(proxy, "RECORDS_SENSOR_REFRESH_S", None)
    proxy.SUPERVISOR = f"{ha.host}:{ha.port}"
    proxy.RECORDS_SENSOR_EVERY_S, proxy.RECORDS_SENSOR_REFRESH_S = 2.0, 60.0
    client = TestClient(TestServer(proxy.build_app(data_dir=str(data))))
    await client.start_server()
    try:
        r = await client.request("GET", "/record-sizes", headers=cookie("owner"))
        body = await r.json() if r.status == 200 else {}
        got = {x["name"]: x for x in body.get("records", [])}
        size = (data / "fm-data.json").stat().st_size
        ck("the owner reads each record's size, limit and whole percent (99.99% reads 99): the Facility record's file",
           size == 3_999_600 and r.status == 200 and got.get("The Facility record") == {
               "name": "The Facility record", "bytes": size, "limit": proxy.FM_DATA_MAX_BYTES, "percent": 99,
               "rolls": False}, (r.status, body))
        ck("  ...every record of the table, each against its own store's cap, one never written as 0 bytes",
           [(x["name"], x["limit"]) for x in body.get("records", [])]
           == [(n, s.max_bytes) for s, n in getattr(proxy, "RECORDS", ())]
           and got.get("The shared rooms", {}).get("bytes") == 0, body)
        ck("  ...VESTA's messages keep their newest (the oldest go): never refused for being full",
           got.get("VESTA's messages", {}).get("rolls") is True, got.get("VESTA's messages"))
        r = await client.request("GET", "/record-sizes", headers=cookie("ops"))
        ck("the facility manager reads them too", r.status == 200, r.status)
        r = await client.request("GET", "/record-sizes", headers=cookie("guest"))
        ck("  ...a guest (no Facility tabs) may not: 403", r.status == 403, r.status)
        r = await client.request("GET", "/record-sizes")
        ck("  ...nor anyone not signed in: 401", r.status == 401, r.status)

        for _ in range(100):
            if told:
                break
            await asyncio.sleep(0.05)
        first_at, first = told[0] if told else (time.monotonic(), {})
        rec = {x["name"]: x for x in (first.get("attributes") or {}).get("records", [])}
        ck("at start the villa's sensor is set: the fullest record's percent as the page reads it (99), each record's "
           "bytes, limit and percent", first.get("state") == 99
           and rec.get("The Facility record", {}).get("bytes") == size
           and rec.get("The Facility record", {}).get("percent") == 99, first)
        await proxy.FM_DATA.replace({"tickets": []})
        await proxy.FM_DATA.replace({"tickets": [{"id": "t2"}]})
        await proxy.KIOSK_ROOMS.replace({"rooms": {}})
        await asyncio.sleep(max(0.0, first_at + proxy.RECORDS_SENSOR_EVERY_S - 0.3 - time.monotonic()))
        ck("a burst of saves: nothing more just under the interval", len(told) == 1, len(told))
        await asyncio.sleep(0.8)
        last = (told[-1][1].get("attributes") or {}).get("records", [{}])[0] if told else {}
        ck("  ...one update just past it, with the size after the last save",
           len(told) == 2 and last.get("bytes") == (data / "fm-data.json").stat().st_size, (len(told), last))
        await proxy.TELEMETRY.replace([])
        await asyncio.sleep(proxy.RECORDS_SENSOR_EVERY_S + 0.5)
        ck("  ...and none for a store that is not a record (the devices' event ring)", len(told) == 2, len(told))

        def broken(store):
            raise RuntimeError("a watcher that fails")
        proxy._STORE_WATCHERS.add(broken)
        try:
            r = await client.request("PUT", "/kiosk-rooms", headers=cookie("owner"), json={"data": {"rooms": {}}})
        finally:
            proxy._STORE_WATCHERS.discard(broken)
        ck("a watcher that fails never turns a landed save into an error: 200, and it is on disk",
           r.status == 200 and on_disk_in(data, "kiosk-rooms.json").get("by") == "owner", r.status)
    finally:
        proxy.SUPERVISOR, proxy.RECORDS_SENSOR_EVERY_S, proxy.RECORDS_SENSOR_REFRESH_S = was
        await client.close()
        await ha.close()
        shutil.rmtree(data, ignore_errors=True)


def on_disk_in(data: Path, name: str):
    try:
        return json.loads((data / name).read_text())
    except (OSError, ValueError):
        return {}


asyncio.run(record_sizes())


async def records_sensor_comes_back() -> None:
    """The sensor is set on the villa's system by hand (its states API): one Core restart drops it, and a set refused
    is lost. It comes back with no save: tried again soon after a failure, and set again on a slow timer anyway."""
    from aiohttp import web as _web
    print("\n  the records' sensor comes back with no save:")
    data = Path(tempfile.mkdtemp(prefix="vk-records-"))
    (data / "options.json").write_text(json.dumps({"owner_pin": "1234"}))
    told: list = []
    refuse = {"left": 1}

    async def states(request):
        await request.json()
        if refuse["left"]:
            refuse["left"] -= 1
            return _web.json_response({"message": "starting"}, status=503)
        told.append(time.time())
        return _web.json_response({})
    fake = _web.Application()
    fake.router.add_post(f"/core/api/states/{getattr(proxy, 'RECORDS_SENSOR', 'none')}", states)
    ha = TestServer(fake)
    await ha.start_server()
    was = proxy.SUPERVISOR, getattr(proxy, "RECORDS_SENSOR_EVERY_S", None), getattr(proxy, "RECORDS_SENSOR_REFRESH_S", None)
    real_sizes = getattr(proxy, "_record_sizes", None)
    calls = {"n": 0}

    def sizes_failing_once():
        calls["n"] += 1
        if calls["n"] == 2:
            raise OSError("the data folder could not be read")
        return real_sizes()
    proxy.SUPERVISOR = f"{ha.host}:{ha.port}"
    proxy.RECORDS_SENSOR_EVERY_S, proxy.RECORDS_SENSOR_REFRESH_S = 1.0, 4.0
    proxy._record_sizes = sizes_failing_once
    client = TestClient(TestServer(proxy.build_app(data_dir=str(data))))
    await client.start_server()
    try:
        # start: refused (503); a second later: the sizes cannot be read; a second after: set
        for _ in range(80):
            if told:
                break
            await asyncio.sleep(0.05)
        ck("a first set the villa's system refused, then sizes that could not be read: the sensor still comes back, "
           "with no save", len(told) == 1, len(told))
        # the slow timer falls on the round times of its period (proxy._until_round), counted once the short wait
        # after the set is over
        back = (told[0] if told else time.time()) + proxy.RECORDS_SENSOR_EVERY_S
        due = back + proxy._until_round(proxy.RECORDS_SENSOR_REFRESH_S, back)
        await asyncio.sleep(max(0.0, due - 0.4 - time.time()))
        ck("  ...then nothing with no save, just under the slow timer", len(told) == 1, len(told))
        await asyncio.sleep(0.9)
        ck("  ...and set again just past it (a restarted villa system has it back)", len(told) == 2, len(told))
    finally:
        proxy.SUPERVISOR, proxy.RECORDS_SENSOR_EVERY_S, proxy.RECORDS_SENSOR_REFRESH_S = was
        proxy._record_sizes = real_sizes
        await client.close()
        await ha.close()
        shutil.rmtree(data, ignore_errors=True)


asyncio.run(records_sensor_comes_back())


def records_sensor_per_copy() -> None:
    """Each copy of the add-on on one villa sets its own records sensor (owner, 2026-12-18: the add-on's and its test
    copy's records took turns on one sensor). The host names are the Supervisor's: <repository>-<slug>, "_" as "-"."""
    print("\n  each copy's own records sensor:")
    slug = next((ln.split(":", 1)[1].strip() for ln in (ROOT / "villa-kiosk" / "config.yaml").read_text().splitlines()
                 if ln.startswith("slug:")), "")
    host = slug.replace("_", "-")
    ck("the add-on itself keeps sensor.vesta_ui_records, installed from a repository or locally",
       bool(slug) and proxy._records_sensor_for(f"0a1b2c3d-{host}") == proxy._records_sensor_for(f"local-{host}")
       == ("sensor.vesta_ui_records", "VESTA UI records"), (slug, proxy._records_sensor_for(f"0a1b2c3d-{host}")))
    ck("  ...its test copy (slug + _dev2) sets its own, named for it",
       proxy._records_sensor_for(f"0a1b2c3d-{host}-dev2") == ("sensor.vesta_ui_records_dev2", "VESTA UI records (dev2)"),
       proxy._records_sensor_for(f"0a1b2c3d-{host}-dev2"))
    ck("  ...no host name (run outside the villa's system): the add-on's own",
       proxy._records_sensor_for("") == ("sensor.vesta_ui_records", "VESTA UI records"), proxy._records_sensor_for(""))


records_sensor_per_copy()


async def held_and_packed() -> None:
    """A reader that holds the record is told it is unchanged; a page's packed save obeys the limit of the UNPACKED one."""
    print("\n  a record held already, and a packed save:")
    data = Path(tempfile.mkdtemp(prefix="vk-held-"))
    (data / "options.json").write_text(json.dumps({"owner_pin": "1234"}))
    now = datetime.now(timezone.utc)
    old = (now - timedelta(days=proxy.FM_CLEARED_FAULT_RETENTION_DAYS) + timedelta(seconds=2)).isoformat()
    closing = {"id": "t1", "title": "Pump", "status": "resolved", "openedAt": old, "resolvedAt": old, "photoIds": [],
               "updates": [{"at": old, "status": "resolved", "kind": "cleared", "by": "Owner"}]}
    (data / "fm-data.json").write_text(json.dumps({"tickets": [closing], "costs": [{"id": "c1"}]}))
    client = TestClient(TestServer(proxy.build_app(data_dir=str(data))))
    await client.start_server()

    async def get(role, held=None):
        r = await client.get("/fm-data", headers=cookie(role) | ({} if held is None else {proxy.HELD_HEADER: held}))
        return await r.json()

    async def put(raw: bytes, **headers):
        r = await client.put("/fm-data", data=raw, headers=cookie("owner") | {
            "Content-Type": "application/json", "Connection": "close"} | headers)   # one connection each, as nginx makes
        return r.status

    packed = {"Content-Encoding": "gzip"}
    try:
        plain, first = await get("owner"), await get("owner", "")
        ck("a reader that does not ask is given the document and no tag", "tag" not in plain and "data" in plain, plain)
        ck("  ...one that asks, the same document and its tag",
           {k: v for k, v in first.items() if k != "tag"} == plain and bool(first.get("tag")), first)
        again = await get("owner", first["tag"])
        ck("sent back: unchanged, at that rev, and no document",
           again.get("unchanged") is True and again.get("rev") == first["rev"] and "data" not in again, again)
        guest = await get("guest", first["tag"])
        ck("another profile sending the owner's tag is given its own view", "data" in guest
           and guest["data"] == (await get("guest"))["data"] != first["data"], guest)
        await asyncio.sleep(2.2)
        late = await get("owner", first["tag"])
        ck("a fault past its window since: a change, though nothing was written",
           late.get("rev") == first["rev"] and late.get("data", {}).get("tickets") == [], late)
        held = late["tag"]
        await proxy.FM_DATA.replace({"tickets": [], "costs": []})
        ck("a write since: the new document", "data" in await get("owner", held))

        doc = json.dumps({"data": {"n": "é" * 1000}}).encode()
        ck("a packed save lands, as it was", await put(gzip.compress(doc), **packed) == 200
           and json.loads((data / "fm-data.json").read_text()) == {"n": "é" * 1000})
        room = proxy.FM_DATA_MAX_BYTES - len(json.dumps({"n": ""}))
        body = lambda n: gzip.compress(json.dumps({"data": {"n": "x" * n}}).encode())  # noqa: E731
        ck("a packed save exactly at the record's limit, unpacked: lands", await put(body(room), **packed) == 200)
        kept = (data / "fm-data.json").stat().st_size
        ck("  ...one byte over, a few KB on the way: 413, nothing written",
           await put(body(room + 1), **packed) == 413 and (data / "fm-data.json").stat().st_size == kept)
        ck("  ...one that unpacks past the web library's own cap: 413, nothing written",
           await put(body(proxy.JSON_BODY_MAX_BYTES + 1), **packed) == 413 and (data / "fm-data.json").stat().st_size == kept)
        good = gzip.compress(doc)
        for name, raw in (("not gzip at all", doc), ("cut short", good[:len(good) // 2]),
                          ("damaged", good[:20] + b"\x00\xff\x00" + good[23:])):
            try:
                status = await asyncio.wait_for(put(raw, **packed), 10)
            except Exception as err:  # noqa: BLE001
                status = type(err).__name__
            ck(f"a packed body {name}: refused as unreadable (400), nothing written",
               status == 400 and (data / "fm-data.json").stat().st_size == kept, status)
        ck("  ...and the add-on goes on answering", "data" in await get("owner"))
    finally:
        await client.close()
        shutil.rmtree(data, ignore_errors=True)


asyncio.run(held_and_packed())


async def event_ring() -> None:
    """The devices' events: held in memory, on the disk within seconds and at a stop."""
    print("\n  the devices' event ring:")
    data = Path(tempfile.mkdtemp(prefix="vk-ring-"))
    (data / "options.json").write_text(json.dumps({"owner_pin": "1234", "telemetry_max_events": 50}))
    (data / "telemetry.json").write_text(json.dumps([{"kind": "t", "n": -1}]))
    was = proxy.TELEMETRY_WRITE_EVERY_S
    proxy.TELEMETRY_WRITE_EVERY_S = 0.6
    writes = []
    real = proxy._write_json_store
    proxy._write_json_store = lambda path, text: (writes.append(path), real(path, text))[1]
    client = TestClient(TestServer(proxy.build_app(data_dir=str(data))))
    await client.start_server()

    def disk():
        return [e.get("n") for e in json.loads((data / "telemetry.json").read_text())]

    async def ring(query=""):
        return [e.get("n") for e in (await (await client.get(f"/telemetry{query}", headers=cookie("owner"))).json())["events"]]
    try:
        await asyncio.gather(*(client.post("/telemetry", headers=cookie("guest"), json={"kind": "t", "n": i})
                               for i in range(40)))
        ck("forty events at once: the owner reads them all at once, with the one kept before",
           sorted(await ring()) == list(range(-1, 40)))
        ck("  ...none written yet", disk() == [-1] and not writes, writes)
        await asyncio.sleep(1.2)
        ck("  ...then one write holds them all", sorted(disk()) == list(range(-1, 40)) and len(writes) == 1, len(writes))
        for i in range(40, 60):
            await client.post("/telemetry", headers=cookie("guest"), json={"kind": "t", "n": i})
        ck("past the ring's count the oldest go", await ring() == list(range(10, 60)), await ring())
        r = await client.get("/telemetry", headers=cookie("ops"))
        ck("only the owner reads them", r.status == 403, r.status)
        ck("cleared: what it held is given, and it is empty on the disk too",
           await ring("?clear=1") == list(range(10, 60)) and await ring() == [] and disk() == [])
        await client.post("/telemetry", headers=cookie("guest"), json={"kind": "t", "n": 99})
        ck("an event just before a stop is not on the disk yet", disk() == [])
    finally:
        await client.close()
        proxy._write_json_store, proxy.TELEMETRY_WRITE_EVERY_S = real, was
    ck("  ...and is, once the add-on has stopped", disk() == [99], disk())
    (data / "telemetry.json").write_text("{not json")
    client = TestClient(TestServer(proxy.build_app(data_dir=str(data))))
    proxy.TELEMETRY_RING.path = None           # a new start: nothing in memory
    await client.start_server()
    r = await client.post("/telemetry", headers=cookie("guest"), json={"kind": "t", "n": 1})
    ck("a corrupt ring: the event is taken and a fresh one starts", r.status == 200 and await ring() == [1])
    big = [{"kind": "t", "n": i, "x": "y" * 60_000} for i in range(45)]
    for e in big:
        await client.post("/telemetry", headers=cookie("guest"), json=e)
    got = await ring()
    await client.close()
    size = (data / "telemetry.json").stat().st_size
    ck("past the ring's size the oldest go, the newest stay", got[-1] == 44 and len(got) < 45
       and size <= proxy.TELEMETRY_MAX_RING_BYTES, (size, len(got)))
    shutil.rmtree(data, ignore_errors=True)


asyncio.run(event_ring())


async def critical_devices() -> None:
    """The villa's critical devices: the last answer at once, read again as soon as an automation changes."""
    print("\n  the critical devices:")
    from aiohttp import WSMsgType, web as _web
    rule = proxy.AGENT_CONTRACT_TABLE["criticalDevices"]
    path = f"x/{rule['blueprint']}.yaml"
    world = {"locks": ["lock.front"], "delay": 0.0, "reads": 0, "link": True, "down": False, "bad": False,
             "state": "RUNNING", "gone": False, "as_written": None}
    sockets: dict = {}

    async def answer(m):
        """The villa's system: the first automation is kept in a package file. Its config comes filled in, as any
        automation's does; the REST config route knows neither here (404)."""
        kind = m["type"]
        if kind == "get_config":
            world["reads"] += 1
            return None if world["down"] else {"state": world["state"]}
        if kind == "blueprint/list":              # starting, or with no such automation: a good answer, with nothing in it
            inputs = {rule["input"]: {}, "section": {"input": {"no_default": {}, "other": {"default": 1}}}}
            return {} if world["state"] != "RUNNING" or world["gone"] else {path: {"metadata": {"input": inputs}}, "x/another.yaml": {}}
        if kind == "search/related":
            return {"automation": ["automation.in_a_package", "automation.a3"]} if m["item_id"] == path else {}
        if kind == "blueprint/substitute":
            if "no_default" not in m["input"]:
                return None                       # an input with no default not given: refused
            return {"substituted_config": {"mode": "single", "variables": {"watched": m["input"][rule["input"]]}}}
        if kind == "automation/config":
            await asyncio.sleep(world["delay"])
            if m["entity_id"] == "automation.a3" and world["as_written"] is not None:
                return {"config": world["as_written"]}
            if m["entity_id"] == "automation.a3":
                return None if world["bad"] else {"config": {"id": "3", "variables": {"watched": []}}}
            return {"config": {"id": "9", "alias": "In a package", "mode": "single", "variables": {"watched": list(world["locks"])}}}
        return {}

    async def socket(request):
        ws = _web.WebSocketResponse()
        await ws.prepare(request)
        await ws.send_json({"type": "auth_required"})
        await ws.receive_json()
        await ws.send_json({"type": "auth_ok"})
        async for msg in ws:
            if msg.type != WSMsgType.TEXT:
                break
            m = json.loads(msg.data)
            if m.get("event_type"):
                sockets[m["event_type"]] = (ws, m["id"])
                got = {} if world["link"] else None       # refused: this add-on is told of no change
            else:
                got = await answer(m)
            await ws.send_json({"id": m["id"], "type": "result", "success": got is not None, "result": got})
        return ws

    async def tell(kind, data=None):
        ws, n = sockets[kind]
        await ws.send_json({"id": n, "type": "event", "event": {"event_type": kind, "data": data or {}}})

    fake = _web.Application()
    fake.router.add_get("/core/websocket", socket)
    ha = TestServer(fake)
    await ha.start_server()
    was = proxy.SUPERVISOR
    proxy.SUPERVISOR = f"{ha.host}:{ha.port}"
    data = Path(tempfile.mkdtemp(prefix="vk-critical-"))
    (data / "options.json").write_text(json.dumps({"owner_pin": "1234"}))

    async def start():
        proxy._critical_cache.update(at=0.0, body=None)
        client = TestClient(TestServer(proxy.build_app(data_dir=str(data))))
        await client.start_server()
        return client

    async def ask(client):
        t = time.monotonic()
        body = await (await client.get("/critical-devices", headers=cookie("guest"))).json()
        return body, time.monotonic() - t

    async def until(what, seconds=5.0):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            if await what():
                return True
            await asyncio.sleep(0.05)
        return False

    client = await start()
    try:
        await until(lambda: asyncio.sleep(0, client.app["critical"].told and client.app["critical"].reading is None))
        body, _ = await ask(client)
        ck("the list the villa's automation watches, kept in a package file or not", body.get("entities") == ["lock.front"], body)
        world["locks"], reads = ["lock.front", "lock.gate"], world["reads"]
        await tell("automation_reloaded")

        async def two():
            return (await ask(client))[0]["entities"] == ["lock.front", "lock.gate"]
        ck("an automation changed: the new list shows at once, with no page waiting its turn", await until(two))
        ck("  ...one read for it", world["reads"] == reads + 1, world["reads"] - reads)
        world["locks"], reads = [], world["reads"]
        await tell("entity_registry_updated", {"action": "update", "entity_id": "automation.a3"})
        await tell("entity_registry_updated", {"action": "remove", "entity_id": "light.a"})
        await asyncio.sleep(0.3)
        ck("another change of the villa's names reads nothing", world["reads"] == reads)
        await tell("entity_registry_updated", {"action": "remove", "entity_id": "automation.a3"})
        ck("  ...an automation removed does", await until(lambda: asyncio.sleep(0, world["reads"] == reads + 1)))
        await asyncio.sleep(0.2)

        world["locks"], world["delay"], reads = ["lock.new"], 0.3, world["reads"]
        proxy._critical_cache["at"] = time.monotonic() - proxy.CRITICAL_TOLD_TTL_SECONDS - 1
        answers = await asyncio.gather(*(ask(client) for _ in range(6)))
        ck("an old answer is given at once to six pages, and read again behind them, once",
           all(b["entities"] == [] and t < 0.3 for b, t in answers) and await until(
               lambda: asyncio.sleep(0, proxy._critical_cache["body"]["entities"] == ["lock.new"]))
           and world["reads"] == reads + 1, (answers, world["reads"] - reads))
        await asyncio.sleep(0.1)
        world["delay"], reads = 0.2, world["reads"]
        await tell("automation_reloaded")
        await until(lambda: asyncio.sleep(0, world["reads"] == reads + 1))
        world["locks"] = ["lock.latest"]
        await tell("automation_reloaded")

        async def latest():
            return proxy._critical_cache["body"]["entities"] == ["lock.latest"]
        ck("a change during a read is not missed", await until(latest))
        await until(lambda: asyncio.sleep(0, client.app["critical"].reading is None))
        world.update(delay=0.0, bad=True, locks=["lock.after"])
        await tell("automation_reloaded")
        await until(lambda: asyncio.sleep(0, client.app["critical"].why is not None))
        world["bad"] = False
        body, _ = await ask(client)
        ck("one automation not answered: the last whole list, and why, never a shorter one",
           body["entities"] == ["lock.latest"] and "error" in body, body)

        async def mended():
            got = (await ask(client))[0]
            return got["entities"] == ["lock.after"] and "error" not in got
        ck("  ...read again at the next request, not half an hour later", await until(mended))

        async def reread(kind="automation_reloaded"):
            """The list after the villa's system told of a change and it was read."""
            before = world["reads"]
            await tell(kind)
            await until(lambda: asyncio.sleep(0, world["reads"] > before and client.app["critical"].reading is None))
            return proxy._critical_cache["body"]["entities"], client.app["critical"].why
        world["as_written"] = {"use_blueprint": {"path": path, "input": {rule["input"]: "lock.as_written"}}}
        got, why = await reread()
        ck("an automation the villa's system could not fill in: its devices are read as written, the others' too",
           got == ["lock.after", "lock.as_written"] and why is None, (got, why))
        world["as_written"] = {"id": "3"}
        got, why = await reread()
        ck("  ...one that names them nowhere: the last list, and that automation named",
           got == ["lock.after", "lock.as_written"] and "automation.a3" in (why or ""), (got, why))
        world.update(as_written=None, state="STARTING")
        got, why = await reread()
        ck("the villa's system still starting answers with nothing: the last list stays, and why",
           got == ["lock.after", "lock.as_written"] and "STARTING" in (why or ""), (got, why))
        world["state"] = "RUNNING"
        got, why = await reread("homeassistant_started")
        ck("  ...read again the moment it has started, with no page asking", got == ["lock.after"] and why is None, (got, why))
        world["gone"] = True
        got, why = await reread()
        ck("  ...running with no such automation left: the list is really empty", got == [] and why is None, (got, why))
        world["gone"] = False
    finally:
        await client.close()

    world.update(link=False, delay=0.0, locks=["lock.front"])
    client = await start()
    try:
        await ask(client)
        world["locks"] = ["lock.gate"]
        body, _ = await ask(client)
        ck("the villa's system tells of no change: a fresh answer is kept", body["entities"] == ["lock.front"], body)
        proxy._critical_cache["at"] = time.monotonic() - proxy.CRITICAL_TTL_SECONDS - 1
        body, _ = await ask(client)
        ck("  ...and past 5 minutes a page waits for a new one, as before", body["entities"] == ["lock.gate"], body)
        world["down"] = True
        proxy._critical_cache["at"] = time.monotonic() - proxy.CRITICAL_TTL_SECONDS - 1
        body, _ = await ask(client)
        ck("  ...which fails: the last answer, and why", body["entities"] == ["lock.gate"] and "error" in body, body)
        world.update(down=False, delay=30)
        limit, proxy.CRITICAL_READ_SECONDS = proxy.CRITICAL_READ_SECONDS, 0.5
        body, took = await ask(client)
        proxy.CRITICAL_READ_SECONDS = limit
        ck("  ...or never ends: cut at its limit, the last answer given", body["entities"] == ["lock.gate"]
           and "error" in body and took < 2, (body, took))
    finally:
        await client.close()
        proxy.SUPERVISOR = was
        await ha.close()
        shutil.rmtree(data, ignore_errors=True)


asyncio.run(critical_devices())


async def held_stores() -> None:
    """A store's file is read once per change, never once per ask, and every answer is the one a fresh read gives."""
    print("\n  a store read once per change of its file:")
    import hashlib
    data = Path(tempfile.mkdtemp(prefix="vk-once-"))
    (data / "options.json").write_text(json.dumps({"owner_pin": "1234"}))
    (data / "device-config.json").write_text(json.dumps({"recordsKeptDays": 60}))
    fm = data / "fm-data.json"
    real_now, day = time.time, 86400
    iso = lambda ago: datetime.fromtimestamp(real_now() - ago, timezone.utc).isoformat()  # noqa: E731
    # a cleared fault one hour short of its window, a cost 40 days old (kept 60), a fault still open
    closed = iso(proxy.FM_CLEARED_FAULT_RETENTION_DAYS * day - 3600)
    doc = {"tickets": [{"id": "t1", "title": "Pump", "status": "resolved", "resolvedAt": closed, "photoIds": [],
                        "updates": [{"at": closed, "status": "resolved", "kind": "cleared", "by": "Owner"}]},
                       {"id": "t2", "title": "Gate", "status": "open", "photoIds": [], "updates": []}],
           "costs": [{"id": "c1", "at": iso(40 * day), "amount": 1}], "completions": [], "schedules": []}
    fm.write_text(json.dumps(doc))
    client = TestClient(TestServer(proxy.build_app(data_dir=str(data))))
    await client.start_server()
    settled_s, proxy.STORE_SETTLED_S = proxy.STORE_SETTLED_S, 0.2
    was, reads = proxy.FM_DATA.read_status, []
    proxy.FM_DATA.read_status = lambda: (reads.append(1), was())[1]
    days_was, proxy._evidence_retention_days = proxy._evidence_retention_days, RECORDS_DAYS_AS_STORED   # the villa's own

    async def get(role="owner", held=None, path="/fm-data"):
        r = await client.get(path, headers=cookie(role) | ({} if held is None else {proxy.HELD_HEADER: held}))
        return r.status, await r.text()

    def fresh(stored, **beside) -> str:
        """The answer as it is written from the file alone: the text a reader was given before anything was held."""
        return json.dumps({"data": stored, "rev": str(fm.stat().st_mtime_ns), **proxy._fm_retention(), **beside})

    def tag_of(text: str) -> str:
        return hashlib.sha256(text.encode()).hexdigest()[:32]

    def other_process_writes(text: str, same_dates: bool = False) -> None:
        """Another program puts a file in the record's place (a temporary file renamed over it), as a restore does."""
        st = fm.stat()
        (data / "other.tmp").write_text(text)
        if same_dates:
            os.utime(data / "other.tmp", ns=(st.st_atime_ns, st.st_mtime_ns))
        os.replace(data / "other.tmp", fm)

    try:
        first = [await get() for _ in range(3)]
        ck("a file written a moment ago is read at every ask (just under the settling time)",
           len(reads) == 3 and all(t == fresh(doc) for _, t in first), len(reads))
        await asyncio.sleep(0.3)
        del reads[:]
        plain = [await get() for _ in range(5)]
        ck("once settled, five reads of the record read the file once, each given the text a fresh read gives",
           len(reads) == 1 and all((s, t) == (200, fresh(doc)) for s, t in plain), (len(reads), plain[0][1][:80]))
        _, asked = await get(held="")
        tag = tag_of(fresh(doc))
        ck("  ...a reader that asks for a tag: the same text with the tag of that text, the file not read again",
           asked == f'{fresh(doc)[:-1]}, "tag": "{tag}"}}' and len(reads) == 1, asked[-80:])
        same = [await get(held=tag) for _ in range(5)]
        ck("  ...sent back: unchanged, word for word as before, the file not read again", len(reads) == 1 and all(
            t == json.dumps({"unchanged": True, "rev": str(fm.stat().st_mtime_ns), **proxy._fm_retention(), "tag": tag})
            for _, t in same), same[0])
        ck("  ...a guest sending that tag is given its own empty view, never the kept text",
           json.loads((await get("guest", tag))[1]).get("data") == {n: [] for n in proxy.FM_RECORD_COLLECTIONS})
        ck("  ...one copy is kept for the store, whoever asks", proxy.FM_DATA.held() is proxy.FM_DATA.held()
           and len(proxy.FM_DATA.held().memo) <= 3, set(proxy.FM_DATA.held().memo))   # tidied; the pages' text, the Agent's

        # the record's age: the clock moves, the file does not
        expiry = proxy._iso_epoch(closed) + proxy.FM_CLEARED_FAULT_RETENTION_DAYS * day
        del reads[:]
        proxy.time.time = lambda: expiry - 5
        _, before = await get(held=tag)
        proxy.time.time = lambda: expiry + 5
        _, after = await get(held=tag)
        proxy.time.time = real_now
        gone = dict(doc, tickets=doc["tickets"][1:])
        ck("five seconds before a closed fault's window ends it is still in the record (unchanged for who holds it)",
           json.loads(before).get("unchanged") is True and json.loads(before)["tag"] == tag, before[:120])
        ck("  ...five seconds after, it is gone and the tag is a new one, though the file was not read again",
           after == f'{fresh(gone)[:-1]}, "tag": "{tag_of(fresh(gone))}"}}' and not reads, (after[:120], len(reads)))
        _, back = await get(held=tag)
        ck("  ...and with the clock back before it, it is in the record again",
           json.loads(back).get("unchanged") is True and json.loads(back)["tag"] == tag, back[:120])
        (data / "device-config.json").write_text(json.dumps({"recordsKeptDays": 30}))
        _, shorter = await get()
        ck("the records-kept days set shorter: the cost past them is gone at the very next read",
           json.loads(shorter)["data"]["costs"] == [] and json.loads(shorter)["retention"]["recordsDays"] == 30, shorter[-120:])
        (data / "device-config.json").write_text(json.dumps({"recordsKeptDays": 60}))
        ck("  ...set back: it is in the record again", (await get())[1] == fresh(doc))

        # writes: this add-on's own, and another program's
        await asyncio.sleep(0.3)
        await get()
        r = await client.put("/fm-data", headers=cookie("owner"), json={"data": dict(doc, schedules=[{"id": "s1"}])})
        ck("a save through the add-on is what the very next read gives", r.status == 200
           and json.loads((await get())[1])["data"]["schedules"] == [{"id": "s1"}])
        await asyncio.sleep(0.3)
        await get()
        text = fm.read_text()
        swapped = text.replace('"s1"', '"s2"')
        other_process_writes(swapped)
        ck("a file of the same size put in its place by another program is the very next read",
           len(swapped) == len(text) and json.loads((await get())[1])["data"]["schedules"] == [{"id": "s2"}])
        await asyncio.sleep(0.3)
        await get()
        other_process_writes(text.replace('"s1"', '"s3"'), same_dates=True)
        ck("  ...and so is one carrying the same size and the same date as the file it replaced",
           json.loads((await get())[1])["data"]["schedules"] == [{"id": "s3"}])
        await asyncio.sleep(0.3)
        _, held_text = await get()
        ck("  ...which is then read once again and kept", json.loads(held_text)["data"]["schedules"] == [{"id": "s3"}])

        # a file that cannot be read, and none
        fm.write_text("{not json")
        await asyncio.sleep(0.3)
        answers = [json.loads((await get())[1]) for _ in range(2)]
        r = await client.put("/fm-data", headers=cookie("owner"), json={"data": doc})
        ck("a file that cannot be read: an empty record to render, held or not, and a save is refused (409)",
           all(a["data"] == {} for a in answers) and r.status == 409 and fm.read_text() == "{not json", (answers, r.status))
        fm.unlink()
        _, none = await get()
        ck("no file: an empty record at rev 0, never the last file's", json.loads(none)["data"] == {}
           and json.loads(none)["rev"] == "0", none)
        fm.write_text(json.dumps(doc))
        ck("  ...and a file written since is the very next read", (await get())[1] == fresh(doc))
    finally:
        proxy.time.time = real_now
        proxy.STORE_SETTLED_S = settled_s
        proxy.FM_DATA.read_status = was
        proxy._evidence_retention_days = days_was
        await client.close()
        shutil.rmtree(data, ignore_errors=True)


asyncio.run(held_stores())


async def held_feeds() -> None:
    """A page waiting with nothing new reads its feed's file once per change; a press reads the file itself."""
    print("\n  a feed read once per change of its file:")
    data = Path(tempfile.mkdtemp(prefix="vk-feed-"))
    (data / "options.json").write_text(json.dumps({"owner_pin": "1234"}))
    (data / "device-config.json").write_text(json.dumps({"recordsKeptDays": 60}))
    feed_file, real_now, day = data / "announcements.json", time.time, 86400
    iso = lambda ago: datetime.fromtimestamp(real_now() - ago, timezone.utc).isoformat()  # noqa: E731
    oldest = iso(60 * day - 3600)                     # one hour short of the records-kept days
    recs = [{"seq": 1, "at": oldest, "message": "<b>One</b>"}, {"seq": 2, "at": iso(60), "message": "<b>Two</b>"}]
    feed_file.write_text(json.dumps(recs))
    (data / "announcements-last.json").write_text("2")
    client = TestClient(TestServer(proxy.build_app(data_dir=str(data))))
    await client.start_server()
    settled_s, proxy.STORE_SETTLED_S = proxy.STORE_SETTLED_S, 0.2
    wait_s, proxy.ANNOUNCEMENT_WAIT_S = proxy.ANNOUNCEMENT_WAIT_S, 0.05
    days_was, proxy._evidence_retention_days = proxy._evidence_retention_days, RECORDS_DAYS_AS_STORED
    was, reads = proxy.ANNOUNCEMENTS.read_status, []
    proxy.ANNOUNCEMENTS.read_status = lambda: (reads.append(1), was())[1]

    async def get(role="owner", after=None):
        r = await client.get("/announcements" + ("" if after is None else f"?after={after}"), headers=cookie(role))
        return await r.json()

    def other_process_writes(items: list) -> None:
        (data / "other.tmp").write_text(json.dumps(items))
        os.replace(data / "other.tmp", feed_file)

    nothing = {"announcements": [], "last": 2, "first": 1, "kept": [1, 2]}
    try:
        ck("a file written a moment ago is read at every wait (just under the settling time)",
           await get(after=2) == nothing and len(reads) >= 3, len(reads))
        await asyncio.sleep(0.3)
        del reads[:]
        idle = [await get(role, after=2) for role in ("owner", "guest", "ops", "guest", "owner")]
        ck("once settled, five waits with nothing new (a profile without cameras among them) read the file once",
           len(reads) == 1 and all(a == nothing for a in idle), (len(reads), idle[0]))
        ck("  ...and a whole read is given the records as the file holds them", (await get())["announcements"] == recs
           and len(reads) == 1, len(reads))
        proxy.ANNOUNCED.items(), proxy.ANNOUNCED.items()
        ck("  ...while a press and a sweep read the file itself, each time", len(reads) == 3, len(reads))
        ck("  ...one copy is kept for the store", proxy.ANNOUNCEMENTS.held() is proxy.ANNOUNCEMENTS.held()
           and set(proxy.ANNOUNCEMENTS.held().memo) <= {"tidied"}, set(proxy.ANNOUNCEMENTS.held().memo))

        # the records' age: the clock moves, the file does not
        ends = proxy._iso_epoch(oldest) + 60 * day
        del reads[:]
        margin, tidied = proxy.HELD_MARGIN_S, []
        tidy_was = proxy.ANNOUNCED.tidy
        proxy.ANNOUNCED.tidy = lambda items: (tidied.append(1), tidy_was(items))[1]
        try:
            proxy.time.time = lambda: ends - margin - 0.05
            before = await get(after=2)
            ck("just before the held list's last moment (the oldest's end less the margin) it is the answer as held: "
               "the file not read, nothing worked out again", before == nothing and not reads and not tidied,
               (before, len(reads), len(tidied)))
            proxy.time.time = lambda: ends - margin + 0.05
            inside = await get(after=2)
            ck("  ...just after it, what is kept is worked out again (the file still not read), the oldest still kept",
               inside == nothing and not reads and len(tidied) >= 1, (inside, len(reads), len(tidied)))
            proxy.time.time = lambda: ends - 0.05
            ck("  ...a moment before the oldest passes the records-kept days it is still kept",
               await get(after=2) == nothing and not reads, len(reads))
            proxy.time.time = lambda: ends + 0.05
            after = await get(after=2)
        finally:
            proxy.ANNOUNCED.tidy = tidy_was
        proxy.time.time = real_now
        ck("  ...a moment after, it is no longer kept, and it is taken out of the file",
           after == {"announcements": [], "last": 2, "first": 2, "kept": [2]} and on_disk_in(data, "announcements.json") == recs[1:],
           after)

        # writes: this add-on's own, and another program's
        await asyncio.sleep(0.3)
        await get(after=2)

        async def later():
            await asyncio.sleep(0.1)
            await proxy.ANNOUNCED.add(lambda seq: {"seq": seq, "at": iso(0), "message": "<b>Three</b>"})
        proxy.ANNOUNCEMENT_WAIT_S = 5
        t0 = asyncio.get_running_loop().time()
        woken, _ = await asyncio.gather(get(after=2), later())
        proxy.ANNOUNCEMENT_WAIT_S = 0.05
        ck("an announcement kept while a page waits is its answer at once",
           [a["message"] for a in woken["announcements"]] == ["<b>Three</b>"] and woken["kept"] == [2, 3]
           and asyncio.get_running_loop().time() - t0 < 2, woken)
        await asyncio.sleep(0.3)
        await get(after=3)
        now_kept = on_disk_in(data, "announcements.json")
        other_process_writes([dict(a, message="<b>Thr33</b>") if a["seq"] == 3 else a for a in now_kept])
        ck("a file of the same size put in its place by another program is the very next read",
           [a["message"] for a in (await get(after=2))["announcements"]] == ["<b>Thr33</b>"])
        await asyncio.sleep(0.3)
        await get(after=3)
        other_process_writes(now_kept[:1])
        ck("  ...and one with a record taken out: the page is told what is still kept", (await get(after=3))["kept"] == [2])

        # a file that cannot be read, and none
        feed_file.write_text("{not json")
        await asyncio.sleep(0.3)
        ck("a file that cannot be read: no announcement, the last number given still told, held or not",
           [await get() for _ in range(2)] == [{"announcements": [], "last": 3, "first": 4, "kept": []}] * 2, await get())
        feed_file.unlink()
        ck("no file: none, never the last file's", await get() == {"announcements": [], "last": 3, "first": 4, "kept": []})
    finally:
        proxy.time.time = real_now
        proxy.STORE_SETTLED_S, proxy.ANNOUNCEMENT_WAIT_S = settled_s, wait_s
        proxy.ANNOUNCEMENTS.read_status = was
        proxy._evidence_retention_days = days_was
        await client.close()
        shutil.rmtree(data, ignore_errors=True)


asyncio.run(held_feeds())


def held_until_the_margin() -> None:
    """What is worked out from one reading of a store (Reading.derived: the Facility record tidied, a feed's kept list)
    is held until HELD_MARGIN_S before the moment its age changes it: both sides of that moment, and of a clock set
    back."""
    print("\n  what is worked out from a reading is held until the margin before it changes:")
    real_now, made, changes_at = time.time, [], time.time() + 3600
    margin = proxy.HELD_MARGIN_S
    reading = proxy.Reading({"a": 1}, True, kept=True)
    ask = lambda: reading.derived("x", lambda: (made.append(1), len(made))[1], lambda _value, _now: changes_at)  # noqa: E731
    try:
        proxy.time.time = lambda: changes_at - 600
        first = ask()
        proxy.time.time = lambda: changes_at - margin - 0.01
        ck("just before the margin: the answer worked out first, not worked out again", ask() == first and len(made) == 1, len(made))
        proxy.time.time = lambda: changes_at - margin + 0.01
        ck("just inside the margin: worked out again", ask() == 2 and len(made) == 2, len(made))
        proxy.time.time = lambda: changes_at + 0.01
        ck("  ...and after the moment itself, at every ask until a new moment is named", ask() == 3 and ask() == 4, len(made))
        del made[:]
        changes_at += 7200
        proxy.time.time = lambda: changes_at - 600
        ask()
        proxy.time.time = lambda: changes_at - 600 - 0.01
        ck("a clock set back before the moment it was worked out: worked out again", ask() == 2, len(made))
    finally:
        proxy.time.time = real_now


held_until_the_margin()


async def came_back_after_a_write() -> None:
    """A page that comes back (`?after=<last>&wait=0`) is answered from the feed's held reading: what was written or
    erased a moment before it asked is in its answer, on both sides of the settling time (STORE_SETTLED_S, the real
    one: nothing here shortens it)."""
    print("\n  a page that comes back right after a write (the feed's held reading, both sides of the settling time):")
    data = Path(tempfile.mkdtemp(prefix="vk-wake-"))
    (data / "options.json").write_text(json.dumps({"owner_pin": "1234"}))
    (data / "device-config.json").write_text(json.dumps({"recordsKeptDays": 60}))
    feed_file, settled = data / "announcements.json", proxy.STORE_SETTLED_S
    iso = lambda ago: datetime.fromtimestamp(time.time() - ago, timezone.utc).isoformat()  # noqa: E731
    feed_file.write_text(json.dumps([{"seq": 1, "at": iso(120), "message": "<b>One</b>"},
                                     {"seq": 2, "at": iso(60), "message": "<b>Two</b>"}]))
    (data / "announcements-last.json").write_text("2")
    client = TestClient(TestServer(proxy.build_app(data_dir=str(data))))
    await client.start_server()
    days_was, proxy._evidence_retention_days = proxy._evidence_retention_days, RECORDS_DAYS_AS_STORED
    pin_was, proxy._configured_superadmin_pin = proxy._configured_superadmin_pin, lambda: "123456"
    was, reads = proxy.ANNOUNCEMENTS.read_status, []
    proxy.ANNOUNCEMENTS.read_status = lambda: (reads.append(1), was())[1]
    loop = asyncio.get_running_loop()

    async def back(after: int, role: str = "owner") -> tuple[dict, float]:
        """What a page holding up to `after` is told when it comes back, and how long the answer took."""
        t0 = loop.time()
        r = await client.get(f"/announcements?after={after}&wait=0", headers=cookie(role))
        return await r.json(), loop.time() - t0

    def told(body: dict) -> dict:
        return {**body, "announcements": [a["message"] for a in body["announcements"]]}

    async def add(message: str) -> None:
        await proxy.ANNOUNCED.add(lambda seq: {"seq": seq, "at": iso(0), "message": message})

    async def erase(seq: int) -> int:
        r = await client.post("/message-erase", headers=cookie("owner"),
                              json={"feed": "villa", "seq": seq, "elevation": proxy._mint_elevation()})
        return r.status

    async def until_held(after: int) -> bool:
        """Wait out the settling time, then whether five returns read the file once (the reading is held)."""
        await asyncio.sleep(settled + 0.15)
        del reads[:]
        for role in ("owner", "guest", "ops", "guest", "owner"):
            await back(after, role)
        return len(reads) == 1

    try:
        ck("the feed settled: five pages that come back read the file once", await until_held(2), len(reads))

        # a message kept, the page back at once: inside the settling time, the held reading is of the file before it
        await add("<b>Three</b>")
        written = time.time()
        body, took = await back(2)
        ck("a message kept a moment before the page came back is in its answer, at once, with every number kept",
           told(body) == {"announcements": ["<b>Three</b>"], "last": 3, "first": 1, "kept": [1, 2, 3]} and took < 1,
           (told(body), round(took, 2)))
        body, took = await back(2, "guest")
        ck("  ...to a profile without cameras too",
           told(body) == {"announcements": ["<b>Three</b>"], "last": 3, "first": 1, "kept": [1, 2, 3]} and took < 1,
           (told(body), round(took, 2)))
        await asyncio.sleep(max(0, written + settled - 0.3 - time.time()))
        del reads[:]
        body, took = await back(3)
        ck("  ...just under the settling time the file is still read at each return, and nothing new is said at once",
           told(body) == {"announcements": [], "last": 3, "first": 1, "kept": [1, 2, 3]} and took < 1 and bool(reads),
           (told(body), round(took, 2), len(reads)))
        held = await until_held(3)
        body, took = await back(2)
        ck("  ...just over it the reading is held, and it is the one with the message",
           held and told(body) == {"announcements": ["<b>Three</b>"], "last": 3, "first": 1, "kept": [1, 2, 3]}
           and took < 1, (held, told(body), round(took, 2)))

        # a message erased, the page back at once: the held reading still has it
        status = await erase(1)
        body, took = await back(3)
        ck("a message erased a moment before the page came back is no longer among the kept, and the first moved",
           status == 200 and told(body) == {"announcements": [], "last": 3, "first": 2, "kept": [2, 3]} and took < 1,
           (status, told(body), round(took, 2)))
        held = await until_held(3)
        body, _ = await back(3)
        ck("  ...and once settled the held reading is without it",
           held and told(body) == {"announcements": [], "last": 3, "first": 2, "kept": [2, 3]}, (held, told(body)))

        # a message kept and one erased while no page asked; the first return is just over the settling time, and the
        # reading held is the one from before both
        await add("<b>Four</b>")
        status = await erase(2)
        await asyncio.sleep(settled + 0.15)
        del reads[:]
        body, took = await back(3)
        ck("kept and erased while no page asked: the first to come back, just over the settling time, is given the "
           "new message and told the erased one is gone",
           status == 200 and told(body) == {"announcements": ["<b>Four</b>"], "last": 4, "first": 3, "kept": [3, 4]}
           and took < 1 and len(reads) == 1, (status, told(body), round(took, 2), len(reads)))
        body, _ = await back(4, "guest")
        ck("  ...and the next, holding it all, is told so from that one reading",
           told(body) == {"announcements": [], "last": 4, "first": 3, "kept": [3, 4]} and len(reads) == 1,
           (told(body), len(reads)))
    finally:
        proxy.ANNOUNCEMENTS.read_status = was
        proxy._evidence_retention_days, proxy._configured_superadmin_pin = days_was, pin_was
        await client.close()
        shutil.rmtree(data, ignore_errors=True)


asyncio.run(came_back_after_a_write())


async def came_back_same_as_whole() -> None:
    """After a return's read (`?after=<last>&wait=0`) a page holds exactly what a whole read at that moment gives its
    profile, an owner's and a profile's without cameras alike (review, 2026-12-24: a guest kept a ring's photos after
    coming back), in every feed the one door answers: the villa's announcements, VESTA's messages, VESTA's
    conversation. The add-on's real answers, read and held by the page's own code (tests/consistency/page_reads.mjs)."""
    print("\n  a page that came back holds what a whole read gives its profile now, in every feed:")
    import subprocess
    data = Path(tempfile.mkdtemp(prefix="vk-same-"))
    (data / "options.json").write_text(json.dumps({"owner_pin": "1234"}))
    (data / "device-config.json").write_text(json.dumps({"recordsKeptDays": 60}))
    real_now, ahead = time.time, [0.0]
    iso = lambda ago=0.0: datetime.fromtimestamp(proxy.time.time() - ago, timezone.utc).isoformat()  # noqa: E731
    name = lambda n: f"{n:032x}.jpg"  # noqa: E731
    photo = lambda n: [{"id": name(n), "label": "Gate", "at": iso()}]  # noqa: E731
    roles = ("owner", "guest")
    (data / "announcements.json").write_text(json.dumps([
        {"seq": 1, "at": iso(3600), "message": "<b>One</b>\nwords"},
        {"seq": 2, "at": iso(1800), "message": "<b>An older ring</b>\nwords", "photos": photo(2)}]))
    (data / "announcements-last.json").write_text("2")
    (data / proxy.MESSAGES.name).write_text(json.dumps([
        {"seq": 1, "at": iso(3600), "key": "old", "title": "An old card", "to": "Owner", "roles": ["owner"]},
        {"seq": 2, "at": iso(1800), "key": "older-photo", "title": "An older card", "to": "Owner & FM", "photos": photo(12)}]))
    (data / proxy.MESSAGED.mark.name).write_text("2")
    (data / proxy.TURNS.name).write_text(json.dumps([
        {"seq": n, "at": iso(3600), "key": f"q-{role}", "profile": role, "from": "person", "text": "A question"}
        for n, role in enumerate(roles, 1)]))
    (data / proxy.CONVERSED.mark.name).write_text("2")
    client = TestClient(TestServer(proxy.build_app(data_dir=str(data))))
    await client.start_server()
    days_was, proxy._evidence_retention_days = proxy._evidence_retention_days, RECORDS_DAYS_AS_STORED
    pin_was, proxy._configured_superadmin_pin = proxy._configured_superadmin_pin, lambda: "123456"
    proxy.time.time = lambda: real_now() + ahead[0]
    doors = {"announcements": "/announcements", "messages": "/vesta-messages", "turns": "/vesta-conversation"}
    pages = {(feed, role): {"feed": feed, "steps": [], "last": None} for feed in doors for role in roles}
    moments: list[str] = []

    async def ask(feed: str, role: str, query: str = "") -> dict:
        return await (await client.get(doors[feed] + query, headers=cookie(role))).json()

    async def each_reads(moment: str) -> None:
        """Each page's next read (the first: whole; then a return's), and a whole read at the same moment."""
        moments.append(moment)
        for (feed, role), page in pages.items():
            first = page["last"] is None
            body = await ask(feed, role, "" if first else f"?after={page['last']}&wait=0")
            page["steps"].append({"body": body, "full": first, "missed": not first, "whole": await ask(feed, role)})
            page["last"] = body["last"]

    async def ring(n: int, **more) -> None:
        await proxy.ANNOUNCED.add(lambda seq: {"seq": seq, "at": iso(), "message": f"<b>Ring {n}</b>\nwords",
                                               "photos": photo(n), **more}, proxy._announcements_with)

    async def card(key: str, **more) -> dict:
        return await proxy.MESSAGED.add(lambda seq: {"seq": seq, "at": iso(), "key": key, "title": f"Card {key}",
                                                     "to": "Owner", "roles": ["owner"], **more}, proxy._announcements_with)

    async def line(key: str, text: str, photos: list) -> None:
        """VESTA's answer `key` in each profile's conversation, naming `photos` (a notification's, by its name)."""
        for role in roles:
            await proxy.CONVERSED.add(lambda seq: {"seq": seq, "at": iso(), "key": f"{key}-{role}", "profile": role,
                                                   "from": "vesta", "text": text, "photos": photos}, proxy._turns_with)

    async def erase(feed: str, seq: int) -> None:
        await client.post("/message-erase", headers=cookie("owner"),
                          json={"feed": feed, "seq": seq, "elevation": proxy._mint_elevation()})

    try:
        await ring(3, key="ring-a")
        await line("answer-1", "The gate, as the ring shows it", [name(3)])
        await each_reads("opened")
        await each_reads("nothing changed")
        ahead[0] += 600
        await each_reads("a notification that stopped being the current one")
        await ring(4)
        newest = await card("c", photos=photo(13))
        await line("answer-2", "What the card shows", [name(13)])
        await each_reads("a new one")
        replaced = {(feed, role): next(a for a in pages[(feed, role)]["steps"][-1]["whole"][feed]
                                       if str(a.get("key")).startswith(start))
                    for feed, start in (("announcements", "ring-a"), ("messages", "c"), ("turns", "answer-1"))
                    for role in roles}
        await ring(5, key="ring-a")
        await line("answer-1", "The gate, said again", [name(5)])
        newest = await card("c", status=["Reminder sent"])
        await each_reads("one replaced")
        # an older copy of a replaced record, arriving late (an answer that was on its way): never over the newer one
        moments.append("an older copy of the replaced one arriving late")
        for key, old in replaced.items():
            now = pages[key]["steps"][-1]["whole"]
            pages[key]["steps"].append({"body": {**now, key[0]: [old]}, "full": False, "missed": True, "whole": now})
        await erase("villa", 1)
        await erase("vesta", 1)
        for seq in (1, 2):
            await proxy.CONVERSED.remove(seq)
        await each_reads("one erased")
        await erase("vesta", newest["seq"])
        await each_reads("the newest notice erased: the one before it is the current one again")
        await card("d")
        await each_reads("a newer notice took the current place")

        done = subprocess.run(["node", "--no-warnings", "--import", "./tests/consistency/register.mjs",
                               "tests/consistency/page_reads.mjs"], cwd=ROOT, capture_output=True, text=True,
                              input=json.dumps(list(pages.values())))
        told = dict(zip(pages, json.loads(done.stdout))) if done.returncode == 0 and done.stdout else None
        ck("the page's own code read the add-on's answers", told is not None
           and all(len(t) == len(pages[key]["steps"]) for key, t in told.items()), (done.returncode, done.stderr[-400:]))
        said = {"announcements": "the villa's messages", "messages": "VESTA's messages", "turns": "VESTA's conversation"}
        photos = lambda t: {a["seq"]: len(a["photos"]) for a in t["held"]}  # noqa: E731
        for (feed, role), page_told in (told or {}).items():
            who = f"{said[feed]}, {'the owner' if role == 'owner' else 'a profile without cameras'}"
            for moment, t in zip(moments, page_told):
                ck(f"{who}, {moment}: the page holds what a whole read gives now", t["same"] and t["announced"] == 0,
                   (photos(t), {a["seq"]: len(a["photos"]) for a in t["whole"]}, t["announced"]))
        if told:
            ck("  ...those were returns' reads, not whole ones: nothing sent to the owner when nothing changed",
               all(pages[(feed, "owner")]["steps"][1]["body"][feed] == [] for feed in doors)
               and not proxy._may("guest", "viewCameras") and proxy._may("owner", "viewCameras"))
            seen = {feed: [sum(photos(t).values()) for t in told[(feed, "guest")]] for feed in doors}
            # the photos a profile without cameras is told, moment by moment: the current notification's only
            ck("  ...and to the profile without cameras the photos came and went with the current notification, in each feed",
               seen == {"announcements": [1, 1, 0, 0, 0, 0, 0, 1, 0], "messages": [0, 0, 0, 1, 1, 1, 1, 0, 0],
                        "turns": [1, 1, 0, 1, 1, 1, 1, 1, 0]}, seen)
            ck("  ...while the owner is told every photo, whenever",
               [sum(photos(t).values()) for t in told[("turns", "owner")]][:3] == [1, 1, 1]
               and [sum(photos(t).values()) for t in told[("announcements", "owner")]][:3] == [2, 2, 2])
    finally:
        proxy.time.time = real_now
        proxy._evidence_retention_days, proxy._configured_superadmin_pin = days_was, pin_was
        await client.close()
        shutil.rmtree(data, ignore_errors=True)


asyncio.run(came_back_same_as_whole())


async def villa_bridge() -> None:
    """The bridge to the villa's system as a guest's own script meets it (security audit, 2026-12-25): what it sends
    is judged before anything reaches the villa's system, and what it is answered is narrowed. The villa's system is
    a stand-in that keeps every frame and call it receives."""
    from aiohttp import WSMsgType, web as _web
    print("\n  the bridge to the villa's system, over the wire (security audit 2026-12-25):")
    data = Path(tempfile.mkdtemp(prefix="vk-bridge-"))
    (data / "options.json").write_text(json.dumps({"owner_pin": "1234"}))
    received: list = []          # every websocket frame the villa's system got (text or bytes)
    called: list = []            # every REST service call it got
    config = {"latitude": 1.5, "longitude": 2.5, "location_name": "Villa Test", "time_zone": "Asia/Makassar",
              "unit_system": {"temperature": "°C"}, "currency": "EUR", "internal_url": "http://127.0.0.1:8123"}
    devices = [{"id": "d1", "name": "Hub", "area_id": "hall", "manufacturer": "Acme", "model": "P1",
                "connections": [["mac", "aa:bb:cc:00:11:22"]], "configuration_url": "http://127.0.0.1:81/"}]
    states = [{"entity_id": e, "state": "on", "attributes": {}} for e in (
        "light.pool", "binary_sensor.hall_pir", "binary_sensor.front_door", "binary_sensor.villa_occupied", "siren.gate")]

    async def core(request):
        ws = _web.WebSocketResponse()
        await ws.prepare(request)
        async for msg in ws:
            received.append(msg.data)
            if msg.type != WSMsgType.TEXT:
                continue
            try:
                frame = json.loads(msg.data)
            except ValueError:
                continue
            if not isinstance(frame, dict):
                continue
            result = {"get_config": config, "config/device_registry/list": devices, "get_states": states}.get(frame.get("type"))
            await ws.send_json({"id": frame.get("id"), "type": "result", "success": True, "result": result})
        return ws

    async def service(request):
        called.append((request.match_info["domain"], request.match_info["service"], await request.json()))
        return _web.json_response([])

    async def template(request):
        return _web.json_response([])
    fake = _web.Application()
    fake.router.add_get("/core/websocket", core)
    fake.router.add_post("/core/api/services/{domain}/{service}", service)
    fake.router.add_post("/core/api/template", template)
    core_server = TestServer(fake)
    await core_server.start_server()
    was = proxy.SUPERVISOR
    proxy.SUPERVISOR = f"{core_server.host}:{core_server.port}"
    client = TestClient(TestServer(proxy.build_app(data_dir=str(data))))
    await client.start_server()
    classes_was = proxy._SENSOR_CLASSES
    try:
        async def said(ws, frame, binary=False):
            """Send one frame; the answer the page gets, and what the villa's system received for it."""
            before = len(received)
            await (ws.send_bytes(frame) if binary else ws.send_str(frame if isinstance(frame, str) else json.dumps(frame)))
            try:
                answer = (await ws.receive(timeout=0.5 if binary else 5)).data
                answer = json.loads(answer) if isinstance(answer, str) else answer
            except asyncio.TimeoutError:
                answer = None
            await asyncio.sleep(0.05)
            return answer, received[before:]

        for role in ("guest", "ops"):
            ws = await client.ws_connect("/core/websocket", headers=cookie(role))
            answer, got = await said(ws, {"id": 1, "type": "get_states"})
            ck(f"{role}: a command of the allow-list reaches the villa's system and is answered",
               len(got) == 1 and (answer or {}).get("success") is True, (answer, got))
            through = []
            for text in ("not json", '[{"id": 2, "type": "call_service", "domain": "script", "service": "turn_on"}]',
                         '"get_states"', "﻿" + json.dumps({"id": 2, "type": "get_states"})):
                answer, got = await said(ws, text)
                if got or (answer or {}).get("success") is not False or not (answer.get("error") or {}).get("message"):
                    through.append((text[:30], answer, got))
            ck(f"{role}: a frame the server cannot read is refused with a reason, and never reaches the villa's system "
               "(not JSON, a list of commands, a bare value, a mark before the text)", not through, through)
            answer, got = await said(ws, b"\x00\x01binary", binary=True)
            ck(f"{role}: a binary frame is dropped", got == [] and answer is None, (answer, got))
            reached = []
            for n, (d, sv, extra) in enumerate((
                    ("scene", "apply", {"service_data": {"entities": {"siren.gate": "on", "alarm_control_panel.villa": "disarmed"}}}),
                    ("scene", "create", {"service_data": {"scene_id": "x", "entities": {"automation.guard": "off"}}}),
                    ("homeassistant", "toggle", {"target": {"entity_id": "siren.gate"}}),
                    ("homeassistant", "toggle", {"target": {"entity_id": "script.anything"}}),
                    ("homeassistant", "toggle", {"target": {"entity_id": ["light.pool", "automation.guard"]}}),
                    ("light", "turn_on", {"target": {"entity_id": "light.pool, siren.gate"}}),
                    ("light", "turn_off", {}), ("light", "turn_off", {"target": {"area_id": "hall"}}),
                    ("siren", "turn_on", {"target": {"entity_id": "siren.gate"}}))):
                answer, got = await said(ws, {"id": 10 + n, "type": "call_service", "domain": d, "service": sv, **extra})
                if got or (answer or {}).get("success") is not False:
                    reached.append((d, sv, extra))
            ck(f"{role}: no call reaches a siren, an automation, a script or the alarm panel; none without its devices "
               "named one by one", not reached, reached)
            answer, got = await said(ws, {"id": 30, "type": "call_service", "domain": "light", "service": "turn_on",
                                          "target": {"entity_id": "light.pool"}})
            ck(f"{role}: a light named by its id is switched", len(got) == 1 and (answer or {}).get("success") is True, (answer, got))

            answer, _ = await said(ws, {"id": 31, "type": "get_config"})
            ck(f"{role}: the villa's configuration is answered with its name, clock, units and currency only",
               (answer or {}).get("result") == {k: config[k] for k in ("location_name", "time_zone", "unit_system", "currency")},
               answer)
            answer, _ = await said(ws, {"id": 32, "type": "config/device_registry/list"})
            row = ((answer or {}).get("result") or [{}])[0]
            ck(f"{role}: the device list is answered with each device's name and room, no maker, model, address or page",
               (row.get("id"), row.get("name"), row.get("area_id")) == ("d1", "Hub", "hall")
               and not any(w in json.dumps(answer) for w in ("Acme", "P1", "aa:bb", "127.0.0.1:81")), answer)
            await ws.close()

            refused, before = [], len(called)
            for d, sv, body in (("scene", "apply", {"entities": {"siren.gate": "on"}}),
                                ("homeassistant", "toggle", {"entity_id": "siren.gate"}),
                                ("homeassistant", "toggle", {"entity_id": "automation.guard"}),
                                ("light", "turn_on", {}), ("light", "turn_on", {"area_id": "hall"})):
                r = await client.post(f"/core/api/services/{d}/{sv}", headers=cookie(role), json=body)
                refused.append(r.status)
            r = await client.post("/core/api/services/light/turn_on", headers=cookie(role), data=b"not json")
            refused.append(r.status)
            ck(f"{role}: the same calls over REST answer 403 and never reach the villa's system",
               refused == [403] * 6 and len(called) == before, (refused, called[before:]))
            r = await client.post("/core/api/services/light/turn_on", headers=cookie(role), json={"entity_id": "light.pool"})
            ck(f"{role}:   ...a light named by its id is switched, its body passed on as sent",
               r.status == 200 and called[before:] == [("light", "turn_on", {"entity_id": "light.pool"})], (r.status, called[before:]))

        ws = await client.ws_connect("/core/websocket", headers=cookie("owner"))
        answer, got = await said(ws, {"id": 1, "type": "get_config"})
        ck("the owner is answered the villa's configuration whole", (answer or {}).get("result") == config, answer)
        answer, got = await said(ws, "not json")
        ck("  ...and the owner's frames are passed on as before", got == ["not json"], got)
        await ws.close()

        # who is home: the sensors a guest's screens show, by the villa's own settings
        proxy._SENSOR_CLASSES = {"binary_sensor.hall_pir": "motion", "binary_sensor.front_door": "door",
                                 "binary_sensor.villa_occupied": "occupancy"}

        async def seen(role):
            ws = await client.ws_connect("/core/websocket", headers=cookie(role))
            answer, _ = await said(ws, {"id": 1, "type": "get_states"})
            await ws.close()
            return [e["entity_id"] for e in (answer or {}).get("result") or []]
        ck("a guest is relayed the light and the door sensor, not the motion sensor, the presence sensor or the siren",
           await seen("guest") == ["light.pool", "binary_sensor.front_door"], await seen("guest"))
        ck("  ...the facility manager every sensor (never the siren, the owner's)",
           await seen("ops") == [s["entity_id"] for s in states if not s["entity_id"].startswith("siren.")], await seen("ops"))
        r = await client.put("/device-config", headers=cookie("owner"), json={"config": {
            "presenceSensor": "binary_sensor.villa_occupied",
            "entityMap": {"lock.front": {"entityId": "lock.front", "type": "lock", "linkedEntityId": "binary_sensor.hall_pir"}}}})
        ck("once the owner's settings name the presence sensor, and link the motion sensor to a door the guest sees, "
           "the guest is relayed both",
           r.status == 200 and await seen("guest") == ["light.pool", "binary_sensor.hall_pir", "binary_sensor.front_door",
                                                       "binary_sensor.villa_occupied"], (r.status, await seen("guest")))
    finally:
        proxy.SUPERVISOR = was
        proxy._SENSOR_CLASSES = classes_was
        await client.close()
        await core_server.close()
        shutil.rmtree(data, ignore_errors=True)


asyncio.run(villa_bridge())


async def photos_and_reports() -> None:
    """A guest's photos and reports over HTTP (security audit K1-M2 / K2-6 / K1-6): what is refused is refused by the
    add-on with its reason, and what is under each limit lands."""
    print("\n  a guest's photos and reports, over HTTP:")
    data = Path(tempfile.mkdtemp(prefix="vk-photos-"))
    (data / "options.json").write_text(json.dumps({"owner_pin": "1234"}))
    client = TestClient(TestServer(proxy.build_app(data_dir=str(data))))
    await client.start_server()
    jpeg = b"\xff\xd8\xff" + b"0" * 100
    folder = data / proxy.FM_EVIDENCE_NAME

    async def upload(role, photo_id, body=jpeg):
        r = await client.post(f"/fm-evidence?id={photo_id}", headers=cookie(role), data=body)
        return r.status, (await r.json()).get("error")

    async def report(role, ticket):
        r = await client.get("/fm-data", headers=cookie(role))
        got = await r.json()
        r = await client.put("/fm-data", headers=cookie(role), json={
            "data": {**got["data"], "tickets": got["data"]["tickets"] + [ticket]}, "rev": got["rev"]})
        return r.status, (await r.json()).get("error")
    try:
        ck("a guest's photo is kept", await upload("guest", "guest-photo-1") == (200, None)
           and (folder / "guest-photo-1.jpg").read_bytes() == jpeg)
        other = b"\xff\xd8\xff" + b"1" * 50
        status, why = await upload("guest", "guest-photo-1", other)
        ck("the same id sent again by a guest is refused with its reason, and the stored photo is untouched",
           (status, why) == (409, "A photo with this id is already stored: it was not replaced.")
           and (folder / "guest-photo-1.jpg").read_bytes() == jpeg, (status, why))
        ck("  ...sent by the facility manager it replaces the photo",
           await upload("ops", "guest-photo-1", other) == (200, None) and (folder / "guest-photo-1.jpg").read_bytes() == other)

        limit = proxy.FM_EVIDENCE_WAITING_MAX_FILES
        sent = [await upload("guest", f"guest-photo-{i}") for i in range(2, limit + 1)]
        ck(f"a guest's photos up to {limit} waiting for a report are kept", sent == [(200, None)] * (limit - 1), sent[-3:])
        status, why = await upload("guest", "guest-photo-over")
        ck("  ...the next is refused with its reason, and nothing is written",
           (status, why) == (429, "Too many photos are waiting to be added to a report: try again later.")
           and not (folder / "guest-photo-over.jpg").exists() and len(list(folder.iterdir())) == limit, (status, why))
        ck("  ...while the facility manager's and the owner's are still kept",
           await upload("ops", "ops-photo-1") == (200, None) and await upload("owner", "owner-photo-1") == (200, None))
        base = {"status": "open", "reportedBy": "guest", "resolvedAt": None, "title": "Tap drips"}
        status, why = await report("guest", {**base, "id": "g1", "photoIds": [f"guest-photo-{i}" for i in range(1, 6)]})
        ck("  ...and once the guest's report names five of them, the guest's next photo is kept",
           (status, why) == (200, None) and await upload("guest", "guest-photo-next") == (200, None), (status, why))

        def sized(ticket, size):
            out = {**ticket, "description": ""}
            return {**out, "description": "d" * (size - proxy._fm_record_bytes(out))}
        cap = proxy.FM_GUEST_REPORT_MAX_BYTES
        status, why = await report("guest", sized({**base, "id": "g2"}, cap + 1))
        ck(f"a guest's report one byte over {cap} is refused, and the guest is told why",
           (status, why) == (403, "This report is too long: shorten its text and send it again."), (status, why))
        ck(f"  ...one of exactly {cap} bytes lands", await report("guest", sized({**base, "id": "g2"}, cap)) == (200, None))
        waiting = proxy.FM_GUEST_MAX_OPEN_REPORTS
        sent = [await report("guest", {**base, "id": f"g{i}"}) for i in range(3, waiting + 1)]
        ck(f"  ...and reports up to {waiting} waiting open land", sent == [(200, None)] * (waiting - 2), sent[-2:])
        status, why = await report("guest", {**base, "id": "g-over"})
        ck("  ...the next is refused, and the guest is told why",
           (status, why) == (403, f"{waiting} reports are already waiting to be handled: no more can be added for now."),
           (status, why))
        cap = proxy.FM_RECORD_MAX_BYTES
        own = {"id": "o1", "status": "open", "reportedBy": "owner"}
        status, why = await report("ops", sized(own, cap + 1))
        ck(f"the facility manager's fault one byte over {cap} is refused with its reason",
           status == 400 and f"tickets o1 holds too much text (more than {cap // 1000} kB)" in (why or ""), (status, why))
        ck(f"  ...one of exactly {cap} bytes lands, and the next save too",
           await report("ops", sized(own, cap)) == (200, None)
           and await report("ops", {"id": "o2", "status": "open", "reportedBy": "owner"}) == (200, None))
    finally:
        await client.close()
        shutil.rmtree(data, ignore_errors=True)


asyncio.run(photos_and_reports())


if FAIL:
    print(f"\n❌ {FAIL} store-door check(s) failed")
    sys.exit(1)
print("\n✅ the store doors hold")

