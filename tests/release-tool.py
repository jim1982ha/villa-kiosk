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
import contextlib
import io
import subprocess
import sys
import tempfile
import time
import urllib.error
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


def run(answers: list[str] | None = None, green_at: float | None = None, meanwhile=None) -> tuple[object, list[float], str, str]:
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
            if meanwhile:
                meanwhile(Path(t))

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
r, asked, before, after = run(["limited 600", "success"])
ck("GitHub's hourly limit is used up: it waits until it is free again, then merges",
   r == 0 and asked == [0, 600] and after != before, (r, asked))
r, asked, before, after = run(["limited 1500", "pending", "success"])
ck("  ...a wait longer than the 20 min for CI does not use them up", r == 0 and asked == [0, 1500, 1560], (r, asked))


def both_move(tmp: Path) -> None:
    """During the wait: dev2 gets a commit nobody checked (fetched by another worktree), main a release's manifest."""
    for branch, name in (("dev2", "unchecked.txt"), ("main", f"{release.CHANNEL_DIR}/new.txt")):
        sh(tmp / "seed", "checkout", "-q", branch)
        (tmp / "seed" / name).write_text("x")
        sh(tmp / "seed", "add", ".")
        sh(tmp / "seed", "commit", "-q", "-m", name)
        sh(tmp / "seed", "push", "-q", str(tmp / "origin.git"), branch)
    sh(tmp / "repo", "fetch", "-q", "origin", "dev2")
    moved.append(1)


moved: list[int] = []
seen: list[str] = []
real_git = release.git


def spy(*args: str, **kw) -> str:
    out = real_git(*args, **kw)
    if args[:2] == ("push", "-q"):
        seen.append(real_git("ls-tree", "-r", "--name-only", "HEAD", cwd=kw["cwd"]))
    return out


release.git = spy
r, asked, before, after = run(["limited 600", "success"], meanwhile=both_move)
release.git = real_git
ck("dev2 and main both moved during the wait: the commit whose CI was read is merged, never the newer one",
   r == 0 and moved == [1] and "unchecked.txt" not in seen[0] and "new.txt" in seen[0], (r, seen))
r, asked, before, after = run(["limited 600", "limited 600"])
ck("  ...still used up after that wait: refused, nothing merged",
   isinstance(r, release.ReleaseError) and "limited" in str(r) and len(asked) == 2 and after == before, (r, asked))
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

# ── the tests a ship owes (retro, 2026-12-31) ──
texts = {"tests/oracles/a.mjs": 'read("src/components/fm/TicketCard.tsx")', "tests/oracles/b.mjs": 'import("@/fm/types")',
         "tests/oracles/c.mjs": "TicketCardList, my-TicketCard and types", "tests/oracles/d.mjs": "nothing"}
ck("a changed file brings the tests naming it, not a longer name; a shared name counts with its folder; a changed test brings itself",
   release.tests_naming(["src/components/fm/TicketCard.tsx"], texts) == ["tests/oracles/a.mjs"]
   and release.tests_naming(["src/fm/types.ts"], texts) == ["tests/oracles/b.mjs"]
   and release.tests_naming(["tests/oracles/d.mjs", "README.md"], texts) == ["tests/oracles/d.mjs"])
with tempfile.TemporaryDirectory() as t:
    repo = villa(Path(t))
    release.ROOT = repo
    sh(repo, "checkout", "-q", "dev2")
    (repo / "tests" / "oracles").mkdir(parents=True)
    (repo / "src").mkdir()
    (repo / "tests" / "oracles" / "x.mjs").write_text("Lamp")
    sh(repo, "add", ".")
    sh(repo, "commit", "-q", "-m", "test")
    sh(repo, "push", "-q", "origin", "dev2")
    ran, real_run_all = [True], release.run_all
    release.run_all = lambda plan, limit_s=None: ran[0]
    lamp = repo / "src" / "Lamp.ts"
    lamp.write_text("1")
    (repo / "public").mkdir()
    (repo / "public" / "new.svg").write_text("x")
    never = release.tests_owed()
    release.run_tests()
    green = release.tests_owed()
    sh(repo, "add", ".")
    staged = release.tests_owed()
    lamp.write_text("2")
    edited = release.tests_owed()
    ran[0] = False
    release.run_tests()
    red = release.tests_owed()
    ran[0] = True
    release.run_tests()
    sh(repo, "commit", "-q", "-m", "lamp")
    sh(repo, "push", "-q", "origin", "dev2")
    sh(repo, "mv", "src/Lamp.ts", "src/Bulb.ts")
    renamed = release.tests_owed()
    release.run_all = real_run_all
ck("ship is refused before `tests` ran, after an edit and after a red run; a green run opens it, staged or not",
   bool(never and edited and red) and "failed" in red and green is None and staged is None,
   (never, green, staged, edited, red))
ck("a renamed file still owes the tests naming its old name", bool(renamed), renamed)
release.ROOT = HERE.parent
ck("a shipped file outside src/ brings the tests naming it; an everyday word counts only as a file's name",
   release.tests_naming(["rootfs/usr/share/vesta/roles.json"], {"a": 'read("vesta/roles.json")', "b": "roles"}) == ["a"]
   and release.tests_naming(["src/pages/screen.ts"], {"a": 'import("@/pages/screen")', "b": "the screen"}) == ["a"])

# ── a run that does not end, from both sides; what it started ends with it ──
said = io.StringIO()
with tempfile.TemporaryDirectory() as t, contextlib.redirect_stdout(said):
    late = Path(t) / "late"
    quick = release.run_gate("quick", ["bash", "-c", "sleep 0.1"], 5)
    slow = release.run_gate("slow", ["bash", "-c", f"echo so far; (sleep 1.5; touch {late}) & wait"], 0.5)
    time.sleep(1.6)
    left = late.exists()
ck("a run under its limit passes; one over it is stopped with what it started, and what it said is shown",
   quick and not slow and not left and "so far" in said.getvalue() and "did not end" in said.getvalue(), said.getvalue())


# ── GitHub's own words for its limit ──
def refused(remaining: str) -> str:
    def urlopen(*_a, **_k):
        raise urllib.error.HTTPError("u", 403, "no", {"x-ratelimit-remaining": remaining,
                                                      "x-ratelimit-reset": str(int(time.time()) + 100)}, None)
    keep, release.urllib.request.urlopen = release.urllib.request.urlopen, urlopen
    keep_git, release.git = release.git, lambda *_a, **_k: "https://github.com/o/r.git"
    try:
        return release.ci_state("abc")
    finally:
        release.urllib.request.urlopen, release.git = keep, keep_git


used, other = refused("0"), refused("12")
ck("a 403 with no call left says how long to wait; any other 403 stays unknown",
   used.startswith("limited ") and 100 <= int(used.split()[1]) <= 106 and other.startswith("unknown"), (used, other))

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
