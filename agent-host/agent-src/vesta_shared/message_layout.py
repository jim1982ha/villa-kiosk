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

An alert ("#1-P2, Owner (existing)" / the alert / where it stands, ONE bottom line) is the same shape, and so is
every other message the agent sends on its own ("Approval request, Owner" / … / where it stands), and the villa's own
(homeassistant/custom_templates/vesta_message.jinja, held to this module by tests/test_ha_message_layout.py).

WRITTEN here: `document` (a title, whom, sections), `framed` (a title, whom, a text and its ONE bottom line: every alert
card, vesta_agent/layout.render, and every villa message drawn again, vesta_agent/villa_messages), `titled` and
`pages` (a report), `fill_to`.

READ BACK here, messages sent before included (a "To:" line under the title before 2026-12-08, a "Status:" section
before 2026-12-07): `read_back` (a sent message into its title, whom, text and bottom line) and `parts` (the spans
each part covers) — the daily digest is written by the AI, in the facility manager's language, so the style is never
trusted to the writer: it is found in the text. Each channel says how a part looks in ONE table (TELEGRAM below);
`telegram_entities` is all the Telegram sender knows about style. Another channel is another table of the same keys.

The words themselves (roles, stages, marks, steps) are vesta_shared.message_format's.
"""
from __future__ import annotations

import re

from .message_format import (AND, MARK_ICONS, OVER_WORD, ROLE_SHORT, ROLE_WORDS, STAGE_ICONS, STATUS, TO,
                             WHY_ESCALATION)
from .messaging import tg_len

#: An alert's first line: "#9-P2, Owner & FM (existing)" (`head_line`; one sent before 2026-12-07, its "To:" on the
#: line under it: "#9-P2 (existing)"). An escalated one still open says no word (`head_line`): group 1 is None.
INCIDENT_TITLE = re.compile(r"#\d+(?:-P\d)?(?:(?:, [^\n]+?)? \((new|existing|cleared|watch|closed)\)"
                            rf"|, [^\n]*{re.escape(WHY_ESCALATION)}[^\n(]*)")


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


#: A stage a title says in another word than its key. ⚠️ "(cleared)", NEVER "(watch)" (owner, 2026-12-31, #399): the
#: line under it says "Cleared at 12:30: back to normal. Watch 1h.". The key stays "watch" (records, the tablet's stage).
SHOWN_WORD = {"watch": "cleared"}


def stage_said(shown: str | None) -> str | None:
    """The stage a title's word says (SHOWN_WORD read back); "watch" itself in a title sent before 2026-12-31."""
    return next((k for k, w in SHOWN_WORD.items() if w == shown), shown)


def title_with(title: str, word: str | None) -> str:
    """A title with where its message stands (`word`: its stage), the ONE way a title says it: "#9-P2 (existing)",
    "#92-P2 (cleared)" (SHOWN_WORD), "#92-P2 (closed)", and the villa's own message that is over, "🔔 Visitor at Parking
    Doorbell (closed)" (OVER_WORD)."""
    return f"{title} ({SHOWN_WORD.get(word, word)})" if word else title


def head_line(title: str, to: str | None, word: str | None = None) -> str:
    """A message's ONE first line: its title, whom it is to, then where it stands — "#287-P1, Owner & FM (closed)",
    "🔔 Visitor at Parking Doorbell, Owner & FM (closed)", "Approval request, Owner"; its title alone (and its word)
    when it names no one.

    ⚠️ "To:" IN THE TITLE (owner, 2026-12-07: "move the To: … line into the first line … #287-P1, Owner & FM (closed)";
    2026-12-08: every message, a title with no "#N-Pn" too): a message read its title, then "To: Owner & FM" on a line
    of its own. A title's closing full stop goes before whom ("… on 11/10/2026, FM").

    ⚠️ ONE STATE, LAST (owner, 2026-12-31: "Owner (new), Owner (escalation), Owner (cleared), Owner (closed)" — the same
    for the FM or both): "#398-P2, Owner (escalation) (existing)" said two. An escalated alert's state is its escalation
    while it is open ("Owner & FM (escalation)"), then "(cleared)" or "(closed)" alone. `split_head` reads it back."""
    title = (title or "").strip()
    if word and WHY_ESCALATION in (to or ""):
        to = to.replace(WHY_ESCALATION, "")
        word = WHY_ESCALATION.strip(" ()") if word == "existing" else word
    return title_with(f"{title.rstrip('.')}, {to.strip()}" if to and to.strip() else title, word)


def _heading() -> re.Pattern:
    """A first line that is a title saying whom it is to (head_line): "<title>, <whom>" and its word, whom being roles
    as audience_why says them ("Owner (escalation) & FM"), "this chat", or what a priority reaching no role does
    (the alert desk's shipped "digest", "log"). ⚠️ ONLY THESE: a message is told from an AI's answer by this line
    alone, since a "To:" line no longer says it."""
    one = "|".join(re.escape(w) for w in sorted({*ROLE_SHORT.values(), *ROLE_WORDS.values()}, key=len, reverse=True))
    one = rf"(?:{one})(?:{re.escape(WHY_ESCALATION)})?"
    whom = rf"{one}(?:{re.escape(AND)}{one})*|this chat|digest|log"
    words = "|".join(re.escape(w) for w in sorted({"new", "existing", "watch", *SHOWN_WORD.values(), "closed", OVER_WORD}))
    return re.compile(rf"(.*\S), ({whom})(?: \(({words})\))?")


def split_head(line: str) -> tuple[str, str, str | None] | None:
    """(title, whom, word) of a first line written by head_line ("🔔 Visitor at Parking Doorbell, Owner & FM (closed)"
    → ("🔔 Visitor at Parking Doorbell", "Owner & FM", "closed")); None for a line that does not say whom. An escalated
    alert's line without a word is an "existing" one (head_line)."""
    m = _heading().fullmatch((line or "").strip())
    if not m:
        return None
    title, whom, word = m.groups()
    if word is None and WHY_ESCALATION in whom and re.fullmatch(r"#\d+(?:-P\d)?", title):
        word = "existing"
    return title, whom, stage_said(word)


def _head_lines(lines: list[str]) -> int:
    """How many lines a message's heading takes: 1, a title saying whom (head_line, INCIDENT_TITLE); 2, a title then
    "To: …" (a message sent before 2026-12-08, a skill's text with "To:" left for the agent); 0, no heading."""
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


def framed(title: str, to: str | None, text: str, bottom: str = "", word: str | None = None) -> str:
    """An alert card or a villa message: its first line (head_line: `title`, whom it is `to`, its `word`), its `text`
    as ONE item, then its ONE `bottom` line (with_bottom) — what `read_back` reads again."""
    return with_bottom(document(title, to or None, [(None, [text])], word), bottom)


def read_back(text: str) -> tuple[str, str, list[str], list[str]]:
    """A sent message in the shape `framed` writes, as (its title with its word, whom it is to, its text's lines, its
    bottom line — every line under "Status:" in a message sent before 2026-12-07); ("", "", [], []) for a text not in
    that shape. A message sent before 2026-12-08 says whom on a "To:" line under its title: read the same."""
    title, _, rest = (text or "").strip().partition("\n")
    head = split_head(title)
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

