"""A message kept as its parts (head, lead, body, its bottom line), drawn as the text Telegram shows, and how it
changes; the text itself is laid out by vesta_shared.message_layout, the one layout.

    #18-P2, Existing                           ← head: ONE line — its title (the incident, or what it is: "Approval
                                                  request") and its stage, no role (message_layout.head_line); the
                                                  incident's story is kept once, apart (notice.Notices)
    Intrusion suspected: 2 sensors in 5 min    ← lead: why it is asked (kept when the body changes)
    Turn on Siren?                             ← body: the alert, the action — or what became of it
    ⚠️ New alert (Owner and FM)                ← its ONE bottom line, where it stands: replaced by a press, an expiry,
                                                  a clearing, the next step; whom it is shared with in brackets, only when
                                                  that is another role than its chat's (`shared`; owner, 2027-01-02)

⚠️ ONE LINE, THE LATEST, NO "Status:" (owner, 2026-12-07: "instead of pilling up the status messages one by one, remove
this and always replace the Status section with the latest status, so only 1 line always appear … And remove the
message `Status`"). Every message listed an incident's every step under "Status:"; Telegram now shows where it stands
alone. The steps are kept ONCE, in the incident's story (notice.Notices.story_lines): the tablet's card tells them all,
drawn from the incident when it is told; a copy's heading keeps none (architecture review 2026-12-14, item 2).

⚠️ ONE LAYOUT (owner, 2026-10-12: "make sure the formatting is uniquely and centrally defined"). An alert was laid out in
the shape above, but every other message the agent sent on its own (an approval request, "the siren cannot be
requested", a person Telegram refuses) went as "For: JM / ------- / … / ------- / status" — a shape Telegram's style
table (vesta_shared.message_layout) does not know, so it arrived with no underline, no quote, no italics. Every message
is now `message_layout.framed`; one without a heading (an answer to the person who asked) is its text and its bottom
line.

⚠️ PARTS, NEVER A RE-CUT TEXT (architecture review 19, 2026-10-10). A message was sent as one text and cut apart again to
be updated: an approved siren request lost its intrusion warning. The thread's record keeps the parts; a change replaces
one part and renders the message again. `legacy` reads a record written before (0.12.141 and earlier) — once, when it
changes; a "For: …" heading recorded before 0.12.175 is laid out under UNTITLED.
"""
from __future__ import annotations

from datetime import date, datetime

from vesta_shared.message_format import CLOSED_STAGES, MARK_ICONS, STAGE_ICONS, TO, UNTITLED, shared_with
from vesta_shared.message_layout import (INCIDENT_TITLE, STATUS_BREAK, framed, incident_stage, parts as shape_parts, read_back,
                                         split_head, status_head, title_with, with_bottom)
from vesta_shared import status_words
from vesta_shared.messaging import Headed, like, split_message, telegram_message_chars, tg_len
from vesta_shared.timeutil import first_moment, moment_label

from . import status_story


def fit(text: str, limit: int | None = None) -> str:
    """One message's text at most `limit` (Telegram's units; the villa's message limit by default), cut between lines
    with "…" — for an edit, which cannot be split as a send is (Delivery), and every part of a layout."""
    limit = limit or telegram_message_chars()
    if tg_len(text) <= limit:
        return text
    head = split_message(text, limit - 2)[0]
    return like(text, head.rstrip() + "\n…")


#: The line a message recorded before 0.12.142 was cut at (its heading, its alert, its status): read by `legacy` only.
OLD_RULE = "\n-------\n"
#: A heading recorded before 0.12.175: "For: JM".
OLD_FOR = "For: "
PARTS = ("head", "lead", "body", "status", "mark")


def fill_time(text: str | None, now: datetime, zone: str) -> str:
    """"{time}" in a message's text, status or note: the villa's time at `now`, as every notice writes a moment
    (10/10/2026 15:04, timeutil.moment_label). ⚠️ THE ONE PLACE (architecture review round 3, 2026-10-19): posting, the
    thread's close and restate, and a taken-over message each replaced it by hand."""
    return (text or "").replace("{time}", moment_label(now, zone))

def head(title: str, to: str = "", word: str | None = None, lang: str | None = None, day: str | None = None,
         until: str | None = None, own=None) -> dict:
    """A message's heading as facts, never as text: its `title` ("#9-P2", "Approval request"), who it is for (`to`,
    its roles as message_format.audience_why writes them) and the roles of the chat it is in (`own`; None: not known) —
    its last line names the first when they are more than the second (message_format.shared_with) —, for an incident, its
    title's `word` ("new", "existing", "closed": the title reads "#9-P2, Existing") and the language its chat reads (`lang`, a code; none: English) — its bottom line is drawn in it
    (status_words; owner, 2026-10-23); `day`: an incident's own day (ISO, the day its card's strip shows), its Status
    moments written by it when drawn (`status_shown`). `until`: an open visit's moment it closes if nothing more is
    seen, as a moment is written ("07/11/2026 06:40"): its bottom line says it (stage_line).

    ⚠️ NO STATUS LINES IN A HEADING (architecture review 2026-12-14, item 2; owner, 2026-12-14: "do the recommended
    ones" — each chat shows one bottom line since 2026-12-07, so the per-chat lists can go). Every copy kept its chat's
    own list of steps (`history`) and everyone's (`story`), recomputed at every step, never shown on Telegram, and the
    tablet's card told the list of whichever chat was drawn last. The incident keeps ONE story (notice.Notices
    .story_lines), drawn for the tablet when its card is told (notice.Notices.everyone). A heading recorded with them
    is read by `head_of`, its lists left out.

    ⚠️ FACTS UNTIL DRAWN (architecture review, 2026-10-17): the heading was written as text, then read back — its stage
    word by a pattern, its title rewritten by another, its "To:" and history by splitting lines — so a wording change
    could quietly drop a card's ✅ or its "Closed". Only a record stored before 0.12.230 is read from text (`head_of`)."""
    h = {"title": (title or "").strip(), "to": (to or "").strip(), "word": word or None,
         **({"day": str(day)} if day else {}), **({"until": str(until)} if until else {}),
         **({"own": sorted(own)} if own is not None else {})}
    # English is said by no key: a heading recorded before (and every English one) stays exactly as it was
    return {**h, "lang": lang} if lang and status_words.lang_of(lang) != "en" else h


def head_of(h) -> dict | None:
    """A heading as facts: one written by `head`, or one recorded as text (before 0.12.230: "#9-P2 (existing)" / "To: …" /
    its history; before 0.12.175 "For: JM"). None for no heading.

    ⚠️ A HEADING RECORDED WITH ITS STATUS LINES (before 2026-12-14: `history`, `story`; a text one's "- …" lines) is read
    without them — the incident's story is the one list — and, when it kept no `day`, with the day of its first line,
    the day its moments were written by (`status_shown` read it there): an open alert's copy reads the same."""
    if isinstance(h, dict):
        day = h.get("day") or _day_of(h.get("story") or h.get("history"))
        return head(h.get("title") or "", h.get("to") or "", h.get("word"), h.get("lang"), day, h.get("until"), h.get("own"))
    lines = [x for x in (h or "").strip().split("\n") if x]
    if not lines:
        return None
    if lines[0].startswith(OLD_FOR):
        lines = [UNTITLED, TO + lines[0][len(OLD_FOR):]] + lines[1:]
    title, to, history = lines[0], (lines[1] if len(lines) > 1 else TO), lines[2:]
    to = to[len(TO):] if to.startswith(TO) else to.removeprefix(TO.strip()).strip()
    m = INCIDENT_TITLE.fullmatch(title)
    said = m and (f", {m.group(1)}" if m.group(1) else f" ({m.group(2)})" if m.group(2) else "")
    return head(title.removesuffix(said) if said else title, to, incident_stage(title) if said else None,
                day=_day_of(history) if m else None)


def _day_of(lines) -> str | None:
    """The day (ISO) of a recorded heading's first Status line (`_first_day`), None when none says one."""
    try:
        d = _first_day(lines)
    except ValueError:
        return None
    return d.isoformat() if d else None


def title_line(h: dict) -> str:
    """A heading's first line: "#9-P2, Existing", "Approval request"."""
    return title_with(h["title"], h.get("word"))


def head_text(h) -> str:
    """A heading as text: its title line, then "To: …"."""
    h = head_of(h)
    return "\n".join([title_line(h), f"{TO}{h['to']}".rstrip()]) if h else ""


def status_shown(h: dict | None, lines: list, lang: str | None = None, story=None) -> list[str]:
    """An incident's Status lines as every copy shows them, Telegram's bottom line and the tablet's card
    (kiosk_messages.of_parts): each moment its time alone on the alert's own day, "08/11 09:20" on another
    (status_words.moments). The day is the heading's (`day`, notice.Notices.day), else that of the first line of the
    incident's `story` (the lines the tablet tells). Any other message's lines as they are.

    ⚠️ AT READ, NEVER STORED (rules/agent-code.md "Format changes need migrations", owner 2026-11-07): the lines are kept
    as they were written, whole moments and all, so every alert already open, and every line the desk wrote in its own
    words in every language, reads the new way at its next redraw."""
    if not h or not h.get("word"):
        return status_story.texts(lines) if any(isinstance(x, dict) for x in lines) else lines
    try:
        day = date.fromisoformat(h["day"]) if h.get("day") else _first_day(story)
    except ValueError:
        day = None
    lang = lang or h.get("lang") or "en"           # `lang`: lines in another language than the copy's (its words in each)
    return status_story.texts(lines, day, lang)


def _first_day(lines) -> date | None:
    """The day of a heading's first line: kept as facts, its moment's; kept as text, its first whole moment's."""
    for x in lines or ():
        if isinstance(x, dict):
            if x.get("at"):
                try:
                    return datetime.fromisoformat(str(x["at"])).date()
                except ValueError:
                    continue
        else:
            return first_moment(lines)
    return None


#: An incident message's stage, as its title says it, shown again at the head of its bottom line (owner, 2026-10-11:
#: "clearly see if this message is a new alert, a follow-up, or a closure — no more follow-up expected"). Taken from the
#: title's word (notice.Notices), never decided twice: a copy retitled "Closed" shows ✅ at once. STAGE_ICONS,
#: STAGE_WORDS and MARK_ICONS (a person pressed Need help; closed, but VESTA could not check it) live in
#: vesta_shared.message_format, the one place of the messages' words.
def stage_line(h, status: str, mark: str | None = None) -> str:
    """The bottom line with its icon, when the message is about an incident: "⚠️ New alert", "⚙️ Reminder sent … to FM — …",
    "🆘 Need help pressed by …", "✅ Cleared in Home Assistant on …", "☑️ Done pressed by …. Note: VESTA cannot check
    this one; …". Any other message's status as it is."""
    h = head_of(h) or {}
    word = h.get("word")
    if not word:
        return status
    icon = MARK_ICONS.get(mark or "") if not (mark == "unchecked" and word not in CLOSED_STAGES) else None
    lang = h.get("lang") or "en"
    # ⚠️ AN OPEN VISIT SAYS UNTIL WHEN IT IS MONITORED (owner, 2026-11-07): "⚠️ New alert, monitoring until 06:40"
    if not status and h.get("until") and word not in CLOSED_STAGES:
        return f"{icon or STAGE_ICONS[word]} {status_words.monitoring(word, h['until'], lang)}"
    return f"{icon or STAGE_ICONS[word]} {status or status_words.stage_words(word, lang=lang)}"


def parts(body: str = "", status: str = "", head=None, lead: str = "", mark: str | None = None) -> dict:
    """A message as its parts (any may be empty); `head`: its heading as facts (`head`; a text one is read once:
    `head_of`); `mark`: what its status is beyond its stage (MARK_ICONS)."""
    return {"head": head_of(head) or "", "lead": lead or "", "body": body or "", "status": status or "", "mark": mark}


def body_shown(p: dict, h: dict | None) -> str:
    """The body as this copy shows it: the alert's own words in the language its heading is drawn in, when the copy
    holds them (`tr`: translation.Translations, owner 2026-10-23), else as written. ⚠️ ONLY IN ITS OWN LANGUAGE: a
    copy's parts handed to another chat (IncidentThread.sync) carry the first chat's `tr` — a German copy never shows
    the French words, whatever forgot to draw them again."""
    tr = p.get("tr")
    if isinstance(tr, dict) and isinstance(tr.get("body"), str) and h and tr.get("lang") == h.get("lang"):
        return tr["body"]
    return p.get("body") or ""


def bottom(p: dict, h: dict | None = None) -> str:
    """A message's ONE bottom line, as every copy's Telegram message shows it (owner, 2026-12-07): where it stands
    (stage_line). A problem closed "Not a problem" and still there says so on it (closed_already.ClosedAlready: "✅ Not a
    problem on … by Owner. Still there on …"), its repeats a line of the incident's story the tablet tells.

    ⚠️ NO "(to: FM)" IN THE CHAT IT IS TO (owner, 2026-12-31, #398: "irrelevant and redundant"): whom a copy is shared
    with is added by `render`, when it is (`shared`). The tablet's card keeps it: it lists every step, each to its own
    (kiosk_messages)."""
    h = head_of(p.get("head")) if h is None else h
    line = status_shown(h, [stage_line(h, (p.get("status") or "").strip(), p.get("mark"))])[0]
    return status_words.without_whom(line) if h and h.get("word") else line


def shared(h: dict | None) -> list[str]:
    """The roles a copy's last line names, by its heading (message_format.shared_with): none when it is its chat's alone."""
    return shared_with(h.get("to") or "", h.get("own")) if h else []


def _onto(text: Headed, status: str, limit: int) -> str:
    """A message already written whole, in the shape (its title is its first line, no heading kept apart), with `status`
    as its new last line: still in the shape, its recipients going on to the last line.

    ⚠️ THE ONE RULE FOR A WHOLE TEXT DRAWN AGAIN (review, 2027-01-02): a skill's text sent as it is, a report under which a
    button is pressed (press.from_telegram knows it by its bold title). Laid out as an answer, it lost its bold title and
    its quotes; whoever gives `render` a Headed text gets one back."""
    text = like(text, text.strip())
    if not status:
        return fit(text, limit)
    above, _, last = text.rpartition("\n")
    if text.foot and above:
        bare, status = status_words.moved_recipients(last, status)
        text = Headed(above + (f"\n{bare}" if bare else ""))
    return Headed(with_bottom(fit(text, max(limit - tg_len(status) - 1, 20)), status), True)


def render(p: dict, limit: int | None = None) -> str:
    """The text Telegram shows, in ONE message of `limit` characters (4,096; a photo's or a file's caption 1,024 — the
    message's own `limit` when it recorded one): the title, the lead and body, then its one bottom line with whom it is
    shared with (`bottom`, `shared`, message_layout.framed). A whole text in the shape keeps it (`_onto`). Without a
    heading (an answer to the person who asked): the text, an empty line — no quote sets the line apart there — then its
    bottom line. The bottom line and the title are kept whole; the middle is shortened when room is short (architecture review 15, 20).

    ⚠️ NEVER A NEGATIVE ROOM (architecture review 20): a heading and a status longer than the limit asked fit() for a
    negative size, which never returns — the agent would have stopped answering."""
    limit = int(limit or p.get("limit") or telegram_message_chars())
    h = head_of(p.get("head"))
    status = " ".join(x.strip() for x in fit(bottom(p, h), max(limit // 4, 40)).split("\n") if x.strip())
    middle = "\n".join(x.strip() for x in (p.get("lead"), body_shown(p, h)) if x and x.strip())
    if not h:
        whole = body_shown(p, h)
        if isinstance(whole, Headed) and not (p.get("lead") or "").strip():
            return _onto(whole, status, limit)
        tail = f"\n\n{status}" if status else ""
        return fit(middle, max(limit - tg_len(tail), 20)) + tail if middle else status

    status = status_words.with_recipients(status, shared(h), h.get("lang") or "en")

    def card(mid: str) -> str:
        return framed(h["title"], h["to"], mid, status, h.get("word"))
    room = max(limit - tg_len(card("")) - 1, 20)
    return card(fit(middle, room) if middle else "")


def step_said(stage: str | None, roles, at: datetime, status: str, status_in: dict | None = None,
              incident: int | None = None) -> dict:
    """What a copy's bottom line was drawn from, kept as its `said` so the copy another chat gets of it is drawn again
    in that chat's language (notice.Notices.restatus): the step, to whom, when, the skill's words (and their other
    languages), and whose incident (a step to no role says what its priority does: "(to: digest)"). ⚠️ ONE SHAPE
    (architecture review, 2026-10-30): five writers spelled it, and Poster's had no incident — a step to no role, redrawn
    in another chat, read "(to: nobody)" where the villa's own message taken over read "(to: digest)"."""
    return {"stage": stage, "roles": sorted(roles), "at": at.isoformat(), "status": status,
            **({"status_in": status_in} if status_in else {}), **({"incident": int(incident)} if incident is not None else {})}


def note_said(note: str, note_in: dict, now: datetime, zone: str) -> dict:
    """What a note (a close, a restatement) was drawn from: the note and its other languages, its time filled in — no
    step, so no time of its own on a redraw (notice.Notices.restatus)."""
    return {"stage": None, "status": fill_time(note, now, zone),
            "status_in": {k: fill_time(v, now, zone) for k, v in note_in.items()}}


def changed(p: dict, *, status: str | None = None, body: str | None = None, mark: str | None = None) -> dict:
    """The same message with a new status and/or body; its head and lead kept. A new status brings its own `mark`
    (none: the stage's icon) — a "Need help" status replaced by "Done pressed …" is no longer 🆘."""
    # a new status is no longer the step it was drawn from (`said`: notice.Notices.restatus redraws a step's line in
    # each chat's language; a replaced one is the new words, as they are)
    # a new body is no longer the words translated (`tr`): it is shown as written until it is translated again
    kept = {k: v for k, v in p.items() if not (status is not None and k == "said") and not (body is not None and k == "tr")}
    return {**parts(), **kept, **({"status": status, "mark": mark} if status is not None else {}),
            **({"body": body} if body is not None else {})}


def legacy(text: str) -> dict:
    """The parts of a message recorded as text only: in the one shape (its title and "To:" its head, its last "Status:"
    block its status), or cut at "-------" lines (before 0.12.142: its head when it starts with "For: ", its status when
    it has three parts). Read once, when that message changes; never for a message sent since."""
    text = like(text, (text or "").rstrip())
    if shape_parts(text):
        title, _, rest = text.partition("\n")
        if not rest.startswith(TO.strip()):              # its title alone (2027-01-02), or saying whom (2026-12-08)
            title, whom, body, status = read_back(text)
            return parts(body="\n".join(body), status="\n".join(status), head=f"{title}\n{TO}{whom}")
        to, _, rest = rest.partition("\n")
        probe = STATUS_BREAK + rest
        at = probe.rfind(status_head())
        body, notes = (probe[:at], probe[at + len(status_head()):]) if at >= 0 else (rest, "")
        blocks = [x for x in notes.split("\n\n") if x.strip()]
        history = blocks[0] if blocks and blocks[0].startswith("- ") else ""
        status = blocks[-1] if blocks and blocks[-1] != history else ""
        return parts(body=body.strip("\n"), status=status, head="\n".join(x for x in (title, to, history) if x))
    pieces = text.split(OLD_RULE)
    head = pieces.pop(0) if len(pieces) > 1 and pieces[0].startswith(OLD_FOR) else ""
    status = pieces.pop() if len(pieces) > 1 else ""
    return parts(body=OLD_RULE.join(pieces), status=status, head=head)


def text_of(record: dict) -> str:
    """A thread record's text, to show as it is again: known as a message in the shape (Headed), which a store keeps as
    plain text. One whose first line says it itself is as kept; any other is drawn again from its parts."""
    text, p = record.get("text") or "", record.get("parts")
    first = text.split("\n", 1)[0]
    if INCIDENT_TITLE.fullmatch(first) or split_head(first) or not isinstance(p, dict) or not p.get("head"):
        return text
    return render(p)


def of(record: dict) -> dict:
    """A thread record's parts (its own, or read from its text when it predates them)."""
    return {**parts(), **record["parts"]} if isinstance(record.get("parts"), dict) else legacy(record.get("text") or "")
