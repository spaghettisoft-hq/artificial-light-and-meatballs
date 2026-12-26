import type { ScenePrevis } from "../../protocol";
import { same } from "../same";
import { type Fields, pick, type Tie } from "./three-way";

/** What he decides about a scene in 3D. Everything else in there is what the worker made of it. */
const shotOf = ({ mode, spec }: ScenePrevis): Pick<ScenePrevis, "mode" | "spec"> => ({ mode, spec });
const madeOf = ({ mode: _, spec: __, ...made }: ScenePrevis): Omit<ScenePrevis, "mode" | "spec"> => made;

/** Whether two versions differ in nothing but what the worker made. */
export const isSameShot = (one: ScenePrevis, other: ScenePrevis): boolean => same(shotOf(one), shotOf(other));

type Maybe = ScenePrevis | undefined;

/**
 * A clip lands whenever it is ready, also while he turns something. Then the clip and his change both stay, and nobody is
 * asked. What was made stays together, because it was all made from one shot. When the shot goes, its clip goes along.
 */
export function mergeScene(...versions: [was: Fields, mine: Fields, theirs: Fields]): { merged: Fields; ties: Tie[] } {
  // The fields were typed as a scene's when the change was made, and theirs came through the protocol.
  const [was, mine, theirs] = versions.map(({ previs }) => previs ?? undefined) as [Maybe, Maybe, Maybe];
  const previs = merged(was, mine, theirs);
  const isOther = (one: Maybe, other: Maybe): boolean => !same(one && shotOf(one), other && shotOf(other));
  // Two people turned the same shot. Mine is on top, and he hears that there was another.
  const isTie = isOther(was, mine) && isOther(was, theirs) && isOther(mine, theirs);
  return { merged: previs ? { previs } : {}, ties: isTie ? [{ shot: true }] : [] };
}

function merged(was: Maybe, mine: Maybe, theirs: Maybe): Maybe {
  if (same(mine, was)) return theirs;
  if (same(theirs, was) || !mine) return mine;
  if (!theirs) return was && isSameShot(was, mine) ? undefined : mine;
  return { mode: pick(was?.mode, mine.mode, theirs.mode) ?? mine.mode, spec: pick(was?.spec, mine.spec, theirs.spec) ?? mine.spec, ...pick(was ? madeOf(was) : {}, madeOf(mine), madeOf(theirs)) };
}
