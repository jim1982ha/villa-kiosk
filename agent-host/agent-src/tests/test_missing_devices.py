"""A device gone from the villa's system altogether is MISSING, not over (owner, 2026-10-31: an entrance lock its hub
stopped sharing vanished at 00:19 — no state, no registry entry — and VESTA said nothing; the owner found it on the
Kiosk's map). Driven through recheck.py and nightly.py as the engine runs them. Invented entities."""
from __future__ import annotations

import json
import os
import subprocess
import sys
from datetime import datetime, timedelta, timezone

from helpers import PYTHONPATH, STARTER_SKILLS
from vesta_shared.problems import Problems
from vesta_shared.store import Store

SKILL = os.path.join(STARTER_SKILLS, "preventive-maintenance")
T0 = datetime(2026, 10, 31, 0, 25, tzinfo=timezone.utc)
LOCK, BATT, TH = "lock.example_door", "sensor.example_door_battery", "sensor.example_th_humidity"
WATCHDOG = {"entity_id": "automation.example_watchdog", "kind": "automation", "config": {
    "alias": "Critical watchdog", "use_blueprint": {"path": "critical_watchdog.yaml",
                                                    "input": {"critical_entities": [LOCK, "switch.example_pump"]}}}}


def _pack(tmp, critical=(LOCK,)) -> str:
    """The pack as rebuilt a minute after the lock left: the lock is no longer in it, only the critical list names it."""
    path = tmp / "pack.json"
    path.write_text(json.dumps({
        "villa": "Example Villa", "time_zone": "UTC", "generated_at": "x", "ha_version": None, "areas": [], "people": [],
        "channels": {}, "unknown_area": [], "unclassified": [], "retention": {"raw_history_days": 10},
        "families": {"level": [{"entity_id": TH, "name": "TH humidity", "family": "level", "asset": "th",
                                "device_id": "dev-th"}]},
        "assets": {}, "critical": list(critical)}))
    return str(path)


def _seen(tmp):
    """The packs before: the lock and its battery seen (one device), then a pack without them."""
    st = Store(str(tmp / "s.sqlite"))
    th = {"entity_id": TH, "family": "level", "seen_name": "TH sensor", "device": "dev-th"}
    st.pack_diff([{"entity_id": LOCK, "family": "security", "seen_name": "Example door", "device": "dev-door"},
                  {"entity_id": BATT, "family": "battery", "seen_name": "Example door", "device": "dev-door"}, th])
    st.pack_diff([th])
    return st


def _fx(tmp, states: dict, not_found=(), rules=None, logbook=()):
    fx = tmp / "fx"
    fx.mkdir(exist_ok=True)
    (fx / "states.json").write_text(json.dumps({"states": states, "not_found": list(not_found)}))
    (fx / "logbook.json").write_text(json.dumps({"entries": list(logbook)}))
    (fx / "rules.json").write_text(json.dumps(rules if rules is not None else [WATCHDOG]))
    return fx


def _recheck(tmp, states, now, not_found=(), critical=(LOCK,), rules=None, logbook=()):
    fx = _fx(tmp, states, not_found, rules, logbook)
    r = subprocess.run([sys.executable, os.path.join(SKILL, "scripts", "recheck.py"), "--store", str(tmp / "s.sqlite"),
                        "--pack", _pack(tmp, critical), "--fixture-dir", str(fx), "--now", now.isoformat()],
                       capture_output=True, text=True, env={**os.environ, "PYTHONPATH": PYTHONPATH}, timeout=60)
    assert r.returncode == 0, r.stderr
    return json.loads(r.stdout)


def _st(state="55"):
    return {"state": state, "last_changed": (T0 - timedelta(hours=1)).isoformat(), "attributes": {}}


def _missing(tmp):
    return [f for f in Store(str(tmp / "s.sqlite")).findings("open") if f["rule_id"] == "PM-MISSING"]


def test_a_critical_device_gone_from_the_villas_system_is_a_fault_within_the_five_minute_check(tmp_path):
    _seen(tmp_path)
    out = _recheck(tmp_path, {TH: _st()}, T0, not_found=[LOCK, BATT])
    (f,) = _missing(tmp_path)
    assert f["severity"] == "P2" and f["entity_id"] == LOCK
    assert f["summary"].startswith("Example door is missing from the villa's system since ")
    assert sorted(json.loads(f["detail"])["entities"]) == sorted([BATT, LOCK])  # one device, one fault
    assert json.loads(f["detail"])["named_in"] == ["automation 'Critical watchdog'"]
    (msg,) = out["send"]
    assert msg["to"] == "fm" and "Example door is missing from the villa's system" in msg["text"]
    assert msg["title"] == "Example Villa, devices missing on 31/10/2026 00:25.", msg["title"]   # the agreement's moment
    assert LOCK not in f["summary"] and "Home Assistant" not in msg["text"]
    # once: the next check sees it still missing and says nothing more
    assert _recheck(tmp_path, {TH: _st()}, T0 + timedelta(minutes=5), not_found=[LOCK, BATT])["send"] == []
    assert len(_missing(tmp_path)) == 1


def test_a_failed_read_is_never_missing(tmp_path):
    _seen(tmp_path)
    # no state for the lock, but the villa's system never answered "not found" (a timeout, a refusal)
    out = _recheck(tmp_path, {TH: _st()}, T0, not_found=[])
    assert _missing(tmp_path) == [] and out["send"] == []


def test_done_forgets_the_device_and_it_is_never_said_again(tmp_path):
    _seen(tmp_path)
    _recheck(tmp_path, {TH: _st()}, T0, not_found=[LOCK, BATT])
    st = Store(str(tmp_path / "s.sqlite"))
    (task,) = st.tasks("open")
    Problems(st).closed_in_kiosk(task["id"])
    _recheck(tmp_path, {TH: _st()}, T0 + timedelta(minutes=5), not_found=[LOCK, BATT])
    st = Store(str(tmp_path / "s.sqlite"))
    assert _missing(tmp_path) == [] and LOCK not in st.pack_seen_rows() and BATT not in st.pack_seen_rows()
    # still missing an hour on, still on the critical list: nothing opens again, nothing is sent
    out = _recheck(tmp_path, {TH: _st()}, T0 + timedelta(hours=1), not_found=[LOCK, BATT])
    assert _missing(tmp_path) == [] and out["send"] == [] and Store(str(tmp_path / "s.sqlite")).tasks("open") == []
    # ...and it answers again one day: watched again, missing again if it goes
    _recheck(tmp_path, {TH: _st(), LOCK: _st("locked")}, T0 + timedelta(hours=2))
    _recheck(tmp_path, {TH: _st()}, T0 + timedelta(hours=3), not_found=[LOCK])
    assert len(_missing(tmp_path)) == 1


def test_a_device_removed_on_purpose_is_not_looked_for_until_a_pack_has_it_again(tmp_path):
    # owner, 2026-12-28: "why checking them at all, since we have removed them?"
    _seen(tmp_path)
    _recheck(tmp_path, {TH: _st()}, T0, not_found=[LOCK, BATT])
    st = Store(str(tmp_path / "s.sqlite"))
    (task,) = st.tasks("open")
    Problems(st).closed_in_kiosk(task["id"])
    # closed by a person, and no automation names it as critical any more
    _recheck(tmp_path, {TH: _st()}, T0 + timedelta(minutes=5), not_found=[LOCK, BATT], critical=())
    nightly = _nightly()

    class Villa:
        def __init__(self, states):
            self.has, self.asked = states, set()

        def states(self, ids):
            self.asked |= set(ids)
            return {e: self.has[e] for e in ids if e in self.has}

        def not_found(self, ids):
            self.asked |= set(ids)
            return {e for e in ids if e not in self.has}

        def entity_entries(self, ids):
            return []

        def rules_mentioning(self, ids):
            return []

        def kept_from(self, now):
            return None

    def look(states, near):
        villa = Villa(states)
        found, _ = nightly.missing_findings(Store(str(tmp_path / "s.sqlite")), None, villa, T0, "UTC", near=near)
        return villa.asked, [f.entity_id for f in found]

    for near in ({TH}, None):                                    # the 5-minute check, the night's
        assert look({TH: _st()}, near) == ({TH}, [])
    # a pack made while the critical list still named it, then one made after it was taken out: still not looked for
    pack = lambda *ids: Store(str(tmp_path / "s.sqlite")).pack_diff([                                    # noqa: E731
        {"entity_id": e, "family": "level", "seen_name": e, "device": e} for e in ids])
    pack(TH, LOCK)
    pack(TH)
    for near in ({TH}, None):
        assert look({TH: _st()}, near) == ({TH}, [])
    # put back one day: the next pack has it, it is watched again, and missing again if it goes
    pack(TH, LOCK)
    assert look({TH: _st(), LOCK: _st("locked")}, {TH}) == ({TH, LOCK}, [])
    assert look({TH: _st()}, None)[1] == [LOCK]


def test_a_missing_device_that_comes_back_closes_its_fault(tmp_path):
    _seen(tmp_path)
    _recheck(tmp_path, {TH: _st()}, T0, not_found=[LOCK, BATT])
    out = _recheck(tmp_path, {TH: _st(), LOCK: _st("locked"), BATT: _st("80")}, T0 + timedelta(minutes=5))
    assert _missing(tmp_path) == [] and out["faults_changed"] is True
    st = Store(str(tmp_path / "s.sqlite"))
    assert st.tasks("open") == []
    assert [t["close_note"] for t in st.tasks(None)] == ["Cleared: back in the villa's system."]


def test_the_night_check_finds_a_device_gone_that_no_fault_was_about(tmp_path):
    _seen(tmp_path)
    fx = _fx(tmp_path, {TH: _st()}, [LOCK, BATT], rules=[])
    r = subprocess.run([sys.executable, os.path.join(SKILL, "scripts", "nightly.py"), "--pack", _pack(tmp_path, ()),
                        "--store", str(tmp_path / "s.sqlite"), "--fixture-dir", str(fx), "--skip-raw",
                        "--as-of", "2026-10-30", "--out", str(tmp_path / "res.json")],
                       capture_output=True, text=True, env={**os.environ, "PYTHONPATH": PYTHONPATH}, timeout=120)
    assert r.returncode == 0, r.stderr
    (f,) = _missing(tmp_path)
    assert f["severity"] == "P3" and json.loads(f["detail"])["named_in"] == []


def test_devices_gone_before_this_release_are_not_missing_now(tmp_path):
    import sqlite3
    path = str(tmp_path / "old.sqlite")
    db = sqlite3.connect(path)
    db.execute("CREATE TABLE pack_seen (entity_id TEXT PRIMARY KEY, first_seen TEXT, family TEXT, area TEXT, last_seen TEXT)")
    db.executemany("INSERT INTO pack_seen VALUES (?,?,?,?,?)",
                   [(TH, "a", "level", None, "2026-10-30T01:30:00"), (LOCK, "a", "security", None, "2026-09-01T01:30:00")])
    db.commit(); db.close()
    assert set(Store(path).pack_seen_rows()) == {TH}


def _left(tmp, at: datetime):
    """The packs' last sighting set two hours before `at`, and the villa's history of the door: its lock and battery
    reporting, then each one's removal row (no state) at 00:19:32 — as the villa recorded the lock that left."""
    import sqlite3
    db = sqlite3.connect(str(tmp / "s.sqlite"))
    db.execute("UPDATE pack_seen SET last_seen=?", ((at - timedelta(hours=2)).isoformat(),))
    db.commit(); db.close()
    gone = at.replace(minute=19, second=32)
    fx = tmp / "fx"
    fx.mkdir(exist_ok=True)
    (fx / "history_raw_door.json").write_text(json.dumps({"data": {"entities": [
        {"entity_id": LOCK, "states": [{"state": "locked", "last_changed": (at - timedelta(days=3)).isoformat()},
                                       {"state": "unlocked", "last_changed": (gone - timedelta(seconds=18)).isoformat()},
                                       {"state": "locked", "last_changed": (gone - timedelta(seconds=10)).isoformat()},
                                       {"state": None, "last_changed": gone.isoformat()}]},
        {"entity_id": BATT, "states": [{"state": "80", "last_changed": (at - timedelta(days=1)).isoformat()},
                                       {"state": None, "last_changed": gone.isoformat()}]}]}}))
    return gone


def test_a_missing_device_is_missing_since_it_left_never_since_the_check_first_looked(tmp_path):
    # villa, 2026-10-31: the lock left at 00:19:32; 0.12.420, started at 13:38, said "missing … since 31/10/2026 13:38"
    # (the moment its pack first lacked it). The villa's history says when it left: its removal row, the one with no state
    from vesta_shared.timeutil import moment_label
    _seen(tmp_path)
    gone = _left(tmp_path, T0)
    _recheck(tmp_path, {TH: _st()}, T0 + timedelta(hours=13), not_found=[LOCK, BATT])
    (f,) = _missing(tmp_path)
    assert f["summary"] == f"Example door is missing from the villa's system since {moment_label(gone, 'UTC')}."
    d = json.loads(f["detail"])
    assert d["since"] == gone.isoformat() and d["since_read"] is True


def test_when_it_left_is_the_agreements_answer_for_each_of_its_cases():
    # ⚠️ ONE RULE, THE KIOSK'S TOO (architecture review round 10, card 1): the device window on the tablet said "last
    # seen" at the start of what it read (the state carried over to it), Telegram the removal. The agreement's
    # leftAt.cases are the rows and the answer both sides give: the Kiosk's history source runs them, so does this.
    sys.path.insert(0, os.path.join(SKILL, "scripts"))
    import nightly
    from vesta_shared import agreement
    from vesta_shared.past import History

    class Cli:
        def __init__(self, rows):
            self.rows = rows

        def kept_from(self, now):
            return None

        def history_read(self, ids, start, end, now=None):
            return History({LOCK: self.rows}, start, end)
    cases = agreement.section("leftAt")["cases"]
    assert len(cases) >= 5
    for c in cases:
        got = nightly.left_at(Cli(c["rows"]), [LOCK], [{"last_seen": c["from"]}], T0)
        assert got == (c["leftAt"], True), c["_"]


def _ha(message, at):
    return {"name": "Home Assistant", "message": message, "domain": "homeassistant", "when": at.isoformat()}


def test_no_device_is_missing_while_the_villas_system_restarts_nor_for_the_agreed_minutes_after(tmp_path):
    # owner, 2026-11-13: stopped 14:43, started 14:47, an integration loaded at 14:52; "missing" opened at 14:49
    from vesta_shared import agreement
    settle = agreement.section("restartSettle")["minutes"]
    _seen(tmp_path)
    starting = [_ha("stopped", T0 - timedelta(minutes=10))]
    _recheck(tmp_path, {TH: _st()}, T0, not_found=[LOCK, BATT], logbook=starting)
    assert _missing(tmp_path) == []                                   # stopped, not started again yet
    just = starting + [_ha("started", T0 - timedelta(minutes=settle - 1))]
    _recheck(tmp_path, {TH: _st()}, T0, not_found=[LOCK, BATT], logbook=just)
    assert _missing(tmp_path) == []                                   # started, still settling
    later = T0 + timedelta(minutes=2)
    _recheck(tmp_path, {TH: _st()}, later, not_found=[LOCK, BATT], logbook=just)
    (f,) = _missing(tmp_path)                                         # settled and still not found: missing
    assert f["entity_id"] == LOCK


def test_the_five_minute_check_closes_nothing_while_the_villas_system_restarts(tmp_path):
    # owner, 2026-11-13: at 14:49, two minutes after a restart, two automation faults were "Cleared" while their device
    # was still offline; nothing is opened or closed by the 5-minute check until the villa's system has settled
    from vesta_shared import agreement
    settle = agreement.section("restartSettle")["minutes"]
    _seen(tmp_path)
    _recheck(tmp_path, {TH: _st()}, T0, not_found=[LOCK, BATT])
    (f,) = _missing(tmp_path)
    back = {TH: _st(), LOCK: _st("locked"), BATT: _st("90")}
    restarting = [_ha("stopped", T0 - timedelta(minutes=10)), _ha("started", T0 - timedelta(minutes=settle - 2))]
    out = _recheck(tmp_path, back, T0 + timedelta(minutes=1), logbook=restarting)
    assert _missing(tmp_path) == [f] and out["actions"] == []                  # still settling: left as it was
    _recheck(tmp_path, back, T0 + timedelta(minutes=5), logbook=restarting)
    assert _missing(tmp_path) == []                                            # settled, back: closed as before


def test_a_part_turned_off_in_the_villas_system_is_not_missing_and_its_fault_clears(tmp_path):
    """Owner, 2026-12-11: "Why do I see this fault in Vesta? I think the camera is there, right?" A camera's second
    picture (its substream), disabled in the villa's system on purpose, has no state and reads "not found": the camera
    was "missing from the villa's system" while it streamed. A part the villa's registry still lists, disabled, is
    not missing; the fault already raised for it clears at the next check."""
    _seen(tmp_path)
    _recheck(tmp_path, {TH: _st(), LOCK: _st("locked")}, T0, not_found=[BATT])
    assert [f["entity_id"] for f in _missing(tmp_path)], "the part with no state and not found: a fault first"
    (tmp_path / "fx" / "registry.json").write_text(json.dumps(
        {"entities": [{"entity_id": BATT, "disabled_by": "user"}], "areas": [], "devices": []}))
    fx = tmp_path / "fx"
    r = subprocess.run([sys.executable, os.path.join(SKILL, "scripts", "recheck.py"), "--store", str(tmp_path / "s.sqlite"),
                        "--pack", _pack(tmp_path), "--fixture-dir", str(fx),
                        "--now", (T0 + timedelta(minutes=5)).isoformat()],
                       capture_output=True, text=True, env={**os.environ, "PYTHONPATH": PYTHONPATH}, timeout=60)
    assert r.returncode == 0, r.stderr
    assert _missing(tmp_path) == []
    sys.path.insert(0, os.path.join(SKILL, "scripts"))
    from endings import OFF_NOTE
    assert OFF_NOTE in r.stdout, "its fault closes with the turned-off ending"


# ---- a missing device's fault ends by the one table of endings (endings.ENDS), whichever check reads it ----------
# Architecture review (owner, 2026-12-17: "Do all the recommended ones"): its endings lived in a side list each check
# called on its own; the table was made after three fixes reached only one of the two checks.

def _nightly():
    sys.path.insert(0, os.path.join(SKILL, "scripts"))
    import nightly
    return nightly


def _endings():
    sys.path.insert(0, os.path.join(SKILL, "scripts"))
    import endings
    return endings


def _missing_fault(fid=7):
    return {"id": fid, "rule_id": "PM-MISSING", "entity_id": LOCK, "detail": json.dumps({"entities": [LOCK, BATT]})}


def test_a_missing_fault_whose_device_answers_again_ends_back_in_the_villas_system():
    E = _endings()
    end = E.ending(_missing_fault(), E.missing_reading(present={LOCK: _st("locked")}))
    assert end is not None and end.note == "Cleared: back in the villa's system." and not end.handed


def test_a_missing_fault_whose_part_is_turned_off_ends_saying_turned_off_parts_are_not_watched():
    E = _endings()
    end = E.ending(_missing_fault(), E.missing_reading(present={LOCK: _st("locked")}, off={BATT}))
    assert end is not None and end.note == "Cleared: back in the villa's system."   # one part answers: back first
    end = E.ending(_missing_fault(), E.missing_reading(off={BATT}, forgotten={LOCK}))
    assert end is not None and end.note == (
        "Closed: this part is turned off in the villa's system, and turned-off parts are not watched.")
    assert E.ending(_missing_fault(), E.missing_reading(off={BATT})) is None   # the lock still missing: still open


def test_a_missing_fault_a_person_closed_ends_removed_on_purpose():
    E = _endings()
    end = E.ending(_missing_fault(7), E.missing_reading(dismissed=[7]))
    assert end is not None and end.note == "Closed: removed on purpose, no longer watched." and not end.handed
    assert E.ending(_missing_fault(8), E.missing_reading(dismissed=[7])) is None


def _turned_off(tmp):
    """The door's battery not found and its fault opened by the 5-minute check, then the villa's registry listing that
    part turned off on purpose (owner, 2026-12-11: a camera's substream, disabled, read "missing")."""
    _seen(tmp)
    _recheck(tmp, {TH: _st(), LOCK: _st("locked")}, T0, not_found=[BATT])
    assert len(_missing(tmp)) == 1
    (tmp / "fx" / "registry.json").write_text(json.dumps(
        {"entities": [{"entity_id": BATT, "disabled_by": "user"}], "areas": [], "devices": []}))


OFF_SAID = "Closed: this part is turned off in the villa's system, and turned-off parts are not watched."


def test_the_night_check_closes_a_missing_part_turned_off_saying_so(tmp_path):
    _turned_off(tmp_path)
    r = subprocess.run([sys.executable, os.path.join(SKILL, "scripts", "nightly.py"), "--pack", _pack(tmp_path),
                        "--store", str(tmp_path / "s.sqlite"), "--fixture-dir", str(tmp_path / "fx"), "--skip-raw",
                        "--as-of", "2026-10-31", "--out", str(tmp_path / "res.json")],
                       capture_output=True, text=True, env={**os.environ, "PYTHONPATH": PYTHONPATH}, timeout=120)
    assert r.returncode == 0, r.stderr
    assert _missing(tmp_path) == []
    assert [t["close_note"] for t in Store(str(tmp_path / "s.sqlite")).tasks(None)] == [OFF_SAID]
