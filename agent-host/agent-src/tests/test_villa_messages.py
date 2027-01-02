"""The villa's own messages — a doorbell, a camera — sent in English by its automations, then drawn again by the agent in
each chat's language (owner, 2026-10-24: "the villa keeps sending English instantly, and the Agent then rewrites the
message in the group's language. If the Agent is down, the English one stays"). Synthetic villa; ids and names
invented."""
from __future__ import annotations

import pytest

from vesta_agent import background
from ai_fake import FakeAI
from telegram_fake import BOT
from test_alert_translation import FM_FR, GROUP, run, translator, villa
from vesta_agent.ha_events import CONTEXT_KEY
from vesta_agent.villa_messages import keyboard, shape

# as the villa's template writes it now: its title alone, its recipients in its one bottom line (owner, 2027-01-02);
# RING_BEFORE as a villa that has not the new file yet: whom in its title (owner, 2026-12-08); OPENED, as before that
RING = ("<b>🔔 Visitor at Parking Doorbell</b>\n<blockquote>Someone is at the door.</blockquote>\n"
        "<blockquote><i>⚠️ New alert (Owner and FM)</i></blockquote>")
RING_BEFORE = ("<b>🔔 Visitor at Parking Doorbell, Owner &amp; FM</b>\n<blockquote>Someone is at the door.</blockquote>\n"
        "<blockquote><i>⚠️ New alert</i></blockquote>")
OPENED = ("<b>🔔 Visitor at Parking Doorbell</b>\nTo: Owner &amp; FM\n<blockquote>Someone is at the door.</blockquote>"
          "\n\nStatus:\n<blockquote><i>✅ Opened at 09:03:27 at the gate</i></blockquote>")
GATE = [[["🔓 Unlock Gate", "/unlock_gate"]]]


async def settle(v):
    await background.idle("villa message")
    await v.translations.idle()


async def ring(v, chat=FM_FR, mid=700, ctx="RING-1", message=RING):
    await v.on_ha_event("telegram_sent", {"chat_id": chat, "message_id": mid, "bot": BOT, CONTEXT_KEY: ctx})
    await v.on_ha_event("vesta_message", {"message": message, "buttons": GATE, CONTEXT_KEY: ctx})


@pytest.mark.parametrize("message", [RING, RING_BEFORE])
def test_the_villas_doorbell_is_drawn_again_in_the_chats_language_and_keeps_its_button(tmp_path, monkeypatch, message):
    v = villa(tmp_path)
    ai = FakeAI(translator).install(monkeypatch)

    async def go():
        await ring(v, message=message)
        await settle(v)
    run(go())
    (chat, mid, text), = v.tg.edits
    assert (chat, mid) == (FM_FR, 700)
    assert text.startswith("(fr) 🔔 Visitor at Parking Doorbell\n"), text
    # its one bottom line last, no "Statut:" above it (owner, 2026-12-07)
    assert text.endswith("\n(fr) Someone is at the door.\n(fr) ⚠️ New alert (Propriétaire et FM)") and "Statut" not in text, text
    # its Unlock button kept: an edit without it would have removed it
    assert v.tg.edit_keyboards == [{"inline_keyboard": [[{"text": "🔓 Unlock Gate", "callback_data": "/unlock_gate"}]]}]
    assert len(ai.runs) == 1 and "Someone is at the door." in ai.runs[0]["prompt"]


def test_an_english_chat_is_left_as_the_villa_wrote_it_and_nothing_is_asked(tmp_path, monkeypatch):
    v = villa(tmp_path)
    ai = FakeAI(translator).install(monkeypatch)

    async def go():
        await ring(v, chat=GROUP)
        await settle(v)
    run(go())
    assert v.tg.edits == [] and ai.runs == []


def test_the_gate_opened_before_the_translation_came_is_never_drawn_over(tmp_path, monkeypatch):
    # the latest words win: "Opened at 09:03:27" written by the villa's rewrite, then its own translation
    v = villa(tmp_path)
    FakeAI(translator).install(monkeypatch)

    async def go():
        await ring(v)
        await v.on_ha_event("vesta_message", {"message": OPENED, "messages": [{"chat_id": FM_FR, "message_id": 700}],
                                              CONTEXT_KEY: "RING-1b"})
        await settle(v)
    run(go())
    last = [t for c, m, t in v.tg.edits if (c, m) == (FM_FR, 700)][-1]
    assert "(fr) ✅ Opened at 09:03:27 at the gate" in last and "New alert" not in last
    assert not [t for c, m, t in v.tg.edits if "New alert" in t]
    assert v.tg.edit_keyboards[-1] is None                    # opened: its button gone, as the villa's rewrite left it


def test_a_doorbell_that_is_over_stays_struck_when_drawn_again(tmp_path, monkeypatch):
    # owner, 2026-11-09: a doorbell opened or not answered is struck, as a closed alert — in every chat's language
    from vesta_shared.message_layout import telegram_entities
    from vesta_shared.messaging import tg_len
    v = villa(tmp_path)
    FakeAI(translator).install(monkeypatch)
    struck = OPENED.replace("<blockquote>Someone is at the door.</blockquote>",
                            "<blockquote><s>Someone is at the door.</s></blockquote>")

    async def go():
        await ring(v)
        await v.on_ha_event("vesta_message", {"message": struck, "messages": [{"chat_id": FM_FR, "message_id": 700}],
                                              CONTEXT_KEY: "RING-1b"})
        await settle(v)
    run(go())
    (text, over), = [(t, k) for (c, m, t), k in zip(v.tg.edits, v.tg.edit_struck) if "Opened" in t]
    # every line of it, its title and its bottom line too (owner, 2026-12-31)
    spans = [(e["offset"], e["offset"] + e["length"]) for e in telegram_entities(text, over) if e["type"] == "strikethrough"]
    at = 0
    for ln in text.split("\n"):
        end = at + tg_len(ln)
        assert any(a <= at and end <= b for a, b in spans), (ln, text)
        at = end + 1
    # the first words, before the villa said it was over, were drawn plain
    assert v.tg.edit_struck[:-1] == [False] * (len(v.tg.edit_struck) - 1)


def test_a_failed_translation_leaves_the_villas_english(tmp_path, monkeypatch):
    v = villa(tmp_path)

    def broken(run_):
        raise RuntimeError("no credit")
    FakeAI(broken).install(monkeypatch)

    async def go():
        await ring(v)
        await settle(v)
    run(go())
    assert v.tg.edits == []


def test_a_message_the_agent_already_owns_is_left_to_its_incident(tmp_path, monkeypatch):
    v = villa(tmp_path)
    FakeAI(translator).install(monkeypatch)
    v.state.remember_message(FM_FR, 700)

    async def go():
        await ring(v)
        await settle(v)
    run(go())
    assert v.tg.edits == []


def test_the_villas_layout_is_read_whatever_its_tags():
    assert shape(RING) == shape(RING_BEFORE) == ("🔔 Visitor at Parking Doorbell", "Owner & FM", ["Someone is at the door."], ["⚠️ New alert"])
    assert shape("Just a line") == ("", "", [], [])
    assert keyboard([["A", "/a"], ["B", "/b"]]) == {"inline_keyboard": [[{"text": "A", "callback_data": "/a"},
                                                                         {"text": "B", "callback_data": "/b"}]]}
    assert keyboard([]) is None


def test_a_message_an_incident_takes_over_while_its_translation_runs_is_left_to_the_incident(tmp_path, monkeypatch):
    # a VESTA rule's own message: its incident takes it over (Outcome.adopt_ha) while this translation is on its way
    v = villa(tmp_path)
    FakeAI(translator).install(monkeypatch)
    asked = v.translations.then

    def then(want, fn):
        v.state.remember_message(FM_FR, 700)
        asked(want, fn)
    monkeypatch.setattr(v.translations, "then", then)

    async def go():
        await ring(v)
        await settle(v)
    run(go())
    assert v.tg.edits == []


def test_a_villa_message_already_translated_once_asks_the_ai_nothing_again(tmp_path, monkeypatch):
    # owner, 2026-10-24: "using the AI only the first time, when it is not already in the agent's cache": the second
    # ring, its gate opened at another time, is drawn from the kept translations, with no AI run
    v = villa(tmp_path)
    ai = FakeAI(translator).install(monkeypatch)
    opened_later = OPENED.replace("09:03:27", "17:42:05")

    async def go():
        await ring(v)
        await v.on_ha_event("vesta_message", {"message": OPENED, "messages": [{"chat_id": FM_FR, "message_id": 700}],
                                              CONTEXT_KEY: "RING-1b"})
        await settle(v)
        first = len(ai.runs)
        await ring(v, mid=701, ctx="RING-2")
        await v.on_ha_event("vesta_message", {"message": opened_later,
                                              "messages": [{"chat_id": FM_FR, "message_id": 701}], CONTEXT_KEY: "RING-2b"})
        await settle(v)
        return first
    first = run(go())
    assert first >= 1 and len(ai.runs) == first, ai.runs
    last = [t for c, m, t in v.tg.edits if (c, m) == (FM_FR, 701)][-1]
    assert "(fr) ✅ Opened at 17:42:05 at the gate" in last


# ------------------------------------------------------------------ review K (0.12.345)
def _with_doorbells(v):
    from vesta_shared.knowledge_pack import build_pack
    reg = {"areas": [{"area_id": "out", "name": "Outdoor"}],
           "entities": [{"entity_id": "lock.parking_doorbell", "name": "Parking Doorbell", "area_id": "out"},
                        {"entity_id": "lock.pool_doorbell", "name": "Pool Doorbell", "area_id": "out"}]}
    with open(v.s.pack_path, "w", encoding="utf-8") as f:
        f.write(build_pack(reg, []).to_json())
    return v


def test_a_slow_redraw_of_older_words_never_lands_over_the_newer_ones(tmp_path, monkeypatch):
    # review K: the ring's French edit, slow at Telegram, landed after "Opened at …": "New alert" and Unlock came back
    import asyncio as aio
    v = villa(tmp_path)
    FakeAI(translator).install(monkeypatch)
    real = v.villa_messages.edit
    n = {"calls": 0}

    async def slow(chat, mid, text, kb, **k):
        n["calls"] += 1
        if n["calls"] == 1:
            await aio.sleep(0.3)
        return await real(chat, mid, text, kb, **k)
    v.villa_messages.edit = slow

    async def go():
        await ring(v)
        await aio.sleep(0.05)
        await v.on_ha_event("vesta_message", {"message": OPENED, "messages": [{"chat_id": FM_FR, "message_id": 700}],
                                              CONTEXT_KEY: "RING-1b"})
        await settle(v)
        await aio.sleep(0.4)
    run(go())
    assert "Opened at 09:03:27" in v.tg.edits[-1][2] and v.tg.edit_keyboards[-1] is None


def test_a_chat_switched_to_english_meanwhile_is_not_redrawn_and_the_record_is_bounded(tmp_path, monkeypatch):
    from vesta_agent import villa_messages as vm
    v = villa(tmp_path)
    FakeAI(translator).install(monkeypatch)
    asked = v.translations.then

    def then(want, fn):
        v.villa_messages.lang = lambda chat: "en"           # People: the chat set to English while the AI translates
        asked(want, fn)
    monkeypatch.setattr(v.translations, "then", then)
    async def first():
        await ring(v)
        await settle(v)
    run(first())
    assert v.tg.edits == [] and v.translations.phrases is not None
    monkeypatch.setattr(vm, "KEPT", 20)
    v.villa_messages.lang = lambda chat: "fr"

    async def many():
        for i in range(50):
            await v.on_ha_event("vesta_message", {"message": RING, "messages": [{"chat_id": FM_FR, "message_id": 2000 + i}],
                                                  CONTEXT_KEY: f"C{i}"})
        await settle(v)
    run(many())
    assert len(v.villa_messages._latest) <= 20 and len(v.villa_messages._locks) <= 20


def test_a_device_name_in_a_villa_message_is_a_value_and_two_doorbells_share_one_translation(tmp_path, monkeypatch):
    v = _with_doorbells(villa(tmp_path))
    ai = FakeAI(translator).install(monkeypatch)
    pool = RING.replace("Parking Doorbell", "Pool Doorbell")

    async def go():
        await ring(v)
        await settle(v)
        await v.on_ha_event("vesta_message", {"message": pool, "messages": [{"chat_id": FM_FR, "message_id": 701}],
                                              CONTEXT_KEY: "P"})
        await settle(v)
    run(go())
    assert len(ai.runs) == 1 and "Parking Doorbell" not in ai.runs[0]["prompt"]
    assert v.tg.edits[-1][2].startswith("(fr) 🔔 Visitor at Pool Doorbell")


def test_a_villa_message_names_a_device_as_an_alert_card_does(tmp_path):
    # review L (2026-10-25): a villa message's names missed the readings' names and the names the villa's system gave
    # an alert's device ("House Pump has been running…" went to the AI as words, could come back renamed, one run per
    # device); the alert card's list had them. One list now (translation._pack_names), read through the app's wiring.
    from pathlib import Path
    from vesta_agent.translation import incident_names, mask
    v = villa(Path(tmp_path))
    v.state.note_entity_names({"binary_sensor.garage_new": "Garage Door Sensor"})
    names = v.villa_messages.names()                                    # what the app hands the villa messages
    card = incident_names(v.pack(), ["binary_sensor.garage_new"], v.state.entity_names(["binary_sensor.garage_new"]))
    line = 'Garage Door Sensor has been "open" for 12min.'
    assert mask(line, names)[0] == mask(line, card)[0] == "{1} has been {2} for {3}min.", names


def test_a_readings_own_name_is_a_value_in_a_villa_message_and_on_a_card():
    # a relay channel's own name ("House Pump", the pack's reading_name) is what the villa's automations write
    from vesta_agent.translation import incident_names, mask, villa_names

    class Pack:
        R = {"switch.relay_ch1": {"entity_id": "switch.relay_ch1", "name": "Relay Channel 1", "area": "Pump Room"}}
        def rows(self): return list(self.R.values())
        def row(self, e): return self.R.get(e)
        def name_of(self, e, d=None): return (self.R.get(e) or {}).get("name") or d
        def device_name(self, e, d): return "Two Channel Relay" if e in self.R else d
        def reading_name(self, e, d): return "House Pump" if e in self.R else d
    line = "House Pump has been running for 3h 20min."
    want = "{1} has been running for {2}h {3}min."
    assert mask(line, villa_names(Pack()))[0] == mask(line, incident_names(Pack(), ["switch.relay_ch1"]))[0] == want
