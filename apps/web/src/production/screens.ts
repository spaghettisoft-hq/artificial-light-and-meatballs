import { castIn, peopleHere } from "../cast/parts";
import type { EntityOf } from "../protocol";
import type { Reader } from "../store/reader";
import type { Shot } from "../story/read";

/** Somebody whose face plays on a screen in the picture and who isn't in the room. `where` is "the phone's screen". */
export type OnScreen = { person: EntityOf<"character">; where: string };

const DEVICE = "(phone|tablet|ipad|laptop|computer|tv|television|monitor|screen)";
const WHOSE = "(?:(?:the|a|an|his|her|their|its|own|little|small|big|old|[\\p{L}-]+['’]s)\\s+){0,3}";
const FACE = "(?:face|smile|grin|video|clip|recording|check-in)";
/** "Gail's chair" is there without Gail, and Gail's eyebrow isn't. "At Gail's eye level" and "Gail's back porch" are no part of anybody. */
const BODY = "(?:(?:eye)?brows?|eyes?(?!\\s+(?:level|line))|face|mouth|lips?|jaw|chin|nose|head|hair|hands?|fingers?|thumbs?|arms?|shoulders?|back(?=$|[,.;:!?]|\\s+(?:to|in|and|is|turned|facing|fills|against|toward|of|with)(?![\\p{L}]))|legs?|feet|smile|grin)(?![\\p{L}])";
const nameIn = (plain: string): string => `(?<![\\p{L}\\p{N}])${plain.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+")}`;
const WORDS = (most: number): string => `(?:[\\p{L}'’-]+\\s+){0,${most}}`;
const LOOKS = "(?:watch(?:es|ing)?|sees?|seeing|(?:looks?|looking|stares?|staring|smiles?|smiling|laughs?|laughing)\\s+at)";
const PLAYS = "(?:is|appears|laughs|smiles|grins|talks|speaks|waves|plays|beams|blinks|nods|laughing|smiling|talking|speaking|waving)";

/** "Lou's face on Teddy's phone". "Percy's eyes on his phone" is Percy in the room. */
const always = (name: string): string[] => [
  `${name}['’]s\\s+${WORDS(1)}${FACE}\\s+${WORDS(2)}(?:on|across|fills)\\s+${WHOSE}${DEVICE}`,
  `${DEVICE}(?:['’]s\\s+screen)?\\s+(?:shows?|showing|plays?|playing)\\s+(?:(?:a|the|video|picture|clip|face|of)\\s+){0,4}${name}(?![\\p{L}\\p{N}])`,
  `${DEVICE}\\s+with\\s+${name}['’]s\\s+${WORDS(1)}${FACE}`,
];
/** "Teddy watches Lou on his phone". With Lou in the room, Lou would be the one with the phone. */
const whenAway = (name: string): string[] => [
  `${LOOKS}\\s+${name}(?:['’]s\\s+[\\p{L}-]+)?\\s+${WORDS(3)}on\\s+${WHOSE}${DEVICE}`,
  `${name}\\s+(?:${PLAYS}\\s+)?on\\s+${WHOSE}(?:phone['’]s\\s+)?(tablet|tv|television|monitor|screen)`,
];

/**
 * Whose face plays on a phone, a TV or another screen here, by what the scene says. Their picture has to go along,
 * or a stranger is on it, and they are not in the room. `shots` say who is put in the picture.
 */
export function onScreensIn(store: Reader, shots: readonly Shot[], beats: readonly EntityOf<"beat">[]): OnScreen[] {
  const [shot] = shots;
  if (!shot) return [];
  const deeds = [store.get("scene", shot.data.sceneId)?.data.action, ...shots.map(({ data }) => data.prompt), ...beats.map(({ data }) => data.action)].filter(Boolean).join("\n");
  // A camera on somebody's face says nothing about where they are. ALM's own is on whoever speaks.
  const words = [deeds, ...shots.map(({ data }) => data.camera)].join("\n");
  if (!new RegExp(DEVICE, "iu").test(words)) return [];
  const away = new Set(shots.flatMap(({ data }) => data.leftOutIds ?? []));
  const here = new Set([...shots.flatMap(({ data }) => data.characterIds), ...castIn(store, beats).map(({ id }) => id).filter((id) => !away.has(id))]);
  return peopleHere(store, shot.projectId).flatMap((person): OnScreen[] => {
    const plain = person.data.name.trim();
    if (!plain || person.data.likeness === "blocked") return [];
    const name = nameIn(plain);
    const ways = [...always(name), ...(here.has(person.id) ? [] : whenAway(name))].map((way) => new RegExp(way, "giu"));
    const found = ways.map((way) => way.exec(words)).find((one) => one !== null);
    if (!found) return [];
    // "Lou laughs at Lou's face on the phone" has them in both, and then they are in the room.
    const rest = ways.reduce((text, way) => text.replace(way, " "), deeds);
    if (!away.has(person.id) && new RegExp(`${name}(?:(?![\\p{L}\\p{N}'’])|['’]s\\s+${WORDS(1)}${BODY})`, "iu").test(rest)) return [];
    const device = found.slice(1).find(Boolean)?.toLowerCase() ?? "screen";
    return [{ person, where: device === "screen" ? "the screen" : `the ${device.replace("tv", "TV").replace("ipad", "iPad")}'s screen` }];
  });
}

/** Over a shoulder, or on a hand. Whoever's it is, is in the picture. "From Percy's side" is Percy out of it. */
const partly = (name: string): string => `(?<!(?:through|from)\\s+(?:the\\s+)?)${name}['’]s\\s+${WORDS(1)}${BODY}|(?:over|past|behind)\\s+(?:the\\s+)?${name}(?![\\p{L}\\p{N}'’])`;
/** "Close on Gail", "two-shot of Bruno and Percy". */
const framed = (name: string): string => `(?:close(?:-up)?|shot|single|medium|wide|tight|profile)\\s+(?:on|of)\\s+(?:[\\p{L} -]+(?:,|\\s+and)\\s+)?(?:the\\s+)?${name}(?![\\p{L}\\p{N}'’])`;

/**
 * Whom the camera of a shot has in the picture, by its own words. The cut can name somebody only there, as in "over
 * Grandma's shoulder", and without their picture it is somebody else's shoulder. That one counts for somebody who is only
 * heard, too. A camera on somebody he took out doesn't bring them back.
 */
export function inCamera(store: Reader, shot: Shot): EntityOf<"character">[] {
  const { camera, leftOutIds } = shot.data;
  if (!camera.trim()) return [];
  return peopleHere(store, shot.projectId).filter(({ id, data }) => {
    const plain = data.name.trim();
    if (!plain || data.likeness === "blocked") return false;
    // As it is written: with somebody called Host, a "host desk" is still a desk.
    const isThere = (way: string): boolean => [...camera.matchAll(new RegExp(way, "giu"))].some(([words]) => new RegExp(nameIn(plain), "u").test(words));
    return isThere(partly(nameIn(plain))) || (!leftOutIds?.includes(id) && isThere(framed(nameIn(plain))));
  });
}
