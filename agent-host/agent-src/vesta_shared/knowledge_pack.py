"""Knowledge pack: what the villa is, generated, never hand-written.

Input: the Home Assistant registry (or a states dump with areas), the helpers,
and optionally the BOM rows. Output: a JSON document the skills read.

The central idea (plan v2.1, sections 5.5 and 5.6): the skills carry rules
per FAMILY OF MEASUREMENT, and the pack tells them which entities belong to
which family. Adding a clamp on a bedroom AC or a pulse water meter changes
the pack, not a SKILL.md.

Families
  power        W, device_class power, state_class measurement
  energy       kWh, device_class energy, total_increasing
  runtime      switch/fan/light with a power sibling or an expected_runtime schedule
  battery      device_class battery (%) or a battery voltage sensor
  level        temperature, humidity, pressure, water level, flow, rain
  water        m3 / L, device_class water (ready, activates when a sensor appears)
  generation   energy or power whose asset name says solar, pv, inverter, battery_soc
  security     lock, moisture, smoke, opening, motion, occupancy, siren, camera
  network      device_tracker, connectivity, access points, NVR
  system       todo lists, helpers, agent internals (not monitored)

An "asset" is the physical thing behind several entities: sensor.example_pump_power,
sensor.example_pump_energy and counter.example_pump_runtime_hours all point to the
asset "example_pump". The asset slug is what the parameter helpers use
(input_number.example_pump_rated_power_w).
"""

from __future__ import annotations

import json
import re
import unicodedata
from collections import defaultdict
from dataclasses import dataclass, field, fields, asdict
from typing import Any

from . import asset_links
from .choice_files import BY_KIND, CHOICES
from .asset_kinds import KINDS
from .limits import limit

SUFFIXES = [
    "_power_factor", "_apparent_power", "_reactive_power", "_energy_returned", "_energy_consumed",
    "_cycling_count_1h", "_runtime_hours", "_expected_runtime", "_last_confirmed_run", "_power_baseline",
    "_battery_voltage", "_battery_type", "_battery_level", "_battery_state", "_battery",
    "_power", "_energy", "_current", "_voltage", "_frequency", "_temperature", "_humidity",
    "_moisture", "_smoke", "_opening", "_occupancy", "_motion", "_rx", "_tx", "_rain_rate",
]

GENERATION_WORDS = ("solar", "_pv", "pv_", "inverter", "battery_soc", "state_of_charge", "grid_export", "export")
# ⚠️ BY INTEGRATION, NEVER BY ONE VILLA'S NAMES (architecture review, 2026-10-07): a prefix list here named one
# villa's phones and one person by name — against the repository's first rule, and
# useless anywhere else. A person's phone or tablet is whatever Home Assistant's mobile app integration created;
# network gear is whatever a router or access-point integration created.
PERSONAL_PLATFORMS = ("mobile_app",)
NETWORK_PLATFORMS = ("unifi", "fritz", "tplink_omada", "netgear", "asuswrt", "openwrt", "luci", "ubus", "mikrotik",
                     "keenetic_ndms2", "nmap_tracker")


def fold(text: str | None) -> str:
    """A name as a person types it: no case, no accents, `_` as a space ("Cuisine_é" == "cuisine e")."""
    t = unicodedata.normalize("NFKD", text or "")
    t = "".join(c for c in t if not unicodedata.combining(c)).casefold().replace("_", " ")
    return " ".join(t.split())


def asset_slug(entity_id: str) -> str:
    obj = entity_id.split(".", 1)[1]
    for s in SUFFIXES:
        if obj.endswith(s):
            return obj[: -len(s)]
    return obj


# ⚠️ "vmc" IS A FAN (owner, 2026-10-29): a ventilation unit (VMC, its French name) was on the lighting words, so a wall
# switch for a light and a VMC was never checked as the fan it drives. A device's own parts now speak first (parts_of).
MOTOR_WORDS = ("pump", "compressor", "fan", "hvac", "aircon", "air_con", "_ac_", "ac_", "motor", "jet", "blower", "chiller",
               "vmc")
LIGHT_WORDS = ("light", "led", "lamp", "lighting", "spot")
#: What a device's own parts are in the villa's system (its entities' domains, a switch "shown as" a light or a fan
#: included: the villa's system makes it that entity): a fan or a climate unit is a motor, a light is lighting.
PART_DOMAINS = {"fan": "motor", "climate": "motor", "light": "light"}
METER_WORDS = ("main_power", "phase_", "_mean", "total", "grid", "meter", "consumption")


def _field(a, name: str):
    """One field of an asset, built (Asset) or read back from the pack (its dict)."""
    return a.get(name) if isinstance(a, dict) else getattr(a, name, None)


def kind_and_why(a) -> tuple[str, str]:
    """(what the asset is, where that came from: "name", "link" or "system"): a meter's name first, then its links (a
    schedule, a runtime counter or a normal power mark a motor: "link"), then what the villa's system says its parts are
    (parts_of: a fan part a motor, light parts only lighting: "system"), then its name. motor: pumps, fans, compressors
    (physics rules apply). lighting: light circuits (ROI only). meter: the main meter, its phases, template aggregates
    (ROI only). appliance: anything else.
    ⚠️ ONE REASONING, ITS SOURCE WITH IT (architecture review 20, card 4): the source was a second function repeating
    these rules, and the page said "Found by name" of a device a linked schedule had made a motor."""
    text = f"{_field(a, 'slug')} {_field(a, 'name')}".lower()
    if any(w in text for w in METER_WORDS):
        return "meter", "name"
    if _field(a, "schedule") or _field(a, "counter") or _field(a, "baseline_helper"):
        return "motor", "link"
    parts = _field(a, "parts") or {}
    if parts.get("motor"):
        return "motor", "system"
    if parts.get("light"):
        return "lighting", "system"
    if any(w in text for w in MOTOR_WORDS):
        return "motor", "name"
    if any(w in text for w in LIGHT_WORDS):
        return "lighting", "name"
    return "appliance", "name"


def guessed_kind(a) -> str:
    """What the asset is, guessed (kind_and_why)."""
    return kind_and_why(a)[0]


def parts_of(entity_ids, devices: dict[str, str], visible: list[dict], power_on_device: dict[str, int]) -> dict:
    """{"motor": [...], "light": [...]}: the parts the villa's system has on the ONE device the asset's readings belong
    to. ⚠️ A WALL SWITCH WITH TWO GANGS (owner, 2026-10-29: "one gang controls the light, the other one the fan"): one
    power reading, a light and a fan on the same device. ⚠️ ONLY WITH ONE POWER READING ON IT: a two-channel module
    measures each channel apart, and which part each reading measures is not known — its parts are not read then."""
    devs = {devices[e] for e in entity_ids if e in devices}
    if len(devs) != 1:
        return {}
    dev = next(iter(devs))
    if power_on_device.get(dev, 0) > 1:
        return {}
    out: dict[str, list[str]] = {}
    for e in visible:
        part = PART_DOMAINS.get(e["entity_id"].split(".", 1)[0])
        if part and e.get("device_id") == dev:
            out.setdefault(part, []).append(e["entity_id"])
    return {k: sorted(v) for k, v in out.items()}


def asset_kind(a, chosen: dict[str, str] | None = None) -> str:
    """What the asset is: the owner's choice on the VESTA Agent page (vesta_shared.asset_kinds, `chosen`: {slug: kind}),
    else the guess. ⚠️ THE ONE ANSWER (owner, 2026-10-28): the pack's build and its every reading (KnowledgePack.load)
    ask here, so the night check, the reports and the energy figures follow the page's choice alike."""
    k = (chosen or {}).get(str(_field(a, "slug")))
    return k if k in KINDS else guessed_kind(a)


def asset_link(a, role: str, chosen: dict[str, dict[str, str]] | None = None) -> str | None:
    """The asset's helper for `role` (asset_links.ROLES: its schedule, normal power, run hours): the owner's choice on
    the VESTA Agent page (`chosen`: {slug: {role: helper id, or "" for None}}), else the one its name rule found.
    ⚠️ THE ONE ANSWER (owner, 2026-10-30), as asset_kind: the pack's build and its every reading ask here."""
    mine = (chosen or {}).get(str(_field(a, "slug"))) or {}
    if role in mine:
        return mine[role] or None
    guessed = _field(a, "guessed")
    if isinstance(guessed, dict) and role in guessed:
        return guessed[role]
    return _field(a, asset_links.ROLES[role][0])       # a pack built before guesses were kept (PACK_RULES 5)


def family_of(e: dict) -> str | None:
    """Decide the family from unit, device_class, state_class and domain."""
    eid = e["entity_id"]
    domain, obj = eid.split(".", 1)
    unit = (e.get("unit_of_measurement") or "").strip()
    dc = e.get("device_class") or ""
    sc = e.get("state_class") or ""
    lname = (e.get("name") or obj).lower()

    platform = e.get("platform") or ""
    if platform in PERSONAL_PLATFORMS:
        return None  # a person's phone or tablet is not a villa asset
    if platform in NETWORK_PLATFORMS:
        return "network"
    if domain in ("todo", "input_number", "input_text", "input_boolean", "input_select",
                  "input_datetime", "counter", "schedule", "person", "zone", "automation", "script",
                  "button", "update", "image", "number", "select", "text"):
        return "system"
    if domain == "device_tracker" or dc == "connectivity":
        return "network"
    if any(w in obj or w in lname for w in GENERATION_WORDS) and (dc in ("power", "energy") or unit in ("W", "kWh", "%")):
        return "generation"
    if dc == "water" or unit in ("m³", "m3", "L", "gal") or dc == "volume_flow_rate" or unit in ("m³/h", "L/min"):
        return "water"
    if dc == "power" and unit == "W":
        return "power"
    if dc == "energy" and unit == "kWh" and sc in ("total_increasing", "total"):
        return "energy"
    if dc == "battery" and unit == "%":
        return "battery"
    if obj.endswith("_battery") and dc == "voltage":
        return "battery"
    if dc in ("temperature", "humidity", "pressure", "precipitation_intensity", "precipitation", "illuminance",
              "atmospheric_pressure", "wind_speed") or unit in ("°C", "%", "hPa", "mm/h", "lx"):
        return "level"
    if domain == "lock" or dc in ("moisture", "smoke", "gas", "carbon_monoxide", "opening", "door", "window",
                                  "motion", "occupancy", "vibration", "tamper", "sound", "camera") or "siren" in obj:
        return "security"
    if domain == "camera":
        return "security"
    if domain in ("switch", "fan", "light", "climate", "cover", "valve"):
        return "runtime"
    if domain in ("sensor", "binary_sensor") and dc in ("apparent_power", "power_factor", "current", "voltage",
                                                          "frequency", "reactive_power", "data_rate", "data_size"):
        return "electrical_aux"
    return None


@dataclass
class Asset:
    slug: str
    name: str
    area: str | None
    entities: dict[str, str] = field(default_factory=dict)   # family/role -> entity_id
    schedule: str | None = None                                # schedule.<slug>_expected_runtime
    baseline_helper: str | None = None
    counter: str | None = None
    parameters: dict[str, Any] = field(default_factory=dict)  # from helpers <slug>_<param>
    bom: dict | None = None
    critical: bool = False
    kind: str = "appliance"   # motor | lighting | meter | appliance: decides which maintenance rules apply
    parts: dict = field(default_factory=dict)  # {"motor": [fan.…], "light": [light.…]}: its device's parts (parts_of)
    # {link: helper id or None}: the helpers its name rule found (asset_links.ROLES), kept so a choice on the page can
    # be taken back to them (links_are)
    guessed: dict = field(default_factory=dict)


#: ⚠️ A NEW RULE IN build_pack IS A FORMAT CHANGE (2026-10-15): the pack is rebuilt at 01:30, so an update that leaves out
#: hidden entities still listed them until the night — the owner updated and the villa status went on saying "unlocked"
#: of the hidden locks. Raise it with every rule that changes what the pack holds; the agent rebuilds an older one at start
#: (app.pack_needs_build). 1: hidden entities left out (0.6.197). 2: the villa's critical devices from its own rule, and
#: the hidden entities named (0.6.234). 3: a device the owner named is kept as such (devices' "named": a Wi-Fi client
#: is not the villa's, 0.6.248). 4: the days of detailed history the villa's system keeps, measured (0.6.265) — rebuilt
#: at start, so an update measures it at once instead of at the next 01:30 (owner, 2026-10-20). 5: each asset's
#: guessed links kept beside its links (asset_links, owner 2026-10-30), so a choice of the page can be taken back.
#: 6: the chats of the VESTA Kiosk's lists are a table of their own (`chats`), never merged into the villa's people by
#: name (architecture review round 17, lead 6); the table itself retired, read by nothing (architecture review 20).
#: 7: the "battery low" flags. 8: each critical-devices automation with its wait before it alerts (critical_watch;
#: architecture review 2026-12-09) — rebuilt at start, so the night check reads the villa's wait at once.
PACK_RULES = 8



def device_key(row: dict, fallback: str) -> str:
    """Which physical device a knowledge-pack row belongs to: its device_id when the registry gives one,
    else its integration + asset, else `fallback` (an entity the pack does not know).

    ⚠️ ONE KEY FOR EVERY RULE (architecture review, 0.12.27): "offline" and "silent" keyed on
    device_id or platform:asset while "keeps dropping" keyed on device_id or asset slug — one device without
    a registry id was one finding to the first two and another to the third."""
    if row.get("device_id"):
        return str(row["device_id"])
    if row.get("asset"):
        return f"{row.get('platform') or 'x'}:{row['asset']}"
    return fallback

@dataclass
class KnowledgePack:
    villa: str
    time_zone: str
    generated_at: str
    ha_version: str | None
    families: dict[str, list[dict]]
    assets: dict[str, dict]
    areas: list[str]
    #: the villa's people, as its system knows them (its person entities): {"entity_id", "name"}
    people: list[dict]
    channels: dict[str, str]
    unknown_area: list[str]
    unclassified: list[str]
    retention: dict
    # Each area's other names in Home Assistant ("Cuisine" for Kitchen): a person may say either.
    area_aliases: dict[str, list[str]] = field(default_factory=dict)
    # Home Assistant's devices, by device id: {"name", "manufacturer", "model", "via", "named"} — the name the owner gave
    # it first; "via": the device it hangs under (a meter's phase, a relay's channel — or a sensor's radio bridge: unit_of
    # tells them apart), "" for a device of its own; "named": the owner named it (a pack built before: absent, False).
    # Empty in a pack built before 0.6.108 (then nothing is grouped by device).
    devices: dict[str, dict] = field(default_factory=dict)
    # ⚠️ EVERY ENTITY'S DEVICE, CLASSIFIED OR NOT (2026-10-13): only a family's rows carried their device, so an entity
    # in no family — a relay's uptime sensor, its restart button, a siren whose id says nothing — belonged to no device:
    # its drops were a second fault for the same relay, and the plug behind an owner-only siren hid nothing.
    # {entity_id: device_id}; empty in a pack built before (then the rows' own device is all there is).
    entity_devices: dict[str, str] = field(default_factory=dict)
    # Which of build_pack's rules wrote it (PACK_RULES); 0 in a pack built before the number was kept.
    rules: int = 0
    # ⚠️ ONE LIST OF CRITICAL DEVICES (owner, 2026-10-18 — architecture review, offline devices #2): the entities the
    # villa's "critical devices offline" rule watches (vesta_shared.critical). The chat status, the night check and
    # the reports each had their own idea — a pump critical in one, not in the reports. is_critical reads this only.
    critical: list[str] = field(default_factory=list)
    # Each automation of that rule (vesta_shared.critical.critical_watch): {rule: its entity id, wait: its Grace period
    # in minutes, entities: what it watches} — the night check leaves a critical device to ITS automation's alert, for
    # that wait plus its margin, while that automation is on (watchers_of). Empty in a pack built before.
    critical_watch: list[dict] = field(default_factory=list)
    # The entities hidden in the villa's system (left out of the families above): what the AI's own search must not
    # offer either (tools.without_hidden) — the Rules page says hidden devices are ignored by the agent.
    hidden: list[str] = field(default_factory=list)
    # A device's "battery low" flags: entities of device class battery that are not a level (the `battery` family is
    # the levels, "19 %"). The villa's Low battery Automation names the flag, so an alert following a battery is known
    # by either (battery_entities; PACK_RULES 7). Empty in a pack built before.
    battery_flags: list[str] = field(default_factory=list)

    def battery_entities(self) -> set[str]:
        """Every entity that speaks of a battery's charge: the levels (the `battery` family) and the "battery low"
        flags."""
        return {r["entity_id"] for r in self.entities("battery")} | set(self.battery_flags)

    @property
    def detailed_days(self) -> float | None:
        """How many days of every change the villa's system holds, as the pack measured it (vesta_shared.retention);
        None when not measured. ONE reading of it (architecture review, 2026-10-20: three readers each parsed it)."""
        d = (self.retention or {}).get("raw_history_days")
        return float(d) if isinstance(d, (int, float)) and not isinstance(d, bool) else None

    def watchers_of(self, entity_ids) -> list[dict]:
        """The critical-devices automations (critical_watch) that watch any of `entity_ids`: by entity, or an entity of
        the same physical device (a relay listed, its uptime sensor dropping with it — as is_critical reads it)."""
        mine = set(entity_ids or ())
        devs = {d for d in (self.physical_device_of(e) for e in mine) if d}
        return [w for w in self.critical_watch if isinstance(w, dict) and any(
            e in mine or (self.physical_device_of(e) or "") in devs for e in w.get("entities") or ())]

    def is_critical(self, entity_id: str | None) -> bool:
        """`entity_id` is one of the villa's critical devices: named in its list, or an entity of a device it names
        (a relay listed, its power sensor dropping with it)."""
        idx = self.__dict__.get("_critical")
        if idx is None:
            ids = set(self.critical)
            idx = (ids, {d for d in (self.physical_device_of(e) for e in ids) if d})
            self.__dict__["_critical"] = idx
        if not entity_id:
            return False
        return entity_id in idx[0] or (self.physical_device_of(entity_id) or "") in idx[1]

    def is_asleep(self, entity_id: str | None) -> bool:
        """`entity_id` is unavailable by design (vesta_shared.asleep: the VESTA Kiosk's list, read with the pack — `load`):
        listed, or an entity of a device listed — a sensor's battery or signal entity sleeps with it. Like is_critical."""
        idx = self.__dict__.get("_asleep") or (set(), set())
        if not entity_id:
            return False
        return entity_id in idx[0] or (self.physical_device_of(entity_id) or "") in idx[1]

    def asleep_are(self, ids) -> tuple[set, set]:
        """Use `ids` as the list of devices unavailable by design (`load` passes the Kiosk's, kept beside the pack)."""
        ids = set(ids)
        idx = (ids, {d for d in (self.physical_device_of(e) for e in ids) if d})
        self.__dict__["_asleep"] = idx
        return idx

    def is_watched(self, entity_id: str | None) -> bool:
        """Does the agent watch `entity_id` at all? Not when it is hidden in the villa's system (left out of every family:
        the Rules page says hidden devices are ignored) — by entity, as the VESTA Kiosk hides it."""
        idx = self.__dict__.get("_hidden")
        if idx is None:
            idx = self.__dict__["_hidden"] = set(self.hidden)
        return bool(entity_id) and entity_id not in idx

    def standing(self, entity_id: str | None, state) -> str:
        """Where `entity_id` stands, reading `state` (None: the villa's system has no such entity) — ONE answer for every
        check (device_state: ANSWERS, NO_VALUE_NOW, OFFLINE_NOW, ABSENT; ASLEEP_NOW: "unavailable" from a device
        unavailable by design, which is never a fault, never a drop).

        ⚠️ FOUR MEANINGS OF "NOT ANSWERING" (architecture review, 2026-10-21): the night's silent check, the hidden-device
        check, the 5-minute recheck and the alert desk each combined "offline", "unknown", "asleep" and "absent" their
        own way, and each list added since (asleep, 2026-10-21) had to be taught to every one of them by hand."""
        from .device_state import ASLEEP_NOW, OFFLINE_NOW, reading
        r = reading(state)
        return ASLEEP_NOW if r == OFFLINE_NOW and self.is_asleep(entity_id) else r

    def entities(self, family: str) -> list[dict]:
        return self.families.get(family, [])

    def asset(self, slug: str) -> dict | None:
        return self.assets.get(slug)

    def rows(self) -> list[dict]:
        """Every entity row of every family (id, name, area, device…): the one walk over the pack that the
        engine and the VESTA Agent page each wrote by hand (0.6.42)."""
        return [r for rows in self.families.values() for r in rows if isinstance(r, dict) and r.get("entity_id")]

    def row(self, entity_id: str) -> dict | None:
        """An entity's row (the first one that names it, else the first one).

        ⚠️ ONE LOOKUP BY ENTITY (architecture review 5, 2026-10-07): the engine, facts.py and compose.py each walked
        every family by hand to find an entity's name or device — six walks, three rules about which row counts."""
        idx = self.__dict__.get("_by_entity")
        if idx is None:
            idx = {}
            for r in self.rows():
                cur = idx.get(r["entity_id"])
                if cur is None or (not cur.get("name") and r.get("name")):
                    idx[r["entity_id"]] = r
            self.__dict__["_by_entity"] = idx
        return idx.get(entity_id)

    def device_label(self, device_id: str | None) -> str | None:
        """A device as the owner reads it: its name in Home Assistant; with none, "Unnamed" and its maker and model;
        "" for a device Home Assistant knows nothing about (no name, maker or model — a phone seen on the Wi-Fi);
        None when the pack does not have this device (no device, or a pack built before devices were kept)."""
        d = self.devices.get(device_id or "")
        if d is None:
            return None
        if d.get("named") is False and not d.get("manufacturer") and not d.get("model"):
            # ⚠️ A CLIENT OF THE WI-FI IS NOT THE VILLA'S (villa, 2026-10-19): the network's integration makes a device
            # of every phone and laptop it sees, named after its host name ("iPhone", "wlan0") with no maker or model.
            # A guest's phone that left was "a monitoring device offline" in the weekly report. A device the owner
            # named stays the villa's, whatever it lacks; a pack that does not say ("named" absent) is not judged.
            return ""
        if d.get("name"):
            return d["name"]
        what = " ".join(x for x in (d.get("manufacturer"), d.get("model")) if x)
        return f"Unnamed {what}" if what else ""

    def unit_of(self, device_id: str | None) -> str | None:
        """The physical device `device_id` is part of: the device it hangs under ("via") when it is a PART of it (part_of),
        up to one of its own; `device_id` itself when it hangs under none or is a device of its own behind a bridge, or the
        pack does not know (a pack built before "via" was kept).

        ⚠️ ONE METER, FOUR DEVICES (owner, 2026-10-18): Home Assistant lists a three-phase meter as the meter and a
        device per phase under it. Silent, it was "4 devices offline": an integration down, on a card of its own beside
        the meter's own alert.
        ⚠️ A BRIDGE IS NOT ITS SENSORS (villa, 2026-10-19): every Zigbee sensor hangs under the Zigbee bridge the same
        way — read as parts of it, five sensors' batteries were "Zigbee2MQTT Bridge" five times in the weekly report,
        and the night counted every Zigbee sensor as one device."""
        seen, cur = set(), device_id
        while cur and cur not in seen:
            seen.add(cur)
            up = (self.devices.get(cur) or {}).get("via")
            if not up or up not in self.devices or not self.part_of(cur, up):
                return cur
            cur = up
        return cur

    def part_of(self, child: str, parent: str) -> bool:
        """Is `child` a part of `parent` (a meter's phase, a relay's channel) rather than a device of its own that talks
        through it (a sensor behind its radio bridge)? A part is the same product: a device of its own is told by a model
        of its own (both models given, and they differ). One rule for every make, read from the registry — never a list
        of integrations; a registry that gives no model is not judged (a part, as before)."""
        c, p = self.devices.get(child) or {}, self.devices.get(parent) or {}
        if c.get("model") and p.get("model"):
            return (c.get("manufacturer"), c["model"]) == (p.get("manufacturer"), p["model"])
        return True

    def device_id_of(self, entity_id: str | None) -> str | None:
        """The Home Assistant device `entity_id` belongs to (its row's, else entity_devices), None when none."""
        return (self.row(entity_id or "") or {}).get("device_id") or self.entity_devices.get(entity_id or "")

    def physical_device_of(self, entity_id: str | None) -> str | None:
        """The physical device `entity_id` is on (unit_of its device): what every check groups by, counts and names —
        offline, silent, keeps dropping, restarted, critical, a report's devices, what an action touches. One rule for
        every device of every make (owner, 2026-10-18: "all device / sub-device are seen the same way")."""
        return self.unit_of(self.device_id_of(entity_id))

    def device_key(self, entity_id: str, row: dict | None = None) -> str:
        """The key every check groups `entity_id` by: its PHYSICAL device (physical_device_of — a meter's phase is the
        meter), else its row's integration + asset, else itself. ⚠️ THE CALLER NO LONGER BUILDS IT (architecture review
        scan 1, 2026-10-19): each of the night's checks had to put physical_device_of into the row first — three
        copies of one sentence, and a fourth caller forgetting it would split a meter from its phases again."""
        r = dict(row if row is not None else (self.row(entity_id) or {}))
        r["device_id"] = self.physical_device_of(entity_id)
        return device_key(r, entity_id)

    def entities_of_device(self, device_id: str | None) -> set[str]:
        """Every entity of that device's physical device (unit_of: the device, and every part listed under it), classified
        or not."""
        if not device_id:
            return set()
        unit = self.unit_of(device_id)                     # the whole physical device, with every part under it
        return {e for e, d in self.entity_devices.items() if self.unit_of(d) == unit} | \
               {r["entity_id"] for r in self.rows() if r.get("device_id") and self.unit_of(r["device_id"]) == unit}

    def device_of(self, entity_id: str) -> tuple[str, str | None]:
        """What `entity_id` belongs to, as a report names it: (key, name). The key is its Home Assistant device when
        the pack has it, else the pack's asset (a slug from the entity id), else the entity; the name is the device's
        (device_label), else the entity's. Name None: a device Home Assistant knows nothing about (a phone seen on the
        Wi-Fi) — not one of the villa's, left out of a report's lists of devices.

        ⚠️ ONE IDENTITY FOR EVERY SECTION (architecture review 12, 2026-10-09): the monitoring table grouped by device,
        the to-do list by asset, the batteries by entity — the same thing under three names in one report. Every name a
        page shows of a device comes from here (architecture review 13): the clues, the cards and the trends named the
        pack's asset, the counter resets and the mutes the entity."""
        r = self.row(entity_id) or {}
        dev = self.physical_device_of(entity_id)
        label = self.device_label(dev)
        if label is not None:
            return f"device:{dev}", (label or None)
        asset = r.get("asset") or entity_id
        return f"asset:{asset}", ((self.assets.get(asset) or {}).get("name") or r.get("name") or entity_id)

    def device_name(self, entity_id: str | None, default: str | None) -> str | None:
        """The name of what `entity_id` belongs to, as every page names it (device_of); `default` for an entity the
        pack does not have, or a device Home Assistant knows nothing about."""
        if not entity_id or (self.row(entity_id) is None and self.device_id_of(entity_id) is None):
            return default
        return self.device_of(entity_id)[1] or default

    def reading_name(self, entity_id: str | None, default: str | None) -> str | None:
        """The name of what a READING measures: its own device in Home Assistant — the relay's channel ("House Pump"),
        the meter's phase ("Main Power Phase A") — else device_name. A whole device's fault (offline, keeps dropping)
        is the physical device's (device_of); a reading is its channel's.

        ⚠️ TWO PUMPS ON ONE RELAY (villa, 2026-10-19): named by their relay, the weekly report drew two cards "House &
        Pool Relay", two "Jet & Jaccuzi Relay", and three "Main Power Device" rows in the energy table."""
        own = self.device_label(self.device_id_of(entity_id)) if entity_id else None
        return own or self.device_name(entity_id, default)

    def reading_key(self, entity_id: str) -> str:
        """What a reading is about, as reading_name names it: its own device, else device_of's key."""
        own = self.device_id_of(entity_id)
        return f"device:{own}" if own and self.device_label(own) else self.device_of(entity_id)[0]

    def subject(self, entity_id: str, whole_device: bool, default: str | None = None) -> tuple[str, str | None]:
        """What a problem is about, as every list groups and names it: (key, name). A whole device's fault (offline,
        silent, keeps dropping: result.WHOLE_DEVICE) is its physical device's (device_of, device_name); any other is
        the reading's own (reading_key, reading_name).

        ⚠️ EACH LIST CHOSE (architecture review, 2026-10-19 evening): the cards named the pump ("House Pump"), the to-do
        list grouped and named the relay ("House & Pool Relay", the other pump's finding merged under it), the digest
        named the relay too."""
        if whole_device:
            return self.device_of(entity_id)[0], self.device_name(entity_id, default)
        return self.reading_key(entity_id), self.reading_name(entity_id, default)

    # ---------------------------------------------------------------- which devices a person means
    # ⚠️ ONE ANSWER TO "WHICH DEVICE DOES A PERSON MEAN" (architecture review part three, owner 2026-11-20): the
    # concierge resolved a place by its Home Assistant area (owner, 2026-10-05), with accents and aliases; the
    # investigation asked Home Assistant's search with the place as an area filter — no alias, no "bedroom" for every
    # bedroom, no device without an area whose name says the place, "Salle à manger" not "salle a manger". The same
    # words named other devices in the two skills. Both read these two now.
    def places(self, where: str | None) -> list[str]:
        """The Home Assistant areas a place names: by name or alias (folded: no case, no accent), exact first, then
        any area containing it ("bedroom" -> every bedroom). Empty when no area answers to it."""
        w = fold(where)
        if not w:
            return []
        names = {a: [a] + list((self.area_aliases or {}).get(a, []) or []) for a in self.areas}
        exact = [a for a, ns in names.items() if any(fold(n) == w for n in ns)]
        return exact or [a for a, ns in names.items() if any(w in fold(n) for n in ns)]

    def meant(self, what: str | None, where: str | None, domains: list[str] | None = None,
              leave_out: tuple[str, ...] = ()) -> list[dict]:
        """The devices a person means by `what` (a name, a family, a domain; "lights", "locks") in `where` (a place):
        each {"entity_id", "name", "area", "family", "asset"}. `domains`: only these; `leave_out`: these families.

        ⚠️ THE AREA DECIDES (owner, 2026-10-05). When the place is a Home Assistant area, only that area's devices
        count — plus a device with NO area whose name says the place. A name or an entity id that merely contains the
        room's word is not in it: "kitchen lights" once switched on a living-room light whose id read
        "kitchen_and_dining". Only when no area answers to the place is it looked for in the names. An entity id is
        never matched: it is not what a person sees. Every word is folded (fold): "Cuisiné" is "cuisine"."""
        what_l, where_l = fold(what), fold(where)
        areas = set(self.places(where))
        aliases = self.area_aliases or {}
        # the words that name the place: what was said, and every name of the areas it resolved to
        words = {where_l} | {fold(n) for a in areas for n in [a, *(aliases.get(a) or [])]}
        out = []
        for fam, rows in self.families.items():
            if fam in leave_out:
                continue
            for r in rows:
                dom = r["entity_id"].split(".")[0]
                if domains and dom not in domains:
                    continue
                name = fold(r["name"])
                if not where_l:
                    ok_where = True
                elif areas:
                    ok_where = r["area"] in areas or (not r["area"] and any(w in name for w in words))
                else:
                    ok_where = where_l in name
                ok_what = (not what_l) or what_l in name or what_l == fam or what_l == dom \
                    or (what_l in ("light", "lights") and dom == "light") \
                    or (what_l in ("lock", "locks", "doors") and dom == "lock")
                if ok_where and ok_what:
                    out.append({"entity_id": r["entity_id"], "name": r["name"], "area": r["area"], "family": fam,
                                "asset": r["asset"]})
        return out

    def name_of(self, entity_id: str, default: str | None = None) -> str | None:
        """An entity's name as the pack has it; `default` when the pack does not name it."""
        return (self.row(entity_id) or {}).get("name") or default

    def kinds_are(self, chosen: dict[str, str]) -> None:
        """Each asset's kind as asset_kind answers it with the owner's choices `chosen` ({slug: kind})."""
        for a in self.assets.values():
            if isinstance(a, dict):
                a["kind"] = asset_kind(a, chosen)

    def links_are(self, chosen: dict[str, dict[str, str]]) -> None:
        """Each asset's helpers as asset_link answers them with the owner's choices `chosen`
        ({slug: {link: helper id, or "" for None}})."""
        for a in self.assets.values():
            if isinstance(a, dict):
                for role, (fld, *_rest) in asset_links.ROLES.items():
                    a[fld] = asset_link(a, role, chosen)

    def to_json(self) -> str:
        return json.dumps(asdict(self), indent=1, ensure_ascii=False)

    @classmethod
    def load(cls, path: str, config_dir: str | None = None) -> "KnowledgePack":
        """The pack at `path`, with the VESTA Kiosk's devices unavailable by design kept beside it (vesta_shared.asleep):
        ⚠️ READ WITH THE PACK, ONE WAY (architecture review, 2026-10-21): the checks read the list through an environment
        variable, the agent's tools set it by hand and the Rules page read the file — a fourth reader forgetting it
        would call a sleeping door sensor offline again.

        And the owner's choices of the Knowledge tab (choice_files.CHOICES, in its order: the links before the kinds),
        from the agent's config folder `config_dir`, else where a script finds them (ChoiceFile.path)."""
        from .asleep import listed
        with open(path, encoding="utf-8") as f:
            doc = json.load(f)
        # ⚠️ A TABLE RETIRED IS LEFT, NEVER A FAILED READ (architecture review 20, card 7): a pack built before keeps its
        # `chats` until the night's rebuild, and an unknown field read as no pack at all
        known = {f.name for f in fields(cls)}
        pack = cls(**{k: v for k, v in doc.items() if k in known})
        pack.asleep_are(listed(path))
        # ⚠️ THE OWNER'S CHOICES, READ WITH THE PACK (owner, 2026-10-28 and 2026-10-30): a kind or a link chosen on the
        # VESTA Agent page counts from the next run, never only from the next rebuild of the device list
        for c in CHOICES:
            getattr(pack, c.apply)(c.chosen(config_dir))
        return pack

    @classmethod
    def read(cls, path: str, config_dir: str | None = None) -> "KnowledgePack | None":
        """The pack, or None when it is not built yet or cannot be read (the callers show what they can)."""
        try:
            return cls.load(path, config_dir)
        except (OSError, ValueError, TypeError):
            return None


def _norm_entities(registry: dict, states: dict | None) -> list[dict]:
    """Registry rows can come from the WebSocket registry (original_device_class,
    unit inside 'options' or 'capabilities') or from a states dump. Normalise."""
    rows = []
    for e in registry.get("entities", []):
        eid = e["entity_id"]
        st = (states or {}).get(eid, {})
        attrs = st.get("attributes", {}) if st else {}
        rows.append({
            "entity_id": eid,
            "name": e.get("name") or e.get("original_name") or attrs.get("friendly_name") or eid,
            "area": e.get("area") or e.get("area_id"),
            "unit_of_measurement": e.get("unit_of_measurement") or attrs.get("unit_of_measurement"),
            "device_class": e.get("device_class") or e.get("original_device_class") or attrs.get("device_class"),
            "state_class": e.get("state_class") or (e.get("capabilities") or {}).get("state_class") or attrs.get("state_class"),
            "platform": e.get("platform"),
            "device_id": e.get("device_id"),
            "state": e.get("state", st.get("state") if st else None),
            "disabled": bool(e.get("disabled_by")),
            "hidden": bool(e.get("hidden_by")),
        })
    return rows


def build_pack(registry: dict, helpers: list[dict], states: dict | None = None,
               bom_rows: list[dict] | None = None, channels: dict | None = None, generated_at: str = "", villa: str | None = None,
               critical=(), detailed_days: float | None = None, critical_watch=()) -> KnowledgePack:
    """`critical`: the entities the villa's own "critical devices offline" rule watches (vesta_shared.critical), and
    `critical_watch` each automation of it with its wait.
    `detailed_days`: how many days of every change the villa's system holds, measured (vesta_shared.retention)."""
    cfg = registry.get("config", {})
    # ⚠️ HIDDEN IS LEFT OUT TOO (owner, 2026-10-15): an entity the owner hides in the villa's system (never disabled:
    # a template may still read it) is one no person is meant to see; listed, the villa status spoke of a device that
    # was not the one on the screens. Same rule as the Kiosk (registryResolve: hidden_by set, by anyone). Its device
    # stays known, for an alert that still names it.
    live = [e for e in _norm_entities(registry, states) if not e["disabled"]]
    ents = [e for e in live if not e["hidden"]]
    area_names = {a.get("area_id"): a.get("name") for a in registry.get("areas", [])}
    families: dict[str, list[dict]] = {}
    unclassified: list[str] = []
    assets: dict[str, Asset] = {}
    helper_by_obj = {h.get("entity_id", "").split(".", 1)[-1]: h for h in helpers}
    schedules = {h["entity_id"]: h for h in helpers if h.get("helper_type") == "schedule"}
    bom_by_slug = {}
    for r in bom_rows or []:
        for key in (r.get("asset"), r.get("slug"), r.get("ha_entity")):
            if key:
                bom_by_slug[str(key).lower()] = r

    for e in ents:
        fam = family_of(e)
        if fam is None:
            unclassified.append(e["entity_id"])
            continue
        area = area_names.get(e["area"], e["area"]) if e["area"] else None
        row = {"entity_id": e["entity_id"], "name": e["name"], "area": area, "unit": e["unit_of_measurement"],
               "device_class": e["device_class"], "family": fam, "asset": asset_slug(e["entity_id"]),
               "platform": e.get("platform"), "device_id": e.get("device_id")}
        families.setdefault(fam, []).append(row)
        if fam in ("system", "network", "electrical_aux"):
            continue
        slug = row["asset"]
        a = assets.get(slug) or Asset(slug=slug, name=re.sub(r"\s+(power|energy)$", "", e["name"], flags=re.I), area=area)
        role = fam if fam not in a.entities else f"{fam}_{len(a.entities)}"
        if fam == "security" and e["entity_id"].startswith("lock."):
            role = "lock"
        a.entities[role] = e["entity_id"]
        a.area = a.area or area
        assets[slug] = a

    chosen = BY_KIND["kinds"].chosen()
    links = BY_KIND["links"].chosen()
    # merge assets whose slug is a longer spelling of another one
    # (sensor.garden_spa_blower_pump_energy belongs to blower_pump, an invented example),
    # plus explicit aliases from input_text.vesta_asset_aliases = {"long": "short"}
    aliases: dict[str, str] = {}
    ah = helper_by_obj.get("vesta_asset_aliases")
    if ah and isinstance(ah.get("state"), str):
        try:
            aliases = json.loads(ah["state"])
        except json.JSONDecodeError:
            aliases = {}
    for long_slug in list(assets):
        target = aliases.get(long_slug) or next((s for s in assets if s != long_slug and long_slug.endswith("_" + s)), None)
        if target and target in assets:
            src, dst = assets.pop(long_slug), assets[target]
            for role, eid in src.entities.items():
                dst.entities[role if role not in dst.entities else f"{role}_{len(dst.entities)}"] = eid
            dst.area = dst.area or src.area
            for fam_rows in families.values():
                for r in fam_rows:
                    if r["asset"] == long_slug:
                        r["asset"] = target

    # what the villa's system says each asset's device is made of (parts_of): its fan, climate and light parts
    devices_of = {e["entity_id"]: e["device_id"] for e in live if e.get("device_id")}
    power_on_device: dict[str, int] = defaultdict(int)
    for r in families.get("power", []):
        if r.get("device_id"):
            power_on_device[r["device_id"]] += 1
    # attach helpers, schedules, counters and parameters to assets
    for slug, a in assets.items():
        a.parts = parts_of(a.entities.values(), devices_of, ents, power_on_device)
        sch = f"schedule.{slug}_expected_runtime"
        a.guessed = {"schedule": sch if sch in schedules else None,
                     "baseline": f"input_number.{slug}_power_baseline" if f"{slug}_power_baseline" in helper_by_obj else None,
                     "counter": f"counter.{slug}_runtime_hours" if f"{slug}_runtime_hours" in helper_by_obj else None}
        for role, (fld, *_rest) in asset_links.ROLES.items():
            setattr(a, fld, asset_link(a, role, links))
        prefix = slug + "_"
        for obj, h in helper_by_obj.items():
            if obj.startswith(prefix) and h.get("helper_type") in ("input_number", "input_text", "input_select") \
                    and not obj.endswith(("_power_baseline", "_expected_runtime", "_last_confirmed_run", "_runtime_hours")):
                a.parameters[obj[len(prefix):]] = h.get("entity_id")
        a.bom = bom_by_slug.get(slug) or bom_by_slug.get(a.name.lower())
        # kind: what the asset physically is, the owner's choice on the VESTA Agent page, else guessed (asset_kind)
        a.kind = asset_kind(a, chosen)

    # the villa's people: its person entities, as its system names them — and nothing else (the chats are their own table)
    ppl = [{"entity_id": h.get("entity_id"), "name": h.get("name")} for h in helpers if h.get("helper_type") == "person"]

    unknown_area = sorted({r["entity_id"] for fam in ("power", "energy", "runtime", "battery", "level", "water", "security")
                           for r in families.get(fam, []) if not r["area"]})
    # what the villa's system keeps, MEASURED on the villa (vesta_shared.retention, build_pack): the readers' "no longer
    # kept" and the reports' footer — None when it could not be measured
    retention = {"raw_history_days": detailed_days,
                 "logbook_days": detailed_days,
                 "statistics": "permanent",
                 "agent_feature_store_months": 24,
                 "photos_days": limit("villa.photos_days", 30, unit="days", group="keep", lo=1, hi=3650,
                                      says="How many days of camera pictures are kept, as the reports' footer says it.",
                                      reached="Older pictures are gone.", told="person")}
    pack = KnowledgePack(
        villa=villa or cfg.get("location_name") or "villa",
        time_zone=cfg.get("time_zone") or "UTC",
        generated_at=generated_at,
        ha_version=cfg.get("version"),
        families=families,
        assets={s: asdict(a) for s, a in assets.items()},
        areas=sorted({v for v in area_names.values() if v} or {r["area"] for f in families.values() for r in f if r["area"]}),
        people=ppl,
        channels=channels or {},
        unknown_area=unknown_area,
        unclassified=unclassified,
        retention=retention,
        area_aliases={a.get("name"): [x for x in (a.get("aliases") or []) if x]
                      for a in registry.get("areas", []) if a.get("name") and a.get("aliases")},
        devices={d["device_id"]: {"name": d.get("name_by_user") or d.get("name") or "",
                                  "manufacturer": d.get("manufacturer") or "", "model": d.get("model") or "",
                                  "via": d.get("via_device_id") or "", "named": bool(d.get("name_by_user"))}
                 for d in registry.get("devices", []) if d.get("device_id")},
        entity_devices={e["entity_id"]: e["device_id"] for e in live if e.get("device_id")},
        rules=PACK_RULES,
        battery_flags=sorted(e["entity_id"] for e in live
                             if e.get("device_class") == "battery" and family_of(e) != "battery"),
        critical=sorted(set(critical or ())),
        critical_watch=[dict(w) for w in critical_watch or ()],
        hidden=sorted(e["entity_id"] for e in live if e["hidden"]),
    )
    # an asset is critical when one of its entities is (is_critical: by entity or by device) — never by what it is
    for a in pack.assets.values():
        a["critical"] = any(pack.is_critical(e) for e in (a.get("entities") or {}).values())
    return pack


def pack_diff_summary(new: list[dict], gone: list[dict]) -> str:
    lines = []
    for e in new:
        where = e.get("area") or "room unknown"
        lines.append(f"New device seen: {e.get('name', e['entity_id'])} ({e.get('family')}, {where}).")
    for e in gone:
        lines.append(f"Device no longer in the villa's system: {e['entity_id']}. Archive its history? (reply archive / keep)")
    return "\n".join(lines)
