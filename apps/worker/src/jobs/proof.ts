import * as z from "zod/mini";
import type { Kit } from "../../../web/src/kit/kit-of.ts";
import { emptySetPrompt } from "../../../web/src/production/prompt.ts";
import { proofTag } from "../../../web/src/kit/proof-tag.ts";
import { settingsIn, settingsResponse } from "../../../web/src/protocol/settings.ts";
import { DRAWN } from "../agents/draw.ts";
import { defineJob, type JobContext, JobError, Later } from "../job.ts";
import { materialOf } from "../kits/material.ts";
import { detail, log } from "../log.ts";
import { type Along, drawOnly } from "../people/draw-person.ts";
import { assetIds, styleOf } from "../people/person.ts";
import { showsHow } from "../people/style.ts";
import { FIRST } from "../people/turns.ts";
import { store } from "./generate.ts";

const STILL = "One still frame from a film, as the camera sees it. Everybody in the picture is invented and resembles no real person.";

/** A person, a place and a card, and nothing in them that the book doesn't say. So what comes out is the look and not the scene. */
function scenesFor(kit: Kit, closeUps: number): { title: string; prompt: string; is: "person" | "place" | "card" }[] {
  const line = kit.taglines[0] ?? kit.name;
  const colors = kit.colors.slice(0, 3).map(({ name, hex }) => `${name} (${hex})`).join(", ");
  return [
    { title: "A person", prompt: `${kit.look}\n\n${STILL}\n\nSomebody in their fifties in a work jacket sits at a kitchen table in the evening and has just heard something they don't believe. Medium shot, at eye level. No words in the picture.`, is: "person" },
    { title: "A place", prompt: emptySetPrompt(kit.look, { name: "A small kitchen", description: "A small kitchen in the evening, with one lamp over the table, a cup on it and dishes from dinner.", notes: "" }, "", closeUps), is: "place" },
    { title: "A card", prompt: `${kit.look}\n\nA title card, made of the same materials as everything else here and photographed from the front. In the middle, large and easy to read, are these words and no others: “${line}”.${colors ? ` Its colors are ${colors}.` : ""} Nobody is in the picture.`, is: "card" },
  ];
}

/** Three free drawings that show what the book makes of a person, a place and a card, before a film depends on it. */
export const proof = defineJob({
  type: "proof",
  slots: 1,
  input: z.object({ productId: z.string(), campaignId: z.optional(z.string()) }),
  result: assetIds,
  async run(ctx, { productId, campaignId }) {
    const { kit } = await materialOf(ctx, productId, campaignId);
    if (!kit.look.trim() && kit.lookAssetIds.length === 0) throw new JobError("Say what it looks like first, or add a picture of the look.");
    // By the same rules as somebody new, or it would prove something else.
    const style = await styleOf(ctx, productId, undefined, campaignId);
    // A picture of the look says how everything is made. One of somebody ALM knows says that only of people.
    const look = style.isPerson ? [] : style.assetIds;
    const { settings } = await ctx.http.json(settingsResponse, "/api/settings", { signal: ctx.signal });
    const most = settingsIn({ settings }).drawingsAtOnce;
    let done = 0;
    ctx.progress(0, "Drawing");
    const settled = await Promise.allSettled(
      scenesFor(kit, look.length).map(async ({ title, prompt, is }) => {
        // The words for a place speak of the pictures themselves.
        const things = look.map((assetId): Along => ({ assetId, words: is === "card" ? ofTheWorkshop : () => "" }));
        const along = is === "person" ? style.assetIds.map(showsHow(style, "The person described above")) : things;
        const assetId = await keepOne(ctx, `${kit.name}, ${title.toLowerCase()}`, proofTag(campaignId ?? productId), await drawOnly(ctx, { prompt, along, aspect: "16:9, lying", rank: FIRST, most, hasText: is === "card" }));
        ctx.progress((done += 1) / 3, "Drawing");
        return assetId;
      }),
    );
    ctx.signal.throwIfAborted();
    const failed = settled.flatMap((one) => (one.status === "rejected" ? [one.reason as unknown] : []));
    const made = settled.flatMap((one) => (one.status === "fulfilled" ? [one.value] : []));
    if (made.length === 0) throw failed.find((error) => error instanceof Later) ?? failed[0];
    for (const error of failed) log("a test picture wasn't drawn", { productId, error: detail(error) });
    if (failed.length > 0) {
      // An older one may still stand beside the new ones, so he has to know. What came is kept.
      const why = failed.find((error) => error instanceof JobError || error instanceof Later);
      throw new JobError(`Only ${made.length} of the three came out this time, so an older one may stand beside them.${why ? ` ${(why as Error).message}` : ""} Draw them again.`);
    }
    return { assetIds: made };
  },
});

const ofTheWorkshop = (picture: number): string => `Picture ${picture} that comes with this is from the same workshop. Take only from there what things are made of and how. Nobody and nothing from there is in this picture, and neither is its place or its light.`;

type Drawn = Awaited<ReturnType<typeof drawOnly>>;

/** The page finds them by this, also on a device that never saw the job. */
async function keepOne(ctx: JobContext, title: string, tag: string, { path, prompt, from, aspect }: Drawn): Promise<string> {
  const assetId = await store(ctx, { name: "codex" }, { path, ...DRAWN }, { title, recipe: { provider: "codex", model: "image_generation", prompt, params: { aspect_ratio: aspect }, referenceAssetIds: from } }, from);
  await ctx.writes.edit(`tag/${assetId}`, { kind: "asset", id: assetId, projectId: null }, "Kept a test picture", ({ tags }) => (tags.includes(tag) ? undefined : { tags: [...tags, tag] }));
  return assetId;
}
