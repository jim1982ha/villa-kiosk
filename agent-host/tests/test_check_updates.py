"""agent-host/tools/check_updates.py: what it decides from what the registries answer, and what it says about the
lock files the image installs from. Nothing here goes to the network."""
from __future__ import annotations

import importlib.util
import sys
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("agent_check_updates", HERE.parent / "tools" / "check_updates.py")
updates = importlib.util.module_from_spec(spec)
sys.modules["agent_check_updates"] = updates
spec.loader.exec_module(updates)

OLD, NEW = "sha256:" + "a" * 64, "sha256:" + "b" * 64
VERSIONS = {"ha_mcp": "8.5.0", "base_image": {"tag": "trixie", "amd64": OLD, "aarch64": OLD},
            "agent_repo": "", "agent_ref": ""}


class TheBaseImage(unittest.TestCase):
    def test_a_newer_build_of_the_base_image_moves_its_digest_and_makes_a_release(self):
        out, lines = updates.plan(VERSIONS, "8.5.0", "", {"amd64": NEW, "aarch64": OLD})
        self.assertEqual(out["base_image"], {"tag": "trixie", "amd64": NEW, "aarch64": OLD})
        self.assertEqual(len(lines), 1)
        self.assertEqual(out["ha_mcp"], "8.5.0")

    def test_the_same_build_changes_nothing(self):
        out, lines = updates.plan(VERSIONS, "8.5.0", "", {"amd64": OLD, "aarch64": OLD})
        self.assertEqual((out, lines), (VERSIONS, []))


class TheLockFiles(unittest.TestCase):
    def test_this_repositorys_lock_files_name_what_its_pins_ask(self):
        import json
        self.assertEqual(updates.lock_problems(json.loads(updates.VERSIONS.read_text()), updates._texts()), [])

    def test_a_pin_raised_without_its_lock_is_named_with_both_versions(self):
        lock = "pillow==12.0.0 \\\n    --hash=sha256:" + "0" * 64 + "\n"
        texts = {updates.REQUIREMENTS: "Pillow==13.0.0\n", updates.DEV_INPUT: "pytest\n", updates.TOOLS_INPUT: "uv\n",
                 updates.AGENT_LOCK: lock, updates.DEV_LOCK: lock.replace("12.0.0", "13.0.0"),
                 updates.TOOLS_LOCK: lock,
                 updates.HA_MCP_LOCK: "ha-mcp==8.5.0 \\\n    --hash=sha256:" + "0" * 64 + "\n"}
        problems = updates.lock_problems(VERSIONS, texts)
        self.assertEqual(len(problems), 1, problems)
        for word in ("requirements.lock", "pillow", "12.0.0", "13.0.0"):
            self.assertIn(word, problems[0])
        # HA MCP moved in versions.json, its lock not written again
        problems = updates.lock_problems({**VERSIONS, "ha_mcp": "9.5.0"}, {**texts, updates.AGENT_LOCK: texts[updates.DEV_LOCK]})
        self.assertEqual(len(problems), 1, problems)
        self.assertIn("ha-mcp.lock", problems[0])

    def test_a_lock_that_is_missing_or_holds_no_checksum_is_refused(self):
        ok = "pillow==13.0.0 \\\n    --hash=sha256:" + "0" * 64 + "\n"
        texts = {updates.REQUIREMENTS: "Pillow==13.0.0\n", updates.AGENT_LOCK: "pillow==13.0.0\n", updates.DEV_LOCK: ok,
                 updates.TOOLS_LOCK: ok}
        problems = updates.lock_problems(VERSIONS, texts)
        self.assertEqual(len(problems), 2, problems)
        self.assertTrue(any("ha-mcp.lock" in p and "missing" in p for p in problems), problems)
        self.assertTrue(any("requirements.lock" in p and "checksum" in p for p in problems), problems)


class TheKnownFlaws(unittest.TestCase):
    def test_a_flaw_with_a_fixed_release_is_told_apart_from_one_with_none(self):
        # pip-audit's own report shape (2.10, --format json)
        report = {"dependencies": [
            {"name": "aiohttp", "version": "3.14.5", "vulns": []},
            {"name": "pillow", "version": "12.0.0", "vulns": [
                {"id": "PYSEC-1", "fix_versions": ["12.1.1"]}, {"id": "PYSEC-2", "fix_versions": ["12.3.0", "13.0.0"]},
                {"id": "PYSEC-3", "fix_versions": []}]}], "fixes": []}
        fixed, waiting = updates.flaws(report)
        self.assertEqual(len(fixed), 1)
        self.assertIn("pillow 12.0.0", fixed[0])
        self.assertIn("12.3.0", fixed[0])              # the release from which both are fixed
        self.assertIn("PYSEC-1", fixed[0])
        self.assertNotIn("PYSEC-3", fixed[0])
        self.assertEqual(len(waiting), 1)
        self.assertIn("PYSEC-3", waiting[0])
        self.assertEqual(updates.flaws({"dependencies": [{"name": "aiohttp", "version": "3.14.5", "vulns": []}]}), ([], []))


if __name__ == "__main__":
    unittest.main()
