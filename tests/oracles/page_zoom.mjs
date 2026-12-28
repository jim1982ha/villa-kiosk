// Two fingers enlarge an open window, never the page over the villa (owner, 2026-12-28: "perfect on both Android and iOS
// devices"; both audits: the page refused the zoom everywhere). The last window closed puts the lock back, which is what
// returns an enlarged page to its own size. Driven under React itself, with the page's real words (index.html).
import { readFileSync } from "node:fs";
import { ck, done } from "../consistency/check.mjs";
import { mountRoot } from "../consistency/fakedom.mjs";
const { React, render } = mountRoot();
const { usePageZoom, allowPageZoom } = await import("@/hooks/usePageZoom");

const own = /name="viewport" content="([^"]+)"/.exec(readFileSync("index.html", "utf8"))[1];
const meta = { content: own };
const marks = new Set();
globalThis.document.querySelector = (q) => (q === 'meta[name="viewport"]' ? meta : null);
globalThis.document.documentElement.toggleAttribute = (n, on) => { if (on) marks.add(n); else marks.delete(n); };
const locked = () => /maximum-scale=1/.test(meta.content) && /user-scalable=no/.test(meta.content) && !marks.has("data-page-zoom");
const free = () => meta.content === own && marks.has("data-page-zoom");
const Layer = () => { usePageZoom(); return null; };
const windows = (n) => React.createElement(React.Fragment, null, ...Array.from({ length: n }, (_, i) => React.createElement(Layer, { key: i })));

globalThis.window.location = { pathname: "/" };
allowPageZoom(false);
ck("over the villa the page keeps its size", locked(), meta.content);
await render(windows(1));
ck("a window open: it may be enlarged", free(), meta.content);
await render(windows(2));
await render(windows(1));
ck("a question closed over it: the window under it still may", free(), meta.content);
await render(windows(0));
ck("the last one closed: the page is locked again, its words as they were", locked() && meta.content.startsWith(own), meta.content);

globalThis.window.location = { pathname: "/api/hassio_ingress/abc/" };
await render(windows(1));
ck("inside the villa's system's app the page's zoom is not ours: left locked", locked(), meta.content);
globalThis.window.location = { pathname: "/" };
globalThis.CSS = { supports: (p) => p === "-webkit-touch-callout" };
await render(windows(1));
ck("on an iPhone, whose Safari would not bring the page back: left locked", locked(), meta.content);
await render(windows(0));
done("✅ an open window may be enlarged, the villa's page never is");
