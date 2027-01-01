"""AI tools: the one answer, for a chat, a report and the VESTA Agent page (0.6.42).

Three switches decide it, all in policy.yaml, all edited on the page (Rules › AI tools):

  ha_read_tools   the Home Assistant tools the AI may read with, name by name. Only a tool Home Assistant's
                  MCP server marks read-only can be on: anything that writes, restarts, installs or deletes
                  is "never available", whatever the file says. A tool a later HA MCP version adds is off
                  until someone switches it on.
  agent_tools     the agent's own tools a villa may switch off: web search (settings.web_search, kept where
                  it always was), faults for the facility manager, starting a report from a chat, reading its own activity.
                  The others are always on (the agent cannot work without them) or are decided elsewhere
                  (an action on the villa: "Allowed actions").
  tool_access     what the facility manager may make the AI use, by group (the owner: everything switched on).
                  Left out, a group is on, but the automations and the cameras (FM_OFF_BY_DEFAULT): those are the
                  facility manager's only when the file says true.

⚠️ WHO ASKS DECIDES, NEVER THE SKILL (owner, 2026-10-10: "the report skill shall never limit the tool access. Only
the user role shall control what is available, and the skill shall adjust to it"). A run gets what is switched on
for whoever triggered it (allowed_for): the owner everything, the facility manager — or anyone in the facility
manager's chat — less tool_access.fm. A skill's `tools:` list stops nothing: it says what the skill uses, so the AI
is told what this run lacks and works without it (unavailable), and the page offers to switch it on. Until 0.6.112
the list was the report's whole tool set (the weekly report skipped web search until the owner edited skill.yaml) and
a tool switched off stopped the skill's reports altogether.

⚠️ NOBODY ASKED: THE JOB'S OWN LIST DECIDES (security audit, 2026-12-25, A2-3; owner, 2026-12-25: "a report on a
schedule gets only the tools its skill lists, because nobody asked for it and so no role decides. A report a person
asks for keeps your rule unchanged"). Until now a scheduled report got every tool switched on, and text planted in
what it read (a device's name, a log line) could have it message every chat, raise faults and send Approve prompts. A
scheduled job's run has only the tools its skill lists (`tools:`), among those switched on, with the few a job cannot
work without (JOB_BASE): allowed_for_job. A skill with AI jobs that lists none says so on the page (health).

⚠️ ONE OWNER FOR "MAY THE AI USE THIS": tools.Toolbox builds only what allowed_for_*() returns, and the page
draws its switches from catalog() — the page keeps no copy of these tables.
"""
from __future__ import annotations

import json
import os
import re
from datetime import datetime, timedelta, timezone

from vesta_shared.limits import limit

from .places import title, where
from .policy import Policy

#: The groups the page shows Home Assistant's tools in, and the facility manager's switches use. A tool not
#: named here (a later HA MCP version's) is "other". Keys are policy.yaml's (tool_access.fm.<group>).
HA_GROUPS: dict[str, tuple[str, tuple[str, ...]]] = {
    "states": ("States and history", ("ha_get_state", "ha_get_history", "ha_search", "ha_eval_template",
                                      "ha_get_overview", "ha_get_operation_status")),
    "devices": ("Devices and areas", ("ha_get_entity", "ha_get_device", "ha_list_floors_areas", "ha_config_get_label",
                                      "ha_config_get_category", "ha_get_zone", "ha_config_list_groups",
                                      "ha_config_list_helpers", "ha_get_entity_exposure", "ha_get_integration")),
    "automations": ("Automations and scripts", ("ha_config_get_automation", "ha_get_automation_traces",
                                                "ha_config_get_script", "ha_config_get_scene", "ha_list_services",
                                                "ha_config_get_yaml")),
    "cameras": ("Cameras", ("ha_get_camera_image",)),
    "logs": ("Logs and health", ("ha_get_logs", "ha_get_system_health")),
    "lists": ("Lists and calendars", ("ha_get_todo", "ha_config_get_calendar_events")),
    "other": ("Other", ()),
}
#: What a person should know before switching a tool on (decision D5: the VESTA Agent user is an administrator).
NOTES = {
    "ha_eval_template": "needs an administrator account",
    "ha_get_logs": "needs an administrator account · the logbook and the villa system's own log, never an app's",
    "ha_get_automation_traces": "needs an administrator account",
    "ha_config_get_automation": "needs an administrator account",
    "ha_config_get_script": "needs an administrator account",
    "ha_config_get_yaml": "needs an administrator account · only the automations and schedules of the villa's package files",
    "ha_get_camera_image": "shows images of the villa",
}

CHOOSE, ELSEWHERE, ALWAYS = "choose", "elsewhere", "always"
#: Agent tools (the agent's own): key → (label, what it does, kind). `web_search` is Claude's WebSearch.
OWN: dict[str, tuple[str, str, str]] = {
    "web_search": ("Web search", "Claude's own search: weather warnings, manuals. Never used to decide an action.", CHOOSE),
    "create_ticket": ("Raise a fault for the facility manager", "Puts a fault in the Kiosk's Open issues; only a "
                                                                "person makes it a ticket. Acts on nothing.", CHOOSE),
    "start_job": ("Start a report when asked in a chat", "\"Send me the weekly report\": runs the report with its own "
                                                         "brain and limit.", CHOOSE),
    "agent_status": ("Read what the agent itself did", "For \"what did you do last night?\": jobs run, alerts followed, "
                                                       "actions, cost.", CHOOSE),
    "ha_call_service": ("Ask for an action on the villa", f"Decided by \"{title('acting')}\" and \"{title('actions')}\": "
                                                          "every action goes through those rules.", ELSEWHERE),
    "read_skill": ("Read a skill's instructions", "", ALWAYS),
    "run_skill_script": ("Run a skill's script", "Only the commands the skill lets the AI run.", ALWAYS),
    "save_file": ("Save a file for a skill's script", "A report's sentences, handed to its script.", ALWAYS),
    "send_message": ("Send a message or a report page", "In a chat it answers only that chat; a report reaches its "
                                                        "chat with it.", ALWAYS),
}
#: What the facility manager's switches cover: the Home Assistant groups, then the own tools they may lose.
ROLE_GROUPS = [(k, v[0]) for k, v in HA_GROUPS.items()] + [(k, OWN[k][0]) for k, v in OWN.items() if v[2] == CHOOSE]
#: The facility manager's groups that are OFF unless policy.yaml's tool_access.fm says true (security audit, 2026-12-25,
#: A2-6; owner, 2026-12-25: "the Facility Manager's automation and camera tools off by default"): an automation's or a
#: script's settings say how the villa is run and guarded, a camera shows the villa. Every other group is on unless the
#: file says false. ⚠️ ONE DEFAULT (fm_default): the decision (fm_denied), the Rules form and what it writes back
#: (ui.policy_doc) and the history's words (history) read it.
FM_OFF_BY_DEFAULT = frozenset({"automations", "cameras"})


def fm_default(group: str) -> bool:
    """What the facility manager has of `group` when policy.yaml's tool_access.fm does not name it."""
    return group not in FM_OFF_BY_DEFAULT


def fm_may(fm: dict | None, group: str) -> bool:
    """May the facility manager make the AI use `group`, by the file's tool_access.fm (`fm`): what it says, a real
    true or false; else the group's default."""
    said = (fm or {}).get(group)
    return said if isinstance(said, bool) else fm_default(group)


TOOL_NAME = re.compile(r"^[a-z][a-z0-9_]{1,60}$")
NEW_FOR_DAYS = 30
TOOLS_FILE = "ha_tools.json"


# ---------------------------------------------------------------------- Home Assistant's list
def group_of(name: str) -> str:
    return next((k for k, (_, names) in HA_GROUPS.items() if name in names), "other")


def readable(tool: dict) -> bool:
    """Only a tool the server marks read-only, and not destructive, can ever be switched on."""
    a = tool.get("annotations") or {}
    return a.get("readOnlyHint") is True and not a.get("destructiveHint")


def save_list(data_dir: str, server_tools: list[dict], server: str = "", now: datetime | None = None) -> None:
    """The server's tool list, for the page (which holds no Home Assistant token): written by the agent each
    time it reads the list (start, 01:30, "Read the list again"). Each tool keeps the day it was first seen."""
    now = now or datetime.now(timezone.utc)
    path = os.path.join(data_dir, TOOLS_FILE)
    old = read_list(data_dir) or {}
    seen = dict(old.get("first_seen") or {})
    first = old.get("first_list_at") or now.isoformat()
    for t in server_tools:
        seen.setdefault(t["name"], now.isoformat() if old else first)
    data = {"read_at": now.isoformat(), "server": server, "first_list_at": first, "first_seen": seen,
            "tools": [{"name": t["name"], "title": (t.get("annotations") or {}).get("title") or "",
                       "description": (t.get("description") or "").strip().split("\n")[0][:limit(
        "page.tool_description_chars", 240, unit="characters", group="text", lo=40, hi=4000,
        says="How much of a tool's description the Rules tab shows under its name.",
        reached="The description is cut there on the page.")],
                       "readable": readable(t)} for t in server_tools]}
    tmp = path + ".new"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(data, f)
    os.replace(tmp, path)


def read_list(data_dir: str) -> dict | None:
    try:
        with open(os.path.join(data_dir, TOOLS_FILE), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return None


def saved_server_tools(data_dir: str) -> list[dict] | None:
    """The saved list back in the server's own shape, for unavailable()/readable() on the page; None before the
    agent first read it. The one place that knows both shapes (save_list writes the other)."""
    listed = read_list(data_dir)
    return saved_server_tools_of(listed)


def saved_server_tools_of(listed: dict | None) -> list[dict] | None:
    """saved_server_tools of a list already read."""
    if not listed:
        return None
    return [{"name": t["name"], "annotations": {"readOnlyHint": bool(t.get("readable")), "title": t.get("title")}}
            for t in listed.get("tools") or []]


# ---------------------------------------------------------------------- what is on
def ha_on(policy: Policy, server_tools: list[dict]) -> set[str]:
    """The Home Assistant tools the AI may read with: named in policy.yaml, on the server, read-only."""
    by = {t["name"]: t for t in server_tools}
    return {n for n in policy.ha_read_tools if n in by and readable(by[n])}


def own_on(policy: Policy) -> set[str]:
    out = {k for k, v in OWN.items() if v[2] != CHOOSE}
    out |= {k for k, v in OWN.items() if v[2] == CHOOSE and k != "web_search" and policy.agent_tools.get(k, True)}
    if policy.behaviour.get("web_search"):
        out.add("web_search")
    return out


def switched_on(policy: Policy, server_tools: list[dict]) -> set[str]:
    return ha_on(policy, server_tools) | own_on(policy)


def fm_denied(policy: Policy) -> set[str]:
    """The groups (and own tools) the facility manager may not make the AI use."""
    fm = policy.tool_access.get("fm") or {}
    return {k for k, _ in ROLE_GROUPS if not fm_may(fm, k)}


def _without_groups(tools: set[str], denied: set[str]) -> set[str]:
    return {t for t in tools if t not in denied and not (t.startswith("ha_") and t != "ha_call_service"
                                                         and group_of(t) in denied)}


#: The asker of a scheduled job or an alert hook: nobody asked, everything switched on.
SYSTEM = "system"
#: A guest at the tablet (agent-contract.json conversation.profiles, ticket 21 of "One inbox"): ANSWERS ONLY (owner,
#: 2026-10-28: "VESTA must take no action for a guest") — never a tool that acts or asks for an approval (ACTS) — and
#: ⚠️ ONLY WHAT THE GUEST'S TABLET SHOWS (architecture review round 8: the guest's VESTA read the people and the motion
#: sensors the guest's screen hides): the tools of GUEST_TOOLS alone, the facility manager's refusals besides, every
#: device they read held to the agreement's guest `reads` (profiles.Reads, at read_guard.refused and in each answer).
GUEST = "guest"
#: The reading tools whose answer names each device it tells of (an `entity_id` on each record): the only ones an answer
#: can be held to what a person may see, record by record (tools.without_hidden), and the look-ups an action a person
#: asked for needs first (tools.Toolbox: a `direct` action still runs after them, after no other reading).
NAMES_ITS_DEVICES = frozenset({"ha_get_state", "ha_get_history", "ha_search", "ha_get_entity", "ha_list_floors_areas"})
#: A guest's tools: those alone, and the web. ⚠️ THE CODE MEETS THIS SENTENCE (security audit, 2026-12-25, A2-4): the
#: set also held the logs (the villa system's own log is free text; a logbook line may carry no device), the overview
#: (counts of every kind of device, the system's own details) and the skills' instructions (read_skill: each skill's
#: full procedure with the villa's settings filled in). A tool that writes free text about the villa (a template, a
#: device's or an automation's settings, the system's health, the agent's own record), a camera, a skill's script (which
#: reads what it likes) or a skill's instructions cannot be held to what the guest's tablet shows, and is not given.
GUEST_TOOLS = NAMES_ITS_DEVICES | {"web_search"}
#: The tools that act: an action on the villa (and its approval), a fault recorded, a report started.
ACTS = frozenset({"ha_call_service", "create_ticket", "start_job"})
#: The owner's alone. ⚠️ A TEMPLATE ANSWERS FREE TEXT OVER THE WHOLE VILLA (security audit, 2026-12-25, A2-6): no filter
#: can take a hidden device or who is home out of it, and what a template reads cannot be told from its text (it can
#: build a device's id from pieces, or walk every state), so refusing "templates that name a hidden device" would only
#: look like a rule. Whoever is not the owner does not have the tool: a set, checked where every run's tools are decided.
#: Each with why, in the words its note on the page ends with (note).
OWNER_ONLY_WHY = {"ha_eval_template": "its answer is free text, which cannot be held to what another role may see"}
OWNER_ONLY = frozenset(OWNER_ONLY_WHY)


def note(name: str) -> str:
    """What a person should know before switching the tool `name` on (NOTES); that it is the owner's alone is said
    from OWNER_ONLY itself, never typed beside it."""
    return " · ".join(n for n in (NOTES.get(name, ""), f"for the owner only: {OWNER_ONLY_WHY[name]}"
                                  if name in OWNER_ONLY else "") if n)
#: What every job's run has, whatever its skill lists: a job cannot do its work without them (OWN's ALWAYS).
JOB_BASE = frozenset(k for k, v in OWN.items() if v[2] == ALWAYS)


def allowed_for(policy: Policy, server_tools: list[dict], role: str | None, chat_id: int | None = None) -> set[str]:
    """What a run may use, from who triggered it alone: everything switched on for the owner and for SYSTEM; the
    facility manager loses what tool_access.fm refuses — and so does anyone in a GROUP listed for the facility manager
    (never more where facility managers read than the facility manager may use), or a person the policy does not know
    (role None). In a private chat the person's own role decides: the owner who is also listed as facility manager
    keeps the owner's tools there (before 0.12.128 their private chat, being the facility manager's chat, cut them)."""
    tools = switched_on(policy, server_tools)
    if role == SYSTEM:
        return tools
    fm_group = chat_id is not None and policy.roster.group_role(chat_id) == "fm"     # the group's role: Roster.group_role
    if role != "owner" or fm_group:
        tools = _without_groups(tools, fm_denied(policy)) - OWNER_ONLY
    if role == GUEST:
        tools = tools & GUEST_TOOLS
    return tools


def allowed_for_job(policy: Policy, server_tools: list[dict], role: str | None, chat_id: int | None,
                    lists: list[str] | None, audience: tuple[str, ...] = ()) -> set[str]:
    """What a skill's AI job may use (the module's note). Asked for in a chat (`role`: the asker's): what that person
    may use there, the skill's list limiting nothing (owner, 2026-10-10, kept 2026-12-25). On schedule (SYSTEM), for
    `audience` (the roles its messages go to): only what the skill lists (`lists`: its skill.yaml `tools:`; None: it
    lists none) and JOB_BASE, and the owner's own tools (OWNER_ONLY) only when it reports to the owner alone."""
    tools = allowed_for(policy, server_tools, role, chat_id)
    if role != SYSTEM:
        return tools
    tools &= set(lists or ()) | JOB_BASE
    return tools if set(audience) == {"owner"} else tools - OWNER_ONLY


def may_start_job(policy: Policy, server_tools: list[dict], person, chat_id: int | None) -> bool:
    """May this person start a job from this chat (the start_job tool, switched on for them here)? One answer for the
    AI's tool, the report buttons offered when the AI is unavailable, and a press on one (architecture review 5:
    the press asked only "registered?", so in a group anyone could press another's report button)."""
    return person is not None and "start_job" in allowed_for(policy, server_tools, person.role, chat_id)


#: A tool's state on a skill's page, in the agent's words (the page drew "not in the villa's system" itself, review scan 4)
STATE_WORDS = {"on": "on", "off": "off", "missing": "not in the villa's system", "never": "never available"}


def where_tools() -> str:
    """Where a skill's tools are switched, and what a tool switched off means for it: said by the agent, drawn by the
    page (the page's own sentence said a tool switched off made the skill "not working" — the rule the owner reversed
    on 2026-10-10)."""
    return (f"Switched on or off in {where('tools')}, for every skill at once. A tool switched off there is simply gone "
            "without: the skill runs, and its AI is told what this run lacks.")


def start_job_off(who: str = "you", lang: str = "en") -> str:
    """The one refusal of a report started from a chat by someone it is not switched on for — said to the person
    pressing a report button ("you", in the chat's `lang`) and to the AI about the person who asked ("this person"):
    two audiences, one sentence (architecture review scan 4: tools.py and app.py each worded it). Its words are
    press_words' (owner, 2026-12-14: a press is answered in the chat's language)."""
    from vesta_shared.press_words import press_answer
    return press_answer("report_off" if who == "you" else "report_off_them", lang, where=where("tool_roles"))


def health(policy: Policy, server_tools: list[dict] | None, skill, load_problem: str | None = None) -> dict:
    """Is this skill working, and what it goes without, in words — THE verdict on a skill's tools, for the page's list
    and the skill's page alike: {"ok", "problem", "line", "without", "tools", "where_tools"}. `skill` None: it did not
    load (`load_problem` says why; without one it was switched off). A loaded skill works: a tool it uses that the
    villa switched off is in `without` — said, offered to switch on, never a reason it stops (owner, 2026-10-10).

    `line`: what the skills list shows under the description and the skill page's "Skill tools" heading says — None
    when there is nothing to say (every tool on). `tools`: every tool of the skill, {tool, label, state, words, on}
    (None when skill.yaml lists none). ⚠️ THE PAGE DRAWS, IT COMPUTES NOTHING (architecture review scan 4, 2026-10-19):
    the skill page counted "N of M not available" itself over a missing or never-readable tool, which `without`
    deliberately leaves out, so the list and the page disagreed on the same skill."""
    if skill is None:
        problem = load_problem or "switched off"
        return {"ok": False, "problem": problem, "line": problem, "without": [], "tools": None, "where_tools": where_tools()}
    without = unavailable(policy, server_tools, skill)
    tools = None if getattr(skill, "tools", None) is None else _tools(policy, _listing(server_tools), skill)
    if tools is None:
        # ⚠️ NEVER QUIETLY (owner's question, 2026-12-25): a skill the owner wrote or edited whose skill.yaml has no
        # `tools:` keeps running on schedule, with nothing of the villa's system to read. Its reports are named here,
        # with what to write, on the skills list and on the skill's page.
        jobs = [str(j.get("name")) for j in getattr(skill, "schedule", None) or [] if j.get("prompt")]
        line = ("Its skill.yaml lists no tool." if not jobs else
                f"Its skill.yaml lists no tool: on schedule {', '.join(jobs)} "
                f"{'reads' if len(jobs) == 1 else 'read'} nothing of the villa's system. Add a tools: line to its "
                "skill.yaml naming the tools it uses (asked for in a chat, it has the asker's tools as before).")
    elif not tools:
        line = "None: the AI needs no tool of its own for this skill."
    elif not without:
        line = None
    else:
        line = "Works without a tool switched off." if len(without) == 1 else f"Works without {len(without)} tools switched off."
    return {"ok": True, "problem": None, "line": line, "without": without, "tools": tools, "where_tools": where_tools()}


def _tools(policy: Policy, listed: dict[str, dict] | None, skill) -> list[dict]:
    """Each tool of the skill, and whether the AI has it here (tool_state), with the state's words."""
    out = []
    for t in getattr(skill, "tools", None) or []:
        state, name = tool_state(policy, listed, t)
        out.append({"tool": t, "label": name, "on": state == "on", "state": state, "words": STATE_WORDS[state]})
    return out


def switch_on(form: dict, tool: str) -> dict:
    """The Rules form's sections that switch `tool` on (a skill's "Switch … on"), from the form as it is now
    (ui.policy_doc.to_form): Home Assistant's in ha_read_tools, the agent's own in agent_tools — web search
    included, written to settings.web_search by apply_form. The page wrote this itself before (review 8)."""
    if tool in OWN:
        return {"agent_tools": {**form["agent_tools"], tool: True}}
    return {"ha_read_tools": form["ha_read_tools"] if tool in form["ha_read_tools"] else [*form["ha_read_tools"], tool]}


def _listing(server_tools: list[dict] | None) -> dict[str, dict] | None:
    """The server's tools as the saved list holds them: {name: {"title", "readable"}}; None when not known."""
    if server_tools is None:
        return None
    return {t["name"]: {"title": _title(t), "readable": readable(t)} for t in server_tools}


def tool_state(policy: Policy, listed: dict[str, dict] | None, tool: str) -> tuple[str, str]:
    """Where one tool a skill uses stands here, and its name as the page says it: "on", "off" (the villa switched it
    off — Rules turns it on), "missing" (this Home Assistant does not have it) or "never" (it changes the villa: never
    the AI's to read with). `listed`: the server's tools ({name: {title, readable}}), None when not known yet — a Home
    Assistant tool is then judged by the switch alone.

    ⚠️ ONE ANSWER (architecture review scan 3, 2026-10-19): the skill's page asked needs() (the saved list's shape) and
    health() (the server's shape) and the two told a missing tool and an unreadable one apart differently."""
    if tool in OWN:
        return ("on" if OWN[tool][2] != CHOOSE or tool in own_on(policy) else "off"), OWN[tool][0]
    if listed is not None and tool not in listed:
        return "missing", tool
    t = (listed or {}).get(tool) or {}
    name = t.get("title") or tool
    if listed is not None and not t.get("readable"):
        return "never", name
    return ("on" if tool in policy.ha_read_tools else "off"), name


def unavailable(policy: Policy, server_tools: list[dict] | None, skill, allowed: set[str] | None = None) -> list[dict]:
    """The tools this skill uses (skill.yaml `tools:`) that a run goes without, in plain words: those THE VILLA
    switched off (with what turns each back on: `fix`), and — given `allowed`, a run's own tools — those this asker
    may not use here. [] when it has them all. A tool this Home Assistant does not have, or that changes it, is not
    listed: the AI simply goes without it (needs() shows it on the page). Read from tool_state."""
    listed = _listing(server_tools)
    out = []
    for t in getattr(skill, "tools", None) or []:
        state, name = tool_state(policy, listed, t)
        own = t in OWN
        if own and OWN[t][2] != CHOOSE:
            continue
        said = f"\"{name}\"" if own else f"\"{name}\" ({t})"
        if state == "off":
            out.append({"tool": t, "label": name, "fix": "own" if own else "ha",
                        "why": f"It uses {said}, switched off in {where('tools')}."})
        elif state == "on" and allowed is not None and t not in allowed:
            out.append({"tool": t, "label": name, "fix": None,
                        "why": f"{said} is not one of this run's tools (who asked, or who it reports to, decides)."})
    return out


def needs(policy: Policy, listed: dict | None, skill) -> list[dict]:
    """Skills → "Skill tools": each tool of the skill, and whether the AI has it here, from the SAVED list's shape
    (read_list): health()'s `tools` rows, for a caller holding that shape."""
    by = {t["name"]: t for t in (listed or {}).get("tools") or []} or None
    return _tools(policy, by, skill)


def listing(server_tools: list[dict] | None) -> dict[str, dict] | None:
    """The server's tools as tool_state() reads them (the page's setup preview judges a skill's tools by it)."""
    return _listing(server_tools)


def _title(tool: dict) -> str:
    return (tool.get("annotations") or {}).get("title") or tool.get("title") or tool["name"]


def label(tool: str, listed: dict[str, dict] | None = None) -> str:
    """A tool's name as the page says it."""
    if tool in OWN:
        return OWN[tool][0]
    t = (listed or {}).get(tool)
    return (t.get("title") if t else None) or tool


# ---------------------------------------------------------------------- the page
def catalog(policy: Policy, listed: dict | None, usage: dict[str, int], now: datetime | None = None) -> dict:
    """Rules › AI tools: the switches as the page draws them, from the list the agent saved."""
    now = now or datetime.now(timezone.utc)
    tools = (listed or {}).get("tools") or []
    first_list = (listed or {}).get("first_list_at") or ""
    seen = (listed or {}).get("first_seen") or {}

    def is_new(name: str) -> bool:
        at = seen.get(name) or ""
        try:
            return bool(at) and at > first_list and now - datetime.fromisoformat(at) < timedelta(days=NEW_FOR_DAYS)
        except ValueError:
            return False

    groups = {k: {"key": k, "label": v[0], "tools": []} for k, v in HA_GROUPS.items()}
    never = []
    for t in sorted(tools, key=lambda t: t["name"]):
        row = {"name": t["name"], "title": t.get("title") or t["name"], "description": t.get("description") or "",
               "note": note(t["name"]), "on": t["name"] in policy.ha_read_tools, "new": is_new(t["name"]),
               "used": usage.get(t["name"], 0)}
        if t.get("readable"):
            groups[group_of(t["name"])]["tools"].append(row)
        else:
            never.append(row)
    named = {t["name"] for t in tools}
    server = saved_server_tools_of(listed) or []
    guest = allowed_for(policy, server, GUEST) if server else set()
    return {
        "read_at": (listed or {}).get("read_at"), "server": (listed or {}).get("server") or "",
        "count": len(tools), "on": sum(1 for t in tools if t.get("readable") and t["name"] in policy.ha_read_tools),
        "new_off": sum(1 for g in groups.values() for t in g["tools"] if t["new"] and not t["on"]),
        "groups": [g for g in groups.values() if g["tools"]],
        "never": never,
        # named in the file, but this server has no such tool (an older or newer HA MCP): shown, never guessed
        "unknown": [n for n in policy.ha_read_tools if tools and n not in named],
        # `code`: the name it has for the AI — web search is Claude's own WebSearch (the page wrote that, review 9)
        "own": [{"key": k, "code": "WebSearch" if k == "web_search" else k, "label": v[0], "description": v[1], "kind": v[2],
                 "used": usage.get(k, 0)} for k, v in OWN.items()],
        # `from`: the tab each row's switch comes from (owner, 2026-10-19: "11 rows here, 9 Agent tools there — are you
        # mixing them?"). The table is the villa system tools' groups plus the Agent tools a role may lose; it says which.
        "roles": [{"key": k, "label": lab, "from": title("agent_tools" if k in OWN else "ha_tools"),
                   # the Guest column: what a guest's run keeps of the row, from allowed_for itself (never a copy)
                   "guest": sorted(guest & ({k} if k in OWN else set(HA_GROUPS[k][1])))} for k, lab in ROLE_GROUPS],
    }
