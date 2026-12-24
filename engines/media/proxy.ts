import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { ffmpeg, ffprobe, type RunOptions } from "../tool.ts";
import { EXACT, evenFrames, fitInside, TAG_BT709, toBt709, toStandardRange } from "./filters.ts";
import type { PictureFacts } from "./probe.ts";

/** Long side of an ordinary proxy. */
const REVIEW_SIZE = 1280;
/** The proxy of a silent-only clip is the only copy anything may show, so it keeps its detail. */
const KEEP_SIZE = 1920;

/** Fills in silence when the sound starts after the picture. A browser drops such a gap and plays early. */
const FROM_ZERO = "aresample=async=1:first_pts=0";

export type ProxyOptions = RunOptions & { silent: boolean };

/**
 * An H.264 copy that Safari can scrub: a key frame every half second, no reordered frames, and the
 * index at the front. The sound keeps its loudness.
 */
export async function makeProxy(
  source: string,
  target: string,
  facts: PictureFacts,
  { silent, ...options }: ProxyOptions,
): Promise<{ frames: number }> {
  const { width, height } = fitInside(facts.width, facts.height, silent ? KEEP_SIZE : REVIEW_SIZE);
  const filters = [
    evenFrames(facts),
    ...toStandardRange(facts),
    `scale=${width}:${height}:flags=${EXACT}:${toBt709(facts)}`,
    "setsar=1",
    "format=yuv420p",
  ];
  const gop = String(Math.max(1, Math.round(facts.fps / 2)));
  // The original of a silent-only clip is never served, and neither are its bytes under another name.
  // A file can't hold its own hash, so a copy that names its source never equals it.
  const mark = silent ? ["-metadata", `comment=Silent copy of ${await hashOf(source)}`] : [];
  await ffmpeg(
    [
      "-i", source, "-map", "0:V:0",
      ...(silent ? ["-an"] : ["-map", "0:a:0?", "-af", FROM_ZERO, "-c:a", "aac", "-b:a", "160k"]),
      "-sn", "-dn", "-map_metadata", "-1", "-map_chapters", "-1", ...mark,
      "-vf", filters.join(","),
      "-c:v", "libx264", "-preset", "veryfast", "-crf", silent ? "17" : "21",
      "-profile:v", "high", "-bf", "0", "-g", gop, "-keyint_min", gop, "-sc_threshold", "0",
      ...TAG_BT709, "-movflags", "+faststart", target,
    ],
    options,
  );
  return { frames: await countFrames(target, options) };
}

/** Exact for files this engine wrote, where one packet is one frame. */
export async function countFrames(file: string, options?: RunOptions): Promise<number> {
  const raw = (await ffprobe(["-select_streams", "v:0", "-count_packets", "-show_entries", "stream=nb_read_packets", file], options)) as {
    streams?: { nb_read_packets?: string }[];
  };
  return Number(raw.streams?.[0]?.nb_read_packets ?? 0);
}

async function hashOf(path: string): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash);
  return hash.digest("hex");
}
