"""The VESTA Agent page's places: what each section is called, and where it is.

⚠️ ONE NAME PER PLACE (owner, 2026-10-08: "all the titles and sub-titles consistent between the views, so the user
knows what shows what, and where it is linked to"). A card, a tab or a section is named HERE, once: the page's titles
and tabs read this table (the server writes it into the page), and so does every sentence that sends the reader
somewhere ("switched off in Rules › AI tools"), on the page, in a chat, in the change history and in policy.FIELDS.
Before this table the same tools were "What the AI can use" in Rules and "Tools used by the Skill" on a skill, and
"Overview › Changes" sent the reader to a card titled "Changes made on these pages".

The words: "the agent" is the VESTA Agent, the program; "the AI" is the model it asks; a TOOL is what the AI may
call (Home Assistant's, or the agent's own); an ACTION is a change on the villa, which a person approves.
"""

from __future__ import annotations

import re

#: the page's top tabs: key (its address, #rules) → its name. index.html is filled from it (architecture review 9: the
#: names were typed there, and again as the first word of every place below — checked against this at import)
# "limits": the Limits tab (owner, 2026-10-20: every limit on one page, perhaps for a while only — ui/limits_tab.py)
# "knowledge": what the agent knows of the villa and keeps outside policy.yaml (owner, 2026-10-30: "the Rule tab
# exclusively contain feature defined in the policy.yaml file", the rest in ONE dedicated tab — ui/static/knowledge.js)
# "automations": the villa's package automations and their settings (owner, 2027-01-02: package_automations.py)
TABS = {"overview": "Overview", "rules": "Rules", "automations": "Automations", "knowledge": "Knowledge", "skills": "Skills", "costs": "Costs",
        "limits": "Limits"}

#: key → (the title the page shows, the place it sits in: a top tab, or "Tab › Card")
PLACES: dict[str, tuple[str, str]] = {
    # Overview
    "last_day": ("Scheduled Jobs (Last {hours} Hours)", "Overview"),
    "changes": ("Change Log", "Overview"),
    "setup": ("Configuration Transfer", "Overview"),
    "setup_out": ("Export Configuration", "Overview › Configuration Transfer"),
    "setup_in": ("Import Configuration", "Overview › Configuration Transfer"),
    # Rules
    "acting": ("Action Authorization", "Rules"),
    "ai": ("AI Profiles and Limits", "Rules"),
    "people": ("Users and Roles", "Rules"),
    "actions": ("Permitted Actions", "Rules"),
    "protected": ("Protected Devices", "Rules"),
    "tools": ("AI Tools", "Rules"),
    "ha_tools": ("Villa System Tools", "Rules › AI Tools"),
    "agent_tools": ("Agent Tools", "Rules › AI Tools"),
    "tool_roles": ("Role Permissions", "Rules › AI Tools"),
    # Knowledge: each device the agent reads power or energy for, what it is (its kind: vesta_shared.asset_kinds) and the
    # helpers that belong to it (its links: vesta_shared.asset_links), guessed or chosen. ⚠️ ONE LIST (owner, 2026-11-11:
    # "Device kinds" and "Device links" were two tabs of the same devices, "too intricate"; owner, 2026-10-28: a picker,
    # never typed JSON)
    "devices": ("Devices", "Knowledge"),
    # the VESTA Kiosk's devices unavailable by design, as the agent was last told them (shown, never edited here)
    "asleep": ("Asleep between reports", "Knowledge"),
    # the alert cards' sentences kept translated (phrases.py), and Forget Translations
    "translations": ("Translations", "Knowledge"),
    # Skills (owner, 2026-10-08: short names like the others — "Skill tools" beside "AI tools" and "Agent tools")
    "skill_about": ("General Information", "Skills"),
    "skill_files": ("Files", "Skills"),
    "skill_compare": ("Version Comparison", "Skills"),
    # "{skill}": the open skill's name (owner, 2026-10-08: "When the reports skill runs"), left out where no skill is
    "skill_when": ("{skill} Execution Triggers", "Skills › General Information"),
    "skill_commands": ("Skill Commands", "Skills › General Information"),
    "skill_tools": ("Skill Tools", "Skills › General Information"),
    # Costs
    "cost": ("AI Cost", "Costs"),
    "cost_day": ("Cost per Day", "Costs › AI Cost"),
    "cost_split": ("Cost Breakdown", "Costs"),
    "by_job": ("By Job", "Costs › Cost Breakdown"),
    "by_model": ("By Model", "Costs › Cost Breakdown"),
    "runs": ("AI Runs", "Costs"),
    "every_run": ("Run Register", "Costs › AI Runs"),
    "tools_called": ("Tool Usage", "Costs › AI Runs"),
}


assert all(place.split(" › ")[0] in TABS.values() for _, place in PLACES.values()), "a place outside the top tabs"

#: the order of a tab's sections, top to bottom, by place key (architecture review 9: the order was a line of code,
#: and every "move X below Y" edited it and the test that quoted it). The page draws its sections in this order.
ORDER = {
    "rules": ["acting", "people", "actions", "protected", "ai", "tools"],   # AI tools below AI brains (owner, 2026-10-08)
    # the two cards above the devices (owner, 2026-10-31: "Asleep between reports" and "Translations" read without a tap)
    "knowledge": ["asleep", "translations", "devices"],
}
assert all(k in PLACES for keys in ORDER.values() for k in keys), "an ordered section with no place"


def title(key: str, **names: str) -> str:
    """A place's title; a {slot} is filled from `names`, or left out with its space ("Execution Triggers")."""
    return re.sub(r"\{(\w+)\} ?", lambda m: f"{names[m.group(1)]} " if names.get(m.group(1)) else "", PLACES[key][0])


def where(key: str) -> str:
    """The way a sentence sends the reader there: "Rules › AI tools"."""
    return f"{PLACES[key][1]} › {title(key)}"


#: the page itself, as a sentence names it to someone in a chat
PAGE = "VESTA Agent page"


def tab(key: str) -> str:
    """The way a sentence sends the reader to a whole tab: "VESTA Agent page › Skills". ⚠️ EVERY SENTENCE NAMING A
    PLACE GOES THROUGH HERE (architecture review scan 4, 2026-10-19): four sentences in ai_jobs, app and skills wrote
    "VESTA Agent page → Rules → AI jobs" by hand — one named a card that no longer exists (tests/test_places_named.py)."""
    return f"{PAGE} › {TABS[key]}"
