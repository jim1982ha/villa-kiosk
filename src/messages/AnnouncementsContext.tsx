// src/messages/AnnouncementsContext.tsx
// The page's ONE watch on the add-on's announcements (ticket 17 of "One inbox"): what it keeps, for the Cockpit's
// Notifications, and what just came, for the notice (components/hud/AnnouncementNotice). They were the notice's own
// watch, which threw the list away; two watches would read the add-on twice and could disagree. It also holds what
// this tablet has seen (ticket 18; since 2026-10-31 everything kept when the Cockpit opens), for the unread mark on the robot, the gear and the menu's Cockpit row,
// and what became of each button pressed (review Q 2), whichever screen it was pressed on.

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore,
  type ReactNode } from "react";
import { backendFetch } from "@/auth/sessionLost";
import { readJson, writeJson } from "@/utils/storedJson";
import { sameData } from "@/utils/sameData";
import { busy } from "@/utils/busyMark";
import { setHeld } from "@/utils/heldCounts";
import { fetchAnnouncements, fetchVestaMessages, inLanguage, pressOf, type Announcement, type Pressable } from "./announcements";
import { useConfig } from "@/config/ConfigContext";
import { wakeablePause } from "@/utils/deviceWake";
import { watchFeed, type FeedRead } from "./feed";
import { afterRead, caseHome, cardOfMessage, cockpitButtonOf, messagePlaces, readAtOpening, shownTogether, type CaseAsk, type CaseHome, type CockpitButton, type MessagesFilter } from "./messagesModel";
import { useProfile } from "@/auth/ProfileContext";
import { doorsFor } from "@/auth/doors";
import type { CardView } from "@/config/cockpitCard";
import { pressesOf, type PressState, type Presses } from "./presses";
import { useCockpitIssues } from "@/components/cockpit/useVillaAttention";
import type { CockpitIssues } from "@/config/cockpitIssues";

/** What this tablet has seen (messagesModel.readAtOpening): per tablet, so in this browser's storage. Private
 *  mode or a full store keeps it for the page only: storedJson never throws. */
const READ_KEY = "villa-kiosk:messages-read";
const isIds = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === "string");

interface Announcements {
  /** What the tablet lists (messagesModel.shownTogether): VESTA's cards and the villa's announcements none of them
   *  took over, a ring and its rewrite one, oldest first. */
  kept: Announcement[];
  /** The villa's own announcements only, everything the add-on keeps ("Full-screen announcements" offers their titles). */
  villa: Announcement[];
  /** Whether the add-on has answered once: until then `kept` is empty because nothing was read yet. */
  loaded: boolean;
  /** Whether both feeds have answered: until then what is unread is not known. */
  complete: boolean;
  /** What came since the page opened, the latest read's (messagesModel.afterRead), each saying whether it rewrites one
   *  the page held; `n` counts the reads, so the same ones are shown once. */
  fresh: { arrived: { announcement: Announcement; rewrite: boolean }[]; n: number } | null;
}

interface AnnouncementsAndUnread extends Announcements {
  /** How many kept announcements this tablet has not seen yet (messagesModel.messagePlaces). */
  unread: number;
  /** How many of them are VESTA's reports (Messages opens on Reports when they are all the unread). */
  unreadReports: number;
  /** How many of them are rings and visits waiting (Messages opens on Visits for them). */
  unreadVisits: number;
  /** What the top bar's Cockpit button says (messagesModel.cockpitButtonOf): the open issues Messages lists, the villa's
   *  own alerts among them, the visits waiting and the tickets in progress; its badge is the Issues and Visits filters'
   *  counts added up. */
  cockpit: CockpitButton;
  /** The filter the top bar's Cockpit button opens on (messagePlaces `start`): Issues, Visits when only visits wait. */
  inboxStart: MessagesFilter;
  /** Where a case's card lives for this profile (messagesModel.caseHome), asked before every move to it: a notice's
   *  Open, a link, a device window's warning and links, a readiness check's word. */
  homeOf: (ask: CaseAsk) => CaseHome | null;
  /** What waits, each its one card: the open issues, then the visits waiting that are cards (a device window's
   *  warning: DeviceWindowPieces). */
  waitingCards: CardView[];
  /** The Cockpit opened: everything kept now is read on this tablet (messagesModel.readAtOpening), or once both feeds
   *  have answered; what it returns says it closed. */
  opened: () => () => void;
  /** The page's one record of presses (messages/presses). */
  presses: Presses;
  /** The card the Cockpit draws for a message (messagesModel.cardOfMessage), null for a plain notification: its
   *  notice over the villa draws that card's head. */
  cardOf: (a: Announcement) => CardView | null;
  /** The Cockpit's issues for this profile (useCockpitIssues), read once for the page: Messages draws these. */
  issues: CockpitIssues;
}

/** One feed's records on the page and the latest read's arrivals (messagesModel.afterRead). */
export interface FeedState { kept: Announcement[]; loaded: boolean; fresh: Announcements["fresh"] }
export const NO_FEED: FeedState = { kept: [], loaded: false, fresh: null };

/** What one read changes on the page (messagesModel.afterRead): what it holds, and what arrived with it. `missed`: the
 *  read of a page that came back (messages/feed watchFeed): what came while it was away is held, never announced (a
 *  ring from an hour ago is no notice). */
export function feedAfter(s: FeedState, items: Announcement[], full: boolean, first: number, kept: number[] | null,
  missed = false): FeedState {
  const { kept: read, arrived } = afterRead(s.kept, items, full, first, kept);
  // ⚠️ A READ THAT CHANGES NOTHING CHANGES NOTHING ON THE PAGE (the runtime scan, 2026-12-24: a held read answering
  // empty, every 25 s, made a new list, and every card of the Inbox was told and listed again, a stall on an idle
  // screen): a record read again that says the same is the record held, and with the same records and nothing to
  // announce the page keeps what it has
  const was = new Map(s.kept.map((a) => [a.seq, a]));
  const held = read.map((a) => { const h = was.get(a.seq); return h && sameData(h, a) ? h : a; });
  const same = held.length === s.kept.length && held.every((a, i) => a === s.kept[i]);
  const announced = arrived.length > 0 && !missed;
  if (same && s.loaded && !announced) return s;
  return { kept: same ? s.kept : held, loaded: true, fresh: announced ? { arrived, n: (s.fresh?.n ?? 0) + 1 } : s.fresh };
}

/** The page's one watch on one of the add-on's feeds; a ready-made `world`'s answer (a check's) is held instead. */
function useFeed(read: (after: number | null, stop: AbortSignal, atOnce?: boolean) => Promise<FeedRead<Announcement> | null>,
  world?: FeedRead<Announcement>): FeedState {
  const [state, setState] = useState<FeedState>(() => (world ? feedAfter(NO_FEED, world.items, true, world.first, world.kept) : NO_FEED));
  useEffect(() => {
    if (world) return;
    const stop = new AbortController();
    void watchFeed(read, (items, full, first, kept, _got, missed) => setState((s) => feedAfter(s, items, full, first, kept, missed)),
      stop.signal, wakeablePause);
    return () => stop.abort();
  }, [read, world]);
  return state;
}
const AnnouncementsContext = createContext<AnnouncementsAndUnread | null>(null);

/** The add-on's two feeds already answered (a read of each, as fetchAnnouncements and fetchVestaMessages return it),
 *  handed to the provider instead of asking the add-on; a press is taken and sent nowhere. ⚠️ For a check only
 *  (architecture review round 3, 2026-12-06): the pretend villa (tests/consistency/villa.mjs) opens the app with it. */
export interface MessagesWorld { villa: FeedRead<Announcement>; vesta: FeedRead<Announcement> }

export function AnnouncementsProvider({ children, world }: { children: ReactNode; world?: MessagesWorld }) {
  // ⚠️ TWO FEEDS, ONE LIST (tickets 26-27 of "One inbox"): the villa's announcements and VESTA's cards are read apart
  // (each its own numbers) and shown together, a card in place of the villa's messages it took over
  const villa = useFeed(fetchAnnouncements, world?.villa);
  const vestaRead = useFeed(fetchVestaMessages, world?.vesta);
  // ⚠️ VESTA'S WORDS IN THIS TABLET'S LANGUAGE, PICKED ONCE (ticket 28 of "One inbox"): every screen reads these records
  // (the notice, the Inbox's cards, Notifications, Reports), so none picks a version of its own
  const { config } = useConfig();
  const lang = config.tabletLanguage;
  // ...each record's version made once (a record is never changed in place): a new message leaves the others the
  // objects they were, so only its own card is told again
  const said = useRef<{ lang: string; of: WeakMap<Announcement, Announcement> } | null>(null);
  const vesta = useMemo<FeedState>(() => {
    if (said.current?.lang !== lang) said.current = { lang, of: new WeakMap() };
    const versions = said.current.of;
    const inLang = (a: Announcement) => { let v = versions.get(a); if (!v) versions.set(a, v = inLanguage(a, lang)); return v; };
    return {
      ...vestaRead, kept: vestaRead.kept.map(inLang),
      fresh: vestaRead.fresh ? { ...vestaRead.fresh, arrived: vestaRead.fresh.arrived.map((x) => ({ ...x, announcement: inLang(x.announcement) })) } : null,
    };
  }, [vestaRead, lang]);
  // what just came: the arrivals of the feed whose read is new only — the other feed's last read was shown already
  const seen = useRef({ villa: 0, vesta: 0, fresh: null as Announcements["fresh"] });
  const state = useMemo<Announcements>(() => {
    const was = seen.current;
    const nv = villa.fresh?.n ?? 0, nm = vesta.fresh?.n ?? 0;
    const arrived = [...(nv > was.villa ? villa.fresh?.arrived ?? [] : []), ...(nm > was.vesta ? vesta.fresh?.arrived ?? [] : [])];
    const fresh = arrived.length ? { arrived, n: (was.fresh?.n ?? 0) + 1 } : was.fresh;
    seen.current = { villa: nv, vesta: nm, fresh };
    // (timed: the reading window's longest piece of work is named in the `frames` reading, utils/busyMark)
    return { kept: busy("feedMerge", () => shownTogether(villa.kept, vesta.kept)), villa: villa.kept, loaded: villa.loaded,
      complete: villa.loaded && vesta.loaded, fresh };
  }, [villa, vesta]);
  // how many of each the page holds, for the readings (utils/heldCounts)
  setHeld("announcements", villa.kept.length); setHeld("messages", vestaRead.kept.length);
  // null: this device remembers nothing yet (new, or its browser cleared)
  const [read, setRead] = useState<string[] | null>(() => readJson(READ_KEY, isIds));
  const { kept, complete } = state;
  // ⚠️ NOTHING IS COUNTED OR MARKED BEFORE BOTH FEEDS HAVE ANSWERED (owner, 2026-12-30): a Cockpit opened while the
  // messages were still coming marked the few held and forgot the others. It is marked once they are there, if it is
  // still open (`waiting`); and a device that remembers nothing starts from now, not from all the add-on kept for months
  const waiting = useRef(false);
  const mark = useCallback(() => setRead((r) => {
    const next = readAtOpening(r ?? [], kept);
    // opened again with nothing new changes nothing, so nothing re-draws
    return r && next.length === r.length && next.every((id, i) => id === r[i]) ? r : next;
  }), [kept]);
  const opened = useCallback(() => {
    if (complete) mark(); else waiting.current = true;
    return () => { waiting.current = false; };
  }, [complete, mark]);
  useEffect(() => {
    if (!complete || (read !== null && !waiting.current)) return;
    waiting.current = false;
    mark();
  }, [complete, read, mark]);
  useEffect(() => { if (read) writeJson(READ_KEY, read); }, [read]);
  const presses = useMemo(() => pressesOf(world ? async () => "sent" : (a, command) => pressOf(a, command, backendFetch)), [world]);
  // the issues Messages lists, whole: VESTA's card of an alert listed with its issue is read there, never unread here
  // (messagePlaces, the rule messagesView lists by)
  const issues = useCockpitIssues();
  // the Tickets door, which says whether a move may land in the Tickets tab (caseHome); the agent's plays no part
  const { role } = useProfile();
  const facility = doorsFor(role, false).facility;
  const value = useMemo(() => {
    const doors = { facility };
    const places = busy("inboxPlaces", () => messagePlaces({ ...issues, announcements: kept, villa: state.villa, read: read ?? [] }));
    const { unread, unreadReports, unreadVisits } = complete && read ? places : NOTHING_UNREAD;
    const cardOf = (a: Announcement) => cardOfMessage(a, { ...issues, announcements: kept });
    const cockpit = cockpitButtonOf(places, issues.inProgress);
    const homeOf = (ask: CaseAsk) => caseHome(ask, doors, { ...issues, announcements: kept, villa: state.villa });
    const waitingCards = [...places.issues.open,
      ...places.visits.flatMap((v) => (v.waiting && v.item.kind === "issue" ? [v.item.card] : []))];
    return { ...state, unread, unreadReports, unreadVisits, cockpit, inboxStart: places.start, homeOf, waitingCards,
      opened, presses, cardOf, issues };
  }, [state, kept, complete, read, issues, opened, presses, facility]);
  return <AnnouncementsContext.Provider value={value}>{children}</AnnouncementsContext.Provider>;
}

/** ⚠️ THROWS OUTSIDE ITS PROVIDER (architecture review round 3, 2026-12-06): a stand-in (nothing kept, every press
 *  "failed") hid a screen drawn where the villa page's announcements are not. */
export function useAnnouncements(): AnnouncementsAndUnread {
  const ctx = useContext(AnnouncementsContext);
  if (!ctx) throw new Error("useAnnouncements must be used within an AnnouncementsProvider (the villa page, pages/Dashboard)");
  return ctx;
}

const NOTHING_UNREAD = { unread: 0, unreadReports: 0, unreadVisits: 0 };
const NOTHING_PRESSED: PressState = Object.freeze({}) as PressState;

/** Pressing `a`'s buttons, from any screen — a villa announcement, one of VESTA's messages or a turn of its conversation:
 *  what became of each press (the page's one record), a press, and the number VESTA's answer to one names. */
export function useAnnouncementPress(a: Pressable | null): {
  presses: PressState; press: (command: string) => void; numberOf: (command: string) => number | undefined;
  why: string | undefined;
} {
  const { presses } = useAnnouncements();
  const snapshot = () => (a ? presses.get(a) : NOTHING_PRESSED);
  // the same snapshot drawn on a server (a check draws a card that owns its press)
  const state = useSyncExternalStore(presses.subscribe, snapshot, snapshot);
  return { presses: state, press: (command) => { if (a) presses.press(a, command); },
    numberOf: (command) => (a ? presses.numberOf(a, command) : undefined), why: a ? presses.whyFailed(a) : undefined };
}
