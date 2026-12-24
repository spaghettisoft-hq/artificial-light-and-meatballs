import { type Film, type FilmTrack, SCORE_TRACK, type SoundClip } from "./film";
import type { MediaTable } from "./index-entities";
import type { Mix } from "./types";

type MixParts = Pick<Film, "tracks" | "sounds" | "scores" | "activeScoreId" | "duckDb" | "stops">;

/** Turns a cut's mix into sounds, dropping clips whose asset is gone or outside the film. */
export function mixParts(mix: Mix, table: MediaTable, filmFrames: number): MixParts {
  const tracks: FilmTrack[] = [];
  const sounds: SoundClip[] = [];
  for (const track of mix.tracks) {
    const { id, role, name, gainDb, muted, solo } = track;
    tracks.push({ id, role, name, gainDb, muted, solo });
    track.clips.forEach((clip, position) => {
      const frames = Math.min(clip.frames, filmFrames - clip.at);
      if (frames <= 0 || !table.use(clip.assetId, "audio", "video")) return;
      sounds.push({
        id: `${id}/${position}`,
        trackId: id,
        assetId: clip.assetId,
        at: clip.at,
        frames,
        in: clip.in,
        gainDb: clip.gainDb,
        fadeIn: clip.fadeIn,
        fadeOut: clip.fadeOut,
        speech: role === "dialogue" || role === "voice",
      });
    });
  }
  const scores = mix.scores
    .filter((score) => table.use(score.assetId, "audio", "video"))
    .map(({ id, name, assetId, rights }) => ({ id, name, assetId, rights }));
  const active = scores.find((score) => score.id === mix.activeScoreId);
  return { tracks, sounds, scores, activeScoreId: active?.id ?? null, duckDb: mix.duckDb, ...(mix.stops?.length && { stops: mix.stops }) };
}

export type TrackSetting = { muted?: boolean; solo?: boolean };

/**
 * How loud each track really is, in dB, with the score's own channel among them. Null is
 * silent: it is muted, or another track is soloed and this one is not.
 */
export function trackLevels(
  { tracks }: Pick<Film, "tracks">,
  settings?: ReadonlyMap<string, TrackSetting>,
): Map<string, number | null> {
  const score = { id: SCORE_TRACK, gainDb: 0, muted: false, solo: false };
  // A cut may set the score's level with a track of its own.
  const known = tracks.some(({ id }) => id === SCORE_TRACK) ? tracks : [...tracks, score];
  const rows = known.map((track) => ({ ...track, ...settings?.get(track.id) }));
  const soloed = rows.some(({ solo }) => solo);
  return new Map(
    rows.map(({ id, gainDb, muted, solo }) => [id, muted || (soloed && !solo) ? null : gainDb]),
  );
}
