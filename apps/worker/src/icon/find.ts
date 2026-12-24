import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { drawSvg } from "../../../../engines/media/drawing.ts";
import { probe } from "../../../../engines/media/probe.ts";
import { ffmpeg, ToolError } from "../../../../engines/tool.ts";
import { type Network, Unreachable } from "./address.ts";
import { readManifest, readPage } from "./candidates.ts";
import { type Answer, Visit } from "./visit.ts";

const MOST_PAGE = 3 * 1024 * 1024;
const MOST_PICTURE = 5 * 1024 * 1024;
/** Side of the picture ALM keeps. It is only ever shown small. */
const SIDE = 512;
/** Pages name many sizes of one picture. After this many tries, the next one is no better. */
const MOST_TRIES = 8;

type Options = { folder: string; signal: AbortSignal; network: Network };

/**
 * The best picture that stands for a website, as a PNG of ALM's own, and where it was. Undefined when it
 * has none. Whatever the site sent is only read here. Nothing of it is stored as it came.
 */
export async function findIcon(address: URL, { folder, signal, network }: Options): Promise<{ path: string; url: string } | undefined> {
  const visit = new Visit(signal, network);
  const page = await visit.read(address, MOST_PICTURE);
  const path = join(folder, "icon.png");
  const isPicture = async ({ body }: Pick<Answer, "body">): Promise<boolean> => makePng(body, { folder, path, signal });
  // He may have pasted the address of the picture itself.
  if (page.type.startsWith("image/")) return (await isPicture(page)) ? { path, url: page.url.href } : undefined;

  const { touch, drawings, others, manifest } = readPage(page.body.subarray(0, MOST_PAGE).toString("utf8"), page.url);
  const app = manifest ? await visit.read(manifest, MOST_PAGE).then(({ url, body }) => readManifest(body.toString("utf8"), url), ignore) : [];
  const usual = ["/apple-touch-icon.png", "/favicon.ico"].map((place) => new URL(place, page.url));
  const tried = new Set<string>();
  for (const url of [...touch, ...(app ?? []), ...drawings, ...others, ...usual]) {
    if (tried.has(url.href)) continue;
    if (tried.size >= MOST_TRIES && !usual.includes(url)) continue;
    tried.add(url.href);
    signal.throwIfAborted();
    const found = url.protocol === "data:" ? await inside(url).then((body) => ({ url, body }), ignore) : await visit.read(url, MOST_PICTURE).catch(ignore);
    if (found && (await isPicture(found))) return { path, url: found.url.protocol === "data:" ? page.url.href : found.url.href };
  }
  return undefined;

  /** One that can't be read makes way for the next. When the job has to stop, everything stops. */
  function ignore(): undefined {
    signal.throwIfAborted();
    return undefined;
  }
}

async function inside(url: URL): Promise<Buffer> {
  if (url.href.length > MOST_PICTURE) return Buffer.alloc(0);
  // For `data:` this reads the address and nothing else.
  return Buffer.from(await (await fetch(url)).arrayBuffer());
}

const RASTER = [[0x89, 0x50, 0x4e, 0x47], [0xff, 0xd8, 0xff], [0x47, 0x49, 0x46, 0x38], [0x00, 0x00, 0x01, 0x00]];

/** By what it is, and not by what the site calls it. */
function kindOf(body: Buffer): "raster" | "drawing" | undefined {
  if (RASTER.some((start) => start.every((byte, index) => body[index] === byte))) return "raster";
  if (body.toString("latin1", 0, 4) === "RIFF" && body.toString("latin1", 8, 12) === "WEBP") return "raster";
  return /^(?:﻿)?\s*(?:<\?xml[\s\S]{0,400}?\?>\s*)?(?:<!--[\s\S]{0,4000}?-->\s*|<!DOCTYPE[\s\S]{0,1000}?>\s*)*<svg[\s>]/i.test(body.toString("utf8", 0, 8000)) ? "drawing" : undefined;
}

/** Makes ALM's own PNG of it. False when it is no picture, whatever it said it was. */
async function makePng(body: Buffer, { folder, path, signal }: { folder: string; path: string; signal: AbortSignal }): Promise<boolean> {
  const kind = kindOf(body);
  if (!kind) return false;
  const source = join(folder, "found");
  const drawn = join(folder, "drawn.png");
  await writeFile(source, body);
  try {
    if (kind === "drawing") await drawSvg(source, drawn, signal);
    // A favicon.ico holds several sizes, and FFmpeg takes the largest.
    const from = kind === "drawing" ? drawn : source;
    // A small file can unpack into a picture that fills the memory.
    await ffmpeg(["-max_pixels", "40000000", "-i", from, "-frames:v", "1", "-vf", `scale='min(${SIDE},iw)':'min(${SIDE},ih)':force_original_aspect_ratio=decrease:flags=lanczos,format=rgba`, "-map_metadata", "-1", path], { signal });
    return (await probe(path, { signal })).picture !== undefined;
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof ToolError || error instanceof Unreachable) return false;
    throw error;
  }
}
