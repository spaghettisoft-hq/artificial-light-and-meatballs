import { hasCloseUps } from "../../../web/src/production/place-picture.ts";
import type { Recipe } from "../../../web/src/protocol/index.ts";
import type { JobContext } from "../job.ts";
import { JobError, Later } from "../job.ts";
import { detail, log } from "../log.ts";
import { allowedPictures, haveOrderDrawn, madeBy } from "../people/drawer.ts";
import { WRITERS } from "../writers/cast.ts";
import { store } from "./generate.ts";

/** Longer than one drawing takes. */
export const MINUTES = 5;

/** A picture of the look, on this Mac. */
export type CloseUp = { assetId: string; path: string };
type Wanted = { setId: string; words: string; aspect: string; /** Who draws it: whoever draws the scene in it. */ by: Pick<Recipe, "provider" | "model">; /** The picture he wants another one for. */ over?: string | undefined; /** The close-ups of the look, which its words speak of. */ closeUps: readonly CloseUp[] };

/**
 * What the set has for these words and close-ups: a picture, `null` when drawing it failed, or nothing when nobody has
 * tried.
 */
export async function emptyOf({ library, projectId, signal }: JobContext, setId: string, words: string, closeUps: readonly CloseUp[]): Promise<string | null | undefined> {
  const set = await library.find("set", setId, projectId, signal);
  if (set?.data.emptyFrom !== words) return undefined;
  const { emptyAssetId } = set.data;
  if (!emptyAssetId || closeUps.length === 0) return emptyAssetId ?? null;
  return hasCloseUps(await library.find("asset", emptyAssetId, null, signal), closeUps.map(({ assetId }) => assetId)) ? emptyAssetId : undefined;
}

/** Places that are being drawn right now, by any job, and what is made of them. */
const underWay = new Map<string, Promise<unknown>>();

/**
 * Draws a place with nobody in it and puts the picture on the set, before anything is drawn with it. So a job
 * that runs again, or waits an hour for room, finds it. When two draw the same place, the first one saved
 * counts for both. It answers `null` when that didn't work, and the set says so, so that nobody tries again.
 */
export async function drawEmptySet(ctx: JobContext, { setId, words, aspect, by, over, closeUps }: Wanted): Promise<string | null> {
  const isDone = (now: string | null | undefined): now is string | null => now !== undefined && (over === undefined || (now !== null && now !== over));
  const key = JSON.stringify([setId, words, closeUps.map(({ assetId }) => assetId)]);
  for (;;) {
    const known = await emptyOf(ctx, setId, words, closeUps);
    if (isDone(known)) return known;
    const other = over ? undefined : underWay.get(key);
    if (!other) break;
    // It is nearly there. If nothing comes of it, this one draws it.
    await Promise.race([other.catch(() => undefined), stopped(ctx.signal)]);
    ctx.signal.throwIfAborted();
  }
  const mine = drawAnew(ctx, { setId, words, aspect, by, over, closeUps }, isDone);
  if (over) return mine;
  underWay.set(key, mine);
  return mine.finally(() => underWay.delete(key));
}

const stopped = (signal: AbortSignal): Promise<void> => new Promise((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));

async function drawAnew(ctx: JobContext, { setId, words, aspect, by: chosen, over, closeUps }: Wanted, isDone: (now: string | null | undefined) => now is string | null): Promise<string | null> {
  const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(MINUTES * 60_000)]);
  let made: string | null = null;
  try {
    const recipe: Recipe = { ...chosen, prompt: words, params: {}, referenceAssetIds: [] };
    const order = { recipe: { ...recipe, prompt: `${words}\n\nThe picture is ${aspect}.`, params: { aspect_ratio: aspect } }, references: closeUps.map((one) => ({ ...one, role: "reference" })) };
    const recheck = async () => {
      const may = await allowedPictures(ctx, closeUps.map(({ assetId }) => assetId));
      if (!closeUps.every(({ assetId }) => may.has(assetId))) throw new JobError("A picture of the look may not leave ALM any more, so nothing was drawn.");
      return { order };
    };
    const { by, ...drawn } = await haveOrderDrawn(ctx, chosen.provider, order, { folder: ctx.folder, signal, onSwitch: recheck });
    const storedRecipe = by === chosen.provider ? recipe : { ...recipe, ...madeBy(by) };
    made = await store(ctx, { name: by }, drawn, { setId, recipe: storedRecipe }, closeUps.map(({ assetId }) => assetId));
  } catch (error) {
    ctx.signal.throwIfAborted();
    if (error instanceof Later) throw error;
    log("an empty set wasn't drawn", { setId, error: detail(error) });
    // He asked for another one, and still has the one before.
    if (over !== undefined) throw new JobError("That didn’t work. Try again, or put in a picture of your own.", { cause: error });
  }
  // Somebody else may have drawn it meanwhile, with the same close-ups.
  const meanwhile = await emptyOf(ctx, setId, words, closeUps);
  let saved = made;
  await ctx.writes.signedBy(WRITERS).edit("empty", { kind: "set", id: setId, projectId: ctx.projectId }, "Drew the place", ({ emptyFrom, emptyAssetId }) => {
    const now = emptyFrom === words && (closeUps.length === 0 || emptyAssetId === meanwhile) ? (emptyAssetId ?? null) : undefined;
    if (now && isDone(now) && now !== made) {
      saved = now;
      return undefined;
    }
    saved = made;
    return { emptyFrom: words, emptyAssetId: made };
  });
  return saved;
}
