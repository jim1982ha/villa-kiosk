// The runtime scan's server (README.md): the REAL Dashboard, with stand-ins for the villa's system, the settings, the
// profile and the Agent (mocks/), over generated stores (gen.mjs). The Facility record and the Cockpit's issues are THE
// APP'S OWN (FmDataProvider, useVillaAttention: not mocked). Placeholders only: no villa's data is here.
//   scan-wrap                            every exported function of src/**/*.ts goes through a counter (calls, ms, calls
//                                        with the same arguments); SCAN_WRAP=0 turns it off (cleaner ms)
//   POST /__scale?x=0|1|3                builds the stores at that size, the page's small record as the base
//   /__ctl?op=msg|msgupd|ann|fm1         makes one message, one announcement or one record change arrive
//   /addon-config, /model/views/*        the villa pictures (views/: drawn shapes)
//   /core/api/camera_proxy*/camera.X     the camera stills (views/cam-X.jpg: drawn shapes)
//   /announcements, /vesta-messages, /vesta-conversation   the feeds; a read with nothing new is held 25 s
//   /fm-data (GET, PUT)                  the Facility record; "unchanged" to the tag held
// Started and stopped by scan.py (npm run scan).
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const src = here("../../src/");
const MOCKS: Record<string, string> = {
  "ha/HAStateStore.tsx": "HAStateStore.tsx", "config/ConfigContext.tsx": "ConfigContext.tsx",
  "auth/ProfileContext.tsx": "ProfileContext.tsx", "agent/AgentContext.tsx": "AgentContext.tsx",
};
const mocked = {
  name: "scan-mocks", enforce: "pre" as const,
  async resolveId(this: any, source: string, importer: string | undefined) {
    if (!importer || importer.includes("/tools/scan/mocks/")) return null;
    const r = await this.resolve(source, importer, { skipSelf: true });
    const id = r?.id?.split("?")[0];
    if (!id || !id.startsWith(src)) return null;
    const mock = MOCKS[id.slice(src.length)];
    return mock ? here("./mocks/" + mock) : null;
  },
};
import { fmOf, messagesOf, announcementsOf, turnsOf } from "./gen.mjs";
const WRAP = process.env.SCAN_WRAP !== "0";
const WP = "\0scanwrap:";
const wrap = {
  name: "scan-wrap", enforce: "pre" as const,
  async resolveId(this: any, source: string, importer: string | undefined) {
    if (!WRAP || !importer || importer.startsWith(WP) || importer.includes("/tools/scan/")) return null;
    const r = await this.resolve(source, importer, { skipSelf: true });
    const id = r?.id;
    if (!id || id.includes("?") || !id.startsWith(src) || !id.endsWith(".ts") || id.endsWith(".d.ts")) return null;
    return WP + id;
  },
  load(id: string) {
    if (!id.startsWith(WP)) return null;
    const file = id.slice(WP.length), code = fs.readFileSync(file, "utf8"), rel = file.slice(src.length);
    const names = new Set<string>();
    for (const m of code.matchAll(/^export (?:async )?function\*? ([a-z]\w*)/gm)) if (!/^use[A-Z]/.test(m[1])) names.add(m[1]);
    for (const m of code.matchAll(/^export const ([a-z]\w*)(?:: [^=]+)? = (?:async )?(?:<[^>]+>)?\(/gm)) if (!/^use[A-Z]/.test(m[1])) names.add(m[1]);
    let out = `import * as __m from ${JSON.stringify(file)};\nexport * from ${JSON.stringify(file)};\n`;
    if (/^export default /m.test(code)) out += `export { default } from ${JSON.stringify(file)};\n`;
    for (const n of names) out += `export function ${n}(...a) { return typeof __m.${n} === "function" ? globalThis.__scanCall(${JSON.stringify(rel + ":" + n)}, __m.${n}, this, a) : __m.${n}; }\n`;
    return out;
  },
};
const HOUR = 3600_000;
const when = (v: unknown) => (typeof v === "string" && /^-?\d+(\.\d+)?h$/.test(v) ? new Date(Date.now() + parseFloat(v) * HOUR).toISOString() : v);
const timed = (r: any): any => {
  const o: any = { ...r };
  for (const k of ["at", "since"]) if (k in o) o[k] = when(o[k]);
  if (Array.isArray(o.photos)) o.photos = o.photos.map((p: any) => ({ ...p, at: when(p.at) }));
  if (o.card) o.card = { ...o.card, since: when(o.card.since), until: when(o.card.until) };
  return o;
};
let fm: { data: any; rev: number } = { data: {}, rev: 1 };
// the scan's stores (gen.mjs), built by POST /__scale?x=0|1|3 with the page's small record as the base
const feedsFile = () => JSON.parse(fs.readFileSync(here("./feeds.json"), "utf8"));
const S: { ann: any[]; vesta: any[]; turns: any[]; waiters: Record<string, (() => void)[]> } = { ann: [], vesta: [], turns: [], waiters: {} };
const wakeAll = (f: string) => { (S.waiters[f] ?? []).splice(0).forEach((w) => w()); };
const json = (res: any, body: unknown, code = 200) => { res.statusCode = code; res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify(body)); };
const body = (req: any): Promise<string> => new Promise((ok) => { let s = ""; req.on("data", (c: any) => (s += c)); req.on("end", () => ok(s)); });
const standin = {
  name: "scan-standin",
  configureServer(server: any) {
    server.middlewares.use(async (req: any, res: any, next: any) => {
      const ref = new URL(req.headers.referer ?? "http://x/", "http://x");
      const url = new URL(req.url, "http://x");
      const path = url.pathname;
      const feeds = () => JSON.parse(fs.readFileSync(here("./feeds.json"), "utf8"));
      if (path === "/addon-config") return json(res, { model_path: "villa.glb", model_upload: null, rooms_upload: null,
        model_version: `6919a000-${(28_000_000).toString(16)}`, rooms_version: "", views_version: "69240000-1a2b" });
      if (path.startsWith("/model/views/")) {
        const file = path.slice("/model/views/".length);
        const p = here(`./views/${file}`);
        if (!/^[\w.-]+$/.test(file) || !fs.existsSync(p)) { res.statusCode = 404; return res.end(); }
        res.setHeader("Content-Type", file.endsWith(".json") ? "application/json" : "image/webp");
        return fs.createReadStream(p).pipe(res);
      }
      if (path.startsWith("/model/")) return; // the model itself: never answered (a 3D device stays on "Loading")
      const cam = /^\/core\/api\/camera_proxy(?:_stream)?\/camera\.(\w+)/.exec(path);
      if (cam) {
        const p = here(`./views/cam-${cam[1]}.jpg`);
        if (!fs.existsSync(p)) { res.statusCode = 404; return res.end(); }
        res.setHeader("Content-Type", "image/jpeg"); res.setHeader("Cache-Control", "no-store");
        return fs.createReadStream(p).pipe(res);
      }
      const photo = /^\/announcement-photo\/([0-9a-f]{32}\.jpg)$/.exec(path);
      if (photo) {
        const still = feeds().photos[photo[1]];
        if (!still) { res.statusCode = 404; return res.end(); }
        res.setHeader("Content-Type", "image/jpeg");
        return fs.createReadStream(here(`./views/${still}`)).pipe(res);
      }
      if (path === "/__scale" && req.method === "POST") {
        const x = Number(url.searchParams.get("x") ?? 1), base = JSON.parse(await body(req)), f = feedsFile();
        fm = { data: fmOf(x, base), rev: fm.rev + 1 };
        S.ann = announcementsOf(x, f.announcements.map(timed)); S.vesta = [...messagesOf(x), ...f.vesta.map(timed)].map((m: any, i: number) => ({ ...m, seq: i + 1 }));
        S.turns = turnsOf(x);
        return json(res, { tickets: fm.data.tickets.length, fmBytes: JSON.stringify(fm.data).length, vesta: S.vesta.length, vestaBytes: JSON.stringify(S.vesta).length,
          ann: S.ann.length, annBytes: JSON.stringify(S.ann).length });
      }
      if (path === "/__ctl") {
        const op = url.searchParams.get("op"), nowIso = new Date().toISOString();
        const next = (l: any[]) => Math.max(0, ...l.map((i) => i.seq)) + 1;
        if (op === "msg") { const n = next(S.vesta); S.vesta.push({ ...S.vesta[0], seq: n, at: nowIso, key: `note:new${n}`, title: `Villa note new ${n}`, stage: "closed" }); wakeAll("vesta"); }
        if (op === "msgupd") { const old = S.vesta[S.vesta.length - 3]; S.vesta = S.vesta.filter((m) => m !== old); S.vesta.push({ ...old, seq: next(S.vesta), status: [...(old.status ?? []), `Looked again at ${nowIso.slice(11, 19)}`] }); wakeAll("vesta"); }
        if (op === "ann") { const n = next(S.ann); S.ann.push({ ...S.ann[1], seq: n, at: nowIso, key: `event:new${n}` }); wakeAll("ann"); }
        if (op === "fm1") { const t = fm.data.tickets[5]; fm = { data: { ...fm.data, tickets: fm.data.tickets.map((x: any) => x === t ? { ...t, updatedAt: nowIso, updates: [...t.updates, { at: nowIso, status: t.status, by: "VESTA Agent", kind: "noted", note: "looked again", photoIds: [] }] } : x) }, rev: fm.rev + 1 }; }
        return json(res, { ok: true });
      }
      const feedOf: Record<string, [string, string]> = { "/announcements": ["ann", "announcements"], "/vesta-messages": ["vesta", "messages"], "/vesta-conversation": ["turns", "turns"] };
      if (feedOf[path]) {
        const [name, field] = feedOf[path];
        const list = () => (S as any)[name] as any[];
        const answer = (items: any[]) => json(res, { [field]: items, last: Math.max(0, ...list().map((i) => i.seq)), first: 1, kept: list().map((i) => i.seq) });
        const after = url.searchParams.get("after");
        if (after === null) return answer(list());
        const newer = () => list().filter((i) => i.seq > Number(after));
        if (newer().length) return answer(newer());
        await new Promise<void>((ok) => { const t = setTimeout(ok, 25_000); (S.waiters[name] ??= []).push(() => { clearTimeout(t); ok(); }); });
        return answer(newer());
      }
      if (path === "/__fm-seed" && req.method === "POST") { fm = { data: JSON.parse(await body(req)), rev: fm.rev + 1 }; return json(res, { ok: true }); }
      if (path === "/fm-data") {
        if (req.method === "PUT") {
          const b = JSON.parse(await body(req));
          fm = { data: b.data, rev: fm.rev + 1 };
          return json(res, { ok: true, rev: String(fm.rev) });
        }
        const tag = "g" + fm.rev;
        if (req.headers["x-vk-held"] === tag) return json(res, { unchanged: true, tag });
        return json(res, { data: fm.data, rev: String(fm.rev), tag, retention: { clearedDays: 0, repairedDays: 0, recordsDays: 0 } });
      }
      if (path === "/agent-status") return json(res, {}, 404);
      if (/^\/(telemetry|kiosk-rooms|critical-devices|device-config|fm-|vesta-ask|vesta-speech|agent|record-sizes|message-erase|camera-mark|unavailable-by-design)/.test(path)) {
        res.statusCode = 404; return res.end();
      }
      next();
    });
  },
};
export default defineConfig({
  root: here("."),
  plugins: [mocked, wrap, standin, react()],
  define: { __APP_VERSION__: JSON.stringify("scan") },
  // its own cache: the app's dev server and `npm run clean` own node_modules/.vite
  cacheDir: here("../../node_modules/.vite-scan"),
  resolve: { alias: [{ find: /^@\//, replacement: src }] },
  server: { port: Number(process.env.SCAN_PORT ?? 5281), strictPort: true, fs: { allow: [here("../..")] } },
});
