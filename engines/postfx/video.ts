// Clips on their way in and out. Only the frames that get effects are taken apart. All others go from the clip straight into the
// new one, and its sound is copied as it is, byte for byte.
import { EXACT, evenFrames, TAG_BT709, toBt709, toStandardRange } from "../media/filters.ts";
import { type PictureFacts, probe } from "../media/probe.ts";
import { rateText } from "../media/rate.ts";
import { ffprobe, run, type RunOptions, tool } from "../tool.ts";
import type { Size } from "./order.ts";

export type Source = { path: string; isImage: boolean; picture: PictureFacts };
export type Base = Source & Size & { /** Of the whole clip. 1 for a picture. */ frames: number; hasSound: boolean; canCopySound: boolean };
export type Span = { from: number; /** The first frame after it. */ to: number };

/** What every player opens. Close to what went in, because it may go through this again. */
const H264 = ["-c:v", "libx264", "-profile:v", "high", "-preset", "medium", "-crf", "16", "-pix_fmt", "yuv420p", ...TAG_BT709];
/** The sounds that an MP4 can hold and everybody can play. */
const COPIED = /^(aac|mp3|ac3|eac3|alac|opus)$/;
/** One clock for all of them, so that frame 7 of one meets frame 7 of the other. */
const CLOCK = "settb=1/1000000";

const onClock = (fps: number): string => `${CLOCK},setpts=round(N/(${rateText(fps)})*1000000)`;

export async function readSource(path: string, mime: string, options?: RunOptions): Promise<Source | undefined> {
  const { picture } = await probe(path, options);
  return picture && { path, isImage: mime.startsWith("image/"), picture };
}

export async function readBase(source: Source, options?: RunOptions): Promise<Base> {
  const { width, height } = source.picture;
  const size = { width: width - (width % 2), height: height - (height % 2) };
  if (source.isImage) return { ...source, ...size, frames: 1, hasSound: false, canCopySound: false };
  const { streams = [] } = (await ffprobe(["-select_streams", "a", "-show_entries", "stream=codec_name", source.path], options)) as { streams?: { codec_name?: string }[] };
  return { ...source, ...size, frames: await countEven(source, options), hasSound: streams.length > 0, canCopySound: streams.every(({ codec_name = "" }) => COPIED.test(codec_name)) };
}

/** How many frames the clip has on the even grid by which everything in ALM counts them. */
async function countEven({ path, picture }: Source, options?: RunOptions): Promise<number> {
  const said = await run(tool("ffmpeg"), ["-nostdin", "-loglevel", "error", "-nostats", "-progress", "pipe:1", "-i", path, "-map", "0:V:0", "-vf", evenFrames(picture), "-f", "null", "-"], options);
  return Number([...said.toString("utf8").matchAll(/^frame=\s*(\d+)/gm)].at(-1)?.[1] ?? 0);
}

/** Opens a clip a second before a frame, on its own grid, and says which one that frame is then. */
function openAt({ path, picture: { fps } }: Source, frame: number): { input: string[]; first: number } {
  const seek = Math.max(0, frame - Math.ceil(fps));
  return { input: [...(seek > 0 ? ["-ss", (seek / fps).toFixed(6)] : []), "-i", path], first: frame - seek };
}

type Shape = Size & { /** Fills the frame, and what is too much is cut off. */ isCover?: boolean };

const shaped = ({ picture, isImage }: Source, { width, height, isCover }: Shape, toYuv = false): string[] => [
  ...toStandardRange(picture),
  "scale=iw*sar:ih,setsar=1",
  // A picture says by itself what its colors mean.
  `scale=${width}:${height}:flags=${EXACT}${isImage ? "" : `:${toYuv ? toBt709(picture) : `in_color_matrix=${picture.highDynamicRange ? "bt709" : picture.matrix}`}`}${isCover ? ":force_original_aspect_ratio=increase" : ""}`,
  ...(isCover ? [`crop=${width}:${height}`] : []),
  "setsar=1",
];

type Reading = Size & { /** The first one is what it is about. The others play along with it, frame by frame, and hold their last one. */ sources: readonly [Source, ...Source[]]; fps: number; span: Span; format: "rgba" | "rgb24" };

/** Reads the frames of a span out of all of them at once, below each other in one tall picture, as bare pixels. */
export function reading({ sources, width, height, fps, span: { from, to }, format }: Reading): string[] {
  const inputs: string[] = [];
  const chains = sources.map((source, index) => {
    const count = to - from;
    if (source.isImage) {
      inputs.push("-i", source.path);
      return `[${index}:v:0]${[...shaped(source, { width, height, isCover: index > 0 }), `format=${format}`, `tpad=stop_mode=clone:stop=${count}`, `trim=end_frame=${count}`, onClock(fps)].join(",")}[s${index}]`;
    }
    const { input, first } = index === 0 ? openAt(source, from) : { input: ["-i", source.path], first: from };
    inputs.push(...input);
    const grid = index === 0 ? evenFrames(source.picture) : `fps=${rateText(fps)}:start_time=0`;
    // One that is over by then still has its last frame.
    const late = index === 0 ? [] : [`tpad=stop_mode=clone:stop=${to}`];
    return `[${index}:V:0]${[grid, ...late, `trim=start_frame=${first}:end_frame=${first + count}`, ...shaped(source, { width, height, isCover: index > 0 }), `format=${format}`, `tpad=stop_mode=clone:stop=${count}`, `trim=end_frame=${count}`, onClock(fps)].join(",")}[s${index}]`;
  });
  const all = sources.map((_, index) => `[s${index}]`).join("");
  const graph = [...chains, sources.length > 1 ? `${all}vstack=inputs=${sources.length}:shortest=1[out]` : "[s0]null[out]"];
  return ["-nostdin", "-loglevel", "error", ...inputs, "-filter_complex", graph.join(";"), "-map", "[out]", "-fps_mode", "passthrough", "-f", "rawvideo", "-pix_fmt", format, "pipe:1"];
}

/** FFmpeg's encoder goes by what the frames say of themselves, and those that came as bare pixels say nothing. */
export const SAYS_BT709 = "setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv";

/** What comes back from the effects, on its way into the new clip. */
const drawn = ({ width, height }: Size, fps: number): string[] => ["-f", "rawvideo", "-pix_fmt", "rgba", "-video_size", `${width}x${height}`, "-framerate", rateText(fps), "-i", "pipe:0"];
const FROM_RGB = "scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int,setsar=1,format=yuv420p";
/** Without a number of frames, because FFmpeg would then leave out the end of a sound that is a little longer than the picture. */
export const finish = (fps: number, target: string): string[] => [
  ...H264, "-g", String(Math.max(1, Math.round(fps * 2))), "-r", rateText(fps), "-map_metadata", "-1", "-map_chapters", "-1", "-movflags", "+faststart", target,
];

export type Writing = { base: Base; span: Span; target: string; isSilent: boolean };

/** The whole clip again, with the frames of the span in their place. */
export function writing({ base, span, target, isSilent }: Writing): string[] {
  const { width, height, frames, path, picture, hasSound, canCopySound } = base;
  const { fps } = picture;
  const after = openAt(base, span.to);
  const plain = [...shaped(base, { width, height }, true), "format=yuv420p", onClock(fps)].join(",");
  const parts = [
    ...(span.from > 0 ? [`[1:V:0]${evenFrames(picture)},trim=end_frame=${span.from},${plain}[before]`] : []),
    `[0:v]${FROM_RGB},${onClock(fps)}[drawn]`,
    ...(span.to < frames ? [`[2:V:0]${evenFrames(picture)},trim=start_frame=${after.first},${plain}[after]`] : []),
  ];
  const names = [...(span.from > 0 ? ["[before]"] : []), "[drawn]", ...(span.to < frames ? ["[after]"] : [])];
  const graph = [...parts, `${names.join("")}concat=n=${names.length}:v=1:a=0,${onClock(fps)},${SAYS_BT709}[out]`];
  const sound = hasSound && !isSilent ? ["-map", "1:a", ...(canCopySound ? ["-c:a", "copy"] : ["-c:a", "aac", "-b:a", "320k"])] : ["-an"];
  return ["-nostdin", "-loglevel", "error", "-y", ...drawn(base, fps), "-i", path, ...(span.to < frames ? after.input : []), "-filter_complex", graph.join(";"), "-map", "[out]", ...sound, ...finish(fps, target)];
}

/** Only the span, to look at: as it is, or at half its speed. */
export function review({ base, span, target, isSilent }: Writing, isSlow: boolean): string[] {
  const { fps } = base.picture;
  const count = span.to - span.from;
  const [start, length] = [span.from / fps, count / fps].map((seconds) => seconds.toFixed(6)) as [string, string];
  const slow = isSlow ? `,setpts=2*PTS,fps=${rateText(fps)}:start_time=0,tpad=stop_mode=clone:stop=2,trim=end_frame=${count * 2}` : "";
  const sound = base.hasSound && !isSilent ? ["-map", "1:a:0", ...(isSlow ? ["-af", "atempo=0.5"] : []), "-c:a", "aac", "-b:a", "192k", "-t", ((count / fps) * (isSlow ? 2 : 1)).toFixed(6)] : ["-an"];
  const graph = `[0:v]${FROM_RGB},${onClock(fps)}${slow},${SAYS_BT709}[out]`;
  return ["-nostdin", "-loglevel", "error", "-y", ...drawn(base, fps), "-ss", start, "-t", length, "-i", base.path, "-filter_complex", graph, "-map", "[out]", ...sound, ...finish(fps, target)];
}

export const still = ({ width, height }: Size, target: string): string[] => ["-nostdin", "-loglevel", "error", "-y", ...drawn({ width, height }, 25), "-frames:v", "1", "-pix_fmt", "rgba", "-update", "1", target];

/** Whether every player opens it, and it has every frame it should. */
export async function checkClip(path: string, frames: number, options?: RunOptions): Promise<void> {
  const { streams = [] } = (await ffprobe(["-select_streams", "v:0", "-count_packets", "-show_entries", "stream=codec_name,profile,pix_fmt,color_space,color_primaries,color_transfer,color_range,nb_read_packets", path], options)) as { streams?: Record<string, string>[] };
  const [found] = streams;
  const wanted = { codec_name: "h264", profile: "High", pix_fmt: "yuv420p", color_space: "bt709", color_primaries: "bt709", color_transfer: "bt709", color_range: "tv", nb_read_packets: String(frames) };
  const wrong = Object.entries(wanted).find(([name, value]) => found?.[name] !== value);
  if (wrong) throw new Error(`The clip came out with ${wrong[0]} ${found?.[wrong[0]]} instead of ${wrong[1]}.`);
}
