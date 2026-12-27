// Effects on clips, from files to files: the real FFmpeg, the real process that draws, and the real graphics card where there
// is one. Without one the same tests go through the processor, and say so.
import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { after, before, describe, it } from "node:test";
import type { FxNode, FxPreview } from "../../apps/web/src/protocol/index.ts";
import { FileCache } from "../cache.ts";
import { TAG_BT709 } from "../media/filters.ts";
import { probe } from "../media/probe.ts";
import { countFrames } from "../media/proxy.ts";
import { cpuCompositor } from "../postfx/cpu.ts";
import { fxStackHash } from "../postfx/hash.ts";
import type { MatteOrder } from "../postfx/matte.ts";
import { matteGraph } from "../postfx/matte.ts";
import type { Pixels } from "../postfx/order.ts";
import { FxTrouble, type FxLost, type FxMade, type FxOptions, renderFx } from "../postfx/runner.ts";
import { artName, nodeName, planOf, type Setup, WHITE } from "../postfx/steps.ts";
import type { LogoTrack } from "../postfx/track/artifacts.ts";
import { readBase, readSource } from "../postfx/video.ts";
import { prepareOwn, ShaderTrouble } from "../postfx/wgsl.ts";
import { isGroupLeft, watchPrograms } from "../process.ts";
import { ffmpeg, ffprobe } from "../tool.ts";
import { scratch, withCoverFirst } from "./helpers.ts";
import { drifting, type SignFilm, signFrame } from "./moving-sign.ts";

const folder = await scratch();
const at = (name: string): string => join(folder, name);
const [CLIP, ART, OTHER, MATTE_FILE, STILL] = ["clip", "art", "other", "matte", "still"];
const SIZE = { width: 320, height: 180 };
const FRAMES = 48;

const take: FxNode = { id: "take", type: "source", assetId: CLIP };
const warm: FxNode = { id: "warm", type: "grade", input: "take", exposure: 0.5, contrast: 1.1, saturation: 0.6 };
const EVERY: Exclude<FxNode, { type: "source" }>[] = [
  { id: "warm", type: "grade", input: "take", exposure: 0.5, contrast: 1.1, saturation: 0.6 },
  { id: "one", type: "bloom", input: "take", threshold: 0.5, amount: 0.6, halation: 0.5, radius: 0.04 },
  { id: "one", type: "grain", input: "take", amount: 0.4, seed: 4_000_000_000 },
  { id: "one", type: "vignette", input: "take", amount: 0.8 },
  { id: "one", type: "colorSwap", input: "take", from: "#c02820", to: "#2050d0", tolerance: 0.1, softness: 0.1 },
  { id: "one", type: "steamSoften", input: "take", amount: 0.9, scale: 0.3, seed: 3, region: { x: 0.1, y: 0.1, w: 0.7, h: 0.7 } },
  { id: "one", type: "sparks", input: "take", count: 60, speed: 1, color: "#ffb347", glow: 0.6, seed: 9 },
  { id: "one", type: "blend", input: "take", over: "take", mode: "screen", amount: 0.8, region: { x: 0.1, y: 0.2, w: 0.6, h: 0.5 } },
  { id: "one", type: "logoRepair", input: "take", assetId: ART, pins: [{ frame: 0, corners: [[0.05, 0.1], [0.4, 0.2], [0.45, 0.8], [0.1, 0.7]] }], shading: 1, blur: 1, grain: 1 },
];

let hasGpu = false;
const programs: { child: ChildProcess; isGroup: boolean }[] = [];
watchPrograms((child, isGroup) => programs.push({ child, isGroup }));
after(() => watchPrograms(undefined));

/** A clip from pictures that are made here, with a tone. */
async function film(path: string, frames: number, draw: (frame: number) => Pixels, { hasSound = true } = {}): Promise<string> {
  const { width, height } = draw(0);
  const sound = hasSound ? ["-f", "lavfi", "-t", String(frames / 24), "-i", "sine=frequency=440:sample_rate=48000"] : [];
  const input = ["-f", "rawvideo", "-pix_fmt", "rgba", "-video_size", `${width}x${height}`, "-framerate", "24", "-i", "pipe:0"];
  await ffmpeg([...input, ...sound, "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv", "-c:v", "libx264", "-crf", "8", ...TAG_BT709, ...(hasSound ? ["-c:a", "aac"] : []), path], {
    feed: async (write) => {
      for (let frame = 0; frame < frames; frame++) await write(draw(frame).data);
    },
  });
  return path;
}

/** Red, green, gray and white, with a square that moves. */
function bars(frame: number): Pixels {
  const { width, height } = SIZE;
  const data = new Uint8Array(width * height * 4).fill(255);
  const colors = [[192, 40, 32], [40, 150, 60], [110, 110, 110], [235, 235, 230]];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const isSquare = Math.abs(x - 40 - frame * 5) < 12 && Math.abs(y - 90) < 12;
      const color = isSquare ? [250, 220, 60] : (colors[Math.floor((x / width) * 4)] ?? []);
      for (let part = 0; part < 3; part++) data[(y * width + x) * 4 + part] = color[part] ?? 0;
    }
  }
  return { width, height, data };
}

/** Every frame of a clip as red, green and blue. */
async function pixelsOf(path: string, from = 0, count = Number.POSITIVE_INFINITY): Promise<Uint8Array[]> {
  const { picture } = await probe(path);
  assert(picture);
  const raw = await ffmpeg(["-i", path, "-vf", `trim=start_frame=${from}${Number.isFinite(count) ? `:end_frame=${from + count}` : ""},scale=in_color_matrix=bt709:flags=accurate_rnd+full_chroma_int,format=rgb24`, "-fps_mode", "passthrough", "-f", "rawvideo", "-"]);
  const bytes = picture.width * picture.height * 3;
  return Array.from({ length: raw.length / bytes }, (_, index) => raw.subarray(index * bytes, (index + 1) * bytes));
}
const apart = (one: Uint8Array, other: Uint8Array): number => one.reduce((sum, value, index) => sum + Math.abs(value - (other[index] ?? 0)), 0) / one.length;
const colorAt = (pixels: Uint8Array, width: number, x: number, y: number): number[] => [...pixels.subarray((Math.round(y) * width + Math.round(x)) * 3, (Math.round(y) * width + Math.round(x)) * 3 + 3)];
const isNear = (one: readonly number[], other: readonly number[], far: number): boolean => one.every((value, part) => Math.abs(value - (other[part] ?? 0)) <= far);
const soundOf = async (path: string): Promise<string> => (await ffmpeg(["-i", path, "-map", "0:a", "-c", "copy", "-f", "md5", "-"])).toString();

const files = new Map<string, { path: string; mime: string }>();
type Asked = Partial<FxOptions> & { range?: [number, number]; preview?: FxPreview; isSilent?: boolean };
async function fix(nodes: FxNode[], { range, preview, isSilent, ...options }: Asked = {}): Promise<FxMade | FxLost> {
  const output = nodes.at(-1)?.id ?? "take";
  return renderFx({ stack: { nodes: nodes[0]?.type === "source" ? nodes : [take, ...nodes], output }, range, preview, files, ...(isSilent && { isSilent }) }, { folder: await mkdtemp(at("job-")), ...options });
}
async function made(nodes: FxNode[], asked?: Asked): Promise<FxMade> {
  const result = await fix(nodes, asked);
  assert(result.type === "made", JSON.stringify(result));
  return result;
}
const nobodyIsLeft = (): void => assert.deepEqual(programs.filter(({ child, isGroup }) => isGroup && child.pid && isGroupLeft(child.pid)), []);

before(async () => {
  files.set(CLIP, { path: await film(at("clip.mp4"), FRAMES, bars), mime: "video/mp4" });
  files.set(OTHER, { path: await film(at("other.mp4"), FRAMES, (frame) => ({ ...SIZE, data: bars(frame).data.map((one, index) => (index % 4 === 3 ? 255 : 255 - one)) }), { hasSound: false }), mime: "video/mp4" });
  await ffmpeg(["-f", "lavfi", "-i", "color=0x20c060:s=64x32", "-frames:v", "1", at("art.png")]);
  files.set(ART, { path: at("art.png"), mime: "image/png" });
  await ffmpeg(["-f", "lavfi", "-i", "color=black:s=320x180", "-vf", "drawbox=x=100:y=40:w=80:h=100:c=white:t=fill", "-frames:v", "1", at("matte.png")]);
  files.set(MATTE_FILE, { path: at("matte.png"), mime: "image/png" });
  await ffmpeg(["-i", at("clip.mp4"), "-frames:v", "1", at("still.png")]);
  files.set(STILL, { path: at("still.png"), mime: "image/png" });
  const { drawer, usedCpuFallback } = await made([warm], { range: [0, 1] });
  hasGpu = drawer.type === "gpu";
  assert.equal(usedCpuFallback, !hasGpu);
  console.log(`These effects are drawn by ${drawer.name}${drawer.why ? `, because: ${drawer.why}` : ""}.`);
});

describe("the name of a stack", () => {
  const stack = { nodes: [take, warm], output: "warm" };

  it("is the same however somebody wrote it down, and another for anything that changes a pixel", () => {
    const again = { output: "warm", nodes: [{ assetId: CLIP, type: "source", id: "take" }, { saturation: 0.6, contrast: 1.1, exposure: 0.5, input: "take", type: "grade", id: "warm" }] as FxNode[], ref: { number: 7 } };
    assert.equal(fxStackHash(again), fxStackHash(stack));
    assert.match(fxStackHash(stack), /^[0-9a-f]{64}$/);
    const others = [fxStackHash(stack, [0, 10]), fxStackHash(stack, [0, 11]), fxStackHash({ ...stack, output: "take" }), fxStackHash({ ...stack, nodes: [take, { ...warm, exposure: 0.6 } as FxNode] })];
    assert.equal(new Set([fxStackHash(stack), ...others]).size, 5);
  });
});

describe("the names of nodes", () => {
  it("can be anything, also what ALM calls its own pictures", async () => {
    // Each of these was once the name of a step, of a mask that isn't there, or of a piece of art.
    const odd = ["white", "wipe/", WHITE, "sys:wipe", artName(ART), `art/${ART}`, "a/bright", "a/glow-soft", "step:1:bright", "node:take", "__proto__", "constructor"];
    const nodes = (names: readonly string[]): FxNode[] => {
      const [first = "", second = "", third = ""] = names;
      return [
        { id: first, type: "source", assetId: STILL },
        { id: second, type: "grade", input: first, exposure: -4, contrast: 1, saturation: 0 },
        { id: third, type: "bloom", input: first, threshold: 0.3, amount: 0.8 },
        // Without a mask it is everywhere, whatever is called `white`.
        { id: "a", type: "blend", input: third, over: first, mode: "add", amount: 0.5 },
        { id: "b", type: "logoRepair", input: "a", assetId: ART, pins: [{ frame: 0, corners: [[0.1, 0.1], [0.5, 0.1], [0.5, 0.6], [0.1, 0.6]] }], shading: 0, blur: 0, grain: 0 },
      ];
    };
    const plain = await readFile((await made(nodes(["x", "y", "z"]))).path);
    for (let at = 0; at < odd.length; at += 3) {
      const names = odd.slice(at, at + 3);
      for (const device of [undefined, "cpu"] as const) {
        const one = await made(nodes(names), { ...(device && { device }) });
        if (!device || !hasGpu) assert.deepEqual(await readFile(one.path), plain, `${names} by ${one.drawer.type}`);
        else assert(apart(await readFile(one.path), await readFile((await made(nodes(["x", "y", "z"]), { device: "cpu" })).path)) === 0, `${names} by the processor`);
      }
    }
    const clip: FxNode[] = [{ id: "wipe/", type: "source", assetId: CLIP }, { ...warm, id: "sys:wipe", input: "wipe/" } as FxNode];
    const wipes = [await made(clip, { range: [0, 4], preview: "splitWipe" }), await made([warm], { range: [0, 4], preview: "splitWipe" })];
    const [one, other] = await Promise.all(wipes.map(({ path }) => pixelsOf(path)));
    assert.deepEqual(one, other);
  });

  it("never meet in a plan, however they are chosen", () => {
    const nodes: FxNode[] = [take, { ...EVERY[1], id: "step:1:bright" } as FxNode, { ...EVERY[6], id: "step:2:drawn", input: "step:1:bright" } as FxNode, { ...EVERY[5], id: WHITE, input: "step:2:drawn" } as FxNode];
    const setup: Setup = { nodes, output: WHITE, ...SIZE, fps: 24, first: 0, frames: 2, preview: "splitWipe", logos: {} };
    const { steps, brought } = planOf(setup, 0);
    const names = [WHITE, nodeName("take"), ...brought.keys(), ...steps.map(({ name }) => name)];
    assert.equal(new Set(names).size, names.length);
  });
});

describe("effects on a clip", () => {
  it("change only the frames they are for, and never the sound", async () => {
    const { path, mime, drawer } = await made([warm, { id: "dark", type: "vignette", input: "warm", amount: 0.7 }], { range: [12, 30] });
    assert.equal(mime, "video/mp4");
    const { streams } = (await ffprobe(["-count_frames", "-show_streams", path])) as { streams: Record<string, string>[] };
    const [video, sound] = streams;
    assert.deepEqual([video?.codec_name, video?.profile, video?.pix_fmt, video?.nb_read_frames, video?.width, video?.height], ["h264", "High", "yuv420p", "48", 320, 180]);
    assert.deepEqual([video?.color_space, video?.color_primaries, video?.color_transfer, video?.color_range, sound?.codec_name], ["bt709", "bt709", "bt709", "tv", "aac"]);
    const file = await readFile(path);
    assert(file.indexOf("moov") < file.indexOf("mdat"), "Its index is at the front.");
    assert.equal(await soundOf(path), await soundOf(at("clip.mp4")));
    const [then, now] = await Promise.all([pixelsOf(at("clip.mp4")), pixelsOf(path)]);
    assert.deepEqual([then.length, now.length], [FRAMES, FRAMES]);
    for (const [frame, pixels] of now.entries()) {
      const far = apart(pixels, then[frame] ?? new Uint8Array());
      assert(frame >= 12 && frame < 30 ? far > 15 : far < 1.2, `frame ${frame} is ${far.toFixed(2)} away (${drawer.name})`);
    }
    nobodyIsLeft();
  });

  it("are the same from the processor as from the graphics card, and the same every time", async (test) => {
    // A picture is stored as it is, so no encoder comes between the two.
    const still: FxNode = { id: "take", type: "source", assetId: STILL };
    const drawn = async (node: FxNode, device: "cpu" | "auto"): Promise<Uint8Array> => {
      const one = await made([still, node], { device });
      assert.equal(one.usedCpuFallback, device === "cpu");
      return ffmpeg(["-i", one.path, "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
    };
    const before = await ffmpeg(["-i", at("still.png"), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"]);
    for (const node of EVERY) {
      const cpu = await drawn(node, "cpu");
      assert.deepEqual(cpu, await drawn(node, "cpu"), node.type);
      assert(apart(cpu, before) > 0.3, `${node.type} does something`);
      if (!hasGpu) continue;
      const gpu = await drawn(node, "auto");
      const most = gpu.reduce((far, value, index) => Math.max(far, Math.abs(value - (cpu[index] ?? 0))), 0);
      console.log(`${node.type}: the card and the processor are ${apart(gpu, cpu).toFixed(3)} apart, and ${most} at most`);
      assert(apart(gpu, cpu) < 0.6 && most <= 6, node.type);
    }
    if (!hasGpu) test.diagnostic("There is no graphics card here to hold them against.");
  });

  it("give one color another one, and leave the light and all others alone", async () => {
    const pixels: Pixels = { width: 4, height: 1, data: Uint8Array.from([200, 40, 30, 255, 110, 24, 18, 255, 40, 150, 60, 255, 120, 120, 120, 255]) };
    const node: FxNode = { id: "blue", type: "colorSwap", input: "take", from: "#c8281e", to: "#1f6feb", tolerance: 0.08, softness: 0.05 };
    const setup = { nodes: [take, node], output: "blue", width: 4, height: 1, fps: 24, first: 0, frames: 1, preview: "normal", logos: {} } as const;
    const out = await cpuCompositor().draw(planOf({ ...setup, nodes: [...setup.nodes] }, 0), new Map([[nodeName("take"), pixels]]));
    const light = (from: Uint8Array, one: number): number => 0.2126 * (from[one * 4] ?? 0) + 0.7152 * (from[one * 4 + 1] ?? 0) + 0.0722 * (from[one * 4 + 2] ?? 0);
    for (const one of [0, 1]) {
      assert((out[one * 4 + 2] ?? 0) > (out[one * 4] ?? 0) + 40, `${out.subarray(one * 4, one * 4 + 3)} is blue`);
      assert(Math.abs(light(out, one) - light(pixels.data, one)) < 1.5, "as bright as before");
    }
    assert.deepEqual([...out.subarray(8)], [...pixels.data.subarray(8)]);
  });

  it("can be looked at before and after a line, and at half the speed", async () => {
    const wipe = await made([warm], { range: [10, 34], preview: "splitWipe" });
    const [then, now] = [await pixelsOf(at("clip.mp4"), 10, 24), await pixelsOf(wipe.path)];
    assert.equal(now.length, 24);
    // The line begins at one side and is at the other halfway through.
    const side = (pixels: Uint8Array | undefined, x: number): number[] => colorAt(pixels as Uint8Array, 320, x, 20);
    assert(isNear(side(now[0], 60), side(then[0], 60), 4), "Most of the first frame is before.");
    assert(!isNear(side(now[12], 60), side(then[12], 60), 12), "Most of the middle one is after.");
    assert(isNear(side(now[12], 310), side(then[12], 310), 4));
    const slow = await made([warm], { range: [10, 34], preview: "slowMo" });
    const { durationMs = 0, hasSound } = await probe(slow.path);
    assert.deepEqual([await countFrames(slow.path), Math.round(durationMs / 100), hasSound], [48, 20, true]);
    const slowed = await pixelsOf(slow.path);
    assert(apart(slowed[6] as Uint8Array, slowed[7] as Uint8Array) < apart(slowed[7] as Uint8Array, slowed[8] as Uint8Array), "Each frame is there twice.");
  });

  it("go onto a picture as well, and onto a clip that has to stay silent", async () => {
    const still: FxNode = { id: "take", type: "source", assetId: STILL };
    const picture = await made([still, warm]);
    assert.deepEqual([picture.mime, (await probe(picture.path)).picture?.width], ["image/png", 320]);
    await assert.rejects(made([still, warm], { preview: "slowMo" }), /This is a picture/);
    assert.equal((await probe((await made([warm], { isSilent: true, range: [0, 4] })).path)).hasSound, false);
  });

  it("are never over frames that aren't there, or files that nobody can read", async () => {
    await assert.rejects(fix([warm], { range: [40, 49] }), (error: Error) => error instanceof FxTrouble && /48 frames/.test(error.message));
    files.set("nothing", { path: at("clip.mp4.txt"), mime: "video/mp4" });
    await ffmpeg(["-f", "lavfi", "-i", "sine=d=1", at("sound.wav")]);
    files.set("nothing", { path: at("sound.wav"), mime: "audio/wav" });
    await assert.rejects(fix([{ id: "take", type: "source", assetId: "nothing" }, warm]), /can't read one of/);
  });
});

describe("a shader of somebody's own", () => {
  const shader = (source: string, uniforms?: Record<string, number>): FxNode => ({ id: "own", type: "wgsl", input: "take", source, ...(uniforms && { uniforms }) });
  const SWAP = "@group(0) @binding(0) var source: texture_2d<f32>;\nstruct Fx { amount: f32, size: vec2f }\n@group(0) @binding(2) var<uniform> fx: Fx;\n@fragment fn main(@builtin(position) at: vec4f) -> @location(0) vec4f {\n  let c = textureLoad(source, vec2i(at.xy), 0);\n  return vec4f(mix(c.rgb, c.bgr, fx.amount), 1.0);\n}";

  it("is read by two that don't know of each other, and neither lets out what it may not do", () => {
    assert.equal(prepareOwn({ source: SWAP, uniforms: { amount: 1 } }).reflection.entryPoints.length, 1);
    const refuse = (source: string, why: RegExp): void => assert.throws(() => prepareOwn({ source }), (error: Error) => error instanceof ShaderTrouble && why.test(error.message));
    refuse("@compute @workgroup_size(1) fn main() {}", /@compute/);
    refuse("@fragment fn main() -> @location(0) vec4f { loop {} return vec4f(1.0); }", /`loop` ends/);
    refuse("@group(0) @binding(0) var<storage, read_write> all: array<u32, 4>; @fragment fn main() -> @location(0) vec4f { return vec4f(1.0); }", /only/);
    refuse("@group(1) @binding(0) var source: texture_2d<f32>; @fragment fn main() -> @location(0) vec4f { return textureLoad(source, vec2i(0), 0); }", /and not `source`/);
    refuse("no shader at all", /@fragment/);
  });

  it("runs on the graphics card, or says that there is none", async () => {
    const own = [shader(SWAP, { amount: 1 })];
    await assert.rejects(made(own, { range: [0, 2], device: "cpu" }), (error: Error) => error instanceof FxTrouble && /needs a graphics card/.test(error.message));
    if (!hasGpu) return;
    const { path, usedCpuFallback } = await made(own, { range: [0, 2] });
    assert.equal(usedCpuFallback, false);
    const [[then], [now]] = [await pixelsOf(at("clip.mp4"), 0, 1), await pixelsOf(path, 0, 1)];
    assert(isNear(colorAt(now as Uint8Array, 320, 30, 20), colorAt(then as Uint8Array, 320, 30, 20).reverse(), 6), "Red and blue changed places.");
    // What only a compiler finds is said with its line, and before a frame is drawn.
    await assert.rejects(made([shader(SWAP.replace("c.bgr", "c.zzz.q"), { amount: 1 })]), (error: Error) => error instanceof FxTrouble && /^Line 6 of the shader/.test(error.message));
    // Its own numbers never stand in for those that every shader has.
    const named: FxNode = { id: "own", type: "wgsl", input: "take", source: SWAP, uniforms: { amount: 1, size: 7, time: 9 } };
    const [step] = planOf({ nodes: [take, named], output: "own", ...SIZE, fps: 24, first: 12, frames: 2, preview: "normal", logos: {} }, 0).steps;
    assert.deepEqual([step?.values.size, step?.values.time, step?.values.amount], [[320, 180], 0.5, 1]);
    assert.throws(() => prepareOwn({ source: SWAP, uniforms: { amount: 1, size: 7 } }), /has `size` already/);
    nobodyIsLeft();
  });
});

describe("the process that draws", () => {
  it("may read and not write, and hears nothing of anybody's keys", async () => {
    process.env.FAL_KEY = "not-for-a-shader";
    try {
      programs.length = 0;
      await made([warm], { range: [0, 1] });
      const child = programs.find(({ child: one }) => one.spawnargs.some((word) => /postfx.child/.test(word)))?.child;
      assert(child);
      assert(child.spawnargs.includes("--permission"));
      assert(!child.spawnargs.some((word) => /allow-(fs-write|child-process|worker|wasi)/.test(word)));
      // Nobody can ask a process that is over for its surroundings, so one with the same flags says what it can do.
      const { run } = await import("../tool.ts");
      const flags = child.spawnargs.slice(1).filter((word) => word.startsWith("--"));
      const tries = `const said = []; for (const go of [() => require("fs").writeFileSync(${JSON.stringify(at("x"))}, "x"), () => require("child_process").spawnSync("ls"), () => require("fs").readFileSync("/etc/hosts")]) { try { go(); said.push("did it"); } catch (error) { said.push(error.code); } } console.log(said.join());`;
      assert.equal((await run(process.execPath, [...flags, "-e", tries])).toString().trim(), "ERR_ACCESS_DENIED,ERR_ACCESS_DENIED,ERR_ACCESS_DENIED");
    } finally {
      delete process.env.FAL_KEY;
    }
  });

  it("is over with everybody else when somebody cancels", async () => {
    const stop = new AbortController();
    const job = fix(EVERY.slice(0, 2).map((node, index) => ({ ...node, id: `n${index}` })), { signal: stop.signal, device: "cpu", progress: (fraction) => fraction > 0.25 && stop.abort(new Error("He changed his mind.")) });
    await assert.rejects(job, /changed his mind/);
    nobodyIsLeft();
  });

  it("has one limit from the first look at the file on", async () => {
    let probes = 0;
    watchPrograms((child, isGroup) => {
      programs.push({ child, isGroup });
      // The first thing that is asked of the file never ends.
      if (probes++ === 0) child.kill("SIGSTOP");
    });
    const since = performance.now();
    await assert.rejects(fix([warm], { limitMs: 500 }), (error: Error) => error instanceof FxTrouble && /too long/.test(error.message));
    assert(performance.now() - since < 4_000);
    watchPrograms((child, isGroup) => programs.push({ child, isGroup }));
    nobodyIsLeft();
  });

  it("says that the disk or the clip was at fault, when it was", async () => {
    // FFmpeg can't write there, and the process that draws is the first to notice.
    const job = await mkdtemp(at("job-"));
    await mkdir(join(job, "fixed.mp4"));
    await assert.rejects(renderFx({ stack: { nodes: [take, warm], output: "warm" }, files }, { folder: job }), (error: Error) => error.name === "ToolError" && /FFmpeg stopped/.test(error.message));
    nobodyIsLeft();
  });

  it("is ended when it takes too long or gets nowhere", async () => {
    const heavy = [{ ...warm, id: "a" }, { ...EVERY[5], id: "b", input: "a" } as FxNode];
    const since = performance.now();
    await assert.rejects(fix(heavy, { device: "cpu", limitMs: 400 }), (error: Error) => error instanceof FxTrouble && /too long/.test(error.message));
    await assert.rejects(fix(heavy, { device: "cpu", stallMs: 1 }), (error: Error) => error instanceof FxTrouble && /getting anywhere/.test(error.message));
    assert(performance.now() - since < 8_000);
    nobodyIsLeft();
  });

  it("is started again without the graphics card when that one crashes", async () => {
    // While it looks for a card, which a bad driver doesn't survive either, and once it has begun to draw.
    for (const isEarly of hasGpu ? [true, false] : [true]) {
      let kills = 0;
      watchPrograms((child, isGroup) => {
        programs.push({ child, isGroup });
        if (kills > 0 || !child.spawnargs.some((word) => /postfx.child/.test(word))) return;
        kills++;
        void (isEarly ? once(child, "spawn") : once(child, "message")).then(() => child.kill("SIGSEGV"));
      });
      // All of the clip, so FFmpeg still has much to hand over, and breaks off as well. That is not what went wrong.
      const { usedCpuFallback, path } = await made([warm]);
      assert.deepEqual([kills, usedCpuFallback, await countFrames(path)], [1, true, FRAMES]);
      nobodyIsLeft();
    }
  });
});

describe("a logo on something that moves", () => {
  const sign: SignFilm = { width: 480, height: 270, frames: 30, place: drifting };
  const pinned = (frames: number[]) => frames.map((frame) => ({ frame, corners: drifting(frame).map(([x, y]) => [x, y]) as never }));
  const repair = (pins: number[], more: object = {}): FxNode => ({ id: "logo", type: "logoRepair", input: "take", assetId: ART, pins: pinned(pins), shading: 1, blur: 1, grain: 1, ...more });
  /** In front of a part of it, and later of all of it. */
  const hand: SignFilm["hand"] = (frame) => (frame >= 18 ? { x: 0.05, y: 0.05, w: 0.9, h: 0.9 } : { x: 0.26 + frame * 0.02, y: 0, w: 0.05, h: 1 });

  it("goes over the old one, moves along and stays behind a hand", async () => {
    files.set(CLIP, { path: await film(at("sign.mp4"), 16, (frame) => signFrame({ ...sign, hand }, frame)), mime: "video/mp4" });
    const cache = new FileCache(at("cache"));
    const started = performance.now();
    const { path } = await made([repair([2])], { cache });
    console.log(`a logo on 16 frames took ${Math.round(performance.now() - started)} ms`);
    const [then, now] = [await pixelsOf(at("sign.mp4")), await pixelsOf(path)];
    for (const frame of [0, 5, 10, 15]) {
      const [[ax, ay], , [cx, cy]] = drifting(frame);
      const spot = (u: number, v: number): [number, number] => [(ax + (cx - ax) * u) * 480, (ay + (cy - ay) * v) * 270];
      for (const [u, v] of [[0.12, 0.5], [0.9, 0.5], [0.85, 0.85]] as const) if (Math.abs(spot(u, v)[0] / 480 - 0.025 - (hand(frame)?.x ?? 0)) > 0.05) assert(isNear(colorAt(now[frame] as Uint8Array, 480, ...spot(u, v)), [32, 192, 96], 40), `frame ${frame} at ${u}, ${v}: ${colorAt(now[frame] as Uint8Array, 480, ...spot(u, v))}`);
      const { x, w } = hand(frame) ?? { x: 0, w: 0 };
      const inHand = [(x + w / 2) * 480, spot(0.5, 0.5)[1]] as const;
      assert(isNear(colorAt(now[frame] as Uint8Array, 480, ...inHand), colorAt(then[frame] as Uint8Array, 480, ...inHand), 24), `The hand in frame ${frame} is in front.`);
      assert(isNear(colorAt(now[frame] as Uint8Array, 480, 10, 10), colorAt(then[frame] as Uint8Array, 480, 10, 10), 6), "The wall is as it was.");
    }
    // Where it was is kept for the next time, and anybody can read it.
    const [kept, ...others] = await readdir(at("cache"));
    assert(kept && others.length === 0);
    const { tracker, frames } = JSON.parse(await readFile(join(at("cache"), kept), "utf8")) as LogoTrack;
    assert.deepEqual([tracker, frames.length], ["alm-flow", 16]);
    for (const { homography, confidence, matte, points, light, mesh } of frames) assert(homography.length === 9 && confidence > 0.6 && matte.length > 1000 && points.length > 8 && light.length === 81 && mesh.length === 162);
    programs.length = 0;
    await made([repair([2], { shading: 0.5 })], { cache });
    assert.equal(programs.filter(({ child }) => child.spawnargs.includes("track")).length, 0, "It isn't followed again for another shade.");
  });

  it("is never put where nobody can be sure of it: ALM names the frames and makes nothing", async () => {
    files.set(CLIP, { path: await film(at("covered.mp4"), 30, (frame) => signFrame({ ...sign, hand: (one) => (one >= 12 && one < 19 ? hand(18) : undefined) }, frame)), mime: "video/mp4" });
    const job = await mkdtemp(at("job-"));
    const result = await renderFx({ stack: { nodes: [take, repair([4])], output: "logo" }, files }, { folder: job });
    assert.deepEqual([result.type, result.type === "lost" && result.frames], ["lost", [12, 13, 14, 15, 16, 17, 18]]);
    assert.deepEqual((await readdir(job)).filter((name) => name.startsWith("fixed")), []);
    // Once the director has shown it there, his word counts.
    const shown = await fix([repair([4, 12, 13, 14, 15, 16, 17, 18])]);
    assert.equal(shown.type, "made");
    // Counted from the start of the clip, also when only a part of it gets effects.
    const part = await fix([repair([22])], { range: [15, 30] });
    assert.deepEqual(part.type === "lost" && part.frames, [15, 16, 17, 18]);
  });
});

describe("a part of another clip over this one", () => {
  const over = (more: object): FxNode[] => [{ id: "take", type: "source", assetId: "bars" }, { id: "paid", type: "source", assetId: OTHER }, { id: "matte", type: "source", assetId: MATTE_FILE }, { id: "both", type: "blend", input: "take", over: "paid", mode: "normal", amount: 1, ...more } as FxNode];

  it("leaves every sample outside of the matte exactly as it was", async () => {
    files.set("bars", { path: at("clip.mp4"), mime: "video/mp4" });
    const open = async (id: string) => {
      const file = files.get(id);
      return (file && (await readSource(file.path, file.mime))) ?? assert.fail();
    };
    const base = await readBase(await open("bars"));
    const orders: Partial<MatteOrder>[] = [{ matte: await open(MATTE_FILE) }, { region: { x: 0.25, y: 0.2, w: 0.5, h: 0.5 } }];
    for (const more of orders) {
      const { inputs, graph } = matteGraph({ base, over: await open(OTHER), matte: undefined, region: undefined, span: { from: 10, to: 20 }, ...more });
      const read = (args: string[]) => ffmpeg([...args, "-pix_fmt", "yuv420p", "-fps_mode", "passthrough", "-f", "rawvideo", "-"]);
      const [then, now] = await Promise.all([read(["-i", base.path]), read([...inputs, "-filter_complex", graph, "-map", "[out]"])]);
      assert.equal(now.length, then.length);
      const bytes = (320 * 180 * 3) / 2;
      let [inside, moved] = [0, 0];
      for (let index = 0; index < now.length; index++) {
        const [frame, place] = [Math.floor(index / bytes), index % bytes];
        const isLight = place < 320 * 180;
        const wide = isLight ? 320 : 160;
        const from = isLight ? place : (place - 320 * 180) % (160 * 90);
        const [x, y] = [((from % wide) * 320) / wide, (Math.floor(from / wide) * 320) / wide];
        const isIn = more.matte ? x >= 100 && x < 180 && y >= 40 && y < 140 : x >= 80 && x < 240 && y >= 36 && y < 126;
        if (frame >= 10 && frame < 20 && isIn) {
          inside++;
          if (now[index] !== then[index]) moved++;
        } else if (now[index] !== then[index]) assert.fail(`Sample ${from} of frame ${frame} changed.`);
      }
      assert(moved > inside * 0.5, "And inside of it there is the other one.");
    }
  });

  it("is there as much as its matte is bright, whether FFmpeg does it or the effects do", async () => {
    // Blue is dark and green is bright, and the first picture in the file is only its cover.
    await ffmpeg(["-f", "lavfi", "-i", "color=blue:s=160x180:r=24:d=2", "-f", "lavfi", "-i", "color=lime:s=160x180:r=24:d=2", "-filter_complex", "[0][1]hstack", "-c:v", "libx264", "-crf", "4", "-pix_fmt", "yuv444p", at("bare.mp4")]);
    await withCoverFirst(at("bare.mp4"), at("colors.mp4"));
    files.set("colors", { path: at("colors.mp4"), mime: "video/mp4" });
    const nodes = over({ mask: "matte" }).map((node) => (node.id === "matte" ? { ...node, assetId: "colors" } : node) as FxNode);
    const [plain, drawn] = [await made(nodes), await made([...nodes, { id: "end", type: "vignette", input: "both", amount: 0 }])];
    assert.equal(plain.drawer.name, "FFmpeg");
    const [then, one, other] = [await pixelsOf(at("clip.mp4"), 5, 1), await pixelsOf(plain.path, 5, 1), await pixelsOf(drawn.path, 5, 1)];
    for (const x of [40, 280]) {
      const [before, by, also] = [then, one, other].map((pixels) => colorAt(pixels[0] as Uint8Array, 320, x, 20)) as [number[], number[], number[]];
      assert(isNear(by, also, 6), `${by} and ${also} at ${x}`);
      const share = x === 40 ? 0.0722 : 0.7152;
      assert(isNear(by, before.map((value) => value + (255 - 2 * value) * share), 10), `${by} at ${x}, from ${before}`);
    }
  });

  it("goes the same way as any other effects, with the clip's own sound", async () => {
    const { path, mime } = await made(over({ mask: "matte" }), { range: [10, 20] });
    assert.deepEqual([mime, await countFrames(path), await soundOf(path)], ["video/mp4", FRAMES, await soundOf(at("clip.mp4"))]);
    const [then, now] = [await pixelsOf(at("clip.mp4"), 15, 1), await pixelsOf(path, 15, 1)];
    const color = (pixels: Uint8Array[], x: number): number[] => colorAt(pixels[0] as Uint8Array, 320, x, 60);
    assert(isNear(color(now, 30), color(then, 30), 4));
    assert(isNear(color(now, 140), color(then, 140).map((one) => 255 - one), 8), `${color(now, 140)}`);
    // Anything more than that is drawn, and looks the same.
    const drawn = await made([...over({ mask: "matte" }), { id: "end", type: "vignette", input: "both", amount: 0 }], { range: [10, 20] });
    assert(apart((await pixelsOf(drawn.path, 15, 1))[0] as Uint8Array, now[0] as Uint8Array) < 1.5);
  });
});
