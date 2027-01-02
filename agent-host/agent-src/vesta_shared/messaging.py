"""Chat message helpers shared by the skills.

Telegram caps a message at 4,096 characters. Long content is split on
paragraph boundaries; a report longer than two messages is sent as its HTML
page, attached, instead (the reports skill decides).
"""

from __future__ import annotations

import re

from .limits import limit


def telegram_message_chars() -> int:
    """The longest message the agent sends in one piece (Telegram's own maximum is 4,096)."""
    return limit("telegram.message_chars", 4096, unit="characters", group="text", lo=500, hi=4096,
                 says="Maximum length of a Telegram message (Telegram maximum: 4,096).",
                 reached="Longer messages are divided; edited messages are shortened.",
                 told="person")


def telegram_caption_chars() -> int:
    """A photo's or a file's caption (Telegram takes 1,024)."""
    return limit("telegram.caption_chars", 1000, unit="characters", group="text", lo=200, hi=1024,
                 says="Maximum length of text sent with a photo or file (Telegram maximum: 1,024).",
                 reached="Remaining text is sent as a separate message.", told="person")


#: The values when a script starts — a skill script reads them once; the engine calls the functions at each use
TELEGRAM_LIMIT = telegram_message_chars()

#: The ONE title of every message about the siren — "the siren cannot be requested" (outcome), "Siren switched off"
#: (app) — above "To:" in the one layout (architecture review round 3, 2026-10-19: "Siren request" and "Siren").
SIREN_TITLE = "Siren"
#: A photo's or a file's caption: Telegram takes 1,024, kept under it — ONE number for the agent that sends and edits it
#: and for a skill that writes one (reports' investigation summary; architecture review 32: 1,000 and 1,024 by hand)
TELEGRAM_CAPTION = telegram_caption_chars()


def no_code(s: str) -> str:
    """No rule code in what a person reads ("[PM-02] Pump ..." -> "Pump ..."). One copy: the nightly
    check, the report facts and the problems list each had their own until 0.12.27."""
    return re.sub(r"^\s*\[[^\]]{2,80}\]\s*", "", s or "").strip()


def problem_title_chars() -> int:
    """THE longest name of a problem, on every surface (architecture review P, 2026-10-27: eight settings cut the same
    title — the Kiosk fault's, the task's, the alert's, the morning message's, the chat's — each its own way)."""
    return limit("problems.title_chars", 160, unit="characters", group="text", lo=40, hi=1000,
                 says="Maximum length of a problem title in VESTA, messages and reports.",
                 reached="Excess text is removed; the occurrence count is retained.", told="")


#: How long a problem had lasted, before its action in an alert's first line (the villa's vesta_title.jinja)
_LASTED = re.compile(r" (?:for \d+(?:s|min|h|d)(?: \d+(?:min|h))?|since \d\d:\d\d)(?=: )")


def headline(s: str) -> str:
    """What a person reads as the name of a problem: the first line of its text, with no rule code (no_code) and no
    leading emoji or symbol (the 🚨 of an alert). An alert's text has several lines (what tripped, its limit, held);
    only the first names it, without how long it had lasted ("Entrance unlocked for 10min: lock it" is "Entrance
    unlocked: lock it"): a repeat of the alert says a longer time, and it is the same problem."""
    s = (s or "").strip().splitlines()[0] if (s or "").strip() else ""
    s = _LASTED.sub("", s)
    s = re.sub(r"^[^\w(\"'\[]+", "", s)          # 🚨 before the rule code, or alone
    return re.sub(r"^[^\w(\"']+", "", no_code(s)).strip()


#: A web page cited in an investigation's text: "[2]" (its place in the page's sources).
CITE = re.compile(r"\[(\d{1,2})\]")


def uncited(text: str) -> str:
    """`text` without its "[n]" references, for where there is no page to follow them to: the investigation's chat
    message and the Kiosk fault offered from it (architecture review 4, 2026-10-13: the fault's note kept "[2]")."""
    return " ".join(re.sub(r"\s*" + CITE.pattern, "", text or "").split())


#: What `no_platform_name` never touches: a code block or span, a link — said or written as code, a name is exact.
_KEPT = r"```.*?```|`[^`\n]*`|(?:https?://|www\.)[^\s<>\"'`)\]]+"
#: The platform's name: "Home Assistant" (any case), or "HA" alone as a word — never inside another (HACS, ha_get_history,
#: HA_TOKEN, HA-MCP); with the word before it that it replaces ("the", "your" …) and its possessive.
_NAMED = (r"(?P<det>\b(?i:the|your|this|its|their|our|my|a|an)\s+)?"
          r"(?P<name>(?i:\bHome\s+Assistant\b)|(?<![\w./-])HA(?![\w/-]))(?P<poss>['’]s\b)?")
_PLATFORM = re.compile(f"(?P<kept>{_KEPT})|{_NAMED}", re.S)
#: Where a sentence starts: the text's start, after . ! ? and a space, or a line's start (a list's dash kept).
_STARTS = re.compile(r"(?:\A|[.!?]\s+|\n[ \t]*(?:[-*•][ \t]+)?)\Z")


def no_platform_name(text: str) -> str:
    """`text` without the platform's name, for what the AI writes to a person (owner, 2026-10-15: "never mention Home
    Assistant": say "the villa's system"). Told so in its instructions, the AI still wrote "The investigate skill will
    trace through Home Assistant's history and logs" to a chat — the engine delivers the rule, the model's choice does
    not (owner rule "don't rely on the model choosing").

    "Home Assistant's history" → "the villa's history"; "Home Assistant" / "in HA" → "the villa's system"; the word
    before it that it replaces goes with it ("your Home Assistant" → "the villa's system"); capital at a sentence's
    start. Code (`…`, ```…```) and links stay as written."""
    def said(m: re.Match) -> str:
        if m["kept"]:
            return m["kept"]
        words = "the villa's" if m["poss"] else "the villa's system"
        det = m["det"] or ""
        if (det[:1].isupper()) or (not det and _STARTS.search(m.string, 0, m.start())):
            words = words[0].upper() + words[1:]
        return words
    return _PLATFORM.sub(said, text or "")


#: A space (plain, no-break or narrow no-break) before : ; ! or ? that ends a word: French typography's, written by
#: the AI and by the French words of a card's Status ("(à : FM)", "Toujours ouvert :").
_SPACED = re.compile(f"(?P<kept>{_KEPT})|(?<=\\S)[   ]+(?=[:;!?](?:\\s|$|[\"'»)\\]]))", re.S)


class Headed(str):
    """A text in the shape: its first line is its title, whatever it says; `foot`: its last line is its bottom line.

    ⚠️ KNOWN, NEVER GUESSED (owner, 2027-01-02): a message was told from an AI's answer by the roles in its first line;
    without them "Daily report, 02/01/2027" is any sentence. Who writes a message in the shape says so, and every step
    on its way to Telegram keeps it (`like`). An alert's first line is still known by itself (message_layout.INCIDENT_TITLE), and so is
    one sent before (message_layout.split_head)."""
    foot = False

    def __new__(cls, text: str, foot: bool = False):
        it = super().__new__(cls, text)
        it.foot = foot
        return it

    def __getitem__(self, at):
        """Its start, still headed (a text cut at Telegram's limit); any other piece is plain text."""
        got = super().__getitem__(at)
        return Headed(got, self.foot and len(got) == len(self)) if isinstance(at, slice) and not at.start else got


def like(text: str, new: str) -> str:
    """`new`, the text `text` became (cut, its Markdown removed): still in the shape when `text` was (`Headed`)."""
    return Headed(new, text.foot) if isinstance(text, Headed) else new


def tight_punctuation(text: str) -> str:
    """`text` with no space before a colon, a semicolon, "!" or "?": "(à: FM)", "Toujours ouvert:", in every language.

    ⚠️ ONE STYLE FOR EVERY CHAT (owner, 2026-10-23: "remove the redundant space character before the ':', so it
    should look like 'à: JM' or 'To: JM'… fix it consistently everywhere"): French writes a space there, so the French
    Status lines, the desk's French words and whatever the AI wrote in French had one, the English none. Applied where
    every message reaches Telegram (telegram.layout, Telegram.edit), so the AI's words, a skill's and the engine's all
    read the same. Code, links and a time like 14:38 stay as they are; "« » " quotes keep their spaces."""
    return like(text, _SPACED.sub(lambda m: m["kept"] or "", text or ""))


def no_platform_name_in(notes, keep: tuple[str, ...] = ()):
    """`no_platform_name` on every text of the AI's notes for a page (a dict of texts, lists and dicts), the fields
    `keep` left as written (an investigation's `sources`: a web page's own title is quoted, not said). A page reads as a
    message does: no space before ":" either (tight_punctuation; owner, 2026-10-23)."""
    if isinstance(notes, str):
        return tight_punctuation(no_platform_name(notes))
    if isinstance(notes, list):
        return [no_platform_name_in(x) for x in notes]
    if isinstance(notes, dict):
        return {k: v if k in keep else no_platform_name_in(v) for k, v in notes.items()}
    return notes


def tg_len(text: str) -> int:
    """A text's length as Telegram counts it: UTF-16 units (an emoji is two)."""
    return len(text.encode("utf-16-le")) // 2


def split_message(text: str, limit: int | None = None) -> list[str]:
    """`text` in parts Telegram takes (at most `limit` of its units each), IN ORDER, cut between paragraphs, else
    between lines, else — a single line longer than a message — inside it.

    ⚠️ IN ORDER (architecture review 15, 2026-10-10): a paragraph longer than a message (a long list with no blank
    line) was sent before the text above it, cut in the middle of a line — the list arrived first, its introduction
    second."""
    limit = limit or telegram_message_chars()
    if tg_len(text) <= limit:
        return [text]
    pieces: list[str] = []                       # the smallest units, in order, each with what joins it to the next
    for para in text.split("\n\n"):
        lines = para.split("\n")
        for i, line in enumerate(lines):
            while tg_len(line) > limit:          # one line longer than a message: cut inside it
                cut = limit
                while tg_len(line[:cut]) > limit:
                    cut -= 1
                pieces.append(line[:cut] + "\n")
                line = line[cut:]
            pieces.append(line + ("\n" if i < len(lines) - 1 else "\n\n"))
    parts, cur = [], ""
    for p in pieces:
        if cur and tg_len((cur + p).rstrip()) > limit:
            parts.append(cur.rstrip())
            cur = ""
        cur += p
    if cur.strip():
        parts.append(cur.rstrip())
    # the first part keeps the title, the last one the message's bottom line: whole in no part, so a part is read as text
    return [Headed(parts[0])] + parts[1:] if isinstance(text, Headed) and parts else parts


def fmt_money(amount: float, currency: str) -> str:
    if currency == "IDR":
        return f"{amount:,.0f} IDR"
    return f"{amount:,.2f} {currency}"



# ------------------------------------------------------------------ an incident's message
# ⚠️ ONE LAYOUT FOR EVERY MESSAGE ABOUT AN INCIDENT (owner, 2026-10-09). Each chat shows only an incident's
# LATEST message — the engine deletes the earlier ones when a new one lands (outcome.py) — so every message
# must stand on its own: its number, where it stands now, and the original alert. The number was written five
# ways ("Incident #9.", "Reminder, incident #9:", "on incident #9:", "#9", none at all on Home Assistant's own
# message), and a reminder repeated half of the alert.

def incident_tag(iid: int | str, priority: str | None = None) -> str:
    """How an alert is named in every chat, report, notice and on the VESTA Kiosk: "#10-P2" — or "#10" when its priority
    is not known (an alert that does not exist) — in the agreement's one form (agent-contract.json ticket.alertLabel).
    ⚠️ ONE NAME (owner, 2026-10-12: "#23-P2" in the title, "Incident #23" elsewhere; 2026-10-28: "total consistency
    between Telegram and the Kiosk and in all reports or notifications or alerts"): the title, a replaced copy's
    pointer, the digest, the concierge and the Kiosk's ticket all write it here (or the Kiosk from the same form)."""
    from . import agreement
    from .result import priority as known
    priority = known(priority)                                    # a severity of another shape is never written
    t = agreement.section("ticket")
    form = (t.get("alertLabel") if priority else t.get("alertLabelNoPriority")) or ("#{number}-{priority}" if priority
                                                                                   else "#{number}")
    return str(form).replace("{number}", str(iid)).replace("{priority}", str(priority or ""))


def incident_message(status: str, details: str = "") -> str:
    """The text of a notice about an incident written by a skill edited before 0.12.142, which still joins its alert
    (`details`) and where it stands (`status`). Since then a skill gives the status apart (vesta_shared.result.message
    status=) and the engine lays the parts out (vesta_agent/layout.py, the one layout). Kept so such a skill still runs:
    its status is a paragraph of its alert — no "-------" line, which was a second layout (owner, 2026-10-12)."""
    body, status = (details or "").strip(), status.strip()
    return f"{body}\n\n{status}" if body and status else body or status
