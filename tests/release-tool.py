#!/usr/bin/env python3
"""The release tool's backport, run on real git: a bare "origin" with dev2 and main, a clone of it as the repository,
dev2's CI answered by a stand-in (no network).

⚠️ BACKPORT WAITS FOR DEV2'S CI (retro, owner 2026-12-18: "Do"): right after ship's PUBLISHED, dev2's run was still
going and backport refused at once ("dev2's CI for … is pending, not green: nothing merged"). It now waits while the
run is queued or running, merges once green, and refuses on a failure, main untouched.

Run: python3 tests/release-tool.py   (also part of `npm run test:proxy`)
"""
from __future__ import annotations

import importlib.util
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("release", HERE.parent / "tools" / "release.py")
release = importlib.util.module_from_spec(spec)
spec.loader.exec_module(release)

failures = 0


def ck(name: str, ok: bool, detail: object = "") -> None:
    global failures
    print(f"  {'PASS' if ok else 'FAIL'}  {name}" + ("" if ok else f"\n        {detail}"))
    failures += 0 if ok else 1


def sh(cwd: Path, *args: str) -> str:
    env = {"GIT_AUTHOR_NAME": "t", "GIT_AUTHOR_EMAIL": "t@example.invalid", "GIT_COMMITTER_NAME": "t",
           "GIT_COMMITTER_EMAIL": "t@example.invalid", "PATH": "/usr/bin:/bin", "HOME": str(cwd)}
    return subprocess.run(["git", *args], cwd=cwd, env=env, check=True, capture_output=True, text=True).stdout


def villa(tmp: Path) -> Path:
    """origin (bare): main with its own channel folder; dev2 one commit ahead with a new version. Returns a clone."""
    seed = tmp / "seed"
    seed.mkdir()
    sh(seed, "init", "-q", "-b", "main")
    (seed / "villa-kiosk").mkdir()
    (seed / "villa-kiosk" / "config.yaml").write_text('version: "1.0.0"\n')
    sh(seed, "add", ".")
    sh(seed, "commit", "-q", "-m", "start")
    sh(seed, "checkout", "-q", "-b", "dev2")
    (seed / "villa-kiosk" / "config.yaml").write_text('version: "1.0.1"\n')
    sh(seed, "commit", "-q", "-am", "1.0.1")
    sh(seed, "checkout", "-q", "main")
    (seed / release.CHANNEL_DIR).mkdir()
    (seed / release.CHANNEL_DIR / "config.yaml").write_text('version: "1.0.0"\n')
    sh(seed, "add", ".")
    sh(seed, "commit", "-q", "-m", "channel")
    sh(tmp, "clone", "-q", "--bare", str(seed), "origin.git")
    sh(tmp, "clone", "-q", str(tmp / "origin.git"), "repo")
    sh(tmp / "repo", "config", "user.name", "t")
    sh(tmp / "repo", "config", "user.email", "t@example.invalid")
    return tmp / "repo"


def run(answers: list[str] | None = None, green_at: float | None = None) -> tuple[object, list[float], str, str]:
    """Backport with dev2's CI answering `answers` in turn (the last one repeated), or "pending" until the clock reaches
    `green_at` s, then "success". Its clock is a stand-in that a sleep moves on; the defaults (one call a minute, 20
    min) as the owner runs it. Returns the result, the moments dev2's CI was asked, origin's main before and after."""
    with tempfile.TemporaryDirectory() as t:
        repo = villa(Path(t))
        release.ROOT = repo
        dev2 = sh(repo, "rev-parse", "origin/dev2").strip()
        before = sh(repo, "rev-parse", "origin/main").strip()
        now = [0.0]
        asked: list[float] = []

        def sleep(s: float) -> None:
            now[0] += s

        def ci(sha: str) -> str:
            if sha != dev2:
                return "success"        # main's build after the merge
            asked.append(now[0])
            if green_at is not None:
                return "success" if now[0] >= green_at else "pending"
            return answers[min(len(asked) - 1, len(answers) - 1)]

        try:
            result: object = release.backport(True, False, wait_minutes=1, ci=ci, clock=lambda: now[0], sleep=sleep)
        except release.ReleaseError as e:
            result = e
        sh(repo, "fetch", "-q", "origin")
        after = sh(repo, "rev-parse", "origin/main").strip()
        merged = sh(repo, "merge-base", "--is-ancestor", dev2, "origin/main") if result == 0 else ""
        return result, asked, before, after + merged


print("  backport waits for dev2's CI:")
r, asked, before, after = run(["pending", "pending", "success"])
ck("dev2's CI pending, then green: it waits (one call a minute), then merges dev2 into main",
   r == 0 and asked == [0, 60, 120] and after != before, (r, asked, before, after))
r, asked, before, after = run(["pending", "failure"])
ck("dev2's CI pending, then failed: refused, nothing merged",
   isinstance(r, release.ReleaseError) and "failure" in str(r) and len(asked) == 2 and after == before, (r, asked))
r, asked, before, after = run(["unknown (HTTP Error 403: rate limit exceeded)"])
ck("dev2's CI unknown: refused at once, saying why, nothing merged",
   isinstance(r, release.ReleaseError) and "403" in str(r) and len(asked) == 1 and after == before, (r, asked))
r, asked, before, after = run(["success"])
ck("dev2's CI already green: merged at once", r == 0 and asked == [0] and after != before, (r, asked))
# the limit from both sides: 20 min, the last call at the deadline (21 calls in all, under GitHub's 60 an hour)
r, asked, before, after = run(green_at=20 * 60 - 1)
ck("green just before the 20 min limit: merged", r == 0 and asked[-1] == 1200 and len(asked) == 21 and after != before,
   (r, asked[-3:]))
r, asked, before, after = run(green_at=20 * 60 + 1)
ck("green just after the 20 min limit: refused, still running, nothing merged",
   isinstance(r, release.ReleaseError) and "pending after 20 min" in str(r) and asked[-1] == 1200 and len(asked) == 21
   and after == before, (r, asked[-3:]))

# ── a workflow file GitHub cannot read is refused before the commit (retro, 2026-12-25) ──
names = lambda staged: [name for name, _ in release.ship_checks(staged)]  # noqa: E731
ck("a staged workflow file adds the workflow check to ship's checks, and nothing else does",
   release.WORKFLOWS[0] in names([".github/workflows/ci.yaml", "src/a.ts"])
   and release.WORKFLOWS[0] not in names(["src/a.ts", "rootfs/usr/bin/supervisor-proxy.py"]),
   (names([".github/workflows/ci.yaml"]), names(["src/a.ts"])))
cw = importlib.util.spec_from_file_location("check_workflows", HERE.parent / "tools" / "check_workflows.py")
check = importlib.util.module_from_spec(cw)
cw.loader.exec_module(check)
with tempfile.TemporaryDirectory() as d:
    bad, good = Path(d) / "ci.yaml", Path(d) / "ok.yaml"
    bad.write_text("on: push\njobs:\n  t:\n    steps:\n      - run: pip install --only-binary=:all: -r x.txt\n")
    good.write_text('on: push\njobs:\n  t:\n    steps:\n      - run: "pip install --only-binary=:all: -r x.txt"\n')
    found = check.problems([bad, good])
ck("the line that broke 2.496.1106 is named with its file and line; the same line quoted reads",
   len(found) == 1 and found[0].startswith("ci.yaml line 5:"), found)
ck("this repository's own workflow files read", check.main([]) == 0)

print("✅ the release tool's backport" if failures == 0 else f"❌ {failures} failed")
sys.exit(1 if failures else 0)
