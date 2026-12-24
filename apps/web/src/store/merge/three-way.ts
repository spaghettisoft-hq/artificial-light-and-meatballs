import { same } from "../same";

export type Fields = Record<string, unknown>;
/** Two people's words for the same line, or their ways to cut the same shot. */
export type Tie = { mine: string; theirs: string } | { shot: true };

/** The one rule: what only one side changed is kept from that side, and where both did, mine wins. */
export const pick = <T>(was: T, mine: T, theirs: T): T => (same(mine, was) ? theirs : mine);

/** Field by field. A field that is gone counts as a change. */
export function mergeFields(was: Fields, mine: Fields, theirs: Fields): Fields {
  const fields = new Set([...Object.keys(theirs), ...Object.keys(mine)]);
  return Object.fromEntries([...fields].flatMap((field) => {
    const value = pick(was[field], mine[field], theirs[field]);
    return value === undefined ? [] : [[field, value]];
  }));
}

type Lists<T> = { was: readonly T[]; mine: readonly T[]; theirs: readonly T[] };
/**
 * Whose copy of a thing is the later one when both have it and `was` doesn't. Theirs is a newer copy of
 * what I made. When something is taken back, mine is what is there now.
 */
export type Later = "mine" | "theirs";
type Rules<T> = {
  /** Merges a thing that both have. */
  one: (was: T, mine: T, theirs: T) => T;
  /** Whether I changed it. What they deleted stays deleted unless I did. */
  isMine?: (was: T, mine: T) => boolean;
  /** For ids that both can come up with. Without it, the later copy counts. */
  blank?: T;
  later?: Later;
  /** I deleted what they changed. */
  onLost?: (was: T, theirs: T) => void;
};

/** Lists of things with ids. */
export function mergeLists<T extends { id: string }>({ was, mine, theirs }: Lists<T>, { one, isMine = (a, b) => !same(a, b), blank, later = "theirs", onLost }: Rules<T>): T[] {
  const byId = (list: readonly T[]) => new Map(list.map((each) => [each.id, each]));
  const [old, own, other] = [byId(was), byId(mine), byId(theirs)];
  const kept = new Map<string, T>();
  for (const id of new Set([...other.keys(), ...own.keys()])) {
    const [before, a, b] = [old.get(id), own.get(id), other.get(id)];
    const base = before ?? blank;
    if (a && b) kept.set(id, base ? one(base, a, b) : later === "mine" ? a : b);
    else if (a && (!before || isMine(before, a))) kept.set(id, a);
    else if (b && !before) kept.set(id, b);
    else if (b && before && !same(before, b)) onLost?.(before, b);
  }
  return inOrder({ was: [...old.keys()], mine: [...own.keys()], theirs: [...other.keys()] }, new Set(kept.keys())).flatMap((id) => kept.get(id) ?? []);
}

/** The order of whoever moved something, and mine if both did. What only the other has goes after the neighbor it had there. */
function inOrder({ was, mine, theirs }: Lists<string>, kept: ReadonlySet<string>): string[] {
  const hasMoved = !same(was.filter((id) => mine.includes(id)), mine.filter((id) => was.includes(id)));
  const [first, second] = hasMoved ? [mine, theirs] : [theirs, mine];
  const order = first.filter((id) => kept.has(id));
  second.forEach((id, index) => {
    if (!kept.has(id) || order.includes(id)) return;
    const neighbor = second.slice(0, index).findLast((each) => order.includes(each));
    order.splice(neighbor === undefined ? 0 : order.indexOf(neighbor) + 1, 0, id);
  });
  return order;
}
