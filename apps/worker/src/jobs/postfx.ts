import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fxStackHash } from "../../../../engines/postfx/hash.ts";
import { type FxMade, FxTrouble, renderFx } from "../../../../engines/postfx/runner.ts";
import { type DataOf, type EngineInputs, engineInputs, type Entity, type EntityOf, fxFiles, fxTag, type JobResults, postFxResult } from "../../../web/src/protocol/index.ts";
import { defineJob, type JobContext, JobError } from "../job.ts";
import { log } from "../log.ts";
import { fetchAsset } from "./production.ts";

type AssetData = DataOf<"asset">;
type Input = EngineInputs["postfx"];
type Result = JobResults["postfx"];
type Take = EntityOf<"take">;
/** What is true of anything that has these files in it. */
type Facts = Pick<AssetData, "workspace" | "rights" | "silentOnly"> & { hasPhoto: boolean };
type Target = { shot: EntityOf<"shot">; from: Take | undefined };

/** What FFmpeg reads as it is. Anything else goes through its web copy. */
const OPENS = /^image\/(png|jpeg|webp)$/;
const STRICTEST = ["blocked", "unknown", "temp", "cleared"] as const;
/** On every file that effects were put on, before the tag that says which. */
const TAG = "post-fx";
/** The name of the one step that a job takes in the film. */
const STEP = "take";

/** Puts effects on a clip or a picture on this computer, for nothing. Whatever it is about stays as it is. What comes out is a new file, and a new take. */
export const postfx = defineJob({
  type: "postfx",
  // Each has the graphics card to itself.
  slots: 1,
  input: engineInputs.postfx,
  result: postFxResult,
  async run(ctx, input) {
    const { stack, range, preview = "normal" } = input;
    ctx.progress(0, "Getting the clip");
    const ids = fxFiles(stack.nodes);
    const hash = fxStackHash(stack, range);
    // A worker that died after it had made the take, and before it said so, has done all there is to do. Whatever became of the cut or the
    // shot since is no reason to say otherwise.
    const done = ctx.attempt > 1 ? await madeBefore(ctx, hash) : undefined;
    if (done) return done;
    const target = await targetOf(ctx, input, ids[0]);
    const before = await factsOf(ctx, ids);
    const files = new Map(await Promise.all(ids.map(async (id) => [id, await fetchAsset(ctx, before, id, OPENS)] as const)));
    const folder = join(ctx.folder, "fx");
    await mkdir(folder);
    const made = await renderFx({ stack, range, preview, files, isSilent: before.facts.silentOnly }, { folder, signal: ctx.signal, progress: ctx.progress, cache: ctx.sections }).catch((error: unknown) => {
      if (error instanceof FxTrouble) throw new JobError(error.message, { cause: error });
      throw error;
    });
    if (made.type === "lost") {
      log("a logo was lost", { job: ctx.jobId, frames: made.frames.length });
      return { fxStackHash: hash, lowConfidenceFrames: made.frames };
    }
    if (made.drawer.why) log("effects were drawn without the graphics card", { job: ctx.jobId, why: made.drawer.why });
    ctx.progress(0.98, "Saving");
    // He may have said something about a file while this was drawn, and what he said last counts.
    const { facts } = await factsOf(ctx, ids);
    if (facts.silentOnly && !before.facts.silentOnly) throw new JobError("A clip in this was made silent just now. Put the effects on once more, and the new one is silent too.");
    const assetId = await store(ctx, made, { ids, facts, base: before.assets.get(ids[0] ?? ""), isReview: preview !== "normal" });
    const result: Result = { assetId, fxStackHash: hash, ...(made.usedCpuFallback && { usedCpuFallback: true }) };
    if (preview !== "normal") return { ...result, previewAssetId: assetId };
    const newTakeId = target && (await addTake(ctx, input, target, result));
    return { ...result, ...(newTakeId && { newTakeId }) };
  },
});

/** The shot that gets a new take, and the take that was put right. Nothing when it is only about a file. */
async function targetOf(ctx: JobContext, { takeId, shotId, cutId, sectionId }: Input, baseId: string | undefined): Promise<Target | undefined> {
  const { library, projectId, signal } = ctx;
  if (cutId !== undefined) {
    const cut = await library.find("cut", cutId, projectId, signal);
    const section = cut?.data.sections.find(({ id }) => id === sectionId);
    if (!section) throw new JobError("That clip isn't in the cut any more. Open it again, and put the effects on what is there now.");
    if (section.type === "card" || section.assetId !== baseId) throw new JobError("The cut shows another clip there by now. Open it again, and put the effects on that one.");
  }
  if (takeId === undefined && shotId === undefined) return undefined;
  const from = takeId === undefined ? undefined : await library.find("take", takeId, projectId, signal);
  if (takeId !== undefined && !from) throw new JobError("That take isn't in this film any more.");
  if (from && from.data.assetId !== baseId) throw new JobError("These effects are for another file than the one of that take.");
  if (from && shotId !== undefined && from.data.shotId !== shotId) throw new JobError("That take is of another shot.");
  const shot = await library.find("shot", from?.data.shotId ?? shotId ?? "", projectId, signal);
  if (!shot || !projectId) throw new JobError("That shot isn't in this film any more.");
  // A cut knows only the file. The take that it is says what was asked for, and in which words.
  const isIt = (one: Entity): one is Take => one.kind === "take" && one.data.shotId === shot.id && one.data.assetId === baseId;
  return { shot, from: from ?? (await library.project(projectId, signal)).find(isIt) };
}

async function factsOf({ library, projectId, signal }: JobContext, ids: readonly string[]): Promise<{ assets: Map<string, AssetData>; facts: Facts }> {
  const project = projectId ? await library.find("project", projectId, null, signal) : undefined;
  if (projectId && !project) throw new JobError("That project isn't in ALM any more.");
  const assets = new Map<string, AssetData>();
  for (const id of ids) {
    const asset = (await library.find("asset", id, null, signal))?.data;
    if (asset?.media !== "video" && asset?.media !== "image") throw new JobError("A clip or a picture in this isn't in ALM any more. Swap it for another one.");
    if (asset.rights === "blocked") throw new JobError(`${asset.name} can't be used, so no effects go on it. Swap it for something else.`);
    assets.set(id, asset);
  }
  const all = [...assets.values()];
  return {
    assets,
    facts: {
      // Neither is it for more people than any of that, nor freer to use, nor louder.
      workspace: project?.data.workspace === "private" || all.some(({ workspace }) => workspace === "private") ? "private" : "studio",
      rights: STRICTEST.find((one) => all.some(({ rights }) => rights === one)) ?? "cleared",
      silentOnly: all.some(({ silentOnly }) => silentOnly),
      hasPhoto: all.some(({ photoOfPerson }) => photoOfPerson === true),
    },
  };
}

type Origin = { ids: string[]; facts: Facts; base: AssetData | undefined; isReview: boolean };

async function store(ctx: JobContext, { path, mime, hash }: FxMade, { ids, facts: { hasPhoto, ...facts }, base, isReview }: Origin): Promise<string> {
  const name = `${(base?.name ?? "Clip").replace(/\.\w{2,4}$/, "").replace(/(?: \((?:effects|to look at)\))+$/, "")} (${isReview ? "to look at" : "effects"})${mime === "video/mp4" ? ".mp4" : ".png"}`;
  const id = await ctx.files.upload(path, { ...facts, name, mime, projectId: ctx.projectId, origin: "render", madeFrom: ids }, ctx);
  // ALM gives a film a file of its own for what was made in it, also when the studio has the same bytes. Nothing here may ever change
  // one that others have too.
  if ((await ctx.library.find("asset", id, null, ctx.signal))?.projectId !== ctx.projectId) throw new Error("What was made belongs to somebody else.");
  // This very film may have made the same before, with fewer rules on it. Before anybody hears of this file it has all of them. Each try
  // looks again, because somebody may have loosened them since.
  await ctx.writes.edit(`facts/${id}/${ctx.attempt}`, { kind: "asset", id, projectId: null }, "Noted which effects are on it", ({ tags, photoOfPerson, rights, silentOnly, workspace }) => {
    const wanted = isReview ? [TAG] : [TAG, fxTag(hash)];
    const strict = STRICTEST.find((one) => one === rights || one === facts.rights) ?? rights;
    const patch = {
      ...(wanted.some((tag) => !tags.includes(tag)) && { tags: [...new Set([...tags, ...wanted])] }),
      ...(hasPhoto && !photoOfPerson && { photoOfPerson: true }),
      ...(strict !== rights && { rights: strict }),
      ...(facts.silentOnly && !silentOnly && { silentOnly: true }),
      ...(facts.workspace === "private" && workspace !== "private" && { workspace: "private" as const }),
    };
    return Object.keys(patch).length > 0 ? patch : undefined;
  });
  return id;
}

/**
 * One more take of the shot. The one it was made from stays, and so does everything the director picked. In a scene that they approved
 * the film goes on with what it plays now, be that a take or a frame, until they pick this one. `waitsForPick` in `film/takes.ts` sees to that.
 */
async function addTake(ctx: JobContext, { stack: { ref } }: Input, { shot, from }: Target, { assetId, fxStackHash: hash, usedCpuFallback }: Result): Promise<string | undefined> {
  const { library, projectId, signal, jobId } = ctx;
  if (!projectId || assetId === undefined) return undefined;
  const id = ctx.writes.idFor(STEP);
  const all = await library.project(projectId, signal);
  // Somebody took the shot away meanwhile. The file is in the library all the same.
  if (!all.some((one) => one.kind === "shot" && one.id === shot.id)) return undefined;
  const takes = all.filter((one): one is Take => one.kind === "take" && one.data.shotId === shot.id);
  const scene = all.find((one): one is EntityOf<"scene"> => one.kind === "scene" && one.id === shot.data.sceneId);
  const waits = scene?.data.status === "approved";
  const number = Math.max(0, ...takes.map(({ data }) => data.number)) + 1;
  // It was asked for with the same words, and says the same lines. Only the effects are new, and they cost nothing.
  const recipe = from?.data.recipe ?? { provider: "alm", model: TAG, prompt: "", params: {}, referenceAssetIds: [] };
  const params = { ...recipe.params, postfx: { ...(from && { from: from.id }), stack: ref, hash, ...(usedCpuFallback && { usedCpuFallback }), ...(waits && { waits }) } };
  await ctx.writes.change(STEP, from ? `Fixed take ${from.data.number} with effects` : "Made a take with effects", [
    {
      op: "create", kind: "take", id, projectId,
      data: {
        shotId: shot.id, number, assetId, jobId, status: "ready", recipe: { ...recipe, params, costCenticredits: 0 },
        ...(waits && { critic: { why: `${from ? `Take ${from.data.number}` : "The shot"} with effects. The scene is approved, so it waits here until you pick it.` } }),
      },
    },
  ]);
  return id;
}

/** What an earlier run of this very job has done, as long as it was these very effects. */
async function madeBefore({ library, writes, projectId, signal }: JobContext, wanted: string): Promise<Result | undefined> {
  const take = await library.find("take", writes.idFor(STEP), projectId, signal);
  const { hash, usedCpuFallback } = (take?.data.recipe.params.postfx ?? {}) as { hash?: string; usedCpuFallback?: boolean };
  return take?.data.assetId && hash === wanted ? { assetId: take.data.assetId, fxStackHash: hash, newTakeId: take.id, ...(usedCpuFallback && { usedCpuFallback }) } : undefined;
}
