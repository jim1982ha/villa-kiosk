"""The villa's own Telegram messages — a doorbell's photo, a camera's, the curfew's — in the language each chat reads.

    🔔 Visitor at Parking Doorbell, Owner & FM ← the villa's automation sends it at once, in English, in the VESTA layout
                                                (its own Telegram send: nothing waits on the agent)
    Someone is at the door.
    ⚠️ New alert                              ← its one bottom line (a message sent before 2026-12-07: under "Status:")
                                             ← then fires vesta_message with the same words, in the same run
    🔔 Pengunjung di Bel Pintu Parkir         ← the agent draws that message again in the chat's language (People),
    …                                           from the translations kept (translation.Translations.lines), or once the
                                                AI has given them; any failure leaves the English

⚠️ NEVER BLOCK, ALWAYS FALL BACK (owner, 2026-10-24: "the villa keeps sending English instantly, and the Agent then
rewrites the message in the group's language. If the Agent is down, the English one stays"). The event only follows a
send that already happened; an alert of a VESTA rule (vesta_critical_event) is taken over by its incident instead
(outcome.Outcome.adopt_ha), so a message the agent already owns is left alone.

The event's data:
    message     the message as the villa sent it (its layout's text; tags and escapes are read through)
    buttons     the message's own buttons, as telegram_bot writes them ([["🔓 Unlock Gate", "/unlock_gate"]]) — kept by
                the edit, which would otherwise remove them
    messages    [{chat_id, message_id}] — a rewrite (edit_caption) sends nothing new; without it, the messages this run
                sent (telegram_sent, same context)

⚠️ THE LATEST WORDS WIN: the doorbell says "New alert", then "Opened at 09:03:27" when the gate opens. A translation of
the first that arrives after the second is never drawn over it.

⚠️ WHAT IS OVER STAYS STRUCK (owner, 2026-11-09: a doorbell opened or not answered, struck "the same way it is struck
for other notifications where they are closed"): the villa strikes its text (vesta_message.jinja's vm_struck: <s>);
drawn again, it is struck the same (over).
"""
from __future__ import annotations

import asyncio
import html
import itertools
import logging
import re

from vesta_shared.message_format import (OVER_WORD, TO, bottom_at, document, split_head, status_head, title_with,
                                         with_bottom)

log = logging.getLogger("vesta.villa_messages")

#: How long the villa's telegram_sent may trail its vesta_message (one run: the message first; a margin)
SENT_WAIT_S = (0.5, 1.0, 2.0)


def keyboard(buttons) -> dict | None:
    """telegram_bot's inline keyboard ([[label, command], …] per row, or one row) as Telegram's reply_markup."""
    if not isinstance(buttons, list) or not buttons:
        return None
    rows = buttons if all(isinstance(r, list) and r and isinstance(r[0], list) for r in buttons) else [buttons]
    out = []
    for row in rows:
        keys = [{"text": str(b[0]), "callback_data": str(b[1])} for b in row
                if isinstance(b, list) and len(b) == 2 and all(isinstance(x, str) for x in b)]
        if keys:
            out.append(keys)
    return {"inline_keyboard": out} if out else None


#: How many villa messages the agent remembers the latest words of (each kept until its last redraw is done)
KEPT = 500


class VillaMessages:
    """⚠️ ONE MESSAGE, ONE QUEUE (review K, 0.12.345): a redraw of the doorbell's first words that Telegram took slowly
    landed after its "Opened at …" and put back "New alert" and the Unlock button. Each message's redraws now wait for
    each other (one lock per message), and whether these are still its newest words is asked inside that lock, just
    before the edit; the chat's language is read there too (a chat switched meanwhile gets its new one)."""

    def __init__(self, state, translations, lang, edit, names=lambda: ()):
        self.state = state
        self.translations = translations      # translation.Translations: what is kept, what is asked
        self.lang = lang                      # chat → the language it reads (notice.Notices.lang)
        self.edit = edit                      # async (chat, message id, text, keyboard) → bool (delivery.Delivery.edit)
        self.names = names                    # the villa's device and room names (translation.villa_names): values
        self._latest: dict[tuple[int, int], int] = {}
        self._locks: dict[tuple[int, int], asyncio.Lock] = {}
        self._n = itertools.count(1)

    async def on_message(self, data: dict, context: str | None) -> int:
        """One vesta_message: each of its messages drawn in its chat's language. Returns how many were drawn."""
        found = self._messages(data)
        if not found and context:
            found = self.state.ha_sent(context)
            for wait in SENT_WAIT_S:
                if found:
                    break
                await asyncio.sleep(wait)
                found = self.state.ha_sent(context)
        n = 0
        for chat, mid in found:
            if self.state.is_own_message(chat, mid) or self.lang(chat) == "en":
                continue                      # an incident's message (its card says it), or a chat reading English
            token = next(self._n)
            self._latest[(chat, mid)] = token
            while len(self._latest) > KEPT:   # the oldest messages go: theirs are long drawn
                old = next(iter(self._latest))
                self._latest.pop(old, None)
                self._locks.pop(old, None)
            n += await self._draw(chat, mid, data, token)
        return n

    @staticmethod
    def _messages(data: dict) -> list[tuple[int, int]]:
        out = []
        for m in data.get("messages") or []:
            try:
                out.append((int(m["chat_id"]), int(m["message_id"])))
            except (KeyError, TypeError, ValueError):
                continue
        return out

    async def _draw(self, chat: int, mid: int, data: dict, token: int) -> int:
        key = (chat, mid)
        async with self._locks.setdefault(key, asyncio.Lock()):
            if self._latest.get(key) != token:
                return 0                      # newer words came meanwhile: they are drawn, never these
            if self.state.is_own_message(chat, mid):
                return 0                      # taken over by an incident meanwhile: its card says it
            lang = self.lang(chat)            # read now: a chat switched meanwhile reads its new language
            if lang == "en":
                return 0
            title, to, body, status = shape(data.get("message"))
            if not title:
                return 0
            # "(closed)" is VESTA's word, never translated: the title is translated without it, then said again
            done = title_with("", OVER_WORD)
            ended = over(data.get("message")) and title.endswith(done)
            title = title[:-len(done)] if ended else title
            lines = [title] + body + status
            shown, want = self.translations.lines(lang, lines, self.names())
            if want:
                # asked once (a line that failed rests, phrases.py): drawn again when known, in the language read then
                self.translations.then(want, lambda: self._draw(chat, mid, data, token))
            if shown == lines:
                return 0                      # nothing in this language yet: the villa's English stays
            mid_lines, said = shown[1:1 + len(body)], shown[1 + len(body):]
            # its one bottom line, the latest, as the agent's own (message_format.with_bottom; owner, 2026-12-07)
            page = with_bottom(document(shown[0], to or None, [(None, ["\n".join(mid_lines)])],
                                        OVER_WORD if ended else None), said[-1] if said else "")
            try:
                ok = await self.edit(chat, mid, page, keyboard(data.get("buttons")), struck=over(data.get("message")))
            except Exception:  # noqa: BLE001 — the villa's English stays
                log.exception("The villa's message %s in chat %s could not be drawn in %s", mid, chat, lang)
                return 0
            return 1 if ok else 0


def over(message) -> bool:
    """Whether the villa wrote its message as over: its text struck (vesta_message.jinja's vm_struck)."""
    return "<s>" in str(message or "")


def shape(message) -> tuple[str, str, list[str], list[str]]:
    """A villa message in the VESTA layout as (title, its "To:" value, its text's lines, its bottom line — every line under
    "Status:" in a message written before 2026-12-07); ("", …) for a message not in that shape (left as it is)."""
    text = html.unescape(re.sub(r"<[^>]*>", "", str(message or ""))).strip()
    title, _, rest = text.partition("\n")
    head = split_head(title)
    if head is not None:                     # its title says whom (message_format.head_line, 2026-12-08)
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
