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
