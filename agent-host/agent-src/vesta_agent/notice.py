"""A message the agent sends on its own — an alert, its reminder or escalation, a night check's finding, a report —
and the one heading every such message carries (owner, 2026-10-11, the order and shape the owner drew):

    #9-P1, Existing                           ← in bold (vesta_shared.message_layout: the one shape and style)
    <the alert>                               ← as a quote
    ⚙️ Still-there alert sent 15:17 (Owner and FM)   ← this step, a quote in italics: what, when, why, and whom it is shared
                                                       with when that is another role than the chat's (owner, 2027-01-02)

A message about no incident is headed the same way, by its title (owner, 2026-10-12: one layout):

    Approval request

The heading keeps its "To" (said on the last line when shared: layout.shared), which names the ROLES a message is for (message_format.audience: "Owner", "Facility Manager", "Owner & Facility
Manager") — never a person's name (owner, 2026-10-13: "To: Fabien, JM" became "To: Facility Manager"). ⚠️ A CHAT'S
COPY NAMES WHOM THAT COPY WENT TO (owner, 2026-11-12, #167-P2: the facility manager's still-there read "To: Owner & FM"
because the owner had been told by the escalation the day before): the roles of the step it was sent for, a role the
alert's priority does not reach followed by "(escalation)" — "To: FM", and in the owner's group "To: Owner
(escalation)"; the Status lines keep who got each step. The tablet's one card is everyone's: every role the incident
went to and its priority reaches, each escalated one said so. A priority that reaches nobody says what it does
instead, in the desk's words ("To: digest", "To: log") — never the roles of the chat the villa's rule posted in (a
P3's own message in the owner's group read "To: Owner"). A message about no incident is for
its role (`to`), else the roles its chat is listed with. The title says "new" for an incident's first notice, "closed"
for the one that ends it, "existing" otherwise. Since 2026-12-07 a copy shows one bottom line, no list of earlier
notices: the incident keeps ONE story (`story_lines`), which the tablet's card tells (`everyone`) and the Kiosk fault
too (`story`); which chats a step is meant for stays each chat's own (`meant`, status_story.seen_by). A reply to a
person in a chat carries none: it answers them.

⚠️ ONE PLACE (owner, 2026-10-10: "coded in the simplest possible way, DRY"). The incident's line was written by the
skill ("Incident #9 · Still there…"), its earlier messages by the thread ("Earlier messages: …") and nothing at all
named who a message was for. The skill now writes only what happened; this writes the rest, for every skill.
"""
from __future__ import annotations

from vesta_shared.message_format import (ON_TELEGRAM, PRESSED_STAGE, ROLE_WORDS, STEP_SLOT, STEPS, UNTITLED,
                                         audience, audience_why, folds)
from vesta_shared import status_words
from vesta_shared.limits import limit
from vesta_shared.messaging import incident_tag
from vesta_shared.problems import again_days
from vesta_shared.timeutil import moment, moment_label

from datetime import date, datetime, timezone
from zoneinfo import ZoneInfo
from typing import Callable

from . import layout, status_story
from .status_story import STRONGER_STAGE, _NO_STEP, _cut, listed, observed, resent_into, standing, stays  # noqa: F401


#: The steps that are notes, not notices sent (note_step): a ticket someone took on in the Kiosk (app.py) — the Kiosk's
#: card says it already, as its own step — and an alert's close once its watch is over (incident_thread.py).
TAKEN_STAGE = "taken"
CLEARED_STAGE = "cleared"
#: The step of a close (message_format.STEPS "closed"): told by its bottom line while it stands (Notices.history_lines)
CLOSED_STEP = "closed"
#: The step a Need help makes (message_format.STEPS "escalated"): its line says the press (Notices.history_lines)
ESCALATED_STAGE = "escalated"
#: A line of a visit's story (owner, 2026-11-06: one visit, one story): what was seen, in the desk's words, kept under
#: its `fold` key — the same key again is the same line said anew (Notices.observe), never a notice sent
SEEN_STAGE = "seen"
#: Between a step's line and the desk's words on the bottom line.
STEP_SEP = ", "
EXISTING = "existing"
def history_kept() -> int:
    """An incident's history kept: its first notice, a line counting those dropped, and the latest ones (review 28:
    after 20 notices the first alert vanished without a word)."""
    return limit("alerts.history_lines", 20, unit="lines", group="text", lo=4, hi=500,
                 says="Number of history lines displayed per alert: the first line and the most recent lines.",
                 reached="Intermediate lines are displayed as a count.", told="person")


def note_press(state, incident: int, label: str, name: str, mark: str | None = None, closes: bool = False,
               labels: dict | None = None, place: str = ON_TELEGRAM, told: bool = False) -> None:
    """A button pressed on incident `incident`'s alert, kept in its history (the Kiosk's card says it: Notices.story).
    A button that closes the alert (skill.yaml `closes`: Done, Not a problem) is not kept: its close says "Done on
    Telegram (…)." already. One whose answer says the press (`told`: skill.yaml `tells` — Need help's "🆘 Need help on …
    (Luc): Owner is asked to act.") is kept, its line left to that answer while it is the copy's last word
    (history_lines; architecture review 23, card 4: Need help was said twice until someone acted). `labels`: the button's label in other languages (skill.yaml `labels`), so each chat's Status
    names the press in its own (owner, 2026-10-23). `place`: where it was pressed (message_format ON_TELEGRAM, ON_TABLET),
    as the Kiosk card's story says it — architecture review 21: a press on the tablet read "on Telegram" there.

    ⚠️ EVERY CLOSING BUTTON, NOT DONE BY NAME (owner, 2026-11-05, #118): Not a problem, added beside Done, was kept —
    its card read "- Not a problem on 05/11/2026 00:19 (Jm)" above "✅ Not a problem on 05/11/2026 00:19 (Jm). Watch 1h.".
    """
    if closes:
        return
    history = state.incident_history(incident)
    history.append({"at": datetime.now(timezone.utc).isoformat(), "stage": PRESSED_STAGE, "label": label,
                    "name": name, **({"mark": mark} if mark else {}), **({"labels": dict(labels)} if labels else {}),
                    **({"told": True} if told else {}),
                    **({"place": place} if place != ON_TELEGRAM else {})})
    state.set_incident_history(incident, _kept(history))


def close_said(history: list[dict], line: dict | None = None) -> list[dict] | None:
    """An alert's close is ONE line of its story, whoever says it and however many times: `history` with close line
    `line` as that line, or None when the close standing there says as much already. A close is said up to three
    times, each saying more than the one before — a closing message sent ("Closing note sent 00:29 (to: FM)", no
    words of its own), the close in its own words ("Done on Telegram by Wayan"), the close once its watch is over
    ("Cleared on … Watch 1h") — and the one that says most takes the line, where the close stands (`standing`: its
    problem repeated while it lasts stays under it). No close standing (the alert is open, or came back since): a
    new line. `line` None: only asked whether a close stands (None: it does).

    ⚠️ ONE RULE, NOT ONE PER WRITER (architecture review 2026-11-27, item 3; owner, 2026-11-05, #118: "- Closing note
    sent 00:19" above "- Cleared on … Watch 1h", then the villa's all-clear at 00:27 a second "Closing note sent").
    Notices.record, close_step and note_step each had their own test of the line before them, fixed one after the
    other. The alert's own record keeps THAT it closed and when; its words are the desk's, said once, so they are
    kept here (skills before code: the engine never words a close itself)."""
    def says(h: dict) -> int:
        return {CLEARED_STAGE: 3, CLOSED_STEP: 2 if h.get("note") else 1}.get(h.get("stage"), 0)
    at = standing(history)
    stood = says(history[at]) if at is not None else 0
    if line is None:
        return None if stood else history
    if not stood:
        return history + [line]
    return history[:at] + [line] + history[at + 1:] if says(line) > stood else None


def close_step(state, incident: int, note: str, note_in: dict | None = None) -> None:
    """Incident `incident` closed with `note` (who closed it, where, when; `note_in`: its other languages): its closing
    step in its history, in the close's own words — every close, however it was made (`close_said`: once).

    ⚠️ A CLOSE KEEPS ITS OWN LINE (architecture review 22, card 6): it had one only when a closing message happened to be
    sent ("- Closing note sent 00:29 (to: FM)", the confirmation's time, not the close's), none at all for "Not a
    problem" in the Cockpit, and never who closed it; an alert back within its watch then told its close three ways."""
    note_step(state, incident, CLOSED_STEP, note, note_in)


def note_step(state, incident: int, stage: str, note: str, note_in: dict | None = None) -> None:
    """A step of incident `incident` that is not a notice sent — someone took it on in the Kiosk ("taken"), its close
    in its own words ("closed"), its close once its watch is over ("cleared") — kept in its history in its own words,
    so a later "Status:" still lists it (owner, 2026-10-15). `note_in`: the same words in other languages ({code:
    text}), each chat's line in its own. A close is one line (`close_said`), told in every chat as the close was."""
    history = state.incident_history(incident)
    langs = {k: str(v).rstrip(".") for k, v in (note_in or {}).items() if isinstance(v, str) and v}
    step = {"at": datetime.now(timezone.utc).isoformat(), "stage": stage, "note": note.rstrip("."),
            **({"note_in": langs} if langs else {})}
    if stage in (CLOSED_STEP, CLEARED_STAGE):
        history = close_said(history, step)
        if history is None:
            return
    else:
        history.append(step)
    state.set_incident_history(incident, _kept(history))


def _kept(history: list[dict]) -> list[dict]:
    """The history with its first notice always kept and the dropped ones counted ("- … 3 earlier notices"); a line kept
    last (result.seen `last`: "+3 more photos in VESTA") after every other, whatever was told after it (owner,
    2026-11-07: it stood mid-list, in time order)."""
    history = [h for h in history if not h.get("last")] + [h for h in history if h.get("last")]
    most = history_kept()
    if len(history) <= most:
        return history
    first, rest = history[0], history[1:]
    dropped = sum(h.get("dropped", 1) if h.get("dropped") else 0 for h in rest)
    rest = [h for h in rest if not h.get("dropped")]
    cut = len(rest) - (most - 2)
    return [first, {"dropped": dropped + cut}] + rest[cut:]


def _same_step(last: dict, line: dict) -> bool:
    """Is `line` the step `last` again, right after it — the same kind (message_format.folds), sent the same way (to
    the same reach)? Then it is ONE line, counted (`times`), at its latest moment."""
    return (folds(line.get("stage")) and last.get("stage") == line.get("stage") and not last.get("note")
            and last.get("reach") == line.get("reach"))


def _merged(last: dict, line: dict) -> dict:
    """`last` and `line`, the same step again, as ONE: the latest moment, every chat it went to, how many times
    (`times`), and the moments it was (`ats`, the newest kept: the Kiosk fault's lines of the earlier ones, which it
    replaces, kiosk.noted)."""
    chats = {int(c): set(r or ()) for c, r in last.get("chats") or []}
    for c, r in line.get("chats") or []:
        chats.setdefault(int(c), set()).update(r or ())
    ats = (last.get("ats") or [last["at"]]) + (line.get("ats") or [line["at"]])
    # its id the first one's (status_story.line_id): the fault's line of it is that line, said anew
    return {**last, **line, "id": status_story.line_id(last), "chats": [[c, sorted(r)] for c, r in chats.items()],
            "times": last.get("times", 1) + line.get("times", 1), "ats": ats[-history_kept():]}


def fold(history: list[dict]) -> tuple[list[dict], list[int]]:
    """`history` with every step repeated in a row as ONE line (_same_step): what an engine before 0.6.447 recorded as
    a line per repeat (#125-P1: three "Still-there alert sent 06/11/2026 18:35 (to: Owner & FM)"), as record writes it
    now — and, for each step of `history`, the line that holds it."""
    out: list[dict] = []
    held: list[int] = []
    for h in history:
        if out and h.get("stage") and _same_step(out[-1], h):
            out[-1] = _merged(out[-1], h)
        else:
            out.append(h)
        held.append(len(out) - 1)
    return out, held


def _in_time(history: list[dict], line: dict, at: str) -> list[dict]:
    """`history` with `line` placed in time order: after every step at or before `at`, before the first one later.
    ⚠️ IN TIME ORDER (owner's drill #129: "Seen at Test motion, 22:55–22:58 / Alert sent 22:57 / Test door opened,
    22:55"): VESTA taking over a visit late recorded its alert and its lines as it heard of them."""
    t = moment(at)
    for i, h in enumerate(history):
        mine = moment(h.get("since") or h.get("at"))
        if t is not None and mine is not None and mine > t:
            return history[:i] + [line] + history[i:]
    return history + [line]


def _fold_target(history: list[dict], line: dict) -> int | None:
    """Where story line `line` folds into: the line of its key, wherever it stands — "Seen at Parking → Entrance Left →
    … → Main House Door" stays ONE line across the lock's line and the card sent again between two cameras: one line per
    kind of step, said anew where it began. None: a new line."""
    return next((i for i in range(len(history) - 1, -1, -1) if history[i].get("fold") == line["fold"]), None)


#: 2nd, 3rd, 11th: the English ordinal of "6th time in 7 days" (status_words writes every language's).
_ordinal = status_words._ordinal_en


def when(at: datetime, zone: str) -> str:
    """A moment as every notice says it: 09/10/2026 13:12, in the villa's time (timeutil.moment_label: one format)."""
    return moment_label(at, zone)


class Notices:
    def __init__(self, state, policy: Callable, timezone_name: str, name: Callable[[int], str] | None = None,
                 closed: Callable[[int], bool] | None = None, runs: Callable[[int], int | None] | None = None,
                 reaches: Callable[[int], list[str] | None] | None = None,
                 watching: Callable[[int], bool] | None = None, began: Callable[[int], str | None] | None = None,
                 monitored_until: Callable[[int], str | None] | None = None):
        self.state, self.policy, self.tz = state, policy, timezone_name
        # when an incident's current run began (incidents.Incidents.began): the day its card's strip shows, the day its
        # Status moments are written by (`day`)
        self.began = began or (lambda _iid: None)
        # until when an open visit is monitored (incidents.Incidents.monitored_until, ISO): its bottom line says it
        self.monitored_until = monitored_until or (lambda _iid: None)
        # whether a closed incident is still watched (incidents.Incidents.watching): its copies read "(cleared)", then
        # "(closed)" once the desk said its watch is over (owner, 2026-10-25)
        self.watching = watching or (lambda _iid: False)
        # how many times an incident alerted in AGAIN_DAYS, as its skill stored it (problems.incident_runs): a "back"
        # step's line says it ("- Back at … (2nd time in 7 days), alert sent to …")
        self.runs = runs or (lambda _iid: None)
        # how the alert is named, with its priority (incidents.Incidents.name: "#18-P2", the one name everywhere —
        # owner, 2026-10-29); its number alone without it
        self.name = name or incident_tag
        # whether an incident is closed as its skill stored it: its copies are headed "Closed" (architecture review 25)
        self.closed = closed or (lambda _iid: False)
        # whom an incident's priority reaches, as its skill carried it (incidents.Incidents.reaches): roles, or the
        # word for a priority that reaches nobody ("digest", "log"); None when the skill did not say (an older desk)
        self.reaches = reaches or (lambda _iid: None)

    def lang(self, chat: int) -> str:
        """The language chat `chat` reads its alert cards' Status in (a code of status_words): its row's in the People
        list — a chat listed for several roles, its first row's (one language per copy); English for no chat, a chat
        the list does not name, or a list that cannot be read.

        ⚠️ EACH CHAT ITS OWN LANGUAGE (owner, 2026-10-23): the facility manager reading French and the one reading
        German each got "Reminder sent … (to: FM)" in English, under the villa's own words."""
        if not chat:
            return "en"
        try:
            return status_words.lang_of(self.policy().roster.language_of(int(chat), None))
        except Exception:  # noqa: BLE001 — the card is written in English, never not at all
            return "en"

    @staticmethod
    def _wanted(to) -> set[str]:
        """The roles named by `to` (a role, or several), and nothing else."""
        return ({to} if isinstance(to, str) else set(to or ())) & set(ROLE_WORDS)

    def roles_for(self, chat: int, to=None) -> set[str]:
        """The roles a notice to `chat` is for: `to` (a role, or every role the copy went there for: outcome merges
        them), else the roles whose messages go to the chat (Roster.delivered_roles: the villa's lists) —
        for a private chat that gets none, its person's role."""
        roles = self._wanted(to)
        if roles:
            return roles
        pol = self.policy()
        roles = pol.roster.delivered_roles(chat)
        if not roles and int(chat) > 0 and pol.roster.person(chat) is not None:
            roles = {pol.roster.person(chat).role}
        return roles & set(ROLE_WORDS)

    def own_roles(self, chat: int) -> set[str]:
        """The roles chat `chat` itself is for, whatever a message is to: a copy shared with another names them on its last
        line (message_format.shared_with)."""
        try:
            return self.roles_for(int(chat))
        except Exception:  # noqa: BLE001 — a list that cannot be read: the recipients are said, never not at all
            return set()

    def _reach(self, incident: int) -> list[str] | None:
        """Whom incident `incident`'s priority reaches, as the desk carried it; None when it did not say."""
        try:
            return self.reaches(int(incident))
        except Exception:  # noqa: BLE001 — the heading is written as before, never not at all
            return None

    @staticmethod
    def _reach_words(reach) -> str:
        """What a priority that reaches no role does instead, in the desk's words ("digest", "log"): the "To:" of an
        alert nobody is sent, and the "(to: …)" of its steps."""
        return ", ".join(w for w in reach or () if w not in ROLE_WORDS)

    def went_to(self, incident: int, chat: int, told=(), going=()) -> set[str]:
        """The roles a villa message of `incident` taken over in `chat` (a rule's own alert) is about — the desk's own
        step of this result (`told`), else the roles its priority reaches, else this result's other roles (`going`),
        else those the incident went to so far. The chat's own roles ONLY when the desk did not say whom the priority
        reaches (an older desk): "To:" follows the priority, never the chat the rule posts in (owner, 2026-10-17)."""
        reach = self._reach(incident)
        roles = self._wanted(told) or (self._wanted(reach) if reach is not None else set()) or self._wanted(going) \
            or self.roles_of(incident)
        return roles or (self.roles_for(chat) if reach is None else set())

    def audiences(self, pairs, incident_of) -> tuple[dict, dict, dict]:
        """Who each of one result's notices is for, from its deliveries (routing.Routing.deliveries: (chat, message,
        roles)): ({incident: the roles its "To:" names — the same in every chat}, {(incident, stage): the roles this
        step went to — its bottom line says them}, {id(message): a report's roles}). `incident_of(message)`: its
        incident, or None. Pure of Telegram (architecture review scan 2, 2026-10-19: worked out inside Outcome's
        sending loop, where four "To:" fixes in three days each had to be made).

        A "Need help" escalates to the owner while the presser's own chat gets the answer: only the first is the
        step's. ⚠️ A COPY FOR NO ROLE WIDENS NOTHING (owner, 2026-10-17: "To:" follows the priority): an answer in its
        own chat is about the incident the roles its priority reaches already had — the group's own roles made a P2
        read "To: Owner & FM"."""
        going: dict[int, set[str]] = {}
        told: dict[tuple[int, str | None], set[str]] = {}
        # one message handed to each role apart ({"to": "owner"}, {"to": "fm"}, the same words) is one message, shared
        sent_to: dict[int, set[str]] = {}
        same: dict[tuple, set[str]] = {}
        for chat, item, roles in pairs:
            to = self.roles_for(chat, roles)
            iid = incident_of(item)
            if iid and not roles:
                reach = self._reach(int(iid))
                to = self.roles_of(int(iid)) or (self._wanted(reach) if reach is not None else to)
            if iid:
                going.setdefault(int(iid), set()).update(to)
                told.setdefault((int(iid), item.get("stage")), set()).update(to)
            else:
                sent_to[id(item)] = same.setdefault((item.get("title"), item.get("text")), set())
                sent_to[id(item)].update(to)
        return going, told, sent_to

    def roles_of(self, incident: int) -> set[str]:
        """The roles incident `incident`'s notices went to so far, as its history recorded them."""
        return {r for h in self.state.incident_history(incident) for r in self._roles(h)}

    def heading(self, chat: int, incident: int | None = None, to=None, stage: str | None = None,
                also=None, title: str | None = None, before: int = 0, said: dict | None = None) -> str:
        """The heading of a notice to `chat` (about `incident`), as it stands before this notice is recorded — as facts
        (layout.head), which the layout places (layout.py: the title and whom it is to on top):

            #9-P2, Existing      the incident, its priority, "New" / "Existing" / "Escalation" / "Closed" (`stage`)

        Its "To:" (said on the copy's last line when it is shared: layout.shared) names whom this chat's copy went to
        (`whom`): the step its bottom line says (`said`), else `also`
        (roles), this notice's, when they are the chat's, else the latest earlier step the chat's roles got — a role
        the priority does not reach said "(escalation)" (owner, 2026-11-12). Chat 0 (the tablet's card) names everyone. A message about no incident: its `title`
        (UNTITLED when it has none), and "To:" the roles of `also`, else the chat's of `to`.

        `before`: the heading as it stood before the incident's last `before` steps were recorded — a copy refreshed in
        another chat with the notice just sent, whose own bottom line already says them (its "To:" and its word).

        ⚠️ THE ONE HEADING OF A CHAT'S COPY (architecture review "One answer per question" #2, 2026-10-19): the first
        copy, the villa's own alert taken over, a replaced status AND every other chat's refresh are headed here. The
        refresh had its own path (rehead: the sent copy's heading re-parsed, its lines swapped), and showed the newest
        step twice until the last test of 0.12.251 caught it."""
        if incident is None:
            return layout.head(title or UNTITLED, audience(set(also or ()) or self.roles_for(chat, to)) or "this chat",
                               lang=self.lang(chat), own=self.own_roles(chat))
        history = self.state.incident_history(incident)
        if not before and history and _same_step(history[-1], {"stage": stage, **self._reach_field(int(incident))}):
            # the step this notice is folds into the last one (record): its bottom line says it, never the line above too
            before = 1
        history = _cut(history, before)[0] if before else history
        mine = self.roles_for(chat, to) if chat else set()
        who = self.whom(int(incident), mine, said, also, history) or audience(mine) or "this chat"
        try:
            label = self.name(int(incident))
        except Exception:  # noqa: BLE001 — the heading is written without its priority, never not at all
            label = incident_tag(incident)
        word = self.word(int(incident), stage, bool(history))
        return layout.head(label, who, word, self.lang(chat), day=self.day(int(incident)), until=self.until(int(incident)),
                           own=self.own_roles(chat) if chat else None)

    def card(self, chat: int, incident: int, stage: str | None, roles, status: str, status_in: dict | None = None,
             at: datetime | None = None, *, to=None, also=None, body: str = "", lead: str = "",
             mark: str | None = None, stands: tuple | None = None) -> dict:
        """The card chat `chat` reads (0: the tablet's, everyone's) of `incident` at a step of `stage` told to `roles`
        at `at`, as its parts (layout.parts): its heading (`heading`: the title, "To:", its word), its
        bottom line in the chat's language (`bottom`: the step, then the skill's `status`, `status_in` its other
        languages) and the step it was drawn from (`said`, so the copy another chat gets is drawn in its own:
        `restatus`). `to`, `also`: whom the heading's "To:" may name (`heading`). `stands`: (bottom line, said) of a
        close the copy shows already, kept word for word under the new heading (closed_already.ClosedAlready.stands).

        ⚠️ ONE DRAWER OF A CARD'S FIRST DRAWING (architecture review 2026-11-26, item 3): the agent's own message
        (posting.Poster.post) and the villa's taken over (Outcome.adopt_ha) each spelled these four steps, and the
        per-chat Status change (#201) had to be made in both."""
        if stands is not None:
            line, said = stands
        else:
            lang = self.lang(chat)
            said = layout.step_said(stage, roles, at or datetime.now(timezone.utc), status, status_in, incident)
            line = self.bottom(stage, said["roles"], status_words.pick(status, status_in, lang),
                               at or datetime.now(timezone.utc), incident=incident, lang=lang)
        head = self.heading(chat, incident, to, stage, also, said=said)
        p = layout.parts(body=body, status=line, head=head, lead=lead, mark=mark)
        if said:
            p["said"] = said
        return p

    def redrawn(self, chat: int, incident, parts: dict, head=None) -> dict:
        """A copy's `parts` as chat `chat` reads them now: its heading (`head`: the one drawn for it, else its own
        brought up to date: `retitle`, its "To:" the step its bottom line says) and its bottom line drawn again from
        its step in the chat's language (`restatus`)."""
        if head is None:
            head = self.retitle(incident, parts.get("head") or "", chat, parts.get("said"))
        return self.restatus(chat, {**parts, "head": head})

    def everyone(self, incident, parts: dict) -> dict:
        """A chat's copy as the tablet's card, everyone's: in English, the languages it was said in carried beside it
        (kiosk_messages.of_parts reads its step's `status_in` and the alert's translation `tr`), and the incident's
        story (`story`: every line, whoever it went to, but the steps its bottom line says — `left`).

        ⚠️ THE INCIDENT'S STORY, NOT THE LAST CHAT'S LIST (architecture review 2026-12-14, item 2): every copy kept its
        own list of everyone's lines, and the card told the list of whichever copy was drawn last.

        ⚠️ THE TABLET'S OWN LANGUAGE, NOT THE LAST CHAT'S (architecture review 22, card 4): every chat's copy is told
        in turn and the last drawn was kept — the facility manager's chat reads French, so the tablet read "Rappel
        envoyé …" under an English title. Its Status is drawn again from the step (`said`) for no chat (English), its
        heading drawn in no chat's language, so its alert words are the ones written."""
        h = layout.head_of(parts.get("head"))
        if h and h.get("lang"):
            h = {k: v for k, v in h.items() if k != "lang"}
            parts = {**parts, "head": h}
        # ⚠️ EVERYONE'S "TO:" (owner, 2026-11-12): a chat's copy names whom it went to; the tablet's card, everyone's,
        # names every role the incident went to (`whom` for no chat)
        every = self.whom(int(incident)) if h and str(incident).isdigit() else None
        if every:
            parts = {**parts, "head": {**h, "to": every}}
        if h and str(incident).isdigit():
            parts = {**parts, "story": self.story_lines(int(incident), self.left(int(incident), parts.get("said")))}
        return self.restatus(0, parts)

    def split_in(self, said: dict) -> dict:
        """The words of a step (`said`) in each other language, whole: those that hold the step (STEP_SLOT) with it
        written in, as `bottom` does. What the tablet's card shows in its own language."""
        out = {}
        for lang, words in (said.get("status_in") or {}).items():
            if isinstance(words, str) and STEP_SLOT in words and said.get("at"):
                words = status_words.without_whom(self.bottom(said.get("stage"), said.get("roles") or (), words,
                                                              moment(said["at"]), said.get("incident"), lang))
            out[lang] = words
        return out

    def until(self, incident: int) -> str | None:
        """Until when open visit `incident` is monitored, as a moment is written in the villa's time ("07/11/2026
        06:40"; layout.status_shown shortens it by the alert's day); None for any other incident."""
        try:
            t = moment(self.monitored_until(int(incident)) or "")
        except Exception:  # noqa: BLE001 — the line is written without it, never not at all
            return None
        return moment_label(t, self.tz) if t else None

    def day(self, incident: int) -> str | None:
        """Incident `incident`'s own day in the villa's time (ISO): when its current run began (`began`), the day its
        card's strip shows — else its first step's; None when neither says. Its Status moments are written by it
        (layout.status_shown: "05:14" that day, "08/11 09:20" another)."""
        try:
            at = self.began(int(incident))
        except Exception:  # noqa: BLE001 — read from its first step instead
            at = None
        steps = self.state.incident_history(incident) if at is None else []
        at = at or next((h["at"] for h in steps if h.get("at")), None)
        t = moment(at) if at else None
        return t.astimezone(ZoneInfo(self.tz)).date().isoformat() if t else None

    def whom(self, incident: int, chat_roles=None, said: dict | None = None, also=(),
             history: list[dict] | None = None) -> str | None:
        """THE "To:" of a copy of `incident`, the one answer every heading reads (heading, retitle, everyone).

        A copy whose bottom line is a step sent to roles (`said`: layout.step_said) names those roles — the same as its
        "(to: …)". A step whose line says no "(to: …)" (untimed: a close) names them only in the chats it was for (owner,
        2026-12-31, #397: cleared after its escalation, the owner's group read "FM (watch)", then "Owner (escalation)
        (closed)"). Else a chat's copy (`chat_roles`: the roles it gets) names whom THAT copy went to — `also` (the roles
        of the notice being sent) when it is for the chat, else the latest step of its `history` the chat's roles got
        (owner, 2026-11-12: "To: FM" on the facility manager's still-there, "To: Owner (escalation)" on the owner's
        escalation). Everyone's (the tablet's card, or a chat no step went to yet): every role the incident went to and
        the roles its priority reaches (`reaches`). A role the priority does not reach is followed by "(escalation)"
        (message_format.audience_why). ⚠️ "TO:" FOLLOWS THE PRIORITY (owner, 2026-10-17): a priority nobody is sent says
        what it does instead, in the desk's words ("digest", "log") — never the roles of the chat the villa's rule
        posted in. None when nothing says (an older desk that did not carry it, and no step yet): the caller's own
        fallback.

        ⚠️ ONE ANSWER, DRAWN ONCE (architecture review 2026-12-09, item 1; owner, live #288-P1, 2026-12-08: "#288-P1,
        Owner (existing)" over "Still-there alert sent 01:20 … (to: Owner & FM)"). The heading was drawn from the
        history, then its "To:" overwritten from the bottom line's step afterwards (to_its_step) — two sources, fixed
        twelve times since 2026-10-12. The bottom line's step is now this answer's first source."""
        reach = self._reach(incident)
        wanted = self._wanted(reach) if reach is not None else None
        step = set(said.get("roles") or ()) & set(ROLE_WORDS) if isinstance(said, dict) and said.get("stage") else set()
        mine = set(chat_roles or ())
        says_whom = bool(step) and said["stage"] in STEPS and STEPS[said["stage"]].timed
        if step and (says_whom or not mine or step & mine):
            # an escalation says so whatever its priority reaches (owner, 2026-12-31: "Owner (escalation)"; a P1, sent to
            # the owner from the start, read "Owner (existing)" over "Escalation sent")
            return audience_why(step, set(ROLE_WORDS) - step if said["stage"] == ESCALATED_STAGE else wanted)
        history = self.state.incident_history(incident) if history is None else history
        if mine:
            sent = set(also or ()) & set(ROLE_WORDS)
            sent = sent if sent & mine else next((r for h in reversed(history) if (r := self._roles(h)) & mine), set())
            if sent:
                return audience_why(sent, wanted)
        everyone = {r for h in history for r in self._roles(h)} | set(also or ())
        if reach is None:
            return audience(everyone) or None
        return audience_why(everyone | wanted, wanted) or self._reach_words(reach) or "nobody"

    def history_lines(self, incident: int, latest_excluded: int = 0) -> list[str]:
        """Incident `incident`'s Status lines as the tablet's card shows them (`story_lines`, drawn: status_story.texts)."""
        d = self.day(int(incident))
        return status_story.texts(self.story_lines(incident, latest_excluded), date.fromisoformat(d) if d else None)

    def story_lines(self, incident: int, latest_excluded: int = 0) -> list[dict]:
        """Incident `incident`'s ONE story as the tablet's card keeps it (status_story.lines: every line, whoever it
        went to, in English), each its id, its moment and its words — drawn when shown (layout.status_shown).
        `latest_excluded`: the last steps recorded, left out — those the card's bottom line says (`left`).

        ⚠️ ONE STORY, NOT ONE PER CHAT (architecture review 2026-12-14, item 2; owner, 2026-12-14): every copy kept the
        lines meant for its chat, in its language, recomputed at every step, while Telegram shows one bottom line since
        2026-12-07 — lists nobody saw. Which chats a step is meant for is still each chat's own (`meant`)."""
        return [status_story.as_head(x, self.tz)
                for x in status_story.lines(self, incident, "en", latest_excluded)]

    def left(self, incident: int, said: dict | None) -> int:
        """How many of incident `incident`'s latest steps a bottom line drawn from `said` (layout.step_said) says, so its
        Status leaves them out: the notices recorded since that step was drawn (one result's, as Notices.record writes
        them), and — drawn before its step was recorded — the line that step folds into (`_same_step`: the bottom line
        says the whole line, counted). 0 for a bottom line that is no step (a close, a note: its words), or none.

        ⚠️ READ FROM THE STEP, NEVER FROM A COPY'S LIST (architecture review 2026-12-14, item 2): each copy's list was
        compared with every count of steps left out until one matched (`story_of`), to tell how many its bottom line
        said."""
        # a step's `said` always carries its moment, a note's never: a message sent with no stage is a step too ("update")
        if not isinstance(said, dict) or not said.get("at"):
            return 0
        drawn = moment(said["at"])
        history = self.state.incident_history(incident)
        if drawn is None or not history:
            return 0
        n = 0
        for h in reversed(history):
            if observed(h):
                # ⚠️ ONE LINE PER EVENT, IN ITS TIME (owner's screenshot, 2026-11-15, live #177): a visit's step seen
                # after it keeps the step among the lines, its words on its own line (kiosk_messages._said_on_its_line)
                break
            at = moment(h.get("at")) if h.get("at") else None
            if at is None or at < drawn:
                break
            n += 1
        if not n and _same_step(history[-1], {"stage": said["stage"], **self._reach_field(int(incident))}):
            n = 1
        return n

    def chat_roles(self, chat: int) -> set[str] | None:
        """The roles whose steps are meant for Telegram chat `chat` (roles_for); None for the tablet's card (chat 0), a
        chat of no role or a list that cannot be read: every step."""
        if not chat:
            return None
        try:
            return self.roles_for(chat) or None
        except Exception:  # noqa: BLE001 — every line, as the tablet's, never none
            return None

    def meant(self, incident: int, chat: int, steps: int) -> bool:
        """Is incident `incident`'s latest change meant for chat `chat`: one of its last `steps` notices (none: its last
        line) is meant for the chat (status_story.seen_by)? A copy it is not meant for is left as it is, its bottom line
        its own latest step (owner, 2026-11-20, #201: the owner's group read "Still-there alert sent 11:29 (to: FM)")."""
        roles = self.chat_roles(chat)
        history = self.state.incident_history(incident)
        if roles is None or not history:
            return True
        latest = [i for i in range(len(history)) if not observed(history[i])][-steps:] if steps else [len(history) - 1]
        return any(status_story.seen_by(self, history[i], roles, history, chat=chat) for i in latest)

    def closed_now(self, incident: int) -> bool:
        """Is incident `incident` closed now (False when that cannot be read)?"""
        try:
            return bool(self.closed(int(incident)))
        except Exception:  # noqa: BLE001 — not knowable: every step listed, as before
            return False

    def refold(self, incident: int) -> bool:
        """Incident `incident`'s history recorded a line per repeat (an engine before 0.6.447: #125-P1's three
        "Still-there alert sent … 18:35"): folded as record writes it now (`fold`). True when it was (the tablet's card,
        which tells the story, is told again: IncidentThread.refold); False when nothing repeated.

        ⚠️ FORMAT CHANGES NEED MIGRATIONS (rules/agent-code.md): the alerts open at the update read one line per problem at
        once, on the tablet and in the Kiosk fault, never only from their next step on."""
        old = self.state.incident_history(incident)
        new, _held = fold(old)
        if len(new) == len(old):
            return False
        self.state.set_incident_history(incident, new)
        return True

    def observe(self, incident: int, lines: list[dict], like: dict | None = None) -> dict[int, str]:
        """A visit's story lines (result.seen: {key, note, note_in?, at?}) in incident `incident`'s history — a key it
        holds already is THAT line said anew (`_fold_target`, the one fold: `_merged`), a new key a new line — and the
        heading each chat's copy shows then, its bottom line's notices still left to it (`left`): {chat: heading}.

        ⚠️ ONE VISIT, ONE STORY (owner, 2026-11-06, #125-P1): four cameras, a lock and the living room in two minutes were
        a "Still-there alert sent" line each, and a second alert for the lock. Each kind of step is now one line,
        updated in place on the tablet's card and in the Kiosk fault's story (`story`). `like` ({chat: chat}): a
        chat about to get another chat's copy (visit.Visits.offered), headed as that copy is."""
        history = self.state.incident_history(incident)
        said = {int(chat): (rec.get("parts") or {}).get("said") for chat, rec in self.state.incident_chats(incident)}
        for chat, src in (like or {}).items():
            said.setdefault(int(chat), said.get(int(src)))
        now = datetime.now(timezone.utc).isoformat()
        for ln in lines:
            line = {"at": str(ln.get("at") or now), "stage": SEEN_STAGE, "fold": str(ln["key"]),
                    "note": str(ln["note"]).rstrip("."),
                    "note_in": {k: str(v).rstrip(".") for k, v in (ln.get("note_in") or {}).items() if isinstance(v, str)},
                    **({"since": str(ln["since"])} if ln.get("since") else {}), **({"last": True} if ln.get("last") else {})}
            i = _fold_target(history, line)
            if i is None:
                # a step of the visit where it began among the others; a line of no moment of its own after them
                history = _in_time(history, line, line["since"]) if line.get("since") else history + [line]
            elif history[i].get("note") != line["note"] or history[i].get("note_in") != line["note_in"]:
                history[i] = _merged(history[i], line)
        self.state.set_incident_history(incident, _kept(history))
        return {chat: self.heading(chat, int(incident), before=self.left(int(incident), s)) for chat, s in said.items()}

    def _who(self, roles, reach=None, incident: int | None = None, lang: str = "en") -> str:
        """Whom a step went to, as its line says it: its roles ("FM"), else what its incident's priority does instead
        (`reach`, the line's own record of it; or read from `incident`: "digest" — the desk's word, as it wrote it),
        else "nobody" (in `lang`)."""
        return status_words.who(roles, lang) or self._reach_words(
            reach if reach is not None else (self._reach(incident) if incident else None)) or status_words.nobody(lang)

    def step(self, stage: str | None, roles, at: datetime, run: int | None = None, reach=None, lang: str = "en",
             repeated: int | None = None) -> str:
        """A step as a card's "Status:" says it — what was sent, when, to whom: "Reminder sent 16/10/2026 18:20 (to: FM)",
        "Back at 16/10/2026 18:03, 2nd time in 7 days (to: FM)" (`run`: the how-many-th time; an older record has none;
        `reach`: the words for a step to no role, as recorded), in the chat's language (`lang`: status_words). The ONE
        wording of a step, in its history line and on its own bottom line (`bottom`). `repeated`: how many times it
        came in a row ("…18:35, 3 times (to: Owner & FM)": record folds a repeat into its line)."""
        return status_words.step(stage, when(at, self.tz), status_words.times(run, again_days(), lang),
                                 self._who(roles, reach, lang=lang), lang, repeated)

    def bottom(self, stage: str | None, roles, status: str, at: datetime | None = None,
               incident: int | None = None, lang: str = "en") -> str:
        """The bottom line of a notice of `stage` sent now to `roles`: a timed step (message_format.STEPS) says itself
        first, then the skill's words (`status`, already in `lang`); any other notice's status as it is. `incident`:
        whose — a step to no role says what its priority does instead ("(to: digest)")."""
        if stage not in STEPS or not STEPS[stage].timed:
            return status
        step, words = self._halves(stage, roles, status, at or datetime.now(timezone.utc), incident, lang)
        return f"{step}{STEP_SEP if lang == 'en' else status_words.sep(lang)}{words}" if words else step

    def _halves(self, stage: str, roles, status: str, at: datetime, incident: int | None, lang: str) -> tuple[str, str]:
        """A timed step's bottom line in two: the step alone ("Reminder sent 11:43") and the skill's words with whom
        ("No answer after 15min. (to: Owner & FM)"); the whole step and no words when the skill said none. The skill's
        words go BEFORE whom, so the line ends "(to: …)" like every other (owner, 2026-10-18, #41)."""
        who = self._who(roles, incident=incident, lang=lang)
        line = self.step(stage, roles, at, reach=[who], lang=lang)
        to = status_words.to_tail(who, lang)
        if not status:
            return line, ""
        if STEP_SLOT in status:
            # the words hold the step: one line, nothing apart — and no "(to: Owner)": whom it is shared with ends the line (layout.render)
            return status.replace(STEP_SLOT, status_words.without_whom(line)), ""
        return (line.removesuffix(to), f"{status}{to}") if line.endswith(to) else (line, status)

    def split(self, said: dict) -> tuple[str, str] | None:
        """The tablet's card's bottom line, in English, from the step it was drawn from (`said`: layout.step_said) — its
        state (the step alone) and the words said with it, whom included (`_halves`); None when it is no timed step (a
        note, a close: its words are the line). ⚠️ DRAWN FROM THE STEP, NEVER READ BACK OUT OF THE LINE (architecture
        review 2026-11-14 b, card 2): the words were found in the drawn line by searching for them, so any wording that
        moved them left the whole line as the card's state."""
        stage = said.get("stage")
        if stage not in STEPS or not STEPS[stage].timed or not said.get("at"):
            return None
        try:
            at = datetime.fromisoformat(said["at"])
        except (TypeError, ValueError):
            return None
        return self._halves(stage, said.get("roles") or (), str(said.get("status") or "").strip(), at,
                            said.get("incident"), "en")

    def restatus(self, chat: int, p: dict) -> dict:
        """A copy's parts with its bottom line drawn again for chat `chat`, in the chat's language, from the step it
        was drawn from (`said`: Poster.post and Outcome.adopt_ha keep it; a close's note and its languages,
        IncidentThread.close) — the copy another chat gets of it (IncidentThread.sync). A status kept without it
        (recorded before, or replaced since) stays as it is."""
        s = p.get("said")
        if not isinstance(s, dict) or (s.get("stage") and not s.get("at")):
            return p
        lang = self.lang(chat)
        try:
            words = status_words.pick(s.get("status") or "", s.get("status_in"), lang)
            at = datetime.fromisoformat(s["at"]) if s.get("at") else None     # a note (a close) has no step to time
            return {**p, "status": self.bottom(s.get("stage"), s.get("roles") or (), words, at, s.get("incident"), lang)}
        except (TypeError, ValueError):
            return p

    def story(self, incident: int) -> list[dict]:
        """What a fault's card in the Kiosk tells of incident `incident`, oldest first: [{id, at, note, stage}] — every
        line Telegram's "Status:" shows, in its words without the moment (the Kiosk says the line's own), kept by its id
        (kiosk.noted). ⚠️ ONE STORY (architecture review of visits, 2026-11-07, card 2): status_story.fault, the same
        lines as Telegram's and the tablet's, never a second writer."""
        return status_story.fault(self, incident)

    def word(self, incident: int, stage: str | None = None, history: bool = True) -> str:
        """The title's word for a notice about `incident`: what the notice is (`stage`) — else what the incident is
        (closed: "watch" while it is watched, then "closed") — else "existing" once anything was sent about it, "new" before."""
        if stage and (STEPS[stage].title if stage in STEPS else EXISTING) != "closed":
            return STEPS[stage].title if stage in STEPS else EXISTING
        try:
            # a closing step says what every other copy says: "(cleared)" while it is watched (owner, 2026-10-25)
            if stage or self.closed(int(incident)):
                return "watch" if self.watching(int(incident)) else "closed"
        except Exception:  # noqa: BLE001 — the heading is written without it, never not at all
            pass
        if history:
            # ⚠️ A VISIT UNANSWERED IS STILL A NEW ALERT (owner's drills, 2026-11-06: the tablet's card read "Still open"
            # under a visit's quiet step): its card is redrawn at every step, and where it stands is its last notice's
            # — its alert, or a stronger signal that sent it again — until a reminder or an answer says more
            steps = self.state.incident_history(int(incident)) if str(incident).isdigit() else []
            if any(h.get("fold") for h in steps):
                last = next((h for h in reversed(steps) if not h.get("fold") and h.get("stage")), None)
                if last and (last["stage"] == "new" or (STEPS.get(last["stage"]) or _NO_STEP).listed):
                    return "new"
        return EXISTING if history else "new"

    def retitle(self, incident, head, chat: int = 0, said: dict | None = None):
        """A copy's heading with the title word and the "To:"
        as the incident stands NOW: the word from `word` (closed since: "closed" in every copy — architecture review
        25, the owner's earlier copy kept "New #9" under "Cleared in Home Assistant on …"; open again since, a fault
        reopened in the Cockpit: "existing" — both ways), the "To:" from `whom` (`said`: the step the copy's bottom
        line says, whom it names). The ONE place that says it
        (architecture review, 2026-10-19: the owner's group kept "(closed)" above "Done on … (Wayan)." while the
        facility manager's copy of the same alert read "(existing)")."""
        h = layout.head_of(head)
        if not str(incident).isdigit() or not h:
            return head
        if not h["word"]:
            # ⚠️ A COPY SENT BEFORE 0.12.152 ("For: Jim, P2 Incident: Follow Up #9") gets the new heading whole the
            # first time it changes (review 28: settled, it kept the old look with the new icons, the other chats the new)
            return self.heading(chat, int(incident), said=said)
        history = self.state.incident_history(incident)
        # until when it is monitored as it stands NOW: moved at each step, gone once it closed
        kept = {k: v for k, v in h.items() if k != "until"}
        return {**kept, "word": self.word(int(incident), None, bool(history)),
                "to": self.whom(int(incident), self.roles_for(chat) if chat else None, said, history=history)
                or h["to"], **({"own": sorted(self.own_roles(chat))} if chat else {}), **({"day": d} if (d := self.day(int(incident))) else {}),
                **({"until": u} if (u := self.until(int(incident))) else {})}

    def record(self, incident: int, stage: str | None, sent: list[tuple[int, object]], at: datetime | None = None,
               since: str | None = None) -> int:
        """A notice about `incident` went to `sent` — (chat, the role or roles it was for) — one result's messages being one
        notice: its history line, each chat with the roles it was for. `stage` unset: "new" for the first, "update" after.
        `since`: since when its problem lasts (ISO; a lasting repeat's, the desk's: its line counts from it).
        Returns how many steps it recorded (0 or 1): the ONE answer to "what did this result add" (Outcome's `before`)."""
        if stage == PRESSED_STAGE:
            # the answer to a press in its own chat: the press itself is the story's line (note_press) — recorded as
            # "Update sent", it told the same press as two events (architecture review, 2026-10-15)
            return 0
        history = self.state.incident_history(incident)
        if stage == CLOSED_STEP and close_said(history) is None:
            # ⚠️ ONE CLOSE, ONE STEP (owner, 2026-11-05, #118): the villa's own all-clear at 00:27 of an alert closed with
            # "Not a problem" at 00:19 was a second "Closing note sent" — the same close, its message taken over
            return 0
        reach = self._reach(int(incident))
        # the roles it was for — the chat's own only when the desk did not say whom the priority reaches: a step to
        # no role (a P3's own message, taken over) records what the priority does instead ("digest"), so no later
        # heading reads the chat's roles out of it (owner, 2026-10-17)
        chats = [[int(c), sorted(self.roles_for(c, to) if reach is None else self._wanted(to))] for c, to in sent]
        line = {"at": (at or datetime.now(timezone.utc)).isoformat(), "chats": chats,
                "stage": stage if stage in STEPS else ("update" if history else "new"), **self._reach_field(reach=reach),
                **({"from": str(since)} if since else {})}
        # the steps whose line counts the week (message_format.STEPS "{times}"): a return, and a new number of an alert
        # already seen this week — ONE count, problems.incident_runs
        if line["stage"] in ("back", "new"):
            try:
                run = self.runs(int(incident))
            except Exception:  # noqa: BLE001 — the line is written without its count, never not at all
                run = None
            if isinstance(run, int):
                line["run"] = run
        if history and _same_step(history[-1], line):
            # ⚠️ ONE LINE PER PROBLEM (owner, 2026-11-06, #125-P1): the same step again, right after itself — four
            # cameras' "opened" events of one run — is that line counted at its latest moment, never a line per repeat.
            # Still this result's step (1): the other chats' copies leave it to the bottom line that says it now
            history[-1] = _merged(history[-1], line)
        elif at is not None:
            history = _in_time(history, line, line["at"])        # a step dated by the desk: where it happened
        else:
            history.append(line)
        self.state.set_incident_history(incident, _kept(history))
        return 1

    def _reach_field(self, incident: int | None = None, reach=None) -> dict:
        """What a step records of what its incident's priority does instead of a role (`reach`, or read from
        `incident`): {"reach": [words]}, or nothing when the desk did not say — the ONE shape record and heading compare."""
        reach = self._reach(incident) if incident is not None else reach
        return {"reach": [w for w in reach if w not in ROLE_WORDS]} if reach is not None else {}

    def _roles(self, h: dict) -> set[str]:
        """The roles a history line's notice went to, as recorded. A line recorded before 0.12.181 named people (`to`,
        or chats without their roles): their roles as the People list gives them now, a role's own word read back."""
        roles = {r for _chat, rs in h.get("chats") or [] for r in rs or ()}
        if roles or "reach" in h:              # recorded with its roles (or, knowingly, none): as recorded
            return roles & set(ROLE_WORDS)
        try:
            pol = self.policy()
            roles = {r for chat, _rs in h.get("chats") or [] for r in pol.roster.roles_in(int(chat))}
            names = set(h.get("to") or [])
            roles |= {e.role for e in pol.roster.entries if e.name in names}
        except Exception:  # noqa: BLE001 — a policy that cannot be read: the role words written then
            names = set(h.get("to") or [])
        words = {w.removeprefix("the ").lower(): r for r, w in ROLE_WORDS.items()}
        roles |= {words[n.removeprefix("the ").lower()] for n in names if n.removeprefix("the ").lower() in words}
        return roles & set(ROLE_WORDS)
