import { captionsFor } from "./captions";
import { choosePicture, type Choice, previsIn, type SourceChoice, takeFor, takeOf } from "./choose";
import { type BeatSpan, type Caption, type Cue, type Film, OUTRO, type Overlay, type SceneSpan, type Segment, type ShotSpan, type SoundClip } from "./film";
import type { Kit } from "../kit/kit-of";
import type { EntityIndex, MediaTable } from "./index-entities";
import { type Bookend, cardOf, isItsName, isSameShape, plain, soundIn } from "./look";
import { holdPastEnd } from "./pictures";
import { lastFrame, sliceSegments } from "./slice";
import { fileSound, kitSound, sceneSounds, voiceId } from "./sounds";
import { beatFrames, clipFrames, isOnScreen, isSpokenOver, readingFrames, voiceFrames } from "./timing";
import type { BeatData, EntityOf } from "./types";
import { timingVoiceOf, type Voices } from "./voice";

export type SceneInput = {
  /** The presenter's click moves it on, instead of the clock. */
  isTalk: boolean;
  scene: EntityOf<"scene">;
  number: number;
  beats: EntityOf<"beat">[];
  shots: EntityOf<"shot">[];
  /** Where the scene starts in the film. */
  at: number;
  fps: number;
  index: EntityIndex;
  table: MediaTable;
  voices: Voices;
  takes: Readonly<Record<string, string | null>>;
  /** The film ends with this scene, so it waits for the last word. */
  last: boolean;
  /** Imported films already unpacked, by cut id. */
  sources: Map<string, Film | undefined>;
  kit: Kit;
  /** What the kit has for this end of the film, when the script has only a card there. */
  bookend?: Bookend;
  size: { width: number; height: number };
  /** What the director wrote, to know his words by. */
  idea: string;
  /** Nothing but a card, so its words stay up while somebody speaks over them. */
  isCard?: boolean;
};

/** What one scene adds to the film. Positions are already in film frames. */
export type SceneParts = {
  span: SceneSpan;
  segments: Segment[];
  overlays: Overlay[];
  sounds: SoundClip[];
  beats: BeatSpan[];
  shots: ShotSpan[];
  captions: Caption[];
  cues: Cue[];
};

/** A stretch of the scene that shows one thing. */
type Run = { choice: Choice; at: number; frames: number };

/** How long a scene with nothing in it stays up. */
const EMPTY_SCENE_SECONDS = 2;
/** A still with no move of its own drifts in by this much. */
const DRIFT = 0.03;
const FULL = { x: 0, y: 0, w: 1, h: 1 };
const DRIFTED = { x: DRIFT, y: DRIFT, w: 1 - 2 * DRIFT, h: 1 - 2 * DRIFT };

export function buildScene(input: SceneInput): SceneParts {
  const { at, bookend } = input;
  if (bookend) return withBookend(input, bookend);
  const beats = timeBeats(input);
  const spoken = beats.reduce((sum, beat) => sum + beat.gap + beat.frames, 0);
  const frames = Math.max(spoken, minimumFrames(input, beats.length > 0));
  const parts = assemble(input, beats, spoken, frames);
  if (!input.last) return parts;
  // Words are never cut off, so the film holds its last picture until the last one is said.
  const end = Math.max(...parts.sounds.map((sound) => sound.at + sound.frames), at + frames);
  return end > at + frames ? assemble(input, beats, spoken, end - at) : parts;
}

function assemble(
  input: SceneInput,
  timed: readonly BeatSpan[],
  spoken: number,
  frames: number,
): SceneParts {
  const { scene, at } = input;
  const segments = runSegments(input, pictureRuns(input, timed, at + frames));
  const sounds = sceneSounds(input, timed, segments, at + frames);
  const beats = timed.map((beat) => withOverrun(beat, sounds));
  return {
    span: {
      id: scene.id,
      number: input.number,
      title: scene.data.title,
      status: scene.data.status,
      at,
      frames,
      tail: frames - spoken,
    },
    segments,
    overlays: signs(beats, segments),
    sounds,
    beats,
    shots: shotSpans(input, beats, frames),
    captions: captionsFor(beats),
    cues: cuesOf(input, beats, at + frames),
  };
}

/** The script only has a card here: words on the screen, cues and a voice over it at most, and nothing he picked or put there to see. */
export function isCardScene(scene: EntityOf<"scene">, beats: readonly EntityOf<"beat">[], shots: readonly EntityOf<"shot">[]): boolean {
  const isHeard = isSpokenOver(beats.map(({ data }) => data), shots.map(({ data }) => data), scene.data);
  return (
    !scene.data.source &&
    !scene.data.frameAssetId &&
    !isShownIn3d(scene) &&
    beats.some(({ data }) => isOnScreen(data) && data.line.trim() !== "") &&
    beats.every(({ data }) => !data.frameAssetId && (isOnScreen(data) || data.line.trim() === "" || isHeard)) &&
    !shots.some(({ data }) => data.camera.trim() !== "" || data.pickedTakeId !== undefined)
  );
}

/** He shows it in 3D, and there is something to show. */
const isShownIn3d = ({ data: { previs } }: EntityOf<"scene">): boolean => previs?.mode === "previs-3d" && previs.assetId !== undefined;

/** Whether his script has an ending of its own: words on a card, also with a picture he put there, or footage that came in finished. */
export function endsItself(scene: EntityOf<"scene">, beats: readonly EntityOf<"beat">[], shots: readonly EntityOf<"shot">[]): boolean {
  if (scene.data.source) return true;
  const bare = <T extends { data: object }>(one: T, field: string): T => ({ ...one, data: { ...one.data, [field]: undefined } });
  return isCardScene(bare(bare(scene, "frameAssetId"), "previs"), beats.map((beat) => bare(beat, "frameAssetId")), shots.map((shot) => bare(shot, "pickedTakeId")));
}

/** Long enough to take in a mark. */
const CARD_SECONDS = 4;
type Stage = Pick<SceneInput, "at" | "fps" | "index" | "kit" | "table" | "size">;

/** The kit's own film, picture or card, for as long as it is. */
function playing({ at, fps, index, kit, table, size }: Stage, bookend: Bookend, place: Pick<Segment, "id" | "sceneId">): Segment {
  const file = "assetId" in bookend ? index.asset(bookend.assetId) : undefined;
  const fits = file && isSameShape(size, file);
  const base = { ...place, at };
  const cardFrames = Math.max(Math.round(CARD_SECONDS * fps), "text" in bookend ? readingFrames(bookend.text, fps) : 0);
  if ("assetId" in bookend && fits && table.use(bookend.assetId, "video")) {
    return { ...base, frames: clipFrames(file, fps) ?? cardFrames, picture: { type: "video", assetId: bookend.assetId, in: 0, fit: "cover" } };
  }
  if ("assetId" in bookend && fits && table.use(bookend.assetId, "image")) return { ...base, frames: cardFrames, picture: { type: "still", assetId: bookend.assetId } };
  const { text, logo } = cardOf(kit, "text" in bookend ? bookend.text : undefined, (id) => index.asset(id));
  table.use(logo, "image");
  return { ...base, frames: cardFrames, picture: { type: "card", template: "end", text, ...(logo && { logo }) } };
}

/** The kit's outro after a script that has no closing words. It is in no scene of his. */
export function outroAfter(stage: Stage, outro: Bookend, number: number): SceneParts {
  const segment = playing(stage, outro, { id: OUTRO });
  const { at, frames } = segment;
  return {
    span: { id: OUTRO, number, title: "Outro", status: "open", at, frames, tail: 0 },
    segments: [segment], overlays: [], sounds: fileSound(stage, segment), beats: [], shots: [], captions: [], cues: [],
  };
}

/**
 * The kit's own film or card in place of the script's. Whatever the director wrote for it comes first, set as a
 * card, and a line with nothing but the brand's name is where the kit's own begins. Whoever speaks after
 * that speaks over it, and its last frame stays up until they are done.
 */
function withBookend(input: SceneInput, bookend: Bookend): SceneParts {
  const { at, fps, index, kit, scene } = input;
  const idea = plain(input.idea);
  const isHis = ({ data, updatedBy }: EntityOf<"beat">): boolean => updatedBy.type === "owner" || idea.includes(plain(data.line));
  const own = input.beats.filter((beat) => isOnScreen(beat.data) && beat.data.line.trim() !== "" && !isItsName(kit, beat.data.line) && isHis(beat));
  const { bookend: _, ...rest } = input;
  const until = input.beats.findLastIndex((beat) => own.includes(beat));
  const isSaid = ({ data }: EntityOf<"beat">): boolean => !isOnScreen(data) && data.line.trim() !== "";
  const alone = { ...rest, beats: input.beats.filter((beat, position) => own.includes(beat) || (position < until && isSaid(beat))), shots: [], last: false };
  const before = own.length > 0 ? buildScene(alone) : undefined;
  const from = at + (before?.span.frames ?? 0);

  const later = input.beats.slice(until + 1).filter((beat) => isSaid(beat) || soundIn(kit, beat.data.action, index));
  const over = later.some(isSaid) ? buildScene({ ...rest, at: from, beats: later, shots: [], last: false }) : undefined;

  const segment = playing({ ...input, at: from }, bookend, { id: `kit/${scene.id}`, sceneId: scene.id });
  // One that comes with a voice keeps its place before or after it.
  const cues = input.beats.filter((beat) => !over || !later.includes(beat));
  const cue = cues.map(({ data }) => soundIn(kit, data.action, index)).find((sound) => sound !== undefined);
  const heard = [
    ...(segment.picture.type === "video" ? fileSound(input, segment) : []),
    ...(cue ? [kitSound(input, `kit/${scene.id}`, from, cue)] : []),
    ...(over?.sounds ?? []),
  ];
  const frames = from - at + Math.max(segment.frames, over?.span.frames ?? 0, ...heard.map((sound) => sound.at + sound.frames - from));
  segment.frames = frames - (from - at);
  const beats = [...(before?.beats ?? []), ...(over?.beats ?? [])];
  const tail = beats.length > 0 ? frames - beats.reduce((sum, beat) => sum + beat.gap + beat.frames, 0) : 0;
  const span = { id: scene.id, number: input.number, title: scene.data.title, status: scene.data.status, at, frames, tail, bookend };
  const held = segment.picture.type === "video" ? holdPastEnd(segment, index.asset(segment.picture.assetId), fps) : [segment];
  return {
    span,
    segments: [...(before?.segments ?? []), ...held],
    overlays: before?.overlays ?? [],
    sounds: [...(before?.sounds ?? []), ...heard],
    beats,
    shots: [],
    captions: [...(before?.captions ?? []), ...(over?.captions ?? [])],
    cues: [],
  };
}

/** A talk also waits on a picture with no words, and on the last line of a scene until the scene is over. */
function cuesOf({ beats, at, isTalk }: SceneInput, spans: readonly BeatSpan[], end: number): Cue[] {
  if (isTalk && beats.length === 0) return [{ at: Math.max(at, end - 1) }];
  return beats.flatMap((beat, position) => {
    const span = spans[position];
    if (beat.data.advance.type !== "cue" || !span) return [];
    const { label } = beat.data.advance;
    const isLast = isTalk && position === beats.length - 1;
    return [{ at: (isLast ? end : span.at + span.frames) - 1, beatId: beat.id, ...(label && { label }) }];
  });
}

function withOverrun(beat: BeatSpan, sounds: readonly SoundClip[]): BeatSpan {
  const voice = sounds.find((sound) => sound.id === voiceId(beat.id));
  const overrun = voice ? voice.at + voice.frames - (beat.at + beat.frames) : 0;
  return overrun > 0 ? { ...beat, overrun } : beat;
}

function timeBeats(input: SceneInput): BeatSpan[] {
  const lengths = beatLengths(input);
  let cursor = input.at;
  return input.beats.map(({ id, data }, position) => {
    const gap = gapOf(data);
    const span: BeatSpan = {
      id,
      sceneId: data.sceneId,
      at: cursor + gap,
      frames: lengths[position] ?? 1,
      gap,
      line: data.line,
      ...(data.speaker && { speaker: data.speaker }),
    };
    cursor = span.at + span.frames;
    return span;
  });
}

const gapOf = (beat: BeatData): number => Math.max(0, Math.round(beat.gapFrames));

/**
 * Every beat's own length. A picked take sets the length of the beats it covers: they
 * keep the proportions of their words, and the last one takes what is left. A length set
 * by hand still wins.
 */
function beatLengths(input: SceneInput): number[] {
  const { beats, fps, index } = input;
  const lengths = beats.map((beat) => {
    const cue = beat.data.advance.type === "auto" && !beat.data.line.trim() ? soundIn(input.kit, beat.data.action, index) : undefined;
    return (cue && voiceFrames(cue.data, fps)) ?? beatFrames(beat.data, index.asset(timingVoiceOf(input, beat)), fps);
  });
  const covers = beats.map((beat) => takeFor(input, beat));
  if (input.isTalk) return playedOut(input, covers, lengths);
  for (const cover of new Set(covers.map((one) => one?.key))) {
    const choice = covers.find((one) => one?.key === cover);
    if (choice?.type !== "take") continue;
    const covered = beats.map((_, position) => position).filter((position) => covers[position]?.key === cover);
    const free = covered.filter((position) => beats[position]?.data.advance.type !== "frames");
    const whole = takeFrames(input, choice);
    const end = Math.max(...covered);
    // It plays on through the pause after each of its beats until its last, and through the set lengths.
    const used = covered.reduce((sum, position) => {
      const next = position < end ? beats[position + 1]?.data : undefined;
      return sum + (next ? gapOf(next) : 0) + (free.includes(position) ? 0 : (lengths[position] ?? 0));
    }, 0);
    share(whole - used, free, lengths);
  }
  return lengths;
}

/**
 * In a talk his click decides how long a slide is up, so a clip leaves the others alone. The last slide
 * it covers lasts until it has played out, however little is said over it.
 */
function playedOut(input: SceneInput, covers: readonly (Choice | undefined)[], lengths: number[]): number[] {
  /** How much of the clip on screen has been shown before this slide. */
  let shown = 0;
  input.beats.forEach(({ data }, position) => {
    const cover = covers[position];
    if (cover?.type !== "take") return;
    shown = covers[position - 1]?.key === cover.key ? shown + gapOf(data) : 0;
    const isLast = covers[position + 1]?.key !== cover.key;
    if (isLast && data.advance.type === "cue") lengths[position] = Math.max(lengths[position] ?? 0, takeFrames(input, cover) - shown);
    shown += lengths[position] ?? 0;
  });
  return lengths;
}

/** Until its file has been measured, a take is as long as was asked for. */
function takeFrames({ index, fps }: SceneInput, { assetId, shot }: Extract<Choice, { type: "take" }>): number {
  const asset = index.asset(assetId);
  return (asset && clipFrames(asset, fps)) ?? Math.round(shot.data.frames);
}

/** Divides frames between beats by their estimated lengths. Leaves them alone if there are not enough. */
function share(frames: number, free: readonly number[], lengths: number[]): void {
  if (free.length === 0 || frames < free.length) return;
  const total = free.reduce((sum, position) => sum + (lengths[position] ?? 0), 0);
  let left = frames;
  free.forEach((position, order) => {
    const after = free.length - 1 - order;
    const part = Math.floor((frames * (lengths[position] ?? 0)) / total);
    const own = after === 0 ? left : Math.min(left - after, Math.max(1, part));
    lengths[position] = own;
    left -= own;
  });
}

/**
 * `minFrames`, or else the length of the imported footage, or else a short hold. A scene with no
 * lines lasts as long as its take, and never less. Without a take it lasts as long as its clip in 3D.
 */
function minimumFrames(input: SceneInput, hasBeats: boolean): number {
  const { scene, fps, index } = input;
  const { minFrames, source } = scene.data;
  const cover = hasBeats ? undefined : takeFor(input, undefined);
  const inSpace = hasBeats || cover ? undefined : index.asset(previsIn(input));
  const take = cover?.type === "take" ? takeFrames(input, cover) : ((inSpace && clipFrames(inSpace, fps)) ?? 0);
  // A clip in 3D is as long as the scene was when it was made, so it never keeps one from getting shorter.
  if (minFrames !== undefined) return Math.max(hasBeats ? 0 : 1, inSpace ? 0 : take, Math.round(minFrames));
  if (take > 0) return take;
  if (source) return Math.max(1, source.end - source.start);
  return hasBeats ? 0 : Math.round(EMPTY_SCENE_SECONDS * fps);
}

/**
 * A gap keeps showing what came before it, so a held beat never gives away the
 * next picture. The first gap of a scene has nothing before it and shows its own.
 */
function pictureRuns(input: SceneInput, beats: readonly BeatSpan[], end: number): Run[] {
  const runs: Run[] = [];
  const starts = beats.length
    ? beats.map((beat, position) => (position === 0 ? input.at : beat.at))
    : [input.at];
  starts.forEach((start, position) => {
    const choice = choosePicture(input, input.beats[position]);
    const last = runs.at(-1);
    if (last?.choice.key === choice.key) return;
    if (last) last.frames = start - last.at;
    runs.push({ choice, at: start, frames: end - start });
  });
  return runs;
}

function runSegments(input: SceneInput, runs: readonly Run[]): Segment[] {
  const { scene, fps, index } = input;
  /** How much of each shot has already played, so an intercut take resumes. */
  const played = new Map<string, number>();
  /** A picture can come back after a cutaway. Later visits are numbered so ids stay unique. */
  const visits = new Map<string, number>();
  const firstBeat = input.beats[0];
  return runs.flatMap((run, position): Segment[] => {
    const { choice, at, frames } = run;
    const visit = (visits.get(choice.key) ?? 0) + 1;
    visits.set(choice.key, visit);
    const id = visit === 1 ? choice.key : `${choice.key}/${visit}`;
    const base = { id, sceneId: scene.id, at, frames };
    if (choice.type === "take") {
      // The performance starts with the line, so a pause before it is a held first frame.
      const wait = position === 0 ? Math.min(frames, Math.round(firstBeat?.data.gapFrames ?? 0)) : 0;
      const start = played.get(choice.shot.id) ?? 0;
      played.set(choice.shot.id, start + frames - wait);
      const ids = { shotId: choice.shot.id, takeId: choice.takeId };
      const picture = { type: "video", assetId: choice.assetId, in: start, fit: "cover" } as const;
      const playing = { ...base, ...ids, at: at + wait, frames: frames - wait, picture };
      const held: Segment = {
        ...base,
        ...ids,
        id: `${base.id}/wait`,
        frames: wait,
        picture: { ...picture, hold: true },
      };
      return [
        ...(wait > 0 ? [held] : []),
        ...(frames > wait ? holdPastEnd(playing, index.asset(choice.assetId), fps) : []),
      ];
    }
    if (choice.type === "previs") {
      // It runs along with the whole scene, so after a cutaway it is where it would have been.
      const picture = { type: "video", assetId: choice.assetId, in: at - input.at, fit: "cover" } as const;
      return holdPastEnd({ ...base, picture }, index.asset(choice.assetId), fps);
    }
    // People read a slide. All of it shows, and it stays where it is, unless he moves it.
    if (choice.type === "still" && input.isTalk && !choice.move) {
      return [{ ...base, picture: { type: "still", assetId: choice.assetId, fit: "contain" } }];
    }
    if (choice.type === "still") {
      const move = choice.move
        ? { ...choice.move, ease: "smooth" as const, offset: 0, frames }
        : { from: FULL, to: DRIFTED, ease: "linear" as const, offset: 0, frames };
      return [{ ...base, picture: { type: "still", assetId: choice.assetId, move } }];
    }
    if (choice.type === "source") return sourceSegments(input, choice, base, run);
    return [{ ...base, picture: { type: "card", template: choice.template, text: choice.text } }];
  });
}

function sourceSegments(
  input: SceneInput,
  { film, start, end }: SourceChoice,
  base: Omit<Segment, "picture">,
  run: Run,
): Segment[] {
  const skipped = run.at - input.at;
  const wanted = Math.min(run.frames, Math.max(0, end - start - skipped));
  const segments = sliceSegments(film, start + skipped, wanted).map((segment) => ({
    ...segment,
    id: `${base.id}/${segment.id}`,
    sceneId: input.scene.id,
    at: segment.at + run.at,
  }));
  for (const { picture } of segments) usePicture(input.table, picture);
  const covered = segments.reduce((sum, segment) => sum + segment.frames, 0);
  if (covered >= run.frames) return segments;
  return [
    ...segments,
    {
      ...base,
      id: `${base.id}/hold`,
      at: run.at + covered,
      frames: run.frames - covered,
      picture: lastFrame(film, end),
    },
  ];
}

function usePicture(table: MediaTable, picture: Segment["picture"]): void {
  if (picture.type === "card") table.use(picture.background, "image");
  else table.use(picture.assetId, "image", "video");
}

/**
 * On-screen text goes over the picture when there is one. With no picture it is
 * already a title card, and imported footage shows its own, so there is nothing to add.
 */
function signs(beats: readonly BeatSpan[], segments: readonly Segment[]): Overlay[] {
  return beats.flatMap(({ id, at, frames, line, speaker }) => {
    if (!line.trim() || !isOnScreen({ speaker })) return [];
    const under = segments.find((one) => at >= one.at && at < one.at + one.frames);
    // Imported footage was finished with its own words on it. Drawing them again would double them.
    if (under?.id === `words/${id}` || under?.id.startsWith("source/")) return [];
    return [{ id: `sign/${id}`, at, frames, template: "lower-third", text: { name: line } }];
  });
}

/** Where each shot falls, whether or not it has a take yet. */
function shotSpans(input: SceneInput, beats: readonly BeatSpan[], sceneFrames: number): ShotSpan[] {
  return input.shots.flatMap((shot) => {
    const takeId = takeOf(input, shot)?.id;
    const base = { id: shot.id, sceneId: input.scene.id, ...(takeId && { takeId }) };
    // A scene without lines is one long picture, and any shot in it covers all of it.
    if (beats.length === 0) return [{ ...base, at: input.at, frames: sceneFrames }];
    const covered = beats.filter((beat) => shot.data.beatIds.includes(beat.id));
    const first = covered[0];
    const last = covered.at(-1);
    if (!first || !last) return [];
    return [{ ...base, at: first.at, frames: last.at + last.frames - first.at }];
  });
}
