import { join } from "node:path";
import { checkConsent, NoConsent } from "../../../../engines/audio/consent.ts";
import { type AudioRequest, AudioTrouble } from "../../../../engines/audio/engine.ts";
import { REFERENCE } from "../../../../engines/audio/manifest.ts";
import { ProgramFailed } from "../../../../engines/audio/program.ts";
import { beatsIn, changeTempo } from "../../../../engines/audio/tempo.ts";
import { probe } from "../../../../engines/media/probe.ts";
import { ffmpeg } from "../../../../engines/tool.ts";
import { ModelMissing } from "../../../../engines/voice/model.ts";
import { type AudioInput, audioInput, type AudioResult, audioResult, type DataOf, strictest } from "../../../web/src/protocol/index.ts";
import { defineJob, type JobContext, JobError } from "../job.ts";
import { fetchAsset, placeFor } from "./production.ts";
import { filmOf, heldTo, rulesOf, showsSomebody, type Source, sourceOf, type Sources } from "./sources.ts";

type Asset = DataOf<"asset">;
type Making = Exclude<AudioInput, { does: "beats" | "tempo" }>;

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
      // Recheck lineage and privacy in case an ancestor was blocked or turned private during analysis.
      await sourceOf(ctx, input.assetId, "sound", await filmOf(ctx));
      return { bpm, beatsSec: [...beatsSec], confidence };
    }
    if (input.does === "tempo") return { assetId: await playAt(ctx, input.assetId, input.tempo) };
    return make(ctx, input);
  },
});

async function make(ctx: JobContext, input: Making): Promise<AudioResult> {
  refuseWithoutYes(input);
  const sources = await sourcesOf(ctx, input);
  const controls = { ...input.controls };
  const reference = controls[REFERENCE];
  if (typeof reference === "string") controls[REFERENCE] = await asWav(ctx, sources, reference);
  const request: AudioRequest = { does: input.does, modelId: input.modelId, controls, consentVerified: input.consentVerified, ...("prompt" in input && { prompt: input.prompt }) };
  if ("videoAssetId" in input) request.video = await fileOf(ctx, sources, input.videoAssetId);
  if ("audioAssetId" in input) request.audio = await asWav(ctx, sources, input.audioAssetId);
  ctx.progress(0, "Getting the model ready");
  const { path, provenance } = await ctx.audio.run(request, ctx.folder, { signal: ctx.signal, progress: ctx.progress }).catch((error: unknown) => {
    const isForHim = error instanceof ModelMissing || error instanceof NoConsent || error instanceof AudioTrouble || error instanceof ProgramFailed;
    throw isForHim ? new JobError(error.message, { cause: error }) : error;
  });
  ctx.progress(0.98, "Saving");
  // Somebody may have blocked a file while the model was at it, and what they said last counts.
  const now = await sourcesOf(ctx, input);
  const isClip = input.does === "lipsync";
  const from = "videoAssetId" in input ? now.get(input.videoAssetId)?.asset.name.replace(/\.\w{2,4}$/, "") : undefined;
  const name = `${isClip ? `${from ?? "Clip"} (lip-sync)` : (input.prompt ?? from ?? "Sound").trim().slice(0, 40)}${isClip ? ".mp4" : ".wav"}`;
  const assetId = await store(ctx, path, { name, mime: isClip ? "video/mp4" : "audio/wav", origin: isClip ? "render" : "generated", rights: provenance.rights, durationMs: provenance.durationMs, tag: TAGS[input.does] }, now);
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
  const { asset, path } = await soundOf(ctx, id);
  const made = join(ctx.folder, "tempo.wav");
  await changeTempo(path, made, tempo, { signal: ctx.signal });
  const { durationMs = 0 } = await probe(made, { signal: ctx.signal });
  const percent = Math.round((tempo - 1) * 1000) / 10;
  const name = `${asset.name.replace(/\.\w{2,4}$/, "")} (${percent < 0 ? "−" : "+"}${Math.abs(percent)}%).wav`;
  // What somebody said about it meanwhile counts here too.
  const now = await sourceOf(ctx, id, "sound", await filmOf(ctx));
  return store(ctx, made, { name, mime: "audio/wav", origin: "render", rights: now.asset.rights, durationMs, tag: "tempo" }, new Map([[id, now]]));
}

async function soundOf(ctx: JobContext, id: string): Promise<{ asset: Asset; path: string }> {
  const { asset } = await sourceOf(ctx, id, "sound", await filmOf(ctx));
  return { asset, path: await pathOf(ctx, asset, id) };
}

const pathOf = async (ctx: JobContext, asset: Asset, id: string): Promise<string> => (await fetchAsset(ctx, { assets: new Map([[id, asset]]) }, id)).path;

/** Everything that goes into it, each held to the rules as they are at this moment. */
async function sourcesOf(ctx: JobContext, input: Making): Promise<Sources> {
  const film = await filmOf(ctx);
  const sources = new Map<string, Source>();
  if ("videoAssetId" in input) {
    const video = await sourceOf(ctx, input.videoAssetId, "picture", film);
    if (input.does === "lipsync" && input.consentVerified !== true && showsSomebody(video)) throw new JobError("Moving a real person's lips takes your word that they agreed to it.");
    sources.set(input.videoAssetId, video);
  }
  if ("audioAssetId" in input) sources.set(input.audioAssetId, await sourceOf(ctx, input.audioAssetId, "sound", film));
  const reference = input.controls?.[REFERENCE];
  if (typeof reference === "string") sources.set(reference, await sourceOf(ctx, reference, "sound", film));
  return sources;
}

/** The sound of a file as every model can read it. */
async function asWav(ctx: JobContext, sources: Sources, id: string): Promise<string> {
  const path = placeFor(ctx, `${id}.wav`);
  await ffmpeg(["-i", await fileOf(ctx, sources, id), "-map", "0:a:0", "-ac", "1", "-ar", "24000", "-c:a", "pcm_s16le", "-map_metadata", "-1", path], { signal: ctx.signal });
  return path;
}

async function fileOf(ctx: JobContext, sources: Sources, id: string): Promise<string> {
  const source = sources.get(id);
  if (!source) throw new Error("That file isn't one of this job's.");
  return pathOf(ctx, source.asset, id);
}

type Facts = Pick<Asset, "name" | "mime" | "origin" | "rights"> & { durationMs: number; tag: string };

/** Keeps what was made as a file of its own, no freer to use than anything that went into it. */
async function store(ctx: JobContext, path: string, { durationMs, tag, rights: own, ...facts }: Facts, sources: Sources): Promise<string> {
  const film = await filmOf(ctx);
  const { madeFrom, hasPhoto, workspace, rights: theirs } = rulesOf(sources, film);
  const rights = strictest([own, theirs]);
  const id = await ctx.files.upload(path, { ...facts, rights, workspace, projectId: film?.id ?? null, ...(madeFrom.length > 0 && { madeFrom }) }, ctx);
  // Its length goes on before anything uses it, with all the rules there are.
  await ctx.writes.edit(`facts/${id}/${ctx.attempt}`, { kind: "asset", id, projectId: null }, "Noted what a sound is", (now) => ({
    durationMs,
    ...(!now.tags.includes(tag) && { tags: [...now.tags, tag] }),
    ...heldTo(now, { rights, hasPhoto }),
  }));
  return id;
}
