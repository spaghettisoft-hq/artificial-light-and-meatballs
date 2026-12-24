import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as z from "zod/mini";
import { ModelMissing } from "../../../../engines/voice/model.ts";
import { toWav } from "../../../../engines/voice/sound.ts";
import { findVoice } from "../../../../engines/voice/voices.ts";
import { spokenWords } from "../../../../engines/voice/words.ts";
import type { DataOf, EntityOf } from "../../../web/src/protocol/index.ts";
import { defineJob, type JobContext, JobError } from "../job.ts";

type Beat = DataOf<"beat">;

/** Imported scripts write what a sign says as a line spoken by "On screen". */
const ON_SCREEN = /^\s*on screen\s*$/i;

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
  }),
  result: z.object({ assetId: z.optional(z.string()), skipped: z.optional(z.string()) }),
  warm: ({ speaker }, stopping) => speaker.warm(stopping),
  async run(ctx, { beatId, text, voice: wanted }) {
    const { library, projectId, writes, signal } = ctx;
    if (wanted.engine !== "scratch") throw new JobError("Only scratch voices are free. A paid voice needs an approval.");
    if (!findVoice(wanted.voiceId)) throw new JobError(`There is no scratch voice called ${wanted.voiceId}. Pick another one.`);
    // The project decides who may hear this. A line has to be in the one it names.
    const project = projectId ? await library.find("project", projectId, null, signal) : undefined;
    if (projectId && !project) throw new JobError("That project isn't in ALM any more.");
    const words = spokenWords(text);
    if (beatId === undefined) {
      if (!words) throw new JobError("There is nothing to say in that.");
      return { assetId: await say(ctx, words, wanted, project) };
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
    const assetId = await say(ctx, words, wanted, project);
    let skipped: string | undefined = "The line is gone.";
    await writes.edit("place", beat, "Voiced a line", async (now) => {
      skipped = await reasonNotTo(now);
      // The line and speaker go back unchanged, so the API refuses if either changes before this lands.
      return skipped ? undefined : { voiceAssetId: assetId, line: text, speaker: now.speaker ?? null };
    });
    return { assetId, ...(skipped && { skipped }) };
  },
});

/** Speaks, stores the sound and times it. Returns its asset. */
async function say(
  ctx: JobContext,
  words: string,
  wanted: { voiceId: string; speed: number },
  project: EntityOf<"project"> | undefined,
): Promise<string> {
  const { files, speaker, folder, writes, signal } = ctx;
  const speed = Math.min(2, Math.max(0.5, wanted.speed));
  const sound = await speaker.speak({ text: words, voice: wanted.voiceId, speed }, signal).catch((error: unknown) => {
    throw error instanceof ModelMissing ? new JobError(error.message) : error;
  });
  if (sound.samples.length === 0) throw new JobError("The voice said nothing. Try the line another way.");
  const path = join(folder, "voice.wav");
  await writeFile(path, toWav(sound));

  const name = `${words.slice(0, 40)}.wav`;
  const home = { workspace: project?.data.workspace ?? "studio", projectId: project?.id ?? null };
  // The model that spoke decides what its sound may be used for. The catalog in engines/tools has that for each.
  const assetId = await files.upload(path, { name, mime: "audio/wav", ...home, rights: sound.outputRights, origin: "scratch" }, ctx);
  // Its length goes on before anything uses it, so a film is timed right from the start.
  const durationMs = Math.round((sound.samples.length * 1000) / sound.rate);
  await writes.edit("time", { kind: "asset", id: assetId, projectId: null }, "Timed a voice", () => ({ durationMs }));
  return assetId;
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
