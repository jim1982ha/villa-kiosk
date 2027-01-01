// src/utils/question.ts
// What a person is asked before something is done: the one shape of every "are you sure?" (hooks/useConfirmDialog).

export interface Question {
  /** What will happen, with what it happens to: "Unlock Front door?", "Delete all 12 tasks?". */
  question: string;
  /** What the question alone does not say ("This sets 14 devices at once."). Always there (owner, 2027-01-01: "Unlock
   *  Gate?" over an empty window "seems odd"). */
  message: string;
  /** The answer's word: "Confirm", "Run scene", "Delete". */
  confirmLabel: string;
  /** It deletes: its answer is a plain button, never the green main one (owner, 2026-11-22: "a delete plain"). */
  danger?: boolean;
}
