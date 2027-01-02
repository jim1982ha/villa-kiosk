"""Shared bits of the synthetic tests."""
from __future__ import annotations

import os
import shutil

from vesta_agent import background
from vesta_agent import config

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
STARTER_SKILLS = os.path.join(ROOT, "starter", "skills")
#: A script run by a test sees the engine's shared code AND the tests' own FixtureClient (--fixture-dir).
# tests/later first: a script a test starts runs on the day the tests run as (it does nothing on today's date)
PYTHONPATH = os.pathsep.join([os.path.join(ROOT, "tests", "later"), ROOT, os.path.join(ROOT, "tests")])


def settings(tmp, **env) -> config.Settings:
    """Settings as the host's environment contract gives them, folders under tmp."""
    base = {
        "ANTHROPIC_API_KEY": "sk-ant-TEST-000000000000",
        "VESTA_HA_MCP_URL": "http://127.0.0.1:9/mcp",
        "VESTA_HA_URL": "http://127.0.0.1:9", "VESTA_HA_TOKEN": "ha-TEST-token-0000",
        "VESTA_TELEGRAM_ENABLED": "false",
        "VESTA_KIOSK_URL": "", "VESTA_KIOSK_TOKEN": "",
        "VESTA_SKILLS_DIR": os.path.join(tmp, "skills"),
        "VESTA_AGENT_CONFIG_DIR": os.path.join(tmp, "agent"),
        "VESTA_DATA_DIR": os.path.join(tmp, "data"),
        "TZ": "UTC",
    }
    base.update(env)
    old = {k: os.environ.get(k) for k in base}
    os.environ.update({k: v for k, v in base.items() if v is not None})
    try:
        return config.load()
    finally:
        for k, v in old.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v


def copy_skill(name: str, skills_dir: str) -> str:
    dst = os.path.join(skills_dir, name)
    shutil.copytree(os.path.join(STARTER_SKILLS, name), dst)
    return dst


STATIC = os.path.join(ROOT, "vesta_agent", "ui", "static")


def page_js() -> str:
    """Every script of the VESTA Agent page (app.js and the tab modules it imports), as one text for the pins.
    A module added to the page is read here without anyone listing it."""
    import glob
    return "\n".join(open(f, encoding="utf-8").read() for f in sorted(glob.glob(os.path.join(STATIC, "*.js"))))


def body_of(js: str, name: str) -> str:
    """One top-level function of the page's scripts, from its name to the next top-level function."""
    import re
    start = re.search(rf"\n(?:export )?(?:async )?function {re.escape(name)}\b", js)
    assert start, f"no function {name} in the page's scripts"
    rest = js[start.end():]
    end = re.search(r"\n(?:export )?(?:async )?function ", rest)
    return rest[:end.start()] if end else rest


def chat_entity(chat: int) -> str:
    """The notify entity a test villa's chat is read from (a placeholder: "notify.test_chat_<id>", a group's "_g<id>")."""
    return f"notify.test_chat_{'g' if int(chat) < 0 else ''}{abs(int(chat))}"


def keep_roster(s, roster) -> None:
    """The VESTA Kiosk's lists of `roster` (roster.Roster, e.g. Roster.of) kept beside the pack as the agent keeps what
    it read (villa_recipients.save), each row with its notify entity, and its languages kept as the Kiosk tells them by
    that entity (kiosk_told `chatLanguages`) — the two files the agent reads who is who from (Roster.kept)."""
    from vesta_shared import kiosk_told, villa_recipients
    villa_recipients.save(s.pack_path, {r: [{**row, "entity": chat_entity(row["chat"])} for row in rows]
                                        for r, rows in roster.lists.items()})
    if roster.languages:
        told = kiosk_told.get("chatLanguages", s.pack_path)
        kiosk_told.save(s.pack_path, "chatLanguages",
                        {**told, **{chat_entity(c): code for c, code in roster.languages.items()}})


def make_agent(tmp_path, policy: dict, *, roster=None, skills=(), telegram=None, reader=None, kiosk=None,
               telegram_on: bool = True):
    """An agent on a test villa: these rules (policy.yaml), these starter skills, the shared stand-ins.

    ⚠️ ONE WAY TO BUILD THE TEST VILLA (architecture review, 2026-10-07): seven test files each wrote the rules,
    copied the skills and built the agent by hand, so a change to the agent's constructor edited all of them.
    `telegram`, `reader` (Home Assistant), `kiosk`: tests/telegram_fake.py, ha_fake.py and the Kiosk switched off,
    unless given. `telegram_on=False`: the takeover is off and nothing is sent (no Telegram at all). `roster`: who is
    who (roster.Roster.of), kept as the agent keeps the Kiosk's lists (keep_roster); None: never read, nobody."""
    import yaml
    from ha_fake import FakeHA
    from telegram_fake import FakeTelegram
    from vesta_agent.app import Vesta
    # ⚠️ WHO IS WHO IS A ROSTER (architecture review round 17, lead 1): `people:`, `chats:` and `languages:` are retired
    # shapes, read for nothing — a test villa that wrote them would silently have nobody, or English everywhere
    assert not {"people", "chats", "languages"} & set(policy), "a test villa's people are roster=Roster.of(...)"
    from vesta_agent.kiosk import Kiosk
    env = {"VESTA_TELEGRAM_ENABLED": "true" if telegram_on else "false", "VESTA_TELEGRAM_BOT_TOKEN": "42:TG-TEST"}
    s = settings(str(tmp_path), **env)
    with open(s.policy_path, "w") as f:
        yaml.safe_dump(policy, f)
    if roster is not None:
        keep_roster(s, roster)
    for name in skills:
        copy_skill(name, s.skills_dir)
    tg = telegram if telegram is not None else (FakeTelegram() if telegram_on else None)
    return Vesta(s, telegram=tg, reader=reader or FakeHA(), kiosk=kiosk or Kiosk("", ""))


def restarted(v):
    """The same villa after the agent stopped and started again: a new agent on the same records, files and Telegram /
    Home Assistant stand-ins, through its real `start()` — what it takes up again (architecture review 21: nothing tested
    a stop in the middle of a press or a report)."""
    import asyncio
    from vesta_agent.app import Vesta
    v.state.db.close()
    again = Vesta(v.s, telegram=v.tg, reader=v.reader, kiosk=v.kiosk)
    again.actions.writer_factory = v.actions.writer_factory
    asyncio.run(_started(again))
    return again


async def _started(v):
    await v.start()
    await background.idle("approval")
    await v.chat_jobs.idle()


def make_skill(skills_dir: str, name: str, spec: dict, scripts: dict[str, str] | None = None, md: str = "") -> str:
    """A skill folder written for a test: its skill.yaml (`spec`), SKILL.md and scripts {file name: code}."""
    import yaml
    d = os.path.join(skills_dir, name)
    os.makedirs(os.path.join(d, "scripts"), exist_ok=True)
    with open(os.path.join(d, "SKILL.md"), "w", encoding="utf-8") as f:
        f.write(md or f"# {name}\n")
    with open(os.path.join(d, "skill.yaml"), "w", encoding="utf-8") as f:
        yaml.safe_dump(spec, f)
    for fname, code in (scripts or {}).items():
        with open(os.path.join(d, "scripts", fname), "w", encoding="utf-8") as f:
            f.write(code)
    return d


def run_kit(names=(), server=None, tools=()):
    """A run's built tools (tools.Kit) for a test that calls runner.run itself."""
    from vesta_agent.tools import Kit
    return Kit(server, set(names), list(tools))


def run_terms(who="x", profile="auto", limit_usd=1.0, tools=()):
    """A run's terms (turn.Terms) for a test that calls runner.run itself."""
    from vesta_agent.turn import Terms
    return Terms(frozenset(tools), profile, float(limit_usd), who)


def body(text: str) -> str:
    """A notice's body: what follows its heading — its title line ("#1-P2, New", "Approval request": vesta_agent/notice.py,
    layout.py, the one layout of every message sent on its own), in the form of any date; an answer without a heading is
    all body."""
    from vesta_shared.message_format import TO
    from vesta_shared.message_layout import INCIDENT_TITLE, split_head
    from vesta_shared.messaging import Headed
    first, _, rest = text.partition("\n")
    second, _, after = rest.partition("\n")
    if first.strip() and second.startswith(TO.strip()):
        return after
    return rest if isinstance(text, Headed) or INCIDENT_TITLE.fullmatch(first) or split_head(first) else text


def bottom(text: str) -> str:
    """A message's ONE bottom line as Telegram shows it, its icon included (owner, 2026-12-07: no "Status:", the latest
    line only): its last line — for a message sent before, the last line under its "Status:". Its recipients in brackets
    (owner, 2027-01-02) set aside: `recipients` reads them, test_message_headers holds the rule."""
    return _last_line(text)[0]


def recipients(text: str) -> str:
    """The roles a message's last line names, in any language ("… (Owner and FM)" → "Owner & FM"); "" when it names none."""
    return _last_line(text)[1]


def _last_line(text: str) -> tuple[str, str]:
    from vesta_shared.message_format import audience
    from vesta_shared.status_words import WORDS, with_recipients
    last = (text or "").rstrip().rsplit("\n", 1)[-1]
    for lang in ("en", *WORDS):
        for roles in (["owner", "fm"], ["owner"], ["fm"]):
            named = with_recipients("x", roles, lang)[1:]
            if last == with_recipients("", roles, lang):
                return "", audience(roles)
            for stop in ("", ".", "。"):
                if last.endswith(named + stop):
                    return last[:-len(named + stop)] + stop, audience(roles)
    return last, ""


def status(text: str) -> str:
    """Where a notice says it stands: its bottom line (`bottom`), the stage's icon set aside — "" when it says only its
    stage ("⚠️ New alert"); a press's note replaces it: vesta_agent/layout.py."""
    from vesta_shared.message_format import MARK_ICONS, STAGE_ICONS, stage_words
    last = bottom(text)
    # the icon in front (layout.stage_line) is the stage again — pinned by test_one_saying, set aside here; a bottom
    # line that is only the stage ("⚠️ New alert") says nothing of its own
    for word, icon in STAGE_ICONS.items():
        if last == f"{icon} {stage_words(word)}":
            return ""
    for icon in sorted([*STAGE_ICONS.values(), *MARK_ICONS.values()], key=len, reverse=True):
        if last.startswith(f"{icon} "):
            return last[len(icon) + 1:]
    return last


def story(v, chat, iid=1) -> list[str]:
    """Incident `iid`'s story as a person reads it: every step, as VESTA card tells it (the incident's ONE story,
    notice.Notices.everyone), then where chat `chat`'s copy stands — its Telegram message's one bottom line (owner,
    2026-12-07); the repeats of a problem closed "Not a problem" under it, as the card shows them."""
    from vesta_agent import layout
    p = layout.of(v.state.incident_message(iid, chat) or {})
    h = layout.head_of(p.get("head"))
    card = (v.state.incident_card(iid) or {}).get("parts") or {}
    told = card.get("story") or []
    above, under = layout.status_story.after_close(told, h.get("word")) if h else ([], [])
    return [*layout.status_shown(h, above, story=told), layout.bottom(p), *layout.status_shown(h, under, story=told)]


def title(text: str) -> str:
    """A message's first line: its title, whom it is to and its stage ("#1-P2, Existing", "Siren, Owner")."""
    return (text or "").split("\n", 1)[0]


def known_devices(v, *entity_ids: str, device: str | None = None) -> None:
    """The villa's knowledge pack, as the 01:30 build writes it, knowing these entities (on one `device` when given).
    An action on an entity the pack does not know asks the owner (actions.related_entities)."""
    from vesta_shared.knowledge_pack import build_pack
    reg = {"entities": [{"entity_id": e, "device_id": device} for e in entity_ids]}
    with open(v.s.pack_path, "w", encoding="utf-8") as f:
        f.write(build_pack(reg, []).to_json())


def alert_desk():
    """The alert desk's script as a module (starter/skills/alert-desk/scripts/desk.py).

    ⚠️ A TEST SENDS WHAT THE DESK SENDS (retro, 2026-10-15): tests handed the engine incident messages written by hand
    (`{"to": "fm", "keyboard": True}`), a shape that kept passing whatever the desk really produced — build them with
    `alert_desk().tell(...)`, the desk's one answer to who hears a notice and with which buttons."""
    import importlib.util
    spec = importlib.util.spec_from_file_location("desk_for_tests", os.path.join(STARTER_SKILLS, "alert-desk", "scripts",
                                                                                "desk.py"))
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def changed_since_commit(path: str) -> bool:
    """Whether git sees `path` changed and not yet committed — what `tools/release.py ship` writes or records as it
    commits it (the starter skills' record, the versions). ⚠️ A TEST THAT CHECKS WHAT SHIP WRITES WAS RED BY DESIGN
    (retro, 2026-10-20): between every edit and its release the suite failed, and a red suite was read past. Such a
    test lets a change still being made pass; once committed (CI, every later run) it is strict. No git: never."""
    import subprocess
    where = path if os.path.isdir(path) else os.path.dirname(path)
    try:
        r = subprocess.run(["git", "status", "--porcelain", "--", path], capture_output=True, text=True, cwd=where)
    except OSError:
        return False
    return r.returncode == 0 and bool(r.stdout.strip())


# ------------------------------------------------------------------ a voice message (test_voice_*.py, test_transcriber)
VOICE_OWNER, VOICE_GROUP = 111, -100123
#: a 1 s, 440 Hz tone encoded as Telegram encodes a voice note (Ogg/Opus, 48 kHz mono)
TONE = os.path.join(ROOT, "tests", "fixtures", "voice_440hz.ogg")


def voice_event(chat: int = VOICE_OWNER, user: int = VOICE_OWNER, mime: str = "audio/ogg", reply_to=None) -> dict:
    """Home Assistant's `telegram_attachment` for a voice message (ids invented)."""
    e = {"chat_id": chat, "user_id": user, "from_first": "X", "file_id": "FILE-1", "file_mime_type": mime,
         "file_size": 3856, "message_id": 7, "bot": {"username": "Villa_Test_bot"}}
    if reply_to:
        e["reply_to_message_id"] = reply_to
    return e


def voice_agent(tmp_path, voice_yaml: dict | None = None, language: str = "fr", converse: bool = False,
                stt: str | None = "stt.test_whisper", reader=None, kiosk=None, telegram_on: bool = True):
    """The test villa with villa-concierge and the tone as the voice Telegram holds. villa.voice.yaml names the
    speech-to-text `stt` (None: names none, as shipped) and turns Whisper off unless `voice_yaml` says otherwise.
    `reader`: the villa's system as the engine reads it; `kiosk`: a tablet's (tests/kiosk_fake.py), `telegram_on=False`
    with Telegram off. Unless `converse`, the AI is not run: each turn is kept in
    `v.conversed` ({"chat", "text", "voice", "spoken"})."""
    import yaml
    from telegram_fake import FakeTelegram
    from vesta_agent.roster import Roster
    roster = Roster.of(owner=[(VOICE_OWNER, "Owner"), (VOICE_GROUP, "Owner chat")],
                       fm=[(VOICE_GROUP, "Facility manager chat")], languages={VOICE_OWNER: language})
    v = make_agent(tmp_path, {}, roster=roster, skills=["villa-concierge"],
                   telegram=FakeTelegram(audio=open(TONE, "rb").read()), reader=reader, kiosk=kiosk,
                   telegram_on=telegram_on)
    with open(os.path.join(v.s.skills_dir, "villa-concierge", "villa.voice.yaml"), "w") as f:
        yaml.safe_dump({**({"stt": stt} if stt else {}), "whisper": "off", **(voice_yaml or {})}, f)
    v.bot_username = "Villa_Test_bot"
    v.conversed = []
    if not converse:
        async def fake_converse(cid, person, text, chat_role="private", **kw):
            v.conversed.append({"chat": cid, "text": text, "voice": kw.get("voice"), "spoken": kw.get("spoken")})
        v.converse = fake_converse
    return v


def voice_record(v) -> dict | None:
    """The last "voice" record, its detail read."""
    import json
    recs = v.state.calls("voice")
    return json.loads(recs[-1]["detail"]) if recs else None


def siren_question(text: str, keyboard: dict | None) -> bool:
    """Does a message sent ask for the siren — a visit's card sent again with the question on it (the approval's buttons,
    visit.Visits.offered), or a request of its own ("Approval request")? It rings, as it should."""
    rows = (keyboard or {}).get("inline_keyboard") or []
    return str(text).startswith("Approval") or any(str(b.get("callback_data") or "").startswith("a:") for r in rows for b in r)


def together(v, *events: dict) -> list[bool]:
    """The villa's handovers `events` arriving at the same moment (each its own task, as ha_events runs them), each
    held at the alert desk until all have arrived (or a second has passed): a race test that is real from its first
    run (retro, 2026-12-16: a test of two alerts at once passed before any fix, as they never met). Returns, for each
    desk run, whether another was running when it started."""
    import asyncio
    run, arrived, running, overlapped = v.run_code_job, [], [], []

    async def held(*a, **k):
        arrived.append(1)
        for _ in range(20):
            if len(arrived) >= len(events):
                break
            await asyncio.sleep(0.05)
        overlapped.append(bool(running))
        running.append(1)
        try:
            return await run(*a, **k)
        finally:
            running.pop()

    async def go():
        v.run_code_job = held
        try:
            await asyncio.gather(*(v.on_ha_event("vesta_critical_event", e) for e in events))
            await background.idle("kiosk push")
        finally:
            v.run_code_job = run
    asyncio.run(go())
    return overlapped
