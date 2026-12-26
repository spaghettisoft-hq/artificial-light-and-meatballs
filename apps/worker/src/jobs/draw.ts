import { setTimeout as sleep } from "node:timers/promises";
import * as z from "zod/mini";
import { lookPictureWords } from "../../../web/src/production/prompt.ts";
import { type Recipe, recipe } from "../../../web/src/protocol/index.ts";
import { settingsIn, settingsResponse } from "../../../web/src/protocol/settings.ts";
import { AgentError } from "../agents/types.ts";
import { drawNext, settings } from "../chain.ts";
import { defineJob, type JobContext, JobError, Later } from "../job.ts";
import { type Http, Refused } from "../http.ts";
import { detail, log } from "../log.ts";
import { checkDraws, drawWith } from "../providers/drawing.ts";
import type { Reference } from "../providers/provider.ts";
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
  const [references, look] = [all.slice(0, all.length - count), all.slice(all.length - count)];
  const cast = names.parse(input.recipe.params.pictures);
  const product = input.recipe.params.product;
  const isProductLast = typeof product === "string" && references.length > cast.length;
  const { place } = input.recipe.params;
  const aspect = String(input.recipe.params.aspect_ratio ?? "16:9");
  const said = wish.safeParse(input.recipe.params.note).data;
  const same = await itself(ctx, input.recipe.params.from, said, references.length);
  const before = [...same, ...(await earlier(ctx, input.recipe, references.length + same.length, aspect, look))];
  const his = await broughtByHim(ctx, said, references.length + before.length);
  // The place alone needed them, and there is a picture of it now.
  const looks = input.recipe.params.lookFor === "place" && before.length > 0 ? [] : look;
  ctx.progress(undefined, "Drawing");
  const prompt = [input.recipe.prompt, whoIsWho(cast.slice(0, references.length)), typeof place === "string" && references.length > cast.length ? roomWords(cast.length + 1, place) : "", isProductLast ? showsProduct(references.length, product) : "", ...before.map(({ words }) => words), ...his.map(({ words }) => words), looks.length > 0 ? lookPictureWords(references.length + before.length + his.length + 1, looks.length) : "", said && same.length === 0 && listOf(said) ? wishWords(said) : "", `The picture is ${aspect}.`].filter(Boolean).join("\n\n");
  const found = [...before, ...his].map(({ assetId, path }): Reference => ({ assetId, path, role: "reference" }));
  const order = { recipe: { ...input.recipe, prompt }, references: [...references, ...found, ...looks] };
  const made = await inTurn(ctx, { rank: STORYBOARD, most: atOnce(input.settings) }, () => {
    const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(MINUTES * 60_000)]);
    return drawWith(provider, order, { folder: ctx.folder, signal, until: ctx.drawUntil }).catch((error: unknown) => {
      ctx.signal.throwIfAborted();
      if (signal.aborted) throw new JobError(`The drawing took longer than ${MINUTES} minutes, so it was stopped.`, { cause: error });
      throw error instanceof AgentError ? new JobError(error.message, { cause: error }) : error;
    });
  });
  // A clip that starts from it is as free as it is.
  return { assetId: await store(ctx, { name: provider }, made, input, [...new Set([...before, ...his].map(({ assetId }) => assetId))]) };
}

/** The last reference is what the film is for, in somebody's hand. */
export const showsProduct = (picture: number, name: string): string =>
  `Picture ${picture} shows ${name}, the product, in use. Take from it what the thing is: its shape, its size, its screen and what is on the screen. Whoever uses it here holds that very thing, and a face on its screen is the one this scene calls for. Take nothing else from that picture: not the person, the hand, the place or the framing.`;

const names = z.catch(z.array(z.string()), []);
const closeUps = z.catch(z.number(), 0);

/** Ties each picture of the cast to a name. Without it, whoever sits nearest may do what somebody else is said to do. */
export function whoIsWho(all: readonly string[]): string {
  if (all.length === 0) return "";
  const each = all.map((name, index) => `picture ${index + 1} is ${name}`);
  const list = [each.slice(0, -1).join(", "), each.at(-1)].filter(Boolean).join(" and ");
  return `P${list.slice(1)}. Each of them does exactly what the scene says of them by name, and nobody else does it. So whoever is said to hold, show or do something is the one with the face, hair and clothes of their own picture. Before you draw, find each name in the scene and check who does what.`;
}

type Earlier = { assetId: string; path: string; mime: string; words: string };

const after = z.catch(z.array(z.object({ takeId: z.string(), shows: z.array(z.string()), place: z.optional(z.string()) })), []);
/** Longer than a drawing and an empty set before it may take. Then the scene goes without it. */
const PATIENCE_MS = (2 * MINUTES + 1) * 60_000;

/** How long one steps aside for the drawing it follows. */
const STEP_ASIDE_MS = 5_000;

const from = z.catch(z.optional(z.object({ takeId: z.string(), change: z.string() })), undefined);

/**
 * This very frame as it was, when he wants something about it changed and the rest as it is. With marks of his
 * it goes along twice: clean, and with the marks on it. Nothing here says that a face comes from somebody's own
 * picture, although it goes along every time: with that, nobody smiled any more when he asked for it.
 */
async function itself(ctx: JobContext, wanted: unknown, said: Wish | undefined, already: number): Promise<Earlier[]> {
  const old = from.parse(wanted);
  const found = old && (await drawnIn(ctx, (await ctx.library.find("take", old.takeId, ctx.projectId, ctx.signal))?.data.assetId));
  if (!old || !found) return [];
  const words = `Picture ${already + 1} that comes with this is this same frame as it was drawn before. Keep it: the same people with the same faces, hair and clothes, the same place with the same things in it, the same light and the same style. What the director wants different: ${said ? `\n\n${listOf(said)}\n\n` : `${JSON.stringify(old.change)}. `}Change that, and whatever has to change with it, such as the framing and the angle described above. Leave everything else as it is in that picture.`;
  if (!said?.marks.length) return [{ ...found, words }];
  const marked = await drawMarks(found, said, ctx);
  return [{ ...found, words }, { ...found, path: marked, words: marksWords(already + 2) }];
}

/** What he put with what he said. It shows what he means, and nobody in this film gets their face from it. */
async function broughtByHim(ctx: JobContext, said: Wish | undefined, already: number): Promise<Earlier[]> {
  const isMute = (said?.sentences ?? []).every(({ isHeard }) => isHeard);
  const takes = isMute ? "They said nothing about it, so take the composition and the mood from it: the framing, the camera angle, where things stand in the frame, the light and its colors. Who is here and what they do stays as described above." : "Take from it only what they say of it, such as the place, the light, the framing, a pose or a thing, and match that closely. Leave out the rest.";
  return Promise.all((said?.pictures ?? []).map(async ({ assetId }, index) => {
    if (!(await mayGo(ctx, assetId))) throw new JobError("The picture you put with it may not leave ALM any more.");
    const { sha256, mime } = await toSend(ctx, assetId);
    const words = `Picture ${already + index + 1} that comes with this is one the director put with what they said, to show what they mean. ${takes} Nobody here is the person in that picture: everybody keeps the face, hair and build they have in the other pictures and in the words above. Draw everything in the style of this film, and not the way that picture was made.`;
    return { assetId, path: await ctx.files.download(sha256, mime, ctx.signal), mime, words };
  }));
}

const answer = z.object({ assetIds: z.array(z.string()) });

/**
 * Whether a picture may go out with this drawing. It wasn't there when the drawing was checked, or the director may
 * have blocked it since, so the studio is asked right before. No answer is a no.
 */
export async function mayGo({ http, jobId, lease, signal }: JobContext, assetId: string): Promise<boolean> {
  try {
    const { assetIds } = await http.json(answer, `/api/worker/jobs/${jobId}/pictures`, { method: "POST", json: { lease, assetIds: [assetId] }, signal });
    return assetIds.includes(assetId);
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    // The drawing itself may not go any more, such as for somebody he blocked.
    if (error.status === 422) throw new JobError(error.message, { cause: error });
    if (error.status === 404) return false;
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
export const roomWords = (picture: number, place: string): string => `Picture ${picture} that comes with this is the place, ${place}, before anybody was in it. Take from it what the place is: ${ROOM} Everybody who is in this one is named above, and sits or stands where it says.`;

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
async function earlier(ctx: JobContext, { params, provider, model }: Recipe, already: number, aspect: string, look: readonly CloseUp[]): Promise<Earlier[]> {
  const { setId, empty } = params;
  const before = after.parse(params.after ?? []);
  const found: Earlier[] = [];
  const add = (picture: Omit<Earlier, "words"> | undefined, words: (picture: number) => string) => picture && found.push({ ...picture, words: words(already + found.length + 1) });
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
    const drawing = await arrival(ctx, takeId, shows.length === 0 ? ready : undefined);
    const empty = await drawnIn(ctx, await ready());
    if (empty) add(empty, (picture) => roomWords(picture, place ?? ""));
    if (shows.length > 0 || !empty) add(await drawnIn(ctx, drawing), (picture) => wordsFor(picture, shows, empty ? undefined : place));
  }
  return found;
}

/** The picture of a take once it is there, or nothing when it never will be, or when `instead` has something first. */
async function arrival({ library, projectId, signal, progress }: JobContext, takeId: string, instead?: () => Promise<string | undefined>): Promise<string | undefined> {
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
  return undefined;
}
