import type { EntityOf, Kind } from "../protocol";
import type { Store } from "../store";

/** What somebody makes in a film. Jobs and files come and go behind it. */
const WORK: readonly Kind[] = ["scene", "beat", "shot", "take", "cut", "note", "pitch", "reference"];

type Dated = { projectId: string | null; updatedAt: string };

const known = new WeakMap<readonly Dated[], ReadonlyMap<string, string>>();

/** The newest change in each project, for one kind. It is worked out again only when something of that kind changed. */
function newestIn(list: readonly Dated[]): ReadonlyMap<string, string> {
  const before = known.get(list);
  if (before) return before;
  const newest = new Map<string, string>();
  for (const { projectId, updatedAt } of list) if (projectId && updatedAt > (newest.get(projectId) ?? "")) newest.set(projectId, updatedAt);
  known.set(list, newest);
  return newest;
}

/** When a film was last worked on, which is not when its title was last changed. */
export const lastWorked = (store: Store, { id, updatedAt }: EntityOf<"project">): string =>
  WORK.reduce((latest, kind) => {
    const at = newestIn(store.list(kind)).get(id) ?? "";
    return at > latest ? at : latest;
  }, updatedAt);
