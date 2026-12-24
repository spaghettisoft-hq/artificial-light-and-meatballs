import type { DataOf } from "../../protocol";
import { same } from "../same";
import { type Fields, type Later, mergeFields, mergeLists, type Tie } from "./three-way";

type Character = DataOf<"character">;
type Place = NonNullable<Character["sheet"]>[number];
type Named = { id: string; words: string };

/** Lists of things that stand by themselves, with what each thing goes by. Plain words go by themselves. */
const LISTS = {
  referenceAssetIds: null,
  sheet: "id",
  outfits: "id",
  propIds: null,
  colors: "name",
  catchphrases: null,
  neverSays: null,
  sayAs: "word",
  recipes: "id",
  proposals: "id",
} as const satisfies { [F in keyof Character]?: string | null };

type List = keyof typeof LISTS;
const isList = (field: string): field is List => field in LISTS;

/** The lists that a change names. A picture may leave the sheet for the pile, so those two go together. */
export function listsIn(patch: Fields = {}): List[] {
  const named = Object.keys(patch).filter(isList);
  const pictures: List[] = ["sheet", "referenceAssetIds"];
  return pictures.some((field) => named.includes(field)) ? [...new Set([...pictures, ...named])] : named;
}

/**
 * Puts together what two people did to one character's sheet. Whoever filled a place the other left
 * alone keeps it. When both chose a picture for the same place mine is the chosen one, and theirs is
 * there to choose from.
 */
export function mergeCharacter(was: Fields, mine: Fields, theirs: Fields, later: Later = "theirs"): { merged: Fields; ties: Tie[] } {
  const ties: Tie[] = [];
  const spare: string[] = [];
  const fields = new Set([was, mine, theirs].flatMap(listsIn));
  const merged = [...fields].map((field) => {
    // They were typed as a character's when the change was made, and theirs came through the protocol.
    const [old, own, other] = [was, mine, theirs].map((version) => (version[field] ?? []) as unknown[]) as [unknown[], unknown[], unknown[]];
    const list = field === "sheet" ? mergePlaces([old, own, other] as [Place[], Place[], Place[]], spare, later) : mergeThings(LISTS[field], old, own, other, ties);
    const isUnset = list.length === 0 && mine[field] === undefined;
    return [field, isUnset ? undefined : list] as const;
  });
  return { merged: { ...Object.fromEntries(merged), ...(fields.has("sheet") && keepPictures(Object.fromEntries(merged), was, theirs, spare)) }, ties };
}

/**
 * An approved picture never leaves its character. Each of the two may have taken it out of one list
 * because it was still in the other. The pile also takes the `spare` ones that lost their place.
 */
function keepPictures({ sheet, referenceAssetIds }: Partial<Character>, was: Partial<Character>, theirs: Partial<Character>, spare: readonly string[]): Partial<Character> {
  const places = [...(sheet ?? [])];
  const pile = [...(referenceAssetIds ?? [])];
  const isKept = (assetId: string) => pile.includes(assetId) || places.some((place) => place.assetId === assetId || place.candidateIds.includes(assetId));
  for (const assetId of spare) if (!isKept(assetId)) pile.push(assetId);
  for (const { id, assetId, place: view } of [...(was.sheet ?? []), ...(theirs.sheet ?? [])]) {
    if (!assetId || isKept(assetId)) continue;
    const at = places.findIndex((place) => place.id === id && isClip(place.place) === isClip(view));
    const home = places[at];
    if (home) places[at] = withCandidates(home, [...home.candidateIds, assetId]);
    else pile.push(assetId);
  }
  return { ...(sheet && { sheet: places }), referenceAssetIds: pile };
}

function mergeThings(key: string | null, was: unknown[], mine: unknown[], theirs: unknown[], ties: Tie[]): unknown[] {
  const wrap = (list: unknown[]) => list.map((thing) => ({ id: key === null ? String(thing) : String((thing as Fields)[key]), thing }));
  const lists = { was: wrap(was), mine: wrap(mine), theirs: wrap(theirs) };
  // Two colors without a name yet can't be told apart, so nobody's are mixed.
  if (Object.values(lists).some((list) => new Set(list.map(({ id }) => id)).size < list.length)) return same(mine, was) ? theirs : mine;
  const one = (old: { id: string; thing: unknown }, own: { id: string; thing: unknown }, other: { id: string; thing: unknown }) => {
    if (key === null) return own;
    const [a, b, c] = [old.thing, own.thing, other.thing] as [Fields, Fields, Fields];
    if (isWorded(a) && isWorded(b) && isWorded(c) && b.words !== a.words && c.words !== a.words && b.words !== c.words) ties.push({ mine: b.words, theirs: c.words });
    return { id: own.id, thing: mergeFields(a, b, c) };
  };
  return mergeLists(lists, { one, blank: { id: "", thing: {} } }).map(({ thing }) => thing);
}

const isWorded = (thing: Fields): thing is Named => typeof thing.words === "string";

const isClip = (view: Place["place"]) => view === "clip";

function mergePlaces([was, mine, theirs]: [Place[], Place[], Place[]], spare: string[], later: Later): Place[] {
  const lost: Place[] = [];
  const merged = mergeLists({ was, mine, theirs }, {
    later,
    one: (old, own, other) => mergePlace(old, own, other, spare),
    // I took away a place in which they just chose a picture.
    onLost: (old, place) => {
      if (place.assetId && place.assetId !== old.assetId) lost.push(place);
    },
  });
  return onePerView([...merged, ...lost], new Set(mine.filter((place) => !theirs.some(({ id }) => id === place.id)).map(({ id }) => id)));
}

function mergePlace(was: Place, mine: Place, theirs: Place, spare: string[]): Place {
  // The fields are a place's on all three sides, and each comes whole from one of them.
  const { place: _, feeling: _none, ...rest } = mergeFields(was, mine, theirs) as Place;
  // Only a face has a feeling, so the two come from the same one of them.
  const isMine = mine.place !== was.place || mine.feeling !== was.feeling;
  const { place: view, feeling } = isMine ? mine : theirs;
  const place: Place = { ...rest, place: view, ...(feeling && { feeling }) };
  if (isClip(mine.place) !== isClip(theirs.place)) {
    // One holds a video and the other pictures, so what is in it comes from whoever chose which.
    const [kept, other] = isMine ? [mine, theirs] : [theirs, mine];
    spare.push(...[other.assetId, ...other.candidateIds].filter((id) => id !== undefined));
    const { assetId: _other, ...bare } = place;
    return { ...bare, ...(kept.assetId && { assetId: kept.assetId }), candidateIds: kept.candidateIds };
  }
  const tried = mergeLists(
    { was: asThings(was.candidateIds), mine: asThings(mine.candidateIds), theirs: asThings(theirs.candidateIds) },
    { one: (_, own) => own },
  ).map(({ id }) => id);
  const chosenThere = theirs.assetId !== was.assetId ? theirs.assetId : undefined;
  return withCandidates(place, [...tried, chosenThere]);
}

const asThings = (ids: readonly string[]) => ids.map((id) => ({ id }));

const withCandidates = (place: Place, ids: readonly (string | undefined)[]): Place => ({
  ...place,
  candidateIds: [...new Set(ids)].filter((id) => id !== undefined && id !== place.assetId) as string[],
});

/** Both may have made the same place, each with an id of its own. The pictures of both go in one. */
function onePerView(places: Place[], own: ReadonlySet<string>): Place[] {
  const kept: Place[] = [];
  for (const place of places) {
    const at = kept.findIndex((each) => viewOf(each) !== undefined && viewOf(each) === viewOf(place));
    const twin = kept[at];
    if (!twin) {
      kept.push(place);
      continue;
    }
    const [first, second] = own.has(place.id) ? [place, twin] : [twin, place];
    const assetId = first.assetId ?? second.assetId;
    kept[at] = withCandidates({ ...second, ...first, ...(assetId && { assetId }) }, [...first.candidateIds, ...second.candidateIds, second.assetId]);
  }
  return kept;
}

/** What a sheet has only one of. It has any number of poses, hands and faces with a name of their own. */
function viewOf({ place, feeling, outfitId }: Place): string | undefined {
  if (place === "pose" || place === "hands" || (place === "face" && !feeling)) return undefined;
  return [place, feeling, outfitId].join("/");
}
