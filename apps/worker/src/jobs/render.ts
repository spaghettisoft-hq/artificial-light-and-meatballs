import * as z from "zod/mini";
import type { EntityOf } from "../../../web/src/protocol/index.ts";
import { Refused } from "../http.ts";
import { defineJob, type JobContext, JobError } from "../job.ts";
import { patchOf } from "../library.ts";
import { storeCaptions } from "./captions.ts";
import { filmName } from "./file-name.ts";
import { parsePreset } from "./preset.ts";
import { Changed, gather, placeFor, renderTo, store, untilSettled } from "./production.ts";
import { isDeck, renderSlides } from "./slides.ts";

/** Makes one film file from a cut, or from the live film as it is now. `pptx` and `pdf` make slides of a talk. */
export const render = defineJob({
  type: "render",
  slots: 1,
  input: z.object({ cutId: z.optional(z.string()), preset: z.string() }),
  result: z.object({ assetId: z.string(), srtAssetId: z.optional(z.string()), vttAssetId: z.optional(z.string()) }),
  async run(ctx, { cutId, preset: name }) {
    if (isDeck(name)) {
      if (cutId) throw new JobError("Slides come from the talk itself, not from a cut of it.");
      return { assetId: await untilSettled(ctx, () => renderSlides(ctx, name)) };
    }
    const preset = parsePreset(name);
    // Another shape or burned-in captions make another file, not the cut's own film.
    const isOwnFilm = !preset.shape && !preset.burnCaptions;
    return untilSettled(ctx, async () => {
      ctx.progress(0, "Gathering the film");
      const production = await gather(ctx, cutId);
      const target = placeFor(ctx, "film.mp4");
      await renderTo(ctx, production, preset, target);
      const { cut } = production;
      if (cut && isOwnFilm && !(await isSame(ctx, cut))) throw new Changed();

      ctx.progress(0.98, "Saving");
      const assetId = await store(ctx, production, target, { title: "", name: filmName(production, preset), mime: "video/mp4" });
      if (cut && isOwnFilm && !(await attach(ctx, cut, assetId))) throw new Changed();
      const captions = await storeCaptions(ctx, production);
      return { assetId, ...(captions && { srtAssetId: captions.srt, vttAssetId: captions.vtt }) };
    });
  },
});

/** Saves storing a film that is already out of date. `attach` is what makes sure. */
async function isSame({ library, signal }: JobContext, cut: EntityOf<"cut">): Promise<boolean> {
  const now = await library.find("cut", cut.id, cut.projectId, signal);
  return now !== undefined && contents(now) === contents(cut);
}

function contents({ data: { sections, mix, format, look } }: EntityOf<"cut">): string {
  return JSON.stringify([sections, mix, format, look]);
}

/** Puts the film on the version of the cut that it shows. False when the cut has moved on. */
async function attach({ writes }: JobContext, cut: EntityOf<"cut">, renderAssetId: string): Promise<boolean> {
  // An approved cut keeps what it was approved with, and a job that runs again has already done this.
  if (cut.data.status === "approved" || cut.data.renderAssetId === renderAssetId) return true;
  try {
    // An edit to the captions alone makes the same file again, for another version of the cut.
    await writes.change(`attach ${renderAssetId} to ${cut.rev}`, `Rendered ${cut.data.name}`, [patchOf(cut, { renderAssetId, status: "ready" })]);
    return true;
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    if (error.code === "locked") return true;
    if (error.status === 409) return false;
    throw error;
  }
}
