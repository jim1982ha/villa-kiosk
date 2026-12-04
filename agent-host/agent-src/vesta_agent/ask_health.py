"""What stops a question asked in the VESTA UI from being heard, answered or said aloud, known BEFORE someone asks.

⚠️ THE BUTTON SAYS IT, NOT THE THIRD TRY (owner, 2026-12-04: "condition the appearance of the Ask VESTA button based on
the availability of the end-to-end service … Whisper / Piper apps are not available or any other issue … and update it
when the service becomes available again"). With the villa's speech-to-text stopped, its voice stopped and Anthropic
refusing the key, hold to talk looked ready, and the person learned otherwise one failed question at a time.

Three links, each said only when it is KNOWN broken (a read that fails says nothing new: what was known stays):
  heard     the speech-to-text of the villa's voice settings (its preferred voice pipeline) reads "unavailable", or the
            villa's system no longer has it. Whisper asked directly (transcriber.py) is that same app.
  answered  Anthropic refuses the key or cannot be reached (`probe`: its list of models, read with the key, no token
            spent), or the last turn ended on no credit (told by `turn`; only a turn that worked takes that away).
  aloud     the text-to-speech of the villa's voice settings, read the same way as the speech-to-text.
Voice settings that name no speech-to-text or no text-to-speech are a villa without one, not an outage: nothing said.

What is found goes to the Kiosk with the heartbeat (agent-contract.json `heartbeat.fields.ask`): sentences a person
reads, an empty list when all three work. The Kiosk draws them on its "Ask VESTA" button.
"""
from __future__ import annotations

import asyncio
import logging
import time
import urllib.error
import urllib.request
from typing import Awaitable, Callable

from .api_errors import CREDIT, KEY, OFFLINE, cause

log = logging.getLogger("vesta")

MODELS = "https://api.anthropic.com/v1/models"
#: How often the links are looked at (seconds), and how often Anthropic is asked again while it answers.
LOOK_S = 60
PROBE_OK_S = 30 * 60
#: A turn's problems that last until something changes them (a busy or rate-limited minute is not an outage).
LASTING = (CREDIT, KEY, OFFLINE)

NOT_HEARD = "VESTA cannot hear a spoken question: the villa's speech-to-text is not running."
NOT_ALOUD = "VESTA cannot answer aloud: the villa's voice is not running. Its answers come as text."


def not_answered(problem: str) -> str:
    return f"VESTA cannot answer: {cause(problem)}."


def probe(key: str, url: str = MODELS, timeout: float = 10) -> str | None:
    """Anthropic asked for its models with `key`: KEY (refused), OFFLINE (not reached), or None (it answers; any other
    answer is not known to stop a question). Never the key, never the answer's body."""
    if not key:
        return KEY
    req = urllib.request.Request(url, headers={"x-api-key": key, "anthropic-version": "2023-06-01"})
    try:
        with urllib.request.urlopen(req, timeout=timeout):  # noqa: S310 — a fixed https address
            return None
    except urllib.error.HTTPError as e:
        return KEY if e.code in (401, 403) else None
    except OSError:
        return OFFLINE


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
    def __init__(self, reader, key: str, *, probe_ai: Callable[[str], str | None] = probe,
                 clock: Callable[[], float] = time.monotonic):
        self.reader, self.key, self.probe_ai, self.clock = reader, key, probe_ai, clock
        #: what the Kiosk is told: None before the first look, then the sentences ([] when everything works)
        self.said: list[str] | None = None
        self._ai: str | None = None            # the lasting problem with the AI, as last known
        self._probed: float | None = None      # when Anthropic last answered a probe
        self._voice: dict[str, bool] = {}      # the voice links as last read

    def turn(self, problem: str | None) -> None:
        """A turn of the AI ended: on `problem`, or well (None). A turn that worked proves every lasting problem over."""
        if problem is None:
            self._ai, self._probed = None, self.clock()
        elif problem in LASTING:
            self._ai = problem

    def look(self) -> list[str]:
        """The links read now (blocking: the villa's system, and Anthropic when it is due): the sentences."""
        due = self._ai is not None or self._probed is None or self.clock() - self._probed >= PROBE_OK_S
        if due and self._ai != CREDIT:         # its list of models answers with no credit too: only a turn tells
            found = self.probe_ai(self.key)
            self._ai = found
            if found is None:
                self._probed = self.clock()
        try:
            self._voice = voice_links(self.reader)
        except Exception as e:  # noqa: BLE001 — the villa's system not read now: what was known stays
            log.debug("Ask VESTA's voice links not read (%s)", type(e).__name__)
        return ([not_answered(self._ai)] if self._ai else []) \
            + ([NOT_HEARD] if self._voice.get("heard") is False else []) \
            + ([NOT_ALOUD] if self._voice.get("aloud") is False else [])

    async def watch(self, stop: asyncio.Event, changed: Callable[[], Awaitable[None]], every: float = LOOK_S) -> None:
        """Look every `every` seconds until `stop`; `changed()` when what is said differs from the look before."""
        while not stop.is_set():
            try:
                found = await asyncio.to_thread(self.look)
                if found != self.said:
                    self.said = found
                    log.info("Ask VESTA: %s", "; ".join(found) if found else "every link works")
                    await changed()
            except Exception:  # noqa: BLE001 — a look that fails is the next look's
                log.exception("Ask VESTA's links could not be looked at")
            try:
                await asyncio.wait_for(stop.wait(), timeout=every)
            except asyncio.TimeoutError:
                pass
