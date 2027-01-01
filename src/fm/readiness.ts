// src/fm/readiness.ts
// "Is the villa ready for the next guest?"
//
// Pure: takes the live entity snapshot plus one profile's view and returns a list of
// checks. No React, no network, so the rules can be tested and so the same
// answer can be rendered in the operator panel, the monthly recap, or (later)
// an owner-facing summary.
//
// Why this matters commercially: a failed check-in costs a review, and
// reviews drive occupancy — the kind of thing a management contract's own
// performance clauses exist to protect, whatever they happen to say.

import type { HassEntity } from "@/types/ha.types";
import { isOffline, NOT_IN_HA } from "@/utils/deviceHealth";
import { ISSUE_SOURCES, type IssueSource } from "./issueSource";
import { lockFacts, lightFacts, climateFacts, placedKinds, LOCK_FACT_WORDS } from "@/config/villaSummary";
import { locksGroup, lightsGroup, type SummaryGroup } from "@/config/summaryGroups";
import type { EntityMapping } from "@/types/scene.types";
import { AirVent, Cctv, WifiOff } from "lucide-react";
import { lostPartsLine, openDevices, type VillaAttention } from "@/config/attention";
import { labelOf } from "@/config/EntityMap";
import type { Tone } from "./tone";
import { countOf } from "@/utils/countOf";
import type { RecordSize } from "./recordSizes";

export type CheckState = "pass" | "warn" | "fail";

/** Each check state's ONE word and tone, as the Recap's rows, the saved snapshot and the recap's §5 say it (the tab
 *  draws the word as its icon, in the tone's colour). ⚠️ TWO SPELLINGS (architecture review, 2026-10-19): the recap
 *  wrote "Attention" where the snapshot wrote "Warning" for the same amber check, and the tone sat apart in fm/tone. */
export const CHECK_WORDS: Record<CheckState, { word: string; tone: Tone }> = {
  pass: { word: "Pass", tone: "ok" },
  warn: { word: "Warning", tone: "warn" },
  fail: { word: "Fail", tone: "danger" },
};

/** The verdict over every check, in the tab's words — and the snapshot's, which shouted "READY, WITH FINDINGS" over
 *  a tab saying "Ready, with things worth fixing" (architecture review, 2026-10-19). */
export const VERDICT_WORDS: Record<CheckState, string> = {
  pass: "Ready for Next Guest",
  warn: "Ready with Observations",
  fail: "Not Ready",
};

/** The devices a check could not read, in words: "1 not reporting" (no value), "2 unavailable" (contact lost: the summary
 *  tiles' word, LOCK_FACT_WORDS). */
const unreadWords = (f: { unknown: readonly string[]; lost: readonly string[] }) => [
  f.unknown.length ? `${f.unknown.length} not reporting` : "",
  f.lost.length ? `${f.lost.length} ${LOCK_FACT_WORDS.lost.toLowerCase()}` : "",
];

export interface ReadinessCheck {
  id: string;
  label: string;
  state: CheckState;
  /** What the operator should read — the actual finding, not a restatement. */
  detail: string;
  /** Entities behind a failing check, so the UI can jump to them on the map. */
  entityIds?: string[];
  /** The open faults' sources, in the legend's order — the icons Open issues shows them with, drawn in the line
   *  ("Check the ⏾ ⚑ faults in Messages…", ReadinessTab). Text stays plain for the saved snapshot. */
  sources?: IssueSource[];
  /** What tapping the check opens: its devices, as a list (SummaryGroupPanel), behind a button with these words.
   *  Absent for a check whose devices are a place's (the tickets: its words link there instead). */
  opens?: CheckTarget;
  /** Words of `detail` that open the Cockpit's place they name (owner, 2026-11-05: "faults" opens Inbox › Open issues
   *  on them, "tickets" the Tickets tab). The saved snapshot keeps the text plain. */
  goes?: CheckLink[];
  /** Shown on the Readiness page only, never in a saved document (forDocuments): about VESTA itself, not the villa. */
  pageOnly?: boolean;
}

/** A word of a check's line, and the place it opens: Open issues on these faults' devices, the Tickets tab, or its own
 *  devices' list (the devices not reporting: owner, 2026-11-05, a linked word as "faults" and "tickets", not a button). */
export type CheckLink = { word: string; to: { place: "faults"; ids: string[] } | { place: "tickets" } | { place: "devices"; list: CheckTarget } };

/**
 * A check's own devices, as the list its button opens.
 *
 * ⚠️ WHAT EACH CHECK OPENED WAS DECIDED BY ITS ID IN THREE OTHER PLACES (until 2.496.403): ReadinessTab kept the
 * button words per id and hid the device chips for "devices-online", FacilitySections rebuilt the doors' and lights'
 * lists per id and found "devices-online" by name for the recap's count — Air conditioning and Cameras had no
 * button, and "View unavailable devices" left Recap for the Overview (architecture review round two, 2026-10-17).
 */
export interface CheckTarget {
  /** The button's words: "View doors". */
  label: string;
  /** The list it opens. */
  group: SummaryGroup;
  /** A health list (devices not reporting): every device in it, hidden or diagnostic ones too, no "turn all". Its
   *  devices are chips under the check like any other's (owner, 2026-10-18). */
  health?: boolean;
}
/** The "All devices reporting" check's words — the recap's §4 points the reader to it by name. */
export const AVAILABILITY_CHECK_LABEL = "All Devices Reporting";

/** What the readiness is built from: ONE profile's view (useVillaAttention — attention.attentionFor): its devices (only
 *  those it may open, with the villa's fold and critical list) and its problems (the alarms; the faults it is shown).
 *  ⚠️ IT TOOK THE ROLE-BLIND DEVICE LIST BESIDE THE PROFILE'S ALARMS (architecture review, 2026-10-19): the Recap counted
 *  devices offline Open issues did not list for the same person, and every fault record, seen or not. */
type ReadinessView = Pick<VillaAttention, "devices" | "attentionItems" | "held" | "openWork">;

export interface ReadinessResult {
  checks: ReadinessCheck[];
  passed: number;
  total: number;
  /** The devices the "All devices reporting" check covers, and those of them not reporting — the recap's §4. */
  availability: {
    total: number;
    offline: readonly string[];
    /** Those answering while some of their parts do not (VillaDevices.partlyLost): reporting, never offline — each
     *  named, with its parts as Open issues says them ("Person detection unavailable"). */
    partly: readonly { id: string; name: string; parts: string }[];
  };
  /** Worst state across all checks — what the headline shows. */
  overall: CheckState;
}

// "Off" is OFF_STATES, through villaSummary — the same set every other surface
// counts "on" against, so this check cannot disagree with the HUD.

/**
 * Build the readiness checks.
 *
 * `mappedEntityIds` scopes "devices offline" to things actually on the villa
 * map, so a stray Home Assistant entity that has nothing to do with this villa
 * can't hold the readiness check red forever.
 */
export function buildReadiness(
  entities: Record<string, HassEntity>,
  /** The profile's view (ReadinessView): its devices (config/deviceGroups' villaDevices, through the profile's
   *  filter) and the problems the Cockpit lists for it — the alarms are its items of kind "alarm" (every device the
   *  map paints red: its condition is wrong, config/deviceCondition): the one rule, never a second reading of the
   *  entities. */
  view: ReadinessView,
  /** The user's own device names (config.entityMap) — a one-door villa's list is named after its door. */
  entityMap: Record<string, EntityMapping>,
  /** How full each of VESTA's records is (recordSizes, GET /record-sizes); null when not read: no check then. */
  recordSizes: readonly RecordSize[] | null = null,
): ReadinessResult {
  const checks: ReadinessCheck[] = [];
  const { devices } = view;
  const alarms = view.attentionItems;

  // ⚠️ THE VILLA'S OWN DEVICES, NOT EVERYTHING HOME ASSISTANT KNOWS. The old
  // predicate here was `!disabled && (mapped || entities[id])`, and that second
  // clause admits EVERY entity HA has — so a helper, a neighbouring
  // integration or a light in another building counted toward "all lights off"
  // and "all doors locked". `selectableDeviceIds` is the same set the offline
  // badge and the Facility device count already use, so all three now answer
  // from one list instead of three predicates that happened to agree.
  //
  // ⚠️ FROM THE PROFILE'S DEVICES, NOT FROM THE ENTITIES (architecture review, 2026-10-19): a device the model names
  // whose entity the villa's system no longer has was counted under "All devices reporting" and called "Missing" on
  // the Overview's card, and was absent from Cameras and Air conditioning — the scan went over the entities, where it
  // is not. Each device with its state; one the system does not have (VillaDevices.missing) reads as lost, and is NAMED as
  // the card names it (NOT_IN_HA).
  // ⚠️ "NOT A PROBLEM" HOLDS HERE TOO (owner, 2026-11-04: Recap said "Doors locked · 1 unlocked" of the Master
  // Bedroom door closed "Not a problem while it lasts", gone from Open issues): a device the open issues hold so
  // (attentionOf's `held`, the one answer) is counted by no check while it lasts.
  const held = (id: string) => !!view.held?.has(devices.deviceOf(id));
  const own: Record<string, HassEntity> = {};
  for (const id of devices.ids) {
    if (held(id)) continue;
    const e = entities[id] ?? (devices.missing(id) ? lostDevice(id) : undefined);
    if (e) own[id] = e;
  }
  // Lamps, locks and AC units: each part of the devices, not the entity a device stands under (VillaDevices.hasPart;
  // owner, 2026-11-25: three lamps on one wall switch were counted as the first one only)
  const parts: Record<string, HassEntity> = { ...own };
  for (const [id, e] of Object.entries(entities)) if (devices.hasPart(id) && !held(id)) parts[id] = e;
  // ⚠️ EACH THE KIND THE OWNER PLACED IT AS (review approved by the owner, 2026-12-07: "A light is what you placed as
  // a light"), as the summary tiles and the map read it (villaSummary.placedKinds), never its id's domain
  const placedParts = placedKinds(parts, entityMap), placedOwn = placedKinds(own, entityMap);

  // ── No alarm ─────────────────────────────────────────────────────────────
  // ⚠️ AN ALARM MADE THE VILLA "READY, WITH THINGS WORTH FIXING" (architecture review, 2026-10-19 evening): these checks
  // had no alarm of their own — a leak sounding read amber here, and the saved snapshot said "READY, WITH FINDINGS",
  // while the top bar was red. An alarm is what makes the villa not ready, as it makes the top bar red.
  //
  // ⚠️ A JAMMED LOCK WAS COUNTED TWICE (owner, 2026-10-28): its condition is wrong, so the Cockpit lists it as an alarm,
  // and "Doors locked" below names it "jammed" too: two lines of the recap for one door. A lock is that check's alone;
  // this one keeps every other device in alarm.
  const locks = lockFacts(placedParts), lockIds = new Set(locks?.ids ?? []);
  const sounding = alarms.filter((a) => a.kind === "alarm" && !(a.entityId && lockIds.has(a.entityId)));
  checks.push({
    id: "alarms",
    label: sounding.length === 0 ? "No Active Alarm" : countOf(sounding.length, "alarm"),
    state: sounding.length === 0 ? "pass" : "fail",
    detail: sounding.length === 0 ? "No device is in alarm." : sounding.map((a) => `${a.title}: ${a.detail}`).join(" · "),
    entityIds: sounding.flatMap((a) => (a.entityId ? [a.entityId] : [])),
  });
  // ⚠️ HOW BAD, AS THE TOP BAR SAYS IT (architecture review "One answer per question" #3, 2026-10-19): the top bar
  // turns red for a CRITICAL device not answering, and amber for any other, a fault or a late task (owner,
  // 2026-10-18, as cockpitButtonOf reads an open card's tone). These checks went red past two devices or two faults, whichever they
  // were: two faults and the alarm panel offline read amber here under a red top bar.
  const offlineState = (ids: readonly string[]): CheckState =>
    ids.length === 0 ? "pass" : ids.some((id) => devices.isCritical(id)) ? "fail" : "warn";

  /** "2 offline, 1 missing": the devices not answering, the ones the villa's system no longer has named apart. */
  const notAnswering = (ids: readonly string[], word: string, noun = "") => {
    const gone = ids.filter((id) => devices.missing(id)).length, off = ids.length - gone;
    const n = (k: number) => (noun ? countOf(k, noun) : `${k}`);
    return [off ? `${n(off)} ${word}` : "", gone ? `${n(gone)} ${NOT_IN_HA.toLowerCase()}` : ""].filter(Boolean).join(", ");
  };

  // ── Devices online ───────────────────────────────────────────────────────
  // Shared with the HUD's unavailable-devices badge — deliberately the SAME
  // function, not a parallel reimplementation. They used to disagree (this
  // check counted raw candidates with no device-folding or debris filtering,
  // so a two-entity combo sensor could read as two broken devices here and
  // one on the HUD badge); see unavailableDeviceIds's docstring.
  const offline = devices.unavailable.filter((id) => !held(id));
  // ⚠️ A DEVICE WITH A DEAD PART IS NOT "REPORTING" (architecture review item 8, 2026-11-14): this read the lost devices
  // only, so the Recap said "Every configured device is reporting." beside Open issues' card for a camera whose motion
  // detection was unavailable. The device's health (partly lost) counts here too, named for what it is.
  const partly = devices.partlyLost.filter((id) => !held(id));
  const behind = [...offline, ...partly];
  const devicesDetail = behind.length === 0
    ? "Every configured device is reporting."
    : `${[offline.length ? notAnswering(offline, "offline or not reporting", "device") : "",
      partly.length ? `${countOf(partly.length, "device")} partly unavailable` : ""].filter(Boolean).join(", ")}.`;
  checks.push({
    id: "devices-online",
    label: AVAILABILITY_CHECK_LABEL,
    state: offlineState(behind),
    detail: devicesDetail,
    entityIds: behind,
    // its words open the list, as "faults" and "tickets" do on the tickets check (owner, 2026-11-05: no button): the
    // first of them its line says
    goes: behind.length ? [{ word: (devicesDetail.match(/\bdevices?\b/) ?? ["device"])[0],
      to: { place: "devices", list: { label: "Unavailable Devices", group: { title: "Unavailable Devices", icon: WifiOff, entityIds: behind }, health: true } } }] : [],
  });


  // ── Doors locked ─────────────────────────────────────────────────────────
  // What the owner placed as a lock — see summaryGroups.locksGroup's docstring
  // for why never a switch that merely looks like a door/gate relay by name
  // (tried once, misfired on every "outdoor" light switch — reverted).
  //
  // ⚠️ THE SAME FACTS AS THE SUMMARY TILE (villaSummary.lockFacts). This used
  // `state !== "locked"` and reported an unavailable or jammed lock as "not
  // locked" while the tile, for the same lock, said "Unknown". Still a warning
  // — a door nobody can confirm is not a secured door — but named for what it
  // is, so the check never claims a door is open when nothing said so.
  //
  // ⚠️ ONE WORD PER FACT, ONE COUNT PER FACT (architecture review, 2026-10-19): a jammed, a moving and an unavailable
  // lock were all "not reporting" here while the alarm check named the same lock "Jammed" — and the unavailable one
  // was counted here AND under "All devices reporting".
  //
  // ⚠️ A LOCK NOBODY CAN READ NEVER PASSES (architecture review, 2027-01-01): a lost lock was left out of this check
  // altogether, so with both locks unavailable it read "Pass: All 0 locks secured" before a guest's arrival. It is
  // named by its own fact here ("1 unavailable", the tile's word), and still counted as a device under that check.
  if (locks) {
    const notLocked = [...locks.unlocked, ...locks.jammed, ...locks.moving, ...locks.unknown, ...locks.lost];
    const parts = [
      locks.unlocked.length ? `${locks.unlocked.length} unlocked` : "",
      locks.jammed.length ? `${locks.jammed.length} jammed` : "",
      locks.moving.length ? `${locks.moving.length} moving` : "",
      ...unreadWords(locks),
    ].filter(Boolean);
    // a lock in alarm (its one status: jammed, or a critical door unlocked, the Cockpit's red line about it) fails the
    // check, as the alarm check fails for every other device: this check is that lock's alone
    const lockAlarm = alarms.some((a) => a.kind === "alarm" && !!a.entityId && lockIds.has(a.entityId));
    checks.push({
      id: "locks",
      label: "Doors Locked",
      state: notLocked.length === 0 ? "pass" : lockAlarm ? "fail" : "warn",
      detail: notLocked.length === 0
        ? `All ${countOf(locks.ids.length, "lock")} locked.`
        : `${parts.join(", ")}.`,
      entityIds: notLocked,
      // every lock, as the summary tile opens them (summaryGroups) — not only the failing ones
      opens: target("View Doors", locksGroup(locks, entities, entityMap)),
    });
  }

  // ── Lights off (a lit empty villa is burned Direct Expense) ──────────────
  const lights = lightFacts(placedParts);
  if (lights) {
    // a light nobody can read is not an unlit one: the check passes only when every light was read (as the doors')
    const lit = lights.on.length, unproven = [...lights.on, ...lights.unknown, ...lights.lost];
    checks.push({
      id: "lights",
      label: "Lights Off Before Arrival",
      state: unproven.length === 0 ? "pass" : "warn",
      detail: unproven.length === 0 ? "All lights off."
        : `${[lit ? `${lit} still on` : "", ...unreadWords(lights)].filter(Boolean).join(", ")}.`,
      entityIds: unproven,
      opens: target("View Lights", lightsGroup(lights)),
    });
  }

  // ── Climate reachable ────────────────────────────────────────────────────
  const climate = climateFacts(placedParts);
  if (climate) {
    const broken = climate.unreachable;
    checks.push({
      id: "climate",
      label: "Air Conditioning Responding",
      state: offlineState(broken),
      detail: broken.length === 0
        ? `${countOf(climate.ids.length, "unit")} responding.`
        : `${notAnswering(broken, "not responding")}, pre-cooling not available.`,
      entityIds: broken,
      opens: target("View Air Conditioning", { title: "Air Conditioning", icon: AirVent, entityIds: climate.ids.slice() }),
    });
  }

  // ── Cameras healthy (security is part of the house rules obligation) ─────
  const cameras = placedOwn.of("camera");
  if (cameras.length) {
    // "online" is lost contact or not (isOffline): one meaning with every offline list (2026-10-18)
    const down = cameras.filter((c) => isOffline(c));
    checks.push({
      id: "cameras",
      label: "Cameras Online",
      state: offlineState(down.map((c) => c.entity_id)),
      detail: down.length === 0
        ? `${countOf(cameras.length, "camera")} online.`
        : `${notAnswering(down.map((c) => c.entity_id), "offline")}.`,
      entityIds: down.map((c) => c.entity_id),
      opens: target("View Cameras", { title: "Cameras", icon: Cctv, entityIds: cameras.map((c) => c.entity_id) }),
    });
  }

  // ── Nothing broken and unresolved ────────────────────────────────────────
  // ⚠️ THE TITLE SAYS WHAT IS FOUND, NOT THE GOAL (owner, 2026-10-14): "No open faults or tickets" stood over "5 still
  // open" — the card contradicted itself. Failing, it counts both and says where each is dealt with.
  // counted per device, as Open issues and Tickets draw them, for this profile (attention.openWork)
  const { faults, tickets } = view.openWork;
  const open = { faults: faults.length, tickets: tickets.length, total: faults.length + tickets.length };
  const where = [open.faults ? "the faults in Inbox › Open Issues" : "", open.tickets ? "the tickets in Tickets" : ""].filter(Boolean);
  // ⚠️ ITS DEVICES, EACH ONCE (owner, 2026-11-05: "show the device pills concerned by either the Ticket or Faults, the
  // same way there is device pills for All devices reporting … never duplicate"): one per device card, the device its
  // card opens, as Open issues and Tickets draw one card per device; a whole-villa fault names no device, and neither
  // does one about a device hidden in the villa's system (its card opens nothing: architecture review item 7,
  // 2026-11-14, a pill named it and the faults link opened nothing)
  const found = new Set(faults.flatMap((c) => c.items.map((i) => i.source)));
  checks.push({
    id: "tickets",
    // a fault and the ticket it became are both unresolved (owner, 2026-10-14: faults become tickets)
    label: open.total === 0
      ? "No Open Faults or Tickets"
      // ⚠️ TWO KINDS, NEVER ONE INSIDE THE OTHER (owner, 2026-11-01): "0 detected faults (1 open ticket)" read a ticket
      // as a part of the faults
      : [open.faults ? countOf(open.faults, "Open Fault") : "", open.tickets ? `${countOf(open.tickets, "Ticket")} in Progress` : ""]
        .filter(Boolean).join(" · "),
    state: open.total === 0 ? "pass" : "warn",   // a fault is a warning, however many (owner, 2026-10-18)
    detail: open.total === 0 ? "No action required." : `Review ${where.join(" and ")}.`,
    sources: ISSUE_SOURCES.filter((s) => found.has(s)),
    entityIds: openDevices([...faults, ...tickets]),
    goes: [
      ...(open.faults ? [{ word: "faults", to: { place: "faults" as const, ids: openDevices(faults) } }] : []),
      ...(open.tickets ? [{ word: "tickets", to: { place: "tickets" as const } }] : []),
    ],
  });

  const room = recordsCheck(recordSizes);
  if (room) checks.push(room);

  return { ...tally(checks), availability: { total: devices.ids.length, offline,
    partly: partly.map((id) => ({ id, name: labelOf(id, entityMap, entities), parts: lostPartsLine(devices, id, entityMap, entities) })) } };
}

/** What needs fixing first (owner, 2026-12-28): failures, warnings, then what passed, each group in the order the checks
 *  are made. The page, the saved snapshot and the monthly recap read this one list. */
const WORST_FIRST: Record<CheckState, number> = { fail: 0, warn: 1, pass: 2 };

/** The checks, worst first, with their count and verdict: the worst state across them. */
function tally(made: ReadinessCheck[]): Pick<ReadinessResult, "checks" | "passed" | "total" | "overall"> {
  const checks = [...made].sort((a, b) => WORST_FIRST[a.state] - WORST_FIRST[b.state]);
  const overall: CheckState = checks.some((c) => c.state === "fail")
    ? "fail" : checks.some((c) => c.state === "warn") ? "warn" : "pass";
  return { checks, passed: checks.filter((c) => c.state === "pass").length, total: checks.length, overall };
}

/** The readiness a saved document prints (the snapshot, the monthly recap's §5): the page's without its page-only
 *  checks, counted and judged again. Pure. */
export function forDocuments(readiness: ReadinessResult): ReadinessResult {
  return readiness.checks.some((c) => c.pageOnly) ? { ...readiness, ...tally(readiness.checks.filter((c) => !c.pageOnly)) } : readiness;
}

/** A record's percent of its limit from which its check warns (owner, 2026-12-16: "turns amber past 75%"). Amber up to
 *  full, never a fail: no guest sees it, so it never makes the villa "Not ready". */
export const RECORD_WARN_PERCENT = 75;

/** "VESTA's records have room": every record that refuses a save once full (a record that drops its oldest never does),
 *  each with its size next to its limit, the ones from RECORD_WARN_PERCENT marked with how full they are (the add-on's
 *  percent, as the villa's sensor says it). None without the sizes (never a fail for not knowing). The page's only:
 *  the saved documents leave it out (forDocuments). Pure. */
export function recordsCheck(records: readonly RecordSize[] | null): ReadinessCheck | null {
  const kept = (records ?? []).filter((r) => !r.rolls && r.limit > 0);
  if (!kept.length) return null;
  const over = kept.filter((r) => r.percent >= RECORD_WARN_PERCENT);
  const sizes = kept.map((r) => `${r.name}: ${megabytes(r.bytes)} of ${megabytes(r.limit)}`
    + (r.percent >= RECORD_WARN_PERCENT ? `, ${r.percent}% full` : "")).join(" · ");
  return {
    id: "records",
    label: over.length ? `${countOf(over.length, "record")} near capacity` : "Record Storage Capacity",
    state: over.length ? "warn" : "pass",
    detail: over.length ? `${sizes}. A record that exceeds its limit can no longer be saved.` : `All records are within capacity. ${sizes}.`,
    pageOnly: true,
  };
}

/** Bytes in megabytes, as a person reads them: "3.1 MB", "4 MB", "under 0.1 MB". */
const megabytes = (bytes: number): string =>
  bytes > 0 && bytes < 100_000 ? "under 0.1 MB" : `${Number((bytes / 1_000_000).toFixed(1))} MB`;

/** A device the villa's system does not have, as a state: lost contact (contactOf), no reading. */
const lostDevice = (id: string): HassEntity =>
  ({ entity_id: id, state: "unavailable", attributes: {}, last_changed: "", last_updated: "", context: { id: "" } }) as unknown as HassEntity;

const target = (label: string, group: SummaryGroup | null): CheckTarget | undefined => group ? { label, group } : undefined;
