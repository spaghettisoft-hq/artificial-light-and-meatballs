import { castIn, peopleHere, uncastIn } from "../cast/parts";
import { kitOf } from "../kit/kit-of";
import { newestOf, shownOf, waitsForPick } from "../film";
import type { EntityOf } from "../protocol";
import type { Reader } from "../store/reader";
import { beatsOf, cardWords, recordingOn, type Scene, scenesOf, type Shot, shotLetter, shotsOf, timesOf } from "../story/read";
import { lookOf } from "./look-of";
import type { Materials } from "./models/models";
import { isSaidOnCamera, type PromptSource } from "./prompt";
import { inCamera, onScreensIn } from "./screens";

export type Take = EntityOf<"take">;
export type Job = EntityOf<"job">;
export type Approval = EntityOf<"approval">;

/** Every shot in story order. A card is set by the film itself, so nobody shoots one. */
export const shotsInOrder = (store: Reader, projectId: string): Shot[] => scenesOf(store, projectId).filter((scene) => cardWords(store, scene) === undefined).flatMap((scene) => shotsOf(store, scene));

export const takesOf = (store: Reader, shot: Shot): Take[] =>
  store
    .list("take", shot.projectId)
    .filter(({ data }) => data.shotId === shot.id)
    .sort((a, b) => a.data.number - b.data.number);

/** The ones to choose from. One whose cost is unclear has a file too, and it is his either way. */
export const watchable = (takes: readonly Take[]): Take[] => takes.filter(({ data }) => data.assetId && data.status !== "rejected");

/** The take the film plays: his pick, or the newest one. `takeOf` in src/film has the same rule. */
export function takeInFilm(store: Reader, shot: Shot): Take | undefined {
  const takes = takesOf(store, shot);
  const picked = watchable(takes).find(({ id }) => id === shot.data.pickedTakeId);
  return shownOf(picked, newestOf(takes), ({ data }) => store.get("asset", data.assetId)?.data.media);
}

/** "4B", as the board and the slate have it. */
export function shotName(store: Reader, shot: Shot): string {
  const scene = store.get("scene", shot.data.sceneId);
  if (!scene?.projectId) return "";
  const number = scenesOf(store, scene.projectId).findIndex(({ id }) => id === scene.id) + 1;
  return `${number}${shotLetter(shotsOf(store, scene).findIndex(({ id }) => id === shot.id))}`;
}

/** What a shot is called: his title, or the first thing that happens in it. */
export function shotTitle(store: Reader, shot: Shot): string {
  if (shot.data.title) return shot.data.title;
  const beat = coveredBeats(store, shot)[0]?.data;
  return beat?.action || beat?.line || store.get("scene", shot.data.sceneId)?.data.title || "Untitled shot";
}

export function coveredBeats(store: Reader, shot: Shot): EntityOf<"beat">[] {
  const scene = store.get("scene", shot.data.sceneId);
  return scene ? beatsOf(store, scene).filter(({ id }) => shot.data.beatIds.includes(id)) : [];
}

/** As long as it is on screen, so a take is never shorter than its place in the film. */
export function shotFrames(store: Reader, shot: Shot): number {
  const times = timesOf(store, shot.projectId ?? "");
  const spans = coveredBeats(store, shot).flatMap(({ id }) => times.beats.get(id) ?? []);
  const [first, last] = [spans[0], spans.at(-1)];
  if (!first || !last) return shot.data.beatIds.length > 0 ? shot.data.frames : (times.scenes.get(shot.data.sceneId)?.frames ?? shot.data.frames);
  return last.at + last.frames - first.at;
}

/** The still a shot starts from: a frame he picked for it, the line's, or the scene's. */
export function frameOf(store: Reader, shot: Shot): EntityOf<"asset"> | undefined {
  const drawn = watchable(takesOf(store, shot)).filter(({ data }) => store.get("asset", data.assetId)?.data.media === "image");
  const best = drawn.find(({ id }) => id === shot.data.pickedTakeId) ?? drawn.findLast((take) => !waitsForPick(take));
  const ids = [best?.data.assetId, ...coveredBeats(store, shot).map(({ data }) => data.frameAssetId), store.get("scene", shot.data.sceneId)?.data.frameAssetId];
  const stills = ids.map((id) => store.get("asset", id)).filter((asset) => asset?.data.media === "image");
  // A provider gets the small copy, so one that has none yet is the last choice.
  return stills.find((asset) => asset?.data.derived.proxy) ?? stills[0];
}

/** Whoever was put in a shot, and whoever speaks in it unless he took them out. So somebody cast after it was made is in it too. */
export function peopleIn(store: Reader, shot: Shot): EntityOf<"character">[] {
  const chosen = shot.data.characterIds.flatMap((id) => store.get("character", id) ?? []);
  const speakers = castIn(store, coveredBeats(store, shot)).filter(({ id }) => !shot.data.leftOutIds?.includes(id));
  return [...new Set([...chosen, ...speakers])];
}

/** Whether this line is only heard in the shot, because he took whoever says it out of the picture. */
export function isHeardOnly(store: Reader, shot: Shot, beat: EntityOf<"beat">): boolean {
  const [speaker] = castIn(store, [beat]);
  return speaker !== undefined && !peopleIn(store, shot).includes(speaker);
}

export const placeOf = (store: Reader, shot: Shot): EntityOf<"set"> | undefined =>
  store.get("set", shot.data.setId ?? store.get("scene", shot.data.sceneId)?.data.setId);

/** The look of its product's kit. A film without a product can have one of its own. */
function lookOfFilm(store: Reader, projectId: string | null): PromptSource["look"] {
  const { look: text, from, workspaceId } = kitOf(store, store.get("project", projectId)?.data);
  return text ? { text, ...(from.look !== "project" && workspaceId && { href: `/products/${workspaceId}` }) } : undefined;
}

/** Small letters, with one space around every word, so that "Mary-Jane" is found however it is written. */
export const plainWords = (text: string): string => ` ${text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()} `;

/** How he says it when he doesn't say its name. */
const OURS = / our (?:own )?(?:app|product) /;
/** Whether words name a product, or say "our app". */
export const namesProduct = (text: string, name: string): boolean => {
  const plain = plainWords(name);
  return plain.trim() !== "" && (plainWords(text).includes(plain) || OURS.test(plainWords(text)));
};

/** What stands between two seats: "Karen by the stove, Dave at the door; Mo on the stool." */
const BETWEEN_SEATS = /(?<=[,;.])\s+|\s*\n\s*/;

/**
 * Who sits where, of those who are here. With a seat for everybody the model fills them all, and a close-up of one
 * became a full couch. Words without a name go with the seat before them.
 */
export function seatListOf(store: Reader, film: string | null, { data: { seating = "" } }: EntityOf<"set">, here: readonly string[]): string[] {
  const everybody = namesInFilm(store, film);
  const names = (words: string, all: readonly string[]) => all.some((name) => plainWords(name).trim() !== "" && plainWords(words).includes(plainWords(name)));
  let isHere = true;
  const kept = seating.trim().split(BETWEEN_SEATS).filter((seat) => {
    if (names(seat, here)) isHere = true;
    else if (names(seat, everybody)) isHere = false;
    return isHere;
  });
  const gone = goneFrom(everybody, here);
  // One seat can have two names in it, and a drawing brings everybody whose name it reads. No seat is better than somebody who isn't there.
  return kept.map((seat) => (SHARED.test(seat) && isNamedIn(seat, gone) ? "" : gone.reduce((words, name) => withoutOne(words, name, here), seat).replace(/[,;.\s]+$/, ""))).filter((seat) => seat !== "" && !isNamedIn(seat, gone));
}

/** What is said about a place, without the sentences that name somebody who isn't here. */
export function aboutPlace(store: Reader, film: string | null, { data: { description, notes } }: EntityOf<"set">, here: readonly string[]): { description: string; notes: string } {
  const gone = goneFrom(namesInFilm(store, film), here);
  // As it is written: with an extra called Host, a "host desk" is still a desk.
  const names = (words: string): boolean => gone.some((name) => new RegExp(alone(name), "u").test(words));
  const without = (text: string): string => (names(text) ? text.split(/(?<=[.!?])\s+|\n+/).filter((sentence) => !names(sentence)).join(" ") : text);
  return { description: without(description), notes: without(notes) };
}

/** A place can be the studio's, and still has this film's people in it. */
const namesInFilm = (store: Reader, film: string | null): string[] => peopleHere(store, film).map(({ data }) => data.name);
const goneFrom = (everybody: readonly string[], here: readonly string[]): string[] =>
  everybody.filter((name) => plainWords(name).trim() !== "" && !here.some((one) => plainWords(name).includes(plainWords(one)))).sort((a, b) => b.length - a.length);
const isNamedIn = (words: string, gone: readonly string[]): boolean => gone.some((name) => new RegExp(alone(name), "iu").test(words));
/** One of them alone can't. */
const SHARED = /\b(?:share|both|together)\b/i;

/** "Mo and then Karen on the couch" without Mo is "Karen on the couch", and so is "Karen on the couch next to Mo". */
function withoutOne(seat: string, name: string, here: readonly string[]): string {
  const and = "(?:and then|and|then|&)";
  return seat.replace(new RegExp(`${alone(name)}\\s+${and}\\s+`, "giu"), "").replace(new RegExp(`\\s+(?:next to|beside|with|behind|opposite)\\s+${alone(name)}`, "giu"), "")
    // Only right after another name. "Gail behind the desk and Mo on the couch" has two spots in it.
    .replace(new RegExp(`(?<=${here.map(alone).join("|") || "(?!)"})\\s+${and}\\s+${alone(name)}`, "giu"), "");
}

/** The name itself. "Gail's chair" is there without Gail. */
const alone = (name: string): string => `(?<![\\p{L}\\p{N}])(?:the )?${name.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}'’])`;

/**
 * The product of the film's kit, when it is in the picture: what we see or what somebody does names it, or he did
 * when he `said` what the picture should be. A line may only talk about it.
 */
export function productIn(store: Reader, shot: Shot, beats: readonly EntityOf<"beat">[], said = ""): PromptSource["product"] {
  const { name, product, productAssetIds, workspaceId } = kitOf(store, store.get("project", shot.projectId)?.data);
  const pictureId = productAssetIds.find((id) => store.get("asset", id)?.data.media === "image");
  const plain = plainWords(name);
  const seen = [store.get("scene", shot.data.sceneId)?.data.action, shot.data.prompt, shot.data.camera, ...beats.map(({ data }) => data.action)].map((text) => plainWords(text ?? ""));
  if (!workspaceId || !plain.trim() || !(product.trim() || pictureId) || !(namesProduct(said, name) || seen.some((text) => text.includes(plain)))) return undefined;
  return { name, text: product.trim(), href: `/products/${workspaceId}`, ...(pictureId && { pictureId }) };
}

/** Everybody who is here, by name. Somebody whom nobody in the cast answers to has one too. */
export const namesHere = (store: Reader, people: readonly EntityOf<"character">[], beats: readonly EntityOf<"beat">[]): string[] => [...people.map(({ data }) => data.name), ...uncastIn(store, beats)];

/** The words about a place for those who are in it now. */
export const whoIsWhere = (store: Reader, film: string | null, place: EntityOf<"set"> | undefined, here: readonly string[]): Pick<PromptSource, "seats" | "about"> =>
  place ? { seats: seatListOf(store, film, place, here).join(", "), about: aboutPlace(store, film, place, here) } : { seats: "" };

export function promptSource(store: Reader, shot: Shot): PromptSource {
  const scene = store.get("scene", shot.data.sceneId);
  const beats = coveredBeats(store, shot);
  const onScreen = onScreensIn(store, [shot], beats);
  const people = [...new Set([...peopleIn(store, shot), ...inCamera(store, shot)])].filter((one) => !onScreen.some(({ person }) => person.id === one.id));
  const place = placeOf(store, shot);
  return {
    shot,
    beats,
    heardOnly: new Set(beats.flatMap((beat) => (isHeardOnly(store, shot, beat) && !castIn(store, [beat]).some((one) => people.includes(one)) ? [beat.id] : []))),
    scene,
    isWholeScene: scene !== undefined && beatsOf(store, scene).length === beats.length,
    people,
    ...(onScreen.length > 0 && { onScreen }),
    place,
    ...whoIsWhere(store, shot.projectId, place, namesHere(store, people, beats)),
    look: lookOfFilm(store, shot.projectId),
    product: productIn(store, shot, beats),
    refused: takesOf(store, shot).flatMap(({ data }) => (data.status === "rejected" && data.reason ? [data.reason] : [])),
  };
}

/** The picture of somebody that goes along with a clip, their front if there is one. Never a photo of a real person: that is for their sheet. */
export const pictureOf = (store: Reader, one: EntityOf<"character">, projectId: string | null): string | undefined =>
  lookOf(store, one, projectId) ?? one.data.referenceAssetIds.find((id) => store.get("asset", id)?.data.media === "image" && !store.get("asset", id)?.data.photoOfPerson);

/** Whoever has to be recognized in a clip: those in the room, and then whose face is on a screen. */
export function facesIn(store: Reader, shot: Shot): { person: EntityOf<"character">; where?: string }[] {
  const { people, onScreen = [] } = promptSource(store, shot);
  return [...people.map((person) => ({ person })), ...onScreen];
}

/** What to call somebody's picture. */
export const faceName = ({ data: { name } }: EntityOf<"character">, where?: string): string => (where ? `${name || "somebody"} (only on ${where})` : name || "somebody");

/** The pictures, clips and voice a model can work from. */
export function materialsOf(store: Reader, shot: Shot): Materials {
  const isUsable = (id: string): boolean => store.get("asset", id)?.data.media === "image";
  const voice = coveredBeats(store, shot).map((beat) => recordingOn(store, beat)).find((asset) => asset !== undefined);
  return {
    start: frameOf(store, shot)?.id,
    // One picture for each of them, and never of somebody he blocked.
    people: facesIn(store, shot).filter(({ person }) => person.data.likeness !== "blocked").flatMap(({ person }) => pictureOf(store, person, shot.projectId) ?? []),
    places: placeOf(store, shot)?.data.referenceAssetIds.filter(isUsable) ?? [],
    videos: shot.data.videoReferenceAssetIds?.filter((id) => store.get("asset", id)?.data.media === "video") ?? [],
    voice: voice?.id,
  };
}

export function speaksIn(store: Reader, shot: Shot): boolean {
  return coveredBeats(store, shot).some((beat) => isSaidOnCamera(beat) && !isHeardOnly(store, shot, beat));
}

/** The camera as ALM directs it: on whoever speaks. */
export const cameraOn = (speaker: string | undefined): string => (speaker ? `Medium close-up on ${speaker}` : "");

/** The first person who is seen saying something in a shot. */
export const speakerSeen = (store: Reader, shot: Shot): string | undefined =>
  coveredBeats(store, shot).find((beat) => isSaidOnCamera(beat) && !isHeardOnly(store, shot, beat))?.data.speaker?.trim();

/** Whether nobody wrote where the camera is, so it only follows whoever speaks. */
export const isOurCamera = (store: Reader, shot: Shot): boolean => shot.data.camera === cameraOn(speakerSeen(store, shot));

/** The scenes that want shots and have none. A title card needs no camera. */
export const emptyScenes = (store: Reader, projectId: string): Scene[] =>
  scenesOf(store, projectId).filter((scene) => shotsOf(store, scene).length === 0 && cardWords(store, scene) === undefined);

