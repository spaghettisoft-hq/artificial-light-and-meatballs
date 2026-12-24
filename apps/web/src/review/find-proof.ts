import type { Film } from "../film";
import type { ProjectFilm } from "../player";
import { type Entity, type HistoryEntry, parseEntity } from "../protocol";
import type { Store } from "../store";
import type { Note } from "./note-stage";

/** The film before and after a note was done. `after` is left out when it is the live film as it is now. */
export type Proof = { before: Film; after?: Film };

const found = new Map<string, Promise<Proof | null>>();

/** What a note changed, as something to play. Null when it changed nothing that shows. */
export function proofOf(store: Store, film: ProjectFilm, note: Note): Promise<Proof | null> {
  const key = `${note.id}/${note.data.resultChangeId ?? ""}`;
  const known = found.get(key);
  if (known) return known;
  const asked = findProof(store, film, note);
  found.set(key, asked);
  // The studio may be away. Ask again next time.
  asked.catch(() => found.delete(key));
  return asked;
}

async function findProof(store: Store, film: ProjectFilm, { data }: Note): Promise<Proof | null> {
  const { resultChangeId: changeId, target } = data;
  if (!changeId) return null;
  const sceneId = target.sceneId ?? store.get("beat", target.beatId)?.data.sceneId;
  // Asking for what changed since the start is the one read that includes lines deleted since.
  const { entities } = await store.api.sync({ project: film.projectId }, 1);
  const near = entities.filter((entity) => {
    if (entity.kind === "scene") return entity.id === sceneId;
    if (entity.kind === "beat" || entity.kind === "shot") return entity.data.sceneId === sceneId;
    return entity.kind === "cut" && entity.data.parentId === target.cutId;
  });
  const changes = await Promise.all(
    near.map(async (entity) => ({ entity, entry: (await store.api.history(entity.id)).find((each) => each.changeId === changeId) })),
  );
  const cut = changes.find(({ entity, entry }) => entity.kind === "cut" && entry)?.entity;
  const old = cut && target.cutId ? film.filmFor(target.cutId) : undefined;
  const next = cut && film.filmFor(cut.id);
  if (old && next) return { before: old, after: next };

  const past = new Map<string, Entity | null>();
  for (const { entity, entry } of changes) if (entry && entity.kind !== "cut") past.set(entity.id, asItWas(entity, entry));
  if (past.size === 0) return null;
  const now = film.entities().filter(({ id }) => !past.has(id));
  const before = film.filmFor(undefined, [...now, ...[...past.values()].filter((entity) => entity !== null)]);
  return before ? { before } : null;
}

function asItWas(entity: Entity, { before }: HistoryEntry): Entity | null {
  return before && parseEntity({ ...entity, data: before, deleted: false });
}
