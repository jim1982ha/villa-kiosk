"""What the villa's own messages are sent with, while the Agent is up or not (owner, 2026-10-24: never block, always
fall back): the values the Agent tells the villa (`villa_values`, VALUES_EVENT, read back by VALUES_SENSOR) and the
blocks of Home Assistant's files that hold the shipped ones — the template's words (vesta_message.jinja,
`jinja_words`), the chats by priority (packages/vesta_message.yaml, `package_chats`) and the visit words
(packages/vesta_visit.yaml, `package_visit_words`). Run `python -m vesta_shared.villa_files` to write them again.

The words are vesta_shared.message_format's, the layout vesta_shared.message_layout's: nothing here says how a message
reads, only how the villa's files get it.
"""
from __future__ import annotations

import json
import os

from .message_format import (ALERT_DESK, AND, AND_WORD, ON_PLACE, ON_TELEGRAM, OVER_WORD, RECIPIENTS,
                             PRESSED_ON_TELEGRAM, ROLE_SHORT, ROLE_WORDS, ROLES, STAGE_ICONS, STAGE_WORDS, TAKEN_IN,
                             audience)
from .message_layout import STATUS_BREAK, title_with

#: The words the villa's own alerts are drawn with (homeassistant/custom_templates/vesta_message.jinja) sit in that file
#: between these two lines, written by `jinja_words` — never by hand.
JINJA_BEGIN = "{#- WORDS: written by vesta_shared.villa_files.jinja_words — python -m vesta_shared.villa_files -#}"
JINJA_END = "{#- END WORDS -#}"
JINJA_FILE = os.path.join(os.path.dirname(__file__), "..", "homeassistant", "custom_templates", "vesta_message.jinja")


#: The alert desk's own settings (its released rules.yaml): whom each priority reaches is ITS table (people_roles,
#: priority_does) — read here as data for the villa's template, never typed (skills before code).
#: ⚠️ THE RELEASED COPY, FOR WRITING HOME ASSISTANT'S FILES ONLY (architecture review part three, 2026-11-20): these
#: three paths are the starter folder, read by the build-time writers below (jinja_words, package_chats,
#: package_visit_words). Nothing that runs on the villa reads them: a villa's edited skill is read through
#: vesta_shared.skill_words.
ALERT_DESK_RULES = os.path.join(os.path.dirname(__file__), "..", "starter", "skills", ALERT_DESK, "rules.yaml")
#: The alert desk's words (its words.yaml): a visit's lines, which the villa writes itself, in English, while VESTA is
#: away (owner, 2026-11-06: one visit, one story, VESTA on or off) — the villa's visit words read their English from
#: here (package_visit_words); its buttons, from the desk's skill.yaml.
ALERT_DESK_WORDS = os.path.join(os.path.dirname(ALERT_DESK_RULES), "words.yaml")
ALERT_DESK_SKILL = os.path.join(os.path.dirname(ALERT_DESK_RULES), "skill.yaml")
#: The words.yaml entries the villa's presence automation writes a visit with (its title, its lines, its reminder, a
#: press it recorded while VESTA is away)
VISIT_WORDS = ("visit_seen", "visit_lock_here", "visit_lock_app", "visit_lock_app_plain", "visit_opened", "visit_locked_again", "visit_inside",
               "visit_person", "visit_changed_lock", "visit_changed_door", "visit_changed_inside",
               "visit_changed_motion", "visit_changed_person", "visit_expected", "visit_ended", "visit_home", "no_answer",
               "visit_title_opened", "visit_title_opened_waiting", "visit_title_someone", "visit_noted", "visit_noise", "visit_changed_noise", "visit_drill", "visit_monitoring")


def priority_to(rules: dict) -> dict[str, str]:
    """What an alert card's "To:" says for each priority, by the alert desk's `rules` (its rules.yaml): the roles of
    people_roles that priority reaches, short ("Owner & FM", "FM") — none, what the priority does instead
    (priority_does: "digest", "log"; "log" when it says nothing), as the agent's own card says it (desk.reaches)."""
    from . import alert_routes
    does = rules.get("priority_does") or {}
    return {p: audience(alert_routes.reaches(rules, p)) or does.get(p, "log") for p in alert_routes.PRIORITIES}


#: The villa's sensor of the VESTA Agent's values (homeassistant/packages/vesta_message.yaml), filled by VALUES_EVENT:
#: what the villa's own messages are sent with — whom each priority reaches (`chats`), what "Follow the VESTA Agent
#: skill" means (`follow`), the words of the layout (`layout`) and of a visit (`visit`). Its state is the values'
#: fingerprint, which the Agent reads back to tell them again when they differ.
VALUES_SENSOR = "sensor.vesta_agent_values"
VALUES_EVENT = "vesta_agent_values"
#: The layout's values, as vesta_message.jinja names them (vm_<key>)
LAYOUT_KEYS = ("role_of", "role_words", "and", "priority_to", "icons", "words", "time_format", "status_break",
               "and_word", "recipients", "closed_title")
#: Told too, for a villa whose vesta_message.jinja is the one before 2027-01-02: what it ends the title of a message that
#: is over with (the file's own form, "🔔 Visitor, Owner & FM (closed)"; the new file reads `closed_title`)
OVER_TITLE_BEFORE = " (closed)"


#: How a villa template tells a told value has the shape of its shipped one
_IS = {str: "v is string", dict: "v is mapping", list: "(v is iterable and v is not string and v is not mapping)"}


def villa_values(rules: dict, said: dict, buttons: list) -> dict:
    """The values the villa sends its own messages with, from the alert desk's settings (`rules`: its rules.yaml),
    words (`said`: its words.yaml) and `buttons` (its skill.yaml): one dict, `chats`, `follow`, `layout`, `visit`.

    ⚠️ TOLD, NEVER WRITTEN INTO A FILE (owner, 2026-11-26): these were blocks of text in three villa files, pasted by
    hand after each release that changed one. The Agent tells them (VALUES_EVENT) from the villa's own skill; the
    files keep the shipped ones (shipped_values) for a villa the Agent never told."""
    from . import alert_routes, villa_recipients
    from .timeutil import MOMENT_FORMAT
    names = {w.lower(): r for words in (ROLE_WORDS, ROLE_SHORT) for r, w in words.items()}
    layout = {"role_of": names, "role_words": [[r, w] for r, w in ROLE_SHORT.items()], "and": AND,
              "priority_to": priority_to(rules), "icons": STAGE_ICONS, "words": STAGE_WORDS,
              "time_format": MOMENT_FORMAT, "status_break": STATUS_BREAK, "and_word": AND_WORD,
              "recipients": RECIPIENTS, "closed_title": title_with("", OVER_WORD), "over_title": OVER_TITLE_BEFORE}
    return {"chats": {p: [r for r in alert_routes.reaches(rules, p) if r in villa_recipients.HELPERS]
                      for p in alert_routes.PRIORITIES},
            "follow": alert_routes.follow(rules), "layout": layout, "visit": visit_words(said, buttons)}


def shipped_values() -> dict:
    """villa_values of the released alert desk (the starter folder): the first-install values the villa's files hold."""
    from .yaml_read import load as read_yaml
    read = {}
    for key, path in (("rules", ALERT_DESK_RULES), ("said", ALERT_DESK_WORDS), ("skill", ALERT_DESK_SKILL)):
        with open(path, encoding="utf-8") as f:
            read[key] = read_yaml(f) or {}
    return villa_values(read["rules"], read["said"], read["skill"].get("buttons") or [])


def values_now() -> dict | None:
    """villa_values of the villa's alert desk as it is now (its folder, rules.yaml with villa.rules.yaml on top); None
    when the villa has it not on — the villa keeps what it was told last."""
    from . import skill_settings, skill_words
    folder = skill_words.folder(ALERT_DESK)
    if not folder:
        return None
    rules = skill_settings.load(folder, "rules.yaml", first=("routes",))
    return villa_values(rules, skill_words.file(ALERT_DESK), skill_words.file(ALERT_DESK, "skill.yaml").get("buttons") or [])


def fingerprint(values: dict) -> str:
    """The values' short fingerprint: VALUES_SENSOR's state once the villa holds them."""
    import hashlib
    return hashlib.sha256(json.dumps(values, sort_keys=True, ensure_ascii=False).encode()).hexdigest()[:16]


def jinja_words() -> str:
    """The agent's words as the villa's own alert template reads them: the roles (every way a "To:" may name one, and
    how an alert card says it), whom each priority reaches (the alert desk's table), the stages' icons and words, and
    how a moment is written (timeutil.MOMENT_FORMAT, the clock of "Cleared on {time}.").

    ⚠️ ONE SET OF WORDS (architecture review, 2026-10-17): the template kept its own copy — "Owner & Facility Manager"
    after alert cards said "Owner & FM" (owner, 2026-10-16), so an alert read one way for a second, then the other once
    the agent took it over. The template is a second renderer by necessity (an alert never waits on the agent); its
    words are not.

    ⚠️ "TO:" BY PRIORITY IS THE DESK'S TABLE (owner, 2026-10-19, recommended and approved): every critical blueprint
    wrote "P1 → Owner, Facility Manager, else Facility Manager" by hand, so a changed people_roles made the villa's own
    message say one "To:" and the agent's rewrite another a second later. A rule now passes its priority (vm_priority).

    ⚠️ AS THE AGENT LAST TOLD THE VILLA (owner, 2026-11-26): each value is the shipped one (a villa the Agent never
    told), then the one VALUES_SENSOR holds — so a changed people_roles reaches the villa's "To:" with no file pasted."""
    lit = lambda v: json.dumps(v, ensure_ascii=False)   # noqa: E731
    layout = shipped_values()["layout"]
    told = ["{%- set vm_told = state_attr('" + VALUES_SENSOR + "', 'layout') if state_attr is defined else none -%}"]
    for k in LAYOUT_KEYS:
        told.append("{%- set vm_v = vm_told.get('" + k + "') if vm_told is mapping else none -%}"
                    "{%- set vm_" + k + " = vm_v if " + _IS[type(layout[k])].replace("v is", "vm_v is")
                    + " else vm_" + k + " -%}")
    return "\n".join([JINJA_BEGIN] + [f"{{%- set vm_{k} = {lit(layout[k])} -%}}" for k in LAYOUT_KEYS] + told + [JINJA_END])


def write_jinja(path: str = JINJA_FILE) -> bool:
    """The template's words block rewritten from `jinja_words`; True when it changed."""
    with open(path, encoding="utf-8") as f:
        src = f.read()
    a, b = src.index(JINJA_BEGIN), src.index(JINJA_END) + len(JINJA_END)
    new = src[:a] + jinja_words() + src[b:]
    if new != src:
        with open(path, "w", encoding="utf-8") as f:
            f.write(new)
    return new != src


PACKAGE_FILE = os.path.join(os.path.dirname(__file__), "..", "homeassistant", "packages", "vesta_message.yaml")
PACKAGE_BEGIN = "        # CHATS BY PRIORITY: written by vesta_shared.villa_files.package_chats — python -m vesta_shared.villa_files"
PACKAGE_END = "        # END CHATS BY PRIORITY"
#: The villa's sensor of the chats each priority reaches (package_chats): every VESTA rule sends to its attribute for
#: the rule's priority, never to a table of its own
CHATS_SENSOR = "sensor.vesta_chats_by_priority"


#: How a VESTA blueprint turns its "VESTA priority" input into the priority it sends with: its own P1–P4, else
#: ("Follow the VESTA Agent skill") the villa's copy of the alert desk's table (package_chats `follow`), else P1 —
#: the sensor missing reaches everyone, never no one. `{blueprint}`: the blueprint's file name. Each blueprint holds
#: this line (a blueprint has no include); tests/test_ha_message_layout.py drives it against desk.route_for.
FOLLOW_PRIORITY = ("{%- set p = (vesta_priority | default('', true) | string | upper) -%}"
                   "{%- set f = state_attr('" + "sensor.vesta_chats_by_priority" + "', 'follow') -%}"
                   "{%- set f = f if f is mapping else {} -%}"
                   "{{ p if p in ['P1', 'P2', 'P3', 'P4'] else ((f.get('blueprints') or {}).get('{blueprint}')"
                   " or f.get('critical_' if this.entity_id.startswith('automation.critical_') else 'other')"
                   " or 'P1') }}")


def package_chats() -> str:
    """The attributes of the villa's "VESTA chats by priority" sensor: for each priority, the notify entities of the
    lists of the roles it reaches (VALUES_SENSOR `chats`; each role's list is the agreement's helper), once each and
    only those the villa has; and `follow`, what "Follow the VESTA Agent skill" means (VALUES_SENSOR `follow`). Each
    reads the Agent's value the villa keeps, and the shipped one (alert_routes.follow, the starter alert desk) only on a villa
    the Agent never told.

    ⚠️ THE VILLA KNOWS, WITH OR WITHOUT THE AGENT (owner, 2026-11-04: every critical alert reaches Telegram and the
    tablet "with or without a running/configured agent"; "Follow VESTA Agent skill" kept, the villa holding its copy):
    8 rules kept their own copy of "P1 the owner and the facility manager, P2 the facility manager" and 4 a second
    field for a notice's people. They read this sensor now.

    ⚠️ A VALUE IS NEVER WRITTEN INTO A VILLA FILE (owner, 2026-11-26: "why do we need to edit the
    packages/vesta_message.yaml every time we do a change here?"): the table was this block's text, so making one rule
    P1 took an Agent release AND a hand edit of the villa's file. The Agent now tells the villa its values
    (VALUES_EVENT, villa_values); the block holds only the first-install ones."""
    from . import villa_recipients
    values = shipped_values()
    helpers = json.dumps({r: villa_recipients.HELPERS[r] for r in ROLES if r in villa_recipients.HELPERS})
    lines = [PACKAGE_BEGIN]
    for p in ("P1", "P2", "P3", "P4"):
        # the roles the priority reaches (the Agent's, else the shipped), each role's list read; with nobody in them
        # every Telegram chat of the villa; a priority that reaches no list (P3, P4: VESTA UI only) sends to no chat
        lines.append(f"          {p}: >-")
        lines.append("            {%- set a = state_attr('" + VALUES_SENSOR + "', 'chats') -%}"
                     "{%- set roles = a.get('" + p + "') if a is mapping and a.get('" + p + "') is list else "
                     + json.dumps(values["chats"][p]) + " -%}"
                     "{%- set hs = " + helpers + " -%}"
                     "{%- set ns = namespace(t=[]) -%}{%- for r in roles if r in hs -%}"
                     "{%- set ns.t = ns.t + ((states(hs[r]) | default('', true) | string).split(',') | map('trim')"
                     " | map('lower') | select('match', '^notify[.]') | list) -%}{%- endfor -%}"
                     "{%- set t = ns.t | select('in', states.notify | map(attribute='entity_id') | list) | unique"
                     " | list -%}"
                     "{{ [] if not (roles | select('in', hs) | list) else (t if t else"
                     " (integration_entities('telegram_bot') | select('match', '^notify[.]') | list)) }}")
    lines.append("          follow: >-")
    lines.append("            {%- set f = state_attr('" + VALUES_SENSOR + "', 'follow') -%}"
                 "{{ f if f is mapping else " + json.dumps(values["follow"], sort_keys=True) + " }}")
    lines.append(PACKAGE_END)
    return "\n".join(lines)


def write_package(path: str = PACKAGE_FILE) -> bool:
    """The package's chats-by-priority block rewritten from `package_chats`; True when it changed."""
    with open(path, encoding="utf-8") as f:
        src = f.read()
    a, b = src.index(PACKAGE_BEGIN), src.index(PACKAGE_END) + len(PACKAGE_END)
    new = src[:a] + package_chats() + src[b:]
    if new != src:
        with open(path, "w", encoding="utf-8") as f:
            f.write(new)
    return new != src


VISIT_FILE = os.path.join(os.path.dirname(__file__), "..", "homeassistant", "packages", "vesta_visit.yaml")
VISIT_BEGIN = "        # VISIT WORDS: written by vesta_shared.villa_files.package_visit_words — python -m vesta_shared.villa_files"
VISIT_END = "        # END VISIT WORDS"


_VISIT_SCRIPTS: dict[str, frozenset[str]] = {}


def visit_scripts(path: str = VISIT_FILE) -> frozenset[str]:
    """The scripts the villa's visit package defines ("script.vesta_visit_tell"): the only ones the Agent runs when a
    villa's event names its tell script (actions.Actions.tell_villa). None when the package cannot be read.

    ⚠️ THE AGREED SCRIPT, NEVER ANY SCRIPT AN EVENT NAMES (security audit 2026-12-25, A1-3): the name came from the
    event alone, so anything able to fire a `vesta_critical_event` on Home Assistant's bus made the Agent run a script
    of its choice, outside the Agent's rules for actions. The agreement is the package shipped beside this code: its
    `script:` block, read here, never a name written in the Agent."""
    import yaml
    if path in _VISIT_SCRIPTS:
        return _VISIT_SCRIPTS[path]
    try:
        with open(path, encoding="utf-8") as f:
            scripts = (yaml.safe_load(f) or {}).get("script")
    except (OSError, yaml.YAMLError, AttributeError):
        # ⚠️ A FAILED READ IS NOT REMEMBERED (review of 2026-12-25): kept, one read that failed refused every visit's
        # tell script until the agent started again. Read again at the next visit.
        return frozenset()
    found = frozenset(f"script.{name}" for name in scripts) if isinstance(scripts, dict) else frozenset()
    if found:
        _VISIT_SCRIPTS[path] = found
    return found


def visit_words(said: dict, buttons: list) -> dict:
    """What the villa's presence automation writes a visit with while VESTA is away, from the alert desk's words
    (`said`, its words.yaml) and `buttons` (its skill.yaml): `words` (the English of VISIT_WORDS), `buttons` (the
    desk's [option, label], in its order), `pressed` (each press as a line says it, pressed on Telegram), `closes`
    (the options that close an alert) and `moment` (timeutil.TIME_FORMAT, "Done on Telegram at 08:53 by Jm": a press is
    said on the alert's own day, its time alone, as VESTA says it — owner, 2026-11-07, #140)."""
    from .timeutil import TIME_FORMAT
    buttons = [b for b in buttons or [] if isinstance(b, dict) and b.get("option")]

    def pressed(b: dict) -> str:
        place = TAKEN_IN if b.get("takes") else PRESSED_ON_TELEGRAM.get(str(b["option"]))
        return place[ON_TELEGRAM] if place else f"{b['label']} {ON_PLACE[ON_TELEGRAM]}"
    return {"words": {k: str((said.get(k) or {}).get("en") or "") for k in VISIT_WORDS},
            "buttons": [[str(b["option"]), str(b["label"])] for b in buttons],
            "pressed": {str(b["option"]): pressed(b) for b in buttons},
            "closes": [str(b["option"]) for b in buttons if b.get("closes")],
            "moment": TIME_FORMAT}


def package_visit_words() -> str:
    """The attributes of the villa's "VESTA visit words" sensor (packages/vesta_visit.yaml): visit_words, as the
    Agent last told the villa (VALUES_SENSOR `visit`), else as shipped (a villa the Agent never told).

    ⚠️ A BLUEPRINT CANNOT READ A TEMPLATE'S VARIABLE (phase C of one visit, one story, 2026-11-06): the words were a
    `vm_visit_words` set inside vesta_message.jinja, which a blueprint's own templates never see (a variable set in an
    included file stays there). A sensor's attributes are read by every template; the words stay the desk's, told by
    the Agent (owner, 2026-11-26: never a value written into a villa file)."""
    lit = lambda v: json.dumps(v, ensure_ascii=False)   # noqa: E731
    lines = [VISIT_BEGIN]
    for key, value in shipped_values()["visit"].items():
        lines += [f"          {key}: >-",
                  "            {%- set v = state_attr('" + VALUES_SENSOR + "', 'visit') -%}"
                  "{%- set v = v.get('" + key + "') if v is mapping else none -%}"
                  "{{ v if " + _IS[type(value)] + " else " + lit(value) + " }}"]
    lines.append(VISIT_END)
    return "\n".join(lines)


def write_visit_words(path: str = VISIT_FILE) -> bool:
    """The visit package's words block rewritten from `package_visit_words`; True when it changed."""
    with open(path, encoding="utf-8") as f:
        src = f.read()
    a, b = src.index(VISIT_BEGIN), src.index(VISIT_END) + len(VISIT_END)
    new = src[:a] + package_visit_words() + src[b:]
    if new != src:
        with open(path, "w", encoding="utf-8") as f:
            f.write(new)
    return new != src


if __name__ == "__main__":
    print("vesta_message.jinja:", "words rewritten" if write_jinja() else "already up to date")
    print("vesta_message.yaml:", "chats by priority rewritten" if write_package() else "already up to date")
    print("vesta_visit.yaml:", "visit words rewritten" if write_visit_words() else "already up to date")
