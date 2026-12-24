import type { Design } from "../player/cards/design";
import { type Crop, spread, type Tones } from "../player/cards/tones";

export type Size = { width: number; height: number };

/** One click makes all of them. Pixels, except the poster, which prints at 24 by 36 inches. */
export const SIZES = [
  { id: "square", name: "Square", shape: "1:1", width: 1080, height: 1080 },
  { id: "portrait", name: "Portrait", shape: "4:5", width: 1080, height: 1350 },
  { id: "story", name: "Story", shape: "9:16", width: 1080, height: 1920 },
  { id: "wide", name: "Wide", shape: "16:9", width: 1920, height: 1080 },
  { id: "poster", name: "Poster", shape: "2:3", width: 2400, height: 3600 },
] as const;
export type SizeId = (typeof SIZES)[number]["id"];

export const sizeOf = ({ width, height }: Size) => SIZES.find((size) => size.width === width && size.height === height);
export const sizeNamed = (id: SizeId): Size => SIZES.find((size) => size.id === id) ?? SIZES[0];

/** The shape his words ask for. A square goes anywhere, so it is what he gets when they don't say. */
export function shapeFor(idea: string): SizeId {
  if (/\b(poster|flyer|print|one.?sheet)\b/iu.test(idea)) return "poster";
  if (/\b(thumbnail|youtube|banner|header|slide|desktop)\b/iu.test(idea)) return "wide";
  if (/\b(story|stories|reel|shorts|tiktok|phone)\b/iu.test(idea)) return "story";
  if (/\b(portrait|feed)\b/iu.test(idea)) return "portrait";
  return "square";
}

/** Width over height of the picture inside a design, as design.css lays it out. */
export function pictureShape(design: Design, { width, height }: Size): number {
  const ratio = width / height;
  const short = Math.min(width, height) / 100;
  const isWide = ratio >= 1.25;
  if (design === "big") return 1;
  if (design === "half") return isWide ? ratio * 0.55 : ratio / 0.54;
  if (design !== "framed") return ratio;
  if (isWide) return (width * 0.62 - 7 * short) / (height - 14 * short);
  return (width - 14 * short) / (ratio <= 0.75 ? height * 0.73 - 7 * short : height - 35 * short);
}

/** Puts one point of the picture as near the middle of its frame as it will go. */
export function cropAround(point: { x: number; y: number }, picture: number, frame: number, zoom = 1): Crop {
  const size = spread(picture, frame, zoom);
  const along = (at: number, times: number): number => (times > 1.001 ? Math.min(100, Math.max(0, ((at * times - 0.5) / (times - 1)) * 100)) : 50);
  return { x: along(point.x, size.x), y: along(point.y, size.y), zoom };
}

/** The point of the picture in the middle of the frame. */
export function middleOf({ x, y, zoom }: Crop, picture: number, frame: number): { x: number; y: number } {
  const size = spread(picture, frame, zoom);
  return { x: (((size.x - 1) * x) / 100 + 0.5) / size.x, y: (((size.y - 1) * y) / 100 + 0.5) / size.y };
}

/** Where a picture has the most going on, which is where its subject usually is. The middle gets a little more say. */
export function interestOf({ cells }: Tones): { x: number; y: number } {
  const side = Math.sqrt(cells.length);
  const at = (row: number, column: number): number | undefined => {
    const cell = column < side && row < side ? cells[row * side + column] : undefined;
    return cell && (cell.low + cell.high) / 2;
  };
  let [across, down, all] = [0, 0, 0];
  for (let row = 0; row < side; row++) {
    for (let column = 0; column < side; column++) {
      const here = at(row, column) ?? 0;
      const [right, below] = [at(row, column + 1) ?? here, at(row + 1, column) ?? here];
      const [x, y] = [(column + 0.5) / side, (row + 0.5) / side];
      const weight = ((here - right) ** 2 + (here - below) ** 2) * (1.3 - Math.hypot(x - 0.5, y - 0.5));
      across += x * weight;
      down += y * weight;
      all += weight;
    }
  }
  return all > 0.02 ? { x: across / all, y: down / all } : { x: 0.5, y: 0.5 };
}
