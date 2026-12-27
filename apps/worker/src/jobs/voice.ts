import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as z from "zod/mini";
import { checkConsent, NoConsent } from "../../../../engines/audio/consent.ts";
import { REFERENCE, whatIsWrongWithValues } from "../../../../engines/audio/manifest.ts";
import { ProgramFailed } from "../../../../engines/audio/program.ts";
import { ffmpeg } from "../../../../engines/tool.ts";
import type { Line } from "../../../../engines/voice/adapter.ts";
import { ModelMissing } from "../../../../engines/voice/model.ts";
import { toWav } from "../../../../engines/voice/sound.ts";
import { findVoice } from "../../../../engines/voice/voices.ts";
import { spokenWords } from "../../../../engines/voice/words.ts";
import { type DataOf, type EntityOf, provenance, type Provenance, strictest, type VoiceDirection as Direction, voiceDirection } from "../../../web/src/protocol/index.ts";
import { defineJob, type JobContext, JobError } from "../job.ts";
import { filmOf, heldTo, rulesOf, sourceOf } from "./sources.ts";

type Beat = DataOf<"beat">;

/** Imported scripts write what a sign says as a line spoken by "On screen". */
const ON_SCREEN = /^\s*on screen\s*$/i;
/** More of a recording than this says nothing new about a voice. */
const MOST_REFERENCE_SECONDS = "30";

/**
 * Says a line in a scratch voice, on this machine, for nothing. Without a beat it only makes the
 * sound, so a voice can be heard before it is picked.
 */
export const voice = defineJob({
  type: "voice",
  // One at a time and in order, so the newest version of a line is the one that stays.
  slots: 1,
  input: z.object({
    beatId: z.optional(z.string()),
    text: z.string(),
    voice: z.object({ engine: z.string(), voiceId: z.string(), speed: z._default(z.number(), 1) }),
    ...voiceDirection,
  }),
  result: z.object({ assetId: z.optional(z.string()), skipped: z.optional(z.string()), provenance: z.optional(provenance) }),
  warm: ({ speaker }, stopping) => speaker.warm(stopping),
  async run(ctx, { beatId, text, voice: wanted, ...direction }) {
    const { library, writes, signal } = ctx;
    if (wanted.engine !== "scratch") throw new JobError("Only scratch voices are free. A paid voice needs an approval.");
    refuseWithoutYes(direction);
    // A model from the catalog can have people of its own beside ALM's.
    const about = await ctx.speaker.about();
    if (!findVoice(wanted.voiceId) && !about.voices.includes(wanted.voiceId)) throw new JobError(`There is no scratch voice called ${wanted.voiceId}. Pick another one.`);
    // The project decides who may hear this. A line has to be in the one it names.
    const project = await filmOf(ctx);
    const words = spokenWords(text);
    const how = directionFor(direction, about.controls);
    if (beatId === undefined) {
      if (!words) throw new JobError("There is nothing to say in that.");
      return say(ctx, words, { ...wanted, ...how }, project);
    }
    const beat = project && (await library.find("beat", beatId, project.id, signal));
    if (!beat) throw new JobError("That line isn't in this project any more.");

    /** Why this voice should not go on the line, as it is now. */
    const reasonNotTo = async (now: Beat): Promise<string | undefined> => {
      if (now.line !== text) return "The line changed first.";
      if (ON_SCREEN.test(now.speaker ?? "")) return "Titles are read, not spoken.";
      return (await hasNewerVoice(ctx, beatId)) ? "A newer voice is already there." : undefined;
    };
    const early = await reasonNotTo(beat.data);
    if (early) return { skipped: early };
    if (!words) return { skipped: "There is nothing to say in that line." };
    const { assetId, ...made } = await say(ctx, words, { ...wanted, ...how }, project);
    let skipped: string | undefined = "The line is gone.";
    await writes.edit("place", beat, "Voiced a line", async (now) => {
      skipped = await reasonNotTo(now);
      // The line and speaker go back unchanged, so the API refuses if either changes before this lands.
      return skipped ? undefined : { voiceAssetId: assetId, line: text, speaker: now.speaker ?? null };
    });
    return { assetId, ...made, ...(skipped && { skipped }) };
  },
});

function refuseWithoutYes(direction: Direction): void {
  try {
    checkConsent(direction);
  } catch (error) {
    throw error instanceof NoConsent ? new JobError(error.message) : error;
  }
}

/**
 * What the model that speaks here can do of what was asked. The film may have been directed for another one, and how a line is said is no
 * reason to leave it silent. A voice to copy is: anybody else's would be the wrong one.
 */
function directionFor({ consentVerified, controls = {}, ...given }: Direction, known: Parameters<typeof whatIsWrongWithValues>[0]): Direction {
  if (Object.hasOwn(controls, REFERENCE)) throw new JobError("The recording that a line copies goes beside its controls, and never into them.");
  if (given.referenceAudio !== undefined && !Object.hasOwn(known, REFERENCE)) throw new JobError("The voice model that is chosen on this computer can't copy a voice. Choose one that can in Settings.");
  const can = Object.fromEntries(Object.entries(given).filter(([name, value]) => value !== undefined && Object.hasOwn(known, name)));
  const problem = whatIsWrongWithValues(known, { ...can, ...controls });
  if (problem) throw new JobError(problem);
  // What nobody touched is what the page shows for it: whatever the model starts with.
  const usual = Object.entries(known).flatMap(([name, { default: value }]) => (value === undefined || Object.hasOwn(can, name) || Object.hasOwn(controls, name) ? [] : [[name, typeof value === "object" ? [...value] : value] as const]));
  const own = Object.fromEntries(usual.filter(([name]) => Object.hasOwn(voiceDirection, name)));
  const all = { ...Object.fromEntries(usual.filter(([name]) => !Object.hasOwn(voiceDirection, name))), ...controls };
  return { ...own, ...can, ...(Object.keys(all).length > 0 && { controls: all }), ...(can.referenceAudio !== undefined && { consentVerified }) };
}

type Wanted = Direction & { voiceId: string; speed: number };
type Said = { assetId: string; provenance?: Provenance };

/** Speaks, stores the sound and times it. */
async function say(ctx: JobContext, words: string, { voiceId, speed: wanted, engine: _engine, referenceAudio, ...how }: Wanted & { engine?: string }, project: EntityOf<"project"> | undefined): Promise<Said> {
  const { files, speaker, folder, writes, signal } = ctx;
  const speed = Math.min(2, Math.max(0.5, wanted));
  const reference = referenceAudio === undefined ? undefined : await fetchReference(ctx, referenceAudio, project);
  const line = { ...how, text: words, voice: voiceId, speed, ...(reference !== undefined && { referenceAudio: reference }) } as Line;
  const sound = await speaker.speak(line, signal).catch((error: unknown) => {
    throw error instanceof ModelMissing || error instanceof NoConsent || error instanceof ProgramFailed ? new JobError(error.message, { cause: error }) : error;
  });
  if (sound.samples.length === 0) throw new JobError("The voice said nothing. Try the line another way.");
  const path = join(folder, "voice.wav");
  await writeFile(path, toWav(sound));

  const name = `${words.slice(0, 40)}.wav`;
  // The model that spoke decides what its sound may be used for. The catalog in engines/tools has that for each. A copied voice is no freer
  // than the recording it is from, or than anything behind that, and everybody can follow it back there. All of that is as it is now, because
  // somebody may have blocked the recording while the model spoke.
  const now = await filmOf(ctx);
  const { madeFrom, hasPhoto, workspace, rights: theirs } = rulesOf(new Map(referenceAudio === undefined ? [] : [[referenceAudio, await sourceOf(ctx, referenceAudio, "sound", now)]]), now);
  const rights = strictest([sound.outputRights, theirs]);
  const assetId = await files.upload(path, { name, mime: "audio/wav", workspace, projectId: now?.id ?? null, rights, origin: "scratch", ...(madeFrom.length > 0 && { madeFrom }) }, ctx);
  // Its length goes on before anything uses it, so a film is timed right from the start.
  const durationMs = Math.round((sound.samples.length * 1000) / sound.rate);
  // The very same sound may have been here before, as somebody nobody copied. From now on it is no freer than the recording.
  // Key by asset and attempt so a crash/retry producing different bytes never gets swallowed by id_reused.
  await writes.edit(`time/${assetId}/${ctx.attempt}`, { kind: "asset", id: assetId, projectId: null }, "Timed a voice", (one) => ({ durationMs, ...heldTo(one, { rights, hasPhoto }) }));
  return { assetId, ...(sound.provenance && { provenance: { ...sound.provenance, durationMs } }) };
}

/** The recording to copy, as a file that every model can read. The server asked the same when the job was made, and somebody may have changed their mind since. */
async function fetchReference(ctx: JobContext, id: string, project: EntityOf<"project"> | undefined): Promise<string> {
  const { files, folder, signal } = ctx;
  const { asset } = await sourceOf(ctx, id, "sound", project);
  const path = join(folder, "reference.wav");
  await ffmpeg(["-i", await files.download(asset.sha256, asset.mime, signal), "-map", "0:a:0", "-t", MOST_REFERENCE_SECONDS, "-ac", "1", "-ar", "24000", "-c:a", "pcm_s16le", "-map_metadata", "-1", path], { signal });
  return path;
}

/**
 * Whether somebody chose a voice for this line after asking for ours. Order is the server's own count
 * of changes, because two ids can share a millisecond.
 */
async function hasNewerVoice({ library, jobId, signal }: JobContext, beatId: string): Promise<boolean> {
  const madeAt = async (id: string): Promise<number> => (await library.history(id, signal)).at(-1)?.seq ?? 0;
  const ours = await madeAt(jobId);
  // Every job made after ours has changed since, so none is missing here, finished or not.
  for (const { id, kind, data } of await library.changedSince(ours, signal)) {
    if (kind !== "job" || id === jobId || data.type !== "voice" || data.input.beatId !== beatId) continue;
    if (!["failed", "cancelled"].includes(data.status) && (await madeAt(id)) > ours) return true;
  }
  // The director can also put a voice back himself. What other jobs placed is settled above, by when they
  // were asked for and not by when they got here.
  const past = await library.history(beatId, signal);
  return past.some(
    ({ seq, author, before, after }) =>
      seq > ours && author.type !== "agent" && after?.voiceAssetId && after.voiceAssetId !== before?.voiceAssetId,
  );
}
