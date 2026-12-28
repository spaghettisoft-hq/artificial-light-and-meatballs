import { Stage } from "../../../../engines/cut/stage.ts";
import { DECK_TYPES, type DeckType, makeDeck } from "../../../../engines/slides/deck.ts";
import { TooLarge } from "../../../../engines/slides/zip.ts";
import { type JobContext, JobError } from "../job.ts";
import { fetchAsset, gather, inTurn, placeFor, store } from "./production.ts";

export const isDeck = (preset: string): preset is DeckType => preset in DECK_TYPES;

/** Makes a file of the talk as it is now, with one slide for each click. */
export async function renderSlides(ctx: JobContext, type: DeckType): Promise<string> {
  ctx.progress(0, "Gathering the slides");
  const production = await gather(ctx);
  const { film, project, entities } = production;
  const { title } = project.data;
  const actions = new Map(entities.flatMap((one) => (one.kind === "beat" && one.data.action ? [[one.id, one.data.action] as const] : [])));
  const target = placeFor(ctx, `slides.${type}`);
  await inTurn(ctx, production, async () => {
    await using stage = new Stage(undefined, ctx.signal);
    await makeDeck({ film, title, actions }, type, target, {
      stage, workFolder: ctx.folder, signal: ctx.signal, progress: ctx.progress,
      fetch: (id) => fetchAsset(ctx, production, id),
    });
  }).catch((error: unknown) => {
    throw error instanceof TooLarge ? new JobError("The clips in this talk are too big for one PowerPoint file. Shorten one, or export a PDF.", { cause: error }) : error;
  });
  ctx.progress(0.98, "Saving");
  return store(ctx, production, target, { title: title || "Talk", name: `.${type}`, mime: DECK_TYPES[type] });
}
