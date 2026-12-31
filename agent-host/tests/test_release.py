"""agent-host/tools/release.py: a smoke test. CI is the release's gate; this only proves the module reads a version,
writes it, and names gates that exist."""
from __future__ import annotations

import contextlib
import importlib.util
import io
import os
import subprocess
import sys
import tempfile
import time
import unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("agent_release", HERE.parent / "tools" / "release.py")
release = importlib.util.module_from_spec(spec)
sys.modules["agent_release"] = release
spec.loader.exec_module(release)


class Smoke(unittest.TestCase):
    def test_the_version_is_the_changelogs_top_entry_written_into_yaml(self):
        self.assertEqual(release.changelog_version("# x\n\n## 0.12.10\n\n## 0.12.9\n"), "0.12.10")
        self.assertGreater(release.parse_version("0.12.10"), release.parse_version("0.12.9"))
        self.assertEqual(release.with_yaml_version('n: x\nversion: "1.0.0"\n', "1.0.1"), 'n: x\nversion: "1.0.1"\n')

    def test_every_gate_names_a_file_that_exists_and_ci_runs_them_through_this_module(self):
        root = HERE.parent.parent
        for name, cmd, cwd, _ in release.GATES:
            for arg in cmd:
                if arg.endswith((".py", ".sh")) and "/" in arg:
                    self.assertTrue((root / cwd / arg).exists(), (name, arg))
        for site in release.VERSION_SITES:
            self.assertIsNotNone(release.yaml_version((root / site).read_text()), site)
        self.assertIn("python3 agent-host/tools/release.py gates", (root / ".github/workflows/agent-host.yaml").read_text())


class TestsBeforeAShip(unittest.TestCase):
    """retro, 2026-12-23: a search typed by hand ran 684 tests for one change; the rule is the files naming it."""

    def test_the_files_naming_a_changed_file_and_the_changed_tests(self):
        src, here = release.SRC, release.SRC + "/tests/"
        texts = {"a": "from vesta_agent.visit import Visits", "b": "a visit closes", "c": "from vesta_agent import (app,\n visit)",
                 "d": "runs desk.py", "e": "    import desk", "f": "reads words.yaml", "g": "from vesta_agent.ui.server import x",
                 "h": "from vesta_agent.ui import server", "i": "from helpers import make_agent",
                 "j": 'patch("vesta_agent.visit.LIMIT", 1)', "k": "my-desk.py and import desktop"}
        tests = {f"{here}test_{k}.py": v for k, v in texts.items()} | {"agent-host/tests/test_release.py": ""}

        def picks(*changed):
            return "".join(Path(f).stem.removeprefix("test_") for f in release.tests_naming(list(changed), tests))
        self.assertEqual(picks(f"{src}/vesta_agent/visit.py"), "acj")
        self.assertEqual(picks(f"{src}/starter/skills/x/scripts/desk.py"), "de")
        self.assertEqual(picks(f"{src}/starter/skills/x/words.yaml"), "f")
        self.assertEqual(picks(f"{src}/vesta_agent/ui/server.py"), "gh")
        self.assertEqual(picks(f"{here}helpers.py"), "i")
        self.assertEqual(picks(f"{here}test_b.py", "agent-host/tests/test_release.py"), "brelease")
        self.assertEqual(picks("vesta-agent/CHANGELOG.md", "agent-host/ARCHITECTURE.md"), "")


class WhatARunOwes(unittest.TestCase):
    """retro, 2026-12-25: a frozen test held a helper 5h; a helper's tests are often its user's; a ship went out after a
    red run."""

    def test_a_changed_helper_brings_the_tests_of_the_file_that_uses_it(self):
        src, here = release.SRC, release.SRC + "/tests/"
        sources = {f"{src}/vesta_agent/app.py": "from .cadence import Every\n", f"{src}/vesta_agent/cadence.py": "",
                   f"{src}/vesta_agent/visit.py": "import time\n"}
        tests = {f"{here}test_recipients.py": "def t():\n    import vesta_agent.app as app_module\n",
                 f"{here}test_visit.py": "from vesta_agent.visit import Visits\n"}
        changed = [f"{src}/vesta_agent/cadence.py"]
        users = release.users_of(changed, sources)
        self.assertEqual(users, [f"{src}/vesta_agent/app.py"])
        self.assertEqual(release.tests_naming(changed, tests), [])                      # by its own name: none
        self.assertEqual(release.tests_naming(changed + users, tests), [f"{here}test_recipients.py"])
        # a file used everywhere brings none of its users (that would be the whole suite), nor does a comment naming it
        everywhere = {f"{src}/vesta_agent/m{i}.py": "from .cadence import Every\n" for i in range(release.USERS_MOST + 1)}
        self.assertEqual(release.users_of(changed, everywhere), [])
        self.assertEqual(release.users_of(changed, {f"{src}/vesta_agent/x.py": "# see cadence.py\n"}), [])

    def test_a_ship_follows_a_green_run_of_the_same_files(self):
        picked = ["tests/test_x.py"]
        self.assertIsNone(release.tests_owed("abc", {"files": "abc", "ok": True}, picked))
        self.assertIn("failed", release.tests_owed("abc", {"files": "abc", "ok": False}, picked))
        self.assertIn("changed since", release.tests_owed("abd", {"files": "abc", "ok": True}, picked))
        self.assertIn("never ran", release.tests_owed("abc", None, picked))
        self.assertIsNone(release.tests_owed("abc", None, []))                          # files that pick no test owe none
        self.assertTrue(release.green("abc", {"files": "abc", "ok": True}))
        self.assertFalse(release.green("abc", {"files": "abc", "ok": False}) or release.green("abd", {"files": "abc", "ok": True})
                         or release.green("abc", None))

    def test_following_a_run_for_half_an_hour_leaves_github_calls_for_the_other_releases(self):
        now, asked = [0.0], []
        def ask(path):
            asked.append(path)
            return {"workflow_runs": [{"path": ".github/workflows/agent-host.yaml", "status": "in_progress"}]}
        with mock.patch.object(release, "_github", ask), \
                mock.patch.object(release.time, "monotonic", lambda: now[0]), \
                mock.patch.object(release.time, "sleep", lambda s: now.__setitem__(0, now[0] + s)):
            self.assertIsNone(release.ci_run("abc", 30 * 60))
        self.assertLessEqual(len(asked), 30)

    def test_a_run_that_does_not_end_is_stopped_with_what_it_started(self):
        began = time.monotonic()
        code, said = release.bounded([sys.executable, "-c", "import subprocess, sys, time; "
                                      "subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(60)']); "
                                      "print('started', flush=True); time.sleep(60)"],
                                     Path(tempfile.gettempdir()), limit_s=5, capture=True)
        self.assertEqual(code, 124)
        self.assertLess(time.monotonic() - began, 30)
        self.assertIn("started", said)
        self.assertIn("did not end", said)
        code, said = release.bounded([sys.executable, "-c", "print('done')"], Path(tempfile.gettempdir()),
                                     limit_s=30, capture=True)
        self.assertEqual((code, said.strip()), (0, "done"))                              # one that ends is left alone


class CommittedWorkShips(unittest.TestCase):
    """retro, 2026-12-18: ship counted the changed files from the index alone, so a starter skill changed in a commit
    (a helper's) shipped without its fingerprint unless the commit was undone first."""

    def run_git(self, cwd: Path, *args: str) -> None:
        env = {**os.environ, "GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.invalid",
               "GIT_COMMITTER_NAME": "t", "GIT_COMMITTER_EMAIL": "t@example.invalid"}
        subprocess.run(["git", *args], cwd=cwd, env=env, check=True, capture_output=True)

    def test_a_committed_starter_skill_change_records_the_skills(self):
        with tempfile.TemporaryDirectory() as tmp:
            origin, work = Path(tmp) / "origin.git", Path(tmp) / "work"
            self.run_git(Path(tmp), "init", "-q", "--bare", str(origin))
            self.run_git(Path(tmp), "init", "-q", "-b", release.BRANCH, str(work))
            for site in release.VERSION_SITES:
                (work / site).parent.mkdir(parents=True, exist_ok=True)
                (work / site).write_text('version: "1.0.0"\n')
            (work / release.CHANGELOG).write_text("# Changelog\n\n## 1.0.0\n\nFirst.\n")
            skill = work / release.STARTER_SKILLS / "example" / "SKILL.md"
            skill.parent.mkdir(parents=True)
            skill.write_text("An example skill.\n")
            self.run_git(work, "add", "-A")
            self.run_git(work, "commit", "-q", "-m", "start")
            self.run_git(work, "remote", "add", "origin", str(origin))
            self.run_git(work, "push", "-q", "origin", release.BRANCH)
            skill.write_text("An example skill, changed.\n")
            self.run_git(work, "commit", "-q", "-am", "a helper's change")          # committed, nothing staged
            said = io.StringIO()
            with mock.patch.object(release, "ROOT", work), contextlib.redirect_stdout(said):
                self.assertEqual(release.ship(None, dry_run=True, wait_minutes=0, entry="A note."), 0)
            self.assertIn(f"record {release.SHIPPED_SKILLS}", said.getvalue())
            self.assertIn("1 files (1 committed, 0 staged)", said.getvalue())


if __name__ == "__main__":
    unittest.main()
