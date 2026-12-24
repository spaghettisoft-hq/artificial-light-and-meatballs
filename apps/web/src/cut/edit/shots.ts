import type { DataOf, EntityOf, Mix, Section } from "../../protocol";

export type Cut = EntityOf<"cut">;
/** What an edit changes. */
export type Edit = Omit<Pick<DataOf<"cut">, "sections" | "mix" | "signs" | "captions">, "sections"> & { sections: readonly Section[] };
export type Track = Mix["tracks"][number];
export type SoundPiece = Track["clips"][number];

/** Where a section was before an edit. */
type Home = { at: number; frames: number; section: Section };

/**
 * One shot on its way into a new order. `head` is how many frames it lost at its start, or gained
 * when it is negative. A shot with no `was` is new.
 */
export type Shot = { section: Section; was?: Home; head: number };

export function shotsOf({ sections }: Pick<Edit, "sections">): (Shot & { was: Home })[] {
  let at = 0;
  return sections.map((section) => {
    const was = { at, frames: section.frames, section };
    at += section.frames;
    return { section, was, head: 0 };
  });
}

/** The shot on a frame. Past the end, it is the last one. */
export function shotAt(edit: Pick<Edit, "sections">, frame: number) {
  const shots = shotsOf(edit);
  return shots.find(({ was }) => frame < was.at + was.frames) ?? shots.at(-1);
}

export const lengthOf = ({ sections }: Pick<Edit, "sections">): number => sections.reduce((sum, { frames }) => sum + frames, 0);

/**
 * Puts shots together in their new order and brings the sound along.
 *
 * - Dialogue and effects belong to the picture and are cut exactly where it is cut. A take's own sound
 *   is there, and an imported film has one recording of each, as long as the film.
 * - A voice was recorded apart from the picture, one line at a time. It moves as a whole with the shot
 *   it starts on, so a shorter picture never bites off a word. It goes only when its shot goes.
 * - Music stays where it starts. Without its shot it plays on under what comes next, and it remembers
 *   the scene it began in once that is out.
 * - A sign, a caption and a silence in the music go with the shot they start on. None outlasts the
 *   film, whose length is `end` when these shots are only a part of it.
 */
export function putTogether(edit: Edit, shots: readonly Shot[], end = lengthOf({ sections: shots.map(({ section }) => section) })): Edit {
  const { mix, signs, captions } = edit;
  let at = 0;
  const placed = shots.map((shot) => {
    const from = at;
    at += shot.section.frames;
    return { ...shot, at: from };
  });
  const tracks = mix.tracks.map((track): Track => {
    const isSliced = track.role === "effects" || track.role === "dialogue";
    const clips = placed.flatMap((shot) => track.clips.flatMap((clip) => (isSliced ? slice(clip, shot) : whole(clip, shot, { edit, track, placed }))));
    return { ...track, clips: join(clips.sort((a, b) => a.at - b.at)) };
  });
  const { stops, ...rest } = mix;
  const kept = stops && carried(stops, placed, end);
  return {
    sections: shots.map(({ section }) => section),
    mix: { ...rest, tracks, ...(kept?.length && { stops: kept }) },
    ...(signs && { signs: carried(signs, placed, end) }),
    ...(captions && { captions: carried(captions, placed, end) }),
  };
}

/** Moves things that lie on the film along with the shot they start on. They go when it goes. */
function carried<T extends { at: number; frames: number }>(things: readonly T[], placed: readonly Placed[], end: number): T[] {
  return things
    .flatMap((thing) => {
      const shot = placed.find(({ was }) => was && thing.at >= was.at && thing.at < was.at + was.frames);
      if (!shot?.was) return [];
      const at = shot.at + inside(thing.at, shot.was, shot);
      return [{ ...thing, at, frames: Math.min(thing.frames, end - at) }];
    })
    .sort((a, b) => a.at - b.at);
}

/** How far into its shot something is, once the shot has lost some of its frames. */
const inside = (at: number, was: Home, { head, section }: Shot): number => Math.min(Math.max(0, at - was.at - head), section.frames - 1);

type Placed = Shot & { at: number };

/** The picture's own sound: the same file, on the same frame. */
export function isInStep(clip: SoundPiece, section: Section | undefined, at = 0): boolean {
  return section?.type === "clip" && section.assetId === clip.assetId && clip.in - clip.at === section.in - at;
}

function slice(clip: SoundPiece, { was, head, at, section }: Placed): SoundPiece[] {
  if (!was) return [];
  const isOwn = isInStep(clip, was.section, was.at);
  const start = was.at + head;
  const end = start + section.frames;
  let from = Math.max(clip.at, start, was.at);
  let to = Math.min(clip.at + clip.frames, end, was.at + was.frames);
  if (to <= from) return [];
  // A longer picture brings more of its own sound.
  if (isOwn && start < was.at && clip.at <= was.at) from = Math.max(start, clip.at - clip.in);
  if (isOwn && end > was.at + was.frames && clip.at + clip.frames >= was.at + was.frames) to = end;
  return [
    {
      ...clip,
      at: at + from - start,
      in: clip.in + from - clip.at,
      frames: to - from,
      fadeIn: from > clip.at ? 0 : clip.fadeIn,
      fadeOut: to < clip.at + clip.frames ? 0 : clip.fadeOut,
    },
  ];
}

/** What a sound was in, and where its shots go. */
type Around = { edit: Edit; track: Track; placed: readonly Placed[] };

function whole(clip: SoundPiece, shot: Placed, around: Around): SoundPiece[] {
  const { was, at } = shot;
  if (!was || clip.at < was.at || clip.at >= was.at + was.frames) return around.track.role === "music" ? orphan(clip, shot, around) : [];
  return [{ ...clip, at: at + inside(clip.at, was, shot) }];
}

/** Music whose shot was taken out begins with whatever is there now. */
function orphan(clip: SoundPiece, shot: Placed, { edit, placed }: Around): SoundPiece[] {
  const isHeld = placed.some(({ was }) => was && clip.at >= was.at && clip.at < was.at + was.frames);
  if (isHeld) return [];
  const next = placed.find(({ was }) => was && was.at > clip.at) ?? placed.at(-1);
  if (next !== shot) return [];
  const { sceneId: known, ...rest } = clip;
  const sceneId = isAway(clip, edit) ? known : shotAt(edit, clip.at)?.section.sceneId;
  const isOut = sceneId !== undefined && !placed.some(({ section }) => section.sceneId === sceneId);
  return [{ ...rest, at: shot.at, ...(isOut && { sceneId }) }];
}

/** Music that plays on without the scene it began in. */
export const isAway = ({ sceneId }: SoundPiece, { sections }: Pick<Edit, "sections">): boolean => sceneId !== undefined && !sections.some((section) => section.sceneId === sceneId);

/** Pieces of one recording that touch are one piece, so there is no seam to hear. */
function join(clips: readonly SoundPiece[]): SoundPiece[] {
  const joined: SoundPiece[] = [];
  for (const clip of clips) {
    const before = joined.findLast(
      (each) => each.assetId === clip.assetId && each.gainDb === clip.gainDb && each.sceneId === clip.sceneId && each.at + each.frames === clip.at && each.in + each.frames === clip.in,
    );
    if (before) {
      before.frames += clip.frames;
      before.fadeOut = clip.fadeOut;
    } else joined.push({ ...clip });
  }
  return joined;
}
