"""One line an hour in the log: the memory each part of the VESTA Agent's app holds, and what the app wrote to disk.

⚠️ MEASURED BEFORE IT IS CHANGED (owner, 2026-12-28: "optimise the memory and CPU usage for these 2 apps"): the app held
252 MB just after a start and 366 MB sixteen hours later, and nothing said which part grew, nor whether it was memory a
part holds or the machine's own copy of files it read ("files" below, given back when anything needs it).

Read from the machine's own counters (/proc, the container's cgroup); one that cannot be read is left out. A part is
named by its program or script alone, never its arguments: one may hold a secret.
"""
from __future__ import annotations

import asyncio
import logging
import os
import re
from collections import Counter

from vesta_shared import timeutil

log = logging.getLogger("vesta")

EVERY_S = 3600
#: The first line after a start: once its start-up work is over, the figure the later ones are compared with.
FIRST_S = 180
#: How long after the round hour the line is written: the 5-minute checks run at it, and their scripts would be counted.
AFTER_S = 150
#: A part smaller than this is counted with "others".
SMALL_KB = 3 * 1024
_NAME = re.compile(r"[A-Za-z0-9_.-]{1,40}")


def part(cmdline: list[str]) -> str:
    """A process's name in the line: the script or module a Python runs, else its program's file name."""
    words = [w for w in cmdline if w]
    if not words:
        return "others"
    name = os.path.basename(words[0])
    if name.startswith("python"):
        rest = words[1:]
        if "-m" in rest[:-1]:
            name = rest[rest.index("-m") + 1]
        else:
            # a script's own path; anything else on the line (an option's value) is not named
            name = next((os.path.basename(w) for w in rest if w.startswith("/")), "python")
    return name if _NAME.fullmatch(name) else "others"


def _read(path: str) -> str:
    try:
        with open(path, encoding="utf-8", errors="replace") as f:
            return f.read()
    except OSError:
        return ""


def parts(proc: str = "/proc") -> dict[str, int]:
    """{part: the kB only it holds (RssAnon: no file, no library shared with another)}, the largest first."""
    held: Counter = Counter()
    for pid in os.listdir(proc) if os.path.isdir(proc) else []:
        if not pid.isdigit():
            continue
        m = re.search(r"^RssAnon:\s+(\d+) kB", _read(f"{proc}/{pid}/status"), re.M)
        if m:
            kb = int(m[1])
            held[part(_read(f"{proc}/{pid}/cmdline").split("\0")) if kb >= SMALL_KB else "others"] += kb
    return dict(held.most_common())


def totals(cgroup: str = "/sys/fs/cgroup") -> dict[str, int]:
    """The whole app's bytes: `now`, `held` by its parts, `files` (the machine's copy of files it read or wrote), and
    `written` to disk since its container started; a counter that cannot be read is absent."""
    stat = dict(re.findall(r"^(\w+) (\d+)$", _read(f"{cgroup}/memory.stat"), re.M))
    now = _read(f"{cgroup}/memory.current").strip()
    written = re.findall(r"\bwbytes=(\d+)", _read(f"{cgroup}/io.stat"))
    out = {"now": now if now.isdigit() else None, "held": stat.get("anon"), "files": stat.get("file"),
           "written": sum(map(int, written)) if written else None}
    return {k: int(v) for k, v in out.items() if v is not None}


def line(held: dict[str, int], total: dict[str, int]) -> str:
    """The line, or "" when nothing could be read."""
    says = {"now": "{} MB in all", "held": "{} MB held", "files": "{} MB of files", "written": "{} MB written to disk"}
    whole = ", ".join(says[k].format(round(v / 1048576)) for k, v in total.items())
    each = ", ".join(f"{name} {kb / 1024:.0f}" for name, kb in held.items())
    return "Memory: " + "; ".join(x for x in (whole, each and f"by part, MB: {each}") if x) if whole or each else ""


async def watch(stop: asyncio.Event) -> None:
    """A line soon after the start, then one at each round hour, until `stop`."""
    wait = float(FIRST_S)
    while True:
        try:
            await asyncio.wait_for(stop.wait(), timeout=wait)
            return
        except asyncio.TimeoutError:
            pass
        try:
            if said := line(await asyncio.to_thread(parts), totals()):
                log.info(said)
        except Exception as e:  # noqa: BLE001 — a figure not read stops nothing; the next hour reads again
            log.info("The memory in use could not be read (%s)", type(e).__name__)
        wait = timeutil.until_round(EVERY_S) + AFTER_S
