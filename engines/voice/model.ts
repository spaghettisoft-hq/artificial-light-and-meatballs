import type { AudioTask } from "../audio/manifest.ts";
import { findPack, needsPack, packPlace } from "../audio/packs.ts";
import { type Maker, makerOf } from "../audio/provenance.ts";
import { type CatalogEntry, isModel, loadCatalog, type ModelEntry, type SttEntry, type TtsEntry, type Where } from "../tools/catalog.ts";
import { ToolsError, toolsFolder } from "../tools/folder.ts";
import { findInstalled, withNeeds } from "../tools/install.ts";
import { NAMES, resolveSelected } from "../tools/select.ts";
import type { Plan } from "./adapter.ts";

/**
 * What a plain computer gets when it takes the recommended models, with what they need, as one checksum over those of their files. CI keeps the models it
 * downloads for as long as this file stays the same, so this has to change when they do. A test says what to.
 */
export const RECOMMENDED_FILES = "03622d659b93f96d53215545daab8a19a80cd9480640ed7f18569f918149eb49";

/** `off` is a choice. `missing` needs an install, or another choice. `message` says so to a person. */
export type NotReady = { state: "off" | "missing"; message: string };
export type Ready<Entry extends ModelEntry = ModelEntry> = { state: "ready"; entry: Entry; plan: Plan; maker: Maker };

/** There is no model to speak or listen with. `message` is a plain sentence. */
export class ModelMissing extends Error {
  override name = "ModelMissing";
}

/** What was chosen to speak here, and whether it can. It only looks, and downloads nothing. */
export const chosenVoice = (where?: Where): Promise<Ready<TtsEntry> | NotReady> => look(async () => (await resolveSelected("tts", where)) as TtsEntry | undefined, "Scratch voices are turned off on this computer.", where);

/** What was chosen to listen here, and whether it can. It only looks, and downloads nothing. */
export const chosenEar = (where?: Where): Promise<Ready<SttEntry> | NotReady> => look(async () => (await resolveSelected("stt", where)) as SttEntry | undefined, "Dictation is turned off on this computer.", where);

/** The model for any task: the one that was named, or else the one that was chosen for it. */
export const chosenModel = (kind: AudioTask, id: string | undefined, where: Where = {}): Promise<Ready | NotReady> =>
  look(
    async () => {
      if (id === undefined) return resolveSelected(kind, where);
      const entry = (await loadCatalog(where)).entries.find((one): one is ModelEntry => one.id === id && isModel(one) && one.kind === kind);
      if (!entry) throw new ToolsError(`This computer has no ${NAMES[kind]} model called ${id}. Choose another one.`);
      return entry;
    },
    `No model for ${NAMES[kind]} is chosen on this computer, or none fits it. Settings has them.`,
    where,
  );

async function look<Entry extends ModelEntry>(resolve: () => Promise<Entry | undefined>, off: string, where: Where = {}): Promise<Ready<Entry> | NotReady> {
  try {
    const entry = await resolve();
    if (!entry) return { state: "off", message: off };
    const all = withNeeds(entry, (await loadCatalog(where)).entries);
    const folders = new Map<CatalogEntry["kind"], string>();
    for (const one of all) {
      const folder = await findInstalled(one, where.folder);
      if (!folder) return { state: "missing", message: `${one.name} isn't installed on this computer yet. Install it in Settings and try again.` };
      folders.set(one.kind, folder);
    }
    const pack = needsPack(entry) ? findPack(entry.adapter, where.folder ?? toolsFolder()) : undefined;
    if (needsPack(entry) && !pack) return { state: "missing", message: `${entry.name} needs a pack that ALM doesn't bring along. Say where yours is in ${packPlace(entry.adapter)}, in the tools folder.` };
    const phonemizer = folders.get("phonemes");
    const plan: Plan = {
      adapter: entry.adapter,
      folder: folders.get(entry.kind) ?? "",
      voices: entry.kind === "tts" ? entry.voices : {},
      ...(phonemizer && { phonemizer }),
      ...(pack && { pack }),
    };
    return { state: "ready", entry, plan, maker: makerOf(entry) };
  } catch (error) {
    if (error instanceof ToolsError) return { state: "missing", message: error.message };
    throw error;
  }
}
