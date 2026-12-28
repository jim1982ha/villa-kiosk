import { allowPageZoom } from "./hooks/usePageZoom";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import ErrorBoundary from "./components/ErrorBoundary";
import { installGlobalErrorCapture } from "./utils/diagnostics";
import { installLifecycleTelemetry } from "./utils/telemetry";
import { markBoot, installStallObserver, installVisibilityTracker, currentLoadSeq } from "./utils/bootTimeline";
import { installLeakConsole } from "./utils/leakWatch";
import { modelLifecycle } from "./utils/modelLifecycle";
import { deviceView } from "./utils/deviceVerdict";
import "./styles.css";
import { underIngress } from "@/ha/ingress";
import { startServiceWorker } from "@/utils/swUpdate";

// ⚠️ THE VERSION HAS TO BE REACHABLE FROM THE CONSOLE, and until now it was
// not. `__APP_VERSION__` is a BUILD-TIME define — Vite substitutes it into the
// bundle, so it is a literal in the compiled code and simply does not exist as
// a global when you type it into DevTools. Settings prints it, telemetry sends
// it and diagnostics list it; `tapDebug` stamps it on a capture, but only when
// a debug channel was asked for. None of that helps somebody pasting a console
// snippet out of a browser.
//
// This project's own standing rule is "check the version on line 1 of every
// capture", and captures have arrived two releases behind more than once — an
// absent version then reads exactly like a fix that did not work. One
// assignment makes every future console capture self-stamping.
(window as unknown as { __VK_VERSION__?: string }).__VK_VERSION__ =
  typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "?";

// Over the villa two fingers move the villa, never the page (hooks/usePageZoom): locked until a window opens.
allowPageZoom(false);
// First line of our own code to run: everything before this point is the HTML
// round trip plus the JS bundle's download/parse/compile, which is precisely
// the phase the Babylon deep-import work targets and which nothing measured.
markBoot("js");
// Watch for main-thread stalls from the very first frame — the freeze being
// chased happens on the screens BEFORE the villa loads, so the observer has
// to be running well before any of the app's own timing starts.
installStallObserver();
// Must be installed here, alongside the stall observer and before anything
// starts loading — a load that BEGINS on a hidden tab has to be measured from
// the first millisecond, not from the first visibilitychange.
installVisibilityTracker();

// Record uncaught errors / rejections to localStorage so one that fires just
// before a reload still surfaces in the next load's diagnostics report.
installGlobalErrorCapture();
// Page-lifecycle + WebGL signals — the trail that explains an iOS white
// screen after an app switch (see telemetry.ts / SceneManager.handlePageHide).
installLifecycleTelemetry();
// `?debug` only: __villaLeak() in the console answers "is a disposed villa
// still reachable" without three uploads and a telemetry export, and without
// a heap snapshot — which the shipped bundle's minified class names make
// unreadable anyway. See leakWatch.
installLeakConsole(currentLoadSeq);

// Start pulling the villa's GLB bytes NOW — before React mounts, before any
// screen has decided whether a passcode is needed. It is a plain fetch(): no
// DOM, no scene, no decode, so it cannot make anything on screen hesitate,
// and the bytes are handed to the real loader when it gets there
// (utils/modelLifecycle, prefetch).
//
// ProfileGate already did this, but ONLY while its screen was showing — and
// the common case is that it never shows. A returning device restores its
// profile from sessionStorage and renders straight through to the villa, so
// every ordinary reload paid the full download again with nothing overlapping
// it. That is the reload path this app takes constantly: on Android the PWA
// is evicted and reloaded whenever it goes to the background.
//
// If nothing is authorised yet the call fails harmlessly and resets itself;
// ProfileGate's own retry (on the gate screen, and again the moment a profile
// is authorised) still covers that case.
modelLifecycle.prefetch();
// ...and the 3D view's own code (the 3D engine), where it is shown: Dashboard loads it lazily so a device given the
// villa pictures never downloads it (deviceVerdict, owner 2026-11-24), and this keeps the 3D path from waiting for the
// page to mount before asking for it. Asked here, at the same moment as the model. The pictures are their own file
// too (a 3D device never reads them), so a pictures device asks for theirs here likewise.
if (deviceView() === "3d") void import("./components/canvas/BabylonCanvas");
else void import("./components/canvas/PictureView");

// Register the PWA service worker (best-effort). Skip it under HA Ingress: the
// add-on is served from a per-session path (/api/hassio_ingress/<token>/), so a
// SW would re-register and accumulate caches each session for no benefit — HA
// already serves the shell there. On the add-on's OWN hostname (direct /
// Cloudflare, served at "/") the SW registers so the kiosk installs as a
// full-screen PWA with none of the HA UI around it.
//
// Registration, and how a new build reaches the page (switch at once if one is
// already waiting; offer it when one arrives later), is utils/swUpdate's.
const insideHa = underIngress();
// A first visit's registration waits for the villa (swUpdate); a device shown the pictures downloads no model to wait for.
if ("serviceWorker" in navigator && !insideHa) {
  startServiceWorker("./sw.js", deviceView() === "3d" ? modelLifecycle.shownAfter(-1) : undefined);
}

// Under Ingress, this page is ALWAYS embedded below HA's own chrome — the
// sidebar's top bar on desktop, or the Companion App's own toolbar (quick
// actions, notification bell, overflow menu) on iOS/Android — never touching
// the physical screen edge itself. HA's wrapper is what actually needs to
// clear the Dynamic Island / notch there, not us; our OWN safe-area-inset-top
// reservation on top of that stacked BELOW an already-cleared area, forcing a
// second, redundant gap and pushing every top-anchored element (the floor
// stack, the villa-name chip) down further than the villa's own UI needs.
// A user field report (iPhone, Ingress/Companion-App context specifically —
// confirmed NOT reproducing on the direct-hostname PWA, where this page IS
// the top-level document and genuinely owns that inset) is exactly this.
// Set once, before React mounts, so CSS (--safe-top, see styles.css) can act
// on it from first paint with no flash of the wrong layout. Left/right/bottom
// insets are untouched — HA's wrapper is a horizontal bar at the very top
// only, it doesn't help with the home indicator or a landscape side notch.
if (insideHa) document.documentElement.classList.add("vk-ingress");

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    {/* No router: the kiosk is a single screen. HashRouter existed so deep
        links survived the HA Ingress path prefix, but nothing ever linked to a
        second route — there are no route params, no useLocation, no #/ links.
        Serving one component directly keeps working identically under both the
        Ingress prefix and the add-on's own hostname. */}
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
