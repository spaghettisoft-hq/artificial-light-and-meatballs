import { ffprobe, type RunOptions } from "../tool.ts";
import { chooseRate, parseRate } from "./rate.ts";

export type Probe = {
  durationMs?: number;
  picture?: PictureFacts;
  hasSound: boolean;
  /** Of the first sound track. */
  channels?: number;
};

export type PictureFacts = {
  /** As a person sees it: turned upright, with square pixels. */
  width: number;
  height: number;
  fps: number;
  matrix: "bt709" | "bt601";
  highDynamicRange: boolean;
};

type RawStream = {
  codec_type?: string;
  codec_name?: string;
  channels?: number;
  width?: number;
  height?: number;
  sample_aspect_ratio?: string;
  r_frame_rate?: string;
  avg_frame_rate?: string;
  duration?: string;
  color_space?: string;
  color_transfer?: string;
  disposition?: { attached_pic?: number };
  side_data_list?: SideData;
};
type SideData = { rotation?: number }[];
type RawProbe = {
  streams?: RawStream[];
  format?: { duration?: string; format_name?: string };
  frames?: { side_data_list?: SideData }[];
};

export async function probe(file: string, options?: RunOptions): Promise<Probe> {
  const raw = (await ffprobe(["-show_streams", "-show_format", file], options)) as RawProbe;
  const streams = raw.streams ?? [];
  const picture = streams.find((one) => one.codec_type === "video" && !one.disposition?.attached_pic);
  const sound = streams.find((one) => one.codec_type === "audio");
  if (picture && /_pipe$|^image2$/.test(raw.format?.format_name ?? "")) {
    // A photo keeps which way up it is with its pixels, not in the file's header as a video does.
    const first = (await ffprobe(["-select_streams", "v:0", "-read_intervals", "%+#1", "-show_frames", file], options)) as RawProbe;
    picture.side_data_list = first.frames?.[0]?.side_data_list ?? [];
  }
  const seconds = Number(raw.format?.duration ?? picture?.duration);
  return {
    hasSound: sound !== undefined,
    ...(sound?.channels && { channels: sound.channels }),
    ...(Number.isFinite(seconds) && seconds > 0 && { durationMs: Math.round(seconds * 1000) }),
    ...(picture && { picture: pictureFacts(picture) }),
  };
}

function pictureFacts(stream: RawStream): PictureFacts {
  const { width: w = 0, height: h = 0, color_transfer: transfer = "", color_space: space } = stream;
  const pixel = parseRate(stream.sample_aspect_ratio?.replace(":", "/")) ?? 1;
  const turn = Math.abs(stream.side_data_list?.find((one) => one.rotation)?.rotation ?? 0) % 180;
  const wide = Math.round(w * pixel);
  const [width, height] = turn === 90 ? [h, wide] : [wide, h];
  return {
    width,
    height,
    fps: chooseRate(parseRate(stream.r_frame_rate), parseRate(stream.avg_frame_rate)),
    // Files that don't say follow the usual rule: small pictures are 601, large ones are 709.
    matrix: space === "bt709" || (!/^(smpte170m|bt470bg)$/.test(space ?? "") && Math.min(w, h) >= 720) ? "bt709" : "bt601",
    highDynamicRange: /^(smpte2084|arib-std-b67)$/.test(transfer),
  };
}
