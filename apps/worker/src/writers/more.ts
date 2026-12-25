import * as z from "zod/mini";
import { isOnScreen } from "../../../web/src/film/index.ts";
import { pictureToLend, standInMoves } from "../../../web/src/production/stand-in.ts";
import { page, part } from "../agents/prompts.ts";
import { Reading } from "../reading.ts";
import type { Snapshot } from "../snapshot.ts";
import { briefFor, scriptText } from "./brief.ts";
import { firstShot, pictures } from "./script.ts";
import { describeUnseen, type NewScene } from "./shots.ts";

/** How many scenes the writers add to a film. `MoreScenesInput` in `crates/core/src/job.rs` allows no other number. */
export const ADDED = 2;

/** The next scenes of a film. What the whole film looks like isn't asked for, because that is part of the film that is there. */
export const more = z.object({
  looks: pictures.looks,
  places: pictures.places,
  scenes: z.array(z.object({
    title: z.string(), action: z.string(), sound: z.string(), ...firstShot,
    beats: z.array(z.object({ speaker: z.string(), line: z.string(), action: z.string(), pause: z.number(), seconds: z.number() })).check(z.minLength(1)),
  })).check(z.length(ADDED)),
});
type More = z.infer<typeof more>;

/** There are two of them, and in each somebody says or does something. Words on a card would be an ending that nobody asked for. */
export function checkMore({ scenes }: More): string | undefined {
  const cards = scenes.filter(({ beats }) => beats.every((beat) => isOnScreen(beat) || (!beat.line.trim() && !beat.action.trim()))).map(({ title }) => `“${title}”`);
  const unseen = scenes.filter(({ camera }) => !camera.trim()).map(({ title }) => `“${title}”`);
  const wrong = [scenes.length !== ADDED && `there have to be exactly ${ADDED} new scenes, and there are ${scenes.length}`, cards.length > 0 && `${cards.join(", ")} ${cards.length === 1 ? "is a card" : "are cards"}, and this film gets none`, unseen.length > 0 && `${unseen.join(", ")} ${unseen.length === 1 ? "has" : "have"} no \`camera\``];
  return wrong.filter(Boolean).join("; ") || undefined;
}

export const morePrompt = (now: Snapshot): string =>
  page(briefFor(now), part("Who may not be seen or named", describeUnseen(now)), part("The film so far. It stays as it is", scriptText(now)), part("What to write", `Exactly ${ADDED} new scenes that come after these.`));

/** Until somebody draws them, new scenes play with the picture of the first one, each closer in than the one before. */
export function standIns(now: Snapshot, scenes: readonly NewScene[]): void {
  const lent = pictureToLend(new Reading(now.all), now.project.id);
  if (!lent) return;
  scenes.forEach(({ scene, beats }, index) => {
    scene.data.frameAssetId = lent.frameAssetId;
    const moves = standInMoves(lent.aim, index, beats.length);
    beats.forEach(({ data }, at) => Object.assign(data, moves[at] && { move: moves[at] }));
  });
}
