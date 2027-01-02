// src/components/cockpit/MessagesTab.tsx
// The Cockpit's first tab, Messages (ticket 17 of "One inbox", owner 2026-10-28): the open issues and the villa's
// announcements. What is listed, counted and open is the Messages model's (messages/messagesModel); this draws it.
//
// ⚠️ ONE COLUMN OF CARDS, AS TICKETS (owner, 2026-11-01): a list of rows on the left, the item chosen on the right, and
// a phone showing them in turn, were replaced by the cards themselves: whole under Issues, a notification or a report
// folded until tapped. All are ONE card (InboxCard → RecordCard): the row and the opened card were two drawings of the
// same thing, kept alike by hand.
//
// Open issues keep the Overview's order: one card per device, Watch folded at the end, a device window's warning
// opening on its issue. ⚠️ OPENING A TICKET IS THE TICKETS TAB'S (owner, 2026-11-02: "it makes no sense to see the
// dedicated button in the Inbox page"): the filters' line keeps only a guest's "Report a problem"; a card's own Open
// Ticket for a device with no record opens the Tickets tab's form pointed at it.

import { momentText } from "@/utils/dateText";
import { villaTimeZone } from "@/utils/villaClock";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Bell, FileText, Plus, Video } from "lucide-react";
import { useHA } from "@/ha/HAStateStore";
import { useProfile } from "@/auth/ProfileContext";
import { useEntityLabel } from "@/hooks/useEntityLabel";
import { camerasToWatch, cameraOfPhoto } from "@/utils/panelRules";
import type { Doors } from "@/auth/doors";
import { useVillaModel } from "@/config/VillaModel";
import type { LinkTab } from "@/config/attention";
import { cardRecords, type CardView } from "@/config/cockpitCard";
import type { Landing } from "@/pages/screen";

import { useAnnouncements } from "@/messages/AnnouncementsContext";
import { backendFetch } from "@/auth/sessionLost";
import { useInView } from "@/hooks/useInView";
import { foldedLines, isReport, messagesToErase, messagesView, followingFilter, openingFilter, unreadBadges, visitOf, type MessageItem,
  type MessagesFilter } from "@/messages/messagesModel";
import FaultTiming from "@/components/fm/FaultTiming";
import { Pager, usePaged, PAGE_CARDS } from "@/components/common/Paged";
import { PAGE_ROWS } from "@/components/common/paging";
import FoldedList, { ListSection } from "@/components/common/FoldedList";
import SegmentedGroup from "@/components/common/SegmentedGroup";
import { useWindowLeave } from "@/components/common/Window";
import { AnnouncementContent, RecordButtons } from "@/components/messages/AnnouncementContent";
import RecordCard, { type RecordCardProps } from "@/components/fm/RecordCard";
import { eraseMessage, photoOrder, titleSentences, type Announcement } from "@/messages/announcements";
import { QUIET_PILL } from "@/fm/tone";
import { CockpitAttentionRow } from "./IssueCard";
import { StageDrawn, useCardWork, type CardWork, type Stage } from "@/components/fm/WorkButtons";
import { useListEditor } from "@/components/fm/ListEditor";
import { withCount } from "@/utils/countBadge";
import { countOf } from "@/utils/countOf";
import EmptyLine from "@/components/common/EmptyLine";
import TextLink from "@/components/common/TextLink";
import Button from "@/components/common/Button";

/** ⚠️ ONE CARD OF THE INBOX, WHATEVER IT HOLDS (owner, 2026-11-01: "NEVER add dedicated lines of code for specific
 *  cards"): whole under Issues (`opened`, no `onToggle`: the card itself is not pressed, its buttons are); a notification
 *  or a report folded until tapped, opened in its place and brought into view. A device window's warning brings its
 *  issue into view too. The look is RecordCard's alone, here only which card it is. */
export function InboxCard({ item, opened, onToggle, canManage, work, onOpenEntity, onEditTicket, onRaiseTicket, onOpenTab, focused, leads, watch }: {
  item: MessageItem;
  opened: boolean;
  onToggle?: () => void;
  /** This profile may manage Facility work: an issue's buttons, a report's page. */
  canManage: boolean;
  /** The list's one carrier of an issue's presses (useCardWork). */
  work: CardWork;
  onOpenEntity: (id: string) => void;
  onEditTicket: (ticketId: string) => void;
  onRaiseTicket: (entityId: string) => void;
  /** A link line's tab opened (CardView `linksTo`: the Schedule tab of "2 maintenance tasks late"). */
  onOpenTab: (tab: LinkTab) => void;
  /** A link's card: marked. */
  focused?: boolean;
  /** The first of the marked cards: the one brought into view. */
  leads?: boolean;
  /** A ring or a visit (messagesModel.visitOf) and the camera that took its main photo, which this profile may watch
   *  (visitCamera): its Watch live, after its own buttons. None: no Watch live. */
  watch?: { record: Announcement; camera: VisitCamera } | null;
}) {
  const ref = useInView<HTMLDivElement>(!!leads || (opened && !!onToggle), "start");
  const live = watch ? <WatchLive camera={watch.camera} onOpenEntity={onOpenEntity} /> : null;
  if (item.kind === "issue" && item.card.linksTo) {
    const { linksTo } = item.card;
    const open = canManage ? () => onOpenTab(linksTo) : undefined;
    return <div ref={ref} className="messages-card"><IssueLink card={item.card} onOpen={open} /></div>;
  }
  return (
    <div ref={ref} className="messages-card">
      {item.kind === "issue"
        ? <CockpitAttentionRow card={item.card} onOpenEntity={onOpenEntity} canManage={canManage} work={work}
            onEditTicket={onEditTicket} onRaiseTicket={onRaiseTicket} focused={focused}
            more={live ? (line) => (line.told === watch!.record ? live : null) : undefined} />
        : <AnnouncementCard item={item} canManage={canManage} folded={opened ? undefined : foldedLines(item.announcement)}
            onToggle={onToggle} more={live} />}
    </div>
  );
}

/** ⚠️ A LINK, NEVER A SECOND CARD (owner, 2026-12-14: "there can be links of course, when relevant"): a line of Open
 *  issues that counts problems whose one card is on another Cockpit tab ("2 maintenance tasks late", each task's card
 *  on the Schedule tab's board; a ticket's device red again, its ticket's card), its words the link (TextLink, the
 *  one link). No buttons, no Status: those are the card's. `onOpen` absent (a profile without that tab): its words
 *  alone. */
function IssueLink({ card, onOpen }: { card: CardView; onOpen?: () => void }) {
  return <p className="body-text"><TextLink onGo={onOpen}>{card.title}</TextLink></p>;
}

/** ⚠️ A VISIT'S WATCH LIVE (owner, 2026-12-06, option B1): the camera that took the visit's main photo, opened in the
 *  camera window as from any camera list; its words name that camera, "Watch Living Room live" (owner, 2026-12-18). */
function WatchLive({ camera, onOpenEntity }: { camera: VisitCamera; onOpenEntity: (id: string) => void }) {
  return <Button icon={<Video size={14} aria-hidden />} onClick={() => onOpenEntity(camera.id)}>{`Live View: ${camera.name}`}</Button>;
}

/** The Facility records a card of the Inbox draws: an issue's; none on a message alone. */
const recordsOf = (i: MessageItem): readonly string[] => (i.kind === "issue" ? cardRecords(i.card) : []);

/** The camera a Watch live opens: its id and the name a person reads. */
interface VisitCamera { id: string; name: string }

function AnnouncementCard({ item, canManage, ...shown }: CardShown & { item: Exclude<MessageItem, { kind: "issue" }>; canManage: boolean; more?: ReactNode }) {
  return <NoteDetail announcement={item.announcement} canOpenPage={canManage} {...shown} />;
}

/** The camera a ring or a visit's Watch live opens: the one that took its main photo (the visit's strongest step's,
 *  photoOrder), found by the photo's camera name among the cameras this profile may watch (panelRules.cameraOfPhoto);
 *  null when no camera is named, none answers to the name, or this profile may not watch it. */
function useVisitCamera(): (a: Announcement) => VisitCamera | null {
  const { entities } = useHA();
  const { role } = useProfile();
  const { accessFor, placedIds } = useVillaModel();
  const entityLabel = useEntityLabel();
  // the camera lists' one list (camerasToWatch: the bottom bar's Cameras tile, the camera window), made once a draw and
  // only when a photo names a camera
  let cameras: string[] | null = null;
  const names = (id: string) => [entityLabel(id), String(entities[id]?.attributes.friendly_name ?? "")];
  return (a) => {
    const label = photoOrder(a.photos).photos[0]?.label ?? "";
    if (!label) return null;
    cameras ??= camerasToWatch(accessFor(role).watches, placedIds, entityLabel);
    const id = cameraOfPhoto(label, cameras, names);
    return id ? { id, name: entityLabel(id) } : null;
  };
}

export default function MessagesTab({ onOpenEntity, doors, onRaiseTicket, onEditTicket, onReportProblem, onOpenTab, landing, onLanded, lastFilter = null, onFilter }: {
  onOpenEntity: (entityId: string) => void;
  /** Another Cockpit tab, from a link line of Open issues ("2 maintenance tasks late": the Schedule tab). */
  onOpenTab: (tab: LinkTab) => void;
  /** What this profile may do (auth/doors): `facility` takes faults on and opens tickets, `reportFault` reports a
   *  problem. */
  doors: Doors;
  /** A card's "Open Ticket" for a device with no record: the Tickets tab, its "Open a ticket" form pointed at it. */
  onRaiseTicket: (entityId: string) => void;
  /** A card's "Edit ticket": the Tickets tab, that record's form open. */
  onEditTicket: (ticketId: string) => void;
  /** A guest's "Report a problem". */
  onReportProblem: () => void;
  /** Where the Inbox was asked to land (screen.landing), taken once (`onLanded`): its filter (the top bar's Cockpit:
   *  Issues, owner 2026-11-14), kept until another is chosen, what is unread no longer moving it; and the cards of the
   *  case asked for (a link, a notice's Open, a device window's warning: messagesModel.caseHome), marked and in view. */
  landing: Landing | null;
  onLanded: () => void;
  /** The filter it was last on while the Cockpit is open (screen.inboxFilter), told each new one (`onFilter`): coming
   *  back from another tab, it opens there. */
  lastFilter?: MessagesFilter | null;
  onFilter?: (filter: MessagesFilter) => void;
}) {
  const canManage = doors.facility;
  const canReport = doors.reportFault;

  // ⚠️ THE PROVIDER'S ISSUES (AnnouncementsContext: useCockpitIssues, read once for the page): a second read here
  // recomputed every card on each push from the villa's system
  const { kept, villa, complete, unread, unreadReports, unreadVisits, issues } = useAnnouncements();
  const { open, watched, closed, ticketAlerts, inProgress } = issues;
  // something unread: opened on Notifications (ticket 18 of "One inbox"); a landing's filter first, then the one it was
  // last on while the Cockpit stayed open
  const startFilter = landing?.filter ?? lastFilter;
  const [filter, setFilter] = useState<MessagesFilter>(() => startFilter ?? openingFilter(unread, {}, unreadReports, unreadVisits));
  // ⚠️ UNTIL ONE IS CHOSEN, IT FOLLOWS WHAT IS UNREAD (architecture review, 2026-10-30): VESTA's feed may be read a moment
  // after the Cockpit opened (a reload), and the Inbox stayed on Issues over unread notifications
  const [chosen, setChosen] = useState(!!startFilter);
  const [selected, setSelected] = useState<string | null>(null);
  // made again only when the cards, the messages, the filter or the item asked for are others (it was made at every
  // draw of the Inbox, twice on opening it)
  const view = useMemo(() => messagesView({ open, watched, closed, announcements: kept, villa, ticketAlerts, filter, selected }),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the villa's time zone: its alerts' moments are written in it
    [open, watched, closed, kept, villa, ticketAlerts, filter, selected, villaTimeZone()]);
  // the one form open in the Inbox, under the card of its records wherever it is listed (ListEditor)
  const listed = useMemo(() => [...view.issues, ...view.visits, ...view.watched, ...view.closed].flatMap(recordsOf), [view]);
  const editor = useListEditor<Stage>(listed);
  // ⚠️ ONE PER LIST (WorkButtons CardWork, as the Tickets tab's): one per card line, a second card's question left the
  // first one asking
  const work = useCardWork(editor);
  // a filter chosen drops a landing's mark (`look`, below): the landing sets its own after choosing its filter; it is
  // the Inbox's filter while the Cockpit stays open
  // ⚠️ A FILTER PICKED WHILE A FORM HOLDS SOMETHING TYPED ASKS FIRST (owner, 2026-12-23: Open Ticket's form is under its
  // card now, and another filter takes the card away): the window's one question (common/Window), then the form is closed
  const leave = useWindowLeave();
  const showFilter = (f: MessagesFilter) => { if (f !== filter) work.endStaging(); setChosen(true); setFilter(f); setLook(null); onFilter?.(f); };
  const pickFilter = (f: MessagesFilter) => leave(() => showFilter(f))();
  useEffect(() => {
    // ...and a card's form opened under a filter is a choice of it: a message arriving took the form away
    if (work.staging) setChosen(true);
    else if (!chosen) setFilter((f) => followingFilter(f, unread, {}, unreadReports, unreadVisits));
  }, [chosen, !work.staging, unread, unreadReports, unreadVisits]);
  // ⚠️ THE UNREAD ON THE FILTERS (owner, 2026-12-06, option A2): what was unread in the first draw (the opening marks it
  // all read), on each filter until it is looked at (unreadBadges); opened while the messages are still coming
  // (nothing is counted yet), in the draw that has them all (the provider marks them right after it)
  const [atOpening, setAtOpening] = useState({ unread, unreadReports, unreadVisits, complete });
  if (!atOpening.complete && complete) setAtOpening({ unread, unreadReports, unreadVisits, complete });
  const [looked, setLooked] = useState<ReadonlySet<MessagesFilter>>(() => new Set([filter]));
  useEffect(() => setLooked((s) => (s.has(filter) ? s : new Set([...s, filter]))), [filter]);
  const badges = unreadBadges(atOpening, new Set([...looked, filter]));
  // which sections are open: Open issues, Notifications and Reports open, Watch and Closed folded (owner, 2026-10-25,
  // 2026-10-28)
  const [folds, setFolds] = useState({ issues: true, notes: true, reports: true, visits: true, watch: false, closed: false });
  const fold = (k: keyof typeof folds) => setFolds((f) => ({ ...f, [k]: !f[k] }));

  // ⚠️ OPEN ISSUES IN PAGES OF TEN, AS THE OTHERS (owner, 2026-12-06: "long lists are pages of ten")
  // ...its pages and folds asking before a card's form under it goes, and following that card (common/Paged)
  const form = editor.inRow(recordsOf);
  const issuesPaged = usePaged(view.issues, PAGE_CARDS, { form, of: filter });
  // ⚠️ THE VILLA'S RINGS AND VISITS, PAGES OF TEN (owner, 2026-12-06, option B1)
  const visitsPaged = usePaged(view.visits, PAGE_CARDS, { form, of: filter });
  const paged = usePaged(view.notifications, PAGE_ROWS, { of: filter });
  const reportsPaged = usePaged(view.reports, PAGE_ROWS, { of: filter });
  // ⚠️ A LINK TAKES YOU TO ITS CARD ONCE, THEN LETS YOU GO (review of 2026-12-14): a warning's or a link's card was
  // marked again, its page and filter forced again, and "no longer open" said again, each time the Inbox came back.
  // The landing (screen Landing, its filter and cards decided before the move: messagesModel.caseHome) is taken once:
  // its filter chosen, its cards marked for this look (`look`), brought into view once its filter shows (`brought`);
  // another filter chosen by hand, or leaving the tab, drops the mark
  const [look, setLook] = useState<{ keys: readonly string[]; filter: MessagesFilter; asked: number } | null>(null);
  const [brought, setBrought] = useState<{ asked: number; watch?: number; closed?: number } | null>(null);
  useEffect(() => {
    if (!landing) return;
    setSelected(null);
    if (landing.filter) showFilter(landing.filter);
    setLook(landing.target?.kind === "cards" ? { keys: landing.target.keys, filter: landing.filter ?? filter, asked: landing.asked } : null);
    onLanded();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per landing
  }, [landing?.asked]);
  const marked = (i: MessageItem) => !!look && look.keys.includes(i.key);
  // ...on its card's page, its folded section opened, a notification or a report opened: once its filter shows, which
  // starts each list at its first page
  useEffect(() => {
    if (!look || look.filter !== filter || brought?.asked === look.asked) return;
    const pageTo = (list: MessageItem[], pager: { go: (n: number) => void }, size: number) => {
      const at = list.findIndex(marked);
      if (at >= 0) pager.go(Math.floor(at / size));
      return at >= 0;
    };
    const note = [...view.notifications, ...view.reports].find(marked);
    if (note) setSelected(note.key);
    const watchAt = view.watched.findIndex(marked), closedAt = view.closed.findIndex(marked);
    if (watchAt >= 0 || closedAt >= 0) setFolds((f) => ({ ...f, watch: f.watch || watchAt >= 0, closed: f.closed || closedAt >= 0 }));
    void (pageTo(view.issues, issuesPaged, PAGE_CARDS) || pageTo(view.visits, visitsPaged, PAGE_CARDS)
      || pageTo(view.notifications, paged, PAGE_ROWS) || pageTo(view.reports, reportsPaged, PAGE_ROWS));
    setBrought({ asked: look.asked, ...(watchAt >= 0 ? { watch: watchAt } : {}), ...(closedAt >= 0 ? { closed: closedAt } : {}) });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per landing, when its filter shows
  }, [look, filter]);
  const sectionShow = (at: number | undefined) => (brought && at !== undefined ? { at, asked: String(brought.asked) } : undefined);
  const visitCamera = useVisitCamera();
  /** A ring or a visit's Watch live, wherever its card is listed (one card, every list alike). */
  const watchOf = (i: MessageItem) => {
    const record = visitOf(i, villa);
    const camera = record && visitCamera(record);
    return record && camera ? { record, camera } : null;
  };
  const { issues: showsIssues, notifications: showsNotes, reports: showsReports, visits: showsVisits } = view.shows;
  const item = view.selected;
  // ⚠️ UNDER ISSUES EVERY CARD IS WHOLE AND NOT PRESSED (owner, 2026-11-01); elsewhere a tap opens one, or folds the one open
  // ...and under Visits, every ring and visit whole, its Watch live in view
  const whole = showsIssues || showsVisits;
  const card = (i: MessageItem) => (
    <InboxCard key={i.key} item={i} opened={whole || item?.key === i.key} canManage={canManage} work={work}
      onToggle={whole ? undefined : () => setSelected(item?.key === i.key ? null : i.key)}
      onOpenEntity={onOpenEntity} onEditTicket={onEditTicket} onRaiseTicket={onRaiseTicket} onOpenTab={(t) => work.guarded(() => onOpenTab(t))}
      focused={marked(i)} leads={marked(i) && look?.keys[0] === i.key} watch={watchOf(i)} />
  );

  return (
    <div className="fm-stack">
      {/* always in view while the cards scroll (owner, 2026-11-01): the filters, always on one line, and on the same line at
          its right a guest's "Report a problem" (Open Ticket is the Tickets tab's, owner 2026-11-02): two groups, so a
          narrow phone wraps the button whole under the filters, never squeezing them */}
      <div className="messages-toolbar">
        <SegmentedGroup layout="natural" shares ariaLabel="Display" active={filter} onChange={pickFilter}
          options={view.filters.map((f) => ({ key: f.id, label: withCount(f.label, f.count), count: badges[f.id] }))} />
        {/* only while the issues are listed, as when it sat over Open issues */}
        {showsIssues && !canManage && canReport && (
          <div className="messages-toolbar-actions">
            <Button icon={<Plus size={16} />} onClick={onReportProblem}> Report a Fault</Button>
          </div>
        )}
      </div>
      <StageDrawn work={work} />
      {showsIssues && (
        <ListSection title="Open Issues" count={view.openCount} open={folds.issues} onToggle={() => issuesPaged.guarded(() => fold("issues"))}
          tip={canManage ? <FaultTiming /> : undefined}>
          {issuesPaged.page.map(card)}
          {/* ⚠️ NEVER "NOTHING" OVER A TICKET IN PROGRESS (review of 2026-12-14: the top bar said "1 thing needs attention"):
              the tickets are the Tickets tab's, said with a link to it (none for a profile without that tab:
              config/cockpitIssues) */}
          {view.openCount === 0 ? <EmptyLine>{inProgress > 0
            ? <>No other open issues. {countOf(inProgress, "ticket")} in progress{canManage
              ? <>, <TextLink onGo={() => work.guarded(() => onOpenTab("tickets"))}>see Tickets</TextLink></> : ""}.</>
            : "No Open Issues"}</EmptyLine> : <Pager paged={issuesPaged} />}
        </ListSection>
      )}
      {showsNotes && (
        <ListSection title="Notifications" count={view.notifications.length} open={folds.notes} onToggle={() => fold("notes")}>
          {paged.page.map(card)}
          {view.notifications.length === 0
            ? <EmptyLine>{view.notificationsEmpty}</EmptyLine>
            : <Pager paged={paged} />}
        </ListSection>
      )}
      {/* the villa's rings and visits, listed here alone (owner, 2026-12-06, option B1; 2026-12-14: never also under
          Notifications or Issues), the waiting first */}
      {showsVisits && (
        <ListSection title="Visits" count={view.visits.length} open={folds.visits} onToggle={() => visitsPaged.guarded(() => fold("visits"))}>
          {visitsPaged.page.map(card)}
          {view.visits.length === 0 ? <EmptyLine>No Records Available</EmptyLine> : <Pager paged={visitsPaged} />}
        </ListSection>
      )}
      {/* VESTA's reports (ticket 20 of "One inbox"): the daily digest, the weekly and monthly reports, the night check */}
      {showsReports && (
        <ListSection title="Reports" count={view.reports.length} open={folds.reports} onToggle={() => fold("reports")}>
          {reportsPaged.page.map(card)}
          {view.reports.length === 0
            ? <EmptyLine>No Records Available</EmptyLine>
            : <Pager paged={reportsPaged} />}
        </ListSection>
      )}
      {/* last, and not in Open issues' count: cleared, the VESTA Agent still watching it (fm/faultConfirm); folded by
          default (owner, 2026-10-25); a section of its own, below Notifications (owner, 2026-10-28) */}
      {/* a problem's later life, with the issues and always there, empty or not (owner, 2026-10-28) */}
      {showsIssues && (
        <>
          <FoldedList title="Monitored" rows={view.watched} open={folds.watch} form={form} show={sectionShow(brought?.watch)}
            onToggle={() => fold("watch")} empty="No Records Available"
            tip="Issues that returned to normal, cleared issues still monitored by VESTA, and alerts on hold because they are expected. VESTA closes each record at the time stated on its card if the condition remains normal, and requests action on a held alert once it is no longer expected. An issue that recurs before that time is reopened under the same record.">
            {card}
          </FoldedList>
          {/* what is finished (placeOf, closedCards): faults and alerts that ended, requests answered or over; folded, last */}
          <FoldedList title="Closed" rows={view.closed} open={folds.closed} form={form} show={sectionShow(brought?.closed)}
            onToggle={() => fold("closed")} empty="No Records Available"
            tip="Completed records: faults and alerts that ended, and requests that were approved, refused or expired. Doorbell rings and visits are listed under Visits.">
            {card}
          </FoldedList>
        </>
      )}
    </div>
  );
}

/** Folded or opened, as every Inbox card (InboxCard). */
type CardShown = Pick<RecordCardProps, "folded"> & { onToggle?: () => void };

/** A notification's title, when it came and all it says, or a report. ⚠️ THE COCKPIT'S ONE CARD (owner, 2026-10-29: "the
 *  notification cards styled the same way as the Issue cards, text colour, font, size"): its frame, title and text sizes
 *  are an issue's (RecordCard), its buttons under it on the right; held, then the superadmin code, it is erased as a
 *  Facility record is (owner, 2026-10-29: a card left from an older format). ⚠️ IT OWNS ITS PRESS (architecture review
 *  2026-10-29 #4): the screens each decided whether to pass one — an issue's card and a report passed none — so whatever
 *  buttons a message carries are pressed here, the same wherever it shows (RecordButtons, the one button row). */
export function NoteDetail({ announcement: a, canOpenPage = false, folded, onToggle, more }: CardShown & {
  announcement: Announcement;
  /** A button of the list's own after the record's (a ring's Watch live), in the same row. */
  more?: ReactNode;
  /** This profile is served VESTA's pages (the owner and the facility manager: fm-document), so no one is offered a
   *  page they cannot open. */
  canOpenPage?: boolean;
}) {
  // ⚠️ ITS PAGE WITH ITS BUTTONS, FOLDED TOO (owner, 2026-11-03: "show the button directly in the collapsed version of
  // the card"): the card's own button row (RecordCard `actions`) is drawn folded or opened, so a report's or a
  // notification's page is one tap away without opening it first
  const said = titleSentences(a.title);
  // the message, with the villa's own it took over (messagesToErase): one code for all of them
  const { villa } = useAnnouncements();
  const erases = messagesToErase(a, villa);
  return (
    // its strip names it by its title's first sentence, its first line says the rest (titleSentences)
    <RecordCard title={said.name} status={said.rest ? { text: said.rest, tone: QUIET_PILL } : undefined}
      folded={folded} onOpen={onToggle}
      lead={isReport(a) ? <FileText size={18} aria-hidden="true" /> : <Bell size={18} aria-hidden="true" />}
      when={a.at ? momentText(a.at) : undefined}
      erase={{ title: "Delete Message", detail: a.title, writes: erases.length, run: async (token) => {
        let line: string | null = null;
        for (const m of erases) line = (await eraseMessage(m, token, backendFetch)) ?? line;
        return line;
      } }}
      body={<div className="messages-card-body"><AnnouncementContent announcement={a} /></div>}
      pages={a.page && canOpenPage ? [{ id: a.page, label: "Open Document", short: "Document" }] : undefined}
      actions={a.buttons.length > 0 || more ? <RecordButtons record={a} more={more} /> : undefined} />
  );
}
