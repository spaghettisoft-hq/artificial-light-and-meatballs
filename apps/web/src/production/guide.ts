import { fullOf } from "../media";
import { digest } from "../media/digest";
import { SHAPES } from "../film";
import type { Box, DataOf, EntityOf } from "../protocol";
import type { Store } from "../store";
import type { Shot } from "../story/read";
import { goodStill } from "./follow";
import type { Materials } from "./models/models";
import { coveredBeats, frameOf } from "./read";

/**
 * A camera move he drew, as a motion guide: the exact first and last picture of the clip. Models that take
 * both fill in the way between them, and nothing is drawn on the pictures that could end up in the take.
 */
export async function framingsOf(store: Store, shot: Shot): Promise<Pick<Materials, "start" | "end"> | undefined> {
  const still = frameOf(store, shot);
  const moves = coveredBeats(store, shot).flatMap(({ data }) => data.move ?? []);
  const [first, last] = [moves[0], moves.at(-1)];
  if (!still || !goodStill(store, still.id) || !first || !last) return undefined;
  const source = { projectId: shot.projectId, still, aspect: store.get("project", shot.projectId)?.data.aspect ?? "16:9" };
  const [start, end] = await Promise.all([framing(store, source, first.from, "first"), framing(store, source, last.to, "last")]);
  return { start, end };
}

type Source = { projectId: string | null; still: EntityOf<"asset">; aspect: DataOf<"project">["aspect"] };

const WIDE = 1920;
const made = new Map<string, Promise<string>>();

/** The part of a still that a box shows, kept as a file of its own. The same box twice is the same file. */
function framing(store: Store, source: Source, box: Box, which: "first" | "last"): Promise<string> {
  const key = JSON.stringify([source.projectId, source.still.id, source.aspect, box]);
  const known = made.get(key);
  if (known) return known;
  const making = keepFraming(store, source, box, which);
  made.set(key, making);
  making.catch(() => made.delete(key));
  return making;
}

async function keepFraming(store: Store, { projectId, still, aspect }: Source, box: Box, which: string): Promise<string> {
  const { width, height } = SHAPES[aspect];
  const file = await cropped(still, box, width / height);
  const { name, rights, workspace } = still.data;
  const facts = { sha256: await digest(file), name: `${name.replace(/\.\w+$/, "")}, ${which} framing.png`, mime: file.type, rights, workspace, origin: "render" as const, madeFrom: [still.id] };
  return store.api.upload(file, { ...facts, ...(projectId && { projectId }) });
}

/** A box is a part of the film's frame, and a still fills that frame before anything is cut from it. */
async function cropped({ data }: EntityOf<"asset">, { x, y, w, h }: Box, ratio: number): Promise<Blob> {
  const url = fullOf(data);
  if (!url) throw new Error("The still isn't ready yet.");
  const image = new Image();
  image.src = url;
  await image.decode();
  const canvas = document.createElement("canvas");
  const { naturalWidth: width, naturalHeight: height } = image;
  canvas.width = WIDE;
  canvas.height = Math.round((WIDE * h) / (w * ratio));
  const [wide, high] = width / height > ratio ? [height * ratio, height] : [width, width / ratio];
  const [left, top] = [(width - wide) / 2, (height - high) / 2];
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser can't cut out a framing.");
  context.drawImage(image, left + x * wide, top + y * high, w * wide, h * high, 0, 0, canvas.width, canvas.height);
  return new Promise((resolve, reject) => canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The framing came out empty."))), "image/png"));
}
