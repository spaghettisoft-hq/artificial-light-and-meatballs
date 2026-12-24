import type { DataOf, Recipe } from "../../protocol";
import catalogue from "./catalogue.json" with { type: "json" };

type Setting = { options?: string[]; usual?: string | number | boolean; required?: boolean };
type Entry = { id: string; name: string; makes: "video" | "image" | "audio"; accepts: Partial<Record<string, Setting>> };

export type Model = Entry & {
  /** What it is good at, for the director. Only the ones worth suggesting have it. */
  good?: string;
  /** The shortest and longest clip it makes, in seconds. */
  seconds?: readonly [number, number];
  /** Settings that differ from the model's own. */
  set?: Readonly<Record<string, string>>;
};

/** What a model gets to work with, as asset ids. */
export type Materials = {
  /** The picture the shot starts on, and the one it ends on. */
  start?: string | undefined;
  end?: string | undefined;
  /** What the people and the place look like. */
  people: readonly string[];
  places: readonly string[];
  /** A recorded performance of the line. A scratch voice doesn't count. */
  voice?: string | undefined;
};

export const PROVIDER = "higgsfield";

/** These earned their place on finished films. The first of each kind is the one to try when nothing else fits better. */
const CURATED: readonly Pick<Model, "id" | "good" | "seconds" | "set">[] = [
  { id: "kling_4_0_flash", good: "Keeps your framing and the face.", seconds: [3, 20], set: { resolution: "720p" } },
  { id: "kling4_0", good: "Sharper, to make one better.", seconds: [3, 30], set: { resolution: "1080p" } },
  { id: "seedance_2_5", good: "Keeps up when a lot moves at once.", seconds: [4, 30], set: { resolution: "720p" } },
  { id: "veo3_1", good: "Places, weather and light.", seconds: [4, 8] },
  { id: "intone", good: "Moves the lips to a recorded voice.", set: { resolution: "1080p" } },
  { id: "gpt_image_2_6", good: "A busy frame, or one with words in it.", set: { quality: "high", resolution: "2k" } },
  { id: "nano_banana_flash", good: "Drawn and cartoon characters.", set: { resolution: "2k" } },
  { id: "soul_cinematic", good: "One moody still, for next to nothing." },
];

// The file is written by scripts/higgsfield-models.mjs, which keeps to this shape.
const entries = (catalogue as Entry[]).filter(({ makes }) => makes !== "audio");

export const models: readonly Model[] = [
  ...CURATED.flatMap((picked) => {
    const entry = entries.find(({ id }) => id === picked.id);
    return entry ? [{ ...entry, ...picked }] : [];
  }),
  ...entries.filter(({ id }) => !CURATED.some((picked) => picked.id === id)),
];

export const modelNamed = (id: string | undefined): Model | undefined => models.find((one) => one.id === id);

/** Why a model can't make this shot. Undefined when it can. */
export function missingFor({ id }: Model, { voice, people, places, start }: Materials): string | undefined {
  if (id !== "intone") return undefined;
  if (!voice) return "Needs a recorded voice first.";
  return people.length > 0 && (places.length > 0 || start) ? undefined : "Needs a photo of who speaks, and a frame.";
}

const LONGEST_FLASH = 20;

export type Suggestion = { model: Model; why: string };

/** The model for a shot, and the reason in a few words. */
export function suggest(shot: { seconds: number }, materials: Materials): Suggestion {
  const pick = (id: string, why: string): Suggestion => {
    const model = modelNamed(id);
    if (!model) throw new Error(`The catalogue has no ${id}. Run scripts/higgsfield-models.mjs.`);
    return { model, why };
  };
  // In a blind test of eleven clips Flash kept the framing in seven of seven, for less than half the credits.
  if (materials.end) return pick("kling4_0", "it can end on your framing");
  return shot.seconds > LONGEST_FLASH ? pick("kling4_0", "it is a long one") : pick("kling_4_0_flash", "it keeps your framing");
}

/** Everything the provider needs besides the words. */
export function settingsFor(model: Model, seconds: number, aspect: DataOf<"project">["aspect"], materials: Materials): Pick<Recipe, "params" | "referenceAssetIds"> {
  const { accepts } = model;
  const roles = rolesFor(model, materials);
  const params: Record<string, unknown> = { ...model.set };
  if (accepts.duration) params.duration = lengthFor(model, seconds);
  if (accepts.aspect_ratio) params.aspect_ratio = nearestAspect(accepts.aspect_ratio.options, aspect);
  const used = new Set(roles.values());
  const mode = modeFor(accepts.mode?.options ?? [], used);
  if (mode) params.mode = mode;
  // Its own voices would fight with the ones in the film.
  if (accepts.generate_audio) params.generate_audio = !materials.voice;
  if (roles.size > 0) params.roles = Object.fromEntries(roles);
  return { params, referenceAssetIds: [...roles.keys()] };
}

/** What each file is for comes from `roles`, never from a setting. */
const MEDIA = /^(start_image|end_image|(image|video|audio)_references)$/;

/** The settings saved on a shot that this model takes, with a value it allows. The rest were meant for another model. */
export function savedFor({ accepts, seconds: [shortest, longest] = [0, Infinity] }: Model, saved: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const isTaken = ([name, value]: [string, unknown]): boolean => {
    const setting = Object.hasOwn(accepts, name) && !MEDIA.test(name) ? accepts[name] : undefined;
    if (!setting) return false;
    if (setting.options) return setting.options.includes(String(value));
    return name !== "duration" || (Number(value) >= shortest && Number(value) <= longest);
  };
  return Object.fromEntries(Object.entries(saved).filter(isTaken));
}

const MOST_PEOPLE = 3;

function rolesFor({ id, makes, accepts }: Model, { start, end, people, places, voice }: Materials): Map<string, string> {
  const roles = new Map<string, string>();
  const add = (asset: string | undefined, role: string) => asset && !roles.has(asset) && roles.set(asset, role);
  if (id === "intone") {
    // It wants exactly two pictures, the person and then the place.
    add(people[0], "image_references");
    add(start ?? places[0], "image_references");
    add(voice, "audio_references");
    return roles;
  }
  if (accepts.start_image) add(start, "start_image");
  if (accepts.end_image && start) add(end, "end_image");
  // A first frame may show somebody from behind. Without their picture Kling makes up a face once they turn around.
  const modes = accepts.mode?.options ?? [];
  const takesAll = makes === "image" || modes.includes("omni_reference");
  const takesPeople = takesAll || (modes.includes("reference-to-video") && ![...roles.values()].includes("end_image"));
  if (accepts.image_references && (roles.size === 0 || takesPeople)) {
    const isPlaceKnown = roles.size > 0 && !takesAll;
    for (const asset of [...people.slice(0, MOST_PEOPLE), ...(isPlaceKnown ? [] : places.slice(0, 1)), ...(makes === "image" ? [start] : [])]) add(asset, "image_references");
  }
  return roles;
}

function modeFor(options: readonly string[], used: ReadonlySet<string>): string | undefined {
  if (options.includes("omni_reference")) return used.size > 0 ? "omni_reference" : "t2v";
  if (!options.includes("image-to-video")) return undefined;
  if (used.has("image_references")) return "reference-to-video";
  return used.has("start_image") ? "image-to-video" : "text-to-video";
}

/** Whole seconds, never shorter than the shot if the model can help it. A clip that is too long is trimmed by the film. */
function lengthFor({ accepts, seconds: limits = [2, 15] }: Model, wanted: number): number {
  const options = accepts.duration?.options?.map(Number);
  if (options) return options.find((one) => one >= wanted) ?? Math.max(...options);
  return Math.min(limits[1], Math.max(limits[0], Math.ceil(wanted)));
}

function nearestAspect(options: readonly string[] | undefined, aspect: string): string {
  const ratio = (name: string): number => {
    const [width = 1, height = 1] = name.split(":").map(Number);
    return Math.log(width / height);
  };
  const shapes = (options ?? [aspect]).filter((name) => /^\d+:\d+$/.test(name));
  return shapes.toSorted((a, b) => Math.abs(ratio(a) - ratio(aspect)) - Math.abs(ratio(b) - ratio(aspect)))[0] ?? aspect;
}
