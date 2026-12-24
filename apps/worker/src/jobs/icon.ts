import * as z from "zod/mini";
import type { EntityOf } from "../../../web/src/protocol/index.ts";
import { LIGHT_SLOTS } from "../config.ts";
import { type Network, network as open, Unreachable } from "../icon/address.ts";
import { findIcon } from "../icon/find.ts";
import { defineJob, type JobContext, JobError } from "../job.ts";

/** Long enough for a slow site, and an end to one that never stops. */
const PATIENCE_MS = 45_000;
const NOTE = "An app icon, to find this product by. Not for films.";

/** Finds the picture that stands for a product on its own web page. It costs nothing. */
export const iconJob = (network: Network) => defineJob({
  type: "icon",
  slots: LIGHT_SLOTS,
  input: z.object({ brandId: z.string(), url: z.string() }),
  result: z.object({ assetId: z.string() }),
  async run(ctx, { brandId, url }) {
    const kit = await ctx.library.find("brand", brandId, ctx.projectId, ctx.signal);
    if (!kit) throw new JobError("That product isn't here any more.");
    const address = new URL(url);
    const workspace = kit.data.workspace ?? "studio";
    const patience = AbortSignal.timeout(PATIENCE_MS);
    const found = await findIcon(address, { folder: ctx.folder, network, signal: AbortSignal.any([ctx.signal, patience]) }).catch((error: unknown) => {
      ctx.signal.throwIfAborted();
      if (error instanceof Unreachable || patience.aborted || isNetwork(error)) throw new JobError(`ALM couldn't read ${address.host}. Check the address, or drop a picture here.`, { cause: error });
      throw error;
    });
    if (!found) throw new JobError(`There is no icon at ${address.host}. Drop a picture here, or paste one.`);
    const assetId = await ctx.files.upload(found.path, { name: `${kit.data.name} icon.png`, mime: "image/png", rights: "unknown", origin: "import", workspace, projectId: ctx.projectId }, ctx);
    await ctx.writes.edit("source", { kind: "asset", id: assetId, projectId: null }, "Note where the icon is from", ({ sourceUrl }) => (sourceUrl ? undefined : { sourceUrl: found.url, rightsNote: NOTE }));
    // He may have renamed the product or started its next version meanwhile, so this reads it again.
    const family = familyOf(kit);
    const [newest = kit] = (await ctx.library.studio(ctx.signal)).filter((one) => one.kind === "brand").filter((one) => familyOf(one) === family).sort((a, b) => b.data.version - a.data.version || (a.id < b.id ? 1 : -1));
    await ctx.writes.edit("icon", newest, `Take the icon of ${address.host}`, async ({ iconAssetId }) => {
      // If he has asked for another address since, that one decides, also when it is done already.
      if (await isAskedAgain(ctx, family)) return undefined;
      const now = iconAssetId === undefined ? undefined : await ctx.library.find("asset", iconAssetId, null, ctx.signal);
      // Asking takes the old icon away. So one that a search brought is from an earlier search, and makes way. A picture he put there since is his choice, and stays.
      const isFromSearch = now?.data.rightsNote === NOTE && now.data.sourceUrl !== undefined;
      return !iconAssetId || isFromSearch ? { iconAssetId: assetId } : undefined;
    });
    return { assetId };
  },
});

export const icon = iconJob(open);

/** All versions of a kit name the first one. */
const familyOf = ({ id, data }: EntityOf<"brand">): string => data.productId ?? id;

async function isAskedAgain({ library, jobId, signal }: JobContext, family: string): Promise<boolean> {
  const askedAt = (await library.history(jobId, signal)).at(-1)?.seq ?? 0;
  for (const { id, kind, data } of await library.changedSince(askedAt, signal)) {
    if (kind !== "job" || id === jobId || data.type !== "icon") continue;
    const kit = await library.find("brand", String(data.input.brandId), null, signal);
    if (!kit || familyOf(kit) !== family) continue;
    // An earlier one that ended since is in there too.
    if (((await library.history(id, signal)).at(-1)?.seq ?? 0) > askedAt) return true;
  }
  return false;
}

const isNetwork = (error: unknown): boolean => error instanceof Error && ("code" in error || error.name === "AbortError" || error.name === "TimeoutError");
