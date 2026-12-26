import { setTimeout as sleep } from "node:timers/promises";
import * as z from "zod/mini";
import { type Chain, chainIn, type Link, lockIn } from "../../../web/src/production/chain.ts";
import { lookPictureWords } from "../../../web/src/production/prompt.ts";
import { type Recipe, recipe } from "../../../web/src/protocol/index.ts";
import { settingsIn, settingsResponse } from "../../../web/src/protocol/settings.ts";
import { AgentError } from "../agents/types.ts";
import { drawNext, settings } from "../chain.ts";
import { defineJob, type JobContext, JobError, Later } from "../job.ts";
import { type Http, Refused } from "../http.ts";
import { detail, log } from "../log.ts";
import { checkDraws, drawWith } from "../providers/drawing.ts";
import type { Order, Reference } from "../providers/provider.ts";
import { type CloseUp, drawEmptySet, emptyOf, MINUTES } from "./empty-set.ts";
import { store } from "./generate.ts";
import { drawMarks, marksWords, wishWords } from "./marks.ts";
import { orderOf, toSend } from "./order.ts";
import { atOnce } from "../people/person.ts";
import { forAScene, inTurn, STORYBOARD } from "../people/turns.ts";
import { listOf, type Wish, wish } from "../../../web/src/cards/note.ts";

/** One free drawing for the storyboard. ALM puts it in its take. Drawing it twice does no harm. */
export const draw = defineJob({
  type: "draw",
  /** The most he can set. */
  slots: 4,
  /** What he set counts for all films together, because they share this Mac and the ChatGPT week. */
  atOnce: drawingsAtOnce,
  input: z.object({ shotId: z.string(), takeId: z.string(), recipe, run: z.optional(z.string()), settings, sceneIds: z.optional(z.array(z.string())) }),
  result: z.object({ assetId: z.string() }),
  run: (ctx, input) => forAScene(async () => {
    // What goes wrong with the next one never costs this one its picture.
    const goOn = async (): Promise<void> => {
      if (!input.run) return;
      await drawNext(ctx, { run: input.run, settings: input.settings, sceneIds: input.sceneIds }).catch((error: unknown) => {
        ctx.signal.throwIfAborted();
        log("the next drawing didn't start", { run: input.run, error: detail(error) });
      });
    };
    try {
      const made = await drawOne(ctx, input);
      await goOn();
      return made;
    } catch (error) {
      ctx.signal.throwIfAborted();
      // One scene that can't be drawn doesn't keep the others waiting.
      if (!(error instanceof Later)) await goOn();
      throw error;
    }
  }),
});

/** How many drawings he lets this Mac make at once, for all films together. */
export async function drawingsAtOnce(http: Http, signal: AbortSignal): Promise<number> {
  const { settings } = await http.json(settingsResponse, "/api/settings", { signal, patienceMs: 0 }).catch((error: unknown) => {
    // An ALM from before Settings, as after a rollback.
    if (error instanceof Refused && error.status === 404) return { settings: settingsIn({}) };
    throw error;
  });
  return settings.drawingsAtOnce;
}

type Input = { shotId: string; takeId: string; recipe: Recipe; settings?: Record<string, unknown> | undefined };

async function drawOne(ctx: JobContext, input: Input): Promise<{ assetId: string }> {
  const { provider } = input.recipe;
  // Before anything is fetched for somebody who can't have it.
  checkDraws(provider);
  const { references: all } = await orderOf(ctx, input.recipe);
  // The last ones show how everybody is made, and nobody who is here.
  const count = closeUps.parse(input.recipe.params.look);
  // In a set the frame in 3D is the first one, and goes before everything else.
  const lock = lockIn(input.recipe) === undefined ? 0 : 1;
  const [references, look] = [all.slice(lock, all.length - count), all.slice(all.length - count)];
  const aspect = String(input.recipe.params.aspect_ratio ?? "16:9");
  const said = wish.safeParse(input.recipe.params.note).data;
  const chain = chainIn(input.recipe);
  const parts: Parts = {
    set: chain ? await inSet(ctx, chain, all.slice(0, lock)) : [],
    references, look, aspect, said, chain,
    same: await itself(ctx, input.recipe.params.from, said),
    before: await earlier(ctx, input.recipe, aspect, look),
    his: await broughtByHim(ctx, said),
  };
  ctx.progress(undefined, "Drawing");
  return oneAtATime(ctx, await groupOf(ctx, input, chain), async () => {
    const { made, from } = await inTurn(ctx, { rank: STORYBOARD, most: atOnce(input.settings) }, async () => {
      // He may have blocked something while this one waited for its turn, so all of it is asked about once more.
      const { order, from } = compose(input.recipe, await stillAllowed(ctx, parts));
      const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(MINUTES * 60_000)]);
      const made = await drawWith(provider, order, { folder: ctx.folder, signal, until: ctx.drawUntil }).catch((error: unknown) => {
        ctx.signal.throwIfAborted();
        if (signal.aborted) throw new JobError(`The drawing took longer than ${MINUTES} minutes, so it was stopped.`, { cause: error });
        throw error instanceof AgentError ? new JobError(error.message, { cause: error }) : error;
      });
      return { made, from };
    });
    // A clip that starts from it is as free as it is.
    return { assetId: await store(ctx, { name: provider }, made, input, from) };
  });
}

/** A picture that goes along, and what the words say about it once its number is known. */
type Earlier = { assetId: string; path: string; mime: string; words: (picture: number) => string };
/** Everything that could go out with a drawing, before the pictures have their numbers. */
type Parts = {
  /** What a still of a set follows. `isNeeded` is for what it is never drawn without. */
  set: readonly (Earlier & { isNeeded: boolean })[];
  /** The people, the place and the product, as the recipe names them. */
  references: readonly Reference[];
  same: readonly Earlier[];
  before: readonly Earlier[];
  his: readonly Earlier[];
  look: readonly Reference[];
  aspect: string;
  said: Wish | undefined;
  chain: Chain | undefined;
};

/** The same without the pictures that may not go any more. What the drawing can't do without ends it. */
async function stillAllowed(ctx: JobContext, parts: Parts): Promise<Parts> {
  const { set, references, same, before, his, look } = parts;
  const may = await whichMayGo(ctx, [...new Set([...set, ...references, ...same, ...before, ...his, ...look].map(({ assetId }) => assetId))]);
  const isIn = ({ assetId }: { assetId: string }): boolean => may.has(assetId);
  if (set.some((one) => one.isNeeded && !isIn(one))) throw new JobError("Its frame in 3D or the first still of its set may not leave ALM any more, so nothing was drawn.");
  if (![...references, ...his, ...look].every(isIn)) throw new JobError("A picture that goes with this one may not leave ALM any more, so nothing was drawn. Ask for it again.");
  return { ...parts, set: set.filter(isIn), same: same.filter(isIn), before: before.filter(isIn) };
}

/** Puts the pictures and the words together. Every picture is called by its number, so they are counted in the very order they go out. */
function compose(recipe: Recipe, { set, references, same, before, his, look, aspect, said, chain }: Parts): { order: Order; from: string[] } {
  const { product, place, pictures, lookFor } = recipe.params;
  const cast = names.parse(pictures);
  const isStaged = chain?.keyframe !== undefined;
  const people = set.length + 1;
  const given = set.length + references.length;
  const others = [...same, ...before, ...his];
  // The place alone needed them, and there is a picture of it now.
  const looks = lookFor === "place" && (same.length + before.length > 0 || chain?.master) ? [] : look;
  const prompt = [
    recipe.prompt, ...set.map(({ words }, index) => words(index + 1)), whoIsWho(cast.slice(0, references.length), people),
    typeof place === "string" && references.length > cast.length ? roomWords(people + cast.length, place, isStaged) : "",
    typeof product === "string" && references.length > cast.length ? showsProduct(given, product) : "",
    ...others.map(({ words }, index) => words(given + index + 1)),
    looks.length > 0 ? lookPictureWords(given + others.length + 1, looks.length) : "",
    said && same.length === 0 && listOf(said) ? wishWords(said) : "", `The picture is ${aspect}.`,
  ].filter(Boolean).join("\n\n");
  const toReference = ({ assetId, path }: Earlier): Reference => ({ assetId, path, role: "reference" });
  return {
    order: { recipe: { ...recipe, prompt }, references: [...set.map(toReference), ...references, ...others.map(toReference), ...looks] },
    from: [...new Set([...set, ...others].map(({ assetId }) => assetId))],
  };
}

/**
 * The stills that have to match each other, as `chainOf` in the web app has them: with a frame in 3D those of one place, and
 * otherwise those of one scene. A scene with a single shot has nothing to match, so its drawing is in no group. Two of those
 * may be drawn side by side, and one can go on with the empty place while the one before it isn't done.
 */
async function groupOf({ library, projectId, signal }: JobContext, { shotId, recipe }: Input, chain: Chain | undefined): Promise<string | undefined> {
  const { setId } = recipe.params;
  if (chain?.keyframe && typeof setId === "string") return `${projectId}/${setId}`;
  const sceneId = (await library.find("shot", shotId, projectId, signal))?.data.sceneId;
  if (chain) return `${projectId}/${sceneId ?? shotId}`;
  if (!projectId || !sceneId) return undefined;
  const shots = (await library.project(projectId, signal)).filter((one) => one.kind === "shot" && one.data.sceneId === sceneId);
  return shots.length > 1 ? `${projectId}/${sceneId}` : undefined;
}

/** The last one that was asked for in each group. */
const lastIn = new Map<string, Promise<void>>();

/**
 * Draws one still of a group after the other, in the order they get here, also when two pages asked for them and neither
 * knows of the other. Whoever is in here waits for no other drawing, only for a place to draw.
 */
async function oneAtATime<T>({ signal, progress }: JobContext, group: string | undefined, work: () => Promise<T>): Promise<T> {
  if (group === undefined) return work();
  const mine = Promise.withResolvers<void>();
  const before = lastIn.get(group);
  // It is over once this one is and everybody before it, also when this one is stopped while it waits.
  const over = Promise.all([before, mine.promise]).then(() => undefined);
  lastIn.set(group, over);
  try {
    if (before) {
      progress(undefined, "Waiting for another still of its set");
      await Promise.race([before, aborted(signal)]);
      progress(undefined, "Drawing");
    }
    signal.throwIfAborted();
    return await work();
  } finally {
    mine.resolve();
    void over.then(() => lastIn.get(group) === over && lastIn.delete(group));
  }
}

const aborted = (signal: AbortSignal): Promise<void> => new Promise((resolve) => (signal.aborted ? resolve() : signal.addEventListener("abort", () => resolve(), { once: true })));

/** The last reference is what the film is for, in somebody's hand. */
export const showsProduct = (picture: number, name: string): string =>
  `Picture ${picture} shows ${name}, the product, in use. Take from it what the thing is: its shape, its size, its screen and what is on the screen. Whoever uses it here holds that very thing, and a face on its screen is the one this scene calls for. Take nothing else from that picture: not the person, the hand, the place or the framing.`;

const names = z.catch(z.array(z.string()), []);
const closeUps = z.catch(z.number(), 0);

/** Ties each picture of the cast to a name. Without it, whoever sits nearest may do what somebody else is said to do. */
export function whoIsWho(all: readonly string[], first = 1): string {
  if (all.length === 0) return "";
  const each = all.map((name, index) => `picture ${index + first} is ${name}`);
  const list = [each.slice(0, -1).join(", "), each.at(-1)].filter(Boolean).join(" and ");
  return `P${list.slice(1)}. Each of them does exactly what the scene says of them by name, and nobody else does it. So whoever is said to hold, show or do something is the one with the face, hair and clothes of their own picture. Before you draw, find each name in the scene and check who does what.`;
}

const after = z.catch(z.array(z.object({ takeId: z.string(), shows: z.array(z.string()), place: z.optional(z.string()) })), []);
/** Longer than a drawing and an empty set before it may take. Then the scene goes without it. */
const PATIENCE_MS = (2 * MINUTES + 1) * 60_000;

/** How long one steps aside for the drawing it follows. */
const STEP_ASIDE_MS = 5_000;

const from = z.catch(z.optional(z.object({ takeId: z.string(), change: z.string() })), undefined);

const PLACED = "where the walls, the panels on them, the windows, the doors and the furniture are";

/** What the frame of the 3D clip is there for. It says where everything is, and nothing about how anything looks. */
export const stagingWords = (picture: number): string =>
  `Picture ${picture} that comes with this is this very frame as rough 3D staging. It decides the geometry: the camera angle, the lens and the framing, ${PLACED}, and where everybody is, how large they are in the frame and which way they are turned. Where the words above say something else about the camera, that picture is right. Take nothing else from it. Its plain bodies, flat colors and bare surfaces only stand for the people, things and materials that the words and the other pictures show.`;

/** What the first still of a set is there for. */
export function masterWords(picture: number, { shows, product }: Link, isStaged: boolean): string {
  const who = shows.length > 0 ? ` It shows ${shows.join(" and ")} as well: the same face, hair and clothes here.` : "";
  const what = product ? ` ${product} in it is the product, and looks the same here.` : "";
  const angle = isStaged ? "Only the camera has moved, to where the 3D staging has it." : "Only the camera has moved, to where the words above have it.";
  return `Picture ${picture} that comes with this is the first still of this set, and this one is cut right next to it. Keep the place exactly as it is there: ${PLACED}, what they are made of, and the light, its direction and its colors. Add no window, door or opening that isn't there, and leave none out that would be in view.${who}${what} Take the style from it too. ${angle} Whoever is in that picture and isn't named above is not in this one.`;
}

/** What the one other still is there for. */
export function heroWords(picture: number, { shows, product }: Link): string {
  const parts = [shows.length > 0 && `${shows.join(" and ")}: the same face, hair and clothes`, product && `${product}, the product: the same shape, size and screen`].filter(Boolean);
  return `Picture ${picture} that comes with this is an earlier still of the same film. Take from it only ${parts.join(", and ")}. Take nothing else from it: not the place, the light, the framing, the pose or anybody else.`;
}

/**
 * The pictures a still of a set follows, always in this order: its frame in 3D, the first still of the set, and the one
 * that shows whoever isn't in that one. Whatever comes before it in the set is over by then, so no two are drawn at once.
 * It is never drawn without the first two, because then it would show another room.
 */
async function inSet(ctx: JobContext, { master, hero, follows = [] }: Chain, lock: readonly Reference[]): Promise<Parts["set"]> {
  for (const takeId of follows) await arrival(ctx, takeId, { isStrict: true });
  const first = master && (await arrival(ctx, master.takeId, { isStrict: true }));
  const other = hero && (await arrival(ctx, hero.takeId, { isStrict: true }));
  const found: (Earlier & { isNeeded: boolean })[] = [];
  for (const { assetId, path } of lock) {
    if (!(await mayGo(ctx, assetId))) throw new JobError("Its frame in 3D may not leave ALM any more, so nothing was drawn. Film the scene in 3D again.");
    found.push({ assetId, path, mime: "", words: stagingWords, isNeeded: true });
  }
  if (master) {
    if (first === undefined) throw new JobError("The first still of this set isn't there, and this one follows it. Draw that one first.");
    const picture = await drawnIn(ctx, first);
    if (!picture) throw new JobError("The first still of this set may not go along any more, so nothing was drawn. Draw that one again.");
    found.push({ ...picture, words: (number) => masterWords(number, master, lock.length > 0), isNeeded: true });
  }
  const picture = hero && (await drawnIn(ctx, other));
  if (hero && picture) found.push({ ...picture, words: (number) => heroWords(number, hero), isNeeded: false });
  return found;
}

/**
 * This very frame as it was, when he wants something about it changed and the rest as it is. With marks of his
 * it goes along twice: clean, and with the marks on it. Nothing here says that a face comes from somebody's own
 * picture, although it goes along every time: with that, nobody smiled any more when he asked for it.
 */
async function itself(ctx: JobContext, wanted: unknown, said: Wish | undefined): Promise<Earlier[]> {
  const old = from.parse(wanted);
  const found = old && (await drawnIn(ctx, (await ctx.library.find("take", old.takeId, ctx.projectId, ctx.signal))?.data.assetId));
  if (!old || !found) return [];
  const words = (picture: number) => `Picture ${picture} that comes with this is this same frame as it was drawn before. Keep it: the same people with the same faces, hair and clothes, the same place with the same things in it, the same light and the same style. What the director wants different: ${said ? `\n\n${listOf(said)}\n\n` : `${JSON.stringify(old.change)}. `}Change that, and whatever has to change with it, such as the framing and the angle described above. Leave everything else as it is in that picture.`;
  if (!said?.marks.length) return [{ ...found, words }];
  const marked = await drawMarks(found, said, ctx);
  return [{ ...found, words }, { ...found, path: marked, words: marksWords }];
}

/** What he put with what he said. It shows what he means, and nobody in this film gets their face from it. */
async function broughtByHim(ctx: JobContext, said: Wish | undefined): Promise<Earlier[]> {
  const isMute = (said?.sentences ?? []).every(({ isHeard }) => isHeard);
  const takes = isMute ? "They said nothing about it, so take the composition and the mood from it: the framing, the camera angle, where things stand in the frame, the light and its colors. Who is here and what they do stays as described above." : "Take from it only what they say of it, such as the place, the light, the framing, a pose or a thing, and match that closely. Leave out the rest.";
  return Promise.all((said?.pictures ?? []).map(async ({ assetId }) => {
    if (!(await mayGo(ctx, assetId))) throw new JobError("The picture you put with it may not leave ALM any more.");
    const { sha256, mime } = await toSend(ctx, assetId);
    const words = (picture: number) => `Picture ${picture} that comes with this is one the director put with what they said, to show what they mean. ${takes} Nobody here is the person in that picture: everybody keeps the face, hair and build they have in the other pictures and in the words above. Draw everything in the style of this film, and not the way that picture was made.`;
    return { assetId, path: await ctx.files.download(sha256, mime, ctx.signal), mime, words };
  }));
}

const answer = z.object({ assetIds: z.array(z.string()) });

/**
 * Whether a picture may go out with this drawing. It wasn't there when the drawing was checked, or the director may
 * have blocked it since, so the studio is asked right before. No answer is a no.
 */
export const mayGo = async (ctx: JobContext, assetId: string): Promise<boolean> => (await whichMayGo(ctx, [assetId])).has(assetId);

/** The same for several at once. Also without any, the studio says whether the drawing itself may still go. */
async function whichMayGo({ http, jobId, lease, signal }: JobContext, wanted: readonly string[]): Promise<ReadonlySet<string>> {
  try {
    const { assetIds } = await http.json(answer, `/api/worker/jobs/${jobId}/pictures`, { method: "POST", json: { lease, assetIds: wanted }, signal });
    return new Set(assetIds);
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    // The drawing itself may not go any more, such as for somebody he blocked.
    if (error.status === 422) throw new JobError(error.message, { cause: error });
    if (error.status === 404) return new Set();
    throw error;
  }
}

/** A picture that ALM drew, on this Mac. A take can hold a file somebody put there, and that never goes along. */
async function drawnIn(ctx: JobContext, assetId: string | undefined): Promise<Omit<Earlier, "words"> | undefined> {
  const asset = assetId ? await ctx.library.find("asset", assetId, null, ctx.signal) : undefined;
  if (!assetId || asset?.data.origin !== "generated" || asset.data.media !== "image" || asset.data.photoOfPerson) return undefined;
  if (!(await mayGo(ctx, assetId))) return undefined;
  const { sha256, mime } = await toSend(ctx, assetId);
  return { assetId, path: await ctx.files.download(sha256, mime, ctx.signal), mime };
}

const ROOM = "the same room with the same walls, furniture, things and materials. The time of day and the light are the ones the scene names, and only when it names none are they as in that picture. The camera stands somewhere else now, so draw the room as it looks from the angle described above. What was behind the camera may come into view, and what is out of view stays out.";

/** The picture of the place itself. */
export const roomWords = (picture: number, place: string, isStaged = false): string => `Picture ${picture} that comes with this is the place, ${place}, before anybody was in it. Take from it what the place is: ${ROOM}${isStaged ? " Where the 3D staging has a wall, a window or a door somewhere else, the staging is right." : ""} Everybody who is in this one is named above, and sits or stands where it says.`;

/** What an earlier frame is there for, and that everything else in it is not. */
function wordsFor(picture: number, shows: readonly string[], place: string | undefined): string {
  const who = shows.join(" and ");
  const names = [who, place && `this place: ${place}`].filter(Boolean).join(", in ");
  const people = who && `Take from it who they are: the same face, hair and clothes.`;
  const room = place && `Take from it what the place is: ${ROOM} ${who ? "Know the people in it by their looks and not by where they sit there." : "Take nobody's face from it."}`;
  const rest = ["framing", "camera angle", "pose", "expression", ...(place ? [] : ["place"])];
  const nobody = place && !who ? " Whoever is in that frame is not in this one, unless they are named above." : "";
  return `Picture ${picture} that comes with this is an earlier frame of the same film. It shows ${names}. ${[people, room].filter(Boolean).join(" ")} Everything else is new: draw the ${rest.slice(0, -1).join(", ")} and ${rest.at(-1)} that are described above, not the ones in that frame.${nobody}`;
}

/**
 * Pictures of the same film that show who is in this one or where it is, so that everybody keeps their face and
 * a room its walls. The first scene in a new place has the place drawn empty before anything else.
 */
async function earlier(ctx: JobContext, { params, provider, model }: Recipe, aspect: string, look: readonly CloseUp[]): Promise<Earlier[]> {
  const { setId, empty } = params;
  const before = after.parse(params.after ?? []);
  const found: Earlier[] = [];
  const add = (picture: Omit<Earlier, "words"> | undefined, words: (picture: number) => string) => picture && found.push({ ...picture, words });
  const room = typeof setId === "string" && typeof empty === "string" ? { setId, words: empty, aspect, by: { provider, model }, closeUps: params.known === true ? [] : look } : undefined;
  const name = async () => (room && (await ctx.library.find("set", room.setId, ctx.projectId, ctx.signal))?.data.name) || "the place";
  if (room && !before.some(({ place }) => place !== undefined)) {
    ctx.progress(undefined, "Drawing the empty set first");
    const drawn = await drawnIn(ctx, (await drawEmptySet(ctx, room)) ?? undefined);
    const place = await name();
    add(drawn, (picture) => roomWords(picture, place));
  }
  for (const { takeId, shows, place } of before) {
    const ready = async () => (room && place !== undefined ? ((await emptyOf(ctx, room.setId, room.words, room.closeUps)) ?? undefined) : undefined);
    // For the place alone the empty set is enough, as soon as it is there. A face needs the drawing itself.
    const drawing = await arrival(ctx, takeId, { ...(shows.length === 0 && { instead: ready }) });
    const empty = await drawnIn(ctx, await ready());
    if (empty) add(empty, (picture) => roomWords(picture, place ?? ""));
    if (shows.length > 0 || !empty) add(await drawnIn(ctx, drawing), (picture) => wordsFor(picture, shows, empty ? undefined : place));
  }
  return found;
}

type Patience = { instead?: () => Promise<string | undefined>; /** It never goes on without knowing how that one ended. */ isStrict?: boolean };

/** The picture of a take once it is there, or nothing when it never will be, or when `instead` has something first. */
async function arrival({ library, projectId, signal, progress }: JobContext, takeId: string, { instead, isStrict = false }: Patience): Promise<string | undefined> {
  for (const until = performance.now() + PATIENCE_MS; performance.now() < until; await sleep(1_000, undefined, { signal })) {
    if (await instead?.()) return undefined;
    const take = await library.find("take", takeId, projectId, signal);
    if (take?.data.status !== "waiting") return take?.data.assetId;
    const job = take.data.jobId ? await library.find("job", take.data.jobId, projectId, signal) : undefined;
    if (!job) return undefined;
    // Only one that is being drawn right now is worth a place. Two that each wait for one behind them would
    // wait for ever, and one that waits for room can take days.
    if (job.data.status !== "running") throw new Later(new Date(job.data.notBefore ?? Date.now() + STEP_ASIDE_MS), job.data.progress?.message ?? "Next in line");
    progress(undefined, "Waiting for the drawing it follows");
  }
  if (isStrict) throw new Later(new Date(Date.now() + STEP_ASIDE_MS), "Next in line");
  return undefined;
}
