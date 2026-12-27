import * as z from "zod/mini";
import { AUDIO_TASKS, type AudioTask, type Controls, RUNTIMES, whatIsWrongWithControls } from "../../../../engines/audio/manifest.ts";

/** `phonemes` tells the voices how words sound. The others are what a model does. */
const kind = z.enum(["tool", "phonemes", ...AUDIO_TASKS]);
const spdx = z.object({ spdx: z.string(), url: z.string() });

const about = {
  id: z.string(),
  kind,
  version: z.string(),
  name: z.string(),
  description: z.string(),
  /** ALM's own pick for this computer. There is one at the most for each thing a model does. */
  recommended: z.boolean(),
  /** Other entries that have to be here too. An install brings them along. */
  requires: z.array(z.string()),
  /** What there is to download, as far as anybody knows. */
  sizeBytes: z.number(),
  /** Of a model, what the model itself is under. */
  license: z.object({ name: z.string(), url: z.optional(z.string()) }),
  /** Only a model has the rest up to `voices`. The two licenses are missing on one that somebody added. */
  codeLicense: z.optional(spdx),
  weightLicense: z.optional(spdx),
  adapter: z.optional(z.string()),
  runtime: z.optional(z.enum(RUNTIMES)),
  /** Any one of the tiers is enough. */
  hardware: z.optional(z.object({ tiers: z.array(z.string()) })),
  /** Whether this computer is large enough for it. */
  fits: z.optional(z.boolean()),
  /** Where in the tools folder the pack it needs would be. Missing when it has one or needs none. */
  missingPack: z.optional(z.string()),
  /** What can be set about it. The page draws these, whatever they are. */
  controls: z.optional(z.custom<Controls>((controls) => whatIsWrongWithControls(controls) === undefined)),
  /** The ids of its voices, each with the model's own name for it. */
  voices: z.optional(z.record(z.string(), z.string())),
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
export const toolSelection = z.object({
  tts: z.string(),
  stt: z.string(),
  /** Missing until somebody chooses, and then it is ALM's own pick. */
  sfx_text: z.optional(z.string()),
  sfx_video: z.optional(z.string()),
  music: z.optional(z.string()),
  lipsync: z.optional(z.string()),
  align: z.optional(z.string()),
});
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

/** Whether an entry comes with "Accept Recommended Defaults". Whatever else a model does is large, and comes only when somebody asks for it by name. */
export const isDefault = ({ recommended, kind }: Pick<ToolEntry, "recommended" | "kind">, isWithEar: boolean): boolean =>
  recommended && (kind === "tool" || kind === "tts" || (kind === "stt" && isWithEar));

/** The model that does something on this computer, or nothing when the director wants none, or when there is none. */
export function modelFor({ entries, selection }: ToolsState, task: AudioTask): ToolEntry | undefined {
  const chosen = selection[task] ?? "recommended";
  return entries.find(({ kind: does, id, recommended }) => does === task && (chosen === "recommended" ? recommended : id === chosen));
}
