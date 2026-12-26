import * as z from "zod/mini";
import { NoBrowserIn3d } from "../../../../engines/browser.ts";
import { type PrevisFiles, PrevisTrouble, renderPrevis } from "../../../../engines/previs/runner.ts";
import { type DataOf, type EngineInputs, engineInputs, type JobResults, previsDiagnostic, previsMark, type PrevisSpec, type ScenePrevis, scenePrevis } from "../../../web/src/protocol/index.ts";
import { Refused } from "../http.ts";
import { defineJob, type JobContext, JobError } from "../job.ts";
import { log } from "../log.ts";
import { fetchAsset } from "./production.ts";

/** What a page can show as it is. Anything else goes through its web copy. */
const OPENS = /^image\/(png|jpeg|webp)$/;
const STRICTEST = ["unknown", "temp", "cleared"] as const;

type Result = JobResults["previs"];
type Facts = Pick<DataOf<"asset">, "workspace" | "rights"> & { title: string; madeFrom: string[]; /** Somebody's photo is in the shot, so it is in every file of it. */ hasPhoto: boolean };

/** Films a shot in rough 3D on this computer, for nothing. With a `sceneId` the scene gets it, as long as it is still that shot. */
export const previs = defineJob({
  type: "previs",
  // Each has a browser and the graphics card to itself.
  slots: 1,
  input: engineInputs.previs,
  result: z.object({
    assetId: z.string(), clayAssetId: z.optional(z.string()), depthAssetId: z.optional(z.string()), keyframeAssetIds: z.optional(z.array(z.string())),
    diagnostics: z.array(previsDiagnostic), usedSoftwareGl: z.optional(z.boolean()),
  }),
  async run(ctx, input) {
    const { spec, sceneId, mode, passes, keyframeFrames } = input;
    ctx.progress(0, "Setting up the shot");
    // A worker that died after it put the clip on the scene, and before it said so, has done all there is to do.
    const done = sceneId !== undefined && ctx.attempt > 1 ? await attached(ctx, sceneId) : undefined;
    if (done) return done;
    const { pictures, facts } = await gather(ctx, input);
    const files = await renderPrevis(
      { spec, passes, keyframeFrames, pictures },
      { folder: ctx.folder, signal: ctx.signal, progress: (fraction) => ctx.progress(0.05 + 0.87 * fraction, "Filming in 3D") },
    ).catch((error: unknown) => {
      throw error instanceof PrevisTrouble || error instanceof NoBrowserIn3d ? new JobError(error.message, { cause: error }) : error;
    });
    ctx.progress(0.94, "Saving");
    const result = await store(ctx, files, facts);
    return sceneId === undefined ? result : attach(ctx, { sceneId, mode, spec, result, keyframeFrames });
  },
});

const sceneOf = ({ library, projectId, signal }: JobContext, id: string) => library.find("scene", id, projectId, signal);

/** The pictures in the shot, and what is true of a film with them in it. */
async function gather(ctx: JobContext, { spec, sceneId }: EngineInputs["previs"]) {
  const { library, projectId, signal } = ctx;
  if (sceneId !== undefined && projectId === null) throw new JobError("A scene is in a project, so say which.");
  const ids = [...new Set(spec.assets.flatMap(({ source }) => (source.type === "picture" ? [source.assetId] : [])))];
  const [project, scene, found] = await Promise.all([
    projectId ? library.find("project", projectId, null, signal) : undefined,
    sceneId === undefined ? undefined : sceneOf(ctx, sceneId),
    Promise.all(ids.map(async (id) => [id, (await library.find("asset", id, null, signal))?.data] as const)),
  ]);
  if (projectId && !project) throw new JobError("That project isn't in ALM any more.");
  const assets = new Map(found.flatMap(([id, data]) => (data ? [[id, data] as const] : [])));
  for (const id of ids) {
    const asset = assets.get(id);
    if (asset?.media !== "image") throw new JobError("A picture in this shot isn't in ALM any more. Take it out, or put in another one.");
    if (asset.rights === "blocked") throw new JobError(`${asset.name} can't be used, so this can't be filmed. Swap it for something else.`);
  }
  const pictures = new Map(await Promise.all(ids.map(async (id) => [id, await fetchAsset(ctx, { assets }, id, OPENS)] as const)));
  const facts: Facts = {
    title: [project?.data.title, scene?.data.title].filter(Boolean).join(", ") || "Shot",
    // Neither is it for more people than any of that.
    workspace: project?.data.workspace === "private" || [...assets.values()].some(({ workspace }) => workspace === "private") ? "private" : "studio",
    // It is no freer than what is in it.
    rights: STRICTEST.find((one) => [...assets.values()].some(({ rights }) => rights === one)) ?? "cleared",
    madeFrom: ids,
    hasPhoto: [...assets.values()].some(({ photoOfPerson }) => photoOfPerson === true),
  };
  return { pictures, facts };
}

async function store(ctx: JobContext, { clips, keyframes, diagnostics, usedSoftwareGl }: PrevisFiles, { title, madeFrom, hasPhoto, ...facts }: Facts): Promise<Result> {
  const upload = async (path: string, name: string, mime: string): Promise<string> => {
    const id = await ctx.files.upload(path, { ...facts, name: `${title}, ${name}`, mime, projectId: ctx.projectId, origin: "render", ...(madeFrom.length > 0 && { madeFrom }) }, ctx);
    // Before anybody hears of the file. It shows somebody's photo, so it goes nowhere that the photo doesn't.
    if (hasPhoto) await ctx.writes.edit(`photo/${id}`, { kind: "asset", id, projectId: null }, "Marked a picture of somebody", ({ photoOfPerson }) => (photoOfPerson ? undefined : { photoOfPerson: true }));
    return id;
  };
  const assetId = await upload(clips.color, "3D.mp4", "video/mp4");
  const clayAssetId = clips.clay && (await upload(clips.clay, "3D in clay.mp4", "video/mp4"));
  const depthAssetId = clips.depth && (await upload(clips.depth, "3D by distance.mp4", "video/mp4"));
  const keyframeAssetIds: string[] = [];
  for (const [index, path] of keyframes.entries()) keyframeAssetIds.push(await upload(path, `3D still ${index + 1}.png`, "image/png"));
  return { assetId, ...(clayAssetId && { clayAssetId }), ...(depthAssetId && { depthAssetId }), ...(keyframeAssetIds.length > 0 && { keyframeAssetIds }), diagnostics, ...(usedSoftwareGl && { usedSoftwareGl }) };
}

/** The name of the one step that a job takes on its scene. */
const STEP = "attach";
type Made = { sceneId: string; mode: EngineInputs["previs"]["mode"]; spec: PrevisSpec; result: Result; keyframeFrames: number[] | undefined };

/**
 * Puts it on the scene, in one step, and returns what is there of this job. A scene that he approved meanwhile stays exactly
 * as it is, and so does one whose shot is another by now, or that he took out of 3D again. The files are in the library all the same.
 */
async function attach(ctx: JobContext, { sceneId, mode, spec, result, keyframeFrames }: Made): Promise<Result> {
  const mark = previsMark(spec);
  const isWanted = async ({ status, previs: now }: DataOf<"scene">): Promise<boolean> => {
    if (status === "approved") return false;
    if (now) return previsMark(now.spec) === mark && (mode === undefined || now.mode === mode);
    // It has none. Whoever saw one there when they asked knows that he took it away, also if that was before this job began.
    return mode === undefined && !(await hadOne(ctx, sceneId));
  };
  const decide = async (scene: DataOf<"scene">): Promise<{ previs: ScenePrevis } | undefined> => {
    if (!(await isWanted(scene))) return undefined;
    // On a scene that never was in 3D it only lies ready. What the film shows is his to choose.
    const { mode: shown, spec: his } = scene.previs ?? { mode: "keyframe" as const, spec };
    return { previs: { mode: shown, spec: his, ...result, ...(result.keyframeAssetIds && keyframeFrames && { keyframeFrames }), mark } };
  };
  try {
    const isThere = await ctx.writes.edit(STEP, { kind: "scene", id: sceneId, projectId: ctx.projectId }, "Filmed a scene in 3D", decide);
    // An earlier run of this job may have been there first, and then its files count and not these.
    if (isThere) return (await attached(ctx, sceneId)) ?? result;
    log("a previs isn't on its scene, which has changed", { job: ctx.jobId, scene: sceneId });
  } catch (error) {
    if (!(error instanceof Refused) || error.code !== "locked") throw error;
    log("a previs isn't on its scene, which is approved", { job: ctx.jobId, scene: sceneId });
  }
  return result;
}

/** What this very job has put on the scene, whatever happened there since. */
async function attached({ library, writes, signal }: JobContext, sceneId: string): Promise<Result | undefined> {
  const step = writes.idFor(STEP);
  const entry = (await library.history(sceneId, signal)).find(({ changeId }) => changeId === step);
  const previs = scenePrevis.safeParse(entry?.after?.previs).data;
  if (!previs?.assetId) return undefined;
  const { assetId, clayAssetId, depthAssetId, keyframeAssetIds, diagnostics = [], usedSoftwareGl } = previs;
  return { assetId, ...(clayAssetId && { clayAssetId }), ...(depthAssetId && { depthAssetId }), ...(keyframeAssetIds && { keyframeAssetIds }), diagnostics, ...(usedSoftwareGl && { usedSoftwareGl }) };
}

/** Whether the scene ever was in 3D. */
const hadOne = async ({ library, signal }: JobContext, sceneId: string): Promise<boolean> => (await library.history(sceneId, signal)).some(({ after }) => after?.previs !== undefined);
