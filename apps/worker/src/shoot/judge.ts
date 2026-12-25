import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import * as z from "zod/mini";
import { ffmpeg } from "../../../../engines/tool.ts";
import { lookOf } from "../../../web/src/production/look-of.ts";
import { coveredBeats, peopleIn, takesOf } from "../../../web/src/production/read.ts";
import type { DataOf, EntityOf } from "../../../web/src/protocol/index.ts";
import { askFor } from "../agents/ask.ts";
import { MODELS } from "../agents/models.ts";
import { page, part, readRole } from "../agents/prompts.ts";
import { AgentError } from "../agents/types.ts";
import type { JobContext } from "../job.ts";
import { detail, log } from "../log.ts";
import { makeSheets } from "../panel/frames.ts";
import { frameAt } from "../panel/words.ts";
import { Reading } from "../reading.ts";
import type { Snapshot } from "../snapshot.ts";
import { describePerson } from "../writers/brief.ts";
import { paidWith, type Yes } from "./on-the-way.ts";

type Take = EntityOf<"take">;
type Shot = EntityOf<"shot">;

const MINUTES = 4;
const AT_ONCE = 3;
/** One sheet, which is what somebody can compare at a glance. */
const FRAMES = 12;
const MOST_PEOPLE = 3;

const verdict = z.object({ takes: z.array(z.object({ take: z.number(), isRight: z.boolean(), what: z.string(), until: z.string() })), best: z.number(), why: z.string() });

/** Has somebody look at every shot that got a new take, against the drawing the director approved. */
export async function judge(ctx: JobContext, film: Snapshot, yes: Yes): Promise<void> {
  const now = new Reading(film.all);
  const shots = [...new Set(paidWith(now, yes).map(({ data }) => String(data.input.shotId)))].flatMap((id) => now.get("shot", id) ?? []);
  const waiting = shots.map((shot) => ({ shot, takes: clipsOf(film, now, shot) })).filter(({ takes }) => takes.some(({ data }) => !data.critic));
  let done = 0;
  const queue = waiting.values();
  const look = async (): Promise<void> => {
    for (const { shot, takes } of queue) {
      ctx.progress(done / waiting.length, "Looking at the takes");
      await compare(ctx, film, now, shot, takes);
      done++;
    }
  };
  // All of them have to be back before the job's folder goes away.
  const ends = await Promise.allSettled(Array.from({ length: AT_ONCE }, look));
  const broken = ends.find((one) => one.status === "rejected");
  if (broken) throw broken.reason;
}

/** The takes that can be in the film. One he turned down is out of the question. */
function clipsOf(film: Snapshot, now: Reading, shot: Shot): Take[] {
  return takesOf(now, shot).filter(({ data }) => {
    const asset = film.get("asset", data.assetId);
    return (data.status === "ready" || data.status === "picked") && asset?.data.media === "video" && asset.data.derived.proxy !== undefined && film.mayShow(asset);
  });
}

/** Without a critic the newest take plays, as it always did. So nobody who is out of reach holds up the film. */
async function compare(ctx: JobContext, film: Snapshot, now: Reading, shot: Shot, takes: readonly Take[]): Promise<void> {
  const { folder, signal, writes } = ctx;
  const own = join(folder, shot.id);
  await mkdir(own, { recursive: true });
  try {
    const seen = await Promise.all(takes.map((take) => develop(ctx, film, take, own)));
    const pictures = await picturesFor(ctx, film, now, shot, takes, own);
    const legend = [...pictures.map(({ is }) => is), ...takes.map(({ data }) => `Take ${data.number}, twelve frames of it`)].map((is, index) => `${index + 1}. ${is}`);
    const lines = coveredBeats(now, shot).filter(({ data }) => data.line.trim()).map(({ data }) => `${data.speaker ? `${data.speaker}: ` : ""}${data.line}`);
    const numbers = takes.map(({ data }) => data.number);
    const said = await askFor(
      {
        model: MODELS.critic, role: await readRole("critic"), shape: verdict, images: [...pictures.map(({ path }) => path), ...seen.map(({ sheet }) => sheet)],
        prompt: page(
          part("The shot", [now.get("scene", shot.data.sceneId)?.data.action, shot.data.camera, shot.data.prompt].filter((text): text is string => Boolean(text))),
          part("What is said in it", lines.length > 0 ? lines : "Nothing."),
          part("Who is in it", peopleIn(now, shot).map(describePerson)),
          part("The pictures, in order", legend),
          part("What a machine heard", takes.flatMap(({ data }, index) => (seen[index]?.heard === undefined ? [] : [`Take ${data.number}: ${seen[index]?.heard || "nobody speaks"}`]))),
        ),
        check: (answer) => (numbers.every((number) => answer.takes.some(({ take }) => take === number)) && numbers.includes(answer.best) ? undefined : `The takes are ${numbers.join(" and ")}. Say something about each, and pick one of them.`),
      },
      { folder: own, signal, minutes: MINUTES },
    );
    const best = takes.find(({ data }) => data.number === said.best);
    for (const take of takes) {
      const about = said.takes.find(({ take: number }) => number === take.data.number);
      const { fps = 24 } = film.get("asset", take.data.assetId)?.data ?? {};
      const last = frameAt(about?.until ?? "", fps);
      const critic: NonNullable<DataOf<"take">["critic"]> = {
        why: (take === best && about?.isRight !== false ? said.why : (about?.what ?? "")).trim(),
        ...(best && take !== best && { betterTakeId: best.id }),
        ...(last !== undefined && { untilMs: Math.round(((last + 1) * 1000) / fps) }),
        ...(about?.isRight === false && { isWrong: true }),
      };
      await writes.edit(`critic/${take.id}`, take, "Looked at a take", () => ({ critic }));
    }
  } catch (error) {
    signal.throwIfAborted();
    if (!(error instanceof AgentError)) throw error;
    log("nobody could look at a shot", { shot: shot.id, error: detail(error) });
  }
}

/** Twelve frames of a take, and what is said in it. */
async function develop({ files, listener, signal }: JobContext, film: Snapshot, { id, data }: Take, folder: string): Promise<{ sheet: string; heard: string | undefined }> {
  const asset = film.get("asset", data.assetId)?.data;
  const { frames = 1, fps = 24 } = asset ?? {};
  const video = await files.download(asset?.derived.proxy ?? "", "video/mp4", signal);
  const own = join(folder, id);
  await mkdir(own, { recursive: true });
  const count = Math.min(FRAMES, frames);
  const wanted = Array.from({ length: count }, (_, index) => Math.round((index * (frames - 1)) / Math.max(1, count - 1)));
  const heard = asset?.derived.sound ? hearTake({ listener, signal }, id, video) : undefined;
  const [sheets, words] = await Promise.all([makeSheets({ video, frames: wanted, fps, folder: own, signal }), heard]);
  if (!sheets[0]) throw new Error("A take has no frames.");
  return { sheet: sheets[0], heard: words };
}

/** What is said in a clip. Nothing is known when this computer can't listen, because dictation is turned off or not installed. */
export async function hearTake({ listener, signal }: Pick<JobContext, "listener" | "signal">, take: string, video: string): Promise<string | undefined> {
  try {
    // First of all, so that nobody takes the sound out of a clip for nothing.
    if ((await listener.status()).state !== "ready") return undefined;
    const sound = await ffmpeg(["-i", video, "-vn", "-ac", "1", "-ar", "16000", "-f", "s16le", "-"], { signal });
    return (await listener.hear(sound, signal)).trim();
  } catch (error) {
    signal.throwIfAborted();
    log("this computer could not listen to a take", { take, error: detail(error) });
    return undefined;
  }
}

type Shown = { is: string; path: string };

/** The drawing the takes started from, and what the people in them look like. */
async function picturesFor({ files, signal }: JobContext, film: Snapshot, now: Reading, shot: Shot, takes: readonly Take[], folder: string): Promise<Shown[]> {
  const { recipe } = takes.at(-1)?.data ?? {};
  const roles = (recipe?.params.roles ?? {}) as Record<string, string>;
  const drawing = recipe?.referenceAssetIds.find((id) => roles[id] === "start_image");
  const people = peopleIn(now, shot).slice(0, MOST_PEOPLE).map((one) => ({ is: `What ${one.data.name} looks like`, id: lookOf(now, one, shot.projectId) }));
  const wanted = [{ is: "The drawing the director approved", id: drawing }, ...people];
  const found = wanted.map(async ({ is, id }, index): Promise<Shown[]> => {
    const asset = film.get("asset", id);
    if (!film.mayShow(asset) || !asset.data.derived.proxy) return [];
    const path = join(folder, `picture-${index}.jpg`);
    await ffmpeg(["-i", await files.download(asset.data.derived.proxy, "image/webp", signal), "-vf", "scale='min(1024,iw)':-2", "-frames:v", "1", "-q:v", "4", path], { signal });
    return [{ is, path }];
  });
  return (await Promise.all(found)).flat();
}
