"""The words of the agent's messages, in ONE place (owner, 2026-10-11: "the formatting shall be centrally defined and
easily and fully re-configurable … without risking to miss any rule"): the roles and how a "To:" names them, every
step of an alert (STEPS), the stages' marks and words, how a person's act and a close are said, where a press was
given.

How those words are laid out — a message written from its parts, a sent message read back into them, and how each
part looks on Telegram — is vesta_shared.message_layout's; the values and blocks of the villa's own files are
vesta_shared.villa_files'.
"""
from __future__ import annotations

from typing import NamedTuple

import re

from . import agreement, profiles
from .close_kind import DONE, KINDS, Close

TO = "To: "
#: The roles as every "To:" line, history line and page names them, in this order (owner, 2026-10-13: "To: Owner",
#: "To: Facility Manager", "To: Owner & Facility Manager" — roles only, never a person's name).
#: ⚠️ THE KIOSK'S PROFILE WORDS (architecture review round 8: "Facility manager" on the tablet, "FM" on Telegram, "Facility
#: Manager" here): each role's profile `label` in the agreement (agent-contract.json profiles), the tablet's own.
ROLE_WORDS = {r: profiles.word(r, "label", d) for r, d in (("owner", "Owner"), ("fm", "Facility Manager"))}
#: The same roles as an alert card says them — its "To:", every line of its "Status:" and its bottom line
#: (vesta_agent/notice.py). ⚠️ "FM" ON AN ALERT CARD (owner, 2026-10-16): "Reminder sent … to Facility Manager" made
#: every update line long; reports and the People page keep ROLE_WORDS. The villa's own alerts say them as the card
#: does (jinja_words; architecture review, 2026-10-17: the same alert read "Facility Manager", then "FM").
ROLE_SHORT = {r: profiles.word(r, "short", d) for r, d in (("owner", "Owner"), ("fm", "FM"))}
#: The roles a message can be for, in ROLE_WORDS order — what routing.Routing sends to and every "To:" names. ⚠️ ONE
#: LIST (architecture review "One answer per question" #4, 2026-10-19): the pair was written out again in routing,
#: in Outcome's merge of a shared chat's roles, in the siren's fallback and in the jobs' targets.
ROLES = tuple(ROLE_WORDS)
#: What joins two roles in a "To:" line.
AND = " & "


def audience(roles) -> str:
    """Who a message is for, as its "To:" line says it: its roles in ROLE_WORDS order, in their short words (ROLE_SHORT:
    "Owner & FM"); "" for none.

    ⚠️ ONE WAY TO SAY IT, EVERY MESSAGE (owner, 2026-11-13: the daily report read "To: Facility Manager" above an alert
    reading "To: FM"): a "To:" line had two forms, the alert card's short one and a long one for reports, notes and
    approvals. Every "To:" now reads the short words; ROLE_WORDS stays for a role named in a sentence (the People page).

    ⚠️ ROLES, NEVER NAMES (owner, 2026-10-13): "To: Fabien, JM" named the people the People list gives each role — a
    message is for a role, whoever holds it. The same words in Home Assistant's own messages (vesta_message.jinja)."""
    wanted = set(roles or ())
    return AND.join(w for r, w in ROLE_SHORT.items() if r in wanted)


#: After a role a copy went to that its alert's priority does not reach ("To: Owner (escalation)"): why it got it
#: (owner, 2026-11-12, #167-P2: "To: Owner & FM" in the facility manager's chat, for a P2 the owner was told of only
#: by its escalation).
WHY_ESCALATION = " (escalation)"


def audience_why(roles, wanted=None) -> str:
    """An alert copy's "To:": its roles as audience says them, each one its priority does not reach (not in
    `wanted`, the roles the priority reaches; None or none: not said) followed by WHY_ESCALATION."""
    have, extra = set(roles or ()), set(roles or ()) - set(wanted or ()) if wanted else set()
    return AND.join(w + (WHY_ESCALATION if r in extra else "") for r, w in ROLE_SHORT.items() if r in have)


def role_words(to: str) -> list[str]:
    """The roles a "To:" line names ("Owner (escalation) & FM" → ["Owner", "FM"]): each its word alone."""
    return [r.strip().removesuffix(WHY_ESCALATION.strip()).strip() for r in (to or "").split(AND.strip()) if r.strip()]


def roles_named(to: str) -> set[str]:
    """The roles a message's "To:" value names ("Owner (escalation) & FM" → {"owner", "fm"}), each by any of its words;
    none for a value that names no role ("this chat", "digest")."""
    names = {w.lower(): r for words in (ROLE_WORDS, ROLE_SHORT) for r, w in words.items()}
    return {names[w.lower()] for w in role_words(to) if w.lower() in names}


def shared_with(to: str, own=None) -> list[str]:
    """The roles a message's last line names (status_words.with_recipients), in ROLES order: every role it is `to`, ONLY
    when it is shared with another role than its chat's `own`; none else. Chat not known (`own` None: a villa message, a
    copy recorded before 2027-01-02): when it is to several roles.

    ⚠️ THE ONE RULE, EVERY MESSAGE KIND (owner, 2027-01-02: "simplify the header to NOT include the roles in it, and add
    it inline in the footer"; for reports and approval requests "only when the message is also shared with another role
    than the role of the channel it has been sent to"): the first line named the roles beside the state, and the same
    chat read its own role on every message."""
    roles = roles_named(to)
    shared = bool(roles - set(own)) if own is not None else len(roles) > 1
    return [r for r in ROLES if r in roles] if shared else []


#: The last line of a message that has none of its own (a report) when it is shared: "Recipients: Owner and FM"
#: (status_words writes each other language's), and what joins two roles in a sentence.
RECIPIENTS = "Recipients: "
AND_WORD = " and "
#: The longest recipients' line any message can carry (every role, the longest language): the room a skill keeps for it in
#: a caption. Its name is the "To:" line's it replaced: released skills import it.
TO_LONGEST = "Destinataires: Propriétaire et FM"
#: The title of a message about no incident whose sender gave it none (an AI's message sent without one; a heading
#: "For: …" recorded before 0.12.175). Every message the agent sends on its own has a title: this is the last resort.
UNTITLED = "Message from VESTA"
#: The label of an alert's where-it-stands section, as messages sent before 2026-12-07 wrote it above their Status lines
#: (no message is written with it since: message_layout.with_bottom); still read, in every language, from a message sent before.
STATUS = "Status"
#: An alert's bottom line starts with one of these (vesta_agent/layout.py; owner, 2026-10-11): its title's word — new,
#: existing, closed — or what the skill marked (vesta_shared.result.MARKS). ⚠️ READ FROM THE AGREEMENT
#: (agent-contract.json `stageMarks`, review Q 3, 2026-10-28): the Kiosk reads an announcement's stage back from these
#: marks, and kept its own copy, so a mark changed here alone would read a cleared alarm as new on the tablet.
STAGE_ICONS: dict[str, str] = {k: v for k, v in agreement.section("stageMarks").items()
                               if not k.startswith("_") and isinstance(v, str)}
#: ⚠️ AN ALERT ENDS IN TWO STEPS (owner, 2026-10-25: "instead of updating the notification title with (closed), mention
#: (Watch) … after the watch time expires, strike the content of the first quote … and then update the title with
#: Closed"): cleared, it is watched — "(cleared)", back within it, it reopens as the same alert; its watch over, it is
#: "(closed)" and struck whole (message_layout.OVER). Both are ends: what an open alert is never says them.
CLOSED_STAGES = ("watch", "closed")
MARK_ICONS = {"help": "🆘", "unchecked": "☑️"}


#: ⚠️ WHAT, WHEN, THEN WHO: every line saying a person's act — a press, an approval, a close or reopen in the Cockpit —
#: reads "<what> on <when> by <who>" (acted). ⚠️ "BY JM", NEVER "(JM)" (owner, 2027-01-02): brackets at the end of a
#: line name its recipients now ("… by Jm (Owner and FM).").
BY = " by {who}"


def by(what: str, who: str = "") -> str:
    """`what` and the person who did it: "Done on Telegram by JM"; `what` alone when nobody is named."""
    return what + (BY.format(who=person(who, what)) if who else "")


def acted(what: str, when: str, who: str = "") -> str:
    """A person's act as every line says it: "Done on 19/10/2026 02:10 by JM", "Done in the Cockpit on … by Fabien" —
    no full stop, a sentence may go on; `what` and `when` alone when nobody is named.

    ⚠️ THE ONE WRITER (architecture review, 2026-10-19): PRESSED, an approval's "Approved / Refused / Expired on …"
    (vesta_agent/approvals.STATES) and the desk's "Noted on …" each wrote the shape again by hand; a change of the
    owner's wording would have reached some of them."""
    return f"{what} on {when}" + (BY.format(who=person(who, what)) if who else "")


#: What a person did in the VESTA Kiosk's Cockpit, as a line names it (vesta_shared.kiosk_words writes the line; each
#: other language's in status_words, key for key): closed its fault, took it on ("Open Ticket"), reopened it — and the
#: ask after a reopening. ⚠️ ONE NAME FOR THE PLACE (architecture review, 2026-10-15): "the Cockpit", where it was done.
# ⚠️ "DONE", AS THE CARD'S BUTTON SAYS IT (owner, 2026-10-30: every card offers Done · Need help · Open Ticket, Done
# and Close doing the same): a close in the Cockpit is said "Done in the Cockpit", a Need help pressed there "Need
# help in the Cockpit"
# ⚠️ "NOT A PROBLEM" IS NOT A DONE (owner, 2026-11-04: "Not a problem while it lasts" pressed, and Telegram, the tablet's
# card and its notice all said "Done in the Cockpit"): its close says what was pressed ("lasting")
COCKPIT = {"closed": "Done in the Cockpit", "lasting": "Not a problem in the Cockpit",
           "nothing": "No action needed in the Cockpit",
           "help": "Need help in the Cockpit", "taken": "Ticket opened in the Cockpit",
           "reopened": "Reopened in the Cockpit", "look_again": "Please look again."}

#: How a night check's fault that cleared moves on, as its message's Status says it (status_words writes each other
#: language, key for key): watched until the next night check, then closed when that night did not find it again.
#: ⚠️ THE ALERT CARD'S SHAPE (architecture review round 11, card 1): the night check wrote "✅ Back to normal at 06:00,
#: watched until 02:00" in English only, beside the alert card's "Cleared on 11/10/2026 06:00." in the chat's language.
NIGHT = {"watched": "watched until {until}", "closed": "Closed", "not_back": "it did not come back"}

#: Where a person's Done on an alert was given: Telegram's button, the tablet's notice (its copy of the alert), the
#: Cockpit's card. ⚠️ ONE DONE, ONE WORDING (architecture review, 2026-10-30 evening: the reports said "Done", "Done
#: (Closed in the Cockpit)" or "Done (Done in the Cockpit)" for the same press, and a Telegram Done was later called a
#: close in the Cockpit): the place said once, here — done_in writes the line.
ON_TELEGRAM, ON_TABLET, IN_COCKPIT = "telegram", "tablet", "cockpit"
#: ⚠️ ONE NAME FOR THE APP (owner, 2026-12-18): VESTA is seen on any screen, so a line says "in VESTA", never "on the
#: tablet" nor "in the VESTA UI": a press's place ("Not a problem in VESTA") and a person there by their role ("Owner in
#: VESTA", roster.tablet_person; owner: "How do you know there is a tablet? (actually, there are none)").
#: status_words.WORDS `in_app` says it in each other language.
APP = "VESTA"
IN_APP = f"in {APP}"
#: Each place as a line names it after the button: "Need help in VESTA by JM" (the Kiosk card's story too)
ON_PLACE = {ON_TELEGRAM: "on Telegram", ON_TABLET: IN_APP, IN_COCKPIT: "in the Cockpit"}
#: How lines kept before said the app, in every language, each as said now (`said_now`), the longer first
SAID_BEFORE = (("on the tablet", IN_APP), ("at the tablet", IN_APP), ("in the VESTA UI", IN_APP),
               ("in der VESTA UI", IN_APP), ("In der VESTA UI", f"In {APP}"), ("in de VESTA UI", IN_APP),
               ("the VESTA UI", APP), ("The VESTA UI", APP), ("VESTA UI", APP))


def said_now(words: str) -> str:
    """Words a line kept before as said now: "Done on the tablet", "Terminé dans VESTA UI", "Owner at the tablet" read
    "Done in VESTA", "Terminé dans VESTA", "Owner in VESTA"."""
    words = str(words)
    for before, now in SAID_BEFORE:
        words = words.replace(before, now)
    return words


def in_app(role: str) -> str:
    """The name of a person in VESTA by their role (roster.tablet_person): "Owner in VESTA"."""
    return f"{ROLE_WORDS.get(role, role.capitalize())} {IN_APP}"


def person(who: str, line: str = "", roles: dict | None = None, app: str = IN_APP, join: str = " ") -> str:
    """A name as `line` says it (kept ones as said now): a person in VESTA (`in_app`) by the role's word in the line's
    language (`roles`, `app`, `join`: status_words.person) and the app, the role alone where the line names the app
    already ("Not a problem in VESTA by Owner", never "… in VESTA by Owner in VESTA"); anyone else as written."""
    who = said_now(who)
    role = next((r for r in (*ROLE_WORDS, "guest") if who == in_app(r)), None)
    if role is None:
        return who
    word = (roles or {}).get(role) or ROLE_WORDS.get(role, role.capitalize())
    return word if app.lower() in line.lower() else f"{word}{join}{app}"


DONE_IN = {ON_TELEGRAM: f"Done {ON_PLACE[ON_TELEGRAM]}", ON_TABLET: f"Done {ON_PLACE[ON_TABLET]}",
           IN_COCKPIT: COCKPIT["closed"]}
#: …and its "Not a problem while it lasts", by the same places: a close never read again while the problem lasts.
LASTING_IN = {ON_TELEGRAM: f"Not a problem {ON_PLACE[ON_TELEGRAM]}", ON_TABLET: f"Not a problem {ON_PLACE[ON_TABLET]}",
              IN_COCKPIT: COCKPIT["lasting"]}
#: A close with nothing done ("No action needed", the Kiosk's own words for it, faultConfirm.closedTold): only the
#: Cockpit has the button. ⚠️ NOT A DONE (architecture review 24): the Kiosk's card said "No action needed on … by Owner"
#: and every chat "Done in the Cockpit on … by Owner" for the same press.
NOTHING_IN = {IN_COCKPIT: COCKPIT["nothing"]}
#: …and a take-on ("Open Ticket"), on the Cockpit's card or Telegram's button. ⚠️ WHERE IT WAS PRESSED (architecture
#: review 28): Telegram's Open Ticket (owner, 2026-11-05) was told "Ticket opened in the Cockpit" in every chat.
TAKEN_IN = {ON_TELEGRAM: f"Ticket opened {ON_PLACE[ON_TELEGRAM]}", IN_COCKPIT: COCKPIT["taken"]}


#: Each kind of close (close_kind, by its `words`) by place, and said alone where the place is not known
CLOSE_IN = {"closed": (DONE_IN, "Done"), "lasting": (LASTING_IN, "Not a problem"), "nothing": (NOTHING_IN, "No action needed")}


def done_in(place: str, who: str | None = None, kind: Close = DONE) -> str:
    """A person's close as the reports and the fault's close name it: "Done on Telegram by JM", "Done in the Cockpit by JM"
    — no full stop; "Done" alone for a place not known. `kind`: what was pressed (close_kind): "Not a problem on
    Telegram by JM", "No action needed in the Cockpit by JM"."""
    table, alone = CLOSE_IN[kind.words]
    what = table.get(place, alone)
    return by(what, who)


def close_fact(place: str, who: str | None = None, kind: Close = DONE) -> dict:
    """A person's close as it is kept: which button (`kind`, close_kind), where (`place`), who — a person in VESTA by
    their role (`role`), anyone else by name (`who`). Never its words: `close_said` writes them when it is shown."""
    role = next((r for r in (*ROLE_WORDS, "guest") if who and said_now(who) == in_app(r)), None)
    return {"kind": kind.name, "place": place, **({"role": role} if role else {"who": who} if who else {})}


def close_said(fact: dict) -> str:
    """A close kept as what happened (`close_fact`), as it is said now (`done_in`): "Done in VESTA by Owner"."""
    kind = next((k for k in KINDS if k.name == fact.get("kind")), DONE)
    who = in_app(fact["role"]) if fact.get("role") else fact.get("who")
    return done_in(str(fact.get("place") or ""), who, kind)


def close_fact_of(words: str) -> dict | None:
    """A person's close kept as a sentence (before 0.12.595: "Done in the VESTA UI (Owner at the tablet)."), as what
    happened (`close_fact`) — None for words that are no person's close. Read once, when the store is converted."""
    words = said_now(str(words or "")).strip().rstrip(".")
    for kind in KINDS:
        table = CLOSE_IN[kind.words][0]
        # a close that named no place stays a sentence: read as before, "in the Cockpit" (Problems.done_where)
        for place, what in table.items():
            if words == what:
                return close_fact(place, None, kind)
            named = re.fullmatch(rf"{re.escape(what)}(?: \((.+)\)|{re.escape(BY).replace(re.escape('{who}'), '(.+)')})", words)
            if named:                                # "… (JM)" before 2027-01-02, "… by JM" since
                who = named.group(1) or named.group(2)
                # a person in VESTA named by their role alone, the line naming the app already: "Done in VESTA by Owner"
                role = next((r for r, w in ROLE_WORDS.items() if who == w and IN_APP in what), None)
                return close_fact(place, in_app(role) if role else who, kind)
    return None


def closing(tail: str = "") -> str:
    """How an alert that is over says it, with the engine's "{time}" (the villa's time, filled when shown): "Cleared on
    {time}." — or "Cleared on {time}: <tail>." when the end has more to say (what the device reads now, the rule that
    no longer exists).

    ⚠️ ONE CLOSING WORDING (owner, 2026-10-19, recommended and approved): the desk said "Cleared on …", "Closed on …"
    by its ends, the villa's own all-clear "Resolved after 12 min", "Cleared just inside the 30 min limit…" or no status
    at all, and STAGE_WORDS["closed"] "Closed: nothing more to do", a line no renderer reached. The desk's won; the
    desk's every end and the villa's template (vesta_message.jinja, its clock for "{time}") read it here."""
    return acted("Cleared", "{time}") + (f": {tail}" if tail else "") + "."


#: The bottom line of a stage that has none of its own (the first alert says only what Home Assistant said). "{time}":
#: the villa's time, filled by whoever shows it (`stage_words`).
STAGE_WORDS = {"new": "New alert", "existing": "Still open", "watch": closing(), "closed": closing()}


def stage_words(word: str, time: str = "") -> str:
    """A stage's own bottom line, its "{time}" filled with `time`; with no time to give (the agent redrawing a copy
    that has no status of its own) the moment is left out — "Cleared." — never a "{time}" shown."""
    words = STAGE_WORDS[word]
    return words.replace("{time}", time) if time else words.replace(" on {time}", "")

class Step(NamedTuple):
    """One step of an alert's life, as its card says it (vesta_agent/notice.py)."""
    sent: str               # its history line: "Reminder sent 16/10/2026 18:20 (to: FM)"
    title: str              # the card's title word while it is the latest step ("new", "existing", "closed")
    timed: bool             # its bottom line says what, when and to whom before the desk's words
    #: it starts a run of the alert (its first alert, its return): a fault's story starts at the run it was made in
    #: (vesta_agent/tickets.py _run_start)
    starts_run: bool = False
    #: its history line and bottom line: {sent}, {at} (the villa's time), {times} (" (2nd time in 7 days)", or "")
    #: and {who} (the roles, short). ⚠️ EVERY LINE ENDS "(to: …)" (owner, 2026-10-18, #41: "Alert sent … to Owner &
    #: FM" beside "Back at …, 2nd time in 7 days (to: Owner & FM)" — two shapes for whom in one Status).
    line: str = "{sent} {at} (to: {who})"
    #: its line stays among the Status lines and the bottom line is where the alert stands (its title word's): a step
    #: that is part of the story, never the alert's state. ⚠️ (owner's drills, 2026-11-06: the tablet's card read
    #: "Stronger signal sent 22:57, TEST: Test door opened while the villa is empty (to: Owner & FM)" as its state)
    listed: bool = False
    #: its message rings (a new message, with a sound, and the tablet's pop-up): the first alert, its return, a
    #: stronger step, a reminder, an escalation. Every other step is told quietly (rings).
    rings: bool = False


#: EVERY STEP OF AN ALERT, ONE LINE EACH (architecture review, 2026-10-17: a step was named in five tables — the
#: stages a skill may set, the history words, the title words, the timed ones, the Kiosk's noted ones — and adding one
#: meant editing them all; "Reminder: no answer" once sat beside a reminder its history never showed).
#: ⚠️ A QUIET EDIT CARRIES ITS OWN TIME (owner, 2026-10-16, #43): `timed` steps say their own moment on their bottom
#: line — the group's copy of a came-back alert, edited without a sound, read as if the reminder had happened then.
#: ⚠️ "BACK AT" IS ONE LINE LIKE THE OTHERS (owner, 2026-10-17, #51/#52): a second run started under its own
#: "— Came back 17/10/2026 19:44 (2nd time in 7 days) —", the next line "- Came-back alert sent 17/10/2026 19:44 …" —
#: two shapes and two words for one moment. It is now "- Back at 17/10/2026 19:44 (2nd time in 7 days), alert sent
#: to Owner & FM"; the words "came back" / "came-back" are never written. Reworded by the owner on 2026-10-18 (#52):
#: "- Back at 17/10/2026 20:16, 3rd time in 7 days (to: Owner & FM)" — the count after a comma, whom in brackets.
#: The Kiosk's card tells every step, as Telegram's "Status:" does (ticket 19 of "One inbox", owner 2026-10-28: it
#: told only what chased, escalated or brought an alert back).
STEPS: dict[str, Step] = {
    # a NEW number within the week says it too (architecture review, 2026-10-19): a return after reopen_hours is a new
    # number (owner, 2026-10-18), and its card and the digest said "(again: 3 times in 7 days)" while Telegram said New
    "new": Step("Alert sent", "new", timed=False, starts_run=True, line="Alert sent {at}{times} (to: {who})", rings=True),
    "reminder": Step("Reminder sent", "existing", timed=True, rings=True),
    "escalated": Step("Escalation sent", "existing", timed=True, rings=True, line="{sent} at {at} (to: {who})"),
    "update": Step("Update sent", "existing", timed=False),
    "back": Step("Back: alert sent", "existing", timed=True, starts_run=True,
                 line="Back at {at}{times} (to: {who})", rings=True),
    "still": Step("Still-there alert sent", "existing", timed=True),
    # a visit's step stronger than every one before it (a lock after motion): its card sent again, so it rings — a line
    # of its Status, the card's state "New alert" again (owner, 2026-11-06: one visit, one story; a break-in is never
    # folded quietly; the state line is the short state)
    "stronger": Step("Stronger signal sent", "new", timed=False, listed=True, rings=True),
    "reopened": Step("Reopen request sent", "existing", timed=True),
    "closed": Step("Closing note sent", "closed", timed=False),
    # ⚠️ A LASTING REPEAT IS A LINE OF ITS CLOSED CARD (owner, 2026-11-20, #201: "the message needs to reflect the
    # timings of reminders in the status section"): the door left unlocked, closed "Not a problem", its rule repeating
    # every 30 minutes; the card was posted again each time with nothing new in its Status. Each repeat is ONE line,
    # folded at its latest moment and counted since the close ("Still there at 18:46, 11 times since 13:30", SINCE):
    # the card stays closed (its title word), nobody is rung, its line stays above the close's bottom line (`listed`)
    "lasting": Step("Still-there repeat posted", "closed", timed=False, line="Still there on {at}", listed=True),
}


#: The word a title ends with once its message is over: the closing step's (STEPS["closed"]) — an alert's "(closed)",
#: and the villa's own message the villa struck (vesta_message.jinja vm_over_title; owner, 2026-11-13: "the same
#: `(closed)` text in the telegram notification title … changing the `Closed` word at 1 source would change it
#: consistently everywhere").
OVER_WORD = STEPS["closed"].title
#: How often a step repeated in a row, after its moment: "Still-there alert sent 06/11/2026 18:35, 3 times (to: Owner &
#: FM)" (status_words writes each other language's, in the desk's own "Still there: 6 times since …" words).
#: ⚠️ ONE LINE PER PROBLEM (owner, 2026-11-06, #125-P1): four cameras saw one person within a minute, the villa's rule
#: sent four "opened" events, and the Status listed "Still-there alert sent 06/11/2026 18:35 (to: Owner & FM)" three
#: times — each repeat recorded as a step of its own (notice.Notices.record folds it into the one before now).
REPEATS = ", {n} times"
#: A visit's card sent again for a step stronger than every one before it, said on that step's own line, after its
#: words: "Test door opened, 05:14: alert sent again (to: Owner & FM)" (status_words writes each other language's).
#: ⚠️ ONE LINE PER STEP (owner, 2026-11-07, drill #135): "- Stronger signal sent 07/11/2026 05:14 (to: Owner & FM)" stood
#: under each step that rang, a second line for one step.
RESENT = "alert sent again"
#: Since when a lasting repeat's problem lasts (the "Not a problem" close), after its count: "Still there at 18:46, 11
#: times since 13:30" (STEPS "lasting"; status_words writes each other language's).
SINCE = " since {since}"
#: How many of a lasting repeat's latest moments its line lists, each one ("Still there at 21:56, 22:26, 22:56, 23:26
#: since 21:31"): more than these, the line lists the latest and says how many in all (REPEATS). ⚠️ EACH REPEAT ITS
#: TIME (owner, 2026-11-20, #208: "I still receive telegram notification without seeing any new texts in the status
#: section"): one line, "Still there at 23:26, 4 times since 21:31", only its time and count changed at each ping.
LASTING_LISTED = 6
#: The words a moment follows in a Status line when it is a day ("Cleared on 08/11 09:20") and when it is a time alone
#: ("Cleared at 05:23": timeutil.status_moments); status_words.ON has each language's.
ON = ("on", "at")


#: Where a skill's words want the step they are said with, when it is not first: "FM alerted at 17:00, {step}" reads "FM
#: alerted at 17:00, Escalation sent at 17:49" (owner, 2026-12-31, #402). Words without it follow the step.
STEP_SLOT = "{step}"


def rings(stage: str | None, mark: str | None = None) -> bool:
    """Does a message of an alert's step `stage` ring — on Telegram a message with its sound, on the tablet its pop-up?

    ⚠️ RING ONLY FOR WHAT CHANGES THE PICTURE (owner, 2026-11-08, visit #154: the card, a separate siren question and a
    reminder all rang for one visit): the first alert, its return, a stronger step and the one reminder ring (STEPS
    `rings`), and an escalation, wherever it goes: ⚠️ THE OWNER'S CALL RINGS (owner, 2026-12-31), also in a chat
    holding the alert already (a Need help). The siren's question rings too. How a message of a
    step goes in a chat is vesta_agent/incident_thread.py's (Step.rings), which reads this. Every other step (a
    still-there repeat, a reopening, an answer, a close) is told quietly: sent without a sound or edited in place."""
    s = STEPS.get(stage or "")
    # a person's Need help forwarded to the escalation role rings: someone is asking for help (owner, 2026-11-09)
    return mark == "help" or (bool(s) and s.rings)


def folds(stage: str | None) -> bool:
    """Does a step of `stage` repeated right after one of the same stage make ONE line with its count (REPEATS)? Every
    step but a run's start ("Alert sent", "Back at …": each counts its own week) and a close (one close, one step). A
    lasting repeat of a closed card folds: one line per lasting period."""
    s = STEPS.get(stage or "")
    return bool(s) and not s.starts_run and stage != "closed"


#: A button pressed on an alert: the answer in its own chat is no step of its own — the press is the story's line
#: (notice.note_press), never also an "Update sent" (architecture review, 2026-10-15).
PRESSED_STAGE = "pressed"
#: What a pressed Done / Need help leaves on its message ("{time}": the villa's time then, timeutil.moment_label).
#: ⚠️ ONE WORDING (architecture review, 2026-10-13): Home Assistant's own job messages said "✅ Done - JM" and
#: "🆘 Help requested - JM" where the agent's said "Done pressed by JM on 12/10/2026 17:13."
#: (acted, above, writes every such line.)
#: A pressed button's line, with the engine's placeholders ("{time}": the villa's time then). The villa's own template
#: no longer draws a press (owner, 2026-10-19: only the agent chases; its task rule sent nothing since 2026-08-25).
PRESSED = acted("{label}", "{time}", "{name}") + "."
#: A take-on the VESTA Kiosk could not record (result.take_on: Open Ticket on Telegram, the Kiosk unreachable or the
#: alert's fault not there yet): the copies say it, their buttons back (owner, 2026-11-05: nothing half done)
KIOSK_UNREACHED = "The VESTA Kiosk cannot be reached: open the ticket in VESTA."

#: The alert desk, by its skill's name: the engine reads its words as the villa has them (skill_words.words).
ALERT_DESK = "alert-desk"
#: Where each button's press is said once it was pressed on Telegram, by the kind of press: a Done, a "Not a problem"
#: (a close while it lasts), a take-on (`takes: true`); any other button says its label and the place.
PRESSED_ON_TELEGRAM = {"done": DONE_IN, "not_a_problem": LASTING_IN}


#: Layout names a released starter skill imports from here (tests/test_shared_names.py): a skill the villa edited is
#: kept as it is by every update, so these still import, from message_layout where they live now. Nothing else
#: reads them here.
_SKILL_IMPORTS = ("document", "for_the_ai", "split_title", "status_line")


def __getattr__(name: str):
    if name in _SKILL_IMPORTS:
        from . import message_layout
        return getattr(message_layout, name)
    raise AttributeError(f"module {__name__!r} has no attribute {name!r}")
