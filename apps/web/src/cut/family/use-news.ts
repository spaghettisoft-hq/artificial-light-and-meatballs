import { useEffect, useState } from "react";
import { parseEntity } from "../../protocol";
import { type Store, useStore } from "../../store";
import type { Cut, Edit } from "../edit/shots";
import { type News, newsFrom } from "./child";
import { editionsOf, isShort } from "./names";

/** What changed in the film since this version was made, or since he last settled it. */
export function useNews(cut: Cut, cuts: readonly Cut[]): News | null {
  const store = useStore();
  const editions = cut.data.versionOf && !isShort(cut) ? editionsOf(cut, cuts) : [];
  const newest = editions.at(-1);
  const seen = editions.findLast(({ id }) => cut.data.basis[id] !== undefined);
  const rev = seen && cut.data.basis[seen.id];
  const isMoved = newest !== undefined && seen !== undefined && rev !== undefined && (newest.id !== seen.id || newest.rev > rev);
  const [before, setBefore] = useState<{ key: string; edit: Edit }>();
  const key = `${seen?.id}@${rev}`;
  useEffect(() => {
    if (!isMoved || !seen || rev === undefined || before?.key === key) return undefined;
    let isWanted = true;
    void editAt(store, seen, rev).then((edit) => isWanted && edit && setBefore({ key, edit }));
    return () => {
      isWanted = false;
    };
  }, [store, isMoved, seen, rev, key, before]);
  return isMoved && before?.key === key ? newsFrom(before.edit, newest, cut) : null;
}

/** A cut as it was at an earlier revision. */
async function editAt(store: Store, cut: Cut, rev: number): Promise<Edit | undefined> {
  if (cut.rev === rev) return cut.data;
  const entry = await store.api.revision(cut.id, rev).catch(() => undefined);
  const found = entry?.after ? parseEntity({ ...cut, data: entry.after }) : null;
  return found?.kind === "cut" ? found.data : undefined;
}
