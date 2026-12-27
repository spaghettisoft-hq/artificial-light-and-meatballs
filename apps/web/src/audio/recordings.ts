import { whatForbids } from "../../../../engines/audio/consent.ts";
import type { EntityOf } from "../protocol";
import type { Reader } from "../store/reader";

/**
 * Whether a recording can lend its voice to this film, so that nobody picks one that the studio refuses. It asks the same as the studio:
 * the recording and everything it was made from, however far back. One that the page can't see any more is the studio's to judge.
 */
export function canLend(store: Reader, { id, projectId: home, data }: EntityOf<"asset">, projectId: string | null): boolean {
  if (home !== null && home !== projectId) return false;
  if (data.media !== "audio" && data.media !== "video") return false;
  const film = projectId ? store.get("project", projectId)?.data.workspace : undefined;
  const seen = new Set<string>();
  const next = [id];
  for (let one = next.pop(); one !== undefined; one = next.pop()) {
    if (seen.has(one)) continue;
    seen.add(one);
    const file = store.get("asset", one)?.data;
    if (!file) continue;
    if (whatForbids(file, film)) return false;
    next.push(...(file.madeFrom ?? []));
  }
  return true;
}
