import type { DataOf, PatchOf } from "../protocol";
import { picturesIn } from "./sheet";

type Character = DataOf<"character">;
type Look = NonNullable<Character["looks"]>[number];

/** What each look has for itself. Everything else is the person's, whatever they are made of. */
const OWN = ["sheet", "colors", "outfits", "usualOutfitId", "recipes"] as const satisfies readonly (keyof Character & keyof Look)[];

/** Somebody as they are in one of their looks, for a page that knows nothing of looks. Without one, or one that is gone, the first. */
export function inLook(data: Character, lookId: string | undefined): Character {
  const look = data.looks?.find(({ id }) => id === lookId);
  if (!look) return data;
  const { sheet: _, colors: _c, outfits: _o, usualOutfitId: _u, recipes: _r, ...person } = data;
  return { ...person, ...Object.fromEntries(OWN.flatMap((field) => (look[field] === undefined ? [] : [[field, look[field]]]))) } as Character;
}

/** Pictures that have their place in another look of theirs. */
export const inOtherLooks = (data: Character, lookId: string | undefined): Set<string> =>
  new Set([...(lookId === undefined ? [] : [data]), ...(data.looks ?? []).filter(({ id }) => id !== lookId)].flatMap(({ sheet = [] }) => sheet.flatMap(picturesIn)));

/** The same change, put where that look keeps it. */
export function patchInLook({ looks = [] }: Character, lookId: string | undefined, patch: PatchOf<"character">): PatchOf<"character"> {
  if (!looks.some(({ id }) => id === lookId)) return patch;
  const isOwn = ([field]: [string, unknown]) => OWN.some((one) => one === field);
  const all = Object.entries(patch);
  const theirs = all.filter(isOwn);
  if (theirs.length === 0) return patch;
  const changed = looks.map((look) => (look.id === lookId ? (Object.fromEntries(Object.entries({ ...look, ...Object.fromEntries(theirs) }).filter(([, value]) => value !== null)) as Look) : look));
  return { ...Object.fromEntries(all.filter((one) => !isOwn(one))), looks: changed };
}
