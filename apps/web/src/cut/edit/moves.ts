import { clipFrames } from "../../film";
import { type DataOf, newId, type Section } from "../../protocol";
import { pieceOf } from "../../store";
import { linesOf } from "./lines";
import { TAKES } from "./freeze";
import { type Edit, isInStep, putTogether, type Shot, shotAt, shotsOf, type SoundPiece } from "./shots";

/*
 * Everything a hand can do to the strip. Each takes a cut and returns a new one, and none of it knows
 * about the screen. Lengths are frames.
 */

type AssetData = DataOf<"asset">;
export type AssetOf = (id: string) => AssetData | undefined;
export type Side = "head" | "tail";

/** A quarter of a second. Shorter than that and nobody sees it. */
export const SHORTEST = 6;

/** How far an edge may go: the most it can lose, and the most it can gain, as a negative number. */
export function trimRange({ sections }: Edit, id: string, side: Side, fps: number, assetOf: AssetOf): [gain: number, loss: number] {
  const section = sections.find((each) => each.id === id);
  if (!section) return [0, 0];
  const loss = Math.max(0, section.frames - Math.min(SHORTEST, section.frames));
  if (section.type !== "clip" || section.hold) return [Number.NEGATIVE_INFINITY, loss];
  if (side === "head") return [-section.in, loss];
  const asset = assetOf(section.assetId);
  const available = asset && clipFrames(asset, fps);
  // One that already holds its last frame may keep doing that, but a drag doesn't make it longer.
  return [available === undefined ? Number.NEGATIVE_INFINITY : Math.min(0, section.in + section.frames - available), loss];
}

/** Trims one end until the shot is this long. It ends where his hand was, whatever the shot was before. */
export function trimToLength(edit: Edit, id: string, side: Side, frames: number): Edit {
  const section = edit.sections.find((each) => each.id === id);
  return section ? trim(edit, id, side, section.frames - frames) : edit;
}

/** Takes frames off one end, or gives them back with a negative number. */
export function trim(edit: Edit, id: string, side: Side, frames: number): Edit {
  return putTogether(
    edit,
    shotsOf(edit).map((shot): Shot => {
      if (shot.section.id !== id) return shot;
      const { section } = shot;
      const shorter = { ...section, frames: section.frames - frames };
      if (side === "tail") return { ...shot, section: shorter };
      return { ...shot, head: frames, section: runsFrom(shorter, frames) };
    }),
  );
}

/** How far the cut in front of a shot may move, back and on, so that neither side gets too short or runs out of file. */
export function rollRange(edit: Edit, id: string, fps: number, assetOf: AssetOf): [earliest: number, latest: number] {
  const before = edit.sections[edit.sections.findIndex((section) => section.id === id) - 1];
  if (!before) return [0, 0];
  const [moreBefore, lessBefore] = trimRange(edit, before.id, "tail", fps, assetOf);
  const [moreAfter, lessAfter] = trimRange(edit, id, "head", fps, assetOf);
  return [Math.max(-lessBefore, moreAfter), Math.min(-moreBefore, lessAfter)];
}

/**
 * Moves the cut in front of a shot: one side gets the frames that the other one loses. The film stays as long as it is and everything that
 * is heard stays where it is, so a line, a take's own sound and the music go on as they were.
 */
export function roll(edit: Edit, id: string, frames: number): Edit {
  const index = edit.sections.findIndex((section) => section.id === id);
  if (index < 1 || frames === 0) return edit;
  const whole = (section: Section): Section => (section.type === "still" ? partOf(section) : section);
  const sections = edit.sections.map((section, at) => {
    if (at === index - 1) return { ...whole(section), frames: section.frames + frames };
    return at === index ? runsFrom({ ...whole(section), frames: section.frames - frames }, frames) : section;
  });
  return { ...edit, sections };
}

/** Makes the shot on this frame begin or end here. */
export function trimTo(edit: Edit, frame: number, side: Side): Edit {
  const shot = shotAt(edit, frame);
  if (!shot) return edit;
  const off = side === "head" ? frame - shot.was.at : shot.was.at + shot.was.frames - frame - 1;
  return off > 0 && shot.was.frames - off >= SHORTEST ? trim(edit, shot.section.id, side, off) : edit;
}

/** Changes the silence before a line, by holding what is on screen for longer or shorter. */
export function setPause(edit: Edit, lineId: string, gap: number): Edit {
  const line = linesOf(edit).find(({ id }) => id === lineId);
  const shots = shotsOf(edit);
  const held = line && shotAt(edit, Math.max(0, line.at - 1));
  if (!line || !held) return edit;
  const spare = held.was.frames - Math.min(SHORTEST, held.was.frames);
  const more = Math.max(gap - line.gap, -Math.min(line.gap, spare));
  if (more === 0) return edit;
  const inside = line.at - held.was.at;
  const { was, section } = held;
  const speaks = edit.mix.tracks.some(({ clips }) => clips.some((clip) => clip.at === line.at && clip.assetId === line.assetId && isInStep(clip, section, was.at)));
  // His mouth moves in this picture, so the sound can't slide away from it. The picture starts earlier instead.
  if (speaks) return inside === 0 && section.type === "clip" ? trim(edit, section.id, "head", -Math.min(more, section.in)) : edit;
  // The shot is taken apart where the line starts, so that only what comes after moves.
  const before: Shot = { section: { ...section, frames: inside + more }, was: { ...was, frames: inside }, head: 0 };
  const rest: Shot = { section: { ...section, frames: was.frames - inside }, was: { at: was.at + inside, frames: was.frames - inside, section: later(section, inside) }, head: 0 };
  const parts = inside === 0 ? [{ ...held, head: -more, section: { ...section, frames: was.frames + more } }] : inside >= was.frames ? [before] : [before, rest];
  const moved = putTogether(edit, shots.flatMap((shot) => (shot.section.id === section.id ? parts : [shot])));
  const sections = edit.sections.map((each) => (each.id === section.id ? { ...each, frames: each.frames + more } : each));
  return { ...moved, sections };
}

/** The same section from a frame inside it. */
function later(section: Section, frames: number): Section {
  return runsFrom({ ...section, frames: section.frames - frames }, frames);
}

type Still = Extract<Section, { type: "still" }>;

/** A clip plays from further on, and so does a part of a move. Anything else looks the same from anywhere. */
function runsFrom(section: Section, frames: number): Section {
  if (section.type === "clip" && !section.hold) return { ...section, in: section.in + frames };
  const move = section.type === "still" ? section.move : undefined;
  if (move?.offset === undefined || move.frames === undefined) return section;
  return { ...section, move: { ...move, offset: Math.min(move.frames, Math.max(0, move.offset + frames)) } } as Section;
}

/** Some of a shot, from a frame inside it. It looks the same there as it does in the whole one. */
export function sectionPart(section: Section, from: number, frames: number): Section {
  if (from === 0 && frames === section.frames) return section;
  return { ...later(section.type === "still" ? partOf(section) : section, from), frames };
}

/** Two shots where there was one. Nothing looks or sounds different until one of them changes. */
export function split(edit: Edit, frame: number): Edit {
  const shot = shotAt(edit, frame);
  const inside = shot ? frame - shot.was.at : 0;
  if (!shot || inside < 1 || inside >= shot.was.frames) return edit;
  const section = shot.section.type === "still" ? partOf(shot.section) : shot.section;
  const [first, second] = [{ ...section, frames: inside }, later(section, inside)];
  const sections = edit.sections.flatMap((each) => (each.id === section.id ? [first, { ...second, id: pieceOf(section.id, inside) }] : [each]));
  return { ...edit, sections };
}

/** The move over a still, with where in it the still starts. It keeps its pace when the still is cut up. */
function partOf(section: Still): Still {
  const { move, frames } = section;
  return move ? { ...section, move: { ...move, offset: move.offset ?? 0, frames: move.frames ?? frames } } : section;
}

/** Takes a shot out and closes the gap. */
export function remove(edit: Edit, id: string): Edit {
  if (edit.sections.length < 2) return edit;
  return putTogether(edit, shotsOf(edit).filter(({ section }) => section.id !== id));
}

/** Puts a shot in another place. `to` is its new position among all of them. */
export function move(edit: Edit, id: string, to: number): Edit {
  const shots = shotsOf(edit);
  const from = shots.findIndex(({ section }) => section.id === id);
  const target = Math.min(shots.length - 1, Math.max(0, to));
  if (from < 0 || from === target) return edit;
  const [shot] = shots.splice(from, 1);
  if (shot) shots.splice(target, 0, shot);
  return putTogether(edit, shots);
}

/** Puts a shot right behind another one, or first. It follows its neighbor, wherever that has gone meanwhile. */
export function moveBehind(edit: Edit, id: string, neighbor: string | undefined, place: number): Edit {
  if (neighbor === undefined) return move(edit, id, 0);
  const from = edit.sections.findIndex((section) => section.id === id);
  const at = edit.sections.findIndex((section) => section.id === neighbor);
  if (at < 0) return move(edit, id, place);
  return move(edit, id, at < from ? at + 1 : at);
}

/** Puts something new between two shots. It joins the scene before it. */
export function insert(edit: Edit, index: number, section: Section): Edit {
  const shots: Shot[] = shotsOf(edit);
  const sceneId = section.sceneId ?? edit.sections[Math.max(0, index - 1)]?.sceneId;
  shots.splice(index, 0, { section: { ...section, ...(sceneId && { sceneId }) }, head: 0 });
  return putTogether(edit, shots);
}

/** Puts a file in as a shot, with its own sound under it. */
export function insertFile(edit: Edit, index: number, section: Section, asset: AssetData): Edit {
  const next = insert(edit, index, section);
  if (section.type !== "clip" || asset.media !== "video" || asset.silentOnly) return next;
  const { assetId, frames } = section;
  const at = shotsOf(next).find((each) => each.section.id === section.id)?.was.at ?? 0;
  const piece = { assetId, at, in: section.in, frames, gainDb: 0, fadeIn: 0, fadeOut: 0 };
  const { tracks } = next.mix;
  const wanted = tracks.find(({ role }) => role === "dialogue");
  const withPiece = wanted
    ? tracks.map((track) => (track === wanted ? { ...track, clips: [...track.clips, piece].sort((a, b) => a.at - b.at) } : track))
    : [...tracks, { ...TAKES, clips: [piece] }];
  return { ...next, mix: { ...next.mix, tracks: withPiece } };
}

/** A file as a shot of its own. */
export function sectionFor(assetId: string, asset: AssetData, fps: number): Section | null {
  const id = newId();
  if (asset.media === "image") return { id, type: "still", assetId, frames: Math.round(2 * fps) };
  if (asset.media !== "video") return null;
  const frames = clipFrames(asset, fps) ?? Math.round(2 * fps);
  return { id, type: "clip", assetId, in: 0, frames: Math.max(1, frames), fit: "cover", muted: true };
}

/** Shows another file in the same place for the same time, and brings its sound if the old one had some. */
export function swap(edit: Edit, id: string, assetId: string, asset: AssetData, fps: number): Edit {
  const shot = shotsOf(edit).find(({ section }) => section.id === id);
  if (!shot || asset.media === "document") return edit;
  const { section, was } = shot;
  const fresh = sectionFor(assetId, asset, fps);
  if (!fresh) return edit;
  const available = clipFrames(asset, fps) ?? 0;
  const start = section.type === "clip" && fresh.type === "clip" && section.in + section.frames <= available ? section.in : 0;
  const focus = section.type === "card" ? undefined : section.focus;
  const kept = { id, frames: section.frames, ...(section.sceneId && { sceneId: section.sceneId }), ...(focus && { focus }) };
  const next: Section = fresh.type === "clip" ? { ...fresh, ...kept, in: start } : { ...fresh, ...kept };
  const hasSound = asset.media === "video" && !asset.silentOnly;
  const tracks = edit.mix.tracks.map((track) => ({
    ...track,
    clips: track.clips.flatMap((clip) => {
      const [end, last] = [was.at + was.frames, clip.at + clip.frames];
      if (clip.at >= end || last <= was.at || !isInStep(clip, section, was.at)) return [clip];
      // Two shots cut from one take share one piece of sound. Only the part under this shot is another take's.
      const from = Math.max(clip.at, was.at);
      const to = Math.min(last, end);
      return [
        ...(from > clip.at ? [{ ...clip, frames: from - clip.at, fadeOut: 0 }] : []),
        ...(hasSound ? [{ ...clip, assetId, at: from, in: start + from - was.at, frames: to - from, fadeIn: from > clip.at ? 0 : clip.fadeIn, fadeOut: to < last ? 0 : clip.fadeOut }] : []),
        ...(to < last ? [{ ...clip, at: to, in: clip.in + to - clip.at, frames: last - to, fadeIn: 0 }] : []),
      ];
    }),
  }));
  return { ...edit, sections: edit.sections.map((each) => (each.id === id ? next : each)), mix: { ...edit.mix, tracks } };
}

/**
 * Shows another version of the very same clip or picture: as long, and with the same sound. So everything he did to it stays, how it is
 * cut, framed, held, moved and heard. Nothing changes when the new one is of another kind.
 */
export function replaceFile(edit: Edit, id: string, assetId: string, asset: Pick<AssetData, "media" | "silentOnly">): Edit {
  const shot = shotsOf(edit).find(({ section }) => section.id === id);
  if (!shot || asset.media !== { clip: "video", still: "image", card: undefined }[shot.section.type]) return edit;
  const { section, was } = shot;
  const [start, end] = [was.at, was.at + was.frames];
  // Its own sound goes along, or it wouldn't move with the picture any more. A version without a sound leaves the one that plays.
  const isOwn = (clip: SoundPiece): boolean => !asset.silentOnly && clip.at < end && clip.at + clip.frames > start && isInStep(clip, section, start);
  const tracks = edit.mix.tracks.map((track) => ({
    ...track,
    clips: track.clips.flatMap((clip) => {
      if (!isOwn(clip)) return [clip];
      // Two shots cut from one take share one piece of sound. Only the part under this shot is of the new one,
      // unless a fade crosses the split boundary — effects keep identical audio, so leaving it unsplit preserves the mix.
      const [from, to, last] = [Math.max(clip.at, start), Math.min(clip.at + clip.frames, end), clip.at + clip.frames];
      if ((from > clip.at && clip.fadeIn > from - clip.at) || (to < last && clip.fadeOut > last - to)) return [clip];
      return [
        ...(from > clip.at ? [{ ...clip, frames: from - clip.at, fadeOut: 0 }] : []),
        { ...clip, assetId, at: from, in: clip.in + from - clip.at, frames: to - from, fadeIn: from > clip.at ? 0 : clip.fadeIn, fadeOut: to < last ? 0 : clip.fadeOut },
        ...(to < last ? [{ ...clip, at: to, in: clip.in + to - clip.at, frames: last - to, fadeIn: 0 }] : []),
      ];
    }),
  }));
  const sections = edit.sections.map((each) => (each.id === id && each.type !== "card" ? { ...each, assetId } : each));
  return { ...edit, sections, mix: { ...edit.mix, tracks } };
}

/** Changes the words in one slot of a card, and leaves its other lines to whoever writes there. */
export const setWords = (edit: Edit, id: string, slot: string, words: string): Edit =>
  restyle(edit, id, (section) => (section.type === "card" ? { ...section, text: { ...section.text, [slot]: words } } : section));

/** Changes one section and nothing about the time. */
export function restyle(edit: Edit, id: string, change: (section: Section) => Section): Edit {
  return { ...edit, sections: edit.sections.map((section) => (section.id === id ? change(section) : section)) };
}

