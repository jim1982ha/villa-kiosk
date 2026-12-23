// src/components/common/Opening.tsx
// What a window's place shows while its file loads: the window's backdrop and the app's spinner. One definition (the
// Cockpit, Settings and the Energy window: the last showed nothing at its first tap, owner 2026-12-23).

import DialogLayer from "./DialogLayer";

export default function Opening() {
  return (
    <DialogLayer className="modal-backdrop">
      <div className="spinner" role="status" aria-label="Opening…" style={{ margin: "auto" }} />
    </DialogLayer>
  );
}
