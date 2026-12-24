import type { DataOf } from "../../protocol";

type Caption = NonNullable<DataOf<"cut">["captions"]>[number];

/** Letters a second that most people can read while they watch. */
const READING_SPEED = 17;
const LEAST_SECONDS = 1.2;

/** Gives each caption the time it takes to read, as far as the next one allows. */
export const readable = (captions: readonly Caption[], fps: number, end: number): Caption[] => captions.map((caption, index) => legible(caption, captions[index + 1]?.at ?? end, fps));

export function legible(caption: Caption, until: number, fps: number): Caption {
  const wanted = Math.ceil(Math.max(LEAST_SECONDS, caption.text.length / READING_SPEED) * fps);
  return { ...caption, frames: Math.max(1, Math.min(until - caption.at, Math.max(caption.frames, wanted))) };
}
