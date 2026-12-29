import { copyFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as z from "zod/mini";
import { log } from "../log.ts";
import type { Made } from "../providers/provider.ts";
import type { DrawLimits, Drawing } from "../providers/types.ts";
import { OFF, readLeft, turn } from "./codex.ts";
import { checkLeft, type Left, Nothing, wait } from "./draw.ts";
import { MODELS } from "./models.ts";
import { note, noteLeft } from "./standing.ts";
import { AgentError } from "./types.ts";

const ROLE = "You draw storyboard frames. Use your image tool exactly once, with the words you are given and the attached pictures as references. Add nothing of your own. Say nothing afterwards.";
/** Its drawing tool lives in its own code runner, which stays on without a shell or files behind it. */
const NOT_NEEDED = OFF.filter((feature) => feature !== "image_generation");

const { provider: ID } = MODELS.drawing;
const RIGHTS = { mime: "image/png", rights: "cleared", rightsNote: "Drawn with ChatGPT’s image tool, on the director’s subscription." } as const;

const drawn = z.object({
  type: z.literal("imageGeneration"),
  status: z.string(),
  failure: z.nullish(z.object({ type: z.string(), resetsAt: z.nullish(z.number()) })),
  savedPath: z.optional(z.string()),
  result: z.optional(z.string()),
});

/** One picture from ChatGPT, through Codex. */
export async function drawWithChatGPT({ prompt, images }: Drawing, { until, ...limits }: DrawLimits): Promise<Made> {
  const ask = { model: MODELS.drawing, role: ROLE, prompt, images, off: NOT_NEEDED, checkLeft: (said: unknown) => checkLeft(ID, leftIn(said), until) };
  let said = "";
  for await (const { method, params } of turn(ask, limits)) {
    const read = method === "item/completed" ? drawn.safeParse(params?.item) : undefined;
    if (method === "item/completed" && params?.item?.type === "agentMessage") said = params.item.text ?? "";
    if (!read?.success) continue;
    const { failure, savedPath, result } = read.data;
    if (failure) {
      if (failure.type !== "usageLimitExceeded") throw new AgentError("broken", "The drawing tool gave up on this one.");
      // This is its word on drawings alone, and no busy moment, so nobody asks again.
      throw wait(failure.resetsAt ? new Date(failure.resetsAt * 1000) : undefined);
    }
    const path = join(limits.folder, "drawing.png");
    if (result) await writeFile(path, Buffer.from(result, "base64"));
    else if (savedPath) await copyFile(savedPath, path);
    else continue;
    // It keeps a copy of everything it draws. ALM has this one.
    if (savedPath) await rm(savedPath, { force: true });
    note(ID);
    // There is nothing more to hear, and every further word costs some of the subscription.
    return { path, ...RIGHTS };
  }
  log("nothing was drawn", { by: ID, said });
  throw new Nothing();
}

const window = z.nullish(z.object({ usedPercent: z.number(), resetsAt: z.nullish(z.number()), windowDurationMins: z.nullish(z.number()) }));
const allowance = z.object({ ordinaryUsageAllowed: z.optional(z.boolean()), rateLimits: z.object({ primary: window, secondary: window }) });

function leftIn(said: unknown): Left | undefined {
  const read = allowance.safeParse(said);
  if (!read.success) return undefined;
  const { ordinaryUsageAllowed, rateLimits } = read.data;
  const windows = [rateLimits.primary, rateLimits.secondary].flatMap((one) => one ?? []);
  return {
    windows: windows.map(({ usedPercent, resetsAt, windowDurationMins }) => ({ usedPercent, resetsAt: resetsAt ? new Date(resetsAt * 1000).toISOString() : null, minutes: windowDurationMins ?? null })),
    isShut: ordinaryUsageAllowed === false,
  };
}

/** Throws `Later` when there is no room, for whoever asks ChatGPT something else beside a drawing. */
export async function checkChatGPT({ until, ...limits }: DrawLimits): Promise<void> {
  checkLeft(ID, leftIn(await readLeft(limits)), until);
}

/** Asks what is left, for Settings. It uses none of it, and only somebody who is signed in gets an answer. */
export async function lookAtChatGPT(limits: { folder: string; signal: AbortSignal }): Promise<void> {
  const left = leftIn(await readLeft(limits));
  if (left) noteLeft(ID, left.windows);
}
