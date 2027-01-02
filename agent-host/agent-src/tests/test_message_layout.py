"""The one layout of the agent's messages, both ways, and the one place of their style (owner, 2026-10-11: "the
formatting shall be centrally defined and easily and fully re-configurable if we decide to change the delivery channel").
Invented villa."""
from __future__ import annotations

import asyncio

from helpers import make_agent
from vesta_shared import message_layout as F
from vesta_shared.message_format import shared_with
from vesta_shared.status_words import with_recipients
from vesta_shared.messaging import Headed, tg_len
from vesta_agent.roster import Roster

OWNER, FM = 111, 222
DAILY = F.document("Villa Example, daily report on 11/10/2026.", "", [
    ("New since yesterday", ["- P3 Onsen pump used 0.12 kWh/day (-76%)."]),
    ("Still open", ["- Incident #5 · ⚠️ House Pump Power has not run.", "- P2 Motion1 battery at 7%: replace now."])])


def test_a_report_is_written_in_the_owners_shape():
    assert DAILY == ("Villa Example, daily report on 11/10/2026.\nTo:\n\n"
                     "New since yesterday:\n- P3 Onsen pump used 0.12 kWh/day (-76%).\n\n"
                     "Still open:\n- Incident #5 · ⚠️ House Pump Power has not run.\n- P2 Motion1 battery at 7%: replace now.")


def test_its_parts_are_read_back_from_the_text_as_sent():
    text = F.fill_to(DAILY)
    got = [(k, text[a:b]) for k, a, b in F.parts(text)]
    # owner, 2026-10-13: ONE quote block per section — its items together
    # owner, 2027-01-02: its title alone, no role in it and no "To:" line under it
    assert got == [("title", "Villa Example, daily report on 11/10/2026"),
                   ("label", "New since yesterday:"), ("item", "- P3 Onsen pump used 0.12 kWh/day (-76%)."),
                   ("label", "Still open:"),
                   ("item", "- Incident #5 · ⚠️ House Pump Power has not run.\n- P2 Motion1 battery at 7%: replace now.")]
    # items an AI wrote apart are one block too
    apart = Headed(text.replace("run.\n- P2", "run.\n\n- P2"))
    assert [k for k, _, _ in F.parts(apart)] == [k for k, _ in got]
    # an alert: its history and where it stands under "Status:" are ONE note — an older text written apart too
    alert = "#1-P2 (existing)\nTo: Owner\n🚪 Gate relay released\nWhat to do: check it.\nStatus:\n- Alert sent …\n\n⚙️ Still open"
    assert [(k, alert[a:b]) for k, a, b in F.parts(alert)][3:] == [("label", "Status:"),
                                                                   ("note", "- Alert sent …\n\n⚙️ Still open")]
    # an alert as sent since 2027-01-02: its title says where it stands; its text ONE quote, its one bottom line a note
    alert = "#1-P2, Existing\n🚪 Gate relay released\nWhat to do: check it.\n⚙️ Still open"
    assert [(k, alert[a:b]) for k, a, b in F.parts(alert)] == [
        ("title", "#1-P2, Existing"), ("item", "🚪 Gate relay released\nWhat to do: check it."),
        ("note", "⚙️ Still open")]
    # a villa message that is over, with no "#N-Pn": struck from its title to its bottom line (owner, 2026-12-31)
    visit = "🔔 Visitor at Parking Doorbell, Owner & FM (closed)\nSomeone is at the door.\n✅ Opened at 15:35:55 at the gate"
    assert [(k, visit[a:b]) for k, a, b in F.parts(visit, struck=True)] == [
        ("struck_title", "🔔 Visitor at Parking Doorbell, Owner & FM (closed)"), ("struck", "Someone is at the door."),
        ("struck_note", "✅ Opened at 15:35:55 at the gate")]
    # an alert "Closed" the same, every line of it; one only "Cleared", still watched, has nothing struck
    alert = "#1-P2, Closed\n🚪 Gate relay released\nWhat to do: check it.\n✅ Closed at 11:50"
    struck = [e for e in F.telegram_entities(alert) if e["type"] == "strikethrough"]
    drawn = [alert.encode("utf-16-le")[2 * e["offset"]:2 * (e["offset"] + e["length"])].decode("utf-16-le") for e in struck]
    assert "\n".join(drawn) == alert
    assert not [e for e in F.telegram_entities(alert.replace(", Closed", ", Cleared")) if e["type"] == "strikethrough"]
    # any other text: no parts, no style
    assert F.parts("For: JM\n-------\nWeekly report") == [] and F.parts("Done.") == [] and F.telegram_entities("x\ny") == []
    assert F.parts("Thanks, this is done.\nMore to come.") == []          # a sentence with a comma is no heading


def test_a_report_reaches_telegram_with_its_to_line_filled_and_no_other_heading(tmp_path):
    v = make_agent(tmp_path, {}, roster=Roster.of(owner=[(OWNER, "Jim")], fm=[(FM, "JM")]))
    asyncio.run(v.outcome.carry_out({"send": [{"to": "fm", "text": DAILY}]}, "reports"))
    (chat, text, _), = v.tg.sent
    # to the facility manager alone: no role at all, "To:" gone (owner, 2027-01-02)
    assert chat == FM and text == F.fill_to(DAILY) and "FM" not in text and "For:" not in text and "-------" not in text


# ---------------------------------------------------------------------- review 28
def test_a_long_report_goes_as_whole_messages_none_lost(tmp_path):
    # one long daily lost its whole "Still open" section, cut at Telegram's 4,096
    v = make_agent(tmp_path, {}, roster=Roster.of(fm=[(FM, "JM")]))
    t = "Villa Example, daily report on 11/10/2026."
    body = F.split_title(F.document(t, "", [("New since yesterday", [f"- P3 sensor {i} has been offline for 33 h, "
                                                                     f"{'x' * 90}." for i in range(40)]),
                                            ("Still open", ["- Incident #5 · ⚠️ House Pump Power has not run."])]))[1]
    asyncio.run(v.outcome.carry_out({"send": [{"to": "fm", "title": t, "text": body}]}, "reports"))
    texts = [m for c, m, _ in v.tg.sent]
    assert len(texts) >= 2 and all(len(m) <= 4096 for m in texts)
    assert [m.split("\n")[0] for m in texts] == [f"Villa Example, daily report on 11/10/2026 ({i}/{len(texts)})"
                                                  for i in range(1, len(texts) + 1)]
    assert all("To:" not in m and F.telegram_entities(m) for m in texts)
    assert "Still open:\n- Incident #5" in texts[-1]
    assert "\n\nNew since yesterday:\n" in texts[1]                       # the section goes on: its label again


def test_a_long_report_in_paragraphs_loses_nothing(tmp_path):
    # architecture review 3 (2026-10-13): six paragraphs under "Findings:" (4,400 characters) went as ONE message cut with
    # "…" — a labelled section's paragraphs are one item, and an item longer than a message was shortened
    v = make_agent(tmp_path, {}, roster=Roster.of(fm=[(FM, "JM")]))
    paragraphs = [f"Paragraph {i}. " + "word " * 180 + f"end of {i}." for i in range(6)] + ["x" * 5000]
    body = "Findings:\n" + "\n\n".join(paragraphs)
    asyncio.run(v.outcome.carry_out({"send": [{"to": "fm", "title": "Weekly report", "text": body}]}, "reports"))
    texts = [m for c, m, _ in v.tg.sent]
    assert len(texts) >= 3 and all(tg_len(m) <= 4096 for m in texts) and not any(m.endswith("…") for m in texts)
    assert all(m.split("\n")[2] == "Findings:" for m in texts)            # the section goes on: its label again
    sent = "".join("".join(m.split("\n")[3:]) for m in texts).replace(" ", "")
    assert sent == "".join(body.split("\n")[1:]).replace(" ", "")        # every character, in order


def test_a_message_written_from_its_parts_reads_back_to_the_same_parts():
    # the one layout both ways: what an alert card or a villa message is written from comes back from its sent text,
    # whatever its stage, whom, or how many lines its text has
    for title, to, text, bottom, word in [
            ("🔔 Visitor at Parking Doorbell", "Owner & FM", "Someone is at the door.", "⚠️ New alert", None),
            ("Daily report", "Owner & FM", "Nothing to report.", "", None),
            ("🔔 Visitor at Parking Doorbell", "FM", "Someone is at the door.\nNobody answered.",
             "✅ Opened at 15:35:55 at the gate", "closed"),
            ("#9-P2", "Owner & FM", "🚪 Gate relay released\nWhat to do: check it.", "✅ Done at 07:12 by JM.",
             "existing")]:
        both = to == "Owner & FM"                      # one role's message names none (message_format.shared_with)
        last = with_recipients(bottom, shared_with(to), "en")
        sent = F.framed(title, to, text, last, word)
        assert ("(Owner and FM)" in sent or "Recipients: Owner and FM" in sent) == both and "FM" not in sent.split("\n")[0]
        assert F.read_back(sent) == (F.title_with(title, word), to if both else "", text.split("\n"),
                                     [bottom] if bottom else []), sent
    # one state, last, whoever was escalated to (owner, 2026-12-31)
    assert [F.head_line("#9-P2", "Owner (escalation) & FM", w) for w in ("existing", "watch", "closed")] == \
        ["#9-P2, Escalation", "#9-P2, Cleared", "#9-P2, Closed"]
    # …and one sent before says whom and its two: still an alert's title, its state the last
    assert F.INCIDENT_TITLE.fullmatch("#9-P2, Owner (escalation) (watch)")
    assert F.split_head("#9-P2, Owner (escalation) (watch)") == ("#9-P2", "Owner (escalation)", "watch")
    # a message sent before 2026-12-08 ("To:" under its title, "Status:" above its lines) reads as the same parts
    assert F.read_back("🔔 Visitor\nTo: FM\nSomeone is at the door.\nStatus:\n- Alert sent\n⚠️ New alert") == (
        "🔔 Visitor", "FM", ["Someone is at the door."], ["- Alert sent", "⚠️ New alert"])
    assert F.read_back("Just a line") == ("", "", [], [])


def test_a_status_in_the_chats_language_reads_as_the_english_one():
    # architecture review, 2026-11-09: a message drawn in French showed its "Statut:" lines as plain quotes and never
    # struck a line a later one replaced; in every language they are italic notes, the replaced one struck
    for label in ("Status", "Statut"):
        text = f"🔔 Visiteur\nTo: FM\nQuelqu'un est à la porte.\n{label}:\n- Batterie · faible\n- Batterie · normale"
        drawn = {(style, text[a:b]) for kind, a, b in F.parts(text) for style in F.TELEGRAM[kind]}
        assert ("italic", "- Batterie · faible\n- Batterie · normale") in drawn, label
        assert ("strikethrough", "- Batterie · faible") in drawn, label
