import type { JobContext } from "../job.ts";

type Waiting = { rank: number; go: () => void };

/** How many are drawn right now, by any job, and who waits. */
let drawing = 0;
let queue: Waiting[] = [];
/** What he set, as the last one to come said it. */
let atMost = 1;
/** Scenes that are being made, from when one is picked up until its picture is there. Between two of them nothing else begins. */
let scenes = 0;
/** For a moment after a scene, because the next one is on its way. */
let rest: ReturnType<typeof setTimeout> | undefined;
const REST_MS = 2_000;
/** What is drawn for nobody in particular. It makes room when somebody waits. */
let spare: AbortController[] = [];

/** Who goes first when there is room: what he is waiting for, then a storyboard, then what nobody waits for. */
export const FIRST = 0;
export const STORYBOARD = 1;
export const LATER = 2;
/** Everybody's first sketch, then the places their scenes are in, then the other sketches. Whoever is in the film most goes first. */
export const PLACE = 0.4;
export const sketchRank = (version: number, person: number): number => (version === 0 ? 0.1 : 0.5 + version / 10) + Math.min(person, 9) / 100;

/**
 * Draws when it's its turn. Every free drawing goes through here, whichever job it is for, because they all share
 * this Mac and one subscription. `most` is what he set, and counts from the next one on.
 */
export async function inTurn<T>({ signal }: Pick<JobContext, "signal">, { rank, most }: { rank: number; most: number }, draw: () => Promise<T>): Promise<T> {
  signal.throwIfAborted();
  atMost = most;
  if (drawing >= most || queue.some((one) => one.rank <= rank) || !mayStart(rank)) await room(rank, signal);
  else drawing += 1;
  try {
    return await draw();
  } finally {
    drawing -= 1;
    next();
  }
}

/** Makes a scene. Until it is there, nothing begins that nobody waits for. */
export async function forAScene<T>(make: () => Promise<T>): Promise<T> {
  scenes += 1;
  clearTimeout(rest);
  rest = undefined;
  try {
    return await make();
  } finally {
    scenes -= 1;
    if (scenes === 0)
      rest = setTimeout(() => {
        rest = undefined;
        next();
      }, REST_MS);
  }
}

/**
 * Draws what nobody waits for, while there is nothing else to draw. When somebody waits for something it is stopped at
 * once, and begins again afterwards. `draw` has to stop with its signal.
 */
export async function inSpareTime<T>(ctx: Pick<JobContext, "signal">, most: number, draw: (signal: AbortSignal) => Promise<T>): Promise<T> {
  for (;;) {
    const made = await inTurn(ctx, { rank: LATER, most }, async () => {
      const mine = new AbortController();
      spare.push(mine);
      try {
        return { is: await draw(AbortSignal.any([ctx.signal, mine.signal])) };
      } catch (error) {
        ctx.signal.throwIfAborted();
        if (!mine.signal.aborted) throw error;
        return undefined;
      } finally {
        spare = spare.filter((one) => one !== mine);
      }
    });
    if (made) return made.is;
  }
}

const mayStart = (rank: number): boolean => rank < LATER || (scenes === 0 && rest === undefined);

function room(rank: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = () => {
      queue = queue.filter((one) => one !== mine);
      reject(signal.reason as Error);
    };
    const mine: Waiting = {
      rank,
      go: () => {
        signal.removeEventListener("abort", stop);
        drawing += 1;
        resolve();
      },
    };
    signal.addEventListener("abort", stop, { once: true });
    // Whoever came first stays first among equals.
    const at = queue.findIndex((one) => one.rank > rank);
    queue.splice(at < 0 ? queue.length : at, 0, mine);
    // The one that began last has the least to lose.
    if (rank < LATER && drawing >= atMost) spare.pop()?.abort();
  });
}

function next(): void {
  while (drawing < atMost) {
    const at = queue.findIndex(({ rank }) => mayStart(rank));
    if (at < 0) return;
    queue.splice(at, 1)[0]?.go();
  }
}
