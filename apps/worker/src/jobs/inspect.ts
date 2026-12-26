import { type DataOf, engineInputs, type InspectFinding, type InspectFix, inspectResult, type InspectResult, MOST_FINDINGS } from "../../../web/src/protocol/index.ts";
import { sceneMark } from "../../../web/src/production/scene-mark.ts";
import { scenesOf } from "../../../web/src/story/read.ts";
import { againFix, checkScene, framesOf, type Still, stillName, stillsOf } from "../inspect/film.ts";
import { measure, type Measured, type Side } from "../inspect/pixels.ts";
import { type Look, lookAt, lookWith } from "../inspect/vision.ts";
import { Away } from "../http.ts";
import { defineJob, type JobContext, JobError } from "../job.ts";
import { detail, log } from "../log.ts";
import { Reading } from "../reading.ts";
import { Snapshot } from "../snapshot.ts";

type Aspect = DataOf<"project">["aspect"];
const SHAPES: Record<Aspect, number> = { "16:9": 16 / 9, "9:16": 9 / 16, "1:1": 1, "4:5": 4 / 5 };
/** How far a picture may be from the shape of the film until the crop shows. */
const CLOSE = 0.03;
/** The shorter side, in pixels. A take that starts from less is soft. */
const SMALLEST = 540;
const AT_ONCE = 4;

/** A picture to measure, what to call it, and what to press when something is wrong with it. */
type Subject = { id: string; name: string; assetId: string; about: Pick<InspectFinding, "sceneId" | "beatId" | "assetId">; fix?: InspectFix };

/**
 * Looks at stills before anybody pays to shoot them. All of it is done on this machine and costs nothing. It only says what
 * it finds: nothing here changes a scene, a still or a take, and every fix waits for the director's press.
 */
export const inspect = defineJob({
  type: "inspect",
  // It goes through every still of a film, and may have a model of this machine to itself.
  slots: 1,
  input: engineInputs.inspect,
  result: inspectResult,
  async run(ctx, { assetIds = [], sceneIds = [], question, provider }) {
    ctx.progress(0, "Checking the stills");
    const film = ctx.projectId === null ? undefined : await Snapshot.read(ctx.http, ctx.projectId, ctx.signal);
    if (!film && sceneIds.length > 0) throw new JobError("A scene is in a project, so say which.");
    const now = new Reading(film?.all ?? []);
    const wanted = new Set(sceneIds);
    // In the order of the film, whatever order they were asked for in.
    const scenes = ctx.projectId === null ? [] : scenesOf(now, ctx.projectId).filter(({ id }) => wanted.has(id));
    if (sceneIds.length > 0 && scenes.length === 0) throw new JobError(sceneIds.length === 1 ? "That scene isn't in ALM any more." : "Those scenes aren't in ALM any more.");
    const pictures = await Promise.all(assetIds.map((id) => pictureOf(ctx, id)));

    const known = scenes.map((scene) => ({ found: checkScene(now, scene), stills: stillsOf(now, scene), frames: framesOf(now, scene) }));
    const stills = known.flatMap((one) => one.stills);
    const again = (still: Still): InspectFix => againFix(now, still.shot, (number) => (number > 1 ? `Re-chain Still ${number}` : "Draw Still 1 again"));
    // A picture that the director brought has no button, because a drawing would only take its place.
    const subjects: Subject[] = [...known.flatMap((one) => [...one.stills.map((still) => subjectOf(still, again(still))), ...one.frames]), ...pictures];
    const measured = await measureAll(ctx, subjects, film?.project.data.aspect, provider === undefined ? 0.95 : 0.3);

    const unread = new Set(measured.flatMap(({ code, assetId }) => (code === "unreadable" && assetId ? [assetId] : [])));
    const old = new Set(known.flatMap(({ found }) => found.flatMap(({ code, assetId }) => ((code === "staleStill" || code === "looseStill") && assetId ? [assetId] : []))));
    // One that is drawn again anyway isn't worth a look, and neither is one with nothing to hold it against.
    const compared = stills.filter(({ assetId, stagingId, masterId }) => !old.has(assetId) && !unread.has(assetId) && (question !== undefined || stagingId !== undefined || masterId !== undefined));
    const looks = [...compared.map((still) => lookAt(now, still, stillName(still), again(still))), ...pictures.filter(({ assetId }) => !unread.has(assetId)).map(alone)];
    const seen = provider === undefined ? undefined : await lookWith(ctx, looks, { provider, question, folder: ctx.folder, progress: (fraction) => ctx.progress(0.3 + 0.65 * fraction, "Looking at the stills") });

    const all = [...known.flatMap(({ found }) => found), ...measured, ...(seen?.findings ?? [])];
    const place = new Map(scenes.map(({ id }, index) => [id, index]));
    const at = ({ sceneId }: InspectFinding): number => (sceneId === undefined ? scenes.length : (place.get(sceneId) ?? scenes.length));
    const result: InspectResult = {
      findings: atMost(all.sort((a, b) => at(a) - at(b)), MOST_FINDINGS),
      ...(scenes.length > 0 && { marks: Object.fromEntries(scenes.map((scene) => [scene.id, sceneMark(now, scene)])) }),
      ...(seen?.lookedBy !== undefined && { lookedBy: seen.lookedBy }),
    };
    return result;
  },
});

const RANK = { error: 0, warn: 1, info: 2 } as const satisfies Record<InspectFinding["severity"], number>;

/** The worst of them, still in their order, when there are more than an answer can hold. */
export function atMost(all: readonly InspectFinding[], most: number): InspectFinding[] {
  if (all.length <= most) return [...all];
  const kept = new Set(all.toSorted((a, b) => RANK[a.severity] - RANK[b.severity]).slice(0, most));
  return all.filter((one) => kept.has(one));
}

const subjectOf = ({ scene, shot, assetId, number }: Still, fix: InspectFix): Subject => ({
  id: shot.id, name: stillName({ scene, number }), assetId, fix, about: { sceneId: scene.id, ...(shot.data.beatIds[0] !== undefined && { beatId: shot.data.beatIds[0] }), assetId },
});

async function pictureOf({ library, signal }: JobContext, assetId: string): Promise<Subject> {
  const asset = (await library.find("asset", assetId, null, signal))?.data;
  // The others are still worth a look, so this one is only said to be gone.
  if (!asset) return { id: assetId, name: "a picture", assetId, about: { assetId } };
  if (asset.media !== "image") throw new JobError(`${asset.name} isn't a picture, so it can't be checked.`);
  return { id: assetId, name: `“${asset.name}”`, assetId, about: { assetId } };
}

const alone = ({ id, name, assetId, about }: Subject): Look => ({ id, name, about, words: "", pictures: [{ is: "The picture to check, by itself", assetId }] });

/** Measures all of them, a few at a time, and says what is wrong in the order they came. */
async function measureAll(ctx: JobContext, subjects: readonly Subject[], aspect: Aspect | undefined, share: number): Promise<InspectFinding[]> {
  const found: InspectFinding[][] = subjects.map(() => []);
  const queue = subjects.entries();
  let done = 0;
  const work = async (): Promise<void> => {
    for (const [index, subject] of queue) {
      found[index] = await measureOne(ctx, subject, aspect);
      ctx.progress((share * ++done) / subjects.length, "Checking the stills");
    }
  };
  const ends = await Promise.allSettled(Array.from({ length: AT_ONCE }, work));
  const broken = ends.find((one) => one.status === "rejected");
  if (broken) throw broken.reason;
  return found.flat();
}

async function measureOne(ctx: JobContext, subject: Subject, aspect: Aspect | undefined): Promise<InspectFinding[]> {
  const { id, name, about, fix } = subject;
  const finding = (code: "blackBorders" | "blackPicture" | "wrongShape" | "tooSmall" | "unreadable", severity: InspectFinding["severity"], message: string): InspectFinding => ({ id: `${code}/${id}`, code, severity, message, ...about, ...(fix && { fix }) });
  const asset = (await ctx.library.find("asset", subject.assetId, null, ctx.signal))?.data;
  if (!asset) return [finding("unreadable", "error", `The file of ${name} isn’t in ALM any more.`)];
  let measured: Measured;
  try {
    // The file itself, because the small copy says nothing about how large it is. It never leaves this machine.
    measured = await measure(await ctx.files.download(asset.sha256, asset.mime, ctx.signal), ctx.signal);
  } catch (error) {
    ctx.signal.throwIfAborted();
    // The studio is gone, and not this file. Then nothing here says anything about any of them.
    if (error instanceof Away) throw error;
    log("a still can't be measured", { job: ctx.jobId, asset: subject.assetId, error: detail(error) });
    return [finding("unreadable", "error", `The file of ${name} can’t be opened.`)];
  }
  const { width, height, bars, isBlack } = measured;
  const size = `${width} × ${height}`;
  const isOther = aspect !== undefined && Math.abs(width / height / SHAPES[aspect] - 1) > CLOSE;
  return [
    ...(isBlack ? [finding("blackPicture", "error", `${name} is black all over.`)] : []),
    ...(bars.length > 0 ? [finding("blackBorders", "error", `${name} has ${barsAre(bars)}, and they would be in the film.`)] : []),
    ...(isOther ? [finding("wrongShape", "warn", `${name} is ${size}, and the film is ${aspect}, so part of it is cropped away.`)] : []),
    ...(Math.min(width, height) < SMALLEST ? [finding("tooSmall", "warn", `${name} is only ${size} pixels, so a take that starts from it is soft.`)] : []),
  ];
}

function barsAre(sides: readonly Side[]): string {
  const where = sides.map((side) => (side === "top" || side === "bottom" ? `the ${side}` : `the ${side} side`));
  return sides.length === 1 ? `a black bar at ${where[0]}` : `black bars at ${where.slice(0, -1).join(", ")} and ${where.at(-1)}`;
}
