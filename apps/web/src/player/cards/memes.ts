import type { CardTemplate } from "./templates";
import { el, slot, text } from "./dom";

/** Where something sits in its frame, "50 100" for the bottom middle. It reads like `background-position`, so nothing can leave the frame. */
export function readSpot(spot: string | undefined, fallback: string): { x: number; y: number } {
  const [x = Number.NaN, y = Number.NaN] = (spot ?? "").split(" ").map(Number);
  if (Number.isFinite(x) && Number.isFinite(y)) return { x: clamp(x), y: clamp(y) };
  const [left = 50, top = 50] = fallback.split(" ").map(Number);
  return { x: left, y: top };
}

const clamp = (value: number): number => Math.min(100, Math.max(0, value));

/** Words that are sized to fit. `sizes` is the largest and the smallest. */
function words(name: string, value: string | undefined, sizes: string, spot?: { x: number; y: number }): HTMLElement | undefined {
  const node = slot(name, text("p", "alm-meme-words", value));
  if (!node) return undefined;
  node.dataset.fit = sizes;
  node.dir = "auto";
  if (spot) {
    node.dataset.moves = "";
    node.style.setProperty("--x", String(spot.x));
    node.style.setProperty("--y", String(spot.y));
  }
  return node;
}

/** A picture, or nothing, for words to lie on. `at` is what stays in view, or where a whole picture sits. */
const ground: CardTemplate = ({ fit, at }) => {
  const { x, y } = readSpot(at, "50 50");
  const picture = el("div", "alm-ground");
  picture.style.backgroundSize = fit === "contain" ? "contain" : "cover";
  picture.style.backgroundPosition = `${x}% ${y}%`;
  return picture;
};

/** Big words on the picture itself. */
const over: CardTemplate = ({ top, bottom, topAt, bottomAt }) =>
  el("div", "alm-meme alm-meme-over", words("top", top, "17 4", readSpot(topAt, "50 0")), words("bottom", bottom, "17 4", readSpot(bottomAt, "50 100")));

/** One line of film dialogue nobody asked for. */
const line: CardTemplate = ({ words: said, wordsAt }) => {
  const node = words("words", said, "6.4 3", readSpot(wordsAt, "50 96"));
  return el("div", "alm-meme alm-meme-line", node);
};

/** The words on white above a picture that stays whole. `from` and `to` are where the picture is, from 0 to 1. */
const bar: CardTemplate = ({ words: said, from = "0.24", to = "1" }) => {
  const node = el("div", "alm-meme alm-meme-bar", el("div", "alm-meme-strip", words("words", said, "8.5 3")), Number(to) < 1 && el("div", "alm-meme-below"));
  node.style.setProperty("--from", String(Number(from) || 0));
  node.style.setProperty("--to", String(Number(to) || 1));
  return node;
};

const page = (name: string, sizes: string): CardTemplate => ({ words: said }) => el("div", `alm-meme alm-meme-page alm-meme-${name}`, words("words", said, sizes));

/** A notice somebody printed and taped to a door. */
const sign: CardTemplate = ({ head, words: said }) =>
  el("div", "alm-meme alm-meme-page alm-meme-sign", el("div", "alm-meme-board", words("head", head, "15 5"), words("words", said, "11 3")));

export const memeTemplates: Readonly<Record<string, CardTemplate>> = {
  ground,
  "meme-over": over,
  "meme-line": line,
  "meme-bar": bar,
  "meme-open": page("open", "9.5 3"),
  "meme-poster": page("poster", "30 5"),
  "meme-note": page("note", "6.6 3"),
  "meme-sign": sign,
};
