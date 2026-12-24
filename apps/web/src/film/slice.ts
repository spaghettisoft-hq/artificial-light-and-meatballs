import type { Film, Segment, SoundClip, Span } from "./film";
import type { MediaTable } from "./index-entities";
import { trackLevels } from "./mix";
import type { AssetData } from "./types";

type Clipped<T> = { item: T; skipped: number; trimmed: number };

/** The parts of spans inside `[at, at + frames)`, moved so the window starts at 0. */
export function clip<T extends Span>(items: readonly T[], at: number, frames: number): Clipped<T>[] {
  const kept: Clipped<T>[] = [];
  for (const item of items) {
    const start = Math.max(item.at, at);
    const end = Math.min(item.at + item.frames, at + frames);
    if (end <= start) continue;
    kept.push({
      item: { ...item, at: start - at, frames: end - start },
      skipped: start - item.at,
      trimmed: item.at + item.frames - end,
    });
  }
  return kept;
}

/** The segments under a window of a film, starting at 0. */
export function sliceSegments(film: Film, at: number, frames: number): Segment[] {
  return clip(film.segments, at, frames).map(({ item: segment, skipped }) => {
    const { picture } = segment;
    if (picture.type === "video" && !picture.hold) {
      return { ...segment, picture: { ...picture, in: picture.in + skipped } };
    }
    if (picture.type === "still" && picture.move) {
      const move = { ...picture.move, offset: picture.move.offset + skipped };
      return { ...segment, picture: { ...picture, move } };
    }
    return segment;
  });
}

/** The sounds under a window of a film, starting at 0. A trimmed edge loses its fade. */
export function sliceSounds(film: Film, at: number, frames: number): SoundClip[] {
  return clip(film.sounds, at, frames).map(({ item: sound, skipped, trimmed }) => ({
    ...sound,
    in: sound.in + skipped,
    fadeIn: skipped ? 0 : sound.fadeIn,
    fadeOut: trimmed ? 0 : sound.fadeOut,
  }));
}

/** Those that can be heard, at the level of their track. A muted track, a soloed other or a missing file has no sound. */
export function audibleSounds(film: Film, at: number, frames: number, table: MediaTable): SoundClip[] {
  const levels = trackLevels(film);
  return sliceSounds(film, at, frames).flatMap((sound) => {
    const level = levels.get(sound.trackId) ?? null;
    if (level === null || !table.use(sound.assetId, "audio", "video")) return [];
    return [{ ...sound, gainDb: sound.gainDb + level }];
  });
}

/** A video has sound once its peaks have been measured. One with no sound never gets any. */
export function hasSound(asset: AssetData | undefined): boolean {
  if (!asset || asset.silentOnly) return false;
  return asset.media === "audio" || (asset.media === "video" && asset.derived.peaks !== undefined);
}

/** The frame just before `end`, frozen. */
export function lastFrame(film: Film, end: number): Segment["picture"] {
  const [last] = sliceSegments(film, end - 1, 1);
  if (!last) return { type: "card", template: "missing", text: {} };
  const { picture } = last;
  return picture.type === "video" ? { ...picture, hold: true } : picture;
}
