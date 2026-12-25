#!/usr/bin/env python3
"""Every workflow file reads as YAML.

A workflow GitHub cannot read stops every other check from running: Kiosk 2.496.1106 was pushed with `run: python3 -m
pip install … --only-binary=:all: -r …` (a ": " inside a plain value) and no build started at all (retro, 2026-12-25).
Reads the files only: under a second, no network.

    python3 agent-host/tests/check_workflows.py [files…]     # by default every .github/workflows/*.y*ml
"""
from __future__ import annotations

import sys
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[2]


def problems(paths: list[Path]) -> list[str]:
    """One line per file that does not read, or that is not a workflow's mapping: where, and YAML's own words."""
    out = []
    for p in paths:
        try:
            doc = yaml.safe_load(p.read_text(encoding="utf-8"))
        except yaml.YAMLError as e:
            mark = getattr(e, "problem_mark", None)
            where = f"line {mark.line + 1}" if mark is not None else "somewhere"
            out.append(f"{p.name} {where}: {getattr(e, 'problem', None) or e}")
            continue
        if not isinstance(doc, dict) or "jobs" not in doc:
            out.append(f"{p.name}: no `jobs`: not a workflow GitHub can run")
    return out


def main(argv: list[str]) -> int:
    paths = [Path(a) for a in argv] or sorted((ROOT / ".github" / "workflows").glob("*.y*ml"))
    found = problems(paths)
    for line in found:
        print(f"  FAIL  {line}")
    if not found:
        print(f"  PASS  the {len(paths)} workflow files read")
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
