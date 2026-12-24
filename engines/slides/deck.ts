import { writeFile } from "node:fs/promises";
import { type Film } from "../../apps/web/src/film/index.ts";
import { type DeckTools, deckSize, type DrawnSlide, drawSlides } from "./draw.ts";
import { planSlides } from "./plan.ts";
import { facesOf } from "../cut/render.ts";
import type { FaceFile } from "../cut/stage.ts";
import { FACES } from "../../apps/web/src/film/look.ts";
import { fontsIn } from "../../apps/web/src/player/cards/look.ts";
import { type DeckFonts, readDeckFont } from "./fonts.ts";
import { writePptx } from "./pptx.ts";

export const DECK_TYPES = {
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  pdf: "application/pdf",
} as const;
export type DeckType = keyof typeof DECK_TYPES;

export type DeckRequest = {
  film: Film;
  title: string;
  /** What happens on each line, by its id. It goes in the notes, in brackets. */
  actions?: ReadonlyMap<string, string>;
};

/** What PowerPoint has to call each face, and the file of those that can come along. */
async function deckFonts(film: Film, faces: readonly FaceFile[]): Promise<DeckFonts> {
  const fonts: DeckFonts = {};
  for (const name of FACES) {
    const face = film.look?.[name];
    const family = fontsIn(film).find(({ assetId }) => assetId === face?.assetId)?.family;
    const file = faces.find((each) => each.family === family)?.file;
    if (face && family && file) fonts[name] = await readDeckFont(family, face.family, file.path);
  }
  return fonts;
}

/** Makes a file to present or to send, with one slide for each click. */
export async function makeDeck({ film, title, actions }: DeckRequest, type: DeckType, target: string, tools: DeckTools): Promise<DrawnSlide[]> {
  const plan = planSlides(film, actions);
  if (plan.length === 0) throw new Error("There is nothing in this talk yet.");
  const size = deckSize(film);
  const faces = await facesOf(film, tools);
  const slides = await drawSlides(film, plan, size, { ...tools, faces });
  tools.progress?.(0.95, type === "pdf" ? "Printing" : "Packing it up");
  if (type === "pptx") await writePptx(target, title, slides, size, await deckFonts(film, faces));
  else {
    const pages = slides.map(({ drawing, frame, segment, image, logo }) => ({ drawing, frame: frame - segment.at, image, logo }));
    await tools.stage.use(size, async (easel) => writeFile(target, await easel.print(pages, faces)));
  }
  return slides;
}
