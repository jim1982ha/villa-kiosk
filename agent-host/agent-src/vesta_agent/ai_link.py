"""Whether the AI can answer now: ONE memory, fed by every run of the AI and by a look each minute.

⚠️ TWELVE PLACES, TWO READINGS, ONE FEED (architecture review, 2026-12-05). Ask VESTA's button (ask_health.py) read
Anthropic's errors its own way (a 402 or a 529 counted as "answers", an empty key as "refused"); only chats and reports
told it how a run ended, while the alert photo pick and the translations, the only AI work of a night, told nobody, so
credit running out at 02:00 showed nowhere until a chat failed; and no credit was taken away by a chat that worked
only, so after a top-up the button kept saying "cannot answer" for up to a day, while it put people off asking.

Now:
  ran(problem)  every run of the AI, whoever started it, from inside runner.run (no caller can go round it): a run
                that worked takes any lasting problem away; a lasting one (api_errors.LASTING) is kept.
  look()        blocking, each minute from ask_health: no key at all is NO_KEY without asking; otherwise Anthropic's
                list of models is read with the key (no token spent), its answer read by api_errors.classify, the one
                reading of an Anthropic answer. That list answers with no credit too, so while the problem is no credit
                a one-token question is asked instead, every CREDIT_PROBE_S: refused without credit, it costs nothing;
                the first that works costs a few millionths of a dollar and takes the problem away.
  problem       the lasting problem now, or None.
Who says it: the Kiosk's button (ask_health) and the owner on Telegram (ai_outage.AiOutage), both from `problem`.
"""
from __future__ import annotations

import json
import logging
import os
import time
import urllib.error
import urllib.request
from typing import Callable

from .api_errors import CREDIT, LASTING, NO_KEY, OFFLINE, classify

log = logging.getLogger("vesta")

#: How often Anthropic is asked again while it answers (seconds), and while it has no credit.
PROBE_OK_S = 30 * 60
CREDIT_PROBE_S = 5 * 60


def _base() -> str:
    # the same address the AI program uses (runner.KEEP_ENV keeps ANTHROPIC_BASE_URL for it)
    return (os.environ.get("ANTHROPIC_BASE_URL") or "https://api.anthropic.com").rstrip("/")


def _ask(key: str, path: str, body: dict | None = None, timeout: float = 10) -> tuple[int, str]:
    """(status, the answer's text) of one request to Anthropic with `key`; OSError when it is not reached. Never logs
    the key or the answer."""
    req = urllib.request.Request(_base() + path, data=json.dumps(body).encode() if body is not None else None,
                                 headers={"x-api-key": key, "anthropic-version": "2023-06-01",
                                          "content-type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:  # noqa: S310 — Anthropic's own address
            return r.status, r.read(200_000).decode("utf-8", "replace")
    except urllib.error.HTTPError as e:
        return e.code, e.read(4000).decode("utf-8", "replace") if e.fp else ""


def probe(key: str, seen: Callable[[int], None] | None = None) -> str | None:
    """Anthropic's list of models, read with `key`: a lasting problem (KEY, OFFLINE), or None (it answers; a busy or
    rate-limited minute is not an outage). No token spent. `seen`: told the answer's HTTP status."""
    try:
        status, text = _ask(key, "/v1/models")
    except OSError:
        return OFFLINE
    if seen is not None:
        seen(status)
    if status == 200:
        return None
    found = classify(status=status, text=text)
    return found if found in LASTING else None


def probe_credit(key: str) -> str | None:
    """A one-token question to the smallest model the list names: None when it is answered (credit is back), else
    the lasting problem (CREDIT while still refused)."""
    try:
        status, text = _ask(key, "/v1/models?limit=100")
        if status != 200:
            found = classify(status=status, text=text)
            return found if found in LASTING else CREDIT
        ids = [str(m.get("id") or "") for m in (json.loads(text).get("data") or [])]
        model = next((i for i in ids if "haiku" in i), ids[0] if ids else "")
        if not model:
            return CREDIT
        status, text = _ask(key, "/v1/messages", {"model": model, "max_tokens": 1,
                                                  "messages": [{"role": "user", "content": "."}]})
    except OSError:
        return OFFLINE
    except ValueError:
        return CREDIT
    if status == 200:
        return None
    found = classify(status=status, text=text)
    return found if found in LASTING else CREDIT


class AiLink:
    def __init__(self, key: str, *, probe_ai: Callable[[str], str | None] | None = None,
                 probe_paid: Callable[[str], str | None] = probe_credit, clock: Callable[[], float] = time.monotonic):
        self.key, self.probe_paid, self.clock = key, probe_paid, clock
        self.probe_ai = probe_ai or (lambda k: probe(k, self._seen))
        # the HTTP status of Anthropic's last answer to a look: what a refused run's record says (runner.key_refused)
        self.status: int | None = None
        self.problem: str | None = NO_KEY if not key else None
        self._asked: float | None = None       # when Anthropic was last asked by a look

    def _seen(self, status: int) -> None:
        self.status = status

    def ran(self, problem: str | None) -> None:
        """A run of the AI ended: on `problem`, or well (None). Anything else (busy, too long) changes nothing."""
        if not self.key:
            self.problem = NO_KEY
        elif problem is None:
            if self.problem:
                log.info("The AI answers again (it was: %s)", self.problem)
            self.problem, self._asked = None, self.clock()
        elif problem in LASTING:
            self.problem = problem

    def look(self) -> str | None:
        """Anthropic asked again when it is due (blocking): the lasting problem now."""
        if not self.key:
            self.problem = NO_KEY
            return self.problem
        since = None if self._asked is None else self.clock() - self._asked
        if self.problem == CREDIT:
            if since is None or since >= CREDIT_PROBE_S:
                self._asked = self.clock()
                self.problem = self.probe_paid(self.key)
        elif self.problem is not None or since is None or since >= PROBE_OK_S:
            self._asked = self.clock()
            self.problem = self.probe_ai(self.key)
        return self.problem
