import { cpuCompositor } from "../../../../../engines/postfx/cpu.ts";
import { artName, isArt, nodeName, planOf } from "../../../../../engines/postfx/steps.ts";
import type { LogoFrame } from "../../../../../engines/postfx/track/artifacts.ts";
import { moved, toCorners } from "../../../../../engines/postfx/track/homography.ts";
import type { FxNode, FxStack } from "../../protocol";
import { cornersAt, type Range } from "./fix";

/*
 * What he sees while he turns something: one frame, small, worked out in this page by the very steps that the worker takes for the
 * whole clip. A shader of his own is the exception, and only the graphics card runs that.
 */

/** Enough to judge a color or a glow by, and quick enough to follow a slider. */
export const LONGEST = 480;

export type Picture = { width: number; height: number; data: Uint8Array };
type Asked = { stack: Pick<FxStack, "nodes" | "output">; /** By their node, and the art by its file. */ pictures: ReadonlyMap<string, Picture>; frame: number; fps: number; range?: Range | undefined };

const compositor = cpuCompositor();

/** One frame with the effects on it. One outside of their `range` is as it was. */
export async function drawPreview({ stack: { nodes, output }, pictures, frame, fps, range }: Asked): Promise<Picture> {
  const base = nodes.find((node) => node.type === "source");
  const picture = base && pictures.get(base.id);
  if (!picture) throw new Error("There is no picture to put effects on.");
  if (range && (frame < range[0] || frame >= range[1])) return picture;
  const { width, height } = picture;
  const logos: Record<string, LogoFrame[]> = {};
  const has = new Set(pictures.keys());
  /** The picture that stands for each node, when that one can't be drawn here. */
  const instead = new Map<string, string>();
  const drawn = nodes.flatMap((node): FxNode[] => {
    if (node.type === "source") return [node];
    const at = (id: string): string => instead.get(id) ?? id;
    const input = at(node.input);
    const logo = node.type === "logoRepair" && has.has(artName(node.assetId)) ? roughly(node.pins, frame, picture) : undefined;
    if (logo) logos[node.id] = [logo];
    const canDraw = node.type === "wgsl" ? false : node.type === "logoRepair" ? logo !== undefined : node.type === "blend" ? has.has(node.over) : true;
    if (!canDraw) {
      instead.set(node.id, input);
      return [];
    }
    return [{ ...node, input }];
  });
  const plan = planOf({ nodes: drawn, output: instead.get(output) ?? output, width, height, fps, first: frame, frames: 1, preview: "normal", logos }, 0);
  const named = new Map([...pictures].map(([name, one]) => [isArt(name) ? name : nodeName(name), one]));
  return { width, height, data: await compositor.draw(plan, named) };
}

/** Where his pins have it. Its light and what is in front of it are only known once ALM has followed it through the clip. */
function roughly(pins: Parameters<typeof cornersAt>[0], frame: number, picture: Picture): LogoFrame | undefined {
  const homography = toCorners(cornersAt(pins, frame) ?? []);
  if (!homography) return undefined;
  const colors = [[0.02, 0.5], [0.98, 0.5], [0.5, 0.02], [0.5, 0.98]].map(([u = 0, v = 0]) => {
    const [x, y] = moved(homography, [u, v]);
    const at = (Math.min(picture.height - 1, Math.max(0, Math.floor(y * picture.height))) * picture.width + Math.min(picture.width - 1, Math.max(0, Math.floor(x * picture.width)))) * 4;
    return [...picture.data.subarray(at, at + 3)].map((one) => one / 255);
  });
  const usual = [0, 1, 2].map((part) => colors.reduce((sum, color) => sum + (color[part] ?? 0), 0) / colors.length);
  return {
    frame, homography, confidence: 1, mesh: Array.from({ length: 162 }, () => 0), light: Array.from({ length: 81 }, () => 1),
    plate: Array.from({ length: 81 }, () => usual).flat(), blur: 0, grain: 0, matte: btoa("ÿ".repeat(4096)), points: [],
  };
}
