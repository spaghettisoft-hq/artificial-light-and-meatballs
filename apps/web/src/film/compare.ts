import { ducksFor } from "./duck";
import { SCORE_TRACK } from "./film";
import type { Film, Overlay, SceneSpan, Segment, SoundClip, Span } from "./film";
import { clampFrame, locate } from "./locate";
import { trackLevels } from "./mix";
import { clip, lastFrame, sliceSegments, sliceSounds } from "./slice";

/**
 * Finds the same moment after an edit: the same place in the same beat, or
 * segment, or scene. The playhead uses this so an edit never moves it off the line.
 */
export function remapFrame(before: Film, after: Film, frame: number): number {
  const place = locate(before, frame);
  const { beat, beatOffset = 0 } = place;
  const newBeat = beat && after.beats.find((one) => one.id === beat.id);
  if (beat && newBeat) {
    if (beatOffset < 0) return clampFrame(after, newBeat.at + Math.max(beatOffset, -newBeat.gap));
    // A shorter beat ends early. Stay inside it, unless the frame was already in the tail.
    const last = beatOffset < beat.frames ? newBeat.frames - 1 : Number.POSITIVE_INFINITY;
    return clampFrame(after, newBeat.at + Math.min(beatOffset, last));
  }
  const same =
    match(before.segments, after.segments, frame) ?? match(before.scenes, after.scenes, frame);
  return clampFrame(after, same ?? frame);
}

function match(
  before: ReadonlyArray<Span & { id: string }>,
  after: ReadonlyArray<Span & { id: string }>,
  frame: number,
): number | undefined {
  const old = before.find((span) => frame >= span.at && frame < span.at + span.frames);
  const now = old && after.find((span) => span.id === old.id);
  return old && now && now.at + Math.min(frame - old.at, now.frames - 1);
}

export type SceneChange = {
  sceneId: string;
  change: "same" | "changed" | "added" | "removed";
  before?: Span;
  after?: Span;
};

/** What differs between two cuts, scene by scene, in the order of the newer one. */
export function changedScenes(before: Film, after: Film): SceneChange[] {
  const old = new Map(before.scenes.map((scene) => [scene.id, scene]));
  const changes = after.scenes.map((scene): SceneChange => {
    const was = old.get(scene.id);
    old.delete(scene.id);
    if (!was) return { sceneId: scene.id, change: "added", after: spanOnly(scene) };
    const same = signature(before, was) === signature(after, scene);
    return {
      sceneId: scene.id,
      change: same ? "same" : "changed",
      before: spanOnly(was),
      after: spanOnly(scene),
    };
  });
  for (const scene of old.values()) {
    changes.push({ sceneId: scene.id, change: "removed", before: spanOnly(scene) });
  }
  return changes;
}

function spanOnly({ at, frames }: Span): Span {
  return { at, frames };
}

/** What a sound adds up to once its track is mixed. A muted one is silent however loud it is. */
function loudness(track: number | null | undefined, clip: number): number | null {
  return track === null || track === undefined ? null : track + clip;
}

/** True when the music under the whole film is different, which no single scene shows. */
export function changedScore(before: Film, after: Film): boolean {
  const music = (film: Film): string => {
    const score = film.scores.find(({ id }) => id === film.activeScoreId);
    const level = trackLevels(film).get(SCORE_TRACK) ?? null;
    return JSON.stringify(score && level !== null ? [score.assetId, level, film.duckDb] : null);
  };
  return music(before) !== music(after);
}

/** Everything seen and heard in a scene, relative to its start and free of ids. */
function signature(film: Film, scene: SceneSpan): string {
  const end = scene.at + scene.frames;
  const within = <T extends Span>(items: readonly T[]): T[] =>
    items.filter((item) => item.at + item.frames > scene.at && item.at < end);
  const levels = trackLevels(film);
  return JSON.stringify([
    scene.frames,
    within(film.segments).map((one) => [one.at - scene.at, one.frames, one.picture]),
    within(film.overlays).map((one) => [one.at - scene.at, one.frames, one.template, one.text]),
    within(film.sounds).map((one) => [
      Math.max(one.at, scene.at) - scene.at,
      Math.min(one.at + one.frames, end) - scene.at,
      one.assetId,
      one.in + Math.max(0, scene.at - one.at),
      loudness(levels.get(one.trackId), one.gainDb),
    ]),
  ]);
}

/**
 * Refits one cut to the timing of another, scene by scene, so they can play side by
 * side. A shorter scene holds its last frame. Without this, one longer scene would
 * put everything after it out of step.
 */
export function conformFilm(lead: Film, other: Film): Film {
  const segments: Segment[] = [];
  const sounds: SoundClip[] = [];
  const overlays: Overlay[] = [];
  for (const scene of lead.scenes) {
    const twin = other.scenes.find(({ id }) => id === scene.id);
    const base = { sceneId: scene.id, at: scene.at, frames: scene.frames };
    if (!twin) {
      const text = { action: "This scene is not in this cut." };
      const picture = { type: "card", template: "scene", text } as const;
      segments.push({ ...base, id: `${scene.id}/absent`, picture });
      continue;
    }
    const shared = Math.min(scene.frames, twin.frames);
    for (const segment of sliceSegments(other, twin.at, shared)) {
      segments.push({ ...segment, id: `${scene.id}/${segment.id}`, at: segment.at + scene.at });
    }
    for (const sound of sliceSounds(other, twin.at, shared)) {
      sounds.push({ ...sound, id: `${scene.id}/${sound.id}`, at: sound.at + scene.at });
    }
    for (const { item } of clip(other.overlays, twin.at, shared)) {
      overlays.push({ ...item, id: `${scene.id}/${item.id}`, at: item.at + scene.at });
    }
    if (shared < scene.frames) {
      const at = scene.at + shared;
      const picture = lastFrame(other, twin.at + twin.frames);
      segments.push({ ...base, id: `${scene.id}/hold`, at, frames: scene.frames - shared, picture });
    }
  }
  return {
    ...other,
    frames: lead.frames,
    segments,
    overlays,
    sounds,
    ducks: ducksFor(sounds),
    captions: [],
    cues: [],
    scenes: lead.scenes,
    beats: [],
    shots: [],
  };
}
