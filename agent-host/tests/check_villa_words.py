#!/usr/bin/env python3
"""No word of one villa in the VESTA Agent's tracked files (security audit, 2026-12-25, X1-5).

⚠️ THE KIOSK'S CHECK, REUSED (dev2 `tests/hard-rules.py`, its hashed path): the words that belong to one villa (its
name, its hostname, its model's file name) are never written in the repository, which is public. Their SHA-256 are, in
`villa-word-hashes.txt` beside this file: a copy of the Kiosk's `tests/forbidden-token-hashes.txt`, never a clear word.
Every word-like run of every tracked file is hashed, alone and joined with the words after it (up to the list's
`max-ngram`), and looked up.

⚠️ THE WORD IS NEVER PRINTED: a match names its file and its line, which is enough to find it; printing the word would
put the villa's own vocabulary in a public CI log.

⚠️ NEVER A PASS WITHOUT A LIST: a missing or empty hash list fails, it does not skip.

Run: python3 agent-host/tests/check_villa_words.py [file ...]   (default: every file git tracks)
"""
from __future__ import annotations

import hashlib
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HASHES = Path(__file__).resolve().parent / "villa-word-hashes.txt"
WORD = re.compile(r"[A-Za-z0-9_.-]+")
#: The same text cut at every sign too: a word ending a sentence ("at Word."), part of a name ("word-kitchen",
#: "word_model") or of a path ("docs/word.glb") is still that word (review, 2026-12-25: the first cut alone let those by).
PLAIN = re.compile(r"[A-Za-z0-9]+")
CUTS = (WORD, PLAIN)


def read_hashes(text: str) -> tuple[set[str], int]:
    """The list's hashes and how many words its longest entry has (`# max-ngram: N`; 1 when it does not say)."""
    hashes = {ln.strip() for ln in text.split("\n") if ln.strip() and not ln.startswith("#")}
    m = re.search(r"^# max-ngram: (\d+)", text, re.M)
    return hashes, int(m.group(1)) if m else 1


class Scan:
    """The look-up, kept across files: a run of words looked up once is not hashed again (most repeat from file to
    file, and hashing each again made the check take three times as long)."""

    def __init__(self, hashes: set[str], max_ngram: int):
        self.hashes, self.max_ngram = hashes, max(1, max_ngram)
        self.clean: set[str] = set()     # runs looked up and not listed
        self.listed: set[str] = set()    # runs looked up and listed

    def _runs(self, words: list[str]) -> set[str]:
        runs = set(words)
        for n in range(2, self.max_ngram + 1):
            runs.update(" ".join(t) for t in zip(*(words[k:] for k in range(n))))
        return runs

    def lines(self, text: str) -> list[int]:
        """The lines of `text` where a listed word (or run of up to max_ngram words) starts, each line once."""
        low = text.lower()
        runs: set[str] = set()
        for cut in CUTS:
            runs |= self._runs(cut.findall(low))
        for run in runs - self.clean - self.listed:
            (self.listed if hashlib.sha256(run.encode()).hexdigest() in self.hashes else self.clean).add(run)
        if not runs & self.listed:
            return []
        # a match: where it is (the slow way, for the rare file that has one)
        out: list[int] = []
        for cut in CUTS:
            words = [(m.group(0).lower(), num) for num, line in enumerate(text.split("\n"), 1) for m in cut.finditer(line)]
            for i, (_w, num) in enumerate(words):
                if num not in out and any(" ".join(w for w, _ in words[i:i + n]) in self.listed
                                          for n in range(1, self.max_ngram + 1) if i + n <= len(words)):
                    out.append(num)
        return sorted(out)


def matches(text: str, hashes: set[str], max_ngram: int) -> list[int]:
    """Scan.lines for one text alone."""
    return Scan(hashes, max_ngram).lines(text)


def tracked() -> list[str]:
    return subprocess.run(["git", "ls-files", "-z"], cwd=ROOT, capture_output=True, text=True,
                          check=True).stdout.split("\0")


def main(argv: list[str]) -> int:
    if not HASHES.exists():
        print(f"  FAIL  {HASHES.relative_to(ROOT)} is missing: the villa's words were not looked for")
        return 1
    hashes, max_ngram = read_hashes(HASHES.read_text(encoding="utf-8"))
    if not hashes:
        print(f"  FAIL  {HASHES.relative_to(ROOT)} lists no hash: the villa's words were not looked for")
        return 1
    files = argv or [f for f in tracked() if f]
    found: list[str] = []
    scan = Scan(hashes, max_ngram)
    for rel in files:
        fp = ROOT / rel
        if not fp.is_file():
            continue
        try:
            body = fp.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        found += [f"{rel}:{num}: a villa-specific word" for num in scan.lines(body)]
    if found:
        print("  FAIL  a villa-specific word is in a tracked file")
        for row in found[:40]:
            print(f"          {row}")
        if len(found) > 40:
            print(f"          … and {len(found) - 40} more")
        return 1
    print(f"  PASS  none of the {len(hashes)} villa words is in the {len(files)} tracked files")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
