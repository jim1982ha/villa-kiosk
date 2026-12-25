"""The workflow check: a file GitHub could not read is named with its line; the real ones pass."""
from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

import check_workflows as check


class Workflows(unittest.TestCase):
    def test_a_file_that_does_not_read_is_named_with_its_line(self):
        with tempfile.TemporaryDirectory() as d:
            bad = Path(d) / "ci.yaml"
            bad.write_text("on: push\njobs:\n  t:\n    steps:\n      - run: pip install --only-binary=:all: -r x.txt\n")
            good = Path(d) / "ok.yaml"
            good.write_text('on: push\njobs:\n  t:\n    steps:\n      - run: "pip install --only-binary=:all: -r x.txt"\n')
            notone = Path(d) / "notes.yaml"
            notone.write_text("a: 1\n")
            found = check.problems([bad, good, notone])
        self.assertEqual(len(found), 2)
        self.assertTrue(found[0].startswith("ci.yaml line 5:"), found)
        self.assertTrue(found[1].startswith("notes.yaml:"), found)

    def test_this_repository_s_workflows_read(self):
        self.assertEqual(check.main([]), 0)
