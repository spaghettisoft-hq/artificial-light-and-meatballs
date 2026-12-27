import { drawerName } from "../../../web/src/protocol/providers.ts";
import { Later } from "../job.ts";
import { adapterFor, checkStays, isFreeDrawingProvider } from "../providers/registry.ts";
import type { Made } from "../providers/provider.ts";
import type { DrawLimits, Drawing } from "../providers/types.ts";
import { type Allowance, noteLeft } from "./standing.ts";
import { AgentError } from "./types.ts";

/** What a drawing's recipe says it was made with. Whoever draws, it is the tool that comes with their subscription. */
export const DRAWING_TOOL = "image_generation";

/** It ended without the picture that was asked for, and without saying why. */
export class Nothing extends AgentError {
  constructor(message = "Nothing was drawn. The tool may not want to draw this scene as it is written.") {
    super("broken", message);
  }
}

/** What the tool said when it stopped sounds like a limit. It can also be one busy moment. */
const isFull = (error: unknown): error is AgentError => error instanceof AgentError && error.trouble === "limit";

/** An empty answer is tried once more, and so is one that sounds like a limit, because every try first asks how much is left. If it still says so, the drawing waits. */
export async function retryDraw(run: () => Promise<Made>): Promise<Made> {
  try {
    return await run().catch((error: unknown) => {
      if (error instanceof Nothing || isFull(error)) return run();
      throw error;
    });
  } catch (error) {
    if (isFull(error)) throw wait(error.until);
    throw error;
  }
}

/**
 * Has `by` draw one picture on the director's subscription. An empty answer is tried once more, and so is one that
 * sounds like a limit, because every try first asks how much is left. If it still says so, the drawing waits.
 */
export async function drawFrame({ by, prompt, images, aspect }: Drawing & { by: string }, limits: DrawLimits): Promise<Made> {
  checkStays(by);
  const { draw } = isFreeDrawingProvider(by) ? await adapterFor(by) : {};
  if (!draw) throw new AgentError("broken", `ALM can't draw with ${drawerName(by)}.`);
  const order = {
    recipe: { provider: by, model: DRAWING_TOOL, prompt, params: { aspect_ratio: aspect }, referenceAssetIds: [] },
    references: images.map((path, index) => ({ assetId: String(index), path, role: "reference" })),
  };
  return retryDraw(() => draw(order, limits));
}

/** What is known of a subscription. `isShut` is when it lets nobody go on without paying for more. */
export type Left = { windows: Allowance["windows"]; isShut?: boolean };

/**
 * Drawings give way to the director's other agents, which use the same subscription. The account can have paid
 * credits too, which are used without asking once the rest is gone. So whatever isn't known counts as gone.
 */
export function checkLeft(by: string, left: Left | undefined, until: number): void {
  if (!left) throw new Later(soon(), `Drawing waits, because ALM can't see how much of the ${drawerName(by)} subscription is left.`);
  noteLeft(by, left.windows);
  const full = left.windows.filter(({ usedPercent }) => usedPercent >= until);
  if (left.windows.length > 0 && full.length === 0 && !left.isShut) return;
  const ends = (full.length > 0 ? full : left.windows).flatMap(({ resetsAt }) => (resetsAt ? Date.parse(resetsAt) : []));
  throw wait(ends.length > 0 ? new Date(Math.max(...ends)) : undefined);
}

/** There can be room before the day that was named, so it looks again every hour. */
const LOOK_AGAIN_MS = 3_600_000;
const soon = (latest = Number.POSITIVE_INFINITY): Date => new Date(Math.min(Date.now() + LOOK_AGAIN_MS, Math.max(latest, Date.now() + 60_000)));

/** When a drawing is tried again, and what the director reads until then. */
export function wait(until: Date | undefined): Later {
  const when = until ? ` until ${until.toLocaleString("en-US", { weekday: "long", hour: "numeric", minute: "2-digit" })}` : "";
  return new Later(soon(until?.getTime()), `Drawing waits${when}, so your other agents have room.`);
}
