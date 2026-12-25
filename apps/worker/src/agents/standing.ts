import * as z from "zod/mini";
import { adapterFor, providersByCategory, toolName } from "../providers/registry.ts";
import type { Adapter } from "../providers/types.ts";
import { detail, log } from "../log.ts";
import { HOUSE, writerAt } from "./models.ts";
import { asAgentError } from "./trouble.ts";
import type { AgentError } from "./types.ts";

/** How a provider's model did when it was last used or looked at. `says` is a plain sentence, never what the tool printed. */
export type Standing = { state: "ready" | "limit" | "signIn" | "broken"; says: string; until: string | null; checkedAt: string };
export type Allowance = { windows: { usedPercent: number; resetsAt: string | null; minutes: number | null }[]; checkedAt: string };

const standings = new Map<string, Standing>();
let allowance: Allowance | undefined;
let tell: () => void = () => undefined;

export const known = (): { standings: ReadonlyMap<string, Standing>; allowance: Allowance | undefined } => ({ standings, allowance });

/** Calls back whenever something new is known. */
export function onNews(listener: () => void): void {
  tell = listener;
}

/** It answered, or it didn't. Taking too long says nothing about the model. */
export function note(provider: string, failure?: AgentError): void {
  if (failure?.trouble === "slow") return;
  const state = failure?.trouble ?? "ready";
  set(provider, { state, says: failure?.message ?? `${toolName(provider)} works.`, until: failure?.until?.toISOString() ?? null });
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

/**
 * Asks each tool whether somebody is signed in, and each program on this machine whether it runs. None of it costs
 * anything. Whoever has an API key is heard of only when they are used, because looking at one would ask the director to
 * unlock their keychain for nothing.
 */
export async function lookAtAll(folder: string, signal: AbortSignal, signIns: ReadonlyMap<string, Adapter["probe"]> = new Map()): Promise<void> {
  await Promise.all([
    ...HOUSE.map(({ provider }) => look(provider, folder, signal)),
    ...[...signIns].map(([id, probe]) => lookAtSignIn(id, probe, signal)),
    lookAtLocal(signal),
  ]);
}

/** Only the programs on this machine, which come and go while the director sets them up. */
export async function lookAtLocal(signal: AbortSignal): Promise<void> {
  await Promise.all(providersByCategory("llm").flatMap(({ id, locality }) => (locality === "loopback" ? [lookHere(id, signal)] : [])));
}

async function lookAtSignIn(provider: string, probe: Adapter["probe"], stopped: AbortSignal): Promise<void> {
  const signal = AbortSignal.any([stopped, AbortSignal.timeout(LOOK_MS)]);
  try {
    const { checkedAt: _, ...found } = await probe(signal);
    set(provider, found);
  } catch (error) {
    if (!signal.aborted) log("could not look at a sign-in", { provider, error: detail(error) });
  }
}

/** The model that a program on this machine would write with, while it runs. */
const running = new Map<string, string>();
export const modelHere = (provider: string): string | undefined => running.get(provider);

/** One that was never seen isn't news. One that was there and is gone is. */
async function lookHere(provider: string, stopped: AbortSignal): Promise<void> {
  const signal = AbortSignal.any([stopped, AbortSignal.timeout(LOOK_MS)]);
  try {
    const writer = await writerAt(provider, signal);
    if (!writer) return;
    // It was there with the same model a moment ago, so there is nothing to tell.
    if (running.get(provider) === writer.model && standings.get(provider)?.state === "ready") return;
    running.set(provider, writer.model);
    set(provider, { state: "ready", says: `${toolName(provider)} works.`, until: null });
  } catch (error) {
    if (stopped.aborted) return;
    const failure = asAgentError(error, provider);
    if (failure.trouble !== "signIn" && !running.has(provider)) return;
    running.delete(provider);
    if (standings.get(provider)?.says === failure.message) return;
    set(provider, { state: failure.trouble === "signIn" ? "signIn" : "broken", says: failure.message, until: null });
  }
}

const LOOK_MS = 60_000;
/** A limit whose end nobody named. After this long it is worth another try. */
const UNTOLD_MS = 3_600_000;

async function look(provider: string, folder: string, stopped: AbortSignal): Promise<void> {
  const signal = AbortSignal.any([stopped, AbortSignal.timeout(LOOK_MS)]);
  try {
    const { checkedAt: _, ...found } = await (await adapterFor(provider)).probe(signal, folder);
    if (found.state === "signIn") return set(provider, found);
    // Anything else says nothing about the sign-in, so what was known stays.
    if (found.state !== "ready") return;
    const before = standings.get(provider);
    const isOver = before?.state === "limit" && Date.now() >= (before.until ? Date.parse(before.until) : Date.parse(before.checkedAt) + UNTOLD_MS);
    // Being signed in says nothing about a limit, or about what went wrong with the last answer.
    if (!before || before.state === "signIn" || before.state === "ready" || isOver) set(provider, found);
  } catch (error) {
    // Out of time, or the worker stops.
    if (!signal.aborted) log("could not look at a model", { provider, error: detail(error) });
  }
}

function set(provider: string, standing: Omit<Standing, "checkedAt">): void {
  standings.set(provider, { ...standing, checkedAt: new Date().toISOString() });
  tell();
}
