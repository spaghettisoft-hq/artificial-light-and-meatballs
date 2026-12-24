import { el } from "./dom";

/** Where the mark really is in its file, in parts of it, and how wide that is for its height. */
type Mark = { x: number; y: number; w: number; h: number; ratio: number };

const known = new Map<string, Mark | null>();
const asking = new Map<string, Promise<void>>();
const SIDE = 160;

/** A file often has a wide empty edge, and a mark set by its file would come out small. Call this before the card is drawn. */
export function measureLogo(url: string): Promise<void> {
  const asked = asking.get(url) ?? measure(url).then((mark) => void known.set(url, mark), () => void known.set(url, null));
  asking.set(url, asked);
  return asked;
}

async function measure(url: string): Promise<Mark | null> {
  const image = new Image();
  image.src = url;
  await image.decode();
  const { naturalWidth: width, naturalHeight: height } = image;
  const canvas = document.createElement("canvas");
  [canvas.width, canvas.height] = [SIDE, SIDE];
  const pen = canvas.getContext("2d", { willReadFrequently: true });
  if (!pen || !width || !height) return null;
  pen.drawImage(image, 0, 0, SIDE, SIDE);
  const { data } = pen.getImageData(0, 0, SIDE, SIDE);
  let [left, top, right, bottom] = [SIDE, SIDE, -1, -1];
  for (let y = 0; y < SIDE; y++) {
    for (let x = 0; x < SIDE; x++) {
      if ((data[(y * SIDE + x) * 4 + 3] ?? 0) < 8) continue;
      [left, right, top, bottom] = [Math.min(left, x), Math.max(right, x), Math.min(top, y), Math.max(bottom, y)];
    }
  }
  if (right < left) return null;
  const part = { x: left / SIDE, y: top / SIDE, w: (right - left + 1) / SIDE, h: (bottom - top + 1) / SIDE };
  return { ...part, ratio: (part.w * width) / (part.h * height) };
}

/** The mark without the empty edge of its file. Until that is known, the whole file. */
export function logoImage(logo: string | undefined): HTMLElement | undefined {
  if (!logo) return undefined;
  const image = el("img", "");
  if (image instanceof HTMLImageElement) image.src = logo;
  image.setAttribute("alt", "");
  const mark = known.get(logo);
  if (!mark) {
    image.className = "alm-card-logo";
    return image;
  }
  const { x, y, w, h, ratio } = mark;
  Object.assign(image.style, { width: `${100 / w}%`, height: `${100 / h}%`, left: `${(-100 * x) / w}%`, top: `${(-100 * y) / h}%` });
  const box = el("div", "alm-card-logo alm-card-mark-only", image);
  box.style.setProperty("--ratio", ratio.toFixed(4));
  return box;
}
