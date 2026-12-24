import { type Entity, parseEntities, syncResponse } from "../../web/src/protocol/index.ts";
import { type Http, Refused } from "./http.ts";
import type { Library } from "./library.ts";
import { detail, log } from "./log.ts";
import { idFrom } from "./writes.ts";

/** How often one file may be asked for, over all starts, when its job fails. */
const TRIES = 3;

/**
 * Asks for a new derive for each file that an older worker couldn't finish. The ids come from the
 * assets, so asking again changes nothing, and once every file is ready there is nothing to ask.
 */
export async function askForMissingCopies(http: Http, library: Library, signal: AbortSignal): Promise<number> {
  const old = (await library.changedSince(0, signal)).flatMap((entity) => {
    const missing = missingCopy(entity);
    return missing ? [{ ...entity, missing }] : [];
  });
  let asked = 0;
  for (const { id: assetId, projectId, missing } of old) {
    try {
      for (let attempt = 1; attempt <= TRIES; attempt++) {
        const json = { id: idFrom(assetId, `${missing} ${attempt}`), type: "derive", projectId, input: { assetId } };
        const { entities } = await http.json(syncResponse, "/api/jobs", { method: "POST", json, signal });
        const [job] = parseEntities(entities);
        if (job?.kind !== "job" || job.data.status !== "failed") break;
      }
      asked++;
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      log("could not ask for a missing copy", { asset: assetId, error: detail(error) });
    }
  }
  if (asked > 0) log("asked for copies of older files", { asked });
  return asked;
}

/** What a file should have and doesn't. Undefined when it has everything. */
function missingCopy(entity: Entity): "sound" | "picture" | undefined {
  if (entity.kind !== "asset" || entity.deleted) return undefined;
  const { media, mime, name, silentOnly, derived } = entity.data;
  // Only a video with sound has peaks, and a silent-only one never does.
  if (media === "video") return !silentOnly && derived.peaks && !derived.sound ? "sound" : undefined;
  // Drawings and Apple sounds couldn't be read at first.
  const isDrawing = media === "image" && mime.startsWith("image/svg");
  const isCaf = media === "audio" && !silentOnly && (/caf/.test(mime) || /\.caf$/i.test(name));
  return (isDrawing || isCaf) && !derived.proxy ? (isDrawing ? "picture" : "sound") : undefined;
}
