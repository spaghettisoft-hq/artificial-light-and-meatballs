// Turns a stack of effects into small steps, the same ones for the graphics card and for the processor.
import type { FxNode, FxNodeOf } from "../../apps/web/src/protocol/index.ts";
import { type KernelName, MODES, type Values } from "./kernels.ts";
import type { FxOrder, LogoFrames, Pixels, Size } from "./order.ts";
import { drawSparks, rgbOf } from "./sparks.ts";
import { GRID, isUsable, MATTE } from "./track/artifacts.ts";
import { back } from "./track/homography.ts";

/** `takes` are the names of pictures: of a source, of something brought in for this frame, or of a step before it. */
export type Step = Size & { name: string; takes: string[]; values: Values } & ({ does: KernelName } | { does: "own"; node: FxNodeOf<"wgsl"> });
/** The pictures brought in for this frame, by their names, and what is done with them. */
export type Plan = { brought: Map<string, Pixels>; steps: Step[]; result: string };

/*
 * Whoever wrote the stack calls its nodes what they like, also `white` or `wipe`. So each kind of name begins in a way of its own: `node:`
 * for the picture of a node, `step:` for one on the way there, and `sys:` for what is ALM's.
 */
/** What the picture of a node is called. */
export const nodeName = (id: string): string => `node:${id}`;
/** What a mask is that isn't there: everywhere. */
export const WHITE = "sys:white";
const WIPE = "sys:wipe";
const ART = "sys:art:";
const EVERYWHERE = { corner: [-1, -1], area: [3, 3] } as const;

export type Setup = Pick<FxOrder, "nodes" | "output" | "width" | "height" | "fps" | "first" | "frames" | "preview"> & { logos: Readonly<Record<string, LogoFrames>> };
/** What a picture of the art is called. */
export const artName = (assetId: string): string => `${ART}${assetId}`;
/** The art is the same in every frame. */
export const isArt = (name: string): boolean => name.startsWith(ART);

/** All the steps for one frame, counted from the first that has effects. There are always the same ones, with other numbers in them. */
export function planOf(setup: Setup, index: number): Plan {
  const { nodes, output, width, height, fps, preview } = setup;
  const plan: Plan = { brought: new Map(), steps: [], result: nodeName(output) };
  for (const [place, node] of nodes.entries()) if (node.type !== "source") new Maker(setup, plan, { id: node.id, place }, index).make(node);
  if (preview === "splitWipe") {
    // From one side to the other and back, in four seconds or once through a short clip.
    const turn = Math.min(4 * fps, setup.frames);
    const line = 0.5 - 0.42 * Math.cos((2 * Math.PI * index) / turn);
    const base = nodes.find((node) => node.type === "source")?.id ?? output;
    plan.steps.push({ name: WIPE, does: "wipe", width, height, takes: [nodeName(base), nodeName(output)], values: { line, thick: Math.max(1, width / 960) / width } });
    plan.result = WIPE;
  }
  return plan;
}

class Maker {
  private readonly setup: Setup;
  private readonly plan: Plan;
  /** The node, and which one of them it is. */
  private readonly node: { id: string; place: number };
  private readonly index: number;

  constructor(setup: Setup, plan: Plan, node: { id: string; place: number }, index: number) {
    this.setup = setup;
    this.plan = plan;
    this.node = node;
    this.index = index;
  }

  /** What a picture on the way to this node is called. */
  private on(part: string): string {
    return `step:${this.node.place}:${part}`;
  }

  private get frame(): number {
    return this.setup.first + this.index;
  }

  private get seconds(): number {
    return this.frame / this.setup.fps;
  }

  private step(part: string, does: KernelName, takes: string[], values: Values, size: Size = this.setup): string {
    const name = part ? this.on(part) : nodeName(this.node.id);
    this.plan.steps.push({ name, does, takes, values, width: size.width, height: size.height });
    return name;
  }

  /** The same picture, blurred by a share of its height. It is made smaller first, so a wide blur costs no more than a narrow one. */
  private blurred(part: string, from: string, share: number): string {
    const { width, height } = this.setup;
    const wide = Math.min(190, Math.max(1, share * height));
    const times = wide <= 24 ? 2 : wide <= 48 ? 4 : wide <= 96 ? 8 : 16;
    const small = { width: Math.max(1, Math.ceil(width / times)), height: Math.max(1, Math.ceil(height / times)) };
    const down = this.step(`${part}-down`, "down", [from], { step: [1 / width, 1 / height], taps: times / 2 }, small);
    return this.soften(part, down, wide / times, small);
  }

  private soften(part: string, from: string, sigma: number, size: Size): string {
    const across = this.step(`${part}-across`, "blur", [from], { step: [1 / size.width, 0], sigma }, size);
    return this.step(`${part}-soft`, "blur", [across], { step: [0, 1 / size.height], sigma }, size);
  }

  make(node: Exclude<FxNode, { type: "source" }>): void {
    const { width, height } = this.setup;
    const input = nodeName(node.input);
    const mask = "mask" in node && node.mask !== undefined ? nodeName(node.mask) : WHITE;
    switch (node.type) {
      case "grade":
        this.step("", "grade", [input], { exposure: node.exposure, contrast: node.contrast, saturation: node.saturation });
        return;
      case "bloom": {
        const { radius = 0.02, halation = 0 } = node;
        const bright = this.step("bright", "bright", [input], { threshold: node.threshold });
        const glow = this.blurred("glow", bright, Math.max(0.002, radius));
        const halo = halation > 0 ? this.blurred("halo", bright, Math.max(0.006, radius * 2)) : glow;
        this.step("", "bloom", [input, glow, halo], { amount: node.amount, halation });
        return;
      }
      case "grain":
        this.step("", "grain", [input], { amount: node.amount, seed: node.seed, frame: this.frame });
        return;
      case "vignette":
        this.step("", "vignette", [input], { amount: node.amount });
        return;
      case "blend":
        this.step("", "blend", [input, nodeName(node.over), mask], { mode: MODES.indexOf(node.mode), amount: node.amount, soft: 0.01, ...inRegion(node.region) });
        return;
      case "colorSwap":
        this.step("", "colorSwap", [input, mask], { from_color: rgbOf(node.from), to_color: rgbOf(node.to), tolerance: node.tolerance, softness: node.softness });
        return;
      case "steamSoften": {
        const soft = this.blurred("near", input, 0.006 + node.scale * 0.05);
        const clouds = this.step("clouds", "clouds", [], { scale: [width / height / node.scale, 1 / node.scale], time: this.seconds, seed: node.seed }, { width: Math.ceil(width / 4), height: Math.ceil(height / 4) });
        this.step("", "steam", [input, soft, clouds, mask], { amount: node.amount, ...inRegion(node.region) });
        return;
      }
      case "sparks": {
        const drawn = this.on("drawn");
        this.plan.brought.set(drawn, { width, height, data: drawSparks(node, this.seconds, { width, height }) });
        this.step("", "light", [input, drawn, this.blurred("glow", drawn, 0.012)], { glow: node.glow });
        return;
      }
      case "logoRepair":
        this.logo(node);
        return;
      case "wgsl": {
        // His own numbers come first, so none of them can take the place of these.
        const values = { ...node.uniforms, time: this.seconds, frame: this.frame, progress: this.setup.frames > 1 ? this.index / (this.setup.frames - 1) : 0, size: [width, height] };
        this.plan.steps.push({ name: nodeName(node.id), does: "own", node, takes: [input], values, width, height });
        return;
      }
      default: {
        const _exhaustive: never = node;
        throw new Error(`Nobody knows ${JSON.stringify(_exhaustive)}.`);
      }
    }
  }

  private logo(node: FxNodeOf<"logoRepair">): void {
    const found = this.setup.logos[node.id]?.[this.index];
    if (!found || found.frame !== this.frame) throw new Error(`Nobody knows where ${node.id} is in frame ${this.frame}.`);
    const home = back(found.homography);
    // It would lie over the whole picture, or nowhere. Such a frame has to be told to the director long before this.
    if (!home || !isUsable(found)) throw new Error(`${node.id} was lost in frame ${this.frame}.`);
    const matte = this.on("matte");
    // The page draws with this too, and has no `Buffer`.
    const bytes = Uint8Array.from(atob(found.matte), (one) => one.charCodeAt(0));
    const data = new Uint8Array(MATTE * MATTE * 4).fill(255);
    if (node.occlusion !== false) for (let at = 0; at < MATTE * MATTE; at++) data.fill(bytes[at] ?? 255, at * 4, at * 4 + 3);
    this.plan.brought.set(matte, { width: MATTE, height: MATTE, data });
    const cells = Array.from({ length: GRID * GRID }, (_, at) => at);
    // What is far away has a smaller number for how far, so all of them are turned the same way round.
    const middle = home[6] * found.homography[2] + home[7] * found.homography[5] + home[8];
    const sign = middle < 0 ? -1 : 1;
    const part = (row: number): number[] => [0, 1, 2].map((column) => (home[row * 3 + column] ?? 0) * sign);
    this.step("", "logo", [nodeName(node.input), artName(node.assetId), matte], {
      home_a: part(0), home_b: part(1), home_c: part(2), size: [this.setup.width, this.setup.height], blur: found.blur * node.blur, shading: node.shading, grain: found.grain * node.grain, frame: this.frame,
      plate: cells.flatMap((at) => [found.plate[at * 3] ?? 0, found.plate[at * 3 + 1] ?? 0, found.plate[at * 3 + 2] ?? 0, found.light[at] ?? 1]),
      mesh: cells.flatMap((at) => [found.mesh[at * 2] ?? 0, found.mesh[at * 2 + 1] ?? 0, 0, 0]),
    });
  }
}

const inRegion = (region: { x: number; y: number; w: number; h: number } | undefined): { corner: readonly number[]; area: readonly number[] } =>
  region ? { corner: [region.x, region.y], area: [region.w, region.h] } : EVERYWHERE;

/** For each step, the pictures of steps that nobody needs after it, so their room can be used again. */
export function lastUses({ steps, result }: Pick<Plan, "steps" | "result">): string[][] {
  const made = new Set(steps.map(({ name }) => name));
  const seen = new Set([result]);
  return steps
    .toReversed()
    .map(({ name, takes }) => {
      const over = [...new Set([...takes, name])].filter((one) => made.has(one) && !seen.has(one));
      for (const one of over) seen.add(one);
      return over;
    })
    .toReversed();
}
