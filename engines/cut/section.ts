import type { Segment, VideoPicture } from "../../apps/web/src/film/index.ts";
import { EXACT, evenFrames, TAG_BT709, toBt709, toStandardRange } from "../media/filters.ts";
import type { PictureFacts } from "../media/probe.ts";
import { countFrames } from "../media/proxy.ts";
import { rateText } from "../media/rate.ts";
import { ffmpeg, type RunOptions } from "../tool.ts";
import type { PlacedOverlay } from "./page/api.ts";
import type { CardLook } from "../../apps/web/src/player/cards/look.ts";
import type { FaceFile, Stage } from "./stage.ts";

export type Quality = "review" | "master";
export type Look = { width: number; height: number; fps: number; quality: Quality };
export type SourceFile = { path: string; mime: string; picture?: PictureFacts | undefined };

export type SectionJob = {
  segment: Segment;
  look: Look;
  /** The file behind the picture, when it has one. */
  source: SourceFile | undefined;
  /** The mark on a brand's card. */
  logo?: SourceFile | undefined;
  font?: SourceFile | undefined;
  overlays: readonly PlacedOverlay[];
  /** How the brand sets its words. */
  words?: CardLook | undefined;
  faces?: readonly FaceFile[];
};

const ENCODE: Record<Quality, string[]> = {
  review: ["-preset", "veryfast", "-crf", "19"],
  master: ["-preset", "medium", "-crf", "14"],
};

/**
 * Every section is encoded with the same settings, starts on a key frame and refers to nothing
 * outside itself. So sections join without encoding again, and one can change alone.
 */
export function encoderArgs({ fps, quality }: Look): string[] {
  const top = Number(rateText(fps).split("/")[0]);
  return [
    "-an", "-c:v", "libx264", ...ENCODE[quality], "-profile:v", "high", "-pix_fmt", "yuv420p",
    "-bf", "0", "-g", String(Math.round(fps * 2)), "-threads", "4", ...TAG_BT709,
    "-r", rateText(fps), "-video_track_timescale", String(top < 1000 ? top * 512 : top),
  ];
}

export async function renderSection(job: SectionJob, target: string, { stage, ...options }: RunOptions & { stage: Stage }): Promise<void> {
  const { segment, look, source, logo, font, overlays, words, faces } = job;
  const { picture, frames } = segment;
  const { fps } = look;
  const finish = ["-map", "[out]", ...encoderArgs(look), "-frames:v", String(frames), target];
  // Pictures from the browser stop coming once they stop changing, and FFmpeg holds the last one.
  const drawn = ["-f", "image2pipe", "-c:v", "png", "-framerate", rateText(fps), "-i", "pipe:0"];
  const isClip = picture.type === "video";
  if (isClip && !source?.picture) throw new Error("A clip in this cut has no picture to show.");
  const clip = isClip && source?.picture ? readClip(picture, frames, look, source.path, source.picture) : undefined;

  if (clip && overlays.length === 0) {
    await ffmpeg([...clip.input, "-filter_complex", `[0:V:0]${clip.filters.join(",")},format=yuv420p[out]`, ...finish], options);
  } else {
    const graph = clip
      ? [`[0:V:0]${clip.filters.join(",")},format=yuv420p[clip]`, `[1:v]${TO_VIDEO},format=yuva420p[over]`, "[clip][over]overlay=eof_action=repeat,format=yuv420p[out]"]
      : [`[0:v]${TO_VIDEO},tpad=stop_mode=clone:stop=${frames},trim=end_frame=${frames},setsar=1,format=yuv420p[out]`];
    await stage.use(look, async (easel) => {
      if (isClip) await easel.show({ overlays, fps, ...(words && { look: words }) }, undefined, undefined, undefined, faces);
      else await easel.show({ picture, overlays, fps, ...(words && { look: words }) }, source, logo, font, faces);
      await ffmpeg([...(clip?.input ?? []), ...drawn, "-filter_complex", graph.join(";"), ...finish], {
        ...options,
        feed: async (write) => {
          for await (const png of easel.frames(frames)) {
            options.signal?.throwIfAborted();
            await write(png);
          }
        },
      });
    });
  }
  const made = await countFrames(target, options);
  if (made !== frames) throw new Error(`A section came out ${made} frames long instead of ${frames}.`);
}

const TO_VIDEO = "scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int";

/** Reads exactly the frames the player would show, whatever rate the file has. */
function readClip(
  { in: start, fit, hold, focus = { x: 0.5, y: 0.5 } }: VideoPicture,
  frames: number,
  { width, height, fps }: Look,
  path: string,
  facts: PictureFacts,
): { input: string[]; filters: string[] } {
  const ratio = facts.fps / fps;
  const first = Math.floor(start * ratio + 1e-6);
  // Start a second early, on the file's own grid, so uneven phone footage lands on the same frames
  // as the proxy, which read the file from its beginning.
  const seek = Math.max(0, first - Math.ceil(facts.fps));
  const { width: w, height: h } = { width, height };
  const shape = `scale=${w}:${h}:flags=${EXACT}:force_divisible_by=2:${toBt709(facts)}`;
  return {
    input: [...(seek > 0 ? ["-ss", (seek / facts.fps).toFixed(6)] : []), "-i", path],
    filters: [
      evenFrames(facts),
      `trim=start_frame=${first - seek}${hold ? `:end_frame=${first - seek + 1}` : ""}`,
      ...(hold ? ["setpts=PTS-STARTPTS"] : onFilmGrid(first, start, facts.fps, fps)),
      // The film has already decided where clips end. This only covers a file cut short.
      `tpad=stop_mode=clone:stop=${frames}`,
      `trim=end_frame=${frames}`,
      `setpts=N/(${rateText(fps)})/TB`,
      ...toStandardRange(facts),
      "scale=iw*sar:ih,setsar=1",
      ...(fit === "cover"
        ? [`${shape}:force_original_aspect_ratio=increase`, `crop=${w}:${h}:(iw-ow)*${focus.x}:(ih-oh)*${focus.y}`]
        : [`${shape}:force_original_aspect_ratio=decrease`, `pad=${w}:${h}:(ow-iw)*${focus.x}:(oh-ih)*${focus.y}:black`]),
      "setsar=1",
    ],
  };
}

/** Film frame n shows the file's frame floor((in + n) * fileFps / filmFps), as the player does. */
function onFilmGrid(first: number, start: number, fileFps: number, filmFps: number): string[] {
  if (Math.abs(fileFps - filmFps) < 1e-3) return ["setpts=PTS-STARTPTS"];
  const seconds = `(N+${first})/(${rateText(fileFps)})-${start}/(${rateText(filmFps)})`;
  // A hair early, so a frame that is due exactly now is not one frame late from rounding.
  return ["settb=1/1000000", `setpts=round((${seconds})*1000000)-100`, `fps=${rateText(filmFps)}:start_time=0:round=up`];
}
