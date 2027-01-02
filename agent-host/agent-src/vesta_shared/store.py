"""The agent's own memory: what Home Assistant forgets.

SQLite file (VESTA_STORE, default ./vesta_store.sqlite). One villa per file.
Tables:
  features    nightly per-asset numbers (the feature store, kept 24 months)
  findings    open and closed maintenance findings, one row per incident
  incidents   alert-desk records with the chase ladder state
  tasks       FM tasks, each mirrored as a VESTA Kiosk ticket (its id in todo_uid), with their rule id,
              their source ("finding:N" / "incident:N") — opened and closed through
              vesta_shared.problems, the one owner of a problem's lifecycle
  proposals   "VESTA suggests" items and their accept / later / ignore status
  cache       rendered reports and computed periods, keyed
  pack_seen   entity ids seen in the knowledge pack, for the onboarding diff
  heartbeat   the Home Assistant connection (ha_events) and the last agent tick
"""

from __future__ import annotations

import json
import os
import sqlite3
from datetime import datetime, timedelta, timezone
from typing import Any

from .limits import limit
from .timeutil import before, moment, moment_key

#: What this process wrote to a store's cache, {key: characters}: the end of a script's "reads" line (script.say_reads).
SAVED: dict[str, int] = {}

SCHEMA = """
CREATE TABLE IF NOT EXISTS features (
  day TEXT NOT NULL, entity_id TEXT NOT NULL, family TEXT NOT NULL,
  name TEXT NOT NULL, value REAL, meta TEXT,
  PRIMARY KEY (day, entity_id, name));
CREATE TABLE IF NOT EXISTS findings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rule_id TEXT NOT NULL, entity_id TEXT NOT NULL, family TEXT,
  opened_day TEXT NOT NULL, closed_day TEXT, severity TEXT,
  summary TEXT, detail TEXT, status TEXT DEFAULT 'open',
  UNIQUE (rule_id, entity_id, opened_day));
CREATE TABLE IF NOT EXISTS incidents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  key TEXT NOT NULL, rule_id TEXT, entity_id TEXT, severity TEXT,
  opened_at TEXT NOT NULL, last_seen_at TEXT, closed_at TEXT,
  count INTEGER DEFAULT 1, state TEXT DEFAULT 'new',
  asked_at TEXT, reasked_at TEXT, escalated_at TEXT, assignee TEXT,
  reply TEXT, payload TEXT, message_ids TEXT);
CREATE INDEX IF NOT EXISTS incidents_key ON incidents(key, closed_at);
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  rule_id TEXT, entity_id TEXT, todo_uid TEXT, summary TEXT,
  created_at TEXT, done_at TEXT, status TEXT DEFAULT 'open');
CREATE TABLE IF NOT EXISTS proposals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT, title TEXT, detail TEXT, benefit TEXT,
  created_at TEXT, status TEXT DEFAULT 'open', decided_at TEXT);
CREATE TABLE IF NOT EXISTS cache (
  key TEXT PRIMARY KEY, created_at TEXT, value TEXT);
CREATE TABLE IF NOT EXISTS pack_seen (
  entity_id TEXT PRIMARY KEY, first_seen TEXT, family TEXT, area TEXT, last_seen TEXT);
CREATE TABLE IF NOT EXISTS heartbeat (
  name TEXT PRIMARY KEY, at TEXT);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT, who TEXT, action TEXT, detail TEXT);
"""


class Incident:
    """The states an incident goes through — the alert desk's ladder — as every reader names them.

    ⚠️ ONE VOCABULARY (architecture review, 2026-10-07): the desk wrote these words, problems.py and the reports read
    them, each spelled by hand; "answered or cleared" existed twice."""
    ASKED, REASKED, ESCALATED = "asked", "reasked", "escalated"          # the facility manager is being chased
    DONE = "done"                                                        # a person's answer
    RESOLVED, RECOVERED = "resolved", "recovered"                        # its rule cleared / its source came back
    DIGEST, LOGGED = "digest", "logged"                                  # never chased: the morning list, the record
    # someone took its fault on in the VESTA Kiosk ("Open Ticket", owner 2026-10-15): open, no longer chased — it ends
    # as any open incident does (Home Assistant clears it, a person closes its ticket)
    TAKEN = "taken"
    # a "has not run" alert of a device that runs only when people are in, raised while nobody was there to use it
    # (the alert desk's held_while_expected; owner, 2026-11-12): open, its fault on the tablet's Watch, nobody chased —
    # asked when people have been in long enough and it still has not run (asked), or over when it runs
    HELD = "held"
    CHASED = (ASKED, REASKED, ESCALATED)
    ANSWERED_OR_CLEARED = (DONE, RESOLVED)    # over: its task and ticket close with it (not recovered)
    # an incident muted before 0.12.132 (Mute is gone): over too — its task and Kiosk fault close at the next repair,
    # never left open in the Cockpit for good (architecture review 19)
    ENDED = ANSWERED_OR_CLEARED + ("muted",)


class Notes:
    """An incident's notes (its `payload`), as every reader names them. Three kinds share the one record:

    - the alert's CLAIM — what its rule said (`message`, `blueprint`, `claim`, `bad_states`, `entities`, `mode`, …),
      written by the alert desk, read by the reports, investigations and problems;
    - the alert desk's own NOTES — its working state between ticks (`check_quiet`, `clear_since`, `silent_told`, …),
      spelled by the desk alone;
    - MAIL from the engine to the desk, read once and gone (`take_note`).

    ⚠️ CHANGED IN PLACE, NEVER REWRITTEN WHOLE (architecture review, 2026-10-17): five modules read the record, changed
    it and wrote the whole of it back — the desk read it, then the villa, then wrote its old copy, so a fault reopened in
    the Kiosk in between lost its "kiosk_reopened" and the facility manager was never told. `Store.note` changes only the
    keys it is given, against the record as it stands at that moment."""
    MESSAGE, BLUEPRINT = "message", "blueprint"                  # the alert's claim, read beyond the desk
    # ⚠️ NO LONGER WRITTEN NOR READ (owner, 2026-12-18: the cards' "What to do" line removed): what to do on site, as
    # the alert's route said it. Kept only so an alert desk edited on a villa before then (updates keep it) still runs.
    CHECK = "check"
    # whom the alert's PRIORITY reaches, as its card's "To:" says it (the alert desk's people_roles): its roles
    # ("owner", "fm"), or — a priority that reaches nobody — what it does instead ("digest", "log"), the desk's own
    # words (priority_does). Carried by the desk as it carries the check, so the engine never types the table; the
    # heading of every copy reads it (vesta_agent/notice.py). ⚠️ "TO:" FOLLOWS THE PRIORITY, NEVER THE CHAT THE RULE
    # POSTS IN (owner, 2026-10-17): a P3's own message in the owner's group read "To: Owner". Absent on an incident of
    # an older desk: the heading then says the roles the incident went to.
    TO = "to"
    # when the desk closes it if it stays over (owner, 2026-10-21: a door locked at 14:38:50 still a fault at 14:45, and
    # nothing said it waits 10 minutes clear): set by the desk while what it claims reads over (seen_again), gone when it
    # holds again; read by Problems.card for the Kiosk fault's `closesAt`
    CLOSES_AT = "closes_at"
    # the villa's visit as its latest event told it (the alert desk's: its record, steps, photos, cards, and `closes_at`,
    # when it closes if nothing more is seen); read by monitored_until for the Kiosk fault and every copy's last line
    VISIT = "visit"
    # why a held alert (Incident.HELD) is expected now, and until when it is held — {"since", "ran", "inside_h", "need_h",
    # "words"}: the desk's, rewritten at its looks; `words` (English) is its Kiosk fault's `expected` (Problems.card)
    HELD = "held"
    # what a cause's one alert explains (rules.yaml `one_cause`): {alert id: title} of those it stands for now, listed under
    # its own words (desk.details). An alert it stands for is HELD, its HELD note naming the cause: {"cause", "until", "words"}
    AFFECTED = "affected"
    # its Kiosk fault is made even though its task closed before one existed, made closed in one write (Tickets.repair):
    # ⚠️ A VISIT THE VILLA CLOSED WHILE VESTA WAS AWAY (owner's drills, 2026-11-07, #141, #143): its first event made an
    # open fault and a "new" pop-up on the tablet, shown open ~19s until the replayed close; set by the alert desk
    FAULT_CLOSED = "fault_closed"
    # how long its close is watched (owner 2026-10-23, every close 2026-10-25): written by THE close
    # (vesta_shared.alert_watch.close) from the terms below, gone when that close cannot come back; every reader asks
    # alert_watch (until, watching, reopens). An open incident of a desk before 0.6.350 carried it while open.
    WATCH_MINUTES = "watch_minutes"
    # what a watch is made of, the alert desk's two settings (alert_watch.terms: its reopen window and its read-again
    # wait), carried on every open incident by the desk as it carries the check, so a close the engine makes (the
    # Cockpit's) never reads the skill's settings
    WATCH_TERMS = "watch_terms"
    # the close whose watch the desk has ended (its closed_at): every copy said "Closed on …", its alert struck (owner,
    # 2026-10-25); written by the desk's watch_over, read by Incidents.watching — a later close is watched again
    WATCH_OVER = "watch_over"
    # ⚠️ "NOT A PROBLEM" HOLDS WHILE IT LASTS (owner, 2026-11-20, #201: a door left unlocked on purpose, "Not a problem"
    # pressed at 01:36, reopened "Back" by its rule's repeat at 01:59, and again at 02:29): a person's "Not a problem",
    # {"since": its close, "seen": the rule's latest repeat}. Written by THE close (alert_watch.close), read by
    # alert_watch.lasting, gone with the villa's all-clear for it (alert_watch.lasted) or when the alert opens again
    LASTING = "lasting_close"
    KIOSK_REOPENED = "kiosk_reopened"                            # mail: who reopened its fault in the Kiosk, and when
    # who took it on as a ticket and when ("Ticket opened by JM on …", kiosk_words.taken), in the Kiosk or from Telegram:
    # written by Problems.taken_in_kiosk, read by Incidents.taken — its buttons offered `until: taken` go (owner,
    # 2026-11-05). Kept whatever its state becomes after (a Need help escalates it: still taken on)
    TAKEN_ON = "taken_on"
    UNREACHED = "unreached"                                      # mail: Telegram refused every chat of the FM's
    # ⚠️ NEED HELP ON EVERY CARD (owner, 2026-10-30: every Cockpit card offers Done · Need help · Open Ticket): mail, who
    # pressed Need help on this alert's card in the Kiosk, and when (kiosk_words.helped) — the desk escalates it as a
    # Telegram Need help does
    KIOSK_HELP = "kiosk_help"
    # ⚠️ A CLOSE IN THE COCKPIT IS TOLD BY THE DESK (architecture review 23, card 1): mail, a person's Done or "Not a
    # problem" on this alert's card in the Kiosk, as the Kiosk recorded it (kiosk_words.closed, stored) — the desk tells
    # it in every chat with the watch its close wrote, as it tells a Telegram Done. The engine told it itself, without
    # the watch: "(closed)" and no "Watch 4h", and a return within minutes opened a new number
    KIOSK_CLOSED = "kiosk_closed"
    # ⚠️ A PERSON'S CLOSE IS KEPT AS WHAT HAPPENED (architecture review 2026-12-19, item 3): which button, where, who
    # (message_format.close_fact), worded when it is shown (Problems.reply_said) — its sentence was kept (`reply`), and
    # each change of words searched and replaced the old ones at every showing. Written by Problems.person_done, gone
    # when the alert opens again (alert_watch.RUN_NOTES)
    CLOSED_BY = "closed_by"
    # a person answered this run of the alert, kept when that run opens again (still there after a Done, worse after a
    # "Not a problem", its fault reopened): its `reply` and its close go then (`answered` is the one reading)
    ANSWERED = "answered_run"
    # the alert's claim, on an alert the desk opened for a Need help on a fault that had none (a night-check finding, a
    # person's ticket): what it stands for, "task:<id>" or "kiosk:<ticket id>" — its close closes that too
    HELP_OF = "help_of"


def notes_of(inc) -> dict:
    """An incident's notes (a store row or a dict): {} when it has none or they cannot be read."""
    try:
        p = json.loads((dict(inc) if inc is not None else {}).get("payload") or "{}")
    except (TypeError, ValueError):
        return {}
    return p if isinstance(p, dict) else {}


def answered(inc) -> bool:
    """Did a person answer this run of incident `inc`, in any way and any place: Done, No action needed, Not a problem,
    Need help, Open Ticket, on Telegram, in VESTA or on the villa's own card of a visit? An alert that ended by itself is
    not answered; one a person's Need help opened (Notes.HELP_OF) is that person's."""
    inc = dict(inc)
    if inc.get("state") == Incident.DONE or inc.get("reply"):
        return True
    p = notes_of(inc)
    visit = p.get(Notes.VISIT)
    return bool(p.get(Notes.ANSWERED) or p.get(Notes.KIOSK_HELP) or p.get(Notes.HELP_OF)
                or (isinstance(visit, dict) and visit.get("answered")))


def only_held(inc) -> bool:
    """Was this run of incident `inc` only held back (Incident.HELD: expected, or listed on its cause's alert), nobody
    ever asked?"""
    inc = dict(inc)
    if inc.get("state") != Incident.HELD and not notes_of(inc).get(Notes.HELD):
        return False
    asked = inc.get("asked_at")
    return not asked or before(asked, inc.get("reopened_at") or inc["opened_at"])


def open_seconds(task: dict) -> float | None:
    """How long closed task `task` was really open: each of its openings, never the time between a close and a
    reopening. None while it is open. A task reopened before its openings were kept (`open_before_s`, 2027-01-02) counts
    from its last reopening."""
    end, start = moment(task.get("done_at")), moment(task.get("reopened_at") or task.get("created_at"))
    if end is None or start is None:
        return None
    return float(task.get("open_before_s") or 0) + max((end - start).total_seconds(), 0.0)


def entity_names(entities, entity_id) -> list[str]:
    """The entities an alert names, once each, in its order: `entities` (a list, or one id), then `entity_id`, which
    the desk joins with commas when the alert named several. The ONE reading (alert_cover.named for an incident,
    alert_cover.named_in for an event; architecture review, 2026-12-05)."""
    ents = [entities] if isinstance(entities, str) else entities if isinstance(entities, list) else []
    out: list[str] = []
    for e in list(ents) + str(entity_id or "").split(","):
        e = str(e or "").strip()
        if e and "." in e and e not in out:
            out.append(e)
    return out


def alerted_states(inc) -> tuple[list[str], set[str]] | None:
    """(entities, bad states) when an incident's alert said which states are bad — its `bad_states`, else the `state`
    it alerted on — and its states are what it is about (no `mode`, or "state"); None otherwise.

    ⚠️ A NUMBER'S BAD STATES ONLY SAY WHEN IT CANNOT BE READ (2026-10-20): a numeric rule (critical_condition in
    `numeric` mode, e.g. a phase over 6200 W) sends its blueprint's default bad_states ["unavailable"] in every event.
    The alert desk read them as "this alert is about being unavailable" and so did the night check, which then took an
    open OVERLOAD alert as already covering the meter's offline fault. ONE reading, here, for both skills."""
    p = notes_of(inc)
    if p.get("mode") not in (None, "state"):
        return None
    ents = entity_names(p.get("entities"), (dict(inc) if inc is not None else {}).get("entity_id"))
    bad = p.get("bad_states") or ([p["state"]] if p.get("state") else [])
    return (ents, set(bad)) if ents and bad else None


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class Store:
    def __init__(self, path: str | None = None):
        self.path = path or os.environ.get("VESTA_STORE", "vesta_store.sqlite")
        #: the check's run writing the faults (problems.Session: its restart guard and its fault log), None outside one
        self.fault_session = None
        self.db = sqlite3.connect(self.path)
        # ⚠️ THE JOURNAL STAYS IN PLACE, EMPTIED (security audit A3-1, 2026-12-25): a skill's script runs as a user that
        # owns this file and its journal, never their folder (vesta_agent.script_user.prepare_store). SQLite's default
        # deletes the journal after each write and makes it again at the next: two changes to the folder, refused.
        # Every opener asks the same, the agent too: one that deleted the journal would stop the scripts' next write.
        self.db.execute("PRAGMA journal_mode=TRUNCATE")
        self.db.row_factory = sqlite3.Row
        self.db.executescript(SCHEMA)
        # ⚠️ A FORMAT CHANGE CARRIES ITS MIGRATION: a store written before 0.6.16 has tasks without
        # these columns, and outlives the release that adds them.
        # ⚠️ NO "NOT FOUND", NO "MUTE" (owner, 2026-10-10: "too complex for now, I want to simplify it"): an incident
        # answered "Not found" is chased again from now (asked, its 15 minutes restarting), and the mutes go — an alert
        # is never silenced any more. A muted incident stays closed as it was; its fault waits in the Kiosk.
        self.db.execute("UPDATE incidents SET state='asked', asked_at=? WHERE state='not_found' AND closed_at IS NULL",
                        (_now(),))
        self.db.execute("DROP TABLE IF EXISTS mutes")
        cols = {r["name"] for r in self.db.execute("PRAGMA table_info(tasks)")}
        # close_note / closed_who: what its fault's close says, and the person who closed it — kept with the task so a
        # close the Kiosk did not receive is redone as it was meant (architecture review, 2026-10-14)
        # reopen_note: what its fault's reopening says ("Back again." / "Still there after the close.") — the desk's words
        # were dropped on the way and the Kiosk wrote its own "Back again" for both (architecture review, 2026-10-18)
        # last_closed_at: when it was last closed — kept when it opens again, as close_note and closed_who are (done_at
        # is not): "Done in the Cockpit on 04/11/2026 23:45 (JM), but still there" said the read's time and no one
        # (architecture review 23, card 6)
        for col in ("source", "check_text", "reopened_at", "reopened_by", "close_note", "closed_who", "reopen_note",
                    "last_closed_at"):
            if col not in cols:
                self.db.execute(f"ALTER TABLE tasks ADD COLUMN {col} TEXT")
        # open_before_s: how long it was open before its latest reopening (open_seconds)
        if "open_before_s" not in cols:
            self.db.execute("ALTER TABLE tasks ADD COLUMN open_before_s REAL")
        # close_fact: a person's close kept as what happened (message_format.close_fact: which button, where, who), worded
        # when shown (Problems.done_where, note_said), kept when it opens again as close_note is (architecture review
        # 2026-12-19, item 3: "Done in the VESTA UI" read "Done in the Cockpit" once the place had a new name)
        if "close_fact" not in cols:
            self.db.execute("ALTER TABLE tasks ADD COLUMN close_fact TEXT")
            self._closes_as_facts()
        # reopen_told_at: when someone was told of a PERSON's reopening of the task's fault in the Kiosk — NULL until a
        # skill tells them (the preventive-maintenance recheck, every 5 minutes; an alert's: the desk, marked at once).
        # A row from before the column was told at the time (the engine itself sent it): marked as told, never again.
        if "reopen_told_at" not in cols:
            self.db.execute("ALTER TABLE tasks ADD COLUMN reopen_told_at TEXT")
            self.db.execute("UPDATE tasks SET reopen_told_at=reopened_at WHERE reopened_by IS NOT NULL")
        # a finding that comes back (vesta_shared.problems AGAIN_DAYS) keeps when it came back and the days it was seen —
        # columns of their own, since the night rewrites `detail` each time it sees it (architecture review 23)
        cols = {r["name"] for r in self.db.execute("PRAGMA table_info(findings)")}
        # seen_at / settle_minutes: when its source was last read still bad, and the settle time its skill gave with it
        # — a person's close holds until a reading that long after it (Problems.wants_open; architecture review,
        # 2026-10-19)
        for col in ("reopened_day", "reopened_at", "occurrences", "seen_at", "settle_minutes"):
            if col not in cols:
                self.db.execute(f"ALTER TABLE findings ADD COLUMN {col} TEXT")
        # ...and so does an incident (architecture review 24): its earlier runs, each with when it opened, closed and how
        cols = {r["name"] for r in self.db.execute("PRAGMA table_info(incidents)")}
        for col in ("reopened_at", "occurrences"):
            if col not in cols:
                self.db.execute(f"ALTER TABLE incidents ADD COLUMN {col} TEXT")
        # pack_seen keeps, for a device that leaves the villa's system, what the night check and the recheck need to
        # say so (PM-MISSING): its name and its device as the last pack had them, and when a pack first no longer had it
        # (gone_at). ⚠️ GONE BEFORE THIS COLUMN IS NOT MISSING NOW (0.6.406): every device ever removed stayed in the
        # table; the first night would have opened a fault for each. The rows a pack had already dropped are forgotten
        # here, once.
        cols = {r["name"] for r in self.db.execute("PRAGMA table_info(pack_seen)")}
        if "gone_at" not in cols:
            for col in ("name", "device", "gone_at"):
                if col not in cols:
                    self.db.execute(f"ALTER TABLE pack_seen ADD COLUMN {col} TEXT")
            self.db.execute("DELETE FROM pack_seen WHERE last_seen < (SELECT MAX(last_seen) FROM pack_seen)")
        # ...and its rows are rewritten ONCE in today's shape (0.6.42), so no reader keeps a second way of
        # reading them: a task's source is the latest finding, else incident, of its rule and device
        # ("none:0" when neither exists: it then waits for a person, as before), and its "<what> Check: <how>"
        # text is split in two.
        for t in self.db.execute("SELECT id, rule_id, entity_id, summary FROM tasks WHERE source IS NULL").fetchall():
            src = "none:0"
            for kind in ("finding", "incident"):
                r = self.db.execute(f"SELECT id FROM {kind}s WHERE rule_id=? AND entity_id=? ORDER BY id DESC LIMIT 1",
                                    (t["rule_id"], t["entity_id"])).fetchone()
                if r:
                    src = f"{kind}:{r['id']}"
                    break
            what, _, check = (t["summary"] or "").partition(" Check: ")
            self.db.execute("UPDATE tasks SET source=?, summary=?, check_text=? WHERE id=?",
                            (src, what if check else t["summary"], check.strip() or None, t["id"]))
        self.db.commit()

    @staticmethod
    def now() -> str:
        return _now()

    # features ------------------------------------------------------------
    def put_feature(self, day: str, entity_id: str, family: str, name: str, value: float | None, meta: dict | None = None):
        self.db.execute("INSERT OR REPLACE INTO features VALUES (?,?,?,?,?,?)",
                        (day, entity_id, family, name, value, json.dumps(meta or {})))
        self.db.commit()

    def put_features(self, day: str, entity_id: str, family: str, values: dict[str, float | None]):
        """put_feature for each {name: value} of one device's day, in ONE write to disk."""
        self.db.executemany("INSERT OR REPLACE INTO features VALUES (?,?,?,?,?,?)",
                            [(day, entity_id, family, name, value, "{}") for name, value in values.items()])
        self.db.commit()

    # findings ------------------------------------------------------------
    def open_finding(self, rule_id: str, entity_id: str) -> sqlite3.Row | None:
        return self.db.execute("SELECT * FROM findings WHERE rule_id=? AND entity_id=? AND status='open' ORDER BY id DESC LIMIT 1",
                               (rule_id, entity_id)).fetchone()

    def raise_finding(self, rule_id: str, entity_id: str, family: str, day: str, severity: str, summary: str, detail: dict) -> tuple[int, bool]:
        """Returns (id, is_new). An open finding for the same rule+entity is updated, not duplicated.

        ⚠️ THE SAME NIGHT RUN AGAIN (villa, 2026-10-06: nightly.py tried from the page for a day already judged) finds
        that day's row for the rule+entity, closed if it was an event (closed the night it fires): it is opened again
        and is not new — not a UNIQUE (rule_id, entity_id, opened_day) crash, not the same news twice."""
        cur = self.open_finding(rule_id, entity_id)
        if not cur:
            cur = self.db.execute("SELECT * FROM findings WHERE rule_id=? AND entity_id=? AND opened_day=?",
                                  (rule_id, entity_id, day)).fetchone()
        if cur:
            self.db.execute("UPDATE findings SET detail=?, summary=?, severity=?, status='open', closed_day=NULL WHERE id=?",
                            (json.dumps(detail), summary, severity, cur["id"]))
            self.db.commit()
            return cur["id"], False
        c = self.db.execute("INSERT INTO findings (rule_id, entity_id, family, opened_day, severity, summary, detail) VALUES (?,?,?,?,?,?,?)",
                            (rule_id, entity_id, family, day, severity, summary, json.dumps(detail)))
        self.db.commit()
        return c.lastrowid, True

    def last_closed_finding(self, rule_id: str, entity_id: str, since_day: str) -> dict | None:
        """The latest finding for rule+entity closed on `since_day` or later, whatever day it opened."""
        r = self.db.execute("SELECT * FROM findings WHERE rule_id=? AND entity_id=? AND status='closed' AND closed_day>=? "
                            "ORDER BY id DESC LIMIT 1", (rule_id, entity_id, since_day)).fetchone()
        return dict(r) if r else None

    def reopen_finding(self, fid: int, severity: str, summary: str, detail: dict, day: str, seen: list[str]) -> None:
        """Open again on `day` (reopened_at: now), with the days it was seen."""
        self.db.execute("UPDATE findings SET detail=?, summary=?, severity=?, status='open', closed_day=NULL, reopened_day=?, "
                        "reopened_at=?, occurrences=? WHERE id=?",
                        (json.dumps(detail), summary, severity, day, _now(), json.dumps(seen), fid))
        self.db.commit()

    def close_finding(self, rule_id: str, entity_id: str, day: str):
        self.db.execute("UPDATE findings SET status='closed', closed_day=? WHERE rule_id=? AND entity_id=? AND status='open'",
                        (day, rule_id, entity_id))
        self.db.commit()

    def finding(self, fid: int) -> dict | None:
        r = self.db.execute("SELECT * FROM findings WHERE id=?", (fid,)).fetchone()
        return dict(r) if r else None

    def finding_seen(self, fid: int, at: str, settle_minutes: float | None) -> None:
        """Finding `fid` read still bad at `at`; `settle_minutes`: how long after a person's close such a reading must
        come to count (its skill's setting; None: the skill named none)."""
        self.db.execute("UPDATE findings SET seen_at=?, settle_minutes=? WHERE id=?",
                        (at, None if settle_minutes is None else str(float(settle_minutes)), fid))
        self.db.commit()

    def set_finding_detail(self, fid: int, detail: dict) -> None:
        self.db.execute("UPDATE findings SET detail=? WHERE id=?", (json.dumps(detail), fid))
        self.db.commit()

    def features_of(self, entity_id: str, family: str, name: str, since_day: str = "") -> dict[str, float | None]:
        """One daily figure of `entity_id` from `since_day` on: {day: value} (vesta_shared.occupancy keeps the villa's
        state per day this way)."""
        rows = self.db.execute("SELECT day, value FROM features WHERE entity_id=? AND family=? AND name=? AND day >= ?",
                               (entity_id, family, name, since_day)).fetchall()
        return {r[0]: r[1] for r in rows}

    def prune_features(self, before_day: str) -> int:
        """The daily figures per device older than `before_day` (housekeeping, settings.keep)."""
        n = self.db.execute("DELETE FROM features WHERE day < ?", (before_day,)).rowcount
        self.db.commit()
        return max(n, 0)

    def findings(self, status: str | None = None, since_day: str | None = None) -> list[dict]:
        q, args = "SELECT * FROM findings WHERE 1=1", []
        if status:
            q += " AND status=?"; args.append(status)
        if since_day:
            q += " AND opened_day>=?"; args.append(since_day)
        return [dict(r) for r in self.db.execute(q + " ORDER BY opened_day, id", args)]

    # incidents -----------------------------------------------------------
    def find_open_incident(self, key: str) -> sqlite3.Row | None:
        return self.db.execute("SELECT * FROM incidents WHERE key=? AND closed_at IS NULL ORDER BY id DESC LIMIT 1", (key,)).fetchone()

    def new_incident(self, key: str, rule_id: str, entity_id: str, severity: str, payload: dict, at: str | None = None) -> int:
        at = at or _now()
        c = self.db.execute("INSERT INTO incidents (key, rule_id, entity_id, severity, opened_at, last_seen_at, payload) VALUES (?,?,?,?,?,?,?)",
                            (key, rule_id, entity_id, severity, at, at, json.dumps(payload)))
        self.db.commit()
        return c.lastrowid

    def touch_incident(self, iid: int, at: str | None = None, counted: bool = True):
        """Incident `iid` seen again at `at`: one more time of it, unless it only blinked (`counted` False)."""
        self.db.execute("UPDATE incidents SET count=count+?, last_seen_at=? WHERE id=?", (int(counted), at or _now(), iid))
        self.db.commit()

    def update_incident(self, iid: int, **fields):
        cols = ", ".join(f"{k}=?" for k in fields)
        self.db.execute(f"UPDATE incidents SET {cols} WHERE id=?", (*fields.values(), iid))
        self.db.commit()

    def move(self, iid: int, frm: tuple[str, ...], to: str, *, same: dict | None = None, **fields) -> bool:
        """Incident `iid` goes to state `to` (with `fields`: its stamps) only if it is still open and in one of `frm` —
        read and written under one lock. False when it moved on meanwhile (nothing is written). `same`: columns that
        must still say what the caller read (an alert raised to P1 meanwhile is "asked" again, but not the same asking).

        ⚠️ A STATE IS NEVER WRITTEN BLIND (architecture review scan 2, 2026-10-19): the desk's tick read "asked", then
        wrote "reasked" — a person's "Open Ticket" in the Cockpit (TAKEN, written by the engine's own process) landing
        in between was overwritten and the chase started again (the bug 0abbc196 fixed, back by another road)."""
        self.db.commit()
        self.db.execute("BEGIN IMMEDIATE")
        try:
            read = same or {}
            row = self.db.execute(f"SELECT {', '.join(('state', 'closed_at', *read))} FROM incidents WHERE id=?",
                                  (iid,)).fetchone()
            ok = bool(row) and row[1] is None and row[0] in frm and list(row[2:]) == list(read.values())
            if ok:
                cols = {"state": to, **fields}
                self.db.execute(f"UPDATE incidents SET {', '.join(f'{k}=?' for k in cols)} WHERE id=?",
                                (*cols.values(), iid))
            self.db.commit()
        except BaseException:
            self.db.rollback()
            raise
        return ok

    def note(self, iid: int, set: dict | None = None, drop=(), **fields) -> dict:
        """Incident `iid`'s notes changed in place: `set` merged in, `drop` removed — against the record as it stands
        NOW, in one write (`Notes`), with any other column in `fields`. Returns the notes as written."""
        self.db.commit()                                  # nothing of this connection's left open under the lock
        self.db.execute("BEGIN IMMEDIATE")               # no other writer between the read and the write
        try:
            p = notes_of(self.db.execute("SELECT payload FROM incidents WHERE id=?", (iid,)).fetchone())
            p.update(set or {})
            for k in drop:
                p.pop(k, None)
            cols = {"payload": json.dumps(p), **fields}
            self.db.execute(f"UPDATE incidents SET {', '.join(f'{k}=?' for k in cols)} WHERE id=?", (*cols.values(), iid))
            self.db.commit()
        except BaseException:
            self.db.rollback()
            raise
        return p

    def take_note(self, iid: int, key: str, **fields):
        """A note read once and gone (engine → desk mail, `Notes`), with any other column in `fields`: its value, None
        when there is none (and then nothing is written)."""
        self.db.commit()
        self.db.execute("BEGIN IMMEDIATE")
        try:
            p = notes_of(self.db.execute("SELECT payload FROM incidents WHERE id=?", (iid,)).fetchone())
            value = p.pop(key, None)
            if value is not None:
                cols = {"payload": json.dumps(p), **fields}
                self.db.execute(f"UPDATE incidents SET {', '.join(f'{k}=?' for k in cols)} WHERE id=?",
                                (*cols.values(), iid))
            self.db.commit()
        except BaseException:
            self.db.rollback()
            raise
        return value

    def incidents(self, open_only: bool = True) -> list[dict]:
        q = "SELECT * FROM incidents" + (" WHERE closed_at IS NULL" if open_only else "") + " ORDER BY id"
        return sorted((dict(r) for r in self.db.execute(q)), key=lambda r: moment_key(r["opened_at"]))

    def incidents_of_key(self, key: str) -> list[dict]:
        """Every incident of one alert (its rule and device), open or closed, oldest first."""
        return sorted((dict(r) for r in self.db.execute("SELECT * FROM incidents WHERE key=? ORDER BY id", (key,))),
                      key=lambda r: moment_key(r["opened_at"]))

    def incident(self, iid: int) -> dict | None:
        r = self.db.execute("SELECT * FROM incidents WHERE id=?", (iid,)).fetchone()
        return dict(r) if r else None

    @staticmethod
    def runs_kept_days() -> int:
        """How long an incident's earlier runs are kept (the monthly report reads a month back)."""
        return limit("alerts.runs_kept_days", 40, unit="days", group="keep", lo=7, hi=3650,
                     says="Retention period of previous occurrences of an alert, used in the monthly report.",
                     reached="Earlier occurrences are removed and not counted.", told="")

    def reopen_incident(self, iid: int, at: str, message: str | None = None) -> None:
        """Incident `iid`, closed, open again at `at`: the run that ended is kept as an occurrence (opened, closed, how,
        its own words `message`, how many alerts it counted, whether a person answered it or it was only held); runs older than runs_kept_days() go. The new run counts
        its own alerts from one, seen last at `at`.

        ⚠️ A RUN COUNTS ITS OWN (owner, 2026-11-06, #125-P1: "6 times since 18:20" in a run reopened at 18:34): the count
        went on from the run that ended, and the reopening counted itself once more on top."""
        inc = self.incident(iid)
        cutoff = moment(at) - timedelta(days=self.runs_kept_days())
        past = [o for o in json.loads(inc.get("occurrences") or "[]") if before(cutoff, o["opened_at"], or_same=True)] + [
            {"opened_at": inc.get("reopened_at") or inc["opened_at"], "closed_at": inc.get("closed_at"), "state": inc.get("state"),
             "count": inc.get("count"), "answered": answered(inc), "held": only_held(inc), **({"message": message} if message else {})}]
        self.update_incident(iid, closed_at=None, reply=None, reopened_at=at, occurrences=json.dumps(past), count=1,
                             last_seen_at=at)
        self.note(iid, drop=(Notes.ANSWERED,))                   # the run that ended was answered, not this one

    def incident_occurrences(self, since=None, until=None) -> list[dict]:
        """Every run of every incident as its own row — an incident reopened "Back again" is as many alerts as it had
        runs (architecture review 24: 145 drops in a week read as one alert, opened on the 1st): the earlier runs with
        their own opening, closing and outcome, the current one as the incident row says it. `since`, `until`: only the
        runs that opened from the one and before the other (a stored moment or a datetime). Each says whether a person
        answered it (`answered`) and whether it was only held, nobody asked (`held`); a run that ended before these were
        kept is answered when it ended by a person's close.

        ⚠️ THE PERIOD IS JUDGED HERE, BY THE MOMENT (architecture review, 2027-01-01): a visit's moment is stored in the
        villa's time, an alert's in UTC, and the report compared them as text with its bounds: a break-in of Sunday
        18:00 was missing from that week, which read "All quiet"."""
        out = []
        for i in self.incidents(open_only=False):
            for o in json.loads(i.get("occurrences") or "[]"):
                # each run in its own words (architecture review 25: the earlier runs read the latest run's text)
                payload = i.get("payload")
                if o.get("message"):
                    payload = json.dumps({**json.loads(payload or "{}"), "message": o["message"]})
                out.append({**i, "opened_at": o["opened_at"], "closed_at": o.get("closed_at"), "state": o.get("state"),
                            "reply": None, "payload": payload, "held": bool(o.get("held")),
                            "answered": bool(o.get("answered", o.get("state") == Incident.DONE))})
            out.append({**i, "opened_at": i.get("reopened_at") or i["opened_at"], "answered": answered(i),
                        "held": only_held(i)})
        return sorted((r for r in out if (since is None or before(since, r["opened_at"], or_same=True))
                       and (until is None or before(r["opened_at"], until))), key=lambda r: moment_key(r["opened_at"]))

    def count_incidents(self, rule_id: str, since_iso: str) -> int:
        """How many times `rule_id` alerted since `since_iso` — every run, a reopened incident's included."""
        return self.incident_counts(since_iso).get(rule_id, 0)

    def incident_counts(self, since_iso: str) -> dict[str, int]:
        """{rule: how many times it alerted since `since_iso`}, every run counted, in one read of the incidents still
        open or touched since then. (The retune proposal counts the unanswered ones of each device, the desk's `unanswered`:
        this stays for an alert desk edited on a villa before 2027-01-02.)"""
        counts: dict[str, int] = {}
        # the rows to look at, by their text and a day wider than asked (a moment's zone moves it less than a day); which
        # runs count, by the moment
        wide = (moment(since_iso) - timedelta(days=1)).astimezone(timezone.utc).isoformat()
        for i in self.db.execute("SELECT rule_id, opened_at, reopened_at, occurrences FROM incidents "
                                 "WHERE closed_at IS NULL OR closed_at >= ? OR last_seen_at >= ?", (wide, wide)):
            runs = [o["opened_at"] for o in json.loads(i["occurrences"] or "[]")] + [i["reopened_at"] or i["opened_at"]]
            n = sum(1 for r in runs if before(since_iso, r, or_same=True))
            if n:
                counts[i["rule_id"]] = counts.get(i["rule_id"], 0) + n
        return counts

    # tasks -----------------------------------------------------------------
    def add_task(self, rule_id: str, entity_id: str, summary: str, todo_uid: str | None = None,
                 source: str | None = None) -> int:
        """Opening a task is vesta_shared.problems.Problems.open_task's job; this only writes the row. (Its `check_text`
        column, what to do on site, is no longer written nor read: owner, 2026-12-18.)"""
        c = self.db.execute("INSERT INTO tasks (rule_id, entity_id, todo_uid, summary, created_at, source) "
                            "VALUES (?,?,?,?,?,?)", (rule_id, entity_id, todo_uid, summary, _now(), source))
        self.db.commit()
        return c.lastrowid

    def set_task_uid(self, task_id: int, uid: str):
        """The Facility ticket the engine created for this task (column kept from the to-do era)."""
        self.db.execute("UPDATE tasks SET todo_uid=? WHERE id=?", (uid, task_id)); self.db.commit()

    def task(self, task_id: int) -> dict | None:
        r = self.db.execute("SELECT * FROM tasks WHERE id=?", (task_id,)).fetchone()
        return dict(r) if r else None

    def open_task(self, rule_id: str, entity_id: str) -> dict | None:
        r = self.db.execute("SELECT * FROM tasks WHERE rule_id=? AND entity_id=? AND status='open'", (rule_id, entity_id)).fetchone()
        return dict(r) if r else None

    def last_task(self, source: str) -> dict | None:
        """The latest task about `source` ("incident:12", "finding:3"), whatever its status."""
        r = self.db.execute("SELECT * FROM tasks WHERE source=? ORDER BY id DESC LIMIT 1", (source,)).fetchone()
        return dict(r) if r else None

    def reopen_task(self, task_id: int, summary: str, by: str | None = None, note: str | None = None,
                    at: str | None = None) -> None:
        """Open again (`by`: the person who reopened its fault in the Kiosk, `at` when the Kiosk recorded it — now when
        not said; None: its problem came back), `note` what its fault's reopening says (Problems.card). A person's
        reopening is untold until a skill tells someone (reopening_told). The time it was open until now is kept
        (open_seconds)."""
        at, was = at or _now(), self.task(task_id) or {}
        so_far = open_seconds({**was, "done_at": was.get("done_at") or at}) or 0.0
        self.db.execute("UPDATE tasks SET status='open', done_at=NULL, summary=?, reopened_at=?, reopened_by=?, reopen_note=?, "
                        "reopen_told_at=NULL, open_before_s=? WHERE id=?",
                        (summary, at, by, note or None, so_far, task_id))
        self.db.commit()

    def untold_reopenings(self) -> list[dict]:
        """The open tasks whose fault a PERSON reopened in the Kiosk and nobody has been told of yet (oldest first). A
        skill tells them and marks each (reopening_told); an engine running with an older skill that does not simply
        leaves them marked untold — nothing is lost, nothing is sent twice."""
        return [dict(r) for r in self.db.execute(
            "SELECT * FROM tasks WHERE status='open' AND reopened_by IS NOT NULL AND reopen_told_at IS NULL "
            "ORDER BY reopened_at, id")]

    def untold_findings_reopened(self, note: str) -> list[dict]:
        """The open tasks about a FINDING the agent reopened with `note` (Problems.STILL_THERE: a person's close, then
        the source read still bad) that nobody has been told of yet (oldest first) — the preventive-maintenance recheck
        tells them and marks each (reopening_told). An alert's is the alert desk's to tell (its source is an incident)."""
        return [dict(r) for r in self.db.execute(
            "SELECT * FROM tasks WHERE status='open' AND reopened_by IS NULL AND reopen_note=? AND reopen_told_at IS NULL "
            "AND source LIKE 'finding:%' ORDER BY reopened_at, id", (note,))]

    def reopening_told(self, task_id: int) -> None:
        self.db.execute("UPDATE tasks SET reopen_told_at=? WHERE id=?", (_now(), task_id))
        self.db.commit()

    def _closes_as_facts(self) -> None:
        """Once, with the column that keeps them: every person's close kept before as a sentence (a task's close_note,
        a closed alert's reply) kept as what happened too. Words that are no person's close stay as they are."""
        from .message_format import close_fact_of
        for tid, note in self.db.execute("SELECT id, close_note FROM tasks WHERE close_note IS NOT NULL").fetchall():
            if fact := close_fact_of(note):
                self.db.execute("UPDATE tasks SET close_fact=? WHERE id=?", (json.dumps(fact), tid))
        for iid, reply, payload in self.db.execute(
                "SELECT id, reply, payload FROM incidents WHERE state=? AND reply IS NOT NULL", (Incident.DONE,)).fetchall():
            try:
                p = json.loads(payload or "{}")
            except ValueError:
                continue                                  # notes that cannot be read are left as they are
            if isinstance(p, dict) and Notes.CLOSED_BY not in p and (fact := close_fact_of(reply)):
                self.db.execute("UPDATE incidents SET payload=? WHERE id=?", (json.dumps({**p, Notes.CLOSED_BY: fact}), iid))

    def tasks(self, status: str | None = "open") -> list[dict]:
        q, args = "SELECT * FROM tasks", []
        if status:
            q += " WHERE status=?"; args.append(status)
        return [dict(r) for r in self.db.execute(q + " ORDER BY created_at", args)]

    def close_task(self, task_id: int, status: str = "done", note: str | None = None, who: str | None = None,
                   at: str | None = None, fact: dict | None = None):
        """Closed as `status` at `at` (now when not said: a person's close the Kiosk recorded earlier says its own);
        `fact`: a person's close as what happened (message_format.close_fact), none for any other close."""
        at = at or _now()
        self.db.execute("UPDATE tasks SET status=?, done_at=?, last_closed_at=?, close_note=?, closed_who=?, close_fact=? "
                        "WHERE id=?", (status, at, at, note or None, who or None,
                                       json.dumps(fact) if fact else None, task_id))
        self.db.commit()

    # proposals -------------------------------------------------------------
    def add_proposal(self, kind: str, title: str, detail: str, benefit: str) -> int:
        """A proposal, once by its title, whatever its answer: one the owner ignored is never made again (owner,
        2026-10-13, /proposal) — "later" keeps it open, so it is shown again, with its detail as it stands now."""
        r = self.db.execute("SELECT id, status, detail FROM proposals WHERE title=? ORDER BY id DESC", (title,)).fetchone()
        if r:
            if r["status"] == "open" and r["detail"] != detail:
                self.db.execute("UPDATE proposals SET detail=? WHERE id=?", (detail, r["id"]))
                self.db.commit()
            return r["id"]
        c = self.db.execute("INSERT INTO proposals (kind, title, detail, benefit, created_at) VALUES (?,?,?,?,?)",
                            (kind, title, detail, benefit, _now()))
        self.db.commit()
        return c.lastrowid

    def retitle_proposal(self, old: str, new: str) -> None:
        """A proposal made under `old` is the one `new` names (its words changed): renamed, its answer kept — unless one
        is already made under `new`."""
        if old != new and not self.db.execute("SELECT 1 FROM proposals WHERE title=?", (new,)).fetchone():
            self.db.execute("UPDATE proposals SET title=? WHERE title=?", (new, old))
            self.db.commit()

    def proposals(self, status: str | None = "open") -> list[dict]:
        q, args = "SELECT * FROM proposals", []
        if status:
            q += " WHERE status=?"; args.append(status)
        return [dict(r) for r in self.db.execute(q + " ORDER BY created_at", args)]

    def decide_proposal(self, pid: int, status: str):
        self.db.execute("UPDATE proposals SET status=?, decided_at=? WHERE id=?", (status, _now(), pid))
        self.db.commit()

    # ⚠️ KEPT FOR A SKILL EDITED BEFORE 0.12.132 (architecture review 19): Mute is gone, but a villa's own copy of a starter
    # skill is kept by updates and may still call these — an alert is never silenced now, and nothing fails at night.
    def is_muted(self, rule_id: str, entity_id: str, now_iso: str | None = None) -> bool:
        return False

    def mutes(self) -> list[dict]:
        return []

    def mute(self, *args, **kwargs) -> None:
        return None

    # cache -----------------------------------------------------------------
    def cache_get(self, key: str) -> Any | None:
        r = self.db.execute("SELECT value FROM cache WHERE key=?", (key,)).fetchone()
        return json.loads(r["value"]) if r else None

    def cache_put(self, key: str, value: Any):
        """`value` kept under `key`; the same value again writes nothing to disk."""
        text = json.dumps(value)
        r = self.db.execute("SELECT value FROM cache WHERE key=?", (key,)).fetchone()
        if r and r["value"] == text:
            return
        self.db.execute("INSERT OR REPLACE INTO cache VALUES (?,?,?)", (key, _now(), text))
        self.db.commit()
        SAVED[key] = SAVED.get(key, 0) + len(text)

    # pack diff -------------------------------------------------------------
    def pack_seen_empty(self) -> bool:
        """No device seen yet: the first night (every device is "new", none is announced)."""
        return self.db.execute("SELECT COUNT(*) FROM pack_seen").fetchone()[0] == 0

    def pack_diff(self, entities: list[dict]) -> tuple[list[dict], list[dict]]:
        """Returns (new, gone) versus the previous pack: `gone`, the rows a pack no longer has for the first time (their
        gone_at set now, cleared when one comes back). Each row keeps its `seen_name` (else `name`) and `device`: what
        names it once the villa's system no longer does."""
        seen = {r["entity_id"]: dict(r) for r in self.db.execute("SELECT * FROM pack_seen")}
        now = _now()
        new, current = [], set()
        for e in entities:
            current.add(e["entity_id"])
            name, device = e.get("seen_name") or e.get("name"), e.get("device")
            if e["entity_id"] not in seen:
                new.append(e)
                self.db.execute("INSERT INTO pack_seen (entity_id, first_seen, family, area, last_seen, name, device) "
                                "VALUES (?,?,?,?,?,?,?)", (e["entity_id"], now, e.get("family"), e.get("area"), now,
                                                            name, device))
            else:
                self.db.execute("UPDATE pack_seen SET last_seen=?, family=?, area=?, name=?, device=?, gone_at=NULL "
                                "WHERE entity_id=?", (now, e.get("family"), e.get("area"), name, device, e["entity_id"]))
        gone = [seen[e] for e in seen if e not in current and not seen[e].get("gone_at")]
        for g in gone:
            self.db.execute("UPDATE pack_seen SET gone_at=? WHERE entity_id=?", (now, g["entity_id"]))
        self.db.commit()
        return new, gone

    def pack_seen_rows(self) -> dict[str, dict]:
        """Every device a pack had, by entity id: {entity_id, first_seen, family, area, last_seen, name, device,
        gone_at} — the baseline of what may go missing (PM-MISSING)."""
        return {r["entity_id"]: dict(r) for r in self.db.execute("SELECT * FROM pack_seen")}

    def forget_seen(self, entity_ids) -> None:
        """Forget these devices: a person said they were removed on purpose (PM-MISSING's Done). One that comes back
        is a new device to the next pack."""
        self.db.executemany("DELETE FROM pack_seen WHERE entity_id=?", [(e,) for e in entity_ids])
        self.db.commit()

    def first_seen(self, entity_id: str) -> str | None:
        r = self.db.execute("SELECT first_seen FROM pack_seen WHERE entity_id=?", (entity_id,)).fetchone()
        return r["first_seen"] if r else None

    # heartbeat / audit ---------------------------------------------------------
    def beat(self, name: str, at: str | None = None):
        self.db.execute("INSERT OR REPLACE INTO heartbeat VALUES (?,?)", (name, at or _now()))
        self.db.commit()

    def last_beat(self, name: str) -> str | None:
        r = self.db.execute("SELECT at FROM heartbeat WHERE name=?", (name,)).fetchone()
        return r["at"] if r else None

    def audit(self, who: str, action: str, detail: dict):
        self.db.execute("INSERT INTO audit (at, who, action, detail) VALUES (?,?,?,?)", (_now(), who, action, json.dumps(detail)))
        self.db.commit()


# A closed alert's watch lives in vesta_shared.alert_watch (its one owner, 2026-10-26). The name stays here for a
# starter skill a villa edited (kept by updates) that still imports it.
from .alert_watch import until as watch_until  # noqa: E402,F401
