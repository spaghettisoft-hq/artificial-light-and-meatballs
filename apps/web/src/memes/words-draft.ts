import { useSyncExternalStore } from "react";
import * as z from "zod/mini";
import { newId } from "../protocol";
import { keepLocal, keysLocal, readLocal } from "../store/local";

/*
 * Words for the writers that are not in the studio yet: the first prompt, and the wish for the next
 * three. Both are one draft for each project, so whichever field is on the page has it. It is on this
 * device at every letter, and nothing drops it but sending it.
 *
 * Every tab keeps a copy of its own, so two never write over each other. A tab without one starts from
 * the newest there is, which a crash may have left. Sending the words clears that one too.
 */

const PREFIX = "alm.draft.memes.";
/** The same after a reload. It sorts by when the tab opened. */
const TAB = tabId();
/** `from` has the copies this one grew out of, by key, as they were then. */
const copy = z.object({ words: z.string(), from: z.record(z.string(), z.string()) });
type Copy = z.infer<typeof copy>;

const drafts = new Map<string, Copy>();
const listeners = new Set<() => void>();
const keyOf = (projectId: string) => `${PREFIX}${projectId}.${TAB}`;

function tabId(): string {
  try {
    const known = sessionStorage.getItem(`${PREFIX}tab`) ?? newId();
    sessionStorage.setItem(`${PREFIX}tab`, known);
    return known;
  } catch {
    return newId();
  }
}

function readCopy(key: string): Copy | undefined {
  try {
    return copy.safeParse(JSON.parse(readLocal(key) ?? "null")).data;
  } catch {
    return undefined;
  }
}

function savedCopy(projectId: string): Copy {
  const own = readCopy(keyOf(projectId));
  if (own) return own;
  for (const key of keysLocal(`${PREFIX}${projectId}.`).sort().reverse()) {
    const found = readCopy(key);
    if (found) return { words: found.words, from: { ...found.from, [key]: found.words } };
  }
  return { words: "", from: {} };
}

function draftOf(projectId: string): Copy {
  const draft = drafts.get(projectId) ?? savedCopy(projectId);
  drafts.set(projectId, draft);
  return draft;
}

export const readWords = (projectId: string): string => draftOf(projectId).words;

function put(projectId: string, draft: Copy): void {
  drafts.set(projectId, draft);
  for (const notify of [...listeners]) notify();
}

export function keepWords(projectId: string, words: string): void {
  const draft = { words, from: draftOf(projectId).from };
  keepLocal(keyOf(projectId), words ? JSON.stringify(draft) : null);
  put(projectId, draft);
}

/**
 * Hands them over, once. On this device they go in the same step, as a request that has them is kept. Words
 * that went into a change stay until `whenSaved` says that it would survive a crash.
 */
export function takeWords(projectId: string, whenSaved = (work: () => void) => work()): string {
  const { words, from } = draftOf(projectId);
  const own = keyOf(projectId);
  const mine = readLocal(own);
  put(projectId, { words: "", from: {} });
  whenSaved(() => {
    // Not what he has typed since.
    if (readLocal(own) === mine) keepLocal(own, null);
    // A copy goes when its words were in what he sent. A tab that has other words by now keeps them.
    for (const [key, was] of Object.entries(from)) if (words.includes(was) && readCopy(key)?.words === was) keepLocal(key, null);
  });
  return words.trim();
}

export function useWords(projectId: string): string {
  return useSyncExternalStore(
    (notify) => {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    () => readWords(projectId),
  );
}
