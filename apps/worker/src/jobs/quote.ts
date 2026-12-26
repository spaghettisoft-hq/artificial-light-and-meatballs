import * as z from "zod/mini";
import { recipe } from "../../../web/src/protocol/index.ts";
import { defineJob, JobError } from "../job.ts";
import { detail, log } from "../log.ts";
import { type Hashes, orderWithHashes, providerOf } from "./order.ts";

/** Asks what each take or voice would cost. Free, but it may send the pictures. ALM checked first that they may go. */
export const quote = defineJob({
  type: "quote",
  slots: 2,
  input: z.object({ items: z.array(z.union([z.object({ shotId: z.string(), recipe }), z.object({ beatId: z.string(), recipe })])) }),
  result: z.object({ centicredits: z.array(z.number()), balanceCenticredits: z.optional(z.number()), referenceHashes: z.array(z.record(z.string(), z.string())) }),
  async run(ctx, { items }) {
    let priced = 0;
    const price = async (item: (typeof items)[number]): Promise<{ amount: number; hashes: Hashes }> => {
      const { recipe } = item;
      try {
        const provider = providerOf(ctx, recipe);
        const { order, hashes } = await orderWithHashes(ctx, recipe);
        const amount = await provider.quote(order, ctx.signal);
        ctx.progress(++priced / items.length);
        return { amount, hashes };
      } catch (error) {
        if (!(error instanceof JobError) || items.length === 1) throw error;
        const what = "beatId" in item ? `“${recipe.prompt.slice(0, 40)}”` : (await ctx.library.find("shot", item.shotId, ctx.projectId, ctx.signal))?.data.title;
        throw new JobError(`${what || "One shot"} has no price. ${error.message}`, { cause: error });
      }
    };
    const provider = items[0] && providerOf(ctx, items[0].recipe);
    // What he has left is good to know. A price without it is still a price.
    const left = provider?.balance?.(ctx.signal).catch((error: unknown) => log("a provider didn't say what is left", { error: detail(error) }));
    const prices = await inTurns(items, 4, price);
    const balanceCenticredits = await left;
    // The takes send these very files or nothing, so what the director says yes to is what goes out.
    return { centicredits: prices.map(({ amount }) => amount), ...(balanceCenticredits !== undefined && { balanceCenticredits }), referenceHashes: prices.map(({ hashes }) => ({ ...hashes })) };
  },
});

/** Runs `work` on every item, a few at a time, and keeps their order. */
async function inTurns<T, R>(items: readonly T[], most: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const done: R[] = [];
  const queue = items.entries();
  const turn = async (): Promise<void> => {
    for (const [at, item] of queue) done[at] = await work(item);
  };
  await Promise.all(Array.from({ length: most }, turn));
  return done;
}
