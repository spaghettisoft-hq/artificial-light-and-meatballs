import { mkdtemp } from "node:fs/promises";
import { join } from "node:path";
import { listOf, type Wish } from "../../../web/src/cards/note.ts";
import { AgentError } from "../agents/types.ts";
import { Refused } from "../http.ts";
import { type JobContext, JobError } from "../job.ts";
import type { Made } from "../providers/provider.ts";
import { MINUTES } from "../jobs/empty-set.ts";
import { store } from "../jobs/generate.ts";
import { drawMarks, marksWords } from "../jobs/marks.ts";
import { toSend } from "../jobs/order.ts";
import { type Drawer, haveItDrawn, madeBy } from "./drawer.ts";
import { assetIds as answer, atHome, type Person } from "./person.ts";
import { inSpareTime, inTurn, LATER } from "./turns.ts";

/** A picture that goes along, and what it is there for. It learns its number when it is known which ones may go. */
export type Along = {
  assetId: string;
  words: (picture: number) => string;
  /** Without it there is no point in drawing. */
  isNeeded?: boolean;
  marks?: Wish;
};

type Wanted = Drawer & {
  person: Person;
  /** What to call the file. */
  title: string;
  prompt: string;
  along: readonly Along[];
  aspect: string;
  rank: number;
  /** What counts more than anything the pictures say, so it comes after them. */
  last?: string;
  /** There are words in it, such as on a card. */
  hasText?: boolean;
  /** Asked when its turn has come. He may have decided meanwhile, and then nobody needs it. */
  isWanted?: () => Promise<boolean>;
  /** Its turn has come. */
  onStart?: () => void;
  /** It is over, or it made room for somebody and comes again. */
  onStop?: () => void;
};

/** Nobody needs this drawing any more, so it wasn't made. */
export class NotWanted extends Error {}

/** A finished drawing on this Mac, with what it was made from. */
export type Drawn = { made: Made; by: string; prompt: string; from: string[]; aspect: string };

/** One free drawing of somebody. It answers with the file, which belongs where they do. */
export async function drawPerson(ctx: JobContext, wanted: Wanted): Promise<string> {
  return keep(ctx, wanted.person, wanted.title, await drawOnly(ctx, wanted));
}

/** Keeps a drawing, or a piece that was cut from one. */
export const keep = (ctx: JobContext, person: Person, title: string, { made, by, prompt, from, aspect }: Drawn): Promise<string> =>
  store(atHome(ctx, person), { name: by }, made, { title, recipe: { ...madeBy(by), prompt, params: { aspect_ratio: aspect }, referenceAssetIds: from } }, from);

/** Draws without keeping it yet. What goes out is settled when its turn has come, each time, because that can be long after it was asked for. */
export function drawOnly(ctx: JobContext, wanted: Omit<Wanted, "person" | "title">): Promise<Drawn> {
  const { rank, most, isWanted, onStart, onStop } = wanted;
  const draw = async (until: AbortSignal): Promise<Drawn> => {
    if (isWanted && !(await isWanted())) throw new NotWanted();
    onStart?.();
    return drawNow(ctx, wanted, until).finally(() => onStop?.());
  };
  return rank >= LATER ? inSpareTime(ctx, most, draw) : inTurn(ctx, { rank, most }, () => draw(ctx.signal));
}

async function drawNow(ctx: JobContext, { by: chosen, prompt, along, last = "", aspect, hasText = false }: Omit<Wanted, "person" | "title">, until: AbortSignal): Promise<Drawn> {
  const prepare = async () => {
    const going = await mayGo(ctx, along);
    const images: string[] = [];
    const words: string[] = [];
    for (const one of going) {
      const { sha256, mime } = await toSend(ctx, one.assetId);
      const path = await ctx.files.download(sha256, mime, ctx.signal);
      images.push(path);
      words.push(one.words(images.length));
      if (!one.marks?.marks.length) continue;
      images.push(await drawMarks({ path, mime }, one.marks, { ...ctx, folder: await ownFolder(ctx) }));
      words.push(marksWords(images.length));
    }
    const whole = [prompt, ...words, last, `The picture is ${aspect}.${hasText ? "" : " No text, no lines, no frames and no labels in it."}`].filter(Boolean).join("\n\n");
    return { prompt: whole, images, aspect, from: [...new Set(going.map(({ assetId }) => assetId))] };
  };
  const first = await prepare();
  const folder = await ownFolder(ctx);
  const signal = AbortSignal.any([until, AbortSignal.timeout(MINUTES * 60_000)]);
  // It may have been told to make room while it got ready.
  signal.throwIfAborted();
  const { by, prompt: usedPrompt, from, ...made } = await haveItDrawn(ctx, { by: chosen, prompt: first.prompt, images: first.images, aspect }, { folder, signal, onSwitch: prepare }).catch((error: unknown) => {
    ctx.signal.throwIfAborted();
    if (signal.aborted) throw new JobError(`The drawing took longer than ${MINUTES} minutes, so it was stopped.`, { cause: error });
    throw error instanceof AgentError ? new JobError(error.message, { cause: error }) : error;
  });
  return { made, by, prompt: usedPrompt, from: from ?? first.from, aspect };
}

/** Several are drawn at once, and each leaves a file of the same name. */
const ownFolder = ({ folder }: JobContext): Promise<string> => mkdtemp(join(folder, "drawing-"));

/** Which of these the studio lets out, and whether they may be drawn at all, also when nothing goes along. It is asked right before, because the director may have blocked one a moment ago. */
async function mayGo({ http, jobId, lease, signal }: JobContext, along: readonly Along[]): Promise<Along[]> {
  const wanted = [...new Set(along.map(({ assetId }) => assetId))];
  const { assetIds } = await http.json(answer, `/api/worker/jobs/${jobId}/pictures`, { method: "POST", json: { lease, assetIds: wanted }, signal }).catch((error: unknown) => {
    // They may not be drawn any more, such as somebody he blocked.
    if (error instanceof Refused && error.status === 422) throw new JobError(error.message, { cause: error });
    throw error;
  });
  if (along.some(({ assetId, isNeeded }) => isNeeded && !assetIds.includes(assetId))) throw new JobError("The picture this has to match may not leave ALM any more.");
  return along.filter(({ assetId }) => assetIds.includes(assetId));
}

/** The picture he wants another one of, clean and with his marks. */
export const again = (assetId: string, note: Wish | undefined, change: string): Along => {
  const said = [note && listOf(note), change].filter(Boolean).join("\n") || "Another one like it.";
  return {
    assetId,
    isNeeded: true,
    ...(note && { marks: note }),
    words: (picture) => `Picture ${picture} is this same picture as it was drawn before. Keep it: the same person, the same clothes, the same light and the same way it is made. What the director wants different:\n\n${said}\n\nChange that, and whatever has to change with it. Leave everything else as it is there.`,
  };
};
