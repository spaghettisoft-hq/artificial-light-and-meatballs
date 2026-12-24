import type { Allowance, ModelStanding, Vendor } from "../protocol/settings";

export const NAMES: Readonly<Record<Vendor, string>> = { anthropic: "Claude", openai: "GPT", google: "Gemini" };

export const COUNTS = ["One", "Two", "Three", "Four"] as const;

/** "Three writers". */
export const writersWords = (count: number): string => `${COUNTS[count - 1]} writer${count === 1 ? "" : "s"}`;

export type Standing = { tone: "done" | "attention" | "danger" | "quiet"; words: string; isAble: boolean; needsSignIn?: true };

/** What the worker knows about a model, in as few words as it takes. */
export function standingOf(model: ModelStanding | undefined, now = new Date()): Standing {
  if (!model) return { tone: "quiet", words: "Nothing heard yet", isAble: true };
  const { state } = model;
  const until = model.until ? new Date(model.until) : undefined;
  if (state === "signIn") return { tone: "danger", words: "Not signed in", isAble: false, needsSignIn: true };
  if (state === "limit" && (!until || until > now)) return { tone: "attention", words: until ? `Used up until ${dayAndTime(until)}` : "Used up for now", isAble: false };
  if (state === "broken") return { tone: "attention", words: "Stopped halfway last time", isAble: true };
  return { tone: "done", words: `Ready, ${versionOf(model.model)}`, isAble: true };
}

/** "Opus 5.5" for `claude-opus-5-5`, "6.2 Astra" for `gpt-6.2-astra`. The maker's name stands above it. */
export function versionOf(model: string): string {
  const [, ...parts] = model.split("-");
  const words = parts.join(" ").replace(/(\d) (?=\d)/g, "$1.").replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
  return words || model;
}

/** What is left of the ChatGPT week, which every drawing uses. */
export function weekOf(allowance: Allowance | null): { left: number; floor: number; startsOver: string | undefined } | undefined {
  const week = allowance?.windows.toSorted((a, b) => (b.minutes ?? 0) - (a.minutes ?? 0))[0];
  if (!allowance || !week) return undefined;
  return {
    left: Math.max(0, Math.round(100 - week.usedPercent)),
    floor: Math.max(0, 100 - allowance.drawUntil),
    startsOver: week.resetsAt ? dayAndTime(new Date(week.resetsAt)) : undefined,
  };
}

const dayAndTime = (date: Date): string => date.toLocaleString("en-US", { weekday: "long", hour: "numeric", minute: "2-digit" });

/** "Claude", "Claude and GPT", "Claude, GPT and Gemini". */
export const listed = (names: readonly string[]): string => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`);
