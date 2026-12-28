/* VESTA service worker.
 *
 * Strategy:
 *  - HTML navigation (the unhashed app shell): THIS WORKER'S OWN COPY FIRST
 *    (2.496.256). Each worker precaches the shell and every hashed asset of its
 *    own build at install, so the shell it serves always matches chunks it
 *    holds — the stale-UI failure the old network-first rule guarded against
 *    (a shell pinned to hashes nobody has) cannot happen. A new build reaches
 *    the page as a new WORKER: the browser installs it in the background, and
 *    the page switches to it on its next start or when the person taps the
 *    update notice (src/utils/swUpdate.ts) — the page asks, this worker
 *    skips waiting, the page reloads at once.
 *    Network-first cost every open of the installed app a round trip for the
 *    page (field: 150-540 ms on an iPhone), and the first open after each
 *    update downloaded the new app code live (+1-1.5 s).
 *  - Content-hashed assets (/assets/): cache-first and NEVER refreshed — a
 *    hashed file cannot change. The background refresh this used to run
 *    re-downloaded ~3.9 MB (the 3D engine, the app, the decoder) on every
 *    open, invisibly to the page's own timings (rig, 2.496.256).
 *  - Other static files (fonts, icons): cache-first with a background
 *    refresh. The manifest: network-first (swRoute's "fresh").
 *  - Everything else (HA WebSocket is not HTTP; camera proxy, REST history):
 *    network-only — we never want to serve a stale camera frame or sensor value.
 *  - ONLY WHAT THE BUILD SHIPS IS KEPT (BUILD_FOLDERS, BUILD_FILES, the page).
 *    Anything else of ours is an answer the server gives one signed-in profile
 *    (a camera's picture, a repair photo, the villa's floor pictures): it goes
 *    to the network every time and is never stored, so no copy outlives the
 *    session and no other profile is handed one. The one exception is the
 *    model, in its own cache, deleted whenever a session ends (modelCache.ts).
 */
// ⚠️ THE CACHE NAME IS THE BUILD, AND IT USED TO BE A LITERAL NOBODY BUMPED.
// `villa-kiosk-v10` was hand-edited, so no release changed it — which made
// `activate`'s eviction a permanent no-op and every release ADD its ~5 MB of
// hashed assets to one cache that nothing ever pruned. On this branch's cadence
// that crosses an iPadOS origin quota in days.
//
// ⚠️ AND FIXING THAT ALONE WOULD HAVE BRICKED THE KIOSK. With `skipWaiting` +
// `clients.claim` below, a new worker seized an ALREADY-OPEN page still running
// the old chunk hashes. Bump the cache name and `activate` deletes the cache
// holding them — while the image they came from has been replaced wholesale, so
// the next lazy import() 404s and the villa goes blank with no way back but
// physical access. The unbounded growth was load-bearing: it was the only thing
// keeping the old hashes findable.
//
// So the two change together. `skipWaiting`/`claim` are gone, meaning a new
// worker waits for every page it would control to close before it activates —
// and by then nothing is using the previous cache, which is what makes evicting
// it safe. `__SW_BUILD__` is replaced with the package version at build time by
// vite.config.ts's manifest plugin, which FAILS THE BUILD if the placeholder is
// missing, so this can never silently go back to being a constant.
const BUILD = "__SW_BUILD__";
const CACHE = `villa-kiosk-${BUILD}`;
// How many generations survive an activate. TWO, not one: an open page that
// reloads across an update briefly has the new shell asking for new hashes
// while the old worker is still in control, and a tab that was closed and
// reopened during a deploy should not pay a full cold download.
const KEEP_GENERATIONS = 2;
// The big central 3D model (GLB/SH3D, tens of MB) lives in its OWN cache that
// survives app updates — it rarely changes and re-downloading it on every open
// is the main load-time cost. Version-stamped URLs (?v=<etag>) invalidate it.
//
// Bumped v1 -> v2 with the respondWith fix below: the `activate` handler
// deletes any cache not in its keep-list, so this drops whatever the old
// cache held. If the field failure WAS storage-quota-driven, that reclaims
// the space in one shot; if it wasn't, the only cost is a single clean
// re-download. Either way the deployed fix starts from a known-good state
// rather than inheriting a possibly-wedged cache.
const MODEL_CACHE = "villa-kiosk-model-v2";
// Escape hatch (see fetchProgress.ts's SW_BYPASS_PARAM): a request carrying
// this query param is passed straight to the network, no interception, no
// caching. The page downloads the model this way, always: it keeps the file
// itself, and the part of one cut halfway (src/utils/modelPart.ts). So a worker
// that is somehow breaking the request — a bug here, a browser quirk, a SW
// being repeatedly killed under memory pressure — can never brick the PWA the
// way it once did in the field. What still comes through the "model" route
// below is the room data, and a page of an older build.
const SW_BYPASS_PARAM = "vk-sw-bypass";
// Precache index.html by its explicit path, NOT the bare directory "./":
// Home Assistant's static file server returns "403: Forbidden" for a directory
// request (it won't auto-serve index.html), which would reject cache.addAll and
// also 403 the installed PWA at launch. The manifest start_url points at
// ./index.html for the same reason.
const SHELL = ["./index.html", "./manifest.json"];
// The worker's own folder ("/" on the app's own hostname): what the build ships sits under it.
const SCOPE = new URL("./", self.location.href).pathname;

// Warm the big content-hashed chunks (Babylon engine, Draco decoder, HLS,
// app JS/CSS) into the cache DURING install — while the OLD service worker is
// still the one actually serving the page — instead of only ever caching them
// reactively on first fetch. Without this, whichever open happens to be the
// first AFTER a deploy that changed one of those chunks pays its full
// download cost live, right in the loading spinner. asset-manifest.json is
// generated at build time (see vite.config.ts's assetManifestPlugin) listing
// every file Vite emitted under /assets/. Best-effort: if the manifest fetch
// fails for any reason (offline install, dev server with no build), fall back
// to precaching just the shell — never blocks install entirely.
async function precacheAssets(cache) {
  try {
    const res = await fetch("./asset-manifest.json", { cache: "no-store" });
    if (!res.ok) return;
    const { assets } = await res.json();
    if (Array.isArray(assets) && assets.length) {
      await cache.addAll(assets.map((a) => `./${a}`));
    }
  } catch {
    // Best-effort — SHELL precache above is enough to install successfully.
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(SHELL).then(() => precacheAssets(cache)))
  );
  // ⚠️ NO skipWaiting. See the CACHE note above: seizing a page that is already
  // running means seizing it away from the cache holding its own chunks.
});

/** A saved copy of `req`: THIS build's cache first, then any other.
 *  `caches.match` alone searches the caches oldest first, so a file kept by the
 *  previous build (KEEP_GENERATIONS) won over the copy this build saved, for a
 *  whole release. */
async function fromCache(req, storage, own) {
  try {
    const hit = await (await storage.open(own)).match(req);
    if (hit) return hit;
  } catch { /* storage unavailable — any cache below */ }
  return storage.match(req);
}

/** Newest-first order for our own generation caches. A name that does not parse
 *  as a version — `villa-kiosk-v10`, the hand-edited literal this replaced —
 *  sorts oldest, so the legacy cache is the first thing evicted. */
function generationRank(name) {
  const m = /^villa-kiosk-(\d+)\.(\d+)\.(\d+)$/.exec(name);
  return m ? Number(m[1]) * 1e12 + Number(m[2]) * 1e6 + Number(m[3]) : -1;
}

/**
 * Which caches this activate should delete. Pure — keys in, keys out — so it
 * can be exercised without a browser.
 *
 * ⚠️ IT IS ONE FUNCTION SO THE ORACLE CAN RUN *THIS*, NOT A COPY OF IT. The
 * first version of tests/oracles/sw_lifecycle.mjs lifted only `generationRank`
 * and re-implemented the keep-set itself, so removing the model cache's
 * exemption here changed nothing it asserted — the same replica defect this
 * release fixes in three other oracles, committed in the oracle written to
 * prevent it.
 */
function cachesToEvict(keys, current) {
  // The model cache is never a generation — it holds tens of MB of GLB that
  // survives app updates on purpose, invalidated by its own ?v= stamp, and it
  // shares the "villa-kiosk-" prefix, so a prefix match would sweep it and
  // re-download the whole villa on every release.
  //
  // ⚠️ ONLY A PARSEABLE GENERATION CAN BE KEPT. A name from the old scheme
  // (`villa-kiosk-v10`) is not a generation at all — it is the single cache
  // every release before this one poured into, so it is both the largest and
  // the one with no claim on being recent. Counting it as "the previous
  // generation" kept the bloat alive one release longer. Evicting it is safe
  // for the same reason the whole scheme is: this runs only once every page
  // the previous worker controlled has gone.
  const generations = keys.filter((k) => k !== MODEL_CACHE && generationRank(k) >= 0);
  const keep = new Set(
    generations.sort((a, b) => generationRank(b) - generationRank(a))
      .slice(0, KEEP_GENERATIONS),
  );
  keep.add(current);          // ours, even on the first activate
  return keys.filter((k) => k !== MODEL_CACHE && !keep.has(k));
}

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    const evicted = cachesToEvict(keys, CACHE);
    await Promise.all(evicted.map((k) => caches.delete(k)));
    // What a worker older than the "only what the build ships" rule stored in the builds' caches that stay (a
    // camera's pictures, repair photos, the floor pictures): deleted now, so an update is enough to clear a device.
    // Never fails the activate: a cache that cannot be read costs only the space.
    await Promise.all(keys.filter((k) => k !== MODEL_CACHE && !evicted.includes(k)).map(async (k) => {
      try {
        const cache = await caches.open(k);
        const stale = staleEntries((await cache.keys()).map((r) => r.url), self.location.origin, SCOPE);
        await Promise.all(stale.map((u) => cache.delete(u, { ignoreVary: true })));
      } catch { /* storage unavailable */ }
    }));
    // ⚠️ NO clients.claim(). This worker activates only once every page the
    // previous one controlled has gone, so there is nothing left to claim —
    // and claiming is precisely how a running page would be handed a cache
    // that no longer contains the chunks it is mid-import of.
  })());
});

// ── WHAT HAPPENS TO EACH REQUEST: ONE FUNCTION ───────────────────────────
// Pure, so tests/oracles/sw_lifecycle.mjs and tests/routes.py run THIS (not a
// copy of it) over every address the add-on serves, bare and behind Home
// Assistant's Ingress prefix (2.496.233). The order is the rule:
//   bypass   — the client's escape hatch (SW_BYPASS_PARAM): no interception;
//   model    — the central GLB / .rooms.json: its own cache, first (a camera
//              proxy URL that happens to end the same way is not a model);
//   network  — live data, never cached: Home Assistant's /api/, auth, the
//              agent door, cameras, and the add-on's own dynamic endpoints
//              (NEVER_CACHE — on the STANDALONE hostname they are bare paths
//              like /device-config, not under /api/: once served from cache,
//              a GET four seconds after a confirmed write returned a document
//              1.8 hours old, which broke the shared-config sync);
//   foreign  — another origin: not ours to cache;
//   fresh    — the web app manifest: network first, the saved copy offline.
//              Android reads the installed app's colours and display mode
//              from it when the app is added to the home screen; a saved copy
//              served there kept the old ones (2.496.384–386: a white band
//              and no full screen after re-adding the app);
//   page     — a navigation: network first, the cached shell when offline;
//   asset    — a file the build ships (BUILD_FOLDERS, BUILD_FILES): cache first,
//              refreshed behind;
//   network  — and everything else of ours. ⚠️ IT USED TO BE "asset" (security
//              audit, 2026-12-25): a path nobody had added to the lists below
//              was kept and served from the copy FIRST, before the server was
//              asked. So a camera's pictures (/camera-mark/), a repair's photos
//              (/fm-evidence/) and the villa's floor pictures (/model/views/)
//              stayed in the browser after sign-out, and the next profile on
//              that browser would have been handed them without the server's
//              word. A new address is now the server's unless the build ships
//              it: forgetting to list one costs a round trip, never a leak.
const NEVER_CACHE = [
  "/device-config", "/fm-data", "/telemetry", "/addon-config", "/model-upload",
  "/agent-status", "/kiosk-rooms", "/critical-devices", "/healthz", "/announcements", "/announcement-press",
  "/vesta-messages", "/message-erase", "/vesta-ask", "/vesta-conversation", "/vesta-press",
];
// "/fm-document/": a fault's report — deleted with its fault (2.496.326), so never kept on a device after it
// "/announcement-photo/": a visitor's picture at the gate, deleted with its announcement: never kept on a device
// "/vesta-speech/": VESTA's answer said aloud, the profile's own: never kept on a device either
// "/cdn-cgi/": the remote access gate's OWN addresses on VESTA's hostname (its sign-in's way back,
// /cdn-cgi/access/authorized). ⚠️ THE WAY BACK FROM THE SIGN-IN WAS ANSWERED WITH THE SAVED PAGE (owner, 2026-12-01: a
// blank white screen on an iPhone after "Sign in again"): it is a navigation on our origin, so it was a "page" — the
// gate never saw it and set no cookie, and the saved page, shown at that address, asked for its own files beside it
// (./assets/… under /cdn-cgi/access/), which the gate refused: a page with no script and no style. Never ours.
const NEVER_CACHE_FRAGMENTS = ["/api/", "/auth/", "/agent/v1/", "camera_proxy", "/fm-document/", "/announcement-photo/",
  "/vesta-speech/", "/cdn-cgi/"];

// What the build ships, as paths under the worker's own folder (dist/: vite's assets/ and public/'s folders and
// files). Read from the START of the path under that folder, never found anywhere in it: a camera named "icons"
// has its pictures at /camera-mark/icons/..., which is the server's answer, not a file of ours.
const BUILD_FOLDERS = ["assets/", "fonts/", "icons/", "screenshots/"];
const BUILD_FILES = ["favicon.svg", "favicon-dark.svg"];
// The page itself: the only navigation whose answer is kept.
const SHELL_FILES = ["", "index.html"];

/** `path` under the worker's folder (`scope`, "/" on the app's own hostname), or null when it is outside it. */
function underScope(path, scope) {
  return path.startsWith(scope) ? path.slice(scope.length) : null;
}

/** Whether the answer to `url` may be stored in a build's cache: a file the build ships, the manifest, or the page.
 *  ONE rule for the two places that touch that cache: what is written (the fetch handler's cacheCopy) and what an
 *  older worker left there (staleEntries, at activate). */
function mayKeep(url, origin, scope) {
  const route = swRoute(url, "cors", "", origin, scope);
  if (route === "asset" || route === "fresh") return true;
  return route === "page" && SHELL_FILES.includes(underScope(url.pathname, scope));
}

/** The addresses in a build's cache that must go: everything mayKeep refuses. Pure: addresses in, addresses out. */
function staleEntries(urls, origin, scope) {
  return urls.filter((u) => !mayKeep(new URL(u), origin, scope));
}

function swRoute(url, mode, destination, origin, scope) {
  if (url.searchParams.has(SW_BYPASS_PARAM)) return "bypass";
  const path = url.pathname;
  if ((path.endsWith(".glb") || path.endsWith(".rooms.json")) && !path.includes("camera_proxy")) return "model";
  if (NEVER_CACHE_FRAGMENTS.some((f) => path.includes(f)) || NEVER_CACHE.some((p) => path.endsWith(p))) return "network";
  if (url.origin !== origin) return "foreign";
  const file = underScope(path, scope);
  // The app's own manifest, beside the worker: the villa pictures' list has the same file name (/model/views/).
  if (file === "manifest.json") return "fresh";
  if (mode === "navigate" || destination === "document" || path.endsWith("/") || path.endsWith(".html")) return "page";
  if (file !== null && (BUILD_FOLDERS.some((f) => file.startsWith(f)) || BUILD_FILES.includes(file))) return "asset";
  return "network";
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  const route = swRoute(url, req.mode, req.destination, self.location.origin, SCOPE);
  if (route === "bypass" || route === "network" || route === "foreign") return; // default network handling

  if (route === "model") {
    event.respondWith(modelCacheFirst(event, req, url));
    return;
  }

  // A navigation to any address of ours is a "page" and is answered with the saved page; only the page's own
  // address is ever stored (mayKeep), so the server's answer to another address typed in the bar is not.
  const cacheCopy = (res) => {
    if (res && res.status === 200 && mayKeep(url, self.location.origin, SCOPE)) {
      const copy = res.clone();
      caches.open(CACHE).then((cache) => cache.put(req, copy));
    }
    return res;
  };

  // The shell: THIS worker's own copy first — see the strategy note at the
  // top. Its own cache, not `caches.match` across all of them: an older
  // generation's cache can still hold an older shell, and the shell served
  // must be the one whose chunks this worker precached.
  if (route === "page") {
    event.respondWith((async () => {
      try {
        const own = await caches.open(CACHE);
        const hit = (await own.match(req, { ignoreSearch: true })) || (await own.match("./index.html"));
        if (hit) return hit;
      } catch { /* storage unavailable — the network below */ }
      try {
        return cacheCopy(await fetch(req));
      } catch {
        return (await caches.match(req)) || caches.match("./index.html");
      }
    })());
    return;
  }

  if (route === "fresh") {
    event.respondWith(
      fetch(req).then(cacheCopy).catch(() => fromCache(req, caches, CACHE)),
    );
    return;
  }

  // A content-hashed asset never changes: the cached copy, or one download.
  if (url.pathname.includes("/assets/")) {
    event.respondWith(
      fromCache(req, caches, CACHE).then((cached) => cached || fetch(req).then(cacheCopy)),
    );
    return;
  }

  event.respondWith(
    fromCache(req, caches, CACHE).then((cached) => {
      const network = fetch(req).then(cacheCopy).catch(() => cached);
      return cached || network;
    }),
  );
});

// The page asks for this when it is about to reload into the new build (its
// next start, or a tap on the update notice) — never on its own initiative.
// The rule against seizing an OPEN page stands: the page that asks reloads at
// once, and no clients.claim() hands a running page a cache it did not load.
self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") self.skipWaiting();
});

// Cache-first for the central model. The ?v=<etag> stamp makes each version a
// distinct URL, so a cache hit is always the right bytes; when the model is
// replaced the stamp changes, we miss, fetch once, and prune the stale versions
// of the same path to cap cache growth.
//
// THE GOVERNING RULE HERE, learned the hard way twice: the promise handed to
// event.respondWith() IS the page's network request. Anything that can reject
// inside it fails that request, and the page sees exactly
// "TypeError: Failed to fetch" — with no way to tell it apart from a real
// outage. So the ONLY thing allowed to reject out of this function is a
// genuine network failure with nothing cached to fall back on.
//
// A previous fix guarded the fetch() alone and was reported as still broken.
// It was: on a cache MISS this function used to `await cache.put(...)` (plus
// an await'ed keys()/delete() prune) INSIDE the respondWith promise, after
// the bytes had already arrived. Any failure in that write — a
// QuotaExceededError on a 15 MB entry, a response header combination the
// Cache API refuses (`Vary: *`), or the service worker being killed mid-write
// under memory pressure, which this very device does constantly (its own
// telemetry shows context-lost climbing past 30 in a session) — rejected the
// page's request AFTER a fully successful 15 MB download. Deterministic, so
// the client's retry loop re-downloaded and re-failed identically until its
// whole budget was gone: the field report shows 124 s elapsed against a 120 s
// budget, i.e. every single attempt died the same way. Under Ingress the
// service worker isn't registered at all (see main.tsx), which is precisely
// why the add-on kept working while the PWA could not load at all.
//
// So now: the response is returned to the page the moment it exists, and the
// cache write happens in the BACKGROUND, fully isolated. Nothing about
// caching can fail the request any more — the worst case is an uncached
// model (slower next open), never a broken one. This also halves the peak
// memory held in the response path and shrinks the window in which the SW
// must stay alive, both of which were feeding the very memory pressure that
// triggers the kill.
async function modelCacheFirst(event, req, url) {
  const path = url.pathname;
  let cache = null;
  try {
    cache = await caches.open(MODEL_CACHE);
    const hit = await cache.match(req);
    if (hit) return hit;
  } catch {
    // Storage unavailable/blocked/corrupted — caching is an optimisation, so
    // fall through to a plain network fetch rather than failing the request.
    cache = null;
  }

  let res;
  try {
    res = await fetch(req);
  } catch (err) {
    // Network genuinely failed. ANY cached copy of this path (even a stale
    // ?v=) beats a dead load — the next successful open still gets the
    // current bytes, since the stamp only moves forward.
    if (cache) {
      try {
        const stale = await findStaleModelCacheEntry(cache, path);
        if (stale) return stale;
      } catch { /* cache read failed too — fall through to the throw */ }
    }
    throw err; // nothing to fall back to — the page's retry logic owns it
  }

  // Background, best-effort cache write. Deliberately NOT awaited: see the
  // rule above. waitUntil keeps the worker alive for the write when it's
  // still accepted (the event may already have settled by now, which throws
  // InvalidStateError — in that case just let it run unsupervised).
  if (cache && res && res.status === 200) {
    let copy;
    try { copy = res.clone(); } catch { copy = null; }
    if (copy) {
      const write = storeModel(cache, req, path, copy).catch(() => {});
      try { event.waitUntil(write); } catch { /* event no longer active */ }
    }
  }
  return res;
}

/** Prune older ?v= entries for this path, then store the new one. Isolated so
 *  every failure mode stays off the response path (see modelCacheFirst). */
async function storeModel(cache, req, path, body) {
  try {
    const keys = await cache.keys();
    await Promise.all(
      keys
        .filter((k) => new URL(k.url).pathname === path && k.url !== req.url)
        .map((k) => cache.delete(k)),
    );
    await cache.put(req, body);
  } catch (err) {
    // Out of storage: reclaim the whole model cache so the NEXT open has room
    // to cache cleanly. Deliberately no retry with `body` here — a failed
    // cache.put has already consumed it, so re-putting would throw "body
    // already used" and mask the real error. Freeing the space is the fix;
    // this load already has its bytes and continues unaffected.
    if (err && err.name === "QuotaExceededError") {
      await caches.delete(MODEL_CACHE);
      return;
    }
    throw err;
  }
}

/** Any cached response for this exact path, regardless of its ?v= stamp —
 *  used only as a last-resort fallback when a fresh fetch fails outright. */
async function findStaleModelCacheEntry(cache, path) {
  const keys = await cache.keys();
  const match = keys.find((k) => new URL(k.url).pathname === path);
  return match ? cache.match(match) : undefined;
}
