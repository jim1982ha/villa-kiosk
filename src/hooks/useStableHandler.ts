// src/hooks/useStableHandler.ts
// One function object for the component's whole life that always runs the latest `fn`: what a memoised child needs,
// when the handler itself reads what every push of the villa's states changes.
//
// ⚠️ MADE OUTSIDE THE COMPONENT (`stable`), so it holds the ref and nothing else: written inside, its closure would
// keep the whole first render alive (components/canvas/BabylonCanvas's header: ~35 MB a scene).

import { useRef } from "react";

const stable = <A extends unknown[], R>(latest: { current: (...args: A) => R }) =>
  (...args: A): R => latest.current(...args);

export function useStableHandler<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const latest = useRef(fn);
  latest.current = fn;
  const handler = useRef<((...args: A) => R) | null>(null);
  handler.current ??= stable(latest);
  return handler.current;
}

/** `list`, as the same object while it holds the same things in the same order. */
export function useSameList<T>(list: readonly T[]): readonly T[] {
  const kept = useRef(list);
  const same = kept.current.length === list.length && kept.current.every((x, i) => x === list[i]);
  if (!same) kept.current = list;
  return kept.current;
}

/** `value`, as the same object while every field of it is the same. */
export function useSameFields<T extends object>(value: T): T {
  const kept = useRef(value);
  const keys = Object.keys(value) as (keyof T)[];
  const same = keys.length === Object.keys(kept.current).length && keys.every((k) => Object.is(kept.current[k], value[k]));
  if (!same) kept.current = value;
  return kept.current;
}
