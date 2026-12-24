import type { Film, Segment } from "../film";

/** The same film over and over until it is this long, so a short one beside a long one starts again and never runs out. */
export function repeated(film: Film, frames: number): Film {
  if (film.frames < 1 || film.frames >= frames) return film;
  const laps = Array.from({ length: Math.ceil(frames / film.frames) }, (_, lap) => lap * film.frames);
  const again = <T extends { at: number; frames: number }>(parts: readonly T[], from: number): T[] =>
    parts.map((part) => ({ ...part, at: part.at + from, frames: Math.min(part.frames, frames - part.at - from) })).filter((part) => part.frames > 0);
  const segments = laps.flatMap((from, lap): Segment[] => again(film.segments, from).map((part) => ({ ...part, id: `${part.id}/${lap}` })));
  // A sign keeps its name, so it stays up where one lap meets the next.
  return { ...film, frames, segments, overlays: laps.flatMap((from) => again(film.overlays, from)) };
}
