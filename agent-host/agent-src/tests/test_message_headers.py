"""The first line and the last line of every message (owner, 2027-01-02): "#419-P1, New" with no role in it, and whom a
message is shared with in brackets on its last line, "New alert (Owner and FM)", only when it is shared with another role
than its chat's. The person is "by Jm". Messages sent before are still edited and struck. Synthetic villa."""
from __future__ import annotations

import asyncio
import json
import re

import jinja2
import os
import pytest
import yaml

from helpers import make_agent, recipients
from test_recorded_is_shown import _press, _villa
from vesta_agent.roster import Roster
from vesta_shared import result as R
from vesta_shared.message_layout import telegram_entities

OWNER, FM, BOTH = 111, 222, 333
PEOPLE = dict(owner=[(OWNER, "Jim"), (BOTH, "Pat")], fm=[(FM, "Wayan"), (BOTH, "Pat")])
HA = os.path.join(os.path.dirname(__file__), "..", "homeassistant")
run = asyncio.run


def sent(v) -> dict:
    """{chat: its message as Telegram shows it}"""
    return {c: t for c, t, _k in v.tg.sent}


def styles(text: str) -> list[str]:
    return [e["type"] for e in telegram_entities(text)]


def both(text: str) -> list:
    return [R.message(r, text, incident=5, buttons=True, stage="new") for r in ("owner", "fm")]


def test_an_alert_says_its_state_in_its_title_and_whom_it_is_shared_with_on_its_last_line(tmp_path):
    v = make_agent(tmp_path, {}, roster=Roster.of(**PEOPLE))
    run(v.outcome.carry_out({"send": both("Bore pump never stops")}, "alert-desk"))
    assert sent(v)[OWNER] == sent(v)[FM] == "#5, New\nBore pump never stops\n⚠️ New alert (Owner and FM)"
    # a chat that is both roles' shares it with nobody else
    assert sent(v)[BOTH] == "#5, New\nBore pump never stops\n⚠️ New alert"


def test_an_alert_to_one_role_names_nobody_and_its_escalation_says_so_in_its_title(tmp_path):
    v = make_agent(tmp_path, {}, roster=Roster.of(owner=[(OWNER, "Jim")], fm=[(FM, "Wayan")]))
    run(v.outcome.carry_out({"send": both("Gate open")[1:]}, "alert-desk"))
    assert sent(v) == {FM: "#5, New\nGate open\n⚠️ New alert"}
    run(v.outcome.carry_out({"send": [R.message("owner", "Gate open", incident=5, buttons=True, stage="escalated",
                                                status="No answer after 45min.")]}, "alert-desk"))
    assert re.fullmatch(r"#5, Escalation\nGate open\n⚙️ Escalation sent (at|on) .+, No answer after 45min\.", sent(v)[OWNER])


def test_a_persons_act_is_by_them_before_the_recipients(tmp_path):
    v = make_agent(tmp_path, {}, roster=Roster.of(owner=[(OWNER, "Jim")], fm=[(FM, "Wayan")], languages={FM: "fr"}))
    run(v.outcome.carry_out({"send": both("Bore pump never stops")}, "alert-desk"))
    from vesta_shared.message_format import acted
    run(v.thread.close(5, acted("Done", "{time}", "Wayan") + "."))
    shown = {c: r["text"].rsplit("\n", 1)[1] for c, r in v.thread.shown(5).items()}
    assert re.fullmatch(r"\S+ Done (at|on) .+ by Wayan \(Owner and FM\)\.", shown[OWNER]), shown
    assert re.fullmatch(r"\S+ .+ \(Propriétaire et FM\)\.", shown[FM]), shown


@pytest.mark.parametrize("to, last", [(("owner", "fm"), "\nRecipients: Owner and FM"), (("fm",), "")])
def test_a_report_has_its_title_alone_and_a_recipients_line_when_it_is_shared(tmp_path, to, last):
    v = make_agent(tmp_path, {}, roster=Roster.of(owner=[(OWNER, "Jim")], fm=[(FM, "Wayan")]))
    report = {"title": "Daily report, 02/01/2027", "text": "No open alerts."}
    run(v.outcome.carry_out({"send": [{"to": r, **report} for r in to]}, "reports"))
    assert sent(v)[FM] == f"Daily report, 02/01/2027\nNo open alerts.{last}"
    assert styles(sent(v)[FM]) == ["bold", "blockquote"] + (["blockquote", "italic"] if last else [])


@pytest.mark.parametrize("may, shared", [("any", " (Owner and FM)"), ("owner", "")])
def test_an_approval_request_names_its_roles_when_it_is_shared_and_says_who_decided(tmp_path, may, shared):
    # asked on a tablet: every chat that may approve it has the request (routing.approver_chats)
    from helpers import known_devices
    from test_recorded_is_shown import FABIEN, JM
    from vesta_agent import tablet
    v = _villa(tmp_path, allowed_services={"cover.open_cover": may})
    known_devices(v, "cover.bedroom3")
    _, msg = v.actions.request("cover", "open_cover", "cover.bedroom3", {}, tablet.person_of("owner"), tablet.chat_of("owner"))
    assert msg.chats == ([JM, FABIEN] if may == "any" else [JM])
    run(v.approvals.ask(msg))
    asked = sent(v)[JM]
    assert asked.startswith("Approval request\n") and recipients(asked) == ("Owner & FM" if shared else ""), asked
    assert styles(asked)[0] == "bold" and styles(asked)[-1] == "italic"
    _press(v, msg)
    done = {c: t for c, _m, t in v.tg.edits}[JM]
    assert re.search(rf"\nApproved on \S+ \S+ by JM{re.escape(shared)}\.$", done), done


def test_every_language_says_by_and_names_the_recipients_before_the_full_stop():
    from vesta_shared import status_words as SW
    from vesta_shared.press_words import outcome
    for lang in SW.LANGS:
        said = SW.acted("Done", "10:00", "Jm", lang) if lang != "en" else "Done on 10:00 by Jm"
        decided = outcome("approved", lang, "10:00", "Jm") or ""
        assert "Jm" in said and "(Jm)" not in said + decided and "（Jm）" not in said + decided, (lang, said, decided)
        for line in ("Cleared at 19:05. Watch 1h.", "New alert", "Waiting…", "已恢复。"):
            shown = SW.with_recipients(line, ["owner", "fm"], lang)
            stop = line[-1] if line[-1] in ".。" else ""
            assert shown == f"{line.removesuffix(stop)} ({SW.recipients(['owner', 'fm'], lang)}){stop}", (lang, shown)
            assert SW.split_recipients(shown) == (line, ["owner", "fm"]), (lang, shown)


def test_an_alert_sent_before_is_closed_and_struck_in_the_new_form(tmp_path):
    # its record as the Agent before 2027-01-02 kept it: no roles of its chat, its text with whom in its title
    v = make_agent(tmp_path, {}, roster=Roster.of(owner=[(OWNER, "Jim")], fm=[(FM, "Wayan")]))
    run(v.outcome.carry_out({"send": both("Bore pump never stops")}, "alert-desk"))
    for chat in (OWNER, FM):
        rec = json.loads(json.dumps(v.state.incident_message(5, chat)))
        rec["parts"]["head"].pop("own", None)
        rec["text"] = "#5, Owner & FM (new)\nBore pump never stops\n⚠️ New alert"
        v.state.set_incident_message(5, chat, rec)
    run(v.outcome.carry_out({"send": [R.message(r, "Bore pump never stops", incident=5, stage="closed",
                                                status="Cleared on {time}.") for r in ("owner", "fm")]}, "alert-desk"))
    shown = {c: r["text"] for c, r in v.thread.shown(5).items()}
    assert set(shown) == {OWNER, FM}
    for text in shown.values():
        assert re.fullmatch(r"#5, Closed\nBore pump never stops\n✅ Cleared (at|on) .+ \(Owner and FM\)\.", text), text
    # …and one never redrawn is still styled, and struck, as it was sent
    old = "#5, Owner & FM (closed)\nBore pump never stops\n✅ Done at 19:05 (Jm)."
    assert styles(old).count("strikethrough") == 3


# ------------------------------------------------------------------ a whole text drawn again keeps its style
def spans(text: str, *kinds: str) -> list[str]:
    """What Telegram shows in one of these styles, in order."""
    raw = text.encode("utf-16-le")
    return [raw[2 * e["offset"]:2 * (e["offset"] + e["length"])].decode("utf-16-le") for e in telegram_entities(text)
            if e["type"] in kinds]


@pytest.mark.parametrize("to, before, after", [
    (("owner", "fm"), ["Recipients: Owner and FM"], "Fault created by Wayan (Owner and FM)."), (("fm",), [], "Fault created by Wayan.")])
@pytest.mark.parametrize("page", [False, True])
def test_a_report_keeps_its_style_when_a_button_under_it_is_pressed(tmp_path, to, before, after, page):
    from vesta_agent import press
    v = make_agent(tmp_path, {}, roster=Roster.of(owner=[(OWNER, "Jim")], fm=[(FM, "Wayan")]))
    report = {"title": "🔎 Investigation, 02/01/2027", "text": "The relay started it.\nLook at its log."}
    run(v.outcome.carry_out({"send": [{"to": r, **report} for r in to]}, "investigate"))
    shown = sent(v)[FM]
    assert spans(shown, "italic") == before
    # the pressed message as the villa's system hands it back: its words and Telegram's own marks over them
    words, marks = ("caption", "caption_entities") if page else ("text", "entities")
    p = press.from_telegram({"chat_id": FM, "message": {"message_id": 7, words: str(shown), marks: telegram_entities(shown)}},
                            FM, None, [], None)
    run(v.delivery.settle(p, "Fault created by Wayan."))
    (_c, _m, text) = v.tg.edits[-1]
    assert text == f"{report['title']}\n{report['text']}\n{after}"
    assert spans(text, "bold") == [report["title"]] and spans(text, "blockquote") == [report["text"], after]
    assert spans(text, "italic") == [after]


@pytest.mark.parametrize("title, last", [("Approval request", "Waiting (Owner and FM)."), ("Approval request, Owner & FM", "⚠️ Waiting.")])
def test_a_request_known_by_its_text_alone_keeps_its_words_and_its_style(title, last):
    from vesta_agent import layout
    from vesta_shared.messaging import Headed
    p = layout.legacy(Headed(f"{title}\nOpen the cover?\nAsked by Jim.\n{last}", True))
    got = layout.render(layout.changed(p, status="Approved by Jim."))
    assert got == "Approval request\nOpen the cover?\nAsked by Jim.\nApproved by Jim (Owner and FM)."
    assert spans(got, "bold") == ["Approval request"] and spans(got, "italic") == ["Approved by Jim (Owner and FM)."]


def test_an_answer_to_a_person_stays_plain_when_a_button_under_it_is_pressed(tmp_path):
    from vesta_agent import press
    v = make_agent(tmp_path, {}, roster=Roster.of(fm=[(FM, "Wayan")]))
    p = press.from_telegram({"chat_id": FM, "message": {"message_id": 7, "text": "The pool is fine.\n27 °C."}}, FM, None, [], None)
    run(v.delivery.settle(p, "Fault created by Wayan."))
    assert v.tg.edits[-1][2] == "The pool is fine.\n27 °C.\n\nFault created by Wayan." and styles(v.tg.edits[-1][2]) == []


@pytest.mark.parametrize("to, last", [(("owner", "fm"), ["Recipients: Owner and FM"]), (("fm",), [])])
def test_a_text_a_skill_wrote_whole_is_sent_with_its_style(tmp_path, to, last):
    from vesta_shared.message_layout import document
    v = make_agent(tmp_path, {}, roster=Roster.of(owner=[(OWNER, "Jim")], fm=[(FM, "Wayan")]))
    text = document("Investigation: pool pump", "", [("Findings", ["The relay started it."])])
    run(v.outcome.carry_out({"send": [{"to": r, "text": str(text)} for r in to]}, "investigate"))
    got = sent(v)[FM]
    assert spans(got, "bold") == ["Investigation: pool pump"] and "To:" not in got, got
    assert spans(got, "blockquote") == ["The relay started it.", *last] and spans(got, "italic") == last


def test_a_villa_message_that_ends_with_recipients_of_its_own_keeps_them():
    from vesta_shared import status_words as SW
    from vesta_agent.villa_messages import shape
    message = "<b>Parcel</b>\n<blockquote>At the gate.\nRecipients: Jim</blockquote>"
    assert shape(message) == ("Parcel", "", ["At the gate.", "Recipients: Jim"], [])
    for lang in SW.LANGS:
        line = SW.with_recipients("", ["owner", "fm"], lang)
        assert SW.split_recipients(line) == ("", ["owner", "fm"]), line
        own = line.replace(SW.recipients(["owner", "fm"], lang), "Jim")
        assert SW.split_recipients(own) == (own, []), own


# ------------------------------------------------------------------ the villa's own messages, old and new on each side
def villa_env() -> jinja2.Environment:
    from jinja2.sandbox import ImmutableSandboxedEnvironment
    return ImmutableSandboxedEnvironment(loader=jinja2.FileSystemLoader(os.path.join(HA, "custom_templates")))


def test_the_villas_new_file_reads_the_values_an_agent_before_told_it():
    from vesta_shared.villa_files import VALUES_SENSOR, shipped_values
    told = {k: v for k, v in shipped_values()["layout"].items() if k not in ("and_word", "recipients", "closed_title")}
    out = villa_env().from_string(
        "{%- set vm_title, vm_to, vm_text, vm_status, vm_struck = 'Visitor', '', 'x', 'Opened.', true -%}"
        "{% include 'vesta_message.jinja' ignore missing %}").render(
        state_attr=lambda e, a: told if (e, a) == (VALUES_SENSOR, "layout") else None)
    assert out.startswith("<b><s>Visitor, Closed</s></b>\n") and "Opened (Owner and FM)." in out, out


@pytest.mark.parametrize("before, state", [
    ("<b>{{ vm_title | e }}, Owner</b>\n<blockquote>{{ vm_text | e }}</blockquote>\n<blockquote><i>S</i></blockquote>", "ok"),
    ("<b>{{ vm_title | e }}</b>\nTo: Owner\n<blockquote>{{ vm_text | e }}</blockquote>\nStatus:\n<blockquote><i>S</i></blockquote>", "ok"),
    ("<b>{{ vm_title | e }}, FM</b>", "changed")])
def test_the_check_sensor_keeps_the_formatted_alerts_while_the_villa_still_has_its_file_before(before, state):
    with open(os.path.join(HA, "packages", "vesta_message.yaml"), encoding="utf-8") as f:
        (sensor,) = yaml.safe_load(f)["template"][0]["sensor"]
    env = jinja2.Environment(loader=jinja2.DictLoader({"vesta_message.jinja": before}))
    assert env.from_string(sensor["state"]).render() == state
