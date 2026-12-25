"""One AI turn: who asks → what the run may use, its brain, its limit, its record, its folder → the SDK → one result.

⚠️ DECIDED ONCE (architecture review 14, 2026-10-10). A chat's turn (app._converse) and a report (ai_jobs.AiJobs.run)
each assembled a run by hand: read the tool list, ask tool_access, build a Toolbox, read its names, pass who / limit
/ profile — and runner.run then chose the brain again itself (a profile, else the chat's model) and read the reply
limit a third time. A report asked for in the facility manager's chat was given the skill's tools, not the person's.
Here the TERMS of a run are decided from who asks (chat_terms, job_terms: plain values, tested as such), the run gets
its own folder (config.Settings.in_folder), and the caller gets one TurnResult: the answer, the pictures the AI
looked at, a problem in api_errors' words, whether it stopped at its limit. The owner is told here when no retry can
help (credit, key), whoever asked.

    Terms                              tools · profile (→ model, effort) · limit_usd · who (the record)
    chat_terms(settings, policy, …)    a person in a chat: their role, that chat, the villa's chat brain and limit
    job_terms(policy, …, cfg, origin)  a report: who asked it (origin.role), else SYSTEM and what its skill lists
                                       (tool_access.allowed_for_job), for its own audience; its own brain and limit
    translation_terms(settings, skill) an alert card's words in a chat's language: no tool, the chat brain and limit
    Turns.chat(...) / Turns.job(...)   the run itself
"""
from __future__ import annotations

from dataclasses import dataclass, field, fields
from typing import Awaitable, Callable

from vesta_shared import agent_records

from . import runner, tool_access
from .policy import PROFILES
from .routing import CONVERSATION, Asker, Origin


@dataclass(frozen=True)
class Terms:
    """What one run may do and how it is recorded: decided once, before the run."""
    tools: frozenset[str]          # tool_access keys this run may use (tool_access.allowed_for)
    profile: str                   # policy.PROFILES key: its model and effort
    limit_usd: float               # the run stops here (max_budget_usd)
    who: str                       # agent_records: whose run it is in the Costs tab
    # the skill the run was started for (a scheduled job's, or the command skill a person called): the first of the
    # Costs tab's "Skills" for that run, before those the AI read or ran (runner.Collector.skills)
    skill: str | None = None
    # False: the model answers at once, no thinking — a run whose answer is a few numbers (photo_pick.py: thinking made
    # Haiku write ~1,000 tokens and take 6-15 s to name a photo, half of them cut at the limit; owner, 2026-11-16)
    think: bool = True
    # a scheduled job's own audience: the roles its send_message may reach (its `to`, and its `also_to`). None: a
    # person asked, so every message goes to their chat (routing.Origin.holds)
    audience: tuple[str, ...] | None = None
    # the turn was started by the person's own written or spoken words (never a Continue, the engine's follow-up, a
    # photo or a job): the only kind of turn a `direct` action may run in at once (routing.Asker.direct_now)
    own_words: bool = False

    @property
    def model(self) -> str:
        return PROFILES[self.profile][0]

    @property
    def effort(self) -> str:
        return PROFILES[self.profile][1]


@dataclass
class TurnResult:
    text: str
    session_id: str | None
    stopped_at_limit: bool
    cost_usd: float | None
    problem: str | None            # api_errors' word for why it failed ("credit", "offline", …), None when it ran
    error: str | None
    photos: list[tuple[str, str]] = field(default_factory=list)   # (base64, mime) the AI looked at, each once
    limit_usd: float = 0.0         # the limit it ran under (its Terms): what "Stopped at the limit" says
    approvals: list[str] = field(default_factory=list)   # the approval requests it sent (Toolbox.approvals)
    sent: int = 0                  # messages its send_message delivered (Toolbox.sent)
    attached: list[str] = field(default_factory=list)   # the files they carried (Toolbox.attached)
    offered: int = 0               # faults it offered (Toolbox.offered)
    pages: dict[str, int] = field(default_factory=dict)   # a file sent → its message (Toolbox.pages)
    earlier: str = ""              # RunResult.earlier
    read: list[str] = field(default_factory=list)   # the reading tools it used, each once (Toolbox.read)
    about: list[dict] = field(default_factory=list)   # what those reads were about, each once (Toolbox.about)
    # the roles a scheduled run tried to write to that are not its job's readers (Toolbox.refused_to)
    refused_to: list[str] = field(default_factory=list)

    @property
    def failed(self) -> bool:
        """Nothing usable came back: a known problem, or an error with no answer."""
        return bool(self.problem or (self.error and not self.text))

    def then(self, again: "TurnResult") -> "TurnResult":
        """This turn followed by `again`, a follow-up on the same request (command_request.Request.carried): one result, each field by
        its rule in THEN.

        ⚠️ EVERY FIELD HAS A RULE (architecture review, 2026-10-13): the follow-up was merged by hand, field by field —
        it once lost its stop at the limit (no Continue, review 32), and a field added later would have been dropped
        without a word. A field without a rule fails the test that holds THEN to this class."""
        return TurnResult(**{f.name: THEN[f.name](getattr(self, f.name), getattr(again, f.name)) for f in fields(self)})


def _first(a, b):
    return a or b


def _latest(a, b):
    return b or a


def _summed_cost(a, b):
    return (a or 0) + (b or 0) if (a or b) else None


#: How a follow-up turn's field joins the first turn's (TurnResult.then): what was said first is the answer, what the
#: follow-up ended on is where the request stands, what both did is added up.
THEN = {
    "text": _first, "earlier": _latest, "session_id": _latest, "limit_usd": _latest,
    "stopped_at_limit": lambda a, b: b, "problem": lambda a, b: b, "error": lambda a, b: b,
    "cost_usd": _summed_cost, "sent": lambda a, b: a + b, "offered": lambda a, b: a + b,
    "photos": lambda a, b: a + b, "approvals": lambda a, b: a + b, "attached": lambda a, b: a + b,
    "pages": lambda a, b: {**a, **b}, "read": lambda a, b: a + [t for t in b if t not in a],
    "about": lambda a, b: a + [t for t in b if t not in a],
    "refused_to": lambda a, b: a + [t for t in b if t not in a],
}


def chat_brain(settings, brain: str | None = None, limit_usd: float | None = None) -> tuple[str, float]:
    """The Chat answers' brain and limit per reply (policy.yaml settings.profile, settings.reply_limit_usd: Rules › AI
    brains and limits, the "Chat answers" row) — or the brain and limit a command skill names for its own runs."""
    return brain or settings.profile, float(limit_usd if limit_usd is not None else settings.reply_limit_usd)


def chat_terms(settings, policy, server_tools: list[dict], person, chat: int, brain: str | None = None,
               limit_usd: float | None = None, skill: str | None = None, own_words: bool = False) -> Terms:
    """A person answered in a chat: what THEY may use there, the villa's chat brain and reply limit — or the brain and
    limit the command skill it was called for names (skills.Skill.brain / limit_usd). `own_words`: Terms.own_words."""
    return Terms(frozenset(tool_access.allowed_for(policy, server_tools, person.role if person else None, chat)),
                 *chat_brain(settings, brain, limit_usd),
                 agent_records.for_person(person.name if person else None, chat), skill,
                 own_words=bool(own_words and person is not None))


def translation_terms(settings, skill: str) -> Terms:
    """An alert card's words put in a chat's language (translation.py): no tool, the CHAT ANSWERS' brain and limit
    per reply, recorded as the chat answers' alert translation (agent_records.TRANSLATION).

    ⚠️ PART OF THE CHAT ANSWERS, NOT A JOB (owner, 2026-10-23: "I shall not see a dedicated Job for this, since it shall
    be fully integrated in the existing alert-desk skill, 'inside' the `Chat answers` setting"). 0.12.334–335 ran it
    with the alert desk's own settings.skill_ai pair, listed as an AI job ("alert-translation") and not run until
    "Add them" set it. The chats' brain and limit are always set: a chat that reads another language gets it."""
    return Terms(frozenset(), *chat_brain(settings), agent_records.TRANSLATION, skill)


def job_terms(policy, server_tools: list[dict], name: str, cfg: dict, origin: Origin | None,
              skill: str | None = None, lists: list[str] | None = None, audience: tuple[str, ...] = ()) -> Terms:
    """A skill's AI job: what the person who asked for it may use (origin.role, in origin.chat); on schedule nobody
    asked, so what its skill lists (`lists`: skill.yaml `tools:`), for its `audience` (the roles it sends to) —
    tool_access.allowed_for_job. Its brain and limit are policy.yaml's for the job."""
    role = (origin.role if origin else tool_access.SYSTEM)
    return Terms(frozenset(tool_access.allowed_for_job(policy, server_tools, role, origin.chat if origin else None,
                                                       lists, audience)),
                 cfg["profile"], float(cfg["limit_usd"]), agent_records.for_job(name), skill,
                 audience=None if origin else tuple(audience))


#: what tools.Toolbox.outside holds for outside text read in an earlier turn of the resumed conversation
EARLIER_TURN = "an earlier turn of this conversation"


class Turns:
    def __init__(self, settings, state, policy: Callable, *, server_tools: Callable[[], Awaitable[list]],
                 toolbox: Callable, system_prompt: Callable[[], str],
                 tell_owner: Callable[[str | None, list[int]], Awaitable[None]],
                 safe: Callable[[Awaitable], Awaitable[None]]):
        self.s, self.state, self.policy = settings, state, policy
        self.server_tools, self.toolbox, self.system_prompt = server_tools, toolbox, system_prompt
        self.tell_owner, self._safe = tell_owner, safe

    async def chat(self, person, chat: int, prompt: str, *, resume: str | None = None,
                   asked: str | None = None, image: tuple[str, str] | None = None,
                   request=None, own_words: bool = False) -> TurnResult:
        """A person's message (or a Continue) answered in `chat`. The chat keeps one folder: its turns take turns
        (app.lock), and a Continue reads what the turn before it saved. `request`: the command skill's request it answers
        (command_request.Request): its skill's own brain and limit, its id and web searches for the toolbox.
        `own_words`: the person's own written or spoken words started this turn (Terms.own_words)."""
        terms = chat_terms(self.s, self.policy(), await self.server_tools(), person, chat,
                           request.brain if request else None, request.limit_usd if request else None,
                           request.name if request else None, own_words)
        return await self._run(terms, self.s.in_folder(f"chats/{chat}"), prompt, person,
                               Origin(chat, CONVERSATION, role=person.role if person else None),
                               resume, asked, [chat], image, request)

    async def job(self, name: str, cfg: dict, prompt: str, origin: Origin | None, run_settings,
                  told: list[int], skill: str | None = None, lists: list[str] | None = None,
                  audience: tuple[str, ...] = ()) -> TurnResult:
        """A skill's AI job, in `run_settings`' folder (the one its code steps use after it). `told`: the chats its
        result goes to, so the owner is not told twice in the same chat. `skill`: the skill that declares it, `lists`
        the tools it lists, `audience` the roles the job sends to (job_terms)."""
        terms = job_terms(self.policy(), await self.server_tools(), name, cfg, origin, skill, lists, audience)
        return await self._run(terms, run_settings, prompt, None, origin, None, None, told)

    async def _run(self, terms: Terms, run_settings, prompt, person, origin, resume, asked, told: list[int],
                   image=None, request=None) -> TurnResult:
        tb = self.toolbox(set(terms.tools), run_settings, request)
        # ⚠️ WHAT A CONVERSATION READ, IT HAS READ (review of 2026-12-25): the toolbox is new each turn but the
        # conversation is resumed, so a log or a web page read in one turn could steer a `direct` action in the next
        # ("ok"). A resumed conversation that read outside text starts its turn as having read it (tools.Toolbox.outside),
        # and stays so as long as it is resumed; a fresh conversation starts clean.
        outside = getattr(tb, "outside", None)
        if outside is not None and resume and self.state.read_outside(resume):
            outside.append(EARLIER_TURN)
        # who this turn is for, as one value: the tools read it, and it answers "may a direct action run at once"
        kit = tb.for_run(Asker(person, origin, terms.audience, terms.own_words))
        res = None
        try:
            res = await runner.run(run_settings, self.system_prompt(), prompt, kit, terms, self.state, resume=resume,
                                   asked=asked, image=image)
        finally:
            # also when the turn was cut (an update, a restart): the conversation it resumed has read it all the same
            if outside or getattr(tb, "searched", None):
                for conversation in {resume, res.session_id if res else None} - {None, ""}:
                    self.state.mark_read_outside(conversation)
        out = TurnResult(res.text, res.session_id, res.stopped_at_limit, res.cost_usd, res.problem, res.error,
                         list(tb.photos), terms.limit_usd, list(tb.approvals), sent=getattr(tb, "sent", 0),
                         earlier=getattr(res, "earlier", ""), attached=list(getattr(tb, "attached", [])),
                         offered=len(getattr(tb, "offered", [])), pages=dict(getattr(tb, "pages", {})),
                         read=list(getattr(tb, "read", [])), about=list(getattr(tb, "about", [])),
                         refused_to=list(getattr(tb, "refused_to", [])))
        if out.problem:
            # no credit, a refused key: every reply and report stops until the owner acts (ai_outage.AiOutage.tell decides)
            await self._safe(self.tell_owner(out.problem, told))
        return out
