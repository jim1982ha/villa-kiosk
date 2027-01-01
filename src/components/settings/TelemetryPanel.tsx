// src/components/settings/TelemetryPanel.tsx
// Owner-only view of the events every client has reported to the add-on
// (GET /telemetry — see supervisor-proxy.py's ring buffer).
//
// The point of this screen is answering "why is it slow / broken on SOMEONE
// ELSE'S phone", which is otherwise unanswerable: you can't open devtools on a
// guest's iPhone in another country. Load timings land here per device, as do
// JS errors, WebGL context losses and the page-lifecycle transitions that
// explain an iOS white-screen-after-app-switch.

import { NoticeView } from "@/components/hud/Notice";
import { SHORT_NOTICE_MS } from "@/messages/announcements";
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { usePaged, Pager } from "@/components/common/Paged";
import { downloadFile } from "@/utils/download";
import { RefreshCw, Trash2, Copy, Check, Download, Stethoscope, Activity, Info } from "lucide-react";
import { ingressPath } from "@/ha/ingress";
import { momentText } from "@/utils/dateText";
import ToolGroup from "@/components/common/ToolGroup";
import AskFirstButton from "@/components/common/AskFirstButton";
import { buildReport } from "@/utils/diagnostics";
import { copyText } from "@/utils/clipboard";
import { runRegisteredProbe, probeAvailable, formatProbe } from "@/babylon/perfProbe";
import { summarise, type TelemetryEvent } from "@/components/settings/telemetryLines";
import { backendFetch } from "@/auth/sessionLost";
import { refusalOf } from "@/utils/storeSave";
import { useOutsideClose } from "@/hooks/useOutsideClose";
import { STATUS_COLOR } from "@/utils/stateColors";
import Button from "@/components/common/Button";
import Menu from "@/components/common/Menu";
import ProblemLine from "@/components/common/ProblemLine";

/** Condense a User-Agent to something readable in a narrow column. The full
 *  string stays in the row's title attribute for when it matters. */
function shortUA(ua = ""): string {
  if (/iPhone|iPad|iPod/.test(ua)) {
    const v = /OS (\d+)[._](\d+)/.exec(ua);
    return `iOS${v ? ` ${v[1]}.${v[2]}` : ""}${/CriOS/.test(ua) ? " Chrome" : " Safari"}`;
  }
  if (/Android/.test(ua)) {
    const v = /Android (\d+)/.exec(ua);
    return `Android${v ? ` ${v[1]}` : ""}`;
  }
  if (/Macintosh/.test(ua)) return "macOS";
  if (/Windows/.test(ua)) return "Windows";
  if (/Linux/.test(ua)) return "Linux";
  return ua.slice(0, 24) || "—";
}

/** When an event happened, as every moment in the app is written, its seconds kept (events seconds apart are told
 *  apart): "05/11/2026 17:55:13", on the villa's clock. "" for an event with no time or one that is not a time. Pure. */
function telemetryTime(at: string | undefined): string {
  return at ? momentText(at, true) : "";
}

// an event's meaning (owner, 2026-11-22, colour code rule 2): a failure of the app needs attention (amber), a recovery
// is back to usual (green)
const TONE: Record<string, string> = {
  error: STATUS_COLOR.warn,
  freeze: STATUS_COLOR.warn,
  "context-lost": STATUS_COLOR.warn,
  "context-restored": STATUS_COLOR.usual,
  recovered: STATUS_COLOR.usual,
  csp: STATUS_COLOR.warn,
};

/** One event, one line: ⚠️ ITS TIME FIRST, THEN ITS KIND, ITS DEVICE, ITS WORDS (owner, 2026-11-06: the kind led and
 *  the time sat at the far right); on a phone its words take the line under the other three (08-shared.css). */
export function TelemetryRow({ e }: { e: TelemetryEvent }) {
  return (
    /* Layout lives in styles.css (.telemetry-row), NOT inline: the
       phone tier has to re-flow this row onto two lines, and a media
       query cannot override an inline style prop. */
    <div className="telemetry-row" data-tip={e.ua}>
      {/* the app's one moment, on the villa's clock, with its seconds (owner, 2026-11-06: it was the store's
          "2026-11-05 17:55:13Z") */}
      <span className="muted telemetry-time">{telemetryTime(e.at)}</span>
      <span className="telemetry-kind" style={{ color: TONE[e.kind] ?? "var(--text-primary)" }}>
        {e.kind}
      </span>
      <span className="muted telemetry-meta">
        {/* The build that produced the event. Without it, an event
            logged minutes after a release is indistinguishable from
            one produced BY that release — the add-on's frontend ships
            inside the GHCR image, so a device can lag a push by a long
            way. Older events predate the field and just show nothing. */}
        {shortUA(e.ua)}{e.role ? ` · ${e.role}` : ""}{e.v ? ` · v${e.v}` : ""}
      </span>
      <span className="telemetry-summary" data-tip={summarise(e)}>{summarise(e)}</span>
    </div>
  );
}

/** The table only ever RENDERS this many rows (newest first) — the add-on
 *  already caps the underlying log server-side (the telemetry_max_events
 *  option, 500 by default — supervisor-proxy.py's ring), but 500 rows of
 *  DOM in one long scroll is its own kind of unusable. Copy all/Download
 *  still act on the FULL fetched set, not just what's visibly rendered. */
// ⚠️ THE FIXED WINDOW IS GONE. This showed the newest 10 and told you to use
// Copy/Download for the rest — so row 11 of 500 was unreachable on the very
// screen that exists to read them. `usePaged` reaches every row.

export default function TelemetryPanel() {
  const [events, setEvents] = useState<TelemetryEvent[] | null>(null);
  const paged = usePaged(events ?? []);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  /** The on-demand report for THIS device (see the button below). */
  const [selfReport, setSelfReport] = useState<string | null>(null);

  const load = useCallback(async (clear = false) => {
    setBusy(true);
    setError(null);
    try {
      const r = await backendFetch(ingressPath(`telemetry${clear ? "?clear=1" : ""}`),
        { credentials: "same-origin" });
      if (r.status === 404) { setError("Telemetry is not available in this version of VESTA."); setEvents([]); return; }
      // a refusal says the add-on's own reason (utils/storeSave refusalOf), never one guessed from the status
      if (!r.ok) {
        const why = await refusalOf(r);
        setError(why ? `Request rejected by the server: ${why}` : `Loading telemetry failed (HTTP ${r.status}).`);
        // ⚠️ A FAILED READ KEEPS THE LIST ON SCREEN: a Refresh that could not reach the server used to wipe it
        setEvents((e) => e ?? []);
        return;
      }
      const d = (await r.json()) as { events?: TelemetryEvent[] };
      // A clearing read RETURNS the events it deleted — that is the endpoint's
      // whole "read and empty in one trip" contract, and it is right for a
      // caller archiving them. It is wrong for this screen: rendering them
      // afterwards makes an emptied store look untouched, so Clear read as
      // broken and had to be pressed twice before anything appeared to happen.
      // The list on screen already IS the copy the user was reading; Copy and
      // Download are next to the button for keeping it.
      setEvents(clear ? [] : Array.isArray(d.events) ? [...d.events].reverse() : []); // newest first
    } catch {
      setError("The server is not responding.");
      setEvents((e) => e ?? []);
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  /** The raw events, pretty-printed — what actually gets copied/downloaded.
   *  Deliberately the FULL objects, not the condensed one-liners the table
   *  shows: the whole point of exporting is to hand over everything, including
   *  fields this UI doesn't happen to render. */
  const asJson = useCallback(() => JSON.stringify(events ?? [], null, 2), [events]);

  const copyAll = useCallback(async () => {
    if (!(await copyText(asJson()))) { setNotice("Copy failed. Use Download instead."); return; }
    setCopied(true);
    setTimeout(() => setCopied(false), SHORT_NOTICE_MS);
  }, [asJson]);

  /** A short notice that clears itself (owner, 2026-10-14: "a quick notification … that auto-clears"): Notice "short". */
  const [notice, setNotice] = useState<string | null>(null);
  /** Copy a diagnostic's result where it was asked for, and say whether it landed. */
  const copyResult = useCallback(async (text: string, what: string) => {
    setNotice(await copyText(text) ? `${what} copied to the clipboard.`
      : `${what} is available. Automatic copy was blocked by the browser; use the Copy button.`);
  }, []);
  /** "Diagnose ▾": ONE button for this device's report and the frame-cost probe (owner, 2026-10-14). */
  const [diagOpen, setDiagOpen] = useState(false);
  // a tap elsewhere, Escape or the phone's Back closes it like every menu (the popover hook)
  const diagRef = useRef<HTMLDivElement>(null);
  const closeDiag = useCallback(() => setDiagOpen(false), []);
  useOutsideClose([diagRef], diagOpen, closeDiag);
  const runDevice = useCallback(() => {
    setDiagOpen(false);
    const text = buildReport(null);
    setSelfReport(text);
    void copyResult(text, "Device Report");
  }, [copyResult]);

  /** Save to a file — for a log too big to paste comfortably, and so it can be
   *  attached/forwarded as-is. */
  const downloadAll = useCallback(() => {
    downloadFile(
      `vesta-telemetry-${new Date().toISOString().slice(0, 10)}.json`,
      asJson(), "application/json");
  }, [asJson]);

  // The probe writes its own telemetry record, so the result is recoverable
  // from a dump afterwards; showing it here as well is what makes the run
  // useful ON the device, without a console and without an export round trip.
  const [probing, setProbing] = useState(false);
  const [probeText, setProbeText] = useState<string | null>(null);
  const runProbe = useCallback(async () => {
    setDiagOpen(false);
    setProbing(true);
    setProbeText(null);
    try {
      const rows = await runRegisteredProbe();
      const text = rows ? formatProbe(rows) : "No scene is loaded for measurement.";
      setProbeText(text);
      if (rows) void copyResult(text, "Frame-Cost Probe");
    } catch (err) {
      setProbeText(`Probe failed: ${(err as Error).message}`);
    } finally {
      // In a finally because the probe hands the render loop back in its own
      // finally — a failed run must not leave the button disabled forever on a
      // kiosk whose villa is now rendering perfectly well again.
      setProbing(false);
    }
  }, [copyResult]);

  return (
    <div>

      {/* ⚠️ ICONS ONLY ON A PHONE (owner, 2026-10-14): six labelled buttons overflowed their pills there; each keeps
          its name as aria-label and title. ⚠️ THE ONE TOOL GROUP (owner, 2026-11-06: outlined squares here, filled squares
          in the header): Advanced Settings' header's look (.tool-group), each word hidden on a phone. */}
      <ToolGroup label="Device Telemetry" className="telemetry-actions">
        <Button on="tools" icon={<RefreshCw size={16} aria-hidden />} label="Refresh"
          tip="Reload the events from the server"
          shortOnPhone onClick={() => void load()} disabled={busy}>Refresh</Button>
        <Button on="tools" icon={copied ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />} label="Copy"
          tip="Copy all events and fields as JSON" shortOnPhone onClick={() => void copyAll()} disabled={busy || !events?.length}>
          {copied ? "Copied" : "Copy"}
        </Button>
        <Button on="tools" icon={<Download size={16} aria-hidden />} label="Download"
          tip="Save all events as a .json file"
          shortOnPhone onClick={downloadAll} disabled={busy || !events?.length}>Download</Button>
        {/* it erases what nothing brings back: it asks first, as every such button (owner, 2026-11-10) */}
        <AskFirstButton on="tools" icon={<Trash2 size={16} aria-hidden />} label="Clear" shortOnPhone
          tip="Delete all events stored on the server. Use Copy or Download beforehand to retain them."
          ask={{ question: "Delete All Events?", message: "This action cannot be undone.", confirmLabel: "Delete", danger: true }} onConfirm={() => load(true)} disabled={busy}>Clear</AskFirstButton>
        {/* THIS device, right now, and the frame-cost probe — one "Diagnose" menu (owner, 2026-10-14), each result
            copied where the button was pressed.
            The device report is the one ErrorReport shows after a crash — same builder, so the two cannot describe
            the device differently — asked for while nothing is wrong (a layout that is wrong but working, WebGL
            limits that explain a slow load). The probe has a console form too, and neither an iPad nor an iPhone
            has a console — nor, inside the companion app or an installed PWA, a URL `?debug` can be added to. */}
        <div className="telemetry-diag" ref={diagRef}>
          <Button on="tools" icon={<Stethoscope size={16} aria-hidden />} label="Diagnose"
            tip="Device Report or Frame-Cost Probe" shortOnPhone menu aria-expanded={diagOpen}
            disabled={probing} onClick={() => setDiagOpen((o) => !o)}>
            {probing ? "Measuring…" : "Diagnose"}
          </Button>
          {diagOpen && (
            <Menu className="hud-menu telemetry-diag-menu" label="Diagnose" onClose={closeDiag}>
              <button role="menuitem" className="menu-item" onClick={runDevice}
                data-tip="Current state of this device: screen, viewport, WebGL capabilities, loaded model">
                <Stethoscope size={18} /> <span>Device Report</span>
              </button>
              <button role="menuitem" className="menu-item" onClick={() => void runProbe()}
                disabled={!probeAvailable()}
                data-tip="Measures the frame with the badges, lights, image-based lighting and geometry removed one at a time. Duration: about 15 seconds, during which the villa display is altered.">
                <Activity size={18} /> <span>Frame-Cost Probe</span>
              </button>
            </Menu>
          )}
        </div>
      </ToolGroup>

      {probeText && (
        <div className="field">
          <label className="eyebrow row spread">
            Frame Cost on This Device, by Component
            <Button icon={<Copy size={14} />}
              onClick={() => void copyResult(probeText, "Frame-Cost Probe")}> Copy</Button>
          </label>
          <pre className="diag-report">{probeText}</pre>
        </div>
      )}

      {selfReport && (
        <div className="field">
          <label className="eyebrow row spread">
            Device Report: Screen, Viewport, WebGL, Model
            <span className="row" style={{ gap: 6 }}>
              <Button icon={<Copy size={14} />}
                onClick={() => void copyResult(selfReport, "Device Report")}> Copy</Button>
              <Button onClick={() => setSelfReport(null)}>Hide</Button>
            </span>
          </label>
          <pre className="diag-report">{selfReport}</pre>
        </div>
      )}

      <ProblemLine>{error}</ProblemLine>
      {events === null && busy && <div className="muted body-text">Loading…</div>}
      {!error && events?.length === 0 && (
        <div className="muted body-text">
          No Records Available
        </div>
      )}

      {!!events?.length && (
        // ⚠️ TIME FIRST, THEN THE KIND, THE DEVICE, THE WORDS (owner, 2026-11-06): a log read down its times; the time and
        // the kind in columns of one width (the page's longest kind), so the rows align; on a phone the words under them
        <div style={{ ["--telemetry-kind" as string]: `${Math.max(...paged.page.map((e) => e.kind.length))}ch` }}>
          {paged.page.map((e, i) => <TelemetryRow key={i} e={e} />)}
        </div>
      )}
      {!!events?.length && <Pager paged={paged} unit="event" />}
      {/* Over the dialog, not inside its scrolling body, where a fixed toast can be clipped */}
      {notice && createPortal(
        <div className="notice-stack over-dialog"><NoticeView key={notice} tone="info" icon={<Info size={16} />} leaves="short" onGone={() => setNotice(null)}>{notice}</NoticeView></div>,
        document.body)}
    </div>
  );
}
