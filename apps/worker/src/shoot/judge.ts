import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import * as z from "zod/mini";
import { ffmpeg } from "../../../../engines/tool.ts";
import { lookOf } from "../../../web/src/production/look-of.ts";
import { beatTimes, partOfScene, previsFor } from "../../../web/src/production/follow.ts";
import { roleOf } from "../../../web/src/production/models/models.ts";
import { coveredBeats, peopleIn, takesOf } from "../../../web/src/production/read.ts";
import { keyframeAt } from "../../../web/src/story/keyframes.ts";
import { recordingOn, timesOf } from "../../../web/src/story/read.ts";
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
import { isShareable, type Snapshot } from "../snapshot.ts";
import { describePerson } from "../writers/brief.ts";
import { type Flaw, heardFlaw, linesAsked, measureTake } from "./measure.ts";
import { paidWith, type Yes } from "./on-the-way.ts";

type Take = EntityOf<"take">;
type Shot = EntityOf<"shot">;

const MINUTES = 4;
const AT_ONCE = 3;
/** One sheet, which is what somebody can compare at a glance. */
const FRAMES = 12;
const MOST_PEOPLE = 3;

/** Stills of the shot, and frames of it in 3D. */
const MOST_STILLS = 4;
const MOST_STAGED = 2;
const MOST_WORDS = 160;

/** A flaw in one place of a take that is good otherwise. Without one, `fix` is `none` and the rest is empty. */
const flaw = { fix: z.optional(z.enum(["none", "postfx", "regenerate"])), fixNote: z.optional(z.string()), from: z.optional(z.string()), to: z.optional(z.string()) };
const verdict = z.object({ takes: z.array(z.object({ take: z.number(), isRight: z.boolean(), what: z.string(), until: z.string(), ...flaw })), best: z.number(), why: z.string() });
type Verdict = z.infer<typeof verdict>;
type Critic = NonNullable<DataOf<"take">["critic"]>;

/**
 * Measures every new take on this machine, and has somebody look at it, against the drawing the director approved. It only
 * says what it finds. A fix waits for the director's press, and another take for their yes.
 */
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

type Look = { take: Take; sheet: string; heard: string | undefined; flaws: Flaw[] };

/** Without a critic the newest take plays, as it always did. So nobody who is out of reach holds up the film. What was measured counts all the same. */
async function compare(ctx: JobContext, film: Snapshot, now: Reading, shot: Shot, takes: readonly Take[]): Promise<void> {
  const { folder, signal } = ctx;
  const own = join(folder, shot.id);
  await mkdir(own, { recursive: true });
  const looks = await Promise.all(takes.map((take) => develop(ctx, film, now, shot, take, own)));
  let said: Verdict | undefined;
  try {
    said = await ask(ctx, film, now, shot, looks, own);
  } catch (error) {
    signal.throwIfAborted();
    if (!(error instanceof AgentError)) throw error;
    log("nobody could look at a shot", { shot: shot.id, error: detail(error) });
  }
  const verdicts = said ? merge(film, looks, said) : measuredOnly(looks);
  for (const [take, critic] of verdicts) await ctx.writes.edit(`critic/${take.id}`, take, "Looked at a take", () => ({ critic }));
}

async function ask(ctx: JobContext, film: Snapshot, now: Reading, shot: Shot, looks: readonly Look[], folder: string): Promise<Verdict> {
  const pictures = await picturesFor(ctx, film, now, shot, looks.map(({ take }) => take), folder);
  const legend = [...pictures.map(({ is }) => is), ...looks.map(({ take: { data } }) => `Take ${data.number}, twelve frames of it`)].map((is, index) => `${index + 1}. ${is}`);
  const lines = coveredBeats(now, shot).filter(({ data }) => data.line.trim()).map(({ data }) => `${data.speaker ? `${data.speaker}: ` : ""}${data.line}`);
  const numbers = looks.map(({ take }) => take.data.number);
  return askFor(
    {
      model: MODELS.critic, role: await readRole("critic"), shape: verdict, images: [...pictures.map(({ path }) => path), ...looks.map(({ sheet }) => sheet)],
      prompt: page(
        part("The shot", [now.get("scene", shot.data.sceneId)?.data.action, shot.data.camera, shot.data.prompt].filter((text): text is string => Boolean(text))),
        part("What is said in it", lines.length > 0 ? lines : "Nothing."),
        part("Who is in it", peopleIn(now, shot).map(describePerson)),
        part("The pictures, in order", legend),
        part("What a machine heard", looks.flatMap(({ take: { data }, heard }) => (heard === undefined ? [] : [`Take ${data.number}: ${heard || "nobody speaks"}`]))),
        part("What was measured, and is certain", looks.flatMap(({ take: { data }, flaws }) => flaws.map(({ what }) => `Take ${data.number}: ${what}`))),
      ),
      check: (answer) => (numbers.every((number) => answer.takes.some(({ take }) => take === number)) && numbers.includes(answer.best) ? undefined : `The takes are ${numbers.join(" and ")}. Say something about each, and pick one of them.`),
    },
    { folder, signal: ctx.signal, minutes: MINUTES },
  );
}

/** Nothing here can put this right, so it takes another take. */
const ruined = ({ flaws }: Pick<Look, "flaws">): Flaw | undefined => flaws.find(({ fix }) => fix === "regenerate");
const fixable = ({ flaws }: Pick<Look, "flaws">): Flaw | undefined => flaws.find(({ fix }) => fix === "postfx");
const inFrames = ({ frames }: Flaw): Pick<Critic, "frames"> => (frames && frames[0] < frames[1] ? { frames } : {});

/** What was measured and what somebody saw, for each take. Where the two differ, the measure is right. */
function merge(film: Snapshot, looks: readonly Look[], said: Verdict): [Take, Critic][] {
  const about = ({ take }: Look) => said.takes.find((one) => one.take === take.data.number);
  const picked = looks.find(({ take }) => take.data.number === said.best);
  const sound = looks.filter((look) => !ruined(look));
  // Somebody can like the look of a take that ends too early.
  const best = picked && ruined(picked) ? (sound.find((look) => about(look)?.isRight) ?? sound[0] ?? picked) : picked;
  return looks.map((look) => {
    const { take } = look;
    const seen = about(look);
    const { fps = 24 } = film.get("asset", take.data.assetId)?.data ?? {};
    const last = frameAt(seen?.until ?? "", fps);
    const broken = ruined(look);
    const isWrong = broken !== undefined || seen?.isRight === false;
    const why = broken?.what ?? (look === best && look === picked && !isWrong ? said.why : (seen?.what ?? ""));
    return [take, {
      why: why.trim(),
      ...(best && look !== best && { betterTakeId: best.take.id }),
      ...(last !== undefined && { untilMs: Math.round(((last + 1) * 1000) / fps) }),
      ...(isWrong && { isWrong: true }),
      ...fixFor(look, seen, fps),
    }];
  });
}

function fixFor(look: Look, seen: Verdict["takes"][number] | undefined, fps: number): Pick<Critic, "fix" | "fixNote" | "frames"> {
  const broken = ruined(look);
  if (broken) return { fix: "regenerate", ...inFrames(broken) };
  const measured = fixable(look);
  const note = seen?.fixNote?.trim().slice(0, MOST_WORDS) ?? "";
  const [from, to] = [frameAt(seen?.from ?? "", fps), frameAt(seen?.to ?? "", fps)];
  const frames = from !== undefined && to !== undefined && from <= to ? { frames: [from, to + 1] as [number, number] } : {};
  const isLocal = seen?.fix === "postfx" && note !== "";
  // It can't be used as it is. Only somebody who saw that it is one spot of it can say that it needn't be made again.
  if (seen?.isRight === false) return isLocal ? { fix: "postfx", fixNote: note, ...frames } : { fix: "regenerate", ...(note && { fixNote: note, ...frames }) };
  if (measured) return { fix: "postfx", fixNote: measured.what, ...inFrames(measured) };
  return isLocal ? { fix: "postfx", fixNote: note, ...frames } : {};
}

/** Nobody looked. A take with nothing to measure in it stays as it is, and may still be looked at another time. */
function measuredOnly(looks: readonly Look[]): [Take, Critic][] {
  const sound = looks.findLast((look) => !ruined(look));
  return looks.flatMap((look): [Take, Critic][] => {
    const broken = ruined(look);
    const found = broken ?? fixable(look);
    if (!found) return [];
    return [[look.take, { why: found.what, ...(broken && sound && { betterTakeId: sound.take.id }), ...(broken && { isWrong: true }), fix: found.fix, ...(!broken && { fixNote: found.what }), ...inFrames(found) }]];
  });
}

/** Twelve frames of a take, what is said in it, and all that can be measured. */
async function develop(ctx: JobContext, film: Snapshot, now: Reading, shot: Shot, take: Take, folder: string): Promise<Look> {
  const { files, listener, signal } = ctx;
  const { id, data } = take;
  const asset = film.get("asset", data.assetId)?.data;
  const { frames = 1, fps = 24 } = asset ?? {};
  const [video, original] = await Promise.all([files.download(asset?.derived.proxy ?? "", "video/mp4", signal), files.download(asset?.sha256 ?? "", asset?.mime ?? "", signal)]);
  const own = join(folder, id);
  await mkdir(own, { recursive: true });
  const count = Math.min(FRAMES, frames);
  const wanted = Array.from({ length: count }, (_, index) => Math.round((index * (frames - 1)) / Math.max(1, count - 1)));
  const heard = asset?.derived.sound ? hearTake({ listener, signal }, id, video) : undefined;
  const [sheets, words, measured] = await Promise.all([
    makeSheets({ video, frames: wanted, fps, folder: own, signal }), heard,
    measureTake({ original, proxy: video, frames, fps, seconds: secondsAsked(film, shot, take), filmFps: film.project.data.fps, staging: await stagingFor(ctx, film, now, shot), signal }),
  ]);
  if (!sheets[0]) throw new Error("A take has no frames.");
  const hasRecording = coveredBeats(now, shot).some((beat) => recordingOn(now, beat) !== undefined);
  const spoken = words === undefined ? undefined : heardFlaw(linesAsked(data.recipe, hasRecording), words);
  return { take, sheet: sheets[0], heard: words, flaws: [...measured, ...(spoken ? [spoken] : [])] };
}

/** How long it was asked to be. A model that can't make one as long as its shot was chosen all the same. */
function secondsAsked(film: Snapshot, shot: Shot, { data: { recipe } }: Take): number {
  const asked = Number(recipe.params.duration);
  const needed = shot.data.frames / film.project.data.fps;
  return Number.isFinite(asked) && asked > 0 ? Math.min(asked, needed) : needed;
}

/** The shot in 3D that a take should follow, while that is still the same shot. */
async function stagingFor({ files, signal }: JobContext, film: Snapshot, now: Reading, shot: Shot) {
  const spec = now.get("scene", shot.data.sceneId)?.data.previs?.spec;
  const clip = film.get("asset", previsFor(now, shot))?.data;
  return spec && clip ? { video: await files.download(clip.sha256, clip.mime, signal), part: partOfScene(now, shot), spec } : undefined;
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

/** The drawing the takes started from, how the shot should look later on, where everything is in 3D, and what the people in it look like. */
async function picturesFor({ files, signal }: JobContext, film: Snapshot, now: Reading, shot: Shot, takes: readonly Take[], folder: string): Promise<Shown[]> {
  const { recipe } = takes.at(-1)?.data ?? {};
  const roles = (recipe?.params.roles ?? {}) as Record<string, string>;
  const people = peopleIn(now, shot).slice(0, MOST_PEOPLE).map((one) => ({ is: `What ${one.data.name} looks like`, id: lookOf(now, one, shot.projectId) }));
  const faces = new Set(people.map(({ id }) => id));
  // A model that follows a clip gets the drawing as one of its pictures. Those of the people are among them too.
  const drawn = (recipe?.referenceAssetIds ?? []).filter((id) => roleOf(roles[id]) === "start_image" || (roleOf(roles[id]) === "image_references" && !faces.has(id) && isStill(film, id)));
  const drawings = drawn.slice(0, MOST_STILLS).map((id, index) => ({ is: index === 0 ? "The drawing the director approved" : `Drawing ${index + 1} of this shot, which shows it later on`, id }));
  const mayGo = ({ id }: { id: string | undefined }): boolean => film.mayShow(film.get("asset", id));
  const staged = stagedFrames(film, now, shot).map(({ id, seconds }) => ({ is: `The rough 3D staging of this shot at ${seconds.toFixed(1)} s. It is right about where things are, and says nothing about how they look`, id }));
  const found = [...drawings.filter(mayGo), ...staged, ...people.filter(mayGo)].map(async ({ is, id }, index): Promise<Shown[]> => {
    const asset = film.get("asset", id);
    if (!asset?.data.derived.proxy) return [];
    const path = join(folder, `picture-${index}.jpg`);
    await ffmpeg(["-i", await files.download(asset.data.derived.proxy, "image/webp", signal), "-vf", "scale='min(1024,iw)':-2", "-frames:v", "1", "-q:v", "4", path], { signal });
    return [{ is, path }];
  });
  return (await Promise.all(found)).flat();
}

/** Whether a picture is one that a scene of this film shows, and not somebody's face or a place. */
const isStill = (film: Snapshot, id: string): boolean => film.list("take").some(({ data }) => data.assetId === id) || film.list("beat").some(({ data }) => data.frameAssetId === id) || film.list("scene").some(({ data }) => data.frameAssetId === id);

/** The frames in 3D that were kept for the lines of a shot. One with something in it that may not be shown stays here. */
function stagedFrames(film: Snapshot, now: Reading, shot: Shot): { id: string; seconds: number }[] {
  const scene = now.get("scene", shot.data.sceneId);
  if (!scene || !previsFor(now, shot)) return [];
  const { scenes, beats } = timesOf(now, shot.projectId ?? "");
  const start = scenes.get(scene.id)?.at ?? 0;
  const found = [...beatTimes(now, shot)].flatMap(([id, { from }]) => {
    const keyframe = keyframeAt(now, scene, (beats.get(id)?.at ?? start) - start);
    const asset = film.get("asset", keyframe?.assetId);
    const mayGo = asset && isShareable(asset.data) && !asset.data.photoOfPerson && (asset.data.madeFrom ?? []).every((each) => film.mayShow(film.get("asset", each)));
    return mayGo && keyframe ? [{ id: asset.id, seconds: Math.max(0, from) }] : [];
  });
  return found.filter(({ id }, index) => found.findIndex((one) => one.id === id) === index).slice(0, MOST_STAGED);
}
