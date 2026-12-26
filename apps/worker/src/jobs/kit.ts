import * as z from "zod/mini";
import { askFor } from "../agents/ask.ts";
import { MODELS } from "../agents/models.ts";
import { readRole } from "../agents/prompts.ts";
import { AgentError } from "../agents/types.ts";
import { LIGHT_SLOTS } from "../config.ts";
import { defineJob, JobError } from "../job.ts";
import { answer, draftForBrand, draftForCampaign } from "../kits/draft.ts";
import { castOf, describeMaterial, materialOf, picturesOf } from "../kits/material.ts";

const MINUTES = 5;

/**
 * Fills in what a workspace's book doesn't say yet. A workspace's draft waits on its page until he takes it. A
 * campaign's goes right in, because his sentence asked for it, and one undo takes it back.
 */
export const kit = defineJob({
  type: "kit",
  slots: LIGHT_SLOTS,
  input: z.object({ productId: z.string(), campaignId: z.optional(z.string()), brief: z.optional(z.string().check(z.trim())) }),
  result: z.object({ draft: z.record(z.string(), z.unknown()) }),
  async run(ctx, { productId, campaignId, brief }) {
    ctx.progress(undefined, "Reading what you made");
    const material = await materialOf(ctx, productId, campaignId);
    const images = await picturesOf(ctx, material);
    ctx.progress(undefined, "Writing a first draft");
    const made = await askFor(
      { model: MODELS.book, role: await readRole("book"), prompt: describeMaterial(material, brief), shape: answer, images },
      { folder: ctx.folder, signal: ctx.signal, minutes: MINUTES },
    ).catch((error: unknown) => {
      throw error instanceof AgentError ? new JobError(error.message, { cause: error }) : error;
    });
    const { campaign, brand } = material;
    if (!campaign) return { draft: draftForBrand(brand.data, made, castOf(material)) };
    let draft = {};
    await ctx.writes.edit("draft", campaign, `Filled in ${campaign.data.name}`, (now) => {
      // As it is now. He may have written in it meanwhile.
      draft = draftForCampaign(now, made);
      return Object.keys(draft).length > 0 ? draft : undefined;
    });
    return { draft };
  },
});
