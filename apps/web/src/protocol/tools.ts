import * as z from "zod/mini";

/** `phonemes` tells the voices how words sound. */
const kind = z.enum(["tool", "phonemes", "tts", "stt"]);

const about = {
  id: z.string(),
  kind,
  version: z.string(),
  name: z.string(),
  description: z.string(),
  recommended: z.boolean(),
  /** Other entries that have to be here too. An install brings them along. */
  requires: z.array(z.string()),
  /** What there is to download, as far as anybody knows. */
  sizeBytes: z.number(),
  license: z.object({ name: z.string(), url: z.optional(z.string()) }),
  source: z.optional(z.string()),
  /** To say wherever somebody sees what they have. */
  attribution: z.optional(z.string()),
  /** What its sounds may be used for. `temp` keeps them out of a public film. */
  outputRights: z.optional(z.enum(["cleared", "temp", "unknown"])),
  /** Somebody added it on this computer. */
  custom: z.boolean(),
  installed: z.boolean(),
};

/** A program or model that this computer can use, and how it is with it right now. */
export const toolEntry = z.discriminatedUnion("status", [
  z.object({ ...about, status: z.enum(["idle", "queued", "installed"]) }),
  z.object({ ...about, status: z.literal("downloading"), doneBytes: z.optional(z.number()), totalBytes: z.optional(z.number()) }),
  z.object({ ...about, status: z.literal("error"), error: z.string() }),
]);
export type ToolEntry = z.infer<typeof toolEntry>;

/** An id, or `recommended`, which follows ALM's own pick through every release, or `none`. */
export const toolSelection = z.object({ tts: z.string(), stt: z.string() });
export type ToolSelection = z.infer<typeof toolSelection>;

export const toolsState = z.object({
  /** None on a system that the catalog doesn't know. */
  platform: z.nullable(z.string()),
  /** Whether somebody has chosen. Until then ALM goes by its own pick, and downloads none of it. */
  decided: z.boolean(),
  selection: toolSelection,
  entries: z.array(toolEntry),
  /** What the worker is to install, in this order. */
  wanted: z.array(z.string()),
});
export type ToolsState = z.infer<typeof toolsState>;

export type ToolsChoice = { preset: "recommended" | "skip" } | Partial<ToolSelection>;
export type ToolsOrder = { ids: readonly string[] } | { preset: "recommended"; includeDictation?: boolean };
