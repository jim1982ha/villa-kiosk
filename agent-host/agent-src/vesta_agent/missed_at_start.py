"""What the villa handed to the agent while it was not listening, taken in when it listens again (its start, or its
connection to the villa back): its alerts, and what people
sent on Telegram (a message, a command, a file, a button pressed).

⚠️ A RESTART LOST AN ALERT (owner's end-to-end test, 2026-10-30): the test lock's alert was handed over at 00:43:24,
while the agent was restarting for an update (stopped 00:43:15, listening again 00:43:33). The villa's own message went
out (an alert never waits on the agent), but no incident was opened: no number, no buttons, no chase, an orphan line
on the tablet. Home Assistant keeps no events for a listener that was away; it keeps each automation run's trace. So
the agent reads the runs of every automation that ran since it last heard the villa, and takes in each handover found
there as the socket would have delivered it.

⚠️ EVERY AUTOMATION THAT RAN, NEVER THOSE FOUND BY THEIR CONFIG (owner's 10-day check, 2026-12-31): an automation on a
blueprint names only the blueprint, the event is in the blueprint's own file; looked for in the configs, the one
automation written without a blueprint was caught up and every critical one was not (8 restart messages lost).
⚠️ A LOST CONNECTION TOO (same day): the villa's system restarted at 13:04:10, its alert came at 13:04:12, the agent
listened again at 13:04:14. The agent itself had not stopped, so nothing was looked for.

⚠️ THE VILLA'S OWN MESSAGE OF THAT RUN TOO (owner, 2027-01-02, #373): the villa restarted, its automation sent its message
and handed its alert over while the agent was reconnecting. The alert was caught up, its message's number was not: the
agent sent a second message for the same reason, and "Not a problem" struck only that one. What the run's sends
answered is in its trace, so it is read there (`sent`) as the socket's telegram_sent would have told it.

⚠️ A PRESS OR A QUESTION DURING A RESTART WAS LOST TOO (architecture review, round 9): a Done pressed on an alert during
an update's 20 seconds kept the card's buttons and its reminders, and a question typed then got no answer and no word.
The bot's own event entity (the telegram_bot integration's "Update event", found by what it says it carries, never by
its name) keeps every update in the villa's history, with the very data the socket would have delivered. Read from the
same moment, they are handed to the same handler (app.Vesta.on_ha_event), in time order with the alerts.

⚠️ ONCE EACH: the last beat comes up to a minute before the stop, so an item may have been taken in live already. A
handover carries its incident id, its phase and its own moment (State.alert_seen); a Telegram update its own id
(`key`: a press's callback id, a message's chat and message id; State.update_seen). Whichever way an item comes first,
the other way finds it taken.
"""
from __future__ import annotations

import logging
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone

from vesta_shared.limits import limit
from vesta_shared.timeutil import moment

from .ha_events import CONTEXT_KEY

log = logging.getLogger("vesta")

EVENT = "vesta_critical_event"
#: How many recent runs of one rule are listed (the trace store keeps fewer: Home Assistant's stored_traces, 5 by default)
RUNS_LISTED = 20
#: The people's updates the bot's event entity records, as the socket names them (ha_events.EVENT_TYPES): the bot's own
#: sent messages are not people's, and their run's context is not in the history
PEOPLE = ("telegram_text", "telegram_command", "telegram_callback", "telegram_attachment")
#: The entity's own attributes, beside the update's data
_OWN = ("event_type", "event_types", "friendly_name", "icon", "device_class")
#: How many rows one read of the bot's history brings (paged further when it says more)
PAGE = 200


#: How long to wait, in seconds, before each new try at reading what was missed: about 20 minutes in all
READ_AGAIN_S = (10, 30, 60, 120, 300, 600)


def catch_up_hours() -> float:
    return limit("alerts.catch_up_hours", 6, unit="hours", group="read", lo=1, hi=48,
                 says="Period for recovery of alerts and messages received during agent downtime.",
                 reached="Earlier alerts are not recovered; the original message of the villa's system is not "
                         "affected.",
                 told="")


def catch_up_minutes() -> int:
    """How old a press or a question sent during a stop may be and still be acted on at start."""
    return limit("telegram.catch_up_minutes", 15, unit="minutes", group="read", lo=1, hi=360,
                 says="Maximum age of button actions and requests processed after agent downtime.",
                 reached="Not processed; the user is requested to repeat the action.", told="person")


@dataclass
class Missed:
    at: datetime
    event_type: str
    data: dict = field(default_factory=dict)
    #: (chat, message id) of what the villa itself sent on Telegram in the same run
    sent: list[tuple[int, int]] = field(default_factory=list)


def window(last_beat: str | None, now: datetime) -> tuple[datetime, datetime] | None:
    """(since, until) to look in: from the last beat before the stop, never further back than catch_up_hours(); None at
    a first start (no beat: nothing was missed)."""
    since = moment(last_beat) if last_beat else None
    if since is None:
        return None
    return max(since, now - timedelta(hours=catch_up_hours())), now


def key(event_type: str, data: dict) -> str | None:
    """A Telegram update's own id, whichever way it came (the socket's data or the history's): a press by its callback
    id, a message by its chat and message id. None when it carries neither (it is then taken in live only)."""
    if event_type == "telegram_callback":
        return f"cb:{data['id']}" if data.get("id") else None
    if event_type in PEOPLE and data.get("chat_id") is not None and data.get("id") is not None:
        return f"msg:{data['chat_id']}:{data['id']}"
    return None


def missed(reader, since: datetime, until: datetime, telegram: bool = True, open_rules: tuple = ()) -> list[Missed]:
    """Everything handed over in (since, until], oldest first: the alerts, then (`telegram`) people's updates.
    `open_rules`: the automations with an alert still open, read whenever they last ran. Blocking: run in a thread."""
    found = alerts(reader, since, until, open_rules) + (updates(reader, since, until) if telegram else [])
    return sorted(found, key=lambda m: m.at)


def alerts(reader, since: datetime, until: datetime, open_rules: tuple = ()) -> list[Missed]:
    """Every handover an automation run fired in (since, until], its run's context beside its data (CONTEXT_KEY, as
    ha_events copies it: the villa's message of that run is the incident's)."""
    found: list[Missed] = []
    for eid in ran_since(reader, since, open_rules):
        try:
            found += _handovers(reader, eid, since, until)
        except Exception as e:  # noqa: BLE001 — one automation's runs unread (none kept) never hide the others' alerts
            log.info("The runs of %s could not be read (%s)", eid, type(e).__name__)
    return found


def ran_since(reader, since: datetime, open_rules: tuple = ()) -> list[str]:
    """The villa's automations whose runs may have handed something over after `since`: started since then, still
    running, or with an alert open (`open_rules`: its run may have begun long before, and ended since)."""
    ids = [e for e in reader.all_entity_ids(fresh=True) if e.startswith("automation.")]
    found = []
    for e, s in reader.states(ids).items():
        attrs = (s or {}).get("attributes") or {}
        last = moment(attrs.get("last_triggered"))
        if last is not None and (last > since or attrs.get("current") or e in open_rules):
            found.append(e)
    return sorted(found)


def _handovers(reader, eid: str, since: datetime, until: datetime) -> list[Missed]:
    """Every handover automation `eid` fired in (since, until], each by its own moment.

    ⚠️ NEVER BY ITS RUN'S START ALONE (architecture review, 2027-01-02): a run lasts as long as its problem. A door's that
    began ten minutes before an update handed its all-clear over during it, and was left out: the alert stayed open."""
    found: list[Missed] = []
    listed = reader.tool("ha_get_automation_traces", {"automation_id": eid, "limit": RUNS_LISTED})
    for run in (listed.get("traces") if isinstance(listed, dict) else None) or []:
        times = run.get("timestamp") or {}
        start, end = moment(times.get("start")), moment(times.get("finish"))
        if start is None or start > until or not run.get("run_id") or (end is not None and end <= since):
            continue
        detail = reader.tool("ha_get_automation_traces",
                             # every step's own variables: one that repeats the step before it is left out otherwise
                             {"automation_id": eid, "run_id": run["run_id"], "sections": "actions", "deduplicate": False})
        # ⚠️ EACH ALERT ITS OWN MESSAGES: one run may send and hand over several (a watchdog naming each device offline at
        # a restart). An alert's are those sent since the alert before it; what is sent after the last is the last one's
        context, sent, last = None, [], None
        for step in (detail.get("action_trace") if isinstance(detail, dict) else None) or []:
            context = context or ((step.get("variables") or {}).get("context") or {}).get("id")
            result = step.get("result") or {}
            sent += _sent(result, step.get("variables"))
            if result.get("event") == EVENT and isinstance(result.get("event_data"), dict):
                at = max(start, moment(result["event_data"].get("timestamp")) or start)
                last = Missed(at, EVENT, {**result["event_data"], **({CONTEXT_KEY: context} if context else {})}, sent)
                sent = []
                if at > since:
                    found.append(last)
        if last is not None:
            last.sent = last.sent + sent
    return found


def run_sent(reader, event: dict, now: datetime) -> list[tuple[int, int]]:
    """What the villa sent for an alert heard live just after a lost connection: its message may have gone out before."""
    for m in _handovers(reader, str(event.get("rule_id") or ""), now - timedelta(minutes=10), now):
        if all(m.data.get(k) == event.get(k) for k in (CONTEXT_KEY, "incident_id", "phase")):
            return m.sent
    return []


def _sent(result: dict, variables) -> list[tuple[int, int]]:
    """(chat, message id) of what this step itself sent on Telegram: the answer it was given, {"chats": [{"chat_id",
    "message_id"}]}, under whatever name the automation keeps it. Never read from a step that only holds the answer of
    another (the loop around it shows the last one's, before the first is sent)."""
    call = result.get("params") or {}
    if call.get("domain") != "telegram_bot" or not str(call.get("service")).startswith("send_"):
        return []
    out = []
    for v in (variables.values() if isinstance(variables, dict) else ()):
        for c in (v.get("chats") if isinstance(v, dict) else None) or ():
            if isinstance(c, dict) and isinstance(c.get("chat_id"), int) and isinstance(c.get("message_id"), int):
                out.append((c["chat_id"], c["message_id"]))
    return out


def bot_entities(reader) -> list[str]:
    """The villa bots' event entities: those that say they carry Telegram's button presses."""
    ids = [e for e in reader.all_entity_ids(fresh=True) if e.startswith("event.")]
    return sorted(e for e, s in reader.states(ids).items()
                  if "telegram_callback" in (((s or {}).get("attributes") or {}).get("event_types") or ()))


def updates(reader, since: datetime, until: datetime) -> list[Missed]:
    """People's Telegram updates in (since, until], from the bots' event entities' history: each row's attributes are the
    update's data, its state the moment it came."""
    from vesta_shared.ha_client import paged
    found: list[Missed] = []
    for eid in bot_entities(reader):
        def fetch(offset, eid=eid):
            body = reader.tool("ha_get_history", {
                "entity_ids": eid, "source": "history", "order": "asc", "minimal_response": False,
                "significant_changes_only": False, "limit": PAGE, "offset": offset,
                "start_time": since.astimezone(timezone.utc).isoformat(),
                "end_time": until.astimezone(timezone.utc).isoformat()})
            ent = next(iter((body or {}).get("entities") or []), {})
            return ent.get("states") or [], ent.get("has_more"), ent.get("next_offset")
        rows, _ = paged(fetch, PAGE, max_pages=20)
        for row in rows:
            attrs = row.get("attributes") or {}
            at = moment(row.get("state")) or moment(row.get("last_changed"))
            et = attrs.get("event_type")
            if et in PEOPLE and at is not None and since < at <= until:
                found.append(Missed(at, et, {k: v for k, v in attrs.items() if k not in _OWN}))
    return found


__all__ = ["missed", "window", "key", "catch_up_hours", "catch_up_minutes", "EVENT", "PEOPLE", "Missed"]
