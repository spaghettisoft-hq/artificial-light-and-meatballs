import { type Beats, snapCutsToBeats, tempoToLandOn } from "../../../../../engines/audio/beat-sync.ts";
import { type AssetOf, roll, rollRange, SHORTEST } from "./moves";
import { type Edit, lengthOf, shotsOf } from "./shots";

type OnBeat = Pick<Beats, "beatsSec">;

/**
 * Brings every cut that is near a beat onto it. Only the picture moves: all that is heard stays where it is, the film stays as long as it
 * is, and nothing is shown that isn't in its file. A cut that can't get there stays. The music starts with the film, so a moment in one is
 * the same moment in the other.
 */
export function cutOnBeats(edit: Edit, { beatsSec }: OnBeat, fps: number, assetOf: AssetOf): Edit {
  const cuts = shotsOf(edit).slice(1);
  const wanted = snapCutsToBeats(cuts.map(({ was }) => was.at / fps), beatsSec, { apartSec: SHORTEST / fps });
  let next = edit;
  cuts.forEach(({ section, was }, index) => {
    const by = Math.round((wanted[index] ?? was.at / fps) * fps) - was.at;
    if (by === 0) return;
    const [earliest, latest] = rollRange(next, section.id, fps, assetOf);
    if (by >= earliest && by <= latest) next = roll(next, section.id, by);
  });
  return next;
}

/** How many cuts are somewhere else than they were. */
export function movedCuts(before: Edit, after: Edit): number {
  const places = new Map(shotsOf(before).map(({ section, was }) => [section.id, was.at]));
  return shotsOf(after).filter(({ section, was }) => places.get(section.id) !== was.at).length;
}

/** How much faster the music plays so that the film ends on a beat, or nothing when nobody could change it that little. */
export const tempoForEnd = (edit: Edit, { beatsSec }: OnBeat, fps: number): number | undefined => tempoToLandOn(lengthOf(edit) / fps, beatsSec);
