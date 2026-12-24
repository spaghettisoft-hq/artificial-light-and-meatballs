import * as z from "zod/mini";
import { isInstalled, PARAKEET } from "../../../../engines/voice/model.ts";
import { spellNames } from "../../../../engines/voice/names.ts";
import { defineJob, type JobContext } from "../job.ts";

/** Writes down one phrase of what the director is saying, on this machine. The sound goes nowhere else. */
export const transcribe = defineJob({
  type: "transcribe",
  // In the order he said them.
  slots: 1,
  input: z.object({ memoId: z.string(), from: z.number(), to: z.number() }),
  result: z.object({ text: z.string() }),
  // Loading a model that isn't here would download it, and nobody has said anything yet.
  warm: async ({ listener }, stopping) => {
    if ((await isInstalled(PARAKEET)) && !stopping.aborted) await listener.warm();
  },
  async run(ctx, { memoId }) {
    const { http, listener, lease, signal } = ctx;
    // The API knows from the lease which phrase this is, and gives out no other.
    const path = `/api/memos/${encodeURIComponent(memoId)}/sound`;
    const [sound, names] = await Promise.all([
      http.read(path, { headers: { "x-alm-lease": lease }, signal }, async (response) => new Uint8Array(await response.arrayBuffer())),
      namesIn(ctx),
    ]);
    return { text: spellNames(await listener.hear(sound, signal), names) };
  },
});

/** Names of ALM's own that nobody has to add. */
const OWN = ["Splicey", "ALM", "Higgsfield"];

/** The names he is likely to say: ALM's own, his products and his cast. Titles and places are everyday words, such as "The office". */
async function namesIn({ library, signal }: JobContext): Promise<string[]> {
  const studio = await library.studio(signal);
  return [...new Set([...OWN, ...studio.flatMap(({ kind, data }) => (kind === "brand" || kind === "character" ? [data.name] : []))])];
}
