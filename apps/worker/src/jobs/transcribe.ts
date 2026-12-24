import * as z from "zod/mini";
import { ModelMissing } from "../../../../engines/voice/model.ts";
import { spellNames } from "../../../../engines/voice/names.ts";
import { defineJob, type JobContext, JobError } from "../job.ts";

/** Writes down one phrase of what the director is saying, on this machine. The sound goes nowhere else. */
export const transcribe = defineJob({
  type: "transcribe",
  // In the order he said them.
  slots: 1,
  input: z.object({ memoId: z.string(), from: z.number(), to: z.number() }),
  result: z.object({ text: z.string() }),
  warm: ({ listener }, stopping) => listener.warm(stopping),
  async run(ctx, { memoId }) {
    const { http, listener, lease, signal } = ctx;
    // The API knows from the lease which phrase this is, and gives out no other.
    const path = `/api/memos/${encodeURIComponent(memoId)}/sound`;
    const [sound, names] = await Promise.all([
      http.read(path, { headers: { "x-alm-lease": lease }, signal }, async (response) => new Uint8Array(await response.arrayBuffer())),
      namesIn(ctx),
    ]);
    const heard = await listener.hear(sound, signal).catch((error: unknown) => {
      throw error instanceof ModelMissing ? new JobError(error.message) : error;
    });
    return { text: spellNames(heard, names) };
  },
});

/** Names of ALM's own that nobody has to add. */
const OWN = ["Splicey", "ALM", "Higgsfield"];

/** The names he is likely to say: ALM's own, his products and his cast. Titles and places are everyday words, such as "The office". */
async function namesIn({ library, signal }: JobContext): Promise<string[]> {
  const studio = await library.studio(signal);
  return [...new Set([...OWN, ...studio.flatMap(({ kind, data }) => (kind === "brand" || kind === "character" ? [data.name] : []))])];
}
