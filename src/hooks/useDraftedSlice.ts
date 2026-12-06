// src/hooks/useDraftedSlice.ts
// A dialog that edits a SLICE of the config, with what it changed to go back from: what its controls show, how a
// change is written, whether anything changed since it opened, Save, Cancel and Back, in one place. The rules are its
// store's (config/pendingEdits: the ledger, the waiting entries, Save, Cancel, Back) and each setting's kind is the
// table's (config/dialogSettings); this is their React half.
//
// ⚠️ ONE COPY OF EACH VALUE. The Settings window used to keep its own `useState` copy of four fields beside the draft
// mechanism, re-seeded by hand on Discard (2.496.194). Here the controls read `view`, the live config with only the
// values being typed laid over it, and Discard clears those.
//
// ⚠️ CANCEL TAKES BACK WHAT THIS DIALOG SET, NOTHING ELSE (2.496.499): its ledger, item by item (configSlice
// recordEdit). A write from elsewhere on this tablet or from another tablet never enters it.
//
// ⚠️ NOTHING IT CHANGES LEAVES THIS DEVICE BEFORE SAVE (architecture review, 2026-12-05): its ledger's items are put
// back in what the shared store is sent while it is open (config/pendingEdits withUnsavedPutBack).
//
// ⚠️ THE SLICE'S KEYS ARE THE ONLY KEYS `set` ACCEPTS. A control that writes a key not in the list is a type error: the
// key would otherwise be silently un-revertable (Discard restores its siblings and leaves it).

import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { AppConfig } from "@/config/AppConfig";
import { useConfig } from "@/config/ConfigContext";
import { PendingEdits, subscribeOpenDialogs } from "@/config/pendingEdits";
import { kindOfKey, TYPED_DELAY_MS } from "@/config/dialogSettings";
import { useAppNotice } from "@/components/hud/AppNotice";
import { draftedView, sliceOf, withReplaced, type ReplacedSubject, type Slice } from "@/config/configSlice";

export interface DraftedSlice<K extends keyof AppConfig> {
  /** What every control renders from. */
  view: Slice<K>;
  /** Change values, each by its key's kind (config/dialogSettings): a `now` key written at once, a `typed` one shown
   *  at once and written after the one pause (a slider drag is one write). `stored` is what to write when it differs
   *  from what to show (a title shown as typed, stored trimmed). */
  set: (shown: Partial<Slice<K>>, opts?: { stored?: Partial<Slice<K>> }) => void;
  /** Anything THIS dialog changed since it opened (or was last saved) and has not put back; no other write is one. */
  dirty: boolean;
  /** Keep the changes (PendingEdits.save): `true` at once with nothing held; else once every held change landed,
   *  `false` when one did not (it stays held, said in `problem`, for Save again or Cancel), or when a number typed was
   *  none (said as it is let go: the window stays for the line to be read). */
  save: () => boolean | Promise<boolean>;
  /** A held change Save could not send, in words (the footer's error); null otherwise. */
  problem: string | null;
  /** Save is sending the held changes. */
  saving: boolean;
  /** Put back exactly what this dialog changed and return the slice as it then is, for the caller to re-apply
   *  anything it drives directly. */
  discard: () => Slice<K>;
  /** Opened over another dialog that is still open (Advanced Settings over Settings): that dialog's Save and Cancel
   *  are this one's, so it draws none of its own. */
  nested: boolean;
  /** Write the slice's typed value now (leaving its field): nothing held or chosen goes with it. */
  flush: () => void;
  /** The dialog goes away without Save or Cancel (Back): PendingEdits.close. Also run as it unmounts. */
  close: () => void;
  /** The dialog's one store, for its controls (PendingFields / useDialogSetting). */
  pending: PendingEdits;
  /** This dialog's changes another tablet has since replaced (configSlice ledgerOnRemote), for the dialog to say
   *  (components/settings/RemoteReplacedNote); gone when dismissed or when the dialog closes. */
  replaced: ReplacedSubject[];
  dismissReplaced: () => void;
}

const DRAFT = "slice";

/** `typedDelayMs`: the one pause of a typed value (config/dialogSettings TYPED_DELAY_MS); a test shortens it. */
export function useDraftedSlice<K extends keyof AppConfig>(keys: readonly K[], typedDelayMs = TYPED_DELAY_MS): DraftedSlice<K> {
  const { config, update, editByDialog, onDialogEdit, onRemoteChange } = useConfig();
  // the dialog's writes are its own: recorded in its ledger (and any other open draft's) as they land
  const [pending] = useState(() => new PendingEdits(editByDialog, keys, typedDelayMs));
  pending.write = editByDialog;
  pending.keys = keys;
  // a number that was none is said where every problem is (the villa view's notices), whichever way it was let go
  const notice = useAppNotice();
  pending.say = (text) => notice({ text, tone: "alert" });
  const size = () => pending.size;
  const waitingCount = useSyncExternalStore(pending.subscribe, size, size);
  // ⚠️ A VALUE STILL WAITING WHEN THE DIALOG GOES AWAY IS WRITTEN, AND A CHANGE WAITING FOR SAVE GOES TO THE DIALOG
  // UNDER IT (owner, 2026-11-25): PendingEdits.close, directly, never from inside a state updater. Re-read as dialogs
  // open and close: one opened in the same commit as the one under it registers after it.
  const readUnder = () => pending.under;
  const under = useSyncExternalStore(subscribeOpenDialogs, readUnder, readUnder);
  useLayoutEffect(() => {
    pending.open();
    return () => { pending.close(); pending.closed(); };
  }, [pending]);
  const [heard, setHeard] = useState(0);
  const [typing, setTyping] = useState<Partial<Slice<K>>>({});
  const [replaced, setReplaced] = useState<ReplacedSubject[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const latest = useRef(config);
  latest.current = config;
  // its own writes, recorded inside the config's own update (ConfigContext onDialogEdit)
  useEffect(() => onDialogEdit((prev, next) => pending.record(prev, next)), [onDialogEdit, pending]);
  // A change from ANOTHER tablet (DeviceConfigSync, on a pull and after a push) never enters the ledger: the items of
  // it the change touches go back to the other tablet's value on Cancel, and those it took over are said (one line
  // per device), never a field flipping by itself with Save going grey.
  useEffect(() => onRemoteChange((change) => {
    const r = pending.heardRemote(latest.current, change);
    if (r.length > 0) setReplaced((said) => withReplaced(said, r));
    setHeard((n) => n + 1);
  }), [onRemoteChange, pending]);
  // compared item by item once per config (the ledger can hold the villa's whole entity map): never per render
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the ledger is the store's, moved with `config` or `heard`
  const dirty = useMemo(() => pending.dirtyOn(config), [config, heard, waitingCount]);

  return {
    view: draftedView(config, keys, typing),
    set: (shown, opts = {}) => {
      const stored: Partial<Slice<K>> = { ...shown, ...opts.stored };
      const now: Partial<Slice<K>> = {}, typed: Partial<Slice<K>> = {}, typedShown: Partial<Slice<K>> = {};
      for (const k of Object.keys(stored) as K[]) {
        if (kindOfKey(k) !== "typed") now[k] = stored[k];
        else {
          typed[k] = stored[k];
          if (k in shown) typedShown[k] = shown[k];
        }
      }
      if (Object.keys(now).length > 0) {
        // Nothing to lay over the config: it is written at once. Drop any typed value of the same keys so the view
        // follows the config.
        setTyping((t) => {
          const next = { ...t };
          for (const k of Object.keys(now)) delete next[k as K];
          return next;
        });
        editByDialog(now as Partial<AppConfig>);
      }
      if (Object.keys(typed).length > 0) {
        setTyping((t) => ({ ...t, ...typedShown }));
        pending.stage(DRAFT, undefined, { ...(pending.writeOf(DRAFT) as Partial<AppConfig> | undefined), ...typed });
      }
    },
    dirty,
    save: () => {
      setProblem(null);
      // what is waiting is kept, so written as such (the config's plain update): never recorded as a change to cancel
      const r = pending.save(update);
      setHeard((n) => n + 1);
      if (typeof r === "boolean") return r;
      setSaving(true);
      return r.then(({ kept, problems }) => {
        setSaving(false);
        setProblem(problems.length > 0 ? problems.join(" ") : null);
        return kept;
      });
    },
    problem,
    saving,
    discard: () => {
      // put back on the config as it is when the write lands: what this dialog changed, and nothing else
      const undo = pending.cancel(update);
      setProblem(null);
      setTyping({});
      setHeard((n) => n + 1);
      return sliceOf({ ...config, ...undo(config) } as AppConfig, keys);
    },
    nested: under !== null,
    // ⚠️ THE TYPED VALUE ONLY: it was every waiting change, so leaving the title field sent the chat lists held for Save
    flush: () => pending.commit(DRAFT),
    close: () => pending.close(),
    pending,
    replaced,
    dismissReplaced: () => setReplaced([]),
  };
}
