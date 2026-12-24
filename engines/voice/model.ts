import { type CatalogEntry, loadCatalog, type SttAdapterName, type SttEntry, type TtsAdapterName, type TtsEntry, type Where } from "../tools/catalog.ts";
import { ToolsError } from "../tools/folder.ts";
import { findInstalled, withNeeds } from "../tools/install.ts";
import { resolveSelectedStt, resolveSelectedTts } from "../tools/select.ts";
import type { Plan } from "./adapter.ts";

/**
 * The recommended models and what they need, as one checksum over those of their files. CI keeps the models it
 * downloads for as long as this file stays the same, so this has to change when they do. A test says what to.
 */
export const RECOMMENDED_FILES = "b1bcad9c14853c03e9e5e5949de0a6062a0703335c1238fdb1cb8925e6fc299b";

/** `off` is a choice. `missing` needs an install, or another choice. `message` says so to a person. */
export type NotReady = { state: "off" | "missing"; message: string };
export type Ready<Entry, Name extends TtsAdapterName | SttAdapterName> = { state: "ready"; entry: Entry; plan: Plan<Name> };

/** There is no model to speak or listen with. `message` is a plain sentence. */
export class ModelMissing extends Error {
  override name = "ModelMissing";
}

/** What was chosen to speak here, and whether it can. It only looks, and downloads nothing. */
export const chosenVoice = (where?: Where): Promise<Ready<TtsEntry, TtsAdapterName> | NotReady> =>
  look(() => resolveSelectedTts(where), "Scratch voices are turned off on this computer.", where);

/** What was chosen to listen here, and whether it can. It only looks, and downloads nothing. */
export const chosenEar = (where?: Where): Promise<Ready<SttEntry, SttAdapterName> | NotReady> =>
  look(() => resolveSelectedStt(where), "Dictation is turned off on this computer.", where);

async function look<Entry extends TtsEntry | SttEntry>(resolve: () => Promise<Entry | undefined>, off: string, where: Where = {}): Promise<Ready<Entry, Entry["adapter"]> | NotReady> {
  try {
    const entry = await resolve();
    if (!entry) return { state: "off", message: off };
    const all = withNeeds(entry, (await loadCatalog(where)).entries);
    const folders = new Map<CatalogEntry["kind"], string>();
    for (const one of all) {
      const folder = await findInstalled(one, where.folder);
      if (!folder) return { state: "missing", message: `${one.name} isn't installed on this computer yet. Install it with \`node engines/voice/install.ts\` and try again.` };
      folders.set(one.kind, folder);
    }
    const phonemizer = folders.get("phonemes");
    const plan: Plan<Entry["adapter"]> = {
      adapter: entry.adapter,
      folder: folders.get(entry.kind) ?? "",
      voices: entry.kind === "tts" ? entry.voices : {},
      ...(phonemizer && { phonemizer }),
    };
    return { state: "ready", entry, plan };
  } catch (error) {
    if (error instanceof ToolsError) return { state: "missing", message: error.message };
    throw error;
  }
}
