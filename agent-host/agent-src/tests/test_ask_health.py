"""What stops a question asked in the VESTA UI, known before someone asks (ask_health.py; owner, 2026-12-04): the
Kiosk's "Ask VESTA" button is told with the heartbeat, and told again when a link comes back."""
from __future__ import annotations

import asyncio

from vesta_agent.api_errors import CREDIT, KEY, OFFLINE
from vesta_agent.ask_health import AskHealth


class Villa:
    """The villa's voice settings and the states of what they name."""

    def __init__(self, stt="on", tts="on", pipeline=True):
        self.stt, self.tts, self.pipeline, self.down = stt, tts, pipeline, False

    def voice_pipeline(self):
        if self.down:
            raise OSError("not reached")
        return {"stt_engine": "stt.one", "tts_engine": "tts.one"} if self.pipeline else None

    def states(self, ids):
        got = {"stt.one": self.stt, "tts.one": self.tts}
        return {e: {"state": got[e]} for e in ids if got[e] is not None}


def _health(villa, ai=None):
    answers = {"ai": ai}
    h = AskHealth(villa, "a-key", probe_ai=lambda key: answers["ai"])
    return h, answers


def test_everything_working_says_nothing():
    h, _ = _health(Villa())
    assert h.look() == []


def test_each_broken_link_is_said_and_goes_when_it_is_back():
    villa = Villa(stt="unavailable", tts="unavailable")
    h, answers = _health(villa, ai=KEY)
    said = h.look()
    assert len(said) == 3
    assert "cannot answer" in said[0] and "API key" in said[0]
    assert "cannot hear" in said[1] and "cannot answer aloud" in said[2]
    villa.stt, answers["ai"] = "unknown", None                     # the speech-to-text and Anthropic are back
    (left,) = h.look()
    assert "cannot answer aloud" in left
    villa.tts = "unknown"
    assert h.look() == []


def test_a_speech_to_text_the_villa_no_longer_has_is_not_heard():
    assert any("cannot hear" in s for s in _health(Villa(stt=None))[0].look())


def test_a_villa_with_no_voice_settings_is_not_an_outage():
    assert _health(Villa(stt="unavailable", pipeline=False))[0].look() == []


def test_the_villa_not_read_keeps_what_was_known():
    villa = Villa(stt="unavailable")
    h, _ = _health(villa)
    assert len(h.look()) == 1
    villa.down = True
    assert len(h.look()) == 1                                      # not "everything works" because a read failed


def test_no_credit_is_told_by_a_turn_and_only_a_turn_that_worked_takes_it_away():
    h, _ = _health(Villa())                                        # Anthropic lists its models with no credit too
    h.turn(CREDIT)
    assert "credit" in h.look()[0]
    assert "credit" in h.look()[0]
    h.turn(None)
    assert h.look() == []


def test_anthropic_not_reached_is_said():
    assert "could not be reached" in _health(Villa(), ai=OFFLINE)[0].look()[0]


def test_the_kiosk_is_told_at_each_change_and_only_then():
    villa = Villa(stt="unavailable")
    h, _ = _health(villa)
    told = []

    async def run():
        stop = asyncio.Event()

        async def changed():
            told.append(list(h.said))
            if len(told) == 1:
                villa.stt = "unknown"                              # it comes back before the next look
            else:
                stop.set()
        await asyncio.wait_for(h.watch(stop, changed, every=0.01), 5)
    asyncio.run(run())
    assert len(told) == 2 and "cannot hear" in told[0][0] and told[1] == []
