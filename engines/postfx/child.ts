// Runs in its own process, one for each job. A shader that hangs or a driver that crashes takes only this one with it, and
// `runner.ts` ends it. It may read ALM's own files and the job's folder, and write nothing but its answer: `--permission`
// of Node says so.
//
//   child.ts draw|track <the order, a JSON file>
import { readFile } from "node:fs/promises";
import { endOwnGroup } from "../process.ts";
import { type Compositor, cpuCompositor } from "./cpu.ts";
import type { Drawer, FromChild, FxOrder, LogoFrames, Pixels, TrackOrder } from "./order.ts";
import { artName, nodeName, planOf } from "./steps.ts";
import type { LogoTrack } from "./track/artifacts.ts";
import { ShaderTrouble } from "./wgsl.ts";

process.on("disconnect", endOwnGroup);
// Ctrl-C reaches the whole group. The parent decides when this ends.
process.on("SIGINT", () => undefined);
// Only pictures go to the output. Whatever a library prints there would end up between them.
console.log = console.error;

// Whoever reads the answer may be gone. `write` hears of that as well, and this must not end the process before it says why.
process.stdout.on("error", () => undefined);

/** Something that isn't about the order. `kind` says whose fault it is. */
class Trouble extends Error {
  readonly kind: "gpu" | "input" | "output";
  constructor(kind: Trouble["kind"], message: string, options?: ErrorOptions) {
    super(message, options);
    this.kind = kind;
  }
}

const tell = (message: FromChild): Promise<void> => new Promise((resolve) => (process.send ? process.send(message, () => resolve()) : resolve(console.error(JSON.stringify(message)))));
const write = (data: Uint8Array | string): Promise<void> => new Promise((resolve, reject) => process.stdout.write(data, (error) => (error ? reject(new Trouble("output", error.message, { cause: error })) : resolve())));
const read = async <T>(path: string): Promise<T> => JSON.parse(await readFile(path, "utf8")) as T;

/** Exactly so many bytes at a time, until there are no more. */
async function* pieces(bytes: number): AsyncGenerator<Uint8Array> {
  let piece = new Uint8Array(bytes);
  let filled = 0;
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    for (let from = 0; from < chunk.length; ) {
      const count = Math.min(bytes - filled, chunk.length - from);
      piece.set(chunk.subarray(from, from + count), filled);
      filled += count;
      from += count;
      if (filled < bytes) continue;
      yield piece;
      piece = new Uint8Array(bytes);
      filled = 0;
    }
  }
}

async function chooseDrawer({ device, nodes }: FxOrder): Promise<{ drawer: Drawer; compositor: Compositor }> {
  const own = nodes.some(({ type }) => type === "wgsl");
  const cpu = (why?: string) => ({ drawer: { type: "cpu" as const, name: "the processor", ...(why && { why }) }, compositor: cpuCompositor() });
  if (device === "cpu") {
    if (own) throw new ShaderTrouble("A shader of your own needs a graphics card. The other effects work without one.");
    return cpu();
  }
  const { gpuCompositor, openGpu } = await import("./gpu.ts");
  const opened = await openGpu();
  if ("why" in opened) {
    if (own) throw new ShaderTrouble("A shader of your own needs a graphics card, and ALM found none that it can use here. The other effects work without one.");
    return cpu(opened.why);
  }
  // A processor that plays a graphics card is slower than ALM's own way, and rounds as it likes. And nobody can say how long a
  // shader takes there.
  if (opened.drawer.type === "cpu") {
    if (own) throw new ShaderTrouble(`A shader of your own needs a graphics card, and ${opened.drawer.name} only plays one. The other effects work without it.`);
    return cpu(`${opened.drawer.name} is no graphics card.`);
  }
  return { drawer: opened.drawer, compositor: gpuCompositor(opened.gpu) };
}

async function draw(order: FxOrder): Promise<void> {
  const { width, height, sources, nodes, frames } = order;
  const { drawer, compositor } = await chooseDrawer(order);
  const logos = Object.fromEntries(await Promise.all(Object.entries(order.logos).map(async ([id, path]) => [id, (await read<LogoTrack>(path)).frames] as [string, LogoFrames])));
  const art = await Promise.all(Object.entries(order.art).map(async ([id, { path, ...size }]) => [artName(id), { ...size, data: new Uint8Array(await readFile(path)) }] as [string, Pixels]));
  const bytes = width * height * 4;
  await tell({ type: "ready", drawer });
  let index = 0;
  for await (const piece of pieces(bytes * sources.length)) {
    if (index === frames) throw new Trouble("input", "More frames came than there are.");
    const pictures = new Map(art);
    for (const node of nodes) {
      const at = node.type === "source" ? sources.indexOf(node.assetId) : -1;
      if (at !== -1) pictures.set(nodeName(node.id), { width, height, data: piece.subarray(at * bytes, (at + 1) * bytes) });
    }
    const plan = planOf({ ...order, logos }, index);
    const pixels = await compositor.draw(plan, pictures).catch((error: unknown): never => {
      if (drawer.type === "cpu" || error instanceof ShaderTrouble) throw error;
      throw new Trouble("gpu", error instanceof Error ? error.message : String(error), { cause: error });
    });
    await write(pixels);
    await tell({ type: "frame", at: index++ });
  }
  if (index !== frames) throw new Trouble("input", `${index} frames came, and not ${frames}.`);
  compositor.close();
}

async function followed(order: TrackOrder): Promise<void> {
  const { track } = await import("./track/track.ts");
  const all = new Uint8Array(order.width * order.height * 3 * order.frames);
  let filled = 0;
  await tell({ type: "ready", drawer: { type: "cpu", name: order.tracker } });
  for await (const piece of pieces(order.width * order.height * 3)) {
    if (filled === all.length) throw new Trouble("input", "More frames came than there are.");
    all.set(piece, filled);
    filled += piece.length;
    await tell({ type: "frame", at: filled / piece.length - 1 });
  }
  if (filled !== all.length) throw new Trouble("input", `${filled / (order.width * order.height * 3)} frames came, and not ${order.frames}.`);
  const found = await track(order, all.subarray(0, filled), (done) => tell({ type: "frame", at: order.frames + done }));
  await write(JSON.stringify(found));
}

const [, , what, path = ""] = process.argv;
try {
  if (what === "track") await followed(await read(path));
  else await draw(await read(path));
  await tell({ type: "done" });
  process.exitCode = 0;
} catch (error) {
  const kind = error instanceof ShaderTrouble ? "order" : error instanceof Trouble ? error.kind : "other";
  await tell({ type: "failed", kind, why: error instanceof Error ? error.message : String(error) });
  process.exitCode = 1;
}
// Dawn keeps a process alive for as long as it can, and some drivers crash while it is taken apart.
(process as unknown as { reallyExit: (code: number) => never }).reallyExit(process.exitCode);
