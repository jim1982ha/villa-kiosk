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
// card. Both draw cockpitIssues' card of the ticket (cockpitCard.ticketCard) through cardFace now (TicketCard).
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
import { cardFace } from "@/config/cockpitCard";
import { useVillaModel } from "@/config/VillaModel";
import { useFmData } from "@/fm/FmDataContext";
import { closedTicketsNow, confirmingTickets } from "@/fm/faultStanding";
import { useAgent } from "@/agent/AgentContext";
import { useNow } from "@/hooks/useInterval";
import { closedActions, editRecord, helpAsked, ticketActions, ticketsByDevice, workRecord, type DeviceWork } from "@/fm/deviceWork";
import type { FmTicket } from "@/fm/fmTypes";
import RecordCard, { RecordGroup, stripTone } from "./RecordCard";
import TicketCard, { useTicketView } from "./TicketCard";
import FaultForm from "./FaultForm";
import { useListEditor } from "./ListEditor";
import { openerIntent } from "./useOpenerName";
import { useSuperadmin } from "@/auth/SuperadminGate";
import type { DeviceOption } from "./DeviceSearchPicker";
import { closedTold } from "@/fm/faultConfirm";
import WorkButtons, { CardStage, WorkButton, useCardWork, type Stage } from "./WorkButtons";
import type { WorkGo } from "@/fm/workPress";
import FoldedList from "@/components/common/FoldedList";
import { Pager, usePaged, PAGE_CARDS } from "@/components/common/Paged";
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
   *  marked (a notice's Open, its card's device link in a device window, Open issues' link: its page, its folded Closed opened, its form only at
   *  a tap), a record's form (an open issue's "Edit ticket"), or "Open a ticket" pointed at a device (a device window's
   *  Open Ticket, an Inbox card's). */
  landing: Landing | null;
  onLanded: () => void;
}) {
  const { data } = useFmData();
  // ⚠️ A HIDDEN DEVICE'S TICKET IS A CARD OF ITS OWN, AS IN OPEN ISSUES (architecture review item 8, 2026-11-13): under
  // "Other", opening nothing — the hidden device has no window. Which card, its room and its pill are the record card's
  // one answer (VillaDevices.recordCard), the Open issues' too (architecture review item 7, 2026-11-14)
  const { cardOfRecord } = useVillaModel().devices;
  // VESTA's own timing, read again every minute as the Inbox's cards are (cockpit/useVillaAttention): a closed ticket
  // going from being confirmed to Closed
  const cadence = useAgent().status?.cadence ?? null;
  const now = useNow(60_000);
  const cardOf = useTicketView();

  const tickets = useMemo(() => ticketsByDevice(data.tickets, cardOfRecord), [data.tickets, cardOfRecord]);
  // ⚠️ THE CLOSED ONES ARE A SECTION OF THEIR OWN, FOLDED AND PAGED (owner, 2026-10-14): the VESTA Agent clears several
  // a day. Latest closed first; the server drops them after their retention window (supervisor-proxy _fm_expire).
  // ...THE TICKETS', NOT EVERY RECORD'S (owner, 2026-11-01): a fault the VESTA Agent cleared with nobody taking it on was
  // never a ticket, nor a ticket reopened and closed as a fault (fmEngine.closedTickets)
  // ...ONCE VESTA NO LONGER CONFIRMS THEM (owner, 2026-12-14): a closed ticket VESTA still reads again is listed after the
  // tickets in progress, saying when it closes, as the Inbox's Watch said it, never under Closed at the same time
  const closed = useMemo(() => closedTicketsNow(data, cadence, now), [data, cadence, now]);
  const confirming = useMemo(() => confirmingTickets(data, cadence, now), [data, cadence, now]);
  // the one form open in this tab, among the records it lists (ListEditor): reopened as a fault, erased on another
  // tablet, it leaves the list and its form closes
  const listed = useMemo(() => [...tickets.flatMap((g) => g.records), ...confirming.map((c) => c.ticket), ...closed].map((t) => t.id),
    [tickets, confirming, closed]);
  // the superadmin code given by holding a card's pill, for the one form it opens: gone as soon as that form has it, so
  // no later Edit opens unlocked
  const [unlocked, setUnlocked] = useState<{ id: string; token: string } | null>(null);
  const editor = useListEditor<Stage>(listed);
  /** Every card's buttons carried out: Done's form, Need help, Close's question, Reopen's form (WorkButtons). */
  const work = useCardWork(editor);
  // ⚠️ IN PAGES OF TEN, AS CLOSED (owner, 2026-12-06: "long lists are pages of ten"); a card is a device's tickets
  const paged = usePaged(tickets, PAGE_CARDS, { form: editor.inRow((g) => [g.key, ...g.records.map((t) => t.id)]) });
  useEffect(() => { if (unlocked && editor.editing === unlocked.id) setUnlocked(null); }, [unlocked, editor.editing]);
  const { authorize } = useSuperadmin();
  /** ⚠️ A CARD'S PILL HELD CHANGES WHO OPENED IT, AS IN ITS FORM (owner, 2026-12-31: held on the card, it erased the ticket). */
  const rename = (t: FmTicket, pill: string | undefined) => void authorize(openerIntent(pill)).then((token) => {
    if (!token) return;
    editor.edit(t.id, () => setUnlocked({ id: t.id, token }));
  });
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
      // its form opens in its card's place, the list on that card's page
      editor.edit(target.record);
    } else if (target?.kind === "ticket") {
      setShown({ id: target.id, closedAt: closed.findIndex((t) => t.id === target.id), asked: landing.asked });
      pageOf(target.id);
    } else if (target?.kind === "raise") {
      editor.add(target.device);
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
    return editor.inPlace(t.id,
      <TicketCard key={t.id} ticket={t} actions={actions} framed={framed} stated={stated} focused={isShown([t])} erasable
        onOpenEntity={onOpenEntity} onRename={(pill) => rename(t, pill)} />);
  };

  /** ⚠️ EVERY TAB'S BUTTONS DO THE SAME (architecture review, 2026-11-13; fm/workPress): a press that opens a form the
   *  card does not hold opens it here, as the Inbox's card opens it in this tab: a ticket's own form in its card's
   *  place, the ticket form pointed at a device above the tickets. */
  const open = (go: WorkGo) => (go.to === "editTicket" ? editor.edit(go.id) : editor.add(go.id));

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
        <WorkButton kind="raiseTicket" onClick={() => editor.add()} />
      </div>
      {/* the "Open a ticket" form, pointed at a device when one was named; closed, the newest tickets (the one just
          opened among them) are the page shown */}
      {editor.adding && (
        <FaultForm key={editor.about ?? "new"} presetEntity={editor.about} deviceOptions={deviceOptions}
          onDone={(saved) => { editor.close(); if (saved) paged.go(0); }} />
      )}
      {editor.drawn((id) => {
        const t = data.tickets.find((x) => x.id === id);
        return t && <FaultForm editing={t} tone={stripTone(cardFace(cardOf(t)).status)} unlocked={unlocked?.id === id ? unlocked.token : undefined}
          deviceOptions={deviceOptions} onDone={editor.close} />;
      })}

      {/* the tab's count and this line are the tickets in progress; those being confirmed are listed after, uncounted */}
      {tickets.length === 0 && (
        // THE Cockpit card, as every other (owner, 2026-10-22)
        <RecordCard lead={<Wrench size={16} className="muted" aria-hidden="true" />} title={<span className="with-tip">
          No Tickets in Progress
          <InfoTip label="Ticket Information">A fault in Inbox › Open Issues becomes a ticket only when Open Ticket is selected on its card.</InfoTip>
        </span>} />
      )}
      {tickets.length > 0 && <div className="fm-list">{paged.page.map(ticket)}</div>}
      {tickets.length > 0 && <Pager paged={paged} />}
      {/* closed, VESTA still confirming: its Watch line ("Closes 02:00") as its state, as the Inbox's Watch card, and the
          Reopen Closed gives it (review of 2026-12-14: a person's own ticket waited till the nightly check without it) */}
      {confirming.length > 0 && <div className="fm-list">{confirming.map((c) => (
        <InView key={c.ticket.id} active={isShown([c.ticket])}>
          {record(c.ticket, <WorkButtons actions={[...closedActions(workRecord(c.ticket), closedTold(c.ticket).reopen), editRecord(c.ticket.id)]}
            cardKey={`confirming:${c.ticket.id}`} work={work} onOpen={open} />)}
          <CardStage work={work} holds={(key) => key === `confirming:${c.ticket.id}`} />
        </InView>
      ))}</div>}

      <FoldedList title="Closed" rows={closed} empty="No Records Available" show={closedShow} form={editor.inRow((t: FmTicket) => [t.id, `closed:${t.id}`])}
        tip="Closed tickets, most recent first. A reopened ticket reverts to a fault in Inbox › Open Issues; a ticket cleared automatically by VESTA reverts to a ticket in progress.">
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
