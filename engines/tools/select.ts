import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as z from "zod/mini";
import { renameWithRetry } from "../process.ts";
import { type CatalogEntry, loadCatalog, type SttEntry, type TtsEntry, type Where } from "./catalog.ts";
import { ToolsError, toolsFolder } from "./folder.ts";

const FILE = "selection.json";

/** An id from the catalog, or `recommended`, which follows ALM's own pick through every release, or `none`. */
const choice = z.string().check(z.minLength(1));
const saved = z.object({ version: z.literal(1), tts: choice, stt: choice });

export type Selection = {
  tts: string;
  stt: string;
  /** Whether a person has chosen. Until then ALM goes by its own pick, and downloads none of it. */
  decided: boolean;
};

export async function readSelection(folder = toolsFolder()): Promise<Selection> {
  try {
    const { tts, stt } = saved.parse(JSON.parse(await readFile(join(folder, FILE), "utf8")));
    return { tts, stt, decided: true };
  } catch {
    return { tts: "recommended", stt: "recommended", decided: false };
  }
}

/** "Accept recommended defaults". */
export const acceptRecommended = (where?: Where): Promise<Selection> => choose({ tts: "recommended", stt: "recommended" }, where);

/** "Skip local models". */
export const skipLocalModels = (where?: Where): Promise<Selection> => choose({ tts: "none", stt: "none" }, where);

/** Keeps what a person picked. What is left out stays as it was. It installs nothing. */
export async function choose(wanted: { tts?: string; stt?: string }, where: Where = {}): Promise<Selection> {
  const { folder = toolsFolder() } = where;
  const { entries } = await loadCatalog(where);
  // Only what is new is checked, so someone can leave a model that is gone.
  if (wanted.tts !== undefined) pick(entries, "tts", wanted.tts);
  if (wanted.stt !== undefined) pick(entries, "stt", wanted.stt);
  const { tts, stt } = { ...(await readSelection(folder)), ...wanted };
  await mkdir(folder, { recursive: true });
  const partial = join(folder, `${FILE}.${crypto.randomUUID()}.part`);
  await writeFile(partial, `${JSON.stringify({ version: 1, tts, stt }, null, 2)}\n`);
  await renameWithRetry(partial, join(folder, FILE));
  return { tts, stt, decided: true };
}

/** What speaks on this computer, or nothing when a person wants no local voice. It may not be installed yet. */
export async function resolveSelectedTts(where: Where = {}): Promise<TtsEntry | undefined> {
  return pick((await loadCatalog(where)).entries, "tts", (await readSelection(where.folder)).tts);
}

/** What listens on this computer, or nothing when a person wants no local dictation. It may not be installed yet. */
export async function resolveSelectedStt(where: Where = {}): Promise<SttEntry | undefined> {
  return pick((await loadCatalog(where)).entries, "stt", (await readSelection(where.folder)).stt);
}

export const isLocalTtsEnabled = async (folder?: string): Promise<boolean> => (await readSelection(folder)).tts !== "none";
export const isLocalSttEnabled = async (folder?: string): Promise<boolean> => (await readSelection(folder)).stt !== "none";

type Of<Kind> = Extract<CatalogEntry, { kind: Kind }>;

function pick<Kind extends "tts" | "stt">(entries: readonly CatalogEntry[], kind: Kind, wanted: string): Of<Kind> | undefined {
  if (wanted === "none") return undefined;
  const found = entries.find((one) => one.kind === kind && (wanted === "recommended" ? one.recommended : one.id === wanted));
  // Another model in its place would change how everybody sounds, and nobody would know why.
  if (!found && wanted !== "recommended") throw new ToolsError(`This computer has no ${kind === "tts" ? "voice" : "dictation"} model called ${wanted}. Choose another one.`);
  return found as Of<Kind> | undefined;
}
