"""agent-host/tests/check_villa_words.py: a listed word is found by its hash, with its file and line and never the
word; a clean file passes; no list is a failure, never a pass. The words here are invented for the test."""
from __future__ import annotations

import hashlib
import importlib.util
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("check_villa_words", HERE / "check_villa_words.py")
check = importlib.util.module_from_spec(spec)
sys.modules["check_villa_words"] = check
spec.loader.exec_module(check)

ONE, THREE = "qzxplanted", "qzx made up"     # invented: a single word, and a run of three


def sha(word: str) -> str:
    return hashlib.sha256(word.encode()).hexdigest()


def run(root: Path, hashes: str | None, files: dict[str, str]) -> tuple[int, str]:
    """The check run over `files` (name → text) under `root`, with `hashes` as its list (None: no list at all)."""
    for name, text in files.items():
        (root / name).write_text(text, encoding="utf-8")
    listed = root / "hashes.txt"
    if hashes is not None:
        listed.write_text(hashes, encoding="utf-8")
    out = []
    with mock.patch.object(check, "ROOT", root), mock.patch.object(check, "HASHES", listed), \
            mock.patch("builtins.print", lambda *a, **k: out.append(" ".join(str(x) for x in a))):
        code = check.main(list(files))
    return code, "\n".join(out)


class VillaWords(unittest.TestCase):
    def test_a_listed_word_is_refused_with_its_file_and_line_and_never_printed(self):
        with tempfile.TemporaryDirectory() as d:
            code, out = run(Path(d), f"# max-ngram: 3\n{sha(ONE)}\n{sha(THREE)}\n",
                            {"clean.md": "nothing of a villa here\n",
                             "a.py": f"x = 1\n\nname = '{ONE.upper()}'\n",
                             "b.md": "first line\nthe Qzx Made\nup house\n"})
        self.assertEqual(code, 1)
        self.assertIn("a.py:3:", out)                 # whatever its case
        self.assertIn("b.md:2:", out)                 # a run of words, even across a line's end: where it starts
        self.assertNotIn("clean.md", out)
        self.assertNotIn(ONE, out.lower())
        self.assertNotIn("made up", out.lower())

    def test_a_listed_word_touching_a_sign_is_refused_too(self):
        # the end of a sentence, part of a name, part of a path, an address
        texts = {"s.md": f"We met at {ONE.capitalize()}.\n", "n.py": f"{ONE}_model = 1\n", "k.md": f"the {ONE}-kitchen\n",
                 "p.md": f"see docs/{ONE}.glb\n", "u.md": f"http://{ONE}.local/x\n"}
        with tempfile.TemporaryDirectory() as d:
            code, out = run(Path(d), f"# max-ngram: 3\n{sha(ONE)}\n{sha(THREE)}\n", texts)
        self.assertEqual(code, 1)
        for name in texts:
            self.assertIn(f"{name}:1:", out)
        self.assertNotIn(ONE, out.lower())

    def test_a_tree_without_a_listed_word_passes(self):
        with tempfile.TemporaryDirectory() as d:
            # a part of a listed run, and the word glued inside a longer one, are not the word
            code, out = run(Path(d), f"# max-ngram: 3\n{sha(ONE)}\n{sha(THREE)}\n",
                            {"a.md": f"qzx made a house\nthe{ONE}s\n"})
        self.assertEqual(code, 0, out)

    def test_no_list_or_an_empty_one_fails(self):
        for hashes in (None, "# max-ngram: 3\n"):
            with tempfile.TemporaryDirectory() as d:
                code, _out = run(Path(d), hashes, {"a.md": "anything\n"})
            self.assertEqual(code, 1, hashes)


if __name__ == "__main__":
    unittest.main()
