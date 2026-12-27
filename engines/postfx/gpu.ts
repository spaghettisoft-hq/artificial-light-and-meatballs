// The graphics card, through WebGPU: Dawn on Metal, Vulkan or Direct3D.
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { effect, frame, init, sampler, target, texture } from "vgpu/node";
import { prepareShader } from "@vgpu/wgsl/prepare";
import type { Compositor } from "./cpu.ts";
import { wgslOf } from "./kernels.ts";
import type { Drawer, Pixels, Size } from "./order.ts";
import { lastUses, type Plan, type Step, WHITE } from "./steps.ts";
import { type Prepared, prepareOwn, ShaderTrouble } from "./wgsl.ts";

type Gpu = Awaited<ReturnType<typeof init>>;
type Target = ReturnType<typeof target>;
type Effect = ReturnType<typeof effect>;
type Texture = ReturnType<typeof texture>;

/** Eight bits would show steps in a dark sky once a few effects have been over it. */
const BETWEEN = "rgba16float";

/**
 * Where Dawn is for this system: in the `webgpu` package, and nowhere else. Without that name, vgpu would look for one on the
 * internet when the package has none, and ALM never fetches a program behind anybody's back.
 */
function dawn(): string | undefined {
  const { platform, arch } = process;
  const name = `${platform}-${platform === "darwin" ? "universal" : arch}.dawn.node`;
  const path = join(dirname(createRequire(import.meta.url).resolve("webgpu")), "dist", name);
  return existsSync(path) ? path : undefined;
}

export type OpenGpu = { gpu: Gpu; drawer: Drawer };

/** The graphics card, or why there is none. A processor that plays one is no graphics card, but it runs shaders. */
export async function openGpu(): Promise<OpenGpu | { why: string }> {
  try {
    const path = dawn();
    if (!path) return { why: `There is no WebGPU for ${process.platform} on ${process.arch}.` };
    process.env.VGPU_DAWN_BINARY = path;
    const gpu = await init({ powerPreference: "high-performance" });
    return { gpu, drawer: { type: gpu.adapter.type, name: gpu.adapter.name } };
  } catch (error) {
    return { why: error instanceof Error ? error.message : String(error) };
  }
}

/** Works the steps out there. The first frame sets everything up, and the others only bring new pictures and numbers. */
export function gpuCompositor(gpu: Gpu): Compositor {
  const samp = sampler(gpu, { magFilter: "linear", minFilter: "linear" });
  const textures = new Map<string, Texture>();
  const effects = new Map<string, { effect: Effect; into: Target; fields: ReadonlySet<string>; gets: ReadonlySet<string> }>();
  let result: { effect: Effect; into: Target } | undefined;
  let trouble: Error | undefined;
  gpu.onError((error) => (trouble ??= error));
  void gpu.lost.then(({ reason, message }) => (trouble ??= new Error(`The graphics card is gone (${reason}): ${message}`)));

  const write = (name: string, { width, height, data }: Pixels): void => {
    let known = textures.get(name);
    const isNew = !known;
    if (!known) {
      known = texture(gpu, { kind: "2d", size: [width, height], format: "rgba8unorm", usage: ["texture_binding", "copy_dst"] });
      textures.set(name, known);
    }
    // The art is the same in every frame.
    if (isNew || !name.startsWith("art/")) gpu.gpu.queue.writeTexture({ texture: known.gpu }, data as Uint8Array<ArrayBuffer>, { bytesPerRow: width * 4 }, [width, height]);
  };

  async function setUp(plan: Plan): Promise<void> {
    const free: { into: Target; size: string }[] = [];
    const sizeOf = ({ width, height }: Size): string => `${width}x${height}`;
    const uses = lastUses(plan);
    const made = new Map<string, Target>();
    const shaders = new Map<string, Prepared>();
    for (const [index, step] of plan.steps.entries()) {
      const place = free.findIndex(({ size }) => size === sizeOf(step));
      const into = place === -1 ? target(gpu, { size: [step.width, step.height], format: BETWEEN }) : (free.splice(place, 1)[0]?.into as Target);
      made.set(step.name, into);
      const prepared = step.does === "own" ? await compiled(gpu, step) : (shaders.get(step.does) ?? prepareShader(wgslOf(step.does), step.does));
      if (step.does !== "own") shaders.set(step.does, prepared);
      const gets = new Set(prepared.reflection.bindings.map(({ name }) => name));
      const fields = new Set(prepared.reflection.bindings.flatMap(({ struct }) => struct?.members.map(({ name }) => name) ?? []));
      const pictures = Object.fromEntries(step.takes.map((name, at) => [step.does === "own" ? "source" : `t${at}`, made.get(name)?.color ?? textures.get(name)]));
      const set = Object.fromEntries(Object.entries({ ...pictures, samp, fx: only(step, fields) }).filter(([name]) => gets.has(name)));
      const drawn = effect(gpu, prepared, { set, label: step.name });
      await drawn.compile(into);
      effects.set(step.name, { effect: drawn, into, fields, gets });
      for (const name of uses[index] ?? []) {
        const over = made.get(name);
        const size = plan.steps.find((one) => one.name === name);
        if (over && size) free.push({ into: over, size: sizeOf(size) });
      }
    }
    const last = made.get(plan.result)?.color ?? textures.get(plan.result);
    const { width, height } = plan.steps.at(-1) ?? sizeIn(textures.get(plan.result));
    const into = target(gpu, { size: [width, height], format: "rgba8unorm" });
    const copy = effect(gpu, prepareShader("@group(0) @binding(0) var made: texture_2d<f32>; @fragment fn main(@builtin(position) at: vec4f) -> @location(0) vec4f { return textureLoad(made, vec2i(floor(at.xy)), 0); }", "result"), { set: { made: last } });
    await copy.compile(into);
    result = { effect: copy, into };
  }

  return {
    async draw(plan, pictures) {
      if (!textures.has(WHITE)) write(WHITE, { width: 1, height: 1, data: new Uint8Array(4).fill(255) });
      for (const [name, pixels] of [...pictures, ...plan.brought]) write(name, pixels);
      if (!result) await setUp(plan);
      for (const step of plan.steps) {
        const known = effects.get(step.name);
        if (known?.gets.has("fx")) known.effect.set({ fx: only(step, known.fields) });
      }
      frame(gpu, (each) => {
        for (const { name } of plan.steps) {
          const known = effects.get(name);
          if (known) each.pass(known.into, known.effect);
        }
        if (result) each.pass(result.into, result.effect);
      });
      if (!result) throw new Error("Nothing was set up.");
      const pixels = await result.into.color.read({ mipLevel: 0, region: "all" });
      if (trouble) throw trouble;
      return pixels;
    },
    close: () => gpu.dispose(),
  };
}

const only = ({ values }: Step, fields: ReadonlySet<string>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(values).flatMap(([name, value]) => (fields.has(name) ? [[name, inFours(value)]] : [])));

/** A long list is one of colors or places, four numbers each. */
function inFours(value: number | readonly number[]): number | readonly number[] | number[][] {
  if (typeof value === "number" || value.length <= 4) return value;
  return Array.from({ length: value.length / 4 }, (_, at) => value.slice(at * 4, at * 4 + 4));
}

const sizeIn = (one: Texture | undefined): Size => {
  const [width = 1, height = 1] = one?.size ?? [];
  return { width, height };
};

/** What the compiler says comes before anything runs, and in words about the director's own lines. */
async function compiled(gpu: Gpu, { node }: Extract<Step, { does: "own" }>): Promise<Prepared> {
  const prepared = prepareOwn(node);
  gpu.gpu.pushErrorScope("validation");
  const { messages } = await gpu.gpu.createShaderModule({ code: node.source }).getCompilationInfo();
  await gpu.gpu.popErrorScope();
  const wrong = messages.find(({ type }) => type === "error");
  if (wrong) throw new ShaderTrouble(`Line ${wrong.lineNum} of the shader: ${(wrong.message.split("\n")[0] ?? "").slice(0, 300)}`);
  return prepared;
}
