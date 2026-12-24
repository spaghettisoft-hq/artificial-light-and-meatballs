import type { EntityOf } from "../protocol";
import type { Reader } from "../store/reader";

/**
 * Everybody of the studio's cast and of any film. Whoever ALM found for one film is only that film's
 * until the director says yes to them, so no list has them before that. Somebody he began himself is on it from the start.
 */
export function onTheList(store: Reader): EntityOf<"character">[] {
  const found = new Set(store.list("project").flatMap(({ data }) => data.casting?.map(({ characterId }) => characterId) ?? []));
  return store.list("character").filter(({ id, data }) => (data.stage ?? "approved") === "approved" || (data.stage === "mockup" && !found.has(id)));
}
