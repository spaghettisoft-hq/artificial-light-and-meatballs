import { fullOf, mediaUrl } from "../media";
import { type EntityOf, newId } from "../protocol";

/** Longer than this and the original won't open here, or is somewhere slow. */
const PATIENCE_MS = 6000;
const SMALL = 32;
/** The most two pictures of the same frame differ, out of 255. A neighbor of a cut is far beyond it. */
const ALIKE = 9;

type Asset = EntityOf<"asset">;

function within<T>(work: Promise<T>): Promise<T | null> {
  return Promise.race([work.catch(() => null), new Promise<null>((resolve) => window.setTimeout(() => resolve(null), PATIENCE_MS))]);
}

async function draw(url: string, seconds: number): Promise<HTMLCanvasElement> {
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";
  video.src = url;
  try {
    await new Promise((resolve, reject) => {
      video.onloadeddata = resolve;
      video.onerror = () => reject(new Error("This clip can’t be opened here."));
    });
    await new Promise((resolve) => {
      video.onseeked = resolve;
      video.currentTime = Math.min(seconds, Math.max(0, video.duration - 0.001));
    });
    // Safari says it is there a moment before it can be drawn.
    if ("requestVideoFrameCallback" in video) await Promise.race([new Promise((resolve) => video.requestVideoFrameCallback(resolve)), new Promise((resolve) => window.setTimeout(resolve, 250))]);
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const context = canvas.getContext("2d");
    if (!context || canvas.width === 0) throw new Error("That frame didn’t come out. Try the one next to it.");
    context.drawImage(video, 0, 0);
    return canvas;
  } finally {
    video.removeAttribute("src");
    video.load();
  }
}

function small(from: HTMLCanvasElement): Uint8ClampedArray {
  const canvas = document.createElement("canvas");
  canvas.width = SMALL;
  canvas.height = SMALL;
  const context = canvas.getContext("2d");
  context?.drawImage(from, 0, 0, SMALL, SMALL);
  return context?.getImageData(0, 0, SMALL, SMALL).data ?? new Uint8ClampedArray();
}

export function areAlike(one: ArrayLike<number>, other: ArrayLike<number>): boolean {
  let apart = 0;
  for (let at = 0; at < one.length; at++) apart += Math.abs((one[at] ?? 0) - (other[at] ?? 0));
  return one.length > 0 && one.length === other.length && apart / one.length < ALIKE;
}

/**
 * The studio keeps one record for the same bytes, and this file answers for people that record may not. A
 * browser writes the same picture the same way twice, so an id goes after the end of it, where no reader looks.
 */
async function fileOf(canvas: HTMLCanvasElement, name: string, type: "image/png" | "image/jpeg"): Promise<File | null> {
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.96));
  return blob && new File([blob, newId()], `${name}.${type === "image/png" ? "png" : "jpg"}`, { type });
}

/** A still as a file of its own, for when the first one belongs to everybody and may not carry what is in one film. */
export async function grabStill({ data }: Asset): Promise<File> {
  const image = new Image();
  // The studio's copy is for what the browser can't open.
  for (const url of [mediaUrl(data.sha256), fullOf(data)]) {
    if (!url || image.naturalWidth > 0) continue;
    image.src = url;
    await image.decode().catch(() => undefined);
  }
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d");
  if (!context || canvas.width === 0) throw new Error(`${data.name} is still being prepared. Try again in a moment.`);
  context.drawImage(image, 0, 0);
  // A photograph would be ten times as large as a PNG.
  const file = await fileOf(canvas, data.name.replace(/\.\w+$/, ""), data.mime === "image/jpeg" ? "image/jpeg" : "image/png");
  if (!file) throw new Error("That picture didn’t come out. Try again.");
  return file;
}

/**
 * One frame of a clip as a picture. The player counts frames on the small copy, so that is where the
 * frame is found. The original is larger, and is used when it opens here and shows the same moment.
 */
export async function grabFrame({ data }: Asset, frame: number, fps: number): Promise<File> {
  const url = fullOf(data);
  if (!url) throw new Error(`${data.name} is still being prepared. Try again in a moment.`);
  const seconds = (frame + 0.5) / fps;
  const proxy = await draw(url, seconds);
  const original = data.silentOnly || !data.derived.proxy ? null : await within(draw(mediaUrl(data.sha256), seconds));
  const best = original && original.width > proxy.width && areAlike(small(original), small(proxy)) ? original : proxy;
  const file = await fileOf(best, `${data.name.replace(/\.\w+$/, "")} ${seconds.toFixed(1)}s`, "image/png");
  if (!file) throw new Error("That frame didn’t come out. Try the one next to it.");
  return file;
}
