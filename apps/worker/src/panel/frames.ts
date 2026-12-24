import { join } from "node:path";
import { TO_JPEG } from "../../../../engines/media/filters.ts";
import { bringLabelFont } from "../../../../engines/media/label.ts";
import { ffmpeg } from "../../../../engines/tool.ts";
import type { EntityOf } from "../../../web/src/protocol/index.ts";
import { placed, type Section, timecode } from "../crew/timing.ts";
import type { Snapshot } from "../snapshot.ts";

const COLUMNS = 4;
const ROWS = 3;
const MOST = 6 * COLUMNS * ROWS;
/** At least one frame this often. */
const EVERY_SECONDS = 2;
const AT_ONCE = 6;

export type Range = { start: number; end: number };

/**
 * The parts nobody outside may see: the director's personal clips, and anything ALM can't account for.
 * A finished render has lost where its pictures came from, so this asks the cut it was made from.
 */
export function privateRanges(now: Snapshot, cut: EntityOf<"cut">): Range[] {
  return placed(cut.data.sections).filter(({ section }) => !now.mayShowSection(section, [cut.id])).map(({ start, end }) => ({ start, end }));
}

/** Which frames to look at: the middle of every shot, and enough in between to follow the story. */
export function pickFrames({ total, fps, sections, hidden }: { total: number; fps: number; sections: readonly Section[]; hidden: readonly Range[] }): number[] {
  const middles = placed(sections).map(({ start, end }) => Math.floor((start + end) / 2));
  const step = Math.max(EVERY_SECONDS * fps, total / MOST);
  const steady = Array.from({ length: Math.ceil(total / step) }, (_, index) => Math.floor(index * step));
  const all = [...new Set([...middles, ...steady, total - 1])].sort((a, b) => a - b);
  const shown = all.filter((frame) => frame >= 0 && frame < total && !hidden.some(({ start, end }) => frame >= start && frame < end));
  if (shown.length <= MOST) return shown;
  return Array.from({ length: MOST }, (_, index) => shown[Math.round((index * (shown.length - 1)) / (MOST - 1))] ?? 0);
}

type SheetRequest = { video: string; frames: readonly number[]; fps: number; folder: string; signal: AbortSignal };

/** Contact sheets, twelve frames on each, every frame with its time under it. */
export async function makeSheets({ video, frames, fps, folder, signal }: SheetRequest): Promise<string[]> {
  const pictureOf = (index: number): string => join(folder, `frame-${String(index).padStart(3, "0")}.jpg`);
  const font = await bringLabelFont(folder);
  for (let from = 0; from < frames.length; from += AT_ONCE) {
    await Promise.all(
      frames.slice(from, from + AT_ONCE).map((frame, index) => {
        const label = timecode(frame, fps).replaceAll(":", "\\:");
        const filters = `scale=480:270:force_original_aspect_ratio=decrease:${TO_JPEG},pad=480:300:(ow-iw)/2:0:black,drawtext=fontfile=${font}:text='${label}':fontcolor=white:fontsize=20:x=(w-tw)/2:y=275`;
        // FFmpeg gives the first frame at or after a time. Half a frame early, so rounding can't skip one.
        return ffmpeg(["-ss", (Math.max(0, frame - 0.5) / fps).toFixed(4), "-i", video, "-frames:v", "1", "-vf", filters, "-q:v", "4", pictureOf(from + index)], { signal, cwd: folder });
      }),
    );
  }
  const perSheet = COLUMNS * ROWS;
  return Promise.all(
    Array.from({ length: Math.ceil(frames.length / perSheet) }, async (_, sheet) => {
      const path = join(folder, `sheet-${sheet}.jpg`);
      const count = Math.min(perSheet, frames.length - sheet * perSheet);
      const from = ["-start_number", String(sheet * perSheet), "-i", join(folder, "frame-%03d.jpg")];
      await ffmpeg([...from, "-vf", `tile=${COLUMNS}x${Math.ceil(count / COLUMNS)}:nb_frames=${count}:padding=6`, "-frames:v", "1", "-q:v", "4", path], { signal });
      return path;
    }),
  );
}
