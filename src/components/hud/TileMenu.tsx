// src/components/hud/TileMenu.tsx
// THE bottom bar's drop-down: a tile that opens a list above itself, and the row picked does the tile's job (run that
// scene, watch that camera). Outside tap, Escape or Back closes it (useOutsideClose); a tap on the tile again closes it.
//
// ⚠️ ONE MENU FOR EVERY TILE THAT CHOOSES (owner, 2026-12-06: "Normal click on the camera icon in the bottom bar shall
// open a dropdown with all the cameras, so user can select which one to open the camera view modal"): the Scenes tile's
// menu, taken out of it so the Cameras tile's is the same list, the same look and the same closing.

import { useLayoutEffect, useRef, useState, type ComponentType, type CSSProperties, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { Check } from "lucide-react";
import { useOutsideClose } from "@/hooks/useOutsideClose";
import Menu from "@/components/common/Menu";
import StatusPill from "@/components/panels/StatusPill";

export interface TileMenuItem {
  id: string;
  name: string;
  icon: ComponentType<{ size?: number | string }>;
  /** A word that needs attention beside the name, in the amber pill (a camera that lost contact: "Unavailable"). */
  attention?: string;
  /** The row this device chose last (the camera watched last here): ticked and filled, as the camera window's own
   *  list marks the camera on screen. */
  current?: boolean;
  /** Its tooltip. */
  tip?: string;
}

/** The list itself: its rows, in the order given. Drawn by TileMenu above its tile. */
export function TileMenuList({ label, items, onPick, onClose, menuRef, style }: {
  label: string;
  items: TileMenuItem[];
  onPick: (id: string) => void;
  onClose: () => void;
  menuRef?: RefObject<HTMLDivElement>;
  style?: CSSProperties;
}) {
  const marks = items.some((i) => i.current);
  return (
    <Menu menuRef={menuRef} className="summary-menu" label={label} onClose={onClose} style={style}>
      {items.map((it) => {
        const Icon = it.current ? Check : it.icon;
        return (
          <button
            key={it.id}
            type="button"
            role={marks ? "menuitemradio" : "menuitem"}
            aria-checked={marks ? !!it.current : undefined}
            className={`menu-item${it.current ? " active" : ""}`}
            data-tip={it.tip}
            onClick={() => onPick(it.id)}
          >
            <Icon size={16} /><span>{it.name}</span>
            {it.attention && <StatusPill tone="warn" inline>{it.attention}</StatusPill>}
          </button>
        );
      })}
    </Menu>
  );
}

/** A tile (`children`, drawn with the anchor's ref, open state and toggle) and its list. `items` is read when the list
 *  is drawn, so a mark kept on this device (the camera watched last) is current each time it opens. Tapping the tile
 *  never runs a row, even when there is one: a tile opens something, it never changes a thing. */
export default function TileMenu({ label, items, onPick, children }: {
  label: string;
  items: () => TileMenuItem[];
  onPick: (id: string) => void;
  children: (anchor: { ref: RefObject<HTMLButtonElement>; open: boolean; toggle: () => void }) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  // The list is PORTALED to <body>: the summary bar has a transform and an overflow, so a list inside it would be
  // clipped and misplaced. It is anchored to the tile by the tile's place on screen (position: fixed).
  const [pos, setPos] = useState<{ right: number; bottom: number } | null>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  // A non-modal popover (useOutsideClose says why that is not useModalA11y's contract). Back closes the list, never
  // the app: only the villa map lets a press through to the platform.
  useOutsideClose([btnRef, menuRef], open, () => setOpen(false));

  // Never past the screen's left edge, whichever tile it opens from (the Cameras tile sits mid-bar on a phone): a list
  // wider than the room left of its tile's right edge moves right, before it is painted.
  useLayoutEffect(() => {
    const m = menuRef.current;
    if (!open || !pos || !m) return;
    const left = m.getBoundingClientRect().left;
    if (left < 8) m.style.right = `${pos.right - (8 - left)}px`;
  }, [open, pos]);

  const toggle = () => {
    if (open) { setOpen(false); return; }
    // a tile half out of its sliding row comes whole into view first, so its list never hangs off the screen's edge
    // (owner, 2026-12-11: the bottom bar is one row, slid left and right)
    btnRef.current?.scrollIntoView({ inline: "nearest", block: "nearest" });
    const r = btnRef.current?.getBoundingClientRect();
    if (r) setPos({ right: Math.max(8, window.innerWidth - r.right), bottom: window.innerHeight - r.top + 8 });
    setOpen(true);
  };

  return (
    <div className="summary-menu-anchor">
      {children({ ref: btnRef, open, toggle })}
      {open && pos && createPortal(
        <TileMenuList label={label} items={items()} menuRef={menuRef} onClose={() => setOpen(false)}
          onPick={(id) => { setOpen(false); onPick(id); }}
          style={{ position: "fixed", right: pos.right, bottom: pos.bottom, maxWidth: "min(300px, calc(100vw - 16px))" }} />,
        document.body,
      )}
    </div>
  );
}
