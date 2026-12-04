// src/messages/askReadiness.ts
// What each way of asking VESTA can do now, from what the VESTA Agent says stops a question (its heartbeat's `ask`,
// read with the conversation: agent-contract.json heartbeat.fields.ask). Pure: tests/oracles/ask_blocked.mjs.
//
// ⚠️ THE AGENT KNEW WHICH PART, THE PAGE HAD SENTENCES (architecture review, 2026-12-05). The talk button wore its 🚫
// for anything said, so the villa's voice alone being down marked a microphone that still worked (its answers come as
// text); a hold with the speech-to-text down still recorded and sent; the typed Ask was never marked with the AI down;
// and the reasons lived only in a tip, which a tablet never shows. Each sentence now names its part:
//   heard     the speech-to-text: talking cannot work, typing can
//   answered  the AI: neither can
//   aloud     the voice: both work, the answer comes as text
// A sentence that names no part (an Agent before this agreement) stops both, as the button did before.

import type { FeedRead } from "./feed";

export type AskLink = "heard" | "answered" | "aloud";
export interface AskProblem { link: AskLink | null; say: string }

const LINKS: readonly string[] = ["heard", "answered", "aloud"];

/** What stops a question now, as the add-on relays it; [] when nothing does or it does not say. */
export function askProblems(read: FeedRead<unknown>): AskProblem[] {
  const said = read.said.ask;
  if (!Array.isArray(said)) return [];
  return said.flatMap((p): AskProblem[] => {
    if (typeof p === "string") return p ? [{ link: null, say: p }] : [];
    if (!p || typeof p !== "object") return [];
    const { link, say } = p as { link?: unknown; say?: unknown };
    if (typeof say !== "string" || !say) return [];
    return [{ link: typeof link === "string" && LINKS.includes(link) ? (link as AskLink) : null, say }];
  });
}

export interface AskReadiness {
  /** Why holding to talk cannot work now ([] = it can): the button's 🚫, and a hold opens the conversation instead. */
  talk: readonly string[];
  /** Why a typed question cannot be answered now ([] = it can): the typed Ask's mark. */
  type: readonly string[];
  /** Every sentence, for the conversation window (a tablet shows no tips). */
  notes: readonly string[];
}

export const ALL_READY: AskReadiness = Object.freeze({ talk: [], type: [], notes: [] });

export function askReadiness(problems: readonly AskProblem[]): AskReadiness {
  if (!problems.length) return ALL_READY;
  const says = (keep: (l: AskLink | null) => boolean) => problems.filter((p) => keep(p.link)).map((p) => p.say);
  return {
    talk: says((l) => l !== "aloud"),
    type: says((l) => l === "answered" || l === null),
    notes: problems.map((p) => p.say),
  };
}

/** The same readiness while nothing changed (each read says it again; the buttons must not draw again for that). */
export function sameReadiness(held: AskReadiness, next: AskReadiness): AskReadiness {
  const same = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
  return same(held.talk, next.talk) && same(held.type, next.type) && same(held.notes, next.notes) ? held : next;
}
