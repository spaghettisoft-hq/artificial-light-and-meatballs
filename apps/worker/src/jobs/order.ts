import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { setTimeout as sleep } from "node:timers/promises";
import * as z from "zod/mini";
import type { DataOf, Recipe } from "../../../web/src/protocol/index.ts";
import { type JobContext, JobError } from "../job.ts";
import type { Order, Provider, Reference } from "../providers/provider.ts";
import { checkStays } from "../providers/registry.ts";

type Context = Pick<JobContext, "library" | "files" | "signal" | "providers">;

/** What each reference is used as, by its asset's id, in the provider's own words. */
const roles = z.record(z.string(), z.string());

/** A file dropped in a moment ago is still being prepared. */
const READY_WITHIN_MS = 20_000;

export function providerOf({ providers }: Pick<Context, "providers">, { provider }: Recipe): Provider {
  checkStays(provider);
  const found = providers.get(provider);
  if (!found) throw new JobError(`ALM can't send anything to ${provider} yet.`);
  return found;
}

/** The SHA-256 of what goes out for each reference, by its asset's id. */
export type Hashes = Readonly<Record<string, string>>;

/** A file isn't the one it was, or is gone. What was approved was for the old one, so nothing is bought with that. */
export class ReferenceChangedError extends JobError {
  override name = "ReferenceChangedError";
}

const CHANGED = "A file this take uses changed after it was priced, so nothing was sent. Ask for a new price.";

/** Gets a recipe's files here, for a drawing that nobody pays for. */
export const orderOf = async (ctx: Context, recipe: Recipe): Promise<Order> => (await gather(ctx, recipe)).order;

/**
 * The same for a price or a take, and which file each reference turned out to be. With `frozen`, the files the price was for, it gets those
 * or fails. A clip can turn silent, or its small copy can be made again, after the director said yes to another one.
 *
 * It reads every file once more here, also one that was on this disk already. So the hashes are those of the very bytes
 * that go out, and not only what a file is called.
 */
export async function orderWithHashes(ctx: Context, recipe: Recipe, frozen?: Hashes): Promise<Gathered> {
  const { order, hashes } = await gather(ctx, recipe, frozen);
  await Promise.all(order.references.map(async ({ assetId, path }) => {
    const sha256 = hashes[assetId] ?? "";
    if ((await hashOf(path, ctx.signal)) === sha256) return;
    // Nobody can use it any more, so the next one gets a new copy.
    await ctx.files.forget(sha256);
    throw new ReferenceChangedError("A file this take uses isn't on this disk the way it was stored, so nothing was sent. Ask for a new price.");
  }));
  return { order, hashes };
}

type Gathered = { order: Order; hashes: Hashes };

async function gather(ctx: Context, recipe: Recipe, frozen?: Hashes): Promise<Gathered> {
  const uses = roles.safeParse(recipe.params.roles ?? {});
  if (!uses.success) throw new JobError("This recipe doesn't say what its files are for.");
  const wanted = await Promise.all(recipe.referenceAssetIds.map(async (assetId) => {
    const role = uses.data[assetId];
    if (!role) throw new JobError("This recipe has a file and doesn't say what it is for.");
    const { sha256, mime } = await toSend(ctx, assetId, role).catch((error: unknown) => {
      // It could be sent when it was priced, so whatever is in the way now came after that.
      throw frozen && error instanceof JobError && !(error instanceof ReferenceChangedError) ? new ReferenceChangedError(CHANGED, { cause: error }) : error;
    });
    if (frozen && frozen[assetId] !== sha256) throw new ReferenceChangedError(CHANGED);
    return { assetId, role, sha256, mime };
  }));
  const downloads = await Promise.allSettled(wanted.map(({ sha256, mime }) => ctx.files.download(sha256, mime, ctx.signal)));
  // A clip can turn silent while the files come, and the one with sound is here by then. So all of them are looked at
  // once more, also when one didn't come, because that may be why.
  await Promise.all(wanted.map(async ({ assetId, role, sha256 }) => {
    const asset = await ctx.library.find("asset", assetId, null, ctx.signal);
    const now = asset && fileOf(asset.data, role);
    if (typeof now !== "object" || now.sha256 !== sha256) throw new ReferenceChangedError("A file this take uses changed while ALM was getting it ready, so nothing was sent. Ask for a new price.");
  }));
  const references = wanted.map(({ assetId, role }, index): Reference => {
    const download = downloads[index];
    if (download?.status !== "fulfilled") throw download?.reason;
    return { assetId, role, path: download.value };
  });
  return { order: { recipe, references }, hashes: Object.fromEntries(wanted.map(({ assetId, sha256 }) => [assetId, sha256])) };
}

async function hashOf(path: string, signal: AbortSignal): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash, { signal });
  return hash.digest("hex");
}

/** What providers call a clip that a model is to follow. */
const FOLLOWED = new Set(["video_references", "video_url", "video_urls", "reference_video_urls"]);

type Sent = { sha256: string; mime: string };

/**
 * Providers get the small copy of a picture or clip. It is big enough for a frame, has no sound if the clip is
 * silent-only, and doesn't say where a photo was taken. Only a clip that a model is to follow goes in full quality,
 * and never one that is silent-only: its sound stays here, so that one always goes as the copy without it.
 */
function fileOf({ media, sha256, mime, silentOnly, derived }: DataOf<"asset">, role: string | undefined): Sent | "not yet" | "never" {
  if (media === "audio" && !silentOnly) return derived.proxy ? { sha256: derived.proxy, mime: "audio/mp4" } : { sha256, mime };
  if (media === "document" || media === "audio") return "never";
  if (media === "video" && !silentOnly && role !== undefined && FOLLOWED.has(role)) return { sha256, mime };
  return derived.proxy ? { sha256: derived.proxy, mime: COPIES[media] } : "not yet";
}

/** Which file goes out for an asset. It waits a little for a copy that is still being made. */
export async function toSend({ library, signal }: Context, assetId: string, role?: string): Promise<Sent> {
  for (const until = performance.now() + READY_WITHIN_MS; ; await sleep(500, undefined, { signal })) {
    const asset = await library.find("asset", assetId, null, signal);
    if (!asset) throw new ReferenceChangedError("A file this recipe uses isn't in the library any more.");
    const file = fileOf(asset.data, role);
    if (file === "never") throw new JobError(`${asset.data.name} can't be sent to a provider.`);
    if (file !== "not yet") return file;
    if (performance.now() > until) throw new JobError(`${asset.data.name} isn't ready to send. ALM is still preparing it, or couldn't read it.`);
  }
}

const COPIES: Readonly<Record<Extract<DataOf<"asset">["media"], "image" | "video">, string>> = { image: "image/webp", video: "video/mp4" };
