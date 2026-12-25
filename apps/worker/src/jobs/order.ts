import { setTimeout as sleep } from "node:timers/promises";
import * as z from "zod/mini";
import type { DataOf, Recipe } from "../../../web/src/protocol/index.ts";
import { type JobContext, JobError } from "../job.ts";
import type { Order, Provider, Reference } from "../providers/provider.ts";
import { checkStays } from "../providers/registry.ts";

type Context = Pick<JobContext, "library" | "files" | "signal" | "providers">;

/** What each reference is used as, by its asset's id, in the provider's own words. */
const roles = z.record(z.string(), z.string());

/** A picture dropped in a moment ago is still being prepared. */
const READY_WITHIN_MS = 20_000;

export function providerOf({ providers }: Pick<Context, "providers">, { provider }: Recipe): Provider {
  checkStays(provider);
  const found = providers.get(provider);
  if (!found) throw new JobError(`ALM can't send anything to ${provider} yet.`);
  return found;
}

/** Gets a recipe's files here. */
export async function orderOf(ctx: Context, recipe: Recipe): Promise<Order> {
  const uses = roles.safeParse(recipe.params.roles ?? {});
  if (!uses.success) throw new JobError("This recipe doesn't say what its pictures are for.");
  const references = recipe.referenceAssetIds.map(async (assetId): Promise<Reference> => {
    const role = uses.data[assetId];
    if (!role) throw new JobError("This recipe has a picture and doesn't say what it is for.");
    const { sha256, mime } = await toSend(ctx, assetId);
    return { assetId, role, path: await ctx.files.download(sha256, mime, ctx.signal) };
  });
  return { recipe, references: await Promise.all(references) };
}

/**
 * Providers get the small copy of a picture or clip, never the original. It is big enough for a frame, has no
 * sound if the clip is silent-only, and doesn't say where a photo was taken.
 */
export async function toSend({ library, signal }: Context, assetId: string): Promise<{ sha256: string; mime: string }> {
  for (const until = performance.now() + READY_WITHIN_MS; ; await sleep(500, undefined, { signal })) {
    const asset = await library.find("asset", assetId, null, signal);
    if (!asset) throw new JobError("A picture this recipe uses isn't in the library any more.");
    const { media, sha256, mime, silentOnly, derived, name } = asset.data;
    if (media === "audio" && !silentOnly) return derived.proxy ? { sha256: derived.proxy, mime: "audio/mp4" } : { sha256, mime };
    if (media === "document" || media === "audio") throw new JobError(`${name} can't be sent to a provider.`);
    if (derived.proxy) return { sha256: derived.proxy, mime: COPIES[media] };
    if (performance.now() > until) throw new JobError(`${name} isn't ready to send. ALM is still preparing it, or couldn't read it.`);
  }
}

const COPIES: Readonly<Record<Extract<DataOf<"asset">["media"], "image" | "video">, string>> = { image: "image/webp", video: "video/mp4" };
