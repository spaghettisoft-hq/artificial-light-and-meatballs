import { settingsIn, settingsResponse } from "../../../web/src/protocol/settings.ts";
import { DRAWING_TOOL, drawFrame } from "../agents/draw.ts";
import { type Http, Refused } from "../http.ts";
import { type JobContext, Later } from "../job.ts";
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

/**
 * Has it drawn, and says by whom. When one has no room left and the director has chosen somebody else since, that one
 * draws it, so nothing waits for days for somebody they went away from.
 */
export async function haveItDrawn(ctx: Pick<JobContext, "http" | "drawUntil">, { by, ...drawing }: Drawing & { by: string }, { folder, signal }: { folder: string; signal: AbortSignal }): Promise<Made & { by: string }> {
  const limits = { folder, signal, until: ctx.drawUntil };
  try {
    return { ...(await drawFrame({ by, ...drawing }, limits)), by };
  } catch (error) {
    if (!(error instanceof Later)) throw error;
    const now = await drawerNow(ctx.http, signal);
    if (now.by === by) throw error;
    return { ...(await drawFrame({ by: now.by, ...drawing }, limits)), by: now.by };
  }
}

/** The same through `drawWith`, for jobs that already hold an `Order`. */
export async function haveOrderDrawn(ctx: Pick<JobContext, "http" | "drawUntil">, by: string, order: Order, { folder, signal }: { folder: string; signal: AbortSignal }): Promise<Made & { by: string }> {
  const limits = { folder, signal, until: ctx.drawUntil };
  try {
    return { ...(await drawWith(by, order, limits)), by };
  } catch (error) {
    if (!(error instanceof Later)) throw error;
    const now = await drawerNow(ctx.http, signal);
    if (now.by === by) throw error;
    return { ...(await drawWith(now.by, { ...order, recipe: { ...order.recipe, ...madeBy(now.by) } }, limits)), by: now.by };
  }
}

/** What the recipe of a drawing says about who made it. */
export const madeBy = (by: string) => ({ provider: by, model: DRAWING_TOOL });
