// Makes a previs: works it out, has a browser of its own draw it, and writes files that every player opens. However that
// goes, the browser is gone when this settles.
import { createWriteStream } from "node:fs";
import { readdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Page } from "playwright-core";
import type { PrevisDiagnostic, PrevisPass, PrevisSpec } from "../../apps/web/src/protocol/index.ts";
import { launchPrevisBrowser, type PrevisBrowser, PREVIS_ORIGIN, TookTooLong } from "../browser.ts";
import { TAG_BT709 } from "../media/filters.ts";
import { rateText } from "../media/rate.ts";
import { renameWithRetry } from "../process.ts";
import { onlyInBundle } from "../shipped.ts";
import { ffmpeg, ffprobe, type RunOptions } from "../tool.ts";
import type { PrevisApi, Shoot } from "./page/api.ts";
import { solve } from "./solver.ts";

declare const window: { previs: PrevisApi };

type Asset = { body: Buffer; type: string };
const TYPES: Readonly<Record<string, string>> = { html: "text/html", js: "text/javascript" };
const MODULE = "/module.js";

/** How long the page draws before it hands over what it has. Longer is a little faster, and says less often how far it is. */
const TURN_MS = 250;
/** Everything that has nothing to do with how long the shot is: starting, compiling shaders, and the code that came along. */
const START_MS = 90_000;
/** What one frame of one pass takes at most, on a machine without a graphics card. */
const FRAME_MS = 1_500;
const LONGEST_MS = 3_600_000;
/** Nothing that works is quiet for this long. */
const STALL_MS = 60_000;

/** The shot can't be made as it is. `message` is a plain sentence. */
export class PrevisTrouble extends Error {
  override name = "PrevisTrouble";
}

export type PrevisOrder = {
  spec: PrevisSpec;
  /** `color` is always made. */
  passes?: readonly PrevisPass[] | undefined;
  keyframeFrames?: readonly number[] | undefined;
  /** The file behind each picture in the spec, by the id of its asset. PNG, JPEG or WebP. */
  pictures?: ReadonlyMap<string, { path: string; mime: string }>;
};
export type PrevisOptions = {
  /** An empty folder for what it makes. */
  folder: string;
  signal?: AbortSignal | undefined;
  progress?: (fraction: number) => void;
  /** For all of it. Without one it goes by how much there is to draw. */
  limitMs?: number;
  /** For a stretch in which nothing happens. */
  stallMs?: number;
  /** For a test: without the graphics card, and with FFmpeg for the encoder of the browser. */
  gl?: "software";
  encoder?: "ffmpeg";
};
export type PrevisFiles = {
  /** An MP4 of each pass that was asked for: H.264 High, `yuv420p`, with its index at the front. */
  clips: { color: string } & Partial<Record<PrevisPass, string>>;
  /** A PNG for each of `keyframeFrames`, in that order. */
  keyframes: string[];
  diagnostics: PrevisDiagnostic[];
  usedSoftwareGl: boolean;
  /** Who wrote the H.264. */
  encoder: "webcodecs" | "ffmpeg";
};

let bundle: Promise<Map<string, Asset>> | undefined;

/** `ALM_PREVIS_DIR`: the page as somebody built it before. Without it, that is the one in the worker's bundle, and from source it is built now. */
function pageFiles(): Promise<Map<string, Asset>> {
  bundle ??= (async () => {
    const built = process.env.ALM_PREVIS_DIR || onlyInBundle("previs/");
    const files = built ? await readFolder(typeof built === "string" ? built : fileURLToPath(built)) : await (await import("./build-previs.ts")).buildPrevis();
    return new Map([...files].map(([name, contents]) => [name === "index.html" ? "/" : `/${name}`, { body: Buffer.from(contents), type: TYPES[name.split(".").at(-1) ?? ""] ?? "application/octet-stream" }]));
  })();
  return bundle;
}

async function readFolder(folder: string): Promise<Map<string, Uint8Array>> {
  return new Map(await Promise.all((await readdir(folder)).map(async (name) => [name, await readFile(join(folder, name))] as const)));
}

/**
 * One limit holds for all of it: starting the browser, drawing, and everything FFmpeg does after that. Whatever is running
 * when it is over is stopped, and what comes too late doesn't count.
 */
export async function renderPrevis(order: PrevisOrder, options: PrevisOptions): Promise<PrevisFiles> {
  const { spec, passes: asked = [] } = order;
  options.signal?.throwIfAborted();
  const passes: PrevisPass[] = ["color", ...(["clay", "depth"] as const).filter((pass) => asked.includes(pass))];
  const limitMs = options.limitMs ?? Math.min(LONGEST_MS, START_MS + spec.shot.frames * passes.length * FRAME_MS);
  const deadline = performance.now() + limitMs;
  const late = new AbortController();
  const timer = setTimeout(() => late.abort(new TookTooLong("It took too long, so ALM stopped it.")), limitMs);
  const signal = options.signal ? AbortSignal.any([options.signal, late.signal]) : late.signal;
  try {
    const made = await film({ ...order, passes }, { ...options, signal, leftMs: () => deadline - performance.now() });
    signal.throwIfAborted();
    // A machine that was busy all along may not have got around to the timer yet.
    if (performance.now() >= deadline) throw new TookTooLong("It came too late.");
    return made;
  } catch (error) {
    options.signal?.throwIfAborted();
    if (error instanceof TookTooLong || late.signal.aborted) throw new PrevisTrouble(spec.module ? "This previs took too long, so ALM stopped it. Its code may never come to an end." : "This previs took too long, so ALM stopped it. Make it shorter or smaller.", { cause: error });
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

type Limited = PrevisOptions & { signal: AbortSignal; leftMs: () => number };

async function film({ spec, passes, keyframeFrames = [], pictures = new Map() }: PrevisOrder & { passes: PrevisPass[] }, options: Limited): Promise<PrevisFiles> {
  const { signal, gl, leftMs } = options;
  const plan = solve(spec);
  const files = new Map(await pageFiles());
  const addresses: Record<string, string> = {};
  for (const [id, { path, mime }] of pictures) {
    addresses[id] = `/picture/${id}`;
    files.set(`/picture/${id}`, { body: await readFile(path), type: mime });
  }
  if (spec.module) files.set(MODULE, { body: Buffer.from(spec.module.source), type: "text/javascript" });

  await using browser = await launchPrevisBrowser({ limitMs: leftMs(), signal, gl });
  const shoot: Shoot = {
    spec, plan, passes, pictures: addresses, keyframes: [...keyframeFrames], isSlow: browser.usedSoftwareGl,
    ...(spec.module && { moduleUrl: `${PREVIS_ORIGIN}${MODULE}` }),
  };
  const watch = new Watchdog(browser, options.stallMs ?? STALL_MS);
  const take = async (encoder: Encoder): Promise<PrevisFiles | undefined> => {
    const page = await browser.open((path) => files.get(path));
    try {
      await watch.over(page.evaluate((all) => window.previs.open(all), shoot)).catch((error: unknown) => {
        throw browser.killedFor === undefined ? inWords(error, spec) : error;
      });
      if (encoder === "webcodecs" && (await watch.over(page.evaluate(() => window.previs.encode()))) !== true) return undefined;
      const made = await shootAll(page, watch, { shoot, encoder }, options);
      return { ...made, diagnostics: plan.diagnostics, usedSoftwareGl: browser.usedSoftwareGl, encoder };
    } finally {
      await page.context().close().catch(() => undefined);
    }
  };
  try {
    // An encoder that gives up halfway is one more reason to have FFmpeg do it. Code that doesn't work won't work then either.
    const own = options.encoder === "ffmpeg" ? undefined : await take("webcodecs").catch((error: unknown) => {
      if (browser.killedFor !== undefined || signal.aborted || error instanceof PrevisTrouble) throw error;
      return undefined;
    });
    const made = own ?? (await take("ffmpeg"));
    if (!made) throw new Error("FFmpeg takes every picture there is.");
    return made;
  } catch (error) {
    // Why the browser was killed says more than that it is gone.
    throw browser.killedFor instanceof TookTooLong ? browser.killedFor : error;
  }
}

/** Kills the browser when a step doesn't come to an end, such as in a loop without one. */
class Watchdog {
  private readonly browser: PrevisBrowser;
  private readonly ms: number;

  constructor(browser: PrevisBrowser, ms: number) {
    this.browser = browser;
    this.ms = ms;
  }

  async over<T>(step: Promise<T>): Promise<T> {
    const timer = setTimeout(() => void this.browser.kill(new TookTooLong("Nothing happened for too long.")), this.ms);
    try {
      return await step;
    } finally {
      clearTimeout(timer);
    }
  }
}

/** What went wrong in the page, without the machinery around it. */
function inWords(error: unknown, spec: PrevisSpec): unknown {
  if (!(error instanceof Error)) return error;
  const [first = ""] = error.message.replace(/^page\.evaluate: /, "").split("\n");
  const why = first.replace(/^(?:\w*Error: )+/, "").slice(0, 300);
  return new PrevisTrouble(spec.module ? `The code of this previs doesn't work: ${why}` : `This previs can't be drawn: ${why}`, { cause: error });
}

type Encoder = PrevisFiles["encoder"];
type Take = { shoot: Shoot; encoder: Encoder };

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** What a piece can have on top of its bare pixels, in bytes. */
const AROUND_IT = 64 * 1024;

type Given = { type: "keyframe"; frame: number; bytes: Buffer } | { type: "clip"; pass: PrevisPass; bytes: Buffer };

/**
 * Takes what the page hands over. Code that came along runs in that same page and can say anything in its name, so every
 * word is looked at here: a piece is one that was asked for, comes once, isn't larger than it can be, and never says what a file is called.
 */
class Received {
  private readonly shoot: Shoot;
  private readonly encoder: Encoder;
  private readonly wanted: ReadonlySet<number>;
  private readonly seen = new Set<number>();
  private readonly counts = new Map<PrevisPass, number>();

  constructor({ shoot, encoder }: Take) {
    this.shoot = shoot;
    this.encoder = encoder;
    this.wanted = new Set(shoot.keyframes);
  }

  /** How far it is by now. */
  next(answer: unknown, before: number): { next: number; pieces: Given[] } {
    const { frames } = this.shoot.spec.shot;
    const { next, pieces } = (typeof answer === "object" && answer !== null ? answer : {}) as { next?: unknown; pieces?: unknown };
    if (typeof next !== "number" || !Number.isInteger(next) || next <= before || next > frames) throw this.wrong("a frame that isn't the next one");
    return { next, pieces: this.pieces(pieces) };
  }

  pieces(all: unknown): Given[] {
    if (!Array.isArray(all)) throw this.wrong("no pictures");
    return all.map((piece: unknown) => this.piece(piece));
  }

  private piece(piece: unknown): Given {
    const { type, pass, frame, data } = (typeof piece === "object" && piece !== null ? piece : {}) as Record<string, unknown>;
    if (typeof data !== "string") throw this.wrong("a picture without anything in it");
    const { width, height, frames } = this.shoot.spec.shot;
    const most = width * height * 4 + AROUND_IT;
    // Four letters stand for three bytes.
    if (data.length > Math.ceil(most / 3) * 4) throw this.wrong("a picture that is too large");
    const bytes = Buffer.from(data, "base64");
    if (type === "keyframe") {
      if (typeof frame !== "number" || !Number.isInteger(frame) || !this.wanted.has(frame) || this.seen.has(frame)) throw this.wrong("a still that nobody asked for");
      this.seen.add(frame);
      return { type, frame, bytes: this.picture(bytes) };
    }
    const known = this.shoot.passes.find((one) => one === pass);
    if (type !== (this.encoder === "webcodecs" ? "h264" : "frame") || known === undefined) throw this.wrong("something that nobody asked for");
    const count = (this.counts.get(known) ?? 0) + 1;
    if (count > frames) throw this.wrong("more frames than the shot has");
    this.counts.set(known, count);
    return { type: "clip", pass: known, bytes: type === "frame" ? this.picture(bytes) : bytes };
  }

  /** A PNG says how large it is right after its first chunk begins. */
  private picture(bytes: Buffer): Buffer {
    const { width, height } = this.shoot.spec.shot;
    const isOne = bytes.length > 24 && bytes.subarray(0, 8).equals(PNG) && bytes.readUInt32BE(16) === width && bytes.readUInt32BE(20) === height;
    if (!isOne) throw this.wrong("a picture that isn't one");
    return bytes;
  }

  private wrong(what: string): PrevisTrouble {
    return new PrevisTrouble(this.shoot.spec.module ? `The code of this previs doesn't work: it handed over ${what}.` : `This previs can't be drawn: the page handed over ${what}.`);
  }
}

async function shootAll(page: Page, watch: Watchdog, take: Take, { folder, signal, progress }: Limited): Promise<Pick<PrevisFiles, "clips" | "keyframes">> {
  const { shoot, encoder } = take;
  const { spec, passes, keyframes } = shoot;
  const { frames, fps } = spec.shot;
  const clip = (pass: PrevisPass): string => join(folder, `${pass}.mp4`);
  const writers = new Map<PrevisPass, Writer>(passes.map((pass) => [pass, encoder === "webcodecs" ? new StreamFile(join(folder, `${pass}.h264`)) : new PictureFeed(clip(pass), fps, frames, signal)]));
  const stills = new Map<number, string>();
  const received = new Received(take);
  const keep = async (pieces: readonly Given[]): Promise<void> => {
    for (const piece of pieces) {
      if (piece.type === "keyframe") {
        const path = join(folder, `frame-${piece.frame}.png`);
        await writeFile(path, piece.bytes, { signal });
        stills.set(piece.frame, path);
      } else await writers.get(piece.pass)?.write(piece.bytes);
    }
  };
  try {
    for (let next = 0; next < frames; ) {
      const answer: unknown = await watch.over(page.evaluate((ms) => window.previs.draw(ms), TURN_MS)).catch((error: unknown) => {
        // A driver that lost its context or an encoder that broke says so in its own way, and neither is about the code.
        throw error instanceof Error && !/encod|context lost|closed|crash/i.test(error.message) ? inWords(error, spec) : error;
      });
      const drawn = received.next(answer, next);
      await keep(drawn.pieces);
      next = drawn.next;
      progress?.(next / frames);
    }
    await keep(received.pieces(await watch.over(page.evaluate((): unknown => window.previs.finish()))));
    await Promise.all([...writers.values()].map((writer) => writer.end()));
  } catch (error) {
    await Promise.all([...writers.values()].map((writer) => writer.drop()));
    throw error;
  }
  const keyframePaths = keyframes.map((frame) => {
    const path = stills.get(frame);
    if (!path) throw new PrevisTrouble(`Frame ${frame} of this previs never came.`);
    return path;
  });
  if (encoder === "webcodecs") {
    const stream = (pass: PrevisPass): string => join(folder, `${pass}.h264`);
    try {
      for (const pass of passes) await wrap(stream(pass), clip(pass), { fps, frames }, { signal });
    } finally {
      // Those that it never got to, when one before them didn't work.
      await Promise.all(passes.map((pass) => rm(stream(pass), { force: true })));
    }
  }
  const probeStop = new AbortController();
  const probeSignal = signal ? AbortSignal.any([signal, probeStop.signal]) : probeStop.signal;
  const checked = await Promise.allSettled(
    passes.map((pass) =>
      checkClip(clip(pass), frames, { signal: probeSignal }).catch((error: unknown) => {
        probeStop.abort(error);
        throw error;
      }),
    ),
  );
  const failed = checked.find((result): result is PromiseRejectedResult => result.status === "rejected");
  if (failed) throw failed.reason;
  return { clips: Object.fromEntries(passes.map((pass) => [pass, clip(pass)])) as PrevisFiles["clips"], keyframes: keyframePaths };
}

interface Writer {
  write: (data: Buffer) => Promise<void>;
  end: () => Promise<void>;
  drop: () => Promise<void>;
}

/** The H.264 of the browser, as it comes. */
export class StreamFile implements Writer {
  private readonly stream;
  private readonly path: string;
  private readonly closed: Promise<void>;
  private trouble: Error | undefined;

  constructor(path: string) {
    this.path = path;
    this.stream = createWriteStream(path);
    this.closed = new Promise((resolve) => this.stream.once("close", resolve));
    // A full disk says so whenever it likes, also between two writes. Without somebody who listens, that ends the worker.
    this.stream.on("error", (error) => (this.trouble ??= error));
  }

  async write(data: Buffer): Promise<void> {
    if (this.trouble) throw this.trouble;
    await new Promise<void>((resolve, reject) => this.stream.write(data, (error) => (error ? reject(error) : resolve())));
  }

  async end(): Promise<void> {
    if (this.trouble) throw this.trouble;
    this.stream.end();
    await this.closed;
    if (this.trouble) throw this.trouble;
  }

  async drop(): Promise<void> {
    this.stream.destroy();
    // Windows doesn't let go of a file that is still open.
    await this.closed;
    await rm(this.path, { force: true });
  }
}

/** Pictures one after another into an FFmpeg that is already running. */
class PictureFeed implements Writer {
  private readonly waiting: { data: Buffer | undefined; taken: () => void }[] = [];
  private wake: () => void = () => undefined;
  private readonly running: Promise<unknown>;
  private trouble: unknown;
  private readonly off = new AbortController();

  constructor(target: string, fps: number, frames: number, signal: AbortSignal | undefined) {
    const args = [
      "-f", "image2pipe", "-c:v", "png", "-framerate", rateText(fps), "-i", "pipe:0", "-vf", "scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int,format=yuv420p",
      ...X264, "-r", rateText(fps), "-video_track_timescale", String(timeOf(fps).scale), "-frames:v", String(frames), "-movflags", "+faststart", target,
    ];
    this.running = ffmpeg(args, {
      signal: signal ? AbortSignal.any([signal, this.off.signal]) : this.off.signal,
      feed: async (write) => {
        for (;;) {
          const next = this.waiting.shift();
          if (!next) {
            await new Promise<void>((resolve) => (this.wake = resolve));
            continue;
          }
          if (next.data) await write(next.data);
          next.taken();
          if (!next.data) return;
        }
      },
    }).catch((error: unknown) => {
      this.trouble = error;
      for (const { taken } of this.waiting.splice(0)) taken();
    });
  }

  async write(data: Buffer | undefined): Promise<void> {
    if (this.trouble) throw this.trouble;
    // It resolves when FFmpeg took it, so pictures never pile up here.
    await Promise.race([new Promise<void>((taken) => { this.waiting.push({ data, taken }); this.wake(); }), this.running]);
    if (this.trouble) throw this.trouble;
  }

  async end(): Promise<void> {
    await this.write(undefined);
    await this.running;
    if (this.trouble) throw this.trouble;
  }

  async drop(): Promise<void> {
    this.off.abort(new Error("Nobody needs it any more."));
    // The feed may be waiting for a picture that never comes.
    this.waiting.push({ data: undefined, taken: () => undefined });
    this.wake();
    await this.running;
  }
}

/** What every player opens. */
const X264 = ["-an", "-c:v", "libx264", "-preset", "veryfast", "-crf", "17", "-profile:v", "high", "-pix_fmt", "yuv420p", "-bf", "0", "-threads", "4", ...TAG_BT709];

/** How many ticks a second has, and how many each frame lasts. */
function timeOf(fps: number): { scale: number; ticks: number } {
  const [top = 24, bottom] = rateText(fps).split("/").map(Number);
  return bottom ? { scale: top, ticks: bottom } : { scale: top * 1000, ticks: 1000 };
}

type Length = { fps: number; frames: number };

/**
 * Puts the stream of the browser into an MP4. The stream itself has no times in it, so each frame gets its own here. Some
 * browsers write it with the full range of a photo, or in another profile, and then it is encoded once more.
 */
export async function wrap(stream: string, target: string, { fps, frames }: Length, options: RunOptions): Promise<void> {
  const { scale, ticks } = timeOf(fps);
  const start = `round(N*${ticks}/${scale}/TB)`;
  const input = ["-f", "h264", "-framerate", rateText(fps), "-i", stream];
  try {
    await ffmpeg([...input, "-c", "copy", "-bsf:v", `setts=pts=${start}:dts=${start}:duration=round(${ticks}/${scale}/TB)`, "-video_track_timescale", String(scale), "-movflags", "+faststart", target], options);
    if ((await troubleWith(target, frames, options)) === undefined) return;
    const again = `${target}.again.mp4`;
    const evenly = `setpts=N/(${rateText(fps)})/TB,scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int,format=yuv420p`;
    await ffmpeg([...input, "-vf", evenly, ...X264, "-r", rateText(fps), "-video_track_timescale", String(scale), "-frames:v", String(frames), "-movflags", "+faststart", again], options);
    await renameWithRetry(again, target);
  } finally {
    await rm(stream, { force: true });
  }
}

async function checkClip(path: string, frames: number, options: RunOptions): Promise<void> {
  const trouble = await troubleWith(path, frames, options);
  if (trouble !== undefined) throw new Error(`A clip came out wrong: ${trouble}.`);
}

/** What about a clip isn't as promised, or nothing. */
async function troubleWith(path: string, frames: number, options: RunOptions): Promise<string | undefined> {
  const { streams } = (await ffprobe(["-select_streams", "v:0", "-count_packets", "-show_entries", "stream=codec_name,profile,pix_fmt,color_range,color_space,nb_read_packets", path], options)) as { streams?: Record<string, string>[] };
  const [{ codec_name: codec, profile, pix_fmt: pixels, color_range: range, color_space: space, nb_read_packets: count } = {}] = streams ?? [];
  if (codec === "h264" && profile === "High" && pixels === "yuv420p" && range === "tv" && space === "bt709" && Number(count) === frames) return undefined;
  return `${codec} ${profile} ${pixels} ${space} ${range} with ${count} frames instead of ${frames}`;
}
