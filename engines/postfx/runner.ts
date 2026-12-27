// Makes a picture or a clip with its effects, from files to a file. FFmpeg takes the frames apart, a process of its own draws
// on them, and FFmpeg puts them together again, all three at once. However that goes, all of them are gone when this settles.
import type { ChildProcess } from "node:child_process";
import { createRequire } from "node:module";
import { readFile, realpath, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { type FxNode, type FxNodeOf, type FxPreview, type FxStack, fxFiles, fxInputs, MOST_FX_FRAMES } from "../../apps/web/src/protocol/engine.ts";
import { type FileCache, keyOf } from "../cache.ts";
import { fitInside } from "../media/filters.ts";
import { killTree, passedOn, rmWithRetry, spawnSafe } from "../process.ts";
import { onlyInBundle, shipped } from "../shipped.ts";
import { ffmpeg, tool, ToolError, yieldToSpeech } from "../tool.ts";
import { FX_ENGINE, fxStackHash } from "./hash.ts";
import { matteArgs, matteIn } from "./matte.ts";
import { type Drawer, type FromChild, type FxOrder, liveNodes, type TrackOrder } from "./order.ts";
import { lostIn, type LogoTrack } from "./track/artifacts.ts";
import { type Base, checkClip, readBase, reading, readSource, review, type Source, type Span, still, writing } from "./video.ts";

/** The longest side of a picture. */
const LONGEST_SIDE = 3840;
/** A logo is followed in small frames. More detail finds no better place, and takes much longer. */
const TRACKED_SIDE = 640;
/** The most room that those may take, in bytes. */
const MOST_TRACKED = 384 * 1024 * 1024;
const LARGEST_ART = 2048;
/** Raise this when a `LogoTrack` says something else than before. */
const TRACK = 2;
/** How sure ALM has to be of where a logo is, when the director doesn't say. */
const SURE = 0.6;
/** Everything that has nothing to do with how long it is: starting, and compiling shaders. */
const START_MS = 60_000;
/** What a million pixels take for each effect, without a graphics card on a slow machine. */
const STEP_MS = 4_000;
const LONGEST_MS = 3_600_000;
/** Until it is known how long the clip is. Counting the frames of a long one takes a while. */
const LOOK_MS = 600_000;
/** Nothing that works is quiet for longer than this and the time that one frame may take. */
const STALL_MS = 60_000;

/** It can't be made as it is. `message` is a plain sentence. */
export class FxTrouble extends Error {
  override name = "FxTrouble";
}
/** The graphics card gave up. */
class GpuGaveUp extends Error {}

export type FxRequest = {
  stack: Pick<FxStack, "nodes" | "output">;
  range?: readonly [number, number] | undefined;
  preview?: FxPreview | undefined;
  /** The files that the stack names. */
  files: ReadonlyMap<string, { path: string; mime: string }>;
  /** It gets no sound, whatever the clip has. */
  isSilent?: boolean;
};

export type FxOptions = {
  /** An empty folder for this one. What it makes is in there. */
  folder: string;
  signal?: AbortSignal | undefined;
  progress?: ((fraction: number, message: string) => void) | undefined;
  /** Keeps where a logo is in each frame, by everything that decides it. */
  cache?: FileCache | undefined;
  /** How long all of it may take, and how long nothing may happen. */
  limitMs?: number;
  stallMs?: number;
  /** `cpu` leaves the graphics card alone. Without it, `ALM_FX_DEVICE` says so, for a driver that draws nonsense. */
  device?: "auto" | "cpu";
};

export type FxMade = { type: "made"; path: string; mime: "video/mp4" | "image/png"; hash: string; drawer: Drawer; usedCpuFallback: boolean };
export type FxLost = { type: "lost"; hash: string; /** Where nobody can be sure enough of the logo. */ frames: number[] };

export async function renderFx(request: FxRequest, options: FxOptions): Promise<FxMade | FxLost> {
  options.signal?.throwIfAborted();
  const { stack: { nodes: all, output }, range, preview = "normal", files, isSilent = false } = request;
  const hash = fxStackHash(request.stack, range);
  const [baseId, ...more] = fxFiles(all);
  if (!baseId) throw new FxTrouble("There is no picture or clip to put effects on.");
  const nodes = withBase(liveNodes({ nodes: all, output }, fxInputs), all);

  // From the very start, also for a file that never tells how long it is.
  const since = performance.now();
  const late = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal, late.signal]) : late.signal;
  const give = (limitMs: number) => setTimeout(() => late.abort(new FxTrouble("This took too long, so ALM stopped it. Use fewer effects, or fewer frames.")), Math.max(1, limitMs - (performance.now() - since)));
  let timer = give(options.limitMs ?? LOOK_MS);
  const open = async (id: string): Promise<Source> => {
    const file = files.get(id);
    const source = file && (await readSource(file.path, file.mime, { signal }));
    if (!source) throw new FxTrouble("ALM can't read one of the pictures or clips in this. Swap it for another one.");
    return source;
  };
  try {
    await readShader(nodes);
    const base = await readBase(await open(baseId), { signal });
    const span = spanOf(base, range, preview);
    const megapixels = (base.width * base.height) / 1e6;
    if (options.limitMs === undefined) {
      clearTimeout(timer);
      timer = give(Math.min(LONGEST_MS, START_MS + (span.to - span.from) * (500 + nodes.length * megapixels * STEP_MS) + base.frames * megapixels * 400) + (performance.now() - since));
    }
    const target = join(options.folder, base.isImage ? "fixed.png" : "fixed.mp4");
    const stallMs = options.stallMs ?? STALL_MS + nodes.length * megapixels * STEP_MS;
    const job: Job = { base, span, target, isSilent, preview, options: { ...options, signal, stallMs }, hash };
    const composite = preview === "normal" && !base.isImage ? matteIn({ nodes, output }) : undefined;
    if (composite) return await compositeOver(job, composite, open);
    const used = more.filter((id) => nodes.some((node) => "assetId" in node && node.assetId === id));
    const others = new Map(await Promise.all(used.map(async (id) => [id, await open(id)] as const)));
    const logos = await followLogos(job, nodes, files.get(baseId)?.path ?? "");
    // Nothing is drawn, not even the frames in which it is sure.
    if ("frames" in logos) return { type: "lost", hash, frames: logos.frames };
    return await drawAll(job, { nodes, output, others, logos: logos.paths });
  } catch (error) {
    options.signal?.throwIfAborted();
    if (late.signal.aborted) throw late.signal.reason;
    if (error instanceof ToolError && /No space left on device|ENOSPC/i.test(error.message)) throw new FxTrouble("There isn't enough room on this disk. Free some, and try again.", { cause: error });
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** The first picture says how large and how long it is, also when nothing shows it in the end. */
function withBase(live: FxNode[], all: readonly FxNode[]): FxNode[] {
  const base = all.find(({ type }) => type === "source");
  return base && !live.includes(base) ? [base, ...live] : live;
}

/** One that can't run is found before anything starts. */
async function readShader(nodes: readonly FxNode[]): Promise<void> {
  const own = nodes.find((node) => node.type === "wgsl");
  if (!own) return;
  const { prepareOwn, ShaderTrouble } = await import("./wgsl.ts");
  try {
    prepareOwn(own);
  } catch (error) {
    if (error instanceof ShaderTrouble) throw new FxTrouble(error.message, { cause: error });
    throw error;
  }
}

function spanOf({ width, height, frames, isImage }: Base, range: FxRequest["range"], preview: FxPreview): Span {
  if (frames < 1 || width < 16 || height < 16) throw new FxTrouble("There is no picture in this file that effects can go on.");
  if (Math.max(width, height) > LONGEST_SIDE) throw new FxTrouble(`This is ${width} × ${height}, and effects go on up to ${LONGEST_SIDE} pixels a side. Make it smaller first.`);
  if (isImage && preview !== "normal") throw new FxTrouble("Only a clip can be looked at like this. This is a picture.");
  const [from, to] = range ?? [0, frames];
  if (from >= to || to > frames) throw new FxTrouble(`This has ${frames} frames, so effects can't go from ${from} to ${to}.`);
  if (to - from > MOST_FX_FRAMES) throw new FxTrouble(`Effects go on up to ${MOST_FX_FRAMES} frames at once. Choose a part of this.`);
  return { from, to };
}

type Job = { base: Base; span: Span; target: string; isSilent: boolean; preview: FxPreview; hash: string; options: FxOptions & { signal: AbortSignal } };

/** The part of another clip that a matte shows goes over this one, and every other sample stays as it was. */
async function compositeOver(job: Job, { over, matte, region }: NonNullable<ReturnType<typeof matteIn>>, open: (id: string) => Promise<Source>): Promise<FxMade> {
  const { base, span, target, isSilent, hash, options: { signal, progress } } = job;
  progress?.(0.1, "Putting one over the other");
  await ffmpeg(matteArgs({ base, over: await open(over), matte: matte === undefined ? undefined : await open(matte), region, span, target, isSilent }), { signal });
  await checkClip(target, base.frames, { signal });
  // Nothing here was ever for a graphics card.
  return { type: "made", path: target, mime: "video/mp4", hash, drawer: { type: "cpu", name: "FFmpeg" }, usedCpuFallback: false };
}

/** Where each logo is, in files. Or the frames in which nobody can be sure, and then nothing is made. */
async function followLogos(job: Job, nodes: readonly FxNode[], path: string): Promise<{ paths: Record<string, string> } | { frames: number[] }> {
  const { span, options } = job;
  const paths = new Map<string, string>();
  const lost = new Set<number>();
  for (const [index, node] of nodes.entries()) {
    if (node.type !== "logoRepair") continue;
    options.progress?.(0.02, "Following the logo");
    const place = await followLogo(job, node, index, path);
    paths.set(node.id, place);
    const { frames } = JSON.parse(await readFile(place, "utf8")) as LogoTrack;
    if (frames.length !== span.to - span.from || frames.some(({ frame }, index) => frame !== span.from + index)) throw new Error("A logo was followed through other frames than these.");
    for (const frame of lostIn(frames, node.confidence ?? SURE)) lost.add(frame);
  }
  return lost.size === 0 ? { paths: Object.fromEntries(paths) } : { frames: [...lost].sort((a, b) => a - b) };
}

async function followLogo({ base, span, options }: Job, node: FxNodeOf<"logoRepair">, index: number, path: string): Promise<string> {
  const frames = span.to - span.from;
  const pins = node.pins.map(({ frame, corners }) => ({ frame, corners: corners.map(([x, y]): [number, number] => [x, y]) }));
  if (pins.some(({ frame }) => frame < span.from || frame >= span.to)) throw new FxTrouble("The pins of a logo have to be on frames that get the effects.");
  let size = fitInside(base.width, base.height, TRACKED_SIDE);
  if (size.width * size.height * 3 * frames > MOST_TRACKED) size = fitInside(base.width, base.height, Math.floor(TRACKED_SIDE * Math.sqrt(MOST_TRACKED / (size.width * size.height * 3 * frames))));
  const order: TrackOrder = { ...size, frames, first: span.from, tracker: "alm-flow", pins };
  const make = async (target: string): Promise<void> => {
    const orderPath = join(options.folder, `follow-${index}.json`);
    await writeFile(orderPath, JSON.stringify(order));
    const out: Buffer[] = [];
    await together({
      what: "track", orderPath, options, reads: [],
      decode: reading({ sources: [base], ...size, fps: base.picture.fps, span, format: "rgb24" }),
      take: (chunk) => out.push(chunk),
      heard: (at) => options.progress?.(0.02 + 0.2 * Math.min(1, at / (frames * (2 + pins.length))), "Following the logo"),
    });
    await writeFile(target, Buffer.concat(out));
  };
  // The same clip with the same pins is never followed twice, whatever else he turns.
  const { size: bytes } = await stat(path);
  const name = `${keyOf(["logo", TRACK, FX_ENGINE, path.split(/[\\/]/).at(-1), bytes, order])}.track.json`;
  if (options.cache) return options.cache.get(name, make);
  const target = join(options.folder, name);
  await make(target);
  return target;
}

type Drawing = { nodes: FxNode[]; output: string; others: ReadonlyMap<string, Source>; logos: Record<string, string> };

async function drawAll(job: Job, { nodes, output, others, logos }: Drawing): Promise<FxMade> {
  const { base, span, target, isSilent, preview, hash, options } = job;
  const { folder, signal, progress } = options;
  const frames = span.to - span.from;
  const own = nodes.find((node): node is FxNodeOf<"source"> => node.type === "source");
  if (!own) throw new Error("There is always a first picture.");
  const sources = [...new Set([own.assetId, ...nodes.flatMap((node) => (node.type === "source" ? [node.assetId] : []))])];
  const art: FxOrder["art"] = {};
  for (const node of nodes) {
    if (node.type !== "logoRepair" || art[node.assetId]) continue;
    const picture = others.get(node.assetId) ?? base;
    const size = fitInside(picture.picture.width, picture.picture.height, LARGEST_ART);
    const path = join(folder, `art-${Object.keys(art).length}.raw`);
    await ffmpeg(["-i", picture.path, "-vf", `scale=${size.width}:${size.height}:flags=lanczos,format=rgba`, "-frames:v", "1", "-f", "rawvideo", path], { signal });
    art[node.assetId] = { path, ...size };
  }
  const { width, height } = base;
  const files = sources.slice(1).map((id) => others.get(id) ?? base);
  const drawOn = async (device: "auto" | "cpu"): Promise<Drawer> => {
    const order: FxOrder = { width, height, fps: base.picture.fps, first: span.from, frames, nodes, output, sources, art, logos, preview, device };
    const orderPath = join(folder, `order-${device}.json`);
    await writeFile(orderPath, JSON.stringify(order));
    const encode = base.isImage ? still(base, target) : preview === "normal" ? writing({ base, span, target, isSilent }) : review({ base, span, target, isSilent }, preview === "slowMo");
    const drawer = await together({
      what: "draw", orderPath, encode, options, reads: Object.values(logos).map((path) => dirname(path)),
      decode: reading({ sources: [base, ...files], width, height, fps: base.picture.fps, span, format: "rgba" }),
      heard: (at) => progress?.(0.24 + 0.74 * ((at + 1) / frames), `Drew ${at + 1} of ${frames} frames`),
    });
    return drawer;
  };
  const isOwn = nodes.some(({ type }) => type === "wgsl");
  const drawer = await drawOn(options.device ?? (process.env.ALM_FX_DEVICE === "cpu" ? "cpu" : "auto")).catch(async (error: unknown) => {
    // A driver that gives up is no reason to do without. The processor does the same, only slower.
    if (!(error instanceof GpuGaveUp)) throw error;
    if (isOwn) throw new FxTrouble(`The graphics card couldn't finish this shader: ${error.message.split("\n")[0]}`, { cause: error });
    await rmWithRetry(target);
    return drawOn("cpu");
  });
  if (!base.isImage) await checkClip(target, preview === "normal" ? base.frames : preview === "slowMo" ? frames * 2 : frames, { signal });
  return { type: "made", path: target, mime: base.isImage ? "image/png" : "video/mp4", hash, drawer, usedCpuFallback: drawer.type === "cpu" };
}

type Together = {
  what: "draw" | "track";
  orderPath: string;
  /** More folders that the process may read. */
  reads: readonly string[];
  decode: readonly string[];
  /** What becomes of its answer: this FFmpeg gets it, or `take` does. */
  encode?: readonly string[];
  take?: (chunk: Buffer) => void;
  heard?: (frame: number) => void;
  options: FxOptions & { signal: AbortSignal };
};

type Running = { child: ChildProcess; name: string; said: () => string; closed: Promise<number | null> };

function begin(name: string, command: string, args: readonly string[], more: { stdio: ("pipe" | "ignore" | "ipc")[]; env?: Record<string, string> }): Running {
  const child = spawnSafe({ command, args, group: true, ...more });
  if (child.pid) yieldToSpeech(child.pid);
  let said = "";
  child.stderr?.on("data", (chunk: Buffer) => (said = (said + chunk.toString("utf8")).slice(-20_000)));
  const closed = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  closed.catch(() => undefined);
  return { child, name, said: () => said.trim().split("\n").slice(-4).join("\n"), closed };
}

/** The process that draws may read ALM's own files, Dawn and what this job is about. It writes nothing, starts nothing, and gets no key of anybody's. */
async function childArgs(reads: readonly string[]): Promise<string[]> {
  const program = fileURLToPath(shipped("postfx-child.js", new URL("./child.ts", import.meta.url)));
  const bundle = onlyInBundle("./");
  const own = bundle ? [fileURLToPath(bundle)] : [fileURLToPath(new URL("../../", import.meta.url))];
  const packages = await realpath(dirname(createRequire(import.meta.url).resolve("webgpu"))).catch(() => undefined);
  const all = [...own, ...(packages ? [packages] : []), ...reads];
  const real = await Promise.all(all.map((path) => realpath(path).catch(() => path)));
  return ["--permission", "--allow-addons", ...new Set([...all, ...real].map((path) => `--allow-fs-read=${path}`)), program];
}

async function together({ what, orderPath, reads, decode, encode, take, heard, options }: Together): Promise<Drawer> {
  const { signal, stallMs = STALL_MS } = options;
  signal.throwIfAborted();
  const args = await childArgs([dirname(orderPath), ...reads]);
  const running: Running[] = [];
  const over = Promise.withResolvers<never>();
  over.promise.catch(() => undefined);
  let stall: ReturnType<typeof setTimeout> | undefined;
  const alive = (): void => {
    clearTimeout(stall);
    stall = setTimeout(() => over.reject(new FxTrouble("The effects stopped getting anywhere, so ALM ended them. A shader of your own may never come to an end.")), stallMs);
  };
  const stop = (): void => over.reject(signal.reason);
  signal.addEventListener("abort", stop, { once: true });
  try {
    const reader = begin("FFmpeg", tool("ffmpeg"), decode, { stdio: ["ignore", "pipe", "pipe"] });
    running.push(reader);
    const drawing = begin("the effects", process.execPath, [...args, what, orderPath], { stdio: ["pipe", "pipe", "pipe", "ipc"], env: passedOn() });
    running.push(drawing);
    const writer = encode && begin("FFmpeg", tool("ffmpeg"), encode, { stdio: ["pipe", "ignore", "pipe"] });
    if (writer) running.push(writer);
    let drawer: Drawer | undefined;
    let failed: Extract<FromChild, { type: "failed" }> | undefined;
    let isDone = false;
    drawing.child.on("message", (message: FromChild) => {
      alive();
      if (message.type === "ready") drawer = message.drawer;
      else if (message.type === "frame") heard?.(message.at);
      else if (message.type === "failed") failed = message;
      else isDone = true;
    });
    alive();
    // Whoever stops early closes its end, and its own exit says why.
    const pipe = (from: ChildProcess, to: ChildProcess): Promise<unknown> => (from.stdout && to.stdin ? pipeline(from.stdout, to.stdin).catch(() => undefined) : Promise.resolve());
    const pipes = [pipe(reader.child, drawing.child)];
    if (writer) pipes.push(pipe(drawing.child, writer.child));
    else drawing.child.stdout?.on("data", take ?? (() => undefined));

    const work = (async (): Promise<Drawer> => {
      const code = await drawing.closed;
      if (failed?.kind === "order") throw new FxTrouble(failed.why);
      if (failed?.kind === "gpu") throw new GpuGaveUp(failed.why);
      if (code !== 0 || !isDone) {
        // One that died without a word had its driver crash under it, maybe before it could say that there is one. FFmpeg on both of its
        // sides fails right after that as well, and says nothing about why.
        if (!failed && what === "draw" && drawer?.type !== "cpu") throw new GpuGaveUp(`It stopped with ${code ?? "a signal"}: ${drawing.said()}`);
        // Only when it says that the others let it down is it worth asking them.
        const other = failed?.kind === "output" ? writer : failed?.kind === "input" ? reader : undefined;
        const ended = other && (await Promise.race([other.closed, new Promise<0>((resolve) => setTimeout(resolve, 1_000, 0))]));
        if (other && ended !== 0) throw new ToolError(`FFmpeg stopped with ${ended ?? "a signal"}: ${other.said()}`);
        throw new Error(failed?.why ?? `It stopped with ${code ?? "a signal"}: ${drawing.said()}`);
      }
      const read = await reader.closed;
      if (read !== 0) throw new ToolError(`FFmpeg stopped with ${read ?? "a signal"}: ${reader.said()}`);
      await Promise.all(pipes);
      const wrote = writer ? await writer.closed : 0;
      if (writer && wrote !== 0) throw new ToolError(`FFmpeg stopped with ${wrote ?? "a signal"}: ${writer.said()}`);
      if (!drawer) throw new Error("Nobody drew anything.");
      return drawer;
    })();
    work.catch(() => undefined);
    return await Promise.race([work, over.promise]);
  } finally {
    clearTimeout(stall);
    signal.removeEventListener("abort", stop);
    await Promise.all(running.map(({ child }) => killTree(child, { graceMs: 0 })));
    await Promise.allSettled(running.map(({ closed }) => closed));
  }
}
