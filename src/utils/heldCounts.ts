// src/utils/heldCounts.ts
// How many records the page holds now: the tickets, VESTA's Inbox messages, the villa's announcements. Each store says
// its count when its data changes (one number set, nothing per frame), and a reading carries them (`frames`, `memory`),
// so a stall that grows with the villa's records shows it in one reading (owner, 2026-12-24). Imports nothing: the 3D
// code reads it without React.

export interface HeldCounts { tickets?: number; messages?: number; announcements?: number }

const held: HeldCounts = {};

/** A store's data changed: it holds `n` of `what` now. */
export function setHeld(what: keyof HeldCounts, n: number): void {
  held[what] = n;
}

/** What the page holds, for a reading: a count is absent until its store has said it. */
export function heldCounts(): HeldCounts {
  return { ...held };
}
