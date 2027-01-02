#!/usr/bin/env python3
"""Token-injecting Supervisor proxy for the VESTA add-on.

The browser makes same-origin, *token-less* requests to this service — whether
the kiosk is opened through the HA sidebar (Ingress) OR directly on the add-on's
own hostname (e.g. via a Cloudflare Tunnel to the exposed port). We add the
add-on's SUPERVISOR_TOKEN server-side and forward to the Supervisor's Home
Assistant Core proxy, so no Home Assistant long-lived token is ever needed and
the powerful Supervisor token never reaches the browser.

  REST : /core/api/...    -> http://supervisor/core/api/...    (+ Bearer header)
  WS   : /core/websocket  -> ws://supervisor/core/websocket    (+ Bearer header,
         and the in-band `{"type":"auth"}` message's access_token is rewritten to
         the Supervisor token, since the HA websocket authenticates in-band).

It also serves local helper routes (no Supervisor token involved):
  GET  /addon-config  -> the non-sensitive model paths for the frontend.
  POST /model-upload?kind=glb|rooms -> writes the body to the central model file
       (GLB) or its room-data sidecar (.rooms.json) under the add-on's own
       persistent /data volume (atomic overwrite), so the kiosk can be re-skinned
       from its own Settings UI instead of SSH/Samba.
  POST /model-views?name=<file> -> stores one of the villa pictures (a .webp, or
       their manifest.json) under views/, next to the model (villaPictures.ts).
  GET  /auth/roles    -> which kiosk profiles require a passcode (booleans only).
  POST /auth/verify   -> server-side profile passcode check. The configured PINs
       (guest_pin/owner_pin/ops_pin add-on options) never leave this process:
       the frontend submits {role, pin} and gets back only an ok/locked verdict.
       Comparison is constant-time; repeated failures rate-limit the role. On
       success it SETS a signed session cookie (see below).
  GET  /auth/check    -> nginx auth_request backend: 200 when the caller holds a
       valid session (or arrives via Ingress), 401 otherwise. Gates /model/.

Access control (why this proxy authenticates at all):
  The Supervisor token this process injects grants full Home Assistant API
  access. Under Ingress that's safe because HA has already authenticated the
  user and nginx only accepts the Ingress gateway. But the add-on's port is now
  ALSO exposed directly (for Cloudflare/LAN access without the HA UI), so an
  unauthenticated request reaching /core/ would otherwise get that full access.
  Therefore every sensitive endpoint (/core/*, /model/*, /model-upload,
  /addon-config) requires a valid session:
    * Ingress-sourced requests are trusted (HA already authed them) — nginx
      tags them with `X-VK-Ingress: 1` based on the real gateway source IP,
      a header the client cannot forge because nginx overwrites it. Treated
      as owner-equivalent (see _role_for()) since reaching an add-on's
      Ingress panel already implies HA admin.
    * Direct requests must carry a `vk_session` cookie, an HMAC-signed token
      minted by /auth/verify once the profile passcode checks out. So the
      client-side profile gate is now backed by a real server-side session:
      no cookie -> no HA access, no floor-plan download.
    * EXCEPTION — /model/* and /addon-config only, and only when the add-on
      option `public_model_access` is enabled (default off): these become
      reachable with no session at all. This exists so the kiosk app can
      start decoding the (multi-second) GLB while the user is still on the
      profile-select/PIN screen instead of only after login — see
      _model_authorized() / _public_model_access(). /core/* (Home Assistant
      control) and the PINs are NEVER affected by this option.

  A valid session used to be the WHOLE story: any authenticated role (guest
  included) could reach the raw /core/websocket or /core/api/* bridge and,
  from a browser devtools console, call ANY Home Assistant service in ANY
  domain — automations, scripts, alarm_control_panel, config, arbitrary
  template rendering, homeassistant.restart/stop — none of which the guest/
  ops profiles in src/auth/permissions.ts are meant to reach. That matrix
  only ever filtered what the 3D view RENDERS; it was never enforced at the
  point a service call actually leaves the browser, because until this add-on's
  port was exposed directly, Ingress-only access meant the caller already had
  full HA admin access via the main HA UI anyway — the kiosk's own RBAC was UX,
  not a security boundary. Now that a `guest`/`ops` session can be established
  over the open internet via a 4-digit PIN, that gap is a real privilege
  escalation. _service_call_allowed() closes the dangerous part of it: for any
  non-owner role, call_service (WS) and /core/api/services/<domain>/<service>
  (REST) are restricted to the small, fixed set of domains the kiosk's own UI
  ever calls (see src/ha/HAServiceCalls.ts) — light/climate/lock/cover/fan/
  switch/media_player, plus homeassistant.toggle. Anything else reaching this
  proxy from a non-owner session is either a bug or someone driving the raw
  API from devtools, and is rejected before it reaches Core.
  What a non-owner session can READ is narrowed by DOMAIN (2.496.208):
  get_states, state_changed events, the entity registry and
  REST history are filtered to ha-commands.json's `readDomains` — the
  domains the kiosk draws or scans — by _read_allowed / GuestChannel.relay /
  _rest_query_allowed. A person, a tracker, an alarm panel or a calendar
  never leaves this process for a guest or ops session, and camera states
  go only to a profile that may view cameras. The kiosk's finer
  category/type filtering (permissions.ts, per mapped entity) is NOT
  mirrored here: the effective category depends on the live device_class and
  the mapping the browser holds, and the guest surfaces scan whole domains
  (power sensors, the weather station), so a per-entity mirror would either
  duplicate that rule or break those surfaces. Domain is the line this
  process can hold on its own. Two things are narrowed further (security
  audit, 2026-12-25): a sensor that detects someone, for a profile denied
  the sensor type (_read_allowed), and the answers that name no entity
  (the device list, the system's configuration), relayed field by field
  (ha-commands.json `results`, _narrow_result).

Security notes:
  * Request smuggling (aiohttp CVE-2025-53643) affects only aiohttp's *pure
    Python* HTTP parser; the wheel installed from `proxy-requirements.txt` ships
    the compiled (llhttp) C extension, so that path is not in use. Raise the
    pin there (with its hashes) to stay patched.
  * `rest_handler` strips the client's `Transfer-Encoding`/`Content-Length`
    (see HOP_BY_HOP) and lets aiohttp re-frame the forwarded body, so a client
    cannot desync nginx and Core via conflicting framing headers.
  * This service binds to loopback only and is never directly reachable; nginx
    is the only thing in front of it.
"""
import asyncio
import base64
import hashlib
import hmac
import ipaddress
import json
import math
import os
import re
import secrets
import tempfile
import time
from collections import defaultdict
from contextlib import asynccontextmanager
from datetime import datetime, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from aiohttp import ClientError, ClientSession, ClientTimeout, WSMsgType, web

SUPERVISOR = "supervisor"
TOKEN = os.environ.get("SUPERVISOR_TOKEN", "")
AUTH = {"Authorization": f"Bearer {TOKEN}"}

# The full set of options config.yaml's schema currently recognises. Kept
# separate from the schema itself so this can compare against it — see
# _cleanup_stale_options below. (model_path was dropped when central models
# moved into the add-on's own /data volume; leaving it here would make the
# self-heal below wrongly preserve a now-unknown key.)
# Options that USED to exist and no longer do. The self-heal strips exactly
# these and nothing else.
#
# This was an ALLOWLIST — "keep the keys this build knows, drop the rest" — and
# that is backwards for a component shipped inside a Docker image. config.yaml
# and translations/ come from the REPOSITORY and update the moment the add-on
# repo refreshes; this Python comes from the IMAGE and only updates when a new
# image is pulled. So between those two moments the UI offers an option that
# the running code has never heard of, and the self-heal helpfully deletes it
# on every start — the operator toggles it, restarts, and finds it off again,
# with no error anywhere. That is exactly what happened to
# `public_model_access`, which lived in config.yaml for many releases without
# ever being listed here.
#
# A denylist cannot do that. Its failure mode is a stale key lingering until
# someone names it here, which is a log warning; the allowlist's failure mode
# was silently discarding a setting the operator had deliberately chosen.
#: Each a PATH (a nested option is under its group): the agent's message retention left with its messages (2.496.445),
#: in both places it was ever stored; how long maintenance records are kept became a VESTA setting (2.496.454,
#: _evidence_retention_days) — a value stored here is not carried over: the setting starts at its default; a device's
#: wait after wrong passcodes is no setting any more (AUTH_ROUND_SECONDS, owner 2026-12-25).
REMOVED_OPTIONS = {("sh3d_path",), ("model_path",),
                   ("agent_message_retention_days",), ("vesta_agent", "message_retention_days"),
                   ("evidence_retention_days",), ("pin_lockout_minutes",)}

# The add-on's OWN persistent volume (Supervisor gives every add-on /data and
# preserves it across restarts/updates). Central model files live here now —
# NOT in the HA config's www folder — so the add-on no longer needs write
# access to /config and nothing sensitive is exposed on HA's unauthenticated
# /local/ static route. nginx serves it at /model/<path> (session-gated); the
# upload handler below writes into it.
#: ⚠️ EVERY PATH THIS PROCESS PERSISTS IS RESOLVED AGAINST THIS, AT CALL TIME.
#: The Supervisor mounts the add-on's volume at /data; `build_app(data_dir=…)`
#: points the whole process somewhere else in one move (the tests' temp
#: directory). Paths used to be captured as "/data/…" constants when the module
#: loaded, in two binding styles, so a test had to rewrite the SOURCE TEXT to
#: keep off the real volume. Below, only NAMES inside it are declared.
DATA_DIR = "/data"


def _data(*names: str) -> str:
    """A path inside the data directory, resolved now."""
    return os.path.join(DATA_DIR, *names)


WWW_NAME = "www"
# The single managed location an uploaded model lands at. addon_config_handler
# reports it as the effective path once the file exists, so an uploaded model
# lights up for every client with no Supervisor API call or add-on restart.
MANAGED_PATH = {"glb": "villa.glb"}

# ── Session auth ─────────────────────────────────────────────────────────────
SESSION_COOKIE = "vk_session"
SESSION_EPOCH_NAME = "session-epoch"
SESSION_SECRET_NAME = ".session_secret"
# How long a kiosk stays "logged in" — the DEFAULT; see _session_ttl(), which
# an operator can override through the add-on's session_days option.
_session_secret_cache: bytes | None = None


def _session_secret() -> bytes:
    """The per-install HMAC key for session tokens, persisted in /data so it
    survives restarts (existing sessions stay valid across an add-on update).
    Created once, 0600, on first use."""
    global _session_secret_cache
    if _session_secret_cache is not None:
        return _session_secret_cache
    try:
        with open(_data(SESSION_SECRET_NAME), "rb") as f:
            existing = f.read().strip()
        if len(existing) >= 32:
            _session_secret_cache = existing
            return existing
    except OSError:
        pass
    fresh = secrets.token_hex(32).encode()
    try:
        # atomic_write, like every other write under /data: a torn secret is
        # not a corrupt file you notice, it is a file shorter than 32 bytes,
        # which the reader above silently rejects and this function then
        # REPLACES — logging every session out with no error anywhere.
        atomic_write(_data(SESSION_SECRET_NAME), lambda out: out.write(fresh), mode=0o600)
    except OSError as err:  # /data unwritable is fatal-ish, but degrade to
        # a process-lifetime secret rather than crashing (sessions then reset
        # on restart, which just means re-entering the PIN).
        print(f"[supervisor-proxy] could not persist session secret: {err}", flush=True)
    _session_secret_cache = fresh
    return fresh


def _rotate_session_secret() -> None:
    """A NEW signing key: every token ever issued stops verifying, whoever holds
    it. Sign-every-device-out used to bump only the epoch, which invalidates
    tokens but leaves the key itself standing — so a copy of /data taken
    before the sign-out could still mint valid sessions afterwards (2.496.207).
    Raises OSError when /data cannot be written; the caller decides."""
    global _session_secret_cache
    fresh = secrets.token_hex(32).encode()
    atomic_write(_data(SESSION_SECRET_NAME), lambda out: out.write(fresh), mode=0o600)
    _session_secret_cache = fresh


#: (mtime_ns, epoch) — see `_session_epoch`. Invalidated by the file changing,
#: which `_bump_session_epoch`'s atomic replace always does.
_EPOCH_CACHE = None


def _session_epoch() -> int:
    """Monotonic counter mixed into every session signature.

    Sessions are stateless signed tokens with a 30-day life, which is right for
    a kiosk that should not re-prompt daily — but it also meant a token that
    leaked (a browser left open, a shoulder-surfed PIN) stayed valid for a
    month with no way to invalidate it short of destroying the signing key.
    Bumping this epoch invalidates every outstanding session at once while
    KEEPING the signing key, so /auth/logout-all is a supported operation
    rather than a filesystem intervention.

    ⚠️ CACHED ON THE FILE'S OWN mtime. This is read on every signature
    computation — twice per authorised request, since `_authorized` and
    `_role_for` each resolve the session separately — and now once per
    re-validated websocket frame as well. Keying the cache on `st_mtime_ns`
    keeps the property the docstring above promises (a bump takes effect at
    once, with no restart) while making the common case a stat instead of an
    open-read-parse.
    """
    global _EPOCH_CACHE
    try:
        stamp = os.stat(_data(SESSION_EPOCH_NAME)).st_mtime_ns
    except OSError:
        return 0
    cached = _EPOCH_CACHE
    if cached is not None and cached[0] == stamp:
        return cached[1]
    try:
        with open(_data(SESSION_EPOCH_NAME), "r", encoding="utf-8") as f:
            value = int(f.read().strip() or "0")
    except (OSError, ValueError):
        return 0
    _EPOCH_CACHE = (stamp, value)
    return value


def _bump_session_epoch() -> int:
    nxt = _session_epoch() + 1
    try:
        # A torn epoch reads back as 0 (the int() falls over and _session_epoch
        # returns 0), which silently re-validates every token logout-all was
        # called to kill. Atomic or not at all.
        atomic_write(_data(SESSION_EPOCH_NAME), lambda out: out.write(str(nxt)),
                     binary=False, mode=0o600)
    except OSError as err:
        print(f"[supervisor-proxy] could not persist session epoch: {err}", flush=True)
    return nxt


def _passcode_fingerprint(role: str) -> str:
    """A keyed hash of the profile's passcode as it is set NOW, mixed into every
    signature of that profile: changing, setting or emptying a profile's
    passcode ends every session of that profile, on every device, and leaves
    the other profiles' sessions alone. A session used to outlive the passcode
    it was opened with, for up to session_days (a guest who had left kept the
    doors). Never the passcode itself: only this hash enters the signed text,
    and the cookie carries the signature alone. Read fresh, like every option:
    a new passcode needs no restart to end the old sessions."""
    return hmac.new(_session_secret(), f"passcode.{role}.{_configured_pin(role)}".encode(),
                    hashlib.sha256).hexdigest()


def _sign_session(role: str, exp: int) -> str:
    return hmac.new(
        _session_secret(),
        f"{role}.{exp}.{_session_epoch()}.{_passcode_fingerprint(role)}".encode(),
        hashlib.sha256,
    ).hexdigest()


def _make_session_token(role: str) -> str:
    exp = int(time.time()) + _session_ttl()
    return f"{role}.{exp}.{_sign_session(role, exp)}"


def _session_role(token: str | None) -> str | None:
    """The role a session token proves, or None if malformed/expired/forged."""
    if not token:
        return None
    try:
        role, exp_s, sig = token.split(".")
        exp = int(exp_s)
    except (ValueError, AttributeError):
        return None
    if role not in AUTH_ROLES or exp < int(time.time()):
        return None
    if not hmac.compare_digest(sig, _sign_session(role, exp)):
        return None
    return role


def _is_ingress(request: web.Request) -> bool:
    """True when nginx tagged this as coming from the HA Ingress gateway. nginx
    sets X-VK-Ingress from the real source IP and overwrites any client-supplied
    value, so this cannot be forged from the outside."""
    return request.headers.get("X-VK-Ingress") == "1"


def _authorized(request: web.Request) -> bool:
    """Whether the caller may reach a sensitive endpoint: trusted via Ingress,
    or carrying a valid session cookie."""
    if _is_ingress(request):
        return True
    return _session_role(request.cookies.get(SESSION_COOKIE)) is not None


def _role_for(request: web.Request) -> str:
    """The caller's role, for authorization decisions beyond "is there any
    valid session at all" (see _authorized above). Ingress already means HA
    authenticated this browser as an admin (module docstring's Access control
    section) — treat it as owner-equivalent. A direct-path caller's role
    comes from its signed session cookie, which is always valid here in
    practice (callers only reach this after _authorized() passed) — the
    "guest" fallback is defense in depth for a should-never-happen None,
    failing toward the LEAST privileged role rather than trusting one."""
    if _is_ingress(request):
        return "owner"
    return _session_role(request.cookies.get(SESSION_COOKIE)) or "guest"


def _load_vesta_table(name: str, refusal: str) -> dict:
    """One of the add-on's own JSON tables (/usr/share/vesta/<name>, or the
    repo's rootfs copy beside this file when run from a checkout).

    FAIL CLOSED, for every table: unreadable or unparsable returns {} — which
    grants nothing — and says what is refused because of it. Written out four
    times (roles, ha-commands, fm-records, agent-contract) until 2.496.263."""
    here = os.path.dirname(os.path.abspath(__file__))
    for path in ("/usr/share/vesta/" + name,
                 os.path.join(here, "..", "share", "vesta", name)):
        try:
            with open(path, encoding="utf-8") as f:
                return json.load(f)
        except (OSError, ValueError):
            continue
    print(f"[proxy] {name} unreadable: {refusal}", flush=True)
    return {}


# ── WHAT EACH ROLE MAY DO — ONE TABLE, READ HERE AND BY THE APP ──────────
# Every authorization decision below asks `_may(role, capability)`; none names
# a role. The rights themselves live in /usr/share/vesta/roles.json
# (rootfs/usr/share/vesta/ in the repo), which src/auth/permissions.ts imports
# too — the ha-commands.json precedent. They used to be written twice, here and
# in the app, kept equal by a test that scraped the TypeScript as text.
#
# Two names are derived or proxy-only:
#   viewCameras — held exactly when "camera" is not among a profile's
#                 deniedTypes, so what the app hides and what the proxy refuses
#                 cannot disagree.
#   administer  — exempt from the websocket/REST allowlists and the service
#                 confinement, may revoke every session and read telemetry.
#
# ⚠️ THE VESTA AGENT IS NOT A PROFILE (docs/agent-integration/PLAN.md A3). Its
# row is roles.json's "agent": it never appears on the profile picker, never
# holds a cookie, and is not in AUTH_ROLES — it reaches only /agent/v1/*, by
# bearer token (_agent_refuse), and _authorized() never looks at its token.
#
# FAIL CLOSED: an unreadable table grants nothing to anyone.
def _load_roles() -> dict:
    return _load_vesta_table("roles.json", "every profile refused")


def _role_capabilities(table: dict) -> dict:
    """roles.json → {role: frozenset of capabilities}, viewCameras derived."""
    out = {}
    for role, row in (table.get("profiles") or {}).items():
        caps = set(row.get("capabilities") or ())
        if "camera" not in (row.get("deniedTypes") or ()):
            caps.add("viewCameras")
        out[role] = frozenset(caps)
    out["agent"] = frozenset((table.get("agent") or {}).get("capabilities") or ())
    return out


ROLES_TABLE = _load_roles()
ROLE_CAPABILITIES = _role_capabilities(ROLES_TABLE)
# The Guest profile's display name — what the app stamps on a guest's own report (roles.json `profiles.guest.label`,
# src/auth/roles.ts ROLE_LABELS), read from the one table (architecture review, 2026-10-19: it was the literal "Guest"
# here and in tests/proxy-rules.py). FAIL CLOSED: no table, no name — only an unsigned raising step passes.
GUEST_LABEL = ((ROLES_TABLE.get("profiles") or {}).get("guest") or {}).get("label")


def _may(role: str, capability: str) -> bool:
    """Whether this role holds this capability. An unknown role holds none."""
    return capability in ROLE_CAPABILITIES.get(role, frozenset())


# ── WHAT THE KIOSK SENDS HOME ASSISTANT: ONE TABLE, READ HERE AND BY THE APP ─
# /usr/share/vesta/ha-commands.json (rootfs/usr/share/vesta/ in the repo) lists
# every websocket type, camera command, service domain and homeassistant.*
# service the kiosk's own UI sends. This file used to keep its own copy "in
# sync" by a comment, and it drifted: the Energy window's `energy/info` (added
# client-side in 2.496.105), scene.turn_on and input_boolean.toggle were all
# refused for every non-owner profile while the app offered them (round 10,
# 2.496.151). tests/oracles/ha_commands.mjs now fails when the app sends
# something the table does not list.
#
# FAIL CLOSED: an unreadable table allows nothing beyond the owner's
# exemption — never everything.
def _load_ha_commands() -> dict:
    return _load_vesta_table("ha-commands.json", "non-owner Home Assistant access refused")


HA_COMMANDS = _load_ha_commands()
# Anything outside these reaching call_service/services/* from a non-owner
# session did not come from a kiosk button.
# ⚠️ EACH DOMAIN WITH ITS SERVICES, NEVER THE DOMAIN ALONE (security audit K1-2, 2026-12-25): `scene` in a list of
# domains let a guest send scene.apply, which sets any device to any state (an alarm panel, an automation).
# FAIL CLOSED: a table that is not {domain: [services]} allows no service at all.
_SERVICES = HA_COMMANDS.get("serviceDomains") if isinstance(HA_COMMANDS.get("serviceDomains"), dict) else {}
ALLOWED_SERVICES = {str(d): frozenset(str(x) for x in v) for d, v in _SERVICES.items() if isinstance(v, list)}
ALLOWED_SERVICE_DOMAINS = frozenset(ALLOWED_SERVICES)
# homeassistant.* also holds system-level services (restart, stop,
# reload_core_config, set_location, ...) — only the generic toggle.
ALLOWED_HOMEASSISTANT_SERVICES = frozenset(HA_COMMANDS.get("homeassistantServices", ()))


# A light's scene choice (ha-commands.json `sceneSelect`): the one select a non-owner reads and calls a service on.
# FAIL CLOSED: an unreadable rule matches nothing.
_SCENE = HA_COMMANDS.get("sceneSelect") if isinstance(HA_COMMANDS.get("sceneSelect"), dict) else {}
SCENE_SELECT_DOMAIN = str(_SCENE.get("domain") or "")
try:
    SCENE_SELECT_RE = re.compile(str(_SCENE["objectId"])) if _SCENE.get("objectId") else None
except re.error:
    SCENE_SELECT_RE = None
SCENE_SELECT_SERVICES = frozenset(_SCENE.get("services") or ())


# ⚠️ ...AND ON A LIGHT'S DEVICE (architecture review #5, 2026-10-20): the name alone let any select called "…_scene"
# through, a boiler's or a camera's too; the screen offers only one on a light's device (panelRules.sceneSelectOf).
# Core says which selects sit on a device with a light (one template, every LIGHT_SCENES_REFRESH_S); until it has
# answered, none does — FAIL CLOSED.
_LIGHT_SCENE_SELECTS: frozenset[str] = frozenset()
LIGHT_SCENES_REFRESH_S = 300
LIGHT_SCENES_TEMPLATE = (
    "{% set ns = namespace(out=[]) %}{% for s in states.select %}{% set d = device_id(s.entity_id) %}"
    "{% if d and device_entities(d) | select('match', 'light\\.') | list | count > 0 %}"
    "{% set ns.out = ns.out + [s.entity_id] %}{% endif %}{% endfor %}{{ ns.out | tojson }}"
)


def _scene_named(entity_id: str) -> bool:
    """Whether this entity is NAMED as a scene choice (ha-commands.json `sceneSelect`)."""
    domain, _, obj = str(entity_id).partition(".")
    return bool(SCENE_SELECT_RE and SCENE_SELECT_DOMAIN and domain == SCENE_SELECT_DOMAIN and obj
                and SCENE_SELECT_RE.fullmatch(obj))


def _scene_select(entity_id: str) -> bool:
    """Whether this entity is a light's scene choice: so named, and on a device that has a light."""
    return _scene_named(entity_id) and str(entity_id) in _LIGHT_SCENE_SELECTS


def _light_scenes_from(answer: object) -> frozenset[str] | None:
    """The scene choices in Core's answer to LIGHT_SCENES_TEMPLATE (a list of select ids), or None when it is not one
    — an unreadable answer keeps the last good set rather than opening or closing anything on its say-so."""
    if isinstance(answer, str):
        try:
            answer = json.loads(answer)
        except ValueError:
            return None
    if not isinstance(answer, list) or not all(isinstance(e, str) for e in answer):
        return None
    return frozenset(e for e in answer if _scene_named(e))


def _keep_light_scenes(found: frozenset) -> None:
    global _LIGHT_SCENE_SELECTS
    _LIGHT_SCENE_SELECTS = found


def _keep_sensor_classes(classes: dict) -> None:
    global _SENSOR_CLASSES
    _SENSOR_CLASSES = classes


async def _ask_template(session: ClientSession, name: str, template: str, parse, keep) -> None:
    """One ask of Core's template door, ON ITS OWN: `keep` gets what `parse` reads in the answer; a failed or
    unreadable one keeps the last answer and stops no other ask."""
    try:
        async with session.post(f"http://{SUPERVISOR}/core/api/template", headers=AUTH,
                                json={"template": template},
                                timeout=ClientTimeout(total=20)) as resp:
            if resp.status == 200 and (answer := parse(await resp.text())) is not None:
                keep(answer)
    except (ClientError, OSError, asyncio.TimeoutError, ValueError) as e:
        print(f"[supervisor-proxy] {name}: {type(e).__name__}", flush=True)


def _until_round(period_s: float, now: float | None = None) -> float:
    """Seconds from `now` (time.time()) to the next round time of a look that repeats every `period_s` seconds: 09:40,
    09:45… for one every 5 minutes, whenever VESTA started. ⚠️ A LOOK THAT REPEATS WAITS THIS, NOT ITS PERIOD (owner,
    2026-12-25: "always at the top of the 5 min period, despite the starting time… more predictable for debugging",
    for every period; the VESTA Agent's checks follow the same rule). Counted from the clock's own zero, which is a
    round quarter of an hour in every time zone."""
    if period_s <= 0:
        return 0.0
    now = time.time() if now is None else now
    return period_s - now % period_s


async def _learn_light_scenes(session: ClientSession) -> None:
    """Ask Core which scene choices sit on a light's device and what each sensor measures, every
    LIGHT_SCENES_REFRESH_S. Best-effort: a failed ask keeps the last answer (none before the first), and the sensor
    classes, which decide what a Guest is refused, are asked whether or not the first ask failed."""
    while True:
        for name, template, parse, keep in (
            ("light scenes", LIGHT_SCENES_TEMPLATE, _light_scenes_from, _keep_light_scenes),
            ("sensor classes", SENSOR_CLASSES_TEMPLATE, _sensor_classes_from, _keep_sensor_classes),
        ):
            await _ask_template(session, name, template, parse, keep)
        await asyncio.sleep(_until_round(LIGHT_SCENES_REFRESH_S))


#: One entity, as this process is willing to judge it: `<domain>.<object>` in plain characters. Anything else (the
#: word for every entity, capitals, a comma: the villa's system splits "a.b, c.d" into two) is not judged, so refused.
_CALL_ENTITY_RE = re.compile(r"^[a-z0-9_]+\.[a-z0-9_]+$")


def _call_targets(obj: dict) -> list[str] | None:
    """The entity ids a call_service frame names (its target and its service_data), or None when it names none or
    aims at an area, a device, a floor or a label — a target this process cannot judge entity by entity. None too
    when it names anything that is not one plain entity id (_CALL_ENTITY_RE)."""
    ids: list[str] = []
    for part in (obj.get("target"), obj.get("service_data")):
        if part is None:
            continue
        if not isinstance(part, dict):
            return None
        if any(k in part for k in ("area_id", "device_id", "floor_id", "label_id")):
            return None
        e = part.get("entity_id")
        if e is None:
            continue
        for x in (e if isinstance(e, list) else [e]):
            if not isinstance(x, str) or not _CALL_ENTITY_RE.fullmatch(x):
                return None
            ids.append(x)
    return ids or None


def _rest_call_targets(body: bytes | None) -> list[str] | None:
    """The same answer for the REST twin (POST services/<domain>/<service>), whose body is the call's data: the
    entities it names, or None for a body that names none or cannot be read."""
    try:
        data = json.loads(body) if body else None
    except (ValueError, RecursionError):
        return None
    return _call_targets({"service_data": data, "target": data.get("target")}) if isinstance(data, dict) else None


# The entity domains a non-owner session may read — see the docstring's
# "What a non-owner session can READ". FAIL CLOSED like the rest of the table.
READ_DOMAINS = frozenset(HA_COMMANDS.get("readDomains", ()))
# Read only by a profile that may view cameras: a camera, and a picture (an `image.` entity, shown as a camera).
_CAMERA_DOMAINS = frozenset({"camera", "image"})

# ⚠️ WHO IS HOME IS NOT A GUEST'S TO WATCH (security audit K2-4, 2026-12-25). The page shows a profile denied the
# sensor type no motion and no presence detector (permissions.profileView: no toast, no beam, no "Latest movement"),
# yet every such sensor's state and history were relayed to it. A sensor that DETECTS someone (ha-commands.json
# `detection`, the page's own rule) now reaches such a profile only when the villa's settings give it one to show:
# a device drawn as a type the profile may see, the linked entity of one, or the villa's empty / occupied sensor.
# Each sensor's class comes from the villa's system (one template, every LIGHT_SCENES_REFRESH_S); until it has
# answered, and for a sensor it did not list, a sensor counts as one that detects: FAIL CLOSED.
#: What each profile's screens never draw (roles.json deniedTypes); a profile the table does not know is denied all.
ROLE_DENIED_TYPES = {str(r): frozenset(row.get("deniedTypes") or ()) for r, row in (ROLES_TABLE.get("profiles") or {}).items()
                     if isinstance(row, dict)}
_SENSOR_CLASSES: dict[str, str | None] | None = None
SENSOR_CLASSES_TEMPLATE = (
    "{% set ns = namespace(out=[]) %}{% for s in states.binary_sensor %}"
    "{% set ns.out = ns.out + [[s.entity_id, s.attributes.device_class | default(none)]] %}{% endfor %}"
    "{{ ns.out | tojson }}"
)


def _sensor_classes_from(answer: object) -> dict | None:
    """{sensor: its device_class or None} in Core's answer to SENSOR_CLASSES_TEMPLATE, or None when it is not one: an
    unreadable answer keeps the last good one."""
    if isinstance(answer, str):
        try:
            answer = json.loads(answer)
        except ValueError:
            return None
    if not isinstance(answer, list) or not all(
            isinstance(e, list) and len(e) == 2 and isinstance(e[0], str) and (e[1] is None or isinstance(e[1], str))
            for e in answer):
        return None
    return {e[0]: e[1] for e in answer}


def _detects(entity_id: str) -> bool:
    """Whether this entity is a sensor that detects someone, as far as this process knows (the note above)."""
    domain = entity_id.partition(".")[0]
    if not any(domain in types for types in ROLE_DENIED_TYPES.values()):
        return False                     # no profile is denied its type: nothing to withhold
    if _SENSOR_CLASSES is None or entity_id not in _SENSOR_CLASSES:
        return True
    return detects_presence(entity_id, _SENSOR_CLASSES[entity_id])


def _shown_by_settings(doc, denied: frozenset) -> frozenset:
    """The entities the villa's settings give a profile to show, whatever their own type: a device drawn as a type
    the profile is not denied, the linked entity of one, and the villa's empty / occupied sensor."""
    doc = doc if isinstance(doc, dict) else {}
    shown = {doc.get("presenceSensor")}
    for entity_id, m in (doc.get("entityMap") if isinstance(doc.get("entityMap"), dict) else {}).items():
        if isinstance(m, dict) and isinstance(m.get("type"), str) and m["type"] not in denied:
            shown.update((entity_id, m.get("linkedEntityId")))
    return frozenset(e for e in shown if isinstance(e, str) and e)


#: Fields of an entity's registry row no profile but the owner is given
ENTITY_ROW_WITHHELD = frozenset({"unique_id", "config_entry_id", "config_subentry_id"})


def _settings_show(role: str, entity_id: str) -> bool:
    """Whether the villa's settings give this profile this entity to show (_shown_by_settings), worked out once per
    change of the settings."""
    denied = ROLE_DENIED_TYPES.get(role)
    if denied is None:
        return False
    reading = DEVICE_CONFIG.held()
    return entity_id in reading.derived(f"shown to {role}", lambda: _shown_by_settings(reading.value, denied))


def _read_allowed(role: str, entity_id: str) -> bool:
    """Whether this role may see this entity at all. Owner is exempt; everyone
    else is held to READ_DOMAINS, to `viewCameras` for a camera or a picture, and, for a profile denied the type of
    a sensor that detects someone, to the sensors the villa's settings give it to show."""
    if _may(role, "administer"):
        return True
    entity_id = str(entity_id)
    if _scene_select(entity_id):
        return True                      # a light's scene choice: read by every profile (ha-commands.json)
    domain = entity_id.partition(".")[0]
    if domain not in READ_DOMAINS:
        return False
    if domain in _CAMERA_DOMAINS:
        return _may(role, "viewCameras")
    if domain in ROLE_DENIED_TYPES.get(role, (domain,)) and _detects(entity_id):
        return _settings_show(role, entity_id)
    return True


# ⚠️ AN ANSWER THAT NAMES NO ENTITY PASSED WHOLE (security audit K2-4): a guest read every device's maker, model,
# hardware address and configuration page, and the villa's coordinates and addresses. ha-commands.json `results`
# says, command by command, the only fields a profile that is not the owner's is answered. FAIL CLOSED: a command
# named there with no readable field list answers no field.
RESULT_FIELDS: dict[str, tuple[frozenset, frozenset]] = {
    str(command): (frozenset(str(f) for f in (row.get("keep") or ()) if isinstance(row, dict)),
                   frozenset(str(f) for f in (row.get("compare") or ()) if isinstance(row, dict)))
    for command, row in (HA_COMMANDS.get("results") if isinstance(HA_COMMANDS.get("results"), dict) else {}).items()
    if isinstance(row, dict)}
#: This run's own key for the marks: a mark says "the same value" and nothing else, and is no use after a restart.
_MARK_KEY = secrets.token_bytes(16)


def _mark(value, folded: bool = False):
    """A value the page only compares, as a mark equal exactly when the values are: nothing or empty stays so (the
    page asks whether a device has one), a list is marked item by item (hardware addresses compare whatever their
    letters' case: `folded`), anything else becomes a short keyed digest."""
    if value is None or value == "":
        return value
    if isinstance(value, (list, tuple)):
        return [_mark(v, True) for v in value]
    text = str(value).lower() if folded else str(value)
    return "~" + hmac.new(_MARK_KEY, text.encode("utf-8"), hashlib.sha256).hexdigest()[:20]


def _narrow_result(command: str, result):
    """One answer (an object, or a list of them) with only the fields RESULT_FIELDS names for its command."""
    keep, compare = RESULT_FIELDS[command]

    def row(r):
        return {k: (v if k in keep else _mark(v)) for k, v in r.items() if k in keep or k in compare}
    if isinstance(result, dict):
        return row(result)
    if isinstance(result, list):
        return [row(r) for r in result if isinstance(r, dict)]
    return None


#: What a profile that is not the owner's is answered for a websocket frame it may not send, or one this process
#: cannot read or follow. Said once: the allow-list (_ws_frame_refusal) and the channel below answer the same words.
WS_REFUSED = "This profile may not send this command."

#: What GuestChannel decides for a frame from the browser: pass this text to the villa's system, answer the browser
#: with this object, or let the frame fall.
WS_FORWARD, WS_ANSWER, WS_DROP = "forward", "answer", "drop"


def _ws_refusal_answer(frame_id, message: str) -> tuple:
    """The decision that answers a refused frame HERE, never relayed. Mirrors the villa system's own websocket error
    shape (id + success:false) so the kiosk's pending promise rejects instead of hanging."""
    return WS_ANSWER, {"id": frame_id, "type": "result", "success": False,
                       "error": {"code": "unauthorized", "message": message}}


class GuestChannel:
    """One browser websocket, judged both ways in one place: what the browser sends (`read`, then `judge`) and what
    the villa's system sends back (`relay`). The handler's loops only read and send what it decides.

    A frame from the browser is parsed ONCE, by `read`: it answers `(obj, None)` for a frame to judge, or
    `(None, decision)` when the frame is settled unread. The handler re-checks the session between the two (the
    order it always had), then `judge` answers the decision: `(WS_FORWARD, text)`, `(WS_ANSWER, object)` or
    `(WS_DROP, None)`. The role is given at each call: a socket's role can change while it is open.

    `asked` is this socket's commands whose answer is narrowed field by field (id → command: RESULT_FIELDS),
    written by `judge` and spent by `relay`, nowhere else."""

    def __init__(self) -> None:
        self.asked: dict = {}

    def read(self, role: str, data) -> tuple:
        """Parse one text frame from the browser.

        ⚠️ A FRAME THIS PROCESS CANNOT READ IS NEVER PASSED ON ITS SAY-SO (security audit K1-7, 2026-12-25): it
        went to the villa's system unjudged, past every rule, on the hope that both programs refuse the same text.
        For a profile that is not the owner's, text that is not ONE JSON object (not JSON at all, a list of
        commands, a bare value) is refused before anything reads its fields. The owner's frames are passed on as
        before."""
        owner = _may(role, "administer")
        try:
            obj = json.loads(data)
        except (ValueError, TypeError):
            return None, ((WS_FORWARD, data) if owner else _ws_refusal_answer(None, WS_REFUSED))
        except RecursionError:
            if owner:
                raise
            return None, _ws_refusal_answer(None, WS_REFUSED)
        if not owner and not isinstance(obj, dict):
            return None, _ws_refusal_answer(None, WS_REFUSED)
        return obj, None

    def judge(self, role: str, obj: dict, data: str) -> tuple:
        """The decision for a frame `read` parsed (`data`: its text as received)."""
        try:
            kind = obj.get("type")
            if kind == "auth":
                obj["access_token"] = TOKEN      # the browser has no token, so rewrite the auth handshake
                return WS_FORWARD, json.dumps(obj)
            if (refusal := _ws_frame_refusal(role, obj)):
                return _ws_refusal_answer(obj.get("id"), refusal)
            if kind in RESULT_FIELDS and not _may(role, "administer"):
                self.asked[obj["id"]] = kind     # its id is a whole number: _ws_frame_refusal
        except (ValueError, TypeError):
            # not judged, so not passed on (K1-7); the owner's is passed on as received
            return (WS_FORWARD, data) if _may(role, "administer") else (WS_DROP, None)
        return WS_FORWARD, data

    def relay(self, role: str, text: str) -> str | None:
        """The one place a Core→browser websocket frame is judged for a non-owner
        session: the text to forward — narrowed when it lists entities — or None
        to drop it.

        A bus event of a type not in ALLOWED_EVENT_TYPES is dropped whole, and so
        is a state_changed event (or any event naming an entity) for an entity the
        role may not read. A result that is a list of entities
        keeps only what the role may read. Anything unreadable as JSON is dropped: Core speaks
        JSON, and a frame this process cannot judge must not pass on its say-so.
        An answer to a command in `asked` is narrowed field by field, once."""
        if _may(role, "administer"):
            return text
        try:
            obj = json.loads(text)
        except ValueError:
            return None
        if not isinstance(obj, dict):
            return None
        kind = obj.get("type")
        if kind == "event":
            event = obj.get("event")
            if not isinstance(event, dict):
                return None
            # A bus event (it has an event_type or data) only of a type the gate lets
            # a non-owner subscribe to — the second lock behind _ws_frame_refusal. A
            # command's own stream (a camera's WebRTC answer) carries neither.
            et = event.get("event_type")
            if ("event_type" in event or "data" in event) and not (isinstance(et, str) and et in ALLOWED_EVENT_TYPES):
                return None
            data = event.get("data")
            eid = data.get("entity_id") if isinstance(data, dict) else None
            if eid is not None and not _read_allowed(role, str(eid)):
                return None
            return text
        if kind == "result":
            res = obj.get("result")
            try:
                command = self.asked.pop(obj.get("id"), None) if self.asked else None
            except TypeError:
                return None                  # an id nothing was asked under
            if command is not None:
                if "result" in obj:
                    obj["result"] = _narrow_result(command, res)
                return json.dumps(obj, separators=(",", ":"))
            if isinstance(res, list) and any(isinstance(e, dict) and "entity_id" in e for e in res):
                obj["result"] = [
                    # without what names the hardware behind it (a serial or an address), which no screen reads
                    {k: v for k, v in e.items() if k not in ENTITY_ROW_WITHHELD} if isinstance(e, dict) else e
                    for e in res
                    if not isinstance(e, dict) or "entity_id" not in e or _read_allowed(role, str(e["entity_id"]))
                ]
                return json.dumps(obj, separators=(",", ":"))
            return text
        return text


def _rest_query_allowed(role: str, tail: str, query) -> bool:
    """The REST twin of GuestChannel.relay, for the one relayed read that names
    entities in its QUERY: history/period without `filter_entity_id` returns
    every entity's history, so a non-owner must name what it asks for, and
    every id named must be one it may read."""
    if _may(role, "administer"):
        return True
    if not tail.startswith("history/period/"):
        return True
    ids = [i.strip() for i in str(query.get("filter_entity_id", "")).split(",") if i.strip()]
    return bool(ids) and all(_read_allowed(role, i) for i in ids)


def _service_call_allowed(role: str, domain: str, service: str, targets: list[str] | None = None) -> bool:
    """Whether a call_service (WS) / services/<domain>/<service> (REST) frame
    from this role may reach Core. Owner administers the kiosk and is exempt
    (matches its "manageModel"/full capability set in permissions.ts); every
    other role is confined to the domains above regardless of what
    permissions.ts's category/type matrix would otherwise show them."""
    if _may(role, "administer"):
        return True
    # ⚠️ ONE RULE FOR EVERY CALL (security audit K1-2 / K2-2, 2026-12-25): the service is one the table names, and the
    # call names its devices one by one (`targets`: _call_targets; none, or an area, a device, a label: refused), each
    # of a domain this profile may control. The domain alone used to pass: scene.apply set any device to any state,
    # and homeassistant.toggle reached a siren, a script or an automation by naming it.
    if not targets:
        return False
    if domain == "homeassistant":
        # a general service acts on whatever it is aimed at: every device it names is in a domain of the table
        return service in ALLOWED_HOMEASSISTANT_SERVICES and all(
            t.partition(".")[0] in ALLOWED_SERVICE_DOMAINS for t in targets)
    if SCENE_SELECT_DOMAIN and domain == SCENE_SELECT_DOMAIN and domain not in ALLOWED_SERVICE_DOMAINS:
        # a light's scene choice only, named entity by entity
        return service in SCENE_SELECT_SERVICES and all(_scene_select(t) for t in targets)
    return service in ALLOWED_SERVICES.get(domain, ()) and all(t.partition(".")[0] == domain for t in targets)


def _public_model_access() -> bool:
    """Opt-in add-on option (default off): treat /model/* and /addon-config as
    PUBLIC — reachable with no session at all. Deliberately narrow to those two
    routes; /core/* (Home Assistant control) always goes through _authorized()
    regardless. Read fresh on every call (not cached) so flipping the option
    takes effect without restarting this process."""
    return opt("public_model_access")


def _model_authorized(request: web.Request) -> bool:
    """Gate for /model/* and /addon-config specifically — same as _authorized()
    PLUS the public_model_access escape hatch. See its docstring for the
    security trade-off this represents."""
    return _authorized(request) or _public_model_access()


def _set_session_cookie(resp: web.Response, role: str) -> None:
    resp.set_cookie(
        SESSION_COOKIE, _make_session_token(role),
        max_age=_session_ttl(), httponly=True, samesite="Lax", secure=True, path="/",
    )


def _unauthorized() -> web.Response:
    return web.json_response({"error": "unauthorized"}, status=401)


def _forbidden(message: str = "forbidden") -> web.Response:
    """Distinct from _unauthorized(): the session IS valid, its role just
    isn't allowed to do this specific thing."""
    return web.json_response({"error": message}, status=403)


def _refuse(request: web.Request, capability: str | None = None,
            message: str = "forbidden") -> web.Response | None:
    """The signed-in door (see Door): 401 without a valid session, 403 (with
    `message`) when its role lacks `capability`, None to proceed.

    ⚠️ WRITTEN OUT BY HAND AT TWELVE HANDLERS BEFORE (round 11, 2.496.169),
    as `_authorized` then `_may(_role_for(...))`, and they had drifted into
    two 403 shapes — `_forbidden(message)` at most, a bare {"error":
    "forbidden"} at two. Then it was called by hand at some thirty handlers;
    since the architecture review of 2026-11-20 (owner approved) only a Door
    calls it, from the route table (_routes)."""
    if request.method not in ("GET", "HEAD", "OPTIONS") and _cross_site(request):
        return _forbidden("cross-site request refused")
    if not _authorized(request):
        return _unauthorized()
    if capability is not None and not _may(_role_for(request), capability):
        return _forbidden(message)
    return None


# ── The doors: who each route answers ───────────────────────────────────────
# Every route names its door once, in the route table (_routes), and one
# adapter (_behind) checks it before the handler runs; no handler checks who is
# calling. A route cannot be added to the table without a door.
class Door:
    """Who a route answers.

    kind "public": anyone, no session (the sign-in itself, the health check);
    "session": a signed-in profile, or the villa's own sidebar (Ingress), and
    only the profiles holding `capability` when one is named; "model": a
    session, or anyone while the public_model_access option is on; "agent":
    the VESTA Agent's bearer token (404 while it is not connected), and only
    with `capability`. `refusal`: the 403's words when the capability is
    missing."""
    __slots__ = ("kind", "capability", "refusal")

    def __init__(self, kind: str, capability: str | None = None, refusal: str = "forbidden"):
        if kind not in ("public", "session", "model", "agent"):
            raise ValueError(f"no such door: {kind}")
        self.kind, self.capability, self.refusal = kind, capability, refusal

    def refused(self, request: web.Request) -> web.Response | None:
        """The answer that stops this request at the door, or None to let it in."""
        if self.kind == "public":
            return None
        if self.kind == "model":
            return None if _model_authorized(request) else _unauthorized()
        if self.kind == "agent":
            return _agent_refuse(request, self.capability, self.refusal)
        return _refuse(request, self.capability, self.refusal)


PUBLIC = Door("public")
SIGNED_IN = Door("session")
MODEL_DOOR = Door("model")


def _profiles(capability: str, refusal: str = "forbidden") -> Door:
    """Signed in, as a profile holding `capability`."""
    return Door("session", capability, refusal)


def _store_editors(capability: str, what: str) -> Door:
    """A shared store's write door: its refusal says "Only the owner profile"
    when the owner alone holds `capability`."""
    owner_only = [r for r in AUTH_ROLES if _may(r, capability)] == ["owner"]
    return _profiles(capability, f"Only the owner profile may edit {what}." if owner_only
                     else f"You do not have permission to edit {what}.")


def _agent_door(capability: str, refusal: str = "forbidden") -> Door:
    """The VESTA Agent's token, holding `capability`."""
    return Door("agent", capability, refusal)


def _behind(door: Door, handler):
    """The adapter: `handler`, run only once `door` lets the request in."""
    async def gated(request: web.Request):
        if (refused := door.refused(request)) is not None:
            return refused
        return await handler(request)
    return gated


async def _json_body(request: web.Request) -> object:
    """The request's JSON, or the 400 to answer when it is not JSON — the caller returns a web.Response it is given.

    ⚠️ PARSED FIVE TIMES BEFORE (2026-10-22), with two except-tuples and two wordings ("invalid JSON", "invalid JSON
    body"); one now. ValueError covers both a decode error and bytes that are not UTF-8 (each is a subclass);
    RequestPayloadError a packed body (Content-Encoding: gzip, fmApi putRecord) that does not unpack: a 500 otherwise."""
    try:
        return await request.json()
    except (ValueError, web.RequestPayloadError):
        return web.json_response({"error": "invalid JSON body"}, status=400)


async def _json_object(request: web.Request) -> dict | web.Response:
    """_json_body that must be an object. ⚠️ AN ARRAY WAS A 500 at the login and the superadmin code: both called
    body.get on whatever came; it is the same 400 as a body that is not JSON."""
    body = await _json_body(request)
    if isinstance(body, web.Response) or isinstance(body, dict):
        return body
    return web.json_response({"error": "invalid JSON body"}, status=400)


def _cross_site(request: web.Request) -> bool:
    """A write the browser itself says came from another site. Defence in
    depth behind the cookie's SameSite=Lax: that attribute is what stops a
    hostile page from riding a signed-in session, and this is the second
    layer that holds if it ever regresses. Only the browser's own verdict is
    used, and only a definite one — the header is absent on older WebKit and
    may be dropped by a gateway, and absence must never lock the kiosk out."""
    return request.headers.get("Sec-Fetch-Site", "").strip().lower() == "cross-site"
# Safety cap on a single upload (the GLB is the big one, ~tens of MB).
MAX_UPLOAD_BYTES = 200 * 1024 * 1024
# Leading bytes the upload must start with for its declared kind: a binary
# glTF container always begins with "glTF"; the room-data sidecar is JSON, so it
# starts with "{" (optionally a UTF-8 BOM). Files under /config/www are served by
# both this add-on (/model/) and HA itself (/local/), so without this check any
# bytes POSTed as kind=glb would be published there verbatim (unrestricted file
# upload).
UPLOAD_MAGIC = {
    "glb": (b"glTF",),
    "rooms": (b"{", b"\xef\xbb\xbf{"),
}

# THE VILLA PICTURES (owner, 2026-11-24): a device too weak for the 3D villa shows a still picture of each floor,
# made on a capable device of a profile that may manage the model and stored here, under views/ next to the model,
# served by nginx's /model/ like the model itself. Only these names, nothing else (the frontend's VIEW_FILES), each
# checked for what it claims to be: the same defence as the model upload, so this door cannot publish an arbitrary
# file. A picture is a 1600 px webp, well under the cap; the cap only bounds a bad body.
VIEWS_DIR = "views"
VIEW_FILES = ("manifest.json", "f1-day.webp", "f1-night.webp", "f2-day.webp", "f2-night.webp")
VIEW_MAX_BYTES = 8 * 1024 * 1024

# Headers that must not be copied verbatim when relaying a proxied response.
HOP_BY_HOP = {
    "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
    "te", "trailers", "transfer-encoding", "upgrade", "host", "content-length",
    "content-encoding",  # aiohttp already decompresses the upstream body
}


#: The largest websocket message relayed either way. ⚠️ aiohttp's own default is 4 MiB, on both the tablet's socket and
#: the one to Core (owner, 2026-12-16, the same kind of unseen limit as the 1 MiB body cap): a large villa's first list
#: of every entity's state is one message, and past 4 MiB the relay would close. tests/store-doors.py sends one past 4 MiB.
WS_MAX_MSG_BYTES = 32 * 1024 * 1024


async def ws_handler(request: web.Request):
    """Bridge the browser websocket to Core, injecting the Supervisor token."""
    # Cookies ARE sent on a same-origin WS handshake, so an unauthenticated
    # direct caller is refused at its door (the route table) before any socket
    # to Core is opened.
    role = _role_for(request)
    # ⚠️ THE SESSION IS RE-RESOLVED FOR THE LIFE OF THE SOCKET, AND IT USED NOT
    # TO BE. `role` was decided here, at the handshake, and captured into the
    # relay loop below — which never looked at the cookie again. So
    # `/auth/logout-all`, whose whole docstring calls it "the answer to 'a
    # device was lost / a PIN was seen'", could not reach a tablet that was
    # already connected: it bumps the epoch, every COOKIE stops verifying, and
    # an open socket carries on relaying `call_service` frames. The websocket is
    # where the kiosk's service calls go — it is the control path, so it was the
    # lenient one of the two transports. `session_days` had the same hole: a
    # shorter window did not shorten a connection opened before it.
    #
    # ⚠️ RE-CHECKED ON EVERY PRIVILEGED FRAME, AND OTHERWISE ON A CADENCE. A
    # `call_service` is re-validated before it is relayed, whatever the clock
    # says; everything else pays at most one check per RECHECK_SECONDS. With the
    # epoch now cached on its mtime, the common case is a stat.
    last_check = time.monotonic()

    def _still_valid(force: bool = False) -> bool:
        nonlocal role, last_check
        now = time.monotonic()
        if not force and now - last_check < WS_RECHECK_SECONDS:
            return True
        last_check = now
        # Ingress is re-checked too: the tag is set by nginx per request and a
        # socket that arrived through it stays owner-equivalent for its life.
        if _is_ingress(request):
            role = "owner"
            return True
        fresh = _session_role(request.cookies.get(SESSION_COOKIE))
        if fresh is None:
            return False
        role = fresh
        return True

    client = web.WebSocketResponse(heartbeat=30, max_msg_size=WS_MAX_MSG_BYTES)
    await client.prepare(request)

    session: ClientSession = request.app["session"]
    async with session.ws_connect(
        f"ws://{SUPERVISOR}/core/websocket", headers=AUTH, heartbeat=30, max_msg_size=WS_MAX_MSG_BYTES,
    ) as upstream:

        channel = GuestChannel()      # this socket's judge, both ways; the two loops below only read and send

        async def to_upstream() -> None:
            async for msg in client:
                if msg.type == WSMsgType.TEXT:
                    obj, decision = channel.read(role, msg.data)
                    if decision is None:
                        # ⚠️ BEFORE ANYTHING IS RELAYED. A `call_service` is
                        # re-validated unconditionally — it is the frame that
                        # operates the villa's doors — and every other frame at
                        # most once per WS_RECHECK_SECONDS. A session that has
                        # been logged out, expired, or had its epoch bumped ends
                        # the socket here rather than living until the tablet
                        # happens to disconnect.
                        if not _still_valid(force=obj.get("type") == "call_service"):
                            await client.close(code=4401, message=b"session ended")
                            return
                        decision = channel.judge(role, obj, msg.data)
                    verdict, payload = decision
                    if verdict == WS_FORWARD:
                        await upstream.send_str(payload)
                    elif verdict == WS_ANSWER:
                        await client.send_json(payload)
                elif msg.type == WSMsgType.BINARY:
                    # the page sends none; one that is not the owner's is dropped unjudged (K1-7)
                    if _may(role, "administer"):
                        await upstream.send_bytes(msg.data)
                else:
                    break
            await upstream.close()

        async def to_client() -> None:
            async for msg in upstream:
                if msg.type == WSMsgType.TEXT:
                    if (out := channel.relay(role, msg.data)) is not None:
                        await client.send_str(out)
                elif msg.type == WSMsgType.BINARY:
                    await client.send_bytes(msg.data)
                else:
                    break
            await client.close()

        await asyncio.gather(to_upstream(), to_client())
    return client


_SERVICES_PATH_RE = re.compile(r"^services/([^/]+)/([^/]+)/?$")
# A tail we are willing to reason about at all. Anything with %-encoding, a
# semicolon, a backslash, whitespace or a null is ambiguous — it may mean one
# thing to this regex and another to Core — so it is refused rather than
# interpreted. Refusing the ambiguous input is the whole point; trying to
# normalise it is how bypasses get written.
# ":" and "+" are here because history/period takes an ISO-8601 timestamp
# ("2026-01-01T00:00:00+08:00"). aiohttp decodes the path before match_info, so
# the client's encodeURIComponent output arrives as those literal characters.
# Neither can create a path segment or escape a directory, so admitting them
# costs nothing; omitting them silently broke every history chart for guest and
# facility-manager sessions, which is how this was caught.
_SAFE_TAIL_RE = re.compile(r"^[A-Za-z0-9_\-./:+]+$")
# The ONLY non-service REST paths the kiosk itself requests (see
# src/ha/HAHistoryAPI.ts and HACameraProxy.ts). Everything else a non-owner
# might ask for is denied by default.
_NON_OWNER_REST_PREFIXES = ("history/period/", "camera_proxy/", "camera_proxy_stream/", "image_proxy/")
# What only a profile that may view cameras reaches: a camera's feed and a picture's (an `image.` entity, shown in the
# camera window: src/utils/entityDomain.ts isPicture).
_CAMERA_REST_PREFIXES = ("camera_proxy/", "camera_proxy_stream/", "image_proxy/")
# Guests unlock doors — deliberately. A guest is the person staying in the
# villa, and permissions.ts puts access_control in their categories for exactly
# that reason. The guest profile is PIN-protected in this deployment, so the
# PIN is what authenticates them; there is no separate gate on lock/cover.
#
# The one configuration where that reasoning breaks is a guest profile with NO
# PIN set, which grants a session to whoever reaches the URL. config.yaml ships
# every PIN empty, so a fresh install is in that state until the operator sets
# one. See the Access control notes in this module's docstring.
# Websocket frame types the kiosk itself ever sends (src/ha/HAWebSocket.ts,
# HACameraProxy.ts). Non-owner sessions may send NOTHING else.
#
# The websocket previously inspected only "call_service" and forwarded every
# other frame untouched — but the browser is not a boundary, and a session can
# send any frame it likes. HA's websocket API accepts "execute_script", which
# runs a sequence of script actions INCLUDING service calls: a guest could have
# wrapped lock.unlock in one and stepped straight past the service allowlist
# that the call_service branch exists to enforce. "render_template" is the same
# arbitrary-Jinja2 exposure that the REST "template" path already blocks, and
# "supervisor/api" reaches the Supervisor itself. Enumerating the dangerous
# frames would have repeated the REST mistake, so this is an allowlist.
#
# The four *_registry/list + get_config entries below are READ-only (HA's
# websocket API has no "list"-suffixed frame that mutates anything — writes are
# separate "*/create"/"*/update"/"*/delete" frames, e.g. the already-blocked
# "config/entity_registry/update"). This module's own docstring is explicit
# that reads are not the boundary this allowlist enforces (get_states/
# subscribe_events already stream every entity to every role); these four were
# simply added to the kiosk's client code (src/ha/HAWebSocket.ts, src/ha/
# HAStateStore.tsx) after this allowlist was written, and nobody revisited it —
# not a deliberate decision to keep guest/ops blind to room/area names. Kept
# them out of "the kiosk itself ever sends" framing above since they widen who
# may send them (every role now, not just owner), not what may be sent.
#
# The three energy/recorder entries below are the same category again, added
# for the Cockpit page's "Energy today" tile: energy/get_prefs reads which
# statistic IDs the Energy Dashboard is configured against (not the values),
# recorder/list_statistic_ids lists which of those actually have recorded
# data (an Energy Dashboard source can reference a statistic ID that no
# longer resolves — e.g. after an unrelated entity rename — so the client
# cross-checks before trusting one), and recorder/statistics_during_period
# reads the pre-aggregated "change" for a real statistic over a period.
#
# config/floor_registry/list, same category as the other three registry list
# calls: HA's own Floors feature (an Area's optional parent grouping), read
# so a device's storey can resolve from HA the same way its room already
# does (see HAStateStore.tsx's entityFloorNumbers) instead of only from the
# floor-plan's own static per-room data.
#
# All of the above are read-only, same as the registry list calls above.
# Every websocket command that opens a camera's picture. ONE set, because the
# guest refusal below has to cover all of them: it used to name `camera/stream`
# alone, which was the whole set only while HLS was the only way in. WebRTC is
# four more commands (capabilities, client config, offer, candidate), and a
# guest who could send `camera/webrtc/offer` would watch the same feed the
# HLS refusal exists to withhold.
CAMERA_WS_TYPES = frozenset(HA_COMMANDS.get("camera", ()))

# Read from the one table (see _load_ha_commands above).
ALLOWED_WS_TYPES = frozenset({*HA_COMMANDS.get("websocket", ()), *CAMERA_WS_TYPES})
# The event types a non-owner may subscribe to, and the only bus events relayed
# to one (ha-commands.json `events`). subscribe_events used to be allowed with
# ANY event_type, or none (= every event), and the relay forwarded each event
# that named no entity: a guest could read telegram_text, i.e. people's
# messages to the villa's bot. Empty table = nothing subscribable: default deny.
ALLOWED_EVENT_TYPES = frozenset(HA_COMMANDS.get("events", ()))


def _ws_frame_refusal(role: str, obj: dict) -> str | None:
    """Why this websocket frame is refused for this role, or None to relay it.

    The websocket twin of _rest_call_allowed, and the WHOLE decision on a frame
    that is one JSON object: GuestChannel.judge only forwards or answers with
    this text. `administer` is exempt.
    Everyone else is DEFAULT DENY against ALLOWED_WS_TYPES; a camera command
    needs `viewCameras`; a call_service is judged per domain/service by
    _service_call_allowed — which used to be decided inline in the relay loop,
    where nothing but a search of the source text could reach it."""
    if _may(role, "administer"):
        return None
    msg_type = str(obj.get("type", ""))
    if msg_type not in ALLOWED_WS_TYPES:
        return WS_REFUSED
    if msg_type in CAMERA_WS_TYPES and not _may(role, "viewCameras"):
        return "This profile may not view cameras."
    if msg_type == "subscribe_events" and not (
        isinstance(obj.get("event_type"), str) and obj["event_type"] in ALLOWED_EVENT_TYPES
    ):
        # No event_type means EVERY event on the bus; refused like any other.
        return "This profile may not subscribe to these events."
    if msg_type == "call_service" and not _service_call_allowed(
        role, str(obj.get("domain", "")), str(obj.get("service", "")), _call_targets(obj),
    ):
        return "This profile may not call this service."
    if msg_type in RESULT_FIELDS and (isinstance(obj.get("id"), bool) or not isinstance(obj.get("id"), int)):
        # its answer is narrowed by the id it comes back under (GuestChannel.asked): one this process cannot follow
        # is not asked
        return WS_REFUSED
    return None


def _rest_call_allowed(role: str, tail: str, body: bytes | None = None) -> bool:
    """Whether a non-owner session's REST call may reach Core. Owner is exempt. `body`: what the call carries (a
    service call names its devices there: _rest_call_targets).

    DEFAULT DENY. This function used to end in `return True`, so it only
    blocked the paths someone had thought to name — and a path that merely
    LOOKED different from the pattern sailed through. Every one of these
    reached Core from a guest session, because none matched the services regex
    and none started with the literal strings being checked:

        SERVICES/lock/unlock            (capitals)
        ./services/lock/unlock          (dot-relative)
        services//lock/unlock           (empty segment)
        services/../services/lock/unlock
        services/lock/unlock%00 , ...;a=b

    The same hole let `./template` past the template block, which is arbitrary
    Jinja2 evaluation against the entire HA instance. An allowlist that fails
    open is not an allowlist. Now: refuse anything ambiguous, then permit only
    what the kiosk actually asks for."""
    if _may(role, "administer"):
        return True
    if not tail or not _SAFE_TAIL_RE.fullmatch(tail):
        return False
    if ".." in tail or "//" in tail or tail.startswith(("./", "/")):
        return False

    t = tail.rstrip("/")
    m = _SERVICES_PATH_RE.match(t)
    if m:
        # HA's REST API accepts POST /api/services/<domain>/<service> as an
        # exact equivalent of the websocket's call_service — same allowlist.
        return _service_call_allowed(role, m.group(1), m.group(2), _rest_call_targets(body))
    if t.startswith(_CAMERA_REST_PREFIXES) and not _may(role, "viewCameras"):
        # The same capability the websocket's camera commands ask for — see
        # _ws_frame_refusal. permissions.ts hides cameras from such a role,
        # but that is a render filter; this is the refusal.
        return False
    return t.startswith(_NON_OWNER_REST_PREFIXES)


async def rest_handler(request: web.Request) -> web.StreamResponse:
    """Relay a REST call to Core, adding the Supervisor Bearer token."""
    role = _role_for(request)
    tail = request.match_info.get("path", "")
    body = await request.read()
    if not _rest_call_allowed(role, tail, body):
        return _forbidden("This profile may not access this endpoint.")
    if not _rest_query_allowed(role, tail, request.query):
        return _forbidden("This profile may not read these entities.")
    session: ClientSession = request.app["session"]
    url = f"http://{SUPERVISOR}/core/api/{tail}"
    headers = {k: v for k, v in request.headers.items() if k.lower() not in HOP_BY_HOP}
    headers["Authorization"] = f"Bearer {TOKEN}"

    async with session.request(
        request.method, url, params=request.query, data=body or None,
        headers=headers, allow_redirects=False,
    ) as upstream:
        resp = web.StreamResponse(status=upstream.status)
        for k, v in upstream.headers.items():
            if k.lower() not in HOP_BY_HOP:
                resp.headers[k] = v
        # ⚠️ A PAGE THAT LEFT IS NO ERROR (2026-10-30: a reload during a long history read wrote a traceback per
        # request into the add-on's log): one line, and the upstream read stops with the context
        try:
            await resp.prepare(request)
            async for chunk in upstream.content.iter_chunked(8192):
                await resp.write(chunk)
            await resp.write_eof()
        except ConnectionResetError:        # aiohttp's ClientConnectionResetError is one
            print(f"[supervisor-proxy] {request.method} {tail.split('/')[0]}: the page left before its answer", flush=True)
        return resp


def _read_options() -> dict:
    """The add-on's options, or {} — which every reader treats as "nothing
    configured": no passcode verifies, no profile opens. That is the CLOSED
    failure, and it is what an unreadable file must produce: the proxy runs
    unprivileged (2.496.208) and the Supervisor rewrites this file as root on
    every option save, so between a save and the restart Home Assistant asks
    for, a read may be refused rather than merely absent."""
    try:
        with open(_data("options.json")) as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


# ── THE ADD-ON'S OPTIONS: ONE TABLE ─────────────────────────────────────────
# Every option the Configuration page offers, one row each: its kind, its
# default, its range or pattern, and any OLDER place an install may still have
# it stored. Every reader asks opt(name); the start-up self-heal asks
# migrate_options(stored). tests/addon-manifest.py checks villa-kiosk/
# config.yaml against this table BY VALUE — default, range and pattern.
#
# Before 2.496.223 an option's default and range were written in the manifest
# AND in each reader, never compared, and the three moves of the agent
# settings in one day each touched seven or eight places.
#
# A dotted name is a field inside a group on the page (`vesta_agent.token`).
# Values are read fresh on every call (a change needs no restart) and never
# trusted: the schema validates what the form writes, but /data/options.json
# can be hand-edited, so a malformed value falls back to the default (for a
# code or token: to "not configured", the closed failure) and a number is
# clamped — a retention of -1 or 10**9 must not become "delete everything" or
# "never delete".
PIN_RE = re.compile(r"^[0-9]{4}$")
SUPERADMIN_PIN_RE = re.compile(r"^[0-9]{6}$")
#: ⚠️ A SHORT TOKEN IS A GUESSABLE ONE. The option is a masked `password`
#: field (config.yaml), which cannot also carry a pattern, so THIS is the one
#: check of its shape: a token that fails it is treated as NOT CONFIGURED — the
#: closed failure — and the start-up log says so (_agent_config_warning).
AGENT_TOKEN_RE = re.compile(r"^[A-Za-z0-9._~+/=-]{16,128}$")


class Option:
    """One row of OPTIONS. `kind` is "text" (fullmatch `pattern`, else ""),
    "secret" (the same, shown masked), "bool" (only a real true/false counts)
    or "int" (clamped to lo..hi). `older` lists the places an earlier release
    stored it, as key paths; while one is still stored it WINS, and
    migrate_options moves it here."""
    __slots__ = ("kind", "default", "lo", "hi", "pattern", "older")

    def __init__(self, kind, default, lo=None, hi=None, pattern=None, older=()):
        self.kind, self.default, self.lo, self.hi = kind, default, lo, hi
        self.pattern, self.older = pattern, tuple(older)


OPTIONS = {
    "guest_pin": Option("text", "", pattern=PIN_RE),
    "owner_pin": Option("text", "", pattern=PIN_RE),
    "ops_pin": Option("text", "", pattern=PIN_RE),
    "superadmin_pin": Option("text", "", pattern=SUPERADMIN_PIN_RE),
    "public_model_access": Option("bool", False),
    "remove_model": Option("bool", False),
    "session_days": Option("int", 30, 1, 365),
    "telemetry_max_events": Option("int", 500, 50, 5000),
    # THE agent switch sits above its group, so the page shows it with the
    # group folded; in 2.496.218 it was inside the group as `enabled`.
    "agent_enabled": Option("bool", False, older=[("vesta_agent", "enabled")]),
    # Before 2.496.218 the agent's settings were flat keys.
    "vesta_agent.token": Option("secret", "", pattern=AGENT_TOKEN_RE, older=[("agent_token",)]),
    "vesta_agent.offline_after_minutes": Option("int", 5, 1, 60, older=[("agent_offline_after_minutes",)]),
}


def _stored_at(options, path):
    """(True, value) when `path` is stored in `options`, else (False, None)."""
    node = options
    for key in path:
        if not isinstance(node, dict) or key not in node:
            return False, None
        node = node[key]
    return True, node


def _stored_value(options, name):
    """The raw stored value of option `name` — an older place first — or its
    default when it is stored nowhere."""
    row = OPTIONS[name]
    for path in row.older + (tuple(name.split(".")),):
        found, value = _stored_at(options, path)
        if found:
            return value
    return row.default


def opt(name: str, options: dict | None = None):
    """Option `name`, read fresh from /data/options.json (or `options`), in
    the shape its row promises. Never raises."""
    row = OPTIONS[name]
    raw = _stored_value(_read_options() if options is None else options, name)
    if row.kind == "bool":
        return raw if isinstance(raw, bool) else row.default
    if row.kind == "int":
        if isinstance(raw, bool):
            return row.default
        try:
            value = int(raw)
        except (TypeError, ValueError):
            return row.default
        return max(row.lo, min(row.hi, value))
    if row.kind == "secret":
        text = raw if isinstance(raw, str) else ""
    else:
        text = str(raw or "").strip()
    return text if row.pattern.fullmatch(text) else ""


def migrate_options(stored: dict) -> dict | None:
    """The stored options to write back, or None when nothing is stale:
    retired options (REMOVED_OPTIONS) dropped, and every option still in an
    OLDER place moved to its current one, value kept — the owner's token and
    switch must survive an update. Pure: tests/agent-interface.py drives it."""
    out = json.loads(json.dumps(stored))
    changed = False
    for path in REMOVED_OPTIONS:
        found, _ = _stored_at(out, path)
        if found:
            parent = out
            for key in path[:-1]:
                parent = parent[key]
            del parent[path[-1]]
            changed = True
    for name, row in OPTIONS.items():
        path = tuple(name.split("."))
        found_any, kept = False, None
        for older in row.older:
            found, value = _stored_at(out, older)
            if not found:
                continue
            if not found_any:
                found_any, kept = True, value   # the first older place wins
            parent = out
            for key in older[:-1]:
                parent = parent[key]
            del parent[older[-1]]
        if found_any:
            target = out
            for key in path[:-1]:
                if not isinstance(target.get(key), dict):
                    target[key] = {}
                target = target[key]
            target[path[-1]] = kept
            changed = True
    return out if changed else None


async def _cleanup_stale_options(session: ClientSession) -> None:
    """Self-heal an add-on options key left over from a dropped schema field.

    Supervisor persists the add-on's raw configured options independently of
    config.yaml's current schema — a field removed from the schema (e.g. the
    old `sh3d_path`, or `model_path` once central models moved into the add-on's
    own /data volume) stays in that stored config forever, on every install that
    had ever set it, unless something explicitly clears it. Supervisor
    re-validates the stored config against the CURRENT schema on basically
    every poll/reload cycle, so an orphaned key logs a
    "does not exist in the schema" warning continuously — and that kind of
    persistent validation error is a known way for Supervisor/Core to lose
    sync on the add-on's state (e.g. the Update button not registering as
    clickable until a full HA restart forces a clean reload).

    Fetch our own stored options and, if any key is one this add-on has
    actually retired, write back everything else — using the exact same
    Supervisor endpoint the Configuration tab's Save button uses. Runs once
    at every startup; a no-op once nothing stale remains. Best-effort: never
    let this block or fail startup — an API shape mismatch on some future
    Supervisor version should degrade to "warning keeps appearing", not
    "add-on won't start".
    """
    try:
        async with session.get(
            f"http://{SUPERVISOR}/addons/self/info", headers=AUTH,
        ) as resp:
            if resp.status != 200:
                return
            body = await resp.json()
        options = (body.get("data") or {}).get("options") or {}
        cleaned = migrate_options(options)
        if cleaned is None:
            return
        stale = sorted((set(options) - set(cleaned))
                       | {".".join(p) for p in REMOVED_OPTIONS if _stored_at(options, p)[0]})
        async with session.post(
            f"http://{SUPERVISOR}/addons/self/options", headers=AUTH,
            json={"options": cleaned},
        ) as resp:
            if resp.status == 200:
                print(f"[supervisor-proxy] cleared stale option key(s): {stale}", flush=True)
            else:
                print(
                    f"[supervisor-proxy] stale option key(s) {stale} found but "
                    f"clearing them failed (HTTP {resp.status})", flush=True,
                )
    except Exception as err:  # noqa: BLE001 — best-effort, must never block startup
        print(f"[supervisor-proxy] stale-option cleanup skipped: {err}", flush=True)


def _remove_model_files() -> list[str]:
    """Delete the uploaded model, its room-data sidecar, their upload records and the villa pictures made from them;
    the names actually removed. The kiosk then shows its "No 3D model loaded yet" screen with the uploader."""
    www = _data(WWW_NAME)
    glb = MANAGED_PATH["glb"]
    gone = []
    for rel in (glb, glb + ".upload.json", _rooms_rel(glb), _rooms_rel(glb) + ".upload.json"):
        try:
            os.remove(os.path.join(www, rel))
            gone.append(rel)
        except FileNotFoundError:
            pass
        except OSError as err:
            print(f"[supervisor-proxy] could not remove {rel}: {err}", flush=True)
    return gone + _remove_views()


def _remove_views() -> list[str]:
    """Delete the villa pictures (views/); the names actually removed. Called whenever the model or its room data is
    replaced or removed: a picture of the previous model would show badges on walls that moved, and the picture view
    reads a missing manifest as "no pictures yet" until a capable device makes new ones."""
    www = _data(WWW_NAME)
    gone = []
    for name in VIEW_FILES:
        rel = f"{VIEWS_DIR}/{name}"
        try:
            os.remove(os.path.join(www, rel))
            gone.append(rel)
        except FileNotFoundError:
            pass
        except OSError as err:
            print(f"[supervisor-proxy] could not remove {rel}: {err}", flush=True)
    return gone


async def _remove_model_if_asked(session: ClientSession) -> None:
    """The `remove_model` option: a one-shot switch. At start, with it on, the model goes and the switch is turned off
    again through the same endpoint the Configuration page saves with — so the NEXT upload is not removed at the next
    restart.

    ⚠️ WHY IT EXISTS (owner, 2026-11-16): a 125 MB GLB kept every device on "Loading the villa…", and that screen
    covers the whole page, Settings and its Upload button included. The model lives in the add-on's private /data,
    which no file editor reaches: there was no way left to replace it."""
    if not opt("remove_model"):
        return
    gone = _remove_model_files()
    print(f"[supervisor-proxy] remove_model: removed {gone or 'nothing (no model was stored)'}", flush=True)
    try:
        async with session.get(f"http://{SUPERVISOR}/addons/self/info", headers=AUTH) as resp:
            if resp.status != 200:
                raise RuntimeError(f"HTTP {resp.status} reading the options")
            options = (await resp.json()).get("data", {}).get("options") or {}
        options = dict(options, remove_model=False)
        async with session.post(f"http://{SUPERVISOR}/addons/self/options", headers=AUTH,
                                json={"options": options}) as resp:
            if resp.status != 200:
                raise RuntimeError(f"HTTP {resp.status} saving the options")
        print("[supervisor-proxy] remove_model: switched off again", flush=True)
    except Exception as err:  # noqa: BLE001 — never block startup; the log says to switch it off by hand
        print(f"[supervisor-proxy] remove_model: could not switch it off ({err}) — turn it off on the "
              "Configuration page, or the next start removes the model again", flush=True)


#: Files this process once kept in /data and no longer reads: removed at start, once, so a retired store never lingers
#: on an install (2.496.445: the agent's messages and the answers to them).
RETIRED_DATA_FILES = ("agent-messages.json", "agent-choices.json")


def _remove_retired_data() -> list[str]:
    """Delete RETIRED_DATA_FILES from the data directory; the names actually removed. Best-effort: a file that will not
    go stays, and the next start tries again."""
    gone = []
    for name in RETIRED_DATA_FILES:
        try:
            os.unlink(_data(name))
            gone.append(name)
        except FileNotFoundError:
            pass
        except OSError as err:
            print(f"[supervisor-proxy] retired file {name} kept: {err}", flush=True)
    return gone


def _rooms_rel(model_rel: str) -> str:
    """The room-data sidecar path (<model>.glb → <model>.rooms.json) that sits
    next to the GLB. The kiosk reads this tiny file instead of the full .sh3d."""
    if model_rel.lower().endswith(".glb"):
        return model_rel[:-4] + ".rooms.json"
    return model_rel + ".rooms.json"


def _upload_meta(rel: str) -> dict | None:
    """The ORIGINAL browser-side filename + time recorded for the file at ``rel``
    by the upload handler, or None if placed manually / never uploaded here."""
    if not rel:
        return None
    try:
        with open(os.path.join(_data(WWW_NAME), rel) + ".upload.json", encoding="utf-8") as f:
            meta = json.load(f)
        if isinstance(meta, dict):
            return {
                "original_name": str(meta.get("original_name", "")),
                "uploaded_at": str(meta.get("uploaded_at", "")),
            }
    except (OSError, json.JSONDecodeError, ValueError):
        pass
    return None


def _effective_paths() -> dict:
    """The model path the frontend should use, plus upload provenance.

    There's now a single managed location (MANAGED_PATH) inside the add-on's
    /data volume — the model is uploaded through the kiosk's own Settings UI,
    never placed manually. Report it once the file exists; otherwise "" so the
    frontend shows its inline uploader.

    model_upload / rooms_upload carry the ORIGINAL browser-side filename + time
    recorded by the upload handler. A central upload overwrites the managed file
    in place, so the served name never changes (always villa.glb) no matter what
    file was picked — which read as "the info panel is wrong" until the panel
    could show what was actually uploaded. The room-data sidecar (.rooms.json)
    is derived from the GLB path, not separately configurable.
    """
    model_rel = MANAGED_PATH["glb"] if os.path.exists(
        os.path.join(_data(WWW_NAME), MANAGED_PATH["glb"])) else ""
    return {
        "model_path": model_rel,
        "model_upload": _upload_meta(model_rel) if model_rel else None,
        "rooms_upload": _upload_meta(_rooms_rel(model_rel)) if model_rel else None,
        "model_version": _file_version(model_rel) if model_rel else "",
        "rooms_version": _file_version(_rooms_rel(model_rel)) if model_rel else "",
        # The pictures' manifest is written LAST of its set, so its version stamps the whole set (villaPictures.ts).
        "views_version": _file_version(f"{VIEWS_DIR}/manifest.json"),
    }


def _file_version(rel: str) -> str:
    """The version of a central file as the Kiosk stamps its URL (?v=), "" when
    it does not exist. Exactly nginx's ETag for the same file — "<mtime in
    seconds, hex>-<size, hex>" (ngx_http_set_etag) — which is what the Kiosk
    read from a HEAD request before the add-on reported it here: a device's
    cached model keeps its URL across that change and is not downloaded again.
    A replaced file changes its mtime (an upload writes a new file), so the
    version changes with it."""
    try:
        st = os.stat(os.path.join(_data(WWW_NAME), rel))
    except OSError:
        return ""
    return f"{int(st.st_mtime):x}-{st.st_size:x}"


def _resolve_upload_target(kind: str) -> str:
    """Absolute, traversal-checked destination path for an upload of this kind.

    The GLB writes to the single managed location; the room-data sidecar is
    derived from it (<model>.rooms.json), so both files always sit together.
    Raises ValueError if the resolved path escapes the data root.
    """
    rel = MANAGED_PATH["glb"] if kind == "glb" else _rooms_rel(MANAGED_PATH["glb"])
    root = os.path.realpath(_data(WWW_NAME))
    dest = os.path.realpath(os.path.join(root, rel))
    if dest != root and not dest.startswith(root + os.sep):
        raise ValueError("resolved path escapes the data root")
    return dest


def _resolve_view_target(name: str) -> str:
    """Absolute, traversal-checked destination of one villa picture file; ValueError for a name outside VIEW_FILES
    or a path that escapes views/ (a symlinked views/ pointing elsewhere, say)."""
    if name not in VIEW_FILES:
        raise ValueError("not a villa picture file")
    www = os.path.realpath(_data(WWW_NAME))
    dest = os.path.realpath(os.path.join(www, VIEWS_DIR, name))
    if dest != os.path.join(www, VIEWS_DIR, name):
        raise ValueError("resolved path escapes the views folder")
    return dest


def _view_body_ok(name: str, body: bytes) -> bool:
    """A picture is a webp (RIFF....WEBP), the manifest a JSON object."""
    if name.endswith(".webp"):
        return len(body) >= 12 and body[:4] == b"RIFF" and body[8:12] == b"WEBP"
    return body.lstrip()[:1] == b"{"


async def model_views_handler(request: web.Request) -> web.Response:
    """Store one villa picture file (villaPictures.ts): the device that made the set posts the four pictures, then
    the manifest LAST, so a reader never sees a manifest pointing at pictures not yet written. Atomic like every
    write here: a reader gets the old file or the new one."""
    name = request.query.get("name", "")
    try:
        dest = _resolve_view_target(name)
    except ValueError as err:
        print(f"[supervisor-proxy] view target rejected: {err}", flush=True)
        return web.json_response({"error": "not a villa picture file"}, status=400)
    body = bytearray()
    async for chunk in request.content.iter_chunked(64 * 1024):
        body.extend(chunk)
        if len(body) > VIEW_MAX_BYTES:
            return web.json_response({"error": "picture too large"}, status=413)
    if not _view_body_ok(name, bytes(body)):
        return web.json_response({"error": "not a picture of that kind"}, status=400)
    await asyncio.to_thread(atomic_write, dest, lambda out: out.write(body))
    return web.json_response({"ok": True, "name": name, "bytes": len(body)})


async def addon_config_handler(request: web.Request) -> web.Response:
    """Expose the non-sensitive model paths to the frontend (session-gated,
    unless public_model_access is on — see _model_authorized()).

    The full /data/options.json is never forwarded — only the model-path fields
    are returned, so options with credentials (the profile PINs) stay
    server-side.
    """
    # Same reasoning as the shared-store GETs above: this changes the moment
    # an owner uploads a new model, every client is expected to notice within
    # one refresh, and the standalone/direct-hostname path is exactly where a
    # user's own reverse proxy/tunnel/CDN could otherwise cache a stale
    # model_path indefinitely.
    return web.json_response(_effective_paths(), headers={"Cache-Control": "no-store"})


async def healthz_handler(request: web.Request) -> web.Response:
    """The image's Docker HEALTHCHECK (Dockerfile), which the Supervisor's
    watchdog acts on: 200 means nginx reached this process and it answered.
    PUBLIC on purpose and says nothing — no version, no option, no state —
    because the check carries no session, and anything it said would be
    readable by anyone who can reach the port. A hung proxy fails it (the
    check times out); a dead one fails it too (nginx answers 502)."""
    return web.Response(text="ok", headers={"Cache-Control": "no-store"})


async def auth_check_handler(request: web.Request) -> web.Response:
    """nginx auth_request backend for the static /model/ route: 200 when the
    caller is authorized (valid session cookie, trusted Ingress, or
    public_model_access is on — see _model_authorized()), else 401. Body is
    intentionally empty — nginx only reads the status."""
    return web.Response(status=200 if _model_authorized(request) else 401)


# ── Profile passcode verification ────────────────────────────────────────────
# The kiosk's role-based access control gates each profile behind a 4-digit
# PIN configured in the add-on options. Verification lives HERE so the PINs
# never reach the browser (the /addon-config route deliberately omits them).

AUTH_ROLES = ("guest", "owner", "ops")
PIN_OPTION = {"guest": "guest_pin", "owner": "owner_pin", "ops": "ops_pin"}
# PIN_RE: see OPTIONS.

# ── Superadmin elevation ─────────────────────────────────────────────────
# NOT a fourth profile: it never appears in the profile picker, mints no
# session, and cannot be "logged in as". It is a one-shot elevation used to
# authorise a single DESTRUCTIVE write that the caller's normal role is not
# allowed to make — today, permanently deleting a Facility Manager record.
#
# It is ADDITIVE, never a bypass: the store's own capability check still
# applies, so deleting FM records requires manageFacility (owner or ops) AND a
# valid elevation. Knowing the code does not turn a guest into an administrator.
#
# Six digits rather than four: this authorises irreversible destruction of the
# maintenance record, so it should not share the guessing surface of the
# everyday profile PINs (and the same two-tier rate limiter still applies).
SUPERADMIN = "superadmin"
SUPERADMIN_PIN_OPTION = "superadmin_pin"
# SUPERADMIN_PIN_RE: see OPTIONS.
# Short window purely to cover the round-trip between "PIN accepted" and "the
# writes arrive". A token is spent by the writes its one hold named (one by
# default, a card's records at most ELEVATION_MAX_WRITES), so this is a ceiling
# on what is left unspent, not a period of standing privilege.
ELEVATION_TTL_SECONDS = 120
ELEVATION_MAX_OUTSTANDING = 32
_elevation_tokens: dict = {}     # token -> [expiry (time.monotonic), writes left]
#: The most records one code entry may remove: one card holds its tickets and the messages telling it (owner,
#: 2026-12-18: #333's card took its ticket and then refused its message, "The server refused this change").
ELEVATION_MAX_WRITES = 16
# Brute-force limiter. Two tiers, because one alone is wrong in a different way.
#
# PER-CLIENT (role + source IP) is the primary gate. The limiter used to be
# keyed by ROLE ALONE, shared across every caller — which meant anyone on the
# internet could send five wrong PINs and lock the real owner out of their own
# villa for five minutes, repeatedly and indefinitely. A lockout must punish
# the guesser, not the victim.
#
# PER-ROLE (global) is the backstop, because per-client limiting alone is
# defeated by rotating source IPs. A 4-digit PIN is only 10,000 possibilities,
# so the global tier is what bounds a distributed guess: a plain count of the
# bucket's wrong tries of the last day (SignInLimiter.tries). Sessions already
# signed in never meet it, nor does the villa's sidebar (auth_verify_handler).
#
# Both dicts are pruned (see SignInLimiter._prune) so an attacker cycling
# source addresses cannot grow them without limit — the fixed-size-by-
# construction property of the old role-keyed dict had to be replaced with an
# explicit bound, not dropped.
#: How often an OPEN websocket re-resolves its session. Short enough that
#: "log out all devices" takes effect while somebody is still walking to the
#: tablet; long enough that an idle socket is not doing work.
WS_RECHECK_SECONDS = 30

AUTH_MAX_FAILURES = 5            # per client address, per bucket: one ROUND of wrong tries
#: ⚠️ A CALLER'S WAIT GROWS WITH EACH ROUND, AND IS NOT A SETTING (owner, 2026-12-25: "after 5 wrong passcodes wait
#: twice as long each time… maybe start at 30sec"; the flat `pin_lockout_minutes`, 5 minutes for ever, is gone): 30 s
#: after the first five wrong tries, then 1min, 2min, 4min… up to a day. The right secret ends it, and each
#: AUTH_QUIET_SECONDS with no wrong try takes one round back. One address gets 60 tries in its first day (12 rounds),
#: then 5 a day; the bucket's own count below is what holds every address together.
AUTH_ROUND_SECONDS = 30
AUTH_ROUND_MAX_SECONDS = 86400
#: With no wrong try at all for this long, a caller's next wait is one step shorter again.
AUTH_QUIET_SECONDS = 86400
#: ⚠️ THE BUCKET'S OWN COUNT, FROM EVERY ADDRESS: A PLAIN COUNT AND ONE LOCK, NO OTHER STATE (owner, 2026-12-25: "no
#: need for any on-watch state… remove all the related code"). A guesser who changes address every five tries never
#: meets a caller's wait, so a bucket that gets this many wrong tries inside the window is locked for everyone for
#: AUTH_GLOBAL_LOCK_SECONDS, and its count starts again from nothing: the first mistyped passcode after a lock locks
#: nobody. ⚠️ MORE THAN ONE DEVICE CAN MAKE BEFORE ITS OWN WAIT STOPS IT: a single device mistyping reaches 20 wrong
#: tries in 4 minutes but 50 only after 4 hours of trying (review, 2026-12-25: at 20 one clumsy device locked the
#: profile for everyone for a day). 50 a day: every 4-digit passcode takes 200 days, each lock said in the owner's
#: Inbox. It was 50 in a week followed by locks that grew and a bucket "on watch" (about 10 a day), and before the
#: audit of 2026-12-25 a rate anyone could stay under (49 every quarter of an hour, every passcode in two days).
AUTH_GLOBAL_MAX_FAILURES = 50
AUTH_GLOBAL_WINDOW_SECONDS = 86400
AUTH_GLOBAL_LOCK_SECONDS = 86400
AUTH_TRACK_MAX_CLIENTS = 2048    # hard cap on tracked callers, PER BUCKET


def _round_max() -> int:
    """The number of rounds in a row at which a caller's wait reaches its ceiling: counted no further, so the way
    back down is never longer than that many quiet stretches."""
    n = 1
    while AUTH_ROUND_SECONDS * 2 ** (n - 1) < AUTH_ROUND_MAX_SECONDS:
        n += 1
    return n


def _round_seconds(rounds: int) -> int:
    """How long a caller waits after its `rounds`-th round of wrong tries in a row."""
    return min(AUTH_ROUND_SECONDS * 2 ** (max(1, rounds) - 1), AUTH_ROUND_MAX_SECONDS)


class SignInLimiter:
    """The brute-force limiter of every door that takes a secret, and the only holder of its counts.

    The interface: `wrong(bucket, ip)` charges one wrong secret (and answers the seconds of the lock it started
    for everyone, 0 for none), `right(bucket, ip)` forgets that caller's wrong tries, `own_wait(bucket, ip)` is how
    long this caller waits for its own wrong tries, `bucket_wait(bucket)` how long the bucket is locked for everyone,
    `wait(bucket, ip)` the stricter of the two. A bucket is a profile, SUPERADMIN or AGENT, created on first use.

    `clock`: the seconds every rule is counted in (a test moves its own). `on_lock(bucket, seconds)`: called ONCE
    for each lock that starts for everyone, never from the tries refused during it (the module's instance tells
    the owner there: _lock_started).

    The numbers are the module's AUTH_* above; `callers`, `tries` and `locked` are its state, written here alone.
    ⚠️ IN MEMORY: a restart of the add-on forgets them, which no caller can cause."""

    def __init__(self, clock=time.monotonic, on_lock=None) -> None:
        self._clock = clock
        self._on_lock = on_lock
        # (bucket, ip) -> {"count": wrong tries of the round being made, "last": the last wrong try, "rounds": rounds
        # of AUTH_MAX_FAILURES in a row, "until": when its wait ends, "quiet": the moment its quiet time is counted
        # from (the wait's end, or the last wrong try after it)}
        self.callers: dict = {}
        # A bucket's wrong tries from every address, newest last: TIMESTAMPS, NOT A COUNT. A bare count, aged by
        # nothing, once locked a villa out on the fiftieth mistyped passcode of its whole uptime. Only the tries
        # inside the window are kept; a lock empties them, and none is added while the bucket is locked.
        #
        # Keyed by BUCKET (a profile, SUPERADMIN or AGENT) and created on first use, so a new door needs no entry
        # here.
        self.tries: dict = defaultdict(list)
        self.locked: dict = {}                                   # bucket -> when its lock for everyone ends

    def wrong(self, bucket: str, ip: str) -> int:
        """Charge one wrong secret to this caller AND to the bucket's count from every address. The one write
        side: every door that takes a secret (passcode, superadmin code, agent token) calls this, `right` and the
        waits, nothing else. Answers the seconds of the lock this try STARTED for everyone, 0 when it started
        none; that lock is said once, here (on_lock)."""
        moment = self._clock()
        st = self.callers.setdefault((bucket, ip), {"count": 0, "last": 0.0, "rounds": 0, "until": 0.0, "quiet": 0.0})
        if moment >= st["until"]:                     # a try made during its own wait starts no round
            st.update(rounds=self._rounds(st, moment), count=st["count"] + 1, last=moment, quiet=moment)
            if st["count"] >= AUTH_MAX_FAILURES:
                st["rounds"] = min(st["rounds"] + 1, _round_max())
                st["until"] = st["quiet"] = moment + _round_seconds(st["rounds"])
                st["count"] = 0
        wait = self._note(bucket, moment)
        if wait and self._on_lock is not None:
            self._on_lock(bucket, wait)
        return wait

    def right(self, bucket: str, ip: str) -> None:
        """Forget only THIS caller's wrong tries and rounds. The bucket's count is left to leave its window by
        itself, so one correct entry cannot reset a distributed guess."""
        self.callers.pop((bucket, ip), None)

    def own_wait(self, bucket: str, ip: str) -> int:
        """Seconds THIS caller must wait for its own wrong tries, whatever the bucket's lock says."""
        return self._own_wait(bucket, ip, self._clock())

    def bucket_wait(self, bucket: str) -> int:
        """Seconds this BUCKET is locked for, from every address, or 0. ⚠️ A SET END: wrong tries let through
        meanwhile (the sidebar's) do not move it."""
        return self._bucket_wait(bucket, self._clock())

    def wait(self, bucket: str, ip: str) -> int:
        """Seconds this caller must wait, from whichever tier is stricter."""
        now = self._clock()
        return max(self._own_wait(bucket, ip, now), self._bucket_wait(bucket, now))

    def rounds(self, bucket: str, ip: str) -> int:
        """The rounds of wrong tries in a row this caller stands at now."""
        st = self.callers.get((bucket, ip))
        return self._rounds(st, self._clock()) if st is not None else 0

    def _own_wait(self, bucket: str, ip: str, now: float) -> int:
        self._prune(now)
        st = self.callers.get((bucket, ip))
        remaining = st["until"] - now if st is not None else 0
        return int(remaining) + 1 if remaining > 0 else 0

    @staticmethod
    def _rounds(st: dict, now: float) -> int:
        """The rounds in a row a caller stands at: one fewer for each quiet stretch since its wait ended or its last
        wrong try after it."""
        if now < st["until"]:
            return st["rounds"]
        return max(0, st["rounds"] - int((now - st["quiet"]) // AUTH_QUIET_SECONDS))

    def _bucket_wait(self, bucket: str, now: float) -> int:
        remaining = self.locked.get(bucket, 0.0) - now
        return int(remaining) + 1 if remaining > 0 else 0

    def _note(self, bucket: str, moment: float) -> int:
        """Record one wrong try against a bucket, from any source address. Answers the seconds of the lock this try
        STARTED, 0 when it started none."""
        if self._bucket_wait(bucket, moment):
            return 0                                  # already locked: a try let through (the sidebar's) starts nothing
        hits = self.tries[bucket]
        hits[:] = [t for t in hits if moment - t < AUTH_GLOBAL_WINDOW_SECONDS] + [moment]
        if len(hits) < AUTH_GLOBAL_MAX_FAILURES:
            return 0
        hits.clear()                                  # the count starts again once the lock is over
        self.locked[bucket] = moment + AUTH_GLOBAL_LOCK_SECONDS
        return AUTH_GLOBAL_LOCK_SECONDS

    def _prune(self, now: float) -> None:
        """Drop the callers and the bucket tries that no rule reads any more, and hard-trim if still oversized.
        Nothing here reads a file or a setting: this runs on the auth path, on the same event loop as every camera
        stream, driven by the one request an attacker controls."""
        # a caller is forgotten once its wait is over, its rounds are all taken back and its unfinished round is a
        # quiet stretch old
        for key in [k for k, st in self.callers.items()
                    if now >= st["until"] and self._rounds(st, now) == 0
                    and now - st["last"] > AUTH_QUIET_SECONDS]:
            self.callers.pop(key, None)
        for hits in self.tries.values():
            hits[:] = [t for t in hits if now - t < AUTH_GLOBAL_WINDOW_SECONDS]
        for bucket in [b for b, until in self.locked.items() if until <= now]:
            del self.locked[bucket]
        if len(self.callers) > AUTH_TRACK_MAX_CLIENTS:
            # Oldest-first eviction, EACH BUCKET WITHIN ITS OWN CAP: the table was one for every door, so a flood of
            # wrong Agent tokens from many addresses pushed a passcode's lock out early. Evicting a still-waiting
            # caller of the flooded bucket is acceptable: the bucket's own count remains, and the alternative
            # (unbounded growth) is a memory-exhaustion vector that is strictly worse.
            per_bucket = defaultdict(list)
            for key, st in self.callers.items():
                per_bucket[key[0]].append((st["last"], key))
            for held in per_bucket.values():
                for _, key in sorted(held)[:max(0, len(held) - AUTH_TRACK_MAX_CLIENTS)]:
                    self.callers.pop(key, None)


def _session_ttl() -> int:
    """How long a signed-in profile stays signed in, in seconds."""
    return opt("session_days") * 86400


#: How long the Facility record is kept, in days — its photos, repaired faults, work done and money spent; 0 keeps them
#: for ever. The villa's shared setting `recordsKeptDays` (device-config.json), set by the owner in Advanced Settings ›
#: System (owner, 2026-10-20: "more a setting that shall be available to set in the UI"; the add-on option
#: evidence_retention_days until 2.496.454). Its default and bounds are its row in villa-settings.json, the one the app
#: reads too (src/config/villaSettings.ts).
def _load_villa_settings() -> dict:
    """THE VILLA'S SETTINGS, WRITTEN DOWN ONCE (architecture review round 17): /usr/share/vesta/villa-settings.json, each
    single-value setting's kind, default and bounds, the full-screen seconds' bounds, the keys an older Kiosk stored
    and their examples. The app builds its defaults from the same rows; this server read copies of them (a ceiling
    written here as a literal could drift from the app's). Unreadable: {} (see _villa_row: nothing is deleted on it)."""
    return _load_vesta_table("villa-settings.json", "the records are kept for ever and the villa's file is not migrated")


VILLA_SETTINGS_TABLE = _load_villa_settings()


def _villa_row(name: str) -> dict:
    """One row of the table (`settings.<name>`, or a top-level object such as `fullScreenSeconds`); {} when unreadable."""
    table = VILLA_SETTINGS_TABLE if isinstance(VILLA_SETTINGS_TABLE, dict) else {}
    settings = table.get("settings") if isinstance(table.get("settings"), dict) else {}
    row = settings.get(name, table.get(name))
    return row if isinstance(row, dict) else {}


def _records_kept_option() -> Option:
    """The records' days as an option row, from the table. ⚠️ AN UNREADABLE TABLE KEEPS EVERYTHING: default and ceiling
    0, for ever, as for an unreadable settings file (_evidence_retention_days) — this decides what is DELETED."""
    row = _villa_row("recordsKeptDays")
    if not all(isinstance(row.get(k), int) and not isinstance(row.get(k), bool) for k in ("default", "min", "max")):
        return Option("int", 0, 0, 0)
    return Option("int", row["default"], row["min"], row["max"])


RECORDS_KEPT_DAYS = _records_kept_option()


def _evidence_retention_days() -> int:
    """Age at which an evidence photo and the records are deleted. 0 disables the sweep — for an operator whose own
    retention obligation outlives any default we could pick. Referenced-photo garbage collection is unaffected either
    way: this is about age, not about whether anything still points at the file.

    ⚠️ AN UNREADABLE SETTINGS FILE KEEPS EVERYTHING (0). This decides what is DELETED: falling back to the default
    while the file cannot be read would delete, under an owner's "keep for ever", what that owner chose to keep. Not
    stored, or not a number: the default, clamped like an option."""
    return _villa_setting("recordsKeptDays")


def _records_kept_days(raw) -> int:
    """A stored `recordsKeptDays`, clamped like an option; not stored (NOT_STORED) or not a number: the default."""
    if isinstance(raw, bool) or raw is NOT_STORED:
        return RECORDS_KEPT_DAYS.default
    try:
        value = int(raw)
    except (TypeError, ValueError):
        return RECORDS_KEPT_DAYS.default
    return max(RECORDS_KEPT_DAYS.lo, min(RECORDS_KEPT_DAYS.hi, value))


def _telemetry_max_events() -> int:
    """How many diagnostic events the ring keeps."""
    return opt("telemetry_max_events")


#: The Supervisor's own network, the same on every install: the apps of this host and its Ingress gateway (nginx's
#: `geo $vk_ingress` names that one address). Its first address is the host's side of it.
SUPERVISOR_NETWORK = ipaddress.ip_network("172.30.32.0/23")


def _forwards_for_others(peer: str) -> bool:
    """Whether `peer` (X-VK-Peer) is an app of this host: the Ingress gateway, a tunnel or a reverse proxy
    installed beside us, which each APPEND the address they accepted to X-Forwarded-For. ⚠️ NOT THE NETWORK'S FIRST
    ADDRESS: that is how everything arriving through the host's published port may look, a phone on the Wi-Fi
    calling it directly included, and that caller writes the header itself."""
    try:
        ip = ipaddress.ip_address(peer)
    except ValueError:
        return False
    return ip in SUPERVISOR_NETWORK and ip != SUPERVISOR_NETWORK.network_address + 1


def _client_ip(request: web.Request) -> str:
    """The key of a caller's lockout bucket: `<peer>`, or `<peer>|<last hop>` behind an app of this host.

    The peer is X-VK-Peer, which nginx sets from the socket it accepted (and overwrites, like X-VK-Ingress: see
    snippets/backend-proxy.conf). The last hop is the LAST address in X-Forwarded-For, the one the gateway in
    front of us appended: Home Assistant's Ingress appends the browser it authed, a tunnel's edge the true client.

    ⚠️ THE HEADER COUNTS ONLY BEHIND SUCH A GATEWAY (_forwards_for_others). nginx passes X-Forwarded-For through
    as sent, so on the direct port it is the caller's own words: a new value at each try was a new bucket, and the
    five-wrong-tries rule never fired (security audit, 2026-12-25). Everyone else is told apart by the peer alone.
    Before that it was the FIRST hop, with which five wrong passcodes "from" the owner's address locked the
    owner out (2.496.206).

    ⚠️ AN ADDRESS, OR NOTHING: a last hop that is no address names no bucket, and an IPv6 one is its /64 (one
    line holds 2^64 addresses, each a fresh bucket otherwise)."""
    peer = (request.headers.get("X-VK-Peer") or str(request.remote or "?")).strip()[:45]
    if not _forwards_for_others(peer):
        return peer
    fwd = request.headers.get("X-Forwarded-For", "")
    try:
        hop = ipaddress.ip_address(fwd.rsplit(",", 1)[-1].strip())
    except ValueError:
        return peer
    if hop.version == 6:
        hop = ipaddress.ip_network((hop, 64), strict=False).network_address
    return f"{peer}|{hop}"


def _configured_pin(role: str) -> str:
    """The valid configured PIN for a role, or "" when unset/malformed.

    A malformed value (schema bypass via a hand-edited options.json) is
    treated as unset rather than comparable — never let a weird value widen
    what a submitted string could match.
    """
    return opt(PIN_OPTION[role])


def _configured_superadmin_pin() -> str:
    """The configured 6-digit superadmin code, or "" when unset/malformed.

    Empty means the whole capability is OFF: no elevation can be minted, so no
    destructive delete can be authorised by anyone. That is the default."""
    return opt(SUPERADMIN_PIN_OPTION)


def _mint_elevation(writes: int = 1) -> str:
    """One token authorising `writes` destructive writes (1 to ELEVATION_MAX_WRITES): the records ONE hold names,
    a card's tickets and its messages. Each write spends one; the last one spends the token."""
    now = time.monotonic()
    for tok in [t for t, (exp, _) in _elevation_tokens.items() if exp <= now]:
        _elevation_tokens.pop(tok, None)
    # Bound the dict: a caller who elevates repeatedly without spending the
    # tokens must not be able to grow it without limit.
    if len(_elevation_tokens) >= ELEVATION_MAX_OUTSTANDING:
        for tok, _ in sorted(_elevation_tokens.items(), key=lambda kv: kv[1][0])[:8]:
            _elevation_tokens.pop(tok, None)
    token = secrets.token_urlsafe(24)
    _elevation_tokens[token] = [now + ELEVATION_TTL_SECONDS, max(1, min(ELEVATION_MAX_WRITES, writes))]
    return token


def _consume_elevation(token) -> bool:
    """Spend one of a token's writes. The last one removes it, so a replayed
    write is rejected exactly like one that never elevated."""
    if not isinstance(token, str) or not token:
        return False
    held = _elevation_tokens.get(token)
    if held is None:
        return False
    if held[0] <= time.monotonic():
        _elevation_tokens.pop(token, None)
        return False
    held[1] -= 1
    if held[1] <= 0:
        _elevation_tokens.pop(token, None)
    return True


def _joined_duration(seconds: int) -> str:
    """A duration as a person reads it: "30s", "15min", "1h 30min", "24h"."""
    hours, rest = divmod(int(seconds), 3600)
    minutes, secs = divmod(rest, 60)
    parts = [f"{n}{unit}" for n, unit in ((hours, "h"), (minutes, "min"), (secs, "s")) if n]
    return " ".join(parts) or "0s"


def _lock_words(bucket: str) -> tuple | None:
    """What a locked bucket is called on screen and what its secret is called, or None for a door no person
    types at (the Agent's: its right token is never refused, so nothing is locked for anyone)."""
    if bucket == SUPERADMIN:
        return "Superadmin code", "code"
    label = ((ROLES_TABLE.get("profiles") or {}).get(bucket) or {}).get("label")
    return (f"{label} profile", "passcode") if bucket in AUTH_ROLES and label else None


def _lock_notice(bucket: str, wait: int) -> str | None:
    """The notice VESTA shows when a bucket is locked for everyone, in the announcements' own layout. Pure."""
    words = _lock_words(bucket)
    if words is None:
        return None
    door, secret = words
    return (f"<b>{door} locked for {_joined_duration(wait)}. Too many wrong {secret}s.</b>\n"
            f"<blockquote>The right {secret} is refused too until the lock ends. Devices already signed in keep "
            f"working, and so does the sidebar of the villa's system. Restarting VESTA ends the lock.</blockquote>")


_lock_tellings: set = set()


def _lock_started(bucket: str, wait: int) -> None:
    """A bucket was just locked for every caller: said ONCE per lock. A line in the add-on's log, an event in the
    diagnostics ring, and (for a door a person types at) a notice in VESTA's Inbox, one card per door, rewritten
    at each further lock. Never from the tries refused during the lock: they start none."""
    print(f"[supervisor-proxy] WARNING: too many wrong tries, {bucket} is locked for every caller "
          f"for {_joined_duration(wait)}", flush=True)
    try:
        task = asyncio.get_running_loop().create_task(_tell_lock(bucket, wait))
    except RuntimeError:        # no loop: the limiter driven by value (tests), nothing to store into
        return
    _lock_tellings.add(task)
    task.add_done_callback(_lock_tellings.discard)


async def _tell_lock(bucket: str, wait: int) -> None:
    try:
        await TELEMETRY_RING.append({"kind": "lock", "bucket": bucket, "seconds": wait, "role": "server",
                                     "at": datetime.now(timezone.utc).isoformat(timespec="seconds")},
                                    _telemetry_max_events())
        if notice := _lock_notice(bucket, wait):
            event = {"event_type": ANNOUNCEMENT_EVENT, "data": {"message": notice, "key": f"sign-in-lock:{bucket}"}}
            # ⚠️ THE ADMINISTERING PROFILE'S ALONE (`profile`, announcements_handler): it would tell a guesser signed
            # in as Guest that the lock worked and how it grows.
            for reader in (r for r in AUTH_ROLES if _may(r, "administer")):
                if _announcement_record(event, 0) is not None:
                    await ANNOUNCED.add(lambda seq, reader=reader: {**_announcement_record(event, seq), "profile": reader},
                                        _announcements_with)
    except Exception as exc:  # noqa: BLE001  (telling must never break the door that locked)
        print(f"[supervisor-proxy] the lock of {bucket} was not told ({type(exc).__name__})", flush=True)


#: THE sign-in limiter of this process: every door that takes a secret (a passcode, the superadmin code, the Agent's
#: token) asks it and tells it, and nothing else holds a count.
SIGN_IN = SignInLimiter(on_lock=_lock_started)


def _profile_enabled(role: str, ingress: bool) -> bool:
    """Whether a profile can be entered from where the caller stands.

    A passcode enables a profile anywhere. Without one, only the Guest profile
    is open — and only through Home Assistant's own sign-in (Ingress), where
    the person has already proved who they are. On the direct port and the
    tunnel an empty guest passcode used to mean "anyone who finds the hostname
    may open the doors" (2.496.207). The option text said so; it was still the
    wrong default for a hostname that is one guess away."""
    if _configured_pin(role):
        return True
    return role == "guest" and ingress


def _profile_disabled_text(role: str) -> str:
    if role == "guest":
        return ("The Guest profile has no passcode set, so it can only be opened "
                "from inside Home Assistant.")
    return f"the {role} profile has no PIN configured"


async def auth_roles_handler(request: web.Request) -> web.Response:
    """Report which profiles require a passcode and which can be entered from
    here at all — booleans only, no secrets."""
    ingress = _is_ingress(request)
    return web.json_response({"roles": {
        r: {"pinRequired": bool(_configured_pin(r)), "enabled": _profile_enabled(r, ingress)}
        for r in AUTH_ROLES}})


async def auth_session_handler(request: web.Request) -> web.Response:
    """Which profile this browser's session cookie is already signed in as, if
    any — so a returning device stops re-asking for a passcode it has already
    answered.

    The kiosk used to keep the active profile in the browser's sessionStorage
    only. That dies whenever the PWA's document is torn down, which on Android
    is CONSTANT (the OS evicts a backgrounded PWA and relaunches it fresh), so
    every relaunch showed the passcode pad again even though the signed
    vk_session cookie was still perfectly valid and still authorizing every
    API call the app makes. Field telemetry measured that redundant re-entry
    at 2.4-3.1s per launch — more than the villa's entire load.

    Deliberately reads the COOKIE ONLY (_session_role), never _role_for():
    _role_for treats any Ingress request as owner-equivalent, and reusing it
    here would mean nobody browsing through the HA sidebar could ever see the
    profile picker or use the kiosk as a guest — the session would silently
    resolve to owner for everyone. Null here just means "show the picker".

    No authorization check on purpose: an unauthorized caller is precisely the
    one that must receive null, and this discloses nothing the caller's own
    cookie doesn't already state. Expiry is the cookie's own — an operator
    shortens the leash with the existing `session_days` option rather than a
    second, competing setting here."""
    return web.json_response({"role": _session_role(request.cookies.get(SESSION_COOKIE))})


async def auth_elevate_handler(request: web.Request) -> web.Response:
    """Exchange the superadmin code for ONE elevation token.

    Deliberately not a login: no session is minted or changed, so there is no
    such thing as "being" superadmin and nothing to forget to sign out of. The
    token authorises the `writes` destructive writes of the one hold the code
    was asked for (default 1, at most ELEVATION_MAX_WRITES), spent one by one.

    Rate-limited on the same two-tier limiter as the profile PINs (per client
    IP and globally), and requires an already-authorized session — the code is
    an extra factor on top of a normal profile, never a way in from nothing."""
    configured = _configured_superadmin_pin()
    if not configured:
        # Capability disabled (no code set). Say so plainly: this is an
        # operator configuration state, not a wrong-code answer, and pretending
        # otherwise sends someone hunting for a code that does not exist.
        return web.json_response(
            {"error": "Superadmin actions are not enabled on this installation."},
            status=403)

    # ⚠️ THE BODY IS READ BEFORE THE WAIT IS ASKED (review, 2026-12-25): read between the ask and the charge, several
    # requests sent at once were each let through the ask and each compared. Nothing is awaited from here to the charge.
    body = await _json_object(request)
    if isinstance(body, web.Response):
        return body
    ip = _client_ip(request)
    # the villa's sidebar is outside this door's lock too, as on /auth/verify: the owner's way in while a stranger
    # keeps the code locked (its own five wrong tries still make it wait)
    wait = SIGN_IN.own_wait(SUPERADMIN, ip) if _is_ingress(request) else SIGN_IN.wait(SUPERADMIN, ip)
    if wait > 0:
        return web.json_response({"error": "too many attempts", "retryAfter": wait},
                                 status=429)
    submitted = str(body.get("pin", "") or "")
    if not hmac.compare_digest(submitted, configured):
        # ⚠️ SUPERADMIN, NOT THE SESSION'S ROLE. This handler is reached by an
        # owner or a facility manager, so `role` here is theirs — recording a
        # wrong SUPERADMIN code against it would both blame the wrong bucket
        # and leave the superadmin tier never accumulating at all.
        SIGN_IN.wrong(SUPERADMIN, ip)
        return web.json_response({"error": "incorrect code"}, status=401)
    SIGN_IN.right(SUPERADMIN, ip)
    writes = body.get("writes", 1)
    writes = writes if isinstance(writes, int) and not isinstance(writes, bool) else 1
    return web.json_response({"token": _mint_elevation(writes),
                              "expiresIn": ELEVATION_TTL_SECONDS})


# Collections in the FM document whose records are individually addressable by
# `id`. Kept here (not imported from the frontend) because the server must be
# able to tell "a record was removed" on its own — a rule that only the client
# knows is not a rule. Equal to fm-records.json's "collections" (the app reads
# that; tests/proxy-rules.py fails when the two differ) — a literal, not a
# load, because an unreadable table must not empty it (see _load_fm_records).
FM_RECORD_COLLECTIONS = ("schedules", "completions", "costs", "tickets", "savedDocuments")

# The subset whose records are EVIDENCE of something that happened: a fault
# that was raised, money that was spent, work that was signed off. Those are
# what an audit rests on, so destroying one needs the superadmin code.
#
# The other two are deliberately NOT protected. A schedule is a plan, not a
# record — deleting it changes what is due next week and destroys no history
# (the completions it produced survive). A saved document is a snapshot that
# can be regenerated from the records it was built from. Both already have
# plain delete buttons that owner/ops use as routine housekeeping; putting a
# code in front of those would be friction bought with nothing.
FM_PROTECTED_COLLECTIONS = ("completions", "costs", "tickets")


# ── HOW LONG A CLOSED FAULT IS KEPT ─────────────────────────────────────────
# Until 2.496.342 a fault was kept FOREVER: the VESTA Agent raises and clears
# several a day, the whole record is one document with a 4 MB cap
# (FM_DATA_MAX_BYTES), so the list grew until every write would be refused
# (owner, 2026-10-14: "I hope it's not growing indefinitely?").
#
# Two windows, both counted from the fault's last resolution:
#   * closed with NO work done (its last resolving step is kind "cleared": the
#     Kiosk's "Close", the agent clearing a problem that went away) —
#     FM_CLEARED_FAULT_RETENTION_DAYS. It evidences nothing that happened.
#   * repaired — as long as its photos (_evidence_retention_days), the window
#     the owner sets in Advanced Settings; 0 there keeps them for ever.
# A close written before steps carried a kind falls in the second, longer
# window: kept too long is the safe direction.
#
# ⚠️ THE SERVER EXPIRES, NOBODY DELETES. Applied to the stored document AND to
# every write before the guards judge it (the stores' `tidy`), so an expired
# fault is never "removed by" a write (no superadmin code; the agent's
# no-delete rule untouched), and a stale copy sent back cannot resurrect it.
FM_CLEARED_FAULT_RETENTION_DAYS = 90


def _fm_ticket_window(ticket) -> tuple[float, int] | None:
    """(when this fault was closed, the days it is kept after: 0 for ever), or None for one that is not closed or
    whose closing cannot be dated: THE reading of a fault's window, for whether it expired and for when it will."""
    if not isinstance(ticket, dict) or ticket.get("status") != "resolved":
        return None
    last = _fm_last_resolution(ticket)
    resolved_at = _iso_epoch(last.get("at")) if last else None
    if resolved_at is None:
        resolved_at = _iso_epoch(ticket.get("resolvedAt"))
    if resolved_at is None:
        return None                       # cannot tell when: kept
    return resolved_at, FM_CLEARED_FAULT_RETENTION_DAYS if last and _fm_cleared_step(last) else _evidence_retention_days()


def _fm_ticket_expired(ticket, now: float) -> bool:
    """True when this closed fault is past its retention window."""
    window = _fm_ticket_window(ticket)
    return window is not None and window[1] > 0 and now - window[0] > window[1] * 86400


# ⚠️ HOW A FAULT WAS CLOSED: THE APP'S ANSWER, NOT A COPY (architecture review, 2026-10-15). This took the last step
# saying "resolved" in list order — a title change or a Telegram line written after the close carries "resolved" too,
# so a cleared Wi-Fi blip renamed afterwards was kept the full evidence window instead of 90 days. The same reading as the app's
# fmEngine.lastResolution / isClearedStep, from the same lists (agent-contract.json ticketUpdate).
def _fm_last_resolution(ticket):
    """The step that last resolved `ticket`: of the steps that change its status, in time order."""
    table = AGENT_CONTRACT_TABLE.get("ticketUpdate") or {}
    skip = set(table.get("notStatusChanges") or ())
    steps = [(i, u) for i, u in enumerate(ticket.get("updates") or [])
             if isinstance(u, dict) and u.get("status") and u.get("kind") not in skip]
    steps.sort(key=lambda p: (_iso_epoch(p[1].get("at")) or 0.0, p[0]))
    done = [u for _, u in steps if u.get("status") == "resolved"]
    return done[-1] if done else None


def _fm_cleared_step(step) -> bool:
    """A close with no work done: kind "cleared", or — written before kinds — one of the agreement's notes."""
    if step.get("kind"):
        return step.get("kind") == "cleared"
    table = AGENT_CONTRACT_TABLE.get("ticketUpdate") or {}
    note = str(step.get("note") or "")
    return note in (table.get("clearedNotes") or ()) or note.startswith(tuple(table.get("clearedNotePrefixes") or ()))


def _fm_retention() -> dict:
    """The windows above, as the app reads them beside the record (`retention` on GET /fm-data): its Tickets
    figures name the period the record still holds, never a copy of these numbers (architecture review, 2026-10-19:
    "Resolved (all time)" counted only what had not expired yet). Days; 0 = kept for ever. `recordsDays` is the
    window of completions and costs (_fm_expire) — the repaired fault's, said under its own name."""
    days = _evidence_retention_days()
    return {"retention": {"clearedDays": FM_CLEARED_FAULT_RETENTION_DAYS, "repairedDays": days, "recordsDays": days}}


# ── AND HOW LONG WORK DONE AND MONEY SPENT ARE KEPT (owner, 2026-10-20) ─────
# Completions (work signed off) and costs (money spent) were kept FOREVER while closed faults expired: "It shouldn't
# be kept forever: apply the same consistent retention policy". They are records of work done, so they take the
# repaired fault's window — _evidence_retention_days, counted from their own date (`at`); 0 keeps them for ever. Two
# completions are kept past it, because what they answer still matters: a scheduled task's LATEST completion (its
# next due date is counted from it: a task every 2 years must not read "never done") and one tied to a fault the
# record still holds (the fault and the work that fixed it go together).
def _fm_dated_expired(rec, now: float, days: int) -> bool:
    """True when this dated record (a completion, a cost) is past `days` — never when its date cannot be read."""
    at = _iso_epoch(rec.get("at")) if isinstance(rec, dict) else None
    return days > 0 and at is not None and now - at > days * 86400


def _fm_expire(doc, now: float | None = None, judged=None):
    """The Facility record without the closed faults, completions and costs past their window.

    `judged`: a record this same `now` already expired (a PUT's stored copy). A fault equal to the one it kept under
    the same id is kept without reading its steps again, so a save reads each fault's steps once, not twice (owner,
    2026-12-18: "Each save to the VESTA UI is slow"). The answer is the same: a fault's expiry depends on it and `now`
    alone."""
    if not isinstance(doc, dict):
        return doc
    now = time.time() if now is None else now
    out = dict(doc)
    if isinstance(doc.get("tickets"), list):
        kept = _fm_by_id(judged, "tickets") if isinstance(judged, dict) else {}

        def expired(t) -> bool:
            if isinstance(t, dict) and (was := kept.get(str(t.get("id")))) is not None and (was is t or was == t):
                return False
            return _fm_ticket_expired(t, now)

        out["tickets"] = [t for t in doc["tickets"] if not expired(t)]
    days = _evidence_retention_days()
    if isinstance(doc.get("completions"), list):
        held = {t.get("id") for t in out.get("tickets") or () if isinstance(t, dict)}
        latest: dict = {}
        for c in doc["completions"]:
            if isinstance(c, dict) and c.get("scheduleId") and _iso_epoch(c.get("at")) is not None:
                best = latest.get(c["scheduleId"])
                if best is None or _iso_epoch(c["at"]) > _iso_epoch(best.get("at")):
                    latest[c["scheduleId"]] = c
        keep_ids = {id(c) for c in latest.values()}
        out["completions"] = [c for c in doc["completions"]
                              if not _fm_dated_expired(c, now, days) or id(c) in keep_ids
                              or (isinstance(c, dict) and c.get("ticketId") and c.get("ticketId") in held)]
    if isinstance(doc.get("costs"), list):
        out["costs"] = [k for k in doc["costs"] if not _fm_dated_expired(k, now, days)]
    changed = any(isinstance(doc.get(k), list) and len(out[k]) != len(doc[k]) for k in ("tickets", "completions", "costs"))
    return out if changed else doc


def _fm_kept_until(kept, now: float) -> float:
    """The moment the next record of `kept` (what _fm_expire kept at `now`) passes its window: until then the same
    file and the same records-kept days give the same record (_store_get_handler `stands`). A fault's is its closing
    plus its days, a completion's and a cost's their date plus the days. A date already passed is not one: that record
    is kept for another reason (a task's latest completion, a fault's work), which only a fault's going or a write
    changes. Nothing dated: never."""
    if not isinstance(kept, dict):
        return math.inf
    days = _evidence_retention_days()
    windows = [_fm_ticket_window(t) for t in kept.get("tickets") or () if isinstance(kept.get("tickets"), list)]
    windows += [(_iso_epoch(r.get("at")), days) for name in ("completions", "costs") if isinstance(kept.get(name), list)
                for r in kept[name] if isinstance(r, dict)]
    return min((at + d * 86400 for at, d in filter(None, windows)
                if at is not None and d > 0 and at + d * 86400 >= now - HELD_MARGIN_S), default=math.inf)


# A guest may append at most this many reports in one write. One is the normal
# case; the cap only exists so a scripted session cannot bulk-fill the store.
FM_GUEST_MAX_NEW_TICKETS = 3
# ⚠️ AND A REPORT HAS A SIZE, AND THE PILE OF THEM AN END (security audit K1-6, 2026-12-25): three reports per write,
# of any length and as many writes as wanted, let one scripted guest session bring the record to its cap
# (FM_DATA_MAX_BYTES), after which nobody's save was accepted. One guest report, stored, is at most this many bytes
# (the app's own, with its text and photo ids, is a few hundred), and at most this many guest reports wait open at once.
FM_GUEST_REPORT_MAX_BYTES = 20_000
FM_GUEST_MAX_OPEN_REPORTS = 20
# The same question for every writer: ONE record (a fault with its whole history, a cost, a completion) is at most
# this many bytes, so a single entry can never fill the record by itself. Judged like every other rule of a record
# (_fm_record_errors): only a write that MAKES a record too large is refused, one already stored is not held against it.
FM_RECORD_MAX_BYTES = 200_000
# ...and names at most this many files of one kind (its photos, its documents), their sizes together at most this.
FM_RECORD_MAX_FILES = 100
#: what a person calls each kind of file a record names
FM_EVIDENCE_WORDS = {"photoIds": "photos", "documentIds": "documents"}
FM_RECORD_MAX_FILE_BYTES = 100_000_000


def _fm_record_bytes(record) -> int:
    """One record's size as the store writes it."""
    return len(json.dumps(record, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))


# ── THE FACILITY RECORD'S CHANGE MODULE ─────────────────────────────────────
# Three doors write the Facility record — a guest's report, owner/ops at work,
# the VESTA Agent — and each used to re-derive "what did this write change?"
# on its own (removed ids, dropped photos, unknown keys; the id index and the
# photo walk existed twice). And nothing on the server said what a VALID
# record is, so the agent's door could store a fault marked resolved with no
# resolution date, a cost whose amount is text, or a completion tied to
# nothing (2.496.223).
#
# Now one classifier (_fm_classify) says what a write changes, one validator
# (_fm_record_errors) says what is wrong with a record, and each door is a
# short POLICY on top: the guest may only append a report, deleting evidence
# needs the superadmin code, the agent may delete nothing.
#
# ⚠️ ONLY NEW PROBLEMS ARE REFUSED. A record already stored with a problem is
# not this write's fault: refusing every later write over it would lock the
# owner out of their own record. A write is refused for a problem the record
# did not have before it (_FmChange.invalid holds only those).

def _fm_by_id(doc, name: str) -> dict:
    """{id: record} for one collection — the ONE index every rule uses."""
    items = doc.get(name) if isinstance(doc, dict) else None
    return {str(it.get("id")): it for it in items
            if isinstance(it, dict) and it.get("id") not in (None, "")} if isinstance(items, list) else {}


def _fm_ids(doc) -> dict:
    """{collection: {id, ...}} for whatever this document actually contains."""
    return {name: set(_fm_by_id(doc, name)) for name in FM_RECORD_COLLECTIONS}


# THE KINDS OF EVIDENCE a record points at: its field → the file each id names in the evidence store. A photo
# (photoIds, a JPEG) and — since 2.496.326 — a document (documentIds, an HTML page: the VESTA Agent's investigation
# report on the fault it raised; owner, 2026-10-11). ONE walk, ONE sweep for both: a document nothing points at any
# more (its fault deleted by the superadmin) is deleted exactly as a photo is.
FM_EVIDENCE_KINDS = (("photoIds", ".jpg"), ("documentIds", ".html"))


def _fm_record_evidence_ids(record, field: str) -> set:
    """Every id of one kind (`field`) one record points at, its per-stage updates included — the ONE evidence walk.
    A fault's per-stage updates carry their own photos (see FmTicketUpdate); missing those would delete a live one."""
    ids = set()
    if not isinstance(record, dict):
        return ids
    if isinstance(record.get(field), list):
        ids.update(str(p) for p in record[field])
    if isinstance(record.get("updates"), list):
        for u in record["updates"]:
            if isinstance(u, dict) and isinstance(u.get(field), list):
                ids.update(str(p) for p in u[field])
    return ids


def _fm_record_photo_ids(record) -> set:
    """Every photo one record points at (_fm_record_evidence_ids)."""
    return _fm_record_evidence_ids(record, "photoIds")


def _fm_referenced_evidence_ids(doc, field: str) -> set:
    """Every evidence id of one kind the document still points at, anywhere."""
    ids = set()
    if not isinstance(doc, dict):
        return ids
    for name in FM_RECORD_COLLECTIONS:
        items = doc.get(name)
        if isinstance(items, list):
            for it in items:
                ids |= _fm_record_evidence_ids(it, field)
    return ids


def _fm_referenced_photo_ids(doc) -> set:
    """Every evidence photo id the document still points at, anywhere."""
    return _fm_referenced_evidence_ids(doc, "photoIds")


# THE FACILITY RECORD'S VOCABULARY: /usr/share/vesta/fm-records.json (the
# roles.json precedent) — a fault's statuses, a cost's categories and the
# record collections, read here AND by the app (src/fm/fmTypes.ts), so the
# words the kiosk writes and the words this server accepts cannot drift apart.
# tests/proxy-rules.py and tests/oracles/fm_records.mjs hold both sides to it.
#
# FAIL CLOSED: unreadable, there are no valid statuses or categories, so every
# new or edited fault and cost is refused as invalid — never everything
# accepted. FM_RECORD_COLLECTIONS above stays a literal ON PURPOSE: an empty
# collection list would make the protected-record and guest-shape guards see
# nothing removed or changed, which fails OPEN. The test pins it to the table.
def _load_fm_records() -> dict:
    return _load_vesta_table("fm-records.json", "every new or edited fault and cost is refused")


FM_RECORDS_TABLE = _load_fm_records()


def _fm_words(key: str) -> tuple:
    """One list of words from the table; anything but a list of strings is none."""
    words = FM_RECORDS_TABLE.get(key) if isinstance(FM_RECORDS_TABLE, dict) else None
    return tuple(words) if isinstance(words, list) and all(isinstance(w, str) for w in words) else ()


FM_TICKET_STATUSES = _fm_words("ticketStatuses")
FM_COST_CATEGORIES = _fm_words("costCategories")


def _fm_record_errors(name: str, record) -> set:
    """What is wrong with one record of collection `name` — empty when valid.

    The rules the app's own code always meets (src/fm/fmEngine.ts), so a
    kiosk write never trips them; they exist for a writer that is not the
    kiosk. Each is a sentence a person can act on."""
    if not isinstance(record, dict):
        return {"is not an object"}
    errors = set()
    if record.get("id") in (None, ""):
        errors.add("has no id")
    if "photoIds" in record and not (isinstance(record["photoIds"], list)
                                     and all(isinstance(p, str) for p in record["photoIds"])):
        errors.add("photoIds is not a list of photo ids")
    if "documentIds" in record and not (isinstance(record["documentIds"], list)
                                        and all(isinstance(p, str) for p in record["documentIds"])):
        errors.add("documentIds is not a list of document ids")
    if _fm_record_bytes(record) > FM_RECORD_MAX_BYTES:
        errors.add(f"holds too much text (more than {FM_RECORD_MAX_BYTES // 1000} kB): shorten its notes")
    for field, ext in FM_EVIDENCE_KINDS:
        ids = _fm_record_evidence_ids(record, field)
        if len(ids) > FM_RECORD_MAX_FILES:
            errors.add(f"has more than {FM_RECORD_MAX_FILES} {FM_EVIDENCE_WORDS[field]}: remove some, or open a new one")
        elif _evidence_bytes(ids, ext) > FM_RECORD_MAX_FILE_BYTES:
            errors.add(f"has {FM_EVIDENCE_WORDS[field]} larger than {FM_RECORD_MAX_FILE_BYTES // 1_000_000} MB together: "
                       f"remove some, or open a new one")
    if name == "tickets":
        if record.get("status") not in FM_TICKET_STATUSES:
            errors.add(f"status is not one of {', '.join(FM_TICKET_STATUSES)}")
        # withTicketPatch / withTicketAdvanced stamp it on the way in; the
        # time-to-resolve figures rest on it.
        if record.get("status") == "resolved" and not (
                isinstance(record.get("resolvedAt"), str) and record["resolvedAt"]):
            errors.add("is resolved with no resolvedAt")
    elif name == "costs":
        amount = record.get("amountIdr")
        if isinstance(amount, bool) or not isinstance(amount, (int, float)) \
                or amount != amount or amount in (float("inf"), float("-inf")) or amount < 0:
            errors.add("amountIdr is not a number of zero or more")
        if record.get("category") not in FM_COST_CATEGORIES:
            errors.add(f"category is not one of {', '.join(FM_COST_CATEGORIES)}")
    elif name == "completions":
        # A completion answers a schedule OR a fault (withTicketAdvanced files
        # scheduleId "" with a ticketId); tied to neither it evidences nothing.
        if not record.get("scheduleId") and not record.get("ticketId"):
            errors.add("is tied to no schedule and no fault")
    return errors


class _FmChange:
    """What one write does to the Facility record. Built by _fm_classify."""
    __slots__ = ("removed", "added", "changed", "dropped_photos", "dropped_documents", "unknown_keys", "invalid")

    def __init__(self):
        self.removed = {}         # {collection: set of ids no longer present}
        self.added = {}           # {collection: [records with a new id]}
        self.changed = {}         # {collection: [ids whose record differs]}
        self.dropped_photos = {}  # {(collection, id): photos a KEPT record lost}
        self.dropped_documents = {}  # {(collection, id): documents a KEPT record lost}
        self.unknown_keys = set() # top-level keys this server does not know, changed
        self.invalid = []         # [(collection, id or "#index", problem)] NEW problems only


def _fm_classify(old, new) -> _FmChange:
    """The one statement of what a write changes. `old` may be anything (an
    unreadable or empty store); `new` is what would be stored."""
    old = old if isinstance(old, dict) else {}
    new = new if isinstance(new, dict) else {}
    ch = _FmChange()
    known = set(FM_RECORD_COLLECTIONS)
    ch.unknown_keys = {k for k in set(old) | set(new) if k not in known and old.get(k) != new.get(k)}
    for name in FM_RECORD_COLLECTIONS:
        before, after = _fm_by_id(old, name), _fm_by_id(new, name)
        ch.removed[name] = set(before) - set(after)
        ch.added[name] = [after[i] for i in after if i not in before]
        ch.changed[name] = [i for i in after if i in before and after[i] != before[i]]
        for i in set(before) & set(after):
            lost = _fm_record_photo_ids(before[i]) - _fm_record_photo_ids(after[i])
            if lost:
                ch.dropped_photos[(name, i)] = lost
            lost = _fm_record_evidence_ids(before[i], "documentIds") - _fm_record_evidence_ids(after[i], "documentIds")
            if lost:
                ch.dropped_documents[(name, i)] = lost
        items = new.get(name, [])
        if not isinstance(items, list):
            if items != old.get(name, []):
                ch.invalid.append((name, "", "is not a list"))
            continue
        # A record without a usable id cannot be addressed, kept or deleted.
        # Judged by count, so one already stored is not held against a write.
        if _fm_idless_count(items) > _fm_idless_count(old.get(name)):
            ch.invalid.append((name, "", "a record is not an object with an id"))
        seen, old_dupes = set(), _fm_duplicate_ids(old.get(name))
        for it in items:
            rid = str(it.get("id")) if isinstance(it, dict) and it.get("id") not in (None, "") else None
            if rid is None:
                continue
            if rid in seen and rid not in old_dupes:
                ch.invalid.append((name, rid, "appears twice"))
            seen.add(rid)
        for rid in [r["id"] for r in ch.added[name]] + ch.changed[name]:
            rid = str(rid)
            new_problems = _fm_record_errors(name, after[rid]) - (
                _fm_record_errors(name, before[rid]) if rid in before else set())
            ch.invalid.extend((name, rid, p) for p in sorted(new_problems))
    return ch


def _fm_idless_count(items) -> int:
    return sum(1 for it in items if not isinstance(it, dict) or it.get("id") in (None, "")) \
        if isinstance(items, list) else 0


def _fm_duplicate_ids(items) -> set:
    seen, dupes = set(), set()
    for it in items if isinstance(items, list) else ():
        if isinstance(it, dict) and it.get("id") not in (None, ""):
            rid = str(it["id"])
            (dupes if rid in seen else seen).add(rid)
    return dupes


def _fm_invalid_response(ch: _FmChange):
    """400 naming the first few new problems, or None."""
    if not ch.invalid:
        return None
    said = "; ".join(f"{n} {i} {p}".replace("  ", " ") for n, i, p in ch.invalid[:5])
    return web.json_response({"error": f"This write would store an invalid Facility record: {said}."},
                             status=400)


# ── the three policies ──────────────────────────────────────────────────────

def _fm_guest_write_ok(old, new) -> bool:
    """True when this write is one a GUEST is allowed to make.

    A guest living in the villa is the person most likely to NOTICE something
    broken, and until now had no way to say so — the Facility workspace is
    owner/ops only, so a broken air-conditioner reached the record only if the
    guest happened to tell someone. Letting them raise a fault closes that,
    but a guest must not be able to edit the maintenance record itself.

    So the rule is not a role, it is the SHAPE of the change: nothing removed,
    nothing edited, no unknown key touched, and only `tickets` may gain
    entries — open reports, marked as a guest's, with no cost, at most
    FM_GUEST_MAX_NEW_TICKETS. Triage, status, cost and resolution stay with
    owner/ops.
    """
    if not isinstance(old, dict) or not isinstance(new, dict):
        return False
    ch = _fm_classify(old, new)
    if ch.unknown_keys or ch.invalid or any(ch.removed.values()) or any(ch.changed.values()):
        return False
    # Records without an id are invisible to the index; a guest's write must
    # leave every collection but tickets exactly as it was, and the existing
    # tickets unchanged and IN PLACE — comparing element-wise also rejects a
    # reordering that hides an edit.
    if any(old.get(n, []) != new.get(n, []) for n in FM_RECORD_COLLECTIONS if n != "tickets"):
        return False
    old_tickets, new_tickets = old.get("tickets") or [], new.get("tickets") or []
    if not isinstance(new_tickets, list) or new_tickets[:len(old_tickets)] != old_tickets:
        return False
    added = new_tickets[len(old_tickets):]
    if not added or len(added) > FM_GUEST_MAX_NEW_TICKETS \
            or len(ch.added["tickets"]) != len(added):
        return False
    if _fm_guest_limit_reason(old, new) is not None:
        return False
    # A guest files an OPEN report and cannot pre-resolve it, backdate it, or
    # attach a cost to the villa's accounts. Its one history step is the raising
    # (the app stamps it since 2.496.350): open, and signed as a guest's or not
    # at all — never a step in someone else's name.
    return all(t.get("status") == "open" and t.get("resolvedAt") is None
               and t.get("costId") is None and t.get("reportedBy") == "guest"
               and _fm_guest_steps_ok(t.get("updates")) for t in added)


def _fm_guest_limit_reason(old, new) -> str | None:
    """Why a guest's write is over a guest's limits, in words the guest reads, or None: a new report larger than
    FM_GUEST_REPORT_MAX_BYTES, or more than FM_GUEST_MAX_OPEN_REPORTS guest reports waiting open once it is added."""
    tickets = new.get("tickets") if isinstance(new, dict) and isinstance(new.get("tickets"), list) else []
    have = _fm_by_id(old, "tickets")
    added = [t for t in tickets if isinstance(t, dict) and str(t.get("id")) not in have]
    if any(_fm_record_bytes(t) > FM_GUEST_REPORT_MAX_BYTES for t in added):
        return "This report is too long: shorten its text and send it again."
    # ⚠️ ONLY PHOTOS ALREADY RECEIVED, AND NO MORE THAN MAY WAIT (review, 2026-12-25): a report naming ids not stored
    # yet made every later upload under them "already in a report", outside the waiting limit.
    for t in added:
        for field, ext in FM_EVIDENCE_KINDS:
            ids = _fm_record_evidence_ids(t, field)
            if len(ids) > FM_EVIDENCE_WAITING_MAX_FILES:
                return (f"A report holds at most {FM_EVIDENCE_WAITING_MAX_FILES} {FM_EVIDENCE_WORDS[field]}: "
                        "remove some and send it again.")
            if not all(_evidence_stored(i, ext) for i in ids):
                return "A photo of this report was not received: add it again, then send the report."
    waiting = sum(1 for t in tickets if isinstance(t, dict) and t.get("reportedBy") == "guest" and t.get("status") == "open")
    if added and waiting > FM_GUEST_MAX_OPEN_REPORTS:
        return (f"{FM_GUEST_MAX_OPEN_REPORTS} reports are already waiting to be handled: "
                "no more can be added for now.")
    return None


def _fm_guest_steps_ok(updates) -> bool:
    """A guest report's history: none, or the one raising step — open, no kind, by the Guest profile (its id `role`,
    and its name GUEST_LABEL, the role table's) or nobody."""
    if updates is None:
        return True
    return (isinstance(updates, list) and len(updates) <= 1
            and all(isinstance(u, dict) and u.get("status") == "open" and not u.get("kind")
                    and u.get("by") in (None, GUEST_LABEL) and u.get("role") in (None, "guest")
                    and not u.get("who") for u in updates))


def _fm_reader_view(request: web.Request, stored):
    """What this session may READ of the Facility record.

    ⚠️ A GUEST READ EVERYTHING (round 13, 2.496.182). The GET was open to any
    session because a guest's device must write fault reports, and the client
    can only write against a copy it has read — so every guest phone downloaded
    every cost, note, fault and completion in the villa, which the guest report
    dialog itself says a guest must not see. A profile without manageFacility
    now reads an EMPTY record (with the real revision, so its writes still
    carry optimistic concurrency); _fm_writer_merge files what it sends onto
    the real one.
    """
    if _may(_role_for(request), "manageFacility"):
        return stored
    return {name: [] for name in FM_RECORD_COLLECTIONS}


def _fm_writer_merge(request: web.Request, stored, value):
    """A restricted session's write, merged onto the REAL record.

    It read an empty view (_fm_reader_view), so what it sends is that view plus
    its new reports — writing it as-is would erase the villa's record. Only the
    tickets it ADDED (ids the store does not have) are taken, appended after
    the stored ones; _fm_guest_write_ok then judges the merged document exactly
    as before (open, reported by a guest, no cost, at most
    FM_GUEST_MAX_NEW_TICKETS).

    ⚠️ ONE RECORD PUT BACK WITHOUT SENDING THE OTHERS (owner, 2026-12-31: a ticket erased in error): an owner's or
    manager's document marked `addsOnly` is merged the same way, for every collection. A record the store holds is
    never replaced and none is removed, whatever the document leaves out.
    """
    if not isinstance(stored, dict) or not isinstance(value, dict):
        return value
    if _may(_role_for(request), "manageFacility"):
        if value.get("addsOnly") is not True:
            return value
        have = _fm_ids(stored)
        merged = {**stored, **{k: v for k, v in value.items() if k not in stored and k != "addsOnly"}}
        for name in FM_RECORD_COLLECTIONS:
            sent = value.get(name) if isinstance(value.get(name), list) else []
            fresh = [r for r in sent if not isinstance(r, dict) or str(r.get("id")) not in have[name]]
            if fresh:
                merged[name] = list(stored.get(name) or []) + fresh
        return merged
    have = _fm_ids(stored)["tickets"]
    sent = value.get("tickets") if isinstance(value.get("tickets"), list) else []
    added = [t for t in sent if isinstance(t, dict) and str(t.get("id")) not in have]
    merged = dict(stored)
    merged["tickets"] = list(stored.get("tickets") or []) + added
    return merged


def _fm_renames_opener(ch: _FmChange, old, new) -> bool:
    """Whether a write changes who opened a ticket the record holds (owner, 2026-12-30): a correction added, changed or
    taken away (`whoChanges`), or a status step's own name (`who`) changed, added or gone with its step. A new step with
    its own name is work as usual."""
    skip = set((AGENT_CONTRACT_TABLE.get("ticketUpdate") or {}).get("notStatusChanges") or ())

    def named(t) -> dict:
        out: dict = {}
        for u in t.get("updates") if isinstance(t.get("updates"), list) else ():
            if isinstance(u, dict) and u.get("status") and u.get("kind") not in skip:
                out.setdefault((str(u.get("at")), str(u.get("status"))), []).append(str(u.get("who") or ""))
        return out

    before, after = _fm_by_id(old, "tickets"), _fm_by_id(new, "tickets")
    for i in ch.changed["tickets"]:
        was, now = before[i], after[i]
        if (was.get("whoChanges") or []) != (now.get("whoChanges") or []):
            return True
        names = named(now)
        for step, whos in named(was).items():
            left = list(names.get(step, ()))
            for who in whos:
                if who not in left:
                    return True
                left.remove(who)
    return False


def _fm_write_guard(request: web.Request, body, old, new):
    """Erasing an evidence record, or changing who opened a ticket, needs a superadmin elevation.

    Adding and amending stays open to owner/ops — that is their job. REMOVING
    one of FM_PROTECTED_COLLECTIONS is different in kind: the record is the
    evidence that a fault existed, money was spent or work was done, and losing
    it cannot be undone from the app.

    Enforced here rather than in the UI because the store takes whole
    documents: a client that simply omits a record IS a delete, so gating only
    the button would leave the capability wide open to anyone holding a normal
    session and a JSON editor.
    """
    # Guests get a deliberately narrow write: appending a fault report, and
    # nothing else. Checked FIRST because it is the tighter rule — a guest
    # write that isn't a plain report is refused whatever else it contains.
    # Editing the maintenance record itself needs manageFacility; a role that
    # may only reportFault is a writer of the store, but not of this.
    if not _may(_role_for(request), "manageFacility"):
        if not _fm_guest_write_ok(old, new):
            return _forbidden(_fm_guest_limit_reason(old, new) or "A guest may only add a fault report.")
        return None

    ch = _fm_classify(old, new)
    if (bad := _fm_invalid_response(ch)) is not None:
        return bad
    removes = any(ch.removed[name] for name in FM_PROTECTED_COLLECTIONS)
    if not removes and not _fm_renames_opener(ch, old, new):
        return None                      # nothing destroyed, no opener renamed — ordinary write
    if not removes:
        if not _configured_superadmin_pin():
            return _forbidden("Changing who opened a ticket requires the superadmin code, "
                              "which is not configured on this installation.")
        if not _consume_elevation(body.get("elevation") if isinstance(body, dict) else None):
            return _forbidden("Changing who opened a ticket requires the superadmin code.")
        return None
    if not _configured_superadmin_pin():
        return _forbidden("Deleting records requires the superadmin code, "
                          "which is not configured on this installation.")
    token = body.get("elevation") if isinstance(body, dict) else None
    if not _consume_elevation(token):
        return _forbidden("Deleting a record requires a fresh superadmin "
                          "authorisation for that specific action.")
    return None


def _delete_evidence(photo_id: str, ext: str = ".jpg") -> bool:
    """Remove one evidence file — a JPEG, or a document's page (`ext`, one of FM_EVIDENCE_KINDS) — with the id, the
    kind and the resolved path all checked: this deletes a file from a path built out of stored data."""
    if not FM_EVIDENCE_ID_RE.fullmatch(photo_id) or ext not in {e for _, e in FM_EVIDENCE_KINDS}:
        return False
    path = os.path.join(_data(FM_EVIDENCE_NAME), f"{photo_id}{ext}")
    if os.path.realpath(os.path.dirname(path)) != os.path.realpath(_data(FM_EVIDENCE_NAME)):
        return False
    try:
        os.unlink(path)
        return True
    except OSError:
        return False


#: The sweep of documents nothing names runs at most this often (seconds; _fm_after_write), and when it last ran.
FM_PAGE_SWEEP_EVERY_S = 60.0
_FM_PAGE_SWEEP: dict = {"last": None}


def _fm_after_write(old, new, baseline_readable: bool = True) -> None:
    """Collect evidence photos the maintenance record no longer points at.

    Runs on EVERY write, not only on a delete. The earlier version only fired
    when a whole record was erased, which left two ways for JPEGs to pile up
    in /data forever:

      * editing a record to remove one photo (the x on a thumbnail) dropped
        the reference and kept the file;
      * a photo uploaded into a form that was then cancelled was never
        referenced by anything at all.

    Both are now handled by the same rule — a file nobody references is
    garbage — with a grace period so a photo attached to a form that is still
    open on someone's phone is never swept out from under them. The retention
    sweep is separate and answers a different question (old evidence, still
    referenced), so both run here.
    """
    # ⚠️ NOTHING REFERENCE-BASED RUNS ON A BASELINE WE COULD NOT READ. Steps 1
    # and 2 both answer "does anything still point at this photo?", and both
    # read that answer out of documents. If the stored document was unusable,
    # `old` is an empty stand-in and every photo looks unreferenced — so the
    # sweep would delete exactly the evidence belonging to the records that
    # could not be read. The PUT handler already refuses such a write; this is
    # the second lock on the same door, because the caller is the only thing
    # that knows, and a future third caller will not.
    #
    # Step 3 (retention) still runs: it is time-based, asks no document
    # anything, and is what keeps a villa that stops uploading from growing
    # forever.
    if not baseline_readable:
        _prune_fm_evidence()
        return

    # Every kind of evidence by the same two steps (FM_EVIDENCE_KINDS): a fault the superadmin deletes takes its
    # photos AND its documents with it.
    cutoff = time.time() - FM_EVIDENCE_ORPHAN_GRACE_SECONDS
    try:
        names = os.listdir(_data(FM_EVIDENCE_NAME))
    except OSError:
        names = []
    # ⚠️ THE REPORTS' PAGES ARE READ ONLY WHEN A PAGE'S FATE HANGS ON THEM (owner, 2026-12-18: "Each save to the VESTA
    # UI is slow"): a page a kept report names is referenced too, it no longer goes with a ticket (ticket 20 of "One
    # inbox"), and naming them reads and tidies VESTA's messages and conversations (600 KB), under this record's lock,
    # on every save. They are now read when this write dropped a document, and for the sweep of documents nothing names,
    # which runs at most once every FM_PAGE_SWEEP_EVERY_S (such a page is already past the grace window: a
    # minute more changes nothing).
    pages: set | None = None
    sweep_pages = (_FM_PAGE_SWEEP["last"] is None
                   or time.monotonic() - _FM_PAGE_SWEEP["last"] >= FM_PAGE_SWEEP_EVERY_S)
    if sweep_pages:
        _FM_PAGE_SWEEP["last"] = time.monotonic()
    for field, ext in FM_EVIDENCE_KINDS:
        referenced = _fm_referenced_evidence_ids(new, field)
        # 1. Anything this write dropped a reference to goes immediately: it was
        #    referenced a moment ago, so there is no in-flight form to protect.
        dropped = _fm_referenced_evidence_ids(old, field) - referenced
        if ext == ".html" and dropped:
            pages = _report_pages() if pages is None else pages
            dropped -= pages
        for photo_id in dropped:
            _delete_evidence(photo_id, ext)

        # 2. Anything on disk that nothing has EVER referenced and is older than
        #    the grace window — the cancelled-form case.
        if ext == ".html":
            if not sweep_pages:
                continue
            pages = _report_pages() if pages is None else pages
            referenced = referenced | pages
        for name in names:
            if not name.endswith(ext):
                continue
            photo_id = name[:-len(ext)]
            if photo_id in referenced:
                continue
            path = os.path.join(_data(FM_EVIDENCE_NAME), name)
            try:
                if os.path.getmtime(path) >= cutoff:
                    continue      # still inside the grace window
            except OSError:
                continue
            _delete_evidence(photo_id, ext)

    # 3. Retention: referenced or not, evidence past the window goes. Kept on
    #    this path as well as the upload path so a villa that stops uploading
    #    still ages out its old evidence.
    _prune_fm_evidence()


async def auth_verify_handler(request: web.Request) -> web.Response:
    """Establish a session for a profile.

    Constant-time, rate-limited check of a submitted passcode for PIN-gated
    profiles; for an un-PIN'd profile (no passcode configured) `pin` may be
    omitted and the session is granted directly. On success a signed session
    cookie is set — that cookie, not the client-side profile UI, is what
    actually authorizes /core, /model and uploads on the directly-exposed port.
    """
    body = await _json_object(request)
    if isinstance(body, web.Response):
        return body
    role = body.get("role")
    pin = body.get("pin")
    # Whitelist validation: role must be one of the three known profiles.
    if role not in AUTH_ROLES:
        return web.json_response({"error": "unknown role"}, status=400)

    configured = _configured_pin(role)
    if not configured:
        # An unset PIN means "this profile isn't available on this path",
        # never "open to anyone who asks" — config.yaml ships all three PINs
        # empty, and before this check an unconfigured owner/ops PIN minted a
        # full-access session for ANY caller. The one exception, a PIN-less
        # guest inside Home Assistant, is _profile_enabled's to make.
        if not _profile_enabled(role, _is_ingress(request)):
            return web.json_response({"error": _profile_disabled_text(role)}, status=403)
        # Grant the session without touching the rate limiter or requiring a
        # pin. (A pin sent anyway is simply ignored.)
        resp = web.json_response({"ok": True})
        _set_session_cookie(resp, role)
        return resp

    # PIN-gated profile: the pin must be exactly four digits — anything else is
    # rejected before any comparison or counter is touched.
    if not isinstance(pin, str) or not PIN_RE.fullmatch(pin):
        return web.json_response({"error": "pin must be 4 digits"}, status=400)

    # ⚠️ THE VILLA'S SIDEBAR IS OUTSIDE THE PROFILE'S LOCK: its caller is already let in as the owner (_role_for),
    # so a passcode guards nothing from them, and it is the owner's way in while a stranger keeps a profile locked.
    # Its own five wrong tries still make it wait, like anyone's.
    ip = _client_ip(request)
    retry_after = SIGN_IN.own_wait(role, ip) if _is_ingress(request) else SIGN_IN.wait(role, ip)
    if retry_after > 0:
        return web.json_response(
            {"ok": False, "locked": True, "retryAfter": retry_after}, status=429,
        )

    ok = hmac.compare_digest(pin, configured)
    if ok:
        SIGN_IN.right(role, ip)
    else:
        SIGN_IN.wrong(role, ip)
    resp = web.json_response({"ok": ok})
    if ok:
        _set_session_cookie(resp, role)
    return resp


# A sign-out also empties this browser's own store of fetched files (the villa's model, camera pictures), so the
# next person at the device cannot read them back without a session (security audit, 2026-12-25).
SIGNED_OUT_HEADERS = {"Clear-Site-Data": '"cache"'}


async def auth_logout_handler(request: web.Request) -> web.Response:
    """End THIS browser's session by clearing its cookie.

    The token stays cryptographically valid until it expires — that is inherent
    to stateless sessions — so this is the ordinary "I'm done on this device"
    path, not a revocation. For a token believed to be COMPROMISED, use
    /auth/logout-all, which invalidates every session everywhere."""
    resp = web.json_response({"ok": True})
    resp.del_cookie(SESSION_COOKIE, path="/")
    resp.headers.update(SIGNED_OUT_HEADERS)
    return resp


async def auth_logout_all_handler(request: web.Request) -> web.Response:
    """Invalidate every outstanding session on this install (owner-only).

    Bumps the session epoch, which is mixed into every signature, so all
    previously issued cookies stop verifying — including the caller's own —
    and replaces the signing key, so nothing copied from /data before this
    moment can sign a session either. This is the answer to "a device was
    lost / a PIN was seen"."""
    epoch = _bump_session_epoch()
    try:
        _rotate_session_secret()
    except OSError as err:  # the epoch bump above already ended every session
        print(f"[supervisor-proxy] could not rotate the session secret: {err}", flush=True)
    resp = web.json_response({"ok": True, "epoch": epoch})
    resp.del_cookie(SESSION_COOKIE, path="/")
    resp.headers.update(SIGNED_OUT_HEADERS)
    return resp


async def _stream_upload_body(request: web.Request, out, kind: str,
                              check_magic: bool, base: int) -> int:
    """Stream the request body into `out`, returning the bytes written.

    check_magic — validate the stream head against UPLOAD_MAGIC[kind] (the
    check accumulates across 64 KiB reads, since a read can in principle be
    shorter than the longest signature).
    base — bytes already accumulated for this upload (non-zero in chunked
    mode) so the MAX_UPLOAD_BYTES cap applies to the WHOLE file, not to each
    individual chunk.
    """
    total = 0
    head = b""
    head_checked = not check_magic
    async for chunk in request.content.iter_chunked(64 * 1024):
        if not head_checked:
            head += chunk[: 8 - len(head)]
            if len(head) >= 4:
                if not head.startswith(UPLOAD_MAGIC[kind]):
                    raise web.HTTPBadRequest(
                        text=f"upload does not look like a {kind} file",
                    )
                head_checked = True
        total += len(chunk)
        if base + total > MAX_UPLOAD_BYTES:
            raise web.HTTPRequestEntityTooLarge(
                max_size=MAX_UPLOAD_BYTES, actual_size=base + total,
            )
        out.write(chunk)
    if check_magic and not head_checked and total > 0:
        # Body shorter than any valid signature — cannot be a real file.
        raise web.HTTPBadRequest(text=f"upload does not look like a {kind} file")
    return total


def _write_upload_sidecar(request: web.Request, dest: str) -> None:
    """Record what was ACTUALLY uploaded. The overwrite keeps the configured
    filename forever, so without this sidecar the info panel can only show
    the server-side name — which users read as "wrong file loaded" after
    uploading e.g. villa_1F_2048.glb over villa_1F.glb. Best-effort:
    a failed sidecar write must never fail the (already completed) upload."""
    original_name = os.path.basename(request.query.get("name", "").strip())[:120]
    if not original_name:
        return
    try:
        atomic_write(
            dest + ".upload.json",
            lambda out: json.dump({
                "original_name": original_name,
                "uploaded_at": datetime.now(timezone.utc)
                               .isoformat(timespec="seconds"),
            }, out),
            binary=False,
        )
    except OSError:
        pass


# Chunked uploads: HA's Ingress gateway rejects any single request over about
# 16 MB (413) — a Supervisor-level cap this add-on cannot raise. A baked villa
# GLB easily exceeds that, so the frontend slices big files into ~8 MB pieces
# and POSTs them sequentially with upload_id/offset/last query params; pieces
# accumulate in a client-named .part file next to the destination and the last
# piece atomically replaces the live model, exactly like a single-shot upload.
CHUNK_ID_RE = re.compile(r"^[A-Za-z0-9_-]{8,64}$")
STALE_PART_SECONDS = 24 * 3600


def _sweep_stale_parts(dirname: str) -> None:
    """Delete abandoned chunked-upload .part files older than a day."""
    try:
        cutoff = time.time() - STALE_PART_SECONDS
        for fn in os.listdir(dirname):
            if ".upload-" not in fn or not fn.endswith(".part"):
                continue
            p = os.path.join(dirname, fn)
            try:
                if os.path.getmtime(p) < cutoff:
                    os.unlink(p)
            except OSError:
                pass
    except OSError:
        pass


async def _chunked_upload(request: web.Request, kind: str, dest: str,
                          upload_id: str) -> web.Response:
    """One piece of a chunked upload (see the CHUNK_ID_RE comment above)."""
    if not CHUNK_ID_RE.fullmatch(upload_id):
        return web.json_response({"error": "bad upload_id"}, status=400)
    try:
        offset = int(request.query.get("offset", ""))
    except ValueError:
        return web.json_response(
            {"error": "chunked upload needs an integer offset"}, status=400)
    if offset < 0:
        return web.json_response({"error": "negative offset"}, status=400)
    last = request.query.get("last") == "1"
    part = f"{dest}.upload-{upload_id}.part"

    if offset == 0:
        _sweep_stale_parts(os.path.dirname(dest))
    else:
        # The offset doubles as a sequence check: a MISSING piece (the server
        # holds less than the offset) is refused and the client restarts
        # instead of assembling a corrupt file.
        #
        # ⚠️ HOLDING MORE IS A RETRY, NOT AN ERROR (round 11, 2.496.166). The
        # client re-sends a piece whose reply it never got (postUploadRequest)
        # — the piece may have landed in full, or in part before the
        # connection dropped. This required `have == offset` and appended, so
        # every such retry was a 409 and the upload failed on the very case
        # the retry exists for. The piece is written AT its offset instead:
        # the file is cut back to it first, so re-sending is idempotent.
        try:
            have = os.path.getsize(part)
        except OSError:
            return web.json_response(
                {"error": "unknown upload_id: restart the upload"}, status=409)
        if have < offset:
            return web.json_response(
                {"error": f"offset mismatch (server has {have}, client sent "
                          f"{offset}) — restart the upload"}, status=409)

    # ⚠️ DELIBERATELY NOT atomic_write / atomic_write_async (/dry-audit note).
    # Every other write under /data goes through those two, and this is the one
    # exception: a chunked upload APPENDS across several HTTP requests, while
    # atomic_write takes a single writer callback and completes within one call —
    # it cannot express a file whose content arrives over minutes. The atomicity
    # guarantee is kept by hand and is the same one: all chunks land in `.part`,
    # never at `dest`, and only the final chunk chmods and os.replace()s it into
    # place. A reader therefore sees the old file or the new one, never a
    # half-assembled GLB.
    #
    # Recorded here because a bare `open(..., "ab")` in this file reads exactly
    # like a missed atomic_write, and an audit that re-flags it every time
    # eventually gets someone to "fix" it into something that cannot work.
    # (/dry-audit: adjudicated — this token is what keeps the sweep quiet here.)
    try:
        with open(part, "wb" if offset == 0 else "r+b") as out:
            if offset:
                out.seek(offset)
                out.truncate()
            n = await _stream_upload_body(
                request, out, kind, check_magic=(offset == 0), base=offset)
        if n == 0:
            raise web.HTTPBadRequest(text="empty chunk")
        if not last:
            return web.json_response({"ok": True, "received": offset + n})
        # See the single-shot handler for why 0644 before the atomic replace.
        os.chmod(part, 0o644)
        os.replace(part, dest)
        _remove_views()
    except web.HTTPException:
        # REFUSED (not a GLB, over the size cap, an empty piece): the upload
        # is over, and its pieces go with it.
        try:
            os.unlink(part)
        except OSError:
            pass
        raise
    # Anything else — the connection dropped mid-piece — keeps the pieces
    # already received: the client's retry re-writes this one at its offset.
    # (Deleting them here turned that retry into "unknown upload_id".) A
    # .part nobody finishes is swept after a day (_sweep_stale_parts).

    _write_upload_sidecar(request, dest)
    rel = os.path.relpath(dest, os.path.realpath(_data(WWW_NAME)))
    return web.json_response({"path": rel, "size": offset + n})


async def model_upload_handler(request: web.Request) -> web.Response:
    """Stream an uploaded GLB or .rooms.json to its central file (atomic overwrite).

    The body is written to a temp file in the destination directory, then
    os.replace()'d over the existing file — so a partial/failed upload never
    corrupts the live model, and a success cleanly erases the previous file.
    With upload_id/offset/last query params the body is one piece of a chunked
    upload instead (files above HA Ingress's ~16 MB per-request cap).
    """
    # manageModel is an owner-only capability in permissions.ts — a
    # guest/ops session could otherwise overwrite the villa model every
    # kiosk loads. (Ingress requests resolve to "owner" — see _role_for.)
    kind = request.query.get("kind", "")
    if kind not in ("glb", "rooms"):
        return web.json_response({"error": "kind must be 'glb' or 'rooms'"}, status=400)

    try:
        dest = _resolve_upload_target(kind)
    except ValueError as err:
        # Detail to the log, generic message to the caller. The current text is
        # our own fixed string and leaks nothing, but returning exception text
        # verbatim is the habit that eventually leaks a filesystem path.
        print(f"[supervisor-proxy] upload target rejected: {err}", flush=True)
        return web.json_response({"error": "invalid upload target"}, status=400)
    os.makedirs(os.path.dirname(dest), exist_ok=True)

    upload_id = request.query.get("upload_id", "").strip()
    if upload_id:
        return await _chunked_upload(request, kind, dest, upload_id)

    # Atomic temp-file-then-replace, with 0644 so nginx (running unprivileged)
    # can serve the result — see atomic_write, which owns both rules now.
    async def _stream(out):
        total = await _stream_upload_body(
            request, out, kind, check_magic=True, base=0)
        if total == 0:
            # Raised INSIDE the writer so atomic_write_async's cleanup runs and
            # the half-written temp file goes away — the live model is never
            # touched, since the replace hasn't happened yet.
            raise web.HTTPBadRequest(text="empty upload")
        return total

    total = await atomic_write_async(dest, _stream)
    # The pictures were made from the file just replaced: they go with it (_remove_views).
    _remove_views()

    _write_upload_sidecar(request, dest)
    rel = os.path.relpath(dest, os.path.realpath(_data(WWW_NAME)))
    return web.json_response({"path": rel, "size": total})


# ── Shared JSON stores (device configuration, facility manager data) ─────────
# These live HERE, in the add-on's own persistent /data volume, rather than in
# each browser's localStorage — so what one device saves is immediately
# available on every other device that connects, exactly like the uploaded GLB
# model above. One read/write pair and one handler factory serves all of them,
# differing only in filename, JSON key, empty shape and size cap.
#
# Scenes used to be a third store here (kiosk-authored whole-villa state
# snapshots, replayed via /scenes). Removed: it duplicated Home Assistant's
# own Scene Editor / scene.* entities with a second, disconnected place to
# author them. The kiosk now reads HA's own scenes live (their entity_id
# attribute already lists every entity a scene touches) instead of storing
# anything of its own — see src/config/haScenes.ts.
# The villa's DEVICE configuration: entity<->mesh bindings, per-device metadata
# (label, room, type, category, linked entity, badge colour…), room
# definitions and device groups. Bigger than scenes (one entry per entity, plus
# room polygons), hence the roomier cap — still bounded so a bad body can't
# fill /data. See the frontend's config/deviceConfig.ts for exactly which
# AppConfig fields are shared (site-wide) vs kept per-device (look/feel).
DEVICE_CONFIG_MAX_BYTES = 8_000_000


def atomic_write(dest: str, write_body, binary: bool = True, mode: int = 0o644) -> None:
    """Write `dest` atomically: a fresh temp file in the SAME directory, then
    os.replace() over the target. A reader (or nginx) therefore sees either the
    whole previous file or the whole new one, never a half-written one, and a
    failure part-way through leaves the existing file untouched.

    `write_body(out)` receives the open temp file handle and does the actual
    writing; it may be a plain function or a coroutine (awaited by
    atomic_write_async below), which is what lets a streamed upload and a
    small in-memory blob share this one implementation.

    THIS EXISTS BECAUSE IT WAS WRITTEN THREE TIMES. The JSON store and the
    model upload each had a correct copy; the FM evidence-photo write had a
    THIRD that looked equivalent and was not — it used a predictable
    "<dest>.part" name instead of mkstemp (so two concurrent uploads of the
    same id raced each other, and a pre-existing file or symlink at that path
    was inherited rather than refused), and it had no failure cleanup at all,
    so any exception mid-write orphaned a .part file in /data forever. Three
    copies of a security-relevant primitive is three chances to get it subtly
    wrong, and that is exactly what happened; there is now one.

    mkstemp() creates the file 0600 (root-only). nginx workers run
    unprivileged, so anything nginx must later serve (the model, evidence
    photos) needs the default 0644 before the replace — hence `mode` rather
    than leaving it at mkstemp's default.
    """
    directory = os.path.dirname(dest)
    os.makedirs(directory, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=directory, suffix=".part")
    try:
        opener = os.fdopen(fd, "wb" if binary else "w",
                           **({} if binary else {"encoding": "utf-8"}))
        with opener as out:
            write_body(out)
        os.chmod(tmp, mode)
        os.replace(tmp, dest)
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


async def atomic_write_async(dest: str, write_body, binary: bool = True,
                             mode: int = 0o644):
    """`atomic_write` for an async producer — a streamed request body. Same
    guarantees, same cleanup; `write_body(out)` is awaited and its return value
    is passed back to the caller (the upload handlers use it for the byte
    count). Kept separate rather than making atomic_write itself async so the
    many synchronous callers don't all have to await."""
    directory = os.path.dirname(dest)
    os.makedirs(directory, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=directory, suffix=".part")
    try:
        opener = os.fdopen(fd, "wb" if binary else "w",
                           **({} if binary else {"encoding": "utf-8"}))
        with opener as out:
            result = await write_body(out)
        os.chmod(tmp, mode)
        os.replace(tmp, dest)
        return result
    except BaseException:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def _read_json_store_status(path: str, empty) -> tuple[object, bool]:
    """Parse a shared store, returning (value, readable).

    ⚠️ "ABSENT" AND "UNREADABLE" ARE DIFFERENT ANSWERS, AND CONFLATING THEM
    DESTROYED DATA. Both used to degrade to `empty`, which is right for a store
    that is merely not configured yet — and catastrophic for one the facility
    manager's delete guard diffs against. That guard's whole question is *what
    disappeared*: with `old` forced to empty, every removed-id set came out
    empty, `removed` was falsy, the superadmin elevation requirement evaporated,
    and the write was waved through. The evidence sweep then ran with the same
    empty baseline and deleted every photo the lost records referenced. The
    caller saw {"ok": true}.

    A missing file IS legitimately empty — nothing has been written yet. A file
    that exists and will not parse, or holds the wrong top-level type, is a
    question, and the callers below are the ones that must answer it.
    """
    try:
        with open(path, encoding="utf-8") as f:
            data = json.load(f)
    except FileNotFoundError:
        return empty, True          # never written — genuinely empty
    except (json.JSONDecodeError, OSError):
        return empty, False         # present and unusable — say so
    if not isinstance(data, type(empty)):
        return empty, False         # wrong shape is also unusable
    return data, True


def _read_json_store(path: str, empty):
    """The degrading read, for callers with nothing destructive behind them.

    Kept because a store that can't be read must never take the kiosk down —
    a GET that returns "nothing configured yet" is the right answer for a
    client that is only going to render it. Anything that DELETES on the
    strength of the result must use _read_json_store_status instead."""
    value, _ = _read_json_store_status(path, empty)
    return value


def _write_json_store(path: str, payload: str) -> None:
    """Atomic overwrite (temp file + os.replace) so a partial or failed write
    can never leave the live store truncated — readers either see the whole
    previous version or the whole new one. SYNCHRONOUS: request handlers use
    _write_json_store_async, see there."""
    def _write(out):
        out.write(payload)
    atomic_write(path, _write, binary=False)


async def _write_json_store_async(path: str, payload: str) -> None:
    """_write_json_store on a worker thread. ⚠️ THIS PROCESS HAS ONE EVENT
    LOOP, and it also relays every kiosk's HA websocket frames (lock, cover,
    light). A device-config PUT may carry 8 MB and an fm-data PUT 4 MB; writing
    that inline stalled every relay for the write's duration — "save my
    settings" and "unlock the front door" shared a thread (2.496.196). The
    caller's asyncio.Lock still serialises writes to one store; only the
    blocking part leaves the loop."""
    await asyncio.to_thread(_write_json_store, path, payload)


def _store_revision(path: str) -> str:
    """A cheap, persistent (survives a proxy restart, unlike an in-memory
    counter) revision marker for optimistic-concurrency writes — the file's
    own mtime, which _write_json_store's atomic replace always advances.
    Absent file (nothing stored yet) reads as "0".

    Returned as a STRING, and that is not cosmetic. This was an int of
    nanoseconds (~1.8e18), which is ~198x past JavaScript's MAX_SAFE_INTEGER:
    at that magnitude doubles are 256 apart, so a browser client physically
    cannot hold the value. It parsed a rounded number, sent that back, and the
    comparison below never matched — so EVERY conditional write was rejected
    with 409, on every retry, permanently. The symptom in the field was a
    device that could read the shared config forever but never write to it,
    reporting "conflict-retries-exhausted" with an unchanging revision.
    An opaque string is immune to numeric precision by construction; nothing
    outside this function needs to know it derives from a timestamp."""
    try:
        return str(os.stat(path).st_mtime_ns)
    except OSError:
        return "0"


class StoreUnreadable(Exception):
    """The document on disk exists and will not parse (see
    _read_json_store_status): a change cannot be checked against it."""


class StoreTooLarge(Exception):
    """The changed document would exceed the store's byte cap."""


class Veto(Exception):
    """Raised by a change to refuse it; carries the answer for the caller."""

    def __init__(self, response: web.Response):
        super().__init__(response.status)
        self.response = response


#: Who is told a store was written (the records' sensor, _records_sensor_loop): called on the event loop, after the write.
_STORE_WATCHERS: set = set()


def _stores_written(store: "JsonStore") -> None:
    """Tell each watcher; one that fails is logged, never the write's answer (the write has landed)."""
    for watcher in tuple(_STORE_WATCHERS):
        try:
            watcher(store)
        except Exception as err:  # noqa: BLE001
            print(f"[supervisor-proxy] after a save of {store.name}: {type(err).__name__}: {err}", flush=True)


#: A file changed less than this long ago is read again each time: two writes inside one tick of the disk's clock
#: would look like one file (JsonStore.held).
STORE_SETTLED_S = 2.0
#: How long before a held answer's next change by age it stops being held (Reading.derived): the clock that judged it
#: and the one that asks are read a moment apart.
HELD_MARGIN_S = 1.0


class Reading:
    """One reading of a store's file (JsonStore.held): its document, whether the file could be read, and what was
    worked out from THIS reading (`derived`), which goes when the file is read again. ⚠️ NEVER CHANGED IN PLACE: every
    reader of the same file is handed this one object."""
    __slots__ = ("value", "readable", "kept", "memo")

    def __init__(self, value, readable: bool, kept: bool):
        self.value, self.readable, self.kept, self.memo = value, readable, kept, {}

    def derived(self, name: str, make, until=None, key=None):
        """`make()`, worked out once per reading: the same answer while `key` (what else it depends on: a setting) is
        the same and the clock is between the moment it was worked out and `until(answer, now)`, the moment its age
        changes it (None: it depends on this reading and `key` alone; a clock set back is worked out again). A reading
        that is not kept (JsonStore.held) works it out each time."""
        hit = self.memo.get(name)
        now = time.time()
        if hit is not None and hit[0] == key and hit[2] <= now < hit[3]:
            return hit[1]
        value = make()
        if self.kept:
            self.memo[name] = (key, value, -math.inf, math.inf) if until is None else \
                (key, value, now, until(value, now) - HELD_MARGIN_S)
        return value


class JsonStore:
    """ONE JSON document in the data directory, and everything that makes
    writing it safe: its path (resolved at call time, see DATA_DIR), its lock,
    its revision, its byte cap, the refusal to change a document that cannot be
    read, and the write off the event loop.

    ⚠️ ONE INSTANCE PER FILE, SHARED BY EVERY DOOR THAT OPENS IT. /fm-data and
    /agent/v1/fm-data change the same document; each door used to be handed a
    lock, and two locks on one file is no lock — the read-check-write of one
    door could interleave with the other's. The lock now lives with the file.

    The route table's doors (_routes) decide WHO may reach a store, and its
    handlers (_store_get_handler, _store_put_handler, TelemetryRing) WHAT they may do; this decides nothing about callers.
    """

    def __init__(self, name: str, empty, max_bytes: int, migrate=None):
        self.name = name
        self.empty = empty
        self.max_bytes = max_bytes
        self.lock = asyncio.Lock()
        # True for a store a Feed keeps: past its ring the oldest records go, so a full one refuses nothing (Feed)
        self.rolls = False
        # ⚠️ TODAY'S SHAPE, ALWAYS (architecture review round 17): `migrate(document)` returns a stored document in
        # today's shape. Every read hands that over, every write stores it (an older page cached on a tablet may still
        # send the old shape), and `settle` writes it back once at start. Its readers read today's shape only.
        self.migrate = migrate
        #: (the file it was read from, that Reading), replaced whole: a read on a worker thread and one on the loop
        #: never see one half of each (`held`)
        self._held: tuple = (None, None)

    @property
    def path(self) -> str:
        return _data(self.name)

    def read(self):
        """The degrading read — see _read_json_store."""
        return self.read_status()[0]

    def read_status(self) -> tuple[object, bool]:
        """(value, readable) — see _read_json_store_status; in today's shape (`migrate`)."""
        value, readable = _read_json_store_status(self.path, self.empty)
        return (self.migrate(value) if readable and self.migrate else value), readable

    def held(self) -> Reading:
        """What `read_status` gives, READ ONCE PER CHANGE OF THE FILE, NOT ONCE PER ASK (2026-12-23: the Agent waited
        18 s while every ask read the whole settings file; 2026-12-24: each read of the Facility record, 857 KB, cost
        35 ms and each idle wait of a page read its feeds whole, with nothing new in them). The same file (its place,
        its number, its size and its two dates, all unchanged and settled: STORE_SETTLED_S) gives the Reading made from
        it; anything else is read, so a save by this process or a file put in its place by another is the very next
        answer. No file: read each time (empty, as ever). ⚠️ ONE COPY PER STORE, FOR READERS THAT CHANGE NOTHING: a
        save (`update`) reads the file itself, and so does every door that lets someone in or acts on the villa."""
        path = self.path
        try:
            st = os.stat(path)
            file = (path, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns)
            settled = time.time() - max(st.st_mtime, st.st_ctime) >= STORE_SETTLED_S
        except OSError:
            file, settled = None, False
        held_file, reading = self._held
        if settled and file == held_file:
            return reading
        reading = Reading(*self.read_status(), kept=settled)
        self._held = (file, reading) if settled else (None, None)
        return reading

    async def settle(self) -> bool:
        """Write the stored document back in today's shape, once, when it is not (at start). True when it wrote."""
        if self.migrate is None:
            return False
        async with self.lock:
            stored, readable = await asyncio.to_thread(_read_json_store_status, self.path, self.empty)
            if not readable or not os.path.exists(self.path) or (today := self.migrate(stored)) == stored:
                return False
            await _write_json_store_async(self.path, json.dumps(today))
            return True

    def rev(self) -> str:
        """The revision a conditional write names — see _store_revision."""
        return _store_revision(self.path)

    async def replace(self, value) -> None:
        """Overwrite whole, for a document nobody reads-then-changes (the
        agent's heartbeat). Anything that depends on what is stored uses
        `update`."""
        async with self.lock:
            await _write_json_store_async(self.path, json.dumps(value))
        _stores_written(self)

    async def update(self, change, after=None) -> tuple[object, object, str]:
        """Read, change, write — atomically against every other change to
        this file. Returns (stored, new, revision after the write).

        `change(stored)` returns the new document, or raises Veto. Raises
        StoreUnreadable when the stored document cannot be read (nothing is
        written: a change computed against a baseline nobody has would replace
        records unchecked), StoreTooLarge past the byte cap. `after(stored,
        new)` runs once the write has landed, still inside the lock (the
        evidence sweep: a photo it judges orphaned must not be re-referenced
        by a write that has not happened yet). It runs on a worker thread."""
        async with self.lock:
            stored, readable = await asyncio.to_thread(self.read_status)
            if not readable:
                raise StoreUnreadable(self.name)
            new = change(stored)
            if self.migrate is not None:
                new = self.migrate(new)
            payload = json.dumps(new)
            if len(payload.encode("utf-8")) > self.max_bytes:
                raise StoreTooLarge(self.name)
            await _write_json_store_async(self.path, payload)
            if after is not None:
                # On a worker thread too: the evidence sweep lists and deletes
                # files, and this loop relays every kiosk's websocket.
                await asyncio.to_thread(after, stored, new)
            rev = self.rev()
        _stores_written(self)
        return stored, new, rev


def _store_unreadable_response(key: str) -> web.Response:
    """⚠️ REFUSED, NOT DEGRADED. Every write is computed by the client against a
    document it fetched; if the copy on disk is now unusable, this write's diff
    describes a baseline nobody has. Accepting it silently replaces records the
    guard could not check and orphans the photos they referenced. Failing
    loudly keeps both, and the file is still on disk to recover from — the GET
    degrades to empty on purpose, so a client can still read, re-enter and push
    a whole document once someone has looked."""
    return web.json_response(
        {"error": f"the stored {key} document could not be read, so this "
                  f"write cannot be checked against it. Nothing has been "
                  f"changed or deleted. Check /data for a corrupt file."},
        status=409, headers={"Cache-Control": "no-store"})


#: The tag of the answer a reader holds (_store_get_handler), as src/fm/fmApi.ts sends it.
HELD_HEADER = "X-VK-Held"


def _store_get_handler(store: JsonStore, key: str, *, view=None, tidy=None, published=None, stands=None):
    """The GET door of one store: `{key: document, "rev": revision}`. Who may
    read it is its route's door (_routes), checked before this runs.

    `view(request, stored)` is what THIS caller may read (default: the whole
    document). `tidy(stored)` drops what the store no longer keeps (the
    closed faults past their window, _fm_expire) before anyone sees it.
    `published()` is what the store says ABOUT itself beside the document (the
    Facility record's retention windows, _fm_retention) — never inside it, so
    a client writing its copy back never stores it.

    ⚠️ THE FILE IS READ, TIDIED AND WRITTEN OUT ONCE PER CHANGE (JsonStore.held; 2026-12-24: 35 ms a read of the
    Facility record at 857 KB, 17 of them on the loop that answers every page, even to say "unchanged"). `stands`:
    `(until(tidied, now), by())`, how long a tidied document stays the answer for the same file: until the moment the
    next record passes its window, while `by()` (the setting the windows come from) is the same. Without it the tidy
    runs at every read. The text and its tag are kept for the document everyone with the whole view is given, one per
    door (the pages' and the Agent's say different things beside it); another view (a guest's) is written out each
    time.

    ⚠️ A READER THAT HOLDS THE ANSWER ALREADY IS TOLD SO (audit, 2026-12-23: the whole Facility record, 850 KB, was sent
    again at every refresh with nothing new in it). A reader that asks with HELD_HEADER (the tag it holds, empty the first time) is given
    a `tag` with its answer, and sending it back gets `{"unchanged": true, "rev", "tag"}` and no document while it
    would be given the same one. The tag is of what
    THIS caller is given (after `tidy`, `view` and `published`), never of the file alone: a record that expired by age,
    another profile's view or a new retention is a change. A reader that does not ask gets the document and no tag, as ever."""
    text_of = f"text {key} {id(view)} {id(published)}"      # this door's own place in the reading (Reading.memo)

    async def get_handler(request: web.Request) -> web.Response:
        # This store changes on every edit from any device and every client
        # is expected to see the current value within one heartbeat (see
        # useStoreRefresh) — not "eventually", and never a stale copy served
        # by something outside this add-on's own control. Under Ingress
        # there is no intermediary to worry about (HA's Supervisor proxies
        # straight through); the direct/standalone hostname is exactly where
        # a user-added reverse proxy, tunnel or CDN sits in front of this
        # response, and none of those honour a cache policy this handler
        # never stated. no-store is explicit rather than assumed — confirmed
        # in the field as the cause of one client's shared config silently
        # disagreeing with every other client's.
        # ⚠️ THE REVISION FIRST: a write landing between the two then leaves this caller a new copy under an older
        # revision (its next write is refused and rebased), never an old copy under the new one (written over blind).
        beside = {"rev": store.rev(), **(published() if published else {})}

        def read() -> tuple[Reading, object]:
            reading = store.held()
            if tidy is None:
                return reading, reading.value
            if stands is None:
                return reading, tidy(reading.value)
            return reading, reading.derived("tidied", lambda: tidy(reading.value), stands[0], stands[1]())

        reading, stored = await asyncio.to_thread(read)
        doc = view(request, stored) if view else stored
        # the text of this very document beside these very values, or it is written out (and kept: the whole view)
        hit = reading.memo.get(text_of)
        if hit is not None and hit[0] is doc and hit[1] == beside:
            text = hit[2]
        else:
            text = json.dumps({key: doc, **beside})
            if doc is stored and reading.kept:
                reading.memo[text_of] = (doc, beside, text, [])
        if (held := request.headers.get(HELD_HEADER)) is None:
            return web.Response(text=text, content_type="application/json", headers={"Cache-Control": "no-store"})
        hit = reading.memo.get(text_of)
        tagged = hit[3] if hit is not None and hit[2] is text else []
        if not tagged:
            tagged.append(hashlib.sha256(text.encode("utf-8")).hexdigest()[:32])
        tag = tagged[0]
        if held == tag:
            return web.json_response({"unchanged": True, **beside, "tag": tag}, headers={"Cache-Control": "no-store"})
        return web.Response(text=f'{text[:-1]}, "tag": "{tag}"}}', content_type="application/json",
                            headers={"Cache-Control": "no-store"})

    return get_handler


def _store_put_handler(store: JsonStore, key: str, *, merge=None, guard=None,
                       after=None, view=None, require_rev: bool = False, tidy=None, landed=None):
    """The whole-document PUT door of one store: `{key: document, "rev"?}`.

    Who may write it is its route's door (_routes): editConfig, owner-only,
    for the device configuration, because shared state is exactly what a
    non-owner profile must not rewrite for everyone else. The FM store asks for
    reportFault instead, which every profile holds, and its guard then confines
    what a write may contain.

    `merge(request, stored, sent)` turns what a restricted caller sent into
    the document to write; `guard(request, body, stored, new)` then judges the
    merged result and may refuse it by returning a response (a superadmin
    elevation before any record is DELETED); `after(stored, new)` runs once the
    write has landed (the evidence sweep); `landed(stored, new)`, awaited once
    the write has landed and the store's lock is let go (waking the VESTA Agent:
    _fm_wake_agent). `tidy(document, now, judged=None)` drops what the
    store no longer keeps — from the stored copy AND from what was sent, before
    merge and guard, so an expired record is never a removal a guard judges nor
    one a stale copy brings back (_fm_expire). `view` is applied to the 409 body
    too — a stale write must not be a way to read what a GET withholds.

    PUT optionally carries a `rev` (the revision the caller last read, from
    GET's own response) for optimistic concurrency: villa-kiosk is routinely
    open on several devices at once, and a blind overwrite would let the last
    PUT to arrive silently erase whatever a different device wrote moments
    earlier. A stale `rev` is refused (409) with the current value + revision
    — the caller rebases onto that fresher copy and retries (DeviceConfigSync,
    fm/fmApi). `require_rev` refuses a PUT without one (428): the agent must
    always say which copy it changed.

    ⚠️ TWO STORES ARE DELIBERATELY *NOT* WHOLE-DOCUMENT DOORS, AND CONVERGING
    EITHER ONE WOULD BE A PRIVILEGE BUG, NOT A TIDY-UP (found by /dry-audit,
    2026-08-19):

      * TELEMETRY is the mirror image of this contract. Its WRITE is open to
        any authorized session, because a guest's iPhone going white after an
        app switch is precisely the event worth capturing; its READ is
        owner-only, because the ring carries other people's user-agent strings
        and error text. It appends one event into a bounded ring.
      * EVIDENCE PHOTOS are binary blobs on their own POST/GET pair, streamed
        and content-checked rather than parsed as JSON.

    That role difference was once the excuse for a SECOND, hand-written PUT
    handler for the FM store. Copying the handler copied its auth/validation
    but silently NOT its revision check or its lock, so the FM store had no
    concurrency protection at all while the device-config store did. The
    protections now live in JsonStore.update, which no door can skip.
    """
    async def put_handler(request: web.Request) -> web.Response:
        # any JSON: a store takes its bare value as well as {key: value, rev}
        body = await _json_body(request)
        if isinstance(body, web.Response):
            return body
        sent = body.get(key) if isinstance(body, dict) else body
        if not isinstance(sent, type(store.empty)):
            return web.json_response(
                {"error": f"{key} must be a {type(store.empty).__name__}"}, status=400)
        # Only a STRING rev participates in the concurrency check — see
        # _store_revision. A client sending the old numeric form has already
        # lost precision, so its value could never match; treating it as
        # absent lets those through unconditionally rather than failing them
        # forever.
        raw_rev = body.get("rev") if isinstance(body, dict) else None
        expected_rev = raw_rev if isinstance(raw_rev, str) else None
        if require_rev and expected_rev is None:
            return web.json_response(
                {"error": "rev is required: send the revision you last read"}, status=428)

        def change(stored):
            if tidy is not None:
                # one clock for both tidies: what was sent is then judged against this copy (_fm_expire `judged`)
                now = time.time()
                stored = tidy(stored, now)
            if expected_rev is not None and expected_rev != (current := store.rev()):
                # The fresher copy a caller rebases its retry onto — an
                # intermediary caching THIS would be actively harmful, not
                # just stale, hence the explicit no-store.
                raise Veto(web.json_response(
                    {"error": "conflict", key: view(request, stored) if view else stored,
                     "rev": current},
                    status=409, headers={"Cache-Control": "no-store"}))
            new = merge(request, stored, sent) if merge is not None else sent
            if tidy is not None:
                new = tidy(new, now, judged=stored)
            if guard is not None and (veto := guard(request, body, stored, new)) is not None:
                raise Veto(veto)
            return new

        try:
            stored, new, rev = await store.update(change, after)
        except Veto as refused:
            return refused.response
        except StoreUnreadable:
            return _store_unreadable_response(key)
        except StoreTooLarge:
            return web.json_response({"error": f"{key} payload too large"}, status=413)
        if landed is not None:
            await landed(stored, new)
        return web.json_response({"ok": True, "rev": rev})

    return put_handler


# ── Telemetry ────────────────────────────────────────────────────────────────
# A bounded, append-only ring of events reported BY the clients (load timings,
# JS errors, WebGL context loss, iOS background/restore). Exists because the
# failures that matter here only ever reproduce on someone else's device — an
# iPhone in another country going white after an app switch is not something
# any amount of local testing finds. Kept deliberately small and dumb: newest
# N events in one JSON file, no rotation logic, no index, no PII beyond the
# user-agent the browser already sends on every request.
TELEMETRY_MAX_BODY = 64_000
# The ring is bounded by COUNT (telemetry_max_events, up to 5000) AND by
# serialised size: at the count ceiling alone, 5000 x 64 kB events made a
# ~320 MB file that every POST re-read and rewrote whole (2.496.196).
TELEMETRY_MAX_RING_BYTES = 2_000_000
# The ring trims itself to the byte cap, so the store's own cap (a refusal) is
# only ever reached by one event over it — which TELEMETRY_MAX_BODY refuses
# first. Read and changed through TELEMETRY_RING alone, never here: the ring
# lives in memory and this file is its copy.
TELEMETRY = JsonStore("telemetry.json", [], TELEMETRY_MAX_RING_BYTES + TELEMETRY_MAX_BODY)


def _telemetry_ring_after(events: list, max_events: int, max_bytes: int) -> list:
    """The ring to keep: the newest `max_events`, then the newest that fit in
    `max_bytes` once serialised. Pure — tests/proxy-rules.py drives it."""
    kept = events[-max_events:] if max_events > 0 else []
    while len(kept) > 1 and len(json.dumps(kept).encode("utf-8")) > max_bytes:
        # Halve the excess per step rather than one event per step: a ring
        # far over the cap (a raised ceiling later lowered) trims in a few
        # passes, not thousands of full serialisations.
        drop = max(1, len(kept) // 8)
        kept = kept[drop:]
    return kept


def _csp_event(r: dict) -> dict:
    """A browser's Content-Security-Policy violation report, as a telemetry
    event. The policy ships Report-Only (snippets/csp.conf) and until 2.496.207
    reported to nowhere; `report-uri telemetry` now sends each violation here.
    Only the fields that say what was blocked and where are kept, each capped
    — the report body is written by the browser, but its values (the blocked
    URL, the document) are whatever the page held."""
    def text(key: str, cap: int) -> str:
        return str(r.get(key) or "")[:cap]
    line = r.get("line-number")
    return {
        "kind": "csp",
        "directive": text("effective-directive", 120) or text("violated-directive", 120),
        "blocked": text("blocked-uri", 300),
        "source": text("source-file", 300),
        "line": line if isinstance(line, int) and not isinstance(line, bool) else None,
        "document": text("document-uri", 300),
    }


CSP_REPEAT_S = 600


def _with_csp_repeat(events: list, ev: dict) -> list:
    """The ring with one more event, except that a `csp` report the same page already sent in the last ten minutes
    (same rule, same blocked thing, same file, same device) only counts on the first one: `repeats`. The picture
    decoder's eval check alone sent 70 identical reports per load (2026-12-05), burying everything else."""
    if ev.get("kind") == "csp":
        key = tuple(ev.get(k) for k in ("directive", "blocked", "source", "line", "ua"))
        try:
            now = datetime.fromisoformat(ev["at"])
        except (KeyError, TypeError, ValueError):
            now = None
        for prev in reversed(events[-400:]):
            if prev.get("kind") != "csp" or tuple(prev.get(k) for k in (
                    "directive", "blocked", "source", "line", "ua")) != key:
                continue
            try:
                fresh = now is not None and (now - datetime.fromisoformat(prev["at"])).total_seconds() < CSP_REPEAT_S
            except (KeyError, TypeError, ValueError):
                fresh = False
            if fresh:
                prev["repeats"] = int(prev.get("repeats") or 0) + 1
                return list(events)
            break
    return events + [ev]


#: The ring reaches the disk at most this often; a crash loses at most this much diagnostics (a stop writes it).
TELEMETRY_WRITE_EVERY_S = 5.0


class TelemetryRing:
    """The devices' event ring, held in memory: read from its store once, changed here, written back at most every
    TELEMETRY_WRITE_EVERY_S and when the add-on stops. Its readers read it here.

    ⚠️ EACH EVENT REWROTE THE WHOLE FILE (audit, 2026-12-23): up to 2 MB read, parsed and written per event, one after
    the other, so the dozens of reports a page sends as it opens waited seconds behind each other."""

    def __init__(self, store: JsonStore):
        self.store = store
        self.lock = asyncio.Lock()
        self.events: list = []
        self.path: str | None = None          # the file `events` came from (DATA_DIR may move: build_app)
        self.size = 0                         # serialised size, never under the true one; exact again at each trim
        self.dirty = False
        self.timer: asyncio.TimerHandle | None = None
        self.loop: asyncio.AbstractEventLoop | None = None
        self.tasks: set = set()

    async def _load(self) -> None:
        if self.path == self.store.path:
            return
        path = self.store.path
        # a corrupt ring is diagnostics, not a record: it reads as empty and a fresh one takes its place
        self.events = await asyncio.to_thread(self.store.read)
        self.size = len(json.dumps(self.events).encode("utf-8"))
        self.path, self.dirty = path, False

    async def append(self, ev: dict, max_events: int) -> int:
        """Add one event (or count it on the one it repeats). Returns how many the ring holds."""
        async with self.lock:
            await self._load()
            events = _with_csp_repeat(self.events, ev)
            self.size += len(json.dumps(ev).encode("utf-8")) + 2      # a repeat adds less: over, never under
            if self.size > TELEMETRY_MAX_RING_BYTES:
                events = _telemetry_ring_after(events, max_events, TELEMETRY_MAX_RING_BYTES)
                self.size = len(json.dumps(events).encode("utf-8"))
            self.events = events[-max_events:]
            self.dirty = True
            self._write_soon()
            return len(self.events)

    async def read(self) -> list:
        async with self.lock:
            await self._load()
            return list(self.events)

    async def clear(self) -> list:
        """Empty the ring, on the disk too, and return what it held."""
        async with self.lock:
            await self._load()
            held, self.events, self.size, self.dirty = self.events, [], 2, True
        await self.write()
        return held

    def _write_soon(self) -> None:
        loop = asyncio.get_running_loop()
        if self.timer is not None and self.loop is loop:
            return
        self.loop = loop
        self.timer = loop.call_later(TELEMETRY_WRITE_EVERY_S, self._write_now)

    def _write_now(self) -> None:
        self.timer = None
        task = asyncio.create_task(self.write())
        self.tasks.add(task)
        task.add_done_callback(self.tasks.discard)

    async def write(self) -> None:
        """Write the ring if it changed since it was last written. A disk that fails is said; the ring stays here and
        the next event tries again."""
        async with self.lock:
            if not self.dirty or self.path != self.store.path:
                return
            try:
                await self.store.replace(self.events)
                self.dirty = False
            except OSError as err:
                print(f"[supervisor-proxy] the devices' events could not be written ({type(err).__name__})", flush=True)

    async def close(self) -> None:
        """The add-on stops: what is not on the disk yet is written now."""
        if self.timer is not None:
            self.timer.cancel()
            self.timer = None
        await self.write()


TELEMETRY_RING = TelemetryRing(TELEMETRY)


async def telemetry_post_handler(request: web.Request) -> web.Response:
    """Append one client event. Open to ANY authorized session (a guest's
    iPhone failing is exactly the case worth capturing), unlike the owner-only
    config stores. Silently bounded so a looping client can't fill /data."""
    body = await _json_object(request)
    if isinstance(body, web.Response):
        return body
    if isinstance(body.get("csp-report"), dict):
        body = _csp_event(body["csp-report"])
    if len(json.dumps(body).encode("utf-8")) > TELEMETRY_MAX_BODY:
        return web.json_response({"error": "event too large"}, status=413)

    # Server-stamped fields win over anything the client sent, so a bad/spoofed
    # client can't forge them.
    body["at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    body["ua"] = request.headers.get("User-Agent", "")[:300]
    body["role"] = _role_for(request)

    stored = await TELEMETRY_RING.append(body, _telemetry_max_events())
    if body.get("kind") in DEVICE_REPORTS:
        await _publish_render(request.app, body)
    return web.json_response({"ok": True, "stored": stored})


# ── Each device's `render` report, as one Home Assistant sensor ─────────────
# How a device draws the lights (its GPU, uniform buffers on or off, whether
# the room map was built, how many lights have no room), its latest report per
# device. Readable from Home Assistant by anyone helping, with no export: the
# owner's phone lit the next room for three releases while every computer
# showed it right, and only an exported ring could have told them apart
# (owner, 2026-11-16). No person, no IP: a device is named by its browser.
RENDER_SENSOR = "sensor.vesta_ui_devices"
# ...and its latest load, frames, memory and camera reports beside them, each under its kind. WHICH FIELDS EACH KEEPS
# IS WRITTEN DOWN ONCE: /usr/share/vesta/device-reports.json (rootfs/usr/share/vesta/ in the repo), a field's `sensor`,
# read by the app too (src/utils/telemetry.ts types each sender by it, Device telemetry draws each kind's line from it).
# They were listed here, in the app's senders and on the panel, and drifted: the drawing memory (drawMb, drawPx) added
# on 2026-12-05 never reached the sensor (architecture review, 2026-12-14). An unreadable table keeps nothing: no
# device's report is set on the sensor, every event is still in the ring.
def _device_reports(table: dict) -> dict:
    """device-reports.json -> {kind: (field, ...) the sensor keeps}, in the table's order. Pure."""
    out = {}
    for kind, spec in (table.get("kinds") or {}).items():
        fields = (spec or {}).get("fields") or {}
        out[kind] = tuple(f for f, row in fields.items() if isinstance(row, dict) and row.get("sensor") is True)
    return out


DEVICE_REPORTS = _device_reports(_load_vesta_table("device-reports.json", "no device's report reaches the sensor"))
RENDER_KEEP_DAYS = 14


def _device_label(ua: str, scrw: object, scrh: object) -> str:
    """A device as its browser names it: system, browser or app, screen size."""
    ha_app = "Home Assistant/" in ua
    if "iPad" in ua or ("Macintosh" in ua and ha_app and "Mobile" in ua):
        system = "iPadOS"
    elif "iPhone" in ua:
        system = "iOS"
    elif "Android" in ua:
        system = "Android"
    elif "Macintosh" in ua:
        system = "macOS"
    elif "Windows" in ua:
        system = "Windows"
    elif "Linux" in ua:
        system = "Linux"
    else:
        system = "other"
    if ha_app:
        app = "HA app"
        model = re.search(r"Android [\d.]+; ([^;)]+)\)", ua.split("Home Assistant/", 1)[1])
        if model:
            app += f" {model.group(1).strip()}"
    elif "Edg/" in ua:
        app = "Edge"
    elif "Firefox/" in ua:
        app = "Firefox"
    elif "Chrome/" in ua:
        app = "Chrome"
    elif "Safari/" in ua:
        app = "Safari"
    else:
        app = "browser"
    screen = f"{scrw}x{scrh}" if isinstance(scrw, int) and isinstance(scrh, int) else "?"
    return f"{system} · {app} · {screen}"


def _render_devices(devices: dict, label: str, body: dict, now: datetime, kind: str = "render") -> dict:
    """The devices' reports with this one set, older than RENDER_KEEP_DAYS dropped. A `render` report replaces the
    device's render facts at the top level; a `load` or `frames` report replaces its own part (DEVICE_REPORTS), the
    other parts kept. Pure."""
    out: dict = {}
    cutoff = now.timestamp() - RENDER_KEEP_DAYS * 86400
    for name, entry in (devices or {}).items():
        try:
            if datetime.fromisoformat(str(entry.get("at"))).timestamp() >= cutoff:
                out[name] = entry
        except (AttributeError, ValueError):
            continue
    at = now.isoformat(timespec="seconds")
    prev = out.get(label) if isinstance(out.get(label), dict) else {}
    fields = {k: body[k] for k in DEVICE_REPORTS[kind] if k in body}
    parts = {k: prev[k] for k in DEVICE_REPORTS if k != "render" and k in prev}
    if kind == "render":
        out[label] = parts | fields | {"at": at}
    else:
        out[label] = {k: v for k, v in prev.items() if k not in DEVICE_REPORTS} | parts | {kind: fields | {"at": at}, "at": at}
    return out


async def _publish_render(app: web.Application, body: dict) -> None:
    """Set this device's report on RENDER_SENSOR; a villa not reached is no error (the ring has the event)."""
    current = await _villa_state(app, RENDER_SENSOR)
    devices = _render_devices(((current or {}).get("attributes") or {}).get("devices") or {},
                              _device_label(str(body.get("ua", "")), body.get("scrw"), body.get("scrh")),
                              body, datetime.now(timezone.utc), str(body.get("kind")))
    await _set_villa_sensor(app, RENDER_SENSOR, {"state": len(devices), "attributes": {
        "friendly_name": "VESTA UI devices", "icon": "mdi:monitor-cellphone", "devices": devices}})


async def _set_villa_sensor(app: web.Application, entity_id: str, state: dict) -> bool:
    """Set one sensor of this add-on's on the villa's system (its own token). True when it was set; a villa not reached
    is logged, no error."""
    try:
        async with app["session"].post(f"http://{SUPERVISOR}/core/api/states/{entity_id}", headers=AUTH,
                                       json=state, timeout=ClientTimeout(total=10)) as resp:
            if resp.status >= 300:
                print(f"[supervisor-proxy] {entity_id}: Home Assistant answered {resp.status}", flush=True)
            return resp.status < 300
    except (ClientError, OSError, asyncio.TimeoutError) as err:
        print(f"[supervisor-proxy] {entity_id}: not set ({type(err).__name__})", flush=True)
        return False


async def telemetry_get_handler(request: web.Request) -> web.Response:
    """Read the ring back (owner only — it carries other people's user-agents
    and error text). `?clear=1` empties it after reading."""
    events = await (TELEMETRY_RING.clear() if request.query.get("clear") == "1" else TELEMETRY_RING.read())
    return web.json_response(
        {"events": events, "count": len(events)}, headers={"Cache-Control": "no-store"})


# ── Facility Manager data + photo evidence ───────────────────────────────────
# One store holds the whole FM working set (maintenance schedules, completions,
# cost entries, fault tickets). It is a single JSON document rather than four
# because every write comes from one operator on one device at a time, and an
# atomic whole-document replace is far easier to reason about than four stores
# that can disagree with each other mid-edit.
FM_DATA_MAX_BYTES = 4_000_000

# Evidence photos back the compliance record — a maintenance completion or a
# resolved fault is much weaker without one. Stored as plain files beside the
# data rather than base64 inside it, so the JSON stays small and a photo can be
# served with normal HTTP caching.
#
# Deliberately NOT chunked (unlike the GLB upload): the client downscales to
# ~1600px JPEG before sending, which lands around 200 KB — comfortably inside
# the Supervisor ingress body cap, so the chunking machinery would be pure
# complexity for no benefit.
FM_EVIDENCE_NAME = "fm-evidence"
FM_EVIDENCE_MAX_BYTES = 3_000_000     # generous headroom over a downscaled JPEG
# ⚠️ EACH FILE HAD A CAP, THE FOLDER NONE (security audit K1-M2 / K2-6, 2026-12-25): a scripted guest session could
# store photo after photo under new ids until the disk of the villa's system was full. The whole folder (photos and
# documents) holds at most this many files and bytes: a year of a villa's real evidence is a small part of it.
FM_EVIDENCE_STORE_MAX_FILES = 20_000
FM_EVIDENCE_STORE_MAX_BYTES = 4_000_000_000
# ...and a profile that may only report a fault (no `manageFacility`) is refused a new photo while this many, or this
# many bytes of them, wait for a record to name them (the gap FM_EVIDENCE_ORPHAN_GRACE_SECONDS covers): a guest's
# own report carries a few, and a script cannot use up the folder for the people who work in it.
FM_EVIDENCE_WAITING_MAX_FILES = 20
FM_EVIDENCE_WAITING_MAX_BYTES = 30_000_000
# Evidence age limit: the owner's setting in Advanced Settings, 365 days by
# default (one year of history). See _evidence_retention_days().
FM_EVIDENCE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{6,64}$")
# How long an unreferenced photo is kept before it is treated as garbage. It
# exists solely to cover the gap between "uploaded" and "saved": the client
# uploads a photo the moment it is picked, and the record referencing it is
# not written until the operator presses Save. A form left open over lunch
# must not have its attachments deleted underneath it.
FM_EVIDENCE_ORPHAN_GRACE_SECONDS = 12 * 3600
_JPEG_MAGIC = b"\xff\xd8\xff"
# A document (FM_EVIDENCE_KINDS): one self-contained HTML page the VESTA Agent made (an investigation report, ~60 KB:
# its style and charts inline, nothing fetched). The cap is the photo's: generous, and never a way to fill /data.
FM_DOCUMENT_MAX_BYTES = 3_000_000
_HTML_MAGIC = b"<!doctype html"
# ⚠️ A DOCUMENT IS SERVED SANDBOXED (2.496.326). It is HTML from another program, served from the kiosk's own origin —
# where the session cookie and every route live. `sandbox` without allow-scripts gives it a unique origin and no
# script at all; nothing may be fetched (default-src 'none'): only its inline style and data: images (the page's icon,
# its charts are inline SVG). A page made wrong, or by a token that leaked, can show text and nothing else.
FM_DOCUMENT_CSP = "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'"


def _prune_fm_evidence() -> int:
    """Delete evidence older than the retention window. Called opportunistically
    on upload — there is no scheduler in this process, and piggybacking on the
    write path means storage can only grow while it is actively being used."""
    days = _evidence_retention_days()
    if days <= 0:
        return 0                      # retention sweep switched off
    cutoff = time.time() - days * 86400
    removed = 0
    try:
        for name in os.listdir(_data(FM_EVIDENCE_NAME)):
            path = os.path.join(_data(FM_EVIDENCE_NAME), name)
            try:
                if os.path.isfile(path) and os.path.getmtime(path) < cutoff:
                    os.unlink(path)
                    removed += 1
            except OSError:
                pass
    except OSError:
        pass
    return removed


def _evidence_stored(evidence_id, ext: str) -> bool:
    """Whether a file is stored under this id."""
    return (isinstance(evidence_id, str) and bool(FM_EVIDENCE_ID_RE.fullmatch(evidence_id))
            and os.path.isfile(os.path.join(_data(FM_EVIDENCE_NAME), f"{evidence_id}{ext}")))


def _evidence_bytes(ids, ext: str) -> int:
    """The sizes together of the stored files these ids name (one not stored counts nothing)."""
    total = 0
    for i in ids:
        if isinstance(i, str) and FM_EVIDENCE_ID_RE.fullmatch(i):
            try:
                total += os.path.getsize(os.path.join(_data(FM_EVIDENCE_NAME), f"{i}{ext}"))
            except OSError:
                pass
    return total


def _evidence_refusal(dest: str, size: int, facility: bool, referenced: set) -> tuple[int, str] | None:
    """Why one more file of `size` bytes is not stored at `dest`, as (status, the words the app shows), or None.
    `facility`: the caller works in the Facility record (the owner, the facility manager, the VESTA Agent);
    `referenced`: the ids of this kind a record names. Blocking (it lists the folder): called on a worker thread."""
    folder, name = os.path.split(dest)
    ext = os.path.splitext(name)[1]
    # ⚠️ AN UPLOAD UNDER AN ID ALREADY STORED REPLACED THAT FILE (second reader of K2-6): a session that knew a
    # photo's id could swap the picture a record shows. Only those who work in the record may store one again.
    if os.path.lexists(dest) and not facility:
        return 409, "A photo with this id is already stored: it was not replaced."
    files = stored = waiting = waiting_bytes = 0
    try:
        with os.scandir(folder) as entries:
            for entry in entries:
                try:
                    if entry.name == name or not entry.is_file(follow_symlinks=False):
                        continue
                    weight = entry.stat(follow_symlinks=False).st_size
                except OSError:
                    continue
                files, stored = files + 1, stored + weight
                if entry.name.endswith(ext) and entry.name[:-len(ext)] not in referenced:
                    waiting, waiting_bytes = waiting + 1, waiting_bytes + weight
    except OSError:
        pass
    if files + 1 > FM_EVIDENCE_STORE_MAX_FILES or stored + size > FM_EVIDENCE_STORE_MAX_BYTES:
        return 507, "The villa's photo storage is full: nothing more can be kept until older photos are removed."
    if not facility and (waiting + 1 > FM_EVIDENCE_WAITING_MAX_FILES or waiting_bytes + size > FM_EVIDENCE_WAITING_MAX_BYTES):
        return 429, "Too many photos are waiting to be added to a report: try again later."
    return None


async def fm_evidence_post_handler(request: web.Request) -> web.Response:
    """Store one evidence photo, for every profile that may report a fault
    (`reportFault`), guests included: a photo of the cracked panel is the most
    useful thing a guest can contribute, and is worthless if they cannot attach
    it. What a guest may then DO with it stays narrow — see _fm_guest_write_ok.
    A refusal says why in its `error` (the app shows it: utils/storeSave
    refusalOf)."""
    return await _store_evidence(request, facility=_may(_role_for(request), "manageFacility"))


async def _store_evidence(request: web.Request, ext: str = ".jpg", *, facility: bool) -> web.Response:
    """The upload itself, for whichever door let the caller in: the app's
    (/fm-evidence) or the VESTA Agent's (/agent/v1/fm-evidence, /agent/v1/fm-document). Same id rule,
    size cap, type check and atomic write for every kind — one copy of the checks. `ext`: .jpg a photo, .html a
    document (FM_EVIDENCE_KINDS). `facility`: the caller works in the Facility record (the VESTA Agent; a profile
    holding manageFacility): one that does not is held to the photos waiting for a report, and replaces none
    (_evidence_refusal)."""
    photo_id = request.query.get("id", "")
    if not FM_EVIDENCE_ID_RE.fullmatch(photo_id) or ext not in {e for _, e in FM_EVIDENCE_KINDS}:
        return web.json_response({"error": "bad photo id"}, status=400)
    limit = FM_DOCUMENT_MAX_BYTES if ext == ".html" else FM_EVIDENCE_MAX_BYTES

    os.makedirs(_data(FM_EVIDENCE_NAME), exist_ok=True)
    dest = os.path.join(_data(FM_EVIDENCE_NAME), f"{photo_id}{ext}")
    if os.path.realpath(os.path.dirname(dest)) != os.path.realpath(_data(FM_EVIDENCE_NAME)):
        return web.json_response({"error": "bad path"}, status=400)

    body = bytearray()
    async for chunk in request.content.iter_chunked(64 * 1024):
        body.extend(chunk)
        if len(body) > limit:
            return web.json_response({"error": "photo too large" if ext == ".jpg" else "document too large"}, status=413)
    # Same defence as the GLB upload: validate the stream head so this endpoint
    # can't be used to publish an arbitrary file type into /data.
    if ext == ".jpg" and not bytes(body).startswith(_JPEG_MAGIC):
        return web.json_response({"error": "not a JPEG"}, status=400)
    if ext == ".html" and not bytes(body).lstrip()[:len(_HTML_MAGIC)].lower() == _HTML_MAGIC:
        return web.json_response({"error": "not an HTML page"}, status=400)

    # Was a hand-rolled temp-then-replace using a PREDICTABLE "<dest>.part"
    # path and no failure cleanup: two concurrent posts of the same id raced
    # each other through the same temp file, an existing file/symlink at that
    # path was inherited rather than refused, and any exception mid-write
    # orphaned the .part in /data permanently. atomic_write has none of those
    # (fresh mkstemp name, cleanup on every failure path) and is the same
    # primitive the model upload and the JSON stores use.
    field = next(f for f, e in FM_EVIDENCE_KINDS if e == ext)
    referenced = set() if facility else _fm_referenced_evidence_ids(FM_DATA.held().value, field)
    if (refusal := await asyncio.to_thread(_evidence_refusal, dest, len(body), facility, referenced)) is not None:
        return web.json_response({"error": refusal[1]}, status=refusal[0])
    await asyncio.to_thread(atomic_write, dest, lambda out: out.write(body))
    pruned = _prune_fm_evidence()
    return web.json_response({"ok": True, "id": photo_id, "bytes": len(body), "pruned": pruned})


async def fm_evidence_get_handler(request: web.Request) -> web.StreamResponse:
    """Serve one evidence photo back — owner/ops only.

    These are maintenance photographs of the villa's interior, and they were
    readable by ANY authorized session. That included "guest", which on a villa
    configured for a no-PIN look-around mode means anybody who can reach the
    add-on. Confidentiality rested entirely on the photo id being unguessable,
    which is an accident of the id format rather than an access-control
    decision. The stated reason for the open rule — "so a report can show the
    pictures behind each claim" — is unaffected: reports are opened by owner
    and facility-manager profiles, both of which still pass."""
    photo_id = request.match_info.get("id", "")
    if not FM_EVIDENCE_ID_RE.fullmatch(photo_id):
        return web.json_response({"error": "bad photo id"}, status=400)
    path = os.path.join(_data(FM_EVIDENCE_NAME), f"{photo_id}.jpg")
    if not os.path.isfile(path):
        return web.json_response({"error": "not found"}, status=404)
    return web.FileResponse(path, headers={
        # Content-addressed by a random id that is never reused, so this can be
        # cached hard — an evidence photo never changes once written.
        "Cache-Control": "private, max-age=31536000, immutable",
        "Content-Type": "image/jpeg",
    })


async def fm_document_get_handler(request: web.Request) -> web.StreamResponse:
    """Serve one document of a fault (an investigation report) — owner and facility manager only, as a photo is, and
    sandboxed (FM_DOCUMENT_CSP): it opens on the iPad from the fault's card, offline, and can run nothing."""
    doc_id = request.match_info.get("id", "")
    if not FM_EVIDENCE_ID_RE.fullmatch(doc_id):
        return web.json_response({"error": "bad document id"}, status=400)
    path = os.path.join(_data(FM_EVIDENCE_NAME), f"{doc_id}.html")
    if os.path.realpath(os.path.dirname(path)) != os.path.realpath(_data(FM_EVIDENCE_NAME)) or not os.path.isfile(path):
        return web.json_response({"error": "not found"}, status=404)
    # an answer's page in another profile's conversation: theirs (as its picture is: _turn_only)
    if await _turn_only(doc_id, "page", _role_for(request)):
        return web.json_response({"error": "not found"}, status=404)
    return web.FileResponse(path, headers={
        "Cache-Control": "private, max-age=31536000, immutable",      # a random id, never reused: never changes
        "Content-Type": "text/html; charset=utf-8",
        "Content-Security-Policy": FM_DOCUMENT_CSP,
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
    })


DEVICE_CONFIG = JsonStore("device-config.json", {}, DEVICE_CONFIG_MAX_BYTES, migrate=lambda doc: _device_config_today(doc))
device_config_get_handler = _store_get_handler(DEVICE_CONFIG, "config")
device_config_put_handler = _store_put_handler(DEVICE_CONFIG, "config")
# Facility Manager working set — a whole-document store like the device
# config, so it gets the same revision check, lock and validation. The only
# difference is who may write it. /agent/v1/fm-data opens the SAME store.
FM_DATA = JsonStore("fm-data.json", {}, FM_DATA_MAX_BYTES)
fm_data_get_handler = _store_get_handler(
    FM_DATA, "data", view=_fm_reader_view, tidy=_fm_expire, published=_fm_retention,
    stands=(_fm_kept_until, lambda: _evidence_retention_days()))
fm_data_put_handler = _store_put_handler(
    FM_DATA, "data",
    # "guest" is admitted at the ROLE gate (its door asks reportFault) but
    # constrained by the write guard to appending a fault report (see
    # _fm_guest_write_ok): the role check alone would be far too broad.
    # Everything else about the maintenance record stays owner/ops.
    view=_fm_reader_view, merge=_fm_writer_merge,
    guard=_fm_write_guard, after=_fm_after_write, tidy=_fm_expire,
    # a person's step the VESTA Agent acts on wakes it at once (_fm_wake_agent, defined with the inbox below). Only on
    # the people's door: the Agent's own writes (/agent/v1/fm-data) never wake it again.
    landed=lambda stored, new: _fm_wake_agent(stored, new))


# ══ The VESTA Agent interface v1 ═════════════════════════════════════════════
# docs/agent-integration/PLAN.md, workstream A. The VESTA Agent is an OUTSIDE
# client (F1) that always starts the exchange (F2): this add-on never calls it
# and needs no address for it. Everything is under /agent/v1, JSON, and gated
# by one bearer token — the `agent_token` option. Empty token: every route
# answers 404 and the rest of the kiosk behaves exactly as before (F8).
#
# The VESTA Kiosk OWNS this contract. The agent host's self-test checks
# `contract: 1` on /agent/v1/info; a change a v1 client cannot survive is a
# new version, not an edit to this one.

AGENT = "agent"
#: THE AGREEMENT WITH THE AGENT: /usr/share/vesta/agent-contract.json (the
#: roles.json precedent) — version, the fault's shape, the entity-id pattern,
#: read here, by the app, and by the agent host's copy (its CI compares the
#: two). FAIL CLOSED: unreadable, the agent door answers nothing (version 0,
#: no entity id passes). Its message channel (/agent/v1/messages, /choices, and
#: the Kiosk's agent window) was removed in 2.496.445: the agent never used it —
#: people talk to it on Telegram (decision D4, 2026-09-30).
def _load_agent_contract() -> dict:
    return _load_vesta_table("agent-contract.json", "the agent interface refuses every request")


AGENT_CONTRACT_TABLE = _load_agent_contract()
AGENT_CONTRACT = int(AGENT_CONTRACT_TABLE.get("version") or 0)
#: Its settings are rows of OPTIONS: `agent_enabled` (THE switch, above the
#: group on the page) and the `vesta_agent.*` fields.
#: An entity id as the agent may name one (kiosk-rooms, villa-model): checked before an id reaches a template.
AGENT_ENTITY_RE = re.compile(AGENT_CONTRACT_TABLE.get("entityPattern") or r"(?!)")
#: What every Facility record the agent creates or changes carries (PLAN F6) — the agreement's `ticket` (the agent tells
#: its own steps from a person's by them: declared once, architecture review 2026-10-15). Unreadable agreement: the
#: words this server always wrote, so a stamp never goes missing.
_AGENT_TICKET = AGENT_CONTRACT_TABLE.get("ticket") or {}
AGENT_SOURCE = str(_AGENT_TICKET.get("source") or "vesta_agent")
AGENT_NAME = str(_AGENT_TICKET.get("agentStamp") or "VESTA Agent")
AGENT_PRESENCE = JsonStore("agent-presence.json", {}, 10_000)

#: This add-on's own version, for /agent/v1/info. Read once from the Supervisor
#: at start-up (_learn_own_version); the image deliberately does not carry it
#: (see the Dockerfile's LABEL note).
_own_version = "unknown"


def _agent_token() -> str:
    """The configured token, or "" when the agent interface is off.

    ⚠️ THE SWITCH FIRST (`enabled`, default off). A token alone used to be the
    switch; the owner asked for an explicit one, so "is there an agent" is a
    yes/no a person sets — and a token left in the field while the switch is
    off opens nothing. Only `True` counts: a hand-edited "yes" is not a yes."""
    return opt("vesta_agent.token") if opt("agent_enabled") else ""


def _agent_config_warning() -> str | None:
    """What the log says at start when the switch is on and the token cannot
    be used — the Supervisor's form cannot make the token required only while
    the switch is on, so this is where "required" is enforced."""
    if not opt("agent_enabled") or _agent_token():
        return None
    return ("the VESTA Agent is switched on but its token is empty or invalid "
            "(at least 16 characters: letters, digits and . _ ~ + / = -): "
            "the agent stays off until one is set")


def _agent_offline_minutes() -> int:
    return opt("vesta_agent.offline_after_minutes")


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")


def _iso_epoch(value) -> float | None:
    """An ISO-8601 timestamp as epoch seconds, or None if it is not one."""
    if not isinstance(value, str) or not value:
        return None
    try:
        dt = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.timestamp()


def _agent_refuse(request: web.Request, capability: str | None = None,
                  message: str = "forbidden") -> web.Response | None:
    """The agent's door (see Door) on every /agent/v1 route: _refuse's twin
    for a caller that is not a browser.

    404 while no token is configured: the interface does not exist, and says
    nothing about why. Otherwise `Authorization: Bearer <agent_token>`,
    compared in constant time.

    ⚠️ A WRONG OR MISSING TOKEN COUNTS TOWARD THE SAME LOCKOUT AS A WRONG
    PASSCODE (PLAN A3): per source address, with the global rate as the
    backstop, in the agent's own bucket so it can never lock a profile out.

    ⚠️ THE TOKEN IS COMPARED FIRST, AND THE RIGHT ONE ALWAYS PASSES. The
    lockout used to be asked before the token was read, so fifty wrong tokens
    from anyone cut the real Agent off for as long as the sender went on. A
    token is 16 random characters at least: the lockout slows no guess of it,
    it only answers the wrong ones, and it never stands in the Agent's way.

    ⚠️ NEVER A COOKIE, NEVER INGRESS. A signed-in browser, or Home Assistant's
    own Ingress, gets no further here than anyone else without the token —
    this door is the agent's alone, and _authorized() (the kiosk's door) in
    turn never looks at the token.
    """
    configured = _agent_token()
    if not configured:
        return web.json_response({"error": "not found"}, status=404)
    ip = _client_ip(request)
    header = request.headers.get("Authorization", "")
    sent = header[7:].strip() if header[:7].lower() == "bearer " else ""
    if not sent or not hmac.compare_digest(sent.encode(), configured.encode()):
        retry_after = SIGN_IN.wait(AGENT, ip)
        if retry_after > 0:
            return web.json_response({"error": "locked", "retryAfter": retry_after}, status=429)
        SIGN_IN.wrong(AGENT, ip)
        return _unauthorized()
    SIGN_IN.right(AGENT, ip)
    if capability is not None and not _may(AGENT, capability):
        return _forbidden(message)
    return None


# ── Facility records written by the agent (PLAN A5) ─────────────────────────

def _fm_agent_merge(request: web.Request, stored, value):
    """Stamp every record the agent created or changed (PLAN A5, F6).

    ⚠️ STAMPED HERE, NOT TRUSTED FROM THE AGENT. `source: "vesta_agent"` is
    what the Kiosk shows as "By VESTA Agent", and a marker the writer sets
    itself is a marker the writer can forget. A record the agent sends back
    exactly as it read it is left untouched — reading and re-saving the
    document must not claim every record in the villa.
    """
    if not isinstance(stored, dict) or not isinstance(value, dict):
        return value
    now = _now_iso()
    out = dict(value)
    for name in FM_RECORD_COLLECTIONS:
        items = value.get(name)
        if not isinstance(items, list):
            continue
        before = _fm_by_id(stored, name)
        stamped = []
        for it in items:
            old = before.get(str(it.get("id"))) if isinstance(it, dict) else None
            if not isinstance(it, dict) or it.get("id") is None or old == it:
                stamped.append(it)
                continue
            it = dict(it, source=AGENT_SOURCE, updatedAt=now)
            if name == "completions":
                it["by"] = AGENT_NAME
            if name == "tickets" and isinstance(it.get("updates"), list):
                prior = len(old.get("updates") or []) if isinstance(old, dict) else 0
                it["updates"] = [
                    dict(u, by=u.get("by") or AGENT_NAME)
                    if i >= prior and isinstance(u, dict) else u
                    for i, u in enumerate(it["updates"])]
            stamped.append(it)
        out[name] = stamped
    return out


def _fm_agent_write_guard(request: web.Request, body, old, new):
    """What the agent may NOT do to the Facility record (PLAN A5, F6).

    It may read, create and update records. It may never remove one: a whole
    document that omits a record IS a delete, so the rule is on the shape of
    the change, like the guest's. There is no elevation path for the agent —
    the superadmin code is a person's.

    ⚠️ NOR MAY IT DROP A PHOTO FROM A RECORD IT KEEPS. _fm_after_write deletes
    a photo file the moment nothing references it, so removing a photo id is a
    delete of evidence by another name — the loophole the plan's "the agent
    cannot delete, so cannot orphan photos" did not see.
    """
    ch = _fm_classify(old, new)
    if ch.unknown_keys:
        return _forbidden(f"The VESTA Agent may not change `{sorted(ch.unknown_keys)[0]}`.")
    if (bad := _fm_invalid_response(ch)) is not None:
        return bad
    if any(ch.removed.values()):
        what = ", ".join(f"{len(v)} from {n}" for n, v in ch.removed.items() if v)
        return _forbidden(f"The VESTA Agent may not delete Facility records (this write "
                          f"removes {what}). Deleting stays with people.")
    if ch.dropped_photos:
        name, rid = sorted(ch.dropped_photos)[0]
        return _forbidden(f"The VESTA Agent may not remove photos from a record "
                          f"({name} {rid}): that would delete the evidence.")
    if ch.dropped_documents:
        name, rid = sorted(ch.dropped_documents)[0]
        return _forbidden(f"The VESTA Agent may not remove documents from a record "
                          f"({name} {rid}): that would delete the evidence.")
    return None


agent_fm_get_handler = _store_get_handler(FM_DATA, "data", tidy=_fm_expire,
                                          stands=(_fm_kept_until, lambda: _evidence_retention_days()))
agent_fm_put_handler = _store_put_handler(
    FM_DATA, "data", merge=_fm_agent_merge, guard=_fm_agent_write_guard, after=_fm_after_write,
    require_rev=True, tidy=_fm_expire)


async def agent_fm_evidence_handler(request: web.Request) -> web.Response:
    """Attach a photo: the same checks and limits as the app's upload."""
    return await _store_evidence(request, facility=True)


async def agent_fm_document_handler(request: web.Request) -> web.Response:
    """Store one HTML page: a fault's (the investigation report a person asked to keep with it: owner, 2026-10-11),
    referenced by its documentIds and deleted with it (_fm_after_write); or a report's (ticket 20 of "One inbox"), named
    by a kept VESTA message's `page` and kept while that message is (_report_pages), then the records-kept days."""
    return await _store_evidence(request, ".html", facility=True)


# ── Presence (PLAN A7) ───────────────────────────────────────────────────────

async def agent_heartbeat_handler(request: web.Request) -> web.Response:
    """The agent says it is alive, with an optional status text.

    ⚠️ PERSISTED, SO A RESTART NEVER SHOWS A FALSE "ONLINE". Presence is
    computed from the last heartbeat's time on every read; an in-memory flag
    would come back from a restart either stale or wrong."""
    status = cadence = ask = None
    if request.can_read_body:
        # any JSON: a beat whose body is not an object still counts (no status, no cadence)
        body = await _json_body(request)
        if isinstance(body, web.Response):
            return body
        status = body.get("status") if isinstance(body, dict) else None
        if status is not None and (not isinstance(status, str) or len(status) > 200):
            return web.json_response({"error": "status must be a string of at most 200 characters"},
                                     status=400)
        cadence = body.get("cadence") if isinstance(body, dict) else None
        ask = _agent_ask(body.get("ask")) if isinstance(body, dict) else None
    # ⚠️ A MALFORMED CADENCE NEVER REFUSES THE BEAT (owner, 2026-10-19). It answered 400 before the beat was recorded,
    # so a running Agent whose timing had one wrong field showed Offline for good. The beat counts; the timing is
    # dropped (stored null: the Kiosk then gives no number), logged once, and the answer says why.
    why = _agent_cadence_problem(cadence) if cadence is not None else None
    await AGENT_PRESENCE.replace({"last_seen": time.time(), "status": status,
                                  "cadence": _agent_cadence(cadence), "ask": ask})
    answer = {"ok": True, "offline_after_minutes": _agent_offline_minutes(), **_heartbeat_settings()}
    global _CADENCE_REFUSAL_LOGGED
    if why is not None:
        answer["cadence"] = f"refused: {why}"
        if _CADENCE_REFUSAL_LOGGED != why:
            print(f"[supervisor-proxy] agent heartbeat: cadence dropped ({why}); the beat still counts", flush=True)
            _CADENCE_REFUSAL_LOGGED = why
    else:
        _CADENCE_REFUSAL_LOGGED = None
    return web.json_response(answer)


#: NOT STORED: what _villa_setting hands a reader for a setting the villa's file does not hold (its own default then).
NOT_STORED = object()


class VillaSetting:
    """One of the villa's shared settings (device-config.json, the Kiosk's SHARED_KEYS) as this server reads it, in
    today's shape (DEVICE_CONFIG migrates what an older Kiosk stored: _device_config_today). `read(raw)`: the stored
    value, or NOT_STORED, to the value used. `unreadable`: what a file that exists and cannot be read (or holds the
    wrong shape) means; None is "cannot tell", which the heartbeat leaves out of its answer."""
    __slots__ = ("read", "unreadable")

    def __init__(self, read, unreadable):
        self.read, self.unreadable = read, unreadable


def _asleep_ids(raw) -> list[str]:
    """Entity ids only (AGENT_ENTITY_RE), each once, sorted; not stored or another shape: none."""
    return sorted({e for e in raw if isinstance(e, str) and AGENT_ENTITY_RE.fullmatch(e)}) if isinstance(raw, list) else []


#: The languages a chat can read VESTA's messages in (the agreement's recipients.languages): code → name.
CHAT_LANGUAGES: dict = (AGENT_CONTRACT_TABLE.get("recipients") or {}).get("languages") or {}


def _kept_chat_languages(raw):
    """Each chat's language as it is kept (the app's recipients parseChatLanguages): a notify entity id → a code of
    CHAT_LANGUAGES, in their order, any other entry left out; another shape: NOT_STORED."""
    if not isinstance(raw, dict):
        return NOT_STORED
    return {k: v for k, v in raw.items() if isinstance(k, str) and k.startswith("notify.")
            and AGENT_ENTITY_RE.fullmatch(k) and isinstance(v, str) and v in CHAT_LANGUAGES}


def _chat_languages(raw) -> dict[str, str]:
    """Each chat's language (Settings › Messages › Who gets the messages), sorted by id; not stored or another shape:
    none (every chat English)."""
    kept = _kept_chat_languages(raw)
    return dict(sorted(kept.items())) if kept is not NOT_STORED else {}


def _entity_ids(raw):
    """A villa list of devices as it is kept (villa-settings.json `lists`, the app's keptEntityIds): entity ids
    (AGENT_ENTITY_RE), each once, in their order; no list: NOT_STORED."""
    if not isinstance(raw, list):
        return NOT_STORED
    return list(dict.fromkeys(e for e in raw if isinstance(e, str) and AGENT_ENTITY_RE.fullmatch(e)))


def _villa_keep(name: str, raw):
    """⚠️ THE ONE RULE FOR A VILLA SETTING'S VALUE (architecture review, owner approved 2026-11-20): what is kept of a
    value sent or stored for the row `name` (villa-settings.json `settings`), by its kind; NOT_STORED: not kept (the
    setting reads its default). The app's own copy is kept by the same rule (src/config/villaSettings.ts
    keptVillaValue), through the same examples. A number out of range is kept at the nearest bound and a fraction as
    its whole part, as this server always read one: an owner's "keep 99999 days" keeps the most allowed, never the
    default's one year, which would delete more. Before, the Kiosk dropped such a number and this server clamped it,
    and the file held whatever was sent."""
    row = _villa_row(name)
    kind = row.get("kind")
    is_number = isinstance(raw, (int, float)) and not isinstance(raw, bool) and math.isfinite(raw)
    if kind == "number":
        return raw if is_number else NOT_STORED
    if kind == "int":
        lo, hi = row.get("min"), row.get("max")
        if not is_number or not all(isinstance(b, int) and not isinstance(b, bool) for b in (lo, hi)):
            return NOT_STORED
        return max(lo, min(hi, int(raw)))
    if kind == "text":
        return raw if isinstance(raw, str) else NOT_STORED
    if kind == "entity":
        return raw if isinstance(raw, str) and (raw == "" or AGENT_ENTITY_RE.fullmatch(raw)) else NOT_STORED
    if kind == "switch":
        return raw if isinstance(raw, bool) else NOT_STORED
    if kind == "record":
        return raw if isinstance(raw, dict) else NOT_STORED
    return raw                               # a row this server cannot read: kept as sent (nothing dropped on a guess)


def _villa_kept(doc: dict) -> dict:
    """`doc` with every villa setting it holds as its rule keeps it (_villa_keep for each row, _entity_ids for each
    list, _kept_chat_languages); a value not kept is dropped."""
    table = VILLA_SETTINGS_TABLE if isinstance(VILLA_SETTINGS_TABLE, dict) else {}
    rules = {**{name: (lambda raw, n=name: _villa_keep(n, raw)) for name in (table.get("settings") or {})},
             **{name: _entity_ids for name in (table.get("lists") or ())},
             "chatLanguages": _kept_chat_languages}
    out = dict(doc)
    for name, keep in rules.items():
        if name in out and (kept := keep(out[name])) is not NOT_STORED:
            out[name] = kept
        else:
            out.pop(name, None)
    return out


def _villa_empty_sensor(raw) -> str:
    """An entity id (AGENT_ENTITY_RE), or "" — none picked, or a value that is not one."""
    return raw if isinstance(raw, str) and AGENT_ENTITY_RE.fullmatch(raw) else ""


def _full_screen_bounds() -> tuple[int, int, int] | None:
    """(default, min, max) of a full-screen time (villa-settings.json `fullScreenSeconds`); None when unreadable."""
    row = _villa_row("fullScreenSeconds")
    values = tuple(row.get(k) for k in ("default", "min", "max"))
    return values if all(isinstance(v, int) and not isinstance(v, bool) for v in values) else None


def _seconds_ok(raw) -> bool:
    """A full-screen time the villa may hold: whole seconds within the table's bounds (the app's fullScreenSecondsOk)."""
    bounds = _full_screen_bounds()
    return (bounds is not None and isinstance(raw, int) and not isinstance(raw, bool)
            and bounds[1] <= raw <= bounds[2])


def _full_screen_items(raw: list) -> list:
    """Today's list as the app reads it (AppConfig parseFullScreen): each item a title and an accepted time, each title
    once; anything else left out."""
    seen, out = set(), []
    for f in raw:
        r = f if isinstance(f, dict) else {}
        title, seconds = r.get("title"), r.get("seconds")
        if not isinstance(title, str) or not title or title in seen or not _seconds_ok(seconds):
            continue
        seen.add(title)
        out.append({"title": title, "seconds": seconds})
    return out


def _device_config_today(doc):
    """The villa's settings (device-config.json) in today's shape: what an older Kiosk stored read into it, then the
    keys it retired dropped (villa-settings.json `retired`), then each villa setting as its rule keeps it (_villa_kept):
    the PUT door's write goes through this (JsonStore migrate), so the file only ever holds kept values. The app's own
    copy is read the same way (src/config/migrations.ts), through the same examples (villa-settings.json `examples`:
    tests/store-doors.py).

    ⚠️ ONE PLACE, AND THIS SERVER'S (architecture review round 17): the file is this server's, so it migrates it on
    every read and every write, and writes it back once at start (JsonStore.settle). Each tablet migrated its copy by
    hand on two paths, and this server read the old keys a third way, with no upper bound on the time (100000 seconds
    here, 60 on the tablet). An older Kiosk's titles and one time for all (`fullScreenFor`, `ringShownForS`, to
    2.496.669) read as each title with that time, or the default when it was not one the field takes. An unreadable
    table migrates nothing: the document is handed over as stored (nothing dropped on a guess)."""
    bounds = _full_screen_bounds()
    retired = VILLA_SETTINGS_TABLE.get("retired") if isinstance(VILLA_SETTINGS_TABLE, dict) else None
    if not isinstance(doc, dict) or bounds is None or not isinstance(retired, list):
        return doc
    out = {k: v for k, v in doc.items() if k not in retired}
    if isinstance(doc.get("fullScreen"), list):
        out["fullScreen"] = _full_screen_items(doc["fullScreen"])
    elif isinstance(doc.get("fullScreenFor"), list):
        seconds = doc.get("ringShownForS") if _seconds_ok(doc.get("ringShownForS")) else bounds[0]
        out["fullScreen"] = _full_screen_items([{"title": t, "seconds": seconds} for t in doc["fullScreenFor"]])
    return _villa_kept(out)


def _full_screen_longest(raw) -> int:
    """The longest any full-screen announcement holds the screen (device-config.json `fullScreen`: [{title, seconds}],
    each its own, owner 2026-11-03, today's shape), in seconds; none picked, not stored or another shape: 0."""
    items = _full_screen_items(raw) if isinstance(raw, list) else []
    return max((f["seconds"] for f in items), default=0)


def _villa_default(name: str, kind: type, fallback):
    """A setting's default from its row (villa-settings.json), or `fallback` when the table cannot tell."""
    value = _villa_row(name).get("default")
    return value if isinstance(value, kind) else fallback


#: ⚠️ ONE READER OF THE VILLA'S SETTINGS, AND WHAT "CANNOT READ" MEANS FOR EACH (architecture review, 2026-10-30).
#: Each was read on its own, most by the degrading read meant for display: a device-config.json that could not be read
#: told the VESTA Agent "nothing sleeps, maintenance off", and the Agent overwrote what it kept — every sleeping
#: battery sensor reported offline, maintenance off for VESTA while the top bar said "Maintenance". Now:
#:   unavailableByDesign  the devices asleep by design (Advanced Settings › Devices); unreadable: cannot tell
#:   maintenanceMode      only a stored true is on (Advanced Settings › System); unreadable: cannot tell
#:   presenceSensor       the villa's "empty" sensor (Settings › Villa; on = empty); unreadable: cannot tell
#:   chatLanguages        each chat's language (Settings › Messages › Who gets the messages); unreadable: cannot tell
#:   recordsKeptDays      what the sweep deletes by; unreadable: 0, keep everything (_evidence_retention_days)
#:   fullScreen           the longest a full-screen announcement holds the screen; unreadable: not set (_ring_current_s)
VILLA_SETTINGS: dict[str, VillaSetting] = {
    "unavailableByDesign": VillaSetting(_asleep_ids, None),
    "maintenanceMode": VillaSetting(
        lambda raw: raw if isinstance(raw, bool) else _villa_default("maintenanceMode", bool, False), None),
    "presenceSensor": VillaSetting(_villa_empty_sensor, None),
    "chatLanguages": VillaSetting(_chat_languages, None),
    "recordsKeptDays": VillaSetting(_records_kept_days, 0),
    "fullScreen": VillaSetting(_full_screen_longest, 0),
}


def _villa_settings_stored() -> dict | None:
    """Each of VILLA_SETTINGS as the villa's file stores it (NOT_STORED when it does not), or None when the file cannot
    be read. ⚠️ THE FILE IS READ ONCE PER CHANGE, NOT ONCE PER ASK (2026-12-23: the Agent waited 18 s for an answer):
    every repaired fault of the Facility record asked for `recordsKeptDays` at every read and save of the record, each
    ask read and parsed the whole settings file, on the loop that answers every page. The store's own holding
    (JsonStore.held): the same file, unchanged and settled, gives what was read from it; anything else is read."""
    reading = DEVICE_CONFIG.held()
    doc = reading.value
    return reading.derived("settings", lambda: (
        {name: doc.get(name, NOT_STORED) if isinstance(doc, dict) else NOT_STORED for name in VILLA_SETTINGS}
        if reading.readable else None))


def _villa_setting(name: str):
    """The villa's setting `name` (VILLA_SETTINGS) as stored now, or what its row says an unreadable file means."""
    row = VILLA_SETTINGS[name]
    stored = _villa_settings_stored()
    return row.unreadable if stored is None else row.read(stored[name])


#: The villa's settings every heartbeat's answer carries (agent-contract.json `heartbeat.answer`): stored name → the
#: answer's key. ⚠️ THE KIOSK OWNS THEM (owner, 2026-10-21 and 2026-10-29): the Kiosk is always installed, the Agent
#: may not be. A key this server cannot vouch for (the file unreadable) is LEFT OUT, never sent empty: the Agent keeps
#: what it was last told when a key is absent, as it does for an older Kiosk. Never a refused beat.
HEARTBEAT_SETTINGS = {"unavailableByDesign": "unavailableByDesign", "maintenanceMode": "maintenance",
                      "presenceSensor": "villaEmptySensor", "chatLanguages": "chatLanguages"}


def _heartbeat_settings() -> dict:
    """The answer's keys for HEARTBEAT_SETTINGS, without the ones that cannot be told."""
    told = {key: _villa_setting(name) for name, key in HEARTBEAT_SETTINGS.items()}
    return {key: value for key, value in told.items() if value is not None}


#: The last malformed-cadence reason logged — one line per new reason, not one per beat (every few minutes).
_CADENCE_REFUSAL_LOGGED: str | None = None


def _agent_cadence_problem(value) -> str | None:
    """Why a heartbeat's `cadence` is not agent-contract.json's shape, or None when it is (_agent_cadence's rule)."""
    if not isinstance(value, dict):
        return "cadence must be an object {checkMinutes, nightlyAt}"
    minutes, nightly = value.get("checkMinutes"), value.get("nightlyAt")
    if not (isinstance(minutes, int) and not isinstance(minutes, bool) and 1 <= minutes <= 1440):
        return "checkMinutes must be a whole number 1-1440"
    if not (isinstance(nightly, str) and _HHMM.fullmatch(nightly)):
        return "nightlyAt must be HH:MM"
    return None


#: A villa time as the heartbeat's cadence says it.
_HHMM = re.compile(r"(?:[01]\d|2[0-3]):[0-5]\d")


def _agent_cadence(value) -> dict | None:
    """The agent's own timing as its heartbeat says it (agent-contract.json `heartbeat.cadence`), or None when it is
    not that shape. ⚠️ THE AGENT'S CLOCK, TOLD — NOT COPIED (architecture review, 2026-10-15): the Overview's (i) said
    "checks every 5 minutes, nightly check at 02:00" whatever the villa had set. Only these three are kept: anything else
    an older Agent sends is dropped, never refused."""
    if _agent_cadence_problem(value) is not None:
        return None
    # when its look last started (owner, 2026-10-21: the Next check's time moved every minute, "now + 5 min"): kept
    # only as a moment that parses; anything else is dropped like any other key
    look = value.get("lastLookAt")
    return {"checkMinutes": value["checkMinutes"], "nightlyAt": value["nightlyAt"],
            **({"lastLookAt": look} if isinstance(look, str) and len(look) <= 40 and _iso_epoch(look) is not None else {})}


ASK_LINKS = ("heard", "answered", "aloud")


def _agent_ask(value) -> list | None:
    """What stops a question asked in the VESTA UI, as the agent's heartbeat says it (agent-contract.json
    `heartbeat.fields.ask`): each {"link": its part, "say": its sentence}, [] when nothing does; None when the beat says
    none (an Agent that does not look) or says them in another shape. A bare sentence (an Agent before parts were
    named, architecture review 2026-12-05) is kept with no part. ⚠️ DROPPED, NEVER REFUSED, as a malformed cadence:
    the beat still counts."""
    if not isinstance(value, list) or len(value) > 5:
        return None
    out = []
    for v in value:
        if isinstance(v, str):
            v = {"say": v}
        if not isinstance(v, dict) or set(v) - {"link", "say"}:
            return None
        say, link = v.get("say"), v.get("link")
        if not isinstance(say, str) or not 0 < len(say) <= 200 or (link is not None and link not in ASK_LINKS):
            return None
        out.append({"link": link, "say": say})
    return out


def _vesta_ask() -> list:
    """What stops a question asked now, for the page's "Ask VESTA" button (owner, 2026-12-04): the last heartbeat's
    sentences while the Agent is online; [] otherwise (offline, the button is not shown at all)."""
    presence = _agent_presence()
    return presence.get("ask") or [] if presence.get("state") == "online" else []


def _agent_presence() -> dict:
    """not_configured / offline / online, from the token and the last heartbeat.

    ⚠️ THE CADENCE ONLY WHILE ONLINE (architecture review, 2026-10-19): the last heartbeat's stored timing was answered
    whatever the state, so every card read "Next check: within 5 min" and the (i) "it checks every 5 minutes" days
    after the Agent had stopped. ONE owner of "is there a clock": an offline Agent has none (null), and the Kiosk then
    says "by the VESTA Agent" / "it checks regularly" on its own."""
    if not _agent_token():
        return {"state": "not_configured"}
    minutes = _agent_offline_minutes()
    doc = AGENT_PRESENCE.read()
    last = doc.get("last_seen") if isinstance(doc, dict) else None
    last = float(last) if isinstance(last, (int, float)) else None
    online = last is not None and 0 <= time.time() - last < minutes * 60
    return {
        "state": "online" if online else "offline",
        "last_seen": datetime.fromtimestamp(last, timezone.utc).isoformat(timespec="seconds")
        .replace("+00:00", "Z") if last else None,
        "status": doc.get("status") if isinstance(doc, dict) else None,
        "cadence": _agent_cadence(doc.get("cadence")) if online and isinstance(doc, dict) else None,
        "ask": _agent_ask(doc.get("ask")) if online and isinstance(doc, dict) else None,
        "offline_after_minutes": minutes,
    }


async def agent_status_handler(request: web.Request) -> web.Response:
    """The Kiosk's view of the agent, for owner and facility manager."""
    return web.json_response(_agent_presence(), headers={"Cache-Control": "no-store"})


# ── The villa's announcements (ha-commands.json `announcement`) ─────────────
# What the villa's automations announce — the doorbell, an alarm, the weekly test — as the one event they fire beside
# their Telegram message. ⚠️ ONE LISTENER, AND IT IS THIS PROCESS (owner, 2026-10-28, "One inbox"): not each page,
# which would lose what arrived while no tablet was open and would have to hear the bus event itself (a guest session
# relayed a raw bus event is the leak 2.496.556 closed); not the VESTA Agent, so a ring reaches the tablet with the
# Agent stopped. Kept for the villa's records-kept days, like the Facility record; a page reads the store, and waits on
# it for the next one (ANNOUNCEMENT_WAIT_S), so the event type never joins the non-owner `events` list.
ANNOUNCEMENT_EVENT = str(HA_COMMANDS.get("announcement") or "")
#: One announcement's finished text, at most (the layout's HTML; a Telegram message is 4096 characters).
ANNOUNCEMENT_TEXT_MAX = 16_000
ANNOUNCEMENTS_MAX_BYTES = 2_000_000
class Feed:
    """A numbered list the add-on keeps for every page, and wakes them on (review Q 4, 2026-10-28): each record one
    `seq` above the last, tidied under its store's lock (`tidy`: what is still kept; `after`: run once a write landed,
    a photo sweep), read whole or after a page's last, a read held open until the next one comes. ⚠️ ONE PLACE for the
    numbering, the tidying, the waking and the answer to a page whose store started again: the announcements are its
    first kind; the reports and VESTA's conversation (tickets 20-21 of "One inbox") bring only their record, their
    merge and their tidy."""

    def __init__(self, store: "JsonStore", tidy, after=None, stands=None):
        self.store, self.tidy, self.after = store, tidy, after
        # `(until(kept, now), by())`: how long what `tidy` kept of one file stays what it keeps (`seen`); None: tidied
        # at every read
        self.stands = stands
        store.rolls = True
        # ⚠️ THE LAST NUMBER GIVEN, KEPT APART (review Q round 2): numbered from what is stored, a store tidied empty
        # (every record past the records-kept days) started again at 1, and an open page took the next one for a store
        # started again and showed it as no news. Only a reinstall (both files gone) starts again.
        self.mark = JsonStore(f"{store.name.removesuffix('.json')}-last.json", 0, 64)
        # set when one is kept, then replaced: a read waits on the one current when it read
        self._kept = asyncio.Event()

    def _last(self, items: list) -> int:
        """The last number given: the highest kept, or the mark when every one since was tidied away."""
        mark = self.mark.read()
        return max([a["seq"] for a in items if isinstance(a, dict) and isinstance(a.get("seq"), int)]
                   + [mark if isinstance(mark, int) else 0])

    def items(self) -> list:
        """What is kept now (tidied, records with a number only). Blocking: called on a worker thread."""
        return self.tidy(self.store.read())

    def seen(self) -> tuple[object, list]:
        """(what the file holds, what is kept of it now), for a page's wait and its list of what is still kept: FROM THE
        STORE'S ONE READING (JsonStore.held), the file read and tidied once per change and not at every wait
        (2026-12-24: an open page with nothing new read each feed whole three times every 25 s, five for a profile
        without cameras, 9 ms a pass at 637 KB). ⚠️ FOR READS THAT CHANGE NOTHING: a page's read, and which photos are
        the current notification's (_current_photos: the ones a read names to a profile without cameras, and the ones
        a photo's door, announcement_photo_handler, serves it; the same file gives the same reading, so the same
        answer as the file itself). A press, a conversation's file's door (_turn_only) and a sweep read the file itself
        (`items`). Blocking on a change: called on a worker thread."""
        reading = self.store.held()
        if self.stands is None:
            return reading.value, self.tidy(reading.value)
        return reading.value, list(reading.derived("tidied", lambda: self.tidy(reading.value),
                                                   self.stands[0], self.stands[1]()))

    async def add(self, make, merge=lambda stored, rec: stored + [rec]) -> dict:
        """Keep the record `make(seq)` makes, numbered one above the last, `merge`d into what is kept (one line per
        key, for the announcements), and wake every page waiting for it."""
        made: dict = {}

        def change(stored):
            stored = stored if isinstance(stored, list) else []
            made["rec"] = make(self._last(stored) + 1)
            return self.tidy(merge(stored, made["rec"]))

        try:
            await self.store.update(change, after=self.after)
        except StoreUnreadable:
            # Not a record anyone else writes: a corrupt file starts again rather than lose every one from here on,
            # numbered on from the mark (the pages hold numbers up to it).
            made["rec"] = make(self._last([]) + 1)
            await self.store.replace([made["rec"]])
        await self.mark.replace(made["rec"]["seq"])
        woken, self._kept = self._kept, asyncio.Event()
        woken.set()
        return made["rec"]

    async def remove(self, seq: int) -> bool:
        """Remove the record numbered `seq` (a superadmin's erase, message_erase_handler); whether one was kept. Every
        page waiting is woken: its next read names what is still kept, so it drops the record too."""
        hit: dict = {}

        def change(stored):
            stored = stored if isinstance(stored, list) else []
            left = [a for a in stored if not (isinstance(a, dict) and a.get("seq") == seq)]
            hit["was"] = len(left) < len(stored)
            return self.tidy(left)

        await self.store.update(change, after=self.after)
        if hit.get("was"):
            woken, self._kept = self._kept, asyncio.Event()
            woken.set()
        return bool(hit.get("was"))

    async def read(self, after: int | None, wait_s: float) -> tuple[list, int, int]:
        """(the records after `after` — all with None —, the last number given, and the FIRST still kept: a page drops
        what it holds below it, so a tablet left on lists exactly what the add-on keeps, never a record tidied away
        long ago — review Q round 2). With `after`, an answer with nothing waits up to `wait_s` for the next one (0:
        answered at once, a page that came back asking what it missed). A last number below the page's own means the
        store started again (a reinstall): answered at once, so the page reads it whole."""
        def answer() -> tuple[list, int, int, bool]:
            stored, items = self.seen()
            last = self._last(items)
            first = min((a["seq"] for a in items), default=last + 1)
            pruned = isinstance(stored, list) and len(items) < len(stored)
            return [a for a in items if after is None or a["seq"] > after], last, first, pruned

        # Taken BEFORE the read: one kept between the read and the wait has already set this event, never a newer one.
        kept = self._kept
        items, last, first, pruned = await asyncio.to_thread(answer)
        if pruned:
            # Past what is kept (the records-kept days): deleted now, under the store's lock, not at the next one (a
            # "keep for ever" set afterwards must not bring them back).
            try:
                await self.store.update(self.tidy, after=self.after)
            except (StoreUnreadable, StoreTooLarge, OSError):
                pass
        if after is not None and not items and last >= after and wait_s > 0:
            try:
                await asyncio.wait_for(kept.wait(), wait_s)
            except asyncio.TimeoutError:
                pass
            items, last, first, _ = await asyncio.to_thread(answer)
        return items, last, first


ANNOUNCEMENTS = JsonStore("announcements.json", [], ANNOUNCEMENTS_MAX_BYTES + ANNOUNCEMENT_TEXT_MAX)
#: How long a page's read waits for the next announcement before answering "nothing new" (under every proxy's idle
#: timeout on the way: Ingress, nginx's 60s, a tunnel's 100s).
ANNOUNCEMENT_WAIT_S = 25
#: The listener's pause before reconnecting after the villa's system went away, doubled up to the ceiling.
ANNOUNCEMENT_RETRY_S = (5, 60)
#: What an announcement may say about itself beside its text (2026-10-28): `key` ties a first message to its rewrite
#: (the doorbell's ring and its "Opened at …"), `buttons` are telegram_bot's own ([[label, command], …]).
ANNOUNCEMENT_KEY_MAX = 200
ANNOUNCEMENT_BUTTONS_MAX = 6
ANNOUNCEMENT_BUTTON_TEXT_MAX = 64
#: The villa's media folder (config.yaml `map: media`, read-only): where an announcement's `photos` are, the cameras'
#: snapshots taken for it. The add-on copies it into its own store the moment the announcement arrives, so the next
#: ring cannot change it and it lives exactly as long as its announcement.
MEDIA_DIR = "/media"
class KeptFiles:
    """Files kept for the tablet in one folder of the add-on's: each under a name of the add-on's own (32 hex, then
    the ending of its kind), written whole (atomic_write), read by that name only, swept by ONE rule — older than
    `max_age_s`, or, given the names the records still name, named by none and older than `grace_s` (a file is kept
    BEFORE the record naming it is written: a sweep in between must not take it for an orphan).

    ⚠️ ONE MECHANISM FOR THE TABLET'S FILES (architecture review, 2026-10-30): the spoken questions, the answers' sounds
    and the photos each named, wrote and swept their own way — a spoken question was swept only when another came, so it
    outlived the time it is kept for; the sounds' sweep borrowed the photos' grace. Who may READ each kind stays its
    door's (a photo: viewCameras or the current ring; a sound: the profile its turn answered; a voice: the Agent once).
    The Facility documents and evidence are not these: their ids are the page's, their life the records-kept days'."""

    def __init__(self, folder: str, endings: tuple[str, ...], grace_s=lambda: 0, max_age_s=lambda: None,
                 by_content: bool = False):
        self.folder, self.grace_s, self.max_age_s, self.by_content = folder, grace_s, max_age_s, by_content
        self.re = re.compile(r"^[0-9a-f]{32}(?:" + "|".join(re.escape(e) for e in endings) + r")$")

    def path(self, name: str) -> str | None:
        """Where `name` is kept, or None for a name that is not one of this folder's own."""
        return _data(self.folder, name) if isinstance(name, str) and self.re.match(name) else None

    def keep(self, data: bytes, ending: str = "") -> str:
        """`data` kept under a new name; its name. Blocking. ⚠️ `by_content` (the photos): the name is the picture's own
        (its hash), so the same picture kept again is the same file, its age started again, never a second copy (a
        visit's announcement names every earlier step's photo again at each step: "One visit, one story", 2026-11-06)."""
        os.makedirs(_data(self.folder), exist_ok=True)
        name = (hashlib.sha256(data).hexdigest()[:32] if self.by_content else secrets.token_hex(16)) + ending
        path = _data(self.folder, name)
        if self.by_content and os.path.isfile(path):
            os.utime(path)
            return name
        atomic_write(path, lambda out: out.write(data))
        return name

    def take(self, name: str) -> bytes | None:
        """A kept file read ONCE and deleted; None when there is none by that name. Blocking."""
        path = self.path(name)
        if path is None:
            return None
        try:
            with open(path, "rb") as f:
                data = f.read()
            os.remove(path)
        except OSError:
            return None
        return data

    def sweep(self, named: set | None = None) -> None:
        """Delete what is past its age, and (given `named`) what no record names past the grace. Blocking."""
        try:
            names = os.listdir(_data(self.folder))
        except OSError:
            return
        now, age, grace = time.time(), self.max_age_s(), self.grace_s()
        for name in names:
            if not self.re.match(name):
                continue
            try:
                kept_for = now - os.path.getmtime(_data(self.folder, name))
                if (age is not None and kept_for > age) or (named is not None and name not in named and kept_for >= grace):
                    os.remove(_data(self.folder, name))
            except OSError:
                pass


ANNOUNCEMENT_PHOTO_DIR = "announcement-photos"
#: A photo's name ending → (the name it is kept under, its type, its first bytes). Its cap is an evidence photo's.
ANNOUNCEMENT_PHOTO_TYPES = {".jpg": (".jpg", "image/jpeg", _JPEG_MAGIC), ".jpeg": (".jpg", "image/jpeg", _JPEG_MAGIC),
                            ".png": (".png", "image/png", b"\x89PNG")}
ANNOUNCEMENT_PHOTO_MAX_BYTES = FM_EVIDENCE_MAX_BYTES
#: every kept photo, a ring's, a VESTA message's, a conversation turn's: one folder, one sweep (KeptFiles)
PHOTOS = KeptFiles(ANNOUNCEMENT_PHOTO_DIR, (".jpg", ".png"), grace_s=lambda: ANNOUNCEMENT_PHOTO_GRACE_S, by_content=True)


def _announcement_buttons(raw) -> list:
    """telegram_bot's keyboard ([[label, command], …] per row, or one row) as rows of [label, command] strings."""
    if not isinstance(raw, list) or not raw:
        return []
    rows = raw if all(isinstance(r, list) and r and isinstance(r[0], list) for r in raw) else [raw]
    out, n = [], 0
    for row in rows:
        keep = []
        for b in row if isinstance(row, list) else []:
            if (isinstance(b, list) and len(b) == 2 and all(isinstance(x, str) and 0 < len(x) <= ANNOUNCEMENT_BUTTON_TEXT_MAX
                                                             for x in b) and n < ANNOUNCEMENT_BUTTONS_MAX):
                keep.append([b[0], b[1]])
                n += 1
        if keep:
            out.append(keep)
    return out


def _announcement_record(event, seq: int) -> dict | None:
    """The record kept for one bus event, or None when it is not an announcement. Pure — tests/store-doors.py
    drives it. `seq` orders them: a page asks for what came after the last one it holds. The photos are not in it: the
    files are copied apart (_announcement_photo_sources)."""
    if not ANNOUNCEMENT_EVENT or not isinstance(event, dict) or event.get("event_type") != ANNOUNCEMENT_EVENT:
        return None
    data = event.get("data")
    message = data.get("message") if isinstance(data, dict) else None
    if not isinstance(message, str) or not message.strip():
        return None
    at = event.get("time_fired")
    rec = {"seq": seq, "at": at if isinstance(at, str) else _now_iso(), "message": message[:ANNOUNCEMENT_TEXT_MAX]}
    key = data.get("key")
    if isinstance(key, str) and key.strip():
        rec["key"] = key.strip()[:ANNOUNCEMENT_KEY_MAX]
    if buttons := _announcement_buttons(data.get("buttons")):
        rec["buttons"] = buttons
    # a visit's card (critical_presence_guard, Visit mode): its strongest step's device names the tablet's card, and
    # its record is where a press on its own buttons is checked (_visit_press_refusal)
    if isinstance(device := data.get("device"), str) and device.strip():
        rec["device"] = device.strip()[:ANNOUNCEMENT_KEY_MAX]
    for field in ("entity_id", "record"):
        if isinstance(eid := data.get(field), str) and AGENT_ENTITY_RE.fullmatch(eid):
            rec[field] = eid
    if card := _announcement_card(data.get("card")):
        rec["card"] = card
    # the automation run that announced it (the bus event's context): the VESTA Agent names the runs it took over
    # (vestaMessage `takes`), so the tablet shows VESTA's card in place of the villa's own message of that run
    run = (event.get("context") or {}).get("id") if isinstance(event.get("context"), dict) else None
    if isinstance(run, str) and run.strip():
        rec["run"] = run.strip()[:ANNOUNCEMENT_KEY_MAX]
    return rec


#: A visit card's facts: at most this many lines, each at most this long (the card says the visit's steps, one a line).
ANNOUNCEMENT_CARD_LINES_MAX = 40
ANNOUNCEMENT_CARD_LINE_MAX = 300


def _announcement_card(raw) -> dict | None:
    """A visit card's facts as the villa's blueprint sends them (critical_presence_guard's `card`: title, stage, bottom
    line, first send, monitored until, lines, room), each a string (`lines` a list of them) cut at its length; None when
    it is not one (no title, a stage the agreement does not name). The tablet draws the card from them (architecture
    review of 2026-11-07, card 4: one card whoever tells the visit), its text read only for a card without them."""
    if not isinstance(raw, dict):
        return None
    def text(name: str, cap: int = ANNOUNCEMENT_KEY_MAX) -> str:
        v = raw.get(name)
        return v.strip()[:cap] if isinstance(v, str) else ""
    stages = AGENT_CONTRACT_TABLE.get("stageMarks") or {}
    if not text("title", ANNOUNCEMENT_CARD_LINE_MAX) or text("stage") not in stages:
        return None
    lines = raw.get("lines") if isinstance(raw.get("lines"), list) else []
    return {"title": text("title", ANNOUNCEMENT_CARD_LINE_MAX), "stage": text("stage"),
            "status": text("status", ANNOUNCEMENT_CARD_LINE_MAX), "since": text("since"), "until": text("until"),
            "lines": [x.strip()[:ANNOUNCEMENT_CARD_LINE_MAX] for x in lines if isinstance(x, str) and x.strip()][:ANNOUNCEMENT_CARD_LINES_MAX],
            "room": text("room")}


def _media_photo(raw) -> str | None:
    """One photo path an event names, as a real file inside the villa's media folder, or None. ⚠️ THE PATH COMES FROM AN
    EVENT: anything outside the media folder (a `..`, a link out of it, another folder) or of another type is refused,
    whoever fired it."""
    if not isinstance(raw, str) or not raw.strip():
        return None
    root = os.path.realpath(MEDIA_DIR)
    path = os.path.realpath(os.path.join(root, raw.strip().removeprefix(MEDIA_DIR).lstrip("/")))
    if not path.startswith(root + os.sep) or os.path.splitext(path)[1].lower() not in ANNOUNCEMENT_PHOTO_TYPES:
        return None
    return path if os.path.isfile(path) else None


def _photo_label(raw) -> str:
    """A photo's label (the camera that took it), trimmed and cut at the agreement's length; empty without one."""
    return raw.strip()[:int(VESTA_MESSAGE_LIMITS.get("photoLabel") or 0)] if isinstance(raw, str) else ""


def _announcement_photo_sources(event) -> list:
    """The announcement's photos as real files inside the villa's media folder, in its order (its main photo first, the
    strongest signal's: "One visit, one story", owner 2026-11-06): [{path, label, at, strongest?}], each file once, at most the
    agreement's count (vestaMessage.limits.photos); one that is not such a file is left out (_media_photo). `at` is empty
    when the event says no time: the announcement's own then (_record_announcement)."""
    data = event.get("data") if isinstance(event, dict) else None
    if not isinstance(data, dict):
        return []
    raw = data.get("photos") if isinstance(data.get("photos"), list) else []
    out, seen = [], set()
    for one in raw:
        path = _media_photo(one.get("path")) if isinstance(one, dict) else None
        if path is None or path in seen:
            continue
        seen.add(path)
        at = one.get("at")
        out.append({"path": path, "label": _photo_label(one.get("label")),
                    "at": at if isinstance(at, str) and _iso_epoch(at) is not None else "",
                    # the visit's strongest step's photo (the VESTA Agent flags it): the tablet draws it larger
                    **({"strongest": True} if one.get("strongest") is True else {})})
    # (the agreement unreadable: its one photo still, never none: a ring reaches the tablet without the Agent's file)
    return out[:max(1, int(VESTA_MESSAGE_LIMITS.get("photos") or 0))]


def _copy_announcement_photos(sources: list) -> list:
    """Each of `sources` copied into the add-on's store ([{id, label, at}], in their order); one that is not the picture
    its name says is left out (_copy_announcement_photo). Blocking: called on a worker thread."""
    out = []
    for one in sources:
        if name := _copy_announcement_photo(one["path"]):
            out.append({"id": name, "label": one["label"], "at": one["at"],
                        **({"strongest": True} if one.get("strongest") else {})})
    return out


def _copy_announcement_photo(src: str) -> str | None:
    """The photo copied into the add-on's store under a new id ("<hex>.jpg"), or None when it is not the picture its
    name says (its first bytes) or past the evidence photo's cap. Blocking: called on a worker thread."""
    kept_as, _, magic = ANNOUNCEMENT_PHOTO_TYPES[os.path.splitext(src)[1].lower()]
    try:
        with open(src, "rb") as f:
            body = f.read(ANNOUNCEMENT_PHOTO_MAX_BYTES + 1)
    except OSError:
        return None
    if len(body) > ANNOUNCEMENT_PHOTO_MAX_BYTES or not body.startswith(magic):
        return None
    return _write_announcement_photo(body, kept_as)


def _write_announcement_photo(body: bytes, kept_as: str) -> str:
    """`body` written in the photo folder under its own id ("<hex>.jpg": the picture's, KeptFiles by_content); its name.
    ONE FOLDER FOR EVERY KEPT PHOTO (a ring's, a visit's, a snapshot under VESTA's alert): one sweep, one serving rule.
    Blocking: called on a worker thread."""
    return PHOTOS.keep(body, kept_as)


def _keep_pushed_photo(raw, cap: int | None = None) -> str | None:
    """A photo the VESTA Agent pushed (base64 of a JPEG or a PNG) kept in the photo folder, or None when it is not the
    picture it says (its first bytes) or is past the contract's cap (`cap`: a conversation turn's; a message's by default).
    Blocking: called on a worker thread."""
    cap = int(VESTA_MESSAGE_LIMITS.get("photoBytes") or 0) if cap is None else cap
    if not isinstance(raw, str) or not raw or len(raw) > cap * 4 // 3 + 8:
        return None
    try:
        body = base64.b64decode(raw, validate=True)
    except ValueError:
        return None
    for kept_as, _ctype, magic in ANNOUNCEMENT_PHOTO_TYPES.values():
        if len(body) <= cap and body.startswith(magic):
            return _write_announcement_photo(body, kept_as)
    return None


#: ⚠️ A GUEST SEES ONLY THE CURRENT NOTIFICATION'S PHOTO (owner, 2026-10-28: "a guest shall only see the photo of the
#: current notification"). A profile that may not view cameras gets a photo only from the newest announcement, and only
#: this long after it arrived: the longest a ring stays on a screen as it comes in. Never a past ring's picture.
ANNOUNCEMENT_CURRENT_S = 60


def _ring_current_s() -> int:
    """How long a ring is the current notification: ANNOUNCEMENT_CURRENT_S, or the longest time a full-screen
    announcement holds the screen (device-config.json `fullScreen`) when longer. ⚠️ AS LONG AS IT HOLDS THE SCREEN
    (architecture review, 2026-10-30): with 120s, a guest's photo was refused after 60s, the ring still on screen.
    The LONGEST, not the newest announcement's own: its title is read from its text by the page alone
    (messages/announcements readLayout), and a second reader here could disagree with it."""
    return max(ANNOUNCEMENT_CURRENT_S, _villa_setting("fullScreen"))


def _current_photo_names(items: list, now: float, current_s: int = ANNOUNCEMENT_CURRENT_S) -> set:
    """The photos of the current notification (their names), or none: the newest announcement's, every one of them,
    while it is new (`current_s`: _ring_current_s). Pure — tests/store-doors.py drives it."""
    newest = max((a for a in items if isinstance(a, dict) and isinstance(a.get("seq"), int)),
                 key=lambda a: a["seq"], default=None)
    at = _iso_epoch(newest.get("at")) if newest else None
    if newest is None or at is None or not 0 <= now - at <= current_s:
        return set()
    return _names_in([newest], "photo")


#: A copy younger than this is never swept: it is copied BEFORE its record is written (outside the store's lock, the
#: copy reads the villa's file), so a sweep running in between must not take it for an orphan.
ANNOUNCEMENT_PHOTO_GRACE_S = 120


def _names_in(records, kind: str) -> set:
    """Every kept file of `kind` `records` name — "photo": an announcement's, a message's or a turn's `photos`;
    "page": a message's or a turn's `page`, in each of its languages; "speech": a turn's sound. ⚠️ ONE READER OF WHAT A
    RECORD NAMES (architecture review, 2026-10-30): each sweep and each door spelled the fields itself, and a
    conversation's page, missed by the per-profile rule its photo got, was served to any facility profile. Pure."""
    named = set()
    for a in records if isinstance(records, list) else ():
        if not isinstance(a, dict):
            continue
        if kind == "photo":
            named |= {_photo_name(p) for p in (a.get("photos") if isinstance(a.get("photos"), list) else ())}
        elif kind == "page":
            named |= {a.get("page")} | {w.get("page") for w in (a.get("languages") or {}).values() if isinstance(w, dict)}
        elif kind == "speech":
            named.add(a.get("speech"))
    return {n for n in named if isinstance(n, str) and n}


def _photo_name(photo) -> str | None:
    """One entry of a record's `photos`, its kept file's name: an announcement's or a VESTA message's {id, label, at}, a
    conversation turn's bare name."""
    return photo.get("id") if isinstance(photo, dict) else photo


def _photos_named(records) -> set:
    """Every kept photo `records` name (_names_in)."""
    return _names_in(records, "photo")


async def _turn_only(name: str, kind: str, profile: str) -> bool:
    """Whether `name` is named by conversation turns only (no announcement nor VESTA message names it) and none of them
    is `profile`'s: then it is another profile's private answer, never served. ⚠️ A CONVERSATION'S FILES ARE ITS
    PROFILE'S (architecture review, 2026-10-30): its picture and its page alike."""
    turns = [t for t in await asyncio.to_thread(CONVERSED.items) if isinstance(t, dict) and name in _names_in([t], kind)]
    if not turns:
        return False
    shared = name in _names_in(await asyncio.to_thread(ANNOUNCED.items), kind) \
        or name in _names_in(await asyncio.to_thread(MESSAGED.items), kind)
    return not shared and not any(t.get("profile") == profile for t in turns)


def _sweep_announcement_photos(_stored, kept) -> None:
    """Delete every kept photo no kept announcement, VESTA message or conversation turn names: its record expired, or a
    rewrite brought its own."""
    named = _photos_named(kept)
    for feed in (ANNOUNCED, MESSAGED, CONVERSED):   # ⚠️ THE FEEDS SHARE THE FOLDER: this one names its own from `kept`
        named |= _photos_named(feed.items())
    PHOTOS.sweep(named)


def _announcements_with(stored: list, rec: dict) -> list:
    """The store with `rec` added. ⚠️ ONE LINE PER KEY: an announcement naming the key of a kept one REPLACES it (the
    ring becomes "Opened at …"; a visit's every step, "One visit, one story" 2026-11-06, its photos then the step's whole
    list); a rewrite with no photos keeps the first one's — and VESTA's report its job and page
    (the night check's message rewritten by a later check stays a report). ⚠️ `asked` (agent-contract.json `asked`):
    set on a rewrite of one that offered buttons, or had asked before — the one fact a rewrite loses and the tablet needs
    to tell a request answered (approved, refused, expired, a ring opened or missed) from a note that never asked, so it
    lists the first under Closed (owner, 2026-10-29). ⚠️ `since`: when the first of its versions arrived (owner,
    2026-11-07: the villa's visit card took the time of its last step, a press, in place of the visit's first send), so
    its card keeps one time. Both never taken from the writer. Pure — tests/store-doors.py drives it."""
    rec = {k: v for k, v in rec.items() if k not in ("asked", "since")}
    if "key" in rec:
        old = next((a for a in stored if isinstance(a, dict) and a.get("key") == rec["key"]), None)
        if old is not None:
            rec = {**{f: old[f] for f in KEPT_ON_REWRITE if f not in rec and old.get(f)}, **rec}
            if isinstance(first := old.get("since") or old.get("at"), str) and first:
                rec["since"] = first
            if old.get("asked") is True or old.get("buttons"):
                rec["asked"] = True
            stored = [a for a in stored if a is not old]
    return stored + [rec]


def _photos_listed(rec: dict) -> dict:
    """A record as this Kiosk keeps it: one an older Kiosk wrote with its single `photo` (a name) read as its `photos`, a
    list of one ({id, label: "", at: the record's}). ⚠️ FORMATS OUTLIVE THEIR WRITER: the
    announcements and VESTA's messages kept before 2.496.731 name their picture so; read through every tidy, so the
    sweep never takes their file for an orphan, and written back so at the next write. Pure."""
    if "photo" not in rec:
        return rec
    out = {k: v for k, v in rec.items() if k != "photo"}
    if isinstance(rec["photo"], str) and rec["photo"] and "photos" not in out:
        out["photos"] = [{"id": rec["photo"], "label": "", "at": rec.get("at") if isinstance(rec.get("at"), str) else ""}]
    return out


def _announcements_kept(items: list, now: float, days: int, max_bytes: int) -> list:
    """The announcements still kept, each in this Kiosk's shape (_photos_listed): none older than `days` (0 = for ever),
    then the newest that fit `max_bytes`. Pure — tests/store-doors.py drives it."""
    kept = [_photos_listed(a) for a in items if isinstance(a, dict) and isinstance(a.get("seq"), int)]
    if days > 0:
        cutoff = now - days * 86400
        kept = [a for a in kept if (_iso_epoch(a.get("at")) or now) >= cutoff]
    return _telemetry_ring_after(kept, len(kept), max_bytes)


def _records_kept_until(kept: list, now: float) -> float:
    """The moment the oldest of `kept` (what _announcements_kept kept at `now`) passes the records-kept days: until
    then the same file and the same days keep the same records (Feed `stands`). Kept for ever, or none dated: never."""
    days = _evidence_retention_days()
    ends = [at + days * 86400 for a in kept if (at := _iso_epoch(a.get("at"))) is not None] if days > 0 else []
    return min((end for end in ends if end >= now - HELD_MARGIN_S), default=math.inf)


#: What a feed kept by the records-kept days hands its Feed as `stands`.
RECORDS_KEPT_STANDS = (_records_kept_until, lambda: _evidence_retention_days())


def _announcements_tidy(items) -> list:
    return _announcements_kept(items if isinstance(items, list) else [], time.time(),
                               _evidence_retention_days(), ANNOUNCEMENTS_MAX_BYTES)


#: The villa's announcements, the feed's first kind: one line per key, kept the records-kept days, a photo swept with
#: the announcement that named it.
ANNOUNCED = Feed(ANNOUNCEMENTS, _announcements_tidy, after=_sweep_announcement_photos, stands=RECORDS_KEPT_STANDS)


async def _record_announcement(_app: web.Application, event) -> dict | None:
    """Keep one announcement (its photos copied first) and wake every page waiting for it (Feed.add)."""
    if _announcement_record(event, 0) is None:
        return None
    sources = await asyncio.to_thread(_announcement_photo_sources, event)
    photos = await asyncio.to_thread(_copy_announcement_photos, sources) if sources else []

    def record(seq: int) -> dict:
        rec = _announcement_record(event, seq)
        return {**rec, "photos": [{**p, "at": p["at"] or rec["at"]} for p in photos]} if photos else rec

    return await ANNOUNCED.add(record, _announcements_with)


# ── The add-on's own connection to the villa's system: one, with a job per subscriber (architecture review 2026-12-13) ─
# The add-on listens to the villa's system for its own jobs: the villa's announcements, and the cameras' motion sensors
# (a red mark's picture). ⚠️ ONE CONNECTION, JOBS APART: they shared one loop, its message ids counted by hand, and the
# announcements' subscription refused took the camera pictures down with it. VillaLink owns the connection, the sign-in,
# the reconnecting and the ids; each job is a subscriber saying what it subscribes to (asked again every RECHECK_S, so a
# job's subscription follows what changed: a camera paired, a sensor renamed) and what it does with an event. A job that
# is refused or fails is said in the log and the others go on.
@asynccontextmanager
async def _villa_signed_in(session: ClientSession):
    """A connection to the villa's system, signed in as this add-on."""
    async with session.ws_connect(
        f"ws://{SUPERVISOR}/core/websocket", headers=AUTH, heartbeat=30, max_msg_size=WS_MAX_MSG_BYTES,
    ) as ws:
        await ws.receive_json(timeout=30)                       # auth_required
        await ws.send_json({"type": "auth", "access_token": TOKEN})
        if (await ws.receive_json(timeout=30)).get("type") != "auth_ok":
            raise ConnectionError("the villa's system refused the add-on's token")
        yield ws


class VillaLink:
    """The add-on's one connection to the villa's system, serving `subscribers` (each with `name`, `async wanted()` —
    the subscribe messages it needs now, without ids — and `async on_event(event)`). `serve(ws)` runs one connection
    already signed in; `run()` connects, signs in and serves for the add-on's whole life. A subscriber with a
    `linked(up)` is told once the villa's system has taken all its subscriptions, and when it has them no more."""

    RECHECK_S = 60

    def __init__(self, session_of, subscribers: list):
        self.session_of = session_of          # () → the add-on's ClientSession
        self.subscribers = list(subscribers)

    async def serve(self, ws) -> None:
        """One signed-in connection: each subscriber's subscriptions made, made again whenever what it wants changes,
        and each event handed to the subscriber whose subscription it came from; returns when the connection closes."""
        n = 0
        held: dict = {}                       # subscriber index → (what it wants, the ids it holds)
        stuck: set = set()                    # subscribers that could not say what to watch: said once
        owner: dict = {}                      # subscription id → subscriber index
        waiting: dict = {}                    # subscriber index → its subscriptions not taken yet
        try:
            await self._serve(ws, n, held, stuck, owner, waiting)
        finally:
            for sub in self.subscribers:
                self._tell(sub, False)

    @staticmethod
    def _tell(sub, up: bool) -> None:
        if (linked := getattr(sub, "linked", None)) is not None:
            linked(up)

    async def _serve(self, ws, n: int, held: dict, stuck: set, owner: dict, waiting: dict) -> None:
        looked = None                 # the round minute of the last look: once at the start, then at each round one
        while True:
            # 0 (a test's): a look at every pass
            minute = time.time() // self.RECHECK_S if self.RECHECK_S > 0 else None
            if minute is None or minute != looked:
                looked = minute
                for i, sub in enumerate(self.subscribers):
                    try:
                        want = await sub.wanted()
                    except Exception as exc:  # noqa: BLE001 — that job waits for the next look, the others go on
                        if i not in stuck:
                            stuck.add(i)
                            print(f"[supervisor-proxy] {sub.name}: could not say what to watch ({type(exc).__name__}); "
                                  "said again once it can", flush=True)
                        continue
                    stuck.discard(i)
                    if held.get(i, (None,))[0] == want:
                        continue
                    for old in held.get(i, (None, []))[1]:
                        owner.pop(old, None)
                        n += 1
                        await ws.send_json({"id": n, "type": "unsubscribe_events", "subscription": old})
                    ids = []
                    for msg in want:
                        n += 1
                        ids.append(n)
                        owner[n] = i
                        await ws.send_json({**msg, "id": n})
                    held[i] = (want, ids)
                    waiting[i] = set(ids)
            try:
                msg = await ws.receive(timeout=_until_round(self.RECHECK_S))
            except asyncio.TimeoutError:
                continue
            if msg.type != WSMsgType.TEXT:
                return
            try:
                obj = json.loads(msg.data)
            except ValueError:
                continue
            i = owner.get(obj.get("id")) if isinstance(obj, dict) else None
            if i is None:
                continue
            sub = self.subscribers[i]
            if obj.get("type") == "result" and not obj.get("success"):
                print(f"[supervisor-proxy] {sub.name}: the villa's system refused it "
                      f"({(obj.get('error') or {}).get('message', '')})", flush=True)
                self._tell(sub, False)        # refused: its id stays in `waiting`, so it is never told True
            elif obj.get("type") == "result":
                if obj["id"] in waiting.get(i, ()):
                    waiting[i].discard(obj["id"])
                    if not waiting[i]:
                        self._tell(sub, True)
            elif obj.get("type") == "event":
                try:
                    await sub.on_event(obj.get("event"))
                except Exception as exc:  # noqa: BLE001 — one event lost, the job and the others go on
                    print(f"[supervisor-proxy] {sub.name}: one event not handled ({type(exc).__name__})", flush=True)

    async def run(self) -> None:
        """Connect, sign in and serve, for the add-on's whole life; reconnect when the villa's system restarts. Says each
        change of state once, never once per retry."""
        pause, ceiling = ANNOUNCEMENT_RETRY_S
        wait, said = pause, None
        while True:
            try:
                async with _villa_signed_in(self.session_of()) as ws:
                    if said != "on":
                        print("[supervisor-proxy] connected to the villa's system: "
                              + ", ".join(s.name for s in self.subscribers), flush=True)
                        said = "on"
                    wait = pause
                    await self.serve(ws)
                    raise ConnectionError("the villa's system closed the connection")
            except asyncio.CancelledError:
                raise
            except Exception as exc:  # noqa: BLE001 — any failure here means "reconnect", never "stop listening"
                if said != "off":
                    print(f"[supervisor-proxy] not connected to the villa's system ({type(exc).__name__}: {exc}); "
                          "retrying", flush=True)
                    said = "off"
            await asyncio.sleep(wait)
            wait = min(wait * 2, ceiling)


class AnnouncementJob:
    """The villa's announcements (ha-commands.json `announcement`): each kept for the pages (_record_announcement)."""
    name = "announcements"

    def __init__(self, app: web.Application):
        self.app = app
        if not ANNOUNCEMENT_EVENT:
            print("[supervisor-proxy] announcements: no event named in ha-commands.json, none are kept", flush=True)

    async def wanted(self) -> list:
        return [{"type": "subscribe_events", "event_type": ANNOUNCEMENT_EVENT}] if ANNOUNCEMENT_EVENT else []

    async def on_event(self, event) -> None:
        try:
            await _record_announcement(self.app, event)
        except (OSError, StoreTooLarge) as exc:
            # One not kept, the listener goes on: a full disk must not also lose the next ring.
            print(f"[supervisor-proxy] announcements: one not kept ({type(exc).__name__})", flush=True)


# ── A camera's red marks with a picture (agent-contract.json `cameraMarks`, owner 2026-12-13) ─────────────────────────
# When a camera's motion sensor turns on, ONE picture of that camera is asked of the villa's system at once
# (camera.snapshot: the villa's system writes it, this add-on only reads the media folder), under
# <media>/vesta/cameras/<camera>/<the moment the sensor turned on, in the villa's time>.jpg; the villa's one photo
# retention deletes it. ⚠️ THE ADD-ON PAIRS EACH CAMERA ITSELF (architecture review 2026-12-13, item 1): a camera's
# linked entity (the shared device configuration) when that detects presence (ha-commands.json `detection`, the rule the
# page follows too) — it was told by an owner's page, so no picture was taken until one was opened, and each copy of the
# add-on (VESTA and VESTA dev2) had to be told apart. ⚠️ AND ONE PICTURE PER MOMENT, HOWEVER MANY COPIES RUN: the name
# is the sensor's own moment (to the second, in the villa's zone), the same for every copy, so a second copy's picture
# lands on the first's name — that is the guarantee. A copy's own short turn (by its host name) and the look at the
# camera's folder only spare the villa's system a second request when the first picture is already written.
CAMERA_MARKS: dict = dict(AGENT_CONTRACT_TABLE.get("cameraMarks") or {})
CAMERA_MARKS_DIR = os.path.join(MEDIA_DIR, str(CAMERA_MARKS.get("folder") or "vesta/cameras"))
CAMERA_MARK_STAMP = str(CAMERA_MARKS.get("stamp") or "%Y-%m-%d_%H-%M-%S")
#: The villa's time zone, as its system names it (/core/api/config time_zone): a picture's name is the villa's clock
#: with no offset written (owner, 2026-12-13: "The +8 is confusing"), read back in this zone. Learnt by the camera job.
_villa_zone: dict = {"zone": None}
CAMERA_MARK_GAP_S = float(CAMERA_MARKS.get("gapSeconds") or 10)
#: A picture's name and a camera's folder (its object id): plain characters only, checked before either reaches a path;
#: whether a name is a picture's is CAMERA_MARK_STAMP's to say (_camera_mark_moment), never a second pattern here.
CAMERA_MARK_NAME_RE = re.compile(r"^[A-Za-z0-9_+-]+\.jpg$")
CAMERA_OBJECT_RE = re.compile(r"^[a-z0-9_]+$")
#: What a detection is (ha-commands.json `detection`): the same rule as the page's BinarySensorClasses.isMotionSensor.
_DETECTION = HA_COMMANDS.get("detection") if isinstance(HA_COMMANDS.get("detection"), dict) else {}
DETECTION_CLASSES = frozenset(str(c) for c in _DETECTION.get("deviceClasses") or ())
DETECTION_ID_RE = re.compile(r"(^|[._])(" + "|".join(re.escape(str(w)) for w in _DETECTION.get("idWords") or ["$^"]) + r")([._]|$)")
#: This copy's turn before it looks whether another copy took the moment already (seconds, by its host name).
CAMERA_MARK_TURN_S = (int(hashlib.sha256(os.environ.get("HOSTNAME", "").encode()).hexdigest(), 16) % 5) * 0.4


def detects_presence(entity_id: str, device_class) -> bool:
    """Whether a binary sensor DETECTS (ha-commands.json `detection`): by its class, or with none by a word of its id."""
    if not entity_id.startswith("binary_sensor."):
        return False
    return str(device_class) in DETECTION_CLASSES if device_class else bool(DETECTION_ID_RE.search(entity_id))


def camera_motion_pairs(entity_map: dict, classes: dict) -> dict:
    """{motion sensor: [its cameras]}: each camera of the device configuration whose linked entity detects presence
    (`classes`: each linked entity's device_class as the villa's system gives it)."""
    out: dict = {}
    for cam, m in entity_map.items() if isinstance(entity_map, dict) else ():
        linked = m.get("linkedEntityId") if isinstance(m, dict) and m.get("type") == "camera" else None
        if isinstance(cam, str) and cam.startswith("camera.") and isinstance(linked, str) \
                and AGENT_ENTITY_RE.fullmatch(linked) and detects_presence(linked, classes.get(linked)):
            out.setdefault(linked, []).append(cam)
    return {k: sorted(v) for k, v in sorted(out.items())}


def _camera_marks_near(folder: str, at: datetime, within: float) -> bool:
    """Whether a camera's folder already holds a picture taken within `within` seconds of `at`."""
    try:
        names = os.listdir(folder)
    except OSError:
        return False
    return any((t := _camera_mark_moment(n)) is not None and abs((t - at).total_seconds()) < within for n in names)


class CameraMarksJob:
    """The cameras' motion sensors: one picture of a camera when its sensor turns on (agent-contract.json cameraMarks)."""
    name = "camera marks"

    def __init__(self, app: web.Application):
        self.app = app
        self.pairs: dict = {}
        self.asked: dict = {}                 # camera → when its last picture was asked (monotonic)
        self.failing: set = set()             # cameras whose last picture failed: said once, again after one worked
        self.tasks: set = set()

    async def _classes(self, ids: list) -> dict:
        """Each id's device_class as the villa's system gives it ({} when it cannot be asked: no pairing this time)."""
        template = "{{ {" + ",".join(f"{json.dumps(i)}: state_attr({json.dumps(i)}, 'device_class')" for i in ids) + "} | tojson }}"
        async with self.app["session"].post(f"http://{SUPERVISOR}/core/api/template", headers=AUTH,
                                            json={"template": template}, timeout=ClientTimeout(total=20)) as resp:
            if resp.status != 200:
                raise ConnectionError(f"answered {resp.status}")
            value = json.loads(await resp.text())
        return value if isinstance(value, dict) else {}

    async def wanted(self) -> list:
        await _learn_villa_zone(self.app["session"])
        cfg = await asyncio.to_thread(DEVICE_CONFIG.read)
        entity_map = cfg.get("entityMap") if isinstance(cfg, dict) and isinstance(cfg.get("entityMap"), dict) else {}
        linked = sorted({m["linkedEntityId"] for m in entity_map.values() if isinstance(m, dict) and m.get("type") == "camera"
                         and isinstance(m.get("linkedEntityId"), str) and AGENT_ENTITY_RE.fullmatch(m["linkedEntityId"])
                         and m["linkedEntityId"].startswith("binary_sensor.")})
        self.pairs = camera_motion_pairs(entity_map, await self._classes(linked) if linked else {})
        if not self.pairs:
            return []
        # a sensor coming back after a restart saw nothing: only off → on
        return [{"type": "subscribe_trigger", "trigger": {"trigger": "state", "entity_id": list(self.pairs), "to": "on",
                                                          "not_from": ["unavailable", "unknown"]}}]

    async def on_event(self, event) -> None:
        trig = ((event or {}).get("variables") or {}).get("trigger") if isinstance(event, dict) else None
        trig = trig if isinstance(trig, dict) else {}
        to = trig.get("to_state") if isinstance(trig.get("to_state"), dict) else {}
        at = _iso_epoch(to.get("last_changed"))
        for cam in self.pairs.get(trig.get("entity_id"), []):
            task = asyncio.create_task(self.snap(cam, at if at is not None else time.time()))
            self.tasks.add(task)
            task.add_done_callback(self.tasks.discard)

    async def snap(self, cam: str, at: float) -> None:
        """One picture of `cam` for the moment `at` (epoch s, the sensor's own), named by that moment in the villa's
        time (the template renders in its zone), unless this copy asked one within the gap or any copy took that moment."""
        obj = cam.partition(".")[2]
        now = time.monotonic()
        if not CAMERA_OBJECT_RE.fullmatch(obj) or now - self.asked.get(cam, -CAMERA_MARK_GAP_S) < CAMERA_MARK_GAP_S:
            return
        self.asked[cam] = now
        await asyncio.sleep(CAMERA_MARK_TURN_S)
        folder = os.path.join(CAMERA_MARKS_DIR, obj)
        if await asyncio.to_thread(_camera_marks_near, folder, datetime.fromtimestamp(at, timezone.utc), CAMERA_MARK_GAP_S):
            return
        moment = datetime.fromtimestamp(at, timezone.utc).isoformat()
        filename = os.path.join(folder, "{{ (as_datetime('" + moment + "') | as_local).strftime('" + CAMERA_MARK_STAMP + "') }}.jpg")
        try:
            async with self.app["session"].post(f"http://{SUPERVISOR}/core/api/services/camera/snapshot", headers=AUTH,
                                                json={"entity_id": cam, "filename": filename},
                                                timeout=ClientTimeout(total=30)) as resp:
                ok, why = resp.status == 200, f"answered {resp.status}"
        except Exception as exc:  # noqa: BLE001 — a picture missed, the job goes on
            ok, why = False, type(exc).__name__
        if ok:
            self.failing.discard(cam)
        elif cam not in self.failing:
            self.failing.add(cam)
            print(f"[supervisor-proxy] camera marks: no picture of {cam} ({why}); said again once one is taken", flush=True)


def _camera_mark_moment(name: str) -> datetime | None:
    """The moment a picture's name says (CAMERA_MARK_STAMP: the villa's clock, read in its zone); None for a name of
    another shape, or while the villa's zone is not known yet."""
    zone = _villa_zone["zone"]
    if zone is None or not CAMERA_MARK_NAME_RE.fullmatch(name):
        return None
    try:
        at = datetime.strptime(name[:-4], CAMERA_MARK_STAMP)
    except ValueError:
        return None
    return at if at.tzinfo else at.replace(tzinfo=zone)


async def _learn_villa_zone(session) -> None:
    """The villa's time zone from its system, once it answers (kept for the add-on's life: a zone changed in the
    villa's settings is read after the add-on restarts; a name it does not know: UTC, said once)."""
    if _villa_zone["zone"] is not None:
        return
    async with session.get(f"http://{SUPERVISOR}/core/api/config", headers=AUTH, timeout=ClientTimeout(total=20)) as resp:
        if resp.status != 200:
            raise ConnectionError(f"answered {resp.status}")
        name = str((await resp.json()).get("time_zone") or "UTC")
    try:
        _villa_zone["zone"] = ZoneInfo(name)
    except (ZoneInfoNotFoundError, ValueError):
        print(f"[supervisor-proxy] camera marks: the villa's time zone {name!r} is unknown here; pictures read as UTC",
              flush=True)
        _villa_zone["zone"] = timezone.utc


def _camera_marks_listed(folder: str, now: float, hours: float) -> list:
    """The pictures in one camera's folder taken within `hours` before `now` (epoch s), oldest first:
    [{name, at}], `at` the moment its name says (ISO, with the villa's offset). A name of another shape is not one."""
    out = []
    try:
        names = os.listdir(folder)
    except OSError:
        return []
    for name in names:
        if (at := _camera_mark_moment(name)) is None:
            continue
        if now - hours * 3600 <= at.timestamp() <= now + 60:
            out.append((at.timestamp(), {"name": name, "at": at.isoformat()}))
    return [m for _, m in sorted(out, key=lambda e: e[0])]


async def camera_marks_handler(request: web.Request) -> web.Response:
    """GET /camera-marks?camera=<entity_id>[&hours=24]: that camera's pictures of its red marks (_camera_marks_listed)."""
    cam = request.query.get("camera", "")
    obj = cam.partition(".")[2]
    if not cam.startswith("camera.") or not CAMERA_OBJECT_RE.fullmatch(obj):
        return web.json_response({"error": "camera must be a camera's entity id"}, status=400)
    try:
        hours = min(max(float(request.query.get("hours", 24)), 1), 168)
    except ValueError:
        return web.json_response({"error": "hours must be a number"}, status=400)
    try:
        await _learn_villa_zone(request.app["session"])
    except Exception:  # noqa: BLE001 — the villa's system unreachable: no picture can be dated, none listed
        pass
    marks = await asyncio.to_thread(_camera_marks_listed, os.path.join(CAMERA_MARKS_DIR, obj), time.time(), hours)
    return web.json_response({"marks": marks}, headers={"Cache-Control": "no-store"})


async def camera_mark_handler(request: web.Request) -> web.StreamResponse:
    """GET /camera-mark/<camera object id>/<name>: one picture of a red mark, only from the cameras' folder."""
    obj, name = request.match_info.get("camera", ""), request.match_info.get("name", "")
    if not CAMERA_OBJECT_RE.fullmatch(obj) or _camera_mark_moment(name) is None:
        return web.json_response({"error": "no such picture"}, status=404)
    root = os.path.realpath(CAMERA_MARKS_DIR)
    path = os.path.realpath(os.path.join(root, obj, name))
    if not path.startswith(root + os.sep) or not os.path.isfile(path):
        return web.json_response({"error": "no such picture"}, status=404)
    # a picture never changes under its name (a visit's frame put in its place is the same moment): kept by the page
    return web.FileResponse(path, headers={"Content-Type": "image/jpeg", "Cache-Control": "private, max-age=86400"})


async def _current_photos() -> set:
    """The photos of the current notification now (their names), or none: the newest record of the villa's
    announcements and VESTA's messages together (a snapshot under VESTA's alert is a notification's photo too, and a newer
    notice of either kind takes the current place), while it is new (_current_photo_names). The two feeds number apart,
    so each gives its newest and the later of the two decides."""
    newest = []
    for feed in (ANNOUNCED, MESSAGED):
        # a notice for one profile alone (a lock's, for the Owner) takes nobody's current place: it would take a
        # ring's photo from the guest looking at it
        items = [a for a in (await asyncio.to_thread(feed.seen))[1] if isinstance(a, dict) and not a.get("profile")]
        newest += [max(items, key=lambda a: a["seq"])] if items else []
    newest.sort(key=lambda a: _iso_epoch(a.get("at")) or 0)
    return _current_photo_names(newest[-1:], time.time(), await asyncio.to_thread(_ring_current_s))


def _after_of(request: web.Request) -> int | None | web.Response:
    """A long read's `?after=<seq>` (None without one), or the 400 to answer when it is not a number."""
    try:
        return int(request.query["after"]) if "after" in request.query else None
    except ValueError:
        return web.json_response({"error": "after must be a number"}, status=400)


def _feed_handler(feed: "Feed", field: str, own=None, said=None):
    """A page's read of one feed — `{field: [...], "last": seq, "first": seq}`, every profile. With `?after=<seq>`, only
    the newer ones, the answer waiting up to ANNOUNCEMENT_WAIT_S for one to arrive; with `&wait=0` it never waits: a
    page that came back (a phone woken, a tab returned to) asks what it missed and which numbers are still kept, where
    it read the whole feed again (audit, 2026-12-24: 220 KB packed at every return). ⚠️ ONE READ FOR EVERY FEED (owner,
    2026-10-28: "the same code … consistently used"): the villa's announcements and VESTA's messages are answered by
    this one, the guest's photo rule included — a profile that may not view cameras is told only the current
    notification's photos (_current_photos; announcement_photo_handler refuses it the others too), and never a
    conversation's pictures (none is ever the current notification's).
    ⚠️ AFTER A RETURN'S READ THE PAGE HOLDS WHAT A WHOLE READ GIVES THIS CALLER NOW (review, 2026-12-24: a guest kept a
    ring's photos after coming back, where the whole read it made before took them away at that moment). A record
    never changes under its number (a rewrite takes a new one, Feed.add), so what a page holds is what a whole read
    gives, except what this door makes of a record by the clock: the photos named to a profile without cameras
    (current, then not; or current again when a newer notice is erased). To that profile a `wait=0` answer therefore
    carries again every kept record that names photos, as it is told them now: the page puts each in place of its own
    copy (messagesModel.mergeAnnouncements, conversationModel.mergeTurns) and announces none (feed.ts `missed`).
    `own(record, profile)`: the records this session's profile reads, when a feed holds several
    profiles' (VESTA's conversation: each its own, never another's); `said()`: what else the read answers."""
    async def handler(request: web.Request) -> web.Response:
        if isinstance(after := _after_of(request), web.Response):
            return after
        profile = _role_for(request)
        mine = (lambda a: own(a, profile)) if own else (lambda a: True)
        came_back = after is not None and request.query.get("wait") == "0"
        items, last, first = await feed.read(after, 0 if came_back else ANNOUNCEMENT_WAIT_S)
        items = [a for a in items if mine(a)]
        # every number still kept: a page drops what it holds that is not (one erased: message_erase_handler)
        seen = [a for a in (await asyncio.to_thread(feed.seen))[1] if mine(a)]
        kept = [a["seq"] for a in seen]
        if not _may(profile, "viewCameras"):
            if came_back:
                given = {a["seq"] for a in items}
                items += [a for a in seen if a["seq"] <= after and a["seq"] not in given and a.get("photos")]
            current = await _current_photos()
            items = [_photos_seen(a, current) for a in items]
        return web.json_response({field: items, "last": last, "first": first, "kept": kept, **(said() if said else {})},
                                 headers={"Cache-Control": "no-store"})
    return handler


def _photos_seen(record: dict, current: set) -> dict:
    """`record` as a profile that may not view cameras is told it: its `photos` only those of the current notification
    (`current`), none left: no `photos`. Pure — tests/store-doors.py drives it."""
    out = {k: v for k, v in record.items() if k != "photos"}
    seen = [p for p in record.get("photos") or () if _photo_name(p) in current]
    return {**out, "photos": seen} if seen else out


def _own_record(record: dict, profile: str) -> bool:
    """Whether `profile` reads `record`, in a feed holding several profiles': one naming a `profile` is that
    profile's alone. Pure."""
    return record.get("profile") == profile


#: Every profile reads the villa's announcements, which name no profile; one that names a `profile` (the add-on's own
#: notice of a locked sign-in, _tell_lock) is read by that profile alone, as a conversation's turns are.
announcements_handler = _feed_handler(
    ANNOUNCED, "announcements", own=lambda a, profile: "profile" not in a or _own_record(a, profile))


async def announcement_photo_handler(request: web.Request) -> web.StreamResponse:
    """One kept photo, by the id its record names — to a profile that may view cameras, and to any other only while it
    is the current notification's, one of its photos (ANNOUNCEMENT_CURRENT_S). ⚠️ A CONVERSATION'S PICTURE IS ITS PROFILE'S (architecture
    review, 2026-10-30): the pictures an answer carries share the folder, and any profile that may view cameras could
    fetch another profile's by its id — guarded only by an id no one can guess. One named by a conversation turn alone
    (no announcement nor VESTA message names it) goes to the profile whose turn it is, as an answer's sound does."""
    name = request.match_info.get("id", "")
    path = PHOTOS.path(name)
    if path is None or not os.path.isfile(path):
        return web.json_response({"error": "no such photo"}, status=404)
    profile = _role_for(request)
    if not _may(profile, "viewCameras") and name not in await _current_photos():
        return _forbidden("This profile sees a ring's photo only while it is the current notification.")
    if await _turn_only(name, "photo", profile):
        return web.json_response({"error": "no such photo"}, status=404)
    _, ctype, _ = ANNOUNCEMENT_PHOTO_TYPES[os.path.splitext(name)[1]]
    return web.FileResponse(path, headers={"Content-Type": ctype, "Cache-Control": "no-store"})


# ── VESTA's messages, as they stand (agent-contract.json `vestaMessage`) ─────────────────────────────────────────────
# Every message the VESTA Agent writes on Telegram is also kept here for the tablet, as it stands now (ticket 25 of "One
# inbox", owner 2026-10-28: everything Telegram shows is reproduced on the tablet). ⚠️ THE AGENT WRITES, THE ADD-ON KEEPS:
# one record per thread (`key`), added or REPLACED when the Agent rewrites it, never removed by the Agent; tidied after the
# records-kept days like the announcements, and served to every page by the SAME Feed (the second kind it was made for).
# The Agent's push is in the background with a time limit on its side: an alert never waits on it, and with the Agent down
# the villa's own first version (an announcement) stays.
VESTA_MESSAGE_LIMITS: dict = dict((AGENT_CONTRACT_TABLE.get("vestaMessage") or {}).get("limits") or {})
#: What a rewrite that names none keeps of the record it replaces (agent-contract.json vestaMessage.keptOnRewrite): one
#: list, read here and by the Agent's test Kiosk (architecture review 2026-10-29, round 2)
# (the agreement unreadable: the same three, never fewer: a rewritten report would lose its page — review round 3)
KEPT_ON_REWRITE: tuple = tuple((AGENT_CONTRACT_TABLE.get("vestaMessage") or {}).get("keptOnRewrite")
                               or ("photos", "page", "report"))
VESTA_MESSAGES_MAX_BYTES = 2_000_000
VESTA_MESSAGE_LANGUAGE_RE = re.compile(r"^[A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{2,8})?$")


def _vm_text(value, limit_name: str) -> str:
    """A text field: a string, stripped, cut at its contract limit; anything else is empty."""
    return value.strip()[:int(VESTA_MESSAGE_LIMITS.get(limit_name) or 0)] if isinstance(value, str) else ""


def _vm_lines(value, list_name: str, line_name: str) -> list:
    """A list of texts: the first entries up to the contract's count, each cut, none empty."""
    out = [_vm_text(x, line_name) for x in value] if isinstance(value, list) else []
    return [x for x in out if x][:int(VESTA_MESSAGE_LIMITS.get(list_name) or 0)]


def _vm_buttons(value) -> list:
    """VESTA's buttons as a record carries them ([{label, kind, id}]: its own kind and id, never a device or a command),
    the first the agreement allows; one missing a part is left out. ONE reading for a VESTA message and a conversation
    turn alike."""
    out = []
    for b in value if isinstance(value, list) else []:
        made = {f: _vm_text(b.get(f), f) for f in ("label", "kind", "id")} if isinstance(b, dict) else {}
        if all(made.values()) and len(out) < int(VESTA_MESSAGE_LIMITS.get("buttons") or 0):
            out.append(made)
    return out


#: Each button kind's rules for the tablet (agent-contract.json vestaMessage.buttonKinds): `acts`, never a guest's.
BUTTON_KINDS: dict = dict((AGENT_CONTRACT_TABLE.get("vestaMessage") or {}).get("buttonKinds") or {})


def _vm_page(value) -> str:
    """A report's page: a document id as the upload takes it (FM_EVIDENCE_ID_RE); anything else is none."""
    return value if isinstance(value, str) and FM_EVIDENCE_ID_RE.fullmatch(value) else ""


def _vm_language(code) -> bool:
    """Whether `code` is a language code the record may name ("fr", "pt-BR")."""
    return (isinstance(code, str) and bool(VESTA_MESSAGE_LANGUAGE_RE.match(code))
            and len(code) <= int(VESTA_MESSAGE_LIMITS.get("language") or 0))


def _report_pages() -> set:
    """Every page a kept VESTA message names (a report's, in each of its languages): a fault's write never sweeps them as
    unattached — a report's page lives with its message, the records-kept days, never with a ticket (ticket 20)."""
    # ...and an answer's page in the tablet's conversation (ticket 21), the records-kept days too
    return _names_in([*MESSAGED.items(), *CONVERSED.items()], "page")


def _vesta_message_record(body, seq: int, now_iso: str) -> dict | None:
    """The record kept for one pushed message, or None when it names no key or says nothing. Pure — tests/store-doors.py
    drives it. The photos are not in it: they are kept apart (_message_photos). Every limit is the agreement's."""
    if not VESTA_MESSAGE_LIMITS or not isinstance(body, dict):
        return None
    key = _vm_text(body.get("key"), "key")
    rec = {"seq": seq, "key": key, "at": body["at"] if _iso_epoch(body.get("at")) is not None else now_iso}
    for field in ("title", "to", "lead", "body", "stage", "mark"):
        if text := _vm_text(body.get(field), field):
            rec[field] = text
    if roles := _vm_lines(body.get("roles"), "roles", "role"):
        rec["roles"] = roles
    if status := _vm_lines(body.get("status"), "status", "statusLine"):
        rec["status"] = status
    if takes := _vm_lines(body.get("takes"), "takes", "key"):
        rec["takes"] = takes
    # a report (ticket 20 of "One inbox"): the scheduled job that sent it, its page (a document id: the add-on serves it
    # from its own folder, so nothing else is let through) and the language its words are in
    if report := _vm_text(body.get("report"), "report"):
        rec["report"] = report
    if page := _vm_page(body.get("page")):
        rec["page"] = page
    if _vm_language(body.get("language")):
        rec["language"] = body["language"]
    if buttons := _vm_buttons(body.get("buttons")):
        rec["buttons"] = buttons
    if body.get("quiet") is True:
        # a step of an alert that did not ring on Telegram: the tablet pops nothing up for it (owner, 2026-11-08)
        rec["quiet"] = True
    langs = {}
    for code, words in (body.get("languages") or {}).items() if isinstance(body.get("languages"), dict) else ():
        if (_vm_language(code) and isinstance(words, dict)
                and len(langs) < int(VESTA_MESSAGE_LIMITS.get("languages") or 0)):
            one = {"body": _vm_text(words.get("body"), "body"), "status": _vm_lines(words.get("status"), "status", "statusLine"),
                   "page": _vm_page(words.get("page"))}
            if one["body"] or one["status"]:
                langs[code] = {k: v for k, v in one.items() if v}
    if langs:
        rec["languages"] = langs
    return rec if key and any(f in rec for f in ("title", "lead", "body", "status")) else None


MESSAGES = JsonStore("vesta-messages.json", [], VESTA_MESSAGES_MAX_BYTES + 100_000)


def _taken_photos(announcements: list, takes) -> list:
    """The photos of the kept villa announcements VESTA's card took over (its `takes`: their run, or their key — a visit's
    one announcement, "One visit, one story" 2026-11-06), the newest announcement's first, each in its own order, each
    once; none when none carried one. ⚠️ THE CARD SHOWS THE VILLA'S PICTURES (owner, 2026-11-02: #107's card on the tablet
    had no photo while the villa's own message, which it stands in place of, carried the camera's): the card replaces
    that message on the tablet (messagesModel.supersedes), so the pictures go with it. Pure — tests/store-doors.py drives
    it."""
    named = {t for t in takes or () if isinstance(t, str)}
    hit = [a for a in announcements if isinstance(a, dict) and (a.get("run") in named or a.get("key") in named)]
    out, seen = [], set()
    for a in sorted(hit, key=lambda a: a.get("seq") or 0, reverse=True):
        for p in a.get("photos") or ():
            if isinstance(p, dict) and p.get("id") not in seen:
                seen.add(p.get("id"))
                out.append(p)
    return out


def _message_photos(own: str | None, listed: list, at: str) -> list:
    """A VESTA message's photos: its own picture first (one, the push's `photo`, kept as `own`), then `listed` (_listed_photos),
    each once (the same picture is one id), at most the agreement's count; one with no time takes the message's. Pure —
    tests/store-doors.py drives it."""
    out, seen = [], set()
    for p in ([{"id": own, "label": "", "at": at}] if own else []) + list(listed):
        if p["id"] not in seen:
            seen.add(p["id"])
            out.append({**p, "at": p.get("at") or at})
    return out[:int(VESTA_MESSAGE_LIMITS.get("photos") or 0)]


async def _listed_photos(body: dict) -> list:
    """The photo list of one VESTA push. ⚠️ ONE LIST FOR A VISIT (architecture review 2026-11-09, card 4): a push carrying
    its own `photos` (a visit's one list, visit.photos: the villa's with the siren's snapshots, in the Agent's order) is
    the card's only list (_pushed_photos); one with none (a message that is not a visit) takes the pictures of the villa
    messages it took over (_taken_photos). The two were merged, the order and duplicates the merge's."""
    if body.get("photos"):
        return await asyncio.to_thread(_pushed_photos, body["photos"])
    if isinstance(body.get("takes"), list):
        return _taken_photos(await asyncio.to_thread(ANNOUNCED.items), body["takes"])
    return []


def _pushed_photos(raw) -> list:
    """A VESTA message's `photos` kept ([{id, label, at, strongest?}], in their order): each a file of the villa's media
    folder (`path`, copied as a villa announcement's: _announcement_photo_sources) or a picture of the Agent's own
    (`photo`, base64: _keep_pushed_photo); one that is neither is left out. ⚠️ TELEGRAM AND THE TABLET SHOW THE SAME
    PHOTOS (owner, 2026-11-08, #154): the cameras VESTA's siren snapped were in Telegram's picture of the visit, and its
    card on the tablet showed the villa's photos only. Blocking: called on a worker thread."""
    out = []
    for one in (raw if isinstance(raw, list) else [])[:int(VESTA_MESSAGE_LIMITS.get("photos") or 0)]:
        if not isinstance(one, dict):
            continue
        if one.get("photo"):
            name = _keep_pushed_photo(one["photo"])
            meta = {"label": _photo_label(one.get("label")),
                    "at": one["at"] if isinstance(one.get("at"), str) and _iso_epoch(one["at"]) is not None else "",
                    **({"strongest": True} if one.get("strongest") is True else {})}
            kept = [{"id": name, **meta}] if name else []
        else:
            kept = _copy_announcement_photos(_announcement_photo_sources({"data": {"photos": [one]}}))
        out += kept
    return out


def _vesta_messages_tidy(items) -> list:
    """The records still kept: the announcements' rule (the records-kept days, then the newest that fit the cap)."""
    return _announcements_kept(items if isinstance(items, list) else [], time.time(), _evidence_retention_days(),
                               VESTA_MESSAGES_MAX_BYTES)


#: VESTA's messages, the feed's second kind: one line per key (a rewrite REPLACES, keeping the first one's photos), a
#: photo swept with the record that named it.
MESSAGED = Feed(MESSAGES, _vesta_messages_tidy, after=_sweep_announcement_photos, stands=RECORDS_KEPT_STANDS)


async def agent_vesta_message_handler(request: web.Request) -> web.Response:
    """The Agent's push of one message as it stands (token-gated, `agentWrite`): added, or replacing the record of its
    key. 404 when the agreement names no limits (the door says nothing); 400 for a body with no key or no words."""
    if not VESTA_MESSAGE_LIMITS:
        return web.json_response({"error": "not found"}, status=404)
    body = await _json_object(request)
    if isinstance(body, web.Response):
        return body
    if _vesta_message_record(body, 0, _now_iso()) is None:
        return web.json_response({"error": "a message names a key and says something"}, status=400)
    # ⚠️ its own picture is ONE base64 `photo`, as the Agent sends it today, the first of its photos (_message_photos)
    own = await asyncio.to_thread(_keep_pushed_photo, body["photo"]) if body.get("photo") else None
    # then its one list (_listed_photos); a rewrite with none keeps the first one's (KEPT_ON_REWRITE)
    listed = await _listed_photos(body)

    def record(seq: int) -> dict:
        rec = _vesta_message_record(body, seq, _now_iso())
        photos = _message_photos(own, listed, rec["at"])
        return {**rec, "photos": photos} if photos else rec

    rec = await MESSAGED.add(record, _announcements_with)
    return web.json_response({"ok": True, "seq": rec["seq"]})


vesta_messages_handler = _feed_handler(MESSAGED, "messages")


# ── Talking to VESTA on the tablet (agent-contract.json `conversation`) ─────────────────────────────────────────────
# Ticket 21 of "One inbox" (owner, 2026-10-28): a question typed on a tablet, answered by VESTA in its thread. ⚠️ THE
# KIOSK NEVER CALLS THE AGENT: the question waits in an inbox the Agent collects (its long read, like a page's), and the
# Agent writes each answer back as a conversation turn. ⚠️ WHO ASKS IS THE SESSION'S PROFILE, STAMPED HERE: the page sends
# words only, so no page can speak as the owner; the Agent answers each profile in its own conversation, with its role's
# rights (a guest: answers only), apart from every Telegram chat — and a page reads its own profile's conversation only.
CONVERSATION = dict(AGENT_CONTRACT_TABLE.get("conversation") or {})
CONVERSATION_LIMITS: dict = dict(CONVERSATION.get("limits") or {})
#: The Kiosk's profiles the Agent answers, each with its role (the agreement's one table).
CONVERSATION_PROFILES: dict = dict(CONVERSATION.get("profiles") or {})
#: A question the Agent has not collected by then is dropped: an answer an hour late is no answer.
ASK_KEPT_S = int(CONVERSATION.get("askKeptSeconds") or 0)
#: The person's own lines are the add-on's: their key starts so (the agreement's conversation.keys), and the Agent may
#: not write one. Without an agreement, every key starts so: nothing is written.
ASK_KEY = str((CONVERSATION.get("keys") or {}).get("ask") or "")
#: At most this many questions per profile in a minute: each one costs an AI answer, and a guest's tablet is anyone's.
ASKS_PER_MINUTE = int(CONVERSATION.get("asksPerMinute") or 0)
ASKS_MAX_BYTES = 200_000
CONVERSATION_MAX_BYTES = 2_000_000
# ⚠️ A SPOKEN QUESTION IS A WAV, AND ONLY ONE SHAPE OF IT (ticket 23 of "One inbox", hold to talk): the agreement's rate,
# 16-bit, mono — what the villa's Whisper reads as it comes, so no page's recorder format (iPad and Android differ)
# reaches the Agent. Kept as a file apart from the inbox (a 30s question is ~1 MB: the inbox stays small), named by a
# random id the ask carries, read by the Agent ONCE and gone (a voice is the person's), never kept past askKeptSeconds.
VOICE: dict = dict(CONVERSATION.get("voice") or {})
VOICE_DIR = "vesta-voice"
#: the spoken questions' WAVs: no ending, each kept until the Agent reads it once, never past askKeptSeconds (KeptFiles)
VOICES = KeptFiles(VOICE_DIR, ("",), max_age_s=lambda: ASK_KEPT_S)


def _wav_refused(data: bytes) -> str | None:
    """Why a recording is not a spoken question the add-on keeps, or None when it is one: a RIFF/WAVE of PCM at the
    agreement's rate, one channel, 16-bit, with sound, at most voice.seconds long. Pure — tests/agent-interface.py."""
    rate, longest = int(VOICE.get("rate") or 0), int(VOICE.get("seconds") or 0)
    if len(data) < 12 or data[:4] != b"RIFF" or data[8:12] != b"WAVE":
        return "A spoken question is a WAV recording."
    fmt, sound, at = None, None, 12
    while at + 8 <= len(data) and sound is None:
        name, size = data[at:at + 4], int.from_bytes(data[at + 4:at + 8], "little")
        if name == b"fmt " and size >= 16:
            fmt = data[at + 8:at + 24]
        elif name == b"data":
            sound = data[at + 8:at + 8 + size]
        at += 8 + size + (size & 1)
    if fmt is None or int.from_bytes(fmt[0:2], "little") != 1 or int.from_bytes(fmt[2:4], "little") != 1 \
            or int.from_bytes(fmt[4:8], "little") != rate or int.from_bytes(fmt[14:16], "little") != 16:
        return f"A spoken question is {rate} Hz, 16-bit, mono."
    if not sound:
        return "This recording has no sound."
    if len(sound) > rate * 2 * longest:
        return f"A spoken question is at most {longest}s."
    return None


#: What the page measured of a spoken question (messages/voice.ts measureHeader, owner 2026-10-29: tablet questions were
#: badly understood, the same words from Telegram well): whole numbers only, these names only.
RECORDING_KEYS = ("heldMs", "openMs", "rate", "micRate", "blocks", "missing", "peakDb")
RECORDING_RE = re.compile(r"^(?:[A-Za-z]{1,10}=-?\d{1,7})(?:;[A-Za-z]{1,10}=-?\d{1,7}){0,9}$")


def _recording_line(header: str | None, data: bytes, profile: str) -> str:
    """The add-on's log line for a spoken question: what the page measured beside the sound that came (a page that
    measured nothing, or sent something else: the sound alone). Never the sound. Pure — tests/agent-interface.py."""
    sound = max(0, len(data) - 44) / 2 / max(1, int(VOICE.get("rate") or 1))
    line = f"[proxy] a spoken question ({profile}): {sound:.1f}s of sound"
    m = dict(p.split("=") for p in header.split(";")) if header and RECORDING_RE.match(header) else {}
    if not all(k in m for k in RECORDING_KEYS):
        return line + " (the page measured nothing)"
    n = {k: int(m[k]) for k in RECORDING_KEYS}
    return (line + f"; held {n['heldMs'] / 1000:.1f}s, microphone open {n['openMs'] / 1000:.1f}s; page {n['rate']} Hz, "
            f"microphone {n['micRate'] or 'not said'}{' Hz' if n['micRate'] else ''}; {n['missing']} of "
            f"{n['blocks'] + n['missing']} blocks missing; loudest {n['peakDb']} dB")


def _keep_voice(data: bytes) -> str:
    """Keep a spoken question's WAV for the Agent: its name. Blocking: called on a worker thread."""
    VOICES.sweep()
    return VOICES.keep(data)


def _take_voice(name: str) -> bytes | None:
    """A kept WAV, read once and deleted; None when there is none by that name. Blocking."""
    VOICES.sweep()
    return VOICES.take(name)


# ⚠️ AN ANSWER SPOKEN ALOUD (ticket 24 of "One inbox", owner 2026-10-28: "use piper path only first"): VESTA's answer to a
# spoken question in the villa's own voice, made by the Agent (the text-to-speech the villa's voice settings name) and
# uploaded before the turn that names it (`speech`). Kept apart, as a turn's pictures are, while a turn names it; served
# only to the profile whose turn names it. Only the agreement's voice.answerTypes, each told by its first bytes.
SPEECH_DIR = "vesta-speech"
SPEECH_ENDINGS = {"audio/mpeg": ".mp3", "audio/wav": ".wav"}
#: How long a sound uploaded before its turn may wait for the turn naming it (the Agent writes it at once)
SPEECH_GRACE_S = 120
#: the answers' sounds: kept while a turn names them (KeptFiles)
SPEECHES = KeptFiles(SPEECH_DIR, tuple(SPEECH_ENDINGS.values()), grace_s=lambda: SPEECH_GRACE_S)
SPEECH_RE = SPEECHES.re


def _speech_refused(data: bytes, kind: str) -> str | None:
    """Why `data` is not an answer's sound the add-on keeps, or None: one of the agreement's voice.answerTypes, its first
    bytes that type's (an MP3's tag or frame, a WAV's RIFF/WAVE), at most voice.answerBytes. Pure —
    tests/agent-interface.py."""
    if kind not in (VOICE.get("answerTypes") or ()) or kind not in SPEECH_ENDINGS:
        return "An answer's sound is " + " or ".join(VOICE.get("answerTypes") or ["none"]) + "."
    if not data:
        return "This sound is empty."
    if len(data) > int(VOICE.get("answerBytes") or 0):
        return "This sound is too long."
    mp3 = data[:3] == b"ID3" or (len(data) > 1 and data[0] == 0xFF and data[1] & 0xE0 == 0xE0)
    if not (mp3 if kind == "audio/mpeg" else data[:4] == b"RIFF" and data[8:12] == b"WAVE"):
        return f"This sound is not {kind}."
    return None


def _keep_speech(data: bytes, kind: str) -> str:
    """Keep an answer's sound for the turn that will name it: its name. Blocking: called on a worker thread."""
    return SPEECHES.keep(data, SPEECH_ENDINGS[kind])


def _sweep_speech(kept) -> None:
    """Delete every answer's sound no kept turn names (its turn expired, or a rewrite left it), unless younger than
    SPEECH_GRACE_S: it is uploaded BEFORE the turn that names it. Blocking."""
    SPEECHES.sweep(_names_in(kept, "speech"))


def _after_conversation(stored, kept) -> None:
    """What a conversation write leaves behind, swept: the pictures and the sounds no kept turn names."""
    _sweep_announcement_photos(stored, kept)
    _sweep_speech(kept)


def _heard_line(turns: list, body: dict) -> dict | None:
    """The person's spoken line with the words the Agent heard (`{"key": "ask:<seq>", "profile", "heard"}`), or None
    when that is not one: ⚠️ THE ONLY WRITE THE AGENT MAKES TO A PERSON'S LINE — a spoken one of that profile, with no
    words yet. Once: the person's words are never rewritten. Pure — tests/agent-interface.py."""
    key, heard = body.get("key"), body.get("heard")
    if set(body) != {"key", "profile", "heard"} or not isinstance(key, str) or not key.startswith(ASK_KEY) \
            or not isinstance(heard, str) or not heard.strip():
        return None
    line = next((t for t in turns if isinstance(t, dict) and t.get("key") == key), None)
    if line is None or line.get("from") != "person" or line.get("profile") != body.get("profile") \
            or line.get("voice") is not True or "text" in line:
        return None
    return {**line, "text": heard.strip()[:int(CONVERSATION_LIMITS.get("question") or 0)]}


def _asks_kept(items, now: float) -> list:
    """The questions still to collect: none older than the agreement's askKeptSeconds, then the newest that fit. Pure."""
    kept = [a for a in items if isinstance(a, dict) and isinstance(a.get("seq"), int)] if isinstance(items, list) else []
    kept = [a for a in kept if 0 <= now - (_iso_epoch(a.get("at")) or 0) <= ASK_KEPT_S]
    return _telemetry_ring_after(kept, len(kept), ASKS_MAX_BYTES)


def _with_heard(stored: list, rec: dict) -> list:
    """The conversation with the words heard on the person's spoken line — unless the line, as stored now, has words
    already (the person's words are written once). Its `at` stays the question's (the thread's order: feed.byTime). Pure."""
    now = next((t for t in stored if isinstance(t, dict) and t.get("key") == rec["key"]), None)
    return stored if now is not None and "text" in now else _turns_with(stored, rec)


def _turns_with(stored: list, rec: dict) -> list:
    """The conversation with `rec` added — or REPLACING the turn of its key, whole (a "being prepared" answer becomes its
    result; a withdrawn one keeps no picture), at the time it was first said. Pure — tests/proxy-rules.py drives it.

    ⚠️ A REPLACED TURN KEPT THE TIME OF ITS REWRITE (owner, 2026-11-04: "all the responses appear stacked despite
    arrived after the request"): the tablet orders the thread by time, so an answer whose buttons went after a press, or
    tidied when the Agent started, moved under every question asked since, stamped with the rewrite's minute."""
    was = next((t for t in stored if isinstance(t, dict) and t.get("key") == rec["key"]), None)
    first = was.get("at") if was is not None else None
    kept = {**rec, "at": first} if isinstance(first, str) and _iso_epoch(first) is not None else rec
    return [t for t in stored if not (isinstance(t, dict) and t.get("key") == rec["key"])] + [kept]


def _turn_record(body, seq: int, now_iso: str) -> dict | None:
    """The record kept for one turn the Agent wrote, or None when it is not one: a key that is not a person's line, a
    profile of the agreement's, and words, a picture, a page or a withdrawal. Pure — tests/store-doors.py drives it. The
    pictures are not in it: they are kept apart (_keep_turn_photos)."""
    if not CONVERSATION_LIMITS or not isinstance(body, dict):
        return None
    key = body.get("key")
    if (not isinstance(key, str) or not key.strip() or key.strip().startswith(ASK_KEY)
            or len(key) > int(CONVERSATION_LIMITS.get("key") or 0) or body.get("profile") not in CONVERSATION_PROFILES):
        return None
    rec = {"seq": seq, "key": key.strip(), "profile": body["profile"], "from": "vesta",
           "at": body["at"] if _iso_epoch(body.get("at")) is not None else now_iso}
    if body.get("gone") is True:
        return {**rec, "gone": True}
    if isinstance(body.get("text"), str) and body["text"].strip():
        rec["text"] = body["text"].strip()[:int(CONVERSATION_LIMITS.get("text") or 0)]
    if page := _vm_page(body.get("page")):
        rec["page"] = page
    if buttons := _vm_buttons(body.get("buttons")):
        rec["buttons"] = buttons
    # a press's short answer (its toast): shown under the button pressed, never as a line of the conversation
    if isinstance(body.get("answers"), int) and not isinstance(body.get("answers"), bool):
        rec["answers"] = body["answers"]
    # VESTA is answering (Telegram's "typing…"): the tablet's dots in its bubble
    if body.get("typing") is True:
        rec["typing"] = True
    # the answer said aloud (ticket 24): a sound uploaded first (/agent/v1/speech); never a turn on its own
    if isinstance(body.get("speech"), str) and SPEECH_RE.match(body["speech"]):
        rec["speech"] = body["speech"]
    photos = body.get("photos")
    has_photo = isinstance(photos, list) and any(isinstance(p, str) and p for p in photos)
    return rec if ("text" in rec or "page" in rec or "typing" in rec or has_photo) else None


def _keep_turn_photos(raw) -> list:
    """A turn's pictures (base64) kept in the photo folder, the first the agreement allows; one that is not a picture is
    left out. Blocking: called on a worker thread."""
    raws = [p for p in raw if isinstance(p, str) and p] if isinstance(raw, list) else []
    kept = (_keep_pushed_photo(p, int(CONVERSATION_LIMITS.get("photoBytes") or 0))
            for p in raws[:int(CONVERSATION_LIMITS.get("photos") or 0)])
    return [k for k in kept if k]


ASKS = JsonStore("vesta-asks.json", [], ASKS_MAX_BYTES + 20_000)
TURNS = JsonStore("vesta-conversation.json", [], CONVERSATION_MAX_BYTES + 100_000)
#: The questions waiting for the Agent: collected by its long read, gone after askKeptSeconds.
ASKED = Feed(ASKS, lambda items: _asks_kept(items, time.time()))
#: The tablet's conversations, every profile's in one list (each page reads its own): one line per key, kept the
#: records-kept days, a picture swept with the turn that named it.
CONVERSED = Feed(TURNS, lambda items: _announcements_kept(items if isinstance(items, list) else [], time.time(),
                                                          _evidence_retention_days(), CONVERSATION_MAX_BYTES),
                 after=_after_conversation, stands=RECORDS_KEPT_STANDS)


def _vesta_online() -> bool:
    """Whether the VESTA Agent is running now (its heartbeat, _agent_presence): without it, nobody answers."""
    return _agent_presence().get("state") == "online"


def _asked_lately(items: list, profile: str, now: float) -> int:
    """How many questions this profile asked in the last minute. Pure."""
    return sum(1 for a in items if isinstance(a, dict) and a.get("profile") == profile
               and 0 <= now - (_iso_epoch(a.get("at")) or 0) < 60)


async def vesta_ask_handler(request: web.Request) -> web.Response:
    """`{"text"}` — every profile: the question kept for the Agent, stamped with this session's profile, and shown in the
    profile's conversation at once. Or an `audio/wav` body — a spoken question (ticket 23, hold to talk): the sound kept
    for the Agent, the line shown as spoken, its words written by the Agent once heard. 503 while VESTA is not running
    (nobody would answer), 429 past ASKS_PER_MINUTE, 400 for anything but words or such a WAV."""
    data = None
    if request.content_type == "audio/wav":
        data = await request.read()
        if not CONVERSATION_PROFILES or not VOICE:
            return web.json_response({"error": "not found"}, status=404)
        if why := _wav_refused(data):
            return web.json_response({"error": why}, status=400)
        text = ""
    else:
        body = await _json_object(request)
        if isinstance(body, web.Response):
            return body
        text = body.get("text")
        longest = int(CONVERSATION_LIMITS.get("question") or 0)
        if not CONVERSATION_PROFILES or set(body) != {"text"} or not isinstance(text, str) or not text.strip() \
                or len(text) > longest:
            return web.json_response({"error": f"Enter a question of at most {longest} characters."}, status=400)
    profile = _role_for(request)
    if profile not in CONVERSATION_PROFILES:
        return _forbidden("This profile does not talk to VESTA.")
    if not _vesta_online():
        return web.json_response({"error": "VESTA is not running."}, status=503)
    if _asked_lately(await asyncio.to_thread(ASKED.items), profile, time.time()) >= ASKS_PER_MINUTE:
        return web.json_response({"error": "Question limit reached. Retry in one minute."}, status=429)
    at = _now_iso()
    # a spoken one: the inbox names its sound, the thread shows it as spoken until the Agent writes the words heard
    if data is not None:
        print(_recording_line(request.headers.get("X-Recording"), data, profile), flush=True)
    asked, shown = (({"voice": await asyncio.to_thread(_keep_voice, data)}, {"voice": True}) if data is not None
                    else ({"text": text.strip()}, {"text": text.strip()}))
    ask = await ASKED.add(lambda seq: {"seq": seq, "at": at, "profile": profile, **asked})
    await CONVERSED.add(lambda seq: {"seq": seq, "key": f"{ASK_KEY}{ask['seq']}", "profile": profile, "from": "person",
                                     "at": at, **shown}, _turns_with)
    return web.json_response({"ok": True})


#: This session's profile's conversation, read as every feed is (_feed_handler): `{"turns", "last", "first", "kept",
#: "vesta": "online"|"offline", "ask": [what stops a question now]}`, every profile, ⚠️ ONLY ITS OWN (a guest never reads what the owner asked), no picture for
#: a profile that may not view cameras — and whether VESTA runs, which every profile is told (the top bar's VESTA button).
vesta_conversation_handler = _feed_handler(
    CONVERSED, "turns", own=_own_record,
    said=lambda: {"vesta": "online" if _vesta_online() else "offline", "ask": _vesta_ask()})


def _offers(records: list, key, command, profile: str) -> bool:
    """Whether a kept VESTA record with this key offers the button `command` ("<kind>:<id>") — a VESTA message (every
    profile's) or a turn of the presser's own conversation. Pure: tests/store-doors.py drives it."""
    if not isinstance(key, str) or not key or not isinstance(command, str) or ":" not in command:
        return False
    return any(isinstance(r, dict) and r.get("key") == key and r.get("profile", profile) == profile
               and any(f"{b.get('kind')}:{b.get('id')}" == command for b in r.get("buttons") or [])
               for r in records)


async def vesta_press_handler(request: web.Request) -> web.Response:
    """`{"key", "command"}` — one of VESTA's buttons pressed on a tablet (ticket 22 of "One inbox"): kept in the inbox for
    the Agent, stamped with this session's profile, as a question is. 409 when no kept record offers that button (any
    more), 403 for a guest's button that acts (agent-contract.json vestaMessage.buttonKinds), 503 while VESTA is not
    running. Answers the press's number: VESTA's short answer comes back in the conversation as `answers`."""
    body = await _json_object(request)
    if isinstance(body, web.Response):
        return body
    if not CONVERSATION_PROFILES or set(body) != {"key", "command"} or not isinstance(body.get("command"), str):
        return web.json_response({"error": "a press names a key and a command, nothing else"}, status=400)
    profile = _role_for(request)
    if profile not in CONVERSATION_PROFILES:
        return _forbidden("This profile does not talk to VESTA.")
    kind, _, bid = body["command"].partition(":")
    if (BUTTON_KINDS.get(kind) or {}).get("acts", True) and not _may(profile, "viewAgent"):
        return _forbidden("A guest gets answers only: this button is for the owner or the facility manager.")
    held = [*await asyncio.to_thread(MESSAGED.items), *await asyncio.to_thread(CONVERSED.items)]
    if not _offers(held, body["key"], body["command"], profile):
        return web.json_response({"error": "This action is no longer available."}, status=409)
    if not _vesta_online():
        return web.json_response({"error": "VESTA is not running."}, status=503)
    if _asked_lately(await asyncio.to_thread(ASKED.items), profile, time.time()) >= ASKS_PER_MINUTE:
        return web.json_response({"error": "Request limit reached. Retry in one minute."}, status=429)
    at = _now_iso()
    ask = await ASKED.add(lambda seq: {"seq": seq, "at": at, "profile": profile,
                                       "press": {"key": body["key"], "kind": kind, "id": bid}})
    return web.json_response({"ok": True, "press": ask["seq"]})


#: ⚠️ A CARD'S PRESS REACHES VESTA AT ONCE (architecture review round 6, 2026-10-30): Done, Need help, Open Ticket, Close
#: and Reopen on a card are Facility record writes, which the VESTA Agent read only every 5 minutes, so a Need help on the
#: tablet reached the owner up to 5min late while a press on one of VESTA's own buttons came at once. Such a write now
#: also leaves the inbox's item the agreement names (conversation.recordsChanged), and the Agent's long read wakes on it.
#: Its fields besides seq and at; empty: an agreement that names none, nothing added.
RECORDS_CHANGED: dict = dict(CONVERSATION.get("recordsChanged") or {})
#: The steps a person writes on a fault that the VESTA Agent acts on: its Need help, a no-action close, a reopening (the
#: step's `kind`), and a step with no kind that takes it on or resolves it (its `status`). A title edit, a photo added or
#: a guest's report wake nothing: the 5-minute read still sees them.
FM_WAKING_KINDS = frozenset({"help", "cleared", "reopened"})
FM_WAKING_STATUSES = frozenset({"in_progress", "resolved"})


def _fm_steps_added(old, new) -> list:
    """The steps a write added to the faults, each record's against what it held before (a new record: all of its own).
    A fault whose steps are the ones it held added none and is not looked into (2026-12-24: 484 faults were each
    written out step by step at every save, to find the one step a person added). Pure — tests/agent-interface.py
    drives it."""
    def steps(doc) -> dict:
        tickets = doc.get("tickets") if isinstance(doc, dict) else None
        return {t["id"]: [u for u in (t.get("updates") or []) if isinstance(u, dict)]
                for t in (tickets if isinstance(tickets, list) else []) if isinstance(t, dict) and isinstance(t.get("id"), str)}
    before = steps(old)
    added = []
    for tid, ups in steps(new).items():
        if ups == before.get(tid):
            continue
        had = [json.dumps(u, sort_keys=True) for u in before.get(tid, [])]
        for u in ups:
            seen = json.dumps(u, sort_keys=True)
            if seen in had:
                had.remove(seen)
            else:
                added.append(u)
    return added


def _fm_wakes_agent(old, new) -> bool:
    """Whether a person's write added a step the VESTA Agent acts on (FM_WAKING_KINDS, FM_WAKING_STATUSES). Pure."""
    return any(u.get("kind") in FM_WAKING_KINDS or (not u.get("kind") and u.get("status") in FM_WAKING_STATUSES)
               for u in _fm_steps_added(old, new))


def _is_records_changed(item) -> bool:
    """Is this inbox item the records-changed one (RECORDS_CHANGED)? Pure."""
    return bool(RECORDS_CHANGED) and isinstance(item, dict) and all(item.get(k) == v for k, v in RECORDS_CHANGED.items())


def _with_records_changed(stored: list, rec: dict) -> list:
    """The inbox with `rec`, the records-changed item, REPLACING any such item still kept: ONE waits at most, so presses
    close together cost the Agent one read of the records, not one each. Pure — tests/agent-interface.py drives it."""
    return [a for a in stored if not _is_records_changed(a)] + [rec]


async def _fm_wake_agent(old, new) -> None:
    """After a person's write to the Facility records (fm_data_put_handler `landed`): the inbox's records-changed item,
    when it added a step the Agent acts on. ⚠️ NO PROFILE ON IT: an Agent that does not know the item reads it as a
    question from no profile it answers and drops it (VESTA Agent 0.12.413, app.on_tablet: logged, nobody told), and it
    never counts against a person's questions a minute (_asked_lately)."""
    # off the loop: it reads every step of the records, and this loop relays every tablet's websocket
    if not CONVERSATION_PROFILES or not RECORDS_CHANGED or not await asyncio.to_thread(_fm_wakes_agent, old, new):
        return
    await ASKED.add(lambda seq: {"seq": seq, "at": _now_iso(), **RECORDS_CHANGED}, _with_records_changed)


async def agent_inbox_handler(request: web.Request) -> web.Response:
    """The Agent's long read of the tablets' questions (token-gated, `agentRead`): `{"asks": [...], "last", "first"}`,
    with `?after=<seq>` the newer ones, held open up to the agreement's waitSeconds for one to come. 404 when the agreement
    names no conversation (the door says nothing)."""
    if not CONVERSATION_PROFILES:
        return web.json_response({"error": "not found"}, status=404)
    if isinstance(after := _after_of(request), web.Response):
        return after
    # the spoken questions past their time go at each read (KeptFiles): a voice never outlives askKeptSeconds by much,
    # however long no one asks again
    await asyncio.to_thread(VOICES.sweep)
    items, last, first = await ASKED.read(after, min(int(CONVERSATION.get("waitSeconds") or 0), ANNOUNCEMENT_WAIT_S))
    return web.json_response({"asks": items, "last": last, "first": first}, headers={"Cache-Control": "no-store"})


async def agent_voice_handler(request: web.Request) -> web.Response:
    """A spoken question's WAV, for the Agent (token-gated, `agentRead`), ONCE: deleted as it is read. 404 when there is
    none by that name (read already, older than askKeptSeconds, or not one of the add-on's names)."""
    data = await asyncio.to_thread(_take_voice, request.match_info.get("name", "")) if VOICE else None
    if data is None:
        return web.json_response({"error": "not found"}, status=404)
    return web.Response(body=data, content_type="audio/wav", headers={"Cache-Control": "no-store"})


async def agent_speech_handler(request: web.Request) -> web.Response:
    """An answer's sound (ticket 24 of "One inbox", VESTA answers aloud), from the Agent (token-gated, `agentWrite`):
    kept for the turn that names it, `{"name"}`. 404 when the agreement names no answer's sound, 413 past its
    answerBytes, 400 for anything that is not one of its answerTypes."""
    if not CONVERSATION_LIMITS or not VOICE.get("answerTypes"):
        return web.json_response({"error": "not found"}, status=404)
    data = bytearray()
    async for chunk in request.content.iter_chunked(64 * 1024):
        data.extend(chunk)
        if len(data) > int(VOICE.get("answerBytes") or 0):
            return web.json_response({"error": "This sound is too long."}, status=413)
    if why := _speech_refused(bytes(data), request.content_type):
        return web.json_response({"error": why}, status=400)
    return web.json_response({"ok": True, "name": await asyncio.to_thread(_keep_speech, bytes(data), request.content_type)})


async def vesta_speech_handler(request: web.Request) -> web.StreamResponse:
    """One answer's sound, to the profile whose turn names it (every other is told there is none: a guest never hears
    the owner's answers)."""
    name, profile = request.match_info.get("name", ""), _role_for(request)
    path = _data(SPEECH_DIR, name)
    mine = SPEECH_RE.match(name) and any(isinstance(t, dict) and t.get("speech") == name and t.get("profile") == profile
                                         for t in await asyncio.to_thread(CONVERSED.items))
    if not mine or not os.path.isfile(path):
        return web.json_response({"error": "no such sound"}, status=404)
    kind = next(k for k, e in SPEECH_ENDINGS.items() if name.endswith(e))
    return web.FileResponse(path, headers={"Content-Type": kind, "Cache-Control": "no-store"})


async def agent_conversation_turn_handler(request: web.Request) -> web.Response:
    """The Agent's answer as a turn (token-gated, `agentWrite`): added, or replacing the turn of its key. 404 when the
    agreement names no conversation; 400 for a body that is not a turn (a person's key, a profile it does not name, no
    words)."""
    if not CONVERSATION_LIMITS:
        return web.json_response({"error": "not found"}, status=404)
    body = await _json_object(request)
    if isinstance(body, web.Response):
        return body
    if "heard" in body:
        # the words of a spoken question (ticket 23): onto the person's own line, once (_heard_line)
        line = _heard_line(await asyncio.to_thread(CONVERSED.items), body)
        if line is None:
            return web.json_response({"error": "words heard go onto a spoken question of that profile, once"},
                                     status=400)
        # ⚠️ ONCE, UNDER THE STORE'S LOCK (architecture review, 2026-10-30): the check above read the store outside it, so
        # two writes of the words at once both passed; the merge checks the line as it is when it is written
        rec = await CONVERSED.add(lambda seq: {**line, "seq": seq}, _with_heard)
        return web.json_response({"ok": True, "seq": rec["seq"]})
    said = _turn_record(body, 0, _now_iso())
    photos = [] if said is None or said.get("gone") else await asyncio.to_thread(_keep_turn_photos, body.get("photos"))
    if said is None or not (said.get("gone") or "text" in said or "page" in said or said.get("typing") or photos):
        return web.json_response({"error": "a turn names its key and a profile, and says something"}, status=400)

    def record(seq: int) -> dict:
        rec = _turn_record(body, seq, _now_iso())
        return {**rec, "photos": photos} if photos else rec

    rec = await CONVERSED.add(record, _turns_with)
    return web.json_response({"ok": True, "seq": rec["seq"]})


# ── A message erased (owner, 2026-10-29) ─────────────────────────────────────────────────────────────────────────────
# A card left from an older format — the villa's message a VESTA card already stands for, a report kept as a
# notification — is removed as a Facility record is: held on the tablet, then the superadmin code (ErasableRow). The
# code is the gate, not the profile: one fresh elevation removes the records one hold named. Nothing else removes a message; the
# records-kept days still expire them all.
#: The two feeds a page lists, by the name the page gives them (announcements.ts `feed`).
ERASABLE_FEEDS = {"villa": ANNOUNCED, "vesta": MESSAGED}


async def message_erase_handler(request: web.Request) -> web.Response:
    """`{"feed": "villa"|"vesta", "seq", "elevation"}` — 200 once removed, 403 without a fresh superadmin authorisation
    (or none configured), 404 when no such record is kept, 400 for anything else."""
    body = await _json_object(request)
    if isinstance(body, web.Response):
        return body
    feed, seq = ERASABLE_FEEDS.get(body.get("feed")), body.get("seq")
    if feed is None or not isinstance(seq, int) or isinstance(seq, bool) or not set(body) <= {"feed", "seq", "elevation"}:
        return web.json_response({"error": "an erase names a feed, a number and its authorisation"}, status=400)
    if not _configured_superadmin_pin():
        return _forbidden("Deleting records requires the superadmin code, which is not configured on this installation.")
    if not _consume_elevation(body.get("elevation")):
        return _forbidden("Deleting a record requires a fresh superadmin authorisation for that specific action.")
    if not await feed.remove(seq):
        return web.json_response({"error": "This message is no longer available."}, status=404)
    return web.json_response({"ok": True})


# ── A button an announcement offers, pressed on a tablet (ha-commands.json `press`) ─────────────────────────────────
# The doorbell's Unlock (ticket 15 of "One inbox", owner 2026-10-28: every profile, no PIN). ⚠️ THE PAGE NEVER FIRES AN
# EVENT: it names a button by its announcement's key and its command, and this process fires the one press event with
# exactly those two plus who pressed (`by`, the session's profile, never the page's), only while an announcement it keeps still offers that button — a rewrite without buttons (the
# ring answered, opened at the gate, or timed out) withdraws it. The opening stays in the villa's automation, which
# waits for the press as it waits for Telegram's: a press after its wait opens nothing. No websocket fire_event is
# admitted, so no profile chooses an event's type or its data.
ANNOUNCEMENT_PRESS = str(HA_COMMANDS.get("press") or "")


def _offers_button(items: list, key, command) -> bool:
    """Whether a kept announcement with this key offers a button with this command. Pure — tests/store-doors.py
    drives it through the door."""
    if not isinstance(key, str) or not key or not isinstance(command, str) or not command:
        return False
    return any(isinstance(a, dict) and a.get("key") == key
               and any(b[1] == command for row in a.get("buttons") or [] for b in row)
               for a in items)


async def _fire_event(app: web.Application, event: str, data: dict) -> bool:
    """Fire `event` on the villa's bus with the add-on's own token; whether the villa's system took it. Called with the
    one event of each press door only (the announcement press, the visit press), never one a page names."""
    try:
        async with app["session"].post(f"http://{SUPERVISOR}/core/api/events/{event}", headers=AUTH,
                                       json=data, timeout=ClientTimeout(total=10)) as resp:
            return resp.status == 200
    except (ClientError, OSError, asyncio.TimeoutError):
        return False


async def _fire_press(app: web.Application, data: dict) -> bool:
    """Fire the press event on the villa's bus; whether the villa's system took it."""
    return await _fire_event(app, ANNOUNCEMENT_PRESS, data)


async def announcement_press_handler(request: web.Request) -> web.Response:
    """`{"key", "command"}` — every profile: 200 once the press is on the villa's bus, 409 when no kept announcement
    offers that button (any more), 502 when the villa's system was not reached. The event says who pressed (`by`: the
    signed-in profile's own name, never the page's), as the visit press does: the doorbell's message then says "Opened
    … on the tablet by Owner" as its Telegram press names the person (owner, 2026-12-12, one status wording)."""
    body = await _json_object(request)
    if isinstance(body, web.Response):
        return body
    if not ANNOUNCEMENT_PRESS or set(body) != {"key", "command"}:
        return web.json_response({"error": "a press names a key and a command, nothing else"}, status=400)
    items = await asyncio.to_thread(ANNOUNCED.items)
    if not _offers_button(items, body["key"], body["command"]):
        return web.json_response({"error": "This action is no longer available."}, status=409)
    if not await _fire_press(request.app, {"command": body["command"], "key": body["key"],
                                           "by": _profile_label(_role_for(request))}):
        return web.json_response({"error": "The villa's system is not responding."}, status=502)
    return web.json_response({"ok": True})


# ── The villa's own visit card's buttons, pressed on a tablet (ha-commands.json `visitPress`) ─────────────────────
# While VESTA is away the villa tells a visit itself, with Done · Not a problem · Open Ticket · Need help on Telegram
# (owner, 2026-11-07: the tablet's copy of that card had none). ⚠️ THE PAGE NEVER FIRES THE EVENT: it names the card by
# its key and the button by its option; this process fires the one visit event with {visit, option, by, where}, `by`
# the signed-in profile's own name, never the page's, and only for the visit the card's record names as open and VESTA
# does not hold (VESTA's card then stands in its place: its buttons go to VESTA). No websocket fire_event is admitted.
VISIT_PRESS = HA_COMMANDS.get("visitPress") if isinstance(HA_COMMANDS.get("visitPress"), dict) else {}
VISIT_OPTIONS = frozenset(v for v in (VISIT_PRESS.get("options") or {}).values() if isinstance(v, str) and v)


def _profile_label(role: str) -> str:
    """A profile's name as every report says it (roles.json `label`); empty for an unknown one."""
    return str(((ROLES_TABLE.get("profiles") or {}).get(role) or {}).get("label") or "")


def _visit_record_of(items: list, key) -> str | None:
    """The visit record a kept announcement with this key names (the villa's visit card), or None. Pure."""
    prefix = str(VISIT_PRESS.get("keyPrefix") or "")
    if not prefix or not isinstance(key, str) or not key.startswith(prefix) or len(key) == len(prefix):
        return None
    held = next((a for a in items if isinstance(a, dict) and a.get("key") == key), None)
    rec = held.get("record") if held else None
    return rec if isinstance(rec, str) and AGENT_ENTITY_RE.fullmatch(rec) else None


def _visit_press_refusal(key, option, state) -> str | None:
    """Why a press on the villa's visit card is not fired, or None: the option one of the card's four, the record's
    state (`state`, the villa's own: {state, attributes}) the visit `key` names, open, and not held by VESTA. Pure —
    the security suite drives it."""
    if not isinstance(option, str) or option not in VISIT_OPTIONS:
        return "This button is not one of the visit's."
    visit = key[len(str(VISIT_PRESS.get("keyPrefix") or "")):] if isinstance(key, str) else ""
    attrs = state.get("attributes") if isinstance(state, dict) and isinstance(state.get("attributes"), dict) else {}
    if not visit or not isinstance(state, dict) or state.get("state") != "open" or attrs.get("id") != visit:
        return "This visit is no longer open."
    if attrs.get("owner") == "vesta":
        return "VESTA holds this visit: press on its card."
    return None


async def _villa_state(app: web.Application, entity_id: str) -> dict | None:
    """One entity's state as the villa's system has it now (the add-on's own token), or None when not reached."""
    try:
        async with app["session"].get(f"http://{SUPERVISOR}/core/api/states/{entity_id}", headers=AUTH,
                                      timeout=ClientTimeout(total=10)) as resp:
            return await resp.json() if resp.status == 200 else None
    except (ClientError, OSError, asyncio.TimeoutError, ValueError):
        return None


async def visit_press_handler(request: web.Request) -> web.Response:
    """`{"key", "command"}` — a button of the villa's own visit card (`command` its option), an owner's or a facility
    manager's (visitPress `capability`): 200 once the event is on the villa's bus, 409 when the visit is over, held by
    VESTA or the card names no record, 400 for any other button, 502 when the villa's system was not reached."""
    body = await _json_object(request)
    if isinstance(body, web.Response):
        return body
    event = str(VISIT_PRESS.get("event") or "")
    if not event or set(body) != {"key", "command"} or not isinstance(body["command"], str) or body["command"] not in VISIT_OPTIONS:
        return web.json_response({"error": "a press names a visit's card and one of its buttons, nothing else"}, status=400)
    record = _visit_record_of(await asyncio.to_thread(ANNOUNCED.items), body["key"])
    if record is None:
        return web.json_response({"error": "This action is no longer available."}, status=409)
    state = await _villa_state(request.app, record)
    if state is None:
        return web.json_response({"error": "The villa's system is not responding."}, status=502)
    if (why := _visit_press_refusal(body["key"], body["command"], state)) is not None:
        return web.json_response({"error": why}, status=409)
    data = {"visit": state["attributes"]["id"], "option": body["command"], "by": _profile_label(_role_for(request)),
            "where": str(VISIT_PRESS.get("where") or "")}
    if not await _fire_event(request.app, event, data):
        return web.json_response({"error": "The villa's system is not responding."}, status=502)
    return web.json_response({"ok": True})


# ── The villa's critical devices (agent-contract.json criticalDevices) ───────
# ⚠️ ONE LIST (owner, 2026-10-18 — architecture review, offline devices #2): the
# Kiosk painted every offline device red, the agent's night check called locks,
# motors and scheduled assets critical, its reports security devices only. The
# list is the one the villa's "critical devices offline" rule watches: every
# automation built from the agreement's blueprint, its input. Read HERE, with the
# add-on's own access, so no browser is given automation configs (no new
# passthrough type) — it gets the entity ids only, no more than get_states shows.
#: How old an answer may be before it is read again: while the villa's system tells this add-on of every automation
#: changed or removed (CriticalDevicesJob), only a safety net; when it does not, the page's own 5 minutes.
CRITICAL_TTL_SECONDS = 300
CRITICAL_TOLD_TTL_SECONDS = 1800
#: One whole read, every automation included: under nginx's 60 s, so the last answer is given rather than a 504
CRITICAL_READ_SECONDS = 45
_critical_cache: dict = {"at": 0.0, "body": None}


#: Stands in for the input's value when the villa's system fills the blueprint in: where it lands is where each
#: automation holds its own.
CRITICAL_MARK = "@@critical-devices@@"


def _critical_blueprints(paths, want: str) -> list[str]:
    """The blueprints named `want`: a path's last part without .yaml, in any folder. Pure."""
    return sorted(p for p in paths if want and p.rsplit("/", 1)[-1].removesuffix(".yaml") == want)


def _critical_place(filled, place: tuple = ()) -> tuple | None:
    """The keys leading to CRITICAL_MARK in a filled-in blueprint (the first place it stands), or None. Pure."""
    if filled == CRITICAL_MARK:
        return place
    inside = filled.items() if isinstance(filled, dict) else enumerate(filled) if isinstance(filled, list) else ()
    return next((got for k, v in inside if (got := _critical_place(v, (*place, k))) is not None), None)


def _critical_at(config, place: tuple) -> set[str]:
    """The entity ids an automation's running config holds at `place`: one id or a list. Pure."""
    for key in place:
        config = config[key]
    ids = [config] if isinstance(config, str) else config if isinstance(config, list) else []
    return {i for i in ids if isinstance(i, str) and AGENT_ENTITY_RE.fullmatch(i)}


def _critical_needed(inputs) -> set[str]:
    """The inputs a blueprint gives no default (one may sit in a section): it is not filled in without them. Pure."""
    out: set[str] = set()
    for name, what in (inputs or {}).items():
        what = what or {}
        out |= _critical_needed(what["input"]) if "input" in what else set() if "default" in what else {name}
    return out


async def _critical_read(session: ClientSession) -> dict:
    """The villa's critical devices, read now from Home Assistant: whole, or it raises.

    ⚠️ AN AUTOMATION KEPT IN A PACKAGE FILE COUNTS TOO (2026-12-31: the list held a test's device only). The REST
    config route answers 404 for one, and `automation/config` answers for every automation, but filled in: neither its
    blueprint nor its inputs are named there. So Home Assistant is asked which automations each blueprint of that name
    runs, and to fill that blueprint in with a mark, which shows where the input's value stands in their configs.
    ⚠️ NOT WHILE IT STARTS: it then answers that it has no blueprint or no automation, as a villa with none would."""
    rule = AGENT_CONTRACT_TABLE.get("criticalDevices") or {}
    want, key = str(rule.get("blueprint") or ""), str(rule.get("input") or "")
    ents: set[str] = set()
    used: list[str] = []
    if want and key:
        async with _villa_signed_in(session) as ws:
            n = 0

            async def ask(kind: str, **what):
                nonlocal n
                n += 1
                await ws.send_json({"id": n, "type": kind, **what})
                answer = await ws.receive_json(timeout=20)
                if not answer.get("success"):             # no answer is not "watches nothing"
                    raise ConnectionError(f"{kind} refused")
                return answer["result"]

            if (state := (await ask("get_config")).get("state")) != "RUNNING":
                raise ConnectionError(f"the villa's system is not running yet ({state})")
            blueprints = await ask("blueprint/list", domain="automation")
            for path in _critical_blueprints(blueprints, want):
                eids = (await ask("search/related", item_type="automation_blueprint", item_id=path)).get("automation")
                if not eids:
                    continue
                needed = _critical_needed((blueprints[path].get("metadata") or {}).get("input"))
                filled = await ask("blueprint/substitute", domain="automation", path=path,
                                   input={**dict.fromkeys(needed, ""), key: CRITICAL_MARK})
                place = _critical_place(filled["substituted_config"])
                if place is None:
                    raise LookupError(f"{path} does not use {key} as it is given")
                for eid in eids:
                    config = (await ask("automation/config", entity_id=eid))["config"]
                    # one that could not be filled in comes as written, its inputs named
                    as_written = "use_blueprint" in (config or {})
                    try:
                        got = _critical_at(config, ("use_blueprint", "input", key) if as_written else place)
                    except (KeyError, IndexError, TypeError) as err:
                        raise LookupError(f"{eid}: its {key} could not be read") from err
                    if got:
                        ents |= got
                        used.append(eid)
    return {"entities": sorted(ents), "rules": sorted(used), "at": _now_iso()}


class CriticalDevicesJob:
    """The critical devices, read again as soon as an automation changes: the villa's system says so
    (`automation_reloaded`; one removed is only an entity gone), and once it has started (none is read before).

    ⚠️ A PAGE WAITED FOR THE WHOLE READ (audit, 2026-12-23: 3 to 5.7 s, every automation asked in turn, at about every
    other request of each open page). ONE read at a time, whoever asks; while the villa's system tells of changes
    (`told`) the last answer is given at once and an old one is read again behind it. When it does not, a page waits
    for a fresh read past CRITICAL_TTL_SECONDS, as before."""
    name = "critical devices"

    def __init__(self, app: web.Application):
        self.app = app
        self.told = False
        self.why: str | None = None           # why the last read failed: its answer is older than what changed since
        self.reading: asyncio.Task | None = None
        self.again = False                    # a change came while a read was under way: that read may have missed it

    async def wanted(self) -> list:
        return [{"type": "subscribe_events", "event_type": "automation_reloaded"},
                {"type": "subscribe_events", "event_type": "homeassistant_started"},
                {"type": "subscribe_events", "event_type": "entity_registry_updated"}]

    def linked(self, up: bool) -> None:
        """The villa's system took the subscriptions, or the connection went. Taken: read, as a change may have been
        missed since the last connection."""
        self.told = up
        if up:
            self.changed()

    async def on_event(self, event) -> None:
        event = event if isinstance(event, dict) else {}
        if event.get("event_type") == "entity_registry_updated":
            data = event.get("data") if isinstance(event.get("data"), dict) else {}
            if data.get("action") != "remove" or not str(data.get("entity_id") or "").startswith("automation."):
                return
        self.changed()

    def changed(self) -> None:
        self.again = self.reading is not None
        self.read()

    def read(self) -> asyncio.Task:
        """The read under way, or a new one. It never raises: it returns why it failed, or None."""
        if self.reading is None:
            self.reading = asyncio.create_task(self._read())
        return self.reading

    async def _read(self) -> str | None:
        try:
            while True:
                self.again = False
                self.why = await _critical_refresh(self.app["session"])
                if not self.again:
                    return self.why
        finally:
            self.reading = None

    def stop(self) -> None:
        if self.reading is not None:
            self.reading.cancel()


async def _critical_refresh(session: ClientSession) -> str | None:
    """Read the list now into the cache; why it could not be, or None. The last answer stays on a failure."""
    at = time.monotonic()
    try:
        async with asyncio.timeout(CRITICAL_READ_SECONDS):
            body = await _critical_read(session)
    except Exception as err:  # noqa: BLE001 — Home Assistant unreachable: say so, keep the last answer
        return f"could not read the villa's rules: {type(err).__name__}: {err}"
    _critical_cache.update(at=at, body=body)
    return None


async def critical_devices_handler(request: web.Request) -> web.Response:
    """GET /critical-devices: {entities, rules, at} (+ error when the read failed:
    the last good answer, else an empty list — never a 500)."""
    job = request.app.get("critical")
    body = _critical_cache["body"]
    age = time.monotonic() - _critical_cache["at"]
    told = job is not None and job.told
    if body is None or (not told and age >= CRITICAL_TTL_SECONDS):
        # shielded: a page that leaves must not stop the read the others wait for
        why = await (asyncio.shield(job.read()) if job is not None else _critical_refresh(request.app["session"]))
        body = _critical_cache["body"] or {"entities": [], "rules": [], "at": None}
        if why:
            body = {**body, "error": why}
    elif told and (job.why or age >= CRITICAL_TOLD_TTL_SECONDS):
        if job.why:
            body = {**body, "error": job.why}
        job.read()
    return web.json_response(body, headers={"Cache-Control": "no-store"})


# ── The rooms the Kiosk shows (the villa model's fallback) ───────────────────
# "Which room is this device in" is the Kiosk's rule (EntityMap.ts
# resolveEntityRoom): Home Assistant's area, else the drawn room the device's
# 3D anchor sits in. The second half exists only in a browser with the scene
# loaded, so an owner's or facility manager's device SHARES its resolved rooms
# here (RoomShare.tsx) and the villa model uses them for a device Home Assistant
# has no area for — the add-on is told the Kiosk's answer, never re-derives it.
KIOSK_ROOMS = JsonStore("kiosk-rooms.json", {"rooms": {}}, 1_000_000)


def _kiosk_rooms_merge(request: web.Request, stored, value):
    """Keep `rooms` — and each device's `names` and `categories` as the Kiosk shows them (agentView.deviceViews) —
    stamped with when and by whom they were shared."""
    value = value if isinstance(value, dict) else {}
    return {"rooms": value.get("rooms"), "names": value.get("names") or {}, "categories": value.get("categories") or {},
            "at": _now_iso(), "by": _role_for(request)}


def _kiosk_rooms_guard(request: web.Request, body, old, new):
    for key, what in (("rooms", "room names"), ("names", "device names"), ("categories", "categories")):
        m = new.get(key)
        if not isinstance(m, dict) or len(m) > 10_000 or not all(
                isinstance(k, str) and AGENT_ENTITY_RE.fullmatch(k)
                and isinstance(v, str) and 0 < len(v) <= 100 for k, v in m.items()):
            return web.json_response(
                {"error": f"{key} must map entity ids to {what} (at most 100 characters)"}, status=400)
    return None


kiosk_rooms_put_handler = _store_put_handler(
    KIOSK_ROOMS, "data", merge=_kiosk_rooms_merge, guard=_kiosk_rooms_guard)


# ── How full each record is (owner, 2026-12-16 retro item 1) ────────────────
# The Facility record hit its byte cap unseen: nothing outside this process could read a store's size. Each record a
# person cares about, its size now against its cap, is answered to the Readiness page (GET /record-sizes) and set on
# one sensor of the villa's system, RECORDS_SENSOR, so the owner reads the same numbers there with no one's help.
#: The records, each with its name in plain words: ONE table, read by the door and the sensor alike.
RECORDS = (
    (FM_DATA, "The Facility record"),
    (DEVICE_CONFIG, "The villa's settings"),
    (KIOSK_ROOMS, "The shared rooms"),
    (ANNOUNCEMENTS, "Announcements"),
    (MESSAGES, "VESTA's messages"),
    (TURNS, "The conversations with VESTA"),
)
#: The add-on's own slug (villa-kiosk/config.yaml `slug`). A test copy of it is published under a longer one (CI:
#: villa_kiosk_dev2), and both may run on one villa.
ADDON_SLUG = "villa_kiosk"


def _records_sensor_for(hostname: str) -> tuple[str, str]:
    """(entity id, friendly name) of THIS copy's records sensor, from the host name the Supervisor gives it
    (<repository>-<slug>, "_" written "-"). ⚠️ ONE SENSOR PER COPY (owner, 2026-12-18: "I don't understand why it's
    growing?"): the add-on and its test copy both set sensor.vesta_ui_records, so it showed whichever set it last (one
    evening the test copy's 38 KB record, that night the add-on's 1 MB). The add-on keeps sensor.vesta_ui_records; a copy
    adds what its slug adds to the add-on's ("…-villa-kiosk-dev2": sensor.vesta_ui_records_dev2, "VESTA UI records
    (dev2)"). No host name, or one that is not an add-on's: the add-on's own. Pure."""
    name = re.sub(r"[^a-z0-9]+", "_", (hostname or "").lower()).strip("_")
    at = name.find(ADDON_SLUG)
    extra = name[at + len(ADDON_SLUG):].strip("_") if at >= 0 else ""
    return (f"sensor.vesta_ui_records_{extra}", f"VESTA UI records ({extra.replace('_', ' ')})") if extra else (
        "sensor.vesta_ui_records", "VESTA UI records")


RECORDS_SENSOR, RECORDS_SENSOR_NAME = _records_sensor_for(os.environ.get("HOSTNAME", ""))
#: The sensor is set at start, then at most once in this many seconds: when a record was written meanwhile, or again
#: this soon after a set that failed.
RECORDS_SENSOR_EVERY_S = 60.0
#: ...and again every this many seconds with no save: a sensor set through the states API is gone after the villa's
#: system restarts, until it is set again.
RECORDS_SENSOR_REFRESH_S = 15 * 60.0


def _record_sizes() -> list[dict]:
    """Each record's size on disk now (0 before its first write) against its cap, and its percent: whole, floored
    (99.99% is 99, never "100" while it still saves), the ONE reading the page and the sensor both show. `rolls`: the
    oldest go past its ring, so it never refuses for being full. Blocking (a stat per file)."""
    out = []
    for store, name in RECORDS:
        try:
            size = os.path.getsize(store.path)
        except OSError:
            size = 0
        out.append({"name": name, "bytes": size, "limit": store.max_bytes, "percent": size * 100 // store.max_bytes,
                    "rolls": store.rolls})
    return out


def _records_sensor_state(records: list[dict]) -> dict:
    """RECORDS_SENSOR's state: the fullest record's percent (of those that refuse when full), each record beside it.
    Pure."""
    return {"state": max((r["percent"] for r in records if not r["rolls"]), default=0), "attributes": {
        "friendly_name": RECORDS_SENSOR_NAME, "icon": "mdi:database", "unit_of_measurement": "%",
        "records": [{"name": r["name"], "bytes": r["bytes"], "limit": r["limit"], "percent": r["percent"],
                     "drops_oldest": r["rolls"]} for r in records]}}


async def record_sizes_handler(request: web.Request) -> web.Response:
    """`{"records": [{name, bytes, limit, percent, rolls}]}`: the Readiness page's "VESTA's records have room"."""
    return web.json_response({"records": await asyncio.to_thread(_record_sizes)}, headers={"Cache-Control": "no-store"})


async def _records_sensor_loop(app: web.Application) -> None:
    """Set RECORDS_SENSOR at start, then once a record was written, at most once per RECORDS_SENSOR_EVERY_S (a burst
    of saves is one update); a set that failed is tried again after RECORDS_SENSOR_EVERY_S, and it is set again every
    RECORDS_SENSOR_REFRESH_S anyway. ⚠️ NEVER ENDS ON AN ERROR: one is logged and the next round comes."""
    written = asyncio.Event()
    watched = {id(store) for store, _ in RECORDS}

    def watch(store: JsonStore) -> None:
        if id(store) in watched:
            written.set()
    _STORE_WATCHERS.add(watch)
    try:
        while True:
            written.clear()
            try:
                done = await _set_villa_sensor(app, RECORDS_SENSOR,
                                               _records_sensor_state(await asyncio.to_thread(_record_sizes)))
            except Exception as err:  # noqa: BLE001
                print(f"[supervisor-proxy] {RECORDS_SENSOR}: not set ({type(err).__name__}: {err})", flush=True)
                done = False
            await asyncio.sleep(RECORDS_SENSOR_EVERY_S)
            if done:
                try:
                    await asyncio.wait_for(written.wait(), _until_round(RECORDS_SENSOR_REFRESH_S))
                except asyncio.TimeoutError:
                    pass
    finally:
        _STORE_WATCHERS.discard(watch)


# ── Info and the villa model (PLAN A4) ───────────────────────────────────────

async def _learn_own_version(session: ClientSession) -> None:
    global _own_version
    try:
        async with session.get(f"http://{SUPERVISOR}/addons/self/info", headers=AUTH,
                               timeout=ClientTimeout(total=10)) as resp:
            if resp.status == 200:
                _own_version = str(((await resp.json()).get("data") or {}).get("version") or "unknown")
    except Exception as err:  # noqa: BLE001 — best-effort, never blocks start-up
        print(f"[supervisor-proxy] own version unknown: {err}", flush=True)


# ── The address people reach VESTA UI at (owner, 2026-12-07) ─────────────────
# A Telegram message's "#288-P1" opens VESTA UI on that card (`<origin>/?issue=288`),
# and the Agent knows only the add-on's inside address. The address a person's
# browser used through Cloudflare is learnt here, from the Owner profile's own signed-in
# requests, and kept across restarts: no setting for the owner to fill in.
PUBLIC_ORIGIN = JsonStore("public-origin.json", {}, 2_000)
_public_origin_known: str | None = None          # what is stored, read once: a write only when it changes
_HOST_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+(?::\d{1,5})?$")


def _public_origin_of(headers) -> str | None:
    """The origin a request came to us at, when it came through Cloudflare (its
    `Cf-Ray` or `Cf-Connecting-Ip`): the scheme X-Forwarded-Proto says (http or
    https), the host X-Forwarded-Host, else Host. None for anything else: Home
    Assistant's Ingress (its own address, behind HA's login), a request without
    Cloudflare's marks, a bare IP address or a name with no dot (the LAN). Pure."""
    if headers.get("X-VK-Ingress") == "1":
        return None
    if not (headers.get("Cf-Ray") or headers.get("Cf-Connecting-Ip")):
        return None
    scheme = (headers.get("X-Forwarded-Proto") or "").split(",")[0].strip().lower()
    if scheme not in ("http", "https"):
        return None
    host = (headers.get("X-Forwarded-Host") or headers.get("Host") or "").split(",")[0].strip().lower()
    if not _HOST_RE.match(host):
        return None
    name, _, port = host.partition(":")
    if re.fullmatch(r"[0-9.]+", name):
        return None
    if (scheme, port) in (("https", "443"), ("http", "80")):
        host = name
    return f"{scheme}://{host}"


@web.middleware
async def _note_public_origin(request: web.Request, handler):
    """Every request the Owner profile's browser makes through Cloudflare says the
    address it reached us at: the latest is kept (PUBLIC_ORIGIN). ⚠️ THE OWNER'S
    SESSION ONLY (the profile that administers): the headers are the caller's own
    words, and this address goes into the links VESTA sends on Telegram, so a
    Guest or a Facility Manager session, which could name any site there, names
    none. The villa's sidebar never names one either (_public_origin_of)."""
    response = await handler(request)
    global _public_origin_known
    origin = _public_origin_of(request.headers)
    role = _session_role(request.cookies.get(SESSION_COOKIE)) if origin and response.status < 400 else None
    if role is not None and _may(role, "administer"):
        if _public_origin_known is None:
            _public_origin_known = str((PUBLIC_ORIGIN.read() or {}).get("origin") or "")
        if origin != _public_origin_known:
            await PUBLIC_ORIGIN.replace({"origin": origin, "at": time.time()})
            _public_origin_known = origin
    return response


async def agent_public_origin_handler(request: web.Request) -> web.Response:
    """The address people reach VESTA UI at, as the Owner profile's browser last said it
    through Cloudflare (`_note_public_origin`); null until one has."""
    stored = PUBLIC_ORIGIN.read() or {}
    origin = stored.get("origin") if isinstance(stored, dict) else None
    return web.json_response({"origin": origin if isinstance(origin, str) and origin else None})


async def agent_info_handler(request: web.Request) -> web.Response:
    """The compatibility check: contract version, Kiosk version, capabilities."""
    return web.json_response({
        "contract": AGENT_CONTRACT,
        "version": _own_version,
        "capabilities": sorted(ROLE_CAPABILITIES[AGENT]),
        # the fault step kinds this Kiosk shows (agent-contract.json ticketUpdate): the agent writes a newer one only
        # when it is listed here ("noted", 2.496.356)
        "step_kinds": list((AGENT_CONTRACT_TABLE.get("ticketUpdate") or {}).get("kinds") or []),
        # the fault fields this Kiosk reads (agent-contract.json ticket.fields): the agent writes a newer one ("titlePattern",
        # 2.496.382) only when it is listed here — an older Kiosk would show "{since}" as it is
        "ticket_fields": sorted(((AGENT_CONTRACT_TABLE.get("ticket") or {}).get("fields") or {}).keys()),
        # how this Kiosk reads a fault being read again (agent-contract.json ticket.checks): the agent writes "day"
        # (2.496.429: night-check faults read again during the day) only when it is listed here — an older Kiosk would
        # show such a fault with no Next check time
        "ticket_checks": list((AGENT_CONTRACT_TABLE.get("ticket") or {}).get("checks") or []),
        "offline_after_minutes": _agent_offline_minutes(),
    }, headers={"Cache-Control": "no-store"})


_VILLA_AREAS_CACHE: dict = {"key": None, "at": 0.0, "value": None}
VILLA_AREAS_TTL = 60


async def _ha_areas(session: ClientSession, ids: list) -> dict | None:
    """{entity_id: [area, floor, friendly_name]} from Home Assistant, or None.

    ⚠️ HOME ASSISTANT'S AREA IS THE KIOSK'S OWN FIRST ANSWER to "which room is
    this device in" (EntityMap.ts resolveEntityRoom); its fallback — which drawn
    room the device's 3D anchor sits in — exists only inside the browser's
    scene, so it is not repeated here. One template render for every id:
    `area_name()` follows an entity to its device's area, as the Kiosk does.

    The ids are embedded in the template, so every one has passed
    AGENT_ENTITY_RE: a template is code Home Assistant runs."""
    if not ids:
        return {}
    key = hashlib.sha256("\n".join(ids).encode()).hexdigest()
    cache = _VILLA_AREAS_CACHE
    if cache["key"] == key and time.monotonic() - cache["at"] < VILLA_AREAS_TTL:
        return cache["value"]
    template = ("{% set ns = namespace(o={}) %}{% for e in " + json.dumps(ids) + " %}"
                "{% set a = area_name(e) %}"
                "{% set ns.o = dict(ns.o, **{e: [a, floor_name(e) if a else none, "
                "state_attr(e, 'friendly_name')]}) %}{% endfor %}{{ ns.o | tojson }}")
    try:
        async with session.post(f"http://{SUPERVISOR}/core/api/template", headers=AUTH,
                                json={"template": template},
                                timeout=ClientTimeout(total=20)) as resp:
            if resp.status != 200:
                return None
            value = json.loads(await resp.text())
    except Exception:  # noqa: BLE001 — the model is still useful without rooms
        return None
    if not isinstance(value, dict):
        return None
    cache.update(key=key, at=time.monotonic(), value=value)
    return value


async def agent_villa_model_handler(request: web.Request) -> web.Response:
    """Rooms, devices, entity ids, names and the room of each device, as this
    Kiosk models the villa — read-only, derived from the shared device
    configuration, the floor plan's room file and Home Assistant's areas."""
    cfg = DEVICE_CONFIG.read()
    cfg = cfg if isinstance(cfg, dict) else {}
    entity_map = cfg.get("entityMap") if isinstance(cfg.get("entityMap"), dict) else {}
    mesh = cfg.get("meshBindings") if isinstance(cfg.get("meshBindings"), dict) else {}
    groups = [g for g in cfg.get("deviceGroups") or [] if isinstance(g, dict)]
    dismissed = {str(e) for e in cfg.get("dismissedEntityIds") or []}
    group_of = {}
    for g in groups:
        for eid in [g.get("primaryEntityId"), *(g.get("memberEntityIds") or [])]:
            if isinstance(eid, str):
                group_of.setdefault(eid, str(g.get("id", "")))
    ids = sorted({e for e in (*entity_map, *mesh.values(), *group_of)
                  if isinstance(e, str) and AGENT_ENTITY_RE.fullmatch(e) and e not in dismissed})
    areas = await _ha_areas(request.app["session"], ids)
    shared = KIOSK_ROOMS.read()
    told = lambda key: shared.get(key) if isinstance(shared, dict) and isinstance(shared.get(key), dict) else {}  # noqa: E731
    kiosk_rooms = told("rooms")
    # each device's name and category as the Kiosk shows them (agentView.deviceViews, shared beside the rooms):
    # this module never re-derives the Kiosk's label or category rule (architecture review scan 3, 2026-10-19)
    kiosk_names, kiosk_categories = told("names"), told("categories")
    devices = []
    for eid in ids:
        mapping = entity_map.get(eid) if isinstance(entity_map.get(eid), dict) else {}
        area, floor, friendly = (areas or {}).get(eid) or [None, None, None]
        fallback = kiosk_rooms.get(eid) if not area and isinstance(kiosk_rooms.get(eid), str) else None
        devices.append({
            "entity_id": eid,
            "name": kiosk_names.get(eid) or mapping.get("label") or friendly or eid,
            "type": mapping.get("type") or eid.partition(".")[0],
            "category": kiosk_categories.get(eid) or mapping.get("category"),
            "disabled": bool(mapping.get("disabled")),
            "group_id": group_of.get(eid),
            "room": area or fallback or None,
            "floor": floor or None,
            # ha_area: Home Assistant's own area. kiosk: the drawn room the
            # Kiosk places it in (shared by an owner/ops device). None: neither.
            "room_source": "ha_area" if area else ("kiosk" if fallback else None),
        })
    rooms = []
    model = _effective_paths().get("model_path")
    if model:
        sidecar = _read_json_store(os.path.join(_data(WWW_NAME), _rooms_rel(model)), {})
        for r in (sidecar.get("rooms") or []) if isinstance(sidecar, dict) else []:
            if isinstance(r, dict) and isinstance(r.get("name"), str) and r["name"]:
                rooms.append({"name": r["name"], "floor": r.get("floor", 1), "source": "floor_plan"})
    for p in cfg.get("teleportPoints") or []:
        if isinstance(p, dict) and isinstance(p.get("name"), str) and not p.get("fitted"):
            rooms.append({"name": p["name"], "floor": p.get("floor", 1), "source": "added"})
    return web.json_response({
        "rooms": rooms,
        "devices": devices,
        "groups": [{"id": g.get("id"), "primary_entity_id": g.get("primaryEntityId"),
                    "member_entity_ids": g.get("memberEntityIds") or [],
                    "label": g.get("label")} for g in groups],
        "ha_areas": areas is not None,
    }, headers={"Cache-Control": "no-store"})


def _routes() -> tuple:
    """Every route this process serves: (method, path, door, handler), each
    route's door named once here (Door) and checked by _behind before its
    handler runs. ⚠️ ONE TABLE, ONE CHECK (architecture review, owner approved
    2026-11-20): the gate used to be called by hand at the top of some thirty
    handlers and two store factories, so a new handler that forgot it was an
    open endpoint with every other check green."""
    owner_or_fm = "Only the owner and facility-manager profiles may view evidence."
    return (
        # Public on purpose: the image's health check carries no session and the
        # answer says nothing; the profile screen lists the roles and asks "is
        # there a session" before anyone signs in; the sign-in itself
        # (rate-limited); clearing the caller's own cookie; and nginx's probe
        # for /model/, whose answer IS the model door's verdict (200 or 401).
        ("GET", "/healthz", PUBLIC, healthz_handler),
        ("GET", "/auth/roles", PUBLIC, auth_roles_handler),
        ("GET", "/auth/session", PUBLIC, auth_session_handler),
        ("POST", "/auth/verify", PUBLIC, auth_verify_handler),
        ("POST", "/auth/logout", PUBLIC, auth_logout_handler),
        ("GET", "/auth/check", PUBLIC, auth_check_handler),
        ("GET", "/addon-config", MODEL_DOOR, addon_config_handler),
        # manageModel is owner-only: a guest or ops session could otherwise
        # overwrite the villa model every kiosk loads.
        ("POST", "/model-upload", _profiles("manageModel", "Only the owner profile may upload a model."),
         model_upload_handler),
        # the villa pictures are made where the model is managed, and read by everyone through /model/views/
        ("POST", "/model-views", _profiles("manageModel", "Only a profile that may manage the model may store its pictures."),
         model_views_handler),
        # a guest still reads the device config, to see the right badges and rooms at all
        ("GET", "/device-config", SIGNED_IN, device_config_get_handler),
        ("PUT", "/device-config", _store_editors("editConfig", "device configuration"), device_config_put_handler),
        ("GET", "/fm-data", SIGNED_IN, fm_data_get_handler),
        ("PUT", "/fm-data", _store_editors("reportFault", "facility manager data"), fm_data_put_handler),
        ("POST", "/fm-evidence", _profiles("reportFault", "You do not have permission to add evidence."),
         fm_evidence_post_handler),
        ("GET", "/fm-evidence/{id}", _profiles("manageFacility", owner_or_fm), fm_evidence_get_handler),
        ("GET", "/fm-document/{id}", _profiles("manageFacility", owner_or_fm), fm_document_get_handler),
        ("POST", "/telemetry", SIGNED_IN, telemetry_post_handler),
        ("GET", "/telemetry", _profiles("administer", "Only the owner profile may read telemetry."),
         telemetry_get_handler),
        ("POST", "/auth/elevate", SIGNED_IN, auth_elevate_handler),
        ("POST", "/auth/logout-all", _profiles("administer", "Only the owner profile may sign every device out."),
         auth_logout_all_handler),
        ("GET", "/core/websocket", SIGNED_IN, ws_handler),
        ("*", "/core/api/{path:.*}", SIGNED_IN, rest_handler),
        # The Kiosk's side of the VESTA Agent (owner and facility manager).
        ("GET", "/critical-devices", SIGNED_IN, critical_devices_handler),
        ("GET", "/agent-status", _profiles("viewAgent"), agent_status_handler),
        ("PUT", "/kiosk-rooms", _store_editors("viewAgent", "the shared rooms"), kiosk_rooms_put_handler),
        # how full each record is, on the Readiness page (a Facility tab: the profiles that manage the facility)
        ("GET", "/record-sizes", _profiles("manageFacility", "Only the owner and facility-manager profiles see the records' sizes."),
         record_sizes_handler),
        # The villa's announcements, kept by this process (every profile).
        ("GET", "/announcements", SIGNED_IN, announcements_handler),
        ("GET", "/announcement-photo/{id}", SIGNED_IN, announcement_photo_handler),
        # A camera's red marks with a picture (agent-contract.json cameraMarks): a profile shown cameras.
        ("GET", "/camera-marks", _profiles("viewCameras", "This profile is not shown cameras."), camera_marks_handler),
        ("GET", "/camera-mark/{camera}/{name}", _profiles("viewCameras", "This profile is not shown cameras."),
         camera_mark_handler),
        ("GET", "/vesta-messages", SIGNED_IN, vesta_messages_handler),
        ("POST", "/announcement-press", SIGNED_IN, announcement_press_handler),
        ("POST", "/visit-press", _profiles(str(VISIT_PRESS.get("capability") or "administer"),
                                           "Only the owner or the facility manager answers an alert."),
         visit_press_handler),
        ("POST", "/message-erase", SIGNED_IN, message_erase_handler),
        # Talking to VESTA (every profile, each its own conversation).
        ("POST", "/vesta-ask", SIGNED_IN, vesta_ask_handler),
        ("GET", "/vesta-conversation", SIGNED_IN, vesta_conversation_handler),
        ("GET", "/vesta-speech/{name}", SIGNED_IN, vesta_speech_handler),
        ("POST", "/vesta-press", SIGNED_IN, vesta_press_handler),
        # The VESTA Agent interface v1 (bearer token; 404 while the Agent is not connected).
        ("GET", "/agent/v1/info", _agent_door("agentRead"), agent_info_handler),
        ("GET", "/agent/v1/villa-model", _agent_door("agentRead"), agent_villa_model_handler),
        ("GET", "/agent/v1/fm-data", _agent_door("agentRead", "You do not have permission to read the Facility records."),
         agent_fm_get_handler),
        ("PUT", "/agent/v1/fm-data", _agent_door("agentWrite", "You do not have permission to edit the Facility records."),
         agent_fm_put_handler),
        ("POST", "/agent/v1/fm-evidence", _agent_door("agentWrite"), agent_fm_evidence_handler),
        ("POST", "/agent/v1/fm-document", _agent_door("agentWrite"), agent_fm_document_handler),
        ("POST", "/agent/v1/vesta-message", _agent_door("agentWrite"), agent_vesta_message_handler),
        ("GET", "/agent/v1/inbox", _agent_door("agentRead"), agent_inbox_handler),
        ("GET", "/agent/v1/voice/{name}", _agent_door("agentRead"), agent_voice_handler),
        ("POST", "/agent/v1/conversation-turn", _agent_door("agentWrite"), agent_conversation_turn_handler),
        ("POST", "/agent/v1/speech", _agent_door("agentWrite"), agent_speech_handler),
        ("POST", "/agent/v1/heartbeat", _agent_door("agentPresence"), agent_heartbeat_handler),
        # where a person's link to a card points (the Agent's Telegram "#288-P1" link)
        ("GET", "/agent/public-origin", _agent_door("agentRead"), agent_public_origin_handler),
    )


#: aiohttp's body cap: above every nginx door a JSON body comes through (nginx.conf client_max_body_size, the largest
#: 9m at /device-config), so nginx's cap and then the store's own answer first — tests/proxy-rules.py checks the order
JSON_BODY_MAX_BYTES = 10 * 1024 * 1024


def build_app(data_dir: str | None = None) -> web.Application:
    """The application with every route — what main() serves.

    Split out so tests/agent-interface.py drives THIS route table over real
    HTTP rather than a copy of it: a handler that exists but is not routed, or
    is routed to the wrong path, is exactly what a copy would not show.

    `data_dir` moves everything this process persists — options, sessions,
    every store, evidence, the model — to another directory (see DATA_DIR).
    main() passes nothing: the Supervisor's /data."""
    global DATA_DIR, _session_secret_cache, _EPOCH_CACHE, _public_origin_known
    if data_dir is not None:
        DATA_DIR = data_dir
        # Both caches describe files in the OLD directory.
        _session_secret_cache = None
        _EPOCH_CACHE = None
        _public_origin_known = None
    # ⚠️ A HIDDEN 1 MiB CAP UNDER EVERY STORE'S OWN (owner, 2026-12-16): aiohttp refuses any body over 1 MiB with 413
    # unless told otherwise, so the Facility record (its cap 4 MB, FM_DATA_MAX_BYTES) stopped saving at 1.05 MB —
    # every fault and alert stuck, "payload too large" four times below its limit. JSON_BODY_MAX_BYTES now sits above
    # nginx's largest door, so nginx's cap and then each store's own answer first (tests/proxy-rules.py checks it).
    app = web.Application(middlewares=[_note_public_origin], client_max_size=JSON_BODY_MAX_BYTES)

    async def on_start(a: web.Application) -> None:
        a["session"] = ClientSession(timeout=ClientTimeout(total=None))
        os.makedirs(_data(WWW_NAME), exist_ok=True)
        _session_secret()  # create the signing key on first boot
        await _cleanup_stale_options(a["session"])
        await _remove_model_if_asked(a["session"])
        if (gone := _remove_retired_data()):
            print(f"[supervisor-proxy] removed retired file(s): {gone}", flush=True)
        if await DEVICE_CONFIG.settle():
            print("[supervisor-proxy] the villa's settings were written in today's shape (older keys read and dropped)",
                  flush=True)
        await _learn_own_version(a["session"])
        a["critical"] = CriticalDevicesJob(a)
        a["light_scenes"] = asyncio.create_task(_learn_light_scenes(a["session"]))
        a["announcements"] = asyncio.create_task(VillaLink(
            lambda: a["session"], [AnnouncementJob(a), CameraMarksJob(a), a["critical"]]).run())
        a["records_sensor"] = asyncio.create_task(_records_sensor_loop(a))
        if (warning := _agent_config_warning()) is not None:
            print(f"[supervisor-proxy] {warning}", flush=True)

    async def on_cleanup(a: web.Application) -> None:
        a["light_scenes"].cancel()
        a["announcements"].cancel()
        a["critical"].stop()
        a["records_sensor"].cancel()
        await TELEMETRY_RING.close()
        await a["session"].close()

    app.on_startup.append(on_start)
    app.on_cleanup.append(on_cleanup)
    for method, path, door, handler in _routes():
        if method == "GET":
            app.router.add_get(path, _behind(door, handler))      # HEAD too, as aiohttp adds it
        else:
            app.router.add_route(method, path, _behind(door, handler))
    return app


def main() -> None:
    app = build_app()
    # aiohttp's own shutdown_timeout defaults to 60s: on SIGTERM it waits that
    # long for in-flight connections to finish naturally before exiting. The
    # kiosk keeps a long-lived proxied websocket open continuously (see
    # ws_handler) that will never close on its own during a stop, and neither
    # Supervisor's outer stop timeout nor s6-overlay's own per-service grace
    # period before it escalates to SIGKILL are anywhere near 60s — so
    # something up that chain was sending SIGKILL (exit 137, seen in the
    # field) long before aiohttp's own graceful window ever elapsed.
    # `init: false` in config.yaml means s6-overlay owns PID 1 and forwards
    # SIGTERM straight to this process (the run script already `exec`s into
    # it, so there's no shell in the way either) — the slow shutdown was
    # entirely aiohttp's own default, not a signal-delivery problem. A short
    # timeout here — comfortably under both of those outer grace periods —
    # lets aiohttp actually exit promptly: the open websocket/streaming
    # handlers get cancelled (CancelledError propagates cleanly through
    # their async for/with blocks, closing the upstream connection) instead
    # of waited-out.
    web.run_app(app, host="127.0.0.1", port=8100, print=None, shutdown_timeout=3.0)


if __name__ == "__main__":
    main()
