// src/components/panels/cameraMarks.ts
// A camera's motion marks with a picture (agent-contract.json `cameraMarks`, owner 2026-12-13: "click on each red
// rectangle to see the snapshot of when detection have been found"). The add-on asks the villa's system for ONE picture
// of a camera the moment its motion sensor turns on, kept in the villa's media folder (vesta/cameras/<camera>/); the
// villa's one photo retention deletes it. This reads that camera's list and names each picture's address.

import { ingressPath } from "@/ha/ingress";
import { backendFetch } from "@/auth/sessionLost";

/** One picture of a motion mark: its name in the camera's folder and the moment it was taken (epoch ms). */
export interface CameraMark { name: string; at: number }

/** A camera's pictures of the bar's `hours`, oldest first; null when the add-on could not be asked (the bar stays as it is). */
export async function fetchCameraMarks(cameraId: string, hours: number): Promise<CameraMark[] | null> {
  try {
    const r = await backendFetch(ingressPath(`camera-marks?camera=${encodeURIComponent(cameraId)}&hours=${hours}`),
      { credentials: "same-origin" });
    if (!r.ok) return null;
    const body = (await r.json()) as { marks?: { name?: unknown; at?: unknown }[] };
    return (body.marks ?? []).flatMap((m) => {
      const at = typeof m.at === "string" ? Date.parse(m.at) : NaN;
      return typeof m.name === "string" && Number.isFinite(at) ? [{ name: m.name, at }] : [];
    });
  } catch {
    return null;
  }
}

/** Where a picture of camera `cameraId` is shown from. */
export const cameraMarkUrl = (cameraId: string, name: string): string =>
  ingressPath(`camera-mark/${encodeURIComponent(cameraId.split(".", 2)[1] ?? "")}/${encodeURIComponent(name)}`);

/** The picture a tap opens (its index in `marks`, oldest first): the latest taken in [from, to) — the bar hands the
 *  tapped slice reaching back to where its motion rectangle began (cameraDayBar.pickOnBar), so a tap anywhere on a long
 *  rectangle shows what the camera saw last before that point; -1 when there is none (a mark from before pictures were
 *  kept, or one the camera gave no picture for). */
export function markIn(marks: readonly CameraMark[], from: number, to: number): number {
  for (let i = marks.length - 1; i >= 0; i -= 1) if (marks[i].at >= from && marks[i].at < to) return i;
  return -1;
}
