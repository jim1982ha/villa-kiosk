#!/usr/bin/env python3
"""The proxy's pure security rules, pinned.

⚠️ THIS IS THE FIRST TEST ON THIS BRANCH THAT REACHES THE PROXY AT ALL. 2,073
lines of authentication, role gating and brute-force limiting shipped to a
production kiosk with nothing in the pipeline that so much as parsed them. A
large part of that logic is already pure — it takes strings and returns a
boolean — and needed no network, no filesystem and no aiohttp to exercise. It
simply had nothing to run it.

⚠️ `importlib`, BECAUSE THE FILENAME HAS A HYPHEN. `import supervisor_proxy` is
impossible, which is a small part of why nothing ever pinned this. Loading it by
path costs four lines and removes the excuse.

⚠️ AND IT IMPORTS THE SHIPPED FILE, not a copy. A transcription would agree with
itself forever while the module moved.

Run: python3 tests/proxy-rules.py   (also `npm run test:proxy`)
"""
from __future__ import annotations

import importlib.util
import inspect
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PROXY = ROOT / "rootfs" / "usr" / "bin" / "supervisor-proxy.py"

spec = importlib.util.spec_from_file_location("vk_proxy", PROXY)
assert spec and spec.loader
# ⚠️ NAME THE MISSING DEPENDENCY RATHER THAN TRACEBACK THROUGH IT. The proxy
# imports aiohttp at module scope, so on a machine without it this file dies
# 200 lines away from the cause, inside a module it was only trying to read.
try:
    import aiohttp  # noqa: F401
except ModuleNotFoundError:
    print("  FAIL  aiohttp is not installed — supervisor-proxy.py imports it at "
          "module scope, so none of the rules below can be checked. "
          "`python3 -m pip install -r proxy-requirements.txt` (the version the image ships).")
    sys.exit(1)

proxy = importlib.util.module_from_spec(spec)
sys.modules["vk_proxy"] = proxy
spec.loader.exec_module(proxy)

FAIL = 0


def ck(name: str, ok: bool, detail: object = "") -> None:
    global FAIL
    print(f"    {'PASS' if ok else 'FAIL'}  {name}")
    if not ok:
        FAIL += 1
        if detail != "":
            print(f"          got: {detail}")


print(f"  loaded {PROXY.relative_to(ROOT)} "
      f"({len(PROXY.read_text().splitlines())} lines)\n")

# ── the lock of a profile for everyone: a plain count over a day ──
# It was a rate (50 wrong tries in the 900 s of the wait itself): 49 every quarter of an hour never locked, 4,700 a
# day, every 4-digit passcode in two days (security audit, 2026-12-25). Before that it was a bare count, aged by
# nothing, which locked the villa on the fiftieth mistyped passcode of its uptime. Then 50 in a week, locks that grew
# and a profile "on watch": the owner asked for no such state (2026-12-25), so it is 50 in a day, one lock of a day,
# and a count that starts again after it.
print("  the lock of a profile, for every caller:")
role = proxy.AUTH_ROLES[0]
window = proxy.AUTH_GLOBAL_WINDOW_SECONDS
limit = proxy.AUTH_GLOBAL_MAX_FAILURES
quiet = proxy.AUTH_QUIET_SECONDS
round_of = proxy.AUTH_MAX_FAILURES
first, longest = proxy.AUTH_ROUND_SECONDS, proxy.AUTH_ROUND_MAX_SECONDS
lock = proxy.AUTH_GLOBAL_LOCK_SECONDS


class Clock:
    """The limiter's clock, moved by the test."""
    t = 0.0

    def __call__(self) -> float:
        return self.t


clock = Clock()
lim = proxy.SignInLimiter(clock=clock)      # told nobody: the telling is driven over HTTP, at the end of this file


def reset() -> None:
    """A fresh limiter: each case starts with no try counted."""
    global lim
    lim = proxy.SignInLimiter(clock=clock)


def note(bucket: str, now: float, ip: str = "192.0.2.1") -> int:
    """One wrong try at `now`, from one address: the seconds of the lock it started for everyone, or 0."""
    clock.t = now
    return lim.wrong(bucket, ip)


def locked(bucket: str, now: float) -> int:
    clock.t = now
    return lim.bucket_wait(bucket)


def tries(n: int, start: float, step: float = 1.0) -> float:
    """`n` wrong tries from `start`, `step` apart; the moment of the last."""
    for i in range(n):
        note(role, now=start + i * step)
    return start + (n - 1) * step


reset()
at = tries(limit - 1, 1000.0)
ck(f"{limit - 1} wrong tries inside a day lock nobody", locked(role, now=at + 1) == 0)
started = note(role, now=at + 1)
end = at + 1 + lock
ck(f"the {limit}th locks the profile for everyone for {proxy._joined_duration(lock)}",
   started == lock and locked(role, now=at + 2) > 0, (started, locked(role, now=at + 2)))
ck("  ...still locked a second before its end, free a second after",
   locked(role, now=end - 1) > 0 and locked(role, now=end + 1) == 0)
ck("  ...and another profile is not", all(locked(r, now=at + 2) == 0 for r in proxy.AUTH_ROLES[1:]))
before = locked(role, now=at + 10)
ck("a wrong try let through during the lock (the sidebar's) starts none and moves no end",
   note(role, now=at + 5) == 0 and locked(role, now=at + 10) == before)
again = [note(role, now=end + 1 + i) for i in range(limit)]
ck(f"after the lock the count starts again: one mistyped passcode locks nobody, the {limit}th wrong try locks again",
   again == [0] * (limit - 1) + [lock], again)

reset()
note(role, now=1000.0)
tries(limit - 2, 1000.0 + window - limit)
ck(f"a try just inside the day still counts: the {limit}th locks", note(role, now=1000.0 + window - 1) > 0)
reset()
note(role, now=1000.0)
tries(limit - 2, 1000.0 + window - limit)
ck("  ...one just past the day does not", note(role, now=1000.0 + window + 1) == 0
   and locked(role, now=1000.0 + window + 2) == 0)
reset()
trickle = sum(1 for i in range(limit * 4) if note(role, now=1000.0 + i * (window / (limit - 1) + 1)))
ck(f"a slow trickle NEVER locks the villa out (under {limit} a day, for ever)", trickle == 0, trickle)
ck("the count cannot grow without bound", all(len(h) <= limit for h in lim.tries.values()))
reset()
many = [note(role, now=1000.0 + i, ip=f"198.51.100.{i}") for i in range(limit)]
ck(f"{limit} wrong tries from {limit} different addresses lock the profile all the same",
   many[:-1] == [0] * (limit - 1) and many[-1] > 0, many)


# what a guesser gets from as many addresses as it likes, whatever the pace
def days_to_try(pace, codes: int = 10_000) -> float:
    reset()
    now, tried, state = 0.0, 0, {}
    while tried < codes:
        if wait := locked(role, now=now):
            now += wait
            continue
        note(role, now=now, ip=f"addr-{tried}")
        tried += 1
        now += pace(now, state)
    return now / 86400


def under(_now, state):
    state["n"] = state.get("n", 0) + 1
    return 1 if state["n"] % (limit - 1) else window + 1


paces = {"a try whenever it is not locked": lambda *_a: 1, f"{limit - 1} a day, never locked": under,
         "one every hour": lambda *_a: 3600}
took = {name: days_to_try(pace) for name, pace in paces.items()}
worst = min(took, key=took.get)
for name, days in took.items():
    print(f"      {name:48} {days:6.0f} days ({10_000 / days:.1f} a day)")
ck(f"every pace takes over six months to try 10,000 passcodes (the fastest: {took[worst]:.0f} days, {worst})",
   took[worst] > 190, took)

# ⚠️ ONE DEVICE ALONE (review, 2026-12-25): with the profile's count at 20, a single device mistyping as fast as its
# own waits allow locked the profile for everyone, for a day, in under four minutes.
reset()
now, made = 0.0, 0
while now < 3600 and not locked(role, now=now):
    clock.t = now
    if wait := lim.own_wait(role, "192.0.2.50"):
        now += wait
        continue
    note(role, now=now, ip="192.0.2.50")
    made += 1
    now += 1
ck(f"one device mistyping as fast as its own waits allow, for an hour, locks nobody else out ({made} wrong tries)",
   locked(role, now=3600.0) == 0 and round_of * 4 <= made < limit, (made, locked(role, now=3600.0)))

# ── a caller's own wait: 30 s after five wrong tries, twice as long after each further five ──
# Owner, 2026-12-25: "after 5 wrong passcodes wait twice as long each time… maybe start at 30sec". It was one flat wait,
# the add-on option pin_lockout_minutes.
print("\n  a caller's own wait, growing with each round of wrong tries:")
ME, OTHER = "203.0.113.9", "198.51.100.7"


def own(bucket: str, ip: str, now: float) -> int:
    clock.t = now
    return lim.own_wait(bucket, ip)


def round_from(start: float, bucket: str = proxy.SUPERADMIN, ip: str = ME) -> float:
    """One round of wrong tries from `start`, a second apart; the moment of the last. In the superadmin bucket,
    where a day's count for everyone is the same number and would hide nothing: each test stays under it or resets."""
    for i in range(round_of):
        note(bucket, now=start + i, ip=ip)
    return start + round_of - 1


reset()
for i in range(round_of - 1):
    note(role, now=5000.0 + i, ip=ME)
ck(f"{round_of - 1} wrong tries make nobody wait", own(role, ME, 5000.0 + round_of) == 0)
note(role, now=5000.0 + round_of, ip=ME)
at = 5000.0 + round_of
ck(f"the {round_of}th makes that caller wait {proxy._joined_duration(first)}",
   first - 1 <= own(role, ME, at + 1) <= first + 1, own(role, ME, at + 1))
ck("  ...not another caller, nor the same caller at another door",
   own(role, OTHER, at + 1) == 0 and own(proxy.SUPERADMIN, ME, at + 1) == 0)
ck("  ...over a second after its end", own(role, ME, at + first - 1) > 0 and own(role, ME, at + first + 1) == 0)

waits, at = [], 5000.0
reset()
while len(waits) < proxy._round_max() + 2:
    lim.tries[proxy.SUPERADMIN].clear()                      # this case is the caller's wait alone
    at = round_from(at)
    waits.append(own(proxy.SUPERADMIN, ME, at) - 1)
    at += waits[-1] + 2
ck(f"each further round doubles the wait, up to {proxy._joined_duration(longest)} and never past it",
   waits[:-3] == [first * 2 ** i for i in range(len(waits) - 3)] and waits[-4] < longest
   and waits[-3:] == [longest] * 3, waits)

reset()
at = round_from(5000.0)
at = round_from(at + first + 2)
clock.t = at + first * 2 + 2
lim.right(proxy.SUPERADMIN, ME)
at = round_from(clock.t + 1)
ck("the right secret forgets the rounds: the next five wrong tries wait the first wait again",
   own(proxy.SUPERADMIN, ME, at) - 1 == first, own(proxy.SUPERADMIN, ME, at))


def third_round(after_quiet: float) -> int:
    reset()
    end = round_from(5000.0) + first + 2
    end = round_from(end) + first * 2 + 2
    last = round_from(end + after_quiet)
    return own(proxy.SUPERADMIN, ME, last) - 1


ck("a round just under a quiet day after the last keeps the wait growing",
   third_round(quiet - 60) == first * 4, third_round(quiet - 60))
ck("  ...just over a quiet day, the wait is one step shorter",
   third_round(quiet + 60) == first * 2, third_round(quiet + 60))
reset()
at = round_from(5000.0)
clock.t = at + first + quiet + 3600
lim.own_wait(proxy.SUPERADMIN, OTHER)
ck("a caller whose wait is over and whose rounds are taken back is forgotten",
   (proxy.SUPERADMIN, ME) not in lim.callers)
reset()

# ── a look that repeats falls on the round times of its period ──
print("\n  a look that repeats, whenever VESTA started:")
from datetime import datetime as _dt, timedelta as _td, timezone as _tz  # noqa: E402
_at = lambda h, m, sec, zone=8: _dt(2026, 12, 25, h, m, sec, tzinfo=_tz(_td(hours=zone))).timestamp()  # noqa: E731
ck("every 5min, started at 09:38:05: the next look is at 09:40:00", proxy._until_round(300, _at(9, 38, 5)) == 115)
ck("  ...and from 09:40:00 the one after is at 09:45:00", proxy._until_round(300, _at(9, 40, 0)) == 300)
ck("every 15min, at 09:38:05: 09:45:00", proxy._until_round(900, _at(9, 38, 5)) == 415)
ck("every 1min, at 09:38:05: 09:39:00", proxy._until_round(60, _at(9, 38, 5)) == 55)
ck("  ...the same in a zone a half hour off (India), at 09:38:05 there",
   proxy._until_round(900, _dt(2026, 12, 25, 9, 38, 5, tzinfo=_tz(_td(hours=5, minutes=30))).timestamp()) == 415)

import asyncio as _aio  # noqa: E402


async def _light_scenes_wait() -> list:
    """What the light scenes' loop waits after one round of asks, with the asks and the sleep stood in for."""
    waited, real_ask, real_sleep = [], proxy._ask_template, proxy.asyncio.sleep

    async def no_ask(*_a):
        return None

    async def sleep(seconds):
        waited.append((seconds, proxy._until_round(proxy.LIGHT_SCENES_REFRESH_S)))
        raise _aio.CancelledError
    proxy._ask_template, proxy.asyncio.sleep = no_ask, sleep
    try:
        await proxy._learn_light_scenes(None)
    except _aio.CancelledError:
        pass
    finally:
        proxy._ask_template, proxy.asyncio.sleep = real_ask, real_sleep
    return waited

_waited = _aio.run(_light_scenes_wait())
ck("the light scenes are asked again at the next round 5min, not 5min after the last ask",
   len(_waited) == 1 and abs(_waited[0][0] - _waited[0][1]) < 1 and 0 < _waited[0][0] <= proxy.LIGHT_SCENES_REFRESH_S,
   _waited)

# The superadmin code is its own bucket: this handler is reached by an owner or
# a facility manager, so charging their role would blame the wrong one.
reset()
note(proxy.SUPERADMIN, now=2000.0)
ck("a superadmin failure lands in the superadmin bucket",
   len(lim.tries[proxy.SUPERADMIN]) == 1
   and all(len(lim.tries[r]) == 0 for r in proxy.AUTH_ROLES))

# ⚠️ AND THE CALL SITE, NOT JUST THE HELPER. The helper being right says nothing
# about which bucket the handler charges: the superadmin code is entered by an
# owner or a facility manager, so passing that session's `role` would blame the
# wrong tier AND leave the superadmin one never accumulating. Each door that
# takes a secret is driven over HTTP at the end of this file ("which bucket a
# wrong secret charges"); it was a search of the source text before
# (architecture review, 2026-11-20).

# ── the limiter's interface: ask, fail, succeed ───────────────────────────
# Every door that takes a secret goes through the one limiter's `wait` (or
# `own_wait`), `wrong` and `right`; the write side used to be copied into
# three handlers. Driven here by value, per bucket and per caller.
print("\n  the limiter (ask · fail · succeed):")
reset()
clock.t = 5000.0
A, B = "203.0.113.9", "198.51.100.7"
for _ in range(proxy.AUTH_MAX_FAILURES - 1):
    lim.wrong(role, A)
ck("one short of the per-caller limit is not locked",
   lim.wait(role, A) == 0)
lim.wrong(role, A)
ck("the limit locks that caller", lim.wait(role, A) > 0)
ck("...not another caller", lim.wait(role, B) == 0)
ck("...nor the same caller in another bucket",
   lim.wait(proxy.SUPERADMIN, A) == 0)
ck("each failure also counts toward the bucket's global rate",
   len(lim.tries[role]) == proxy.AUTH_MAX_FAILURES)
reset()
for _ in range(proxy.AUTH_MAX_FAILURES - 1):
    lim.wrong(role, A)
lim.right(role, A)
lim.wrong(role, A)
ck("a success clears that caller's count",
   lim.wait(role, A) == 0
   and lim.callers[(role, A)]["count"] == 1)
ck("...and leaves the global rate alone (one right PIN cannot reset a campaign)",
   len(lim.tries[role]) == proxy.AUTH_MAX_FAILURES)
lim.right(role, "192.0.2.77")
ck("a success from an unknown caller tracks nothing",
   (role, "192.0.2.77") not in lim.callers)
lim.wrong("agent-" + role, A)
ck("a new bucket needs no registration",
   len(lim.tries["agent-" + role]) == 1)
reset()
# The table of callers was one for every door: a flood of wrong Agent tokens from many addresses pushed a
# passcode's lock out early. Each bucket now holds its own cap.
cap = proxy.AUTH_TRACK_MAX_CLIENTS
_now = clock.t
for _ in range(proxy.AUTH_MAX_FAILURES):
    lim.wrong(role, A)
for i in range(cap):
    clock.t = _now + i / cap
    lim.wrong("flood", f"f{i}")
lim.wait(role, B)
ck(f"{cap} callers of one bucket are all kept", sum(1 for b, _ in lim.callers if b == "flood") == cap)
clock.t = _now + 2
lim.wrong("flood", "one-more")
lim.wait(role, B)
ck("  ...one more drops that bucket's oldest, and only it",
   sum(1 for b, _ in lim.callers if b == "flood") == cap and ("flood", "f0") not in lim.callers
   and ("flood", "one-more") in lim.callers)
ck("  ...and a passcode's lock, older than the whole flood, still stands", lim.wait(role, A) > 0)
reset()

# ── the REST allow-list fails CLOSED ──────────────────────────────────────
# Every string below reached Core from a guest session before the rule became a
# default-deny, and each is listed in the function's own docstring. They are the
# regression vector for the worst defect this file records.
print("\n  the REST allow-list (a non-owner session):")
BYPASSES = [
    "SERVICES/lock/unlock",
    "./services/lock/unlock",
    "services//lock/unlock",
    "services/../services/lock/unlock",
    "services/lock/unlock%00",
    "services/lock/unlock;a=b",
    "./template",
]
denied = [t for t in BYPASSES if not proxy._rest_call_allowed("guest", t)]
for t in BYPASSES:
    mark = "denied" if not proxy._rest_call_allowed("guest", t) else "ALLOWED"
    print(f"      {mark:>7}  {t}")
ck("every documented bypass is denied", len(denied) == len(BYPASSES))
ck("an empty tail is denied", not proxy._rest_call_allowed("guest", ""))
ck("the owner is exempt, as documented", proxy._rest_call_allowed("owner", "template"))

# ── an open websocket does not outlive its session ────────────────────────
# `role` was decided at the handshake and captured into the relay loop, which
# never looked at the cookie again — so "log out all devices" could not reach a
# tablet that was already connected, and the websocket is where service calls
# go. The loop itself needs aiohttp, so the wiring is pinned at the call site
# and the machinery it depends on is pinned behaviourally.
print("\n  the websocket's session lifetime:")
src = PROXY.read_text()
ck("the relay loop re-validates before relaying",
   "_still_valid(force=" in src and "await client.close(code=4401" in src)
ck("  ...and forces the check on a service call",
   'force=obj.get("type") == "call_service"' in src)
ck("the re-check reads the COOKIE, not a captured role",
   "_session_role(request.cookies.get(SESSION_COOKIE))" in src)

# The epoch is what logout-all bumps, and it is now cached — so the cache MUST
# notice a bump or the fix above is inert.
import os, tempfile, time as _t
with tempfile.TemporaryDirectory() as tmp:
    proxy.DATA_DIR = tmp
    epoch_file = proxy._data(proxy.SESSION_EPOCH_NAME)
    proxy._EPOCH_CACHE = None
    with open(epoch_file, "w") as fh:
        fh.write("7")
    first = proxy._session_epoch()
    again = proxy._session_epoch()          # served from cache
    _t.sleep(0.01)
    with open(epoch_file, "w") as fh:
        fh.write("8")
    os.utime(epoch_file, ns=(_t.time_ns(), _t.time_ns()))
    after = proxy._session_epoch()
print(f"      epoch {first} -> cached {again} -> after a bump {after}")
ck("the epoch cache serves the same answer twice", first == 7 and again == 7)
ck("  ...and NOTICES a bump, or logout-all would be inert", after == 8)

# ── service calls are gated by role ───────────────────────────────────────
print("\n  service calls:")
ck("a guest may not call an arbitrary domain",
   not proxy._service_call_allowed("guest", "shell_command", "anything"))
ck("the owner may", proxy._service_call_allowed("owner", "shell_command", "anything"))

# ── a store that cannot be read is not an empty store ─────────────────────
# ⚠️ THE ONE THAT DESTROYED DATA. Absent and unreadable both degraded to
# `empty`, so the facility delete guard — whose entire question is "what
# disappeared" — diffed against nothing, found nothing removed, skipped the
# superadmin elevation, and let the write through. The evidence sweep then ran
# with the same empty baseline and deleted every photo the unreadable records
# referenced. The caller saw {"ok": true}.
print("\n  a store that cannot be read:")
with tempfile.TemporaryDirectory() as tmp:
    missing = os.path.join(tmp, "never-written.json")
    v, ok = proxy._read_json_store_status(missing, {})
    ck("an ABSENT store is empty, and readable — nothing has been written yet",
       v == {} and ok is True)

    corrupt = os.path.join(tmp, "corrupt.json")
    with open(corrupt, "w") as fh:
        fh.write("{not json at all")
    v, ok = proxy._read_json_store_status(corrupt, {})
    ck("a CORRUPT store reads as empty but is NOT readable", v == {} and ok is False)

    wrong = os.path.join(tmp, "wrong-type.json")
    with open(wrong, "w") as fh:
        fh.write('["a list where an object belongs"]')
    v, ok = proxy._read_json_store_status(wrong, {})
    ck("  ...and so does one holding the wrong top-level type",
       v == {} and ok is False)

    good = os.path.join(tmp, "good.json")
    with open(good, "w") as fh:
        fh.write('{"tickets": []}')
    v, ok = proxy._read_json_store_status(good, {})
    ck("a readable store comes back with its contents",
       v == {"tickets": []} and ok is True)

    ck("the degrading read still exists for callers that only render",
       proxy._read_json_store(corrupt, {}) == {})

# The sweep must not delete on a baseline nobody could read, whichever caller
# reaches it — the PUT path refuses such a write, and this is the second lock.
with tempfile.TemporaryDirectory() as tmp:
    proxy.DATA_DIR = tmp
    os.makedirs(proxy._data(proxy.FM_EVIDENCE_NAME))
    photo = os.path.join(proxy._data(proxy.FM_EVIDENCE_NAME), "a" * 32 + ".jpg")
    with open(photo, "wb") as fh:
        fh.write(b"\xff\xd8\xff")
    # ⚠️ A CURRENT MTIME, ON PURPOSE. The first attempt set this to epoch 0,
    # and the assertion failed on correct code: retention still runs on an
    # unreadable baseline (it is time-based and asks no document anything), so
    # an ancient file is collected whatever the references say. The fixture was
    # measuring retention while claiming to measure the reference sweep.
    old_doc = {"tickets": [{"id": "t", "photoIds": ["a" * 32]}]}
    proxy._fm_after_write({}, {"tickets": []}, False)
    ck("an unreadable baseline deletes NO referenced evidence",
       os.path.exists(photo))
    proxy._fm_after_write(old_doc, {"tickets": []}, True)
    ck("  ...while a real delete against a READ baseline still collects it",
       not os.path.exists(photo))

# ── a fault's documents (the VESTA Agent's investigation report, 2.496.326; owner, 2026-10-11: "make sure all of the
# photos and/or HTML reports in attachment are well deleted when the superadmin is deleting a fault")
with tempfile.TemporaryDirectory() as tmp:
    proxy.DATA_DIR = tmp
    store = proxy._data(proxy.FM_EVIDENCE_NAME)
    os.makedirs(store)
    files = {"p": os.path.join(store, "p" * 32 + ".jpg"), "s": os.path.join(store, "s" * 32 + ".jpg"),
             "d": os.path.join(store, "d" * 32 + ".html"), "keep": os.path.join(store, "k" * 32 + ".html")}
    for path in files.values():
        with open(path, "wb") as fh:
            fh.write(b"x")
    fault = {"id": "t", "status": "open", "photoIds": ["p" * 32], "documentIds": ["d" * 32],
             "updates": [{"at": "x", "status": "open", "photoIds": ["s" * 32]}]}
    other = {"id": "u", "status": "open", "photoIds": [], "documentIds": ["k" * 32]}
    proxy._fm_after_write({"tickets": [fault, other]}, {"tickets": [other]}, True)      # the superadmin deletes "t"
    ck("deleting a fault deletes its photos, its stages' photos and its documents",
       not any(os.path.exists(files[k]) for k in ("p", "s", "d")))
    ck("  ...and never another fault's document", os.path.exists(files["keep"]))
    orphan = os.path.join(store, "o" * 32 + ".html")
    with open(orphan, "wb") as fh:
        fh.write(b"x")
    os.utime(orphan, (1, _t.time() - proxy.FM_EVIDENCE_ORPHAN_GRACE_SECONDS - 60))
    # the sweep of documents nothing names runs at most once a FM_PAGE_SWEEP_EVERY_S (each save read VESTA's
    # messages for it: owner, 2026-12-18 "Each save to the VESTA UI is slow"), shortened here
    was_every = proxy.FM_PAGE_SWEEP_EVERY_S
    proxy.FM_PAGE_SWEEP_EVERY_S = 2.0      # wide margins: a slow CI runner never lands on the wrong side
    try:
        _t.sleep(2.2)
        proxy._fm_after_write({"tickets": [other]}, {"tickets": [other]}, True)
        ck("a document nothing ever pointed at goes after the grace window", not os.path.exists(orphan))
        with open(orphan, "wb") as fh:
            fh.write(b"x")
        os.utime(orphan, (1, _t.time() - proxy.FM_EVIDENCE_ORPHAN_GRACE_SECONDS - 60))
        _t.sleep(0.5)
        proxy._fm_after_write({"tickets": [other]}, {"tickets": [other]}, True)
        ck("  ...looked for at most once in that interval: a save just under it leaves the next one",
           os.path.exists(orphan))
        _t.sleep(1.9)
        proxy._fm_after_write({"tickets": [other]}, {"tickets": [other]}, True)
        ck("  ...and the first save just past it takes it", not os.path.exists(orphan))
    finally:
        proxy.FM_PAGE_SWEEP_EVERY_S = was_every
    ck("a referenced document stays", os.path.exists(files["keep"]))
    ck("the delete refuses any other kind of file", proxy._delete_evidence("k" * 32, ".py") is False
       and os.path.exists(files["keep"]))
ch = proxy._fm_classify({"tickets": [{"id": "t", "status": "open", "photoIds": [], "documentIds": ["d1", "d2"]}]},
                        {"tickets": [{"id": "t", "status": "open", "photoIds": [], "documentIds": ["d1"]}]})
ck("classify: the document a KEPT record lost", ch.dropped_documents == {("tickets", "t"): {"d2"}})
ck("the agent may not drop a document from a fault it keeps",
   proxy._fm_agent_write_guard(None, {}, {"tickets": [{"id": "t", "status": "open", "photoIds": [], "documentIds": ["d1"]}]},
                               {"tickets": [{"id": "t", "status": "open", "photoIds": [], "documentIds": []}]}) is not None)
ck("documentIds must be a list of ids",
   "documentIds is not a list of document ids" in proxy._fm_record_errors("tickets", {"id": "t", "status": "open",
                                                                                      "photoIds": [], "documentIds": "x"}))
ck("a document is served sandboxed: no script, nothing fetched",
   proxy.FM_DOCUMENT_CSP.startswith("sandbox;") and "allow-scripts" not in proxy.FM_DOCUMENT_CSP
   and "default-src 'none'" in proxy.FM_DOCUMENT_CSP)

# ── the websocket gate: default deny, and no camera for guest ─────────────
# The guest refusal named `camera/stream` alone, which was every way into a
# camera's picture only while HLS was the only way. WebRTC added four more.
print("\n  the websocket gate:")
refuse = lambda role, t, **kw: proxy._ws_frame_refusal(role, {"type": t, **kw})
cams = sorted(proxy.CAMERA_WS_TYPES)
ck("every camera command is on the allowlist",
   proxy.CAMERA_WS_TYPES <= proxy.ALLOWED_WS_TYPES)
ck("the WebRTC offer is a camera command, so it is covered",
   "camera/webrtc/offer" in proxy.CAMERA_WS_TYPES)
ck("guest is refused EVERY camera command",
   all(refuse("guest", t) for t in cams))
ck("ops may open every camera command",
   not any(refuse("ops", t) for t in cams))
ck("owner is exempt, even from the allowlist",
   refuse("owner", "config/entity_registry/update") is None)

# ── one table for what the kiosk sends (round 10, 2.496.151) ──────────────
# The allow-lists were the proxy's own copy, "kept in sync" by a comment; the
# Energy window's energy/info, scene.turn_on and input_boolean.toggle were all
# refused for non-owners while the app offered them.
print("\n  what the kiosk sends — one table:")
import json as _json  # noqa: E402
_table = _json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "..",
                                      "rootfs", "usr", "share", "vesta", "ha-commands.json"), encoding="utf-8"))
ck("the proxy's lists ARE the table's (websocket + camera, domains, homeassistant services)",
   proxy.ALLOWED_WS_TYPES == frozenset(_table["websocket"]) | frozenset(_table["camera"])
   and proxy.CAMERA_WS_TYPES == frozenset(_table["camera"])
   and proxy.ALLOWED_SERVICE_DOMAINS == frozenset(_table["serviceDomains"])
   and proxy.ALLOWED_SERVICES == {d: frozenset(v) for d, v in _table["serviceDomains"].items()}
   and proxy.ALLOWED_HOMEASSISTANT_SERVICES == frozenset(_table["homeassistantServices"])
   and proxy.ALLOWED_EVENT_TYPES == frozenset(_table["events"]))
ck("a guest's Energy window may read its cost (energy/info)", refuse("guest", "energy/info") is None)
ck("a guest may run a scene and toggle an input_boolean (the app offers both)",
   refuse("guest", "call_service", domain="scene", service="turn_on", target={"entity_id": "scene.evening"}) is None
   and refuse("guest", "call_service", domain="input_boolean", service="toggle",
              target={"entity_id": "input_boolean.guest_mode"}) is None)
# architecture review #5 (2026-10-20): and only one ON A LIGHT'S DEVICE, as Core answers it — none before it has
ck("before Core has said which selects sit on a light's device, no scene choice is open to a guest",
   proxy._LIGHT_SCENE_SELECTS == frozenset()
   and refuse("guest", "call_service", domain="select", service="select_option",
               target={"entity_id": "select.example_strip_scene"}) is not None
   and not proxy._read_allowed("guest", "select.example_strip_scene"))
ck("  ...Core's answer keeps only the selects named as a scene choice; an unreadable one changes nothing",
   proxy._light_scenes_from('["select.example_strip_scene", "select.hall_light_power_on_behavior"]') == frozenset({"select.example_strip_scene"})
   and proxy._light_scenes_from(["select.example_strip_scene"]) == frozenset({"select.example_strip_scene"})
   and proxy._light_scenes_from("not json") is None and proxy._light_scenes_from({"a": 1}) is None
   and proxy._light_scenes_from([1]) is None)
proxy._LIGHT_SCENE_SELECTS = frozenset({"select.example_strip_scene"})
ck("  ...and a select NAMED as a scene but on no light's device stays closed",
   refuse("guest", "call_service", domain="select", service="select_option",
          target={"entity_id": "select.boiler_scene"}) is not None
   and not proxy._read_allowed("guest", "select.boiler_scene"))
ck("  ...Core is asked through the add-on's own token, at start and every few minutes",
   "light\\." in proxy.LIGHT_SCENES_TEMPLATE and 60 <= proxy.LIGHT_SCENES_REFRESH_S <= 900
   and 'asyncio.create_task(_learn_light_scenes(a["session"]))' in Path(PROXY).read_text())
# owner, 2026-10-20: "Guest should be able to change this setting" — a light's scene choice, and that select only
ck("a light's scene choice: a guest and ops may pick in it, named by its id",
   refuse("guest", "call_service", domain="select", service="select_option",
          target={"entity_id": "select.example_strip_scene"}, service_data={"option": "Ocean"}) is None
   and refuse("ops", "call_service", domain="select", service="select_option",
              target={"entity_id": ["select.example_strip_scene"]}) is None)
ck("  ...never another select, never one unnamed, never an area or a device, never another service",
   refuse("guest", "call_service", domain="select", service="select_option",
          target={"entity_id": "select.boiler_mode"}) is not None
   and refuse("guest", "call_service", domain="select", service="select_option",
              target={"entity_id": ["select.example_strip_scene", "select.boiler_mode"]}) is not None
   and refuse("guest", "call_service", domain="select", service="select_option") is not None
   and refuse("guest", "call_service", domain="select", service="select_option", target={"area_id": "kitchen"}) is not None
   and refuse("guest", "call_service", domain="select", service="select_option",
              target={"entity_id": "select.example_strip_scene", "device_id": "d1"}) is not None
   and refuse("guest", "call_service", domain="select", service="select_next",
              target={"entity_id": "select.example_strip_scene"}) is not None
   and "select" not in proxy.ALLOWED_SERVICE_DOMAINS | proxy.READ_DOMAINS)
ck("  ...read by every profile, and no other select",
   proxy._read_allowed("guest", "select.example_strip_scene") and not proxy._read_allowed("guest", "select.boiler_mode")
   and not proxy._read_allowed("ops", "select.scenery"))
ck("  ...still never a system service or a write frame",
   refuse("guest", "call_service", domain="homeassistant", service="restart") is not None
   and refuse("guest", "call_service", domain="script", service="turn_on") is not None
   and refuse("guest", "fire_event") is not None)
# Driven by value (2.496.263): the ONE table loader, asked for a table that is
# not there, grants nothing — and every table the proxy reads goes through it.
ck("an unreadable table fails CLOSED (no non-owner access), never open",
   proxy._load_vesta_table("no-such-table.json", "test") == {}
   and 'HA_COMMANDS.get("websocket", ())' in inspect.getsource(proxy))
ck("  ...for every table: roles, ha-commands, fm-records, agent-contract and villa-settings all load through it",
   all(f'_load_vesta_table("{n}",' in inspect.getsource(fn) for n, fn in (
       ("roles.json", proxy._load_roles), ("ha-commands.json", proxy._load_ha_commands),
       ("fm-records.json", proxy._load_fm_records), ("agent-contract.json", proxy._load_agent_contract),
       ("villa-settings.json", proxy._load_villa_settings)))
   and inspect.getsource(proxy).count('for path in ("/usr/share/vesta/"') == 1)
ck("an unlisted command is refused for ops",
   refuse("ops", "config/entity_registry/update") is not None)
ck("  ...and for guest",
   refuse("guest", "render_template") is not None)
ck("guest keeps what is not a camera",
   refuse("guest", "get_states") is None)
# The call_service decision used to live inline in the relay loop, reachable
# only by searching the source text. It is the frame that operates the doors.
ck("a guest may unlock a door over the websocket (by design)",
   refuse("guest", "call_service", domain="lock", service="unlock", target={"entity_id": "lock.front_door"}) is None)
ck("a guest may NOT restart Home Assistant over the websocket",
   refuse("guest", "call_service", domain="homeassistant", service="restart") is not None)
ck("  ...nor run a script",
   refuse("ops", "call_service", domain="script", service="turn_on") is not None)

# ── one policy, two doors ────────────────────────────────────────────────
# REST and the websocket are two ways to ask Core the same things. Each used
# to carry its own `role == ...` copy of the rules; both now ask the one
# ROLE_CAPABILITIES table, and this holds them to the same answer per role.
print("\n  the two doors agree:")
SERVICE_CASES = [("lock", "unlock"), ("light", "turn_on"), ("homeassistant", "toggle"),
                 ("homeassistant", "restart"), ("script", "turn_on"), ("hassio", "addon_stop")]
disagree = []
answers = {}
for role in proxy.AUTH_ROLES:
    rest_cam = proxy._rest_call_allowed(role, "camera_proxy/camera.any")
    rest_mjpeg = proxy._rest_call_allowed(role, "camera_proxy_stream/camera.any")
    ws_cam = refuse(role, "camera/stream") is None
    if not (rest_cam == rest_mjpeg == ws_cam):
        disagree.append(f"{role}: cameras rest={rest_cam}/{rest_mjpeg} ws={ws_cam}")
    for d, sv in SERVICE_CASES:
        # each call names one device of its own domain (the generic toggle: a light), as the page's calls do
        named = {"entity_id": f"{'light' if d == 'homeassistant' else d}.any"}
        rest = proxy._rest_call_allowed(role, f"services/{d}/{sv}", _json.dumps(named).encode())
        ws = refuse(role, "call_service", domain=d, service=sv, target=named) is None
        if rest != ws:
            disagree.append(f"{role}: {d}.{sv} rest={rest} ws={ws}")
        answers[(role, d, sv)] = ws
    print(f"      {role:>5}: cameras {'yes' if ws_cam else 'no ':>3} · services "
          + " ".join(f"{d}.{sv}={'y' if answers[(role, d, sv)] else 'n'}" for d, sv in SERVICE_CASES))
ck("every role gets the same answer through both doors", not disagree)
ck("  ...and the answers are the table's: a door and a light for every profile, the generic toggle of a light too, "
   "never a restart, a script or the add-ons",
   all(answers[(r, "lock", "unlock")] and answers[(r, "light", "turn_on")] and answers[(r, "homeassistant", "toggle")]
       for r in proxy.AUTH_ROLES)
   and not any(answers[(r, d, sv)] for r in ("guest", "ops")
               for d, sv in (("homeassistant", "restart"), ("script", "turn_on"), ("hassio", "addon_stop"))), answers)
for line in disagree:
    print(f"          {line}")
ck("guest cannot fetch a camera image over REST",
   not proxy._rest_call_allowed("guest", "camera_proxy/camera.any"))
ck("a picture (an image entity, shown as a camera) is served and read exactly where a camera is",
   all(proxy._rest_call_allowed(r, "image_proxy/image.any") == proxy._rest_call_allowed(r, "camera_proxy/camera.any")
       and proxy._read_allowed(r, "image.any") == proxy._read_allowed(r, "camera.any") for r in proxy.AUTH_ROLES)
   and not proxy._rest_call_allowed("guest", "image_proxy/image.any"))
ck("guest can still read history (the charts)",
   proxy._rest_call_allowed("guest", "history/period/2026-01-01T00:00:00+08:00"))

# ── one role table, read by the proxy and the kiosk ──────────────────────
# rootfs/usr/share/vesta/roles.json decides what each profile is SHOWN
# (src/auth/permissions.ts imports it) and what it may DO (ROLE_CAPABILITIES
# is built from it). These drive VALUES through the proxy's own loader; the
# app side is tests/oracles/role_table.mjs.
print("\n  the one role table:")
ROLES_JSON = _json.loads((ROOT / "rootfs" / "usr" / "share" / "vesta" / "roles.json").read_text())
ck("the proxy loaded the shipped role table", proxy.ROLES_TABLE == ROLES_JSON)
ck("the table's profiles are exactly the sign-in profiles",
   set(ROLES_JSON["profiles"]) == set(proxy.AUTH_ROLES))
for r, row in ROLES_JSON["profiles"].items():
    ck(f"{r}: holds exactly its listed capabilities (plus derived viewCameras)",
       proxy.ROLE_CAPABILITIES[r] - {"viewCameras"} == set(row["capabilities"]))
cam_mismatch = [r for r, row in ROLES_JSON["profiles"].items()
                if ("camera" not in row["deniedTypes"]) != proxy._may(r, "viewCameras")]
ck("viewCameras is exactly the profiles the kiosk shows cameras to", not cam_mismatch)
if cam_mismatch:
    print(f"          disagree for: {', '.join(cam_mismatch)}")
ck("the agent holds only its own three capabilities",
   proxy.ROLE_CAPABILITIES["agent"] == {"agentRead", "agentWrite", "agentPresence"})
# the profiles' display names live in the table too (architecture review, 2026-10-19): the app's ROLE_LABELS
# (tests/oracles/role_table.mjs) and the name the proxy accepts on a guest's own report, never a literal
ck("every profile has its display name in the table, and the proxy's guest name is the table's (no literal)",
   all(isinstance(row.get("label"), str) and row["label"] for row in ROLES_JSON["profiles"].values())
   and proxy.GUEST_LABEL == ROLES_JSON["profiles"]["guest"]["label"]
   and '"Guest"' not in inspect.getsource(proxy._fm_guest_steps_ok))
_guest_step = lambda by: [{"status": "open", "photoIds": [], "by": by}]
ck("  ...a report's raising step signed with that name passes; signed with another word it is refused",
   proxy._fm_guest_steps_ok(_guest_step(ROLES_JSON["profiles"]["guest"]["label"]))
   and not proxy._fm_guest_steps_ok(_guest_step("Visitor")) and proxy._fm_guest_steps_ok(None))
# since 2.496.623 a profile's step carries its id beside its words (roles.authorStamp): a guest's is the guest's only
_guest_role = lambda role: [{"status": "open", "photoIds": [], "by": ROLES_JSON["profiles"]["guest"]["label"], "role": role}]
ck("  ...signed with the guest's id it passes; with another profile's id it is refused",
   proxy._fm_guest_steps_ok(_guest_role("guest")) and not proxy._fm_guest_steps_ok(_guest_role("owner"))
   and not proxy._fm_guest_steps_ok(_guest_role("ops")))
# the agreement's `profiles` tell the VESTA Agent what each profile may read (architecture review round 8,
# 2026-10-30): its `domains` are THIS proxy's read rule, driven for every domain it names and a few it never relays
# (the app half, deniedTypes/categories/people/words, is tests/oracles/agent_profiles.mjs)
_CONTRACT_PROFILES = proxy.AGENT_CONTRACT_TABLE.get("profiles") or {}
_probe_domains = sorted(set(proxy.READ_DOMAINS) | {"person", "device_tracker", "alarm_control_panel", "calendar", "update"})
# ...with the sensors' classes known (a sensor that detects someone is narrowed further: its own checks, below)
proxy._SENSOR_CLASSES = {f"{d}.any": None for d in _probe_domains}
_domain_wrong = [f"{r}.{d}" for r in proxy.AUTH_ROLES for d in _probe_domains
                 if proxy._read_allowed(r, f"{d}.any") != (
                     (_CONTRACT_PROFILES.get(r) or {}).get("reads", {}).get("domains") == "all"
                     or d in ((_CONTRACT_PROFILES.get(r) or {}).get("reads", {}).get("domains") or ()))]
proxy._SENSOR_CLASSES = None
ck("the agreement's profiles name every sign-in profile", set(_CONTRACT_PROFILES) == set(proxy.AUTH_ROLES))
ck("  ...and each one's readable domains are exactly what this proxy relays to it (_read_allowed)", not _domain_wrong)
if _domain_wrong:
    print(f"          disagree: {', '.join(_domain_wrong)}")
# seeUpdates counts Home Assistant's update.* entities. The proxy lets a
# profile read them only by `administer` (the update domain is not in
# readDomains), so giving seeUpdates to a profile without it would show a
# count that is always zero. Hold the two together.
blind = [r for r in proxy.AUTH_ROLES
         if proxy._may(r, "seeUpdates") and not proxy._read_allowed(r, "update.any")]
ck("a profile that sees the update count may read update entities", not blind)
if blind:
    print(f"          sees the count but cannot read them: {', '.join(blind)}")
ck("an unknown role holds nothing",
   not any(proxy._may("intruder", c) for caps in proxy.ROLE_CAPABILITIES.values() for c in caps))
ck("an unreadable table grants nothing to anyone",
   all(not caps for r, caps in proxy._role_capabilities({}).items()))

# ── every route is gated, or public on purpose (round 11, 2.496.169) ──────
# Driven over HTTP at the end of this file ("every door, over HTTP"): each
# route's door is named once in the proxy's route table now (architecture
# review, 2026-11-20), and what a request with no session, or with a profile
# outside the route's rights, is answered is what is checked.

# ── a guest reads NOTHING of the Facility record (round 13, 2.496.182) ────
# The GET was open to every session, so every guest phone downloaded every
# cost, note and fault. A profile without manageFacility now reads an empty
# record; what it writes is merged onto the real one, new reports only.
_real_role_for = proxy._role_for
STORED = {"schedules": [{"id": "s1"}], "completions": [{"id": "c1"}], "costs": [{"id": "k1", "amount": 9}],
          "tickets": [{"id": "t1", "status": "open", "reportedBy": "owner"}], "savedDocuments": []}
try:
    proxy._role_for = lambda _r: "guest"
    view = proxy._fm_reader_view(None, STORED)
    ck("a guest's view of the record is EMPTY — no cost, note, fault or completion",
       all(view[c] == [] for c in proxy.FM_RECORD_COLLECTIONS) and set(view) == set(proxy.FM_RECORD_COLLECTIONS))
    report = {"id": "t2", "status": "open", "reportedBy": "guest", "title": "AC dripping"}
    merged = proxy._fm_writer_merge(None, STORED, {**view, "tickets": [report]})
    ck("  ...its write (the empty view + one report) lands on the REAL record, nothing erased",
       merged["costs"] == STORED["costs"] and merged["tickets"] == STORED["tickets"] + [report])
    ck("  ...and the guest rule still judges it: an open guest report passes",
       proxy._fm_guest_write_ok(STORED, merged))
    bad = proxy._fm_writer_merge(None, STORED, {**view, "tickets": [{**report, "status": "resolved"}]})
    ck("  ...a pre-resolved one is still refused", not proxy._fm_guest_write_ok(STORED, bad))
    # since 2.496.350 a report carries its raising step: a guest's own, never someone else's. "Guest" is the word
    # STORED on every guest report so far (the app's stamp, roles.json profiles.guest.label) — a literal on purpose:
    # a renamed label must turn this red, not quietly refuse every old report.
    step = {"at": "2026-10-14T06:20:00Z", "status": "open", "photoIds": [], "by": "Guest"}
    signed = proxy._fm_writer_merge(None, STORED, {**view, "tickets": [{**report, "updates": [step]}]})
    ck("  ...a report with its raising step signed Guest passes", proxy._fm_guest_write_ok(STORED, signed))
    forged = proxy._fm_writer_merge(None, STORED, {**view, "tickets": [{**report, "updates": [{**step, "by": "Owner"}]}]})
    ck("  ...one signed in the Owner's name is refused", not proxy._fm_guest_write_ok(STORED, forged))
    extra = proxy._fm_writer_merge(None, STORED, {**view, "tickets": [{**report, "updates": [step, {**step, "status": "resolved"}]}]})
    ck("  ...and so is a report carrying more history than its raising", not proxy._fm_guest_write_ok(STORED, extra))
    resent = proxy._fm_writer_merge(None, STORED, {**view, "tickets": [{"id": "t1", "status": "resolved", "reportedBy": "guest"}]})
    ck("  ...re-sending an EXISTING ticket id cannot edit it (only new ids are taken)", resent["tickets"] == STORED["tickets"])
    proxy._role_for = lambda _r: "owner"
    ck("the owner reads and writes the whole record, untouched",
       proxy._fm_reader_view(None, STORED) is STORED and proxy._fm_writer_merge(None, STORED, {"x": 1}) == {"x": 1})
    # owner, 2026-12-31: a ticket erased in error, put back without sending the other records
    back = {"id": "t9", "status": "in_progress", "title": "Pump", "openedAt": "2026-12-29T18:02:43+00:00", "photoIds": [], "updates": []}
    added = proxy._fm_writer_merge(None, STORED, {"addsOnly": True, "tickets": [back, {"id": "t1", "status": "resolved"}]})
    ck("  ...a document that only adds puts its new record back: nothing else changed, removed or replaced",
       added == {**STORED, "tickets": STORED["tickets"] + [back]}, added)
    ck("  ...judged as any other write: no superadmin code, no refusal", proxy._fm_write_guard(None, {}, STORED, added) is None)
    proxy._role_for = lambda _r: "guest"
    slipped = proxy._fm_writer_merge(None, STORED, {"addsOnly": True, "tickets": [report], "costs": [{"id": "k9"}]})
    ck("  ...a guest gains nothing by it: its report alone is taken", slipped == {**STORED, "tickets": STORED["tickets"] + [report]}, slipped)
finally:
    proxy._role_for = _real_role_for
# The record's retention windows, published beside it (2.496.428): the app's Tickets figures name the period they
# cover from these, never from a copy of the numbers.
ck("the record publishes its retention windows: no-action closes, repairs, and work done and money spent (one window)",
   proxy._fm_retention() == {"retention": {"clearedDays": proxy.FM_CLEARED_FAULT_RETENTION_DAYS,
                                           "repairedDays": proxy._evidence_retention_days(),
                                           "recordsDays": proxy._evidence_retention_days()}})
# owner, 2026-10-20: completions and costs are no longer kept for ever — the repaired fault's window, from their own date
_real_days = proxy._evidence_retention_days
try:
    proxy._evidence_retention_days = lambda: 365
    NOW = 2_000_000_000.0
    iso = lambda days_ago: __import__("datetime").datetime.fromtimestamp(NOW - days_ago * 86400, __import__("datetime").timezone.utc).isoformat()
    doc = {"tickets": [{"id": "t-kept", "status": "resolved", "resolvedAt": iso(10),
                        "updates": [{"status": "resolved", "at": iso(10)}]}],
           "completions": [
               {"id": "c-new", "scheduleId": "s1", "at": iso(10)},
               {"id": "c-old", "scheduleId": "s1", "at": iso(400)},           # older than the window, not s1's latest
               {"id": "c-latest-old", "scheduleId": "s2", "at": iso(500)},    # s2's latest: its due date counts from it
               {"id": "c-fault", "scheduleId": "", "ticketId": "t-kept", "at": iso(400)},   # tied to a fault still kept
               {"id": "c-orphan", "scheduleId": "", "at": iso(400)},
               {"id": "c-undated", "scheduleId": "", "at": "?"}],
           "costs": [{"id": "k-new", "at": iso(30)}, {"id": "k-old", "at": iso(366)}, {"id": "k-undated", "at": None}]}
    out = proxy._fm_expire(doc, NOW)
    ck("an old completion and an old cost leave the record by themselves",
       [c["id"] for c in out["completions"]] == ["c-new", "c-latest-old", "c-fault", "c-undated"]
       and [k["id"] for k in out["costs"]] == ["k-new", "k-undated"])
    ck("  ...a task's latest completion and one tied to a fault still held stay; an unreadable date is kept",
       {"c-latest-old", "c-fault", "c-undated"} <= {c["id"] for c in out["completions"]})
    proxy._evidence_retention_days = lambda: 0
    ck("  ...0 keeps every completion and cost for ever (the record comes back unchanged)", proxy._fm_expire(doc, NOW) is doc)
finally:
    proxy._evidence_retention_days = _real_days
# The view on the GET AND on the 409 body is driven over HTTP now:
# tests/store-doors.py ("a guest's STALE write gets the empty view back").

# ── The add-on's options table (2.496.223) ─────────────────────────────────
# One row per option; every reader asks opt(name). The manifest is compared
# with the table by value in tests/addon-manifest.py.
print("\n  the options table:")
o = proxy.opt
ck("with nothing stored, every option reads as its row's default",
   all(o(n, {}) == r.default for n, r in proxy.OPTIONS.items()))
ck("a switch is on only for a real true (a hand-edited \"yes\" is not)",
   o("public_model_access", {"public_model_access": "yes"}) is False
   and o("public_model_access", {"public_model_access": True}) is True
   and o("agent_enabled", {"agent_enabled": 1}) is False)
ck("a number is clamped, and junk (text, true, a list) is the default",
   o("session_days", {"session_days": 0}) == 1 and o("session_days", {"session_days": 10**9}) == 365
   and all(o("session_days", {"session_days": j}) == 30 for j in ("abc", True, [], None)))
ck("a code that does not fit its pattern is NOT configured (\"\"), never compared",
   o("guest_pin", {"guest_pin": " 1234 "}) == "1234" and o("guest_pin", {"guest_pin": "12345"}) == ""
   and o("superadmin_pin", {"superadmin_pin": "1234"}) == "")
ck("a group field is read from its group",
   o("vesta_agent.offline_after_minutes", {"vesta_agent": {"offline_after_minutes": 9}}) == 9)
ck("an OLDER place still stored wins over the new one (an update must not drop it)",
   o("vesta_agent.offline_after_minutes",
     {"agent_offline_after_minutes": 7, "vesta_agent": {"offline_after_minutes": 5}}) == 7
   and o("agent_enabled", {"agent_enabled": False, "vesta_agent": {"enabled": True}}) is True)
ck("migrate: nothing stale, nothing to write", proxy.migrate_options({"session_days": 3}) is None)
ck("migrate: a retired key is dropped", proxy.migrate_options({"sh3d_path": "x", "session_days": 3}) == {"session_days": 3})
_m = proxy.migrate_options({"agent_token": "t" * 20})
ck("migrate: an older place is moved, value kept, and a missing group is created",
   _m == {"vesta_agent": {"token": "t" * 20}}, )
ck("migrate: after it, reading gives the same answer as before it",
   all(o(n, _m) == o(n, {"agent_token": "t" * 20}) for n in proxy.OPTIONS))

# ── The Facility record's change module (2.496.223) ─────────────────────────
# One classifier says what a write changes; one validator what is wrong with a
# record; the guest, people and agent doors are policies on top. Driven by
# value here; over HTTP by store-doors.py and agent-interface.py.
print("\n  the Facility record's change module:")


def ckv(label, ok, detail=None):
    ck(label, ok)
    if not ok and detail is not None:
        print(f"          {detail}")


OLD = {"schedules": [{"id": "s1"}],
       "tickets": [{"id": "t1", "status": "open", "photoIds": ["p1", "p2"]},
                   {"id": "legacy", "status": "resolved", "photoIds": []}],   # stored with a problem
       "completions": [], "costs": [], "savedDocuments": [], "future": 1}
NEW = {**OLD, "schedules": [],
       "tickets": [{"id": "t1", "status": "in_progress", "photoIds": ["p1"]},
                   {"id": "legacy", "status": "resolved", "photoIds": []},
                   {"id": "t2", "status": "open", "photoIds": []}], "future": 2}
ch = proxy._fm_classify(OLD, NEW)
ckv("classify: a removed schedule", ch.removed["schedules"] == {"s1"}, ch.removed)
ckv("classify: an added fault", [r["id"] for r in ch.added["tickets"]] == ["t2"], ch.added)
ckv("classify: an edited fault, and only that one", ch.changed["tickets"] == ["t1"], ch.changed)
ckv("classify: the photo a KEPT record lost", ch.dropped_photos == {("tickets", "t1"): {"p2"}}, ch.dropped_photos)
ckv("classify: a key this server does not know, changed", ch.unknown_keys == {"future"}, ch.unknown_keys)
ckv("classify: a problem already stored is not this write's", ch.invalid == [], ch.invalid)
edited_legacy = {**OLD, "tickets": [OLD["tickets"][0], {"id": "legacy", "status": "resolved", "photoIds": [], "note": "x"}]}
ckv("  ...and editing that stored record for something else is allowed",
   proxy._fm_classify(OLD, edited_legacy).invalid == [])
ckv("validate: resolved needs resolvedAt",
   proxy._fm_record_errors("tickets", {"id": "a", "status": "resolved"}) == {"is resolved with no resolvedAt"})
ckv("validate: an amount must be a number (text, true, NaN, negative all refused)",
   all(proxy._fm_record_errors("costs", {"id": "k", "category": "minor", "amountIdr": a})
       for a in ("5", True, float("nan"), -1, None))
   and not proxy._fm_record_errors("costs", {"id": "k", "category": "major", "amountIdr": 0}))
ckv("validate: a completion answers a schedule or a fault",
   proxy._fm_record_errors("completions", {"id": "c", "scheduleId": ""})
   and not proxy._fm_record_errors("completions", {"id": "c", "scheduleId": "", "ticketId": "t"})
   and not proxy._fm_record_errors("completions", {"id": "c", "scheduleId": "s1"}))
dup = {**OLD, "tickets": OLD["tickets"] + [{"id": "t1", "status": "open", "photoIds": []}]}
ckv("classify: an id written twice is a new problem", any(p == "appears twice" for _, _, p in proxy._fm_classify(OLD, dup).invalid))
_real_role_for = proxy._role_for
try:
    proxy._role_for = lambda _r: "ops"
    bad = {**OLD, "tickets": OLD["tickets"] + [{"id": "t3", "status": "resolved", "photoIds": []}]}
    r = proxy._fm_write_guard(None, {}, OLD, bad)
    ckv("the people's door refuses a new invalid record too (400)", r is not None and r.status == 400)
finally:
    proxy._role_for = _real_role_for

# ⚠️ THE KIOSK'S OWN WRITES MUST PASS. The validator's rules claim to be the
# ones src/fm/fmEngine.ts always meets; a rule the app breaks would refuse an
# owner's ordinary save. So run the REAL engine (Node) through every way it
# builds a record, and hand what it built to the validator.
import subprocess, tempfile as _tf
_script = """
import { register } from "node:module";
register(%r, import.meta.url);
const e = await import("@/fm/fmEngine");
let n = 0; const k = { now: "2026-09-29T10:00:00.000Z", id: (p) => `${p}${++n}` };
let d = { schedules: [{ id: "s1", title: "Filter", everyDays: 30, enabled: true }], completions: [], costs: [], tickets: [], savedDocuments: [] };
const docs = [];
d = e.withCompletion(d, { scheduleId: "s1", at: k.now, by: "FM", photoIds: ["a"] }, { amountIdr: e.parseAmount("150.000"), label: "Filter", category: "minor" }, k); docs.push(d);
d = { ...d, tickets: [{ id: "t1", title: "Leak", status: "open", openedAt: k.now, photoIds: [] }] };
d = e.withTicketAdvanced(d, "t1", "in_progress", { who: "FM", photoIds: [] }, undefined, k); docs.push(d);
d = e.withTicketAdvanced(d, "t1", "resolved", { who: "FM", photoIds: ["b"] }, { amountIdr: 20, label: "Seal", category: "major" }, k); docs.push(d);
d = e.withTicketAdvanced(d, "t1", "open", { who: "FM", photoIds: [] }, undefined, k); docs.push(d);
d = e.withTicketPatch(d, "t1", { status: "resolved" }, k); docs.push(d);
console.log(JSON.stringify(docs));
""" % (ROOT / "tests" / "consistency" / "alias-hook.mjs").as_uri()
with _tf.TemporaryDirectory() as _td:
    _f = Path(_td) / "app-writes.mjs"
    _f.write_text(_script)
    _out = subprocess.run(["node", "--no-warnings", str(_f)], capture_output=True, text=True, cwd=ROOT)
_docs = _json.loads(_out.stdout) if _out.returncode == 0 else []
ckv("the Kiosk's engine was run (withCompletion, withTicketAdvanced, withTicketPatch)", len(_docs) == 5,
   _out.stderr[-400:])
_prev = {n: [] for n in proxy.FM_RECORD_COLLECTIONS}
_problems = []
for _d in _docs:
    _problems += proxy._fm_classify(_prev, _d).invalid
    _prev = _d
ckv("  ...and every record it built passes the server's validator", not _problems, _problems)

# ── A chunked upload survives a re-sent piece (round 11, 2.496.166) ──────────
# Driven through the real handler with a fake request: the client re-sends a
# piece whose reply it never got, so the server must accept the same offset
# twice — after the piece landed in full, and after the connection dropped
# half-way through it — and assemble exactly the file.
import asyncio  # noqa: E402
import os  # noqa: E402
import tempfile  # noqa: E402


class _Body:
    def __init__(self, data: bytes, drop_after: int | None = None):
        self.data, self.drop_after = data, drop_after

    async def iter_chunked(self, _n):
        if self.drop_after is None:
            yield self.data
            return
        yield self.data[: self.drop_after]
        raise ConnectionResetError("client went away")


class _Req:
    def __init__(self, query: dict, body: _Body):
        self.query, self.content = query, body


def _piece(dest, uid, offset, data, last=False, drop_after=None):
    q = {"offset": str(offset)}
    if last:
        q["last"] = "1"
    try:
        r = asyncio.run(proxy._chunked_upload(_Req(q, _Body(data, drop_after)), "glb", dest, uid))
        return r.status
    except ConnectionResetError:
        return "dropped"


with tempfile.TemporaryDirectory() as d:
    dest = os.path.join(d, "villa.glb")
    uid = "retrytest01"
    a, b, c = proxy.UPLOAD_MAGIC["glb"][0] + b"A" * 60, b"B" * 64, b"C" * 64
    st = [_piece(dest, uid, 0, a),
          _piece(dest, uid, 64, b),
          _piece(dest, uid, 64, b),                     # its reply was lost: sent again
          _piece(dest, uid, 128, c, drop_after=20),     # dropped half-way…
          _piece(dest, uid, 128, c, last=True)]         # …and re-sent
    got = open(dest, "rb").read() if os.path.exists(dest) else b""
    ck("a re-sent piece is accepted — landed in full, or dropped half-way",
       st == [200, 200, 200, "dropped", 200])
    if st != [200, 200, 200, "dropped", 200]:
        print(f"          statuses: {st}")
    ck("  ...and the file is exactly the three pieces, once each", got == a + b + c)
    ck("  ...a MISSING piece is still refused (409)",
       _piece(dest, "retrytest02", 0, a) == 200 and _piece(dest, "retrytest02", 128, c) == 409)
    try:
        _piece(dest, "retrytest03", 0, a)
        _piece(dest, "retrytest03", 64, b"")            # refused: an empty piece
        refused = False
    except proxy.web.HTTPException:
        refused = True
    ck("  ...a REFUSED piece ends the upload — its pieces go with it",
       refused and _piece(dest, "retrytest03", 64, b) == 409)

# ── the telemetry ring is bounded by COUNT and by BYTES ──────────────────
# At the count ceiling alone (5000 x 64 kB) the ring reached ~320 MB and was
# re-read and rewritten whole on every POST, on the event loop (2.496.196).
print("\n  the telemetry ring:")
ring = [{"i": i, "pad": "x" * 100} for i in range(50)]
ck("the newest N are kept", [e["i"] for e in proxy._telemetry_ring_after(ring, 10, 10**9)] == list(range(40, 50)))
small = proxy._telemetry_ring_after(ring, 50, 2_000)
ck("  ...and then the newest that FIT the byte cap", 0 < len(small) < 50
   and len(proxy.json.dumps(small).encode()) <= 2_000 and small[-1]["i"] == 49)
ck("  ...never trimming to nothing (one event always fits)", len(proxy._telemetry_ring_after(ring, 50, 1)) == 1)
ck("the ceiling the options allow is under the byte cap by construction",
   proxy.TELEMETRY_MAX_RING_BYTES < 5000 * proxy.TELEMETRY_MAX_BODY)
# A store change reads and writes OFF the event loop, inside its lock, and the
# telemetry append is one such change: driven at the end of this file ("a store
# change, off the event loop and inside its lock").

# ── the lockout bucket is keyed by what the caller CANNOT write ───────────
# _client_ip took the FIRST X-Forwarded-For hop (five wrong passcodes "from" the owner's address locked the owner
# out, 2.496.206), then nginx's X-VK-Peer plus the LAST hop for every caller: on the direct port that hop is the
# caller's own words too, so a new value at each try was a new bucket (security audit, 2026-12-25). The header now
# counts only behind an app of this host (the Ingress gateway, a tunnel), which appends the address it accepted.
print("\n  the lockout key:")


class _HReq:
    def __init__(self, headers: dict, remote: str = "127.0.0.1", method: str = "POST"):
        self.headers, self.remote, self.method, self.cookies = headers, remote, method, {}


key = proxy._client_ip
net = proxy.SUPERVISOR_NETWORK
app_peer, host_side, last_app = str(net.network_address + 2), str(net.network_address + 1), str(net.broadcast_address - 1)
ck("the peer nginx accepted is the key", key(_HReq({"X-VK-Peer": "10.0.0.5"})) == "10.0.0.5")
ck("  ...falling back to the socket peer without it", key(_HReq({}, remote="10.0.0.9")) == "10.0.0.9")
forged = {key(_HReq({"X-VK-Peer": "10.0.0.5", "X-Forwarded-For": h})) for h in ("10.0.0.7", "1.2.3.4, 5.6.7.8", "", "x")}
ck("a direct caller is ONE bucket whatever X-Forwarded-For it writes", forged == {"10.0.0.5"}, forged)
ck("  ...the host's side of the apps' network too (what the published port may look like)",
   key(_HReq({"X-VK-Peer": host_side, "X-Forwarded-For": "10.0.0.7"})) == host_side)
ck("  ...and an address just outside the apps' network",
   key(_HReq({"X-VK-Peer": str(net.broadcast_address + 1), "X-Forwarded-For": "10.0.0.7"})) == str(net.broadcast_address + 1)
   and key(_HReq({"X-VK-Peer": str(net.network_address - 1), "X-Forwarded-For": "10.0.0.7"})) == str(net.network_address - 1))
ck("behind an app of this host, the LAST hop (the one it appended) names the caller",
   key(_HReq({"X-VK-Peer": app_peer, "X-Forwarded-For": "1.2.3.4, 5.6.7.8"})) == f"{app_peer}|5.6.7.8"
   and key(_HReq({"X-VK-Peer": last_app, "X-Forwarded-For": "5.6.7.8"})) == f"{last_app}|5.6.7.8")
ck("  ...so the hop a caller forged in front of it changes nothing",
   key(_HReq({"X-VK-Peer": app_peer, "X-Forwarded-For": "10.0.0.7, 10.0.0.5"}))
   == key(_HReq({"X-VK-Peer": app_peer, "X-Forwarded-For": "10.0.0.5"})))
ck("  ...a last hop that is no address names no bucket of its own",
   key(_HReq({"X-VK-Peer": app_peer, "X-Forwarded-For": "y" * 500})) == app_peer
   and key(_HReq({"X-VK-Peer": app_peer})) == app_peer)
ck("  ...and an IPv6 caller is its /64: the same line is one bucket, the next line another",
   key(_HReq({"X-VK-Peer": app_peer, "X-Forwarded-For": "2001:db8:1:2::1"}))
   == key(_HReq({"X-VK-Peer": app_peer, "X-Forwarded-For": "2001:db8:1:2:ffff:ffff:ffff:ffff"})) == f"{app_peer}|2001:db8:1:2::"
   and key(_HReq({"X-VK-Peer": app_peer, "X-Forwarded-For": "2001:db8:1:3::1"})) == f"{app_peer}|2001:db8:1:3::")
ck("a monstrous header cannot bloat the table", len(key(_HReq({"X-VK-Peer": "x" * 500, "X-Forwarded-For": "y" * 500}))) <= 91)
snippet = (ROOT / "rootfs" / "etc" / "nginx" / "snippets" / "backend-proxy.conf").read_text()
ck("nginx writes X-VK-Peer from the socket, in the snippet every location includes",
   "proxy_set_header X-VK-Peer $remote_addr;" in snippet)

# ── the session cookie's attributes, and the browser's cross-site verdict ──
print("\n  the cookie and cross-site writes:")
proxy._session_secret_cache = b"t" * 32
resp = proxy.web.Response()
proxy._set_session_cookie(resp, "guest")
c = resp.cookies[proxy.SESSION_COOKIE]
ck("HttpOnly, Secure, SameSite=Lax, Path=/ — asserted, not assumed",
   bool(c["httponly"]) and bool(c["secure"]) and c["samesite"] == "Lax" and c["path"] == "/")
ck("the browser saying 'cross-site' is refused on a write, before any auth",
   proxy._cross_site(_HReq({"Sec-Fetch-Site": "cross-site"}))
   and proxy._refuse(_HReq({"Sec-Fetch-Site": "Cross-Site"})).status == 403)
ck("  ...but not on a read (Lax already sends the cookie there, nothing to gain)",
   proxy._refuse(_HReq({"Sec-Fetch-Site": "cross-site"}, method="GET")).status == 401)
ck("  ...and same-origin, same-site, none or ABSENT (older WebKit) all pass this gate",
   all(not proxy._cross_site(_HReq(h)) for h in ({"Sec-Fetch-Site": "same-origin"}, {"Sec-Fetch-Site": "same-site"}, {"Sec-Fetch-Site": "none"}, {})))

# ── a passcode-less profile is closed, except Guest inside Home Assistant ──
# With guest_pin empty, ANY caller reaching the direct port or the tunnel used
# to be handed a guest session — doors included (2.496.207).
print("\n  passcode-less profiles:")


class _JReq(_HReq):
    def __init__(self, body: dict, headers: dict | None = None):
        super().__init__(headers or {})
        self._body = body

    async def json(self):
        return self._body


proxy._read_options = lambda: {}  # no PIN configured for any profile
ck("no passcode: Guest opens only from Ingress",
   proxy._profile_enabled("guest", True) and not proxy._profile_enabled("guest", False))
ck("  ...owner and ops open nowhere", not any(proxy._profile_enabled(r, i) for r in ("owner", "ops") for i in (True, False)))
proxy._read_options = lambda: {"guest_pin": "1234"}
ck("a passcode opens the profile from anywhere", proxy._profile_enabled("guest", False))
proxy._read_options = lambda: {}
roles = _json.loads(asyncio.run(proxy.auth_roles_handler(_HReq({}, method="GET"))).text)["roles"]
ingress_roles = _json.loads(asyncio.run(proxy.auth_roles_handler(_HReq({"X-VK-Ingress": "1"}, method="GET"))).text)["roles"]
ck("/auth/roles says which profiles are ENABLED from here, not just which ask for a passcode",
   roles["guest"] == {"pinRequired": False, "enabled": False} and ingress_roles["guest"]["enabled"] is True
   and roles["owner"]["enabled"] is False)
# A sign-out empties the browser's own store of fetched files, on this device and on "sign every device out" alike.
ck("a sign-out tells the browser to drop the files it kept",
      asyncio.run(proxy.auth_logout_handler(_HReq({}, method="POST"))).headers.get("Clear-Site-Data") == '"cache"')
direct = asyncio.run(proxy.auth_verify_handler(_JReq({"role": "guest"})))
via_ha = asyncio.run(proxy.auth_verify_handler(_JReq({"role": "guest"}, {"X-VK-Ingress": "1"})))
ck("a passcode-less guest is refused on the direct port (403, and it says why)",
   direct.status == 403 and "Home Assistant" in _json.loads(direct.text)["error"])
ck("  ...and granted a session through Ingress",
   via_ha.status == 200 and proxy.SESSION_COOKIE in via_ha.cookies)
ck("  ...while a passcode-less OWNER is refused on both", all(
   asyncio.run(proxy.auth_verify_handler(_JReq({"role": "owner"}, h))).status == 403 for h in ({}, {"X-VK-Ingress": "1"})))

# ── CSP violations reach the telemetry ring ───────────────────────────────
print("\n  CSP reports:")
csp = (ROOT / "rootfs" / "etc" / "nginx" / "snippets" / "csp.conf").read_text()
ck("the policy reports to the RELATIVE telemetry path (Ingress prefix and direct port alike)",
   "; report-uri telemetry\"" in csp)
ev = proxy._csp_event({"effective-directive": "script-src", "blocked-uri": "blob:e.js",
                       "source-file": "/assets/app.js", "line-number": 12, "document-uri": "/",
                       "original-policy": "x" * 5000, "sample": "<script>"})
ck("a report becomes a `csp` event with what was blocked and where, nothing else",
   ev == {"kind": "csp", "directive": "script-src", "blocked": "blob:e.js",
          "source": "/assets/app.js", "line": 12, "document": "/"})
ck("  ...values capped, a non-numeric line dropped, the older directive key honoured",
   len(proxy._csp_event({"blocked-uri": "x" * 900})["blocked"]) == 300
   and proxy._csp_event({"line-number": "12"})["line"] is None
   and proxy._csp_event({"violated-directive": "img-src"})["directive"] == "img-src")
ck("the telemetry POST recognises a browser's report body",
   'if isinstance(body.get("csp-report"), dict):\n        body = _csp_event(body["csp-report"])' in PROXY.read_text())

def _csp_at(at, ua="Brave"):
    e = proxy._csp_event({"effective-directive": "script-src", "blocked-uri": "eval", "source-file": "/t.js",
                          "line-number": 9})
    e.update(at=at, ua=ua)
    return e
ring = proxy._with_csp_repeat([], _csp_at("2026-12-05T09:05:36+00:00"))
for t in ("2026-12-05T09:05:36+00:00", "2026-12-05T09:05:37+00:00"):
    ring = proxy._with_csp_repeat(ring, _csp_at(t))
ck("the same report again within ten minutes counts on the first one",
   len(ring) == 1 and ring[0]["repeats"] == 2, ring)
ck("  ...another device's, or one twenty minutes later, is its own line",
   len(proxy._with_csp_repeat(ring, _csp_at("2026-12-05T09:05:38+00:00", ua="Phone"))) == 2
   and len(proxy._with_csp_repeat(ring, _csp_at("2026-12-05T09:25:36+00:00"))) == 2)

# ── signing every device out also replaces the signing key ────────────────
print("\n  the signing key:")
with tempfile.TemporaryDirectory() as d:
    proxy.DATA_DIR = d
    secret_file = proxy._data(proxy.SESSION_SECRET_NAME)
    proxy._session_secret_cache = None
    token = proxy._make_session_token("owner")
    ck("a fresh token verifies", proxy._session_role(token) == "owner")
    before = open(secret_file, "rb").read()
    proxy._rotate_session_secret()
    ck("after a rotation it does not, and the key on disk is new (0600)",
       proxy._session_role(token) is None and open(secret_file, "rb").read() != before
       and (os.stat(secret_file).st_mode & 0o777) == 0o600)
    ck("  ...and a token issued afterwards does", proxy._session_role(proxy._make_session_token("ops")) == "ops")

    # A session used to outlive the passcode it was opened with: a guest who had left kept a working session for
    # up to session_days after the owner changed the Guest passcode.
    print("\n  a passcode change ends that profile's sessions:")
    _read_was = proxy._read_options
    _set = {"guest_pin": "1234", "owner_pin": "5678"}
    proxy._read_options = lambda: dict(_set)
    held = {r: proxy._make_session_token(r) for r in proxy.AUTH_ROLES}
    signed_in = lambda: [r for r in proxy.AUTH_ROLES if proxy._session_role(held[r]) == r]
    ck("with the passcodes as they were, every profile's session holds", signed_in() == list(proxy.AUTH_ROLES), signed_in())
    _set["guest_pin"] = "4321"
    ck("the Guest passcode changed: Guest's sessions are over, Owner's and Facility Manager's are not",
       signed_in() == ["owner", "ops"], signed_in())
    ck("  ...a session opened with the new passcode holds",
       proxy._session_role(proxy._make_session_token("guest")) == "guest")
    _set["guest_pin"] = "1234"
    ck("  ...and the old passcode set again brings the old session back (it names the passcode, not the change)",
       signed_in() == list(proxy.AUTH_ROLES), signed_in())
    _set["owner_pin"] = ""
    ck("a passcode emptied ends that profile's sessions", signed_in() == ["guest", "ops"], signed_in())
    _set["owner_pin"] = "5678"
    _set["ops_pin"] = "2468"
    ck("a passcode set where there was none ends that profile's sessions", signed_in() == ["guest", "owner"], signed_in())
    ck("the passcode itself is nowhere in the cookie, nor in what is signed with it",
       not any(code in tok for code in ("1234", "5678") for tok in held.values())
       and not any(code in proxy._passcode_fingerprint(r) for code in ("1234", "5678", "2468") for r in proxy.AUTH_ROLES))
    proxy._read_options = _read_was
ck("sign-every-device-out rotates the key after bumping the epoch",
   "    epoch = _bump_session_epoch()\n    try:\n        _rotate_session_secret()" in PROXY.read_text())

# ── what a non-owner session may READ: domains, at the relay ──────────────
# get_states and subscribe_events used to stream every entity in the instance
# to a guest (persons, trackers, the alarm panel); the docstring called the
# per-entity mirror impossible, and it is — the DOMAIN line is not (2.496.208).
print("\n  reads narrowed by domain:")


def channel(asked: dict | None = None):
    """One socket's channel, on which a guest has sent the commands of `asked` ({id: command})."""
    ch = proxy.GuestChannel()
    for i, command in (asked or {}).items():
        ch.judge("guest", {"id": i, "type": command}, "")
    return ch


def relay(role: str, text: str, asked: dict | None = None):
    """What a frame from the villa's system becomes for this profile, on a socket that sent `asked`."""
    return channel(asked).relay(role, text)


states = _json.dumps({"id": 3, "type": "result", "success": True, "result": [
    {"entity_id": "light.pool", "state": "on"}, {"entity_id": "person.owner", "state": "home"},
    {"entity_id": "camera.gate", "state": "idle"}, {"entity_id": "sun.sun", "state": "above_horizon"},
    {"entity_id": "device_tracker.phone", "state": "home"}, {"entity_id": "alarm_control_panel.villa", "state": "armed"}]})
ids = lambda text: [e["entity_id"] for e in _json.loads(text)["result"]]
ck("a guest's get_states keeps the drawn domains and loses persons, trackers, alarms AND cameras",
   ids(relay("guest", states)) == ["light.pool", "sun.sun"])
ck("  ...ops (may view cameras) keeps the camera", ids(relay("ops", states)) == ["light.pool", "camera.gate", "sun.sun"])
ck("  ...the owner's frame is passed through untouched", relay("owner", states) is states)
ev = lambda eid: _json.dumps({"type": "event", "event": {"event_type": "state_changed", "data": {"entity_id": eid, "new_state": {}}}})
ck("a state_changed for a person is dropped, for a light forwarded",
   relay("guest", ev("person.owner")) is None and relay("guest", ev("light.pool")) is not None)
reg = _json.dumps({"type": "event", "event": {"event_type": "entity_registry_updated", "data": {"action": "update", "entity_id": "device_tracker.phone"}}})
ck("  ...and so is a registry event naming one", relay("guest", reg) is None)
registry = _json.dumps({"id": 4, "type": "result", "result": [{"entity_id": "person.owner", "name": "Owner"}, {"entity_id": "climate.ac", "name": "AC"}]})
_row = _json.dumps({"id": 5, "type": "result", "result": [
    {"entity_id": "climate.ac", "name": "AC", "device_id": "d1", "unique_id": "00:11:22:33", "config_entry_id": "c1"}]})
ck("an entity's registry row reaches a guest without what names its hardware; the owner's is untouched",
   _json.loads(relay("guest", _row))["result"] == [{"entity_id": "climate.ac", "name": "AC", "device_id": "d1"}]
   and relay("owner", _row) is _row)
ck("the entity registry listing is narrowed the same way", ids(relay("guest", registry)) == ["climate.ac"])
# the logbook was read for the Cockpit's Recent activity alone; removed with it (owner, 2026-10-20) — no profile but the
# owner may ask for it any more
ck("the logbook is not read by any profile but the owner (Recent activity is gone)",
   "logbook/get_events" not in proxy.ALLOWED_WS_TYPES
   and refuse("guest", "logbook/get_events") is not None and refuse("ops", "logbook/get_events") is not None)
devices = _json.dumps({"id": 6, "type": "result", "result": [{"id": "d1", "name": "Hub"}, {"id": "d2"}]})
ck("a list that names no entity, of a command the table narrows no field of (areas, floors), passes whole",
   relay("guest", devices) is devices)
ck("a frame Core did not write as JSON is dropped, not passed on trust",
   relay("guest", "not json") is None and relay("guest", "[1,2]") is None)
q = proxy._rest_query_allowed
ck("REST history: a non-owner must name entities, and only readable ones",
   not q("guest", "history/period/2026-01-01T00:00:00Z", {}) and not q("guest", "history/period/x", {"filter_entity_id": "light.a,person.b"})
   and q("guest", "history/period/x", {"filter_entity_id": "sensor.power"}) and q("owner", "history/period/x", {}))
ck("  ...and the REST relay asks it", "if not _rest_query_allowed(role, tail, request.query):" in PROXY.read_text())
table = _json.loads((ROOT / "rootfs" / "usr" / "share" / "vesta" / "ha-commands.json").read_text())
ck("readDomains comes from the shared table, and holds the drawn domains plus sun/scene/weather",
   proxy.READ_DOMAINS == frozenset(table["readDomains"]) and {"light", "sensor", "sun", "scene", "weather"} <= proxy.READ_DOMAINS
   and not {"person", "device_tracker", "alarm_control_panel", "update", "calendar"} & proxy.READ_DOMAINS)

# ── security audit, 2026-12-25 ─────────────────────────────────────────────
# K1-2 / K2-2: the allow-list named DOMAINS, so scene.apply (any device to any state) and homeassistant.toggle (any
# device named) went through for a guest. It names each domain's services now, and every call names its devices.
print("\n  a call names its service and its devices (audit K1-2 / K2-2):")
NON_OWNERS = [r for r in proxy.AUTH_ROLES if not proxy._may(r, "administer")]


def sent(role, d, sv, data=None, target=None):
    """Whether this call is let through, asked on the websocket AND on REST: the one answer, or "disagree"."""
    kw = {k: v for k, v in (("service_data", data), ("target", target)) if v is not None}
    ws = refuse(role, "call_service", domain=d, service=sv, **kw) is None
    # REST: the body is the call's data, the devices it names among it
    rest = proxy._rest_call_allowed(role, f"services/{d}/{sv}", _json.dumps({**(data or {}), **(target or {})}).encode())
    return ws if ws == rest else "disagree"


one = lambda d: {"entity_id": f"{d}.any"}
ck("a guest and the facility manager are the profiles held to the table (the owner is exempt)",
   sorted(NON_OWNERS) == ["guest", "ops"] and sent("owner", "scene", "apply", {"entities": {"siren.any": "on"}}) is True)
# every call a Guest or Facility Manager screen sends (HAServiceCalls, domainRules.flipService, BulkToggle, tvRemote,
# useSceneConfirm), each naming one device of its own domain
_app_calls = [(d, sv) for d, svs in table["serviceDomains"].items() for sv in svs]
_refused = [f"{r} {d}.{sv}" for r in NON_OWNERS for d, sv in _app_calls if sent(r, d, sv, target=one(d)) is not True]
ck(f"every service the screens send goes through, on both doors ({len(_app_calls)} services, each naming its device)",
   len(_app_calls) > 25 and not _refused, _refused)
ck("  ...the generic toggle too, aimed at a device of any domain the table names (a thermostat)",
   all(sent(r, "homeassistant", "toggle", target=one(d)) is True for r in NON_OWNERS for d in table["serviceDomains"]))
ck("  ...and several devices named at once (Turn all off)",
   all(sent(r, "light", "turn_off", target={"entity_id": ["light.a", "light.b"]}) is True for r in NON_OWNERS))
ck("a service the table does not name under its domain is refused: scene.apply and scene.create, whatever they name",
   all(sent(r, "scene", sv, data, target) is False for r in NON_OWNERS for sv in ("apply", "create", "reload", "delete")
       for data, target in (({"entities": {"light.a": "on"}}, None), ({"entities": {"light.a": "on"}}, one("scene")),
                            ({"scene_id": "x", "entities": {"light.a": "on"}}, None), (None, one("scene")))))
ck("  ...and so is any service of an allowed domain the screens never send",
   all(sent(r, d, sv, target=one(d)) is False for r in NON_OWNERS
       for d, sv in (("lock", "open"), ("media_player", "play_media"), ("cover", "toggle"), ("input_boolean", "reload"),
                     ("climate", "set_preset_mode"), ("light", "anything"))))
ck("a call that names no device is refused, and so is the word for all of them",
   all(sent(r, d, sv) is False and sent(r, d, sv, target={"entity_id": "all"}) is False
       and sent(r, d, sv, target={"entity_id": []}) is False
       for r in NON_OWNERS for d, sv in (("light", "turn_off"), ("lock", "unlock"), ("homeassistant", "toggle"),
                                         ("scene", "turn_on"))))
ck("  ...a call aimed at an area, a device, a floor or a label too, alone or beside a device",
   all(sent(r, "light", "turn_on", target={k: "x"}) is False
       and sent(r, "light", "turn_on", target={k: "x", "entity_id": "light.a"}) is False
       and sent(r, "homeassistant", "toggle", target={k: "x", "entity_id": "light.a"}) is False
       for r in NON_OWNERS for k in ("area_id", "device_id", "floor_id", "label_id")))
ck("  ...and one whose device is not ONE plain id (two in one text, capitals, a space): the villa's system would "
   "split or fold it",
   all(sent(r, "light", "turn_on", target={"entity_id": e}) is False
       for r in NON_OWNERS for e in ("light.a, siren.b", "light.a,siren.b", "Light.a", " light.a", "light.a ", "light", 7)))
ck("a call reaches only devices of its own domain: light.turn_on naming a switch is refused",
   all(sent(r, "light", "turn_on", target={"entity_id": ["light.a", "switch.b"]}) is False for r in NON_OWNERS))
ck("a REST call whose body cannot be read names no device: refused",
   all(not proxy._rest_call_allowed(r, "services/light/turn_on", b) for r in NON_OWNERS
       for b in (None, b"", b"not json", b"[1]", b'"light.a"', b'{"entity_id": "light.a"'))
   and proxy._rest_call_allowed("guest", "services/light/turn_on/", b'{"entity_id": "light.a"}'))

# ⚠️ THE SIREN NEEDS A PERSON (CLAUDE.md), and the owner's alone are a siren, an automation, a script and the alarm
# panel: no call a guest or the facility manager can send reaches one, by any of the ways the audit found or any
# service of its own.
print("\n  no non-owner call reaches a siren, an automation, a script or the alarm panel:")
OWNERS_ONLY = ["siren", "automation", "script", "alarm_control_panel"]
_reached = []
for r in NON_OWNERS:
    for d in OWNERS_ONLY:
        it = f"{d}.any"
        ways = {
            # its own services
            **{f"{d}.{sv}": sent(r, d, sv, target={"entity_id": it})
               for sv in ("turn_on", "turn_off", "toggle", "trigger", "alarm_disarm", "alarm_trigger", "alarm_arm_away")},
            # the general services, aimed at it alone or beside a light
            **{f"homeassistant.{sv} → it": sent(r, "homeassistant", sv, target={"entity_id": it})
               for sv in ("toggle", "turn_on", "turn_off")},
            "homeassistant.toggle → a light and it": sent(r, "homeassistant", "toggle", target={"entity_id": ["light.a", it]}),
            "homeassistant.toggle → it, in the data": sent(r, "homeassistant", "toggle", {"entity_id": it}),
            # a scene made on the spot
            "scene.apply": sent(r, "scene", "apply", {"entities": {it: "on"}}),
            "scene.apply (triggered)": sent(r, "scene", "apply", {"entities": {it: {"state": "triggered"}}}),
            "scene.apply beside a scene": sent(r, "scene", "apply", {"entities": {it: "off"}}, {"entity_id": "scene.any"}),
            "scene.create": sent(r, "scene", "create", {"scene_id": "x", "entities": {it: "on"}}),
            "scene.create (snapshot)": sent(r, "scene", "create", {"scene_id": "x", "snapshot_entities": [it]}),
            # an allowed service, naming it
            "scene.turn_on → it": sent(r, "scene", "turn_on", target={"entity_id": it}),
            "light.turn_on → it": sent(r, "light", "turn_on", target={"entity_id": it}),
            "switch.turn_on → a switch and it": sent(r, "switch", "turn_on", target={"entity_id": ["switch.a", it]}),
            "light.turn_on → a light, it": sent(r, "light", "turn_on", target={"entity_id": f"light.a, {it}"}),
        }
        _reached += [f"{r}: {d} by {way} ({got})" for way, got in ways.items() if got is not False]
ck(f"every way is refused on both doors ({len(NON_OWNERS)} profiles, {len(OWNERS_ONLY)} kinds of device, 20 ways each)",
   not _reached, _reached[:8])
ck("  ...because none of them is a domain of the table, and the only general service is the toggle",
   not set(OWNERS_ONLY) & set(table["serviceDomains"]) and table["homeassistantServices"] == ["toggle"]
   and table["serviceDomains"]["scene"] == ["turn_on"])
ck("  ...while the owner's own press still reaches its siren",
   sent("owner", "siren", "turn_on", target={"entity_id": "siren.any"}) is True)

# K1-7: a frame this process cannot read
print("\n  a websocket frame the server cannot read (audit K1-7):")


def unreadable(role: str, text):
    """What a frame is answered before anything reads its fields, or None (read on, or the owner's passed on)."""
    _obj, decision = proxy.GuestChannel().read(role, text)
    return decision[1]["error"]["message"] if decision and decision[0] == proxy.WS_ANSWER else None


ck("for a guest and the facility manager it is refused: not JSON, a list of commands, a bare value",
   all(unreadable(r, t) for r in NON_OWNERS
       for t in ("not json", "", '[{"type": "call_service"}]', '"call_service"', "7", "null", "﻿{}", "[" * 100_000, None)))
ck("  ...one JSON object is read on (and judged by the allow-list)",
   all(unreadable(r, '{"type": "get_states", "id": 1}') is None for r in proxy.AUTH_ROLES))
ck("  ...the owner's are passed on as before", unreadable("owner", "not json") is None)

# K2-4: what a non-owner is answered
print("\n  what a non-owner is answered, field by field (audit K2-4):")
_cfg = {"latitude": 1.5, "longitude": 2.5, "elevation": 30, "radius": 100, "location_name": "Villa Test",
        "time_zone": "Asia/Makassar", "unit_system": {"temperature": "°C"}, "currency": "EUR", "country": "XX",
        "internal_url": "http://127.0.0.1:8123", "external_url": "http://localhost/villa", "config_dir": "/config",
        "allowlist_external_dirs": ["/media"], "allowlist_external_urls": ["http://localhost/x"], "version": "2026.1.0",
        "components": ["hassio"], "state": "RUNNING"}
_cfg_frame = _json.dumps({"id": 7, "type": "result", "success": True, "result": _cfg})
_got = _json.loads(relay("guest", _cfg_frame, {7: "get_config"}))
ck("the villa's configuration: its name, clock, units and currency, and nothing else (no coordinates, no address)",
   _got["result"] == {"location_name": "Villa Test", "time_zone": "Asia/Makassar",
                      "unit_system": {"temperature": "°C"}, "currency": "EUR"} and _got["id"] == 7 and _got["success"] is True,
   _got)
ck("  ...the facility manager's too; the owner's whole",
   _json.loads(relay("ops", _cfg_frame, {7: "get_config"}))["result"] == _got["result"]
   and relay("owner", _cfg_frame, {7: "get_config"}) is _cfg_frame)
_asking = channel({7: "get_config"})
_asking.relay("guest", _cfg_frame)
ck("  ...an answer is narrowed once, under the id its command was sent with",
   _asking.asked == {} and relay("guest", _json.dumps({"id": 8, "type": "result", "success": False, "error": {"code": "x"}}),
                          {8: "get_config"}) is not None)
ck("  ...and a command whose id cannot be followed is not sent at all",
   all(refuse(r, t, id=i) is not None for r in NON_OWNERS for t in proxy.RESULT_FIELDS for i in (None, "7", 7.5, True, [7]))
   and all(refuse(r, t, id=7) is None for r in NON_OWNERS for t in proxy.RESULT_FIELDS)
   and set(proxy.RESULT_FIELDS) == {"get_config", "config/device_registry/list"})
_dev = lambda i, **kw: {"id": i, "name": f"Device {i}", "name_by_user": None, "area_id": "kitchen", "via_device_id": None,
                        "manufacturer": "Acme", "model": "P1", "model_id": "P1-EU", "serial_number": "SN-0001",
                        "sw_version": "1.2.3", "hw_version": "B", "configuration_url": "http://127.0.0.1:81/",
                        "connections": [["mac", "aa:bb:cc:00:11:22"]], "identifiers": [["hub", "0xfeed"]],
                        "config_entries": ["e1"], "primary_config_entry": "e1", "labels": [], **kw}
_devs = [_dev("d1"), _dev("d2", via_device_id="d1", connections=[["mac", "AA:BB:CC:00:11:22"]]),
         _dev("d3", manufacturer="Other", model="Q9", connections=[["mac", "aa:bb:cc:00:11:33"]], area_id=None),
         _dev("d4", manufacturer=None, model=None, connections=[])]
_out_text = relay("guest", _json.dumps({"id": 9, "type": "result", "success": True, "result": _devs}),
                  {9: "config/device_registry/list"})
_rows = {r["id"]: r for r in _json.loads(_out_text)["result"]}
ck("the device list: each device's name and room, and what it hangs under",
   [(r["name"], r["area_id"], r["via_device_id"]) for r in _rows.values()]
   == [("Device d1", "kitchen", None), ("Device d2", "kitchen", "d1"), ("Device d3", None, None), ("Device d4", "kitchen", None)])
ck("  ...no maker, model, hardware address, serial number, version or configuration page is in the answer",
   not any(w.lower() in _out_text.lower() for w in ("Acme", "P1", "Other", "Q9", "aa:bb", "SN-0001", "1.2.3", "127.0.0.1:81",
                                                     "0xfeed", "\"e1\""))   # whole, in its quotes: a scrambled mark may well end in e1 (2.496.1117)
   and all(set(r) <= {"id", "name", "name_by_user", "area_id", "via_device_id", "manufacturer", "model", "connections"}
           for r in _rows.values()), _out_text[:300])
ck("  ...yet two devices of one product still compare equal, two of different products differ, one with none has none "
   "(what the page folds a device's parts by)",
   _rows["d1"]["manufacturer"] == _rows["d2"]["manufacturer"] and _rows["d1"]["model"] == _rows["d2"]["model"]
   and _rows["d1"]["model"] != _rows["d3"]["model"] and _rows["d1"]["manufacturer"] != _rows["d3"]["manufacturer"]
   and _rows["d4"]["model"] is None and _rows["d4"]["manufacturer"] is None and _rows["d4"]["connections"] == [])
ck("  ...and two devices sharing a hardware address still share its mark, whatever the letters' case",
   _rows["d1"]["connections"] == _rows["d2"]["connections"] != _rows["d3"]["connections"]
   and _rows["d1"]["connections"][0][1] == _rows["d1"]["connections"][0][1].lower())

# K2-4: who is home is not a guest's to watch
print("\n  motion and presence sensors, for a profile whose screens show none (audit K2-4):")
ck("the profile that is shown no sensor of its own is the guest (roles.json deniedTypes)",
   "binary_sensor" in proxy.ROLE_DENIED_TYPES["guest"] and "binary_sensor" not in proxy.ROLE_DENIED_TYPES["ops"])
proxy._SENSOR_CLASSES = None
ck("before the villa's system has said each sensor's class, a guest is relayed none (fail closed); the others all",
   not proxy._read_allowed("guest", "binary_sensor.front_door") and proxy._read_allowed("ops", "binary_sensor.front_door")
   and proxy._read_allowed("guest", "sensor.power") and proxy._read_allowed("guest", "light.pool"))
ck("  ...its answer is read as {sensor: class}; an unreadable one changes nothing",
   proxy._sensor_classes_from('[["binary_sensor.a", "motion"], ["binary_sensor.b", null]]')
   == {"binary_sensor.a": "motion", "binary_sensor.b": None}
   and proxy._sensor_classes_from("not json") is None and proxy._sensor_classes_from([["a"]]) is None
   and proxy._sensor_classes_from({"a": "b"}) is None and proxy._sensor_classes_from([["a", 1]]) is None)
proxy._SENSOR_CLASSES = {"binary_sensor.front_door": "door", "binary_sensor.hall_pir": "motion",
                         "binary_sensor.villa_occupied": "occupancy", "binary_sensor.desk": "presence",
                         "binary_sensor.garden_motion": None, "binary_sensor.pump_running": None,
                         "binary_sensor.smoke": "smoke"}
_seen = lambda role: sorted(e for e in proxy._SENSOR_CLASSES if proxy._read_allowed(role, e))
ck("a guest is relayed the sensors that detect no one (a door, a pump, smoke), never one that detects someone: by its "
   "class, or with none by its name",
   _seen("guest") == ["binary_sensor.front_door", "binary_sensor.pump_running", "binary_sensor.smoke"], _seen("guest"))
ck("  ...nor a sensor the villa's system has not listed yet", not proxy._read_allowed("guest", "binary_sensor.new_one"))
ck("  ...the facility manager and the owner are relayed every one", _seen("ops") == _seen("owner") == sorted(proxy._SENSOR_CLASSES))
_st = lambda e: {"entity_id": e, "state": "on", "attributes": {}}
_frame = _json.dumps({"id": 3, "type": "result", "success": True, "result": [_st(e) for e in sorted(proxy._SENSOR_CLASSES)]})
ck("  ...in the states read at start, in each change pushed, and in the history asked",
   ids(relay("guest", _frame)) == _seen("guest")
   and relay("guest", ev("binary_sensor.hall_pir")) is None and relay("guest", ev("binary_sensor.front_door")) is not None
   and not q("guest", "history/period/x", {"filter_entity_id": "binary_sensor.villa_occupied"})
   and q("guest", "history/period/x", {"filter_entity_id": "binary_sensor.front_door"})
   and q("ops", "history/period/x", {"filter_entity_id": "binary_sensor.villa_occupied"}))
_settings = {"presenceSensor": "binary_sensor.villa_occupied", "entityMap": {
    "lock.front": {"type": "lock", "linkedEntityId": "binary_sensor.hall_pir"},
    "camera.gate": {"type": "camera", "linkedEntityId": "binary_sensor.garden_motion"},
    "binary_sensor.desk": {"type": "binary_sensor"}, "binary_sensor.bed": {"type": "sensor"}, "light.x": "junk"}}
ck("what the villa's settings give a guest to show: the empty / occupied sensor, the linked entity of a device it "
   "sees, a sensor drawn as another type; never a camera's sensor nor one drawn as a sensor of its own",
   proxy._shown_by_settings(_settings, proxy.ROLE_DENIED_TYPES["guest"])
   == {"binary_sensor.villa_occupied", "lock.front", "binary_sensor.hall_pir", "binary_sensor.bed"}
   and proxy._shown_by_settings(None, frozenset()) == frozenset() and proxy._shown_by_settings({"entityMap": []}, frozenset()) == frozenset())
proxy._SENSOR_CLASSES = None

# K1-6: one report's size, and how many wait
print("\n  a report's size (audit K1-6):")
_rb = proxy._fm_record_bytes


def _sized(record: dict, size: int) -> dict:
    """`record` with a description that makes it exactly `size` bytes as stored."""
    out = {**record, "description": ""}
    return {**out, "description": "d" * (size - _rb(out))}


_greport = lambda i: {"id": i, "status": "open", "reportedBy": "guest", "resolvedAt": None, "title": "Tap drips"}
_base = {"tickets": [{"id": "t0", "status": "open", "reportedBy": "owner"}]}
_with = lambda *ts: {"tickets": _base["tickets"] + list(ts)}
_at, _over = _sized(_greport("g1"), proxy.FM_GUEST_REPORT_MAX_BYTES), _sized(_greport("g1"), proxy.FM_GUEST_REPORT_MAX_BYTES + 1)
ck(f"a guest's report of exactly {proxy.FM_GUEST_REPORT_MAX_BYTES} bytes is accepted, one byte more refused",
   (_rb(_at), _rb(_over)) == (proxy.FM_GUEST_REPORT_MAX_BYTES, proxy.FM_GUEST_REPORT_MAX_BYTES + 1)
   and proxy._fm_guest_write_ok(_base, _with(_at)) and not proxy._fm_guest_write_ok(_base, _with(_over)))
ck("  ...and the guest is told why, in words",
   proxy._fm_guest_limit_reason(_base, _with(_over)) == "This report is too long: shorten its text and send it again."
   and proxy._fm_guest_limit_reason(_base, _with(_at)) is None)
_n = proxy.FM_GUEST_MAX_OPEN_REPORTS
_pile = lambda n: {"tickets": _base["tickets"] + [_greport(f"w{i}") for i in range(n)]
                   + [{**_greport("seen"), "status": "in_progress"}]}
_plus = lambda doc: {"tickets": doc["tickets"] + [_greport("new")]}
ck(f"with {_n - 1} guest reports waiting open one more is accepted (the {_n}th); with {_n} it is refused, and said so",
   proxy._fm_guest_write_ok(_pile(_n - 1), _plus(_pile(_n - 1))) and not proxy._fm_guest_write_ok(_pile(_n), _plus(_pile(_n)))
   and proxy._fm_guest_limit_reason(_pile(_n), _plus(_pile(_n)))
   == f"{_n} reports are already waiting to be handled: no more can be added for now.",
   proxy._fm_guest_limit_reason(_pile(_n), _plus(_pile(_n))))
_pid = lambda i: f"{i:032x}"
_most = proxy.FM_EVIDENCE_WAITING_MAX_FILES
_shot = lambda n: {**_greport("g2"), "photoIds": [_pid(i) for i in range(n)]}
_real_stored, proxy._evidence_stored = proxy._evidence_stored, lambda i, ext: True
ck(f"a guest's report with {_most} photos is accepted, with {_most + 1} refused, and said so",
   proxy._fm_guest_limit_reason(_base, _with(_shot(_most))) is None
   and proxy._fm_guest_limit_reason(_base, _with(_shot(_most + 1)))
   == f"A report holds at most {_most} photos: remove some and send it again.")
proxy._evidence_stored = lambda i, ext: i != _pid(1)
ck("  ...and a report naming a photo that was never received is refused: its later upload would wait for no report",
   proxy._fm_guest_limit_reason(_base, _with(_shot(1))) is None
   and proxy._fm_guest_limit_reason(_base, _with(_shot(2)))
   == "A photo of this report was not received: add it again, then send the report.")
proxy._evidence_stored = _real_stored
ck("  ...a report the facility manager has taken up no longer counts (the pile above holds one)",
   any(t["status"] != "open" and t["reportedBy"] == "guest" for t in _pile(_n - 1)["tickets"]))
_tick = {"id": "t9", "status": "open", "reportedBy": "owner"}
ck(f"any record of exactly {proxy.FM_RECORD_MAX_BYTES} bytes is valid, one byte more is not: for every writer",
   not proxy._fm_record_errors("tickets", _sized(_tick, proxy.FM_RECORD_MAX_BYTES))
   and proxy._fm_record_errors("tickets", _sized(_tick, proxy.FM_RECORD_MAX_BYTES + 1))
   == {f"holds too much text (more than {proxy.FM_RECORD_MAX_BYTES // 1000} kB): shorten its notes"})
_big_old = {"tickets": [_sized(_tick, proxy.FM_RECORD_MAX_BYTES + 500)]}
ck("  ...a write that makes one too large is named invalid; one already stored too large is not held against a write",
   [(n, i) for n, i, _ in proxy._fm_classify({"tickets": []}, _big_old).invalid] == [("tickets", "t9")]
   and not proxy._fm_classify(_big_old, {"tickets": [{**_big_old["tickets"][0], "status": "in_progress"}]}).invalid)

# K1-M2 / K2-6: the photos kept
print("\n  the photos kept (audit K1-M2 / K2-6):")
_photos = lambda n, start=0: [f"photo-{i:05d}" for i in range(start, start + n)]
ck(f"a record naming {proxy.FM_RECORD_MAX_FILES} photos is valid, one more is not (its steps' photos counted with its own)",
   not proxy._fm_record_errors("tickets", {**_tick, "photoIds": _photos(proxy.FM_RECORD_MAX_FILES)})
   and proxy._fm_record_errors("tickets", {**_tick, "photoIds": _photos(proxy.FM_RECORD_MAX_FILES),
                                           "updates": [{"status": "open", "photoIds": _photos(1, 90_000)}]})
   == {f"has more than {proxy.FM_RECORD_MAX_FILES} photos: remove some, or open a new one"})
with tempfile.TemporaryDirectory() as d:
    _saved_data = proxy._data
    proxy._data = lambda name="": os.path.join(d, name)
    try:
        folder = os.path.join(d, proxy.FM_EVIDENCE_NAME)
        os.makedirs(folder)

        def _file(name: str, size: int) -> str:
            path = os.path.join(folder, name)
            with open(path, "wb") as f:
                f.truncate(size)             # its size on the books; nothing written
            return path

        _file("photo-00000.jpg", proxy.FM_RECORD_MAX_FILE_BYTES - 1000)
        _file("photo-00001.jpg", 1000)
        _two = {**_tick, "photoIds": _photos(2)}
        ck(f"a record whose photos weigh exactly {proxy.FM_RECORD_MAX_FILE_BYTES} bytes together is valid",
           not proxy._fm_record_errors("tickets", _two), proxy._fm_record_errors("tickets", _two))
        _file("photo-00001.jpg", 1001)
        ck("  ...one byte more is not",
           proxy._fm_record_errors("tickets", _two)
           == {f"has photos larger than {proxy.FM_RECORD_MAX_FILE_BYTES // 1_000_000} MB together: remove some, or open a new one"})
        for name in os.listdir(folder):
            os.unlink(os.path.join(folder, name))

        refusal = proxy._evidence_refusal
        new = os.path.join(folder, "new-photo-1.jpg")
        _n = proxy.FM_EVIDENCE_WAITING_MAX_FILES
        for i in range(_n - 1):
            _file(f"waiting-{i:03d}.jpg", 10)
        for i in range(5):
            _file(f"named-{i:03d}.jpg", 10)          # a record names these: they wait for nothing
        named = {f"named-{i:03d}" for i in range(5)}
        ck(f"a guest's photo is kept while {_n - 1} wait for a report (it is the {_n}th)", refusal(new, 10, False, named) is None)
        _file(f"waiting-{_n:03d}.jpg", 10)
        ck(f"  ...with {_n} waiting it is refused, in words; the photos a record names do not count",
           refusal(new, 10, False, named) == (429, "Too many photos are waiting to be added to a report: try again later.")
           and refusal(new, 10, False, named | {f"waiting-{_n:03d}"}) is None, refusal(new, 10, False, named))
        ck("  ...the owner's, the facility manager's and the VESTA Agent's are kept all the same", refusal(new, 10, True, set()) is None)
        for name in os.listdir(folder):
            os.unlink(os.path.join(folder, name))
        _file("waiting-a.jpg", proxy.FM_EVIDENCE_WAITING_MAX_BYTES - 500)
        ck(f"a guest's photo that brings the waiting ones to exactly {proxy.FM_EVIDENCE_WAITING_MAX_BYTES} bytes is kept, "
           "one byte more refused",
           refusal(new, 500, False, set()) is None and (refusal(new, 501, False, set()) or (0,))[0] == 429)

        existing = _file("new-photo-1.jpg", 10)
        ck("a photo stored under an id is not replaced by a guest's upload of that id; those who work in the record may",
           refusal(existing, 10, False, set()) == (409, "A photo with this id is already stored: it was not replaced.")
           and refusal(existing, 10, True, set()) is None)
        for name in os.listdir(folder):
            os.unlink(os.path.join(folder, name))

        _file("all-the-rest.jpg", proxy.FM_EVIDENCE_STORE_MAX_BYTES - 3_000_000)
        full = (507, "The villa's photo storage is full: nothing more can be kept until older photos are removed.")
        ck(f"the whole folder: a photo that brings it to exactly {proxy.FM_EVIDENCE_STORE_MAX_BYTES} bytes is kept, "
           "one byte more refused, for every caller",
           refusal(new, 3_000_000, True, set()) is None and refusal(new, 3_000_001, True, set()) == full
           and refusal(new, 3_000_001, False, {"all-the-rest"}) == full, refusal(new, 3_000_001, True, set()))
        ck("  ...a photo stored again under its id (the facility manager's) weighs what it weighs now, not twice",
           refusal(os.path.join(folder, "all-the-rest.jpg"), proxy.FM_EVIDENCE_STORE_MAX_BYTES, True, set()) is None)
        os.unlink(os.path.join(folder, "all-the-rest.jpg"))
        for i in range(proxy.FM_EVIDENCE_STORE_MAX_FILES - 1):
            open(os.path.join(folder, f"kept-{i:05d}.jpg"), "wb").close()
        ck(f"  ...and it holds {proxy.FM_EVIDENCE_STORE_MAX_FILES} files: the last one is kept",
           refusal(new, 10, True, set()) is None)
        open(os.path.join(folder, "kept-one-more.html"), "wb").close()
        ck("  ...one more is refused (photos and documents counted together)", refusal(new, 10, True, set()) == full)
    finally:
        proxy._data = _saved_data

# THE FACILITY VOCABULARY IS ONE TABLE (2.496.245): fm-records.json, read by
# the proxy and by the app (tests/oracles/fm_records.mjs holds the app side).
# Driven through _fm_record_errors, not read off the source.
fm_table = _json.loads((ROOT / "rootfs" / "usr" / "share" / "vesta" / "fm-records.json").read_text())
_tk = lambda st: {"id": "t1", "status": st, "resolvedAt": "2026-01-01" if st == "resolved" else None}
_co = lambda cat: {"id": "c1", "amountIdr": 5, "category": cat}
ck("fm-records.json: every fault status it names is one the proxy accepts, and only those",
   proxy.FM_TICKET_STATUSES == tuple(fm_table["ticketStatuses"])
   and all(not proxy._fm_record_errors("tickets", _tk(st)) for st in fm_table["ticketStatuses"])
   and proxy._fm_record_errors("tickets", _tk("closed")))
ck("  ...every cost category, and only those",
   proxy.FM_COST_CATEGORIES == tuple(fm_table["costCategories"])
   and all(not proxy._fm_record_errors("costs", _co(c)) for c in fm_table["costCategories"])
   and proxy._fm_record_errors("costs", _co("other")))
ck("  ...and the proxy's own collection list (a literal, so it cannot fail open) equals the table's",
   proxy.FM_RECORD_COLLECTIONS == tuple(fm_table["collections"]))
_saved = (proxy.FM_RECORDS_TABLE, proxy.FM_TICKET_STATUSES, proxy.FM_COST_CATEGORIES)
try:
    proxy.FM_RECORDS_TABLE = {}
    proxy.FM_TICKET_STATUSES, proxy.FM_COST_CATEGORIES = proxy._fm_words("ticketStatuses"), proxy._fm_words("costCategories")
    ck("  ...an unreadable table accepts NO status or category (fails closed)",
       proxy.FM_TICKET_STATUSES == () and proxy.FM_COST_CATEGORIES == ()
       and proxy._fm_record_errors("tickets", _tk("open")) and proxy._fm_record_errors("costs", _co("minor")))
    proxy.FM_RECORDS_TABLE = {"ticketStatuses": "open", "costCategories": [1]}
    ck("  ...and so does a malformed one", proxy._fm_words("ticketStatuses") == () and proxy._fm_words("costCategories") == ())
finally:
    proxy.FM_RECORDS_TABLE, proxy.FM_TICKET_STATUSES, proxy.FM_COST_CATEGORIES = _saved

# ── The model's version is nginx's ETag (2.496.254) ──────────────────────────
# The Kiosk stamped the model's URL (?v=) from a HEAD request's ETag; the
# add-on now reports the version in /addon-config instead. It must be the SAME
# string nginx sends (ngx_http_set_etag: "<mtime hex>-<size hex>"), or every
# device's cached multi-MB model would be fetched again under a new URL.
print("\n  the model's version:")
with tempfile.TemporaryDirectory() as d:
    _saved_data = proxy._data
    proxy._data = lambda name="": os.path.join(d, name)
    try:
        os.makedirs(os.path.join(d, proxy.WWW_NAME))
        eff0 = proxy._effective_paths()
        ck("no model: no path, no versions",
           (eff0["model_path"], eff0["model_version"], eff0["rooms_version"]) == ("", "", ""))
        glb = os.path.join(d, proxy.WWW_NAME, proxy.MANAGED_PATH["glb"])
        with open(glb, "wb") as f:
            f.write(b"glTF" + b"\0" * 300)
        os.utime(glb, (1_700_000_000, 1_700_000_000))
        eff = proxy._effective_paths()
        ck("a model's version is nginx's ETag for it: mtime and size in hex",
           eff["model_version"] == f"{1_700_000_000:x}-{304:x}" == "6553f100-130")
        ck("  ...its room data, absent, has none (and is not mistaken for the model)", eff["rooms_version"] == "")
        with open(os.path.join(d, proxy.WWW_NAME, proxy._rooms_rel(proxy.MANAGED_PATH["glb"])), "w") as f:
            f.write('{"rooms": []}')
        os.utime(glb, (1_700_000_100, 1_700_000_100))
        eff2 = proxy._effective_paths()
        ck("a replaced model gets a new version; the room data its own",
           eff2["model_version"] != eff["model_version"] and eff2["rooms_version"].endswith("-d"))
    finally:
        proxy._data = _saved_data

# ── the villa's critical devices: the rule's list, read by its blueprint (owner, 2026-10-18) ──
_rule = proxy.AGENT_CONTRACT_TABLE.get("criticalDevices") or {}
ck("the agreement names the critical devices' blueprint and input", bool(_rule.get("blueprint") and _rule.get("input")))
_bp = _rule.get("blueprint", "x")
ck("every blueprint of that name counts, in a sub-folder too, and only those",
   proxy._critical_blueprints([f"{_bp}.yaml", f"vesta/{_bp}.yaml", f"{_bp}_extra.yaml"], _bp) == [f"{_bp}.yaml", f"vesta/{_bp}.yaml"])
ck("  ...with no agreement, none", proxy._critical_blueprints([f"{_bp}.yaml", ".yaml"], "") == [])
_place = proxy._critical_place({"mode": "single", "triggers": [{"to": "off"}, {"entity_id": proxy.CRITICAL_MARK}]})
ck("the input's place in the blueprint filled in is where an automation's devices are read, one id or a list",
   proxy._critical_at({"triggers": [{}, {"entity_id": "switch.example_pump"}]}, _place) == {"switch.example_pump"}
   and proxy._critical_at({"triggers": [{}, {"entity_id": ["lock.example_door", "not an id"]}]}, _place) == {"lock.example_door"})
ck("the inputs with no default are found, in a section too",
   proxy._critical_needed({"a": {"default": []}, "b": {"name": "B"}, "c": None, "s": {"input": {"d": {}, "e": {"default": None}}}}) == {"b", "c", "d"})
ck("  ...and a blueprint that does not use it has none", proxy._critical_place({"mode": "single"}) is None)

# ── the Agent's message channel is gone (2.496.445): no store, no route, no setting, no answering rule left
_routes = {r.resource.canonical for r in proxy.build_app(data_dir=tempfile.mkdtemp()).router.routes() if r.resource is not None}
ck("no route of the message channel is left (the agent's /messages and /choices, the Kiosk's /agent-messages and /agent-choices)",
   not ({"/agent/v1/messages", "/agent/v1/choices", "/agent-messages", "/agent-messages/clear", "/agent-choices"} & _routes)
   and {"/agent/v1/heartbeat", "/agent/v1/info", "/agent-status"} <= _routes)
ck("  ...nor its stores, its retention setting or its answering rule",
   not any(hasattr(proxy, n) for n in ("AGENT_MESSAGES", "AGENT_CHOICES", "_agent_unanswerable", "_agent_retention_days"))
   and "vesta_agent.message_retention_days" not in proxy.OPTIONS
   and ("vesta_agent", "message_retention_days") in proxy.REMOVED_OPTIONS
   and set(proxy.RETIRED_DATA_FILES) == {"agent-messages.json", "agent-choices.json"})

# owner, 2026-11-04: "all the responses appear stacked despite arrived after the request" — an answer rewritten (its
# buttons gone after a press, tidied at the Agent's start) took the rewrite's time and moved under later questions
_q1 = {"seq": 1, "key": "ask:1", "from": "person", "at": "2026-11-03T09:52:00+00:00", "text": "first question"}
_a1 = {"seq": 2, "key": "turn:7", "from": "vesta", "at": "2026-11-03T09:52:30+00:00", "text": "its answer", "buttons": ["x"]}
_q2 = {"seq": 3, "key": "ask:2", "from": "person", "at": "2026-11-03T09:54:00+00:00", "text": "second question"}
_rewritten = {"seq": 4, "key": "turn:7", "from": "vesta", "at": "2026-11-04T09:10:00+00:00", "text": "its answer"}
_after = proxy._turns_with([_q1, _a1, _q2], _rewritten)
_turn7 = [t for t in _after if t["key"] == "turn:7"]
ck("a VESTA turn rewritten keeps the time it was first said, so it stays under its question",
   len(_turn7) == 1 and _turn7[0]["at"] == _a1["at"] and "buttons" not in _turn7[0] and len(_after) == 3)
ck("  ...and a new turn keeps its own time",
   proxy._turns_with([_q1], _a1)[-1]["at"] == _a1["at"])

# owner, 2026-11-16: each device's render report in one Home Assistant sensor, a device named by its browser
_mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Safari/537.36"
_phone = ("Mozilla/5.0 (Linux; Android 10; K; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/157.0.0.0 "
          "Mobile Safari/537.36 Home Assistant/2026.10.1-24906 (Android 17; SM-F971B)")
ck("a Mac in Chrome and the phone's Home Assistant app are told apart, the phone by its model",
   proxy._device_label(_mac, 1680, 1050) == "macOS · Chrome · 1680x1050"
   and proxy._device_label(_phone, 476, 752) == "Android · HA app SM-F971B · 476x752")
from datetime import datetime as _dt, timezone as _tz
_now = _dt(2026, 11, 16, 12, 0, tzinfo=_tz.utc)
_devs = proxy._render_devices({"old": {"at": "2026-10-01T00:00:00+00:00"}, "mac": {"at": "2026-11-15T00:00:00+00:00"}},
                              "phone", {"v": "2.496.831", "lampsNoRoom": 55, "ua": "x", "role": "owner"}, _now)
ck("a device's report replaces its last, a device silent for two weeks is dropped, only the render fields are kept",
   set(_devs) == {"mac", "phone"} and _devs["phone"] == {"v": "2.496.831", "lampsNoRoom": 55,
                                                        "at": "2026-11-16T12:00:00+00:00"})
# owner, 2026-11-21: each device's latest load and frame timings beside its render facts
_devs = proxy._render_devices(_devs, "phone", {"visibleMs": 4210, "totalMs": 3900, "bootMs": 1200, "reloadMs": 9, "ua": "x"},
                              _now, "load")
_devs = proxy._render_devices(_devs, "phone", {"p50": 16.7, "p95": 41.2, "worst": 120.5, "fps": 60, "mode": "orbit",
                                               "drawCalls": 300}, _now, "frames")
_devs = proxy._render_devices(_devs, "phone", {"v": "2.496.866", "lampsNoRoom": 0}, _now)
ck("a device's load and frames reports sit beside its render facts, each its latest, each kept by the others",
   _devs["phone"] == {"v": "2.496.866", "lampsNoRoom": 0, "at": "2026-11-16T12:00:00+00:00",
                      "load": {"visibleMs": 4210, "totalMs": 3900, "bootMs": 1200, "at": "2026-11-16T12:00:00+00:00"},
                      "frames": {"p50": 16.7, "p95": 41.2, "worst": 120.5, "fps": 60, "mode": "orbit",
                                 "at": "2026-11-16T12:00:00+00:00"}}, _devs["phone"])
# owner, 2026-12-05: what the open villa holds in memory, per device, beside the rest
_devs = proxy._render_devices(_devs, "phone", {"texMb": 464.2, "geoGpuMb": 150.1, "geoCpuMb": 140.3, "heapMb": None,
                                               "ktris": 2131, "texImgs": 156, "texCompressed": 0, "ua": "x"}, _now, "memory")
ck("a device's memory report sits beside its load and frames, the others kept",
   _devs["phone"]["memory"] == {"texMb": 464.2, "geoGpuMb": 150.1, "geoCpuMb": 140.3, "heapMb": None, "ktris": 2131,
                                "texImgs": 156, "texCompressed": 0, "at": "2026-11-16T12:00:00+00:00"}
   and "load" in _devs["phone"] and "frames" in _devs["phone"], _devs["phone"])
# architecture review, 2026-12-14: which fields the sensor keeps is device-reports.json's `sensor`, the table the app's
# senders are typed by; the drawing memory (2026-12-05) never reached the sensor while the proxy kept its own list
_devs = proxy._render_devices(_devs, "phone", {"texMb": 464.2, "drawMb": 216.4, "drawPx": "2880x1724", "releasedMb": 21.4,
                                               "n": 9}, _now, "memory")
ck("a device's memory report keeps the drawing memory and the size drawn at, and nothing the table does not keep",
   _devs["phone"]["memory"] == {"texMb": 464.2, "drawMb": 216.4, "drawPx": "2880x1724", "releasedMb": 21.4,
                                "at": "2026-11-16T12:00:00+00:00"}, _devs["phone"]["memory"])
_table = _json.loads((Path(__file__).resolve().parent.parent / "rootfs" / "usr" / "share" / "vesta"
                      / "device-reports.json").read_text(encoding="utf-8"))
ck("the sensor keeps, for each kind, exactly the table's fields marked `sensor`",
   proxy.DEVICE_REPORTS == {k: tuple(f for f, r in v["fields"].items() if r["sensor"]) for k, v in _table["kinds"].items()}
   and proxy._device_reports({}) == {}, proxy.DEVICE_REPORTS)

print()

# owner, 2026-11-16: a 125 MB model kept "Loading the villa…" over the whole page, Settings included, and the model
# sits in /data where no file editor reaches. The remove_model switch deletes it at start and turns itself off.
import asyncio as _aio


class _FakeResp:
    def __init__(self, status, body=None):
        self.status, self._body = status, body or {}

    async def __aenter__(self):
        return self

    async def __aexit__(self, *a):
        return False

    async def json(self):
        return self._body


class _FakeSupervisor:
    def __init__(self, options):
        self.options, self.saved = options, None

    def get(self, url, **k):
        return _FakeResp(200, {"data": {"options": self.options}})

    def post(self, url, json=None, **k):
        self.saved = json["options"]
        return _FakeResp(200)


for _on in (True, False):
    with tempfile.TemporaryDirectory() as tmp:
        proxy.DATA_DIR = tmp
        os.makedirs(os.path.join(tmp, "www"))
        _names = ("villa.glb", "villa.glb.upload.json", "villa.rooms.json", "villa.rooms.json.upload.json")
        for n in _names:
            open(os.path.join(tmp, "www", n), "w").close()
        _stored = {"owner_pin": "1234", "remove_model": _on}
        _sup = _FakeSupervisor(_stored)
        proxy._read_options = lambda s=_stored: s   # earlier checks replaced the reader
        _aio.run(proxy._remove_model_if_asked(_sup))
        _left = sorted(os.listdir(os.path.join(tmp, "www")))
        if _on:
            ck("remove_model on: the model, its room data and their upload records are deleted at start", _left == [])
            ck("  ...and the switch is saved off again, every other option kept",
               _sup.saved == {"owner_pin": "1234", "remove_model": False})
        else:
            ck("remove_model off: the model stays and no option is written", _left == sorted(_names) and _sup.saved is None)


# ── Every limit a body meets, in order: nginx, then aiohttp, then the store ──
# ⚠️ owner, 2026-12-16: aiohttp's own 1 MiB default sat unseen under the Facility record's 4 MB, and every write past
# 1.05 MB was refused for hours. A body under a store's cap must reach the store (its own answer, not a bare 413 from
# a layer in front), so each layer in front lets through the store's cap plus its envelope. Every nginx door that leads
# to this process is read from nginx.conf, so a new door is checked without being listed here.
_nginx = (ROOT / "rootfs" / "etc" / "nginx" / "nginx.conf").read_text()
_UNIT = {"": 1, "k": 1024, "m": 1024 * 1024}


def _doors() -> dict[str, int]:
    """Every nginx location proxied to this process, with the body it lets through (nginx's default 1m when unset)."""
    out = {}
    for m in re.finditer(r"^\s*location\s+([^{\n]+?)\s*\{([^}]*)\}", _nginx, re.M):
        if "127.0.0.1:8100" not in m.group(2):
            continue
        cap = re.search(r"client_max_body_size\s+(\d+)([km]?);", m.group(2))
        out[m.group(1).strip()] = int(cap.group(1)) * _UNIT[cap.group(2)] if cap else _UNIT["m"]
    return out


_DOORS = _doors()
#: doors whose body the proxy reads in chunks, never whole: aiohttp's body cap does not apply to them
_STREAMED = {"= /model-upload", "= /model-views", "/fm-evidence"}
ck("nginx's doors to this process are read from nginx.conf", len(_DOORS) > 20 and "/agent/v1/" in _DOORS, sorted(_DOORS))
for _loc, _edge in sorted(_DOORS.items()):
    if _loc not in _STREAMED:
        ck(f"aiohttp's body cap lets through everything nginx does at {_loc}", proxy.JSON_BODY_MAX_BYTES >= _edge,
           (_edge, proxy.JSON_BODY_MAX_BYTES))

_WAV = int(proxy.VOICE["seconds"]) * int(proxy.VOICE["rate"]) * 2 + 44       # the longest spoken question, 16-bit mono
_ENVELOPE = 100_000   # {"data": …, "rev": …} and JSON escaping beyond the stored form: 10 % of the cap, at least this
for _loc, _cap in (("= /device-config", proxy.DEVICE_CONFIG.max_bytes),
                   ("= /fm-data", proxy.FM_DATA.max_bytes),
                   ("/agent/v1/", max(proxy.FM_DATA.max_bytes, proxy.FM_EVIDENCE_MAX_BYTES, proxy.FM_DOCUMENT_MAX_BYTES,
                                      int(proxy.VOICE["answerBytes"]))),
                   ("/fm-evidence", proxy.FM_EVIDENCE_MAX_BYTES),
                   ("= /kiosk-rooms", proxy.KIOSK_ROOMS.max_bytes),
                   ("= /model-views", proxy.VIEW_MAX_BYTES),
                   ("= /vesta-ask", _WAV)):
    ck(f"nginx {_loc} lets through its own limit ({_cap} bytes) and its envelope",
       _DOORS.get(_loc, 0) >= _cap + max(_ENVELOPE, _cap // 10), _DOORS.get(_loc))

_agent_door = re.search(r"location\s+/agent/v1/\s*\{([^}]*)\}", _nginx).group(1)
_read = re.search(r"proxy_read_timeout\s+(\d+)s;", _agent_door)
ck("nginx waits on the Agent's door longer than the Agent's own longest timeout (600s): the Agent's answers first",
   bool(_read) and int(_read.group(1)) > 600, _read and _read.group(1))


# ══ Over HTTP: the doors, the lockout buckets, the store's lock ══════════════
# Served by `build_app(data_dir=<a temp dir>)`, the function main() serves, from
# a FRESH copy of the module: the checks above replace some of its functions.
# These replaced searches of the source text (architecture review, owner
# approved 2026-11-20): a gate moved, renamed or called from somewhere else
# fooled them, a request does not.
from aiohttp.test_utils import TestClient, TestServer  # noqa: E402
import json as _hjson  # noqa: E402
import threading  # noqa: E402

_hspec = importlib.util.spec_from_file_location("vk_proxy_http", PROXY)
http = importlib.util.module_from_spec(_hspec)
_hspec.loader.exec_module(http)
TOKEN = "agent-token-for-tests-0123456789"

# Who each route answers: the contract, written here rather than read from the
# proxy's table, so a door changed there turns this red. "public": anyone;
# "probe": nginx's /model/ check, whose answer is the verdict itself; "model":
# a session or public_model_access; "session": any profile; "session:<cap>":
# the profiles holding it; "agent:<cap>": the VESTA Agent's token.
_visit = "session:" + str(http.VISIT_PRESS.get("capability") or "administer")
DOORS = {
    ("GET", "/healthz"): "public", ("GET", "/auth/roles"): "public", ("GET", "/auth/session"): "public",
    ("POST", "/auth/verify"): "public", ("POST", "/auth/logout"): "public", ("GET", "/auth/check"): "probe",
    ("GET", "/addon-config"): "model",
    ("POST", "/model-upload"): "session:manageModel", ("POST", "/model-views"): "session:manageModel",
    ("GET", "/device-config"): "session", ("PUT", "/device-config"): "session:editConfig",
    ("GET", "/fm-data"): "session", ("PUT", "/fm-data"): "session:reportFault",
    ("POST", "/fm-evidence"): "session:reportFault", ("GET", "/fm-evidence/{id}"): "session:manageFacility",
    ("GET", "/fm-document/{id}"): "session:manageFacility",
    ("POST", "/telemetry"): "session", ("GET", "/telemetry"): "session:administer",
    ("POST", "/auth/elevate"): "session", ("POST", "/auth/logout-all"): "session:administer",
    ("GET", "/core/websocket"): "session", ("*", "/core/api/{path}"): "session",
    ("GET", "/critical-devices"): "session", ("GET", "/agent-status"): "session:viewAgent",
    ("PUT", "/kiosk-rooms"): "session:viewAgent", ("GET", "/record-sizes"): "session:manageFacility",
    ("GET", "/announcements"): "session", ("GET", "/announcement-photo/{id}"): "session",
    ("GET", "/camera-marks"): "session:viewCameras", ("GET", "/camera-mark/{camera}/{name}"): "session:viewCameras",
    ("GET", "/vesta-messages"): "session", ("POST", "/announcement-press"): "session",
    ("POST", "/visit-press"): _visit, ("POST", "/message-erase"): "session",
    ("POST", "/vesta-ask"): "session", ("GET", "/vesta-conversation"): "session",
    ("GET", "/vesta-speech/{name}"): "session", ("POST", "/vesta-press"): "session",
    ("GET", "/agent/v1/info"): "agent:agentRead", ("GET", "/agent/v1/villa-model"): "agent:agentRead",
    ("GET", "/agent/v1/fm-data"): "agent:agentRead", ("PUT", "/agent/v1/fm-data"): "agent:agentWrite",
    ("POST", "/agent/v1/fm-evidence"): "agent:agentWrite", ("POST", "/agent/v1/fm-document"): "agent:agentWrite",
    ("POST", "/agent/v1/vesta-message"): "agent:agentWrite", ("GET", "/agent/v1/inbox"): "agent:agentRead",
    ("GET", "/agent/v1/voice/{name}"): "agent:agentRead", ("POST", "/agent/v1/conversation-turn"): "agent:agentWrite",
    ("POST", "/agent/v1/speech"): "agent:agentWrite", ("POST", "/agent/v1/heartbeat"): "agent:agentPresence",
    ("GET", "/agent/public-origin"): "agent:agentRead",
}


def _forget_failures() -> None:
    """A wrong or missing secret charges the lockout; each check starts clean."""
    http.SIGN_IN = http.SignInLimiter(on_lock=http._lock_started)


async def _over_http() -> None:
    data = Path(tempfile.mkdtemp(prefix="vk-rules-"))
    (data / "www").mkdir()
    options = {"owner_pin": "1234", "guest_pin": "2345", "ops_pin": "3456", "superadmin_pin": "123456",
               "agent_enabled": True, "vesta_agent": {"token": TOKEN}}
    (data / "options.json").write_text(_hjson.dumps(options))
    http.SUPERVISOR = "127.0.0.1:9"            # no Supervisor: the start-up's reads fail fast, as they may
    app = http.build_app(data_dir=str(data))
    client = TestClient(TestServer(app))
    await client.start_server()

    def cookie(role: str) -> dict:
        return {"Cookie": f"{http.SESSION_COOKIE}={http._make_session_token(role)}"}

    async def ask(method: str, path: str, headers: dict, body=b"{}"):
        _forget_failures()
        r = await client.request("GET" if method == "*" else method, re.sub(r"\{[^}]*\}", "x", path),
                                 headers=headers, data=body)
        text = await r.text()
        try:
            return r.status, _hjson.loads(text)
        except ValueError:
            return r.status, text

    print("\n  every door, over HTTP:")
    served = {(r.method, r.resource.canonical) for r in app.router.routes() if r.method != "HEAD"}
    ck(f"the {len(served)} routes served are exactly the ones whose door is named here",
       served == set(DOORS) and len(served) > 40)
    for extra in sorted(served - set(DOORS)):
        print(f"          served but not named here: {extra}")
    for gone in sorted(set(DOORS) - served):
        print(f"          named here but not served: {gone}")

    gated = {k: d for k, d in DOORS.items() if d not in ("public", "probe")}
    open_doors = []
    for (method, path), _door in gated.items():
        status, body = await ask(method, path, {})
        if (status, body) != (401, {"error": "unauthorized"}):
            open_doors.append(f"{method} {path} -> {status}")
    ck(f"all {len(gated)} gated routes answer 401 to a request with no session and no token", not open_doors)
    for o in open_doors:
        print(f"          {o}")

    answered = [(m, p, (await ask(m, p, {}))[0]) for (m, p), d in DOORS.items() if d == "public"]
    ck("the public ones answer without a session (health, roles, session, sign-in, sign-out)",
       len(answered) == 5 and all(s not in (401, 403) for _, _, s in answered), answered)
    status, _ = await ask("GET", "/auth/check", {})
    status_in, _ = await ask("GET", "/auth/check", cookie("guest"))
    ck("  ...and nginx's /model/ probe says 401 without a session, 200 with one", (status, status_in) == (401, 200))

    beyond = wrong = 0
    for role in http.AUTH_ROLES:
        for (method, path), door in DOORS.items():
            cap = door.split(":", 1)[1] if door.startswith("session:") else None
            if cap is None or http._may(role, cap):
                continue
            beyond += 1
            status, body = await ask(method, path, cookie(role))
            if status != 403 or not (isinstance(body, dict) and body.get("error")):
                wrong += 1
                print(f"          {role} {method} {path} -> {status} {body}")
    ck(f"every route outside a profile's rights answers 403 with its reason ({beyond} cases)",
       beyond > 10 and wrong == 0)
    status, body = await ask("PUT", "/device-config", cookie("guest"))
    ck("  ...the shared settings say who may edit them", (status, body) == (
        403, {"error": "Only the owner profile may edit device configuration."}))

    agent_routes = [k for k, d in DOORS.items() if d.startswith("agent:")]
    by_cookie = [(m, p) for m, p in agent_routes if (await ask(m, p, cookie("owner")))[0] != 401]
    by_ingress = [(m, p) for m, p in agent_routes if (await ask(m, p, {"X-VK-Ingress": "1"}))[0] != 401]
    ck("the Agent's routes refuse an owner's cookie and the villa's sidebar alike (401)",
       not by_cookie and not by_ingress, by_cookie + by_ingress)
    bearer = {"Authorization": f"Bearer {TOKEN}"}
    by_token = [(m, p) for (m, p), d in DOORS.items() if d.startswith("session")
                and (await ask(m, p, bearer))[0] != 401]
    ck("  ...and the Agent's token opens no profile's route (401)", not by_token, by_token)
    status, _ = await ask("GET", "/agent/v1/info", bearer)
    ck("  ...while it opens its own", status == 200, status)
    status, body = await ask("PUT", "/fm-data", {**cookie("owner"), "Sec-Fetch-Site": "cross-site"})
    ck("a write the browser calls cross-site is refused at the door, signed in or not",
       (status, body) == (403, {"error": "cross-site request refused"}))
    (data / "options.json").write_text(_hjson.dumps({**options, "public_model_access": True}))
    status, _ = await ask("GET", "/addon-config", {})
    ck("public_model_access opens the model's paths to anyone", status == 200, status)
    (data / "options.json").write_text(_hjson.dumps({**options, "agent_enabled": False}))
    status, _ = await ask("GET", "/agent/v1/info", bearer)
    ck("the Agent's routes are not there (404) while it is not connected", status == 404, status)
    (data / "options.json").write_text(_hjson.dumps(options))

    print("\n  the villa pictures:")
    owner = cookie("owner")
    webp = b"RIFF\x10\0\0\0WEBPVP8 " + b"\0" * 64
    views = data / "www" / "views"
    status, _ = await ask("POST", "/model-views?name=f1-day.webp", owner, webp)
    ck("a picture is stored under views/, where /model/ serves it", status == 200 and (views / "f1-day.webp").read_bytes() == webp, status)
    refused = {name: (await ask("POST", f"/model-views?name={name}", owner, webp))[0]
               for name in ("villa.glb", "f3-day.webp", "../villa.glb", "..%2Fvilla.glb", "", "views/f1-day.webp")}
    ck("  ...only by one of its five names: any other, or a path out of views/, is refused (400)",
       set(refused.values()) == {400} and not (data / "www" / "villa.glb").exists(), refused)
    wrong = [(await ask("POST", "/model-views?name=f1-night.webp", owner, b"glTF" + b"\0" * 64))[0],
             (await ask("POST", "/model-views?name=manifest.json", owner, webp))[0],
             (await ask("POST", "/model-views?name=f1-night.webp", owner, b"{}"))[0]]
    ck("  ...and a body that is not what its name says (a model as a picture, a picture as the manifest) too",
       wrong == [400, 400, 400] and not (views / "f1-night.webp").exists(), wrong)
    status, _ = await ask("POST", "/model-views?name=f2-day.webp", owner, b"RIFF\0\0\0\0WEBP" + b"\0" * (http.VIEW_MAX_BYTES))
    ck("  ...as is one over the size cap (413)", status == 413 and not (views / "f2-day.webp").exists(), status)
    _, before = await ask("GET", "/addon-config", owner, None)
    status, _ = await ask("POST", "/model-views?name=manifest.json", owner, b'{"v": 1}')
    _, after = await ask("GET", "/addon-config", owner, None)
    ck("the add-on reports the pictures' version: none before the manifest, its version after",
       status == 200 and before.get("views_version") == "" and after.get("views_version", "").endswith("-8"),
       (before.get("views_version"), after.get("views_version")))
    status, _ = await ask("POST", "/model-upload?kind=rooms", owner, b'{"rooms": []}')
    _, gone = await ask("GET", "/addon-config", owner, None)
    ck("  ...and a new room-data upload removes the pictures made from the old one",
       status == 200 and gone.get("views_version") == "" and not any(views.iterdir()), status)

    print("\n  a passcode changed in the add-on's settings, over HTTP:")
    guest, ops = cookie("guest"), cookie("ops")
    before = [(await ask("GET", "/auth/check", c))[0] for c in (guest, ops)]
    (data / "options.json").write_text(_hjson.dumps({**options, "guest_pin": "9876"}))
    after = [(await ask("GET", "/auth/check", c))[0] for c in (guest, ops)]
    _, said = await ask("GET", "/auth/session", guest)
    ck("a device signed in as Guest is asked for the passcode again (401, no profile), the Facility Manager's is not",
       (before, after, said) == ([200, 200], [401, 200], {"role": None}), (before, after, said))
    r = await client.post("/auth/verify", json={"role": "guest", "pin": "9876"})
    fresh = {"Cookie": f"{http.SESSION_COOKIE}={r.cookies[http.SESSION_COOKIE].value}"}
    ck("  ...and the new passcode signs it in again", (await ask("GET", "/auth/check", fresh))[0] == 200)
    (data / "options.json").write_text(_hjson.dumps(options))

    print("\n  guessing a passcode, over HTTP:")
    _forget_failures()

    async def sign_in(pin: str, headers: dict | None = None, role: str = "guest") -> int:
        r = await client.post("/auth/verify", json={"role": role, "pin": pin}, headers=headers or {})
        return r.status

    wrong = [await sign_in("0000", {"X-Forwarded-For": f"10.1.1.{n}"}) for n in range(http.AUTH_MAX_FAILURES + 1)]
    ck("a caller writing a new X-Forwarded-For at each try is still one device: five wrong tries, then it waits (429)",
       wrong == [200] * http.AUTH_MAX_FAILURES + [429], wrong)
    _forget_failures()
    seen_before = len((await (await client.get("/announcements", headers=cookie("owner"))).json())["announcements"])
    signed_in = cookie("guest")
    for n in range(http.AUTH_GLOBAL_MAX_FAILURES - 1):
        await sign_in("0000", {"X-VK-Peer": f"10.2.{n // 200}.{n % 200 + 1}"})
    ck(f"{http.AUTH_GLOBAL_MAX_FAILURES - 1} wrong Guest passcodes from many addresses: the right one still signs in",
       await sign_in("2345", {"X-VK-Peer": "10.3.0.1"}) == 200)
    await sign_in("0000", {"X-VK-Peer": "10.3.0.2"})
    r = await client.post("/auth/verify", json={"role": "guest", "pin": "2345"}, headers={"X-VK-Peer": "10.3.0.3"})
    body = await r.json()
    ck(f"the {http.AUTH_GLOBAL_MAX_FAILURES}th locks the Guest profile: the right passcode is refused too, with the wait",
       r.status == 429 and 0 < body.get("retryAfter", 0) <= http.AUTH_GLOBAL_LOCK_SECONDS + 1, (r.status, body))
    ck("  ...a device already signed in as Guest keeps working",
       (await client.get("/auth/check", headers=signed_in)).status == 200)
    ck("  ...the Owner profile is not locked", await sign_in("1234", {"X-VK-Peer": "10.3.0.3"}, role="owner") == 200)
    ck("  ...and the villa's sidebar still signs in as Guest",
       await sign_in("2345", {"X-VK-Peer": "10.3.0.4", "X-VK-Ingress": "1"}) == 200)
    for n in range(3):
        await sign_in("0000", {"X-VK-Peer": f"10.4.0.{n + 1}"})
    await asyncio.sleep(0.2)
    notices = [a for a in (await (await client.get("/announcements", headers=cookie("owner"))).json())["announcements"]]
    told = [a for a in notices if a.get("key") == "sign-in-lock:guest"]
    events = [e for e in (await (await client.get("/telemetry", headers=cookie("owner"))).json())["events"]
              if e.get("kind") == "lock"]
    ck("the lock is told ONCE, whatever is tried during it: one notice in VESTA's Inbox, one line in the diagnostics",
       len(notices) == seen_before + 1 and len(told) == 1 and len(events) == 1
       and events[0].get("bucket") == "guest" and events[0].get("seconds") == http.AUTH_GLOBAL_LOCK_SECONDS,
       (len(notices), told, events))
    ck("  ...in the announcements' layout, with the profile's name and the wait as a person reads it",
       bool(told) and told[0]["message"].startswith("<b>Guest profile locked for 24h. Too many wrong passcodes.</b>")
       and "Restarting VESTA ends the lock." in told[0]["message"] and "Home Assistant" not in told[0]["message"]
       and " \u2014 " not in told[0]["message"], told)
    async def notices_of(headers: dict) -> list:
        got = (await (await client.get("/announcements", headers=headers)).json())
        return [x["seq"] for x in got["announcements"] if x.get("key") == "sign-in-lock:guest"], got["kept"]

    theirs = {who: await notices_of(h) for who, h in (("owner", cookie("owner")), ("guest", cookie("guest")),
                                                      ("ops", cookie("ops")), ("sidebar", {"X-VK-Ingress": "1"}))}
    lock_seq = told[0]["seq"] if told else None
    ck("  ...to the Owner alone (and the villa's sidebar): a Guest's and a Facility Manager's Inbox are not given it, "
       "nor its number among the kept ones",
       all(theirs[w][0] == [lock_seq] and lock_seq in theirs[w][1] for w in ("owner", "sidebar"))
       and all(theirs[w][0] == [] and lock_seq not in theirs[w][1] for w in ("guest", "ops")), theirs)
    ck("  ...a duration is joined", [http._joined_duration(n) for n in (30, 900, 5400, 86400)] == ["30s", "15min", "1h 30min", "24h"])
    ck("  ...the Agent's door, where the right token is never refused, has no notice to show", http._lock_notice(http.AGENT, 900) is None)
    await http.ANNOUNCED.add(lambda seq: {"seq": seq, "at": _dt.now(_tz.utc).isoformat(), "message": "<b>Doorbell</b>",
                                          "key": "ring-for-all"}, http._announcements_with)
    everyone = [[x.get("key") for x in (await (await client.get("/announcements", headers=cookie(r))).json())["announcements"]]
                for r in http.AUTH_ROLES]
    ck("  ...while a villa announcement, which names no profile, is still read by every profile",
       all("ring-for-all" in keys for keys in everyone), everyone)
    _forget_failures()

    print("\n  which bucket a wrong secret charges:")

    async def charged(method: str, path: str, headers: dict, body: dict) -> set:
        _forget_failures()
        await client.request(method, path, headers=headers, data=_hjson.dumps(body))
        return {bucket for bucket, _ip in http.SIGN_IN.callers}

    ck("a wrong passcode charges that profile's bucket",
       await charged("POST", "/auth/verify", {}, {"role": "guest", "pin": "0000"}) == {"guest"})
    ck("a wrong superadmin code, entered by an owner, charges the superadmin bucket and not the owner's",
       await charged("POST", "/auth/elevate", cookie("owner"), {"pin": "000000"}) == {http.SUPERADMIN})
    _forget_failures()
    for i in range(http.AUTH_GLOBAL_MAX_FAILURES):
        http.SIGN_IN.wrong(http.SUPERADMIN, f"198.51.100.{i}")
    locked = [(await client.post("/auth/elevate", headers=h, data=_hjson.dumps({"pin": "000000"}))).status
              for h in (cookie("owner"), {"X-VK-Ingress": "1"})]
    ck("a locked Superadmin code refuses a signed-in Owner (429), and the villa's sidebar is still asked its code (401)",
       locked == [429, 401], locked)
    _forget_failures()
    ck("a wrong Agent token charges the Agent's own bucket",
       await charged("GET", "/agent/v1/info", {"Authorization": "Bearer wrong"}, {}) == {http.AGENT})

    print("\n  a store change, off the event loop and inside its lock:")
    loop_thread = threading.current_thread()
    seen = {"read": set(), "write": set(), "after": set()}
    real_read, real_write = http.JsonStore.read_status, http._write_json_store

    def read_status(self):
        if self.name == "lock-test.json":      # this check's own store: a notice of the lock above still reads another
            seen["read"].add(threading.current_thread() is loop_thread)
        return real_read(self)

    def write(path, payload):
        if str(path).endswith("lock-test.json"):
            seen["write"].add(threading.current_thread() is loop_thread)
        return real_write(path, payload)

    http.JsonStore.read_status, http._write_json_store = read_status, write
    try:
        store = http.JsonStore("lock-test.json", [], 100_000)
        await asyncio.gather(*(store.update(lambda doc, i=i: doc + [i],
                                            lambda _s, _n: seen["after"].add(threading.current_thread() is loop_thread))
                               for i in range(20)))
        on_loop = {k: set(v) for k, v in seen.items()}       # before the check's own read, made here on the loop
        ck("twenty changes at once: all twenty land (one lock, no change lost)", sorted(store.read()) == list(range(20)))
        ck("  ...each read, write and after-step ran on a worker thread, never the event loop",
           on_loop == {"read": {False}, "write": {False}, "after": {False}}, on_loop)
        _forget_failures()
        replies = await asyncio.gather(*(client.post("/telemetry", headers=cookie("guest"), json={"kind": "t", "n": i})
                                         for i in range(20)))
        status, body = await ask("GET", "/telemetry", cookie("owner"), None)
        ck("  ...and twenty telemetry events posted at once are all in the ring",
           all(r.status == 200 for r in replies)
           and sorted(e.get("n") for e in body.get("events", []) if e.get("kind") == "t") == list(range(20)))
    finally:
        http.JsonStore.read_status, http._write_json_store = real_read, real_write
    await client.close()


asyncio.run(_over_http())


async def _each_ask_on_its_own() -> None:
    """The two things asked of the villa's system in the background: the first ask failing used to skip the second,
    the sensor classes, which decide what a Guest is refused."""
    from aiohttp import ClientSession, web as _web
    print("\n  what is asked of the villa's system in the background:")
    asks: list = []

    async def template(request):
        asks.append((await request.json()).get("template"))
        if asks[-1] == http.LIGHT_SCENES_TEMPLATE:
            request.transport.close()                 # the villa's system hangs up on the first ask
            return _web.Response()
        return _web.json_response([["binary_sensor.example_door", "door"]])
    fake = _web.Application()
    fake.router.add_post("/core/api/template", template)
    server = TestServer(fake)
    await server.start_server()
    was = http.SUPERVISOR, http._SENSOR_CLASSES, http._LIGHT_SCENE_SELECTS
    http.SUPERVISOR, http._SENSOR_CLASSES = f"{server.host}:{server.port}", None
    try:
        async with ClientSession() as session:
            task = asyncio.create_task(http._learn_light_scenes(session))
            for _ in range(100):
                if len(asks) >= 2 and http._SENSOR_CLASSES is not None:
                    break
                await asyncio.sleep(0.05)
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        ck("the light scenes' ask failing does not stop the sensor classes being asked and learned",
           asks == [http.LIGHT_SCENES_TEMPLATE, http.SENSOR_CLASSES_TEMPLATE]
           and http._SENSOR_CLASSES == {"binary_sensor.example_door": "door"}, (len(asks), http._SENSOR_CLASSES))
        ck("  ...and the failed ask keeps its last answer", http._LIGHT_SCENE_SELECTS == was[2])
    finally:
        http.SUPERVISOR, http._SENSOR_CLASSES, http._LIGHT_SCENE_SELECTS = was
        await server.close()


asyncio.run(_each_ask_on_its_own())


print("✅ the proxy's pure rules hold" if FAIL == 0
      else "❌ A PROXY RULE IS BROKEN")
sys.exit(1 if FAIL else 0)
