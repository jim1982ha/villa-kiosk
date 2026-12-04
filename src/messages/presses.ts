// src/messages/presses.ts
// What became of each button pressed on an announcement (the doorbell's Unlock), ONE record for the page (review Q 2,
// 2026-10-28): the notice, its full screen and Messages each kept their own, so "Unlock" pressed on the notice was
// pressable again in Messages, a second open of the gate while the villa still waited. Kept per announcement as
// stored (its key and number): a rewrite starts afresh. The add-on refuses a press only once the villa withdrew the
// button, so a press already sent (or being sent) is refused here. Pure of React: tests/oracles/announcements.mjs
// drives it; messages/AnnouncementsContext holds the page's one.

import { versionOf, type PressOutcome, type PressResult, type Pressable } from "./announcements";

/** What became of each button pressed, by command ("sending" until the add-on answers). */
export type PressState = Record<string, PressOutcome | "sending">;

const NONE: PressState = Object.freeze({}) as PressState;
// one version of one record (announcements.versionOf: VESTA's card by its step, the others by their number)
const idOf = versionOf;

export interface Presses {
  /** The presses of `a` (the same object until one changes: a screen re-draws only then). */
  get(a: Pressable): PressState;
  /** Press `a`'s button `command`: sent once — again only after it failed. */
  press(a: Pressable, command: string): void;
  /** The number VESTA's short answer to `a`'s press of `command` names (one of VESTA's buttons, once sent). */
  numberOf(a: Pressable, command: string): number | undefined;
  /** The add-on's reason for `a`'s last press that failed, when it gave one. */
  whyFailed(a: Pressable): string | undefined;
  subscribe(listener: () => void): () => void;
}

/** The page's record of presses; `send` sends one (announcements.pressOf with the page's fetch). */
export function pressesOf(send: (a: Pressable, command: string) => Promise<PressOutcome | PressResult>): Presses {
  let all: Record<string, PressState> = {};
  const numbers: Record<string, number> = {};
  const whys: Record<string, string | undefined> = {};
  const listeners = new Set<() => void>();
  const set = (id: string, command: string, to: PressOutcome | "sending") => {
    all = { ...all, [id]: { ...(all[id] ?? NONE), [command]: to } };
    listeners.forEach((l) => l());
  };
  return {
    get: (a) => all[idOf(a)] ?? NONE,
    press(a, command) {
      const key = a.key;
      if (!key) return;
      const id = idOf(a);
      const was = all[id]?.[command];
      if (was !== undefined && was !== "failed") return;
      set(id, command, "sending");
      void send(a, command).then((got) => {
        const r = typeof got === "string" ? { outcome: got } : got;
        if (r.press !== undefined) numbers[`${id}|${command}`] = r.press;
        whys[id] = r.outcome === "failed" ? ("said" in r ? r.said : undefined) : whys[id];
        set(id, command, r.outcome);
      });
    },
    numberOf: (a, command) => numbers[`${idOf(a)}|${command}`],
    whyFailed: (a) => whys[idOf(a)],
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
