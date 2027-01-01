"""The VESTA Agent's synthetic tests: invented entities only, run by CI.

⚠️ NOTHING FROM A REAL VILLA HERE. The tests that replay a villa's own data live
in tests/villa/ (gitignored) and run locally only.
"""
import os
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

collect_ignore_glob = []
if not os.path.isdir(os.path.join(os.path.dirname(__file__), "villa", "fixtures")):
    collect_ignore_glob.append("villa/*")


# ⚠️ EVERY MESSAGE A PERSON IS SHOWN KEEPS THE WORDING RULES (tests/wording.py, architecture review 2026-10-22): each
# text the Telegram fake shows in any test — a message, an edit, a button, a toast — is read against the one list.
import functools  # noqa: E402

import pytest  # noqa: E402


def _shown(keyboard) -> list[str]:
    rows = (keyboard or {}).get("inline_keyboard") or [] if isinstance(keyboard, dict) else []
    return [str(b.get("text") or "") for row in rows for b in row if isinstance(b, dict)]


@pytest.fixture(autouse=True)
def _wording_of_every_message(monkeypatch, request):
    if request.node.get_closest_marker("wording_unchecked"):
        yield
        return
    from telegram_fake import FakeTelegram
    from wording import broken
    shown: list[str] = []
    send, edit, toast, buttons = FakeTelegram.send, FakeTelegram.edit, FakeTelegram.answer_callback, FakeTelegram.buttons

    @functools.wraps(send)
    async def sent(self, chat_id, text, keyboard=None, *a, **k):
        shown.extend([text, *_shown(keyboard)])
        return await send(self, chat_id, text, keyboard, *a, **k)

    @functools.wraps(edit)
    async def edited(self, chat_id, message_id, text, keyboard=None, *a, **k):
        shown.extend([text, *_shown(keyboard)])
        return await edit(self, chat_id, message_id, text, keyboard, *a, **k)

    @functools.wraps(toast)
    async def toasted(self, callback_id, text):
        shown.append(text)
        return await toast(self, callback_id, text)

    @functools.wraps(buttons)
    async def buttoned(self, chat_id, message_id, keyboard):
        shown.extend(_shown(keyboard))
        return await buttons(self, chat_id, message_id, keyboard)
    monkeypatch.setattr(FakeTelegram, "send", sent)
    monkeypatch.setattr(FakeTelegram, "edit", edited)
    monkeypatch.setattr(FakeTelegram, "answer_callback", toasted)
    monkeypatch.setattr(FakeTelegram, "buttons", buttoned)
    yield
    bad = [(t[:160], b) for t in shown if (b := broken(t))]
    assert not bad, f"a message shown on Telegram breaks the wording rules (tests/wording.py): {bad}"


# No test reaches Anthropic, and none inherits another test's AI link: runner.LINK is the last built app's, and a run
# asks Anthropic again about a key it was refused (runner.key_refused) — here that question finds no network, so the
# run goes on to the test's stand-in AI program. A test about the refused key gives its link its own answers.
@pytest.fixture(autouse=True)
def _no_anthropic_from_a_test(monkeypatch):
    from vesta_agent import ai_link, runner

    def no_network(*a, **k):
        raise OSError("a test does not reach Anthropic")
    monkeypatch.setattr(ai_link, "_ask", no_network)
    monkeypatch.setattr(runner, "LINK", None)


# ⚠️ A TEST READS THE TABLET'S CARD ONCE IT HAS ARRIVED (retro, 2027-01-01). A card is pushed in the background: read on a slow
# machine, or after a loop closed under the push, it was the one before, and the same test stopped three releases
# (2026-12-17, 12-28, 12-31) with nothing wrong. Waited for here, for every test, never by each test's own `run`.
import asyncio  # noqa: E402

_asyncio_run = asyncio.run


def _run_to_the_last_push(main, **kw):
    from vesta_agent import background

    async def whole():
        got = await main
        await background.idle("kiosk push")
        return got
    return _asyncio_run(whole(), **kw)


asyncio.run = _run_to_the_last_push


# Run as if it were later (`release.py tests`; tests/later/sitecustomize.py says why): the scripts a skill runs start in
# an environment of their own (skills.script_env), so the moved date is handed on here.
DAYS_AHEAD, STARTED = os.environ.get("VESTA_TESTS_DAYS_AHEAD"), os.environ.get("VESTA_TESTS_STARTED", "")


@pytest.fixture(autouse=True)
def _scripts_run_on_the_same_day(monkeypatch):
    if DAYS_AHEAD:
        # a test that empties the environment as the agent does at start (runner.clean_environ) took the moved date from
        # every test after it on its worker: a report's figures read as 400 days old, by chance (2027-01-02)
        monkeypatch.setenv("VESTA_TESTS_DAYS_AHEAD", DAYS_AHEAD)
        monkeypatch.setenv("VESTA_TESTS_STARTED", STARTED)
        from vesta_agent import skills
        real = skills.script_env

        def env(*a, **k):
            e = real(*a, **k)
            path = [os.path.join(os.path.dirname(os.path.abspath(__file__)), "later"), *filter(None, [e.get("PYTHONPATH")])]
            return {**e, "VESTA_TESTS_DAYS_AHEAD": DAYS_AHEAD, "PYTHONPATH": os.pathsep.join(path),
                    "VESTA_TESTS_STARTED": STARTED}
        monkeypatch.setattr(skills, "script_env", env)
    yield


def pytest_configure(config):
    config.addinivalue_line("markers", "wording_unchecked(why): a test whose messages are not held to tests/wording.py "
                                       "(it feeds a broken wording on purpose, to see it rewritten or refused)")


# What the engine hands every skill script it runs (skills.script_env): the times of its skill's jobs the Kiosk names
# (architecture review round 14, card 4). A test that runs a script's functions in this process gets them as the
# engine gives them, read by the engine's own reader from the shipped skill.
@pytest.fixture(autouse=True)
def _kiosk_jobs_as_the_engine_hands_them(monkeypatch):
    import json as _json
    from vesta_agent import skills
    pm = os.path.join(ROOT, "starter", "skills", "preventive-maintenance")
    monkeypatch.setenv(skills.KIOSK_JOBS_ENV, _json.dumps(skills.kiosk_jobs(skills.parse_skill("preventive-maintenance", pm))))


# A villa that chose one reminder after 15min (the setting shipped is 0: nobody is asked again; owner, 2027-01-01): its
# own villa.rules.yaml beside the skill an agent is built with, and the desk a test file runs in this process.
@pytest.fixture
def one_reminder(monkeypatch, request):
    import helpers
    copy = helpers.copy_skill

    def copied(name, skills_dir):
        dst = copy(name, skills_dir)
        if name == "alert-desk":
            with open(os.path.join(dst, "villa.rules.yaml"), "w", encoding="utf-8") as f:
                f.write("behaviour:\n  reask_minutes: 15\n")
        return dst
    monkeypatch.setattr(helpers, "copy_skill", copied)
    desk = getattr(request.module, "desk", None)
    if desk is not None:
        monkeypatch.setitem(desk.DEFAULTS, "reask_minutes", 15)
