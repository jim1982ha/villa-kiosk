"""The ONE layout of the agent's messages, both ways, and how each part looks (owner, 2026-10-11: "the formatting shall
be centrally defined and easily and fully re-configurable if we decide to change the delivery channel in the future —
without risking to miss any rule"; 2026-10-12: "uniquely and centrally defined").

Every alert and every report is written as plain text in this shape:

    Villa Example, daily report on 11/10/2026, FM  ← title, in bold, then the roles it is for (one line: head_line,
                                                     `audience`; a skill leaves a "To:" line for the agent: fill_to)
                                                   ← (an empty line, between sections)
    New since yesterday:                           ← a section's label          (a line ending ":")
    - P3 Onsen pump used 0.12 kWh/day …            ← its items, one per line: ONE quote block per section

    Still open:
    - #5 · ⚠️ House Pump Power …
    - P2 Motion1 Occupancy battery at 7%: replace now.

An alert ("#1-P2, Existing" / the alert / where it stands, ONE bottom line) is the same shape, and so is
every other message the agent sends on its own ("Approval request" / … / where it stands), and the villa's own
(homeassistant/custom_templates/vesta_message.jinja, held to this module by tests/test_ha_message_layout.py).

⚠️ NO ROLE IN A FIRST LINE (owner, 2027-01-02: "simplify the header to NOT include the roles in it"): whom a message is
shared with is on its last line, and only then ("New alert (Owner and FM)", "Recipients: Owner and FM":
status_words.with_recipients, message_format.shared_with).

WRITTEN here: `document` (a title, sections), `framed` (a title, a text and its ONE bottom line: every alert
card, vesta_agent/layout.render, and every villa message drawn again, vesta_agent/villa_messages), `titled` and
`pages` (a report), `fill_to`. Each gives a `Headed` text: nothing in its first line tells it from an answer.

READ BACK here, messages sent before included (whom in the title before 2027-01-02, a "To:" line under it before
2026-12-08, a "Status:" section before 2026-12-07): `read_back` (a sent message into its title, whom, text and bottom line) and `parts` (the spans
each part covers) — the daily digest is written by the AI, in the facility manager's language, so the style is never
trusted to the writer: it is found in the text. Each channel says how a part looks in ONE table (TELEGRAM below);
`telegram_entities` is all the Telegram sender knows about style. Another channel is another table of the same keys.

The words themselves (roles, stages, marks, steps) are vesta_shared.message_format's.
"""
from __future__ import annotations

import re

from .message_format import (AND, MARK_ICONS, ROLE_SHORT, ROLE_WORDS, STAGE_ICONS, STATUS, TO,
                             WHY_ESCALATION, audience)
from .messaging import Headed, tg_len

#: How a title says where its message stands, by its stage's key (`title_with`): "#9-P2, Existing". The keys stay as the
#: records and the tablet know them. ⚠️ "CLEARED", NEVER "WATCH" (owner, 2026-12-31, #399): the line under it says
#: "Cleared at 12:30: back to normal. Watch 1h.". "escalation": an escalated alert while it is open (`head_line`).
SHOWN_WORD = {"new": "New", "existing": "Existing", "escalation": "Escalation", "watch": "Cleared", "closed": "Closed"}
#: The words a title sent before 2027-01-02 ended with, in brackets, each the key it stood for.
BEFORE_WORD = {"new": "new", "existing": "existing", "escalation": "existing", "watch": "watch", "cleared": "watch",
               "closed": "closed"}

#: An alert's first line: "#9-P2, Existing" (`head_line`, group 1); before 2027-01-02 "#9-P2, Owner & FM (existing)", and
#: before 2026-12-07 "#9-P2 (existing)" (group 2; an escalated one said no word of its own then: neither group).
INCIDENT_TITLE = re.compile(rf"#\d+(?:-P\d)?(?:, ({'|'.join(SHOWN_WORD.values())})"
                            rf"|(?:, [^\n]+?)? \(({'|'.join(w for w in BEFORE_WORD if w != 'escalation')})\)"
                            rf"|, [^\n]*{re.escape(WHY_ESCALATION)}[^\n(]*)")


def incident_stage(line: str) -> str | None:
    """The stage's key an alert's first line says, in the form of any date ("#9-P2, Cleared" → "watch"); None for a line
    that is no alert's (INCIDENT_TITLE)."""
    m = INCIDENT_TITLE.fullmatch(line or "")
    if not m:
        return None
    if m.group(1):
        return next(k for k, w in SHOWN_WORD.items() if w == m.group(1)).replace("escalation", "existing")
    return BEFORE_WORD.get(m.group(2) or "", "existing")


#: ⚠️ WHAT STANDS BEFORE THE BOTTOM LINE — ONE LINE BREAK, NO EMPTY LINE (owner, 2026-10-25: "remove the skipped line
#: between the 1st quote section and the Status line … in all the Telegram notifications … as centralised as
#: possible"). Every writer (`with_bottom`, `framed`, the villa's own template through villa_files.jinja_words) and
#: every reader (`parts`, `read_back`) takes it from here; a message sent before still reads (its empty line is
#: stripped from the text above it).
STATUS_BREAK = "\n"


def status_head(label: str = STATUS) -> str:
    """The Status label as it follows a message's text: STATUS_BREAK, the label, then its lines on the next line."""
    return f"{STATUS_BREAK}{label}:\n"


def _status_labels() -> tuple[str, ...]:
    """The Status label in every chat's language ("Status", "Statut", …)."""
    from .status_words import LABELS
    return LABELS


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


def title_with(title: str, word: str | None) -> str:
    """A title with where its message stands (`word`: its stage's key), the ONE way a title says it: "#9-P2, Existing",
    "#92-P2, Cleared" (SHOWN_WORD), and the villa's own message that is over, "🔔 Visitor at Parking Doorbell, Closed"
    (OVER_WORD)."""
    return f"{title}, {SHOWN_WORD.get(word, word)}" if word else title


def head_line(title: str, to: str | None = None, word: str | None = None) -> str:
    """A message's ONE first line: its title, then where it stands — "#287-P1, Closed", "🔔 Visitor at Parking Doorbell,
    Closed", "Approval request". Never whom it is `to` (its last line says it when it is shared:
    status_words.with_recipients). A title's closing full stop goes ("Daily report on 11/10/2026").

    ⚠️ ONE STATE (owner, 2026-12-31: "Owner (new), Owner (escalation), Owner (cleared), Owner (closed)"; 2027-01-02:
    "#419-P1, New"): an escalated alert's state (`to` names a role its priority does not reach) is its escalation while
    it is open, then "Cleared" or "Closed". `split_head` reads a line sent before back."""
    if word == "existing" and WHY_ESCALATION in (to or ""):
        word = "escalation"
    return title_with((title or "").strip().rstrip("."), word)


def _heading() -> re.Pattern:
    """A first line sent from 2026-12-08 to 2027-01-02: "<title>, <whom>" and its word in brackets, whom being roles
    as audience_why says them ("Owner (escalation) & FM"), "this chat", or what a priority reaching no role does
    (the alert desk's shipped "digest", "log"). ⚠️ ONLY THESE: such a message is told from an AI's answer by this line
    alone."""
    one = "|".join(re.escape(w) for w in sorted({*ROLE_SHORT.values(), *ROLE_WORDS.values()}, key=len, reverse=True))
    one = rf"(?:{one})(?:{re.escape(WHY_ESCALATION)})?"
    whom = rf"{one}(?:{re.escape(AND)}{one})*|this chat|digest|log"
    words = "|".join(BEFORE_WORD)
    return re.compile(rf"(.*\S), ({whom})(?: \(({words})\))?")


def split_head(line: str) -> tuple[str, str, str | None] | None:
    """(title, whom, word) of a first line sent before 2027-01-02 ("🔔 Visitor at Parking Doorbell, Owner & FM (closed)"
    → ("🔔 Visitor at Parking Doorbell", "Owner & FM", "closed")); None for a line that does not say whom. An escalated
    alert's line without a word is an "existing" one."""
    m = _heading().fullmatch((line or "").strip())
    if not m:
        return None
    title, whom, word = m.groups()
    if word is None and WHY_ESCALATION in whom and re.fullmatch(r"#\d+(?:-P\d)?", title):
        word = "existing"
    return title, whom, BEFORE_WORD.get(word or "")


def _head_lines(lines: list[str], headed: bool = False) -> int:
    """How many lines a message's heading takes: 1, a title (`headed`: known to be one; an alert's, INCIDENT_TITLE; one
    sent before, saying whom); 2, a title then "To: …" (a message sent before 2026-12-08, a skill's text with "To:" left
    for the agent); 0, no heading."""
    if headed:
        return 1
    if len(lines) > 1 and lines[0].strip() and lines[1].startswith(TO.strip()):
        return 2
    return 1 if INCIDENT_TITLE.fullmatch(lines[0]) or _heading().fullmatch(lines[0]) else 0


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


#: Sections whose items are notes — what happened, said by the agent — rather than the things reported.
NOTE_SECTIONS = frozenset({STATUS})


#: How each part of a message looks on Telegram — the only style rule set. Keys: the parts `parts` finds.
#: Values: Telegram's MessageEntity types, applied over the part's text (sent as it is, never as markup).
TELEGRAM: dict[str, tuple[str, ...]] = {
    "title": ("bold",),
    "to": (),
    "label": (),
    "item": ("blockquote",),
    "note": ("blockquote", "italic"),
    # a message that is over (an alert "(closed)", a doorbell answered): struck from its title to its bottom line, so a
    # glance tells it is closed (owner, 2026-12-31: "also strikethrough the title and the footer"; its text alone since
    # 2026-10-25). OVER says which is which
    "struck_title": ("bold", "strikethrough"),
    "struck": ("blockquote", "strikethrough"),
    "struck_note": ("blockquote", "italic", "strikethrough"),
    # the Status lines of any other message that a later one replaced (status_superseded, owner 2026-10-27), over the
    # note's own styles
    "struck_lines": ("strikethrough",),
}
#: Each part of a message as it is drawn once the message is over (`_over`).
OVER = {"title": "struck_title", "item": "struck", "note": "struck_note"}


def _over(found: list[tuple[str, int, int]]) -> list[tuple[str, int, int]]:
    """The parts `found` of a message that is over, struck (OVER): all but an old message's "To:" and "Status:" lines."""
    return [(OVER.get(k, k), a, b) for k, a, b in found if k != "struck_lines"]


def document(title: str, to: str | None, sections: list[tuple[str | None, list[str]]], word: str | None = None) -> str:
    """A message in the shape: its first line, `title` and where it stands, `word` (head_line; `to`: whom it is for, as a
    heading keeps it; "" leaves a "To:" line under it, a skill's message for the agent to send: `fill_to`), then each
    section — its label (None: none) and its items (_section)."""
    body = _body(sections)
    head = [head_line(title, to, word)] if to != "" else [title_with(title.strip(), word), TO.rstrip()]
    return Headed("\n".join(head + ([body] if body else [])))


def framed(title: str, to: str | None, text: str, bottom: str = "", word: str | None = None) -> str:
    """An alert card or a villa message: its first line (head_line: `title`, its `word`; `to`: an escalated alert's),
    its `text` as ONE item, then its ONE `bottom` line (with_bottom; its recipients in it when it is shared) — what
    `read_back` reads again."""
    return Headed(with_bottom(document(title, to or None, [(None, [text])], word), bottom), bool((bottom or "").strip()))


def read_back(text: str, headed: bool = False) -> tuple[str, str, list[str], list[str]]:
    """A sent message in the shape `framed` writes, as (its title with its word, whom it is to, its text's lines, its
    bottom line — every line under "Status:" in a message sent before 2026-12-07); ("", "", [], []) for a text not in
    that shape. `headed`: its first line is known to be its title (a `Headed` text, a villa message's bold line).
    Whom: read from its last line, and off it (status_words.split_recipients); a message sent before 2027-01-02 says it
    in its title, one before 2026-12-08 on a "To:" line under it: read the same."""
    from .status_words import split_recipients
    title, _, rest = (text or "").strip().partition("\n")
    head = split_head(title)
    if head is None and not rest.startswith(TO.strip()) and (headed or isinstance(text, Headed) or INCIDENT_TITLE.fullmatch(title)):
        above, _, last = rest.rstrip().rpartition("\n")
        line, roles = split_recipients(last)
        at = bottom_at("\n" + rest)
        # a line that names its recipients is the bottom line, whatever it starts with
        body, status = (above, line) if roles else (rest, "") if at is None else (rest[:at - 1], rest[at - 1:])
        return (title.strip(), audience(roles), [x for x in body.split("\n") if x.strip()], [x for x in [status.strip()] if x])
    if head is not None:                     # its title says whom (head_line, 2026-12-08)
        title, to = title_with(head[0], head[2]), head[1]
    else:                                    # a message written before: its "To:" on the line under its title
        to, _, rest = rest.partition("\n")
        if not to.startswith(TO.strip()):
            return "", "", [], []
        title, to = title.strip(), to[len(TO.strip()):].strip()
    at = bottom_at(rest)
    body, _, status = rest.partition(status_head()) if status_head() in rest else \
        (rest[:at], "", rest[at:]) if at is not None else (rest, "", "")
    return (title, to, [x for x in body.strip("\n").split("\n") if x.strip()],
            [x for x in status.strip("\n").split("\n") if x.strip()])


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


def fill_to(text: str, last: str = "") -> str | None:
    """A message in the shape whose "To:" line a skill left for the agent: without it, its `last` line under it when it
    is shared (status_words.with_recipients). None for any other text (it is not in the shape, or already says who)."""
    title, nl, rest = (text or "").partition("\n")
    line, nl2, body = rest.partition("\n")
    if not nl or line.strip() != TO.strip() or not title.strip():
        return None
    return Headed(with_bottom(head_line(title) + (nl2 + body if nl2 else ""), last), bool(last))


def titled(title: str, body: str, last: str = "") -> str:
    """A report in the shape from its parts as data (owner, 2026-10-11, review 28: a report is never recognised by its
    text — the agent writes its title itself, whatever the AI wrote under it): `title` (head_line), then `body` (its
    sections) — under an empty line when it starts with a section's label — and its `last` line, whom it is shared with
    ("Recipients: Owner and FM": status_words.with_recipients), when it is."""
    body = (body or "").strip("\n")
    gap = "\n\n" if body.split("\n", 1)[0].rstrip().endswith(":") else "\n"
    return Headed(with_bottom(head_line(title) + (gap + body if body else ""), last), bool(last))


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


def pages(title: str, body: str, limit: int, last: str = "") -> list[str]:
    """A report as messages of at most `limit` (Telegram's units), each a whole message in the shape — its own title
    "(1/2)", its `last` line (titled), and its section's label again when a section goes on (owner, 2026-10-11, review 28: one long daily
    report lost its whole "Still open" section, cut at Telegram's 4,096). Cut between items; an item longer than a
    message is cut into pieces (_pieces), one after the other — never shortened.

    ⚠️ NO TEXT IS LOST (architecture review 3, 2026-10-13): a labelled section's paragraphs are one item (_sections), and
    an item longer than a message was cut with "…" — a 4,400-character report under "Findings:" arrived as ONE message,
    its tail gone without a word."""
    whole = titled(title, body, last)
    if tg_len(whole) <= limit:
        return [whole]
    numbered = lambda i, n: f"{title.strip().rstrip('.')} ({i}/{n})"
    room = limit - tg_len(titled(numbered(99, 99), "", last)) - 4
    out: list[list[tuple[str | None, list[str]]]] = [[]]
    for label, items in _sections(body):
        for item in (p for i in items for p in _pieces(i, max(room - tg_len(label or "") - 4, 1))):
            page = out[-1]
            grown = page[:-1] + [(label, page[-1][1] + [item])] if page and page[-1][0] == label else page + [(label, [item])]
            if page and tg_len(_body(grown)) > room:
                out.append([(label, [item])])        # the section goes on: its label again
            else:
                out[-1] = grown
    return [titled(numbered(i + 1, len(out)), _body(p), last) for i, p in enumerate(out)]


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
    struck from its title to its bottom line, as a closed alert.

    ⚠️ AN ALERT'S TEXT IS ONE ITEM, WHATEVER IT SAYS (review 28): Home Assistant's own words are free text — a line
    "Status:" or "Water leak detected in:" in them was read as a section of the agent's, drawn as a heading and its next
    line in italics as if the agent had written it. An alert ("#9-P2 (…)") is its title, "To:", its text — ONE quote, up
    to its bottom line (`bottom_at`; a message sent before 2026-12-07: up to its last "Status:" line) — and that line,
    a note."""
    text = text or ""
    lines = text.split("\n")
    headed = isinstance(text, Headed)
    n = _head_lines(lines, headed)                   # its heading: one line (head_line), or two (before)
    if not n:
        return _status_parts(text)
    to_end = len(lines[0]) + 1 + len(lines[1]) if n == 2 else None
    alert = INCIDENT_TITLE.fullmatch(lines[0])
    if alert:
        found = _alert_parts(text, len(lines[0]), to_end)
        return _over(found) if incident_stage(lines[0]) == "closed" else found
    found: list[tuple[str, int, int]] = []
    at = 0
    starts = []
    for ln in lines:
        starts.append(at)
        at += len(ln) + 1
    found.append(("title", 0, len(lines[0])))
    if to_end is not None:
        found.append(("to", starts[1], to_end))
    # its one bottom line (with_bottom), known (Headed.foot: an approval's, "Recipients: …") or carrying a stage's icon: a
    # quote of its own in italics (a visit's "✅ Opened at …" under its struck text), as an alert's
    head_end = starts[n - 1] + len(lines[n - 1])
    foot = text.rstrip().rfind("\n") + 1
    bottom = foot if headed and text.foot and foot > head_end else bottom_at(text, head_end)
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
    # ⚠️ A VILLA MESSAGE THAT IS OVER IS STRUCK TOO (owner, 2026-11-09: a doorbell opened or not answered, "strike the
    # text, the same way it is struck for other notifications where they are closed")
    return _over(found) if struck else found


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
                found.append(("item", to_end + 1, bottom - len(STATUS_BREAK)))
            return found + [("note", bottom, len(text.rstrip()))]
        if to_end + 1 < len(text):
            found.append(("item", to_end + 1, len(text)))
        return found
    text_end = len(text[:at].rstrip("\n"))           # a message sent before 0.12.354 had an empty line here
    if text_end > to_end + 1:
        found.append(("item", to_end + 1, text_end))
    found.append(("label", at + len(STATUS_BREAK), at + len(label) - 1))
    start, end = at + len(label), len(text.rstrip())
    if end > start:
        found.append(("note", start, end))           # its history and where it stands: ONE block (owner, 2026-10-13)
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

