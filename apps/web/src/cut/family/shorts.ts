import { type DataOf, newId } from "../../protocol";
import type { Store } from "../../store";
import { linesOf } from "../edit/lines";
import { sectionPart } from "../edit/moves";
import { type Cut, type Edit, lengthOf, shotsOf, type SoundPiece } from "../edit/shots";
import { nextNumber } from "../first-cut";
import { shaped } from "./child";
import { isShort, nextShortName, type Shape, sizeOf } from "./names";
import { blockOf, filling } from "./scenes";

/** A part of a film, up to the frame before `toFrame`. */
export type Range = { fromFrame: number; toFrame: number };
type Spread = { at: number; frames: number };

/** The part as whole frames that are in the film, or null when nothing of it is. */
export function rangeIn(edit: Pick<Edit, "sections">, { fromFrame, toFrame }: Range): Range | null {
  const inside = (frame: number) => Math.min(lengthOf(edit), Math.max(0, Math.round(frame)));
  const [from, to] = [inside(fromFrame), inside(toFrame)];
  return from < to ? { fromFrame: from, toFrame: to } : null;
}

/** What of each thing lies in the part, where it lies there, and how many of its first frames are gone. */
const within = <T extends Spread>(things: readonly T[], { fromFrame, toFrame }: Range): { thing: T; at: number; frames: number; lost: number }[] =>
  things.flatMap((thing) => {
    const start = Math.max(thing.at, fromFrame);
    const end = Math.min(thing.at + thing.frames, toFrame);
    return end > start ? [{ thing, at: start - fromFrame, frames: end - start, lost: start - thing.at }] : [];
  });

const cutOut = <T extends Spread>(things: readonly T[], range: Range): T[] => within(things, range).map(({ thing, at, frames }) => ({ ...thing, at, frames }));

/**
 * These frames of a film as a film of its own. Everything is cut exactly where the part begins and ends, a voice
 * too, because he chose the frames and not the scenes. It fills its frame, as in any other shape. A score isn't
 * on a track, so it starts from its beginning, as it does in every version.
 */
export function sliceEdit(edit: Edit, fromFrame: number, toFrame: number): Edit {
  const range = rangeIn(edit, { fromFrame, toFrame });
  if (!range) throw new RangeError("A Short needs at least one frame of the film.");
  const sections = within(shotsOf(edit).map(({ section, was: { at, frames } }) => ({ section, at, frames })), range).map(({ thing, frames, lost }) => sectionPart(thing.section, lost, frames));
  const sound = ({ thing, at, frames, lost }: { thing: SoundPiece; at: number; frames: number; lost: number }): SoundPiece => ({
    ...thing, at, frames,
    in: thing.in + lost,
    fadeIn: lost > 0 ? 0 : thing.fadeIn,
    fadeOut: lost + frames < thing.frames ? 0 : thing.fadeOut,
  });
  const { stops, ...mix } = edit.mix;
  const quiet = stops && cutOut(stops, range);
  return filling({
    sections,
    mix: { ...mix, tracks: mix.tracks.map((track) => ({ ...track, clips: within(track.clips, range).map(sound) })), ...(quiet?.length && { stops: quiet }) },
    ...(edit.signs && { signs: cutOut(edit.signs, range) }),
    ...(edit.captions && { captions: cutOut(edit.captions, range) }),
  });
}

type Wanted = Range & { name?: string; shape?: Shape };

/** Makes a Short out of a part of a film, in one step. The film stays as it is, approved or not. Null when there is nothing in that part. */
export function makeShort(store: Store, master: Cut, { name, shape = "9:16", ...wanted }: Wanted): string | null {
  const { projectId, data } = master;
  const clip = rangeIn(data, wanted);
  // A part of a Short would say it is from frames that the film doesn't have there.
  if (!clip || !projectId || isShort(master)) return null;
  // How long it should be is how much of the film he took.
  const { renderAssetId: _made, soundCheck: _heard, targetFrames: _length, sections: _all, mix: _mix, signs: _signs, captions: _captions, ...kept } = data;
  const edit = sliceEdit(data, clip.fromFrame, clip.toFrame);
  const format = { ...sizeOf(shape, kept.format), fps: kept.format.fps };
  const short: DataOf<"cut"> = {
    ...kept, ...edit, clip, format, sections: shaped(store, projectId, edit.sections, format),
    number: nextNumber(store, projectId), name: name ?? nextShortName(store.list("cut", projectId)), status: "draft",
    parentId: master.id,
    versionOf: data.versionOf ?? master.id,
    basis: { ...kept.basis, [master.id]: store.revisionOf(master) },
  };
  const id = newId();
  store.change(`Make ${short.name}`, (tx) => tx.create("cut", { id, projectId, data: short }));
  return id;
}

/** The shots of one scene that follow each other. A scene that the film comes back to is here twice. */
export type SceneSpan = Range & { id: string };

export function sceneSpans(edit: Pick<Edit, "sections">): SceneSpan[] {
  const spans: SceneSpan[] = [];
  for (const { section, was } of shotsOf(edit)) {
    const last = spans.at(-1);
    const toFrame = was.at + was.frames;
    if (last?.id === blockOf(section)) last.toFrame = toFrame;
    else spans.push({ id: blockOf(section), fromFrame: was.at, toFrame });
  }
  return spans.filter(({ fromFrame, toFrame }) => toFrame > fromFrame);
}

/** `sceneIds` are the scenes it shows, or the shots that belong to none, in their order. */
export type Suggestion = Range & { label: string; reason: string; sceneIds: string[] };

/** In seconds. Shorter says nothing, and longer than that few people stay. */
const LEAST = 10;
const MOST = 45;
const BEST = [15, 35] as const;
/** Someone who scrolls decides in this time. */
const HOOK = 2;
/** For a long scene without a line to end on. */
const USUAL = 30;

/**
 * Parts of the film that may work alone, in the order they come. It looks at the scenes and at when somebody
 * talks, right here and the same way each time. Nothing is sent anywhere, and nothing is made until he says so.
 */
export function suggestShorts(edit: Edit, fps: number, count = 3): Suggestion[] {
  const scenes = sceneSpans(edit);
  const lines = linesOf(edit).map(({ at, frames }) => ({ fromFrame: at, toFrame: Math.min(at + frames, lengthOf(edit)) }));
  const isRoomy = lengthOf(edit) >= count * LEAST * fps;
  // One that took most of the film would leave nothing for the others.
  const most = Math.min(MOST * fps, lengthOf(edit) / count);
  // In a film that is hardly longer than a Short, each scene is one.
  const single = scenes.filter(({ fromFrame, toFrame }) => scenes.length === 1 || toFrame - fromFrame >= fps);
  const picked: (Range & { talk: Talk })[] = [];
  for (const parts of isRoomy ? [windowsOf(scenes, lines, fps, most), single.filter((each) => each.toFrame - each.fromFrame <= MOST * fps)] : [single]) {
    const ranked = parts.map(({ fromFrame, toFrame }) => ({ fromFrame, toFrame, talk: talkIn({ fromFrame, toFrame }, lines, fps) }));
    ranked.sort((a, b) => worthOf(b, fps) - worthOf(a, fps) || a.fromFrame - b.fromFrame || a.toFrame - b.toFrame);
    for (const each of ranked) if (picked.length < count && !picked.some((other) => overlap(each, other))) picked.push(each);
  }
  return picked.sort((a, b) => a.fromFrame - b.fromFrame).map(({ talk, ...range }) => ({ ...range, ...labelFor(range, scenes), reason: reasonFor(range, talk, fps) }));
}

const overlap = (a: Range, b: Range): boolean => a.fromFrame < b.toFrame && b.fromFrame < a.toFrame;

/** Every part of a good length that begins and ends with a scene. A scene that is too long by itself may also be cut at its lines. */
function windowsOf(scenes: readonly SceneSpan[], lines: readonly Range[], fps: number, most: number): Range[] {
  const starts = new Set<number>();
  const ends = new Set<number>();
  for (const scene of scenes) {
    starts.add(scene.fromFrame);
    ends.add(scene.toFrame);
    if (scene.toFrame - scene.fromFrame <= MOST * fps) continue;
    for (const line of lines.filter((each) => each.fromFrame >= scene.fromFrame && each.toFrame <= scene.toFrame)) {
      starts.add(line.fromFrame);
      ends.add(line.toFrame);
    }
    // In a film that isn't long, the usual length would be more than its share.
    const step = Math.max(LEAST * fps, Math.min(USUAL * fps, Math.floor(most)));
    let at = scene.fromFrame;
    for (; at + step <= scene.toFrame; at += step) {
      starts.add(at);
      ends.add(at + step);
    }
    // What is left at the end is long enough by itself, or with some of what comes before it.
    if (scene.toFrame - at >= LEAST * fps) starts.add(at).add(scene.toFrame - step);
  }
  const isGood = ({ fromFrame, toFrame }: Range) => toFrame - fromFrame >= LEAST * fps && toFrame - fromFrame <= most;
  return [...starts].flatMap((fromFrame) => [...ends].map((toFrame) => ({ fromFrame, toFrame })).filter(isGood));
}

type Talk = { frames: number; /** It begins with somebody talking. */ isHook: boolean; /** Lines that it would bite off. */ bitten: number };

function talkIn(range: Range, lines: readonly Range[], fps: number): Talk {
  const heard = lines.filter((line) => overlap(line, range));
  const [first] = heard;
  let until = range.fromFrame;
  let frames = 0;
  // Two people may talk at the same time.
  for (const line of heard) {
    const to = Math.min(line.toFrame, range.toFrame);
    frames += Math.max(0, to - Math.max(line.fromFrame, until));
    until = Math.max(until, to);
  }
  return { frames, isHook: first !== undefined && first.fromFrame - range.fromFrame <= HOOK * fps, bitten: heard.filter((line) => line.fromFrame < range.fromFrame || line.toFrame > range.toFrame).length };
}

function worthOf({ fromFrame, toFrame, talk }: Range & { talk: Talk }, fps: number): number {
  const frames = toFrame - fromFrame;
  const isBest = frames >= BEST[0] * fps && frames <= BEST[1] * fps;
  return talk.frames / frames + (talk.isHook ? 0.3 : 0) + (isBest ? 0.2 : 0) - talk.bitten * 0.5;
}

function labelFor(range: Range, scenes: readonly SceneSpan[]): Pick<Suggestion, "label" | "sceneIds"> {
  const shown = scenes.flatMap((scene, index) => (overlap(scene, range) ? [{ ...scene, number: index + 1 }] : []));
  const [first, last] = [shown[0], shown.at(-1)];
  const isWhole = first?.fromFrame === range.fromFrame && last?.toFrame === range.toFrame;
  const label = first?.number === last?.number ? `${isWhole ? "Scene" : "Part of scene"} ${first?.number}` : `Scenes ${first?.number} to ${last?.number}`;
  return { label, sceneIds: [...new Set(shown.map(({ id }) => id))] };
}

function reasonFor({ fromFrame, toFrame }: Range, { frames, isHook }: Talk, fps: number): string {
  if (frames === 0) return "Nobody talks, so it works with the sound off.";
  const seconds = (length: number) => Math.max(1, Math.round(length / fps));
  const total = seconds(toFrame - fromFrame);
  const talk = `somebody talks for ${Math.min(total, seconds(frames))} of its ${total} ${total === 1 ? "second" : "seconds"}.`;
  return isHook ? `It opens on a line, and ${talk}` : `${talk.charAt(0).toUpperCase()}${talk.slice(1)}`;
}
