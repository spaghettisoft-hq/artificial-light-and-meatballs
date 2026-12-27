import { join } from "node:path";
import { checkConsent, NoConsent, whatForbids } from "../../../../engines/audio/consent.ts";
import { type AudioRequest, AudioTrouble } from "../../../../engines/audio/engine.ts";
import { REFERENCE } from "../../../../engines/audio/manifest.ts";
import { ProgramFailed } from "../../../../engines/audio/program.ts";
import { beatsIn, changeTempo } from "../../../../engines/audio/tempo.ts";
import { probe } from "../../../../engines/media/probe.ts";
import { ffmpeg } from "../../../../engines/tool.ts";
import { ModelMissing } from "../../../../engines/voice/model.ts";
import { type AudioInput, audioInput, type AudioResult, audioResult, type DataOf, type EntityOf, strictest } from "../../../web/src/protocol/index.ts";
import { defineJob, type JobContext, JobError } from "../job.ts";
import { fetchAsset, placeFor } from "./production.ts";

type Asset = DataOf<"asset">;
type Making = Exclude<AudioInput, { does: "beats" | "tempo" }>;
/** The files a job works on, by id. */
type Sources = ReadonlyMap<string, Asset>;

/** On everything a model made, so that somebody can find it. */
const TAGS = { music: "music", sfx_text: "sound effect", sfx_video: "sound effect", lipsync: "lip-sync" } as const;

/**
 * Music, sounds and moving lips by the models on this computer, and the beats and the tempo of any music. All of it is free and stays
 * here: nothing in it knows how to ask a provider. What it works on stays as it is, and what comes out is a new file.
 */
export const audio = defineJob({
  type: "audio",
  // A model takes most of the memory there is.
  slots: 1,
  input: audioInput,
  result: audioResult,
  async run(ctx, input): Promise<AudioResult> {
    if (input.does === "beats") {
      const { path } = await soundOf(ctx, input.assetId);
      const { bpm, beatsSec, confidence } = await beatsIn(path, { signal: ctx.signal });
      return { bpm, beatsSec: [...beatsSec], confidence };
    }
    if (input.does === "tempo") return { assetId: await playAt(ctx, input.assetId, input.tempo) };
    return make(ctx, input);
  },
});

async function make(ctx: JobContext, input: Making): Promise<AudioResult> {
  refuseWithoutYes(input);
  const project = await projectOf(ctx);
  const sources = await sourcesOf(ctx, input, project);
  const controls = { ...input.controls };
  const reference = controls[REFERENCE];
  if (typeof reference === "string") controls[REFERENCE] = await asWav(ctx, sources, reference);
  const request: AudioRequest = { does: input.does, modelId: input.modelId, controls, consentVerified: input.consentVerified, ...("prompt" in input && { prompt: input.prompt }) };
  if ("videoAssetId" in input) request.video = (await fetchAsset(ctx, { assets: sources }, input.videoAssetId)).path;
  if ("audioAssetId" in input) request.audio = await asWav(ctx, sources, input.audioAssetId);
  ctx.progress(0, "Getting the model ready");
  const { path, provenance } = await ctx.audio.run(request, ctx.folder, { signal: ctx.signal, progress: ctx.progress }).catch((error: unknown) => {
    const isForHim = error instanceof ModelMissing || error instanceof NoConsent || error instanceof AudioTrouble || error instanceof ProgramFailed;
    throw isForHim ? new JobError(error.message, { cause: error }) : error;
  });
  ctx.progress(0.98, "Saving");
  // Somebody may have blocked a file while the model was at it, and what they said last counts.
  const now = await sourcesOf(ctx, input, project);
  const isClip = input.does === "lipsync";
  const from = "videoAssetId" in input ? now.get(input.videoAssetId)?.name.replace(/\.\w{2,4}$/, "") : undefined;
  const name = `${isClip ? `${from ?? "Clip"} (lip-sync)` : (input.prompt ?? from ?? "Sound").trim().slice(0, 40)}${isClip ? ".mp4" : ".wav"}`;
  const assetId = await store(ctx, path, { name, mime: isClip ? "video/mp4" : "audio/wav", origin: isClip ? "render" : "generated", rights: provenance.rights, durationMs: provenance.durationMs, tag: TAGS[input.does] }, now, project);
  return { assetId, provenance };
}

function refuseWithoutYes({ controls, consentVerified }: Making): void {
  try {
    checkConsent({ ...controls, ...(consentVerified !== undefined && { consentVerified }) });
  } catch (error) {
    throw error instanceof NoConsent ? new JobError(error.message) : error;
  }
}

async function playAt(ctx: JobContext, id: string, tempo: number): Promise<string> {
  const project = await projectOf(ctx);
  const { asset, path } = await soundOf(ctx, id);
  const made = join(ctx.folder, "tempo.wav");
  await changeTempo(path, made, tempo, { signal: ctx.signal });
  const { durationMs = 0 } = await probe(made, { signal: ctx.signal });
  const percent = Math.round((tempo - 1) * 1000) / 10;
  const name = `${asset.name.replace(/\.\w{2,4}$/, "")} (${percent < 0 ? "−" : "+"}${Math.abs(percent)}%).wav`;
  return store(ctx, made, { name, mime: "audio/wav", origin: "render", rights: asset.rights, durationMs, tag: "tempo" }, new Map([[id, asset]]), project);
}

async function projectOf({ library, projectId, signal }: JobContext): Promise<EntityOf<"project"> | undefined> {
  const project = projectId ? await library.find("project", projectId, null, signal) : undefined;
  if (projectId && !project) throw new JobError("That project isn't in ALM any more.");
  return project;
}

/** A file of this film or of the studio, that somebody may still use and hear. */
async function audible({ library, projectId, signal }: JobContext, id: string): Promise<Asset> {
  const asset = await library.find("asset", id, null, signal);
  if (!asset || (asset.projectId !== null && asset.projectId !== projectId)) throw new JobError("A file in this isn't in this film any more. Pick another one.");
  if (asset.data.rights === "blocked") throw new JobError(`${asset.data.name} is blocked, so ALM makes nothing from it.`);
  return asset.data;
}

async function soundOf(ctx: JobContext, id: string): Promise<{ asset: Asset; path: string }> {
  const asset = await audible(ctx, id);
  if ((asset.media !== "audio" && asset.media !== "video") || asset.silentOnly) throw new JobError(`${asset.name} has no sound in it.`);
  return { asset, path: (await fetchAsset(ctx, { assets: new Map([[id, asset]]) }, id)).path };
}

/** Everything that goes into it, each held to the rules as they are at this moment. */
async function sourcesOf(ctx: JobContext, input: Making, project: EntityOf<"project"> | undefined): Promise<Sources> {
  const sources = new Map<string, Asset>();
  if ("videoAssetId" in input) {
    const video = await audible(ctx, input.videoAssetId);
    if (video.media !== "video") throw new JobError(`${video.name} isn't a clip.`);
    // Its sound was taken out for good, so no other one is put in by moving somebody's lips.
    if (input.does === "lipsync" && video.silentOnly) throw new JobError(`${video.name} is a clip without its sound, so nobody is made to speak in it.`);
    if (input.does === "lipsync" && video.photoOfPerson && input.consentVerified !== true) throw new JobError("Moving a real person's lips takes your word that they agreed to it.");
    sources.set(input.videoAssetId, video);
  }
  if ("audioAssetId" in input) {
    const { audioAssetId: id } = input;
    const heard = await audible(ctx, id);
    if ((heard.media !== "audio" && heard.media !== "video") || heard.silentOnly) throw new JobError(`${heard.name} has no sound in it.`);
    sources.set(id, heard);
  }
  const reference = input.controls?.[REFERENCE];
  if (typeof reference === "string") {
    const recording = await audible(ctx, reference);
    const problem = whatForbids(recording, project?.data.workspace);
    if (problem) throw new JobError(problem);
    sources.set(reference, recording);
  }
  // What is private stays in a private film, whatever is made of it.
  const own = [...sources.values()].find(({ workspace }) => workspace === "private");
  if (own && project?.data.workspace !== "private") throw new JobError(`${own.name} is in your Private workspace, so it stays in a private film.`);
  return sources;
}

/** The sound of a file as every model can read it. */
async function asWav(ctx: JobContext, assets: Sources, id: string): Promise<string> {
  const path = placeFor(ctx, `${id}.wav`);
  await ffmpeg(["-i", (await fetchAsset(ctx, { assets }, id)).path, "-map", "0:a:0", "-ac", "1", "-ar", "24000", "-c:a", "pcm_s16le", "-map_metadata", "-1", path], { signal: ctx.signal });
  return path;
}

type Facts = Pick<Asset, "name" | "mime" | "origin" | "rights"> & { durationMs: number; tag: string };

/** Keeps what was made as a file of its own, no freer to use than anything that went into it. */
async function store(ctx: JobContext, path: string, { durationMs, tag, rights: own, ...facts }: Facts, sources: Sources, project: EntityOf<"project"> | undefined): Promise<string> {
  const all = [...sources.values()];
  const rights = strictest([own, ...all.map((source) => source.rights)]);
  const id = await ctx.files.upload(path, { ...facts, rights, workspace: project?.data.workspace ?? "studio", projectId: project?.id ?? null, ...(sources.size > 0 && { madeFrom: [...sources.keys()] }) }, ctx);
  const hasPhoto = all.some(({ photoOfPerson }) => photoOfPerson === true);
  // Its length goes on before anything uses it. The same file may have been made before with fewer rules on it, so it gets all of them now.
  await ctx.writes.edit(`facts/${id}/${ctx.attempt}`, { kind: "asset", id, projectId: null }, "Noted what a sound is", (now) => ({
    durationMs,
    ...(!now.tags.includes(tag) && { tags: [...now.tags, tag] }),
    ...(strictest([now.rights, rights]) !== now.rights && { rights: strictest([now.rights, rights]) }),
    ...(hasPhoto && !now.photoOfPerson && { photoOfPerson: true }),
  }));
  return id;
}
