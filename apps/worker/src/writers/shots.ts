import { buildFilm, isOnScreen, isTitleCard, plainName } from "../../../web/src/film/index.ts";
import { kitOf } from "../../../web/src/kit/kit-of.ts";
import { isInPicture } from "../../../web/src/production/prompt.ts";
import type { DataOf, EntityOf } from "../../../web/src/protocol/index.ts";
import type { Snapshot } from "../snapshot.ts";
import type { Pictures, WrittenScene } from "./script.ts";

/** A scene that is about to be in the film, with its lines. */
export type NewScene = { scene: EntityOf<"scene">; beats: EntityOf<"beat">[]; written: WrittenScene };

/** Which of these people or places a name means. Of two with one name the oldest counts, as it does everywhere. */
export const called = <E extends EntityOf<"character"> | EntityOf<"set">>(all: readonly E[], name: string): E | undefined =>
  all.filter(({ data }) => plainName(data.name) === plainName(name)).sort((a, b) => (a.id < b.id ? -1 : 1))[0];

/**
 * The people a script brings along, each a character of this film. One who was cast meanwhile keeps the look
 * they have. A real public person waits for the director's word before any of it may be shown in public.
 */
export function newPeople(now: Snapshot, scenes: readonly WrittenScene[], looks: Pictures["looks"]): DataOf<"character">[] {
  const names = new Set(scenes.flatMap(namesIn).map(plainName));
  const known = now.list("character");
  return onceEach(looks).filter(({ name }) => names.has(plainName(name)) && !called(known, name)).map(({ name, look, clothes, isReal }) => ({
    name: name.trim(), description: look.trim(), wardrobe: clothes.trim(), notes: [], mannerisms: "", referenceAssetIds: [], likeness: isReal ? "parodyPending" : "fictional",
  }));
}

/** The places a script brings along, each a set of this film. */
export function newPlaces(now: Snapshot, scenes: readonly WrittenScene[], places: Pictures["places"]): DataOf<"set">[] {
  const names = new Set(scenes.map(({ place }) => plainName(place)));
  return onceEach(places).filter(({ name }) => plainName(name) !== "" && names.has(plainName(name)) && !called(now.list("set"), name))
    .map(({ name, look, seating }) => ({ name: name.trim(), category: "location", description: look.trim(), notes: "", referenceAssetIds: [], ...(seating.trim() && { seating: seating.trim() }) }));
}

/** Who sits where by this script, in the film's places that are there already. `his` are those where he ever said so himself. */
export function newSeating(now: Snapshot, places: Pictures["places"], his: ReadonlySet<string>): { set: EntityOf<"set">; seating: string }[] {
  return onceEach(places).flatMap(({ name, seating }) => {
    const set = called(now.list("set"), name);
    const words = seating.trim();
    // What he says about it stays, also when he emptied it. And one of the studio is in other films as well.
    if (!set || set.projectId === null || !words || set.data.seating === words || his.has(set.id)) return [];
    return [{ set, seating: words }];
  });
}

const onceEach = <T extends { name: string }>(all: readonly T[]): T[] => all.filter((one, index) => all.findIndex(({ name }) => plainName(name) === plainName(one.name)) === index);

/** Asks for the looks that are missing, once. A script without them is still a script. With `isCast` somebody else describes the people. */
export function lookCheck(now: Snapshot, isCast = false): (scenes: readonly WrittenScene[], pictures: Pick<Pictures, "looks" | "places">) => string | undefined {
  let hasAsked = false;
  return (scenes, { looks, places }) => {
    const known = new Set([...now.list("character").map(({ data }) => data.name), ...looks.map(({ name }) => name)].map(plainName));
    const missing = isCast ? [] : [...new Set(scenes.flatMap(namesIn))].filter((name) => !known.has(plainName(name)));
    const sets = new Set([...now.list("set").map(({ data }) => data.name), ...places.map(({ name }) => name)].map(plainName));
    const nowhere = [...new Set(scenes.map(({ place }) => place.trim()))].filter((name) => name !== "" && !sets.has(plainName(name)));
    const list = (names: readonly string[], what: string) => names.length > 0 && `${names.map((name) => `“${name}”`).join(", ")} ${names.length === 1 ? "is" : "are"} ${what}`;
    if (hasAsked || missing.length + nowhere.length === 0) return undefined;
    hasAsked = true;
    return [list(missing, "not in the cast and missing from `looks`"), list(nowhere, "missing from `places`")].filter(Boolean).join("; ");
  };
}

/** The lines of a script that has no scenes yet. */
export const beatsIn = (lines: readonly { speaker?: string | undefined; text: string; action?: string | undefined }[]): WrittenScene["beats"] =>
  lines.map(({ speaker = "", text, action = "" }) => ({ speaker, line: text, action, pause: 0, seconds: 0 }));

/** Everybody this film knows by name. Another workspace's moderator isn't this one's, and a real person is the same one everywhere. */
export function knownIn(now: Snapshot): EntityOf<"character">[] {
  const own = new Set([...now.cast.map(({ id }) => id), ...kitOf(now, now.project.data).castIds]);
  const others = new Set([...now.list("brand"), ...now.list("campaign")].flatMap(({ data }) => data.castIds ?? []));
  return now.list("character").filter(({ id, data }) => own.has(id) || !others.has(id) || data.likeness !== "fictional");
}

/** Whoever talks in a script and has no look yet. Told only afterwards, a model writes every scene again for it. */
export function unknownIn(now: Snapshot, beats: WrittenScene["beats"]): string[] {
  const known = new Set(knownIn(now).map(({ data }) => plainName(data.name)));
  const names = new Map(speakersIn(beats).map((name) => [plainName(name), name.trim()]));
  return [...names].filter(([plain]) => plain !== "" && !known.has(plain)).map(([, name]) => name);
}

/** "Host and Bruno" are two. */
const speakersIn = (beats: WrittenScene["beats"]): string[] =>
  beats.filter(({ speaker, line, action }) => isInPicture({ data: { speaker, line, action } })).flatMap(({ speaker }) => speaker.split(/\s+and\s+|[&/,+]/i));

/** Everybody who speaks in a scene or is seen in it. */
function namesIn({ beats, who }: WrittenScene): string[] {
  return [...speakersIn(beats), ...who].map((name) => name.trim()).filter((name) => plainName(name) !== "");
}

/**
 * The first shot of each scene, over all of its lines. What we see stays in the scene's own words, so an
 * edit there is an edit to the picture. A talk shows its headings and a plain card its words, so neither has one.
 */
export function firstShots(now: Snapshot, people: readonly EntityOf<"character">[], scenes: readonly NewScene[], idFor: (step: string) => string): { id: string; data: DataOf<"shot"> }[] {
  if (now.project.data.type === "presentation") return [];
  const library = now.all.filter(({ kind }) => ["project", "asset", "character", "job"].includes(kind));
  const lengths = new Map(buildFilm([...library, ...scenes.flatMap(({ scene, beats }) => [scene, ...beats])], { projectId: now.project.id }).beats.map(({ id, frames }) => [id, frames]));
  const cast = [...now.list("character").filter(({ data }) => data.likeness !== "blocked"), ...people];
  return scenes.flatMap(({ scene, beats, written: { camera, who } }, index) => {
    // One with a voice over it has a shot all the same, which says that nobody is in it.
    const isSpoken = beats.some(({ data }) => !isOnScreen(data) && data.line.trim() !== "");
    if (!camera.trim() && !isSpoken && isTitleCard(beats.map(({ data }) => data), [], scene.data)) return [];
    const seen = who.flatMap((name) => called(cast, name) ?? []);
    const speakers = beats.filter(isInPicture).flatMap(({ data }) => cast.find(({ id }) => id === data.characterId) ?? called(cast, data.speaker ?? "") ?? []);
    // A name nobody has may be somebody the model calls something else, so then nobody is taken out.
    const isSure = who.every((name) => called(cast, name));
    const heard = isSure ? speakers.filter((one) => !seen.includes(one)) : [];
    const ids = (some: readonly EntityOf<"character">[]) => [...new Set(some.map(({ id }) => id))];
    const data: DataOf<"shot"> = {
      sceneId: scene.id, order: "a0", beatIds: beats.map(({ id }) => id), title: "", camera: camera.trim(), prompt: "",
      characterIds: ids([...seen, ...(isSure ? [] : speakers)]), ...(heard.length > 0 && { leftOutIds: ids(heard) }),
      params: {}, frames: beats.reduce((sum, { id }) => sum + (lengths.get(id) ?? 0), 0) || now.project.data.fps,
    };
    return [{ id: idFor(`shot/${index}`), data }];
  });
}

/** Words of a name that are nobody's name. */
const NOT_A_NAME = new Set(["the", "a", "an", "mr", "mrs", "ms", "dr"]);
const has = (text: string, name: string): boolean => name !== "" && ` ${plainName(text)} `.includes(` ${name} `);

/** Whoever's likeness is blocked and who is named in these words, by their whole name or the first one. */
export function blockedIn(now: Snapshot, text: string): string[] {
  return now.list("character").filter(({ data }) => data.likeness === "blocked").flatMap(({ data: { name } }) => {
    const [first = ""] = plainName(name).split(" ").filter((word) => !NOT_A_NAME.has(word));
    return has(text, plainName(name)) || has(text, first) ? [name] : [];
  });
}

/** Nobody hears of a blocked person who isn't in his own words already. */
export function describeUnseen(now: Snapshot): string[] {
  const words = [now.project.data.idea, ...now.list("scene").map(({ data }) => `${data.title} ${data.action}`), ...now.list("beat").map(({ data }) => `${data.speaker ?? ""} ${data.line} ${data.action}`)];
  return blockedIn(now, words.join(" ")).map((name) => `- ${name}. The director may not show them. Leave them out of every title, picture and camera, also by name.`);
}

/** Says when somebody who is blocked got into a picture all the same. */
export function checkPictures(now: Snapshot, scenes: readonly { title: string; action: string; camera: string; who: readonly string[] }[]): string | undefined {
  const names = blockedIn(now, scenes.map(({ title, action, camera, who }) => [title, action, camera, ...who].join(" ")).join(" "));
  return names.length > 0 ? `${names.join(", ")} may not be in \`title\`, \`action\`, \`camera\` or \`who\`` : undefined;
}
