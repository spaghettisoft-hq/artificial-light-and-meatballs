import * as z from "zod/mini";
import { settingsIn, settingsResponse } from "../../../web/src/protocol/settings.ts";
import { DRAWING_TOOL, drawFrame } from "../agents/draw.ts";
import { type Http, Refused } from "../http.ts";
import { type JobContext, JobError, Later } from "../job.ts";
import { drawWith } from "../providers/drawing.ts";
import type { Made, Order } from "../providers/provider.ts";
import type { Drawing } from "../providers/types.ts";

/** Who draws, by the registry's id, and how many the director lets them draw at once. */
export type Drawer = { by: string; most: number };

/** As the job was given it. A run keeps what it began with. */
export function drawerIn(settings: Record<string, unknown> | undefined): Drawer {
  const { imagesBy, drawingsAtOnce } = settingsIn({ settings });
  return { by: imagesBy, most: drawingsAtOnce };
}

/** As the director has it set right now. */
export async function drawerNow(http: Http, signal: AbortSignal): Promise<Drawer> {
  const { settings } = await http.json(settingsResponse, "/api/settings", { signal, patienceMs: 0 }).catch((error: unknown) => {
    // An ALM from before Settings, as after a rollback.
    if (error instanceof Refused && error.status === 404) return { settings: undefined };
    throw error;
  });
  return drawerIn(settings);
}

const picturesAnswer = z.object({ assetIds: z.array(z.string()) });

/** Re-asks the studio which pictures may leave right now. A 422 means the job itself may not draw any more. */
export async function allowedPictures({ http, jobId, lease, signal }: Pick<JobContext, "http" | "jobId" | "lease" | "signal">, wanted: readonly string[]): Promise<ReadonlySet<string>> {
  try {
    const { assetIds } = await http.json(picturesAnswer, `/api/worker/jobs/${jobId}/pictures`, { method: "POST", json: { lease, assetIds: wanted }, signal });
    return new Set(assetIds);
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    if (error.status === 422) throw new JobError(error.message, { cause: error });
    if (error.status === 404) return new Set();
    throw error;
  }
}

/**
 * Has it drawn, and says by whom. When one has no room left and the director has chosen somebody else since, that one
 * draws it after rechecking that its pictures may still leave, so nothing waits for days for somebody they went away from.
 */
export async function haveItDrawn(
  ctx: Pick<JobContext, "http" | "drawUntil">,
  { by, ...drawing }: Drawing & { by: string },
  { folder, signal, onSwitch }: { folder: string; signal: AbortSignal; onSwitch?: () => Promise<Drawing & { from: string[] }> },
): Promise<Made & { by: string; prompt: string; from?: string[] }> {
  const limits = { folder, signal, until: ctx.drawUntil };
  try {
    return { ...(await drawFrame({ by, ...drawing }, limits)), by, prompt: drawing.prompt };
  } catch (error) {
    if (!(error instanceof Later)) throw error;
    const now = await drawerNow(ctx.http, signal);
    if (now.by === by) throw error;
    const next = onSwitch ? await onSwitch() : undefined;
    const wanted = next ? { prompt: next.prompt, images: next.images, aspect: next.aspect } : drawing;
    return { ...(await drawFrame({ by: now.by, ...wanted }, limits)), by: now.by, prompt: wanted.prompt, ...(next && { from: next.from }) };
  }
}

/** The same through `drawWith`, for jobs that already hold an `Order`. */
export async function haveOrderDrawn(
  ctx: Pick<JobContext, "http" | "drawUntil">,
  by: string,
  order: Order,
  { folder, signal, onSwitch }: { folder: string; signal: AbortSignal; onSwitch?: () => Promise<{ order: Order; from?: string[] }> },
): Promise<Made & { by: string; from?: string[] }> {
  const limits = { folder, signal, until: ctx.drawUntil };
  try {
    return { ...(await drawWith(by, order, limits)), by };
  } catch (error) {
    if (!(error instanceof Later)) throw error;
    const now = await drawerNow(ctx.http, signal);
    if (now.by === by) throw error;
    const next = onSwitch ? await onSwitch() : undefined;
    const nextOrder = next?.order ?? order;
    return {
      ...(await drawWith(now.by, { ...nextOrder, recipe: { ...nextOrder.recipe, ...madeBy(now.by) } }, limits)),
      by: now.by,
      ...(next?.from && { from: next.from }),
    };
  }
}

/** What the recipe of a drawing says about who made it. */
export const madeBy = (by: string) => ({ provider: by, model: DRAWING_TOOL });
