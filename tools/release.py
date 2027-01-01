#!/usr/bin/env python3
"""The VESTA Kiosk's release: `gates`, `tests`, `ship` and `backport`.

    python3 tools/release.py gates                    # every check (what CI runs), then a summary
    python3 tools/release.py tests                    # before a ship: the test files naming a changed file
    python3 tools/release.py ship -F msg.txt          # version, build, commit, push dev2, wait until published
    python3 tools/release.py ship -F msg.txt --entry note.md   # same, the changelog entry written for you
    python3 tools/release.py backport --owner-asked   # merge dev2 into main, wait for main's build

The top `## x.y.z` heading of villa-kiosk/CHANGELOG.md is the version; `ship` copies it into package.json,
villa-kiosk/config.yaml and the lockfile. `--entry note.md` writes that heading for you: the next patch version above
the released one, then the note, at the top of the changelog, staged. CI is the gate: build.yaml runs `gates` before it builds and publishes the
image. Home Assistant reads manifests from main only, so `ship` exits 0 once CI has written the channel's manifest
there naming the version (3: pushed, not published yet; 2: refused, nothing pushed).
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
IN_CI = os.environ.get("GITHUB_ACTIONS") == "true"

BRANCH = "dev2"
CHANNEL_DIR = "villa-kiosk-dev2"      # written on main by build.yaml's sync-dev2-manifest
CHANGELOG = "villa-kiosk/CHANGELOG.md"
CONFIG = "villa-kiosk/config.yaml"
PACKAGE = "package.json"
LOCKFILE = "package-lock.json"
PROXY = "rootfs/usr/bin/supervisor-proxy.py"
BUILD = ("Types and bundle", ["npm", "run", "build"])
HARD_RULES = ("The two hard rules", ["npm", "run", "test:hard-rules:ci"])
# Deliberately untracked inputs: run where they exist.
PLAINTEXT_RULES = (".scratch/forbidden-tokens.txt", ("The hard rules, plaintext list", ["npm", "run", "test:hard-rules"]))
SECURITY = (".scratch/security/security_test.py",
            ("The proxy's security suite", [sys.executable, ".scratch/security/security_test.py"]))
#: ⚠️ A WORKFLOW GITHUB CANNOT READ STOPS EVERY OTHER CHECK (retro, 2026-12-25; owner: "yes, proceed to the recommended
#: ones"): 2.496.1106 was pushed with one, and no build started. Read as YAML when one is staged: under a second.
WORKFLOW_DIR = ".github/workflows/"
WORKFLOWS = ("The workflow files read", [sys.executable, "tools/check_workflows.py"])

GATES: list[tuple[str, list[str]]] = [
    BUILD,
    ("Tests", ["npm", "test"]),
    HARD_RULES,
    ("The proxy's rules", ["npm", "run", "test:proxy"]),
]


class ReleaseError(RuntimeError):
    pass


def local(*extras: tuple[str, tuple[str, list[str]]]) -> list[tuple[str, list[str]]]:
    return [gate for need, gate in extras if (ROOT / need).exists()]


def run_gate(name: str, cmd: list[str], limit_s: float | None = None) -> bool:
    """One check; its output shown when it fails (always in CI, inside a log group). Stopped after `limit_s`."""
    print(f"::group::{name}" if IN_CI else f"── {name}", flush=True)
    p = subprocess.Popen(cmd, cwd=ROOT, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                         start_new_session=True)
    try:
        out, _ = p.communicate(timeout=limit_s)
    except BaseException as e:        # too long, Ctrl-C: what it started (npm's node, the test workers) ends with it
        try:
            os.killpg(p.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        if not isinstance(e, subprocess.TimeoutExpired):
            raise
        out, _ = p.communicate()
        out += f"\n❌ did not end: stopped after {limit_s / 60:g} min\n"
    if IN_CI or p.returncode:
        sys.stdout.write(out)
    if IN_CI:
        print("::endgroup::", flush=True)
        if p.returncode:
            print(f"::error title={name}::failed (exit {p.returncode})", flush=True)
    return p.returncode == 0


def run_all(plan: list[tuple[str, list[str]]], limit_s: float | None = None) -> bool:
    """Every check, even after a red one; then which failed."""
    failed = [name for name, cmd in plan if not run_gate(name, cmd, limit_s)]
    print(f"❌ failed: {', '.join(failed)}" if failed else f"✅ all {len(plan)} pass")
    return not failed


def ship_checks(staged: list[str]) -> list[tuple[str, list[str]]]:
    """What ship runs before committing: the build, the hard rules (they scan what is staged), the security suite
    when the proxy is staged, and the workflow files' reading when one is staged. Everything else is CI's."""
    return ([BUILD, HARD_RULES] + local(PLAINTEXT_RULES) + (local(SECURITY) if PROXY in staged else [])
            + ([WORKFLOWS] if any(f.startswith(WORKFLOW_DIR) for f in staged) else []))


# ── the tests before a ship ──────────────────────────────────────────────────
TESTS_DIR = "tests/oracles"
#: Where `tests` writes what it ran on and how it ended, for `ship` to read (under .git, never committed).
STAMP = "vesta-tests-stamp.json"
#: What `ship` itself writes: left out of the fingerprint, or every ship would read "changed since the tests ran".
SHIP_WRITES = {CHANGELOG, CONFIG, PACKAGE, LOCKFILE}
#: ⚠️ RUN AS IF IT WERE LATER (owner, 2027-01-01: "fix this so it doesn't appear again"): CI runs every test on today's
#: date; here the picked ones run on a day further off than anything the villa keeps, so a date that will go stale is
#: seen when it is written, not on the release a year on. One run each, none added.
DAYS_AHEAD = 400
LATER = ["env", f"VESTA_TESTS_DAYS_AHEAD={DAYS_AHEAD}", f"PYTHONPATH={ROOT / 'tests' / 'later'}"]
PROXY_TESTS = ("The proxy's and the release tool's rules", [*LATER, "npm", "run", "test:proxy"])
TESTS_LIMIT_S = 20 * 60


def _named(f: str) -> re.Pattern | None:
    """What a test's text holds when it names the changed file `f`. A name of its own (TicketCard, 03-panels) counts
    wherever it stands as a whole word; an everyday word (screen, kind) only as a path or an import names it
    ("/screen.ts", "/screen\""), and one many folders share (index, types) only after its folder. Outside src/, the
    file's full name (roles.json). None for a file no test names."""
    p = Path(f)
    if f.startswith(("rootfs/", "public/")) or f == "index.html":
        return re.compile(rf"(?<![\w-]){re.escape(p.name)}(?![\w-])")
    if not f.startswith(("src/", "tests/consistency/")):
        return None
    if p.stem in ("index", "types", "utils"):
        return re.compile(rf"(?<![\w-]){re.escape(p.parent.name)}/{p.stem}(?![\w-])")
    if p.stem.islower() and p.stem.isalpha():
        return re.compile(rf"[/\"'`]{p.stem}(?:\.\w+)?[\"'`]")
    return re.compile(rf"(?<![\w-]){re.escape(p.stem)}(?![\w-])")


def tests_naming(changed: list[str], tests: dict[str, str]) -> list[str]:
    """The test files to run for these changed files: the changed ones themselves, and those naming a changed file."""
    picked = set(changed) & set(tests)
    for f in changed:
        if (named := _named(f)) is not None:
            picked |= {name for name, text in tests.items() if named.search(text)}
    return sorted(picked)


def changed_files() -> list[str]:
    """What differs from the released dev2, committed or not, and the new files."""
    # the same list before and after staging: new files of every folder, and a renamed file under both its names
    return sorted(set(git("diff", "--name-only", "--no-renames", f"origin/{BRANCH}").split())
                  | set(git("ls-files", "--others", "--exclude-standard").split()))


def test_plan(changed: list[str]) -> list[tuple[str, list[str]]]:
    """The test runs these changed files owe: none when no test names them."""
    tests = {str(p.relative_to(ROOT)): p.read_text() for p in (ROOT / TESTS_DIR).glob("*.mjs")}
    files = tests_naming(changed, tests)
    plan = [(f"{len(files)} test files name a changed file: {' '.join(Path(f).stem for f in files)}",
             [*LATER, "node", "--no-warnings", "--import", "./tests/consistency/register.mjs", "--test",
              "--test-concurrency=4", *files])] if files else []
    if any(f.startswith(("rootfs/", "tools/")) or re.fullmatch(r"tests/.+\.py", f) for f in changed):
        plan.append(PROXY_TESTS)
    return plan


def fingerprint(changed: list[str]) -> str:
    """One hash of what the changed files hold now and of the dev2 they sit on, but what ship itself writes: the same
    before and after staging."""
    h = hashlib.sha256(git("rev-parse", f"origin/{BRANCH}").encode())
    if (ROOT / PACKAGE).is_file():      # its dependencies count, the version ship writes does not
        h.update(re.sub(r'^  "version":.*$', "", (ROOT / PACKAGE).read_text(), count=1, flags=re.M).encode())
    for f in sorted(set(changed) - SHIP_WRITES):
        p = ROOT / f
        h.update(f.encode() + b"\0" + (p.read_bytes() if p.is_file() else b"(gone)") + b"\0")
    return h.hexdigest()


def stamp_path() -> Path:
    return (ROOT / git("rev-parse", "--git-path", STAMP).strip()).resolve()


def run_tests() -> int:
    """⚠️ PICKED HERE, NOT BY A SEARCH TYPED BY HAND (retro, 2026-12-31): three searches typed in one afternoon picked
    three different lists, and a file pinning the old screen was found by luck. How it ended is kept for `ship`."""
    changed = changed_files()
    plan = test_plan(changed)
    if not plan:
        print("no test file names a changed file: CI runs them all")
        return 0
    ran_on = fingerprint(changed)     # before the run: a file edited while it runs is not stamped as tested
    ok = run_all(plan, TESTS_LIMIT_S)
    stamp_path().write_text(json.dumps({"files": ran_on, "ok": ok}))
    return 0 if ok else 1


def tests_owed() -> str | None:
    """Why `ship` refuses, or None: the last `tests` run must be green on these very files."""
    changed = changed_files()
    if not test_plan(changed):
        return None
    try:
        stamp = json.loads(stamp_path().read_text())
    except (OSError, ValueError):
        stamp = {}
    if stamp.get("files") != fingerprint(changed):
        return "the files changed since `release.py tests` last ran (or it never ran on them): run it, then ship"
    return None if stamp.get("ok") else "the last `release.py tests` on these files failed: fix, run it again, then ship"


# ── versions ─────────────────────────────────────────────────────────────────
def parse_version(v: str) -> tuple[int, ...]:
    if not re.fullmatch(r"\d+\.\d+\.\d+", v):
        raise ReleaseError(f"{v!r} is not a version (x.y.z)")
    return tuple(int(x) for x in v.split("."))


def changelog_version(text: str) -> str:
    m = re.search(r"^## (\S+)", text, re.M)
    if not m:
        raise ReleaseError(f"{CHANGELOG} has no `## x.y.z` entry")
    return m.group(1)


def next_version(current: str) -> str:
    major, minor, patch = parse_version(current)
    return f"{major}.{minor}.{patch + 1}"


def with_entry(changelog: str, version: str, note: str) -> str:
    """The changelog with a new top entry `## version` holding the note."""
    return f"## {version}\n\n{note.strip()}\n\n{changelog}"


def config_version(text: str) -> str:
    m = re.search(r'^version:\s*"?([^"\s]+)"?\s*$', text, re.M)
    if not m:
        raise ReleaseError(f"{CONFIG} has no version line")
    return m.group(1)


def with_config_version(text: str, version: str) -> str:
    return re.sub(r'^(version:\s*)"?[^"\s]+"?', lambda m: f'{m.group(1)}"{version}"', text, count=1, flags=re.M)


def with_package_version(text: str, version: str) -> str:
    # The one line, not json.dumps: the file keeps its formatting.
    new, n = re.subn(r'^(  "version":\s*)"[^"]*"', lambda m: f'{m.group(1)}"{version}"', text, count=1, flags=re.M)
    if n != 1:
        raise ReleaseError(f'{PACKAGE} has no top-level "version"')
    return new


# ── git and GitHub ───────────────────────────────────────────────────────────
def git(*args: str, cwd: Path | None = None, check: bool = True, env: dict | None = None) -> str:
    p = subprocess.run(["git", *args], cwd=cwd or ROOT, capture_output=True, text=True, env=env)
    if check and p.returncode:
        raise ReleaseError(f"git {' '.join(args)}: {(p.stderr or p.stdout).strip()}")
    return p.stdout


def published_version() -> str | None:
    """The version Home Assistant is offered on the dev2 channel: its manifest on origin/main."""
    git("fetch", "-q", "origin", "main")
    p = subprocess.run(["git", "show", f"origin/main:{CHANNEL_DIR}/config.yaml"], cwd=ROOT, capture_output=True,
                       text=True)
    return config_version(p.stdout) if p.returncode == 0 else None


def ci_state(sha: str) -> str:
    """"success" | "failure" | "pending" | "limited <s>" | "unknown (<why>)": the CI runs of `sha` (the repository is
    public). "limited": GitHub's 60 calls an hour without a token are used up, for `s` seconds more."""
    m = re.search(r"github\.com[:/]([^/]+)/([^/.]+?)(?:\.git)?$", git("remote", "get-url", "origin").strip())
    if not m:
        return "unknown (origin is not a GitHub repository)"
    api = f"https://api.github.com/repos/{m.group(1)}/{m.group(2)}/actions/runs?head_sha={sha}&per_page=20"
    try:
        req = urllib.request.Request(api, headers={"Accept": "application/vnd.github+json"})
        with urllib.request.urlopen(req, timeout=10) as r:
            runs = json.load(r).get("workflow_runs") or []
    except urllib.error.HTTPError as e:
        if e.code in (403, 429) and e.headers.get("x-ratelimit-remaining") == "0":
            return f"limited {max(0, int(e.headers.get('x-ratelimit-reset') or 0) - int(time.time())) + 5}"
        return f"unknown ({e})"
    except Exception as e:  # noqa: BLE001 — not knowing is not failing
        return f"unknown ({e})"
    if any(r.get("conclusion") == "failure" for r in runs):
        return "failure"
    return "success" if runs and all(r.get("status") == "completed" for r in runs) else "pending"


def wait_for(state, what: str, minutes: float, poll: float) -> int:
    """Poll `state()` ("published", "failure" or anything else) until published, failed or out of time."""
    deadline = time.monotonic() + minutes * 60
    while time.monotonic() < deadline:
        s = state()
        if s == "published":
            print(f"✅ PUBLISHED: {what}")
            return 0
        if s == "failure":
            print("❌ pushed, NOT published: CI failed. Read the run, fix, ship again.")
            return 3
        time.sleep(poll)
    print(f"⏳ pushed, NOT published after {minutes:g} min: read the CI run.")
    return 3


# ── ship ─────────────────────────────────────────────────────────────────────
def ship(message: str | None, dry_run: bool, wait_minutes: float, poll: float = 15,
         checks=ship_checks, ci=ci_state, entry: str | None = None) -> int:
    git("fetch", "-q", "origin", BRANCH)
    if git("rev-parse", "--abbrev-ref", "HEAD").strip() == "main":
        raise ReleaseError("on main: releases go from dev2 (main changes only by the owner's backport)")
    if subprocess.run(["git", "merge-base", "--is-ancestor", f"origin/{BRANCH}", "HEAD"], cwd=ROOT).returncode:
        raise ReleaseError(f"HEAD does not contain origin/{BRANCH}: pull first")
    if git("diff", "--name-only").strip():
        raise ReleaseError("unstaged changes in tracked files: stage what ships (by name) or stash the rest")
    if not dry_run and (owed := tests_owed()):
        raise ReleaseError(owed)
    current = config_version(git("show", f"HEAD:{CONFIG}"))
    staged = git("diff", "--cached", "--name-only").split()
    if entry is not None:
        if CHANGELOG in staged:
            raise ReleaseError(f"--entry writes {CHANGELOG}'s top entry: unstage your own entry, or drop --entry")
        if not entry.strip():
            raise ReleaseError("the --entry note is empty")
        if not message and not dry_run:
            raise ReleaseError("a commit message is needed (-m or -F)")
        if dry_run:
            print(f"  dry run: --entry would add `## {next_version(current)}` at the top of {CHANGELOG}")
        else:
            (ROOT / CHANGELOG).write_text(with_entry((ROOT / CHANGELOG).read_text(), next_version(current), entry))
            git("add", CHANGELOG)
            staged.append(CHANGELOG)
    if CHANGELOG not in staged and not (entry is not None and dry_run):
        raise ReleaseError(f"{CHANGELOG} is not staged: its new top entry names the version (or pass --entry note.md)")
    version = next_version(current) if entry is not None else changelog_version((ROOT / CHANGELOG).read_text())
    if parse_version(version) <= parse_version(current):
        raise ReleaseError(f"the changelog's top entry is {version}, not above {current}: add the entry at the TOP")
    plan = checks(staged)
    print(f"VESTA (dev2): {current} → {version}; ships {', '.join(staged)}")
    if dry_run:
        print(f"  dry run: write the version, run {', '.join(n for n, _ in plan)}, commit, push {BRANCH}, "
              f"wait ≤ {wait_minutes:g} min for {CHANNEL_DIR}/ on main")
        return 0
    if not message:
        raise ReleaseError("a commit message is needed (-m or -F)")

    (ROOT / PACKAGE).write_text(with_package_version((ROOT / PACKAGE).read_text(), version))
    (ROOT / CONFIG).write_text(with_config_version((ROOT / CONFIG).read_text(), version))
    if (ROOT / LOCKFILE).exists():
        p = subprocess.run(["npm", "install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund"],
                           cwd=ROOT, capture_output=True, text=True)
        if p.returncode:
            raise ReleaseError("npm install --package-lock-only failed:\n" + p.stderr[-1500:])
        git("add", LOCKFILE)
    git("add", PACKAGE, CONFIG)

    if not run_all(plan):
        raise ReleaseError("a check failed: nothing committed (the version is written; fix, stage, ship again)")
    subprocess.run(["git", "commit", "-q", "-F", "-"], cwd=ROOT, input=message, text=True, check=True)
    print(git("log", "-1", "--format=  committed %h %s").rstrip())
    git("push", "-q", "origin", f"HEAD:{BRANCH}")
    sha = git("rev-parse", "HEAD").strip()
    print(f"  pushed; CI checks, builds and publishes {CHANNEL_DIR}/ on main…")
    polls = [0]

    def state() -> str:
        if published_version() == version:
            return "published"
        polls[0] += 1
        return ci(sha) if polls[0] % 4 == 0 else "pending"   # the API allows 60 calls an hour

    return wait_for(state, f"Home Assistant offers VESTA (dev2) {version}", wait_minutes, poll)


# ── backport ─────────────────────────────────────────────────────────────────
def settled(ci, sha: str, minutes: float, poll: float, clock=time.monotonic, sleep=time.sleep) -> str:
    """`sha`'s CI state once it is no longer "pending" (queued or running), or "pending" after `minutes`: asked at
    once, then every `poll` s, the last time at the deadline.
    ⚠️ GITHUB'S HOURLY LIMIT IS WAITED OUT, ONCE (retro, 2026-12-31): the Agent's releases of that hour had used the 60
    calls, and the backport the owner had asked for stopped at once. That wait is not counted in `minutes`."""
    deadline, waited = clock() + minutes * 60, False
    while True:
        s = ci(sha)
        if s.startswith("limited ") and not waited:
            waited, pause = True, min(float(s.split()[1]), 3700)
            print(f"  GitHub's hourly limit is used up: asking again in {pause / 60:.0f} min…")
            sleep(pause)
            deadline += pause
        elif s == "pending" and clock() < deadline:
            sleep(min(poll, deadline - clock()))
        else:
            return s


def backport(owner_asked: bool, dry_run: bool, wait_minutes: float, poll: float = 60, ci=ci_state,
             ci_minutes: float = 20, clock=time.monotonic, sleep=time.sleep) -> int:
    """Merge origin/dev2 into origin/main in a temporary worktree. main's own folders (the channels CI writes there:
    on main, not on dev2) are kept; every other path must equal dev2's, which dev2's green CI already checked.
    ⚠️ IT WAITS FOR DEV2'S CI (retro, owner 2026-12-18: "Do"): right after ship's PUBLISHED, dev2's run is still going
    and a backport refused at once; it waits up to `ci_minutes` while that run is queued or running, merges once
    green, refuses on a failure, an unknown state (with its reason) or when still running at the end. One call every
    `poll` s, as ship's (one a minute): GitHub allows 60 an hour without a token, and the defaults stay under it, dev2's
    wait at most 21 calls (20 min) and main's build wait at most 31 (30 min), 52 in all."""
    if not owner_asked:
        raise ReleaseError("main changes only when the owner asks: run with --owner-asked")
    git("fetch", "-q", "origin", BRANCH, "main")
    want = config_version(git("show", f"origin/{BRANCH}:{CONFIG}"))
    head = git("rev-parse", f"origin/{BRANCH}").strip()
    if dry_run:
        print(f"backport {BRANCH} {want} ({head[:8]}, its CI: {ci(head)}) into main")
        return 0
    already = subprocess.run(["git", "merge-base", "--is-ancestor", head, "origin/main"], cwd=ROOT, capture_output=True)
    if already.returncode == 0:              # a second backport of the same dev2: say so, never a traceback
        print(f"  main already has {BRANCH} {want}: nothing to backport")
        return 0
    print(f"backport {BRANCH} {want} ({head[:8]}) into main: waiting ≤ {ci_minutes:g} min for its CI…")
    state = settled(ci, head, ci_minutes, poll, clock, sleep)
    if state != "success":
        late = f" after {ci_minutes:g} min" if state == "pending" else ""
        raise ReleaseError(f"{BRANCH}'s CI for {head[:8]} is {state}{late}, not green: nothing merged")
    print("  its CI is green")
    # ⚠️ THE COMMIT WHOSE CI WAS READ, NEVER "dev2 as it is now": a ship during the wait moves origin/dev2 (every
    # worktree shares it), and CI writes to main at each release (review, 2026-12-31).
    git("fetch", "-q", "origin", "main")
    on = lambda ref: set(git("ls-tree", "--name-only", ref).split())
    keep = on("origin/main") - on(head)
    wt = Path(tempfile.mkdtemp(prefix="backport-")) / "main"
    env = {**os.environ, "VK_ALLOW_MAIN": "1"}           # main's hooks: this child only
    git("worktree", "add", "-q", "--detach", str(wt), "origin/main")
    try:
        if subprocess.run(["git", "merge", "--no-ff", "--no-commit", head], cwd=wt,
                          capture_output=True).returncode:
            raise ReleaseError("the merge does not apply cleanly")
        stray = [f for f in git("diff", "--cached", "--name-only", head, cwd=wt).split()
                 if f.split("/", 1)[0] not in keep]
        if stray:
            raise ReleaseError("the merged tree differs from dev2: " + ", ".join(stray[:10]))
        # build.yaml skips the gates for a commit whose subject starts "Backport dev2": keep the two in step.
        msg = f"Backport {BRANCH} {want} into main\n\nmain keeps its own {', '.join(sorted(keep)) or 'nothing'}.\n"
        subprocess.run(["git", "commit", "-q", "-F", "-"], cwd=wt, input=msg, text=True, env=env, check=True,
                       capture_output=True)
        sha = git("rev-parse", "HEAD", cwd=wt).strip()
        git("push", "-q", "origin", "HEAD:main", cwd=wt, env=env)
    finally:
        git("worktree", "remove", "--force", str(wt), check=False)
        shutil.rmtree(wt.parent, ignore_errors=True)
    print(f"  pushed {sha[:8]} to main; waiting for its build…")
    return wait_for(lambda: "published" if (s := ci(sha)) == "success" else s,
                    f"main is {want}, its image built", wait_minutes, poll)


def main(argv: list[str] | None = None) -> int:
    sys.stdout.reconfigure(line_buffering=True)
    ap = argparse.ArgumentParser(prog="release.py", description=__doc__.split("\n\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("gates", help="every check: what CI runs (off CI, also the untracked local ones)")
    sub.add_parser("tests", help="before a ship: the test files naming a changed file")
    s = sub.add_parser("ship", help="version, build, commit, push dev2, wait until published")
    s.add_argument("-m", "--message")
    s.add_argument("-F", "--file", help="read the commit message from a file")
    s.add_argument("--entry", help="a file holding the changelog note: ship writes it under the next version")
    b =sub.add_parser("backport", help="merge dev2 into main (only when the owner asks)")
    b.add_argument("--owner-asked", action="store_true")
    for p in (s, b):
        p.add_argument("--dry-run", action="store_true")
        p.add_argument("--wait", type=float, default=30, help="minutes to wait (default 30)")
    a = ap.parse_args(argv)
    try:
        if a.cmd == "gates":
            return 0 if run_all(GATES + ([] if IN_CI else local(PLAINTEXT_RULES, SECURITY))) else 1
        if a.cmd == "tests":
            return run_tests()
        if a.cmd == "backport":
            return backport(a.owner_asked, a.dry_run, a.wait)
        return ship(Path(a.file).read_text() if a.file else a.message, a.dry_run, a.wait,
                    entry=Path(a.entry).read_text() if a.entry else None)
    except ReleaseError as e:
        print(f"❌ {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
