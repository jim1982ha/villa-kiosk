// tests/consistency/livescreen.mjs
// A screen OPEN and used: the app's real components mounted by react-dom/client in the pretend villa (villa.mjs), on a
// page just big enough to hold them, pressed by their buttons' words and typed into by a field's name. For what a person
// sees after doing something; what one draw shows is screen.mjs's, a hook alone fakedom.mjs's. No layout: nothing is
// measured, nothing scrolls.
//
//   const s = await openScreen((fm) => h(TicketsTab, props));   // in a window, as the Cockpit's tab is
//   await s.press("Edit", 1); await s.type("Title", "…"); s.field("Title"); s.says("Discard what you typed?")
//   await s.elsewhere((record) => ({ ...record, tickets: … }))   // the add-on's record changed by somebody else, and read
import { createRequire } from "node:module";
import { pretendDevice, pretendVilla, withinVilla } from "./villa.mjs";

class PageNode {
  constructor(nodeType, tag, doc) {
    Object.assign(this, { nodeType, ownerDocument: doc, childNodes: [], parentNode: null, attrs: {}, data: "",
      namespaceURI: "http://www.w3.org/1999/xhtml" });
    if (nodeType === 1) { this.nodeName = this.tagName = tag.toUpperCase(); this.style = { setProperty() {}, removeProperty() {} }; }
  }
  get children() { return this.childNodes.filter((n) => n.nodeType === 1); }
  get firstChild() { return this.childNodes[0] ?? null; }
  get lastChild() { return this.childNodes.at(-1) ?? null; }
  get nextSibling() { return this.parentNode?.childNodes[this.parentNode.childNodes.indexOf(this) + 1] ?? null; }
  get previousElementSibling() { const c = this.parentNode?.children ?? []; return c[c.indexOf(this) - 1] ?? null; }
  get parentElement() { return this.parentNode; }
  get isConnected() { return this === this.ownerDocument.body || !!this.parentNode?.isConnected; }
  get nodeValue() { return this.data; }
  set nodeValue(v) { this.data = v; }
  get textContent() { return this.nodeType === 3 ? this.data : this.childNodes.map((n) => n.textContent).join(""); }
  set textContent(v) { this.childNodes = []; if (v) this.appendChild(this.ownerDocument.createTextNode(v)); }
  insertBefore(n, before) {
    n.parentNode?.removeChild(n);
    this.childNodes.splice(before ? this.childNodes.indexOf(before) : this.childNodes.length, 0, n);
    n.parentNode = this;
    return n;
  }
  appendChild(n) { return this.insertBefore(n, null); }
  removeChild(n) { this.childNodes.splice(this.childNodes.indexOf(n), 1); n.parentNode = null; return n; }
  contains(n) { for (let at = n; at; at = at.parentNode) if (at === this) return true; return false; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  getAttribute(k) { return this.attrs[k] ?? null; }
  removeAttribute(k) { delete this.attrs[k]; }
  hasAttribute(k) { return k in this.attrs; }
  focus() { this.ownerDocument.activeElement = this; }
  blur() {}
  getBoundingClientRect() { return { x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
  querySelector() { return null; }
  querySelectorAll() { return []; }
  closest(tags) { for (let n = this; n?.tagName; n = n.parentNode) if (tags.split(",").includes(n.tagName.toLowerCase())) return n; return null; }
  matches() { return false; }
  addEventListener() {}
  removeEventListener() {}
}

function installPage() {
  pretendDevice();
  const doc = new PageNode(9);
  doc.ownerDocument = null;
  doc.createElement = (tag) => new PageNode(1, tag, doc);
  doc.createElementNS = (ns, tag) => Object.assign(new PageNode(1, tag, doc), { namespaceURI: ns });
  doc.createTextNode = (data) => Object.assign(new PageNode(3, "", doc), { data: String(data) });
  doc.createComment = doc.createTextNode;
  doc.documentElement = doc.createElement("html");
  doc.body = doc.createElement("body");
  doc.head = doc.createElement("head");
  doc.activeElement = doc.body;
  doc.visibilityState = "visible";
  doc.defaultView = globalThis;
  globalThis.history.go = () => {};
  const heard = {};   // the page's own listeners: coming back to it (focus) reads the record again
  const quiet = class { observe() {} unobserve() {} disconnect() {} };
  Object.assign(globalThis, { window: globalThis, document: doc, dispatchEvent() {},
    addEventListener: (k, fn) => (heard[k] ??= new Set()).add(fn), removeEventListener: (k, fn) => heard[k]?.delete(fn),
    innerWidth: 1024, innerHeight: 768, screen: { width: 1024, height: 768 }, matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    HTMLElement: PageNode, Element: PageNode, Node: PageNode, HTMLIFrameElement: class {}, ResizeObserver: quiet, MutationObserver: quiet, IntersectionObserver: quiet,
    requestAnimationFrame: (fn) => setTimeout(fn, 0), cancelAnimationFrame: clearTimeout, getComputedStyle: () => ({ getPropertyValue: () => "" }),
    IS_REACT_ACT_ENVIRONMENT: true });
  return { doc, back: () => { for (const fn of heard.focus ?? []) fn(); } };
}

const propsOf = (n) => n[Object.keys(n).find((k) => k.startsWith("__reactProps$"))] ?? {};
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));

/** The screen open before this one, closed as the next opens: a page has one. */
let before = async () => {};

/** `tab(fm)` open in a window, over the Facility record `record(own)` (the pretend villa's own, changed or not). */
export async function openScreen(tab, { record = (own) => own, role = "owner" } = {}) {
  await before();
  const { doc, back } = installPage();
  const req = createRequire(new URL("../../package.json", import.meta.url));
  const React = req("react");
  const { createRoot } = req("react-dom/client");
  const { default: Window } = await import("@/components/common/Window");
  const { useFmData } = await import("@/fm/FmDataContext");
  const world = await pretendVilla({ role });
  // the add-on's Facility record, read and written as the app reads and writes it
  let held = record(world.fm.data), rev = 1;
  delete world.fm;
  globalThis.fetch = async (url, init) => {
    if (!String(url).includes("fm-data")) return new Response("{}", { status: 404 });
    if (init?.method === "PUT") { held = JSON.parse(init.body).data; rev += 1; }
    return Response.json({ data: held, rev: String(rev) });
  };
  const Tab = () => { const fm = useFmData(); return fm.ready ? tab(fm) : null; };
  const act = (fn) => React.act(async () => { await fn(); });
  const box = doc.body.appendChild(doc.createElement("div"));
  const piece = React.createElement(Window, { kind: "content", label: "Cockpit", onClose() {} }, React.createElement(Tab));
  const screen = await withinVilla(world, piece);
  const root = createRoot(box);
  await act(async () => { root.render(screen); await wait(50); });
  before = () => act(() => root.unmount());

  const all = (want, at = doc.body, found = []) => { for (const n of at.children) { if (want(n)) found.push(n); all(want, n, found); } return found; };
  const words = (n) => n.textContent.replace(/\s+/g, " ").trim();
  const buttons = (name) => all((n) => n.tagName === "BUTTON" && (words(n) === name || n.getAttribute("aria-label") === name));
  /** The box a person knows by the words over it. */
  const boxNamed = (name) => all((n) => n.tagName === "LABEL" && words(n).startsWith(name))
    .flatMap((n) => all((i) => i.tagName === "INPUT" || i.tagName === "TEXTAREA", n))[0];
  return {
    elsewhere: (change) => act(async () => {
      held = JSON.parse(JSON.stringify(change(held))); rev += 1;
      await wait(310);      // a return to the page within 300ms of the last is the same one (utils/deviceWake)
      back();
      await wait(30);
    }),
    buttons: (name) => buttons(name).length,
    says: (text) => words(doc.body).includes(text),
    /** What the field holds, as typed; null: no such field on screen. */
    field: (name) => { const at = boxNamed(name); return at ? propsOf(at).value : null; },
    /** Some field on screen holds this. */
    holds: (value) => all((n) => n.tagName === "INPUT" && propsOf(n).value === value).length > 0,
    press: async (name, nth = 0) => {
      const at = buttons(name)[nth];
      if (!at) throw new Error(`no button "${name}" (${nth}) on screen: ${words(doc.body).slice(0, 900)}`);
      let on = true;
      const e = { target: at, preventDefault() {}, stopPropagation() { on = false; }, nativeEvent: {} };
      await act(() => { for (let n = at; n && on; n = n.parentNode) propsOf(n).onClick?.({ ...e, currentTarget: n }); });
    },
    type: async (name, value) => {
      const at = boxNamed(name);
      if (!at) throw new Error(`no field "${name}" on screen: ${words(doc.body).slice(0, 900)}`);
      await act(() => { for (let n = at; n; n = n.parentNode) propsOf(n).onChange?.({ target: { value }, currentTarget: n }); });
    },
  };
}
