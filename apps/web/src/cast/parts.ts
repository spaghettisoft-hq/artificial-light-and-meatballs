import { peopleOf, plainName, speaks } from "../film";
import { isInPicture } from "../production/prompt";
import type { EntityOf } from "../protocol";
import type { Reader } from "../store/reader";

type Beat = EntityOf<"beat">;

type People = EntityOf<"character">[];
const known = new WeakMap<Reader, Map<string | null, { from: readonly unknown[]; people: People }>>();

/** Everybody this film has. It is asked for every line, so the answer is kept until something it comes from changes. */
export function peopleHere(store: Reader, projectId: string | null): People {
  const [all, film] = [store.list("character"), store.get("project", projectId)];
  const soFar = { takes: store.list("take", projectId), beats: store.list("beat", projectId), shots: store.list("shot", projectId) };
  const from = [all, film, soFar.takes, soFar.beats, soFar.shots];
  const films = known.get(store) ?? new Map<string | null, { from: readonly unknown[]; people: People }>();
  known.set(store, films);
  const last = films.get(projectId);
  if (last && from.every((one, index) => one === last.from[index])) return last.people;
  const people = peopleOf(all, film, soFar);
  films.set(projectId, { from, people });
  return people;
}

/** Whoever says this line: the one it is linked to, or whom this film has by that name. */
export function speakerOf(store: Reader, beat: Beat): EntityOf<"character"> | undefined {
  const cast = beat.data.characterId ? store.list("character") : peopleHere(store, beat.projectId);
  return cast.filter((one) => speaks(beat, one)).sort((a, b) => (a.id < b.id ? -1 : 1))[0];
}

/** Whoever in the cast is in the picture in these beats. Of two with one name the oldest counts, as it does for voices. */
export function castIn(store: Reader, beats: readonly Beat[]): EntityOf<"character">[] {
  return [...new Set(beats.filter(isInPicture).flatMap((beat) => speakerOf(store, beat) ?? []))];
}

/** Whether nobody in the cast answers to this beat, also when somebody did and was deleted. */
export const isOpenPart = (store: Reader, beat: Beat): boolean => speakerOf(store, beat) === undefined;

/** Names in the picture that nobody in the cast answers to, those with the most lines first. */
export function uncastIn(store: Reader, beats: readonly Beat[]): string[] {
  const lines = new Map<string, { name: string; count: number }>();
  for (const beat of beats) {
    const name = beat.data.speaker?.trim() ?? "";
    if (!name || !isInPicture(beat) || !isOpenPart(store, beat)) continue;
    const known = lines.get(plainName(name));
    lines.set(plainName(name), { name: known?.name ?? name, count: (known?.count ?? 0) + 1 });
  }
  return [...lines.values()].sort((a, b) => b.count - a.count).map(({ name }) => name);
}
