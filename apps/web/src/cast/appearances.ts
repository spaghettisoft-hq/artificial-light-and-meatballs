import type { EntityOf } from "../protocol";
import { speaks } from "../film";
import { peopleHere } from "./parts";
import type { Store } from "../store";

export function filmsWithCharacter(store: Store, character: EntityOf<"character">): string[] {
  const found = new Set<string>();
  for (const beat of store.list("beat")) if (beat.projectId && speaks(beat, character) && (beat.data.characterId || peopleHere(store, beat.projectId).some(({ id }) => id === character.id))) found.add(beat.projectId);
  for (const { projectId, data } of store.list("shot")) if (projectId && data.characterIds.includes(character.id)) found.add(projectId);
  return live(store, found);
}

export function filmsWithSet(store: Store, setId: string): string[] {
  const found = new Set<string>();
  for (const kind of ["scene", "shot"] as const) {
    for (const { projectId, data } of store.list(kind)) if (projectId && data.setId === setId) found.add(projectId);
  }
  return live(store, found);
}

const live = (store: Store, ids: ReadonlySet<string>) => store.list("project").flatMap(({ id }) => (ids.has(id) ? [id] : []));
