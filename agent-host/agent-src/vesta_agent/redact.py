"""Secrets out of anything the agent shows, keeps or hands to the model: one scrubber.

⚠️ ONE SCRUBBER (architecture review 5, 2026-10-07). runner.py had its own, which replaced only the known secrets:
the tool inputs kept for the Costs tab missed a token by its shape (a Home Assistant JWT, a bot token, a
"password=" pair) that tools.scrub caught. Every caller now uses this one.
"""
from __future__ import annotations

import re

_SECRET_PATTERNS = [
    re.compile(r"mcp_[A-Za-z0-9_-]{8,}"),
    re.compile(r"sk-ant-[A-Za-z0-9_-]{10,}"),
    re.compile(r"\b\d{8,10}:[A-Za-z0-9_-]{30,}\b"),                 # a Telegram bot token
    re.compile(r"\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{5,}"),  # a JWT (Home Assistant tokens)
    re.compile(r"(?i)bearer\s+[A-Za-z0-9._~+/=-]{12,}"),
]
_SECRET_KV = re.compile(r"(?i)(\\?\"?(?:access_token|refresh_token|token|api_key|apikey|password|passwd|secret|webhook_id|client_secret)\\?\"?\s*[:=]\s*\\?\"?)([^\"\\,}&\s]{4,})")


# ⚠️ A DOOR OR ALARM CODE IS A SECRET TOO (security audit, 2026-12-25, A2-6): an automation's settings or a lock's
# attributes can hold one under `code` or `pin`, and the AI read and could repeat it. Only a value holding a digit: the
# villa system's own error words ("code": "ENTITY_NOT_FOUND") stay.
# ⚠️ BY THE KEY'S SHAPE, NOT A LIST OF KEYS (review of 2026-12-25): the list missed "disarm_code", "code_slot_3" and
# "codes": ["4821"]. A code's key is `code`, `pin`, `pincode`, `passcode` or `usercode`, alone or ending a name
# ("disarm_code", "guest_pin"), one or several ("codes", "user_codes"), or a name starting `code_` or `pin_`
# ("code_slot_3"); its value one word, or a list of them. Codes written inside free text (a template) are not looked for.
_CODE_KEY = r"(?:(?:[a-z0-9]+_)*(?:code|pin|pincode|passcode|usercode)s?|(?:code|pin)_[a-z0-9_]+)"
#: The keys of that shape that hold no secret, here and nowhere else: what the villa's system and its devices call a
#: "code" that is a kind, a place or a setting.
NOT_A_CODE = frozenset({
    "error_code", "status_code", "response_code", "result_code", "return_code", "exit_code", "reason_code", "http_code",
    "zip_code", "postal_code", "post_code", "country_code", "area_code", "state_code", "region_code", "language_code",
    "currency_code", "color_code", "colour_code", "model_code", "product_code", "key_code",
    "fault_code", "event_code",
    "code_format", "code_arm_required", "code_slot", "code_length", "gpio_pin"})
_CODE_KV = re.compile(r"(?i)(?P<head>(?<![A-Za-z0-9_])\\?\"?(?P<key>" + _CODE_KEY + r")\\?\"?\s*[:=]\s*)"
                      r"(?:\[(?P<list>[^\[\]{}]*)\]|(?P<quote>\\?\"?)(?=[^\"\\,}&\s]*\d)(?P<value>[^\"\\,}&\s]{3,}))")
# one item of a list of codes: a quoted one whole (it may hold a space: "Guest 123"), or a bare word
_CODE_IN_LIST = re.compile(r"(?P<q>\\?\")(?P<quoted>[^\"\\]*)(?P=q)|(?P<bare>[^\"\\,\s]+)")


def not_a_code(key: str) -> bool:
    """A key of a code's shape that holds no secret: one of NOT_A_CODE, alone, several ("error_codes") or ending a
    longer name ("last_error_code", "http_status_code")."""
    key = key.lower()
    one = key[:-1] if key.endswith("s") and key not in NOT_A_CODE else key
    return any(k == n or k.endswith("_" + n) for k in (key, one) for n in NOT_A_CODE)


def _item_masked(v: re.Match, quote: str) -> str:
    word = v.group("quoted") if v.group("q") else v.group("bare")
    if len(word) < 3 or not any(c.isdigit() for c in word):
        return v.group(0)
    return v.group("q") + "[redacted]" + v.group("q") if v.group("q") else quote + "[redacted]" + quote


def scrub(text: str, extra: list[str] | None = None) -> str:
    """Remove secrets from anything the model is about to read."""
    if not text:
        return text
    for sec in extra or []:
        if sec and len(sec) >= 8:
            text = text.replace(sec, "[redacted]")
    for p in _SECRET_PATTERNS:
        text = p.sub("[redacted]", text)
    text = _SECRET_KV.sub(lambda m: m.group(1) + "[redacted]", text)
    return _CODE_KV.sub(_masked, text)


def _masked(m: re.Match) -> str:
    """A code's value masked, the text still reading as it did: a bare number of a JSON record (`"code": 1234`) becomes
    a quoted word, so the record still parses and the filters after this one can read it. A list of codes: each."""
    if not_a_code(m.group("key")):
        return m.group(0)
    head = m.group("head")
    # the quotes a bare number is given: the record's own (escaped inside a record kept as text), none in plain text
    quote = '\\"' if '\\"' in head else '"' if '"' in head else ""
    if m.group("list") is not None:
        return head + "[" + _CODE_IN_LIST.sub(lambda v: _item_masked(v, quote), m.group("list")) + "]"
    return head + (m.group("quote") + "[redacted]" if m.group("quote") else quote + "[redacted]" + quote)
