import { lastStarting, SCORE_TRACK, type Span } from "../../film";
import { type DataOf, type Mix, newId } from "../../protocol";
import { linesOf } from "./lines";
import { type Edit, lengthOf, type Track } from "./shots";

/** The three things he can hear apart. */
export type Voice = "dialogue" | "effects" | "music";

const ROLES: Record<Voice, readonly Track["role"][]> = { dialogue: ["dialogue", "voice"], effects: ["effects"], music: ["music"] };
const FLAT = { gainDb: 0, muted: false, solo: false };

/** So quiet that it is silent. */
export const SILENT_DB = -60;
export const DEFAULT_DUCK_DB = -12;

const isVoice = (voice: Voice) => (track: Track) => ROLES[voice].includes(track.role);

/** The tracks behind one fader. Music always has the score's own. */
export function trackIds({ tracks }: Mix, voice: Voice): string[] {
  const ids = tracks.filter(isVoice(voice)).map(({ id }) => id);
  return voice === "music" && !ids.includes(SCORE_TRACK) ? [...ids, SCORE_TRACK] : ids;
}

export const hasVoice = (mix: Mix, voice: Voice): boolean => (voice === "music" ? mix.scores.length > 0 : false) || mix.tracks.some((track) => isVoice(voice)(track) && track.clips.length > 0);

export const levelOf = ({ tracks }: Mix, voice: Voice): number => tracks.find(isVoice(voice))?.gainDb ?? 0;

export function setLevel(edit: Edit, voice: Voice, gainDb: number): Edit {
  const { tracks } = edit.mix;
  const needsScore = voice === "music" && !tracks.some(({ id }) => id === SCORE_TRACK);
  const all: Track[] = needsScore ? [...tracks, { id: SCORE_TRACK, role: "music", name: "Score", clips: [], ...FLAT }] : tracks;
  return withMix(edit, { tracks: all.map((track) => (isVoice(voice)(track) ? { ...track, gainDb } : track)) });
}

export const setDuck = (edit: Edit, duckDb: number): Edit => withMix(edit, { duckDb });
export const setTarget = (edit: Edit, targetLufs: number): Edit => withMix(edit, { targetLufs });

export function chooseScore(edit: Edit, id: string | null): Edit {
  const { activeScoreId: _old, ...mix } = edit.mix;
  return { ...edit, mix: id === null ? mix : { ...mix, activeScoreId: id } };
}

/** Puts a track among the scores and turns it on. One that is there already is only turned on. */
export function addScore(edit: Edit, assetId: string, { name, rights }: Pick<DataOf<"asset">, "name" | "rights">): Edit {
  const known = edit.mix.scores.find((score) => score.assetId === assetId);
  if (known) return chooseScore(edit, known.id);
  const id = newId();
  const score = { id, name: name.replace(/\.[a-z0-9]{2,4}$/i, ""), assetId, rights };
  return chooseScore(withMix(edit, { scores: [...edit.mix.scores, score] }), id);
}

export function dropScore(edit: Edit, id: string): Edit {
  const scores = edit.mix.scores.filter((score) => score.id !== id);
  const next = withMix(edit, { scores });
  return edit.mix.activeScoreId === id ? chooseScore(next, null) : next;
}

/** Puts a sound under the film, from this frame on. */
export function addEffect(edit: Edit, assetId: string, at: number, frames: number): Edit {
  const left = Math.min(frames, lengthOf(edit) - at);
  if (left <= 0) return edit;
  const clip = { assetId, at, in: 0, frames: left, gainDb: 0, fadeIn: 0, fadeOut: 0 };
  const { tracks } = edit.mix;
  const known = tracks.find(({ role }) => role === "effects");
  const all: Track[] = known
    ? tracks.map((track) => (track === known ? { ...track, clips: [...track.clips, clip].sort((a, b) => a.at - b.at) } : track))
    : [...tracks, { id: newId(), role: "effects", name: "Effects", clips: [clip], ...FLAT }];
  return withMix(edit, { tracks: all });
}

// Where the music stops dead

/**
 * Stops the music on a frame. It comes back after the line that is being said, or the next one if
 * that is close, because the silence is for them.
 */
export function addStop(edit: Edit, at: number, fps: number): Edit {
  const { stops = [] } = edit.mix;
  if (stops.some((stop) => at >= stop.at && at < stop.at + stop.frames)) return edit;
  const lines = linesOf(edit);
  const saying = lastStarting(lines, at);
  const next = lines.find((line) => line.at >= at);
  const line = saying && at < saying.at + saying.frames ? saying : next && next.at - at < 3 * fps ? next : undefined;
  const until = line ? line.at + line.frames + Math.round(fps / 4) : at + 2 * fps;
  return setStops(edit, [...stops, { at, frames: Math.min(lengthOf(edit), until) - at }]);
}

/** Moves one silence. Nothing happens when it is not there any more. */
export function moveStop(edit: Edit, from: Span, to: Span): Edit {
  const { stops = [] } = edit.mix;
  const index = stops.findIndex(({ at, frames }) => at === from.at && frames === from.frames);
  return index < 0 ? edit : setStops(edit, stops.with(index, to));
}

export function setStops(edit: Edit, wanted: readonly Span[]): Edit {
  const { stops: _old, ...mix } = edit.mix;
  const stops = merge(wanted.filter(({ frames }) => frames > 0));
  return { ...edit, mix: stops.length > 0 ? { ...mix, stops } : mix };
}

function merge(stops: readonly Span[]): Span[] {
  const merged: Span[] = [];
  for (const { at, frames } of stops.toSorted((a, b) => a.at - b.at)) {
    const last = merged.at(-1);
    if (last && at <= last.at + last.frames) last.frames = Math.max(last.at + last.frames, at + frames) - last.at;
    else merged.push({ at, frames });
  }
  return merged;
}

const withMix = (edit: Edit, change: Partial<Mix>): Edit => ({ ...edit, mix: { ...edit.mix, ...change } });
