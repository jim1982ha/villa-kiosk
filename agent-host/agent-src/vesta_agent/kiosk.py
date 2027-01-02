"""The VESTA Kiosk agent interface v1: the heartbeat and the Facility tickets.

Only two jobs, one mechanism each:
  presence   POST /agent/v1/heartbeat: the Kiosk shows the agent online / offline, by a window
             it hands out in its answer (offline_after_minutes); the agent beats three
             times within it (beat_every)
  FM tasks   a ticket in the Facility records (GET, then PUT /agent/v1/fm-data with
             the revision read): the facility manager's work lives in one place,
             and the Kiosk stamps every record the agent writes "By VESTA Agent"

The Kiosk's messages and choices (/agent/v1/messages, /choices) were never used —
people talk to the agent on Telegram (decision D4, 2026-09-30) — and the Kiosk
removed them in 2.496.445.

⚠️ THE AGENT NEVER REMOVES A RECORD. The Kiosk refuses it anyway (403); every
write here starts from the document just read and only adds or updates.
"""

from __future__ import annotations

import asyncio
import contextvars
import hashlib
import json
import logging
import secrets
import time
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone

import aiohttp

from vesta_shared import agreement, close_kind, profiles
from vesta_shared.ha_client import error_short_chars
from vesta_shared.messaging import problem_title_chars
from vesta_shared.limits import limit
from vesta_shared.timeutil import NEVER, moment

from . import fault_card, timings
from .fault_card import Amend, fault_note_chars  # noqa: F401 — fault_note_chars: tools, fault_offers read it here
from .kiosk_saves import SaveRun
from vesta_shared import timeutil

log = logging.getLogger("vesta.kiosk")

CONTRACT = 1

#: The heartbeat's interval before the Kiosk has answered one (seconds); then a third of the window it hands out
#: (`offline_after_minutes`), never under BEAT_FLOOR_S. ⚠️ THE KIOSK'S WINDOW, READ (architecture review, 2026-10-19):
#: 120 s was typed here and the answer thrown away — a Kiosk set to "offline after 1 minute" showed the agent offline
#: and online by turns, every cycle.
BEAT_BEFORE_ANSWER_S = 120
BEAT_FLOOR_S = 30
BEATS_PER_WINDOW = 3


def beat_every(answer: dict, current: float) -> float:
    """The heartbeat's interval after the Kiosk's `answer`: a third of its `offline_after_minutes`, never under
    BEAT_FLOOR_S; `current` when the answer names no window."""
    minutes = (answer or {}).get("offline_after_minutes")
    if isinstance(minutes, bool) or not isinstance(minutes, (int, float)) or minutes <= 0:
        return current
    return max(float(BEAT_FLOOR_S), minutes * 60 / BEATS_PER_WINDOW)



#: The start of every fault id the agent writes ("va-…"): a fault the agent made, whoever holds it now.
MINE = "va-"


def fault_title_chars() -> int:
    """The longest title of a fault sent to the VESTA Kiosk: a problem's name, as long as every page's
    (vesta_shared.messaging.problem_title_chars — architecture review P: it was its own setting)."""
    return problem_title_chars()


def update_note_chars() -> int:
    return limit("kiosk.update_note_chars", 500, unit="characters", group="text", lo=100, hi=5000,
                 says="Maximum length of a note in a fault update.",
                 reached="Excess text is removed.", told="")


def who_chars() -> int:
    return limit("kiosk.who_chars", 80, unit="characters", group="text", lo=20, hi=500,
                 says="Maximum length of a user name in a fault update.",
                 reached="Excess text is removed.", told="")


def kiosk_timeout_s() -> float:
    return limit("kiosk.timeout_s", 30, unit="seconds", group="run", lo=5, hi=600,
                 says="Maximum waiting time for a response from VESTA.",
                 reached="The transfer fails and is repeated later; unrecorded faults are reported.",
                 told="person")

def inbox_timeout_s() -> float:
    """How long the agent waits for the Kiosk's answer to its long read of the tablets' questions (tablet.py): the
    Kiosk's own hold (the agreement's conversation.waitSeconds), and a margin."""
    return float(agreement.section("conversation").get("waitSeconds") or 0) + limit(
        "kiosk.inbox_margin_s", 15, unit="seconds", group="run", lo=5, hi=120,
        says="Additional waiting time for retrieval of requests from VESTA.",
        reached="Retrieval is repeated; requests are retained in VESTA.", told="")


def origin_every_s() -> float:
    return limit("kiosk.origin_every_s", 300, unit="seconds", group="run", lo=30, hi=86400,
                 says="Interval for retrieval of the public VESTA address used in alert links.",
                 reached="The last known address remains in use until the next retrieval.",
                 told="")


#: Where the Kiosk says its public address, as people reach the VESTA UI ({"origin": "https://…"} or null).
ORIGIN_PATH = "/agent/public-origin"


def message_timeout_s() -> float:
    return limit("kiosk.message_timeout_s", 10, unit="seconds", group="run", lo=2, hi=120,
                 says="Maximum waiting time for storage of a message in VESTA.",
                 reached="The transfer is repeated (kiosk.message_retry_s); Telegram is not affected.", told="")


def message_retry_s() -> float:
    return limit("kiosk.message_retry_s", 300, unit="seconds", group="run", lo=30, hi=3600,
                 says="Interval for repeated transfer of messages not stored in VESTA.",
                 reached="The latest version of the message is transferred again.", told="")


class KioskError(RuntimeError):
    """What the Kiosk answered, or that it could not be reached. `status`: the answer of a refusal (403: a write its
    proxy forbids, 409: a record that kept changing, 5xx…) — None when the Kiosk could not be reached at all (connection
    refused, a timeout: every fault after it would fail the same way); `said`: the proxy's own sentence, kept whole.
    ⚠️ THE SENTENCE TRAVELS (architecture review round 2, 2026-10-19): only "KioskError" reached the log and the chat
    ("The Kiosk did not record the ticket (KioskError).") while the proxy had said why."""

    def __init__(self, message: str, status: int | None = None, said: str = ""):
        super().__init__(message)
        self.status, self.said = status, said

    @property
    def refused(self) -> bool:
        """The Kiosk answered and said no — the next fault may still go through; unreached (None), it will not."""
        return self.status is not None


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


# What a step in a fault's history is — the agreement's `ticketUpdate.kinds` (agent-contract.json), READ FROM THE FILE
# (architecture review round 3, 2026-10-19: they were typed here and pinned to the file after the fact), never a note's
# first words (architecture review 26: the Kiosk took "Now: …" for a status step and showed it under the title it
# repeated). A step without a kind changes the status.
KINDS: tuple[str, ...] = tuple(str(k) for k in agreement.section("ticketUpdate").get("kinds") or ())


def _kind(name: str) -> str:
    """The agreement's step kind this engine writes under `name`; one the agreement does not declare is said once in
    the log (the Kiosk's proxy refuses a step of a kind it does not know — a copy of the file too old for this engine)."""
    if name not in KINDS:
        log.warning("The agreement with the Kiosk declares no step kind %r (ticketUpdate.kinds: %s)", name, list(KINDS))
    return name


REOPENED, RETITLED, READING, NOTED, CLEARED = (_kind(k) for k in ("reopened", "retitled", "reading", "noted", "cleared"))
#: A person's Need help on the fault's card (owner, 2026-10-30): read, never written by this engine.
HELP = _kind("help")
#: The kinds only a person writes (the Kiosk's cards): this engine reads them and writes none.
PERSON_KINDS: tuple[str, ...] = (HELP,)
#: This agent's title step before the kinds (0.12.150 and earlier), still read. ⚠️ NOT IN THE AGREEMENT: the Kiosk reads
#: the same words in its src/fm/faultNotes.ts (its twin of this line); the agreement names no key for it, and that file
#: is the Kiosk's to change (a Kiosk release) — so this literal stays, beside its twin's name.
OLD_TITLE_NOTE = "Now: "


#: Who the Kiosk names on a step the agent wrote (its proxy stamps it): the agreement's `ticket.agentStamp`, read from
#: the file. A step written here, not yet through the proxy, has none.
AGENT_BY: str = str(agreement.section("ticket").get("agentStamp") or "")
if not AGENT_BY:
    log.warning("The agreement with the Kiosk names no ticket.agentStamp: every stamped step reads as a person's")


def _mine(u: dict) -> bool:
    return (u.get("by") or AGENT_BY) == AGENT_BY


def taken_step(u: dict) -> bool:
    """The step a PERSON took the fault on with ("Open Ticket": in progress) — the agreement's `ticket.takenStep`, read
    from the file: its `status`, its `kind` (none), and `by` not the stamp `byNot` names (the agent's own steps,
    stamped by the proxy or not yet, are never a take-on)."""
    rule = agreement.section("ticket").get("takenStep") or {}
    if not rule:
        return False
    not_by = agreement.section("ticket").get(str(rule.get("byNot") or "")) or AGENT_BY
    return (u.get("status") == rule.get("status") and (u.get("kind") or None) == rule.get("kind")
            and (u.get("by") or AGENT_BY) != not_by)


def agent_title(t: dict) -> str | None:
    """The title the agent last gave ticket `t` — from its own steps (each says the title it gave), or an old "Now: …"
    note; None when its steps never said (a ticket written before 0.12.151)."""
    for u in reversed([u for u in t.get("updates") or [] if isinstance(u, dict)]):
        if isinstance(u.get("title"), str) and u["title"] and _mine(u):
            return u["title"]
        if not u.get("kind") and str(u.get("note") or "").startswith(OLD_TITLE_NOTE):
            return str(u["note"])[len(OLD_TITLE_NOTE):][:fault_title_chars()]
    return None


def person_titled(t: dict) -> bool:
    """A person gave the ticket its title: the Kiosk's rename step says so (2.496.324), else it is no longer the one the
    agent last gave it; a ticket on which the agent never said its title is presumed the person's.
    ⚠️ THEIRS STAYS (architecture review 26): every night the agent wrote its own back over "Front door — part ordered".
    ⚠️ READ, NOT GUESSED (review 29): a person's rename left no step — an old ticket's title was overwritten once."""
    for u in reversed([u for u in t.get("updates") or [] if isinstance(u, dict)]):
        if u.get("kind") == RETITLED and not _mine(u):
            return True                                            # the last rename was a person's
        if isinstance(u.get("title"), str) and u["title"] and _mine(u):
            break                                                  # the agent titled it after any person did
    mine = agent_title(t)
    return mine is None or str(t.get("title") or "") != mine


def status_changes(ups: list[dict]) -> list[dict]:
    """The steps that CHANGED the fault's status, in time order — the agreement's `ticketUpdate.histories` rule, as the
    Kiosk's own two readers follow it (fmEngine.statusChanges, the proxy's _fm_last_resolution): a step without a kind
    changes the status, so do reopened and cleared; a kind in the agreement's `notStatusChanges` (a title step, a line
    from Telegram) carries the status the fault had and changes nothing. Stable: steps at one moment keep their order;
    a step whose time cannot be read sorts FIRST (it never outranks a dated close)."""
    skip = set(agreement.section("ticketUpdate").get("notStatusChanges") or ())
    steps = [(i, u) for i, u in enumerate(ups) if u.get("status") and u.get("kind") not in skip]
    steps.sort(key=lambda p: (moment(p[1].get("at")) or NEVER, p[0]))
    return [u for _, u in steps]


def last_close(ups: list[dict]) -> dict | None:
    """The step that last resolved the fault — of its status changes, never a title or a Telegram line written after
    it (those carry "resolved" too). None when no step closed it (how it was closed cannot be told)."""
    done = [u for u in status_changes(ups) if u.get("status") == "resolved"]
    return done[-1] if done else None


def cleared_step(step: dict) -> bool:
    """A close with no work done: kind "cleared", or — written before steps carried a kind — a note the agreement names
    (`clearedNotes`, `clearedNotePrefixes`). Only a close is read by its note (the agreement's histories)."""
    if step.get("kind"):
        return step.get("kind") == CLEARED
    table = agreement.section("ticketUpdate")
    note = str(step.get("note") or "")
    return note in (table.get("clearedNotes") or ()) or note.startswith(tuple(table.get("clearedNotePrefixes") or ()))


#: What a person did on a fault's card (gestures): closed it (Done, Close, "No action needed"), reopened it, took it on
#: ("Open Ticket"), asked for help.
CLOSE, REOPEN, TAKE, ASK_HELP = "close", "reopen", "take", "help"


def gestures(ups: list[dict]) -> list[dict]:
    """A person's presses on a fault's card, oldest first: {kind (CLOSE, REOPEN, TAKE, ASK_HELP), at, by, close (a
    close's kind, close_kind; None for any other press)} — a
    close is a person's step that RESOLVED it (the agreement's status changes: never a rename or a Telegram line written
    after), a reopening their "Reopen fault", a take-on the agreement's takenStep, a help their Need help. The agent's
    own steps are never a person's press. Pure.

    ⚠️ EACH PRESS, NOT THE LAST OF EACH KIND (architecture review round 14, card 3): the card was read as the latest
    close, take-on, reopening and help, and what was new was worked out by comparing their times with the task's — four
    fixes recorded where that guess went wrong (a flapping alert's own clearing read as a person's close, a person's
    Close read as the agent's clearing, a close before the problem came back, a reopening of an old fault). A close and
    a reopening between two reads were neither."""
    closes = {id(u) for u in status_changes(ups) if u.get("status") == "resolved" and not _mine(u)}
    out = []
    for i, u in enumerate(ups):
        if id(u) in closes:
            kind = CLOSE
        elif u.get("kind") == REOPENED and not _mine(u):
            kind = REOPEN
        elif taken_step(u):
            kind = TAKE
        elif u.get("kind") == HELP and not _mine(u):
            kind = ASK_HELP
        else:
            continue
        # who: the name typed on the step, else its profile in today's words (profiles.step_by); a help names the profile
        by = str((profiles.step_by(u) or u.get("who")) if kind == ASK_HELP else (u.get("who") or profiles.step_by(u)) or "")
        # a close's kind (close_kind): "Not a problem", "No action needed" (the agreement's cleared step) or a Done
        close = close_kind.of_step(bool(u.get("lasting")), cleared_step(u)) if kind == CLOSE else None
        out.append((moment(u.get("at")) or NEVER, i, {"kind": kind, "at": str(u.get("at") or ""), "by": by,
                                                    "close": close}))
    return [g for *_, g in sorted(out, key=lambda x: (x[0], x[1]))]


def fault_of(t: dict) -> dict:
    """One Facility fault as the agent reads it: {status, title, agent_title, resolved_at, by, cleared, gestures, noted,
    the card's fields (fault_card.held: number, closes_at, todo …), …} — `by` who closed it, on a closed fault ("Facility manager"; its last
    close's step), on an open one who last moved it (its last step), `agent_title` the title the agent last gave it (None: never said),
    `cleared` whether its last close was one with no work done — the agent's own clearing — (None: no step closed it),
    `gestures` every press of a PERSON on it, oldest first (gestures). Pure: what a person did is
    read from the Kiosk's steps here and nowhere else (architecture review scan 2, 2026-10-19: the reading sat in
    closures inside the network call — testable only through a fake Kiosk).

    ⚠️ HOW IT WAS CLOSED IS THE AGREEMENT'S RULE (architecture review round 2, 2026-10-19): this took the last step in
    LIST order saying "resolved" — a rename or a Telegram line noted after the agent's own clearing carries "resolved"
    too — and knew only the kind, so a blip the agent cleared and a person renamed was written into its alert's
    history as "Closed in the Cockpit on … (Facility manager)". Now `last_close` / `cleared_step` read the agreement's
    `ticketUpdate` (notStatusChanges, clearedNotes, clearedNotePrefixes) exactly as the Kiosk's own readers do;
    tests/test_contract_ticket.py replays every history the agreement lists."""
    ups = [u for u in t.get("updates") or [] if isinstance(u, dict)]
    # ⚠️ WHO, IN THE PROFILES' WORDS NOW (architecture review round 8): a step carries its profile's id (`role`, the Kiosk
    # since 2.496.623) beside the words it was shown in; an older one its words alone, maybe a name since changed
    # ("Facility manager"). profiles.step_by reads both, so a renamed role renames old steps too.

    def last(key: str) -> str:
        return str(ups[-1].get(key) or "") if ups else ""

    close = last_close(ups)
    return {"status": str(t.get("status") or ""), "title": str(t.get("title") or ""),
            "agent_title": agent_title(t), "resolved_at": str(t.get("resolvedAt") or ""),
            # who: on a closed fault, the person of its last close; on an open one, of its last step (taken on, moved)
            "by": (str(close.get("who") or profiles.step_by(close)) if close and t.get("status") == "resolved"
                   else last("who") or (profiles.step_by(ups[-1]) if ups else "")),
            # its card's fields, under Problems.card's names (fault_card.FIELDS: entity_id, number, priority, origin,
            # check, pattern, since, closes_at, monitored_until, expected, confirms_by, not_watched, todo — its note)
            **fault_card.held(t),
            "person_titled": person_titled(t), "cleared": cleared_step(close) if close else None,
            "noted": [(str(u.get("at") or ""), str(u.get("note") or "")) for u in ups if u.get("kind") == NOTED],
            # what a person did on it, each press (owner, 2026-10-30: Done · Need help · Open Ticket on every card)
            "gestures": gestures(ups)}


def retitled(title: str) -> Amend:
    """An open ticket says what is wrong NOW (owner, 2026-10-07: "battery at 5 %" stayed while it read 0 %): its title
    follows, its history keeping the one before (a "retitled" step); under a title a person wrote, the title stays
    theirs and the reading is a "reading" step. Nothing when it is closed or already says it.

    ⚠️ ONE STEP PER RUN OF TITLES (owner, 2026-12-16): "House & Pool Relay dropped and reconnected 123 times" held 373
    retitled steps, one per count, 143 KB of a Facility record that stopped saving at 1.05 MB. A title following this
    agent's own title step, with nothing between, takes that step's place: "was" stays the title before the run."""
    title = title[:fault_title_chars()]

    def amend(t: dict) -> dict | None:
        if t.get("status") == "resolved" or (agent_title(t) or t.get("title")) == title:
            return None
        step = {"at": _now(), "status": t.get("status") or "open", "photoIds": [], "title": title}
        ups = list(t.get("updates") or [])
        kind = READING if person_titled(t) else RETITLED
        last = ups[-1] if ups and isinstance(ups[-1], dict) else None
        run_on = _runs_on(last, kind, step["status"], title)
        if run_on:
            ups.pop()                                       # the run's step said anew: its "was" kept below
            if last.get("by"):
                step["by"] = last["by"]                     # the Kiosk stamps only a step past the ones it had
        if kind == READING:
            return dict(t, updates=ups + [{**step, "kind": READING}])
        was = last.get("was") if run_on else t.get("title")
        return dict(t, title=title, updates=ups + [{**step, "kind": RETITLED, "was": str(was or "")}])
    return amend


def _runs_on(last, kind: str, status: str | None, title: str | None) -> bool:
    """Does a title step of `kind` (status `status`, new title `title`) take the place of `last`, the step before it —
    the run of this agent's own title steps, nothing between (retitled; fold_title_runs)? A person's step (its `by`
    or `who`), a reading under a retitle, a reopening, a close or a noted line ends the run. A title back at the run's
    first ("7%" → "6%" → "7%") is a step of its own: never "Was: 7%" under "7%"."""
    return isinstance(last, dict) and last.get("kind") == kind and _mine(last) and not last.get("who") \
        and last.get("status") == status and not (kind == RETITLED and last.get("was") == title)


def _card_title_step(ups: list) -> int | None:
    """The step whose title change a fault's card shows (the Kiosk's faultNotes.faultHistory: of its title changes only
    the last in time order, a reopening that gives a new title among them), as an index of `ups`; None without one."""
    def titled(u) -> bool:
        if not isinstance(u, dict):
            return False
        kind = u.get("kind")
        return kind in (RETITLED, READING) or (not kind and str(u.get("note") or "").startswith(OLD_TITLE_NOTE)) \
            or (kind == REOPENED and bool(u.get("was")) and bool(u.get("title")))
    order = sorted(range(len(ups)), key=lambda i: ((moment(ups[i].get("at")) if isinstance(ups[i], dict) else None)
                                                   or NEVER, i))
    return next((i for i in reversed(order) if titled(ups[i])), None)


def fold_title_runs(t: dict) -> tuple[dict, int]:
    """Fault `t` with each run of this agent's consecutive title changes — retitled steps, or readings under a person's
    title — as the ONE step retitled writes now (its last step; a retitle's "was" the title before the run: _runs_on,
    the same rule), and how many steps went.

    ⚠️ THE OLD RUNS FOLDED (owner, 2026-12-18: "Fold the old title changes? I recommend it."): retitled folds a run
    since 0.12.577; the runs written before stayed — 0.27 MB of a 1.06 MB Facility record, 379 steps on one fault. The
    card reads the same: it shows only the last title change's "was" (faultNotes.faultHistory), so the run holding that
    step keeps that step as it is (its earlier steps go), and a run whose steps are not in time order is left whole. A
    person's rename, a reopening, a close and every noted line stay as they are and end a run, as does a change from
    retitled steps to readings."""
    ups = t.get("updates")
    if not isinstance(ups, list) or len(ups) < 2:
        return t, 0
    card = _card_title_step(ups)
    runs: list[list[int]] = []
    acc = None                                        # the run's step as retitled would hold it now
    for i, u in enumerate(ups):
        mine = isinstance(u, dict) and u.get("kind") in (RETITLED, READING) and _mine(u) and not u.get("who")
        if mine and runs and acc is not None and runs[-1][-1] == i - 1 \
                and _runs_on(acc, u.get("kind"), u.get("status"), u.get("title")):
            runs[-1].append(i)
            acc = {**u, "was": acc.get("was")} if u.get("kind") == RETITLED else u
        else:
            runs.append([i])
            acc = u if mine else None
    out, gone = [], 0
    for run in runs:
        steps = [ups[i] for i in run]
        if len(run) == 1 or (card in run and card != run[-1]) or \
                any((moment(a.get("at")) or NEVER) > (moment(b.get("at")) or NEVER) for a, b in zip(steps, steps[1:])):
            out += steps
            continue
        gone += len(run) - 1
        out.append(steps[-1] if card == run[-1] or steps[-1].get("kind") != RETITLED
                   else {**steps[-1], "was": steps[0].get("was")})
    return (dict(t, updates=out), gone) if gone else (t, 0)


def noted(lines: list[dict]) -> Amend:
    """Lines of what happened about an open fault on Telegram ([{id, at, note}], notice.Notices.story: the alert's
    Status lines), each a "noted" step at its own time, kept by the line's id (`line`): a line the fault has is said
    anew in place (its words, its latest moment), a new one is added; nothing when nothing changed.

    ⚠️ BY ITS ID, NEVER ITS MOMENT (architecture review of visits, 2026-11-07, card 2): the fault kept one line per
    moment, so "Alert sent" and a visit's first line at the same second needed a microsecond nudge, and a line said
    anew at a moment already written was never written again. ⚠️ A FAULT KEPT BY MOMENT (before 0.12.481) IS TAKEN
    OVER: its line at a line's moment, or one of the moments a repeat folded into it (`ats`), or a microsecond after
    one of them (the old nudge), becomes that line — the first in place (its writer kept), the others gone
    (rules/agent-code.md "Format changes need migrations"). Only this agent's own Telegram lines."""
    def amend(t: dict) -> dict | None:
        if t.get("status") == "resolved":
            return None
        ups = list(t.get("updates") or [])
        mine = [i for i, u in enumerate(ups) if isinstance(u, dict) and u.get("kind") == NOTED
                and u.get("line") != EARLIER_LINE]
        told = {str(x.get("id") or x["at"]) for x in lines}
        # lines the count step already counts ("… 3 earlier notices", _kept_lines) are never written again
        counted = next((moment(u.get("through")) for u in ups[_run_start(ups):] if isinstance(u, dict)
                        and u.get("kind") == NOTED and u.get("line") == EARLIER_LINE), None)
        changed = False
        for x in lines:
            lid = str(x.get("id") or x["at"])
            step = {"at": x["at"], "status": t.get("status") or "open", "photoIds": [], "kind": NOTED,
                    "note": str(x["note"])[:update_note_chars()], "line": lid, **_stamp()}
            moments = {moment(a) for a in [*(x.get("ats") or ()), x["at"]]} - {None}
            # a line of the fault no longer told (kept by moment before 0.12.481, or a repeat folded since) at one of
            # this line's moments is this line
            loose = [i for i in mine if ups[i] is not None and ups[i].get("line") not in told]
            have = [i for i in mine if ups[i] is not None and ups[i].get("line") == lid]
            have += [i for i in loose if i not in have and moment(ups[i].get("at")) in moments]
            if not have:
                # the old nudge's moment only when none is its own (two lines of one second)
                have = [i for i in loose if not ups[i].get("line")
                        and _near(moment(ups[i].get("at")), moments)][:1]
            if not have and counted is not None and (moment(x["at"]) or counted) <= counted:
                continue
            if not have:
                ups.append(step); mine.append(len(ups) - 1); changed = True
                continue
            first, rest = have[0], have[1:]
            was = ups[first]
            if any(was.get(k) != step[k] for k in ("at", "note", "line")) or rest:
                ups[first] = {**was, **step}
                for i in rest:
                    ups[i] = None
                changed = True
        ups, cut = _kept_lines([u for u in ups if u is not None])
        return dict(t, updates=ups) if changed or cut else None
    return amend


#: The `line` of the one step counting the fault's Telegram lines left out ("… 3 earlier notices": _kept_lines).
EARLIER_LINE = "earlier"


def _kept_lines(ups: list) -> tuple[list, bool]:
    """A fault's steps with its Telegram lines ("noted") kept as the alert's own story keeps them (notice._kept): the
    first, one step counting those left out, the latest — ONE setting for every copy (notice.history_kept). A step of a
    person's, a title or a close is never left out. True when any line was.

    ⚠️ ONE SETTING FOR EVERY COPY (architecture review 2026-12-17, item 5; owner: "centralise the configuration"):
    the alert's story kept 20 lines, the fault every line it was ever given, so one long alert grew the Facility
    record past what VESTA saves (16 December, "House & Pool Relay")."""
    from .notice import history_kept        # notice draws the story this fault is told (no import back)
    from vesta_shared import status_words
    # this run's lines only: a run before its last reopening is the fault as it was then, its first line its own
    lines = [i for i, u in enumerate(ups) if i >= _run_start(ups) and isinstance(u, dict) and u.get("kind") == NOTED]
    most = history_kept()
    if len(lines) <= most:
        return ups, False
    count = next((i for i in lines if ups[i].get("line") == EARLIER_LINE), None)
    told = [i for i in lines if i != count]
    first, rest = told[0], told[1:]
    gone = rest[:len(rest) - (most - 2)]
    if not gone:
        return ups, False
    was = ups[count] if count is not None else {}
    n = int(was.get("dropped") or 0) + len(gone)
    through = max((ups[i].get("at") for i in gone if moment(ups[i].get("at"))), key=moment, default=None)
    if was.get("through") and (through is None or moment(was["through"]) > moment(through)):
        through = was["through"]
    step = {"at": was.get("at") or ups[gone[0]].get("at"), "status": ups[first].get("status") or "open",
            "photoIds": [], "kind": NOTED, "line": EARLIER_LINE, "dropped": n, "through": through,
            "note": status_words.earlier(n), **_stamp()}
    drop = set(gone) | ({count} if count is not None else set())
    out = []
    for i, u in enumerate(ups):
        if i not in drop:
            out.append(u)
        if i == first:
            out.append({**was, **step})
    return out, True


def _run_start(ups: list) -> int:
    """Where a fault's current run begins: after its last reopening (0: it was never reopened)."""
    return next((i + 1 for i in range(len(ups) - 1, -1, -1)
                 if isinstance(ups[i], dict) and ups[i].get("kind") == REOPENED), 0)


def _stamp() -> dict:
    """This agent's `by` on a step it writes itself. ⚠️ The Kiosk stamps only a step past the ones it had: a fault at
    its line limit keeps its length (one line in, one counted), so its new lines were never stamped (review, 2026-12-17)."""
    return {"by": AGENT_BY} if AGENT_BY else {}


def _near(m: datetime | None, moments: set) -> bool:
    """Is `m` one of `moments`, or the old nudge after one (a few microseconds: kept before 0.12.481)?"""
    return m is not None and any(timedelta(0) <= m - x < timedelta(milliseconds=1) for x in moments)


def _resolved(data: dict, t: dict, *, note: str | None = None, who: str | None = None, confirms_by: str | None = None,
              lasting: bool = False, not_watched: bool = False) -> dict:
    """Ticket `t` resolved now, as Kiosk.resolve_ticket says it (a person's Done recorded in `data`'s completions)."""
    now = _now()
    upd = {"at": now, "status": "resolved", "photoIds": []}
    if note:
        upd["note"] = note[:update_note_chars()]
    if who and lasting:
        upd.update(who=who[:who_chars()], kind=CLEARED, lasting=True)
    elif who:
        upd["who"] = who[:who_chars()]       # the person, on the card (faultWhen: who, else by)
        # its `by` is the Kiosk's to stamp ("VESTA Agent"); the person is `who` (fmEngine.workedBy)
        data["completions"] = list(data.get("completions") or []) + [{
            "id": "va-cp-" + secrets.token_hex(6), "scheduleId": "", "ticketId": t["id"], "at": now,
            "by": "", "who": who[:who_chars()], "photoIds": [], **({"note": note[:update_note_chars()]} if note else {})}]
    else:
        upd["kind"] = CLEARED
    return dict(t, status="resolved", resolvedAt=now, **({"confirmsBy": confirms_by} if confirms_by else {}),
                **({"notWatched": True} if not_watched and not confirms_by else {}),
                updates=list(t.get("updates") or []) + [upd])


#: The Facility records read once for one result (Kiosk._fm_read): {_OPEN: still open, id(kiosk): its copy}
_one_read: contextvars.ContextVar[dict | None] = contextvars.ContextVar("vesta_kiosk_one_read", default=None)
_OPEN = "open"

#: The tag of the Facility record this agent holds, sent with each read of it (the Kiosk's _store_get_handler, as its
#: own pages send it): the Kiosk answers {"unchanged": true, "tag"} and no record while it would give the same one.
HELD_HEADER = "X-VK-Held"
FM_DATA = "/agent/v1/fm-data"


@contextmanager
def one_read():
    """Inside it, every read and save of the Facility records starts from ONE read (see Kiosk._fm_read), the background
    work it starts included while it is open; a one_read inside another is that one. Once it closes, every save reads
    first again (a push still running after it never works from a copy minutes old)."""
    if _one_read.get() is not None:
        yield
        return
    held: dict = {_OPEN: True}
    token = _one_read.set(held)
    try:
        yield
    finally:
        held.clear()
        _one_read.reset(token)


def _own(v):
    """A reader's own copy of `v` (the faults of a record held, Kiosk.held_tickets): every dict and list in it is new,
    so nothing a reader does to its copy reaches the record held or the next reader."""
    if isinstance(v, dict):
        return {k: _own(x) for k, x in v.items()}
    if isinstance(v, list):
        return [_own(x) for x in v]
    return v


def _as_stamped(was: dict, data: dict) -> dict:
    """`data` as written, read as the Kiosk keeps it: each step the write added to a fault, and each completion it
    changed, under the agent's stamp (the proxy stamps them: _fm_agent_merge) — so a fault read from this copy names
    who moved it as a read of the record would. Only ever read from: a save reads the record itself first."""
    if not AGENT_BY:
        return data
    olds = {t.get("id"): t for t in was.get("tickets") or () if isinstance(t, dict)}
    out = dict(data)
    tickets = []
    for t in data.get("tickets") or ():
        old = olds.get(t.get("id")) if isinstance(t, dict) else None
        if isinstance(t, dict) and old != t and isinstance(t.get("updates"), list):
            prior = len(old.get("updates") or []) if isinstance(old, dict) else 0
            t = dict(t, updates=[dict(u, by=u.get("by") or AGENT_BY) if i >= prior and isinstance(u, dict) else u
                                 for i, u in enumerate(t["updates"])])
        tickets.append(t)
    if "tickets" in data:
        out["tickets"] = tickets
    done = {c.get("id"): c for c in was.get("completions") or () if isinstance(c, dict)}
    if isinstance(data.get("completions"), list):
        out["completions"] = [dict(c, by=AGENT_BY) if isinstance(c, dict) and done.get(c.get("id")) != c else c
                              for c in data["completions"]]
    return out


class Kiosk:
    def __init__(self, url: str, token: str, headers: dict | None = None):
        self.url = url.rstrip("/")
        self.headers = {"Authorization": f"Bearer {token}", **(headers or {})}
        self.enabled = bool(url and token)
        self.info: dict | None = None
        self.every: float = BEAT_BEFORE_ANSWER_S        # the heartbeat's interval: beat_every, from the Kiosk's answer
        self._cadence_refused: str | None = None        # the Kiosk's last "refused: …" of our cadence, said once
        # the VESTA UI's public address, "https://…", as the Kiosk last said it (public_origin); None until known
        self.origin: str | None = None
        self._lock = asyncio.Lock()
        self._http: aiohttp.ClientSession | None = None     # the one connection pool (_session), of loop _http_loop
        self._http_loop = None
        self.saves = SaveRun()                         # the run of failed writes to the Facility record
        # the Facility record as last read whole, with the Kiosk's tag for it: {"tag", "data", "rev"} (_fm_read). In
        # memory only: the first read after a start is whole. None: none held, or a Kiosk that gives no tag
        self._last: dict | None = None
        self._faults: tuple[dict, dict] | None = None   # (a record read, its faults as fault_of reads them): held_tickets

    def _session(self) -> aiohttp.ClientSession:
        """The one connection pool to the Kiosk, kept for every request of this loop.

        ⚠️ ONE SESSION, NOT ONE PER REQUEST (owner, 2026-12-18: "Each save to VESTA is slow"): every request
        opened its own session, a new connection each time, a dozen for one alert step."""
        loop = asyncio.get_running_loop()
        if self._http is None or self._http.closed or self._http_loop is not loop:
            self._http, self._http_loop = aiohttp.ClientSession(headers=self.headers), loop
        return self._http

    async def close(self) -> None:
        """The connection pool closed (the Agent stopping)."""
        if self._http is not None and not self._http.closed and self._http_loop is asyncio.get_running_loop():
            await self._http.close()
        self._http = None

    async def _req(self, method: str, path: str, body: dict | None = None,
                   timeout_s: float | None = None, raw: bool = False,
                   content: tuple[bytes, str] | None = None) -> tuple[int, dict | bytes]:
        """(status, its JSON object); with `raw`, a 200's bytes as they came (a spoken question's WAV). `content`: a body
        of bytes and its type instead of JSON (an answer's sound)."""
        timeout = aiohttp.ClientTimeout(total=timeout_s or kiosk_timeout_s())
        sent = {"data": content[0], "headers": {"Content-Type": content[1]}} if content else {"json": body}
        if method == "GET" and path == FM_DATA:
            # the tag of the record held, empty when none: a Kiosk that knows it answers "unchanged" or gives a tag
            sent["headers"] = {HELD_HEADER: (getattr(self, "_last", None) or {}).get("tag") or ""}
        start = time.monotonic()
        try:
            async with self._session().request(method, f"{self.url}{path}", timeout=timeout, **sent) as r:
                if raw and r.status == 200:
                    return r.status, await r.read()
                try:
                    data = await r.json(content_type=None)
                except ValueError:
                    data = {}
                return r.status, data if isinstance(data, dict) else {}
        except (aiohttp.ClientError, asyncio.TimeoutError) as e:
            # never the token: only what kind of failure it was
            raise KioskError(f"{method} {path}: {type(e).__name__}") from None
        finally:
            # the tablets' long read waits on purpose: never said slow
            if not path.startswith("/agent/v1/inbox"):
                timings.slow("VESTA", f"{method} {path.split('?')[0]}", time.monotonic() - start, log)

    async def check(self) -> bool:
        """The agreement version. A Kiosk that speaks another one is not written to."""
        if not self.enabled:
            return False
        status, data = await self._req("GET", "/agent/v1/info")
        if status != 200:
            raise KioskError(f"/agent/v1/info answered {status}", status=status)
        if data.get("contract") != CONTRACT:
            raise KioskError(f"the Kiosk speaks agreement {data.get('contract')}, this agent {CONTRACT}")
        self.info = data
        return True

    async def public_origin(self) -> str | None:
        """VESTA's public address as the Kiosk learnt it ("https://vesta.example.com": an alert's "#288-P1" on
        Telegram links to its card there, telegram.issue_link), kept as `origin`. ⚠️ A FAILED READ KEEPS THE LAST ONE
        KNOWN (owner, 2026-12-07): the Kiosk away, its address has not changed; only its own answer "null" clears it."""
        if not self.enabled:
            return self.origin
        try:
            status, data = await self._req("GET", ORIGIN_PATH)
        except KioskError as e:
            log.debug("VESTA's public address could not be read: %s", e)
            return self.origin
        if status != 200 or "origin" not in data:
            return self.origin
        said = data.get("origin")
        self.origin = said.strip().rstrip("/") if isinstance(said, str) and said.strip().startswith(("https://", "http://")) \
            else None
        return self.origin

    async def origins(self, stop: asyncio.Event) -> None:
        """`public_origin`, read now and every origin_every_s until `stop`: a send reads `origin`, never waits on it."""
        while not stop.is_set():
            try:
                await self.public_origin()
            except Exception:  # noqa: BLE001 — the last address known stays; the next read comes all the same
                log.exception("VESTA's public address could not be read")
            try:
                await asyncio.wait_for(stop.wait(), timeout=timeutil.until_round(origin_every_s()))
            except asyncio.TimeoutError:
                pass

    async def villa_devices(self) -> dict | None:
        """Each device as the VESTA Kiosk models it, entity → {type, category} (GET /agent/v1/villa-model): what a
        profile may read is judged on them (profiles.Reads: the Kiosk's own answer, never re-derived). None when the
        Kiosk is off or does not answer."""
        if not self.enabled:
            return None
        try:
            status, data = await self._req("GET", "/agent/v1/villa-model")
        except KioskError as e:
            log.warning("The Kiosk's villa model could not be read: %s", e)
            return None
        if status != 200:
            log.warning("The Kiosk's villa model could not be read: it answered %s", status)
            return None
        return {str(d["entity_id"]): {"type": d.get("type"), "category": d.get("category")}
                for d in data.get("devices") or [] if isinstance(d, dict) and d.get("entity_id")}

    async def heartbeat(self, status: str | None = None, cadence: dict | None = None,
                        ask: list[str] | None = None) -> dict:
        """`cadence`: this agent's own timing (agent-contract.json `heartbeat`: checkMinutes, nightlyAt) — the Kiosk's
        Overview (i) says it instead of a copy of the defaults (architecture review, 2026-10-15). Returns the Kiosk's
        answer; its window (`offline_after_minutes`) sets the next interval (`every`, beat_every). A cadence the Kiosk
        did not take ("cadence": "refused: …", with a 200) is said once in the log — the beat itself counted."""
        body = {k: v for k, v in (("status", status), ("cadence", cadence)) if v}
        # `ask`: what stops a question asked in the VESTA UI (ask_health.py), [] when nothing does: sent whenever it is
        # known, so the Kiosk's "Ask VESTA" button clears as it marks. None: not looked at yet, nothing said.
        if ask is not None:
            body["ask"] = ask
        code, answer = await self._req("POST", "/agent/v1/heartbeat", body or None)
        if code != 200:
            raise KioskError(f"heartbeat answered {code}", status=code)
        self.every = beat_every(answer, self.every)
        said = answer.get("cadence")
        if isinstance(said, str) and said.startswith("refused"):
            if said != self._cadence_refused:
                log.warning("The Kiosk did not take this agent's timing: %s", said[:error_short_chars()])
            self._cadence_refused = said
        else:
            self._cadence_refused = None
        return answer

    async def heartbeats(self, stop: asyncio.Event, status=lambda: None, cadence=lambda: None,
                         answered=lambda answer: None, ask=lambda: None) -> None:
        """`answered(answer)`: what the Kiosk said back to each beat (its list of devices unavailable by design)."""
        reported = None
        while not stop.is_set():
            try:
                answered(await self.heartbeat(status(), cadence(), ask()))
                if reported:
                    log.info("Kiosk heartbeat: back")
                reported = None
            except KioskError as e:
                if str(e) != reported:
                    log.warning("Kiosk heartbeat failed: %s", e)
                reported = str(e)
            try:
                await asyncio.wait_for(stop.wait(), timeout=self.every)
            except asyncio.TimeoutError:
                pass

    # ------------------------------------------------------------------ Facility tickets
    async def _edit(self, change) -> object:
        """Read the Facility records, apply `change(data)`, write them back with the revision read.

        A 409 means a person saved in between: read again and apply the same change
        once more — their edit stays, ours lands on top of it. Each failure, and each write that lands, is kept in
        `saves` (kiosk_saves.SaveRun): the owner is told when the saves keep failing."""
        try:
            return await self._edit_now(change)
        except KioskError as e:
            self.saves.failed(e.status, write=getattr(e, "on_write", False))
            raise

    # ⚠️ ONE READ PER RESULT (owner, 2026-12-18: "Every time it saves, the Agent reads the whole Facility record and writes
    # it back ... one alert step does several reads"): each amend, each repair and each fault read GOT the 1 MB record
    # again, a dozen times for one alert step, even to find nothing to change. Inside `one_read` (a result carried out,
    # outcome.Outcome.carry_out; a skill's run, app.Vesta.run_code_job) the record read once is the copy every later
    # read and every save starts from:
    #   a save that changes nothing    nothing read, nothing written
    #   a save that changes something  written with that copy's revision; the copy is then what was written, and the
    #                                  save after it reads the record again first (the Kiosk stamps what the agent
    #                                  writes, so a copy of our own write is never written back over its stamps)
    #   a person saved in between      409: read again (or the Kiosk's own fresher copy in its refusal) and applied
    #                                  once more, as before: their edit stays, ours lands on top of it
    # Outside one_read every save reads first, as it always did. Never a removal: every write still starts from a
    # document read and only adds or updates.
    def _held(self) -> dict | None:
        held = _one_read.get()
        return held if held is not None and held.get(_OPEN) else None

    async def _fm_read(self, fresh: bool = False) -> tuple[dict, object, bool]:
        """The Facility records: (data, its revision, whether it is our own last write rather than a read). The open
        one_read's copy unless `fresh`; a read refused raises KioskError."""
        held = self._held()
        mine = held.get(id(self)) if held is not None else None
        if mine is not None and not fresh:
            return mine["data"], mine["rev"], mine["sent"]
        # ⚠️ THE WHOLE RECORD CAME AGAIN AT EVERY READ (audit, 2026-12-23: 857,604 bytes, 95,935 packed, every 5 minutes
        # day and night, parsed and every fault read again with nothing new in it). The tag of the record held goes
        # with the read (_req); a Kiosk that would give the same record says "unchanged" and the one held is it. Any
        # other answer is the record now and takes its place; a Kiosk that knows no tag gives the record, as ever.
        last = self._last
        status, got = await self._req("GET", FM_DATA)
        if status == 200 and got.get("unchanged") is True:
            if last is not None and last is self._last and got.get("tag") == last["tag"]:
                self.saves.read_ok()
                self._keep_copy(last["data"], last["rev"])
                return last["data"], last["rev"], False
            self._last = None                        # "unchanged" of a record no longer held: read whole, with no tag
            status, got = await self._req("GET", FM_DATA)
            if status == 200 and got.get("unchanged") is True:
                raise KioskError("reading the Facility records answered \"unchanged\" to a reader that holds none")
        if status != 200:
            raise KioskError(f"reading the Facility records answered {status}", status=status)
        self.saves.read_ok()
        data = got.get("data") if isinstance(got.get("data"), dict) else {}
        tag = got.get("tag")
        self._last = {"tag": tag, "data": data, "rev": got.get("rev")} if isinstance(tag, str) and tag else None
        self._keep_copy(data, got.get("rev"))
        return data, got.get("rev"), False

    def _keep_copy(self, data: dict, rev, sent: bool = False) -> None:
        held = self._held()
        if held is not None:
            held[id(self)] = {"data": data, "rev": rev, "sent": sent}

    def _forget_copy(self) -> None:
        held = self._held()
        if held is not None:
            held.pop(id(self), None)

    async def _edit_now(self, change) -> object:
        async with self._lock:
            fresh, given = False, None
            for attempt in (1, 2):
                while True:
                    got, rev, sent = given or await self._fm_read(fresh)
                    given = None
                    data = dict(got)
                    before = json.dumps(data, sort_keys=True, default=str)
                    result = change(data)
                    if json.dumps(data, sort_keys=True, default=str) == before:
                        return result                # nothing changed: no write (a write bumps the revision and
                                                     # can turn a person's save into "changed since you opened it")
                    if not sent:
                        break
                    fresh = True                     # our own last write, without the Kiosk's stamps: read it first
                self._last = None                    # a write: the record held is no longer the Kiosk's
                try:
                    status, res = await self._req("PUT", FM_DATA, {"data": data, "rev": rev})
                except KioskError as e:
                    self._forget_copy()
                    e.on_write = True                # the write itself: a read that works does not end it (kiosk_saves)
                    raise
                if status == 200:
                    self.saves.saved()
                    self._keep_copy(_as_stamped(got, data), res.get("rev"), sent=True)
                    return result
                self._forget_copy()
                if status == 409 and attempt == 1:
                    fresh = True
                    if isinstance(res.get("data"), dict) and res.get("rev") is not None:
                        # the Kiosk's refusal carries the record as it is now: applied on it, no second read
                        given = (res["data"], res["rev"], False)
                        self._keep_copy(res["data"], res["rev"])
                    continue
                if status == 413:
                    self._say_full(data)
                said = str(res.get("error", ""))[:error_short_chars()]
                e = KioskError(f"writing the Facility records answered {status}: {said}", status=status, said=said)
                e.on_write = True
                raise e
        e = KioskError("the Facility records kept changing", status=409)
        e.on_write = True
        raise e

    def _say_full(self, data: dict) -> None:
        """What fills the Facility records the Kiosk refused as too large (413), in the log at most once an hour: each
        collection's size and the largest records, with how many history steps each holds.

        ⚠️ FULL, AND NOBODY COULD SEE WHY (owner, 2026-12-16: "There was only 1 picture"): every write refused for an
        hour, alerts stuck "(new)", and the record itself is readable only through this interface."""
        now = datetime.now(timezone.utc)
        if getattr(self, "_full_said", None) and now - self._full_said < timedelta(hours=1):
            return
        self._full_said = now

        def size(x) -> int:
            return len(json.dumps(x, default=str).encode("utf-8"))
        parts = sorted(((k, size(v), len(v) if isinstance(v, (list, dict)) else 1) for k, v in data.items()),
                       key=lambda p: -p[1])
        log.warning("The Facility records are full (%d bytes): %s", size(data),
                    ", ".join(f"{k} {b} bytes in {n}" for k, b, n in parts))
        rows = [(k, r) for k, v in data.items() if isinstance(v, list) for r in v if isinstance(r, dict)]
        for k, r in sorted(rows, key=lambda kr: -size(kr[1]))[:8]:
            ups = r.get("updates") if isinstance(r.get("updates"), list) else []
            kinds: dict[str, int] = {}
            for u in ups:
                kind = str((u.get("kind") if isinstance(u, dict) else None) or "?")
                kinds[kind] = kinds.get(kind, 0) + 1
            biggest = max((u for u in r.values() if isinstance(u, (str, list, dict))), key=size, default=None)
            field = next((f for f, u in r.items() if u is biggest), "?")
            log.warning("  %s %s %r (%s): %d bytes, its largest field %s; %d history steps %s", k, r.get("id"),
                        str(r.get("title") or "")[:60], r.get("status") or "?", size(r), field, len(ups),
                        ", ".join(f"{c} {n}" for n, c in sorted(kinds.items(), key=lambda p: -p[1])))

    async def add_document(self, html: bytes, did: str | None = None) -> str | None:
        """Store one HTML page (the VESTA Kiosk 2.496.326 and later: /agent/v1/fm-document) — its id, or None when this
        Kiosk cannot hold documents (an older one answers 404) or refused it. A fault's (tickets.py) is kept with the
        fault, deleted with it; a report's (kiosk_messages, ticket 20 of "One inbox") while a kept message names it.
        `did`: its id (a report's is its content's: kiosk_messages.page_id); a fault's is new."""
        did = did or secrets.token_hex(16)
        start = time.monotonic()
        try:
            async with self._session().post(f"{self.url}/agent/v1/fm-document?id={did}", data=html,
                                            headers={"Content-Type": "text/html; charset=utf-8"},
                                            timeout=aiohttp.ClientTimeout(total=limit(
                    "kiosk.document_timeout_s", 60, unit="seconds", group="run", lo=10, hi=600,
                    says="Maximum waiting time for storage of a fault page in VESTA.",
                    reached="The page is not stored; the fault is not affected.", told=""))) as r:
                if r.status == 200:
                    return did
                log.warning("The Kiosk did not keep the document: it answered %s%s", r.status,
                            " (a Kiosk older than 2.496.326 holds no documents)" if r.status == 404 else "")
                return None
        except (aiohttp.ClientError, asyncio.TimeoutError) as e:
            raise KioskError(f"POST /agent/v1/fm-document: {type(e).__name__}") from None
        finally:
            timings.slow("VESTA", "POST /agent/v1/fm-document", time.monotonic() - start, log)

    async def keep_message(self, record: dict) -> bool:
        """One message as it stands now, kept for the tablet (/agent/v1/vesta-message: added, or replacing the record of
        its key; the Kiosk since 2.496.568). True when kept; False when this Kiosk holds none (an older one answers 404) or
        refused it. KioskError when it could not be reached. ⚠️ NEVER A REMOVAL: the door only adds or replaces."""
        with timings.part(timings.CARD):
            status, _ = await self._req("POST", "/agent/v1/vesta-message", record)
        if status == 200:
            return True
        log.warning("The Kiosk did not keep a message for VESTA: it answered %s%s", status,
                    " (a Kiosk older than 2.496.568 keeps none)" if status == 404 else "")
        return False

    async def inbox(self, after: int | None) -> dict | None:
        """The tablets' questions after `after` (all kept with None), the Kiosk holding the read open until one comes:
        {asks: [{seq, at, profile, text}], last, first} (GET /agent/v1/inbox, the Kiosk since 2.496.582: tablet.py).
        None from a Kiosk with no inbox (an older one answers 404). KioskError when it could not be reached."""
        status, data = await self._req("GET", "/agent/v1/inbox" + ("" if after is None else f"?after={int(after)}"),
                                       timeout_s=inbox_timeout_s())
        if status == 404:
            return None
        if status != 200:
            raise KioskError(f"/agent/v1/inbox answered {status}", status=status)
        return data

    async def voice(self, name: str) -> bytes | None:
        """A question spoken on a tablet (ticket 23 of "One inbox", hold to talk): its WAV, read ONCE — the Kiosk deletes
        it as it answers (GET /agent/v1/voice/<name>, the Kiosk since 2.496.597). None when it keeps none by that name
        (read already, older than the agreement's askKeptSeconds, or a Kiosk with no such door). KioskError when it
        could not be reached."""
        status, data = await self._req("GET", f"/agent/v1/voice/{name}", raw=True)
        return data if status == 200 and isinstance(data, bytes) else None

    async def add_speech(self, audio: bytes, mime: str) -> str | None:
        """An answer's sound (ticket 24 of "One inbox", VESTA answers aloud), kept for the turn that names it (POST
        /agent/v1/speech, the Kiosk since 2.496.600): its name; None when refused or this Kiosk keeps none (404).
        KioskError when it could not be reached."""
        status, data = await self._req("POST", "/agent/v1/speech", content=(audio, mime))
        if status == 200 and isinstance(data.get("name"), str):
            return data["name"]
        log.warning("The Kiosk did not keep an answer's sound: it answered %s%s", status,
                    " (a Kiosk older than 2.496.600 plays none)" if status == 404 else "")
        return None

    async def add_turn(self, record: dict) -> bool:
        """One turn of a tablet's conversation, added or replacing the turn of its key (POST
        /agent/v1/conversation-turn, the Kiosk since 2.496.582: tablet.py). True when kept; False when refused or this
        Kiosk keeps none (404). KioskError when it could not be reached. ⚠️ NEVER A REMOVAL: a withdrawn turn is kept
        withdrawn (`gone`)."""
        status, data = await self._req("POST", "/agent/v1/conversation-turn", record)
        if status == 200:
            return True
        log.warning("The Kiosk did not keep a turn of a conversation in VESTA: it answered %s%s", status,
                    f" ({str(data.get('error', ''))[:error_short_chars()]})" if data.get("error") else "")
        return False

    def _ticket_id(self, request: str | None = None) -> str:
        """A new fault's id ("va-…": written by the VESTA Agent): its `request`'s own, always the same."""
        return self.fault_id_of(request) if request else MINE + secrets.token_hex(8)

    def fault_id_of(self, request: str) -> str:
        """The id of the fault made for `request` (what asked for it, unique for good), made already or not."""
        return MINE + hashlib.sha256(request.encode("utf-8")).hexdigest()[:16]

    async def add_ticket(self, title: str, entity_id: str | None = None, note: str | None = None,
                         document_ids: list[str] | None = None, number: int | None = None,
                         origin: str | None = None, check: str | None = None, pattern: dict | None = None,
                         priority: str | None = None, opened_at: str | None = None,
                         amends: tuple = (), resolved: dict | None = None, request: str | None = None) -> str:
        """`request`: what asks for this fault (Tickets.create), the same when told again: the fault it made already is
        the answer, never a second one.
        ⚠️ AN ANSWER LOST ON THE WAY (owner, 2027-01-02): the Kiosk kept the fault, its answer did not arrive, and the
        next try made the same fault under another id.
        `number`: the alert's number, as every chat names it ("#5"), when the fault comes from one — the Kiosk's card
        shows it beside the title (owner, 2026-10-14), so the Telegram message and the card are seen to be one problem.
        `origin`: where the agent made it from — "alert", "night" (its nightly check) or "chat" — the card's source icon.
        `check`: how the agent reads it again to close it — "minutes" or "nightly" (agent-contract `ticket.checks`, both
        read by every Kiosk: `checksBeforeList`) — the card's "Next check". `pattern`: {"titlePattern", "since"}, the duration the card words when shown.
        `opened_at`: when its problem began (its alert first sent: Problems.card `began`), the card's time; now without.
        `amends`: what it says beyond (kiosk.noted: its short story); `resolved`: resolve_ticket's words — made closed, in
        the SAME write, never shown open (a visit the villa closed while VESTA was away, owner's drills #141, #143)."""
        tid = self._ticket_id(request)

        def change(data: dict) -> str:
            tickets = list(data.get("tickets") or [])
            if any(isinstance(x, dict) and x.get("id") == tid for x in tickets):
                return tid                                # kept already: its answer was lost
            t = {"id": tid, "title": title[:fault_title_chars()], "status": "open", "openedAt": opened_at or _now(), "photoIds": [],
                 "updates": [{"at": _now(), "status": "open", "photoIds": [], "title": title[:fault_title_chars()]}]}
            if document_ids:
                t["documentIds"] = list(document_ids)
            if entity_id:
                t["entityId"] = entity_id
            if note:
                t["note"] = note[:fault_note_chars()]
            if number:
                t["alertNumber"] = int(number)
                if priority:
                    t["alertPriority"] = priority          # "#5-P2", as Telegram names it (ticket.alertLabel)
            if origin:
                t["origin"] = origin
            if check:
                t["check"] = check
            t.update({k: v for k, v in (pattern or {}).items() if v})     # titlePattern, since
            for amend in amends:
                t = amend(t) or t
            if resolved is not None:
                t = _resolved(data, t, **resolved)
            tickets.append(self._gated(None, t))
            data["tickets"] = tickets
            return tid
        return await self._edit(change)

    async def held_tickets(self, fresh: bool = False) -> dict[str, dict]:
        """{ticket id: fault_of(the record)} of the Facility records, as the Kiosk holds them now. A read refused (the
        VESTA not answering, refusing the key) is a save refused too (kiosk_saves): no save can follow it."""
        try:
            # the open one_read's copy, else read now; `fresh`: read now, the copy made this read (a repair's decisions)
            data, _rev, _sent = await self._fm_read(fresh)
        except KioskError as e:
            self.saves.failed(e.status)
            raise
        # the faults of a record read are read from it once (fault_of is pure: the record and the agreement alone);
        # each reader is given its own copy, as when they were read for it
        if self._faults is None or self._faults[0] is not data:
            faults = {t["id"]: fault_of(t) for t in data.get("tickets") or []
                      if isinstance(t, dict) and isinstance(t.get("id"), str)}
            # with each fault, the fields holding a list or a dict: all a reader's copy has to make anew (_own)
            self._faults = (data, {tid: (f, [k for k, v in f.items() if isinstance(v, (dict, list))])
                                   for tid, f in faults.items()})
        out = {}
        for tid, (f, deep) in self._faults[1].items():
            mine = out[tid] = dict(f)
            for k in deep:
                mine[k] = _own(f[k])
        return out

    async def amend(self, tid: str, *amends: "Amend") -> int:
        """Ticket `tid` changed by each of `amends` in turn (retitled, fault_card.write, noted: what the agent puts right on
        an open fault), in ONE write. How many changed it; 0 when it is gone or none did.

        ⚠️ ONE WRITE PER FAULT (architecture review scan 2, 2026-10-19): bringing a fault up to date wrote the whole
        Facility record once per field — title, tags, Telegram lines: three reads, three writes, three new revisions,
        each one more chance to turn a person's save into "changed since you opened it"."""
        def change(data: dict) -> int:
            tickets = list(data.get("tickets") or [])
            for i, t in enumerate(tickets):
                if isinstance(t, dict) and t.get("id") == tid:
                    n, was = 0, t
                    for a in amends:
                        nt = a(t)
                        if nt is not None:
                            t, n = nt, n + 1
                    t = self._gated(was, t)
                    n = 0 if t == was else n                  # all it changed is what this Kiosk cannot read
                    if n:
                        tickets[i] = t
                        data["tickets"] = tickets
                    return n
            return 0
        return await self._edit(change) if amends else 0

    async def fold_titles(self) -> tuple[int, int]:
        """Every fault of the Facility record, open or closed, with its old runs of this agent's title changes folded
        (fold_title_runs), in ONE write for the whole record — none when nothing is left to fold (a second run
        changes nothing). (faults folded, steps gone); said in the log when any."""
        def change(data: dict) -> tuple[int, int]:
            tickets = list(data.get("tickets") or [])
            faults = steps = 0
            for i, t in enumerate(tickets):
                if isinstance(t, dict):
                    folded, n = fold_title_runs(t)
                    if n:
                        tickets[i], faults, steps = folded, faults + 1, steps + n
            if faults:
                data["tickets"] = tickets
            return faults, steps
        try:
            faults, steps = await self._edit(change)
        except KioskError as e:
            # one plain line; the next start tries again (nothing was written)
            log.warning("The agent's old title changes could not be folded in the Facility record: %s", e)
            return 0, 0
        if faults:
            log.info("The agent's old title changes folded in %d fault(s) of the Facility record: %d steps fewer",
                     faults, steps)
        return faults, steps

    # ⚠️ THE KIOSK-VERSION GATE IS THE ONLY DOOR (architecture review, 2026-10-19): takes(field) / says(kind) existed,
    # and callers remembered to ask for ONE kind ("noted") and ONE field ("titlePattern"); every other kind and field was
    # written whatever the Kiosk — an older one shows a kind it does not know as a change of status. Now every ticket
    # this class writes passes _gated, and nothing outside it asks.
    def _kinds(self) -> frozenset[str]:
        """The step kinds this Kiosk shows: its /agent/v1/info `step_kinds` (2.496.356+), else the agreement's
        `ticketUpdate.kindsBeforeList` — what a Kiosk took before it listed them."""
        listed = (self.info or {}).get("step_kinds")
        return frozenset(listed if isinstance(listed, list) else
                         agreement.section("ticketUpdate").get("kindsBeforeList") or ())

    def _fields(self) -> frozenset[str]:
        """The fault fields this Kiosk reads: its /agent/v1/info `ticket_fields` (2.496.382+), else the agreement's
        `ticket.fieldsBeforeList`."""
        listed = (self.info or {}).get("ticket_fields")
        return frozenset(listed if isinstance(listed, list) else agreement.section("ticket").get("fieldsBeforeList") or ())

    def _shown(self, u: dict) -> dict | None:
        """A step this agent adds, as this Kiosk can read it: a kind it does not list is written without (the shape
        before kinds — a close by its note, the agreement's clearedNotePrefixes); a kind that changes no status
        (`notStatusChanges`: a Telegram line, a title) is not written at all — without its kind it would read as a
        change of status."""
        kind = u.get("kind")
        if not kind or kind in self._kinds():
            return u
        if kind in (agreement.section("ticketUpdate").get("notStatusChanges") or ()):
            return None
        return {k: v for k, v in u.items() if k != "kind"}

    def _gated(self, before: dict | None, after: dict) -> dict:
        """Ticket `after` (`before`: as it was read, None for a new one) as this Kiosk can read it: a field the
        agreement declares (`ticket.fields`) that it does not read keeps what it had (absent on a new one); each step
        added passes _shown. What a person wrote before stays as it was."""
        declared, takes = set(agreement.section("ticket").get("fields") or {}), self._fields()
        out = {k: v for k, v in after.items() if k not in declared or k in takes}
        out.update({k: before[k] for k in declared - takes if before and k in before and k in after})
        old = len((before or {}).get("updates") or [])
        ups = list(after.get("updates") or [])
        out["updates"] = ups[:old] + [s for s in (self._shown(u) if isinstance(u, dict) else u for u in ups[old:])
                                      if s is not None]
        return out

    async def refresh(self) -> None:
        """/agent/v1/info read again when the one held lists no step kinds: a Kiosk updated since the agent started says
        what it now shows (the repair asks at each round). Its failure is the next round's to retry."""
        if isinstance((self.info or {}).get("step_kinds"), list):
            return
        try:
            await self.check()
        except Exception as e:  # noqa: BLE001 — the gate keeps the agreement's base sets meanwhile
            log.debug("The Kiosk's info could not be read (%s)", type(e).__name__)

    async def reopen_ticket(self, tid: str, title: str, note: str | None = None) -> bool:
        """One of the agent's resolved tickets open again — its problem came back (architecture review 24: each return
        made a new fault, 24 a day for one access point, nothing saying they were the same). False when it is gone; True,
        nothing written, when it is open already (a person reopened it since the copy the caller decided on)."""
        def change(data: dict) -> bool:
            tickets = list(data.get("tickets") or [])
            for i, t in enumerate(tickets):
                if isinstance(t, dict) and t.get("id") == tid:
                    if t.get("status") != "resolved":
                        return True
                    upd = {"at": _now(), "status": "open", "photoIds": [], "kind": REOPENED, "title": title[:fault_title_chars()],
                           "note": (note or f"Back again: {title}")[:update_note_chars()]}
                    mine = not person_titled(t)                 # a title a person wrote stays theirs (review 26)
                    if mine and str(t.get("title") or "") != title[:fault_title_chars()]:
                        upd["was"] = str(t.get("title") or "")  # the title it replaces: the card's "Was:" (review 31)
                    # open again: no longer resolved, nor being confirmed (a person's close watched, then still bad)
                    was, t = t, {k: v for k, v in t.items() if k not in ("resolvedAt", "confirmsBy", "notWatched")}
                    tickets[i] = self._gated(was, dict(t, status="open", title=title[:fault_title_chars()] if mine else t.get("title"),
                                                       updates=list(t.get("updates") or []) + [upd]))
                    data["tickets"] = tickets
                    return True
            return False
        return await self._edit(change)

    async def take_ticket(self, tid: str, by: str) -> bool:
        """One of the agent's open faults taken on by the person `by` — the agreement's `ticket.takenStep` (status, kind),
        their name as the step's `by` and `who`, never the agent's stamp (the proxy keeps a step's own `by`): the Kiosk
        shows "Ticket in progress", "Opened by <name>", and reads it as its own "Open Ticket" did (owner, 2026-11-05:
        Open Ticket on Telegram). False when it is gone or no longer open."""
        rule = agreement.section("ticket").get("takenStep") or {}
        if not rule.get("status"):
            return False

        def change(data: dict) -> bool:
            tickets = list(data.get("tickets") or [])
            for i, t in enumerate(tickets):
                if isinstance(t, dict) and t.get("id") == tid:
                    if t.get("status") != "open":
                        return False
                    name = by[:who_chars()]
                    upd = {"at": _now(), "status": rule["status"], "photoIds": [], "by": name, "who": name,
                           **({"kind": rule["kind"]} if rule.get("kind") else {})}
                    tickets[i] = self._gated(t, dict(t, status=rule["status"], updates=list(t.get("updates") or []) + [upd]))
                    data["tickets"] = tickets
                    return True
            return False
        return await self._edit(change)

    async def resolve_ticket(self, tid: str, note: str | None = None, who: str | None = None,
                             confirms_by: str | None = None, lasting: bool = False, not_watched: bool = False) -> bool:
        """Mark one of the agent's tickets resolved. By `who` — a person's Done: their name on the card, and the work
        recorded as the Kiosk's own "Mark resolved" records it (a completion, in Recent work; review 31: a Done on
        Telegram never appeared there). Without — the agent's own clearing of a problem gone: kind "cleared", never a
        repair in any figure. `confirms_by`: when the agent reads it again to confirm a person's close (`confirmsBy`, a
        Kiosk that reads it only: _gated). `lasting`: a person's "Not a problem while it lasts" (on Telegram or the
        tablet): a close with no work done (kind "cleared", no completion) carrying `lasting`, by `who`, as the Cockpit's
        own records it (the agreement's ticketUpdate). `not_watched`: nothing is watched after this close (the
        agreement's ticket.fields.notWatched, a Kiosk that reads it only): it goes to Closed at once, never "about to be
        watched" (owner's drills, 2026-11-06: a visit closed sat on Watch with no "Closes" line). False when it is gone
        or closed."""
        def change(data: dict) -> bool:
            tickets = list(data.get("tickets") or [])
            for i, t in enumerate(tickets):
                if isinstance(t, dict) and t.get("id") == tid:
                    if t.get("status") == "resolved":
                        return False
                    tickets[i] = self._gated(t, _resolved(data, t, note=note, who=who, confirms_by=confirms_by,
                                                          lasting=lasting, not_watched=not_watched))
                    data["tickets"] = tickets
                    return True
            return False
        return await self._edit(change)
