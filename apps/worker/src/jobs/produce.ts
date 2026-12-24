import * as z from "zod/mini";
import { defineJob, JobError, Later } from "../job.ts";
import { Reading } from "../reading.ts";
import { firstCut } from "../shoot/cut.ts";
import { judge } from "../shoot/judge.ts";
import { onTheWay } from "../shoot/on-the-way.ts";
import { planTakes, secondTakes } from "../shoot/plan.ts";
import { Snapshot } from "../snapshot.ts";
import { setTimeout as sleep } from "node:timers/promises";

const LOOK_MS = 3_000;
/** A worker that has to close waits for its jobs. So this one gives its place back every so often. */
const TURN_MS = 30_000;

/** Plans the shoot of a film, and sees an approved one through to its first cut. */
export const produce = defineJob({
  type: "produce",
  slots: 3,
  input: z.union([z.object({ ask: z.literal("plan") }), z.object({ approvalId: z.string(), quoteId: z.string() })]),
  result: z.union([z.object({ takes: z.array(secondTakes) }), z.object({ cutId: z.optional(z.string()) })]),
  async run(ctx, input) {
    const { http, projectId, signal } = ctx;
    if (!projectId) throw new JobError("Open a film first.");
    if ("ask" in input) return { takes: await planTakes(ctx) };
    const read = () => Snapshot.read(http, projectId, signal);
    for (const until = performance.now() + TURN_MS; ; await sleep(LOOK_MS, undefined, { signal })) {
      const message = await onTheWay(ctx, new Reading((await read()).all), input);
      if (!message) break;
      ctx.progress(undefined, message);
      if (performance.now() > until) throw new Later(new Date(), message);
    }
    await judge(ctx, await read(), input);
    const cutId = await firstCut(ctx, await read(), input);
    return cutId ? { cutId } : {};
  },
});
