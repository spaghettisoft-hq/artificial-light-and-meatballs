import { speakerOf, uncastIn } from "../cast/parts";
import { castToPick, type Person, putInPlace } from "../casting/people";
import { plainName } from "../film";
import { stillOf } from "../media";
import { placePicture } from "../production/place-picture";
import { isInPicture } from "../production/prompt";
import { type EntityOf, newId } from "../protocol";
import { isPrivate } from "../splicey/private";
import type { Store } from "../store";
import { beatsOf, cardWords, isLocked, type Scene, scenesOf, shotsOf } from "../story/read";

type Place = EntityOf<"set">;
type Owner = Person | Place;

/** Everybody and every place a film has, and what is still open. All of it is ids and names, so that it compares cheaply. */
export type Bible = {
  people: string[];
  places: string[];
  /** Names that speak in the script and that nobody in the cast answers to. */
  open: string[];
  /** Scenes that nobody said a place for. */
  bare: string[];
};

/**
 * Who and what a film is made with: whoever speaks or is in a shot, whom ALM cast for it, and whatever was made only
 * for this film. Those in the script come first, in its order. An extra stays out, because the scenes make them up.
 */
export function bibleOf(store: Store, projectId: string): Bible {
  const scenes = scenesOf(store, projectId);
  const beats = [...new Map(scenes.flatMap((scene) => beatsOf(store, scene)).map((beat) => [`${beat.data.characterId ?? plainName(beat.data.speaker ?? "")} ${isInPicture(beat)}`, beat])).values()];
  const shots = scenes.flatMap((scene) => shotsOf(store, scene));
  const people = [
    ...beats.flatMap((beat) => speakerOf(store, beat)?.id ?? []),
    ...shots.flatMap(({ data }) => data.characterIds),
    ...(store.get("project", projectId)?.data.casting ?? []).map(({ characterId }) => characterId),
    ...store.list("character", projectId).map(({ id }) => id),
  ];
  const places = [...placesIn(store, scenes), ...store.list("set", projectId).map(({ id }) => id)];
  const isInIt = (id: string): boolean => {
    const person = store.get("character", id);
    return person !== undefined && person.data.stage !== "extra";
  };
  return {
    people: [...new Set(people)].filter(isInIt),
    places: [...new Set(places)].filter((id) => store.get("set", id)),
    open: uncastIn(store, beats),
    // In a talk a scene is a slide, and it needs no place.
    bare: store.get("project", projectId)?.data.type === "commercial" ? scenes.filter((scene) => isBare(store, scene)).map(({ id }) => id) : [],
  };
}

const placesIn = (store: Store, scenes: readonly Scene[]): string[] =>
  scenes.flatMap((scene) => [scene.data.setId, ...shotsOf(store, scene).map(({ data }) => data.setId)].flatMap((id) => id ?? []));

const isBare = (store: Store, scene: Scene): boolean => !isLocked(scene) && cardWords(store, scene) === undefined && !placesIn(store, [scene]).some((id) => store.get("set", id));

/** Whether the film has this place in a scene. */
export const isPlaceUsed = (store: Store, projectId: string, id: string): boolean => placesIn(store, scenesOf(store, projectId)).includes(id);

/** What a place looks like: the picture its scenes are drawn from, or else any there is. */
export function placeFace(store: Store, place: Place): string | null {
  for (const id of [placePicture(store, place), place.data.emptyAssetId, ...place.data.referenceAssetIds]) {
    const asset = store.get("asset", id)?.data;
    const still = asset?.media === "image" && stillOf(asset);
    if (still) return still;
  }
  return null;
}

// Somebody or some place they have already

/** Whether somebody from the library may play here. It says why not. */
function mayPlay(store: Store, projectId: string, other: Person | undefined, instead?: Person): other is Person {
  if (!other) return false;
  if (castToPick(store, projectId, instead ?? nobody(projectId, "")).some(({ id }) => id === other.id)) return true;
  const { name, likeness } = other.data;
  store.say(likeness === "blocked" ? `${name} is marked “Do not use”, so nobody can be ${name} in a film.` : `${name || "This one"} isn’t ready to be cast. Give them a name and choose how they look first.`);
  return false;
}

/** A part that nobody plays yet, by its name in the script. */
const nobody = (projectId: string, name: string, id: string = newId()): Person => ({
  id, kind: "character", projectId, rev: 0, deleted: false, updatedAt: "", updatedBy: { type: "owner", name: "" },
  data: { name, description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional" },
});

/** Somebody from the library plays this one from now on, in every scene that isn't approved. */
export function recast(store: Store, projectId: string, person: Person, otherId: string): void {
  const other = store.get("character", otherId);
  if (otherId === person.id || !mayPlay(store, projectId, other, person)) return;
  sayKept(store, putInPlace(store, projectId, person, other, { keepApproved: true }), person.data.name);
}

/** Why somebody or some place is still in the film. */
function sayKept(store: Store, kept: number, name: string): void {
  if (kept > 0) store.say(`${kept === 1 ? "One approved scene keeps" : `${kept} approved scenes keep`} ${name}. Set ${kept === 1 ? "it" : "them"} to Revise to change that.`);
}

/** The same for a name in the script that nobody plays. */
export function castOpen(store: Store, projectId: string, name: string, otherId: string): void {
  // Its lines may still lead to somebody who was deleted.
  const gone = store.list("beat", projectId).find(({ data }) => data.characterId && plainName(data.speaker ?? "") === plainName(name) && !store.get("character", data.characterId));
  recast(store, projectId, nobody(projectId, name, gone?.data.characterId), otherId);
}

/** Somebody from the library is in this film too. Which shots they are in is for later. */
export function bringIn(store: Store, projectId: string, otherId: string): void {
  const other = store.get("character", otherId);
  const project = store.get("project", projectId);
  if (!project || !mayPlay(store, projectId, other)) return;
  const { casting = [] } = project.data;
  if (casting.some(({ characterId }) => characterId === otherId)) return;
  // With two of one name, a drawing would show them both.
  const isTaken = casting.some(({ characterId }) => plainName(store.get("character", characterId)?.data.name ?? "") === plainName(other.data.name));
  if (isTaken) return store.say(`This film has a ${other.data.name} already. Change who plays them instead.`);
  store.change(`Cast ${other.data.name}`, (tx) => tx.patch("project", projectId, { casting: [...casting, { role: other.data.name, characterId: otherId }] }));
}

/** Another place instead of this one, in every scene that isn't approved. */
export function replacePlace(store: Store, projectId: string, place: Place, otherId: string): void {
  const other = store.get("set", otherId);
  if (!other || otherId === place.id) return;
  const scenes = scenesOf(store, projectId).filter((scene) => placesIn(store, [scene]).includes(place.id));
  const open = scenes.filter((scene) => !isLocked(scene));
  if (open.length > 0) {
    store.change(`${nameOf(other)} instead of ${nameOf(place)}`, (tx) => {
      for (const scene of open) {
        if (scene.data.setId === place.id) tx.patch("scene", scene.id, { setId: otherId });
        for (const shot of shotsOf(store, scene)) if (shot.data.setId === place.id) tx.patch("shot", shot.id, { setId: otherId });
      }
    });
  }
  sayKept(store, scenes.length - open.length, nameOf(place));
}

/** Says where these scenes are. One that got a place or was approved meanwhile stays as it is. */
export function givePlace(store: Store, sceneIds: readonly string[], setId: string): void {
  const place = store.get("set", setId);
  const scenes = sceneIds.flatMap((id) => store.get("scene", id) ?? []).filter((scene) => isBare(store, scene));
  if (!place || scenes.length === 0) return;
  store.change(`Put ${scenes.length === 1 ? "a scene" : `${scenes.length} scenes`} in ${nameOf(place)}`, (tx) => {
    for (const { id } of scenes) tx.patch("scene", id, { setId });
  });
}

const nameOf = ({ data }: Owner): string => data.name || "a place without a name";

// A picture of their own

/** Whether they may put a picture here at all. Nothing is ever added to somebody who must not be used. */
export const takesPicture = (owner: Owner): boolean => owner.kind === "set" || owner.data.likeness !== "blocked";

/**
 * Keeps a picture of their own with somebody or some place, as a reference and nothing more. One of a person counts
 * as a photo of somebody real until the director says otherwise, so it is never chosen as how they look and never goes
 * into a clip.
 */
export function addPicture(store: Store, projectId: string, { kind, id }: Pick<Owner, "kind" | "id">, file: File): void {
  // The menu may have been open while this changed.
  const owner: Owner | undefined = kind === "character" ? store.get("character", id) : store.get("set", id);
  if (!owner || !takesPicture(owner)) return;
  const name = owner.data.name || "This one";
  if (!file.type.startsWith("image/")) return store.say(`${file.name} isn’t a picture.`);
  // A file goes where its owner lives, and what belongs to the whole studio isn't private.
  if (owner.projectId === null && isPrivate(store, projectId)) {
    return store.say(`This film is Private, and ${name} is in the Library for every film. Add the picture on its own page if every film may use it.`);
  }
  // A file they had before keeps what they said about it.
  const onStored = (assetId: string): void => {
    if (kind === "character" && store.get("asset", assetId)?.data.photoOfPerson) store.say(`${name} has your picture now. It counts as a photo of a real person, so it’s only ever a reference.`);
  };
  const workspace = owner.projectId !== null && isPrivate(store, projectId) ? "private" : "studio";
  void store.uploads.add([file], { projectId: owner.projectId, silentOnly: false, workspace, goal: { to: "entity", kind, id, ...(kind === "character" && { markPhoto: true as const }) }, onStored });
}
