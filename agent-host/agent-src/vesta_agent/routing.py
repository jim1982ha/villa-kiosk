"""Which chat a message goes to: the one routing rule, written once (owner, 2026-10-01).

1. A reply to a person goes to the chat they wrote in or pressed a button in: `here`. While a person is
   being ANSWERED (a conversation) or a job they ASKED FOR runs, everything goes to their chat, the
   scripts' messages included — whatever a skill's steps name (owner, fm).
2. A scheduled or alert message goes to EVERY chat of its role: each Telegram chat the villa's list
   of `owner` or `fm` names, a person's or a group's (owner, 2026-10-10; the lists are the VESTA
   Kiosk's since 2026-11-03: vesta_shared.villa_recipients).
3. An approval request goes to the chat it was asked from, or to every owner chat when only the
   owner may approve (or when it was asked from a chat the policy does not know).
4. A chat listed with both roles gets a message meant for both once (Outcome sends each (chat,
   text) once).

Skills say WHO a message is for (`here`, `owner`, `fm`); only this module says WHERE that is — and,
from the same Origin, what the AI is offered (the destinations of send_message, start_job, the report
commands kept for their job). One value for "who is asking", read in one place (architecture review,
2026-10-01: the rule had four homes, and a script run inside a conversation still sent to the fm chat
while the AI's own messages were held to the asker's).
"""
from __future__ import annotations

from dataclasses import dataclass

from vesta_shared.message_format import ROLE_WORDS, ROLES

from .policy import Language, Policy
from .roster import tablet_profile

TARGETS = ("here", *ROLES)


CONVERSATION = "conversation"   # a person writing to the agent in this chat
JOB = "job"                     # a job a person asked for in this chat (a report from the group)
PRESS = "press"                 # a button pressed in this chat (an alert's Done / Need help...)


@dataclass(frozen=True)
class Origin:
    """Who is asking, and in which chat: where `here` points. No Origin: a scheduled job or an alert
    hook — nobody asked, messages go to their role's chat."""
    chat: int
    kind: str = PRESS
    # A job asked for in this chat (kind JOB): which one — its result is told by name, never guessed
    # (chat_jobs.ChatJobs.result; architecture review 12).
    job: str | None = None
    # The role of the person who asked (a job they started): what its run may use is theirs (tool_access.allowed_for;
    # owner, 2026-10-10: "only adjust to who is triggering the request"). None: nobody known.
    role: str | None = None

    @property
    def holds(self) -> bool:
        """Everything goes back to this chat: the person who asked gets the result, and nothing goes to
        a chat nobody asked from (owner, 2026-10-01). Not for a button: its skill may escalate to the owner."""
        return self.kind in (CONVERSATION, JOB)

    @property
    def is_conversation(self) -> bool:
        """A person is being answered: the AI may start a job for them, and a command kept for a job
        (skill.yaml job_only) is refused — the job runs with its own brain and limit instead."""
        return self.kind == CONVERSATION


@dataclass(frozen=True)
class Asker:
    """Who one AI turn is for, decided once before it runs (turn.Turns._run, from its Terms) and handed whole to the
    run's tools (tools.Toolbox.for_run): the person (roster.Person; None: a job, an alert hook), where they asked
    (None: on schedule), a scheduled job's own readers (turn.Terms.audience), and whether the person's own written or
    spoken words started the turn (turn.Terms.own_words: never a Continue, a photo or a job)."""
    person: object | None = None
    origin: Origin | None = None
    audience: tuple[str, ...] | None = None
    own_words: bool = False

    @property
    def role(self) -> str | None:
        return self.person.role if self.person else None

    def direct_now(self, outside, searched) -> bool:
        """May a `direct` action run at once now, without its Approve button? Only in a turn a known person's own
        words started, in a conversation, and while that conversation has read nothing but device look-ups
        (`outside`: tools.Toolbox.outside) and searched no web (`searched`). The one place this is answered; the
        villa's own rules for the action come after it (actions.Actions.request)."""
        return bool(self.own_words and self.person is not None and self.origin is not None
                    and self.origin.is_conversation and not outside and not searched)


class Routing:
    def __init__(self, policy: Policy):
        self.policy = policy

    @staticmethod
    def offered(origin: Origin | None, audience: tuple[str, ...] | None = None) -> list[str]:
        """The destinations send_message offers the AI: the asker's chat only, while someone is asking; for a job on
        schedule (no origin), the roles of its own `audience` (job_audience) and no other — none when it names none.

        ⚠️ A REPORT WRITES TO ITS OWN READERS ONLY (security audit, 2026-12-25, A2-3): every scheduled run was offered
        the owner AND the facility manager, so text planted in what the facility manager's digest read could have the
        AI write to every owner chat."""
        if origin is None:
            return [r for r in ROLES if r in (audience or ())]
        return ["here"] if origin.holds else list(TARGETS)

    def target(self, to: str | None, origin: Origin | None = None, language: str | None = None) -> list[int]:
        """Rules 1 and 2: every chat it goes to. [] when there is nowhere to send it (no origin for `here`, nobody of
        that role in the villa's lists). `language` (a code): a role's chats that read it only — one version of a
        report per language (Roster.languages_for); a person asking reads theirs, so it never narrows `here`."""
        if origin and origin.holds and to in TARGETS:
            return [origin.chat]
        if to == "here":
            return [origin.chat] if origin else []
        if to in ROLES:
            return self.policy.roster.chats_for(to, language)
        return []

    def readers(self, to: str | None, origin: Origin | None = None) -> list[tuple[Language, list[int]]]:
        """Who reads a message for `to`, by language: [(language, its chats)], in the villa's lists' order — one entry
        for a person asking (their chat, in the language saved for them, or the group's row's), one per language its
        chats read for a role on schedule, [] when it goes nowhere.

        ⚠️ ONE ANSWER TO "WHO READS IT IN WHICH LANGUAGE" (architecture review H, 2026-10-23). The job's prompt was told
        the ROLE's languages even when a person had asked ("German and French"), and send_message kept the first
        version for the asker: a French facility manager asking for the daily digest got it in German. The limit's
        page went in the first language to every chat of the role. The job's prompt (ai_jobs), send_message
        (versions) and a job's steps after its limit (ai_jobs.on_limit) all read this."""
        if to in ROLES and not (origin and origin.holds):
            return [(Language.of(c), self.target(to, origin, c)) for c in self.policy.roster.languages_for(to)]
        chats = self.target(to, origin)
        if not chats:
            return []
        return [(Language.of(self.policy.roster.language_of(chats[0], origin.role if origin else None)), chats)]

    def versions(self, to: str | None, origin: Origin | None, text, attachment=None) -> list[tuple] | str:
        """The copies of one message to send, as (language code or None, text, attachment): one per language its
        readers read (readers), or what is missing (a sentence for the AI). `text` and `attachment` are one value, or
        one per language ({"German": …, "French": …}; a code works too).

        ⚠️ EACH READER IN THEIR OWN LANGUAGE (owner, 2026-10-23: the facility manager's daily report came in German
        to a facility manager who reads French, because the role's first row read German): a role read in several
        languages takes one version per language, and a single text is refused there rather than sent to everyone
        in one of them. Read in one language (a person asking, too), it is the version in that language — the first
        one only when none is (the first version was the asker's even when they read the second: review H2)."""
        def by_language(value) -> dict[str, str] | None:
            if not isinstance(value, dict):
                return None
            # a key outside the list is kept as written: with one reader it is still a version to send
            return {(lang.code if (lang := Language.parse(k)) else str(k).strip().lower()): str(v)
                    for k, v in value.items()}
        texts, atts = by_language(text), by_language(attachment)
        langs = [lang.code for lang, _chats in self.readers(to, origin)]
        if len(langs) <= 1:
            pick = (lambda d, v: (d.get(langs[0]) if langs and langs[0] in d else next(iter(d.values()), None))
                    if d is not None else v)
            return [(None, pick(texts, text) or "", pick(atts, attachment) or None)]
        names = ", ".join(Language.of(c).name for c in langs)
        missing = [c for c in langs if not (texts or {}).get(c)]
        if missing:
            return (f"The {ROLE_WORDS[to].lower()}'s people read {names}: give text one version per language, as "
                    f"{{\"{Language.of(langs[0]).name}\": \"…\", …}}"
                    + (f" (missing: {', '.join(Language.of(c).name for c in missing)})" if texts else "")
                    + ". Nothing was sent.")
        if atts is not None and any(not atts.get(c) for c in langs):
            return (f"The {ROLE_WORDS[to].lower()}'s people read {names}: give attachment one page per language, "
                    f"as text, or one file name for all. Nothing was sent.")
        return [(c, texts[c], atts[c] if atts is not None else attachment or None) for c in langs]

    def deliveries(self, items: list, origin: Origin | None = None) -> tuple[list[tuple[int, dict, frozenset]], list[dict]]:
        """Each message in every chat it goes to, as (chat, message, the roles it goes there for), and the messages that
        go nowhere. One copy per chat: of several messages for one incident landing in one chat (a chat listed with both
        roles), the one with the buttons — else the last; of the same text twice, the first.

        ⚠️ THE ROLES ARE MERGED, NEVER DROPPED (architecture review 18): the copy kept for a group listed for the owner AND
        the facility manager was headed "For:" the owner's people only, and its history named only them.
        ⚠️ WHO HEARS A STEP IS DECIDED HERE (architecture review "One answer per question" #4, 2026-10-19): this was
        Outcome's, with the two roles written out again — where a message goes, and for whom, is routing."""
        pairs: list[tuple[int, dict]] = []
        unrouted: list[dict] = []
        for it in items:
            it = it or {}
            chats = self.target(it.get("to"), origin, it.get("language"))
            if not chats:
                unrouted.append(it)
            pairs += [(int(c), it) for c in chats]
        best: dict[tuple, int] = {}
        roles: dict[tuple, set] = {}
        for n, (chat, it) in enumerate(pairs):
            iid = it.get("incident_id")
            k = ("incident", chat, int(iid)) if iid else ("text", chat, it.get("text") or "")
            roles.setdefault(k, set()).update({it["to"]} if it.get("to") in ROLES else set())
            if k not in best or (iid and (it.get("keyboard") or not pairs[best[k]][1].get("keyboard"))):
                best[k] = n
        kept = sorted((n, k) for k, n in best.items())
        return [(pairs[n][0], pairs[n][1], frozenset(roles[k])) for n, k in kept], unrouted

    def approver_chats(self, required_role: str | None, origin_chat: int | None) -> list[int]:
        """Rule 3: where an Approve / Refuse request is sent — never where nobody can press it (Roster.may_approve_in): a
        group listed for both roles acts as the facility manager's, so an owner's request is not sent there."""
        owners = self._may_approve("owner", "owner")
        if required_role == "owner" or origin_chat is None:
            return owners
        if tablet_profile(origin_chat) is not None:
            # ⚠️ ASKED AT A TABLET, EVERY CHAT THAT MAY APPROVE IT (owner, 2026-10-29: "approval required by either FM or
            # Owner, I don't see any notification on the FM Telegram chat"): the tablet's conversation is no chat the
            # request can wait in yet (its buttons: ticket 22 of "One inbox"), so "the owner or the facility manager"
            # means both roles' chats, the owner's first — not the owner's alone, as for a request with no asker
            fms = self._may_approve("fm", required_role)
            return list(dict.fromkeys([*owners, *fms]))
        return [int(origin_chat)] if self.policy.roster.knows_chat(origin_chat) else owners

    def _may_approve(self, role: str, required_role: str | None) -> list[int]:
        """The chats of `role` where `required_role`'s request can be pressed: those the villa's list of the role names
        (Roster.chats_for). ⚠️ ONE LIST (owner, 2026-11-03): a chat that receives a role's messages has its rights, so
        the fallback to the agent's own People rows (review round 15) is gone with them. None listed (the lists never
        read, or naming no chat that may): the request is refused with its reason, or waits on the tablet
        (actions.Actions.request)."""
        return [c for c in self.policy.roster.chats_for(role) if self.policy.roster.may_approve_in(c, required_role)]

    def label(self, chat_id: int) -> str:
        """For the log: which chat this is, never who is in it."""
        return self.policy.roster.chat_label(chat_id)


def job_audience(job: dict) -> tuple[str, ...]:
    """The roles a job's AI may write to on schedule: its `to` (the owner when it names none), then its `also_to`
    (skill.yaml: a weekly page for the facility manager whose three lines also go to the owner)."""
    return tuple(dict.fromkeys([job.get("to") or "owner", *(job.get("also_to") or [])]))


def job_to(job: dict, origin: Origin | None) -> str:
    """Where a job's result goes, as a target word: `here` when it was asked for in a chat, else the job's `to`
    (skill.yaml), the owner when it names none. Written four times in app.py before (architecture review 5)."""
    return "here" if origin else (job.get("to") or "owner")
