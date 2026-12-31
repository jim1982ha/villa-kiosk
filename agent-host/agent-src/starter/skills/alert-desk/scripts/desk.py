#!/usr/bin/env python3
"""alert-desk: intake, dedup, routing, chase ladder, replies, siren gate, villa-silent watch.

Sub-commands (all print JSON the engine acts on; none sends anything itself):

  desk.py intake   --event event.json     one vesta_critical_event from Home Assistant (or a PM finding)
  desk.py tick                            every 5 min: re-asks, escalations, villa-silent check, fatigue
  desk.py reply    --incident 12 --option done --from fm --name Jim   a button pressed (skill.yaml `buttons`)
  desk.py status                          open incidents, last beats

The event is the one the VESTA rules fire AFTER their own Telegram message
(checked live on 2026-09-29/30; INTEGRATION-PLAN 6b). Every phase of one incident
carries the same incident_id:
  {"blueprint": "critical_condition", "rule_id": "automation.<the rule>",
   "incident_id": "automation.<the rule>-1790000000", "phase": "opened|resolved|abandoned|restated",
   "severity": "critical", "label": "Entrance left unlocked", "entities": ["lock.<a lock>"],
   "summary": "the rule's own message", "timestamp": "...", "reason"?: "...", ...}
Only critical_condition, critical_binary_trip and critical_presence_guard ever
send "resolved"; critical_schedule, critical_system and critical_watchdog send
"opened" only — their incidents close through the ladder (Done), or, for the two whose
claim the desk can read again, by `tick` (see still_there).

The output is the engine's standard form, built with vesta_shared/result.py (the shape there, every word here):
{"send": [message], "actions": [fault | resolved], "incident_id", "siren_gate"?, "settle"?}.
"""

from __future__ import annotations

import argparse
import json
import re
import os
import sys
from datetime import datetime, timedelta, timezone
from typing import NamedTuple


HERE = os.path.dirname(os.path.abspath(__file__))
from vesta_shared.store import Incident, Notes, Store, alerted_states, notes_of  # noqa: E402  (PYTHONPATH is set by the engine)
from vesta_shared import alert_watch as W  # noqa: E402  (a closed alert's watch: one owner)
from vesta_shared.alert_cover import named, named_in  # noqa: E402  (which entities an alert names: one reading)
from vesta_shared import villa_contact  # noqa: E402  (when the villa was last heard, since when it is silent: one owner)
from vesta_shared import close_kind as CK  # noqa: E402  (what each kind of close by a person promises: one owner)
from vesta_shared.params import VillaParams  # noqa: E402
from vesta_shared import occupancy as occupancy_now  # noqa: E402  (the villa's "empty" sensor: the Kiosk's pick)
from vesta_shared.yaml_read import load as read_yaml  # noqa: E402
from vesta_shared.maintenance import takes_up  # noqa: E402  (the villa's maintenance mode: the Kiosk's; the one gate)
from vesta_shared.timeutil import day_time_label, moment, moment_key, moment_label, villa_time  # noqa: E402
from vesta_shared.problems import AGAIN_DAYS, Problems, again_days, incident_runs, problem_name  # noqa: E402  (a problem's lifecycle: one owner)
from vesta_shared import result as R  # noqa: E402  (what the engine is asked to do: its shape)
from vesta_shared import alert_routes as routes  # noqa: E402  (whom an alert reaches: the villa's values read it alike)
from vesta_shared import script  # noqa: E402  (client, store, settings, zone: one set-up)
from vesta_shared import skill_settings  # noqa: E402  (rules.yaml, the villa's on top)
from vesta_shared.messaging import incident_tag  # noqa: E402
from vesta_shared import message_format as mf  # noqa: E402  (where a Done was given: ON_TELEGRAM, ON_TABLET)
from vesta_shared.message_format import PRESSED, ROLE_SHORT, STEP_SLOT, acted, closing  # noqa: E402  ("<what> on <time> (<who>)", "Cleared on <time>.": one wording each)
from vesta_shared import status_words as SW  # noqa: E402  (the same frames in every language a chat reads)
from vesta_shared import kiosk_words  # noqa: E402
from vesta_shared import automation_words as AW  # noqa: E402  (an automation in words: one writer)
from vesta_shared import in_villa as IV  # noqa: E402  (where an id stands in the villa's system: one reading)
from vesta_shared.timeutil import lasting  # noqa: E402
from vesta_shared.device_state import NO_VALUE_NOW, has_value, out_since, reading  # noqa: E402  ("is it back": one answer)
from vesta_shared.asleep import read_states, unheard  # noqa: E402  (unavailable by design: its last real state)
from vesta_shared.knowledge_pack import KnowledgePack  # noqa: E402
from vesta_shared.limits import limit  # noqa: E402  (every limit, set on the Limits tab)
from vesta_shared import visit_state as VS  # noqa: E402  (where a visit stands: one decision)
from vesta_shared import demand  # noqa: E402  (a device that runs only when people are in: the night check's verdict)

FATIGUE_WINDOW_DAYS = limit("alerts.fatigue_window_days", 30, unit="days", group="detect", lo=1, hi=365,
                            says="Days over which an automation's alerts are counted to propose retuning it.",
                            reached="Older alerts do not count.", told="person")

SKILL = os.path.dirname(HERE)
# rules.yaml with the villa's own villa.rules.yaml on top (kept by updates): a villa's route comes FIRST, so it
# replaces the shipped one for its blueprint (the first that matches wins). It was read as shipped only.
RULES = skill_settings.load(SKILL, "rules.yaml", first=("routes",))
DEFAULTS = skill_settings.behaviour(RULES)           # the desk's timings (rules.yaml `behaviour:`)
#: The reasons of an alert held while it is expected (rules.yaml held_while_expected): a "has not run" alert
HELD_REASONS = tuple((RULES.get("held_while_expected") or {}).get("reasons") or ())


def _params(params: VillaParams | None) -> VillaParams:
    """The villa's parameters with the desk's own timings to fall back on (none given: the timings alone)."""
    if params is None:
        return VillaParams(defaults=DEFAULTS)
    return params if params.defaults else params.with_defaults(DEFAULTS)
# ⚠️ THE BUTTONS ARE THIS SKILL'S (architecture review, 2026-10-13): skill.yaml `buttons` — the engine draws them and
# passes the option pressed; every sentence about a press names its label. The desk read the label back by its first
# word ("done…"): a button renamed on one side would have become "Noted from …", the alert open and buttonless.
# Owner, 2026-10-10: Not found and Mute removed, "too complex for now".
with open(os.path.join(SKILL, "skill.yaml"), encoding="utf-8") as _fh:
    BUTTONS = {b["option"]: b for b in (read_yaml(_fh) or {}).get("buttons") or []}
# ⚠️ EACH CHAT'S STATUS IN ITS OWN LANGUAGE (owner, 2026-10-23): what the desk says on a card is ITS words, so their
# translations are its own too — words.yaml, one entry per thing said, one line per language. The engine writes the
# step, the moment and "(to: …)" around them in the chat's language and picks the desk's version for it.
with open(os.path.join(SKILL, "words.yaml"), encoding="utf-8") as _fh:
    WORDS = read_yaml(_fh) or {}


class Said(str):
    """Words of the desk: the English they always were (a plain str to every reader before this), knowing their other
    languages (`langs`: {code: text}) — about() hands those on as the message's `status_in`."""
    langs: dict

    def __new__(cls, en: str, langs: dict | None = None):
        out = super().__new__(cls, en)
        out.langs = {k: v for k, v in (langs or {}).items() if k != "en"}
        return out

    def lang(self, code: str) -> str:
        """In language `code`; English when it has none."""
        return self.langs.get(code, str(self))

    def only(self, langs) -> "Said":
        """The same words in `langs` alone (a press in a language its button has no label in reads English whole)."""
        return Said(str(self), {k: v for k, v in self.langs.items() if k in langs})


def _in(value, lang: str) -> str:
    """A placeholder's value in `lang`: words of the desk (Said) in it, a function of the language, else as it is."""
    if isinstance(value, Said):
        return value.lang(lang)
    return str(value(lang) if callable(value) else value)


def say(key: str, **values) -> Said:
    """Entry `key` of words.yaml with its {placeholders} filled, in every language it has (its "en": the English)."""
    entry = WORDS[key]
    fill = lambda tmpl, lang: str(tmpl).format(**{k: _in(v, lang) for k, v in values.items()})
    return Said(fill(entry["en"], "en"), {lang: fill(t, lang) for lang, t in entry.items() if lang != "en" and lang in SW.LANGS})


def joined(words, sep: str = "; ") -> Said:
    """Several Said (or plain texts: a device's own words) as one, in every language: "Door reads on; Lock is open"."""
    langs = {lang for w in words if isinstance(w, Said) for lang in w.langs}
    return Said(sep.join(map(str, words)), {lang: sep.join(_in(w, lang) for w in words) for lang in langs})


def role_in(role: str):
    """A role as the card says it, in each language ("FM", "Propriétaire") — role_said in English."""
    return lambda lang: (SW.who({role}, lang) if role in ROLE_SHORT else "") or role_said(role)


def lasting_in(seconds: float):
    """A duration in each language ("15 min", "15分钟") — timeutil.lasting in English."""
    return lambda lang: SW.duration(seconds, lang)


def since_in(t: datetime):
    """The moment a Status counts from, in each language: with its weekday in English ("Fri 06/11/2026 18:20"), the
    moment alone in every other — an English "Fri" stood in each language's sentence ("depuis Fri 06/11/2026 18:20",
    architecture review, 2026-11-10). `t`: in the villa's time already (villa_time)."""
    return lambda lang: day_time_label(t, weekday=lang == "en")


def label_in(option: str, fallback: str = ""):
    """A button's label in each language (skill.yaml `labels`), its own label in English."""
    b = BUTTONS.get(option) or {}
    return lambda lang: (b.get("labels") or {}).get(lang) or b.get("label") or fallback or option


def ended(tail: Said | str = "") -> Said:
    """message_format.closing in every language: "Cleared on {time}: <tail>.", "Résolu le {time} : <tail>." — every
    language for a plain end, those of `tail` for an end that says more."""
    langs = SW.LANGS[1:] if not isinstance(tail, Said) or not tail else tuple(tail.langs)
    return Said(closing(str(tail)), {lang: SW.closing(_in(tail, lang), lang) for lang in langs})


class End(NamedTuple):
    """One way an alert ends, said once: `said` — "Cleared on {time}: <why>." in every chat, every language — and
    `note`, the Cockpit fault's line, from the same words ("Cleared: <why>."; the VESTA UI has one language).

    ⚠️ ONE CLOSING (architecture review, 2026-12-19, item 2): each close wrote its chat line and its Cockpit note apart;
    0.12.587 found why #265 was over and the message still said "back to normal" — a second release followed."""
    said: Said
    note: str


def end_of(why: Said | str = "") -> End:
    """The End that says `why` ("" — a plain end: "back to normal" in the Cockpit)."""
    return End(ended(why), f"Cleared: {why}." if str(why) else "Cleared: back to normal.")


def watched(said: Said, minutes: float) -> Said:
    """`said` with the watch that follows a close: "… Watch 1 h." — back within `minutes`, the alert reopens under the
    same number. No watch (0, or none): `said` as it is.

    ⚠️ THE WATCH IS SAID, FROM THE SETTING (owner, 2026-10-23): a closed card gave no hint that its alert comes back as
    the same one for a while; the time is the villa's reopen_hours at this close (its helper, villa.rules.yaml, then
    rules.yaml), never a number written here. ⚠️ THE WATCH ITS CLOSE WROTE (architecture review, 2026-10-26): said from
    the incident (alert_watch.minutes), so the words, the Cockpit's "VESTA confirms by" and the "(watch)" title are
    one length — with reopen_hours 0 too."""
    if not minutes or minutes <= 0:
        return said
    w = say("watch", watch=lasting_in(minutes * 60))
    gap = lambda text: "" if str(text).endswith(("。", "．")) else " "
    langs = set(said.langs) | set(w.langs)
    return Said(f"{said}{gap(said)}{w}", {lang: f"{said.lang(lang)}{gap(said.lang(lang))}{w.lang(lang)}" for lang in langs})


def closed_said(inc, pressed: Said) -> Said:
    """How a person's close of `inc` is told on the alert in every chat: `pressed`, with the watch its close wrote —
    unless the desk reads it again first (a Done on an alert it can read), whose last word then says the watch
    (seen_again). ⚠️ ONE TELLING, WHEREVER IT WAS PRESSED (architecture review 23, card 1): a Done in the Cockpit
    was told by the engine, "(closed)" with no watch, while a Telegram Done said "Watch 4h"."""
    if W.awaiting_read(inc) and judged(inc):
        return pressed
    return watched(pressed, W.minutes(inc))


def cockpit_closes(store: Store, out: dict, t: dict | None = None) -> list[int]:
    """Every alert a person closed in the Cockpit since the last look (Notes.KIOSK_CLOSED: Problems.person_done), told
    as a Telegram close is (closed_said): its buttons go in every chat, its line says who, when and its watch. `t`: the
    desk's terms, for a close made before they were carried. A "Not a problem" there quiets its rule as on Telegram
    (quiet_rules, once the tick's result is made). Their ids."""
    told = []
    for inc in store.incidents(open_only=False):
        if f'"{Notes.KIOSK_CLOSED}"' not in (inc.get("payload") or ""):
            continue                                                       # most have none: not read
        if t is not None:
            W.rewatch(store, inc, watch_terms(inc, t))
        said = store.take_note(inc["id"], Notes.KIOSK_CLOSED)
        if not said:
            continue
        said = kiosk_words.read(said)
        stop = Said(f"{said}{SW.stop('en')}", {lang: f"{text}{SW.stop(lang)}" for lang, text in said.langs.items()})
        line = closed_said(store.incident(inc["id"]), stop)
        out.setdefault("settle", []).append(R.settle(inc["id"], line, note_in=line.langs or None, closed=True))
        visit_answered(store.incident(inc["id"]), "done", str(said), out)    # its visit ends on the villa too
        _faults_follow(out)                                                 # its fault says when VESTA confirms it
        told.append(inc["id"])
    return told


def terms(params: VillaParams | None = None) -> dict:
    """What a closed alert's watch is made of (alert_watch.terms), read ONCE from the desk's settings (rules.yaml
    `behaviour:`, the villa's first): reopen_hours, the window an alert back reopens it in, and clear_minutes, the wait
    before a person's close is read again."""
    b = _params(params).behaviour
    return W.terms(b("clear_minutes"), b("reopen_hours"))


def watch_terms(inc, t: dict | None) -> dict | None:
    """The terms a close of `inc` is watched by: `t` (terms()), or none for a visit — ⚠️ A VISIT CLOSES ONCE (owner,
    2026-11-06: one visit, one story): a signal after its close is a NEW visit with its own number, never "Back", so
    nothing is watched."""
    return W.terms(0, 0) if inc is not None and notes_of(inc).get(VISIT) else t


def relabel(who) -> Said:
    """"Done (JM)" — a press as check_quiet kept it — with the button's label in each language; a close in the
    Cockpit as kiosk_words kept it, in every language it knows (architecture review O: it read English everywhere)."""
    if isinstance(who, dict):
        w = kiosk_words.read(who)
        return Said(str(w), w.langs)
    for b in BUTTONS.values():
        if str(who).startswith(f"{b['label']} ("):
            rest = str(who)[len(b["label"]):]
            return Said(who, {lang: f"{lab}{rest}" for lang, lab in (b.get("labels") or {}).items()})
    return Said(who)


#: What a person still being asked can answer: the last line of every message that carries the buttons.
#: The beat the engine writes every minute while its Home Assistant connection is up.
HA_BEAT = villa_contact.HEARD

#: ⚠️ OVER WHEN WHAT IT CLAIMS NO LONGER HOLDS (owner, 2026-10-13; still_there): every open incident whose alert sent
#: its `claim` — or, sent before rules carried one, its `bad_states` — is read again by the tick, whichever rule sent it.
#: ⚠️ BY THE RULE'S OWN WORDS, NEVER A GUESS (architecture review 22): 0.12.145 took the state at the alert as "the
#: problem" and any other as "over" — a lock gone from unlocked to jammed was closed as cleared.


def now_utc(fake: str | None = None) -> datetime:
    return datetime.fromisoformat(fake) if fake else datetime.now(timezone.utc)


def route_for(rule_id: str, blueprint: str | None = None) -> dict:
    """The alert's route in rules.yaml (vesta_shared.alert_routes.route: the villa's own values read it alike)."""
    return routes.route(RULES, rule_id, blueprint)


#: The priorities an alert can carry: what people_roles routes (vesta_shared.result's one list).
PRIORITIES = R.PRIORITIES


def priority(ev: dict, route: dict) -> str:
    """The alert's priority: its own (`priority`, the rule's "VESTA priority" input), else its route's in rules.yaml.

    ⚠️ READ FROM THE ALERT (owner, 2026-10-13: "only if there is a way to read from the alert itself the priority it
    belongs to … the same workflow as P1, P2, P3"): Home Assistant's own word (`severity`: "critical", "warning") was
    kept as the priority whenever it was not "critical" — a "warning" matched no people_roles, so the house pump's
    overdue run was never sent, never chased, and its daily repeats went to the facility manager anyway."""
    for p in (ev.get("priority"), ev.get("severity")):
        if str(p or "").upper() in PRIORITIES:
            return str(p).upper()
    return route["severity"]


def recipients(severity: str) -> list[str]:
    return routes.reaches(RULES, severity)


# The chase (rules.yaml `chase`): who is asked to answer (Done / Need help) and who hears when nobody does.
CHASE = {"asks": "fm", "escalates_to": "owner", **(RULES.get("chase") or {})}


def role_said(role: str) -> str:
    """A role as an alert card says it ("FM", "Owner": message_format.ROLE_SHORT).

    ⚠️ NEVER A ROLE'S WORD WRITTEN HERE (owner, 2026-10-17: "the label shall never be hardcoded to a value that can be
    changed as parameter of the alert"): "No answer from FM", "the owner is asked to act" named the roles the chase
    happened to have — a villa whose chase asks someone else would read the wrong people."""
    return ROLE_SHORT.get(role, role)
# the notices that ask for an answer: the asked role's carry the buttons
ASKING = {"new", "back", "still", "reminder", "reopened", "stronger"}


def tell(sev: str, stage: str, *, incident: int, ladder: bool = True, chased: bool = False, mark: str | None = None,
         escalate: bool | None = None, **said) -> list[dict]:
    """Every message of one notice about an incident: who hears it, and with which buttons.

    ⚠️ ONE ANSWER, EVERY NOTICE (architecture review, 2026-10-15; owner, 2026-10-13: "respect what the skill is doing,
    consistently to any P1, P2, P3"): each message named its own people — a repeat was put right on 13 October, while a
    P1's reminder, its reopening in the Cockpit and its "back online" still reached the facility manager alone. Now:
    - `escalated` (or `escalate`: a still-there notice once the rule gave up): the role it escalates to
      (chase.escalates_to), with the buttons — the chase is theirs now;
    - `reminder`: the asked role alone. ⚠️ ONCE IT HAS REACHED THE OWNER, NO MORE RINGS ON A TIMER (owner, 2026-12-31, #402
      and #403: "stop ringing the phone regularly"): a P1's reminder rang the owner, who had the alert already;
    - every other notice: the people of its priority (people_roles), and while it is `chased` the asked role
      (chase.asks) as well, whatever the priority. The asked role's notice that asks for an answer (ASKING), on a route
      with the ladder, is marked `first_in_line`, so the engine can tell when none of their chats received it (and the
      desk hands it on: `unreached`). (The engine puts Done / Need help under EVERY copy while the alert is open —
      owner, 2026-10-10: nobody has to type a reply — so who is asked is a matter of who is chased, not of buttons.)"""
    if escalate if escalate is not None else stage == "escalated":
        return [R.message(CHASE["escalates_to"], **said, incident=incident, buttons=True, stage=stage, mark=mark)]
    roles = recipients(sev) + ([CHASE["asks"]] if chased and CHASE["asks"] not in recipients(sev) else [])
    if stage == "reminder":
        roles = [role for role in roles if role == CHASE["asks"]]
    out = []
    for role in roles:
        asked = bool(ladder) and stage in ASKING and role == CHASE["asks"]
        out.append(R.message(role, **said, incident=incident, buttons=asked, stage=stage, mark=mark,
                             first_in_line=asked))
    return out


def details(payload: dict, rule_id: str) -> str:
    """The original alert — Home Assistant's own message, as written — as every later message about the incident
    repeats it (owner, 2026-10-09: a chat keeps only an incident's latest message, so each one says everything).
    ⚠️ NO "WHAT TO DO" LINE (owner, 2026-12-18: "remove the redundant line … useless information"): the route's advice
    under the alert's words is gone from every card; an older card edited later is rebuilt from here, without it."""
    text = payload.get("message") or rule_id
    # the alerts it stands for (rules.yaml one_cause), each once, under its own words
    return "\n".join([text, *(f"• {x}" for x in dict.fromkeys((payload.get(Notes.AFFECTED) or {}).values()))])


def reaches(sev: str) -> list[str]:
    """Whom priority `sev` reaches, as an alert card's "To:" says it: its roles (rules.yaml people_roles) — none, what
    the priority does instead (priority_does: "digest", "log"), so the card says "To: digest" rather than the roles of
    whatever chat the villa's rule posted in (owner, 2026-10-17: "To:" follows the priority, never the chat)."""
    return recipients(sev) or [does(sev)]


def carry_to(store: Store, iid: int, sev: str, p: dict | None = None) -> list[str]:
    """Whom `sev` reaches (`reaches`), written on incident `iid` (store.Notes.TO) for the engine's heading of every copy
    — as the desk carries the check and the claim, so the engine never types people_roles. Written only when it
    changed (a priority raised or lowered while the alert is open); returns it. `p`: the notes as already read."""
    to = reaches(sev)
    if (p if p is not None else notes_of(store.incident(iid))).get(Notes.TO) != to:
        store.note(iid, {Notes.TO: to})
    return to


def about(inc: dict, status: str) -> dict:
    """A message about an incident, as its parts: the original alert as its text, where it stands — in the desk's own
    words — as its status; the engine lays them out (heading, alert, status at the bottom: vesta_agent/layout.py).

    ⚠️ ONE SAYING PER THING (owner, 2026-10-11, the laundry door's #21: "redundant and at different places"): Home
    Assistant's own words for a later phase ("🔶 … no longer tracked after 30 min ("Repeat after"); the next breach
    alerts again.") went under the alert — its name a second time, the rule's jargon, and "no longer tracked" above the
    desk's "VESTA keeps watching it". What happened is the status's, said once."""
    inc = dict(inc)                                # a store row (find_open_incident) or a dict
    langs = status.langs if isinstance(status, Said) else {}
    # `status_in`: the same words in each other language the desk has them in (words.yaml); English stays `status`
    return {"text": details(notes_of(inc), inc["rule_id"]), "status": str(status), **({"status_in": langs} if langs else {})}


def _status(status: Said) -> dict:
    """A status of no alert's text (the villa-silent alert writes its own): {status, status_in}."""
    return {"status": str(status), **({"status_in": status.langs} if status.langs else {})}


def chased(inc: dict) -> bool:
    """Someone is still asked to answer it: its messages keep the buttons."""
    inc = dict(inc)
    return inc.get("state") in Incident.CHASED and not inc.get("closed_at")


def normalise(ev: dict) -> dict:
    """The live event, or an older/internal one ({rule_id, entity_id, message}), as the desk's fields."""
    ents = ev.get("entities")
    if isinstance(ents, str):
        ents = [ents]
    eid = ev.get("entity_id") or (",".join(sorted(str(e) for e in ents)) if ents else "")
    bad = ev.get("bad_states")
    if isinstance(bad, str):                       # one state sent as text, never its letters (architecture review 23)
        ev = {**ev, "bad_states": [bad]}
    return {**ev, "entity_id": eid, "message": ev.get("summary") or ev.get("message") or ev.get("label") or ev.get("rule_id"),
            "phase": ev.get("phase") or "opened", "ha_incident": ev.get("incident_id")}


#: What occupancy answers: the villa empty, someone in it, or it cannot be told (vesta_shared.occupancy's words).
EMPTY, OCCUPIED, UNKNOWN = occupancy_now.EMPTY, occupancy_now.OCCUPIED, occupancy_now.UNKNOWN
#: Movement indoors while no known phone is home: an intruder moves too (occupancy.siren_now), the siren is still asked
MOVEMENT = occupancy_now.MOVEMENT
#: The words of what the villa read when the siren is asked
ASKED_WHILE = {EMPTY: "the villa is empty", MOVEMENT: "no known phone is home, with movement indoors"}


def occupancy(client=None) -> str:
    """The villa empty or not, from its one sensor: the Kiosk's pick (vesta_shared.occupancy.sensor, on = empty), read
    through the script's Home Assistant client (vesta_shared.script: the live client, or a test's fixture folder).

    ⚠️ A MODE NO VILLA HAD (owner, 2026-10-18): this read input_select.villa_mode, never created on the villa — every
    intrusion read "unknown" and the siren could never arm. ⚠️ THE KIOSK'S PICK (architecture review round 7, card 2):
    then a sensor named in rules.yaml, one villa's id shipped to all. No pick, or unreadable: UNKNOWN, never empty."""
    try:
        if client is None:
            from vesta_shared.ha_client import McpClient
            client = McpClient()
    except Exception:  # noqa: BLE001
        return UNKNOWN
    return occupancy_now.siren_now(client)


#: An alert is its rule and its device, filed under its permanent number (alert_watch.keys: one reading)
alert_keys = W.keys


#: The rule's run last told to go quiet for an alert (quiet_rules): the desk's own note, so a run is told once
QUIETED = "quieted_run"
#: ...when it was last told (told again while VESTA has the alert: still_ours), and the run told for as long as its
#: problem lasts ("Not a problem")
QUIETED_AT, QUIETED_OVER = "quieted_at", "quieted_until_over"
#: The alerts that came during maintenance mode and were not taken up: {alert key: {ev, at}} (waited)
WAITING = "alert-desk:waiting"


def in_hand(inc: dict) -> bool:
    """VESTA has alert `inc` in hand: chased (asked, reminded, escalated), taken with Open Ticket (its rule started
    again would ring for it), or closed "Not a problem" while it lasts. A visit is not (the villa hears of it through its own script: visit_told)."""
    if moment(W.lasting_since(inc)) is not None:
        return True
    return inc.get("state") in (*Incident.CHASED, Incident.TAKEN) and not notes_of(inc).get(VISIT)


def _touched(out: dict) -> list[int]:
    """Every incident desk result `out` names: its own, and each one its messages, actions, settles or id lists name."""
    ids: list[int] = []
    for v in [[out.get("incident_id")]] + [v for v in out.values() if isinstance(v, list)]:
        for x in v:
            i = x.get("incident_id") if isinstance(x, dict) else x
            if isinstance(i, int) and not isinstance(i, bool) and i not in ids:
                ids.append(i)
    return ids


def quiet_rules(store: Store, out: dict, now: datetime, heard: tuple | None = None) -> dict:
    """Desk result `out` made (intake, tick, reply): every alert it touched that VESTA now has in hand (in_hand) has its
    rule's run told to send it again no more (result.quiet_rule), ONCE per run (QUIETED) — the problem's end still
    reaches VESTA, which says it on the alert's card. Not in hand, nothing: the rule repeats as before. `heard`:
    (incident, run) of the rule's own alert this result answers — a repeat that got through is a run that never heard
    (Home Assistant restarted it, or the event was lost): told again, whatever was sent before. `out`, its actions added.

    ⚠️ DECIDED ONCE, WHATEVER MADE IT IN HAND (architecture review, 2026-12-14, item 4): each way an alert became chased
    had to remember to say so, and two forgot — a held alert asked once people were in, one raised back to a chase — so
    the rule rang one more repeat before it heard.

    ⚠️ VESTA'S REMINDERS, NOT THE RULE'S REPEATS (owner, 2026-12-12, "one ringing rule": "repeats nobody answered ring
    as reminders on VESTA's schedule"): the rule's repeat was a new message that rang every 30 minutes saying "New
    alert". ⚠️ THE VILLA SENDS THE ALERT ITSELF, ALWAYS (owner, 2026-12-12: "critical alerts received on telegram
    without any agent working: this is a must have. But the agent can re-write an existing notification as soon as the
    critical alert could have been sent"): told only once VESTA has the alert the villa already sent; never heard (VESTA
    away), the rule repeats and says its all-clear as before — nothing on the villa waits for this.

    ⚠️ NOT A PROBLEM STOPS THE REPEATS UNTIL THE PROBLEM IS OVER (owner, 2026-11-21: the door left unlocked on purpose
    was still sent to Telegram every 30 minutes by its rule; owner, 2026-11-23, #225: a day later it started again,
    the door still unlocked on purpose). The run heard it for the rest of the run (the rule's repeat wait); a repeat
    that still comes tells it again: one repeat at most gets through."""
    hid, hrun = heard or (None, None)
    for iid in _touched(out):
        inc = store.incident(iid)
        if not inc or not in_hand(dict(inc)):
            continue
        p = notes_of(inc)
        rule = str(inc["rule_id"] or "")
        run = str((hrun if iid == hid else None) or p.get("ha_incident") or "")
        if not rule.startswith("automation.") or not run.startswith(f"{rule}-"):
            continue
        over = moment(W.lasting_since(inc)) is not None      # a person's "Not a problem": until the problem is over
        if iid != hid and p.get(QUIETED_OVER if over else QUIETED) == run:
            continue                                   # told already, and nothing says that run missed it
        out.setdefault("actions", []).append(R.quiet_rule(iid, rule, run, None if over else R.QUIET_FOR_MIN,
                                                          p.get("entities"), inc["severity"]))
        store.note(iid, {QUIETED: run, QUIETED_AT: now.isoformat(), **({QUIETED_OVER: run} if over else {})})
    return out


def still_ours(store: Store, now: datetime, out: dict) -> None:
    """Every alert whose rule was told to go quiet for a while (quiet_rules) and that is not over: told again every
    QUIET_RENEW_MIN, whoever has it now (asked, taken with Open Ticket, a Done not read again yet).

    ⚠️ A STOPPED AGENT NEVER LEAVES AN ALERT SILENT (owner, 2026-12-31): told once, a rule repeated no more until its
    problem was over, even with VESTA stopped for good an hour later: no reminder from anyone. Told for QUIET_FOR_MIN
    at a time, it repeats by itself again once VESTA is not heard."""
    for inc in [*store.incidents(open_only=True), *W.awaiting(store)]:
        p = notes_of(inc)
        rule, run = str(inc["rule_id"] or ""), str(p.get(QUIETED) or "")      # the run last told, whichever sent it
        if not run or not run.startswith(f"{rule}-") or moment(W.lasting_since(inc)) is not None:
            continue
        told = moment(p.get(QUIETED_AT)) if p.get(QUIETED_AT) else None
        if told is None or now - told >= timedelta(minutes=R.QUIET_RENEW_MIN):
            out.setdefault("actions", []).append(R.quiet_rule(inc["id"], rule, run, R.QUIET_FOR_MIN,
                                                              p.get("entities"), inc["severity"]))
            store.note(inc["id"], {QUIETED_AT: now.isoformat()})
    # ⚠️ OVER IS SAID TO THE VILLA TOO (review, 2026-12-31): most blueprints send no all-clear, so an alert VESTA closed
    # stayed "in hand" there up to QUIET_FOR_MIN, and the same problem back within it could come without a sound
    for inc in store.incidents(open_only=False):
        if not inc.get("closed_at") or QUIETED_AT not in (inc.get("payload") or "") or W.awaiting_read(inc):
            continue
        p = notes_of(inc)
        told = moment(p.get(QUIETED_AT)) if p.get(QUIETED_AT) else None
        if told is None:
            continue
        # (a "Not a problem" told the villa so already: quiet_rules)
        if now - told < timedelta(minutes=R.QUIET_FOR_MIN) and p.get("entities") and not p.get(QUIETED_OVER) and \
                str(inc["rule_id"] or "").startswith("automation."):
            out.setdefault("actions", []).append(R.in_hand_no_more(inc["id"], inc["rule_id"], p["entities"]))
        store.note(inc["id"], {QUIETED_AT: None})


def _wait(store: Store, ev: dict, now: datetime) -> None:
    """Alert `ev`, not taken up during maintenance mode, kept until the mode ends (waited)."""
    kept = store.cache_get(WAITING) or {}
    kept[alert_keys(ev)[0]] = {"ev": ev, "at": now.isoformat()}
    store.cache_put(WAITING, kept)


def _waits_no_more(store: Store, ev: dict) -> None:
    """Alert `ev` is over, or taken up another way (its rule says it again, or worse): nothing left to take up when
    maintenance mode ends. An end counts for its own run, and for its rule's alerts whose devices it all names
    (alert_watch._covered: an end names every sensor, its alert the wet one). A rule that gives up with the problem
    still there ends nothing: the alert keeps waiting, with what that last event says to read it again by."""
    kept = store.cache_get(WAITING) or {}
    if not kept:
        return
    names = {k for k in alert_keys(ev) if k}
    rules, run = {k.partition("|")[0] for k in names}, ev.get("ha_incident")
    named = {e for e in str(ev.get("entity_id") or "").split(",") if e}
    ends = ev["phase"] != "opened"

    def same(key: str, old: dict) -> bool:
        rule, _, devices = key.partition("|")
        return key in names or ends and (bool(run) and old.get("ha_incident") == run
                                         or rule in rules and bool(devices) and set(devices.split(",")) <= named)
    mine = {k for k, v in kept.items() if same(k, v["ev"])}
    if not mine:
        return
    if ends and not W.all_clear(ev):
        read_by = {f: ev[f] for f in ("mode", "bad_states", "claim") if ev.get(f)}
        store.cache_put(WAITING, {k: {**v, "ev": {**v["ev"], **read_by}} if k in mine else v for k, v in kept.items()})
        return
    store.cache_put(WAITING, {k: v for k, v in kept.items() if k not in mine})


def waited(store: Store, now: datetime, client, out: dict, params: VillaParams | None, zone: str | None) -> list[int]:
    """Maintenance mode over: each alert that came meanwhile and still stands is taken up now, as it would have been
    (_intake); one that is over is recorded and never sent (the Kiosk's promise). One the desk cannot read is taken up.

    ⚠️ A P2 SENT ONLY ONCE WAS LOST (owner, 2026-12-31): not taken up during the mode, and its rule never says it again."""
    kept = store.cache_get(WAITING) or {}
    ready = {k: v for k, v in kept.items() if takes_up(priority(v["ev"], route_for(v["ev"]["rule_id"], v["ev"].get("blueprint"))))}
    if not ready or client is None:
        return []
    taken = []
    for key, v in ready.items():
        # a message of its own: the villa's was sent hours ago, and taken over it would ring nobody
        ev = {**v["ev"], "_context_id": None}
        try:
            there = still_there({"rule_id": ev["rule_id"], "entity_id": ev.get("entity_id", ""),
                                 "payload": json.dumps(ev)}, client, now).there
        except Exception:  # noqa: BLE001 — unread: told, never lost
            there = None
        if there is False:
            store.audit("alert-desk", "maintenance_over_gone", ev)
        res = _intake(store, ev, now, params, occupancy, zone, client) if there is not False else {}
        store.cache_put(WAITING, {k: w for k, w in (store.cache_get(WAITING) or {}).items() if k != key})
        for k, more in res.items():
            if isinstance(more, list):
                out.setdefault(k, []).extend(more)
        if res.get("incident_id"):
            taken.append(res["incident_id"])
    return taken


def still_lasting(store: Store, inc: dict, ev: dict, now: datetime, out: dict,
                  params: VillaParams | None = None) -> dict:
    """The rule repeated alert `inc`, closed "Not a problem" while it lasts (alert_watch.LASTING): the problem lasts, as
    the person said.
    Recorded (alert_watch.hear): never reopened, never a new number, nobody reminded or told by the desk. The villa's
    own message of the repeat is said on its card, after its close, as a late all-clear's end is (_after_close), so the
    chat keeps ONE card for the problem.

    ⚠️ NOT A PROBLEM IS NOT BACK (owner, 2026-11-20, #201): the door left unlocked on purpose, its rule repeating every
    30 minutes, reopened "Back" at each repeat after the press, its reminders and escalation started again.
    ⚠️ ...NOR A NEW MESSAGE EVERY 30 MINUTES (owner, 2026-11-20: "Wasn't it merged into a single telegram notification
    before?"): left as the villa sent it, each repeat stayed a card of its own, "Master Bedroom door unlocked / New
    alert", at 13:59, 14:29, 14:59."""
    store.audit("alert-desk", "lasting", {"incident": inc["id"], "rule": ev.get("rule_id"),
                                          "run": ev.get("ha_incident")})
    # ⚠️ ...AND EACH REPEAT IN ITS STATUS (owner, 2026-11-20, #201: "the message needs to reflect the timings of
    # reminders in the status section"): posted again every 30 minutes, the card's Status said nothing new. Its
    # message is a "lasting" step: ONE line, "Still there at 18:46, 11 times since 13:30", counted from the close
    _after_close(store.incident(inc["id"]), ev, out, "lasting", R.LASTING, _still_there(), since=W.lasting_since(inc))
    return out


#: The phases of a rule's event this desk acts on (a missing phase is "opened": rules saved before phases existed).
PHASES = ("opened", "resolved", "abandoned", "restated", "step")


def intake(store: Store, ev: dict, now: datetime, params: VillaParams | None = None, occupancy_reader=occupancy,
           zone: str | None = None, client=None) -> dict:
    """An alert from Home Assistant (_intake), its rules told what VESTA has in hand once it is decided (quiet_rules):
    the rule's own alert (phase "opened") says its run is still repeating."""
    out = _intake(store, ev, now, params, occupancy_reader, zone, client)
    e = normalise(ev)
    return quiet_rules(store, out, now,
                       (out.get("incident_id"), e.get("ha_incident")) if e["phase"] == "opened" else None)


def _intake(store: Store, ev: dict, now: datetime, params: VillaParams | None, occupancy_reader, zone: str | None,
            client) -> dict:
    """An alert from Home Assistant. `zone`: the villa's time zone (vesta_shared.script's one rule). `client`: the
    villa's history, read to tell whether a "has not run" alert is expected now (expected); None: never held."""
    ev = normalise(ev)
    if ev["phase"] not in PHASES:
        # ⚠️ A PHASE THIS DESK DOES NOT KNOW IS NOTHING (2026-10-17, 14:41): a newer rule template sent "restated" to a
        # desk that read every phase it did not know as an alert — five false alerts and two reopenings in one
        # minute. A newer rule can never raise an alert on an older desk: recorded, nothing sent, nothing created
        store.audit("alert-desk", "phase_unknown", {"rule": ev.get("rule_id"), "phase": ev["phase"]})
        return {"send": [], "actions": [], "incident_id": None, "decision": "phase_unknown"}
    # the presence guard's alerts are visits (its Alert mode removed, owner 2026-11-07): only a visit offers the siren
    if visit_of(ev) and ev["phase"] in ("opened", "step"):
        return visit_intake(store, ev, now, params, occupancy_reader, zone)
    if ev["phase"] == "step":
        # a visit's step names its visit; one that does not is nothing (recorded), never an alert
        store.audit("alert-desk", "step_without_visit", {"rule": ev.get("rule_id")})
        return {"send": [], "actions": [], "incident_id": None, "decision": "phase_unknown"}
    if ev["phase"] in ("resolved", "abandoned"):
        _waits_no_more(store, ev)
    if ev["phase"] == "resolved":
        return resolved(store, ev, now, params, zone)
    if ev["phase"] == "abandoned":
        return abandoned(store, ev, now, params)
    if ev["phase"] == "restated":
        return restated(store, ev, now)
    rule_id, eid = ev["rule_id"], ev.get("entity_id", "")
    route = route_for(rule_id, ev.get("blueprint"))
    sev = priority(ev, route)
    key = alert_keys(ev)[0]
    out = {"send": [], "actions": [], "incident_id": None, "decision": None}
    # what this alert means for its record, the record brought up to date (alert_watch.hear: ONE answer to "the same
    # problem as before?") — ⚠️ THE KIOSK'S SWITCH (owner, 2026-10-29; vesta_shared.maintenance.takes_up, the gate
    # every door asks): no longer a villa helper no screen showed. Only a NEW alert is held: one already open carries on
    # as before (its promise)
    h = W.hear(store, ev, now, opens=lambda: takes_up(sev), blinks=lambda inc: blinks(inc, ev, now, sev, route))
    if h.verdict == W.LASTING:
        return still_lasting(store, h.incident, ev, now, out, params)
    if h.verdict == W.HELD_OFF:
        _wait(store, ev, now)
        out["decision"] = "maintenance_mode"; store.audit("alert-desk", "suppressed_maintenance", ev); return out
    _waits_no_more(store, ev)                              # taken up now: never a second time when the mode ends
    if h.verdict == W.OPEN:
        cur = h.incident
        out["incident_id"] = cur["id"]
        # ⚠️ WHAT IT SAYS NOW (owner, 2026-10-13, the house pump's #5: "last confirmed: 2026-10-01" every morning while
        # Home Assistant's own message said 2026-10-11): a repeat carries the alert's latest words, claim and priority
        was = cur["severity"]
        cur = _restated(store, cur, h.notes, sev, now, route, out)
        if cause_id(cur) is not None:
            if cause := cause_open(store, cur, sev, now):
                return explained(store, cur, cause, now, out, params, context=ev.get("_context_id"))
            return explained_no_more(store, cur, route, now, out, context=ev.get("_context_id"))
        # ⚠️ EXPECTED WHILE NOBODY IS IN (owner, 2026-11-12, #167-P2): held, or no longer — before any repeat is told
        if cur["state"] == Incident.HELD or (cur["state"] in Incident.CHASED and does(sev, route) == "chase"):
            hold = expected(store, notes_of(cur), now, client)
            if hold and not (h.blinked and cur["state"] == Incident.HELD):
                return held(store, cur, hold, now, out, zone, context=ev.get("_context_id"))
            if not hold and cur["state"] == Incident.HELD:
                return unheld(store, cur, now, route, out, context=ev.get("_context_id"))
        if worse(was, sev) and cur["state"] in (*Incident.CHASED, Incident.TAKEN):
            return raised(store, cur, now, route, out, context=ev.get("_context_id"))
        if h.blinked:
            # ⚠️ A BLINK CHANGES NOTHING (owner, 2026-12-31, #398: a relay going off, answering, off again was "Still
            # there: 20 times", a new card each time): not counted, no card redrawn, the villa's own message taken away
            # where a card stands
            out["ha_messages"] = [R.ha_message(cur["id"], details(notes_of(cur), cur["rule_id"]), ev.get("_context_id"),
                                               stage="still", unchanged=True)]
            out["decision"] = "blinked"
            return out
        # the villa's time, written as every message writes one ("Mon 05/10/2026 08:00"): it showed "2026-10-03T00:00", UTC
        # since THIS run began: a reopened alert counts from its return, never from its first run (#125-P1)
        since = since_in(villa_time(cur.get("reopened_at") or cur["opened_at"], zone or "UTC"))
        # ⚠️ COUNTED ONCE (owner, 2026-11-06, #125-P1: "6 times since 18:20" after 5 alerts): `cur` is read again after
        # touch_incident counted this one (_restated), so its count is this alert's already — the "+ 1" counted it twice
        status = say("still_count", count=cur["count"], since=since)
        # Home Assistant's own new message for it takes the incident's number, and replaces its older ones
        # ⚠️ THE RULE ALERTED AGAIN, NOT A REMINDER (owner, 2026-10-17, #45: "Reminder sent 11:38 to Owner & FM" — the
        # load had moved from phase C to phase B and the villa's rule alerted again; a reminder is the desk's own chase)
        out["ha_messages"] = [R.ha_message(cur["id"], context=ev.get("_context_id"), stage="still", **about(cur, status))]
        if _inside_cooldown(h.last_seen, now, route):
            out["decision"] = "counted"  # repeat inside the cooldown: no message of the desk's own
            return out
        out["decision"] = "repeat"
        # ⚠️ TO WHOM ITS PRIORITY SENDS IT (owner, 2026-10-13: "respect what the skill is doing, consistently to any P1,
        # P2, P3"): a repeat went to the facility manager whatever the priority, unlike the alert it repeats
        out["send"] += tell(sev, "still", incident=cur["id"], ladder=route.get("ladder", True), **about(cur, status))
        return out
    if h.verdict == W.BACK:
        return reopen(store, h.incident, ev, now, sev, route, out, zone=zone, notes=h.notes)
    chases = does(sev, route) == "chase"
    cause = explains(store, ev, sev, now) if chases else None
    hold = expected(store, ev, now, client) if chases and cause is None else None
    iid = store.new_incident(key, rule_id, eid, sev, ev, now.isoformat())
    carry_to(store, iid, sev, ev)
    # its watch known from the start: a close in the Cockpit before the next tick (architecture review 23, card 1: back
    # 2 minutes later, it opened a new number)
    W.carry(store, iid, terms(params))
    out["incident_id"] = iid
    if cause:
        # its number, its task and its fault (on the tablet's Watch), no card of its own: its cause's card lists it
        Problems(store).reopen_task("incident", iid, rule_id, eid, problem_name(ev["message"])["headline"])
        return explained(store, store.incident(iid), cause, now, out, params, context=ev.get("_context_id"), new=True)
    if hold:
        # its number, its task and its fault (on the tablet's Watch), nobody asked: expected while nobody is in
        title = problem_name(ev["message"])["headline"]
        Problems(store).reopen_task("incident", iid, rule_id, eid, title)
        return held(store, store.incident(iid), hold, now, out, zone, context=ev.get("_context_id"), new=True)
    out["decision"] = "new"
    # no status: "New" is the heading's (Incident: New #N) — and its "Alert sent" line counts the week when the same
    # alert was seen this week under another number (message_format.STEPS, from problems.incident_runs)
    text = details(ev, rule_id)
    out["ha_messages"] = [R.ha_message(iid, text, ev.get("_context_id"), stage="new")]
    out["send"] += tell(sev, "new", incident=iid, ladder=route.get("ladder", True), text=text)
    _ladder(store, iid, ev, now, sev, route, out)
    return out


def worse(was: str, sev: str) -> bool:
    """Is priority `sev` a higher one than `was`?"""
    return was in PRIORITIES and sev in PRIORITIES and PRIORITIES.index(sev) < PRIORITIES.index(was)


def raised(store: Store, inc: dict, now: datetime, route: dict, out: dict, context: str | None = None) -> dict:
    """Open, chased alert `inc` alerted again at a higher priority: ⚠️ WORSE RINGS (owner, 2026-12-31): a P2 become a P1
    was a quiet line of its card. Told to everyone its new priority reaches, its chase from the start again unless a
    person answered already (`reply`). ⚠️ TAKEN WITH OPEN TICKET TOO (owner, 2026-12-31): it rings once, its ticket and
    who has it unchanged, nobody chased."""
    taken = inc["state"] == Incident.TAKEN
    if not inc.get("reply") and not taken:
        store.move(inc["id"], Incident.CHASED, Incident.ASKED, asked_at=now.isoformat(), assignee=CHASE["asks"])
    said = about(inc, say("raised", priority=inc["severity"]))
    out["ha_messages"] = [R.ha_message(inc["id"], context=context, stage="stronger", **said)]
    out["send"] += tell(inc["severity"], "stronger", incident=inc["id"], ladder=route.get("ladder", True) and not taken,
                        chased=not taken, **said)
    out["decision"] = "raised"
    return out


def _inside_cooldown(last_seen: str, now: datetime, route: dict) -> bool:
    """Is a repeat at `now` within its route's cooldown_min of when its alert was last seen?"""
    return (moment_key(now)[0] - moment_key(last_seen)[0]) < timedelta(minutes=route["cooldown_min"])


#: A date, a time of day, or a reading with its unit: what moves in an alert's words while it says the same thing.
MOVES = re.compile(r"\b\d{1,4}[/-]\d{1,2}[/-]\d{1,4}\b|\b\d{1,2}:\d{2}(?::\d{2})?\b"
                   r"|(?<![\w.])(?P<n>-?\d+(?:[.,]\d+)*)\s?(?:%|°\s?[CF]?|(?:[kM]?W|kWh|VA|V|A|[KMG]i?B|ppm|hPa|lx|(?P<lasting>min|ms|s|h|d))\b)")


def _said_of(p: dict) -> tuple:
    """What an alert (its event, or its incident's notes `p`) says, its readings and times aside (MOVES): its words and
    its devices. ⚠️ A NUMBER IN A NAME STAYS (review, 2026-12-31): "Pump 2 is off" after "Pump 1 is off", both watched
    by one automation, was the same thing said, and its message was taken away."""
    words = MOVES.sub("", str(p.get("summary") or p.get("message") or ""))
    return " ".join(words.split()), frozenset(named_in(p) or ())


def _readings(p: dict) -> list[float]:
    """The readings an alert's words give, in their order: a number with its unit, never a time, a date or
    how long it lasts (that grows by itself: no worse for it)."""
    found = [m.group("n") for m in MOVES.finditer(str(p.get("summary") or p.get("message") or ""))
             if m.group("n") and not m.group("lasting")]
    return [float(n.replace(",", "")) if re.fullmatch(r"-?\d{1,3}(?:,\d{3})+(?:\.\d+)?", n) else
            float(n.replace(",", ".", 1)) if re.fullmatch(r"-?\d+(?:[.,]\d+)?", n) else 0.0 for n in found]


def _moved(told: dict, now_says: dict) -> bool:
    """Did a reading move by reading_moved_percent since the card's (owner, 2026-12-31: a load gone from 6300 W to 9400 W
    left the card at 6300)? Of the larger of the two, so up and down count alike."""
    share = _params(None).behaviour("reading_moved_percent") / 100
    a, b = _readings(told), _readings(now_says)
    return len(a) != len(b) or any(abs(x - y) >= share * max(abs(x), abs(y)) > 0 for x, y in zip(a, b))


def blinks(inc: dict, ev: dict, now: datetime, sev: str, route: dict) -> bool:
    """Does alert `ev` only blink open alert `inc` (as it stood before): back within its cooldown at the same priority,
    saying the same thing (_said_of), of a kind that can blink (rules.yaml `blinks`)? Seen at each blink, so a device blinking for hours stays one alert."""
    return (route.get("blinks", True) and inc["severity"] == sev and _inside_cooldown(inc["last_seen_at"], now, route)
            and _said_of(notes_of(inc)) == _said_of(ev) and not _moved(notes_of(inc), ev))


def explains(store: Store, ev: dict, sev: str, now: datetime) -> dict | None:
    """The open alert that explains alert `ev`, starting now at `sev` (rules.yaml one_cause), or None. ⚠️ ONE CAUSE, ONE
    ALERT (owner, 2026-12-31: a power cut, then an alert for each pump it stopped) — and never a P1 hidden by one."""
    if sev == PRIORITIES[0]:
        return None
    for rule in RULES.get("one_cause") or []:
        if ev.get("blueprint") not in (rule.get("explains") or ()):
            continue
        for inc in store.incidents(open_only=True):
            p, seen = notes_of(inc), moment(inc["last_seen_at"])
            if p.get(Notes.BLUEPRINT) == rule.get("cause") and inc["state"] in Incident.CHASED and seen is not None \
                    and timedelta(0) <= now - seen <= timedelta(minutes=rule["within_min"]):
                return dict(inc)
    return None


def cause_id(inc: dict) -> int | None:
    """The alert that stands for held alert `inc`, or None: an alert of its own, or held for another reason."""
    return (notes_of(inc).get(Notes.HELD) or {}).get("cause") if inc["state"] == Incident.HELD else None


def cause_open(store: Store, inc: dict, sev: str, now: datetime) -> dict | None:
    """The alert that stands for `inc`, while it does: still open, `inc` no P1, its one_cause_minutes not over."""
    h = notes_of(inc).get(Notes.HELD) or {}
    cause = store.incident(h.get("cause"))
    if sev == PRIORITIES[0] or cause is None or cause.get("closed_at") or cause["state"] not in Incident.CHASED \
            or now >= moment(h["until"]):
        return None
    return dict(cause)


def explained(store: Store, inc: dict, cause: dict, now: datetime, out: dict, params: VillaParams | None,
              context: str | None = None, new: bool = False) -> dict:
    """Alert `inc` listed on the card of `cause`, nobody asked for it on its own (HELD: its fault on the tablet's Watch).
    The villa's own message of it becomes that card (a repeat's goes). Its time over, or its cause closed: an alert of
    its own (explained_no_more)."""
    out["decision"] = "explained"
    if not new:
        out["ha_messages"] = [R.ha_message(cause["id"], context=context, stage="still", unchanged=True,
                                           **about(cause, say("also_affected")))]
        return out
    wait = _params(params).behaviour("one_cause_minutes")
    said = say("explained", name=f"#{cause['id']}", wait=lasting_in(wait * 60))
    store.note(inc["id"], {Notes.HELD: {"cause": cause["id"], "until": (now + timedelta(minutes=wait)).isoformat(),
                                        "since": now.isoformat(), "words": str(said)}})
    store.update_incident(inc["id"], state=Incident.HELD)
    store.note(cause["id"], {Notes.AFFECTED: {**(notes_of(cause).get(Notes.AFFECTED) or {}), str(inc["id"]): _headline(inc)}})
    out["ha_messages"] = [R.ha_message(cause["id"], context=context, stage="still",
                                       **about(store.incident(cause["id"]), say("also_affected")))]
    out["actions"].append(R.faults_changed())
    return out


def unlisted(store: Store, inc: dict) -> dict | None:
    """Alert `inc` off its cause's card (over, or an alert of its own now): that alert, None when it is closed or none."""
    cause = store.incident(cause_id(inc)) if cause_id(inc) is not None else None
    if cause is None:
        return None
    left = {k: v for k, v in (notes_of(cause).get(Notes.AFFECTED) or {}).items() if k != str(inc["id"])}
    store.note(cause["id"], {Notes.AFFECTED: left})
    return None if cause.get("closed_at") else dict(store.incident(cause["id"]))


def relisted(store: Store, cause: dict, out: dict) -> None:
    """At each look, open alert `cause` lists only what it still stands for: an alert closed since, wherever it was
    (the desk's own look, the Cockpit), or one of its own now, is off its card; one back to normal is said on it."""
    listed = notes_of(cause).get(Notes.AFFECTED) or {}
    now_are = {k: store.incident(int(k)) for k in listed}
    kept = {k: v for k, v in listed.items() if now_are[k] and not now_are[k].get("closed_at")
            and now_are[k]["state"] in (Incident.HELD, Incident.TAKEN)}
    if kept == listed:
        return
    store.note(cause["id"], {Notes.AFFECTED: kept})
    if any(now_are[k] and now_are[k].get("closed_at") for k in listed if k not in kept):
        out["send"] += tell(cause["severity"], "still", incident=cause["id"],
                            **about(store.incident(cause["id"]), say("one_recovered")))


def _headline(inc: dict) -> str:
    return problem_name(str(notes_of(inc).get("message") or inc["rule_id"]))["headline"]


def explained_no_more(store: Store, inc: dict, route: dict, now: datetime, out: dict, context: str | None = None) -> dict:
    """Alert `inc`, listed on its cause's card until now and still there: an alert of its own from here, asked as any."""
    unlisted(store, inc)
    store.note(inc["id"], drop=(Notes.HELD,))
    if (now_does := does(inc["severity"], route)) != "chase":
        # lowered meanwhile: nobody is asked, as for any alert of its priority (_reprioritised)
        store.update_incident(inc["id"], state=Incident.DIGEST if now_does == "digest" else Incident.LOGGED)
        Problems(store).settle(f"incident:{inc['id']}", note=f"Lowered to {inc['severity']}.")
        out["actions"].append(R.faults_changed())
        out["incident_id"], out["decision"] = inc["id"], now_does
        return out
    store.move(inc["id"], (Incident.HELD,), Incident.ASKED, asked_at=now.isoformat(), assignee=CHASE["asks"])
    inc = store.incident(inc["id"])
    said = say("explained_over")
    out["send"] += tell(inc["severity"], "new", incident=inc["id"], ladder=route.get("ladder", True), **about(inc, said))
    if context:
        out["ha_messages"] = [R.ha_message(inc["id"], context=context, stage="new", **about(inc, said))]
    out["actions"].append(R.faults_changed())
    out["incident_id"], out["decision"] = inc["id"], "unheld"
    return out


def expected(store: Store, p: dict, now: datetime, client) -> demand.Hold | None:
    """Whether an alert (its event, or its incident's notes `p`) is expected now: a reason held while expected
    (HELD_REASONS) about a device that runs only when people are in, people in for less than it needs since its last run
    (vesta_shared.demand.hold, read through `client`). None — an alert as any other — otherwise, or when unread."""
    if client is None or p.get("reason") not in HELD_REASONS:
        return None
    return demand.hold(store, client, occupancy_now.sensor(), (named_in(p) or [""])[0], now)


def held_said(store: Store, inc: dict, hold: demand.Hold, zone: str | None) -> Said:
    """Why a held alert is expected, in each language (words.yaml held / held_none)."""
    eid = (named(inc) or [""])[0]
    device = demand.recorded(store)["devices"].get(eid, {}).get("name") or eid
    since = since_in(villa_time(hold.since.isoformat(), zone or "UTC"))
    need = lasting_in(hold.need_h * 3600)
    if not hold.inside_h:
        return say("held_none", device=device, since=since, need=need)
    return say("held", device=device, since=since, need=need, inside=lasting_in(hold.inside_h * 3600))


def held(store: Store, inc: dict, hold: demand.Hold, now: datetime, out: dict, zone: str | None,
         context: str | None = None, new: bool = False) -> dict:
    """Alert `inc` held (Incident.HELD): nobody chased, its fault on the tablet's Watch saying why (Notes.HELD's
    `words`), Home Assistant's own message of it taken over with the same words. An alert already chased stops being
    chased; `new`: its first message. ⚠️ NEVER A MESSAGE OF ITS OWN: the villa sent its own (the rule: never in the
    critical path) — VESTA rewrites it, and the facility manager is asked only once it is no longer expected."""
    said = held_said(store, inc, hold, zone)
    p = notes_of(inc)
    was = p.get(Notes.HELD) or {}
    store.note(inc["id"], {Notes.HELD: {"since": hold.since.isoformat(), "ran": hold.ran, "inside_h": hold.inside_h,
                                        "need_h": hold.need_h, "words": str(said)}})
    if new:
        store.update_incident(inc["id"], state=Incident.HELD)
    elif inc["state"] != Incident.HELD:
        store.move(inc["id"], Incident.CHASED, Incident.HELD)
    if was.get("words") != str(said) or inc["state"] != Incident.HELD:
        out["actions"].append(R.faults_changed())          # its fault's `expected` says the new words (Problems.card)
    inc = store.incident(inc["id"])
    # the villa's own message of it (its first, or a repeat: still there) under its number, saying why it is held
    out["ha_messages"] = [R.ha_message(inc["id"], context=context, stage="new" if new else "still", **about(inc, said))]
    out["decision"] = "held"
    return out


def unheld(store: Store, inc: dict, now: datetime, route: dict, out: dict, context: str | None = None) -> dict:
    """Held alert `inc` no longer expected (people in long enough and still no run, or it no longer runs only when
    people are in): an alert as any other from now — the facility manager asked, the ladder from here."""
    h = notes_of(inc).get(Notes.HELD) or {}
    store.note(inc["id"], drop=(Notes.HELD,))
    store.move(inc["id"], (Incident.HELD,), Incident.ASKED, asked_at=now.isoformat(), assignee=CHASE["asks"])
    said = say("held_over", need=lasting_in(float(h.get("need_h") or 0) * 3600))
    inc = store.incident(inc["id"])
    out["send"] += tell(inc["severity"], "new", incident=inc["id"], ladder=route.get("ladder", True), **about(inc, said))
    if context:
        out["ha_messages"] = [R.ha_message(inc["id"], context=context, stage="new", **about(inc, said))]
    out["actions"].append(R.faults_changed())
    out["incident_id"] = inc["id"]
    out["decision"] = "unheld"
    return out


def still_held(store: Store, inc: dict, now: datetime, client, out: dict, zone: str | None) -> None:
    """At each look, a held alert: still expected — its words kept up to date — or asked now (unheld). Unread: as it is."""
    if cause_id(inc) is not None:
        # read as over already: it closes by itself once that lasted (seen_again), never told for its last minutes
        due = min(now, moment((notes_of(inc).get(Notes.HELD) or {})["until"]))
        if cause_open(store, inc, inc["severity"], now) is None and not closes_soon(inc, now, due, _params(None)):
            sub = {"actions": [], "send": []}
            explained_no_more(store, inc, route_for(inc["rule_id"], notes_of(inc).get(Notes.BLUEPRINT)), now, sub)
            out["send"] += sub["send"]
            out["actions"] += [a for a in sub["actions"] if a not in out["actions"]]
        return
    if client is None:
        return
    hold = expected(store, notes_of(inc), now, client)
    if hold:
        sub = {"actions": [], "send": []}
        held(store, inc, hold, now, sub, zone)
        out["actions"] += [a for a in sub["actions"] if a not in out["actions"]]
        return
    sub = {"actions": [], "send": []}
    unheld(store, inc, now, route_for(inc["rule_id"], notes_of(inc).get(Notes.BLUEPRINT)), sub)
    out["send"] += sub["send"]
    out["actions"] += [a for a in sub["actions"] if a not in out["actions"]]


def does(sev: str, route: dict | None = None) -> str:
    """What priority `sev` does to an alert (rules.yaml priority_does): "chase", "digest" or "log" — a route without the
    ladder never chases: it records (as before: the roi_ and audit_ routes)."""
    d = RULES["priority_does"].get(sev, "log")
    return "log" if d == "chase" and route is not None and not route.get("ladder", True) else d


def _restated(store: Store, cur: dict, p: dict, sev: str, now: datetime, route: dict, out: dict) -> dict:
    """`cur` with what Home Assistant says of it now (its notes `p`, as alert_watch.hear wrote them), and its
    priority — what the new priority does
    (priority_does): the ladder started when it chases on an incident that was not chased; the chase stopped when it
    no longer does.

    ⚠️ LOWERED, STILL CHASED (architecture review, 2026-10-19 evening): a rule's priority lowered from P2 to P3 while
    its alert was open changed the number only — the facility manager was reminded, the owner told after 45 min, and
    its Kiosk fault stayed open, for an alert now meant for the morning digest."""
    cur = dict(cur)                                # a store row
    _reprioritised(store, cur, p, sev, now, route, out)
    return store.incident(cur["id"])


def _reprioritised(store: Store, cur: dict, p: dict, sev: str, now: datetime, route: dict, out: dict) -> None:
    """Open alert `cur` (its payload `p`) now at priority `sev`: the ladder started when it chases on an incident that
    was not chased; the chase stopped, its task and Kiosk fault closed and every copy saying why, when it no longer
    does. Whether the rule alerted again or was only saved (restated)."""
    if cur["severity"] == sev:
        return
    store.update_incident(cur["id"], severity=sev)
    carry_to(store, cur["id"], sev, p)                 # its card's "To:" follows the new priority at once
    if cur["state"] in (Incident.LOGGED, Incident.DIGEST):
        # raised back to a chase after a lowering: the SAME task and Kiosk fault open again (one problem, one fault),
        # the reopening saying why (rules.yaml raised_words, as a lowering says lowered_words)
        words = RULES.get("raised_words") or "Raised to {priority}."
        _ladder(store, cur["id"], {**p, "rule_id": cur["rule_id"], "entity_id": cur["entity_id"],
                                   "message": p.get("message") or cur["rule_id"]}, now, sev, route, out,
                note=words.replace("{priority}", sev))
    elif cur["state"] in Incident.CHASED and does(sev, route) != "chase":
        now_does = does(sev, route)
        store.update_incident(cur["id"], state=Incident.DIGEST if now_does == "digest" else Incident.LOGGED)
        if Problems(store).settle(f"incident:{cur['id']}", note=f"Lowered to {sev}."):
            out["actions"].append(R.faults_changed())          # its task closed: the engine's repair closes its fault
        words = (RULES.get("lowered_words") or {}).get(now_does) or "Lowered to {priority} on {time}."
        others = ((WORDS.get("lowered") or {}).get(now_does) or {})
        out.setdefault("settle", []).append(R.settle(cur["id"], words.replace("{priority}", sev), note_in={
            lang: str(t).replace("{priority}", sev) for lang, t in others.items() if lang in SW.LANGS}))


def _ladder(store: Store, iid: int, ev: dict, now: datetime, sev: str, route: dict, out: dict,
            again: str | None = None, note: str = "Back again.") -> None:
    """Where an incident opened (or opened `again`, under that title) starts: the facility manager asked, with its task
    and Kiosk fault — the same ones open again when it came back, or was raised back to a chase, `note` saying why
    (Problems.reopen_task: the ONE opener; new only when it never had one) — (P1, P2 with the ladder); the morning
    list (P3); the record (P4).

    ⚠️ ONE OPENER (architecture review, 2026-10-19): a first opening went through open_task, which knows only OPEN
    tasks — an alert lowered to P3 (its task closed "Lowered to P3.") and raised again got a second task and a second
    Kiosk fault for the same number, and the repair's double check skips a fault a task holds."""
    if does(sev, route) == "chase":
        store.update_incident(iid, state=Incident.ASKED, asked_at=now.isoformat(), assignee=CHASE["asks"])
        eid = ev.get("entity_id", "")
        # its task is named as every page names the alert (problems.problem_name), "(again: …)" included when it came back
        title = again or problem_name(ev["message"])["headline"]
        Problems(store).reopen_task("incident", iid, ev["rule_id"], eid, title, note=note)
        # new, reopened or still open: the engine makes its fault what the task says (tickets.repair, Problems.card)
        out["actions"].append(R.faults_changed())
    elif does(sev, route) == "digest":
        store.update_incident(iid, state=Incident.DIGEST)
    else:
        store.update_incident(iid, state=Incident.LOGGED)


def reopen(store: Store, inc: dict, ev: dict, now: datetime, sev: str, route: dict, out: dict,
           status: str | None = None, zone: str | None = None, *, notes: dict) -> dict:
    """`inc`, closed, open again under its own number — the ONE way an incident reopens (architecture review 24: two
    hand-written copies differed on the count, the alert's text, the heading). Without `status`: it came back (an alert
    within reopen_hours) — a new run of it, counted, its text and states Home Assistant's latest, "Back again". With
    `status`: it never went away (still bad after a Done or a close in the Kiosk) — the same run, "Still there", and
    the desk watches it from now on (seen_again). Either way its ladder starts again and its task and Kiosk fault open
    again, titled with how often it came back.

    ⚠️ "STILL THERE" IS NOT "BACK AGAIN" (architecture review 25): a door never locked was reopened "Back again".

    ⚠️ A RUN'S "CLEAR SINCE" ENDS WITH IT (villa's #54, 2026-10-18): main power back at 11:30:15 was closed at
    11:30:17 — the "back to normal since 10:40" of the run closed at 10:50 was still on the incident, so the new run
    read as 50 minutes clear. Either way it reopens, it is bad now: seen_again counts its clear_minutes afresh.

    `notes`: its notes as its reopening wrote them — alert_watch.hear (it came back), alert_watch.not_over (still
    there)."""
    came_back_now = status is None
    # the run that ended took its notes with it (alert_watch.RUN_NOTES: its clearing, its "Not a problem", its check);
    # still there, Home Assistant no longer watches it: the desk does (seen_again)
    p = notes
    carry_to(store, inc["id"], sev, p)
    inc = store.incident(inc["id"])
    runs = incident_runs(inc, store)
    title = problem_name(str(p.get("message") or inc["rule_id"]), runs - 1)["headline"]
    _ladder(store, inc["id"], {**p, "rule_id": inc["rule_id"], "entity_id": inc["entity_id"],
                               "message": p.get("message") or inc["rule_id"]}, now, sev, route, out, again=title,
            note="Back again." if came_back_now else "Still there after the close.")
    if came_back_now:
        # one counter, the Kiosk fault's and the digest's (architecture review 25: "N times since the 1st" and "again:
        # M times in 7 days" drifted apart)
        # its card's line reads "Back at <time>, 2nd time in 7 days (to: FM)", as its history does — the count in the one
        # phrase of it (status_words.again), never "Back at …, Back again: 2 times in 7 days" (round 11, card 2)
        status = Said(SW.again(runs, AGAIN_DAYS), {lang: SW.again(runs, AGAIN_DAYS, lang) for lang in SW.LANGS if lang != "en"})
        out["ha_messages"] = [R.ha_message(inc["id"], context=ev.get("_context_id"), stage="back", **about(inc, status))]
    out["send"] += tell(sev, "back" if came_back_now else "still", incident=inc["id"], ladder=route.get("ladder", True),
                        **about(inc, status))
    out["incident_id"], out["decision"] = inc["id"], "reopened"
    store.audit("alert-desk", "reopened", {"incident": inc["id"], "status": status})
    return out


def resolved(store: Store, ev: dict, now: datetime, params: VillaParams | None = None, zone: str | None = None) -> dict:
    """Home Assistant says the condition cleared. Close the incident; the chase stops.

    Home Assistant already sent its own all-clear to the group: the desk writes only
    when a person was being chased, to tell them no reply is needed any more."""
    out = {"send": [], "actions": [], "incident_id": None, "decision": "resolved_unknown"}
    h = W.hear(store, ev, now)
    inc = h.incident if h.verdict == W.CLEARS else None
    if not inc:
        # ⚠️ ALREADY CLOSED HERE, STILL ITS MESSAGE (architecture review 22): the desk saw it over first (seen_again, a
        # Done) — Home Assistant's all-clear then stayed a second message in the group, without its incident's number
        late = _closed_already(store, h)
        if late and not VS.transition(visit_of(ev), None, notes_of(late), "resolved").tell:
            # a visit the villa closed while VESTA was away, closed at its first event (visit_intake): its replayed
            # close changes nothing seen (owner's drills, 2026-11-07, #141, #143)
            out["incident_id"], out["decision"] = late["id"], "visit_closed"
            return out
        if late:
            # ⚠️ ITS CLOSE SAID AGAIN, NEVER "CLEARED" (owner, 2026-11-05, #118): "Not a problem" pressed at 00:19, the
            # rule's all-clear at 00:27 made the card "Cleared on 00:27. Watch 1h" — the person's close replaced
            # ⚠️ ITS CARD STAYS, ITS END ADDED (owner, 2026-12-12, #308): the all-clear made a new message of the card,
            # a fresh notification with the old close and nothing saying the door was locked
            _after_close(late, ev, out, "resolved_late", R.ENDED, ended())
            visit_replies_gone(late, out)          # what the villa sent of the visit after a person closed it here
        return out
    v = visit_of(ev) or notes_of(inc).get(VISIT)
    away = VS.transition(v or {}, notes_of(inc), None, "resolved").away
    over = visit_close(store, inc, v, now, params, zone, out) if v else \
        _close(store, inc, now, out, end_of(), terms=watch_terms(inc, terms(params)))
    out["incident_id"], out["decision"] = inc["id"], "resolved"
    if away:
        # the villa's cards are final: its close said on the tablet's card alone (the settle above), no chat touched
        store.audit("alert-desk", "resolved", {"incident": inc["id"], "away": True})
        return out
    if cause := unlisted(store, inc):
        # it had no card of its own: its cause's card lists it no more, and takes the villa's all-clear
        out["ha_messages"] = [R.ha_message(cause["id"], context=ev.get("_context_id"), stage="still",
                                           **about(cause, say("one_recovered")))]
        store.audit("alert-desk", "resolved", {"incident": inc["id"]})
        return out
    # Home Assistant's all-clear takes the incident's number and the original alert, and replaces its older ones
    # its status in the desk's words, as every other end says it (never "✅ <the alert's name> — resolved after …")
    # ⚠️ A CLOSING STEP (owner, 2026-10-16, #43): recorded without a stage, the rule's own all-clear was "Update sent
    # 15:40 to Owner" beside "Closing note sent 15:40 to FM" — one end, two lines. Now ONE: "Closing note sent … to
    # Owner & FM"
    out["ha_messages"] = [R.ha_message(inc["id"], context=ev.get("_context_id"), stage="closed",
                                       **about(inc, over))]
    store.audit("alert-desk", "resolved", {"incident": inc["id"]})
    return out


def visit_close(store: Store, inc: dict, v: dict, now: datetime, params: VillaParams | None, zone: str | None,
                out: dict) -> Said:
    """Incident `inc`'s visit `v` over: closed as the villa closed it when its record says so (`v["closed"]`: its
    moment, and why — a resident home, a person's answer, its quiet), else now after its quiet. Returns the words said.

    ⚠️ A VISIT ENDS WHEN THE VILLA ENDED IT (owner's drill, 2026-11-07, #138: "Cleared at 07:17" for the villa's close
    at 07:16, told when VESTA came back): its close moment the record's, its words saying it. ⚠️ AN ANSWER IS ITS CLOSE
    (owner's drill, 2026-11-07, #140: Done pressed on the villa's card at 08:53 while VESTA was away, the visit left
    open "monitoring until 08:54"): "Done at 08:53 (Jm)."."""
    end = VS.ending(v)
    ans = end.answered
    timed = lambda said: said                    # noqa: E731 — "{time}": the engine's moment, when it says it
    if end.at:
        now = end.at
        at = moment_label(now, zone or "UTC")
        timed = lambda said: Said(str(said).replace("{time}", at),     # noqa: E731
                                  {k: t.replace("{time}", at) for k, t in getattr(said, "langs", {}).items()})
    if end.why == VS.HOME:
        # ⚠️ A RESIDENT HOME ENDS THE VISIT (owner, 2026-11-06): it was expected — "Expected: Jim came home at 18:40.",
        # its chase stopped by the close, the siren's question withdrawn (result.withdraw_siren)
        came = end.at or now
        said = say("visit_home", name=end.who or "?", time=moment_label(came, zone or "UTC"))
        over = _close(store, inc, now, out, timed(Said(f"{said}{SW.stop('en')}", {k: f"{t}{SW.stop(k)}" for k, t in said.langs.items()})),
                      note=f"{said}.", terms=watch_terms(inc, terms(params)))
        out["actions"].append(R.withdraw_siren(inc["id"]))
    elif end.why == VS.ANSWERED and ans.get("option") in BUTTONS:
        # the person's answer the villa applied, said as every press is ("Done on {time} (Jm)."), its siren withdrawn
        who = str(ans.get("by") or end.who or "") or str(role_said("fm"))
        said = answer_said(ans, "{time}", who, end=True)
        over = _close(store, inc, now, out, timed(said), note=str(timed(said)), terms=watch_terms(inc, terms(params)))
        out["actions"].append(R.withdraw_siren(inc["id"]))
    else:
        # a visit's end says why ("Cleared on …: no further signal for 30min."), and nothing is watched after it
        over = _close(store, inc, now, out, (e := end_of(visit_quiet(v)))._replace(said=timed(e.said)),
                      terms=watch_terms(inc, terms(params)))
    return over


def answer_said(ans: dict, when: str, who: str, end: bool = False) -> Said:
    """A press the villa applied (its record's `answered`: option, by, where), as VESTA's own presses say it, where it
    was pressed, in every language: "Done in the Cockpit at 09:43 (Owner)", "Not a problem on Telegram …". ⚠️ WHERE
    (owner's drill, 2026-11-07, #141): a Done on the tablet while VESTA was away was closed as "Done at 09:43 (Owner)".
    A place the villa did not name: the button's label alone. `end`: a sentence (its full stop)."""
    b = BUTTONS[ans["option"]]
    stop = (lambda lang: SW.stop(lang)) if end else (lambda _lang: "")    # noqa: E731
    where = (mf.PRESSED_ON_TELEGRAM.get(str(ans["option"])) or {}).get(str(ans.get("where") or ""))
    if where:
        return Said(SW.closed_where(where, when, who) + stop("en"),
                    {lang: SW.closed_where(where, when, who, lang) + stop(lang) for lang in SW.LANGS if lang != "en"})
    return Said(acted(b["label"], when, who) + stop("en"),
                {lang: SW.acted(lab, when, who, lang) + stop(lang)
                 for lang, lab in (b.get("labels") or {}).items() if lang in SW.LANGS})


def _closed_already(store: Store, h) -> dict | None:
    """An all-clear (or a rule giving up) of no open alert (`h`: what alert_watch.hear made of it): the incident closed
    already it is told on (CLEARED_LATE, GAVE_UP_LATE: its run's closed lately, or the "Not a problem" it ended), read
    as it stands now — or None. A "Not a problem" it ended is recorded.

    ⚠️ ITS PROBLEM'S END, WHATEVER RUN SAYS IT (owner, 2026-11-21, #210): the villa's system restarted while the door
    stayed unlocked, so its all-clear came from another run than the alert's; it stayed a message of its own in the
    group beside the card. The incident it ends takes it, as its own run's would."""
    if h.lasted is not None:
        store.audit("alert-desk", "lasting_over", {"incident": h.lasted["id"]})
    return h.incident if h.verdict in (W.CLEARED_LATE, W.GAVE_UP_LATE) else None


def _after_close(late: dict, ev: dict, out: dict, decision: str, happened: str, words: Said,
                 since: str | None = None) -> None:
    """Closed `late`'s automation run said more after its close here (`happened`: result.LATE_STEPS — its problem over,
    its automation no longer watching it, its problem repeated while it lasts): every card of it stays and, after the
    close it shows, says `words` (`decision`: what the desk did). A person's close only: the desk's own close already
    said its end ("Cleared on …"), its card stays as it is. `since`: since when its problem lasts (a lasting repeat's
    close), its Status line's count. The villa's own message of it, if it sent one, goes where a card is
    (result.closed_already).

    ⚠️ ONE RULE FOR EVERY LATE WORD (owner, 2026-12-12, #308): "Not a problem" at 18:25, the door locked at 20:12; the
    villa's all-clear made a new message of the card, a fresh notification with the old close. Its giving up (#117)
    and its repeats (#201) did the same, saying the close again."""
    out["incident_id"], out["decision"] = late["id"], decision
    out["ha_messages"] = [R.closed_already(late["id"], happened, context=ev.get("_context_id"), since=since,
                                           **about(late, words if late.get("reply") else ""))]


def _gave_up(ev: dict) -> Said:
    """The automation of an alert closed already stopped watching it, said after the close: back to normal as it
    gave up, as an open alert's end says it ("Cleared on {time}: back to normal when the alert stopped watching
    it."), else that it no longer watches ("The automation stopped watching it on {time}.")."""
    if W.all_clear(ev):
        return ended(say("stopped_watching"))
    said = say("stopped_watching_late")
    return Said(SW.acted(str(said), "{time}") + SW.stop(),
                {lang: SW.acted(t, "{time}", "", lang) + SW.stop(lang) for lang, t in said.langs.items()})


def _still_there() -> Said:
    """A problem closed "Not a problem" repeated while it lasts, said after the close: "Still there on {time}." — its
    step's own words (message_format.STEPS "lasting"), in every language."""
    return Said(SW.step(R.LATE_STEPS[R.LASTING], "{time}", "", "") + SW.stop(),
                {lang: SW.step(R.LATE_STEPS[R.LASTING], "{time}", "", "", lang) + SW.stop(lang) for lang in SW.LANGS[1:]})


def _close(store: Store, inc: dict, now: datetime, out: dict, settled: "str | End",
           note: str | None = None, terms: dict | None = None) -> str:
    """An incident that is over: closed with its task and its Kiosk fault (`note`: what the fault says), its messages in
    every chat lose their buttons and say `settled`; the facility manager, when still chased, is told the same — ONE
    wording per end (owner, 2026-10-11: the group read "Cleared in Home Assistant on …" and the
    facility manager "Closed: Home Assistant reports it cleared on … No reply needed." for the same end).

    `settled` is message_format.closing — "Cleared on {time}." with what the end adds after a colon — the words the
    villa's own all-clear says too (owner, 2026-10-19: one closing wording; "Closed on …" is no longer written).

    `terms`: the desk's (terms()) — it is watched as its close says (alert_watch.close), and `settled` ends with that
    watch (watched); None — an end that cannot come back (its automation gone) — takes any watch away. Returns the
    words said. An End (end_of()) brings both its words and its note; a plain `settled` (a person's answer, a resident
    home) gives its own `note`, else "Cleared: back to normal."."""
    if isinstance(settled, End):
        settled, note = settled.said, note or settled.note
    note = note or "Cleared: back to normal."
    out["actions"] += Problems(store).close_incident(inc["id"], Incident.RESOLVED, now.isoformat(), note,
                                                     can_come_back=terms is not None, terms=terms)
    settled = watched(settled, W.minutes(store.incident(inc["id"])))
    # its alert and reminders, in every chat, lose their buttons: nobody presses for something already over
    out.setdefault("settle", []).append(R.settle(inc["id"], settled,
                                                 note_in=settled.langs if isinstance(settled, Said) else None))
    if inc["state"] in Incident.CHASED and not notes_of(inc).get(VISIT):
        # the same words as every other copy (owner, 2026-10-11: one incident, one picture; ✅ already says no reply)
        # ⚠️ A VISIT ENDS ON ITS ONE CARD (owner's drills #127-#129: the close was a NEW message in the chats chased,
        # without its photo): its settle above edits every chat's card in place, its sheet and story kept
        out["send"] += tell(inc["severity"], "closed", incident=inc["id"], chased=True, **about(inc, settled))
    visit_replies_gone(inc, out)
    return settled


def rule_states(inc: dict) -> tuple[list[str], set[str]] | None:
    """(entities, bad states) when the incident's alert said which states are bad — its `bad_states`, else the `state`
    it alerted on — and its states are what it is about (no `mode`, or "state": a number's bad states only say when it
    cannot be read); None otherwise. An alert's own `claim` comes first (still_there): this is what an alert sent
    before its rule carried one tells. The reading is vesta_shared.store.alerted_states, the night check's too."""
    return alerted_states(inc)


def judged(inc: dict) -> bool:
    """Can the desk tell, from Home Assistant now, whether this incident's alert still holds? Its claim, or its bad
    states (alert_watch.can_read_again: the watch after a person's close asks the same)."""
    return W.can_read_again(inc)


def _pack():
    """The knowledge pack the engine gives every job (VESTA_PACK), once; None when there is none."""
    if "pack" not in _PACK:
        path = os.environ.get("VESTA_PACK")
        _PACK["pack"] = KnowledgePack.read(path) if path else None
    return _PACK["pack"]


_PACK: dict = {}


class Read(NamedTuple):
    """An alert read again: `there` True (still so: `words`, what still says so) · False (over; `why`, when the reading
    knows more than "back to normal") · None (cannot tell: `words`, what each device reads)."""
    there: bool | None
    words: list
    why: Said | None = None


#: an alert over because of where its devices stand in the villa's system (in_villa.over_for): its words
OVER_WORDS = {IV.GONE: "not_in_system", IV.TURNED_OFF: "turned_off"}


def still_there(inc: dict, client, now: datetime | None = None) -> Read:
    """Does what the incident's alert claims still hold, read from Home Assistant now? (True, what still says so) ·
    (False, [], why) · (None, what each device reads) when the desk cannot tell — no claim, or a device does not answer.

    ⚠️ THE ALERT SAYS WHAT IT CLAIMS (owner, 2026-10-13: "when an alert is claiming something, it should be cleared if
    what it claims is no longer happening … the most universal way … never hardcode"): the house pump's "no run in over
    1 day" stayed open for 10 days across two real runs — its rule sent no all-clear, and the desk knew how to read
    again only two blueprints, by name. Every rule now sends its `claim`: a Home Assistant template, written by the rule
    with its own entities and limits, true while what it reported holds. The desk renders it and knows no rule.

    ⚠️ ONE ANSWER, EVERY CLOSE (architecture review 25): checked only when the rule named its states, a Done — or a close
    in the Kiosk — on a door still unlocked dropped the check without a word, and nothing watched the door again."""
    p = notes_of(inc)
    rs = rule_states(inc)
    ents = rs[0] if rs else named(inc)
    # ⚠️ ASLEEP IS NOT GONE (owner, 2026-10-21): a device unavailable by design reads its last real state here; the
    # rule's claim, rendered by the villa's system on "unavailable", cannot judge it, so its own states do instead
    # `now`: the tick's moment (the clock when not given), the same one seen_again reads the close at
    states = read_states(client, _pack(), now or datetime.now(timezone.utc), ents) if ents else {}
    asleep = [e for e in ents if (states.get(e) or {}).get("asleep")]

    def name(e):
        return ((states.get(e) or {}).get("attributes") or {}).get("friendly_name") or e

    def silent(e):        # an alert's device that cannot be told right: absent, offline, or without a value
        return not has_value((states.get(e) or {}).get("state"))

    def mute(e):          # asleep with no report in days says so (vesta_shared.asleep.unheard), never "does not answer"
        words = unheard(states.get(e) or {}, now or datetime.now(timezone.utc))
        if words:
            return f"{name(e)}: {words}"
        # ⚠️ THERE, WITHOUT A VALUE, IS NOT "DOES NOT ANSWER" (architecture review 2026-12-09, item 2): a lock reading
        # "unknown" read "does not answer" on its card while the Cockpit and the night check said it answers
        st = (states.get(e) or {}).get("state")
        there = (pack.standing(e, st) if (pack := _pack()) is not None else reading(st)) == NO_VALUE_NOW
        return say("no_reading" if there else "not_answering", name=name(e))

    def readings():
        # each in every language the desk has (words.yaml); the device's name and state as the villa's system says them
        return [joined([say("reads", name=name(e), state=states[e]["state"])] +
                       ([say("last_report")] if e in asleep else []), "")
                if not silent(e) else mute(e) for e in ents]
    if p.get("claim") and not asleep:
        said = str(client.template(str(p["claim"]))).strip().lower()
        if said == "true":
            # ⚠️ A CLAIM ABOUT A DEVICE NOTHING USES ANY MORE (owner, 2026-12-18, #265: "it feels like the agent is
            # wrongly coded if there is such a hard coded dependency on device or configured entity name"): the siren
            # switch was renamed, its rule now watches the new name, and the claim it sent with the old name stayed true
            # forever — every Done reopened "Still there". Over when the villa's system no longer has its devices and
            # no automation or script names them, or has them turned off on purpose (in_villa.over_for).
            why = IV.over_for(client, ents)
            if why:
                return Read(False, [], say(OVER_WORDS[why]))
            return Read(True, [say("still_reported")])
        return Read(False, []) if said == "false" else Read(None, readings())
    if rs:
        bad = [say("still_reads", name=name(e), state=states[e]["state"])
               for e in ents if (states.get(e) or {}).get("state") in rs[1]]
        if bad:
            return Read(True, bad)
        # ⚠️ A DEVICE THAT DOES NOT ANSWER IS NOT FIXED (architecture review 26): an offline lock after Done counted as
        # "not in a bad state" — closed without a word. Unless its rule calls that state bad, the desk cannot tell.
        quiet = [e for e in ents if silent(e)]
        # ⚠️ RENAMED IS NOT "DOES NOT ANSWER" FOREVER (architecture review, 2026-12-19, item 1): a device with no state at
        # all (renamed, removed, turned off) and nothing naming it any more can never come back to a bad state. Asked
        # only of those with no state row: an offline device still has one ("unavailable").
        absent = [e for e in quiet if e not in states]
        if quiet and len(absent) == len(quiet) and (why := IV.over_for(client, absent)):
            return Read(False, [], say(OVER_WORDS[why]))
        return Read(None, [mute(e) for e in quiet]) if quiet else Read(False, [])
    return Read(None, readings())


def seen_again(store: Store, now: datetime, client, clear_minutes: float, out: dict,
               t: dict | None = None) -> tuple[list[int], list[int]]:
    """Every alert whose devices the tick reads (alert_watch.to_read), read once from Home Assistant (still_there), and
    what follows as alert_watch.look says it for where its life stands; the words, the close and the reopening are the
    desk's. Returns (the ids closed, the ids reopened).

    - An open alert whose claim no longer holds, `clear_minutes` on end: closed (`_close`, watched by the desk's terms
      `t`). ⚠️ OVER WHEN HOME ASSISTANT NO LONGER SAYS SO (villa, 2026-10-10: the Cockpit kept "Entrance door unlocked"
      hours after the door was locked) — a rule that also says "resolved" itself closes it first, or finds it closed
      (resolved_late). A device that does not answer is said once ("cannot_tell"), and once when it answers again with
      its problem still there ("answers_again", owner 2026-12-04, #221).
    - A person's close (a Done, or a close in the Kiosk) whose wait is over, read again once: still bad, it reopens —
      "…, but … still reads …: still open" — and the desk watches it until it is right; unknown, the people asked are
      told what each device reads, that VESTA cannot check it; right, its watch ends out loud ("confirmed_after_done";
      owner, 2026-10-23: "I expected an update saying the test lock is confirmed OK").
    - An alert closed "Not a problem" still there lasts from now (owner, 2026-11-23, #225: its rule is quiet)."""
    for inc in W.awaiting(store):
        if t is not None and W.rewatch(store, inc, watch_terms(inc, t)):
            # watched without its length (closed before a tick carried it, or the wait edited since): its Kiosk fault
            # learns when it is confirmed (Problems.card confirms_by)
            _faults_follow(out)
    closed, reopened, reads_wait = [], [], False
    for inc, stage in W.to_read(store, now, clear_minutes):
        if reads_wait and stage == W.AWAITING_READ:
            continue
        try:
            there, words, why = still_there(inc, client, now)
        except Exception:  # noqa: BLE001 — Home Assistant not readable now, or the claim not renderable: the next tick
            # a person's close not readable now: it and every one after it wait for the next tick (as they always did)
            reads_wait = reads_wait or stage == W.AWAITING_READ
            continue
        seen: dict = {}

        def out_of(inc=inc, seen=seen):
            # a device asleep between its reports reads its last real state, as still_there read it; out of its bad
            # states since one moment (out_since): the time shown and the close are the same reading
            ents, bad = rule_states(inc)
            seen.update(read_states(client, _pack(), now, ents))
            return out_since(client, ents, seen, bad, now, clear_minutes, pack=_pack())
        look = W.look(store, inc, now, there, clear_minutes, out_of, verdict=why is not None)
        if look.closes_moved:
            # its Kiosk fault says when it closes — "closes at about 14:49 if it stays locked" (owner, 2026-10-21) — or
            # that line goes when it holds again
            _faults_follow(out)
        if look.step == W.SAY_SILENT:
            out["send"] += tell(inc["severity"], "update", incident=inc["id"],
                                **about(inc, say("cannot_tell", words=joined(words))))
        elif look.step == W.ANSWERS:
            out["send"] += tell(inc["severity"], "update", incident=inc["id"],
                                **about(inc, say("answers_again", words=joined(words))))
        elif look.step == W.CLOSES:
            ents = rule_states(inc)[0] if seen else []
            # over, and why when the reading knows (a device no longer in the villa's system, or turned off); else
            # what each device reads now, or "back to normal" — one End: the chats' words and the Cockpit's note
            said = why or (joined([say("is_now", name=(seen[e].get("attributes") or {}).get("friendly_name") or e,
                                       state=seen[e]["state"]) for e in ents if e in seen])
                           if seen else say("back_to_normal"))
            _close(store, store.incident(inc["id"]), now, out, end_of(said), terms=t)
            store.audit("alert-desk", "seen_again", {"incident": inc["id"], "now": str(said)})
            closed.append(inc["id"])
        elif look.who is not None:
            # ⚠️ THE WATCH IS OVER, WHATEVER IT READ (owner, 2026-10-23): the Kiosk fault said "VESTA confirms by …"
            # since the close (Problems.card confirms_by, while check_quiet waits) — the repair now takes that away, or
            # reopens it
            _faults_follow(out)
            who = relabel(look.who)
            now_inc = store.incident(inc["id"])
            if look.step == W.STILL_THERE:
                reopen(store, now_inc, {}, now, inc["severity"],
                       route_for(inc["rule_id"], notes_of(inc).get("blueprint")), out,
                       status=say("still_after_done", who=who, words=joined(words)),
                       notes=W.not_over(store, inc["id"]))
                store.audit("alert-desk", "not_quiet", {"incident": inc["id"], "still": words})
                reopened.append(inc["id"])
            elif look.step == W.UNCHECKED and words:
                out["send"] += tell(now_inc["severity"], "closed", incident=now_inc["id"], mark="unchecked",  # ☑️ not checked
                                    **about(now_inc, watched(say("cannot_check", who=who, words=joined(words)),
                                                             W.minutes(now_inc, read_again=False))))
            elif look.step == W.CONFIRMED:
                out["send"] += tell(now_inc["severity"], "closed", incident=now_inc["id"],
                                    **about(now_inc, watched(say("confirmed_after_done", who=who,
                                                                 after=lasting_in(clear_minutes * 60)),
                                                             W.minutes(now_inc, read_again=False))))
    return closed, reopened


def watch_over(store: Store, now: datetime, out: dict, zone: str | None = None) -> list[int]:
    """Every closed alert whose watch ended (alert_watch.until — the moment its Kiosk fault leaves the Cockpit's Watched list)
    and did not come back (alert_watch.over): every copy of it gets its last word, "Closed on {time}: it did not come back within 1h.", the
    title "(closed)" and it is struck whole (the engine's settle `final`). Once per close (Notes.WATCH_OVER: that
    close's moment); not while a person's close waits to be read again (check_quiet); a watch that ended more than
    alerts.late_close_days ago is left as it is (an alert closed before this existed). "Closed on" says the moment its watch
    ended, in the villa's time (`zone`) — the time its Cockpit card said "VESTA confirms by" — never the look that
    noticed it, up to a tick later. Returns their ids.

    ⚠️ "WATCH 1H." WAS THE LAST THING SAID (owner, 2026-10-25): the watch ended and nothing told it — the card read
    "(closed)" from the moment it cleared, while it could still come back as the same alert."""
    told = []
    for inc, how in W.watches_over(store, now):
        if how == W.CAME_BACK_AS_NEW:
            # ⚠️ IT DID COME BACK (architecture review, 2026-10-26): the villa silent again 40 minutes after #1 closed
            # was #2, and #1 then read "it did not come back within 4h". A close that cannot come back keeps no watch
            # now (alert_watch.close); one an older desk watched ends without that false word
            store.audit("alert-desk", "watch_over", {"incident": inc["id"], "came_back_as_new": True})
            continue
        until = W.until(inc)
        # a close that holds while the problem lasts (Not a problem) is never watched (alert_watch.close): never here
        said = say("watch_over", time=moment_label(until, zone) if zone else "{time}",
                   watch=lasting_in(W.minutes(inc) * 60))
        out.setdefault("settle", []).append(R.settle(inc["id"], str(said), note_in=said.langs, final=True))
        store.audit("alert-desk", "watch_over", {"incident": inc["id"]})
        told.append(inc["id"])
    return told


def _faults_follow(out: dict) -> None:
    """The Kiosk faults are brought up to date after this tick (the engine's repair): once, however many asked."""
    if R.faults_changed() not in out["actions"]:
        out["actions"].append(R.faults_changed())


def rule_gone(store: Store, now: datetime, client, clear_minutes: float, out: dict) -> list[int]:
    """Every open incident whose rule — an automation of the villa — the villa's system says it no longer has (its
    entity ID changed, or it was deleted), `clear_minutes` on end: closed, saying why. Returns their ids.

    ⚠️ AN ALERT NOBODY COULD CLOSE (owner, 2026-10-18): the laundry rule's entity ID changed while its alert #41 was
    open; its next alert came under the new ID as #55 — the same door, two faults, and the Cockpit's Close closes a
    device's faults together. An incident is its rule's: a rule that is gone can never clear it. Only the villa's own
    "not found" counts (client.not_found): a read that fails is not a rule deleted."""
    rules = [i for i in store.incidents(open_only=True) if str(i.get("rule_id") or "").startswith("automation.")]
    if not rules:
        return []
    try:
        gone = client.not_found(sorted({i["rule_id"] for i in rules}))
    except Exception:  # noqa: BLE001 — the villa's system not readable now: the next tick
        return []
    closed = []
    renamed: dict[str, str | None] | None = None
    for inc in rules:
        p = notes_of(inc)
        if inc["rule_id"] in gone and p.get("rule_uid"):
            # ⚠️ RENAMED IS NOT GONE (one problem one card #1): a rule that sends its permanent number is looked for by
            # it; found under a new entity id, its alert carries on under that name. Not readable: nothing is closed
            if renamed is None:
                renamed = _automations_by_uid(client)
            now_named = (renamed or {}).get(str(p["rule_uid"])) if renamed is not None else None
            if renamed is None or renamed == {} or now_named:
                if now_named:
                    store.update_incident(inc["id"], rule_id=now_named)
                store.note(inc["id"], drop=("rule_gone_since",))
                continue
        if inc["rule_id"] not in gone:
            if p.get("rule_gone_since"):
                store.note(inc["id"], drop=("rule_gone_since",))       # back (a restart read it too early): still its
            continue
        since = p.get("rule_gone_since")
        if not since:
            store.note(inc["id"], {"rule_gone_since": now.isoformat()})
            continue
        if now - datetime.fromisoformat(since) < timedelta(minutes=clear_minutes):
            continue
        _close(store, store.incident(inc["id"]), now, out, end_of(say("rule_gone")))
        store.audit("alert-desk", "rule_gone", {"incident": inc["id"], "rule": inc["rule_id"]})
        closed.append(inc["id"])
    return closed


def _automations_by_uid(client) -> dict[str, str] | None:
    """{an automation's own id: its entity id now}, read from the villa's system; None when it cannot be read (then
    no rule counts as gone by its number)."""
    try:
        ids = [e for e in client.all_entity_ids() if e.startswith("automation.")]
        return {str(a["attributes"]["id"]): e for e, a in (client.states(ids) or {}).items()
                if (a.get("attributes") or {}).get("id") is not None}
    except Exception:  # noqa: BLE001 — not readable now (or a client that cannot list): the next tick
        return None


def restated(store: Store, ev: dict, now: datetime) -> dict:
    """The rule restated what it claims now (it was saved, reloaded, or the villa's system started): its open alert is
    judged from now by that claim (seen_again), at that priority. Nothing is sent to anyone, unless it was saved at a
    higher priority: ⚠️ WORSE RINGS HERE TOO (review, 2026-12-31: a P2 saved as a P1 is escalated to nobody, a P1 having
    reached the owner from the start; this one had not), as when the rule alerts again higher (raised).

    ⚠️ AN ALERT JUDGED BY A LIMIT THAT IS GONE (owner, 2026-10-17, #45): the mains overload rule went from 4000 to
    6200 W while its alert was open; the save cancelled the rule's run, so no all-clear ever came, and the desk kept
    reading the alert against 4000 W with 6000 W on the phase — it could never close, and a Done would reopen it."""
    out = {"send": [], "actions": [], "incident_id": None, "decision": "restated_nothing_open"}
    h = W.hear(store, ev, now)                       # its open alert judged by what it claims now (alert_watch.hear)
    if h.verdict != W.OPEN:
        return out
    cur, p = h.incident, h.notes
    out["incident_id"], out["decision"] = cur["id"], "restated"
    route = route_for(ev["rule_id"], ev.get("blueprint"))
    sev = priority(ev, route)
    # ⚠️ SAVED AT A LOWER PRIORITY, STILL CHASED (owner, 2026-10-19: "is it possible to lower a priority?"): the rule
    # saved with P3 changed the number only; the FM was still reminded until the rule alerted again
    _reprioritised(store, cur, p, sev, now, route, out)
    now_is = dict(store.incident(cur["id"]))
    if worse(cur["severity"], sev) and now_is["state"] in (*Incident.CHASED, Incident.TAKEN) and cause_id(now_is) is None:
        raised(store, now_is, now, route, out)
        out.pop("ha_messages", None)                 # the rule sent no message of its own to take over
    store.audit("alert-desk", "restated", {"incident": cur["id"], "priority": sev})
    return out


def abandoned(store: Store, ev: dict, now: datetime, params: VillaParams | None = None) -> dict:
    """The rule stopped watching. Still true: the owner hears it, and the desk reads it again from now on (seen_again).
    Back to normal just as it gave up (its `still_true` false): the incident is over.

    ⚠️ "STOPPED WATCHING" IS NOT "STILL NOT CLEAR" (architecture review 22): the rule's own message said "cleared just
    inside the limit — back to normal now", and the desk told the owner "Still not clear" with Done / Need help."""
    out = {"send": [], "actions": [], "incident_id": None, "decision": "abandoned_unknown"}
    h = W.hear(store, ev, now)
    inc = h.incident if h.verdict in (W.CLEARS, W.GIVES_UP) else None
    if not inc:
        # ⚠️ ALREADY CLOSED BY A PERSON, STILL ITS MESSAGE (owner, 2026-11-04, #117: "Not a problem" pressed at 15:11,
        # then the rule's own "Still not clear after 30min: no longer tracking this incident" at 15:34, a message with no
        # number and no priority): the rule gave up on a run a person had already closed. Its message becomes the
        # incident's: said after its close on its card, never a second, nameless alert (owner, 2026-12-12, #308's rule)
        late = _closed_already(store, h)
        if late:
            _after_close(late, ev, out, "abandoned_late", R.GAVE_UP, _gave_up(ev))
        return out
    out["incident_id"] = inc["id"]
    if h.verdict == W.CLEARS:
        cleared = _close(store, inc, now, out, end_of(say("stopped_watching")), terms=terms(params))
        out["decision"] = "abandoned_cleared"
        # ⚠️ ITS OWN MESSAGE SAYS THE SAME END (architecture review 23): taken over with the rule's "🔶 no longer
        # tracked" as its status, Home Assistant's "✅ cleared just inside the limit" became an orange warning
        out["ha_messages"] = [R.ha_message(inc["id"], context=ev.get("_context_id"), stage="closed", **about(inc, cleared))]
        return out
    # still there, noted (alert_watch.hear: the desk judges it from now on): the owner takes it
    store.update_incident(inc["id"], state=Incident.ESCALATED, escalated_at=now.isoformat(),
                          assignee=CHASE["escalates_to"])
    out["decision"] = "abandoned"
    # who watches it now: the rule stopped, the desk did not (seen_again)
    # ⚠️ SHORT, IN THE READER'S WORDS (owner, 2026-10-15: "I don't understand this latest update"): "when the alert
    # stopped watching it", "VESTA keeps watching it and closes it once it is right" — two sentences about the machinery.
    # The words are the owner's own (2026-10-15)
    # ⚠️ NOT A SECOND ESCALATION (owner, 2026-10-17, #45: "Escalation sent 10:09 to Owner", then "Escalation sent 10:24
    # to Owner"): the rule giving up is a still-there notice, sent where an escalation goes. Its line says its own time
    # ("Still-there alert sent 17/10/2026 10:24 to Owner — Still not fixed …"), so the words no longer repeat it
    said = about(inc, say("still_not_fixed", done=label_in("done", "Done")))
    out["ha_messages"] = [R.ha_message(inc["id"], context=ev.get("_context_id"), stage="still", **said)]
    escalate(inc["id"], inc["severity"], out, said, stage="still")
    return out


# ------------------------------------------------------------------------------------------------- one visit, one story
# ⚠️ ONE VISIT, ONE STORY (owner, 2026-11-06, #125-P1 and #126-P1): the parking camera at 18:20, four cameras, the
# entrance lock opened at the lock and the living room within two minutes at 18:35 were one person, and VESTA told them
# as two alerts, three identical "Still-there alert sent" lines and a "Cleared" in between. The villa's automation now
# groups them itself (its visit record, the event's `visit`): its first step is phase "opened", every later one phase
# "step", its end "resolved" once nothing more came. The desk tells the visit as ONE alert: one line per kind of step
# (visit_lines), the card updated in place, sent again — so the phones ring — only for a step stronger than every one
# before it, and the villa told what VESTA did (tell_villa), through the script its event names.

#: The incident's note holding the villa's visit as its latest event told it (its record, script, steps, photos, cards).
VISIT = Notes.VISIT
#: The visit's story lines as last told ({key: English}): only a line that changed is told again (result.seen).
VISIT_LINES = "visit_lines"
#: What the desk has seen of the visit, line by line (visit_fold): its story never rebuilt from the villa's capped list.
VISIT_FOLD = "visit_fold"
#: The visit's siren request already asked: never twice in one visit.
VISIT_SIREN = "visit_siren"
#: A press the villa recorded while VESTA was away, already applied (its moment).
VISIT_ANSWER = "visit_answer"
#: The kinds of a visit's step the villa derives (lock, door, inside, motion, a room camera's person, a room's sound)
#: and a lock locked again (relock).
LOCK, DOOR, INSIDE, MOTION, RELOCK, PERSON, NOISE = "lock", "door", "inside", "motion", "relock", "person", "noise"
#: ⚠️ A SOUND NEVER OPENS A VISIT (owner, 2026-11-06): a room's sound sensor, which the villa counts as indoor activity,
#: adds its line to a visit already open and is never a reason for one — nor a source the siren counts. The villa
#: never opens a visit on it; a visit this desk first hears of with nothing but sounds is no alert here either.
#: Kinds that are no reason for an alert or a siren of their own:
NOT_A_REASON = (RELOCK, NOISE)


#: The latest step the villa told itself while it held the visit (its record's `seq` when VESTA took it over from the
#: villa): VESTA never rings one of those again (villa_told).
VISIT_VILLA_SEQ = "visit_villa_seq"


def visit_of(ev) -> dict:
    """The villa's visit an event or an incident's notes carry ({} for none), as it stands with the villa's record as
    the engine read it (visit_state.seen: the one decision of where a visit stands)."""
    return VS.seen((ev or {}).get(VISIT))


def villa_told(store: Store, iid: int, ev) -> int:
    """The latest step the villa told itself while it held incident `iid`'s visit, noted when the record NOW says the
    villa holds it (its `seq` then: the villa rings a step joined while it holds the visit, and at its takeback the
    strongest one VESTA had not taken) — never lowered. ⚠️ THE RECORD READ NOW, NOT THE OWNER (owner's drill #132):
    VESTA restarted while the villa held a visit took in the opening it missed and took the villa's card over, so the
    record said VESTA held it when the missed door step came in — VESTA rang the door again in both chats and deleted
    the villa's card, a door the villa had already rung."""
    now = ((ev or {}).get(VISIT) or {}).get("now")
    was = notes_of(store.incident(iid)).get(VISIT_VILLA_SEQ) or 0
    if isinstance(now, dict) and now.get("owner") == "villa" and str(now.get("seq", "")).isdigit() \
            and int(now["seq"]) > int(was):
        store.note(iid, {VISIT_VILLA_SEQ: int(now["seq"])})
        return int(now["seq"])
    return int(was)


def visit_steps(v: dict) -> list[dict]:
    """The visit's steps, oldest first: its list, and the step this event is about when the list (capped by the villa)
    no longer holds it."""
    steps = {int(s["seq"]): s for s in v.get("steps") or [] if isinstance(s, dict) and str(s.get("seq", "")).isdigit()}
    st = v.get("step")
    if isinstance(st, dict) and str(st.get("seq", "")).isdigit():
        steps.setdefault(int(st["seq"]), st)
    return [s for _n, s in sorted(steps.items()) if moment(s.get("at"))]


def _place(s: dict) -> str:
    """Where a step was seen, as the villa names it: its device's name, else its room."""
    return str(s.get("name") or s.get("area") or s.get("entity_id") or "")


def _span(first: datetime, last: datetime, zone: str) -> str:
    """"23:58–00:03" as a Status line carries it: each end its whole moment, shortened by the alert's day when the card
    is drawn (timeutil.status_moments: "13/12 23:58–14/12 00:03" under a card of 12/12). ⚠️ ONE RULE, PAST MIDNIGHT TOO
    (owner, 2026-11-07; architecture review 2026-12-14): a bare clock never said which day."""
    a, b = moment_label(first, zone), moment_label(last, zone)
    return a if a == b else f"{a}–{b}"


def _step_kept(s: dict) -> dict:
    """What a story line keeps of the step that began it: what its words name."""
    return {k: s[k] for k in ("entity_id", "name", "area", "how", "stage") if s.get(k) is not None}


def visit_fold(v: dict, kept: dict | None = None, legacy: bool = False) -> dict:
    """What the desk has seen of the visit (the incident's note VISIT_FOLD), `kept` brought up to this event: every step
    after the last one folded (`upto`) added to its line, each line's first and latest moment kept; `kinds`, each kind
    of step and the first step of it seen (stronger). `legacy`: an incident whose lines were told before this record
    existed, its lines keyed as they were then (a pass by its first step's number, the first room "inside").

    ⚠️ THE STORY IS THE DESK'S, NOT THE VILLA'S CAPPED LIST (owner, 2026-11-20, #199): the villa keeps a visit's first
    step and its last 39; rebuilt from that list at each step, a pass came back under a new key once its first step
    dropped out, the plain "inside" line moved to another sensor, the lines' order followed a first moment that moved,
    and the 17:20 lock, gone from the list, let a 17:52 lock ring again as a "new, stronger" step."""
    gap = timedelta(minutes=float(RULES["siren"]["window_min"]))
    f = json.loads(json.dumps(kept)) if isinstance(kept, dict) and isinstance(kept.get("lines"), dict) else {}
    f.setdefault("upto", 0)
    lines, kinds, locks = f.setdefault("lines", {}), f.setdefault("kinds", {}), f.setdefault("locks", {})
    for s in visit_steps(v):
        seq = int(s["seq"])
        if seq <= int(f["upto"] or 0):
            continue
        at, kind, eid = moment(s["at"]), str(s.get("kind") or MOTION), str(s.get("entity_id") or "")
        iso = at.isoformat()
        kinds.setdefault(kind, seq)
        if kind == MOTION:
            cur = lines.get(f.get("pass") or "")
            if cur is None or at - moment(cur["last"]) > gap:
                key = f"seen:{seq}" if legacy else f"seen:{_place(s)}@{iso}"
                cur = lines[key] = {"kind": MOTION, "places": [], "first": iso, "last": iso}
                f["pass"] = key
            if not cur["places"] or cur["places"][-1] != _place(s):
                cur["places"].append(_place(s))
            cur["last"] = iso
        elif kind == LOCK:
            # the same lock opened again once locked again (or after the siren's window): a line of its own, the
            # earlier one kept as it was
            ln = lines.get(locks.get(eid) or "")
            if ln is None or ln.get("again") or at - moment(ln["last"]) > gap:
                key = f"lock:{eid}" if f"lock:{eid}" not in lines else f"lock:{eid}@{iso}"
                lines[key] = {"kind": LOCK, "s": _step_kept(s), "first": iso, "last": iso}
                locks[eid] = key
        elif kind == RELOCK and locks.get(eid) in lines:
            lines[locks[eid]]["again"] = iso
            lines[locks[eid]]["last"] = iso
        elif kind == DOOR and str(s.get("how") or "").partition(":")[2].strip() and str(s["how"]).startswith("card:"):
            # each card holder who came in is a line of their own (owner, 2026-12-16), even through a door already
            # opened in this visit (the inside button first, a card later)
            key = f"door:{eid}:{str(s['how'])[5:].strip()}"
            if key not in lines:
                lines[key] = {"kind": DOOR, "s": _step_kept(s), "first": iso, "last": iso}
        elif kind == DOOR and f"door:{eid}" not in lines:
            lines[f"door:{eid}"] = {"kind": DOOR, "s": _step_kept(s), "first": iso, "last": iso}
        elif kind in (INSIDE, PERSON, NOISE):
            # ⚠️ THE SAME PLACE AGAIN IS ITS LINE, ITS SPAN WIDENED (owner, 2026-11-07, real visit #148: the living room
            # at 11:24 and again at 11:28 read "Someone is inside (Living Room) at 11:24", its second moment lost, and a
            # third room's never said), as the cameras' "Seen at …, 11:24–11:28"
            key = next((k for k, x in lines.items() if x.get("kind") == kind and x["s"].get("entity_id") == eid), None)
            if key is None:
                key = "inside" if legacy and kind == INSIDE and not any(k.startswith("inside") for k in lines) \
                    else f"{kind}:{eid}"
                lines[key] = {"kind": kind, "s": _step_kept(s), "first": iso, "last": iso}
            if at > moment(lines[key]["last"]):
                lines[key]["last"] = iso
        f["upto"] = seq
    return f


def card_holder(s: dict) -> str:
    """Whose card opened a door step (its how "card:<name>", set by the presence guard), as the villa's system names
    them, its first letter a capital; "" for a step opened otherwise."""
    how = str((s or {}).get("how") or "")
    who = how.partition(":")[2].strip() if how.startswith("card:") else ""
    return who[:1].upper() + who[1:]


def _villa_title(key: str, label: str) -> str | None:
    """The {placeholder} of words.yaml entry `key`'s English, as the villa wrote it in `label` — None when `label` is
    not that title (the villa writes its titles from the same English: vesta_shared package_visit_words)."""
    head, sep, tail = str(WORDS[key]["en"]).partition("{")
    tail = tail.partition("}")[2]
    if sep and label.startswith(head) and label.endswith(tail) and len(label) > len(head) + len(tail):
        return label[len(head):len(label) - len(tail)]
    return None


def opener(s: dict) -> str:
    """Who a door or lock step names as having opened it: its card's holder ("card:<name>"), or who opened the lock from
    the app ("app:<name>"), the first letter a capital; "" when it names nobody."""
    kind, _, who = str((s or {}).get("how") or "").partition(":")
    who = who.strip() if kind in ("card", "app") else ""
    return who[:1].upper() + who[1:]


def door_said(name: str) -> str:
    """A door's or lock's name as "the … door" says it: "Outdoor entrance Lock" → "Outdoor entrance", "Garden Door" →
    "Garden" — the words at its end that only say what the device is, dropped."""
    return re.sub(r"(?i)(\s+(lock|door|doorbell|contact|sensor))+$", "", name.strip())


def visit_title(v: dict, label: str, fold: dict, zone: str) -> str:
    """The visit's alert words: once a lock or a door is its strongest step, who opened which door and when — the last
    lock or door of the visit (`fold`: visit_fold), at or before that step, whose opener is known (opener: a card, the
    app), its own door and moment; none known, "Someone" and the strongest step's own. ⚠️ NEVER ONE WHO CAME LATER: a
    card used after a lock nobody is known to have opened would hide that opening. Any other visit, the villa's title
    (`label`). The villa writes the same title itself while VESTA is away (critical_presence_guard's vz_label).

    ⚠️ WHO CAME IN STAYS IN THE TITLE (owner, 2026-12-27, #369: the gate opened by card at 09:17 named its holder, the
    front door's lock at 09:24 took the title and the name was gone). A card is said to have opened its own door only,
    never the lock opened after it: that lock does not say who."""
    top = v.get("strongest") or v.get("step") or {}
    if str(top.get("kind") or "") not in (LOCK, DOOR) or not label:
        return label
    known = [ln for ln in (fold.get("lines") or {}).values() if ln.get("kind") in (LOCK, DOOR) and opener(ln["s"])
             and moment_key(ln["first"]) <= moment_key(top.get("at"))]
    came = max(known, key=lambda ln: moment_key(ln["first"]), default=None)
    step, at = (came["s"], came["first"]) if came else (top, top.get("at"))
    t = villa_time(at, zone)
    if t is None:
        return label
    said = say("visit_title_opened_waiting" if step.get("stage") == "waiting" else "visit_title_opened",
               who=(opener(step) if came else "") or say("visit_title_someone"), door=door_said(_place(step)), time=f"{t:%H:%M}")
    return str(say("visit_drill", title=said) if _villa_title("visit_drill", label) is not None else said)


def visit_lines(v: dict, zone: str, fold: dict | None = None) -> list[tuple[str, Said, str, str]]:
    """The visit's story, one line per kind of step, in the order they began: (key, words, its latest moment, the
    moment it began — where it stands among the Status lines: owner's drill #129, its lines out of time order).
    `fold`: what the desk kept of the visit (visit_fold); none, read from this event's steps alone.

    - the cameras seen in a row, one line per pass ("Seen at Parking → Entrance Left, 18:34–18:35"): a pass ends when
      no camera saw anything for the siren's window (rules.yaml siren.window_min — what the siren counts together),
      whatever lock or door came between;
    - each lock opened, how ("at the lock", "from the app (<user>)") and when it was locked again;
    - each door opened; someone inside, the room and when they went in; a person a room's camera saw, the room and
      when; a room's sound, the room and when it was first heard (never "someone is inside")."""
    gap = timedelta(minutes=float(RULES["siren"]["window_min"]))
    fold = fold if fold is not None else visit_fold(v)
    lines = {k: {**ln, "first": moment(ln["first"]), "last": moment(ln["last"]), "again": moment(ln.get("again"))}
             for k, ln in fold["lines"].items()}
    # ⚠️ THE DETECTION THAT OPENED THE VISIT IS SEEN TOO (owner, 2026-11-07, drill #135: "Seen at Test motion, 05:13"
    # while the villa opened the visit at its second detection, 05:14): the villa keeps one step per device in a row, so
    # the opening's own moment (`opened_at`) ends the pass it falls in when no step says it
    opened = moment(v.get("opened_at"))
    for cur in sorted((ln for ln in lines.values() if ln["kind"] == MOTION), key=lambda ln: moment_key(ln["first"])):
        if opened is not None and cur["first"] <= opened and cur["last"] < opened <= cur["last"] + gap:
            cur["last"] = opened
            break
    out = []
    # in the order they began, by the moment each line kept (never one the villa's list has since dropped)
    for key, ln in sorted(lines.items(), key=lambda kv: kv[1]["first"]):
        hm = lambda t: moment_label(t, zone)   # noqa: E731 — whole, shortened when drawn (_span)
        if ln["kind"] == MOTION:
            said = say("visit_seen", places=" → ".join(ln["places"]), span=_span(ln["first"], ln["last"], zone))
        elif ln["kind"] == LOCK:
            s, how = ln["s"], str(ln["s"].get("how") or "")
            who = how.partition(":")[2].strip()
            said = say("visit_lock_here", name=_place(s), time=hm(ln["first"])) if how == "lock" else \
                say("visit_lock_app", name=_place(s), who=who, time=hm(ln["first"])) if how.startswith("app") and who \
                else say("visit_lock_app_plain", name=_place(s), time=hm(ln["first"])) if how.startswith("app") \
                else say("visit_opened", name=_place(s), time=hm(ln["first"]))
            if ln.get("again"):
                said = joined([said, say("visit_locked_again", time=hm(ln["again"]))], "")
        elif ln["kind"] == DOOR:
            # ⚠️ WHOSE CARD (owner, 2026-12-16: "Card6 entered the villa at 18:21"): the gate opened with a card while the
            # villa is empty names its holder, as the villa's system names them (the step's how "card:<name>", set by
            # the presence guard), its first letter a capital
            who = card_holder(ln["s"])
            said = say("visit_door_card", who=who, time=hm(ln["first"])) if who else \
                say("visit_opened", name=_place(ln["s"]), time=hm(ln["first"]))
        elif ln["kind"] == PERSON:
            said = say("visit_person", room=str(ln["s"].get("area") or _place(ln["s"])),
                       time=_span(ln["first"], ln["last"], zone))
        elif ln["kind"] == NOISE:
            said = say("visit_noise", room=str(ln["s"].get("area") or _place(ln["s"])),
                       time=_span(ln["first"], ln["last"], zone))
        else:
            said = say("visit_inside", room=str(ln["s"].get("area") or _place(ln["s"])),
                       time=_span(ln["first"], ln["last"], zone))
        out.append((key, said, ln["last"].isoformat(), ln["first"].isoformat()))
    return out


def visit_story(store: Store, iid: int, v: dict, zone: str) -> list[tuple[str, Said, str, str]]:
    """Incident `iid`'s visit story (visit_lines) from what the desk kept of it (VISIT_FOLD), brought up to this event
    and kept. An incident told before that record existed starts it from this event's steps, its lines keyed as
    they were (`legacy`)."""
    notes = notes_of(store.incident(iid))
    fold = visit_fold(v, notes.get(VISIT_FOLD), legacy=VISIT_FOLD not in notes and bool(notes.get(VISIT_LINES)))
    store.note(iid, {VISIT_FOLD: fold})
    return visit_lines(v, zone, fold)


def _part_of_day(t: datetime) -> str:
    """The words.yaml entry of the part of the day `t` (the villa's time) is in: the latest whose `starts_at_hour` it
    is past, wrapping round midnight."""
    parts = sorted(((int(WORDS[k]["starts_at_hour"]), k) for k in WORDS
                    if k.startswith("same_time_") and str(WORDS[k].get("starts_at_hour", "")).isdigit()))
    found = [k for h, k in parts if t.hour >= h]
    return found[-1] if found else parts[-1][1]


def same_time(store: Store, inc: dict, opened: datetime, params: VillaParams | None, zone: str) -> Said | None:
    """"Same time as the last 4 evenings (18:18–18:33)": the same automation alerted at about this time of day
    (behaviour.same_time_minutes either side) on at least behaviour.same_time_days earlier days of the last
    problems.again_days days — counted from every run of every alert it raised (problems.incident_runs' runs); None
    when it did not."""
    b = _params(params).behaviour
    near, need = timedelta(minutes=b("same_time_minutes")), int(b("same_time_days"))
    uid, rule = str(notes_of(inc).get("rule_uid") or ""), inc["rule_id"]
    me = villa_time(opened.isoformat(), zone)
    days: dict = {}
    for other in store.incidents(open_only=False):
        if other["id"] == inc["id"] or not (other["rule_id"] == rule or (uid and str(other["key"]).startswith(f"rule:{uid}|"))):
            continue
        for at in [o["opened_at"] for o in json.loads(other.get("occurrences") or "[]")] + \
                [other.get("reopened_at") or other["opened_at"]]:
            t = villa_time(at, zone)
            if not t or not (timedelta(0) < me - t <= timedelta(days=again_days())) or t.date() == me.date():
                continue
            gap = abs((t.hour * 60 + t.minute) - (me.hour * 60 + me.minute))
            if timedelta(minutes=min(gap, 1440 - gap)) <= near:
                days.setdefault(t.date(), t)
    if len(days) < need:
        return None
    times = sorted([f"{t:%H:%M}" for t in days.values()] + [f"{me:%H:%M}"])
    return say(_part_of_day(me), n=len(days) + 1, span=f"{times[0]}–{times[-1]}" if times[0] != times[-1] else times[0])


def _cards(v: dict) -> list[tuple[int, int]]:
    """The visit's card in each chat, as the villa's record names it (role `card`; its replies are not cards)."""
    out = []
    for m in v.get("messages") or []:
        if isinstance(m, dict) and (m.get("role") or "card") == "card" and str(m.get("chat_id", "")).lstrip("-").isdigit() \
                and str(m.get("message_id", "")).isdigit():
            out.append((int(m["chat_id"]), int(m["message_id"])))
    return out


def stronger(v: dict, fold: dict | None = None) -> bool:
    """Is this event's step stronger than every one before it — the villa's strongest so far, of a kind no earlier step
    had? Then the card is sent again and rings: an edit makes no sound, and a break-in is never folded quietly.
    `fold`: what the desk kept of the visit before this event (visit_fold): a kind it saw earlier counts too, whether or
    not the villa's capped list still holds that step (owner, 2026-11-20, #199: a lock at 17:20, another at 17:52)."""
    st, top = v.get("step") or {}, v.get("strongest") or {}
    if not st or not top or st.get("kind") != top.get("kind") or st.get("entity_id") != top.get("entity_id"):
        return False
    seq = int(st.get("seq") or 0)
    first = ((fold or {}).get("kinds") or {}).get(str(st.get("kind")))
    if first is not None and int(first) < seq:
        return False
    return not any(s.get("kind") == st.get("kind") for s in visit_steps(v) if int(s["seq"]) < seq)


def visit_quiet(v: dict) -> Said | str:
    """Why a visit ended, after "Cleared on …:": no further signal for its window (closes_at - last_at), or nothing
    more when the villa did not say."""
    a, b = moment((v or {}).get("last_at")), moment((v or {}).get("closes_at"))
    return say("visit_ended", quiet=lasting_in((b - a).total_seconds())) if a and b and b > a else ""


def visit_told(inc: dict | None, out: dict, **fields) -> None:
    """The villa told what VESTA did with incident `inc`'s visit (result.tell_villa), through the script its event
    named — nothing for an incident that is no visit, or a visit whose villa names no script."""
    v = notes_of(inc).get(VISIT) if inc else None
    if not isinstance(v, dict) or not str(v.get("tell_script") or "").startswith("script."):
        return
    data = {"record": v.get("record"), "visit": notes_of(inc).get("ha_incident"), "owner": "vesta", "number": inc["id"],
            **fields}
    out.setdefault("actions", []).append(R.tell_villa(inc["id"], v["tell_script"], data))


def visit_replies_gone(inc: dict, out: dict) -> None:
    """Incident `inc`'s visit is over: the villa's replies still under its cards go (result.clear_replies), the one card
    tells it all. ⚠️ AT ITS CLOSE TOO (owner, 2026-12-23, #348): they went only at the visit's next step, so "No answer
    after 15min. … Was this visit expected?", sent after its last one, stayed under the closed alert. A visit that ended
    while VESTA was away keeps the villa's messages: they are its only ones."""
    v = notes_of(inc).get(VISIT)
    if isinstance(v, dict) and not VS.away(notes_of(inc)) and v.get("record") and str(v.get("tell_script") or "").startswith("script."):
        out.setdefault("actions", []).append(
            R.clear_replies(inc["id"], v["tell_script"], v["record"], str(notes_of(inc).get("ha_incident") or "")))


def visit_answered(inc: dict | None, option: str, by: str, out: dict, now: datetime | None = None) -> None:
    """A person closed incident `inc` (Done, Not a problem — on Telegram, the tablet or the Cockpit): its visit ends
    on the villa at once, so a later signal is a new visit (the villa's record closes on `answered`)."""
    if inc and notes_of(inc).get(VISIT):
        visit_told(inc, out, answered={"option": option, "by": by,
                                       "at": (now or datetime.now(timezone.utc)).isoformat(), "where": "vesta"})
        visit_replies_gone(inc, out)


def visit_reminder(asked: Said, p: dict, zone: str | None) -> Said:
    """A visit's reminder: `asked` ("No answer after 15min"), what changed since its first alert — its latest step of
    a kind its first step was not — and the question."""
    steps = visit_steps(p.get(VISIT) or {})
    first = str(steps[0].get("kind")) if steps else MOTION
    changed = [s for s in steps if str(s.get("kind")) not in (first, RELOCK)]
    parts = [Said(f"{asked}{SW.stop('en')}", {k: f"{t}{SW.stop(k)}" for k, t in asked.langs.items()})]
    if changed:
        s = changed[-1]
        hm = moment_label(moment(s["at"]), zone or "UTC")
        parts.append(say(f"visit_changed_{s.get('kind')}", name=_place(s), place=_place(s),
                         room=str(s.get("area") or _place(s)), time=hm))
    parts.append(say("visit_expected"))
    return joined(parts, " ")


def visit_siren(store: Store, iid: int, v: dict, ev: dict) -> dict | None:
    """The siren's gate for a visit: armed by `min_signals` DISTINCT sources among the visit's steps within the siren's
    `window_min` of its latest, while the villa reads empty (or no known phone is home with movement indoors) — once
    per visit. ⚠️ ONE VISIT IS ONE INCIDENT: the gate counted open intrusion incidents, which one visit can never be.
    Its question goes as a reply to the visit's card (siren.Request), the cameras that showed nothing lately snapped
    into the visit's sheet, and its outcome is a line of the visit's story. Still only ASKED, of the owner."""
    if notes_of(store.incident(iid)).get(VISIT_SIREN) or v.get("drill") is True:
        return None                                   # once per visit; a drill (the villa's Drill input) never asks
    cfg = RULES["siren"]
    steps = [s for s in visit_steps(v) if s.get("kind") not in NOT_A_REASON]
    if not steps:
        return None
    since = max(moment(s["at"]) for s in steps) - timedelta(minutes=cfg["window_min"])
    recent = [s for s in steps if moment(s["at"]) >= since]
    signals = {str(s.get("entity_id")) for s in recent}
    mode = (ev.get("occupancy") or UNKNOWN).lower()
    armed = len(signals) >= cfg["min_signals"] and mode in ASKED_WHILE
    if not armed:
        return R.siren(False, "", ("owner", "fm"), signals=sorted(signals), occupancy=mode,
                       reason="villa not empty" if mode not in ASKED_WHILE else "single signal")
    store.note(iid, {VISIT_SIREN: True})
    names = sorted({_place(s) for s in recent})
    prompt = (f"Intrusion suspected: {len(signals)} independent sensors in {lasting(cfg['window_min'] * 60)} while "
              f"{ASKED_WHILE[mode]}: {', '.join(names)}. Approving sounds the siren for "
              f"{lasting(siren_minutes() * 60)}.")
    # the cameras whose picture the visit lacks for that window: snapped into its sheet before the question
    pictured = {str(ph.get("camera")) for ph in v.get("photos") or [] if isinstance(ph, dict) and moment(ph.get("at"))
                and moment(ph.get("at")) >= since}
    cams = [c for c in cameras_near([{"entity_id": s.get("entity_id"), "payload": "{}"} for s in recent]) if c not in pictured]
    offered = say("visit_siren", role=role_in("owner"), time="{time}")
    # ⚠️ THE QUESTION ON THE ALERT ITSELF (owner, 2026-11-08, visit #154: the card, then a separate "Approval request"
    # replying to it, each ringing): two buttons on the owner's copy of the card, its Status saying it waits
    waiting, sound, no = say("visit_siren_waiting"), say("visit_siren_sound"), say("visit_siren_no")
    return R.siren(True, prompt, ("owner", "fm"), signals=sorted(signals), occupancy=mode, cameras=cams,
                   seen="Look at the camera picture above first.", visit=iid, offered=str(offered),
                   offered_in=offered.langs, waiting=str(waiting), waiting_in=waiting.langs,
                   buttons={"y": {"label": str(sound), "labels": sound.langs}, "n": {"label": str(no), "labels": no.langs}})


def visit_intake(store: Store, ev: dict, now: datetime, params: VillaParams | None, occupancy_reader, zone) -> dict:
    """A visit's step (phase opened or step), with its `visit`: the visit's ONE alert, opened at its first step seen —
    or taken over when VESTA comes back while the villa held it — then told anew at each step."""
    zone = zone or "UTC"
    v, vid = visit_of(ev), str(ev.get("ha_incident") or "")
    rule_id, route = ev["rule_id"], route_for(ev["rule_id"], ev.get("blueprint"))
    sev = priority(ev, route)
    out = {"send": [], "actions": [], "incident_id": None, "decision": None}
    top = v.get("strongest") or v.get("step") or {}
    inc = W.of_run(store, vid)
    # the alert's words: who came in and when once a lock or a door opened (visit_title), from every card the desk has
    # seen of the visit; else the villa's title
    kept = visit_fold(v, notes_of(inc).get(VISIT_FOLD) if inc else None)
    ev = {**ev, "message": visit_title(v, str(ev.get("label") or ""), kept, zone) or ev.get("message"),
          "entity_id": str(top.get("entity_id") or "")}
    late = W.closed_of_run(store, vid, now) if inc is None else None
    # ⚠️ OVER ON THE VILLA BEFORE VESTA HEARD IT (owner's drill, 2026-11-07, #138): VESTA back after the villa closed the
    # visit replayed it, opened #138 again, told the villa (its record rewritten: owner, number, ack, the villa's
    # replies lost) and showed "Cleared at 07:17" for a close at 07:16. Recorded once, closed as the villa closed it;
    # nothing sent, edited or told — the villa's cards are final, a press it applied is never answered again
    seen = VS.transition(v, notes_of(inc) if inc else None, notes_of(late) if late else None)
    away = seen.away
    if seen.kind == VS.LATE:
        # a step of a visit a person already closed (it crossed the villa's close): nothing more to tell — but told as
        # taken, or the villa, waiting for VESTA, takes the visit back and tells it again itself; a visit the villa
        # closed already waits for nothing
        out["decision"] = "visit_closed"
        if seen.tell:
            visit_told(late, out, ack_seq=_seq(v))
        visit_replies_gone(late, out)
        return out
    if route.get("intrusion") and not ev.get("occupancy"):
        ev["occupancy"] = occupancy_reader()
    ring = False
    if inc is None and not [s for s in visit_steps(v) if s.get("kind") not in NOT_A_REASON]:
        # nothing but a room's sound (NOT_A_REASON): no alert — the villa never opens a visit on it
        out["decision"] = "visit_sound_only"
        store.audit("alert-desk", "visit_sound_only", {"rule": rule_id, "visit": vid})
        return out
    if inc is None:
        if not takes_up(sev):
            # not kept for the mode's end (waited): a visit is a moment, over by then; one still going on sends its next step
            out["decision"] = "maintenance_mode"; store.audit("alert-desk", "suppressed_maintenance", ev); return out
        key = alert_keys({**ev, "entity_id": VISIT})[0]
        # opened when the villa sent it, whenever VESTA takes it over (a restart in between: owner's drill #134, its
        # fault's time 04:12 while the villa's alert went at 04:10): the fault's time and every report's
        iid = store.new_incident(key, rule_id, ev["entity_id"], sev, ev, (moment(v.get("opened_at")) or now).isoformat())
        carry_to(store, iid, sev, ev)
        W.carry(store, iid, W.terms(0, 0))                 # a visit is never watched after its close
        _ladder(store, iid, ev, now, sev, route, out)
        villa_told(store, iid, ev)                    # taken over from the villa: the steps it told, never rung again
        if away:
            # its fault made (its task); no one chased (tick): the villa asked and reminded already, its close follows
            # ⚠️ CLOSED AT THIS FIRST EVENT (owner's drills, 2026-11-07, #141, #143): closed only at the next replayed
            # event, ~18s later, its fault and the tablet showed it open, "#n-P1 (new)", while the villa's record said
            # closed already. Its fault is made closed (Notes.FAULT_CLOSED), its card closed: never shown open
            store.note(iid, VS.away_notes())
        inc = store.incident(iid)
        out["decision"] = "visit_away" if away else "new"
        lines = visit_story(store, iid, v, zone)
        told = same_time(store, inc, moment(v.get("opened_at")) or now, params, zone)
        if told:
            lines.append(("same_time", told, now.isoformat(), None))
        text = details(ev, rule_id)
        # its card in each chat is the one the villa sent (its record names it), taken over in place: its number,
        # heading and buttons; a chat with none gets VESTA's own
        # "Alert sent" when the villa sent it, whenever VESTA takes it over (a restart in between: owner's drill #129)
        sent = (moment(v.get("opened_at")) or now).isoformat()
        out["ha_messages"] = [R.ha_message(iid, text, ev.get("_context_id"), stage="new",
                                           messages=[] if away else _cards(v),
                                           takes=[f"{VISIT}:{vid}"], at=sent, alone=away)]
        if not away:
            out["send"] += [{**m, "at": sent} for m in tell(sev, "new", incident=iid, ladder=route.get("ladder", True),
                                                            text=text)]
    else:
        iid = inc["id"]
        store.touch_incident(iid, now.isoformat())
        out["decision"] = "visit_step"
        # the villa rang itself while it holds the visit, and every step it told while it held it (villa_told)
        held = villa_told(store, iid, ev)
        ring = stronger(v, notes_of(inc).get(VISIT_FOLD)) and v.get("owner") != "villa" and int(_seq(v) or 0) > held \
            and not away
        p = store.note(iid, {k: ev[k] for k in ("message", "label", "entities", "claim", "summary") if ev.get(k) is not None})
        if ev["entity_id"] and ev["entity_id"] != inc["entity_id"]:
            store.update_incident(iid, entity_id=ev["entity_id"])
        inc = store.incident(iid)
        lines = visit_story(store, iid, v, zone)
        if ring:
            out["decision"] = "visit_stronger"
            # said on the step's own line, "…, 18:35: alert sent again (to: Owner & FM)" (notice.resent_into), the
            # card's state "New alert" (message_format.STEPS "stronger": listed); the step itself is the card's title
            # at the step's own moment: the line it is said on is the step's that began then
            rang = (moment((v.get("step") or {}).get("at")) or now).isoformat()
            out["send"] += [{**m, "at": rang} for m in tell(inc["severity"], "stronger", incident=iid,
                                                             ladder=route.get("ladder", True), **about(inc, Said("")))]
        elif not away:
            out["actions"].append(R.redraw(iid, body=details(p, rule_id)))
        # a chat whose card the thread does not hold yet (VESTA was away when the villa sent it): taken over too
        # ⚠️ EVERY STEP'S RUN TAKEN (owner's drills: each visit was also a notification on the tablet, "TEST: Test door
        # opened…"): each step is its own run of the villa's automation, its announcement a record a Kiosk before the
        # visit's key knows only by its run
        out["ha_messages"] = [R.ha_message(iid, details(p, rule_id), ev.get("_context_id"), stage="update",
                                           messages=[] if away else _cards(v), takes=[f"{VISIT}:{vid}"], alone=away)]
    out["incident_id"] = iid
    store.note(iid, {VISIT: v, "ha_incident": vid})
    # only the lines that changed are told (the engine folds each into its line: Notices.observe)
    was = notes_of(store.incident(iid)).get(VISIT_LINES) or {}
    # at most 9: what the sheet's landscape grid holds (sheet.cells), Telegram cropping a taller picture
    shown = int(limit("visit.sheet_tiles", 9, unit="photos", group="text", lo=1, hi=9,
                      says="How many of a visit's photos its Telegram picture shows: the strongest step's, then the latest.",
                      reached="The others are on the alert's card in VESTA; the Status says how many.", told="person"))
    # the visit's photos, in the one order and with the ones the picture shows marked (visit_state.ordered); how many
    # it leaves out is the engine's count, the siren's snapshots with them (result.sheet `more`)
    photos = VS.ordered(VS.photos_of(v), shown)
    ans = v.get("answered") if away and isinstance(v.get("answered"), dict) else None
    if ans and ans.get("option") in BUTTONS and (v.get("closed") or {}).get("why") != "answered":
        # (an answer that closed the visit is said by its close: visit_close)
        # the answer the villa applied, a line of the story ("Not a problem on … (Wayan)"), never answered again
        t = moment(ans.get("at")) or now
        lines.append(("answered", answer_said(ans, moment_label(t, zone), str(ans.get("by") or "") or str(role_said("fm"))),
                      t.isoformat(), t.isoformat()))
    news = [ln for ln in lines if was.get(ln[0]) != str(ln[1])]
    if news:
        _faults_follow(out)                            # the Kiosk fault's story follows at once (tickets.repair)
    out["seen"] = [R.seen(iid, k, str(said), said.langs, at, since=first) for k, said, at, first in news]
    store.note(iid, {VISIT_LINES: {**was, **{k: str(said) for k, said, _at, _first in news}}})
    if photos and not away:
        out["actions"].append(R.sheet(iid, photos, shown, button=say("visit_all_photos"),
                                      more=say("visit_more_photos", n="{n}")))
    if away:
        # the tablet's card carries the villa's photos (its announcement taken); the close is the villa's, at once.
        # ⚠️ NOT ONLY ON ITS "RESOLVED" (owner's drill, 2026-11-07, #140): Done pressed on the villa's card while VESTA
        # was away closes the record with no "resolved" event, only a step carrying its close — #140 stayed open,
        # "monitoring until 08:54", a new alert on the tablet. Closed at the next event naming it, or the next tick
        # (visits_over), once its Kiosk fault exists (this run's repair makes it for the incident just opened: a task
        # closed before it has one never gets one), so it is ONE closed fault — made closed (Notes.FAULT_CLOSED) when
        # this event opened it (owner's drills #141, #143: shown open until the next replayed event)
        if not store.incident(iid).get("closed_at"):
            visit_close(store, store.incident(iid), v, now, params, zone, out)
        store.audit("alert-desk", out["decision"], {"incident": iid, "visit": vid, "rings": False, "closed": True})
        return out
    # a press the villa recorded while VESTA was away: that person's answer, applied once, never asked again
    ans = v.get("answered") if isinstance(v.get("answered"), dict) else None
    if ans and ans.get("option") in BUTTONS and notes_of(store.incident(iid)).get(VISIT_ANSWER) != ans.get("at"):
        store.note(iid, {VISIT_ANSWER: ans.get("at")})
        got = reply(store, iid, str(ans["option"]), "fm", now, params, name=str(ans.get("by") or "") or None)
        for k in ("send", "actions", "settle"):
            out.setdefault(k, []).extend(got.get(k) or [])
    if route.get("intrusion") and not store.incident(iid).get("closed_at"):
        gate = visit_siren(store, iid, v, ev)
        if gate:
            out["siren_gate"] = gate
    # ⚠️ EVERY STEP TOLD AS TAKEN, AN EDIT AS A RING (owner's drill #127: the relock, an edit, was never told; a
    # minute later the villa took the visit back and wrote its own words over VESTA's cards); the villa's replies go,
    # VESTA's one card tells it all (#129)
    visit_told(store.incident(iid), out, ack_seq=_seq(v), drop=VS.replies(v) or None)
    store.audit("alert-desk", out["decision"], {"incident": iid, "visit": vid, "rings": ring})
    return out


def visits_over(store: Store, now: datetime, client, out: dict, params: VillaParams | None, zone: str | None) -> list[int]:
    """Every open visit's incident whose villa record now says the visit ended — closed (its `closed`, or its state), or
    holding a later visit — closed as the villa closed it (visit_close), nothing sent or told. Returns their ids.

    ⚠️ A CLOSE NO EVENT SAID (owner's drill, 2026-11-07, #140): Done pressed on the villa's card while VESTA was away
    closes the record with no "resolved" event, and a visit VESTA heard only the opening of stayed open, "monitoring
    until 08:54", its fault open and the tablet showing it as a new alert."""
    closed = []
    for inc in store.incidents(open_only=True):
        p = notes_of(inc)
        v, vid = p.get(VISIT), str(p.get("ha_incident") or "")
        rec = v.get("record") if isinstance(v, dict) else None
        if not (isinstance(rec, str) and rec.startswith("sensor.") and vid):
            continue
        try:
            row = (client.states([rec]) or {}).get(rec) or {}
        except Exception:  # noqa: BLE001 — the villa not readable now: the next tick
            continue
        # as the event path reads it (visit_state.now_of): over, or a later visit holding the record
        ended = VS.ended_on(v, row, vid)
        if ended is None:
            continue
        store.note(inc["id"], {VISIT: ended})
        visit_close(store, store.incident(inc["id"]), ended, now, params, zone, out)
        store.audit("alert-desk", "visit_over", {"incident": inc["id"], "visit": vid})
        closed.append(inc["id"])
    return closed


def _seq(v: dict):
    """The step this event tells (a press handed over carries none: the visit's latest)."""
    return (v.get("step") or {}).get("seq") or v.get("seq")


def siren_minutes() -> int:
    """How long the siren sounds: policy.yaml's siren_auto_off_min, the one place it is set (owner, 2026-10-01), as the
    engine hands it (VESTA_SIREN_MINUTES: its last good rules, the number it switches the siren off by).

    ⚠️ NEVER READ HERE (architecture review 20, card 1): this read policy.yaml itself, and a typing slip there raised
    after the intrusion was stored, so no card and no Approve / Refuse reached anyone, and the next signal inside the
    cooldown was only counted. Not handed (an engine older than the desk): the rules' own default."""
    from vesta_agent.policy import Policy
    try:
        return int(os.environ["VESTA_SIREN_MINUTES"])
    except (KeyError, ValueError):
        return Policy({}).siren_auto_off_min


def cameras_near(recent: list[dict]) -> list[str]:
    """The cameras that can show where the intrusion signals tripped: every camera the villa's system places in the same
    area as a signal (the knowledge pack). None: no picture.

    ⚠️ NO ALERT NAMES A CAMERA (checked on the villa, 2026-11-06): the `snapshot` an alert could name, and its "Camera
    snapshot" message, were sent by no rule — removed (rule "No half features"); the siren's own pictures stay."""
    out: list[str] = []
    pack = _pack()
    if pack:
        areas = {(pack.row(i["entity_id"]) or {}).get("area") for i in recent} - {None, ""}
        out += sorted(r["entity_id"] for r in pack.rows() if r["entity_id"].startswith("camera.") and r.get("area") in areas)
    return list(dict.fromkeys(out))


def reply(store: Store, iid: int, option: str, sender_role: str, now: datetime, params: VillaParams | None = None,
          name: str | None = None, place: str = mf.ON_TELEGRAM) -> dict:
    """A person's answer to incident `iid` (_reply), its rule told once VESTA has it in hand (quiet_rules: a "Not a
    problem" that holds)."""
    return quiet_rules(store, _reply(store, iid, option, sender_role, now, params, name, place), now)


def _reply(store: Store, iid: int, option: str, sender_role: str, now: datetime, params: VillaParams | None,
           name: str | None, place: str) -> dict:
    """A person's answer to incident `iid`: the `option` of the button pressed (BUTTONS). `name`: the person, as the agent
    names them (the VESTA Kiosk's lists of who gets the messages, shown read only on VESTA's People card) — every line about the
    answer says it the way the button's own footer does ("Done pressed by Fabien on …"): owner, 2026-10-11, the same press read "Done pressed by Fabien" on one message and "Done answered by the
    facility manager" on the next. `place`: where it was pressed (message_format ON_TELEGRAM, or ON_TABLET: the tablet's
    notice), as its Done names it."""
    inc = store.incident(iid)
    out = {"send": [], "actions": []}
    if not inc:
        out["send"].append(R.message("here", f"There is no alert {incident_tag(iid)}.")); return out
    button = BUTTONS.get(option) or {"label": option, "mark": None}
    label = button["label"]
    who = name or role_said(sender_role)
    # "Done on {time} (JM)" — without its full stop, as the sentences below go on — in every language the button has a
    # label in (skill.yaml `labels`): a language it has none for reads the whole line in English, never half
    labels = button.get("labels") or {}
    who_in = (lambda lang: SW.who({sender_role}, lang) or who) if not name and sender_role in ROLE_SHORT else who
    act = Said(acted(label, "{time}", who), {lang: SW.acted(lab, "{time}", _in(who_in, lang), lang)
                                             for lang, lab in labels.items() if lang in SW.LANGS})
    pressed = Said(PRESSED.format(label=label, name=who, time="{time}"),
                   {lang: text + SW.stop(lang) for lang, text in act.langs.items()})   # "{time}": the engine's

    def here(status: str, stage: str = "update", mark: str | None = None) -> dict:
        """The answer in the chat it came from: it replaces the incident's message there, so it says it all."""
        return R.message("here", **about(inc, status), incident=iid, stage=stage, mark=mark)
    if inc.get("closed_at"):
        out["send"].append(here(say("already_closed"), "closed")); return out
    kind = CK.of_button(option)
    if kind is not None:
        # the one close of an alert by a person (Problems.person_done), its promise its kind's (close_kind): "Done on
        # Telegram (JM)", read again after the desk's wait; "Not a problem in the VESTA UI (JM)", held while it lasts
        out["actions"] += Problems(store).person_done(iid, place, kind=kind, who=who, at=now.isoformat(),
                                                      person=f"{label} ({who})", terms=watch_terms(inc, terms(params)))
    if kind is not None and kind.read_again:
        # ⚠️ A PROMISE THE CODE KEEPS (architecture review 23): "will check it stays quiet" was written since 0.9.0 and
        # nothing ever checked — a Done on a door still unlocked closed it for good. The tick reads it again (seen_again)
        # read again whatever the rule: still bad, it reopens; not knowable, the people asked are told (still_there)
        checks = judged(inc)
        # how long VESTA watches it is the desk's own setting (clear_minutes), said as every duration (owner, 2026-10-19:
        # "✅ Done on 19/10/2026 02:10 (JM), VESTA will monitor it for …")
        monitoring = say("will_monitor", pressed=act, watch=lasting_in(_params(params).behaviour("clear_minutes") * 60))
        # closed at once when it cannot be read again: its watch is said here, as at every close (review J, 0.12.341:
        # "✅ Done on … (JM)." and nothing more, yet it reopened under the same number within reopen_hours)
        pressed = closed_said(store.incident(iid), pressed)        # and on the alert in every other chat (settle below)
        out["send"].append(here(monitoring.only(act.langs) if checks else pressed, "closed"))
    elif kind is not None:
        # a close that holds while the problem lasts (Not a problem): never read again, its fault closed with nothing
        # done; it says its close as every close does
        pressed = closed_said(store.incident(iid), pressed)
        out["send"].append(here(pressed, "closed"))
    elif option == "need_help":
        helped = need_help(store, inc, act, now, out, mark=button.get("mark"), reply=label)
        out["send"].append(here(helped, "pressed", mark=button.get("mark")))
    elif button.get("takes"):
        # Open Ticket (owner, 2026-11-05): what the Kiosk's Open Ticket on the alert's card does — the engine writes the
        # take-on on its fault, by the person who pressed, and reads it back as the Kiosk's: the chase stops and every
        # chat says "Ticket opened by …" (its own step). Nothing said here: a Kiosk it cannot reach is answered by the
        # engine, the buttons back
        out["actions"].append(R.take_on(iid, who))
        store.audit("alert-desk", "reply", {"incident": iid, "by": sender_role, "option": option})
        return out
    else:
        store.update_incident(iid, reply=label)
        noted = lambda lang: SW.acted(_in(say("noted_word"), lang), "{time}", _in(who_in, lang), lang)
        out["send"].append(here(say("noted", noted=noted, label=label_in(option, label)), "pressed"))
    if kind is not None:
        visit_answered(store.incident(iid), option, who, out, now)    # its visit ends on the villa too
    # the answer, on the alert and its reminders in every chat (a button press has already done it, by name)
    if option in BUTTONS:
        out["settle"] = [R.settle(iid, pressed, mark=button.get("mark"), note_in=pressed.langs)]
    store.audit("alert-desk", "reply", {"incident": iid, "by": sender_role, "option": option})
    return out


def need_help(store: Store, inc: dict, pressed: Said, now: datetime, out: dict, mark: str | None = None,
              reply: str = "Need help") -> Said:
    """Need help on alert `inc`, wherever it was pressed (a Telegram button, a Cockpit card): escalated to the chase's
    escalates_to, told to them with the buttons, in ONE sentence ("{pressed}: Owner is asked to act."). The
    sentence, for the chat it was pressed in."""
    store.update_incident(inc["id"], state=Incident.ESCALATED, reply=reply, escalated_at=now.isoformat(),
                          assignee=CHASE["escalates_to"])
    # ONE sentence in every chat (owner, 2026-10-11: one incident, one picture — "over to you" / "the owner has been
    # told" were two)
    helped = say("asked_to_act", pressed=pressed, role=role_in(CHASE["escalates_to"])).only(pressed.langs)
    escalate(inc["id"], inc["severity"], out, about(inc, helped), mark=mark)
    return helped


def help_alerts(store: Store, now: datetime, out: dict, t: dict | None = None) -> list[int]:
    """⚠️ NEED HELP ON A FAULT WITH NO ALERT (owner, 2026-10-30: every Cockpit card offers Done · Need help · Open Ticket):
    a night-check finding or a person's ticket gets an alert of its own, already escalated to the chase's escalates_to,
    standing for that fault (Notes.HELP_OF) — its Done on Telegram closes the fault, the fault's Done in the Cockpit
    closes it (Problems.close_incident, closed_in_kiosk). One open per fault (vesta_shared.help_link). Its ids."""
    made = []
    link = Problems(store).help
    for subject, h in link.waiting().items():
        title = str(h.get("title") or "")
        key, notes = link.opened(subject, title)
        iid = store.new_incident(key, str(h.get("rule_id") or "kiosk_help"), str(h.get("entity_id") or ""), "P2", notes,
                                 now.isoformat())
        carry_to(store, iid, "P2")
        if t is not None:
            W.carry(store, iid, t)                     # its watch known from the start (card 1, review 23)
        store.update_incident(iid, state=Incident.ESCALATED, asked_at=now.isoformat(), escalated_at=now.isoformat(),
                              assignee=CHASE["escalates_to"])
        pressed = kiosk_words.read(h.get("said"))
        helped = say("asked_to_act", pressed=Said(str(pressed), getattr(pressed, "langs", None)),
                     role=role_in(CHASE["escalates_to"]))
        escalate(iid, "P2", out, {"text": title, **_status(helped)})
        out["actions"].append(R.faults_changed())       # the fault's card carries the alert's number and story
        made.append(iid)
    return made


#: The alert's reminder already sent by the desk (its moment): never a second one for the same alert (reminded).
REMINDED = "reminded_at"


def escalate(iid: int, sev: str, out: dict, said: dict, *, stage: str = "escalated", mark: str | None = None) -> None:
    """⚠️ ONE ESCALATION (architecture review 2026-11-09, card 5): alert `iid` handed on to the chase's escalates_to,
    told to them with the buttons, `said` its words — the chase's own (chase: nobody of the asked role received it, or
    no answer in time), Need help (need_help), a fault's help alert (help_alerts), the rule giving up (abandoned: its
    `stage` "still"). Each caller writes the alert's state as its own moment needs; the message is this one. It rings,
    also where the alert stands already (incident_thread.Step.rings)."""
    out["send"] += tell(sev, stage, incident=iid, escalate=True, mark=mark, **said)


def reminded(p: dict) -> tuple[datetime | None, bool]:
    """When alert notes `p`'s one reminder went, and whether by the villa: the desk's (REMINDED), else a visit's own
    record's (the villa reminded while it held the visit: VESTA away at its start, or silent mid-visit). ⚠️ ONE
    REMINDER, WHOEVER SENT IT (architecture review 2026-11-09, card 5): the visit's was read at intake, the desk's at
    the tick, two records of one fact."""
    if moment(p.get(REMINDED)):
        return moment(p.get(REMINDED)), False
    villa = moment((p.get(VISIT) or {}).get("reminded_at"))
    return villa, villa is not None


def closes_soon(inc: dict, now: datetime, due: datetime, params: VillaParams) -> bool:
    """Is a ring due at `due` for alert `inc` held back at `now`: what it claims reads over, and it closes by itself in a
    few minutes. ⚠️ NEVER FOR LONG (review, 2026-12-31: one clear reading, then the villa's system unreadable, and a
    leak was never reminded again): only while that close is still ahead, and one clear_minutes at most."""
    at = moment(W.closes_at(inc))
    return at is not None and now < at and now < due + timedelta(minutes=params.behaviour("clear_minutes"))


def chase(store: Store, inc: dict, now: datetime, out: dict, params: VillaParams, zone: str | None) -> None:
    """⚠️ ONE CHASE (architecture review 2026-11-09, card 5): open alert `inc`'s reminder and escalation, timed in one
    place. Nobody of the asked role received it: escalated now. Asked and quiet for reask_minutes (quiet_since): ONE
    reminder, never a second (reminded) — the villa's own already sent, the chase goes on from its moment. ⚠️ AT 0, NO
    REMINDER AT ALL (owner, 2027-01-01: "I don't want any reminded after 15min for the FM"). Still unanswered at
    escalate_minutes, reminded or not: escalated, once, and nothing rings on a timer after it (owner, 2026-12-31: "once
    it has reached the owner, stop ringing the phone regularly"). ⚠️ NEVER TO SOMEONE WHO HAS IT ALREADY (owner,
    2026-12-31, #402: "P1 shouldn't generate any escalation since owner is receiving the alert the first time"): an
    alert whose priority reaches the escalation role from the start is never escalated by time. Each move only if the alert is still where it was read (store.move):
    taken on in the Cockpit meanwhile, it is chased no more."""
    p = notes_of(inc)
    reask, escal = params.behaviour("reask_minutes"), params.behaviour("escalate_minutes")
    if p.get(Notes.UNREACHED) and inc["state"] in (Incident.ASKED, Incident.REASKED) and \
            store.take_note(inc["id"], Notes.UNREACHED, state=Incident.ESCALATED, escalated_at=now.isoformat(),
                            assignee=CHASE["escalates_to"]):
        # ⚠️ NOBODY OF THE FACILITY MANAGER'S RECEIVED IT (architecture review 25): Telegram refused every chat of
        # theirs, and the owner heard of it only at the 45-minute escalation — told now
        escalate(inc["id"], inc["severity"], out, about(inc, say("not_delivered", asked=role_in(CHASE["asks"]),
                                                                 to=role_in(CHASE["escalates_to"]))))
        out["escalated"].append(inc["id"])
        return
    if inc["state"] not in (Incident.ASKED, Incident.REASKED):
        return
    asked = datetime.fromisoformat(inc["asked_at"])
    sent, by_villa = reminded(p)
    if inc["state"] == Incident.ASKED and by_villa and \
            store.move(inc["id"], (Incident.ASKED,), Incident.REASKED, reasked_at=sent.isoformat()):
        # the villa reminded already: VESTA's chase goes on from there, never sending that reminder again
        inc = {**inc, "state": Incident.REASKED, "reasked_at": sent.isoformat()}
    # quiet for that long, or not quiet at all until the escalation would be due: never put off for ever
    due = min(quiet_since(inc, p) + timedelta(minutes=reask), asked + timedelta(minutes=max(escal, reask)))
    # a reminder that waited for the alert to go quiet (quiet_since) keeps its escalation as long after it as before
    call = max(asked + timedelta(minutes=escal), (moment(inc.get("reasked_at")) or asked)
               + timedelta(minutes=max(escal - reask, 0))) if reask else asked + timedelta(minutes=escal)
    if reask and inc["state"] == Incident.ASKED and now >= due and not closes_soon(inc, now, due, params) and \
            store.move(inc["id"], (Incident.ASKED,), Incident.REASKED, reasked_at=now.isoformat()):
        if sent:
            # reminded already (asked again since: its return, a reopening): one reminder per alert, never two
            return
        store.note(inc["id"], {REMINDED: now.isoformat()})
        asked_now = say("no_answer", after=lasting_in(reask * 60))
        if p.get(VISIT):
            # ⚠️ A VISIT'S REMINDER SAYS WHAT CHANGED (owner, 2026-11-06): "No answer after 15min. Someone went
            # inside at 18:36. Was this visit expected?"
            asked_now = visit_reminder(asked_now, p, zone)
            visit_told(store.incident(inc["id"]), out, reminded_at=now.isoformat())
        out["send"] += tell(inc["severity"], "reminder", incident=inc["id"], chased=True,
                            # the engine writes the step first: "Reminder sent … to FM — No answer after 15 min";
                            # the duration as both apps word one (timeutil.lasting: "1 h 30 min", never "90 min")
                            **about(inc, asked_now))
        out["reasked"].append(inc["id"])
    elif (inc["state"] == Incident.REASKED or not reask) and CHASE["escalates_to"] not in recipients(inc["severity"]) and \
            now >= call and not closes_soon(inc, now, call, params) and \
            store.move(inc["id"], (inc["state"],), Incident.ESCALATED, escalated_at=now.isoformat(),
                       same={k: inc[k] for k in ("severity", "asked_at")}, assignee=CHASE["escalates_to"]):
        # who was alerted and when, then the step itself (owner, 2026-12-31, #402): how long it waited is not said
        said = say("alerted_then", role=role_in(CHASE["asks"]), at=moment_label(asked, zone or "UTC"), step=STEP_SLOT)
        escalate(inc["id"], inc["severity"], out, about(inc, said))
        out["escalated"].append(inc["id"])


def quiet_since(inc: dict, p: dict) -> datetime:
    """When incident `inc` (its notes `p`) last changed: asked, or a visit's latest step since. ⚠️ ONE REMINDER, ONLY WHEN QUIET (owner, 2026-11-08, visit #154: the reminder rang at 15 minutes while
    the visit was still growing step by step): the reminder waits until reask_minutes passed with no new step.
    ⚠️ A REPEAT IS NO STEP (review, 2026-12-31: a P1 going off and on every 8 minutes was never quiet: no reminder, no
    escalation, for hours)."""
    visit = p.get(VISIT)
    times = [moment(t) for t in (inc.get("asked_at"), *((inc.get("last_seen_at"), visit.get("last_at")) if visit else ()))]
    return max(t for t in times if t)


def tick(store: Store, now: datetime, params: VillaParams | None = None, client=None, zone: str | None = None) -> dict:
    """Every 5 minutes (_tick), the rules of the alerts it touched told once VESTA has them in hand (quiet_rules: a held
    alert asked now, a "Not a problem" in the Cockpit), those told before told again (still_ours)."""
    out = quiet_rules(store, _tick(store, now, params, client, zone), now)
    still_ours(store, now, out)
    return out


def _tick(store: Store, now: datetime, params: VillaParams | None, client, zone: str | None) -> dict:
    """Every 5 minutes: what Home Assistant will never say is over (`client`: its states, read again), chase ladder,
    villa-silent watch, alert fatigue."""
    params = _params(params)                       # no parameters given: the desk's own timings, never a copy here
    silent_min = params.behaviour("villa_silent_minutes")
    out = {"send": [], "actions": [], "escalated": [], "reasked": []}
    if client is not None:
        out["cleared"], out["not_quiet"] = seen_again(store, now, client, params.behaviour("clear_minutes"), out,
                                                      terms(params))
        out["rule_gone"] = rule_gone(store, now, client, params.behaviour("clear_minutes"), out)
        out["visits_over"] = visits_over(store, now, client, out, params, zone)
    out["waited"] = waited(store, now, client, out, params, zone)
    out["cockpit_closed"] = cockpit_closes(store, out, terms(params))
    out["watch_over"] = watch_over(store, now, out, zone)
    out["helped"] = help_alerts(store, now, out, terms(params))
    for inc in store.incidents(open_only=True):
        if notes_of(inc).get(Notes.AFFECTED):
            relisted(store, inc, out)
            inc = store.incident(inc["id"])          # what it says from here on lists what is left
        p = notes_of(inc)
        carry_to(store, inc["id"], inc["severity"], p)     # an incident of an older desk gets it at the next tick
        W.carry(store, inc["id"], watch_terms(inc, terms(params)), p)   # a close in the Cockpit knows its watch at once
        if VS.away(p):
            continue          # a visit the villa closed while VESTA was away: never chased, its close the villa's
        if p.get(Notes.KIOSK_HELP):
            # Need help pressed on its card in the Cockpit: the same escalation as the Telegram button's
            asked = kiosk_words.read(store.take_note(inc["id"], Notes.KIOSK_HELP))
            need_help(store, inc, Said(str(asked), getattr(asked, "langs", None)), now, out)
            out["escalated"].append(inc["id"])
            continue
        said = store.take_note(inc["id"], Notes.KIOSK_REOPENED, assignee=CHASE["asks"]) \
            if p.get(Notes.KIOSK_REOPENED) else None
        if said:
            # ⚠️ A FAULT A PERSON REOPENED IN THE KIOSK (architecture review 25): the facility manager is asked at once,
            # its buttons back — the ladder runs from now
            # who and when the Kiosk recorded, in the one wording (vesta_shared.kiosk_words; review 29) — an older
            # record held only the name
            # (a record written before 0.12.202 says "in the VESTA Kiosk": kept as written); since 0.12.364 it is kept
            # in every language (kiosk_words.stored), each chat's card saying its own (architecture review O)
            if isinstance(said, dict):
                said = kiosk_words.read(said)
            elif not said.startswith(("Reopened in the Cockpit", "Reopened in the VESTA Kiosk")):
                said = kiosk_words.reopened(said, None, "")
            said = Said(str(said), getattr(said, "langs", None))
            out["send"] += tell(inc["severity"], "reopened", incident=inc["id"], chased=True, **about(inc, said))
            continue
        if inc["state"] == Incident.HELD:
            still_held(store, inc, now, client, out, zone)      # expected while nobody is in: never chased
            continue
        chase(store, inc, now, out, params, zone)
    # villa silent: the engine's Home Assistant connection has been down too long
    # (vesta_shared.villa_contact: counted from the later of the last contact and the agent's own start — an agent
    # that was stopped cannot call the villa silent, #255)
    last = villa_contact.silent_since(store, now, silent_min)
    if last:
        key = "critical_internet---villa_silent|agent"
        if not store.find_open_incident(key):
            iid = store.new_incident(key, "critical_internet---villa_silent", "agent", "P1",
                                     {"message": f"No contact with the villa's system for {lasting((now - datetime.fromisoformat(last)).total_seconds())}: internet, power or the villa's system is down."},
                                     now.isoformat())
            store.update_incident(iid, state=Incident.ASKED, asked_at=now.isoformat(), assignee=CHASE["asks"])
            out["send"] += tell("P1", "new", incident=iid, ladder=False,   # the priority is the heading's; the villa's time
                                text="No contact with the villa's system. Check power, the router and the internet link.",
                                **_status(say("villa_silent", since=since_in(villa_time(last, zone or "UTC")))))
    elif villa_contact.in_contact(store, now, silent_min):
        cur = store.find_open_incident("critical_internet---villa_silent|agent")
        if cur:
            # ⚠️ BACK ONLINE CANNOT COME BACK (architecture review, 2026-10-26): its next outage opens a NEW number (no
            # reopening here), yet the watch every open alert carries stayed on it — #2 opened 40 minutes later and #1,
            # "(watch)" all along, then read "Closed on …: it did not come back within 4h." No watch: nothing says one
            out["actions"] += Problems(store).close_incident(cur["id"], Incident.RECOVERED, now.isoformat(),
                                                             can_come_back=False)
            out["send"] += tell("P1", "closed", incident=cur["id"], chased=True,
                                **about(cur, ended(say("back_online"))))
    # alert fatigue: a rule firing more than N times in 30 days without acknowledgement
    limit = params.behaviour("alert_fatigue_per_month")
    since = (now - timedelta(days=FATIGUE_WINDOW_DAYS)).isoformat()
    # every rule's runs counted in ONE pass (architecture review 25: a pass per rule over all history, every 5 minutes)
    tired = {r: n for r, n in store.incident_counts(since).items() if n >= limit}
    # ⚠️ THE AUTOMATION'S OWN NAME, NEVER ITS ID (architecture review round 11, card 3: "Retune
    # automation.pool_leak_watch"): read from the villa's states, said by the one writer (vesta_shared.automation_words)
    try:
        states = client.states(sorted(tired)) if client is not None and tired else {}
    except Exception:  # noqa: BLE001 — unread: named from its id, the next tick reads again
        states = {}
    for r, n in tired.items():
        named = AW.quoted(AW.alias_in(states, r), r)
        title = f"Retune {named}: it fires too often"
        # a proposal is kept by its title (Store.add_proposal): one made, answered or ignored under the id is the same one
        store.retitle_proposal(f"Retune {r}: it fires too often", title)
        # one proposal per rule: its count lives in the detail (architecture review 24: the count in the title made a
        # new open proposal at every new count — "fired 21 times", "fired 22 times"…)
        store.add_proposal("retune", title,
                           f"The automation {named} fired {n} times in {FATIGUE_WINDOW_DAYS} days. Either the threshold is too tight or the device needs attention. "
                           "The VESTA Agent proposes a new threshold in the weekly report and applies nothing.", "Fewer useless messages")
    store.beat("agent_tick", now.isoformat())
    return out


def main(argv=None):
    ap = argparse.ArgumentParser()
    ap.add_argument("cmd", choices=["intake", "tick", "reply", "status"])
    script.arguments(ap)                           # --store --zone --fixture-dir --now: one set-up for every script
    ap.add_argument("--event"); ap.add_argument("--incident", type=int); ap.add_argument("--option"); ap.add_argument("--from", dest="sender", default="fm"); ap.add_argument("--name")
    # where the button was pressed (the engine's `place`: telegram, tablet); a skill.yaml from before it says none
    ap.add_argument("--place", choices=[mf.ON_TELEGRAM, mf.ON_TABLET], default=mf.ON_TELEGRAM)
    a = ap.parse_args(argv)
    ctx = script.Context(a, skill=SKILL, settings_file="rules.yaml")
    store = ctx.store
    now = now_utc(a.now)
    # the villa's own parameters (its maintenance mode, its timings): Home Assistant's live helpers kept ten
    # minutes (params.live_params) — a test gives its fixture folder, never a flag of its own
    params = ctx.params
    if a.cmd == "intake":
        ev = json.load(open(a.event)) if a.event else json.load(sys.stdin)
        res = intake(store, ev, now, params, lambda: occupancy(ctx.client), zone=ctx.zone, client=ctx.live_client)
    elif a.cmd == "tick":
        res = tick(store, now, params, ctx.live_client, zone=ctx.zone)
    elif a.cmd == "reply":
        res = reply(store, a.incident, a.option or "", a.sender, now, params, name=a.name, place=a.place)
    else:
        res = {"open": store.incidents(), "beats": {n: store.last_beat(n) for n in (HA_BEAT, "agent_tick", "maintenance_nightly")}}
    print(json.dumps(res, indent=1, default=str))
    return 0


if __name__ == "__main__":
    sys.exit(main())
