import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as z from "zod/mini";
import { renameWithRetry } from "../process.ts";
import { AUDIO_TASKS, type AudioTask, fitOf } from "../audio/manifest.ts";
import { thisMachine } from "../audio/machine.ts";
import { findPack, needsPack } from "../audio/packs.ts";
import { type CatalogEntry, isModel, loadCatalog, type ModelEntry, type Where } from "./catalog.ts";
import { ToolsError, toolsFolder } from "./folder.ts";
import { findInstalledNow } from "./install.ts";

const FILE = "selection.json";

/** An id from the catalog, or `recommended`, which follows ALM's own pick through every release, or `none`. */
const choice = z.string().check(z.minLength(1));
const optional = z.optional(choice);
/** A file from before there was anything but voices and dictation has only those two. */
const saved = z.object({ version: z.literal(1), tts: choice, stt: choice, sfx_text: optional, sfx_video: optional, music: optional, lipsync: optional, align: optional });

type Chosen = { tts: string; stt: string } & Partial<Record<AudioTask, string>>;
export type Selection = Chosen & {
  /** Whether a person has chosen. Until then ALM goes by its own pick, and downloads none of it. */
  decided: boolean;
};

/** What was picked for a task. What nobody said anything about is ALM's own pick. */
export const choiceOf = (selection: Partial<Record<AudioTask, string>>, kind: AudioTask): string => selection[kind] ?? "recommended";

export async function readSelection(folder = toolsFolder()): Promise<Selection> {
  try {
    const { version: _version, ...chosen } = saved.parse(JSON.parse(await readFile(join(folder, FILE), "utf8")));
    return { ...tidy(chosen), decided: true };
  } catch {
    return { tts: "recommended", stt: "recommended", decided: false };
  }
}

/** "Accept recommended defaults". */
export const acceptRecommended = (where?: Where): Promise<Selection> => choose({ tts: "recommended", stt: "recommended" }, where);

/** "Skip local models". */
export const skipLocalModels = (where?: Where): Promise<Selection> => choose({ tts: "none", stt: "none" }, where);

/** Keeps what a person picked. What is left out stays as it was. It installs nothing. */
export async function choose(wanted: Partial<Record<AudioTask, string>>, where: Where = {}): Promise<Selection> {
  const { folder = toolsFolder() } = where;
  const { entries } = await loadCatalog(where);
  // Only what is new is checked, so someone can leave a model that is gone.
  for (const kind of AUDIO_TASKS) if (wanted[kind] !== undefined) byName(entries, kind, wanted[kind]);
  const { decided: _decided, ...before } = await readSelection(folder);
  const chosen = tidy({ ...before, ...wanted });
  await mkdir(folder, { recursive: true });
  const partial = join(folder, `${FILE}.${crypto.randomUUID()}.part`);
  await writeFile(partial, `${JSON.stringify({ version: 1, ...chosen }, null, 2)}\n`);
  await renameWithRetry(partial, join(folder, FILE));
  return { ...chosen, decided: true };
}

/** Without the tasks that nobody said anything about. */
function tidy({ tts = "recommended", stt = "recommended", ...more }: { [K in AudioTask]?: string | undefined }): Chosen {
  return { tts, stt, ...Object.fromEntries(Object.entries(more).filter(([, id]) => id !== undefined)) };
}

/**
 * The model that does something on this computer, or nothing when a person wants none for it, or when there is none. It may not be
 * installed yet, and it may still need its pack.
 */
export async function resolveSelected<Kind extends AudioTask>(kind: Kind, where: Where = {}): Promise<Of<Kind> | undefined> {
  const { folder = toolsFolder(), machine = await thisMachine() } = where;
  const { entries } = await loadCatalog(where);
  const wanted = choiceOf(await readSelection(folder), kind);
  if (wanted !== "recommended") return byName(entries, kind, wanted);
  return recommendedFor(entries, kind, { fit: (entry) => fitOf(entry.hardware, machine), isInstalled: (entry) => findInstalledNow(entry, folder) !== undefined, hasPack: (entry) => findPack(entry.adapter, folder) !== undefined });
}
/** What speaks on this computer, or nothing when a person wants no local voice. */
export const resolveSelectedTts = (where?: Where): Promise<Of<"tts"> | undefined> => resolveSelected("tts", where);
/** What listens on this computer, or nothing when a person wants no local dictation. */
export const resolveSelectedStt = (where?: Where): Promise<Of<"stt"> | undefined> => resolveSelected("stt", where);

export const isLocalTtsEnabled = async (folder?: string): Promise<boolean> => (await readSelection(folder)).tts !== "none";
export const isLocalSttEnabled = async (folder?: string): Promise<boolean> => (await readSelection(folder)).stt !== "none";

type Of<Kind extends AudioTask> = ModelEntry & { kind: Kind };
type Here = { fit: (entry: ModelEntry) => number | undefined; isInstalled: (entry: ModelEntry) => boolean; hasPack: (entry: ModelEntry) => boolean };

/**
 * ALM's own pick for one computer. Of the models it recommends, it takes the largest that fits and can run. One that is here already
 * goes before a larger one that isn't, so an update or a new pack never leaves anybody without a voice. A pick from before counts
 * only where it is installed. When every one that fits still needs a pack, it names the largest, so that the director can read which.
 * `apps/api/src/tools/catalog.rs` picks by the same rules.
 */
export function recommendedFor<Kind extends AudioTask>(entries: readonly CatalogEntry[], kind: Kind, { fit, isInstalled, hasPack }: Here): Of<Kind> | undefined {
  const all = entries.filter((one): one is Of<Kind> => isModel(one) && one.kind === kind);
  const fitting = all.filter((one) => one.recommended && fit(one) !== undefined).toSorted((a, b) => (fit(b) ?? 0) - (fit(a) ?? 0));
  const ready = fitting.filter((one) => !needsPack(one) || hasPack(one));
  const before = all.filter((one) => one.wasRecommended);
  return [...ready, ...before].find(isInstalled) ?? ready[0] ?? fitting[0];
}

/** The entry a person named. */
function byName<Kind extends AudioTask>(entries: readonly CatalogEntry[], kind: Kind, wanted: string): Of<Kind> | undefined {
  if (wanted === "none" || wanted === "recommended") return undefined;
  const found = entries.find((one): one is Of<Kind> => isModel(one) && one.kind === kind && one.id === wanted);
  // Another model in its place would change how everybody sounds, and nobody would know why.
  if (!found) throw new ToolsError(`This computer has no ${NAMES[kind]} model called ${wanted}. Choose another one.`);
  return found;
}

/** In a sentence to the director. */
export const NAMES: Readonly<Record<AudioTask, string>> = { tts: "voice", stt: "dictation", sfx_text: "sound effects", sfx_video: "sound for a clip", music: "music", lipsync: "lip-sync", align: "word timing" };
