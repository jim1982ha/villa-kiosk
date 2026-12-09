"""What stops a question asked in the VESTA UI, known before someone asks (ask_health.py; owner, 2026-12-04): the
Kiosk's "Ask VESTA" button is told with the heartbeat, and told again when a link comes back."""
from __future__ import annotations

import asyncio

from vesta_agent.ai_link import AiLink, CREDIT_PROBE_S
from vesta_agent.api_errors import BUSY, CREDIT, KEY, NO_KEY, OFFLINE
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


class Clock:
    def __init__(self):
        self.t = 0.0

    def __call__(self):
        return self.t


def says(found):
    return [f["say"] for f in found]


def _health(villa, ai=None, key="a-key", paid=CREDIT, clock=None):
    answers = {"ai": ai, "paid": paid}
    link = AiLink(key, probe_ai=lambda k: answers["ai"], probe_paid=lambda k: answers["paid"],
                  clock=clock or Clock())
    h = AskHealth(villa, link)
    return h, answers


def test_everything_working_says_nothing():
    h, _ = _health(Villa())
    assert h.look() == []


def test_each_broken_link_is_said_and_goes_when_it_is_back():
    villa = Villa(stt="unavailable", tts="unavailable")
    h, answers = _health(villa, ai=KEY)
    said = says(h.look())
    assert len(said) == 3
    assert [f["link"] for f in h.look()] == ["answered", "heard", "aloud"]
    assert "cannot answer" in said[0] and "API key" in said[0]
    assert "cannot hear" in said[1] and "cannot answer aloud" in said[2]
    villa.stt, answers["ai"] = "unknown", None                     # the speech-to-text and Anthropic are back
    (left,) = says(h.look())
    assert "cannot answer aloud" in left
    villa.tts = "unknown"
    assert h.look() == []


def test_a_speech_to_text_the_villa_no_longer_has_is_not_heard():
    assert any("cannot hear" in s for s in says(_health(Villa(stt=None))[0].look()))


def test_a_villa_with_no_voice_settings_is_not_an_outage():
    assert _health(Villa(stt="unavailable", pipeline=False))[0].look() == []


def test_the_villa_not_read_keeps_what_was_known():
    villa = Villa(stt="unavailable")
    h, _ = _health(villa)
    assert len(h.look()) == 1
    villa.down = True
    assert len(h.look()) == 1                                      # not "everything works" because a read failed


def test_no_credit_met_by_any_run_is_said_and_a_run_that_works_takes_it_away():
    h, _ = _health(Villa())                                        # Anthropic lists its models with no credit too
    h.link.ran(CREDIT)                                             # a translation at night, say: not only a chat
    assert "credit" in says(h.look())[0]
    h.link.ran(BUSY)                                               # a busy minute changes nothing
    assert "credit" in says(h.look())[0]
    h.link.ran(None)
    assert h.look() == []


def test_a_top_up_shows_by_itself_at_the_next_paid_look():
    clock = Clock()
    h, answers = _health(Villa(), clock=clock)
    h.link.ran(CREDIT)
    assert "credit" in says(h.look())[0]                                 # asked at once: still refused
    answers["paid"] = None                                         # the owner adds credit
    clock.t += CREDIT_PROBE_S - 1
    assert "credit" in says(h.look())[0]                                 # not asked again before its time
    clock.t += 1
    assert h.look() == []                                          # no chat needed to know it


def test_an_empty_key_says_it_is_missing_not_refused():
    h, _ = _health(Villa(), key="")
    (said,) = says(h.look())
    assert "no Anthropic API key is set" in said
    h.link.ran(KEY)                                                # what Anthropic answers to no key
    assert h.link.problem == NO_KEY


def test_a_spoken_question_heard_corrects_the_look_and_a_later_change_corrects_it_back():
    villa = Villa(stt="unavailable")
    h, _ = _health(villa)
    assert any("cannot hear" in s for s in says(h.look()))
    h.spoken(True)                                                 # Whisper asked directly heard it
    assert h.look() == []                                          # the same reading again is no news
    villa.stt = "on"
    assert h.look() == []
    h.spoken(False)                                                # every way of writing one out failed
    assert any("cannot hear" in s for s in says(h.look()))


def test_anthropic_not_reached_is_said():
    assert "could not be reached" in says(_health(Villa(), ai=OFFLINE)[0].look())[0]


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
    assert len(told) == 2 and "cannot hear" in told[0][0]["say"] and told[1] == []


def test_the_owner_is_told_when_the_ai_stops_and_when_it_answers_again(tmp_path):
    # ⚠️ architecture review 2026-12-05: a problem a night translation met reached nobody; the end was never said
    from helpers import make_agent
    from vesta_agent.roster import Roster
    run = asyncio.run
    v = make_agent(tmp_path, {}, roster=Roster.of(owner=[(111, "Owner")]))
    sent = []

    async def carry(result, *a, **k):
        sent.extend(m["title"] for m in result.get("send", []))
    v.outcome.carry_out = carry
    run(v.ai_outage.changed(None, CREDIT))
    run(v.ai_outage.changed(CREDIT, None))
    run(v.ai_outage.changed(None, BUSY))                                 # not the owner's to fix: nothing
    run(v.ai_outage.changed(BUSY, None))                                 # and so no "again" either
    assert sent == ["The AI cannot answer", "The AI answers again"]
