#!/usr/bin/env python3
"""Look for a newer HA MCP release and a newer VESTA Agent release, and when
there is one, make the release that ships it (docs/agent-host/SPEC.md 4.3).

What it changes, and only this:
  * agent-host/versions.json   — the versions the image is built from: HA MCP's
                                 release and the Debian base image's digest;
  * agent-host/ha-mcp.lock     — every library HA MCP's release installs, each
                                 with its version and checksums, made again
                                 whenever that release moves;
  * vesta-agent/config.yaml    — the app version, one patch step up, so Home
                                 Assistant offers the update, and the same
                                 version in agent-src/vesta-agent.yaml (one version);
  * vesta-agent/CHANGELOG.md   — what the owner reads in the Update dialog.

It decides nothing about safety: the build that follows starts the new HA MCP
server and the agent slot exactly as the Supervisor would, and a version that
fails there is never published (agent-host.yaml, container_test.sh).

⚠️ THE AGENT'S OWN LIBRARIES (agent-src/requirements.txt) ARE WATCHED, NEVER
MOVED HERE. A newer release is named in the report and a person raises the pin:
HA MCP's release is started and asked for its tools before it is published, a
library of the Agent is only proven to import.

⚠️ THE IMAGE INSTALLS FROM THE LOCK FILES, NEVER FROM THE PINS (security audit,
2026-12-25: about 100 indirect libraries came at whatever version existed that
day, with no checksum). After changing requirements.txt, a requirements-*.in
or versions.json's ha_mcp, run `--lock`; `--check-locks` (a gate) refuses a
release whose lock names another version than its pin.

Run by .github/workflows/agent-updates.yaml. Prints `changed=true|false` for
the workflow.
  --dry-run      fetch and report, write nothing
  --lock         write the lock files again from their inputs (needs `uv`;
                 versions already locked are kept; `--upgrade`: all the newest)
  --check-locks  do the lock files name what the pins ask? (no network)
  --audit        pip-audit over the lock files: the known flaws, exit 1 when
                 one of them has a fixed release
"""
from __future__ import annotations

import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
VERSIONS = ROOT / "agent-host" / "versions.json"
CONFIG = ROOT / "vesta-agent" / "config.yaml"
AGENT_MANIFEST = ROOT / "agent-host" / "agent-src" / "vesta-agent.yaml"
CHANGELOG = ROOT / "vesta-agent" / "CHANGELOG.md"
REQUIREMENTS = ROOT / "agent-host" / "agent-src" / "requirements.txt"
DEV_INPUT = ROOT / "agent-host" / "tests" / "requirements-dev.in"
AGENT_LOCK = ROOT / "agent-host" / "agent-src" / "requirements.lock"
HA_MCP_LOCK = ROOT / "agent-host" / "ha-mcp.lock"
DEV_LOCK = ROOT / "agent-host" / "tests" / "requirements-dev.lock"
#: What this tool itself runs (uv for --lock, pip-audit for --audit): its own lock, so that neither is ever installed
#: beside the gates.
TOOLS_INPUT = ROOT / "agent-host" / "tools" / "requirements-tools.in"
TOOLS_LOCK = ROOT / "agent-host" / "tools" / "requirements-tools.lock"
#: The Python each lock is resolved for: the image's (Debian trixie), and the oldest that runs the tests (the CI
#: runner's). Each lock holds the checksums of every wheel of a release, so one file installs on amd64 and aarch64.
IMAGE_PYTHON, TESTS_PYTHON = "3.13", "3.12"
#: The base image CI builds each architecture from (agent-host.yaml), pinned by digest in versions.json.
BASE_IMAGE = "home-assistant/{arch}-base-debian"
ARCHES = ("amd64", "aarch64")


def _get_json(url: str, token: str = "") -> dict:
    req = urllib.request.Request(url, headers={"Accept": "application/json", "User-Agent": "vesta-agent-updates"})
    if token:
        req.add_header("Authorization", f"Bearer {token}")
    with urllib.request.urlopen(req, timeout=30) as resp:
        return json.load(resp)


def latest_ha_mcp(get=_get_json) -> str:
    """The newest STABLE ha-mcp release on PyPI (PyPI's `info.version`)."""
    return str(get("https://pypi.org/pypi/ha-mcp/json")["info"]["version"])


def latest_release(name: str, get=_get_json) -> str:
    """The newest stable release of a library on PyPI."""
    return str(get(f"https://pypi.org/pypi/{name}/json")["info"]["version"])


def registry_digest(repository: str, tag: str) -> str:
    """The digest ghcr.io gives `repository:tag` now (the registry's own Docker-Content-Digest), read anonymously."""
    token = _get_json(f"https://ghcr.io/token?scope=repository:{repository}:pull")["token"]
    req = urllib.request.Request(f"https://ghcr.io/v2/{repository}/manifests/{tag}", method="HEAD", headers={
        "Authorization": f"Bearer {token}", "User-Agent": "vesta-agent-updates",
        "Accept": "application/vnd.oci.image.index.v1+json,application/vnd.docker.distribution.manifest.list.v2+json,"
                  "application/vnd.oci.image.manifest.v1+json,application/vnd.docker.distribution.manifest.v2+json"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        digest = resp.headers.get("Docker-Content-Digest", "")
    if not re.fullmatch(r"sha256:[0-9a-f]{64}", digest):
        raise RuntimeError(f"ghcr.io gave no digest for {repository}:{tag}")
    return digest


def latest_base(tag: str, digest=registry_digest) -> dict:
    """Each architecture's base image digest for `tag`, as the registry has it now."""
    return {arch: digest(BASE_IMAGE.format(arch=arch), tag) for arch in ARCHES}


def latest_agent(repo: str, token: str, get=_get_json) -> str:
    """The tag of the agent repository's latest published release ("" when it
    has none yet). A draft or a pre-release is never "latest" on GitHub."""
    if not repo:
        return ""
    try:
        return str(get(f"https://api.github.com/repos/{repo}/releases/latest", token)["tag_name"])
    except urllib.error.HTTPError as err:
        if err.code == 404:
            return ""
        raise


def _numbers(v: str) -> tuple[int, ...]:
    return tuple(int(x) for x in re.findall(r"\d+", v))


def newer(candidate: str, current: str) -> bool:
    """Only ever FORWARD: a release that moved back (a yanked version, a tag
    re-pointed) is not an update."""
    if not candidate or candidate == current:
        return False
    if not current:
        return True
    return _numbers(candidate) > _numbers(current)


def bump_patch(version: str) -> str:
    parts = version.split(".")
    parts[-1] = str(int(parts[-1]) + 1)
    return ".".join(parts)


def plan(versions: dict, ha_mcp: str, agent: str, base: dict | None = None) -> tuple[dict, list[str]]:
    """The versions to build with, and one changelog line per change. `base`: each architecture's base image digest
    as the registry has it now (None: not looked up)."""
    out, lines = dict(versions), []
    pinned = versions.get("base_image") or {}
    if base and any(base.get(a) and base[a] != pinned.get(a) for a in ARCHES):
        lines.append("The app's image is rebuilt on Home Assistant's newest Debian base image, with its security "
                     "patches. The build checked that the app starts on it before this update was offered.")
        out["base_image"] = {**pinned, **{a: base[a] for a in ARCHES if base.get(a)}}
    if newer(ha_mcp, versions.get("ha_mcp", "")):
        lines.append(f"The agent's Home Assistant MCP server moves to **HA MCP {ha_mcp}** "
                     f"(from {versions.get('ha_mcp')}). The build checked that it starts and "
                     f"lists its tools before this update was offered.")
        out["ha_mcp"] = ha_mcp
    if newer(agent, versions.get("agent_ref", "")):
        before = versions.get("agent_ref") or "none"
        lines.append(f"**VESTA Agent {agent}** (from {before}), from {versions['agent_repo']}.")
        out["agent_ref"] = agent
    return out, lines


# ── The lock files ───────────────────────────────────────────────────────────

def pins(text: str) -> set[tuple[str, str]]:
    """Every `name==version` a requirements or lock file's text asks for, the name as PyPI compares it."""
    found = re.findall(r"^([A-Za-z0-9][A-Za-z0-9._-]*)==([^\s;\\]+)", text, re.M)
    return {(re.sub(r"[-_.]+", "-", name).lower(), version) for name, version in found}


def lock_problems(versions: dict, texts: dict) -> list[str]:
    """What stops the image being built from these lock files, in plain words; empty when they name what is asked.
    `texts`: each input's and each lock's text by its path (a missing file: absent)."""
    asked = {
        AGENT_LOCK: (pins(texts.get(REQUIREMENTS, "")), REQUIREMENTS.name),
        HA_MCP_LOCK: ({("ha-mcp", str(versions.get("ha_mcp", "")))}, "versions.json"),
        DEV_LOCK: (pins(texts.get(REQUIREMENTS, "")) | pins(texts.get(DEV_INPUT, "")), DEV_INPUT.name),
        TOOLS_LOCK: (pins(texts.get(TOOLS_INPUT, "")), TOOLS_INPUT.name),
    }
    out = []
    for lock, (wanted, source) in asked.items():
        text = texts.get(lock)
        if text is None:
            out.append(f"{lock.name} is missing")
            continue
        locked = pins(text)
        for name, version in sorted(wanted - locked):
            has = sorted(v for n, v in locked if n == name)
            out.append(f"{lock.name} has {name} {' and '.join(has) if has else 'not at all'}, {source} asks {version}")
        if "--hash=sha256:" not in text:
            out.append(f"{lock.name} holds no checksum")
    return out


def _texts() -> dict:
    return {p: p.read_text() for p in (REQUIREMENTS, DEV_INPUT, TOOLS_INPUT, AGENT_LOCK, HA_MCP_LOCK, DEV_LOCK,
                                       TOOLS_LOCK) if p.exists()}


def _uv() -> list[str]:
    if shutil.which("uv"):
        return ["uv"]
    return [sys.executable, "-m", "uv"]            # CI installs it with pip, from this tool's own lock


def relock(locks=None, upgrade: bool = False) -> None:
    """Write `locks` (all of them when None) again: every library their input needs, each at one version with the
    checksums of all its files. A version the lock already holds is kept while the input allows it, so raising one
    pin moves that library and what it needs, nothing else; `upgrade` takes the newest of everything."""
    ha_mcp = json.loads(VERSIONS.read_text())["ha_mcp"]
    with tempfile.TemporaryDirectory() as tmp:
        ha_mcp_input = Path(tmp) / "ha-mcp.in"
        ha_mcp_input.write_text(f"ha-mcp=={ha_mcp}\n")
        todo = {AGENT_LOCK: (REQUIREMENTS, IMAGE_PYTHON), HA_MCP_LOCK: (ha_mcp_input, IMAGE_PYTHON),
                DEV_LOCK: (DEV_INPUT, TESTS_PYTHON), TOOLS_LOCK: (TOOLS_INPUT, TESTS_PYTHON)}
        for lock, (source, python) in todo.items():
            if locks is not None and lock not in locks:
                continue
            # `--universal`: one answer for every platform, so amd64 and aarch64 install the same versions.
            # `--no-annotate`: no "via" comments, which would hold this run's temporary path.
            subprocess.run([*_uv(), "pip", "compile", "--quiet", "--universal", "--generate-hashes", "--no-annotate",
                            "--python-version", python, *(["--upgrade"] if upgrade else []),
                            "--custom-compile-command", "python3 agent-host/tools/check_updates.py --lock",
                            source.name, "-o", str(lock)], check=True, cwd=source.parent)


# ── The known flaws ──────────────────────────────────────────────────────────

def flaws(report: dict) -> tuple[list[str], list[str]]:
    """pip-audit's JSON report as two lists of lines, one line per library: its flaws a newer release fixes (and the
    release that fixes them all), and its flaws with no fixed release yet."""
    def ids(vulns):
        names = sorted(v["id"] for v in vulns)
        return ", ".join(names[:3]) + (f" and {len(names) - 3} more" if len(names) > 3 else "")

    fixed, waiting = [], []
    for dep in sorted(report.get("dependencies") or [], key=lambda d: d.get("name", "")):
        vulns = dep.get("vulns") or []
        can = [v for v in vulns if v.get("fix_versions")]
        cannot = [v for v in vulns if not v.get("fix_versions")]
        if can:
            # each flaw is fixed from its own lowest fixed release on: the highest of those fixes them all
            to = max((min(v["fix_versions"], key=_numbers) for v in can), key=_numbers)
            fixed.append(f"{dep['name']} {dep['version']}: {len(can)} known, all fixed in {to} ({ids(can)})")
        if cannot:
            waiting.append(f"{dep['name']} {dep['version']}: {len(cannot)} known ({ids(cannot)})")
    return fixed, waiting


def audit() -> int:
    """The lock files against the public list of known flaws (pip-audit, which must be installed: it is in this
    tool's own lock). Prints a list a person can read; 1 when a flaw has a fixed release, 2 when the audit could not run."""
    status = 0
    for lock in (AGENT_LOCK, HA_MCP_LOCK, DEV_LOCK, TOOLS_LOCK):
        p = subprocess.run([sys.executable, "-m", "pip_audit", "-r", str(lock), "--require-hashes", "--disable-pip",
                            "--format", "json", "--progress-spinner", "off"], capture_output=True, text=True)
        print(f"### Known flaws: {lock.relative_to(ROOT)}")
        try:
            fixed, waiting = flaws(json.loads(p.stdout))
        except ValueError:
            print(f"The audit did not run: {(p.stderr or p.stdout).strip()[-400:]}\n")
            status = max(status, 2)
            continue
        for line in fixed:
            print(f"- **{line}**")
        for line in waiting:
            print(f"- {line} (no fixed release yet)")
        if not fixed and not waiting:
            print("- none")
        print()
        status = max(status, 1 if fixed else 0)
    return status


def apply(new_versions: dict, lines: list[str]) -> str:
    """Write the files; returns the new app version."""
    moved = new_versions.get("ha_mcp") != json.loads(VERSIONS.read_text()).get("ha_mcp")
    VERSIONS.write_text(json.dumps(new_versions, indent=2) + "\n")
    if moved:
        relock({HA_MCP_LOCK}, upgrade=True)          # a new release: everything it needs, resolved afresh
    cfg = CONFIG.read_text()
    current = re.search(r'^version:\s*"([^"]+)"', cfg, re.M).group(1)
    version = bump_patch(current)
    for path in (CONFIG, AGENT_MANIFEST):
        path.write_text(re.sub(r'^version:\s*"[^"]+"', f'version: "{version}"', path.read_text(), count=1, flags=re.M))
    entry = f"## {version}\n\n### Updated automatically\n" + "".join(f"- {l}\n" for l in lines) + "\n"
    CHANGELOG.write_text(entry + CHANGELOG.read_text())
    return version


def main() -> int:
    dry = "--dry-run" in sys.argv
    versions = json.loads(VERSIONS.read_text())
    if "--audit" in sys.argv:
        return audit()
    if "--lock" in sys.argv:
        relock(upgrade="--upgrade" in sys.argv)
    if "--lock" in sys.argv or "--check-locks" in sys.argv:
        problems = lock_problems(versions, _texts())
        for line in problems:
            print(f"  FAIL  {line}: run `python3 agent-host/tools/check_updates.py --lock`")
        if not problems:
            print("  PASS  the lock files name the versions the pins ask, with checksums")
        return 1 if problems else 0
    ha_mcp = latest_ha_mcp()
    agent = latest_agent(versions.get("agent_repo", ""), os.environ.get("AGENT_REPO_TOKEN", ""))
    base = latest_base((versions.get("base_image") or {}).get("tag", "trixie"))
    new_versions, lines = plan(versions, ha_mcp, agent, base)
    print(f"HA MCP: in use {versions.get('ha_mcp')}, latest {ha_mcp}")
    print("Debian base image: " + ("a newer build exists" if new_versions.get("base_image") != versions.get("base_image")
                                   else "the newest build is in use"))
    for name, version in sorted(pins(REQUIREMENTS.read_text())):
        latest = latest_release(name)
        if newer(latest, version):
            print(f"Behind, to raise by hand in requirements.txt: {name} {version}, latest {latest}")
    print(f"VESTA Agent: repo {versions.get('agent_repo') or '(not set yet)'}, "
          f"in use {versions.get('agent_ref') or '(none)'}, latest {agent or '(none)'}")
    if not lines or dry:
        print("changed=false" if not lines else "changed=would")
        return 0
    version = apply(new_versions, lines)
    print(f"app version {version}")
    print("changed=true")
    return 0


if __name__ == "__main__":
    sys.exit(main())
