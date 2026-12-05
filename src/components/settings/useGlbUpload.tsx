// src/components/settings/useGlbUpload.tsx
// Central GLB/room-data upload — pushes straight into the add-on's /data
// store via the supervisor-proxy (no SSH/Samba, no path to configure).
// Used by ConfigEditorModal's header and by the no-model and too-heavy screens (Owner only).
//
// The operation itself — what is checked, in what order it is written, what
// the person is told — is utils/modelUpload's. This hook holds its progress
// state, adopts the uploaded room data into this device's config, and tells
// modelLifecycle the model was replaced (which reloads the villa once).

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { Upload } from "lucide-react";
import Button from "@/components/common/Button";
import ProblemLine from "@/components/common/ProblemLine";
import { useConfig } from "@/config/ConfigContext";
import { anyDialogUnsaved } from "@/config/pendingEdits";
import { closeAllWindows } from "@/hooks/useBackToClose";
import { roomDataPatch } from "@/config/roomData";
import { uploadCentralModel } from "@/utils/centralModel";
import { modelLifecycle, useModel } from "@/utils/modelLifecycle";
import { planModelUpload, runModelUpload, uploadReport, type UploadKind } from "@/utils/modelUpload";

/** What an upload in flight says, ONCE for every screen that shows one (architecture review K, 2026-10-24: Advanced
 *  Settings and the no-model screen each wrote their own): `words` beside the icon, `mark` the short form a phone keeps
 *  on the icon when the words are hidden ("42%", "↻2"); `done`, an upload that just landed, the model reloading. Both
 *  null while nothing uploads. */
export function uploadProgress(busy: boolean, pct: number | null, retry: { attempt: number; of: number } | null,
  done = false): { words: string | null; mark: string | null } {
  if (!busy) return done ? { words: "Uploaded, reloading…", mark: "✓" } : { words: null, mark: null };
  if (retry) return { words: `Retrying (${retry.attempt} of ${retry.of})…`, mark: `↻${retry.attempt}` };
  return { words: `Uploading… ${pct ?? 0}%`, mark: `${pct ?? 0}%` };
}

export function useGlbUpload(enabled: boolean) {
  const { config, update } = useConfig();
  const configRef = useRef(config);
  configRef.current = config;
  const model = useModel();
  // The add-on's answer is modelLifecycle's; asked here only if the villa's
  // load has not asked yet (cached once it answers).
  useEffect(() => { if (enabled) void modelLifecycle.addonConfig(); }, [enabled]);

  const glbUploadRef = useRef<HTMLInputElement>(null);
  const [uploadBusy, setUploadBusy] = useState<null | UploadKind>(null);
  // ⚠️ ONLY WHAT WENT WRONG IS A LINE (owner, 2026-11-13: "Uploaded 17.9 MB → villa.glb with its room data.
  // Reloading…" came as a green band over the Villa tab, pushing every setting down): progress, a retry and a landed
  // upload are said on the button itself (uploadProgress); a refusal or a failure, which the person must read, below
  const [uploadMsg, setUploadMsg] = useState<{ text: string; ok: boolean } | null>(null);
  const [uploaded, setUploaded] = useState(false);
  useEffect(() => {
    if (!uploaded) return;
    const t = setTimeout(() => setUploaded(false), 5000);
    return () => clearTimeout(t);
  }, [uploaded]);
  /** 0-100 while a chunked upload is in flight, null otherwise. */
  const [uploadPct, setUploadPct] = useState<number | null>(null);
  // A stalled chunk is retried (centralModel.ts's postUploadRequest), which from the
  // outside looks exactly like a frozen percentage for up to 45s — the reported
  // symptom was "the upload badge never progresses and nothing happens". Say so
  // instead: the button says "Retrying (2 of 5)…" and its pill the attempt
  // number, both cleared the moment a chunk lands.
  const [uploadRetry, setUploadRetry] = useState<{ attempt: number; of: number } | null>(null);

  /** The ONE upload entry point: a lone .glb, a .glb + its .rooms.json picked
   *  together, or a lone .rooms.json. See utils/modelUpload. */
  const uploadGlbAndRooms = async (files: File[]) => {
    setUploadMsg(null);
    setUploaded(false);
    const plan = await planModelUpload(files);
    if (!plan.ok) {
      setUploadMsg({ text: plan.message, ok: false });
      return;
    }
    setUploadRetry(null);
    const outcome = await runModelUpload(plan.steps, async (step) => {
      setUploadBusy(step.kind);
      setUploadPct(0);
      try {
        return await uploadCentralModel(
          step.file, step.kind, step.file.name,
          (sent, total) => {
            setUploadRetry(null); // a chunk landed — whatever stalled is over
            setUploadPct(Math.round((sent / total) * 100));
          },
          (attempt, of) => {
            setUploadRetry({ attempt, of });
          },
        );
      } finally {
        setUploadRetry(null);
      }
    });
    setUploadBusy(null);
    setUploadPct(null);
    // The room data was written for every device: adopt it here at once, as
    // the owner's deliberate replacement of the plan (roomDataPatch "upload").
    if (outcome.written.some((w) => w.kind === "rooms")) {
      const patch = roomDataPatch(config, plan.rooms, "upload");
      if (patch) update(patch);
    }
    const report = uploadReport(outcome);
    if (report.ok) setUploaded(true);
    else setUploadMsg({ text: report.text, ok: false });
    // One call: the add-on is asked afresh (the upload has landed, so its
    // answer already carries the new version) and the villa reloads once.
    if (!report.reload) return;
    const before = modelLifecycle.snapshot().generation;
    await modelLifecycle.replaced();
    // ⚠️ THE NEW VILLA, NOT THE WINDOWS (owner, 2026-12-05: "once it's loaded without error, automatically close the
    // advanced settings and the settings"): once the uploaded model is in the 3D view, every window closes and the
    // person sees it. A load that ended on another screen (an error, too heavy) leaves them open, its message there;
    // and so does a change still waiting for Save, which closing (each window's Cancel) would throw away.
    // (No version moved: the villa on screen already is this model.)
    const shown = modelLifecycle.snapshot().generation === before
      ? modelLifecycle.snapshot().state.kind === "ready"
      : await modelLifecycle.shownAfter(before);
    if (report.ok && shown && !anyDialogUnsaved(configRef.current)) {
      closeAllWindows();
    }
  };

  return {
    addonCfg: model.addon,
    loadedModel: model.loaded,
    uploadBusy,
    uploadPct,
    uploadRetry,
    progress: uploadProgress(uploadBusy !== null, uploadPct, uploadRetry, uploaded),
    uploadMsg,
    glbUploadRef,
    uploadGlbAndRooms,
    openPicker: () => glbUploadRef.current?.click(),
  };
}

/** The hidden file input every upload entry point opens (openPicker): a lone
 *  .glb, a .glb with its .rooms.json, or a lone .rooms.json. One element for
 *  Settings and the no-model screen (written out in both until 2.496.263). */
export function ModelFileInput({ upload }: { upload: ReturnType<typeof useGlbUpload> }) {
  return (
    <input
      ref={upload.glbUploadRef} type="file" multiple hidden
      accept=".glb,.json,application/json,model/gltf-binary"
      onChange={(e) => {
        const files = Array.from(e.target.files ?? []);
        e.target.value = "";
        if (files.length) void upload.uploadGlbAndRooms(files);
      }}
    />
  );
}

/** THE "Upload Model" button (architecture review, owner approved 2026-11-20: Advanced Settings' and the no-model
 *  screen's were two buttons, "Upload Model" and "Upload .glb model", each with its own result box): the file picker,
 *  its words, and an upload's progress said on itself (uploadProgress). `tool`: a tool of Advanced Settings' header
 *  group (common/ToolGroup), its words hidden on a phone where the progress stays on its icon; otherwise the screen's
 *  main action, its words at every width. What went wrong is its one line, UploadProblem, where its place puts it. */
export function UploadModelButton({ upload, tool = false, style }: {
  upload: ReturnType<typeof useGlbUpload>;
  tool?: boolean;
  /** Its place's layout (the no-model screen's full width), never its look. */
  style?: CSSProperties;
}) {
  const words = upload.progress.words ?? "Upload Model";
  return (
    <>
      <ModelFileInput upload={upload} />
      <Button on={tool ? "tools" : undefined} look={tool ? undefined : "main"} icon={<Upload size={18} aria-hidden />}
        label={words} tip="Upload a GLB model" shortOnPhone={tool} mark={tool ? upload.progress.mark : null}
        disabled={upload.uploadBusy !== null} onClick={upload.openPicker} style={style}>
        {words}
      </Button>
    </>
  );
}

/** What went wrong with the last upload, the one line that says it (common/ProblemLine): a progress, a retry and a
 *  landed upload are said on the button (owner, 2026-11-13). */
export function UploadProblem({ upload, className }: {
  upload: ReturnType<typeof useGlbUpload>;
  /** Its place under what it follows, never its look. */
  className?: string;
}) {
  return <ProblemLine className={className}>{upload.uploadMsg?.text}</ProblemLine>;
}
