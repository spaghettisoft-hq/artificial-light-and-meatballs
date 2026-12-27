import { rename } from "node:fs/promises";
import { join } from "node:path";
import { probe } from "../media/probe.ts";
import { ffmpeg } from "../tool.ts";
import type { ModelEntry, Where } from "../tools/catalog.ts";
import { chosenModel, ModelMissing, type NotReady, type Ready } from "../voice/model.ts";
import { loadAdapter } from "./adapters.ts";
import { checkConsent } from "./consent.ts";
import { levelFile } from "./level.ts";
import { type AudioTask, type ControlValues, whatIsWrongWithValues } from "./manifest.ts";
import { Program, type RunHold, startOf } from "./program.ts";
import type { Provenance } from "./provenance.ts";

/** What the engine makes a file for. Voices go through `Speaker`, because they stay warm and come back as samples. */
export type MakingTask = Exclude<AudioTask, "tts" | "stt" | "align">;

export type AudioRequest = {
  does: MakingTask;
  /** A model by its id. Without one it is the one that is chosen for this. */
  modelId?: string | undefined;
  /** What to make, in words. */
  prompt?: string | undefined;
  /** The paths of what it works on. */
  video?: string | undefined;
  audio?: string | undefined;
  /** By the names in the model's catalog entry. `referenceAudio` is a path here. */
  controls?: ControlValues | undefined;
  consentVerified?: boolean | undefined;
};
/** `path` is a WAV, or an MP4 when it is lips that were moved. */
export type AudioMade = { path: string; provenance: Provenance };

/** Something that the director can put right. `message` is a plain sentence. */
export class AudioTrouble extends Error {
  override name = "AudioTrouble";
}

export type EngineOptions = { where?: Where; /** Where adapters are, for a test. */ find?: (name: string) => URL; /** How long a model stays loaded after its last job. */ idleMs?: number };

/** These models take most of a computer's memory, so none stays for long after its last job. */
const IDLE_MS = 5 * 60_000;

/**
 * Music, sounds and moving lips, by the models on this computer. Each runs in a program of its own: `probe`, `load`, `run`, `unload`,
 * and `cancel` through the signal. One at a time is loaded. It downloads and installs nothing.
 */
export class AudioEngine {
  private readonly options: EngineOptions;
  private loaded: { key: string; program: Program; ready: Promise<void> } | undefined;
  private idle: ReturnType<typeof setTimeout> | undefined;

  constructor(options: EngineOptions = {}) {
    this.options = options;
  }

  /** The model that would do it, and why it can't. It only looks. */
  status = (does: MakingTask, modelId?: string): Promise<Ready | NotReady> => chosenModel(does, modelId, this.options.where);

  /** Makes one thing in this folder, which has to be the job's own. */
  async run({ does, modelId, prompt, video, audio, controls = {}, consentVerified }: AudioRequest, folder: string, hold: RunHold = {}): Promise<AudioMade> {
    checkConsent({ ...controls, ...(consentVerified !== undefined && { consentVerified }) });
    const chosen = await this.status(does, modelId);
    if (chosen.state !== "ready") throw new ModelMissing(chosen.message);
    const problem = whatIsWrongWithValues(chosen.entry.controls, controls);
    if (problem) throw new AudioTrouble(problem);
    const program = await this.programFor(chosen, hold);
    const request = { ...(prompt !== undefined && { prompt }), ...(video !== undefined && { video }), ...(audio !== undefined && { audio }), ...startingValues(chosen.entry), ...controls };
    try {
      const { path, seed } = await program.run({ does, request, out: join(folder, does === "lipsync" ? "made.mp4" : "made.wav") }, hold);
      const done = await finish(does, path, folder, hold);
      return { path: done.path, provenance: { ...chosen.maker, ...(seed !== undefined && { seed }), durationMs: done.durationMs } };
    } finally {
      // One that is gone holds nothing any more, and the next one starts anew.
      if (program.isGone) await this.close();
      else this.waitThenClose();
    }
  }

  /** Lets go of the model and ends its program, with everything that started. */
  async close(): Promise<void> {
    clearTimeout(this.idle);
    const { loaded } = this;
    this.loaded = undefined;
    await loaded?.program.close();
  }

  private async programFor({ entry, plan, maker }: Ready, hold: RunHold): Promise<Program> {
    clearTimeout(this.idle);
    const key = `${maker.modelHash} ${JSON.stringify(plan)}`;
    if (this.loaded?.key !== key || this.loaded.program.isGone) {
      await this.close();
      const adapter = await loadAdapter(entry.adapter, this.options.find);
      if (!("script" in adapter) || !plan.pack) throw new AudioTrouble(`${entry.name} can't do that here.`);
      const program = new Program(entry.name, startOf(plan.pack, adapter.script));
      const ready = program.probe(hold).then(() => {
        hold.progress?.(0, `Loading ${entry.name}`);
        return program.load(plan.folder, hold);
      });
      ready.catch(() => undefined);
      this.loaded = { key, program, ready };
    }
    const { program, ready } = this.loaded;
    try {
      await ready;
    } catch (error) {
      // One that couldn't load now won't later either.
      await this.close();
      throw error;
    }
    return program;
  }

  private waitThenClose(): void {
    clearTimeout(this.idle);
    this.idle = setTimeout(() => void this.close(), this.options.idleMs ?? IDLE_MS);
    this.idle.unref();
  }
}

/** What each control starts with, for the ones nobody touched. */
const startingValues = ({ controls }: ModelEntry): ControlValues => Object.fromEntries(Object.entries(controls).flatMap(([name, { default: usual }]) => (usual === undefined ? [] : [[name, usual]])));

/** Sound is brought to one loudness, whatever the model wrote it as. A clip gets the form that everything in ALM plays. */
async function finish(does: MakingTask, made: string, folder: string, { signal }: RunHold): Promise<{ path: string; durationMs: number }> {
  if (does !== "lipsync") return levelFile(made, join(folder, "level.wav"), { signal });
  const path = join(folder, "clip.mp4");
  const { hasSound, durationMs } = await probe(made, { signal });
  await ffmpeg(["-i", made, "-map", "0:v:0", ...(hasSound ? ["-map", "0:a:0"] : []), "-c:v", "libx264", "-crf", "16", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-map_metadata", "-1", "-movflags", "+faststart", `${path}.part.mp4`], { signal });
  await rename(`${path}.part.mp4`, path);
  return { path, durationMs: Math.round(durationMs ?? 0) };
}
