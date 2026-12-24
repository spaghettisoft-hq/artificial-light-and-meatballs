import type { SoundClip, Span } from "./film";

/** Speech closer together than this is one duck, so the music does not pump. */
export const DUCK_BRIDGE_FRAMES = 12;
/** The music is down by the first word, and comes back after the last. */
export const DUCK_ATTACK_FRAMES = 4;
export const DUCK_RELEASE_FRAMES = 12;

/** Merged spans of speech. */
export function ducksFor(sounds: readonly SoundClip[]): Span[] {
  const speech = sounds.filter((sound) => sound.speech).sort((a, b) => a.at - b.at);
  const spans: Span[] = [];
  for (const { at, frames } of speech) {
    const last = spans.at(-1);
    if (last && at - (last.at + last.frames) < DUCK_BRIDGE_FRAMES) {
      last.frames = Math.max(last.at + last.frames, at + frames) - last.at;
    } else {
      spans.push({ at, frames });
    }
  }
  return spans;
}
