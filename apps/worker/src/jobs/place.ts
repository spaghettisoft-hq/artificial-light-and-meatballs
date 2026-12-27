import * as z from "zod/mini";
import { canBeDrawnEmpty, emptySetWords, lookPictures } from "../../../web/src/production/place-picture.ts";
import { settings } from "../chain.ts";
import { defineJob, type JobContext, JobError } from "../job.ts";
import { Reading } from "../reading.ts";
import { Snapshot } from "../snapshot.ts";
import { blockedIn } from "../writers/shots.ts";
import { inTurn, FIRST, PLACE } from "../people/turns.ts";
import { type Drawer, drawerIn, madeBy } from "../people/drawer.ts";
import { mayGo } from "./draw.ts";
import { drawEmptySet } from "./empty-set.ts";
import { toSend } from "./order.ts";

/** Draws a place with nobody in it: because he asked, on the page of the place, or for a run, while its scenes wait for somebody new. */
export const place = defineJob({
  type: "place",
  slots: 2,
  input: z.object({ setId: z.string(), over: z.optional(z.string()), run: z.optional(z.string()), settings }),
  result: z.object({ assetId: z.string() }),
  async run(ctx, input) {
    const drawer = drawerIn(input.settings);
    // What goes out is settled when its turn has come. He may have blocked somebody meanwhile.
    return inTurn(ctx, { rank: input.run ? PLACE : FIRST, most: drawer.most }, () => drawPlace(ctx, drawer, input));
  },
});

async function drawPlace(ctx: JobContext, { by }: Drawer, { setId, over }: { setId: string; over?: string | undefined }): Promise<{ assetId: string }> {
  const now = await Snapshot.read(ctx.http, ctx.projectId, ctx.signal);
  const film = new Reading(now.all);
  const set = film.get("set", setId);
  if (!set) throw new JobError("That place isn't in ALM any more.");
  if (!canBeDrawnEmpty(set)) throw new JobError("Say what the place looks like first.");
  const words = emptySetWords(film, set);
  const [blocked] = blockedIn(now, words);
  if (blocked) throw new JobError(`${blocked} is blocked, so nothing that names them is drawn. Take the name out of the place.`);
  const closeUps = await Promise.all(lookPictures(film, ctx.projectId).map(async (assetId) => {
    if (!(await mayGo(ctx, assetId))) throw new JobError("A picture of the look may not go along. Take it off the kit, or ask again.");
    const { sha256, mime } = await toSend(ctx, assetId);
    return { assetId, path: await ctx.files.download(sha256, mime, ctx.signal) };
  }));
  ctx.progress(undefined, "Drawing");
  // One that failed before may be tried again, because he asks.
  const assetId = await drawEmptySet(ctx, { setId, words, aspect: now.project.data.aspect, by: madeBy(by), over: over ?? "", closeUps });
  if (!assetId) throw new JobError("Nothing was drawn. Try again, or put in a picture of your own.");
  return { assetId };
}
