import type { DataOf } from "../protocol";
import type { Reader } from "../store/reader";
import { viewsOf } from "./sheet";

/**
 * Whether a picture was drawn from a front they had before, or from one he didn't take. It shows them as they were:
 * it stays to look at, and nothing on the sheet is done because of it. What he put there himself is never old.
 */
export function isOfOldFront(store: Reader, data: DataOf<"character">, assetId: string): boolean {
  const front = viewsOf(data).find(({ place }) => place === "front");
  const from = store.get("asset", assetId)?.data.madeFrom ?? [];
  if (!front?.assetId || from.includes(front.assetId)) return false;
  const others = new Set([...front.candidateIds, ...(data.mockups ?? []).map((one) => one.assetId)]);
  return from.some((id) => others.has(id));
}
