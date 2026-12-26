import type { Kind } from "../protocol";
import type { Reader } from "../store/reader";

/** What else a file can be made from. Each of these has rules of its own, and none is a picture of somebody. */
const OTHERS: readonly Kind[] = ["scene", "beat", "shot", "take", "cut", "character", "set", "brand", "project"];

/** The director said yes to a picture on somebody's sheet, also when it was drawn from their photo. So nothing behind it counts. */
const isOnSheet = (store: Reader, id: string): boolean =>
  store.list("character").some(({ data }) => [data, ...(data.looks ?? [])].some(({ sheet }) => sheet?.some(({ assetId }) => assetId === id)));

/**
 * Whether a file may go to somebody outside when ALM picks it by itself, and not the director: nobody's photo, nothing
 * private, blocked or silent-only, and nothing that was made from any of that, however far back. With `isCleared` all of it has
 * to be cleared too. A file nobody knows any more could have been anything, so with one of those it stays.
 */
export function mayLeave(store: Reader, id: string | undefined, { isCleared }: { isCleared: boolean }): boolean {
  if (id === undefined) return false;
  const seen = new Set<string>();
  const next = [id];
  for (let one = next.pop(); one !== undefined; one = next.pop()) {
    if (seen.has(one)) continue;
    seen.add(one);
    const each = one;
    const asset = store.get("asset", each)?.data;
    if (!asset) {
      if (each !== id && OTHERS.some((kind) => store.get(kind, each))) continue;
      return false;
    }
    const { photoOfPerson, workspace, silentOnly, rights, madeFrom = [] } = asset;
    if (photoOfPerson || workspace === "private" || silentOnly || rights === "blocked" || (isCleared && rights !== "cleared")) return false;
    if (!isOnSheet(store, each)) next.push(...madeFrom);
  }
  return true;
}
