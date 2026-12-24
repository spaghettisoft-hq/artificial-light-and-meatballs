import type { Section } from "../../protocol";
import { linesOf } from "../edit/lines";
import { insert } from "../edit/moves";
import { type Edit, isAway, lengthOf, putTogether, shotAt, shotsOf, type SoundPiece, type Track } from "../edit/shots";

/** One scene in a cut, or a shot that belongs to none. */
export type Block = { id: string; frames: number; spoken: number };

export const blockOf = (section: Section): string => section.sceneId ?? section.id;

/** The scenes of a cut in the order they first appear. */
export function blocksOf(edit: Edit): Block[] {
  const blocks = new Map<string, Block>();
  for (const { section } of shotsOf(edit)) {
    const id = blockOf(section);
    const known = blocks.get(id) ?? { id, frames: 0, spoken: 0 };
    known.frames += section.frames;
    blocks.set(id, known);
  }
  const shots = shotsOf(edit);
  for (const line of linesOf(edit)) {
    const shot = shots.find(({ was }) => line.at >= was.at && line.at < was.at + was.frames);
    const block = shot && blocks.get(blockOf(shot.section));
    if (block) block.spoken += line.frames;
  }
  return [...blocks.values()];
}

/** Only these scenes, with everything that belongs to them. */
export const only = (edit: Edit, wanted: ReadonlySet<string>): Edit => putTogether(edit, shotsOf(edit).filter(({ section }) => wanted.has(blockOf(section))));

const isIn = (id: string) => ({ section }: { section: Section }) => blockOf(section) === id;

/** A cut with only some of its music. */
const withMusic = (edit: Edit, isWanted: (clip: SoundPiece) => boolean): Edit => ({
  ...edit,
  mix: { ...edit.mix, tracks: edit.mix.tracks.map((track) => (track.role === "music" ? { ...track, clips: track.clips.filter(isWanted) } : track)) },
});

/** Tells which music starts in a scene. Some of it may belong to one that is out. */
function startsIn(edit: Edit, id: string): (clip: SoundPiece) => boolean {
  const shots = shotsOf(edit).filter(isIn(id));
  return ({ at }) => shots.some(({ was }) => at >= was.at && at < was.at + was.frames);
}

/** A scene as a part of its film, with the music that is wanted. What runs into the next scene keeps its length. */
const partOf = (edit: Edit, id: string, isWanted: (clip: SoundPiece) => boolean): Edit => putTogether(withMusic(edit, isWanted), shotsOf(edit).filter(isIn(id)), Number.POSITIVE_INFINITY);

/** One scene by itself. Music that only runs on under it belongs to the film, or to a scene that is out. */
export function sceneOf(edit: Edit, id: string): Edit {
  const starts = startsIn(edit, id);
  return partOf(edit, id, (clip) => starts(clip) && !isAway(clip, edit));
}

/** For another shape. An imported film is fitted whole into its own, and would only get bars in this one. */
export const filling = (edit: Edit): Edit => ({ ...edit, sections: edit.sections.map((section) => (section.type === "clip" && section.fit === "contain" ? { ...section, fit: "cover" } : section)) });

/** Everything but this scene. */
export const without = (edit: Edit, id: string): Edit => putTogether(edit, shotsOf(edit).filter(({ section }) => blockOf(section) !== id));

/** Brings a scene back from the parent, to where it stands there. */
export function bringBack(edit: Edit, parent: Edit, id: string): Edit {
  const found = edit.sections.findIndex(isAfter(parent, id));
  const index = found < 0 ? edit.sections.length : found;
  return inPlace(graft(withoutMusicOf(edit, parent, id), sceneOf(parent, id), index), parent);
}

/** Tells which shots come after a scene in the parent. */
function isAfter(parent: Edit, id: string): (section: Section) => boolean {
  const order = blocksOf(parent).map((block) => block.id);
  const after = new Set(order.slice(order.indexOf(id) + 1));
  return (section) => after.has(blockOf(section));
}

/** The frame where the first of these shots starts, or else the last shot there is. */
function startOf(edit: Edit, isWanted: (section: Section) => boolean): number {
  const shots = shotsOf(edit);
  return (shots.find(({ section }) => isWanted(section)) ?? shots.at(-1))?.was.at ?? 0;
}

/** Music whose scene is out begins with what comes after that scene in the parent. */
function inPlace(edit: Edit, parent: Edit): Edit {
  const known = new Set(blocksOf(parent).map(({ id }) => id));
  const placed = (clip: SoundPiece): SoundPiece => {
    if (!clip.sceneId || !known.has(clip.sceneId) || !isAway(clip, edit)) return clip;
    const at = startOf(edit, isAfter(parent, clip.sceneId));
    // Under the right shot it may begin a little later, when that shot got longer at its start.
    return shotAt(edit, clip.at)?.was.at === at ? clip : { ...clip, at };
  };
  const tracks = edit.mix.tracks.map((track) => ({ ...track, clips: inOrder(track.clips.map(placed)) }));
  return { ...edit, mix: { ...edit.mix, tracks } };
}

/** Takes out the music of a scene that is out itself. */
function withoutMusicOf(edit: Edit, parent: Edit, id: string): Edit {
  const isMarked = (clip: SoundPiece) => clip.sceneId === id;
  if (edit.mix.tracks.some(({ clips }) => clips.some(isMarked))) return withMusic(edit, (clip) => !isMarked(clip));
  const strays = straysOf(edit, parent, id);
  return withMusic(edit, (clip) => !strays.has(clip));
}

/**
 * Music that doesn't say which scene it began in, because it is from before ALM wrote that down or its shot
 * has none. It is the one more than the parent has elsewhere, near where the scene would be.
 */
function straysOf(edit: Edit, parent: Edit, id: string): Set<SoundPiece> {
  const from = startOf(edit, isAfter(parent, id));
  const part = sceneOf(parent, id);
  const clipsOf = ({ mix }: Edit, trackId: string) => mix.tracks.find((track) => track.id === trackId && track.role === "music")?.clips ?? [];
  const strays = new Set<SoundPiece>();
  for (const track of edit.mix.tracks) {
    for (const assetId of new Set(clipsOf(part, track.id).map((clip) => clip.assetId))) {
      const uses = (clips: readonly SoundPiece[]) => clips.filter((clip) => clip.assetId === assetId);
      const all = uses(track.clips);
      const unknown = all.filter((clip) => clip.sceneId === undefined);
      const elsewhere = uses(clipsOf(parent, track.id)).length - uses(clipsOf(part, track.id)).length - (all.length - unknown.length);
      const near = unknown.toSorted((a, b) => Math.abs(a.at - from) - Math.abs(b.at - from));
      for (const clip of near.slice(0, Math.max(0, near.length - Math.max(0, elsewhere)))) strays.add(clip);
    }
  }
  return strays;
}

const pieceOf = ({ assetId, in: start, frames }: SoundPiece): string => `${assetId}/${start}/${frames}`;

/** Tells the music of a cut from before ALM wrote it down which scene it began in. `parent` is the film as it was then. */
export function remembering(edit: Edit, parent: Edit): Edit {
  const here = new Set(blocksOf(edit).map(({ id }) => id));
  const out = new Set(parent.sections.flatMap(({ sceneId }) => (sceneId && !here.has(sceneId) ? [sceneId] : [])));
  return [...out].reduce((next, sceneId) => {
    if (next.mix.tracks.some(({ clips }) => clips.some((clip) => clip.sceneId === sceneId))) return next;
    // Only the very same piece. Anything else may be the version's own.
    const known = new Set(sceneOf(parent, sceneId).mix.tracks.flatMap(({ clips }) => clips.map(pieceOf)));
    const strays = new Set([...straysOf(next, parent, sceneId)].filter((clip) => known.has(pieceOf(clip))));
    const tracks = next.mix.tracks.map((track) => ({ ...track, clips: track.clips.map((clip) => (strays.has(clip) ? { ...clip, sceneId } : clip)) }));
    return strays.size > 0 ? { ...next, mix: { ...next.mix, tracks } } : next;
  }, edit);
}

/** The music that a cut plays on, or would play on, without this scene. */
const musicWithout = (edit: Edit, id: string): Track[] => withMusic(without(edit, id), (clip) => clip.sceneId === id).mix.tracks.filter(({ role, clips }) => role === "music" && clips.length > 0);

/** The same as text, to see whether it is other music. Where it begins is up to each version. */
export const musicOf = (edit: Edit, id: string): string => JSON.stringify(musicWithout(edit, id).map((track) => [track.id, track.clips]), (key, value: unknown) => (key === "at" ? undefined : value));

/** Gives a scene that is out here the music it has in the parent, under the same shot as there or else under what follows. */
export function renewMusic(edit: Edit, parent: Edit, id: string): Edit {
  const rest = without(parent, id);
  const under = ({ at }: SoundPiece): number => {
    const home = shotAt(rest, at);
    if (!home) return 0;
    const { section: there, was } = home;
    const here = shotsOf(edit).find(({ section }) => section.id === there.id);
    if (here) return here.was.at + Math.min(at - was.at, here.was.frames - 1);
    const after = isAfter(rest, blockOf(there));
    return startOf(edit, (section) => blockOf(section) === blockOf(there) || after(section));
  };
  const tracks = musicWithout(parent, id).map((track) => ({ ...track, clips: track.clips.map((clip) => ({ ...clip, at: under(clip) })) }));
  const own = withoutMusicOf(edit, parent, id);
  return { ...own, mix: { ...own.mix, tracks: layOver(own.mix.tracks, tracks) } };
}

/** Puts the scenes in the order of the parent. What only this cut has stays behind what it follows. */
export function reorder(edit: Edit, parent: Edit): Edit {
  const order = blocksOf(parent).map(({ id }) => id);
  let place = -1;
  const ranked = shotsOf(edit).map((shot) => {
    const known = order.indexOf(blockOf(shot.section));
    if (known >= 0) place = known;
    return { shot, place };
  });
  return inPlace(putTogether(edit, ranked.sort((a, b) => a.place - b.place).map(({ shot }) => shot)), parent);
}

/** Takes the parent's newer version of a scene. How each shot is framed here stays. */
export function renew(edit: Edit, parent: Edit, id: string): Edit {
  const index = edit.sections.findIndex((section) => blockOf(section) === id);
  if (index < 0) return edit;
  const framed = new Map(edit.sections.flatMap((section) => (section.type !== "card" && section.focus ? [[section.id, section.focus]] : [])));
  const part = sceneOf(parent, id);
  const sections = part.sections.map((section) => (section.type !== "card" && framed.has(section.id) ? { ...section, focus: framed.get(section.id) } : section));
  // Its music goes with it. What the parent has now takes its place, even if that is nothing. Music that began in a scene that is out stays.
  const starts = startsIn(edit, id);
  const last = Math.max(0, lengthOf(part) - 1);
  const others = partOf(edit, id, (clip) => starts(clip) && isAway(clip, edit)).mix.tracks.filter(({ role }) => role === "music");
  const tracks = layOver(part.mix.tracks, others.map((track) => ({ ...track, clips: track.clips.map((clip) => ({ ...clip, at: Math.min(clip.at, last) })) })));
  const rest = putTogether(withMusic(edit, (clip) => !starts(clip)), shotsOf(edit).filter((shot) => !isIn(id)(shot)), Number.POSITIVE_INFINITY);
  return graft(rest, { ...part, sections, mix: { ...part.mix, tracks } }, index);
}

const inOrder = <T extends { at: number }>(things: readonly T[]): T[] => things.toSorted((a, b) => a.at - b.at);

/** Adds sounds to the tracks they are on, and the tracks that aren't there yet. */
function layOver(tracks: readonly Track[], added: readonly Track[]): Track[] {
  const known = new Set(tracks.map(({ id }) => id));
  return [...tracks.map((track) => ({ ...track, clips: inOrder([...track.clips, ...(added.find(({ id }) => id === track.id)?.clips ?? [])]) })), ...added.filter(({ id }) => !known.has(id))];
}

/** Puts a piece of one cut into another, sound and words too. */
export function graft(edit: Edit, part: Edit, index: number): Edit {
  if (part.sections.length === 0) return edit;
  const holder = { id: "graft", type: "card", template: "title", text: {}, frames: lengthOf(part) } as const;
  const open = insert(edit, index, holder);
  const from = lengthOf({ sections: open.sections.slice(0, index) });
  const end = lengthOf(open);
  const moved = <T extends { at: number }>(things: readonly T[] = []): T[] => things.map((thing) => ({ ...thing, at: thing.at + from }));
  const merged = <T extends { at: number; frames: number }>(own: readonly T[] = [], added?: readonly T[]): T[] =>
    inOrder([...own, ...moved(added)]).map((thing) => ({ ...thing, frames: Math.min(thing.frames, end - thing.at) }));
  const tracks = layOver(open.mix.tracks, part.mix.tracks.map((track) => ({ ...track, clips: moved(track.clips) })));
  const stops = merged(open.mix.stops, part.mix.stops);
  const signs = merged(open.signs, part.signs);
  const captions = merged(open.captions, part.captions);
  return {
    ...open,
    sections: open.sections.flatMap((section) => (section.id === holder.id ? part.sections : [section])),
    mix: { ...open.mix, tracks, ...(stops.length > 0 && { stops }) },
    ...(signs.length > 0 && { signs }),
    ...(captions.length > 0 && { captions }),
  };
}
