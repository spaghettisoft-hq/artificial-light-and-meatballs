import { join } from "node:path";
import { drawOver } from "../../../../engines/media/marks.ts";
import { listOf, type Wish } from "../../../web/src/cards/note.ts";
import { lineOf, UNITS } from "../../../web/src/cards/stroke.ts";

/** The color of his marks on the page. No picture has it by accident. */
const PINK = "#ff3d8b";
const EDGE = "#f5f5f5";

/** The picture with the marks he drew on it, each with its number, as he saw them. */
export async function drawMarks(picture: { path: string; mime: string }, { marks }: Wish, { folder, signal }: { folder: string; signal: AbortSignal }): Promise<string> {
  const path = join(folder, "marked.png");
  const drawing = (ratio: number): string =>
    marks.flatMap((mark, index) => {
      const line = lineOf(mark, ratio);
      if (!line) return [];
      const [x, y] = line.at;
      const stroke = (color: string, width: number) => `<path d="${line.path}" fill="none" stroke="${color}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;
      return [`${stroke(EDGE, 6.5)}${stroke(PINK, 4.2)}<circle cx="${x}" cy="${y}" r="13" fill="${PINK}" stroke="${EDGE}" stroke-width="2"/><text x="${x}" y="${y}" dy="0.36em" fill="${EDGE}" font-family="Helvetica, Arial, sans-serif" font-weight="700" font-size="15" text-anchor="middle">${index + 1}</text>`];
    }).join("");
  await drawOver(picture, drawing, path, { units: UNITS, signal });
  return path;
}

/** What the picture with the marks is there for. */
export const marksWords = (picture: number): string =>
  `Picture ${picture} that comes with this is that same frame with the director's marks on it, in pink. Each mark has a number. Change what a mark lies on or points at, the way the sentence with its number says. The marks and the numbers are not part of the picture, so draw none of them.`;

export const wishWords = (wish: Wish): string => `This is what the director said about this frame:\n\n${listOf(wish)}`;
