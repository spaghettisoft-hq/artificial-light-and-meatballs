import * as z from "zod/mini";
import { startChild } from "./child.ts";
import { readLeft } from "./codex.ts";
import { MODELS } from "./models.ts";
import { AgentError, type Model, TOOL_NAMES, type Vendor } from "./types.ts";

/** How a vendor's model did when it was last used or looked at. `says` is a plain sentence, never what the tool printed. */
export type Standing = { state: "ready" | "limit" | "signIn" | "broken"; says: string; until: string | null; checkedAt: string };
export type Allowance = { windows: { usedPercent: number; resetsAt: string | null; minutes: number | null }[]; checkedAt: string };

/** What writes with each vendor today. */
export const WRITERS: Readonly<Record<Vendor, Model>> = { anthropic: MODELS.writerClaude, openai: MODELS.writerCodex, google: MODELS.writerGemini };
export const VENDORS = Object.keys(WRITERS) as Vendor[];

const standings = new Map<Vendor, Standing>();
let allowance: Allowance | undefined;
let tell: () => void = () => undefined;

export const known = (): { standings: ReadonlyMap<Vendor, Standing>; allowance: Allowance | undefined } => ({ standings, allowance });

/** Calls back whenever something new is known. */
export function onNews(listener: () => void): void {
  tell = listener;
}

/** It answered, or it didn't. Taking too long says nothing about the model. */
export function note(vendor: Vendor, failure?: AgentError): void {
  if (failure?.trouble === "slow") return;
  const state = failure?.trouble ?? "ready";
  set(vendor, { state, says: failure?.message ?? `${TOOL_NAMES[vendor]} works.`, until: failure?.until?.toISOString() ?? null });
}

const window = z.nullish(z.object({ usedPercent: z.number(), resetsAt: z.nullish(z.number()), windowDurationMins: z.nullish(z.number()) }));
const left = z.object({ rateLimits: z.object({ primary: window, secondary: window }) });

/** What Codex says is used of the ChatGPT subscription. */
export function noteLeft(said: unknown): void {
  const read = left.safeParse(said);
  if (!read.success) return;
  const { primary, secondary } = read.data.rateLimits;
  const windows = [primary, secondary].flatMap((one) => one ?? []);
  allowance = {
    windows: windows.map(({ usedPercent, resetsAt, windowDurationMins }) => ({ usedPercent, resetsAt: resetsAt ? new Date(resetsAt * 1000).toISOString() : null, minutes: windowDurationMins ?? null })),
    checkedAt: new Date().toISOString(),
  };
  tell();
}

/** Asks each tool whether somebody is signed in. None of these uses any of a subscription. */
export async function lookAtAll(folder: string, signal: AbortSignal): Promise<void> {
  await Promise.all(VENDORS.map((vendor) => look(vendor, folder, signal)));
}

const LOOK_MS = 60_000;
/** A limit whose end nobody named. After this long it is worth another try. */
const UNTOLD_MS = 3_600_000;

async function look(vendor: Vendor, folder: string, stopped: AbortSignal): Promise<void> {
  const signal = AbortSignal.any([stopped, AbortSignal.timeout(LOOK_MS)]);
  try {
    const isIn = await isSignedIn[vendor](folder, signal);
    if (!isIn) return note(vendor, new AgentError("signIn", `${TOOL_NAMES[vendor]} isn't signed in on the worker's Mac.`));
    const before = standings.get(vendor);
    const isOver = before?.state === "limit" && Date.now() >= (before.until ? Date.parse(before.until) : Date.parse(before.checkedAt) + UNTOLD_MS);
    // Being signed in says nothing about a limit, or about what went wrong with the last answer.
    if (!before || before.state === "signIn" || before.state === "ready" || isOver) note(vendor);
  } catch (error) {
    if (signal.aborted) return;
    if (error instanceof Error && "code" in error && error.code === "ENOENT") note(vendor, new AgentError("signIn", `${TOOL_NAMES[vendor]} isn't installed on the worker's Mac.`));
    else if (error instanceof AgentError && error.trouble === "signIn") note(vendor, error);
    // Anything else says nothing about the sign-in, so what was known stays.
  }
}

const isSignedIn: Readonly<Record<Vendor, (folder: string, signal: AbortSignal) => Promise<boolean>>> = {
  anthropic: async (folder, signal) => (await run({ command: "claude", args: ["auth", "status"], folder, signal })).code === 0,
  openai: async (folder, signal) => {
    noteLeft(await readLeft({ folder, signal }));
    return true;
  },
  // It has no word for this, and only lists its models to somebody who is signed in.
  google: async (folder, signal) => /^gemini/m.test((await run({ command: "agy", args: ["models"], folder, signal })).said),
};

async function run(start: Parameters<typeof startChild>[0]): Promise<{ code: number | null; said: string }> {
  await using child = startChild(start);
  child.endInput();
  for await (const _ of child.lines);
  return child.closed;
}

function set(vendor: Vendor, standing: Omit<Standing, "checkedAt">): void {
  standings.set(vendor, { ...standing, checkedAt: new Date().toISOString() });
  tell();
}
