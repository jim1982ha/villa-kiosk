// src/messages/announcements.ts
// The villa's announcements: what its automations announce (the doorbell, an alarm, the weekly test), kept by the
// add-on (supervisor-proxy.py `/announcements`, ticket 13 of "One inbox", owner 2026-10-28). The add-on is the one
// listener; a page reads what it kept and waits on it for the next one, so a ring reaches every tablet the moment it
// is kept, with or without the VESTA Agent, whatever Telegram did with it.
//
// An announcement's text is the VESTA message layout (custom_templates/vesta_message.jinja, written by the Agent's
// message_format): "<b>title</b>\n<blockquote>text</blockquote>\n<blockquote><i>status (Owner and FM)</i></blockquote>"
// — or plain text when the layout is missing; one kept from before says whom in its title, or on a "To:" line
// (readLayout). Read here into its parts, never shown as HTML.

import { answerSaid } from "@/utils/storeSave";
import { CHAT_LANGUAGES } from "./recipients";
import { ingressPath } from "@/ha/ingress";
import { clockTime } from "@/utils/dateText";
import { fetchFeed, type FeedRead } from "./feed";
import { notDoneLine, storeSaveResult } from "@/utils/storeSave";
import type { FullScreenAnnouncement } from "@/config/AppConfig";
import AGENT_CONTRACT from "../../rootfs/usr/share/vesta/agent-contract.json" with { type: "json" };
import HA_COMMANDS from "../../rootfs/usr/share/vesta/ha-commands.json" with { type: "json" };

export interface Announcement {
  /** Its order in the add-on's store: a page asks for what came after the last one it holds. */
  seq: number;
  /** When the villa's system announced it (ISO). */
  at: string;
  /** When its first version arrived (ISO), the add-on's on a rewrite (supervisor-proxy.py _announcements_with): the one
   *  time of a villa visit's card, whatever step or press came after; absent on a record never rewritten. */
  since?: string;
  title: string;
  /** Who it is for, as the layout says it ("Owner and FM"; "Owner & FM" before 2027-01-02); empty when it does not (one
   *  role's message). Kept apart, on no screen: whom Telegram sent it to, never who is looking (owner, 2026-10-29). */
  to: string;
  text: string;
  /** The layout's bottom line ("⚠️ New alert", "✅ Cleared on 28/10/2026 14:05."); empty when there is none. */
  status: string;
  /** Its photos, the main one first (a visit's strongest signal's: "One visit, one story", owner 2026-11-06), each kept
   *  by the add-on (copied when it arrived; announcementPhotoUrl serves it) with its camera and time; none without, or
   *  for a profile that may not view cameras past the current notification (the add-on does not name them). */
  photos: AnnouncementPhoto[];
  /** What ties it to its rewrite (the add-on keeps one per key); null without one. */
  key: string | null;
  /** The buttons it offers (the doorbell's Unlock), label and command as the villa sent them: the Kiosk names no
   *  device and no command. None without a key: a press names its announcement by it. */
  buttons: AnnouncementButton[];
  /** Where it comes from: the villa's own announcement (none said), or VESTA's card as it stands on Telegram (ticket 25-27
   *  of "One inbox": the add-on's /vesta-messages). Two feeds number apart: `vesta` keeps their numbers apart here. */
  feed?: "vesta";
  /** VESTA's card: the Status lines above its bottom line (the history: alert sent, reminder, pressed…); none for the
   *  villa's own. */
  story?: string[];
  /** VESTA's card: the villa announcements it stands for (shown in their place): each an automation run, or an
   *  announcement's key (a visit's one announcement, replaced at each step). */
  takes?: string[];
  /** The villa's own: the automation run that announced it (the add-on reads it from the event). */
  run?: string;
  /** The villa's own visit card: its strongest step's device ("Test door") and that device's entity, the card's name
   *  and what it opens; absent on every other record, and on a visit card kept before 2.496.743. */
  device?: string;
  entityId?: string;
  /** The villa's own visit card: the visit record it names, where the add-on checks a press on its buttons (none
   *  named, as before the blueprint named it: no buttons offered). */
  record?: string;
  /** The villa's own visit card as its facts (the blueprint's `card`, kept by the add-on): what the tablet draws it from,
   *  as VESTA's card is drawn (messagesModel.villaFields). Absent on a card kept before, or sent by a blueprint that does
   *  not send them: its text is read then. */
  card?: VillaCardFields;
  /** It offered buttons once and was rewritten since (agent-contract.json `_asked`: the add-on stamps it): with none
   *  offered now, its question was answered or is over (messagesModel.placeOf). */
  asked?: boolean;
  /** VESTA's card: its alert's stage as its title says it ("new", "existing", "watch", "closed"); none without one. */
  vestaStage?: string;
  /** VESTA's card at a step that did not ring on Telegram (an escalation, a repeat, a close): no pop-up for it
   *  (messagesModel.afterRead). Absent: it rings. */
  quiet?: boolean;
  /** VESTA's report (ticket 20 of "One inbox"): the scheduled job that sent it (the morning digest, the weekly and monthly
   *  reports, the night check's message); listed under Reports, never as a notification. None for anything else. */
  report?: string;
  /** A report's page: the add-on's document id, opened in the document viewer (fmApi.documentUrl). */
  page?: string;
  /** VESTA's card: the line above its words ("🚨 …"), kept apart so a version in another language keeps it. */
  lead?: string;
  /** VESTA's card: the language its words are written in (a report names it; none said: English). */
  language?: string;
  /** VESTA's card: its words in other languages, by code (agent-contract.json vestaMessage `languages`): which one a
   *  tablet shows is that tablet's (inLanguage). */
  versions?: Record<string, LanguageVersion>;
}

/** A villa visit card's facts, as the villa's blueprint sends them (critical_presence_guard's `card`): its title, its
 *  stage (agent-contract.json stageMarks' keys), its bottom line as Telegram shows it without "monitoring until"
 *  ("⚠️ New alert", "✅ Done on Telegram at 07:12 by Jm"), its first send and until when it is monitored (ISO; empty: none
 *  said), its lines, the strongest step's room. */
export interface VillaCardFields { title: string; stage: string; status: string; since: string; until: string; lines: string[]; room: string }

/** One photo of an announcement: the add-on's id, the camera that took it (empty when the villa named none),
 *  when it was taken (ISO), and whether it is the visit's strongest step's (the VESTA Agent flags it: drawn larger). */
export interface AnnouncementPhoto { id: string; label: string; at: string; strongest?: boolean }

/** A photo row's order and its larger first tile (owner, 2026-11-07): the photo flagged strongest first and drawn
 *  larger, the others after it in time order; none flagged (an older card, the villa's own, one photo alone): the
 *  record's order, every tile alike. Pure: tests/oracles/announcements.mjs. */
export function photoOrder(photos: readonly AnnouncementPhoto[]): { photos: AnnouncementPhoto[]; big: boolean } {
  const top = photos.findIndex((p) => p.strongest === true);
  if (top < 0 || photos.length < 2) return { photos: [...photos], big: false };
  const rest = photos.filter((_, i) => i !== top)
    // ⚠️ BY THE MOMENT, NOT ITS TEXT (owner, 2026-11-20, #204): the villa writes some times in UTC, some in its own
    // zone, and "04:20+00:00" sorted before "12:19+08:00": a 12:20 photo stood before two of 12:19
    .map((p, i) => ({ p, i, t: p.at ? Date.parse(p.at) : NaN }))
    .sort((a, b) => (Number.isFinite(a.t) && Number.isFinite(b.t) ? a.t - b.t : 0) || a.i - b.i)
    .map(({ p }) => p);
  return { photos: [photos[top], ...rest], big: true };
}

/** One photo's words under it: its camera and its time ("Parking · 18:34"), the time alone when no camera is named.
 *  The same under a thumbnail and in the full-size view. Pure: tests/oracles/announcements.mjs. */
export function photoCaption(p: AnnouncementPhoto): string {
  return [p.label, p.at ? clockTime(p.at) : ""].filter(Boolean).join(" · ");
}

/** One of VESTA's cards in another language: its words, its bottom line, a report's page; each absent when VESTA holds
 *  it only as written. */
export interface LanguageVersion { body?: string; status?: string; page?: string }

export interface AnnouncementButton {
  label: string;
  /** What a press sends: the villa's own command (the doorbell's Unlock), or VESTA's "<kind>:<id>". */
  command: string;
  /** It acts (VESTA's kinds: agent-contract.json vestaMessage.buttonKinds): never offered to a guest. */
  acts?: boolean;
  /** The question asked first, in the tablet's one confirmation box (an approval: owner, 2026-10-28). */
  confirm?: string;
}

/** What may be pressed: a villa announcement, one of VESTA's messages, a turn of VESTA's conversation. */
export interface Pressable { seq: number; key: string | null; buttons: AnnouncementButton[]; feed?: "vesta" | "turn";
  /** VESTA's card's bottom line: its step (versionOf). */
  status?: string }

/** One version of a record, the ONE identity a press and a read are kept by (architecture review, 2026-10-30): VESTA's
 *  card by its key and its step (its bottom line) — a quiet rewrite (a title retouched, its words translated) is the
 *  same card, a new step (a reminder, a decision) a new one; any other record by its key and number. A press kept by
 *  number was forgotten at a quiet rewrite, and Approve could be pressed again. Pure. */
export const versionOf = (a: Pressable): string =>
  // VESTA's card spelled as the tablets already keep what they read (`v:` + key @ step): no card turns unread again
  a.feed === "vesta" ? `v:${a.key}@${a.status ?? ""}` : `${a.feed ?? "villa"}:${a.key}@${a.seq}`;

/** Each of VESTA's button kinds' rules for the tablet, read from the agreement both sides read. */
const BUTTON_KINDS = AGENT_CONTRACT.vestaMessage.buttonKinds as Record<string, { acts?: boolean; confirm?: string }>;

/** VESTA's buttons as a record carries them ([{label, kind, id}]), with their kind's rules; a malformed one left out.
 *  ONE reading for its messages and its conversation's turns (ticket 22 of "One inbox"). Pure. */
export function vestaButtons(raw: unknown): AnnouncementButton[] {
  return (Array.isArray(raw) ? raw : []).flatMap((b): AnnouncementButton[] => {
    const r = b && typeof b === "object" ? (b as Record<string, unknown>) : {};
    if (![r.label, r.kind, r.id].every((x) => typeof x === "string" && x)) return [];
    const rules = BUTTON_KINDS[r.kind as string];
    return [{ label: r.label as string, command: `${r.kind}:${r.id}`, acts: rules?.acts ?? true,
      ...(rules?.confirm ? { confirm: rules.confirm } : {}) }];
  });
}

/** ⚠️ THE ONE RULE OF WHO IS OFFERED A BUTTON (owner, 2026-10-29: "consistently", "DRY"): every profile the villa's own
 *  (the doorbell's Unlock) and VESTA's that do not act (Continue); one that acts, only a profile that may act (`mayAct`:
 *  the owner, the facility manager — a guest gets answers only). The same wherever a record shows (owner, 2026-10-29: an
 *  alert's Done · Need help on its notice, its card and its issue alike). Read by every screen that draws buttons. Pure. */
export function offeredButtons(buttons: readonly AnnouncementButton[], mayAct: boolean): AnnouncementButton[] {
  return buttons.filter((b) => !b.acts || mayAct);
}

/** Where a problem is: raised, still open, cleared. null: the announcement says none (a weekly test, a digest). */
type Stage = "new" | "existing" | "closed";

/** The mark the layout writes before a stage's status, READ FROM THE AGREEMENT (agent-contract.json `stageMarks`, the
 *  one list the VESTA Agent writes them from and generates the villa's template with; review Q 3, 2026-10-28: this
 *  was a hand-made copy, so a mark changed on the Agent's side read a cleared alarm as new here). The longest first:
 *  a mark that opens with another is read as itself. Both ends — watch (cleared, still watched) and closed — are "closed" here: a problem that
 *  ended; a stage this build does not know is not read. Every source that fires the announcement writes these marks only with a stage (research 01 of "One inbox"). */
const AS_STAGE: Record<string, Stage> = { new: "new", existing: "existing", watch: "closed", closed: "closed" };
const STAGE_MARKS: readonly [string, Stage][] = (Object.entries(AGENT_CONTRACT.stageMarks) as [string, string][])
  .flatMap(([stage, mark]): [string, Stage][] => (AS_STAGE[stage] ? [[mark, AS_STAGE[stage]]] : []))
  .sort(([x], [y]) => y.length - x.length);

/** A bottom line's words without its stage's mark ("⚠️ New alert" → "New alert"): where a screen says the stage by
 *  colour (a card's state line, cockpitCard.toldState). Pure. */
export function statusWords(status: string): string {
  const mark = STAGE_MARKS.find(([m]) => status.startsWith(m))?.[0];
  return (mark ? status.slice(mark.length) : status).trim();
}

/** An announcement's stage, read from its bottom line; null without one. Pure: tests/oracles/announcements.mjs. */
export function stageOf(status: string): Stage | null {
  return STAGE_MARKS.find(([mark]) => status.startsWith(mark))?.[1] ?? null;
}

/** An alert's stage as every screen reads it — ⚠️ ONE READER (owner, 2026-10-28: "the same code … consistently"): VESTA's
 *  card says it (its title's word: new, existing, watch, closed); the villa's own message by its bottom line's mark
 *  (stageOf: both ends read "closed"). null: no stage (a weekly test, a ring not answered). */
type AlertStage = keyof typeof AGENT_CONTRACT.stageMarks;
const STAGES = Object.keys(AGENT_CONTRACT.stageMarks) as AlertStage[];

export function alertStage(a: Announcement): AlertStage | null {
  if (a.feed === "vesta") return STAGES.find((s) => s === a.vestaStage) ?? null;
  return stageOf(a.status);
}

/** An alert that is over: watched after it cleared, or closed — parked in Watch or Closed, never unread. */
const isOver = (a: Announcement): boolean => {
  const s = alertStage(a);
  return s === "watch" || s === "closed";
};

/** VESTA's card key of alert number `n` (agent-contract.json vestaMessage.incidentKey: the form the Agent writes). */
export const incidentKey = (n: number): string =>
  String(AGENT_CONTRACT.vestaMessage.incidentKey).replace("{number}", String(n));

/** What "Full-screen announcements" offers (Settings › Messages): each title the add-on keeps, once, in order, without
 *  the ones already `picked`. The villa's own words, never named in code. Pure: tests/oracles/announcements.mjs. */
export function announcedTitles(kept: readonly Announcement[], picked: readonly string[]): string[] {
  const had = picked.map((t) => titleAlone(t).title);
  return [...new Set(kept.map((a) => a.title))].filter((t) => t && !had.includes(t)).sort((x, y) => x.localeCompare(y));
}

/** How long a new announcement stays on screen as a notice: the notices' one time (components/hud/Notice "passes"). */
export const ANNOUNCEMENT_NOTICE_MS = 10_000;
/** How long a short confirmation stays ("Motion detected · Kitchen", "Saved": Notice "short"). ⚠️ KEPT AT 3.5s, NOT
 *  THE 10s ABOVE (architecture review, 2026-12-06, asked: "should a sensor's passing notice and "Saved" keep their
 *  short 3.5s, or take the 10s every other notice has?", not yet answered): the time they always had, now said here. */
export const SHORT_NOTICE_MS = 3_500;
/** The settings that decide how an announcement shows (AppConfig, Settings › Messages › "Full-screen announcements":
 *  the first the villa's, the second this tablet's). */
export interface ShowSettings {
  /** The announcements the owner picked to take the whole screen, each with its own seconds; empty by default. */
  fullScreen: readonly FullScreenAnnouncement[];
  /** Whether this tablet lets one take the screen ("Full screen on this tablet"). */
  ringsFullScreen: boolean;
}

/** How an announcement shows: full screen first for `fullScreenMs` (null: not full screen), else a notice for
 *  `noticeMs`. */
interface HowShown { fullScreenMs: number | null; noticeMs: number }

/**
 * How a new announcement shows (ticket 16 of "One inbox", owner 2026-10-28). ⚠️ EVERY NOTICE GOES BY ITSELF AFTER
 * ANNOUNCEMENT_NOTICE_MS, ONE TIME FOR ALL (owner, 2026-10-29: "this pill shall remain few seconds also, similarly to
 * other notification pills … consistently and centrally defined … once the timer expires the pill shall disappear and
 * the user will find the same card in the Cockpit"): one offering buttons (the doorbell's Unlock, an approval) too —
 * its card keeps them in the Inbox. A title the owner picked takes the whole screen instead, for ITS OWN seconds (owner,
 * 2026-11-03), on a tablet that allows it, and then goes (no notice after it). A cleared one, or a `rewrite` of one
 * already shown (a ring answered, timed out), never takes the screen again: it would hold the screen a second time. Pure:
 * tests/oracles/announcements.mjs.
 */
export function noticeFor(a: Announcement, s: ShowSettings, { rewrite = false } = {}): HowShown {
  // a title picked before 2027-01-02 may hold the roles ("🔔 Visitor at Gate A, Owner & FM"): the same announcement
  const picked = s.fullScreen.find((f) => titleAlone(f.title).title === a.title);
  const full = picked && s.ringsFullScreen && !rewrite && !isOver(a);
  return full ? { fullScreenMs: picked.seconds * 1000, noticeMs: 0 } : { fullScreenMs: null, noticeMs: ANNOUNCEMENT_NOTICE_MS };
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

/** Text with its tags removed and its entities read, each line trimmed. */
function plain(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, name: string) => {
      if (name[0] === "#") {
        const code = name[1] === "x" || name[1] === "X" ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : all;
      }
      return ENTITIES[name.toLowerCase()] ?? all;
    })
    .split("\n").map((l) => l.trim()).filter(Boolean).join("\n");
}

/** ⚠️ A CARD'S WORDS NEVER SAY "WHAT TO DO" (owner, 2026-12-18: "in all cards: remove the redundant line `What to do:...`
 *  … as this is useless information"): the VESTA Agent wrote it under its alerts and on its faults' notes until the
 *  release that stopped (2026-12-18); messages and notes stored by it, and Agents not yet updated, still carry it. Its
 *  line is left out of text the Agent or the villa wrote: a message read here, an Agent fault's note
 *  (fm/faultNotes ticketNote). Never a person's own words. Pure: tests/oracles/announcements.mjs drives it. */
export function cardWords(text: string): string {
  return text.split("\n").filter((l) => !/^\s*What to do:\s/.test(l)).join("\n");
}

/** The words a message's layout is read back by, READ FROM THE AGREEMENT (agent-contract.json `layout`, owner,
 *  2026-11-26: the Agent writes them, so a word changed there is read here with no copy to follow). */
const escaped = (w: string): string => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const STATUS_LINE = new RegExp(`\\n\\s*${escaped(AGENT_CONTRACT.layout.status)}\\s*\\n`);
const TO_LINE = new RegExp(`^\\s*${escaped(AGENT_CONTRACT.layout.to)}\\s*(.*)$`, "m");

/** A role as a message names it, in any of its words; roles joined in today's form and the one before. */
const ROLE_NAMES = [...new Set(Object.values(AGENT_CONTRACT.profiles as Record<string, unknown>).flatMap((p) => {
  const r = p && typeof p === "object" ? (p as { label?: unknown; short?: unknown }) : {};
  return [r.label, r.short].filter((w): w is string => typeof w === "string" && w !== "");
}))].map(escaped).join("|");
const JOINED = `(?:${ROLE_NAMES})(?:(?:${escaped(AGENT_CONTRACT.layout.and)}|${escaped(AGENT_CONTRACT.layout.andBefore)})(?:${ROLE_NAMES}))`;
/** ", Owner & FM" at a title's end (before 2027-01-02; "digest", "log": a priority that reaches nobody, dropped). */
const TITLE_ROLES = new RegExp(`, (${JOINED}*|digest|log)$`);
/** " (Owner and FM)" at a bottom line's end, before its full stop: several roles, never the "(Owner)" who pressed before. */
const LAST_ROLES = new RegExp(` \\((${JOINED}+)\\)(\\.?)$`);
const RECIPIENTS_LINE = new RegExp(`^${escaped(AGENT_CONTRACT.layout.recipients)}\\s*(${JOINED}+)$`);

/** A title without the state and the roles the layout wrote after it, and those roles: "🔔 Visitor at Gate A, Closed",
 *  "🔔 Visitor at Gate A, Owner & FM (closed)" → "🔔 Visitor at Gate A". Pure: tests/oracles/announcements.mjs. */
export function titleAlone(title: string): { title: string; to: string } {
  const { closed, closedBefore } = AGENT_CONTRACT.layout;
  const end = [closed, closedBefore].find((w) => title.endsWith(w));
  const said = end ? title.slice(0, -end.length) : title;
  const to = TITLE_ROLES.exec(said);
  return { title: to ? said.slice(0, to.index) : said, to: to ? to[1] : "" };
}

/** A bottom line without its recipients, and them ("Cleared at 19:05 (Owner and FM)." → "Cleared at 19:05."). */
function lastLine(line: string): { status: string; to: string } {
  const whole = RECIPIENTS_LINE.exec(line);
  if (whole) return { status: "", to: whole[1] };
  const m = LAST_ROLES.exec(line);
  return m ? { status: line.slice(0, m.index) + m[2], to: m[1] } : { status: line, to: "" };
}

/** An announcement's text read into its parts, in the form of any date: whom in the bottom line (since 2027-01-02), in
 *  the title (since 2026-12-08) or on a "To:" line, its bottom line the last quote in italics or what follows "Status:".
 *  Pure: tests/oracles/announcements.mjs drives it. */
export function readLayout(message: string): Pick<Announcement, "title" | "to" | "text" | "status"> {
  const [head, tail = ""] = message.split(STATUS_LINE);
  const title = /<b>([\s\S]*?)<\/b>/i.exec(head);
  if (!title) {
    // The plain text an automation sends when the layout is missing: its first line is its title.
    const [first = "", ...rest] = plain(message).split("\n");
    return { title: first, to: "", text: cardWords(rest.join("\n")), status: "" };
  }
  const to = TO_LINE.exec(head.replace(title[0], ""));
  const raw = [...head.matchAll(/<blockquote[^>]*>([\s\S]*?)<\/blockquote>/gi)].map((m) => m[1]);
  const italic = !tail && raw.length > 0 && /^\s*<i>/i.test(raw[raw.length - 1]) ? plain(raw.pop()!) : "";
  const named = titleAlone(plain(title[1])), last = named.to || to ? { status: italic, to: "" } : lastLine(italic);
  return { title: named.title, to: to ? plain(to[1]) : named.to || last.to,
    text: cardWords(raw.map(plain).filter(Boolean).join("\n")), status: tail ? plain(tail) : last.status };
}

/** ⚠️ A MESSAGE'S CARD: ITS NAME, THEN THE REST (owner, 2026-11-05): VESTA's title is a sentence or two; its card's strip
 *  names it by the FIRST sentence, its first line says the rest ("The Example House, devices offline on 04/11/2026 08:56. All
 *  back to normal." → "The Example House, devices offline on 04/11/2026 08:56" | "All back to normal."). A sentence ends at a
 *  period followed by a space or the end ("05/11/2026." ends one), never inside a number ("2.5"). A view of the stored
 *  title, which stays as it came. Pure: tests/oracles/announcements.mjs drives it. */
export function titleSentences(title: string): { name: string; rest: string } {
  const t = title.trim();
  const end = /^([\s\S]*?[^.\s])\.(?=\s|$)/.exec(t);
  if (!end) return { name: t, rest: "" };
  return { name: end[1].trim(), rest: t.slice(end[0].length).trim() };
}

const PHOTO_ID = /^[0-9a-f]{32}\.(?:jpg|png)$/;

/** The add-on's kept buttons ([[label, command], …] per row), in one list; a malformed one left out. */
function buttonsOf(raw: unknown): AnnouncementButton[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((row) => (Array.isArray(row) ? row : []))
    .filter((b): b is [string, string] => Array.isArray(b) && b.length === 2 && typeof b[0] === "string"
      && typeof b[1] === "string" && b[0].trim() !== "" && b[1] !== "")
    .map(([label, command]) => ({ label, command }));
}

/** One stored record, narrowed to what this build shows; null for anything it cannot. */
export function parseAnnouncement(raw: unknown): Announcement | null {
  const r = numbered(raw);
  if (!r || typeof r.message !== "string") return null;
  const parts = readLayout(r.message);
  if (!parts.title && !parts.text) return null;
  const key = typeof r.key === "string" && r.key ? r.key : null;
  return {
    seq: r.seq, at: atOf(r), ...parts, photos: photosOf(r), key,
    buttons: key ? buttonsOf(r.buttons) : [],
    ...(typeof r.run === "string" && r.run ? { run: r.run } : {}),
    ...(r.asked === true ? { asked: true } : {}),
    ...(typeof r.since === "string" && r.since ? { since: r.since } : {}),
    ...(typeof r.device === "string" && r.device.trim() ? { device: r.device.trim() } : {}),
    ...(typeof r.entity_id === "string" && r.entity_id ? { entityId: r.entity_id } : {}),
    ...(typeof r.record === "string" && r.record ? { record: r.record } : {}),
    ...(cardOf(r.card) ? { card: cardOf(r.card)! } : {}),
  };
}

/** A kept record's `card` (VillaCardFields), read; undefined when it is not one (a stage this build does not know, no
 *  title): its text is read then. */
function cardOf(raw: unknown): VillaCardFields | undefined {
  const c = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
  if (!c || !str(c.title) || !(STAGES as string[]).includes(str(c.stage))) return undefined;
  return { title: str(c.title), stage: str(c.stage), status: str(c.status), since: str(c.since), until: str(c.until),
    lines: strings(c.lines).map((l) => l.trim()).filter(Boolean), room: str(c.room) };
}

/** A stored record of either feed with its number; null for anything else. */
function numbered(raw: unknown): (Record<string, unknown> & { seq: number }) | null {
  const r = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : null;
  return r && typeof r.seq === "number" && Number.isInteger(r.seq) ? (r as Record<string, unknown> & { seq: number }) : null;
}
const atOf = (r: Record<string, unknown>) => (typeof r.at === "string" ? r.at : "");
/** A record's `photos` ([{id, label, at}], the main one first), each whose id is one of the add-on's; any other left out. */
const photosOf = (r: Record<string, unknown>): AnnouncementPhoto[] => (Array.isArray(r.photos) ? r.photos : [])
  .flatMap((p): AnnouncementPhoto[] => {
    const o = p && typeof p === "object" ? (p as Record<string, unknown>) : {};
    return typeof o.id === "string" && PHOTO_ID.test(o.id)
      ? [{ id: o.id, label: typeof o.label === "string" ? o.label.trim() : "", at: typeof o.at === "string" ? o.at : "",
          ...(o.strongest === true ? { strongest: true } : {}) }] : [];
  });

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && x !== "") : []);

/**
 * One of VESTA's cards as the add-on keeps it (agent-contract.json `vestaMessage`), read as an announcement so every
 * screen draws it the way it draws the villa's: its title as Telegram heads it ("#91-P2, New"), whom it is for, its alert's
 * words, its Status story and bottom line, its snapshot, its buttons (ticket 22 of "One inbox": pressed on the
 * tablet as on Telegram, vestaButtons). null for anything this build cannot read. Pure: tests/oracles/messages_model.mjs.
 */
export function parseVestaMessage(raw: unknown): Announcement | null {
  const r = numbered(raw);
  if (!r || typeof r.key !== "string" || !r.key) return null;
  const lines = strings(r.status);
  const lead = typeof r.lead === "string" && r.lead.trim() ? r.lead : undefined;
  const text = withLead(lead, r.body);
  const versions = versionsOf(r.languages);
  const title = typeof r.title === "string" ? r.title : "";
  if (!title && !text && !lines.length) return null;
  return {
    seq: r.seq, at: atOf(r), title, to: typeof r.to === "string" ? r.to : "", text,
    status: lines[lines.length - 1] ?? "", story: lines.slice(0, -1), photos: photosOf(r),
    key: r.key, buttons: vestaButtons(r.buttons), feed: "vesta", takes: strings(r.takes),
    ...(r.asked === true ? { asked: true } : {}),
    ...(r.quiet === true ? { quiet: true } : {}),
    ...(typeof r.stage === "string" && r.stage ? { vestaStage: r.stage } : {}),
    ...(typeof r.report === "string" && r.report ? { report: r.report } : {}),
    ...(typeof r.page === "string" && r.page ? { page: r.page } : {}),
    ...(lead ? { lead } : {}),
    ...(typeof r.language === "string" && r.language ? { language: r.language } : {}),
    ...(versions ? { versions } : {}),
  };
}

/** A card's words under its lead line (cardWords: no "What to do"). */
const withLead = (lead: string | undefined, body: unknown): string =>
  cardWords([lead, body].filter((x): x is string => typeof x === "string" && x.trim() !== "").join("\n"));

/** The `languages` of a stored card, read: each version's words, its bottom line (the last of its `status`), its page. */
function versionsOf(raw: unknown): Record<string, LanguageVersion> | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const out: Record<string, LanguageVersion> = {};
  for (const [code, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!/^[a-z]{2,3}(-[A-Za-z]{2,4})?$/.test(code) || !v || typeof v !== "object") continue;
    const w = v as Record<string, unknown>;
    const status = strings(w.status);
    const one: LanguageVersion = {
      ...(typeof w.body === "string" && w.body.trim() ? { body: w.body } : {}),
      ...(status.length ? { status: status[status.length - 1] } : {}),
      ...(typeof w.page === "string" && w.page ? { page: w.page } : {}),
    };
    if (Object.keys(one).length) out[code] = one;
  }
  return Object.keys(out).length ? out : undefined;
}

/** The language a tablet reads when nobody picked one (Settings › Messages): English. */
export const DEFAULT_TABLET_LANGUAGE = "en";

/**
 * `a` as THIS tablet reads it: VESTA's card in `lang` when VESTA holds its words in it (its words under the same lead
 * line, its bottom line, a report's page; each kept as written where that version has none), else as written. The
 * villa's own announcements are always as written. ⚠️ ONE PICK (ticket 28 of "One inbox", owner 2026-10-30: "do this
 * now"): every screen that shows VESTA's words reads the provider's records (AnnouncementsContext), picked here once —
 * the notice, the Inbox's cards, Notifications, Reports and their pages. Pure: tests/oracles/announcements.mjs.
 */
export function inLanguage(a: Announcement, lang: string): Announcement {
  if (a.feed !== "vesta" || lang === (a.language ?? DEFAULT_TABLET_LANGUAGE)) return a;
  const v = a.versions?.[lang];
  if (!v) return a;
  return {
    ...a, language: lang,
    ...(v.body !== undefined ? { text: withLead(a.lead, v.body) } : {}),
    ...(v.status !== undefined ? { status: v.status } : {}),
    ...(v.page !== undefined ? { page: v.page } : {}),
  };
}

/** The languages a tablet may read VESTA's cards in: English, then each language a chat gets VESTA's messages in
 *  (the menu beside it under Who gets the messages, `chatLanguages`), each once. ⚠️ THE CHATS', NOT THE CARDS'
 *  (owner, 2026-11-03: "i still don't understand the difference"): the cards kept from before still held languages no
 *  chat gets any more, and the menu offered them beside a list where every chat was English. */
export function tabletLanguages(chatLanguages: Readonly<Record<string, string>>): string[] {
  const codes = new Set(Object.values(chatLanguages));
  codes.delete(DEFAULT_TABLET_LANGUAGE);
  return [DEFAULT_TABLET_LANGUAGE, ...[...codes].sort()];
}

/** A language's name, in English ("fr" → "French"): the agreement's (the chats' menu, CHAT_LANGUAGES), else the
 *  browser's own names, the code itself where it has none (an older iPad without Intl.DisplayNames). */
export function languageName(code: string): string {
  if (code in CHAT_LANGUAGES) return CHAT_LANGUAGES[code];
  try {
    const names = typeof Intl !== "undefined" && "DisplayNames" in Intl
      ? new Intl.DisplayNames(["en"], { type: "language" }) : null;
    return names?.of(code) ?? code.toUpperCase();
  } catch {
    return code.toUpperCase();
  }
}

/** VESTA's cards, a read of the add-on's feed (messages/feed), as the announcements are read. */
export const fetchVestaMessages = (after: number | null, stop: AbortSignal, atOnce?: boolean): Promise<FeedRead<Announcement> | null> =>
  fetchFeed("vesta-messages", "messages", parseVestaMessage, after, stop, atOnce);

/** Where the add-on serves one of an announcement's photos (its id). */
export const announcementPhotoUrl = (id: string): string => ingressPath(`announcement-photo/${id}`);

/** What became of a press: the villa's system has it; the button is no longer offered (the ring was answered, opened
 *  at the gate, or timed out); not sent. */
export type PressOutcome = "sent" | "withdrawn" | "failed";

/** The words under a pressed button. */
export const PRESS_SAID: Record<PressOutcome, string> = {
  sent: "Sent",
  withdrawn: "No Longer Available",
  failed: "Send Failed, Retry",
};

/** A row of buttons after its presses: the buttons still offered, and what the row says.
 *  ⚠️ THE CHOICE, NOT THE BUTTONS (owner, 2026-10-30: "No, thanks" pressed in the conversation left both buttons, the
 *  pressed one greyed, and "No, thanks" said again beside them — "i expected the button to disappear, and to update to
 *  the selected choice"): once a press is accepted, the row is the choice alone, "✓ No, thanks", with the answer when
 *  it says more than the label ("✓ Unlock · Sent"); a button no longer offered says so; while one is being sent the
 *  buttons stay, that one disabled; a failed press gives them back with "Not sent, try again". Every row of buttons
 *  (the notice, its full screen, the Inbox's card, VESTA's conversation) is drawn from this. Pure. */
export function pressedRow<B extends { command: string; label: string }>(buttons: readonly B[],
  presses: Readonly<Record<string, PressOutcome | "sending">>, answer?: string, why?: string): { buttons: readonly B[]; said: string | null } {
  const chosen = [...buttons].reverse().find((b) => presses[b.command] === "sent" || presses[b.command] === "withdrawn");
  if (chosen && presses[chosen.command] === "withdrawn") return { buttons: [], said: PRESS_SAID.withdrawn };
  if (chosen) {
    const more = answer && answer.trim() !== chosen.label.trim() ? answer : answer ? "" : PRESS_SAID.sent;
    return { buttons: [], said: `✓ ${chosen.label}${more ? ` · ${more}` : ""}` };
  }
  const failed = buttons.some((b) => presses[b.command] === "failed");
  // a failed press says the add-on's reason when it gave one (`why`: presses.whyFailed), else "Not sent, try again"
  return { buttons, said: answer || (failed ? why ?? PRESS_SAID.failed : null) };
}

/** What a press came to: its outcome, and — one of VESTA's buttons — its number, which VESTA's short answer names. */
export interface PressResult { outcome: PressOutcome; press?: number; /** the add-on's reason, when it gave one */ said?: string }

/** ⚠️ ONE DOOR PER KIND OF RECORD, CHOSEN HERE (ticket 22 of "One inbox"): the villa's own buttons go to its press event
 *  (/announcement-press), VESTA's — a message's or a conversation turn's — to VESTA (/vesta-press, kept for it as a
 *  question is). Every screen presses through this. `send` is backendFetch (a check passes its own). */
/** Where each kind of record's presses go: one row per kind, so a kind added to Pressable without its door fails the
 *  type check, never goes to VESTA by default (architecture review, 2026-10-30). */
const PRESS_DOORS: Record<NonNullable<Pressable["feed"]> | "villa", string> = {
  villa: "announcement-press", vesta: "vesta-press", turn: "vesta-press",
};

export function pressOf(
  a: Pressable, command: string, send: (url: string, init: RequestInit) => Promise<Pick<Response, "ok" | "status"> & { json?: () => Promise<unknown> }>,
): Promise<PressResult> {
  return a.key ? pressAt(PRESS_DOORS[a.feed ?? "villa"], a.key, command, send)
    : Promise.resolve({ outcome: "failed" });
}

async function pressAt(
  door: string, key: string, command: string,
  send: (url: string, init: RequestInit) => Promise<Pick<Response, "ok" | "status"> & { json?: () => Promise<unknown> }>,
): Promise<PressResult> {
  try {
    const r = await send(ingressPath(door), {
      method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ key, command }),
    });
    if (!r.ok) {
      if (r.status === 409) return { outcome: "withdrawn" };
      const said = await answerSaid(r);       // "VESTA is not running.", "Too many at once: wait a minute."
      return said ? { outcome: "failed", said } : { outcome: "failed" };
    }
    const body = r.json ? ((await r.json().catch(() => null)) as { press?: unknown } | null) : null;
    return { outcome: "sent", ...(typeof body?.press === "number" ? { press: body.press } : {}) };
  } catch {
    return { outcome: "failed" };
  }
}

/** ⚠️ THE VILLA'S OWN VISIT CARD'S BUTTONS (owner, 2026-11-07, VESTA away: the tablet's copy of the villa's card had
 *  none while Telegram had Done · Not a problem · Open Ticket · Need help): ha-commands.json `visitPress`, the button
 *  kinds of every card ↔ the villa's options, and the key a visit card is known by. */
export const VISIT_PRESS = HA_COMMANDS.visitPress as { keyPrefix: string; options: Record<string, string> };

/** Press `option` of the villa's visit card `key` (its announcement's): the add-on fires the villa's one visit event,
 *  stamped with this session's profile, only for the visit still open (/visit-press). `send` is backendFetch. */
export const pressVisit = (key: string, option: string,
  send: (url: string, init: RequestInit) => Promise<Pick<Response, "ok" | "status"> & { json?: () => Promise<unknown> }>,
): Promise<PressResult> => pressAt("visit-press", key, option, send);

/** Erase kept message `a` with a one-shot superadmin authorisation (held on its row, then the code: owner,
 *  2026-10-29). Null once the add-on removed it: every page then drops it at its next read (feed `kept`). Else what
 *  the screen says, with its true cause (utils/storeSave notDoneLine, as a Facility record's delete).
 *  ⚠️ IT ANSWERED true / false AND NOBODY READ IT (owner, 2026-11-10: a save that did not happen says so): the code
 *  was taken, the card stayed, and nothing was said. `send` is backendFetch (a check passes its own). */
export async function eraseMessage(
  a: Announcement, elevation: string,
  send: (url: string, init: RequestInit) => Promise<Pick<Response, "ok" | "status"> & { json?: () => Promise<unknown> }>,
): Promise<string | null> {
  const not = (reason: "refused" | "transport", message?: string) => notDoneLine({ ok: false, reason, message }, "deleted");
  try {
    const r = await send(ingressPath("message-erase"), {
      method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ feed: a.feed === "vesta" ? "vesta" : "villa", seq: a.seq, elevation }),
    });
    // ⚠️ ALREADY GONE IS DONE (owner, 2026-12-18: "the server could not be reached" while the card was deleted):
    // its 404 says no such message is kept any more, which is what was asked
    if (r.status === 404) return null;
    // read as every store write's answer is (utils/storeSave): the add-on's NO with its reason, else not reached
    const said = await storeSaveResult({ ok: r.ok, status: r.status, json: r.json ?? (async () => ({})) });
    if (said.ok) return null;
    return "refused" in said ? not("refused", said.message) : not("transport");
  } catch {
    return not("transport");
  }
}

/** The kept announcements, a read of the add-on's feed (messages/feed); with `after`, only newer ones, the add-on
 *  waiting for one to come. null = not reached. */
export const fetchAnnouncements = (after: number | null, stop: AbortSignal, atOnce?: boolean): Promise<FeedRead<Announcement> | null> =>
  fetchFeed("announcements", "announcements", parseAnnouncement, after, stop, atOnce);
