// src/components/fm/TicketsTab.tsx
// The TICKETS: the work someone took on (owner, 2026-10-14). A fault — opened by the VESTA Agent or raised by a
// person — waits in Messages' Open issues; "Open ticket" there makes it a ticket, and the ticket lives here until
// it is resolved or closed. So this tab holds the tickets in progress (one per device), those VESTA still confirms, and
// the Closed section. It was the Faults tab, a second list of the same open faults the Overview already showed.
//
// ⚠️ A TICKET'S ONE CARD IS HERE (owner, 2026-12-14: "so we never see double reports or faults or cards, for a single
// case", then "Yes" to a ticket living only in the Tickets tab): it was also a card under Inbox › Open issues, on Watch
// and under Issues › Closed. The Inbox leaves it out now (config/cockpitIssues); this tab says what that card said:
// when VESTA looks again, and when a closed ticket VESTA confirms closes.
//
// ⚠️ ITS HEAD IS THE TICKET'S ONE CARD (architecture review, 2026-12-14, item 6): this tab put its head together by hand
// (its stage, its device's live state, its Watch words, its next check) while the notice of its alert drew another
// card. Both draw cockpitIssues' card of the ticket (cockpitCard.ticketCard) through cardFace now.
//
// ⚠️ A NEW TICKET IS OPENED HERE (owner, 2026-11-02: "it makes no sense to see the dedicated button in the Inbox page";
// it sat on the Inbox's filters' line from 2026-10-31): the tab's own Open Ticket, a device window's and an Inbox
// card's Open Ticket for a device with no record all open this one form (FaultForm), which saves a ticket in progress.
//
// Time-to-resolution is what evidences supervision, so the app stamps the resolution time itself.

import InfoTip from "@/components/common/InfoTip";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useInView } from "@/hooks/useInView";
import { Wrench } from "lucide-react";
import { useConfig } from "@/config/ConfigContext";
import { recordDevicePill } from "@/config/attention";
import { beganSaid, toldStory, cardFace, type CardView } from "@/config/cockpitCard";
import { cardOfTicket } from "@/config/cockpitIssues";
import { useVillaModel } from "@/config/VillaModel";
import { recordCardRoom } from "@/config/deviceGroups";
import { roomLabel } from "@/config/devicePlace";
import { useFmData } from "@/fm/FmDataContext";
import { useHA } from "@/ha/HAStateStore";
import { faultBegan } from "@/fm/fmEngine";
import { useAnnouncements } from "@/messages/AnnouncementsContext";
import { issueAsTold } from "@/messages/messagesModel";
import { AnnouncementContent } from "@/components/messages/AnnouncementContent";
import { closedTicketsNow, confirmingTickets } from "@/fm/faultStanding";
import { useAgent } from "@/agent/AgentContext";
import { useNow } from "@/hooks/useInterval";
import { closedActions, editRecord, helpAsked, ticketActions, ticketsByDevice, workRecord, type DeviceWork } from "@/fm/deviceWork";
import type { FmTicket } from "@/fm/fmTypes";
import RecordCard, { CardName, DeviceChip, RecordGroup, stripTone } from "./RecordCard";
import { RecordNotes } from "./RecordMeta";
import FaultForm from "./FaultForm";
import { useListEditor } from "./ListEditor";
import { openerIntent } from "./useOpenerName";
import { useSuperadmin } from "@/auth/SuperadminGate";
import type { DeviceOption } from "./DeviceSearchPicker";
import { faultHistory, openedBy, storyLines, ticketNote } from "@/fm/faultNotes";
import { closedTold } from "@/fm/faultConfirm";
import { SourceIcons } from "./sourceIcons";
import WorkButtons, { CardStage, WorkButton, useCardWork } from "./WorkButtons";
import type { WorkGo } from "@/fm/workPress";
import FoldedList from "@/components/common/FoldedList";
import { Pager, usePaged, PAGE_CARDS } from "@/components/common/Paged";
import { useFmTerms } from "@/fm/useFmTerms";
import { formatMoney } from "@/utils/money";
import type { Landing } from "@/pages/screen";

/** The card a link asked for, brought into view (useInView), as an Inbox card a warning opened on. */
function InView({ active, children }: { active: boolean; children: ReactNode }) {
  const ref = useInView<HTMLDivElement>(active, "start");
  return <div ref={ref}>{children}</div>;
}

export default function TicketsTab({ onOpenEntity, deviceOptions, landing, onLanded }: {
  onOpenEntity: (id: string) => void;
  /** The villa's real devices, built once by FacilitySections (the edit form's picker). */
  deviceOptions: DeviceOption[];
  /** Where this tab was asked to land (screen.landing), taken once (`onLanded`): a ticket's card brought into view and
   *  marked (a notice's Open, a device window's or Open issues' link: its page, its folded Closed opened, its form only at
   *  a tap), a record's form (an open issue's "Edit ticket"), or "Open a ticket" pointed at a device (a device window's
   *  Open Ticket, an Inbox card's). */
  landing: Landing | null;
  onLanded: () => void;
}) {
  const { data, removeTicket } = useFmData();
  const terms = useFmTerms();
  // ⚠️ A HIDDEN DEVICE'S TICKET IS A CARD OF ITS OWN, AS IN OPEN ISSUES (architecture review item 8, 2026-11-13): under
  // "Other", opening nothing — the hidden device has no window. Which card, its room and its pill are the record card's
  // one answer (VillaDevices.recordCard), the Open issues' too (architecture review item 7, 2026-11-14)
  const { cardOfRecord, recordCard } = useVillaModel().devices;
  const { config, resolvedRooms } = useConfig();
  /** A ticket's room line: its card's (deviceGroups.recordCardRoom), a hidden device's too, as its Open issues card. */
  const roomOf = (t: FmTicket) => roomLabel(recordCardRoom(recordCard(t), t.room, resolvedRooms));
  const { entities } = useHA();
  /** Every card's buttons carried out: Done's form, Need help, Close's question, Reopen's form (WorkButtons). */
  const work = useCardWork();
  // VESTA's own timing, read again every minute as the Inbox's cards are (cockpit/useVillaAttention): a closed ticket
  // going from being confirmed to Closed
  const cadence = useAgent().status?.cadence ?? null;
  const now = useNow(60_000);
  // each ticket's one card (cockpitIssues `tickets`: its head, as the notice of its alert draws it), joined to VESTA's
  // message of its alert as that notice joins it (messagesModel.issueAsTold): the message is drawn inside the card
  // (messagesModel.messagePlaces lists it nowhere else)
  const { kept, issues } = useAnnouncements();
  const cardOf = (t: FmTicket): CardView => issueAsTold(cardOfTicket(issues, t), kept);

  const tickets = useMemo(() => ticketsByDevice(data.tickets, cardOfRecord), [data.tickets, cardOfRecord]);
  // ⚠️ IN PAGES OF TEN, AS CLOSED (owner, 2026-12-06: "long lists are pages of ten"); a card is a device's tickets
  const paged = usePaged(tickets, PAGE_CARDS);
  // ⚠️ THE CLOSED ONES ARE A SECTION OF THEIR OWN, FOLDED AND PAGED (owner, 2026-10-14): the VESTA Agent clears several
  // a day. Latest closed first; the server drops them after their retention window (supervisor-proxy _fm_expire).
  // ...THE TICKETS', NOT EVERY RECORD'S (owner, 2026-11-01): a fault the VESTA Agent cleared with nobody taking it on was
  // never a ticket, nor a ticket reopened and closed as a fault (fmEngine.closedTickets)
  // ...ONCE VESTA NO LONGER CONFIRMS THEM (owner, 2026-12-14): a closed ticket VESTA still reads again is listed after the
  // tickets in progress, saying when it closes, as the Inbox's Watch said it, never under Closed at the same time
  const closed = useMemo(() => closedTicketsNow(data, cadence, now), [data, cadence, now]);
  const confirming = useMemo(() => confirmingTickets(data, cadence, now), [data, cadence, now]);
  // the record open as its form, among the records this tab lists (ListEditor): reopened by VESTA, erased on another
  // tablet, it leaves the list and its form closes
  const listed = useMemo(() => [...tickets.flatMap((g) => g.records), ...confirming.map((c) => c.ticket), ...closed].map((t) => t.id),
    [tickets, confirming, closed]);
  // the superadmin code given by holding a card's pill, for the one form it opens: gone as soon as that form has it, so
  // no later Edit opens unlocked
  const [unlocked, setUnlocked] = useState<{ id: string; token: string } | null>(null);
  const editor = useListEditor(listed);
  useEffect(() => { if (unlocked && editor.editing === unlocked.id) setUnlocked(null); }, [unlocked, editor.editing]);
  const { authorize } = useSuperadmin();
  /** ⚠️ A CARD'S PILL HELD CHANGES WHO OPENED IT, AS IN ITS FORM (owner, 2026-12-31: held on the card, it erased the ticket). */
  const rename = (t: FmTicket, pill: string | undefined) => void authorize(openerIntent(pill)).then((token) => {
    if (!token) return;
    setUnlocked({ id: t.id, token });
    editor.edit(t.id);
  });
  /** The "Open a ticket" form, above the tickets: closed, or open (pointed at a device when one was named). */
  const [raising, setRaising] = useState<{ entity?: string } | null>(null);
  // ⚠️ A LINK OPENS THE TICKET'S CARD, NOT ITS FORM (review of 2026-12-14): in view and marked, on its page, its Closed
  // unfolded; editing is its Edit button. Its place in Closed is read once, at the landing: the list moving under
  // it never unfolds Closed again
  const [shown, setShown] = useState<{ id: string; closedAt: number; asked: number } | null>(null);
  // ⚠️ TAKEN ONCE (screen Landing): the form or the card asked for, then the landing is gone, so coming back to this tab
  // shows it as it was left, and the mark lasts this look only
  useEffect(() => {
    const target = landing?.target;
    if (!landing) return;
    const pageOf = (id: string) => {
      const at = tickets.findIndex((g) => g.records.some((r) => r.id === id));
      if (at >= 0) paged.go(Math.floor(at / PAGE_CARDS));
    };
    if (target?.kind === "edit") {
      // its form opens in its card's place: on that card's page
      pageOf(target.record);
      editor.edit(target.record);
    } else if (target?.kind === "ticket") {
      setShown({ id: target.id, closedAt: closed.findIndex((t) => t.id === target.id), asked: landing.asked });
      pageOf(target.id);
    } else if (target?.kind === "raise") {
      // the form keeps what was typed while the rest re-renders
      setRaising({ entity: target.device });
    }
    onLanded();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per landing
  }, [landing?.asked]);
  const isShown = (records: readonly FmTicket[]) => !!shown && records.some((r) => r.id === shown.id);
  const closedShow = shown ? { at: shown.closedAt, asked: `${shown.id}#${shown.asked}` } : undefined;

  /** One record, as every Facility card is drawn (RecordCard): its title, when/where/who, its notes, photos and
   *  reports, the cost of the work that resolved it. ⚠️ A TAP ON IT DOES NOTHING (owner, 2026-12-30: "it's hard to click on the
   *  photo thumbnail to open it, if the whole card is clickable"): its Edit button opens its form. */
  const record = (t: FmTicket, actions?: ReactNode, framed = true, stated = true) => {
    // ⚠️ AN EDIT TAKES ITS CARD'S PLACE (owner, 2026-11-01: editing a ticket opened a second card, its form, at the
    // top of the tab, out of view); the form brings itself into view (FmForm), and closes when its record leaves the
    // list (ListEditor)
    return editor.inPlace(t.id, card(t, actions, framed, stated),
      () => <FaultForm editing={t} tone={stripTone(cardFace(cardOf(t)).status)} unlocked={unlocked?.id === t.id ? unlocked.token : undefined} deviceOptions={deviceOptions} onDone={editor.close} />);
  };

  /** `stated`: the record says its state (its first line, its next check) and who moved it; false for a ticket's records
   *  after its first, whose card says them once. */
  const card = (t: FmTicket, actions?: ReactNode, framed = true, stated = true) => {
    const work = data.completions.find((c) => c.ticketId === t.id && c.costId);
    const cost = work ? data.costs.find((c) => c.id === work.costId) : undefined;
    const pill = recordDevicePill(t, { devices: { recordCard }, entityMap: config.entityMap, entities });
    // ⚠️ ITS HEAD IS THE TICKET'S ONE CARD'S (cockpitCard.ticketCard through cardFace, as its alert's notice draws it;
    // owner, 2026-11-05, the "Status on top" card): its device's name, its alert's name the strip's chip, its time, its icon; its
    // first line its device's live state in its colour (a leak sounding again: red) then its stage, or, its device right
    // again or the ticket being confirmed, when it closes ("Closes 14:49") with its (i); its next check (owner,
    // 2026-12-14: its Inbox card is gone); who moved it, never the stage or the time twice
    const view = cardOf(t), face = cardFace(view), who = face.parts[0]?.who ?? null;
    // its next check: the card's, or, right again ("Closes 14:49" its first line), its part's kept beside it
    const check = face.check ?? face.parts[0]?.check;
    // ⚠️ ITS ALERT'S MESSAGE INSIDE IT (owner, 2026-12-14: a ticket lives here alone): VESTA's card of its alert, its
    // photos, "To:" and Status, as the Inbox's card drew it in place of the record's own story (IssueCard LineWords)
    const told = view.lines[0] && toldStory(view.lines[0]);
    return (
      <RecordCard key={t.id} framed={framed} actions={actions} title={<CardName card={view} />}
        status={stated ? face.status : undefined}
        {...(isShown([t]) ? { tone: "cockpit-focus" } : {})}
        number={face.number}
        who={stated ? who : null}
        origin={view.lines.flatMap(beganSaid)}
        {...(stated && face.statusTip ? { statusTip: face.statusTip } : {})}
        {...(stated && check ? { check } : {})}
        // where it comes from, the icon its Inbox card leads with (owner, 2026-11-01, the audit)
        lead={face.icons ? <SourceIcons {...face.icons} /> : undefined}
        // ⚠️ WHAT IT SAYS NOW, ITS HISTORY FOLDED (owner, 2026-12-08: "where are the last 2 lines coming from, knowing
        // that I can only see this when I edit the ticket?"): its words are its details, as its form holds them; its
        // steps' notes and its last rename are its Status, folded, as every Cockpit card's (faultNotes.faultHistory)
        when={face.when} onHoldWhen={openedBy(t) ? () => rename(t, face.when) : undefined} notes={[ticketNote(t)]} photoIds={t.photoIds}
        {...(told ? { body: <><RecordNotes notes={[ticketNote(t)]} /><div className="messages-card-body"><AnnouncementContent announcement={told} /></div></> }
          : { story: storyLines(faultHistory(t), faultBegan(t)) })}
        pages={t.documentIds?.map((id, i, all) => (all.length > 1 ? { id, label: `Investigation report ${i + 1}`, short: `Report ${i + 1}` }
          : { id, label: "Investigation report", short: "Report" }))}
        amount={cost ? formatMoney(cost.amountIdr, terms.currency) : undefined}
        erase={{ title: "Erase this ticket", detail: t.title, run: (token) => removeTicket(t.id, token) }}
        // its device's room now, the stored one only with no device (owner, 2026-10-30: deviceGroups.recordCardRoom)
        room={roomOf(t)}
        // ⚠️ WHAT IT IS ABOUT, THEN ITS DEVICE'S LINK IN PARENTHESES (owner, 2026-12-31: "keep the link to the device in the
        // description, in line with the indicated description (between parentheses)"): its strip names the device, as an
        // issue's card; the device's name and what a tap opens as its Inbox card has them (attention.recordDevicePill)
        device={view.about
          ? <span className="fm-record-about">{view.about}{" "}
              <span className="fm-record-of">(<DeviceChip entityId={pill.opens} onOpenEntity={onOpenEntity} label={pill.label} />)</span></span>
          : <DeviceChip entityId={pill.opens} onOpenEntity={onOpenEntity} label={pill.label} />}
        // a guest reports a symptom from inside the villa, not a diagnosis
        pills={t.reportedBy === "guest" ? <span className="fm-clause guest">guest report</span> : undefined} />
    );
  };

  /** ⚠️ EVERY TAB'S BUTTONS DO THE SAME (architecture review, 2026-11-13; fm/workPress): a press that opens a form the
   *  card does not hold opens it here, as the Inbox's card opens it in this tab: a ticket's own form in its card's
   *  place, the ticket form pointed at a device above the tickets. */
  const open = (go: WorkGo) => (go.to === "editTicket" ? editor.edit(go.id) : setRaising({ entity: go.id }));

  /** A ticket in progress: ONE card — every record taken on with it, its pill on the first, its buttons inside at the
   *  bottom (owner, 2026-10-14: the device's name above it said again what its chip says; the pill and the buttons sat
   *  outside the card).
   *
   *  ⚠️ ONE PILL PER CARD (owner, 2026-11-03, "A": the Outdoor Entrance Lock's card held VESTA's alert and the night
   *  check's finding, opened as a ticket by one press, and both said "Ticket opened by Owner … In progress" while the
   *  tab's count, one per device, said 1): the first record says the card's state, the others do not repeat it. */
  const ticket = (g: DeviceWork) => {
    const records = g.records.map(workRecord);
    const buttons = <WorkButtons actions={ticketActions(records)} cardKey={g.key} work={work} asked={helpAsked(records)} onOpen={open} />;
    // its first record says the card's state and its next check (the soonest of its records': cockpitIssues), once
    const drawn = g.records.length === 1 ? record(g.records[0], buttons) : (
      // several records of one device: one frame, its buttons its last part, under every record (RecordCard rule 6)
      <RecordGroup actions={buttons}>
        {g.records.map((t, i) => record(t, <WorkButtons actions={[editRecord(t.id)]} cardKey={`${g.key}:${t.id}`} work={work} onOpen={open} />, false, i === 0))}
      </RecordGroup>
    );
    // its Close form under it (WorkButtons CardStage)
    return <InView key={g.key} active={isShown(g.records)}>{drawn}<CardStage work={work} holds={(key) => key === g.key} /></InView>;
  };

  return (
    <div className="fm-stack">
      {/* the tab's own button, at the right of its first line: the one Open Ticket (WorkButton) */}
      <div className="tickets-toolbar">
        <WorkButton kind="raiseTicket" onClick={() => setRaising({})} />
      </div>
      {raising && (
        <FaultForm key={raising.entity ?? "new"} presetEntity={raising.entity} deviceOptions={deviceOptions}
          onDone={() => setRaising(null)} />
      )}

      {/* the tab's count and this line are the tickets in progress; those being confirmed are listed after, uncounted */}
      {tickets.length === 0 && (
        // THE Cockpit card, as every other (owner, 2026-10-22)
        <RecordCard lead={<Wrench size={16} className="muted" aria-hidden="true" />} title={<span className="with-tip">
          No ticket in progress
          <InfoTip label="About tickets">A fault in Inbox › Open issues becomes a ticket only when you press Open Ticket on its card.</InfoTip>
        </span>} />
      )}
      {tickets.length > 0 && <div className="fm-list">{paged.page.map(ticket)}</div>}
      {tickets.length > 0 && <Pager paged={{ ...paged, go: (to) => work.guarded(() => paged.go(to)) }} />}
      {/* closed, VESTA still confirming: its Watch line ("Closes 02:00") as its state, as the Inbox's Watch card, and the
          Reopen Closed gives it (review of 2026-12-14: a person's own ticket waited till the nightly check without it) */}
      {confirming.length > 0 && <div className="fm-list">{confirming.map((c) => (
        <InView key={c.ticket.id} active={isShown([c.ticket])}>
          {record(c.ticket, <WorkButtons actions={[...closedActions(workRecord(c.ticket), closedTold(c.ticket).reopen), editRecord(c.ticket.id)]}
            cardKey={`confirming:${c.ticket.id}`} work={work} onOpen={open} />)}
          <CardStage work={work} holds={(key) => key === `confirming:${c.ticket.id}`} />
        </InView>
      ))}</div>}

      <FoldedList title="Closed" rows={closed} empty="No ticket closed yet." show={closedShow} guard={work.guarded}
        tip="Finished tickets, the latest closed first. A ticket reopened is a fault again, in Inbox › Open issues; one VESTA cleared by itself is a ticket in progress again.">
        {(t) => (
          // reopened, it is a fault again, back in Open issues, or a ticket again (closedTold) (the VESTA Agent reads it, never guesses)
          <InView key={t.id} active={isShown([t])}>
            {record(t, <WorkButtons actions={[...closedActions(workRecord(t), closedTold(t).reopen), editRecord(t.id)]} cardKey={`closed:${t.id}`} work={work} onOpen={open} />)}
            <CardStage work={work} holds={(key) => key === `closed:${t.id}`} />
          </InView>
        )}
      </FoldedList>

    </div>
  );
}
