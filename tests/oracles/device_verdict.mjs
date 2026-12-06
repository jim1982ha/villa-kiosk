// tests/oracles/device_verdict.mjs
// Which view a device is given (utils/deviceVerdict), decided for invented devices: a TV, a laptop, a phone whose 3D
// opening was slow. Owner, 2026-11-24: a TV took 74s to open the 3D villa; "test the device and automatically switch to
// the picture view... I don't want to wait for the kiosk to fully load and fail before switching".
import { ck, done } from "../consistency/check.mjs";
// this page's storage, in memory (the Pictures view switch keeps its override there)
const stored = new Map();
globalThis.localStorage = {
  getItem: (k) => (stored.has(k) ? stored.get(k) : null),
  setItem: (k, v) => { stored.set(k, String(v)); },
  removeItem: (k) => { stored.delete(k); },
};
// this page's address (it asked for the pictures), and its history
globalThis.location = { href: "http://localhost:8123/api/hassio_ingress/abc/?view=pictures&debug=1" };
globalThis.history = { state: null, replaceState: (_s, _t, url) => { globalThis.location.href = url; } };
const { judgeDevice, VIEW_KEY, RECORD_KEY, SLOW_LOAD_MS, shownDeviceView, deviceView, subscribeDeviceView, switchDeviceView, try3dAgain } =
  await import("@/utils/deviceVerdict");
const { startLoadAttempt, isCrashLooping } = await import("@/utils/diagnostics");
const { PendingEdits } = await import("@/config/pendingEdits");
const { dialogSetting } = await import("@/config/dialogSettings");
const { withoutViewAsked } = await import("@/utils/reopen");

const LAPTOP_UA = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const TV_UA = "Mozilla/5.0 (Linux; Android 11; TV-MODEL Build/XYZ; wv) AppleWebKit/537.36 "
  + "(KHTML, like Gecko) Version/4.0 Chrome/120.0 Mobile Safari/537.36 Android TV";
const LAPTOP_GPU = { webgl: "webgl2", gpu: "ANGLE (Intel, Mesa Intel(R) Iris(R) Xe Graphics (TGL GT2), OpenGL 4.6)", maxTexture: 16384 };
const MALI = { webgl: "webgl2", gpu: "ANGLE (ARM, Mali-G52 MC2, OpenGL ES 3.2)", maxTexture: 8192 };

/** A device: its storage, its browser, its GPU. */
function device({ search = "", stored = {}, crashed = false, ua = LAPTOP_UA, gpu = LAPTOP_GPU, mem = 8 } = {}) {
  const kept = new Map(Object.entries(stored));
  const inputs = {
    search, crashed, ua, deviceMemory: mem, cores: 8,
    store: { get: (k) => kept.get(k) ?? null, set: (k, v) => kept.set(k, v), remove: (k) => kept.delete(k) },
    probe: () => gpu,
  };
  return { verdict: () => judgeDevice(inputs), kept, inputs };
}

console.log("\n  what a device is judged by:");
{
  const v = device().verdict();
  ck("a laptop with its own GPU opens the 3D villa", v.view === "3d" && v.reason === "capable", v);
}
{
  const v = device({ ua: TV_UA, gpu: MALI }).verdict();
  ck("a TV's browser is given the villa pictures, before any 3D work", v.view === "pictures" && v.tv, v);
}
{
  const v = device({ ua: "Mozilla/5.0 (Linux; Smart TV) AppleWebKit/537.36 Chrome/120.0 Safari/537.36" }).verdict();
  ck("  ...also one that writes \"Smart TV\" with a space", v.view === "pictures" && v.tv, v);
}
{
  const v = device({ gpu: MALI }).verdict();
  ck("a weak GPU (a Mali-G52) is given the pictures, whatever its browser says", v.view === "pictures" && v.reason === "weak-gpu", v);
}
{
  const v = device({ gpu: { webgl: "webgl2", gpu: "Google SwiftShader", maxTexture: 8192 } }).verdict();
  ck("a GPU drawn by the processor (SwiftShader) is given the pictures", v.view === "pictures", v);
  const none = device({ gpu: { webgl: "none", gpu: "", maxTexture: null } }).verdict();
  ck("  ...and so is a browser with no WebGL2", none.view === "pictures", none);
}
{
  const v = device({ mem: 2 }).verdict();
  ck("a device that reports 2 GB of memory is given the pictures", v.view === "pictures", v);
}
{
  const d = device({ mem: 0.5 });
  d.inputs.memoryMadeUp = true;
  const v = d.verdict();
  ck("a laptop in Brave, which says a random memory size (here 0.5 GB), opens the 3D villa", v.view === "3d" && v.reason === "capable", v);
}

console.log("\n  this device's own record of the 3D villa:");
{
  const slow = JSON.stringify({ kind: "ready", ms: 74_000, at: 1 });
  const v = device({ stored: { [RECORD_KEY]: slow } }).verdict();
  ck(`a laptop whose last 3D opening took 74s (over ${SLOW_LOAD_MS / 1000}s) is given the pictures the next time`,
     v.view === "pictures" && v.reason === "slow-load", v);
  const quick = device({ stored: { [RECORD_KEY]: JSON.stringify({ kind: "ready", ms: 6_000, at: 1 }) } }).verdict();
  ck("  ...one whose last opening took 6s opens the 3D villa", quick.view === "3d", quick);
}
{
  const v = device({ stored: { [RECORD_KEY]: JSON.stringify({ kind: "slow", at: 1 }) } }).verdict();
  ck("a device that reached the 3-minute slow screen is given the pictures", v.view === "pictures", v);
}
{
  const d = device({ crashed: true });
  const v = d.verdict();
  ck("a device whose last 3D opening was killed mid-way (a crash) is given the pictures", v.view === "pictures", v);
  d.inputs.crashed = false; // the attempt's window forgot it, hours later
  ck("  ...and still is once the crash's attempt is forgotten: the record keeps it", d.verdict().view === "pictures");
}

console.log("\n  the override (?view=), kept by the device:");
{
  const d = device({ ua: TV_UA, gpu: MALI, search: "?view=3d" });
  ck("?view=3d opens the 3D villa even on a TV", d.verdict().view === "3d");
  d.inputs.search = "";
  ck("  ...and keeps doing so without the URL saying it again", d.verdict().view === "3d" && d.kept.get(VIEW_KEY) === "3d");
  d.inputs.search = "?view=auto";
  ck("  ...until ?view=auto: the device is judged again", d.verdict().view === "pictures" && !d.kept.has(VIEW_KEY));
}
{
  const v = device({ search: "?view=pictures", stored: { [RECORD_KEY]: JSON.stringify({ kind: "ready", ms: 4_000, at: 1 }) } }).verdict();
  ck("?view=pictures shows the pictures on a laptop that opens the 3D villa in 4s", v.view === "pictures" && v.reason === "override", v);
}
{
  const d = device({ crashed: true, search: "?view=3d" });
  ck("the override wins over a crash: the 3D view's own crash screen then shows", d.verdict().view === "3d");
}

console.log("\n  trying the 3D villa again after a crash really tries (2026-12-06 review):");
{
  /** This page's device after a 3D opening killed mid-way: its attempt left standing, its record a crash. */
  const crashedHere = () => {
    startLoadAttempt();                                    // never ended: the page was killed
    localStorage.setItem(RECORD_KEY, JSON.stringify({ kind: "crashed", at: 1 }));
  };
  crashedHere();
  switchDeviceView("3d");
  ck("Pictures view Off, saved: the 3D view starts its load instead of the crash screen", !isCrashLooping());
  ck("  ...and the next opening is not sent to the pictures for that crash", localStorage.getItem(RECORD_KEY) === null);
  crashedHere();
  try3dAgain();                                            // the crash screen's "Try once more" / "Upload a lighter model"
  ck("the crash screen's ways back to 3D forget the crash in both places", !isCrashLooping() && localStorage.getItem(RECORD_KEY) === null);
}

console.log("\n  a switch of view opens the page again without ?view= (owner, 2026-11-25: \"nothing happens\"):");
{
  const back = withoutViewAsked("http://localhost:8123/api/hassio_ingress/abc/?view=3d&debug=1#top");
  const d = device({ ua: LAPTOP_UA, search: new URL(back).search, stored: { [VIEW_KEY]: "pictures" } });
  ck("an address that asked for 3D, switched to the pictures, opens on the pictures", d.verdict().view === "pictures", back);
  ck("  ...the rest of the address kept", back === "http://localhost:8123/api/hassio_ingress/abc/?debug=1#top", back);
}

console.log("\n  Pictures view, previewed behind Settings (owner, 2026-12-06: \"the screen shall directly update in the background\"):");
{
  switchDeviceView("3d");                                  // this device shows the 3D villa
  let heard = 0;
  const off = subscribeDeviceView(() => { heard++; });
  /** Settings, then Advanced Settings over it, as the screens open them; the Pictures view switch set to `view`. */
  const openBoth = () => {
    const settings = new PendingEdits(() => {}); settings.open();
    const advanced = new PendingEdits(() => {}); advanced.open();
    return { settings, advanced };
  };
  const choose = (dialog, view) =>
    dialogSetting(dialog, "deviceView").set(view, view === deviceView() ? null : () => switchDeviceView(view));
  const back = (d) => { d.close(); d.closed(); };

  let { settings, advanced } = openBoth();
  heard = 0;
  choose(advanced, "pictures");
  ck("switched on: the pictures show at once, behind the open dialogs", shownDeviceView() === "pictures" && heard > 0, { heard });
  ck("  ...and nothing is kept yet", deviceView() === "3d" && stored.get(VIEW_KEY) === "3d");
  choose(advanced, "3d");
  ck("switched off again before Back: the 3D villa shows again", shownDeviceView() === "3d");
  choose(advanced, "pictures");
  back(advanced);
  ck("Back to Settings: still the pictures", shownDeviceView() === "pictures");
  settings.cancel(() => {}); back(settings);
  ck("Cancel on Settings: the 3D villa shows again, as when Settings opened", shownDeviceView() === "3d");
  ck("  ...and nothing was kept", deviceView() === "3d" && stored.get(VIEW_KEY) === "3d");

  ({ settings, advanced } = openBoth());
  choose(advanced, "pictures");
  back(advanced);
  settings.save(() => {}); back(settings);
  ck("Save on Settings: the pictures stay, kept for this device's next opening",
    shownDeviceView() === "pictures" && deviceView() === "pictures" && stored.get(VIEW_KEY) === "pictures");
  ck("  ...and the address no longer asks for a view (a reload would not set it back)",
    location.href === "http://localhost:8123/api/hassio_ingress/abc/?debug=1", location.href);

  ({ settings, advanced } = openBoth());
  choose(advanced, "3d");
  ck("from the pictures, switched off: the 3D villa shows at once", shownDeviceView() === "3d");
  back(advanced); back(settings);
  ck("Settings closed without Save or Cancel keeps it, as every change of the dialog", deviceView() === "3d" && stored.get(VIEW_KEY) === "3d");
  off();
}

done("The device verdict: TVs, weak GPUs and slow or crashed openings get the villa pictures; ?view= overrides and is kept");
