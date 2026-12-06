// src/messages/ConversationContext.tsx
// The page's ONE watch on this profile's conversation with VESTA (ticket 21 of "One inbox"): its lines for the pinned
// thread, whether VESTA runs (the robot, the thread and "Ask VESTA" show only then, for every profile: the add-on says it
// with each read, a guest included), and a question asked, typed or spoken (hold to talk, messages/voice) — with the
// ONE line saying why the last one did not go, shown under the thread's box whichever way it was asked — and the page's
// one spoken question (messages/talk: both talk buttons and the orb read it). Mounted in App, around the villa page
// (pages/Dashboard) and its announcements' watch.

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { LONG_PRESS_MS } from "@/utils/tapThresholds";
import { backendFetch } from "@/auth/sessionLost";
import { useProfile } from "@/auth/ProfileContext";
import { ALL_READY, askProblems, askReadiness, sameReadiness, type AskReadiness } from "./askReadiness";
import { ASK_SAID, askVesta, fetchConversation, fetchSpeech, vestaRuns, type AskOutcome, type Turn } from "./conversation";
import { answersOf, mergeTurns, threadView, type ThreadView } from "./conversationModel";
import { Speaker } from "./speaker";
import { wakeablePause } from "@/utils/deviceWake";
import { watchFeed, type FeedRead } from "./feed";
import { TALK_IDLE, TalkSession, type TalkView } from "./talk";
import { SILENT_PEAK_DB, VOICE, canRecord, microphoneAllowed, playSpeech, startRecording, stopSpeech, watchMicrophone,
  type RecordingMeasure } from "./voice";

interface Conversation {
  thread: ThreadView;
  /** VESTA's short answers to this profile's presses, by press number (conversationModel.answersOf). */
  answers: ReadonlyMap<number, string>;
  /** What each way of asking can do now (askReadiness): the talk button's and the typed Ask's marks, and the reasons. */
  ready: AskReadiness;
  /** Ask VESTA, words or a spoken question's WAV (the add-on stamps who asks), with its measure: what became of it. */
  ask: (question: string | Blob, measure?: RecordingMeasure) => Promise<AskOutcome>;
  /** Why the last question did not go (ASK_SAID, or a recording's TALK_SAID), null once one went. */
  said: string | null;
  /** Say why a spoken question was not even recorded (the microphone refused, nothing heard). */
  tell: (line: string | null) => void;
  /** The page's one spoken question (hold to talk), and what it shows now. */
  talker: TalkSession | null;
  talk: TalkView;
  /** The answer said aloud (messages/speaker): Listen's press. */
  listen: (name: string) => void;
  /** The answer's sound being said now (its name), null when none; Stop's press. */
  playing: string | null;
  stopListening: () => void;
}

const ConversationContext = createContext<Conversation | null>(null);

/** This profile's conversation already answered (a read, as fetchConversation returns it), handed to the provider
 *  instead of asking the add-on; a question is taken and sent nowhere. ⚠️ For a check only (architecture review round
 *  3, 2026-12-06): the pretend villa (tests/consistency/villa.mjs) opens the app with it. */
export interface ConversationWorld { read: FeedRead<Turn> }

type Held = { turns: Turn[]; online: boolean; ready: AskReadiness };
const NOTHING_HELD: Held = { turns: [], online: false, ready: ALL_READY };
/** What a read changes: the lines held, whether VESTA runs, what each way of asking can do. */
const heldAfter = (s: Held, items: Turn[], full: boolean, first: number, kept: number[] | null, got: FeedRead<Turn>): Held => ({
  turns: mergeTurns(s.turns, items, full, first, kept), online: vestaRuns(got),
  // the same list while nothing changed: every read says it, and the buttons must not draw again for that
  ready: sameReadiness(s.ready, askReadiness(askProblems(got))),
});
/** A question a ready-made world takes: kept, sent nowhere. */
const TAKEN = async () => ({ ok: true, status: 200 });

export function ConversationProvider({ children, world }: { children: ReactNode; world?: ConversationWorld }) {
  const fromWorld = () => (world ? heldAfter(NOTHING_HELD, world.read.items, true, world.read.first, world.read.kept, world.read)
    : NOTHING_HELD);
  const [state, setState] = useState<Held>(fromWorld);
  // ⚠️ READ AGAIN FROM NOTHING WHEN THE PROFILE CHANGES: the owner's lines must never stay on screen for the guest who
  // signs in after them on the same tablet
  const { role } = useProfile();
  useEffect(() => {
    setState(fromWorld());
    tell(null);
    if (world) return;
    const stop = new AbortController();
    void watchFeed(fetchConversation, (items, full, first, kept, got) => setState((s) => heldAfter(s, items, full, first, kept, got)),
      stop.signal, wakeablePause);
    return () => stop.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fromWorld reads `world` only
  }, [role, world]);
  const [said, tell] = useState<string | null>(null);
  // the answer said aloud: one speaker for the page (messages/speaker), told what happened
  const [speaker] = useState(() => new Speaker({ play: playSpeech, stop: stopSpeech, sound: fetchSpeech, tell,
    now: () => Date.now() }));
  const ask = useCallback(async (question: string | Blob, measure?: RecordingMeasure) => {
    tell(null);
    const { outcome: out, said: why } = await askVesta(question, world ? TAKEN : backendFetch, measure);
    tell(out === "sent" ? null : why ?? ASK_SAID[out]);
    if (out === "sent" && typeof question !== "string") speaker.asked();
    return out;
  }, [speaker, world]);
  useEffect(() => { void speaker.read(state.turns); }, [state.turns, speaker]);
  // the owner's answer never goes on speaking for the guest who signs in after them
  useEffect(() => () => speaker.close(), [role, speaker]);
  const listen = useCallback((name: string) => { void speaker.listen(name); }, [speaker]);
  const [playing, setPlaying] = useState<string | null>(null);
  useEffect(() => speaker.watch(setPlaying), [speaker]);
  const stopListening = useCallback(() => speaker.stop(), [speaker]);
  // one session for the page, made once; null where the page cannot record (http, no microphone): no button records
  const [talker] = useState(() => canRecord() ? new TalkSession({
    record: startRecording, allowed: microphoneAllowed, send: ask, tell,
    after: (ms, fn) => setTimeout(fn, ms), cancel: (t) => clearTimeout(t as ReturnType<typeof setTimeout>),
    holdMs: LONG_PRESS_MS, silentDb: SILENT_PEAK_DB, capMs: VOICE.seconds * 1000,
  }) : null);
  const [talk, setTalk] = useState<TalkView>(TALK_IDLE);
  useEffect(() => {
    if (!talker) return;
    watchMicrophone();
    return talker.watch(setTalk);
  }, [talker]);
  // a question being spoken never outlives the profile that held the button
  useEffect(() => () => talker?.close(), [role, talker]);
  const value = useMemo(() => ({ thread: threadView(state.turns, state.online), answers: answersOf(state.turns),
    ready: state.ready, ask,
    said, tell, talker, talk, listen, playing, stopListening }),
  [state, ask, said, talker, talk, listen, playing, stopListening]);
  return <ConversationContext.Provider value={value}>{children}</ConversationContext.Provider>;
}

/** ⚠️ THROWS OUTSIDE ITS PROVIDER (architecture review round 3, 2026-12-06): a stand-in (no lines, every question
 *  "failed") hid a screen drawn where this profile's conversation is not. */
export function useConversation(): Conversation {
  const ctx = useContext(ConversationContext);
  if (!ctx) throw new Error("useConversation must be used within a ConversationProvider (App)");
  return ctx;
}
