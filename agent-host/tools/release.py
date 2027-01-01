#!/usr/bin/env python3
"""The VESTA Agent's release: `gates` and `ship`.

    python3 agent-host/tools/release.py gates              # every gate, even after a red one, then a summary (CI runs this)
    python3 agent-host/tools/release.py tests              # before a ship: the test files naming a changed file or a
                                                            # file that uses one; ship refuses without its green run
    python3 agent-host/tools/release.py ship -F msg.txt    # version → quick checks → commit → push → follow CI until published
    python3 agent-host/tools/release.py ship --dry-run     # what ship would do, changing nothing
    python3 agent-host/tools/release.py ship -F msg.txt --entry note.md   # the changelog entry written for you:
                                                            # `## <next patch>` + the note, at the top, staged

ONE VERSION: the top `## x.y.z` of vesta-agent/CHANGELOG.md, written into vesta-agent/config.yaml (what the store
offers) and agent-src/vesta-agent.yaml (the agent reads it as its __version__, the UI's cache path).

CI is the gate: agent-host.yaml runs `gates` before the image is built, so a red gate publishes nothing. ⚠️ THE TESTS
RUN ONCE, IN CI (owner, 2026-11-09: "redundant and useless test gates that make a release ship too long"): `ship` runs
only the quick checks (seconds), pushes, then follows the commit's CI run — a red run is said the moment it ends, with
the failed step — and waits for main's vesta-agent-dev/config.yaml to name the version: exit 0 when published, 1 when
CI failed, 3 when pushed but not published in time (read the CI run), 2 when refused.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import signal
import subprocess
import sys
import time
from pathlib import Path
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[2]
IN_CI = os.environ.get("GITHUB_ACTIONS") == "true"

BRANCH = "agent-dev"
CHANNEL_CONFIG = "vesta-agent-dev/config.yaml"     # written on main by CI (agent-host.yaml sync-agent-dev-manifest)
CHANGELOG = "vesta-agent/CHANGELOG.md"
VERSION_SITES = ("vesta-agent/config.yaml", "agent-host/agent-src/vesta-agent.yaml")
#: Every version of each starter skill a release shipped (vesta_agent.skills.record_shipped): a skill whose
#: fingerprint is not in it is taken for one the villa edited, and never updated again.
STARTER = "agent-host/agent-src/starter/"
STARTER_SKILLS = STARTER + "skills/"
SHIPPED_SKILLS = "agent-host/agent-src/starter/shipped-skills.json"
#: The agreement with the VESTA Kiosk: the Kiosk's file on its branch, and this app's copy of it.
KIOSK_AGREEMENT, KIOSK_BRANCH = "rootfs/usr/share/vesta/agent-contract.json", "dev2"
AGREEMENT_COPY = "agent-host/rootfs/opt/vesta/host/agent-contract.json"

#: Off CI, agent-host/.venv (gitignored; uv venv --python 3.13; pyyaml pytest pytest-xdist ruff
#: -r agent-src/requirements.txt). This machine has no `python` and its python3 lacks pytest.
VENV_PY = ROOT / "agent-host" / ".venv" / "bin" / "python"
PY = str(VENV_PY) if not IN_CI and VENV_PY.exists() else sys.executable
SRC = "agent-host/agent-src"

# (name, command, working directory under ROOT, run by ship too). CI also starts the built image (container_test.sh).
GATES: list[tuple[str, list[str], str, bool]] = [
    ("The VESTA Kiosk is untouched", ["bash", "agent-host/tests/check_isolation.sh", "origin/main"], ".", True),
    ("The app manifest agrees with what the Supervisor reads", [PY, "agent-host/tests/check_manifest.py"], ".", True),
    # the image installs from the lock files, never from the pins: a pin raised without `--lock` would ship the old
    # version with nothing said (security audit, 2026-12-25). Reads four files, no network.
    ("The lock files name the versions the pins ask", [PY, "agent-host/tools/check_updates.py", "--check-locks"], ".", True),
    # the Kiosk's hashed check, for this branch's files (security audit, 2026-12-25, X1-5): the villa's own words are
    # kept as hashes, every word of every tracked file is hashed and looked up; a match names its file and line only
    ("No word of one villa is in a tracked file", [PY, "agent-host/tests/check_villa_words.py"], ".", True),
    # a workflow GitHub cannot read stops every other check from running (retro, 2026-12-25): under a second
    ("The workflow files read", [PY, "agent-host/tests/check_workflows.py"], ".", True),
    ("The code compiles and every name it uses is defined",
     [PY, "-m", "ruff", "check", "--no-cache", "--select", "E9,F", "vesta_agent", "vesta_shared", "starter"], SRC, True),
    # a test checks what a person sees, never the code's text (CLAUDE.md): one read the words of run_code_job and
    # failed 0.12.580 when they moved into a helper, with nothing wrong (retro, 2026-12-17)
    ("No test reads the code's text",
     ["bash", "-c", "! grep -rn --include=*.py -e 'getsource' -e '__code__' tests"], SRC, True),
    # tests/villa/ (real data, gitignored) is collected too wherever it exists; the host's tests ride along.
    ("The VESTA Agent's tests",
     [PY, "-m", "pytest", "tests", "../tests/test_kiosk_contract.py", "../tests/test_release.py",
      "../tests/test_host_log.py", "../tests/test_check_updates.py", "../tests/test_check_villa_words.py",
      "../tests/test_check_workflows.py",
      "-q", "-p", "no:cacheprovider", "-n", "auto"], SRC, False),
]


class ReleaseError(RuntimeError):
    pass


#: How long one gate or one test run may take here before it is stopped: CI's own limit for its gates
#: (agent-host.yaml, timeout-minutes). ⚠️ NOTHING STOPPED A RUN ON THIS MACHINE (retro, 2026-12-25): one test froze, and
#: the helper that had started the run waited on it for 5h 17min.
#: In CI the step's own 20min covers every gate together and would always fire first, saying nothing: 15min there.
RUN_LIMIT_S = (15 if IN_CI else 20) * 60


def bounded(cmd: list[str], cwd: Path, limit_s: float = RUN_LIMIT_S, capture: bool = False) -> tuple[int, str]:
    """`cmd` run to its end, or stopped with everything it started once `limit_s` is over: (exit code, what it printed
    when `capture`). 124 when stopped, as `timeout` answers."""
    p = subprocess.Popen(cmd, cwd=cwd, stdout=subprocess.PIPE if capture else None,
                         stderr=subprocess.STDOUT if capture else None, text=True, start_new_session=True)
    def end() -> None:
        try:
            os.killpg(p.pid, signal.SIGKILL)        # its own session: the test workers it started go with it
        except ProcessLookupError:
            pass
    try:
        out, _ = p.communicate(timeout=limit_s)
        return p.returncode, out or ""
    except subprocess.TimeoutExpired:
        end()
        out, _ = p.communicate()
        said = f"\n❌ did not end: stopped after {limit_s / 60:g}min. A test that waits for ever is a failure.\n"
        return 124, (out or "") + said
    except BaseException:
        # ⚠️ STOPPED FROM OUTSIDE (Ctrl-C, `timeout`, a helper ended; main turns SIGTERM into an exit): in its own
        # session the run would outlive this command, the very thing the limit is for (review, 2026-12-25)
        end()
        raise


def run_gates(quick: bool = False) -> bool:
    """Run every gate (or only ship's), even after a failure; print a summary; True when all pass."""
    results = []
    for name, cmd, cwd, in_ship in GATES:
        if quick and not in_ship:
            continue
        print(f"::group::{name}" if IN_CI else f"\n═══ {name} ═══", flush=True)
        start = time.monotonic()
        code, out = bounded(cmd, ROOT / cwd, capture=True)
        sys.stdout.write(out)
        if IN_CI:
            print("::endgroup::", flush=True)
            if code:
                print(f"::error title={name}::failed (see the log group above)", flush=True)
        results.append((name, code == 0, time.monotonic() - start))
    print("\n── gates ─────────────────────────────────────────")
    for name, ok, took in results:
        print(f"  {'✅ pass' if ok else '❌ FAIL'}  {name}  ({took:.0f} s)")
    failed = sum(not ok for _, ok, _ in results)
    print(f"── {failed} failed of {len(results)}" if failed else "── all gates pass")
    return not failed


# ── The tests before a ship ──────────────────────────────────────────────────

def _named(f: str) -> re.Pattern | None:
    """What a text holds when it names the changed file `f` (`desk.py`, `words.yaml`) or, for a Python file, its
    module: in an import, or dotted (`vesta_agent.app`). None for what picks nothing: a file outside the app, and its
    own prose (its CHANGELOG, ARCHITECTURE.md)."""
    p = Path(f)
    if not f.startswith("agent-host/") or (p.suffix == ".md" and not f.startswith(STARTER)):
        return None
    names = rf"(?<![\w-]){re.escape(p.name)}\b"
    if p.suffix == ".py" and p.stem != "__init__":
        st = re.escape(p.stem)
        names += (rf"|^[ \t]*(?:from[ \t]+[\w.]+[ \t]+)?import[ \t]+(?:\([^)]*|[^\n(]*)\b{st}\b"
                  rf"|^[ \t]*from[ \t]+(?:[\w.]*\.)?{st}[ \t]+import\b|\bvesta_(?:agent|shared)\.(?:\w+\.)*{st}\b")
    return re.compile(names, re.M)


def tests_naming(changed: list[str], tests: dict[str, str]) -> list[str]:
    """The test files to run for these changed files: the changed ones themselves, and those whose text names a changed
    file or its module (_named). `tests`: path → its text."""
    picked = set(changed) & set(tests)
    for f in changed:
        if (named := _named(f)) is not None:
            picked |= {name for name, text in tests.items() if named.search(text)}
    return sorted(picked)


#: A changed file with more users than this brings none of them: it is used everywhere (limits.py: 172 of the 198 test
#: files with its users), and "the tests of what uses it" would be the whole suite, which runs once, in CI.
USERS_MOST = 5


def users_of(changed: list[str], sources: dict[str, str]) -> list[str]:
    """The app's own Python files that IMPORT a changed one (a file that only names it in a comment is no user): one
    step of "who uses me", for a file with at most USERS_MOST users. ⚠️ A HELPER'S TESTS ARE OFTEN ITS USER'S (retro,
    2026-12-25): cadence.py changed, the two tests that drive it through app.py name `app` and not `cadence`, were not
    picked, and 0.12.599 failed in CI. `sources`: path → its text."""
    out = set()
    for f in changed:
        p = Path(f)
        if p.suffix != ".py" or p.stem == "__init__" or _named(f) is None:
            continue
        st = re.escape(p.stem)
        imported = re.compile(rf"^[ \t]*(?:from[ \t]+[\w.]+[ \t]+)?import[ \t]+(?:\([^)]*|[^\n(]*)\b{st}\b"
                              rf"|^[ \t]*from[ \t]+(?:[\w.]*\.)?{st}[ \t]+import\b", re.M)
        users = {name for name, text in sources.items() if name != f and imported.search(text)}
        if len(users) <= USERS_MOST:
            out |= users
    return sorted(out - set(changed))


TEST_DIRS = (SRC + "/tests", "agent-host/tests")
CODE_DIRS = (SRC + "/vesta_agent", SRC + "/vesta_shared")
#: Where `tests` writes what it ran and how it ended, for `ship` to read (never committed: under .git).
STAMP = "vesta-tests-stamp.json"
#: What `ship` itself writes: left out of the fingerprint, or every ship would read "changed since the tests ran".
SHIP_WRITES = (CHANGELOG, *VERSION_SITES, SHIPPED_SKILLS, AGREEMENT_COPY)


def _texts(dirs: tuple[str, ...], pattern: str) -> dict[str, str]:
    return {str(p.relative_to(ROOT)): p.read_text(encoding="utf-8") for d in dirs for p in (ROOT / d).rglob(pattern)}


def changed_files() -> list[str]:
    # the same list before and after staging: new files of every folder, and a renamed file under both its names
    return (git("diff", "--name-only", "--no-renames", f"origin/{BRANCH}").split()
            + git("ls-files", "--others", "--exclude-standard").split())


def picked_tests(changed: list[str]) -> list[str]:
    """The test files `tests` runs for these changed files: those naming one, or naming a file that uses one."""
    return tests_naming(changed + users_of(changed, _texts(CODE_DIRS, "*.py")), _texts(TEST_DIRS, "test_*.py"))


def fingerprint() -> str:
    """One hash of what the changed files (changed_files: the same list for `tests` and for `ship`, so a new file
    reads the same before and after it is staged) hold now, and of the agent-dev they sit on, but what ship itself
    writes."""
    h = hashlib.sha256(git("rev-parse", f"origin/{BRANCH}").encode())
    for f in sorted(set(changed_files()) - set(SHIP_WRITES)):
        p = ROOT / f
        h.update(f.encode() + b"\0" + (p.read_bytes() if p.is_file() else b"(gone)") + b"\0")
    return h.hexdigest()


def green(now: str, stamp: dict | None) -> bool:
    """`tests` ran on the files as they stand now, and passed."""
    return bool(stamp) and stamp.get("files") == now and bool(stamp.get("ok"))


def tests_owed(now: str, stamp: dict | None, picked: list[str]) -> str | None:
    """Why `ship` refuses, or None. ⚠️ A SHIP FOLLOWS A GREEN RUN OF THESE VERY FILES (retro, 2026-12-25): `tests` said
    "1 failed", the test was fixed, a part of the files was run again, and the ship went out: CI failed it. Nothing is
    run here: the stamp `tests` left is read. Files that pick no test owe none."""
    if not picked:
        return None
    if stamp is None or stamp.get("files") != now:
        return ("the files changed since `release.py tests` last ran (or it never ran on them): run it again, "
                "then ship")
    if not stamp.get("ok"):
        return "the last `release.py tests` on these files failed: fix, run it again until it passes, then ship"
    return None


def _stamp_path() -> Path:
    return (ROOT / git("rev-parse", "--git-path", STAMP).strip()).resolve()


def read_stamp() -> dict | None:
    try:
        return json.loads(_stamp_path().read_text())
    except (OSError, ValueError):
        return None


#: ⚠️ RUN AS IF IT WERE LATER (owner, 2027-01-01: "fix this so it doesn't appear again"): CI runs every test on today's
#: date; here the picked ones run on a day further off than anything the villa keeps, so a date that will go stale is
#: seen when it is written, not on the release a year on. One run each, none added.
DAYS_AHEAD = 400
LATER = ["env", f"VESTA_TESTS_DAYS_AHEAD={DAYS_AHEAD}", f"PYTHONPATH={ROOT / SRC / 'tests' / 'later'}"]


def run_tests() -> int:
    """Only what the owner's rule asks (2026-11-11), picked here and not by a search typed by hand (retro, 2026-12-23:
    684 tests, 5min 20s, for a change CI tested whole again). Stopped after RUN_LIMIT_S; how it ended is kept for
    `ship` (tests_owed)."""
    changed = changed_files()
    files = picked_tests(changed)
    if not files:
        print("no test file names a changed file: CI runs them all")
        return 0
    print(f"{len(files)} test files name a changed file or a file that uses one: "
          f"{' '.join(Path(f).name for f in files)}", flush=True)
    ran_on = fingerprint()            # before the run: a file edited while it runs is not stamped as tested
    code, said = bounded([*LATER, PY, "-m", "pytest", *(str(ROOT / f) for f in files), "-q", "-p", "no:cacheprovider",
                          "-n", "4"], ROOT / SRC)
    sys.stdout.write(said)
    _stamp_path().write_text(json.dumps({"files": ran_on, "ok": code == 0}))
    return code


# ── Versions ─────────────────────────────────────────────────────────────────

def parse_version(v: str) -> tuple[int, ...]:
    if not re.fullmatch(r"\d+\.\d+\.\d+", v):
        raise ReleaseError(f"{v!r} is not a version (x.y.z)")
    return tuple(int(x) for x in v.split("."))


def changelog_version(text: str) -> str:
    m = re.search(r"^## (\d+\.\d+\.\d+)\b", text, re.M)
    if not m:
        raise ReleaseError(f"{CHANGELOG} has no `## x.y.z` entry")
    return m.group(1)


def next_version(current: str) -> str:
    major, minor, patch = parse_version(current)
    return f"{major}.{minor}.{patch + 1}"


def with_entry(changelog: str, version: str, note: str) -> str:
    """The changelog with a new top entry `## version` holding the note."""
    return f"## {version}\n\n{note.strip()}\n\n{changelog}"


def yaml_version(text: str) -> str | None:
    m = re.search(r'^version:\s*"?([^"\s]+)"?\s*$', text, re.M)
    return m.group(1) if m else None


def with_yaml_version(text: str, version: str) -> str:
    return re.sub(r'^(version:\s*)"?[^"\s]+"?(\s*)$', lambda m: f'{m.group(1)}"{version}"{m.group(2)}', text,
                  count=1, flags=re.M)


def git(*args: str) -> str:
    p = subprocess.run(["git", *args], cwd=ROOT, capture_output=True, text=True)
    if p.returncode != 0:
        raise ReleaseError(f"git {' '.join(args)}: {p.stderr.strip() or p.stdout.strip()}")
    return p.stdout


def _github(path: str) -> dict | None:
    """GitHub's public API for this repository (no login: it is public), None when it cannot be read."""
    repo = re.sub(r"^.*github\.com[:/]|\.git$", "", git("remote", "get-url", "origin").strip())
    try:
        with urlopen(Request(f"https://api.github.com/repos/{repo}/{path}",
                             headers={"Accept": "application/vnd.github+json"}), timeout=20) as r:
            return json.load(r)
    except (OSError, ValueError):
        return None


#: ⚠️ ONE CALL A MINUTE, NEVER MORE: GitHub allows 60 an hour without a login, for this computer as a whole. Asked every
#: 15 s, two releases used them up and the Kiosk's backport was refused (retro, 2026-12-31).
CI_POLL_S = 60


def ci_run(sha: str, deadline: float, poll_seconds: float = CI_POLL_S) -> dict | None:
    """The CI run (agent-host.yaml) of `sha` once it has ended; None when GitHub cannot be read or the time is up — the
    wait for main then says what happened."""
    while time.monotonic() < deadline:
        runs = (_github(f"actions/runs?head_sha={sha}&per_page=20") or {}).get("workflow_runs")
        if runs is None:
            return None
        run = next((r for r in runs if r.get("path", "").endswith("agent-host.yaml")), None)
        if run and run.get("status") == "completed":
            return run
        time.sleep(poll_seconds)
    return None


def failed_steps(run: dict) -> list[str]:
    """The names of the steps that failed in `run`, "job › step"."""
    jobs = (_github(f"actions/runs/{run['id']}/jobs") or {}).get("jobs") or []
    return [f"{j['name']} › {st['name']}" for j in jobs for st in j.get("steps") or [] if st.get("conclusion") == "failure"]


def published_version() -> str | None:
    git("fetch", "-q", "origin", "main")
    p = subprocess.run(["git", "show", f"origin/main:{CHANNEL_CONFIG}"], cwd=ROOT, capture_output=True, text=True)
    return yaml_version(p.stdout) if p.returncode == 0 else None


def copy_agreement(dry_run: bool) -> None:
    """The Kiosk's agreement on its branch replaces this app's copy and ships with the release (a copy made by hand
    once held a release back a day). test_kiosk_contract.py still compares them in CI."""
    subprocess.run(["git", "fetch", "-q", "origin", KIOSK_BRANCH], cwd=ROOT, capture_output=True)
    theirs = subprocess.run(["git", "show", f"origin/{KIOSK_BRANCH}:{KIOSK_AGREEMENT}"], cwd=ROOT,
                            capture_output=True, text=True)
    mine = ROOT / AGREEMENT_COPY
    if theirs.returncode != 0 or (mine.exists() and mine.read_text() == theirs.stdout):
        return
    print(f"  the agreement copied from the Kiosk ({KIOSK_BRANCH})" + (" (dry run: not written)" if dry_run else ""))
    if not dry_run:
        mine.write_text(theirs.stdout)
        git("add", AGREEMENT_COPY)


def starter_strays() -> list[str]:
    """The files under the starter folder git does not track (untracked or ignored), but Python's caches: the image
    has none of them, so a fingerprint counting one would record a version no install has (0.12.510: a lint cache)."""
    out = git("status", "--porcelain", "--ignored", "--untracked-files=all", "--", STARTER)
    paths = [ln[3:].strip() for ln in out.splitlines() if ln[:2] in ("??", "!!")]
    return [p for p in paths
            if not p.endswith(".pyc") and "/__pycache__/" not in f"/{p}" and not p.rstrip("/").endswith("__pycache__")]


# ── ship ─────────────────────────────────────────────────────────────────────

def ship(message: str | None, dry_run: bool, wait_minutes: float, poll_seconds: float = 15,
         entry: str | None = None) -> int:
    git("fetch", "-q", "origin", BRANCH)
    if git("rev-parse", "--abbrev-ref", "HEAD").strip() == "main":
        raise ReleaseError("on main: the agent releases from agent-dev")
    if subprocess.run(["git", "merge-base", "--is-ancestor", f"origin/{BRANCH}", "HEAD"], cwd=ROOT).returncode:
        raise ReleaseError(f"HEAD does not contain origin/{BRANCH}: pull first")
    copy_agreement(dry_run)
    if git("diff", "--name-only").strip():
        raise ReleaseError("unstaged changes in tracked files: stage what ships (by name) or stash the rest")
    staged = git("diff", "--cached", "--name-only").split()
    # before ship writes anything (a refusal leaves the tree as it was), and the picking only when the stamp is not
    # green already: it reads every source file
    now, stamp = fingerprint(), read_stamp()
    if not dry_run and not green(now, stamp) and (owed := tests_owed(now, stamp, picked_tests(changed_files()))):
        raise ReleaseError(f"{owed}. Nothing written, nothing committed")
    before = yaml_version(git("show", f"HEAD:{VERSION_SITES[0]}")) or "0.0.0"
    if entry is not None:
        if CHANGELOG in staged:
            raise ReleaseError(f"--entry writes {CHANGELOG}'s top entry: unstage your own entry, or drop --entry")
        if not entry.strip():
            raise ReleaseError("the --entry note is empty")
        if not message and not dry_run:
            raise ReleaseError("a commit message is needed (-m or -F)")
        if dry_run:
            print(f"  dry run: --entry would add `## {next_version(before)}` at the top of {CHANGELOG}")
        else:
            (ROOT / CHANGELOG).write_text(with_entry((ROOT / CHANGELOG).read_text(), next_version(before), entry))
            git("add", CHANGELOG)
            staged.append(CHANGELOG)
    if CHANGELOG not in staged and not (entry is not None and dry_run):
        raise ReleaseError(f"{CHANGELOG} is not staged: its new top entry names the version (or pass --entry note.md)")
    version = next_version(before) if entry is not None else changelog_version((ROOT / CHANGELOG).read_text())
    if parse_version(version) <= parse_version(before):
        raise ReleaseError(f"{CHANGELOG}'s top entry is {version}, not above {before}: add the new entry at the TOP")
    # what ships: the commits not yet on origin/agent-dev and the index (retro, 2026-12-18: counted from the index
    # alone, a helper's committed starter-skill change was shipped without its fingerprint, unless undone first)
    committed = git("diff", "--name-only", f"origin/{BRANCH}...HEAD").split()
    changed = sorted(set(committed) | set(staged))
    skills = any(f.startswith(STARTER_SKILLS) for f in changed)
    stray = starter_strays()
    if stray:
        raise ReleaseError("the starter folder holds files git does not ship, which would be counted in the skills' "
                           f"fingerprints: {', '.join(stray)}. Delete them, then ship again")

    print(f"VESTA Agent (dev) {before} → {version}: {len(changed)} files ({len(committed)} committed, "
          f"{len(staged)} staged)")
    if dry_run:
        print(f"  dry run: would write {version} to {', '.join(VERSION_SITES)}"
              + (f", record {SHIPPED_SKILLS}" if skills else "")
              + f"; run the quick checks; commit; push HEAD:{BRANCH}; wait ≤ {wait_minutes:g} min for main")
        return 0
    if not message:
        raise ReleaseError("a commit message is needed (-m or -F)")

    for site in VERSION_SITES:
        (ROOT / site).write_text(with_yaml_version((ROOT / site).read_text(), version))
    git("add", *VERSION_SITES)
    if skills:
        subprocess.run([PY, "-c", "from vesta_agent.skills import record_shipped; record_shipped('starter/skills')"],
                       cwd=ROOT / SRC, check=True)
        git("add", SHIPPED_SKILLS)

    if not run_gates(quick=True):
        raise ReleaseError("a quick check failed: nothing committed. Fix, stage, and ship again")

    subprocess.run(["git", "commit", "-q", "-F", "-"], cwd=ROOT, input=message, text=True, check=True)
    print(git("log", "-1", "--format=  committed %h %s").rstrip())
    git("push", "-q", "origin", f"HEAD:{BRANCH}")
    print(f"  pushed to {BRANCH}; CI runs every gate, then publishes. Following its run…")

    deadline = time.monotonic() + wait_minutes * 60
    run = ci_run(git("rev-parse", "HEAD").strip(), deadline)
    if run and run.get("conclusion") != "success":
        print(f"❌ CI {run.get('conclusion')}: {', '.join(failed_steps(run)) or 'see the run'}\n   {run.get('html_url')}")
        return 1
    while time.monotonic() < deadline:
        if published_version() == version:
            print(f"✅ PUBLISHED: the store offers VESTA Agent (dev) {version}")
            return 0
        time.sleep(poll_seconds)
    print(f"⏳ pushed, NOT published after {wait_minutes:g} min: read the CI run for this commit.")
    return 3


def main(argv: list[str] | None = None) -> int:
    sys.stdout.reconfigure(line_buffering=True)
    ap = argparse.ArgumentParser(prog="release.py", description=__doc__.split("\n\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    sub.add_parser("gates", help="run every gate (what CI runs)")
    sub.add_parser("tests", help="before a ship: the test files naming a changed file or a file that uses one")
    s = sub.add_parser("ship", help="version → quick checks → commit → push → follow CI until published")
    s.add_argument("-m", "--message")
    s.add_argument("-F", "--file", help="read the commit message from a file")
    s.add_argument("--entry", help="a file holding the changelog note: ship writes it under the next version")
    s.add_argument("--dry-run", action="store_true")
    s.add_argument("--wait", type=float, default=40, help="minutes to wait for main (default 40)")
    a = ap.parse_args(argv)
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))      # so a run in progress is ended with us (bounded)
    try:
        if a.cmd == "gates":
            return 0 if run_gates() else 1
        if a.cmd == "tests":
            return run_tests()
        return ship(Path(a.file).read_text() if a.file else a.message, a.dry_run, a.wait,
                    entry=Path(a.entry).read_text() if a.entry else None)
    except ReleaseError as e:
        print(f"❌ {e}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
