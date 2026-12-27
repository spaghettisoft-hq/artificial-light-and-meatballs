// Puts a part of another clip over a clip, where a matte is bright. It is how something that the director paid for goes into a take
// without the rest of that take changing: outside of the matte every sample goes into the encoder as it came out of the clip.
import { type FxNodeOf, type FxStack, fxFiles } from "../../apps/web/src/protocol/engine.ts";
import { EXACT, evenFrames, toBt709, toStandardRange } from "../media/filters.ts";
import { rateText } from "../media/rate.ts";
import { type Base, finish, SAYS_BT709, type Source, type Span } from "./video.ts";

export type MatteOrder = {
  base: Base;
  /** What somebody made for it. It plays along with the clip, frame by frame. */
  over: Source;
  /** Bright where `over` is shown: a picture, or a clip that plays along as well. */
  matte: Source | undefined;
  /** The part of the picture in which it is shown at all. */
  region: FxNodeOf<"blend">["region"];
  span: Span;
  target: string;
  isSilent: boolean;
};

/** The only effect of a stack, when that is one clip over another. Then nothing has to be taken apart into red, green and blue. */
export function matteIn({ nodes, output }: Pick<FxStack, "nodes" | "output">): { base: string; over: string; matte: string | undefined; region: MatteOrder["region"] } | undefined {
  const last = nodes.find(({ id }) => id === output);
  if (last?.type !== "blend" || last.mode !== "normal" || last.amount !== 1 || (last.mask === undefined && last.region === undefined)) return undefined;
  const file = (id: string | undefined): string | undefined => {
    const node = nodes.find((one) => one.id === id);
    return node?.type === "source" ? node.assetId : undefined;
  };
  const [base, over, matte] = [file(last.input), file(last.over), file(last.mask)];
  // Another first picture would decide how long it is.
  if (!base || !over || base !== fxFiles(nodes)[0] || (last.mask !== undefined && !matte)) return undefined;
  return { base, over, matte, region: last.region };
}

/** The most that an edge of a region is soft, as a share of the picture's height. */
const SOFT = 0.012;

/** What FFmpeg gets. `maskedmerge` gives back the first picture's own sample wherever the matte is 0, in brightness and in color. */
export function matteGraph({ base, over, matte, region, span }: Omit<MatteOrder, "target" | "isSilent">): { inputs: string[]; graph: string } {
  const { width, height, frames, picture } = base;
  const { fps } = picture;
  const grid = `fps=${rateText(fps)}:start_time=0`;
  const hold = `tpad=stop_mode=clone:stop=${frames},trim=end_frame=${frames}`;
  const clock = `settb=1/1000000,setpts=round(N/(${rateText(fps)})*1000000)`;
  const cover = `scale=iw*sar:ih,setsar=1,scale=${width}:${height}:flags=${EXACT}:force_original_aspect_ratio=increase`;
  const alongside = (one: Source): string[] => (one.isImage ? [] : [grid]);
  const plain = [evenFrames(picture), ...toStandardRange(picture), "scale=iw*sar:ih,setsar=1", `scale=${width}:${height}:flags=${EXACT}:${toBt709(picture)}`, "setsar=1", "format=yuv420p", clock];
  const isNow = `gte(n,${span.from})*lt(n,${span.to})`;
  const parts = [
    `[0:V:0]${plain.join(",")}[base]`,
    `[1:V:0]${[...alongside(over), ...toStandardRange(over.picture), `${cover}${over.isImage ? ":out_color_matrix=bt709:out_range=tv" : `:${toBt709(over.picture)}`}`, `crop=${width}:${height}`, "setsar=1", "format=yuv420p", hold, clock].join(",")}[over]`,
  ];
  if (region) {
    const soft = Math.max(1, Math.round(height * SOFT));
    const [x, y, w, h] = [region.x * width, region.y * height, region.w * width, region.h * height].map(Math.round) as [number, number, number, number];
    // Dark at its own edge and bright a little further in, so nothing outside of it is ever touched.
    const near = `min(min(X-${x},${x + w - 1}-X),min(Y-${y},${y + h - 1}-Y))`;
    parts.push(`color=black:s=${width}x${height}:r=${rateText(fps)},trim=end_frame=1,format=gray,geq=lum='255*clip(${near}/${soft},0,1)',${hold},${clock}[region]`);
  }
  // As bright as it looks, the same as for an effect that goes by a mask. FFmpeg's own way from color to gray weighs them as old television did.
  if (matte) {
    parts.push(
      `[2:V:0]${[...alongside(matte), cover, `crop=${width}:${height}`, "format=gbrp", "extractplanes=r+g+b"].join(",")}[red][green][blue]`,
      `[red][green][blue]mix=inputs=3:weights='2126 7152 722':scale=0.0001,${hold},${clock}[shape]`,
    );
  }
  const shape = matte && region ? "both" : matte ? "shape" : "region";
  if (matte && region) parts.push("[shape][region]blend=all_mode=multiply[both]");
  // Three matte planes, because the color of a picture is half as large as its light. A color sample is only touched where all four pixels around it may be.
  parts.push(
    `[${shape}]split[light][dark]`,
    `[dark]erosion,scale=${width / 2}:${height / 2}:flags=area,split[u][v]`,
    "[light][u][v]mergeplanes=0x001020:yuv420p[where]",
    `[base]split[keep][under]`,
    `[under][over][where]maskedmerge[merged]`,
    `[keep][merged]overlay=format=yuv420:eof_action=pass:enable='${isNow}',format=yuv420p,${SAYS_BT709}[out]`,
  );
  return { inputs: ["-i", base.path, "-i", over.path, ...(matte ? ["-i", matte.path] : [])], graph: parts.join(";") };
}

export function matteArgs(order: MatteOrder): string[] {
  const { base, target, isSilent } = order;
  const { fps } = base.picture;
  const { inputs, graph } = matteGraph(order);
  const sound = base.hasSound && !isSilent ? ["-map", "0:a", ...(base.canCopySound ? ["-c:a", "copy"] : ["-c:a", "aac", "-b:a", "320k"])] : ["-an"];
  return [...inputs, "-filter_complex", graph, "-map", "[out]", ...sound, ...finish(fps, target)];
}
