import type { DataOf } from "../protocol";
import { formatTimecode } from "../ui/Timecode";

/** "48.6 MB" */
export function sizeText(bytes: number): string {
  if (bytes < 1000) return `${bytes} bytes`;
  const units = ["KB", "MB", "GB"];
  let value = bytes / 1000;
  let unit = 0;
  while (value >= 999.5 && unit < units.length - 1) {
    value /= 1000;
    unit += 1;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

/** "2:18", for sound and for places where frames would be noise. */
export function clockText(ms: number): string {
  const seconds = Math.floor(ms / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** Film time for a clip, a clock for sound, nothing for a still. */
export function lengthText({ media, frames, fps, durationMs }: DataOf<"asset">): string {
  if (media === "video" && frames !== undefined && fps !== undefined) return formatTimecode(frames, fps);
  return durationMs === undefined ? "" : clockText(durationMs);
}

/** "PDF", from the name first, because servers are vague about types. */
export function typeText({ name, mime }: Pick<DataOf<"asset">, "name" | "mime">): string {
  const extension = /\.([a-z0-9]{1,5})$/i.exec(name)?.[1];
  return (extension ?? mime.split("/")[1]?.replace(/^(x-|vnd\.)/, "") ?? "file").toUpperCase();
}

/** A file's name without its extension, for a caption. */
export const bareName = (name: string): string => name.replace(/(?<=.)\.[a-z0-9]{2,5}$/i, "");
