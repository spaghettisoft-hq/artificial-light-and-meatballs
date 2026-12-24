import type { Entity, EntityOf } from "../../web/src/protocol/index.ts";
import { parseEntity } from "../../web/src/protocol/index.ts";
import type { Library } from "./library.ts";

const SCRIPT: readonly Entity["kind"][] = ["scene", "beat", "shot", "take"];

/**
 * A project with its script as it was when a cut was made. A cut from before cuts held their own
 * captions needs it, because its recordings still say the old words.
 */
export async function scriptThen(cut: EntityOf<"cut">, now: readonly Entity[], library: Library, signal?: AbortSignal): Promise<Entity[]> {
  const madeAt = (await library.history(cut.id, signal)).at(-1)?.seq ?? 0;
  const then = new Map(now.map((entity) => [entity.id, entity]));
  for (const entity of await library.changedSince(madeAt, signal, cut.projectId)) {
    if (!SCRIPT.includes(entity.kind)) continue;
    const data = (await library.historyAt(entity.id, madeAt, signal))?.after;
    const old = data && parseEntity({ ...entity, data, deleted: false });
    if (old) then.set(entity.id, old);
    else then.delete(entity.id);
  }
  return [...then.values()];
}
