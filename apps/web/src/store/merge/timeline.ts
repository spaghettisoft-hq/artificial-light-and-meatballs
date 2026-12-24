import { type DataOf, type Mix, newId, type Section } from "../../protocol";

/*
 * Sounds, signs and captions say where they are in frames from the start of the film, so a trim moves
 * all that follow. Two people's trims can only be merged when each thing says instead which shot it is
 * in and which frame of that shot's picture it is on. That stays the same however the film is cut.
 */

export type Timeline = Omit<Pick<DataOf<"cut">, "sections" | "mix" | "signs" | "captions">, "sections"> & { sections: readonly Section[] };
export type Track = Mix["tracks"][number];
export type Clip = Track["clips"][number];
export type Span = { at: number; frames: number };
/** A frame of a shot as it was before anybody split it, and the piece it was on. */
export type Spot = { shot: string; frame: number; piece: string };

/** `shot` is the one it is a piece of, and `zero` is where frame 0 of that one's picture would be. */
type Piece = { id: string; shot: string; at: number; end: number; zero: number };
export type Layout = { pieces: readonly Piece[]; end: number };

const OF = "~";

/** An id for what is split off a shot at a frame. It says so, and the two are still known as one after they are moved. */
export const pieceOf = (id: string, frame: number): string => `${id}${OF}${frame}-${newId().slice(-8)}`;

/** How far into its shot a piece was split off. */
const splitAt = (id: string, shot: string): number =>
  id
    .slice(shot.length)
    .split(OF)
    .reduce((sum, part) => sum + (Number.parseInt(part, 10) || 0), 0);

/** The shot of `was` that this is a piece of. One that was added is its own. */
export function shotOf(id: string, was: ReadonlySet<string>): string {
  for (let name = id; ; name = name.slice(0, name.lastIndexOf(OF))) {
    if (was.has(name)) return name;
    if (!name.includes(OF)) return id;
  }
}

/** A cut with no sections plays its render, and is one shot without an end. */
const ALL: Layout = { pieces: [{ id: "", shot: "", at: 0, end: Number.POSITIVE_INFINITY, zero: 0 }], end: Number.POSITIVE_INFINITY };

export function layoutOf(sections: readonly Section[], was: ReadonlySet<string>): Layout {
  if (sections.length === 0) return ALL;
  let at = 0;
  const pieces = sections.map((section): Piece => {
    const { id, frames } = section;
    const shot = shotOf(id, was);
    // A clip says where in its file it starts. Anything else starts where it was split off.
    const piece = { id, shot, at, end: at + frames, zero: at - (section.type === "clip" && !section.hold ? section.in : splitAt(id, shot)) };
    at = piece.end;
    return piece;
  });
  return { pieces, end: at };
}

export function spotOf({ pieces }: Layout, at: number): Spot {
  const piece = pieces.findLast((each) => each.at <= at) ?? pieces[0];
  return { shot: piece?.shot ?? "", frame: at - (piece?.zero ?? 0), piece: piece?.id ?? "" };
}

/** The piece that shows this very frame. */
function showing({ pieces }: Layout, { shot, frame, piece: wanted }: Spot): Piece | undefined {
  const hits = pieces.filter((each) => each.shot === shot && each.zero + frame >= each.at && each.zero + frame < each.end);
  return hits.find(({ id }) => id === wanted) ?? hits[0];
}

export const plays = (layout: Layout, spot: Spot): boolean => showing(layout, spot) !== undefined;

/** Where a spot is in the film. When its frame was trimmed off, as near as its shot goes. Nothing when the shot is gone. */
export function placeOf(layout: Layout, spot: Spot): number | undefined {
  const hit = showing(layout, spot);
  if (hit) return hit.zero + spot.frame;
  const left = layout.pieces.filter(({ shot }) => shot === spot.shot).sort((a, b) => a.at - a.zero - (b.at - b.zero));
  const near = left.findLast(({ at, zero }) => at - zero <= spot.frame) ?? left[0];
  return near && Math.min(Math.max(near.at, near.zero + spot.frame), near.end - 1);
}

/**
 * The part of a sound that lies under one piece. `slip` is how far it runs ahead of the picture. An open
 * end goes as far as the piece does, so the sound follows when somebody trims it.
 */
export type Slice = Omit<Clip, "at" | "in" | "frames"> & { id: string; piece: string; shot: string; slip: number; from: number | null; to: number | null };

/** Dialogue and effects belong to the picture and are cut where it is cut. */
export function sliced(layout: Layout, clips: readonly Clip[]): Slice[] {
  const seen = new Map<string, number>();
  return clips.flatMap(({ at, in: start, frames, fadeIn, fadeOut, ...clip }) => {
    const end = at + frames;
    return layout.pieces.flatMap((piece): Slice[] => {
      if (end <= piece.at || at >= piece.end) return [];
      const name = `${piece.id}/${clip.assetId}`;
      const count = seen.get(name) ?? 0;
      seen.set(name, count + 1);
      return [
        {
          ...clip,
          id: `${name}/${count}`,
          piece: piece.id,
          shot: piece.shot,
          slip: start - at + piece.zero,
          from: at <= piece.at ? null : at - piece.zero,
          to: end >= piece.end ? null : end - piece.zero,
          fadeIn: at < piece.at ? 0 : fadeIn,
          fadeOut: end > piece.end ? 0 : fadeOut,
        },
      ];
    });
  });
}

/** The same sound under whatever pieces its shot has in another layout. */
export function spread(slice: Slice, { pieces }: Layout, now: Layout): Slice[] {
  const home = pieces.find(({ id }) => id === slice.piece);
  if (!home) return [];
  const bounds = { from: slice.from ?? home.at - home.zero, to: slice.to ?? home.end - home.zero };
  return now.pieces.flatMap((piece) => (piece.shot !== slice.shot ? [] : [piece.id === slice.piece ? slice : { ...slice, ...bounds, piece: piece.id }]));
}

export function unsliced({ pieces }: Layout, slices: readonly Slice[]): Clip[] {
  const clips = slices.flatMap(({ id: _id, piece: home, shot: _shot, slip, from, to, ...clip }): Clip[] => {
    const piece = pieces.find((each) => each.id === home);
    if (!piece) return [];
    const at = Math.max(piece.at, from === null ? piece.at : piece.zero + from, piece.zero - slip);
    const end = Math.min(piece.end, to === null ? piece.end : piece.zero + to);
    return end > at ? [{ ...clip, at, in: at - piece.zero + slip, frames: end - at }] : [];
  });
  return joined(clips.sort((a, b) => a.at - b.at));
}

/** Pieces that go on where the one before ends are one piece. */
function joined(clips: readonly Clip[]): Clip[] {
  const all: Clip[] = [];
  for (const clip of clips) {
    const before = all.findLast(
      (each) =>
        each.assetId === clip.assetId && each.gainDb === clip.gainDb && each.at + each.frames === clip.at && each.in + each.frames === clip.in && each.fadeOut === 0 && clip.fadeIn === 0,
    );
    if (before) Object.assign(before, { frames: before.frames + clip.frames, fadeOut: clip.fadeOut });
    else all.push({ ...clip });
  }
  return all;
}
