"""The VESTA Agent, one process: Home Assistant's events in, Telegram and the Kiosk out.

What comes in (ha_events.py, one listen-only Home Assistant websocket):
  vesta_critical_event                  the alert desk (the skills' `on_event`)
  telegram_text / _command / _callback  what Home Assistant receives on the villa
                                        bot: messages and button presses for the agent
  telegram_attachment                   a voice message: the skill that handles
                                        `voice_message` prepares its audio and its
                                        plan, transcriber.py writes it out (Whisper
                                        directly, or Home Assistant's speech-to-text)
What goes out: Telegram messages (telegram.py, send only), Kiosk heartbeat and
Facility tickets (kiosk.py), and — only after a person presses Approve — a service
call through the HA MCP sidecar (actions.py). And one read that HA MCP cannot do:
a voice message's audio to Home Assistant's speech-to-text (/api/stt), which
changes nothing in the villa, and the Whisper app asked directly (no token).

Runs without the model (code only, zero tokens): alert intake, the 5-minute chase,
the ladder buttons (Done / Need help), approvals, execution and
read-back, the knowledge pack, the night's checks. With the model: conversations,
and the scheduled jobs that need words (the skills' `prompt:` jobs).
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import signal
import subprocess
import sys
import threading
import time
import dataclasses
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from . import button_data, intake, press, requests_box, script_run, script_user, tablet, tool_access, usage_log
from .press import Press
from .ask_health import AskHealth
from .ai_link import AiLink
from . import allowance, background, runner
from .ai_jobs import AiJobs
from .briefing import Briefing, run_check, skill_checks
from .chat_facts import ChatFacts
from .chat_jobs import ChatJobs
from .in_progress import FAILED, InProgress
from .incidents import Incidents
from .siren import Siren
from .actions import Actions, related_entities
from .delivery import Delivery
from .config import STARTER_DIR
from .ha_events import CONTEXT_KEY, REGISTRY_EVENTS, WATCHED, HaEvents
from . import layout
from .approvals import Approvals
from .posting import Poster
from .translation import Translations, incident_names, villa_names
from .villa_messages import VillaMessages
from .incident_thread import IncidentThread

from .housekeeping import open_incidents, tidy
from .cadence import Every
from .kiosk import Kiosk, KioskError, message_retry_s, message_timeout_s, one_read
from . import timings
from .kiosk_messages import KioskMessages
from .kiosk_owed import KioskOwed
from .alert_buttons import AlertButtons
from .outcome import Outcome
from vesta_shared import occupancy
from vesta_shared import villa_recipients
from .voice import TelegramAudio, Voice
from .transcriber import villa_entity_ids
from . import answering, missed_at_start, speech
from .tickets import Tickets
from .policy import Policy, problems as policy_problems
from .roster import NOT_LISTED, Person
from .ai_outage import AiOutage
from .kiosk_saves import SavesRefused
from .standstill import Standstill
from .alert_intake import AlertIntake
from .routing import Origin
from .scheduler import Scheduler, every as scheduler_every
from .command_offers import CommandOffers
from .command_request import Request, Requests
from vesta_shared.alert_watch import all_clear
from vesta_shared.limits import limit
from vesta_shared.messaging import SIREN_TITLE
from vesta_shared.press_words import press_answer
from vesta_shared.timeutil import moment
from .fault_offers import FaultOffers
from .skills import SEEDED, Skills, script_env
from .state import State
from .telegram import Telegram, TelegramError
from .tools import Toolbox, scrub
from .turn import Turns
from .turn_reply import TurnReply
from .notice import Notices

log = logging.getLogger("vesta")

#: How often one alert is handled again when its handling did not end (unfinished_alerts)
ALERT_TRIES = 3


class Stopped(dict):
    """The empty result of a skill's script that stopped (run_code_job), told from one that had nothing to say."""

#: Commands the agent answers. Any other command belongs to Home Assistant's automations.
def _now_local(tz: str) -> datetime:
    return datetime.now(ZoneInfo(tz))


def _pretty(entity_id: str) -> str:
    obj = entity_id.split(".", 1)[-1]
    return obj.replace("_", " ").strip().capitalize()




def pack_needs_build(path: str) -> bool:
    """Build the knowledge pack at start: none yet, unreadable, built before it kept Home Assistant's devices, or by
    older rules (knowledge_pack.PACK_RULES: hidden entities still in it).

    ⚠️ A FORMAT CHANGE CARRIES ITS MIGRATION (0.6.108): an older pack has no devices, and the reports would list
    sensors instead of devices until the 01:30 rebuild."""
    from vesta_shared.knowledge_pack import PACK_RULES, KnowledgePack
    pack = KnowledgePack.read(path)
    return pack is None or not pack.devices or pack.rules < PACK_RULES


#: How often the agent reads the VESTA Kiosk's faults (one closed in the Cockpit settles its alert's messages).
KIOSK_EVERY_S = 300
#: A person's presses on the Kiosk's cards this close together are read as one (the wake, Vesta.records_changed)
RECORDS_GROUP_S = 10.0
#: How long a stop waits for the work already running to finish before cutting it (main): well inside the host's
#: 20 s grace (vesta-agent.yaml stop_grace_seconds) and the Supervisor's 30 s.
STOP_FINISH_S = 5.0


def photo_max_bytes() -> int:
    """The largest photo the AI is shown: the Anthropic API takes an image of at most 5 MB."""
    return limit("telegram.photo_bytes", 5242880, unit="bytes", group="ai", lo=102400, hi=5242880,
                 says="Maximum size of photos analyzed by the AI (AI maximum: 5 MB).",
                 reached="Photo not analyzed; the user is requested to resend or describe it.",
                 told="person")


def _seconds_since(iso) -> float | None:
    """Seconds from a moment the add-on wrote (ISO, with its zone) to now; None when it wrote none it can be read from."""
    try:
        at = datetime.fromisoformat(str(iso).replace("Z", "+00:00"))
    except (TypeError, ValueError):
        return None
    return (datetime.now(timezone.utc) - at).total_seconds() if at.tzinfo else None



class Vesta:
    def __init__(self, settings, telegram: Telegram | None = None, reader=None, writer_factory=None,
                 kiosk: Kiosk | None = None, skills: Skills | None = None):
        from vesta_shared.ha_client import McpClient  # noqa: WPS433

        self.s = settings
        self.state = State(settings.state_path)
        # the skills the villa switched off (policy.yaml skills_off) are not loaded: no schedule, no hook, not read
        self.skills = skills or Skills(settings.skills_dir, os.path.join(STARTER_DIR, "skills"),
                                       off=lambda: self.policy().skills_off)
        # a skill's words the engine draws (the visit's "monitoring until …") are the villa's copy, as edited there
        from vesta_shared import skill_words
        skill_words.use(self.skills.folder)
        self._policy: Policy | None = None
        # one reading of the villa's devices at a time (the night's, the start's, one after a registry change)
        self._pack_lock = threading.Lock()
        self._devices_due: float | None = None
        self._devices_task: asyncio.Task | None = None
        self.reader = reader or McpClient(settings.ha_mcp_url, settings.timezone, write=False)
        # an alert handed over, taken in before the alert desk reads it (the reader asked each time: tests replace it)
        self.intake = AlertIntake(self.state, lambda: self.reader)
        #: the Automations tab's own client, the only one that may write a package file (read_guard.PAGE_TOOLS)
        self.packages_factory = lambda: McpClient(settings.ha_mcp_url, settings.timezone, packages=True)
        self._automations_lock = asyncio.Lock()
        self.writer_factory = writer_factory or (lambda: McpClient(settings.ha_mcp_url, settings.timezone, write=True))
        if telegram is not None:
            self.tg = telegram
        elif settings.telegram_enabled and settings.telegram_bot_token:
            self.tg = Telegram(settings.telegram_bot_token)
        else:
            self.tg = None
        cf = {}
        if settings.cf_access_id and settings.cf_access_secret:
            cf = {"CF-Access-Client-Id": settings.cf_access_id, "CF-Access-Client-Secret": settings.cf_access_secret}
        self.cf_headers = cf
        self.kiosk = kiosk if kiosk is not None else Kiosk(settings.kiosk_url, settings.kiosk_token, cf)
        if isinstance(self.tg, Telegram):
            # an alert's "#288-P1" links to its card in the VESTA UI, at the address the Kiosk last said (Kiosk.origins)
            self.tg.origin = lambda: self.kiosk.origin
        # everything that reaches a chat, and whether it did (delivery.py)
        # what runs, for whom, what it promised, whether its result arrived — and what a stop cut (in_progress.py)
        self.work = InProgress(self.state, settings.timezone)
        # a tablet's conversation (tablet.py, ticket 21 of "One inbox"): Delivery's second sink, and the inbox it is asked in
        # what the Kiosk did not take — an alert card for the tablet, a conversation turn — owed and written again at the
        # housekeeping pass, kept across a restart (kiosk_owed.py)
        self.owed = KioskOwed(self.state, message_retry_s)
        self.tablet = tablet.Tablet(self.kiosk, self.state, owed=self.owed)
        self.delivery = Delivery(self.tg, self.state, self.policy, self.work, tablet=self.tablet)
        self.delivery.on_unreachable = self._tell_unreachable
        # what is happening for a chat beyond its conversation, told to the AI with each message there (chat_facts.py)
        # the alert desk's incidents, as the engine reads them: ONE reader handed to every module that asks (architecture
        # review round 16: four were built, by app and by the alert buttons)
        self.incidents = incidents = Incidents(settings.store_path)
        self.chat_facts = ChatFacts(self.state, self.work, settings.timezone, closed=incidents.closed, name=incidents.name)
        self.actions = Actions(self.policy, self.state, self.writer_factory, names=self.name_of,
                               related=lambda ids: related_entities(self.pack(), self.reader, ids),
                               executed=lambda *a: self.siren.executed(*a), tablet_keeps=lambda: self.kiosk.enabled,
                               # who is in the villa, read live from the Kiosk's pick (the siren's request, at the press)
                               villa_now=lambda: occupancy.siren_now(self.reader, self.s.pack_path))
        self.siren = Siren(self.policy, self.state, self.actions, self._tell_owner_siren)
        # a script's result carried out (outcome.py), with the alert buttons and the Kiosk's tickets as their own modules
        # the heading of every message the agent sends on its own (notice.py): who it is for, the incident, its history
        self.notices = Notices(self.state, self.policy, settings.timezone, name=incidents.name,
                               closed=incidents.closed, runs=incidents.runs, reaches=incidents.reaches,
                               watching=incidents.watching, began=incidents.began,
                               monitored_until=incidents.monitored_until)
        # every message written on Telegram is also kept for the tablet, in the background (kiosk_messages.py): the thread
        # keeps an alert's and an approval's, the poster a note sent on its own
        # an alert's record carries its fault with it: brought up to date just before (tickets.follow, built below)
        self.messages = KioskMessages(self.kiosk, message_timeout_s, self.owed,
                                      fault=lambda iid: self.tickets.follow({iid}))
        # what each chat shows of an incident (incident_thread.py), and an alert's buttons and their press: its words (each
        # chat's heading, Status and language) are the notices'; an alert card's own words are drawn by the translations,
        # which are built on the thread (hence the late lookup)
        self.thread = IncidentThread(self.state, settings.timezone, edit=(self.delivery.edit if self.tg else None),
                                     delete=(self.delivery.delete if self.tg else None), words=self.notices,
                                     name=incidents.name, mirror=self.messages.keep,
                                     translations=lambda: self.translations,
                                     media=(self.delivery.edit_media if self.tg else None),
                                     # every copy it sends, Telegram off too: the send logs it skipped, the tablet's
                                     # conversation still gets it, and the tablet's card is told (deliver)
                                     send=self.delivery.send_said)
        self.buttons = AlertButtons(state=self.state, skills=self.skills, incidents=incidents,
                                    thread=self.thread, run_job=self.run_code_job, facts=self.chat_facts,
                                    siren=lambda iid, chat: self.visits.siren(iid, chat))
        self.tickets = Tickets(kiosk=self.kiosk, state=self.state, store_path=settings.store_path,
                               timezone=settings.timezone,
                               story=lambda iid: self.notices.story(iid),
                               # every copy says the take-on, keeping the buttons that still apply (owner, 2026-11-05)
                               restate_alert=lambda iid, said: self.thread.restate(
                                   iid, said, keyboard=lambda chat: self.buttons.still(iid, chat)),
                               rechecked=lambda: {r for sk in self.skills.all().values() for r in sk.rechecks},
                               nightly_at=self.nightly_at)
        # a fault offered in a chat, start to end (fault_offers.py, review 32)
        self.requests = Requests(self.state, self.skills)   # a command skill's request, its turns (command_request.py)
        # the AI answers one person, and one chat, may get within the window (allowance.py)
        self.answers_pace = allowance.Pace(allowance.answers_per_person, allowance.answers_per_chat)
        self.fault_offers = FaultOffers(self.state, self.delivery, self.tickets,
                                        lambda chat: self.s.in_folder(f"chats/{chat}").out_dir, facts=self.chat_facts)
        # a voice message's words (voice.py): the skill prepares the audio and the plan, transcriber.py runs it
        self.voice = Voice(self.s, self.skills, self.code_command, self.delivery.send, self.state, self.cf_headers,
                           entity_ids=lambda: villa_entity_ids(self.reader))
        # the villa's own voice, for the answer to a question spoken on the tablet (speech.py, ticket 24 of "One inbox")
        self.aloud = speech.Aloud(self.s, self.reader, self.tablet, self.state, self.skills, self.code_command,
                                  self.cf_headers)
        # putting one message in one chat (posting.py): the alerts and the approval requests both use it
        # an alert card's own words in each chat's language, learnt once per sentence pattern (translation.py)
        self.translations = Translations(self.state, skills=self.skills, settings=settings,
                                         names=lambda iid: incident_names(
                                             self.pack(), ents := incidents.entities(iid), self.state.entity_names(ents)),
                                         thread=self.thread)
        self.villa_messages = VillaMessages(self.state, self.translations, lambda chat: self.notices.lang(chat),
                                            self.delivery.edit, names=lambda: villa_names(self.pack(), self.state.all_entity_names()))
        self.poster = Poster(send=self.delivery.send, thread=self.thread, notices=self.notices,
                             timezone_name=settings.timezone, edit=self.delivery.edit,
                             mirror=self.messages.keep)
        # a job asked for in a chat, start to end (chat_jobs.py); what it tells a chat goes titled, through the poster
        self.chat_jobs = ChatJobs(self.delivery, self._safe, self.work, facts=self.chat_facts, poster=self.poster)
        # a visit of the villa's presence automation (visit.py): its sheet, the villa told, its siren in its story
        from .outcome import camera_photo
        from .photo_pick import Picker
        from .visit import Visits
        # the best photo of a step's burst (photo_pick.py): the villa's model, else change detection
        self.photo_pick = Picker(settings=settings, state=self.state, skills=self.skills)
        self.visits = Visits(state=self.state, thread=self.thread, notices=self.notices,
                             photo=lambda cam: camera_photo(self.reader, cam), out_dir=settings.out_dir,
                             timezone_name=settings.timezone, tell=self.actions.tell_villa, name=self.name_of,
                             withdraw=lambda aid: self.approvals.withdraw(aid), album=self.delivery.album,
                             keyboard=lambda iid, chat: self.buttons.still(iid, chat), pick=self.photo_pick.choose,
                             record=self.intake.visit_record)
        # an approval request from start to end (approvals.py); the siren's gate asks through it too
        self.approvals = Approvals(state=self.state, policy=self.policy, actions=self.actions, thread=self.thread,
                                   post=self.poster.post, timezone_name=settings.timezone, safe=self._safe,
                                   edit=self.delivery.edit, tablet_keeps=lambda: self.kiosk.enabled, visits=self.visits)
        # what the AI is told before it answers (briefing.py): the skills' status checks, the chat's facts, the question;
        # where it was written: a chat's label, else a tablet's conversation (tablet.WHERE), which chat_label says by
        # naming none — one tablet test, not a second copy (architecture review round 10)
        self.briefing = Briefing(checks=lambda: skill_checks(self.skills), run=run_check(self.s, self.state),
                                 approvals=lambda: self.approvals.now() if self.policy().act_enabled else None,
                                 facts=self.chat_facts, where=lambda cid: self.policy().roster.chat_label(cid) or tablet.WHERE)
        # what follows every answer, in its order (answering.py)
        self.answering = answering.Answering(self.delivery, self.fault_offers, self.approvals, self.chat_jobs,
                                             self.tablet.later, self.aloud)
        self.outcome = Outcome(policy=self.policy, state=self.state, send=self.delivery.send, actions=self.actions,
                               tickets=self.tickets, buttons=self.buttons, thread=self.thread,
                               notices=self.notices, out_dir=settings.out_dir, timezone_name=settings.timezone,
                               poster=self.poster, ask=self.approvals.ask, incidents=incidents, visits=self.visits)
        self.server_tools: list[dict] = []
        # the reports (ai_jobs.py): run, made without the AI, started from a chat
        # one AI turn, decided once: its tools by who asks, its brain, limit, record and folder (turn.py)
        # what stops a question asked in the VESTA UI, told to the Kiosk with each heartbeat (ask_health.py)
        # whether the AI can answer now: one memory, told by every run of the AI (runner.LINK) and its own look
        self.ai_link = AiLink(settings.anthropic_api_key)
        runner.LINK = self.ai_link
        self.ask_health = AskHealth(self.reader, self.ai_link)
        # the owner told on Telegram that the AI cannot answer, and that it answers again (ai_outage.py)
        self.ai_outage = AiOutage(self.state, self.policy, lambda res, **kw: self.outcome.carry_out(res, **kw))
        # ...and that the VESTA UI keeps refusing the agent's saves, and takes them again (kiosk_saves.py)
        self.saves_refused = SavesRefused(self.kiosk.saves, self.state, self.policy,
                                          lambda res, **kw: self.outcome.carry_out(res, **kw), settings.timezone)
        # ...and that the agent itself keeps standing still, and runs normally again (standstill.py)
        self.standstill = Standstill(self.state, self.policy, lambda res, **kw: self.outcome.carry_out(res, **kw),
                                     settings.timezone)
        self.voice.transcriber.spoken = self.ask_health.spoken     # a spoken question heard, or not, is news too
        self.turns = Turns(settings, self.state, self.policy, server_tools=self._server_tools, toolbox=self.toolbox,
                           system_prompt=self.system_prompt, tell_owner=self.ai_outage.tell, safe=self._safe)
        self.jobs = AiJobs(settings, self.state, self.policy, self.skills, self.delivery, self.chat_jobs, self.outcome,
                           turns=self.turns, safe=self._safe)
        # a command skill a reply names, offered as a button and run as if typed (command_offers.py)
        self.command_offers = CommandOffers(self.state, self.skills, self.gate, self.handle_message, self.delivery)
        self.turn_reply = TurnReply(jobs=self.jobs, state=self.state, fault_offers=self.fault_offers,
                                    approvals=self.approvals, command_offers=self.command_offers)
        self.bot_username: str | None = None
        self._locks: dict[int, asyncio.Lock] = {}
        # how often housekeeping reads the Kiosk's faults and the villa's lists of who gets the messages: every
        # KIOSK_EVERY_S, the first at once (cadence.Every: a 0.0 start waited 5 minutes on a machine up for less)
        self._unfinished: asyncio.Task | None = None       # unfinished_alerts running now
        self.kiosk_faults_every, self.recipients_every = Every(KIOSK_EVERY_S), Every(KIOSK_EVERY_S)
        self._recipients_lock = threading.Lock()
        self._records = None              # the wake's read of the Kiosk's faults: running, and pressed again since
        self._values_said: str | None = None   # tell_villa_values: what the log last said
        self.scheduler: Scheduler | None = None
        self._pack = None
        self._pack_mtime = None

    # ------------------------------------------------------------------ policy and names
    def policy(self) -> Policy:
        """policy.yaml (Settings.policy, the one cache of it); what is wrong in it logged once per change."""
        pol = self.s.policy()
        if pol is not self._policy:
            self._policy = pol
            for p in policy_problems(pol.raw):
                log.warning("policy.yaml: %s", p)
        return pol

    def pack(self):
        """The knowledge pack, read again when a rebuild changes it, the Kiosk's list beside it or the owner's device
        kinds change (None until it is built)."""
        from vesta_shared import kiosk_told
        from vesta_shared.choice_files import CHOICES
        from vesta_shared.knowledge_pack import KnowledgePack

        def mtime(path):
            try:
                return os.path.getmtime(path)
            except (OSError, TypeError):
                return None
        m = (mtime(self.s.pack_path), mtime(kiosk_told.path("unavailableByDesign", self.s.pack_path)),
             *(mtime(c.path(self.s.config_dir)) for c in CHOICES))
        if m != self._pack_mtime:
            self._pack, self._pack_mtime = KnowledgePack.read(self.s.pack_path, self.s.config_dir), m
        return self._pack

    def name_of(self, entity_id: str) -> str:
        pack = self.pack()
        return (pack.name_of(entity_id) if pack else None) or _pretty(entity_id)

    def toolbox(self, allowed: set[str] | None = None, settings=None, request: Request | None = None) -> Toolbox:
        """`allowed`: what the AI may use this time (turn.Terms.tools); None: everything switched on. `settings`: the
        run's own (config.Settings.in_folder: its files' folder); the agent's without one. `request`: the command
        skill's request this turn answers (command_request.py): its skill, its id, its web searches so far."""
        return Toolbox(settings=settings or self.s, policy=self.policy(), reader=self.reader, actions=self.actions,
                       skills=self.skills, ask=self.approvals.ask, server_tools=self.server_tools, state=self.state,
                       ticket=self.tickets.create if self.kiosk.enabled else None,
                       carry_out=self.outcome.carry_out, start_job=self.jobs.start, allowed=allowed,
                       invoked=request.name if request else None, inv=request.inv if request else None,
                       searched=request.searched if request else None,
                       villa_devices=self.kiosk.villa_devices if self.kiosk.enabled else None)

    def lock(self, chat_id: int) -> asyncio.Lock:
        return self._locks.setdefault(int(chat_id), asyncio.Lock())

    # ------------------------------------------------------------------ start
    async def start(self):
        for p, blocking in self.s.problems():
            (log.error if blocking else log.warning)("Setting missing: %s", p)
        first = not os.path.exists(os.path.join(self.skills.dir, SEEDED))
        copied = self.skills.seed()
        if copied:
            log.info("Starter skills copied to the skills folder (%s): %s",
                     "first start" if first else "new in this version", ", ".join(copied))
            if not first:
                from . import __version__
                from .history import History
                for name in copied:
                    History(self.s.history_path).record("Release", f"{name} added by version {__version__} (a new starter skill)",
                                                        {"kind": "release", "skill": name}, None, None)
        try:
            updated, kept = self.skills.update_starters()
        except OSError as e:
            updated, kept = [], []
            log.error("Starter skills could not be updated (%s): the ones in the skills folder stay as they are",
                      type(e).__name__)
        if updated:
            log.info("Starter skills updated to this version (never edited here): %s", ", ".join(updated))
            from . import __version__
            from .history import History
            for name in updated:
                History(self.s.history_path).record("Release", f"{name} updated to version {__version__} (never edited here)",
                                                    {"kind": "release", "skill": name}, None, None)
        for name in kept:
            log.warning("Starter skill %s: this version brings changes, but yours was edited, so it is kept. "
                        "The new version is in skills/.starter/%s to compare.", name, name)
        names = sorted(self.skills.all())
        log.info("Skills: %s", ", ".join(names) or "none")
        from .skills import ai_jobs
        renamed = self.state.rename_job_runs({f"{sk.name}:{j['when']}": j["name"] for sk, j in ai_jobs(self.skills.all())})
        if renamed:
            log.info("Records: %s AI runs from before jobs had names now carry their job's name", renamed)
        if self.tg:
            try:
                me = await self.tg.open()
                self.bot_username = me.get("username")
                log.info("Telegram: sending as @%s (Home Assistant receives; the agent reads its events)", self.bot_username)
            except TelegramError as e:
                log.error("Telegram: %s", e)
        else:
            log.info("Telegram: off (the app's setting \"Agent replies on Telegram\" is off): nothing is sent")
        # the siren snapshots kept in the Agent's own folder before 0.12.518: moved into the media folder (visit.py),
        # before any card is drawn again
        await self._safe(asyncio.to_thread(self.visits.move_old_snaps))
        # an alert's step recorded once per repeat by an engine before 0.6.447 (#125-P1: "Still-there alert sent …" three
        # times): ONE line, counted, in its story, before the tablet is told its cards (tell_open)
        refolded = 0
        for iid in self.state.incident_histories_since(None):
            try:
                refolded += await self.thread.refold(iid)
            except Exception:  # noqa: BLE001 — that alert keeps its lines to its next step; the start goes on
                log.exception("Incident #%s: its repeated steps could not be folded", iid)
        if refolded:
            log.info("Records: %s alert(s) now say a repeated step once, with its count", refolded)
        if self.kiosk.enabled:
            try:
                await self.kiosk.check()
                log.info("VESTA Kiosk: agreement %s", self.kiosk.info.get("contract"))
                # the agent's title changes written before they were folded as they come (kiosk.fold_title_runs):
                # folded once, one write; a record already folded is not written
                await self._safe(self.kiosk.fold_titles())
                await self._safe(self.tickets.repair())
            except KioskError as e:
                log.warning("VESTA Kiosk: %s", e)
            # every open alert's card on the tablet, the ones with no step since the tablet kept cards too
            # ⚠️ EVEN WITH THE KIOSK DOWN AT START (architecture review 2026-10-30, round 3): told only after its check
            # answered, a Kiosk restarting with the Agent never got the open cards; now what it cannot keep is owed
            # and sent again (kiosk_messages.py)
            told = self.thread.tell_open(open_incidents(self.s.store_path))
            if told:
                log.info("VESTA Kiosk: %s open alert card(s) kept in VESTA as they stand", told)
            # an answer pressed before 0.12.448 kept its Investigate buttons on the tablet: taken off now (tablet.py)
            settled = await self.tablet.settle_spent(self.command_offers.spent)
            if settled:
                log.info("VESTA Kiosk: %s answer(s) of the conversations in VESTA no longer offer buttons already pressed",
                         settled)
        await self.refresh_server_tools()
        # a device still being followed when the agent stopped (an approved curtain): followed again (approvals.py)
        await self._safe(self.approvals.resume())
        # a job asked for in a chat that the stop cut: its waiting message says so (chat_jobs.py)
        await self._safe(self.chat_jobs.recover())
        for sk in self.skills.all().values():
            without = tool_access.unavailable(self.policy(), self.server_tools or None, sk)
            if without:
                # it works without them (owner, 2026-10-10: who asks decides, never the skill)
                log.info("Skill %s works without: %s", sk.name, " ".join(b["why"] for b in without))
        await asyncio.to_thread(self.migrate_asset_kinds)
        if pack_needs_build(self.s.pack_path):
            await asyncio.to_thread(self.build_pack)
        else:
            # ⚠️ A RESTART READS THE DEVICES AGAIN (owner, 2026-10-21): what changed while the agent was stopped (an
            # entity unhidden, a device deleted) waited for 01:30; read in the background, the start is not held up
            self.devices_changed(0)
        pol = self.policy()
        # a listed group with no person still answers its members (Roster.member): only empty lists are "nobody".
        # ⚠️ NOBODY UNTIL THE VILLA'S LISTS NAME SOMEONE (owner, 2026-11-03: they are the one list of who is who): never
        # read yet (a first start before the villa answered), or naming no Telegram chat — said, never guessed around.
        # The villa's own alerts are sent by the villa itself, whatever the agent knows.
        if not pol.roster.destinations:
            read = pol.roster.read_yet
            log.warning("The villa's lists of who gets the messages %s: the agent answers nobody and posts nowhere "
                        "until they name a Telegram chat, in %s.", "name no Telegram chat" if read else "are not read yet",
                        villa_recipients.WHERE)
        log.info("Acting on the villa is %s", "ON" if pol.act_enabled else "OFF (informs only)")

    async def refresh_server_tools(self):
        try:
            self.server_tools = await asyncio.to_thread(self.reader.mcp.list_tools)
        except Exception as e:  # noqa: BLE001
            log.error("HA MCP tools/list failed (%s): Home Assistant tools unavailable until it answers", type(e).__name__)
            return
        names = {t["name"] for t in self.server_tools}
        info = getattr(self.reader.mcp, "server_info", None) or {}
        try:
            # for the page (which holds no token): Rules › AI tools draws its switches from it
            tool_access.save_list(self.s.data_dir, self.server_tools,
                                  " ".join(str(x) for x in (info.get("name"), info.get("version")) if x))
        except OSError as e:
            log.warning("The HA MCP tool list could not be saved for the VESTA Agent page (%s)", type(e).__name__)
        pol = self.policy()
        missing = [n for n in pol.ha_read_tools if n not in names]
        if missing:
            log.warning("Named in policy.yaml but absent from HA MCP: %s", ", ".join(missing))
        destructive = [t["name"] for t in self.server_tools if t["name"] in pol.ha_read_tools
                       and (t.get("annotations") or {}).get("destructiveHint")]
        if destructive:
            log.error("HA MCP marks these allowlisted tools destructive, they stay refused: %s", ", ".join(destructive))
        log.info("HA MCP: %d tools on the server, %d shown to the model", len(names), len(self.toolbox().read_tool_names()))

    # ------------------------------------------------------------------ code-run scripts
    def code_command(self, skill, command: str, values: dict | None = None, timeout: int | None = None) -> dict:
        """A command the skill declares (a code job, a hook): its decision, or {} when it failed (script_run.py)."""
        return script_run.run_command(self.s, self.state, skill, command, values, timeout=timeout).result()

    async def run_code_job(self, skill, command: str, timeout: int | None = None, values: dict | None = None,
                           origin: Origin | None = None, decided=None, told=None) -> dict:
        """One run of a skill's script and its result carried out, one at a time per skill, in the order they came.

        ⚠️ EVERY WAY IN WAITS ITS TURN (architecture review, 2026-12-17): on_critical made the villa's handovers wait for
        each other (#326/#327), but a press (alert_buttons, the on_reply hook) and the 5-minute tick still ran the same
        alert desk at the same moment as a handover, each reading the store before the other wrote it.

        ⚠️ A PRESS NEVER WAITS FOR VESTA'S SAVES OF THE STEPS BEFORE IT (owner, 2026-12-18, #333: Not a problem
        pressed at 00:33:18 on the tablet, carried out at 00:34:14, the card closed at 00:34:35): the turn covers what
        must happen in order — the script and its store write, then the result's messages (a press's close must find
        the card the step before it posted) — and the result's fault saves (tickets.repair, reading and writing the
        whole Facility record) run once the turn is released (Outcome.carry_out `later`, Outcome.finish). A repair
        reads the store as it stands whenever it runs and already runs outside any turn (every 5 minutes, after a
        press in VESTA, at night), one at a time (Tickets._repairing): run later, it does the same work.
        Every read and save of the Facility record of this run starts from one read (kiosk.one_read). `decided`: told
        the script's result before it is carried out; `told`: called once it is, before the Kiosk's saves (_handle_critical
        keeps both: a stop during the saves never sends an alert again; the 5-minute repair makes them up)."""
        turn = self._skill_turn(skill.name)
        later: list = []
        with timings.tally(f"skill {skill.name}'s run of {command.split()[0] if command.split() else '?'}"), one_read():
            with timings.part(timings.TURN):
                await turn.acquire()
            try:
                with timings.part(timings.DECISION):
                    ans = await asyncio.to_thread(script_run.run_command, self.s, self.state, skill, command, values,
                                                  timeout=timeout)
                if not ans.ok:
                    # a scheduled run's end row says the script stopped (in_progress.InProgress.verdict): the Overview's
                    # "Scheduled jobs run" read the claim and said "run at 02:00" of a night check that stopped at once
                    self.work.verdict(FAILED, f"{command.split()[0] if command.split() else '?'} stopped: {ans.error or 'no output'}"[:limit(
                        "jobs.failure_line_chars", 160, unit="characters", group="text", lo=40, hi=2000,
                        says="Maximum length of a job failure reason.",
                        reached="Excess text is removed.", told="")])
                res = ans.result() if ans.ok else Stopped()
                if ans.ok and decided is not None:
                    decided(res)
                # faults changed (the night check rewrote its findings, a recheck closed one): carry_out brings the
                # Kiosk's in line — its fault saves once the turn is released
                await self._safe(self.outcome.carry_out(res, skill.name, origin, later=later))
                if ans.ok and told is not None:
                    told()
            finally:
                turn.release()
            await self._safe(self.outcome.finish(later))
            return res

    def _skill_turn(self, name: str) -> asyncio.Lock:
        loop = asyncio.get_running_loop()
        if getattr(self, "_turns_loop", None) is not loop:          # a lock belongs to one loop (tests run several)
            self._turns_loop, self._turns = loop, {}
        return self._turns.setdefault(name, asyncio.Lock())

    def migrate_asset_kinds(self) -> dict[str, str] | None:
        """The device kinds a villa typed into its old helper (asset_kinds.OLD_HELPER), moved ONCE into the file the
        page writes (vesta_shared.asset_kinds.migrate), and recorded in Page changes; the helper is never read after.

        ⚠️ THE OWNER'S VALUE IS KEPT (owner, 2026-10-28: the picker replaces the text box): a kind set there before this
        version stays the device's kind, now shown and changed on the page. A villa's system that does not answer
        writes nothing: the next start tries again, never an empty file that would drop the owner's value."""
        from vesta_shared import asset_kinds

        def state():
            if asset_kinds.OLD_HELPER in self.reader.not_found([asset_kinds.OLD_HELPER]):
                return None
            return (self.reader.states([asset_kinds.OLD_HELPER]).get(asset_kinds.OLD_HELPER) or {}).get("state")
        try:
            done = asset_kinds.migrate(self.s.choice_path("kinds"), state)
        except Exception as e:  # noqa: BLE001 — the villa's system not readable now: tried again at the next start
            log.warning("The device kinds set in the villa's system could not be read (%s): tried again at the next "
                        "start", type(e).__name__)
            return None
        if not done or not done[0]:
            return None
        kinds, text = done
        from .history import History
        from .places import where
        History(self.s.history_path).record(
            "Release", f"{where('devices')}: {len(kinds)} set in the villa's system before, kept here", {"kind": "kinds"},
            None, text)
        log.info("Device kinds moved from %s to %s: %s", asset_kinds.OLD_HELPER, self.s.choice_path("kinds"),
                 ", ".join(f"{k} {v}" for k, v in sorted(kinds.items())))
        return kinds

    def build_pack(self) -> dict:
        with self._pack_lock:
            return self._build_pack()

    def _build_pack(self) -> dict:
        # ⚠️ NO TABLE OF CHATS IN THE PACK (architecture review 20, card 7): the roster's entries were written beside it
        # (pack_chats.json) and kept as the pack's `chats`, read by nothing: who is who is the roster's alone
        # ⚠️ ROOT'S PYTHON NEVER IMPORTS FROM A FOLDER A SCRIPT WRITES (review of 2026-12-25): this ran in the out folder,
        # and `python -m` puts the folder it runs in first on its import path: a script (the unprivileged script user)
        # that left out/json.py or out/vesta_shared/ had it run as root at the next build. It runs in the agent's own
        # code folder (root's, where vesta_shared lives), and `-P` keeps the working folder off the path wherever it is.
        # It stays the agent's own program: it writes the pack in the agent's data folder, which no script can.
        p = subprocess.run([sys.executable, "-P", "-m", "vesta_shared.build_pack", "--out", self.s.pack_path,
                            "--store", self.s.store_path, "--zone", self.s.timezone],
                           cwd=self.s.shared_dir, env=script_env(self.s), capture_output=True, text=True, timeout=limit(
                               "pack.build_timeout_s", 900, unit="seconds", group="run", lo=60, hi=7200,
                               says="Maximum duration of the nightly device list update.",
                               reached="The update stops; the previous list remains in use and the failure is "
                                       "logged.",
                               told="person"))
        ok = p.returncode == 0
        kept = limit("errors.pack_stderr_chars", 400, unit="characters", group="keep", lo=100, hi=20000,
                     says="Maximum length of stored error output for the device list.",
                     reached="The end of the output is retained.", told="")
        self.state.log("pack", {"ok": ok, "stderr": scrub((p.stderr or "")[-kept:], self.s.secrets()) if not ok else ""})
        log.info("Knowledge pack %s", "built" if ok else "FAILED (see the state log)")
        if ok:
            # ⚠️ WHAT IT COULD NOT READ, SAID (architecture review 2026-12-09): a built pack's own warnings (a critical
            # automation's Grace period unreadable, the history's depth not measured) were thrown away with its stderr
            for line in scrub((p.stderr or "")[-kept:], self.s.secrets()).splitlines():
                if line.strip():
                    log.warning("Knowledge pack: %s", line.strip())
        try:
            return json.loads(p.stdout or "{}")
        except ValueError:
            return {}

    async def rebuild_pack(self) -> None:
        """The engine's nightly job (scheduler.pack_at): the knowledge pack, the tool list, any
        open task still without its Kiosk ticket, and what the agent keeps (housekeeping.tidy)."""
        await asyncio.to_thread(self.build_pack)
        await self.refresh_server_tools()
        await self._safe(self.tickets.repair())
        await self._safe(self.tidy())

    async def tidy(self) -> None:
        keep = self.policy().keep
        gone = await asyncio.to_thread(tidy, self.s, self.state, keep)
        log.info("Housekeeping (settings.keep): removed %s", ", ".join(f"{v} {k.replace('_', ' ')}" for k, v in gone.items()))

    # ------------------------------------------------------------------ Home Assistant's events
    def kiosk_answered(self, answer: dict) -> None:
        """The Kiosk's answer to a heartbeat: the villa's settings it owns (vesta_shared.kiosk_told — its devices
        unavailable by design, maintenance mode, its "empty" sensor), kept beside the knowledge pack for every check —
        a Kiosk that does not say one leaves the kept one as it is."""
        from vesta_shared import kiosk_told
        for words in kiosk_told.keep(self.s.pack_path, answer):
            log.info("%s", words)

    def read_recipients(self) -> None:
        """The villa's lists of who gets the messages (vesta_shared.villa_recipients), kept beside the knowledge pack
        when they changed — policy() reads them again. Unreadable: what was kept stays. One reading at a time: of two
        changes saved together, the older reading never lands over the newer."""
        with self._recipients_lock:
            got = villa_recipients.read(self.reader)
            if got is not None and villa_recipients.save(self.s.pack_path, got):
                log.info("%s", villa_recipients.says(got))

    async def tell_villa_values(self) -> None:
        """The values the villa sends its own messages with (villa_files.villa_values, from the villa's alert desk
        as it is now), told to the villa when the ones it holds differ (its sensor's state: their fingerprint).

        ⚠️ NEVER A VALUE PASTED INTO A VILLA FILE (owner, 2026-11-26: "why do we need to edit the
        packages/vesta_message.yaml every time we do a change here?"): making one rule P1 took an Agent release and a
        hand edit of the villa's file, and nothing noticed a villa left behind. Read back every 5 minutes, as the
        villa's lists are: an edited alert desk reaches the villa's own alerts within 5 minutes, and a villa without
        the sensor is said once in the log."""
        from vesta_shared import villa_files
        values = villa_files.values_now()
        if values is None:
            return
        fp = villa_files.fingerprint(values)
        try:
            # asked as a list: a sensor the villa lacks is left out, never an error (ha_client.not_found)
            held = await asyncio.to_thread(self.reader.states,
                                           [villa_files.VALUES_SENSOR, villa_files.CHATS_SENSOR])
        except Exception:  # noqa: BLE001 — unread: told again, the villa keeps the last one it holds
            held = {}
        if (held.get(villa_files.VALUES_SENSOR) or {}).get("state") == fp:
            return
        if held and villa_files.VALUES_SENSOR not in held and self._values_said != "absent":
            self._values_said = "absent"
            log.warning("The villa has no %s yet: its own alerts use the values shipped in its files until "
                        "packages/vesta_message.yaml of this version is installed", villa_files.VALUES_SENSOR)
        if await self.actions.tell_villa_values(values, fp) and self._values_said != fp:
            self._values_said = fp
            log.info("The villa told the alert desk's values for its own messages (%s)", fp)

    def devices_changed(self, settle: float | None = None) -> None:
        """The villa's devices changed (ha_events.REGISTRY_EVENTS): read them again once they have been still for
        `settle` seconds (a rename of ten entities is one reading, not ten)."""
        if settle is None:
            settle = limit("pack.registry_settle_s", 60, unit="seconds", group="run", lo=0, hi=3600,
                           says="Waiting time after the last device change before the device list is updated.",
                           reached="Each further change restarts the waiting time.", told="")
        self._devices_due = time.monotonic() + settle
        if self._devices_task is None or self._devices_task.done():
            self._devices_task = background.run(self._devices_when_still(), "devices read")

    async def _devices_when_still(self) -> None:
        while self._devices_due is not None and time.monotonic() < self._devices_due:
            await asyncio.sleep(max(0.0, self._devices_due - time.monotonic()))
        self._devices_due = None
        log.info("The villa's devices changed: reading them again")
        await self._safe(asyncio.to_thread(self.build_pack))

    async def on_ha_event(self, event_type: str, data: dict) -> None:
        if event_type in REGISTRY_EVENTS:
            return self.devices_changed()
        if event_type == WATCHED:
            # the lists of who gets the messages, saved in Settings: followed at once (the 5-minute reading stays, for a
            # change the socket missed)
            return await asyncio.to_thread(self.read_recipients)
        if event_type == "vesta_critical_event":
            await self._safe(self._sent_before_listening(data))
            return await self.on_critical(data)
        if event_type == "vesta_message":
            # the villa's own message, in each chat's language afterwards (owner, 2026-10-24); never awaited by the villa
            # beside the socket, never inside it: its telegram_sent may still be on the way
            background.run(self._safe(self.villa_messages.on_message(data, data.get(CONTEXT_KEY))), "villa message",
                           finish=True)
            return None
        if event_type == "telegram_sent":
            # Home Assistant's own message: kept by its run's context, for the incident that run raises
            ctx, chat, mid = data.get(CONTEXT_KEY), data.get("chat_id"), data.get("message_id")
            if ctx and chat is not None and mid is not None:
                self.state.note_ha_sent(str(ctx), int(chat), int(mid))
            return None
        # once each, whichever way it came: the socket, or the catch-up at start (missed_at_start.py)
        seen = missed_at_start.key(event_type, data)
        if seen and self.state.update_seen(seen):
            log.info("Telegram update already taken in: %s", seen)
            return None
        bot = data.get("bot") or {}
        if bot.get("username"):
            self.bot_username = bot["username"]
        if event_type == "telegram_callback":
            return await self.handle_callback(data)
        return await self.handle_message(event_type, data)

    async def _sent_before_listening(self, event: dict) -> None:
        """An alert heard live within a minute of a connection coming back, its message not: the villa sent it just
        before, so its number is read from the run (the gap the catch-up does not see: the alert itself was heard)."""
        ctx, since = event.get(CONTEXT_KEY), getattr(self, "_listening_since", None)
        if not ctx or since is None or time.monotonic() - since > 60 or self.state.ha_sent(str(ctx)):
            return
        for chat, mid in await asyncio.to_thread(missed_at_start.run_sent, self.reader, event, datetime.now(timezone.utc)):
            self.state.note_ha_sent(str(ctx), chat, mid)

    async def on_critical(self, event: dict) -> None:
        """One handover at a time, in the order they came.

        ⚠️ TWO STEPS OF ONE VISIT 55 MS APART (owner, 2026-12-16, #326 and #327): the entrance unlocked then locked again,
        the villa handed both over at once; each event is its own task (ha_events), so two alert desks ran together,
        neither found the other's alert and each opened one, for one visit and one Telegram card."""
        async with self._critical_turn():
            await self._on_critical(event)

    def _critical_turn(self) -> asyncio.Lock:
        loop = asyncio.get_running_loop()
        if getattr(self, "_critical_loop", None) is not loop:      # a lock belongs to one loop (tests run several)
            self._critical_loop, self._critical_lock = loop, asyncio.Lock()
        return self._critical_lock

    async def _on_critical(self, event: dict) -> None:
        # taken in once, its visit and its devices' names read as the villa has them now (alert_intake.py)
        if not await self.intake.take(event):
            return
        await self._safe(self._in_order(event))
        await self._handle_critical(event)
        self._over(event)

    async def unfinished_alerts(self) -> int:
        """Every alert taken in whose handling did not end (a stop in the middle, a script that failed): handled again
        (_again). At the start and every 5 minutes, beside the other work. How many."""
        n = 0
        for key in self.state.alerts_unfinished():
            async with self._critical_turn():
                if (row := self.state.alerts_unfinished().get(key)) is not None:
                    await self._in_order(row["event"])
                n += await self._again(key)
        return n

    async def _again(self, key: str, counts: bool = True) -> bool:
        """Unfinished alert `key` handled again, inside the villa's turn (_critical_turn): ALERT_TRIES times at most, then
        given up with a word in the log; one older than the catch-up looks back is left. Whether it was. `counts`: a try
        made for a newer event of its run (_in_order) is not counted: several within seconds would use them all up."""
        row = self.state.alerts_unfinished().get(key)      # handled meanwhile: nothing left to do
        if row is None:
            return False
        event, tries = row["event"], int(row.get("tries") or 0) + int(counts)
        at = moment(event.get("timestamp"))
        old = at is not None and datetime.now(timezone.utc) - at > timedelta(hours=missed_at_start.catch_up_hours())
        if tries > ALERT_TRIES or old:
            log.warning("Alert not handled, given up (%s): %s", "too old" if old else f"{ALERT_TRIES} tries",
                        event.get("label") or event.get("rule_id"))
            self.state.alert_done(key)
            return False
        self.state.alert_begun(key, event, tries, row.get("decided"))
        self.state.alert_seen(key)                         # the catch-up never takes it in a second time
        log.info("Alert whose handling did not end, handled again: %s", event.get("label") or event.get("rule_id"))
        await self.intake.read(event)
        await self._handle_critical(event)
        self._over(event)
        return True

    def _over(self, event: dict) -> None:
        """`event` handled, an all-clear: an alert of its run whose handling still fails is dropped."""
        if event.get("incident_id") and all_clear(event) and self.intake.key(event) not in self.state.alerts_unfinished():
            for key, row in self.state.alerts_unfinished().items():
                if row["event"].get("incident_id") == event["incident_id"]:
                    self.state.alert_done(key)

    async def _in_order(self, event: dict) -> None:
        """What came before `event` of the same run and is unfinished, handled first. ⚠️ NEVER AN ALERT AFTER ITS OWN
        ALL-CLEAR (review, 2026-12-31): handled again after it, it opened an alert for a problem already over."""
        run, at = event.get("incident_id"), moment(event.get("timestamp"))
        for key, row in self.state.alerts_unfinished().items() if run and at else ():
            before = moment(row["event"].get("timestamp"))
            if row["event"].get("incident_id") == run and before is not None and before < at:
                await self._again(key, counts=False)

    async def _handle_critical(self, event: dict) -> None:
        name = f"events/{datetime.now(timezone.utc):%Y%m%dT%H%M%S%f}.json"
        path = os.path.join(self.s.out_dir, name)
        # never through a link: out/events is the script user's folder too (script_user.open_inside)
        script_user.write_inside(self.s.out_dir, name, json.dumps(event))
        log.info("Alert received: %s — %s (%s)", event.get("phase") or "?", event.get("label") or event.get("rule_id"),
                 event.get("blueprint") or "no blueprint")
        handled, ended = False, True
        done: set[str] = set()                                # the skills whose decision was told (run_code_job `told`)
        key = self.intake.key(event)
        row = self.state.alerts_unfinished().get(key) if key else None
        decided = dict((row or {}).get("decided") or {})
        for sk, cmd in self.skills.handlers("critical_event"):
            if cmd:
                handled = True
                if sk.name in decided:
                    await self._carry_again(sk, decided[sk.name], event.get("phase") or "opened",
                                            told=lambda name=sk.name: self._told(key, done, name))
                    continue

                def keep(res: dict, name: str = sk.name) -> None:
                    if row is not None:
                        decided[name] = res
                        self.state.alert_begun(key, event, int(row.get("tries") or 0), decided)
                res = await self.run_code_job(sk, cmd, limit(
                    "alerts.hook_timeout_s", 300, unit="seconds", group="run", lo=30, hi=3600,
                    says="Maximum processing time of a skill per alert.",
                    reached="Processing stops and is recorded as failed; the original alert has already been sent.",
                    told="person"), {"event": path}, decided=keep,
                    told=lambda name=sk.name: self._told(key, done, name))
                ended = ended and not isinstance(res, Stopped)
                log.info("Alert handled by %s: %s%s", sk.name, res.get("decision") or "no decision",
                         f", incident #{res['incident_id']}" if res.get("incident_id") else "")
        if not handled:
            log.warning("Alert received but no skill handles critical events (alert-desk deleted?)")
        if ended and key:
            self.state.alert_done(key)
        self.state.log("critical_event", {"rule": event.get("rule_id"), "phase": event.get("phase"), "handled": handled})

    def _told(self, key: str | None, done: set, name: str) -> None:
        """Skill `name` told what it decided of alert `key`: handled to its end once every skill that handles it did."""
        done.add(name)
        if key and done >= {sk.name for sk, cmd in self.skills.handlers("critical_event") if cmd}:
            self.state.alert_done(key)

    async def _carry_again(self, skill, res: dict, phase: str, told) -> None:
        """What `skill` decided of an alert before the agent stopped, carried out now; nothing when the alert it told of
        (`phase` opened, step, or a rule that gave up on it) is closed since. `told`: called once it is carried out,
        before the Kiosk's saves, as run_code_job does. ⚠️ STOPPED WHILE TELLING, one message may come twice: never none."""
        iid = res.get("incident_id")
        if iid and (phase in ("opened", "step") or res.get("decision") == "abandoned") and \
                not self.outcome.buttons.open(iid):
            return
        later: list = []
        async with self._skill_turn(skill.name):
            await self._safe(self.outcome.carry_out(res, skill.name, later=later))
            told()
        await self._safe(self.outcome.finish(later))

    async def catch_up(self, connected: asyncio.Event, last_heard: str | None) -> int:
        """Once the villa is heard again: every alert handed over and every Telegram update people sent while the agent
        was not listening, taken in in time order (missed_at_start.py) through the socket's own handlers. A press or a
        message older than telegram.catch_up_minutes is not acted on: the person is told (_too_late). How many."""
        await connected.wait()
        self._listening_since = time.monotonic()
        now = datetime.now(timezone.utc)
        span = missed_at_start.window(last_heard, now)
        # ⚠️ NOT AT THE FIRST START OF AN ENGINE THAT RECORDS THEM (round 9): the engine before kept no record of the updates
        # it took in live, so the minute before its stop would be answered a second time
        telegram = self.state.updates_recorded(now)
        if span is None:
            return 0
        # ⚠️ ASKED AGAIN UNTIL IT ANSWERS (review, 2026-12-31): right after a restart of the villa's system its history is
        # often not ready; one failed read lost every alert of that gap for good
        for wait in (*missed_at_start.READ_AGAIN_S, None):
            try:
                found = await asyncio.to_thread(missed_at_start.missed, self.reader, *span, telegram)
                break
            except Exception as e:  # noqa: BLE001
                if wait is None:
                    raise
                log.info("What was missed could not be read (%s): again in %d s", type(e).__name__, wait)
                await asyncio.sleep(wait)
                await connected.wait()
        now = datetime.now(timezone.utc)
        late = timedelta(minutes=missed_at_start.catch_up_minutes())
        for m in found:
            if m.event_type == missed_at_start.EVENT:
                log.info("Alert handed over while the agent was not listening: %s", m.data.get("label") or m.data.get("rule_id"))
                if m.sent and m.data.get(CONTEXT_KEY):         # none in the trace: what was heard live stays
                    self.state.set_ha_sent(str(m.data[CONTEXT_KEY]), m.sent)
                await self.on_critical(m.data)
            elif now - m.at > late:
                await self._too_late(m)
            else:
                log.info("Telegram %s sent while the agent was not listening, taken up now", m.event_type)
                await self._safe(self.on_ha_event(m.event_type, m.data))
        return len(found)

    async def _too_late(self, m: "missed_at_start.Missed") -> None:
        """A press or a question older than telegram.catch_up_minutes, sent while the agent was restarting: one line, in
        reply to it, never acted on (the alert it pressed may have moved on; the question's answer would be stale). Only
        what the agent would have taken (a press on its own message, a question for it), and once."""
        seen = missed_at_start.key(m.event_type, m.data)
        if not seen or self.state.update_seen(seen):
            return
        q = m.data
        if m.event_type == "telegram_callback":
            msg = q.get("message") or {}
            cid = q.get("chat_id") or (msg.get("chat") or {}).get("id")
            if not self.state.is_own_message(cid, msg.get("message_id")) or button_data.villas(q.get("data")):
                return                   # the villa's own button: the villa answered it (button_data.villas)
            data = q.get("data") or ""
            kind, parts = button_data.read(data)

            async def silent(_text):
                return None
            p = press.from_telegram(q, int(cid), None, parts, silent)
            label = next((self.buttons.worded(b).get("text") for row in p.rows for b in row if b.get("callback_data") == data), None) or "a button"
            on = f" on {self.incidents.name(parts[0])}" if kind == button_data.ALERT else ""
            await self.delivery.send(p.chat, f"VESTA was not connected when you pressed {label}{on}; press it again.",
                                     reply_to=p.mid)
            return
        got = self.judge(intake.from_telegram(m.event_type, q))
        if got.action == "converse" and got.chat is not None:
            await self.delivery.send(got.chat, "VESTA was not connected when you sent this; send it again if you still "
                                               "need an answer.", reply_to=q.get("id"))

    def beat(self) -> None:
        from vesta_shared import villa_contact
        from vesta_shared.store import Store
        villa_contact.heard(Store(self.s.store_path), datetime.now(timezone.utc))

    # ------------------------------------------------------------------ messages
    def gate(self, event_type: str, m: dict) -> intake.Intake:
        """What the agent does with this Telegram message, by the villa's rules now (`judge`): a message that arrived,
        and the one a command offer's button stands for (command_offers.py) — judged by the same rule."""
        return self.judge(intake.from_telegram(event_type, m))

    def judge(self, q: intake.Question) -> intake.Intake:
        """What the agent does with this message, from wherever it came (intake.gate)."""
        on = self.skills.commands()
        return intake.gate(q, self.policy(), self.bot_username, self.state.is_own_message, on,
                           {c: s for c, s in self.skills.commands(include_off=True).items() if c not in on})

    async def on_tablet(self, ask: dict) -> None:
        """A question typed on a tablet (tablet.Tablet.listen): it enters where a Telegram message does — the gate, so
        /investigate, /proposal and /new work as there — in its profile's own conversation, as that profile's role."""
        if tablet.records_changed(ask):
            return await self.records_changed()
        profile = ask.get("profile")
        person, chat = tablet.person_of(profile), tablet.chat_of(profile)
        if person is None or chat is None:
            log.warning("A question from VESTA names no profile this agent answers (%s): not answered", profile)
            return
        if isinstance(ask.get("press"), dict):
            # one of VESTA's buttons pressed there: its short answer goes back to that tablet, under the button
            pressed = ask["press"]

            async def toast(text: str):
                await self.tablet.answer(chat, ask.get("seq"), text)
            return await self._safe(self._pressed(
                f"{pressed.get('kind')}:{pressed.get('id')}", chat, self.policy().roster.member(chat, chat), toast,
                lambda who, parts: press.from_tablet(chat, who, parts, toast, name=person.name,
                                                     turn=self.tablet.pressed_turn(chat, pressed.get("key")))))
        # a spoken question (ticket 23 of "One inbox", hold to talk): read as a voice note, its audio the tablet's
        spoken = isinstance(ask.get("voice"), str) and bool(ask["voice"])
        # its steps timed, from the moment the add-on kept the recording (`at`) to its answer's voice (answering.Timeline)
        timeline = answering.Timeline(str(profile), _seconds_since(ask.get("at"))) if spoken else None
        await self._safe(self.handle_question(
            tablet.question(chat, person, ask, self.tablet.spoken(chat, ask) if spoken else None), timeline=timeline))

    async def records_changed(self) -> None:
        """⚠️ A PRESS ON THE TABLET REACHES TELEGRAM WITHIN SECONDS (architecture review round 6, 2026-10-30): a Need help
        or a Done pressed on a card in the Kiosk waited for the next read of its faults, up to 5 minutes, then for the
        alert desk's next look, up to 5 more. The Kiosk now leaves a wake in the inbox (tablet.records_changed): the
        faults are read at once (tickets.repair: a Done or a Need help is handed to the desk), and a press handed starts
        the desk's frequent check now (Scheduler.frequent_now): it takes the alert's buttons off, saying the close. Presses within
        RECORDS_GROUP_S of a read are one more read after it, never one each. The 5-minute read stays the safety net."""
        if self._records is not None:
            self._records = True                 # a read is running: one more after it
            return
        self._records = False
        try:
            while True:
                try:
                    got = await self.tickets.repair() or {}
                except Exception:  # noqa: BLE001 — the 5-minute read tries again
                    log.exception("The Kiosk's faults could not be read after a press")
                    got = {}
                if got.get("handed") and self.scheduler is not None:
                    # the skills that answer alerts' buttons (skill.yaml on_reply: the alert desk) take the Need help, or
                    # tell the close, now
                    self.scheduler.frequent_now(lambda sk: bool(sk.on_reply))
                await asyncio.sleep(RECORDS_GROUP_S)
                if not self._records:
                    return
                self._records = False
        finally:
            self._records = None

    async def handle_message(self, event_type: str, m: dict, about: str | None = None):
        """A Telegram message, as Home Assistant fired it (fields checked live on 2026-09-30). `about`: what the answer
        a command offer was under had read (command_offers.subject) — given by the press only, never read from an
        event."""
        await self.handle_question(intake.from_telegram(event_type, m), about, event_type)

    async def handle_question(self, q: intake.Question, about: str | None = None, event_type: str = "", timeline=None):
        """A message from Telegram or a tablet (intake.Question): intake.py decides."""
        got = self.judge(q)
        from_id = q.user_id
        if got.action != "drop":
            # ⚠️ THE START OF THE TIMELINE (owner, 2026-10-09: the log must cover "the moment the message to request a
            # report is sent / read by the agent" until the report is shown): when the message reached the agent
            if tablet.profile_of(got.chat):
                # a tablet's question is no Telegram event, whatever shape the gate reads it in
                log.info("Message received in a conversation in VESTA (%s)", tablet.profile_of(got.chat))
            else:
                log.info("Message received in chat %s (%s)", got.chat, event_type)
        if got.action == "drop":
            if got.why:
                self.state.log("ignored", {"reason": got.why, "chat": got.chat})
            return
        if got.action != "converse":
            # told, whoami, unregistered, new, command_off: the gate wrote what the person is told (intake.Intake.text)
            if got.action == "whoami":
                log.info("whoami: person %s (%s) in chat %s", from_id, q.first_name, got.chat)
            elif got.action == "unregistered":
                log.info("Sender not on the villa's lists: id %s (%s) in chat %s", from_id, q.first_name, got.chat)
                self.state.log("unknown_sender", {"telegram_id": from_id, "chat": got.chat})
            elif got.action == "new":
                self.state.set_session(got.chat, None)
            if got.text:
                await self.delivery.send(got.chat, got.text)
            return
        # the person waits from now: "typing…" while the message is read (a photo fetched, a voice transcribed) and
        # answered, until the answer goes (delivery.Delivery.hold — the one "typing…" of every wait)
        held = self.delivery.hold(got.chat)
        checking = None
        try:
            text, spoken = got.text, None
            if got.spoken:
                # ⚠️ THE STATUS CHECK WHILE WHISPER WRITES IT OUT (owner, 2026-10-30: 2.4 s of every spoken question were
                # the check, waiting for the words it does not need): started now, awaited by the turn (answering.Ask)
                checking = self.briefing.check_for(got.person)
                heard = await self.voice.transcribe(got.chat, got.person,
                                                    got.audio or TelegramAudio(self.tg, got.voice_file or ""))
                text = intake.without_mention(heard.text if heard else None, self.bot_username)
                spoken = heard.language if heard else None
                if timeline is not None:
                    timeline.mark("words")
            image = None
            if got.photo_file is not None:
                image = await self._photo(got.chat, got.photo_file, q.mime or "image/jpeg")
                if image is None:
                    return
            if got.invoked and not text and image is None:
                # the example is the skill's own (skill.yaml usage): no device of any villa in the engine
                sk = self.skills.get(got.invoked)
                cmd = sk.command if sk else got.invoked
                await self.delivery.send(got.chat, f"Write your question after /{cmd}" +
                                         (f", for example: {sk.usage}" if sk and sk.usage else "") + ".")
                return
            if not text and image is None:
                return
            # a question spoken on the tablet (its audio the tablet's: intake.Question.audio) is answered aloud too
            await self.converse(got.chat, got.person, text, voice=got.spoken, image=image, held=held,
                                invoked=got.invoked, spoken=spoken, about=about if got.invoked else None,
                                aloud=got.audio is not None and self.tablet.owns(got.chat), checked=checking,
                                timeline=timeline)
        finally:
            if checking is not None and not checking.done():
                checking.cancel()                   # no turn came of it (no words): its result is nobody's
            held()

    async def _photo(self, chat: int, file_id: str, mime: str) -> tuple[str, str] | None:
        """A photo a person sent, ready for the AI (base64, mime); None — and the person told why — when it cannot be."""
        import base64
        if self.tg is None or not file_id:
            return None
        try:
            data = await self.tg.download(file_id, limit=photo_max_bytes())
        except TelegramError as e:
            log.warning("A photo could not be fetched from Telegram: %s", e)
            await self.delivery.send(chat, "This photo could not be fetched from Telegram, or it is too large "
                                           f"(over {photo_max_bytes() // 1_000_000} MB). Send it again, or describe it.")
            return None
        log.info("Photo received in chat %s (%d KB)", chat, len(data) // 1024)
        return base64.b64encode(data).decode("ascii"), mime

    def _resume_for(self, chat_id: int) -> str | None:
        sid, last = self.state.session(chat_id)
        return intake.resume_for(sid, last, self.s.conversation_reset, self.s.timezone)

    def system_prompt(self) -> str:
        pol = self.policy()
        everyone = self.skills.all()
        skills = "; ".join(f"{n} ({sk.description})" if sk.description else n for n, sk in everyone.items() if not sk.command)
        # ⚠️ NOT CHOSEN BY THE AI (owner, 2026-10-11): a skill with a command is used only when the person writes it
        by_command = ", ".join(f"{n} (/{sk.command})" for n, sk in everyone.items() if sk.command)
        return (self.s.instructions() + "\n\n" +
                # ⚠️ BOTH PLACES (ticket 21 of "One inbox"): a tablet's conversation shows text as Telegram does
                "Telegram and VESTA show your text exactly as written: plain text only, no Markdown "
                "(no ** or #, no tables); "
                "a list is lines starting with '- '.\n"
                "Only the text you write after your LAST tool call reaches the person: write your whole answer there, "
                "once. Text written before a tool call is never sent, and never send your answer with send_message too.\n" +
                "When asked to produce, check or run something, do it again now with your tools: never answer from an "
                "earlier attempt in this conversation. Skills, data and fixes change between messages.\n" +
                f"Your skills: {skills or 'none'}. Read a skill with read_skill before doing its job — for each new "
                "message, the skill whose description matches it, even when this conversation already talked about the "
                "subject.\n" +
                (f"Skills used ONLY when the person writes their command, never otherwise: {by_command}.\n"
                 if by_command else "") + pol.summary() + "\n"
                # ⚠️ NO CLOCK HERE (2026-10-09): the time changed these instructions every minute, so a resumed chat
                # re-sent its whole conversation at full price instead of reading it from the prompt cache (about a
                # tenth of the price). The date and time ride on each message instead (runner.run).
                f"Villa time zone: {self.s.timezone}. The current villa date and time head each message.")

    async def converse(self, cid: int, person: Person | None, text: str, held=None, counted: bool = False, **how):
        """A turn of chat `cid`'s conversation: `how` are answering.Ask's fields (resume, is_continue, voice, image,
        invoked, request, spoken, about, aloud). `held`: the chat's "typing…" taken when the message arrived
        (handle_question), carried on until the answer goes. `counted`: this answer was counted already by its
        caller (a Continue pressed: _press_continue)."""
        ask = answering.Ask(cid, person, text, **how)
        if not counted and not await self._may_answer(cid, person):
            return
        if ask.request is None and not ask.is_continue:
            ask = dataclasses.replace(ask, request=self.requests.begin(ask.invoked))
        # what they asked, kept until it is answered: a restart in between is said at the next start (chat_jobs)
        asked = ("Continue" if ask.is_continue else
                 text or ("a photo" if ask.image else "a voice message" if ask.voice else "…"))
        async with self.delivery.typing(cid, held=held) as answered, self.chat_jobs.answering(cid, asked):
            await self._converse(ask, answered)

    async def _may_answer(self, cid: int, person: Person | None) -> bool:
        """One more AI answer for `person` in chat `cid`, counted (allowance.Pace: the answers of one person and of one
        chat within the window) — or not: the chat reads why and when to ask again, once until an answer goes again.
        Every turn a person starts comes through here (a message, a voice message, a command, a Continue, a question
        in VESTA); a turn nobody asked for (no person) is never counted."""
        if person is None:
            return True
        over = self.answers_pace.take(person.telegram_id, cid)        # room and taken, in one step
        if over is None:
            return True
        self.state.log("ignored", {"reason": f"the answers of this {over.whose} are full ({over.most} in the window)",
                                   "chat": cid, "by": person.telegram_id})
        if self.answers_pace.first_told(over, person.telegram_id, cid):
            log.info("Chat %s: %s has had the %s's %d answers of the window, no answer until one is free", cid,
                     person.name, over.whose, over.most)
            await self.delivery.send(cid, allowance.answers_said(over, self.notices.lang(cid)))
        await self._tell_owner_answers(over, person, cid)
        return False

    async def _tell_owner_answers(self, over, person: Person, cid: int) -> None:
        """The owner told that `person`'s or chat `cid`'s answers are full: once per limit and per window
        (allowance.Pace.owner_due), never in the chat that just read it."""
        if not self.answers_pace.owner_due(over, person.telegram_id, cid):
            return
        try:        # never the turn's problem: the sentence is built here, outside tell_owner's own guard
            policy = self.policy()
            text = allowance.owner_reads(allowance.ANSWERS, over, policy.roster, person, cid)
        except Exception:  # noqa: BLE001
            log.exception("The owner could not be told of a limit reached")
            return
        await allowance.tell_owner(policy, self.outcome.carry_out, text, cid)

    async def _converse(self, ask: "answering.Ask", answered):
        cid, person, text, request, resume = ask.chat, ask.person, ask.text, ask.request, ask.resume
        is_continue, image = ask.is_continue, ask.image
        async with self.lock(cid):
            self.chat_jobs.turn(cid)                         # a job started now belongs to this turn (chat_jobs.py)
            if resume == "auto":
                # ⚠️ A COMMAND'S SKILL STARTS A FRESH CONVERSATION (owner, 2026-10-11, 20:00): "/investigation" in a chat
                # that already held the morning's answer about the same pump was answered from it in 19 s — no reading
                # at all, no page. With nothing earlier to lean on, the only way to answer is to do the skill's work.
                resume = None if request and not is_continue else self._resume_for(cid)
            # a skill only its command starts (skills.Skill.command): this turn's request, or — for a Continue — the one
            # its button carries (state.new_continuation): its id, its offers, its web searches (command_request.py)
            sk = request.skill if request else None
            # what the AI is told before it answers — the status check, the chat's facts, the question: briefing.py
            told = await self.briefing.before(ask)
            prompt, told_at = told.prompt, told.at
            pol = self.policy()
            # what this person may make the AI use here, the chat's brain and limit, its folder: turn.py decides
            asked = None if is_continue else (f"[photo] {text}".strip() if image else text)
            began = time.monotonic()
            # a request's own brain and limit, if its skill names them (turn.Turns.chat)
            # the person's own written or spoken words start this turn: never a Continue, never a photo (turn.Terms)
            res = await self.turns.chat(person, cid, prompt, resume=resume, asked=asked, image=image, request=request,
                                        own_words=bool((text or "").strip()) and not is_continue and not image)
            if ask.timeline is not None:
                ask.timeline.mark("AI")
            if res.session_id:
                self.state.set_session(cid, res.session_id)
                if told_at is not None:
                    self.chat_facts.told(cid, told_at)       # what reached the chat until this message is behind it
            log.info("Answered %s in chat %s (%s, %.0f s)%s", person.name if person else "system", cid,
                     f"{res.cost_usd:.3f} USD" if isinstance(res.cost_usd, (int, float)) else "cost unknown",
                     time.monotonic() - began, f", error {res.error}" if res.error else "")
            if sk is not None and sk.deliver and not (res.problem or res.error or res.stopped_at_limit):
                async def again(words: str, sid=res.session_id):
                    follow = await self.turns.chat(person, cid, words, resume=sid, request=request)
                    if follow.session_id:
                        self.state.set_session(cid, follow.session_id)
                    return follow
                res = await request.carried(res, again, lambda inv, account: self.fault_offers.ensure(
                    cid, inv, account, asked or "", float(inv)))
            # what the person receives — text, buttons, offers carried: turn_reply.py decides, in its order
            reply = await self.turn_reply.compose(
                cid, res, asked=text or "", page=sk.deliver.get("page") if sk is not None else None,
                may_start_job=lambda: tool_access.may_start_job(pol, self.server_tools, person, cid),
                is_continue=is_continue, person_id=person.telegram_id if person else None, request=request)
            answered()                                       # "typing…" ends: the answer is going out
            # what follows the answer, in its order (answering.Answering): sent with the camera pictures the AI looked
            # at, its offers, its approvals, its jobs, its voice
            await self.answering.deliver(cid, reply, res.photos, res.approvals, aloud=ask.aloud, timeline=ask.timeline,
                                         asked=answering.Asked(text or "", ask.spoken,
                                                               person.language if person else None))

    # ------------------------------------------------------------------ button presses
    async def handle_callback(self, q: dict):
        """A button press, as Home Assistant fired it. Only presses on the agent's OWN messages are handled:
        a press on a Home Assistant message (the gate button) is its automation's, and is left alone —
        not even answered, so Home Assistant's own answer is the one the person sees."""
        msg = q.get("message") or {}
        cid = q.get("chat_id") or (msg.get("chat") or {}).get("id")
        mid = msg.get("message_id")
        if not self.state.is_own_message(cid, mid) or button_data.villas(q.get("data")):
            return                       # a press of the villa's own buttons on a card VESTA took over: the villa's
        cid = int(cid)
        data = q.get("data") or ""
        presser = q.get("user_id")
        qid = q.get("id")
        pol = self.policy()

        async def toast(text: str):
            await self.delivery.toast(qid, text)

        await self._pressed(data, cid, pol.roster.member(presser, cid, q.get("from_first")), toast,
                            lambda person, parts: press.from_telegram(q, cid, person, parts, toast))

    async def _pressed(self, data: str, chat: int, person: Person | None, toast, make) -> None:
        """A press, wherever it was made (`make(person, parts)`: press.from_telegram, press.from_tablet), handed to its
        kind's handler. ⚠️ ONE TABLE OF BUTTON KINDS (button_data.py): each kind's handler below; who must be
        registered, once — a tablet's press goes through exactly what a Telegram press does (ticket 22 of "One inbox")."""
        kind, parts = button_data.read(data)
        # ⚠️ ANSWERED IN THE CHAT'S LANGUAGE (owner, 2026-12-14): as its cards' Status (notice.Notices.lang)
        lang = self.notices.lang(chat)
        handle = {button_data.APPROVAL: self.approvals.press, button_data.CONTINUE: self._press_continue,
                  button_data.ALERT: self._press_alert, button_data.REPORT: self._press_report,
                  button_data.TICKET: self.fault_offers.press, button_data.COMMAND: self.command_offers.press,
                  button_data.DECLINE: self.command_offers.decline, button_data.PHOTOS: self.visits.album}.get(kind)
        if handle is None:
            return await toast(press_answer("unknown", lang))
        # a listed group's member presses with its role (Roster.member); a tablet's profile as the Kiosk stamped it
        if kind in button_data.FOR_PEOPLE_ONLY and person is None:
            return await toast(NOT_LISTED)
        p = make(person, parts)
        p.lang = lang
        await handle(p)

    async def _press_continue(self, p: "Press") -> None:
        # ⚠️ ITS ANSWER IS TAKEN BEFORE THE CONTINUE IS USED UP (review of 2026-12-25): room was only looked at here and
        # taken later (converse), so a message answered in between used the Continue up and then refused it. Taken
        # now, in one step (allowance.Pace.take): full, the Continue stays to be pressed once an answer is free again;
        # a Continue that cannot be used gives its place back.
        who = p.person.telegram_id if p.person else None
        over = self.answers_pace.take(who, p.chat) if p.person else None
        if over is not None:
            await p.toast(allowance.answers_said(over, p.lang))
            return await self._tell_owner_answers(over, p.person, p.chat)
        cont = self.state.use_continuation(p.parts[0], p.chat, p.presser)
        if not cont or cont.get("not_yours"):
            if p.person:
                self.answers_pace.give_back(who, p.chat)
            return await p.toast(press_answer("not_yours" if cont else "answered", p.lang))
        await p.toast(press_answer("continuing", p.lang))
        await self.converse(p.chat, p.person, "", resume=cont["session_id"], is_continue=True, counted=True,
                            request=self.requests.resume(cont.get("invoked"), cont.get("inv")))

    async def _press_alert(self, p: "Press") -> None:
        # the presser as this chat knows them (Roster.member: one person may be both owner and fm, each with its name)
        await self.buttons.press(p.chat, p.parts, p.person, p.toast, name=p.person.name, pressed=p.mid,
                                 anywhere=p.place == press.TABLET, lang=p.lang)

    async def _press_report(self, p: "Press") -> None:
        if not tool_access.may_start_job(self.policy(), self.server_tools, p.person, p.chat):
            return await p.toast(tool_access.start_job_off(lang=p.lang))
        problem, name = p.parts
        # the pressed message stands for the report until it arrives (chat_jobs.py)
        said = self.jobs.start_without_ai(name, problem, p.chat, waiting_mid=int(p.mid) if p.mid else None,
                                          by=p.person.name, lang=p.lang)
        await p.toast(said)
        if p.mid:
            # the message itself says so, its buttons gone: a toast alone is easily missed ("nothing happened")
            # where it stands, under the line at the bottom, as every update of a message (layout.py). The answer the
            # buttons came with is its body whole: an answer of the AI's, never cut apart at a line of its own (review 21)
            await self.delivery.edit(p.chat, p.mid, layout.render(layout.parts(body=p.words, status=said)))

    async def _server_tools(self) -> list[dict]:
        """HA MCP's tool list, read again when the agent has none yet."""
        if not self.server_tools:
            await self.refresh_server_tools()
        return self.server_tools

    async def _tell_owner_siren(self, text: str) -> None:
        await self.outcome.carry_out({"send": [{"to": "owner", "text": text, "title": SIREN_TITLE}]})

    async def _tell_unreachable(self, chat: int, error: str) -> None:
        """⚠️ TOLD ON TELEGRAM, ONCE (architecture review 25): only the VESTA Agent page named a person Telegram refuses —
        Fabien never pressed Start and missed every message meant for him. Said to the owner's chats (never to the
        refused one) the first time; again only once it was reached in between."""
        names = self.policy().roster.names_of(int(chat))
        if not names:
            return
        who = " / ".join(names)
        fix = (f"they open a private chat with @{self.bot_username or 'the bot'} and press Start (or send /start) once"
               if chat > 0 else f"the bot is added to the group again, and the group's new chat listed in "
                                f"{villa_recipients.WHERE}")
        await self.outcome.carry_out({"send": [{"to": "owner", "title": "Not reachable on Telegram", "text": f"{who} cannot be reached on Telegram: Telegram "
                                                f"refuses the agent's messages. Until {fix}, their messages go nowhere."}]},
                                     skip=[int(chat)])
        log.info("Told the owner that chat %s cannot be reached", chat)

    # ------------------------------------------------------------------ scheduled model jobs
    async def housekeeping(self) -> None:
        if not self.server_tools and _now_local(self.s.timezone).minute % 10 == 0:
            await self.refresh_server_tools()
        # ⚠️ A FAULT CLOSED IN THE KIOSK REACHES TELEGRAM WITHIN 5 MINUTES (owner, 2026-10-10: "will a Close in the cockpit
        # also act on the Telegram notifications?"): the Kiosk was read at start, at 01:30 and after the night check
        # only — an alert closed in the Cockpit kept its buttons in every chat for hours
        if self.kiosk.enabled and self.kiosk_faults_every.due():
            await self._safe(self.tickets.repair())
        # the villa's lists of who gets the messages, read as often as the Kiosk's faults: a change in Settings reaches
        # the agent at once (on_ha_event WATCHED), here within 5 minutes when the socket missed it (villa_recipients)
        if self.recipients_every.due():
            await self._safe(asyncio.to_thread(self.read_recipients))
            await self._safe(self.tell_villa_values())
            if self._unfinished is None or self._unfinished.done():     # beside the rest: one may take minutes
                self._unfinished = asyncio.create_task(self._safe(self.unfinished_alerts()))
        # a request for approval nobody answered says so, in every chat, and loses its buttons (approvals.py)
        await self._safe(self.approvals.expire())
        # a copy Telegram did not take the last change of (a network blip): tried again (incident_thread.py)
        await self._safe(self.thread.catch_up())
        # ...and a copy the tablet did not get (the Kiosk down, restarting, refusing): an alert card, an answer in a
        # tablet's conversation — sent again (kiosk_owed.py)
        await self._safe(self.owed.retry())

    # ------------------------------------------------------------------ the VESTA Agent page's requests
    async def on_request(self, req: dict) -> dict:
        """What the page asks of the running agent (requests_box.py): it has no Home Assistant access itself."""
        if req.get("kind") == "refresh_tools":
            await self.refresh_server_tools()
            return {"ok": bool(self.server_tools), "tools": len(self.server_tools)}
        if req.get("kind") == "villa_setting":
            return await self.villa_setting(str(req.get("entity_id") or ""), req.get("value"))
        if req.get("kind") == "automations":
            return await self.automations_request(req)
        if req.get("kind") == "try":
            try:
                skill, script, args = requests_box.try_of(req)
            except ValueError as e:
                return {"ok": False, "error": str(e)}
            return await asyncio.to_thread(self.try_command, skill, script, args)
        return {"ok": False, "error": "Unknown request."}

    async def automations_request(self, req: dict) -> dict:
        """The Automations tab: the villa's package automations read, a chart's readings, a save, a reversal
        (package_automations.py). One save at a time: the second waits, then reads the file the first one left."""
        from vesta_shared.ha_client import HAError
        from .history import History
        from .package_automations import PackageAutomations
        do, rid = req.get("do"), str(req.get("rid") or "")
        writes = do in ("save", "undo")
        desk = PackageAutomations(self.packages_factory(), History(self.s.history_path) if writes else None,
                                  siren=self.policy().siren_entity)

        def step(n: int) -> None:
            try:
                if rid:
                    requests_box.step(self.s.data_dir, rid, n)
            except OSError:
                log.warning("the page cannot be told how far the save is", exc_info=True)     # the save itself goes on
        try:
            if do == "read":
                return await asyncio.to_thread(desk.read)
            if do == "readings":
                return await asyncio.to_thread(desk.readings, req.get("ids") or [])
            if writes:
                async with self._automations_lock:
                    res = await asyncio.to_thread(desk.undo, int(req["id"]), step) if do == "undo" else \
                        await asyncio.to_thread(desk.save, req.get("edits") or {}, req.get("seen") or {}, step)
                self.state.log("executed" if res.get("ok") else "failed",
                               {"system": True, "domain": "automation", "service": f"package file {do}",
                                "entity": ", ".join(res.get("saved") or req.get("edits") or []), "error": res.get("error")})
                return res
        except HAError as e:
            log.warning("the Automations tab (%s): %s", do, e)
            return {"ok": False, "error": str(e)}
        return {"ok": False, "error": "Unknown request."}

    async def villa_setting(self, entity_id: str, value) -> dict:
        """The Limits tab's save of a behaviour the villa sets itself (params.VillaParams.villa_setting): the helper set
        on the villa, within its own bounds, and the skills' copy told at once."""
        from vesta_shared.params import keep_state, kept_params
        from vesta_shared.skill_settings import behaviour_names
        from vesta_shared.store import Store
        store = Store(self.s.store_path)
        names = behaviour_names(self.s.skills_dir)
        obj = entity_id.partition(".")[2]
        now = kept_params(store).villa_setting(obj[len("vesta_"):]) if obj.startswith("vesta_") else None
        if not now or now["entity_id"] != entity_id:
            return {"ok": False, "error": f"The villa has no setting {entity_id}."}
        if not isinstance(value, (int, float)) or isinstance(value, bool) or \
                (now["min"] is not None and value < now["min"]) or (now["max"] is not None and value > now["max"]):
            return {"ok": False, "error": f"{entity_id} takes a number from {now['min']} to {now['max']}."}
        if not await self.actions.set_villa_setting(entity_id, value, names):
            return {"ok": False, "error": "The villa's system did not take it (see the agent's log)."}
        keep_state(store, entity_id, str(float(value)))
        return {"ok": True}

    def try_command(self, skill_name: str, script: str, args: list[str]) -> dict:
        """Skills › Offline Test: one command on the live villa, its arguments checked as when the AI asks, run
        and judged as every run (script_run.py) — and NOT carried out: its messages and tickets are shown in the
        answer, never sent or recorded. A switched-off skill can be tried: that is how its owner finds out."""
        from .skills import ToolError, take_run_file, validate_script_args
        skill = self.skills.all(include_off=True).get(skill_name)
        # a report run's file chosen on the page is copied in first (skills.take_run_file): the test runs in out/ itself
        args = [take_run_file(self.s.out_dir, a) for a in args]
        try:
            final = validate_script_args(skill, skill_name, script, args, self.s.out_dir)
        except ToolError as e:
            return {"ok": False, "error": str(e)}
        # ⚠️ A TEST SAYS IT IS ONE (owner, 2026-10-13): "Only the owner answers proposals" to the owner's own test — and
        # had it passed, the answer would have been recorded. A script that writes its own records reads VESTA_ASKER
        # "page" and checks without writing.
        ans = script_run.run(dataclasses.replace(self.s, asker=script_run.PAGE), self.state, skill, script, final,
                             by=script_run.PAGE)
        return {"ok": ans.ok, "exit": ans.code, "verdict": ans.verdict, "verdict_words": ans.verdict_words, "seconds": ans.seconds,
                "output": ans.stdout[:limit("page.try_output_chars", 60000, unit="characters", group="text", lo=1000, hi=1000000,
                                            says="Maximum length of script output displayed for an Offline Test.",
                                            reached="Excess output is not displayed.")],
                "error": ans.error}

    def nightly_at(self) -> str | None:
        """When the job a skill marks `kiosk: nightly_check` runs ("02:00"), None without one: the Kiosk's Next check
        (kiosk_cadence) and how long a fault the night check closed is watched (Tickets._next_night)."""
        from .skills import kiosk_jobs
        return next((at for sk in self.skills.all().values() if (at := kiosk_jobs(sk).get("nightly_check"))), None)

    def kiosk_cadence(self) -> dict | None:
        """This agent's timing for the Kiosk's heartbeat (agent-contract.json `heartbeat.cadence`): how often its code
        jobs look (the scheduler's tick) and when the job a skill marks `kiosk: nightly_check` runs — read at each beat,
        so a changed schedule or a skill switched off shows at the next one; `lastLookAt`, when that tick last started
        (the card's Next check counts from it). None without a nightly job: the Kiosk then says no number rather
        than a wrong one."""
        nightly = self.nightly_at()
        if not nightly:
            return None
        look = getattr(getattr(self, "scheduler", None), "last_look", None)
        return {"checkMinutes": int(scheduler_every().total_seconds() // 60), "nightlyAt": nightly,
                **({"lastLookAt": look.astimezone(timezone.utc).isoformat(timespec="seconds")} if look else {})}

    async def _ask_changed(self) -> None:
        """What stops a question changed: the Kiosk is told now, not at the next beat (its button follows)."""
        try:
            self.kiosk_answered(await self.kiosk.heartbeat(None, self.kiosk_cadence(), self.ask_health.said))
        except KioskError as e:
            log.warning("Ask VESTA's state not told to the Kiosk: %s", e)

    async def _safe(self, coro):
        try:
            await coro
        except Exception:  # noqa: BLE001
            log.exception("task failed")

    async def finish_running(self, also=()) -> int:
        """At a stop: every background job that must finish (background.py: the villa's messages, Home Assistant's
        events, a tablet question, a scheduled job, VESTA card's push, a visit's choice of photo; `also`) given
        STOP_FINISH_S to finish, then cut, the rest cut after them. How many finished.

        ⚠️ WORK RUNNING IS GIVEN A FEW SECONDS (owner, 2026-11-20, #199): an update stopped the agent between Telegram
        taking a copy and its record, cancelled at once. Well inside the host's grace (vesta-agent.yaml
        stop_grace_seconds); what is still running then is cut as before."""
        for t in also:
            background.keep(t, "stop", finish=True)
        return await background.stop(STOP_FINISH_S)

    async def redraw_buttons(self) -> int:
        """At start: every open alert's copies show the buttons as this version draws them (owner, 2026-12-31: "redraw the
        existing notification with the new icon type"), never only from their next step on. How many changed."""
        n = 0
        for iid in open_incidents(self.s.store_path):
            try:
                n += await self.thread.rebuttoned(iid, lambda chat, i=iid: self.buttons.still(i, chat))
            except Exception:  # noqa: BLE001 — that alert keeps its buttons to its next step; the others go on
                log.exception("Incident #%s: its buttons could not be drawn again", iid)
        if n:
            log.info("Telegram: the buttons of %s open alert message(s) drawn again, without a sound", n)
        return n

    # ------------------------------------------------------------------ main
    async def main(self, stop: asyncio.Event):
        await self.start()
        await self._safe(self.tidy())
        # the start, said before any check can run (vesta_shared.villa_contact): the time the agent was stopped is
        # never the villa's silence, and what it last heard before is what the catch-up reads from
        from vesta_shared import villa_contact
        from vesta_shared.store import Store
        last_heard = villa_contact.started(Store(self.s.store_path), datetime.now(timezone.utc))
        self.scheduler = Scheduler(self.s, self.skills, self.state, self.run_code_job, self.jobs.run,
                                   self.rebuild_pack, self.housekeeping, self.work)
        tasks = [asyncio.create_task(self.scheduler.run(stop)), asyncio.create_task(self._safe(self.redraw_buttons()))]
        if self.s.ha_url and self.s.ha_token:
            events = HaEvents(self.s.ha_url, self.s.ha_token, self.on_ha_event, self.beat, headers=self.cf_headers,
                              watch=tuple(villa_recipients.HELPERS.values()),
                              back=lambda since: self._safe(self.catch_up(events.connected, since.isoformat())))
            tasks.append(asyncio.create_task(events.run(stop)))
            tasks.append(asyncio.create_task(self._safe(self.catch_up(events.connected, last_heard))))
        if self.kiosk.enabled:
            tasks.append(asyncio.create_task(self.kiosk.heartbeats(stop, cadence=self.kiosk_cadence,
                                                                   answered=self.kiosk_answered,
                                                                   ask=lambda: self.ask_health.said)))
            tasks.append(asyncio.create_task(self.ask_health.watch(stop, self._ask_changed, ai_changed=self.ai_outage.changed)))
            if hasattr(self.kiosk, "origins"):
                tasks.append(asyncio.create_task(self.kiosk.origins(stop)))     # VESTA's public address
            # the tablets' questions (tablet.py): collected from the Kiosk, which never calls the agent
            tasks.append(asyncio.create_task(self.tablet.listen(stop, self.on_tablet)))
            tasks.append(asyncio.create_task(self.saves_refused.watch(stop)))   # the owner told of refused saves
        tasks.append(asyncio.create_task(requests_box.serve(self.s.data_dir, self.on_request, stop)))
        tasks.append(asyncio.create_task(self.standstill.watch(stop)))    # the owner told of a slow agent
        tasks.append(asyncio.create_task(usage_log.watch(stop)))      # the memory each part holds, one line an hour
        tasks.append(asyncio.create_task(self.siren.watch(stop)))     # stops the siren on time, after a restart too
        await stop.wait()
        log.info("Stopping")
        await self.finish_running()
        for t in tasks:
            t.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)
        if self.tg:
            await self.tg.close()
        if hasattr(self.kiosk, "close"):
            await self.kiosk.close()            # its one connection pool (kiosk.Kiosk._session)


async def _run(settings) -> None:
    stop = asyncio.Event()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGTERM, signal.SIGINT):
        try:
            loop.add_signal_handler(sig, stop.set)
        except (NotImplementedError, RuntimeError):  # pragma: no cover
            pass
    blocking = [p for p, b in settings.problems() if b]
    if blocking:
        for p in blocking:
            log.error("Setting missing: %s", p)
        log.error("The VESTA Agent is waiting: fill the host's Configuration tab, save, and restart the app.")
        await stop.wait()
        return
    await Vesta(settings).main(stop)
    log.info("Stopped")


def main():
    from . import config

    logging.basicConfig(level=logging.INFO, stream=sys.stdout, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    s = config.load()
    if s.log_level == "debug":
        logging.getLogger().setLevel(logging.DEBUG)
    sys.path.insert(0, s.shared_dir)
    asyncio.run(_run(s))


if __name__ == "__main__":
    main()
