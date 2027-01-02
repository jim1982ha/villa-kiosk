"""The VESTA Agent's UI: policy.yaml and the skills, edited from Home Assistant's sidebar.

It runs as its own process beside the agent (the manifest's `ui`), so a file
that stops the agent can still be fixed here. It never holds a secret: the host
gives it the folders, the port and nothing else.

⚠️ EVERY SAVE IS CHECKED BY THE AGENT'S OWN RULES before it is written:
policy.problems() for policy.yaml, the skill parser (skills.parse_skill) for a skill,
Python's own compiler for a script. The UI cannot write a file the agent would
refuse or misread. A save names the version it started from (`rev`); if the
file changed since (someone else, Studio Code Server), it is refused, never
overwritten.

⚠️ WHO MAY CONNECT. In the Home Assistant app only Home Assistant's Ingress
gateway (172.30.32.2), which lets only signed-in administrators through (the
app's `panel_admin`). Not even a process inside the container: a skill script
must not be able to edit the rules that bind it. Standalone: loopback only.
"""
from __future__ import annotations

import asyncio
import json
import logging
import os
from datetime import datetime, timezone
from html import escape

import yaml
from aiohttp import web
from vesta_shared.limits import limit

from .. import __version__, requests_box, status, tool_access
from ..config import STARTER_DIR, Settings
from ..history import History, file_change
from ..places import ORDER, PLACES, TABS
from ..skills import (FILE_NAME, REQUIRED_FILES, SKILL_NAME, TRASH, VILLA_CHOICES, Skills, skill_paths, switch_command,
                      to_trash)
from ..state import State
from . import kinds, links, setup_copy
from .changes import PageFiles, Refused, _read, _write, page_policy, rev, rules_problems, undoable
from .limits_tab import LimitsTab, ref as limits_ref
from .policy_doc import apply_form, to_form

log = logging.getLogger("vesta.ui")

HERE = os.path.dirname(os.path.abspath(__file__))
#: the page's places (one name per place, places.py), as the page reads them: "</" escaped, so no name can close the tag
PLACES_JSON = json.dumps({"places": PLACES, "order": ORDER}).replace("</", "<\\/")
STATIC = os.path.join(HERE, "static")
INGRESS_GATEWAY = "172.30.32.2"
MAX_FILE = 512 * 1024
MAX_SETUP = 6 * 1024 * 1024            # an imported setup (a zip of skills and rules), base64 in its JSON body

NEW_SKILL_MD = """---
name: {name}
description: What this skill is for, in one line.
---

# {name}

What the agent should know and do with this skill, in plain words.
"""
NEW_SKILL_YAML = """description: What this skill is for, in one line.
# scripts:            the scripts in scripts/ the agent may run, and their options
#   check.py:
#     flags: {--what: text}
# schedule:           when the agent does this skill's job on its own
#   - when: "Mon 08:00"
#     prompt: >-
#       What to do at that time.
"""

















def last_day_hours() -> int:
    """How far back Overview's scheduled jobs go (owner, 2026-10-24: "the last 24 hours" was written, not set)."""
    return limit("page.last_day_hours", 24, unit="hours", group="text", lo=1, hi=168,
                 says="Period of scheduled jobs displayed on the Overview tab.",
                 reached="Earlier runs are not listed.", told="")


def tool_usage_days() -> int:
    """How far back Rules › AI tools counts each tool's uses ("used N× in D days")."""
    return limit("page.tool_usage_days", 7, unit="days", group="text", lo=1, hi=90,
                 says="Period for calculation of tool usage on the Rules tab.",
                 reached="Earlier use is not counted.", told="")


#: how long the page waits for the agent to take a request of the Automations tab up (core.js `follow` says so at 30 s)
PAGE_WAITS_S = 25

class UI:
    def __init__(self, settings: Settings, deployment: str = "ha_app"):
        self.s = settings
        self.allowed = {INGRESS_GATEWAY} if deployment == "ha_app" else {"127.0.0.1", "::1"}
        self.skills = Skills(settings.skills_dir, os.path.join(STARTER_DIR, "skills"),
                             off=lambda: page_policy(settings.policy_path, settings.pack_path).skills_off)
        self.history = History(settings.history_path)
        self.files = PageFiles(settings, self.history)     # every write, checked and recorded (changes.py)
        self.limits = LimitsTab(settings, self.files)      # the Limits tab: each value saved where it lives

    # ------------------------------------------------------------------ plumbing
    def app(self) -> web.Application:
        a = web.Application(middlewares=[self.guard], client_max_size=MAX_SETUP * 4 // 3 + 64 * 1024)
        r = a.router
        r.add_get("/", self.index)
        r.add_static("/static/", STATIC, follow_symlinks=False)
        # the same files under a path that names the version: a cache that ignores "?v=" (a proxy's setting)
        # cannot ignore a path — 0.12.2/0.12.3 still got old code with ?v= on the villa
        r.add_static(f"/static/{__version__}/", STATIC, follow_symlinks=False)
        r.add_get("/api/overview", self.overview)
        r.add_post("/api/client-error", self.client_error)
        r.add_get("/api/rules", self.rules_view)
        r.add_get("/api/policy", self.policy_get)
        r.add_put("/api/policy/form", self.policy_form)
        r.add_put("/api/policy/text", self.policy_text)
        r.add_post("/api/jobs/missing", self.jobs_add_missing)
        r.add_post("/api/translations/forget", self.translations_forget)
        r.add_get("/api/costs", self.costs)
        r.add_get("/api/knowledge", self.knowledge_view)
        r.add_put("/api/kinds", self.kinds_put)
        r.add_put("/api/links", self.links_put)
        r.add_post("/api/automations/{do}", self.automations_ask)
        r.add_get("/api/automations/answers/{rid}", self.automations_answer)
        r.add_get("/api/limits", self.limits_get)
        r.add_put("/api/limits", self.limits_put)
        r.add_get("/api/skills", self.skills_list)
        r.add_post("/api/skills", self.skill_create)
        r.add_post("/api/skills/import", self.skill_import)
        r.add_delete("/api/skills/{name}", self.skill_delete)
        r.add_get("/api/skills/{name}/files", self.skill_files)
        r.add_get("/api/skills/{name}/file", self.file_get)
        r.add_put("/api/skills/{name}/file", self.file_put)
        r.add_delete("/api/skills/{name}/file", self.file_delete)
        # 0.6.42: what the AI can use, a fuller Skills tab, copying a setup, the changes and their Undo
        r.add_post("/api/tools/refresh", self.tools_refresh)
        r.add_post("/api/tools/on", self.tool_on)
        r.add_get("/api/skills/{name}", self.skill_detail)
        r.add_put("/api/skills/{name}/on", self.skill_on)
        r.add_put("/api/skills/{name}/commands", self.skill_commands)
        r.add_get("/api/skills/{name}/compare", self.skill_compare)
        r.add_post("/api/skills/{name}/keep", self.skill_keep)
        r.add_post("/api/skills/{name}/take-release", self.skill_take_release)
        r.add_post("/api/skills/{name}/try", self.skill_try)
        r.add_get("/api/tries/{rid}", self.try_result)
        r.add_get("/api/history", self.history_list)
        r.add_post("/api/history/{id}/undo", self.history_undo)
        r.add_post("/api/setup/export", self.setup_export)
        r.add_post("/api/setup/import", self.setup_import)
        return a

    @web.middleware
    async def guard(self, request: web.Request, handler):
        if request.remote not in self.allowed:
            log.warning("UI: refused a connection from %s (only Home Assistant's sidebar may connect)", request.remote)
            return web.json_response({"problems": ["Access permitted only from the sidebar of the villa's system."]}, status=403)
        # A write must come from this page's own script: a JSON body and our header. A form
        # posted by another site (with the admin's Home Assistant session) carries neither.
        if request.method not in ("GET", "HEAD") and (
                request.headers.get("X-Vesta-UI") != "1" or request.content_type != "application/json"):
            return web.json_response({"problems": ["Request refused: unauthorized source."]}, status=403)
        try:
            resp = await handler(request)
        except Refused as e:
            return web.json_response({"problems": e.problems}, status=e.status)
        resp.headers["Content-Security-Policy"] = (
            "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; "
            "connect-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'")
        resp.headers["X-Content-Type-Options"] = "nosniff"
        resp.headers["Cache-Control"] = "no-store"
        return resp

    async def index(self, _request):
        # ⚠️ THE FILES' ADDRESSES CARRY THE VERSION (static/app.js?v=0.6.1): after an update no copy kept
        # anywhere between the app and the screen (Home Assistant's frame, a phone's web view) can serve
        # the previous page's code with the new data — seen on 0.12.0: no banner, no AI jobs card.
        with open(os.path.join(STATIC, "index.html"), encoding="utf-8") as f:
            html = f.read().replace("{static}", f"static/{__version__}").replace("{places}", PLACES_JSON)
        for key, name in TABS.items():                  # the top tabs' names (places.TABS)
            html = html.replace("{tab:%s}" % key, name)
        # The header's version. Short, on the title's line (owner, 2026-10-03): the app's version, and the channel
        # when it is not the released one; the whole statement stays one hover/long-press away. Written here so
        # every tab shows it: the Overview tab filled it, and a page opened on another tab had none.
        app = os.environ.get("VESTA_APP_VERSION", "")
        ver = f"v{app or __version__}" + (f" · {self.s.instance}" if self.s.instance and self.s.instance != "prod" else "")
        title = (f"app {app} · " if app else "") + f"agent {__version__} · {self.s.instance}"
        html = html.replace("{ver_title}", escape(title, quote=True)).replace("{ver}", escape(ver))
        log.info("UI: page opened (agent %s)", __version__)
        return web.Response(text=html, content_type="text/html")

    async def client_error(self, request):
        body = await request.json()
        log.warning("UI: page error: %s (%s)", str(body.get("message") or "")[:300], str(body.get("agent") or "")[:120])
        return web.json_response({"ok": True})

    # ------------------------------------------------------------------ a moment, as the page shows it
    def _said(self, value, **how):
        """A stored moment or day in the villa's time, written as every message writes it ("10/11/2026 07:57":
        timeutil.said, the agreement's format). None stays None.

        ⚠️ SAID HERE, NEVER BY THE PAGE (owner's UI scan, 2026-11-10): the page turned the stored UTC moments into words
        itself, in the browser's own zone and country format: a phone abroad read "11/10/26, 1:57 AM" for a job whose
        message said "10/11/2026 07:57". An unknown zone: the moment's own (UTC), as the Costs tab's days."""
        from zoneinfo import ZoneInfo
        from vesta_shared.timeutil import said
        try:
            zone = ZoneInfo(self.s.timezone)
        except Exception:  # noqa: BLE001 — an unknown zone: the moment as it was stored
            zone = None
        return said(value, zone, **how)

    # ------------------------------------------------------------------ overview
    async def overview(self, _request):
        pol = rules_problems(_read(self.s.policy_path).decode("utf-8", "replace"))
        report, unreachable = None, []
        if os.path.exists(self.s.state_path):
            try:
                from ..scheduler import job_label
                skills = self.skills.all()
                st = State(self.s.state_path)
                unreachable = status.unreachable(st, page_policy(self.s.policy_path, self.s.pack_path))
                report = status.report(st, self.s.store_path, last_day_hours(), label=lambda k: job_label(k, skills))
                report["scheduled_jobs"] = [{**j, "at": self._said(j["at"])} for j in report["scheduled_jobs"]]
            except Exception as e:  # noqa: BLE001 — the overview shows what it can
                log.warning("UI: the agent's records could not be read (%s)", type(e).__name__)
        return web.json_response({"policy_problems": pol, "skills": self._skill_rows(), "last_24h": report,
                                  # how far back Overview's scheduled jobs go: a setting, its value said with its link
                                  "last_hours": {"value": last_day_hours(), "ref": limits_ref({"src": "code", "key": "page.last_day_hours"})},
                                  "unreachable": unreachable,
                                  "jobs_not_set": [j["name"] for j in self._jobs() if not j["skill_ai"]],
                                  "setup": setup_copy.offer()})

    # ------------------------------------------------------------------ AI jobs
    def _jobs(self) -> list[dict]:
        """The AI jobs the skills declare, and whether policy.yaml sets their skill's one brain and one limit per run
        (owner, 2026-10-20; else they do not run). `skill_ai`: that pair as the jobs run with it, None when not set;
        `skill_default`: what "Add them" gives the skill (its skill.yaml jobs_default)."""
        from ..skills import ai_jobs, job_owners, job_starters
        from vesta_shared.when import Spec
        pol = page_policy(self.s.policy_path, self.s.pack_path)
        every = self.skills.all()
        owners, starters = job_owners(every), job_starters(every)
        listed = {t["name"]: t for t in (tool_access.read_list(self.s.data_dir) or {}).get("tools") or []}
        return [{"name": j["name"], "skill": sk.name, "when": j["when"], "to": j.get("to"),
                 "when_words": Spec.parse(j["when"]).words(), "runs_per_month": Spec.parse(j["when"]).per_month(),
                 "on_request": j.get("on_request", False), "description": j.get("description") or "",
                 "skill_ai": pol.skill_setting(sk.name, owners, starters),
                 "skill_default": starters.get(sk.name) or {"brain": "auto", "limit_usd": 1.0},
                 # Rules › AI brains and limits › "AI tools": its skill's list (None: everything switched on)
                 "tools": None if sk.tools is None else [tool_access.label(t, listed) for t in sk.tools]}
                # ⚠️ NOT THE ALERT CARDS' TRANSLATION (owner, 2026-10-23: "I shall not see a dedicated Job for this"):
                # it runs with the Chat answers' brain and limit (turn.translation_terms), so it is never listed, set
                # or added here — what it keeps is `_translations`, Knowledge › Translations
                for sk, j in ai_jobs(every)]

    def _translations(self) -> dict[str, int] | None:
        """How many sentence patterns of the alert cards are kept translated, per language — what "Forget
        Translations" (Knowledge › Translations) forgets; None when no skill translates
        its alert cards (no line)."""
        from ..skills import translators
        return self._translations_kept() if translators(self.skills.all()) else None

    def _translations_kept(self) -> dict[str, int]:
        if not os.path.exists(self.s.state_path):
            return {}
        try:
            return State(self.s.state_path).translations_kept()
        except Exception as e:  # noqa: BLE001 — the row shows without its count
            log.warning("UI: the alert translations kept could not be read (%s)", type(e).__name__)
            return {}

    async def translations_forget(self, request):
        """"Forget Translations" (Knowledge › Translations): every sentence pattern
        kept translated — and every failure remembered — of one language, or of all; the next cards ask the AI again
        (phrases.Phrases.forget). Not a file: nothing to undo, the AI translates them again."""
        from ..phrases import Phrases
        from ..policy import LANGUAGES
        lang = (await request.json()).get("lang")
        if lang is not None and lang not in LANGUAGES:
            raise Refused(["Language not found."])
        if not os.path.exists(self.s.state_path):
            return web.json_response({"forgot": 0, "kept": {}})
        st = State(self.s.state_path)
        n = Phrases(st).forget(lang)
        log.info("UI: %d alert card translations forgotten (%s)", n, lang or "every language")
        return web.json_response({"forgot": n, "kept": st.translations_kept()})

    async def jobs_add_missing(self, _request):
        """The banner's "Add them": every skill whose AI jobs policy.yaml does not set gets its starter brain and limit
        per run (skill.yaml jobs_default) — written here, through the same checks as a save."""
        missing = [j for j in self._jobs() if not j["skill_ai"]]
        if not missing:
            return web.json_response({"ok": True, "added": []})
        settings = to_form(self.files.policy_now()[0])["settings"]
        settings["skill_ai"] = {**(settings.get("skill_ai") or {}),
                                **{j["skill"]: dict(j["skill_default"]) for j in missing}}
        names = [j["name"] for j in missing]
        self.files.edit_policy({"settings": settings}, f"AI jobs configured: {', '.join(names)}")
        return web.json_response({"ok": True, "added": names})

    # ------------------------------------------------------------------ what the AI cost
    async def costs(self, request):
        """The Costs tab: every AI run of the last `days` (7, 30 or 90), from the agent's own records."""
        from zoneinfo import ZoneInfo
        from ..routing import Routing
        days = request.query.get("days", "7")
        days = int(days) if days in ("7", "30", "90") else 7          # the Costs tab opens on the last 7 days
        if not os.path.exists(self.s.state_path):
            return web.json_response({"days": days, "runs": [], "none": True})
        try:
            zone = ZoneInfo(self.s.timezone)
        except Exception:  # noqa: BLE001 — an unknown zone: UTC days
            zone = None
        route = Routing(page_policy(self.s.policy_path, self.s.pack_path))
        from ..policy import profile_labels
        from vesta_shared.knowledge_pack import KnowledgePack
        pack = KnowledgePack.read(self.s.pack_path)        # a step names a device as the pack does; none yet: its id
        from ..skills import job_owners
        # an AI job's skill, for its words (skills.job_title); an alert card's translation is the chat replies' own
        # (status.ALERT_TRANSLATION)
        owners = job_owners(self.skills.all())
        c = status.costs(State(self.s.state_path), days, zone=zone, chat_label=lambda cid: route.label(int(cid)),
                         name_of=pack.name_of if pack else None, skill_of=owners.get)
        # every day and moment in the messages' words (_said); under a bar: the weekday and the day for a week ("Mon
        # 10"), the agreement's day without its year for longer ("10/11": the page wrote month/day there, "11/10")
        from datetime import date
        from vesta_shared.timeutil import SHORT_DAY_FORMAT, day_label

        def short(day: str) -> str:
            return date.fromisoformat(day).strftime(SHORT_DAY_FORMAT)

        def under(day: str) -> str:
            d = date.fromisoformat(day)
            return f"{day_label(d, short=True)} {d.day}" if days <= 7 else short(day)

        return web.json_response({**c, "runs": [{**r, "at": self._said(r["at"])} for r in c["runs"]],
                                  "by_day": [{**d, "label": under(d["day"]), "said": self._said(d["day"], weekday=True)}
                                             for d in c["by_day"]],
                                  "busiest": {**c["busiest"], "said": short(c["busiest"]["day"]) if c["busiest"]["day"] else None},
                                  "profiles": profile_labels()})

    # ------------------------------------------------------------------ the villa's devices
    def _entities(self) -> dict:
        """Every entity of the knowledge pack (id, name, area), for the pickers of the rules: chosen by name, not
        typed as ids. The UI has no Home Assistant token: the pack is what the agent last read (nightly)."""
        from vesta_shared.knowledge_pack import KnowledgePack
        pack = KnowledgePack.read(self.s.pack_path)
        seen: dict[str, dict] = {}
        for r in pack.rows() if pack else []:
            if r["entity_id"] not in seen:
                seen[r["entity_id"]] = {"id": r["entity_id"], "name": r.get("name") or r["entity_id"], "area": r.get("area") or ""}
        return {"entities": sorted(seen.values(), key=lambda e: (e["name"].lower(), e["id"])),
                "built": pack.generated_at if pack else None}

    # ------------------------------------------------------------------ policy.yaml

    async def rules_view(self, _request):
        """The Rules tab in ONE answer (architecture review 9: four requests in a row, joined on the page): the file and
        its form, the AI jobs, the devices for the pickers, the tools. Built from a lenient reading of policy.yaml, so a
        broken file still answers, its problems named. ⚠️ ONLY WHAT policy.yaml HOLDS (owner, 2026-10-30): what is kept
        anywhere else is the Knowledge tab's (knowledge_view)."""
        return web.json_response({**self._policy_doc(), "jobs": self._jobs(), **self._entities(), "tools": self._tools()})

    async def knowledge_view(self, _request):
        """The Knowledge tab in ONE answer: what the agent knows of the villa and keeps outside policy.yaml (owner,
        2026-10-30: the Rules tab holds only what policy.yaml holds, the rest in one tab)."""
        from vesta_shared.asleep import listed
        from vesta_shared.knowledge_pack import KnowledgePack
        from ..policy import LANGUAGES
        pack = KnowledgePack.read(self.s.pack_path)
        return web.json_response({
            # Knowledge › Devices: each device's guessed kind and the owner's choice (ui/kinds.py)...
            "kinds": kinds.rows(self.s),
            # ...and its helpers, found by their name or chosen, and its run-hours check (ui/links.py)
            "links": links.rows(self.s),
            # the VESTA Kiosk's list, as the agent was last told it (shown, never edited here), by name
            "asleep": [{"id": i, "name": pack.name_of(i, i) if pack else i} for i in sorted(listed(self.s.pack_path))],
            # the alert cards' translations kept, per language (None: no skill translates), and the languages' names
            "translations": self._translations(), "languages": LANGUAGES})

    async def policy_get(self, _request):
        return web.json_response(self._policy_doc())

    def _policy_doc(self) -> dict:
        text, r = self.files.policy_now()
        probs = rules_problems(text)
        try:
            form = to_form(text)
        except yaml.YAMLError:
            form = None
        from ..policy import form_schema, profile_labels
        return {"text": text, "rev": r, "form": form, "problems": probs,
                "profiles": profile_labels(), "schema": form_schema(), **self._people()}

    def _people(self) -> dict:
        """The People card's rows: the VESTA Kiosk's lists as the agent last read them, one row per chat with its roles
        in their words and its language's name. ⚠️ READ ONLY (owner, 2026-11-03: "Yes, Kiosk only", then "isn't it also
        redundant to show the Telegram chat ID … and also the language selection?"): who gets the messages, who may
        press their buttons and each chat's language are set in the Kiosk; no chat id is shown.
        `role_short`: the same roles in the alert card's short words ("FM"), shown where the long ones would wrap
        (owner, 2026-11-03: "rename Facility Manager to FM if the pill width can't fit Facility Manager on 1 line").
        `lists_read`: False until the agent has read them once (the card then says they are empty until set)."""
        from vesta_shared import villa_recipients
        from vesta_shared.message_format import ROLE_SHORT, ROLE_WORDS
        from ..policy import Language
        from ..roster import Roster
        roster = Roster.current(self.s.pack_path)       # the engine's own (config.Settings.policy)
        rows: dict[int, dict] = {}
        for e in roster.entries:
            row = rows.setdefault(e.telegram_id, {"telegram_id": e.telegram_id, "name": e.name, "roles": [], "short": []})
            row["roles"].append(ROLE_WORDS[e.role])
            row["short"].append(ROLE_SHORT[e.role])
        return {"people": [{"name": r["name"], "role": " and ".join(r["roles"]), "role_short": " and ".join(r["short"]),
                            "language": Language.of(roster.language_of(r["telegram_id"], None)).name}
                           for r in rows.values()],
                "lists_read": roster.read_yet,
                "lists_where": villa_recipients.WHERE}


    # ------------------------------------------------------------------ device kinds
    async def kinds_put(self, request):
        """Knowledge › Devices: one device's kind chosen, or back to the guess (`kind` null)."""
        body = await request.json()
        slug, kind = body.get("slug"), body.get("kind")
        if not isinstance(slug, str) or not slug or not (kind is None or isinstance(kind, str)):
            raise Refused(["Required field missing: device or device type."])
        return web.json_response(kinds.save(self.s, self.files, slug, kind))

    async def links_put(self, request):
        """Knowledge › Devices: one device's link chosen (`value`: a helper's id, "" for None), or back to the
        guess (`value` null)."""
        body = await request.json()
        slug, role, value = body.get("slug"), body.get("role"), body.get("value")
        if not isinstance(slug, str) or not slug or not isinstance(role, str) or not (value is None or isinstance(value, str)):
            raise Refused(["Required field missing: device or assignment."])
        return web.json_response(links.save(self.s, self.files, slug, role, value))

    # ------------------------------------------------------------------ limits
    async def automations_ask(self, request):
        """The Automations tab: what it asks of the agent, answered at once with the request to follow."""
        do = request.match_info["do"]
        if do not in ("read", "readings", "save", "delete"):
            raise Refused(["Unknown request."], 404)
        body = await request.json()
        ask = {"readings": {"ids": list}, "save": {"edits": dict, "seen": dict, "made": list}, "delete": {"id": str, "seen": dict}}.get(do, {})
        if bad := [k for k, t in ask.items() if not isinstance(body.get(k), t)]:
            raise Refused([f"Required field missing: {', '.join(bad)}."])
        return web.json_response({"pending": requests_box.submit(self.s.data_dir, "automations",
                                                                 {"do": do, **{k: body[k] for k in ask}}, within=PAGE_WAITS_S)})

    async def automations_answer(self, request):
        state, data = requests_box.result(self.s.data_dir, request.match_info["rid"])
        if state == "gone":
            raise Refused(["Result no longer available. Reload the page."], 404)
        if state == "done":
            return web.json_response(data)
        return web.json_response({"pending": True, "started": state == "running", "step": (data or {}).get("step")})

    async def limits_get(self, _request):
        return web.json_response(self.limits.rows())

    async def limits_put(self, request):
        body = await request.json()
        if not isinstance(body.get("id"), dict) or "value" not in body:
            raise Refused(["Required field missing: limit."])
        if isinstance(body["id"].get("villa"), str):
            # a value the villa sets itself (its helper wins over the skill's): the agent sets it there, the page holds
            # no access to the villa
            res = await requests_box.ask(self.s.data_dir, "villa_setting",
                                         {"entity_id": body["id"]["villa"], "value": body["value"]}, timeout=45)
            if res is None:
                raise Refused(["Agent not responding: stopped or configuration incomplete. Refer to the agent log."], 503)
            if not res.get("ok"):
                raise Refused([res.get("error") or "Value rejected by the villa's system."], 502)
            return web.json_response({"ok": True})
        return web.json_response(self.limits.save(body["id"], body["value"]))

    async def policy_form(self, request):
        body = await request.json()
        text, _ = self.files.policy_now()
        form = body.get("form")
        if not isinstance(form, dict):
            raise Refused(["Required data missing: form."])
        return web.json_response(self.files.save_policy(self.files.form_policy(apply_form(text, form)),
                                                        str(body.get("rev") or "")))

    async def policy_text(self, request):
        body = await request.json()
        if not isinstance(body.get("text"), str):
            raise Refused(["Required data missing: text."])
        return web.json_response(self.files.save_policy(body["text"], str(body.get("rev") or "")))

    # ------------------------------------------------------------------ skills
    def _skill_rows(self) -> list[dict]:
        loaded = self.skills.all(include_off=True)
        pol = page_policy(self.s.policy_path, self.s.pack_path)
        rows = []
        try:
            names = sorted(os.listdir(self.s.skills_dir))
        except OSError:
            names = []
        for n in names:
            path = os.path.join(self.s.skills_dir, n)
            if not SKILL_NAME.match(n) or not os.path.isdir(path):
                continue
            sk = loaded.get(n)
            h = tool_access.health(pol, self._server_tools(), sk, self.skills.problems().get(n))
            rows.append({"name": n, "description": sk.description if sk else "", "ok": h["ok"],
                         "off": n in pol.skills_off, "state": self.skills.release_state(n)["state"], "problem": h["problem"],
                         "line": h["line"]})
        return rows

    def _server_tools(self) -> list[dict] | None:
        """HA MCP's tools as the agent last read them (the page holds no token), or None."""
        return tool_access.saved_server_tools(self.s.data_dir)

    async def skills_list(self, _request):
        return web.json_response({"skills": self._skill_rows()})





    async def skill_create(self, request):
        body = await request.json()
        name = str(body.get("name") or "")
        path = self.files.skill_dir(name, must_exist=False)
        if os.path.exists(path):
            raise Refused([f"Skill already exists: {name}."], 409)
        os.makedirs(os.path.join(path, "scripts"))
        _write(os.path.join(path, "SKILL.md"), NEW_SKILL_MD.format(name=name).encode())
        _write(os.path.join(path, "skill.yaml"), NEW_SKILL_YAML.encode())
        log.info("UI: skill %s created", name)
        self.files.folder_change("Skills", f"{name} created", name, None, "present")
        return web.json_response({"name": name})

    async def skill_import(self, request):
        """A .skill file made offline (owner, 2026-10-25: "the same way Claude allows to import .skill file"): one
        skill folder, read and checked as a setup's skills are (setup_copy.read_skill, install_skill). A skill of that
        name already here is refused, never replaced: delete it first, or rename the skill in its file."""
        import base64
        import binascii
        body = await request.json()
        try:
            data = base64.b64decode(str(body.get("data") or ""), validate=True)
        except (binascii.Error, ValueError):
            raise Refused(["Invalid skill file."]) from None
        if len(data) > MAX_SETUP:
            raise Refused(["Maximum file size exceeded."])
        try:
            got = setup_copy.read_skill(data)
        except setup_copy.NotASkill as e:
            raise Refused([str(e)]) from None
        name = got["name"]
        if os.path.exists(self.files.skill_dir(name, must_exist=False)):
            raise Refused([f"Skill already exists: {name}. Delete the existing skill or rename the imported skill."], 409)
        setup_copy.install_skill(self.files, name, got["files"], f"{name} imported from skill file", "Skills")
        # its scripts do not start by themselves: switched off until the owner switches it on (setup_copy.hold)
        held = self.skills.own_scripts(name)
        if held:
            setup_copy.hold(self.files, [name], "Skills")
            got["notes"].insert(0, setup_copy.held_note(name, held))
        log.info("UI: skill %s imported (%d files%s)", name, len(got["files"]), ", switched off: it has scripts" if held else "")
        return web.json_response({"name": name, "notes": got["notes"], "off": bool(held)})

    async def skill_delete(self, request):
        name = request.match_info["name"]
        path = self.files.skill_dir(name)
        # Moved aside, not erased: a dot folder is never loaded, and a mistake can be undone (Overview › Page changes).
        dest = to_trash(self.s.skills_dir, path, name)
        log.info("UI: skill %s deleted (kept in skills/%s)", name, TRASH)
        self.files.folder_change("Skills", f"{name} deleted (copy in skills/{TRASH})", name, dest, None)
        # a deleted skill is no longer switched off either (owner, 2026-10-20: a deleted test skill stayed in skills_off)
        off = to_form(self.files.policy_now()[0])["skills_off"]
        if name in off:
            self.files.edit_policy({"skills_off": [x for x in off if x != name]}, f"{name} removed from inactive skills: deleted",
                                   "Skills")
        return web.json_response({"deleted": name, "kept_in": f"{TRASH}/{os.path.basename(dest)}"})

    async def skill_files(self, request):
        folder = self.files.skill_dir(request.match_info["name"])
        # the skill's files as every copy and hash reads them (skills.skill_paths), each a name the editor accepts
        out = [{"path": rel, "size": os.path.getsize(os.path.join(folder, rel)), "deletable": rel not in REQUIRED_FILES}
               for rel in skill_paths(folder) if all(FILE_NAME.match(p) for p in rel.split("/"))]
        return web.json_response({"files": out})

    async def file_get(self, request):
        folder = self.files.skill_dir(request.match_info["name"])
        rel = self.files.rel(request.query.get("path", ""))
        data = _read(os.path.join(folder, rel))
        if len(data) > MAX_FILE:
            raise Refused(["Maximum file size for editing exceeded."])
        try:
            text = data.decode("utf-8")
        except UnicodeDecodeError:
            raise Refused(["Unsupported file type: text files only."]) from None
        # a skill's document names its settings, never their numbers: the page shows each with its value now, a link
        # to its row on the Limits tab (viewer.markdownView, core.setting)
        names = (await asyncio.to_thread(self.limits.names, request.match_info["name"])
                 if rel.lower().endswith(".md") else {})
        return web.json_response({"content": text, "rev": rev(data), "settings": names})

    async def file_put(self, request):
        name = request.match_info["name"]
        self.files.skill_dir(name)                        # the skill must exist; text_change checks the rest
        rel = self.files.rel(request.query.get("path", ""))
        body = await request.json()
        content = body.get("content")
        if not isinstance(content, str):
            raise Refused(["Required data missing: file content."])
        data = content.encode("utf-8")
        if len(data) > MAX_FILE:
            raise Refused(["Maximum file size exceeded."])
        self.files.text_change("Skills", lambda before: f"{name} › {file_change(rel, before, content)}",
                          {"kind": "file", "skill": name, "path": rel.replace(os.sep, "/")}, content,
                          base_rev=str(body.get("rev") or ""))
        log.info("UI: skill %s, %s saved", name, rel)
        return web.json_response({"rev": rev(data)})

    async def file_delete(self, request):
        name = request.match_info["name"]
        rel = self.files.rel(request.query.get("path", ""))
        if not os.path.isfile(os.path.join(self.files.skill_dir(name), rel)):
            raise Refused([f"File not found: {rel}."], 404)
        if rel in REQUIRED_FILES:
            raise Refused([f"Mandatory file, deletion not permitted: {rel}."])
        self.files.text_change("Skills", f"{name} › {rel} deleted", {"kind": "file", "skill": name, "path": rel}, None)
        log.info("UI: skill %s, %s deleted", name, rel)
        return web.json_response({"deleted": rel})

    # ------------------------------------------------------------------ what the AI can use (Rules)
    def _usage(self) -> dict[str, int]:
        if not os.path.exists(self.s.state_path):
            return {}
        try:
            return status.tool_usage(State(self.s.state_path), tool_usage_days())
        except Exception:  # noqa: BLE001 — the switches show without their counts
            return {}

    def _tools(self) -> dict:
        """Rules › AI tools: Home Assistant's tools as the agent last read them, with this file's
        switches; the agent's own tools; the facility manager's groups."""
        tools = tool_access.catalog(page_policy(self.s.policy_path, self.s.pack_path), tool_access.read_list(self.s.data_dir), self._usage())
        return {**tools, "read_at": self._said(tools["read_at"]), "usage_days": tool_usage_days()}

    async def tools_refresh(self, _request):
        """"Read the list again": the agent asks HA MCP (the page itself never talks to Home Assistant)."""
        res = await requests_box.ask(self.s.data_dir, "refresh_tools", {}, timeout=45)
        if res is None:
            raise Refused(["Agent not responding: stopped or configuration incomplete. Refer to the agent log."], 503)
        if not res.get("ok"):
            raise Refused([res.get("error") or "The villa's system is not responding."], 502)
        return await self.tools(_request)

    async def tool_on(self, request):
        """A skill's "Switch … on": the tool it needs, switched on where tool_access says its switch is."""
        tool = str((await request.json()).get("tool") or "")
        if not tool:
            raise Refused(["Required field missing: tool."])
        self.files.edit_policy(tool_access.switch_on(to_form(self.files.policy_now()[0]), tool), f"{tool_access.label(tool)} activated", "Skills")
        return web.json_response({"ok": True})


    # ------------------------------------------------------------------ a fuller Skills tab
    async def skill_detail(self, request):
        """Skills → one skill: its state against the release, the tools it needs, when it acts, its commands."""
        from ..skills import when_it_runs
        name = request.match_info["name"]
        self.files.skill_dir(name)
        pol = page_policy(self.s.policy_path, self.s.pack_path)
        sk = self.skills.all(include_off=True).get(name)
        rel = self.skills.release_state(name)
        h = tool_access.health(pol, self._server_tools(), sk, self.skills.problems().get(name))
        if sk is None:
            return web.json_response({"name": name, "ok": False, "off": name in pol.skills_off, "release": rel,
                                      "problem": h["problem"]})
        # ⚠️ ROWS, NOT SENTENCES (architecture review 8), and the skill's own (review 5, 2026-10-13: skills.when_it_runs)
        acts = [{**a, "ref": limits_ref({"src": "skill", "skill": name, "file": "skill.yaml",
                                          "path": ["schedule", a["schedule"], "when"]})} if "schedule" in a
                else {**a, "ref": limits_ref({"src": "code", "key": "jobs.every_minutes"})} if a.get("every") else a
                for a in when_it_runs(sk)]
        scripts = [spec.view() for _, spec in sorted(sk.scripts.items())]      # skills.Script: one reading
        return web.json_response({
            "name": name, "ok": h["ok"], "off": name in pol.skills_off, "description": sk.description,
            "release": rel, "engine": __version__,
            # Skill tools: the verdict object whole (tool_access.health) — its line, its rows, where they are switched
            "tools": h["tools"], "line": h["line"], "where_tools": h["where_tools"],
            "acts": acts, "scripts": scripts, "without": h["without"],
            "out_files": self._out_files()})

    def _out_files(self, limit: int = 60) -> list[dict]:
        """The files an Offline Test offers for an option that takes one, newest first (compose.py fm-weekly --facts: the
        file facts.py wrote, 2026-10-06 "needs --facts"): {value, label} — the label says which report made it, and when."""
        from zoneinfo import ZoneInfo
        from vesta_shared.timeutil import day_time_label
        from ..skills import out_files
        zone = ZoneInfo(self.s.timezone)
        rows = []
        for value, at in out_files(self.s.out_dir)[:limit]:
            when = day_time_label(datetime.fromtimestamp(at, zone), weekday=True)
            if value.startswith("runs/"):
                run = value.split("/")[1].rsplit("-", 1)[0]          # ai_jobs.run_folder: <job>-<time>
                rows.append({"value": value, "label": f"{value.rsplit('/', 1)[1]}, {run} report, {when}"})
            else:
                rows.append({"value": value, "label": f"{value}, Offline Test, {when}"})
        return rows

    async def skill_on(self, request):
        name = request.match_info["name"]
        self.files.skill_dir(name)
        on = bool((await request.json()).get("on"))
        doc = to_form(self.files.policy_now()[0])
        off = [x for x in doc["skills_off"] if x != name] + ([] if on else [name])
        res = self.files.edit_policy({"skills_off": sorted(set(off))}, f"{name} {'activated' if on else 'deactivated'}", "Skills")
        log.info("UI: skill %s switched %s", name, "on" if on else "off")
        return web.json_response(res)

    async def skill_commands(self, request):
        """A command's checkbox: this villa's choice, in the skill's villa.skill.yaml (kept by updates, copied with it)."""
        name = request.match_info["name"]
        folder = self.files.skill_dir(name)
        body = await request.json()
        script, command, on = str(body.get("script") or ""), body.get("command"), bool(body.get("on"))
        sk = self.skills.all(include_off=True).get(name)
        spec = (sk.scripts.get(script) if sk else None)
        if not spec:
            raise Refused([f"Script not found in {name}: {script}."])
        if command is not None and command not in (spec.commands or {}):
            raise Refused([f"Command not found in {script}: {command}."])
        text = switch_command(folder, spec, command, on)          # skills.py writes the villa's choice, not this page
        rel = VILLA_CHOICES
        path = os.path.join(folder, rel)
        before = _read(path).decode("utf-8") if os.path.exists(path) else None
        if text is None and before is None:
            return web.json_response({"ok": True})
        label = f"{script}{' ' + command if command else ''}"
        self.files.text_change("Skills", f"{name} › {label} {'activated' if on else 'deactivated'}",
                          {"kind": "file", "skill": name, "path": rel}, text)
        log.info("UI: skill %s, %s switched %s", name, label, "on" if on else "off")
        return web.json_response({"ok": True})

    async def skill_compare(self, request):
        """An edited starter skill's file beside the release's, line against line."""
        import difflib
        name = request.match_info["name"]
        folder = self.files.skill_dir(name)
        rel = self.files.rel(request.query.get("path", ""))
        src = os.path.join(STARTER_DIR, "skills", name, rel)
        here = _read(os.path.join(folder, rel)).decode("utf-8", "replace").splitlines()
        there = _read(src).decode("utf-8", "replace").splitlines()
        rows = []
        for tag, i1, i2, j1, j2 in difflib.SequenceMatcher(a=here, b=there, autojunk=False).get_opcodes():
            for k in range(max(i2 - i1, j2 - j1)):
                rows.append({"here": here[i1 + k] if i1 + k < i2 else None,
                             "release": there[j1 + k] if j1 + k < j2 else None, "same": tag == "equal"})
        cap = limit("page.compare_rows", 4000, unit="lines", group="text", lo=100, hi=100000,
                    says="Number of lines displayed in the version comparison.",
                    reached="Further lines are not displayed.")
        return web.json_response({"rows": rows[:cap], "engine": __version__})

    async def skill_keep(self, request):
        name = request.match_info["name"]
        self.files.skill_dir(name)
        self.skills.keep_mine(name)
        log.info("UI: skill %s kept as edited here", name)
        return web.json_response({"ok": True})

    async def skill_take_release(self, request):
        name = request.match_info["name"]
        self.files.skill_dir(name)
        if self.skills.release_state(name)["state"] != "edited":
            raise Refused([f"Skill {name} is not a modified standard skill."])
        dest = self.skills.take_release(name)
        self.files.folder_change("Skills", f"{name}: standard version restored (modified version in skills/{TRASH})",
                            name, dest, "present")
        log.info("UI: skill %s replaced by the release's version", name)
        return web.json_response({"ok": True})

    async def skill_try(self, request):
        """Skills › Offline Test: run by the agent (it holds the access), checked as when the AI asks; nothing sent."""
        name = request.match_info["name"]
        self.files.skill_dir(name)
        body = await request.json()
        try:
            payload = requests_box.try_request(name, body.get("script"), body.get("args") or [])
        except ValueError as e:
            raise Refused([str(e)]) from None
        # answered at once, the result asked for every second (/api/tries/<id>): a script running for minutes
        # (nightly.py) would outlive a page request — Cloudflare closes one after 100 s ("Error 524", 2026-10-06)
        rid = requests_box.submit(self.s.data_dir, "try", payload)
        return web.json_response({"pending": rid})

    async def try_result(self, request):
        state, data = requests_box.result(self.s.data_dir, request.match_info["rid"])
        if state == "done":
            return web.json_response(data)
        if state == "gone":
            raise Refused(["Test result no longer available. Execute the test again."], 404)
        return web.json_response({"pending": True, "started": state == "running"})

    # ------------------------------------------------------------------ changes made on these pages
    async def history_list(self, _request):
        # how long the list is kept: the agent rule's value now, linked to its row on the Limits tab
        return web.json_response({"changes": [{**c, "undoable": undoable(c), "at": self._said(c["at"])}
                                              for c in self.history.rows(200)],
                                  "kept_days": self.limits.policy_setting(["settings", "keep", "records_days"])})

    async def history_undo(self, request):
        try:
            cid = int(request.match_info["id"])
        except ValueError:
            raise Refused(["Change not found."], 404) from None
        if ((self.history.get(cid) or {}).get("target") or {}).get("kind") == "automation":
            # the package file is the villa's: the agent puts it back, the page follows (automations_answer)
            return web.json_response({"pending": requests_box.submit(self.s.data_dir, "automations", {"do": "undo", "id": cid}, within=PAGE_WAITS_S)})
        self.files.undo(cid)
        return web.json_response({"ok": True})

    # ------------------------------------------------------------------ copy the setup to another villa
    async def setup_export(self, request):
        body = await request.json()
        parts = {k for k in setup_copy.PARTS if body.get(k)}
        data = setup_copy.export(self.s, self.skills, parts)
        name = f"vesta-agent-setup-{datetime.now(timezone.utc):%Y-%m-%d}.zip"
        log.info("UI: setup exported (%s)", ", ".join(sorted(parts)))
        return web.Response(body=data, content_type="application/zip",
                            headers={"Content-Disposition": f'attachment; filename="{name}"'})

    async def setup_import(self, request):
        import base64
        import binascii
        body = await request.json()
        try:
            data = base64.b64decode(str(body.get("zip") or ""), validate=True)
        except (binascii.Error, ValueError):
            raise Refused(["Invalid configuration file."]) from None
        if len(data) > MAX_SETUP:
            raise Refused(["Maximum file size exceeded."])
        try:
            setup = setup_copy.read(data)
        except setup_copy.NotASetup as e:
            raise Refused([str(e)]) from None
        preview = setup_copy.preview(self.s, self.skills, setup, self._server_tools())
        if not body.get("apply"):
            return web.json_response(preview)
        if body.get("fingerprint") != preview["fingerprint"]:
            raise Refused(["Data changed after the preview. Review the import again."], 409)
        setup_copy.apply(self.files, setup, preview)      # changes.PageFiles: the same checks and history
        log.info("UI: setup imported (%s changes)", sum(1 for r in preview["rows"] if r["change"] != "same"))
        return web.json_response({"ok": True})


def main() -> None:
    from .. import config
    logging.basicConfig(level=os.environ.get("VESTA_LOG_LEVEL", "info").upper(),
                        format="%(asctime)s %(levelname)s %(name)s: %(message)s")
    s = config.load()
    port = int(os.environ.get("VESTA_UI_PORT") or 8095)
    deployment = os.environ.get("VESTA_DEPLOYMENT", "ha_app")
    ui = UI(s, deployment)
    log.info("UI: listening on port %s (%s)", port,
             "Home Assistant sidebar only" if deployment == "ha_app" else "this machine only")
    web.run_app(ui.app(), host="0.0.0.0" if deployment == "ha_app" else "127.0.0.1", port=port,
                print=None, access_log=None, handle_signals=True)

