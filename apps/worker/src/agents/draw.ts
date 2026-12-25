import { copyFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as z from "zod/mini";
import { OFF, turn } from "./codex.ts";
import { MODELS } from "./models.ts";
import { Later } from "../job.ts";
import { log } from "../log.ts";
import { checkStays } from "../providers/registry.ts";
import { note, noteLeft } from "./standing.ts";
import { AgentError } from "./types.ts";

const ROLE = "You draw storyboard frames. Use your image tool exactly once, with the words you are given and the attached pictures as references. Add nothing of your own. Say nothing afterwards.";
/** Its drawing tool lives in its own code runner, which stays on without a shell or files behind it. */
const NOT_NEEDED = OFF.filter((feature) => feature !== "image_generation");

const window = z.nullish(z.object({ usedPercent: z.number(), resetsAt: z.nullish(z.number()) }));
const allowance = z.object({ ordinaryUsageAllowed: z.optional(z.boolean()), rateLimits: z.object({ primary: window, secondary: window }) });

const drawn = z.object({
  type: z.literal("imageGeneration"),
  status: z.string(),
  failure: z.nullish(z.object({ type: z.string(), resetsAt: z.nullish(z.number()) })),
  savedPath: z.optional(z.string()),
  result: z.optional(z.string()),
});

/** What a finished drawing is and what it may be used for. */
export const DRAWN = { mime: "image/png", rights: "cleared" as const, rightsNote: "Drawn with ChatGPT’s image tool, on the director’s subscription." };

type Wanted = { prompt: string; images: readonly string[]; until: number };

/** It ended without a picture and without saying why. */
class Nothing extends AgentError {}

/** What the tool said when it stopped sounds like a limit. It can also be one busy moment. */
const isFull = (error: unknown): error is AgentError => error instanceof AgentError && error.trouble === "limit";

/**
 * Draws one picture on the ChatGPT subscription and says where it is. An empty answer is tried once more, and so is one
 * that sounds like a limit, because every try first asks how much is left. If it still says so, the drawing waits.
 */
export async function drawFrame(wanted: Wanted, limits: { folder: string; signal: AbortSignal }): Promise<string> {
  checkStays(MODELS.drawing.provider);
  try {
    return await drawOnce(wanted, limits).catch((error: unknown) => {
      if (error instanceof Nothing || isFull(error)) return drawOnce(wanted, limits);
      throw error;
    });
  } catch (error) {
    if (isFull(error)) throw wait(error.until && error.until.getTime() / 1000);
    throw error;
  }
}

async function drawOnce({ prompt, images, until }: Wanted, limits: { folder: string; signal: AbortSignal }): Promise<string> {
  const ask = { model: MODELS.drawing, role: ROLE, prompt, images, off: NOT_NEEDED, checkLeft: (left: unknown) => {
    noteLeft(left);
    checkLeft(left, until);
  } };
  let said = "";
  for await (const { method, params } of turn(ask, limits)) {
    const read = method === "item/completed" ? drawn.safeParse(params?.item) : undefined;
    if (method === "item/completed" && params?.item?.type === "agentMessage") said = params.item.text ?? "";
    if (!read?.success) continue;
    const { failure, savedPath, result } = read.data;
    if (failure) throw failure.type === "usageLimitExceeded" ? wait(failure.resetsAt) : new AgentError("broken", "The drawing tool gave up on this one.");
    const path = join(limits.folder, "drawing.png");
    if (result) await writeFile(path, Buffer.from(result, "base64"));
    else if (savedPath) await copyFile(savedPath, path);
    else continue;
    // It keeps a copy of everything it draws. ALM has this one.
    if (savedPath) await rm(savedPath, { force: true });
    note("codex");
    // There is nothing more to hear, and every further word costs some of the subscription.
    return path;
  }
  log("nothing was drawn", { said });
  throw new Nothing("broken", "Nothing was drawn. The tool may not want to draw this scene as it is written.");
}

/**
 * Drawings give way to the director's other agents, which use the same subscription. The account can have paid
 * credits too, which are used without asking once the rest is gone. So whatever isn't known counts as gone.
 */
export function checkLeft(left: unknown, until: number): void {
  const read = allowance.safeParse(left);
  if (!read.success) throw new Later(soon(), "Drawing waits, because ALM can't see how much of the ChatGPT subscription is left.");
  const { ordinaryUsageAllowed, rateLimits } = read.data;
  const windows = [rateLimits.primary, rateLimits.secondary].flatMap((one) => one ?? []);
  const full = windows.filter(({ usedPercent }) => usedPercent >= until);
  if (windows.length > 0 && full.length === 0 && ordinaryUsageAllowed !== false) return;
  throw wait(Math.max(0, ...(full.length > 0 ? full : windows).map(({ resetsAt }) => resetsAt ?? 0)));
}

/** There can be room before the day that was named, so it looks again every hour. */
const LOOK_AGAIN_MS = 3_600_000;
const soon = (latest = Number.POSITIVE_INFINITY): Date => new Date(Math.min(Date.now() + LOOK_AGAIN_MS, Math.max(latest, Date.now() + 60_000)));

function wait(resetsAt: number | null | undefined): Later {
  const when = resetsAt ? ` until ${new Date(resetsAt * 1000).toLocaleString("en-US", { weekday: "long", hour: "numeric", minute: "2-digit" })}` : "";
  return new Later(soon(resetsAt ? resetsAt * 1000 : undefined), `Drawing waits${when}, so your other agents have room.`);
}
