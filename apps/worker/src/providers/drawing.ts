import { retryDraw } from "../agents/draw.ts";
import { JobError } from "../job.ts";
import type { Made, Order } from "./provider.ts";
import { adapterFor, checkStays, getProvider, isFreeDrawingProvider } from "./registry.ts";
import type { DrawLimits } from "./types.ts";

/** What a free drawing says it was drawn with, when nobody chose. The app writes the same into a storyboard's recipes. */
export const USUAL_DRAWER = { provider: "codex", model: "image_generation" };

/**
 * Refuses whoever costs money, can't draw or isn't in the registry, and in a job that stays here everybody outside. It
 * goes by the registry, whatever a recipe says.
 */
export function checkDraws(provider: string): void {
  if (!isFreeDrawingProvider(provider)) throw new JobError(`ALM can't draw with ${getProvider(provider)?.label ?? provider}.`);
  checkStays(provider);
}

/**
 * Has somebody draw a picture for nothing. A new one is an entry in the registry and an adapter with a `draw`, and no
 * job knows who it is. What it says about the rights to its pictures goes along with each.
 */
export async function drawWith(provider: string, order: Order, limits: DrawLimits): Promise<Made> {
  checkDraws(provider);
  const { draw } = await adapterFor(provider);
  if (!draw) throw new JobError(`ALM can't draw with ${getProvider(provider)?.label ?? provider}.`);
  return retryDraw(() => draw(order, limits));
}
