// src/hooks/usePageZoom.ts
// Two fingers enlarge an open window, as any web page (owner, 2026-12-28: "perfect on both Android and iOS"; the audits'
// one critical finding: the page refused the zoom everywhere, so nobody could enlarge a small word).
//
// ⚠️ NEVER OVER THE VILLA: there two fingers move and zoom the villa itself, and a page left enlarged could not be made
// small again (every finger on the map is the map's). So the page takes the zoom only while a window is open
// (common/DialogLayer, every window's layer), and the last one closed puts the page back at its own size: a browser
// given `maximum-scale=1` returns to it.
//
// ⚠️ NOT ON AN IPHONE OR AN IPAD: Safari lets a person enlarge a page whatever its words say, so putting the lock back does
// not bring an enlarged page to its size (WebKit's source; review, 2026-12-28), and over the villa no finger could. Until a
// way back is seen working on one, those keep the lock, as before; Settings' Text size is their way to bigger words.
//
// ⚠️ NOT INSIDE THE VILLA'S SYSTEM'S APP: the page is a frame there, its zoom is the app's, and nothing here could undo it.
import { useEffect } from "react";
import { underIngress } from "@/ha/ingress";

const LOCKED = ", maximum-scale=1, user-scalable=no";
let open = 0;

/** The page's zoom allowed or not: the viewport's own words, and the mark the stylesheet reads (01-base.css). */
export function allowPageZoom(allowed: boolean, doc: Document = document): void {
  const meta = doc.querySelector<HTMLMetaElement>('meta[name="viewport"]');
  if (!meta) return;
  const own = meta.content.replace(LOCKED, "");
  meta.content = allowed ? own : own + LOCKED;
  doc.documentElement.toggleAttribute("data-page-zoom", allowed);
}

/** Safari on an iPhone or an iPad: the one browser with this property. */
const onApple = () => typeof CSS !== "undefined" && !!CSS.supports?.("-webkit-touch-callout", "none");

/** While the layer this is called from is drawn, the page may be enlarged. */
export function usePageZoom(): void {
  useEffect(() => {
    if (underIngress() || onApple()) return;
    if (++open === 1) allowPageZoom(true);
    return () => { if (--open === 0) allowPageZoom(false); };
  }, []);
}
