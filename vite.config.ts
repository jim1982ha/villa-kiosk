import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import basicSsl from "@vitejs/plugin-basic-ssl";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, URL } from "node:url";

// Lists every emitted /assets/ file (content-hashed JS/CSS/wasm — the Babylon
// engine chunk, Draco decoder, HLS chunk, app shell) into dist/asset-manifest.json
// so the service worker can PRECACHE them all at install time (in the
// background, while the previous version is still serving) instead of only
// ever caching reactively on first fetch. Without this, a deploy that changes
// one of those chunks pays its full download cost live, in the loading
// spinner, on whichever open happens to be the first after the update — see
// public/sw.js's install handler, which fetches this file.
function assetManifestPlugin(pkgVersion: string): Plugin {
  return {
    name: "villa-kiosk-asset-manifest",
    apply: "build",
    // ⚠️ THIS CHECK CANNOT FAIL THE BUILD, AND THAT IS WHY IT IS NOT THE GATE.
    // A throw from buildStart OR writeBundle is swallowed by this bundler — the
    // build printed its chunk table and exited 0 with the placeholder removed
    // and no message anywhere. The real gate is `prebuild`, which runs
    // tests/oracles/sw_lifecycle.mjs where a non-zero exit is honoured. This
    // stays as a fast local signal for anyone reading the config.
    buildStart() {
      const swSrc = path.resolve("public/sw.js");
      if (!fs.existsSync(swSrc)) {
        throw new Error("[villa-kiosk] public/sw.js is missing — the kiosk has no service worker");
      }
      if (!fs.readFileSync(swSrc, "utf8").includes("__SW_BUILD__")) {
        throw new Error(
          "[villa-kiosk] public/sw.js has no __SW_BUILD__ placeholder. Its cache name must "
          + "be per-build, or `activate` evicts nothing and the cache grows until the "
          + "device's storage quota stops the kiosk. See the CACHE note in public/sw.js.",
        );
      }
    },
    writeBundle(options) {
      const outDir = options.dir ?? "dist";
      const assetsDir = path.join(outDir, "assets");
      if (!fs.existsSync(assetsDir)) return;
      const assets = fs
        .readdirSync(assetsDir)
        .filter((f) => !f.endsWith(".map"))
        // ⚠️ NOT THE asm.js DRACO DECODER (~510 KB): Babylon loads it only where WebAssembly is missing, and every
        // browser the VESTA UI runs on has it, so the WASM decoder is the one used. Left out of the precache, it is
        // still fetched (and cached) on the day a browser does need it.
        .filter((f) => !/^draco_decoder_gltf-.*\.js$/.test(f))
        .map((f) => `assets/${f}`);
      fs.writeFileSync(
        path.join(outDir, "asset-manifest.json"),
        JSON.stringify({ assets }),
      );

      // ⚠️ STAMP THE SERVICE WORKER'S CACHE NAME WITH THIS BUILD, AND FAIL THE
      // BUILD IF THE PLACEHOLDER IS GONE. public/ is copied verbatim, so sw.js
      // never sees `define` and cannot read __APP_VERSION__ — which is how its
      // cache name came to be a hand-edited literal that no release bumped, and
      // therefore how `activate`'s eviction became a permanent no-op while every
      // release added ~5 MB to one cache nothing pruned.
      //
      // Throwing rather than warning is the point: a silent skip here restores
      // a constant cache name, and the symptom (a kiosk that fills its storage
      // quota over days) appears far from the cause. writeBundle runs after
      // public/ has been copied, so this rewrites the emitted copy and never
      // touches the source.
      const swPath = path.join(outDir, "sw.js");
      if (!fs.existsSync(swPath)) {
        throw new Error("[villa-kiosk] dist/sw.js is missing — the service worker did not reach the build");
      }
      const sw = fs.readFileSync(swPath, "utf8");
      // buildStart already refused a source with no placeholder, so reaching
      // here without one means public/ was not copied as expected.
      fs.writeFileSync(swPath, sw.split("__SW_BUILD__").join(pkgVersion));
    },
  };
}

// The shared tables in rootfs/usr/share/vesta/ (agent-contract.json, roles.json…) are read by the app, the add-on
// and the Agent, and carry their reasons as `_`-prefixed keys ("_what", "_" on each worked case). The app never reads
// one, yet the JSON import shipped all of them (~30 KB of agent-contract.json alone) in the main chunk.
// ⚠️ ONLY THE BUILT APP LOSES THEM: the oracles import the same files through Node, never through this config, so
// every test still reads the full file with its notes.
const SHARED_TABLE = /[\\/]rootfs[\\/]usr[\\/]share[\\/]vesta[\\/][^\\/]+\.json$/;
function withoutNotes(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutNotes);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).filter(([k]) => !k.startsWith("_")).map(([k, v]) => [k, withoutNotes(v)]),
    );
  }
  return value;
}
function sharedTableNotesPlugin(): Plugin {
  return {
    name: "villa-kiosk-shared-table-notes",
    apply: "build",
    enforce: "pre",
    load(id) {
      const file = id.split("?")[0];
      if (!SHARED_TABLE.test(file)) return null;
      return JSON.stringify(withoutNotes(JSON.parse(fs.readFileSync(file, "utf8"))));
    },
  };
}

// ⚠️ THE WebGPU SHADERS ARE LEFT OUT (audit, 2026-12-23): 308 KB of the 3D engine's shaders written for WebGPU (WGSL).
// Each is reached by an import() inside a branch the engine takes only on WebGPU, and the scene is always drawn by the
// WebGL Engine (SceneManager), so none of them ever ran. Emptied, not removed: the imports still resolve.
const WGSL = /node_modules[\\/]@babylonjs[\\/]core[\\/]ShadersWGSL[\\/].*\.js$/;
function noWebGpuShadersPlugin(): Plugin {
  return {
    name: "villa-kiosk-no-webgpu-shaders",
    apply: "build",
    enforce: "pre",
    load(id) { return WGSL.test(id.split("?")[0]) ? { code: "export {};", moduleSideEffects: false } : null; },
  };
}

// PWA install + service-worker registration require a SECURE CONTEXT (https:// or
// localhost). Opening the dev server from another device by its LAN IP over plain
// http hides the install button and skips the SW, so `npm run dev` is served over
// HTTPS. Two ways to get a cert, in priority order:
//
//   1. TRUSTED cert in ./certs/ (key.pem + cert.pem) — used if present. Generate
//      with mkcert so it's trusted by your devices, which is what Chrome needs to
//      actually REGISTER the service worker / show the install prompt:
//          mkcert -install
//          mkcert -key-file certs/key.pem -cert-file certs/cert.pem <your-LAN-IP> localhost
//
//   2. Self-signed via @vitejs/plugin-basic-ssl (fallback, zero setup). This makes
//      the origin https:// after a one-time "proceed anyway" warning — enough for a
//      secure context, but Chrome still BLOCKS the service worker with an SSL error
//      ("An SSL certificate error occurred when fetching the script") because the
//      cert isn't trusted. Firefox, which honours the manual exception, works fully.
//      For a working install button on Chrome in dev, use option 1.
//
// Dev/preview only — the production build is static files served by HA's own HTTPS.
const CERT_KEY = "./certs/key.pem";
const CERT_CRT = "./certs/cert.pem";

// Bake the running version into the bundle (Advanced Settings footer) so a
// kiosk's Settings screen can show which build is actually deployed, without
// a separate network call. package.json/villa-kiosk/config.yaml are already
// bumped together per this repo's release convention, so this always matches.
const pkgVersion = (JSON.parse(fs.readFileSync("./package.json", "utf-8")) as { version: string }).version;

export default defineConfig(({ command }) => {
  const serving = command === "serve";
  // `VITE_DEV_NETWORK=1 npm run dev`: see `server.host` below.
  const onNetwork = process.env.VITE_DEV_NETWORK === "1";
  const haveTrustedCert =
    serving && fs.existsSync(CERT_KEY) && fs.existsSync(CERT_CRT);

  if (serving) {
    // Tell the user which cert is in play, so a missing install button / cert
    // warning is easy to diagnose (basic-ssl is untrusted → no PWA install).
    console.log(
      haveTrustedCert
        ? `\x1b[32m[vite] HTTPS using trusted cert from ${CERT_CRT} — PWA install should work.\x1b[0m`
        : `\x1b[33m[vite] HTTPS using self-signed basic-ssl (UNTRUSTED). The browser will warn ` +
          `and Chrome will NOT show the install button. Drop a trusted mkcert cert at ` +
          `${CERT_KEY} + ${CERT_CRT} for a working PWA.\x1b[0m`,
    );
  }

  return {
    base: "./",
    define: {
      __APP_VERSION__: JSON.stringify(pkgVersion),
    },
    plugins: [
      react(),
      sharedTableNotesPlugin(),
      noWebGpuShadersPlugin(),
      assetManifestPlugin(pkgVersion),
      // Only fall back to a self-signed cert when no trusted cert is provided.
      ...(serving && !haveTrustedCert ? [basicSsl()] : []),
    ],
    resolve: {
      alias: {
        "@": fileURLToPath(new URL("./src", import.meta.url)),
      },
    },
    build: {
      target: "es2020",
      outDir: "dist",
      chunkSizeWarningLimit: 2000,
      rolldownOptions: {
        output: {
          // Babylon is large — split it so the React shell can paint first.
          // ⚠️ ONLY BABYLON'S OWN FILES (owner, 2026-11-24): a group takes every module its files import by default
          // (includeDependenciesRecursively), and the bundler's lazy-import loader is one of them, so it lived in
          // this chunk and every page imported the 2.7 MB 3D engine to open any lazy file. A device shown the villa
          // pictures (deviceVerdict) must never download it.
          codeSplitting: {
            // ⚠️ THE BUNDLER'S OWN HELPER AND REACT EACH IN A FILE OF THEIR OWN (audit, 2026-12-23). It sat
            // in the app's files, so the engine's file imported those by name, and their names change at every
            // release: every release renamed the 3D engine too, and each device downloaded it again (0.6 MB on the
            // wire) for nothing. tests/consistency/check-bundle.mjs (part of `npm run build`) fails a build where it could return.
            groups: [
              { name: "preload", test: /preload-helper/, includeDependenciesRecursively: false, priority: 30 },
              { name: "react", test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/, includeDependenciesRecursively: false, priority: 20 },
              { name: "babylon", test: /node_modules[\\/]@babylonjs[\\/]/, includeDependenciesRecursively: false, priority: 10 },
            ],
          },
        },
      },
    },
    server: {
      // This computer only, unless VITE_DEV_NETWORK=1 asks for the network (a
      // phone on the same Wi-Fi, a reverse proxy). A dev server every device on
      // the network can reach is how a flaw in the server becomes a way into
      // the developer's computer (vite 8.0.0-8.1.6, GHSA-p4f5-76q4-ffq7).
      // The production build is static files served by the add-on's nginx, so
      // this only affects `npm run dev` and `npm run preview`.
      host: onNetwork ? true : "localhost",
      port: 5173,
      ...(onNetwork ? { allowedHosts: true as const } : {}),
      // The app now ALWAYS talks to the add-on backend (proxy-injected token,
      // server-verified PINs, session cookie, /model, /addon-config) — there's
      // no standalone/token path left. So for `npm run dev` to reach a real HA,
      // forward those backend routes to a running add-on instance. Point
      // VITE_DEV_PROXY at the add-on's own hostname/port (e.g.
      // http://homeassistant.local:8099) in your .env. Without it, dev serves
      // the UI shell but backend calls 404 (fine for pure visual work).
      ...(process.env.VITE_DEV_PROXY
        ? {
            proxy: Object.fromEntries(
              // ⚠️ EVERY DYNAMIC PREFIX, AND IT USED TO BE FIVE OF NINE. The
              // app also reaches `device-config`, `fm-data`, `fm-evidence` and
              // `telemetry` through `ingressPath()` — so `npm run dev` against
              // a real add-on silently 404'd the shared device configuration
              // and the entire Facility workspace, which is the one thing a
              // developer would assume was wired. Kept in the same order as
              // nginx's own locations.
              ["/core", "/auth", "/addon-config", "/model", "/model-upload", "/model-views",
               "/device-config", "/fm-data", "/fm-evidence", "/fm-document", "/telemetry",
               "/agent-status", "/announcements", "/announcement-photo", "/announcement-press", "/message-erase", "/vesta-messages", "/vesta-ask", "/vesta-conversation", "/vesta-speech", "/vesta-press", "/kiosk-rooms", "/critical-devices", "/agent"].map((p) => [
                p,
                {
                  target: process.env.VITE_DEV_PROXY,
                  changeOrigin: true,
                  ws: p === "/core",
                  secure: false,
                },
              ]),
            ),
          }
        : {}),
      // A trusted cert (mkcert) lets Chrome register the SW; basic-ssl can't.
      ...(haveTrustedCert
        ? { https: { key: fs.readFileSync(CERT_KEY), cert: fs.readFileSync(CERT_CRT) } }
        : {}),
    },
    optimizeDeps: {
      // Pre-bundle the heavy, statically-imported deps up front so the optimizer
      // does ONE cold pass at startup. Otherwise Vite discovers them lazily on the
      // first page request and kicks off a SECOND optimize pass ("updating
      // dependencies"); that pass writes into node_modules/.vite/deps_temp_* and can
      // race its own commit, failing with `ENOENT ... deps_temp_*/_metadata.json` —
      // especially on slower/external filesystems where the temp rename lags.
      // Listed specifiers must match what src actually imports (deep subpaths
      // included), or Vite warns "Failed to resolve dependency … in optimizeDeps".
      include: [
        "react",
        "react-dom/client",
        "lucide-react",
        "@babylonjs/core",
        "@babylonjs/gui",
        "@babylonjs/loaders/glTF/glTFFileLoader",
        "@babylonjs/loaders/glTF/2.0/glTFLoader",
        "@babylonjs/materials/sky/skyMaterial",
      ],
      // The Inspector is large and only loaded on demand (calibration). Keep it out
      // of dev pre-bundling so the dev server starts fast and doesn't choke on it.
      exclude: ["@babylonjs/inspector"],
    },
  };
});
