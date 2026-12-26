import { cutFilm } from "./cut";
import type { Film } from "./film";
import { SCORE_TRACK } from "./film";
import type { SceneInput } from "./scene";
import { shownOf } from "./takes";
import { cueOf, isOnScreen } from "./timing";
import type { EntityOf, Move } from "./types";

/** The best picture for a beat. Neighbours with the same `key` are one continuous picture. */
export type Choice = { key: string } & (
  | { type: "take"; shot: EntityOf<"shot">; takeId: string; assetId: string }
  | { type: "previs"; assetId: string }
  | { type: "still"; assetId: string; move?: Move }
  | { type: "source"; film: Film; start: number; end: number }
  | { type: "card"; template: string; text: Record<string, string> }
);

export type SourceChoice = Extract<Choice, { type: "source" }>;

/** The clip of a scene that he shows in 3D, once there is one. */
export function previsIn({ scene, table }: Pick<SceneInput, "scene" | "table">): string | undefined {
  const { previs } = scene.data;
  return previs?.mode === "previs-3d" ? table.use(previs.assetId, "video") : undefined;
}

/**
 * The first that exists: the best take of a shot that covers the beat, the scene in 3D when he shows it that way, the
 * beat's frame, the scene's imported footage, the scene's frame, a still made for another shot of
 * the scene, then its words. The still
 * of an imported scene is for its card on the board. The film itself plays the footage.
 */
export function choosePicture(input: SceneInput, beat: EntityOf<"beat"> | undefined): Choice {
  const { scene, table } = input;
  // One that was drawn before ALM knew it for a card isn't what he wants to see.
  if (input.isCard) return words(input, beat);
  return (
    takeFor(input, beat) ??
    previs(input) ??
    (beat && beatStill(input, beat)) ??
    source(input) ??
    sceneStill(table.use(scene.data.frameAssetId, "image"), scene.id, beat) ??
    otherStill(input, beat) ??
    words(input, beat)
  );
}

/** One clip for the whole scene, so all of its lines are one picture. */
function previs(input: SceneInput): Choice | undefined {
  const assetId = previsIn(input);
  return assetId === undefined ? undefined : { key: `previs/${input.scene.id}`, type: "previs", assetId };
}

/**
 * The best take that covers a beat, if its file can be shown. A scene with no beats is covered by any shot. While he shows
 * the scene in 3D, only footage that he picked goes before that. A drawing, or a take that has just landed, waits.
 */
export function takeFor(input: SceneInput, beat: EntityOf<"beat"> | undefined): Choice | undefined {
  const isIn3d = previsIn(input) !== undefined;
  for (const shot of shotsInTurn(input)) {
    if (isIn3d && !isChosen(input, shot)) continue;
    if (beat ? !shot.data.beatIds.includes(beat.id) : input.beats.length > 0) continue;
    const take = isIn3d ? input.index.get("take", input.takes[shot.id] ?? shot.data.pickedTakeId) : takeOf(input, shot);
    const assetId = input.table.use(take?.data.assetId, "video", ...(isIn3d ? [] : (["image"] as const)));
    if (!take || !assetId) continue;
    const key = `take/${shot.id}/${take.id}`;
    if (input.index.asset(assetId)?.media === "video") return { key, type: "take", shot, takeId: take.id, assetId };
    return stillOf(key, assetId, beat);
  }
  return undefined;
}

/** A drawn frame plays as any other still does, with the move the beat gives it. */
function stillOf(key: string, assetId: string, beat: EntityOf<"beat"> | undefined): Choice {
  const move = beat?.data.move;
  return move ? { key: `${key}/${beat.id}`, type: "still", assetId, move } : { key, type: "still", assetId };
}

/** A storyboard has one drawing for each scene. It stands in for every line that has nothing of its own, except words on screen. */
function otherStill(input: SceneInput, beat: EntityOf<"beat"> | undefined): Choice | undefined {
  if (beat && isOnScreen(beat.data)) return undefined;
  for (const shot of input.shots) {
    if (input.takes[shot.id] === null) continue;
    // The one that plays in the shot itself, or what it had before there was footage.
    const playing = takeOf(input, shot);
    const take = input.index.asset(playing?.data.assetId)?.media === "image" ? playing : input.index.newestStill(shot.id);
    const assetId = input.table.use(take?.data.assetId, "image");
    if (!take || !assetId) continue;
    // Named after its take, so it goes on without a jump from the shot it was made for.
    return stillOf(`take/${shot.id}/${take.id}`, assetId, beat);
  }
  return undefined;
}

/**
 * The shots in the order they get to cover a line: those with a picked take, or one asked for, and
 * then the rest. So a shot added later never takes a line from a take the director chose.
 */
function shotsInTurn(input: SceneInput): readonly EntityOf<"shot">[] {
  const { shots } = input;
  return [...shots.filter((shot) => isChosen(input, shot)), ...shots.filter((shot) => !isChosen(input, shot))];
}

/** Whether he picked a take of it, or asked to see one. */
function isChosen({ index, takes }: SceneInput, { id, data }: EntityOf<"shot">): boolean {
  const asked = takes[id];
  return asked !== null && index.get("take", asked ?? data.pickedTakeId) !== undefined;
}

/** The take asked for, the one the director picked, or the newest one. So a take is in the film as it lands. */
export function takeOf({ index, takes }: SceneInput, shot: EntityOf<"shot">): EntityOf<"take"> | undefined {
  const asked = takes[shot.id];
  if (asked === null) return undefined;
  const wanted = index.get("take", asked);
  return wanted ?? shownOf(index.get("take", shot.data.pickedTakeId), index.newestTake(shot.id), ({ data }) => index.asset(data.assetId)?.media);
}

function beatStill(input: SceneInput, beat: EntityOf<"beat">): Choice | undefined {
  const assetId = input.table.use(beat.data.frameAssetId, "image");
  if (!assetId) return undefined;
  const { move } = beat.data;
  return { key: `frame/${beat.id}`, type: "still", assetId, ...(move && { move }) };
}

/** Beats that share the scene's frame share one slow move, unless a beat has its own. */
function sceneStill(
  assetId: string | undefined,
  sceneId: string,
  beat: EntityOf<"beat"> | undefined,
): Choice | undefined {
  if (!assetId) return undefined;
  const move = beat?.data.move;
  if (beat && move) return { key: `frame/${beat.id}`, type: "still", assetId, move };
  return { key: `scene/${sceneId}`, type: "still", assetId };
}

function source({ scene, index, sources }: SceneInput): Choice | undefined {
  const range = scene.data.source;
  if (!range || range.end <= range.start) return undefined;
  if (!sources.has(range.cutId)) {
    const cut = index.get("cut", range.cutId);
    sources.set(range.cutId, cut && scoreAsSound(cutFilm(cut, index)));
  }
  const film = sources.get(range.cutId);
  if (!film || range.start >= film.frames) return undefined;
  const end = Math.min(range.end, film.frames);
  return { key: `source/${scene.id}`, type: "source", film, start: range.start, end };
}

/** Inside another film, the score a cut was made with is just more of its sound. */
function scoreAsSound(film: Film): Film {
  const score = film.scores.find(({ id }) => id === film.activeScoreId);
  if (!score) return film;
  const { id, assetId } = score;
  const flat = { in: 0, gainDb: 0, fadeIn: 0, fadeOut: 0, speech: false };
  const sound = { id, trackId: SCORE_TRACK, assetId, at: 0, frames: film.frames, ...flat };
  return { ...film, sounds: [...film.sounds, sound] };
}

function words(input: SceneInput, beat: EntityOf<"beat"> | undefined): Choice {
  const { scene, isTalk, isCard, beats } = input;
  if (!beat) {
    const { title, action } = scene.data;
    const text = { ...(title && { title }), ...(action && cueOf(action) === undefined && { action }) };
    return { key: `words/${scene.id}`, type: "card", template: "scene", text };
  }
  const { speaker, line, action } = beat.data;
  if (isCard && !isOnScreen(beat.data)) {
    const isShown = ({ data }: EntityOf<"beat">): boolean => isOnScreen(data) && data.line.trim() !== "";
    const shown = beats.slice(0, beats.indexOf(beat)).findLast(isShown) ?? beats.find(isShown);
    if (shown) return words(input, shown);
  }
  // What a presenter says is for the room to hear. The slide is the heading, while there is one.
  if (isTalk && !isOnScreen(beat.data) && scene.data.title.trim()) {
    return { key: `heading/${scene.id}`, type: "card", template: "title", text: { title: scene.data.title } };
  }
  if (isTalk && !isOnScreen(beat.data) && line.trim()) {
    return { key: `words/${beat.id}`, type: "card", template: "line", text: { line } };
  }
  // What is only heard is no picture. What was up stays up, or what comes next is there already.
  if (cueOf(action) !== undefined && !line.trim()) {
    const at = beats.indexOf(beat);
    const isSeen = ({ data }: EntityOf<"beat">): boolean => data.line.trim() !== "" || cueOf(data.action) === undefined;
    return choosePicture(input, beats.slice(0, Math.max(0, at)).findLast(isSeen) ?? beats.slice(at + 1).find(isSeen));
  }
  if (isOnScreen(beat.data) && line.trim()) {
    return { key: `words/${beat.id}`, type: "card", template: "title", text: { title: line } };
  }
  const text = { ...(speaker && { speaker }), ...(line && { line }), ...(action && cueOf(action) === undefined && { action }) };
  return { key: `words/${beat.id}`, type: "card", template: "line", text };
}
