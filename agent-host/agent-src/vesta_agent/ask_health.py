"""What stops a question asked in VESTA from being heard, answered or said aloud, known BEFORE someone asks.

⚠️ THE BUTTON SAYS IT, NOT THE THIRD TRY (owner, 2026-12-04: "condition the appearance of the Ask VESTA button based on
the availability of the end-to-end service … Whisper / Piper apps are not available or any other issue … and update it
when the service becomes available again"). With the villa's speech-to-text stopped, its voice stopped and Anthropic
refusing the key, hold to talk looked ready, and the person learned otherwise one failed question at a time.

Three links, each said only when it is KNOWN broken (a read that fails says nothing new: what was known stays):
  heard     the speech-to-text of the villa's voice settings (its preferred voice pipeline) reads "unavailable", or the
            villa's system no longer has it. Whisper asked directly (transcriber.py) is that same app.
  answered  what the AI link knows (ai_link.py: every run of the AI and its own look at Anthropic).
  aloud     the text-to-speech of the villa's voice settings, read the same way as the speech-to-text.
Voice settings that name no speech-to-text or no text-to-speech are a villa without one, not an outage: nothing said.

What is found goes to the Kiosk with the heartbeat (agent-contract.json `heartbeat.fields.ask`): sentences a person
reads, an empty list when all three work. The Kiosk draws them on its "Ask VESTA" button.
"""
from __future__ import annotations

import asyncio
import logging
from typing import Awaitable, Callable

from .api_errors import cause
from vesta_shared import timeutil

log = logging.getLogger("vesta")

#: How often the links are looked at (seconds).
LOOK_S = 60

NOT_HEARD = "VESTA cannot hear a spoken question: the villa's speech-to-text is not running."
NOT_ALOUD = "VESTA cannot answer aloud: the villa's voice is not running. Its answers come as text."


def not_answered(problem: str) -> str:
    return f"VESTA cannot answer: {cause(problem)}."


def voice_links(reader) -> dict[str, bool]:
    """{"heard": works?, "aloud": works?} for the links the villa's voice settings name, read from the villa's system
    now; a link they do not name is left out. Raises what the read raises."""
    pipeline = reader.voice_pipeline() or {}
    named = {link: str(pipeline.get(field) or "") for link, field in (("heard", "stt_engine"), ("aloud", "tts_engine"))}
    # an engine named as an entity of the villa's system ("stt.x", "tts.x"); any other name cannot be read: left out
    named = {link: e for link, e in named.items() if e.startswith(("stt.", "tts."))}
    if not named:
        return {}
    states = reader.states(sorted(named.values()))
    return {link: (states.get(e) or {}).get("state") not in (None, "unavailable") for link, e in named.items()}


class AskHealth:
    def __init__(self, reader, link):
        self.reader, self.link = reader, link   # link: ai_link.AiLink, the one memory of whether the AI answers
        #: what the Kiosk is told: None before the first look, then the sentences ([] when everything works)
        self.said: list[str] | None = None
        self._voice: dict[str, bool] = {}      # the voice links as last known
        self._engines: dict[str, bool] = {}    # the voice settings' engines as last READ (a change is news)

    def spoken(self, heard: bool) -> None:
        """A spoken question was written out (`heard`), or every way of writing it out failed (the service down, not
        the person unclear). ⚠️ WHAT WAS LAST SEEN WINS (architecture review, 2026-12-05): the question is heard by
        Whisper asked directly first (transcriber.py), the look below reads the voice settings' speech-to-text; the
        latest of the two is what the button says, so a real question always corrects the look."""
        self._voice["heard"] = heard

    def look(self) -> list[dict]:
        """The links read now (blocking: the villa's system, and Anthropic when it is due): each broken one as
        {"link": heard | answered | aloud, "say": its sentence} (agent-contract.json heartbeat.fields.ask: the Kiosk
        marks its talk button and its typed Ask by the part, architecture review 2026-12-05)."""
        ai = self.link.look()
        try:
            read = voice_links(self.reader)
            # an engine is news only when its reading changed (or a link appears/goes): a spoken question since stays
            for link in set(read) | set(self._engines):
                if read.get(link) != self._engines.get(link):
                    if link in read:
                        self._voice[link] = read[link]
                    else:
                        self._voice.pop(link, None)
            self._engines = read
        except Exception as e:  # noqa: BLE001 — the villa's system not read now: what was known stays
            log.debug("Ask VESTA's voice links not read (%s)", type(e).__name__)
        return ([{"link": "answered", "say": not_answered(ai)}] if ai else []) \
            + ([{"link": "heard", "say": NOT_HEARD}] if self._voice.get("heard") is False else []) \
            + ([{"link": "aloud", "say": NOT_ALOUD}] if self._voice.get("aloud") is False else [])

    async def watch(self, stop: asyncio.Event, changed: Callable[[], Awaitable[None]], every: float = LOOK_S,
                    ai_changed: Callable[[str | None, str | None], Awaitable[None]] | None = None) -> None:
        """Look every `every` seconds until `stop`; `changed()` when what is said differs from the look before, and
        `ai_changed(was, now)` when the AI's lasting problem did (the owner's Telegram, ai_outage.AiOutage.changed)."""
        was = self.link.problem
        while not stop.is_set():
            try:
                found = await asyncio.to_thread(self.look)
                now = self.link.problem
                if now != was and ai_changed is not None:
                    await ai_changed(was, now)
                was = now
                if found != self.said:
                    self.said = found
                    log.info("Ask VESTA: %s", "; ".join(f["say"] for f in found) if found else "every link works")
                    await changed()
            except Exception:  # noqa: BLE001 — a look that fails is the next look's
                log.exception("Ask VESTA's links could not be looked at")
            try:
                await asyncio.wait_for(stop.wait(), timeout=timeutil.until_round(every))
            except asyncio.TimeoutError:
                pass
