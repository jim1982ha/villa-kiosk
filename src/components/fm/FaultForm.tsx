// src/components/fm/FaultForm.tsx
// THE form for a fault: raising one (Messages' "Open a ticket", a device window's Open Ticket) and editing one (a
// ticket in the Tickets tab). ONE form for both: a fault raised in a hurry from a phone — often a device and four
// words — is exactly the record someone later corrects or adds photos to, and a second, subtly different edit form is
// how the two drift apart. Lived inside the Faults tab until the Overview took over raising (owner, 2026-10-14).
//
// DeviceSearchPicker reaches every device of the villa, with free text for one that is not in its list (a spare part,
// something not wired into Home Assistant). The "devices offline" shortlist it once carried is gone: those devices
// are lines of the same Open issues list, beside it.

import { useEffect, useState } from "react";
import { useEntityLabel } from "@/hooks/useEntityLabel";
import { useFmData } from "@/fm/FmDataContext";
import type { FmTicket } from "@/fm/fmTypes";
import { alertLabel, alertNumberOf, faultName, faultBegan, recordLife } from "@/fm/fmEngine";
import { recordDevicePill } from "@/config/attention";
import { useVillaModel } from "@/config/VillaModel";
import { useConfig } from "@/config/ConfigContext";
import { useHA } from "@/ha/HAStateStore";
import EvidenceRow from "./EvidenceRow";
import NotesField from "./NotesField";
import DeviceSearchPicker, { type DeviceOption } from "./DeviceSearchPicker";
import { useDeviceChoice } from "./useDeviceChoice";
import { useRecordPlace } from "./useRecordPlace";
import OpenerName from "./OpenerName";
import { useOpenerName } from "./useOpenerName";
import FormActions from "./FormActions";
import FmForm from "./FmForm";
import { Pill, type StripTone } from "./RecordCard";
import { momentText } from "@/utils/dateText";

export default function FaultForm({ editing, tone, unlocked, presetEntity, deviceOptions, onDone }: {
  /** The record being edited; absent when raising a new fault. */
  editing?: FmTicket;
  /** The superadmin code given on its card, to change who opened it (useOpenerName). */
  unlocked?: string;
  /** The colour of the card it takes the place of (FmForm). */
  tone?: StripTone;
  /** Raise a fault already pointed at this device (a device window's Open Ticket). The title stays EMPTY on purpose:
   *  someone reporting by hand usually describes what Home Assistant cannot see (a dripping tap), and a
   *  pre-written guess tends to be saved as it is. */
  presetEntity?: string;
  /** The villa's real devices, built once by the caller (FacilitySections / Messages) — a form deriving its own
   *  list is how a picker came to offer entries no other screen showed. */
  deviceOptions: DeviceOption[];
  /** `saved`: false when it was cancelled. */
  onDone: (saved: boolean) => void;
}) {
  const { addTicket, updateTicket } = useFmData();
  const place = useRecordPlace();
  const label = useEntityLabel();
  const device = useDeviceChoice();
  const { deviceText, entityId } = device;
  // ⚠️ THE FORM SAYS WHAT ITS CARD SAYS (owner, 2026-12-08: the card read "Timmerflotte_2623 Temperature … offline for
  // over 10d 1h", its form "Timmerflotte_2623 Humidity … 9d 3h"): its title as the card names it now (fmEngine.faultName:
  // a title VESTA keeps up to date says its time as of now, the stored words say it as of VESTA's last rename), its
  // device as the card names it (attention.recordDevicePill: the device its entity folds onto)
  const [shownTitle] = useState(() => (editing ? faultName(editing) : ""));
  const [title, setTitle] = useState(shownTitle);
  const { devices } = useVillaModel();
  const { config } = useConfig();
  const { entities } = useHA();
  const [note, setNote] = useState(editing?.note ?? "");
  /** A new ticket's: who opened it (owner, 2026-12-31), as the form under a problem's card asks (StageForm). */
  const [who, setWho] = useState("");
  const [photoIds, setPhotoIds] = useState<string[]>(editing?.photoIds ?? []);
  const opener = useOpenerName(editing, unlocked);
  // held, the header's pill asks for the superadmin code, then who opened it can be typed; a tap does nothing. Once: the
  // box open, the pill is only read, so the focus goes to the box and no second hold empties it
  const onHold = opener && opener.typed === null ? opener.unlock : undefined;
  /** Why the last save was refused — the form keeps what was typed. */
  const [formError, setFormError] = useState<string | null>(null);

  // The device, once, when the form opens: the record's, or the one it was raised from.
  useEffect(() => {
    const id = editing?.entityId ?? presetEntity;
    const named = editing?.entityId
      ? recordDevicePill(editing, { devices, entityMap: config.entityMap, entities }).label : undefined;
    if (id || editing?.deviceLabel) device.selectDevice(id ?? "", named ?? editing?.deviceLabel ?? (id ? label(id) : ""));
    // label() reads live config/entities; re-running on those would reset the form mid-edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing?.id, presetEntity]);

  // A person OPENS A TICKET (owner, 2026-10-14): what they open starts in progress, in the Tickets tab.
  // ...and a record is called a ticket only while it is one, or closed as one (its life: recordLife, owner 2026-11-01)
  const number = editing ? alertNumberOf(editing) : undefined;
  const heading = !editing ? "Open a ticket" : recordLife(editing).ticket ? "Edit ticket" : "Edit fault";
  const deviceField = (
    <div className="named-field">
      <span>Device (search, or type one not listed)</span>
      <DeviceSearchPicker
        {...device.pickerProps}
        onSelect={(opt) => device.selectDevice(opt.entityId, opt.label)}
        options={deviceOptions}
      />
    </div>
  );
  const titleField = (
    <label className="named-field">
      <span>Title</span>
      {/* One line: the headline someone scans a list for; what is actually wrong belongs below.
          ⚠️ THE CARD'S TITLE, SAID SO (owner, 2026-11-01: "i don't see how i can change the title"): this field was
          "Summary", and the alert's number before the words on the card was nowhere: it stays, the words change. */}
      <span className="fm-title-field">
        {number !== undefined && <Pill text={alertLabel(number, editing?.alertPriority)} />}
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Pool pump not starting" />
      </span>
    </label>
  );
  return (
    <FmForm title={heading} when={editing && (opener?.pill ?? momentText(faultBegan(editing)))} tone={tone} onHoldWhen={onHold} onCancel={() => onDone(false)}>
      {/* editing, its title first, as its card says it (owner, 2026-12-30); opening one, the device it is about */}
      {editing ? <>{titleField}{opener?.typed != null && <OpenerName typed={opener.typed} setTyped={opener.setTyped} />}{deviceField}</>
        : <>{deviceField}{titleField}<OpenerName optional typed={who} setTyped={setWho} /></>}
      <NotesField
        label="Details (optional)"
        value={note}
        onChange={setNote}
        placeholder="What exactly happens, when it started, anything already tried…"
        rows={3}
      />
      <div className="named-field">
        <span>Photo evidence</span>
        <EvidenceRow photoIds={photoIds} onChange={setPhotoIds} />
      </div>
      <FormActions
        error={formError} onCancel={() => onDone(false)} disabled={!title.trim()}
        saveLabel={editing ? "Save changes" : "Open Ticket"}
        onSave={async () => {
          // the title left as shown is the record's own, kept as stored (VESTA keeps it up to date)
          const kept = editing !== undefined && title.trim() === shownTitle;
          const fields = {
            title: kept ? editing.title : title.trim(),
            // words typed replace those VESTA keeps up to date ("offline for 3d"), or the card would keep showing those
            ...(editing?.titlePattern && !kept ? { titlePattern: undefined } : {}),
            ...place(entityId, deviceText),   // the device, its name and room: ONE builder (fm/recordPlace)
            note: note.trim() || undefined,
            photoIds,
          };
          // who opened it, corrected: its superadmin code goes with this save, asked again when the first ran out
          const renamed = await opener?.toSave();
          if (renamed === null) return;
          // Same fields either way — updateTicket leaves status, openedAt and resolvedAt alone, so correcting a
          // description never rewrites the record's history.
          const { done, note: why } = editing ? await updateTicket(editing.id, fields, renamed) : await addTicket(fields, { asTicket: true, who });
          // Closed only when saved or queued: a refused save used to throw away what was typed (2.496.252).
          if (done) onDone(true); else setFormError(why);
        }}
      />
    </FmForm>
  );
}
