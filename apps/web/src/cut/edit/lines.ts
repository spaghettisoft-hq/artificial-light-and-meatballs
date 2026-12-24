import type { Edit } from "./shots";
import { shotAt } from "./shots";

/** Something said in a cut, found by its sound. */
export type Line = {
  id: string;
  assetId: string;
  at: number;
  /** Where in its file it starts. */
  in: number;
  frames: number;
  /** The silence right before it, as far as the shot on screen goes. That is the pause a hand can change. */
  gap: number;
  sceneId: string | undefined;
};

/** Every line in the order it is heard. */
export function linesOf(edit: Edit): Line[] {
  const seen = new Map<string, number>();
  const speech = edit.mix.tracks
    .filter(({ role, muted }) => (role === "voice" || role === "dialogue") && !muted)
    .flatMap(({ clips }) => clips)
    .sort((a, b) => a.at - b.at);
  let quietFrom = 0;
  return speech.map(({ assetId, at, frames, in: start }) => {
    // The same recording may be used twice.
    const name = `${assetId}@${start}`;
    const count = seen.get(name) ?? 0;
    seen.set(name, count + 1);
    const held = shotAt(edit, Math.max(0, at - 1));
    const gap = Math.max(0, at - Math.max(quietFrom, held?.was.at ?? 0));
    quietFrom = Math.max(quietFrom, at + frames);
    return { id: count ? `${name}#${count}` : name, assetId, at, in: start, frames, gap, sceneId: shotAt(edit, at)?.section.sceneId };
  });
}
