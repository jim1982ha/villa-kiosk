"""The ONE shape of the agent's messages and the ONE place that says how each part looks (owner, 2026-10-11: "the
formatting shall be centrally defined and easily and fully re-configurable if we decide to change the delivery channel
in the future — without risking to miss any rule").

Every alert and every report is written as plain text in this shape:

    Villa Example, daily report on 11/10/2026, FM  ← title, in bold, then the roles it is for (one line: head_line,
                                                     `audience`; a skill leaves a "To:" line for the agent: fill_to)
                                                   ← (an empty line, between sections)
    New since yesterday:                           ← a section's label          (a line ending ":")
    - P3 Onsen pump used 0.12 kWh/day …            ← its items, one per line: ONE quote block per section

    Still open:
    - #5 · ⚠️ House Pump Power …
    - P2 Motion1 Occupancy battery at 7%: replace now.

An alert ("#1-P2, Owner (existing)" / the alert / where it stands, ONE bottom line) is the same shape, and so is
every other message the agent sends on its own ("Approval request, Owner" / … / where it stands):
vesta_agent/notice.py writes its heading, vesta_agent/layout.py lays it out with `document` — the ONE layout
(owner, 2026-10-12: "uniquely and centrally defined"; a "For: … / -------" layout lived beside it until 0.12.175).

`parts` reads the shape back from the text as it is finally sent — the daily digest is written by the AI, in the
facility manager's language, so the style is never trusted to the writer: it is found in the text. Each channel says
how a part looks in ONE table (TELEGRAM below); `telegram_entities` is all the Telegram sender knows about style.
Another channel is another table of the same five keys, read the same way.
"""
from __future__ import annotations

import json
import os
import re
from typing import NamedTuple

from . import agreement, profiles
from .close_kind import DONE, Close
from .messaging import tg_len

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


#: The longest "To:" line any message can carry (every role): the room a skill keeps for it in a caption.
TO_LONGEST = TO + audience(ROLES)
#: The title of a message about no incident whose sender gave it none (an AI's message sent without one; a heading
#: "For: …" recorded before 0.12.175). Every message the agent sends on its own has a title: this is the last resort.
UNTITLED = "Message from VESTA"
#: An alert's first line: "#9-P2, Owner & FM (existing)" (`head_line`; one sent before 2026-12-07, its "To:" on the
#: line under it: "#9-P2 (existing)").
INCIDENT_TITLE = re.compile(r"#\d+(?:-P\d)?(?:, [^\n]+?)? \((new|existing|watch|closed)\)")
#: The label of an alert's where-it-stands section, as messages sent before 2026-12-07 wrote it above their Status lines
#: (no message is written with it since: `with_bottom`); still read, in every language, from a message sent before.
STATUS = "Status"
#: ⚠️ WHAT STANDS BEFORE THE BOTTOM LINE — ONE LINE BREAK, NO EMPTY LINE (owner, 2026-10-25: "remove the skipped line
#: between the 1st quote section and the Status line … in all the Telegram notifications … as centralised as
#: possible"). Every writer (layout.render, `with_bottom`, the villa's own template through `jinja_words`) and every
#: reader (`parts`, villa_messages.shape) takes it from here; a message sent before still reads (its empty line is
#: stripped from the text above it).
STATUS_BREAK = "\n"


def status_head(label: str = STATUS) -> str:
    """The Status label as it follows a message's text: STATUS_BREAK, the label, then its lines on the next line."""
    return f"{STATUS_BREAK}{label}:\n"


def _status_labels() -> tuple[str, ...]:
    """The Status label in every chat's language ("Status", "Statut", …)."""
    from .status_words import LABELS
    return LABELS
#: An alert's bottom line starts with one of these (vesta_agent/layout.py; owner, 2026-10-11): its title's word — new,
#: existing, closed — or what the skill marked (vesta_shared.result.MARKS). ⚠️ READ FROM THE AGREEMENT
#: (agent-contract.json `stageMarks`, review Q 3, 2026-10-28): the Kiosk reads an announcement's stage back from these
#: marks, and kept its own copy, so a mark changed here alone would read a cleared alarm as new on the tablet.
STAGE_ICONS: dict[str, str] = {k: v for k, v in agreement.section("stageMarks").items()
                               if not k.startswith("_") and isinstance(v, str)}
#: ⚠️ AN ALERT ENDS IN TWO STEPS (owner, 2026-10-25: "instead of updating the notification title with (closed), mention
#: (Watch) … after the watch time expires, strike the content of the first quote … and then update the title with
#: Closed"): cleared, it is watched — "(watch)", back within it, it reopens as the same alert; its watch over, it is
#: "(closed)" and its alert's text is struck (`_alert_parts`). Both are ends: what an open alert is never says them.
CLOSED_STAGES = ("watch", "closed")
MARK_ICONS = {"help": "🆘", "unchecked": "☑️"}


# ⚠️ ONE BOTTOM LINE, NO "Status:" (owner, 2026-12-07: "instead of piling up the status messages one by one … always
# replace the Status section with the latest status, so only 1 line always appear … And remove the message `Status`"):
# an alert's Telegram message listed every step under "Status:"; it now ends in the one line saying where it stands,
# replaced at each step. The story itself is kept (the thread's record, the tablet's card): only what is shown changed.
def with_bottom(text: str, line: str) -> str:
    """`text` (a message in the shape: `document`) and its bottom line under it, after STATUS_BREAK — ONE line, its
    line breaks said as spaces; `text` alone when there is no line."""
    line = " ".join(x.strip() for x in (line or "").split("\n") if x.strip())
    return f"{text.rstrip()}{STATUS_BREAK}{line}" if line and text.strip() else (line or text)


def bottom_at(text: str, after: int = 0) -> int | None:
    """Where an alert's bottom line starts in `text` (written by `with_bottom`): its last line, beyond `after`, when it
    starts with a stage's or a mark's icon (STAGE_ICONS, MARK_ICONS: layout.stage_line writes one before every alert's
    bottom line); None when the text ends in none."""
    at = text.rstrip().rfind("\n") + 1
    if at <= after:
        return None
    last = text[at:]
    marks = sorted({*STAGE_ICONS.values(), *MARK_ICONS.values()}, key=len, reverse=True)
    return at if any(last.startswith(f"{m} ") for m in marks) else None
#: ⚠️ WHAT, WHEN, THEN WHO (owner, 2026-10-19: "✅ Done on 19/10/2026 02:10 (JM)"): every line saying a person's act —
#: a press, an approval, a close or reopen in the Cockpit — reads "<what> on <when> (<who>)" (acted).
def acted(what: str, when: str, who: str = "") -> str:
    """A person's act as every line says it: "Done on 19/10/2026 02:10 (JM)", "Done in the Cockpit on … (Fabien)" —
    no full stop, a sentence may go on; no brackets when nobody is named.

    ⚠️ THE ONE WRITER (architecture review, 2026-10-19): PRESSED, an approval's "Approved / Refused / Expired on …"
    (vesta_agent/approvals.STATES) and the desk's "Noted on …" each wrote the shape again by hand; a change of the
    owner's wording would have reached some of them."""
    return f"{what} on {when}" + (f" ({who})" if who else "")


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
#: Each place as a line names it after the button: "Need help on the tablet (JM)" (the Kiosk card's story too)
#: ⚠️ "THE VESTA UI", NEVER "THE TABLET" (owner, 2026-11-08): VESTA is seen on any screen, tablet, phone or computer
ON_PLACE = {ON_TELEGRAM: "on Telegram", ON_TABLET: "in the VESTA UI", IN_COCKPIT: "in the Cockpit"}
#: What a line kept before said for the VESTA UI: read as it (status_words.closed_where, problems.done_where)
ON_TABLET_BEFORE = "on the tablet"


def place_now(words: str) -> str:
    """Words a line kept before 2026-11-08 ("Done on the tablet") as a line says them now ("Done in the VESTA UI")."""
    return str(words).replace(ON_TABLET_BEFORE, ON_PLACE[ON_TABLET])
DONE_IN = {ON_TELEGRAM: f"Done {ON_PLACE[ON_TELEGRAM]}", ON_TABLET: f"Done {ON_PLACE[ON_TABLET]}",
           IN_COCKPIT: COCKPIT["closed"]}
#: …and its "Not a problem while it lasts", by the same places: a close never read again while the problem lasts.
LASTING_IN = {ON_TELEGRAM: f"Not a problem {ON_PLACE[ON_TELEGRAM]}", ON_TABLET: f"Not a problem {ON_PLACE[ON_TABLET]}",
              IN_COCKPIT: COCKPIT["lasting"]}
#: A close with nothing done ("No action needed", the Kiosk's own words for it, faultConfirm.closedTold): only the
#: Cockpit has the button. ⚠️ NOT A DONE (architecture review 24): the Kiosk's card said "No action needed on … (Owner)"
#: and every chat "Done in the Cockpit on … (Owner)" for the same press.
NOTHING_IN = {IN_COCKPIT: COCKPIT["nothing"]}
#: …and a take-on ("Open Ticket"), on the Cockpit's card or Telegram's button. ⚠️ WHERE IT WAS PRESSED (architecture
#: review 28): Telegram's Open Ticket (owner, 2026-11-05) was told "Ticket opened in the Cockpit" in every chat.
TAKEN_IN = {ON_TELEGRAM: f"Ticket opened {ON_PLACE[ON_TELEGRAM]}", IN_COCKPIT: COCKPIT["taken"]}


#: Each kind of close (close_kind, by its `words`) by place, and said alone where the place is not known
CLOSE_IN = {"closed": (DONE_IN, "Done"), "lasting": (LASTING_IN, "Not a problem"), "nothing": (NOTHING_IN, "No action needed")}


def done_in(place: str, who: str | None = None, kind: Close = DONE) -> str:
    """A person's close as the reports and the fault's close name it: "Done on Telegram (JM)", "Done in the Cockpit (JM)"
    — no full stop; "Done" alone for a place not known. `kind`: what was pressed (close_kind): "Not a problem on
    Telegram (JM)", "No action needed in the Cockpit (JM)"."""
    table, alone = CLOSE_IN[kind.words]
    what = table.get(place, alone)
    return f"{what} ({who})" if who else what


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
    #: stronger step, the one reminder. Every other step is told quietly (rings).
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
    "escalated": Step("Escalation sent", "existing", timed=True),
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


def title_with(title: str, word: str | None) -> str:
    """A title with where its message stands, the ONE way a title says it: "#9-P2 (existing)", "#92-P2 (closed)", and
    the villa's own message that is over, "🔔 Visitor at Parking Doorbell (closed)" (OVER_WORD)."""
    return f"{title} ({word})" if word else title


def head_line(title: str, to: str | None, word: str | None = None) -> str:
    """A message's ONE first line: its title, whom it is to, then where it stands — "#287-P1, Owner & FM (closed)",
    "🔔 Visitor at Parking Doorbell, Owner & FM (closed)", "Approval request, Owner"; its title alone (and its word)
    when it names no one.

    ⚠️ "To:" IN THE TITLE (owner, 2026-12-07: "move the To: … line into the first line … #287-P1, Owner & FM (closed)";
    2026-12-08: every message, a title with no "#N-Pn" too): a message read its title, then "To: Owner & FM" on a line
    of its own. A title's closing full stop goes before whom ("… on 11/10/2026, FM")."""
    title = (title or "").strip()
    return title_with(f"{title.rstrip('.')}, {to.strip()}" if to and to.strip() else title, word)


def _heading() -> re.Pattern:
    """A first line that is a title saying whom it is to (head_line): "<title>, <whom>" and its word, whom being roles
    as audience_why says them ("Owner (escalation) & FM"), "this chat", or what a priority reaching no role does
    (the alert desk's shipped "digest", "log"). ⚠️ ONLY THESE: a message is told from an AI's answer by this line
    alone, since a "To:" line no longer says it."""
    one = "|".join(re.escape(w) for w in sorted({*ROLE_SHORT.values(), *ROLE_WORDS.values()}, key=len, reverse=True))
    one = rf"(?:{one})(?:{re.escape(WHY_ESCALATION)})?"
    whom = rf"{one}(?:{re.escape(AND)}{one})*|this chat|digest|log"
    words = "|".join(re.escape(w) for w in sorted({"new", "existing", "watch", "closed", OVER_WORD}))
    return re.compile(rf"(.*\S), ({whom})(?: \(({words})\))?")


def split_head(line: str) -> tuple[str, str, str | None] | None:
    """(title, whom, word) of a first line written by head_line ("🔔 Visitor at Parking Doorbell, Owner & FM (closed)"
    → ("🔔 Visitor at Parking Doorbell", "Owner & FM", "closed")); None for a line that does not say whom."""
    m = _heading().fullmatch((line or "").strip())
    return (m.group(1), m.group(2), m.group(3)) if m else None


def _head_lines(lines: list[str]) -> int:
    """How many lines a message's heading takes: 1, a title saying whom (head_line, INCIDENT_TITLE); 2, a title then
    "To: …" (a message sent before 2026-12-08, a skill's text with "To:" left for the agent); 0, no heading."""
    if len(lines) > 1 and lines[0].strip() and lines[1].startswith(TO.strip()):
        return 2
    return 1 if INCIDENT_TITLE.fullmatch(lines[0]) or _heading().fullmatch(lines[0]) else 0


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


def rings(stage: str | None, mark: str | None = None) -> bool:
    """Does a message of an alert's step `stage` ring — on Telegram a message with its sound, on the tablet its pop-up?

    ⚠️ RING ONLY FOR WHAT CHANGES THE PICTURE (owner, 2026-11-08, visit #154: the card, a separate siren question and a
    reminder all rang for one visit): the first alert, its return, a stronger step and the one reminder ring (STEPS
    `rings`); the siren's question rings too. How a message of a step goes in a chat is vesta_agent/ringing.py's, which
    reads this. Every other step (an escalation, a still-there
    repeat, a reopening, an answer, a close) is told quietly: sent without a sound or edited in place."""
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
#: Between a Status line's subject and its words, when one message tells several things (a night check's items):
#: "Hall Sensor battery at 10% · ✅ Back to normal at 14:05". A message about one thing writes its lines bare.
SUBJECT_SEP = " · "


def status_line(subject: str | None, words: str) -> str:
    """A line of a Status section that tells how `subject` moved on (status_superseded strikes it once a later line of
    the same subject says where it stands now)."""
    return f"{subject}{SUBJECT_SEP}{words}" if subject else words


def status_superseded(lines: list[str]) -> list[int]:
    """The Status lines another, later line of the same subject has replaced (the subject before SUBJECT_SEP; a bare
    line's is the message's one thing): drawn struck, the latest of each plain (owner, 2026-10-27: "the previous line to
    be struck", as an alert card's Status lines but the last)."""
    subject = [ln.split(SUBJECT_SEP, 1)[0] if SUBJECT_SEP in ln else "" for ln in lines]
    return [i for i in range(len(lines)) if subject[i] in subject[i + 1:]]


PRESSED = acted("{label}", "{time}", "{name}") + "."
#: A take-on the VESTA Kiosk could not record (result.take_on: Open Ticket on Telegram, the Kiosk unreachable or the
#: alert's fault not there yet): the copies say it, their buttons back (owner, 2026-11-05: nothing half done)
KIOSK_UNREACHED = "The VESTA Kiosk cannot be reached: open the ticket in the VESTA UI."
#: Sections whose items are notes — what happened, said by the agent — rather than the things reported.
NOTE_SECTIONS = frozenset({STATUS})

#: How each part of a message looks on Telegram — the only style rule set. Keys: the parts `parts` finds.
#: Values: Telegram's MessageEntity types, applied over the part's text (sent as it is, never as markup).
TELEGRAM: dict[str, tuple[str, ...]] = {
    "title": ("bold",),
    "to": (),
    "label": (),
    "item": ("blockquote",),
    # an alert whose watch is over: its text struck, fully cleared (owner, 2026-10-25; `_alert_parts`)
    "struck": ("blockquote", "strikethrough"),
    "note": ("blockquote", "italic"),
    # …and its Status lines but the last, over the note's own styles (owner, 2026-10-25: "strike the messages in the
    # status section, except the last one"); in any other message, its Status lines a later one replaced
    # (status_superseded, owner 2026-10-27)
    "struck_lines": ("strikethrough",),
}


def document(title: str, to: str | None, sections: list[tuple[str | None, list[str]]], word: str | None = None) -> str:
    """A message in the shape: its first line, `title` saying whom it is for, `to`, and where it stands, `word`
    (head_line: "Approval request, Owner"; "" leaves a "To:" line under it for the agent to fill: `fill_to`; None:
    whom is not said), then each section — its label (None: none) and its items (_section)."""
    body = _body(sections)
    head = [head_line(title, to, word)] if to != "" else [title_with(title.strip(), word), TO.rstrip()]
    return "\n".join(head + ([body] if body else []))


def _section(label: str | None, items: list[str]) -> str:
    """A section's text: its label, then its items — a labelled section's one per line, ONE block; a section without a
    label (prose: an alert's text, a page's lead) its paragraphs apart.

    ⚠️ ONE BLOCK PER SECTION (owner, 2026-10-13: "regroup all of them into a unique quote block … 1 block under New
    since yesterday and 1 block under Still open"; an alert's history and where it stands in one block too): each item
    was its own quote, the daily report a column of nine boxes."""
    lead = [f"{label}:"] if label else []
    return "\n".join(lead + [("\n" if label else "\n\n").join(items)])


def _body(sections: list[tuple[str | None, list[str]]]) -> str:
    """The sections of a message under its "To:" line: an empty line before each labelled one and between sections —
    the Status section's own break (STATUS_BREAK) before it."""
    out, first = [], True
    for label, items in sections:
        items = [i.strip() for i in items if i and i.strip()]
        if not items:
            continue                                 # a section with nothing in it is not said
        if label in _status_labels():
            out.extend([""] * (STATUS_BREAK.count("\n") - 1))   # the lines joined by one "\n" already
        elif not first or label:
            out.append("")
        first = False
        out.append(_section(label, items))
    return "\n".join(out)


def _is_label(line: str) -> bool:
    return line.rstrip().endswith(":") and not line.lstrip().startswith("- ")


def _sections(body: str) -> list[tuple[str | None, list[str]]]:
    """The sections of a message's body, read back (pages): a label starts one; its items are its "- " lines (with the
    lines that go on under them), a section without a label its paragraphs."""
    out: list[tuple[str | None, list[str]]] = []
    for block in (body or "").strip("\n").split("\n\n"):
        lines = block.split("\n")
        if _is_label(lines[0]):
            out.append((lines[0].rstrip()[:-1], []))
            lines = lines[1:]
        elif not out:
            out.append((None, []))
        label, items = out[-1]
        if label is None:
            items.append("\n".join(lines))
            continue
        for ln in lines:
            if ln.lstrip().startswith("- ") or not items:
                items.append(ln)
            else:
                items[-1] += "\n" + ln
    return [(lab, [i for i in items if i.strip()]) for lab, items in out]


def fill_to(text: str, to: str) -> str | None:
    """A message in the shape whose "To:" line a skill left for the agent: its title saying `to` (audience, head_line)
    in its place. None for any other text (it is not in the shape, or already says who)."""
    title, nl, rest = (text or "").partition("\n")
    line, nl2, body = rest.partition("\n")
    if not nl or line.strip() != TO.strip() or not title.strip():
        return None
    return head_line(title, to or "this chat") + (nl2 + body if nl2 else "")


def titled(title: str, to: str, body: str) -> str:
    """A report in the shape from its parts as data (owner, 2026-10-11, review 28: a report is never recognised by its
    text — the agent writes its title and whom it is to itself, whatever the AI wrote under them): `title` saying `to`
    (head_line), then `body` (its sections) — under an empty line when it starts with a section's label."""
    body = (body or "").strip("\n")
    gap = "\n\n" if body.split("\n", 1)[0].rstrip().endswith(":") else "\n"
    return head_line(title, to or "this chat") + (gap + body if body else "")


def split_title(text: str) -> tuple[str, str] | None:
    """(title, body) of a message in the shape whose "To:" a skill left for the agent; None for any other text."""
    title, _, rest = (text or "").partition("\n")
    line, _, body = rest.partition("\n")
    if not title.strip() or line.strip() != TO.strip():
        return None
    return title.strip(), body.strip("\n")


def for_the_ai(doc: str) -> dict:
    """What the AI is handed to send, of a message in the shape: {title, text} — send_message(title=…, text=…) (a
    skill's SKILL.md). The reports' and the investigation's pages print their message this way."""
    t, body = split_title(doc)
    return {"title": t, "text": body}


def pages(title: str, to: str, body: str, limit: int) -> list[str]:
    """A report as messages of at most `limit` (Telegram's units), each a whole message in the shape — its own title
    "(1/2)", "To:", and its section's label again when a section goes on (owner, 2026-10-11, review 28: one long daily
    report lost its whole "Still open" section, cut at Telegram's 4,096). Cut between items; an item longer than a
    message is cut into pieces (_pieces), one after the other — never shortened.

    ⚠️ NO TEXT IS LOST (architecture review 3, 2026-10-13): a labelled section's paragraphs are one item (_sections), and
    an item longer than a message was cut with "…" — a 4,400-character report under "Findings:" arrived as ONE message,
    its tail gone without a word."""
    whole = titled(title, to, body)
    if tg_len(whole) <= limit:
        return [whole]
    numbered = lambda i, n: f"{title.strip().rstrip('.')} ({i}/{n})."
    room = limit - tg_len(titled(numbered(99, 99), to, "")) - 4
    out: list[list[tuple[str | None, list[str]]]] = [[]]
    for label, items in _sections(body):
        for item in (p for i in items for p in _pieces(i, max(room - tg_len(label or "") - 4, 1))):
            page = out[-1]
            grown = page[:-1] + [(label, page[-1][1] + [item])] if page and page[-1][0] == label else page + [(label, [item])]
            if page and tg_len(_body(grown)) > room:
                out.append([(label, [item])])        # the section goes on: its label again
            else:
                out[-1] = grown
    return [titled(numbered(i + 1, len(out)), to, _body(p)) for i, p in enumerate(out)]


#: Where a piece of a too-long item ends, the first found wins: between paragraphs, lines, sentences, words.
CUTS = ("\n\n", "\n", ". ", " ")


def _pieces(item: str, cap: int) -> list[str]:
    """`item` as pieces of at most `cap` (Telegram's units), cut at the last CUTS that fits — mid-word only for a word
    longer than `cap`. Together they are the whole item, less the spaces at the cuts."""
    out: list[str] = []
    rest = item.strip()
    while tg_len(rest) > cap:
        lo, hi = 1, len(rest)                        # the longest start of `rest` that fits (units are not characters)
        while lo < hi:
            mid = (lo + hi + 1) // 2
            lo, hi = (mid, hi) if tg_len(rest[:mid]) <= cap else (lo, mid - 1)
        at = next((k + (len(c) if c == ". " else 0) for c in CUTS if (k := rest.rfind(c, 0, lo)) > 0), lo)
        out.append(rest[:at].rstrip())
        rest = rest[at:].lstrip()
    return out + ([rest] if rest else [])


def parts(text: str, struck: bool = False) -> list[tuple[str, int, int]]:
    """The parts of a message in the shape, as (kind, start, end) character spans of `text`: "title", "to", "label",
    "item", "note" — a section's items are "note" under a NOTE_SECTIONS label. A message without a heading is only its
    Status section, when it ends in one as vesta_agent/layout.render writes it (_status_parts); [] for any other text.
    `struck`: a message that says it is over by itself (a villa message drawn again: vesta_agent/villa_messages.py) —
    its items struck and its Status lines but the last, as a closed alert's.

    ⚠️ AN ALERT'S TEXT IS ONE ITEM, WHATEVER IT SAYS (review 28): Home Assistant's own words are free text — a line
    "Status:" or "Water leak detected in:" in them was read as a section of the agent's, drawn as a heading and its next
    line in italics as if the agent had written it. An alert ("#9-P2 (…)") is its title, "To:", its text — ONE quote, up
    to its bottom line (`bottom_at`; a message sent before 2026-12-07: up to its last "Status:" line) — and that line,
    a note."""
    text = text or ""
    lines = text.split("\n")
    n = _head_lines(lines)                           # its heading: one line saying whom (head_line), or two (before)
    if not n:
        return _status_parts(text)
    to_end = len(lines[0]) + 1 + len(lines[1]) if n == 2 else None
    if INCIDENT_TITLE.fullmatch(lines[0]):
        return _alert_parts(text, len(lines[0]), to_end)
    found: list[tuple[str, int, int]] = []
    at = 0
    starts = []
    for ln in lines:
        starts.append(at)
        at += len(ln) + 1
    found.append(("title", 0, len(lines[0])))
    if to_end is not None:
        found.append(("to", starts[1], to_end))
    # its one bottom line (with_bottom) when it carries a stage's icon: a quote of its own in italics (a visit's
    # "✅ Opened at …" under its struck text), as an alert's
    bottom = bottom_at(text, starts[n - 1] + len(lines[n - 1]))
    last = len(lines) if bottom is None else text.count("\n", 0, bottom)
    # ⚠️ ONE BLOCK PER SECTION (owner, 2026-10-13): a section's items are ONE part, from its first line to its last —
    # an AI that wrote its items apart (the daily digest) is quoted the same way
    section, span, after = None, None, True          # the current label; its items' (start, end); a label may start
    for i in range(n, last):
        ln = lines[i]
        if not ln.strip():
            after = True
            continue
        if (after or ln.rstrip()[:-1] in _status_labels()) and _is_label(ln):
            if span:
                found.append(("note" if _is_note(section) else "item", *span))
                span = None
            section = ln.rstrip()[:-1].strip()
            found.append(("label", starts[i], starts[i] + len(ln)))
            continue
        after = False
        span = (span[0] if span else starts[i], starts[i] + len(ln))
    if span:
        found.append(("note" if _is_note(section) else "item", *span))
    if bottom is not None:
        found.append(("note", bottom, len(text.rstrip())))
    # a Status section's lines a later one replaced, struck (status_superseded): the message's story, where each thing
    # stands now plain. The Status section is the message's last: its lines are those after its label
    label = next((p for p in reversed(found) if p[0] == "label" and text[p[1]:p[2]].rstrip()[:-1] in _status_labels()),
                 None)
    if label and found[-1][0] == "note" and found[-1][1] > label[2]:
        start, end = found[-1][1], found[-1][2]
        rows, at = [], start
        for ln in text[start:end].split("\n"):
            rows.append((at, at + len(ln), ln))
            at += len(ln) + 1
        found += [("struck_lines", rows[i][0], rows[i][1]) for i in status_superseded([r[2] for r in rows])]
        if struck and len(rows) > 1:
            found.append(("struck_lines", start, rows[-2][1]))
    # ⚠️ A VILLA MESSAGE THAT IS OVER IS STRUCK TOO (owner, 2026-11-09: a doorbell opened or not answered, "strike the
    # text, the same way it is struck for other notifications where they are closed"): its text, above its Status
    return [("struck" if struck and k == "item" and (not label or a < label[1]) else k, a, b) for k, a, b in found]


def _is_note(section: str | None) -> bool:
    """Whether a section's items are notes: a NOTE_SECTIONS label in any chat's language.

    ⚠️ "STATUT:" IS A STATUS (architecture review, 2026-11-09): only the English label was read as one, so a message
    drawn in French or Indonesian showed its Status lines as plain quotes and never struck a replaced line."""
    return section in NOTE_SECTIONS or (STATUS in NOTE_SECTIONS and section in _status_labels())


def _status_parts(text: str) -> list[tuple[str, int, int]]:
    """The Status section of a message without a heading — the label and its lines, as every other message's — or [].

    ⚠️ A PRESS ON A PLAIN MESSAGE IS SAID IN THE SAME STYLE (owner, 2026-10-23): a button pressed under an answer (no
    title, no "To:") writes what it did under it as layout.render does — "<text>", an empty line, "Status:", then its
    lines — and only a message with a heading was styled, so "Status:" arrived as bare text there. Keyed on that exact
    shape: the LAST "Status:" line, after an empty line (or the whole message), with ONE block under it that ends the
    message. A "Status:" inside a sentence, one with a paragraph after its block, or a label without lines is the
    person's or the AI's own text and stays as it is."""
    label = f"{STATUS}:\n"
    at = text.rfind(status_head())
    if at < 0 and not text.startswith(label):
        return []
    start = at + len(STATUS_BREAK) if at >= 0 else 0  # render without a body: the message is its Status section
    lines = text[start + len(label):].rstrip()
    if not lines.strip() or "\n\n" in lines or lines.startswith("\n"):
        return []
    return [("label", start, start + len(label) - 1), ("note", start + len(label), start + len(label) + len(lines))]


def _alert_text_kind(title: str) -> str:
    """How an alert's own text is drawn: struck once its title says "(closed)" — its watch over, nothing more to come —
    quoted as any item before."""
    m = INCIDENT_TITLE.fullmatch(title)
    return "struck" if m and m.group(1) == "closed" else "item"


def _alert_parts(text: str, title_end: int, to_end: int | None) -> list[tuple[str, int, int]]:
    """An alert's parts; `to_end`: where its "To:" line ends — None, it has none (alert_title)."""
    found = [("title", 0, title_end)] + ([("to", title_end + 1, to_end)] if to_end is not None else [])
    to_end = title_end if to_end is None else to_end
    # ⚠️ THE STATUS LABEL IN THE CHAT'S LANGUAGE (owner, 2026-10-23): "Statut:", "状态:" — the last of any of them is the
    # card's own (its section is the card's last), so its lines stay in italics in every language
    at, label = max((text.rfind(status_head(w)), status_head(w)) for w in _status_labels())
    if at < to_end:
        # its one bottom line (with_bottom): a quote of its own in italics, under the alert's text
        bottom = bottom_at(text, to_end)
        if bottom is not None:
            if bottom - 1 > to_end + 1:
                found.append((_alert_text_kind(text[:title_end]), to_end + 1, bottom - len(STATUS_BREAK)))
            return found + [("note", bottom, len(text.rstrip()))]
        if to_end + 1 < len(text):
            found.append((_alert_text_kind(text[:title_end]), to_end + 1, len(text)))
        return found
    text_end = len(text[:at].rstrip("\n"))           # a message sent before 0.12.354 had an empty line here
    if text_end > to_end + 1:
        found.append((_alert_text_kind(text[:title_end]), to_end + 1, text_end))
    found.append(("label", at + len(STATUS_BREAK), at + len(label) - 1))
    start, end = at + len(label), len(text.rstrip())
    if end > start:
        found.append(("note", start, end))           # its history and where it stands: ONE block (owner, 2026-10-13)
        last = text.rfind("\n", start, end)
        if last > start and _alert_text_kind(text[:title_end]) == "struck":
            found.append(("struck_lines", start, last))   # watch over: its story struck, where it ended plain
    return found


def entities(text: str, table: dict[str, tuple[str, ...]], struck: bool = False) -> list[dict]:
    """The text's parts styled by a channel's table, as MessageEntity-like dicts {type, offset, length} in the UTF-16
    units Telegram counts. [] for a text not in the shape. `struck`: as `parts`."""
    out = []
    for kind, start, end in parts(text, struck):
        for style in table[kind]:
            out.append({"type": style, "offset": tg_len(text[:start]), "length": tg_len(text[start:end])})
    return out


def telegram_entities(text: str, struck: bool = False) -> list[dict]:
    """How Telegram shows a message (TELEGRAM): the title in bold, each section's items quoted, its notes quoted in
    italics; `struck`: as `parts`."""
    return entities(text, TELEGRAM, struck)


#: The words the villa's own alerts are drawn with (homeassistant/custom_templates/vesta_message.jinja) sit in that file
#: between these two lines, written by `jinja_words` — never by hand.
JINJA_BEGIN = "{#- WORDS: written by vesta_shared.message_format.jinja_words — python -m vesta_shared.message_format -#}"
JINJA_END = "{#- END WORDS -#}"
JINJA_FILE = os.path.join(os.path.dirname(__file__), "..", "homeassistant", "custom_templates", "vesta_message.jinja")


#: The alert desk, by its skill's name: the engine reads its words as the villa has them (skill_words.words).
ALERT_DESK = "alert-desk"
#: The alert desk's own settings (its released rules.yaml): whom each priority reaches is ITS table (people_roles,
#: priority_does) — read here as data for the villa's template, never typed (skills before code).
#: ⚠️ THE RELEASED COPY, FOR WRITING HOME ASSISTANT'S FILES ONLY (architecture review part three, 2026-11-20): these
#: three paths are the starter folder, read by the build-time writers below (jinja_words, package_chats,
#: package_visit_words). Nothing that runs on the villa reads them: a villa's edited skill is read through
#: vesta_shared.skill_words.
ALERT_DESK_RULES = os.path.join(os.path.dirname(__file__), "..", "starter", "skills", ALERT_DESK, "rules.yaml")
#: The alert desk's words (its words.yaml): a visit's lines, which the villa writes itself, in English, while VESTA is
#: away (owner, 2026-11-06: one visit, one story, VESTA on or off) — the villa's visit words read their English from
#: here (package_visit_words); its buttons, from the desk's skill.yaml.
ALERT_DESK_WORDS = os.path.join(os.path.dirname(ALERT_DESK_RULES), "words.yaml")
ALERT_DESK_SKILL = os.path.join(os.path.dirname(ALERT_DESK_RULES), "skill.yaml")
#: The words.yaml entries the villa's presence automation writes a visit with (its title, its lines, its reminder, a
#: press it recorded while VESTA is away)
VISIT_WORDS = ("visit_seen", "visit_lock_here", "visit_lock_app", "visit_lock_app_plain", "visit_opened", "visit_locked_again", "visit_inside",
               "visit_person", "visit_changed_lock", "visit_changed_door", "visit_changed_inside",
               "visit_changed_motion", "visit_changed_person", "visit_expected", "visit_ended", "visit_home", "no_answer",
               "visit_title_opened", "visit_title_opened_waiting", "visit_noted", "visit_noise", "visit_changed_noise", "visit_drill", "visit_monitoring")


def priority_to(rules: dict) -> dict[str, str]:
    """What an alert card's "To:" says for each priority, by the alert desk's `rules` (its rules.yaml): the roles of
    people_roles that priority reaches, short ("Owner & FM", "FM") — none, what the priority does instead
    (priority_does: "digest", "log"; "log" when it says nothing), as the agent's own card says it (desk.reaches)."""
    from . import alert_routes
    does = rules.get("priority_does") or {}
    return {p: audience(alert_routes.reaches(rules, p)) or does.get(p, "log") for p in alert_routes.PRIORITIES}


#: The villa's sensor of the VESTA Agent's values (homeassistant/packages/vesta_message.yaml), filled by VALUES_EVENT:
#: what the villa's own messages are sent with — whom each priority reaches (`chats`), what "Follow the VESTA Agent
#: skill" means (`follow`), the words of the layout (`layout`) and of a visit (`visit`). Its state is the values'
#: fingerprint, which the Agent reads back to tell them again when they differ.
VALUES_SENSOR = "sensor.vesta_agent_values"
VALUES_EVENT = "vesta_agent_values"
#: The layout's values, as vesta_message.jinja names them (vm_<key>)
LAYOUT_KEYS = ("role_of", "role_words", "and", "priority_to", "icons", "words", "time_format", "status_break",
               "over_title")


#: How a villa template tells a told value has the shape of its shipped one
_IS = {str: "v is string", dict: "v is mapping", list: "(v is iterable and v is not string and v is not mapping)"}


def villa_values(rules: dict, said: dict, buttons: list) -> dict:
    """The values the villa sends its own messages with, from the alert desk's settings (`rules`: its rules.yaml),
    words (`said`: its words.yaml) and `buttons` (its skill.yaml): one dict, `chats`, `follow`, `layout`, `visit`.

    ⚠️ TOLD, NEVER WRITTEN INTO A FILE (owner, 2026-11-26): these were blocks of text in three villa files, pasted by
    hand after each release that changed one. The Agent tells them (VALUES_EVENT) from the villa's own skill; the
    files keep the shipped ones (shipped_values) for a villa the Agent never told."""
    from . import alert_routes, villa_recipients
    from .timeutil import MOMENT_FORMAT
    names = {w.lower(): r for words in (ROLE_WORDS, ROLE_SHORT) for r, w in words.items()}
    layout = {"role_of": names, "role_words": [[r, w] for r, w in ROLE_SHORT.items()], "and": AND,
              "priority_to": priority_to(rules), "icons": STAGE_ICONS, "words": STAGE_WORDS,
              "time_format": MOMENT_FORMAT, "status_break": STATUS_BREAK, "over_title": title_with("", OVER_WORD)}
    return {"chats": {p: [r for r in alert_routes.reaches(rules, p) if r in villa_recipients.HELPERS]
                      for p in alert_routes.PRIORITIES},
            "follow": alert_routes.follow(rules), "layout": layout, "visit": visit_words(said, buttons)}


def shipped_values() -> dict:
    """villa_values of the released alert desk (the starter folder): the first-install values the villa's files hold."""
    import yaml
    read = {}
    for key, path in (("rules", ALERT_DESK_RULES), ("said", ALERT_DESK_WORDS), ("skill", ALERT_DESK_SKILL)):
        with open(path, encoding="utf-8") as f:
            read[key] = yaml.safe_load(f) or {}
    return villa_values(read["rules"], read["said"], read["skill"].get("buttons") or [])


def values_now() -> dict | None:
    """villa_values of the villa's alert desk as it is now (its folder, rules.yaml with villa.rules.yaml on top); None
    when the villa has it not on — the villa keeps what it was told last."""
    from . import skill_settings, skill_words
    folder = skill_words.folder(ALERT_DESK)
    if not folder:
        return None
    rules = skill_settings.load(folder, "rules.yaml", first=("routes",))
    return villa_values(rules, skill_words.file(ALERT_DESK), skill_words.file(ALERT_DESK, "skill.yaml").get("buttons") or [])


def fingerprint(values: dict) -> str:
    """The values' short fingerprint: VALUES_SENSOR's state once the villa holds them."""
    import hashlib
    return hashlib.sha256(json.dumps(values, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:16]


def jinja_words() -> str:
    """The agent's words as the villa's own alert template reads them: the roles (every way a "To:" may name one, and
    how an alert card says it), whom each priority reaches (the alert desk's table), the stages' icons and words, and
    how a moment is written (timeutil.MOMENT_FORMAT, the clock of "Cleared on {time}.").

    ⚠️ ONE SET OF WORDS (architecture review, 2026-10-17): the template kept its own copy — "Owner & Facility Manager"
    after alert cards said "Owner & FM" (owner, 2026-10-16), so an alert read one way for a second, then the other once
    the agent took it over. The template is a second renderer by necessity (an alert never waits on the agent); its
    words are not.

    ⚠️ "TO:" BY PRIORITY IS THE DESK'S TABLE (owner, 2026-10-19, recommended and approved): every critical blueprint
    wrote "P1 → Owner, Facility Manager, else Facility Manager" by hand, so a changed people_roles made the villa's own
    message say one "To:" and the agent's rewrite another a second later. A rule now passes its priority (vm_priority).

    ⚠️ AS THE AGENT LAST TOLD THE VILLA (owner, 2026-11-26): each value is the shipped one (a villa the Agent never
    told), then the one VALUES_SENSOR holds — so a changed people_roles reaches the villa's "To:" with no file pasted."""
    lit = lambda v: json.dumps(v, ensure_ascii=False)   # noqa: E731
    layout = shipped_values()["layout"]
    told = ["{%- set vm_told = state_attr('" + VALUES_SENSOR + "', 'layout') if state_attr is defined else none -%}"]
    for k in LAYOUT_KEYS:
        told.append("{%- set vm_v = vm_told.get('" + k + "') if vm_told is mapping else none -%}"
                    "{%- set vm_" + k + " = vm_v if " + _IS[type(layout[k])].replace("v is", "vm_v is")
                    + " else vm_" + k + " -%}")
    return "\n".join([JINJA_BEGIN] + [f"{{%- set vm_{k} = {lit(layout[k])} -%}}" for k in LAYOUT_KEYS] + told + [JINJA_END])


def write_jinja(path: str = JINJA_FILE) -> bool:
    """The template's words block rewritten from `jinja_words`; True when it changed."""
    with open(path, encoding="utf-8") as f:
        src = f.read()
    a, b = src.index(JINJA_BEGIN), src.index(JINJA_END) + len(JINJA_END)
    new = src[:a] + jinja_words() + src[b:]
    if new != src:
        with open(path, "w", encoding="utf-8") as f:
            f.write(new)
    return new != src


PACKAGE_FILE = os.path.join(os.path.dirname(__file__), "..", "homeassistant", "packages", "vesta_message.yaml")
PACKAGE_BEGIN = "        # CHATS BY PRIORITY: written by vesta_shared.message_format.package_chats — python -m vesta_shared.message_format"
PACKAGE_END = "        # END CHATS BY PRIORITY"
#: The villa's sensor of the chats each priority reaches (package_chats): every VESTA rule sends to its attribute for
#: the rule's priority, never to a table of its own
CHATS_SENSOR = "sensor.vesta_chats_by_priority"


#: How a VESTA blueprint turns its "VESTA priority" input into the priority it sends with: its own P1–P4, else
#: ("Follow the VESTA Agent skill") the villa's copy of the alert desk's table (package_chats `follow`), else P1 —
#: the sensor missing reaches everyone, never no one. `{blueprint}`: the blueprint's file name. Each blueprint holds
#: this line (a blueprint has no include); tests/test_ha_message_layout.py drives it against desk.route_for.
FOLLOW_PRIORITY = ("{%- set p = (vesta_priority | default('', true) | string | upper) -%}"
                   "{%- set f = state_attr('" + "sensor.vesta_chats_by_priority" + "', 'follow') -%}"
                   "{%- set f = f if f is mapping else {} -%}"
                   "{{ p if p in ['P1', 'P2', 'P3', 'P4'] else ((f.get('blueprints') or {}).get('{blueprint}')"
                   " or f.get('critical_' if this.entity_id.startswith('automation.critical_') else 'other')"
                   " or 'P1') }}")


def package_chats() -> str:
    """The attributes of the villa's "VESTA chats by priority" sensor: for each priority, the notify entities of the
    lists of the roles it reaches (VALUES_SENSOR `chats`; each role's list is the agreement's helper), once each and
    only those the villa has; and `follow`, what "Follow the VESTA Agent skill" means (VALUES_SENSOR `follow`). Each
    reads the Agent's value the villa keeps, and the shipped one (alert_routes.follow, the starter alert desk) only on a villa
    the Agent never told.

    ⚠️ THE VILLA KNOWS, WITH OR WITHOUT THE AGENT (owner, 2026-11-04: every critical alert reaches Telegram and the
    tablet "with or without a running/configured agent"; "Follow VESTA Agent skill" kept, the villa holding its copy):
    8 rules kept their own copy of "P1 the owner and the facility manager, P2 the facility manager" and 4 a second
    field for a notice's people. They read this sensor now.

    ⚠️ A VALUE IS NEVER WRITTEN INTO A VILLA FILE (owner, 2026-11-26: "why do we need to edit the
    packages/vesta_message.yaml every time we do a change here?"): the table was this block's text, so making one rule
    P1 took an Agent release AND a hand edit of the villa's file. The Agent now tells the villa its values
    (VALUES_EVENT, villa_values); the block holds only the first-install ones."""
    from . import villa_recipients
    values = shipped_values()
    helpers = json.dumps({r: villa_recipients.HELPERS[r] for r in ROLES if r in villa_recipients.HELPERS})
    lines = [PACKAGE_BEGIN]
    for p in ("P1", "P2", "P3", "P4"):
        # the roles the priority reaches (the Agent's, else the shipped), each role's list read; with nobody in them
        # every Telegram chat of the villa; a priority that reaches no list (P3, P4: VESTA UI only) sends to no chat
        lines.append(f"          {p}: >-")
        lines.append("            {%- set a = state_attr('" + VALUES_SENSOR + "', 'chats') -%}"
                     "{%- set roles = a.get('" + p + "') if a is mapping and a.get('" + p + "') is list else "
                     + json.dumps(values["chats"][p]) + " -%}"
                     "{%- set hs = " + helpers + " -%}"
                     "{%- set ns = namespace(t=[]) -%}{%- for r in roles if r in hs -%}"
                     "{%- set ns.t = ns.t + ((states(hs[r]) | default('', true) | string).split(',') | map('trim')"
                     " | map('lower') | select('match', '^notify[.]') | list) -%}{%- endfor -%}"
                     "{%- set t = ns.t | select('in', states.notify | map(attribute='entity_id') | list) | unique"
                     " | list -%}"
                     "{{ [] if not (roles | select('in', hs) | list) else (t if t else"
                     " (integration_entities('telegram_bot') | select('match', '^notify[.]') | list)) }}")
    lines.append("          follow: >-")
    lines.append("            {%- set f = state_attr('" + VALUES_SENSOR + "', 'follow') -%}"
                 "{{ f if f is mapping else " + json.dumps(values["follow"], sort_keys=True) + " }}")
    lines.append(PACKAGE_END)
    return "\n".join(lines)


def write_package(path: str = PACKAGE_FILE) -> bool:
    """The package's chats-by-priority block rewritten from `package_chats`; True when it changed."""
    with open(path, encoding="utf-8") as f:
        src = f.read()
    a, b = src.index(PACKAGE_BEGIN), src.index(PACKAGE_END) + len(PACKAGE_END)
    new = src[:a] + package_chats() + src[b:]
    if new != src:
        with open(path, "w", encoding="utf-8") as f:
            f.write(new)
    return new != src


VISIT_FILE = os.path.join(os.path.dirname(__file__), "..", "homeassistant", "packages", "vesta_visit.yaml")
VISIT_BEGIN = "        # VISIT WORDS: written by vesta_shared.message_format.package_visit_words — python -m vesta_shared.message_format"
VISIT_END = "        # END VISIT WORDS"
#: Where each button's press is said once it was pressed on Telegram, by the kind of press: a Done, a "Not a problem"
#: (a close while it lasts), a take-on (`takes: true`); any other button says its label and the place.
PRESSED_ON_TELEGRAM = {"done": DONE_IN, "not_a_problem": LASTING_IN}


def visit_words(said: dict, buttons: list) -> dict:
    """What the villa's presence automation writes a visit with while VESTA is away, from the alert desk's words
    (`said`, its words.yaml) and `buttons` (its skill.yaml): `words` (the English of VISIT_WORDS), `buttons` (the
    desk's [option, label], in its order), `pressed` (each press as a line says it, pressed on Telegram), `closes`
    (the options that close an alert) and `moment` (timeutil.TIME_FORMAT, "Done on Telegram at 08:53 (Jm)": a press is
    said on the alert's own day, its time alone, as VESTA says it — owner, 2026-11-07, #140)."""
    from .timeutil import TIME_FORMAT
    buttons = [b for b in buttons or [] if isinstance(b, dict) and b.get("option")]

    def pressed(b: dict) -> str:
        place = TAKEN_IN if b.get("takes") else PRESSED_ON_TELEGRAM.get(str(b["option"]))
        return place[ON_TELEGRAM] if place else f"{b['label']} {ON_PLACE[ON_TELEGRAM]}"
    return {"words": {k: str((said.get(k) or {}).get("en") or "") for k in VISIT_WORDS},
            "buttons": [[str(b["option"]), str(b["label"])] for b in buttons],
            "pressed": {str(b["option"]): pressed(b) for b in buttons},
            "closes": [str(b["option"]) for b in buttons if b.get("closes")],
            "moment": TIME_FORMAT}


def package_visit_words() -> str:
    """The attributes of the villa's "VESTA visit words" sensor (packages/vesta_visit.yaml): visit_words, as the
    Agent last told the villa (VALUES_SENSOR `visit`), else as shipped (a villa the Agent never told).

    ⚠️ A BLUEPRINT CANNOT READ A TEMPLATE'S VARIABLE (phase C of one visit, one story, 2026-11-06): the words were a
    `vm_visit_words` set inside vesta_message.jinja, which a blueprint's own templates never see (a variable set in an
    included file stays there). A sensor's attributes are read by every template; the words stay the desk's, told by
    the Agent (owner, 2026-11-26: never a value written into a villa file)."""
    lit = lambda v: json.dumps(v, ensure_ascii=False)   # noqa: E731
    lines = [VISIT_BEGIN]
    for key, value in shipped_values()["visit"].items():
        lines += [f"          {key}: >-",
                  "            {%- set v = state_attr('" + VALUES_SENSOR + "', 'visit') -%}"
                  "{%- set v = v.get('" + key + "') if v is mapping else none -%}"
                  "{{ v if " + _IS[type(value)] + " else " + lit(value) + " }}"]
    lines.append(VISIT_END)
    return "\n".join(lines)


def write_visit_words(path: str = VISIT_FILE) -> bool:
    """The visit package's words block rewritten from `package_visit_words`; True when it changed."""
    with open(path, encoding="utf-8") as f:
        src = f.read()
    a, b = src.index(VISIT_BEGIN), src.index(VISIT_END) + len(VISIT_END)
    new = src[:a] + package_visit_words() + src[b:]
    if new != src:
        with open(path, "w", encoding="utf-8") as f:
            f.write(new)
    return new != src


if __name__ == "__main__":
    print("vesta_message.jinja:", "words rewritten" if write_jinja() else "already up to date")
    print("vesta_message.yaml:", "chats by priority rewritten" if write_package() else "already up to date")
    print("vesta_visit.yaml:", "visit words rewritten" if write_visit_words() else "already up to date")
