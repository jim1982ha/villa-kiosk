"""What a skill script decided, carried out: one module, whoever ran the script.

A skill script prints its decision in the standard form; this module does it:

  send:       [{to: here | owner | fm, text, incident_id?, keyboard?: true, attachment?: <a file of the out folder>}]
              keyboard = the alert buttons of the message's incident_id
  (a skill builds these with vesta_shared/result.py: the shape there, the words in the skill)
  actions:    faults_changed (a task's fault opened, reopened or closed: the repair) · ticket {summary, entity_id?,
              note?} (a fault about no task: a chat's)
              (older, still read as faults_changed: ticket {task_id, …}, ticket.resolve, ticket.reopen)
  siren_gate: {armed, prompt, to, cameras?, seen?}  → handed to siren.Request: an Approve / Refuse request to the owner
              for the policy's siren, the cameras' pictures first; when it cannot be asked, the
              prompt itself to `to`
  incident_id                  → the incident of the result (a message without its own)
  settle:     [{incident_id, note}]  → before this result's messages: every message still carrying that incident's buttons, in every chat,
              loses them and shows the note ("{time}": the villa's time now)
  ha_messages [{incident_id, text, context}]  → Home Assistant's own messages of that automation run (its
              telegram_sent events, same context) are rewritten as `text` and become the incident's messages

⚠️ ONE MESSAGE PER INCIDENT PER CHAT (owner, 2026-10-09). A message with an incident_id replaces that incident's
earlier messages in its chat (incident_thread.IncidentThread.post), whoever sent them; two messages of one result
for the same incident and chat (the owner and the FM sharing a chat) send only one — the one with the buttons
(routing.Routing.deliveries). ⚠️ WHATEVER WROTE IT (architecture review, 2026-10-19): the villa's own message of the
step, taken over in a chat (ha_messages: its number, heading and buttons), IS the desk's copy there — the desk's
message of the same step is not sent to that chat. A P1 rang the owner's group twice: the rule's message edited,
then deleted for an identical one of the desk's.

⚠️ ONE PATH FOR EVERY CALLER (owner, 2026-10-01). Before, only the scheduler and the
Home Assistant hooks carried a result out; a script the model ran in a chat had its
tickets and messages dropped, and a task it stored never became a Kiosk ticket (the
night run then saw it as already open). Now the scheduler, the hooks, the alert
buttons and the model's run_skill_script all call carry_out().

The alert buttons (alert_buttons.py) and the Kiosk's tickets (tickets.py) are their own modules (architecture
review, 2026-10-07): this one carries a result out with them.
"""
from __future__ import annotations

import asyncio
import base64
import logging
import os
from contextlib import nullcontext
from datetime import datetime, timezone
from typing import Awaitable, Callable

from vesta_shared.message_format import KIOSK_UNREACHED
from vesta_shared import result as R
from vesta_shared.result import CLEAR_REPLIES, FAULTS_CHANGED, QUIET_RULE, REDRAW, SHEET, TAKE_ON, TELL_VILLA
from vesta_shared.ha_client import error_short_chars

from . import background, layout, timings
from .kiosk import one_read
from vesta_shared.status_words import pick
from . import siren
from .notice import stays
from .closed_already import ClosedAlready, happened
from .incidents import Incidents
from .posting import Poster
from .visit import Run
from .routing import Origin, Routing


#: How long Home Assistant's telegram_sent may trail its own vesta_critical_event (both come from one run, the
#: message first; the socket hands them over in order, so this is a margin, not a wait that normally happens).
HA_SENT_WAIT_S = (0.5, 1.0, 2.0)

log = logging.getLogger("vesta.outcome")

#: What a script result can ask the engine to carry out — the keys carry_out reads. ⚠️ ONE LIST
#: (architecture review, 0.12.38): the model's run_skill_script tool kept its own copy, so a key added here
#: would be carried out on schedule and silently skipped when the model ran the same script.
CARRIED_KEYS = ("send", "actions", "siren_gate", "settle", "ha_messages", "edits", "seen", R.FAULT_LOG)

#: In carry_out's `later`: a repair is owed once the skill's turn is released (Outcome.finish)
_REPAIR = "repair"


def has_work(res) -> bool:
    """Whether a script's result asks for anything carry_out does: a carried key, or its faults brought up to date
    (FAULTS_CHANGED). ⚠️ ONE TEST (architecture review, 2026-11-14): an AI job's code step was carried out only when it
    sent something, so a step that closed a fault or edited a message alone was never carried out."""
    return isinstance(res, dict) and (any(res.get(k) for k in CARRIED_KEYS) or bool(res.get(FAULTS_CHANGED)))


def check_words(check: str, skill_name: str | None = None) -> str:
    """Which check wrote a fault-log row, in words: the night check, or the frequent one by its cadence (a setting)."""
    if check == R.NIGHT_CHECK:
        return "the night check"
    if check == R.FREQUENT_CHECK:
        from .scheduler import every
        from vesta_shared.status_words import duration
        return f"the check every {duration(every().total_seconds())}"
    return f"skill {skill_name or '?'}"


def fault_lines(rows, skill_name: str | None = None) -> list[str]:
    """A script's fault-log rows (result.fault_log, each a dict) as the Agent's log says them, one plain line each —
    'Fault closed: "<words>" (the night check: Cleared: back online.)' — and a check that rested, one line."""
    out = []
    for r in rows:
        by = check_words(str(r.get("check") or ""), skill_name)
        if r.get("what") == R.SKIPPED:
            then = f" {str(r['note']).strip()}" if r.get("note") else ""
            out.append(f"{by[0].upper()}{by[1:]} opened and closed no fault: the villa's system is restarting.{then}")
            continue
        words = str(r.get("words") or r.get("device") or r.get("rule") or "").strip()
        why = f"{by}: {str(r['note']).strip()}" if r.get("note") else by
        out.append(f'Fault {r.get("what") or "changed"}: "{words}" ({why})')
    return out


async def camera_photo(reader, entity_id) -> tuple[str, str] | None:
    """What a camera shows now, as (base64, mime) for Telegram's sendPhoto; None when it gave no image: a visit's camera
    snapped into its sheet before the siren's question (a chat reply carries the pictures the AI looked at:
    tools.Toolbox.photos)."""
    if not str(entity_id or "").startswith("camera."):
        return None
    blocks = await asyncio.to_thread(reader.tool_content, "ha_get_camera_image", {"entity_id": entity_id})
    img = next((b for b in blocks if b.get("type") == "image" and b.get("data")), None)
    return (img["data"], img.get("mimeType") or "image/jpeg") if img else None


class Outcome:
    def __init__(self, *, policy: Callable, state, send: Callable[..., Awaitable], actions, tickets, buttons,
                 thread, notices=None, out_dir: str = "", timezone_name: str = "UTC", poster=None, ask=None, incidents=None,
                 edit: Callable[..., Awaitable] | None = None, visits=None):
        self.policy = policy
        self.state = state
        self.actions = actions
        self.tickets = tickets          # tickets.Tickets: ticket, ticket.resolve
        self.buttons = buttons          # alert_buttons.AlertButtons: an alert's buttons
        self.thread = thread            # incident_thread.IncidentThread: what each chat shows of an incident
        # a villa message about an alert closed already: what it does to the alert's cards (closed_already.py)
        self.closed = ClosedAlready(thread) if thread is not None else None
        # incidents.Incidents: the alert desk's incidents (one marked unreached); built from the tickets' store when alone
        self.incidents = incidents or (Incidents(tickets.store_path) if getattr(tickets, "store_path", None) else None)
        self.notices = notices          # notice.Notices: the heading of every message the agent sends on its own
        self.out_dir = out_dir
        # an approval request is approvals.Approvals' (the siren's gate asks through it), handed in at construction
        self.ask: Callable[..., Awaitable[int]] | None = ask
        # putting one message in one chat (posting.py), shared with the approvals; built from `send` (delivery.Delivery.send)
        # and the parts above when alone
        self.poster = poster or Poster(send=send, thread=thread, notices=notices, timezone_name=timezone_name, edit=edit)
        # the siren's request, its whole life (siren.py): this module only hands it the gate
        # a visit's sheet, the villa told what VESTA did with it, its siren told in its story (visit.Visits)
        self.visits = visits
        self.siren = siren.Request(policy=policy, state=state, actions=actions, ask=ask, post=self.poster.post,
                                   visits=visits)

    async def rewrite(self, e: dict, skill_name: str | None) -> int:
        """A message sent earlier with this `key` (result.message key=), rewritten in every chat it went to, in its
        layout (Poster.rewrite). ⚠️ THE ONE DECISION OF A BACKUP (owner, 2026-10-20: "isn't it a risk of never receiving
        the information?"): a chat whose copy cannot be rewritten (Telegram refuses, deleted, two pages) gets the edit's
        `fallback` — ONE new message, a reply to that copy, or without the reply when Telegram refuses it — and never
        twice (State.fallback_told). Without a `fallback`, logged and nothing said. Returns the chats told either way."""
        key, n = str(e.get("key") or ""), 0
        if not key:
            return 0
        fallback, text = str(e.get("fallback") or ""), str(e.get("text") or "")
        text_in = e.get("text_in") if isinstance(e.get("text_in"), dict) else None
        for chat, rec in self.state.kept_messages(key).items():
            title = e.get("title") or rec.get("title") or ""
            # each chat's copy in the language it reads (the skill's `text_in`), the tablet's as written
            lang = self.notices.lang(chat) if self.notices and hasattr(self.notices, "lang") else "en"
            if await self.poster.rewrite(chat, rec["mid"], title, rec.get("to") or "", pick(text, text_in, lang), key=key,
                                         kept=text):
                n += 1
                continue
            if not fallback:
                self.state.log("rewrite_skipped", {"key": key, "chat": chat, "skill": skill_name})
                log.info("Skill %s: its message %s in chat %s could not be rewritten; nothing sent", skill_name, key, chat)
                continue
            if self.state.fallback_told(key, chat, fallback):
                continue
            head = rec.get("title") or e.get("fallback_title") or title
            mid = await self.poster.post(chat, fallback, title=head, reply_to=int(rec["mid"]))
            if not mid:
                mid = await self.poster.post(chat, fallback, title=head)
            if mid:
                self.state.mark_fallback_told(key, chat, fallback)
                self.state.log("rewrite_fallback", {"key": key, "chat": chat, "skill": skill_name})
                log.info("Skill %s: its message %s in chat %s could not be rewritten; its backup was sent", skill_name, key, chat)
                n += 1
            else:
                self.state.log("rewrite_skipped", {"key": key, "chat": chat, "skill": skill_name, "backup": "not sent"})
        return n

    def unkept_backups(self, res: dict) -> list[dict]:
        """The backups of rewrites with NO copy kept anywhere (its first message never arrived, or the record is gone):
        each goes as a message to the edit's `to`, under its `fallback_title` — the same message path as any other."""
        out = []
        for e in res.get("edits") or []:
            if isinstance(e, dict) and e.get("fallback") and e.get("to") and not self.state.kept_messages(str(e.get("key") or "")):
                out.append({"to": e["to"], "text": e["fallback"], **({"title": e["fallback_title"]} if e.get("fallback_title") else {})})
        return out

    # ------------------------------------------------------------------ carry out
    async def carry_out(self, res: dict, skill_name: str | None = None, origin: Origin | None = None,
                        folder: str | None = None, skip: list[int] | tuple = (), later: list | None = None) -> dict:
        """Do what the script decided. Returns what was done, for the caller's answer and the tests. `folder`: the run's
        own (config.Settings.in_folder), where its attachments are; the out folder itself without one. `skip`: chats
        already told (the owner told of a refused key is not told twice in the chat that just read it). `later`: the
        result's fault saves (the repairs) are not awaited here but left in it, for `finish` once the skill's turn is
        released (app.Vesta.run_code_job: a press never waits for the saves of the steps before it); without it, they
        are done here, as before.

        One result for the thread (IncidentThread.one_result): a visit's card it put in a chat rang already, so the
        siren's question it asks goes on that card quietly there (visit.Visits.offered asks the thread). One read of
        the Facility record for every save it makes (kiosk.one_read)."""
        with timings.tally(f"carrying out {f'skill {skill_name}' if skill_name else 'a message'}'s result"), \
                one_read(), self.thread.one_result() if self.thread is not None else nullcontext():
            return await self._carry_out(res, skill_name, origin, folder, skip, later)

    async def finish(self, later: list) -> None:
        """A result's fault saves left by carry_out(`later`): the repair it started waited for, then one more for what
        the result changed (tickets.repair reads the store as it stands whenever it runs: one does it for the result)."""
        done = {"tickets": 0, "resolved": 0}
        for job in [j for j in later if isinstance(j, asyncio.Future)]:
            await asyncio.gather(job, return_exceptions=True)
        if _REPAIR in later:
            await self._repair(done)

    def _owe_repair(self, later: list) -> None:
        """A repair owed after the skill's turn (finish); the tasks open with no fault now kept as owed one, made at
        the next repair — closed if a press closed them meanwhile (Tickets.owe_unmade)."""
        if _REPAIR not in later:
            later.append(_REPAIR)
        owe = getattr(self.tickets, "owe_unmade", None)
        try:
            if owe is not None:
                owe()
        except Exception as e:  # noqa: BLE001 — the repair still runs; a task closed meanwhile may then lack its fault
            log.warning("The tasks still without a Kiosk fault could not be kept (%s)", type(e).__name__)

    async def _carry_out(self, res: dict, skill_name: str | None, origin: Origin | None, folder: str | None,
                         skip: list[int] | tuple, later: list | None = None) -> dict:
        done = {"sent": 0, "not_sent": 0, "tickets": 0, "resolved": 0, "unrouted": 0, "edited": 0}
        if not isinstance(res, dict) or not res:
            return done
        # ⚠️ EVERY FAULT OPENED OR CLOSED, IN THE AGENT'S LOG (owner, 2026-11-13: two faults "Cleared" during a restart
        # and the log said nothing): the script's own rows (result.fault_log), one plain line each
        written = [r for r in res.get(R.FAULT_LOG) or [] if isinstance(r, dict)]
        for row, line in zip(written, fault_lines(written, skill_name)):
            log.info("%s", line)
            self.state.log("fault_written", {**row, "skill": skill_name})
        # its visits begun FIRST (visit.Run: the villa told each step, its photos kept, its sheet made), before any copy
        visits = await self.visits.begin(res, lambda iid: self.incidents.name(iid) if self.incidents else "") \
            if self.visits is not None else Run()
        # a visit's story lines FIRST: every copy this result draws or posts lists them (notice.Notices.observe)
        story: dict[int, list[dict]] = {}
        for ln in res.get("seen") or []:
            if isinstance(ln, dict) and str(ln.get("incident_id") or "").isdigit() and ln.get("key") and ln.get("note"):
                story.setdefault(int(ln["incident_id"]), []).append(ln)
        for iid, lines in visits.lines.items():
            story.setdefault(iid, []).extend(lines)
        if self.notices:
            for iid, lines in story.items():
                self.notices.observe(iid, lines)
        # (an alert's fault follows its copies in the tablet's push of its record: kiosk_messages.KioskMessages.fault)
        route = Routing(self.policy())
        items = list(res.get("send") or []) + self.unkept_backups(res)
        # one result's messages are ONE notice of its incident: one history line, its chats together (notice.py)
        # one history line per kind of notice this result sent (owner, 2026-10-11: "Escalated … to Jim, Fabien" — Fabien
        # had only been told his own "Need help" was passed on): {(incident, stage): chats}
        noticed: dict[tuple[int, str | None], list[tuple[int, frozenset]]] = {}

        def notice(iid, stage, chat, roles=frozenset()):
            noticed.setdefault((int(iid), stage), []).append((chat, frozenset(roles)))
        pairs, unrouted = route.deliveries(items, origin)
        pairs = [p for p in pairs if p[0] not in {int(x) for x in skip}]

        def incident_of(item):
            return item.get("incident_id") or (res.get("incident_id") if item.get("keyboard") else None)
        # who each notice is for (notice.Notices.audiences): its incident's "To:", its step's own roles, a report's
        going, told, sent_to = self.notices.audiences(pairs, incident_of) if self.notices else ({}, {}, {})
        # incident → where this result showed it, the last one last: (chat, its step, the roles its "To:" named)
        posted: dict[int, list[tuple[int, str | None, set]]] = {}
        asked: dict[int, list[tuple[int, bool]]] = {}   # incident → (chat, reached) of the facility manager's, with buttons
        # the villa's own messages first (its rule's alert in the group), taken over as the incident's copy there — the
        # roles it is about are the step's, else its priority's, never the chat's (notice.Notices.went_to)
        # a visit's sheet, made once: the copies this result sends carry it (a card sent again rings once, with its
        # picture), the others get it in place (visits.act, below)
        sheets = visits.sheets
        adopted: set[tuple[int, int, str | None]] = set()        # (incident, chat, step) shown by a taken-over copy
        for h in res.get("ha_messages") or []:
            hid, stage = int(h.get("incident_id") or 0), h.get("stage")
            for chat, roles in await self.adopt_ha(h, skill_name, going.get(hid), told.get((hid, stage)),
                                                   sheet=sheets.get(hid)):
                notice(hid, stage, chat, roles)
                posted.setdefault(hid, []).append((chat, stage, going.get(hid) or roles))
                adopted.add((hid, chat, stage))
        # ⚠️ ONE COPY PER CHAT, WHATEVER WROTE IT (architecture review, 2026-10-19): the desk's message of a step a chat
        # already shows as the villa's own, taken over, is not sent there — that copy has the number, the heading and
        # the buttons, and `sync` below keeps every copy equal. Decided here, not in routing: what adoption showed is
        # known only once Telegram answered, and routing's roles (audiences) are what the taken-over copy says
        kept = []
        for chat, item, roles in pairs:
            iid = incident_of(item)
            if iid and (int(iid), chat, item.get("stage")) in adopted:
                if item.get("first_in_line"):
                    asked.setdefault(int(iid), []).append((chat, True))  # the people asked to answer have it
                continue
            kept.append((chat, item, roles))
        pairs = kept
        # ⚠️ A CLOSE REACHES THE TABLET'S FAULT BEFORE ITS CARD (owner, 2026-11-07, #134-P1): the settle below tells the
        # tablet the closed card at once, while the faults were brought up to date only after every Telegram edit — ten
        # seconds in which the tablet's open issue said "Cleared on …" with its Done and Open Ticket buttons. A result
        # that settles an incident and moves its task's fault runs the repair first (the one hand: tickets.repair); the
        # one after the actions still runs, for what they changed
        # ⚠️ LEFT FOR AFTER THE TURN (`later`, owner 2026-12-18, #333): the tablet's card is still pushed with its fault
        # brought up to date first (kiosk_messages.KioskMessages._fault_first: tickets.follow closes the fault of a task
        # the press closed), so the close still reaches the fault before the card, never later than the card's limit
        if res.get("settle") and _moves_faults(res):
            if later is None:
                await self._repair(done)
            else:
                self._owe_repair(later)
        # ⚠️ SETTLED BEFORE THIS RESULT'S MESSAGES ARE POSTED (architecture review 12, 2026-10-09): "Need help" sends the
        # owner a new message with the buttons; settled after it, that message lost them the moment it arrived
        for s in res.get("settle") or []:
            if isinstance(s, dict) and str(s.get("incident_id") or "").isdigit():
                await self.thread.close(int(s["incident_id"]), str(s.get("note") or ""), mark=s.get("mark"),
                                        note_in=s.get("note_in") if isinstance(s.get("note_in"), dict) else None,
                                        final=s.get("final") is True, closed=s.get("closed") is True)
        for item in unrouted:
            done["unrouted"] += 1
            self.state.log("send_unrouted", {"to": item.get("to"), "skill": skill_name})
            log.info("A message for %r had nowhere to go (no Telegram chat of that role in the villa's lists)", item.get("to"))
        for chat, item, roles in pairs:
            text = item.get("text") or ""
            kb = None
            # ⚠️ ITS INCIDENT AS A FIELD (review 7): it was read out of the wording ("#N"), so a reworded reminder
            # lost its buttons. A message with the buttons and no incident of its own is the result's incident's.
            iid = incident_of(item)
            # ⚠️ EVERY MESSAGE ABOUT AN OPEN ALERT HAS ITS BUTTONS, IN EVERY CHAT (owner, 2026-10-10: "the user shall not
            # have to type to reply anything"): the owner's group got the reminder of incident #9 with "Reply Done" and no
            # button — the buttons came only where the skill asked for them. Decided here, for every skill's message.
            if skill_name and iid and (item.get("keyboard") or self.buttons.open(iid)):
                kb = self.buttons.keyboard(iid, chat, skill_name)
            doc = None
            att = item.get("attachment")
            if att:
                from .script_user import plain_file
                from .skills import FILE_NAME
                where = folder or self.out_dir
                path = os.path.join(where, str(att))
                # plain_file: never a link a script left there (the agent, root, would send the file it points to)
                if FILE_NAME.match(str(att)) and where and plain_file(path):
                    doc = path
                else:
                    log.warning("Skill %s attached %r, which is not a file of the out folder: sent without it", skill_name, att)
            # the incident's message in this chat now: the earlier one there goes
            pic = sheets.get(int(iid)) if iid and not doc else None
            mid = await self.poster.post(chat, text, status=item.get("status") or "", roles=roles,
                                   incident=int(iid) if iid else None, keyboard=kb, document=doc,
                                   **({"photo": (base64.b64encode(pic[0]).decode(), "image/jpeg"), "sheet": pic[1]}
                                      if pic else {}),
                                   thread=int(iid) if iid else None, origin=origin, stage=item.get("stage"),
                                   mark=item.get("mark"), also=going.get(int(iid)) if iid else sent_to.get(id(item)),
                                   title=item.get("title"), told=told.get((int(iid), item.get("stage"))) if iid else None,
                                   status_in=item.get("status_in") if isinstance(item.get("status_in"), dict) else None,
                                   # ⚠️ KEPT FOR THE TABLET TOO (ticket 25 of "One inbox"): what the agent says on its own
                                   # (a note, the night check, the digest), not the answer a person asked for in their chat
                                   keep=(item.get("key") or True) if not (origin and origin.holds) else None,
                                   # one version of several (routing.versions): a report's language on the tablet
                                   language=item.get("language"))
            # the people the skill asked to answer (result.message first_in_line) — the skill's, never a role named here
            if iid and kb and item.get("first_in_line"):
                asked.setdefault(int(iid), []).append((chat, bool(mid)))
            if iid:
                # ⚠️ A STEP IS THE ALERT'S WHEREVER IT WAS TOLD (architecture review 2026-11-14 b, card 1): one Telegram
                # refused (a chat that never pressed Start) or Telegram off still reached the tablet (Poster.post), and
                # left out of the history it vanished from the tablet's Status at the next step, from its "To:" and
                # from the Kiosk fault's story
                notice(iid, item.get("stage"), chat, roles or (self.notices.roles_of(int(iid)) if self.notices else ()))
            if not mid:
                done["not_sent"] += 1                         # delivery.py: refused, or Telegram off
                continue
            if iid:
                posted.setdefault(int(iid), []).append((chat, item.get("stage"), going.get(int(iid))))
            done["sent"] += 1
            done.setdefault("messages", {})[chat] = mid          # each chat's message: a page's buttons go under it
            if item.get("key") and not iid:
                # a message a later result may rewrite (result.edit): where it went, its title and its "To:" as sent
                self.state.keep_message(item["key"], chat, {"mid": int(mid), "title": item.get("title") or "",
                                                            "to": self.poster.to_line(chat, roles, sent_to.get(id(item)))})
        for e in res.get("edits") or []:
            done["edited"] += await self.rewrite(e, skill_name)
        recorded: dict[int, int] = {}                        # incident → the steps this result added to its history
        # when each step happened, when the desk says (a visit's alert taken over late: when the villa sent it)
        at_of: dict[tuple[int, str | None], datetime] = {}
        # since when a step's problem lasts, when the desk says (a lasting repeat: its line counts from its close)
        since_of: dict[tuple[int, str | None], str] = {}
        for x in list(res.get("ha_messages") or []) + list(res.get("send") or []):
            iid_x = (x or {}).get("incident_id") if isinstance(x, dict) else None
            if str(iid_x or "").isdigit() and x.get("since"):
                since_of[(int(iid_x), x.get("stage"))] = str(x["since"])
            if str(iid_x or "").isdigit() and x.get("at"):
                try:
                    at_of[(int(iid_x), x.get("stage"))] = datetime.fromisoformat(str(x["at"]))
                except ValueError:
                    pass
        if self.notices:
            for (iid, stage), chs in noticed.items():
                recorded[iid] = recorded.get(iid, 0) + self.notices.record(iid, stage, chs, at=at_of.get((iid, stage)),
                                                                           since=since_of.get((iid, stage)))
        # ⚠️ ONE INCIDENT, ONE PICTURE (owner, 2026-10-11): a reminder went to the facility manager only, and the group's
        # copy kept "(new)" and the first alert — every other copy now shows what was just sent, quietly
        for iid, shown_in in posted.items():
            last_chat, last_stage, last_also = shown_in[-1]
            latest = self.thread.parts(iid, last_chat)          # the copy just sent there
            # ⚠️ EVERY COPY THE STEP IS MEANT FOR (owner, 2026-11-20, live #201, reversing 2026-11-07 #146-P2 "every
            # copy at every change"): the owner's group, joined at the escalation, was edited at every still-there
            # alert to the facility manager. Every copy of a chat the step is for shows it, quietly; the others stay
            # as they were (notice.Notices.meant), a close still reaching them (IncidentThread.close)
            # this result's own steps of the incident: its bottom line says them, the history above them never.
            # ⚠️ COUNTED AS RECORDED (architecture review 22, card 1): counted here by its own rule, the villa's late
            # all-clear of an alert closed and watched out was 1 step that Notices.record never added, and every other
            # chat and the tablet lost the close's line ("✅ Closed on …: it did not come back within 1h")
            steps_now = recorded.get(iid, 0)
            # each chat's heading as the copy just sent was headed, the chat's own steps listed (notice.heading: one)
            head_for = (lambda c, said, i=iid, st=last_stage, al=last_also, n=steps_now:
                        self.notices.heading(c, i, stage=st, also=al, before=n, said=said)) if self.notices else None
            # a step whose line stays in the Status (Step.listed: a stronger signal) is a line the copies just sent did
            # not hold yet (drawn before it was recorded): they are drawn again too, quietly
            # and a visit's alert (notice.stays)
            hist = self.notices.state.incident_history(iid) if self.notices else []
            listed = any(stays({"stage": st}, hist) for (i, st) in noticed if i == iid)
            if latest is not None:
                await self.thread.sync(iid, latest, skip=set() if listed else {c for c, _s, _a in shown_in},
                                       head_for=head_for, only=(lambda c, i=iid, n=steps_now: self.notices.meant(i, c, n))
                                       if self.notices else None, keyboard=(
                    lambda c, i=iid: self.buttons.keyboard(i, c, skill_name)) if skill_name and self.buttons.open(iid) else None)
        # the tablet's card told again once this result's steps are recorded: its "To:" names whom they went to, even
        # when no other chat's copy was redrawn (the one chat it went to refused it: its card was told before the record)
        if self.thread is not None:
            for iid in recorded:
                self.thread.retell(iid)
        # ⚠️ THE TABLET'S FAULT AS SOON AS TELEGRAM'S COPIES ARE (owner's screenshots, 2026-11-07, #142): the step's lines
        # ("alert sent again (to: …)") reached the tablet's card 10s to 12s after Telegram, the repair waiting on the
        # siren's request, the sheet's pictures and the villa told; brought up to date now, beside them
        slow = res.get("siren_gate") or any(isinstance(a, dict) and a.get("action") in (REDRAW, SHEET, TELL_VILLA, CLEAR_REPLIES)
                                            for a in res.get("actions") or [])
        early = background.run(self._repair(done), "fault repair", finish=True) \
            if self.tickets is not None and noticed and slow and _moves_faults(res) else None
        # ⚠️ AN ALERT NOBODY ASKED TO ANSWER RECEIVED (architecture review 25): Telegram refused every chat of the people
        # first in line (a person who never pressed Start) — the alert desk hands it on at its next tick, never 45
        # minutes later. Only a REFUSED chat counts: Telegram switched off is not "unreachable". Who is first in line is
        # the skill's word (first_in_line, architecture review 2026-10-15), not a role this engine knows
        refused = set(self.state.unreachable())
        for iid, tried in asked.items():
            if not any(ok for _, ok in tried) and all(chat in refused for chat, _ in tried):
                if self.incidents is not None:
                    self.incidents.unreached(iid)
                log.warning("Incident #%s: no chat of the people asked to answer received it — handed on", iid)
        # the siren's request, start to end (siren.Request: when it is asked, who hears of an intrusion when it cannot be);
        # a visit's card this result put in a chat rang already: the question is put on it quietly there (the thread
        # remembers where, IncidentThread.one_result)
        gate = res.get("siren_gate") or {}
        visit = int(gate["visit"]) if isinstance(gate, dict) and str(gate.get("visit") or "").isdigit() else None
        asked_now = await self.siren.gate(gate, origin=origin)
        await visits.after_siren(visit, bool(asked_now.get("asked")))
        # ⚠️ ONE HAND MOVES THE CARDS (architecture review, 2026-10-15): a script's fault actions were carried out here,
        # and the repair worked the same cards out from the tasks — two routes, a 2-day "redo the close" window for when
        # the first failed, and a person's Done that could meet the agent's close. A fault about a task is now the
        # repair's (tickets.repair: Problems.card, at once); only a fault with no task (a chat's) is made here.
        # ⚠️ A TASK'S FAULT ACTION CARRIES NOTHING TO READ (architecture review, 2026-10-19): a skill says
        # result.faults_changed(); the older shapes — ticket with a task_id, ticket.resolve, ticket.reopen, their words
        # unread — still come from a starter skill edited on a villa (updates keep it), and mean the same.
        faults_moved = _moves_faults(res)
        for n, a in enumerate(res.get("actions") or []):
            if isinstance(a, int) and not isinstance(a, bool):
                continue        # a task id: an edited desk adding Problems.settle's return to its actions (_moves_faults)
            kind = (a or {}).get("action")
            try:
                if _task_fault(a):
                    pass                                                    # the repair below (_moves_faults)
                elif kind == "ticket":
                    if await self.tickets.create(a.get("summary", ""), a.get("entity_id") or None, a.get("note") or None):
                        done["tickets"] += 1
                elif kind == REDRAW and str(a.get("incident_id") or "").isdigit() and self.thread is not None:
                    # a visit's step no stronger than the ones before: every copy edited, no sound, with its story as
                    # it stands NOW (⚠️ architecture review of 2026-11-10: the headings taken before the siren's
                    # question drew the card again without its siren line and with the photos counted before its
                    # snapshots)
                    iid = int(a["incident_id"])
                    done["edited"] += await self.thread.reheaded(
                        iid, self.notices.observe(iid, []) if self.notices else {}, a.get("body"))
                elif await visits.act(n, a):
                    pass                                                    # a visit's (visit.Run.act)
                elif kind == QUIET_RULE:
                    # chased by VESTA, or "Not a problem": the rule repeats its alert no more (actions.quiet_rule)
                    await self.actions.quiet_rule(str(a.get("rule_id") or ""), str(a.get("run") or ""),
                                                  a.get("minutes"), a.get("entities"), a.get("priority"))
                elif kind == TAKE_ON and str(a.get("incident_id") or "").isdigit():
                    # Open Ticket on Telegram (owner, 2026-11-05): the Kiosk's own take-on, or a plain answer and the
                    # buttons back — never a press that looks taken and is not
                    iid = int(a["incident_id"])
                    if await self.tickets.take_on(iid, str(a.get("by") or "")):
                        done["tickets"] += 1
                    elif self.thread is not None:
                        await self.thread.unsettle(iid, KIOSK_UNREACHED, lambda c, i=iid: self.buttons.still(i, c))
                else:
                    self.state.log("action_ignored", {"action": kind, "skill": skill_name})
                    log.warning("Skill %s asked for an action this agent does not know: %s", skill_name, kind)
            except Exception as e:  # noqa: BLE001
                self.state.log("action_failed", {"action": kind, "error": f"{type(e).__name__}: {str(e)[:error_short_chars()]}"})
                log.warning("action %s failed (%s: %s)", kind, type(e).__name__, e)
        if later is not None:
            # the fault saves after the skill's turn (finish): the repair started above, then the one for the actions
            if early is not None:
                later.append(early)
            if faults_moved:
                self._owe_repair(later)
            return done
        if early is not None:
            await early
        if faults_moved:
            await self._repair(done)
        return done

    async def _repair(self, done: dict) -> None:
        """The Kiosk's faults brought up to date from the tasks (tickets.repair), counted in `done`."""
        try:
            with timings.part(timings.FAULTS):
                moved = await self.tickets.repair()
            done["tickets"] += moved.get("created", 0) + moved.get("reopened", 0)
            done["resolved"] += moved.get("resolved", 0)
        except Exception as e:  # noqa: BLE001 — the next repair (5 minutes) does it
            log.warning("The Kiosk's faults could not be brought up to date (%s: %s)", type(e).__name__, e)

    async def adopt_ha(self, h: dict, skill_name: str | None = None, also=None, told=None,
                       sheet: tuple[bytes, str] | None = None) -> list[tuple[int, set[str]]]:
        """Home Assistant's messages of one automation run become incident messages (outcome key ha_messages). `also`:
        the roles the incident's other messages of this result go to; `told`: those of this same step; `sheet`: the
        visit's sheet (jpeg, fingerprint), the picture of a card sent in place of one gone from its chat. Returns each
        chat taken over with the roles the copy there is about (notice.Notices.went_to)."""
        ctx, iid, text = (h or {}).get("context"), (h or {}).get("incident_id"), (h or {}).get("text") or ""
        named = (h or {}).get("messages")
        if not ((ctx or named is not None) and str(iid or "").isdigit() and text):
            return []
        # the villa's announcement of this run (or of its visit, by its key) gives way to the incident's card on the
        # tablet, whatever Telegram did
        if self.thread is not None:
            for run in ([str(ctx)] if ctx else []) + [str(t) for t in (h.get("takes") or [])]:
                self.thread.taken(int(iid), run)
        if h.get("alone"):
            # ⚠️ THE VILLA'S CARDS ARE FINAL (owner's drill, 2026-11-07, #138): a visit that ended while VESTA was away is
            # the tablet's one card, drawn as every copy is (its heading, its story, its words), no chat's message touched
            if self.thread is not None and self.notices:
                p = self.notices.card(0, int(iid), h.get("stage"), (), "", stands=(h.get("status") or "", None), body=text)
                self.thread.tell(int(iid), p)
            return []
        # ⚠️ ABOUT AN ALERT CLOSED ALREADY (owner, 2026-12-12, #308): every card stays where it is and says what happened
        # after its close, quietly; the villa's own message of it goes (closed_already.py, the one rule)
        late = happened(h) if self.closed is not None else None
        if late:
            await self.closed.said(int(iid), h)
        if named is not None:
            # the cards the villa's record names, never the run's messages; a chat already holding a copy of the
            # incident keeps it (`held`: its card, or one that replaced the card named)
            found = [(int(c), int(m)) for c, m in named
                     if self.thread is None or not self.thread.held(int(iid), int(c), int(m))]
        else:
            found = self.state.ha_sent(ctx)
            for wait in HA_SENT_WAIT_S:
                if found:
                    break
                await asyncio.sleep(wait)
                found = self.state.ha_sent(ctx)
            # ⚠️ NEVER A MESSAGE THE THREAD ALREADY REPLACED (owner, 2026-11-06, #125-P1 at 18:53): the all-clear of a run
            # named the card its reminder had replaced; taken over, the live copy was deleted for a message gone
            found = [(c, m) for c, m in found
                     if self.thread is None or not self.thread.replaced(int(iid), c, m)]
            # ⚠️ NEVER ANOTHER ALERT'S CARD (review, 2027-01-02): two alerts of one run share its messages; the second took
            # the first one's over, and the first was gone from the chat
            found = [(c, m) for c, m in found if not self.state.others_card(int(iid), c, m)]
        out = []
        if late:
            # the villa's message of it goes where a chat holds a card, which stays its one message; a lasting repeat
            # told on a card is its step there all the same (its Status line, recorded by the caller)
            found, repeated_in = await self.closed.villa_messages(int(iid), h, found)
            out += [(c, self.notices.went_to(int(iid), c, told, also) if self.notices else set(told or ()))
                    for c in repeated_in]
        if h.get("unchanged") and self.thread is not None:
            # ⚠️ A BLINK CHANGES NOTHING (owner, 2026-12-31, #398: "Still there: 20 times"): each card stays as it is
            held_in = [(c, m) for c, m in found if await self.thread.leaves_card(int(iid), c, m, look=True)]
            found = [x for x in found if x not in held_in]
            if held_in and not found:
                return out
        for chat, mid in found:
            # Home Assistant's own alert, taken over: the incident's text, the earlier messages' times, its buttons
            kb = self.buttons.keyboard(int(iid), chat, skill_name) if skill_name and self.buttons.open(iid) else None
            # "{time}" in its status: the villa's time now, as every message of the agent's writes it (layout.fill_time)
            now = datetime.now(timezone.utc)
            status = layout.fill_time(h.get("status"), now, self.poster.tz)
            status_in = {k: layout.fill_time(v, now, self.poster.tz) for k, v in (h.get("status_in") or {}).items()
                         if isinstance(v, str)} if isinstance(h.get("status_in"), dict) else {}
            # ⚠️ "TO:" FOLLOWS THE PRIORITY (owner, 2026-10-17, reversing 2026-10-16's #43 knowingly): the rule's own
            # message is about the roles this step goes to, else those its priority reaches — never the roles of the
            # chat the rule posts in (a P3's message in the owner's group read "To: Owner")
            roles = self.notices.went_to(int(iid), chat, told, also) if self.notices else set(told or ())
            # ⚠️ THE CLOSE IT SHOWS, WORD FOR WORD (owner, 2026-11-05, #118): "Not a problem" pressed at 00:19, the
            # rule's own all-clear at 00:27 rewrote the card "Cleared on 00:27. Watch 1h" — the person's close gone
            held = self.closed.stands(int(iid), chat) if late else None
            if self.notices:
                # ⚠️ IN THE CHAT'S LANGUAGE (owner, 2026-10-23): the villa's own message is English (its template); taken
                # over, its Status reads as the chat's other copies do, and the step is kept for the next redraw
                # (notice.Notices.card: the one drawing of a card's first copy)
                p = self.notices.card(chat, int(iid), h.get("stage"), roles, status, status_in, now, also=also,
                                      body=text, stands=held)
            else:
                p = layout.parts(body=text, status=held[0] if held else status, head="")
                if held and held[1]:
                    p["said"] = held[1]
            status = p["status"]
            # its own words in the chat's language, as any card of the incident (translation.py): known, it is taken over
            # translated; not yet, as written, and translated once recorded — never waited for
            if p.get("said"):
                p = self.thread.own_words(int(iid), chat, p)
            if not await self.thread.adopt(int(iid), chat, mid, p, keyboard=kb):
                # ⚠️ NO LONGER IN ITS CHAT (owner's drill #129: the group's card deleted there): the chat gets the
                # incident's own copy instead — its one message about it — never a dead id kept as its card
                if named is not None and await self.poster.post(
                        chat, text, status=status, roles=roles, incident=int(iid), keyboard=kb, thread=int(iid),
                        stage=h.get("stage"), also=also, told=told, status_in=status_in or None,
                        **({"photo": (base64.b64encode(sheet[0]).decode(), "image/jpeg"), "sheet": sheet[1]}
                           if sheet else {})):
                    out.append((chat, roles))
                continue
            # ⚠️ TAKEN OVER, IT IS THE AGENT'S (2026-10-17): a press is handled only on the agent's own messages, and this
            # one carries its Done / Need help — never remembered, a press on the rule's first copy was left unanswered
            self.state.remember_message(chat, mid)
            out.append((chat, roles))
        if not found:
            log.info("Incident #%s: no Home Assistant message of its run to take over", iid)
        return out


def _task_fault(a) -> bool:
    """A script's action that says a task's fault moved: result.faults_changed(), or an older shape (ticket with a
    task_id, ticket.resolve, ticket.reopen) a starter skill edited on a villa still writes."""
    kind = (a or {}).get("action") if isinstance(a, dict) else None
    return kind == FAULTS_CHANGED or (kind in ("ticket", "ticket.resolve", "ticket.reopen")
                                      and (kind != "ticket" or bool(a.get("task_id"))))


def _moves_faults(res: dict) -> bool:
    """Does result `res` move a task's Kiosk fault (its top-level FAULTS_CHANGED, a task id among its actions, or a
    task's fault action: _task_fault)? Then the repair runs (Outcome.carry_out)."""
    return bool(res.get(FAULTS_CHANGED)) or any(
        (isinstance(a, int) and not isinstance(a, bool)) or _task_fault(a) for a in res.get("actions") or [])
