"""One visit, one story (owner, 2026-11-06, #125-P1 and #126-P1): the evening of 06/11 18:19–18:53 replayed as the villa's
visit automation will send it — its first step "opened", every later one "step", with its `visit` record — through
the real path: the events as the engine receives them (on_ha_event), the alert desk's `desk.py` as the engine runs it,
every chat's copy, the photo sheet, the villa told through its script, the siren's request, the tablet's card. Then a
break-in, VESTA restarted mid-visit, VESTA back after the villa held the visit, and the two generic fixes (a card
already replaced never taken over again; a reopened alert's count). Synthetic villa: every id invented."""
from __future__ import annotations

import asyncio
import base64
import io
import json
import os
import re
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest

from ha_fake import FakeHA, tool
from vesta_agent import background
from helpers import bottom, recipients, make_agent, restarted, siren_question, story, together
from kiosk_fake import FakeKiosk
from vesta_agent import sheet, status_story
from vesta_agent.roster import Roster
from vesta_shared import kiosk_told
from vesta_shared.knowledge_pack import build_pack
from vesta_shared.store import Store

pytestmark = pytest.mark.usefixtures("one_reminder")      # its cards are read with a reminder on them

OWNER, FM = 111, 222
RULE, UID = "automation.critical_presence_guard_example", "9900"
# the tell script is the one the villa's visit package defines (homeassistant/packages/vesta_visit.yaml): the Agent
# runs no other (actions.Actions.tell_villa)
RECORD, SCRIPT = "sensor.example_visit", "script.vesta_visit_tell"
EMPTY_SENSOR, SIREN = "binary_sensor.example_villa_empty", "switch.example_siren"
PARKING, ENTRANCE, WATERWALL = "binary_sensor.example_parking_motion", "binary_sensor.example_entrance_motion", \
    "binary_sensor.example_waterwall_motion"
DOOR_MOTION, LIVING, LOCK = "binary_sensor.example_door_motion", "binary_sensor.example_living_motion", "lock.example_entrance"
GARDEN_DOOR = "binary_sensor.example_garden_door"
ROOM_PERSON = "binary_sensor.example_server_person"
PARKING_CAM = "camera.example_parking"
NAMES = {PARKING: "Parking", ENTRANCE: "Entrance Left", WATERWALL: "Waterwall Buddha", DOOR_MOTION: "Main House Door",
         LIVING: "Living Room Motion", LOCK: "Outdoor entrance Lock", GARDEN_DOOR: "Garden Door",
         ROOM_PERSON: "Server Room Person"}
REGISTRY = {"areas": [{"area_id": "parking", "name": "Parking"}, {"area_id": "living", "name": "Living Room"}],
            "entities": [{"entity_id": PARKING, "name": "Parking", "area_id": "parking", "device_class": "motion"},
                         {"entity_id": PARKING_CAM, "name": "Parking Camera", "area_id": "parking"}]}
STRENGTH = ("lock", "door", "person", "inside", "motion")
DAY = "2026-11-06"     # the evening replayed; a test the clock judges dates its visit by just_past (never expires)
TICKET_RE = r"(?:\d\d/\d\d(?:/\d{4})? )?\d\d:\d\d"
#: A moment of today's clock under the replayed evening's card (DAY): its day said before its time, as every Status
#: moment of another day ("on 14/12 at 13:05")
ANOTHER_DAY = r"on \d\d/\d\d at \d\d:\d\d"
#: A moment after "on" or "at", on the alert's day or another: "at 18:40", "on 14/12 at 13:05"
WHEN_RE = r"(?:at \d\d:\d\d|on \d\d/\d\d at \d\d:\d\d)"


def at(hms: str) -> str:
    return f"{DAY}T{hms}+00:00"


def just_past(hms: str, now: datetime | None = None) -> str:
    """The latest day ("YYYY-MM-DD", UTC) whose `hms` is already past: a visit dated so (DAY) that ends at `hms` ended
    less than a day ago, whatever day the test runs — a fixed date compared with the real clock expires (a test of
    06/11 failed from 07/11 on)."""
    now = now or datetime.now(timezone.utc)
    h, m, s = (int(x) for x in hms.split(":"))
    return (now - timedelta(hours=h, minutes=m, seconds=s)).date().isoformat()


class Visit:
    """The villa's visit record, as its automation fires it at each step (the agreed `visit` object)."""

    def __init__(self, cards=((OWNER, 500), (FM, 501)), owner="vesta", media=None):
        self.steps, self.photos, self.owner, self.media = [], [], owner, media
        self.messages = [{"entity_id": f"notify.example_{c}", "chat_id": c, "message_id": m, "role": "card"} for c, m in cards]
        self.id = f"critical_presence_guard_example-{1793000000}"
        self.answered = self.reminded_at = None

    def add(self, kind, eid, hms, how=None, photo=False, area=None):
        s = {"seq": len(self.steps) + 1, "kind": kind, "entity_id": eid, "name": NAMES[eid], "at": at(hms),
             **({"area": area} if area else {}), **({"how": how} if how else {})}
        self.steps.append(s)
        if photo and self.media is not None:
            path = self.media / f"vesta_alert_{eid.split('.')[1]}_{hms.replace(':', '')}.jpg"
            jpeg(path)
            self.photos.append({"path": str(path), "camera": f"camera.example_{eid.split('.')[1]}", "camera_name": NAMES[eid],
                                "entity_id": eid, "kind": kind, "at": at(hms)})
        return s

    def strongest(self):
        kinds = [k for k in STRENGTH if any(s["kind"] == k for s in self.steps)]
        first = next(s for s in self.steps if s["kind"] == kinds[0])
        return {k: first[k] for k in ("kind", "entity_id", "name", "at")}

    def event(self, phase="step", **more):
        top = self.strongest()
        label = "Activity while the villa is empty" if top["kind"] == "motion" else f"{top['name']} opened while the villa is empty"
        last = self.steps[-1]
        visit = {"record": RECORD, "tell_script": SCRIPT, "seq": last["seq"], "opened_at": self.steps[0]["at"],
                 "last_at": last["at"], "closes_at": (datetime.fromisoformat(last["at"]) + timedelta(minutes=30)).isoformat(),
                 "step": last, "strongest": top, "steps": list(self.steps), "photos": list(self.photos),
                 "messages": list(self.messages), "owner": self.owner, "answered": self.answered,
                 "reminded_at": self.reminded_at}
        return {"blueprint": "critical_presence_guard", "rule_id": RULE, "rule_uid": UID, "incident_id": self.id,
                "phase": phase, "priority": "P1", "label": label, "entities": sorted({s["entity_id"] for s in self.steps}),
                "summary": label, "timestamp": more.pop("timestamp", last["at"]), "occupancy": "empty", "visit": visit, **more}


def jpeg(path):
    from PIL import Image
    buf = io.BytesIO()
    Image.new("RGB", (64, 48), (90, 120, 160)).save(buf, "JPEG")
    path.write_bytes(buf.getvalue())


class Writer:
    """The villa's write side: every script VESTA runs, recorded."""
    calls: list = []

    def __init__(self):
        pass

    def call_service(self, domain, service, data):
        Writer.calls.append((domain, service, data))


@pytest.fixture
def media(tmp_path, monkeypatch):
    d = tmp_path / "media" / "vesta"
    d.mkdir(parents=True)
    monkeypatch.setattr(sheet, "MEDIA", str(tmp_path / "media"))
    return d


@pytest.fixture
def kiosk():
    return FakeKiosk()


def villa(tmp_path, kiosk, empty="on", owners=((OWNER, "Owner"),), languages=None):
    import base64
    buf = io.BytesIO()
    from PIL import Image
    Image.new("RGB", (64, 48), (10, 10, 10)).save(buf, "JPEG")
    v = make_agent(tmp_path, {"act_enabled": True, "siren_entity": SIREN, "allowed_services": {"switch.turn_on": "owner"}},
                   roster=Roster.of(owner=list(owners), fm=[(FM, "Wayan")], languages=languages), skills=["alert-desk"],
                   reader=FakeHA(tools=[tool("ha_get_state")], states={EMPTY_SENSOR: {"entity_id": EMPTY_SENSOR, "state": empty}},
                                 images={PARKING_CAM: base64.b64encode(buf.getvalue()).decode()}), kiosk=kiosk)
    with open(v.s.pack_path, "w", encoding="utf-8") as f:
        f.write(build_pack(REGISTRY, []).to_json())
    kiosk_told.save(v.s.pack_path, "villaEmptySensor", EMPTY_SENSOR)
    Writer.calls = []
    v.actions.writer_factory = Writer
    for c, m in ((OWNER, 500), (FM, 501)):
        v.tg.with_photo.add((c, m))                 # the villa's cards: its photo messages
    return v


def past_evenings(v):
    """The same automation's alert on the three evenings before (3, 4 and 5 November), as the old way filed them."""
    store = Store(v.s.store_path)
    day = datetime.fromisoformat(DAY)
    for back, hm in ((3, "18:33"), (2, "18:31"), (1, "18:18")):
        when = f"{(day - timedelta(days=back)).date().isoformat()}T{hm}:00+00:00"
        iid = store.new_incident(f"rule:{UID}|{PARKING}", RULE, PARKING, "P1", {"message": "Activity"}, when)
        store.update_incident(iid, closed_at=when, state="resolved")


def play(v, *steps):
    async def go():
        for s in steps:
            await s(v)
        await background.idle("kiosk push")
    asyncio.run(go())


def send(ev):
    async def step(v):
        await v.on_ha_event("vesta_critical_event", ev)
    return step


async def tick(v, minutes):
    sk = v.skills.get("alert-desk")
    when = (datetime.now(timezone.utc) + timedelta(minutes=minutes)).isoformat()
    await v.run_code_job(sk, f"desk.py tick --now {when}", 60)


def copy(v, chat, iid=1):
    return v.state.incident_message(iid, chat)


def lines(v, chat, iid=1):
    """Chat `chat`'s copy of the visit: its story as it keeps it (every step, then where it stands: helpers.story); its Telegram message
    shows where it stands alone, its ONE bottom line, no "Status:" (owner, 2026-12-07)."""
    text = copy(v, chat, iid)["text"]
    st = [ln for ln in story(v, chat, iid) if ln.strip()]
    assert "Status:" not in text and st and bottom(text) in st, (text, st)
    return st


def told(v):
    """What the villa's script was told, in order."""
    return [d for dom, svc, d in Writer.calls if dom == "script" and svc == SCRIPT.split(".")[1]]


def evening(v, media, prio="P1"):
    """06/11 18:19–18:37, step by step, sent with priority `prio`; returns the visit."""
    vi = Visit(media=media)
    vi.add("motion", PARKING, "18:19:58")
    vi.add("motion", PARKING, "18:20:16", photo=True)
    play(v, send({**vi.event("opened"), "priority": prio}))
    for kind, eid, hms, extra in (("motion", PARKING, "18:34:10", {}), ("motion", ENTRANCE, "18:34:47", {"photo": True}),
                                  ("motion", WATERWALL, "18:34:55", {"photo": True}),
                                  ("lock", LOCK, "18:35:40", {"how": "lock"}),
                                  ("motion", DOOR_MOTION, "18:35:41", {"photo": True}), ("relock", LOCK, "18:36:32", {}),
                                  ("inside", LIVING, "18:36:50", {"photo": True, "area": "Living Room"})):
        vi.add(kind, eid, hms, **extra)
        play(v, send({**vi.event(), "priority": prio}))
    return vi


# ---------------------------------------------------------------------------------------------- the evening of 06/11
def test_the_evening_of_06_11_is_one_alert_one_message_per_chat_one_story(tmp_path, kiosk, media):
    v = villa(tmp_path, kiosk)
    past_evenings(v)
    evening(v, media)
    store = Store(v.s.store_path)
    visits = [i for i in store.incidents(open_only=False) if i["key"] == f"rule:{UID}|visit"]
    assert [i["id"] for i in visits] == [4], "one visit, one number"
    for chat in (OWNER, FM):
        st = lines(v, chat, 4)
        assert st[0] == "- Seen at Parking, 18:19–18:20", st
        assert "- Same time as the last 4 evenings (18:18–18:33)" in st, st
        assert "- Seen at Parking → Entrance Left → Waterwall Buddha → Main House Door, 18:34–18:35" in st, st
        # its stronger step rang: said on its own line, never a line of its own (owner, 2026-11-07, drill #135)
        assert "- Outdoor entrance Lock unlocked, not by the villa's system, 18:35, locked again 18:36: alert sent again " \
               "(to: Owner & FM)" in st, st
        assert "- Someone is inside (Living Room) at 18:36" in st, st
        assert not [ln for ln in st if "Still-there" in ln or "Cleared" in ln], st
        assert sum(ln.startswith("- Seen at") for ln in st) == 2, st
        text = copy(v, chat, 4)["text"]
        assert text.startswith("#4-P1, New\n") and "Someone opened the " in text
        # the card sent again with the sheet as its picture, the villa's card gone; the card's state the short one
        assert not [ln for ln in st if "Stronger signal sent" in ln], st
        assert re.fullmatch(r"⚠️ New alert, monitoring until \d\d:\d\d", st[-1]), st     # owner, 2026-11-07
    assert (OWNER, 500) in v.tg.deleted and (FM, 501) in v.tg.deleted
    # one message per chat: every copy VESTA posted but the card is gone
    for chat in (OWNER, FM):
        posted = [i for i, (c, _t, _k) in enumerate(v.tg.sent, start=1001) if c == chat]
        alive = [m for m in posted if (chat, m) not in v.tg.deleted]
        card = copy(v, chat, 4)["mid"]
        assert card in alive
        others = [m for m in alive if m != card]
        # the siren's question is on the card itself (owner, 2026-11-08, #154): no other live message in any chat
        assert others == [], (chat, others)
    # quiet steps were edits (the sheet and the story), never a new message: VESTA sent per chat the card again once
    # (the lock) and, in the owner's, once more for the siren's question — each of them rings
    assert len([s for s in v.tg.sent if s[0] == FM]) == 1
    assert len([s for s in v.tg.sent if s[0] == OWNER]) == 2 and not v.tg.silent
    assert not [t for _c, t, _k in v.tg.sent if t.startswith("Camera snapshot")], "no separate snapshot message"
    assert v.tg.media_edits, "the sheet replaced the villa's card's picture in place"
    # the villa told the cards each chat shows, that VESTA holds the visit, each step acknowledged
    last = told(v)[-1]
    assert last["owner"] == "vesta" and last["record"] == RECORD and last["ack_seq"] == 9 and last["name"] == "#4-P1"
    assert sorted((m["chat_id"], m["message_id"]) for m in last["messages"]) == \
        sorted((c, copy(v, c, 4)["mid"]) for c in (OWNER, FM))
    # the tablet: VESTA's card takes the visit's announcement by its key
    card = kiosk.messages["incident:4"]
    assert f"visit:{Visit().id}" in card["takes"], card
    assert any("Someone is inside (Living Room) at 18:36" in ln for ln in card["status"])


def siren_row(kb):
    """The siren's buttons on a copy's keyboard: [(label, callback data)]."""
    return [(b["text"], b["callback_data"]) for r in (kb or {}).get("inline_keyboard") or [] for b in r
            if str(b.get("callback_data") or "").startswith("a:")]


def press_siren(v, chat, user, aid, yn="y", cb="cb"):
    async def go(v):
        await v.on_ha_event("telegram_callback", {"id": cb, "data": f"a:{aid}:{yn}", "chat_id": chat, "user_id": user,
                                                  "message": {"message_id": copy(v, chat)["mid"], "chat": {"id": chat}},
                                                  "bot": {"id": 8000, "username": "Villa_Test_bot"}})
    return go


def test_the_siren_question_is_on_the_owners_card_never_a_message_of_its_own(tmp_path, kiosk, media):
    # owner, 2026-11-08, visit #154: the card rang, then a separate "Approval request … Turn on Siren Alarm switch?"
    # replying to it rang. Now two buttons on the owner's copy of the card, the question a line of its Status
    v = villa(tmp_path, kiosk)
    evening(v, media)
    (ap,) = v.state.approvals_in("pending")
    assert not [t for _c, t, _k in v.tg.sent if t.startswith("Approval")], "no message of its own"
    owner_kb, fm_kb = (v.state.incident_message(1, c).get("kb") for c in (OWNER, FM))
    assert siren_row(owner_kb) == [("🔕", f"a:{ap['id']}:n"), ("🚨", f"a:{ap['id']}:y")], owner_kb
    # owner, 2026-12-31, live #404: three lines, words among icons. One line of icons, the siren's the very last
    shown = [[b["text"] for b in r] for r in owner_kb["inline_keyboard"]]
    assert len(shown) == 1 and shown[0][:4] == ["✅", "👌", "🎫", "🆘"] and shown[0][-2:] == ["🔕", "🚨"], shown
    # a sentence naming a pressed button says its words, never its icon
    assert [v.buttons.worded(b)["text"] for b in owner_kb["inline_keyboard"][0]][-2:] == ["No siren", "Sound siren"]
    assert siren_row(fm_kb) == [], "the facility manager's copy never carries it"
    assert not [b for b in kiosk.messages["incident:1"].get("buttons") or [] if b["kind"] == "a"], "nor the tablet's"
    # it rang: the owner's card was sent again with it (the lock rang again later), never silently
    assert any(siren_row(k) for c, _t, k in v.tg.sent if c == OWNER) and not v.tg.silent
    # the parking camera showed nothing within the siren's window: snapped into the sheet, never a message of its own
    assert any(n == "ha_get_camera_image" for n, _a in v.reader.calls)
    assert v.state.visit_snaps(1) and not [t for _c, t, _k in v.tg.sent if "Camera snapshot" in t]
    # Telegram and the tablet show the same photos (#154, 2026-11-08): the snapshot on the tablet's card too, by its
    # path in the villa's media folder like the villa's photos (#181), in the one list Telegram's "All photos" sends
    shown = kiosk.messages["incident:1"]["photos"]
    want = v.visits.every_photo(1)
    assert [(p["label"], p["at"]) for p in shown] == [(p["label"], p["at"]) for p in want] and len(shown) > 1, shown
    (snap,) = [p for p in shown if p["label"] == v.state.visit_snaps(1)[0]["label"]]
    assert snap["path"].startswith(str(media) + "/") and open(snap["path"], "rb").read(2) == b"\xff\xd8", snap
    for chat in (OWNER, FM):
        (line,) = [ln for ln in lines(v, chat, 1) if "Siren offered" in ln]
        assert re.fullmatch(rf"- Siren offered to the Owner {ANOTHER_DAY}: waiting for your answer", line), line
    # asked once per visit, whatever came after (four more steps, two sources each time)
    assert len(v.state.approvals_in("pending")) == 1


def camera_view():
    """What a camera shows: a full-size picture that compresses badly (noise), as base64."""
    from PIL import Image
    buf = io.BytesIO()
    Image.frombytes("RGB", (1280, 720), os.urandom(1280 * 720 * 3)).save(buf, "JPEG", quality=90)
    return base64.b64encode(buf.getvalue()).decode()


def test_every_siren_snapshot_reaches_the_tablets_card_by_path_however_many_cameras(tmp_path, kiosk, media):
    # owner, 2026-11-15, live #181: two of VESTA's own siren snapshots were left off the VESTA UI card ("too large"):
    # they were sent as pictures within a size budget. Saved in the villa's media folder, each goes by path
    v = villa(tmp_path, kiosk)
    vi = evening(v, media)
    cams = [f"camera.example_view{i}" for i in range(8)]
    for cam in cams:
        v.reader.images[cam] = camera_view()
    assert asyncio.run(v.visits.snap(1, cams)) == len(cams)
    vi.add("motion", PARKING, "18:37:30")
    play(v, send(vi.event()))
    snaps = v.state.visit_snaps(1)
    assert {s["camera"] for s in snaps} == {PARKING_CAM, *cams}
    shown = {p["path"] for p in kiosk.messages["incident:1"]["photos"]}
    assert {s["path"] for s in snaps} <= shown, "every snapshot on the card"
    assert all(os.path.dirname(s["path"]) == str(media) and os.path.isfile(s["path"]) for s in snaps), snaps
    assert not os.path.exists(os.path.join(v.s.out_dir, "visits")), "nothing in the Agent's own folder"


def test_a_camera_snapped_twice_in_a_visit_keeps_one_file(tmp_path, kiosk, media):
    v = villa(tmp_path, kiosk)
    evening(v, media)
    (first,) = [s["path"] for s in v.state.visit_snaps(1) if s["camera"] == PARKING_CAM]
    assert os.path.isfile(first)
    asyncio.run(v.visits.snap(1, [PARKING_CAM]))
    files = sorted(f for f in os.listdir(media) if f.startswith("vesta_snap_1_example_parking_"))
    (now,) = [s["path"] for s in v.state.visit_snaps(1) if s["camera"] == PARKING_CAM]
    assert [os.path.join(str(media), f) for f in files] == [now], files


def test_snapshots_kept_in_the_agents_own_folder_move_to_the_media_folder_at_start(tmp_path, kiosk, media):
    # an Agent before 0.12.518 kept its snapshots in its own folder (out_dir/visits), flagged "own"
    v = villa(tmp_path, kiosk)
    vi = Visit(media=media)
    vi.add("motion", PARKING, "18:20:16", photo=True)
    play(v, send(vi.event("opened")))
    old = os.path.join(v.s.out_dir, "visits")
    os.makedirs(os.path.join(old, "1"))
    os.makedirs(os.path.join(old, "7"))
    jpeg(Path(old, "1", "example_parking.jpg"))
    jpeg(Path(old, "7", "example_left_over.jpg"))
    v.state.set_visit_snaps(1, [
        {"path": os.path.join(old, "1", "example_parking.jpg"), "label": "Parking Camera", "at": at("18:21:05"),
         "camera": PARKING_CAM, "own": True},
        {"path": os.path.join(old, "1", "example_gone.jpg"), "label": "Gone", "at": at("18:21:05"),
         "camera": "camera.example_gone", "own": True}])
    for _ in range(2):                                   # a second start finds nothing more to move
        v = restarted(v)
        (snap,) = v.state.visit_snaps(1)
        assert snap["path"] == str(media / "vesta_snap_1_example_parking_20261106_182105.jpg") and "own" not in snap
        assert os.path.isfile(snap["path"]) and not os.path.exists(old), "no photo left in the Agent's own folder"
        assert snap["path"] in [p["path"] for p in v.visits.every_photo(1)]


def test_the_siren_on_the_card_needs_the_owners_own_press(tmp_path, kiosk, media):
    # rules: The siren needs a human, always. Pressed from the facility manager's chat, or by the facility manager in
    # the owner's: nothing sounds, it still waits. Unanswered: it expires, its buttons go, nothing sounds
    v = villa(tmp_path, kiosk)
    evening(v, media)
    (ap,) = v.state.approvals_in("pending")
    play(v, press_siren(v, FM, FM, ap["id"]))
    assert ("cb", "This button belongs to another chat.") in v.tg.toasts
    play(v, press_siren(v, OWNER, FM, ap["id"]))
    assert v.state.approval(ap["id"])["status"] == "pending" and not [c for c in Writer.calls if c[0] == "switch"]
    asyncio.run(v.approvals.expire(datetime.now(timezone.utc) + timedelta(hours=2)))
    assert v.state.approval(ap["id"])["status"] == "expired"
    assert siren_row(v.state.incident_message(1, OWNER).get("kb")) == [], "its buttons gone"
    # ...on Telegram too: the owner's card's last edit carries no siren button
    last = max(i for i, (c, m, _t) in enumerate(v.tg.edits) if (c, m) == (OWNER, copy(v, OWNER, 1)["mid"]))
    assert siren_row(v.tg.edit_keyboards[last]) == [] and v.tg.edit_keyboards[last], v.tg.edit_keyboards[last]
    (line,) = [ln for ln in lines(v, OWNER, 1) if "Siren offered" in ln]
    assert re.fullmatch(rf"- Siren offered to the Owner {ANOTHER_DAY}, expired {ANOTHER_DAY}: nothing was done", line), line
    assert v.state.siren_stop() is None and not [c for c in Writer.calls if c[0] == "switch"]
    # a press after that sounds nothing either
    play(v, press_siren(v, OWNER, OWNER, ap["id"]))
    assert not [c for c in Writer.calls if c[0] == "switch"]


def press_alert(v, chat, user, option, cb):
    async def go(v):
        await v.on_ha_event("telegram_callback", {"id": cb, "data": f"i:1:{option}", "chat_id": chat, "user_id": user,
                                                  "message": {"message_id": copy(v, chat)["mid"], "chat": {"id": chat}},
                                                  "bot": {"id": 8000, "username": "Villa_Test_bot"}})
    return go


def desk_words(key: str) -> dict:
    """The alert desk's own words for `key`, by language (its words.yaml as shipped)."""
    import yaml
    with open(os.path.join(os.path.dirname(__file__), "..", "starter", "skills", "alert-desk", "words.yaml"),
              encoding="utf-8") as f:
        return yaml.safe_load(f)[key]


def test_a_press_in_a_french_chat_is_answered_in_french(tmp_path, kiosk, media):
    # owner, 2026-12-14: the answers after a press follow each chat's language (its People list row), like the card's
    # Status; the owner's English chat reads English. Each answer is the one table's, for that situation and language
    from vesta_shared import press_words
    v = villa(tmp_path, kiosk, languages={FM: "fr"})
    evening(v, media)
    buttons = v.buttons.offered(v.skills.get("alert-desk"), 1)
    fr = {b["option"]: b["labels"]["fr"] for b in buttons}
    v.tg.toasts.clear()
    play(v, press_alert(v, FM, FM, "mute", "cb1"))                          # a button an older card may still show
    assert [t for _c, t in v.tg.toasts] == [press_words.press_answer(
        "retired", "fr", offered=press_words.offered([fr[b["option"]] for b in buttons], "fr"))], v.tg.toasts
    v.tg.toasts.clear()
    play(v, press_alert(v, FM, FM, "done", "cb2"), press_alert(v, FM, FM, "done", "cb3"),
         press_alert(v, OWNER, OWNER, "need_help", "cb4"))
    assert [t for _c, t in v.tg.toasts] == [press_words.press_answer("noted", "fr", label=fr["done"]),
                                            press_words.press_answer("answered", "fr"),
                                            press_words.press_answer("answered", "en")], v.tg.toasts
    # the alert is closed: the copy pressed again keeps no button
    assert not v.state.incident_message(1, FM).get("buttons") and v.state.incident_message(1, FM).get("settled")


def test_a_siren_refused_on_a_french_chats_card_is_one_french_line(tmp_path, kiosk, media):
    # architecture review 2026-12-14: "Sirène proposée au propriétaire 18:35, refused on 18:50 (JM). Nothing was done."
    # A language reads its own outcome after its own question, never half a line
    from vesta_shared import press_words
    v = villa(tmp_path, kiosk, languages={OWNER: "fr"})
    evening(v, media)
    (ap,) = v.state.approvals_in("pending")
    v.tg.toasts.clear()
    play(v, press_siren(v, OWNER, OWNER, ap["id"], "n"), press_siren(v, OWNER, OWNER, ap["id"], "n", "cb2"))
    assert [t for _c, t in v.tg.toasts] == [press_words.press_answer("refused", "fr"),
                                            press_words.press_answer("already_refused", "fr")], v.tg.toasts
    # the visit's story as the owner's French chat reads it: the desk's French question, then the French outcome
    (line,) = [x.words for x in status_story.lines(v.notices, 1, "fr") if x.id == "seen:siren"]
    asked = re.escape(desk_words("visit_siren")["fr"]).replace(r"\{role\}", r"\S+").replace(r"\{time\}", r"[\d/: ]+")
    out = press_words.OUTCOMES["fr"]["refused"]
    told = re.escape(out[:1].lower() + out[1:]).replace(r"\{time\}", r"[\d/: ]+").replace(r"\{by\}", "Owner")
    assert re.fullmatch(f"{asked}, {told}", line + "."), line
    assert not [c for c in Writer.calls if c[0] == "switch"], "a refusal sounds nothing"


#: A moment of 07/11 under a card of 06/11: its day, then the word before its time, then its time ("on 07/11 at 00:05")
NEXT_DAY = r"07/11 \S+(?: \S+)? \d\d:\d\d"


def test_a_visit_past_midnight_says_the_day_of_its_later_moments_its_siren_too(tmp_path, kiosk, media, monkeypatch):
    # owner, 2026-11-07: a Status moment on the alert's day is its time alone, on another day with its day. The siren's
    # line and a span crossing midnight wrote the bare clock: "Siren offered to the Owner 00:05" under a card of 06/11;
    # then the day came after the word for a time: "à 07/11 00:05", "at 07/11 00:04"
    from vesta_agent import visit as visit_module

    class AfterMidnight(datetime):
        @classmethod
        def now(cls, tz=None):
            return datetime(2026, 11, 7, 0, 5, tzinfo=timezone.utc).astimezone(tz) if tz else datetime(2026, 11, 7, 0, 5)
    monkeypatch.setattr(visit_module, "datetime", AfterMidnight)
    v = villa(tmp_path, kiosk, languages={OWNER: "fr"})
    vi = Visit(media=media)
    vi.add("motion", PARKING, "23:50:00")
    vi.add("motion", PARKING, "23:51:00", photo=True)
    play(v, send(vi.event("opened")))
    for kind, eid, hms, extra in (("motion", ENTRANCE, "23:56:00", {"photo": True}), ("motion", WATERWALL, "23:57:00", {}),
                                  ("lock", LOCK, "23:58:00", {"how": "lock"}),
                                  ("inside", LIVING, "23:59:00", {"area": "Living Room"}),
                                  ("inside", LIVING, "00:04:00", {"area": "Living Room"})):
        s = vi.add(kind, eid, hms, **extra)
        if hms < "12":
            s["at"] = s["at"].replace(DAY, "2026-11-07")           # past midnight: the next day
        play(v, send(vi.event()))
    # the visit's story as it is read in English (the facility manager's chat, the VESTA UI's card)...
    st, card = lines(v, FM, 1), kiosk.messages["incident:1"]["status"]
    (seen,) = [ln for ln in st if ln.startswith("- Seen at Parking")]
    assert "/" not in seen, seen                                       # the alert's day: its times alone
    for shown in (st, card):
        (siren_line,) = [ln for ln in shown if "Siren offered" in ln]
        assert re.search(rf"Siren offered to the Owner \S+ {NEXT_DAY}\b", siren_line), siren_line
        (inside,) = [ln for ln in shown if "Someone is inside" in ln]
        assert re.search(r"\d\d:\d\d–07/11 \d\d:\d\d", inside), inside     # a span across midnight: its end's day
    # ...and in French (the owner's chat): the day first, never "à 07/11 00:05"
    fr = {x.id: status_story.shown(x, datetime(2026, 11, 6).date(), "UTC", "fr")      # drawn as its card is
          for x in status_story.lines(v.notices, 1, "fr")}
    assert re.search(rf"\S+ {NEXT_DAY}\b", fr["seen:siren"]) and not re.search(r"à 07/11", fr["seen:siren"]), fr
    assert desk_words("visit_siren_waiting")["fr"] in fr["seen:siren"], fr["seen:siren"]


def test_the_owners_press_on_the_card_sounds_it_and_its_buttons_go(tmp_path, kiosk, media):
    v = villa(tmp_path, kiosk)
    evening(v, media)
    (ap,) = v.state.approvals_in("pending")
    play(v, press_siren(v, OWNER, OWNER, ap["id"]))
    assert [c[:2] for c in Writer.calls if c[0] == "switch"] == [("switch", "turn_on")]
    assert siren_row(v.state.incident_message(1, OWNER).get("kb")) == []
    told = "\n".join(lines(v, OWNER, 1))
    assert "Siren offered to the Owner" in told and "waiting for your answer" not in told, told
    assert copy(v, OWNER, 1)["mid"] in [m for c, m in [(c, i) for i, (c, _t, _k) in enumerate(v.tg.sent, start=1001)]
                                         if c == OWNER], "the card stays: no message of the request to settle"


OWNER2 = 333


def test_an_owner_chat_without_the_card_gets_the_card_with_the_question_never_a_message_of_its_own(tmp_path, kiosk,
                                                                                                   media):
    # architecture review of 2026-11-09, card 2: the question is on the card only. An owner chat Telegram refused the
    # step's card gets the card first, the question on it; the facility manager's copy and the tablet never carry it
    from vesta_agent.telegram import TelegramError
    v = villa(tmp_path, kiosk, owners=((OWNER, "Owner"), (OWNER2, "Second")))
    real = v.tg.send

    async def refusing(chat_id, text, keyboard=None, **kw):
        if chat_id == OWNER2 and not siren_row(keyboard):
            raise TelegramError("sendMessage: 400 refused by the test")
        return await real(chat_id, text, keyboard=keyboard, **kw)
    v.tg.send = refusing
    vi = Visit(media=media)
    vi.add("motion", PARKING, "02:10:01")
    vi.add("motion", PARKING, "02:10:09", photo=True)
    play(v, send(vi.event("opened")))
    assert v.thread.card(1, OWNER2) is None, "Telegram refused the second owner's card: that chat holds none (it is owed)"
    vi.add("door", GARDEN_DOOR, "02:10:40")
    play(v, send(vi.event()))
    (ap,) = v.state.approvals_in("pending")
    assert not [t for _c, t, _k in v.tg.sent if t.startswith("Approval")], "no message of its own"
    mine = copy(v, OWNER2)
    assert mine and siren_row(mine.get("kb")) == [("🔕", f"a:{ap['id']}:n"), ("🚨", f"a:{ap['id']}:y")]
    assert mine["text"].startswith("#1-P1, New\n") and "Someone opened the " in mine["text"]
    assert any(siren_row(k) for c, _t, k in v.tg.sent if c == OWNER2) and (OWNER2, mine["mid"]) not in v.tg.silent
    assert siren_row(copy(v, FM).get("kb")) == [] and siren_row(copy(v, OWNER).get("kb"))
    assert not [b for b in kiosk.messages["incident:1"].get("buttons") or [] if b["kind"] == "a"]
    # the owner's own press there sounds it (from the facility manager's chat it never does: the tests above)
    play(v, press_siren(v, OWNER2, OWNER2, ap["id"]))
    assert [c[:2] for c in Writer.calls if c[0] == "switch"] == [("switch", "turn_on")]


def test_a_siren_question_whose_card_is_owed_waits_and_its_buttons_work_once_it_goes(tmp_path, kiosk, media):
    # review of 2026-12-14, item 1: owner chats Telegram did not take the card in for now are owed it; the siren request
    # waits as pending (never "undelivered" while the owed card carries its buttons), and the owner's press on the card
    # sent at the housekeeping sounds it — still only his own press
    from vesta_agent.telegram import TelegramError
    v = villa(tmp_path, kiosk, owners=((OWNER, "Owner"), (OWNER2, "Second")))
    real, down = v.tg.send, {"on": True}

    async def hiccup(chat_id, text, keyboard=None, **kw):
        if chat_id in (OWNER, OWNER2) and down["on"]:
            raise TelegramError("sendMessage: 502 Bad Gateway")
        return await real(chat_id, text, keyboard=keyboard, **kw)
    v.tg.send = hiccup
    vi = Visit(media=media)
    vi.add("motion", PARKING, "02:10:01")
    vi.add("motion", PARKING, "02:10:09", photo=True)
    play(v, send(vi.event("opened")))
    vi.add("door", GARDEN_DOOR, "02:10:40")
    play(v, send(vi.event()))
    (ap,) = v.state.approvals_in("pending")                 # waiting, never "undelivered"
    assert v.thread.card(1, OWNER2) is None and v.thread.received(1, OWNER2), "the second owner's card is owed"
    down["on"] = False
    asyncio.run(v.thread.catch_up())
    mine = copy(v, OWNER2)
    assert mine and mine.get("mid") and siren_row(mine.get("kb")) == [("🔕", f"a:{ap['id']}:n"), ("🚨", f"a:{ap['id']}:y")]
    assert not [c for c in Writer.calls if c[0] == "switch"], "nothing sounds without a press"
    play(v, press_siren(v, OWNER2, OWNER2, ap["id"]))
    assert [c[:2] for c in Writer.calls if c[0] == "switch"] == [("switch", "turn_on")]


def test_a_drill_never_offers_the_siren(tmp_path, kiosk, media):
    v = villa(tmp_path, kiosk)
    vi = Visit(media=media)
    vi.add("motion", PARKING, "02:10:01")
    play(v, send({**vi.event("opened")}))
    vi.add("door", GARDEN_DOOR, "02:10:40")
    ev = vi.event()
    ev["visit"]["drill"] = True
    play(v, send(ev))
    assert not v.state.approvals_in("pending") and not [k for _c, _t, k in v.tg.sent if siren_row(k)]


def test_a_reminder_says_what_changed_and_the_villa_is_told_it_was_sent(tmp_path, kiosk, media):
    v = villa(tmp_path, kiosk)
    evening(v, media)
    play(v, lambda v: tick(v, 20))
    bottom = lines(v, FM, 1)[-1]
    assert "No answer after 15min. Someone went inside at 18:36. Was this visit expected?" in bottom, bottom
    assert told(v)[-1].get("reminded_at")


def test_one_reminder_only_once_the_visit_is_quiet_and_it_rings_while_quiet_steps_do_not(tmp_path, kiosk, media):
    # owner, 2026-11-08, visit #154: the reminder rang at 15 minutes while the visit kept growing step by step
    v = villa(tmp_path, kiosk)
    vi = evening(v, media)
    later = (datetime.now(timezone.utc) + timedelta(minutes=10)).isoformat()
    vi.steps.append({"seq": len(vi.steps) + 1, "kind": "motion", "entity_id": ENTRANCE, "name": NAMES[ENTRANCE], "at": later})
    n = len(v.tg.sent)
    play(v, send(vi.event()))
    assert len(v.tg.sent) == n, "a step no stronger: an edit, no sound"

    def reminders():
        return [(c, m) for m, (c, t, _k) in enumerate(v.tg.sent, start=1001) if "Reminder sent" in t]
    play(v, lambda v: tick(v, 20))                  # 10 minutes after the latest step: not yet
    assert reminders() == []
    play(v, lambda v: tick(v, 26))                  # 16 minutes without a step: the one reminder, and it rings
    sent = reminders()
    assert [c for c, _m in sent] == [FM] and not [x for x in sent if x in v.tg.silent], sent
    # asked again later (reopened in the Cockpit, say): never a second reminder for the same alert
    Store(v.s.store_path).update_incident(1, state="asked", asked_at=datetime.now(timezone.utc).isoformat())
    play(v, lambda v: tick(v, 60))
    assert reminders() == sent


def test_a_visits_escalation_rings_with_its_picture(tmp_path, kiosk, media):
    # a P2 visit's escalation (no answer after 45min) to the owner (owner's screenshot, 2026-11-08, live #154 at 09:35:
    # the card sent as text, its picture lost): it rings (owner, 2026-12-31), its picture kept, one card in the chat
    v = villa(tmp_path, kiosk)
    evening(v, media, "P2")
    play(v, lambda v: tick(v, 20))
    reminders = [(c, m) for m, (c, t, _k) in enumerate(v.tg.sent, start=1001) if "Reminder sent" in t]
    assert reminders and all(x in v.tg.with_photo for x in reminders), "the reminder sent again with the visit's picture"
    n = len(v.tg.sent)
    assert not kiosk.messages["incident:1"].get("quiet"), "the reminder rings on the tablet too"
    play(v, lambda v: tick(v, 70))
    assert len(v.tg.sent) == n + 1 and v.tg.sent[-1][0] == OWNER, "sent to the owner alone"
    assert "Escalation sent" in "\n".join(lines(v, OWNER, 1)) and (OWNER, copy(v, OWNER, 1)["mid"]) in v.tg.with_photo
    assert not kiosk.messages["incident:1"].get("quiet")
    # and the siren's question never a card of its own on the tablet
    assert list(kiosk.messages) == ["incident:1"], list(kiosk.messages)


def test_a_p1_visit_is_reminded_and_never_escalated(tmp_path, kiosk, media):
    # the owner has a P1's card from the start (owner, 2026-12-31, #402)
    v = villa(tmp_path, kiosk)
    evening(v, media)
    play(v, lambda v: tick(v, 20))
    n = len(v.tg.sent)
    play(v, lambda v: tick(v, 70))
    assert len(v.tg.sent) == n and "Escalation sent" not in "\n".join(lines(v, OWNER, 1))


def test_a_visits_step_is_acknowledged_to_the_villa_before_any_telegram_work(tmp_path, kiosk, media):
    # owner, 2026-11-08, live #154 at 09:14: the step told to the villa 77s late, after the sheet and every chat's
    # edit — past its 60s wait: the villa took the visit back and posted its own ringing reply
    v = villa(tmp_path, kiosk)
    vi = Visit(media=media)
    vi.add("motion", PARKING, "18:19:58", photo=True)
    play(v, send(vi.event("opened")))
    seen = []
    tell = v.visits._tell

    async def spy(script, data):
        seen.append((data.get("ack_seq"), "messages" in data,
                     len(v.tg.sent) + len(v.tg.edits) + len(v.tg.media_edits) + len(v.tg.deleted)))
        return await tell(script, data)
    v.visits._tell = spy
    before = len(v.tg.sent) + len(v.tg.edits) + len(v.tg.media_edits) + len(v.tg.deleted)
    vi.add("door", GARDEN_DOOR, "18:20:40", photo=True)        # stronger: the card sent again, its sheet, every edit
    play(v, send(vi.event()))
    after = len(v.tg.sent) + len(v.tg.edits) + len(v.tg.media_edits) + len(v.tg.deleted)
    assert after > before
    first, *rest = seen
    assert first == (2, False, before), seen
    assert rest and rest[-1][:2] == (2, True), "the cards told after, once drawn"


def test_the_visit_ends_once_with_no_watch_and_a_done_ends_it_on_the_villa(tmp_path, kiosk, media):
    v = villa(tmp_path, kiosk)
    vi = evening(v, media)
    vi_end = vi.event("resolved")
    play(v, send(vi_end))
    for chat in (OWNER, FM):
        bottom = lines(v, chat, 1)[-1]
        assert re.fullmatch(rf"✅ Cleared {WHEN_RE}: no further signal for 30min\.", bottom), bottom
        assert "Watch" not in copy(v, chat, 1)["text"]


def test_a_done_ends_the_visit_on_the_villa_at_once_with_no_watch(tmp_path, kiosk, media):
    v = villa(tmp_path, kiosk)
    evening(v, media)

    async def done(v):
        sk = v.skills.get("alert-desk")
        await v.run_code_job(sk, "desk.py reply --incident 1 --option done --from fm --name Wayan --place telegram", 60)
    play(v, done)
    (ans,) = [d["answered"] for d in told(v) if d.get("answered")]
    assert ans["option"] == "done" and ans["by"] == "Wayan"
    assert "Watch" not in copy(v, OWNER, 1)["text"]


def test_a_card_the_reminder_replaced_is_never_taken_over_again(tmp_path, kiosk):
    # #125-P1 at 18:53: the all-clear of the run named the villa's first card, which the reminder had replaced
    from test_kiosk_messages import GROUP, alert
    v = make_agent(tmp_path, {}, roster=Roster.of(owner=[(GROUP, "Villa group")], fm=[(FM, "Wayan"), (GROUP, "Villa group")]),
                   skills=["alert-desk"], reader=FakeHA(tools=[tool("ha_get_state")]), kiosk=kiosk)
    play(v, alert, lambda v: tick(v, 20))
    live = copy(v, GROUP)["mid"]
    assert live != 500 and (GROUP, 500) in v.tg.deleted
    edits_before = len(v.tg.edits)

    async def all_clear(v):
        from vesta_agent.ha_events import CONTEXT_KEY
        await v.on_ha_event("vesta_critical_event", {
            "blueprint": "critical_condition", "rule_id": "automation.critical_condition_laundry",
            "incident_id": "automation.critical_condition_laundry-1", "phase": "resolved", "severity": "critical",
            "label": "Laundry door unlocked", "entities": ["lock.laundry"], "summary": "ok",
            "timestamp": datetime.now(timezone.utc).isoformat(), CONTEXT_KEY: "RUN-1"})
    play(v, all_clear)
    now = copy(v, GROUP)["mid"]
    assert now != 500 and (GROUP, now) not in v.tg.deleted, "the chat's copy is a live message, never the card gone"
    assert not [e for e in v.tg.edits[edits_before:] if e[1] == 500], "the card gone is never edited"
    assert "Cleared at" in copy(v, GROUP)["text"]


# ---------------------------------------------------------------------------------------------- a break-in
def test_a_door_forced_after_motion_rings_and_arms_the_siren_never_folded_quietly(tmp_path, kiosk, media):
    v = villa(tmp_path, kiosk)
    vi = Visit(media=media)
    vi.add("motion", PARKING, "02:10:01")
    vi.add("motion", PARKING, "02:10:09", photo=True)
    play(v, send(vi.event("opened")))
    sent_before = len(v.tg.sent)
    vi.add("door", GARDEN_DOOR, "02:10:40")
    play(v, send(vi.event()))
    rang = [(c, t) for c, t, k in v.tg.sent[sent_before:] if not siren_question(t, k)]
    assert sorted(c for c, _t in rang) == [OWNER, FM], "the door is stronger than motion: sent again, it rings"
    assert all(t.startswith("#1-P1, New\n") and "Someone opened the " in t for _c, t in rang)
    assert all("- Garden Door opened, 02:10: alert sent again (to: Owner & FM)" in lines(v, c, 1) for c in (OWNER, FM))
    assert v.state.approvals_in("pending"), "two sources in the siren's window, the villa empty: the owner is asked"
    # another motion after it is no stronger: an edit, no sound
    n = len(v.tg.sent)
    vi.add("motion", ENTRANCE, "02:11:02")
    play(v, send(vi.event()))
    assert len(v.tg.sent) == n and "Parking → Entrance Left" in "\n".join(lines(v, OWNER, 1))


def test_one_source_repeated_or_someone_home_never_asks_the_siren(tmp_path, kiosk, media):
    v = villa(tmp_path, kiosk)
    vi = Visit(media=media)
    for hms in ("03:00:01", "03:00:20", "03:01:05"):
        vi.add("motion", PARKING, hms)
        play(v, send(vi.event("opened" if hms == "03:00:01" else "step")))
    assert not v.state.approvals_in("pending")
    w = villa(tmp_path / "home", FakeKiosk())
    wi = Visit(media=media)
    wi.add("motion", PARKING, "03:00:01")
    play(w, send({**wi.event("opened"), "occupancy": "occupied"}))
    wi.add("motion", ENTRANCE, "03:00:30")
    play(w, send({**wi.event(), "occupancy": "occupied"}))
    assert not w.state.approvals_in("pending")


# ---------------------------------------------------------------------------------------------- VESTA away and back
def test_vesta_restarted_mid_visit_carries_on_the_same_card(tmp_path, kiosk, media):
    v = villa(tmp_path, kiosk)
    vi = Visit(media=media)
    vi.add("motion", PARKING, "18:20:16", photo=True)
    play(v, send(vi.event("opened")))
    v = restarted(v)
    v.actions.writer_factory = Writer
    sent = len(v.tg.sent)
    vi.add("motion", ENTRANCE, "18:34:47", photo=True)
    play(v, send(vi.event()))
    assert len(v.tg.sent) == sent, "nothing new sent"
    assert copy(v, OWNER, 1)["mid"] == 500, "the same card"
    assert "- Seen at Entrance Left, 18:34" in lines(v, OWNER, 1)
    assert told(v)[-1]["ack_seq"] == 2
    # the villa held the visit for its next step (VESTA's answer late): it rang it itself, VESTA only edits
    vi.owner = "villa"
    vi.add("lock", LOCK, "18:35:40", how="lock")
    play(v, send(vi.event()))
    assert [t for _c, t, k in v.tg.sent[sent:] if not siren_question(t, k)] == []
    # the owner's card sent again only for the siren's question (it rings: owner, 2026-11-08), never for the step
    assert copy(v, OWNER, 1)["mid"] == 500 or siren_question("", copy(v, OWNER, 1).get("kb"))
    assert copy(v, FM, 1)["mid"] == 501
    assert "- Outdoor entrance Lock unlocked, not by the villa's system, 18:35" in lines(v, OWNER, 1)
    # the card is taken over once: a step is an edit, never a notice of its own ("Update sent")
    assert not [ln for ln in lines(v, OWNER, 1) if "Update sent" in ln]
    assert [h["stage"] for h in v.state.incident_history(1) if not h.get("fold")] == ["new"]


def test_vesta_back_after_the_villa_held_the_visit_takes_over_the_same_card_sending_nothing(tmp_path, kiosk, media):
    v = villa(tmp_path, kiosk)
    vi = Visit(media=media, owner="villa")
    vi.add("motion", PARKING, "18:20:16", photo=True)
    vi.add("motion", ENTRANCE, "18:34:47", photo=True)
    vi.add("lock", LOCK, "18:35:40", how="lock")           # stronger, but the villa rang it itself (a reply photo)
    vi.reminded_at = at("18:35:16")                         # and sent its plain reminder
    vi.add("motion", DOOR_MOTION, "18:35:41", photo=True)
    play(v, send(vi.event()))
    # no card sent: the villa's cards taken over in place (the siren's question is VESTA's alone: the villa never asks)
    assert [t for _c, t, k in v.tg.sent if not siren_question(t, k)] == []
    assert {(c, m) for c, m, _t in v.tg.edits} >= {(OWNER, 500), (FM, 501)}
    assert v.tg.media_edits and {(c, m) for c, m, *_ in v.tg.media_edits} == {(OWNER, 500), (FM, 501)}
    st = lines(v, OWNER, 1)
    assert "- Outdoor entrance Lock unlocked, not by the villa's system, 18:35" in st, st
    assert copy(v, OWNER, 1)["text"].startswith("#1-P1"), "numbered now"
    assert told(v)[-1]["owner"] == "vesta"
    # its reminder was sent by the villa: VESTA's chase does not send it again
    play(v, lambda v: tick(v, 20))
    assert not [t for _c, t, _k in v.tg.sent if "Reminder sent" in t]


def test_a_press_the_villa_recorded_while_vesta_was_away_is_applied_once(tmp_path, kiosk, media):
    v = villa(tmp_path, kiosk)
    vi = Visit(media=media, owner="villa")
    vi.add("motion", PARKING, "18:20:16")
    vi.answered = {"option": "not_a_problem", "by": "Wayan", "at": at("18:25:00"), "where": "telegram"}
    vi.add("motion", ENTRANCE, "18:26:00")
    play(v, send(vi.event()))
    inc = Store(v.s.store_path).incident(1)
    assert inc["closed_at"] and "Not a problem" in copy(v, OWNER, 1)["text"]
    assert len([d for d in told(v) if d.get("answered")]) == 1
    # Need help recorded by the villa: the owner is asked to act once, however many steps carry the press
    w = villa(tmp_path / "help", FakeKiosk())
    wi = Visit(media=media, owner="villa")
    wi.add("motion", PARKING, "18:20:16")
    wi.answered = {"option": "need_help", "by": "Wayan", "at": at("18:25:00"), "where": "telegram"}
    wi.add("motion", ENTRANCE, "18:26:00")
    play(w, send(wi.event()))
    wi.add("motion", WATERWALL, "18:27:00")
    play(w, send(wi.event()))
    asked = [h for h in w.state.incident_history(1) if h.get("stage") == "escalated"]
    assert len(asked) == 1 and "is asked to act" in copy(w, OWNER, 1)["text"], asked


# ---------------------------------------------------------------------------------------------- the reopened count
def test_a_reopened_alert_counts_its_own_alerts_from_its_return(tmp_path):
    import importlib.util
    import os
    from helpers import STARTER_SKILLS
    spec = importlib.util.spec_from_file_location("desk", os.path.join(STARTER_SKILLS, "alert-desk", "scripts", "desk.py"))
    desk = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(desk)
    store = Store(str(tmp_path / "s.sqlite"))
    t0 = datetime(2026, 11, 6, 18, 20, tzinfo=timezone.utc)
    ev = {"blueprint": "critical_binary_trip", "rule_id": "automation.example_trip", "incident_id": "t-1",
          "phase": "opened", "label": "Leak", "entities": ["binary_sensor.example_leak"], "summary": "Leak"}
    desk.intake(store, ev, t0)
    desk.intake(store, {**ev, "incident_id": "t-1b", "summary": "Leak, kitchen"}, t0 + timedelta(minutes=1))          # its first run: 2 alerts
    desk.intake(store, {**ev, "phase": "resolved"}, t0 + timedelta(minutes=10))
    desk.intake(store, {**ev, "incident_id": "t-2"}, t0 + timedelta(minutes=14))          # back: the same number
    out = desk.intake(store, {**ev, "incident_id": "t-2", "summary": "Leak, laundry"}, t0 + timedelta(minutes=15))
    (said,) = {m["status"] for m in out["ha_messages"]}
    assert said.startswith("Still there: 2 times since ") and said.endswith("18:34"), said
    assert json.loads(store.incident(1)["occurrences"])[0]["count"] == 2


# ---------------------------------------------------------------------------------------------- the owner's decisions
def test_a_person_a_rooms_camera_sees_joins_the_open_visit_as_one_line(tmp_path, kiosk, media):
    v = villa(tmp_path, kiosk)
    vi = Visit(media=media)
    vi.add("motion", PARKING, "18:20:16")
    play(v, send(vi.event("opened")))
    vi.add("person", ROOM_PERSON, "18:40:05", photo=True, area="Server Room")
    play(v, send(vi.event()))
    assert "- Person seen in the Server Room at 18:40: alert sent again (to: Owner & FM)" in lines(v, OWNER, 1)
    assert len(Store(v.s.store_path).incidents()) == 1, "no notice, no second alert"


def test_two_steps_of_one_visit_arriving_together_make_one_alert(tmp_path, kiosk, media):
    # owner, 2026-12-16 (#326 and #327): the entrance unlocked then locked again, both steps handed over 55 ms apart,
    # gave two alerts for one visit
    v = villa(tmp_path, kiosk)
    vi = Visit(media=media)
    vi.add("lock", LOCK, "18:01:57", how="lock")
    first = vi.event("opened")
    vi.add("relock", LOCK, "18:02:02")
    second = vi.event()
    # both reach the alert desk at the same moment, as at 18:02:04 (helpers.together); whether two desks at once open
    # two alerts depends on how fast each reads the store, so what is held is the cause: never two at once
    assert together(v, first, second) == [False, False], "one handover at a time"
    assert len(Store(v.s.store_path).incidents()) == 1


def test_a_press_and_the_5_minute_check_during_a_visit_step_each_wait_their_turn(tmp_path, kiosk, media, monkeypatch):
    # architecture review, 2026-12-17: the handovers waited for each other (#326/#327), a press and the 5-minute check
    # did not: each could read the alert desk's store before the step had written it
    import threading
    import time
    from vesta_agent import script_run
    v = villa(tmp_path, kiosk)
    vi = Visit(media=media)
    vi.add("lock", LOCK, "18:01:57", how="lock")
    play(v, send(vi.event("opened")))
    vi.add("relock", LOCK, "18:02:02")
    step = vi.event()
    run, inside, overlapped, guard = script_run.run_command, [], [], threading.Lock()

    def slow(*a, **k):
        with guard:
            overlapped.append(bool(inside))
            inside.append(1)
        time.sleep(0.2)                              # long enough for the others to arrive while it runs
        try:
            return run(*a, **k)
        finally:
            with guard:
                inside.pop()
    monkeypatch.setattr(script_run, "run_command", slow)

    async def all_at_once(v):
        sk = v.skills.get("alert-desk")
        await asyncio.gather(
            v.on_ha_event("vesta_critical_event", step),
            v.run_code_job(sk, "desk.py reply --incident 1 --option done --from fm --name Wayan --place telegram", 60),
            tick(v, 5))
    play(v, all_at_once)
    assert len(overlapped) == 3 and not any(overlapped), "one run of the alert desk at a time"
    assert len(Store(v.s.store_path).incidents(open_only=False)) == 1, "the step and the Done are of one alert"


def test_a_gate_opened_with_a_card_names_its_holder_and_a_plain_door_does_not(tmp_path, kiosk, media):
    # owner, 2026-12-16: the gate opened by card while the villa is empty says whose card
    v = villa(tmp_path, kiosk)
    vi = Visit(media=media)
    vi.add("motion", PARKING, "18:20:16")
    play(v, send(vi.event("opened")))
    vi.add("door", GARDEN_DOOR, "18:21:02", how="card:card6", photo=True)
    play(v, send(vi.event()))
    said = lines(v, OWNER, 1)
    assert any("Card6 entered the villa at 18:21" in x for x in said), said
    vi.add("door", GARDEN_DOOR, "18:30:40", how="card:card9", photo=True)
    play(v, send(vi.event()))
    assert any("Card9 entered the villa at 18:30" in x for x in lines(v, OWNER, 1)), "a second holder, a line of its own"
    vi.add("door", GARDEN_DOOR, "18:35:10", how="card:card6", photo=True)
    play(v, send(vi.event()))
    assert sum("Card6 entered the villa" in x for x in lines(v, OWNER, 1)) == 1, "one holder again, still one line"
    v2 = villa(tmp_path / "plain", kiosk)
    vi2 = Visit(media=media)
    vi2.add("motion", PARKING, "18:20:16")
    play(v2, send(vi2.event("opened")))
    vi2.add("door", GARDEN_DOOR, "18:21:02", photo=True)
    play(v2, send(vi2.event()))
    assert not any("card" in x for x in lines(v2, OWNER, 1)), lines(v2, OWNER, 1)


def test_the_title_says_who_opened_which_door_and_when(tmp_path, kiosk, media):
    # owner, 2026-12-27 (#369): the gate by card at 09:17, the front door's lock at 09:24, and the closed card named the
    # lock, no longer who came in: "The pool guy opened the #### door today at HH:mm, while the villa was empty"
    v = villa(tmp_path, kiosk)
    vi = Visit(media=media)
    vi.add("motion", PARKING, "18:16:16")
    play(v, send(vi.event("opened")))
    assert "Activity while the villa is empty" in copy(v, OWNER)["text"], "nobody came in yet"
    vi.add("door", GARDEN_DOOR, "18:17:25", how="card:card4", photo=True)
    play(v, send(vi.event()))
    vi.add("lock", LOCK, "18:24:50", how="lock", photo=True)
    play(v, send(vi.event()))
    title = "Card4 opened the Garden door today at 18:17, while the villa was empty"
    assert "Outdoor entrance Lock unlocked" in "\n".join(lines(v, OWNER, 1)), "which lock: a line of the story"
    vi.add("door", GARDEN_DOOR, "18:40:00", how="card:card9", photo=True)      # after the lock: not the one named
    play(v, send(vi.event()))
    for chat in (OWNER, FM):
        assert title in copy(v, chat)["text"], copy(v, chat)["text"]
    play(v, send(vi.event("resolved", timestamp=at("19:10:00"))))
    for chat in (OWNER, FM):
        text = copy(v, chat)["text"]
        assert title in text and "Lock" not in text, text


def test_the_title_says_someone_without_a_card_and_never_empty_while_waiting(tmp_path, kiosk, media):
    p = villa(tmp_path / "plain", kiosk)
    vp = Visit(media=media)
    vp.add("door", GARDEN_DOOR, "18:17:25", photo=True)
    play(p, send(vp.event("opened")))
    assert "Someone opened the Garden door today at 18:17, while the villa was empty" in copy(p, OWNER)["text"], copy(p, OWNER)["text"]
    vp.add("lock", LOCK, "18:24:50", how="lock", photo=True)
    play(p, send(vp.event()))
    assert "Someone opened the Outdoor entrance door today at 18:24, while the villa was empty" in copy(p, OWNER)["text"], copy(p, OWNER)["text"]
    # while the villa only waits for indoor quiet, never "empty" (#204); a drill says it is one
    w = villa(tmp_path / "waiting", kiosk)
    vw = Visit(media=media)
    vw.add("door", GARDEN_DOOR, "18:21:02", how="card:card4", photo=True)
    ev = vw.event("opened", label="TEST: Card4 opened the Garden door")
    ev["visit"]["steps"][0]["stage"] = ev["visit"]["strongest"]["stage"] = "waiting"
    play(w, send(ev))
    text = copy(w, OWNER)["text"]
    assert "TEST: Card4 opened the Garden door today at 18:21, while the villa waited for indoor quiet" in text and "empty" not in text, text


def test_the_title_never_names_one_who_came_after_a_lock_nobody_is_known_to_have_opened(tmp_path, kiosk, media):
    v = villa(tmp_path / "later", kiosk)
    vi = Visit(media=media)
    vi.add("lock", LOCK, "18:00:00", how="lock", photo=True)
    play(v, send(vi.event("opened")))
    vi.add("door", GARDEN_DOOR, "18:20:00", how="card:card4", photo=True)
    play(v, send(vi.event()))
    text = copy(v, OWNER)["text"]
    assert "Someone opened the Outdoor entrance door today at 18:00, while the villa was empty" in text, text
    assert any("Card4 entered the villa at 18:20" in x for x in lines(v, OWNER, 1)), "the card, a line of the story"
    # a lock opened from the app by someone the villa names: it says who
    w = villa(tmp_path / "app", kiosk)
    vw = Visit(media=media)
    vw.add("lock", LOCK, "18:00:00", how="app:alice", photo=True)
    play(w, send(vw.event("opened")))
    assert "Alice opened the Outdoor entrance door today at 18:00" in copy(w, OWNER)["text"], copy(w, OWNER)["text"]


def test_a_resident_home_ends_the_visit_withdraws_the_siren_and_stops_the_chase(tmp_path, kiosk, media):
    v = villa(tmp_path, kiosk)
    vi = evening(v, media)
    (ap,) = v.state.approvals_in("pending")
    end = vi.event("resolved", timestamp=at("18:40:00"))
    end["visit"]["closed"] = {"why": "home", "who": "Jim", "at": at("18:40:00")}
    play(v, send(end))
    for chat in (OWNER, FM):
        st = lines(v, chat, 1)
        assert st[-1] == "✅ Expected: Jim came home at 18:40.", st
    assert v.state.approval(ap["id"])["status"] == "withdrawn"
    (line,) = [ln for ln in lines(v, OWNER, 1) if "Siren offered" in ln]
    assert re.fullmatch(rf"- Siren offered to the Owner {ANOTHER_DAY}, withdrawn {ANOTHER_DAY}: someone came home\. "
                        r"Nothing was done", line), line
    assert Store(v.s.store_path).incident(1)["closed_at"]
    sent = len(v.tg.sent)
    play(v, lambda v: tick(v, 20), lambda v: tick(v, 50))
    assert len(v.tg.sent) == sent, "no reminder, no escalation"


def test_the_tablets_card_stands_for_the_visits_announcement_from_its_first_step(tmp_path, kiosk, media):
    v = villa(tmp_path, kiosk)
    vi = Visit(media=media)
    vi.add("motion", PARKING, "18:20:16", photo=True)
    play(v, send(vi.event("opened")))
    assert f"visit:{vi.id}" in kiosk.messages["incident:1"]["takes"]


def test_the_sheet_reads_only_the_media_folder_and_the_villa_is_told_only_through_a_script(tmp_path, media):
    inside = media / "a.jpg"
    jpeg(inside)
    outside = tmp_path / "secret.jpg"
    jpeg(outside)
    assert sheet.build([{"path": str(outside), "label": "x", "at": at("18:00:00")}], 6, "UTC") is None
    assert sheet.build([{"path": str(media / ".." / ".." / "secret.jpg"), "label": "x", "at": at("18:00:00")}], 6, "UTC") is None
    assert sheet.build([{"path": str(inside), "label": "Parking", "at": at("18:00:00")}], 6, "UTC")[:2] == b"\xff\xd8"
    v = make_agent(tmp_path / "a", {})
    Writer.calls = []
    v.actions.writer_factory = Writer
    assert asyncio.run(v.actions.tell_villa("switch.example_siren", {"x": 1})) is False and Writer.calls == []
    # security audit 2026-12-25 (A1-3): a script the villa's visit package does not define is never run, whatever
    # event named it
    assert asyncio.run(v.actions.tell_villa("script.example_open_gate", {"x": 1})) is False and Writer.calls == []
    assert [c for c in v.state.calls("refused") if "example_open_gate" in c["detail"]]
    assert asyncio.run(v.actions.tell_villa(SCRIPT, {"x": 1})) is True and Writer.calls == [("script", SCRIPT.split(".")[1], {"x": 1})]


# ---------------------------------------------------------------------------------------------- real visit #148
def _visit_148(v, media, upto=None):
    """07/11 11:24–11:37 (real visit #148): the living room inside first — the waiting signal — then the door's camera
    opens the visit at 11:24:40, the living room again at 11:28, a room's sound, another camera."""
    vi = Visit(media=media)
    vi.add("inside", LIVING, "11:24:26", area="Living Room")
    vi.add("motion", DOOR_MOTION, "11:24:36", photo=True)
    ev = vi.event("opened")
    ev["visit"]["opened_at"] = at("11:24:40")
    play(v, send(ev))
    for kind, eid, hms, area in (("motion", DOOR_MOTION, "11:28:03", None), ("inside", LIVING, "11:28:12", "Living Room"),
                                 ("noise", ROOM_PERSON, "11:32:58", "Storage Room"),
                                 ("motion", WATERWALL, "11:37:29", None))[:upto]:
        vi.add(kind, eid, hms, photo=kind != "noise", area=area)
        ev = vi.event()
        ev["visit"]["opened_at"] = at("11:24:40")
        play(v, send(ev))
    return vi


def test_a_visit_whose_first_step_was_its_strongest_says_its_alert_sent_from_its_first_card(tmp_path, kiosk, media):
    # real visit #148 (owner, 2026-11-07): nothing stronger than the first step ever came, so no card was sent again and
    # the Status never said "Alert sent" — on Telegram or the tablet — while every drill's did
    v = villa(tmp_path, kiosk)
    vi = Visit(media=media)
    vi.add("inside", LIVING, "11:24:26", area="Living Room")      # one source: no siren's question redraws the cards
    ev = vi.event("opened")
    ev["visit"]["opened_at"] = at("11:24:40")
    play(v, send(ev))
    for chat in (OWNER, FM):
        st = lines(v, chat)
        assert "- Alert sent 11:24 (to: Owner & FM)" in st, st
        assert st.index("- Someone is inside (Living Room) at 11:24") < st.index("- Alert sent 11:24 (to: Owner & FM)"), st
    assert "- Alert sent 11:24 (to: Owner & FM)" in kiosk.messages["incident:1"]["status"], kiosk.messages["incident:1"]


def test_the_same_room_again_widens_its_line_like_the_cameras(tmp_path, kiosk, media):
    # real visit #148: the living room at 11:24 and again at 11:28 read "Someone is inside (Living Room) at 11:24"
    v = villa(tmp_path, kiosk)
    _visit_148(v, media)
    st = lines(v, OWNER)
    assert st[:3] == ["- Someone is inside (Living Room) at 11:24–11:28", "- Seen at Main House Door, 11:24–11:28",
                      "- Alert sent 11:24 (to: Owner & FM)"], st
    assert "- Sound heard in the Storage Room at 11:32" in st and "- Seen at Waterwall Buddha, 11:37" in st, st
    assert sum("Someone is inside" in ln for ln in st) == 1, st
    assert sum(ln.startswith("- Alert sent") for ln in st) == 1, st


def test_the_escalations_words_stay_on_its_own_line_and_say_what_the_settings_waited(tmp_path, kiosk, media):
    # owner's screenshot, 2026-11-15, live #177: a step seen after the escalation, and the tablet's card listed
    # "No answer from FM after 45min" LAST, under it, beside "Escalation sent 12:27" — one event twice, out of its
    # time; and "after 45min" when 89 minutes had gone: it says the wait since the alert, as it went
    v = villa(tmp_path, kiosk)
    vi = evening(v, media, "P2")
    play(v, lambda v: tick(v, 20), lambda v: tick(v, 70))
    later = (datetime.now(timezone.utc) + timedelta(minutes=75)).isoformat()
    vi.steps.append({"seq": len(vi.steps) + 1, "kind": "motion", "entity_id": WATERWALL, "name": NAMES[WATERWALL],
                     "at": later})
    play(v, send(vi.event()))
    status = kiosk.messages["incident:1"]["status"]
    escalation = [i for i, x in enumerate(status) if x.startswith("- Escalation sent")]
    seen = [i for i, x in enumerate(status) if x.startswith("- Seen at Waterwall Buddha")]
    assert len(escalation) == 1 and seen and escalation[0] < seen[-1], status
    assert re.fullmatch(rf"- Escalation sent (?:on|at) .*\d\d:\d\d \(to: Owner\)",
                        status[escalation[0]]), status
    assert not [x for x in status if x.startswith("- No answer")], status


def capped(vi, keep=5, **more):
    """The visit's event as the villa sends a long one: its first step and its last `keep` only."""
    ev = vi.event(**more)
    ev["visit"]["steps"] = vi.steps[:1] + vi.steps[-keep:]
    return ev


def test_a_long_visit_keeps_one_line_per_place_in_time_order_and_a_second_lock_never_rings_again(tmp_path, kiosk, media):
    # owner, 2026-11-20, #199: hundreds of steps, the villa keeping only its first and its last ones; the Status showed
    # duplicated lines out of order, and a lock at 17:52 rang again as "new, stronger" after the one at 17:20
    v = villa(tmp_path, kiosk)
    vi = Visit(media=media)
    vi.add("motion", PARKING, "17:00:00")
    vi.add("motion", ENTRANCE, "17:01:00")
    play(v, send(capped(vi, phase="opened")))
    for kind, eid, hms, extra in (("lock", LOCK, "17:20:00", {"how": "lock"}), ("relock", LOCK, "17:21:00", {}),
                                  ("inside", LIVING, "17:22:00", {"area": "Living Room"}),
                                  *(("motion", WATERWALL, f"17:{m}:00", {}) for m in range(23, 31)),
                                  ("inside", LIVING, "17:50:00", {"area": "Living Room"})):
        vi.add(kind, eid, hms, **extra)
        play(v, send(capped(vi)))
    rang = len([s for s in v.tg.sent if s[0] == FM])
    vi.add("lock", LOCK, "17:52:00", how="lock")
    play(v, send(capped(vi)))
    assert len([s for s in v.tg.sent if s[0] == FM]) == rang, "the lock at 17:52 is no new, stronger step"
    st = [ln for ln in lines(v, FM) if not ln.startswith(("- Alert sent", "- Siren", "⚠️"))]
    assert [ln.split(" (")[0] if "inside" in ln else ln.split(",")[0] for ln in st] == [
        "- Seen at Parking → Entrance Left", "- Outdoor entrance Lock unlocked", "- Someone is inside",
        "- Seen at Waterwall Buddha", "- Outdoor entrance Lock unlocked"], st
    assert "17:00–17:01" in st[0] and "17:20" in st[1] and "locked again 17:21" in st[1], st
    assert "17:22–17:50" in st[2] and "17:23–17:30" in st[3] and "17:52" in st[4], st


def test_each_unlock_of_a_lock_is_its_own_line_with_its_own_relock(tmp_path, kiosk, media):
    # owner, 2026-11-20, #204: unlocked 12:08:25, locked 12:08:40, unlocked 12:18:36, locked 12:18:52 read as one line,
    # "opened at the lock, 12:08, locked again 12:18"
    v = villa(tmp_path, kiosk)
    vi = Visit(media=media)
    vi.add("lock", LOCK, "12:08:25", how="lock")
    play(v, send(vi.event("opened")))
    for kind, hms in (("relock", "12:08:40"), ("lock", "12:18:36"), ("relock", "12:18:52")):
        vi.add(kind, LOCK, hms, **({"how": "lock"} if kind == "lock" else {}))
        play(v, send(vi.event()))
    st = [ln for ln in lines(v, FM) if ln.startswith("- Outdoor entrance Lock")]
    assert len(st) == 2, st
    assert "12:08" in st[0] and "locked again 12:08" in st[0] and "12:18" not in st[0], st
    assert "12:18" in st[1] and "locked again 12:18" in st[1], st


def test_a_visits_photo_caption_is_in_the_one_layout(tmp_path, kiosk, media):
    # owner, 2026-12-07 and 08: every Telegram message, a visit's photo with its caption too — its last line says
    # whom it is to (2027-01-02), no "To:" or "Status:" line, its one latest line last; within a caption's room
    from vesta_shared.message_layout import telegram_entities
    from vesta_shared.messaging import telegram_caption_chars, tg_len
    v = villa(tmp_path, kiosk)
    evening(v, media)
    for chat in (OWNER, FM):
        # the card's picture (the visit's sheet) replaced in place, its caption with it: the latest one
        (caption, *_) = [t for c, m, _j, t, _k in reversed(v.tg.media_edits) if (c, m) == (chat, copy(v, chat, 1)["mid"])]
        first, *_middle, last = caption.split("\n")
        assert first == "#1-P1, New", caption
        assert "To:" not in caption and "Status:" not in caption and tg_len(caption) <= telegram_caption_chars()
        assert recipients(caption) == "Owner & FM" and bottom(caption) == story(v, chat, 1)[-1]
        kinds = [(e["type"], e["offset"]) for e in telegram_entities(caption)]
        assert kinds[0] == ("bold", 0) and ("italic", tg_len(caption) - tg_len(last)) in kinds, kinds


def test_a_script_the_villas_event_names_is_run_only_when_the_visit_package_defines_it(tmp_path, kiosk, media):
    # security audit 2026-12-25 (A1-3): whatever fired a vesta_critical_event chose the script the Agent ran, outside
    # the Agent's rules for actions. Only the visit package's own script is run; the alert itself still reaches every chat
    v = villa(tmp_path, kiosk)
    vi = Visit(media=media)
    vi.add("motion", PARKING, "18:20:16", photo=True)
    ev = vi.event("opened")
    ev["visit"]["tell_script"] = "script.example_open_gate"
    play(v, send(ev))
    assert Writer.calls == [], "no script the package does not define is run"
    assert [c for c in v.state.calls("refused") if "example_open_gate" in c["detail"]], "and the refusal is recorded"
    assert copy(v, OWNER) and copy(v, FM), "the alert is shown all the same"
    # the package's own script, named by the next step, is run as before
    vi.add("motion", ENTRANCE, "18:34:47", photo=True)
    play(v, send(vi.event()))
    assert Writer.calls and {(d, s) for d, s, _data in Writer.calls} == {("script", SCRIPT.split(".")[1])}


def test_the_villas_tell_script_is_known_again_after_one_read_of_its_package_failed(tmp_path):
    """Review of 2026-12-25: one failed read was remembered, and every visit's tell script refused until a restart."""
    from vesta_shared import villa_files
    package = tmp_path / "vesta_visit.yaml"
    assert villa_files.visit_scripts(str(package)) == frozenset()          # not readable yet
    package.write_text("script:\n  vesta_visit_tell:\n    sequence: []\n")
    assert villa_files.visit_scripts(str(package)) == frozenset({SCRIPT})
