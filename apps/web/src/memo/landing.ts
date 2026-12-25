import * as z from "zod/mini";
import { keepLocal, readLocal } from "../store/local";
import type { Heard } from "./memos";
import { type Times, times } from "./spoken";

const KEY = "alm.landed";
/** One goes when its recording does. This is for the ones a crash left behind. */
const MEMOS_KEPT = 500;

const kept = z.object({
  /** How far each memo has landed. */
  heard: z.array(z.tuple([z.string(), z.number()])),
  /** Words for a box that wasn't on screen when they came. */
  waiting: z.record(z.string(), z.string()),
  /** The same, with when he said them. A release before this one reads `waiting`, and leaves these alone. */
  later: z._default(z.record(z.string(), z.array(z.object({ id: z.string(), text: z.string(), from: z.number(), to: z.number(), times: z.optional(times) }))), {}),
});
/** A phrase he said. `id` is the same whenever it comes, and `from` and `to` are on `clock`. */
export type Words = { id: string; text: string; from: number; to: number; times?: Times | undefined };
type Landed = z.infer<typeof kept>;

function read(): Landed {
  try {
    return kept.parse(JSON.parse(readLocal(KEY) ?? ""));
  } catch {
    return { heard: [], waiting: {}, later: {} };
  }
}

function write(landed: Landed): boolean {
  return keepLocal(KEY, JSON.stringify(landed));
}

/** Puts words into a field. True once they are saved. */
type Put = (words: Words) => boolean;
let count = 0;
/** How often words he said have gone to a field on this page. When it is more than before, a change since then may be his. */
export const landings = (): number => count;
let boxes: readonly { name: string; put: Put }[] = [];

/** A field he can talk to is on screen. Whatever he said to it before goes in at once. */
export function openBox(name: string, put: Put): () => void {
  const box = { name, put: (words: Words) => {
    count += 1;
    return put(words);
  } };
  boxes = [...boxes, box];
  const landed = read();
  const { [name]: words, ...waiting } = landed.waiting;
  // Kept for the next time when the field couldn't save them.
  if (words && box.put({ id: `before:${name}`, text: words, from: 0, to: 0 })) write({ ...landed, waiting });
  for (const each of landed.later[name] ?? []) {
    if (!box.put(each)) break;
    const now = read();
    const { [name]: all = [], ...others } = now.later;
    const left = all.filter(({ id }) => id !== each.id);
    write({ ...now, later: left.length > 0 ? { ...others, [name]: left } : others });
  }
  return () => {
    boxes = boxes.filter((each) => each !== box);
  };
}

/** Its recording is gone, so its words can't come again. */
export function forgetLanded(memoId: string): void {
  const landed = read();
  const { heard } = landed;
  const others = heard.filter(([id]) => id !== memoId);
  if (others.length < heard.length) write({ ...landed, heard: others });
}

/**
 * Words he said go to the field he said them to, once, wherever he is by now. False when they are only on
 * the screen, because this device won't save them. Then the memo has to stay.
 *
 * That they have landed is noted in one go with the words. A note that is on the disk sooner than they are
 * would say, after a crash, that words are here which are gone. So a field saves with `keepLocal` too.
 */
export function land({ memoId, index, box, text, from, to, times: said }: Heard): boolean {
  const before = read();
  const { heard, later } = before;
  if ((heard.find(([id]) => id === memoId)?.[1] ?? -1) >= index) return true;
  const words = { id: `${memoId}:${index}`, text, from, to, ...(said && { times: said }) };
  const open = boxes.findLast(({ name }) => name === box);
  const isNoted = write({
    ...before,
    heard: [...heard.filter(([id]) => id !== memoId), [memoId, index] satisfies [string, number]].slice(-MEMOS_KEPT),
    later: open ? later : { ...later, [box]: [...(later[box] ?? []), words] },
  });
  if (!open) return isNoted;
  // The note goes first. With room for only one of the two, nothing is saved, and nothing comes twice.
  if (open.put(words)) return true;
  write(before);
  return false;
}
