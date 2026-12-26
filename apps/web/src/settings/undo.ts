import { useSyncExternalStore } from "react";

/**
 * A choice on this page that can be taken back. `back` sends the value from before, and nothing else: a key, a cap or a
 * sign-in never goes on this stack, because nobody should lose one with a stray Cmd+Z.
 */
export type Step = { said: string; back: () => void };

/** What was said last, for the line at the bottom. `id` changes with every new line. */
export type Said = { id: number; words: string; canUndo: boolean };

const steps: Step[] = [];
const listeners = new Set<() => void>();
let said: Said | null = null;
let count = 0;

const tell = (words: string, canUndo: boolean): void => {
  count += 1;
  said = { id: count, words, canUndo };
  for (const listener of [...listeners]) listener();
};

/** Does the change and keeps the way back. */
export function did(step: Step, change: () => void): void {
  change();
  steps.push(step);
  // Only the last few matter, and the page may stay open for days.
  if (steps.length > 50) steps.shift();
  tell(step.said, true);
}

/** Takes the last change back. False when there is none. */
export function undo(): boolean {
  const step = steps.pop();
  if (!step) return false;
  step.back();
  tell(`Taken back: ${step.said}`, steps.length > 0);
  return true;
}

/** Leaves a line with nothing to take back, such as what a key did. */
export const tellOnly = (words: string): void => tell(words, false);

export const canUndo = (): boolean => steps.length > 0;

/** For a test that starts over. */
export function forget(): void {
  steps.length = 0;
  said = null;
}

export const useSaid = (): Said | null =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => said,
  );
