import type { FxNode, FxPreview, FxStack } from "../../apps/web/src/protocol/index.ts";
import type { LogoFrame } from "./track/artifacts.ts";

export type Size = { width: number; height: number };
/** Pixels from top left to bottom right, four bytes each: red, green, blue and how solid it is. */
export type Pixels = Size & { data: Uint8Array };

/** What the process that draws is told. It reads frames from its input, and writes one for each to its output. */
export type FxOrder = Size & {
  fps: number;
  /** The first frame it gets, counted from the start of the clip. Grain, steam and sparks go by it. */
  first: number;
  frames: number;
  nodes: FxNode[];
  output: string;
  /** The files behind the `source` nodes, in the order in which their pictures lie below each other in what it reads. */
  sources: string[];
  /** Pictures that go onto something, as raw pixels in a file. */
  art: Record<string, Size & { path: string }>;
  /** Where each logo is, by its node: a file with a `LogoFrame` for each frame. */
  logos: Record<string, string>;
  preview: FxPreview;
  /** `cpu` leaves the graphics card alone, also when there is one. */
  device: "auto" | "cpu";
};

/** What the process that follows a logo is told. It reads small frames, three bytes for each pixel, and writes a `LogoTrack`. */
export type TrackOrder = Size & { frames: number; first: number; tracker: string; pins: { frame: number; corners: [number, number][] }[] };

/** `why` is what kept the graphics card from doing it, for the log. */
export type Drawer = { type: "gpu" | "cpu"; name: string; why?: string };
/** What the processes say while they work. A `why` is a sentence for the director when the `kind` is `order`. */
export type FromChild =
  | { type: "ready"; drawer: Drawer }
  | { type: "frame"; at: number }
  | { type: "done" }
  /** `input` when not all frames came, and `output` when nobody took its answer. Then whoever is on that side knows more. */
  | { type: "failed"; kind: "order" | "gpu" | "input" | "output" | "other"; why: string };

export type LogoFrames = readonly LogoFrame[];

/** Only the nodes that the result needs, still in their order. */
export function liveNodes({ nodes, output }: Pick<FxStack, "nodes" | "output">, inputsOf: (node: FxNode) => string[]): FxNode[] {
  const needed = new Set([output]);
  const live: FxNode[] = [];
  for (const node of nodes.toReversed()) {
    if (!needed.has(node.id)) continue;
    live.unshift(node);
    for (const id of inputsOf(node)) needed.add(id);
  }
  return live;
}
